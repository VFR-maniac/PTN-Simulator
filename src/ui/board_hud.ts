// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import type {
  ActiveBuffInstance,
  AllySnapshot,
  BattleSnapshot,
  OverlimitBuffSnapshot,
  ResourceFrameSnapshot,
  UnitResourceFrameData,
} from '../engine/index.ts';
import { DEFAULT_LOCALE, resolveLocalizedText, type Locale } from '../i18n/index.ts';
import {
  usesStandardEnergy,
  type ChiefPotestas,
  type Convict,
  type GameDataset,
} from '../schema/index.ts';

export const MAX_BOARD_HUD_TOP_BADGES = 2;

export type SideGaugeKind = 'circle' | 'stack';

export interface SecondaryResourceVisualInput {
  resourceType: string;
  current: number;
  max: number;
  isSpecialActive?: boolean;
}

export interface StandardEnergyOverflowPoolModel {
  stored: number;
  maxStorage: number;
  ratio: number;
  disabled: boolean;
  shortText: string;
}

export interface StandardEnergyBarModel {
  current: number;
  max: number;
  chargeCost: number;
  maxCharges: number;
  chargesAvailable: number;
  /** 全体ゲージ比率 0..1 */
  fillRatio: number;
  /** チャージ境界線位置（0..1、maxCharges=2 なら [0.5]） */
  segmentDividers: number[];
  /** 少なくとも 1 チャージ発動可能（満タン発光） */
  isReady: boolean;
  /** 最大チャージ数まで完全満タン */
  isFull: boolean;
  /** 複数チャージ時の表示ラベル（例: '×2'、単一チャージ時は null） */
  chargesBadgeText: string | null;
  /** 数値の簡潔表記（例: '20/20', '36/48'） */
  valueText: string;
  /** 溢れ EG 貯蔵プール（overflow_energy_collector 所持時） */
  overflowPool: StandardEnergyOverflowPoolModel | null;
}

export interface SideGaugeModel {
  kind: SideGaugeKind;
  /** リソース種別（例: 'm_value', 'inspiration', 'book', 'mark', 'co_pupil'） */
  resourceType: string;
  current: number;
  max: number;
  /** 0..1 進捗率（max > 0 の場合） */
  ratio: number;
  isFull: boolean;
  /** 特殊状態ハイライト（例: 白値入替・形態変化中） */
  isSpecialActive: boolean;
  /** 簡潔数値表示（例: '60', '2', '90'） */
  valueText: string;
  /** 短縮種別記号（例: 'M', '霊', '書', '印'） */
  symbol: string;
  color: string;
  glowColor: string;
  /** 2 桁最大 90 以上でも崩れない表示幅ヒント（SVG 座標系 px） */
  displayWidthHint: number;
}

export type BoardHudTopBadgeKind =
  | 'mobile_token'
  | 'token_linger'
  | 'summon_cancelled'
  | 'form_buff'
  | 'stance_array';

export interface BoardHudTopBadge {
  id: string;
  kind: BoardHudTopBadgeKind;
  shortLabel: string;
  fullLabel: string;
  color: string;
  bgColor: string;
  borderColor: string;
  dashed?: boolean;
  remainingF?: number | null;
}

export type AllyBoardHudLayoutMode = 'bar_only' | 'bar_with_side' | 'side_only' | 'none';

export interface AllyBoardHudModel {
  unitId: string;
  layoutMode: AllyBoardHudLayoutMode;
  standardEnergyBar: StandardEnergyBarModel | null;
  sideGauge: SideGaugeModel | null;
  topBadges: BoardHudTopBadge[];
  hasShortfall: boolean;
  hasViolation: boolean;
  /** 盤面描画における頭上 HUD の有無 */
  hasAnyHud: boolean;
}

