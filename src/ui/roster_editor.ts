// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import yaml from 'js-yaml';
import { resolveLocalizedText, translate, type Locale } from '../i18n/index.ts';
import {
  canConvictEquipReforgeExAnchor,
  resolveReforgeCostCap,
  resolveReforgeJumpNodes,
  resolveReforgeStageJumpCostBonus,
  resolveReforgeStageJumpRequiredNodes,
  resolveReforgeStageStatNodeId,
  resolveReforgeStageStatRequiredNodes,
  resolveReforgeStatNodes,
  resolveUnitReforge,
  type ReforgeExAnchorCatalog,
  type ReforgeStatQuad,
  type ResolvedUnitReforge,
} from '../engine/reforge.ts';
import type { StatQuad } from '../engine/stats.ts';
import { getFootprintTiles } from '../safety/safety_guard.ts';
import {
  formatConvictCode,
  getConvictComplianceMaxPct,
  getStructuredCrimebrandTriggers,
  isAssistRosterUnit,
  resolveRosterUnitOwnerId,
  type ChartCommand,
  type ChartFile,
  type Convict,
  type Crimebrand,
  type GridPos,
  type LocalizedText,
  type Rarity,
  type ReforgeExAnchorSpec,
  type ReforgeSpec,
  type ReforgeStageNumber,
  type RosterEntry,
  type RosterFile,
  type RosterReforgeConfig,
  type RosterReforgeStage,
  type Stage,
  type Tendency,
} from '../schema/index.ts';
import {
  areChartsEqual,
  canMoveUnitToTile,
  cloneChart,
  previewChartEdit,
  type ChartEditorState,
} from './chart_editor.ts';

// React / DOM に一切依存しない純粋 TypeScript の編成（Roster）編集コントローラ。
// Draft Roster・Undo/Redo スタック・枷/Lv/専属/スキルLv更新・刻印 I/II/III スロット競合管理・
// 刻印絞り込み検索・局長権能同期・ラウンドトリップ保証 Roster YAML シリアライザを一元提供する。

export const DEFAULT_MAX_ROSTER_HISTORY = 60;
export const MAX_ROSTER_UNITS = 6;

export type CrimebrandSlotNumber = 1 | 2 | 3;
export type CrimebrandSlotFilter = 'all' | CrimebrandSlotNumber;
export type CrimebrandRarityFilter = 'all' | Rarity;
export type ConvictProfessionFilter = 'all' | Tendency;
export type CrimebrandCategoryTag =
  | 'all'
  | 'damage'
  | 'energy'
  | 'core'
  | 'conditional'
  | 'opening';

export interface CoupledChartDelta {
  beforeChart: ChartFile;
  afterChart: ChartFile;
}

export interface RosterEditorState {
  baseRoster: RosterFile;
  draftRoster: RosterFile;
  past: RosterFile[];
  future: RosterFile[];
  coupledChartPast?: Array<CoupledChartDelta | null>;
  coupledChartFuture?: Array<CoupledChartDelta | null>;
  isDirty: boolean;
  maxHistory: number;
}

export interface ConvictFilterOptions {
  query?: string;
  rarityFilter?: CrimebrandRarityFilter;
  professionFilter?: ConvictProfessionFilter;
  hideUnowned?: boolean;
  unownedIds?: ReadonlySet<string>;
  excludeUnitIds?: ReadonlySet<string>;
}

export interface AddConvictToRosterResult {
  roster: RosterFile;
  chart: ChartFile;
  changed: boolean;
  assignedPos: GridPos | null;
  reason: 'added' | 'max_reached' | 'duplicate' | 'unknown_convict';
}

export interface RemoveConvictFromRosterResult {
  roster: RosterFile;
  chart: ChartFile;
  changed: boolean;
  removedCommandIds: string[];
  reason: 'removed' | 'min_units_required' | 'unknown_unit';
}

export interface ReplaceConvictInRosterResult {
  roster: RosterFile;
  chart: ChartFile;
  changed: boolean;
  inheritedPos: GridPos | null;
  inheritedAssist: boolean;
  removedCommandIds: string[];
  reason: 'replaced' | 'duplicate' | 'unknown_unit' | 'unknown_convict';
}

export interface CoupledRosterChartResult {
  rosterState: RosterEditorState;
  chartState: ChartEditorState;
}

export interface SkillLevelsPatch {
  normal?: number;
  ult?: number;
  passive1?: number;
  passive2?: number;
}

export interface RosterUnitParamsPatch {
  level?: number;
  overflow_level?: number;
  compliance_pct?: number;
  compliance_atk_bonus?: number;
  reforge_atk_bonus?: number;
  reforge?: RosterReforgeConfig | null;
  shackle?: number;
  ecb_level?: number;
  compliance?: number;
  skills?: readonly [number, number, number, number];
  skill_levels?: SkillLevelsPatch;
}

export interface ToggleReforgeAnchorResult {
  roster: RosterFile;
  changed: boolean;
  reason:
    | 'selected'
    | 'deselected'
    | 'switched_exclusive'
    | 'unsupported'
    | 'unknown_unit'
    | 'unknown_anchor'
    | 'stage_locked'
    | 'cost_exceeded';
  replacedAnchorId?: string;
}

export interface SetReforgeExAnchorResult {
  roster: RosterFile;
  changed: boolean;
  reason:
    | 'selected'
    | 'cleared'
    | 'unsupported'
    | 'unknown_unit'
    | 'unknown_ex'
    | 'stage_locked'
    | 'tendency_mismatch'
    | 'cost_exceeded';
}

export interface ReforgeExAnchorOption {
  anchor: ReforgeExAnchorSpec;
  selected: boolean;
  eligible: boolean;
  disabled: boolean;
  ineligibleReason?: 'reforge_unsupported' | 'stage_locked' | 'tendency_mismatch';
  wouldExceedCost: boolean;
  effectiveAddedCost: number;
  requiredStage?: ReforgeStageNumber;
  allowedTendencies?: Tendency[];
}

export type ReforgeStageUnlockBadgeStatus = 'enabled' | 'disabled' | 'locked_stage';

export interface ReforgeStageUnlockBadge {
  key: string;
  kind: 'jump' | 'stat';
  stage: ReforgeStageNumber;
  statNodeId?: string;
  statBonuses?: ReforgeStatQuad;
  jumpIndex?: number;
  costBonus?: number;
  requiredUnlockedNodes: number;
  status: ReforgeStageUnlockBadgeStatus;
  interactiveInEditMode: boolean;
}

export interface ReforgeStageUnlockSummary {
  badgesByStage: Record<ReforgeStageNumber, ReforgeStageUnlockBadge[]>;
  allBadges: ReforgeStageUnlockBadge[];
  reachedCount: number;
  disabledCount: number;
}

export interface ComplianceSelectOption {
  /** <option value> として設定される服従度パーセント値（MAX 選択時は上限 100 または 200） */
  value: number;
  /** この選択肢がカバーする下限パーセント */
  minPct: number;
  /** この選択肢がカバーする上限パーセント */
  maxPct: number;
  /** 上限 MAX 段階か */
  isMax: boolean;
  /** この段階到達時の累計 4 ステータス加算 */
  cumulative: StatQuad;
  /** ドロップダウン表示用ラベル */
  label: string;
}

export interface CrimebrandSlotAllocation {
  slot1: string | null;
  slot2: string | null;
  slot3: string | null;
}

export interface EquipCrimebrandResult {
  roster: RosterFile;
  changed: boolean;
  replacedIds: string[];
  reason: 'equipped' | 'replaced' | 'duplicate' | 'unknown_unit' | 'unknown_crimebrand';
}

export interface TransferCrimebrandResult {
  roster: RosterFile;
  changed: boolean;
  removedFromUnitIds: string[];
  replacedIds: string[];
  reason:
    | 'transferred'
    | 'equipped'
    | 'replaced'
    | 'duplicate'
    | 'unknown_unit'
    | 'unknown_crimebrand';
}

export interface ReplaceUnitCrimebrandsResult {
  roster: RosterFile;
  changed: boolean;
  reason:
    | 'replaced'
    | 'unchanged'
    | 'unknown_unit'
    | 'unknown_crimebrand'
    | 'duplicate'
    | 'slot_conflict';
}

export interface ReplaceUnitCrimebrandsWithTransferResult {
  roster: RosterFile;
  changed: boolean;
  removedFromAllies: Array<{ unitId: string; crimebrandId: string }>;
  reason:
    | 'transferred'
    | 'replaced'
    | 'unchanged'
    | 'unknown_unit'
    | 'unknown_crimebrand'
    | 'duplicate'
    | 'slot_conflict';
}

export interface OtherAlliesEquippingOptions {
  sameOwnerOnly?: boolean;
}

export interface CrimebrandFilterOptions {
  query?: string;
  slotFilter?: CrimebrandSlotFilter;
  tagFilter?: CrimebrandCategoryTag;
  rarityFilter?: CrimebrandRarityFilter;
  hideUnowned?: boolean;
  unownedIds?: ReadonlySet<string>;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function clampInt(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) {
    return fallback;
  }
  return Math.max(min, Math.min(max, Math.round(value)));
}

export function cloneRoster(roster: RosterFile): RosterFile {
  if (typeof structuredClone === 'function') {
    return structuredClone(roster);
  }
  return JSON.parse(JSON.stringify(roster)) as RosterFile;
}

function deepEqualRosterValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) {
    return true;
  }
  if (typeof a !== typeof b || a === null || b === null) {
    return false;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      return false;
    }
    for (let i = 0; i < a.length; i += 1) {
      if (!deepEqualRosterValue(a[i], b[i])) {
        return false;
      }
    }
    return true;
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const keysA = Object.keys(a).filter((k) => a[k] !== undefined);
    const keysB = Object.keys(b).filter((k) => b[k] !== undefined);
    if (keysA.length !== keysB.length) {
      return false;
    }
    for (const key of keysA) {
      if (!Object.prototype.hasOwnProperty.call(b, key) || b[key] === undefined) {
        return false;
      }
      if (!deepEqualRosterValue(a[key], b[key])) {
        return false;
      }
    }
    return true;
  }
  return false;
}

function isRosterFileLike(value: unknown): value is RosterFile {
  return (
    isPlainObject(value) &&
    typeof value.id === 'string' &&
    Array.isArray(value.entries)
  );
}

export function areRostersEqual(a: unknown, b: unknown): boolean {
  if (isRosterFileLike(a) && isRosterFileLike(b)) {
    return deepEqualRosterValue(cleanRoster(a), cleanRoster(b));
  }
  return deepEqualRosterValue(a, b);
}

function normalizeCrimebrandSlots(slots: readonly number[] | undefined): CrimebrandSlotNumber[] {
  if (!slots || slots.length === 0) {
    return [1, 2, 3];
  }
  const unique = new Set<CrimebrandSlotNumber>();
  for (const s of slots) {
    if (s === 1 || s === 2 || s === 3) {
      unique.add(s);
    }
  }
  return unique.size > 0 ? Array.from(unique).sort((a, b) => a - b) : [1, 2, 3];
}

