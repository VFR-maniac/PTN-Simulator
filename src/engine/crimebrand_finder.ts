// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

// 最適刻印ファインダー純粋探索エンジン（React / DOM 非依存）。
// 3枠 I/II/III の合法パズル組み合わせ生成（組み合わせ爆発防止の決定論的事前枝刈り・現行装備含有保証）、
// 選択ヒット単発／現行チャート全体評価、装備本人／チーム全体／指定アタッカー貢献評価、
// および補助系参考刻印抽出を一元提供する。

import {
  DEFAULT_LOCALE,
  resolveLocalizedText,
  translate,
  type Locale,
} from '../i18n/index.ts';
import {
  getStructuredCrimebrandTriggers,
  resolveRosterUnitOwnerId,
  usesStandardEnergy,
  type AssumedActionRequirement,
  type ChartFile,
  type Convict,
  type Crimebrand,
  type CrimebrandTriggerActorFilter,
  type CrimebrandTriggerEvent,
  type CrimebrandTriggerSpec,
  type CrimebrandTriggerTargetScope,
  type CritEvalMode,
  type CritMode,
  type DamageBreakdown,
  type EffectAtom,
  type GameDataset,
  type LocalizedText,
  type ModifierSpec,
  type Rarity,
  type RosterFile,
} from '../schema/index.ts';
import {
  DEFAULT_CRIT_EVAL_MODE,
  evaluateDamageBreakdown,
  isCoreBreakCondition,
  type AssumedConditionFlags,
  type AssumedTriggerModifierInput,
  type DamageEvalOptions,
  type PeriodicDotEvalContext,
} from './breakdown.ts';
import {
  summarizeCritProbabilities,
  type CritProbabilityHitInput,
  type CritProbabilitySummary,
} from './damage_ledger.ts';
import { getStateAt, type BattleSnapshot } from './state.ts';
import { compareEventOrder, roundTo } from './time.ts';
import {
  buildTimeline,
  checkRequires,
  type SimulationTimeline,
  type TimelineEvent,
} from './timeline.ts';

export type { AssumedActionRequirement };

export type CrimebrandMaster = Crimebrand;
export type CrimebrandSlot = 1 | 2 | 3;
export type CrimebrandFinderMode = 'single_hit' | 'chart_total';
export type CrimebrandFinderScope = 'self' | 'team_total' | 'target_ally';
export type CrimebrandFinderScoreMetric = 'multiplier' | 'estimated_damage';
export type CrimebrandCoreBreakDependency = 'core_break_only' | 'hybrid' | 'none';
export type CrimebrandDamageAffinity = 'physical_only' | 'magic_only' | 'true_only' | 'universal';
export type CrimebrandDamageTypeFilter = 'all' | 'physical' | 'magic' | 'true';

export interface CrimebrandLoadout {
  crimebrandIds: string[];
  occupiedSlots: CrimebrandSlot[];
  key: string;
  isBaseline: boolean;
}

export interface GenerateLoadoutsOptions {
  baselineIds?: readonly string[];
  excludeCrimebrandIds?: ReadonlySet<string>;
  allowedRarities?: readonly Rarity[];
  maxLoadouts?: number;
  scorer?: (cb: Crimebrand) => number;
}

export interface GenerateLoadoutsResult {
  loadouts: CrimebrandLoadout[];
  totalLegalEstimate: number;
  evaluatedCount: number;
  wasPruned: boolean;
}

export interface CrimebrandFinderHitTarget {
  enemyId: string;
  absF: number;
  subF?: number;
  casterId?: string;
  actionId?: string;
  commandId?: string;
  stepIndex?: number;
  maxPriority?: number;
}

export interface CrimebrandFinderOptions {
  dataset: GameDataset;
  roster: RosterFile;
  chart: ChartFile;
  locale?: Locale;
  unitId: string;
  mode: CrimebrandFinderMode;
  evaluationScope: CrimebrandFinderScope;
  targetAllyId?: string;
  hitTarget?: CrimebrandFinderHitTarget;
  excludeOtherAlliesEquipped?: boolean;
  enforceCopyLimit?: boolean;
  excludeCrimebrandIds?: ReadonlySet<string>;
  allowedRarities?: readonly Rarity[];
  topN?: number;
  maxLoadouts?: number;
  /** 評価指標（既定 'multiplier' で既存互換。'estimated_damage' で推定実ダメージ基準評価） */
  scoreMetric?: CrimebrandFinderScoreMetric;
  /** 刻印部位ステ（slot_stats）を合算するか（scoreMetric === 'estimated_damage' 時は既定 true） */
  includeCrimebrandSlotStats?: boolean;
  /** 仮想敵 DEF オーバーライド */
  enemyDefOverride?: number | null;
  /** 仮想敵 MDF オーバーライド */
  enemyMdfOverride?: number | null;
  /** 未発火の条件付き刻印（移動・配置・権能等）を 1 回発動仮定で評価するか（エンジン API 既定 false） */
  assumeConditionalTriggers?: boolean;
  /** 0 コア速攻モード：コア破壊専用刻印を除外し、複合刻印は非ブレイク効果のみで評価する（既定 false） */
  excludeCoreBreakEffects?: boolean;
  /** 4 属性ダメージフィルタ（既定 'all'：事前枝刈りの前段階で他属性専用刻印を除外） */
  damageTypeFilter?: CrimebrandDamageTypeFilter;
  /** クリティカル評価モード（既定 'expected'） */
  critMode?: CritEvalMode;
  /** 全クリモード時の最低全クリ達成確率フィルタ（0..1、既定 0＝足切りなし） */
  minAllCritProbability?: number;
  /** 内部テストフィクスチャ互換用：リソース不足不発の事前解決を省略する場合のみ true（既定 false） */
  skipResourceFizzle?: boolean;
}

export interface CrimebrandCopyLimitConflict {
  crimebrandId: string;
  holderUnitIds: string[];
}

export interface CrimebrandAssumedDetail {
  crimebrandId: string;
  requirements: AssumedActionRequirement[];
}

export interface CrimebrandConditionalPotential {
  crimebrandId: string;
  requiredActions: AssumedActionRequirement[];
  potentialDeltaPct: number;
  reason: LocalizedText;
  copyLimitHolders?: string[];
}

export interface CrimebrandFinderCandidate {
  rank: number;
  crimebrandIds: string[];
  occupiedSlots: CrimebrandSlot[];
  /** 増分ゼロ余り枠として代表集約された空きスロット一覧（例: [3]） */
  freeSlots?: CrimebrandSlot[];
  score: number;
  multiplierScore?: number;
  estimatedDamage?: number | null;
  deltaScore: number;
  deltaPct: number | null;
  isCurrent: boolean;
  activeHighlights: string[];
  inactiveReasons: string[];
  roleTags: string[];
  copyLimitConflicts?: CrimebrandCopyLimitConflict[];
  isCopyLimitBlocked?: boolean;
  availableRank?: number | null;
  /** 発動仮定 ON で実際にスコアへ寄与した仮定条件・トリガーの要アクション種別 */
  assumedRequirements?: AssumedActionRequirement[];
  /** どの刻印がどの要アクションに依存しているかの明細 */
  assumedDetails?: CrimebrandAssumedDetail[];
  /** 全クリ達成確率（0..1） */
  allCritProbability: number;
  /** 全クリ目安試行回数（allCritProbability > 0 ? 1 / allCritProbability : null） */
  expectedAllCritAttempts: number | null;
  /** 非確定ヒット全外れ確率（0..1） */
  allMissProbability: number;
  /** クリ可能ヒット中の最小クリ率（クリ可能ヒット 0 件なら null） */
  minHitCritRate: number | null;
  /** 詳細なクリティカル確率サマリ */
  critSummary?: CritProbabilitySummary;
}

export interface CrimebrandFinderBaseline {
  crimebrandIds: string[];
  occupiedSlots: CrimebrandSlot[];
  score: number;
  multiplierScore?: number;
  estimatedDamage?: number | null;
  activeHighlights: string[];
  inactiveReasons: string[];
  roleTags: string[];
  allCritProbability: number;
  expectedAllCritAttempts: number | null;
  allMissProbability: number;
  minHitCritRate: number | null;
  critSummary?: CritProbabilitySummary;
}

export interface CrimebrandUtilityReference {
  crimebrandId: string;
  slots: CrimebrandSlot[];
  roleTags: string[];
  slotCompatibilityNote: string;
  isCurrentlyEquipped: boolean;
  suggestedLoadoutIds: string[];
  copyLimitHolders?: string[];
}

export interface CrimebrandFinderMeta {
  evaluatedLoadouts: number;
  totalLegalEstimate: number;
  wasPruned: boolean;
  elapsedMs: number;
  evaluatedHitCount: number;
  fullSimCount?: number;
  fastPathCount?: number;
  excludedUnownedCount?: number;
  excludedCopyLimitCount?: number;
  copyLimitBlockedCandidateCount?: number;
  excludedCoreBreakCount?: number;
  excludedDamageTypeCount?: number;
  excludedByMinAllCritProbCount?: number;
}

export interface CrimebrandFinderResult {
  unitId: string;
  mode: CrimebrandFinderMode;
  evaluationScope: CrimebrandFinderScope;
  targetAllyId: string | null;
  scoreMetric?: CrimebrandFinderScoreMetric;
  includeCrimebrandSlotStats?: boolean;
  assumeConditionalTriggers?: boolean;
  excludeCoreBreakEffects?: boolean;
  damageTypeFilter?: CrimebrandDamageTypeFilter;
  critMode?: CritEvalMode;
  minAllCritProbability?: number;
  /** 全候補が足切り等で除外された場合の明示的な理由メッセージ */
  emptyReason?: string;
  baseline: CrimebrandFinderBaseline;
  rankings: CrimebrandFinderCandidate[];
  utilityReferences: CrimebrandUtilityReference[];
  /** 発動仮定 OFF 時に「アクション追加で伸びる未発火有力刻印」を案内する参考枠（最大 6 件） */
  conditionalPotentials?: CrimebrandConditionalPotential[];
  meta: CrimebrandFinderMeta;
}

export const DEFAULT_MAX_LOADOUTS = 400;
export const DEFAULT_TOP_N = 12;
const MAX_BLOCKED_RANKING_CANDIDATES = 6;
const MAX_UTILITY_REFERENCES = 8;
const MAX_BLOCKED_UTILITY_REFERENCES = 4;
const MAX_CONDITIONAL_POTENTIALS = 6;
const ASSUMED_REQUIREMENT_ORDER: readonly AssumedActionRequirement[] = [
  'move',
  'front_tile',
  'reposition',
  'potestas',
  'ult',
  'core_break',
  'enemy_defeat',
];

const DAMAGE_BUCKETS = new Set<string>([
  'dmg_up',
  'atk_pct',
  'dmg_taken_up',
  'elemental_vuln',
  'skill_scale',
  'independent_mul',
  'crit_rate',
  'crit_dmg',
  'normal_dmg',
  'ult_dmg',
  'penetration',
  'def_down_pct',
  'mdf_down_pct',
  'phys_pen_pct',
  'magic_pen_pct',
  'def_pen_flat',
  'mdf_pen_flat',
  'atk_flat',
]);

const DEBUFF_BUCKETS = new Set<string>([
  'dmg_taken_up',
  'elemental_vuln',
  'def_shred',
  'res_shred',
  'def_down_pct',
  'mdf_down_pct',
  'def_pen_flat',
  'mdf_pen_flat',
]);

const STAT_SHRED_PEN_BUCKETS = new Set<string>([
  'def_down_pct',
  'mdf_down_pct',
  'phys_pen_pct',
  'magic_pen_pct',
  'def_pen_flat',
  'mdf_pen_flat',
  'atk_flat',
]);

const BEARER_STAT_SYNERGY_BUCKETS = new Set<string>([
  'mdf_flat',
  'mdf_pct',
  'def_flat',
  'def_pct',
]);

const FLAT_STAT_BUCKETS = new Set<string>([
  'def_pen_flat',
  'mdf_pen_flat',
  'atk_flat',
  'def_flat',
  'mdf_flat',
]);

const UTILITY_ROLE_TAGS = new Set<string>(['energy', 'core_break', 'summon']);

const PHYSICAL_AFFINITY_BUCKETS = new Set<string>([
  'def_down_pct',
  'phys_pen_pct',
  'def_pen_flat',
  'def_shred',
]);

const MAGIC_AFFINITY_BUCKETS = new Set<string>([
  'mdf_down_pct',
  'magic_pen_pct',
  'mdf_pen_flat',
  'res_shred',
  'elemental_dmg_up',
  'elemental_vuln',
]);