export interface ResolveAllyBoardHudInput {
  unitId: string;
  convict?: Convict;
  allySnapshot?: AllySnapshot;
  unitResource?: UnitResourceFrameData;
  battleSnapshot?: BattleSnapshot;
  resourceSnapshot?: ResourceFrameSnapshot | null;
  dataset?: Pick<GameDataset, 'convicts'>;
  locale?: Locale;
  /** 将来の複数リソース同時所持ユニット（通常 EG ＋ 固有サブリソース等）向け拡張入力 */
  secondaryResource?: SecondaryResourceVisualInput | null;
}

export type ChiefPotestasHudMode = 'standard' | 'overlimit';

export interface ChiefPotestasDotState {
  index: number;
  filled: boolean;
  fillRatio: number;
}

export interface ChiefOverlimitHudDetail {
  gaugeValue: number;
  /** 外周赤い円弧進捗 0..1 */
  gaugeRatio: number;
  /** 局長 EG が上限（10/10）満タンに到達しているか */
  isEnergyCapReached: boolean;
  /** 上限到達によりプール→局長 EG 変換が停止中か（『晴れ空の霧』加算は継続） */
  isGaugePausedByCap: boolean;
  totalGained: number;
  conversions: number;
  /** 右下赤丸バフバッジ：【深層狂瞳】スタック数（0..10） */
  buffStacks: number;
  buffMaxStacks: number;
  buffRemainingF: number;
  buffMaxDurationF: number;
  /** 外周残り時間リング進捗 0..1 */
  buffRemainingRatio: number;
  isBuffActive: boolean;
  /** アイコン直下の数値表記（例: '◆ 3', '◆ 10'） */
  diamondCountText: string;
}

export interface ChiefPotestasHudModel {
  potestasId: string;
  mode: ChiefPotestasHudMode;
  symbol: string;
  shortLabel: string;
  fullName: string;
  energyCost: number;
  currentEnergy: number;
  maxEnergy: number;
  canAfford: boolean;
  hasShortfall: boolean;
  /** 通常権能モード時のひし形ドット配列 */
  dots: ChiefPotestasDotState[];
  /** 限界突破モード専用データ（mode === 'overlimit' 以外は null） */
  overlimit: ChiefOverlimitHudDetail | null;
}

export interface ResolveChiefPotestasHudInput {
  potestas?: ChiefPotestas;
  potestasId?: string;
  resourceSnapshot?: ResourceFrameSnapshot | null;
  overlimitBuff?: OverlimitBuffSnapshot | null;
  battleSnapshot?: Pick<BattleSnapshot, 'overlimitBuff'> | null;
  locale?: Locale;
}

export interface ResourceStripMistSummary {
  crimebrandId: string;
  unitId: string;
  accumulated: number;
  threshold: number;
  remainingCooldownF: number;
  triggerCount: number;
}