function cleanEntry(entry: RosterEntry): RosterEntry {
  const rawSkills = Array.isArray(entry.skills) ? entry.skills : [10, 10, 10, 10];
  const skills: [number, number, number, number] = [
    clampInt(rawSkills[0] ?? 10, 1, 10, 10),
    clampInt(rawSkills[1] ?? 10, 1, 10, 10),
    clampInt(rawSkills[2] ?? 10, 1, 10, 10),
    clampInt(rawSkills[3] ?? 10, 1, 10, 10),
  ];
  const cleaned: RosterEntry = {
    convict_id: entry.convict_id,
    level: clampInt(entry.level ?? 90, 1, 90, 90),
    shackle: clampInt(entry.shackle ?? 0, 0, 5, 0),
    ecb_level: clampInt(entry.ecb_level ?? 1, 0, 3, 1),
    skills,
    reconstructions: Array.isArray(entry.reconstructions)
      ? entry.reconstructions.filter((id) => typeof id === 'string' && id.trim().length > 0)
      : [],
    crimebrands: Array.isArray(entry.crimebrands)
      ? entry.crimebrands.filter((id) => typeof id === 'string' && id.trim().length > 0)
      : [],
  };
  if (isAssistRosterUnit(entry)) {
    cleaned.owner_id = resolveRosterUnitOwnerId(entry);
  }
  const overflowLv = clampInt(entry.overflow_level ?? 0, 0, 3, 0);
  if (overflowLv > 0) {
    cleaned.overflow_level = overflowLv;
  }
  if (typeof entry.compliance_pct === 'number' && Number.isFinite(entry.compliance_pct)) {
    cleaned.compliance_pct = clampInt(entry.compliance_pct, 0, 200, 100);
  } else if (
    typeof entry.compliance_atk_bonus === 'number' &&
    Number.isFinite(entry.compliance_atk_bonus) &&
    entry.compliance_atk_bonus > 0
  ) {
    cleaned.compliance_atk_bonus = Math.min(
      200,
      Math.max(0, Math.round(entry.compliance_atk_bonus * 100) / 100)
    );
  } else if (
    typeof entry.compliance_atk === 'number' &&
    Number.isFinite(entry.compliance_atk) &&
    entry.compliance_atk > 0
  ) {
    cleaned.compliance_atk = Math.min(
      200,
      Math.max(0, Math.round(entry.compliance_atk * 100) / 100)
    );
  } else if (typeof entry.compliance === 'number' && Number.isFinite(entry.compliance)) {
    // 旧 compliance フィールドのみを持つ編成は正規化時に compliance_pct へ昇格し YAML ラウンドトリップ等価性を保証
    cleaned.compliance_pct = clampInt(entry.compliance, 0, 200, 100);
  }
  if (
    typeof entry.reforge_atk_bonus === 'number' &&
    Number.isFinite(entry.reforge_atk_bonus) &&
    entry.reforge_atk_bonus > 0
  ) {
    cleaned.reforge_atk_bonus = Math.min(300, Math.max(0, Math.round(entry.reforge_atk_bonus * 100) / 100));
  }
  if (entry.reforge) {
    const cleanedReforge = cleanRosterReforgeConfig(entry.reforge);
    if (cleanedReforge) {
      cleaned.reforge = cleanedReforge;
    }
  }
  if (entry.stat_override) {
    const ov: { atk?: number; hp?: number } = {};
    if (typeof entry.stat_override.atk === 'number' && Number.isFinite(entry.stat_override.atk)) {
      ov.atk = entry.stat_override.atk;
    }
    if (typeof entry.stat_override.hp === 'number' && Number.isFinite(entry.stat_override.hp)) {
      ov.hp = entry.stat_override.hp;
    }
    if (ov.atk !== undefined || ov.hp !== undefined) {
      cleaned.stat_override = ov;
    }
  }
  return cleaned;
}

function cleanRoster(roster: RosterFile): RosterFile {
  const cleaned: RosterFile = {
    id: roster.id,
    name: cloneLocalizedText(roster.name),
    entries: roster.entries.map((entry) => cleanEntry(entry)),
  };
  if (roster.description !== undefined) {
    cleaned.description = cloneLocalizedText(roster.description);
  }
  if (typeof roster.chief_potestas === 'string' && roster.chief_potestas.trim().length > 0) {
    cleaned.chief_potestas = roster.chief_potestas.trim();
  }
  return cleaned;
}

function cloneLocalizedText(value: LocalizedText): LocalizedText {
  return typeof value === 'string' ? value : { ...value };
}

// ---- 1. Draft Roster 状態管理（Undo / Redo / Reset） ----

export function createRosterEditorState(
  baseRoster: RosterFile,
  maxHistory = DEFAULT_MAX_ROSTER_HISTORY
): RosterEditorState {
  const normalizedBase = cleanRoster(baseRoster);
  return {
    baseRoster: normalizedBase,
    draftRoster: cloneRoster(normalizedBase),
    past: [],
    future: [],
    coupledChartPast: [],
    coupledChartFuture: [],
    isDirty: false,
    maxHistory: Math.max(1, Math.floor(maxHistory)),
  };
}

function getCoupledPast(state: RosterEditorState): Array<CoupledChartDelta | null> {
  if (state.coupledChartPast && state.coupledChartPast.length === state.past.length) {
    return state.coupledChartPast;
  }
  return Array.from({ length: state.past.length }, () => null);
}

function getCoupledFuture(state: RosterEditorState): Array<CoupledChartDelta | null> {
  if (state.coupledChartFuture && state.coupledChartFuture.length === state.future.length) {
    return state.coupledChartFuture;
  }
  return Array.from({ length: state.future.length }, () => null);
}

export function commitRosterEdit(
  state: RosterEditorState,
  nextRoster: RosterFile,
  coupledChartDelta: CoupledChartDelta | null = null
): RosterEditorState {
  const normalizedNext = cleanRoster(nextRoster);
  if (areRostersEqual(state.draftRoster, normalizedNext) && coupledChartDelta === null) {
    return state;
  }
  const nextPast = [...state.past, cloneRoster(state.draftRoster)];
  const nextCoupledPast = [
    ...getCoupledPast(state),
    coupledChartDelta
      ? {
          beforeChart: cloneChart(coupledChartDelta.beforeChart),
          afterChart: cloneChart(coupledChartDelta.afterChart),
        }
      : null,
  ];
  if (nextPast.length > state.maxHistory) {
    const excess = nextPast.length - state.maxHistory;
    nextPast.splice(0, excess);
    nextCoupledPast.splice(0, excess);
  }
  return {
    ...state,
    draftRoster: normalizedNext,
    past: nextPast,
    future: [],
    coupledChartPast: nextCoupledPast,
    coupledChartFuture: [],
    isDirty: !areRostersEqual(normalizedNext, state.baseRoster),
  };
}

export function undoRosterEdit(state: RosterEditorState): RosterEditorState {
  if (state.past.length === 0) {
    return state;
  }
  const previous = state.past[state.past.length - 1];
  if (!previous) {
    return state;
  }
  const coupledPast = getCoupledPast(state);
  const poppedDelta = coupledPast[coupledPast.length - 1] ?? null;
  const nextPast = state.past.slice(0, -1);
  const nextCoupledPast = coupledPast.slice(0, -1);
  const nextFuture = [cloneRoster(state.draftRoster), ...state.future];
  const nextCoupledFuture = [poppedDelta, ...getCoupledFuture(state)];
  if (nextFuture.length > state.maxHistory) {
    nextFuture.length = state.maxHistory;
    nextCoupledFuture.length = state.maxHistory;
  }
  const restored = cloneRoster(previous);
  return {
    ...state,
    draftRoster: restored,
    past: nextPast,
    future: nextFuture,
    coupledChartPast: nextCoupledPast,
    coupledChartFuture: nextCoupledFuture,
    isDirty: !areRostersEqual(restored, state.baseRoster),
  };
}

export function redoRosterEdit(state: RosterEditorState): RosterEditorState {
  if (state.future.length === 0) {
    return state;
  }
  const next = state.future[0];
  if (!next) {
    return state;
  }
  const coupledFuture = getCoupledFuture(state);
  const shiftedDelta = coupledFuture[0] ?? null;
  const nextPast = [...state.past, cloneRoster(state.draftRoster)];
  const nextCoupledPast = [...getCoupledPast(state), shiftedDelta];
  if (nextPast.length > state.maxHistory) {
    const excess = nextPast.length - state.maxHistory;
    nextPast.splice(0, excess);
    nextCoupledPast.splice(0, excess);
  }
  const nextFuture = state.future.slice(1);
  const nextCoupledFuture = coupledFuture.slice(1);
  const restored = cloneRoster(next);
  return {
    ...state,
    draftRoster: restored,
    past: nextPast,
    future: nextFuture,
    coupledChartPast: nextCoupledPast,
    coupledChartFuture: nextCoupledFuture,
    isDirty: !areRostersEqual(restored, state.baseRoster),
  };
}

export function resetRosterEdits(state: RosterEditorState): RosterEditorState {
  return createRosterEditorState(state.baseRoster, state.maxHistory);
}

// 編成メンバー追加・入替・削除など Roster と Chart（initial_positions / commands）を
// 1 回の Undo / Redo ステップで不可分にコミット・巻き戻し・やり直しする純粋コントローラ
export function commitRosterAndChartEdit(
  rosterState: RosterEditorState,
  chartState: ChartEditorState,
  nextRoster: RosterFile,
  nextChart: ChartFile
): CoupledRosterChartResult {
  const rosterChanged = !areRostersEqual(rosterState.draftRoster, cleanRoster(nextRoster));
  const chartChanged = !areChartsEqual(chartState.draftChart, nextChart);
  if (!rosterChanged && !chartChanged) {
    return { rosterState, chartState };
  }
  const delta: CoupledChartDelta | null = chartChanged
    ? { beforeChart: cloneChart(chartState.draftChart), afterChart: cloneChart(nextChart) }
    : null;
  return {
    rosterState: commitRosterEdit(rosterState, nextRoster, delta),
    chartState: chartChanged ? previewChartEdit(chartState, nextChart) : chartState,
  };
}

export function undoRosterAndChartEdit(
  rosterState: RosterEditorState,
  chartState: ChartEditorState
): CoupledRosterChartResult {
  if (rosterState.past.length === 0) {
    return { rosterState, chartState };
  }
  const coupledPast = getCoupledPast(rosterState);
  const lastDelta = coupledPast[coupledPast.length - 1] ?? null;
  const nextRosterState = undoRosterEdit(rosterState);
  const nextChartState = lastDelta
    ? previewChartEdit(chartState, lastDelta.beforeChart)
    : chartState;
  return { rosterState: nextRosterState, chartState: nextChartState };
}

export function redoRosterAndChartEdit(
  rosterState: RosterEditorState,
  chartState: ChartEditorState
): CoupledRosterChartResult {
  if (rosterState.future.length === 0) {
    return { rosterState, chartState };
  }
  const coupledFuture = getCoupledFuture(rosterState);
  const nextDelta = coupledFuture[0] ?? null;
  const nextRosterState = redoRosterEdit(rosterState);
  const nextChartState = nextDelta
    ? previewChartEdit(chartState, nextDelta.afterChart)
    : chartState;
  return { rosterState: nextRosterState, chartState: nextChartState };
}

export function resetRosterAndChartEdits(
  rosterState: RosterEditorState,
  chartState: ChartEditorState
): CoupledRosterChartResult {
  const coupledPast = getCoupledPast(rosterState);
  const firstCoupled = coupledPast.find((d): d is CoupledChartDelta => d !== null);
  const nextRosterState = resetRosterEdits(rosterState);
  const nextChartState = firstCoupled
    ? previewChartEdit(chartState, firstCoupled.beforeChart)
    : chartState;
  return { rosterState: nextRosterState, chartState: nextChartState };
}

// ---- 2. 編成パラメータ更新ヘルパ ----

