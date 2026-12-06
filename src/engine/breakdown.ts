// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import {
  DEFAULT_LOCALE,
  resolveLocalizedText,
  resolveMarkLabel,
  translate,
  type Locale,
} from '../i18n/index.ts';
import {
  resolveChartRoster,
  type ActionSpec,
  type AppliedCritSourceEntry,
  type AppliedSlotStatEntry,
  type AppliedStatModifierEntry,
  type AssumedActionRequirement,
  type BucketEntryTrace,
  type BucketTrace,
  type Convict,
  type Crimebrand,
  type CritEligibilityReason,
  type CritEvalMode,
  type CritMode,
  type DamageBreakdown,
  type DamageCritContext,
  type DamageStatContext,
  type DefenseKind,
  type DependencyTrace,
  type EffectAtom,
  type GameDataset,
  type GridPos,
  type ModifierSourceType,
  type ModifierSpec,
  type PeriodicDotEvaluationMode,
  type RosterEntry,
  type RulesFile,
  SkillSlot,
  type SpatialAuraSpec,
} from '../schema/index.ts';
import {
  DEFAULT_BOARD_HEIGHT,
  DEFAULT_BOARD_WIDTH,
  formatAreaSpecLabel,
  isFootprintInArea,
  isFootprintInPresetArea,
  isPosInArea,
  isPosInPresetArea,
  resolveUnitEffectiveAttackRange,
  type ResolvedUnitAttackRange,
} from './area.ts';
import {
  evaluateCondition,
  evaluateFormula,
  extractReferencedTargetMarks,
  extractReferencedTargetMarkStacks,
  referencesCasterLastUlt,
  referencesLastMovedAlly,
  referencesTargetCoreState,
} from './expr.ts';
import {
  getReforgeActionDmgBonus,
  getReforgeActionTargetMarkFilter,
  resolveReforgeBuffMultiplier,
  resolveUnitReforge,
  type ResolvedUnitReforge,
} from './reforge.ts';
import type { AllySnapshot, BattleSnapshot, EnemySnapshot } from './state.ts';
import {
  collectEquippedCrimebrandSlotStats,
  resolveConvictEffectiveBaseStats,
  resolveSlotStatTargetBucket,
  type WhiteStatSwapKind,
} from './stats.ts';
import { roundTo } from './time.ts';
import { checkRequires, expandDamageTags, type StateProvenance } from './timeline.ts';
import { traceDamageVerification, type EvaluatedModifierRef } from './verification.ts';

// 編成エントリから指定スキル枠 (normal / ult / passive1 / passive2) の Lv (1..10) を安全取得する
export function getSkillLevelFromRoster(
  rosterEntry: RosterEntry | undefined,
  slot: SkillSlot
): number {
  const skills = rosterEntry?.skills ?? [10, 10, 10, 10];
  switch (slot) {
    case 'normal':
      return skills[0];
    case 'ult':
      return skills[1];
    case 'passive1':
      return skills[2];
    case 'passive2':
      return skills[3];
  }
}

// 味方のアクティブバフから白値入替（例: 離塵【破禁】の atk_mdf）を検出する純粋ヘルパ
export function detectUnitWhiteStatSwap(
  allySnap: AllySnapshot | undefined
): WhiteStatSwapKind | null {
  if (!allySnap) return null;
  for (const buff of allySnap.activeBuffs) {
    if (buff.modifier.swap_white_stats) {
      return buff.modifier.swap_white_stats;
    }
  }
  return null;
}

export interface UnitCombatStats {
  baseHp: number;
  baseAtk: number;
  baseDef: number;
  baseMdf: number;
  effectiveHp: number;
  effectiveAtk: number;
  effectiveDef: number;
  effectiveMdf: number;
  /** 基礎 1.50 + 装備刻印/パッシブ/バフのクリダメ加算総計（循環防止のため crit_dmg_total 転送自身は除外） */
  critDmgTotal: number;
  whiteStatSwapped: boolean;
}

function buildBuffStacksMap(allySnap: AllySnapshot | undefined): Record<string, number> {
  const out: Record<string, number> = {};
  if (!allySnap) return out;
  for (const buff of allySnap.activeBuffs) {
    out[buff.modifier.id] = (out[buff.modifier.id] ?? 0) + buff.stacks;
  }
  return out;
}

// expr.ts 評価コンテキスト向けのユニット情報（level / shackle / ecb_level / skills / skill_levels / ecb_effects / pos / profession / ult_cast_count / base_* / effective_* / buff_stacks）を構築する
export function buildUnitExprContext(
  rosterEntry: RosterEntry | undefined,
  convict: Convict | undefined,
  options?: {
    idOverride?: string;
    lastUltId?: string | null;
    pos?: GridPos | null;
    ultCastCount?: number;
    combatStats?: UnitCombatStats | null;
    buffStacks?: Record<string, number>;
  }
): Record<string, unknown> {
  const skills = rosterEntry?.skills ?? [10, 10, 10, 10];
  const ecbLevel = rosterEntry?.ecb_level ?? 0;
  const ecbEffects =
    ecbLevel > 0 && convict?.ecb?.effects_by_level
      ? (convict.ecb.effects_by_level[String(ecbLevel)] ?? {})
      : {};
  const cs = options?.combatStats;
  const ctx: Record<string, unknown> = {
    id: options?.idOverride ?? rosterEntry?.convict_id ?? convict?.id ?? '',
    profile: convict?.profile ?? {},
    tendency: convict?.tendency ?? null,
    profession: convict?.tendency ?? null,
    rarity: convict?.rarity ?? null,
    combat_tags: convict?.combat_tags ?? [],
    level: rosterEntry?.level ?? 90,
    shackle: rosterEntry?.shackle ?? 0,
    ecb_level: ecbLevel,
    skills: [...skills],
    skill_levels: {
      normal: skills[0],
      ult: skills[1],
      passive1: skills[2],
      passive2: skills[3],
    },
    ecb_effects: ecbEffects,
    pos: options?.pos ? { x: options.pos.x, y: options.pos.y } : null,
    ult_cast_count: options?.ultCastCount ?? 0,
    base_hp: cs?.baseHp ?? 0,
    base_atk: cs?.baseAtk ?? 0,
    base_def: cs?.baseDef ?? 0,
    base_mdf: cs?.baseMdf ?? 0,
    effective_atk: cs?.effectiveAtk ?? 0,
    effective_def: cs?.effectiveDef ?? 0,
    effective_mdf: cs?.effectiveMdf ?? 0,
    white_stat_swapped: cs?.whiteStatSwapped ?? false,
    buff_stacks: options?.buffStacks ?? {},
  };
  if (options && 'lastUltId' in options) {
    ctx.last_ult_id = options.lastUltId ?? null;
  }
  return ctx;
}

// expr.ts 評価コンテキスト向けの戦闘状態（直近移動味方・権能回数・撃破数・特化種類数・生存敵数・必殺回数）を構築する
export function buildBattleExprContext(state: BattleSnapshot): Record<string, unknown> {
  const aliveEnemyCount = Object.values(state.enemies).filter(
    (e) => e.appeared && !e.defeated
  ).length;
  return {
    abs_f: state.absF,
    sub_f: state.subF,
    last_moved_ally_id: state.lastMovedAllyId,
    potestas_cast_count: state.potestasCastCount,
    defeated_enemy_count: state.defeatedEnemyCount,
    team_profession_count: state.teamProfessionCount,
    alive_enemy_count: aliveEnemyCount,
    ult_cast_count: { ...state.ultCastCountByUnit },
  };
}

// スキル Lv 1..10 / 専属 Lv 1..3 別倍率定義があれば現在編成から解決し、未定義時は既存 mult を返す（100% 後方互換）
export function resolveDamageMultiplier(
  dmgEffect: Extract<EffectAtom, { type: 'dmg' }> | undefined,
  action: ActionSpec | undefined,
  rosterEntry: RosterEntry | undefined
): number {
  if (!dmgEffect) return 1.0;
  if (dmgEffect.ecb_multipliers && dmgEffect.ecb_multipliers.length > 0) {
    const ecbLv = rosterEntry?.ecb_level ?? 0;
    if (ecbLv <= 0) return 0;
    const idx = Math.max(0, Math.min(dmgEffect.ecb_multipliers.length - 1, ecbLv - 1));
    return dmgEffect.ecb_multipliers[idx] ?? dmgEffect.mult;
  }
  if (dmgEffect.level_multipliers && dmgEffect.level_multipliers.length > 0) {
    const slot: SkillSlot =
      dmgEffect.skill_slot ?? (action?.category === 'normal' ? 'normal' : 'ult');
    const skillLv = getSkillLevelFromRoster(rosterEntry, slot);
    const idx = Math.max(0, Math.min(dmgEffect.level_multipliers.length - 1, skillLv - 1));
    return dmgEffect.level_multipliers[idx] ?? dmgEffect.mult;
  }
  return dmgEffect.mult;
}

// モディファイアに専属 Lv 別値・ecb_effect_key・スキル Lv 別値配列があれば解決し、未定義時は既存 value を返す（100% 後方互換）
export function resolveModifierValue(
  modifier: ModifierSpec,
  sourceRosterEntry: RosterEntry | undefined,
  sourceConvict: Convict | undefined
): number {
  if (modifier.values_by_ecb_level && modifier.values_by_ecb_level.length > 0) {
    const ecbLv = sourceRosterEntry?.ecb_level ?? 0;
    if (ecbLv <= 0) return 0;
    const idx = Math.max(0, Math.min(modifier.values_by_ecb_level.length - 1, ecbLv - 1));
    return modifier.values_by_ecb_level[idx] ?? modifier.value ?? 0;
  }
  if (modifier.ecb_effect_key && sourceConvict?.ecb?.effects_by_level) {
    const ecbLv = sourceRosterEntry?.ecb_level ?? 0;
    if (ecbLv <= 0) return 0;
    const lvMap = sourceConvict.ecb.effects_by_level[String(ecbLv)];
    if (lvMap && typeof lvMap[modifier.ecb_effect_key] === 'number') {
      return lvMap[modifier.ecb_effect_key]!;
    }
  }
  if (modifier.values_by_level && modifier.values_by_level.length > 0) {
    const slot: SkillSlot = modifier.skill_slot ?? 'passive1';
    const skillLv = getSkillLevelFromRoster(sourceRosterEntry, slot);
    const idx = Math.max(0, Math.min(modifier.values_by_level.length - 1, skillLv - 1));
    return modifier.values_by_level[idx] ?? modifier.value ?? 0;
  }
  return modifier.value ?? 0;
}

function resolveArrayBySkillLevel(
  values: readonly number[],
  rosterEntry: RosterEntry | undefined,
  slot: SkillSlot
): number {
  const skillLv = getSkillLevelFromRoster(rosterEntry, slot);
  const idx = Math.max(0, Math.min(values.length - 1, Math.round(skillLv) - 1));
  return values[idx] ?? 0;
}

// 特定状態タグ／バフ有効時の乗算増幅係数（例: イェレナ専属【解放】1.2x〜1.6x）をデータ駆動で解決する純粋ヘルパ
export function resolveModifierAmplifierMultiplier(
  modifier: ModifierSpec,
  sourceAllySnap: AllySnapshot | undefined,
  targetAllySnap: AllySnapshot | undefined,
  sourceRosterEntry: RosterEntry | undefined
): number {
  const amps = modifier.amplifiers;
  if (!amps || amps.length === 0) return 1;
  let factor = 1;
  for (const amp of amps) {
    if (!checkRequires(amp.requires, sourceRosterEntry).satisfied) continue;
    if (
      amp.when_source_has_buff_id &&
      !sourceAllySnap?.activeBuffs.some((b) => b.modifier.id === amp.when_source_has_buff_id)
    ) {
      continue;
    }
    if (
      amp.when_target_has_buff_id &&
      !targetAllySnap?.activeBuffs.some((b) => b.modifier.id === amp.when_target_has_buff_id)
    ) {
      continue;
    }
    if (
      amp.when_source_has_state_tag &&
      !sourceAllySnap?.activeBuffs.some((b) =>
        b.modifier.state_tags?.includes(amp.when_source_has_state_tag!)
      )
    ) {
      continue;
    }
    if (
      amp.when_target_has_state_tag &&
      !targetAllySnap?.activeBuffs.some((b) =>
        b.modifier.state_tags?.includes(amp.when_target_has_state_tag!)
      )
    ) {
      continue;
    }

    let m = 1;
    if (amp.multipliers_by_ecb_level && amp.multipliers_by_ecb_level.length > 0) {
      const ecbLv = sourceRosterEntry?.ecb_level ?? 0;
      if (ecbLv <= 0) continue;
      const idx = Math.max(0, Math.min(amp.multipliers_by_ecb_level.length - 1, ecbLv - 1));
      m = amp.multipliers_by_ecb_level[idx] ?? 1;
    } else if (amp.multipliers_by_level && amp.multipliers_by_level.length > 0) {
      const slot: SkillSlot = amp.skill_slot ?? modifier.skill_slot ?? 'ult';
      m = resolveArrayBySkillLevel(amp.multipliers_by_level, sourceRosterEntry, slot);
    } else if (amp.multiplier !== undefined) {
      m = amp.multiplier;
    }
    factor *= m;
  }
  return factor;
}

export interface ResolvedOverflowHealParams {
  ratio: number;
  capCasterAtkRatio: number | null;
  persistsAfterPromote: boolean;
}

// 溢れ回復→ATK変換モディファイアの変換率・術者ATK上限係数（枷加算込み）・昇格終了後永続化フラグを解決する純粋ヘルパ
export function resolveOverflowHealParams(
  modifier: ModifierSpec,
  sourceRosterEntry: RosterEntry | undefined
): ResolvedOverflowHealParams | null {
  const hasRatio =
    modifier.overflow_heal_to_atk_ratio !== undefined ||
    (modifier.overflow_heal_to_atk_ratios_by_level !== undefined &&
      modifier.overflow_heal_to_atk_ratios_by_level.length > 0);
  if (!hasRatio) return null;
  const slot: SkillSlot = modifier.overflow_heal_skill_slot ?? modifier.skill_slot ?? 'passive1';
  const ratio =
    modifier.overflow_heal_to_atk_ratios_by_level &&
    modifier.overflow_heal_to_atk_ratios_by_level.length > 0
      ? resolveArrayBySkillLevel(modifier.overflow_heal_to_atk_ratios_by_level, sourceRosterEntry, slot)
      : (modifier.overflow_heal_to_atk_ratio ?? 0);

  let capCasterAtkRatio: number | null = null;
  if (
    modifier.cap_caster_atk_ratios_by_level &&
    modifier.cap_caster_atk_ratios_by_level.length > 0
  ) {
    capCasterAtkRatio = resolveArrayBySkillLevel(
      modifier.cap_caster_atk_ratios_by_level,
      sourceRosterEntry,
      slot
    );
  } else if (modifier.cap_caster_atk_ratio !== undefined) {
    capCasterAtkRatio = modifier.cap_caster_atk_ratio;
  }
  const shackle = sourceRosterEntry?.shackle ?? 0;
  if (capCasterAtkRatio !== null && modifier.cap_caster_atk_shackle_modifiers) {
    for (const sm of modifier.cap_caster_atk_shackle_modifiers) {
      if (shackle >= sm.min_shackle) {
        capCasterAtkRatio += sm.delta;
      }
    }
    capCasterAtkRatio = Math.max(0, capCasterAtkRatio);
  }

  const persistsAfterPromote =
    modifier.overflow_heal_persist_min_shackle !== undefined &&
    shackle >= modifier.overflow_heal_persist_min_shackle;

  return {
    ratio: Math.max(0, ratio),
    capCasterAtkRatio,
    persistsAfterPromote,
  };
}

export interface ExtraModifierInput {
  sourceUnitId: string;
  sourceType: ModifierSourceType;
  modifier: ModifierSpec;
  stacks?: number;
}

export interface AssumedTriggerModifierInput {
  sourceUnitId: string;
  crimebrandId: string;
  modifier: ModifierSpec;
  effectiveScope: ModifierSpec['scope'];
  stacks: number;
  requirement: AssumedActionRequirement;
  /** other_allies_3x3 等、対象範囲に装備者周囲 3×3 近接を要する場合 true */
  requiresBearer3x3?: boolean;
}

export interface AssumedConditionFlags {
  /** 仮定評価を許可する対象装備者 ID（他味方刻印・キャラパッシブを誤って仮定しない安全境界） */
  targetUnitId: string;
  /** 未充足の caster_is_last_moved / battle.last_moved_ally_id を仮定充足するか */
  move?: boolean;
  /** 未充足の is_in_front_of_bearer を仮定充足するか */
  frontTile?: boolean;
  /** 未充足の caster_in_bearer_3x3 / enemy_in_bearer_3x3 / enemy_in_bearer_diamond を仮定充足するか */
  reposition?: boolean;
  /** 仮定発火により注入する未発火トリガー由来モディファイア一覧 */
  assumedTriggers?: readonly AssumedTriggerModifierInput[];
}

/** 基礎クリティカルダメージ倍率（+50% = 1.50x） */
export const BASE_CRIT_DMG_MULT = 1.5;

/** 既定のクリティカル評価モード（期待値） */
export const DEFAULT_CRIT_EVAL_MODE: CritEvalMode = 'expected';

export interface DamageEvalOptions {
  /** 仮想敵 DEF オーバーライド（指定時は物理ダメージ計算で敵 stats.def を上書き） */
  enemyDefOverride?: number | null;
  /** 仮想敵 MDF オーバーライド（指定時は魔法ダメージ計算で敵 stats.mdf を上書き） */
  enemyMdfOverride?: number | null;
  /** 装着刻印の部位ステータス（slot_stats）を乗区へ合算するか（既定 false で既存テスト完全互換） */
  includeCrimebrandSlotStats?: boolean;
  /** 発動仮定モード用：未充足条件・未発火トリガーを副作用ゼロで仮定評価する（既定 undefined） */
  assumedConditions?: AssumedConditionFlags;
  /** 0 コア速攻モード用：刻印のコアブレイク依存効果（target.core_state=='broken' / target.is_broken / on_core_break）のみ無効化する（既定 false） */
  ignoreCoreBreakEffects?: boolean;
  /** クリティカル評価モード（'expected' 期待値［既定］ / 'guaranteed' 最低保証 / 'all_crit' 全クリ） */
  critMode?: CritEvalMode;
}

export interface PeriodicDotEvalContext {
  dotId: string;
  sourceMark: string;
  tickIndex: number;
  stacksAtTick: number;
  appliedAtF: number;
  evaluationMode: PeriodicDotEvaluationMode;
  multFormula?: string;
  verificationIds?: readonly string[];
  /** evaluationMode === 'snapshot_on_apply' の場合に付与時点の戦闘スナップショットを渡す */
  applySnapshot?: BattleSnapshot;
}