export interface ResourceStripSummaryModel {
  chiefEnergy: number;
  chiefMaxEnergy: number;
  isOverlimitEquipped: boolean;
  anyViolation: boolean;
  anyShortfall: boolean;
  mistTriggers: ResourceStripMistSummary[];
  activeRefundChargeCount: number;
  refundEventCount: number;
  activeOverflowPoolCount: number;
  cancelledSummonCount: number;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

export function formatHudNumber(value: number): string {
  if (!Number.isFinite(value)) return '0';
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

/**
 * 固有リソース種別を盤面左隣スロットの表示カテゴリ（サークルゲージ / スタック数）へデータ駆動分類する。
 * 特定キャラ ID には一切依存しない。
 */
export function classifySideGaugeResource(resourceType: string | undefined): SideGaugeKind | null {
  if (!resourceType) return null;
  const normalized = resourceType.trim().toLowerCase();
  if (
    normalized === '' ||
    normalized === 'energy' ||
    normalized === 'chief_energy' ||
    normalized === 'none' ||
    normalized === 'overlimit'
  ) {
    return null;
  }
  if (normalized === 'm_value' || normalized === 'inspiration') {
    return 'circle';
  }
  // book / mark / co_pupil（共瞳エネルギー等最大 90 級カウント系）を含むすべてのカウント系を汎用スタック表示へ分類
  return 'stack';
}

function resolveSideGaugeStyle(
  resourceType: string,
  kind: SideGaugeKind,
  locale: Locale
): { symbol: string; color: string; glowColor: string } {
  const normalized = resourceType.trim().toLowerCase();
  if (normalized === 'm_value') {
    return {
      symbol: 'M',
      color: '#fb7185',
      glowColor: '#ffe4e6',
    };
  }
  if (normalized === 'inspiration') {
    return {
      symbol: locale === 'en' ? 'IN' : '霊',
      color: '#c084fc',
      glowColor: '#f3e8ff',
    };
  }
  if (normalized === 'book') {
    return {
      symbol: locale === 'en' ? 'BK' : '書',
      color: '#38bdf8',
      glowColor: '#e0f2fe',
    };
  }
  if (normalized === 'mark') {
    return {
      symbol: locale === 'en' ? 'MK' : '印',
      color: '#38bdf8',
      glowColor: '#bae6fd',
    };
  }
  if (kind === 'circle') {
    return {
      symbol: '◎',
      color: '#22d3ee',
      glowColor: '#cffafe',
    };
  }
  return {
    symbol: '❖',
    color: '#2dd4bf',
    glowColor: '#ccfbf1',
  };
}

function buildSideGaugeModel(
  resourceType: string,
  current: number,
  max: number,
  isSpecialActive: boolean,
  locale: Locale
): SideGaugeModel | null {
  const kind = classifySideGaugeResource(resourceType);
  if (!kind) return null;

  const safeCurrent = Math.max(0, Number.isFinite(current) ? current : 0);
  const safeMax = Math.max(0, Number.isFinite(max) ? max : 0);
  const ratio = safeMax > 0 ? clamp01(safeCurrent / safeMax) : safeCurrent > 0 ? 1 : 0;
  const isFull = safeMax > 0 && safeCurrent + 1e-6 >= safeMax;
  const style = resolveSideGaugeStyle(resourceType, kind, locale);

  const displayInt = Math.floor(safeCurrent + 1e-6);
  const valueText =
    Math.abs(safeCurrent - displayInt) < 0.05 ? String(displayInt) : formatHudNumber(safeCurrent);

  // 2 桁最大 90（あるいは 3 桁）でも潰れない最小幅ヒントを算出
  const digitCount = valueText.length;
  const displayWidthHint =
    kind === 'circle'
      ? Math.max(20, 14 + digitCount * 4)
      : Math.max(26, 16 + digitCount * 6.5);

  return {
    kind,
    resourceType,
    current: safeCurrent,
    max: safeMax,
    ratio,
    isFull,
    isSpecialActive,
    valueText,
    symbol: style.symbol,
    color: style.color,
    glowColor: style.glowColor,
    displayWidthHint,
  };
}

function extractCompactChipLabel(rawLabel: string, locale: Locale): string {
  const trimmed = rawLabel.trim();
  if (!trimmed) return '?';

  // 日本語『【...】』または英語 `[...]` 内の状態名を最優先で抽出する
  const jpBracket = trimmed.match(/【([^】]+)】/);
  const enBracket = trimmed.match(/\[([^\]]+)\]/);
  const jpQuote = trimmed.match(/『([^』]+)』/);
  let core = (jpBracket?.[1] ?? enBracket?.[1] ?? jpQuote?.[1] ?? trimmed).trim();

  // 「〜・天道陣」のように中黒区切りがある場合は末尾の法陣・状態名を優先
  if (core.includes('・')) {
    const parts = core.split('・').map((p) => p.trim()).filter(Boolean);
    if (parts.length > 0) {
      core = parts[parts.length - 1]!;
    }
  }
  // 括弧補足（全角/半角）を除去
  core = core.replace(/[（(][^）)]*[）)]/g, '').trim();