export function updateRosterUnitParams(
  roster: RosterFile,
  unitId: string,
  patch: RosterUnitParamsPatch,
  convictMaster?: Readonly<Record<string, Convict>>
): RosterFile {
  const next = cloneRoster(roster);
  const entry = next.entries.find((e) => e.convict_id === unitId);
  if (!entry) {
    return next;
  }
  const maxCompliancePct = convictMaster
    ? getConvictComplianceMaxPct(convictMaster[unitId])
    : 200;

  if (patch.level !== undefined) {
    entry.level = clampInt(patch.level, 1, 90, entry.level);
  }
  if (patch.overflow_level !== undefined) {
    const nextOverflow = clampInt(patch.overflow_level, 0, 3, 0);
    if (nextOverflow > 0) {
      entry.overflow_level = nextOverflow;
    } else {
      delete entry.overflow_level;
    }
  }
  if (patch.compliance_pct !== undefined) {
    entry.compliance_pct = clampInt(patch.compliance_pct, 0, maxCompliancePct, maxCompliancePct);
    // 新フィールド compliance_pct へ明示移行したら旧互換フィールドを掃除する
    delete entry.compliance_atk_bonus;
    delete entry.compliance_atk;
    delete entry.compliance;
  } else if (patch.compliance_atk_bonus !== undefined) {
    const nextComp = Number.isFinite(patch.compliance_atk_bonus)
      ? Math.min(200, Math.max(0, Math.round(patch.compliance_atk_bonus * 100) / 100))
      : 0;
    if (nextComp > 0) {
      entry.compliance_atk_bonus = nextComp;
      delete entry.compliance_pct;
    } else {
      delete entry.compliance_atk_bonus;
    }
  }
  if (patch.reforge_atk_bonus !== undefined) {
    const nextReforge = Number.isFinite(patch.reforge_atk_bonus)
      ? Math.min(300, Math.max(0, Math.round(patch.reforge_atk_bonus * 100) / 100))
      : 0;
    if (nextReforge > 0) {
      entry.reforge_atk_bonus = nextReforge;
    } else {
      delete entry.reforge_atk_bonus;
    }
  }
  if (patch.reforge !== undefined) {
    if (patch.reforge === null) {
      delete entry.reforge;
    } else {
      const cleanedReforge = cleanRosterReforgeConfig(patch.reforge);
      if (!cleanedReforge) {
        delete entry.reforge;
      } else {
        entry.reforge = cleanedReforge;
      }
    }
  }
  if (patch.shackle !== undefined) {
    entry.shackle = clampInt(patch.shackle, 0, 5, entry.shackle);
  }
  if (patch.ecb_level !== undefined) {
    entry.ecb_level = clampInt(patch.ecb_level, 0, 3, entry.ecb_level);
  }
  if (patch.compliance !== undefined && patch.compliance_pct === undefined) {
    const legacyMax = convictMaster
      ? getConvictComplianceMaxPct(convictMaster[unitId])
      : 100;
    entry.compliance = clampInt(patch.compliance, 0, legacyMax, entry.compliance ?? 100);
    delete entry.compliance_pct;
  }

  const nextSkills: [number, number, number, number] = [
    entry.skills[0],
    entry.skills[1],
    entry.skills[2],
    entry.skills[3],
  ];
  if (patch.skills !== undefined) {
    nextSkills[0] = clampInt(patch.skills[0], 1, 10, nextSkills[0]);
    nextSkills[1] = clampInt(patch.skills[1], 1, 10, nextSkills[1]);
    nextSkills[2] = clampInt(patch.skills[2], 1, 10, nextSkills[2]);
    nextSkills[3] = clampInt(patch.skills[3], 1, 10, nextSkills[3]);
  }
  if (patch.skill_levels !== undefined) {
    if (patch.skill_levels.normal !== undefined) {
      nextSkills[0] = clampInt(patch.skill_levels.normal, 1, 10, nextSkills[0]);
    }
    if (patch.skill_levels.ult !== undefined) {
      nextSkills[1] = clampInt(patch.skill_levels.ult, 1, 10, nextSkills[1]);
    }
    if (patch.skill_levels.passive1 !== undefined) {
      nextSkills[2] = clampInt(patch.skill_levels.passive1, 1, 10, nextSkills[2]);
    }
    if (patch.skill_levels.passive2 !== undefined) {
      nextSkills[3] = clampInt(patch.skill_levels.passive2, 1, 10, nextSkills[3]);
    }
  }
  entry.skills = nextSkills;

  return next;
}

export function setAllSkillLevels(
  roster: RosterFile,
  unitId: string,
  level: number
): RosterFile {
  const clamped = clampInt(level, 1, 10, 10);
  return updateRosterUnitParams(roster, unitId, {
    skills: [clamped, clamped, clamped, clamped],
  });
}

export function setRosterChiefPotestas(
  roster: RosterFile,
  potestasId: string | null | undefined
): RosterFile {
  const next = cloneRoster(roster);
  if (typeof potestasId === 'string' && potestasId.trim().length > 0) {
    next.chief_potestas = potestasId.trim();
  } else {
    delete next.chief_potestas;
  }
  return next;
}

// 対象キャラの助戦（アシスト）フラグを切り替える純粋ヘルパ
// isAssist === true で他局長在庫プール 'assist:<unitId>' を割り当て、false で自前プール（owner_id 削除）へ戻す
export function setRosterUnitAssist(
  roster: RosterFile,
  unitId: string,
  isAssist: boolean
): RosterFile {
  const next = cloneRoster(roster);
  const entry = next.entries.find((e) => e.convict_id === unitId);
  if (!entry) {
    return next;
  }
  if (isAssist) {
    entry.owner_id = `assist:${unitId}`;
  } else {
    delete entry.owner_id;
  }
  return next;
}

// ---- 3. 刻印 I / II / III スロット制約 ＆ 着脱ヘルパ ----

export function getUnitCrimebrandSlots(
  entry: RosterEntry,
  crimebrandMaster: Readonly<Record<string, Crimebrand>>
): CrimebrandSlotAllocation {
  const allocation: CrimebrandSlotAllocation = {
    slot1: null,
    slot2: null,
    slot3: null,
  };
  for (const cbId of entry.crimebrands) {
    const spec = crimebrandMaster[cbId];
    const slots = normalizeCrimebrandSlots(spec?.slots);
    for (const s of slots) {
      if (s === 1 && allocation.slot1 === null) allocation.slot1 = cbId;
      if (s === 2 && allocation.slot2 === null) allocation.slot2 = cbId;
      if (s === 3 && allocation.slot3 === null) allocation.slot3 = cbId;
    }
  }
  return allocation;
}

export function getConflictingCrimebrandIds(
  entry: RosterEntry,
  crimebrandId: string,
  crimebrandMaster: Readonly<Record<string, Crimebrand>>
): string[] {
  const targetSpec = crimebrandMaster[crimebrandId];
  if (!targetSpec) {
    return [];
  }
  const targetSlots = new Set(normalizeCrimebrandSlots(targetSpec.slots));
  const conflicting: string[] = [];
  for (const existingId of entry.crimebrands) {
    if (existingId === crimebrandId) continue;
    const existingSpec = crimebrandMaster[existingId];
    const existingSlots = normalizeCrimebrandSlots(existingSpec?.slots);
    if (existingSlots.some((s) => targetSlots.has(s))) {
      conflicting.push(existingId);
    }
  }
  return conflicting;
}

export function equipCrimebrand(
  roster: RosterFile,
  unitId: string,
  crimebrandId: string,
  crimebrandMaster: Readonly<Record<string, Crimebrand>>
): EquipCrimebrandResult {
  const next = cloneRoster(roster);
  const entry = next.entries.find((e) => e.convict_id === unitId);
  if (!entry) {
    return { roster: next, changed: false, replacedIds: [], reason: 'unknown_unit' };
  }
  const targetSpec = crimebrandMaster[crimebrandId];
  if (!targetSpec) {
    return { roster: next, changed: false, replacedIds: [], reason: 'unknown_crimebrand' };
  }
  if (entry.crimebrands.includes(crimebrandId)) {
    return { roster: next, changed: false, replacedIds: [], reason: 'duplicate' };
  }

  const targetSlots = new Set(normalizeCrimebrandSlots(targetSpec.slots));
  const kept: string[] = [];
  const replacedIds: string[] = [];
  const usedSlots = new Set<CrimebrandSlotNumber>(targetSlots);

  for (const existingId of entry.crimebrands) {
    const existingSpec = crimebrandMaster[existingId];
    const existingSlots = normalizeCrimebrandSlots(existingSpec?.slots);
    const hasConflict = existingSlots.some((s) => usedSlots.has(s));
    if (hasConflict || usedSlots.size + existingSlots.length > 3) {
      replacedIds.push(existingId);
    } else {
      for (const s of existingSlots) {
        usedSlots.add(s);
      }
      kept.push(existingId);
    }
  }

  entry.crimebrands = [...kept, crimebrandId];
  return {
    roster: next,
    changed: true,
    replacedIds,
    reason: replacedIds.length > 0 ? 'replaced' : 'equipped',
  };
}

export function unequipCrimebrand(
  roster: RosterFile,
  unitId: string,
  crimebrandId: string
): RosterFile {
  const next = cloneRoster(roster);
  const entry = next.entries.find((e) => e.convict_id === unitId);
  if (!entry) {
    return next;
  }
  entry.crimebrands = entry.crimebrands.filter((id) => id !== crimebrandId);
  return next;
}

// 対象キャラ以外で該当刻印を装着中の味方 ID 一覧を編成順で返す純粋ヘルパ
// 既定（sameOwnerOnly !== false）では対象キャラと同一 owner_id 在庫プールに属する他味方のみを返す
export function getOtherAlliesEquippingCrimebrand(
  roster: RosterFile,
  unitId: string,
  crimebrandId: string,
  options?: OtherAlliesEquippingOptions
): string[] {
  const sameOwnerOnly = options?.sameOwnerOnly !== false;
  const targetEntry = roster.entries.find((e) => e.convict_id === unitId);
  const targetOwnerId = resolveRosterUnitOwnerId(targetEntry);
  const result: string[] = [];
  for (const entry of roster.entries) {
    if (entry.convict_id === unitId) continue;
    if (sameOwnerOnly && resolveRosterUnitOwnerId(entry) !== targetOwnerId) continue;
    if (entry.crimebrands.includes(crimebrandId)) {
      result.push(entry.convict_id);
    }
  }
  return result;
}

// 同一 owner_id プール内で上限到達している他味方から該当刻印を外しつつ、同時に toUnitId へ
// equipCrimebrand（スロット競合入替込み）を 1 回のイミュータブル更新（1 Undo ステップ）で実行する純粋ヘルパ
export function transferCrimebrand(
  roster: RosterFile,
  toUnitId: string,
  crimebrandId: string,
  crimebrandMaster: Readonly<Record<string, Crimebrand>>
): TransferCrimebrandResult {
  const toEntry = roster.entries.find((e) => e.convict_id === toUnitId);
  if (!toEntry) {
    return {
      roster: cloneRoster(roster),
      changed: false,
      removedFromUnitIds: [],
      replacedIds: [],
      reason: 'unknown_unit',
    };
  }
  const spec = crimebrandMaster[crimebrandId];
  if (!spec) {
    return {
      roster: cloneRoster(roster),
      changed: false,
      removedFromUnitIds: [],
      replacedIds: [],
      reason: 'unknown_crimebrand',
    };
  }
  if (toEntry.crimebrands.includes(crimebrandId)) {
    return {
      roster: cloneRoster(roster),
      changed: false,
      removedFromUnitIds: [],
      replacedIds: [],
      reason: 'duplicate',
    };
  }

  const otherAllies = getOtherAlliesEquippingCrimebrand(roster, toUnitId, crimebrandId, {
    sameOwnerOnly: true,
  });
  const removalsNeeded =
    spec.max_copies !== undefined
      ? Math.max(0, otherAllies.length + 1 - spec.max_copies)
      : otherAllies.length > 0
        ? 1
        : 0;
  const removedFromUnitIds = otherAllies.slice(0, removalsNeeded);

  const working = cloneRoster(roster);
  if (removedFromUnitIds.length > 0) {
    const removeSet = new Set(removedFromUnitIds);
    for (const entry of working.entries) {
      if (removeSet.has(entry.convict_id)) {
        entry.crimebrands = entry.crimebrands.filter((id) => id !== crimebrandId);
      }
    }
  }

  const equipOutcome = equipCrimebrand(working, toUnitId, crimebrandId, crimebrandMaster);
  return {
    roster: equipOutcome.roster,
    changed: equipOutcome.changed,
    removedFromUnitIds,
    replacedIds: equipOutcome.replacedIds,
    reason: removedFromUnitIds.length > 0 ? 'transferred' : equipOutcome.reason,
  };
}

