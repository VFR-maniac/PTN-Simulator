// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import {
  checkRequires,
  compareTimePoint,
  DEFAULT_FPS,
  formatAreaSpecLabel,
  formatCommandActorLabel,
  formatElapsedTime,
  formatFrameLabel,
  formatRemainingTime,
  isActionLockedByReforge,
  referencesLastMovedAlly,
  resolveWaveDisplayName,
  type BattleSnapshot,
  type DamageHitRecord,
  type DamageLedger,
  type LintDiagnostic,
  type SimulationTimeline,
  type TimelineEvent,
  type WaveAdvanceReason,
} from '../engine/index.ts';
import {
  DEFAULT_LOCALE,
  getTendencyLabel as i18nGetTendencyLabel,
  getTendencyShortLabel as i18nGetTendencyShortLabel,
  resolveLocalizedText,
  resolveMarkLabel,
  translate,
  type Locale,
  type LocalizedText,
} from '../i18n/index.ts';
import {
  getBoardTileType,
  resolveConvictSummonSpec,
  type BoardTileType,
  type ChartCommand,
  type EnemyInstance,
  type GameDataset,
  type GridPos,
  type ModifierSpec,
  type RosterFile,
  type Stage,
  type Tendency,
} from '../schema/index.ts';
import type {
  AllyBadgeStackInput,
  AllyBadgeStackLayout,
  BoardActorActivityState,
  BoardActorCastActivity,
  BoardActorDelayedHitActivity,
  BoardPopupInput,
  BoardRect,
  BoardUnitPopupPositionInput,
  BoardUnitPopupPositionResult,
  BoardViewport,
  CausalEffectKind,
  CausalHitPoint,
  CausalMiniTimelineLayout,
  CausalMiniTimelineLayoutInput,
  CommandCausalEntry,
  CommandCausalIndex,
  ConditionalCrimebrandBuffSpan,
  ConditionalCrimebrandConditionKind,
  DamageActionOption,
  DamageDisplayMode,
  EvalMomentMode,
  FormulaTargetSelection,
  LogRow,
  PaneLayoutOrder,
  PhaseFlowCard,
  PhaseFlowGroup,
  PhaseFlowMilestone,
  PositionedBoardPopup,
  PositionedTimelinePin,
  ResolveSameFrameHitSelectionResult,
  ResolutionMode,
  SameFrameDamageHitOption,
  SkillPaletteMode,
  TimeDisplayMode,
  TimelineBand,
  TimelineLane,
  TimelinePin,
  TooltipContent,
  TooltipInput,
  TooltipPositionInput,
  TooltipPositionResult,
  UiScale,
} from './types.ts';
import {
  aggregateHitRecordsVerification,
  formatVerificationTooltipLines,
} from './verification_ui.ts';

export const UI_SCALE_PRESETS: readonly UiScale[] = [1.0, 1.15, 1.3];
export const DEFAULT_UI_SCALE: UiScale = 1.0;
export const UI_SCALE_STORAGE_KEY = 'ptn_simulator:ui_scale';

export const DEFAULT_SKILL_PALETTE_MODE: SkillPaletteMode = 'popup';
export const SKILL_PALETTE_STORAGE_KEY = 'ptn_simulator:skill_palette_mode';

export const DEFAULT_PANE_LAYOUT_ORDER: PaneLayoutOrder = 'inspector-left';
export const PANE_LAYOUT_STORAGE_KEY = 'ptn_simulator:pane_layout';

export const DEFAULT_DAMAGE_DISPLAY_MODE: DamageDisplayMode = 'multiplier';
export const DAMAGE_DISPLAY_STORAGE_KEY = 'ptn_simulator:damage_display';

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

// 未知の値・破損文字列・非数値が渡されても例外を投げず既定値 1.0 へ安全フォールバックする
export function normalizeUiScale(raw: unknown): UiScale {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const matched = UI_SCALE_PRESETS.find((preset) => Math.abs(preset - raw) < 1e-6);
    return matched ?? DEFAULT_UI_SCALE;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
      return DEFAULT_UI_SCALE;
    }
    const parsed = Number(trimmed);
    if (Number.isFinite(parsed)) {
      const matched = UI_SCALE_PRESETS.find((preset) => Math.abs(preset - parsed) < 1e-6);
      return matched ?? DEFAULT_UI_SCALE;
    }
  }
  return DEFAULT_UI_SCALE;
}

export function cycleUiScale(current: UiScale): UiScale {
  const idx = UI_SCALE_PRESETS.indexOf(current);
  if (idx < 0) {
    return DEFAULT_UI_SCALE;
  }
  return UI_SCALE_PRESETS[(idx + 1) % UI_SCALE_PRESETS.length] ?? DEFAULT_UI_SCALE;
}

export function formatUiScalePercent(scale: UiScale): string {
  return `${Math.round(scale * 100)}%`;
}

function getDefaultStorage(): StorageLike | null {
  try {
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis) {
      return (globalThis as { localStorage?: StorageLike }).localStorage ?? null;
    }
  } catch {
    return null;
  }
  return null;
}

export function loadUiScale(storage?: StorageLike | null): UiScale {
  const target = storage === undefined ? getDefaultStorage() : storage;
  if (!target) {
    return DEFAULT_UI_SCALE;
  }
  try {
    const raw = target.getItem(UI_SCALE_STORAGE_KEY);
    return normalizeUiScale(raw);
  } catch {
    return DEFAULT_UI_SCALE;
  }
}

export function saveUiScale(scale: UiScale, storage?: StorageLike | null): boolean {
  const target = storage === undefined ? getDefaultStorage() : storage;
  if (!target) {
    return false;
  }
  try {
    target.setItem(UI_SCALE_STORAGE_KEY, String(normalizeUiScale(scale)));
    return true;
  } catch {
    return false;
  }
}

// コンビクト・スキルパレット表示方式（'popup' 既定 ⇔ 'dock'）の正規化・循環・安全永続化
export function normalizeSkillPaletteMode(raw: unknown): SkillPaletteMode {
  if (typeof raw === 'string' && raw.trim() === 'dock') {
    return 'dock';
  }
  return DEFAULT_SKILL_PALETTE_MODE;
}

export function cycleSkillPaletteMode(current: SkillPaletteMode): SkillPaletteMode {
  return current === 'popup' ? 'dock' : 'popup';
}

export function loadSkillPaletteMode(storage?: StorageLike | null): SkillPaletteMode {
  const target = storage === undefined ? getDefaultStorage() : storage;
  if (!target) {
    return DEFAULT_SKILL_PALETTE_MODE;
  }
  try {
    return normalizeSkillPaletteMode(target.getItem(SKILL_PALETTE_STORAGE_KEY));
  } catch {
    return DEFAULT_SKILL_PALETTE_MODE;
  }
}

export function saveSkillPaletteMode(
  mode: SkillPaletteMode,
  storage?: StorageLike | null
): boolean {
  const target = storage === undefined ? getDefaultStorage() : storage;
  if (!target) {
    return false;
  }
  try {
    target.setItem(SKILL_PALETTE_STORAGE_KEY, normalizeSkillPaletteMode(mode));
    return true;
  } catch {
    return false;
  }
}

// 左右ペイン配置（既定: 'inspector-left' ⇔ 従来配置: 'board-left'）の正規化・トグル・安全永続化
export function normalizePaneLayoutOrder(raw: unknown): PaneLayoutOrder {
  if (typeof raw === 'string' && raw.trim() === 'board-left') {
    return 'board-left';
  }
  return DEFAULT_PANE_LAYOUT_ORDER;
}

export function togglePaneLayoutOrder(current: PaneLayoutOrder): PaneLayoutOrder {
  return current === 'inspector-left' ? 'board-left' : 'inspector-left';
}

export function loadPaneLayoutOrder(storage?: StorageLike | null): PaneLayoutOrder {
  const target = storage === undefined ? getDefaultStorage() : storage;
  if (!target) {
    return DEFAULT_PANE_LAYOUT_ORDER;
  }
  try {
    return normalizePaneLayoutOrder(target.getItem(PANE_LAYOUT_STORAGE_KEY));
  } catch {
    return DEFAULT_PANE_LAYOUT_ORDER;
  }
}

export function savePaneLayoutOrder(
  order: PaneLayoutOrder,
  storage?: StorageLike | null
): boolean {
  const target = storage === undefined ? getDefaultStorage() : storage;
  if (!target) {
    return false;
  }
  try {
    target.setItem(PANE_LAYOUT_STORAGE_KEY, normalizePaneLayoutOrder(order));
    return true;
  } catch {
    return false;
  }
}

// ダメージ表示指標（既定: 'multiplier' ⇔ 推定実ダメージ: 'estimated_damage'）の正規化・トグル・安全永続化
export function normalizeDamageDisplayMode(raw: unknown): DamageDisplayMode {
  if (typeof raw === 'string' && raw.trim() === 'estimated_damage') {
    return 'estimated_damage';
  }
  return DEFAULT_DAMAGE_DISPLAY_MODE;
}

export function toggleDamageDisplayMode(current: DamageDisplayMode): DamageDisplayMode {
  return current === 'multiplier' ? 'estimated_damage' : 'multiplier';
}

export function loadDamageDisplayMode(storage?: StorageLike | null): DamageDisplayMode {
  const target = storage === undefined ? getDefaultStorage() : storage;
  if (!target) {
    return DEFAULT_DAMAGE_DISPLAY_MODE;
  }
  try {
    return normalizeDamageDisplayMode(target.getItem(DAMAGE_DISPLAY_STORAGE_KEY));
  } catch {
    return DEFAULT_DAMAGE_DISPLAY_MODE;
  }
}

export function saveDamageDisplayMode(
  mode: DamageDisplayMode,
  storage?: StorageLike | null
): boolean {
  const target = storage === undefined ? getDefaultStorage() : storage;
  if (!target) {
    return false;
  }
  try {
    target.setItem(DAMAGE_DISPLAY_STORAGE_KEY, normalizeDamageDisplayMode(mode));
    return true;
  } catch {
    return false;
  }
}

// 推定実ダメージの整形ヘルパ（通常: "142,850" / コンパクト: "142.9k", "1.25M"）
export function formatEstimatedDamage(value: number, compact = false): string {
  if (!Number.isFinite(value)) return '0';
  const rounded = Math.round(value);
  if (compact) {
    const abs = Math.abs(rounded);
    if (abs >= 1_000_000) {
      return `${(Math.round(rounded / 10_000) / 100).toFixed(2)}M`;
    }
    if (abs >= 10_000) {
      return `${(Math.round(rounded / 100) / 10).toFixed(1)}k`;
    }
    if (abs >= 1_000) {
      return `${(Math.round(rounded / 10) / 100).toFixed(2)}k`;
    }
  }
  return rounded.toLocaleString('en-US');
}

// 編成の chief_potestas 指定があればそれを既定採用し、未指定時はマスタ先頭へフォールバックする
export function resolveDefaultPotestasId(
  dataset: GameDataset | null | undefined,
  roster: RosterFile | null | undefined
): string {
  if (!dataset) {
    return '';
  }
  if (roster?.chief_potestas && dataset.chiefPotestas[roster.chief_potestas]) {
    return roster.chief_potestas;
  }
  return Object.keys(dataset.chiefPotestas)[0] ?? '';
}

export function getTimelineHeaderWidth(uiScale: number = 1.0): number {
  const safeScale = Number.isFinite(uiScale) && uiScale > 0 ? uiScale : DEFAULT_UI_SCALE;
  return Math.round(176 * safeScale);
}

export const TENDENCY_META: Record<
  Tendency,
  { label: string; short: string; color: string; bg: string }
> = {
  endura: {
    label: i18nGetTendencyLabel('endura', DEFAULT_LOCALE),
    short: i18nGetTendencyShortLabel('endura', DEFAULT_LOCALE),
    color: '#60a5fa',
    bg: '#1e3a5f',
  },
  fury: {
    label: i18nGetTendencyLabel('fury', DEFAULT_LOCALE),
    short: i18nGetTendencyShortLabel('fury', DEFAULT_LOCALE),
    color: '#f87171',
    bg: '#5c1f25',
  },
  umbra: {
    label: i18nGetTendencyLabel('umbra', DEFAULT_LOCALE),
    short: i18nGetTendencyShortLabel('umbra', DEFAULT_LOCALE),
    color: '#c084fc',
    bg: '#3e215c',
  },
  reticle: {
    label: i18nGetTendencyLabel('reticle', DEFAULT_LOCALE),
    short: i18nGetTendencyShortLabel('reticle', DEFAULT_LOCALE),
    color: '#fbbf24',
    bg: '#543c14',
  },
  arcane: {
    label: i18nGetTendencyLabel('arcane', DEFAULT_LOCALE),
    short: i18nGetTendencyShortLabel('arcane', DEFAULT_LOCALE),
    color: '#38bdf8',
    bg: '#133d54',
  },
  catalyst: {
    label: i18nGetTendencyLabel('catalyst', DEFAULT_LOCALE),
    short: i18nGetTendencyShortLabel('catalyst', DEFAULT_LOCALE),
    color: '#34d399',
    bg: '#154736',
  },
};

export function getTendencyColor(tendency: Tendency | undefined): string {
  return tendency ? TENDENCY_META[tendency].color : '#94a3b8';
}

export function getTendencyBg(tendency: Tendency | undefined): string {
  return tendency ? TENDENCY_META[tendency].bg : '#273142';
}

export function getTendencyShort(
  tendency: Tendency | undefined,
  locale: Locale = DEFAULT_LOCALE
): string {
  return tendency ? i18nGetTendencyShortLabel(tendency, locale) : '●';
}

export function getTendencyDisplayName(
  tendency: Tendency | undefined,
  locale: Locale = DEFAULT_LOCALE
): string {
  return tendency
    ? i18nGetTendencyLabel(tendency, locale)
    : translate(locale, 'actor.allyFallback');
}

export function getShortUnitName(name: string): string {
  return name.length <= 4 ? name : name.slice(0, 4);
}

export function resolveActorName(
  dataset: GameDataset,
  actorId: string,
  locale: Locale = DEFAULT_LOCALE
): string {
  if (actorId === 'chief') {
    return translate(locale, 'actor.chief');
  }
  if (actorId === 'stage') {
    return translate(locale, 'actor.stage');
  }
  const convict = dataset.convicts[actorId];
  if (convict) {
    return resolveLocalizedText(convict.name, locale, undefined, actorId);
  }
  const mod = dataset.modules[actorId];
  if (mod) {
    return resolveLocalizedText(mod.name, locale, undefined, actorId);
  }
  for (const st of Object.values(dataset.stages)) {
    const enemy = st.enemies.find((e) => e.instance_id === actorId);
    if (enemy) {
      return resolveLocalizedText(enemy.name, locale, undefined, actorId);
    }
  }
  return actorId;
}

export function resolveActionLabel(
  dataset: GameDataset,
  actorId: string,
  actionId: string,
  locale: Locale = DEFAULT_LOCALE
): string {
  if (actionId === 'move') {
    return translate(locale, 'actor.move');
  }
  if (actorId === 'chief') {
    return resolveLocalizedText(dataset.chiefPotestas[actionId]?.name, locale, undefined, actionId);
  }
  const convict = dataset.convicts[actorId];
  const action = convict?.actions.find((a) => a.id === actionId);
  return resolveLocalizedText(action?.name, locale, undefined, actionId);
}

export function formatTargetLabel(
  sim: SimulationTimeline,
  targetPos?: { x: number; y: number },
  targetUnit?: string,
  locale: Locale = DEFAULT_LOCALE
): string {
  const parts: string[] = [];
  if (targetUnit) {
    const enemy = sim.stage.enemies.find((e) => e.instance_id === targetUnit);
    parts.push(
      enemy
        ? resolveLocalizedText(enemy.name, locale, undefined, enemy.instance_id)
        : resolveActorName(sim.dataset, targetUnit, locale)
    );
  }
  if (targetPos) {
    parts.push(`(${targetPos.x},${targetPos.y})`);
  }
  return parts.length > 0 ? parts.join(' ') : '—';
}

function pickPrimaryHit(
  sim: SimulationTimeline,
  hits: readonly DamageHitRecord[]
): DamageHitRecord | undefined {
  if (hits.length === 0) return undefined;
  // マルガリータ【平和の彫像】のような集計除外召喚物より実敵（スコア対象）ヒットを代表優先する
  const scoredHits = hits.filter((h) => !h.excludedFromScore);
  const candidates = scoredHits.length > 0 ? scoredHits : hits;
  const bossIds = new Set(
    sim.stage.enemies.filter((e) => e.classification === 'boss').map((e) => e.instance_id)
  );
  const bossHit = candidates.find((h) => bossIds.has(h.targetEnemyId));
  if (bossHit) return bossHit;
  let best = candidates[0];
  for (const h of candidates) {
    if (best && h.effectiveMultiplier > best.effectiveMultiplier) {
      best = h;
    }
  }
  return best;
}

// 因果チップ向けのコンパクト時刻表記（例: 02:24.87 / 00:05.13 / 77F）
export function formatCompactCausalTime(
  absF: number,
  subF: number,
  timeLimitF: number,
  fps: number,
  mode: TimeDisplayMode
): string {
  const safeFps = fps > 0 ? fps : DEFAULT_FPS;
  const subSuffix = subF > 0 ? `[s${subF}]` : '';
  switch (mode) {
    case 'remaining':
      return `${formatRemainingTime(absF, timeLimitF, safeFps)}${subSuffix}`;
    case 'elapsed':
      return `${formatElapsedTime(absF, safeFps)}${subSuffix}`;
    case 'frame':
      return formatFrameLabel(absF, subF);
  }
}

// [ログ] タブ時刻列のサブ行に表示するフレーム表記を返す純粋ヘルパ。
// - remaining / elapsed 表記時は既存規約 (formatFrameLabel: 132F / 時停 132F.1) を返す。
// - frame 表記時は上段自体がフレーム数表示となるため二重表示抑止として null を返す。
export function formatLogFrameSubLabel(
  absF: number,
  subF: number,
  mode: TimeDisplayMode
): string | null {
  if (mode === 'frame') {
    return null;
  }
  return formatFrameLabel(absF, subF);
}