  // 法陣系（人道陣 / 地道陣 / 天道陣 / Heaven Array / Earth Array / Human Array）を 1〜3 文字へ凝縮
  const jpArrayMatch = core.match(/^([天地人風火氷雷光闇])道?陣$/);
  if (jpArrayMatch?.[1]) {
    return `${jpArrayMatch[1]}陣`;
  }
  const enArrayMatch = core.match(/^([A-Za-z]+)\s+Array$/i);
  if (enArrayMatch?.[1]) {
    return enArrayMatch[1].slice(0, 3).toUpperCase();
  }

  const isAscii = /^[\x20-\x7e]+$/.test(core);
  if (isAscii) {
    const firstWord = core.split(/\s+/)[0] ?? core;
    return firstWord.length <= 4 ? firstWord : firstWord.slice(0, 4);
  }
  // 日本語・CJK は最大 2〜3 文字へ圧縮して 1 マス内に収める
  if (locale === 'ja') {
    return core.length <= 2 ? core : core.slice(0, 2);
  }
  return core.length <= 3 ? core : core.slice(0, 3);
}

function collectAllyTopBadges(input: ResolveAllyBoardHudInput, locale: Locale): BoardHudTopBadge[] {
  const { unitId, convict, allySnapshot, unitResource, battleSnapshot, dataset } = input;
  const badges: BoardHudTopBadge[] = [];
  const activeOwnedTokenKeys = new Set<string>();

  // 1. 単一移動トークンの現在所持マーカー（BattleSnapshot.mobileTokenBearers）
  if (battleSnapshot?.mobileTokenBearers) {
    for (const [tokenKey, bearerId] of Object.entries(battleSnapshot.mobileTokenBearers)) {
      if (bearerId !== unitId) continue;
      activeOwnedTokenKeys.add(tokenKey);
      const colonIdx = tokenKey.indexOf(':');
      const ownerId = colonIdx >= 0 ? tokenKey.slice(0, colonIdx) : '';
      const tokenId = colonIdx >= 0 ? tokenKey.slice(colonIdx + 1) : tokenKey;
      const ownerConvict = dataset?.convicts[ownerId];
      const tokenSpec = ownerConvict?.mobile_tokens?.find((t) => t.id === tokenId);
      const fullLabel = tokenSpec
        ? resolveLocalizedText(tokenSpec.label, locale, undefined, tokenId)
        : tokenId;
      const shortLabel = `◈${extractCompactChipLabel(fullLabel, locale)}`;
      badges.push({
        id: `token:${tokenKey}`,
        kind: 'mobile_token',
        shortLabel,
        fullLabel,
        color: '#ecfeff',
        bgColor: 'rgba(8, 51, 68, 0.94)',
        borderColor: '#22d3ee',
      });
    }
  }

  // 2. 移動トークン離脱後の残余バフインジケータ（例: P1 75F 残余持続）
  if (allySnapshot && allySnapshot.activeBuffs.length > 0) {
    const seenLingerTokens = new Set<string>();
    for (const buff of allySnapshot.activeBuffs) {
      if (!buff.mobileTokenId || !buff.isTokenLinger) continue;
      const tokenKey = `${buff.sourceUnitId}:${buff.mobileTokenId}`;
      if (activeOwnedTokenKeys.has(tokenKey) || seenLingerTokens.has(tokenKey)) continue;
      seenLingerTokens.add(tokenKey);
      const ownerConvict = dataset?.convicts[buff.sourceUnitId];
      const tokenSpec = ownerConvict?.mobile_tokens?.find((t) => t.id === buff.mobileTokenId);
      const tokenName = tokenSpec
        ? resolveLocalizedText(tokenSpec.label, locale, undefined, buff.mobileTokenId)
        : resolveLocalizedText(buff.modifier.label, locale, undefined, buff.mobileTokenId);
      const remF = buff.remainingF ?? 0;
      const shortLabel =
        locale === 'en' ? `~${remF}F` : `残${remF}F`;
      badges.push({
        id: `linger:${tokenKey}`,
        kind: 'token_linger',
        shortLabel,
        fullLabel: tokenName,
        color: '#a5f3fc',
        bgColor: 'rgba(15, 23, 42, 0.9)',
        borderColor: '#06b6d4',
        dashed: true,
        remainingF: buff.remainingF,
      });
    }
  }

  // 3. 開幕召喚キャンセル（例: 開幕ロック窓内の早期移動による消滅）
  if (unitResource?.openingSummonCancelled) {
    const summonLabel = resolveLocalizedText(
      unitResource.openingSummonCancelled.summonName,
      locale,
      undefined,
      unitResource.openingSummonCancelled.summonId
    );
    badges.push({
      id: `summon_cancel:${unitResource.openingSummonCancelled.summonId}`,
      kind: 'summon_cancelled',
      shortLabel: locale === 'en' ? 'LOST' : '召喚失',
      fullLabel: summonLabel,
      color: '#fecdd3',
      bgColor: 'rgba(127, 29, 29, 0.94)',
      borderColor: '#fb7185',
    });
  }

  // 4. 白値入替・形態変化バフ（例: swap_white_stats を持つ【破禁】等、完全データ駆動）
  if (allySnapshot) {
    const swapBuff = allySnapshot.activeBuffs.find(
      (b: ActiveBuffInstance) => b.sourceUnitId === unitId && Boolean(b.modifier.swap_white_stats)
    );
    if (swapBuff) {
      const fullLabel = resolveLocalizedText(swapBuff.modifier.label, locale, undefined, swapBuff.modifier.id);
      badges.push({
        id: `form:${swapBuff.modifier.id}`,
        kind: 'form_buff',
        shortLabel: extractCompactChipLabel(fullLabel, locale),
        fullLabel,
        color: '#fef3c7',
        bgColor: 'rgba(120, 53, 15, 0.94)',
        borderColor: '#fbbf24',
        remainingF: swapBuff.remainingF,
      });
    }
  }

  // 5. 切替式法陣・スタンス（convict.energy_recovery_bonuses の deactivated_by_actions 定義から完全データ駆動検出）
  const toggleableRegenBonus = convict?.energy_recovery_bonuses?.find(
    (b) => (b.deactivated_by_actions?.length ?? 0) > 0
  );
  if (convict && toggleableRegenBonus) {
    const lastUltId = allySnapshot?.lastUltId ?? null;
    const deactivatedBy = toggleableRegenBonus.deactivated_by_actions ?? [];
    const switchedOut = lastUltId !== null && deactivatedBy.includes(lastUltId);
    let fullLabel: string;
    let isActivated = false;
    if (switchedOut && lastUltId) {
      const switchedAction = convict.actions.find((a) => a.id === lastUltId);
      fullLabel = switchedAction
        ? resolveLocalizedText(switchedAction.name, locale, undefined, lastUltId)
        : lastUltId;
      isActivated = Boolean(
        allySnapshot?.activeBuffs.some(
          (b) => b.sourceUnitId === unitId && b.remainingF !== null && b.remainingF > 0
        )
      );
    } else {
      fullLabel = resolveLocalizedText(
        toggleableRegenBonus.label,
        locale,
        undefined,
        toggleableRegenBonus.id
      );
      isActivated = Boolean(
        input.resourceSnapshot?.activeUltRefundCharges.some((c) => c.bearerId === unitId)
      );
    }
    badges.push({
      id: `stance:${switchedOut ? lastUltId : toggleableRegenBonus.id}`,
      kind: 'stance_array',
      shortLabel: extractCompactChipLabel(fullLabel, locale),
      fullLabel,
      color: isActivated ? '#fef08a' : '#e0f2fe',
      bgColor: isActivated ? 'rgba(88, 28, 135, 0.94)' : 'rgba(15, 23, 42, 0.92)',
      borderColor: isActivated ? '#e879f9' : '#38bdf8',
    });
  }

  return badges.slice(0, MAX_BOARD_HUD_TOP_BADGES);
}

