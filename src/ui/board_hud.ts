// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import {
  applyReforgePassivePatches,
  checkRequires,
  formatAreaSpecLabel,
  resolveAreaTiles,
  resolveSnapshotUnitAttackRange,
  resolveSnapshotUnitAttackRangeTiles,
  resolveUnitReforge,
  type ActiveAllySummonSnapshot,
  type ActiveBuffInstance,
  type AllySnapshot,
  type BattleSnapshot,
  type MoveCountGainRecord,
  type MoveRestrictionInfo,
  type OverlimitBuffSnapshot,
  type ResourceFrameSnapshot,
  type UnitResourceFrameData,
} from '../engine/index.ts';
import { DEFAULT_LOCALE, resolveLocalizedText, translate, type Locale } from '../i18n/index.ts';
import {
  resolveStageInitialMoves,
  resolveStageMoveRestriction,
  usesStandardEnergy,
  type AreaSpec,
  type ChiefPotestas,
  type ConcreteAreaSpec,
  type Convict,
  type GameDataset,
  type GridPos,
  type ModifierSpec,
  type MoveRestrictionAnchor,
  type RosterEntry,
  type RosterFile,
  type Stage,
} from '../schema/index.ts';
import { getTendencyBg, getTendencyColor } from './view_helpers.ts';

export const MAX_BOARD_HUD_TOP_BADGES = 2;
/** 個別チャージ完了アイコンをバー右側へ横並び表示する最大数（これを超過時はコンパクト集約表示へ切替） */
export const MAX_INDIVIDUAL_CHARGE_ICONS = 3;
/** 浮動小数点演算誤差（例: 19.9999999）による満タン直前切り捨て落ちを防ぐ許容イプシロン */
export const ENERGY_CHARGE_EPSILON = 1e-6;

/**
 * 局長権能【限界突破】外周オーバーレイ SVG の座標・角度定数（SVG 標準の時計回り度数法: 3時=0°, 6時=90°, 9時=180°, 12時=270°）。
 * 限界突破ゲージを左上〜真上の部分弧（150°→270° / 時計の 8時→12時方向・120°区間）へ分離することで、
 * 右下（45° / 4時半方向）の【深層狂瞳】スタック赤丸バッジおよび真下（90° / 6時方向）の `◆ 数字` との干渉を幾何学的にゼロ化する。
 */
export const OVERLIMIT_HUD_VIEWBOX_SIZE = 112;
export const OVERLIMIT_HUD_CENTER = 56;
export const OVERLIMIT_ARC_RADIUS = 49.5;
export const OVERLIMIT_ARC_START_ANGLE_DEG = 150;
export const OVERLIMIT_ARC_END_ANGLE_DEG = 270;
export const OVERLIMIT_BUFF_BADGE_ANGLE_DEG = 45;
export const OVERLIMIT_BUFF_BADGE_DISTANCE = 42;
export const OVERLIMIT_BUFF_BADGE_OUTER_RADIUS = 16.5;
export const OVERLIMIT_BUFF_BADGE_RING_RADIUS = 14.2;

/** 局長権能 HUD 全体の基準サイズ（--ui-scale = 1.0 時の CSS px 相当） */
export const CHIEF_POTESTAS_ORB_DIAMETER_PX = 86;
export const CHIEF_POTESTAS_HUD_BOX_WIDTH_PX = 112;
export const CHIEF_POTESTAS_HUD_BOX_HEIGHT_PX = 136;

/** モバイル再生バー右端 2 段ぶち抜きスロット用・局長権能 HUD 基準サイズ（盤面タイル非重複） */
export const MOBILE_DOCK_CHIEF_SLOT_WIDTH_PX = 68;
export const MOBILE_DOCK_CHIEF_SLOT_HEIGHT_PX = 76;
export const MOBILE_DOCK_CHIEF_ORB_DIAMETER_PX = 50;
export const MOBILE_DOCK_CHIEF_SVG_SIZE_PX = 64;
export const MOBILE_DOCK_CHIEF_SVG_INSET_PX = -7;
export const MOBILE_DOCK_CHIEF_EG_BAR_HEIGHT_PX = 15;
export const MOBILE_DOCK_CHIEF_GAP_PX = 3;

export type ChiefPotestasDockTarget = 'board_overlay' | 'playback_bar';

export interface MobileDockChiefHudGeometry {
  slotWidthPx: number;
  slotHeightPx: number;
  orbDiameterPx: number;
  svgSizePx: number;
  svgInsetPx: number;
  svgScale: number;
  arcOuterRadiusPx: number;
  badgeCenterPx: { x: number; y: number };
  badgeOuterRadiusPx: number;
  badgeBottomRelativeToOrbBottomPx: number;
  egBarTopRelativeToOrbBottomPx: number;
  totalContentHeightPx: number;
  arcAndBadgeOverlap: boolean;
  fitsInSlotWidth: boolean;
  fitsInSlotHeight: boolean;
  overlapsBoardTiles: false;
}

/**
 * ビューポート種別に応じて局長権能 HUD の配置先を決定論的に返す。
 * - desktop: 盤面オーバーレイ（既存 86px・0px レイアウト不変）
 * - mobile（縦・横共通）: 再生バー右端 2 段ぶち抜きスロット（8×5 盤面タイル被り 0px 保証）
 */
export function resolveChiefPotestasDockTarget(isMobileViewport: boolean): ChiefPotestasDockTarget {
  return isMobileViewport ? 'playback_bar' : 'board_overlay';
}

/**
 * モバイル再生バー右端スロット（2 段ぶち抜き）へ収める局長権能 HUD の幾何学チェック値を純粋算出する。
 * オーブ直径 50px・外周限界突破 SVG 64px（viewBox 112×112 の比例縮小）・直下 EG バーが
 * スロット幅（68px）・高さ（76px）内へ見切れゼロで収まり、部分弧と右下バッジおよび EG バーが非交差であることを保証する。
 */
export function computeMobileDockChiefHudGeometry(): MobileDockChiefHudGeometry {
  const slotWidthPx = MOBILE_DOCK_CHIEF_SLOT_WIDTH_PX;
  const slotHeightPx = MOBILE_DOCK_CHIEF_SLOT_HEIGHT_PX;
  const orbDiameterPx = MOBILE_DOCK_CHIEF_ORB_DIAMETER_PX;
  const svgSizePx = MOBILE_DOCK_CHIEF_SVG_SIZE_PX;
  const svgInsetPx = MOBILE_DOCK_CHIEF_SVG_INSET_PX;
  const svgScale = svgSizePx / OVERLIMIT_HUD_VIEWBOX_SIZE;

  const arc = computeOverlimitArcGeometry(1);
  const badge = getOverlimitBuffBadgeGeometry();
  const arcAndBadgeOverlap = doCircularAngleRangesOverlap(
    arc.startAngleDeg,
    arc.endAngleDeg,
    badge.occupiedStartAngleDeg,
    badge.occupiedEndAngleDeg
  );

  // 最大発光ストローク幅（10.2 / 2 = 5.1）を含めた部分弧の最外半径（px）
  const arcOuterRadiusPx = (OVERLIMIT_ARC_RADIUS + 5.1) * svgScale;
  const badgeCenterPx = {
    x: badge.cx * svgScale,
    y: badge.cy * svgScale,
  };
  const badgeOuterRadiusPx = badge.outerRadius * svgScale;
  const orbRadiusPx = orbDiameterPx / 2;
  const svgCenterPx = svgSizePx / 2;
  const badgeBottomRelativeToOrbBottomPx =
    badgeCenterPx.y - svgCenterPx + badgeOuterRadiusPx - orbRadiusPx;
  const egBarTopRelativeToOrbBottomPx = MOBILE_DOCK_CHIEF_GAP_PX;
  const topOverhangPx = Math.max(0, -svgInsetPx);
  const totalContentHeightPx =
    topOverhangPx + orbDiameterPx + MOBILE_DOCK_CHIEF_GAP_PX + MOBILE_DOCK_CHIEF_EG_BAR_HEIGHT_PX;

  const fitsInSlotWidth =
    svgSizePx <= slotWidthPx &&
    arcOuterRadiusPx * 2 <= svgSizePx &&
    badgeCenterPx.x + badgeOuterRadiusPx <= svgSizePx;
  const fitsInSlotHeight =
    totalContentHeightPx <= slotHeightPx &&
    badgeCenterPx.y + badgeOuterRadiusPx <= svgSizePx;

  return {
    slotWidthPx,
    slotHeightPx,
    orbDiameterPx,
    svgSizePx,
    svgInsetPx,
    svgScale,
    arcOuterRadiusPx,
    badgeCenterPx,
    badgeOuterRadiusPx,
    badgeBottomRelativeToOrbBottomPx,
    egBarTopRelativeToOrbBottomPx,
    totalContentHeightPx,
    arcAndBadgeOverlap,
    fitsInSlotWidth,
    fitsInSlotHeight,
    overlapsBoardTiles: false,
  };
}

export interface OverlimitArcGeometryConfig {
  cx?: number;
  cy?: number;
  radius?: number;
  /** 始点角度（SVG 時計回り度数法: 3時=0°, 6時=90°, 9時=180°, 12時=270°）。既定 150°（8時方向） */
  startAngleDeg?: number;
  /** 終点角度（SVG 時計回り度数法）。既定 270°（12時方向・真上） */
  endAngleDeg?: number;
}

export interface OverlimitArcPoint {
  x: number;
  y: number;
  angleDeg: number;
}

