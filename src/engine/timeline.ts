// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { DEFAULT_LOCALE, translate, type Locale } from '../i18n/index.ts';
import { getFootprintTiles } from '../safety/safety_guard.ts';
import {
  getStructuredCrimebrandTriggers,
  resolveActionCostResource,
  resolveChartRoster,
  resolveEffectiveStackMax,
  resolveEffectiveStateMarkerMaxBearers,
  type ActionEventStep,
  type ActionSpec,
  type AreaSpec,
  type ChartCommand,
  type ChartFile,
  type Convict,
  type CrimebrandTriggerActorFilter,
  type CrimebrandTriggerEvent,
  type CrimebrandTriggerTargetScope,
  type DamageRouting,
  type DefenseKind,
  type EffectAtom,
  type EnemyInstance,
  type EventBusTopic,
  type GameDataset,
  type GridPos,
  type GroundDropSpawnSpec,
  type LocalizedText,
  type MarkConsumeFollowUpAttackSpec,
  type MarkConsumeReactionSpec,
  type MobileTokenSpec,
  type ModifierSourceType,
  type ModifierSpec,
  type MoveTriggeredSummonSpec,
  type PeriodicDotEvaluationMode,
  type PeriodicDotSpec,
  type PeriodicMarkConsumerSpec,
  type Requires,
  type RosterEntry,
  type RosterFile,
  type RulesFile,
  type Stage,
  type StateMarkerMassPromoteAction,
  type StateMarkerSpec,
  type SummonCoCastSpec,
  type Timing,
} from '../schema/index.ts';
import {
  dedupeAndSortTiles,
  getAreaTiles,
  isAreaSpecBoardWide,
  isAreaSpecSelfAnchored,
  resolveAreaTiles,
  resolveEffectiveArea,
  resolveEffectiveAreaSpec,
  tilesOverlap,
  type AttackRangeResolutionInput,
} from './area.ts';
export { getAreaTiles, resolveEffectiveArea };
import {
  getReforgeActionBuffDurationDeltaF,
  isActionLockedByReforge,
  resolvePatchedActionArea,
  resolveUnitReforge,
  type ResolvedUnitReforge,
} from './reforge.ts';
import {
  collectSuppressedLegacyNormalActionIds,
  simulateAutoAttacks,
  type AutoAttackSpan,
  type CastCancelSpan,
} from './auto_attack.ts';
import {
  hasHpTrackerMechanics,
  simulateBattleHpAndOverflow,
  type HpSimulationResult,
} from './hp_tracker.ts';
import {
  computeBattleResources,
  type RejectedCommandRecord,
  type ResourceAnalysisResult,
} from './resources.ts';
import { resolveConvictEffectiveBaseStats } from './stats.ts';
import { compareEventOrder, type EventOrderKey } from './time.ts';
import {
  resolveStageWaves,
  type ResolvedEnemyTiming,
  type StageWaveResolution,
  type WaveAdvanceReason,
} from './waves.ts';

// 永続扱いとみなす持続フレーム閾値（schema 規約: 未指定または 9999 以上は永続）
export const PERMANENT_DURATION_F = 9999;

export type PotestasImpactOutcome = 'hit' | 'missed' | 'retargeted';

// バフ／デバフの状態管理キーを一元生成（unique_in_team 刻印は編成内単一枠へ統合）
export function makeBuffStateKey(
  sourceUnitId: string,
  modifierId: string,
  uniqueGroupKey?: string
): string {
  return uniqueGroupKey ? `unique:${uniqueGroupKey}:${modifierId}` : `${sourceUnitId}:${modifierId}`;
}

const DOT_SKILL_SLOT_INDEX: Record<'normal' | 'ult' | 'passive1' | 'passive2', number> = {
  normal: 0,
  ult: 1,
  passive1: 2,
  passive2: 3,
};

// 周期 DoT 定義のスキル Lv / 専属 Lv 連動ベース倍率を解決する純粋ヘルパ
export function resolvePeriodicDotBaseMultiplier(
  spec: PeriodicDotSpec,
  rosterEntry: RosterEntry | undefined
): number {
  if (spec.ecb_multipliers && spec.ecb_multipliers.length > 0 && rosterEntry) {
    const ecbLv = rosterEntry.ecb_level;
    if (ecbLv > 0) {
      const idx = Math.max(0, Math.min(spec.ecb_multipliers.length - 1, Math.round(ecbLv) - 1));
      const val = spec.ecb_multipliers[idx];
      if (val !== undefined) return val;
    }
  }
  if (
    spec.level_multipliers &&
    spec.level_multipliers.length > 0 &&
    rosterEntry &&
    spec.skill_slot
  ) {
    const slotIdx = DOT_SKILL_SLOT_INDEX[spec.skill_slot];
    const lv = rosterEntry.skills?.[slotIdx];
    if (typeof lv === 'number' && Number.isFinite(lv)) {
      const idx = Math.max(0, Math.min(spec.level_multipliers.length - 1, Math.round(lv) - 1));
      const val = spec.level_multipliers[idx];
      if (val !== undefined) return val;
    }
  }
  return spec.mult;
}

export interface ContinuousPos {
  x: number;
  y: number;
}

export interface RequiresCheckResult {
  satisfied: boolean;
  reason?: string;
}

export interface SkippedStepRecord {
  commandId: string;
  actor: string;
  actionId: string;
  seq?: number;
  reason: string;
}

export interface OpeningSummonCancellation {
  unitId: string;
  summonId: string;
  summonName: LocalizedText;
  cancelUntilF: number;
  cancelledAtF: number;
  cancelledAtSubF: number;
  commandId: string;
  disablesOverflowCollector: boolean;
  suppressedTokenIds: string[];
  suppressedModifierIds: string[];
}

export interface CastCancellationRecord {
  commandId: string;
  actor: string;
  actionId: string;
  castAbsF: number;
  castSubF: number;
  castDelayFrames: number;
  cancelledAtF: number;
  cancelledAtSubF: number;
  moveCommandId: string;
}

export interface SummonOnAllyTileWarning {
  commandId: string;
  actor: string;
  actionId: string;
  summonId: string;
  summonLabel: LocalizedText;
  absF: number;
  subF: number;
  pos: GridPos;
  occupantAllyId: string;
}

// 動的状態（マーク・コアブレイク・力場・バフ／デバフ）の発生元メタデータ（Provenance）
export interface StateProvenance {
  commandId?: string;
  sourceUnitId: string;
  actionId?: string;
  castAbsF?: number;
  castSubF?: number;
  effectAbsF: number;
  effectSubF: number;
  effectPriority: number;
  seq?: number;
}

export interface CoreDamageContribution extends StateProvenance {
  coreDamage: number;
}

export type TimelineEvent =
  | (EventOrderKey & {
      id: string;
      kind: 'wave_start';
      waveId: string;
      waveOrder: number;
      waveName?: LocalizedText;
      advanceReasonFromPrev?: WaveAdvanceReason;
      cumulativeLossF: number;
    })
  | (EventOrderKey & {
      id: string;
      kind: 'enemy_appear';
      enemyId: string;
    })
  | (EventOrderKey & {
      id: string;
      kind: 'enemy_targetable';
      enemyId: string;
    })
  | (EventOrderKey & {
      id: string;
      kind: 'enemy_defeat';
      enemyId: string;
      waveId?: string;
    })
  | (EventOrderKey & {
      id: string;
      kind: 'core_expose';
      enemyId: string;
      count: number;
      note?: LocalizedText;
    })
  | (EventOrderKey & {
      id: string;
      kind: 'core_break_start';
      enemyId: string;
      sourceCommandId: string;
      sourceActor: string;
      sourceActionId?: string;
      sourceCastAbsF?: number;
      sourceCastSubF?: number;
      sourceSeq?: number;
      contributors?: CoreDamageContribution[];
      breakDurationF: number;
    })
  | (EventOrderKey & {
      id: string;
      kind: 'core_break_end';
      enemyId: string;
    })
  | (EventOrderKey & {
      id: string;
      kind: 'command_input';
      command: ChartCommand;
      actionCategory: ActionSpec['category'] | 'move';
      inputLockF: number;
      cancelGuardF: number;
      cancelMode: ActionSpec['cancel_mode'];
    })
  | (EventOrderKey & {
      id: string;
      kind: 'unit_move';
      commandId: string;
      actor: string;
      /** 移動可能な味方召喚物（例: ガオ【七星】）の移動時は summon_id・インスタンス ID・ラベルを保持 */
      summonId?: string;
      summonInstanceId?: string;
      summonLabel?: LocalizedText;
      fromPos: GridPos;
      toPos: GridPos;
      purpose: ChartCommand['purpose'];
      /** スキル効果による自己移動（moves_to_target 等）は true（移動回数 0 消費） */
      isSkillMove?: boolean;
    })
  | (EventOrderKey & {
      id: string;
      kind: 'effect_hit';
      commandId: string;
      actor: string;
      actionId: string;
      actionCategory: ActionSpec['category'];
      castAbsF: number;
      castSubF: number;
      seq: number;
      area: AreaSpec;
      targetSelector?: ActionEventStep['target_selector'];
      casterPos: GridPos;
      targetPos: GridPos;
      targetUnit?: string;
      affectedTiles: GridPos[];
      targetEnemyIds: string[];
      /** ダメージ命中時に生存・対象可能だった実命中敵 ID（空振り除外） */
      hitEnemyIds?: string[];
      /** buff 効果の実際の付与対象ユニット ID（味方バフは味方配列、敵デバフは生存対象可能敵配列） */
      resolvedBuffTargetIds?: string[];
      /** 召喚物連動同時発動（summon_co_cast）で発生したヒットの召喚物インスタンス ID */
      sourceSummonInstanceId?: string;
      effect: EffectAtom;
      // 局長権能（能力付与等）の発動時座標ロック＆着弾結果メタデータ
      lockedPos?: GridPos;
      intendedTargetUnit?: string;
      resolvedAllyId?: string | null;
      potestasOutcome?: PotestasImpactOutcome;
      // 周期 DoT（Periodic DoT）自動生成ティック識別メタデータ
      isPeriodicDot?: boolean;
      dotId?: string;
      dotSourceMark?: string;
      dotTickIndex?: number;
      dotStacksAtTick?: number;
      dotAppliedAtF?: number;
      dotEvaluationMode?: PeriodicDotEvaluationMode;
      dotMultFormula?: string;
      dotVerificationIds?: string[];
      // 自動通常攻撃（auto_attack_mode: 'on'）自動生成イベント識別メタデータ
      isAutoAttack?: boolean;
      autoAttackMotionId?: string;
      autoAttackMotionIndex?: number;
      autoAttackSpanId?: string;
      /** モーション単位の通常攻撃 EG 回復上書き（未指定時は convict.energy_gain_on_normal_attack を継承） */
      autoAttackEnergyGain?: number;
    })
  | (EventOrderKey & {
      id: string;
      kind: 'buff_apply';
      commandId?: string;
      actionId?: string;
      castAbsF?: number;
      castSubF?: number;
      sourceUnitId: string;
      sourceType: ModifierSourceType;
      crimebrandId?: string;
      triggerEvent?: CrimebrandTriggerEvent;
      uniqueGroupKey?: string;
      resolveEnemiesAtApply?: boolean;
      targetScope: ModifierSpec['scope'];
      targetUnitIds: string[];
      modifier: ModifierSpec;
      expiresAtF: number | null;
      transferTargetUnitId?: string;
      mobileTokenId?: string;
      isTokenLinger?: boolean;
      stateMarkerId?: string;
      isMarkerPromoted?: boolean;
      isMarkerDrainTrigger?: boolean;
    })
  | (EventOrderKey & {
      id: string;
      kind: 'buff_expire';
      sourceUnitId: string;
      modifierId: string;
      uniqueGroupKey?: string;
      crimebrandId?: string;
      targetUnitId: string;
      isEnemyDebuff: boolean;
      force?: boolean;
      mobileTokenId?: string;
      stateMarkerId?: string;
      isMarkerPromoted?: boolean;
      isMarkerDrainTrigger?: boolean;
    })
  | (EventOrderKey & {
      id: string;
      kind: 'energy_gain';
      sourceUnitId: string;
      sourceType: ModifierSourceType;
      crimebrandId?: string;
      triggerEvent?: CrimebrandTriggerEvent;
      commandId?: string;
      actionId?: string;
      castAbsF?: number;
      castSubF?: number;
      targetUnitIds: string[];
      amount: number;
      label?: LocalizedText;
    })
  | (EventOrderKey & {
      id: string;
      kind: 'move_count_gain';
      sourceType: 'stage' | 'stage_buff' | 'convict' | 'buff' | 'crimebrand' | 'chief';
      sourceId: string;
      sourceUnitId?: string;
      crimebrandId?: string;
      commandId?: string;
      actionId?: string;
      amount: number;
      allowOverflow: boolean;
      label?: LocalizedText;
    })
  | (EventOrderKey & {
      id: string;
      kind: 'mark_expire';
      enemyId: string;
      tag: string;
    })
  | (EventOrderKey & {
      id: string;
      kind: 'field_expire';
      fieldInstanceId: string;
      fieldId: string;
    })
  | (EventOrderKey & {
      id: string;
      kind: 'cast_cancelled';
      commandId: string;
      actor: string;
      actionId: string;
      castAbsF: number;
      castSubF: number;
      castDelayFrames: number;
      moveCommandId: string;
    })
  | (EventOrderKey & {
      id: string;
      kind: 'enemy_summon_spawn';
      summonInstanceId: string;
      summonId: string;
      label: LocalizedText;
      sourceUnitId: string;
      commandId: string;
      actionId: string;
      pos: GridPos;
      damageRouting: DamageRouting;
      linkedEnemyId: string | null;
      untargetableByNormalAttack: boolean;
      durationF: number;
      expiresAtF: number | null;
      auraFieldInstanceId?: string;
      auraArea?: AreaSpec;
      auraTiles?: GridPos[];
      auraModifiers?: ModifierSpec[];
      inheritedStats?: EnemyInstance['stats'];
      inheritedStatGrades?: EnemyInstance['stat_grades'];
    })
  | (EventOrderKey & {
      id: string;
      kind: 'enemy_summon_despawn';
      summonInstanceId: string;
      summonId: string;
      sourceUnitId: string;
      pos: GridPos;
      reason: 'expired' | 'replaced' | 'stack_zero';
      auraFieldInstanceId?: string;
    })
  | (EventOrderKey & {
      id: string;
      kind: 'ally_summon_spawn';
      summonInstanceId: string;
      summonId: string;
      label: LocalizedText;
      sourceUnitId: string;
      commandId?: string;
      actionId?: string;
      triggerSpecId?: string;
      pos: GridPos;
      durationF: number;
      expiresAtF: number | null;
      movable?: boolean;
    })
  | (EventOrderKey & {
      id: string;
      kind: 'ally_summon_despawn';
      summonInstanceId: string;
      summonId: string;
      sourceUnitId: string;
      pos: GridPos;
      reason: 'expired' | 'replaced';
    })
  | (EventOrderKey & {
      id: string;
      kind: 'mark_consume';
      enemyId: string;
      tag: string;
      consumerUnitId: string;
      sourceUnitId: string;
      commandId?: string;
      actionId?: string;
      /** 周期自動消去等の由来モディファイア ID（任意・UI/ログ追跡用メタ情報） */
      sourceModifierId?: string;
      /** 由来スキル／パッシブ／バフの多言語表示名（任意・UI/ログ追跡用メタ情報） */
      sourceLabel?: LocalizedText;
      triggerKind: 'periodic_auto' | 'action' | 'manual';
      stacksConsumed: number;
    })
  | (EventOrderKey & {
      id: string;
      kind: 'buff_stack_consume';
      sourceUnitId: string;
      modifierId: string;
      targetUnitId: string;
      amount: number;
      remainingStacks: number;
      triggerMarkTag?: string;
      triggerEnemyId?: string;
    })
  | (EventOrderKey & {
      id: string;
      kind: 'ground_drop_spawn';
      dropInstanceId: string;
      dropId: string;
      label: LocalizedText;
      sourceUnitId: string;
      pos: GridPos;
      maxActive: number;
      sourceSummonInstanceId?: string;
    })
  | (EventOrderKey & {
      id: string;
      kind: 'ground_drop_despawn';
      dropInstanceId: string;
      dropId: string;
      sourceUnitId: string;
      pos: GridPos;
      reason: 'collected' | 'replaced' | 'expired';
      collectorUnitId?: string;
    })
  | (EventOrderKey & {
      id: string;
      kind: 'ground_drop_collect';
      dropInstanceId: string;
      dropId: string;
      label: LocalizedText;
      sourceUnitId: string;
      collectorUnitId: string;
      pos: GridPos;
      coreTargetEnemyId: string | null;
      coreDamageDealt: number;
    });

export interface BuildTimelineOptions {
  /**
   * 刻印ファインダー等の内部探索でリソース不足による不発再解決を省略する場合に true。
   * 通常のシミュレーションでは常に false（実機準拠の非消費＋完全不発を強制）。
   */
  skipResourceFizzle?: boolean;
  /** 事前確定済みの不発コマンド ID 集合（skipResourceFizzle 時のベースライン整合引き継ぎ用） */
  blockedCommandIds?: ReadonlySet<string>;
}

export interface SimulationTimeline {
  chartId: string;
  stageId: string;
  rosterId: string;
  fps: number;
  timeLimitF: number;
  dataset: GameDataset;
  stage: Stage;
  roster: RosterFile;
  chart: ChartFile;
  waveResolution: StageWaveResolution;
  sortedCommands: ChartCommand[];
  events: TimelineEvent[];
  skippedSteps: SkippedStepRecord[];
  cancelledOpeningSummons: OpeningSummonCancellation[];
  /** 詠唱遅延中の同一ユニット移動によりキャンセルされたコマンド一覧 */
  cancelledCasts: CastCancellationRecord[];
  /** cannot_summon_on_ally_tile 違反で召喚見送りとなった警告一覧 */
  summonOnAllyTileWarnings: SummonOnAllyTileWarning[];
  /** リソース不足により不発（非消費・効果ゼロ）となったコマンド一覧 */
  rejectedCommands: RejectedCommandRecord[];
  /** 自動通常攻撃（auto_attack_mode: 'on'）の試行・AC 短縮・早すぎキャンセル診断スパン一覧 */
  autoAttackSpans: AutoAttackSpan[];
  /** 必殺技／スキル詠唱硬直（cast_lock_f）の移動キャンセル診断スパン一覧 */
  castCancelSpans: CastCancelSpan[];
  /** buildTimeline 内で収束解決済みのリソース解析キャッシュ */
  resourceAnalysis?: ResourceAnalysisResult;
  /** HP 自傷・吸血・溢れ回復トラッカー稼働編成の 15fps シミュレーション結果（非対象編成は undefined） */
  hpSimulation?: HpSimulationResult;
}

export function checkRequires(
  requires: Requires | undefined,
  rosterEntry: RosterEntry | undefined,
  locale: Locale = DEFAULT_LOCALE
): RequiresCheckResult {
  if (!requires) {
    return { satisfied: true };
  }
  if (!rosterEntry) {
    return { satisfied: false, reason: translate(locale, 'engine.req.noRoster') };
  }
  if (requires.min_shackle !== undefined && rosterEntry.shackle < requires.min_shackle) {
    return {
      satisfied: false,
      reason: translate(locale, 'engine.req.minShackle', {
        required: requires.min_shackle,
        current: rosterEntry.shackle,
      }),
    };
  }
  if (requires.max_shackle !== undefined && rosterEntry.shackle > requires.max_shackle) {
    return {
      satisfied: false,
      reason: translate(locale, 'engine.req.maxShackle', {
        required: requires.max_shackle,
        current: rosterEntry.shackle,
      }),
    };
  }
  if (requires.min_ecb_level !== undefined && rosterEntry.ecb_level < requires.min_ecb_level) {
    return {
      satisfied: false,
      reason: translate(locale, 'engine.req.minEcb', {
        required: requires.min_ecb_level,
        current: rosterEntry.ecb_level,
      }),
    };
  }
  if (
    requires.reconstruction_node !== undefined &&
    !rosterEntry.reconstructions.includes(requires.reconstruction_node)
  ) {
    return {
      satisfied: false,
      reason: translate(locale, 'engine.req.reconstruction', {
        node: requires.reconstruction_node,
      }),
    };
  }
  if (requires.min_reforge_stage !== undefined) {
    const currentStage = rosterEntry.reforge?.stage ?? 0;
    if (currentStage < requires.min_reforge_stage) {
      return {
        satisfied: false,
        reason: translate(locale, 'engine.req.minReforgeStage', {
          required: requires.min_reforge_stage,
          current: currentStage,
        }),
      };
    }
  }
  if (requires.reforge_anchor_id !== undefined) {
    const currentStage = rosterEntry.reforge?.stage ?? 0;
    const selected = rosterEntry.reforge?.selected_anchor_ids ?? [];
    const selectedEx = rosterEntry.reforge?.selected_ex_anchor_ids ?? [];
    if (
      currentStage <= 0 ||
      (!selected.includes(requires.reforge_anchor_id) &&
        !selectedEx.includes(requires.reforge_anchor_id))
    ) {
      return {
        satisfied: false,
        reason: translate(locale, 'engine.req.reforgeAnchor', {
          anchor: requires.reforge_anchor_id,
        }),
      };
    }
  }
  if (
    requires.crimebrand !== undefined &&
    !rosterEntry.crimebrands.includes(requires.crimebrand)
  ) {
    return {
      satisfied: false,
      reason: translate(locale, 'engine.req.crimebrand', { cb: requires.crimebrand }),
    };
  }
  return { satisfied: true };
}

// 着弾フレーム解決（fixed / axis_scan / distance の3方式 + override_hit_f 優先）
export function resolveHitFrame(
  timing: Timing,
  inputF: number,
  casterPos: GridPos,
  targetPos: GridPos,
  overrideHitF?: number
): number {
  if (overrideHitF !== undefined) {
    return overrideHitF;
  }

  switch (timing.mode) {
    case 'fixed':
      return inputF + timing.offset_f;

    case 'axis_scan': {
      // X 軸スキャン: (targetX - start_x) * f_per_col を四捨五入して整数フレームへ確定
      const rawOffset = timing.base_f + (targetPos.x - timing.start_x) * timing.f_per_col;
      return Math.max(0, inputF + Math.round(rawOffset));
    }

    case 'distance': {
      const dx = targetPos.x - casterPos.x;
      const dy = targetPos.y - casterPos.y;
      const dist =
        timing.metric === 'manhattan' ? Math.abs(dx) + Math.abs(dy) : Math.hypot(dx, dy);
      const travel = dist * timing.f_per_tile;
      let roundedTravel: number;
      if (timing.rounding === 'ceil') {
        roundedTravel = Math.ceil(travel);
      } else if (timing.rounding === 'floor') {
        roundedTravel = Math.floor(travel);
      } else {
        roundedTravel = Math.round(travel);
      }
      return Math.max(0, inputF + timing.base_f + roundedTravel);
    }
  }
}

// 敵の path キーフレーム間の線形補間座標を算出する（Wave 解決済み path を渡すことで相対移動へ対応）
export function getEnemyPositionAt(
  enemy: EnemyInstance,
  absF: number,
  resolvedPath?: ReadonlyArray<{ f: number; pos: GridPos }>
): ContinuousPos {
  const path = resolvedPath ?? enemy.path;
  if (path.length === 0) {
    return { x: enemy.spawn.pos.x, y: enemy.spawn.pos.y };
  }

  const sorted = [...path].sort((a, b) => a.f - b.f);
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  if (!first || !last) {
    return { x: enemy.spawn.pos.x, y: enemy.spawn.pos.y };
  }
  if (absF <= first.f) {
    return { x: first.pos.x, y: first.pos.y };
  }
  if (absF >= last.f) {
    return { x: last.pos.x, y: last.pos.y };
  }

  for (let i = 0; i < sorted.length - 1; i += 1) {
    const k0 = sorted[i];
    const k1 = sorted[i + 1];
    if (!k0 || !k1) continue;
    if (absF >= k0.f && absF <= k1.f) {
      if (k1.f === k0.f) {
        return { x: k1.pos.x, y: k1.pos.y };
      }
      const t = (absF - k0.f) / (k1.f - k0.f);
      return {
        x: k0.pos.x + (k1.pos.x - k0.pos.x) * t,
        y: k0.pos.y + (k1.pos.y - k0.pos.y) * t,
      };
    }
  }

  return { x: last.pos.x, y: last.pos.y };
}

export function toGridPos(pos: ContinuousPos): GridPos {
  return { x: Math.round(pos.x), y: Math.round(pos.y) };
}

// rules.yaml の tag_implications を推移閉包展開し、暗黙タグと既定防御種別を解決する
export function expandDamageTags(
  rawTags: readonly string[],
  rules: RulesFile,
  explicitDefenseKind?: DefenseKind
): { tags: string[]; defenseKind: DefenseKind } {
  const tagSet = new Set<string>(rawTags);
  let impliedDefense: DefenseKind | undefined;

  let changed = true;
  while (changed) {
    changed = false;
    for (const rule of rules.tag_implications) {
      if (tagSet.has(rule.tag)) {
        if (impliedDefense === undefined && rule.default_defense_kind) {
          impliedDefense = rule.default_defense_kind;
        }
        for (const implied of rule.implies) {
          if (!tagSet.has(implied)) {
            tagSet.add(implied);
            changed = true;
          }
        }
      }
    }
  }

  return {
    tags: Array.from(tagSet),
    defenseKind: explicitDefenseKind ?? impliedDefense ?? 'physical',
  };
}

function resolveTargetEnemyIds(
  waveResolution: StageWaveResolution,
  area: AreaSpec,
  affectedTiles: readonly GridPos[],
  targetUnit: string | undefined,
  evalF: number
): string[] {
  const resolvedById = waveResolution.enemyById;

  if (area === 'self') {
    return [];
  }

  if (area === 'target_unit' && targetUnit && resolvedById[targetUnit]) {
    return [targetUnit];
  }

  if (isAreaSpecBoardWide(area)) {
    return waveResolution.enemies
      .filter(
        (re) =>
          re.reachable &&
          evalF >= re.appearF &&
          (re.defeatedF === null || evalF < re.defeatedF)
      )
      .map((re) => re.instanceId);
  }

  const matched = new Set<string>();
  if (targetUnit && resolvedById[targetUnit] && (area === 'tile' || area === 'single')) {
    matched.add(targetUnit);
  }

  for (const re of waveResolution.enemies) {
    if (!re.reachable || evalF < re.appearF) {
      continue;
    }
    if (re.defeatedF !== null && evalF >= re.defeatedF) {
      continue;
    }
    const gridPos = toGridPos(getEnemyPositionAt(re.enemy, evalF, re.path));
    const footprint = getFootprintTiles(gridPos, re.enemy.size, re.enemy.footprint);
    if (tilesOverlap(affectedTiles, footprint)) {
      matched.add(re.instanceId);
    }
  }

  return Array.from(matched);
}

function applyTargetSelectorToEnemyIds(
  targetEnemyIds: string[],
  targetSelector: ActionEventStep['target_selector'],
  waveResolution: StageWaveResolution,
  targetUnit: string | undefined
): string[] {
  if (targetSelector !== 'highest_max_hp_in_area' || targetEnemyIds.length <= 1) {
    return targetEnemyIds;
  }
  const classRank: Record<EnemyInstance['classification'], number> = {
    boss: 3,
    elite: 2,
    normal: 1,
    summon: 0,
  };
  const sortedTargets = [...targetEnemyIds].sort((a, b) => {
    const ea = waveResolution.enemyById[a]?.enemy;
    const eb = waveResolution.enemyById[b]?.enemy;
    const hpA = ea?.stats.hp ?? -1;
    const hpB = eb?.stats.hp ?? -1;
    if (hpA !== hpB) return hpB - hpA;
    const rankA = ea ? classRank[ea.classification] : -1;
    const rankB = eb ? classRank[eb.classification] : -1;
    if (rankA !== rankB) return rankB - rankA;
    if (targetUnit === a) return -1;
    if (targetUnit === b) return 1;
    return a.localeCompare(b);
  });
  return sortedTargets[0] ? [sortedTargets[0]] : [];
}

function getActionForCommand(
  dataset: GameDataset,
  cmd: ChartCommand
): ActionSpec | undefined {
  if (cmd.action_id === 'move') {
    return undefined;
  }
  if (cmd.actor === 'chief') {
    return dataset.chiefPotestas[cmd.action_id]?.action;
  }
  const convict = dataset.convicts[cmd.actor];
  return convict?.actions.find((a) => a.id === cmd.action_id);
}

const MAX_RESOURCE_RESOLUTION_PASSES = 8;

function areStringSetsEqual(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const item of a) {
    if (!b.has(item)) return false;
  }
  return true;
}