/**
 * 2D 盤面上の味方コマ頭上へ常時描画するリソース HUD モデルを純粋算出する。
 */
export function resolveAllyBoardHudModel(input: ResolveAllyBoardHudInput): AllyBoardHudModel {
  const locale = input.locale ?? DEFAULT_LOCALE;
  const { unitId, convict, allySnapshot, unitResource, secondaryResource } = input;

  const isStandardEgUnit = unitResource
    ? unitResource.resource === 'energy'
    : usesStandardEnergy(convict);

  let standardEnergyBar: StandardEnergyBarModel | null = null;
  if (isStandardEgUnit && unitResource && unitResource.max > 0) {
    const maxCharges = Math.max(1, unitResource.maxCharges || 1);
    const chargeCost = unitResource.chargeCost > 0 ? unitResource.chargeCost : unitResource.max / maxCharges;
    const fillRatio = clamp01(unitResource.current / unitResource.max);
    const segmentDividers: number[] = [];
    if (maxCharges > 1) {
      for (let i = 1; i < maxCharges; i += 1) {
        segmentDividers.push(i / maxCharges);
      }
    }
    const chargesAvailable = Math.max(0, Math.min(maxCharges, unitResource.chargesAvailable));
    const isReady = chargesAvailable >= 1 || unitResource.current + 1e-6 >= chargeCost;
    const isFull = unitResource.current + 1e-6 >= unitResource.max;

    let overflowPool: StandardEnergyOverflowPoolModel | null = null;
    if (unitResource.overflowCollector) {
      const oc = unitResource.overflowCollector;
      const ratio = oc.maxStorage > 0 ? clamp01(oc.stored / oc.maxStorage) : 0;
      const shortText = oc.disabledBySummonCancel
        ? locale === 'en'
          ? 'OFF'
          : '停止'
        : `+${oc.stored.toFixed(1)}/${formatHudNumber(oc.maxStorage)}`;
      overflowPool = {
        stored: oc.stored,
        maxStorage: oc.maxStorage,
        ratio,
        disabled: oc.disabledBySummonCancel,
        shortText,
      };
    }

    standardEnergyBar = {
      current: unitResource.current,
      max: unitResource.max,
      chargeCost,
      maxCharges,
      chargesAvailable,
      fillRatio,
      segmentDividers,
      isReady,
      isFull,
      chargesBadgeText: maxCharges > 1 ? `×${chargesAvailable}` : null,
      valueText: `${formatHudNumber(unitResource.current)}/${formatHudNumber(unitResource.max)}`,
      overflowPool,
    };
  }

  const hasSpecialFormBuff = Boolean(
    allySnapshot?.activeBuffs.some(
      (b) => b.sourceUnitId === unitId && Boolean(b.modifier.swap_white_stats)
    )
  );

  // 頭上左隣の固有リソース枠（サークルゲージ：m_value / inspiration、スタック数：book / mark / 最大90系）
  let sideGauge: SideGaugeModel | null = null;
  if (unitResource && classifySideGaugeResource(unitResource.resource) !== null) {
    sideGauge = buildSideGaugeModel(
      unitResource.resource,
      unitResource.current,
      unitResource.max,
      hasSpecialFormBuff,
      locale
    );
  } else if (secondaryResource && classifySideGaugeResource(secondaryResource.resourceType) !== null) {
    sideGauge = buildSideGaugeModel(
      secondaryResource.resourceType,
      secondaryResource.current,
      secondaryResource.max,
      Boolean(secondaryResource.isSpecialActive || hasSpecialFormBuff),
      locale
    );
  }

  const topBadges = collectAllyTopBadges(input, locale);

  let layoutMode: AllyBoardHudLayoutMode = 'none';
  if (standardEnergyBar && sideGauge) {
    layoutMode = 'bar_with_side';
  } else if (standardEnergyBar) {
    layoutMode = 'bar_only';
  } else if (sideGauge) {
    layoutMode = 'side_only';
  }

  return {
    unitId,
    layoutMode,
    standardEnergyBar,
    sideGauge,
    topBadges,
    hasShortfall: Boolean(unitResource?.hasShortfallUpToFrame),
    hasViolation: Boolean(unitResource?.hasViolationUpToFrame),
    hasAnyHud: layoutMode !== 'none' || topBadges.length > 0,
  };
}

