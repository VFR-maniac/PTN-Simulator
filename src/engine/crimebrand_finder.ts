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
  type ChartFile,
  type Crimebrand,
  type CrimebrandTriggerActorFilter,
  type CrimebrandTriggerEvent,
  type CrimebrandTriggerSpec,
  type CrimebrandTriggerTargetScope,
  type DamageBreakdown,
  type EffectAtom,
  type GameDataset,
  type LocalizedText,
  type ModifierSpec,
  type Rarity,
  type RosterFile,
} from '../schema/index.ts';
import { evaluateDamageBreakdown, type DamageEvalOptions } from './breakdown.ts';
import { getStateAt, type BattleSnapshot } from './state.ts';
import { compareEventOrder, roundTo } from './time.ts';
import { buildTimeline, type SimulationTimeline, type TimelineEvent } from './timeline.ts';

export type CrimebrandSlot = 1 | 2 | 3;
export type CrimebrandFinderMode = 'single_hit' | 'chart_total';
export type CrimebrandFinderScope = 'self' | 'team_total' | 'target_ally';
export type CrimebrandFinderScoreMetric = 'multiplier' | 'estimated_damage';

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
}

export interface CrimebrandCopyLimitConflict {
  crimebrandId: string;
  holderUnitIds: string[];
}

export interface CrimebrandFinderCandidate {
  rank: number;
  crimebrandIds: string[];
  occupiedSlots: CrimebrandSlot[];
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
}

export interface CrimebrandFinderResult {
  unitId: string;
  mode: CrimebrandFinderMode;
  evaluationScope: CrimebrandFinderScope;
  targetAllyId: string | null;
  scoreMetric?: CrimebrandFinderScoreMetric;
  includeCrimebrandSlotStats?: boolean;
  baseline: CrimebrandFinderBaseline;
  rankings: CrimebrandFinderCandidate[];
  utilityReferences: CrimebrandUtilityReference[];
  meta: CrimebrandFinderMeta;
}