// タイムライン短ラベル用に括弧・『』・コロン・接頭辞付き詳細名を簡潔化する
// （例: "必殺4 挽歌-憤怒の炎" -> "必殺4", "必殺『幸福降臨式』" -> "必殺", "Ult 4: Elegy - Wrath Flame" -> "Ult 4"）
export function makeCompactActionName(actionLabel: string): string {
  const sepIdx = actionLabel.search(/[（(『「:：]/);
  if (sepIdx >= 2) {
    return actionLabel.slice(0, sepIdx).trim();
  }
  const jpPrefixMatch = actionLabel.match(/^(必殺\d*|第二必殺|専属|通常)\s+/);
  if (jpPrefixMatch?.[1]) {
    return jpPrefixMatch[1];
  }
  const isAscii = /^[\x20-\x7e]+$/.test(actionLabel);
  const limit = isAscii ? 10 : 6;
  return actionLabel.length > limit ? `${actionLabel.slice(0, limit)}…` : actionLabel;
}

function toCausalEffectKind(effectType: string): CausalEffectKind | null {
  switch (effectType) {
    case 'dmg':
    case 'core':
    case 'mark':
    case 'field':
    case 'buff':
    case 'energy':
      return effectType;
    default:
      return null;
  }
}

// タイムラインおよび DamageLedger から commandId 単位の「発動 ⇔ 全着弾」因果索引を構築する純粋関数。
// 同一アクター・同一 action_id の複数回発動には時系列順で #1, #2... を自動採番し、
// 単発アクションでは instanceLabel を空文字として冗長表記を避ける。
export function buildCommandCausalIndex(
  sim: SimulationTimeline,
  ledger?: DamageLedger,
  locale: Locale = DEFAULT_LOCALE
): CommandCausalIndex {
  const hitsByEventId = new Map<string, DamageHitRecord[]>();
  if (ledger) {
    for (const hit of ledger.hits) {
      const list = hitsByEventId.get(hit.eventId) ?? [];
      list.push(hit);
      hitsByEventId.set(hit.eventId, list);
    }
  }

  // 1. 全 command_input を時系列順に抽出し、(actor, action_id) ごとの総出現数を確定する
  const commandEvents = sim.events.filter(
    (ev): ev is Extract<TimelineEvent, { kind: 'command_input' }> => ev.kind === 'command_input'
  );

  const totalCountByKey = new Map<string, number>();
  for (const ev of commandEvents) {
    const key = `${ev.command.actor}::${ev.command.action_id}`;
    totalCountByKey.set(key, (totalCountByKey.get(key) ?? 0) + 1);
  }

  const seenCountByKey = new Map<string, number>();
  const entryMap = new Map<string, CommandCausalEntry>();
  const entries: CommandCausalEntry[] = [];

  for (const ev of commandEvents) {
    const cmd = ev.command;
    const key = `${cmd.actor}::${cmd.action_id}`;
    const occ = (seenCountByKey.get(key) ?? 0) + 1;
    seenCountByKey.set(key, occ);
    const total = totalCountByKey.get(key) ?? 1;
    const entry: CommandCausalEntry = {
      commandId: cmd.id,
      actorId: cmd.actor,
      actionId: cmd.action_id,
      actionName: resolveActionLabel(sim.dataset, cmd.actor, cmd.action_id, locale),
      castAbsF: ev.abs_f,
      castSubF: ev.sub_f,
      occurrenceIndex: occ,
      totalOccurrences: total,
      instanceLabel: total > 1 ? `#${occ}` : '',
      hasDelayedHit: false,
      hits: [],
      damageHits: [],
      maxDelayF: 0,
    };
    entryMap.set(cmd.id, entry);
    entries.push(entry);
  }

  // 2. 各 effect_hit を (commandId, hitAbsF, hitSubF, seq) で集約して着弾ポイント一覧へ紐付ける
  const hitGroupMap = new Map<string, CausalHitPoint>();

  for (const ev of sim.events) {
    // 周期 DoT ティックはコマンド遅延着弾アーク／盤面遅延バッジの対象外（15F 毎のクモの巣化を防止）
    if (ev.kind !== 'effect_hit' || ev.isPeriodicDot) continue;
    const entry = entryMap.get(ev.commandId);
    if (!entry) continue;

    const effKind = toCausalEffectKind(ev.effect.type);
    if (!effKind) continue;

    const groupKey = `${ev.commandId}::${ev.abs_f}:${ev.sub_f}::${ev.seq}`;
    let point = hitGroupMap.get(groupKey);
    if (!point) {
      point = {
        eventId: ev.id,
        hitAbsF: ev.abs_f,
        hitSubF: ev.sub_f,
        delayF: ev.abs_f - entry.castAbsF,
        seq: ev.seq,
        effectTypes: [],
        hasDamage: false,
        targetEnemyIds: [],
      };
      hitGroupMap.set(groupKey, point);
      entry.hits.push(point);
    }

    if (!point.effectTypes.includes(effKind)) {
      point.effectTypes.push(effKind);
    }
    for (const enemyId of ev.targetEnemyIds) {
      if (!point.targetEnemyIds.includes(enemyId)) {
        point.targetEnemyIds.push(enemyId);
      }
    }

    if (effKind === 'dmg') {
      point.hasDamage = true;
      point.eventId = ev.id;
      const eventHits = hitsByEventId.get(ev.id) ?? [];
      const primary = pickPrimaryHit(sim, eventHits);
      if (primary !== undefined) {
        point.representativeMultiplier = primary.effectiveMultiplier;
      }
    }
  }

  // 3. 着弾ポイントの時系列・seq 昇順ソートとサマリ派生値の確定
  for (const entry of entries) {
    entry.hits.sort((a, b) => {
      const timeCmp = compareTimePoint(
        { abs_f: a.hitAbsF, sub_f: a.hitSubF },
        { abs_f: b.hitAbsF, sub_f: b.hitSubF }
      );
      if (timeCmp !== 0) return timeCmp;
      return a.seq - b.seq;
    });
    entry.damageHits = entry.hits.filter((h) => h.hasDamage);
    entry.hasDelayedHit = entry.hits.some((h) => h.delayF > 0);
    entry.maxDelayF = entry.hits.reduce((acc, h) => Math.max(acc, h.delayF), 0);
  }

  return {
    byCommandId: entryMap,
    entries,
  };
}

// 指定フレームスナップショット上の各アクター状態を
// 「今フレームの新規発動 (casting)」と「過去フレーム発動スキルの遅延着弾 (resolving_hit)」へ明確分離する。
// delayF === 0 の同フレーム着弾は即時発動＆着弾として casting 側へ統合し、遅延着弾とは区別する。
export function getBoardActorActivitiesAt(
  snapshot: BattleSnapshot,
  causalIndex: CommandCausalIndex
): Record<string, BoardActorActivityState> {
  const result: Record<string, BoardActorActivityState> = {};

  const ensureActor = (actorId: string): BoardActorActivityState => {
    let state = result[actorId];
    if (!state) {
      state = {
        actorId,
        mode: 'idle',
        casts: [],
        delayedHits: [],
      };
      result[actorId] = state;
    }
    return state;
  };

  for (const allyId of Object.keys(snapshot.allies)) {
    ensureActor(allyId);
  }

  // 同フレーム内で即時着弾 (delayF === 0) を伴うコマンドIDを先行収集する
  const instantHitCommandIds = new Set<string>();
  for (const ev of snapshot.activeEvents) {
    if (ev.kind !== 'effect_hit') continue;
    const entry = causalIndex.byCommandId.get(ev.commandId);
    const delayF = entry ? ev.abs_f - entry.castAbsF : 0;
    if (delayF === 0) {
      instantHitCommandIds.add(ev.commandId);
    }
  }

  const delayedGroupMap = new Map<string, BoardActorDelayedHitActivity>();

  for (const ev of snapshot.activeEvents) {
    if (ev.kind === 'command_input') {
      const cmd = ev.command;
      const entry = causalIndex.byCommandId.get(cmd.id);
      const actorState = ensureActor(cmd.actor);
      const castActivity: BoardActorCastActivity = {
        commandId: cmd.id,
        actionId: cmd.action_id,
        actionName: entry?.actionName ?? cmd.action_id,
        instanceLabel: entry?.instanceLabel ?? '',
        isMove: cmd.action_id === 'move',
        isCancel: cmd.purpose === 'cancel',
        hasInstantHit: instantHitCommandIds.has(cmd.id),
      };
      actorState.casts.push(castActivity);
      continue;
    }

    if (ev.kind === 'effect_hit') {
      const entry = causalIndex.byCommandId.get(ev.commandId);
      const delayF = entry ? ev.abs_f - entry.castAbsF : 0;
      if (delayF <= 0) {
        // delayF === 0 は即時発動＆着弾として casting 側で扱う
        continue;
      }
      const effKind = toCausalEffectKind(ev.effect.type);
      if (!effKind) continue;

      const actorState = ensureActor(ev.actor);
      const groupKey = `${ev.actor}::${ev.commandId}::${ev.seq}`;
      let delayed = delayedGroupMap.get(groupKey);
      if (!delayed) {
        delayed = {
          commandId: ev.commandId,
          actionId: ev.actionId,
          actionName: entry?.actionName ?? ev.actionId,
          instanceLabel: entry?.instanceLabel ?? '',
          castAbsF: entry?.castAbsF ?? ev.abs_f - delayF,
          castSubF: entry?.castSubF ?? 0,
          delayF,
          seq: ev.seq,
          hasDamage: false,
          effectTypes: [],
          targetEnemyIds: [],
        };
        delayedGroupMap.set(groupKey, delayed);
        actorState.delayedHits.push(delayed);
      }

      if (!delayed.effectTypes.includes(effKind)) {
        delayed.effectTypes.push(effKind);
      }
      if (effKind === 'dmg') {
        delayed.hasDamage = true;
      }
      for (const enemyId of ev.targetEnemyIds) {
        if (!delayed.targetEnemyIds.includes(enemyId)) {
          delayed.targetEnemyIds.push(enemyId);
        }
      }
    }
  }

  for (const state of Object.values(result)) {
    const hasCast = state.casts.length > 0;
    const hasDelayed = state.delayedHits.length > 0;
    state.mode =
      hasCast && hasDelayed
        ? 'both'
        : hasCast
          ? 'casting'
          : hasDelayed
            ? 'resolving_hit'
            : 'idle';
  }

  return result;
}

export function formatWaveAdvanceReason(
  reason: WaveAdvanceReason,
  locale: Locale = DEFAULT_LOCALE
): string {
  switch (reason) {
    case 'cleared':
      return translate(locale, 'wave.reason.cleared');
    case 'timeout':
      return translate(locale, 'wave.reason.timeout');
    case 'final':
      return translate(locale, 'wave.reason.final');
    case 'unreached':
      return translate(locale, 'wave.reason.unreached');
  }
}

export function getWaveAdvanceReasonIcon(reason: WaveAdvanceReason): string {
  switch (reason) {
    case 'cleared':
      return '⚡';
    case 'timeout':
      return '⏱';
    case 'final':
      return '★';
    case 'unreached':
      return '○';
  }
}

export function formatWaveLossLabel(
  lossF: number | null,
  locale: Locale = DEFAULT_LOCALE
): string {
  if (lossF === null) {
    return '—';
  }
  return lossF === 0
    ? translate(locale, 'wave.lossOptimal')
    : translate(locale, 'wave.lossDelta', { lossF });
}

export function formatWaveCumulativeLossLabel(
  cumulativeLossF: number | null,
  locale: Locale = DEFAULT_LOCALE
): string {
  if (cumulativeLossF === null) {
    return '—';
  }
  return cumulativeLossF === 0
    ? translate(locale, 'wave.cumLossOptimal')
    : translate(locale, 'wave.cumLossLabel', { lossF: cumulativeLossF });
}

// マーク消去イベントの由来ソース表記をデータ駆動・日英対応で整形する
// （由来ユニット名と由来スキル／バフ・パッシブ名を結合し、アクターと由来が異なる場合も判別可能にする）
export function formatMarkConsumeSourceLabel(
  dataset: GameDataset,
  ev: Pick<
    Extract<TimelineEvent, { kind: 'mark_consume' }>,
    'consumerUnitId' | 'sourceUnitId' | 'actionId' | 'sourceLabel' | 'triggerKind'
  >,
  locale: Locale = DEFAULT_LOCALE
): string | undefined {
  const rawLabel = ev.sourceLabel
    ? resolveLocalizedText(ev.sourceLabel, locale).trim()
    : ev.actionId
      ? resolveActionLabel(dataset, ev.sourceUnitId, ev.actionId, locale).trim()
      : '';
  const sourceUnitName = resolveActorName(dataset, ev.sourceUnitId, locale).trim();

  if (rawLabel.length > 0) {
    if (sourceUnitName.length === 0 || rawLabel.startsWith(sourceUnitName)) {
      return rawLabel;
    }
    if (locale === 'ja' && /^[【『（(]/.test(rawLabel)) {
      return `${sourceUnitName}${rawLabel}`;
    }
    return `${sourceUnitName} ${rawLabel}`;
  }

  if (ev.sourceUnitId !== ev.consumerUnitId && sourceUnitName.length > 0) {
    return sourceUnitName;
  }

  return undefined;
}

// タイムラインからログ行を生成する（Wave開始・敵撃破・コマンド・着弾・コア露出・ブレイク・マーク消去）
export function buildLogRows(
  sim: SimulationTimeline,
  ledger?: DamageLedger,
  causalIndex?: CommandCausalIndex,
  locale: Locale = DEFAULT_LOCALE
): LogRow[] {
  const rows: LogRow[] = [];
  const resolvedCausal = causalIndex ?? buildCommandCausalIndex(sim, ledger, locale);
  const hitsByEventId = new Map<string, DamageHitRecord[]>();
  if (ledger) {
    for (const hit of ledger.hits) {
      const list = hitsByEventId.get(hit.eventId) ?? [];
      list.push(hit);
      hitsByEventId.set(hit.eventId, list);
    }
  }

  const summonLabelById = new Map<string, LocalizedText>();
  for (const ev of sim.events) {
    if (ev.kind === 'enemy_summon_spawn') {
      summonLabelById.set(ev.summonInstanceId, ev.label);
    }
  }

  for (const ev of sim.events) {
    if (ev.kind === 'wave_start') {
      const waveName = resolveWaveDisplayName(
        { order: ev.waveOrder, name: ev.waveName },
        locale
      );
      const reasonText = ev.advanceReasonFromPrev
        ? formatWaveAdvanceReason(ev.advanceReasonFromPrev, locale)
        : translate(locale, 'wave.defaultName', { order: ev.waveOrder });
      const cumLossText = formatWaveCumulativeLossLabel(ev.cumulativeLossF, locale);
      rows.push({
        id: ev.id,
        abs_f: ev.abs_f,
        sub_f: ev.sub_f,
        priority: ev.priority,
        kind: 'wave_start',
        actorId: 'stage',
        actorName: translate(locale, 'actor.stage'),
        actionId: `wave_start:${ev.waveId}`,
        actionLabel: translate(locale, 'inspector.logWaveStartAction', { name: waveName }),
        targetLabel: '—',
        memo: ev.advanceReasonFromPrev
          ? translate(locale, 'inspector.logWaveStartMemo', {
              reason: reasonText,
              cumLoss: cumLossText,
            })
          : undefined,
        isMove: false,
        isCancel: false,
        detailBadge: translate(locale, 'inspector.logWaveStartBadge'),
      });
      continue;
    }

    if (ev.kind === 'enemy_defeat') {
      const enemy = sim.stage.enemies.find((e) => e.instance_id === ev.enemyId);
      const enemyName = resolveLocalizedText(enemy?.name, locale, undefined, ev.enemyId);
      const waveInfo = ev.waveId ? sim.waveResolution.waveById[ev.waveId] : undefined;
      const waveLabel =
        waveInfo && !waveInfo.isImplicit ? resolveWaveDisplayName(waveInfo, locale) : undefined;
      rows.push({
        id: ev.id,
        abs_f: ev.abs_f,
        sub_f: ev.sub_f,
        priority: ev.priority,
        kind: 'enemy_defeat',
        actorId: ev.enemyId,
        actorName: enemyName,
        actionId: 'enemy_defeat',
        actionLabel: translate(locale, 'inspector.logEnemyDefeatAction'),
        targetLabel: enemyName,
        memo: waveLabel ? translate(locale, 'board.enemyWaveLine', { wave: waveLabel }) : undefined,
        isMove: false,
        isCancel: false,
        detailBadge: translate(locale, 'inspector.logEnemyDefeatBadge'),
      });
      continue;
    }

    if (ev.kind === 'command_input') {
      const cmd = ev.command;
      const isMove = cmd.action_id === 'move';
      const isCancel = cmd.purpose === 'cancel';
      const causal = resolvedCausal.byCommandId.get(cmd.id);
      const resolvedMemo = resolveLocalizedText(cmd.memo, locale);
      const resolvedPhase = resolveLocalizedText(cmd.phase, locale);
      rows.push({
        id: ev.id,
        abs_f: ev.abs_f,
        sub_f: ev.sub_f,
        priority: ev.priority,
        kind: 'command',
        actorId: cmd.actor,
        actorName: formatCommandActorLabel(sim.dataset, cmd.actor, cmd.summon_id, locale),
        actionId: cmd.action_id,
        actionLabel: resolveActionLabel(sim.dataset, cmd.actor, cmd.action_id, locale),
        targetLabel: formatTargetLabel(sim, cmd.target_pos, cmd.target_unit, locale),
        memo: resolvedMemo || undefined,
        phase: resolvedPhase || undefined,
        tier: cmd.tier,
        purpose: cmd.purpose,
        isMove,
        isCancel,
        actionCategory: ev.actionCategory,
        commandId: cmd.id,
        instanceLabel: causal?.instanceLabel || undefined,
        castAbsF: ev.abs_f,
        castSubF: ev.sub_f,
        delayF: 0,
        isMultiHit: causal ? causal.hits.length > 1 : false,
      });
      continue;
    }

    if (ev.kind === 'core_expose') {
      const enemy = sim.stage.enemies.find((e) => e.instance_id === ev.enemyId);
      const enemyName = resolveLocalizedText(enemy?.name, locale, undefined, ev.enemyId);
      const resolvedNote = resolveLocalizedText(ev.note, locale);
      rows.push({
        id: ev.id,
        abs_f: ev.abs_f,
        sub_f: ev.sub_f,
        priority: ev.priority,
        kind: 'core_expose',
        actorId: ev.enemyId,
        actorName: enemyName,
        actionId: 'core_expose',
        actionLabel: translate(locale, 'inspector.logCoreExpose', { count: ev.count }),
        targetLabel: enemyName,
        memo: resolvedNote || undefined,
        isMove: false,
        isCancel: false,
        detailBadge: translate(locale, 'inspector.logCoreExposeBadge'),
      });
      continue;
    }

    if (ev.kind === 'core_break_start') {
      const enemy = sim.stage.enemies.find((e) => e.instance_id === ev.enemyId);
      const enemyName = resolveLocalizedText(enemy?.name, locale, undefined, ev.enemyId);
      const causal = resolvedCausal.byCommandId.get(ev.sourceCommandId);
      rows.push({
        id: ev.id,
        abs_f: ev.abs_f,
        sub_f: ev.sub_f,
        priority: ev.priority,
        kind: 'core_break_start',
        actorId: ev.sourceActor,
        actorName: resolveActorName(sim.dataset, ev.sourceActor, locale),
        actionId: 'core_break',
        actionLabel: translate(locale, 'inspector.logCoreBreak', {
          sec: (ev.breakDurationF / sim.fps).toFixed(1),
        }),
        targetLabel: enemyName,
        isMove: false,
        isCancel: false,
        commandId: ev.sourceCommandId,
        detailBadge: 'BREAK',
        instanceLabel: causal?.instanceLabel || undefined,
        castAbsF: causal?.castAbsF,
        castSubF: causal?.castSubF,
        delayF: causal ? ev.abs_f - causal.castAbsF : undefined,
        isMultiHit: causal ? causal.hits.length > 1 : false,
      });
      continue;
    }

    if (ev.kind === 'core_break_end') {
      const enemy = sim.stage.enemies.find((e) => e.instance_id === ev.enemyId);
      const enemyName = resolveLocalizedText(enemy?.name, locale, undefined, ev.enemyId);
      rows.push({
        id: ev.id,
        abs_f: ev.abs_f,
        sub_f: ev.sub_f,
        priority: ev.priority,
        kind: 'core_break_end',
        actorId: ev.enemyId,
        actorName: enemyName,
        actionId: 'core_break_end',
        actionLabel: translate(locale, 'inspector.logCoreBreakEnd'),
        targetLabel: enemyName,
        isMove: false,
        isCancel: false,
        detailBadge: translate(locale, 'inspector.logCoreBreakEndBadge'),
      });
      continue;
    }

    if (ev.kind === 'effect_hit') {
      const eff = ev.effect;
      const baseAction = resolveActionLabel(sim.dataset, ev.actor, ev.actionId, locale);
      let detail = '';
      let badge = '';
      let isDamageHit = false;
      let hitKey: string | undefined;
      let effectiveMultiplier: number | undefined;
      let estimatedDamage: number | null | undefined;
      let damageHitCount: number | undefined;
      let targetEnemyId: string | undefined;
      let extraMemo: string | undefined;

      if (eff.type === 'dmg') {
        isDamageHit = true;
        const eventHits = hitsByEventId.get(ev.id) ?? [];
        const primary = pickPrimaryHit(sim, eventHits);
        if (primary) {
          hitKey = primary.hitId;
          effectiveMultiplier = primary.effectiveMultiplier;
          estimatedDamage = primary.estimatedDamage;
          targetEnemyId = primary.targetEnemyId;
          damageHitCount = eventHits.length;
          if (eventHits.length > 1) {
            extraMemo = eventHits
              .map((h) => {
                const enemyObj = sim.stage.enemies.find((e) => e.instance_id === h.targetEnemyId);
                const ename = resolveLocalizedText(enemyObj?.name, locale, undefined, h.targetEnemyId);
                return `${ename} ×${h.effectiveMultiplier.toFixed(2)}`;
              })
              .join(' / ');
          }
        } else {
          targetEnemyId = ev.targetEnemyIds[0];
        }
        detail = translate(locale, 'inspector.logHitDmg', {
          action: baseAction,
          seq: ev.seq,
          mult: eff.mult,
        });
        badge = 'DMG';
      } else if (eff.type === 'core') {
        detail = translate(locale, 'inspector.logHitCore', {
          action: baseAction,
          seq: ev.seq,
          value: eff.value,
        });
        badge = 'CORE';
      } else if (eff.type === 'mark') {
        detail = translate(locale, 'inspector.logHitMark', {
          action: baseAction,
          tag: eff.tag,
        });
        badge = 'MARK';
      } else if (eff.type === 'field') {
        detail = translate(locale, 'inspector.logHitField', {
          action: baseAction,
          label: resolveLocalizedText(eff.label, locale, undefined, eff.field_id),
        });
        badge = 'FIELD';
      } else if (eff.type === 'buff') {
        detail = translate(locale, 'inspector.logHitBuff', {
          action: baseAction,
          label: resolveLocalizedText(eff.modifier.label, locale, undefined, eff.modifier.id),
        });
        badge = 'BUFF';
      } else if (eff.type === 'energy') {
        if (ev.lockedPos && ev.potestasOutcome === 'missed') {
          detail = translate(locale, 'inspector.logHitEnergyMissed', {
            action: baseAction,
          });
          badge = 'MISS';
        } else if (ev.lockedPos && ev.potestasOutcome === 'retargeted' && ev.resolvedAllyId) {
          const actualName = resolveActorName(sim.dataset, ev.resolvedAllyId, locale);
          const intendedName = ev.intendedTargetUnit
            ? resolveActorName(sim.dataset, ev.intendedTargetUnit, locale)
            : '—';
          detail = translate(locale, 'inspector.logHitEnergyRetargeted', {
            action: baseAction,
            actual: actualName,
            intended: intendedName,
            amount: eff.amount,
          });
          badge = 'MISFIRE';
        } else if (ev.lockedPos && ev.resolvedAllyId) {
          const resolvedName = resolveActorName(sim.dataset, ev.resolvedAllyId, locale);
          detail = translate(locale, 'inspector.logHitEnergyTarget', {
            action: baseAction,
            target: resolvedName,
            amount: eff.amount,
          });
          badge = 'EN';
        } else {
          detail = translate(locale, 'inspector.logHitEnergy', {
            action: baseAction,
            amount: eff.amount,
          });
          badge = 'EN';
        }
      } else {
        continue;
      }

      const resolveTargetDisplayName = (id: string): string => {
        const summonLabel = summonLabelById.get(id);
        if (summonLabel) {
          return resolveLocalizedText(summonLabel, locale, undefined, id);
        }
        const eObj = sim.stage.enemies.find((e) => e.instance_id === id);
        if (eObj) {
          return resolveLocalizedText(eObj.name, locale, undefined, id);
        }
        return resolveActorName(sim.dataset, id, locale);
      };
      let resolvedTargetLabel: string;
      if (eff.type === 'buff') {
        const buffTargets =
          ev.resolvedBuffTargetIds ??
          (() => {
            const scope = eff.modifier.scope;
            if (scope === 'self') return [ev.actor];
            if (scope === 'team') return sim.roster.entries.map((r) => r.convict_id);
            if (scope === 'other_allies') {
              return sim.roster.entries
                .filter((r) => r.convict_id !== ev.actor)
                .map((r) => r.convict_id);
            }
            if (scope === 'ally') {
              if (ev.lockedPos) return ev.resolvedAllyId ? [ev.resolvedAllyId] : [];
              return ev.targetUnit ? [ev.targetUnit] : [ev.actor];
            }
            return ev.targetEnemyIds;
          })();
        resolvedTargetLabel =
          buffTargets.length > 0
            ? buffTargets.map(resolveTargetDisplayName).join(', ')
            : `(${ev.targetPos.x},${ev.targetPos.y})`;
      } else {
        const targetEnemies = ev.targetEnemyIds.map(resolveTargetDisplayName).join(', ');
        resolvedTargetLabel = ev.lockedPos
          ? ev.resolvedAllyId
            ? `${resolveActorName(sim.dataset, ev.resolvedAllyId, locale)} (${ev.lockedPos.x},${ev.lockedPos.y})`
            : `(${ev.lockedPos.x},${ev.lockedPos.y})`
          : targetEnemies || `(${ev.targetPos.x},${ev.targetPos.y})`;
      }
      const causal = resolvedCausal.byCommandId.get(ev.commandId);

      rows.push({
        id: ev.id,
        abs_f: ev.abs_f,
        sub_f: ev.sub_f,
        priority: ev.priority,
        kind: 'hit',
        actorId: ev.actor,
        actorName: resolveActorName(sim.dataset, ev.actor, locale),
        actionId: ev.actionId,
        actionLabel: detail,
        targetLabel: resolvedTargetLabel,
        memo: extraMemo,
        isMove: false,
        isCancel: false,
        commandId: ev.commandId,
        detailBadge: badge,
        isDamageHit,
        ...(hitKey !== undefined ? { hitKey } : {}),
        effectiveMultiplier,
        estimatedDamage,
        damageHitCount,
        targetEnemyId,
        seq: ev.seq,
        instanceLabel: causal?.instanceLabel || undefined,
        castAbsF: causal?.castAbsF,
        castSubF: causal?.castSubF,
        delayF: causal ? ev.abs_f - causal.castAbsF : undefined,
        isMultiHit: causal ? causal.hits.length > 1 : false,
      });
    }

    if (ev.kind === 'energy_gain') {
      const cbName = resolveLocalizedText(
        ev.label ?? (ev.crimebrandId ? sim.dataset.crimebrands[ev.crimebrandId]?.name : undefined),
        locale,
        undefined,
        ev.crimebrandId ?? ev.sourceUnitId
      );
      const targetsText = ev.targetUnitIds
        .map((tid) => resolveActorName(sim.dataset, tid, locale))
        .join(', ');
      rows.push({
        id: ev.id,
        abs_f: ev.abs_f,
        sub_f: ev.sub_f,
        priority: ev.priority,
        kind: 'hit',
        actorId: ev.sourceUnitId,
        actorName: resolveActorName(sim.dataset, ev.sourceUnitId, locale),
        actionId: ev.actionId ?? ev.crimebrandId ?? 'energy_gain',
        actionLabel: translate(locale, 'inspector.logCbEnergyGain', {
          cb: cbName,
          amount: ev.amount,
        }),
        targetLabel: targetsText || resolveActorName(sim.dataset, ev.sourceUnitId, locale),
        isMove: false,
        isCancel: false,
        commandId: ev.commandId,
        detailBadge: 'EN',
        castAbsF: ev.castAbsF,
        castSubF: ev.castSubF,
        delayF: ev.castAbsF !== undefined ? ev.abs_f - ev.castAbsF : 0,
      });
    }

    if (ev.kind === 'mark_consume') {
      const markLabel = resolveMarkLabel(ev.tag, locale, sim.dataset.rules.mark_labels);
      const sourceDisplay = formatMarkConsumeSourceLabel(sim.dataset, ev, locale);
      const actionLabel = sourceDisplay
        ? translate(locale, 'inspector.logMarkConsumeWithSource', {
            mark: markLabel,
            stacks: ev.stacksConsumed,
            source: sourceDisplay,
          })
        : translate(locale, 'inspector.logMarkConsume', {
            mark: markLabel,
            stacks: ev.stacksConsumed,
          });
      const summonLabel = summonLabelById.get(ev.enemyId);
      const enemyObj = sim.stage.enemies.find((e) => e.instance_id === ev.enemyId);
      const targetName = summonLabel
        ? resolveLocalizedText(summonLabel, locale, undefined, ev.enemyId)
        : resolveLocalizedText(enemyObj?.name, locale, undefined, ev.enemyId);
      rows.push({
        id: ev.id,
        abs_f: ev.abs_f,
        sub_f: ev.sub_f,
        priority: ev.priority,
        kind: 'hit',
        actorId: ev.consumerUnitId,
        actorName: resolveActorName(sim.dataset, ev.consumerUnitId, locale),
        actionId: ev.actionId ?? `mark_consume:${ev.tag}`,
        actionLabel,
        targetLabel: targetName,
        isMove: false,
        isCancel: false,
        commandId: ev.commandId,
        detailBadge: 'MARK',
        targetEnemyId: ev.enemyId,
        markConsumeSourceUnitId: ev.sourceUnitId,
        markConsumeSourceDisplay: sourceDisplay,
        markConsumeSourceModifierId: ev.sourceModifierId,
        markConsumeTriggerKind: ev.triggerKind,
      });
    }
  }

  return rows;
}

// 移動フィルタ（既定: reposition 非表示・cancel 保持）と解像度モードに応じてログ行をフィルタリングする
export function filterLogRows(
  rows: readonly LogRow[],
  showAllMoves: boolean,
  resolutionMode: ResolutionMode = 3
): LogRow[] {
  return rows.filter((row) => {
    // 通常移動 (purpose: 'reposition') はデフォルト非表示、モーキャン (purpose: 'cancel') は常に表示
    if (!showAllMoves && row.isMove && row.purpose === 'reposition') {
      return false;
    }
    if (resolutionMode === 2) {
      // バフ帯モードではコマンドとコア露出・ブレイク節目に整理表示する
      return row.kind !== 'hit';
    }
    return true;
  });
}

// 解像度モード 1（かんたんフロー）用の phase 別手順カードを構築する
export function buildPhaseFlowGroups(
  sim: SimulationTimeline,
  showAllMoves: boolean,
  locale: Locale = DEFAULT_LOCALE
): PhaseFlowGroup[] {
  const commandIndexById = new Map<string, { order: number; cmd: ChartCommand }>();
  const visibleCommands = sim.sortedCommands.filter(
    (cmd) => showAllMoves || !(cmd.action_id === 'move' && cmd.purpose === 'reposition')
  );

  visibleCommands.forEach((cmd, idx) => {
    commandIndexById.set(cmd.id, { order: idx + 1, cmd });
  });

  const groupMap = new Map<string, PhaseFlowCard[]>();

  visibleCommands.forEach((cmd, idx) => {
    const resolvedPhase = resolveLocalizedText(cmd.phase, locale).trim();
    const phase =
      resolvedPhase.length > 0 ? resolvedPhase : translate(locale, 'inspector.logDefaultPhase');
    const convict = cmd.actor === 'chief' ? undefined : sim.dataset.convicts[cmd.actor];
    const dependencyLabels = cmd.depends_on.map((depId) => {
      const found = commandIndexById.get(depId);
      if (!found) {
        return depId;
      }
      const depActor = resolveActorName(sim.dataset, found.cmd.actor, locale);
      const depAction = resolveActionLabel(
        sim.dataset,
        found.cmd.actor,
        found.cmd.action_id,
        locale
      );
      return `#${found.order} ${translate(locale, 'format.actorAction', {
        actor: depActor,
        action: depAction,
      })}`;
    });

    const card: PhaseFlowCard = {
      order: idx + 1,
      command: cmd,
      actorName: resolveActorName(sim.dataset, cmd.actor, locale),
      tendency: convict?.tendency,
      actionLabel: resolveActionLabel(sim.dataset, cmd.actor, cmd.action_id, locale),
      targetLabel: formatTargetLabel(sim, cmd.target_pos, cmd.target_unit, locale),
      dependencyLabels,
      isCancel: cmd.purpose === 'cancel',
    };

    const list = groupMap.get(phase) ?? [];
    list.push(card);
    groupMap.set(phase, list);
  });

  const groups: PhaseFlowGroup[] = Array.from(groupMap.entries()).map(([phase, cards]) => ({
    phase,
    cards,
  }));

  // Wave 開始・敵撃破のマイルストーンを各フェーズの時系列位置へ紐付ける（既存無定義ステージでは一切追加しない）
  const milestones: PhaseFlowMilestone[] = [];
  for (const ev of sim.events) {
    if (ev.kind === 'wave_start') {
      const waveName = resolveWaveDisplayName(
        { order: ev.waveOrder, name: ev.waveName },
        locale
      );
      const reasonText = ev.advanceReasonFromPrev
        ? formatWaveAdvanceReason(ev.advanceReasonFromPrev, locale)
        : undefined;
      const cumLossText = formatWaveCumulativeLossLabel(ev.cumulativeLossF, locale);
      milestones.push({
        id: ev.id,
        kind: 'wave_start',
        abs_f: ev.abs_f,
        sub_f: ev.sub_f,
        label: translate(locale, 'inspector.logWaveStartAction', { name: waveName }),
        badge: translate(locale, 'inspector.logWaveStartBadge'),
        detail: reasonText
          ? translate(locale, 'inspector.logWaveStartMemo', {
              reason: reasonText,
              cumLoss: cumLossText,
            })
          : undefined,
      });
    } else if (ev.kind === 'enemy_defeat') {
      const enemy = sim.stage.enemies.find((e) => e.instance_id === ev.enemyId);
      const enemyName = resolveLocalizedText(enemy?.name, locale, undefined, ev.enemyId);
      const waveInfo = ev.waveId ? sim.waveResolution.waveById[ev.waveId] : undefined;
      const waveLabel =
        waveInfo && !waveInfo.isImplicit ? resolveWaveDisplayName(waveInfo, locale) : undefined;
      milestones.push({
        id: ev.id,
        kind: 'enemy_defeat',
        abs_f: ev.abs_f,
        sub_f: ev.sub_f,
        label: `${enemyName} — ${translate(locale, 'inspector.logEnemyDefeatAction')}`,
        badge: translate(locale, 'inspector.logEnemyDefeatBadge'),
        detail: waveLabel ? translate(locale, 'board.enemyWaveLine', { wave: waveLabel }) : undefined,
      });
    }
  }

  if (milestones.length > 0 && groups.length > 0) {
    for (const ms of milestones) {
      let targetIdx = groups.length - 1;
      for (let gIdx = 0; gIdx < groups.length; gIdx += 1) {
        const nextGroup = groups[gIdx + 1];
        const nextStartF = nextGroup?.cards[0]?.command.input_f;
        if (nextStartF === undefined || ms.abs_f < nextStartF) {
          targetIdx = gIdx;
          break;
        }
      }
      const targetGroup = groups[targetIdx];
      if (targetGroup) {
        if (!targetGroup.milestones) {
          targetGroup.milestones = [];
        }
        targetGroup.milestones.push(ms);
      }
    }
  }

  return groups;
}

function detectConditionalCrimebrandKind(
  condition: string | undefined
): ConditionalCrimebrandConditionKind | null {
  if (!condition) {
    return null;
  }
  if (referencesLastMovedAlly(condition)) {
    return 'last_moved';
  }
  if (/\bis_in_front_of_bearer\b/.test(condition) || /\bis_in_front_of\s*\(/.test(condition)) {
    return 'in_front_of_bearer';
  }
  return null;
}

// 状態／位置連動型の常駐刻印（例: 「道の果て」caster_is_last_moved、「暗潮の灯台」is_in_front_of_bearer）について、
// 計算エンジン側のイベント列やダメージ計算へ副作用を一切与えずに、タイムライン描画専用の有効区間（Visual Buff Span）を導出する純粋関数。
// ・0F 初期配置 + 全 unit_move 時刻（同フレームのスワップは sub_f 昇順で不可分解決）+ maxFrame に沿って走査する。
// ・unique_in_team: true 刻印は複数人装備時でも対象トラック上で二重生成しない。
export function deriveConditionalCrimebrandBuffSpans(
  sim: SimulationTimeline,
  maxFrame: number,
  locale: Locale = DEFAULT_LOCALE
): ConditionalCrimebrandBuffSpan[] {
  const safeMaxF = Math.max(0, Math.floor(maxFrame));
  if (safeMaxF <= 0) {
    return [];
  }

  interface CandidateRule {
    bearerUnitId: string;
    crimebrandId: string;
    crimebrandName: string;
    uniqueInTeam: boolean;
    effectiveScope: ModifierSpec['scope'];
    modifier: ModifierSpec;
    conditionKind: ConditionalCrimebrandConditionKind;
    effectSummary: string;
  }

  const rules: CandidateRule[] = [];
  for (const entry of sim.roster.entries) {
    for (const cbId of entry.crimebrands) {
      const cb = sim.dataset.crimebrands[cbId];
      if (!cb) continue;
      if (!cb.triggers.includes('always') && !cb.triggers.includes('battle_init')) {
        continue;
      }
      const cbDefaultScope = cb.scope ?? 'self';
      const cbName = resolveLocalizedText(cb.name, locale, undefined, cb.id);
      for (const mod of cb.modifiers) {
        if (!checkRequires(mod.requires, entry, locale).satisfied) {
          continue;
        }
        const effectiveScope =
          mod.scope === 'self' && cbDefaultScope !== 'self' ? cbDefaultScope : mod.scope;
        if (
          effectiveScope === 'enemy' ||
          effectiveScope === 'all_enemies' ||
          effectiveScope === 'target'
        ) {
          continue;
        }
        const conditionKind = detectConditionalCrimebrandKind(mod.condition);
        if (!conditionKind) {
          continue;
        }
        const effectSummary = resolveLocalizedText(mod.label, locale, undefined, cbName);
        rules.push({
          bearerUnitId: entry.convict_id,
          crimebrandId: cb.id,
          crimebrandName: cbName,
          uniqueInTeam: Boolean(cb.unique_in_team),
          effectiveScope,
          modifier: mod,
          conditionKind,
          effectSummary,
        });
      }
    }
  }

  if (rules.length === 0) {
    return [];
  }

  const allyIds = sim.roster.entries.map((e) => e.convict_id);
  const allyPositions: Record<string, GridPos> = {};
  for (const entry of sim.roster.entries) {
    const init = sim.chart.initial_positions[entry.convict_id] ?? { x: 0, y: 0 };
    allyPositions[entry.convict_id] = { x: init.x, y: init.y };
  }

  // 全 unit_move イベントを abs_f ごとにグループ化（同 F の 2 人スワップを sub_f 昇順で一括反映し、0F 中間バーを防ぐ）
  type MoveEv = Extract<TimelineEvent, { kind: 'unit_move' }>;
  const movesByFrame = new Map<number, MoveEv[]>();
  const moveFrames: number[] = [];
  for (const ev of sim.events) {
    if (ev.kind !== 'unit_move' || ev.abs_f < 0 || ev.abs_f > safeMaxF) {
      continue;
    }
    let list = movesByFrame.get(ev.abs_f);
    if (!list) {
      list = [];
      movesByFrame.set(ev.abs_f, list);
      moveFrames.push(ev.abs_f);
    }
    list.push(ev);
  }
  moveFrames.sort((a, b) => a - b);

  let lastMovedAllyId: string | null = null;

  interface ActiveRuleMatch {
    rule: CandidateRule;
    targetUnitId: string;
  }

  const evaluateActiveMatches = (): Map<string, ActiveRuleMatch> => {
    const active = new Map<string, ActiveRuleMatch>();
    for (const rule of rules) {
      for (const targetUnitId of allyIds) {
        if (rule.effectiveScope === 'other_allies' && targetUnitId === rule.bearerUnitId) {
          continue;
        }
        if (rule.effectiveScope === 'self' && targetUnitId !== rule.bearerUnitId) {
          continue;
        }

        let matched = false;
        if (rule.conditionKind === 'last_moved') {
          matched = lastMovedAllyId !== null && targetUnitId === lastMovedAllyId;
        } else if (rule.conditionKind === 'in_front_of_bearer') {
          const bearerPos = allyPositions[rule.bearerUnitId];
          const targetPos = allyPositions[targetUnitId];
          matched = Boolean(
            bearerPos &&
              targetPos &&
              targetPos.x === bearerPos.x + 1 &&
              targetPos.y === bearerPos.y
          );
        }

        if (!matched) {
          continue;
        }

        const dedupScopeKey = rule.uniqueInTeam
          ? `unique:${rule.crimebrandId}:${rule.modifier.id}`
          : `${rule.bearerUnitId}:${rule.crimebrandId}:${rule.modifier.id}`;
        const activeKey = `${targetUnitId}::${dedupScopeKey}`;
        if (!active.has(activeKey)) {
          active.set(activeKey, { rule, targetUnitId });
        }
      }
    }
    return active;
  };

  interface OpenSpan {
    startF: number;
    match: ActiveRuleMatch;
  }

  const openSpans = new Map<string, OpenSpan>();
  const closedSpans: Array<{ startF: number; endF: number; match: ActiveRuleMatch }> = [];

  const syncCheckpoint = (frameF: number): void => {
    const nextActive = evaluateActiveMatches();
    for (const [key, open] of Array.from(openSpans.entries())) {
      const nextMatch = nextActive.get(key);
      if (!nextMatch || nextMatch.rule.bearerUnitId !== open.match.rule.bearerUnitId) {
        if (frameF > open.startF) {
          closedSpans.push({ startF: open.startF, endF: frameF, match: open.match });
        }
        openSpans.delete(key);
      }
    }
    for (const [key, match] of nextActive.entries()) {
      if (!openSpans.has(key)) {
        openSpans.set(key, { startF: frameF, match });
      }
    }
  };

  // 0F 時点（もし 0F に unit_move があれば適用後）の初期状態を評価
  const zeroMoves = movesByFrame.get(0);
  if (zeroMoves) {
    for (const mv of zeroMoves) {
      if (mv.summonId) continue;
      allyPositions[mv.actor] = { x: mv.toPos.x, y: mv.toPos.y };
      lastMovedAllyId = mv.actor;
    }
  }
  syncCheckpoint(0);

  for (const frameF of moveFrames) {
    if (frameF === 0) continue;
    const moves = movesByFrame.get(frameF);
    if (!moves) continue;
    for (const mv of moves) {
      if (mv.summonId) continue;
      allyPositions[mv.actor] = { x: mv.toPos.x, y: mv.toPos.y };
      lastMovedAllyId = mv.actor;
    }
    syncCheckpoint(frameF);
  }

  for (const open of openSpans.values()) {
    if (safeMaxF > open.startF) {
      closedSpans.push({ startF: open.startF, endF: safeMaxF, match: open.match });
    }
  }

  const remPrefix = translate(locale, 'header.clockRemPrefix');
  const fmtTipTime = (absF: number): string =>
    `${remPrefix} ${formatRemainingTime(absF, sim.timeLimitF, sim.fps)} / ${absF}F`;

  return closedSpans
    .sort((a, b) => {
      if (a.startF !== b.startF) return a.startF - b.startF;
      if (a.endF !== b.endF) return a.endF - b.endF;
      const tCmp = a.match.targetUnitId.localeCompare(b.match.targetUnitId);
      if (tCmp !== 0) return tCmp;
      return a.match.rule.crimebrandId.localeCompare(b.match.rule.crimebrandId);
    })
    .map(({ startF, endF, match }, idx) => {
      const { rule, targetUnitId } = match;
      const bearerName = resolveActorName(sim.dataset, rule.bearerUnitId, locale);
      const targetName = resolveActorName(sim.dataset, targetUnitId, locale);
      const reasonText =
        rule.conditionKind === 'last_moved'
          ? translate(locale, 'timeline.condCbReasonLastMoved')
          : translate(locale, 'timeline.condCbReasonInFront');

      const tooltipLines = [
        translate(locale, 'timeline.condCbTipTitle', { cb: rule.crimebrandName }),
        translate(locale, 'timeline.condCbBearerTarget', {
          bearer: bearerName,
          target: targetName,
        }),
        translate(locale, 'timeline.condCbReason', { reason: reasonText }),
        translate(locale, 'timeline.condCbEffect', { effect: rule.effectSummary }),
        translate(locale, 'timeline.lanePeriod', {
          start: fmtTipTime(startF),
          end: fmtTipTime(endF),
        }),
        translate(locale, 'timeline.laneDuration', { frames: endF - startF }),
      ];

      return {
        id: `cond_cb_${rule.crimebrandId}_${rule.modifier.id}_${targetUnitId}_${startF}_${endF}_${idx}`,
        crimebrandId: rule.crimebrandId,
        crimebrandName: rule.crimebrandName,
        modifierId: rule.modifier.id,
        bearerUnitId: rule.bearerUnitId,
        targetUnitId,
        conditionKind: rule.conditionKind,
        startF,
        endF,
        label: rule.effectSummary,
        effectSummary: rule.effectSummary,
        tooltip: tooltipLines.join('\n'),
      };
    });
}

// 解像度モード（1: かんたんリプレイ / 2: バフ帯 / 3: 15fps詳細）に応じたタイムライン帯フィルタ。
// 解像度 1 でも刻印バフ・通常バフ・デバフバー・力場・コア帯を省略せず常時表示し、
// 入力ロック帯・効果保証帯のみ解像度 3（15fps詳細）専用とする。
export function filterTimelineBandsForResolution(
  bands: readonly TimelineBand[],
  resolutionMode: ResolutionMode
): TimelineBand[] {
  return bands.filter((b) => {
    if (
      b.kind === 'wave' ||
      b.kind === 'enemy_alive' ||
      b.kind === 'core_expose' ||
      b.kind === 'core_break' ||
      b.kind === 'field' ||
      b.kind === 'buff'
    ) {
      return true;
    }
    if (resolutionMode === 1 || resolutionMode === 2) {
      return b.kind !== 'input_lock' && b.kind !== 'cancel_guard';
    }
    return true;
  });
}

export interface TimelineBandSubRowSlot {
  row: number;
  rowCount: number;
}

// 同一ユニットトラック内の同一バフ／デバフ／力場を識別する正規化グループキーを生成する。
// リフレッシュ・スタック更新が同一キーへ集約されることで、破綻編成等の高頻度更新による階段状増殖を防止する。
export function buildTimelineBuffGroupKey(
  kind: TimelineBand['kind'],
  isDebuff: boolean,
  sourceUnitId: string | undefined,
  buffId: string | undefined
): string | undefined {
  if (!buffId) return undefined;
  return `${kind}:${isDebuff ? 'debuff' : 'buff'}:${sourceUnitId ?? ''}:${buffId}`;
}

export function resolveTimelineBandGroupKey(band: TimelineBand): string | undefined {
  if (band.buffGroupKey) return band.buffGroupKey;
  if (band.buffId) {
    return buildTimelineBuffGroupKey(
      band.kind,
      Boolean(band.isDebuff),
      band.sourceUnitId,
      band.buffId
    );
  }
  return undefined;
}

// 同一トラック内の同一 buffId（または同一 modifierId＋付与元）の連続／重複／リフレッシュ区間を
// 1 本の連続帯へ統合（重複時は直前区間を次付与 F でクランプ・連続連結）し、更新回数・スタック推移を可視化する純粋ヘルパ。
export function consolidateTimelineBuffBands(
  bands: readonly TimelineBand[],
  timeLimitF: number,
  fps: number,
  locale: Locale = DEFAULT_LOCALE
): TimelineBand[] {
  const passthrough: Array<{ order: number; band: TimelineBand }> = [];
  const grouped = new Map<string, Array<{ order: number; band: TimelineBand }>>();

  bands.forEach((band, order) => {
    const isConsolidatable = band.kind === 'buff' || band.kind === 'field';
    const groupKey = isConsolidatable ? resolveTimelineBandGroupKey(band) : undefined;
    if (!isConsolidatable || !groupKey) {
      passthrough.push({ order, band });
      return;
    }
    const list = grouped.get(groupKey) ?? [];
    list.push({ order, band });
    grouped.set(groupKey, list);
  });

  if (grouped.size === 0) {
    return [...bands];
  }

  const remPrefix = translate(locale, 'header.clockRemPrefix');
  const fmtTipTime = (absF: number): string =>
    `${remPrefix} ${formatRemainingTime(absF, timeLimitF, fps)} / ${absF}F`;

  const mergedEntries: Array<{ order: number; band: TimelineBand }> = [...passthrough];

  for (const [groupKey, items] of grouped.entries()) {
    const sorted = [...items].sort((a, b) =>
      a.band.startF !== b.band.startF
        ? a.band.startF - b.band.startF
        : a.band.endF !== b.band.endF
          ? a.band.endF - b.band.endF
          : a.order - b.order
    );

    const chains: Array<{ firstOrder: number; members: TimelineBand[] }> = [];
    for (const item of sorted) {
      const lastChain = chains[chains.length - 1];
      if (!lastChain) {
        chains.push({ firstOrder: item.order, members: [item.band] });
        continue;
      }
      const chainMaxEndF = lastChain.members.reduce((acc, m) => Math.max(acc, m.endF), -Infinity);
      // 重複または隣接リフレッシュ（next.startF <= prevEndF）は同一連続帯へ連結する
      if (item.band.startF <= chainMaxEndF) {
        lastChain.members.push(item.band);
      } else {
        chains.push({ firstOrder: item.order, members: [item.band] });
      }
    }

    for (const chain of chains) {
      const first = chain.members[0]!;
      if (chain.members.length === 1) {
        mergedEntries.push({
          order: chain.firstOrder,
          band: {
            ...first,
            buffGroupKey: groupKey,
          },
        });
        continue;
      }

      const startF = first.startF;
      const endF = chain.members.reduce((acc, m) => Math.max(acc, m.endF), first.endF);
      const refreshCount = chain.members.length;

      // スタック定義がある場合はチェーン内の推移（初期→最大スタック）を算出する
      const stackMax = chain.members.reduce<number | undefined>(
        (acc, m) => (m.stackMax !== undefined ? Math.max(acc ?? 0, m.stackMax) : acc),
        undefined
      );
      let startStack = 1;
      let curStack = 0;
      let maxStack = 1;
      const hasMultiStack = stackMax !== undefined && stackMax > 1;
      if (hasMultiStack) {
        chain.members.forEach((m, idx) => {
          const add = m.stackAdd ?? 1;
          if (idx === 0) {
            curStack = Math.min(stackMax, m.resetStacksOnApply ? (m.stackAdd ?? stackMax) : add);
            startStack = curStack;
            maxStack = curStack;
          } else if (m.resetStacksOnApply) {
            curStack = Math.min(stackMax, m.stackAdd ?? stackMax);
            maxStack = Math.max(maxStack, curStack);
          } else {
            curStack = Math.min(stackMax, curStack + add);
            maxStack = Math.max(maxStack, curStack);
          }
        });
      }

      const baseLabel = first.label;
      let mergedLabel = baseLabel;
      if (hasMultiStack && maxStack > 1) {
        mergedLabel =
          startStack < maxStack
            ? `${baseLabel} (${startStack}→${maxStack})`
            : `${baseLabel} (×${maxStack})`;
      } else if (refreshCount > 1) {
        mergedLabel = `${baseLabel} (↻${refreshCount})`;
      }

      // 既存ツールチップのタイトル行（および任意の付与元→対象行）を保持し、統合後の期間・更新回数を提示する
      const firstLines = first.tooltip.split('\n');
      const headerLines: string[] = [];
      if (firstLines[0]) {
        headerLines.push(firstLines[0]);
      }
      if (
        firstLines[1] &&
        !firstLines[1].includes(':') === false &&
        (firstLines[1].includes('→') || firstLines[1].includes('->'))
      ) {
        headerLines.push(firstLines[1]);
      }

      const tipLines = [
        ...headerLines,
        translate(locale, 'timeline.lanePeriod', {
          start: fmtTipTime(startF),
          end: fmtTipTime(endF),
        }),
        translate(locale, 'timeline.laneDuration', { frames: Math.max(0, endF - startF) }),
        translate(locale, 'timeline.laneBuffRefreshCount', { count: refreshCount }),
        ...(hasMultiStack && maxStack > 1
          ? [
              translate(locale, 'timeline.laneBuffStackRange', {
                start: startStack,
                max: maxStack,
              }),
            ]
          : []),
      ];

      mergedEntries.push({
        order: chain.firstOrder,
        band: {
          ...first,
          startF,
          endF,
          label: mergedLabel,
          tooltip: tipLines.join('\n'),
          buffGroupKey: groupKey,
          refreshCount,
          ...(hasMultiStack ? { stackCount: curStack, maxStackCount: maxStack } : {}),
        },
      });
    }
  }

  mergedEntries.sort((a, b) => a.order - b.order);
  return mergedEntries.map((entry) => entry.band);
}

// 同一トラック上で時間区間が重なる異なるバフ／デバフ／力場帯を縦サブ行 (0, 1, ...) へ自動分離する純粋ヘルパ。
// 同一 buffGroupKey（同一 buffId＋付与元）の帯はリフレッシュ／断続再付与を含め必ず同一の 1 サブ行へ固定集約する。
export function assignBuffBandSubRows(
  bands: readonly TimelineBand[]
): Map<string, TimelineBandSubRowSlot> {
  const result = new Map<string, TimelineBandSubRowSlot>();
  const stackable = bands.filter((b) => b.kind === 'buff' || b.kind === 'field');

  if (stackable.length === 0) {
    return result;
  }

  interface SubRowGroup {
    key: string;
    bands: TimelineBand[];
    intervals: Array<{ startF: number; endF: number }>;
    minStartF: number;
    maxEndF: number;
  }

  const groupMap = new Map<string, SubRowGroup>();
  let anonymousSeq = 0;

  for (const band of stackable) {
    const resolvedKey = resolveTimelineBandGroupKey(band);
    const key = resolvedKey ? `g:${resolvedKey}` : `u:${anonymousSeq++}:${band.id}`;
    let group = groupMap.get(key);
    if (!group) {
      group = {
        key,
        bands: [],
        intervals: [],
        minStartF: band.startF,
        maxEndF: band.endF,
      };
      groupMap.set(key, group);
    }
    group.bands.push(band);
    group.intervals.push({ startF: band.startF, endF: band.endF });
    if (band.startF < group.minStartF) group.minStartF = band.startF;
    if (band.endF > group.maxEndF) group.maxEndF = band.endF;
  }

  const groups = Array.from(groupMap.values()).sort((a, b) =>
    a.minStartF !== b.minStartF ? a.minStartF - b.minStartF : b.maxEndF - a.maxEndF
  );

  const rowIntervals: Array<Array<{ startF: number; endF: number }>> = [];
  const assignedRow = new Map<string, number>();

  const overlapsAny = (
    existing: ReadonlyArray<{ startF: number; endF: number }>,
    candidates: ReadonlyArray<{ startF: number; endF: number }>
  ): boolean => {
    for (const c of candidates) {
      for (const e of existing) {
        if (c.startF < e.endF && e.startF < c.endF) {
          return true;
        }
      }
    }
    return false;
  };

  for (const group of groups) {
    let placedRow = -1;
    for (let r = 0; r < rowIntervals.length; r += 1) {
      if (!overlapsAny(rowIntervals[r]!, group.intervals)) {
        placedRow = r;
        rowIntervals[r]!.push(...group.intervals);
        break;
      }
    }
    if (placedRow < 0) {
      placedRow = rowIntervals.length;
      rowIntervals.push([...group.intervals]);
    }
    for (const band of group.bands) {
      assignedRow.set(band.id, placedRow);
    }
  }

  const totalRows = Math.max(1, rowIntervals.length);
  for (const band of stackable) {
    result.set(band.id, {
      row: assignedRow.get(band.id) ?? 0,
      rowCount: totalRows,
    });
  }
  return result;
}

// タイムラインの各トラック（ダメージサマリ・敵・局長・各味方）の帯・ピンを構築する
export function buildTimelineLanes(
  sim: SimulationTimeline,
  maxFrame: number,
  ledger?: DamageLedger,
  causalIndex?: CommandCausalIndex,
  locale: Locale = DEFAULT_LOCALE,
  damageDisplayMode: DamageDisplayMode = 'multiplier'
): TimelineLane[] {
  const lanes: TimelineLane[] = [];
  const resolvedCausal = causalIndex ?? buildCommandCausalIndex(sim, ledger, locale);
  const remPrefix = translate(locale, 'header.clockRemPrefix');
  const fmtTipTime = (absF: number): string =>
    `${remPrefix} ${formatRemainingTime(absF, sim.timeLimitF, sim.fps)} / ${absF}F`;

  const hitsByEventId = new Map<string, DamageHitRecord[]>();
  if (ledger) {
    for (const hit of ledger.hits) {
      const list = hitsByEventId.get(hit.eventId) ?? [];
      list.push(hit);
      hitsByEventId.set(hit.eventId, list);
    }
  }

  // -1. Wave 帯レーン（マルチ Wave ステージ定義あり時のみ最上段へ配置し、既存ステージの後方互換を維持）
  if (sim.waveResolution.hasExplicitWaves) {
    const waveBands: TimelineBand[] = [];
    for (const wave of sim.waveResolution.waves) {
      if (wave.startF === null) {
        continue;
      }
      const waveName = resolveWaveDisplayName(wave, locale);
      const reasonIcon = getWaveAdvanceReasonIcon(wave.advanceReason);
      const reasonLabel = formatWaveAdvanceReason(wave.advanceReason, locale);
      const lossLabel = formatWaveLossLabel(wave.lossF, locale);
      const cumLossLabel = formatWaveCumulativeLossLabel(wave.cumulativeLossF, locale);
      const rawEndF = wave.nextWaveStartF ?? wave.effectiveEndF ?? maxFrame;
      const endF = Math.min(maxFrame, Math.max(wave.startF + 1, rawEndF));
      const bandLabel =
        wave.lossF !== null
          ? `${waveName} ${reasonIcon} ${lossLabel}`
          : `${waveName} ${reasonIcon}`;

      const tipLines: string[] = [
        `${waveName} (${wave.order} / ${sim.waveResolution.waves.length})`,
        translate(locale, 'timeline.waveTipStart', { time: fmtTipTime(wave.startF) }),
      ];
      if (wave.theoreticalEarliestClearF !== null) {
        tipLines.push(
          translate(locale, 'timeline.waveTipTheoretical', {
            time: fmtTipTime(wave.theoreticalEarliestClearF),
          })
        );
      }
      if (wave.effectiveEndF !== null) {
        tipLines.push(
          translate(locale, 'timeline.waveTipActual', { time: fmtTipTime(wave.effectiveEndF) })
        );
      } else {
        tipLines.push(translate(locale, 'timeline.waveTipActualNone'));
      }
      tipLines.push(
        translate(locale, 'timeline.waveTipReason', { reason: `${reasonIcon} ${reasonLabel}` }),
        translate(locale, 'timeline.waveTipLoss', { loss: lossLabel }),
        translate(locale, 'timeline.waveTipCumLoss', { cumLoss: cumLossLabel }),
        translate(locale, 'timeline.waveTipClick')
      );

      waveBands.push({
        id: `wave_band_${wave.id}`,
        kind: 'wave',
        startF: wave.startF,
        endF,
        label: bandLabel,
        tooltip: tipLines.join('\n'),
        waveId: wave.id,
        waveOrder: wave.order,
        waveAdvanceReason: wave.advanceReason,
        waveTheoreticalClearF: wave.theoreticalEarliestClearF,
        waveEffectiveEndF: wave.effectiveEndF,
        waveLossF: wave.lossF,
        waveCumulativeLossF: wave.cumulativeLossF,
      });
    }

    lanes.push({
      id: 'lane_waves',
      unitId: '__waves__',
      kind: 'wave',
      label: translate(locale, 'timeline.laneWaveTitle'),
      sublabel:
        sim.waveResolution.totalLossF > 0
          ? translate(locale, 'timeline.laneWaveSub', {
              count: sim.waveResolution.waves.length,
              lossF: sim.waveResolution.totalLossF,
            })
          : translate(locale, 'timeline.laneWaveSubOptimal', {
              count: sim.waveResolution.waves.length,
            }),
      accentColor: '#38bdf8',
      bands: waveBands,
      pins: [],
    });
  }

  // 0. ダメージ発生（DMG）サマリレーン（最上段に固定配置し、着弾Fと倍率を一望できるようにする）
  if (ledger) {
    const hitsByTimeKey = new Map<string, DamageHitRecord[]>();
    for (const hit of ledger.hits) {
      const key = `${hit.absF}:${hit.subF}`;
      const list = hitsByTimeKey.get(key) ?? [];
      list.push(hit);
      hitsByTimeKey.set(key, list);
    }

    const dmgSummaryPins: TimelinePin[] = [];
    for (const pt of ledger.damageFrames) {
      const key = `${pt.abs_f}:${pt.sub_f}`;
      const frameHits = hitsByTimeKey.get(key) ?? [];
      if (frameHits.length === 0) continue;

      const primary = pickPrimaryHit(sim, frameHits);
      const primaryEnemyId = primary?.targetEnemyId ?? frameHits[0]?.targetEnemyId;
      const primaryEnemyHits = frameHits.filter((h) => h.targetEnemyId === primaryEnemyId);
      const primaryEnemyMult = primaryEnemyHits.reduce((acc, h) => acc + h.effectiveMultiplier, 0);
      const hasPrimaryEstDmg = primaryEnemyHits.some((h) => h.estimatedDamage !== null);
      const primaryEnemyEstDmg = hasPrimaryEstDmg
        ? primaryEnemyHits.reduce((acc, h) => acc + (h.estimatedDamage ?? 0), 0)
        : null;
      const uniqueTargets = new Set(frameHits.map((h) => h.targetEnemyId)).size;
      const commandIds = Array.from(new Set(frameHits.map((h) => h.commandId)));
      const primaryCausal = primary ? resolvedCausal.byCommandId.get(primary.commandId) : undefined;
      const singleCmdTag =
        commandIds.length === 1 && primaryCausal?.instanceLabel
          ? ` ${primaryCausal.instanceLabel}`
          : '';

      const useEstDisplay = damageDisplayMode === 'estimated_damage' && primaryEnemyEstDmg !== null;
      const primaryFullText = useEstDisplay
        ? formatEstimatedDamage(primaryEnemyEstDmg, false)
        : `×${primaryEnemyMult.toFixed(2)}`;
      const primaryShortText = useEstDisplay
        ? formatEstimatedDamage(primaryEnemyEstDmg, true)
        : `×${primaryEnemyMult.toFixed(1)}`;
      const label =
        uniqueTargets > 1
          ? `${primaryFullText}${singleCmdTag} (+${uniqueTargets - 1})`
          : `${primaryFullText}${singleCmdTag}`;
      const shortLabel = `${primaryShortText}${singleCmdTag}`;

      const detailLinesAll = frameHits.map((h) => {
        const casterName = resolveActorName(sim.dataset, h.casterId, locale);
        const actionName = resolveActionLabel(sim.dataset, h.casterId, h.actionId, locale);
        const enemyObj = sim.stage.enemies.find((e) => e.instance_id === h.targetEnemyId);
        const enemyName = resolveLocalizedText(enemyObj?.name, locale, undefined, h.targetEnemyId);
        const hitCausal = resolvedCausal.byCommandId.get(h.commandId);
        const instSuffix = hitCausal?.instanceLabel ? ` ${hitCausal.instanceLabel}` : '';
        const delayF = hitCausal ? h.absF - hitCausal.castAbsF : 0;
        const delayInfo =
          hitCausal && delayF > 0
            ? translate(locale, 'timeline.laneDmgDelayed', {
                time: formatRemainingTime(hitCausal.castAbsF, sim.timeLimitF, sim.fps),
                delayF,
              })
            : translate(locale, 'timeline.laneDmgInstant');
        const actorAction = translate(locale, 'format.actorAction', {
          actor: casterName,
          action: `${actionName}${instSuffix}`,
        });
        const estSuffix =
          h.estimatedDamage !== null ? ` / ${formatEstimatedDamage(h.estimatedDamage)}` : '';
        const dotSuffix =
          h.isPeriodicDot && h.dotSourceMark
            ? translate(locale, 'timeline.dotTickInfo', {
                mark: resolveMarkLabel(h.dotSourceMark, locale, sim.dataset.rules.mark_labels),
                tick: h.dotTickIndex ?? h.seq,
              })
            : '';
        return `• ${actorAction} → ${enemyName}  ×${h.effectiveMultiplier.toFixed(2)}${estSuffix}${
          h.isCoreBrokenAtHit ? ' [BREAK]' : ''
        }${dotSuffix} ${delayInfo}`;
      });
      const MAX_SINGLE_FRAME_DETAIL_LINES = 10;
      const detailLines =
        detailLinesAll.length > MAX_SINGLE_FRAME_DETAIL_LINES
          ? [
              ...detailLinesAll.slice(0, MAX_SINGLE_FRAME_DETAIL_LINES),
              translate(locale, 'timeline.laneDmgMoreHits', {
                count: detailLinesAll.length - MAX_SINGLE_FRAME_DETAIL_LINES,
              }),
            ]
          : detailLinesAll;

      const unitContribMap = new Map<
        string,
        { unitId: string; unitName: string; hitCount: number; multiplierSum: number }
      >();
      for (const h of frameHits) {
        const cur = unitContribMap.get(h.casterId);
        if (cur) {
          cur.hitCount += 1;
          cur.multiplierSum += h.effectiveMultiplier;
        } else {
          unitContribMap.set(h.casterId, {
            unitId: h.casterId,
            unitName: resolveActorName(sim.dataset, h.casterId, locale),
            hitCount: 1,
            multiplierSum: h.effectiveMultiplier,
          });
        }
      }
      const sourceUnitCounts = Array.from(unitContribMap.values()).sort(
        (a, b) =>
          b.multiplierSum - a.multiplierSum ||
          b.hitCount - a.hitCount ||
          a.unitId.localeCompare(b.unitId)
      );

      const isDotOnlyFrame = frameHits.every((h) => Boolean(h.isPeriodicDot));
      const frameVerif = aggregateHitRecordsVerification(frameHits);
      const frameVerifLines = formatVerificationTooltipLines(frameVerif, locale);

      dmgSummaryPins.push({
        id: `dmg_sum_${pt.abs_f}_${pt.sub_f}`,
        abs_f: pt.abs_f,
        sub_f: pt.sub_f,
        kind: 'damage_summary',
        label: isDotOnlyFrame
          ? translate(locale, 'timeline.dotHitLabel', {
              tick: primary?.dotTickIndex ?? primary?.seq ?? 1,
              val: primaryFullText,
            })
          : label,
        shortLabel: isDotOnlyFrame ? translate(locale, 'timeline.pinBadgeDot') : shortLabel,
        tooltip: [
          translate(locale, 'timeline.laneDmgSummaryTip', { time: fmtTipTime(pt.abs_f) }),
          ...detailLines,
          ...frameVerifLines,
          translate(locale, 'timeline.laneClickFormula'),
        ].join('\n'),
        commandId: primary?.commandId,
        commandIds,
        sourceUnitId: primary?.casterId,
        targetEnemyId: primaryEnemyId,
        actionId: primary?.actionId,
        seq: primary?.seq,
        instanceLabel: primaryCausal?.instanceLabel || undefined,
        castAbsF: primaryCausal?.castAbsF,
        delayF: primary && primaryCausal ? primary.absF - primaryCausal.castAbsF : undefined,
        effectiveMultiplier: primaryEnemyMult,
        estimatedDamage: primaryEnemyEstDmg,
        hitCount: frameHits.length,
        damageDisplayMode,
        sourceUnitCounts,
        clusterStartF: pt.abs_f,
        clusterEndF: pt.abs_f,
        clusterFrameCount: 1,
        clusterFrames: [{ abs_f: pt.abs_f, sub_f: pt.sub_f }],
        ...(isDotOnlyFrame
          ? {
              isPeriodicDot: true,
              dotSourceMark: primary?.dotSourceMark,
              dotTickIndex: primary?.dotTickIndex,
            }
          : {}),
        ...(frameVerif.totalPendingCount > 0
          ? {
              pendingVerificationCount: frameVerif.totalPendingCount,
              pendingVerificationAssumedCount: frameVerif.assumedCount,
              pendingVerificationEstimatedCount: frameVerif.estimatedCount,
              pendingVerificationLabels: frameVerif.items.map((it) =>
                resolveLocalizedText(it.sourceLabel, locale, undefined, it.sourceId)
              ),
            }
          : {}),
      });
    }

    lanes.push({
      id: 'lane_damage_summary',
      unitId: '__damage_summary__',
      kind: 'damage_summary',
      label: translate(locale, 'timeline.laneDmgSummary'),
      sublabel: `${ledger.damageFrames.length}F / ${ledger.hits.length} Hit`,
      accentColor: '#fb7185',
      bands: [],
      pins: dmgSummaryPins,
    });
  }

  // 1. 敵レーン（生存期間バー・コア露出帯・ブレイク帯・出現／索敵／撃破ピン）
  for (const resolvedEnemy of sim.waveResolution.enemies) {
    const enemy = resolvedEnemy.enemy;
    const enemyName = resolveLocalizedText(enemy.name, locale, undefined, enemy.instance_id);
    const bands: TimelineBand[] = [];
    const pins: TimelinePin[] = [];
    const waveInfo =
      resolvedEnemy.waveId !== undefined
        ? sim.waveResolution.waveById[resolvedEnemy.waveId]
        : undefined;
    const waveTag =
      waveInfo && !waveInfo.isImplicit ? `W${waveInfo.order}` : undefined;

    if (resolvedEnemy.reachable) {
      const aliveEndF =
        resolvedEnemy.defeatedF !== null
          ? Math.min(maxFrame, Math.max(resolvedEnemy.appearF, resolvedEnemy.defeatedF))
          : maxFrame;

      if (aliveEndF > resolvedEnemy.appearF) {
        bands.push({
          id: `alive_${enemy.instance_id}`,
          kind: 'enemy_alive',
          startF: resolvedEnemy.appearF,
          endF: aliveEndF,
          label: '',
          tooltip: [
            translate(locale, 'timeline.laneEnemyAliveTip', { name: enemyName }),
            resolvedEnemy.defeatedF !== null
              ? translate(locale, 'timeline.lanePeriod', {
                  start: fmtTipTime(resolvedEnemy.appearF),
                  end: fmtTipTime(resolvedEnemy.defeatedF),
                })
              : translate(locale, 'timeline.laneStartToEnd', {
                  start: fmtTipTime(resolvedEnemy.appearF),
                }),
            translate(locale, 'timeline.laneDuration', {
              frames: Math.max(0, aliveEndF - resolvedEnemy.appearF),
            }),
          ].join('\n'),
          sourceUnitId: enemy.instance_id,
        });
      }

      pins.push({
        id: `appear_${enemy.instance_id}`,
        abs_f: resolvedEnemy.appearF,
        sub_f: 0,
        kind: 'appear',
        label: translate(locale, 'timeline.laneAppear'),
        tooltip: [
          translate(locale, 'timeline.laneAppearTip', { name: enemyName }),
          translate(locale, 'timeline.laneTimeLine', { time: fmtTipTime(resolvedEnemy.appearF) }),
        ].join('\n'),
        sourceUnitId: enemy.instance_id,
      });
      if (resolvedEnemy.targetableF !== resolvedEnemy.appearF) {
        pins.push({
          id: `targetable_${enemy.instance_id}`,
          abs_f: resolvedEnemy.targetableF,
          sub_f: 0,
          kind: 'targetable',
          label: translate(locale, 'timeline.laneTargetable'),
          tooltip: [
            translate(locale, 'timeline.laneTargetableTip', { name: enemyName }),
            translate(locale, 'timeline.laneTimeLine', {
              time: fmtTipTime(resolvedEnemy.targetableF),
            }),
          ].join('\n'),
          sourceUnitId: enemy.instance_id,
        });
      }

      if (resolvedEnemy.defeatedF !== null) {
        pins.push({
          id: `defeat_${enemy.instance_id}`,
          abs_f: resolvedEnemy.defeatedF,
          sub_f: 0,
          kind: 'enemy_defeat',
          label: translate(locale, 'timeline.laneEnemyDefeatLabel'),
          tooltip: [
            translate(locale, 'timeline.laneEnemyDefeatTip', { name: enemyName }),
            translate(locale, 'timeline.laneTimeLine', { time: fmtTipTime(resolvedEnemy.defeatedF) }),
          ].join('\n'),
          sourceUnitId: enemy.instance_id,
        });
      }

      let currentExposeStart: number | null =
        enemy.core_spec.initial_state === 'exposed' ? resolvedEnemy.appearF : null;
      let currentExposeCount = enemy.core_spec.initial_cores;
      let currentBreakStart: number | null = null;

      for (const ev of sim.events) {
        if (ev.kind === 'enemy_defeat' && ev.enemyId === enemy.instance_id) {
          if (currentExposeStart !== null && ev.abs_f > currentExposeStart) {
            bands.push({
              id: `expose_${enemy.instance_id}_${currentExposeStart}`,
              kind: 'core_expose',
              startF: currentExposeStart,
              endF: ev.abs_f,
              label: translate(locale, 'timeline.laneExposeLabel', { count: currentExposeCount }),
              tooltip: [
                translate(locale, 'timeline.laneExposeTip', {
                  name: enemyName,
                  count: currentExposeCount,
                }),
                translate(locale, 'timeline.lanePeriod', {
                  start: fmtTipTime(currentExposeStart),
                  end: fmtTipTime(ev.abs_f),
                }),
                translate(locale, 'timeline.laneDuration', { frames: ev.abs_f - currentExposeStart }),
              ].join('\n'),
              sourceUnitId: enemy.instance_id,
            });
          }
          if (currentBreakStart !== null && ev.abs_f > currentBreakStart) {
            bands.push({
              id: `break_${enemy.instance_id}_${currentBreakStart}`,
              kind: 'core_break',
              startF: currentBreakStart,
              endF: ev.abs_f,
              label: 'BREAK ×1.5',
              tooltip: [
                translate(locale, 'timeline.laneBreakTip', { name: enemyName }),
                translate(locale, 'timeline.lanePeriod', {
                  start: fmtTipTime(currentBreakStart),
                  end: fmtTipTime(ev.abs_f),
                }),
                translate(locale, 'timeline.laneDuration', { frames: ev.abs_f - currentBreakStart }),
              ].join('\n'),
              sourceUnitId: enemy.instance_id,
            });
          }
          currentExposeStart = null;
          currentBreakStart = null;
        } else if (ev.kind === 'core_expose' && ev.enemyId === enemy.instance_id) {
          currentExposeStart = ev.abs_f;
          currentExposeCount = ev.count;
        } else if (ev.kind === 'core_break_start' && ev.enemyId === enemy.instance_id) {
          if (currentExposeStart !== null) {
            bands.push({
              id: `expose_${enemy.instance_id}_${currentExposeStart}`,
              kind: 'core_expose',
              startF: currentExposeStart,
              endF: ev.abs_f,
              label: translate(locale, 'timeline.laneExposeLabel', { count: currentExposeCount }),
              tooltip: [
                translate(locale, 'timeline.laneExposeTip', {
                  name: enemyName,
                  count: currentExposeCount,
                }),
                translate(locale, 'timeline.lanePeriod', {
                  start: fmtTipTime(currentExposeStart),
                  end: fmtTipTime(ev.abs_f),
                }),
                translate(locale, 'timeline.laneDuration', { frames: ev.abs_f - currentExposeStart }),
              ].join('\n'),
              sourceUnitId: enemy.instance_id,
            });
            currentExposeStart = null;
          }
          currentBreakStart = ev.abs_f;
        } else if (ev.kind === 'core_break_end' && ev.enemyId === enemy.instance_id) {
          if (currentBreakStart !== null) {
            bands.push({
              id: `break_${enemy.instance_id}_${currentBreakStart}`,
              kind: 'core_break',
              startF: currentBreakStart,
              endF: ev.abs_f,
              label: 'BREAK ×1.5',
              tooltip: [
                translate(locale, 'timeline.laneBreakTip', { name: enemyName }),
                translate(locale, 'timeline.lanePeriod', {
                  start: fmtTipTime(currentBreakStart),
                  end: fmtTipTime(ev.abs_f),
                }),
                translate(locale, 'timeline.laneDuration', { frames: ev.abs_f - currentBreakStart }),
              ].join('\n'),
              sourceUnitId: enemy.instance_id,
            });
            currentBreakStart = null;
          }
        }
      }

      if (currentExposeStart !== null) {
        bands.push({
          id: `expose_${enemy.instance_id}_${currentExposeStart}`,
          kind: 'core_expose',
          startF: currentExposeStart,
          endF: aliveEndF,
          label: translate(locale, 'timeline.laneExposeLabel', { count: currentExposeCount }),
          tooltip: [
            translate(locale, 'timeline.laneExposeTip', {
              name: enemyName,
              count: currentExposeCount,
            }),
            translate(locale, 'timeline.laneStartToEnd', { start: fmtTipTime(currentExposeStart) }),
          ].join('\n'),
          sourceUnitId: enemy.instance_id,
        });
      }
      if (currentBreakStart !== null) {
        bands.push({
          id: `break_${enemy.instance_id}_${currentBreakStart}`,
          kind: 'core_break',
          startF: currentBreakStart,
          endF: aliveEndF,
          label: 'BREAK ×1.5',
          tooltip: [
            translate(locale, 'timeline.laneBreakTip', { name: enemyName }),
            translate(locale, 'timeline.laneStartToEnd', { start: fmtTipTime(currentBreakStart) }),
          ].join('\n'),
          sourceUnitId: enemy.instance_id,
        });
      }

      // 対象敵へ付与されたデバフ（例: 心の早世・牧者などのイベント起動型刻印デバフおよびスキルデバフ）を敵トラックへ描画
      for (const ev of sim.events) {
        if (ev.abs_f >= aliveEndF) continue;
        if (ev.kind === 'buff_apply') {
          const isEnemyDebuff =
            ev.targetScope === 'enemy' ||
            ev.targetScope === 'all_enemies' ||
            ev.targetScope === 'target';
          if (!isEnemyDebuff || !ev.targetUnitIds.includes(enemy.instance_id)) {
            continue;
          }
          const rawEndF = ev.expiresAtF !== null ? Math.min(maxFrame, ev.expiresAtF) : maxFrame;
          const endF = Math.min(aliveEndF, rawEndF);
          if (endF <= ev.abs_f) continue;
          const modLbl = resolveLocalizedText(ev.modifier.label, locale, undefined, ev.modifier.id);
          const sourceName = resolveActorName(sim.dataset, ev.sourceUnitId, locale);
          bands.push({
            id: `enemy_debuff_${ev.id}_${enemy.instance_id}`,
            kind: 'buff',
            startF: ev.abs_f,
            endF,
            label: modLbl,
            tooltip: [
              translate(locale, 'timeline.laneDebuffTip', { label: modLbl }),
              translate(locale, 'timeline.laneBuffSourceTarget', {
                source: sourceName,
                target: enemyName,
              }),
              translate(locale, 'timeline.lanePeriod', {
                start: fmtTipTime(ev.abs_f),
                end: fmtTipTime(endF),
              }),
              translate(locale, 'timeline.laneDuration', { frames: endF - ev.abs_f }),
            ].join('\n'),
            sourceUnitId: ev.sourceUnitId,
            targetUnitId: enemy.instance_id,
            crimebrandId: ev.crimebrandId,
            buffId: ev.modifier.id,
            buffGroupKey: buildTimelineBuffGroupKey('buff', true, ev.sourceUnitId, ev.modifier.id),
            stackAdd: ev.modifier.stack?.add_stacks,
            stackMax: ev.modifier.stack?.max,
            resetStacksOnApply: ev.modifier.stack?.reset_stacks_on_apply,
            isDebuff: true,
          });
        } else if (ev.kind === 'effect_hit' && ev.effect.type === 'buff') {
          const effScope = ev.effect.modifier.scope;
          const isEnemyDebuff =
            effScope === 'enemy' || effScope === 'all_enemies' || effScope === 'target';
          if (!isEnemyDebuff || !ev.targetEnemyIds.includes(enemy.instance_id)) {
            continue;
          }
          const dur = ev.effect.modifier.duration_f;
          const rawEndF =
            dur !== undefined && dur < 9999 ? Math.min(maxFrame, ev.abs_f + dur) : maxFrame;
          const endF = Math.min(aliveEndF, rawEndF);
          if (endF <= ev.abs_f) continue;
          const modLbl = resolveLocalizedText(
            ev.effect.modifier.label,
            locale,
            undefined,
            ev.effect.modifier.id
          );
          const sourceName = resolveActorName(sim.dataset, ev.actor, locale);
          bands.push({
            id: `enemy_hit_debuff_${ev.id}_${enemy.instance_id}`,
            kind: 'buff',
            startF: ev.abs_f,
            endF,
            label: modLbl,
            tooltip: [
              translate(locale, 'timeline.laneDebuffTip', { label: modLbl }),
              translate(locale, 'timeline.laneBuffSourceTarget', {
                source: sourceName,
                target: enemyName,
              }),
              translate(locale, 'timeline.lanePeriod', {
                start: fmtTipTime(ev.abs_f),
                end: fmtTipTime(endF),
              }),
              translate(locale, 'timeline.laneDuration', { frames: endF - ev.abs_f }),
            ].join('\n'),
            sourceUnitId: ev.actor,
            targetUnitId: enemy.instance_id,
            buffId: ev.effect.modifier.id,
            buffGroupKey: buildTimelineBuffGroupKey('buff', true, ev.actor, ev.effect.modifier.id),
            stackAdd: ev.effect.modifier.stack?.add_stacks,
            stackMax: ev.effect.modifier.stack?.max,
            resetStacksOnApply: ev.effect.modifier.stack?.reset_stacks_on_apply,
            isDebuff: true,
          });
        }
      }
    }

    const baseSub = enemy.classification === 'boss' ? `BOSS ${enemy.size}` : enemy.size;
    const subParts = [
      waveTag,
      baseSub,
      !resolvedEnemy.reachable ? translate(locale, 'timeline.laneEnemyUnreached') : undefined,
    ].filter(Boolean);

    lanes.push({
      id: `lane_enemy_${enemy.instance_id}`,
      unitId: enemy.instance_id,
      kind: 'enemy',
      label: enemyName,
      sublabel: subParts.join(' · '),
      accentColor: enemy.classification === 'boss' ? '#f43f5e' : '#fb923c',
      bands: consolidateTimelineBuffBands(bands, sim.timeLimitF, sim.fps, locale),
      pins,
    });
  }

  // 2. 局長レーン（chief_enabled または局長コマンド／局長不発コマンドがある場合）
  const chiefCmds = sim.events.filter(
    (ev): ev is Extract<TimelineEvent, { kind: 'command_input' }> =>
      ev.kind === 'command_input' && ev.command.actor === 'chief'
  );
  const rejectedChiefCmds = (sim.rejectedCommands ?? []).filter((r) => r.actor === 'chief');
  const formatShortfallNum = (val: number): string => {
    const rounded = Math.round(val * 10) / 10;
    return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
  };
  const resolveShortfallResourceName = (resource: string, actorId: string): string => {
    if (resource === 'mark' && actorId === 'celine') return translate(locale, 'resource.kind.tome');
    switch (resource) {
      case 'energy':
        return translate(locale, 'resource.kind.energy');
      case 'chief_energy':
        return translate(locale, 'resource.kind.chiefEnergy');
      case 'inspiration':
        return translate(locale, 'resource.kind.inspiration');
      case 'mark':
        return translate(locale, 'resource.kind.mark');
      case 'm_value':
        return translate(locale, 'resource.kind.mValue');
      default:
        return translate(locale, 'resource.kind.none');
    }
  };
  if (sim.stage.chief_enabled || chiefCmds.length > 0 || rejectedChiefCmds.length > 0) {
    const chiefPins: TimelinePin[] = chiefCmds.map((ev) => {
      const lbl = resolveActionLabel(sim.dataset, 'chief', ev.command.action_id, locale);
      const causal = resolvedCausal.byCommandId.get(ev.command.id);
      const instSuffix = causal?.instanceLabel ? ` ${causal.instanceLabel}` : '';
      const tipLines = [
        translate(locale, 'timeline.laneChiefTip', { action: `${lbl}${instSuffix}` }),
        translate(locale, 'timeline.laneCastTime', { time: fmtTipTime(ev.abs_f) }),
      ];
      if (causal && causal.hasDelayedHit) {
        for (const h of causal.hits.filter((x) => x.delayF > 0)) {
          tipLines.push(
            translate(locale, 'timeline.laneHitLine', {
              seq: '',
              delayF: h.delayF,
              time: fmtTipTime(h.hitAbsF),
              mult: '',
            })
          );
        }
      }
      const resolvedMemo = resolveLocalizedText(ev.command.memo, locale);
      if (resolvedMemo) {
        tipLines.push(translate(locale, 'timeline.laneMemo', { memo: resolvedMemo }));
      }
      return {
        id: ev.id,
        abs_f: ev.abs_f,
        sub_f: ev.sub_f,
        kind: 'chief',
        label: `${lbl}${instSuffix}`,
        shortLabel: `${makeCompactActionName(lbl)}${instSuffix}`,
        tooltip: tipLines.join('\n'),
        commandId: ev.command.id,
        sourceUnitId: 'chief',
        actionId: ev.command.action_id,
        instanceLabel: causal?.instanceLabel || undefined,
        castAbsF: ev.abs_f,
        delayF: 0,
      };
    });

    // リソース不足で不発となった局長権能コマンドも控えめな不発ピンとしてタイムライン上へ可視化（ドラッグ修正可能）
    for (const rej of rejectedChiefCmds) {
      const lbl = resolveActionLabel(sim.dataset, 'chief', rej.actionId, locale);
      const remClock = formatRemainingTime(rej.abs_f, sim.timeLimitF, sim.fps);
      const resName = resolveShortfallResourceName(rej.resource, 'chief');
      const tipLines = [
        `${translate(locale, 'actor.chief')}「${lbl}」`,
        translate(locale, 'timeline.pinRejectedTip', {
          clock: remClock,
          frame: rej.abs_f,
          available: formatShortfallNum(rej.available),
          required: formatShortfallNum(rej.required),
          deficit: formatShortfallNum(rej.deficit),
        }),
        translate(locale, 'timeline.pinRejectedResource', { resource: resName }),
      ];
      chiefPins.push({
        id: `rejected_${rej.commandId}`,
        abs_f: rej.abs_f,
        sub_f: rej.sub_f,
        kind: 'chief',
        label: lbl,
        shortLabel: makeCompactActionName(lbl),
        tooltip: tipLines.join('\n'),
        commandId: rej.commandId,
        sourceUnitId: 'chief',
        actionId: rej.actionId,
        castAbsF: rej.abs_f,
        delayF: 0,
        isRejected: true,
      });
    }

    // 局長権能の遅延着弾ピン（例: 能力付与 +3F 座標ロック着弾・空振り・誤爆、起爆2段目）
    const chiefDelayedHits = sim.events.filter(
      (ev): ev is Extract<TimelineEvent, { kind: 'effect_hit' }> =>
        ev.kind === 'effect_hit' && ev.actor === 'chief' && ev.abs_f > ev.castAbsF
    );
    const seenChiefHitKey = new Set<string>();
    for (const ev of chiefDelayedHits) {
      const hitKey = `${ev.commandId}:${ev.seq}:${ev.abs_f}`;
      if (seenChiefHitKey.has(hitKey)) continue;
      seenChiefHitKey.add(hitKey);

      const lbl = resolveActionLabel(sim.dataset, 'chief', ev.actionId, locale);
      const causal = resolvedCausal.byCommandId.get(ev.commandId);
      const delayF = ev.abs_f - ev.castAbsF;
      const tipLines = [
        translate(locale, 'timeline.laneChiefHitTip', { action: lbl }),
        translate(locale, 'timeline.laneHitTime', { time: fmtTipTime(ev.abs_f) }),
        translate(locale, 'timeline.laneOrigin', { time: fmtTipTime(ev.castAbsF), delayF }),
      ];

      let pinLabel: string;
      let shortLabel: string;
      if (ev.lockedPos) {
        tipLines.push(
          translate(locale, 'timeline.laneChiefHitLockedPos', {
            x: ev.lockedPos.x,
            y: ev.lockedPos.y,
          })
        );
        if (ev.potestasOutcome === 'missed') {
          pinLabel = translate(locale, 'timeline.laneChiefHitMissedLabel');
          shortLabel = pinLabel;
          tipLines.push(translate(locale, 'timeline.laneChiefHitResultMissed'));
        } else if (ev.potestasOutcome === 'retargeted' && ev.resolvedAllyId) {
          const actualName = resolveActorName(sim.dataset, ev.resolvedAllyId, locale);
          const intendedName = ev.intendedTargetUnit
            ? resolveActorName(sim.dataset, ev.intendedTargetUnit, locale)
            : '—';
          pinLabel = translate(locale, 'timeline.laneChiefHitRetargetedLabel', {
            actual: actualName,
          });
          shortLabel = translate(locale, 'timeline.laneChiefHitRetargetedLabel', {
            actual: getShortUnitName(actualName),
          });
          tipLines.push(
            translate(locale, 'timeline.laneChiefHitResultRetargeted', {
              actual: actualName,
              intended: intendedName,
            })
          );
        } else {
          const targetName = ev.resolvedAllyId
            ? resolveActorName(sim.dataset, ev.resolvedAllyId, locale)
            : `(${ev.lockedPos.x},${ev.lockedPos.y})`;
          pinLabel = translate(locale, 'timeline.laneChiefHitLabel', { target: targetName });
          shortLabel = translate(locale, 'timeline.laneChiefHitLabel', {
            target: getShortUnitName(targetName),
          });
          tipLines.push(translate(locale, 'timeline.laneChiefHitResultOk', { target: targetName }));
        }
      } else {
        pinLabel = `${lbl} +${delayF}F`;
        shortLabel = `+${delayF}F`;
      }

      chiefPins.push({
        id: ev.id,
        abs_f: ev.abs_f,
        sub_f: ev.sub_f,
        kind:
          ev.effect.type === 'dmg'
            ? 'hit_dmg'
            : ev.effect.type === 'core'
              ? 'hit_core'
              : ev.effect.type === 'energy'
                ? 'hit_energy'
                : 'hit_buff',
        label: pinLabel,
        shortLabel,
        tooltip: tipLines.join('\n'),
        commandId: ev.commandId,
        sourceUnitId: 'chief',
        actionId: ev.actionId,
        seq: ev.seq,
        instanceLabel: causal?.instanceLabel || undefined,
        castAbsF: ev.castAbsF,
        delayF,
      });
    }

    // 局長権能の持続バフ帯・範囲フィールド帯（限界突破 90F / 背水の陣 / リンク 150F / 庇護 150F 等）
    const chiefBands: TimelineBand[] = [];
    for (const ev of sim.events) {
      if (ev.kind !== 'effect_hit' || ev.actor !== 'chief') continue;
      const eff = ev.effect;
      if (eff.type === 'buff') {
        const effScope = eff.modifier.scope;
        const isEnemyDebuff =
          effScope === 'enemy' || effScope === 'all_enemies' || effScope === 'target';
        const dur = eff.modifier.duration_f;
        if (!isEnemyDebuff && (dur === undefined || dur > 0)) {
          const endF = dur !== undefined && dur < 9999 ? Math.min(maxFrame, ev.abs_f + dur) : maxFrame;
          if (endF > ev.abs_f) {
            const modLbl = resolveLocalizedText(eff.modifier.label, locale, undefined, eff.modifier.id);
            chiefBands.push({
              id: `chief_buff_${ev.id}`,
              kind: 'buff',
              startF: ev.abs_f,
              endF,
              label: modLbl,
              tooltip: [
                translate(locale, 'timeline.laneBuffTip', { label: modLbl }),
                translate(locale, 'timeline.lanePeriod', {
                  start: fmtTipTime(ev.abs_f),
                  end: fmtTipTime(endF),
                }),
                translate(locale, 'timeline.laneDuration', { frames: endF - ev.abs_f }),
              ].join('\n'),
              sourceUnitId: 'chief',
              targetUnitId: ev.targetUnit,
              buffId: eff.modifier.id,
              buffGroupKey: buildTimelineBuffGroupKey('buff', false, 'chief', eff.modifier.id),
              stackAdd: eff.modifier.stack?.add_stacks,
              stackMax: eff.modifier.stack?.max,
              resetStacksOnApply: eff.modifier.stack?.reset_stacks_on_apply,
            });
          }
        }
      } else if (eff.type === 'field' && eff.duration_f > 0) {
        const endF = eff.duration_f < 9999 ? Math.min(maxFrame, ev.abs_f + eff.duration_f) : maxFrame;
        if (endF > ev.abs_f) {
          const fieldLbl = resolveLocalizedText(eff.label, locale, undefined, eff.field_id);
          chiefBands.push({
            id: `chief_field_${ev.id}`,
            kind: 'field',
            startF: ev.abs_f,
            endF,
            label: fieldLbl,
            tooltip: [
              translate(locale, 'timeline.laneFieldTip', { label: fieldLbl }),
              translate(locale, 'timeline.lanePeriod', {
                start: fmtTipTime(ev.abs_f),
                end: fmtTipTime(endF),
              }),
              translate(locale, 'timeline.laneDuration', { frames: endF - ev.abs_f }),
            ].join('\n'),
            sourceUnitId: 'chief',
            buffId: eff.field_id,
            buffGroupKey: buildTimelineBuffGroupKey('field', false, 'chief', eff.field_id),
          });
        }
      }
    }

    lanes.push({
      id: 'lane_chief',
      unitId: 'chief',
      kind: 'chief',
      label: translate(locale, 'actor.chief'),
      sublabel: translate(locale, 'timeline.laneChiefSub'),
      accentColor: '#eab308',
      bands: consolidateTimelineBuffBands(chiefBands, sim.timeLimitF, sim.fps, locale),
      pins: chiefPins,
    });
  }

  // 3. 味方レーン（入力ロック帯・効果保証帯・力場帯・バフ帯・コマンド／着弾ピン）
  for (const entry of sim.roster.entries) {
    const convict = sim.dataset.convicts[entry.convict_id];
    const convictName = resolveLocalizedText(convict?.name, locale, undefined, entry.convict_id);
    const bands: TimelineBand[] = [];
    const pins: TimelinePin[] = [];

    let openCancelGuard: TimelineBand | null = null;
    let lastCancelMode: string = 'after_lock';

    for (const ev of sim.events) {
      if (ev.kind === 'command_input' && ev.command.actor === entry.convict_id) {
        const cmd = ev.command;
        const actionLabel = resolveActionLabel(sim.dataset, cmd.actor, cmd.action_id, locale);

        if (
          openCancelGuard &&
          lastCancelMode === 'movement_switch_cancel' &&
          cmd.purpose === 'cancel' &&
          (ev.actionCategory === 'switch' || cmd.action_id === 'move') &&
          ev.abs_f < openCancelGuard.endF
        ) {
          openCancelGuard.endF = ev.abs_f;
          openCancelGuard.tooltip += `\n${translate(locale, 'timeline.laneNormalCancel', {
            time: fmtTipTime(ev.abs_f),
          })}`;
          openCancelGuard = null;
        }

        if (ev.inputLockF > 0) {
          bands.push({
            id: `lock_${ev.id}`,
            kind: 'input_lock',
            startF: ev.abs_f,
            endF: ev.abs_f + ev.inputLockF,
            label: translate(locale, 'timeline.laneLockLabel', { frames: ev.inputLockF }),
            tooltip: [
              translate(locale, 'timeline.laneLockTip', {
                action: actionLabel,
                frames: ev.inputLockF,
              }),
              translate(locale, 'timeline.lanePeriod', {
                start: fmtTipTime(ev.abs_f),
                end: fmtTipTime(ev.abs_f + ev.inputLockF),
              }),
            ].join('\n'),
            sourceUnitId: entry.convict_id,
          });
        }
        if (ev.cancelGuardF > 0) {
          const guardBand: TimelineBand = {
            id: `guard_${ev.id}`,
            kind: 'cancel_guard',
            startF: ev.abs_f,
            endF: ev.abs_f + ev.cancelGuardF,
            label: translate(locale, 'timeline.laneGuardLabel', { frames: ev.cancelGuardF }),
            tooltip: [
              translate(locale, 'timeline.laneGuardTip', {
                action: actionLabel,
                frames: ev.cancelGuardF,
              }),
              translate(locale, 'timeline.lanePeriod', {
                start: fmtTipTime(ev.abs_f),
                end: fmtTipTime(ev.abs_f + ev.cancelGuardF),
              }),
            ].join('\n'),
            sourceUnitId: entry.convict_id,
          };
          bands.push(guardBand);
          openCancelGuard = guardBand;
          lastCancelMode = ev.cancelMode;
        }

        const causal = resolvedCausal.byCommandId.get(cmd.id);
        const instSuffix = causal?.instanceLabel ? ` ${causal.instanceLabel}` : '';
        const summonSpec = cmd.summon_id
          ? resolveConvictSummonSpec(sim.dataset.convicts[entry.convict_id], cmd.summon_id)
          : null;
        const summonLabel = cmd.summon_id
          ? resolveLocalizedText(summonSpec?.label, locale, undefined, cmd.summon_id)
          : '';
        const displayActor = cmd.summon_id
          ? formatCommandActorLabel(sim.dataset, entry.convict_id, cmd.summon_id, locale)
          : convictName;
        const pinActionLabel = summonLabel
          ? translate(locale, 'timeline.summonMovePinLabel', {
              summon: summonLabel,
              action: actionLabel,
            })
          : actionLabel;
        const compactAction = makeCompactActionName(pinActionLabel);
        const cmdTipLines: string[] = [
          translate(locale, 'format.actorAction', {
            actor: displayActor,
            action: `${actionLabel}${instSuffix}`,
          }),
          translate(locale, 'timeline.laneCastTime', { time: fmtTipTime(ev.abs_f) }),
        ];
        if (causal && causal.hasDelayedHit) {
          const delayedHits = causal.hits.filter((h) => h.delayF > 0);
          for (const h of delayedHits) {
            const multStr =
              h.representativeMultiplier !== undefined
                ? ` / ×${h.representativeMultiplier.toFixed(2)}`
                : '';
            const seqStr = delayedHits.length > 1 ? `seq${h.seq} ` : '';
            cmdTipLines.push(
              translate(locale, 'timeline.laneHitLine', {
                seq: seqStr,
                delayF: h.delayF,
                time: fmtTipTime(h.hitAbsF),
                mult: multStr,
              })
            );
          }
        }
        const cancelledCast = (sim.cancelledCasts ?? []).find((c) => c.commandId === cmd.id);
        if (cancelledCast) {
          cmdTipLines.push(
            translate(locale, 'timeline.pinCastCancelledTipLine', {
              castF: cancelledCast.castAbsF,
              delayF: cancelledCast.castDelayFrames,
              movedF: cancelledCast.cancelledAtF,
            })
          );
        }
        const resolvedMemo = resolveLocalizedText(cmd.memo, locale);
        if (resolvedMemo) {
          cmdTipLines.push(translate(locale, 'timeline.laneMemo', { memo: resolvedMemo }));
        }

        pins.push({
          id: ev.id,
          abs_f: ev.abs_f,
          sub_f: ev.sub_f,
          kind:
            cmd.purpose === 'cancel'
              ? 'cancel'
              : cmd.action_id === 'move'
                ? 'move'
                : 'command',
          label: `${pinActionLabel}${instSuffix}`,
          shortLabel: `${compactAction}${instSuffix}`,
          tooltip: cmdTipLines.join('\n'),
          commandId: cmd.id,
          sourceUnitId: entry.convict_id,
          actionId: cmd.action_id,
          instanceLabel: causal?.instanceLabel || undefined,
          castAbsF: ev.abs_f,
          delayF: 0,
          ...(cancelledCast ? { isCastCancelled: true } : {}),
        });
      } else if (ev.kind === 'effect_hit' && ev.actor === entry.convict_id) {
        const eff = ev.effect;
        const actionLabel = resolveActionLabel(sim.dataset, ev.actor, ev.actionId, locale);
        const causal = resolvedCausal.byCommandId.get(ev.commandId);
        const instLabel = causal?.instanceLabel ?? '';
        const instSuffix = instLabel ? ` ${instLabel}` : '';
        const isMultiHit = causal ? causal.hits.length > 1 : false;
        const delayF = causal ? ev.abs_f - causal.castAbsF : 0;

        if (eff.type === 'dmg') {
          const eventHits = hitsByEventId.get(ev.id) ?? [];
          const primary = pickPrimaryHit(sim, eventHits);
          const effMult = primary?.effectiveMultiplier;
          const estDmg = primary?.estimatedDamage ?? null;
          const useEstDisplay = damageDisplayMode === 'estimated_damage' && estDmg !== null;
          const multText =
            effMult !== undefined
              ? `×${effMult.toFixed(2)}`
              : translate(locale, 'timeline.laneBaseMult', { mult: eff.mult });
          const displayFull = useEstDisplay ? formatEstimatedDamage(estDmg, false) : multText;
          const shortBase = useEstDisplay
            ? formatEstimatedDamage(estDmg, true)
            : effMult !== undefined
              ? `×${effMult.toFixed(1)}`
              : `s${ev.seq}`;
          const fullTag = [instLabel, isMultiHit ? `seq${ev.seq}` : ''].filter(Boolean).join(' ');
          const shortTag = [instLabel, isMultiHit ? `s${ev.seq}` : ''].filter(Boolean).join(' ');
          const targetNames = ev.targetEnemyIds
            .map((id) => {
              const eObj = sim.stage.enemies.find((e) => e.instance_id === id);
              return resolveLocalizedText(eObj?.name, locale, undefined, id);
            })
            .join(', ');
          const dmgTipLines: string[] = [
            translate(locale, 'timeline.laneDmgHitTip', {
              actor: convictName,
              action: `${actionLabel}${instSuffix}`,
              seq: ev.seq,
            }),
            translate(locale, 'timeline.laneHitTime', { time: fmtTipTime(ev.abs_f) }),
            translate(locale, 'timeline.laneEffMult', {
              mult:
                estDmg !== null
                  ? `${multText} / ${formatEstimatedDamage(estDmg)}`
                  : multText,
              targets: targetNames ? ` → ${targetNames}` : '',
            }),
          ];
          if (ev.isPeriodicDot && ev.dotSourceMark) {
            dmgTipLines.push(
              translate(locale, 'formula.dotTipLine', {
                mark: resolveMarkLabel(ev.dotSourceMark, locale, sim.dataset.rules.mark_labels),
                tick: ev.dotTickIndex ?? ev.seq,
                mode: translate(
                  locale,
                  ev.dotEvaluationMode === 'snapshot_on_apply'
                    ? 'formula.dotModeSnapshot'
                    : 'formula.dotModeDynamic'
                ),
              })
            );
          }
          if (causal && delayF > 0) {
            dmgTipLines.push(
              translate(locale, 'timeline.laneOrigin', {
                time: fmtTipTime(causal.castAbsF),
                delayF,
              })
            );
          }
          const eventVerif = aggregateHitRecordsVerification(eventHits);
          if (eventVerif.totalPendingCount > 0) {
            dmgTipLines.push(...formatVerificationTooltipLines(eventVerif, locale));
          }
          dmgTipLines.push(translate(locale, 'timeline.laneClickFormula'));

          const isDotHit = Boolean(ev.isPeriodicDot);
          pins.push({
            id: ev.id,
            abs_f: ev.abs_f,
            sub_f: ev.sub_f,
            kind: 'hit_dmg',
            label: isDotHit
              ? translate(locale, 'timeline.dotHitLabel', {
                  tick: ev.dotTickIndex ?? ev.seq,
                  val: displayFull,
                })
              : fullTag
                ? `DMG ${displayFull} ${fullTag}`
                : `DMG ${displayFull}`,
            shortLabel: isDotHit
              ? translate(locale, 'timeline.pinBadgeDot')
              : shortTag
                ? `${shortBase} ${shortTag}`
                : shortBase,
            tooltip: dmgTipLines.join('\n'),
            commandId: ev.commandId,
            ...(primary?.hitId ? { hitKey: primary.hitId } : {}),
            sourceUnitId: entry.convict_id,
            targetEnemyId: primary?.targetEnemyId ?? ev.targetEnemyIds[0],
            actionId: ev.actionId,
            seq: ev.seq,
            instanceLabel: instLabel || undefined,
            castAbsF: causal?.castAbsF,
            delayF,
            effectiveMultiplier: effMult,
            estimatedDamage: estDmg,
            ...(isDotHit
              ? {
                  isPeriodicDot: true,
                  dotSourceMark: ev.dotSourceMark,
                  dotTickIndex: ev.dotTickIndex,
                }
              : {}),
            ...(eventVerif.totalPendingCount > 0
              ? {
                  pendingVerificationCount: eventVerif.totalPendingCount,
                  pendingVerificationAssumedCount: eventVerif.assumedCount,
                  pendingVerificationEstimatedCount: eventVerif.estimatedCount,
                  pendingVerificationLabels: eventVerif.items.map((it) =>
                    resolveLocalizedText(it.sourceLabel, locale, undefined, it.sourceId)
                  ),
                }
              : {}),
          });
        } else if (eff.type === 'core') {
          const coreTipLines: string[] = [
            translate(locale, 'timeline.laneCoreHitTip', {
              actor: convictName,
              action: `${actionLabel}${instSuffix}`,
              value: eff.value,
            }),
            translate(locale, 'timeline.laneHitTime', { time: fmtTipTime(ev.abs_f) }),
          ];
          if (causal && delayF > 0) {
            coreTipLines.push(
              translate(locale, 'timeline.laneOrigin', {
                time: fmtTipTime(causal.castAbsF),
                delayF,
              })
            );
          }
          pins.push({
            id: ev.id,
            abs_f: ev.abs_f,
            sub_f: ev.sub_f,
            kind: 'hit_core',
            label: translate(locale, 'timeline.laneCoreLabel', {
              value: eff.value,
              inst: instSuffix,
            }),
            shortLabel: `-${eff.value}`,
            tooltip: coreTipLines.join('\n'),
            commandId: ev.commandId,
            sourceUnitId: entry.convict_id,
            actionId: ev.actionId,
            seq: ev.seq,
            instanceLabel: instLabel || undefined,
            castAbsF: causal?.castAbsF,
            delayF,
          });
        } else if (eff.type === 'field') {
          const endF = eff.duration_f < 9999 ? Math.min(maxFrame, ev.abs_f + eff.duration_f) : maxFrame;
          const fieldLbl = resolveLocalizedText(eff.label, locale, undefined, eff.field_id);
          bands.push({
            id: `field_${ev.id}`,
            kind: 'field',
            startF: ev.abs_f,
            endF,
            label: fieldLbl,
            tooltip: [
              translate(locale, 'timeline.laneFieldTip', { label: fieldLbl }),
              translate(locale, 'timeline.lanePeriod', {
                start: fmtTipTime(ev.abs_f),
                end: fmtTipTime(endF),
              }),
              translate(locale, 'timeline.laneDuration', { frames: endF - ev.abs_f }),
            ].join('\n'),
            sourceUnitId: entry.convict_id,
            buffId: eff.field_id,
            buffGroupKey: buildTimelineBuffGroupKey('field', false, entry.convict_id, eff.field_id),
          });
        } else if (eff.type === 'buff') {
          const effScope = eff.modifier.scope;
          const isEnemyDebuff =
            effScope === 'enemy' || effScope === 'all_enemies' || effScope === 'target';
          if (!isEnemyDebuff) {
            const dur = eff.modifier.duration_f;
            const endF = dur !== undefined && dur < 9999 ? Math.min(maxFrame, ev.abs_f + dur) : maxFrame;
            const modLbl = resolveLocalizedText(eff.modifier.label, locale, undefined, eff.modifier.id);
            bands.push({
              id: `buff_${ev.id}`,
              kind: 'buff',
              startF: ev.abs_f,
              endF,
              label: modLbl,
              tooltip: [
                translate(locale, 'timeline.laneBuffTip', { label: modLbl }),
                translate(locale, 'timeline.lanePeriod', {
                  start: fmtTipTime(ev.abs_f),
                  end: fmtTipTime(endF),
                }),
                translate(locale, 'timeline.laneDuration', { frames: endF - ev.abs_f }),
              ].join('\n'),
              sourceUnitId: entry.convict_id,
              targetUnitId: entry.convict_id,
              buffId: eff.modifier.id,
              buffGroupKey: buildTimelineBuffGroupKey(
                'buff',
                false,
                entry.convict_id,
                eff.modifier.id
              ),
              stackAdd: eff.modifier.stack?.add_stacks,
              stackMax: eff.modifier.stack?.max,
              resetStacksOnApply: eff.modifier.stack?.reset_stacks_on_apply,
            });
          }
        }
      } else if (ev.kind === 'buff_apply') {
        const isEnemyDebuff =
          ev.targetScope === 'enemy' ||
          ev.targetScope === 'all_enemies' ||
          ev.targetScope === 'target';
        if (!isEnemyDebuff && ev.targetUnitIds.includes(entry.convict_id)) {
          let endF = ev.expiresAtF !== null ? Math.min(maxFrame, ev.expiresAtF) : maxFrame;
          if (ev.expiresAtF === null) {
            // 移動トークン離脱等で強制終了（force buff_expire）される場合は終了フレームをクリップする
            for (const later of sim.events) {
              if (later.abs_f < ev.abs_f) continue;
              if (
                later.kind === 'buff_expire' &&
                !later.isEnemyDebuff &&
                later.targetUnitId === entry.convict_id &&
                later.sourceUnitId === ev.sourceUnitId &&
                later.modifierId === ev.modifier.id &&
                later.abs_f >= ev.abs_f
              ) {
                endF = Math.min(endF, later.abs_f);
                break;
              }
            }
          }
          if (endF > ev.abs_f) {
            const modLbl = resolveLocalizedText(ev.modifier.label, locale, undefined, ev.modifier.id);
            const sourceName = resolveActorName(sim.dataset, ev.sourceUnitId, locale);
            const tipLines = [
              translate(locale, 'timeline.laneBuffTip', { label: modLbl }),
              ...(ev.sourceUnitId !== entry.convict_id
                ? [
                    translate(locale, 'timeline.laneBuffSourceTarget', {
                      source: sourceName,
                      target: convictName,
                    }),
                  ]
                : []),
              translate(locale, 'timeline.lanePeriod', {
                start: fmtTipTime(ev.abs_f),
                end: fmtTipTime(endF),
              }),
              translate(locale, 'timeline.laneDuration', { frames: endF - ev.abs_f }),
            ];
            bands.push({
              id: `cb_buff_${ev.id}_${entry.convict_id}`,
              kind: 'buff',
              startF: ev.abs_f,
              endF,
              label: modLbl,
              tooltip: tipLines.join('\n'),
              sourceUnitId: ev.sourceUnitId,
              targetUnitId: entry.convict_id,
              crimebrandId: ev.crimebrandId,
              buffId: ev.modifier.id,
              buffGroupKey: buildTimelineBuffGroupKey(
                'buff',
                false,
                ev.sourceUnitId,
                ev.modifier.id
              ),
              stackAdd: ev.modifier.stack?.add_stacks,
              stackMax: ev.modifier.stack?.max,
              resetStacksOnApply: ev.modifier.stack?.reset_stacks_on_apply,
            });
          }
        }
      }
    }

    // リソース不足・移動回数枯渇・移動制限外・召喚物移動不可/未召喚で不発となった味方コマンドを控えめな不発ピンとして配置（戦闘ログ非残存・ホバーで詳細表示・ドラッグ修正可）
    for (const rej of sim.rejectedCommands ?? []) {
      if (rej.actor !== entry.convict_id) continue;
      const lbl = resolveActionLabel(sim.dataset, entry.convict_id, rej.actionId, locale);
      const displayActor = formatCommandActorLabel(
        sim.dataset,
        entry.convict_id,
        rej.summonId,
        locale
      );
      const summonSpec = rej.summonId
        ? resolveConvictSummonSpec(sim.dataset.convicts[entry.convict_id], rej.summonId)
        : null;
      const summonName = rej.summonId
        ? resolveLocalizedText(summonSpec?.label, locale, undefined, rej.summonId)
        : '';
      const pinLbl = summonName
        ? translate(locale, 'timeline.summonMovePinLabel', {
            summon: summonName,
            action: lbl,
          })
        : lbl;
      const remClock = formatRemainingTime(rej.abs_f, sim.timeLimitF, sim.fps);
      let tipLines: string[];
      if (rej.kind === 'summon_move_invalid') {
        tipLines = [
          `${displayActor}「${lbl}」`,
          translate(
            locale,
            rej.reason === 'summon_not_movable'
              ? 'timeline.pinRejectedSummonNotMovable'
              : 'timeline.pinRejectedSummonNotActive',
            {
              clock: remClock,
              frame: rej.abs_f,
              summon: summonName,
            }
          ),
        ];
      } else if (rej.kind === 'move_count') {
        tipLines = [
          `${displayActor}「${lbl}」`,
          translate(locale, 'timeline.pinRejectedMoveCount', {
            clock: remClock,
            frame: rej.abs_f,
            available: formatShortfallNum(rej.available),
          }),
        ];
      } else if (rej.kind === 'move_restriction') {
        tipLines = [
          `${displayActor}「${lbl}」`,
          translate(locale, 'timeline.pinRejectedMoveRestrict', {
            clock: remClock,
            frame: rej.abs_f,
            fromX: rej.fromPos?.x ?? 0,
            fromY: rej.fromPos?.y ?? 0,
            toX: rej.toPos?.x ?? 0,
            toY: rej.toPos?.y ?? 0,
            area: rej.moveRestriction ? formatAreaSpecLabel(rej.moveRestriction.area) : '',
          }),
        ];
      } else {
        const resName = resolveShortfallResourceName(rej.resource, entry.convict_id);
        tipLines = [
          `${displayActor}「${lbl}」`,
          translate(locale, 'timeline.pinRejectedTip', {
            clock: remClock,
            frame: rej.abs_f,
            available: formatShortfallNum(rej.available),
            required: formatShortfallNum(rej.required),
            deficit: formatShortfallNum(rej.deficit),
          }),
          translate(locale, 'timeline.pinRejectedResource', { resource: resName }),
        ];
      }
      pins.push({
        id: `rejected_${rej.commandId}`,
        abs_f: rej.abs_f,
        sub_f: rej.sub_f,
        kind: 'command',
        label: pinLbl,
        shortLabel: makeCompactActionName(pinLbl),
        tooltip: tipLines.join('\n'),
        commandId: rej.commandId,
        sourceUnitId: entry.convict_id,
        actionId: rej.actionId,
        castAbsF: rej.abs_f,
        delayF: 0,
        isRejected: true,
      });
    }

    lanes.push({
      id: `lane_ally_${entry.convict_id}`,
      unitId: entry.convict_id,
      kind: 'ally',
      label: convictName,
      sublabel: translate(locale, 'timeline.laneAllySub', {
        shackle: entry.shackle,
        ecb: entry.ecb_level,
      }),
      accentColor: getTendencyColor(convict?.tendency),
      bands,
      pins,
    });
  }

  // 4. 状態／位置連動型の常駐刻印バフ（道の果て・暗潮の灯台 等）を副作用ゼロの純粋区間導出で各対象味方トラックへ統合描画
  const conditionalSpans = deriveConditionalCrimebrandBuffSpans(sim, maxFrame, locale);
  if (conditionalSpans.length > 0) {
    const allyLaneByUnitId = new Map<string, TimelineLane>();
    for (const lane of lanes) {
      if (lane.kind === 'ally') {
        allyLaneByUnitId.set(lane.unitId, lane);
      }
    }
    for (const span of conditionalSpans) {
      const targetLane = allyLaneByUnitId.get(span.targetUnitId);
      if (!targetLane) continue;
      targetLane.bands.push({
        id: span.id,
        kind: 'buff',
        startF: span.startF,
        endF: span.endF,
        label: span.label,
        tooltip: span.tooltip,
        sourceUnitId: span.bearerUnitId,
        targetUnitId: span.targetUnitId,
        crimebrandId: span.crimebrandId,
        buffId: span.modifierId,
        buffGroupKey: buildTimelineBuffGroupKey('buff', false, span.bearerUnitId, span.modifierId),
        isConditionalCrimebrand: true,
        conditionKind: span.conditionKind,
      });
    }
  }

  // 全味方レーンの同一バフ／力場帯を連続連結統合する（高頻度リフレッシュによる階段状増殖を防止）
  for (const lane of lanes) {
    if (lane.kind === 'ally') {
      lane.bands = consolidateTimelineBuffBands(lane.bands, sim.timeLimitF, sim.fps, locale);
    }
  }

  return lanes;
}

// 拡大後フォント（既定 100% で 12px〜13px 相当）と UI 表示倍率に応じた推定ピンラベル幅（px）を算出する。
export function estimatePinTextWidthPx(text: string, uiScale: number = 1.0): number {
  const safeScale = Number.isFinite(uiScale) && uiScale > 0 ? uiScale : DEFAULT_UI_SCALE;
  let units = 0;
  for (const ch of text) {
    units += ch.charCodeAt(0) > 0x7f ? 12.8 : 7.8;
  }
  // アイコン記号＋左右パディング＋枠線分の安全余裕（32px）を加算して実倍率でスケーリング
  return Math.ceil(Math.max(48, units + 32) * safeScale);
}

// 拡大フォントおよび UI 表示倍率に連動して、mm:ss.mm 目盛り同士が接触しないルーラー間隔を選択する。
export function chooseTickSteps(
  pxPerFrame: number,
  uiScale: number = 1.0
): { majorStepF: number; minorStepF: number } {
  const safeScale = Number.isFinite(uiScale) && uiScale > 0 ? uiScale : DEFAULT_UI_SCALE;
  // "残 02:23.87" の実測幅＋余白を保証する最小主目盛り間隔（100%で 108px、130%で 140.4px）
  const minMajorPx = 108 * safeScale;
  const candidates: ReadonlyArray<{ majorStepF: number; minorStepF: number }> = [
    { majorStepF: 5, minorStepF: 1 },
    { majorStepF: 15, minorStepF: 5 },
    { majorStepF: 30, minorStepF: 15 },
    { majorStepF: 75, minorStepF: 15 },
    { majorStepF: 150, minorStepF: 75 },
    { majorStepF: 300, minorStepF: 75 },
    { majorStepF: 450, minorStepF: 150 },
  ];
  for (const step of candidates) {
    if (step.majorStepF * pxPerFrame >= minMajorPx) {
      return step;
    }
  }
  return { majorStepF: 450, minorStepF: 150 };
}

export interface ClusterDamageSummaryOptions {
  timeLimitF: number;
  fps: number;
  locale?: Locale;
  damageDisplayMode?: DamageDisplayMode;
}

// ズーム倍率（pxPerFrame）に応じて近接するダメージ発生（DMG）サマリピンを 1 ピンへ合算集約する純粋関数。
// 件数上限や後半打ち切りは一切設けず、戦闘開始から最終ダメージ発生フレームまで全時間帯を 100% カバーする。
// また直前ピン距離（mergeGapPx）と先頭からの最大スパン（maxClusterSpanPx）の 2 軸制約により、
// 連続高頻度ヒット時にタイムライン全体が 1 ピンへ雪だるま吸収されるチェーン膨張も構造的に防止する。
export function clusterDamageSummaryPins(
  pins: readonly TimelinePin[],
  pxPerFrame: number,
  uiScale: number = 1.0,
  options?: ClusterDamageSummaryOptions
): TimelinePin[] {
  if (pins.length <= 1) {
    return [...pins];
  }

  const safeScale = Number.isFinite(uiScale) && uiScale > 0 ? uiScale : DEFAULT_UI_SCALE;
  const safePx = Math.max(0.05, Number.isFinite(pxPerFrame) ? pxPerFrame : 4.5);
  const locale: Locale = options?.locale ?? DEFAULT_LOCALE;
  const timeLimitF = options?.timeLimitF ?? 2250;
  const fps = options?.fps && options.fps > 0 ? options.fps : DEFAULT_FPS;
  const remPrefix = translate(locale, 'header.clockRemPrefix');
  const fmtTipTime = (absF: number): string =>
    `${remPrefix} ${formatRemainingTime(absF, timeLimitF, fps)} / ${absF}F`;

  const mergeGapPx = 18 * safeScale;
  const maxClusterSpanPx = 38 * safeScale;
  const sorted = [...pins].sort((a, b) => compareTimePoint(a, b));

  const groups: TimelinePin[][] = [];
  for (const pin of sorted) {
    const current = groups[groups.length - 1];
    if (!current) {
      groups.push([pin]);
      continue;
    }
    const first = current[0]!;
    const last = current[current.length - 1]!;
    const sameFrame = pin.abs_f === last.abs_f;
    const gapPx = (pin.abs_f - last.abs_f) * safePx;
    const spanPx = (pin.abs_f - first.abs_f) * safePx;

    if (sameFrame || (gapPx <= mergeGapPx && spanPx <= maxClusterSpanPx)) {
      current.push(pin);
    } else {
      groups.push([pin]);
    }
  }

  const clustered: TimelinePin[] = [];
  for (const group of groups) {
    if (group.length === 1) {
      clustered.push(group[0]!);
      continue;
    }

    const firstPin = group[0]!;
    const lastPin = group[group.length - 1]!;
    const displayMode: DamageDisplayMode =
      options?.damageDisplayMode ?? firstPin.damageDisplayMode ?? 'multiplier';

    // クリック先・代表ユニットはクラスタ内で最も寄与の大きいピン（推定ダメまたは倍率最大、同点なら先頭）を採用
    let primaryPin = firstPin;
    let primaryScore =
      displayMode === 'estimated_damage' && firstPin.estimatedDamage != null
        ? firstPin.estimatedDamage
        : (firstPin.effectiveMultiplier ?? 0);
    for (const p of group) {
      const score =
        displayMode === 'estimated_damage' && p.estimatedDamage != null
          ? p.estimatedDamage
          : (p.effectiveMultiplier ?? 0);
      if (score > primaryScore) {
        primaryScore = score;
        primaryPin = p;
      }
    }

    let totalMult = 0;
    let hasEstDmg = false;
    let totalEstDmg = 0;
    let totalHits = 0;
    const commandIdSet = new Set<string>();
    const clusterFrames: Array<{ abs_f: number; sub_f: number }> = [];
    const seenFrameKey = new Set<string>();
    const unitContribMap = new Map<
      string,
      { unitId: string; unitName: string; hitCount: number; multiplierSum: number }
    >();
    const verifLabelSet = new Set<string>();
    let maxAssumedCount = 0;
    let maxEstimatedCount = 0;
    let allPeriodicDot = true;

    for (const p of group) {
      totalMult += p.effectiveMultiplier ?? 0;
      if (p.estimatedDamage !== null && p.estimatedDamage !== undefined) {
        hasEstDmg = true;
        totalEstDmg += p.estimatedDamage;
      }
      totalHits += p.hitCount ?? 1;
      if (!p.isPeriodicDot) {
        allPeriodicDot = false;
      }

      if (p.commandIds && p.commandIds.length > 0) {
        for (const cid of p.commandIds) commandIdSet.add(cid);
      } else if (p.commandId) {
        commandIdSet.add(p.commandId);
      }

      const framesOfPin =
        p.clusterFrames && p.clusterFrames.length > 0
          ? p.clusterFrames
          : [{ abs_f: p.abs_f, sub_f: p.sub_f }];
      for (const f of framesOfPin) {
        const fk = `${f.abs_f}:${f.sub_f}`;
        if (!seenFrameKey.has(fk)) {
          seenFrameKey.add(fk);
          clusterFrames.push({ abs_f: f.abs_f, sub_f: f.sub_f });
        }
      }

      if (p.sourceUnitCounts && p.sourceUnitCounts.length > 0) {
        for (const uc of p.sourceUnitCounts) {
          const cur = unitContribMap.get(uc.unitId);
          if (cur) {
            cur.hitCount += uc.hitCount;
            cur.multiplierSum += uc.multiplierSum;
          } else {
            unitContribMap.set(uc.unitId, { ...uc });
          }
        }
      } else if (p.sourceUnitId) {
        const cur = unitContribMap.get(p.sourceUnitId);
        if (cur) {
          cur.hitCount += p.hitCount ?? 1;
          cur.multiplierSum += p.effectiveMultiplier ?? 0;
        } else {
          unitContribMap.set(p.sourceUnitId, {
            unitId: p.sourceUnitId,
            unitName: p.sourceUnitId,
            hitCount: p.hitCount ?? 1,
            multiplierSum: p.effectiveMultiplier ?? 0,
          });
        }
      }

      if (p.pendingVerificationLabels) {
        for (const lbl of p.pendingVerificationLabels) {
          verifLabelSet.add(lbl);
        }
      }
      if ((p.pendingVerificationAssumedCount ?? 0) > maxAssumedCount) {
        maxAssumedCount = p.pendingVerificationAssumedCount ?? 0;
      }
      if ((p.pendingVerificationEstimatedCount ?? 0) > maxEstimatedCount) {
        maxEstimatedCount = p.pendingVerificationEstimatedCount ?? 0;
      }
    }

    const sortedUnits = Array.from(unitContribMap.values()).sort(
      (a, b) =>
        b.multiplierSum - a.multiplierSum ||
        b.hitCount - a.hitCount ||
        a.unitId.localeCompare(b.unitId)
    );
    const leadUnit = sortedUnits[0];
    const startF = firstPin.clusterStartF ?? firstPin.abs_f;
    const endF = lastPin.clusterEndF ?? lastPin.abs_f;
    const frameCount = clusterFrames.length;

    const useEstDisplay = displayMode === 'estimated_damage' && hasEstDmg;
    const primaryFullVal = useEstDisplay
      ? formatEstimatedDamage(totalEstDmg, false)
      : `×${totalMult.toFixed(2)}`;
    const primaryShortVal = useEstDisplay
      ? formatEstimatedDamage(totalEstDmg, true)
      : `×${totalMult.toFixed(1)}`;
    const totalSummaryStr = hasEstDmg
      ? `×${totalMult.toFixed(2)} / ${formatEstimatedDamage(totalEstDmg, false)}`
      : `×${totalMult.toFixed(2)}`;

    const MAX_CLUSTER_FRAME_LINES = 8;
    const framePreviewLines: string[] = [];
    for (let i = 0; i < Math.min(group.length, MAX_CLUSTER_FRAME_LINES); i += 1) {
      const p = group[i]!;
      const fVal =
        displayMode === 'estimated_damage' && p.estimatedDamage != null
          ? formatEstimatedDamage(p.estimatedDamage, false)
          : `×${(p.effectiveMultiplier ?? 0).toFixed(2)}`;
      const pHits = p.hitCount ?? 1;
      const pLead = p.sourceUnitCounts?.[0]?.unitName;
      framePreviewLines.push(
        `• ${fmtTipTime(p.abs_f)}  ${fVal} (${pHits} Hit${pLead ? ` · ${pLead}` : ''})`
      );
    }
    if (group.length > MAX_CLUSTER_FRAME_LINES) {
      framePreviewLines.push(
        translate(locale, 'timeline.laneDmgMoreFrames', {
          count: group.length - MAX_CLUSTER_FRAME_LINES,
        })
      );
    }

    const unitSummaryLine =
      sortedUnits.length > 0
        ? translate(locale, 'timeline.laneDmgClusterUnits', {
            units: sortedUnits.map((u) => `${u.unitName} ${u.hitCount}H`).join(' / '),
          })
        : null;

    const verifLabels = Array.from(verifLabelSet);
    const pendingCount =
      verifLabels.length > 0
        ? verifLabels.length
        : Math.max(
            maxAssumedCount + maxEstimatedCount,
            ...group.map((p) => p.pendingVerificationCount ?? 0)
          );

    const tooltipLines: string[] = [
      translate(locale, 'timeline.laneDmgClusterTip', {
        start: fmtTipTime(startF),
        end: fmtTipTime(endF),
        frames: frameCount,
        hits: totalHits,
      }),
      translate(locale, 'timeline.laneDmgClusterTotal', {
        total: totalSummaryStr,
        hits: totalHits,
        unit: leadUnit?.unitName ?? primaryPin.sourceUnitId ?? '—',
      }),
      ...(unitSummaryLine ? [unitSummaryLine] : []),
      ...framePreviewLines,
      translate(locale, 'timeline.laneClickFormula'),
    ];

    clustered.push({
      id: `dmg_cluster_${startF}_${firstPin.sub_f}_${endF}_${lastPin.sub_f}`,
      abs_f: primaryPin.abs_f,
      sub_f: primaryPin.sub_f,
      kind: 'damage_summary',
      label: allPeriodicDot
        ? `${translate(locale, 'timeline.pinBadgeDot')} ${primaryFullVal} (${totalHits}H)`
        : `${primaryFullVal} (${totalHits}H)`,
      shortLabel: allPeriodicDot
        ? `${translate(locale, 'timeline.pinBadgeDot')}${totalHits}`
        : `${primaryShortVal}·${totalHits}H`,
      tooltip: tooltipLines.join('\n'),
      commandId: primaryPin.commandId,
      commandIds: Array.from(commandIdSet),
      sourceUnitId: leadUnit?.unitId ?? primaryPin.sourceUnitId,
      targetEnemyId: primaryPin.targetEnemyId,
      actionId: primaryPin.actionId,
      seq: primaryPin.seq,
      instanceLabel: primaryPin.instanceLabel,
      castAbsF: primaryPin.castAbsF,
      delayF: primaryPin.delayF,
      effectiveMultiplier: totalMult,
      estimatedDamage: hasEstDmg ? totalEstDmg : null,
      hitCount: totalHits,
      damageDisplayMode: displayMode,
      sourceUnitCounts: sortedUnits,
      clusterStartF: startF,
      clusterEndF: endF,
      clusterFrameCount: frameCount,
      clusterFrames,
      isClustered: true,
      ...(allPeriodicDot
        ? {
            isPeriodicDot: true,
            dotSourceMark: primaryPin.dotSourceMark,
            dotTickIndex: primaryPin.dotTickIndex,
          }
        : {}),
      ...(pendingCount > 0
        ? {
            pendingVerificationCount: pendingCount,
            pendingVerificationAssumedCount: maxAssumedCount,
            pendingVerificationEstimatedCount: maxEstimatedCount,
            pendingVerificationLabels: verifLabels,
          }
        : {}),
    });
  }

  return clustered;
}

// 同一トラック内の近接ピン同士でラベルが重ならないよう、ズーム倍率・UI表示倍率と水平衝突判定に応じて
// 上下 2 段（tier 0 / tier 1）へ自動オフセット配置し、極端な密集時はマーカー主体表示へ縮退する。
// いかなる高密度状況でもピンを途中打ち切り・破棄せず、入力全ピンを配置結果として返却する。
export function layoutTimelinePins(
  pins: readonly TimelinePin[],
  pxPerFrame: number,
  laneKind: TimelineLane['kind'],
  uiScale: number = 1.0
): PositionedTimelinePin[] {
  const safeScale = Number.isFinite(uiScale) && uiScale > 0 ? uiScale : DEFAULT_UI_SCALE;
  const sorted = [...pins].sort((a, b) => compareTimePoint(a, b));
  const tierEndX: [number, number] = [-Infinity, -Infinity];
  const positioned: PositionedTimelinePin[] = [];

  for (const pin of sorted) {
    const leftPx = pin.abs_f * pxPerFrame;
    const isHitPin =
      pin.kind === 'hit_dmg' ||
      pin.kind === 'hit_core' ||
      pin.kind === 'hit_energy' ||
      pin.kind === 'hit_buff';

    // 低ズーム時はラベルを省略または短縮してマーカー主体にする（UI倍率拡大時はフル表記閾値も比例調整）
    // 周期 DoT ティック（15F 刻み）は主要スキルピンを埋め尽くさないよう軽量コンパクト優先で配置する
    let wantLabel = false;
    let candidateText = pin.label;

    if (pin.isPeriodicDot) {
      wantLabel = pxPerFrame >= 6.5 * safeScale;
      candidateText = pxPerFrame >= 9.5 * safeScale ? pin.label : (pin.shortLabel ?? pin.label);
    } else if (laneKind === 'damage_summary') {
      // クラスタリング後の DMG サマリピンは、空き幅がある限り低ズームでも短縮倍率／Hit数を表示する
      wantLabel = Boolean(pin.isClustered) || pxPerFrame >= 1.2 * Math.sqrt(safeScale);
      candidateText = pxPerFrame >= 5.5 * safeScale ? pin.label : (pin.shortLabel ?? pin.label);
    } else if (pin.kind === 'hit_dmg' || pin.kind === 'hit_energy') {
      wantLabel = pxPerFrame >= 3.2 * Math.sqrt(safeScale);
      candidateText = pxPerFrame >= 8.0 * safeScale ? pin.label : (pin.shortLabel ?? pin.label);
    } else if (pin.kind === 'command' || pin.kind === 'cancel' || pin.kind === 'chief') {
      wantLabel = pxPerFrame >= 3.0 * Math.sqrt(safeScale);
      candidateText = pxPerFrame >= 9.2 * safeScale ? pin.label : (pin.shortLabel ?? pin.label);
    } else if (pin.kind === 'appear' || pin.kind === 'targetable' || pin.kind === 'enemy_defeat') {
      wantLabel = pxPerFrame >= (pin.kind === 'enemy_defeat' ? 3.0 : 4.0) * Math.sqrt(safeScale);
      candidateText = pin.label;
    }

    const verifExtraW =
      (pin.kind === 'damage_summary' || pin.kind === 'hit_dmg') &&
      !pin.isPeriodicDot &&
      (pin.pendingVerificationCount ?? 0) > 0
        ? Math.ceil(26 * safeScale)
        : 0;
    const estWidth =
      (wantLabel ? estimatePinTextWidthPx(candidateText, safeScale) : Math.ceil((pin.isPeriodicDot ? 16 : 24) * safeScale)) +
      verifExtraW;
    const gap = Math.ceil((pin.isPeriodicDot ? 4 : 6) * safeScale);
    const compactWidth = Math.ceil((pin.isPeriodicDot ? 14 : 22) * safeScale) + verifExtraW;

    // 味方・局長レーンではコマンド入力を上段(0)、着弾ピンを下段(1)優先にして視認性を分離する
    const preferredOrder: ReadonlyArray<0 | 1> =
      (laneKind === 'ally' || laneKind === 'chief') && isHitPin ? [1, 0] : [0, 1];

    let chosenTier: 0 | 1 | null = null;
    if (wantLabel) {
      for (const t of preferredOrder) {
        if (leftPx >= tierEndX[t] + gap) {
          chosenTier = t;
          break;
        }
      }
    }

    if (chosenTier !== null) {
      tierEndX[chosenTier] = leftPx + estWidth;
      positioned.push({
        pin,
        leftPx,
        tier: chosenTier,
        displayText: candidateText,
        showLabel: true,
      });
    } else {
      // ラベル付きで 2 段とも衝突する場合、または低ズーム時はコンパクトマーカーとして空いている段へ配置
      const fallbackTier: 0 | 1 =
        tierEndX[preferredOrder[0]] <= tierEndX[preferredOrder[1]]
          ? preferredOrder[0]
          : preferredOrder[1];
      tierEndX[fallbackTier] = Math.max(tierEndX[fallbackTier], leftPx + compactWidth);
      positioned.push({
        pin,
        leftPx,
        tier: fallbackTier,
        displayText: '',
        showLabel: false,
      });
    }
  }

  return positioned;
}

export function rectsOverlap(a: BoardRect, b: BoardRect, pad: number = 0): boolean {
  return (
    a.x < b.x + b.width + pad &&
    a.x + a.width + pad > b.x &&
    a.y < b.y + b.height + pad &&
    a.y + a.height + pad > b.y
  );
}

function rectIntersectionArea(a: BoardRect, b: BoardRect, pad: number = 0): number {
  const ox = Math.min(a.x + a.width + pad, b.x + b.width + pad) - Math.max(a.x - pad, b.x - pad);
  if (ox <= 0) return 0;
  const oy = Math.min(a.y + a.height + pad, b.y + b.height + pad) - Math.max(a.y - pad, b.y - pad);
  if (oy <= 0) return 0;
  return ox * oy;
}

function clampPopupToViewport(
  x: number,
  y: number,
  width: number,
  height: number,
  viewport: BoardViewport
): BoardRect {
  const margin = viewport.margin ?? 4;
  const maxX = Math.max(margin, viewport.width - width - margin);
  const maxY = Math.max(margin, viewport.height - height - margin);
  return {
    x: Math.max(margin, Math.min(maxX, x)),
    y: Math.max(margin, Math.min(maxY, y)),
    width,
    height,
  };
}

function computeLeaderStart(rect: BoardRect, anchorX: number, anchorY: number): { x: number; y: number } {
  const clampedX = Math.max(rect.x + 6, Math.min(rect.x + rect.width - 6, anchorX));
  if (anchorY <= rect.y) {
    return { x: clampedX, y: rect.y };
  }
  if (anchorY >= rect.y + rect.height) {
    return { x: clampedX, y: rect.y + rect.height };
  }
  const clampedY = Math.max(rect.y + 4, Math.min(rect.y + rect.height - 4, anchorY));
  if (anchorX < rect.x) {
    return { x: rect.x, y: clampedY };
  }
  return { x: rect.x + rect.width, y: clampedY };
}

// 盤面上のダメージポップアップ同士および他敵の重要バッジ領域との矩形衝突を回避し、
// 盤面ビューポート内に収まる最適位置へ自動オフセット配置する純粋レイアウト関数。
export function layoutBoardPopups(
  popups: readonly BoardPopupInput[],
  obstacles: readonly BoardRect[],
  viewport: BoardViewport
): PositionedBoardPopup[] {
  if (popups.length === 0) {
    return [];
  }

  // 上側・左側の発生元から決定論的に配置し、返却時に元の入力順へ復元する
  const indexed = popups.map((popup, index) => ({ popup, index }));
  indexed.sort((a, b) => {
    if (a.popup.sourceRect.y !== b.popup.sourceRect.y) {
      return a.popup.sourceRect.y - b.popup.sourceRect.y;
    }
    if (a.popup.sourceRect.x !== b.popup.sourceRect.x) {
      return a.popup.sourceRect.x - b.popup.sourceRect.x;
    }
    return a.popup.id.localeCompare(b.popup.id);
  });

  const placedRects: BoardRect[] = [];
  const resultsByIndex: Array<PositionedBoardPopup | undefined> = new Array(popups.length);
  const gap = 5;
  const popupPad = 3;
  const obstaclePad = 2;

  for (const { popup, index } of indexed) {
    const sr = popup.sourceRect;
    const w = popup.width;
    const h = popup.height;

    const preferredRect = clampPopupToViewport(
      sr.x + (sr.width - w) / 2,
      sr.y - h - gap,
      w,
      h,
      viewport
    );

    const rawCandidates: Array<{ x: number; y: number; rank: number }> = [
      // 1. 発生元の直上（中央・右寄せ・左寄せ）
      { x: sr.x + (sr.width - w) / 2, y: sr.y - h - gap, rank: 0 },
      { x: sr.x + sr.width - w + 4, y: sr.y - h - gap, rank: 1 },
      { x: sr.x - 4, y: sr.y - h - gap, rank: 2 },
      // 2. 発生元の直下（重複敵の背面バッジ回避時の自然な退避先）
      { x: sr.x + (sr.width - w) / 2, y: sr.y + sr.height + gap, rank: 3 },
      { x: sr.x + sr.width - w + 4, y: sr.y + sr.height + gap, rank: 4 },
      { x: sr.x - 4, y: sr.y + sr.height + gap, rank: 5 },
      // 3. 発生元の左側・右側
      { x: sr.x - w - gap, y: sr.y + (sr.height - h) / 2, rank: 6 },
      { x: sr.x - w - gap, y: sr.y, rank: 7 },
      { x: sr.x - w - gap, y: sr.y + sr.height - h, rank: 8 },
      { x: sr.x + sr.width + gap, y: sr.y + (sr.height - h) / 2, rank: 9 },
      { x: sr.x + sr.width + gap, y: sr.y, rank: 10 },
      { x: sr.x + sr.width + gap, y: sr.y + sr.height - h, rank: 11 },
      // 4. 上下 2 段目・斜め退避
      { x: sr.x + (sr.width - w) / 2, y: sr.y - (h + gap) * 2, rank: 12 },
      { x: sr.x + (sr.width - w) / 2, y: sr.y + sr.height + h + gap * 2, rank: 13 },
      { x: sr.x - w - gap, y: sr.y - h - gap, rank: 14 },
      { x: sr.x + sr.width + gap, y: sr.y - h - gap, rank: 15 },
      { x: sr.x - w - gap, y: sr.y + sr.height + gap, rank: 16 },
      { x: sr.x + sr.width + gap, y: sr.y + sr.height + gap, rank: 17 },
    ];

    // 密集時の最終安全網として、ビューポート内の格子候補も追加探索する
    const margin = viewport.margin ?? 4;
    const stepX = Math.max(24, Math.floor(w * 0.5));
    const stepY = Math.max(20, h + 4);
    let sweepRank = 20;
    for (let cy = margin; cy <= Math.max(margin, viewport.height - h - margin); cy += stepY) {
      for (let cx = margin; cx <= Math.max(margin, viewport.width - w - margin); cx += stepX) {
        rawCandidates.push({ x: cx, y: cy, rank: sweepRank });
        sweepRank += 1;
      }
    }

    let bestRect = preferredRect;
    let bestScore = Infinity;

    for (const cand of rawCandidates) {
      const rect = clampPopupToViewport(cand.x, cand.y, w, h, viewport);
      let popupOverlap = 0;
      for (const existing of placedRects) {
        popupOverlap += rectIntersectionArea(rect, existing, popupPad);
      }

      let obstacleOverlap = 0;
      for (const obs of obstacles) {
        obstacleOverlap += rectIntersectionArea(rect, obs, obstaclePad);
      }

      const cx = rect.x + rect.width / 2;
      const cy = rect.y + rect.height / 2;
      const dist = Math.hypot(cx - popup.anchorX, cy - popup.anchorY);

      // 衝突ゼロを絶対優先し、同条件なら発生元に近く優先順位の高い候補を採用
      const score = popupOverlap * 1_000_000 + obstacleOverlap * 10_000 + dist + cand.rank * 3;
      if (score < bestScore) {
        bestScore = score;
        bestRect = rect;
        if (popupOverlap === 0 && obstacleOverlap === 0 && cand.rank <= 2) {
          break;
        }
      }
    }

    placedRects.push(bestRect);

    const movedDist = Math.hypot(bestRect.x - preferredRect.x, bestRect.y - preferredRect.y);
    const displaced = movedDist > 8;
    const leaderStart = computeLeaderStart(bestRect, popup.anchorX, popup.anchorY);

    resultsByIndex[index] = {
      id: popup.id,
      x: bestRect.x,
      y: bestRect.y,
      width: bestRect.width,
      height: bestRect.height,
      text: popup.text,
      anchorX: popup.anchorX,
      anchorY: popup.anchorY,
      displaced,
      leaderFromX: leaderStart.x,
      leaderFromY: leaderStart.y,
    };
  }

  return resultsByIndex.filter((item): item is PositionedBoardPopup => item !== undefined);
}

// ドロップダウンで手動試算可能なダメージ持ちアクション一覧を抽出する
export function getAvailableDamageActions(
  dataset: GameDataset,
  roster: RosterFile,
  locale: Locale = DEFAULT_LOCALE
): DamageActionOption[] {
  const options: DamageActionOption[] = [];
  for (const entry of roster.entries) {
    const convict = dataset.convicts[entry.convict_id];
    if (!convict) continue;
    const convictName = resolveLocalizedText(convict.name, locale, undefined, convict.id);
    for (const action of convict.actions) {
      const hasDmg =
        action.events.some((step) => step.effects.some((eff) => eff.type === 'dmg')) ||
        (convict.periodic_dots?.some((d) => d.source_action_id === action.id) ?? false);
      if (hasDmg) {
        const actionName = resolveLocalizedText(action.name, locale, undefined, action.id);
        options.push({
          casterId: convict.id,
          casterName: convictName,
          actionId: action.id,
          actionName,
          label: `${convictName} — ${actionName}`,
        });
      }
    }
  }
  return options;
}

// 現在フレームで選択中の敵へ着弾中のダメージアクションがあれば自動フォーカスする
export function resolveAutoFormulaTarget(
  snapshot: BattleSnapshot,
  selectedEnemyId: string,
  availableOptions: readonly DamageActionOption[]
): FormulaTargetSelection | null {
  const toSelection = (
    hitEv: Extract<TimelineEvent, { kind: 'effect_hit' }>
  ): FormulaTargetSelection => {
    const dmgEff = hitEv.effect.type === 'dmg' ? hitEv.effect : undefined;
    return {
      casterId: hitEv.actor,
      actionId: hitEv.actionId,
      seq: hitEv.seq,
      commandId: hitEv.commandId,
      eventId: hitEv.id,
      isAutoHit: true,
      ...(dmgEff
        ? {
            baseMultiplierOverride: dmgEff.mult,
            damageTagsOverride: dmgEff.damage_tags,
            defenseKindOverride: dmgEff.defense_kind,
          }
        : {}),
      ...(hitEv.isPeriodicDot && hitEv.dotId && hitEv.dotSourceMark
        ? {
            periodicDot: {
              dotId: hitEv.dotId,
              sourceMark: hitEv.dotSourceMark,
              tickIndex: hitEv.dotTickIndex ?? hitEv.seq,
              stacksAtTick: hitEv.dotStacksAtTick ?? 1,
              appliedAtF: hitEv.dotAppliedAtF ?? hitEv.castAbsF,
              evaluationMode: hitEv.dotEvaluationMode ?? 'dynamic',
              multFormula: hitEv.dotMultFormula,
              verificationIds: hitEv.dotVerificationIds,
            },
          }
        : {}),
    };
  };

  // 同フレームに通常ヒットと周期 DoT が重なった場合は通常スキルヒットを優先フォーカスする
  const matchingHits = snapshot.activeEvents.filter(
    (ev): ev is Extract<TimelineEvent, { kind: 'effect_hit' }> =>
      ev.kind === 'effect_hit' &&
      ev.effect.type === 'dmg' &&
      (ev.targetEnemyIds.includes(selectedEnemyId) || ev.targetEnemyIds.length === 0)
  );
  const activeDmgHit = matchingHits.find((ev) => !ev.isPeriodicDot) ?? matchingHits[0];
  if (activeDmgHit) {
    return toSelection(activeDmgHit);
  }

  const anyHits = snapshot.activeEvents.filter(
    (ev): ev is Extract<TimelineEvent, { kind: 'effect_hit' }> =>
      ev.kind === 'effect_hit' && ev.effect.type === 'dmg'
  );
  const anyDmgHit = anyHits.find((ev) => !ev.isPeriodicDot) ?? anyHits[0];
  if (anyDmgHit) {
    return toSelection(anyDmgHit);
  }

  const first = availableOptions[0];
  if (!first) {
    return null;
  }
  return {
    casterId: first.casterId,
    actionId: first.actionId,
    isAutoHit: false,
  };
}

// 指定フレーム (abs_f) に存在する全ダメージヒットを決定論的順序 (subF, priority, seqOrder, hitId) で列挙する
export function listSameFrameDamageHits(
  sim: SimulationTimeline,
  ledger: DamageLedger,
  absF: number,
  causalIndex?: CommandCausalIndex,
  locale: Locale = DEFAULT_LOCALE
): SameFrameDamageHitOption[] {
  const frameHits = ledger.hits.filter((hit) => hit.absF === absF);
  if (frameHits.length === 0) {
    return [];
  }

  const sorted = [...frameHits].sort((a, b) => {
    if (a.subF !== b.subF) return a.subF - b.subF;
    if (a.priority !== b.priority) return a.priority - b.priority;
    if (a.seqOrder !== b.seqOrder) return a.seqOrder - b.seqOrder;
    return a.hitId.localeCompare(b.hitId);
  });

  const enemyNameById = new Map<string, string>();
  for (const enemy of sim.stage.enemies) {
    enemyNameById.set(
      enemy.instance_id,
      resolveLocalizedText(enemy.name, locale, undefined, enemy.instance_id)
    );
  }
  for (const ev of sim.events) {
    if (ev.kind === 'enemy_summon_spawn' && !enemyNameById.has(ev.summonInstanceId)) {
      enemyNameById.set(
        ev.summonInstanceId,
        resolveLocalizedText(ev.label, locale, undefined, ev.summonInstanceId)
      );
    }
  }

  return sorted.map((hit) => {
    const unitName = resolveActorName(sim.dataset, hit.casterId, locale);
    const unitColor =
      hit.casterId === 'chief'
        ? '#eab308'
        : getTendencyColor(sim.dataset.convicts[hit.casterId]?.tendency);
    const actionName = resolveActionLabel(sim.dataset, hit.casterId, hit.actionId, locale);
    const compactActionName = makeCompactActionName(actionName);
    const causal = causalIndex?.byCommandId.get(hit.commandId);
    const targetEnemyName = enemyNameById.get(hit.targetEnemyId) ?? hit.targetEnemyId;
    const routedTargetEnemyName = hit.routedTargetEnemyId
      ? (enemyNameById.get(hit.routedTargetEnemyId) ?? hit.routedTargetEnemyId)
      : undefined;
    const pendingVerificationCount =
      hit.verification?.totalPendingCount ?? hit.breakdown.verification?.totalPendingCount ?? 0;

    return {
      hitKey: hit.hitId,
      hitId: hit.hitId,
      eventId: hit.eventId,
      absF: hit.absF,
      subF: hit.subF,
      priority: hit.priority,
      seqOrder: hit.seqOrder,
      commandId: hit.commandId,
      unitId: hit.casterId,
      unitName,
      unitColor,
      actionId: hit.actionId,
      actionName,
      compactActionName,
      seq: hit.seq,
      ...(causal?.instanceLabel ? { instanceLabel: causal.instanceLabel } : {}),
      targetEnemyId: hit.targetEnemyId,
      targetEnemyName,
      ...(hit.routedTargetEnemyId
        ? {
            routedTargetEnemyId: hit.routedTargetEnemyId,
            routedTargetEnemyName,
          }
        : {}),
      effectiveMultiplier: hit.effectiveMultiplier,
      estimatedDamage: hit.estimatedDamage,
      mode: hit.mode,
      isCoreBrokenAtHit: hit.isCoreBrokenAtHit,
      isPeriodicDot: Boolean(hit.isPeriodicDot),
      ...(hit.dotTickIndex !== undefined ? { dotTickIndex: hit.dotTickIndex } : {}),
      excludedFromScore: Boolean(hit.excludedFromScore),
      pendingVerificationCount,
      record: hit,
    };
  });
}

// 同一フレームのダメージヒット一覧から現在の選択中ヒットを決定論的に解決する。
// 無効な selectedHitKey は自動的に破棄し、対象敵・直前選択ユニット・非DoT優先の自然な既定選択へフォールバックする。
export function resolveSameFrameDamageHitSelection(params: {
  hits: readonly SameFrameDamageHitOption[];
  subF: number;
  selectedHitKey: string | null;
  preferredEnemyId?: string | null;
  preferredUnitId?: string | null;
}): ResolveSameFrameHitSelectionResult {
  const { hits, subF, selectedHitKey, preferredEnemyId, preferredUnitId } = params;
  if (hits.length === 0) {
    return {
      hits,
      selectedHit: null,
      selectedHitKey: null,
      hasMultipleTargets: false,
      hasMultipleSubFrames: false,
      shouldShowSwitcher: false,
    };
  }

  const hasMultipleTargets = new Set(hits.map((h) => h.targetEnemyId)).size > 1;
  const hasMultipleSubFrames = new Set(hits.map((h) => h.subF)).size > 1;
  const shouldShowSwitcher = hits.length >= 2;

  // 1. 現在 (absF, subF) に一致する明示選択ヒットキーが存在する場合は最優先で維持
  if (selectedHitKey) {
    const exact = hits.find((h) => h.hitKey === selectedHitKey && h.subF === subF);
    if (exact) {
      return {
        hits,
        selectedHit: exact,
        selectedHitKey: exact.hitKey,
        hasMultipleTargets,
        hasMultipleSubFrames,
        shouldShowSwitcher,
      };
    }
  }

  // 2. 現在 sub_f に該当するヒット群からフォールバック決定
  const subHits = hits.filter((h) => h.subF === subF);
  if (subHits.length === 0) {
    return {
      hits,
      selectedHit: null,
      selectedHitKey: null,
      hasMultipleTargets,
      hasMultipleSubFrames,
      shouldShowSwitcher,
    };
  }

  const enemyFiltered = preferredEnemyId
    ? subHits.filter(
        (h) => h.targetEnemyId === preferredEnemyId || h.routedTargetEnemyId === preferredEnemyId
      )
    : [];
  const enemyPool = enemyFiltered.length > 0 ? enemyFiltered : subHits;
  const nonDotPool = enemyPool.filter((h) => !h.isPeriodicDot);
  const primaryPool = nonDotPool.length > 0 ? nonDotPool : enemyPool;

  const preferredUnitHit = preferredUnitId
    ? (primaryPool.find((h) => h.unitId === preferredUnitId) ??
        enemyPool.find((h) => h.unitId === preferredUnitId))
    : undefined;
  const fallbackHit = preferredUnitHit ?? primaryPool[0] ?? enemyPool[0] ?? null;

  return {
    hits,
    selectedHit: fallbackHit,
    selectedHitKey: fallbackHit?.hitKey ?? null,
    hasMultipleTargets,
    hasMultipleSubFrames,
    shouldShowSwitcher,
  };
}

// 計算式評価に用いる maxPriority を解決する（着弾フレームでのヒット固有 priority 観測と F終了時切替を両立）
export function resolveBreakdownMaxPriority(
  mode: EvalMomentMode,
  hasActiveDmgHit: boolean,
  locale: Locale = DEFAULT_LOCALE,
  activeHitPriority?: number
): { maxPriority: number | undefined; label: string } {
  if (mode === 'hit_pri20') {
    return { maxPriority: 20, label: translate(locale, 'formula.evalLabelHit') };
  }
  if (mode === 'frame_end') {
    return { maxPriority: undefined, label: translate(locale, 'formula.evalLabelEnd') };
  }
  // auto: ダメージ着弾フレームでは選択ヒット固有 priority（既定 20、連鎖追撃は自身の pri）を自動適用し、非着弾フレームは F終了時を参照
  if (hasActiveDmgHit) {
    const resolvedPri = activeHitPriority ?? 20;
    if (resolvedPri !== 20) {
      return {
        maxPriority: resolvedPri,
        label: translate(locale, 'formula.evalLabelAutoHitPri', { pri: resolvedPri }),
      };
    }
    return { maxPriority: 20, label: translate(locale, 'formula.evalLabelAutoHit') };
  }
  return { maxPriority: undefined, label: translate(locale, 'formula.evalLabelAutoEnd') };
}

export function formatPctSigned(rawValue: number): string {
  const pct = rawValue * 100;
  const sign = pct >= 0 ? '+' : '';
  return `${sign}${pct.toFixed(1)}%`;
}

export function formatMultiplier(val: number): string {
  return `×${val.toFixed(2)}`;
}

export function countLintBySeverity(diagnostics: readonly LintDiagnostic[]): {
  error: number;
  warning: number;
  info: number;
} {
  let error = 0;
  let warning = 0;
  let info = 0;
  for (const d of diagnostics) {
    if (d.severity === 'error') error += 1;
    else if (d.severity === 'warning') warning += 1;
    else info += 1;
  }
  return { error, warning, info };
}

// 盤面 SVG 座標定数（y = 0 最上段で味方3段バッジが同時表示されても上端クリップしない余白を正本化）
export const BOARD_CELL_SIZE = 74;
export const BOARD_PAD_X = 30;
export const BOARD_PAD_TOP = 38;
export const BOARD_PAD_BOTTOM = 30;
export const BOARD_ALLY_MIN_TOP_Y = 2;

// 味方コマ上部の3段バッジ（遅延着弾・新規発動・LOCK）の縦積み位置を純粋算出する。
// y = 0 最上段マスで3段が同時表示される場合でも SVG 上端（minTopY >= 2）を1pxも突き抜けないことを保証する。
export function computeAllyBadgeStackLayout(input: AllyBadgeStackInput): AllyBadgeStackLayout {
  const cellSize = input.cellSize ?? BOARD_CELL_SIZE;
  const padTop = input.padTop ?? BOARD_PAD_TOP;
  const minTopY = input.minTopY ?? BOARD_ALLY_MIN_TOP_Y;

  const cy = padTop + (input.tileY + 0.5) * cellSize;
  const circleCy = cy - 6;
  const stepY = 16;

  let nextY = circleCy - 30;
  let hitBadgeY: number | null = null;
  let castBadgeY: number | null = null;
  let lockBadgeY: number | null = null;

  if (input.hasDelayedHit) {
    hitBadgeY = nextY;
    nextY -= stepY;
  }
  if (input.hasCast) {
    castBadgeY = nextY;
    nextY -= stepY;
  }
  if (input.hasLock) {
    lockBadgeY = nextY;
  }

  // 安全退避: 呼び出し側の padTop が狭い構成でも、最上段バッジが minTopY 未満へはみ出す場合は
  // バッジ群の相対順序と非重複を保ったまま minTopY ラインまで下方シフトする。
  const ys = [hitBadgeY, castBadgeY, lockBadgeY].filter((v): v is number => v !== null);
  let topmostY = ys.length > 0 ? Math.min(...ys) : null;
  if (topmostY !== null && topmostY < minTopY) {
    const shift = minTopY - topmostY;
    if (hitBadgeY !== null) hitBadgeY += shift;
    if (castBadgeY !== null) castBadgeY += shift;
    if (lockBadgeY !== null) lockBadgeY += shift;
    topmostY = minTopY;
  }

  return {
    hitBadgeY,
    castBadgeY,
    lockBadgeY,
    topmostY,
  };
}

// 文字列（\n 区切り）または構造化 TooltipContent を共通表示フォーマットへ正規化する
export function normalizeTooltipContent(input: TooltipInput): TooltipContent {
  if (typeof input !== 'string') {
    const cleanLines = (input.lines ?? []).map((l) => l.trim()).filter((l) => l.length > 0);
    return {
      title: input.title,
      lines: cleanLines.length > 0 ? cleanLines : undefined,
      badge: input.badge,
      accent: input.accent,
    };
  }

  const rawLines = input
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  if (rawLines.length === 0) {
    return { title: '' };
  }
  if (rawLines.length === 1) {
    return { title: rawLines[0] ?? '' };
  }
  return {
    title: rawLines[0] ?? '',
    lines: rawLines.slice(1),
  };
}

// カーソル位置（またはキーボードフォーカス時のアンカー矩形）とツールチップ実測寸法・ビューポート寸法から、
// 4辺のいずれからも1ピクセルもはみ出さない (left, top) を決定論的に算出する純粋関数。
// 基本はカーソル右下へオフセット配置し、右端到達時は左反転、下端到達時は上反転、狭画面時は全辺クランプする。
export function computeTooltipPosition(input: TooltipPositionInput): TooltipPositionResult {
  const safeW = Math.max(0, Number.isFinite(input.tooltipWidth) ? input.tooltipWidth : 0);
  const safeH = Math.max(0, Number.isFinite(input.tooltipHeight) ? input.tooltipHeight : 0);
  const safeVpW = Math.max(0, Number.isFinite(input.viewportW) ? input.viewportW : 0);
  const safeVpH = Math.max(0, Number.isFinite(input.viewportH) ? input.viewportH : 0);
  const offsetX = input.offsetX ?? 14;
  const offsetY = input.offsetY ?? 16;
  const rawMargin = Math.max(0, input.margin ?? 10);

  // 狭ビューポート時は安全余白を自動で縮め、safeW <= safeVpW の限り 0 <= left && left + safeW <= safeVpW を絶対保証する
  const effMarginX = Math.floor(Math.min(rawMargin, Math.max(0, (safeVpW - safeW) / 2)));
  const effMarginY = Math.floor(Math.min(rawMargin, Math.max(0, (safeVpH - safeH) / 2)));
  const maxLeft = Math.max(0, Math.floor(safeVpW - safeW - effMarginX));
  const minLeft = Math.min(effMarginX, maxLeft);
  const maxTop = Math.max(0, Math.floor(safeVpH - safeH - effMarginY));
  const minTop = Math.min(effMarginY, maxTop);

  let candidateLeft: number;
  let candidateTop: number;
  let flippedX = false;
  let flippedY = false;

  if (input.anchorRect) {
    const anchor = input.anchorRect;
    candidateLeft = anchor.left;
    if (candidateLeft + safeW > safeVpW - effMarginX) {
      candidateLeft = anchor.right - safeW;
      flippedX = true;
    }
    candidateTop = anchor.bottom + 8;
    if (candidateTop + safeH > safeVpH - effMarginY) {
      candidateTop = anchor.top - 8 - safeH;
      flippedY = true;
    }
  } else {
    candidateLeft = input.pointerX + offsetX;
    if (candidateLeft + safeW > safeVpW - effMarginX) {
      candidateLeft = input.pointerX - offsetX - safeW;
      flippedX = true;
    }
    candidateTop = input.pointerY + offsetY;
    if (candidateTop + safeH > safeVpH - effMarginY) {
      candidateTop = input.pointerY - offsetY - safeH;
      flippedY = true;
    }
  }

  const left = Math.max(minLeft, Math.min(maxLeft, Math.round(candidateLeft)));
  const top = Math.max(minTop, Math.min(maxTop, Math.round(candidateTop)));

  return {
    left,
    top,
    flippedX,
    flippedY,
  };
}

// キャラ横スキルポップアップの盤面内オーバーレイ座標を決定論的に算出する純粋関数。
// 基本はコマの右側へ配置し、右端到達時は自動的に左側へ反転、上下端は盤面ラッパー内側へ厳密クランプし、
// 右下固定の丸型局長権能ボタン等の回避領域 (avoidRects) との衝突もゼロに抑える。
export function computeBoardUnitPopupPosition(
  input: BoardUnitPopupPositionInput
): BoardUnitPopupPositionResult {
  const boardW = Math.max(0, Number.isFinite(input.boardWidth) ? input.boardWidth : 0);
  const boardH = Math.max(0, Number.isFinite(input.boardHeight) ? input.boardHeight : 0);
  const popupW = Math.max(0, Number.isFinite(input.popupWidth) ? input.popupWidth : 0);
  const popupH = Math.max(0, Number.isFinite(input.popupHeight) ? input.popupHeight : 0);
  const unitRadius = Math.max(0, input.unitRadius ?? 28);
  const rawMargin = Math.max(0, input.margin ?? 8);
  const gap = Math.max(0, input.gap ?? 10);
  const avoidRects = input.avoidRects ?? [];

  const effMarginX = Math.floor(Math.min(rawMargin, Math.max(0, (boardW - popupW) / 2)));
  const effMarginY = Math.floor(Math.min(rawMargin, Math.max(0, (boardH - popupH) / 2)));
  const minLeft = effMarginX;
  const maxLeft = Math.max(minLeft, Math.floor(boardW - popupW - effMarginX));
  const minTop = effMarginY;
  const maxTop = Math.max(minTop, Math.floor(boardH - popupH - effMarginY));

  const clampX = (x: number) => Math.max(minLeft, Math.min(maxLeft, Math.round(x)));
  const clampY = (y: number) => Math.max(minTop, Math.min(maxTop, Math.round(y)));

  const rawTop = Math.round(input.unitY - popupH * 0.45);
  const baseTop = clampY(rawTop);
  const baseClampedY = baseTop !== rawTop;

  const rawRightX = Math.round(input.unitX + unitRadius + gap);
  const rawLeftX = Math.round(input.unitX - unitRadius - gap - popupW);

  const rightFits = rawRightX >= minLeft && rawRightX + popupW <= boardW - effMarginX;
  const leftFits = rawLeftX >= minLeft && rawLeftX + popupW <= boardW - effMarginX;

  const preferredSide: 'right' | 'left' = rightFits ? 'right' : leftFits ? 'left' : rawRightX <= boardW - rawLeftX - popupW ? 'right' : 'left';
  const oppositeSide: 'right' | 'left' = preferredSide === 'right' ? 'left' : 'right';

  const sideX = (side: 'right' | 'left') => clampX(side === 'right' ? rawRightX : rawLeftX);

  const findBlockingRect = (x: number, y: number): BoardRect | null => {
    const candidate: BoardRect = { x, y, width: popupW, height: popupH };
    for (const avoid of avoidRects) {
      if (rectsOverlap(candidate, avoid, 2)) {
        return avoid;
      }
    }
    return null;
  };

  // 1. 優先側（基本は右、右端近傍は左反転）で衝突ゼロなら即採用
  const prefX = sideX(preferredSide);
  const prefBlocker = findBlockingRect(prefX, baseTop);
  if (!prefBlocker) {
    return {
      left: prefX,
      top: baseTop,
      placement: preferredSide,
      clampedY: baseClampedY,
      avoidedCollision: false,
    };
  }

  // 2. 反対側へ反転して回避可能なら採用（例: 右下権能ボタンと衝突する場合に左へ退避）
  const oppX = sideX(oppositeSide);
  if (!findBlockingRect(oppX, baseTop)) {
    return {
      left: oppX,
      top: baseTop,
      placement: oppositeSide,
      clampedY: baseClampedY,
      avoidedCollision: true,
    };
  }

  // 3. 回避領域の上側へシフトして非衝突を探索
  const aboveTop = clampY(prefBlocker.y - popupH - 6);
  if (!findBlockingRect(prefX, aboveTop)) {
    return {
      left: prefX,
      top: aboveTop,
      placement: preferredSide,
      clampedY: true,
      avoidedCollision: true,
    };
  }
  if (!findBlockingRect(oppX, aboveTop)) {
    return {
      left: oppX,
      top: aboveTop,
      placement: oppositeSide,
      clampedY: true,
      avoidedCollision: true,
    };
  }

  // 4. 回避領域の左側へ水平退避
  const leftOfBlocker = clampX(prefBlocker.x - popupW - 6);
  if (!findBlockingRect(leftOfBlocker, baseTop)) {
    return {
      left: leftOfBlocker,
      top: baseTop,
      placement: leftOfBlocker < input.unitX ? 'left' : 'right',
      clampedY: baseClampedY,
      avoidedCollision: true,
    };
  }
  if (!findBlockingRect(leftOfBlocker, aboveTop)) {
    return {
      left: leftOfBlocker,
      top: aboveTop,
      placement: leftOfBlocker < input.unitX ? 'left' : 'right',
      clampedY: true,
      avoidedCollision: true,
    };
  }

  // 最終フォールバック: 盤面ラッパー内へ確実にクランプした優先配置
  return {
    left: prefX,
    top: baseTop,
    placement: preferredSide,
    clampedY: baseClampedY,
    avoidedCollision: false,
  };
}

// 計算式タブ内「依存因果ミニタイムライン」SVG の座標・目盛り・レーン配置を決定論的に算出する純粋関数。
// 1) 左列（アクター名＋種別）・中央プロット領域・右列（寄与乗区サマリバッジ）を3カラム構造で分離。
// 2) 上部「★着弾」ピル行 (hitFlagRect: y=3..21) とルーラー目盛りテキスト行 (tickLabelTopY=26..37) を
//    縦レーン分離することで、目盛り時刻と着弾ピルの水平近接時でも1pxの重なりも起こらない構造とする。
// 3) 複数ニアミス行の下端ノードラベル (+2F / pri40) が見切れない十分なレーン間隔と下部余白を確保する。
export function computeCausalMiniTimelineLayout(
  input: CausalMiniTimelineLayoutInput
): CausalMiniTimelineLayout {
  const safeScale =
    input.uiScale !== undefined && Number.isFinite(input.uiScale) && input.uiScale > 0
      ? input.uiScale
      : DEFAULT_UI_SCALE;
  const svgWidth = Math.max(460, Math.round(input.svgWidth ?? 660));
  const leftLabelWidth = Math.round(120 * Math.min(1.12, Math.sqrt(safeScale)));
  const rightBadgeWidth = Math.round(160 * Math.min(1.12, Math.sqrt(safeScale)));
  const plotStartX = leftLabelWidth + 14;
  const rightBadgeX = svgWidth - rightBadgeWidth - 6;
  const plotEndX = Math.max(plotStartX + 140, rightBadgeX - 14);
  const plotWidth = plotEndX - plotStartX;

  const startF = Math.min(input.windowStartF, input.windowEndF);
  const endF = Math.max(startF + 1, input.windowEndF);
  const spanF = endF - startF;

  const frameToX = (absF: number): number => {
    const clamped = Math.max(startF, Math.min(endF, absF));
    const ratio = (clamped - startF) / spanF;
    return Number((plotStartX + ratio * plotWidth).toFixed(2));
  };

  // 目盛りラベル同士が接触しない最小間隔（約 68px 以上）を満たす整数ステップを選択
  const minTickPx = 68;
  const stepCandidates = [1, 2, 3, 5, 10, 15, 30, 45, 60, 75, 150, 300];
  let chosenStep = stepCandidates[stepCandidates.length - 1] ?? 15;
  for (const step of stepCandidates) {
    if ((step / spanF) * plotWidth >= minTickPx) {
      chosenStep = step;
      break;
    }
  }

  const ticks: number[] = [];
  const firstTick = Math.ceil(startF / chosenStep) * chosenStep;
  for (let f = firstTick; f <= endF; f += chosenStep) {
    ticks.push(f);
  }
  if (ticks.length === 0) {
    ticks.push(startF, endF);
  }

  const hitX = frameToX(input.hitAbsF);
  // ★着弾ピル専用の上段レーン（y = 3..21）とルーラー目盛りテキスト段（y = 26..37）を厳密に縦分離
  const hitFlagWidth = 84;
  const hitFlagHeight = 18;
  const hitFlagY = 3;
  const minFlagX = plotStartX - 6;
  const maxFlagX = Math.max(minFlagX, plotEndX + 6 - hitFlagWidth);
  const hitFlagX = Number(Math.max(minFlagX, Math.min(maxFlagX, hitX - hitFlagWidth / 2)).toFixed(2));
  const hitFlagRect: BoardRect = {
    x: hitFlagX,
    y: hitFlagY,
    width: hitFlagWidth,
    height: hitFlagHeight,
  };

  const tickLabelTopY = 26;
  const tickLabelBottomY = 37;
  const rulerY = 43;
  const laneHeight = 44;
  const primaryLaneY = rulerY + 28;
  const activeLaneYs: number[] = [];
  for (let i = 0; i < input.activeCount; i += 1) {
    activeLaneYs.push(primaryLaneY + (i + 1) * laneHeight);
  }

  const lastActiveOrPrimaryY =
    activeLaneYs.length > 0 ? (activeLaneYs[activeLaneYs.length - 1] ?? primaryLaneY) : primaryLaneY;

  let nearMissDividerY: number | null = null;
  const nearMissLaneYs: number[] = [];
  if (input.nearMissCount > 0) {
    nearMissDividerY = lastActiveOrPrimaryY + 28;
    for (let j = 0; j < input.nearMissCount; j += 1) {
      nearMissLaneYs.push(nearMissDividerY + 34 + j * laneHeight);
    }
  }

  const lastLaneY =
    nearMissLaneYs.length > 0
      ? (nearMissLaneYs[nearMissLaneYs.length - 1] ?? lastActiveOrPrimaryY)
      : lastActiveOrPrimaryY;
  const svgHeight = lastLaneY + 34;

  // 同F着弾直後（例: pri 20 着弾に対し同F pri 40 付与）は着弾基準線のすぐ右へオフセット表示
  const sameFrameOffsetPx = Math.max(20, Math.min(34, plotWidth * 0.085));
  const sameFrameNearMissX = Number(Math.min(plotEndX - 8, hitX + sameFrameOffsetPx).toFixed(2));

  return {
    svgWidth,
    svgHeight,
    leftLabelWidth,
    plotStartX,
    plotEndX,
    plotWidth,
    rightBadgeX,
    rightBadgeWidth,
    hitFlagRect,
    tickLabelTopY,
    tickLabelBottomY,
    rulerY,
    primaryLaneY,
    laneHeight,
    activeLaneYs,
    nearMissDividerY,
    nearMissLaneYs,
    ticks,
    hitX,
    sameFrameNearMissX,
    frameToX,
  };
}

// 依存因果ミニタイムラインの寄与乗区サマリバッジ用に長いモディファイア名を簡潔化する
export function makeCompactCausalEntryLabel(
  entryLabel: string,
  locale: Locale = DEFAULT_LOCALE
): string {
  const normalized = entryLabel
    .replace(/^パッシブ(\d+)/, 'P$1')
    .replace(/^Passive\s*(\d+)/i, 'P$1')
    .replace(/【([^】]+)】/g, ' $1 ')
    .replace(/（([^）]+)）/g, ' $1')
    .replace(/\(([^)]+)\)/g, ' $1')
    .replace(/\s+/g, ' ')
    .trim();

  if (normalized.includes('交錯共鳴')) return 'P2共鳴';
  if (normalized.includes('幸福聖域')) return '1枷聖域';
  if (normalized.includes('被凍結') && normalized.startsWith('P2')) return '被凍結+25%';
  if (normalized.includes('コアブレイク') || /core break/i.test(normalized)) {
    return translate(locale, 'causal.badgeCoreBreakMult');
  }
  if (/Resonance/i.test(normalized)) return 'P2 Reson.';
  if (/Sanctuary/i.test(normalized)) return 'S1 Sanct.';
  if (/Freeze Vuln/i.test(normalized)) return 'P2 Frz+25%';

  const isAscii = /^[\x20-\x7e]+$/.test(normalized);
  const maxLen = isAscii ? 14 : 10;
  if (normalized.length <= maxLen) return normalized;
  return `${normalized.slice(0, maxLen - 1)}…`;
}

// 対象敵ドロップダウン向けの表示ラベル（マルチ Wave 時は [W#] プレフィックスおよび未到達表記を付与）
export function formatEnemySelectOptionLabel(
  sim: SimulationTimeline,
  enemy: EnemyInstance,
  locale: Locale = DEFAULT_LOCALE
): string {
  const name = resolveLocalizedText(enemy.name, locale, undefined, enemy.instance_id);
  const base = `${name} (${enemy.instance_id})`;
  if (!sim.waveResolution.hasExplicitWaves) {
    return base;
  }
  const resolved = sim.waveResolution.enemyById[enemy.instance_id];
  const waveInfo =
    resolved?.waveId !== undefined ? sim.waveResolution.waveById[resolved.waveId] : undefined;
  const wavePrefix =
    waveInfo && !waveInfo.isImplicit ? `[W${waveInfo.order}] ` : '';
  const unreachedSuffix =
    resolved && !resolved.reachable
      ? translate(locale, 'formula.enemyUnreachedSuffix')
      : '';
  return `${wavePrefix}${base}${unreachedSuffix}`;
}

export interface ActorActionOption {
  id: string;
  label: string;
  category: string;
}

// 編集エディタ向け：指定アクター（コンビクトまたは 'chief'）が実行可能なアクション一覧を返す
// roster が渡された場合は未解放の再構築限定アクション（unlock_action_ids）を候補から除外する（keepActionId は選択維持のため保持）
export function getActorActionOptions(
  dataset: GameDataset,
  actorId: string,
  locale: Locale = DEFAULT_LOCALE,
  roster?: RosterFile,
  keepActionId?: string
): ActorActionOption[] {
  if (actorId === 'chief') {
    return Object.values(dataset.chiefPotestas).map((pot) => ({
      id: pot.id,
      label: resolveLocalizedText(pot.name, locale, undefined, pot.id),
      category: 'potestas',
    }));
  }
  const convict = dataset.convicts[actorId];
  if (!convict) {
    return [];
  }
  const rosterEntry = roster?.entries.find((e) => e.convict_id === actorId);
  const visibleActions = roster
    ? convict.actions.filter((action) => {
        if (keepActionId && action.id === keepActionId) return true;
        return !isActionLockedByReforge(
          convict,
          rosterEntry,
          action.id,
          dataset.reforgeExAnchors
        ).locked;
      })
    : convict.actions;
  const options: ActorActionOption[] = visibleActions.map((action) => ({
    id: action.id,
    label: resolveLocalizedText(action.name, locale, undefined, action.id),
    category: action.category,
  }));
  options.push({
    id: 'move',
    label: translate(locale, 'actor.move'),
    category: 'move',
  });
  return options;
}

export interface BoardTileVisualMeta {
  tileType: BoardTileType;
  isBlocked: boolean;
  isAllyBlocked: boolean;
  isSpawn: boolean;
  isChief: boolean;
  fill: string;
  stroke: string;
  strokeWidth: number;
  strokeDasharray?: string;
  badgeKind: 'blocked' | 'ally_blocked' | 'none';
}

export interface StageTileAttributeSummary {
  blockedCount: number;
  allyBlockedCount: number;
  hasAnyRestrictedTiles: boolean;
}

// 盤面タイルの視覚描画メタデータ（完全侵入不可［岩］／味方侵入不可［敵専用］／出怪口／局長マス）を
// getBoardTileType 単一ソースから決定論的に導出する純粋ヘルパ
export function resolveBoardTileVisualMeta(
  stage: Pick<Stage, 'grid'>,
  x: number,
  y: number
): BoardTileVisualMeta {
  const tileType = getBoardTileType(stage, x, y);
  const isBlocked = tileType === 'blocked';
  const isAllyBlocked = tileType === 'ally_blocked';
  const isSpawn = (stage.grid.spawn_tiles ?? []).some((t) => t.x === x && t.y === y);
  const isChief = stage.grid.chief_pos?.x === x && stage.grid.chief_pos?.y === y;

  if (isBlocked) {
    return {
      tileType,
      isBlocked: true,
      isAllyBlocked: false,
      isSpawn,
      isChief,
      fill: 'url(#blockedHatch)',
      stroke: '#64748b',
      strokeWidth: 1.5,
      badgeKind: 'blocked',
    };
  }
  if (isAllyBlocked) {
    return {
      tileType,
      isBlocked: false,
      isAllyBlocked: true,
      isSpawn,
      isChief,
      fill: 'url(#allyBlockedHatch)',
      stroke: '#db2777',
      strokeWidth: 1.4,
      strokeDasharray: '5 3',
      badgeKind: 'ally_blocked',
    };
  }
  if (isSpawn) {
    return {
      tileType,
      isBlocked: false,
      isAllyBlocked: false,
      isSpawn: true,
      isChief,
      fill: '#25141c',
      stroke: '#7f293c',
      strokeWidth: 1.2,
      badgeKind: 'none',
    };
  }
  if (isChief) {
    return {
      tileType,
      isBlocked: false,
      isAllyBlocked: false,
      isSpawn: false,
      isChief: true,
      fill: '#211f14',
      stroke: '#8a7228',
      strokeWidth: 1.2,
      badgeKind: 'none',
    };
  }
  return {
    tileType,
    isBlocked: false,
    isAllyBlocked: false,
    isSpawn: false,
    isChief: false,
    fill: '#131a29',
    stroke: '#253149',
    strokeWidth: 1.2,
    badgeKind: 'none',
  };
}

// ステージ盤面上の制限タイル設定数を集計する純粋ヘルパ（盤面フッタ凡例の表示判定用）
export function summarizeStageTileAttributes(
  stage: Pick<Stage, 'grid'>
): StageTileAttributeSummary {
  const blockedCount = (stage.grid.blocked_tiles ?? []).length;
  const allyBlockedCount = (stage.grid.ally_blocked_tiles ?? []).length;
  return {
    blockedCount,
    allyBlockedCount,
    hasAnyRestrictedTiles: blockedCount > 0 || allyBlockedCount > 0,
  };
}