export function resolvePotestasVisualLabel(
  potId: string,
  potName: string
): { symbol: string; short: string } {
  const symbol = potId.includes('empower')
    ? '⚡'
    : potId.includes('last_stand')
      ? '⚔'
      : potId.includes('overlimit')
        ? '✦'
        : potId.includes('dark_sound')
          ? '◉'
          : potId.includes('heal')
            ? '✚'
            : potId.includes('ignite')
              ? '✹'
              : potId.includes('link')
                ? '∞'
                : potId.includes('shield')
                  ? '◆'
                  : '★';
  const isAscii = /^[\x20-\x7e]+$/.test(potName);
  const short = isAscii
    ? potName.length <= 8
      ? potName
      : potName.split(/\s+/)[0]?.slice(0, 7) ?? potName.slice(0, 7)
    : potName.length <= 4
      ? potName
      : potName.slice(0, 4);
  return { symbol, short };
}

/**
 * 盤面右下の局長権能 HUD モデルを純粋算出する。
 * 通常権能（ひし形ドット配列）と【限界突破（overlimit）】（外周 0..100 赤弧＋右下赤丸バフスタック＆残り時間リング＋直下 ◆ 数字）の 2 モードを切替出力する。
 */
export function resolveChiefPotestasHudModel(
  input: ResolveChiefPotestasHudInput
): ChiefPotestasHudModel {
  const locale = input.locale ?? DEFAULT_LOCALE;
  const potestasId =
    input.potestas?.id ??
    input.potestasId ??
    input.resourceSnapshot?.equippedPotestasId ??
    'empower';
  const mode: ChiefPotestasHudMode = potestasId === 'overlimit' ? 'overlimit' : 'standard';

  const fullName = input.potestas
    ? resolveLocalizedText(input.potestas.name, locale, undefined, potestasId)
    : potestasId;
  const visual = resolvePotestasVisualLabel(potestasId, fullName);

  const energyCost = Math.max(0, input.potestas?.energy_cost ?? (mode === 'overlimit' ? 3 : 1));
  const maxEnergy = Math.max(
    1,
    input.resourceSnapshot?.chiefMaxEnergy ?? (mode === 'overlimit' ? 10 : 5)
  );
  const currentEnergy = Math.max(
    0,
    Math.min(maxEnergy, input.resourceSnapshot?.chiefEnergy ?? 3)
  );
  const canAfford = currentEnergy + 1e-6 >= energyCost;
  const hasShortfall = Boolean(input.resourceSnapshot?.chiefHasShortfallUpToFrame);

  // 通常権能モード時のひし形ドット（既定 5 個）
  const dots: ChiefPotestasDotState[] = [];
  if (mode === 'standard') {
    for (let i = 0; i < maxEnergy; i += 1) {
      const rawFill = clamp01(currentEnergy - i);
      dots.push({
        index: i,
        filled: rawFill >= 0.999,
        fillRatio: rawFill,
      });
    }
  }

  let overlimit: ChiefOverlimitHudDetail | null = null;
  if (mode === 'overlimit') {
    const gaugeValue = Math.max(0, Math.min(100, input.resourceSnapshot?.chiefOverlimitGauge ?? 0));
    const isEnergyCapReached = currentEnergy + 1e-6 >= maxEnergy;
    const isGaugePausedByCap = Boolean(
      input.resourceSnapshot?.chiefOverlimitPausedByCap || isEnergyCapReached
    );
    const gaugeRatio = clamp01(gaugeValue / 100);
    const buff = input.overlimitBuff ?? input.battleSnapshot?.overlimitBuff ?? null;
    const buffStacks = buff ? Math.max(0, Math.min(buff.maxStacks, buff.stacks)) : 0;
    const buffMaxStacks = buff ? Math.max(1, buff.maxStacks) : 10;
    const buffMaxDurationF = buff ? Math.max(1, buff.maxDurationF) : 90;
    const buffRemainingF = buff ? Math.max(0, buff.remainingF) : 0;
    const isBuffActive = buffStacks > 0 && buffRemainingF > 0;
    const buffRemainingRatio = isBuffActive ? clamp01(buffRemainingF / buffMaxDurationF) : 0;

    overlimit = {
      gaugeValue,
      gaugeRatio,
      isEnergyCapReached,
      isGaugePausedByCap,
      totalGained: input.resourceSnapshot?.chiefOverlimitTotalGained ?? 0,
      conversions: input.resourceSnapshot?.chiefOverlimitConversions ?? 0,
      buffStacks,
      buffMaxStacks,
      buffRemainingF,
      buffMaxDurationF,
      buffRemainingRatio,
      isBuffActive,
      diamondCountText: `◆ ${formatHudNumber(currentEnergy)}`,
    };
  }

  return {
    potestasId,
    mode,
    symbol: visual.symbol,
    shortLabel: visual.short,
    fullName,
    energyCost,
    currentEnergy,
    maxEnergy,
    canAfford,
    hasShortfall,
    dots,
    overlimit,
  };
}