export const DEFAULT_MAX_LOADOUTS = 400;
export const DEFAULT_TOP_N = 12;
const MAX_BLOCKED_RANKING_CANDIDATES = 6;
const MAX_UTILITY_REFERENCES = 8;
const MAX_BLOCKED_UTILITY_REFERENCES = 4;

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
    } else if (ev.kind === 'unit_move') {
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
      if (ev.actionCategory === 'normal') {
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
  eventPresence?: ChartEventPresence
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

// 事前枝刈り用の決定論的ヒューリスティック寄与見込みスコア
// 現行チャートで発火不能な構造化トリガーの寄与を 0 とすることで、大規模カタログでも主要上位刻印の脱落を防ぐ
function scoreCrimebrandPotential(
  cb: Crimebrand,
  evaluationScope: CrimebrandFinderScope,
  eventPresence?: ChartEventPresence,
  includeSlotStats = false,
  scoreMetric: CrimebrandFinderScoreMetric = 'multiplier'
): number {
  let potential = 0;

  const scoreMod = (
    mod: ModifierSpec,
    effectiveScope: ModifierSpec['scope'],
    maxStacks: number
  ): void => {
    const isStatShredPen = STAT_SHRED_PEN_BUCKETS.has(mod.bucket);
    const isBearerStatSynergy = BEARER_STAT_SYNERGY_BUCKETS.has(mod.bucket);

    // 倍率モードではステータス専用バケット（減防・貫通・固定ATK・装備者MDF/DEF）は倍率を変えないため 0 扱い
    if (scoreMetric === 'multiplier' && (isStatShredPen || isBearerStatSynergy)) {
      return;
    }

    let scopeWeight = 1.0;
    if (isBearerStatSynergy && scoreMetric === 'estimated_damage') {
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

    const bucketWeight =
      isStatShredPen && scoreMetric === 'estimated_damage'
        ? 1.9
        : isBearerStatSynergy && scoreMetric === 'estimated_damage'
          ? 1.15
          : DAMAGE_BUCKETS.has(mod.bucket)
            ? 1.2
            : 0.4;

    let baseVal: number;
    if (typeof mod.value === 'number' && Number.isFinite(mod.value)) {
      const posVal = Math.max(0, mod.value);
      baseVal = FLAT_STAT_BUCKETS.has(mod.bucket) ? posVal / 500 : posVal;
    } else if (mod.formula) {
      baseVal = isStatShredPen ? 0.3 : 0.25;
    } else {
      baseVal = 0.1;
    }
    if (baseVal <= 0) return;

    const stackFactor = maxStacks > 1 ? 1 + Math.log2(maxStacks) : 1;

    potential += baseVal * stackFactor * scopeWeight * bucketWeight;
  };

  const cbDefaultScope = cb.scope ?? 'self';
  for (const mod of cb.modifiers) {
    const effectiveScope =
      mod.scope === 'self' && cbDefaultScope !== 'self' ? cbDefaultScope : mod.scope;
    scoreMod(mod, effectiveScope, mod.stack?.max ?? 1);
  }

  for (const trig of getStructuredCrimebrandTriggers(cb)) {
    if (eventPresence && !canStructuredTriggerFireInChart(trig, eventPresence)) {
      continue;
    }
    const trigScope = triggerTargetScopeToModifierScope(trig.target_scope);
    for (const mod of trig.modifiers) {
      scoreMod(mod, trigScope, mod.stack?.max ?? trig.max_stacks ?? 1);
    }
  }

  // 部位ステ合算有効時は、ATK% / 与ダメ% 等の部位ステータスを持つ 1〜2 枠刻印の枝刈り脱落を防ぐ
  if (includeSlotStats && cb.slot_stats && evaluationScope !== 'target_ally') {
    for (const slotKey of ['1', '2', '3'] as const) {
      const st = cb.slot_stats[slotKey];
      if (!st || !Number.isFinite(st.value) || st.value <= 0) continue;
      if (
        st.stat === 'atk_pct' ||
        st.stat === 'dmg_up' ||
        st.stat === 'dmg_pct' ||
        st.stat === 'skill_dmg' ||
        st.stat === 'normal_dmg' ||
        st.stat === 'magic_dmg' ||
        st.stat === 'physical_dmg' ||
        st.stat === 'elemental_dmg' ||
        st.stat === 'freeze_dmg'
      ) {
        potential += st.value * 1.1;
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
    },
    charts: {
      ...baseDataset.charts,
      [chart.id]: chart,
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
  locale: Locale
): { activeHighlights: string[]; inactiveReasons: string[]; roleTags: string[] } {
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

  for (const bd of breakdowns) {
    for (const bucket of bd.buckets) {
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

  return {
    activeHighlights: Array.from(new Set(activeHighlights)),
    inactiveReasons: Array.from(new Set(inactiveReasons)),
    roleTags: Array.from(roleTagSet),
  };
}

function buildUtilityReferences(
  dataset: GameDataset,
  currentCrimebrandIds: readonly string[],
  otherAlliesExcludeIds: ReadonlySet<string>,
  strictExcludeIds: ReadonlySet<string>,
  copyLimitConflictMap: ReadonlyMap<string, readonly string[]>,
  allowedRaritySet: ReadonlySet<Rarity> | null,
  locale: Locale
): CrimebrandUtilityReference[] {
  const currentSet = new Set(currentCrimebrandIds);
  const refs: Array<{ ref: CrimebrandUtilityReference; conflictCount: number; rarityRank: number }> = [];

  for (const cb of Object.values(dataset.crimebrands)) {
    // 未所持除外に該当する刻印は装着中であっても参考候補から隠す
    if (strictExcludeIds.has(cb.id)) {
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
  const evalDamageOptions: DamageEvalOptions = {
    includeCrimebrandSlotStats,
    enemyDefOverride: options.enemyDefOverride,
    enemyMdfOverride: options.enemyMdfOverride,
  };
  const topN = Math.max(1, Math.floor(options.topN ?? DEFAULT_TOP_N));
  const maxLoadouts = Math.max(1, Math.floor(options.maxLoadouts ?? DEFAULT_MAX_LOADOUTS));

  const targetEntry = roster.entries.find((e) => e.convict_id === unitId);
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

  // 1. 対象キャラ刻印を空にした中立タイムラインを 1 回だけ構築し、一次イベント有無を事前判定する
  const neutralDataset = createSwappedDataset(dataset, roster, chart, unitId, []);
  const neutralSim = buildTimeline(neutralDataset, chart.id, locale);
  const eventPresence = collectChartEventPresence(neutralSim, unitId);
  const hasCbRequires = unitHasCrimebrandRequires(dataset, unitId);

  // 2. 合法3枠組み合わせ生成（一次イベント有無・評価指標を加味した枝刈り＋レアリティフィルタ＋現行装備必ず含有）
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
        scoreMetric
      ),
  });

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
  interface ChartHitEvalItem {
    snapshot: BattleSnapshot;
    casterId: string;
    actionId: string;
    targetEnemyId: string;
    seq: number;
    damageTags: readonly string[];
    defenseKind?: Extract<EffectAtom, { type: 'dmg' }>['defense_kind'];
    mult: number;
  }

  const extractChartHitsFromSim = (simObj: SimulationTimeline): ChartHitEvalItem[] => {
    const hitsOut: ChartHitEvalItem[] = [];
    const sortedEvents = [...simObj.events].sort(compareEventOrder);
    const snapCache = new Map<string, BattleSnapshot>();
    for (const ev of sortedEvents) {
      if (ev.kind !== 'effect_hit' || ev.effect.type !== 'dmg') continue;
      if (evaluationScope === 'self' && ev.actor !== unitId) continue;
      if (evaluationScope === 'target_ally' && ev.actor !== effectiveTargetAllyId) continue;

      const tKey = `${ev.abs_f}:${ev.sub_f}`;
      let snap = snapCache.get(tKey);
      if (!snap) {
        snap = getStateAt(simObj, ev.abs_f, ev.sub_f, { maxPriority: 20, locale });
        snapCache.set(tKey, snap);
      }

      for (const targetEnemyId of ev.targetEnemyIds) {
        const enemySnap = snap.enemies[targetEnemyId];
        if (!enemySnap || !enemySnap.appeared || !enemySnap.targetable || enemySnap.defeated) {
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
        });
      }
    }
    return hitsOut;
  };

  const neutralChartHits: ChartHitEvalItem[] =
    mode === 'chart_total' ? extractChartHitsFromSim(neutralSim) : [];

  // タイムライン展開結果に影響する刻印サブセット（simKey）単位でタイムラインとスナップショットをキャッシュする。
  // 例: 暗濁の洞窟 [I] × 任意の常駐 [II]/[III]（オアシス等）50通りの組み合わせで buildTimeline/getStateAt を 1 回のみ実行し
  // 100% 数値同一性を保ったまま大幅に高速化する。
  const triggeredSingleSnapCache = new Map<string, Map<string, BattleSnapshot>>();
  const triggeredChartHitsCache = new Map<string, ChartHitEvalItem[]>();

  let fullSimCount = 0;
  let fastPathCount = 0;

  const evaluateLoadout = (
    loadout: CrimebrandLoadout
  ): {
    score: number;
    multiplierScore: number;
    estimatedDamage: number | null;
    breakdowns: DamageBreakdown[];
    hitCount: number;
  } => {
    const candDataset = createSwappedDataset(
      dataset,
      roster,
      chart,
      unitId,
      loadout.crimebrandIds
    );
    const triggeredIds = loadout.crimebrandIds.filter((cbId) =>
      crimebrandRequiresFullSimulation(dataset.crimebrands[cbId], eventPresence)
    );
    const needsRebuild = hasCbRequires || triggeredIds.length > 0;
    const simKey = hasCbRequires ? loadout.key : triggeredIds.join('\0');

    const finalizeMetrics = (
      breakdowns: DamageBreakdown[]
    ): {
      score: number;
      multiplierScore: number;
      estimatedDamage: number | null;
      breakdowns: DamageBreakdown[];
      hitCount: number;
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
      return {
        score,
        multiplierScore: roundedMult,
        estimatedDamage: roundedEstDmg,
        breakdowns,
        hitCount: breakdowns.length,
      };
    };

    if (mode === 'single_hit') {
      if (singleHitSpecs.length === 0) {
        return { score: 0, multiplierScore: 0, estimatedDamage: null, breakdowns: [], hitCount: 0 };
      }
      let snapMap = neutralSingleSnapshots;
      if (needsRebuild) {
        const cached = triggeredSingleSnapCache.get(simKey);
        if (cached) {
          snapMap = cached;
          fastPathCount += 1;
        } else {
          fullSimCount += 1;
          const simForKey = buildTimeline(candDataset, chart.id, locale);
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
            locale,
            skipDependencies: true,
            ...evalDamageOptions,
          }
        );
        breakdowns.push(bd);
      }

      return finalizeMetrics(breakdowns);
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
        const candSim = buildTimeline(candDataset, chart.id, locale);
        chartHitsToEval = extractChartHitsFromSim(candSim);
        triggeredChartHitsCache.set(simKey, chartHitsToEval);
      }
    } else {
      fastPathCount += 1;
    }

    const breakdowns: DamageBreakdown[] = [];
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
          locale,
          skipDependencies: true,
          ...evalDamageOptions,
        }
      );
      breakdowns.push(bd);
    }

    return finalizeMetrics(breakdowns);
  };

  interface RawEvaluated {
    loadout: CrimebrandLoadout;
    score: number;
    multiplierScore: number;
    estimatedDamage: number | null;
    hitCount: number;
    activeHighlights: string[];
    inactiveReasons: string[];
    roleTags: string[];
  }

  const evaluatedList: RawEvaluated[] = [];
  let baselineEval: RawEvaluated | null = null;
  let evaluatedHitCount = 0;

  for (const loadout of gen.loadouts) {
    const ev = evaluateLoadout(loadout);
    if (ev.hitCount > evaluatedHitCount) {
      evaluatedHitCount = ev.hitCount;
    }
    const summary = summarizeLoadoutTraces(
      loadout.crimebrandIds,
      ev.breakdowns,
      dataset,
      unitId,
      otherAlliesCrimebrands,
      locale
    );
    const item: RawEvaluated = {
      loadout,
      score: ev.score,
      multiplierScore: ev.multiplierScore,
      estimatedDamage: ev.estimatedDamage,
      hitCount: ev.hitCount,
      activeHighlights: summary.activeHighlights,
      inactiveReasons: summary.inactiveReasons,
      roleTags: summary.roleTags,
    };
    evaluatedList.push(item);
    if (loadout.isBaseline) {
      baselineEval = item;
    }
  }

  // 万一 baseline が不正スロット等で loadouts に無かった場合の安全フォールバック
  if (!baselineEval) {
    const fallbackLoadout: CrimebrandLoadout = {
      crimebrandIds: currentCrimebrandIds,
      occupiedSlots: maskToSlots(
        currentCrimebrandIds.reduce((m, id) => {
          const cb = dataset.crimebrands[id];
          return cb ? m | slotsToMask(normalizeCrimebrandSlots(cb.slots)) : m;
        }, 0)
      ),
      key: [...currentCrimebrandIds].sort((a, b) => a.localeCompare(b)).join('\0'),
      isBaseline: true,
    };
    const ev = evaluateLoadout(fallbackLoadout);
    const summary = summarizeLoadoutTraces(
      fallbackLoadout.crimebrandIds,
      ev.breakdowns,
      dataset,
      unitId,
      otherAlliesCrimebrands,
      locale
    );
    baselineEval = {
      loadout: fallbackLoadout,
      score: ev.score,
      multiplierScore: ev.multiplierScore,
      estimatedDamage: ev.estimatedDamage,
      hitCount: ev.hitCount,
      activeHighlights: summary.activeHighlights,
      inactiveReasons: summary.inactiveReasons,
      roleTags: summary.roleTags,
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

  const filteredPool =
    strictExcludeIds.size > 0
      ? evaluatedList.filter(
          (item) => !item.loadout.crimebrandIds.some((id) => strictExcludeIds.has(id))
        )
      : evaluatedList;

  const rankingPool: AnnotatedEvaluated[] = filteredPool.map((item) => {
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
  });

  // 決定論的ソート：スコア降順 → 装備可能優先 → 現行装備優先 → スロット充足数降順 → ID 辞書順
  const compareEvaluated = (a: AnnotatedEvaluated, b: AnnotatedEvaluated): number => {
    if (Math.abs(b.score - a.score) > 1e-9) {
      return b.score - a.score;
    }
    if (a.isCopyLimitBlocked !== b.isCopyLimitBlocked) {
      return a.isCopyLimitBlocked ? 1 : -1;
    }
    if (a.loadout.isBaseline !== b.loadout.isBaseline) {
      return a.loadout.isBaseline ? -1 : 1;
    }
    if (b.loadout.occupiedSlots.length !== a.loadout.occupiedSlots.length) {
      return b.loadout.occupiedSlots.length - a.loadout.occupiedSlots.length;
    }
    return a.loadout.crimebrandIds.join(',').localeCompare(b.loadout.crimebrandIds.join(','));
  };

  rankingPool.sort(compareEvaluated);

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

  let availableRankCounter = 0;
  const rankings: CrimebrandFinderCandidate[] = mergedRankingItems.map((item, idx) => {
    const deltaScore = roundTo(item.score - baselineScore, 6);
    const deltaPct =
      baselineScore > 0 ? roundTo(((item.score - baselineScore) / baselineScore) * 100, 2) : null;
    const availableRank = item.isCopyLimitBlocked ? null : ++availableRankCounter;
    return {
      rank: idx + 1,
      crimebrandIds: [...item.loadout.crimebrandIds],
      occupiedSlots: [...item.loadout.occupiedSlots],
      score: item.score,
      multiplierScore: item.multiplierScore,
      estimatedDamage: item.estimatedDamage,
      deltaScore,
      deltaPct,
      isCurrent: item.loadout.isBaseline,
      activeHighlights: item.activeHighlights,
      inactiveReasons: item.inactiveReasons,
      roleTags: item.roleTags,
      ...(item.copyLimitConflicts.length > 0
        ? { copyLimitConflicts: item.copyLimitConflicts }
        : {}),
      isCopyLimitBlocked: item.isCopyLimitBlocked,
      availableRank,
    };
  });

  const utilityReferences = buildUtilityReferences(
    dataset,
    currentCrimebrandIds,
    otherAlliesExcludeIds,
    strictExcludeIds,
    copyLimitConflictMap,
    allowedRaritySet,
    locale
  );

  const elapsedMs = roundTo(Math.max(0, nowMs() - startMs), 2);

  return {
    unitId,
    mode,
    evaluationScope,
    targetAllyId: effectiveTargetAllyId,
    scoreMetric,
    includeCrimebrandSlotStats,
    baseline: {
      crimebrandIds: [...baselineEval.loadout.crimebrandIds],
      occupiedSlots: [...baselineEval.loadout.occupiedSlots],
      score: baselineScore,
      multiplierScore: baselineEval.multiplierScore,
      estimatedDamage: baselineEval.estimatedDamage,
      activeHighlights: baselineEval.activeHighlights,
      inactiveReasons: baselineEval.inactiveReasons,
      roleTags: baselineEval.roleTags,
    },
    rankings,
    utilityReferences,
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
    },
  };
}