function nowMs(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

function collectLocalizedStrings(text: LocalizedText | undefined): string[] {
  if (!text) return [];
  if (typeof text === 'string') return [text];
  return Object.values(text).filter((v): v is string => typeof v === 'string');
}

export function normalizeCrimebrandSlots(slots: readonly number[] | undefined): CrimebrandSlot[] {
  if (!slots || slots.length === 0) {
    return [1, 2, 3];
  }
  const unique = new Set<CrimebrandSlot>();
  for (const s of slots) {
    if (s === 1 || s === 2 || s === 3) {
      unique.add(s);
    }
  }
  return unique.size > 0 ? Array.from(unique).sort((a, b) => a - b) : [1, 2, 3];
}

function slotsToMask(slots: readonly CrimebrandSlot[]): number {
  let mask = 0;
  for (const s of slots) {
    mask |= 1 << (s - 1);
  }
  return mask;
}

function maskToSlots(mask: number): CrimebrandSlot[] {
  const out: CrimebrandSlot[] = [];
  if (mask & 1) out.push(1);
  if (mask & 2) out.push(2);
  if (mask & 4) out.push(3);
  return out;
}

function formatSlotsRoman(slots: readonly CrimebrandSlot[]): string {
  return slots.map((s) => (s === 1 ? 'I' : s === 2 ? 'II' : 'III')).join('/');
}

function formatSignedPct(rawValue: number): string {
  const pct = roundTo(rawValue * 100, 1);
  const sign = pct >= 0 ? '+' : '';
  return `${sign}${pct.toFixed(1)}%`;
}

function formatHighlightValue(
  bucketId: string,
  rawValue: number,
  locale: Locale,
  effectiveScope?: ModifierSpec['scope']
): string {
  if (bucketId === 'def_down_pct') {
    const pct = roundTo(Math.abs(rawValue) * 100, 1);
    return locale === 'ja' ? `敵DEF -${pct.toFixed(1)}%` : `Enemy DEF -${pct.toFixed(1)}%`;
  }
  if (bucketId === 'mdf_down_pct') {
    const pct = roundTo(Math.abs(rawValue) * 100, 1);
    return locale === 'ja' ? `敵MDF -${pct.toFixed(1)}%` : `Enemy MDF -${pct.toFixed(1)}%`;
  }
  if (bucketId === 'phys_pen_pct') {
    const pct = roundTo(rawValue * 100, 1);
    return locale === 'ja' ? `物理貫通 +${pct.toFixed(1)}%` : `Phys Pen +${pct.toFixed(1)}%`;
  }
  if (bucketId === 'magic_pen_pct') {
    const pct = roundTo(rawValue * 100, 1);
    return locale === 'ja' ? `魔法貫通 +${pct.toFixed(1)}%` : `Magic Pen +${pct.toFixed(1)}%`;
  }
  if (bucketId === 'def_pen_flat') {
    const val = roundTo(rawValue, 1);
    if (effectiveScope === 'enemy' || effectiveScope === 'all_enemies') {
      return locale === 'ja' ? `敵DEF -${val}` : `Enemy DEF -${val}`;
    }
    return locale === 'ja' ? `物理貫通 +${val}` : `Phys Pen +${val}`;
  }
  if (bucketId === 'mdf_pen_flat') {
    const val = roundTo(rawValue, 1);
    if (effectiveScope === 'enemy' || effectiveScope === 'all_enemies') {
      return locale === 'ja' ? `敵MDF -${val}` : `Enemy MDF -${val}`;
    }
    return locale === 'ja' ? `魔法貫通 +${val}` : `Magic Pen +${val}`;
  }
  if (bucketId === 'atk_flat') {
    const val = roundTo(rawValue, 1);
    return `ATK ${val >= 0 ? '+' : ''}${val}`;
  }
  if (bucketId === 'mdf_flat') {
    const val = roundTo(rawValue, 1);
    return `MDF ${val >= 0 ? '+' : ''}${val}`;
  }
  if (bucketId === 'def_flat') {
    const val = roundTo(rawValue, 1);
    return `DEF ${val >= 0 ? '+' : ''}${val}`;
  }
  if (bucketId === 'crit_rate') {
    const pct = roundTo(rawValue * 100, 1);
    const sign = pct >= 0 ? '+' : '';
    return locale === 'ja' ? `クリ率 ${sign}${pct.toFixed(1)}%` : `Crit Rate ${sign}${pct.toFixed(1)}%`;
  }
  if (bucketId === 'crit_dmg') {
    const pct = roundTo(rawValue * 100, 1);
    const sign = pct >= 0 ? '+' : '';
    return locale === 'ja' ? `クリダメ ${sign}${pct.toFixed(1)}%` : `Crit DMG ${sign}${pct.toFixed(1)}%`;
  }
  return formatSignedPct(rawValue);
}

function triggerTargetScopeToModifierScope(
  scope: CrimebrandTriggerTargetScope
): ModifierSpec['scope'] {
  switch (scope) {
    case 'self':
      return 'self';
    case 'team':
      return 'team';
    case 'other_allies':
    case 'other_allies_3x3':
      return 'other_allies';
    case 'enemies_all':
      return 'all_enemies';
    case 'trigger_target':
      return 'enemy';
  }
}

function collectAllCrimebrandModifiersWithScope(
  cb: Crimebrand
): Array<{ mod: ModifierSpec; effectiveScope: ModifierSpec['scope']; maxStacks: number; fromStructuredTrigger: boolean }> {
  const out: Array<{
    mod: ModifierSpec;
    effectiveScope: ModifierSpec['scope'];
    maxStacks: number;
    fromStructuredTrigger: boolean;
  }> = [];
  const cbDefaultScope = cb.scope ?? 'self';

  for (const mod of cb.modifiers) {
    const effectiveScope =
      mod.scope === 'self' && cbDefaultScope !== 'self' ? cbDefaultScope : mod.scope;
    out.push({
      mod,
      effectiveScope,
      maxStacks: mod.stack?.max ?? 1,
      fromStructuredTrigger: false,
    });
  }

  for (const trig of getStructuredCrimebrandTriggers(cb)) {
    const trigScope = triggerTargetScopeToModifierScope(trig.target_scope);
    for (const mod of trig.modifiers) {
      out.push({
        mod,
        effectiveScope: trigScope,
        maxStacks: mod.stack?.max ?? trig.max_stacks ?? 1,
        fromStructuredTrigger: true,
      });
    }
  }

  return out;
}

// 中立タイムライン上に存在する一次イベントの有無（未発火トリガーのフル再シムを安全スキップするために事前集計）
export interface ChartEventPresence {
  hasPotestas: boolean;
  hasUltAnyAlly: boolean;
  hasUltByBearer: boolean;
  hasCoreBreakAny: boolean;
  hasCoreBreakByBearer: boolean;
  hasMoveAnyAlly: boolean;
  hasMoveByBearer: boolean;
  hasEnemyDefeat: boolean;
  hasDamageAnyAlly: boolean;
  hasDamageByBearer: boolean;
  hasNormalAttackAnyAlly: boolean;
  hasNormalAttackByBearer: boolean;
}

function collectChartEventPresence(
  sim: SimulationTimeline,
  unitId: string
): ChartEventPresence {
  let hasPotestas = false;
  let hasUltAnyAlly = false;
  let hasUltByBearer = false;
  let hasCoreBreakAny = false;
  let hasCoreBreakByBearer = false;
  let hasMoveAnyAlly = false;
  let hasMoveByBearer = false;
  let hasEnemyDefeat = false;
  let hasDamageAnyAlly = false;
  let hasDamageByBearer = false;
  let hasNormalAttackAnyAlly = false;
  let hasNormalAttackByBearer = false;

  for (const ev of sim.events) {
    if (ev.kind === 'command_input') {
      if (ev.command.actor === 'chief') {
        hasPotestas = true;
      } else if (ev.actionCategory === 'ult') {
        hasUltAnyAlly = true;
        if (ev.command.actor === unitId) {
          hasUltByBearer = true;
        }
      }
    } else if (ev.kind === 'unit_move' && !ev.summonId) {
      hasMoveAnyAlly = true;
      if (ev.actor === unitId) {
        hasMoveByBearer = true;
      }
    } else if (ev.kind === 'enemy_defeat') {
      hasEnemyDefeat = true;
    } else if (ev.kind === 'core_break_start') {
      hasCoreBreakAny = true;
      if (ev.sourceActor === unitId) {
        hasCoreBreakByBearer = true;
      }
    } else if (ev.kind === 'effect_hit' && ev.effect.type === 'dmg' && ev.targetEnemyIds.length > 0) {
      hasDamageAnyAlly = true;
      if (ev.actor === unitId) {
        hasDamageByBearer = true;
      }
      if (ev.actionCategory === 'normal' && !ev.isPeriodicDot) {
        hasNormalAttackAnyAlly = true;
        if (ev.actor === unitId) {
          hasNormalAttackByBearer = true;
        }
      }
    }
  }

  return {
    hasPotestas,
    hasUltAnyAlly,
    hasUltByBearer,
    hasCoreBreakAny,
    hasCoreBreakByBearer,
    hasMoveAnyAlly,
    hasMoveByBearer,
    hasEnemyDefeat,
    hasDamageAnyAlly,
    hasDamageByBearer,
    hasNormalAttackAnyAlly,
    hasNormalAttackByBearer,
  };
}

function defaultTriggerActorFilter(event: CrimebrandTriggerEvent): CrimebrandTriggerActorFilter {
  switch (event) {
    case 'on_potestas':
      return 'chief';
    case 'on_enemy_defeat':
      return 'any';
    case 'on_ult':
    case 'on_core_break':
    case 'on_move':
    case 'on_damage_dealt':
    case 'on_normal_attack':
      return 'bearer';
  }
}

function canStructuredTriggerFireInChart(
  trig: CrimebrandTriggerSpec,
  presence: ChartEventPresence
): boolean {
  const actorFilter = trig.actor_filter ?? defaultTriggerActorFilter(trig.event);
  switch (trig.event) {
    case 'on_potestas':
      return presence.hasPotestas && (actorFilter === 'chief' || actorFilter === 'any');
    case 'on_ult':
      return actorFilter === 'bearer'
        ? presence.hasUltByBearer
        : actorFilter === 'chief'
          ? false
          : presence.hasUltAnyAlly;
    case 'on_core_break':
      return actorFilter === 'bearer'
        ? presence.hasCoreBreakByBearer
        : actorFilter === 'chief'
          ? false
          : presence.hasCoreBreakAny;
    case 'on_move':
      return actorFilter === 'bearer'
        ? presence.hasMoveByBearer
        : actorFilter === 'chief'
          ? false
          : presence.hasMoveAnyAlly;
    case 'on_enemy_defeat':
      return presence.hasEnemyDefeat && actorFilter === 'any';
    case 'on_damage_dealt':
      return actorFilter === 'bearer'
        ? presence.hasDamageByBearer
        : actorFilter === 'chief'
          ? false
          : presence.hasDamageAnyAlly;
    case 'on_normal_attack':
      return actorFilter === 'bearer'
        ? presence.hasNormalAttackByBearer
        : actorFilter === 'chief'
          ? false
          : presence.hasNormalAttackAnyAlly;
  }
}

// タイムラインのイベント列自体を変化させる刻印（on_enter 有効果・発火可能な構造化トリガー・listeners）のみフル再シムを通す。
// 常駐（always / battle_init）刻印は動的空間／戦闘コンテキスト式を含んでいても中立スナップショット上で 100% 同一評価できるため高速経路を使用。
function crimebrandRequiresFullSimulation(
  cb: Crimebrand | undefined,
  eventPresence?: ChartEventPresence,
  excludeCoreBreakEffects = false
): boolean {
  if (!cb) return false;
  if (cb.listeners.length > 0) return true;
  if (cb.triggers.includes('on_enter') && cb.modifiers.length > 0) {
    return true;
  }
  const structured = getStructuredCrimebrandTriggers(cb);
  if (structured.length > 0) {
    if (!eventPresence) return true;
    for (const trig of structured) {
      if (excludeCoreBreakEffects && (trig.event === 'on_core_break' || isCoreBreakCondition(trig.condition))) {
        continue;
      }
      // ダメージ計算に影響する modifiers が空（例: energy_gain のみ）のトリガーはダメージ倍率を変えないため再シム不要
      if (trig.modifiers.length === 0) continue;
      if (canStructuredTriggerFireInChart(trig, eventPresence)) {
        return true;
      }
    }
  }
  return false;
}

// 刻印のロールタグを解決する（role_tags 明示時はそれを優先し、未指定時はトリガー・モディファイア・説明から自動推定）
export function resolveCrimebrandRoleTags(cb: Crimebrand): string[] {
  if (cb.role_tags && cb.role_tags.length > 0) {
    const explicit = new Set<string>();
    for (const raw of cb.role_tags) {
      const tag = raw.trim().toLowerCase();
      if (tag.length > 0) explicit.add(tag);
    }
    if (explicit.size > 0) {
      return Array.from(explicit);
    }
  }

  const tags = new Set<string>();
  const cbScope = cb.scope ?? 'self';
  if (cbScope === 'team' || cbScope === 'other_allies') {
    tags.add('support');
  }
  if (cb.triggers.includes('on_enter') || cb.triggers.includes('battle_init')) {
    tags.add('opening');
  }
  if (cb.triggers.includes('on_core_break')) {
    tags.add('core_break');
  }

  for (const trig of getStructuredCrimebrandTriggers(cb)) {
    if (trig.event === 'on_core_break') {
      tags.add('core_break');
    }
    if (trig.energy_gain !== undefined && trig.energy_gain > 0) {
      tags.add('energy');
    }
    if (
      trig.target_scope === 'team' ||
      trig.target_scope === 'other_allies' ||
      trig.target_scope === 'other_allies_3x3'
    ) {
      tags.add('support');
    }
    if (trig.target_scope === 'enemies_all' || trig.target_scope === 'trigger_target') {
      tags.add('debuff');
    }
  }

  for (const { mod, effectiveScope } of collectAllCrimebrandModifiersWithScope(cb)) {
    if (DAMAGE_BUCKETS.has(mod.bucket)) {
      tags.add('damage');
    }
    if (
      effectiveScope === 'team' ||
      effectiveScope === 'other_allies' ||
      effectiveScope === 'ally'
    ) {
      tags.add('support');
    }
    if (
      effectiveScope === 'enemy' ||
      effectiveScope === 'all_enemies' ||
      effectiveScope === 'target' ||
      DEBUFF_BUCKETS.has(mod.bucket)
    ) {
      tags.add('debuff');
    }
    if (mod.bucket.includes('energy')) {
      tags.add('energy');
    }
    if (mod.bucket.includes('crit') || mod.enable_crit_filter) {
      tags.add('crit');
    }
  }

  for (const listener of cb.listeners) {
    if (listener.on === 'CORE_BROKEN' || listener.on === 'CORE_DAMAGE_DEALT') {
      tags.add('core_break');
    }
  }

  const metaText = [
    cb.id,
    ...collectLocalizedStrings(cb.name),
    ...collectLocalizedStrings(cb.description),
    ...collectLocalizedStrings(cb.notes),
  ]
    .join(' ')
    .toLowerCase();

  if (
    metaText.includes('energy') ||
    metaText.includes('エネ') ||
    metaText.includes('empower')
  ) {
    tags.add('energy');
  }
  if (metaText.includes('summon') || metaText.includes('召喚')) {
    tags.add('summon');
  }
  if (metaText.includes('破核') || metaText.includes('core_break') || metaText.includes('core break')) {
    tags.add('core_break');
  }

  return Array.from(tags);
}

// ---------------------------------------------------------------------------
// 2 軸リソース＆キャラ適性による不適性刻印判定純粋ヘルパ
// ---------------------------------------------------------------------------

/** 通常エネルギー回復・初期エネルギー系の刻印か（火力本体効果の有無とは独立に判定） */
export function isStandardEnergyCrimebrand(cb: Crimebrand): boolean {
  const tags = resolveCrimebrandRoleTags(cb);
  if (tags.includes('energy')) return true;
  for (const trig of getStructuredCrimebrandTriggers(cb)) {
    if (trig.energy_gain !== undefined && trig.energy_gain > 0) return true;
  }
  for (const mod of cb.modifiers) {
    if (mod.bucket.includes('energy')) return true;
  }
  return false;
}

/** 攻速バフのみのユーティリティ刻印か（ダメージ／デバフ／支援モディファイアを持たず攻速が主目的） */
export function isAttackSpeedUtilityCrimebrand(cb: Crimebrand): boolean {
  const allMods = collectAllCrimebrandModifiersWithScope(cb);
  if (allMods.length > 0) return false;
  const text = [
    ...collectLocalizedStrings(cb.description),
    ...collectLocalizedStrings(cb.notes),
  ]
    .join(' ')
    .toLowerCase();
  const mentionsAtkSpeed =
    text.includes('攻速') ||
    text.includes('攻撃速度') ||
    text.includes('attack speed') ||
    text.includes('atk speed');
  if (mentionsAtkSpeed) return true;
  if (cb.slot_stats) {
    const statKeys = Object.values(cb.slot_stats)
      .map((s) => s?.stat)
      .filter((s): s is string => Boolean(s));
    if (statKeys.length > 0 && statKeys.every((s) => s === 'atk_speed')) {
      return true;
    }
  }
  return false;
}

/** 通常攻撃トリガー・通常攻撃限定効果のみの刻印か（例: 魂の亀裂） */
export function isNormalAttackOnlyCrimebrand(cb: Crimebrand): boolean {
  const structured = getStructuredCrimebrandTriggers(cb);
  if (
    cb.modifiers.length === 0 &&
    structured.length > 0 &&
    structured.every((t) => t.event === 'on_normal_attack')
  ) {
    return true;
  }
  if (
    structured.length === 0 &&
    cb.modifiers.length > 0 &&
    cb.modifiers.every(
      (m) =>
        typeof m.condition === 'string' &&
        m.condition.includes("action.category == 'normal'") &&
        !m.condition.includes("action.category != 'normal'")
    )
  ) {
    return true;
  }
  return false;
}

/** コンビクトが自身のスキル／専属等でコアダメージを持つか */
export function convictCanBreakCore(convict: Convict | undefined): boolean {
  if (!convict) return false;
  for (const act of convict.actions) {
    for (const step of act.events) {
      if (step.effects.some((ef) => ef.type === 'core')) {
        return true;
      }
    }
  }
  return false;
}

/** 補助参考枠（utilityReferences）において対象キャラへ不適性な刻印を除外すべきか */
export function isCrimebrandInaptForConvictUtility(
  cb: Crimebrand,
  convict: Convict | undefined
): boolean {
  if (!convict) return false;
  if (!usesStandardEnergy(convict) && isStandardEnergyCrimebrand(cb)) {
    return true;
  }
  if (convict.ignores_attack_speed === true && isAttackSpeedUtilityCrimebrand(cb)) {
    return true;
  }
  if (convict.no_normal_attack === true && isNormalAttackOnlyCrimebrand(cb)) {
    return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// 効果単位のコアブレイク依存分類 ＆ 4 属性ダメージ親和性分類（純粋関数）
// ---------------------------------------------------------------------------

/**
 * 刻印のセット効果がコアブレイクにどの程度依存するかを効果単位で分類する純粋関数。
 * - 'core_break_only': 全セット効果が on_core_break トリガーまたは target.core_state=='broken' / target.is_broken 条件のみに依存
 * - 'hybrid': ブレイク前提効果と非ブレイク効果の双方を持つ複合刻印（例: 存在しない都市＝魔法貫通＋破核敵与ダメ）
 * - 'none': コアブレイク前提効果を持たない
 */
export function classifyCrimebrandCoreBreakDependency(
  cb: CrimebrandMaster
): CrimebrandCoreBreakDependency {
  let coreBreakEffectCount = 0;
  let nonCoreBreakEffectCount = 0;

  const hasStringCoreBreakTrigger = cb.triggers.includes('on_core_break');
  for (const mod of cb.modifiers) {
    if (hasStringCoreBreakTrigger || isCoreBreakCondition(mod.condition)) {
      coreBreakEffectCount += 1;
    } else {
      nonCoreBreakEffectCount += 1;
    }
  }

  for (const trig of getStructuredCrimebrandTriggers(cb)) {
    const trigIsCoreBreak = trig.event === 'on_core_break' || isCoreBreakCondition(trig.condition);
    if (trig.modifiers.length > 0) {
      for (const mod of trig.modifiers) {
        if (trigIsCoreBreak || isCoreBreakCondition(mod.condition)) {
          coreBreakEffectCount += 1;
        } else {
          nonCoreBreakEffectCount += 1;
        }
      }
    } else if (trig.energy_gain !== undefined && trig.energy_gain > 0) {
      if (trigIsCoreBreak) {
        coreBreakEffectCount += 1;
      } else {
        nonCoreBreakEffectCount += 1;
      }
    }
  }

  for (const listener of cb.listeners) {
    if (
      listener.on === 'CORE_BROKEN' ||
      listener.on === 'CORE_DAMAGE_DEALT' ||
      isCoreBreakCondition(listener.filter)
    ) {
      coreBreakEffectCount += 1;
    } else {
      nonCoreBreakEffectCount += 1;
    }
  }

  if (coreBreakEffectCount > 0 && nonCoreBreakEffectCount > 0) {
    return 'hybrid';
  }
  if (coreBreakEffectCount > 0) {
    return 'core_break_only';
  }
  if (nonCoreBreakEffectCount > 0) {
    return 'none';
  }

  // 構造化モディファイア未定義のカタログ刻印（復楽園・予知夢・心の逆・骸の痕・虚無の嵐・幻影の痛み等）は
  // 明示的な on_core_break トリガーまたは role_tags: ['core_break'] で判定する
  if (hasStringCoreBreakTrigger || Boolean(cb.role_tags?.includes('core_break'))) {
    return 'core_break_only';
  }
  return 'none';
}

/**
 * 刻印のダメージ属性親和性（physical_only / magic_only / true_only / universal）を分類する純粋関数。
 * 構造化 modifiers / triggers の bucket・condition を一次根拠とし、単一属性専用のセット効果を含む複合刻印
 * （例: 存在しない都市・修羅・灰寂に咲く）は当該属性の専用区分へ分類する。
 * 構造化モディファイア未定義のカタログ刻印は slot_stats および description から属性限定を判定する。
 */
export function classifyCrimebrandDamageAffinity(
  cb: CrimebrandMaster
): CrimebrandDamageAffinity {
  const allMods = collectAllCrimebrandModifiersWithScope(cb);
  let hasPhysical = false;
  let hasMagic = false;
  let hasTrue = false;

  if (allMods.length > 0) {
    for (const { mod } of allMods) {
      const cond = mod.condition ?? '';
      if (
        PHYSICAL_AFFINITY_BUCKETS.has(mod.bucket) ||
        /event\.defense_kind\s*==\s*['"]physical['"]/.test(cond) ||
        /['"](physical|wind_erosion)['"]\s+in\s+event\.damage_tags/.test(cond)
      ) {
        hasPhysical = true;
      }
      if (
        MAGIC_AFFINITY_BUCKETS.has(mod.bucket) ||
        /event\.defense_kind\s*==\s*['"]magic['"]/.test(cond) ||
        /['"](magic|burn|freeze|electro)['"]\s+in\s+event\.damage_tags/.test(cond)
      ) {
        hasMagic = true;
      }
      if (
        /event\.defense_kind\s*==\s*['"]true['"]/.test(cond) ||
        /['"]true['"]\s+in\s+event\.damage_tags/.test(cond)
      ) {
        hasTrue = true;
      }
    }
  } else {
    if (cb.slot_stats) {
      for (const slotKey of ['1', '2', '3'] as const) {
        const st = cb.slot_stats[slotKey];
        if (!st) continue;
        if (st.stat === 'physical_dmg' || st.stat === 'phys_dmg_pct') {
          hasPhysical = true;
        } else if (
          st.stat === 'magic_dmg' ||
          st.stat === 'magic_dmg_pct' ||
          st.stat === 'elemental_dmg' ||
          st.stat === 'elemental_dmg_pct' ||
          st.stat === 'freeze_dmg'
        ) {
          hasMagic = true;
        } else if (st.stat === 'true_dmg' || st.stat === 'true_dmg_pct') {
          hasTrue = true;
        }
      }
    }
    const descText = collectLocalizedStrings(cb.description).join(' ');
    if (/物理ダメ|被物理ダメ|敵def\s*-|物理貫通|physical\s+dmg|physical\s+pen/i.test(descText)) {
      hasPhysical = true;
    }
    if (
      /魔法ダメ|被魔法ダメ|敵mdf\s*-|魔法貫通|元素ダメ|被元素ダメ|magic\s+dmg|magic\s+pen|elemental\s+dmg/i.test(
        descText
      )
    ) {
      hasMagic = true;
    }
    if (/防御無視(?:追加)?ダメ|true\s+dmg/i.test(descText)) {
      hasTrue = true;
    }
  }

  const affinityCount = (hasPhysical ? 1 : 0) + (hasMagic ? 1 : 0) + (hasTrue ? 1 : 0);
  if (affinityCount !== 1) {
    return 'universal';
  }
  if (hasPhysical) return 'physical_only';
  if (hasMagic) return 'magic_only';
  return 'true_only';
}

/** 4 属性ダメージフィルタに対して刻印が通過するかを判定する純粋ヘルパ */
export function matchesCrimebrandDamageTypeFilter(
  cb: CrimebrandMaster,
  filter: CrimebrandDamageTypeFilter
): boolean {
  if (filter === 'all') return true;
  const affinity = classifyCrimebrandDamageAffinity(cb);
  if (affinity === 'universal') return true;
  if (filter === 'physical') return affinity === 'physical_only';
  if (filter === 'magic') return affinity === 'magic_only';
  return affinity === 'true_only';
}

interface TriggerAssumptionContext {
  enabled: boolean;
  canAssumeMove: boolean;
  canAssumeFrontTile: boolean;
  canAssumeReposition: boolean;
  hasTargetEnemyWithCore: boolean;
  bearerCanBreakCore: boolean;
  bearerHasUltAction: boolean;
  bearerNoNormalAttack: boolean;
  bearerUsesStandardEnergy: boolean;
  excludeCoreBreakEffects: boolean;
}

function mapTriggerToAssumedRequirement(
  trig: CrimebrandTriggerSpec,
  eventPresence: ChartEventPresence,
  ctx: TriggerAssumptionContext
): AssumedActionRequirement | null {
  if (!ctx.enabled) return null;
  if (trig.modifiers.length === 0) return null;
  if (canStructuredTriggerFireInChart(trig, eventPresence)) return null;

  const actorFilter = trig.actor_filter ?? defaultTriggerActorFilter(trig.event);
  switch (trig.event) {
    case 'on_potestas':
      return actorFilter === 'chief' || actorFilter === 'any' ? 'potestas' : null;
    case 'on_move':
      return actorFilter === 'chief' ? null : 'move';
    case 'on_ult':
      if (actorFilter === 'chief') return null;
      if (actorFilter === 'bearer' && !ctx.bearerHasUltAction) return null;
      return 'ult';
    case 'on_core_break':
      if (ctx.excludeCoreBreakEffects) return null;
      if (actorFilter === 'chief') return null;
      if (!ctx.hasTargetEnemyWithCore) return null;
      if (actorFilter === 'bearer' && !ctx.bearerCanBreakCore) return null;
      return 'core_break';
    case 'on_enemy_defeat':
      return actorFilter === 'any' ? 'enemy_defeat' : null;
    case 'on_normal_attack':
    case 'on_damage_dealt':
      // 通常攻撃起点（特に no_normal_attack === true）や汎用ダメージ命中トリガーは嘘仮定を行わない
      return null;
  }
}

function sortAssumedRequirements(
  reqs: Iterable<AssumedActionRequirement>
): AssumedActionRequirement[] {
  const set = new Set<AssumedActionRequirement>(reqs);
  return ASSUMED_REQUIREMENT_ORDER.filter((r) => set.has(r));
}

function crimebrandHasAssumableCondition(
  cb: Crimebrand,
  ctx: TriggerAssumptionContext
): boolean {
  for (const mod of cb.modifiers) {
    const cond = mod.condition;
    if (!cond) continue;
    if (
      ctx.canAssumeMove &&
      (cond.includes('caster_is_last_moved') || cond.includes('last_moved_ally_id'))
    ) {
      return true;
    }
    if (ctx.canAssumeFrontTile && cond.includes('is_in_front_of_bearer')) {
      return true;
    }
    if (
      ctx.canAssumeReposition &&
      (cond.includes('caster_in_bearer_3x3') ||
        cond.includes('enemy_in_bearer_3x3') ||
        cond.includes('enemy_in_bearer_diamond'))
    ) {
      return true;
    }
  }
  return false;
}

// 事前枝刈り用の決定論的ヒューリスティック寄与見込みスコア
// 現行チャートで発火不能な構造化トリガーの寄与を 0 とし（発動仮定 ON 時は仮定可能トリガーを加味）、
const casterCritTransferCache = new WeakMap<Convict, boolean>();
const casterAtkTransferCache = new WeakMap<Convict, boolean>();

function convictHasCasterCritDmgTransfer(convict: Convict | undefined): boolean {
  if (!convict) return false;
  const cached = casterCritTransferCache.get(convict);
  if (cached !== undefined) return cached;
  const checkMod = (mod: ModifierSpec): boolean =>
    mod.stat_transfer?.source === 'caster' && mod.stat_transfer?.stat_basis === 'crit_dmg_total';
  let result = false;
  for (const mk of convict.state_markers ?? []) {
    if (mk.modifiers.some(checkMod) || mk.promote?.modifiers.some(checkMod)) {
      result = true;
      break;
    }
  }
  if (!result) {
    for (const tok of convict.mobile_tokens ?? []) {
      if (tok.modifiers.some((m) => checkMod(m.modifier))) {
        result = true;
        break;
      }
    }
  }
  if (!result && convict.passives.some(checkMod)) {
    result = true;
  }
  if (!result && convict.reforge?.anchors.some((a) => a.modifiers.some(checkMod))) {
    result = true;
  }
  if (!result) {
    for (const act of convict.actions) {
      for (const step of act.events) {
        for (const eff of step.effects) {
          if (
            (eff.type === 'buff' && checkMod(eff.modifier)) ||
            (eff.type === 'field' && eff.modifiers.some(checkMod))
          ) {
            result = true;
            break;
          }
        }
        if (result) break;
      }
      if (result) break;
    }
  }
  casterCritTransferCache.set(convict, result);
  return result;
}

function convictHasCasterAtkTransferOrCap(convict: Convict | undefined): boolean {
  if (!convict) return false;
  const cached = casterAtkTransferCache.get(convict);
  if (cached !== undefined) return cached;
  const checkMod = (mod: ModifierSpec): boolean =>
    (mod.stat_transfer?.source === 'caster' &&
      (mod.stat_transfer.stat_basis === 'current_atk' || mod.stat_transfer.stat_basis === 'base_atk')) ||
    mod.cap_caster_atk_ratio !== undefined ||
    (mod.cap_caster_atk_ratios_by_level !== undefined && mod.cap_caster_atk_ratios_by_level.length > 0);
  let result = false;
  for (const mk of convict.state_markers ?? []) {
    if (mk.modifiers.some(checkMod) || mk.promote?.modifiers.some(checkMod)) {
      result = true;
      break;
    }
  }
  if (!result) {
    for (const tok of convict.mobile_tokens ?? []) {
      if (tok.modifiers.some((m) => checkMod(m.modifier))) {
        result = true;
        break;
      }
    }
  }
  if (!result && convict.reforge?.anchors.some((a) => a.modifiers.some(checkMod))) {
    result = true;
  }
  casterAtkTransferCache.set(convict, result);
  return result;
}

// 大規模カタログでも主要上位刻印の脱落を防ぐ
function scoreCrimebrandPotential(
  cb: Crimebrand,
  evaluationScope: CrimebrandFinderScope,
  eventPresence?: ChartEventPresence,
  includeSlotStats = false,
  scoreMetric: CrimebrandFinderScoreMetric = 'multiplier',
  convict?: Convict,
  assumeCtx?: TriggerAssumptionContext,
  excludeCoreBreakEffects = false,
  critMode: CritEvalMode = DEFAULT_CRIT_EVAL_MODE,
  minAllCritProbability = 0
): number {
  // キャラ適性に反する死に刻印（通常攻撃なしキャラの通常起点刻印・攻速非依存キャラの攻速専用刻印等）は優先度 0
  if (convict?.no_normal_attack === true && isNormalAttackOnlyCrimebrand(cb)) {
    return 0;
  }
  if (convict?.ignores_attack_speed === true && isAttackSpeedUtilityCrimebrand(cb)) {
    return 0;
  }
  if (
    convict &&
    !usesStandardEnergy(convict) &&
    isStandardEnergyCrimebrand(cb) &&
    collectAllCrimebrandModifiersWithScope(cb).length === 0
  ) {
    return 0;
  }

  let potential = 0;
  const transfersOwnCritDmg = convictHasCasterCritDmgTransfer(convict);
  const transfersOwnAtk = convictHasCasterAtkTransferOrCap(convict);

  const scoreMod = (
    mod: ModifierSpec,
    effectiveScope: ModifierSpec['scope'],
    maxStacks: number
  ): void => {
    const isStatShredPen = STAT_SHRED_PEN_BUCKETS.has(mod.bucket);
    const isBearerStatSynergy = BEARER_STAT_SYNERGY_BUCKETS.has(mod.bucket);
    const isCasterCritTransferSynergy = transfersOwnCritDmg && mod.bucket === 'crit_dmg';
    const isCasterAtkTransferSynergy =
      transfersOwnAtk &&
      scoreMetric === 'estimated_damage' &&
      (mod.bucket === 'atk_pct' || mod.bucket === 'atk_flat');

    // 倍率モードではステータス専用バケット（減防・貫通・固定ATK・装備者MDF/DEF）は倍率を変えないため 0 扱い
    if (scoreMetric === 'multiplier' && (isStatShredPen || isBearerStatSynergy)) {
      return;
    }

    let scopeWeight = 1.0;
    if (isCasterCritTransferSynergy && evaluationScope !== 'self') {
      // 術者クリダメ転送型サポーター（イェレナ等）は自身の crit_dmg 刻印が味方へ直結するため target_ally/team_total で保護
      scopeWeight = 1.4;
    } else if (isCasterAtkTransferSynergy && evaluationScope !== 'self') {
      scopeWeight = 0.85;
    } else if (isBearerStatSynergy && scoreMetric === 'estimated_damage') {
      // 暗濁の洞窟(+300 MDF)等、オアシス(装備者MDF×12%減防)とシナジーする装備者ステ刻印は team_total / target_ally でも枝刈り脱落を防ぐ
      scopeWeight = evaluationScope === 'self' ? 0.5 : 0.9;
    } else if (evaluationScope === 'self') {
      scopeWeight =
        effectiveScope === 'other_allies'
          ? 0.0
          : effectiveScope === 'self' ||
              effectiveScope === 'team' ||
              effectiveScope === 'enemy' ||
              effectiveScope === 'all_enemies'
            ? 1.0
            : 0.25;
    } else if (evaluationScope === 'target_ally') {
      scopeWeight =
        effectiveScope === 'self'
          ? 0.0
          : effectiveScope === 'team' ||
              effectiveScope === 'other_allies' ||
              effectiveScope === 'enemy' ||
              effectiveScope === 'all_enemies'
            ? 1.5
            : 0.35;
    } else {
      // team_total
      scopeWeight =
        effectiveScope === 'team' || effectiveScope === 'all_enemies' || effectiveScope === 'enemy'
          ? 1.6
          : effectiveScope === 'other_allies'
            ? 1.4
            : 1.0;
    }
    if (scopeWeight <= 0) return;

    const isCritRateMod = mod.bucket === 'crit_rate';
    const hasCritControlFlag = Boolean(
      mod.enable_skill_crit ||
        mod.crit_enabled_categories ||
        mod.guaranteed_crit ||
        (typeof mod.overflow_crit_rate_to_crit_dmg_ratio === 'number' &&
          mod.overflow_crit_rate_to_crit_dmg_ratio > 0)
    );
    const critRateBoost =
      isCritRateMod && critMode === 'all_crit' && minAllCritProbability > 0 ? 1.8 : 1.0;

    const bucketWeight =
      isStatShredPen && scoreMetric === 'estimated_damage'
        ? 1.9
        : isBearerStatSynergy && scoreMetric === 'estimated_damage'
          ? 1.15
          : DAMAGE_BUCKETS.has(mod.bucket)
            ? 1.2 * critRateBoost
            : 0.4;

    let baseVal: number;
    if (typeof mod.value === 'number' && Number.isFinite(mod.value)) {
      const posVal = Math.max(0, mod.value);
      baseVal = FLAT_STAT_BUCKETS.has(mod.bucket) ? posVal / 500 : posVal;
      if (baseVal <= 0 && hasCritControlFlag) {
        baseVal = 0.25;
      }
    } else if (mod.formula) {
      baseVal = isStatShredPen ? 0.3 : 0.25;
    } else {
      baseVal = hasCritControlFlag ? 0.25 : 0.1;
    }
    if (baseVal <= 0) return;

    const stackFactor = maxStacks > 1 ? 1 + Math.log2(maxStacks) : 1;

    potential += baseVal * stackFactor * scopeWeight * bucketWeight;
  };

  const cbDefaultScope = cb.scope ?? 'self';
  const hasStrCoreBreakTrigger = cb.triggers.includes('on_core_break');
  for (const mod of cb.modifiers) {
    if (excludeCoreBreakEffects && (hasStrCoreBreakTrigger || isCoreBreakCondition(mod.condition))) {
      continue;
    }
    const effectiveScope =
      mod.scope === 'self' && cbDefaultScope !== 'self' ? cbDefaultScope : mod.scope;
    scoreMod(mod, effectiveScope, mod.stack?.max ?? 1);
  }

  for (const trig of getStructuredCrimebrandTriggers(cb)) {
    if (
      excludeCoreBreakEffects &&
      (trig.event === 'on_core_break' || isCoreBreakCondition(trig.condition))
    ) {
      continue;
    }
    const firesInChart = !eventPresence || canStructuredTriggerFireInChart(trig, eventPresence);
    const firesByAssumption =
      !firesInChart &&
      Boolean(
        eventPresence &&
          assumeCtx &&
          mapTriggerToAssumedRequirement(trig, eventPresence, assumeCtx) !== null
      );
    if (!firesInChart && !firesByAssumption) {
      continue;
    }
    const trigScope = triggerTargetScopeToModifierScope(trig.target_scope);
    for (const mod of trig.modifiers) {
      if (excludeCoreBreakEffects && isCoreBreakCondition(mod.condition)) {
        continue;
      }
      scoreMod(mod, trigScope, mod.stack?.max ?? trig.max_stacks ?? 1);
    }
  }

  // 部位ステ合算有効時は、ATK% / 与ダメ% / 術者転送対象のクリダメ等の部位ステータスを持つ 1〜2 枠刻印の枝刈り脱落を防ぐ
  if (
    includeSlotStats &&
    cb.slot_stats &&
    (evaluationScope !== 'target_ally' || transfersOwnCritDmg || transfersOwnAtk)
  ) {
    for (const slotKey of ['1', '2', '3'] as const) {
      const st = cb.slot_stats[slotKey];
      if (!st || !Number.isFinite(st.value) || st.value <= 0) continue;
      if (convict?.ignores_attack_speed === true && st.stat === 'atk_speed') continue;
      if (evaluationScope === 'target_ally') {
        if (transfersOwnCritDmg && st.stat === 'crit_dmg') {
          potential += st.value * 1.3;
        } else if (
          transfersOwnAtk &&
          scoreMetric === 'estimated_damage' &&
          (st.stat === 'atk_pct' || st.stat === 'atk_flat')
        ) {
          potential += (st.stat === 'atk_flat' ? st.value / 500 : st.value) * 0.8;
        }
        continue;
      }
      if (
        st.stat === 'atk_pct' ||
        st.stat === 'dmg_up' ||
        st.stat === 'dmg_pct' ||
        st.stat === 'skill_dmg' ||
        st.stat === 'normal_dmg' ||
        st.stat === 'magic_dmg' ||
        st.stat === 'physical_dmg' ||
        st.stat === 'elemental_dmg' ||
        st.stat === 'freeze_dmg' ||
        st.stat === 'crit_rate' ||
        st.stat === 'crit_dmg'
      ) {
        const critBoost =
          st.stat === 'crit_rate' && critMode === 'all_crit' && minAllCritProbability > 0
            ? 1.8
            : 1.1;
        potential += st.value * critBoost;
      }
    }
  }

  // レアリティと修飾子存在の微小タイブレーク
  const rarityBonus = cb.rarity === 'S' ? 0.015 : cb.rarity === 'A' ? 0.008 : 0.003;
  return roundTo(potential + rarityBonus, 6);
}

function canonicalizeLoadout(
  ids: readonly string[],
  cbMap: Readonly<Record<string, Crimebrand>>,
  baselineKey: string | null
): CrimebrandLoadout | null {
  const seen = new Set<string>();
  let mask = 0;
  const items: Array<{ id: string; minSlot: number; slots: CrimebrandSlot[] }> = [];

  for (const id of ids) {
    if (seen.has(id)) return null;
    const cb = cbMap[id];
    if (!cb) return null;
    const slots = normalizeCrimebrandSlots(cb.slots);
    const cbMask = slotsToMask(slots);
    if ((mask & cbMask) !== 0) return null;
    mask |= cbMask;
    seen.add(id);
    items.push({ id, minSlot: slots[0] ?? 1, slots });
  }

  // 表示・比較の安定性のためスロット開始昇順→ID辞書順で正規化
  items.sort((a, b) => (a.minSlot !== b.minSlot ? a.minSlot - b.minSlot : a.id.localeCompare(b.id)));
  const orderedIds = items.map((x) => x.id);
  const key = [...orderedIds].sort((a, b) => a.localeCompare(b)).join('\0');

  return {
    crimebrandIds: orderedIds,
    occupiedSlots: maskToSlots(mask),
    key,
    isBaseline: baselineKey !== null && key === baselineKey,
  };
}

// 3枠 I/II/III 合法パズル組み合わせ生成器（決定論的事前枝刈り＋現行装備含有保証）
export function generateValidCrimebrandLoadouts(
  crimebrands: Readonly<Record<string, Crimebrand>> | readonly Crimebrand[],
  options: GenerateLoadoutsOptions = {}
): GenerateLoadoutsResult {
  const cbMap: Record<string, Crimebrand> = Array.isArray(crimebrands)
    ? Object.fromEntries(crimebrands.map((cb) => [cb.id, cb]))
    : { ...crimebrands };
  const allList = Object.values(cbMap);
  const excludeSet = options.excludeCrimebrandIds ?? new Set<string>();
  const allowedRaritySet =
    options.allowedRarities && options.allowedRarities.length > 0
      ? new Set<Rarity>(options.allowedRarities)
      : null;
  const maxLoadouts = Math.max(1, Math.floor(options.maxLoadouts ?? DEFAULT_MAX_LOADOUTS));
  const scorer = options.scorer ?? ((cb: Crimebrand) => scoreCrimebrandPotential(cb, 'self'));

  const rawBaselineIds = (options.baselineIds ?? []).filter((id) => Boolean(cbMap[id]));
  const baselineKey =
    rawBaselineIds.length > 0
      ? [...new Set(rawBaselineIds)].sort((a, b) => a.localeCompare(b)).join('\0')
      : '';
  const baselineIdSet = new Set(rawBaselineIds);
  const baselineLoadout = canonicalizeLoadout(rawBaselineIds, cbMap, baselineKey);

  // 7 種類のスロットビットマスクごとに分類（1=[1], 2=[2], 3=[1,2], 4=[3], 5=[1,3], 6=[2,3], 7=[1,2,3]）
  const groups: Record<number, Crimebrand[]> = {
    1: [],
    2: [],
    3: [],
    4: [],
    5: [],
    6: [],
    7: [],
  };

  for (const cb of allList) {
    if (excludeSet.has(cb.id)) continue;
    if (allowedRaritySet && !allowedRaritySet.has(cb.rarity)) continue;
    const mask = slotsToMask(normalizeCrimebrandSlots(cb.slots));
    const bucket = groups[mask];
    if (bucket) {
      bucket.push(cb);
    }
  }

  const scoreCache = new Map<string, number>();
  const getScore = (cb: Crimebrand): number => {
    let s = scoreCache.get(cb.id);
    if (s === undefined) {
      s = scorer(cb);
      scoreCache.set(cb.id, s);
    }
    return s;
  };

  for (const mask of [1, 2, 3, 4, 5, 6, 7] as const) {
    groups[mask]!.sort((a, b) => {
      const aBase = baselineIdSet.has(a.id) ? 1 : 0;
      const bBase = baselineIdSet.has(b.id) ? 1 : 0;
      if (aBase !== bBase) return bBase - aBase;
      const diff = getScore(b) - getScore(a);
      if (Math.abs(diff) > 1e-9) return diff;
      return a.id.localeCompare(b.id);
    });
  }

  const n1 = groups[1]!.length;
  const n2 = groups[2]!.length;
  const n3 = groups[4]!.length;
  const n12 = groups[3]!.length;
  const n13 = groups[5]!.length;
  const n23 = groups[6]!.length;
  const n123 = groups[7]!.length;

  // O(1) で全合法組み合わせ総数を厳密算出（空手 1 含む）
  const totalLegalEstimate =
    1 +
    (n1 + n2 + n3 + n12 + n13 + n23 + n123) +
    (n1 * n2 + n1 * n3 + n2 * n3) +
    (n1 * n23 + n2 * n13 + n3 * n12) +
    n1 * n2 * n3;

  const wasPruned = totalLegalEstimate > maxLoadouts;

  // 枝刈り時は各スロット型の候補上限を安全縮小しつつ、上位見込み＋現行装備を優先選抜
  const cap1 = wasPruned ? Math.max(2, Math.min(8, Math.floor(Math.cbrt(maxLoadouts * 0.55)) + 1)) : n1 + n2 + n3;
  const cap2 = wasPruned ? Math.max(2, Math.min(10, Math.ceil(maxLoadouts / 45))) : n12 + n13 + n23;
  const cap3 = wasPruned ? Math.max(4, Math.min(n123, Math.ceil(maxLoadouts * 0.45))) : n123;

  const g1 = groups[1]!.slice(0, cap1);
  const g2 = groups[2]!.slice(0, cap1);
  const g3 = groups[4]!.slice(0, cap1);
  const g12 = groups[3]!.slice(0, cap2);
  const g13 = groups[5]!.slice(0, cap2);
  const g23 = groups[6]!.slice(0, cap2);
  const g123 = groups[7]!.slice(0, cap3);

  interface RankedRawLoadout {
    loadout: CrimebrandLoadout;
    heuristic: number;
  }

  const dedup = new Map<string, RankedRawLoadout>();
  const register = (ids: readonly string[]): void => {
    const lo = canonicalizeLoadout(ids, cbMap, baselineKey);
    if (!lo || dedup.has(lo.key)) return;
    let heuristic = 0;
    for (const id of lo.crimebrandIds) {
      const cb = cbMap[id];
      if (cb) heuristic += getScore(cb);
    }
    dedup.set(lo.key, { loadout: lo, heuristic: roundTo(heuristic, 6) });
  };

  // 1. 現行装備（枝刈りや他味方除外があっても比較基準として必ず登録）
  if (baselineLoadout) {
    register(baselineLoadout.crimebrandIds);
  }
  // 2. 空手 []
  register([]);
  // 3. 3枠×1
  for (const a of g123) register([a.id]);
  // 4. 2枠のみ ＆ 2枠+1枠
  for (const a of g12) {
    register([a.id]);
    for (const b of g3) register([a.id, b.id]);
  }
  for (const a of g23) {
    register([a.id]);
    for (const b of g1) register([a.id, b.id]);
  }
  for (const a of g13) {
    register([a.id]);
    for (const b of g2) register([a.id, b.id]);
  }
  // 5. 1枠のみ・1枠×2・1枠×3
  for (const a of g1) register([a.id]);
  for (const b of g2) register([b.id]);
  for (const c of g3) register([c.id]);

  for (const a of g1) {
    for (const b of g2) {
      register([a.id, b.id]);
      for (const c of g3) {
        register([a.id, b.id, c.id]);
      }
    }
  }
  for (const a of g1) {
    for (const c of g3) register([a.id, c.id]);
  }
  for (const b of g2) {
    for (const c of g3) register([b.id, c.id]);
  }

  let ranked = Array.from(dedup.values());
  if (ranked.length > maxLoadouts) {
    ranked.sort((a, b) => {
      if (a.loadout.isBaseline !== b.loadout.isBaseline) {
        return a.loadout.isBaseline ? -1 : 1;
      }
      if (Math.abs(b.heuristic - a.heuristic) > 1e-9) {
        return b.heuristic - a.heuristic;
      }
      if (b.loadout.occupiedSlots.length !== a.loadout.occupiedSlots.length) {
        return b.loadout.occupiedSlots.length - a.loadout.occupiedSlots.length;
      }
      return a.loadout.key.localeCompare(b.loadout.key);
    });
    ranked = ranked.slice(0, maxLoadouts);
  } else {
    // 枝刈り不要時も決定論的順序に整列
    ranked.sort((a, b) => {
      if (a.loadout.isBaseline !== b.loadout.isBaseline) {
        return a.loadout.isBaseline ? -1 : 1;
      }
      if (b.loadout.occupiedSlots.length !== a.loadout.occupiedSlots.length) {
        return b.loadout.occupiedSlots.length - a.loadout.occupiedSlots.length;
      }
      return a.loadout.key.localeCompare(b.loadout.key);
    });
  }

  const loadouts = ranked.map((r) => r.loadout);

  return {
    loadouts,
    totalLegalEstimate,
    evaluatedCount: loadouts.length,
    wasPruned,
  };
}

function createSwappedDataset(
  baseDataset: GameDataset,
  roster: RosterFile,
  chart: ChartFile,
  unitId: string,
  nextCrimebrandIds: readonly string[]
): GameDataset {
  const swappedRoster: RosterFile = {
    ...roster,
    entries: roster.entries.map((e) =>
      e.convict_id === unitId ? { ...e, crimebrands: [...nextCrimebrandIds] } : e
    ),
  };
  return {
    ...baseDataset,
    rosters: {
      ...baseDataset.rosters,
      [roster.id]: swappedRoster,
      [chart.roster_id]: swappedRoster,
    },
    charts: {
      ...baseDataset.charts,
      [chart.id]: chart.roster ? { ...chart, roster: swappedRoster } : chart,
    },
  };
}

function unitHasCrimebrandRequires(dataset: GameDataset, unitId: string): boolean {
  const convict = dataset.convicts[unitId];
  if (!convict) return false;
  if (convict.passives.some((p) => Boolean(p.requires?.crimebrand))) return true;
  for (const act of convict.actions) {
    if (act.requires?.crimebrand) return true;
    for (const step of act.events) {
      if (step.requires?.crimebrand) return true;
    }
  }
  return false;
}

interface ResolvedSingleHitSpec {
  casterId: string;
  actionId: string;
  enemyId: string;
  absF: number;
  subF: number;
  seq?: number;
  maxPriority?: number;
  damageTagsOverride?: readonly string[];
  defenseKindOverride?: Extract<EffectAtom, { type: 'dmg' }>['defense_kind'];
  baseMultiplierOverride?: number;
  canCritOverride?: boolean;
  guaranteedCritOverride?: boolean;
  critModeSpecOverride?: CritMode;
}

function findFirstDamageActionForUnit(dataset: GameDataset, unitId: string): string | null {
  const convict = dataset.convicts[unitId];
  if (!convict) return null;
  for (const action of convict.actions) {
    for (const step of action.events) {
      if (step.effects.some((e) => e.type === 'dmg')) {
        return action.id;
      }
    }
  }
  return null;
}

function resolveSingleHitSpec(
  neutralSim: SimulationTimeline,
  dataset: GameDataset,
  unitId: string,
  evaluationScope: CrimebrandFinderScope,
  effectiveTargetAllyId: string | null,
  hitTarget: CrimebrandFinderHitTarget | undefined
): ResolvedSingleHitSpec[] {
  const dmgEvents = neutralSim.events
    .filter(
      (ev): ev is Extract<TimelineEvent, { kind: 'effect_hit' }> =>
        ev.kind === 'effect_hit' && ev.effect.type === 'dmg'
    )
    .sort(compareEventOrder);

  const defaultEnemyId =
    hitTarget?.enemyId ??
    neutralSim.stage.enemies.find((e) => e.classification === 'boss')?.instance_id ??
    neutralSim.stage.enemies[0]?.instance_id ??
    '';
  if (!defaultEnemyId) return [];

  const desiredCasterId =
    evaluationScope === 'self'
      ? unitId
      : evaluationScope === 'target_ally'
        ? (effectiveTargetAllyId ?? unitId)
        : (hitTarget?.casterId ?? null);

  // 1. commandId 明示一致（および評価スコープと整合する場合）
  if (hitTarget?.commandId) {
    const matched = dmgEvents.find(
      (ev) =>
        ev.commandId === hitTarget.commandId &&
        (hitTarget.stepIndex === undefined || ev.seq === hitTarget.stepIndex) &&
        (desiredCasterId === null || ev.actor === desiredCasterId)
    );
    if (matched && matched.effect.type === 'dmg') {
      return [
        {
          casterId: matched.actor,
          actionId: matched.actionId,
          enemyId: hitTarget.enemyId || matched.targetEnemyIds[0] || defaultEnemyId,
          absF: matched.abs_f,
          subF: matched.sub_f,
          seq: matched.seq,
          maxPriority: hitTarget.maxPriority ?? 20,
          damageTagsOverride: matched.effect.damage_tags,
          defenseKindOverride: matched.effect.defense_kind,
          baseMultiplierOverride: matched.effect.mult,
          ...(matched.effect.can_crit !== undefined
            ? { canCritOverride: matched.effect.can_crit }
            : {}),
          ...(matched.effect.guaranteed_crit !== undefined
            ? { guaranteedCritOverride: matched.effect.guaranteed_crit }
            : {}),
          critModeSpecOverride: matched.effect.crit_mode,
        },
      ];
    }
  }

  // 2. 指定フレーム上の実着弾イベントを優先検索
  if (hitTarget) {
    const targetSubF = hitTarget.subF ?? 0;
    const sameFrameHits = dmgEvents.filter(
      (ev) =>
        ev.abs_f === hitTarget.absF &&
        ev.sub_f === targetSubF &&
        ev.targetEnemyIds.includes(defaultEnemyId) &&
        (hitTarget.stepIndex === undefined || ev.seq === hitTarget.stepIndex)
    );

    if (evaluationScope === 'team_total' && !hitTarget.casterId && !hitTarget.actionId && sameFrameHits.length > 0) {
      return sameFrameHits.map((ev) => ({
        casterId: ev.actor,
        actionId: ev.actionId,
        enemyId: defaultEnemyId,
        absF: ev.abs_f,
        subF: ev.sub_f,
        seq: ev.seq,
        maxPriority: hitTarget.maxPriority ?? 20,
        damageTagsOverride: ev.effect.type === 'dmg' ? ev.effect.damage_tags : undefined,
        defenseKindOverride: ev.effect.type === 'dmg' ? ev.effect.defense_kind : undefined,
        baseMultiplierOverride: ev.effect.type === 'dmg' ? ev.effect.mult : undefined,
        ...(ev.effect.type === 'dmg' && ev.effect.can_crit !== undefined
          ? { canCritOverride: ev.effect.can_crit }
          : {}),
        ...(ev.effect.type === 'dmg' && ev.effect.guaranteed_crit !== undefined
          ? { guaranteedCritOverride: ev.effect.guaranteed_crit }
          : {}),
        ...(ev.effect.type === 'dmg' ? { critModeSpecOverride: ev.effect.crit_mode } : {}),
      }));
    }

    const matchingSameFrame = sameFrameHits.find(
      (ev) =>
        (desiredCasterId === null || ev.actor === desiredCasterId) &&
        (!hitTarget.actionId || ev.actionId === hitTarget.actionId)
    );
    if (matchingSameFrame && matchingSameFrame.effect.type === 'dmg') {
      return [
        {
          casterId: matchingSameFrame.actor,
          actionId: matchingSameFrame.actionId,
          enemyId: defaultEnemyId,
          absF: matchingSameFrame.abs_f,
          subF: matchingSameFrame.sub_f,
          seq: matchingSameFrame.seq,
          maxPriority: hitTarget.maxPriority ?? 20,
          damageTagsOverride: matchingSameFrame.effect.damage_tags,
          defenseKindOverride: matchingSameFrame.effect.defense_kind,
          baseMultiplierOverride: matchingSameFrame.effect.mult,
          ...(matchingSameFrame.effect.can_crit !== undefined
            ? { canCritOverride: matchingSameFrame.effect.can_crit }
            : {}),
          ...(matchingSameFrame.effect.guaranteed_crit !== undefined
            ? { guaranteedCritOverride: matchingSameFrame.effect.guaranteed_crit }
            : {}),
          critModeSpecOverride: matchingSameFrame.effect.crit_mode,
        },
      ];
    }

    // 指定 casterId / actionId がスコープに整合していれば手動試算としてそのまま評価
    if (
      hitTarget.casterId &&
      hitTarget.actionId &&
      (desiredCasterId === null || hitTarget.casterId === desiredCasterId)
    ) {
      return [
        {
          casterId: hitTarget.casterId,
          actionId: hitTarget.actionId,
          enemyId: defaultEnemyId,
          absF: hitTarget.absF,
          subF: targetSubF,
          seq: hitTarget.stepIndex,
          maxPriority: hitTarget.maxPriority,
        },
      ];
    }
  }

  // 3. スコープ対象キャラのチャート内ヒット（指定フレームに最も近いもの）を探索
  const scopeHits = dmgEvents.filter(
    (ev) =>
      (desiredCasterId === null || ev.actor === desiredCasterId) &&
      ev.targetEnemyIds.includes(defaultEnemyId)
  );
  if (scopeHits.length > 0) {
    const refF = hitTarget?.absF ?? scopeHits[scopeHits.length - 1]!.abs_f;
    let best = scopeHits[0]!;
    let bestDist = Math.abs(best.abs_f - refF);
    for (const ev of scopeHits) {
      const dist = Math.abs(ev.abs_f - refF);
      if (dist < bestDist || (dist === bestDist && ev.abs_f >= best.abs_f)) {
        best = ev;
        bestDist = dist;
      }
    }
    if (best.effect.type === 'dmg') {
      return [
        {
          casterId: best.actor,
          actionId: best.actionId,
          enemyId: defaultEnemyId,
          absF: best.abs_f,
          subF: best.sub_f,
          seq: best.seq,
          maxPriority: hitTarget?.maxPriority ?? 20,
          damageTagsOverride: best.effect.damage_tags,
          defenseKindOverride: best.effect.defense_kind,
          baseMultiplierOverride: best.effect.mult,
          ...(best.effect.can_crit !== undefined ? { canCritOverride: best.effect.can_crit } : {}),
          ...(best.effect.guaranteed_crit !== undefined
            ? { guaranteedCritOverride: best.effect.guaranteed_crit }
            : {}),
          critModeSpecOverride: best.effect.crit_mode,
        },
      ];
    }
  }

  // 4. チャートに該当ヒットがない場合は対象キャラの先頭ダメージスキルで指定フレーム試算
  const fallbackCasterId = desiredCasterId ?? unitId;
  const fallbackActionId = findFirstDamageActionForUnit(dataset, fallbackCasterId);
  if (!fallbackActionId) return [];

  return [
    {
      casterId: fallbackCasterId,
      actionId: fallbackActionId,
      enemyId: defaultEnemyId,
      absF: hitTarget?.absF ?? 0,
      subF: hitTarget?.subF ?? 0,
      seq: hitTarget?.stepIndex,
      maxPriority: hitTarget?.maxPriority,
    },
  ];
}

function summarizeLoadoutTraces(
  loadoutIds: readonly string[],
  breakdowns: readonly DamageBreakdown[],
  dataset: GameDataset,
  unitId: string,
  otherAlliesCrimebrands: ReadonlySet<string>,
  locale: Locale,
  scoreMetric: CrimebrandFinderScoreMetric = 'multiplier',
  assumedTriggersForLoadout?: readonly AssumedTriggerModifierInput[]
): {
  activeHighlights: string[];
  inactiveReasons: string[];
  roleTags: string[];
  assumedRequirements: AssumedActionRequirement[];
  assumedDetails: CrimebrandAssumedDetail[];
} {
  const roleTagSet = new Set<string>();
  const modOwnerMap = new Map<string, Crimebrand>();

  for (const cbId of loadoutIds) {
    const cb = dataset.crimebrands[cbId];
    if (!cb) continue;
    for (const tag of resolveCrimebrandRoleTags(cb)) {
      roleTagSet.add(tag);
    }
    for (const { mod } of collectAllCrimebrandModifiersWithScope(cb)) {
      modOwnerMap.set(mod.id, cb);
    }
  }

  const totalHits = breakdowns.length;
  interface ModSummary {
    label: string;
    bucketId: string;
    activeHits: number;
    rawValue: number;
    inactiveReason?: string;
    seenAny: boolean;
  }
  const byModId = new Map<string, ModSummary>();
  const slotStatHighlights = new Map<string, ModSummary>();
  const assumedReqsByCbId = new Map<string, Set<AssumedActionRequirement>>();

  const recordAssumedReq = (cbId: string, req: AssumedActionRequirement): void => {
    let set = assumedReqsByCbId.get(cbId);
    if (!set) {
      set = new Set<AssumedActionRequirement>();
      assumedReqsByCbId.set(cbId, set);
    }
    set.add(req);
  };

  for (const bd of breakdowns) {
    for (const bucket of bd.buckets) {
      const affectsCurrentMetric =
        scoreMetric === 'estimated_damage' || bucket.appliesToMultiplier !== false;
      for (const entry of bucket.entries) {
        if (entry.sourceType !== 'crimebrand' || entry.sourceUnitId !== unitId) {
          continue;
        }
        if (entry.modifierId && entry.modifierId.startsWith('__slot_stat__:')) {
          if (entry.status === 'active') {
            let sRec = slotStatHighlights.get(entry.modifierId);
            if (!sRec) {
              sRec = {
                label: entry.label,
                bucketId: bucket.bucketId,
                activeHits: 0,
                rawValue: entry.rawValue,
                seenAny: true,
              };
              slotStatHighlights.set(entry.modifierId, sRec);
            }
            sRec.activeHits += 1;
          }
          continue;
        }
        const modId = entry.modifierId ?? entry.label;
        if (modOwnerMap.size > 0 && entry.modifierId && !modOwnerMap.has(entry.modifierId)) {
          continue;
        }
        let rec = byModId.get(modId);
        if (!rec) {
          rec = {
            label: entry.label,
            bucketId: bucket.bucketId,
            activeHits: 0,
            rawValue: entry.rawValue,
            seenAny: true,
          };
          byModId.set(modId, rec);
        }
        if (entry.status === 'active') {
          rec.activeHits += 1;
          rec.rawValue = entry.rawValue;
          if (
            affectsCurrentMetric &&
            Math.abs(entry.rawValue) > 1e-9 &&
            entry.assumedRequirements &&
            entry.assumedRequirements.length > 0 &&
            entry.modifierId
          ) {
            const ownerCb = modOwnerMap.get(entry.modifierId);
            if (ownerCb) {
              for (const req of entry.assumedRequirements) {
                recordAssumedReq(ownerCb.id, req);
              }
            }
          }
        } else if (!rec.inactiveReason && entry.reason) {
          rec.inactiveReason = entry.reason;
        }
      }
    }
  }

  const activeHighlights: string[] = [];
  const inactiveReasons: string[] = [];

  // ロードアウト内に装備者ステータス参照式（例: オアシスの bearer.effective_mdf * 0.12）が有効発動しているかを判定
  let hasActiveBearerMdfRef = false;
  let hasActiveBearerDefRef = false;
  for (const cbId of loadoutIds) {
    const cb = dataset.crimebrands[cbId];
    if (!cb) continue;
    for (const { mod } of collectAllCrimebrandModifiersWithScope(cb)) {
      const rec = byModId.get(mod.id);
      if (!rec || rec.activeHits <= 0 || !mod.formula) continue;
      if (mod.formula.includes('effective_mdf') || mod.formula.includes('base_mdf')) {
        hasActiveBearerMdfRef = true;
      }
      if (mod.formula.includes('effective_def') || mod.formula.includes('base_def')) {
        hasActiveBearerDefRef = true;
      }
    }
  }

  // 装備者ステ参照刻印（オアシス等）に間接寄与した仮定トリガー（例: 必殺なしチャートの暗濁の洞窟 on_ult MDF+150）の要アクションも記録
  if (
    scoreMetric === 'estimated_damage' &&
    (hasActiveBearerMdfRef || hasActiveBearerDefRef) &&
    assumedTriggersForLoadout
  ) {
    for (const trig of assumedTriggersForLoadout) {
      const isMdfMatch =
        hasActiveBearerMdfRef &&
        (trig.modifier.bucket === 'mdf_flat' || trig.modifier.bucket === 'mdf_pct');
      const isDefMatch =
        hasActiveBearerDefRef &&
        (trig.modifier.bucket === 'def_flat' || trig.modifier.bucket === 'def_pct');
      if (
        (isMdfMatch || isDefMatch) &&
        typeof trig.modifier.value === 'number' &&
        trig.modifier.value > 0
      ) {
        recordAssumedReq(trig.crimebrandId, trig.requirement);
      }
    }
  }

  // 他味方が既に装着している unique_in_team 刻印を明示検知（順序に依らず重複無効を正確に説明）
  const uniqueDupCbIds = new Set<string>();
  for (const cbId of loadoutIds) {
    const cb = dataset.crimebrands[cbId];
    if (cb?.unique_in_team && otherAlliesCrimebrands.has(cbId)) {
      uniqueDupCbIds.add(cbId);
      const cbName = resolveLocalizedText(cb.name, locale, undefined, cb.id);
      inactiveReasons.push(
        translate(locale, 'engine.cbFinder.inactiveUniqueDup', { name: cbName })
      );
    }
  }

  for (const cbId of loadoutIds) {
    const cb = dataset.crimebrands[cbId];
    if (!cb || uniqueDupCbIds.has(cbId)) continue;
    const cbName = resolveLocalizedText(cb.name, locale, undefined, cb.id);

    for (const { mod, effectiveScope, fromStructuredTrigger } of collectAllCrimebrandModifiersWithScope(cb)) {
      const rec = byModId.get(mod.id);
      if (rec && rec.activeHits > 0) {
        const valText = formatHighlightValue(rec.bucketId, rec.rawValue, locale, effectiveScope);
        if (totalHits > 1 && rec.activeHits < totalHits) {
          activeHighlights.push(
            translate(locale, 'engine.cbFinder.highlightHitRatio', {
              label: rec.label,
              pct: valText,
              active: rec.activeHits,
              total: totalHits,
            })
          );
        } else {
          activeHighlights.push(
            translate(locale, 'engine.cbFinder.highlightFull', {
              label: rec.label,
              pct: valText,
            })
          );
        }
      } else if (
        hasActiveBearerMdfRef &&
        (mod.bucket === 'mdf_flat' || mod.bucket === 'mdf_pct') &&
        typeof mod.value === 'number' &&
        mod.value > 0
      ) {
        // オアシス等の MDF 参照刻印へ間接寄与している装備者 MDF 強化（暗濁の洞窟等）をハイライト表示
        const modLabel = resolveLocalizedText(mod.label, locale, undefined, mod.id);
        const valText = formatHighlightValue(mod.bucket, mod.value, locale, effectiveScope);
        activeHighlights.push(
          translate(locale, 'engine.cbFinder.highlightBearerStat', {
            label: modLabel,
            val: valText,
          })
        );
      } else if (
        hasActiveBearerDefRef &&
        (mod.bucket === 'def_flat' || mod.bucket === 'def_pct') &&
        typeof mod.value === 'number' &&
        mod.value > 0
      ) {
        const modLabel = resolveLocalizedText(mod.label, locale, undefined, mod.id);
        const valText = formatHighlightValue(mod.bucket, mod.value, locale, effectiveScope);
        activeHighlights.push(
          translate(locale, 'engine.cbFinder.highlightBearerStat', {
            label: modLabel,
            val: valText,
          })
        );
      } else if (
        (hasActiveBearerMdfRef || hasActiveBearerDefRef) &&
        BEARER_STAT_SYNERGY_BUCKETS.has(mod.bucket) &&
        typeof mod.value === 'number' &&
        mod.value <= 0
      ) {
        // 暗濁の洞窟の DEF-150 等のデメリット項は対象範囲外ノイズとして重複表示しない
        continue;
      } else if (rec && rec.inactiveReason) {
        inactiveReasons.push(
          translate(locale, 'engine.cbFinder.inactiveReason', {
            label: rec.label,
            reason: rec.inactiveReason,
          })
        );
      } else if (totalHits > 0) {
        // ブレイクダウンに登場しなかった理由（期限切れ・未発火トリガーや scope 対象外）を判定
        if (fromStructuredTrigger || cb.triggers.includes('on_enter')) {
          inactiveReasons.push(
            translate(locale, 'engine.cbFinder.inactiveExpiredOrUnfired', { name: cbName })
          );
        } else {
          inactiveReasons.push(
            translate(locale, 'engine.cbFinder.inactiveScopeMismatch', {
              name: cbName,
              scope: effectiveScope,
            })
          );
        }
      }
    }
  }

  for (const sRec of slotStatHighlights.values()) {
    const pct = formatSignedPct(sRec.rawValue);
    activeHighlights.push(
      translate(locale, 'engine.cbFinder.highlightFull', {
        label: sRec.label,
        pct,
      })
    );
  }

  const allAssumedReqSet = new Set<AssumedActionRequirement>();
  const assumedDetails: CrimebrandAssumedDetail[] = [];
  for (const cbId of loadoutIds) {
    const reqSet = assumedReqsByCbId.get(cbId);
    if (!reqSet || reqSet.size === 0) continue;
    const sortedReqs = sortAssumedRequirements(reqSet);
    for (const r of sortedReqs) allAssumedReqSet.add(r);
    assumedDetails.push({ crimebrandId: cbId, requirements: sortedReqs });
  }

  return {
    activeHighlights: Array.from(new Set(activeHighlights)),
    inactiveReasons: Array.from(new Set(inactiveReasons)),
    roleTags: Array.from(roleTagSet),
    assumedRequirements: sortAssumedRequirements(allAssumedReqSet),
    assumedDetails,
  };
}

function buildUtilityReferences(
  dataset: GameDataset,
  currentCrimebrandIds: readonly string[],
  otherAlliesExcludeIds: ReadonlySet<string>,
  strictExcludeIds: ReadonlySet<string>,
  copyLimitConflictMap: ReadonlyMap<string, readonly string[]>,
  allowedRaritySet: ReadonlySet<Rarity> | null,
  locale: Locale,
  targetConvict?: Convict
): CrimebrandUtilityReference[] {
  const currentSet = new Set(currentCrimebrandIds);
  const refs: Array<{ ref: CrimebrandUtilityReference; conflictCount: number; rarityRank: number }> = [];

  for (const cb of Object.values(dataset.crimebrands)) {
    // 未所持除外に該当する刻印は装着中であっても参考候補から隠す
    if (strictExcludeIds.has(cb.id)) {
      continue;
    }
    // 2 軸リソース＆キャラ適性フィルタ：対象キャラに無効な通常 EG・攻速・通常攻撃起点刻印を参考枠から除外
    if (isCrimebrandInaptForConvictUtility(cb, targetConvict)) {
      continue;
    }
    if (otherAlliesExcludeIds.has(cb.id) && !currentSet.has(cb.id)) {
      continue;
    }
    if (allowedRaritySet && !allowedRaritySet.has(cb.rarity) && !currentSet.has(cb.id)) {
      continue;
    }
    const roleTags = resolveCrimebrandRoleTags(cb);
    const hasUtilityTag = roleTags.some((t) => UTILITY_ROLE_TAGS.has(t));
    if (!hasUtilityTag) continue;

    const slots = normalizeCrimebrandSlots(cb.slots);
    const targetMask = slotsToMask(slots);
    const isCurrentlyEquipped = currentSet.has(cb.id);

    const conflictingIds: string[] = [];
    const keptIds: string[] = [];
    for (const curId of currentCrimebrandIds) {
      if (curId === cb.id) continue;
      const curSpec = dataset.crimebrands[curId];
      const curMask = slotsToMask(normalizeCrimebrandSlots(curSpec?.slots));
      if ((curMask & targetMask) !== 0) {
        conflictingIds.push(curId);
      } else {
        keptIds.push(curId);
      }
    }

    const slotsText = formatSlotsRoman(slots);
    let slotCompatibilityNote: string;
    if (isCurrentlyEquipped) {
      slotCompatibilityNote = translate(locale, 'engine.cbFinder.utilAlreadyEquipped');
    } else if (conflictingIds.length === 0) {
      slotCompatibilityNote = translate(locale, 'engine.cbFinder.utilFitsOpenSlots', {
        slots: slotsText,
      });
    } else {
      const others = conflictingIds
        .map((id) => resolveLocalizedText(dataset.crimebrands[id]?.name, locale, undefined, id))
        .join(', ');
      slotCompatibilityNote = translate(locale, 'engine.cbFinder.utilSwapsCurrent', {
        others,
        slots: slotsText,
      });
    }

    const suggestedLoadoutIds = isCurrentlyEquipped
      ? [...currentCrimebrandIds]
      : [...keptIds, cb.id];
    const holders = copyLimitConflictMap.get(cb.id);

    const rarityRank = cb.rarity === 'S' ? 0 : cb.rarity === 'A' ? 1 : 2;
    refs.push({
      ref: {
        crimebrandId: cb.id,
        slots,
        roleTags,
        slotCompatibilityNote,
        isCurrentlyEquipped,
        suggestedLoadoutIds,
        ...(holders && holders.length > 0 ? { copyLimitHolders: [...holders] } : {}),
      },
      conflictCount: conflictingIds.length,
      rarityRank,
    });
  }

  const compareUtilRefs = (
    a: { ref: CrimebrandUtilityReference; conflictCount: number; rarityRank: number },
    b: { ref: CrimebrandUtilityReference; conflictCount: number; rarityRank: number }
  ): number => {
    if (a.conflictCount !== b.conflictCount) return a.conflictCount - b.conflictCount;
    if (a.rarityRank !== b.rarityRank) return a.rarityRank - b.rarityRank;
    return a.ref.crimebrandId.localeCompare(b.ref.crimebrandId);
  };

  refs.sort(compareUtilRefs);

  // 装備可能な通常参考刻印の枠（MAX_UTILITY_REFERENCES）を圧迫せずに、
  // 上限競合（copyLimitHolders 付き）の参考刻印もグレーアウト＋入替試着候補として併載する
  const availableRefs = refs
    .filter((x) => !x.ref.copyLimitHolders || x.ref.copyLimitHolders.length === 0)
    .slice(0, MAX_UTILITY_REFERENCES);
  const blockedRefs = refs
    .filter((x) => Boolean(x.ref.copyLimitHolders && x.ref.copyLimitHolders.length > 0))
    .slice(0, MAX_BLOCKED_UTILITY_REFERENCES);

  return [...availableRefs, ...blockedRefs].sort(compareUtilRefs).map((x) => x.ref);
}

// 最適刻印ファインダー本体：決定論的な多軸評価とランキング結果を返す純粋関数
export function findOptimalCrimebrands(
  options: CrimebrandFinderOptions
): CrimebrandFinderResult {
  const startMs = nowMs();
  const locale: Locale = options.locale ?? DEFAULT_LOCALE;
  const { dataset, roster, chart, unitId, mode, evaluationScope } = options;
  const scoreMetric: CrimebrandFinderScoreMetric = options.scoreMetric ?? 'multiplier';
  const includeCrimebrandSlotStats =
    options.includeCrimebrandSlotStats ?? scoreMetric === 'estimated_damage';
  const assumeConditionalTriggers = Boolean(options.assumeConditionalTriggers);
  const excludeCoreBreakEffects = Boolean(options.excludeCoreBreakEffects);
  const damageTypeFilter: CrimebrandDamageTypeFilter = options.damageTypeFilter ?? 'all';
  const critMode: CritEvalMode = options.critMode ?? DEFAULT_CRIT_EVAL_MODE;
  const rawMinAllCritProb = options.minAllCritProbability ?? 0;
  const minAllCritProbability = Number.isFinite(rawMinAllCritProb)
    ? Math.max(0, Math.min(1, rawMinAllCritProb))
    : 0;
  const evalDamageOptions: DamageEvalOptions = {
    includeCrimebrandSlotStats,
    enemyDefOverride: options.enemyDefOverride,
    enemyMdfOverride: options.enemyMdfOverride,
    critMode,
    ...(excludeCoreBreakEffects ? { ignoreCoreBreakEffects: true } : {}),
  };
  const topN = Math.max(1, Math.floor(options.topN ?? DEFAULT_TOP_N));
  const maxLoadouts = Math.max(1, Math.floor(options.maxLoadouts ?? DEFAULT_MAX_LOADOUTS));

  const targetEntry = roster.entries.find((e) => e.convict_id === unitId);
  const targetConvict = dataset.convicts[unitId];
  const currentCrimebrandIds = targetEntry ? [...targetEntry.crimebrands] : [];

  const effectiveTargetAllyId: string | null =
    evaluationScope === 'target_ally'
      ? (options.targetAllyId && roster.entries.some((e) => e.convict_id === options.targetAllyId)
          ? options.targetAllyId
          : (roster.entries.find((e) => e.convict_id !== unitId)?.convict_id ?? unitId))
      : null;

  const enforceCopyLimit = options.enforceCopyLimit !== false;
  const targetOwnerId = resolveRosterUnitOwnerId(targetEntry);
  const otherAlliesCrimebrands = new Set<string>();
  const sameOwnerOtherHolders = new Map<string, string[]>();
  for (const entry of roster.entries) {
    if (entry.convict_id === unitId) continue;
    const isSameOwnerPool = resolveRosterUnitOwnerId(entry) === targetOwnerId;
    const seenOnUnit = new Set<string>();
    for (const cbId of entry.crimebrands) {
      if (seenOnUnit.has(cbId)) continue;
      seenOnUnit.add(cbId);
      otherAlliesCrimebrands.add(cbId);
      if (isSameOwnerPool) {
        const list = sameOwnerOtherHolders.get(cbId);
        if (list) {
          list.push(entry.convict_id);
        } else {
          sameOwnerOtherHolders.set(cbId, [entry.convict_id]);
        }
      }
    }
  }

  // enforceCopyLimit 有効時、対象キャラと同一 owner_id プール内で max_copies 上限まで装着中の刻印マップを構築する
  // 探索集合から消去せず評価対象へ残し、ランキング上でグレーアウト行（要入替試着）として可視化する
  const copyLimitConflictMap = new Map<string, string[]>();
  if (enforceCopyLimit) {
    for (const [cbId, holders] of sameOwnerOtherHolders.entries()) {
      const cb = dataset.crimebrands[cbId];
      if (cb?.max_copies !== undefined && holders.length >= cb.max_copies) {
        copyLimitConflictMap.set(cbId, holders);
      }
    }
  }

  const otherAlliesExcludeIds = options.excludeOtherAlliesEquipped
    ? otherAlliesCrimebrands
    : new Set<string>();
  const explicitExcludeIds = options.excludeCrimebrandIds ?? new Set<string>();
  const strictExcludeIds = new Set<string>(explicitExcludeIds);

  // 事前枝刈りの前段階で、コアブレイク専用刻印および他属性専用刻印を除外集合へ追加する
  // （'hybrid' 刻印［例: 存在しない都市］は絶対に除外せず、評価側 ignoreCoreBreakEffects で非ブレイク効果のみ正当評価する）
  let excludedCoreBreakCount = 0;
  let excludedDamageTypeCount = 0;
  if (excludeCoreBreakEffects || damageTypeFilter !== 'all') {
    for (const cb of Object.values(dataset.crimebrands)) {
      if (
        excludeCoreBreakEffects &&
        classifyCrimebrandCoreBreakDependency(cb) === 'core_break_only'
      ) {
        strictExcludeIds.add(cb.id);
        excludedCoreBreakCount += 1;
      }
      if (
        damageTypeFilter !== 'all' &&
        !matchesCrimebrandDamageTypeFilter(cb, damageTypeFilter)
      ) {
        strictExcludeIds.add(cb.id);
        excludedDamageTypeCount += 1;
      }
    }
  }

  const combinedExcludeIds = new Set<string>(otherAlliesExcludeIds);
  for (const cbId of strictExcludeIds) {
    combinedExcludeIds.add(cbId);
  }
  let excludedUnownedCount = 0;
  for (const cbId of explicitExcludeIds) {
    if (dataset.crimebrands[cbId]) {
      excludedUnownedCount += 1;
    }
  }
  const excludedCopyLimitCount = copyLimitConflictMap.size;
  const allowedRaritySet =
    options.allowedRarities && options.allowedRarities.length > 0
      ? new Set<Rarity>(options.allowedRarities)
      : null;

  // 1. 現行装備ベースラインの不発コマンド集合を 1 回だけ解決し、中立・候補タイムラインへ引き継ぐ。
  //    これにより「すでに不発のコマンド」を水増し評価せず、かつ開幕EG刻印を剥いだ中立パスでヒットが全消滅する事故や
  //    候補ごとの多重リソース再解析によるパフォーマンス劣化を完全に防ぐ。
  const neutralDataset = createSwappedDataset(dataset, roster, chart, unitId, []);
  let baselineBlockedIds: Set<string>;
  let neutralSim: ReturnType<typeof buildTimeline>;
  if (options.skipResourceFizzle) {
    baselineBlockedIds = new Set<string>();
    neutralSim = buildTimeline(neutralDataset, chart.id, locale, { skipResourceFizzle: true });
  } else if (currentCrimebrandIds.length === 0) {
    neutralSim = buildTimeline(neutralDataset, chart.id, locale);
    baselineBlockedIds = new Set(neutralSim.rejectedCommands.map((r) => r.commandId));
  } else {
    const baselineDataset = createSwappedDataset(dataset, roster, chart, unitId, currentCrimebrandIds);
    const baselineSim = buildTimeline(baselineDataset, chart.id, locale);
    baselineBlockedIds = new Set(baselineSim.rejectedCommands.map((r) => r.commandId));
    neutralSim = buildTimeline(neutralDataset, chart.id, locale, {
      skipResourceFizzle: true,
      blockedCommandIds: baselineBlockedIds,
    });
  }
  const eventPresence = collectChartEventPresence(neutralSim, unitId);
  const hasCbRequires = unitHasCrimebrandRequires(dataset, unitId);

  // 評価対象ヒット計画の事前解決
  const singleHitSpecs =
    mode === 'single_hit'
      ? resolveSingleHitSpec(
          neutralSim,
          dataset,
          unitId,
          evaluationScope,
          effectiveTargetAllyId,
          options.hitTarget
        )
      : [];

  // single_hit 用の中立スナップショットキャッシュ
  const neutralSingleSnapshots = new Map<string, BattleSnapshot>();
  for (const spec of singleHitSpecs) {
    const snapKey = `${spec.absF}:${spec.subF}:${spec.maxPriority ?? 'end'}`;
    if (!neutralSingleSnapshots.has(snapKey)) {
      neutralSingleSnapshots.set(
        snapKey,
        getStateAt(
          neutralSim,
          spec.absF,
          spec.subF,
          spec.maxPriority !== undefined ? { maxPriority: spec.maxPriority, locale } : { locale }
        )
      );
    }
  }

  // chart_total 用の中立ヒット＆スナップショット事前抽出（高速経路）
  // 同一戦闘状態のヒット（多段ヒットおよび周期 DoT ティック）を厳密集約し、
  // 100% 数値整合を維持したまま大量 DoT ティック時の評価回数を圧縮する
  interface ChartHitEvalItem {
    snapshot: BattleSnapshot;
    casterId: string;
    actionId: string;
    targetEnemyId: string;
    seq: number;
    damageTags: readonly string[];
    defenseKind?: Extract<EffectAtom, { type: 'dmg' }>['defense_kind'];
    mult: number;
    canCritOverride?: boolean;
    guaranteedCritOverride?: boolean;
    critModeSpecOverride?: CritMode;
    repeatCount: number;
    groupedMults?: number[];
    periodicDot?: PeriodicDotEvalContext;
    overflowHealAtkOverrides?: Readonly<Record<string, number>>;
  }

  // データセット内の式が参照する mark_stacks タグと core_state 細分（exposed/hidden/current_cores）を事前収集
  const stackSensitiveMarkTags = new Set<string>(['freeze_mark']);
  let coreExposedSensitive = false;
  const inspectExprSensitivity = (expr: string | undefined): void => {
    if (!expr) return;
    if (
      expr.includes('exposed') ||
      expr.includes('hidden') ||
      expr.includes('current_cores')
    ) {
      coreExposedSensitive = true;
    }
    if (expr.includes('mark_stacks')) {
      const re = /mark_stacks\.([a-zA-Z0-9_]+)/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(expr)) !== null) {
        if (m[1]) stackSensitiveMarkTags.add(m[1]);
      }
    }
  };
  for (const cb of Object.values(dataset.crimebrands)) {
    for (const mod of cb.modifiers) {
      inspectExprSensitivity(mod.condition);
      inspectExprSensitivity(mod.formula);
    }
    for (const trig of getStructuredCrimebrandTriggers(cb)) {
      for (const mod of trig.modifiers) {
        inspectExprSensitivity(mod.condition);
        inspectExprSensitivity(mod.formula);
      }
    }
  }
  for (const rEntry of roster.entries) {
    const conv = dataset.convicts[rEntry.convict_id];
    if (!conv) continue;
    for (const mod of conv.passives) {
      inspectExprSensitivity(mod.condition);
      inspectExprSensitivity(mod.formula);
    }
    for (const act of conv.actions) {
      for (const step of act.events) {
        for (const eff of step.effects) {
          if (eff.type === 'buff') {
            inspectExprSensitivity(eff.modifier.condition);
            inspectExprSensitivity(eff.modifier.formula);
          } else if (eff.type === 'field') {
            for (const mod of eff.modifiers) {
              inspectExprSensitivity(mod.condition);
              inspectExprSensitivity(mod.formula);
            }
          }
        }
      }
    }
  }

  const buildHitStateEquivKey = (
    snap: BattleSnapshot,
    casterId: string,
    actionId: string,
    targetEnemyId: string,
    defenseKind: string | undefined,
    damageTags: readonly string[],
    multKey: number | 'scaled_dot',
    periodicDot?: PeriodicDotEvalContext
  ): string => {
    const enemy = snap.enemies[targetEnemyId];
    const markEntries: Array<[string, number]> = enemy
      ? Object.entries(enemy.marks).map(([k, v]) => [k, v.stacks])
      : [];
    if (periodicDot && !markEntries.some(([k]) => k === periodicDot.sourceMark)) {
      markEntries.push([periodicDot.sourceMark, Math.max(1, periodicDot.stacksAtTick)]);
    }
    const marksPart = markEntries
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([k, stacks]) => `${k}=${stackSensitiveMarkTags.has(k) ? stacks : 1}`)
      .join(',');
    const debuffsPart = enemy
      ? enemy.debuffs
          .map(
            (d) =>
              `${d.sourceUnitId}:${d.modifier.id}:${d.stacks}:${d.transferTargetUnitId ?? ''}:${
                d.snapshotWhiteStatSwapped ?? ''
              }`
          )
          .sort()
          .join(',')
      : '';
    const alliesPart = Object.values(snap.allies)
      .sort((a, b) => a.convictId.localeCompare(b.convictId))
      .map((a) => {
        const buffs = a.activeBuffs
          .map(
            (b) =>
              `${b.sourceUnitId}:${b.modifier.id}:${b.stacks}:${b.transferTargetUnitId ?? ''}:${
                b.snapshotWhiteStatSwapped ?? ''
              }`
          )
          .sort()
          .join(',');
        return `${a.convictId}@${a.pos.x},${a.pos.y}|${a.lastUltId ?? ''}|${
          snap.ultCastCountByUnit[a.convictId] ?? 0
        }|${buffs}`;
      })
      .join(';');
    const fieldsPart = snap.fields
      .map((f) => `${f.fieldId}:${f.sourceUnitId}@${f.centerPos.x},${f.centerPos.y}`)
      .sort()
      .join(',');
    const aliveEnemiesCount = Object.values(snap.enemies).filter(
      (e) => e.appeared && !e.defeated
    ).length;
    const coreKey = !enemy
      ? ''
      : coreExposedSensitive
        ? `${enemy.coreState}:${enemy.currentCores}`
        : enemy.coreState === 'broken'
          ? 'broken'
          : 'not_broken';
    return [
      casterId,
      actionId,
      targetEnemyId,
      defenseKind ?? '',
      damageTags.join(','),
      multKey,
      periodicDot ? `${periodicDot.dotId}:${periodicDot.sourceMark}` : '',
      coreKey,
      enemy ? `${enemy.gridPos.x},${enemy.gridPos.y}` : '',
      marksPart,
      debuffsPart,
      alliesPart,
      fieldsPart,
      snap.lastMovedAllyId ?? '',
      snap.potestasCastCount,
      snap.defeatedEnemyCount,
      aliveEnemiesCount,
    ].join('#');
  };

  const accumulateGroupedHitMetrics = (
    item: ChartHitEvalItem,
    bd: DamageBreakdown
  ): { multDelta: number; estDelta: number; hasEst: boolean; countDelta: number } => {
    if (!item.groupedMults || item.groupedMults.length <= 1) {
      return {
        multDelta: bd.totalEffectiveMultiplier * item.repeatCount,
        estDelta:
          bd.estimatedDamage !== null && bd.estimatedDamage !== undefined
            ? bd.estimatedDamage * item.repeatCount
            : 0,
        hasEst: bd.estimatedDamage !== null && bd.estimatedDamage !== undefined,
        countDelta: item.repeatCount,
      };
    }
    const repMult = item.mult;
    let multDelta = 0;
    let estDelta = 0;
    const hasEst = bd.estimatedDamage !== null && bd.estimatedDamage !== undefined;
    const baseEst = bd.estimatedDamage ?? 0;
    for (const m of item.groupedMults) {
      if (m === repMult || repMult <= 0) {
        multDelta += bd.totalEffectiveMultiplier;
        if (hasEst) estDelta += baseEst;
      } else {
        const scale = m / repMult;
        multDelta += roundTo(bd.totalEffectiveMultiplier * scale, 6);
        if (hasEst) {
          estDelta += m <= 0 ? 0 : roundTo(Math.max(1, baseEst * scale), 2);
        }
      }
    }
    return { multDelta, estDelta, hasEst, countDelta: item.groupedMults.length };
  };

  const extractChartHitsFromSim = (simObj: SimulationTimeline): ChartHitEvalItem[] => {
    const hitsOut: ChartHitEvalItem[] = [];
    const hitGroupByKey = new Map<string, ChartHitEvalItem>();
    const snapCache = new Map<string, BattleSnapshot>();
    const applySnapCache = new Map<number, BattleSnapshot>();
    for (const ev of simObj.events) {
      if (ev.kind !== 'effect_hit' || ev.effect.type !== 'dmg') continue;
      if (evaluationScope === 'self' && ev.actor !== unitId) continue;
      if (evaluationScope === 'target_ally' && ev.actor !== effectiveTargetAllyId) continue;

      const tKey = `${ev.abs_f}:${ev.sub_f}:${ev.priority}`;
      let snap = snapCache.get(tKey);
      if (!snap) {
        snap = getStateAt(simObj, ev.abs_f, ev.sub_f, { maxPriority: ev.priority, locale });
        snapCache.set(tKey, snap);
      }

      let periodicDot: PeriodicDotEvalContext | undefined;
      if (ev.isPeriodicDot && ev.dotId && ev.dotSourceMark) {
        let applySnapshot: BattleSnapshot | undefined;
        if (ev.dotEvaluationMode === 'snapshot_on_apply' && ev.dotAppliedAtF !== undefined) {
          applySnapshot = applySnapCache.get(ev.dotAppliedAtF);
          if (!applySnapshot) {
            applySnapshot = getStateAt(simObj, ev.dotAppliedAtF, 0, { locale });
            applySnapCache.set(ev.dotAppliedAtF, applySnapshot);
          }
        }
        periodicDot = {
          dotId: ev.dotId,
          sourceMark: ev.dotSourceMark,
          tickIndex: ev.dotTickIndex ?? ev.seq,
          stacksAtTick: ev.dotStacksAtTick ?? 1,
          appliedAtF: ev.dotAppliedAtF ?? ev.castAbsF,
          evaluationMode: ev.dotEvaluationMode ?? 'dynamic',
          multFormula: ev.dotMultFormula,
          verificationIds: ev.dotVerificationIds,
          applySnapshot,
        };
      }

      const canGroupHit =
        !periodicDot ||
        (periodicDot.evaluationMode === 'dynamic' && !periodicDot.multFormula);

      for (const targetEnemyId of ev.targetEnemyIds) {
        const enemySnap = snap.enemies[targetEnemyId];
        if (!enemySnap || !enemySnap.appeared || !enemySnap.targetable || enemySnap.defeated) {
          continue;
        }
        // ignore_in_score（例: 【平和の彫像】）はファインダー評価スコアから完全除外
        if (enemySnap.isSummon && enemySnap.damageRouting === 'ignore_in_score') {
          continue;
        }
        // transfer_to_linked_enemy はリンク先敵が生存中のときのみ転送ヒットとして評価計上
        if (
          enemySnap.isSummon &&
          enemySnap.damageRouting === 'transfer_to_linked_enemy' &&
          enemySnap.linkedEnemyId
        ) {
          const linkedSnap = snap.enemies[enemySnap.linkedEnemyId];
          if (!linkedSnap || !linkedSnap.appeared || linkedSnap.defeated) {
            continue;
          }
        }
        const hitKey = `${ev.id}::${targetEnemyId}`;
        const preHitOverflow = simObj.hpSimulation?.preHitOverflowAtkByHitKey.get(hitKey);
        const overflowKey = preHitOverflow
          ? Object.entries(preHitOverflow)
              .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
              .map(([k, v]) => `${k}=${v}`)
              .join(',')
          : '';
        if (canGroupHit) {
          const canScaleDotMult = Boolean(
            periodicDot && ev.effect.mult > 0 && !stackSensitiveMarkTags.has(periodicDot.sourceMark)
          );
          const eqKey =
            buildHitStateEquivKey(
              snap,
              ev.actor,
              ev.actionId,
              targetEnemyId,
              ev.effect.defense_kind,
              ev.effect.damage_tags,
              canScaleDotMult ? 'scaled_dot' : ev.effect.mult,
              periodicDot
            ) +
            `|${ev.effect.can_crit ?? ''}|${ev.effect.guaranteed_crit ?? ''}|${ev.effect.crit_mode ?? ''}|${overflowKey}`;
          const existingGroup = hitGroupByKey.get(eqKey);
          if (existingGroup) {
            existingGroup.repeatCount += 1;
            if (canScaleDotMult) {
              if (!existingGroup.groupedMults) {
                existingGroup.groupedMults = [existingGroup.mult];
              }
              existingGroup.groupedMults.push(ev.effect.mult);
            }
            continue;
          }
          const groupItem: ChartHitEvalItem = {
            snapshot: snap,
            casterId: ev.actor,
            actionId: ev.actionId,
            targetEnemyId,
            seq: ev.seq,
            damageTags: ev.effect.damage_tags,
            defenseKind: ev.effect.defense_kind,
            mult: ev.effect.mult,
            ...(ev.effect.can_crit !== undefined ? { canCritOverride: ev.effect.can_crit } : {}),
            ...(ev.effect.guaranteed_crit !== undefined
              ? { guaranteedCritOverride: ev.effect.guaranteed_crit }
              : {}),
            critModeSpecOverride: ev.effect.crit_mode,
            repeatCount: 1,
            ...(canScaleDotMult ? { groupedMults: [ev.effect.mult] } : {}),
            ...(periodicDot ? { periodicDot } : {}),
            ...(preHitOverflow ? { overflowHealAtkOverrides: preHitOverflow } : {}),
          };
          hitGroupByKey.set(eqKey, groupItem);
          hitsOut.push(groupItem);
          continue;
        }
        hitsOut.push({
          snapshot: snap,
          casterId: ev.actor,
          actionId: ev.actionId,
          targetEnemyId,
          seq: ev.seq,
          damageTags: ev.effect.damage_tags,
          defenseKind: ev.effect.defense_kind,
          mult: ev.effect.mult,
          ...(ev.effect.can_crit !== undefined ? { canCritOverride: ev.effect.can_crit } : {}),
          ...(ev.effect.guaranteed_crit !== undefined
            ? { guaranteedCritOverride: ev.effect.guaranteed_crit }
            : {}),
          critModeSpecOverride: ev.effect.crit_mode,
          repeatCount: 1,
          ...(periodicDot ? { periodicDot } : {}),
          ...(preHitOverflow ? { overflowHealAtkOverrides: preHitOverflow } : {}),
        });
      }
    }
    return hitsOut;
  };

  const neutralChartHits: ChartHitEvalItem[] =
    mode === 'chart_total' ? extractChartHitsFromSim(neutralSim) : [];

  // 発動仮定モード用の安全判定コンテキストを中立スナップショットから事前構築
  let hasTargetEnemyWithCore = false;
  let hasAnyAttackerInFrontOfBearer = false;
  if (mode === 'single_hit') {
    for (const spec of singleHitSpecs) {
      const snapKey = `${spec.absF}:${spec.subF}:${spec.maxPriority ?? 'end'}`;
      const snap = neutralSingleSnapshots.get(snapKey);
      if (!snap) continue;
      if (snap.enemies[spec.enemyId]?.hasCore) {
        hasTargetEnemyWithCore = true;
      }
      const bSnap = snap.allies[unitId];
      const cSnap = snap.allies[spec.casterId];
      if (
        bSnap &&
        cSnap &&
        spec.casterId !== unitId &&
        cSnap.pos.x === bSnap.pos.x + 1 &&
        cSnap.pos.y === bSnap.pos.y
      ) {
        hasAnyAttackerInFrontOfBearer = true;
      }
    }
  } else {
    for (const item of neutralChartHits) {
      if (item.snapshot.enemies[item.targetEnemyId]?.hasCore) {
        hasTargetEnemyWithCore = true;
      }
      const bSnap = item.snapshot.allies[unitId];
      const cSnap = item.snapshot.allies[item.casterId];
      if (
        bSnap &&
        cSnap &&
        item.casterId !== unitId &&
        cSnap.pos.x === bSnap.pos.x + 1 &&
        cSnap.pos.y === bSnap.pos.y
      ) {
        hasAnyAttackerInFrontOfBearer = true;
      }
    }
  }

  const baseAssumeCapabilities: Omit<TriggerAssumptionContext, 'enabled'> = {
    // チャートに既に実移動が存在する場合は直近移動対象を仮定上書きしない（実発火優先）
    canAssumeMove: !eventPresence.hasMoveAnyAlly,
    // すでに装備者の前方マスへ評価対象アタッカーが配置済みなら仮定不要
    canAssumeFrontTile: !hasAnyAttackerInFrontOfBearer,
    canAssumeReposition: true,
    hasTargetEnemyWithCore,
    bearerCanBreakCore: convictCanBreakCore(targetConvict),
    bearerHasUltAction: Boolean(targetConvict?.actions.some((a) => a.category === 'ult')),
    bearerNoNormalAttack: targetConvict?.no_normal_attack === true,
    bearerUsesStandardEnergy: usesStandardEnergy(targetConvict),
    excludeCoreBreakEffects,
  };
  const activeAssumeCtx: TriggerAssumptionContext = {
    ...baseAssumeCapabilities,
    enabled: assumeConditionalTriggers,
  };
  const disabledAssumeCtx: TriggerAssumptionContext = {
    ...baseAssumeCapabilities,
    enabled: false,
  };
  const probeAssumeCtx: TriggerAssumptionContext = {
    ...baseAssumeCapabilities,
    enabled: true,
  };

  // 2. 合法3枠組み合わせ生成（一次イベント有無・評価指標・キャラ適性・発動仮定を加味した枝刈り＋レアリティフィルタ＋現行装備必ず含有）
  const gen = generateValidCrimebrandLoadouts(dataset.crimebrands, {
    baselineIds: currentCrimebrandIds,
    excludeCrimebrandIds: combinedExcludeIds,
    allowedRarities: options.allowedRarities,
    maxLoadouts,
    scorer: (cb) =>
      scoreCrimebrandPotential(
        cb,
        evaluationScope,
        eventPresence,
        includeCrimebrandSlotStats,
        scoreMetric,
        targetConvict,
        activeAssumeCtx,
        excludeCoreBreakEffects,
        critMode,
        minAllCritProbability
      ),
  });

  const buildAssumedConditionsForLoadout = (
    crimebrandIds: readonly string[],
    ctx: TriggerAssumptionContext
  ): AssumedConditionFlags | undefined => {
    if (!ctx.enabled) return undefined;
    const assumedTriggers: AssumedTriggerModifierInput[] = [];
    for (const cbId of crimebrandIds) {
      const cb = dataset.crimebrands[cbId];
      if (!cb) continue;
      if (cb.unique_in_team && otherAlliesCrimebrands.has(cb.id)) continue;
      for (const trig of getStructuredCrimebrandTriggers(cb)) {
        const req = mapTriggerToAssumedRequirement(trig, eventPresence, ctx);
        if (!req) continue;
        if (targetEntry && !checkRequires(trig.requires, targetEntry).satisfied) continue;
        const trigScope = triggerTargetScopeToModifierScope(trig.target_scope);
        for (const mod of trig.modifiers) {
          if (targetEntry && !checkRequires(mod.requires, targetEntry).satisfied) continue;
          const stacks = Math.min(mod.stack?.max ?? trig.max_stacks ?? 1, mod.stack?.add_stacks ?? 1);
          assumedTriggers.push({
            sourceUnitId: unitId,
            crimebrandId: cb.id,
            modifier: mod,
            effectiveScope: trigScope,
            stacks: Math.max(1, stacks),
            requirement: req,
            requiresBearer3x3: trig.target_scope === 'other_allies_3x3',
          });
        }
      }
    }
    return {
      targetUnitId: unitId,
      move: ctx.canAssumeMove,
      frontTile: ctx.canAssumeFrontTile,
      reposition: ctx.canAssumeReposition,
      assumedTriggers,
    };
  };

  // タイムライン展開結果に影響する刻印サブセット（simKey）単位でタイムラインとスナップショットをキャッシュする。
  // 例: 暗濁の洞窟 [I] × 任意の常駐 [II]/[III]（オアシス等）50通りの組み合わせで buildTimeline/getStateAt を 1 回のみ実行し
  // 100% 数値同一性を保ったまま大幅に高速化する。
  const triggeredSingleSnapCache = new Map<string, Map<string, BattleSnapshot>>();
  const triggeredChartHitsCache = new Map<string, ChartHitEvalItem[]>();

  // team_total 探索高速化：他味方ヒット（casterId !== unitId）および本人ヒット（casterId === unitId）を
  // それぞれ実際に影響し得る刻印サブセット + simKey 単位でキャッシュ再利用する（100% ビット同一）
  const teamAffectingCbIds = new Set<string>();
  const bearerSelfAffectingCbIds = new Set<string>();
  const bearerStatFormulaCbIds = new Set<string>();
  const bearerStatModifyingCbIds = new Set<string>();
  const BEARER_STAT_BUCKETS = new Set([
    'atk_pct',
    'atk_flat',
    'atk_down_pct',
    'def_pct',
    'def_flat',
    'mdf_pct',
    'mdf_flat',
    'crit_dmg',
  ]);
  const BEARER_NON_OFFENSIVE_ONLY_BUCKETS = new Set([
    'def_pct',
    'def_flat',
    'mdf_pct',
    'mdf_flat',
  ]);
  for (const cb of Object.values(dataset.crimebrands)) {
    const hasCbTeamScope = Boolean(cb.scope && cb.scope !== 'self');
    const hasTeamMod = cb.modifiers.some((m) => m.scope !== 'self' || Boolean(m.stat_transfer));
    const structuredTrigs = getStructuredCrimebrandTriggers(cb);
    const hasTeamTrig = structuredTrigs.some(
      (t) =>
        t.target_scope !== 'self' ||
        t.modifiers.some((m) => m.scope !== 'self' || Boolean(m.stat_transfer))
    );
    if (hasCbTeamScope || hasTeamMod || hasTeamTrig) {
      teamAffectingCbIds.add(cb.id);
    }
    const allMods = [...cb.modifiers, ...structuredTrigs.flatMap((t) => t.modifiers)];
    if (
      allMods.some(
        (m) =>
          (m.formula && m.formula.includes('bearer.')) ||
          (m.condition && m.condition.includes('bearer.'))
      )
    ) {
      bearerStatFormulaCbIds.add(cb.id);
    }
    const hasBearerSlotStat = Boolean(
      includeCrimebrandSlotStats &&
        cb.slot_stats &&
        Object.values(cb.slot_stats).some(
          (s) =>
            s &&
            (s.stat === 'atk_pct' ||
              s.stat === 'atk_flat' ||
              s.stat === 'def_pct' ||
              s.stat === 'def_flat' ||
              s.stat === 'mdf_pct' ||
              s.stat === 'mdf_flat' ||
              s.stat === 'hp_pct' ||
              s.stat === 'hp_flat' ||
              s.stat === 'crit_dmg')
        )
    );
    if (hasBearerSlotStat || allMods.some((m) => BEARER_STAT_BUCKETS.has(m.bucket))) {
      bearerStatModifyingCbIds.add(cb.id);
    }
    const hasSelfOffensiveSlotStat = Boolean(
      includeCrimebrandSlotStats &&
        cb.slot_stats &&
        Object.values(cb.slot_stats).some(
          (s) =>
            s &&
            s.stat !== 'hp_pct' &&
            s.stat !== 'hp_flat' &&
            s.stat !== 'def_pct' &&
            s.stat !== 'def_flat' &&
            s.stat !== 'mdf_pct' &&
            s.stat !== 'mdf_flat'
        )
    );
    const hasSelfMod = cb.modifiers.some((m) => {
      const effScope = m.scope === 'self' && cb.scope ? cb.scope : m.scope;
      return effScope !== 'other_allies' && !BEARER_NON_OFFENSIVE_ONLY_BUCKETS.has(m.bucket);
    });
    const hasSelfTrig = structuredTrigs.some(
      (t) =>
        t.target_scope !== 'other_allies' &&
        t.target_scope !== 'other_allies_3x3' &&
        t.modifiers.some((m) => !BEARER_NON_OFFENSIVE_ONLY_BUCKETS.has(m.bucket))
    );
    if (hasSelfOffensiveSlotStat || hasSelfMod || hasSelfTrig) {
      bearerSelfAffectingCbIds.add(cb.id);
    }
  }
  const otherAlliesUniqueCbIds = new Set<string>();
  for (const rEntry of roster.entries) {
    if (rEntry.convict_id === unitId) continue;
    for (const cbId of rEntry.crimebrands) {
      if (dataset.crimebrands[cbId]?.unique_in_team) {
        otherAlliesUniqueCbIds.add(cbId);
      }
    }
  }
  const hasCurrentStatTransferFromUnit = neutralChartHits.some((item) => {
    for (const ally of Object.values(item.snapshot.allies)) {
      for (const b of ally.activeBuffs) {
        if (
          (b.modifier.stat_transfer &&
            (b.modifier.stat_transfer.stat_basis === 'current_atk' ||
              b.modifier.stat_transfer.stat_basis === 'current_hp' ||
              b.modifier.stat_transfer.stat_basis === 'crit_dmg_total')) ||
          b.modifier.overflow_heal_to_atk_ratio !== undefined ||
          (b.modifier.overflow_heal_to_atk_ratios_by_level !== undefined &&
            b.modifier.overflow_heal_to_atk_ratios_by_level.length > 0)
        ) {
          return true;
        }
      }
    }
    return false;
  });

  const canUseNonBearerCache =
    mode === 'chart_total' &&
    evaluationScope === 'team_total' &&
    !hasCbRequires &&
    !hasCurrentStatTransferFromUnit &&
    neutralChartHits.some((h) => h.casterId !== unitId);

  const canUseSelfBearerCache =
    mode === 'chart_total' &&
    evaluationScope === 'self' &&
    !hasCbRequires &&
    !hasCurrentStatTransferFromUnit &&
    neutralChartHits.length > 0;

  const mergeCritSummaries = (
    a: CritProbabilitySummary,
    b: CritProbabilitySummary
  ): CritProbabilitySummary => {
    const allCritProbability = Math.max(0, Math.min(1, a.allCritProbability * b.allCritProbability));
    const allMissProbability = Math.max(0, Math.min(1, a.allMissProbability * b.allMissProbability));
    let minCritRateHit = a.minCritRateHit;
    if (
      b.minCritRateHit &&
      (!minCritRateHit ||
        b.minCritRateHit.effectiveCritRate < minCritRateHit.effectiveCritRate - 1e-9 ||
        (Math.abs(b.minCritRateHit.effectiveCritRate - minCritRateHit.effectiveCritRate) <= 1e-9 &&
          (b.minCritRateHit.absF < minCritRateHit.absF ||
            (b.minCritRateHit.absF === minCritRateHit.absF &&
              b.minCritRateHit.subF < minCritRateHit.subF))))
    ) {
      minCritRateHit = b.minCritRateHit;
    }
    return {
      critMode,
      totalHitCount: a.totalHitCount + b.totalHitCount,
      critCapableHitCount: a.critCapableHitCount + b.critCapableHitCount,
      critEligibleHitCount: a.critEligibleHitCount + b.critEligibleHitCount,
      guaranteedOrFullCritHitCount:
        a.guaranteedOrFullCritHitCount + b.guaranteedOrFullCritHitCount,
      uncertainCritHitCount: a.uncertainCritHitCount + b.uncertainCritHitCount,
      zeroRateCritCapableHitCount: a.zeroRateCritCapableHitCount + b.zeroRateCritCapableHitCount,
      allCritProbability,
      expectedAllCritAttempts: allCritProbability > 0 ? roundTo(1 / allCritProbability, 2) : null,
      allMissProbability,
      minCritRateHit,
    };
  };

  interface CachedNonBearerResult {
    multTotal: number;
    estDmgSum: number;
    hasAnyEstDmg: boolean;
    hitCount: number;
    breakdowns: DamageBreakdown[];
    critSummary: CritProbabilitySummary;
  }
  const nonBearerCacheByKey = new Map<string, CachedNonBearerResult>();
  const bearerCacheByKey = new Map<string, CachedNonBearerResult>();

  let fullSimCount = 0;
  let fastPathCount = 0;

  const evaluateLoadout = (
    loadout: CrimebrandLoadout,
    ctxOverride?: TriggerAssumptionContext
  ): {
    score: number;
    multiplierScore: number;
    estimatedDamage: number | null;
    breakdowns: DamageBreakdown[];
    hitCount: number;
    critSummary: CritProbabilitySummary;
    assumedTriggers?: readonly AssumedTriggerModifierInput[];
  } => {
    const ctxToUse = ctxOverride ?? activeAssumeCtx;
    const assumedConditions = buildAssumedConditionsForLoadout(loadout.crimebrandIds, ctxToUse);
    const mergedEvalOptions: DamageEvalOptions = assumedConditions
      ? { ...evalDamageOptions, assumedConditions }
      : evalDamageOptions;

    const candDataset = createSwappedDataset(
      dataset,
      roster,
      chart,
      unitId,
      loadout.crimebrandIds
    );
    const triggeredIds = loadout.crimebrandIds.filter((cbId) =>
      crimebrandRequiresFullSimulation(
        dataset.crimebrands[cbId],
        eventPresence,
        excludeCoreBreakEffects
      )
    );
    const needsRebuild = hasCbRequires || triggeredIds.length > 0;
    const simKey = hasCbRequires ? loadout.key : triggeredIds.join('\0');

    const finalizeMetrics = (
      breakdowns: DamageBreakdown[],
      critInputs: readonly CritProbabilityHitInput[]
    ): {
      score: number;
      multiplierScore: number;
      estimatedDamage: number | null;
      breakdowns: DamageBreakdown[];
      hitCount: number;
      critSummary: CritProbabilitySummary;
      assumedTriggers?: readonly AssumedTriggerModifierInput[];
    } => {
      let multTotal = 0;
      let estDmgSum = 0;
      let hasAnyEstDmg = false;
      for (const bd of breakdowns) {
        multTotal += bd.totalEffectiveMultiplier;
        if (bd.estimatedDamage !== null && bd.estimatedDamage !== undefined) {
          estDmgSum += bd.estimatedDamage;
          hasAnyEstDmg = true;
        }
      }
      const roundedMult = roundTo(multTotal, 6);
      const roundedEstDmg = hasAnyEstDmg ? roundTo(estDmgSum, 2) : null;
      const score =
        scoreMetric === 'estimated_damage' ? (roundedEstDmg ?? 0) : roundedMult;
      const critSummary = summarizeCritProbabilities(critInputs, critMode);
      return {
        score,
        multiplierScore: roundedMult,
        estimatedDamage: roundedEstDmg,
        breakdowns,
        hitCount: breakdowns.length,
        critSummary,
        assumedTriggers: assumedConditions?.assumedTriggers,
      };
    };

    if (mode === 'single_hit') {
      if (singleHitSpecs.length === 0) {
        return {
          score: 0,
          multiplierScore: 0,
          estimatedDamage: null,
          breakdowns: [],
          hitCount: 0,
          critSummary: summarizeCritProbabilities([], critMode),
        };
      }
      let snapMap = neutralSingleSnapshots;
      if (needsRebuild) {
        const cached = triggeredSingleSnapCache.get(simKey);
        if (cached) {
          snapMap = cached;
          fastPathCount += 1;
        } else {
          fullSimCount += 1;
          const simForKey = buildTimeline(candDataset, chart.id, locale, {
            skipResourceFizzle: true,
            blockedCommandIds: baselineBlockedIds,
          });
          const builtMap = new Map<string, BattleSnapshot>();
          for (const spec of singleHitSpecs) {
            const snapKey = `${spec.absF}:${spec.subF}:${spec.maxPriority ?? 'end'}`;
            if (!builtMap.has(snapKey)) {
              builtMap.set(
                snapKey,
                getStateAt(
                  simForKey,
                  spec.absF,
                  spec.subF,
                  spec.maxPriority !== undefined
                    ? { maxPriority: spec.maxPriority, locale }
                    : { locale }
                )
              );
            }
          }
          triggeredSingleSnapCache.set(simKey, builtMap);
          snapMap = builtMap;
        }
      } else {
        fastPathCount += 1;
      }

      const breakdowns: DamageBreakdown[] = [];
      const singleCritInputs: CritProbabilityHitInput[] = [];
      for (const spec of singleHitSpecs) {
        const snapKey = `${spec.absF}:${spec.subF}:${spec.maxPriority ?? 'end'}`;
        const snap = snapMap.get(snapKey)!;
        const bd = evaluateDamageBreakdown(
          snap,
          candDataset.rules,
          candDataset,
          spec.casterId,
          spec.actionId,
          spec.enemyId,
          {
            seq: spec.seq,
            damageTagsOverride: spec.damageTagsOverride,
            defenseKindOverride: spec.defenseKindOverride,
            baseMultiplierOverride: spec.baseMultiplierOverride,
            ...(spec.canCritOverride !== undefined
              ? { canCritOverride: spec.canCritOverride }
              : {}),
            ...(spec.guaranteedCritOverride !== undefined
              ? { guaranteedCritOverride: spec.guaranteedCritOverride }
              : {}),
            ...(spec.critModeSpecOverride !== undefined
              ? { critModeSpecOverride: spec.critModeSpecOverride }
              : {}),
            locale,
            skipDependencies: true,
            skipVerification: true,
            ...mergedEvalOptions,
          }
        );
        breakdowns.push(bd);
        singleCritInputs.push({
          absF: spec.absF,
          subF: spec.subF,
          casterId: spec.casterId,
          actionId: spec.actionId,
          targetEnemyId: spec.enemyId,
          critContext: bd.critContext,
        });
      }

      return finalizeMetrics(breakdowns, singleCritInputs);
    }

    // mode === 'chart_total'
    let chartHitsToEval = neutralChartHits;
    if (needsRebuild) {
      const cachedHits = triggeredChartHitsCache.get(simKey);
      if (cachedHits) {
        chartHitsToEval = cachedHits;
        fastPathCount += 1;
      } else {
        fullSimCount += 1;
        const candSim = buildTimeline(candDataset, chart.id, locale, {
          skipResourceFizzle: true,
          blockedCommandIds: baselineBlockedIds,
        });
        chartHitsToEval = extractChartHitsFromSim(candSim);
        triggeredChartHitsCache.set(simKey, chartHitsToEval);
      }
    } else {
      fastPathCount += 1;
    }

    if (canUseNonBearerCache) {
      const hasBearerFormula = loadout.crimebrandIds.some((id) => bearerStatFormulaCbIds.has(id));
      const relevantTeamCbIds = loadout.crimebrandIds.filter(
        (id) =>
          teamAffectingCbIds.has(id) ||
          otherAlliesUniqueCbIds.has(id) ||
          (hasBearerFormula && bearerStatModifyingCbIds.has(id))
      );
      const assumedTeamTrigKey = (assumedConditions?.assumedTriggers ?? [])
        .filter((t) => t.effectiveScope !== 'self' || hasBearerFormula)
        .map((t) => `${t.crimebrandId}:${t.modifier.id}:${t.stacks}`)
        .join(',');
      const nonBearerCacheKey = `${needsRebuild ? simKey : ''}||${relevantTeamCbIds.join(',')}||${assumedTeamTrigKey}||${
        assumedConditions ? `${Number(assumedConditions.move)}${Number(assumedConditions.frontTile)}${Number(assumedConditions.reposition)}` : ''
      }`;

      let nonBearerRes = nonBearerCacheByKey.get(nonBearerCacheKey);
      if (!nonBearerRes) {
        let nbMult = 0;
        let nbEst = 0;
        let nbHasEst = false;
        let nbCount = 0;
        const nbBds: DamageBreakdown[] = [];
        const nbCritInputs: CritProbabilityHitInput[] = [];
        for (const item of chartHitsToEval) {
          if (item.casterId === unitId) continue;
          const bd = evaluateDamageBreakdown(
            item.snapshot,
            candDataset.rules,
            candDataset,
            item.casterId,
            item.actionId,
            item.targetEnemyId,
            {
              seq: item.seq,
              damageTagsOverride: item.damageTags,
              defenseKindOverride: item.defenseKind,
              baseMultiplierOverride: item.mult,
              ...(item.canCritOverride !== undefined
                ? { canCritOverride: item.canCritOverride }
                : {}),
              ...(item.guaranteedCritOverride !== undefined
                ? { guaranteedCritOverride: item.guaranteedCritOverride }
                : {}),
              ...(item.critModeSpecOverride !== undefined
                ? { critModeSpecOverride: item.critModeSpecOverride }
                : {}),
              locale,
              skipDependencies: true,
              skipVerification: true,
              ...(item.periodicDot ? { periodicDot: item.periodicDot } : {}),
              ...mergedEvalOptions,
            }
          );
          nbBds.push(bd);
          nbCritInputs.push({
            absF: item.snapshot.absF,
            subF: item.snapshot.subF,
            casterId: item.casterId,
            actionId: item.actionId,
            targetEnemyId: item.targetEnemyId,
            critContext: bd.critContext,
            repeatCount: item.repeatCount,
          });
          const gm = accumulateGroupedHitMetrics(item, bd);
          nbMult += gm.multDelta;
          nbCount += gm.countDelta;
          if (gm.hasEst) {
            nbEst += gm.estDelta;
            nbHasEst = true;
          }
        }
        nonBearerRes = {
          multTotal: nbMult,
          estDmgSum: nbEst,
          hasAnyEstDmg: nbHasEst,
          hitCount: nbCount,
          breakdowns: nbBds,
          critSummary: summarizeCritProbabilities(nbCritInputs, critMode),
        };
        nonBearerCacheByKey.set(nonBearerCacheKey, nonBearerRes);
      }

      const relevantBearerCbIds = loadout.crimebrandIds.filter(
        (id) =>
          bearerSelfAffectingCbIds.has(id) ||
          otherAlliesUniqueCbIds.has(id) ||
          (hasBearerFormula && bearerStatModifyingCbIds.has(id))
      );
      const assumedBearerTrigKey = (assumedConditions?.assumedTriggers ?? [])
        .map((t) => `${t.crimebrandId}:${t.modifier.id}:${t.stacks}`)
        .join(',');
      const bearerCacheKey = `${needsRebuild ? simKey : ''}||${relevantBearerCbIds.join(',')}||${assumedBearerTrigKey}||${
        assumedConditions
          ? `${Number(assumedConditions.move)}${Number(assumedConditions.frontTile)}${Number(assumedConditions.reposition)}`
          : ''
      }`;
      let bearerRes = bearerCacheByKey.get(bearerCacheKey);
      if (!bearerRes) {
        let bMult = 0;
        let bEst = 0;
        let bHasEst = false;
        let bCount = 0;
        const bBds: DamageBreakdown[] = [];
        const bCritInputs: CritProbabilityHitInput[] = [];
        for (const item of chartHitsToEval) {
          if (item.casterId !== unitId) continue;
          const bd = evaluateDamageBreakdown(
            item.snapshot,
            candDataset.rules,
            candDataset,
            item.casterId,
            item.actionId,
            item.targetEnemyId,
            {
              seq: item.seq,
              damageTagsOverride: item.damageTags,
              defenseKindOverride: item.defenseKind,
              baseMultiplierOverride: item.mult,
              ...(item.canCritOverride !== undefined
                ? { canCritOverride: item.canCritOverride }
                : {}),
              ...(item.guaranteedCritOverride !== undefined
                ? { guaranteedCritOverride: item.guaranteedCritOverride }
                : {}),
              ...(item.critModeSpecOverride !== undefined
                ? { critModeSpecOverride: item.critModeSpecOverride }
                : {}),
              locale,
              skipDependencies: true,
              skipVerification: true,
              ...(item.periodicDot ? { periodicDot: item.periodicDot } : {}),
              ...(item.overflowHealAtkOverrides
                ? { overflowHealAtkOverrides: item.overflowHealAtkOverrides }
                : {}),
              ...mergedEvalOptions,
            }
          );
          bBds.push(bd);
          bCritInputs.push({
            absF: item.snapshot.absF,
            subF: item.snapshot.subF,
            casterId: item.casterId,
            actionId: item.actionId,
            targetEnemyId: item.targetEnemyId,
            critContext: bd.critContext,
            repeatCount: item.repeatCount,
          });
          const gm = accumulateGroupedHitMetrics(item, bd);
          bMult += gm.multDelta;
          bCount += gm.countDelta;
          if (gm.hasEst) {
            bEst += gm.estDelta;
            bHasEst = true;
          }
        }
        bearerRes = {
          multTotal: bMult,
          estDmgSum: bEst,
          hasAnyEstDmg: bHasEst,
          hitCount: bCount,
          breakdowns: bBds,
          critSummary: summarizeCritProbabilities(bCritInputs, critMode),
        };
        bearerCacheByKey.set(bearerCacheKey, bearerRes);
      }

      const multTotal = nonBearerRes.multTotal + bearerRes.multTotal;
      const estDmgSum = nonBearerRes.estDmgSum + bearerRes.estDmgSum;
      const hasAnyEstDmg = nonBearerRes.hasAnyEstDmg || bearerRes.hasAnyEstDmg;
      const hitCount = nonBearerRes.hitCount + bearerRes.hitCount;
      const breakdowns: DamageBreakdown[] = [...nonBearerRes.breakdowns, ...bearerRes.breakdowns];
      const critSummary = mergeCritSummaries(nonBearerRes.critSummary, bearerRes.critSummary);
      const roundedMult = roundTo(multTotal, 6);
      const roundedEstDmg = hasAnyEstDmg ? roundTo(estDmgSum, 2) : null;
      const score = scoreMetric === 'estimated_damage' ? (roundedEstDmg ?? 0) : roundedMult;
      return {
        score,
        multiplierScore: roundedMult,
        estimatedDamage: roundedEstDmg,
        breakdowns,
        hitCount,
        critSummary,
        assumedTriggers: assumedConditions?.assumedTriggers,
      };
    }

    if (canUseSelfBearerCache) {
      const hasBearerFormula = loadout.crimebrandIds.some((id) => bearerStatFormulaCbIds.has(id));
      const relevantBearerCbIds = loadout.crimebrandIds.filter(
        (id) =>
          bearerSelfAffectingCbIds.has(id) ||
          otherAlliesUniqueCbIds.has(id) ||
          (hasBearerFormula && bearerStatModifyingCbIds.has(id))
      );
      const assumedBearerTrigKey = (assumedConditions?.assumedTriggers ?? [])
        .map((t) => `${t.crimebrandId}:${t.modifier.id}:${t.stacks}`)
        .join(',');
      const bearerCacheKey = `${needsRebuild ? simKey : ''}||${relevantBearerCbIds.join(',')}||${assumedBearerTrigKey}||${
        assumedConditions
          ? `${Number(assumedConditions.move)}${Number(assumedConditions.frontTile)}${Number(assumedConditions.reposition)}`
          : ''
      }`;
      let bearerRes = bearerCacheByKey.get(bearerCacheKey);
      if (!bearerRes) {
        let bMult = 0;
        let bEst = 0;
        let bHasEst = false;
        let bCount = 0;
        const bBds: DamageBreakdown[] = [];
        const bCritInputs: CritProbabilityHitInput[] = [];
        for (const item of chartHitsToEval) {
          const bd = evaluateDamageBreakdown(
            item.snapshot,
            candDataset.rules,
            candDataset,
            item.casterId,
            item.actionId,
            item.targetEnemyId,
            {
              seq: item.seq,
              damageTagsOverride: item.damageTags,
              defenseKindOverride: item.defenseKind,
              baseMultiplierOverride: item.mult,
              ...(item.canCritOverride !== undefined
                ? { canCritOverride: item.canCritOverride }
                : {}),
              ...(item.guaranteedCritOverride !== undefined
                ? { guaranteedCritOverride: item.guaranteedCritOverride }
                : {}),
              ...(item.critModeSpecOverride !== undefined
                ? { critModeSpecOverride: item.critModeSpecOverride }
                : {}),
              locale,
              skipDependencies: true,
              skipVerification: true,
              ...(item.periodicDot ? { periodicDot: item.periodicDot } : {}),
              ...(item.overflowHealAtkOverrides
                ? { overflowHealAtkOverrides: item.overflowHealAtkOverrides }
                : {}),
              ...mergedEvalOptions,
            }
          );
          bBds.push(bd);
          bCritInputs.push({
            absF: item.snapshot.absF,
            subF: item.snapshot.subF,
            casterId: item.casterId,
            actionId: item.actionId,
            targetEnemyId: item.targetEnemyId,
            critContext: bd.critContext,
            repeatCount: item.repeatCount,
          });
          const gm = accumulateGroupedHitMetrics(item, bd);
          bMult += gm.multDelta;
          bCount += gm.countDelta;
          if (gm.hasEst) {
            bEst += gm.estDelta;
            bHasEst = true;
          }
        }
        bearerRes = {
          multTotal: bMult,
          estDmgSum: bEst,
          hasAnyEstDmg: bHasEst,
          hitCount: bCount,
          breakdowns: bBds,
          critSummary: summarizeCritProbabilities(bCritInputs, critMode),
        };
        bearerCacheByKey.set(bearerCacheKey, bearerRes);
      }
      const roundedMult = roundTo(bearerRes.multTotal, 6);
      const roundedEstDmg = bearerRes.hasAnyEstDmg ? roundTo(bearerRes.estDmgSum, 2) : null;
      const score = scoreMetric === 'estimated_damage' ? (roundedEstDmg ?? 0) : roundedMult;
      return {
        score,
        multiplierScore: roundedMult,
        estimatedDamage: roundedEstDmg,
        breakdowns: bearerRes.breakdowns,
        hitCount: bearerRes.hitCount,
        critSummary: bearerRes.critSummary,
        assumedTriggers: assumedConditions?.assumedTriggers,
      };
    }

    const breakdowns: DamageBreakdown[] = [];
    const chartCritInputs: CritProbabilityHitInput[] = [];
    let multTotal = 0;
    let estDmgSum = 0;
    let hasAnyEstDmg = false;
    let hitCount = 0;
    for (const item of chartHitsToEval) {
      const bd = evaluateDamageBreakdown(
        item.snapshot,
        candDataset.rules,
        candDataset,
        item.casterId,
        item.actionId,
        item.targetEnemyId,
        {
          seq: item.seq,
          damageTagsOverride: item.damageTags,
          defenseKindOverride: item.defenseKind,
          baseMultiplierOverride: item.mult,
          ...(item.canCritOverride !== undefined ? { canCritOverride: item.canCritOverride } : {}),
          ...(item.guaranteedCritOverride !== undefined
            ? { guaranteedCritOverride: item.guaranteedCritOverride }
            : {}),
          ...(item.critModeSpecOverride !== undefined
            ? { critModeSpecOverride: item.critModeSpecOverride }
            : {}),
          locale,
          skipDependencies: true,
          skipVerification: true,
          ...(item.periodicDot ? { periodicDot: item.periodicDot } : {}),
          ...(item.overflowHealAtkOverrides
            ? { overflowHealAtkOverrides: item.overflowHealAtkOverrides }
            : {}),
          ...mergedEvalOptions,
        }
      );
      breakdowns.push(bd);
      chartCritInputs.push({
        absF: item.snapshot.absF,
        subF: item.snapshot.subF,
        casterId: item.casterId,
        actionId: item.actionId,
        targetEnemyId: item.targetEnemyId,
        critContext: bd.critContext,
        repeatCount: item.repeatCount,
      });
      const gm = accumulateGroupedHitMetrics(item, bd);
      multTotal += gm.multDelta;
      hitCount += gm.countDelta;
      if (gm.hasEst) {
        estDmgSum += gm.estDelta;
        hasAnyEstDmg = true;
      }
    }

    const roundedMult = roundTo(multTotal, 6);
    const roundedEstDmg = hasAnyEstDmg ? roundTo(estDmgSum, 2) : null;
    const score = scoreMetric === 'estimated_damage' ? (roundedEstDmg ?? 0) : roundedMult;
    const critSummary = summarizeCritProbabilities(chartCritInputs, critMode);
    return {
      score,
      multiplierScore: roundedMult,
      estimatedDamage: roundedEstDmg,
      breakdowns,
      hitCount,
      critSummary,
      assumedTriggers: assumedConditions?.assumedTriggers,
    };
  };

  interface RawEvaluated {
    loadout: CrimebrandLoadout;
    score: number;
    multiplierScore: number;
    estimatedDamage: number | null;
    hitCount: number;
    critSummary: CritProbabilitySummary;
    breakdowns: DamageBreakdown[];
    assumedTriggers?: readonly AssumedTriggerModifierInput[];
    assumedRequirements: AssumedActionRequirement[];
    assumedReqKey: string;
    summary?: ReturnType<typeof summarizeLoadoutTraces>;
  }

  const ensureSummary = (item: RawEvaluated): ReturnType<typeof summarizeLoadoutTraces> => {
    if (!item.summary) {
      item.summary = summarizeLoadoutTraces(
        item.loadout.crimebrandIds,
        item.breakdowns,
        dataset,
        unitId,
        otherAlliesCrimebrands,
        locale,
        scoreMetric,
        item.assumedTriggers
      );
    }
    return item.summary;
  };

  const extractFastAssumedReqs = (
    breakdowns: readonly DamageBreakdown[]
  ): AssumedActionRequirement[] => {
    if (!assumeConditionalTriggers) return [];
    const reqSet = new Set<AssumedActionRequirement>();
    for (const bd of breakdowns) {
      for (const bucket of bd.buckets) {
        for (const entry of bucket.entries) {
          if (
            entry.sourceUnitId === unitId &&
            entry.sourceType === 'crimebrand' &&
            entry.status === 'active' &&
            entry.assumedRequirements
          ) {
            for (const req of entry.assumedRequirements) {
              reqSet.add(req);
            }
          }
        }
      }
    }
    const order: AssumedActionRequirement[] = [
      'move',
      'front_tile',
      'reposition',
      'potestas',
      'ult',
      'core_break',
      'enemy_defeat',
    ];
    return order.filter((r) => reqSet.has(r));
  };

  const evaluatedList: RawEvaluated[] = [];
  const evaluatedKeyMap = new Map<string, RawEvaluated>();
  let baselineEval: RawEvaluated | null = null;
  let evaluatedHitCount = 0;

  const evalAndRecord = (loadout: CrimebrandLoadout): RawEvaluated => {
    const ev = evaluateLoadout(loadout);
    if (ev.hitCount > evaluatedHitCount) {
      evaluatedHitCount = ev.hitCount;
    }
    const assumedRequirements = extractFastAssumedReqs(ev.breakdowns);
    const item: RawEvaluated = {
      loadout,
      score: ev.score,
      multiplierScore: ev.multiplierScore,
      estimatedDamage: ev.estimatedDamage,
      hitCount: ev.hitCount,
      critSummary: ev.critSummary,
      breakdowns: ev.breakdowns,
      assumedTriggers: ev.assumedTriggers,
      assumedRequirements,
      assumedReqKey: assumedRequirements.join(','),
    };
    evaluatedList.push(item);
    evaluatedKeyMap.set(loadout.key, item);
    if (loadout.isBaseline) {
      baselineEval = item;
    }
    return item;
  };

  for (const loadout of gen.loadouts) {
    evalAndRecord(loadout);
  }

  // 万一 baseline が不正スロット等で loadouts に無かった場合の安全フォールバック
  const baselineKeyStr =
    currentCrimebrandIds.length > 0
      ? [...new Set(currentCrimebrandIds)].sort((a, b) => a.localeCompare(b)).join('\0')
      : '';
  if (!baselineEval) {
    const fallbackLoadout: CrimebrandLoadout = {
      crimebrandIds: currentCrimebrandIds,
      occupiedSlots: maskToSlots(
        currentCrimebrandIds.reduce((m, id) => {
          const cb = dataset.crimebrands[id];
          return cb ? m | slotsToMask(normalizeCrimebrandSlots(cb.slots)) : m;
        }, 0)
      ),
      key: baselineKeyStr,
      isBaseline: true,
    };
    const ev = evaluateLoadout(fallbackLoadout);
    const assumedRequirements = extractFastAssumedReqs(ev.breakdowns);
    baselineEval = {
      loadout: fallbackLoadout,
      score: ev.score,
      multiplierScore: ev.multiplierScore,
      estimatedDamage: ev.estimatedDamage,
      hitCount: ev.hitCount,
      critSummary: ev.critSummary,
      breakdowns: ev.breakdowns,
      assumedTriggers: ev.assumedTriggers,
      assumedRequirements,
      assumedReqKey: assumedRequirements.join(','),
    };
  }

  const baselineScore = baselineEval.score;

  // 現行装備（baseline）が未所持刻印を含む場合でも baseline 比較基準は維持しつつ、
  // ランキング候補からは未所持刻印を含むセットを厳格除外する。
  // 一方、同プール他味方が装備中の 1 セット限定刻印は探索集合から消さず、
  // isCopyLimitBlocked フラグ付きのグレーアウト候補（要入替試着）として上位帯へ混ぜて可視化する。
  interface AnnotatedEvaluated extends RawEvaluated {
    copyLimitConflicts: CrimebrandCopyLimitConflict[];
    isCopyLimitBlocked: boolean;
  }

  const annotateItem = (item: RawEvaluated): AnnotatedEvaluated => {
    const conflicts: CrimebrandCopyLimitConflict[] = [];
    if (enforceCopyLimit && copyLimitConflictMap.size > 0) {
      for (const cbId of item.loadout.crimebrandIds) {
        const holders = copyLimitConflictMap.get(cbId);
        if (holders && holders.length > 0) {
          conflicts.push({ crimebrandId: cbId, holderUnitIds: [...holders] });
        }
      }
    }
    return {
      ...item,
      copyLimitConflicts: conflicts,
      isCopyLimitBlocked: conflicts.length > 0,
    };
  };

  // 決定論的ソート：スコア降順 →（全クリ時は全クリ達成確率降順）→ 装備可能優先 → 現行装備優先 → 要仮定操作数昇順 → スロット充足数降順 → ID 辞書順
  const compareEvaluated = (a: AnnotatedEvaluated, b: AnnotatedEvaluated): number => {
    if (Math.abs(b.score - a.score) > 1e-9) {
      return b.score - a.score;
    }
    if (
      critMode === 'all_crit' &&
      Math.abs(b.critSummary.allCritProbability - a.critSummary.allCritProbability) > 1e-9
    ) {
      return b.critSummary.allCritProbability - a.critSummary.allCritProbability;
    }
    if (a.isCopyLimitBlocked !== b.isCopyLimitBlocked) {
      return a.isCopyLimitBlocked ? 1 : -1;
    }
    if (a.loadout.isBaseline !== b.loadout.isBaseline) {
      return a.loadout.isBaseline ? -1 : 1;
    }
    if (a.assumedRequirements.length !== b.assumedRequirements.length) {
      return a.assumedRequirements.length - b.assumedRequirements.length;
    }
    if (b.loadout.occupiedSlots.length !== a.loadout.occupiedSlots.length) {
      return b.loadout.occupiedSlots.length - a.loadout.occupiedSlots.length;
    }
    return a.loadout.crimebrandIds.join(',').localeCompare(b.loadout.crimebrandIds.join(','));
  };

  // 増分ゼロ余り枠（パディング）の最小コア代表集約：
  // 同一スコア（差 <= 1e-6）・同一ブロック状態・同一 assumedRequirements 集合において、
  // 非空の真部分集合 S ⊂ L が存在する場合、追加刻印 L \ S は +0 パディングのため L を折りたたみ S を代表として残す。
  // 全クリモード時は、最低全クリ確率足切りを折りたたみ前段で適用し、かつ全クリ確率を引き上げる純クリ率刻印をパディング扱いしない。
  // 単一刻印（L.length <= 1）および現行装備 L 自体は既存比較・未発動理由表示を壊さないため保持する。
  const isStrictSubsetIds = (
    subsetIds: readonly string[],
    supersetSet: ReadonlySet<string>
  ): boolean => {
    if (subsetIds.length === 0 || subsetIds.length >= supersetSet.size) return false;
    for (const id of subsetIds) {
      if (!supersetSet.has(id)) return false;
    }
    return true;
  };

  let excludedByMinAllCritProbCount = 0;

  const buildCollapsedPool = (): AnnotatedEvaluated[] => {
    const afterStrictExclude =
      strictExcludeIds.size > 0
        ? evaluatedList.filter(
            (item) => !item.loadout.crimebrandIds.some((id) => strictExcludeIds.has(id))
          )
        : evaluatedList;
    let filtered = afterStrictExclude;
    if (critMode === 'all_crit' && minAllCritProbability > 0) {
      filtered = afterStrictExclude.filter(
        (item) => item.critSummary.allCritProbability >= minAllCritProbability - 1e-9
      );
      excludedByMinAllCritProbCount = afterStrictExclude.length - filtered.length;
    } else {
      excludedByMinAllCritProbCount = 0;
    }
    const annotated = filtered.map(annotateItem);

    const byParityGroup = new Map<string, AnnotatedEvaluated[]>();
    for (const item of annotated) {
      const gk = `${item.isCopyLimitBlocked ? 1 : 0}|${item.assumedReqKey}`;
      const list = byParityGroup.get(gk);
      if (list) list.push(item);
      else byParityGroup.set(gk, [item]);
    }

    return annotated
      .filter((cand) => {
        if (cand.loadout.crimebrandIds.length <= 1 || cand.loadout.isBaseline) {
          return true;
        }
        const gk = `${cand.isCopyLimitBlocked ? 1 : 0}|${cand.assumedReqKey}`;
        const peers = byParityGroup.get(gk) ?? [];
        const candSet = new Set(cand.loadout.crimebrandIds);
        for (const peer of peers) {
          if (peer === cand) continue;
          if (peer.loadout.crimebrandIds.length === 0) continue;
          if (peer.loadout.crimebrandIds.length >= cand.loadout.crimebrandIds.length) continue;
          if (Math.abs(peer.score - cand.score) > 1e-6) continue;
          if (
            critMode === 'all_crit' &&
            peer.critSummary.allCritProbability < cand.critSummary.allCritProbability - 1e-9
          ) {
            continue;
          }
          if (isStrictSubsetIds(peer.loadout.crimebrandIds, candSet)) {
            return false;
          }
        }
        return true;
      })
      .sort(compareEvaluated);
  };

  // 事前枝刈りで最小コア真部分集合（例: [murky_cavern, oasis], [justice], [afterglow]）が落ちていた場合、
  // 折りたたみ後の上位候補（topN + ブロック余裕分）に対して真部分集合を simKey キャッシュ経由で補完評価し、
  // 増分ゼロの余り枠パディングが上位へ 1 件も残らないことを反復保証する
  let rankingPool = buildCollapsedPool();
  const closureWindow = topN + MAX_BLOCKED_RANKING_CANDIDATES + 10;
  let subsetGuard = 0;
  for (let iter = 0; iter < 3 && subsetGuard < 80; iter += 1) {
    let addedAny = false;
    const topSlice = rankingPool.slice(0, closureWindow);
    for (const cand of topSlice) {
      if (cand.loadout.crimebrandIds.length < 2 || cand.loadout.isBaseline) continue;
      for (let i = 0; i < cand.loadout.crimebrandIds.length; i += 1) {
        if (subsetGuard >= 80) break;
        const subIds = cand.loadout.crimebrandIds.filter((_, idx) => idx !== i);
        if (subIds.length === 0) continue;
        if (subIds.some((id) => strictExcludeIds.has(id))) continue;
        const subLoadout = canonicalizeLoadout(subIds, dataset.crimebrands, baselineKeyStr);
        if (!subLoadout || evaluatedKeyMap.has(subLoadout.key)) continue;
        evalAndRecord(subLoadout);
        subsetGuard += 1;
        addedAny = true;
      }
    }
    if (!addedAny) break;
    rankingPool = buildCollapsedPool();
  }

  // 装備可能な通常候補を確実に最大 topN 件確保し、その最下位スコア以上に入る上限競合候補を
  // 上限 MAX_BLOCKED_RANKING_CANDIDATES 件までスコア順の該当位置へ混ぜる（topN 枠を絶対に削らない）
  const availableTop = rankingPool.filter((item) => !item.isCopyLimitBlocked).slice(0, topN);
  const minAvailableScore =
    availableTop.length >= topN && availableTop.length > 0
      ? availableTop[availableTop.length - 1]!.score
      : -Infinity;
  const blockedSelected = rankingPool
    .filter((item) => item.isCopyLimitBlocked && item.score >= minAvailableScore - 1e-9)
    .slice(0, MAX_BLOCKED_RANKING_CANDIDATES);

  const mergedRankingItems = [...availableTop, ...blockedSelected].sort(compareEvaluated);

  // 標準競技順位（Standard Competition Ranking: 1, 1, 3, ...）
  const areScoresTied = (a: number, b: number): boolean => {
    if (scoreMetric === 'estimated_damage') {
      return Math.round(a) === Math.round(b) || Math.abs(a - b) <= 1e-4;
    }
    return Math.abs(a - b) <= 1e-4;
  };

  let availableSeenCount = 0;
  let lastAvailableScore: number | null = null;
  let lastAvailableRank = 0;
  const rankings: CrimebrandFinderCandidate[] = mergedRankingItems.map((item, idx) => {
    const deltaScore = roundTo(item.score - baselineScore, 6);
    const deltaPct =
      baselineScore > 0 ? roundTo(((item.score - baselineScore) / baselineScore) * 100, 2) : null;
    let availableRank: number | null = null;
    if (!item.isCopyLimitBlocked) {
      availableSeenCount += 1;
      if (lastAvailableScore !== null && areScoresTied(item.score, lastAvailableScore)) {
        availableRank = lastAvailableRank;
      } else {
        availableRank = availableSeenCount;
        lastAvailableRank = availableRank;
        lastAvailableScore = item.score;
      }
    }
    const openSlots: CrimebrandSlot[] = ([1, 2, 3] as CrimebrandSlot[]).filter(
      (s) => !item.loadout.occupiedSlots.includes(s)
    );
    const summary = ensureSummary(item);
    return {
      rank: idx + 1,
      crimebrandIds: [...item.loadout.crimebrandIds],
      occupiedSlots: [...item.loadout.occupiedSlots],
      ...(item.loadout.crimebrandIds.length > 0 && openSlots.length > 0
        ? { freeSlots: openSlots }
        : {}),
      score: item.score,
      multiplierScore: item.multiplierScore,
      estimatedDamage: item.estimatedDamage,
      deltaScore,
      deltaPct,
      isCurrent: item.loadout.isBaseline,
      activeHighlights: summary.activeHighlights,
      inactiveReasons: summary.inactiveReasons,
      roleTags: summary.roleTags,
      ...(item.copyLimitConflicts.length > 0
        ? { copyLimitConflicts: item.copyLimitConflicts }
        : {}),
      isCopyLimitBlocked: item.isCopyLimitBlocked,
      availableRank,
      ...(summary.assumedRequirements.length > 0
        ? {
            assumedRequirements: [...summary.assumedRequirements],
            assumedDetails: summary.assumedDetails.map((d) => ({
              crimebrandId: d.crimebrandId,
              requirements: [...d.requirements],
            })),
          }
        : {}),
      allCritProbability: item.critSummary.allCritProbability,
      expectedAllCritAttempts: item.critSummary.expectedAllCritAttempts,
      allMissProbability: item.critSummary.allMissProbability,
      minHitCritRate: item.critSummary.minCritRateHit?.effectiveCritRate ?? null,
      critSummary: item.critSummary,
    };
  });

  // 発動仮定 OFF（厳密チャート実測モード）時：アクション追加で伸びる未発火有力刻印サマリ（最大 6 件）を算出
  let conditionalPotentials: CrimebrandConditionalPotential[] | undefined;
  if (!assumeConditionalTriggers && evaluatedHitCount > 0) {
    const potList: CrimebrandConditionalPotential[] = [];
    const formatReqText = (reqs: readonly AssumedActionRequirement[], loc: Locale): string => {
      const labels: Record<AssumedActionRequirement, { ja: string; en: string }> = {
        move: { ja: '移動 1 回', en: '1 move' },
        front_tile: { ja: '前方マス配置', en: 'front-tile placement' },
        reposition: { ja: '近接配置調整', en: 'repositioning' },
        potestas: { ja: '局長権能 1 回', en: '1 Chief Potestas' },
        ult: { ja: '必殺 1 回', en: '1 Ultimate' },
        core_break: { ja: '破核 1 回', en: '1 Core Break' },
        enemy_defeat: { ja: '敵撃破 1 回', en: '1 Enemy Defeat' },
      };
      return reqs.map((r) => labels[r][loc]).join(loc === 'ja' ? '・' : ' + ');
    };

    for (const cb of Object.values(dataset.crimebrands)) {
      if (strictExcludeIds.has(cb.id)) continue;
      if (otherAlliesExcludeIds.has(cb.id)) continue;
      if (allowedRaritySet && !allowedRaritySet.has(cb.rarity)) continue;
      if (cb.unique_in_team && otherAlliesCrimebrands.has(cb.id)) continue;
      if (targetConvict?.no_normal_attack === true && isNormalAttackOnlyCrimebrand(cb)) continue;
      if (isCrimebrandInaptForConvictUtility(cb, targetConvict)) continue;

      const hasCond = crimebrandHasAssumableCondition(cb, probeAssumeCtx);
      const hasTrig = getStructuredCrimebrandTriggers(cb).some(
        (t) => mapTriggerToAssumedRequirement(t, eventPresence, probeAssumeCtx) !== null
      );
      if (!hasCond && !hasTrig) continue;

      const cbMask = slotsToMask(normalizeCrimebrandSlots(cb.slots));
      const keptBaseline = currentCrimebrandIds.filter((id) => {
        if (id === cb.id || strictExcludeIds.has(id)) return false;
        const spec = dataset.crimebrands[id];
        if (!spec) return false;
        return (slotsToMask(normalizeCrimebrandSlots(spec.slots)) & cbMask) === 0;
      });
      const probeLoadout = canonicalizeLoadout([...keptBaseline, cb.id], dataset.crimebrands, null);
      if (!probeLoadout) continue;

      const baseProbe = evaluateLoadout(probeLoadout, disabledAssumeCtx);
      const assumedProbe = evaluateLoadout(probeLoadout, probeAssumeCtx);
      if (assumedProbe.score <= baseProbe.score + 1e-6) continue;

      const probeSummary = summarizeLoadoutTraces(
        probeLoadout.crimebrandIds,
        assumedProbe.breakdowns,
        dataset,
        unitId,
        otherAlliesCrimebrands,
        locale,
        scoreMetric,
        assumedProbe.assumedTriggers
      );
      const cbDetail = probeSummary.assumedDetails.find((d) => d.crimebrandId === cb.id);
      if (!cbDetail || cbDetail.requirements.length === 0) continue;

      const denom = baseProbe.score > 0 ? baseProbe.score : baselineScore;
      const potentialDeltaPct =
        denom > 0 ? roundTo(((assumedProbe.score - baseProbe.score) / denom) * 100, 1) : 0;
      if (potentialDeltaPct <= 0) continue;

      const cbNameJa = resolveLocalizedText(cb.name, 'ja', undefined, cb.id);
      const cbNameEn = resolveLocalizedText(cb.name, 'en', undefined, cb.id);
      const descJa = resolveLocalizedText(cb.description, 'ja', undefined, '');
      const descEn = resolveLocalizedText(cb.description, 'en', undefined, '');
      const holders = copyLimitConflictMap.get(cb.id);

      potList.push({
        crimebrandId: cb.id,
        requiredActions: [...cbDetail.requirements],
        potentialDeltaPct,
        reason: {
          ja: `${formatReqText(cbDetail.requirements, 'ja')}で発動：${cbNameJa}${descJa ? `（${descJa}）` : ''}`,
          en: `Triggers with ${formatReqText(cbDetail.requirements, 'en')}: ${cbNameEn}${descEn ? ` (${descEn})` : ''}`,
        },
        ...(holders && holders.length > 0 ? { copyLimitHolders: [...holders] } : {}),
      });
    }

    potList.sort((a, b) => {
      if (Math.abs(b.potentialDeltaPct - a.potentialDeltaPct) > 1e-6) {
        return b.potentialDeltaPct - a.potentialDeltaPct;
      }
      return a.crimebrandId.localeCompare(b.crimebrandId);
    });
    conditionalPotentials = potList.slice(0, MAX_CONDITIONAL_POTENTIALS);
  }

  const utilityReferences = buildUtilityReferences(
    dataset,
    currentCrimebrandIds,
    otherAlliesExcludeIds,
    strictExcludeIds,
    copyLimitConflictMap,
    allowedRaritySet,
    locale,
    targetConvict
  );

  const baselineSummary = ensureSummary(baselineEval);
  const elapsedMs = roundTo(Math.max(0, nowMs() - startMs), 2);
  const emptyReason =
    rankings.length === 0 &&
    critMode === 'all_crit' &&
    minAllCritProbability > 0 &&
    excludedByMinAllCritProbCount > 0
      ? translate(locale, 'engine.cbFinder.emptyAllCritCutoff', {
          pct: roundTo(minAllCritProbability * 100, 1),
          count: excludedByMinAllCritProbCount,
        })
      : undefined;

  return {
    unitId,
    mode,
    evaluationScope,
    targetAllyId: effectiveTargetAllyId,
    scoreMetric,
    includeCrimebrandSlotStats,
    assumeConditionalTriggers,
    excludeCoreBreakEffects,
    damageTypeFilter,
    critMode,
    minAllCritProbability,
    ...(emptyReason !== undefined ? { emptyReason } : {}),
    baseline: {
      crimebrandIds: [...baselineEval.loadout.crimebrandIds],
      occupiedSlots: [...baselineEval.loadout.occupiedSlots],
      score: baselineScore,
      multiplierScore: baselineEval.multiplierScore,
      estimatedDamage: baselineEval.estimatedDamage,
      activeHighlights: baselineSummary.activeHighlights,
      inactiveReasons: baselineSummary.inactiveReasons,
      roleTags: baselineSummary.roleTags,
      allCritProbability: baselineEval.critSummary.allCritProbability,
      expectedAllCritAttempts: baselineEval.critSummary.expectedAllCritAttempts,
      allMissProbability: baselineEval.critSummary.allMissProbability,
      minHitCritRate: baselineEval.critSummary.minCritRateHit?.effectiveCritRate ?? null,
      critSummary: baselineEval.critSummary,
    },
    rankings,
    utilityReferences,
    ...(conditionalPotentials ? { conditionalPotentials } : {}),
    meta: {
      evaluatedLoadouts: gen.evaluatedCount,
      totalLegalEstimate: gen.totalLegalEstimate,
      wasPruned: gen.wasPruned,
      elapsedMs,
      evaluatedHitCount,
      fullSimCount,
      fastPathCount,
      excludedUnownedCount,
      excludedCopyLimitCount,
      copyLimitBlockedCandidateCount: blockedSelected.length,
      excludedCoreBreakCount,
      excludedDamageTypeCount,
      excludedByMinAllCritProbCount,
    },
  };
}