export interface OverlimitArcGeometry {
  cx: number;
  cy: number;
  radius: number;
  startAngleDeg: number;
  endAngleDeg: number;
  sweepAngleDeg: number;
  ratio: number;
  totalLength: number;
  progressLength: number;
  strokeDasharray: string;
  strokeDashoffset: number;
  startPoint: OverlimitArcPoint;
  endPoint: OverlimitArcPoint;
  progressEndPoint: OverlimitArcPoint;
  /** 下地トラック弧（0%→100%）の SVG path d 属性 */
  trackPath: string;
  /** 現在進捗弧（ratio > 0 のみ非 null。0% 時の round cap 点残留を防止） */
  progressPath: string | null;
}

export interface OverlimitBuffBadgeGeometry {
  cx: number;
  cy: number;
  angleDeg: number;
  distance: number;
  outerRadius: number;
  ringRadius: number;
  ringCircumference: number;
  /** 中心から見たバッジ占有角度帯の開始角（度） */
  occupiedStartAngleDeg: number;
  /** 中心から見たバッジ占有角度帯の終了角（度） */
  occupiedEndAngleDeg: number;
}

export type ChiefPotestasHudPlacement = 'board_right' | 'board_below' | 'corner_clamped';

export interface ChiefPotestasHudLayoutInput {
  wrapW: number;
  wrapH: number;
  offsetX: number;
  offsetY: number;
  scale: number;
  cols: number;
  rows: number;
  cellSize: number;
  padX: number;
  padTop: number;
  uiScale: number;
  /** モバイル向け小型スケール係数（既定 1.0。例: 0.56 でコア直径約 56px） */
  hudScale?: number;
}

export interface ChiefPotestasHudLayout {
  left: number;
  top: number;
  width: number;
  height: number;
  /** 実描画される丸型コア直径（px） */
  coreDiameterPx: number;
  /** 適用された HUD スケール係数 */
  hudScale: number;
  placement: ChiefPotestasHudPlacement;
  /** キャラ横スキルポップアップ回避用の余白付き矩形 */
  avoidRect: { x: number; y: number; width: number; height: number };
}

export type SideGaugeKind = 'circle' | 'stack';

export interface SecondaryResourceVisualInput {
  resourceType: string;
  current: number;
  max: number;
  isSpecialActive?: boolean;
}

export type ChargeIndicatorMode = 'none' | 'icons' | 'compact';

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
  /** 発動可能チャージ数（Math.floor((current + 1e-6) / effectiveUltCost)） */
  readyCharges: number;
  /** 1 チャージ単位の進捗率 0..1（最大上限到達時は 1） */
  barFillRatio: number;
  /** 少なくとも 1 チャージ発動可能 */
  isReady: boolean;
  /** 最大エネルギー上限に到達して完全満タン */
  isMaxFull: boolean;
  /** バー右側のチャージ完了アイコン表示モード（0: none / 1..3: icons / >=4: compact） */
  chargeIconMode: ChargeIndicatorMode;
  /** 描画する個別スパークアイコン数（none: 0 / icons: 1..3 / compact: 1） */
  chargeIconCount: number;
  /** 多チャージ集約表示テキスト（readyCharges >= 4 時のみ '×N'、それ以外は null） */
  compactChargeText: string | null;
  /** 数値の簡潔表記（例: '20/20', '36/48'） */
  valueText: string;
  /** 毎秒自然回復レート（0 = 攻撃回復型など自然回復停止） */
  passiveEnergyRegenPerSec: number;
  /** 通常攻撃ヒット 1 回あたりの獲得 EG */
  energyGainOnNormalAttack: number;
  /** 自然回復 0 EG/s の攻撃回復型フラグ */
  isAttackRegenOnly: boolean;
  /** 溢れ EG 貯蔵プール（overflow_energy_collector 所持時） */
  overflowPool: StandardEnergyOverflowPoolModel | null;
}

export interface StandardEnergyBarLayoutIcon {
  cx: number;
  cy: number;
  rx: number;
  ry: number;
}

export interface StandardEnergyOverflowLayout {
  barX: number;
  barY: number;
  barW: number;
  barH: number;
  fillW: number;
  textX: number;
  textY: number;
}

export interface StandardEnergyHudLayoutInput {
  cx: number;
  hudPlateY: number;
  hudPlateH: number;
  cellSize: number;
  bar: StandardEnergyBarModel;
  sideGauge: SideGaugeModel | null;
}

export interface StandardEnergyHudLayout {
  plateX: number;
  plateW: number;
  sideCenterX: number | null;
  barX: number;
  barY: number;
  barW: number;
  barH: number;
  fillW: number;
  chargeIcons: StandardEnergyBarLayoutIcon[];
  compactTextPos: { x: number; y: number } | null;
  overflow: StandardEnergyOverflowLayout | null;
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
  | 'state_marker'
  | 'state_marker_promoted'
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
  /** 左上〜真上の部分弧（150°→270°）ジオメトリ算出結果 */
  arc: OverlimitArcGeometry;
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
  coreBreakRefundCount: number;
  activeOverflowPoolCount: number;
  cancelledSummonCount: number;
  remainingMoves: number | null;
  maxMoves: number | null;
  usedMoves: number;
  recoveredMoves: number;
  moveRestriction: MoveRestrictionInfo | null;
  hasMoveShortfall: boolean;
  hasMoveRestrictionViolation: boolean;
}