// 5層検証済みデータセットと対象チャートIDから、リソース不足不発の因果連鎖を含めて収束解決した15fpsタイムラインを構築する
export function buildTimeline(
  dataset: GameDataset,
  chartId: string,
  locale: Locale = DEFAULT_LOCALE,
  options?: BuildTimelineOptions
): SimulationTimeline {
  const chart = dataset.charts[chartId];
  if (!chart) {
    throw new Error(`Chart '${chartId}' not found in dataset.`);
  }
  const stage = dataset.stages[chart.stage_id];
  if (!stage) {
    throw new Error(`Stage '${chart.stage_id}' not found in dataset.`);
  }
  const roster = resolveChartRoster(dataset, chart);
  if (!roster) {
    throw new Error(`Roster '${chart.roster_id}' not found in dataset.`);
  }

  if (options?.skipResourceFizzle) {
    return buildTimelineSinglePass(
      dataset,
      chart,
      stage,
      roster,
      locale,
      options.blockedCommandIds ?? new Set<string>()
    );
  }

  let blockedCommandIds = new Set<string>(options?.blockedCommandIds ?? []);
  const seenBlockedKeys = new Set<string>();

  let sim = buildTimelineSinglePass(dataset, chart, stage, roster, locale, blockedCommandIds);
  let resAnalysis = computeBattleResources(sim);

  // 通常ケース（不発 0 件）は 1 パスで即終了し無駄な再計算を一切行わない。
  // 不発が発生した場合のみ、不発コマンドの効果（EG 供給・回能バフ・破核報酬・移動等）を除去した状態で
  // 不発集合が変化しなくなるまで安全上限付きで固定点収束させる。
  for (let pass = 0; pass < MAX_RESOURCE_RESOLUTION_PASSES; pass += 1) {
    const nextBlocked = new Set<string>(resAnalysis.rejectedCommands.map((r) => r.commandId));
    if (areStringSetsEqual(blockedCommandIds, nextBlocked)) {
      break;
    }
    const stateKey = Array.from(nextBlocked).sort().join('|');
    if (seenBlockedKeys.has(stateKey)) {
      // 理論上の振動サイクルを検出した場合は単調合併して 1 回だけ確定再構築する
      for (const id of nextBlocked) {
        blockedCommandIds.add(id);
      }
      sim = buildTimelineSinglePass(dataset, chart, stage, roster, locale, blockedCommandIds);
      resAnalysis = computeBattleResources(sim);
      break;
    }
    seenBlockedKeys.add(stateKey);
    blockedCommandIds = nextBlocked;
    sim = buildTimelineSinglePass(dataset, chart, stage, roster, locale, blockedCommandIds);
    resAnalysis = computeBattleResources(sim);
  }

  sim.rejectedCommands = resAnalysis.rejectedCommands;
  sim.resourceAnalysis = resAnalysis;
  return sim;
}

const MAX_AUTO_ATTACK_CONVERGENCE_PASSES = 3;

function buildAutoAttackSpanSignature(
  spans: readonly AutoAttackSpan[],
  castCancels: readonly CastCancelSpan[]
): string {
  const s = spans
    .map(
      (sp) =>
        `${sp.unitId}:${sp.actionId}:${sp.motionId}:${sp.startF}:${sp.guaranteeF}:${sp.actualEndF}:${sp.status}`
    )
    .join(';');
  const c = castCancels
    .map((cc) => `${cc.unitId}:${cc.commandId}:${cc.cancelF}:${cc.savedFrames}`)
    .join(';');
  return `${s}|${c}`;
}

function collectDynamicAutoAttackRelevantBuffKeys(
  sim: SimulationTimeline,
  overrideBuffIdsByUnit: ReadonlyMap<string, ReadonlySet<string>>
): Set<string> {
  const keys = new Set<string>();
  for (const ev of sim.events) {
    if (ev.kind === 'buff_apply') {
      const isAtkSpeed = ev.modifier.bucket === 'atk_speed';
      const hasRangePatch = ev.modifier.attack_range_patch !== undefined;
      let isOverrideBuff = false;
      for (const uid of ev.targetUnitIds) {
        if (overrideBuffIdsByUnit.get(uid)?.has(ev.modifier.id)) {
          isOverrideBuff = true;
          break;
        }
      }
      if (isAtkSpeed || hasRangePatch || isOverrideBuff) {
        keys.add(`ba:${ev.abs_f}:${ev.sourceUnitId}:${ev.modifier.id}:${ev.targetUnitIds.join(',')}`);
      }
    } else if (ev.kind === 'effect_hit' && ev.effect.type === 'buff') {
      const mod = ev.effect.modifier;
      const isAtkSpeed = mod.bucket === 'atk_speed';
      const hasRangePatch = mod.attack_range_patch !== undefined;
      let isOverrideBuff = false;
      for (const ids of overrideBuffIdsByUnit.values()) {
        if (ids.has(mod.id)) {
          isOverrideBuff = true;
          break;
        }
      }
      if (isAtkSpeed || hasRangePatch || isOverrideBuff) {
        keys.add(`eb:${ev.abs_f}:${ev.actor}:${mod.id}:${(ev.resolvedBuffTargetIds ?? []).join(',')}`);
      }
    }
  }
  return keys;
}

function buildTimelineSinglePass(
  dataset: GameDataset,
  chart: ChartFile,
  stage: Stage,
  roster: RosterFile,
  locale: Locale,
  blockedCommandIds: ReadonlySet<string>
): SimulationTimeline {
  if (chart.auto_attack_mode !== 'on') {
    return buildTimelineSinglePassCore(
      dataset,
      chart,
      stage,
      roster,
      locale,
      blockedCommandIds,
      undefined,
      false
    );
  }

  // auto_attack_mode: 'on' 時は、まずベースイベント列（有効移動・必殺・バフ・敵生存等）を解決し、
  // 純粋 AA 状態機械（simulateAutoAttacks）が生成した自動 AA イベントをメインイベントループへ統合する。
  // これにより AA 経由のバフ（例: ビアンカ P2【ズーム】）・マーク・on_normal_attack 刻印・HP トラッカーが完全連動する。
  const baseSim = buildTimelineSinglePassCore(
    dataset,
    chart,
    stage,
    roster,
    locale,
    blockedCommandIds,
    undefined,
    true
  );

  const overrideBuffIdsByUnit = new Map<string, Set<string>>();
  for (const entry of roster.entries) {
    const conv = dataset.convicts[entry.convict_id];
    const ids = new Set<string>();
    for (const ov of conv?.auto_attack?.overrides ?? []) {
      ids.add(ov.required_self_buff_id);
    }
    if (ids.size > 0) {
      overrideBuffIdsByUnit.set(entry.convict_id, ids);
    }
  }

  let aaRes = simulateAutoAttacks(baseSim, { locale });
  let prevSig = buildAutoAttackSpanSignature(aaRes.autoAttackSpans, aaRes.castCancelSpans);
  const baseRelevantBuffs = collectDynamicAutoAttackRelevantBuffKeys(
    baseSim,
    overrideBuffIdsByUnit
  );

  let finalSim = buildTimelineSinglePassCore(
    dataset,
    chart,
    stage,
    roster,
    locale,
    blockedCommandIds,
    aaRes.generatedEvents,
    true
  );

  // on_normal_attack 刻印等で新たに atk_speed / attack_range_patch / override バフが追加された場合のみ追加収束
  for (let pass = 1; pass < MAX_AUTO_ATTACK_CONVERGENCE_PASSES; pass += 1) {
    const nextRelevantBuffs = collectDynamicAutoAttackRelevantBuffKeys(
      finalSim,
      overrideBuffIdsByUnit
    );
    if (areStringSetsEqual(baseRelevantBuffs, nextRelevantBuffs)) {
      break;
    }
    const nextAaRes = simulateAutoAttacks(finalSim, { locale });
    const nextSig = buildAutoAttackSpanSignature(
      nextAaRes.autoAttackSpans,
      nextAaRes.castCancelSpans
    );
    if (nextSig === prevSig) {
      aaRes = nextAaRes;
      break;
    }
    aaRes = nextAaRes;
    prevSig = nextSig;
    finalSim = buildTimelineSinglePassCore(
      dataset,
      chart,
      stage,
      roster,
      locale,
      blockedCommandIds,
      aaRes.generatedEvents,
      true
    );
  }

  finalSim.autoAttackSpans = aaRes.autoAttackSpans;
  finalSim.castCancelSpans = aaRes.castCancelSpans;

  if (hasHpTrackerMechanics(dataset, roster)) {
    const hpSim = simulateBattleHpAndOverflow(finalSim, { locale });
    if (hpSim.generatedEvents.length > 0) {
      finalSim.events = [...finalSim.events, ...hpSim.generatedEvents].sort(compareEventOrder);
    }
    finalSim.hpSimulation = hpSim;
  }

  return finalSim;
}