// 1 クリック試着用：対象キャラの刻印配列をスロット I/II/III 整合検証の上で丸ごと安全置換する
export function replaceUnitCrimebrands(
  roster: RosterFile,
  unitId: string,
  crimebrandIds: readonly string[],
  crimebrandMaster: Readonly<Record<string, Crimebrand>>
): ReplaceUnitCrimebrandsResult {
  const next = cloneRoster(roster);
  const entry = next.entries.find((e) => e.convict_id === unitId);
  if (!entry) {
    return { roster: next, changed: false, reason: 'unknown_unit' };
  }

  const seenIds = new Set<string>();
  const usedSlots = new Set<CrimebrandSlotNumber>();
  const normalizedIds: string[] = [];

  for (const rawId of crimebrandIds) {
    const cbId = rawId.trim();
    if (cbId.length === 0) continue;
    if (seenIds.has(cbId)) {
      return { roster: next, changed: false, reason: 'duplicate' };
    }
    const spec = crimebrandMaster[cbId];
    if (!spec) {
      return { roster: next, changed: false, reason: 'unknown_crimebrand' };
    }
    const slots = normalizeCrimebrandSlots(spec.slots);
    for (const s of slots) {
      if (usedSlots.has(s)) {
        return { roster: next, changed: false, reason: 'slot_conflict' };
      }
      usedSlots.add(s);
    }
    if (usedSlots.size > 3) {
      return { roster: next, changed: false, reason: 'slot_conflict' };
    }
    seenIds.add(cbId);
    normalizedIds.push(cbId);
  }

  const unchanged =
    entry.crimebrands.length === normalizedIds.length &&
    entry.crimebrands.every((id, idx) => id === normalizedIds[idx]);
  if (unchanged) {
    return { roster: next, changed: false, reason: 'unchanged' };
  }

  entry.crimebrands = normalizedIds;
  return { roster: next, changed: true, reason: 'replaced' };
}

// ファインダー [入替試着] 用純粋ヘルパ：
// 対象キャラへ crimebrandIds を一括装着する際、同一 owner_id プール内で max_copies 上限を超過する
// 他味方装着分を自動的に解除し、1 回のイミュータブル更新（1 Undo ステップ）で双方整合完了させる
export function replaceUnitCrimebrandsWithTransfer(
  roster: RosterFile,
  toUnitId: string,
  crimebrandIds: readonly string[],
  crimebrandMaster: Readonly<Record<string, Crimebrand>>
): ReplaceUnitCrimebrandsWithTransferResult {
  const next = cloneRoster(roster);
  const entry = next.entries.find((e) => e.convict_id === toUnitId);
  if (!entry) {
    return { roster: next, changed: false, removedFromAllies: [], reason: 'unknown_unit' };
  }

  const seenIds = new Set<string>();
  const usedSlots = new Set<CrimebrandSlotNumber>();
  const normalizedIds: string[] = [];

  for (const rawId of crimebrandIds) {
    const cbId = rawId.trim();
    if (cbId.length === 0) continue;
    if (seenIds.has(cbId)) {
      return { roster: next, changed: false, removedFromAllies: [], reason: 'duplicate' };
    }
    const spec = crimebrandMaster[cbId];
    if (!spec) {
      return { roster: next, changed: false, removedFromAllies: [], reason: 'unknown_crimebrand' };
    }
    const slots = normalizeCrimebrandSlots(spec.slots);
    for (const s of slots) {
      if (usedSlots.has(s)) {
        return { roster: next, changed: false, removedFromAllies: [], reason: 'slot_conflict' };
      }
      usedSlots.add(s);
    }
    if (usedSlots.size > 3) {
      return { roster: next, changed: false, removedFromAllies: [], reason: 'slot_conflict' };
    }
    seenIds.add(cbId);
    normalizedIds.push(cbId);
  }

  const removedFromAllies: Array<{ unitId: string; crimebrandId: string }> = [];
  for (const cbId of normalizedIds) {
    const spec = crimebrandMaster[cbId];
    if (!spec || spec.max_copies === undefined) continue;
    const samePoolOthers = getOtherAlliesEquippingCrimebrand(next, toUnitId, cbId, {
      sameOwnerOnly: true,
    });
    const removalsNeeded = Math.max(0, samePoolOthers.length + 1 - spec.max_copies);
    if (removalsNeeded <= 0) continue;
    const toRemove = samePoolOthers.slice(0, removalsNeeded);
    const removeSet = new Set(toRemove);
    for (const ally of next.entries) {
      if (!removeSet.has(ally.convict_id)) continue;
      ally.crimebrands = ally.crimebrands.filter((id) => id !== cbId);
      removedFromAllies.push({ unitId: ally.convict_id, crimebrandId: cbId });
    }
  }

  const targetUnchanged =
    entry.crimebrands.length === normalizedIds.length &&
    entry.crimebrands.every((id, idx) => id === normalizedIds[idx]);
  if (targetUnchanged && removedFromAllies.length === 0) {
    return { roster: next, changed: false, removedFromAllies: [], reason: 'unchanged' };
  }

  entry.crimebrands = normalizedIds;
  return {
    roster: next,
    changed: true,
    removedFromAllies,
    reason: removedFromAllies.length > 0 ? 'transferred' : 'replaced',
  };
}

// ---- 4. 刻印絞り込み検索ヘルパ ----

const DAMAGE_BUCKETS = new Set<string>([
  'dmg_up',
  'atk_pct',
  'dmg_taken_up',
  'elemental_vuln',
  'skill_scale',
  'independent_mul',
  'crit_dmg',
  'normal_dmg',
  'ult_dmg',
]);

function collectAllLocalizedStrings(text: LocalizedText | undefined): string[] {
  if (!text) return [];
  if (typeof text === 'string') return [text];
  return Object.values(text).filter((v): v is string => typeof v === 'string');
}

export function extractCrimebrandTags(cb: Crimebrand): Exclude<CrimebrandCategoryTag, 'all'>[] {
  const tags = new Set<Exclude<CrimebrandCategoryTag, 'all'>>();

  if (cb.triggers.includes('on_enter') || cb.triggers.includes('battle_init')) {
    tags.add('opening');
  }
  if (cb.triggers.includes('on_core_break')) {
    tags.add('core');
  }

  const allModifiers = [...cb.modifiers];
  for (const trig of getStructuredCrimebrandTriggers(cb)) {
    if (trig.event === 'on_core_break') {
      tags.add('core');
    }
    if (trig.energy_gain !== undefined && trig.energy_gain > 0) {
      tags.add('energy');
    }
    if (trig.condition) {
      tags.add('conditional');
    }
    allModifiers.push(...trig.modifiers);
  }

  for (const mod of allModifiers) {
    if (DAMAGE_BUCKETS.has(mod.bucket)) {
      tags.add('damage');
    }
    if (mod.bucket.includes('energy')) {
      tags.add('energy');
    }
    if (mod.condition || mod.formula) {
      tags.add('conditional');
    }
    if (
      mod.condition &&
      (mod.condition.includes('core_state') || mod.condition.includes('current_cores'))
    ) {
      tags.add('core');
    }
  }

  for (const listener of cb.listeners) {
    if (listener.on === 'CORE_BROKEN' || listener.on === 'CORE_DAMAGE_DEALT') {
      tags.add('core');
    }
    if (listener.filter) {
      tags.add('conditional');
    }
  }

  // テキスト説明からエネルギー系刻印も安全に拾う
  const searchableMeta = [
    cb.id,
    ...collectAllLocalizedStrings(cb.name),
    ...collectAllLocalizedStrings(cb.description),
    ...collectAllLocalizedStrings(cb.notes),
  ]
    .join(' ')
    .toLowerCase();
  if (
    searchableMeta.includes('energy') ||
    searchableMeta.includes('エネ') ||
    searchableMeta.includes('empower')
  ) {
    tags.add('energy');
  }

  return Array.from(tags);
}

const RARITY_SORT_ORDER: Record<Rarity, number> = {
  S: 0,
  A: 1,
  B: 2,
};

const SLOT_STAT_LABELS: Readonly<Record<string, { ja: string; en: string }>> = {
  atk_pct: { ja: 'ATK', en: 'ATK' },
  hp_pct: { ja: 'HP', en: 'HP' },
  def_pct: { ja: 'DEF', en: 'DEF' },
  mdf_pct: { ja: 'MDF', en: 'MDF' },
  crit_rate: { ja: 'クリ率', en: 'Crit Rate' },
  crit_dmg: { ja: 'クリダメ', en: 'Crit DMG' },
  atk_speed: { ja: '攻速', en: 'ATK SPD' },
  energy_regen: { ja: 'エネ回復', en: 'Energy Regen' },
  dmg_up: { ja: '与ダメ', en: 'DMG' },
  skill_dmg: { ja: 'スキルダメ', en: 'Skill DMG' },
  normal_dmg: { ja: '通常ダメ', en: 'Normal DMG' },
  magic_dmg: { ja: '魔法ダメ', en: 'Magic DMG' },
  physical_dmg: { ja: '物理ダメ', en: 'Phys DMG' },
  elemental_dmg: { ja: '元素ダメ', en: 'Elem DMG' },
  freeze_dmg: { ja: '凍結ダメ', en: 'Freeze DMG' },
  summon_dmg: { ja: '召喚物ダメ', en: 'Summon DMG' },
  heal_effect: { ja: '回復効果', en: 'Heal Effect' },
  dmg_reduction: { ja: '被ダメ軽減', en: 'DMG Red' },
};

// 刻印の部位 I / II / III 最大強化ステータスを日英整形文字列へ変換（ツールチップ表示用）
export function formatCrimebrandSlotStats(cb: Crimebrand | undefined, locale: Locale = 'ja'): string {
  if (!cb?.slot_stats) return '';
  const parts: string[] = [];
  const entries: Array<{ key: '1' | '2' | '3'; roman: string }> = [
    { key: '1', roman: 'I' },
    { key: '2', roman: 'II' },
    { key: '3', roman: 'III' },
  ];
  for (const { key, roman } of entries) {
    const st = cb.slot_stats[key];
    if (!st) continue;
    const labelRec = SLOT_STAT_LABELS[st.stat];
    const statLabel = labelRec ? labelRec[locale] : st.stat;
    if (st.unit === 'flat') {
      parts.push(`${roman}: ${statLabel} +${st.value}`);
    } else {
      const pct = Math.round(st.value * 1000) / 10;
      const pctStr = Number.isInteger(pct) ? String(pct) : pct.toFixed(1);
      parts.push(`${roman}: ${statLabel} +${pctStr}%`);
    }
  }
  return parts.join(' / ');
}