export interface StageMoveHudModel {
  hasMoveLimit: boolean;
  remainingMoves: number | null;
  maxMoves: number | null;
  usedMoves: number;
  recoveredMoves: number;
  isExhausted: boolean;
  isLow: boolean;
  hasRestriction: boolean;
  moveRestriction: MoveRestrictionInfo | null;
  restrictionShortLabel: string | null;
  restrictionAreaLabel: string | null;
  restrictionAnchorLabel: string | null;
  recentRecoveryEvents: MoveCountGainRecord[];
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

function normalizeAngleDeg(angleDeg: number): number {
  const mod = angleDeg % 360;
  return mod < 0 ? mod + 360 : mod;
}

/**
 * SVG 標準の時計回り度数法（3時=0°, 6時=90°, 9時=180°, 12時=270°）から直交座標 (x, y) を算出する。
 */
export function polarToCartesian(
  cx: number,
  cy: number,
  radius: number,
  angleDeg: number
): OverlimitArcPoint {
  const rad = (angleDeg * Math.PI) / 180;
  return {
    x: cx + radius * Math.cos(rad),
    y: cy + radius * Math.sin(rad),
    angleDeg: normalizeAngleDeg(angleDeg),
  };
}

/**
 * SVG の時計回り円弧パス（`sweep-flag = 1`）を生成する純粋関数。
 * `sweepAngleDeg <= 0` の場合は描画不要として null を返す。
 */
export function buildClockwiseSvgArcPath(
  cx: number,
  cy: number,
  radius: number,
  startAngleDeg: number,
  sweepAngleDeg: number
): string | null {
  if (!Number.isFinite(radius) || radius <= 0 || !Number.isFinite(sweepAngleDeg) || sweepAngleDeg <= 1e-6) {
    return null;
  }
  const clampedSweep = Math.min(359.999, sweepAngleDeg);
  const start = polarToCartesian(cx, cy, radius, startAngleDeg);
  const end = polarToCartesian(cx, cy, radius, startAngleDeg + clampedSweep);
  const largeArcFlag = clampedSweep > 180 ? 1 : 0;
  return `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${radius.toFixed(2)} ${radius.toFixed(2)} 0 ${largeArcFlag} 1 ${end.x.toFixed(2)} ${end.y.toFixed(2)}`;
}

/**
 * 【限界突破】外周ゲージ部分弧（既定: 8時方向 150° → 12時方向 270° の時計回り 120° アーク）の
 * 弧長・SVG パス・stroke-dasharray / stroke-dashoffset・端点を純粋算出する。
 */
export function computeOverlimitArcGeometry(
  ratio: number,
  config: OverlimitArcGeometryConfig = {}
): OverlimitArcGeometry {
  const cx = config.cx ?? OVERLIMIT_HUD_CENTER;
  const cy = config.cy ?? OVERLIMIT_HUD_CENTER;
  const radius = Math.max(1, config.radius ?? OVERLIMIT_ARC_RADIUS);
  const startAngleDeg = normalizeAngleDeg(config.startAngleDeg ?? OVERLIMIT_ARC_START_ANGLE_DEG);
  const endAngleDeg = normalizeAngleDeg(config.endAngleDeg ?? OVERLIMIT_ARC_END_ANGLE_DEG);
  const rawSweep = normalizeAngleDeg(endAngleDeg - startAngleDeg);
  const sweepAngleDeg = rawSweep > 1e-6 ? rawSweep : 120;

  const clampedRatio = clamp01(ratio);
  const totalLength = radius * ((sweepAngleDeg * Math.PI) / 180);
  const progressLength = totalLength * clampedRatio;
  const strokeDashoffset = Math.max(0, totalLength - progressLength);
  const strokeDasharray = `${totalLength.toFixed(2)} ${totalLength.toFixed(2)}`;

  const startPoint = polarToCartesian(cx, cy, radius, startAngleDeg);
  const endPoint = polarToCartesian(cx, cy, radius, startAngleDeg + sweepAngleDeg);
  const progressSweepDeg = sweepAngleDeg * clampedRatio;
  const progressEndPoint = polarToCartesian(cx, cy, radius, startAngleDeg + progressSweepDeg);

  const trackPath = buildClockwiseSvgArcPath(cx, cy, radius, startAngleDeg, sweepAngleDeg) ?? '';
  const progressPath =
    clampedRatio > 1e-6
      ? buildClockwiseSvgArcPath(cx, cy, radius, startAngleDeg, progressSweepDeg)
      : null;

  return {
    cx,
    cy,
    radius,
    startAngleDeg,
    endAngleDeg,
    sweepAngleDeg,
    ratio: clampedRatio,
    totalLength,
    progressLength,
    strokeDasharray,
    strokeDashoffset,
    startPoint,
    endPoint,
    progressEndPoint,
    trackPath,
    progressPath,
  };
}

/**
 * 右下（4〜5時方向・既定 45°）【深層狂瞳】スタック赤丸バッジの座標および占有角度帯を純粋算出する。
 */
export function getOverlimitBuffBadgeGeometry(
  centerX: number = OVERLIMIT_HUD_CENTER,
  centerY: number = OVERLIMIT_HUD_CENTER
): OverlimitBuffBadgeGeometry {
  const angleDeg = normalizeAngleDeg(OVERLIMIT_BUFF_BADGE_ANGLE_DEG);
  const distance = OVERLIMIT_BUFF_BADGE_DISTANCE;
  const outerRadius = OVERLIMIT_BUFF_BADGE_OUTER_RADIUS;
  const ringRadius = OVERLIMIT_BUFF_BADGE_RING_RADIUS;
  const pos = polarToCartesian(centerX, centerY, distance, angleDeg);
  const halfAngleRad = Math.asin(Math.min(1, outerRadius / distance));
  const halfAngleDeg = (halfAngleRad * 180) / Math.PI;
  return {
    cx: pos.x,
    cy: pos.y,
    angleDeg,
    distance,
    outerRadius,
    ringRadius,
    ringCircumference: 2 * Math.PI * ringRadius,
    occupiedStartAngleDeg: normalizeAngleDeg(angleDeg - halfAngleDeg),
    occupiedEndAngleDeg: normalizeAngleDeg(angleDeg + halfAngleDeg),
  };
}

function splitCircularRange(startDeg: number, endDeg: number): Array<[number, number]> {
  const s = normalizeAngleDeg(startDeg);
  const e = normalizeAngleDeg(endDeg);
  if (s <= e) {
    return [[s, e]];
  }
  return [
    [s, 360],
    [0, e],
  ];
}

/**
 * 円周上の 2 つの時計回り角度区間 [aStartDeg, aEndDeg] と [bStartDeg, bEndDeg] が
 * 交差（重複または端点接触）するかを厳密判定する。
 */
export function doCircularAngleRangesOverlap(
  aStartDeg: number,
  aEndDeg: number,
  bStartDeg: number,
  bEndDeg: number
): boolean {
  const aSegs = splitCircularRange(aStartDeg, aEndDeg);
  const bSegs = splitCircularRange(bStartDeg, bEndDeg);
  for (const [as, ae] of aSegs) {
    for (const [bs, be] of bSegs) {
      if (as <= be + 1e-6 && bs <= ae + 1e-6) {
        return true;
      }
    }
  }
  return false;
}

/**
 * 盤面ラッパー（`.board-canvas-wrap`）内における局長権能 HUD の盤面寄り配置座標を純粋算出する。
 * - 横長・ワイド／4K 画面：8×5 グリッド右外縁のすぐ右脇へ寄り添わせ、右端孤立と右下タイル被りを同時に解消する。
 * - 縦長画面：8×5 グリッド下端のすぐ下・右端揃えへ配置し、右下タイルとの重なりを避けつつ盤面へ寄り添わせる。
 * - 狭小モバイル画面（320px〜360px 縦画面・height <= 420px 横画面含む）：
 *   コンテナ幅／高さを超えないスケール補正と 4 辺内包クランプ（0 <= left, left + width <= wrapW,
 *   0 <= top, top + height <= wrapH）を常時保証し、右端・下端の見切れを構造的に防止する。
 */
export function computeChiefPotestasHudLayout(
  input: ChiefPotestasHudLayoutInput
): ChiefPotestasHudLayout {
  const uiScale = Number.isFinite(input.uiScale) && input.uiScale > 0 ? input.uiScale : 1;
  const hudScale =
    input.hudScale !== undefined && Number.isFinite(input.hudScale) && input.hudScale > 0
      ? input.hudScale
      : 1;
  const wrapW = Number.isFinite(input.wrapW) && input.wrapW > 0 ? input.wrapW : 0;
  const wrapH = Number.isFinite(input.wrapH) && input.wrapH > 0 ? input.wrapH : 0;

  let effScale = uiScale * hudScale;
  let effectiveHudScale = hudScale;
  let width = Math.round(CHIEF_POTESTAS_HUD_BOX_WIDTH_PX * effScale);
  let height = Math.round(CHIEF_POTESTAS_HUD_BOX_HEIGHT_PX * effScale);

  // 極小コンテナ（狭小モバイル横画面など）でも HUD 全体が必ず領域内へ収まるよう比率縮小
  if (wrapW > 0 && wrapH > 0 && (width > wrapW || height > wrapH)) {
    const fitRatio = Math.min(1, wrapW / Math.max(1, width), wrapH / Math.max(1, height));
    effScale *= fitRatio;
    effectiveHudScale *= fitRatio;
    width = Math.min(Math.floor(wrapW), Math.round(CHIEF_POTESTAS_HUD_BOX_WIDTH_PX * effScale));
    height = Math.min(Math.floor(wrapH), Math.round(CHIEF_POTESTAS_HUD_BOX_HEIGHT_PX * effScale));
  }

  const coreDiameterPx = Math.round(100 * effScale);
  const edgeMarginX = Math.round(10 * effScale);
  const edgeMarginY = Math.round(8 * effScale);
  const rightGap = Math.round(10 * effScale);
  const bottomGap = Math.round(6 * effScale);

  const gridRight = input.offsetX + (input.padX + input.cols * input.cellSize) * input.scale;
  const gridBottom = input.offsetY + (input.padTop + input.rows * input.cellSize) * input.scale;

  const safeEdgeX = Math.max(0, Math.min(edgeMarginX, Math.floor((wrapW - width) / 2)));
  const safeEdgeY = Math.max(0, Math.min(edgeMarginY, Math.floor((wrapH - height) / 2)));
  const maxLeft = Math.max(0, wrapW - width - safeEdgeX);
  const maxTop = Math.max(0, wrapH - height - safeEdgeY);

  const roomOnRight = wrapW - safeEdgeX - (gridRight + rightGap);
  const roomBelow = wrapH - safeEdgeY - (gridBottom + bottomGap);

  let placement: ChiefPotestasHudPlacement;
  let rawLeft: number;
  let rawTop: number;

  if (roomOnRight >= width * 0.72) {
    placement = 'board_right';
    rawLeft = gridRight + rightGap;
    rawTop = gridBottom - height + Math.round(14 * effScale);
  } else if (roomBelow >= height * 0.72) {
    placement = 'board_below';
    rawLeft = gridRight - width;
    rawTop = gridBottom + bottomGap;
  } else {
    placement = 'corner_clamped';
    rawLeft = Math.min(gridRight + rightGap, maxLeft);
    rawTop = Math.min(gridBottom - height + Math.round(14 * effScale), maxTop);
  }

  const hardMaxLeft = Math.max(0, wrapW - width);
  const hardMaxTop = Math.max(0, wrapH - height);
  const left = Math.max(0, Math.min(hardMaxLeft, Math.max(safeEdgeX, Math.min(maxLeft, Math.round(rawLeft)))));
  const top = Math.max(0, Math.min(hardMaxTop, Math.max(safeEdgeY, Math.min(maxTop, Math.round(rawTop)))));
  const avoidPad = Math.round(6 * effScale);

  return {
    left,
    top,
    width,
    height,
    coreDiameterPx,
    hudScale: effectiveHudScale,
    placement,
    avoidRect: {
      x: left - avoidPad,
      y: top - avoidPad,
      width: width + avoidPad * 2,
      height: height + avoidPad * 2,
    },
  };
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

  // 2b. 複数所持上限付き永続状態マーカー（BattleSnapshot.stateMarkerBearers / stateMarkerPromotedBearers、例: 【雨滴】／【活性化】）
  if (battleSnapshot?.stateMarkerBearers) {
    for (const [mkKey, bearers] of Object.entries(battleSnapshot.stateMarkerBearers)) {
      if (!bearers.includes(unitId)) continue;
      const colonIdx = mkKey.indexOf(':');
      const ownerId = colonIdx >= 0 ? mkKey.slice(0, colonIdx) : '';
      const markerId = colonIdx >= 0 ? mkKey.slice(colonIdx + 1) : mkKey;
      const ownerConvict = dataset?.convicts[ownerId];
      const markerSpec = ownerConvict?.state_markers?.find((m) => m.id === markerId);
      const promotedMap = battleSnapshot.stateMarkerPromotedBearers?.[mkKey];
      const isPromoted = Boolean(promotedMap && unitId in promotedMap);
      const promotedRemF = isPromoted ? (promotedMap?.[unitId] ?? null) : null;

      if (isPromoted && markerSpec?.promote) {
        const promLabel = resolveLocalizedText(
          markerSpec.promote.label,
          locale,
          undefined,
          markerSpec.promote.id
        );
        badges.push({
          id: `marker_prom:${mkKey}`,
          kind: 'state_marker_promoted',
          shortLabel: `⚡${extractCompactChipLabel(promLabel, locale)}`,
          fullLabel: promLabel,
          color: '#fef08a',
          bgColor: 'rgba(88, 28, 135, 0.94)',
          borderColor: '#f59e0b',
          remainingF: promotedRemF,
        });
      } else {
        const baseLabel = markerSpec
          ? resolveLocalizedText(markerSpec.label, locale, undefined, markerId)
          : markerId;
        badges.push({
          id: `marker:${mkKey}`,
          kind: 'state_marker',
          shortLabel: `◈${extractCompactChipLabel(baseLabel, locale)}`,
          fullLabel: baseLabel,
          color: '#e0f2fe',
          bgColor: 'rgba(12, 74, 110, 0.94)',
          borderColor: '#38bdf8',
        });
      }
    }
  }

  // 2c. 状態フラグバフ（術者自身の専属【解放】や、【護衛】残スタック等の is_state_flag_only バフ）
  if (allySnapshot) {
    for (const buff of allySnapshot.activeBuffs) {
      if (!buff.modifier.is_state_flag_only) continue;
      const isStackedCounter = Boolean(buff.modifier.stack && buff.modifier.stack.max > 1);
      if (buff.sourceUnitId !== unitId && !isStackedCounter) continue;
      const fullLabel = resolveLocalizedText(
        buff.modifier.label,
        locale,
        undefined,
        buff.modifier.id
      );
      const compactBase = extractCompactChipLabel(fullLabel, locale);
      badges.push({
        id: `state_flag:${buff.sourceUnitId}:${buff.modifier.id}`,
        kind: 'form_buff',
        shortLabel: isStackedCounter ? `${compactBase}×${buff.stacks}` : compactBase,
        fullLabel: isStackedCounter ? `${fullLabel} (${buff.stacks}/${buff.modifier.stack?.max ?? buff.stacks})` : fullLabel,
        color: isStackedCounter ? '#fef3c7' : '#f5d0fe',
        bgColor: isStackedCounter ? 'rgba(120, 53, 15, 0.94)' : 'rgba(88, 28, 135, 0.94)',
        borderColor: isStackedCounter ? '#f59e0b' : '#e879f9',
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

export interface ComputeStandardEnergyBarInput {
  currentEnergy: number;
  maxEnergyCap: number;
  effectiveUltCost: number;
  maxCharges?: number;
  passiveEnergyRegenPerSec?: number;
  energyGainOnNormalAttack?: number;
  overflowPool?: StandardEnergyOverflowPoolModel | null;
}

/**
 * 実機準拠の「1 チャージ単位進捗バー ＋ バー右側のチャージ完了アイコン点灯」モデルを純粋算出する。
 *
 * 浮動小数点エッジケース防止:
 * `currentEnergy = 19.9999999`, `effectiveUltCost = 20` のように満タン直前の誤差で `readyCharges = 1`
 * と判定された直後に `currentEnergy % effectiveUltCost` を用いると `19.9999999 / 20 ≈ 1.0` へ
 * ラップアラウンドしてしまうため、確定済み `readyCharges` 分を差し引いた
 * `Math.max(0, safeCurrent - readyCharges * chargeCost) / chargeCost` で端数進捗を算出する。
 */
export function computeStandardEnergyBarModel(
  input: ComputeStandardEnergyBarInput
): StandardEnergyBarModel {
  const safeMax = Math.max(0, Number.isFinite(input.maxEnergyCap) ? input.maxEnergyCap : 0);
  const safeCurrent = Math.max(
    0,
    Number.isFinite(input.currentEnergy) ? input.currentEnergy : 0
  );
  const maxCharges = Math.max(1, Math.floor(input.maxCharges ?? 1));
  const chargeCost =
    Number.isFinite(input.effectiveUltCost) && input.effectiveUltCost > 0
      ? input.effectiveUltCost
      : safeMax > 0
        ? safeMax / maxCharges
        : 0;

  // 将来の消費減少バフ等で maxEnergyCap / effectiveUltCost が maxCharges を上回る場合も自然に追従する
  const readyCharges =
    chargeCost > 0
      ? Math.max(0, Math.floor((safeCurrent + ENERGY_CHARGE_EPSILON) / chargeCost))
      : 0;

  const isMaxFull = safeMax > 0 && safeCurrent >= safeMax - ENERGY_CHARGE_EPSILON;
  const isReady = readyCharges >= 1;

  let barFillRatio: number;
  if (isMaxFull) {
    barFillRatio = 1;
  } else if (chargeCost > 0) {
    const remainder = Math.max(0, safeCurrent - readyCharges * chargeCost);
    barFillRatio = clamp01(remainder / chargeCost);
  } else {
    barFillRatio = safeMax > 0 ? clamp01(safeCurrent / safeMax) : 0;
  }

  let chargeIconMode: ChargeIndicatorMode;
  let chargeIconCount: number;
  let compactChargeText: string | null;
  if (readyCharges <= 0) {
    chargeIconMode = 'none';
    chargeIconCount = 0;
    compactChargeText = null;
  } else if (readyCharges <= MAX_INDIVIDUAL_CHARGE_ICONS) {
    chargeIconMode = 'icons';
    chargeIconCount = readyCharges;
    compactChargeText = null;
  } else {
    chargeIconMode = 'compact';
    chargeIconCount = 1;
    compactChargeText = `×${readyCharges}`;
  }

  const passiveEnergyRegenPerSec = input.passiveEnergyRegenPerSec ?? 1;
  const energyGainOnNormalAttack = input.energyGainOnNormalAttack ?? 0;

  return {
    current: safeCurrent,
    max: safeMax,
    chargeCost,
    maxCharges,
    readyCharges,
    barFillRatio,
    isReady,
    isMaxFull,
    chargeIconMode,
    chargeIconCount,
    compactChargeText,
    valueText: `${formatHudNumber(safeCurrent)}/${formatHudNumber(safeMax)}`,
    passiveEnergyRegenPerSec,
    energyGainOnNormalAttack,
    isAttackRegenOnly: passiveEnergyRegenPerSec === 0,
    overflowPool: input.overflowPool ?? null,
  };
}

/**
 * 2D 盤面 1 マス内（幅 `<= cellSize - 2`）に通常 EG 横バー・右側チャージ完了アイコン群・
 * 左隣固有サブリソース・直下溢れ EG 貯蔵プールを重なりゼロで収める SVG 座標レイアウトを純粋算出する。
 */
export function computeStandardEnergyHudLayout(
  input: StandardEnergyHudLayoutInput
): StandardEnergyHudLayout {
  const { cx, hudPlateY, hudPlateH, cellSize, bar, sideGauge } = input;
  const hasSide = Boolean(sideGauge);
  const hasOverflow = Boolean(bar.overflowPool);
  const maxPlateW = Math.max(44, cellSize - 2);

  const sideReserveW = sideGauge ? (sideGauge.kind === 'circle' ? 14.0 : 21.5) : 0;
  const padX = hasSide ? 3.0 : 3.5;

  // 右側チャージアイコン群の寸法（左隣サブリソース併用時はややコンパクトにしてバー幅を確保）
  const iconRx = hasSide ? 2.6 : 2.95;
  const iconRy = hasOverflow ? 3.15 : hasSide ? 3.2 : 3.65;
  const iconGapFromBar = hasSide ? 2.2 : 2.6;
  const iconStep = hasSide ? 5.8 : 6.6;

  let chargeReserveW = 0;
  if (bar.chargeIconMode === 'icons' && bar.chargeIconCount > 0) {
    chargeReserveW = iconGapFromBar + iconRx * 2 + (bar.chargeIconCount - 1) * iconStep;
  } else if (bar.chargeIconMode === 'compact' && bar.compactChargeText) {
    const compactTextW = Math.max(10.5, bar.compactChargeText.length * 4.9 + 1.5);
    chargeReserveW = iconGapFromBar + iconRx * 2 + 1.4 + compactTextW;
  }

  let plateW: number;
  if (hasSide) {
    plateW = Math.min(maxPlateW, 72);
  } else if (bar.chargeIconMode === 'none') {
    plateW = Math.min(maxPlateW, 54);
  } else if (bar.chargeIconMode === 'icons') {
    const desired = 50 + chargeReserveW;
    plateW = Math.min(maxPlateW, Math.round(desired));
  } else {
    plateW = Math.min(maxPlateW, 70);
  }

  const plateX = cx - plateW / 2;
  const sideCenterX = hasSide ? plateX + 2.2 + sideReserveW / 2 : null;

  const barX = plateX + padX + sideReserveW;
  const barW = Math.max(18, plateW - padX * 2 - sideReserveW - chargeReserveW);
  const barH = hasOverflow ? 4.8 : 5.4;
  const barY = hasOverflow ? hudPlateY + 2.0 : hudPlateY + (hudPlateH - barH) / 2;
  const barCenterY = barY + barH / 2;
  const fillW = Math.max(0, barW * bar.barFillRatio);

  const chargeIcons: StandardEnergyBarLayoutIcon[] = [];
  let compactTextPos: { x: number; y: number } | null = null;
  if (bar.chargeIconMode === 'icons' && bar.chargeIconCount > 0) {
    const firstIconCx = barX + barW + iconGapFromBar + iconRx;
    for (let i = 0; i < bar.chargeIconCount; i += 1) {
      chargeIcons.push({
        cx: firstIconCx + i * iconStep,
        cy: barCenterY,
        rx: iconRx,
        ry: iconRy,
      });
    }
  } else if (bar.chargeIconMode === 'compact' && bar.compactChargeText) {
    const firstIconCx = barX + barW + iconGapFromBar + iconRx;
    chargeIcons.push({
      cx: firstIconCx,
      cy: barCenterY,
      rx: iconRx,
      ry: iconRy,
    });
    compactTextPos = {
      x: plateX + plateW - padX + 0.5,
      y: barCenterY + 2.4,
    };
  }

  // 溢れ EG 貯蔵プールはメインバー＋右側アイコン群の直下へ完全垂直分離して配置する
  let overflow: StandardEnergyOverflowLayout | null = null;
  if (bar.overflowPool) {
    const subBarY = hudPlateY + 9.2;
    const subBarH = 2.6;
    const textReserveW = 19;
    const availW = plateW - padX * 2 - sideReserveW;
    const subBarW = Math.max(16, availW - textReserveW);
    const subFillW = bar.overflowPool.disabled ? 0 : Math.max(0, subBarW * bar.overflowPool.ratio);
    overflow = {
      barX,
      barY: subBarY,
      barW: subBarW,
      barH: subBarH,
      fillW: subFillW,
      textX: plateX + plateW - padX + 0.4,
      textY: subBarY + 3.2,
    };
  }

  return {
    plateX,
    plateW,
    sideCenterX,
    barX,
    barY,
    barW,
    barH,
    fillW,
    chargeIcons,
    compactTextPos,
    overflow,
  };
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
    const chargeCost =
      unitResource.chargeCost > 0 ? unitResource.chargeCost : unitResource.max / maxCharges;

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

    standardEnergyBar = computeStandardEnergyBarModel({
      currentEnergy: unitResource.current,
      maxEnergyCap: unitResource.max,
      effectiveUltCost: chargeCost,
      maxCharges,
      passiveEnergyRegenPerSec: unitResource.passiveEnergyRegenPerSec ?? 1,
      energyGainOnNormalAttack: unitResource.energyGainOnNormalAttack ?? 0,
      overflowPool,
    });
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
      arc: computeOverlimitArcGeometry(isEnergyCapReached ? 1 : gaugeRatio),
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
  const coreBreakRefundCount = snapshot.gainEventsUpToFrame.filter(
    (ev) => ev.kind === 'core_break_refund'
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
    coreBreakRefundCount,
    activeOverflowPoolCount,
    cancelledSummonCount,
    remainingMoves: snapshot.remainingMoves,
    maxMoves: snapshot.maxMoves,
    usedMoves: snapshot.usedMoves,
    recoveredMoves: snapshot.recoveredMoves,
    moveRestriction: snapshot.moveRestriction,
    hasMoveShortfall: snapshot.hasMoveShortfallUpToFrame,
    hasMoveRestrictionViolation: snapshot.hasMoveRestrictionViolationUpToFrame,
  };
}

/**
 * 移動範囲制限エリアの短縮表示ラベルを多言語整形する純粋ヘルパ。
 */
export function formatMoveRestrictionShortLabel(
  area: ConcreteAreaSpec,
  locale: Locale = DEFAULT_LOCALE
): string {
  if (typeof area === 'string') {
    switch (area) {
      case 'diamond_5':
      case 'cross':
        return translate(locale, 'moveRestrict.short.diamond_5');
      case 'diamond':
        return translate(locale, 'moveRestrict.short.diamond');
      case 'grid_3x3':
        return translate(locale, 'moveRestrict.short.grid_3x3');
      case 'single':
      case 'tile':
      case 'self':
      case 'target_unit':
        return translate(locale, 'moveRestrict.short.single');
      case 'front_3x4':
        return translate(locale, 'moveRestrict.short.front_3x4');
      case 'row_col':
        return translate(locale, 'moveRestrict.short.row_col');
      default:
        return formatAreaSpecLabel(area);
    }
  }
  return formatAreaSpecLabel(area);
}

/**
 * 移動範囲制限の基準点（unit / board）の表示ラベルを多言語整形する純粋ヘルパ。
 */
export function formatMoveRestrictionAnchorLabel(
  anchor: MoveRestrictionAnchor,
  locale: Locale = DEFAULT_LOCALE
): string {
  return anchor === 'board'
    ? translate(locale, 'moveRestrict.anchor.board')
    : translate(locale, 'moveRestrict.anchor.unit');
}

/**
 * 盤面ヘッダ・モバイル HUD・リソースストリップ向けのステージ移動回数＆移動制限表示モデルを純粋算出する。
 */
export function resolveStageMoveHudModel(input: {
  stage: Pick<Stage, 'move_limit' | 'initial_moves' | 'move_restriction' | 'move_restriction_anchor'>;
  resourceSnapshot?: ResourceFrameSnapshot | null;
  battleSnapshot?: Pick<
    BattleSnapshot,
    'remainingMoves' | 'maxMoves' | 'usedMoves' | 'moveRestriction'
  > | null;
  locale?: Locale;
}): StageMoveHudModel {
  const locale = input.locale ?? DEFAULT_LOCALE;
  const maxMoves =
    input.resourceSnapshot?.maxMoves ??
    input.battleSnapshot?.maxMoves ??
    (input.stage.move_limit !== undefined ? Math.max(0, Math.floor(input.stage.move_limit)) : null);
  const hasMoveLimit = maxMoves !== null;
  const remainingMoves = hasMoveLimit
    ? (input.battleSnapshot?.remainingMoves ??
      input.resourceSnapshot?.remainingMoves ??
      resolveStageInitialMoves(input.stage))
    : null;
  const usedMoves = input.battleSnapshot?.usedMoves ?? input.resourceSnapshot?.usedMoves ?? 0;
  const recoveredMoves = input.resourceSnapshot?.recoveredMoves ?? 0;
  const isExhausted = hasMoveLimit && remainingMoves !== null && remainingMoves <= 0;
  const lowThreshold =
    maxMoves !== null && maxMoves > 0 ? Math.min(5, Math.max(1, Math.floor(maxMoves * 0.2))) : 0;
  const isLow =
    hasMoveLimit &&
    !isExhausted &&
    remainingMoves !== null &&
    lowThreshold > 0 &&
    remainingMoves <= lowThreshold;

  const moveRestriction =
    input.resourceSnapshot?.moveRestriction ??
    input.battleSnapshot?.moveRestriction ??
    resolveStageMoveRestriction(input.stage);
  const hasRestriction = moveRestriction !== null;
  const restrictionShortLabel = moveRestriction
    ? formatMoveRestrictionShortLabel(moveRestriction.area, locale)
    : null;
  const restrictionAreaLabel = moveRestriction ? formatAreaSpecLabel(moveRestriction.area) : null;
  const restrictionAnchorLabel = moveRestriction
    ? formatMoveRestrictionAnchorLabel(moveRestriction.anchor, locale)
    : null;
  const recentRecoveryEvents = input.resourceSnapshot
    ? input.resourceSnapshot.moveGainEventsUpToFrame.slice(-5)
    : [];

  return {
    hasMoveLimit,
    remainingMoves,
    maxMoves,
    usedMoves,
    recoveredMoves,
    isExhausted,
    isLow,
    hasRestriction,
    moveRestriction,
    restrictionShortLabel,
    restrictionAreaLabel,
    restrictionAnchorLabel,
    recentRecoveryEvents,
  };
}

// =============================================================================
// 味方召喚物トークン描画モデル ＆ フォーカス現在有効射程・空間オーラ範囲オーバーレイ
// =============================================================================

export type AllySummonTileCoexistence =
  | 'solo'
  | 'with_ally'
  | 'with_enemy'
  | 'with_giant_boss'
  | 'crowded';

export interface BoardSummonAuraSummary {
  modifierId: string;
  label: string;
  area: AreaSpec;
  areaLabel: string;
  maxStacks: number;
  targetFilter: 'all_allies' | 'ally_convicts';
  isAllBoard: boolean;
  isActive: boolean;
  inactiveReason?: string;
}

export interface BoardAllySummonToken {
  instanceId: string;
  summonId: string;
  name: string;
  shortName: string;
  ownerUnitId: string;
  ownerName: string;
  ownerColor: string;
  ownerBg: string;
  pos: GridPos;
  spawnedAtF: number;
  expiresAtF: number | null;
  remainingF: number | null;
  isPermanent: boolean;
  movable: boolean;
  coexistence: AllySummonTileCoexistence;
  sameTileSummonIndex: number;
  sameTileSummonCount: number;
  /** タイル中心 (cx, cy) からの SVG 座標系オフセット（BOARD_CELL_SIZE = 74 基準） */
  offsetX: number;
  offsetY: number;
  /** 同マス共存時はコンパクト配置にして味方 D&D・オンユニット HUD を非干渉保護する */
  isCompact: boolean;
  isSelected: boolean;
  isHovered: boolean;
  isOwnerFocused: boolean;
  activeAuras: BoardSummonAuraSummary[];
  inactiveAuras: BoardSummonAuraSummary[];
}

export interface ResolveBoardAllySummonTokensInput {
  snapshot: Pick<BattleSnapshot, 'allySummons' | 'allies' | 'enemies' | 'fps'>;
  dataset: GameDataset;
  roster?: RosterFile;
  board?: { cols: number; rows: number };
  locale?: Locale;
  selectedSummonInstanceId?: string | null;
  hoveredSummonInstanceId?: string | null;
  focusedOwnerUnitId?: string | null;
}

export type BoardFocusTarget =
  | { kind: 'ally'; unitId: string }
  | { kind: 'ally_summon'; instanceId: string };

export type BoardFocusSuppressionReason =
  | 'skill_preview'
  | 'unit_drag'
  | 'move_guide'
  | 'tile_pick'
  | 'stage_edit';

export interface BoardFocusOverlaySuppression {
  hasSkillPreview?: boolean;
  isUnitDragging?: boolean;
  hasMoveRestrictionGuide?: boolean;
  isPickingTile?: boolean;
  isStageEditing?: boolean;
}

export type SpatialAuraTileKind = 'body_only' | 'summon_only' | 'overlap';

export interface ClassifiedSpatialAuraTile {
  pos: GridPos;
  kind: SpatialAuraTileKind;
  sourceCount: number;
  effectiveStacks: number;
}

export interface BoardSpatialAuraOverlay {
  modifierId: string;
  label: string;
  ownerUnitId: string;
  area: AreaSpec;
  areaLabel: string;
  maxStacks: number;
  targetFilter: 'all_allies' | 'ally_convicts';
  isAllBoard: boolean;
  bodyTiles: GridPos[];
  summonTiles: GridPos[];
  overlapTiles: GridPos[];
  tiles: ClassifiedSpatialAuraTile[];
  emittingSummonInstanceIds: string[];
  maxActiveStacksOnBoard: number;
}

export interface BoardFocusRangeOverlay {
  focus: BoardFocusTarget | null;
  focusSource: 'hover' | 'select' | null;
  isSuppressed: boolean;
  suppressedReason: BoardFocusSuppressionReason | null;
  ownerUnitId: string | null;
  ownerColor: string | null;
  linkedOwnerUnitId: string | null;
  linkedSummonInstanceIds: string[];
  hasAttackRange: boolean;
  attackRangeHasDynamicPatches: boolean;
  attackRangeIsAllBoard: boolean;
  attackRangeLabel: string | null;
  attackRangeTiles: GridPos[];
  spatialAuras: BoardSpatialAuraOverlay[];
}

export interface ResolveBoardFocusRangeOverlayInput {
  dataset: GameDataset;
  roster: RosterFile;
  snapshot: BattleSnapshot;
  board?: { cols: number; rows: number };
  hoveredAllyId?: string | null;
  selectedAllyId?: string | null;
  hoveredAllySummonId?: string | null;
  selectedAllySummonId?: string | null;
  suppression?: BoardFocusOverlaySuppression;
  locale?: Locale;
}

function formatCompactSummonName(name: string): string {
  const trimmed = name.trim();
  if (trimmed.length === 0) return '?';
  const isAscii = /^[\x20-\x7e]+$/.test(trimmed);
  if (isAscii) {
    return trimmed.length <= 9 ? trimmed : `${trimmed.slice(0, 8)}…`;
  }
  return trimmed.length <= 4 ? trimmed : `${trimmed.slice(0, 4)}…`;
}

function resolveAllySummonLocalizedName(
  summon: ActiveAllySummonSnapshot,
  dataset: GameDataset,
  locale: Locale
): string {
  const convict = dataset.convicts[summon.sourceUnitId];
  if (convict) {
    for (const mts of convict.move_triggered_summons ?? []) {
      if (mts.summon_id === summon.summonId && mts.label !== undefined) {
        return resolveLocalizedText(mts.label, locale, undefined, summon.label || summon.summonId);
      }
    }
    for (const action of convict.actions) {
      for (const ev of action.events) {
        for (const eff of ev.effects) {
          if (
            eff.type === 'summon' &&
            eff.summon_id === summon.summonId &&
            eff.label !== undefined
          ) {
            return resolveLocalizedText(
              eff.label,
              locale,
              undefined,
              summon.label || summon.summonId
            );
          }
        }
      }
    }
  }
  return summon.label || summon.summonId;
}

function isAreaSpecAllBoardLiteral(area: AreaSpec): boolean {
  return area === 'all_board' || area === 'global' || area === 'all_enemy_tiles';
}

function formatOverlayAreaLabel(area: AreaSpec, locale: Locale): string {
  if (area === 'all_board' || area === 'global') {
    return translate(locale, 'board.overlayAreaAllBoard');
  }
  if (area === 'self_attack_range') {
    return formatAreaSpecLabel(area);
  }
  return formatMoveRestrictionShortLabel(area, locale);
}

function hasActiveSummonMatching(
  snapshot: Pick<BattleSnapshot, 'allySummons' | 'enemies'>,
  ownerUnitId: string,
  summonId: string
): boolean {
  for (const s of snapshot.allySummons ?? []) {
    if (s.sourceUnitId === ownerUnitId && s.summonId === summonId) {
      return true;
    }
  }
  for (const e of Object.values(snapshot.enemies)) {
    if (
      e.isSummon &&
      e.appeared &&
      !e.defeated &&
      e.summonSourceUnitId === ownerUnitId &&
      e.summonId === summonId
    ) {
      return true;
    }
  }
  return false;
}

/**
 * ユニットの現在有効なパッシブ・バフから、再構築パッシブパッチ適用済みの spatial_aura 所持モディファイアを抽出する。
 * state.ts の applyReforgePassivePatches はべき等のため、単体テスト等で部分スナップショットを渡された場合も単一真実で整合する。
 */
function collectEffectiveSpatialAuraModifiers(
  allySnap: AllySnapshot | undefined,
  convict: Convict | undefined,
  rosterEntry: RosterEntry | undefined,
  dataset: GameDataset,
  snapshot: Pick<BattleSnapshot, 'allySummons' | 'enemies'>
): ModifierSpec[] {
  if (!allySnap) return [];
  const resolvedReforge =
    convict && rosterEntry
      ? resolveUnitReforge(convict, rosterEntry, dataset.reforgeExAnchors)
      : undefined;
  const result: ModifierSpec[] = [];
  const seenIds = new Set<string>();

  for (const passive of allySnap.activePassives) {
    const patched = applyReforgePassivePatches(passive, resolvedReforge);
    if (patched.disabled) continue;
    const mod = patched.modifier;
    if (!mod.spatial_aura) continue;
    if (
      mod.require_active_summon_id &&
      !hasActiveSummonMatching(snapshot, allySnap.convictId, mod.require_active_summon_id)
    ) {
      continue;
    }
    if (!seenIds.has(mod.id)) {
      seenIds.add(mod.id);
      result.push(mod);
    }
  }

  for (const buff of allySnap.activeBuffs) {
    const mod = buff.modifier;
    if (!mod.spatial_aura) continue;
    if (
      mod.require_active_summon_id &&
      !hasActiveSummonMatching(snapshot, allySnap.convictId, mod.require_active_summon_id)
    ) {
      continue;
    }
    if (!seenIds.has(mod.id)) {
      seenIds.add(mod.id);
      result.push(mod);
    }
  }

  return result;
}

function collectSummonAuraSummaries(
  summon: ActiveAllySummonSnapshot,
  snapshot: Pick<BattleSnapshot, 'allySummons' | 'allies' | 'enemies'>,
  dataset: GameDataset,
  roster: RosterFile | undefined,
  board: { cols: number; rows: number } | undefined,
  locale: Locale
): { activeAuras: BoardSummonAuraSummary[]; inactiveAuras: BoardSummonAuraSummary[] } {
  const ownerAlly = snapshot.allies[summon.sourceUnitId];
  const convict = dataset.convicts[summon.sourceUnitId];
  const rosterEntry = roster?.entries.find((e) => e.convict_id === summon.sourceUnitId);
  const auraMods = collectEffectiveSpatialAuraModifiers(
    ownerAlly,
    convict,
    rosterEntry,
    dataset,
    snapshot
  );
  if (auraMods.length === 0) {
    return { activeAuras: [], inactiveAuras: [] };
  }

  const totalBoardTiles = board ? board.cols * board.rows : 0;
  const activeAuras: BoardSummonAuraSummary[] = [];
  const inactiveAuras: BoardSummonAuraSummary[] = [];

  for (const mod of auraMods) {
    const aura = mod.spatial_aura;
    if (!aura || !aura.emit_from_summons || aura.emit_from_summons.length === 0) continue;
    for (const sSpec of aura.emit_from_summons) {
      if (sSpec.summon_id !== summon.summonId) continue;
      const effArea = sSpec.area ?? aura.area;
      const req = checkRequires(sSpec.requires, rosterEntry, locale);
      let isAllBoard = isAreaSpecAllBoardLiteral(effArea);
      if (!isAllBoard && board && totalBoardTiles > 0) {
        const tiles = resolveAreaTiles(effArea, { anchor: summon.pos, board });
        if (tiles.length >= totalBoardTiles) {
          isAllBoard = true;
        }
      }
      const summary: BoardSummonAuraSummary = {
        modifierId: mod.id,
        label: resolveLocalizedText(mod.label, locale, undefined, mod.id),
        area: effArea,
        areaLabel: formatOverlayAreaLabel(effArea, locale),
        maxStacks: aura.max_stacks,
        targetFilter: aura.target_filter,
        isAllBoard,
        isActive: req.satisfied,
        inactiveReason: req.satisfied ? undefined : req.reason,
      };
      if (req.satisfied) {
        activeAuras.push(summary);
      } else {
        inactiveAuras.push(summary);
      }
    }
  }

  return { activeAuras, inactiveAuras };
}

const ALLY_COEXIST_OFFSETS: ReadonlyArray<{ x: number; y: number }> = [
  { x: 22, y: -3 },
  { x: -22, y: -3 },
  { x: 22, y: 18 },
  { x: -22, y: 18 },
];

const ENEMY_COEXIST_OFFSETS: ReadonlyArray<{ x: number; y: number }> = [
  { x: -22, y: -19 },
  { x: 22, y: -19 },
  { x: -22, y: 18 },
  { x: 22, y: 18 },
];

const MULTI_SOLO_OFFSETS: ReadonlyArray<{ x: number; y: number }> = [
  { x: -17, y: -2 },
  { x: 17, y: -2 },
  { x: 0, y: 17 },
  { x: 0, y: -17 },
];

/**
 * BattleSnapshot.allySummons から盤面描画用の味方召喚物トークンモデルを純粋構築する。
 * 同マスに味方本体・通常敵・巨大ボス（allow_ally_overlap）・複数召喚物が共存する場合も
 * セル境界内へ収まる衝突回避オフセットとコンパクト表示フラグを決定論的に算出する。
 */
export function resolveBoardAllySummonTokens(
  input: ResolveBoardAllySummonTokensInput
): BoardAllySummonToken[] {
  const rawSummons = input.snapshot.allySummons ?? [];
  if (rawSummons.length === 0) {
    return [];
  }
  const locale = input.locale ?? DEFAULT_LOCALE;
  const allyTiles = new Set<string>();
  for (const ally of Object.values(input.snapshot.allies)) {
    allyTiles.add(`${ally.pos.x},${ally.pos.y}`);
  }
  const normalEnemyTiles = new Set<string>();
  const giantBossTiles = new Set<string>();
  for (const enemy of Object.values(input.snapshot.enemies)) {
    if (!enemy.appeared || enemy.defeated) continue;
    const targetSet = enemy.allowAllyOverlap ? giantBossTiles : normalEnemyTiles;
    for (const ft of enemy.footprint) {
      targetSet.add(`${ft.x},${ft.y}`);
    }
  }

  const tileCounts = new Map<string, number>();
  for (const s of rawSummons) {
    const key = `${s.pos.x},${s.pos.y}`;
    tileCounts.set(key, (tileCounts.get(key) ?? 0) + 1);
  }
  const tileSeen = new Map<string, number>();

  return rawSummons.map((s) => {
    const key = `${s.pos.x},${s.pos.y}`;
    const sameTileSummonIndex = tileSeen.get(key) ?? 0;
    tileSeen.set(key, sameTileSummonIndex + 1);
    const sameTileSummonCount = tileCounts.get(key) ?? 1;

    const hasAlly = allyTiles.has(key);
    const hasNormalEnemy = normalEnemyTiles.has(key);
    const hasGiantBoss = giantBossTiles.has(key);

    const coexistence: AllySummonTileCoexistence =
      hasAlly && hasNormalEnemy
        ? 'crowded'
        : hasAlly
          ? 'with_ally'
          : hasNormalEnemy
            ? 'with_enemy'
            : hasGiantBoss
              ? 'with_giant_boss'
              : 'solo';

    let isCompact = false;
    let offsetX = 0;
    let offsetY = -2;

    if (coexistence === 'solo' || coexistence === 'with_giant_boss') {
      if (sameTileSummonCount > 1) {
        isCompact = true;
        const slot = MULTI_SOLO_OFFSETS[sameTileSummonIndex % MULTI_SOLO_OFFSETS.length]!;
        offsetX = slot.x;
        offsetY = slot.y;
      }
    } else if (coexistence === 'with_ally') {
      isCompact = true;
      const slot = ALLY_COEXIST_OFFSETS[sameTileSummonIndex % ALLY_COEXIST_OFFSETS.length]!;
      offsetX = slot.x;
      offsetY = slot.y;
    } else {
      isCompact = true;
      const slot = ENEMY_COEXIST_OFFSETS[sameTileSummonIndex % ENEMY_COEXIST_OFFSETS.length]!;
      offsetX = slot.x;
      offsetY = slot.y;
    }

    const ownerConvict = input.dataset.convicts[s.sourceUnitId];
    const ownerName = resolveLocalizedText(
      ownerConvict?.name,
      locale,
      undefined,
      input.snapshot.allies[s.sourceUnitId]?.name ?? s.sourceUnitId
    );
    const ownerColor = getTendencyColor(ownerConvict?.tendency);
    const ownerBg = getTendencyBg(ownerConvict?.tendency);
    const name = resolveAllySummonLocalizedName(s, input.dataset, locale);
    const shortName = formatCompactSummonName(name);
    const remainingF = s.remainingF ?? null;
    const isPermanent = s.expiresAtF === null || remainingF === null;

    const { activeAuras, inactiveAuras } = collectSummonAuraSummaries(
      s,
      input.snapshot,
      input.dataset,
      input.roster,
      input.board,
      locale
    );

    return {
      instanceId: s.instanceId,
      summonId: s.summonId,
      name,
      shortName,
      ownerUnitId: s.sourceUnitId,
      ownerName,
      ownerColor,
      ownerBg,
      pos: { x: s.pos.x, y: s.pos.y },
      spawnedAtF: s.spawnedAtF,
      expiresAtF: s.expiresAtF,
      remainingF,
      isPermanent,
      movable: Boolean(s.movable),
      coexistence,
      sameTileSummonIndex,
      sameTileSummonCount,
      offsetX,
      offsetY,
      isCompact,
      isSelected: input.selectedSummonInstanceId === s.instanceId,
      isHovered: input.hoveredSummonInstanceId === s.instanceId,
      isOwnerFocused: input.focusedOwnerUnitId === s.sourceUnitId,
      activeAuras,
      inactiveAuras,
    };
  });
}

function resolveSuppressionReason(
  suppression: BoardFocusOverlaySuppression | undefined
): BoardFocusSuppressionReason | null {
  if (!suppression) return null;
  if (suppression.hasSkillPreview) return 'skill_preview';
  if (suppression.isUnitDragging) return 'unit_drag';
  if (suppression.hasMoveRestrictionGuide) return 'move_guide';
  if (suppression.isPickingTile) return 'tile_pick';
  if (suppression.isStageEditing) return 'stage_edit';
  return null;
}

function sortTileKeyMap(
  tileCounts: Map<number, number>,
  cols: number
): GridPos[] {
  return Array.from(tileCounts.keys())
    .sort((a, b) => a - b)
    .map((key) => ({ x: key % cols, y: Math.floor(key / cols) }));
}

/**
 * フォーカス中（ホバー優先・非ホバー時は選択中）の味方ユニットまたは味方召喚物について、
 * 単一ソースのエンジン関数経由で現在有効攻撃射程・空間オーラ範囲（本体／召喚物／重複分類・all_board 判定）を純粋算出する。
 * スキル対象プレビュー・D&D 移動・移動制限ガイド・ステージ編集等の操作プレビュー中は自動抑制する。
 */
export function resolveBoardFocusRangeOverlay(
  input: ResolveBoardFocusRangeOverlayInput
): BoardFocusRangeOverlay {
  const locale = input.locale ?? DEFAULT_LOCALE;
  const stageGrid = input.dataset.stages[input.snapshot.stageId]?.grid;
  const board = input.board ?? {
    cols: stageGrid?.cols ?? 8,
    rows: stageGrid?.rows ?? 5,
  };
  const cols = Math.max(1, board.cols);
  const rows = Math.max(1, board.rows);
  const totalBoardTiles = cols * rows;

  // フォーカス対象解決（ホバー優先 > 選択）
  let focus: BoardFocusTarget | null = null;
  let focusSource: 'hover' | 'select' | null = null;

  const findAllySummon = (id: string | null | undefined): ActiveAllySummonSnapshot | undefined =>
    id ? (input.snapshot.allySummons ?? []).find((s) => s.instanceId === id) : undefined;

  const hoveredSummon = findAllySummon(input.hoveredAllySummonId);
  const selectedSummon = findAllySummon(input.selectedAllySummonId);

  if (hoveredSummon) {
    focus = { kind: 'ally_summon', instanceId: hoveredSummon.instanceId };
    focusSource = 'hover';
  } else if (input.hoveredAllyId && input.snapshot.allies[input.hoveredAllyId]) {
    focus = { kind: 'ally', unitId: input.hoveredAllyId };
    focusSource = 'hover';
  } else if (selectedSummon) {
    focus = { kind: 'ally_summon', instanceId: selectedSummon.instanceId };
    focusSource = 'select';
  } else if (input.selectedAllyId && input.snapshot.allies[input.selectedAllyId]) {
    focus = { kind: 'ally', unitId: input.selectedAllyId };
    focusSource = 'select';
  }

  const suppressedReason = resolveSuppressionReason(input.suppression);
  if (suppressedReason !== null || focus === null) {
    return {
      focus,
      focusSource,
      isSuppressed: suppressedReason !== null,
      suppressedReason,
      ownerUnitId: null,
      ownerColor: null,
      linkedOwnerUnitId: null,
      linkedSummonInstanceIds: [],
      hasAttackRange: false,
      attackRangeHasDynamicPatches: false,
      attackRangeIsAllBoard: false,
      attackRangeLabel: null,
      attackRangeTiles: [],
      spatialAuras: [],
    };
  }

  const ownerUnitId =
    focus.kind === 'ally'
      ? focus.unitId
      : (findAllySummon(focus.instanceId)?.sourceUnitId ?? null);
  if (!ownerUnitId) {
    return {
      focus,
      focusSource,
      isSuppressed: false,
      suppressedReason: null,
      ownerUnitId: null,
      ownerColor: null,
      linkedOwnerUnitId: null,
      linkedSummonInstanceIds: [],
      hasAttackRange: false,
      attackRangeHasDynamicPatches: false,
      attackRangeIsAllBoard: false,
      attackRangeLabel: null,
      attackRangeTiles: [],
      spatialAuras: [],
    };
  }

  const ownerConvict = input.dataset.convicts[ownerUnitId];
  const ownerAllySnap = input.snapshot.allies[ownerUnitId];
  const ownerRosterEntry = input.roster.entries.find((e) => e.convict_id === ownerUnitId);
  const ownerColor = getTendencyColor(ownerConvict?.tendency);

  // 1. 現在有効攻撃射程（ユニットフォーカス時のみ。attack_range 未定義かつ動的パッチ無しの場合は推測表示しない）
  let hasAttackRange = false;
  let attackRangeHasDynamicPatches = false;
  let attackRangeIsAllBoard = false;
  let attackRangeLabel: string | null = null;
  let attackRangeTiles: GridPos[] = [];

  const resolvedSelfRange = ownerAllySnap
    ? resolveSnapshotUnitAttackRange(input.dataset, input.roster, input.snapshot, ownerUnitId)
    : undefined;

  if (focus.kind === 'ally' && ownerAllySnap && resolvedSelfRange) {
    const isExplicitlyDefined =
      ownerConvict?.attack_range !== undefined || resolvedSelfRange.hasDynamicPatches;
    if (isExplicitlyDefined) {
      attackRangeTiles = resolveSnapshotUnitAttackRangeTiles(
        input.dataset,
        input.roster,
        input.snapshot,
        ownerUnitId,
        { anchor: ownerAllySnap.pos, board: { cols, rows } }
      );
      hasAttackRange = attackRangeTiles.length > 0;
      attackRangeHasDynamicPatches = resolvedSelfRange.hasDynamicPatches;
      attackRangeIsAllBoard =
        hasAttackRange &&
        (isAreaSpecAllBoardLiteral(resolvedSelfRange.baseSpec) ||
          attackRangeTiles.length >= totalBoardTiles);
      attackRangeLabel = formatOverlayAreaLabel(resolvedSelfRange.baseSpec, locale);
    }
  }

  // 2. 空間オーラ範囲（本体・召喚物・重複分類、再構築パッチ適用後の現在有効範囲＆ max_stacks）
  const auraMods = collectEffectiveSpatialAuraModifiers(
    ownerAllySnap,
    ownerConvict,
    ownerRosterEntry,
    input.dataset,
    input.snapshot
  );

  const spatialAuras: BoardSpatialAuraOverlay[] = [];
  const linkedSummonSet = new Set<string>();

  if (focus.kind === 'ally' && ownerAllySnap) {
    // 召喚物フォーカス連動のため、当該ユニットに属する全生存味方召喚物を関連対象へ記録
    for (const s of input.snapshot.allySummons ?? []) {
      if (s.sourceUnitId === ownerUnitId) {
        linkedSummonSet.add(s.instanceId);
      }
    }

    for (const mod of auraMods) {
      const aura = mod.spatial_aura;
      if (!aura) continue;

      const bodyCountMap = new Map<number, number>();
      const summonCountMap = new Map<number, number>();
      const emittingSummons: string[] = [];

      if (aura.emit_from_self) {
        const tiles = resolveAreaTiles(aura.area, {
          anchor: ownerAllySnap.pos,
          board: { cols, rows },
          selfAttackRange: resolvedSelfRange,
        });
        for (const t of tiles) {
          const k = t.y * cols + t.x;
          bodyCountMap.set(k, (bodyCountMap.get(k) ?? 0) + 1);
        }
      }

      for (const sSpec of aura.emit_from_summons ?? []) {
        if (!checkRequires(sSpec.requires, ownerRosterEntry, locale).satisfied) {
          continue;
        }
        const sArea = sSpec.area ?? aura.area;
        for (const s of input.snapshot.allySummons ?? []) {
          if (s.sourceUnitId !== ownerUnitId || s.summonId !== sSpec.summon_id) continue;
          emittingSummons.push(s.instanceId);
          linkedSummonSet.add(s.instanceId);
          const tiles = resolveAreaTiles(sArea, {
            anchor: s.pos,
            board: { cols, rows },
            selfAttackRange: resolvedSelfRange,
          });
          for (const t of tiles) {
            const k = t.y * cols + t.x;
            summonCountMap.set(k, (summonCountMap.get(k) ?? 0) + 1);
          }
        }
        for (const e of Object.values(input.snapshot.enemies)) {
          if (
            !e.isSummon ||
            !e.appeared ||
            e.defeated ||
            e.summonSourceUnitId !== ownerUnitId ||
            e.summonId !== sSpec.summon_id
          ) {
            continue;
          }
          emittingSummons.push(e.instanceId);
          const tiles = resolveAreaTiles(sArea, {
            anchor: e.gridPos,
            board: { cols, rows },
            selfAttackRange: resolvedSelfRange,
          });
          for (const t of tiles) {
            const k = t.y * cols + t.x;
            summonCountMap.set(k, (summonCountMap.get(k) ?? 0) + 1);
          }
        }
      }

      const unionKeys = new Set<number>([...bodyCountMap.keys(), ...summonCountMap.keys()]);
      if (unionKeys.size === 0) continue;

      const sortedUnionKeys = Array.from(unionKeys).sort((a, b) => a - b);
      const overlapTiles: GridPos[] = [];
      const classifiedTiles: ClassifiedSpatialAuraTile[] = [];
      let maxActiveStacksOnBoard = 0;

      for (const key of sortedUnionKeys) {
        const pos = { x: key % cols, y: Math.floor(key / cols) };
        const bCount = bodyCountMap.get(key) ?? 0;
        const sCount = summonCountMap.get(key) ?? 0;
        const sourceCount = bCount + sCount;
        const effectiveStacks = Math.min(aura.max_stacks, sourceCount);
        if (effectiveStacks > maxActiveStacksOnBoard) {
          maxActiveStacksOnBoard = effectiveStacks;
        }
        const kind: SpatialAuraTileKind =
          (bCount > 0 && sCount > 0) || sourceCount >= 2
            ? 'overlap'
            : bCount > 0
              ? 'body_only'
              : 'summon_only';
        if (kind === 'overlap') {
          overlapTiles.push(pos);
        }
        classifiedTiles.push({
          pos,
          kind,
          sourceCount,
          effectiveStacks,
        });
      }

      const bodyTiles = sortTileKeyMap(bodyCountMap, cols);
      const summonTiles = sortTileKeyMap(summonCountMap, cols);
      const isAllBoard =
        isAreaSpecAllBoardLiteral(aura.area) ||
        bodyTiles.length >= totalBoardTiles ||
        summonTiles.length >= totalBoardTiles;

      spatialAuras.push({
        modifierId: mod.id,
        label: resolveLocalizedText(mod.label, locale, undefined, mod.id),
        ownerUnitId,
        area: aura.area,
        areaLabel: formatOverlayAreaLabel(aura.area, locale),
        maxStacks: aura.max_stacks,
        targetFilter: aura.target_filter,
        isAllBoard,
        bodyTiles,
        summonTiles,
        overlapTiles,
        tiles: classifiedTiles,
        emittingSummonInstanceIds: emittingSummons,
        maxActiveStacksOnBoard,
      });
    }
  } else if (focus.kind === 'ally_summon') {
    const targetSummon = findAllySummon(focus.instanceId);
    if (targetSummon && ownerAllySnap) {
      for (const mod of auraMods) {
        const aura = mod.spatial_aura;
        if (!aura || !aura.emit_from_summons || aura.emit_from_summons.length === 0) continue;

        const matchingSpecs = aura.emit_from_summons.filter(
          (sSpec) =>
            sSpec.summon_id === targetSummon.summonId &&
            checkRequires(sSpec.requires, ownerRosterEntry, locale).satisfied
        );
        if (matchingSpecs.length === 0) continue;

        const effArea = matchingSpecs[0]!.area ?? aura.area;
        const summonCountMap = new Map<number, number>();
        for (const sSpec of matchingSpecs) {
          const sArea = sSpec.area ?? aura.area;
          const tiles = resolveAreaTiles(sArea, {
            anchor: targetSummon.pos,
            board: { cols, rows },
            selfAttackRange: resolvedSelfRange,
          });
          for (const t of tiles) {
            const k = t.y * cols + t.x;
            summonCountMap.set(k, (summonCountMap.get(k) ?? 0) + 1);
          }
        }
        if (summonCountMap.size === 0) continue;

        // 本体オーラとの重なり分類のみ参照（召喚物フォーカス時は本体専用マスは広げず召喚物自身の範囲へ集中表示）
        const ownerBodyKeySet = new Set<number>();
        if (aura.emit_from_self) {
          const ownerTiles = resolveAreaTiles(aura.area, {
            anchor: ownerAllySnap.pos,
            board: { cols, rows },
            selfAttackRange: resolvedSelfRange,
          });
          for (const t of ownerTiles) {
            ownerBodyKeySet.add(t.y * cols + t.x);
          }
        }

        const sortedKeys = Array.from(summonCountMap.keys()).sort((a, b) => a - b);
        const summonTiles: GridPos[] = [];
        const overlapTiles: GridPos[] = [];
        const classifiedTiles: ClassifiedSpatialAuraTile[] = [];
        let maxActiveStacksOnBoard = 0;

        for (const key of sortedKeys) {
          const pos = { x: key % cols, y: Math.floor(key / cols) };
          summonTiles.push(pos);
          const sCount = summonCountMap.get(key) ?? 0;
          const bCount = ownerBodyKeySet.has(key) ? 1 : 0;
          const sourceCount = sCount + bCount;
          const effectiveStacks = Math.min(aura.max_stacks, sourceCount);
          if (effectiveStacks > maxActiveStacksOnBoard) {
            maxActiveStacksOnBoard = effectiveStacks;
          }
          const kind: SpatialAuraTileKind = bCount > 0 ? 'overlap' : 'summon_only';
          if (kind === 'overlap') {
            overlapTiles.push(pos);
          }
          classifiedTiles.push({
            pos,
            kind,
            sourceCount,
            effectiveStacks,
          });
        }

        const isAllBoard =
          isAreaSpecAllBoardLiteral(effArea) || summonTiles.length >= totalBoardTiles;

        spatialAuras.push({
          modifierId: mod.id,
          label: resolveLocalizedText(mod.label, locale, undefined, mod.id),
          ownerUnitId,
          area: effArea,
          areaLabel: formatOverlayAreaLabel(effArea, locale),
          maxStacks: aura.max_stacks,
          targetFilter: aura.target_filter,
          isAllBoard,
          bodyTiles: [],
          summonTiles,
          overlapTiles,
          tiles: classifiedTiles,
          emittingSummonInstanceIds: [targetSummon.instanceId],
          maxActiveStacksOnBoard,
        });
      }
    }
  }

  return {
    focus,
    focusSource,
    isSuppressed: false,
    suppressedReason: null,
    ownerUnitId,
    ownerColor,
    linkedOwnerUnitId: focus.kind === 'ally_summon' ? ownerUnitId : null,
    linkedSummonInstanceIds: Array.from(linkedSummonSet),
    hasAttackRange,
    attackRangeHasDynamicPatches,
    attackRangeIsAllBoard,
    attackRangeLabel,
    attackRangeTiles,
    spatialAuras,
  };
}