export interface DamageBreakdownOptions extends DamageEvalOptions {
  seq?: number;
  damageTagsOverride?: readonly string[];
  defenseKindOverride?: DefenseKind;
  baseMultiplierOverride?: number;
  isSingleTarget?: boolean;
  selectedBuffs?: readonly string[];
  selectedModules?: readonly string[];
  extraModifiers?: readonly ExtraModifierInput[];
  locale?: Locale;
  /** ファインダー等の高速一括評価向け：未使用の依存トレース（dependencies）構築を省略する（既定 false） */
  skipDependencies?: boolean;
  /** ファインダー等の高速一括評価向け：仮置き検証トレース（verification）構築を省略する（未指定時は skipDependencies と連動） */
  skipVerification?: boolean;
  /** 周期 DoT ティック由来の評価コンテキスト */
  periodicDot?: PeriodicDotEvalContext;
  /** ヒット単位のクリティカル可否／確定クリ上書き（タイムライン合成イベント向け） */
  canCritOverride?: boolean;
  guaranteedCritOverride?: boolean;
  critModeSpecOverride?: CritMode;
  /** ヒット直前時点の溢れ回復変換固定 ATK 上書き（modifierId -> flat ATK、逐次因果評価用） */
  overflowHealAtkOverrides?: Readonly<Record<string, number>>;
}

type CandidateOriginKind =
  | 'passive'
  | 'crimebrand_always'
  | 'buff'
  | 'debuff'
  | 'field'
  | 'stage'
  | 'module'
  | 'extra';

interface CandidateModifier {
  sourceUnitId: string;
  sourceType: ModifierSourceType;
  modifier: ModifierSpec;
  stacks: number;
  originKind: CandidateOriginKind;
  provenance?: StateProvenance;
  stateKey?: string;
  fieldLabel?: string;
  inactiveReason?: string;
  remainingF?: number | null;
  transferTargetUnitId?: string;
  snapshotWhiteStatSwapped?: WhiteStatSwapKind | null;
  crimebrandId?: string;
  assumedRequirements?: AssumedActionRequirement[];
  requiresBearer3x3?: boolean;
}

const STAT_CONTEXT_BUCKETS = new Set<string>([
  'atk_pct',
  'atk_down_pct',
  'atk_flat',
  'def_pct',
  'def_flat',
  'mdf_pct',
  'mdf_flat',
]);

const rulesBucketIdSetCache = new WeakMap<RulesFile, ReadonlySet<string>>();
function getRulesBucketIdSet(rules: RulesFile): ReadonlySet<string> {
  let set = rulesBucketIdSetCache.get(rules);
  if (!set) {
    const s = new Set<string>();
    for (const b of rules.buckets) {
      s.add(b.id);
    }
    set = s;
    rulesBucketIdSetCache.set(rules, set);
  }
  return set;
}

const COMBAT_STATS_COLLECT_BUCKETS = new Set<string>([
  ...STAT_CONTEXT_BUCKETS,
  'hp_pct',
  'crit_dmg',
]);

/**
 * 指定ユニットの summon_id 召喚物が現在のスナップショット上に生存しているか判定する純粋ヘルパ。
 */
export function hasActiveSummonInSnapshot(
  state: BattleSnapshot,
  sourceUnitId: string,
  summonId: string
): boolean {
  for (const s of state.allySummons ?? []) {
    if (s.sourceUnitId === sourceUnitId && s.summonId === summonId) {
      return true;
    }
  }
  for (const e of Object.values(state.enemies)) {
    if (
      e.isSummon &&
      !e.defeated &&
      e.appeared &&
      e.summonSourceUnitId === sourceUnitId &&
      e.summonId === summonId
    ) {
      return true;
    }
  }
  return false;
}

/**
 * 常駐空間オーラ（spatial_aura）が対象味方へ何スタック重複適用されるかを純粋解決するヘルパ。
 * 本体および条件を満たす生存召喚物それぞれの範囲判定を合算し、max_stacks で上限クランプする。
 */
export function resolveSpatialAuraStacks(
  aura: SpatialAuraSpec,
  sourceAllySnap: AllySnapshot | undefined,
  targetAllySnap: AllySnapshot | undefined,
  state: BattleSnapshot,
  sourceRosterEntry: RosterEntry | undefined,
  stageBoard: { cols: number; rows: number } | undefined
): number {
  if (!sourceAllySnap || !targetAllySnap) return 0;
  let hitSources = 0;

  if (aura.emit_from_self) {
    if (
      isPosInArea(targetAllySnap.pos, aura.area, {
        anchor: sourceAllySnap.pos,
        board: stageBoard,
      })
    ) {
      hitSources += 1;
    }
  }

  if (aura.emit_from_summons && aura.emit_from_summons.length > 0) {
    for (const sSpec of aura.emit_from_summons) {
      if (!checkRequires(sSpec.requires, sourceRosterEntry).satisfied) continue;
      const sArea = sSpec.area ?? aura.area;
      for (const s of state.allySummons ?? []) {
        if (s.sourceUnitId !== sourceAllySnap.convictId || s.summonId !== sSpec.summon_id) {
          continue;
        }
        if (isPosInArea(targetAllySnap.pos, sArea, { anchor: s.pos, board: stageBoard })) {
          hitSources += 1;
        }
      }
      for (const e of Object.values(state.enemies)) {
        if (
          !e.isSummon ||
          e.defeated ||
          !e.appeared ||
          e.summonSourceUnitId !== sourceAllySnap.convictId ||
          e.summonId !== sSpec.summon_id
        ) {
          continue;
        }
        if (isPosInArea(targetAllySnap.pos, sArea, { anchor: e.gridPos, board: stageBoard })) {
          hitSources += 1;
        }
      }
    }
  }

  return Math.min(aura.max_stacks, hitSources);
}

const PHYSICAL_ONLY_STAT_BUCKETS = new Set<string>([
  'def_down_pct',
  'phys_pen_pct',
  'def_pen_flat',
]);

const MAGIC_ONLY_STAT_BUCKETS = new Set<string>([
  'mdf_down_pct',
  'magic_pen_pct',
  'mdf_pen_flat',
]);

/**
 * 条件式がコアブレイク状態（target.core_state == 'broken' / target.is_broken 等）に依存するか判定する純粋ヘルパ。
 * 明示的な否定条件（!= 'broken' / !target.is_broken / target.is_broken == false）は非依存として扱う。
 */