export function filterCrimebrands(
  crimebrands: readonly Crimebrand[],
  options: CrimebrandFilterOptions = {}
): Crimebrand[] {
  const normalizedQuery = (options.query ?? '').trim().toLowerCase();
  const slotFilter = options.slotFilter ?? 'all';
  const tagFilter = options.tagFilter ?? 'all';
  const rarityFilter = options.rarityFilter ?? 'all';
  const hideUnowned = options.hideUnowned ?? false;
  const unownedIds = options.unownedIds;

  const filtered = crimebrands.filter((cb) => {
    if (hideUnowned && unownedIds && unownedIds.has(cb.id)) {
      return false;
    }

    if (rarityFilter !== 'all' && cb.rarity !== rarityFilter) {
      return false;
    }

    if (slotFilter !== 'all') {
      const slots = normalizeCrimebrandSlots(cb.slots);
      if (!slots.includes(slotFilter)) {
        return false;
      }
    }

    if (tagFilter !== 'all') {
      const tags = extractCrimebrandTags(cb);
      if (!tags.includes(tagFilter)) {
        return false;
      }
    }

    if (normalizedQuery.length > 0) {
      const haystackParts: string[] = [
        cb.id,
        ...collectAllLocalizedStrings(cb.name),
        ...collectAllLocalizedStrings(cb.description),
        ...collectAllLocalizedStrings(cb.notes),
      ];
      for (const mod of cb.modifiers) {
        haystackParts.push(mod.id, mod.bucket);
        haystackParts.push(...collectAllLocalizedStrings(mod.label));
        haystackParts.push(...collectAllLocalizedStrings(mod.description));
      }
      for (const trig of getStructuredCrimebrandTriggers(cb)) {
        for (const mod of trig.modifiers) {
          haystackParts.push(mod.id, mod.bucket);
          haystackParts.push(...collectAllLocalizedStrings(mod.label));
          haystackParts.push(...collectAllLocalizedStrings(mod.description));
        }
      }
      const haystack = haystackParts.join('\n').toLowerCase();
      if (!haystack.includes(normalizedQuery)) {
        return false;
      }
    }

    return true;
  });

  // 探しやすさのためレアリティ降順（S -> A -> B）→ スロット数降順 → 先頭スロット昇順 → ID 辞書順へ安定整列
  filtered.sort((a, b) => {
    const rDiff = (RARITY_SORT_ORDER[a.rarity] ?? 9) - (RARITY_SORT_ORDER[b.rarity] ?? 9);
    if (rDiff !== 0) return rDiff;
    const slotsA = normalizeCrimebrandSlots(a.slots);
    const slotsB = normalizeCrimebrandSlots(b.slots);
    if (slotsB.length !== slotsA.length) return slotsB.length - slotsA.length;
    const minDiff = (slotsA[0] ?? 1) - (slotsB[0] ?? 1);
    if (minDiff !== 0) return minDiff;
    return a.id.localeCompare(b.id);
  });

  return filtered;
}

// ---- 4.5. 編成メンバー検索・追加・入替・削除ヘルパ（最大 6 名） ----

export function filterConvicts(
  convicts: readonly Convict[],
  options: ConvictFilterOptions = {},
  locale: Locale = 'ja'
): Convict[] {
  const normalizedQuery = (options.query ?? '').trim().toLowerCase();
  const rarityFilter = options.rarityFilter ?? 'all';
  const professionFilter = options.professionFilter ?? 'all';
  const hideUnowned = options.hideUnowned ?? false;
  const unownedIds = options.unownedIds;
  const excludeUnitIds = options.excludeUnitIds;

  const filtered = convicts.filter((convict) => {
    if (excludeUnitIds && excludeUnitIds.has(convict.id)) {
      return false;
    }
    if (hideUnowned && unownedIds && unownedIds.has(convict.id)) {
      return false;
    }
    if (rarityFilter !== 'all' && convict.rarity !== rarityFilter) {
      return false;
    }
    if (professionFilter !== 'all' && convict.tendency !== professionFilter) {
      return false;
    }
    if (normalizedQuery.length > 0) {
      const codeStr = formatConvictCode(convict.code);
      const haystack = [
        convict.id,
        codeStr,
        ...collectAllLocalizedStrings(convict.name),
      ]
        .join('\n')
        .toLowerCase();
      if (!haystack.includes(normalizedQuery)) {
        return false;
      }
    }
    return true;
  });

  // レアリティ降順 (S -> A -> B) → 表示名昇順 → ID 昇順へ決定論的整列
  filtered.sort((a, b) => {
    const rDiff = (RARITY_SORT_ORDER[a.rarity] ?? 9) - (RARITY_SORT_ORDER[b.rarity] ?? 9);
    if (rDiff !== 0) return rDiff;
    const nameA = resolveLocalizedText(a.name, locale, undefined, a.id);
    const nameB = resolveLocalizedText(b.name, locale, undefined, b.id);
    const nameDiff = nameA.localeCompare(nameB, locale);
    if (nameDiff !== 0) return nameDiff;
    return a.id.localeCompare(b.id);
  });

  return filtered;
}

// 盤面内の空きマスを自動割当する（局長・出怪口・進入不可・既存味方・非 allow_ally_overlap 敵マスを回避）
// 実戦的な中央〜前衛帯 x = 1..5, y = 0..4 を優先探索し、満員時は残り列へフォールバックする
export function findAutoPlacementTile(
  stage: Stage,
  existingPositions: Readonly<Record<string, GridPos>>
): GridPos {
  const { cols, rows } = stage.grid;
  const occupiedAllyKeys = new Set<string>(
    Object.values(existingPositions).map((p) => `${p.x},${p.y}`)
  );

  // allow_ally_overlap !== true の初期出現敵（appear_f === 0）占有マスは回避対象に含める
  const solidEnemyKeys = new Set<string>();
  for (const enemy of stage.enemies) {
    if (enemy.allow_ally_overlap) continue;
    if (enemy.spawn.appear_f > 0) continue;
    for (const tile of getFootprintTiles(enemy.spawn.pos, enemy.size, enemy.footprint)) {
      solidEnemyKeys.add(`${tile.x},${tile.y}`);
    }
  }

  const preferredCols: number[] = [];
  for (let x = 1; x <= Math.min(5, cols - 1); x += 1) {
    preferredCols.push(x);
  }
  for (let x = 0; x < cols; x += 1) {
    if (!preferredCols.includes(x)) {
      preferredCols.push(x);
    }
  }

  const candidateTiles: GridPos[] = [];
  for (let y = 0; y < rows; y += 1) {
    for (const x of preferredCols) {
      candidateTiles.push({ x, y });
    }
  }

  // 第 1 優先: 移動可能・未占有・非重なり敵マス回避
  for (const tile of candidateTiles) {
    const key = `${tile.x},${tile.y}`;
    if (
      canMoveUnitToTile(stage, tile) &&
      !occupiedAllyKeys.has(key) &&
      !solidEnemyKeys.has(key)
    ) {
      return tile;
    }
  }

  // 第 2 優先: 移動可能・未占有（敵マス制約緩和）
  for (const tile of candidateTiles) {
    const key = `${tile.x},${tile.y}`;
    if (canMoveUnitToTile(stage, tile) && !occupiedAllyKeys.has(key)) {
      return tile;
    }
  }

  // 第 3 優先: 盤面内で移動可能な任意のマス
  for (const tile of candidateTiles) {
    if (canMoveUnitToTile(stage, tile)) {
      return tile;
    }
  }

  return { x: 0, y: 0 };
}

function buildDefaultRosterEntry(convictId: string, convict: Convict): RosterEntry {
  return {
    convict_id: convictId,
    level: 90,
    shackle: 0,
    compliance_pct: getConvictComplianceMaxPct(convict),
    ecb_level: convict.ecb ? 1 : 0,
    skills: [7, 7, 7, 7],
    reconstructions: [],
    crimebrands: [],
  };
}

// ---- 4.5. コンビクト固有の服従度ドロップダウン選択肢生成（純粋ヘルパ） ----

export function formatComplianceBonusSummary(
  bonus: StatQuad,
  locale: Locale = 'ja'
): string {
  const parts: string[] = [];
  if (bonus.hp > 0) parts.push(`HP +${bonus.hp}`);
  if (bonus.atk > 0) parts.push(`ATK +${bonus.atk}`);
  if (bonus.def > 0) parts.push(`DEF +${bonus.def}`);
  if (bonus.mdf > 0) parts.push(`MDF +${bonus.mdf}`);
  if (parts.length === 0) {
    return translate(locale, 'roster.complianceNone');
  }
  return parts.join(' / ');
}

export function buildComplianceOptions(
  convict: Pick<Convict, 'compliance_max_pct' | 'compliance_bonuses'> | undefined,
  locale: Locale = 'ja'
): ComplianceSelectOption[] {
  const maxPct = getConvictComplianceMaxPct(convict);
  const steps = [...(convict?.compliance_bonuses ?? [])].sort((a, b) => a.pct - b.pct);
  const rangeSep = locale === 'ja' ? '〜' : '-';
  const zeroBonus: StatQuad = { hp: 0, atk: 0, def: 0, mdf: 0 };

  if (steps.length === 0) {
    const noneSummary = formatComplianceBonusSummary(zeroBonus, locale);
    if (maxPct <= 0) {
      return [
        {
          value: 0,
          minPct: 0,
          maxPct: 0,
          isMax: true,
          cumulative: zeroBonus,
          label: `0% MAX (${noneSummary})`,
        },
      ];
    }
    return [
      {
        value: 0,
        minPct: 0,
        maxPct: maxPct - 1,
        isMax: false,
        cumulative: zeroBonus,
        label: `0% (${noneSummary})`,
      },
      {
        value: maxPct,
        minPct: maxPct,
        maxPct,
        isMax: true,
        cumulative: zeroBonus,
        label: `${maxPct}% MAX (${noneSummary})`,
      },
    ];
  }

  const options: ComplianceSelectOption[] = [
    {
      value: 0,
      minPct: 0,
      maxPct: Math.max(0, steps[0]!.pct - 1),
      isMax: false,
      cumulative: zeroBonus,
      label: `0% (${formatComplianceBonusSummary(zeroBonus, locale)})`,
    },
  ];

  let cumHp = 0;
  let cumAtk = 0;
  let cumDef = 0;
  let cumMdf = 0;

  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i]!;
    cumHp += step.hp ?? 0;
    cumAtk += step.atk ?? 0;
    cumDef += step.def ?? 0;
    cumMdf += step.mdf ?? 0;

    const cumulative: StatQuad = {
      hp: cumHp,
      atk: cumAtk,
      def: cumDef,
      mdf: cumMdf,
    };
    const isLast = i === steps.length - 1;
    const nextStep = steps[i + 1];
    const summary = formatComplianceBonusSummary(cumulative, locale);

    if (isLast) {
      const prefix =
        step.pct < maxPct
          ? `${step.pct}%${rangeSep}${maxPct}% MAX`
          : `${maxPct}% MAX`;
      options.push({
        value: maxPct,
        minPct: step.pct,
        maxPct,
        isMax: true,
        cumulative,
        label: `${prefix} (${summary})`,
      });
    } else if (nextStep && step.pct < 100 && nextStep.pct > 100) {
      // 200% 対応キャラの 100% 帯プラトー（例: ヘラ 50%〜100%）
      options.push({
        value: 100,
        minPct: step.pct,
        maxPct: nextStep.pct - 1,
        isMax: false,
        cumulative,
        label: `${step.pct}%${rangeSep}100% (${summary})`,
      });
    } else {
      options.push({
        value: step.pct,
        minPct: step.pct,
        maxPct: nextStep ? nextStep.pct - 1 : maxPct,
        isMax: false,
        cumulative,
        label: `${step.pct}% (${summary})`,
      });
    }
  }

  return options;
}

export function resolveSelectedComplianceOptionValue(
  options: readonly ComplianceSelectOption[],
  compliancePct: number
): number {
  if (options.length === 0) return compliancePct;
  for (let i = options.length - 1; i >= 0; i -= 1) {
    const opt = options[i]!;
    if (compliancePct >= opt.minPct) {
      return opt.value;
    }
  }
  return options[0]!.value;
}

function cleanupCommandsForRemovedActor(
  commands: readonly ChartCommand[],
  removedUnitId: string,
  remapTargetUnitTo?: string
): { commands: ChartCommand[]; removedCommandIds: string[] } {
  const removedIds = new Set<string>();
  for (const cmd of commands) {
    if (cmd.actor === removedUnitId) {
      removedIds.add(cmd.id);
    }
  }

  const nextCommands: ChartCommand[] = [];
  for (const cmd of commands) {
    if (removedIds.has(cmd.id)) {
      continue;
    }
    const nextCmd: ChartCommand = {
      ...cmd,
      depends_on: cmd.depends_on.filter((depId) => !removedIds.has(depId)),
    };
    if (nextCmd.target_unit === removedUnitId) {
      if (remapTargetUnitTo) {
        nextCmd.target_unit = remapTargetUnitTo;
      } else {
        delete nextCmd.target_unit;
      }
    }
    nextCommands.push(nextCmd);
  }

  return {
    commands: nextCommands,
    removedCommandIds: Array.from(removedIds),
  };
}