function buildTimelineSinglePassCore(
  dataset: GameDataset,
  chart: ChartFile,
  stage: Stage,
  roster: RosterFile,
  locale: Locale,
  blockedCommandIds: ReadonlySet<string>,
  injectedAutoAttackEvents?: readonly TimelineEvent[],
  skipHpTracker = false
): SimulationTimeline {

  const rosterMap = new Map<string, RosterEntry>();
  for (const entry of roster.entries) {
    rosterMap.set(entry.convict_id, entry);
  }

  const sortedCommands = chart.commands
    .map((cmd, idx) => ({ cmd, idx }))
    .sort((a, b) => {
      if (a.cmd.input_f !== b.cmd.input_f) return a.cmd.input_f - b.cmd.input_f;
      if (a.cmd.sub_f !== b.cmd.sub_f) return a.cmd.sub_f - b.cmd.sub_f;
      return a.idx - b.idx;
    })
    .map((item) => item.cmd);

  let nextSeqOrder = 0;
  let nextEventId = 1;
  const allocSeq = (): number => {
    const val = nextSeqOrder;
    nextSeqOrder += 1;
    return val;
  };
  const allocId = (prefix: string): string => {
    const id = `${prefix}_${nextEventId}`;
    nextEventId += 1;
    return id;
  };

  type InternalDotTickItem = EventOrderKey & {
    kind: '__periodic_dot_tick';
    sessionKey: string;
    sessionSeq: number;
  };
  type InternalMobileTokenTransferItem = EventOrderKey & {
    kind: '__mobile_token_transfer';
    tokenStateKey: string;
    targetUnitId: string;
    commandId: string;
    actionId: string;
    castAbsF: number;
    castSubF: number;
  };
  type InternalStateMarkerGrantItem = EventOrderKey & {
    kind: '__state_marker_grant';
    markerStateKey: string;
    targetUnitId?: string;
    targetPos?: GridPos;
    excludeSelf: boolean;
    commandId: string;
    actionId: string;
    castAbsF: number;
    castSubF: number;
  };
  type InternalStateMarkerMassPromoteItem = EventOrderKey & {
    kind: '__state_marker_mass_promote';
    markerStateKey: string;
    massSpec: StateMarkerMassPromoteAction;
    commandId: string;
    actionId: string;
    castAbsF: number;
    castSubF: number;
  };
  type InternalStateMarkerMassClearItem = EventOrderKey & {
    kind: '__state_marker_mass_clear';
    markerStateKey: string;
    massPromoteSeq: number;
  };
  type InternalEnemySummonExpireItem = EventOrderKey & {
    kind: '__enemy_summon_expire';
    summonInstanceId: string;
    reason?: 'expired' | 'stack_zero';
  };
  type InternalAllySummonSpawnItem = EventOrderKey & {
    kind: '__ally_summon_spawn';
    sourceUnitId: string;
    summonId: string;
    label: LocalizedText;
    pos: GridPos;
    durationF: number;
    maxActive: number;
    movable: boolean;
    commandId?: string;
    actionId?: string;
    triggerSpecId?: string;
  };
  type InternalAllySummonMoveItem = EventOrderKey & {
    kind: '__ally_summon_move';
    command: ChartCommand;
    summonId: string;
  };
  type InternalAllySummonExpireItem = EventOrderKey & {
    kind: '__ally_summon_expire';
    summonInstanceId: string;
  };
  type InternalSummonCoCastItem = EventOrderKey & {
    kind: '__summon_co_cast';
    actor: string;
    command: ChartCommand;
    action: ActionSpec;
    effectiveActionId: string;
    coCast: SummonCoCastSpec;
    castBaseF: number;
    firstBaseHitF: number;
    casterPos: GridPos;
    targetPos: GridPos;
  };
  type InternalPeriodicMarkConsumeItem = EventOrderKey & {
    kind: '__periodic_mark_consume';
    consumerKey: string;
    sessionSeq: number;
    tickIndex: number;
  };
  type InternalFollowUpTriggerItem = EventOrderKey & {
    kind: '__mark_reaction_followup';
    ownerUnitId: string;
    reaction: MarkConsumeReactionSpec;
    commandId: string;
    triggerActionId: string;
    castAbsF: number;
    castSubF: number;
    consumedEnemyId?: string;
    originSummonInstanceId?: string;
  };
  type PendingQueueItem =
    | TimelineEvent
    | InternalDotTickItem
    | InternalMobileTokenTransferItem
    | InternalStateMarkerGrantItem
    | InternalStateMarkerMassPromoteItem
    | InternalStateMarkerMassClearItem
    | InternalEnemySummonExpireItem
    | InternalAllySummonSpawnItem
    | InternalAllySummonMoveItem
    | InternalAllySummonExpireItem
    | InternalSummonCoCastItem
    | InternalPeriodicMarkConsumeItem
    | InternalFollowUpTriggerItem;

  const pendingQueue: PendingQueueItem[] = [];
  const skippedSteps: SkippedStepRecord[] = [];
  const cancelledCasts: CastCancellationRecord[] = [];
  const summonOnAllyTileWarnings: SummonOnAllyTileWarning[] = [];
  const waveResolution = resolveStageWaves(stage, chart);

  // 0. 明示 Wave 定義ありの場合、到達済み各 Wave の開始イベントをスケジュール（既存無定義ステージへは一切非挿入）
  if (waveResolution.hasExplicitWaves) {
    for (let wIdx = 0; wIdx < waveResolution.waves.length; wIdx += 1) {
      const wave = waveResolution.waves[wIdx];
      if (!wave || wave.startF === null) continue;
      const prevWave = wIdx > 0 ? waveResolution.waves[wIdx - 1] : undefined;
      pendingQueue.push({
        id: allocId('wave'),
        kind: 'wave_start',
        waveId: wave.id,
        waveOrder: wave.order,
        waveName: wave.name,
        advanceReasonFromPrev: prevWave?.advanceReason,
        cumulativeLossF: wave.cumulativeLossF ?? 0,
        abs_f: wave.startF,
        sub_f: 0,
        priority: 4,
        seqOrder: allocSeq(),
      });
    }
  }

  // 0.5. ステージ効果・選択バフ・刻印開幕／静的効果・味方パッシブによる移動回数回復イベントをスケジュール
  const selectedStageBuffSet = new Set<string>(chart.selected_buffs);
  const MAX_STAGE_PERIODIC_MOVE_TICKS = 500;

  const scheduleModifierMoveRecovery = (
    mod: ModifierSpec,
    sourceType: 'stage_buff' | 'convict' | 'buff' | 'crimebrand' | 'chief',
    startF: number,
    startSubF: number,
    endF: number | null,
    priority: number,
    meta: {
      sourceUnitId?: string;
      crimebrandId?: string;
      commandId?: string;
      actionId?: string;
      enqueueFn: (ev: TimelineEvent) => void;
    }
  ): void => {
    const gain = mod.move_count_gain;
    if (gain === undefined || gain <= 0) {
      return;
    }
    const allowOverflow = Boolean(mod.allow_move_overflow);
    const intervalF = mod.move_count_gain_interval_f;
    if (intervalF !== undefined && intervalF > 0) {
      const limitF = Math.min(stage.time_limit_f, endF ?? stage.time_limit_f);
      let tickCount = 0;
      for (
        let t = startF + intervalF;
        t <= limitF && tickCount < MAX_STAGE_PERIODIC_MOVE_TICKS;
        t += intervalF
      ) {
        tickCount += 1;
        meta.enqueueFn({
          id: allocId('mv_gain'),
          kind: 'move_count_gain',
          sourceType,
          sourceId: mod.id,
          sourceUnitId: meta.sourceUnitId,
          crimebrandId: meta.crimebrandId,
          commandId: meta.commandId,
          actionId: meta.actionId,
          amount: gain,
          allowOverflow,
          label: mod.label,
          abs_f: t,
          sub_f: 0,
          priority: 5,
          seqOrder: allocSeq(),
        });
      }
      return;
    }
    meta.enqueueFn({
      id: allocId('mv_gain'),
      kind: 'move_count_gain',
      sourceType,
      sourceId: mod.id,
      sourceUnitId: meta.sourceUnitId,
      crimebrandId: meta.crimebrandId,
      commandId: meta.commandId,
      actionId: meta.actionId,
      amount: gain,
      allowOverflow,
      label: mod.label,
      abs_f: startF,
      sub_f: startSubF,
      priority,
      seqOrder: allocSeq(),
    });
  };

  const activeStageMoveRecoverySpecs = (stage.move_recovery_events ?? []).filter(
    (spec) => !spec.requires_stage_buff_id || selectedStageBuffSet.has(spec.requires_stage_buff_id)
  );
  for (const spec of activeStageMoveRecoverySpecs) {
    if (spec.trigger === 'at_frame' && spec.at_f !== undefined) {
      pendingQueue.push({
        id: allocId('mv_gain'),
        kind: 'move_count_gain',
        sourceType: 'stage',
        sourceId: spec.id,
        amount: spec.amount,
        allowOverflow: spec.allow_move_overflow,
        label: spec.label,
        abs_f: spec.at_f + spec.delay_f,
        sub_f: 0,
        priority: 5,
        seqOrder: allocSeq(),
      });
    } else if (spec.trigger === 'periodic' && spec.interval_f !== undefined && spec.interval_f > 0) {
      const firstF = spec.start_f ?? spec.interval_f;
      const cap = spec.max_triggers ?? MAX_STAGE_PERIODIC_MOVE_TICKS;
      let count = 0;
      for (
        let t = firstF;
        t <= stage.time_limit_f && count < cap && count < MAX_STAGE_PERIODIC_MOVE_TICKS;
        t += spec.interval_f
      ) {
        count += 1;
        pendingQueue.push({
          id: allocId('mv_gain'),
          kind: 'move_count_gain',
          sourceType: 'stage',
          sourceId: spec.id,
          amount: spec.amount,
          allowOverflow: spec.allow_move_overflow,
          label: spec.label,
          abs_f: t + spec.delay_f,
          sub_f: 0,
          priority: 5,
          seqOrder: allocSeq(),
        });
      }
    } else if (spec.trigger === 'on_wave_start') {
      let triggered = 0;
      let lastTriggerF = -Infinity;
      const cap = spec.max_triggers ?? MAX_STAGE_PERIODIC_MOVE_TICKS;
      for (const wave of waveResolution.waves) {
        if (wave.startF === null) continue;
        if (spec.wave_id !== undefined && wave.id !== spec.wave_id) continue;
        if (triggered >= cap) break;
        if (spec.cooldown_f > 0 && wave.startF - lastTriggerF < spec.cooldown_f) continue;
        triggered += 1;
        lastTriggerF = wave.startF;
        pendingQueue.push({
          id: allocId('mv_gain'),
          kind: 'move_count_gain',
          sourceType: 'stage',
          sourceId: spec.id,
          amount: spec.amount,
          allowOverflow: spec.allow_move_overflow,
          label: spec.label,
          abs_f: wave.startF + spec.delay_f,
          sub_f: 0,
          priority: 5,
          seqOrder: allocSeq(),
        });
      }
    }
  }

  for (const buffId of chart.selected_buffs) {
    const stageMod = stage.stage_modifiers.find((m) => m.id === buffId);
    if (!stageMod || !stageMod.move_count_gain) continue;
    scheduleModifierMoveRecovery(stageMod, 'stage_buff', 0, 0, null, 5, {
      enqueueFn: (ev) => pendingQueue.push(ev),
    });
  }

  // 1. 敵の出現・索敵解禁・コア露出・撃破退場イベントをスケジュール（未到達 Wave の敵は出現させない）
  for (const resolvedEnemy of waveResolution.enemies) {
    if (!resolvedEnemy.reachable) {
      continue;
    }
    const enemy = resolvedEnemy.enemy;
    pendingQueue.push({
      id: allocId('appear'),
      kind: 'enemy_appear',
      enemyId: enemy.instance_id,
      abs_f: resolvedEnemy.appearF,
      sub_f: 0,
      priority: 5,
      seqOrder: allocSeq(),
    });
    pendingQueue.push({
      id: allocId('targetable'),
      kind: 'enemy_targetable',
      enemyId: enemy.instance_id,
      abs_f: resolvedEnemy.targetableF,
      sub_f: 0,
      priority: 6,
      seqOrder: allocSeq(),
    });

    if (enemy.core_spec.has_core) {
      for (const expose of resolvedEnemy.exposeEvents) {
        if (expose.absF !== undefined) {
          if (resolvedEnemy.defeatedF !== null && expose.absF >= resolvedEnemy.defeatedF) {
            continue;
          }
          pendingQueue.push({
            id: allocId('expose'),
            kind: 'core_expose',
            enemyId: enemy.instance_id,
            count: expose.count,
            note: expose.note,
            abs_f: expose.absF,
            sub_f: 0,
            priority: 8,
            seqOrder: allocSeq(),
          });
        }
      }
    }

    if (resolvedEnemy.defeatedF !== null) {
      pendingQueue.push({
        id: allocId('defeat'),
        kind: 'enemy_defeat',
        enemyId: enemy.instance_id,
        waveId: resolvedEnemy.waveId,
        abs_f: resolvedEnemy.defeatedF,
        sub_f: 0,
        priority: 8,
        seqOrder: allocSeq(),
      });
    }
  }

  // 2. 登場時（on_enter）時限刻印バフ（例: 奏鳴鐘塔 450F）の開始を 0F でスケジュール
  // 2a. 開幕召喚ロック窓（opening_summon_guard）のキャンセル判定（例: L.L. 10F 以内の移動で【タマちゃん】消滅、11F 以降維持）
  const cancelledOpeningSummons: OpeningSummonCancellation[] = [];
  const cancelledSummonIdsByUnit = new Map<string, Set<string>>();
  const suppressedTokenIdsByUnit = new Map<string, Set<string>>();
  const suppressedModifierIdsByUnit = new Map<string, Set<string>>();
  for (const entry of roster.entries) {
    const uid = entry.convict_id;
    const convict = dataset.convicts[uid];
    const guard = convict?.opening_summon_guard;
    if (!guard) continue;
    const cancelMove = sortedCommands.find(
      (cmd) =>
        cmd.actor === uid &&
        !cmd.summon_id &&
        cmd.action_id === 'move' &&
        cmd.input_f <= guard.cancel_until_f &&
        !blockedCommandIds.has(cmd.id)
    );
    if (!cancelMove) continue;
    const suppressedTokens = new Set<string>(guard.suppressed_token_ids ?? []);
    for (const tok of convict.mobile_tokens ?? []) {
      if (tok.opening_summon_id === guard.summon_id) {
        suppressedTokens.add(tok.id);
      }
    }
    const suppressedMods = new Set<string>(guard.suppressed_modifier_ids ?? []);
    cancelledOpeningSummons.push({
      unitId: uid,
      summonId: guard.summon_id,
      summonName: guard.summon_name,
      cancelUntilF: guard.cancel_until_f,
      cancelledAtF: cancelMove.input_f,
      cancelledAtSubF: cancelMove.sub_f,
      commandId: cancelMove.id,
      disablesOverflowCollector: guard.disables_overflow_collector,
      suppressedTokenIds: Array.from(suppressedTokens),
      suppressedModifierIds: Array.from(suppressedMods),
    });
    const sumSet = cancelledSummonIdsByUnit.get(uid) ?? new Set<string>();
    sumSet.add(guard.summon_id);
    cancelledSummonIdsByUnit.set(uid, sumSet);
    suppressedTokenIdsByUnit.set(uid, suppressedTokens);
    suppressedModifierIdsByUnit.set(uid, suppressedMods);
  }

  // 2b. 単一移動トークン型バフ（mobile_tokens、例: L.L.【タマちゃん】）の初期化と 0F 初期所持付与
  interface MobileTokenRuntimeState {
    key: string;
    ownerUnitId: string;
    token: MobileTokenSpec;
    rosterEntry: RosterEntry;
    currentBearer: string | null;
  }
  const mobileTokenStates = new Map<string, MobileTokenRuntimeState>();
  const mobileTokensByOwner = new Map<string, MobileTokenRuntimeState[]>();
  for (const entry of roster.entries) {
    const uid = entry.convict_id;
    const convict = dataset.convicts[uid];
    if (!convict || !convict.mobile_tokens || convict.mobile_tokens.length === 0) continue;
    const suppressedTokens = suppressedTokenIdsByUnit.get(uid);
    const suppressedMods = suppressedModifierIdsByUnit.get(uid);
    const cancelledSummons = cancelledSummonIdsByUnit.get(uid);
    for (const tok of convict.mobile_tokens) {
      if (!checkRequires(tok.requires, entry).satisfied) continue;
      if (suppressedTokens?.has(tok.id)) continue;
      if (tok.opening_summon_id && cancelledSummons?.has(tok.opening_summon_id)) continue;
      const key = `${uid}:${tok.id}`;
      const initBearer = tok.initial_bearer === 'self' ? uid : null;
      const rt: MobileTokenRuntimeState = {
        key,
        ownerUnitId: uid,
        token: tok,
        rosterEntry: entry,
        currentBearer: initBearer,
      };
      mobileTokenStates.set(key, rt);
      const list = mobileTokensByOwner.get(uid) ?? [];
      list.push(rt);
      mobileTokensByOwner.set(uid, list);
      if (initBearer !== null) {
        for (const modEntry of tok.modifiers) {
          if (suppressedMods?.has(modEntry.modifier.id)) continue;
          if (!checkRequires(modEntry.modifier.requires, entry).satisfied) continue;
          pendingQueue.push({
            id: allocId('tok_init'),
            kind: 'buff_apply',
            sourceUnitId: uid,
            sourceType: modEntry.modifier.source_type ?? 'convict',
            targetScope: 'ally',
            targetUnitIds: [initBearer],
            modifier: modEntry.modifier,
            expiresAtF: null,
            transferTargetUnitId:
              modEntry.modifier.stat_transfer?.source === 'caster' ? uid : undefined,
            mobileTokenId: tok.id,
            isTokenLinger: false,
            abs_f: 0,
            sub_f: 0,
            priority: 5,
            seqOrder: allocSeq(),
          });
        }
      }
    }
  }

  // 2c. 複数所持上限付き永続状態マーカー（state_markers、例: イェレナ【雨滴】／【活性化】／専属【解放】）の初期化＆開幕自動付与
  interface StateMarkerRuntimeState {
    key: string;
    ownerUnitId: string;
    marker: StateMarkerSpec;
    rosterEntry: RosterEntry;
    maxBearers: number;
    /** 挿入順（最古が先頭）の現在保持者 ID 配列 */
    bearers: string[];
    /** 保持者ごとの昇格失効フレーム（null は未昇格） */
    promotedUntilByBearer: Map<string, number>;
    /** 一括昇格（専属【解放】等）の有効終了フレーム（null は非発動） */
    massPromoteUntilF: number | null;
    massPromoteAutoGrant: boolean;
    massPromoteSeq: number;
  }
  const stateMarkerStates = new Map<string, StateMarkerRuntimeState>();
  const stateMarkersByOwner = new Map<string, StateMarkerRuntimeState[]>();

  const pushMarkerEvent = (
    targetQueue: PendingQueueItem[],
    item: PendingQueueItem,
    useInsertSorted?: (ev: PendingQueueItem) => void
  ): void => {
    if (useInsertSorted) {
      useInsertSorted(item);
    } else {
      targetQueue.push(item);
    }
  };

  const removeStateMarkerFromBearer = (
    rt: StateMarkerRuntimeState,
    bearerId: string,
    absF: number,
    subF: number,
    priority: number,
    useInsertSorted?: (ev: PendingQueueItem) => void
  ): void => {
    const idx = rt.bearers.indexOf(bearerId);
    if (idx < 0) return;
    rt.bearers.splice(idx, 1);
    rt.promotedUntilByBearer.delete(bearerId);

    // マーカー本体・昇格バフ・P2 閾値スタックバフを一括解除
    for (const mod of rt.marker.modifiers) {
      pushMarkerEvent(
        pendingQueue,
        {
          id: allocId('mk_rem'),
          kind: 'buff_expire',
          sourceUnitId: rt.ownerUnitId,
          modifierId: mod.id,
          targetUnitId: bearerId,
          isEnemyDebuff: false,
          force: true,
          stateMarkerId: rt.marker.id,
          isMarkerPromoted: false,
          abs_f: absF,
          sub_f: subF,
          priority,
          seqOrder: allocSeq(),
        },
        useInsertSorted
      );
    }
    if (rt.marker.promote) {
      for (const mod of rt.marker.promote.modifiers) {
        pushMarkerEvent(
          pendingQueue,
          {
            id: allocId('mk_prom_rem'),
            kind: 'buff_expire',
            sourceUnitId: rt.ownerUnitId,
            modifierId: mod.id,
            targetUnitId: bearerId,
            isEnemyDebuff: false,
            force: true,
            stateMarkerId: rt.marker.id,
            isMarkerPromoted: true,
            abs_f: absF,
            sub_f: subF,
            priority,
            seqOrder: allocSeq(),
          },
          useInsertSorted
        );
      }
    }
    if (rt.marker.hp_drain_trigger?.bearer_stack_modifier) {
      pushMarkerEvent(
        pendingQueue,
        {
          id: allocId('mk_drain_rem'),
          kind: 'buff_expire',
          sourceUnitId: rt.ownerUnitId,
          modifierId: rt.marker.hp_drain_trigger.bearer_stack_modifier.id,
          targetUnitId: bearerId,
          isEnemyDebuff: false,
          force: true,
          stateMarkerId: rt.marker.id,
          isMarkerDrainTrigger: true,
          abs_f: absF,
          sub_f: subF,
          priority,
          seqOrder: allocSeq(),
        },
        useInsertSorted
      );
    }
  };

  const promoteStateMarkerBearer = (
    rt: StateMarkerRuntimeState,
    bearerId: string,
    absF: number,
    subF: number,
    expF: number,
    meta: { commandId?: string; actionId?: string; castAbsF?: number; castSubF?: number; priority: number },
    useInsertSorted?: (ev: PendingQueueItem) => void
  ): void => {
    const promote = rt.marker.promote;
    if (!promote) return;
    const prevExp = rt.promotedUntilByBearer.get(bearerId) ?? 0;
    const effectiveExpF = promote.refresh_on_reapply ? Math.max(prevExp, expF) : (prevExp > absF ? prevExp : expF);
    rt.promotedUntilByBearer.set(bearerId, effectiveExpF);

    for (const mod of promote.modifiers) {
      if (!checkRequires(mod.requires, rt.rosterEntry).satisfied) continue;
      // 3枷等の昇格終了後永続化フラグを持つ溢れ回復変換バフはマーカー消去まで expiresAtF: null を維持
      const persistsUntilMarkerRemoved =
        mod.overflow_heal_persist_min_shackle !== undefined &&
        rt.rosterEntry.shackle >= mod.overflow_heal_persist_min_shackle;
      const modExpF = persistsUntilMarkerRemoved ? null : effectiveExpF;
      pushMarkerEvent(
        pendingQueue,
        {
          id: allocId('mk_prom'),
          kind: 'buff_apply',
          commandId: meta.commandId,
          actionId: meta.actionId,
          castAbsF: meta.castAbsF,
          castSubF: meta.castSubF,
          sourceUnitId: rt.ownerUnitId,
          sourceType: mod.source_type ?? 'convict',
          targetScope: 'ally',
          targetUnitIds: [bearerId],
          modifier: mod,
          expiresAtF: modExpF,
          transferTargetUnitId: mod.stat_transfer?.source === 'caster' ? rt.ownerUnitId : undefined,
          stateMarkerId: rt.marker.id,
          isMarkerPromoted: true,
          abs_f: absF,
          sub_f: subF,
          priority: meta.priority,
          seqOrder: allocSeq(),
        },
        useInsertSorted
      );
      if (modExpF !== null) {
        pushMarkerEvent(
          pendingQueue,
          {
            id: allocId('mk_prom_exp'),
            kind: 'buff_expire',
            sourceUnitId: rt.ownerUnitId,
            modifierId: mod.id,
            targetUnitId: bearerId,
            isEnemyDebuff: false,
            force: false,
            stateMarkerId: rt.marker.id,
            isMarkerPromoted: true,
            abs_f: modExpF,
            sub_f: 0,
            priority: 9,
            seqOrder: allocSeq(),
          },
          useInsertSorted
        );
      }
    }
  };

  const grantStateMarkerToBearer = (
    rt: StateMarkerRuntimeState,
    bearerId: string,
    absF: number,
    subF: number,
    meta: { commandId?: string; actionId?: string; castAbsF?: number; castSubF?: number; priority: number },
    useInsertSorted?: (ev: PendingQueueItem) => void
  ): void => {
    const alreadyBearing = rt.bearers.includes(bearerId);
    if (alreadyBearing) {
      if (rt.marker.promote) {
        let expF = absF + rt.marker.promote.duration_f;
        if (rt.massPromoteUntilF !== null && absF < rt.massPromoteUntilF) {
          expF = Math.max(expF, rt.massPromoteUntilF);
        }
        promoteStateMarkerBearer(rt, bearerId, absF, subF, expF, meta, useInsertSorted);
      }
      return;
    }

    if (rt.bearers.length >= rt.maxBearers) {
      if (rt.marker.overflow === 'reject') {
        return;
      }
      const oldestBearer = rt.bearers[0];
      if (oldestBearer !== undefined) {
        removeStateMarkerFromBearer(rt, oldestBearer, absF, subF, Math.max(1, meta.priority - 1), useInsertSorted);
      }
    }

    rt.bearers.push(bearerId);
    for (const mod of rt.marker.modifiers) {
      if (!checkRequires(mod.requires, rt.rosterEntry).satisfied) continue;
      pushMarkerEvent(
        pendingQueue,
        {
          id: allocId('mk_grant'),
          kind: 'buff_apply',
          commandId: meta.commandId,
          actionId: meta.actionId,
          castAbsF: meta.castAbsF,
          castSubF: meta.castSubF,
          sourceUnitId: rt.ownerUnitId,
          sourceType: mod.source_type ?? 'convict',
          targetScope: 'ally',
          targetUnitIds: [bearerId],
          modifier: mod,
          expiresAtF: null,
          transferTargetUnitId: mod.stat_transfer?.source === 'caster' ? rt.ownerUnitId : undefined,
          stateMarkerId: rt.marker.id,
          isMarkerPromoted: false,
          abs_f: absF,
          sub_f: subF,
          priority: meta.priority,
          seqOrder: allocSeq(),
        },
        useInsertSorted
      );
    }

    // 専属【解放】等の期間中であれば、新規付与された保持者も即座に自動昇格
    if (
      rt.massPromoteUntilF !== null &&
      absF < rt.massPromoteUntilF &&
      rt.massPromoteAutoGrant &&
      rt.marker.promote
    ) {
      const expF = Math.max(absF + rt.marker.promote.duration_f, rt.massPromoteUntilF);
      promoteStateMarkerBearer(rt, bearerId, absF, subF, expF, meta, useInsertSorted);
    }
  };

  for (const entry of roster.entries) {
    const uid = entry.convict_id;
    const convict = dataset.convicts[uid];
    if (!convict || !convict.state_markers || convict.state_markers.length === 0) continue;
    for (const mk of convict.state_markers) {
      if (!checkRequires(mk.requires, entry).satisfied) continue;
      const key = `${uid}:${mk.id}`;
      const maxBearers = resolveEffectiveStateMarkerMaxBearers(mk, entry.shackle);
      const rt: StateMarkerRuntimeState = {
        key,
        ownerUnitId: uid,
        marker: mk,
        rosterEntry: entry,
        maxBearers,
        bearers: [],
        promotedUntilByBearer: new Map(),
        massPromoteUntilF: null,
        massPromoteAutoGrant: false,
        massPromoteSeq: 0,
      };
      stateMarkerStates.set(key, rt);
      const list = stateMarkersByOwner.get(uid) ?? [];
      list.push(rt);
      stateMarkersByOwner.set(uid, list);

      // 0F 開幕隣接自動付与（例: イェレナ 1 枷の正面／両側最高 ATK 味方へ自動付与）
      if (mk.opening_auto_grant && checkRequires(mk.opening_auto_grant.requires, entry).satisfied) {
        const casterInitPos = chart.initial_positions[uid];
        if (casterInitPos) {
          let bestAllyId: string | null = null;
          let bestAtk = -1;
          for (const allyEntry of roster.entries) {
            const allyId = allyEntry.convict_id;
            if (mk.opening_auto_grant.exclude_self && allyId === uid) continue;
            const allyPos = chart.initial_positions[allyId];
            if (!allyPos) continue;
            const isAdjacent = mk.opening_auto_grant.relative_offsets.some(
              (off) => allyPos.x === casterInitPos.x + off.dx && allyPos.y === casterInitPos.y + off.dy
            );
            if (!isAdjacent) continue;
            const allyConvict = dataset.convicts[allyId];
            const allyStats = resolveConvictEffectiveBaseStats(allyConvict, allyEntry);
            const atk = allyStats?.base.atk ?? allyConvict?.base_stats_lv90?.atk ?? 0;
            if (atk > bestAtk) {
              bestAtk = atk;
              bestAllyId = allyId;
            }
          }
          if (bestAllyId !== null) {
            grantStateMarkerToBearer(rt, bestAllyId, 0, 0, { priority: 5 });
          } else if (mk.opening_auto_grant.fallback_to_self) {
            grantStateMarkerToBearer(rt, uid, 0, 0, { priority: 5 });
          }
        }
      }
    }
  }

  //    unique_in_team: true の刻印は対象ユニットごとに 1 回のみ適用し二重加算を防ぐ
  const appliedUniqueEnterTargets = new Set<string>();
  for (const entry of roster.entries) {
    for (const cbId of entry.crimebrands) {
      const cb = dataset.crimebrands[cbId];
      if (!cb || !cb.triggers.includes('on_enter')) {
        continue;
      }
      const cbDefaultScope = cb.scope ?? 'self';
      const newlyCoveredTargets = new Set<string>();
      for (const mod of cb.modifiers) {
        const reqCheck = checkRequires(mod.requires, entry);
        if (!reqCheck.satisfied) {
          continue;
        }
        const effectiveScope =
          mod.scope === 'self' && cbDefaultScope !== 'self' ? cbDefaultScope : mod.scope;
        const duration = mod.duration_f;
        const expiresAtF =
          duration !== undefined && duration < PERMANENT_DURATION_F ? duration : null;
        const rawTargetUnitIds =
          effectiveScope === 'team'
            ? roster.entries.map((r) => r.convict_id)
            : effectiveScope === 'other_allies'
              ? roster.entries
                  .filter((r) => r.convict_id !== entry.convict_id)
                  .map((r) => r.convict_id)
              : [entry.convict_id];
        const targetUnitIds = cb.unique_in_team
          ? rawTargetUnitIds.filter((tid) => !appliedUniqueEnterTargets.has(`${cb.id}:${tid}`))
          : rawTargetUnitIds;
        if (targetUnitIds.length === 0) {
          continue;
        }
        if (cb.unique_in_team) {
          for (const tid of targetUnitIds) {
            newlyCoveredTargets.add(tid);
          }
        }
        pendingQueue.push({
          id: allocId('cb_enter'),
          kind: 'buff_apply',
          sourceUnitId: entry.convict_id,
          sourceType: 'crimebrand',
          crimebrandId: cb.id,
          uniqueGroupKey: cb.unique_in_team ? cb.id : undefined,
          targetScope: effectiveScope,
          targetUnitIds,
          modifier: mod,
          expiresAtF,
          abs_f: 0,
          sub_f: 0,
          priority: 5,
          seqOrder: allocSeq(),
        });
      }
      if (cb.unique_in_team) {
        for (const tid of newlyCoveredTargets) {
          appliedUniqueEnterTargets.add(`${cb.id}:${tid}`);
        }
      }
    }
  }

  // 3. 味方位置を追跡しながらコマンドと各ステップの着弾効果を展開
  const resolvedReforgeByUnit = new Map<string, ResolvedUnitReforge>();
  for (const rEntry of roster.entries) {
    resolvedReforgeByUnit.set(
      rEntry.convict_id,
      resolveUnitReforge(
        dataset.convicts[rEntry.convict_id],
        rEntry,
        dataset.reforgeExAnchors
      )
    );
  }
  const appliedUniqueOpeningMoveCbIds = new Set<string>();
  for (const rEntry of roster.entries) {
    const convict = dataset.convicts[rEntry.convict_id];
    if (convict) {
      const reforgeMods = resolvedReforgeByUnit.get(rEntry.convict_id)?.modifiers ?? [];
      for (const passive of [...convict.passives, ...reforgeMods]) {
        if (!passive.move_count_gain) continue;
        if (passive.source_type === 'ecb' && rEntry.ecb_level <= 0) continue;
        if (!checkRequires(passive.requires, rEntry).satisfied) continue;
        scheduleModifierMoveRecovery(passive, 'convict', 0, 0, null, 5, {
          sourceUnitId: rEntry.convict_id,
          enqueueFn: (ev) => pendingQueue.push(ev),
        });
      }
    }
    for (const cbId of rEntry.crimebrands) {
      const cb = dataset.crimebrands[cbId];
      if (!cb) continue;
      if (cb.opening_move_count_gain && cb.opening_move_count_gain > 0) {
        if (!cb.unique_in_team || !appliedUniqueOpeningMoveCbIds.has(cb.id)) {
          if (cb.unique_in_team) appliedUniqueOpeningMoveCbIds.add(cb.id);
          pendingQueue.push({
            id: allocId('mv_gain'),
            kind: 'move_count_gain',
            sourceType: 'crimebrand',
            sourceId: `${cb.id}:opening`,
            sourceUnitId: rEntry.convict_id,
            crimebrandId: cb.id,
            amount: cb.opening_move_count_gain,
            allowOverflow: Boolean(cb.allow_move_overflow),
            label: cb.name,
            abs_f: 0,
            sub_f: 0,
            priority: 5,
            seqOrder: allocSeq(),
          });
        }
      }
      for (const cbMod of cb.modifiers) {
        if (!cbMod.move_count_gain) continue;
        if (!checkRequires(cbMod.requires, rEntry).satisfied) continue;
        const uniqueKey = `${cb.id}:${cbMod.id}`;
        if (cb.unique_in_team && appliedUniqueOpeningMoveCbIds.has(uniqueKey)) continue;
        if (cb.unique_in_team) appliedUniqueOpeningMoveCbIds.add(uniqueKey);
        scheduleModifierMoveRecovery(cbMod, 'crimebrand', 0, 0, null, 5, {
          sourceUnitId: rEntry.convict_id,
          crimebrandId: cb.id,
          enqueueFn: (ev) => pendingQueue.push(ev),
        });
      }
    }
  }
  const normalAttackReplaceWindows = new Map<
    string,
    Array<{ startF: number; endF: number; replacementActionId: string }>
  >();
  const allyPosMap = new Map<string, GridPos>();
  for (const [unitId, pos] of Object.entries(chart.initial_positions)) {
    allyPosMap.set(unitId, { x: pos.x, y: pos.y });
  }
  const chiefPos: GridPos = stage.grid.chief_pos ?? { x: 0, y: 0 };
  const equippedPotestasId =
    roster.chief_potestas ?? Object.keys(dataset.chiefPotestas)[0] ?? 'empower';
  const overlimitDeepManiaBaseMod: ModifierSpec = (() => {
    const pot = dataset.chiefPotestas.overlimit;
    for (const step of pot?.action.events ?? []) {
      for (const eff of step.effects) {
        if (eff.type === 'buff' && eff.modifier.id === 'chief_overlimit_atk') {
          return eff.modifier;
        }
      }
    }
    return {
      id: 'chief_overlimit_atk',
      label: {
        ja: '局長権能【限界突破】深層狂瞳（ATK+4%/層・6s・最大10層）',
        en: 'Chief Potestas [Overlimit] Deep Mania (ATK +4%/stack, 6s, max 10)',
      },
      source_type: 'chief',
      scope: 'team',
      bucket: 'atk_pct',
      value: 0.04,
      duration_f: 90,
      stack: {
        max: 10,
        refresh_on_add: true,
        add_stacks: 3,
      },
    };
  })();

  const suppressedLegacyActionIdsByUnit = new Map<string, ReadonlySet<string>>();
  if (chart.auto_attack_mode === 'on') {
    for (const entry of roster.entries) {
      const conv = dataset.convicts[entry.convict_id];
      const suppressed = collectSuppressedLegacyNormalActionIds(conv, dataset.rules.fps);
      if (suppressed.size > 0) {
        suppressedLegacyActionIdsByUnit.set(entry.convict_id, suppressed);
      }
    }
  }

  for (let cmdIdx = 0; cmdIdx < sortedCommands.length; cmdIdx += 1) {
    const cmd = sortedCommands[cmdIdx]!;
    if (cmd.action_id === 'move') {
      // 移動回数枯渇・移動範囲制限外・未召喚/移動不可により不発と判定された移動コマンドは座標変更・イベント化を行わない
      if (blockedCommandIds.has(cmd.id)) {
        continue;
      }
      // 味方召喚物の移動は動的に出現・消滅する召喚物座標を参照するため、イベントループ上で時系列解決する
      if (cmd.summon_id) {
        pendingQueue.push({
          kind: '__ally_summon_move',
          command: cmd,
          summonId: cmd.summon_id,
          abs_f: cmd.input_f,
          sub_f: cmd.sub_f,
          priority: 10,
          seqOrder: allocSeq(),
        });
        continue;
      }
      const fromPos = allyPosMap.get(cmd.actor) ?? { x: 0, y: 0 };
      const toPos = cmd.target_pos ?? fromPos;
      pendingQueue.push({
        id: allocId('cmd'),
        kind: 'command_input',
        command: cmd,
        actionCategory: 'move',
        inputLockF: 0,
        cancelGuardF: 0,
        cancelMode: 'full_offhand',
        abs_f: cmd.input_f,
        sub_f: cmd.sub_f,
        priority: 10,
        seqOrder: allocSeq(),
      });
      pendingQueue.push({
        id: allocId('move'),
        kind: 'unit_move',
        commandId: cmd.id,
        actor: cmd.actor,
        fromPos: { ...fromPos },
        toPos: { ...toPos },
        purpose: cmd.purpose,
        isSkillMove: false,
        abs_f: cmd.input_f,
        sub_f: cmd.sub_f,
        priority: 10,
        seqOrder: allocSeq(),
      });
      allyPosMap.set(cmd.actor, { ...toPos });
      continue;
    }

    const rawAction = getActionForCommand(dataset, cmd);
    if (!rawAction) {
      continue;
    }

    const rosterEntry = cmd.actor === 'chief' ? undefined : rosterMap.get(cmd.actor);
    const actorConvict = cmd.actor === 'chief' ? undefined : dataset.convicts[cmd.actor];
    const actorReforge = cmd.actor === 'chief' ? undefined : resolvedReforgeByUnit.get(cmd.actor);

    // 特定バフ継続中の通常攻撃変身置換（例: ビアンカ必殺『焦点』中の通常『露光』→【フォーカス】自動切替）
    let action: ActionSpec = rawAction;
    let effectiveActionId = cmd.action_id;
    if (cmd.actor !== 'chief' && rawAction.category === 'normal' && actorConvict) {
      const replaceWindows = normalAttackReplaceWindows.get(cmd.actor);
      if (replaceWindows && replaceWindows.length > 0) {
        const activeWin = replaceWindows.find(
          (w) => cmd.input_f >= w.startF && cmd.input_f < w.endF
        );
        if (activeWin) {
          const replaced = actorConvict.actions.find((a) => a.id === activeWin.replacementActionId);
          if (replaced) {
            action = replaced;
            effectiveActionId = replaced.id;
          }
        }
      }
    }

    // auto_attack_mode: 'on' 時は自動通常攻撃エンジン側と重複する旧来の手動／仮周期通常攻撃を抑止する
    if (chart.auto_attack_mode === 'on' && cmd.actor !== 'chief') {
      const suppressed = suppressedLegacyActionIdsByUnit.get(cmd.actor);
      if (suppressed && (suppressed.has(cmd.action_id) || suppressed.has(effectiveActionId))) {
        continue;
      }
    }

    const reforgeLock =
      cmd.actor !== 'chief'
        ? isActionLockedByReforge(
            actorConvict,
            rosterEntry,
            effectiveActionId,
            dataset.reforgeExAnchors
          )
        : { locked: false, requiredAnchorIds: [] };
    const isReforgeUnlockableAction = Boolean(
      actorReforge?.allUnlockableActionIds.has(effectiveActionId)
    );
    const ecbLocked =
      !isReforgeUnlockableAction &&
      action.category === 'ecb' &&
      rosterEntry !== undefined &&
      rosterEntry.ecb_level <= 0;
    const actionReq: RequiresCheckResult = reforgeLock.locked
      ? {
          satisfied: false,
          reason: translate(locale, 'engine.req.reforgeActionLocked', {
            action: effectiveActionId,
          }),
        }
      : ecbLocked
        ? { satisfied: false, reason: translate(locale, 'engine.req.ecbLocked') }
        : checkRequires(action.requires, rosterEntry, locale);

    if (!actionReq.satisfied) {
      pendingQueue.push({
        id: allocId('cmd'),
        kind: 'command_input',
        command: cmd,
        actionCategory: action.category,
        inputLockF: action.input_lock_f,
        cancelGuardF: action.cancel_guard_f,
        cancelMode: action.cancel_mode,
        abs_f: cmd.input_f,
        sub_f: cmd.sub_f,
        priority: 10,
        seqOrder: allocSeq(),
      });
      skippedSteps.push({
        commandId: cmd.id,
        actor: cmd.actor,
        actionId: cmd.action_id,
        reason: actionReq.reason ?? translate(locale, 'engine.req.fallback'),
      });
      continue;
    }

    // リソース不足で不発と判定されたコマンドは一切イベント化せず完全不発とする（戦闘ログ非汚染・効果ゼロ）
    if (blockedCommandIds.has(cmd.id)) {
      continue;
    }

    pendingQueue.push({
      id: allocId('cmd'),
      kind: 'command_input',
      command: cmd,
      actionCategory: action.category,
      inputLockF: action.input_lock_f,
      cancelGuardF: action.cancel_guard_f,
      cancelMode: action.cancel_mode,
      abs_f: cmd.input_f,
      sub_f: cmd.sub_f,
      priority: 10,
      seqOrder: allocSeq(),
    });

    // 汎用詠唱遅延 ＆ 詠唱中移動キャンセル判定（cancel_on_move_during_cast: true かつ cast_delay_frames > 0）
    // [t0, t0 + cast_delay_frames) の間に同一ユニットの移動コマンドが発生した場合、保留中の召喚・着弾・初回トリガーを全キャンセル
    const castDelayF = action.cast_delay_frames ?? 0;
    if (action.cancel_on_move_during_cast && castDelayF > 0 && cmd.actor !== 'chief') {
      let cancellingMove: ChartCommand | undefined;
      for (let j = cmdIdx + 1; j < sortedCommands.length; j += 1) {
        const later = sortedCommands[j];
        if (!later) continue;
        if (later.input_f >= cmd.input_f + castDelayF) break;
        if (later.actor !== cmd.actor) continue;
        if (blockedCommandIds.has(later.id)) continue;
        const laterIsMove =
          (later.action_id === 'move' && !later.summon_id) ||
          Boolean(getActionForCommand(dataset, later)?.moves_to_target);
        if (laterIsMove) {
          cancellingMove = later;
          break;
        }
      }
      if (cancellingMove) {
        cancelledCasts.push({
          commandId: cmd.id,
          actor: cmd.actor,
          actionId: cmd.action_id,
          castAbsF: cmd.input_f,
          castSubF: cmd.sub_f,
          castDelayFrames: castDelayF,
          cancelledAtF: cancellingMove.input_f,
          cancelledAtSubF: cancellingMove.sub_f,
          moveCommandId: cancellingMove.id,
        });
        pendingQueue.push({
          id: allocId('cast_cancel'),
          kind: 'cast_cancelled',
          commandId: cmd.id,
          actor: cmd.actor,
          actionId: cmd.action_id,
          castAbsF: cmd.input_f,
          castSubF: cmd.sub_f,
          castDelayFrames: castDelayF,
          moveCommandId: cancellingMove.id,
          abs_f: cancellingMove.input_f,
          sub_f: cancellingMove.sub_f,
          priority: 11,
          seqOrder: allocSeq(),
        });
        continue;
      }
    }

    // 味方が chief_energy 消費必殺を発動し、かつ編成の局長権能が overlimit の場合、
    // 消費点数分の【深層狂瞳】（味方全体 ATK +4%/層・90F・最大 10 層）を自動展開する
    if (cmd.actor !== 'chief' && equippedPotestasId === 'overlimit') {
      const convict = dataset.convicts[cmd.actor];
      const costResource = resolveActionCostResource(action, convict);
      if (costResource === 'chief_energy' && action.energy_cost > 0) {
        const spendPoints = Math.max(1, Math.min(10, Math.round(action.energy_cost)));
        const durationF = overlimitDeepManiaBaseMod.duration_f ?? 90;
        pendingQueue.push({
          id: allocId('overlimit_auto'),
          kind: 'buff_apply',
          commandId: cmd.id,
          actionId: cmd.action_id,
          castAbsF: cmd.input_f,
          castSubF: cmd.sub_f,
          sourceUnitId: 'chief',
          sourceType: 'chief',
          targetScope: 'team',
          targetUnitIds: roster.entries.map((r) => r.convict_id),
          modifier: {
            ...overlimitDeepManiaBaseMod,
            source_type: 'chief',
            scope: 'team',
            duration_f: durationF,
            stack: {
              max: overlimitDeepManiaBaseMod.stack?.max ?? 10,
              refresh_on_add: overlimitDeepManiaBaseMod.stack?.refresh_on_add ?? true,
              add_stacks: spendPoints,
            },
          },
          expiresAtF: durationF < PERMANENT_DURATION_F ? cmd.input_f + durationF : null,
          abs_f: cmd.input_f,
          sub_f: cmd.sub_f,
          priority: 15,
          seqOrder: allocSeq(),
        });
      }
    }

    // 単一移動トークン（mobile_tokens）の移動アクション予約（例: L.L. 必殺『データ転送』+2F で【タマちゃん】移行）
    if (cmd.actor !== 'chief' && rosterEntry) {
      const ownerTokens = mobileTokensByOwner.get(cmd.actor);
      if (ownerTokens && ownerTokens.length > 0 && cmd.target_unit && rosterMap.has(cmd.target_unit)) {
        for (const rt of ownerTokens) {
          for (const ta of rt.token.transfer_actions) {
            if (ta.action_id !== cmd.action_id) continue;
            if (!checkRequires(ta.requires, rosterEntry).satisfied) continue;
            if (ta.exclude_self && cmd.target_unit === cmd.actor) continue;
            const transferF = cmd.input_f + ta.offset_f;
            const transferSubF = ta.offset_f === 0 ? cmd.sub_f : 0;
            pendingQueue.push({
              kind: '__mobile_token_transfer',
              tokenStateKey: rt.key,
              targetUnitId: cmd.target_unit,
              commandId: cmd.id,
              actionId: cmd.action_id,
              castAbsF: cmd.input_f,
              castSubF: cmd.sub_f,
              abs_f: transferF,
              sub_f: transferSubF,
              priority: 39,
              seqOrder: allocSeq(),
            });
          }
        }
      }
    }

    // 複数所持上限付き永続状態マーカー（state_markers）の付与・昇格・一括昇格アクション予約
    if (cmd.actor !== 'chief' && rosterEntry) {
      const ownerMarkers = stateMarkersByOwner.get(cmd.actor);
      if (ownerMarkers && ownerMarkers.length > 0) {
        for (const rt of ownerMarkers) {
          for (const ga of rt.marker.grant_actions) {
            if (ga.action_id !== cmd.action_id) continue;
            if (!checkRequires(ga.requires, rosterEntry).satisfied) continue;
            const grantF = cmd.input_f + ga.offset_f;
            const grantSubF = ga.offset_f === 0 ? cmd.sub_f : 0;
            pendingQueue.push({
              kind: '__state_marker_grant',
              markerStateKey: rt.key,
              targetUnitId: cmd.target_unit,
              targetPos: cmd.target_pos ? { ...cmd.target_pos } : undefined,
              excludeSelf: ga.exclude_self,
              commandId: cmd.id,
              actionId: cmd.action_id,
              castAbsF: cmd.input_f,
              castSubF: cmd.sub_f,
              abs_f: grantF,
              sub_f: grantSubF,
              priority: 40,
              seqOrder: allocSeq(),
            });
          }
          for (const mp of rt.marker.mass_promote_actions) {
            if (mp.action_id !== cmd.action_id) continue;
            if (!checkRequires(mp.requires, rosterEntry).satisfied) continue;
            const mpF = cmd.input_f + mp.offset_f;
            const mpSubF = mp.offset_f === 0 ? cmd.sub_f : 0;
            pendingQueue.push({
              kind: '__state_marker_mass_promote',
              markerStateKey: rt.key,
              massSpec: mp,
              commandId: cmd.id,
              actionId: cmd.action_id,
              castAbsF: cmd.input_f,
              castSubF: cmd.sub_f,
              abs_f: mpF,
              sub_f: mpSubF,
              priority: 39,
              seqOrder: allocSeq(),
            });
          }
        }
      }
    }

    // 移動を伴う必殺・スキル（moves_to_target: true）は発動フレームで指定マスへ移動させる
    if (action.moves_to_target && cmd.actor !== 'chief' && cmd.target_pos) {
      const fromPos = allyPosMap.get(cmd.actor) ?? { x: 0, y: 0 };
      const toPos = { x: cmd.target_pos.x, y: cmd.target_pos.y };
      if (fromPos.x !== toPos.x || fromPos.y !== toPos.y) {
        let displacedAllyId: string | null = null;
        for (const [otherId, pos] of allyPosMap.entries()) {
          if (otherId !== cmd.actor && pos.x === toPos.x && pos.y === toPos.y) {
            displacedAllyId = otherId;
            break;
          }
        }
        pendingQueue.push({
          id: allocId('move'),
          kind: 'unit_move',
          commandId: cmd.id,
          actor: cmd.actor,
          fromPos: { ...fromPos },
          toPos: { ...toPos },
          purpose: cmd.purpose,
          isSkillMove: true,
          abs_f: cmd.input_f,
          sub_f: cmd.sub_f,
          priority: 10,
          seqOrder: allocSeq(),
        });
        allyPosMap.set(cmd.actor, { ...toPos });
        if (displacedAllyId) {
          pendingQueue.push({
            id: allocId('move'),
            kind: 'unit_move',
            commandId: cmd.id,
            actor: displacedAllyId,
            fromPos: { ...toPos },
            toPos: { ...fromPos },
            purpose: cmd.purpose,
            isSkillMove: true,
            abs_f: cmd.input_f,
            sub_f: cmd.sub_f + 1,
            priority: 10,
            seqOrder: allocSeq(),
          });
          allyPosMap.set(displacedAllyId, { ...fromPos });
        }
      }
    }

    const casterPos: GridPos =
      cmd.actor === 'chief' ? chiefPos : (allyPosMap.get(cmd.actor) ?? { x: 0, y: 0 });

    let targetPos: GridPos = casterPos;
    if (cmd.target_pos) {
      targetPos = cmd.target_pos;
    } else if (cmd.target_unit) {
      const resolvedTarget = waveResolution.enemyById[cmd.target_unit];
      if (resolvedTarget) {
        targetPos = toGridPos(
          getEnemyPositionAt(resolvedTarget.enemy, cmd.input_f, resolvedTarget.path)
        );
      } else {
        const allyTarget = allyPosMap.get(cmd.target_unit);
        if (allyTarget) {
          targetPos = allyTarget;
        }
      }
    }

    const eligibleSteps = action.events
      .filter((step) => cmd.max_seq === undefined || step.seq <= cmd.max_seq)
      .sort((a, b) => a.seq - b.seq);

    const chiefPot = cmd.actor === 'chief' ? dataset.chiefPotestas[cmd.action_id] : undefined;
    const castBaseF = cmd.input_f + castDelayF;
    const resolveStepHitF = (timing: Timing): number => {
      const base = resolveHitFrame(timing, castBaseF, casterPos, targetPos);
      if (
        chiefPot?.delay_f !== undefined &&
        chiefPot.delay_f > 0 &&
        timing.mode === 'fixed' &&
        timing.offset_f === 0
      ) {
        return castBaseF + chiefPot.delay_f;
      }
      return base;
    };

    const firstStep = eligibleSteps[0];
    const firstBaseHitF = firstStep ? resolveStepHitF(firstStep.timing) : castBaseF;

    // 通常攻撃変身バフ（replace_normal_attack_action_id）の有効区間を記録
    if (cmd.actor !== 'chief') {
      const sourceShackle = rosterEntry?.shackle ?? 0;
      for (const step of eligibleSteps) {
        const stepHitF = resolveStepHitF(step.timing);
        for (const eff of step.effects) {
          if (
            eff.type === 'buff' &&
            eff.modifier.replace_normal_attack_action_id &&
            (eff.modifier.scope === 'self' || eff.modifier.scope === 'ally')
          ) {
            const isPerm =
              (eff.modifier.permanent_min_shackle !== undefined &&
                sourceShackle >= eff.modifier.permanent_min_shackle) ||
              eff.modifier.duration_f === undefined ||
              eff.modifier.duration_f >= PERMANENT_DURATION_F;
            const endF = isPerm
              ? Number.POSITIVE_INFINITY
              : stepHitF + (eff.modifier.duration_f ?? 0);
            const list = normalAttackReplaceWindows.get(cmd.actor) ?? [];
            list.push({
              startF: stepHitF,
              endF,
              replacementActionId: eff.modifier.replace_normal_attack_action_id,
            });
            normalAttackReplaceWindows.set(cmd.actor, list);
          }
        }
      }
    }

    for (const step of eligibleSteps) {
      const stepReq = checkRequires(step.requires, rosterEntry, locale);
      if (!stepReq.satisfied) {
        skippedSteps.push({
          commandId: cmd.id,
          actor: cmd.actor,
          actionId: effectiveActionId,
          seq: step.seq,
          reason: stepReq.reason ?? translate(locale, 'engine.req.stepFallback'),
        });
        continue;
      }

      const rawHitF = resolveStepHitF(step.timing);
      // override_hit_f が指定されている場合はそれを優先（多段ステップでは初段からの相対間隔を維持）
      const hitF =
        cmd.override_hit_f !== undefined
          ? Math.max(0, cmd.override_hit_f + (rawHitF - firstBaseHitF))
          : rawHitF;
      const hitSubF = hitF === cmd.input_f ? cmd.sub_f : 0;
      const effectiveStepArea = resolvePatchedActionArea(
        effectiveActionId,
        step.area,
        step.area_shackle_overrides,
        rosterEntry?.shackle ?? 0,
        actorReforge
      );

      // snapshot_mode: on_cast_tile の場合は発動フレームの生存敵占有マスをロックする
      let affectedTiles: GridPos[];
      if (effectiveStepArea === 'all_enemy_tiles') {
        const refF = action.snapshot_mode === 'on_cast_tile' ? cmd.input_f : hitF;
        const locked: GridPos[] = [];
        for (const re of waveResolution.enemies) {
          if (
            re.reachable &&
            refF >= re.appearF &&
            (re.defeatedF === null || refF < re.defeatedF)
          ) {
            const gPos = toGridPos(getEnemyPositionAt(re.enemy, refF, re.path));
            locked.push(...getFootprintTiles(gPos, re.enemy.size, re.enemy.footprint));
          }
        }
        affectedTiles =
          locked.length > 0
            ? dedupeAndSortTiles(locked, stage.grid)
            : resolveAreaTiles('tile', { anchor: targetPos, board: stage.grid });
      } else {
        // front_3x4・self_attack_range・self・area_anchor==='caster' は常に術者自身の座標を起点とする
        const areaCenter =
          step.area_anchor === 'caster' || isAreaSpecSelfAnchored(effectiveStepArea)
            ? casterPos
            : targetPos;
        const actorConvict = cmd.actor === 'chief' ? undefined : dataset.convicts[cmd.actor];
        affectedTiles = resolveAreaTiles(effectiveStepArea, {
          anchor: areaCenter,
          board: stage.grid,
          ...(effectiveStepArea === 'self_attack_range'
            ? {
                selfAttackRange: {
                  convict: actorConvict,
                  resolvedReforge: actorReforge,
                },
              }
            : {}),
        });
      }

      let targetEnemyIds = resolveTargetEnemyIds(
        waveResolution,
        effectiveStepArea,
        affectedTiles,
        cmd.target_unit,
        hitF
      );
      // highest_max_hp_in_area: 範囲内（指定マス等）の最大 HP 最高敵 1 体のみを決定論的に選択
      targetEnemyIds = applyTargetSelectorToEnemyIds(
        targetEnemyIds,
        step.target_selector,
        waveResolution,
        cmd.target_unit
      );

      // ステップ内効果を pri 昇順（同 pri は定義順）に展開
      const sortedEffects = step.effects
        .map((eff, idx) => ({ eff, idx }))
        .sort((a, b) => (a.eff.pri !== b.eff.pri ? a.eff.pri - b.eff.pri : a.idx - b.idx));

      for (const { eff } of sortedEffects) {
        // 対象味方／対象マス指定かつ座標ロック型（snapshot_mode: on_cast_tile）の局長権能（能力付与等）は
        // 発動フレーム t で盤面座標をロックし、着弾フレーム t + delay_f 時点でその座標にいる味方を判定する。
        // 全体／敵対象／即時型権能（限界突破・残響・起爆・回復・リンク・庇護等）へ誤爆しないよう on_cast_tile に限定する。
        const isAllyTilePotestas =
          cmd.actor === 'chief' &&
          action.snapshot_mode === 'on_cast_tile' &&
          ((eff.type === 'energy' && eff.target === 'target_ally') ||
            (eff.type === 'buff' && eff.modifier.scope === 'ally'));
        const lockedPos: GridPos | undefined = isAllyTilePotestas
          ? { x: targetPos.x, y: targetPos.y }
          : undefined;
        const intendedTargetUnit: string | undefined =
          isAllyTilePotestas && cmd.target_unit && rosterMap.has(cmd.target_unit)
            ? cmd.target_unit
            : undefined;

        // 局長権能『限界突破』の任意消費 EG（potestas_spend_eg: 1..10、未指定時は既定 3）を
        // 【深層狂瞳】の add_stacks へ反映する（元マスタ定義は変更せずシャローコピー）
        let effectiveEffect: EffectAtom = eff;
        if (
          cmd.actor === 'chief' &&
          cmd.action_id === 'overlimit' &&
          eff.type === 'buff' &&
          eff.modifier.id === 'chief_overlimit_atk' &&
          cmd.potestas_spend_eg !== undefined
        ) {
          const spendEg = Math.max(1, Math.min(10, Math.round(cmd.potestas_spend_eg)));
          effectiveEffect = {
            ...eff,
            modifier: {
              ...eff.modifier,
              stack: {
                max: eff.modifier.stack?.max ?? 10,
                refresh_on_add: eff.modifier.stack?.refresh_on_add ?? true,
                ...(eff.modifier.stack?.duration_bonus_per_stack_f !== undefined
                  ? { duration_bonus_per_stack_f: eff.modifier.stack.duration_bonus_per_stack_f }
                  : {}),
                add_stacks: spendEg,
              },
            },
          };
        }

        // 再構築パッチ（buff_duration_delta_f）によるバフ持続時間延長を適用（元マスタ定義は変更せずシャローコピー）
        if (effectiveEffect.type === 'buff' && actorReforge) {
          const durationDeltaF = getReforgeActionBuffDurationDeltaF(
            effectiveActionId,
            effectiveEffect.modifier.id,
            actorReforge
          );
          if (
            durationDeltaF !== 0 &&
            effectiveEffect.modifier.duration_f !== undefined &&
            effectiveEffect.modifier.duration_f < PERMANENT_DURATION_F
          ) {
            effectiveEffect = {
              ...effectiveEffect,
              modifier: {
                ...effectiveEffect.modifier,
                duration_f: Math.max(1, effectiveEffect.modifier.duration_f + durationDeltaF),
              },
            };
          }
        }

        pendingQueue.push({
          id: allocId('hit'),
          kind: 'effect_hit',
          commandId: cmd.id,
          actor: cmd.actor,
          actionId: effectiveActionId,
          actionCategory: action.category,
          castAbsF: cmd.input_f,
          castSubF: cmd.sub_f,
          seq: step.seq,
          area: effectiveStepArea,
          ...(step.target_selector !== undefined ? { targetSelector: step.target_selector } : {}),
          casterPos: { ...casterPos },
          targetPos: { ...targetPos },
          targetUnit: cmd.target_unit,
          affectedTiles,
          targetEnemyIds,
          effect: effectiveEffect,
          lockedPos,
          intendedTargetUnit,
          abs_f: hitF,
          sub_f: hitSubF,
          priority: eff.pri,
          seqOrder: allocSeq(),
        });
      }
    }

    // 本体アクション実行時に生存中の味方召喚物から連動同時発動（summon_co_cast）を予約
    if (
      cmd.actor !== 'chief' &&
      action.summon_co_cast &&
      checkRequires(action.summon_co_cast.requires, rosterEntry).satisfied
    ) {
      pendingQueue.push({
        kind: '__summon_co_cast',
        actor: cmd.actor,
        command: cmd,
        action,
        effectiveActionId,
        coCast: action.summon_co_cast,
        castBaseF,
        firstBaseHitF,
        casterPos: { ...casterPos },
        targetPos: { ...targetPos },
        abs_f: castBaseF,
        sub_f: castBaseF === cmd.input_f ? cmd.sub_f : 0,
        priority: 13,
        seqOrder: allocSeq(),
      });
    }
  }

  // 自動通常攻撃（auto_attack_mode: 'on'）の生成イベントをメインイベントループへ合流させる
  if (injectedAutoAttackEvents && injectedAutoAttackEvents.length > 0) {
    for (const aaEv of injectedAutoAttackEvents) {
      pendingQueue.push({
        ...aaEv,
        seqOrder: allocSeq(),
      });
    }
  }

  // 4. 離散イベントを (abs_f, sub_f, priority, seqOrder) 順に前方走査し、
  //    ブレイク開始／終了およびマーク・バフ・力場の失効イベントを確定生成する
  const enemyRuntime = new Map<
    string,
    {
      spec: EnemyInstance;
      resolved: ResolvedEnemyTiming;
      targetable: boolean;
      defeated: boolean;
      coreState: 'none' | 'hidden' | 'exposed' | 'broken';
      currentCores: number;
      breakEndF: number | null;
      markExpiry: Map<string, number | null>;
      coreContributors: CoreDamageContribution[];
    }
  >();
  for (const re of waveResolution.enemies) {
    const enemy = re.enemy;
    const defeatedAtZero = re.reachable && re.defeatedF !== null && re.defeatedF <= 0;
    enemyRuntime.set(enemy.instance_id, {
      spec: enemy,
      resolved: re,
      targetable: re.reachable && re.targetableF === 0 && !defeatedAtZero,
      defeated: defeatedAtZero,
      coreState: enemy.core_spec.initial_state,
      currentCores: enemy.core_spec.initial_cores,
      breakEndF: null,
      markExpiry: new Map(),
      coreContributors: [],
    });
  }

  const liveAllyPosMap = new Map<string, GridPos>();
  for (const [unitId, pos] of Object.entries(chart.initial_positions)) {
    liveAllyPosMap.set(unitId, { x: pos.x, y: pos.y });
  }
  const buffExpiry = new Map<string, number | null>();
  const fieldQueueByKey = new Map<string, Array<{ instanceId: string; expiresAtF: number | null }>>();
  const lastCrimebrandTriggerF = new Map<string, number>();
  const lastConvictListenerF = new Map<string, number>();
  const finalEvents: TimelineEvent[] = [];

  // 汎用・データ駆動 周期 DoT（Periodic DoT）レジストリ構築（編成コンビクト + rules 共通定義）
  interface RegisteredPeriodicDot {
    spec: PeriodicDotSpec;
    ownerUnitId: string | null; // null = rules 共通 DoT（マーク付与者を caster とする）
    rosterEntry: RosterEntry | undefined;
  }
  const registeredDotsByTag = new Map<string, RegisteredPeriodicDot[]>();
  const registerPeriodicDot = (entry: RegisteredPeriodicDot): void => {
    const list = registeredDotsByTag.get(entry.spec.mark_tag) ?? [];
    list.push(entry);
    registeredDotsByTag.set(entry.spec.mark_tag, list);
  };
  for (const rEntry of roster.entries) {
    const convict = dataset.convicts[rEntry.convict_id];
    if (!convict || !convict.periodic_dots || convict.periodic_dots.length === 0) continue;
    for (const dotSpec of convict.periodic_dots) {
      if (!checkRequires(dotSpec.requires, rEntry).satisfied) continue;
      registerPeriodicDot({
        spec: dotSpec,
        ownerUnitId: rEntry.convict_id,
        rosterEntry: rEntry,
      });
    }
  }
  for (const ruleDot of dataset.rules.periodic_dots ?? []) {
    registerPeriodicDot({
      spec: ruleDot,
      ownerUnitId: null,
      rosterEntry: undefined,
    });
  }

  // シミュレーション終端フレーム（明示 chart.duration_f があれば優先し stage.time_limit_f で上限制限）
  const chartEndF = Math.min(stage.time_limit_f, chart.duration_f ?? stage.time_limit_f);
  let lastInitialEventF = 0;
  for (const qItem of pendingQueue) {
    if (qItem.abs_f > lastInitialEventF) {
      lastInitialEventF = qItem.abs_f;
    }
  }
  // 永続マーク（duration_f >= 9999）向けの実効ホライゾン（chart.duration_f 指定時は厳密にそれを使用）
  const permanentDotHorizonF =
    chart.duration_f !== undefined
      ? chartEndF
      : Math.min(stage.time_limit_f, Math.max(lastInitialEventF + 180, 180));

  interface ActivePeriodicDotSession {
    sessionKey: string;
    sessionSeq: number;
    spec: PeriodicDotSpec;
    casterId: string;
    rosterEntry: RosterEntry | undefined;
    enemyId: string;
    sourceCommandId: string;
    sourceActionId: string;
    sourceCastAbsF: number;
    sourceCastSubF: number;
    appliedAtF: number;
    expiresAtF: number | null;
    stacks: number;
    maxStacks: number;
    nextTickF: number;
    tickCount: number;
    hasScheduledTick: boolean;
  }
  const activeDotSessions = new Map<string, ActivePeriodicDotSession>();
  let dotSessionCounter = 0;

  const getEnemyDespawnAbsF = (rt: { spec: EnemyInstance; resolved: ResolvedEnemyTiming }): number | null => {
    const rawDespawn = rt.spec.spawn.despawn_f;
    if (rawDespawn === undefined) return null;
    return (rt.resolved.waveStartF ?? 0) + rawDespawn;
  };

  const isTickWithinSessionBounds = (
    tickF: number,
    session: ActivePeriodicDotSession,
    despawnAbsF: number | null
  ): boolean => {
    if (tickF < 0 || tickF > chartEndF) return false;
    if (despawnAbsF !== null && tickF >= despawnAbsF) return false;
    if (session.tickCount >= session.spec.max_ticks_per_application) return false;
    if (session.expiresAtF === null) {
      return tickF <= permanentDotHorizonF;
    }
    // 既定仕様（未検証細部・pending_verifications 管理対象）：
    // first_tick_delay_f > 0（例: 15F）の場合は duration_f 完了時点（tickF === expiresAtF）までティックを許容し
    // 2秒(30F)で計2回（15F/30F）ティックさせる。first_tick_delay_f === 0 の場合は初回即時ティック分を含め
    // tickF < expiresAtF で計 floor(duration_f / interval) 回とする。
    return session.spec.first_tick_delay_f === 0
      ? tickF < session.expiresAtF
      : tickF <= session.expiresAtF;
  };

  // ソート済み pendingQueue へ O(log N) 二分探索で安定挿入する（大量 DoT ティック展開時の性能防衛）
  const insertSorted = (ev: PendingQueueItem): void => {
    let lo = 0;
    let hi = pendingQueue.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (compareEventOrder(pendingQueue[mid]!, ev) <= 0) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    pendingQueue.splice(lo, 0, ev);
  };

  const schedulePeriodicDotTick = (
    session: ActivePeriodicDotSession,
    tickF: number,
    tickSubF: number,
    tickPriority: number,
    despawnAbsF: number | null
  ): void => {
    if (!isTickWithinSessionBounds(tickF, session, despawnAbsF)) {
      session.hasScheduledTick = false;
      return;
    }
    session.nextTickF = tickF;
    session.hasScheduledTick = true;
    insertSorted({
      kind: '__periodic_dot_tick',
      sessionKey: session.sessionKey,
      sessionSeq: session.sessionSeq,
      abs_f: tickF,
      sub_f: tickSubF,
      priority: tickPriority,
      seqOrder: allocSeq(),
    });
  };

  // 敵扱い召喚物・地面ドロップ・マーク消去リアクション・周期自動消去・味方バフスタックの動的ランタイム
  interface ActiveEnemySummonRuntime {
    instanceId: string;
    summonId: string;
    label: LocalizedText;
    sourceUnitId: string;
    pos: GridPos;
    damageRouting: DamageRouting;
    linkedEnemyId: string | null;
    untargetableByNormalAttack: boolean;
    spawnedAtF: number;
    expiresAtF: number | null;
    despawnOnStackZero?: { buff_id: string; unit_scope: 'caster' | 'designated_ally' | 'any' };
    onDespawnDrop?: GroundDropSpawnSpec;
    auraFieldInstanceId?: string;
    auraArea?: AreaSpec;
    auraTiles?: GridPos[];
    auraModifiers?: ModifierSpec[];
  }
  interface ActiveAllySummonRuntime {
    instanceId: string;
    summonId: string;
    label: LocalizedText;
    sourceUnitId: string;
    pos: GridPos;
    spawnedAtF: number;
    expiresAtF: number | null;
    movable: boolean;
  }
  interface RegisteredMoveTriggeredSummon {
    key: string;
    ownerUnitId: string;
    spec: MoveTriggeredSummonSpec;
  }
  const activeAllySummons = new Map<string, ActiveAllySummonRuntime>();
  let allySummonSeqCounter = 0;
  const lastMoveSummonTriggerF = new Map<string, number>();
  const registeredMoveTriggeredSummons: RegisteredMoveTriggeredSummon[] = [];
  for (const entry of roster.entries) {
    const conv = dataset.convicts[entry.convict_id];
    if (!conv?.move_triggered_summons || conv.move_triggered_summons.length === 0) continue;
    for (const ms of conv.move_triggered_summons) {
      if (!checkRequires(ms.requires, entry).satisfied) continue;
      registeredMoveTriggeredSummons.push({
        key: `${entry.convict_id}:${ms.id}`,
        ownerUnitId: entry.convict_id,
        spec: ms,
      });
    }
  }

  const despawnAllySummon = (
    summonInstanceId: string,
    absF: number,
    subF: number,
    priority: number,
    reason: 'expired' | 'replaced'
  ): void => {
    const rt = activeAllySummons.get(summonInstanceId);
    if (!rt) return;
    activeAllySummons.delete(summonInstanceId);
    finalEvents.push({
      id: allocId('ally_sum_despawn'),
      kind: 'ally_summon_despawn',
      summonInstanceId: rt.instanceId,
      summonId: rt.summonId,
      sourceUnitId: rt.sourceUnitId,
      pos: { x: rt.pos.x, y: rt.pos.y },
      reason,
      abs_f: absF,
      sub_f: subF,
      priority,
      seqOrder: allocSeq(),
    });
  };

  const spawnAllySummon = (params: {
    sourceUnitId: string;
    summonId: string;
    label: LocalizedText;
    pos: GridPos;
    durationF: number;
    maxActive: number;
    movable?: boolean;
    absF: number;
    subF: number;
    priority: number;
    commandId?: string;
    actionId?: string;
    triggerSpecId?: string;
  }): void => {
    const isMovable = Boolean(params.movable);
    const existingSame = Array.from(activeAllySummons.values()).filter(
      (s) => s.sourceUnitId === params.sourceUnitId && s.summonId === params.summonId
    );
    if (existingSame.length >= params.maxActive) {
      const replaceCount = existingSame.length - params.maxActive + 1;
      for (let i = 0; i < replaceCount; i += 1) {
        const oldest = existingSame[i];
        if (oldest) {
          despawnAllySummon(oldest.instanceId, params.absF, params.subF, params.priority, 'replaced');
        }
      }
    }
    allySummonSeqCounter += 1;
    const summonInstanceId = `ally_sum:${params.sourceUnitId}:${params.summonId}#${allySummonSeqCounter}`;
    const expiresAtF =
      params.durationF < PERMANENT_DURATION_F ? params.absF + params.durationF : null;
    activeAllySummons.set(summonInstanceId, {
      instanceId: summonInstanceId,
      summonId: params.summonId,
      label: params.label,
      sourceUnitId: params.sourceUnitId,
      pos: { x: params.pos.x, y: params.pos.y },
      spawnedAtF: params.absF,
      expiresAtF,
      movable: isMovable,
    });
    finalEvents.push({
      id: allocId('ally_sum_spawn'),
      kind: 'ally_summon_spawn',
      summonInstanceId,
      summonId: params.summonId,
      label: params.label,
      sourceUnitId: params.sourceUnitId,
      commandId: params.commandId,
      actionId: params.actionId,
      triggerSpecId: params.triggerSpecId,
      pos: { x: params.pos.x, y: params.pos.y },
      durationF: params.durationF,
      expiresAtF,
      movable: isMovable,
      abs_f: params.absF,
      sub_f: params.subF,
      priority: params.priority,
      seqOrder: allocSeq(),
    });
    if (expiresAtF !== null) {
      insertSorted({
        kind: '__ally_summon_expire',
        summonInstanceId,
        abs_f: expiresAtF,
        sub_f: 0,
        priority: 9,
        seqOrder: allocSeq(),
      });
    }
  };

  interface ActiveGroundDropRuntime {
    instanceId: string;
    dropId: string;
    label: LocalizedText;
    sourceUnitId: string;
    pos: GridPos;
    spawnedAtF: number;
    maxActive: number;
    collector: 'caster' | 'any_ally';
    onCollectCoreDamage?: { value: number; target_selector: 'most_exposed_cores' };
    sourceSummonInstanceId?: string;
  }
  interface LiveAllyBuffStackEntry {
    targetUnitId: string;
    sourceUnitId: string;
    modifierId: string;
    stacks: number;
    maxStacks: number;
    expiresAtF: number | null;
  }
  interface LiveAllyRangePatchEntry {
    key: string;
    targetUnitId: string;
    sourceUnitId: string;
    modifierId: string;
    modifier: ModifierSpec;
    expiresAtF: number | null;
    appliedSeq: number;
  }
  interface PeriodicMarkConsumerRuntime {
    key: string;
    ownerUnitId: string;
    rosterEntry: RosterEntry;
    spec: PeriodicMarkConsumerSpec;
    sourceModifierId?: string;
    sourceLabel?: LocalizedText;
    sessionSeq: number;
    startF: number;
    startSubF: number;
  }

  /**
   * 周期的マーク自動消去（periodic_mark_consumers）の由来ソース名・関連バフ ID を
   * 特定キャラ ID 非依存のデータ駆動優先順で解決する。
   * 優先順: 明示 label → required_stack_buff_id / required_self_buff_id のモディファイア label
   * → consumer_state_marker_id の label → trigger_action_ids[0] のアクション name → spec.id
   */
  const resolvePeriodicMarkConsumerSource = (
    convict: Convict,
    spec: PeriodicMarkConsumerSpec
  ): { sourceModifierId?: string; sourceLabel?: LocalizedText } => {
    const sourceModifierId = spec.required_stack_buff_id ?? spec.required_self_buff_id;
    if (spec.label !== undefined) {
      return { sourceModifierId, sourceLabel: spec.label };
    }

    const findModifierLabelById = (modId: string): LocalizedText | undefined => {
      for (const passive of convict.passives) {
        if (passive.id === modId) return passive.label;
      }
      for (const marker of convict.state_markers ?? []) {
        for (const mod of marker.modifiers ?? []) {
          if (mod.id === modId) return mod.label;
        }
      }
      for (const action of convict.actions) {
        for (const step of action.events) {
          for (const eff of step.effects) {
            if (eff.type === 'buff' && eff.modifier.id === modId) {
              return eff.modifier.label;
            }
            if (eff.type === 'summon') {
              for (const auraMod of eff.aura_modifiers ?? []) {
                if (auraMod.id === modId) return auraMod.label;
              }
            }
          }
        }
      }
      for (const rx of convict.on_mark_consumed ?? []) {
        for (const buffSpec of rx.on_consume_buffs ?? []) {
          if (buffSpec.modifier.id === modId) return buffSpec.modifier.label;
        }
      }
      return undefined;
    };

    if (sourceModifierId) {
      const modLabel = findModifierLabelById(sourceModifierId);
      if (modLabel !== undefined) {
        return { sourceModifierId, sourceLabel: modLabel };
      }
    }

    if (spec.consumer_state_marker_id) {
      const marker = convict.state_markers?.find((m) => m.id === spec.consumer_state_marker_id);
      if (marker?.label !== undefined) {
        return { sourceModifierId, sourceLabel: marker.label };
      }
    }

    const triggerActionId = spec.trigger_action_ids?.[0];
    if (triggerActionId) {
      const action = convict.actions.find((a) => a.id === triggerActionId);
      if (action?.name !== undefined) {
        return { sourceModifierId, sourceLabel: action.name };
      }
    }

    return { sourceModifierId, sourceLabel: spec.id };
  };
  interface RegisteredMarkConsumeReaction {
    key: string;
    ownerUnitId: string;
    rosterEntry: RosterEntry;
    spec: MarkConsumeReactionSpec;
  }

  const activeSummons = new Map<string, ActiveEnemySummonRuntime>();
  let summonSeqCounter = 0;
  const activeGroundDrops = new Map<string, ActiveGroundDropRuntime>();
  let groundDropSeqCounter = 0;
  const liveAllyBuffStacks = new Map<string, LiveAllyBuffStackEntry>();
  // 攻撃範囲変更バフ（attack_range_patch）保有バフのみを疎に追跡するマップ（非対象編成では null 維持でゼロコスト）
  let liveAllyRangePatchBuffs: Map<string, LiveAllyRangePatchEntry> | null = null;
  let liveRangePatchSeqCounter = 0;
  const periodicMarkConsumers = new Map<string, PeriodicMarkConsumerRuntime>();
  const markConsumeReactionsByTag = new Map<string, RegisteredMarkConsumeReaction[]>();
  const markApplyReactionsByTag = new Map<string, RegisteredMarkConsumeReaction[]>();
  const allMarkConsumeReactions: RegisteredMarkConsumeReaction[] = [];
  const reactionTotalConsumes = new Map<string, number>();
  const reactionTriggersByFrame = new Map<string, number>();
  const reactionTriggerFrames = new Map<string, number[]>();
  const inProgressReactions = new Set<string>();

  const registerMarkReaction = (
    rEntry: RosterEntry,
    rx: MarkConsumeReactionSpec,
    keyPrefix = ''
  ): void => {
    if (!checkRequires(rx.requires, rEntry).satisfied) return;
    const reg: RegisteredMarkConsumeReaction = {
      key: `${rEntry.convict_id}:${keyPrefix}${rx.id}`,
      ownerUnitId: rEntry.convict_id,
      rosterEntry: rEntry,
      spec: rx,
    };
    allMarkConsumeReactions.push(reg);
    if (rx.trigger_on === 'consume' || rx.trigger_on === 'apply_or_consume') {
      const list = markConsumeReactionsByTag.get(rx.mark_tag) ?? [];
      list.push(reg);
      markConsumeReactionsByTag.set(rx.mark_tag, list);
    }
    if (rx.trigger_on === 'apply' || rx.trigger_on === 'apply_or_consume') {
      const list = markApplyReactionsByTag.get(rx.mark_tag) ?? [];
      list.push(reg);
      markApplyReactionsByTag.set(rx.mark_tag, list);
    }
  };

  for (const rEntry of roster.entries) {
    const convict = dataset.convicts[rEntry.convict_id];
    if (!convict) continue;
    for (const pc of convict.periodic_mark_consumers ?? []) {
      if (!checkRequires(pc.requires, rEntry).satisfied) continue;
      const key = `${rEntry.convict_id}:${pc.id}`;
      const resolvedSource = resolvePeriodicMarkConsumerSource(convict, pc);
      periodicMarkConsumers.set(key, {
        key,
        ownerUnitId: rEntry.convict_id,
        rosterEntry: rEntry,
        spec: pc,
        sourceModifierId: resolvedSource.sourceModifierId,
        sourceLabel: resolvedSource.sourceLabel,
        sessionSeq: 0,
        startF: 0,
        startSubF: 0,
      });
    }
    for (const rx of convict.on_mark_consumed ?? []) {
      registerMarkReaction(rEntry, rx);
    }
    const unitReforge = resolvedReforgeByUnit.get(rEntry.convict_id);
    for (const rx of unitReforge?.onMarkReactions ?? []) {
      registerMarkReaction(rEntry, rx, 'reforge:');
    }
  }

  const resolveStateMarkerPrimaryBearer = (
    ownerUnitId: string,
    markerId: string | undefined
  ): string | undefined => {
    if (!markerId) return ownerUnitId;
    const st = stateMarkerStates.get(`${ownerUnitId}:${markerId}`);
    return st?.bearers[0];
  };

  const resolveBuffExpiresAtF = (
    mod: ModifierSpec,
    absF: number,
    sourceShackle: number
  ): number | null => {
    if (mod.permanent_min_shackle !== undefined && sourceShackle >= mod.permanent_min_shackle) {
      return null;
    }
    const dur = mod.duration_f;
    return dur !== undefined && dur < PERMANENT_DURATION_F ? absF + dur : null;
  };

  const trackAllyBuffApply = (
    targetUnitId: string,
    sourceUnitId: string,
    mod: ModifierSpec,
    expiresAtF: number | null
  ): void => {
    const key = `${targetUnitId}:${sourceUnitId}:${mod.id}`;
    const sourceShackle = rosterMap.get(sourceUnitId)?.shackle ?? 0;
    const maxStacks = resolveEffectiveStackMax(mod.stack, sourceShackle);
    const addStacks = mod.stack?.add_stacks ?? 1;
    const prev = liveAllyBuffStacks.get(key);
    let nextStacks: number;
    if (!prev || mod.stack?.reset_stacks_on_apply) {
      nextStacks = Math.min(maxStacks, addStacks);
    } else {
      nextStacks = Math.min(maxStacks, prev.stacks + addStacks);
    }
    const refresh = mod.stack?.refresh_on_add ?? true;
    const nextExp = !prev || refresh ? expiresAtF : prev.expiresAtF;
    liveAllyBuffStacks.set(key, {
      targetUnitId,
      sourceUnitId,
      modifierId: mod.id,
      stacks: nextStacks,
      maxStacks,
      expiresAtF: nextExp,
    });
    if (mod.attack_range_patch !== undefined) {
      if (!liveAllyRangePatchBuffs) {
        liveAllyRangePatchBuffs = new Map<string, LiveAllyRangePatchEntry>();
      }
      liveRangePatchSeqCounter += 1;
      liveAllyRangePatchBuffs.set(key, {
        key,
        targetUnitId,
        sourceUnitId,
        modifierId: mod.id,
        modifier: mod,
        expiresAtF: nextExp,
        appliedSeq: liveRangePatchSeqCounter,
      });
    }
  };

  const deleteLiveAllyRangePatch = (key: string): void => {
    if (liveAllyRangePatchBuffs && liveAllyRangePatchBuffs.size > 0) {
      liveAllyRangePatchBuffs.delete(key);
    }
  };

  // パッシブに attack_range_patch を持つユニットのみ事前収集（非対象編成では null 維持でゼロアロケーション）
  let activeRangePatchPassivesByUnit: Map<string, ModifierSpec[]> | null = null;
  for (const rEntry of roster.entries) {
    const conv = dataset.convicts[rEntry.convict_id];
    if (!conv || conv.passives.length === 0) continue;
    let list: ModifierSpec[] | undefined;
    for (const p of conv.passives) {
      if (p.attack_range_patch !== undefined && checkRequires(p.requires, rEntry).satisfied) {
        if (!list) list = [];
        list.push(p);
      }
    }
    if (list) {
      if (!activeRangePatchPassivesByUnit) {
        activeRangePatchPassivesByUnit = new Map<string, ModifierSpec[]>();
      }
      activeRangePatchPassivesByUnit.set(rEntry.convict_id, list);
    }
  }

  const buildSelfAttackRangeInput = (unitId: string, absF: number): AttackRangeResolutionInput => {
    const conv = dataset.convicts[unitId];
    const reforge = resolvedReforgeByUnit.get(unitId);
    const passiveMods = activeRangePatchPassivesByUnit?.get(unitId);
    if (!liveAllyRangePatchBuffs || liveAllyRangePatchBuffs.size === 0) {
      return {
        convict: conv,
        resolvedReforge: reforge,
        activePassiveModifiers: passiveMods,
      };
    }
    let activeBuffEntries: LiveAllyRangePatchEntry[] | undefined;
    for (const entry of liveAllyRangePatchBuffs.values()) {
      if (
        entry.targetUnitId === unitId &&
        (entry.expiresAtF === null || entry.expiresAtF > absF)
      ) {
        if (!activeBuffEntries) activeBuffEntries = [];
        activeBuffEntries.push(entry);
      }
    }
    if (activeBuffEntries && activeBuffEntries.length > 1) {
      activeBuffEntries.sort((a, b) => a.appliedSeq - b.appliedSeq);
    }
    return {
      convict: conv,
      resolvedReforge: reforge,
      activePassiveModifiers: passiveMods,
      activeBuffs: activeBuffEntries,
    };
  };

  const getLiveAllyBuffStackEntry = (
    targetUnitId: string,
    modifierId: string,
    absF: number,
    preferredSourceUnitId?: string
  ): LiveAllyBuffStackEntry | undefined => {
    if (preferredSourceUnitId) {
      const direct = liveAllyBuffStacks.get(`${targetUnitId}:${preferredSourceUnitId}:${modifierId}`);
      if (direct && (direct.expiresAtF === null || direct.expiresAtF > absF) && direct.stacks > 0) {
        return direct;
      }
    }
    for (const entry of liveAllyBuffStacks.values()) {
      if (
        entry.targetUnitId === targetUnitId &&
        entry.modifierId === modifierId &&
        (entry.expiresAtF === null || entry.expiresAtF > absF) &&
        entry.stacks > 0
      ) {
        return entry;
      }
    }
    return undefined;
  };

  const resolveSkillSlotLevelMult = (
    fallbackMult: number,
    levelMultipliers: readonly number[] | undefined,
    skillSlot: 'normal' | 'ult' | 'passive1' | 'passive2' | undefined,
    rosterEntry: RosterEntry | undefined
  ): number => {
    if (!levelMultipliers || levelMultipliers.length === 0 || !rosterEntry) {
      return fallbackMult;
    }
    const slotIdx = DOT_SKILL_SLOT_INDEX[skillSlot ?? 'ult'];
    const lv = rosterEntry.skills?.[slotIdx];
    if (typeof lv !== 'number' || !Number.isFinite(lv)) return fallbackMult;
    const idx = Math.max(0, Math.min(levelMultipliers.length - 1, Math.round(lv) - 1));
    return levelMultipliers[idx] ?? fallbackMult;
  };

  const applyCoreDamageToEnemyRuntime = (
    enemyId: string,
    coreDmgValue: number,
    absF: number,
    subF: number,
    priority: number,
    meta: {
      commandId: string;
      sourceUnitId: string;
      actionId: string;
      castAbsF: number;
      castSubF: number;
      seq: number;
    }
  ): number => {
    const rt = enemyRuntime.get(enemyId);
    if (!rt || rt.defeated || !rt.targetable || rt.coreState !== 'exposed') {
      return 0;
    }
    const appliedCoreDmg = Math.min(rt.currentCores, coreDmgValue);
    rt.currentCores = Math.max(0, rt.currentCores - coreDmgValue);
    if (appliedCoreDmg > 0) {
      rt.coreContributors.push({
        commandId: meta.commandId,
        sourceUnitId: meta.sourceUnitId,
        actionId: meta.actionId,
        castAbsF: meta.castAbsF,
        castSubF: meta.castSubF,
        effectAbsF: absF,
        effectSubF: subF,
        effectPriority: priority,
        seq: meta.seq,
        coreDamage: appliedCoreDmg,
      });
    }
    if (rt.currentCores === 0) {
      const breakDur = rt.spec.core_spec.break_duration_f;
      rt.coreState = 'broken';
      rt.breakEndF = absF + breakDur;
      insertSorted({
        id: allocId('break_start'),
        kind: 'core_break_start',
        enemyId,
        sourceCommandId: meta.commandId,
        sourceActor: meta.sourceUnitId,
        sourceActionId: meta.actionId,
        sourceCastAbsF: meta.castAbsF,
        sourceCastSubF: meta.castSubF,
        sourceSeq: meta.seq,
        contributors: rt.coreContributors.map((c) => ({ ...c })),
        breakDurationF: breakDur,
        abs_f: absF,
        sub_f: subF,
        priority: 30,
        seqOrder: allocSeq(),
      });
      insertSorted({
        id: allocId('break_end'),
        kind: 'core_break_end',
        enemyId,
        abs_f: absF + breakDur,
        sub_f: 0,
        priority: 9,
        seqOrder: allocSeq(),
      });
    }
    return appliedCoreDmg;
  };

  const findMostExposedCoreEnemyId = (absF: number): string | null => {
    let bestId: string | null = null;
    let bestCores = 0;
    for (const [enemyId, rt] of enemyRuntime.entries()) {
      if (activeSummons.has(enemyId)) continue;
      if (rt.defeated || !rt.targetable) continue;
      const re = rt.resolved;
      if (!re.reachable || absF < re.appearF || absF < re.targetableF) continue;
      if (re.defeatedF !== null && absF >= re.defeatedF) continue;
      if (rt.coreState !== 'exposed' || rt.currentCores <= 0) continue;
      if (
        rt.currentCores > bestCores ||
        (rt.currentCores === bestCores && bestId !== null && enemyId.localeCompare(bestId) < 0)
      ) {
        bestCores = rt.currentCores;
        bestId = enemyId;
      }
    }
    return bestId;
  };

  const collectGroundDropsAtTile = (
    actorId: string,
    pos: GridPos,
    absF: number,
    subF: number,
    commandId: string
  ): void => {
    const toCollect: ActiveGroundDropRuntime[] = [];
    for (const drop of activeGroundDrops.values()) {
      if (drop.pos.x !== pos.x || drop.pos.y !== pos.y) continue;
      if (drop.collector === 'caster' && drop.sourceUnitId !== actorId) continue;
      toCollect.push(drop);
    }
    for (const drop of toCollect) {
      activeGroundDrops.delete(drop.instanceId);
      finalEvents.push({
        id: allocId('drop_despawn'),
        kind: 'ground_drop_despawn',
        dropInstanceId: drop.instanceId,
        dropId: drop.dropId,
        sourceUnitId: drop.sourceUnitId,
        pos: { ...drop.pos },
        reason: 'collected',
        collectorUnitId: actorId,
        abs_f: absF,
        sub_f: subF,
        priority: 11,
        seqOrder: allocSeq(),
      });
      let coreTargetEnemyId: string | null = null;
      let coreDamageDealt = 0;
      if (drop.onCollectCoreDamage) {
        coreTargetEnemyId = findMostExposedCoreEnemyId(absF);
        if (coreTargetEnemyId) {
          coreDamageDealt = applyCoreDamageToEnemyRuntime(
            coreTargetEnemyId,
            drop.onCollectCoreDamage.value,
            absF,
            subF,
            12,
            {
              commandId,
              sourceUnitId: actorId,
              actionId: drop.dropId,
              castAbsF: absF,
              castSubF: subF,
              seq: 1,
            }
          );
        }
      }
      finalEvents.push({
        id: allocId('drop_collect'),
        kind: 'ground_drop_collect',
        dropInstanceId: drop.instanceId,
        dropId: drop.dropId,
        label: drop.label,
        sourceUnitId: drop.sourceUnitId,
        collectorUnitId: actorId,
        pos: { ...drop.pos },
        coreTargetEnemyId,
        coreDamageDealt,
        abs_f: absF,
        sub_f: subF,
        priority: 12,
        seqOrder: allocSeq(),
      });
    }
  };

  const spawnGroundDrop = (
    sourceUnitId: string,
    dropSpec: GroundDropSpawnSpec,
    pos: GridPos,
    absF: number,
    subF: number,
    priority: number,
    sourceSummonInstanceId?: string
  ): void => {
    const rEntry = rosterMap.get(sourceUnitId);
    if (!checkRequires(dropSpec.requires, rEntry).satisfied) {
      return;
    }
    let maxActive = dropSpec.max_active;
    if (dropSpec.max_active_by_ecb_level && dropSpec.max_active_by_ecb_level.length > 0) {
      const ecbLv = rEntry?.ecb_level ?? 0;
      if (ecbLv <= 0) return;
      const idx = Math.max(0, Math.min(dropSpec.max_active_by_ecb_level.length - 1, ecbLv - 1));
      maxActive = dropSpec.max_active_by_ecb_level[idx] ?? maxActive;
    }
    const matching = Array.from(activeGroundDrops.values()).filter(
      (d) => d.sourceUnitId === sourceUnitId && d.dropId === dropSpec.drop_id
    );
    if (matching.length >= maxActive) {
      if (dropSpec.overflow === 'reject') {
        return;
      }
      const excess = matching.length - maxActive + 1;
      for (let i = 0; i < excess; i += 1) {
        const oldest = matching[i];
        if (!oldest) continue;
        activeGroundDrops.delete(oldest.instanceId);
        finalEvents.push({
          id: allocId('drop_despawn'),
          kind: 'ground_drop_despawn',
          dropInstanceId: oldest.instanceId,
          dropId: oldest.dropId,
          sourceUnitId: oldest.sourceUnitId,
          pos: { ...oldest.pos },
          reason: 'replaced',
          abs_f: absF,
          sub_f: subF,
          priority,
          seqOrder: allocSeq(),
        });
      }
    }
    groundDropSeqCounter += 1;
    const dropInstanceId = `${dropSpec.drop_id}#${groundDropSeqCounter}`;
    const runtime: ActiveGroundDropRuntime = {
      instanceId: dropInstanceId,
      dropId: dropSpec.drop_id,
      label: dropSpec.label,
      sourceUnitId,
      pos: { x: pos.x, y: pos.y },
      spawnedAtF: absF,
      maxActive,
      collector: dropSpec.collector,
      onCollectCoreDamage: dropSpec.on_collect_core_damage,
      sourceSummonInstanceId,
    };
    activeGroundDrops.set(dropInstanceId, runtime);
    finalEvents.push({
      id: allocId('drop_spawn'),
      kind: 'ground_drop_spawn',
      dropInstanceId,
      dropId: dropSpec.drop_id,
      label: dropSpec.label,
      sourceUnitId,
      pos: { x: pos.x, y: pos.y },
      maxActive,
      sourceSummonInstanceId,
      abs_f: absF,
      sub_f: subF,
      priority,
      seqOrder: allocSeq(),
    });
    // 回収可能な味方が既にドロップマス上へ滞在している場合は即座に回収する
    for (const [allyId, allyPos] of liveAllyPosMap.entries()) {
      if (allyPos.x !== pos.x || allyPos.y !== pos.y) continue;
      if (dropSpec.collector === 'caster' && allyId !== sourceUnitId) continue;
      collectGroundDropsAtTile(allyId, pos, absF, subF, `stay_${dropInstanceId}`);
      break;
    }
  };

  const despawnEnemySummon = (
    summonInstanceId: string,
    absF: number,
    subF: number,
    priority: number,
    reason: 'expired' | 'replaced' | 'stack_zero'
  ): void => {
    const sum = activeSummons.get(summonInstanceId);
    if (!sum) return;
    activeSummons.delete(summonInstanceId);
    const rt = enemyRuntime.get(summonInstanceId);
    if (rt) {
      rt.defeated = true;
      rt.targetable = false;
      rt.markExpiry.clear();
    }
    for (const [sKey, sess] of activeDotSessions.entries()) {
      if (sess.enemyId === summonInstanceId) {
        activeDotSessions.delete(sKey);
      }
    }
    finalEvents.push({
      id: allocId('summon_despawn'),
      kind: 'enemy_summon_despawn',
      summonInstanceId: sum.instanceId,
      summonId: sum.summonId,
      sourceUnitId: sum.sourceUnitId,
      pos: { ...sum.pos },
      reason,
      auraFieldInstanceId: sum.auraFieldInstanceId,
      abs_f: absF,
      sub_f: subF,
      priority,
      seqOrder: allocSeq(),
    });
    if (sum.onDespawnDrop) {
      spawnGroundDrop(
        sum.sourceUnitId,
        sum.onDespawnDrop,
        sum.pos,
        absF,
        subF,
        priority + 1,
        sum.instanceId
      );
    }
  };

  const getAliveTargetableEnemyIdsAt = (absF: number): string[] => {
    const base = waveResolution.enemies
      .filter((re) => {
        const rt = enemyRuntime.get(re.instanceId);
        return (
          re.reachable &&
          absF >= re.appearF &&
          absF >= re.targetableF &&
          (re.defeatedF === null || absF < re.defeatedF) &&
          (!rt || (!rt.defeated && rt.targetable))
        );
      })
      .map((re) => re.instanceId);
    for (const sum of activeSummons.values()) {
      const rt = enemyRuntime.get(sum.instanceId);
      if (rt && !rt.defeated && rt.targetable) {
        base.push(sum.instanceId);
      }
    }
    return base;
  };

  const resolveEnemiesInTilesAt = (
    tiles: readonly GridPos[],
    absF: number,
    includeSummons = true
  ): string[] => {
    const tileSet = new Set(tiles.map((t) => `${t.x},${t.y}`));
    const result: string[] = [];
    for (const re of waveResolution.enemies) {
      if (!re.reachable || absF < re.appearF || absF < re.targetableF) continue;
      if (re.defeatedF !== null && absF >= re.defeatedF) continue;
      const rt = enemyRuntime.get(re.instanceId);
      if (rt && (rt.defeated || !rt.targetable)) continue;
      const pos = toGridPos(getEnemyPositionAt(re.enemy, absF, re.path));
      const footprint = getFootprintTiles(pos, re.enemy.size, re.enemy.footprint);
      if (footprint.some((ft) => tileSet.has(`${ft.x},${ft.y}`))) {
        result.push(re.instanceId);
      }
    }
    if (includeSummons) {
      for (const sum of activeSummons.values()) {
        const rt = enemyRuntime.get(sum.instanceId);
        if (!rt || rt.defeated || !rt.targetable) continue;
        if (tileSet.has(`${sum.pos.x},${sum.pos.y}`)) {
          result.push(sum.instanceId);
        }
      }
    }
    return result;
  };

  const executeFollowUpSpec = (
    ownerUnitId: string,
    fu: MarkConsumeFollowUpAttackSpec,
    absF: number,
    subF: number,
    priority: number,
    meta: {
      commandId: string;
      triggerActionId: string;
      castAbsF: number;
      castSubF: number;
      consumedEnemyId?: string;
      originSummonInstanceId?: string;
    }
  ): void => {
    const ownerEntry = rosterMap.get(ownerUnitId);
    const ownerConvict = dataset.convicts[ownerUnitId];
    const ownerReforge = resolvedReforgeByUnit.get(ownerUnitId);
    const shackle = ownerEntry?.shackle ?? 0;

    let originPos: GridPos | null = null;
    if (fu.origin === 'summon') {
      const targetSum =
        (meta.originSummonInstanceId ? activeSummons.get(meta.originSummonInstanceId) : undefined) ??
        Array.from(activeSummons.values()).find(
          (s) =>
            s.sourceUnitId === ownerUnitId &&
            (!fu.origin_summon_id || s.summonId === fu.origin_summon_id)
        );
      if (!targetSum) return;
      originPos = { ...targetSum.pos };
    } else if (fu.origin === 'consumed_enemy' && meta.consumedEnemyId) {
      const sum = activeSummons.get(meta.consumedEnemyId);
      if (sum) {
        originPos = { ...sum.pos };
      } else {
        const re = waveResolution.enemyById[meta.consumedEnemyId];
        if (re) {
          originPos = toGridPos(getEnemyPositionAt(re.enemy, absF, re.path));
        }
      }
    } else {
      originPos = liveAllyPosMap.get(ownerUnitId) ?? { x: 0, y: 0 };
    }
    if (!originPos) return;

    const effectiveArea = resolvePatchedActionArea(
      fu.action_id,
      fu.area,
      fu.area_shackle_overrides,
      shackle,
      ownerReforge
    );
    const affectedTiles = resolveAreaTiles(effectiveArea, {
      anchor: originPos,
      board: stage.grid,
      ...(effectiveArea === 'self_attack_range'
        ? { selfAttackRange: buildSelfAttackRangeInput(ownerUnitId, absF) }
        : {}),
    });
    const targetEnemyIds = resolveEnemiesInTilesAt(affectedTiles, absF, true);

    // scale_of_action_id + scale_ratio_by_ecb_level による元アクション倍率の係数継承
    let resolvedMult: number;
    if (fu.scale_of_action_id && ownerConvict) {
      const baseAction = ownerConvict.actions.find((a) => a.id === fu.scale_of_action_id);
      let baseDmgMult = fu.damage.mult;
      if (baseAction) {
        for (const step of baseAction.events) {
          const dmgEff = step.effects.find(
            (e): e is Extract<EffectAtom, { type: 'dmg' }> => e.type === 'dmg'
          );
          if (dmgEff) {
            baseDmgMult = resolveSkillSlotLevelMult(
              dmgEff.mult,
              dmgEff.level_multipliers,
              dmgEff.skill_slot,
              ownerEntry
            );
            break;
          }
        }
      }
      let ratio = fu.scale_ratio ?? 1;
      if (fu.scale_ratio_by_ecb_level && fu.scale_ratio_by_ecb_level.length > 0) {
        const ecbLv = ownerEntry?.ecb_level ?? 0;
        if (ecbLv <= 0) {
          ratio = 0;
        } else {
          const idx = Math.max(
            0,
            Math.min(fu.scale_ratio_by_ecb_level.length - 1, Math.round(ecbLv) - 1)
          );
          ratio = fu.scale_ratio_by_ecb_level[idx] ?? ratio;
        }
      }
      resolvedMult = Math.round(baseDmgMult * ratio * 1_000_000) / 1_000_000;
    } else {
      resolvedMult = resolveSkillSlotLevelMult(
        fu.damage.mult,
        fu.damage.level_multipliers,
        fu.damage.skill_slot,
        ownerEntry
      );
    }
    const casterPos = liveAllyPosMap.get(ownerUnitId) ?? originPos;

    insertSorted({
      id: allocId('followup_dmg'),
      kind: 'effect_hit',
      commandId: meta.commandId,
      actor: ownerUnitId,
      actionId: fu.action_id,
      actionCategory: fu.damage.action_category,
      castAbsF: meta.castAbsF,
      castSubF: meta.castSubF,
      seq: 1,
      area: effectiveArea,
      casterPos: { ...casterPos },
      targetPos: { ...originPos },
      affectedTiles,
      targetEnemyIds,
      effect: {
        type: 'dmg',
        pri: priority,
        mult: resolvedMult,
        skill_slot: fu.scale_of_action_id ? undefined : fu.damage.skill_slot,
        level_multipliers: fu.scale_of_action_id ? undefined : fu.damage.level_multipliers,
        defense_kind: fu.damage.defense_kind,
        damage_tags: [...fu.damage.damage_tags],
        crit_mode: fu.damage.can_crit ? 'allowed' : 'requires_enable',
        can_crit: fu.damage.can_crit,
        guaranteed_crit: fu.damage.guaranteed_crit,
      },
      abs_f: absF,
      sub_f: subF,
      priority,
      seqOrder: allocSeq(),
    });

    if (fu.reapply_mark) {
      insertSorted({
        id: allocId('followup_mark'),
        kind: 'effect_hit',
        commandId: meta.commandId,
        actor: ownerUnitId,
        actionId: fu.action_id,
        actionCategory: fu.damage.action_category,
        castAbsF: meta.castAbsF,
        castSubF: meta.castSubF,
        seq: 1,
        area: effectiveArea,
        casterPos: { ...casterPos },
        targetPos: { ...originPos },
        affectedTiles,
        targetEnemyIds,
        effect: {
          type: 'mark',
          pri: priority + 1,
          tag: fu.reapply_mark.tag,
          duration_f: fu.reapply_mark.duration_f,
          max_stacks: fu.reapply_mark.max_stacks,
        },
        abs_f: absF,
        sub_f: subF,
        priority: priority + 1,
        seqOrder: allocSeq(),
      });
    }

    for (const pd of fu.post_debuffs ?? []) {
      if (!checkRequires(pd.modifier.requires, ownerEntry).satisfied) continue;
      let valMult = 1;
      for (const sm of pd.value_shackle_multipliers ?? []) {
        if (shackle >= sm.min_shackle) {
          valMult = sm.multiplier;
        }
      }
      const scaledMod: ModifierSpec =
        valMult === 1
          ? pd.modifier
          : {
              ...pd.modifier,
              ...(pd.modifier.value !== undefined ? { value: pd.modifier.value * valMult } : {}),
              ...(pd.modifier.values_by_level !== undefined
                ? { values_by_level: pd.modifier.values_by_level.map((v) => v * valMult) }
                : {}),
            };
      const expF = resolveBuffExpiresAtF(scaledMod, absF, shackle);
      if (targetEnemyIds.length > 0) {
        insertSorted({
          id: allocId('followup_debuff'),
          kind: 'buff_apply',
          commandId: meta.commandId,
          actionId: fu.action_id,
          castAbsF: meta.castAbsF,
          castSubF: meta.castSubF,
          sourceUnitId: ownerUnitId,
          sourceType: scaledMod.source_type ?? 'convict',
          targetScope: 'enemy',
          targetUnitIds: [...targetEnemyIds],
          modifier: scaledMod,
          expiresAtF: expF,
          abs_f: absF,
          sub_f: subF,
          priority: priority + 1,
          seqOrder: allocSeq(),
        });
      }
    }
  };

  const executeMarkReactionFollowUp = (
    ownerUnitId: string,
    reaction: MarkConsumeReactionSpec,
    absF: number,
    subF: number,
    priority: number,
    meta: {
      commandId: string;
      triggerActionId: string;
      castAbsF: number;
      castSubF: number;
      consumedEnemyId?: string;
      originSummonInstanceId?: string;
    }
  ): void => {
    if (!reaction.follow_up) return;
    executeFollowUpSpec(ownerUnitId, reaction.follow_up, absF, subF, priority, meta);
  };

  const fireMarkReactions = (
    triggerEvent: 'consume' | 'apply',
    enemyId: string,
    tag: string,
    actorUnitId: string,
    absF: number,
    subF: number,
    priority: number,
    commandId?: string,
    actionId?: string
  ): void => {
    const reactions =
      triggerEvent === 'consume'
        ? markConsumeReactionsByTag.get(tag)
        : markApplyReactionsByTag.get(tag);
    if (!reactions || reactions.length === 0) return;

    const fpsWindow = dataset.rules.fps;
    for (const reg of reactions) {
      const rx = reg.spec;
      // 同一フレーム無限再帰防止ガード
      if (inProgressReactions.has(reg.key)) continue;
      const frameGuardKey = `${absF}:${subF}:${reg.key}`;
      const frameCount = reactionTriggersByFrame.get(frameGuardKey) ?? 0;
      if (frameCount >= rx.max_triggers_per_frame) continue;

      // 15fps 決定論的スライディング窓による秒間最大発火回数制限（直近 15F 未満の発火回数 < max_triggers_per_sec）
      if (rx.max_triggers_per_sec !== undefined) {
        const history = reactionTriggerFrames.get(reg.key);
        if (history && history.length > 0) {
          let recentCount = 0;
          for (let i = history.length - 1; i >= 0; i -= 1) {
            const prevF = history[i]!;
            if (absF - prevF < fpsWindow) {
              recentCount += 1;
            } else {
              break;
            }
          }
          if (recentCount >= rx.max_triggers_per_sec) continue;
        }
      }

      if (rx.trigger_action_ids && rx.trigger_action_ids.length > 0) {
        if (!actionId || !rx.trigger_action_ids.includes(actionId)) continue;
      }

      // consumer_filter チェック
      if (rx.consumer_filter === 'caster' && actorUnitId !== reg.ownerUnitId) {
        continue;
      }
      if (rx.consumer_filter === 'state_marker_bearer') {
        const expectedBearer = resolveStateMarkerPrimaryBearer(
          reg.ownerUnitId,
          rx.consumer_state_marker_id
        );
        if (!expectedBearer || actorUnitId !== expectedBearer) continue;
      }

      // 必須召喚物チェック
      let matchedSummon: ActiveEnemySummonRuntime | undefined;
      if (rx.require_active_summon_id) {
        matchedSummon = Array.from(activeSummons.values()).find(
          (s) => s.sourceUnitId === reg.ownerUnitId && s.summonId === rx.require_active_summon_id
        );
        if (!matchedSummon) continue;
      }

      // スタックバフ消費チェック
      let stackHolderId: string | undefined;
      let stackEntry: LiveAllyBuffStackEntry | undefined;
      let reachedZero = false;
      if (rx.consume_stack_buff_id) {
        stackHolderId =
          rx.consumer_state_marker_id !== undefined
            ? resolveStateMarkerPrimaryBearer(reg.ownerUnitId, rx.consumer_state_marker_id)
            : actorUnitId;
        if (!stackHolderId) continue;
        stackEntry = getLiveAllyBuffStackEntry(
          stackHolderId,
          rx.consume_stack_buff_id,
          absF,
          reg.ownerUnitId
        );
        if (!stackEntry || stackEntry.stacks <= 0) continue;
      }

      inProgressReactions.add(reg.key);
      reactionTriggersByFrame.set(frameGuardKey, frameCount + 1);
      if (rx.max_triggers_per_sec !== undefined) {
        const history = reactionTriggerFrames.get(reg.key) ?? [];
        history.push(absF);
        reactionTriggerFrames.set(reg.key, history);
      }
      try {
        if (stackEntry && stackHolderId && rx.consume_stack_buff_id) {
          const consumedAmt = Math.min(stackEntry.stacks, rx.consume_stack_amount);
          stackEntry.stacks = Math.max(0, stackEntry.stacks - consumedAmt);
          const remaining = stackEntry.stacks;
          reachedZero = remaining === 0;
          finalEvents.push({
            id: allocId('stack_consume'),
            kind: 'buff_stack_consume',
            sourceUnitId: stackEntry.sourceUnitId,
            modifierId: stackEntry.modifierId,
            targetUnitId: stackHolderId,
            amount: consumedAmt,
            remainingStacks: remaining,
            triggerMarkTag: tag,
            triggerEnemyId: enemyId,
            abs_f: absF,
            sub_f: subF,
            priority: priority,
            seqOrder: allocSeq(),
          });
          if (reachedZero) {
            const depletedKey = `${stackHolderId}:${stackEntry.sourceUnitId}:${stackEntry.modifierId}`;
            liveAllyBuffStacks.delete(depletedKey);
            deleteLiveAllyRangePatch(depletedKey);
            insertSorted({
              id: allocId('stack_zero_exp'),
              kind: 'buff_expire',
              sourceUnitId: stackEntry.sourceUnitId,
              modifierId: stackEntry.modifierId,
              targetUnitId: stackHolderId,
              isEnemyDebuff: false,
              force: true,
              abs_f: absF,
              sub_f: subF,
              priority: priority + 3,
              seqOrder: allocSeq(),
            });
          }
        }

        const prevTotal = reactionTotalConsumes.get(reg.key) ?? 0;
        const nextTotal = prevTotal + 1;
        reactionTotalConsumes.set(reg.key, nextTotal);
        const ownerShackle = reg.rosterEntry.shackle ?? 0;

        // 消費／付与ごとの永続／時限スタックバフ付与
        for (const buffSpec of rx.on_consume_buffs ?? []) {
          if (!checkRequires(buffSpec.modifier.requires, reg.rosterEntry).satisfied) continue;
          let targetIds: string[];
          if (buffSpec.target === 'caster') {
            targetIds = [reg.ownerUnitId];
          } else if (buffSpec.target === 'team') {
            targetIds = roster.entries.map((r) => r.convict_id);
          } else {
            const bId = resolveStateMarkerPrimaryBearer(
              reg.ownerUnitId,
              buffSpec.target_state_marker_id ?? rx.consumer_state_marker_id
            );
            targetIds = bId ? [bId] : [];
          }
          if (targetIds.length === 0) continue;
          const expF = resolveBuffExpiresAtF(buffSpec.modifier, absF, ownerShackle);
          insertSorted({
            id: allocId('rx_buff'),
            kind: 'buff_apply',
            commandId,
            actionId: actionId ?? rx.id,
            castAbsF: absF,
            castSubF: subF,
            sourceUnitId: reg.ownerUnitId,
            sourceType: buffSpec.modifier.source_type ?? 'convict',
            targetScope: buffSpec.target === 'team' ? 'team' : 'ally',
            targetUnitIds: targetIds,
            modifier: buffSpec.modifier,
            expiresAtF: expF,
            abs_f: absF,
            sub_f: subF,
            priority: priority,
            seqOrder: allocSeq(),
          });
        }

        // N スタック消費ごとの EG 供給
        for (const egSpec of rx.every_n_consumes_energy ?? []) {
          if (!checkRequires(egSpec.requires, reg.rosterEntry).satisfied) continue;
          if (nextTotal % egSpec.every_n !== 0) continue;
          const targetSet = new Set<string>();
          for (const t of egSpec.targets) {
            if (t === 'caster') {
              targetSet.add(reg.ownerUnitId);
            } else {
              const bId = resolveStateMarkerPrimaryBearer(
                reg.ownerUnitId,
                egSpec.target_state_marker_id ?? rx.consumer_state_marker_id
              );
              if (bId) targetSet.add(bId);
            }
          }
          const targetUnitIds = Array.from(targetSet);
          if (targetUnitIds.length > 0) {
            insertSorted({
              id: allocId('rx_eg'),
              kind: 'energy_gain',
              sourceUnitId: reg.ownerUnitId,
              sourceType: 'convict',
              commandId,
              actionId: actionId ?? rx.id,
              castAbsF: absF,
              castSubF: subF,
              targetUnitIds,
              amount: egSpec.amount,
              label: egSpec.label,
              abs_f: absF,
              sub_f: subF,
              priority: priority,
              seqOrder: allocSeq(),
            });
          }
        }

        // 追撃アクション発火（例: 【護衛行動】、ビアンカ専属『裁決の眼』特殊【フォーカス】）
        if (rx.follow_up) {
          executeMarkReactionFollowUp(reg.ownerUnitId, rx, absF, subF, priority + 1, {
            commandId: commandId ?? `rx_${rx.id}_${absF}`,
            triggerActionId: actionId ?? rx.id,
            castAbsF: absF,
            castSubF: subF,
            consumedEnemyId: enemyId,
            originSummonInstanceId: matchedSummon?.instanceId,
          });
        }

        // スタック 0 到達時の召喚物即消滅（追撃ヒット・マーク再付与後の pri + 3 で消滅）
        if (reachedZero && rx.despawn_summon_id_on_zero) {
          const toDespawn = Array.from(activeSummons.values()).filter(
            (s) =>
              s.sourceUnitId === reg.ownerUnitId && s.summonId === rx.despawn_summon_id_on_zero
          );
          for (const sum of toDespawn) {
            insertSorted({
              kind: '__enemy_summon_expire',
              summonInstanceId: sum.instanceId,
              reason: 'stack_zero',
              abs_f: absF,
              sub_f: subF,
              priority: priority + 3,
              seqOrder: allocSeq(),
            });
          }
        }
      } finally {
        inProgressReactions.delete(reg.key);
      }
    }
  };

  const executeMarkConsume = (
    enemyId: string,
    tag: string,
    consumerUnitId: string,
    sourceUnitId: string,
    absF: number,
    subF: number,
    priority: number,
    triggerKind: 'periodic_auto' | 'action' | 'manual',
    stacksRequested = 1,
    commandId?: string,
    actionId?: string,
    sourceMeta?: {
      sourceModifierId?: string;
      sourceLabel?: LocalizedText;
    }
  ): boolean => {
    const rt = enemyRuntime.get(enemyId);
    if (!rt || rt.defeated || !rt.targetable) return false;
    if (!rt.markExpiry.has(tag)) return false;
    const markExp = rt.markExpiry.get(tag);
    if (markExp !== null && markExp !== undefined && markExp <= absF) {
      rt.markExpiry.delete(tag);
      return false;
    }

    // マークを消去（現実装は単一マーク消去を即時記録）
    rt.markExpiry.delete(tag);
    finalEvents.push({
      id: allocId('mark_consume'),
      kind: 'mark_consume',
      enemyId,
      tag,
      consumerUnitId,
      sourceUnitId,
      commandId,
      actionId,
      ...(sourceMeta?.sourceModifierId !== undefined
        ? { sourceModifierId: sourceMeta.sourceModifierId }
        : {}),
      ...(sourceMeta?.sourceLabel !== undefined ? { sourceLabel: sourceMeta.sourceLabel } : {}),
      triggerKind,
      stacksConsumed: stacksRequested,
      abs_f: absF,
      sub_f: subF,
      priority,
      seqOrder: allocSeq(),
    });

    fireMarkReactions(
      'consume',
      enemyId,
      tag,
      consumerUnitId,
      absF,
      subF,
      priority,
      commandId,
      actionId
    );
    return true;
  };

  // 15fps 実機規則：周期マーク消去は小数累積丸めではなく整数切り上げ固定ステップ（stepF = max(1, ceil(interval_frames))）で刻む。
  // 初回発火は originF + (initial_delay_f ?? stepF)、以後は firstF + (tickIndex - 1) * stepF の決定論的等差数列。
  const schedulePeriodicMarkConsumerTick = (
    rt: PeriodicMarkConsumerRuntime,
    tickIndex: number
  ): void => {
    const stepF = Math.max(1, Math.ceil(rt.spec.interval_frames));
    const firstDelayF = rt.spec.initial_delay_f ?? stepF;
    const tickF = rt.startF + firstDelayF + (tickIndex - 1) * stepF;
    if (tickF < 0 || tickF > chartEndF) return;
    insertSorted({
      kind: '__periodic_mark_consume',
      consumerKey: rt.key,
      sessionSeq: rt.sessionSeq,
      tickIndex,
      abs_f: tickF,
      sub_f: tickF === rt.startF ? rt.startSubF : 0,
      priority: 35,
      seqOrder: allocSeq(),
    });
  };

  const defaultActorFilterForEvent = (
    event: CrimebrandTriggerEvent
  ): CrimebrandTriggerActorFilter => {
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
  };

  const matchesTriggerActor = (
    filter: CrimebrandTriggerActorFilter,
    triggerActorId: string,
    bearerId: string
  ): boolean => {
    switch (filter) {
      case 'chief':
        return triggerActorId === 'chief';
      case 'bearer':
        return triggerActorId === bearerId;
      case 'any_ally':
        return triggerActorId !== 'chief' && rosterMap.has(triggerActorId);
      case 'any':
        return true;
    }
  };

  const resolveTriggerTargetUnits = (
    scope: CrimebrandTriggerTargetScope,
    bearerId: string,
    triggerTargetId: string | undefined,
    evalF: number
  ): { targetScope: ModifierSpec['scope']; targetUnitIds: string[]; resolveEnemiesAtApply?: boolean } => {
    switch (scope) {
      case 'self':
        return { targetScope: 'self', targetUnitIds: [bearerId] };
      case 'team':
        return {
          targetScope: 'team',
          targetUnitIds: roster.entries.map((r) => r.convict_id),
        };
      case 'other_allies':
        return {
          targetScope: 'other_allies',
          targetUnitIds: roster.entries
            .filter((r) => r.convict_id !== bearerId)
            .map((r) => r.convict_id),
        };
      case 'other_allies_3x3': {
        const bearerPos = liveAllyPosMap.get(bearerId);
        if (!bearerPos) {
          return { targetScope: 'other_allies', targetUnitIds: [] };
        }
        const inRange: string[] = [];
        for (const r of roster.entries) {
          if (r.convict_id === bearerId) continue;
          const pos = liveAllyPosMap.get(r.convict_id);
          if (!pos) continue;
          if (Math.max(Math.abs(pos.x - bearerPos.x), Math.abs(pos.y - bearerPos.y)) <= 1) {
            inRange.push(r.convict_id);
          }
        }
        return { targetScope: 'other_allies', targetUnitIds: inRange };
      }
      case 'enemies_all':
        return {
          targetScope: 'all_enemies',
          targetUnitIds: getAliveTargetableEnemyIdsAt(evalF),
          resolveEnemiesAtApply: true,
        };
      case 'trigger_target': {
        if (!triggerTargetId) {
          return { targetScope: 'enemy', targetUnitIds: [] };
        }
        if (waveResolution.enemyById[triggerTargetId] || activeSummons.has(triggerTargetId)) {
          return { targetScope: 'enemy', targetUnitIds: [triggerTargetId] };
        }
        if (rosterMap.has(triggerTargetId)) {
          return { targetScope: 'ally', targetUnitIds: [triggerTargetId] };
        }
        return { targetScope: 'enemy', targetUnitIds: [] };
      }
    }
  };

  // イベント起動型刻印トリガーを検査・展開する（生成イベントから再帰発火させないことで無限連鎖を遮断）
  const fireCrimebrandTriggers = (
    triggerEvent: CrimebrandTriggerEvent,
    evAbsF: number,
    evSubF: number,
    triggerActorId: string,
    triggerCommandId: string | undefined,
    triggerActionId: string | undefined,
    triggerTargetId: string | undefined
  ): void => {
    const firedUniqueThisEvent = new Set<string>();

    for (const entry of roster.entries) {
      const bearerId = entry.convict_id;
      for (const cbId of entry.crimebrands) {
        const cb = dataset.crimebrands[cbId];
        if (!cb) continue;
        const structuredTriggers = getStructuredCrimebrandTriggers(cb);
        if (structuredTriggers.length === 0) continue;

        for (let tIdx = 0; tIdx < structuredTriggers.length; tIdx += 1) {
          const trig = structuredTriggers[tIdx];
          if (!trig || trig.event !== triggerEvent) continue;
          if (!checkRequires(trig.requires, entry).satisfied) continue;

          const actorFilter = trig.actor_filter ?? defaultActorFilterForEvent(trig.event);
          if (!matchesTriggerActor(actorFilter, triggerActorId, bearerId)) continue;

          const cdKey = `${bearerId}:${cb.id}:${tIdx}`;
          const prevFiredF = lastCrimebrandTriggerF.get(cdKey);
          if (trig.cooldown_f > 0 && prevFiredF !== undefined && evAbsF - prevFiredF < trig.cooldown_f) {
            continue;
          }

          const uniqueEventKey = `${cb.id}:${tIdx}`;
          if (cb.unique_in_team && firedUniqueThisEvent.has(uniqueEventKey)) {
            continue;
          }

          lastCrimebrandTriggerF.set(cdKey, evAbsF);
          if (cb.unique_in_team) {
            firedUniqueThisEvent.add(uniqueEventKey);
          }

          const applyF = evAbsF + trig.delay_f;
          const applySubF = trig.delay_f === 0 ? evSubF : 0;
          const uniqueGroupKey = cb.unique_in_team ? cb.id : undefined;

          if (trig.energy_gain !== undefined && trig.energy_gain !== 0) {
            const energyScope: CrimebrandTriggerTargetScope =
              trig.target_scope === 'enemies_all' ? 'self' : trig.target_scope;
            const resolvedEnergyTargets = resolveTriggerTargetUnits(
              energyScope,
              bearerId,
              triggerTargetId,
              applyF
            );
            const targetUnitIds =
              resolvedEnergyTargets.targetUnitIds.length > 0
                ? resolvedEnergyTargets.targetUnitIds
                : [bearerId];
            insertSorted({
              id: allocId('cb_en'),
              kind: 'energy_gain',
              sourceUnitId: bearerId,
              sourceType: 'crimebrand',
              crimebrandId: cb.id,
              triggerEvent,
              commandId: triggerCommandId,
              actionId: triggerActionId,
              castAbsF: evAbsF,
              castSubF: evSubF,
              targetUnitIds,
              amount: trig.energy_gain,
              label: cb.name,
              abs_f: applyF,
              sub_f: applySubF,
              priority: 50,
              seqOrder: allocSeq(),
            });
          }

          if (trig.move_count_gain !== undefined && trig.move_count_gain > 0) {
            insertSorted({
              id: allocId('cb_mv'),
              kind: 'move_count_gain',
              sourceType: 'crimebrand',
              sourceId: trig.id ?? `${cb.id}:trig_${tIdx}`,
              sourceUnitId: bearerId,
              crimebrandId: cb.id,
              commandId: triggerCommandId,
              actionId: triggerActionId,
              amount: trig.move_count_gain,
              allowOverflow: Boolean(trig.allow_move_overflow ?? cb.allow_move_overflow),
              label: cb.name,
              abs_f: applyF,
              sub_f: applySubF,
              priority: 50,
              seqOrder: allocSeq(),
            });
          }

          const buffPriority =
            (triggerEvent === 'on_core_break' ||
              triggerEvent === 'on_damage_dealt' ||
              triggerEvent === 'on_normal_attack') &&
            trig.delay_f === 0
              ? 40
              : 15;
          const resolvedTargets = resolveTriggerTargetUnits(
            trig.target_scope,
            bearerId,
            triggerTargetId,
            applyF
          );

          for (const mod of trig.modifiers) {
            if (!checkRequires(mod.requires, entry).satisfied) continue;
            const rawDuration =
              trig.duration_f !== undefined ? trig.duration_f : mod.duration_f;
            const expiresAtF =
              rawDuration !== null && rawDuration !== undefined && rawDuration < PERMANENT_DURATION_F
                ? applyF + rawDuration
                : null;
            const effectiveMod: ModifierSpec = {
              ...mod,
              source_type: mod.source_type ?? 'crimebrand',
              scope: resolvedTargets.targetScope,
              duration_f:
                rawDuration === null
                  ? PERMANENT_DURATION_F
                  : rawDuration !== undefined
                    ? rawDuration
                    : mod.duration_f,
              stack:
                mod.stack ??
                (trig.max_stacks > 1
                  ? { max: trig.max_stacks, refresh_on_add: trig.refresh_on_add }
                  : { max: 1, refresh_on_add: trig.refresh_on_add }),
            };

            if (resolvedTargets.targetUnitIds.length === 0 && !resolvedTargets.resolveEnemiesAtApply) {
              continue;
            }

            insertSorted({
              id: allocId('cb_trig'),
              kind: 'buff_apply',
              commandId: triggerCommandId,
              actionId: triggerActionId,
              castAbsF: evAbsF,
              castSubF: evSubF,
              sourceUnitId: bearerId,
              sourceType: 'crimebrand',
              crimebrandId: cb.id,
              triggerEvent,
              uniqueGroupKey,
              resolveEnemiesAtApply: trig.delay_f > 0 ? resolvedTargets.resolveEnemiesAtApply : false,
              targetScope: resolvedTargets.targetScope,
              targetUnitIds: resolvedTargets.targetUnitIds,
              modifier: effectiveMod,
              expiresAtF,
              abs_f: applyF,
              sub_f: applySubF,
              priority: buffPriority,
              seqOrder: allocSeq(),
            });
          }
        }
      }
    }
  };

  // コンビクト EventBus リスナー（例: POTESTAS_CAST で L.L. 3枷 全味方 ATK+3% 永続最大5層）をデータ駆動発火
  const fireConvictListeners = (
    topic: EventBusTopic,
    evAbsF: number,
    evSubF: number,
    triggerCommandId?: string,
    triggerActionId?: string,
    triggerTargetId?: string
  ): void => {
    for (const entry of roster.entries) {
      const uid = entry.convict_id;
      const convict = dataset.convicts[uid];
      if (!convict || !convict.listeners || convict.listeners.length === 0) continue;
      const suppressedMods = suppressedModifierIdsByUnit.get(uid);
      for (const listener of convict.listeners) {
        if (listener.on !== topic) continue;
        if (!checkRequires(listener.requires, entry).satisfied) continue;
        const cdKey = `${uid}:${listener.id}`;
        const prevFiredF = lastConvictListenerF.get(cdKey);
        if (listener.icd_f > 0 && prevFiredF !== undefined && evAbsF - prevFiredF < listener.icd_f) {
          continue;
        }
        lastConvictListenerF.set(cdKey, evAbsF);

        const mod = listener.emit.modifier;
        if (!mod) continue;
        if (suppressedMods?.has(mod.id)) continue;
        if (!checkRequires(mod.requires, entry).satisfied) continue;

        const delayF = listener.emit.delay_f ?? 0;
        const applyF = evAbsF + delayF;
        const applySubF = delayF === 0 ? evSubF : 0;
        const expiresAtF =
          mod.duration_f !== undefined && mod.duration_f < PERMANENT_DURATION_F
            ? applyF + mod.duration_f
            : null;
        let targetUnitIds: string[] = [];
        let resolveEnemiesAtApply = false;
        if (mod.scope === 'self') {
          targetUnitIds = [uid];
        } else if (mod.scope === 'team') {
          targetUnitIds = roster.entries.map((r) => r.convict_id);
        } else if (mod.scope === 'other_allies') {
          targetUnitIds = roster.entries
            .filter((r) => r.convict_id !== uid)
            .map((r) => r.convict_id);
        } else if (mod.scope === 'ally') {
          if (triggerTargetId && rosterMap.has(triggerTargetId)) {
            targetUnitIds = [triggerTargetId];
          }
        } else if (mod.scope === 'all_enemies') {
          targetUnitIds = getAliveTargetableEnemyIdsAt(applyF);
          resolveEnemiesAtApply = delayF > 0;
        } else if (triggerTargetId && enemyRuntime.has(triggerTargetId)) {
          targetUnitIds = [triggerTargetId];
        }

        if (targetUnitIds.length === 0 && !resolveEnemiesAtApply) continue;

        insertSorted({
          id: allocId('listener'),
          kind: 'buff_apply',
          commandId: triggerCommandId,
          actionId: triggerActionId,
          castAbsF: evAbsF,
          castSubF: evSubF,
          sourceUnitId: uid,
          sourceType: mod.source_type ?? 'convict',
          resolveEnemiesAtApply,
          targetScope: mod.scope,
          targetUnitIds,
          modifier: mod,
          expiresAtF,
          transferTargetUnitId: mod.stat_transfer?.source === 'caster' ? uid : undefined,
          abs_f: applyF,
          sub_f: applySubF,
          priority: topic === 'POTESTAS_CAST' && delayF === 0 ? 15 : 40,
          seqOrder: allocSeq(),
        });
      }
    }
  };

  const stageReactiveMoveRecoveryState = new Map<string, { count: number; lastF: number }>();
  const fireStageMoveRecoveryTriggers = (
    trigger: 'on_core_break' | 'on_enemy_defeat',
    evAbsF: number,
    evSubF: number
  ): void => {
    for (const spec of activeStageMoveRecoverySpecs) {
      if (spec.trigger !== trigger) continue;
      const st = stageReactiveMoveRecoveryState.get(spec.id) ?? {
        count: 0,
        lastF: Number.NEGATIVE_INFINITY,
      };
      if (spec.max_triggers !== undefined && st.count >= spec.max_triggers) continue;
      if (spec.cooldown_f > 0 && evAbsF - st.lastF < spec.cooldown_f) continue;
      st.count += 1;
      st.lastF = evAbsF;
      stageReactiveMoveRecoveryState.set(spec.id, st);
      const applyF = evAbsF + spec.delay_f;
      const applySubF = spec.delay_f === 0 ? evSubF : 0;
      insertSorted({
        id: allocId('mv_gain'),
        kind: 'move_count_gain',
        sourceType: 'stage',
        sourceId: spec.id,
        amount: spec.amount,
        allowOverflow: spec.allow_move_overflow,
        label: spec.label,
        abs_f: applyF,
        sub_f: applySubF,
        priority: 50,
        seqOrder: allocSeq(),
      });
    }
  };

  pendingQueue.sort(compareEventOrder);

  while (pendingQueue.length > 0) {
    const ev = pendingQueue.shift();
    if (!ev) break;

    if (ev.kind === '__periodic_dot_tick') {
      const session = activeDotSessions.get(ev.sessionKey);
      if (!session || session.sessionSeq !== ev.sessionSeq) {
        continue;
      }
      const rt = enemyRuntime.get(session.enemyId);
      const despawnAbsF = rt ? getEnemyDespawnAbsF(rt) : null;
      if (
        !rt ||
        rt.defeated ||
        !rt.targetable ||
        ev.abs_f < rt.resolved.targetableF ||
        !isTickWithinSessionBounds(ev.abs_f, session, despawnAbsF)
      ) {
        activeDotSessions.delete(ev.sessionKey);
        continue;
      }

      session.tickCount += 1;
      const baseMult = resolvePeriodicDotBaseMultiplier(session.spec, session.rosterEntry);
      const tickMult = session.spec.mult_formula
        ? baseMult
        : baseMult * (session.spec.scale_by_stacks ? Math.max(1, session.stacks) : 1);
      const casterPos = liveAllyPosMap.get(session.casterId) ?? { x: 0, y: 0 };
      const enemyPos = toGridPos(getEnemyPositionAt(rt.spec, ev.abs_f, rt.resolved.path));
      const dotHitEvent: TimelineEvent = {
        id: allocId('dot_hit'),
        kind: 'effect_hit',
        commandId: session.sourceCommandId,
        actor: session.casterId,
        actionId: session.sourceActionId,
        actionCategory: 'passive',
        castAbsF: session.sourceCastAbsF,
        castSubF: session.sourceCastSubF,
        seq: session.tickCount,
        area: 'target_unit',
        casterPos: { ...casterPos },
        targetPos: { ...enemyPos },
        targetUnit: session.enemyId,
        affectedTiles: [{ ...enemyPos }],
        targetEnemyIds: [session.enemyId],
        effect: {
          type: 'dmg',
          pri: session.spec.priority,
          mult: tickMult,
          skill_slot: session.spec.skill_slot,
          level_multipliers: session.spec.level_multipliers,
          ecb_multipliers: session.spec.ecb_multipliers,
          defense_kind: session.spec.defense_kind,
          damage_tags: [...session.spec.damage_tags],
          crit_mode: session.spec.crit_mode,
          ...(session.spec.can_crit !== undefined ? { can_crit: session.spec.can_crit } : {}),
          ...(session.spec.guaranteed_crit !== undefined
            ? { guaranteed_crit: session.spec.guaranteed_crit }
            : {}),
        },
        isPeriodicDot: true,
        dotId: session.spec.id,
        dotSourceMark: session.spec.mark_tag,
        dotTickIndex: session.tickCount,
        dotStacksAtTick: session.stacks,
        dotAppliedAtF: session.appliedAtF,
        dotEvaluationMode: session.spec.evaluation_mode,
        ...(session.spec.mult_formula ? { dotMultFormula: session.spec.mult_formula } : {}),
        ...(session.spec.verification_ids && session.spec.verification_ids.length > 0
          ? { dotVerificationIds: [...session.spec.verification_ids] }
          : {}),
        abs_f: ev.abs_f,
        sub_f: ev.sub_f,
        priority: ev.priority,
        seqOrder: allocSeq(),
      };
      finalEvents.push(dotHitEvent);

      const nextTickF = ev.abs_f + session.spec.tick_interval_f;
      session.nextTickF = nextTickF;
      if (isTickWithinSessionBounds(nextTickF, session, despawnAbsF)) {
        schedulePeriodicDotTick(session, nextTickF, 0, session.spec.priority, despawnAbsF);
      } else {
        session.hasScheduledTick = false;
        // 最終ティック完了後に同フレーム再付与が無ければ期限切れセッションを解放
        if (session.expiresAtF !== null && ev.abs_f >= session.expiresAtF) {
          activeDotSessions.delete(ev.sessionKey);
        }
      }
      continue;
    }

    if (ev.kind === '__mobile_token_transfer') {
      const rt = mobileTokenStates.get(ev.tokenStateKey);
      if (!rt) continue;
      const prevBearer = rt.currentBearer;
      const nextBearer = ev.targetUnitId;
      if (prevBearer === nextBearer) continue;

      const suppressedMods = suppressedModifierIdsByUnit.get(rt.ownerUnitId);
      const activeModEntries = rt.token.modifiers.filter(
        (m) =>
          !suppressedMods?.has(m.modifier.id) &&
          checkRequires(m.modifier.requires, rt.rosterEntry).satisfied
      );

      if (prevBearer !== null) {
        for (const modEntry of activeModEntries) {
          if (modEntry.linger_on_leave_f > 0) {
            // 移動元（離脱側）の残余持続（例: L.L. P1『独異点』離脱後 75F 継続）
            insertSorted({
              id: allocId('tok_linger'),
              kind: 'buff_apply',
              commandId: ev.commandId,
              actionId: ev.actionId,
              castAbsF: ev.castAbsF,
              castSubF: ev.castSubF,
              sourceUnitId: rt.ownerUnitId,
              sourceType: modEntry.modifier.source_type ?? 'convict',
              targetScope: 'ally',
              targetUnitIds: [prevBearer],
              modifier: modEntry.modifier,
              expiresAtF: ev.abs_f + modEntry.linger_on_leave_f,
              transferTargetUnitId:
                modEntry.modifier.stat_transfer?.source === 'caster' ? rt.ownerUnitId : undefined,
              mobileTokenId: rt.token.id,
              isTokenLinger: true,
              abs_f: ev.abs_f,
              sub_f: ev.sub_f,
              priority: 39,
              seqOrder: allocSeq(),
            });
          } else {
            // 離脱と同時に即終了するバフ（例: L.L. 狂瞳深化『友好関係』ATK 10% 転送）
            insertSorted({
              id: allocId('tok_leave'),
              kind: 'buff_expire',
              sourceUnitId: rt.ownerUnitId,
              modifierId: modEntry.modifier.id,
              targetUnitId: prevBearer,
              isEnemyDebuff: false,
              force: true,
              mobileTokenId: rt.token.id,
              abs_f: ev.abs_f,
              sub_f: ev.sub_f,
              priority: 39,
              seqOrder: allocSeq(),
            });
          }
        }
      }

      rt.currentBearer = nextBearer;
      for (const modEntry of activeModEntries) {
        insertSorted({
          id: allocId('tok_arrive'),
          kind: 'buff_apply',
          commandId: ev.commandId,
          actionId: ev.actionId,
          castAbsF: ev.castAbsF,
          castSubF: ev.castSubF,
          sourceUnitId: rt.ownerUnitId,
          sourceType: modEntry.modifier.source_type ?? 'convict',
          targetScope: 'ally',
          targetUnitIds: [nextBearer],
          modifier: modEntry.modifier,
          expiresAtF: null,
          transferTargetUnitId:
            modEntry.modifier.stat_transfer?.source === 'caster' ? rt.ownerUnitId : undefined,
          mobileTokenId: rt.token.id,
          isTokenLinger: false,
          abs_f: ev.abs_f,
          sub_f: ev.sub_f,
          priority: 40,
          seqOrder: allocSeq(),
        });
      }
      continue;
    }

    if (ev.kind === '__state_marker_grant') {
      const rt = stateMarkerStates.get(ev.markerStateKey);
      if (!rt) continue;
      let resolvedTargetId: string | undefined =
        ev.targetUnitId && rosterMap.has(ev.targetUnitId) ? ev.targetUnitId : undefined;
      if (!resolvedTargetId && ev.targetPos) {
        for (const [allyId, pos] of liveAllyPosMap.entries()) {
          if (pos.x === ev.targetPos.x && pos.y === ev.targetPos.y) {
            resolvedTargetId = allyId;
            break;
          }
        }
      }
      if (!resolvedTargetId) continue;
      if (ev.excludeSelf && resolvedTargetId === rt.ownerUnitId) continue;
      grantStateMarkerToBearer(
        rt,
        resolvedTargetId,
        ev.abs_f,
        ev.sub_f,
        {
          commandId: ev.commandId,
          actionId: ev.actionId,
          castAbsF: ev.castAbsF,
          castSubF: ev.castSubF,
          priority: 40,
        },
        insertSorted
      );
      continue;
    }

    if (ev.kind === '__state_marker_mass_promote') {
      const rt = stateMarkerStates.get(ev.markerStateKey);
      if (!rt) continue;
      const mp = ev.massSpec;
      let durationF = mp.duration_f;
      if (mp.duration_by_ecb_level && mp.duration_by_ecb_level.length > 0) {
        const ecbLv = rt.rosterEntry.ecb_level;
        if (ecbLv <= 0) continue;
        const idx = Math.max(0, Math.min(mp.duration_by_ecb_level.length - 1, ecbLv - 1));
        durationF = mp.duration_by_ecb_level[idx] ?? durationF;
      }
      const endF = ev.abs_f + durationF;
      rt.massPromoteUntilF = endF;
      rt.massPromoteAutoGrant = mp.auto_promote_new_grants;
      rt.massPromoteSeq += 1;
      const currentSeq = rt.massPromoteSeq;

      if (mp.state_buff && checkRequires(mp.state_buff.requires, rt.rosterEntry).satisfied) {
        insertSorted({
          id: allocId('mk_mass_state'),
          kind: 'buff_apply',
          commandId: ev.commandId,
          actionId: ev.actionId,
          castAbsF: ev.castAbsF,
          castSubF: ev.castSubF,
          sourceUnitId: rt.ownerUnitId,
          sourceType: mp.state_buff.source_type ?? 'ecb',
          targetScope: 'self',
          targetUnitIds: [rt.ownerUnitId],
          modifier: mp.state_buff,
          expiresAtF: endF,
          stateMarkerId: rt.marker.id,
          isMarkerPromoted: false,
          abs_f: ev.abs_f,
          sub_f: ev.sub_f,
          priority: 39,
          seqOrder: allocSeq(),
        });
        insertSorted({
          id: allocId('mk_mass_state_exp'),
          kind: 'buff_expire',
          sourceUnitId: rt.ownerUnitId,
          modifierId: mp.state_buff.id,
          targetUnitId: rt.ownerUnitId,
          isEnemyDebuff: false,
          force: false,
          stateMarkerId: rt.marker.id,
          abs_f: endF,
          sub_f: 0,
          priority: 9,
          seqOrder: allocSeq(),
        });
      }

      for (const bearerId of [...rt.bearers]) {
        promoteStateMarkerBearer(
          rt,
          bearerId,
          ev.abs_f,
          ev.sub_f,
          endF,
          {
            commandId: ev.commandId,
            actionId: ev.actionId,
            castAbsF: ev.castAbsF,
            castSubF: ev.castSubF,
            priority: 40,
          },
          insertSorted
        );
      }

      if (mp.clear_all_bearers_on_end) {
        insertSorted({
          kind: '__state_marker_mass_clear',
          markerStateKey: rt.key,
          massPromoteSeq: currentSeq,
          abs_f: endF,
          sub_f: 0,
          priority: 9,
          seqOrder: allocSeq(),
        });
      }
      continue;
    }

    if (ev.kind === '__state_marker_mass_clear') {
      const rt = stateMarkerStates.get(ev.markerStateKey);
      if (!rt || rt.massPromoteSeq !== ev.massPromoteSeq) continue;
      for (const bearerId of [...rt.bearers]) {
        removeStateMarkerFromBearer(rt, bearerId, ev.abs_f, ev.sub_f, 9, insertSorted);
      }
      rt.massPromoteUntilF = null;
      rt.massPromoteAutoGrant = false;
      continue;
    }

    if (ev.kind === '__enemy_summon_expire') {
      despawnEnemySummon(ev.summonInstanceId, ev.abs_f, ev.sub_f, ev.priority, ev.reason ?? 'expired');
      continue;
    }

    if (ev.kind === '__mark_reaction_followup') {
      executeMarkReactionFollowUp(ev.ownerUnitId, ev.reaction, ev.abs_f, ev.sub_f, ev.priority, {
        commandId: ev.commandId,
        triggerActionId: ev.triggerActionId,
        castAbsF: ev.castAbsF,
        castSubF: ev.castSubF,
        consumedEnemyId: ev.consumedEnemyId,
        originSummonInstanceId: ev.originSummonInstanceId,
      });
      continue;
    }

    if (ev.kind === '__ally_summon_spawn') {
      spawnAllySummon({
        sourceUnitId: ev.sourceUnitId,
        summonId: ev.summonId,
        label: ev.label,
        pos: ev.pos,
        durationF: ev.durationF,
        maxActive: ev.maxActive,
        movable: ev.movable,
        absF: ev.abs_f,
        subF: ev.sub_f,
        priority: ev.priority,
        commandId: ev.commandId,
        actionId: ev.actionId,
        triggerSpecId: ev.triggerSpecId,
      });
      continue;
    }

    if (ev.kind === '__ally_summon_move') {
      const cmd = ev.command;
      const matching = Array.from(activeAllySummons.values()).filter(
        (s) =>
          s.sourceUnitId === cmd.actor &&
          s.summonId === ev.summonId &&
          (s.expiresAtF === null || ev.abs_f < s.expiresAtF)
      );
      const targetSummon = matching[matching.length - 1];
      if (!targetSummon || !targetSummon.movable) {
        // 未召喚・消滅済みまたは移動不可（movable !== true）召喚物への移動命令は安全に不発扱いとする
        continue;
      }
      const fromPos: GridPos = { x: targetSummon.pos.x, y: targetSummon.pos.y };
      const toPos: GridPos = cmd.target_pos
        ? { x: cmd.target_pos.x, y: cmd.target_pos.y }
        : { ...fromPos };
      targetSummon.pos = { x: toPos.x, y: toPos.y };
      finalEvents.push({
        id: allocId('cmd'),
        kind: 'command_input',
        command: cmd,
        actionCategory: 'move',
        inputLockF: 0,
        cancelGuardF: 0,
        cancelMode: 'full_offhand',
        abs_f: ev.abs_f,
        sub_f: ev.sub_f,
        priority: 10,
        seqOrder: allocSeq(),
      });
      finalEvents.push({
        id: allocId('move'),
        kind: 'unit_move',
        commandId: cmd.id,
        actor: cmd.actor,
        summonId: targetSummon.summonId,
        summonInstanceId: targetSummon.instanceId,
        summonLabel: targetSummon.label,
        fromPos,
        toPos,
        purpose: cmd.purpose,
        isSkillMove: false,
        abs_f: ev.abs_f,
        sub_f: ev.sub_f,
        priority: 10,
        seqOrder: allocSeq(),
      });
      continue;
    }

    if (ev.kind === '__ally_summon_expire') {
      despawnAllySummon(ev.summonInstanceId, ev.abs_f, ev.sub_f, ev.priority, 'expired');
      continue;
    }

    if (ev.kind === '__summon_co_cast') {
      const matchingSummons = Array.from(activeAllySummons.values()).filter(
        (s) =>
          s.sourceUnitId === ev.actor &&
          s.summonId === ev.coCast.summon_id &&
          (s.expiresAtF === null || ev.abs_f < s.expiresAtF)
      );
      if (matchingSummons.length === 0) {
        continue;
      }
      const selectedSummons =
        ev.coCast.max_summons !== undefined
          ? matchingSummons.slice(0, ev.coCast.max_summons)
          : matchingSummons;
      const actorConvict = dataset.convicts[ev.actor];
      const actorEntry = rosterMap.get(ev.actor);
      const actorReforge = resolvedReforgeByUnit.get(ev.actor);
      const coAction =
        ev.coCast.co_cast_action_id && actorConvict
          ? (actorConvict.actions.find((a) => a.id === ev.coCast.co_cast_action_id) ?? ev.action)
          : ev.action;
      const coActionId = coAction.id;
      const coEligibleSteps = coAction.events
        .filter((step) => ev.command.max_seq === undefined || step.seq <= ev.command.max_seq)
        .sort((a, b) => a.seq - b.seq);

      for (const summon of selectedSummons) {
        for (const step of coEligibleSteps) {
          if (!checkRequires(step.requires, actorEntry, locale).satisfied) continue;
          const anchorPos =
            ev.coCast.anchor_mode === 'inherit_target' ? ev.targetPos : summon.pos;
          const rawStepHitF = resolveHitFrame(step.timing, ev.castBaseF, summon.pos, anchorPos);
          const baseHitF =
            ev.command.override_hit_f !== undefined
              ? Math.max(0, ev.command.override_hit_f + (rawStepHitF - ev.firstBaseHitF))
              : rawStepHitF;
          const coHitF = baseHitF + ev.coCast.summon_delay_frames;
          const coSubF = coHitF === ev.command.input_f ? ev.command.sub_f : 0;
          const effectiveStepArea = resolvePatchedActionArea(
            coActionId,
            step.area,
            step.area_shackle_overrides,
            actorEntry?.shackle ?? 0,
            actorReforge
          );
          const areaCenter =
            ev.coCast.anchor_mode === 'summon_pos' ||
            step.area_anchor === 'caster' ||
            isAreaSpecSelfAnchored(effectiveStepArea)
              ? summon.pos
              : ev.targetPos;
          const affectedTiles = resolveAreaTiles(effectiveStepArea, {
            anchor: areaCenter,
            board: stage.grid,
            ...(effectiveStepArea === 'self_attack_range'
              ? { selfAttackRange: buildSelfAttackRangeInput(ev.actor, coHitF) }
              : {}),
          });
          const inheritedTargetUnit =
            ev.coCast.anchor_mode === 'inherit_target' ? ev.command.target_unit : undefined;
          let targetEnemyIds = resolveTargetEnemyIds(
            waveResolution,
            effectiveStepArea,
            affectedTiles,
            inheritedTargetUnit,
            coHitF
          );
          targetEnemyIds = applyTargetSelectorToEnemyIds(
            targetEnemyIds,
            step.target_selector,
            waveResolution,
            inheritedTargetUnit
          );
          const sortedEffects = step.effects
            .map((eff, idx) => ({ eff, idx }))
            .sort((a, b) => (a.eff.pri !== b.eff.pri ? a.eff.pri - b.eff.pri : a.idx - b.idx));
          for (const { eff } of sortedEffects) {
            let effectiveEffect: EffectAtom = eff;
            if (effectiveEffect.type === 'buff' && actorReforge) {
              const durationDeltaF = getReforgeActionBuffDurationDeltaF(
                coActionId,
                effectiveEffect.modifier.id,
                actorReforge
              );
              if (
                durationDeltaF !== 0 &&
                effectiveEffect.modifier.duration_f !== undefined &&
                effectiveEffect.modifier.duration_f < PERMANENT_DURATION_F
              ) {
                effectiveEffect = {
                  ...effectiveEffect,
                  modifier: {
                    ...effectiveEffect.modifier,
                    duration_f: Math.max(1, effectiveEffect.modifier.duration_f + durationDeltaF),
                  },
                };
              }
            }
            insertSorted({
              id: allocId('co_hit'),
              kind: 'effect_hit',
              commandId: ev.command.id,
              actor: ev.actor,
              actionId: coActionId,
              actionCategory: coAction.category,
              castAbsF: ev.command.input_f,
              castSubF: ev.command.sub_f,
              seq: step.seq,
              area: effectiveStepArea,
              ...(step.target_selector !== undefined
                ? { targetSelector: step.target_selector }
                : {}),
              casterPos: { x: summon.pos.x, y: summon.pos.y },
              targetPos: { x: areaCenter.x, y: areaCenter.y },
              targetUnit: inheritedTargetUnit,
              affectedTiles,
              targetEnemyIds,
              sourceSummonInstanceId: summon.instanceId,
              effect: effectiveEffect,
              abs_f: coHitF,
              sub_f: coSubF,
              priority: eff.pri,
              seqOrder: allocSeq(),
            });
          }
        }
      }
      continue;
    }

    if (ev.kind === '__periodic_mark_consume') {
      const pcRt = periodicMarkConsumers.get(ev.consumerKey);
      if (!pcRt || pcRt.sessionSeq !== ev.sessionSeq) continue;
      const spec = pcRt.spec;
      const consumerId =
        resolveStateMarkerPrimaryBearer(pcRt.ownerUnitId, spec.consumer_state_marker_id) ??
        pcRt.ownerUnitId;
      if (spec.required_self_buff_id) {
        const selfBuff = getLiveAllyBuffStackEntry(
          pcRt.ownerUnitId,
          spec.required_self_buff_id,
          ev.abs_f,
          pcRt.ownerUnitId
        );
        if (!selfBuff || selfBuff.stacks <= 0) {
          continue;
        }
      }
      if (spec.required_stack_buff_id) {
        const stackEntry = getLiveAllyBuffStackEntry(
          consumerId,
          spec.required_stack_buff_id,
          ev.abs_f,
          pcRt.ownerUnitId
        );
        if (!stackEntry || stackEntry.stacks <= 0) {
          continue;
        }
      }

      let allowedEnemyIdSet: Set<string> | null = null;
      if (spec.area) {
        const ownerPos = liveAllyPosMap.get(pcRt.ownerUnitId) ?? { x: 0, y: 0 };
        const effectiveArea = resolvePatchedActionArea(
          spec.area_patch_action_id ?? spec.id,
          spec.area,
          undefined,
          pcRt.rosterEntry.shackle ?? 0,
          resolvedReforgeByUnit.get(pcRt.ownerUnitId)
        );
        const areaTiles = resolveAreaTiles(effectiveArea, {
          anchor: ownerPos,
          board: stage.grid,
          ...(effectiveArea === 'self_attack_range'
            ? { selfAttackRange: buildSelfAttackRangeInput(pcRt.ownerUnitId, ev.abs_f) }
            : {}),
        });
        allowedEnemyIdSet = new Set(resolveEnemiesInTilesAt(areaTiles, ev.abs_f, true));
      }

      let targetEnemyId: string | undefined;
      if (spec.target_summon_id) {
        const activeSum = Array.from(activeSummons.values()).find((s) => {
          if (s.sourceUnitId !== pcRt.ownerUnitId || s.summonId !== spec.target_summon_id) {
            return false;
          }
          if (allowedEnemyIdSet && !allowedEnemyIdSet.has(s.instanceId)) return false;
          const eRt = enemyRuntime.get(s.instanceId);
          return Boolean(eRt && !eRt.defeated && eRt.targetable && eRt.markExpiry.has(spec.mark_tag));
        });
        targetEnemyId = activeSum?.instanceId;
      }
      if (!targetEnemyId && (!spec.target_summon_id || spec.fallback_any_marked_enemy)) {
        for (const [eid, eRt] of enemyRuntime.entries()) {
          if (eRt.defeated || !eRt.targetable) continue;
          if (allowedEnemyIdSet && !allowedEnemyIdSet.has(eid)) continue;
          if (!eRt.markExpiry.has(spec.mark_tag)) continue;
          targetEnemyId = eid;
          break;
        }
      }

      if (targetEnemyId) {
        const consumed = executeMarkConsume(
          targetEnemyId,
          spec.mark_tag,
          consumerId,
          pcRt.ownerUnitId,
          ev.abs_f,
          ev.sub_f,
          ev.priority,
          'periodic_auto',
          1,
          undefined,
          spec.id,
          {
            sourceModifierId: pcRt.sourceModifierId,
            sourceLabel: pcRt.sourceLabel,
          }
        );
        if (consumed && spec.on_consume_follow_up) {
          executeFollowUpSpec(
            pcRt.ownerUnitId,
            spec.on_consume_follow_up,
            ev.abs_f,
            ev.sub_f,
            ev.priority + 1,
            {
              commandId: `pc_${spec.id}_${ev.abs_f}`,
              triggerActionId: spec.id,
              castAbsF: ev.abs_f,
              castSubF: ev.sub_f,
              consumedEnemyId: targetEnemyId,
            }
          );
        }
      }

      // 次回ティックの継続条件確認（召喚物・必要スタック・必要自身バフが残存中のみ次ティックを予約）
      const stillHasSummon =
        !spec.target_summon_id ||
        Array.from(activeSummons.values()).some(
          (s) => s.sourceUnitId === pcRt.ownerUnitId && s.summonId === spec.target_summon_id
        );
      const stillHasStacks =
        !spec.required_stack_buff_id ||
        Boolean(
          getLiveAllyBuffStackEntry(
            consumerId,
            spec.required_stack_buff_id,
            ev.abs_f,
            pcRt.ownerUnitId
          )
        );
      const stillHasSelfBuff =
        !spec.required_self_buff_id ||
        Boolean(
          getLiveAllyBuffStackEntry(
            pcRt.ownerUnitId,
            spec.required_self_buff_id,
            ev.abs_f,
            pcRt.ownerUnitId
          )
        );
      if (stillHasSummon && stillHasStacks && stillHasSelfBuff) {
        schedulePeriodicMarkConsumerTick(pcRt, ev.tickIndex + 1);
      }
      continue;
    }

    if (ev.kind === 'command_input') {
      finalEvents.push(ev);
      if (ev.command.actor === 'chief') {
        // 権能トリガー（on_potestas / POTESTAS_CAST）は着弾成否に関わらず発動フレーム t を起点に発火する
        fireCrimebrandTriggers(
          'on_potestas',
          ev.abs_f,
          ev.sub_f,
          'chief',
          ev.command.id,
          ev.command.action_id,
          ev.command.target_unit
        );
        fireConvictListeners(
          'POTESTAS_CAST',
          ev.abs_f,
          ev.sub_f,
          ev.command.id,
          ev.command.action_id,
          ev.command.target_unit
        );
      } else if (ev.actionCategory === 'ult') {
        fireCrimebrandTriggers(
          'on_ult',
          ev.abs_f,
          ev.sub_f,
          ev.command.actor,
          ev.command.id,
          ev.command.action_id,
          ev.command.target_unit
        );
      }
      continue;
    }

    if (ev.kind === 'unit_move') {
      if (ev.summonId) {
        finalEvents.push(ev);
        continue;
      }
      liveAllyPosMap.set(ev.actor, { x: ev.toPos.x, y: ev.toPos.y });
      finalEvents.push(ev);
      // 移動トリガー自動召喚（不発移動はすでに blockedCommandIds で除外済み・実移動のみ発火）
      if (
        registeredMoveTriggeredSummons.length > 0 &&
        (ev.fromPos.x !== ev.toPos.x || ev.fromPos.y !== ev.toPos.y)
      ) {
        for (const reg of registeredMoveTriggeredSummons) {
          if (ev.isSkillMove && !reg.spec.trigger_on_skill_move) continue;
          if (reg.spec.mover_scope === 'self' && reg.ownerUnitId !== ev.actor) continue;
          const lastTrigF = lastMoveSummonTriggerF.get(reg.key);
          if (lastTrigF !== undefined && ev.abs_f - lastTrigF < reg.spec.cooldown_frames) {
            continue;
          }
          lastMoveSummonTriggerF.set(reg.key, ev.abs_f);
          const spawnPos =
            reg.spec.place_at === 'to_pos'
              ? { x: ev.toPos.x, y: ev.toPos.y }
              : { x: ev.fromPos.x, y: ev.fromPos.y };
          const delayF = reg.spec.delay_frames ?? 0;
          const spawnF = ev.abs_f + delayF;
          // 召喚主本体（sub_f）が自身の移動可能召喚物（sub_f + 1）と不可分スワップした同フレームで CT 満了再召喚が
          // 発生する場合、召喚物の押し出し移動（sub_f + 1, pri=10）を先に解決してから再召喚（pri=12）することで
          // スワップ判定と移動回数 1 消費の整合を壊さない。
          const hasPartnerOwnSummonSwap =
            delayF === 0 &&
            pendingQueue.some(
              (item) =>
                item.kind === '__ally_summon_move' &&
                item.abs_f === ev.abs_f &&
                item.sub_f === ev.sub_f + 1 &&
                item.command.actor === reg.ownerUnitId &&
                item.summonId === reg.spec.summon_id
            );
          const spawnSubF = delayF === 0 ? (hasPartnerOwnSummonSwap ? ev.sub_f + 1 : ev.sub_f) : 0;
          const durationF = reg.spec.duration_frames ?? PERMANENT_DURATION_F;
          insertSorted({
            kind: '__ally_summon_spawn',
            sourceUnitId: reg.ownerUnitId,
            summonId: reg.spec.summon_id,
            label: reg.spec.label,
            pos: spawnPos,
            durationF,
            maxActive: reg.spec.max_active,
            movable: reg.spec.faction === 'ally' && Boolean(reg.spec.movable),
            commandId: ev.commandId,
            actionId: 'move',
            triggerSpecId: reg.spec.id,
            abs_f: spawnF,
            sub_f: spawnSubF,
            priority: 12,
            seqOrder: allocSeq(),
          });
        }
      }
      // 地面ドロップオブジェクト（例: 【平和の羽】）の踏破回収トリガー
      collectGroundDropsAtTile(ev.actor, ev.toPos, ev.abs_f, ev.sub_f, ev.commandId);
      // 状態マーカー保持者の後方移動消去（例: newX < casterX へ移動したフレームで【雨滴】＆連動バフを消去）
      for (const rt of stateMarkerStates.values()) {
        if (
          rt.marker.remove_on_bearer_move?.condition === 'behind_caster' &&
          rt.bearers.includes(ev.actor)
        ) {
          const casterPos = liveAllyPosMap.get(rt.ownerUnitId);
          if (casterPos && ev.toPos.x < casterPos.x) {
            removeStateMarkerFromBearer(rt, ev.actor, ev.abs_f, ev.sub_f, 11, insertSorted);
          }
        }
      }
      fireCrimebrandTriggers(
        'on_move',
        ev.abs_f,
        ev.sub_f,
        ev.actor,
        ev.commandId,
        'move',
        undefined
      );
      continue;
    }

    if (ev.kind === 'enemy_targetable') {
      const rt = enemyRuntime.get(ev.enemyId);
      if (rt && !rt.defeated) {
        rt.targetable = true;
      }
      finalEvents.push(ev);
      continue;
    }

    if (ev.kind === 'enemy_defeat') {
      const rt = enemyRuntime.get(ev.enemyId);
      if (rt) {
        rt.defeated = true;
        rt.targetable = false;
        rt.coreState = rt.spec.core_spec.has_core ? 'hidden' : 'none';
        rt.currentCores = 0;
        rt.breakEndF = null;
        rt.coreContributors = [];
        rt.markExpiry.clear();
      }
      // 敵撃破時は該当敵上のすべての周期 DoT セッションを即時停止する
      for (const [sKey, sess] of activeDotSessions.entries()) {
        if (sess.enemyId === ev.enemyId) {
          activeDotSessions.delete(sKey);
        }
      }
      finalEvents.push(ev);
      fireCrimebrandTriggers(
        'on_enemy_defeat',
        ev.abs_f,
        ev.sub_f,
        'stage',
        undefined,
        'enemy_defeat',
        ev.enemyId
      );
      fireStageMoveRecoveryTriggers('on_enemy_defeat', ev.abs_f, ev.sub_f);
      continue;
    }

    if (ev.kind === 'core_expose') {
      const rt = enemyRuntime.get(ev.enemyId);
      if (rt && !rt.defeated && rt.spec.core_spec.has_core && rt.coreState !== 'broken') {
        rt.coreState = 'exposed';
        rt.currentCores = ev.count;
        rt.coreContributors = [];
      }
      finalEvents.push(ev);
      continue;
    }

    if (ev.kind === 'core_break_start') {
      finalEvents.push(ev);
      fireCrimebrandTriggers(
        'on_core_break',
        ev.abs_f,
        ev.sub_f,
        ev.sourceActor,
        ev.sourceCommandId,
        ev.sourceActionId,
        ev.enemyId
      );
      fireStageMoveRecoveryTriggers('on_core_break', ev.abs_f, ev.sub_f);
      continue;
    }

    if (ev.kind === 'core_break_end') {
      const rt = enemyRuntime.get(ev.enemyId);
      if (rt && !rt.defeated && rt.coreState === 'broken' && rt.breakEndF === ev.abs_f) {
        rt.coreState = 'hidden';
        rt.currentCores = 0;
        rt.breakEndF = null;
        rt.coreContributors = [];
        finalEvents.push(ev);
      }
      continue;
    }

    if (ev.kind === 'mark_expire') {
      const rt = enemyRuntime.get(ev.enemyId);
      if (rt && !rt.defeated && rt.markExpiry.get(ev.tag) === ev.abs_f) {
        rt.markExpiry.delete(ev.tag);
        finalEvents.push(ev);
      }
      continue;
    }

    if (ev.kind === 'buff_apply') {
      const isEnemyDebuff =
        ev.targetScope === 'enemy' ||
        ev.targetScope === 'all_enemies' ||
        ev.targetScope === 'target';
      if (ev.resolveEnemiesAtApply && ev.targetScope === 'all_enemies') {
        ev.targetUnitIds = getAliveTargetableEnemyIdsAt(ev.abs_f);
      } else if (isEnemyDebuff) {
        // 同フレーム先行イベントで撃破／消滅した敵および敵扱い召喚物を付随デバフ付与対象から確実に除外する
        ev.targetUnitIds = ev.targetUnitIds.filter((eid) => {
          const rt = enemyRuntime.get(eid);
          return Boolean(rt && !rt.defeated && rt.targetable);
        });
      }
      if (ev.targetUnitIds.length === 0) {
        continue;
      }
      finalEvents.push(ev);
      if (ev.modifier.move_count_gain && ev.modifier.move_count_gain > 0) {
        scheduleModifierMoveRecovery(
          ev.modifier,
          ev.crimebrandId ? 'crimebrand' : 'buff',
          ev.abs_f,
          ev.sub_f,
          ev.expiresAtF,
          ev.priority + 1,
          {
            sourceUnitId: ev.sourceUnitId,
            crimebrandId: ev.crimebrandId,
            commandId: ev.commandId,
            actionId: ev.actionId,
            enqueueFn: (mvEv) => insertSorted(mvEv),
          }
        );
      }
      const stateKey = makeBuffStateKey(ev.sourceUnitId, ev.modifier.id, ev.uniqueGroupKey);
      if (!isEnemyDebuff) {
        for (const targetId of ev.targetUnitIds) {
          trackAllyBuffApply(targetId, ev.sourceUnitId, ev.modifier, ev.expiresAtF);
        }
      }
      if (ev.expiresAtF !== null) {
        for (const targetId of ev.targetUnitIds) {
          const key = `${isEnemyDebuff ? 'E' : 'A'}:${targetId}:${stateKey}`;
          buffExpiry.set(key, ev.expiresAtF);
          insertSorted({
            id: allocId('buff_exp'),
            kind: 'buff_expire',
            sourceUnitId: ev.sourceUnitId,
            modifierId: ev.modifier.id,
            uniqueGroupKey: ev.uniqueGroupKey,
            crimebrandId: ev.crimebrandId,
            targetUnitId: targetId,
            isEnemyDebuff,
            abs_f: ev.expiresAtF,
            sub_f: 0,
            priority: 9,
            seqOrder: allocSeq(),
          });
        }
      } else {
        // 永続再付与（例: トークンが離脱後残余持続中の味方へ再帰還）時は古い失効タイマーを無効化
        for (const targetId of ev.targetUnitIds) {
          const key = `${isEnemyDebuff ? 'E' : 'A'}:${targetId}:${stateKey}`;
          buffExpiry.delete(key);
        }
      }
      continue;
    }

    if (ev.kind === 'buff_expire') {
      const stateKey = makeBuffStateKey(ev.sourceUnitId, ev.modifierId, ev.uniqueGroupKey);
      const key = `${ev.isEnemyDebuff ? 'E' : 'A'}:${ev.targetUnitId}:${stateKey}`;
      if (ev.force || buffExpiry.get(key) === ev.abs_f) {
        buffExpiry.delete(key);
        if (!ev.isEnemyDebuff) {
          const stackKey = `${ev.targetUnitId}:${ev.sourceUnitId}:${ev.modifierId}`;
          liveAllyBuffStacks.delete(stackKey);
          deleteLiveAllyRangePatch(stackKey);
        }
        finalEvents.push(ev);
      }
      continue;
    }

    if (ev.kind === 'field_expire') {
      const list = fieldQueueByKey.get(ev.fieldId);
      const idx = list?.findIndex((f) => f.instanceId === ev.fieldInstanceId) ?? -1;
      if (list && idx >= 0) {
        list.splice(idx, 1);
        finalEvents.push(ev);
      }
      continue;
    }

    if (ev.kind === 'effect_hit') {
      // 'self_attack_range' は着弾フレーム時点の術者位置・再構築・アクティブバフを合成して動的解決する
      // ただし自動 AA（isAutoAttack）は保証到達時の術者位置・射程で確定済みのため同フレーム移動 AC による上書きを防ぐ
      if (ev.area === 'self_attack_range' && ev.actor !== 'chief' && !ev.isAutoAttack) {
        const liveCasterPos = liveAllyPosMap.get(ev.actor) ?? ev.casterPos;
        ev.affectedTiles = resolveAreaTiles('self_attack_range', {
          anchor: liveCasterPos,
          board: stage.grid,
          selfAttackRange: buildSelfAttackRangeInput(ev.actor, ev.abs_f),
        });
        const resolvedIds = resolveTargetEnemyIds(
          waveResolution,
          ev.area,
          ev.affectedTiles,
          ev.targetUnit,
          ev.abs_f
        );
        ev.targetEnemyIds = applyTargetSelectorToEnemyIds(
          resolvedIds,
          ev.targetSelector,
          waveResolution,
          ev.targetUnit
        );
      }

      // 局長権能（能力付与等）の着弾時座標ロック判定：着弾フレーム時点で lockedPos にいる味方を確定する
      if (ev.lockedPos) {
        let occupantId: string | null = null;
        for (const [allyId, pos] of liveAllyPosMap.entries()) {
          if (pos.x === ev.lockedPos.x && pos.y === ev.lockedPos.y) {
            occupantId = allyId;
            break;
          }
        }
        ev.resolvedAllyId = occupantId;
        if (occupantId === null) {
          ev.potestasOutcome = 'missed';
        } else if (ev.intendedTargetUnit !== undefined && occupantId !== ev.intendedTargetUnit) {
          ev.potestasOutcome = 'retargeted';
        } else {
          ev.potestasOutcome = 'hit';
        }
      }

      // 敵扱い召喚物（activeSummons）が効果範囲タイル上へ生存している場合は動的に targetEnemyIds へ編入
      if (
        activeSummons.size > 0 &&
        ev.effect.type !== 'summon' &&
        ev.effect.type !== 'energy' &&
        ev.effect.type !== 'time_stop' &&
        ev.area !== 'self'
      ) {
        const affectedTileSet = new Set(ev.affectedTiles.map((t) => `${t.x},${t.y}`));
        const existingSet = new Set(ev.targetEnemyIds);
        for (const sum of activeSummons.values()) {
          if (existingSet.has(sum.instanceId)) continue;
          const rt = enemyRuntime.get(sum.instanceId);
          if (!rt || rt.defeated || !rt.targetable) continue;
          if (ev.targetUnit === sum.instanceId) {
            ev.targetEnemyIds.push(sum.instanceId);
            existingSet.add(sum.instanceId);
            continue;
          }
          if (
            ev.actionCategory === 'normal' &&
            ev.area === 'target_unit' &&
            sum.untargetableByNormalAttack
          ) {
            continue;
          }
          if (affectedTileSet.has(`${sum.pos.x},${sum.pos.y}`)) {
            ev.targetEnemyIds.push(sum.instanceId);
            existingSet.add(sum.instanceId);
          }
        }
      }

      // buff 効果の target_state_marker_id（例: 【護衛者】への【護衛】12 スタック付与）を現在保持者へ解決
      if (
        ev.effect.type === 'buff' &&
        ev.effect.modifier.scope === 'ally' &&
        ev.effect.target_state_marker_id
      ) {
        const resolvedBearer = resolveStateMarkerPrimaryBearer(
          ev.actor,
          ev.effect.target_state_marker_id
        );
        if (resolvedBearer) {
          ev.targetUnit = resolvedBearer;
          ev.resolvedAllyId = resolvedBearer;
        }
      }

      finalEvents.push(ev);
      const eff = ev.effect;

      if (eff.type === 'dmg') {
        // ダメージ命中起点（on_damage_dealt / on_normal_attack）のイベント起動型刻印トリガーを生存敵ごとに展開
        const resolvedHitEnemyIds: string[] = [];
        for (const enemyId of ev.targetEnemyIds) {
          const rt = enemyRuntime.get(enemyId);
          if (!rt || rt.defeated || !rt.targetable) {
            continue;
          }
          resolvedHitEnemyIds.push(enemyId);
          fireCrimebrandTriggers(
            'on_damage_dealt',
            ev.abs_f,
            ev.sub_f,
            ev.actor,
            ev.commandId,
            ev.actionId,
            enemyId
          );
          if (ev.actionCategory === 'normal' && !ev.isPeriodicDot) {
            fireCrimebrandTriggers(
              'on_normal_attack',
              ev.abs_f,
              ev.sub_f,
              ev.actor,
              ev.commandId,
              ev.actionId,
              enemyId
            );
          }
        }
        ev.hitEnemyIds = resolvedHitEnemyIds;
      } else if (eff.type === 'core') {
        for (const enemyId of ev.targetEnemyIds) {
          applyCoreDamageToEnemyRuntime(enemyId, eff.value, ev.abs_f, ev.sub_f, ev.priority, {
            commandId: ev.commandId,
            sourceUnitId: ev.actor,
            actionId: ev.actionId,
            castAbsF: ev.castAbsF,
            castSubF: ev.castSubF,
            seq: ev.seq,
          });
        }
      } else if (eff.type === 'mark_consume') {
        const actionSourceLabel =
          ev.actor === 'chief'
            ? dataset.chiefPotestas[ev.actionId]?.name
            : dataset.convicts[ev.actor]?.actions.find((a) => a.id === ev.actionId)?.name;
        for (const enemyId of ev.targetEnemyIds) {
          executeMarkConsume(
            enemyId,
            eff.tag,
            ev.actor,
            ev.actor,
            ev.abs_f,
            ev.sub_f,
            ev.priority,
            'action',
            eff.stacks,
            ev.commandId,
            ev.actionId,
            actionSourceLabel !== undefined ? { sourceLabel: actionSourceLabel } : undefined
          );
        }
      } else if (eff.type === 'mark') {
        const matchingDots = registeredDotsByTag.get(eff.tag);
        for (const enemyId of ev.targetEnemyIds) {
          const rt = enemyRuntime.get(enemyId);
          if (!rt || rt.defeated || !rt.targetable) {
            continue;
          }
          const despawnAbsF = getEnemyDespawnAbsF(rt);
          if (despawnAbsF !== null && ev.abs_f >= despawnAbsF) {
            continue;
          }
          const expF = eff.duration_f < PERMANENT_DURATION_F ? ev.abs_f + eff.duration_f : null;
          if (expF !== null) {
            rt.markExpiry.set(eff.tag, expF);
            insertSorted({
              id: allocId('mark_exp'),
              kind: 'mark_expire',
              enemyId,
              tag: eff.tag,
              abs_f: expF,
              sub_f: 0,
              priority: 9,
              seqOrder: allocSeq(),
            });
          } else {
            rt.markExpiry.set(eff.tag, null);
          }

          // 味方全体のマーク付与リアクション発火（trigger_on: 'apply' | 'apply_or_consume'、秒間レート制限＆無限再帰防止ガード付き）
          if (ev.actor !== 'chief') {
            fireMarkReactions(
              'apply',
              enemyId,
              eff.tag,
              ev.actor,
              ev.abs_f,
              ev.sub_f,
              ev.priority,
              ev.commandId,
              ev.actionId
            );
          }

          // 汎用周期 DoT（Periodic DoT）セッションの起動または更新
          if (matchingDots && matchingDots.length > 0) {
            for (const reg of matchingDots) {
              const casterId = reg.ownerUnitId ?? ev.actor;
              if (reg.ownerUnitId !== null && reg.spec.applier_scope === 'self' && ev.actor !== reg.ownerUnitId) {
                continue;
              }
              const casterRosterEntry = reg.rosterEntry ?? rosterMap.get(casterId);
              const sessionKey = `${enemyId}::${casterId}::${reg.spec.id}`;
              const existing = activeDotSessions.get(sessionKey);
              const isExistingActive =
                existing !== undefined &&
                (existing.expiresAtF === null || ev.abs_f < existing.expiresAtF);

              if (!isExistingActive) {
                dotSessionCounter += 1;
                const firstTickF = ev.abs_f + reg.spec.first_tick_delay_f;
                const firstTickSubF = firstTickF === ev.abs_f ? ev.sub_f : 0;
                const firstTickPriority =
                  firstTickF === ev.abs_f ? Math.max(reg.spec.priority, ev.priority + 1) : reg.spec.priority;
                const session: ActivePeriodicDotSession = {
                  sessionKey,
                  sessionSeq: dotSessionCounter,
                  spec: reg.spec,
                  casterId,
                  rosterEntry: casterRosterEntry,
                  enemyId,
                  sourceCommandId: ev.commandId,
                  sourceActionId: reg.spec.source_action_id ?? ev.actionId,
                  sourceCastAbsF: ev.castAbsF,
                  sourceCastSubF: ev.castSubF,
                  appliedAtF: ev.abs_f,
                  expiresAtF: expF,
                  stacks: Math.min(eff.max_stacks, 1),
                  maxStacks: eff.max_stacks,
                  nextTickF: firstTickF,
                  tickCount: 0,
                  hasScheduledTick: false,
                };
                activeDotSessions.set(sessionKey, session);
                schedulePeriodicDotTick(session, firstTickF, firstTickSubF, firstTickPriority, despawnAbsF);
              } else {
                existing.stacks = Math.min(eff.max_stacks, existing.stacks + 1);
                existing.maxStacks = Math.max(existing.maxStacks, eff.max_stacks);
                existing.expiresAtF = expF;
                existing.sourceCommandId = ev.commandId;
                existing.sourceActionId = reg.spec.source_action_id ?? ev.actionId;
                existing.sourceCastAbsF = ev.castAbsF;
                existing.sourceCastSubF = ev.castSubF;

                if (reg.spec.timer_refresh_mode === 'reset') {
                  dotSessionCounter += 1;
                  existing.sessionSeq = dotSessionCounter;
                  existing.appliedAtF = ev.abs_f;
                  const resetTickF = ev.abs_f + reg.spec.first_tick_delay_f;
                  const resetTickSubF = resetTickF === ev.abs_f ? ev.sub_f : 0;
                  const resetPriority =
                    resetTickF === ev.abs_f ? Math.max(reg.spec.priority, ev.priority + 1) : reg.spec.priority;
                  schedulePeriodicDotTick(existing, resetTickF, resetTickSubF, resetPriority, despawnAbsF);
                } else if (!existing.hasScheduledTick) {
                  // keep_phase: 既存周期位相を維持したまま延長後の次ティックを再スケジュール
                  const resumeF =
                    existing.nextTickF > ev.abs_f
                      ? existing.nextTickF
                      : ev.abs_f + reg.spec.tick_interval_f;
                  schedulePeriodicDotTick(existing, resumeF, 0, reg.spec.priority, despawnAbsF);
                }
              }
            }
          }
        }
      } else if (eff.type === 'buff') {
        const mod = eff.modifier;
        const sourceShackle = rosterMap.get(ev.actor)?.shackle ?? 0;
        const expiresAtF = resolveBuffExpiresAtF(mod, ev.abs_f, sourceShackle);
        const isEnemyDebuff =
          mod.scope === 'enemy' || mod.scope === 'all_enemies' || mod.scope === 'target';
        let targets: string[];
        if (mod.scope === 'self') {
          targets = [ev.actor];
        } else if (mod.scope === 'team') {
          targets = roster.entries.map((r) => r.convict_id);
        } else if (mod.scope === 'other_allies') {
          targets = roster.entries
            .filter((r) => r.convict_id !== ev.actor)
            .map((r) => r.convict_id);
        } else if (mod.scope === 'ally') {
          if (ev.lockedPos) {
            targets = ev.resolvedAllyId ? [ev.resolvedAllyId] : [];
          } else {
            targets = ev.targetUnit ? [ev.targetUnit] : [ev.actor];
          }
          if (eff.exclude_self) {
            targets = targets.filter((uid) => uid !== ev.actor);
          }
        } else if (mod.scope === 'all_enemies') {
          targets = getAliveTargetableEnemyIdsAt(ev.abs_f);
        } else {
          targets = ev.targetEnemyIds.filter((eid) => {
            const rt = enemyRuntime.get(eid);
            return Boolean(rt && !rt.defeated && rt.targetable);
          });
        }
        if (
          eff.area_filter_allies &&
          !isEnemyDebuff &&
          (mod.scope === 'team' || mod.scope === 'other_allies')
        ) {
          const tileSet = new Set(ev.affectedTiles.map((t) => `${t.x},${t.y}`));
          targets = targets.filter((uid) => {
            const pos = liveAllyPosMap.get(uid);
            return pos !== undefined && tileSet.has(`${pos.x},${pos.y}`);
          });
        }
        ev.resolvedBuffTargetIds = [...targets];

        if (!isEnemyDebuff) {
          for (const targetId of targets) {
            trackAllyBuffApply(targetId, ev.actor, mod, expiresAtF);
          }
          // 必殺バフ等の自身バフ付与を起点とする周期的マーク自動消去（periodic_mark_consumers）タイマーを起動
          for (const pcRt of periodicMarkConsumers.values()) {
            if (pcRt.ownerUnitId !== ev.actor) continue;
            if (pcRt.spec.target_summon_id) continue;
            const matchesAction = Boolean(pcRt.spec.trigger_action_ids?.includes(ev.actionId));
            const matchesSelfBuff =
              pcRt.spec.required_self_buff_id !== undefined &&
              pcRt.spec.required_self_buff_id === mod.id &&
              targets.includes(ev.actor);
            if (!matchesAction && !matchesSelfBuff) continue;
            pcRt.sessionSeq += 1;
            pcRt.startF = ev.abs_f;
            pcRt.startSubF = ev.sub_f;
            schedulePeriodicMarkConsumerTick(pcRt, 1);
          }
        }
        if (mod.move_count_gain && mod.move_count_gain > 0) {
          scheduleModifierMoveRecovery(
            mod,
            ev.actor === 'chief' ? 'chief' : 'buff',
            ev.abs_f,
            ev.sub_f,
            expiresAtF,
            ev.priority + 1,
            {
              sourceUnitId: ev.actor,
              commandId: ev.commandId,
              actionId: ev.actionId,
              enqueueFn: (mvEv) => insertSorted(mvEv),
            }
          );
        }
        if (expiresAtF !== null) {
          const stateKey = makeBuffStateKey(ev.actor, mod.id);
          for (const targetId of targets) {
            const key = `${isEnemyDebuff ? 'E' : 'A'}:${targetId}:${stateKey}`;
            buffExpiry.set(key, expiresAtF);
            insertSorted({
              id: allocId('buff_exp'),
              kind: 'buff_expire',
              sourceUnitId: ev.actor,
              modifierId: mod.id,
              targetUnitId: targetId,
              isEnemyDebuff,
              abs_f: expiresAtF,
              sub_f: 0,
              priority: 9,
              seqOrder: allocSeq(),
            });
          }
        }
      } else if (eff.type === 'move_count') {
        const casterEntry = ev.actor === 'chief' ? undefined : rosterMap.get(ev.actor);
        let resolvedAmount = eff.amount;
        if (eff.amounts_by_level && eff.amounts_by_level.length > 0) {
          const slotIdx =
            eff.skill_slot === 'normal'
              ? 0
              : eff.skill_slot === 'ult'
                ? 1
                : eff.skill_slot === 'passive1'
                  ? 2
                  : eff.skill_slot === 'passive2'
                    ? 3
                    : 1;
          const skillLv = casterEntry?.skills[slotIdx] ?? 10;
          const idx = Math.max(0, Math.min(eff.amounts_by_level.length - 1, skillLv - 1));
          resolvedAmount = eff.amounts_by_level[idx] ?? eff.amount;
        }
        if (eff.shackle_bonuses && casterEntry) {
          for (const sb of eff.shackle_bonuses) {
            if (casterEntry.shackle >= sb.min_shackle) {
              resolvedAmount += sb.bonus;
            }
          }
        }
        resolvedAmount = Math.max(0, Math.floor(resolvedAmount));
        if (resolvedAmount > 0) {
          insertSorted({
            id: allocId('mv_gain'),
            kind: 'move_count_gain',
            sourceType: ev.actor === 'chief' ? 'chief' : 'convict',
            sourceId: `${ev.actionId}:move_count`,
            sourceUnitId: ev.actor,
            commandId: ev.commandId,
            actionId: ev.actionId,
            amount: resolvedAmount,
            allowOverflow: Boolean(eff.allow_move_overflow),
            label: eff.note,
            abs_f: ev.abs_f,
            sub_f: ev.sub_f,
            priority: ev.priority,
            seqOrder: allocSeq(),
          });
        }
      } else if (eff.type === 'summon' && eff.faction === 'ally') {
        spawnAllySummon({
          sourceUnitId: ev.actor,
          summonId: eff.summon_id,
          label: eff.label,
          pos: { x: ev.targetPos.x, y: ev.targetPos.y },
          durationF: eff.duration_frames ?? eff.duration_f ?? PERMANENT_DURATION_F,
          maxActive: eff.max_active ?? eff.max_instances ?? 1,
          movable: Boolean(eff.movable),
          absF: ev.abs_f,
          subF: ev.sub_f,
          priority: ev.priority,
          commandId: ev.commandId,
          actionId: ev.actionId,
        });
      } else if (eff.type === 'summon' && eff.faction === 'enemy_targetable') {
        // 味方占有マス不可チェック（cannot_summon_on_ally_tile）
        if (eff.cannot_summon_on_ally_tile) {
          let occupantAllyId: string | null = null;
          for (const [allyId, allyPos] of liveAllyPosMap.entries()) {
            if (allyPos.x === ev.targetPos.x && allyPos.y === ev.targetPos.y) {
              occupantAllyId = allyId;
              break;
            }
          }
          if (occupantAllyId !== null) {
            summonOnAllyTileWarnings.push({
              commandId: ev.commandId,
              actor: ev.actor,
              actionId: ev.actionId,
              summonId: eff.summon_id,
              summonLabel: eff.label,
              absF: ev.abs_f,
              subF: ev.sub_f,
              pos: { x: ev.targetPos.x, y: ev.targetPos.y },
              occupantAllyId,
            });
            continue;
          }
        }

        // 同時上限チェック（max_active 超過時は最古召喚物を即消滅させて置換）
        const maxActive = eff.max_active ?? eff.max_instances ?? 1;
        const existingSame = Array.from(activeSummons.values()).filter(
          (s) => s.sourceUnitId === ev.actor && s.summonId === eff.summon_id
        );
        if (existingSame.length >= maxActive) {
          const replaceCount = existingSame.length - maxActive + 1;
          for (let i = 0; i < replaceCount; i += 1) {
            const oldest = existingSame[i];
            if (oldest) {
              despawnEnemySummon(oldest.instanceId, ev.abs_f, ev.sub_f, ev.priority, 'replaced');
            }
          }
        }

        // リンク先敵解決（transfer_to_linked_enemy / linked_enemy_mode 用）
        let linkedEnemyId: string | null = null;
        if (
          eff.linked_enemy_mode !== 'none' ||
          eff.damage_routing === 'transfer_to_linked_enemy'
        ) {
          const aliveNonSummons = waveResolution.enemies.filter((re) => {
            const rt = enemyRuntime.get(re.instanceId);
            return (
              re.reachable &&
              ev.abs_f >= re.appearF &&
              ev.abs_f >= re.targetableF &&
              (re.defeatedF === null || ev.abs_f < re.defeatedF) &&
              (!rt || (!rt.defeated && rt.targetable))
            );
          });
          if (
            (eff.linked_enemy_mode === 'target_unit' ||
              eff.damage_routing === 'transfer_to_linked_enemy') &&
            ev.targetUnit &&
            aliveNonSummons.some((re) => re.instanceId === ev.targetUnit)
          ) {
            linkedEnemyId = ev.targetUnit;
          } else if (eff.linked_enemy_mode === 'nearest_enemy') {
            let bestDist = Number.POSITIVE_INFINITY;
            for (const re of aliveNonSummons) {
              const ePos = toGridPos(getEnemyPositionAt(re.enemy, ev.abs_f, re.path));
              const dist = Math.abs(ePos.x - ev.targetPos.x) + Math.abs(ePos.y - ev.targetPos.y);
              if (dist < bestDist) {
                bestDist = dist;
                linkedEnemyId = re.instanceId;
              }
            }
          } else {
            const boss = aliveNonSummons.find((re) => re.enemy.classification === 'boss');
            linkedEnemyId = boss?.instanceId ?? aliveNonSummons[0]?.instanceId ?? null;
          }
        }

        const linkedSpec = linkedEnemyId ? waveResolution.enemyById[linkedEnemyId]?.enemy : undefined;
        const durationF = eff.duration_frames ?? eff.duration_f ?? 9999;
        const expiresAtF = durationF < PERMANENT_DURATION_F ? ev.abs_f + durationF : null;
        summonSeqCounter += 1;
        const summonInstanceId = `${eff.summon_id}#${summonSeqCounter}`;
        const casterRosterEntry = rosterMap.get(ev.actor);
        const shackle = casterRosterEntry?.shackle ?? 0;

        let auraFieldInstanceId: string | undefined;
        let auraArea: AreaSpec | undefined;
        let auraTiles: GridPos[] | undefined;
        let auraModifiers: ModifierSpec[] | undefined;
        if (eff.aura_modifiers && eff.aura_modifiers.length > 0) {
          auraFieldInstanceId = `summon_aura:${summonInstanceId}`;
          auraArea = resolveEffectiveAreaSpec(
            eff.aura_area ?? 'grid_3x3',
            eff.aura_area_shackle_overrides,
            shackle
          );
          auraTiles = resolveAreaTiles(auraArea, {
            anchor: ev.targetPos,
            board: stage.grid,
            ...(auraArea === 'self_attack_range' && ev.actor !== 'chief'
              ? { selfAttackRange: buildSelfAttackRangeInput(ev.actor, ev.abs_f) }
              : {}),
          });
          auraModifiers = eff.aura_modifiers.filter(
            (m) => checkRequires(m.requires, casterRosterEntry).satisfied
          );
        }

        const syntheticEnemySpec: EnemyInstance = {
          instance_id: summonInstanceId,
          name: eff.label,
          classification: 'normal',
          size: '1x1',
          allow_ally_overlap: false,
          stat_grades: linkedSpec?.stat_grades ?? {},
          stats: linkedSpec?.stats
            ? { ...linkedSpec.stats }
            : { hp: null, def: null, mdf: null },
          spawn: {
            appear_f: ev.abs_f,
            targetable_f: ev.abs_f,
            pos: { x: ev.targetPos.x, y: ev.targetPos.y },
          },
          core_spec: {
            has_core: false,
            initial_state: 'none',
            initial_cores: 0,
            break_duration_f: 0,
            expose_events: [],
          },
          path: [],
        };
        const syntheticResolved: ResolvedEnemyTiming = {
          instanceId: summonInstanceId,
          enemy: syntheticEnemySpec,
          waveStartF: 0,
          reachable: true,
          appearF: ev.abs_f,
          targetableF: ev.abs_f,
          defeatedF: null,
          rawDefeatedF: null,
          defeatSource: null,
          hasDefeatBeforeAppearAnomaly: false,
          exposeEvents: [],
          path: [],
        };

        const sumRuntime: ActiveEnemySummonRuntime = {
          instanceId: summonInstanceId,
          summonId: eff.summon_id,
          label: eff.label,
          sourceUnitId: ev.actor,
          pos: { x: ev.targetPos.x, y: ev.targetPos.y },
          damageRouting: eff.damage_routing,
          linkedEnemyId,
          untargetableByNormalAttack: eff.untargetable_by_normal_attack,
          spawnedAtF: ev.abs_f,
          expiresAtF,
          despawnOnStackZero: eff.despawn_on_stack_zero,
          onDespawnDrop: eff.on_despawn_drop,
          auraFieldInstanceId,
          auraArea,
          auraTiles,
          auraModifiers,
        };
        activeSummons.set(summonInstanceId, sumRuntime);
        enemyRuntime.set(summonInstanceId, {
          spec: syntheticEnemySpec,
          resolved: syntheticResolved,
          targetable: true,
          defeated: false,
          coreState: 'none',
          currentCores: 0,
          breakEndF: null,
          markExpiry: new Map(),
          coreContributors: [],
        });

        finalEvents.push({
          id: allocId('summon_spawn'),
          kind: 'enemy_summon_spawn',
          summonInstanceId,
          summonId: eff.summon_id,
          label: eff.label,
          sourceUnitId: ev.actor,
          commandId: ev.commandId,
          actionId: ev.actionId,
          pos: { x: ev.targetPos.x, y: ev.targetPos.y },
          damageRouting: eff.damage_routing,
          linkedEnemyId,
          untargetableByNormalAttack: eff.untargetable_by_normal_attack,
          durationF,
          expiresAtF,
          auraFieldInstanceId,
          auraArea,
          auraTiles,
          auraModifiers,
          inheritedStats: syntheticEnemySpec.stats,
          inheritedStatGrades: syntheticEnemySpec.stat_grades,
          abs_f: ev.abs_f,
          sub_f: ev.sub_f,
          priority: ev.priority,
          seqOrder: allocSeq(),
        });

        if (expiresAtF !== null) {
          insertSorted({
            kind: '__enemy_summon_expire',
            summonInstanceId,
            reason: 'expired',
            abs_f: expiresAtF,
            sub_f: 0,
            priority: 9,
            seqOrder: allocSeq(),
          });
        }

        // 初期マーク付与（initial_marks）
        for (const im of eff.initial_marks ?? []) {
          insertSorted({
            id: allocId('summon_init_mark'),
            kind: 'effect_hit',
            commandId: ev.commandId,
            actor: ev.actor,
            actionId: ev.actionId,
            actionCategory: ev.actionCategory,
            castAbsF: ev.castAbsF,
            castSubF: ev.castSubF,
            seq: ev.seq,
            area: 'tile',
            casterPos: { ...ev.casterPos },
            targetPos: { x: ev.targetPos.x, y: ev.targetPos.y },
            targetUnit: summonInstanceId,
            affectedTiles: [{ x: ev.targetPos.x, y: ev.targetPos.y }],
            targetEnemyIds: [summonInstanceId],
            effect: {
              type: 'mark',
              pri: ev.priority + 1,
              tag: im.tag,
              duration_f: im.duration_f,
              max_stacks: im.max_stacks,
            },
            abs_f: ev.abs_f,
            sub_f: ev.sub_f,
            priority: ev.priority + 1,
            seqOrder: allocSeq(),
          });
        }

        // 周期的マーク自動消去（periodic_mark_consumers）のタイマー起動（整数切り上げ固定ステップ周期）
        for (const pcRt of periodicMarkConsumers.values()) {
          if (pcRt.ownerUnitId !== ev.actor) continue;
          if (pcRt.spec.target_summon_id && pcRt.spec.target_summon_id !== eff.summon_id) continue;
          pcRt.sessionSeq += 1;
          pcRt.startF = ev.abs_f;
          pcRt.startSubF = ev.sub_f;
          schedulePeriodicMarkConsumerTick(pcRt, 1);
        }

        // 召喚確定時の初回追撃トリガー（例: 最後通牒 +5F 召喚と同時に初回【護衛行動】を発動）
        for (const reg of allMarkConsumeReactions) {
          if (reg.ownerUnitId !== ev.actor) continue;
          if (!reg.spec.initial_trigger_action_ids?.includes(ev.actionId)) continue;
          insertSorted({
            kind: '__mark_reaction_followup',
            ownerUnitId: reg.ownerUnitId,
            reaction: reg.spec,
            commandId: ev.commandId,
            triggerActionId: ev.actionId,
            castAbsF: ev.castAbsF,
            castSubF: ev.castSubF,
            originSummonInstanceId: summonInstanceId,
            abs_f: ev.abs_f,
            sub_f: ev.sub_f,
            priority: Math.max(ev.priority + 5, 20),
            seqOrder: allocSeq(),
          });
        }
      } else if (eff.type === 'field') {
        const list = fieldQueueByKey.get(eff.field_id) ?? [];
        fieldQueueByKey.set(eff.field_id, list);
        if (list.length >= eff.max_instances) {
          if (eff.overflow === 'reject') {
            continue;
          }
          list.shift();
        }
        const fieldInstanceId = `${eff.field_id}@${ev.id}`;
        const expiresAtF =
          eff.duration_f < PERMANENT_DURATION_F ? ev.abs_f + eff.duration_f : null;
        list.push({ instanceId: fieldInstanceId, expiresAtF });
        if (expiresAtF !== null) {
          insertSorted({
            id: allocId('field_exp'),
            kind: 'field_expire',
            fieldInstanceId,
            fieldId: eff.field_id,
            abs_f: expiresAtF,
            sub_f: 0,
            priority: 9,
            seqOrder: allocSeq(),
          });
        }
      }
      continue;
    }

    finalEvents.push(ev);
  }

  finalEvents.sort(compareEventOrder);

  const sim: SimulationTimeline = {
    chartId: chart.id,
    stageId: stage.id,
    rosterId: roster.id,
    fps: dataset.rules.fps,
    timeLimitF: stage.time_limit_f,
    dataset,
    stage,
    roster,
    chart,
    waveResolution,
    sortedCommands,
    events: finalEvents,
    skippedSteps,
    cancelledOpeningSummons,
    cancelledCasts,
    summonOnAllyTileWarnings,
    rejectedCommands: [],
    autoAttackSpans: [],
    castCancelSpans: [],
  };

  // HP 自傷・吸血・溢れ回復トラッカー稼働編成のみ 15fps 決定論的シミュレーションを実行（非対象編成はゼロコスト通過）
  if (!skipHpTracker && hasHpTrackerMechanics(dataset, roster)) {
    const hpSim = simulateBattleHpAndOverflow(sim, { locale });
    if (hpSim.generatedEvents.length > 0) {
      sim.events = [...sim.events, ...hpSim.generatedEvents].sort(compareEventOrder);
    }
    sim.hpSimulation = hpSim;
  }

  return sim;
}