/**
 * 左ペイン折りたたみ式 `ResourceHudStrip` の 1 行サマリバー向け集約モデルを純粋算出する。
 */
export function resolveResourceStripSummary(
  snapshot: ResourceFrameSnapshot
): ResourceStripSummaryModel {
  const unitList = Object.values(snapshot.units);
  const anyViolation = unitList.some((u) => u.hasViolationUpToFrame);
  const anyShortfall =
    snapshot.chiefHasShortfallUpToFrame || unitList.some((u) => u.hasShortfallUpToFrame);

  const mistTriggers: ResourceStripMistSummary[] = [];
  let activeOverflowPoolCount = 0;
  let cancelledSummonCount = 0;

  for (const unit of unitList) {
    for (const trig of unit.overlimitCrimebrandTriggers) {
      mistTriggers.push({
        crimebrandId: trig.crimebrandId,
        unitId: unit.unitId,
        accumulated: trig.accumulated,
        threshold: trig.threshold,
        remainingCooldownF: trig.remainingCooldownF,
        triggerCount: trig.triggerCount,
      });
    }
    if (unit.overflowCollector && !unit.overflowCollector.disabledBySummonCancel) {
      activeOverflowPoolCount += 1;
    }
    if (unit.openingSummonCancelled) {
      cancelledSummonCount += 1;
    }
  }

  const refundEventCount = snapshot.gainEventsUpToFrame.filter(
    (ev) => ev.kind === 'ult_energy_refund'
  ).length;

  return {
    chiefEnergy: snapshot.chiefEnergy,
    chiefMaxEnergy: snapshot.chiefMaxEnergy,
    isOverlimitEquipped: snapshot.isOverlimitEquipped,
    anyViolation,
    anyShortfall,
    mistTriggers,
    activeRefundChargeCount: snapshot.activeUltRefundCharges.length,
    refundEventCount,
    activeOverflowPoolCount,
    cancelledSummonCount,
  };
}