export function addConvictToRoster(
  roster: RosterFile,
  chart: ChartFile,
  convictId: string,
  convictMaster: Readonly<Record<string, Convict>>,
  stage: Stage
): AddConvictToRosterResult {
  const convict = convictMaster[convictId];
  if (!convict) {
    return {
      roster: cloneRoster(roster),
      chart: cloneChart(chart),
      changed: false,
      assignedPos: null,
      reason: 'unknown_convict',
    };
  }
  if (roster.entries.some((e) => e.convict_id === convictId)) {
    return {
      roster: cloneRoster(roster),
      chart: cloneChart(chart),
      changed: false,
      assignedPos: null,
      reason: 'duplicate',
    };
  }
  if (roster.entries.length >= MAX_ROSTER_UNITS) {
    return {
      roster: cloneRoster(roster),
      chart: cloneChart(chart),
      changed: false,
      assignedPos: null,
      reason: 'max_reached',
    };
  }

  const nextRoster = cloneRoster(roster);
  const nextChart = cloneChart(chart);
  nextRoster.entries.push(buildDefaultRosterEntry(convictId, convict));

  const assignedPos = findAutoPlacementTile(stage, nextChart.initial_positions);
  nextChart.initial_positions[convictId] = { x: assignedPos.x, y: assignedPos.y };

  return {
    roster: nextRoster,
    chart: nextChart,
    changed: true,
    assignedPos,
    reason: 'added',
  };
}

export function removeConvictFromRoster(
  roster: RosterFile,
  chart: ChartFile,
  unitId: string
): RemoveConvictFromRosterResult {
  if (!roster.entries.some((e) => e.convict_id === unitId)) {
    return {
      roster: cloneRoster(roster),
      chart: cloneChart(chart),
      changed: false,
      removedCommandIds: [],
      reason: 'unknown_unit',
    };
  }
  // RosterFileSchema は entries.min(1) 必須のため最低 1 名を保護し 0 名クラッシュを防止する
  if (roster.entries.length <= 1) {
    return {
      roster: cloneRoster(roster),
      chart: cloneChart(chart),
      changed: false,
      removedCommandIds: [],
      reason: 'min_units_required',
    };
  }

  const nextRoster = cloneRoster(roster);
  const nextChart = cloneChart(chart);
  nextRoster.entries = nextRoster.entries.filter((e) => e.convict_id !== unitId);
  delete nextChart.initial_positions[unitId];

  const cleaned = cleanupCommandsForRemovedActor(nextChart.commands, unitId);
  nextChart.commands = cleaned.commands;

  return {
    roster: nextRoster,
    chart: nextChart,
    changed: true,
    removedCommandIds: cleaned.removedCommandIds,
    reason: 'removed',
  };
}

export function replaceConvictInRoster(
  roster: RosterFile,
  chart: ChartFile,
  oldUnitId: string,
  newConvictId: string,
  convictMaster: Readonly<Record<string, Convict>>
): ReplaceConvictInRosterResult {
  const oldIdx = roster.entries.findIndex((e) => e.convict_id === oldUnitId);
  if (oldIdx < 0) {
    return {
      roster: cloneRoster(roster),
      chart: cloneChart(chart),
      changed: false,
      inheritedPos: null,
      inheritedAssist: false,
      removedCommandIds: [],
      reason: 'unknown_unit',
    };
  }
  const newConvict = convictMaster[newConvictId];
  if (!newConvict) {
    return {
      roster: cloneRoster(roster),
      chart: cloneChart(chart),
      changed: false,
      inheritedPos: null,
      inheritedAssist: false,
      removedCommandIds: [],
      reason: 'unknown_convict',
    };
  }
  if (
    oldUnitId === newConvictId ||
    roster.entries.some((e) => e.convict_id === newConvictId)
  ) {
    return {
      roster: cloneRoster(roster),
      chart: cloneChart(chart),
      changed: false,
      inheritedPos: null,
      inheritedAssist: false,
      removedCommandIds: [],
      reason: 'duplicate',
    };
  }

  const nextRoster = cloneRoster(roster);
  const nextChart = cloneChart(chart);
  const oldEntry = nextRoster.entries[oldIdx]!;
  const inheritedAssist = isAssistRosterUnit(oldEntry);
  const nextEntry = buildDefaultRosterEntry(newConvictId, newConvict);
  if (inheritedAssist) {
    nextEntry.owner_id = `assist:${newConvictId}`;
  }
  nextRoster.entries[oldIdx] = nextEntry;

  const oldPos = nextChart.initial_positions[oldUnitId];
  const inheritedPos = oldPos ? { x: oldPos.x, y: oldPos.y } : null;
  delete nextChart.initial_positions[oldUnitId];
  if (inheritedPos) {
    nextChart.initial_positions[newConvictId] = { x: inheritedPos.x, y: inheritedPos.y };
  }

  const cleaned = cleanupCommandsForRemovedActor(nextChart.commands, oldUnitId, newConvictId);
  nextChart.commands = cleaned.commands;

  return {
    roster: nextRoster,
    chart: nextChart,
    changed: true,
    inheritedPos,
    inheritedAssist,
    removedCommandIds: cleaned.removedCommandIds,
    reason: 'replaced',
  };
}

// ---- 2.5. 汎用再構築（Reforge）純粋編集ヘルパ ----

function cleanRosterReforgeConfig(
  raw: RosterReforgeConfig
): RosterReforgeConfig | undefined {
  const rawStage = clampInt(raw.stage, 0, 4, 0) as RosterReforgeStage;
  const rawAnchors = Array.from(
    new Set(raw.selected_anchor_ids.filter((id) => id.trim().length > 0))
  );
  const rawExAnchors = Array.from(
    new Set((raw.selected_ex_anchor_ids ?? []).filter((id) => id.trim().length > 0))
  );
  const rawDisabledStats = Array.from(
    new Set((raw.disabled_stat_node_ids ?? []).filter((id) => id.trim().length > 0))
  );
  const rawDisabledJumps = Array.from(
    new Set(
      (raw.disabled_jump_stages ?? []).filter(
        (s): s is ReforgeStageNumber => s === 1 || s === 2 || s === 3 || s === 4
      )
    )
  ).sort((a, b) => a - b);

  if (rawStage === 0 && rawAnchors.length === 0 && rawExAnchors.length === 0) {
    return undefined;
  }

  const cleanedReforge: RosterReforgeConfig = {
    stage: rawStage,
    selected_anchor_ids: rawAnchors,
  };
  if (raw.jump_unlocked === false) {
    cleanedReforge.jump_unlocked = false;
  } else if (raw.jump_unlocked === true) {
    cleanedReforge.jump_unlocked = true;
  }
  if (raw.jump_stages && raw.jump_stages.length > 0) {
    cleanedReforge.jump_stages = [...raw.jump_stages];
  }
  if (rawDisabledStats.length > 0) {
    cleanedReforge.disabled_stat_node_ids = rawDisabledStats;
  }
  if (rawDisabledJumps.length > 0) {
    cleanedReforge.disabled_jump_stages = rawDisabledJumps;
  }
  if (rawExAnchors.length > 0) {
    cleanedReforge.selected_ex_anchor_ids = rawExAnchors;
  }
  return cleanedReforge;
}

/**
 * 旧「再構築ATK」手動数値入力欄を表示すべきかを判定する純粋ヘルパ。
 * 構造化 reforge を持つコンビクトでは非表示とし、非構造化キャラの後方互換入力のみ維持する。
 */
export function shouldShowLegacyReforgeAtkInput(
  convict: Pick<Convict, 'reforge'> | undefined
): boolean {
  return !convict?.reforge;
}

/**
 * 各段階（Ⅰ〜Ⅳ）の右端インライン領域に表示する深化・ジャンプバッジ一覧をデータ駆動で構築する純粋ヘルパ。
 * 到達段階（1..resolvedReforge.stage）は enabled / disabled を解決し、未到達段階（> stage）は
 * locked_stage（グレーアウト・非活性）として全段階ぶんを分類返却する。
 * 各段階内は実機の累計鋲条件順（ジャンプ → 深化）に整列する。
 */
export function getReforgeStageUnlockBadges(
  reforgeSpec: ReforgeSpec | undefined,
  resolvedReforge: ResolvedUnitReforge
): ReforgeStageUnlockSummary {
  const badgesByStage: Record<ReforgeStageNumber, ReforgeStageUnlockBadge[]> = {
    1: [],
    2: [],
    3: [],
    4: [],
  };
  const allBadges: ReforgeStageUnlockBadge[] = [];
  if (!reforgeSpec) {
    return { badgesByStage, allBadges, reachedCount: 0, disabledCount: 0 };
  }

  const statNodeByStage = new Map(resolvedReforge.statNodes.map((n) => [n.stage, n]));
  const jumpNodeByStage = new Map(resolvedReforge.jumpNodes.map((n) => [n.stage, n]));
  const sortedStages = [...reforgeSpec.stages].sort((a, b) => a.stage - b.stage);

  let jumpSeq = 0;
  let reachedCount = 0;
  let disabledCount = 0;

  for (const stageSpec of sortedStages) {
    const stageNum = stageSpec.stage;
    const isReached = resolvedReforge.stage > 0 && stageNum <= resolvedReforge.stage;
    const stageList = badgesByStage[stageNum];

    const jumpCostBonus = resolveReforgeStageJumpCostBonus(stageSpec);
    if (jumpCostBonus > 0) {
      jumpSeq += 1;
      const resolvedJump = jumpNodeByStage.get(stageNum);
      const status: ReforgeStageUnlockBadgeStatus = !isReached
        ? 'locked_stage'
        : resolvedJump?.enabled !== false
          ? 'enabled'
          : 'disabled';
      if (isReached) {
        reachedCount += 1;
        if (status === 'disabled') disabledCount += 1;
      }
      const badge: ReforgeStageUnlockBadge = {
        key: `jump:${stageNum}`,
        kind: 'jump',
        stage: stageNum,
        jumpIndex: resolvedJump?.jumpIndex ?? jumpSeq,
        costBonus: resolvedJump?.costBonus ?? jumpCostBonus,
        requiredUnlockedNodes:
          resolvedJump?.requiredUnlockedNodes ?? resolveReforgeStageJumpRequiredNodes(stageSpec),
        status,
        interactiveInEditMode: isReached,
      };
      stageList.push(badge);
      allBadges.push(badge);
    }

    const rawStats = stageSpec.stat_node?.stat_bonuses ?? stageSpec.stat_bonuses;
    const statBonuses: ReforgeStatQuad = {
      hp: rawStats.hp ?? 0,
      atk: rawStats.atk ?? 0,
      def: rawStats.def ?? 0,
      mdf: rawStats.mdf ?? 0,
    };
    const hasStatNode =
      Boolean(stageSpec.stat_node) ||
      statBonuses.hp > 0 ||
      statBonuses.atk > 0 ||
      statBonuses.def > 0 ||
      statBonuses.mdf > 0;
    if (hasStatNode) {
      const resolvedStat = statNodeByStage.get(stageNum);
      const status: ReforgeStageUnlockBadgeStatus = !isReached
        ? 'locked_stage'
        : resolvedStat?.enabled !== false
          ? 'enabled'
          : 'disabled';
      if (isReached) {
        reachedCount += 1;
        if (status === 'disabled') disabledCount += 1;
      }
      const badge: ReforgeStageUnlockBadge = {
        key: `stat:${resolvedStat?.id ?? resolveReforgeStageStatNodeId(stageSpec)}`,
        kind: 'stat',
        stage: stageNum,
        statNodeId: resolvedStat?.id ?? resolveReforgeStageStatNodeId(stageSpec),
        statBonuses: resolvedStat?.statBonuses ?? statBonuses,
        requiredUnlockedNodes:
          resolvedStat?.requiredUnlockedNodes ?? resolveReforgeStageStatRequiredNodes(stageSpec),
        status,
        interactiveInEditMode: isReached,
      };
      stageList.push(badge);
      allBadges.push(badge);
    }
  }

  return {
    badgesByStage,
    allBadges,
    reachedCount,
    disabledCount,
  };
}