export function isCoreBreakCondition(condition: string | undefined): boolean {
  if (!condition) return false;
  const trimmed = condition.trim();
  if (trimmed.length === 0) return false;
  if (
    /target\.core_state\s*!=\s*['"]broken['"]/.test(trimmed) ||
    /!\s*target\.is_broken\b/.test(trimmed) ||
    /target\.is_broken\s*==\s*false\b/.test(trimmed)
  ) {
    return false;
  }
  if (/\btarget\.is_broken\b/.test(trimmed)) {
    return true;
  }
  if (/target\.core_state\s*==\s*['"]broken['"]/.test(trimmed)) {
    return true;
  }
  return referencesTargetCoreState(trimmed);
}

const coreBreakTriggerModIdsCache = new WeakMap<
  Readonly<Record<string, Crimebrand>>,
  ReadonlySet<string>
>();

/** 刻印マスタから on_core_break トリガー由来のモディファイア ID 集合を O(1) キャッシュで取得する */
export function getCrimebrandCoreBreakTriggerModifierIds(
  crimebrands: Readonly<Record<string, Crimebrand>>
): ReadonlySet<string> {
  const cached = coreBreakTriggerModIdsCache.get(crimebrands);
  if (cached) return cached;
  const ids = new Set<string>();
  for (const cb of Object.values(crimebrands)) {
    const hasStringCoreBreakTrigger = cb.triggers.includes('on_core_break');
    if (hasStringCoreBreakTrigger) {
      for (const mod of cb.modifiers) {
        ids.add(mod.id);
      }
    }
    for (const trig of cb.triggers) {
      if (typeof trig !== 'object' || trig === null) continue;
      if (trig.event === 'on_core_break' || isCoreBreakCondition(trig.condition)) {
        for (const mod of trig.modifiers) {
          ids.add(mod.id);
        }
      }
    }
  }
  coreBreakTriggerModIdsCache.set(crimebrands, ids);
  return ids;
}

// 装備者（bearer）の白値・実効ステータス（ATK / DEF / MDF）を循環参照なしで純粋計算する。
// オアシス（装備者MDF×12%減防）等のステータス依存刻印や、離塵【破禁】白値入替＋暗濁の洞窟(+300 MDF)の参照元。
export function resolveUnitCombatStats(
  unitId: string,
  state: BattleSnapshot,
  dataset: GameDataset,
  includeSlotStats: boolean,
  baseTeamMembers?: readonly Record<string, unknown>[],
  battleExprCtx?: Record<string, unknown>,
  assumedConditions?: AssumedConditionFlags,
  ignoreCoreBreakEffects = false
): UnitCombatStats | null {
  const convict = dataset.convicts[unitId];
  const roster = resolveChartRoster(dataset, state.chartId, state.rosterId);
  const rosterEntry = roster?.entries.find((e) => e.convict_id === unitId);
  const allySnap = state.allies[unitId];
  const swapKind = detectUnitWhiteStatSwap(allySnap);
  const resolved = resolveConvictEffectiveBaseStats(convict, rosterEntry, {
    swapWhiteStats: swapKind,
  });
  if (!resolved) return null;

  // 眼目の鍵（充溢）緑値は 4 ステータス（HP / ATK / DEF / MDF）すべてに掛かる
  let hpPctUp = resolved.overflowBonusPct;
  let hpFlat = 0;
  let atkPctUp = resolved.overflowBonusPct;
  let atkPctDown = 0;
  let atkFlat = 0;
  let defPctUp = resolved.overflowBonusPct;
  let defFlat = 0;
  let mdfPctUp = resolved.overflowBonusPct;
  let mdfFlat = 0;
  let critDmgBonus = 0;

  if (includeSlotStats && rosterEntry) {
    const equippedSlotStats = collectEquippedCrimebrandSlotStats(rosterEntry, dataset.crimebrands);
    for (const item of equippedSlotStats.entries) {
      if (item.stat === 'hp_pct') hpPctUp += item.value;
      else if (item.stat === 'hp_flat') hpFlat += item.value;
      else if (item.stat === 'atk_pct') atkPctUp += item.value;
      else if (item.stat === 'def_pct') defPctUp += item.value;
      else if (item.stat === 'mdf_pct') mdfPctUp += item.value;
      else if (item.stat === 'crit_dmg') critDmgBonus += item.value;
    }
  }

  const baseOnlyStats: UnitCombatStats = {
    baseHp: resolved.base.hp,
    baseAtk: resolved.base.atk,
    baseDef: resolved.base.def,
    baseMdf: resolved.base.mdf,
    effectiveHp: resolved.base.hp,
    effectiveAtk: resolved.base.atk,
    effectiveDef: resolved.base.def,
    effectiveMdf: resolved.base.mdf,
    critDmgTotal: BASE_CRIT_DMG_MULT,
    whiteStatSwapped: resolved.whiteStatSwapped,
  };
  const selfBuffStacks = buildBuffStacksMap(allySnap);
  const selfExprCtx = buildUnitExprContext(rosterEntry, convict, {
    idOverride: unitId,
    lastUltId: allySnap?.lastUltId ?? null,
    pos: allySnap?.pos ?? null,
    ultCastCount: state.ultCastCountByUnit[unitId] ?? 0,
    combatStats: baseOnlyStats,
    buffStacks: selfBuffStacks,
  });
  const evalEnv: Record<string, unknown> = {
    caster: selfExprCtx,
    unit: selfExprCtx,
    bearer: selfExprCtx,
    team: baseTeamMembers ?? [],
    battle: battleExprCtx ?? buildBattleExprContext(state),
  };

  const stageBoard = dataset.stages[state.stageId]?.grid;
  let reforgeCache: Map<string, ResolvedUnitReforge> | null = null;
  const getStatReforge = (
    uid: string | undefined,
    srcConv: Convict | undefined,
    srcEntry: RosterEntry | undefined
  ): ResolvedUnitReforge | undefined => {
    if (!uid || !srcConv?.reforge || !srcEntry?.reforge || srcEntry.reforge.stage === 0) {
      return undefined;
    }
    if (reforgeCache) {
      const cached = reforgeCache.get(uid);
      if (cached) return cached;
    } else {
      reforgeCache = new Map<string, ResolvedUnitReforge>();
    }
    const res = resolveUnitReforge(srcConv, srcEntry, dataset.reforgeExAnchors);
    reforgeCache.set(uid, res);
    return res;
  };

  const applyStatModifier = (
    mod: ModifierSpec,
    stacks: number,
    srcRoster: RosterEntry | undefined,
    srcConvict: Convict | undefined,
    transferTargetUnitId?: string,
    snapshotWhiteStatSwapped?: WhiteStatSwapKind | null,
    srcTypeOverride?: ModifierSourceType,
    sourceActionId?: string
  ): void => {
    if (mod.is_state_flag_only) return;
    if (!COMBAT_STATS_COLLECT_BUCKETS.has(mod.bucket)) return;
    // crit_dmg_total 転送自身の再帰参照を物理遮断
    if (mod.bucket === 'crit_dmg' && mod.stat_transfer?.stat_basis === 'crit_dmg_total') return;
    if (
      mod.require_active_summon_id !== undefined &&
      (!srcConvict || !hasActiveSummonInSnapshot(state, srcConvict.id, mod.require_active_summon_id))
    ) {
      return;
    }
    if (mod.condition !== undefined) {
      const cRes = evaluateCondition(mod.condition, evalEnv);
      if (!cRes.ok || !cRes.value) return;
    }

    let val = 0;
    if (
      mod.overflow_heal_to_atk_ratio !== undefined ||
      (mod.overflow_heal_to_atk_ratios_by_level !== undefined &&
        mod.overflow_heal_to_atk_ratios_by_level.length > 0)
    ) {
      val = allySnap?.hpState?.overflowHealAtkByModifierId?.[mod.id] ?? 0;
    } else if (mod.stat_transfer) {
      const effectiveTransferUid =
        transferTargetUnitId ??
        (mod.stat_transfer.source === 'caster' ? srcConvict?.id : undefined);
      if (!effectiveTransferUid) return;
      const tConvict = dataset.convicts[effectiveTransferUid];
      const tEntry = roster?.entries.find((e) => e.convict_id === effectiveTransferUid);
      const tSwap =
        mod.stat_transfer.eval_mode === 'snapshot_on_cast'
          ? (snapshotWhiteStatSwapped ?? null)
          : detectUnitWhiteStatSwap(state.allies[effectiveTransferUid]);
      const tStats = resolveConvictEffectiveBaseStats(tConvict, tEntry, { swapWhiteStats: tSwap });
      if (!tStats) return;
      const ratio =
        mod.stat_transfer.ratio_by_level && mod.stat_transfer.ratio_by_level.length > 0
          ? resolveArrayBySkillLevel(
              mod.stat_transfer.ratio_by_level,
              srcRoster,
              mod.skill_slot ?? 'ult'
            )
          : mod.value !== undefined ||
              mod.values_by_level !== undefined ||
              mod.values_by_ecb_level !== undefined ||
              mod.ecb_effect_key !== undefined
            ? resolveModifierValue(mod, srcRoster, srcConvict)
            : mod.stat_transfer.ratio;
      const flatBonus =
        mod.stat_transfer.flat_bonus_by_level && mod.stat_transfer.flat_bonus_by_level.length > 0
          ? resolveArrayBySkillLevel(
              mod.stat_transfer.flat_bonus_by_level,
              srcRoster,
              mod.skill_slot ?? 'ult'
            )
          : (mod.stat_transfer.flat_bonus ?? 0);
      const basisVal =
        mod.stat_transfer.stat_basis === 'base_hp' || mod.stat_transfer.stat_basis === 'current_hp'
          ? tStats.base.hp
          : tStats.base.atk;
      val = (flatBonus + basisVal * ratio) * stacks;
    } else if (mod.formula !== undefined) {
      const fRes = evaluateFormula(mod.formula, evalEnv);
      if (!fRes.ok) return;
      val = fRes.value * stacks;
    } else {
      val = resolveModifierValue(mod, srcRoster, srcConvict) * stacks;
    }

    if (mod.amplifiers && mod.amplifiers.length > 0) {
      val *= resolveModifierAmplifierMultiplier(
        mod,
        srcConvict ? state.allies[srcConvict.id] : undefined,
        allySnap,
        srcRoster
      );
    }
    if (srcConvict?.reforge) {
      const srcReforge = getStatReforge(srcConvict.id, srcConvict, srcRoster);
      if (srcReforge && (srcReforge.buffMultipliers?.length ?? 0) > 0) {
        val *= resolveReforgeBuffMultiplier(
          srcReforge,
          mod,
          srcTypeOverride ?? mod.source_type ?? 'convict',
          allySnap?.activeBuffs,
          sourceActionId
        );
      }
    }
    if (mod.value_cap !== undefined) {
      val = Math.min(val, mod.value_cap);
    }

    switch (mod.bucket) {
      case 'hp_pct':
        hpPctUp += val;
        break;
      case 'atk_pct':
        if (val >= 0) atkPctUp += val;
        else atkPctDown += -val;
        break;
      case 'atk_down_pct':
        atkPctDown += Math.max(0, val);
        break;
      case 'atk_flat':
        atkFlat += val;
        break;
      case 'def_pct':
        defPctUp += val;
        break;
      case 'def_flat':
        defFlat += val;
        break;
      case 'mdf_pct':
        mdfPctUp += val;
        break;
      case 'mdf_flat':
        mdfFlat += val;
        break;
      case 'crit_dmg':
        critDmgBonus += val;
        break;
    }
  };

  const coreBreakTriggerModIds = ignoreCoreBreakEffects
    ? getCrimebrandCoreBreakTriggerModifierIds(dataset.crimebrands)
    : null;
  const appliedUniqueCbIds = new Set<string>();
  for (const ally of Object.values(state.allies)) {
    const isSelf = ally.convictId === unitId;
    const srcRoster = roster?.entries.find((e) => e.convict_id === ally.convictId);
    const srcConvict = dataset.convicts[ally.convictId];

    for (const passive of ally.activePassives) {
      if (!COMBAT_STATS_COLLECT_BUCKETS.has(passive.bucket)) continue;
      const applies =
        (isSelf && passive.scope !== 'other_allies') ||
        (!isSelf && passive.scope === 'other_allies') ||
        passive.scope === 'team';
      if (applies) {
        if (passive.spatial_aura) {
          const auraStacks = resolveSpatialAuraStacks(
            passive.spatial_aura,
            ally,
            allySnap,
            state,
            srcRoster,
            stageBoard
          );
          if (auraStacks > 0) {
            applyStatModifier(
              passive,
              auraStacks,
              srcRoster,
              srcConvict,
              undefined,
              undefined,
              passive.source_type ?? 'convict'
            );
          }
        } else {
          applyStatModifier(
            passive,
            1,
            srcRoster,
            srcConvict,
            undefined,
            undefined,
            passive.source_type ?? 'convict'
          );
        }
      }
    }

    if (srcRoster) {
      for (const cbId of srcRoster.crimebrands) {
        const cb = dataset.crimebrands[cbId];
        if (!cb) continue;
        if (!cb.triggers.includes('always') && !cb.triggers.includes('battle_init')) continue;
        if (cb.unique_in_team && appliedUniqueCbIds.has(cb.id)) continue;
        const cbDefaultScope = cb.scope ?? 'self';
        let appliedAny = false;
        for (const mod of cb.modifiers) {
          if (!COMBAT_STATS_COLLECT_BUCKETS.has(mod.bucket)) continue;
          if (
            coreBreakTriggerModIds &&
            (isCoreBreakCondition(mod.condition) || coreBreakTriggerModIds.has(mod.id))
          ) {
            continue;
          }
          if (!checkRequires(mod.requires, srcRoster).satisfied) continue;
          const effectiveScope =
            mod.scope === 'self' && cbDefaultScope !== 'self' ? cbDefaultScope : mod.scope;
          const applies =
            effectiveScope === 'team' ||
            (effectiveScope === 'self' && isSelf) ||
            (effectiveScope === 'other_allies' && !isSelf);
          if (applies) {
            applyStatModifier(mod, 1, srcRoster, srcConvict);
            appliedAny = true;
          }
        }
        if (cb.unique_in_team && appliedAny) {
          appliedUniqueCbIds.add(cb.id);
        }
      }
    }

    if (isSelf) {
      for (const buff of ally.activeBuffs) {
        if (!COMBAT_STATS_COLLECT_BUCKETS.has(buff.modifier.bucket)) continue;
        if (
          coreBreakTriggerModIds &&
          buff.sourceType === 'crimebrand' &&
          (isCoreBreakCondition(buff.modifier.condition) ||
            coreBreakTriggerModIds.has(buff.modifier.id))
        ) {
          continue;
        }
        const bRoster = roster?.entries.find((e) => e.convict_id === buff.sourceUnitId);
        const bConvict = dataset.convicts[buff.sourceUnitId];
        applyStatModifier(
          buff.modifier,
          buff.stacks,
          bRoster,
          bConvict,
          buff.transferTargetUnitId,
          buff.snapshotWhiteStatSwapped,
          buff.sourceType,
          buff.latestProvenance?.actionId ?? buff.firstProvenance?.actionId
        );
      }
    }
  }

  if (allySnap) {
    for (const field of state.fields) {
      if (!posInTiles(allySnap.pos, field.tiles)) continue;
      const fRoster = roster?.entries.find((e) => e.convict_id === field.sourceUnitId);
      const fConvict = dataset.convicts[field.sourceUnitId];
      for (const mod of field.modifiers) {
        if (!COMBAT_STATS_COLLECT_BUCKETS.has(mod.bucket)) continue;
        if (mod.scope === 'enemy' || mod.scope === 'all_enemies' || mod.scope === 'target') continue;
        applyStatModifier(mod, 1, fRoster, fConvict);
      }
    }
  }

  // 発動仮定モードで未発火トリガーが装備者ステ（例: 暗濁の洞窟 on_ult MDF+150）を強化する場合の純粋反映
  if (assumedConditions?.assumedTriggers && assumedConditions.assumedTriggers.length > 0) {
    for (const trig of assumedConditions.assumedTriggers) {
      if (!COMBAT_STATS_COLLECT_BUCKETS.has(trig.modifier.bucket)) continue;
      if (
        coreBreakTriggerModIds &&
        (trig.requirement === 'core_break' ||
          isCoreBreakCondition(trig.modifier.condition) ||
          coreBreakTriggerModIds.has(trig.modifier.id))
      ) {
        continue;
      }
      const cb = dataset.crimebrands[trig.crimebrandId];
      if (cb?.unique_in_team && appliedUniqueCbIds.has(cb.id)) continue;
      const isSelf = trig.sourceUnitId === unitId;
      const applies =
        trig.effectiveScope === 'team' ||
        (trig.effectiveScope === 'self' && isSelf) ||
        (trig.effectiveScope === 'other_allies' && !isSelf);
      if (!applies) continue;
      const alreadyActive = Boolean(
        allySnap?.activeBuffs.some(
          (b) => b.sourceUnitId === trig.sourceUnitId && b.modifier.id === trig.modifier.id
        )
      );
      if (alreadyActive) continue;
      const tRoster = roster?.entries.find((e) => e.convict_id === trig.sourceUnitId);
      const tConvict = dataset.convicts[trig.sourceUnitId];
      applyStatModifier(trig.modifier, trig.stacks, tRoster, tConvict);
      if (cb?.unique_in_team) {
        appliedUniqueCbIds.add(cb.id);
      }
    }
  }

  return {
    baseHp: resolved.base.hp,
    baseAtk: resolved.base.atk,
    baseDef: resolved.base.def,
    baseMdf: resolved.base.mdf,
    effectiveHp: roundTo(Math.max(1, resolved.base.hp * (1 + hpPctUp) + hpFlat), 4),
    effectiveAtk: roundTo(
      Math.max(0, resolved.base.atk * (1 + atkPctUp) * Math.max(0, 1 - atkPctDown) + atkFlat),
      4
    ),
    effectiveDef: roundTo(Math.max(0, resolved.base.def * (1 + defPctUp) + defFlat), 4),
    effectiveMdf: roundTo(Math.max(0, resolved.base.mdf * (1 + mdfPctUp) + mdfFlat), 4),
    critDmgTotal: roundTo(Math.max(1.0, BASE_CRIT_DMG_MULT + critDmgBonus), 6),
    whiteStatSwapped: resolved.whiteStatSwapped,
  };
}

function resolveCandidateDependencies(
  cand: CandidateModifier,
  state: BattleSnapshot,
  casterId: string,
  casterSnap: AllySnapshot | undefined,
  enemySnap: EnemySnapshot | undefined,
  targetEnemyId: string,
  rules: RulesFile,
  locale: Locale
): DependencyTrace[] {
  const deps: DependencyTrace[] = [];
  const seenKeys = new Set<string>();
  const pushUnique = (dep: DependencyTrace): void => {
    const k = `${dep.kind}|${dep.stateKey ?? ''}|${dep.commandId ?? ''}|${dep.effectAbsF ?? ''}|${dep.effectPriority ?? ''}`;
    if (seenKeys.has(k)) return;
    seenKeys.add(k);
    deps.push(dep);
  };

  const resolvedModLabel = resolveLocalizedText(cand.modifier.label, locale, undefined, cand.modifier.id);

  // 1. 設置力場由来
  if (cand.originKind === 'field' && cand.provenance) {
    const p = cand.provenance;
    const fieldLbl = cand.fieldLabel ?? resolvedModLabel;
    pushUnique({
      kind: 'field',
      label: translate(locale, 'engine.bd.depField', { label: fieldLbl }),
      sourceUnitId: p.sourceUnitId,
      commandId: p.commandId,
      actionId: p.actionId,
      castAbsF: p.castAbsF,
      castSubF: p.castSubF,
      effectAbsF: p.effectAbsF,
      effectSubF: p.effectSubF,
      effectPriority: p.effectPriority,
      seq: p.seq,
      stateKey: cand.stateKey ?? `field:${p.sourceUnitId}:${cand.modifier.id}`,
      detail: cand.fieldLabel,
    });
  }

  // 2. 時限バフ／デバフ・イベント起動型刻印由来
  if ((cand.originKind === 'buff' || cand.originKind === 'debuff') && cand.provenance) {
    const p = cand.provenance;
    const detailParts: string[] = [];
    if (cand.stacks > 1) {
      detailParts.push(`×${cand.stacks}`);
    }
    if (cand.remainingF !== null && cand.remainingF !== undefined) {
      detailParts.push(`${cand.remainingF}F`);
    }
    const labelKey =
      cand.sourceType === 'crimebrand' && (p.commandId || p.actionId)
        ? 'engine.bd.depCbTrigger'
        : cand.originKind === 'debuff'
          ? 'engine.bd.depDebuff'
          : 'engine.bd.depBuff';
    pushUnique({
      kind: 'buff',
      label: translate(locale, labelKey, { label: resolvedModLabel }),
      sourceUnitId: p.sourceUnitId,
      commandId: p.commandId,
      actionId: p.actionId,
      castAbsF: p.castAbsF,
      castSubF: p.castSubF,
      effectAbsF: p.effectAbsF,
      effectSubF: p.effectSubF,
      effectPriority: p.effectPriority,
      seq: p.seq,
      stateKey: cand.stateKey ?? `${cand.originKind}:${p.sourceUnitId}:${cand.modifier.id}`,
      detail: detailParts.length > 0 ? detailParts.join(' / ') : undefined,
    });
  }

  // 3. 条件式および宣言的ターゲットマーク条件が参照する動的状態（マーク・直前必殺・コアブレイク）
  if (cand.modifier.target_has_mark) {
    const tag = cand.modifier.target_has_mark;
    const mark = enemySnap?.marks[tag];
    if (mark) {
      const p = mark.firstProvenance ?? mark.latestProvenance;
      pushUnique({
        kind: 'mark',
        label: translate(locale, 'engine.bd.depMark', {
          mark: resolveMarkLabel(tag, locale, rules.mark_labels),
        }),
        sourceUnitId: p?.sourceUnitId ?? mark.sourceUnitId,
        commandId: p?.commandId,
        actionId: p?.actionId,
        castAbsF: p?.castAbsF,
        castSubF: p?.castSubF,
        effectAbsF: p?.effectAbsF ?? mark.appliedAtF,
        effectSubF: p?.effectSubF ?? 0,
        effectPriority: p?.effectPriority ?? 40,
        seq: p?.seq,
        stateKey: `mark:${targetEnemyId}:${tag}`,
        detail: `${tag} (${mark.stacks}/${mark.maxStacks})`,
      });
    }
  }
  if (cand.modifier.condition) {
    const cond = cand.modifier.condition;

    // 3a. `'xxx_mark' in target.marks` -> 初回付与由来を紐付け
    const markTags = extractReferencedTargetMarks(cond);
    for (const tag of markTags) {
      const mark = enemySnap?.marks[tag];
      if (!mark) continue;
      const p = mark.firstProvenance ?? mark.latestProvenance;
      pushUnique({
        kind: 'mark',
        label: translate(locale, 'engine.bd.depMark', {
          mark: resolveMarkLabel(tag, locale, rules.mark_labels),
        }),
        sourceUnitId: p?.sourceUnitId ?? mark.sourceUnitId,
        commandId: p?.commandId,
        actionId: p?.actionId,
        castAbsF: p?.castAbsF,
        castSubF: p?.castSubF,
        effectAbsF: p?.effectAbsF ?? mark.appliedAtF,
        effectSubF: p?.effectSubF ?? 0,
        effectPriority: p?.effectPriority ?? 40,
        seq: p?.seq,
        stateKey: `mark:${targetEnemyId}:${tag}`,
        detail: `${tag} (${mark.stacks}/${mark.maxStacks})`,
      });
    }

    // 3b. `target.mark_stacks.<tag>` -> 最新スタック到達由来を紐付け
    const stackMarkTags = extractReferencedTargetMarkStacks(cond);
    for (const tag of stackMarkTags) {
      const mark = enemySnap?.marks[tag];
      if (!mark) continue;
      const p = mark.latestProvenance ?? mark.firstProvenance;
      pushUnique({
        kind: 'mark',
        label: translate(locale, 'engine.bd.depMarkStacks', {
          mark: resolveMarkLabel(tag, locale, rules.mark_labels),
          stacks: mark.stacks,
        }),
        sourceUnitId: p?.sourceUnitId ?? mark.sourceUnitId,
        commandId: p?.commandId,
        actionId: p?.actionId,
        castAbsF: p?.castAbsF,
        castSubF: p?.castSubF,
        effectAbsF: p?.effectAbsF ?? mark.appliedAtF,
        effectSubF: p?.effectSubF ?? 0,
        effectPriority: p?.effectPriority ?? 40,
        seq: p?.seq,
        stateKey: `mark:${targetEnemyId}:${tag}`,
        detail: `${tag} (${mark.stacks}/${mark.maxStacks})`,
      });
    }

    // 3c. `caster.last_ult_id` -> 直前必殺コマンド由来
    if (referencesCasterLastUlt(cond) && casterSnap?.lastUlt) {
      const lu = casterSnap.lastUlt;
      pushUnique({
        kind: 'last_ult',
        label: translate(locale, 'engine.bd.depLastUlt', { actionId: lu.actionId }),
        sourceUnitId: casterId,
        commandId: lu.commandId,
        actionId: lu.actionId,
        castAbsF: lu.castAbsF,
        castSubF: lu.castSubF,
        effectAbsF: lu.castAbsF,
        effectSubF: lu.castSubF,
        effectPriority: 10,
        stateKey: `last_ult:${casterId}:${lu.commandId}`,
        detail: `last_ult_id = ${lu.actionId}`,
      });
    }

    // 3d. `target.core_state` / `target.current_cores` 参照かつブレイク中 -> ブレイク由来
    if (referencesTargetCoreState(cond) && enemySnap?.coreState === 'broken') {
      const bp = enemySnap.coreBreakProvenance;
      pushUnique({
        kind: 'core_break',
        label: translate(locale, 'engine.bd.coreBreakTriggered'),
        sourceUnitId: bp?.sourceUnitId ?? targetEnemyId,
        commandId: bp?.commandId,
        actionId: bp?.actionId,
        castAbsF: bp?.castAbsF,
        castSubF: bp?.castSubF,
        effectAbsF: bp?.effectAbsF,
        effectSubF: bp?.effectSubF,
        effectPriority: bp?.effectPriority ?? 30,
        seq: bp?.seq,
        stateKey: `core_break:${targetEnemyId}`,
        detail: translate(locale, 'engine.bd.coreBreakRemainDetail', {
          frames: enemySnap.breakRemainingF,
        }),
      });
    }

    // 3e. `battle.last_moved_ally_id` / `caster_is_last_moved` 参照 -> 直近移動コマンド由来
    if (referencesLastMovedAlly(cond) && state.lastMovedAllyId && state.lastMovedAllyProvenance) {
      const mp = state.lastMovedAllyProvenance;
      const movedName = state.allies[state.lastMovedAllyId]?.name ?? state.lastMovedAllyId;
      pushUnique({
        kind: 'buff',
        label: translate(locale, 'engine.bd.depLastMoved', { actor: movedName }),
        sourceUnitId: mp.sourceUnitId,
        commandId: mp.commandId,
        actionId: mp.actionId,
        castAbsF: mp.castAbsF,
        castSubF: mp.castSubF,
        effectAbsF: mp.effectAbsF,
        effectSubF: mp.effectSubF,
        effectPriority: mp.effectPriority,
        stateKey: `last_moved:${state.lastMovedAllyId}:${mp.commandId ?? mp.effectAbsF}`,
      });
    }
  }

  // 4. 動的コマンドに依存しない常駐パッシブ・枷・刻印・モジュール等
  if (deps.length === 0) {
    deps.push({
      kind: 'passive_always',
      label: resolvedModLabel,
      sourceUnitId: cand.sourceUnitId,
      stateKey: `passive:${cand.sourceUnitId}:${cand.modifier.id}`,
      detail: cand.modifier.condition
        ? translate(locale, 'engine.bd.depPassiveCond', { cond: cand.modifier.condition })
        : translate(locale, 'engine.bd.depPassiveAlways'),
    });
  }

  return deps;
}

interface EvaluatedCandidate {
  bucketId: string;
  maxGroup?: string;
  combineOverride?: ModifierSpec['combine_override'];
  candidate?: CandidateModifier;
  trace: BucketEntryTrace;
}

function tilesOverlap(a: readonly GridPos[], b: readonly GridPos[]): boolean {
  for (const ta of a) {
    for (const tb of b) {
      if (ta.x === tb.x && ta.y === tb.y) {
        return true;
      }
    }
  }
  return false;
}

function posInTiles(pos: GridPos, tiles: readonly GridPos[]): boolean {
  return tiles.some((t) => t.x === pos.x && t.y === pos.y);
}

function findActionAndDamageEffect(
  state: BattleSnapshot,
  dataset: GameDataset,
  casterId: string,
  actionId: string,
  explicitSeq?: number
): { action: ActionSpec | undefined; seq: number; dmgEffect: Extract<EffectAtom, { type: 'dmg' }> | undefined } {
  let action: ActionSpec | undefined;
  if (casterId === 'chief') {
    action = dataset.chiefPotestas[actionId]?.action;
  } else {
    action = dataset.convicts[casterId]?.actions.find((a) => a.id === actionId);
  }

  if (!action) {
    return { action: undefined, seq: explicitSeq ?? 1, dmgEffect: undefined };
  }

  // seq 未指定時は同フレーム activeEvents 内の該当ダメージ着弾ステップを優先参照する
  let resolvedSeq = explicitSeq;
  if (resolvedSeq === undefined) {
    const activeHit = state.activeEvents.find(
      (ev): ev is Extract<typeof ev, { kind: 'effect_hit' }> =>
        ev.kind === 'effect_hit' &&
        ev.actor === casterId &&
        ev.actionId === actionId &&
        ev.effect.type === 'dmg'
    );
    if (activeHit) {
      resolvedSeq = activeHit.seq;
    }
  }

  if (resolvedSeq !== undefined) {
    const step = action.events.find((s) => s.seq === resolvedSeq);
    const dmg = step?.effects.find(
      (e): e is Extract<EffectAtom, { type: 'dmg' }> => e.type === 'dmg'
    );
    if (dmg) {
      return { action, seq: resolvedSeq, dmgEffect: dmg };
    }
  }

  for (const step of action.events) {
    const dmg = step.effects.find(
      (e): e is Extract<EffectAtom, { type: 'dmg' }> => e.type === 'dmg'
    );
    if (dmg) {
      return { action, seq: step.seq, dmgEffect: dmg };
    }
  }

  // 直接 dmg 効果を持たないマーク付与アクション（例: 離塵『離火』）は、対応する periodic_dots 定義から仮想 dmg 仕様を解決する
  const convict = dataset.convicts[casterId];
  const matchedDot = convict?.periodic_dots?.find((d) => d.source_action_id === actionId);
  if (matchedDot) {
    return {
      action,
      seq: resolvedSeq ?? 1,
      dmgEffect: {
        type: 'dmg',
        pri: matchedDot.priority,
        mult: matchedDot.mult,
        skill_slot: matchedDot.skill_slot,
        level_multipliers: matchedDot.level_multipliers,
        ecb_multipliers: matchedDot.ecb_multipliers,
        defense_kind: matchedDot.defense_kind,
        damage_tags: matchedDot.damage_tags,
        crit_mode: matchedDot.crit_mode,
      },
    };
  }

  return { action, seq: resolvedSeq ?? 1, dmgEffect: undefined };
}

function formatConditionFailureReason(
  condition: string,
  currentMarks: readonly string[],
  locale: Locale
): string {
  const referencedMarks = extractReferencedTargetMarks(condition);
  const missingMarks = referencedMarks.filter((m) => !currentMarks.includes(m));
  if (missingMarks.length > 0) {
    return translate(locale, 'engine.bd.condMissingMarks', {
      marks: missingMarks.map((m) => `'${m}'`).join(', '),
      cond: condition,
    });
  }
  return translate(locale, 'engine.bd.condFailed', { cond: condition });
}

function collectCandidateModifiers(
  state: BattleSnapshot,
  dataset: GameDataset,
  casterId: string,
  targetEnemyId: string,
  options: DamageBreakdownOptions
): CandidateModifier[] {
  const candidates: CandidateModifier[] = [];
  const roster = resolveChartRoster(dataset, state.chartId, state.rosterId);
  const stage = dataset.stages[state.stageId];
  const casterSnap = state.allies[casterId];
  const enemySnap = state.enemies[targetEnemyId];

  // 1. 編成メンバーの有効パッシブ・常時／戦闘開始刻印・有効バフ
  //    unique_in_team: true の刻印は同 ID を編成内で 1 回のみ適用し二重加算を防止する
  const appliedUniqueCrimebrandIds = new Set<string>();
  for (const ally of Object.values(state.allies)) {
    const isCaster = ally.convictId === casterId;

    const rosterEntry = roster?.entries.find((e) => e.convict_id === ally.convictId);
    for (const passive of ally.activePassives) {
      const applies =
        (isCaster && passive.scope !== 'other_allies') ||
        (!isCaster && passive.scope === 'other_allies') ||
        passive.scope === 'team' ||
        passive.scope === 'all_enemies' ||
        passive.scope === 'enemy';
      if (applies) {
        if (passive.spatial_aura) {
          const auraStacks = resolveSpatialAuraStacks(
            passive.spatial_aura,
            ally,
            casterSnap,
            state,
            rosterEntry,
            stage?.grid
          );
          if (auraStacks > 0) {
            candidates.push({
              sourceUnitId: ally.convictId,
              sourceType: passive.source_type ?? 'convict',
              modifier: passive,
              stacks: auraStacks,
              originKind: 'passive',
            });
          } else {
            candidates.push({
              sourceUnitId: ally.convictId,
              sourceType: passive.source_type ?? 'convict',
              modifier: passive,
              stacks: 1,
              originKind: 'passive',
              inactiveReason: translate(options.locale ?? DEFAULT_LOCALE, 'engine.bd.condFailed', {
                cond: `spatial_aura(${formatAreaSpecLabel(passive.spatial_aura.area)})`,
              }),
            });
          }
        } else {
          candidates.push({
            sourceUnitId: ally.convictId,
            sourceType: passive.source_type ?? 'convict',
            modifier: passive,
            stacks: 1,
            originKind: 'passive',
          });
        }
      }
    }

    // 枷数・専属未開放等の requires 未達パッシブも inactive_condition として根拠ツリーへ可視化する
    for (const inactive of ally.inactivePassives) {
      const passive = inactive.modifier;
      const applies =
        (isCaster && passive.scope !== 'other_allies') ||
        (!isCaster && passive.scope === 'other_allies') ||
        passive.scope === 'team' ||
        passive.scope === 'all_enemies' ||
        passive.scope === 'enemy';
      if (applies) {
        candidates.push({
          sourceUnitId: ally.convictId,
          sourceType: passive.source_type ?? 'convict',
          modifier: passive,
          stacks: 1,
          originKind: 'passive',
          inactiveReason: inactive.reason,
        });
      }
    }

    if (rosterEntry) {
      for (const cbId of rosterEntry.crimebrands) {
        const cb = dataset.crimebrands[cbId];
        if (!cb) continue;
        // on_enter 等の時限刻印は activeBuffs 側で残F管理されるため二重計上を避ける
        if (!cb.triggers.includes('always') && !cb.triggers.includes('battle_init')) {
          continue;
        }
        if (cb.unique_in_team && appliedUniqueCrimebrandIds.has(cb.id)) {
          continue;
        }
        const cbDefaultScope = cb.scope ?? 'self';
        let appliedAnyFromCb = false;
        for (const mod of cb.modifiers) {
          if (!checkRequires(mod.requires, rosterEntry).satisfied) {
            continue;
          }
          // モディファイア固有の scope を優先し、'self'（既定値）かつ刻印側に team/other_allies 指定があれば継承する
          const effectiveScope =
            mod.scope === 'self' && cbDefaultScope !== 'self' ? cbDefaultScope : mod.scope;
          const applies =
            effectiveScope === 'team' ||
            effectiveScope === 'all_enemies' ||
            effectiveScope === 'enemy' ||
            (effectiveScope === 'self' && isCaster) ||
            (effectiveScope === 'other_allies' && !isCaster);
          if (applies) {
            candidates.push({
              sourceUnitId: ally.convictId,
              sourceType: mod.source_type ?? 'crimebrand',
              modifier: mod,
              stacks: 1,
              originKind: 'crimebrand_always',
              crimebrandId: cb.id,
            });
            appliedAnyFromCb = true;
          }
        }
        if (cb.unique_in_team && appliedAnyFromCb) {
          appliedUniqueCrimebrandIds.add(cb.id);
        }
      }
    }

    // 味方自身に付与されているバフ（発動者本人のみ対象）
    if (isCaster) {
      for (const buff of ally.activeBuffs) {
        candidates.push({
          sourceUnitId: buff.sourceUnitId,
          sourceType: buff.sourceType,
          modifier: buff.modifier,
          stacks: buff.stacks,
          originKind: 'buff',
          provenance: buff.latestProvenance ?? buff.firstProvenance,
          stateKey: `buff:${buff.uniqueGroupKey ?? buff.sourceUnitId}:${buff.modifier.id}`,
          remainingF: buff.remainingF,
          transferTargetUnitId: buff.transferTargetUnitId,
          snapshotWhiteStatSwapped: buff.snapshotWhiteStatSwapped,
          crimebrandId: buff.crimebrandId,
        });
      }
    }
  }

  // 2. 対象敵に付与されているデバフ
  if (enemySnap) {
    for (const debuff of enemySnap.debuffs) {
      candidates.push({
        sourceUnitId: debuff.sourceUnitId,
        sourceType: debuff.sourceType,
        modifier: debuff.modifier,
        stacks: debuff.stacks,
        originKind: 'debuff',
        provenance: debuff.latestProvenance ?? debuff.firstProvenance,
        stateKey: `debuff:${targetEnemyId}:${debuff.uniqueGroupKey ?? debuff.sourceUnitId}:${debuff.modifier.id}`,
        remainingF: debuff.remainingF,
        crimebrandId: debuff.crimebrandId,
      });
    }
  }

  // 3. 設置中の力場（味方または対象敵が効果範囲内にいる場合）
  for (const field of state.fields) {
    for (const mod of field.modifiers) {
      const isEnemyScope =
        mod.scope === 'enemy' || mod.scope === 'all_enemies' || mod.scope === 'target';
      const inRange = isEnemyScope
        ? enemySnap !== undefined && tilesOverlap(field.tiles, enemySnap.footprint)
        : casterSnap !== undefined && posInTiles(casterSnap.pos, field.tiles);
      if (inRange) {
        candidates.push({
          sourceUnitId: field.sourceUnitId,
          sourceType: mod.source_type ?? 'field',
          modifier: mod,
          stacks: 1,
          originKind: 'field',
          provenance: field.provenance,
          stateKey: `field:${field.instanceId}`,
          fieldLabel: field.label,
        });
      }
    }
  }

  // 4. ステージ選択バフ（selected_buffs）
  const selectedBuffs = options.selectedBuffs ?? state.selectedBuffs;
  if (stage) {
    for (const buffId of selectedBuffs) {
      const stageMod = stage.stage_modifiers.find((m) => m.id === buffId);
      if (stageMod) {
        candidates.push({
          sourceUnitId: 'stage',
          sourceType: stageMod.source_type ?? 'stage',
          modifier: stageMod,
          stacks: 1,
          originKind: 'stage',
        });
      }
    }
  }

  // 5. 選択モジュール（selected_modules）
  const selectedModules = options.selectedModules ?? state.selectedModules;
  for (const modId of selectedModules) {
    const modSpec = dataset.modules[modId];
    if (!modSpec) continue;
    for (const mod of modSpec.modifiers) {
      candidates.push({
        sourceUnitId: modId,
        sourceType: mod.source_type ?? 'module',
        modifier: mod,
        stacks: 1,
        originKind: 'module',
      });
    }
  }

  // 6. オプション追加モディファイア（試算プレビュー・単体テスト用）
  if (options.extraModifiers) {
    for (const extra of options.extraModifiers) {
      candidates.push({
        sourceUnitId: extra.sourceUnitId,
        sourceType: extra.sourceType,
        modifier: extra.modifier,
        stacks: extra.stacks ?? 1,
        originKind: 'extra',
      });
    }
  }

  // 7. 発動仮定モード用：未発火イベント起動型刻印トリガーの純粋注入（実発火済み・unique_in_team 重複は厳格除外）
  if (
    options.assumedConditions?.assumedTriggers &&
    options.assumedConditions.assumedTriggers.length > 0
  ) {
    const targetUnitId = options.assumedConditions.targetUnitId;
    const otherAlliesUniqueCbIds = new Set<string>();
    if (roster) {
      for (const entry of roster.entries) {
        if (entry.convict_id === targetUnitId) continue;
        for (const cbId of entry.crimebrands) {
          if (dataset.crimebrands[cbId]?.unique_in_team) {
            otherAlliesUniqueCbIds.add(cbId);
          }
        }
      }
    }

    for (const trig of options.assumedConditions.assumedTriggers) {
      if (options.ignoreCoreBreakEffects && trig.requirement === 'core_break') {
        continue;
      }
      const cb = dataset.crimebrands[trig.crimebrandId];
      if (
        cb?.unique_in_team &&
        (otherAlliesUniqueCbIds.has(cb.id) || appliedUniqueCrimebrandIds.has(cb.id))
      ) {
        continue;
      }
      const isBearerCaster = trig.sourceUnitId === casterId;
      const isEnemyTarget =
        trig.effectiveScope === 'enemy' || trig.effectiveScope === 'all_enemies';
      const applies =
        trig.effectiveScope === 'team' ||
        isEnemyTarget ||
        (trig.effectiveScope === 'self' && isBearerCaster) ||
        (trig.effectiveScope === 'other_allies' && !isBearerCaster);
      if (!applies) continue;

      const alreadyActive = isEnemyTarget
        ? Boolean(
            enemySnap?.debuffs.some(
              (d) =>
                d.modifier.id === trig.modifier.id &&
                (cb?.unique_in_team || d.sourceUnitId === trig.sourceUnitId)
            )
          )
        : Boolean(
            casterSnap?.activeBuffs.some(
              (b) =>
                b.modifier.id === trig.modifier.id &&
                (cb?.unique_in_team || b.sourceUnitId === trig.sourceUnitId)
            )
          );
      if (alreadyActive) continue;

      candidates.push({
        sourceUnitId: trig.sourceUnitId,
        sourceType: 'crimebrand',
        modifier: trig.modifier,
        stacks: trig.stacks,
        originKind: isEnemyTarget ? 'debuff' : 'buff',
        crimebrandId: trig.crimebrandId,
        assumedRequirements: [trig.requirement],
        requiresBearer3x3: trig.requiresBearer3x3,
      });
    }
  }

  return candidates;
}

// ダメージ計算根拠ツリー（DamageBreakdown）を純粋関数で算出する
export function evaluateDamageBreakdown(
  state: BattleSnapshot,
  rules: RulesFile,
  dataset: GameDataset,
  casterId: string,
  actionId: string,
  targetEnemyId: string,
  options: DamageBreakdownOptions = {}
): DamageBreakdown {
  const locale: Locale = options.locale ?? DEFAULT_LOCALE;
  const caster = dataset.convicts[casterId];
  const roster = resolveChartRoster(dataset, state.chartId, state.rosterId);
  const rosterEntry = roster?.entries.find((e) => e.convict_id === casterId);
  const casterSnap = state.allies[casterId];
  const enemySnap = state.enemies[targetEnemyId];

  const { action, seq, dmgEffect } = findActionAndDamageEffect(
    state,
    dataset,
    casterId,
    actionId,
    options.seq
  );

  const rawTags = options.damageTagsOverride ?? dmgEffect?.damage_tags ?? [];
  const { tags: expandedTags, defenseKind } = expandDamageTags(
    rawTags,
    rules,
    options.defenseKindOverride ?? dmgEffect?.defense_kind
  );

  const rawBaseMultiplier =
    options.baseMultiplierOverride ?? resolveDamageMultiplier(dmgEffect, action, rosterEntry);

  const periodicDot = options.periodicDot;
  const currentMarks = enemySnap ? Object.keys(enemySnap.marks) : [];
  const targetMarkStacks: Record<string, number> = enemySnap
    ? Object.fromEntries(Object.entries(enemySnap.marks).map(([k, v]) => [k, v.stacks]))
    : {};
  const targetDebuffStacks: Record<string, number> = {};
  const targetDebuffIds: string[] = [];
  if (enemySnap && enemySnap.debuffs.length > 0) {
    for (const d of enemySnap.debuffs) {
      const mid = d.modifier.id;
      const prev = targetDebuffStacks[mid];
      if (prev === undefined) {
        targetDebuffIds.push(mid);
        targetDebuffStacks[mid] = d.stacks;
      } else if (d.stacks > prev) {
        targetDebuffStacks[mid] = d.stacks;
      }
    }
  }
  const casterKillCount = state.defeatedCountByUnit?.[casterId] ?? 0;
  // 最終ティックがマーク失効フレーム（mark_expire pri=9）と一致した場合でも、当該 DoT ティック自身の
  // マーク参照・スタック連動式が 0 落ちしないよう当該マークのみ評価コンテキストへ保持する
  if (periodicDot && !currentMarks.includes(periodicDot.sourceMark)) {
    currentMarks.push(periodicDot.sourceMark);
    targetMarkStacks[periodicDot.sourceMark] = Math.max(1, periodicDot.stacksAtTick);
  }
  const professionCounts = new Map<string, number>();
  for (const entry of roster?.entries ?? []) {
    const t = dataset.convicts[entry.convict_id]?.tendency;
    if (t) {
      professionCounts.set(t, (professionCounts.get(t) ?? 0) + 1);
    }
  }

  const battleExprCtx = buildBattleExprContext(state);
  const slotStatsApplied = Boolean(options.includeCrimebrandSlotStats);
  let cachedBaseTeamMembers: Array<Record<string, unknown>> | null = null;
  const getBaseTeamMembers = (): Array<Record<string, unknown>> => {
    if (!cachedBaseTeamMembers) {
      cachedBaseTeamMembers = (roster?.entries ?? []).map((entry) => {
        const snap = state.allies[entry.convict_id];
        return buildUnitExprContext(entry, dataset.convicts[entry.convict_id], {
          lastUltId: snap?.lastUltId ?? null,
          pos: snap?.pos ?? null,
          ultCastCount: state.ultCastCountByUnit[entry.convict_id] ?? 0,
          buffStacks: buildBuffStacksMap(snap),
        });
      });
    }
    return cachedBaseTeamMembers;
  };

  const ignoreCoreBreakEffects = Boolean(options.ignoreCoreBreakEffects);
  const coreBreakTriggerModIds = ignoreCoreBreakEffects
    ? getCrimebrandCoreBreakTriggerModifierIds(dataset.crimebrands)
    : null;

  // 装備者ステータス（base_atk / base_mdf / effective_atk / effective_mdf 等）をユニット単位で遅延解決＆キャッシュ
  const combatStatsCache = new Map<string, UnitCombatStats | null>();
  const getUnitCombatStats = (uid: string): UnitCombatStats | null => {
    if (combatStatsCache.has(uid)) {
      return combatStatsCache.get(uid) ?? null;
    }
    const computed = resolveUnitCombatStats(
      uid,
      state,
      dataset,
      slotStatsApplied,
      getBaseTeamMembers(),
      battleExprCtx,
      options.assumedConditions,
      ignoreCoreBreakEffects
    );
    combatStatsCache.set(uid, computed);
    return computed;
  };

  const casterBuffStacks = buildBuffStacksMap(casterSnap);
  const casterBaseExprCtx = buildUnitExprContext(rosterEntry, caster, {
    idOverride: casterId,
    lastUltId: casterSnap?.lastUltId ?? null,
    pos: casterSnap?.pos ?? null,
    ultCastCount: state.ultCastCountByUnit[casterId] ?? 0,
    buffStacks: casterBuffStacks,
  });
  let casterRichExprCtx: Record<string, unknown> | null = null;
  const getCasterRichExprCtx = (): Record<string, unknown> => {
    if (!casterRichExprCtx) {
      casterRichExprCtx = buildUnitExprContext(rosterEntry, caster, {
        idOverride: casterId,
        lastUltId: casterSnap?.lastUltId ?? null,
        pos: casterSnap?.pos ?? null,
        ultCastCount: state.ultCastCountByUnit[casterId] ?? 0,
        combatStats: getUnitCombatStats(casterId),
        buffStacks: casterBuffStacks,
      });
    }
    return casterRichExprCtx;
  };
  const casterExprCtx = casterBaseExprCtx;

  const casterUniqueProfession = Boolean(
    caster?.tendency && (professionCounts.get(caster.tendency) ?? 0) === 1
  );

  const exprEnv: Record<string, unknown> = {
    caster: casterExprCtx,
    unit: casterExprCtx,
    bearer: casterExprCtx,
    action: {
      id: actionId,
      category: action?.category ?? null,
    },
    target: {
      id: targetEnemyId,
      instance_id: targetEnemyId,
      classification: enemySnap?.classification ?? null,
      is_elite: enemySnap?.isElite ?? false,
      is_boss: enemySnap?.classification === 'boss',
      stat_grades: enemySnap?.statGrades ?? {},
      stats: enemySnap?.stats ?? { hp: null, def: null, mdf: null },
      has_core: enemySnap?.hasCore ?? false,
      max_cores: enemySnap?.maxCores ?? 0,
      core_state: enemySnap?.coreState ?? 'none',
      current_cores: enemySnap?.currentCores ?? 0,
      pos: enemySnap ? enemySnap.gridPos : null,
      footprint: enemySnap ? enemySnap.footprint : [],
      marks: currentMarks,
      mark_stacks: targetMarkStacks,
      debuffs: targetDebuffIds,
      debuff_stacks: targetDebuffStacks,
    },
    event: {
      damage_tags: expandedTags,
      defense_kind: defenseKind,
      seq,
      is_periodic_dot: Boolean(periodicDot),
      dot_tick_index: periodicDot?.tickIndex ?? 0,
    },
    battle: battleExprCtx,
    caster_kill_count: casterKillCount,
    caster_is_last_moved: state.lastMovedAllyId !== null && casterId === state.lastMovedAllyId,
    caster_unique_profession: casterUniqueProfession,
  };

  // 周期 DoT の mult_formula（スタック数 target.mark_stacks.<tag> や base_mult 参照）を安全AST評価器で解決
  let baseMultiplier = rawBaseMultiplier;
  if (periodicDot?.multFormula) {
    const dotMultRes = evaluateFormula(periodicDot.multFormula, {
      ...exprEnv,
      ...(periodicDot.multFormula.includes('team') ? { team: getBaseTeamMembers() } : {}),
      base_mult: rawBaseMultiplier,
      stacks: Math.max(1, periodicDot.stacksAtTick),
    });
    if (dotMultRes.ok && Number.isFinite(dotMultRes.value)) {
      baseMultiplier = Math.max(0, dotMultRes.value);
    }
  }

  // 全候補モディファイアを評価し、バケットごとに振り分ける（空バケット配列は遅延確保して高速経路を保全）
  const rulesBucketIds = getRulesBucketIdSet(rules);
  const evaluatedByBucket = new Map<string, EvaluatedCandidate[]>();
  const hasCritRateBucketRule = rulesBucketIds.has('crit_rate');
  const hasCritDmgBucketRule = rulesBucketIds.has('crit_dmg');
  const hasBucket = (bucketId: string): boolean =>
    rulesBucketIds.has(bucketId) || bucketId === 'crit_rate' || bucketId === 'crit_dmg';
  const getOrCreateBucketList = (bucketId: string): EvaluatedCandidate[] | undefined => {
    if (!hasBucket(bucketId)) return undefined;
    let list = evaluatedByBucket.get(bucketId);
    if (!list) {
      list = [];
      evaluatedByBucket.set(bucketId, list);
    }
    return list;
  };

  // 単体対象ボーナス（定義されている場合のみ skill_scale 乗区へ記録。撃破退場済みの敵は場数から除外する）
  if (dmgEffect?.single_target_bonus !== undefined && rulesBucketIds.has('skill_scale')) {
    const appearedCount = Object.values(state.enemies).filter(
      (e) => e.appeared && !e.defeated
    ).length;
    const isSingle = options.isSingleTarget ?? appearedCount <= 1;
    const resolvedActionName = resolveLocalizedText(action?.name, locale, undefined, actionId);
    const singleLabel = translate(locale, 'engine.bd.singleTargetLabel', {
      action: resolvedActionName,
    });
    getOrCreateBucketList('skill_scale')?.push({
      bucketId: 'skill_scale',
      trace: {
        sourceUnitId: casterId,
        sourceType: 'convict',
        label: singleLabel,
        rawValue: dmgEffect.single_target_bonus,
        status: isSingle ? 'active' : 'inactive_condition',
        reason: isSingle
          ? translate(locale, 'engine.bd.singleTargetActive')
          : translate(locale, 'engine.bd.singleTargetInactive', { count: appearedCount }),
        modifierId: '__single_target_bonus__',
        dependencies: isSingle
          ? [
              {
                kind: 'passive_always',
                label: singleLabel,
                sourceUnitId: casterId,
                stateKey: `passive:${casterId}:__single_target_bonus__`,
                detail: translate(locale, 'engine.bd.singleTargetDetail'),
              },
            ]
          : undefined,
      },
    });
  }

  // コアブレイク補正の組み込み枠（ブレイク時は ×1.5 相当を active、未ブレイク時は残コア数等の理由付きで inactive_condition）
  if (rulesBucketIds.has('core_break_mul')) {
    const isBroken = enemySnap?.coreState === 'broken';
    const breakProv = enemySnap?.coreBreakProvenance ?? null;
    let breakReason: string;
    if (!enemySnap) {
      breakReason = translate(locale, 'engine.bd.coreBreakNoEnemy');
    } else if (isBroken) {
      breakReason = translate(locale, 'engine.bd.coreBreakActive', {
        frames: enemySnap.breakRemainingF,
      });
    } else if (!enemySnap.hasCore) {
      breakReason = translate(locale, 'engine.bd.coreBreakNoCore');
    } else if (enemySnap.coreState === 'exposed') {
      breakReason = translate(locale, 'engine.bd.coreBreakExposed', {
        cores: enemySnap.currentCores,
      });
    } else {
      breakReason = translate(locale, 'engine.bd.coreBreakHidden', {
        cores: enemySnap.currentCores,
      });
    }

    getOrCreateBucketList('core_break_mul')?.push({
      bucketId: 'core_break_mul',
      trace: {
        sourceUnitId: targetEnemyId,
        sourceType: 'stage',
        label: translate(locale, 'engine.bd.coreBreakLabel'),
        rawValue: 0.5,
        status: isBroken ? 'active' : 'inactive_condition',
        reason: breakReason,
        modifierId: '__core_break__',
        dependencies: isBroken
          ? [
              {
                kind: 'core_break',
                label: translate(locale, 'engine.bd.coreBreakTriggered'),
                sourceUnitId: breakProv?.sourceUnitId ?? targetEnemyId,
                commandId: breakProv?.commandId,
                actionId: breakProv?.actionId,
                castAbsF: breakProv?.castAbsF,
                castSubF: breakProv?.castSubF,
                effectAbsF: breakProv?.effectAbsF,
                effectSubF: breakProv?.effectSubF,
                effectPriority: breakProv?.effectPriority ?? 30,
                seq: breakProv?.seq,
                stateKey: `core_break:${targetEnemyId}`,
                detail: breakReason,
              },
            ]
          : undefined,
      },
    });
  }

  const candidates = collectCandidateModifiers(state, dataset, casterId, targetEnemyId, options);

  // snapshot_on_apply モードの周期 DoT では、攻撃者 ATK 系バフ（atk_pct / atk_flat / atk_down_pct）と
  // 白値入替（swap_white_stats）をマーク付与時点の applySnapshot から取得する（敵側デバフ・コアブレイクは動的評価）
  const useSnapshotCasterStats =
    periodicDot?.evaluationMode === 'snapshot_on_apply' && periodicDot.applySnapshot !== undefined;
  const casterStatSnap = useSnapshotCasterStats
    ? periodicDot.applySnapshot?.allies[casterId] ?? casterSnap
    : casterSnap;
  if (useSnapshotCasterStats && periodicDot.applySnapshot) {
    const SNAPSHOT_ATK_BUCKETS = new Set(['atk_pct', 'atk_flat', 'atk_down_pct']);
    for (let i = candidates.length - 1; i >= 0; i -= 1) {
      const c = candidates[i]!;
      if (c.originKind === 'buff' && SNAPSHOT_ATK_BUCKETS.has(c.modifier.bucket)) {
        candidates.splice(i, 1);
      }
    }
    for (const buff of casterStatSnap?.activeBuffs ?? []) {
      if (!SNAPSHOT_ATK_BUCKETS.has(buff.modifier.bucket)) continue;
      candidates.push({
        sourceUnitId: buff.sourceUnitId,
        sourceType: buff.sourceType,
        modifier: buff.modifier,
        stacks: buff.stacks,
        originKind: 'buff',
        provenance: buff.latestProvenance ?? buff.firstProvenance,
        crimebrandId: buff.crimebrandId,
        transferTargetUnitId: buff.transferTargetUnitId,
        snapshotWhiteStatSwapped: buff.snapshotWhiteStatSwapped,
      });
    }
  }

  // 基礎ステータス（白値・【破禁】等の白値入替含む）および眼目の鍵・充溢（緑値）を解決する
  const casterSwapKind = detectUnitWhiteStatSwap(casterStatSnap);
  const resolvedStats = resolveConvictEffectiveBaseStats(caster, rosterEntry, {
    swapWhiteStats: casterSwapKind,
  });

  // 再構築（通常アンカー＋EX）action_patches の dmg_bonus（および任意の enable_target_mark_filter）を dmg_up バケットへ反映
  if (caster?.reforge && rosterEntry?.reforge && rosterEntry.reforge.stage > 0 && rulesBucketIds.has('dmg_up')) {
    const casterReforge = resolveUnitReforge(caster, rosterEntry, dataset.reforgeExAnchors);
    const reforgeActionDmgBonus = getReforgeActionDmgBonus(actionId, casterReforge);
    if (reforgeActionDmgBonus !== 0) {
      const reqMark = getReforgeActionTargetMarkFilter(actionId, casterReforge);
      const markSatisfied = !reqMark || currentMarks.includes(reqMark);
      const patchLabel = translate(locale, 'engine.bd.reforgeActionPatchLabel', {
        action: resolveLocalizedText(action?.name, locale, undefined, actionId),
      });
      getOrCreateBucketList('dmg_up')?.push({
        bucketId: 'dmg_up',
        trace: {
          sourceUnitId: casterId,
          sourceType: 'convict',
          label: patchLabel,
          rawValue: reforgeActionDmgBonus,
          status: markSatisfied ? 'active' : 'inactive_condition',
          reason: markSatisfied
            ? undefined
            : translate(locale, 'engine.bd.condMissingMarks', { marks: `'${reqMark}'` }),
          modifierId: `__reforge_action_patch__:${actionId}`,
        },
      });
    }
  }
  if (resolvedStats && resolvedStats.overflowBonusPct > 0 && rulesBucketIds.has('atk_pct')) {
    // 重要仕様：コンビクト充溢（眼目の鍵）は白値ではなく緑値（atk_pct 乗区）へ加算・希釈する
    const overflowLabel = translate(locale, 'engine.bd.overflowAtkLabel', {
      level: resolvedStats.overflowLevel,
    });
    getOrCreateBucketList('atk_pct')?.push({
      bucketId: 'atk_pct',
      trace: {
        sourceUnitId: casterId,
        sourceType: 'convict',
        label: overflowLabel,
        rawValue: resolvedStats.overflowBonusPct,
        status: 'active',
        modifierId: '__convict_overflow_atk__',
        dependencies: [
          {
            kind: 'passive_always',
            label: overflowLabel,
            sourceUnitId: casterId,
            stateKey: `passive:${casterId}:__convict_overflow_atk__`,
            detail: translate(locale, 'engine.bd.overflowAtkDetail'),
          },
        ],
      },
    });
  }

  // 刻印部位ステータス（slot_stats）の合算（includeCrimebrandSlotStats === true 時のみ適用）
  const slotStatsBreakdown: AppliedSlotStatEntry[] = [];
  if (slotStatsApplied && rosterEntry) {
    const equippedSlotStats = collectEquippedCrimebrandSlotStats(rosterEntry, dataset.crimebrands);
    for (const item of equippedSlotStats.entries) {
      const targetBucket = resolveSlotStatTargetBucket(
        item.stat,
        expandedTags,
        defenseKind,
        action?.category
      );
      const canApply = Boolean(targetBucket && hasBucket(targetBucket));
      slotStatsBreakdown.push({
        crimebrandId: item.crimebrandId,
        slot: item.slot,
        stat: item.stat,
        value: item.value,
        unit: item.unit,
        bucketId: canApply ? targetBucket : null,
        applied: canApply,
      });
      if (canApply && targetBucket) {
        const cb = dataset.crimebrands[item.crimebrandId];
        const cbName = resolveLocalizedText(cb?.name, locale, undefined, item.crimebrandId);
        const romanSlot = item.slot === '1' ? 'I' : item.slot === '2' ? 'II' : 'III';
        const slotLabel = translate(locale, 'engine.bd.slotStatLabel', {
          cb: cbName,
          slot: romanSlot,
          stat: item.stat,
        });
        getOrCreateBucketList(targetBucket)?.push({
          bucketId: targetBucket,
          trace: {
            sourceUnitId: casterId,
            sourceType: 'crimebrand',
            label: slotLabel,
            rawValue: item.value,
            status: 'active',
            modifierId: `__slot_stat__:${item.crimebrandId}:${item.slot}`,
            dependencies: [
              {
                kind: 'passive_always',
                label: slotLabel,
                sourceUnitId: casterId,
                stateKey: `passive:${casterId}:__slot_stat__:${item.crimebrandId}:${item.slot}`,
                detail: translate(locale, 'engine.bd.slotStatDepDetail'),
              },
            ],
          },
        });
      }
    }
  }

  const rosterById = new Map<string, RosterEntry>();
  for (const rEntry of roster?.entries ?? []) {
    rosterById.set(rEntry.convict_id, rEntry);
  }
  const bearerBaseCtxCache = new Map<string, Record<string, unknown> | null>();
  const bearerRichCtxCache = new Map<string, Record<string, unknown> | null>();
  const enemyInBearer3x3Cache = new Map<string, boolean>();
  const enemyInBearerDiamondCache = new Map<string, boolean>();
  const stageBoard = dataset.stages[state.stageId]?.grid;
  const stageWidth = stageBoard?.cols ?? DEFAULT_BOARD_WIDTH;
  const stageHeight = stageBoard?.rows ?? DEFAULT_BOARD_HEIGHT;
  let unitReforgeCache: Map<string, ResolvedUnitReforge> | null = null;
  const getSourceUnitReforge = (uid: string): ResolvedUnitReforge | undefined => {
    const conv = dataset.convicts[uid];
    const rEntry = rosterById.get(uid);
    if (!conv?.reforge || !rEntry?.reforge || rEntry.reforge.stage === 0) {
      return undefined;
    }
    if (unitReforgeCache) {
      const cached = unitReforgeCache.get(uid);
      if (cached) return cached;
    } else {
      unitReforgeCache = new Map<string, ResolvedUnitReforge>();
    }
    const resolved = resolveUnitReforge(conv, rEntry, dataset.reforgeExAnchors);
    unitReforgeCache.set(uid, resolved);
    return resolved;
  };

  let unitAttackRangeCache: Map<string, ResolvedUnitAttackRange> | null = null;
  const getUnitAttackRange = (uid: string): ResolvedUnitAttackRange => {
    if (unitAttackRangeCache) {
      const cached = unitAttackRangeCache.get(uid);
      if (cached) return cached;
    } else {
      unitAttackRangeCache = new Map<string, ResolvedUnitAttackRange>();
    }
    const conv = dataset.convicts[uid];
    const rEntry = rosterById.get(uid);
    const uSnap = state.allies[uid];
    const resolved = resolveUnitEffectiveAttackRange({
      convict: conv,
      resolvedReforge: resolveUnitReforge(conv, rEntry, dataset.reforgeExAnchors),
      activePassiveModifiers: uSnap?.activePassives,
      activeBuffs: uSnap?.activeBuffs,
    });
    unitAttackRangeCache.set(uid, resolved);
    return resolved;
  };

  const getBearerExprCtx = (uid: string, rich: boolean): Record<string, unknown> | null => {
    if (uid === casterId) {
      return rich ? getCasterRichExprCtx() : casterExprCtx;
    }
    const cache = rich ? bearerRichCtxCache : bearerBaseCtxCache;
    if (cache.has(uid)) {
      return cache.get(uid) ?? null;
    }
    const rEntry = rosterById.get(uid);
    if (!rEntry) {
      cache.set(uid, null);
      return null;
    }
    const bSnap = state.allies[uid];
    const ctx = buildUnitExprContext(rEntry, dataset.convicts[uid], {
      idOverride: uid,
      lastUltId: bSnap?.lastUltId ?? null,
      pos: bSnap?.pos ?? null,
      ultCastCount: state.ultCastCountByUnit[uid] ?? 0,
      combatStats: rich ? getUnitCombatStats(uid) : null,
      buffStacks: buildBuffStacksMap(bSnap),
    });
    cache.set(uid, ctx);
    return ctx;
  };

  for (const cand of candidates) {
    if (cand.modifier.is_state_flag_only) {
      continue;
    }
    const bucketList = getOrCreateBucketList(cand.modifier.bucket);
    if (!bucketList) {
      continue;
    }

    // 局長権能の非ダメージ補助効果（回復・リンク等の 0 値タイムライン追跡用バフ）は乗区根拠ツリーへ混ぜない
    // ただしスキルクリ解放・確定クリ・超過クリ率変換フラグを持つモディファイアは 0 値でも保持する
    if (
      cand.sourceType === 'chief' &&
      cand.modifier.formula === undefined &&
      cand.modifier.values_by_level === undefined &&
      cand.modifier.values_by_ecb_level === undefined &&
      cand.modifier.ecb_effect_key === undefined &&
      cand.modifier.enable_skill_crit !== true &&
      cand.modifier.crit_enabled_categories === undefined &&
      cand.modifier.enable_crit_filter === undefined &&
      cand.modifier.guaranteed_crit !== true &&
      cand.modifier.overflow_crit_rate_to_crit_dmg_ratio === undefined &&
      (cand.modifier.value ?? 0) === 0
    ) {
      continue;
    }

    const resolvedModLabel = resolveLocalizedText(
      cand.modifier.label,
      locale,
      undefined,
      cand.modifier.id
    );

    const sourceRosterEntry = rosterById.get(cand.sourceUnitId);
    const sourceConvict = dataset.convicts[cand.sourceUnitId];
    const bearerSnap = state.allies[cand.sourceUnitId];

    let cachedCasterInBearer3x3: boolean | undefined;
    const getCasterInBearer3x3 = (): boolean => {
      if (cachedCasterInBearer3x3 === undefined) {
        cachedCasterInBearer3x3 = Boolean(
          bearerSnap &&
            casterSnap &&
            isPosInPresetArea(casterSnap.pos, 'grid_3x3', bearerSnap.pos, stageWidth, stageHeight)
        );
      }
      return cachedCasterInBearer3x3;
    };

    let cachedCandExprEnv: Record<string, unknown> | null = null;
    const getCandExprEnv = (): Record<string, unknown> => {
      if (cachedCandExprEnv) return cachedCandExprEnv;
      const exprText = `${cand.modifier.formula ?? ''} ${cand.modifier.condition ?? ''}`;
      const needsUnitStats =
        exprText.includes('effective_') ||
        exprText.includes('base_') ||
        exprText.includes('white_stat_swapped');
      const resolvedCasterExprCtx = needsUnitStats ? getCasterRichExprCtx() : casterExprCtx;
      const bearerExprCtx = getBearerExprCtx(cand.sourceUnitId, needsUnitStats);
      const isInFrontOfBearer = Boolean(
        bearerSnap &&
          casterSnap &&
          casterSnap.pos.x === bearerSnap.pos.x + 1 &&
          casterSnap.pos.y === bearerSnap.pos.y
      );
      const casterInBearer3x3 = exprText.includes('caster_in_bearer_3x3')
        ? getCasterInBearer3x3()
        : false;
      let enemyInBearer3x3 = false;
      if (exprText.includes('enemy_in_bearer_3x3')) {
        const cached3x3 = enemyInBearer3x3Cache.get(cand.sourceUnitId);
        if (cached3x3 !== undefined) {
          enemyInBearer3x3 = cached3x3;
        } else {
          enemyInBearer3x3 = Boolean(
            bearerSnap &&
              enemySnap &&
              isFootprintInPresetArea(
                enemySnap.footprint,
                'grid_3x3',
                bearerSnap.pos,
                stageWidth,
                stageHeight
              )
          );
          enemyInBearer3x3Cache.set(cand.sourceUnitId, enemyInBearer3x3);
        }
      }
      // 周囲菱形13マス（マンハッタン距離 <= 2：オアシス等の菱形範囲判定用）
      let enemyInBearerDiamond = false;
      if (exprText.includes('enemy_in_bearer_diamond')) {
        const cachedDia = enemyInBearerDiamondCache.get(cand.sourceUnitId);
        if (cachedDia !== undefined) {
          enemyInBearerDiamond = cachedDia;
        } else {
          enemyInBearerDiamond = Boolean(
            bearerSnap &&
              enemySnap &&
              isFootprintInPresetArea(
                enemySnap.footprint,
                'diamond',
                bearerSnap.pos,
                stageWidth,
                stageHeight
              )
          );
          enemyInBearerDiamondCache.set(cand.sourceUnitId, enemyInBearerDiamond);
        }
      }
      const hasAttackRangeExpr = exprText.includes('_attack_range');
      const enemyInSelfAttackRange =
        hasAttackRangeExpr && exprText.includes('enemy_in_self_attack_range')
          ? Boolean(
              casterSnap &&
                enemySnap &&
                isFootprintInArea(enemySnap.footprint, 'self_attack_range', {
                  anchor: casterSnap.pos,
                  board: stageBoard,
                  selfAttackRange: getUnitAttackRange(casterId),
                })
            )
          : false;
      const enemyInBearerAttackRange =
        hasAttackRangeExpr && exprText.includes('enemy_in_bearer_attack_range')
          ? Boolean(
              bearerSnap &&
                enemySnap &&
                isFootprintInArea(enemySnap.footprint, 'self_attack_range', {
                  anchor: bearerSnap.pos,
                  board: stageBoard,
                  selfAttackRange: getUnitAttackRange(cand.sourceUnitId),
                })
            )
          : false;
      const bearerUniqueProfession = Boolean(
        sourceConvict?.tendency && (professionCounts.get(sourceConvict.tendency) ?? 0) === 1
      );
      cachedCandExprEnv = {
        ...exprEnv,
        ...(exprText.includes('team') ? { team: getBaseTeamMembers() } : {}),
        caster: resolvedCasterExprCtx,
        unit: bearerExprCtx ?? resolvedCasterExprCtx,
        bearer: bearerExprCtx,
        is_in_front_of_bearer: isInFrontOfBearer,
        caster_in_bearer_3x3: casterInBearer3x3,
        enemy_in_bearer_3x3: enemyInBearer3x3,
        enemy_in_bearer_diamond: enemyInBearerDiamond,
        enemy_in_self_attack_range: enemyInSelfAttackRange,
        enemy_in_bearer_attack_range: enemyInBearerAttackRange,
        bearer_unique_profession: bearerUniqueProfession,
      };
      return cachedCandExprEnv;
    };

    // 数値解決（溢れ回復変換 / stat_transfer 優先 → formula → Lv 別スケール／既存 value * stacks、さらに増幅＆上限キャップ適用）
    let rawValue = 0;
    let formulaError: string | undefined;
    let statTransferMissingReason: string | undefined;
    const isOverflowHealMod =
      cand.modifier.overflow_heal_to_atk_ratio !== undefined ||
      (cand.modifier.overflow_heal_to_atk_ratios_by_level !== undefined &&
        cand.modifier.overflow_heal_to_atk_ratios_by_level.length > 0);
    if (isOverflowHealMod) {
      const val =
        options.overflowHealAtkOverrides !== undefined
          ? (options.overflowHealAtkOverrides[cand.modifier.id] ?? 0)
          : (casterSnap?.hpState?.overflowHealAtkByModifierId?.[cand.modifier.id] ?? 0);
      rawValue = roundTo(Math.max(0, val), 4);
    } else if (cand.modifier.stat_transfer !== undefined) {
      const st = cand.modifier.stat_transfer;
      const targetUid =
        cand.transferTargetUnitId ?? (st.source === 'caster' ? cand.sourceUnitId : undefined);
      const targetConvict = targetUid ? dataset.convicts[targetUid] : undefined;
      const targetRoster = targetUid ? rosterById.get(targetUid) : undefined;
      const targetSwap =
        st.eval_mode === 'snapshot_on_cast'
          ? (cand.snapshotWhiteStatSwapped ?? null)
          : targetUid
            ? detectUnitWhiteStatSwap(state.allies[targetUid])
            : null;
      const targetBaseStats = targetConvict
        ? resolveConvictEffectiveBaseStats(targetConvict, targetRoster, {
            swapWhiteStats: targetSwap,
          })
        : null;
      if (!targetUid || (st.stat_basis !== 'crit_dmg_total' && !targetBaseStats)) {
        statTransferMissingReason = translate(locale, 'engine.bd.statTransferNoTarget');
      } else {
        const ratio =
          st.ratio_by_level && st.ratio_by_level.length > 0
            ? resolveArrayBySkillLevel(
                st.ratio_by_level,
                sourceRosterEntry,
                cand.modifier.skill_slot ?? 'ult'
              )
            : cand.modifier.value !== undefined ||
                cand.modifier.values_by_level !== undefined ||
                cand.modifier.values_by_ecb_level !== undefined ||
                cand.modifier.ecb_effect_key !== undefined
              ? resolveModifierValue(cand.modifier, sourceRosterEntry, sourceConvict)
              : st.ratio;
        const flatBonus =
          st.flat_bonus_by_level && st.flat_bonus_by_level.length > 0
            ? resolveArrayBySkillLevel(
                st.flat_bonus_by_level,
                sourceRosterEntry,
                cand.modifier.skill_slot ?? 'ult'
              )
            : (st.flat_bonus ?? 0);
        let basisVal = targetBaseStats?.base.atk ?? 0;
        if (st.stat_basis === 'crit_dmg_total') {
          basisVal = getUnitCombatStats(targetUid)?.critDmgTotal ?? BASE_CRIT_DMG_MULT;
        } else if (st.stat_basis === 'base_hp') {
          basisVal = targetBaseStats?.base.hp ?? 0;
        } else if (st.stat_basis === 'current_atk') {
          basisVal = getUnitCombatStats(targetUid)?.effectiveAtk ?? targetBaseStats?.base.atk ?? 0;
        } else if (st.stat_basis === 'current_hp') {
          basisVal =
            state.allies[targetUid]?.hpState?.currentHp ??
            getUnitCombatStats(targetUid)?.effectiveHp ??
            targetBaseStats?.base.hp ??
            0;
        }
        let transferred = (flatBonus + basisVal * ratio) * cand.stacks;
        if (cand.modifier.amplifiers && cand.modifier.amplifiers.length > 0) {
          transferred *= resolveModifierAmplifierMultiplier(
            cand.modifier,
            state.allies[cand.sourceUnitId],
            casterSnap,
            sourceRosterEntry
          );
        }
        if (sourceConvict?.reforge) {
          const stReforge = getSourceUnitReforge(cand.sourceUnitId);
          if (stReforge && (stReforge.buffMultipliers?.length ?? 0) > 0) {
            transferred *= resolveReforgeBuffMultiplier(
              stReforge,
              cand.modifier,
              cand.sourceType,
              casterSnap?.activeBuffs,
              cand.provenance?.actionId
            );
          }
        }
        if (st.cap_ratio !== undefined && resolvedStats) {
          const capVal = resolvedStats.base.atk * st.cap_ratio;
          transferred = Math.min(transferred, capVal);
        }
        if (cand.modifier.value_cap !== undefined) {
          transferred = Math.min(transferred, cand.modifier.value_cap);
        }
        rawValue = roundTo(transferred, 6);
      }
    } else if (cand.modifier.formula !== undefined) {
      const fRes = evaluateFormula(cand.modifier.formula, getCandExprEnv());
      if (!fRes.ok) {
        formulaError = fRes.error;
        // 条件未達により target.mark_stacks.<tag> 等が未付与(null)の状態で式が失敗するケースに備え、
        // 非アクティブ表示用の参考値として静的な value があればフォールバック保持する
        rawValue = roundTo((cand.modifier.value ?? 0) * cand.stacks, 6);
      } else {
        let v = fRes.value * cand.stacks;
        if (cand.modifier.amplifiers && cand.modifier.amplifiers.length > 0) {
          v *= resolveModifierAmplifierMultiplier(
            cand.modifier,
            state.allies[cand.sourceUnitId],
            casterSnap,
            sourceRosterEntry
          );
        }
        if (sourceConvict?.reforge) {
          const fReforge = getSourceUnitReforge(cand.sourceUnitId);
          if (fReforge && (fReforge.buffMultipliers?.length ?? 0) > 0) {
            v *= resolveReforgeBuffMultiplier(
              fReforge,
              cand.modifier,
              cand.sourceType,
              casterSnap?.activeBuffs,
              cand.provenance?.actionId
            );
          }
        }
        if (cand.modifier.value_cap !== undefined) {
          v = Math.min(v, cand.modifier.value_cap);
        }
        rawValue = roundTo(v, 6);
      }
    } else {
      const resolvedVal = resolveModifierValue(cand.modifier, sourceRosterEntry, sourceConvict);
      let v = resolvedVal * cand.stacks;
      if (cand.modifier.scale_by_target_debuff_stacks !== undefined) {
        const stacksOnTarget = targetDebuffStacks[cand.modifier.scale_by_target_debuff_stacks] ?? 0;
        v *= stacksOnTarget;
      }
      if (cand.modifier.scale_by_target_mark_stacks !== undefined) {
        const stacksOnTarget = targetMarkStacks[cand.modifier.scale_by_target_mark_stacks] ?? 0;
        v *= stacksOnTarget;
      }
      if (cand.modifier.scale_by_marked_enemy_count !== undefined) {
        const spec = cand.modifier.scale_by_marked_enemy_count;
        let matchedCount = 0;
        for (const eSnap of Object.values(state.enemies)) {
          if (!eSnap.appeared || eSnap.defeated) continue;
          const hasIt =
            spec.kind === 'mark'
              ? Boolean(eSnap.marks[spec.id])
              : eSnap.debuffs.some((d) => d.modifier.id === spec.id && d.stacks > 0);
          if (hasIt) {
            matchedCount += 1;
          }
        }
        if (spec.max_count !== undefined) {
          matchedCount = Math.min(matchedCount, spec.max_count);
        }
        v *= matchedCount;
      }
      if (cand.modifier.decay_per_unit_kill !== undefined) {
        const decay = cand.modifier.decay_per_unit_kill;
        const kills =
          decay.scope === 'team_kills'
            ? state.defeatedEnemyCount
            : (state.defeatedCountByUnit?.[cand.sourceUnitId] ?? 0);
        v = Math.max(decay.min_value ?? 0, v - kills * decay.step);
      }
      if (cand.modifier.amplifiers && cand.modifier.amplifiers.length > 0) {
        v *= resolveModifierAmplifierMultiplier(
          cand.modifier,
          state.allies[cand.sourceUnitId],
          casterSnap,
          sourceRosterEntry
        );
      }
      if (sourceConvict?.reforge) {
        const modReforge = getSourceUnitReforge(cand.sourceUnitId);
        if (modReforge && (modReforge.buffMultipliers?.length ?? 0) > 0) {
          v *= resolveReforgeBuffMultiplier(
            modReforge,
            cand.modifier,
            cand.sourceType,
            casterSnap?.activeBuffs,
            cand.provenance?.actionId
          );
        }
      }
      if (cand.modifier.value_cap !== undefined) {
        v = Math.min(v, cand.modifier.value_cap);
      }
      rawValue = roundTo(v, 6);
    }

    // 0 コア速攻モード（ignoreCoreBreakEffects）：刻印のコアブレイク依存効果のみ無効化し、複合刻印の非ブレイク効果は正当評価する
    const coreBreakExcludedReason =
      coreBreakTriggerModIds &&
      cand.sourceType === 'crimebrand' &&
      (isCoreBreakCondition(cand.modifier.condition) ||
        coreBreakTriggerModIds.has(cand.modifier.id))
        ? translate(locale, 'engine.bd.coreBreakExcluded')
        : undefined;

    // 物理／魔法専用の減防・貫通バケットは対応する defenseKind 以外へ誤適用しない（防御無視は双方非適用）
    const defKindMismatchReason =
      (PHYSICAL_ONLY_STAT_BUCKETS.has(cand.modifier.bucket) && defenseKind !== 'physical') ||
      (MAGIC_ONLY_STAT_BUCKETS.has(cand.modifier.bucket) && defenseKind !== 'magic')
        ? translate(locale, 'engine.bd.defKindMismatch', { kind: defenseKind })
        : undefined;

    // 枷数・専属未開放等の前提未達パッシブ、または ecb_level === 0 時の専属由来バフは
    // conditionExpr を付与せず inactive_condition として記録（因果ミニ図の誤ニアミス検出を防止）
    const ecbLockedReason =
      cand.sourceType === 'ecb' && sourceRosterEntry !== undefined && sourceRosterEntry.ecb_level <= 0
        ? translate(locale, 'engine.req.ecbLocked')
        : undefined;
    const preInactiveReason =
      cand.inactiveReason ??
      coreBreakExcludedReason ??
      ecbLockedReason ??
      statTransferMissingReason ??
      defKindMismatchReason;
    if (preInactiveReason !== undefined) {
      bucketList.push({
        bucketId: cand.modifier.bucket,
        maxGroup: cand.modifier.max_group,
        combineOverride: cand.modifier.combine_override,
        candidate: cand,
        trace: {
          sourceUnitId: cand.sourceUnitId,
          sourceType: cand.sourceType,
          label: resolvedModLabel,
          rawValue,
          status: 'inactive_condition',
          reason: preInactiveReason,
          modifierId: cand.modifier.id,
        },
      });
      continue;
    }

    // 仮定評価の要アクション追跡（実発火している刻印には一切付与しない）
    const usedAssumedReqs: AssumedActionRequirement[] = cand.assumedRequirements
      ? [...cand.assumedRequirements]
      : [];

    // other_allies_3x3 等の近接範囲要件チェック（実座標で範囲外なら reposition 仮定で救済）
    if (cand.requiresBearer3x3 && !getCasterInBearer3x3()) {
      if (
        options.assumedConditions?.reposition &&
        cand.sourceUnitId === options.assumedConditions.targetUnitId
      ) {
        if (!usedAssumedReqs.includes('reposition')) {
          usedAssumedReqs.push('reposition');
        }
      } else {
        bucketList.push({
          bucketId: cand.modifier.bucket,
          maxGroup: cand.modifier.max_group,
          combineOverride: cand.modifier.combine_override,
          candidate: cand,
          trace: {
            sourceUnitId: cand.sourceUnitId,
            sourceType: cand.sourceType,
            label: resolvedModLabel,
            rawValue,
            status: 'inactive_condition',
            reason: translate(locale, 'engine.bd.condFailed', { cond: 'caster_in_bearer_3x3' }),
            conditionExpr: 'caster_in_bearer_3x3',
            modifierId: cand.modifier.id,
          },
        });
        continue;
      }
    }

    // 宣言的アクション ID フィルタ（例: 【フォーカス】限定バフ・独立乗算・特殊【フォーカス】限定バフ）
    if (
      cand.modifier.action_ids !== undefined &&
      cand.modifier.action_ids.length > 0 &&
      !cand.modifier.action_ids.includes(actionId)
    ) {
      bucketList.push({
        bucketId: cand.modifier.bucket,
        maxGroup: cand.modifier.max_group,
        combineOverride: cand.modifier.combine_override,
        candidate: cand,
        trace: {
          sourceUnitId: cand.sourceUnitId,
          sourceType: cand.sourceType,
          label: resolvedModLabel,
          rawValue,
          status: 'inactive_condition',
          reason:
            options.skipDependencies && cand.sourceType !== 'crimebrand'
              ? undefined
              : translate(locale, 'engine.bd.condFailed', {
                  cond: `action.id in [${cand.modifier.action_ids.join(', ')}]`,
                }),
          modifierId: cand.modifier.id,
        },
      });
      continue;
    }

    // 宣言的ターゲットマーク保持条件（例: 3 枷『諫言』target_has_mark: 'weakspot'）
    if (cand.modifier.target_has_mark !== undefined) {
      const reqTag = cand.modifier.target_has_mark;
      if (!currentMarks.includes(reqTag)) {
        bucketList.push({
          bucketId: cand.modifier.bucket,
          maxGroup: cand.modifier.max_group,
          combineOverride: cand.modifier.combine_override,
          candidate: cand,
          trace: {
            sourceUnitId: cand.sourceUnitId,
            sourceType: cand.sourceType,
            label: resolvedModLabel,
            rawValue,
            status: 'inactive_condition',
            reason:
              options.skipDependencies && cand.sourceType !== 'crimebrand'
                ? undefined
                : translate(locale, 'engine.bd.condMissingMarks', {
                    marks: `'${reqTag}'`,
                  }),
            conditionExpr: `'${reqTag}' in target.marks`,
            modifierId: cand.modifier.id,
          },
        });
        continue;
      }
    }

    // 宣言的ターゲットデバフ保持／層数しきい値／敵属性／所持敵数スケーリング条件
    let declarativeFailReason: string | undefined;
    let declarativeCondExpr: string | undefined;
    if (
      cand.modifier.target_has_debuff !== undefined &&
      !targetDebuffIds.includes(cand.modifier.target_has_debuff)
    ) {
      declarativeCondExpr = `'${cand.modifier.target_has_debuff}' in target.debuffs`;
      declarativeFailReason = translate(locale, 'engine.bd.condFailed', {
        cond: declarativeCondExpr,
      });
    } else if (cand.modifier.target_debuff_min_stacks !== undefined) {
      const req = cand.modifier.target_debuff_min_stacks;
      const curStacks = targetDebuffStacks[req.id] ?? 0;
      if (curStacks < req.min_stacks) {
        declarativeCondExpr = `target.debuff_stacks.${req.id} >= ${req.min_stacks}`;
        declarativeFailReason = translate(locale, 'engine.bd.condFailed', {
          cond: `${req.id} (${curStacks}/${req.min_stacks})`,
        });
      }
    } else if (cand.modifier.target_mark_min_stacks !== undefined) {
      const req = cand.modifier.target_mark_min_stacks;
      const curStacks = targetMarkStacks[req.tag] ?? 0;
      if (curStacks < req.min_stacks) {
        declarativeCondExpr = `target.mark_stacks.${req.tag} >= ${req.min_stacks}`;
        declarativeFailReason = translate(locale, 'engine.bd.condFailed', {
          cond: `${req.tag} (${curStacks}/${req.min_stacks})`,
        });
      }
    } else if (
      cand.modifier.scale_by_target_debuff_stacks !== undefined &&
      (targetDebuffStacks[cand.modifier.scale_by_target_debuff_stacks] ?? 0) <= 0
    ) {
      declarativeCondExpr = `target.debuff_stacks.${cand.modifier.scale_by_target_debuff_stacks} > 0`;
      declarativeFailReason = translate(locale, 'engine.bd.condFailed', {
        cond: declarativeCondExpr,
      });
    } else if (
      cand.modifier.scale_by_target_mark_stacks !== undefined &&
      (targetMarkStacks[cand.modifier.scale_by_target_mark_stacks] ?? 0) <= 0
    ) {
      declarativeCondExpr = `target.mark_stacks.${cand.modifier.scale_by_target_mark_stacks} > 0`;
      declarativeFailReason = translate(locale, 'engine.bd.condFailed', {
        cond: declarativeCondExpr,
      });
    } else if (cand.modifier.scale_by_marked_enemy_count !== undefined && rawValue === 0) {
      const spec = cand.modifier.scale_by_marked_enemy_count;
      declarativeCondExpr = `marked_enemies(${spec.id}) > 0`;
      declarativeFailReason = translate(locale, 'engine.bd.condFailed', {
        cond: declarativeCondExpr,
      });
    } else if (cand.modifier.target_require_no_core && (enemySnap?.maxCores ?? 0) !== 0) {
      declarativeCondExpr = 'target.max_cores == 0';
      declarativeFailReason = translate(locale, 'engine.bd.condFailed', {
        cond: declarativeCondExpr,
      });
    } else if (cand.modifier.target_require_elite && !enemySnap?.isElite) {
      declarativeCondExpr = 'target.is_elite == true';
      declarativeFailReason = translate(locale, 'engine.bd.condFailed', {
        cond: declarativeCondExpr,
      });
    } else if (
      cand.modifier.target_classifications !== undefined &&
      cand.modifier.target_classifications.length > 0 &&
      (!enemySnap || !cand.modifier.target_classifications.includes(enemySnap.classification))
    ) {
      declarativeCondExpr = `target.classification in [${cand.modifier.target_classifications.join(', ')}]`;
      declarativeFailReason = translate(locale, 'engine.bd.condFailed', {
        cond: declarativeCondExpr,
      });
    } else if (cand.modifier.target_in_area !== undefined) {
      const areaSpec = cand.modifier.target_in_area;
      const anchorPos = bearerSnap?.pos ?? casterSnap?.pos;
      const inArea = Boolean(
        enemySnap &&
          isFootprintInArea(enemySnap.footprint, areaSpec, {
            anchor: anchorPos,
            board: stageBoard,
            ...(areaSpec === 'self_attack_range'
              ? {
                  selfAttackRange: getUnitAttackRange(
                    bearerSnap ? cand.sourceUnitId : casterId
                  ),
                }
              : {}),
          })
      );
      if (!inArea) {
        declarativeCondExpr = `target_in_area(${formatAreaSpecLabel(areaSpec)})`;
        declarativeFailReason = translate(locale, 'engine.bd.condFailed', {
          cond: declarativeCondExpr,
        });
      }
    } else if (
      cand.modifier.require_active_summon_id !== undefined &&
      !hasActiveSummonInSnapshot(state, cand.sourceUnitId, cand.modifier.require_active_summon_id)
    ) {
      declarativeCondExpr = `summon_active('${cand.modifier.require_active_summon_id}')`;
      declarativeFailReason = translate(locale, 'engine.bd.condFailed', {
        cond: declarativeCondExpr,
      });
    }
    if (declarativeFailReason !== undefined) {
      bucketList.push({
        bucketId: cand.modifier.bucket,
        maxGroup: cand.modifier.max_group,
        combineOverride: cand.modifier.combine_override,
        candidate: cand,
        trace: {
          sourceUnitId: cand.sourceUnitId,
          sourceType: cand.sourceType,
          label: resolvedModLabel,
          rawValue,
          status: 'inactive_condition',
          reason:
            options.skipDependencies && cand.sourceType !== 'crimebrand'
              ? undefined
              : declarativeFailReason,
          conditionExpr: declarativeCondExpr,
          modifierId: cand.modifier.id,
        },
      });
      continue;
    }

    // 条件式評価（まず実チャート状態で評価し、未達かつ発動仮定 ON の対象キャラ刻印のみ許可フラグで再評価）
    if (cand.modifier.condition !== undefined) {
      const condStr = cand.modifier.condition;
      const cRes = evaluateCondition(condStr, getCandExprEnv());
      if (!cRes.ok) {
        bucketList.push({
          bucketId: cand.modifier.bucket,
          maxGroup: cand.modifier.max_group,
          combineOverride: cand.modifier.combine_override,
          candidate: cand,
          trace: {
            sourceUnitId: cand.sourceUnitId,
            sourceType: cand.sourceType,
            label: resolvedModLabel,
            rawValue,
            status: 'inactive_condition',
            reason: translate(locale, 'engine.bd.conditionError', { error: cRes.error }),
            conditionExpr: condStr,
            modifierId: cand.modifier.id,
          },
        });
        continue;
      }
      if (!cRes.value) {
        let satisfiedByAssumption = false;
        const ac = options.assumedConditions;
        if (ac && cand.sourceType === 'crimebrand' && cand.sourceUnitId === ac.targetUnitId) {
          const condRefsMove =
            condStr.includes('caster_is_last_moved') || condStr.includes('last_moved_ally_id');
          const condRefsFront = condStr.includes('is_in_front_of_bearer');
          const condRefsCaster3x3 = condStr.includes('caster_in_bearer_3x3');
          const condRefsEnemy3x3 = condStr.includes('enemy_in_bearer_3x3');
          const condRefsEnemyDiamond = condStr.includes('enemy_in_bearer_diamond');

          const baseCandEnv = getCandExprEnv();
          const tryMove = Boolean(ac.move && condRefsMove && !exprEnv.caster_is_last_moved);
          const tryFront = Boolean(
            ac.frontTile && condRefsFront && !baseCandEnv.is_in_front_of_bearer
          );
          const tryCaster3x3 = Boolean(
            ac.reposition && condRefsCaster3x3 && !getCasterInBearer3x3()
          );
          const tryEnemy3x3 = Boolean(
            ac.reposition && condRefsEnemy3x3 && !baseCandEnv.enemy_in_bearer_3x3
          );
          const tryEnemyDiamond = Boolean(
            ac.reposition && condRefsEnemyDiamond && !baseCandEnv.enemy_in_bearer_diamond
          );
          const tryRepo = tryCaster3x3 || tryEnemy3x3 || tryEnemyDiamond;

          if (tryMove || tryFront || tryRepo) {
            const assumedEnv: Record<string, unknown> = {
              ...baseCandEnv,
              ...(tryMove
                ? {
                    caster_is_last_moved: true,
                    battle: { ...battleExprCtx, last_moved_ally_id: casterId },
                  }
                : {}),
              ...(tryFront ? { is_in_front_of_bearer: true } : {}),
              ...(tryCaster3x3 ? { caster_in_bearer_3x3: true } : {}),
              ...(tryEnemy3x3 ? { enemy_in_bearer_3x3: true } : {}),
              ...(tryEnemyDiamond ? { enemy_in_bearer_diamond: true } : {}),
            };
            const aRes = evaluateCondition(condStr, assumedEnv);
            if (aRes.ok && aRes.value) {
              satisfiedByAssumption = true;
              if (tryMove && !usedAssumedReqs.includes('move')) {
                usedAssumedReqs.push('move');
              }
              if (tryFront && !usedAssumedReqs.includes('front_tile')) {
                usedAssumedReqs.push('front_tile');
              }
              if (tryRepo && !usedAssumedReqs.includes('reposition')) {
                usedAssumedReqs.push('reposition');
              }
            }
          }
        }

        if (!satisfiedByAssumption) {
          bucketList.push({
            bucketId: cand.modifier.bucket,
            maxGroup: cand.modifier.max_group,
            combineOverride: cand.modifier.combine_override,
            candidate: cand,
            trace: {
              sourceUnitId: cand.sourceUnitId,
              sourceType: cand.sourceType,
              label: resolvedModLabel,
              rawValue,
              status: 'inactive_condition',
              reason:
              options.skipDependencies && cand.sourceType !== 'crimebrand'
                ? undefined
                : formatConditionFailureReason(condStr, currentMarks, locale),
              conditionExpr: condStr,
              modifierId: cand.modifier.id,
            },
          });
          continue;
        }
      }
    }

    // 条件成立後にのみ数式エラーを判定する（マーク未付与で condition 未達のモディファイアが
    // target.mark_stacks.<tag> === null を踏んで誤って「数式エラー」扱いになるのを防止）
    if (formulaError !== undefined) {
      bucketList.push({
        bucketId: cand.modifier.bucket,
        maxGroup: cand.modifier.max_group,
        combineOverride: cand.modifier.combine_override,
        candidate: cand,
        trace: {
          sourceUnitId: cand.sourceUnitId,
          sourceType: cand.sourceType,
          label: resolvedModLabel,
          rawValue: 0,
          status: 'inactive_condition',
          reason: translate(locale, 'engine.bd.formulaError', { error: formulaError }),
          conditionExpr: cand.modifier.condition,
          modifierId: cand.modifier.id,
        },
      });
      continue;
    }

    const dependencies = options.skipDependencies
      ? undefined
      : resolveCandidateDependencies(
          cand,
          state,
          casterId,
          casterSnap,
          enemySnap,
          targetEnemyId,
          rules,
          locale
        );

    bucketList.push({
      bucketId: cand.modifier.bucket,
      maxGroup: cand.modifier.max_group,
      combineOverride: cand.modifier.combine_override,
      candidate: cand,
      trace: {
        sourceUnitId: cand.sourceUnitId,
        sourceType: cand.sourceType,
        label: resolvedModLabel,
        rawValue,
        status: 'active',
        dependencies,
        conditionExpr: cand.modifier.condition,
        modifierId: cand.modifier.id,
        ...(usedAssumedReqs.length > 0 ? { assumedRequirements: usedAssumedReqs } : {}),
      },
    });
  }

  // 各乗区の合成則（sum / mul / max / replace）・max_group 破棄・加算希釈伸び率を確定する
  // atk_pct の二重計上を防ぐため、atk_pct を除いた乗区積（totalBucketMultiplierWithoutAtk）も同時に算出する
  // applies_to_multiplier: false の攻防ステータス専用バケットは乗区積へ一切乗算せず statContext のみへ接続する
  const buckets: BucketTrace[] = [];
  let totalBucketMultiplier = 1.0;
  let totalBucketMultiplierWithoutAtk = 1.0;
  let atkPctUpSum = 0;
  let atkPctDownSum = 0;
  let atkFlatSum = 0;
  let extraDefDownPctSum = 0;
  let penetrationPctSum = 0;
  let penetrationFlatSum = 0;
  const statModifiersBreakdown: AppliedStatModifierEntry[] = [];
  let critRateBonusSum = 0;
  let critDmgBonusSum = 0;
  let skillCritEnabledByModifier = false;
  let guaranteedCritByModifier = false;
  const critSources: AppliedCritSourceEntry[] = [];
  const overflowConverters: Array<{
    ratio: number;
    cap?: number;
    sourceUnitId: string;
    sourceType: ModifierSourceType;
    label: string;
    modifierId?: string;
  }> = [];

  const collectCritFlagsFromItem = (item: EvaluatedCandidate): void => {
    const mod = item.candidate?.modifier;
    if (!mod) return;
    if (mod.enable_skill_crit === true) {
      skillCritEnabledByModifier = true;
      critSources.push({
        kind: 'enable_skill_crit',
        sourceUnitId: item.trace.sourceUnitId,
        sourceType: item.trace.sourceType,
        label: item.trace.label,
        value: 1,
        modifierId: item.trace.modifierId,
      });
    } else if (
      mod.crit_enabled_categories &&
      action?.category &&
      mod.crit_enabled_categories.includes(action.category)
    ) {
      skillCritEnabledByModifier = true;
      critSources.push({
        kind: 'enable_skill_crit',
        sourceUnitId: item.trace.sourceUnitId,
        sourceType: item.trace.sourceType,
        label: item.trace.label,
        value: 1,
        modifierId: item.trace.modifierId,
      });
    } else if (mod.enable_crit_filter) {
      const fRes = evaluateCondition(mod.enable_crit_filter, exprEnv);
      if (fRes.ok && fRes.value) {
        skillCritEnabledByModifier = true;
        critSources.push({
          kind: 'enable_skill_crit',
          sourceUnitId: item.trace.sourceUnitId,
          sourceType: item.trace.sourceType,
          label: item.trace.label,
          value: 1,
          modifierId: item.trace.modifierId,
        });
      }
    }
    if (mod.guaranteed_crit === true) {
      guaranteedCritByModifier = true;
      critSources.push({
        kind: 'guaranteed_crit',
        sourceUnitId: item.trace.sourceUnitId,
        sourceType: item.trace.sourceType,
        label: item.trace.label,
        value: 1,
        modifierId: item.trace.modifierId,
      });
    }
    if (
      typeof mod.overflow_crit_rate_to_crit_dmg_ratio === 'number' &&
      Number.isFinite(mod.overflow_crit_rate_to_crit_dmg_ratio) &&
      mod.overflow_crit_rate_to_crit_dmg_ratio > 0
    ) {
      overflowConverters.push({
        ratio: mod.overflow_crit_rate_to_crit_dmg_ratio,
        cap: mod.overflow_crit_rate_to_crit_dmg_cap,
        sourceUnitId: item.trace.sourceUnitId,
        sourceType: item.trace.sourceType,
        label: item.trace.label,
        modifierId: item.trace.modifierId,
      });
    }
  };

  for (const bucketRule of rules.buckets) {
    const items = evaluatedByBucket.get(bucketRule.id);
    const appliesToMultiplier = bucketRule.applies_to_multiplier !== false;
    const valueUnit = bucketRule.value_unit ?? 'pct';

    // 空バケット高速経路：Map / filter 配列アロケーションを完全スキップ（出力は 100% 同一）
    if (!items || items.length === 0) {
      if (appliesToMultiplier) {
        buckets.push({
          bucketId: bucketRule.id,
          label: resolveLocalizedText(bucketRule.label, locale, undefined, bucketRule.id),
          combine: bucketRule.combine,
          effectiveValue: 1.0,
          appliesToMultiplier: true,
          valueUnit,
          entries: [],
        });
      }
      continue;
    }

    // 1. max_group（または combine_override: 'max'）単位での MAX 参照破棄
    let groupMap: Map<string, EvaluatedCandidate[]> | null = null;
    for (const item of items) {
      if (item.trace.status !== 'active') continue;
      const effectiveGroup =
        item.maxGroup ?? (item.combineOverride === 'max' ? '__override_max__' : undefined);
      if (effectiveGroup) {
        if (!groupMap) groupMap = new Map<string, EvaluatedCandidate[]>();
        const list = groupMap.get(effectiveGroup) ?? [];
        list.push(item);
        groupMap.set(effectiveGroup, list);
      }
    }
    if (groupMap) {
      for (const [groupName, groupItems] of groupMap.entries()) {
        if (groupItems.length <= 1) continue;
        let winner = groupItems[0];
        for (const candidate of groupItems) {
          if (winner && candidate.trace.rawValue > winner.trace.rawValue) {
            winner = candidate;
          }
        }
        for (const candidate of groupItems) {
          if (candidate !== winner && winner) {
            candidate.trace.status = 'discarded_by_max';
            candidate.trace.reason = translate(locale, 'engine.bd.maxGroupDiscarded', {
              group: groupName,
              winner: winner.trace.label,
              value: winner.trace.rawValue,
            });
          }
        }
      }
    }

    // 2. バケット単位の合成則適用
    let effectiveValue = appliesToMultiplier ? 1.0 : 0.0;
    let statSumValue = 0;

    if (bucketRule.combine === 'max') {
      const actives = items.filter((it) => it.trace.status === 'active');
      if (actives.length > 0) {
        let winner = actives[0];
        for (const candidate of actives) {
          if (winner && candidate.trace.rawValue > winner.trace.rawValue) {
            winner = candidate;
          }
        }
        for (const candidate of actives) {
          if (candidate !== winner && winner) {
            candidate.trace.status = 'discarded_by_max';
            candidate.trace.reason = translate(locale, 'engine.bd.maxBucketDiscarded', {
              winner: winner.trace.label,
              value: winner.trace.rawValue,
            });
          }
        }
        if (winner) {
          statSumValue = winner.trace.rawValue;
          effectiveValue = appliesToMultiplier
            ? roundTo(1 + winner.trace.rawValue, 6)
            : roundTo(winner.trace.rawValue, 6);
          if (appliesToMultiplier) {
            winner.trace.effectiveGainPct = roundTo(winner.trace.rawValue * 100, 2);
          }
        }
      }
    } else if (bucketRule.combine === 'replace') {
      const actives = items.filter((it) => it.trace.status === 'active');
      if (actives.length > 0) {
        const winner = actives[actives.length - 1];
        for (const candidate of actives) {
          if (candidate !== winner && winner) {
            candidate.trace.status = 'inactive_condition';
            candidate.trace.reason = translate(locale, 'engine.bd.replaceOverwritten', {
              winner: winner.trace.label,
            });
          }
        }
        if (winner) {
          statSumValue = winner.trace.rawValue;
          effectiveValue = appliesToMultiplier
            ? roundTo(1 + winner.trace.rawValue, 6)
            : roundTo(winner.trace.rawValue, 6);
          if (appliesToMultiplier) {
            winner.trace.effectiveGainPct = roundTo(winner.trace.rawValue * 100, 2);
          }
        }
      }
    } else if (bucketRule.combine === 'sum') {
      const actives = items.filter((it) => it.trace.status === 'active');
      const totalSum = actives.reduce((acc, it) => acc + it.trace.rawValue, 0);
      statSumValue = totalSum;
      effectiveValue = appliesToMultiplier ? roundTo(1 + totalSum, 6) : roundTo(totalSum, 6);

      if (appliesToMultiplier) {
        // 加算希釈の実効伸び率: 当該エントリを抜いた乗区合計に対する実質増加率 (%)
        for (const item of actives) {
          const withoutSelf = 1 + (totalSum - item.trace.rawValue);
          if (withoutSelf > 0) {
            item.trace.effectiveGainPct = roundTo((item.trace.rawValue / withoutSelf) * 100, 2);
          } else {
            item.trace.effectiveGainPct = 0;
          }
        }
      }
    } else {
      // combine === 'mul'
      const actives = items.filter((it) => it.trace.status === 'active');
      let prod = 1.0;
      for (const item of actives) {
        prod *= 1 + item.trace.rawValue;
        if (appliesToMultiplier) {
          item.trace.effectiveGainPct = roundTo(item.trace.rawValue * 100, 2);
        }
      }
      statSumValue = prod - 1;
      effectiveValue = appliesToMultiplier ? roundTo(prod, 6) : roundTo(statSumValue, 6);
    }

    if (appliesToMultiplier) {
      totalBucketMultiplier *= effectiveValue;
      for (const item of items) {
        if (item.trace.status !== 'active') continue;
        collectCritFlagsFromItem(item);
      }
      if (bucketRule.id === 'atk_pct') {
        for (const item of items) {
          if (item.trace.status !== 'active') continue;
          if (item.trace.rawValue >= 0) {
            atkPctUpSum += item.trace.rawValue;
          } else {
            atkPctDownSum += -item.trace.rawValue;
          }
        }
      } else {
        totalBucketMultiplierWithoutAtk *= effectiveValue;
      }

      buckets.push({
        bucketId: bucketRule.id,
        label: resolveLocalizedText(bucketRule.label, locale, undefined, bucketRule.id),
        combine: bucketRule.combine,
        effectiveValue,
        appliesToMultiplier: true,
        valueUnit,
        entries: items.map((it) => it.trace),
      });
    } else {
      // ステータス専用バケットを DamageStatContext / DamageCritContext へ振り分け（effectiveMultiplier には一切非干渉）
      const activeItems = items.filter((it) => it.trace.status === 'active');
      for (const it of activeItems) {
        collectCritFlagsFromItem(it);
      }
      if (bucketRule.id === 'crit_rate') {
        critRateBonusSum += statSumValue;
        for (const it of activeItems) {
          if (it.trace.rawValue === 0) continue;
          critSources.push({
            kind: 'crit_rate',
            sourceUnitId: it.trace.sourceUnitId,
            sourceType: it.trace.sourceType,
            label: it.trace.label,
            value: it.trace.rawValue,
            modifierId: it.trace.modifierId,
          });
        }
      } else if (bucketRule.id === 'crit_dmg') {
        critDmgBonusSum += statSumValue;
        for (const it of activeItems) {
          if (it.trace.rawValue === 0) continue;
          critSources.push({
            kind: 'crit_dmg',
            sourceUnitId: it.trace.sourceUnitId,
            sourceType: it.trace.sourceType,
            label: it.trace.label,
            value: it.trace.rawValue,
            modifierId: it.trace.modifierId,
          });
        }
      } else if (bucketRule.id === 'atk_flat') {
        atkFlatSum += statSumValue;
        for (const it of activeItems) {
          if (it.trace.rawValue === 0) continue;
          statModifiersBreakdown.push({
            kind: 'atk_flat',
            sourceUnitId: it.trace.sourceUnitId,
            label: it.trace.label,
            value: it.trace.rawValue,
            unit: 'flat',
            modifierId: it.trace.modifierId,
          });
        }
      } else if (bucketRule.id === 'atk_down_pct') {
        atkPctDownSum += Math.max(0, statSumValue);
        for (const it of activeItems) {
          if (it.trace.rawValue === 0) continue;
          statModifiersBreakdown.push({
            kind: 'atk_down_pct',
            sourceUnitId: it.trace.sourceUnitId,
            label: it.trace.label,
            value: it.trace.rawValue,
            unit: 'pct',
            modifierId: it.trace.modifierId,
          });
        }
      } else if (
        (bucketRule.id === 'def_down_pct' && defenseKind === 'physical') ||
        (bucketRule.id === 'mdf_down_pct' && defenseKind === 'magic')
      ) {
        extraDefDownPctSum += Math.max(0, statSumValue);
        for (const it of activeItems) {
          if (it.trace.rawValue === 0) continue;
          statModifiersBreakdown.push({
            kind: 'def_down_pct',
            sourceUnitId: it.trace.sourceUnitId,
            label: it.trace.label,
            value: it.trace.rawValue,
            unit: 'pct',
            modifierId: it.trace.modifierId,
          });
        }
      } else if (
        (bucketRule.id === 'phys_pen_pct' && defenseKind === 'physical') ||
        (bucketRule.id === 'magic_pen_pct' && defenseKind === 'magic')
      ) {
        penetrationPctSum += Math.max(0, statSumValue);
        for (const it of activeItems) {
          if (it.trace.rawValue === 0) continue;
          statModifiersBreakdown.push({
            kind: 'penetration_pct',
            sourceUnitId: it.trace.sourceUnitId,
            label: it.trace.label,
            value: it.trace.rawValue,
            unit: 'pct',
            modifierId: it.trace.modifierId,
          });
        }
      } else if (
        (bucketRule.id === 'def_pen_flat' && defenseKind === 'physical') ||
        (bucketRule.id === 'mdf_pen_flat' && defenseKind === 'magic')
      ) {
        penetrationFlatSum += Math.max(0, statSumValue);
        for (const it of activeItems) {
          if (it.trace.rawValue === 0) continue;
          statModifiersBreakdown.push({
            kind: 'penetration_flat',
            sourceUnitId: it.trace.sourceUnitId,
            label: it.trace.label,
            value: it.trace.rawValue,
            unit: 'flat',
            modifierId: it.trace.modifierId,
          });
        }
      }

      // 空のステータス専用バケットで根拠ツリーを肥大化させない（エントリ存在時のみ根拠ツリーへ収録）
      if (items.length > 0) {
        buckets.push({
          bucketId: bucketRule.id,
          label: resolveLocalizedText(bucketRule.label, locale, undefined, bucketRule.id),
          combine: bucketRule.combine,
          effectiveValue,
          appliesToMultiplier: false,
          valueUnit,
          entries: items.map((it) => it.trace),
        });
      }
    }
  }

  // カスタム最小ルールに crit_rate / crit_dmg バケット定義が無い場合のフォールバック集計
  if (!hasCritRateBucketRule) {
    const fallbackItems = evaluatedByBucket.get('crit_rate') ?? [];
    for (const it of fallbackItems) {
      if (it.trace.status !== 'active') continue;
      collectCritFlagsFromItem(it);
      critRateBonusSum += it.trace.rawValue;
      if (it.trace.rawValue !== 0) {
        critSources.push({
          kind: 'crit_rate',
          sourceUnitId: it.trace.sourceUnitId,
          sourceType: it.trace.sourceType,
          label: it.trace.label,
          value: it.trace.rawValue,
          modifierId: it.trace.modifierId,
        });
      }
    }
  }
  if (!hasCritDmgBucketRule) {
    const fallbackItems = evaluatedByBucket.get('crit_dmg') ?? [];
    for (const it of fallbackItems) {
      if (it.trace.status !== 'active') continue;
      collectCritFlagsFromItem(it);
      critDmgBonusSum += it.trace.rawValue;
      if (it.trace.rawValue !== 0) {
        critSources.push({
          kind: 'crit_dmg',
          sourceUnitId: it.trace.sourceUnitId,
          sourceType: it.trace.sourceType,
          label: it.trace.label,
          value: it.trace.rawValue,
          modifierId: it.trace.modifierId,
        });
      }
    }
  }

  // ヒット単位の動的クリティカル評価（基礎クリダメ 1.50x・生値 rawCritRate・100% 超過変換・3モード）
  const critEvalMode: CritEvalMode = options.critMode ?? DEFAULT_CRIT_EVAL_MODE;
  const isPeriodicDotHit = Boolean(periodicDot);
  const effCanCrit = options.canCritOverride ?? dmgEffect?.can_crit;
  const effCritModeSpec = options.critModeSpecOverride ?? dmgEffect?.crit_mode;
  const effGuaranteedCrit = options.guaranteedCritOverride ?? dmgEffect?.guaranteed_crit;

  const isCritForbidden =
    effCanCrit === false ||
    (effCanCrit === undefined && effCritModeSpec === 'forbidden') ||
    (effCanCrit === undefined && !isPeriodicDotHit && action?.can_crit === false);

  const guaranteedCrit =
    !isCritForbidden &&
    Boolean(
      effGuaranteedCrit === true ||
        (!isPeriodicDotHit && action?.guaranteed_crit === true) ||
        guaranteedCritByModifier
    );

  let canCrit = false;
  let canCritReason: CritEligibilityReason;
  if (isCritForbidden) {
    canCrit = false;
    canCritReason = isPeriodicDotHit ? 'periodic_dot_disabled' : 'forbidden';
  } else if (
    effCanCrit === true ||
    effCritModeSpec === 'allowed' ||
    (!isPeriodicDotHit && action?.can_crit === true)
  ) {
    canCrit = true;
    canCritReason = 'action_allowed';
  } else if (!isPeriodicDotHit && action?.category === 'normal') {
    canCrit = true;
    canCritReason = 'normal_default';
  } else if (guaranteedCrit) {
    canCrit = true;
    canCritReason = 'guaranteed_crit';
  } else if (skillCritEnabledByModifier) {
    canCrit = true;
    canCritReason = 'skill_crit_enabled';
  } else {
    canCrit = false;
    canCritReason = isPeriodicDotHit ? 'periodic_dot_disabled' : 'skill_default_disabled';
  }

  const baseCritRate =
    typeof caster?.base_crit_rate === 'number' && Number.isFinite(caster.base_crit_rate)
      ? Math.max(0, caster.base_crit_rate)
      : 0;
  if (baseCritRate > 0) {
    critSources.unshift({
      kind: 'base_crit_rate',
      sourceUnitId: casterId,
      sourceType: 'convict',
      label: translate(locale, 'engine.bd.baseCritRateLabel'),
      value: baseCritRate,
      modifierId: '__base_crit_rate__',
    });
  }

  const rawCritRate = roundTo(Math.max(0, baseCritRate + critRateBonusSum), 6);
  const effectiveCritRate = roundTo(Math.max(0, Math.min(1, rawCritRate)), 6);
  const overflowCritRate = roundTo(Math.max(0, rawCritRate - 1.0), 6);
  let overflowConversionRatio = 0;
  let overflowConvertedCritDmg = 0;
  if (overflowConverters.length > 0) {
    for (const conv of overflowConverters) {
      overflowConversionRatio += conv.ratio;
      if (overflowCritRate > 0) {
        const rawConverted = overflowCritRate * conv.ratio;
        const cappedConverted =
          conv.cap !== undefined ? Math.min(rawConverted, conv.cap) : rawConverted;
        if (cappedConverted > 0) {
          overflowConvertedCritDmg += cappedConverted;
          critSources.push({
            kind: 'overflow_conversion',
            sourceUnitId: conv.sourceUnitId,
            sourceType: conv.sourceType,
            label: conv.label,
            value: roundTo(cappedConverted, 6),
            modifierId: conv.modifierId,
          });
        }
      }
    }
    overflowConversionRatio = roundTo(overflowConversionRatio, 6);
    overflowConvertedCritDmg = roundTo(overflowConvertedCritDmg, 6);
  }

  const critDmgBonus = roundTo(critDmgBonusSum, 6);
  const critDmgMult = roundTo(
    Math.max(1.0, BASE_CRIT_DMG_MULT + critDmgBonus + overflowConvertedCritDmg),
    6
  );

  const isGuaranteedOrFullCritHit =
    canCrit && (guaranteedCrit || effectiveCritRate >= 1.0 - 1e-9);
  const isCritEligibleHit = canCrit && (guaranteedCrit || effectiveCritRate > 1e-9);
  const isUncertainCritHit =
    canCrit && !guaranteedCrit && effectiveCritRate > 1e-9 && effectiveCritRate < 1.0 - 1e-9;
  const hitCritProbability = !canCrit ? 0 : guaranteedCrit ? 1.0 : effectiveCritRate;

  let appliedCritMultiplier = 1.0;
  if (canCrit) {
    if (critEvalMode === 'expected') {
      appliedCritMultiplier = isGuaranteedOrFullCritHit
        ? critDmgMult
        : effectiveCritRate > 0
          ? roundTo(1 + effectiveCritRate * (critDmgMult - 1), 6)
          : 1.0;
    } else if (critEvalMode === 'guaranteed') {
      appliedCritMultiplier = isGuaranteedOrFullCritHit ? critDmgMult : 1.0;
    } else {
      // 'all_crit'
      appliedCritMultiplier = isCritEligibleHit ? critDmgMult : 1.0;
    }
  }

  const critContext: DamageCritContext = {
    critMode: critEvalMode,
    canCrit,
    canCritReason,
    guaranteedCrit,
    baseCritRate,
    rawCritRate,
    effectiveCritRate,
    overflowCritRate,
    overflowConversionRatio,
    overflowConvertedCritDmg,
    baseCritDmgMult: BASE_CRIT_DMG_MULT,
    critDmgBonus,
    critDmgMult,
    appliedCritMultiplier,
    isCritEligibleHit,
    isUncertainCritHit,
    isGuaranteedOrFullCritHit,
    hitCritProbability,
    sources: critSources,
  };

  // 防御・HP が未解析（null）の場合は防御減衰を省略した multiplier_only モードへフォールバックする
  const stats = enemySnap?.stats;
  const hasResolvedStats =
    stats !== undefined &&
    stats.hp !== null &&
    stats.def !== null &&
    stats.mdf !== null;
  const mode: DamageBreakdown['mode'] = hasResolvedStats ? 'estimated_damage' : 'multiplier_only';

  const totalEffectiveMultiplier = roundTo(
    baseMultiplier * totalBucketMultiplier * appliedCritMultiplier,
    6
  );

  // 攻防減算・最低保証 5% 保底による推定実ダメージ算出（base_stats 定義時）
  let estimatedDamage: number | null = null;
  let statContext: DamageStatContext | null = null;
  if (resolvedStats !== null) {
    const atkPctUp = roundTo(atkPctUpSum, 6);
    const atkPctDown = roundTo(atkPctDownSum, 6);
    const atkFlat = roundTo(atkFlatSum, 4);
    const finalAtk = roundTo(
      Math.max(0, resolvedStats.base.atk * (1 + atkPctUp) * Math.max(0, 1 - atkPctDown) + atkFlat),
      4
    );

    let enemyBaseDef = 0;
    let enemyDefSource: DamageStatContext['enemyDefSource'] = 'fallback_zero';
    if (defenseKind === 'true') {
      enemyBaseDef = 0;
      enemyDefSource = 'stage';
    } else if (defenseKind === 'physical') {
      if (options.enemyDefOverride !== undefined && options.enemyDefOverride !== null) {
        enemyBaseDef = Math.max(0, options.enemyDefOverride);
        enemyDefSource = 'override';
      } else if (stats?.def !== null && stats?.def !== undefined) {
        enemyBaseDef = Math.max(0, stats.def);
        enemyDefSource = 'stage';
      }
    } else {
      // magic
      if (options.enemyMdfOverride !== undefined && options.enemyMdfOverride !== null) {
        enemyBaseDef = Math.max(0, options.enemyMdfOverride);
        enemyDefSource = 'override';
      } else if (stats?.mdf !== null && stats?.mdf !== undefined) {
        enemyBaseDef = Math.max(0, stats.mdf);
        enemyDefSource = 'stage';
      }
    }

    // 魔法ダメージ時は敵の【凍結】マーク 1 層につき MDF -2%（最大 5 層 = -10%）を自動合算する
    const freezeStacks =
      defenseKind === 'magic' && enemySnap?.marks?.freeze_mark
        ? Math.min(5, Math.max(0, enemySnap.marks.freeze_mark.stacks))
        : 0;
    const freezeMdfDownPct = roundTo(freezeStacks * 0.02, 6);
    const allStatModifiers: AppliedStatModifierEntry[] =
      freezeMdfDownPct > 0
        ? [
            {
              kind: 'def_down_pct',
              sourceUnitId: enemySnap?.marks?.freeze_mark?.sourceUnitId ?? targetEnemyId,
              label: translate(locale, 'engine.bd.freezeMdfSourceLabel', { stacks: freezeStacks }),
              value: freezeMdfDownPct,
              unit: 'pct',
              modifierId: '__freeze_mdf_down__',
            },
            ...statModifiersBreakdown,
          ]
        : statModifiersBreakdown;
    const defDownPct =
      defenseKind === 'true' ? 0 : roundTo(freezeMdfDownPct + extraDefDownPctSum, 6);
    const penetrationPct = defenseKind === 'true' ? 0 : roundTo(penetrationPctSum, 6);
    const penetrationFlat = defenseKind === 'true' ? 0 : roundTo(penetrationFlatSum, 4);

    const finalDef =
      defenseKind === 'true'
        ? 0
        : roundTo(
            Math.max(
              0,
              enemyBaseDef * Math.max(0, 1 - defDownPct) * Math.max(0, 1 - penetrationPct) -
                penetrationFlat
            ),
            4
          );

    const rawAttackDiff = finalAtk - finalDef;
    const minGuaranteedTerm = finalAtk * 0.05;
    const isMinimumGuaranteed = finalAtk > 0 && rawAttackDiff < minGuaranteedTerm;
    const effectiveAttackTerm = roundTo(Math.max(rawAttackDiff, minGuaranteedTerm), 4);

    // 二重計上ゼロ保証：atk_pct は finalAtk に組み込み済みのため、残余乗区積（multiplierWithoutAtk）× クリ乗区のみ掛ける
    const multiplierWithoutAtk =
      baseMultiplier * totalBucketMultiplierWithoutAtk * appliedCritMultiplier;
    const rawEstimatedDamage = effectiveAttackTerm * multiplierWithoutAtk;
    estimatedDamage =
      baseMultiplier <= 0 ? 0 : roundTo(Math.max(1, rawEstimatedDamage), 2);

    const effectiveRawLevelAtk =
      resolvedStats.whiteStatSwapped && casterSwapKind === 'atk_mdf'
        ? resolvedStats.rawLevel.mdf
        : resolvedStats.whiteStatSwapped && casterSwapKind === 'atk_def'
          ? resolvedStats.rawLevel.def
          : resolvedStats.rawLevel.atk;
    const effectiveComplianceAtkBonus =
      resolvedStats.whiteStatSwapped && casterSwapKind === 'atk_mdf'
        ? resolvedStats.complianceBonus.mdf
        : resolvedStats.whiteStatSwapped && casterSwapKind === 'atk_def'
          ? resolvedStats.complianceBonus.def
          : resolvedStats.complianceBonus.atk;
    const effectiveReforgeAtkBonus =
      resolvedStats.whiteStatSwapped && casterSwapKind === 'atk_mdf'
        ? resolvedStats.reforgeBonus.mdf
        : resolvedStats.whiteStatSwapped && casterSwapKind === 'atk_def'
          ? resolvedStats.reforgeBonus.def
          : resolvedStats.reforgeBonus.atk;

    statContext = {
      level: resolvedStats.level,
      overflowLevel: resolvedStats.overflowLevel,
      overflowBonusPct: resolvedStats.overflowBonusPct,
      rawLevelAtk: effectiveRawLevelAtk,
      complianceAtkBonus: effectiveComplianceAtkBonus,
      compliancePct: resolvedStats.complianceBonus.pct,
      reforgeAtkBonus: effectiveReforgeAtkBonus,
      reforgeStage: resolvedStats.reforgeStage,
      reforgeStatBonus: { ...resolvedStats.reforgeBonus },
      baseAtk: resolvedStats.base.atk,
      atkPctUp,
      atkPctDown,
      atkFlat,
      finalAtk,
      defenseKind,
      enemyBaseDef,
      enemyDefSource,
      defDownPct,
      freezeMdfDownPct,
      penetrationPct,
      penetrationFlat,
      finalDef,
      effectiveAttackTerm,
      isMinimumGuaranteed,
      slotStatsApplied,
      slotStatsBreakdown,
      whiteStatSwapped: resolvedStats.whiteStatSwapped,
      statModifiersBreakdown: allStatModifiers,
    };
  }

  const skipVerification = Boolean(options.skipVerification ?? options.skipDependencies);
  let verification: DamageBreakdown['verification'];
  if (!skipVerification) {
    const evaluatedModifiers: EvaluatedModifierRef[] = [];
    for (const items of evaluatedByBucket.values()) {
      for (const item of items) {
        const cand = item.candidate;
        evaluatedModifiers.push({
          sourceUnitId: item.trace.sourceUnitId,
          sourceType: item.trace.sourceType,
          modifierId: item.trace.modifierId ?? cand?.modifier.id ?? '',
          status: item.trace.status,
          crimebrandId: cand?.crimebrandId,
          provenanceActionId: cand?.provenance?.actionId,
          provenanceActorId: cand?.provenance?.sourceUnitId,
          transferTargetUnitId: cand?.transferTargetUnitId,
          formula: cand?.modifier.formula,
          condition: cand?.modifier.condition,
        });
      }
    }
    verification = traceDamageVerification({
      dataset,
      state,
      casterId,
      actionId,
      seq,
      targetEnemyId,
      defenseKind,
      statContext,
      evaluatedModifiers,
      casterRosterEntry: rosterEntry,
      roster,
      ...(periodicDot
        ? {
            periodicDot: {
              dotId: periodicDot.dotId,
              sourceMark: periodicDot.sourceMark,
              verificationIds: periodicDot.verificationIds,
            },
          }
        : {}),
    });
  }

  const damageRouting = enemySnap?.isSummon ? enemySnap.damageRouting : undefined;
  const excludedFromScore = damageRouting === 'ignore_in_score' ? true : undefined;
  const transferredToEnemyId =
    damageRouting === 'transfer_to_linked_enemy' ? (enemySnap?.linkedEnemyId ?? null) : undefined;

  return {
    absF: state.absF,
    subF: state.subF,
    evalMaxPriority: state.maxPriority,
    casterId,
    actionId,
    targetEnemyId,
    baseMultiplier,
    totalEffectiveMultiplier,
    mode,
    estimatedDamage,
    statContext,
    critContext,
    buckets,
    ...(damageRouting !== undefined ? { damageRouting } : {}),
    ...(excludedFromScore ? { excludedFromScore: true } : {}),
    ...(transferredToEnemyId !== undefined ? { transferredToEnemyId } : {}),
    ...(periodicDot
      ? {
          isPeriodicDot: true,
          dotId: periodicDot.dotId,
          dotSourceMark: periodicDot.sourceMark,
          dotTickIndex: periodicDot.tickIndex,
          dotEvaluationMode: periodicDot.evaluationMode,
        }
      : {}),
    ...(verification !== undefined ? { verification } : {}),
  };
}