/**
 * 編成 UI の EX（限突鋲地点）セクション向け選択肢一覧を構築する純粋ヘルパ。
 * 再構築未実装キャラに対しては空配列を返し、特化不一致・段階未達・コスト超過を明示判定する。
 */
export function getReforgeExAnchorOptions(
  convict: Convict | undefined,
  resolvedReforge: ResolvedUnitReforge,
  reforgeExAnchors?: ReforgeExAnchorCatalog
): ReforgeExAnchorOption[] {
  if (!convict?.reforge || !reforgeExAnchors) {
    return [];
  }
  const exList = Object.values(reforgeExAnchors).sort((a, b) => a.id.localeCompare(b.id));
  if (exList.length === 0) {
    return [];
  }
  const currentEquippedExCost = resolvedReforge.selectedExAnchors.reduce(
    (sum, ex) => sum + ex.cost,
    0
  );

  return exList.map((anchor) => {
    const selected = resolvedReforge.selectedExAnchorIdSet.has(anchor.id);
    const check = canConvictEquipReforgeExAnchor(convict, anchor, resolvedReforge.stage);
    const effectiveAddedCost = selected ? 0 : anchor.cost - currentEquippedExCost;
    const wouldExceedCost =
      !selected &&
      check.eligible &&
      resolvedReforge.usedCost + effectiveAddedCost > resolvedReforge.maxCost;
    return {
      anchor,
      selected,
      eligible: check.eligible,
      disabled: !check.eligible || wouldExceedCost,
      ineligibleReason: check.reason,
      wouldExceedCost,
      effectiveAddedCost,
      requiredStage: check.requiredStage,
      allowedTendencies: check.allowedTendencies,
    };
  });
}

function pruneSelectionToCap(
  convict: Convict,
  stage: RosterReforgeStage,
  maxCost: number,
  anchorIds: readonly string[],
  exAnchorIds: readonly string[],
  reforgeExAnchors?: ReforgeExAnchorCatalog
): { anchorIds: string[]; exAnchorIds: string[] } {
  const reforge = convict.reforge;
  if (!reforge || stage === 0) return { anchorIds: [], exAnchorIds: [] };
  const anchorById = new Map(reforge.anchors.map((a) => [a.id, a]));
  const keptAnchors: string[] = [];
  const usedGroups = new Set<string>();
  let usedCost = 0;

  for (const id of anchorIds) {
    const anchor = anchorById.get(id);
    if (!anchor) continue;
    if (anchor.min_stage > stage) continue;
    if (anchor.exclusive_group) {
      if (usedGroups.has(anchor.exclusive_group)) continue;
      usedGroups.add(anchor.exclusive_group);
    }
    if (usedCost + anchor.cost > maxCost) continue;
    usedCost += anchor.cost;
    keptAnchors.push(id);
  }

  const keptEx: string[] = [];
  if (reforgeExAnchors && exAnchorIds.length > 0) {
    for (const exId of exAnchorIds) {
      if (keptEx.length >= 1) break;
      const ex = reforgeExAnchors[exId];
      if (!ex) continue;
      if (!canConvictEquipReforgeExAnchor(convict, ex, stage).eligible) continue;
      if (usedCost + ex.cost > maxCost) continue;
      usedCost += ex.cost;
      keptEx.push(exId);
    }
  } else if (!reforgeExAnchors && exAnchorIds.length > 0) {
    // カタログ未渡し時でも既存指定を不用意に破壊しない（段階0時は上で既に空返却済み）
    keptEx.push(...exAnchorIds.slice(0, 1));
  }

  return { anchorIds: keptAnchors, exAnchorIds: keptEx };
}

function buildNormalizedReforgeConfig(
  convict: Convict,
  stage: RosterReforgeStage,
  opts: {
    jumpUnlocked?: boolean;
    disabledStatNodeIds?: readonly string[];
    disabledJumpStages?: readonly ReforgeStageNumber[];
    selectedAnchorIds: readonly string[];
    selectedExAnchorIds?: readonly string[];
  },
  reforgeExAnchors?: ReforgeExAnchorCatalog
): RosterReforgeConfig | null {
  const reforge = convict.reforge;
  if (!reforge || stage === 0) {
    return null;
  }

  const validStatNodeIds = new Set(
    resolveReforgeStatNodes(reforge, stage).map((n) => n.id)
  );
  const prunedDisabledStats = Array.from(
    new Set((opts.disabledStatNodeIds ?? []).filter((id) => validStatNodeIds.has(id)))
  );

  const validJumpStages = new Set(
    resolveReforgeJumpNodes(reforge, stage).map((n) => n.stage)
  );
  const prunedDisabledJumps = Array.from(
    new Set((opts.disabledJumpStages ?? []).filter((s) => validJumpStages.has(s)))
  ).sort((a, b) => a - b);

  const preserveLegacyJumpFalse =
    opts.jumpUnlocked === false && validJumpStages.size > 0;
  const effectiveJumpUnlocked = !preserveLegacyJumpFalse;

  const capInfo = resolveReforgeCostCap(
    reforge,
    stage,
    effectiveJumpUnlocked,
    undefined,
    prunedDisabledJumps
  );
  const pruned = pruneSelectionToCap(
    convict,
    stage,
    capInfo.maxCost,
    opts.selectedAnchorIds,
    opts.selectedExAnchorIds ?? [],
    reforgeExAnchors
  );

  const nextConfig: RosterReforgeConfig = {
    stage,
    selected_anchor_ids: pruned.anchorIds,
  };
  if (preserveLegacyJumpFalse) {
    nextConfig.jump_unlocked = false;
  }
  if (prunedDisabledStats.length > 0) {
    nextConfig.disabled_stat_node_ids = prunedDisabledStats;
  }
  if (!preserveLegacyJumpFalse && prunedDisabledJumps.length > 0) {
    nextConfig.disabled_jump_stages = prunedDisabledJumps;
  }
  if (pruned.exAnchorIds.length > 0) {
    nextConfig.selected_ex_anchor_ids = pruned.exAnchorIds;
  }
  return nextConfig;
}

export function setRosterUnitReforgeStage(
  roster: RosterFile,
  unitId: string,
  stage: RosterReforgeStage,
  convictMaster: Readonly<Record<string, Convict>>,
  reforgeExAnchors?: ReforgeExAnchorCatalog
): RosterFile {
  const convict = convictMaster[unitId];
  const entry = roster.entries.find((e) => e.convict_id === unitId);
  if (!convict?.reforge || !entry) {
    return cloneRoster(roster);
  }
  if (stage === 0) {
    return updateRosterUnitParams(roster, unitId, { reforge: null }, convictMaster);
  }
  const cur = entry.reforge;
  const nextReforge = buildNormalizedReforgeConfig(
    convict,
    stage,
    {
      jumpUnlocked: cur?.jump_unlocked === false ? false : undefined,
      disabledStatNodeIds: cur?.disabled_stat_node_ids,
      disabledJumpStages: cur?.disabled_jump_stages,
      selectedAnchorIds: cur?.selected_anchor_ids ?? [],
      selectedExAnchorIds: cur?.selected_ex_anchor_ids,
    },
    reforgeExAnchors
  );
  return updateRosterUnitParams(roster, unitId, { reforge: nextReforge }, convictMaster);
}

/**
 * 特定の深化ノード（stage_1_stat〜stage_4_stat）を個別に解放（enabled=true）／未開放（enabled=false）へ切り替える純粋ヘルパ。
 * 全解放時は disabled_stat_node_ids を省略し、クリーンな Roster YAML を維持する。
 */
export function toggleRosterReforgeStatNode(
  roster: RosterFile,
  unitId: string,
  statNodeId: string,
  enabled: boolean,
  convictMaster: Readonly<Record<string, Convict>>,
  reforgeExAnchors?: ReforgeExAnchorCatalog
): RosterFile {
  const convict = convictMaster[unitId];
  const entry = roster.entries.find((e) => e.convict_id === unitId);
  if (!convict?.reforge || !entry?.reforge || entry.reforge.stage === 0) {
    return cloneRoster(roster);
  }
  const stage = entry.reforge.stage;
  const curDisabled = new Set(entry.reforge.disabled_stat_node_ids ?? []);
  if (enabled) {
    curDisabled.delete(statNodeId);
  } else {
    curDisabled.add(statNodeId);
  }
  const nextReforge = buildNormalizedReforgeConfig(
    convict,
    stage,
    {
      jumpUnlocked: entry.reforge.jump_unlocked === false ? false : undefined,
      disabledStatNodeIds: Array.from(curDisabled),
      disabledJumpStages: entry.reforge.disabled_jump_stages,
      selectedAnchorIds: entry.reforge.selected_anchor_ids,
      selectedExAnchorIds: entry.reforge.selected_ex_anchor_ids,
    },
    reforgeExAnchors
  );
  return updateRosterUnitParams(roster, unitId, { reforge: nextReforge }, convictMaster);
}

/**
 * 特定のジャンプ段階（3 / 4）を個別に解放（enabled=true）／未開放（enabled=false）へ切り替える純粋ヘルパ。
 * 上限縮小時は超過する通常アンカー・EX を安全に剪定し、全解放時は disabled_jump_stages を省略する。
 */
export function toggleRosterReforgeJumpStage(
  roster: RosterFile,
  unitId: string,
  jumpStage: ReforgeStageNumber,
  enabled: boolean,
  convictMaster: Readonly<Record<string, Convict>>,
  reforgeExAnchors?: ReforgeExAnchorCatalog
): RosterFile {
  const convict = convictMaster[unitId];
  const entry = roster.entries.find((e) => e.convict_id === unitId);
  if (!convict?.reforge || !entry?.reforge || entry.reforge.stage === 0) {
    return cloneRoster(roster);
  }
  const stage = entry.reforge.stage;
  const currentNodes = resolveReforgeJumpNodes(convict.reforge, stage, entry.reforge);
  if (!currentNodes.some((n) => n.stage === jumpStage)) {
    return cloneRoster(roster);
  }

  const nextDisabled = new Set<ReforgeStageNumber>(
    currentNodes.filter((n) => !n.enabled).map((n) => n.stage)
  );
  if (enabled) {
    nextDisabled.delete(jumpStage);
  } else {
    nextDisabled.add(jumpStage);
  }

  const nextReforge = buildNormalizedReforgeConfig(
    convict,
    stage,
    {
      disabledStatNodeIds: entry.reforge.disabled_stat_node_ids,
      disabledJumpStages: Array.from(nextDisabled),
      selectedAnchorIds: entry.reforge.selected_anchor_ids,
      selectedExAnchorIds: entry.reforge.selected_ex_anchor_ids,
    },
    reforgeExAnchors
  );
  return updateRosterUnitParams(roster, unitId, { reforge: nextReforge }, convictMaster);
}

/**
 * 後方互換ヘルパ：到達段階以下の全ジャンプを一括で解放／未開放へ切り替える。
 */
export function toggleRosterUnitReforgeJump(
  roster: RosterFile,
  unitId: string,
  jumpUnlocked: boolean,
  convictMaster: Readonly<Record<string, Convict>>,
  reforgeExAnchors?: ReforgeExAnchorCatalog
): RosterFile {
  const convict = convictMaster[unitId];
  const entry = roster.entries.find((e) => e.convict_id === unitId);
  if (!convict?.reforge || !entry?.reforge || entry.reforge.stage === 0) {
    return cloneRoster(roster);
  }
  const stage = entry.reforge.stage;
  const allJumpStages = resolveReforgeJumpNodes(convict.reforge, stage).map((n) => n.stage);
  const nextReforge = buildNormalizedReforgeConfig(
    convict,
    stage,
    {
      disabledStatNodeIds: entry.reforge.disabled_stat_node_ids,
      disabledJumpStages: jumpUnlocked ? [] : allJumpStages,
      selectedAnchorIds: entry.reforge.selected_anchor_ids,
      selectedExAnchorIds: entry.reforge.selected_ex_anchor_ids,
    },
    reforgeExAnchors
  );
  return updateRosterUnitParams(roster, unitId, { reforge: nextReforge }, convictMaster);
}

/**
 * 汎用 EX（限突鋲地点）の装備・解除を行う純粋ヘルパ（最大 1 枠・再構築実装済み＆特化一致＆コスト上限を厳格検証）。
 */
export function setRosterReforgeExAnchor(
  roster: RosterFile,
  unitId: string,
  exAnchorId: string | null,
  convictMaster: Readonly<Record<string, Convict>>,
  reforgeExAnchors?: ReforgeExAnchorCatalog
): SetReforgeExAnchorResult {
  const entry = roster.entries.find((e) => e.convict_id === unitId);
  if (!entry) {
    return { roster: cloneRoster(roster), changed: false, reason: 'unknown_unit' };
  }
  const convict = convictMaster[unitId];
  if (!convict?.reforge) {
    return { roster: cloneRoster(roster), changed: false, reason: 'unsupported' };
  }
  const cur = entry.reforge;
  const stage = cur?.stage ?? 0;
  if (exAnchorId === null) {
    if (!cur || !cur.selected_ex_anchor_ids || cur.selected_ex_anchor_ids.length === 0) {
      return { roster: cloneRoster(roster), changed: false, reason: 'cleared' };
    }
    const nextReforge = buildNormalizedReforgeConfig(
      convict,
      stage,
      {
        jumpUnlocked: cur.jump_unlocked === false ? false : undefined,
        disabledStatNodeIds: cur.disabled_stat_node_ids,
        disabledJumpStages: cur.disabled_jump_stages,
        selectedAnchorIds: cur.selected_anchor_ids,
        selectedExAnchorIds: [],
      },
      reforgeExAnchors
    );
    return {
      roster: updateRosterUnitParams(roster, unitId, { reforge: nextReforge }, convictMaster),
      changed: true,
      reason: 'cleared',
    };
  }

  const exAnchor = reforgeExAnchors?.[exAnchorId];
  if (!exAnchor) {
    return { roster: cloneRoster(roster), changed: false, reason: 'unknown_ex' };
  }
  if (stage === 0 || exAnchor.min_stage > stage) {
    return { roster: cloneRoster(roster), changed: false, reason: 'stage_locked' };
  }
  const eligibility = canConvictEquipReforgeExAnchor(convict, exAnchor, stage);
  if (!eligibility.eligible) {
    return {
      roster: cloneRoster(roster),
      changed: false,
      reason:
        eligibility.reason === 'tendency_mismatch'
          ? 'tendency_mismatch'
          : eligibility.reason === 'stage_locked'
            ? 'stage_locked'
            : 'unsupported',
    };
  }

  const resolved = resolveUnitReforge(convict, entry, reforgeExAnchors);
  const normalUsedCost = resolved.selectedAnchors.reduce((sum, a) => sum + a.cost, 0);
  if (normalUsedCost + exAnchor.cost > resolved.maxCost) {
    return { roster: cloneRoster(roster), changed: false, reason: 'cost_exceeded' };
  }

  const nextReforge = buildNormalizedReforgeConfig(
    convict,
    stage,
    {
      jumpUnlocked: cur?.jump_unlocked === false ? false : undefined,
      disabledStatNodeIds: cur?.disabled_stat_node_ids,
      disabledJumpStages: cur?.disabled_jump_stages,
      selectedAnchorIds: cur?.selected_anchor_ids ?? [],
      selectedExAnchorIds: [exAnchorId],
    },
    reforgeExAnchors
  );
  return {
    roster: updateRosterUnitParams(roster, unitId, { reforge: nextReforge }, convictMaster),
    changed: true,
    reason: 'selected',
  };
}

export function toggleRosterUnitReforgeAnchor(
  roster: RosterFile,
  unitId: string,
  anchorId: string,
  convictMaster: Readonly<Record<string, Convict>>,
  reforgeExAnchors?: ReforgeExAnchorCatalog
): ToggleReforgeAnchorResult {
  const entry = roster.entries.find((e) => e.convict_id === unitId);
  if (!entry) {
    return { roster: cloneRoster(roster), changed: false, reason: 'unknown_unit' };
  }
  const convict = convictMaster[unitId];
  if (!convict?.reforge) {
    return { roster: cloneRoster(roster), changed: false, reason: 'unsupported' };
  }
  const targetAnchor = convict.reforge.anchors.find((a) => a.id === anchorId);
  if (!targetAnchor) {
    return { roster: cloneRoster(roster), changed: false, reason: 'unknown_anchor' };
  }

  const resolved = resolveUnitReforge(convict, entry, reforgeExAnchors);
  if (resolved.stage === 0 || targetAnchor.min_stage > resolved.stage) {
    return { roster: cloneRoster(roster), changed: false, reason: 'stage_locked' };
  }

  const cur = entry.reforge;
  const currentIds = [...(cur?.selected_anchor_ids ?? [])];
  if (currentIds.includes(anchorId)) {
    const nextIds = currentIds.filter((id) => id !== anchorId);
    const nextReforge = buildNormalizedReforgeConfig(
      convict,
      resolved.stage,
      {
        jumpUnlocked: cur?.jump_unlocked === false ? false : undefined,
        disabledStatNodeIds: cur?.disabled_stat_node_ids,
        disabledJumpStages: cur?.disabled_jump_stages,
        selectedAnchorIds: nextIds,
        selectedExAnchorIds: cur?.selected_ex_anchor_ids,
      },
      reforgeExAnchors
    );
    const nextRoster = updateRosterUnitParams(
      roster,
      unitId,
      { reforge: nextReforge },
      convictMaster
    );
    return { roster: nextRoster, changed: true, reason: 'deselected' };
  }

  const anchorById = new Map(convict.reforge.anchors.map((a) => [a.id, a]));
  let replacedAnchorId: string | undefined;
  let filteredIds = currentIds;
  if (targetAnchor.exclusive_group) {
    const conflict = currentIds.find(
      (id) => anchorById.get(id)?.exclusive_group === targetAnchor.exclusive_group
    );
    if (conflict) {
      replacedAnchorId = conflict;
      filteredIds = currentIds.filter((id) => id !== conflict);
    }
  }

  const exUsedCost = resolved.selectedExAnchors.reduce((sum, ex) => sum + ex.cost, 0);
  let nextUsedCost = targetAnchor.cost + exUsedCost;
  for (const id of filteredIds) {
    nextUsedCost += anchorById.get(id)?.cost ?? 0;
  }
  if (nextUsedCost > resolved.maxCost) {
    return { roster: cloneRoster(roster), changed: false, reason: 'cost_exceeded' };
  }

  const nextIds = [...filteredIds, anchorId];
  const nextReforge = buildNormalizedReforgeConfig(
    convict,
    resolved.stage,
    {
      jumpUnlocked: cur?.jump_unlocked === false ? false : undefined,
      disabledStatNodeIds: cur?.disabled_stat_node_ids,
      disabledJumpStages: cur?.disabled_jump_stages,
      selectedAnchorIds: nextIds,
      selectedExAnchorIds: cur?.selected_ex_anchor_ids,
    },
    reforgeExAnchors
  );
  const nextRoster = updateRosterUnitParams(
    roster,
    unitId,
    { reforge: nextReforge },
    convictMaster
  );
  return {
    roster: nextRoster,
    changed: true,
    reason: replacedAnchorId ? 'switched_exclusive' : 'selected',
    replacedAnchorId,
  };
}

// ---- 5. ラウンドトリップ保証 Roster YAML シリアライザ ----

export function serializeRosterToYaml(
  roster: RosterFile,
  convictMaster?: Readonly<Record<string, Convict>>
): string {
  const cleaned = cleanRoster(roster);
  const payload: Record<string, unknown> = {
    id: cleaned.id,
    name: cleaned.name,
  };

  if (cleaned.description !== undefined) {
    payload.description = cleaned.description;
  }
  if (cleaned.chief_potestas !== undefined) {
    payload.chief_potestas = cleaned.chief_potestas;
  }

  payload.entries = cleaned.entries.map((entry) => {
    const row: Record<string, unknown> = {
      convict_id: entry.convict_id,
    };
    // 自前プール（'self' または未指定）時は出力を省略し既存 YAML 互換を維持、助戦時のみ出力
    if (isAssistRosterUnit(entry)) {
      row.owner_id = resolveRosterUnitOwnerId(entry);
    }
    row.level = entry.level;
    if (entry.overflow_level !== undefined && entry.overflow_level > 0) {
      row.overflow_level = entry.overflow_level;
    }
    if (entry.reforge_atk_bonus !== undefined && entry.reforge_atk_bonus > 0) {
      row.reforge_atk_bonus = entry.reforge_atk_bonus;
    }
    row.shackle = entry.shackle;
    // 新仕様：公開 Roster YAML 書き出し時は新しい compliance_pct を出力する
    // （ただし旧 compliance_atk_bonus / compliance_atk のみを持つ未変更の旧データはその互換値を保持）
    if (entry.compliance_pct !== undefined) {
      row.compliance_pct = entry.compliance_pct;
    } else if (entry.compliance_atk_bonus !== undefined && entry.compliance_atk_bonus > 0) {
      row.compliance_atk_bonus = entry.compliance_atk_bonus;
    } else if (entry.compliance_atk !== undefined && entry.compliance_atk > 0) {
      row.compliance_atk = entry.compliance_atk;
    } else if (entry.compliance !== undefined) {
      row.compliance_pct = entry.compliance;
    } else {
      row.compliance_pct = getConvictComplianceMaxPct(convictMaster?.[entry.convict_id]);
    }
    row.ecb_level = entry.ecb_level;
    row.skills = [...entry.skills];
    if (entry.reconstructions.length > 0) {
      row.reconstructions = [...entry.reconstructions];
    }
    if (
      entry.reforge &&
      (entry.reforge.stage > 0 ||
        entry.reforge.selected_anchor_ids.length > 0 ||
        (entry.reforge.selected_ex_anchor_ids?.length ?? 0) > 0)
    ) {
      const rfRow: Record<string, unknown> = {
        stage: entry.reforge.stage,
      };
      if (entry.reforge.jump_unlocked === false) {
        rfRow.jump_unlocked = false;
      } else if (entry.reforge.jump_unlocked === true) {
        rfRow.jump_unlocked = true;
      }
      if (entry.reforge.jump_stages && entry.reforge.jump_stages.length > 0) {
        rfRow.jump_stages = [...entry.reforge.jump_stages];
      }
      if (
        entry.reforge.disabled_stat_node_ids &&
        entry.reforge.disabled_stat_node_ids.length > 0
      ) {
        rfRow.disabled_stat_node_ids = [...entry.reforge.disabled_stat_node_ids];
      }
      if (
        entry.reforge.disabled_jump_stages &&
        entry.reforge.disabled_jump_stages.length > 0
      ) {
        rfRow.disabled_jump_stages = [...entry.reforge.disabled_jump_stages];
      }
      rfRow.selected_anchor_ids = [...entry.reforge.selected_anchor_ids];
      if (
        entry.reforge.selected_ex_anchor_ids &&
        entry.reforge.selected_ex_anchor_ids.length > 0
      ) {
        rfRow.selected_ex_anchor_ids = [...entry.reforge.selected_ex_anchor_ids];
      }
      row.reforge = rfRow;
    }
    if (entry.crimebrands.length > 0) {
      row.crimebrands = [...entry.crimebrands];
    }
    if (entry.stat_override) {
      row.stat_override = { ...entry.stat_override };
    }
    return row;
  });

  return yaml.dump(payload, {
    schema: yaml.CORE_SCHEMA,
    lineWidth: 120,
    noRefs: true,
    sortKeys: false,
  });
}
