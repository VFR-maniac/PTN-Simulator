// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import {
  DEFAULT_LOCALE,
  resolveLocalizedText,
  translate,
  type Locale,
} from '../i18n/index.ts';
import { getFootprintTiles } from '../safety/safety_guard.ts';
import {
  resolveEffectiveStackMax,
  resolveEnemyFootprintDims,
  resolveStageInitialMoves,
  resolveStageMoveRestriction,
  type ActionSpec,
  type AreaFacing,
  type AreaSpec,
  type CrimebrandTriggerEvent,
  type DamageRouting,
  type EnemyInstance,
  type FootprintDims,
  type GameDataset,
  type GridPos,
  type GridSize,
  type ModifierSourceType,
  type ModifierSpec,
  type RosterFile,
  type StageMoveRestrictionSpec,
} from '../schema/index.ts';
import {
  resolveAreaTiles,
  resolveUnitEffectiveAttackRange,
  type ResolvedUnitAttackRange,
} from './area.ts';
import { applyReforgePassivePatches, resolveUnitReforge } from './reforge.ts';
import { compareTimePoint } from './time.ts';
import {
  checkRequires,
  getEnemyPositionAt,
  makeBuffStateKey,
  PERMANENT_DURATION_F,
  toGridPos,
  type ContinuousPos,
  type CoreDamageContribution,
  type SimulationTimeline,
  type StateProvenance,
  type TimelineEvent,
} from './timeline.ts';
import type { ResolvedEnemyTiming } from './waves.ts';

export interface LastUltProvenance {
  actionId: string;
  commandId: string;
  castAbsF: number;
  castSubF: number;
}

export interface CoreBreakProvenance extends StateProvenance {
  breakDurationF: number;
  contributors: CoreDamageContribution[];
}

export interface ActiveBuffInstance {
  sourceUnitId: string;
  sourceType: ModifierSourceType;
  modifier: ModifierSpec;
  appliedAtF: number;
  expiresAtF: number | null;
  remainingF: number | null;
  stacks: number;
  uniqueGroupKey?: string;
  crimebrandId?: string;
  triggerEvent?: CrimebrandTriggerEvent;
  firstProvenance?: StateProvenance;
  latestProvenance?: StateProvenance;
  /** ステータス変換（stat_transfer）の参照対象味方ユニット ID（例: 曜『災祭』の飲み込み対象） */
  transferTargetUnitId?: string;
  /** snapshot_on_cast 時点で対象味方に白値入替が発動していたかのスナップショット */
  snapshotWhiteStatSwapped?: 'atk_mdf' | 'atk_def' | null;
  /** 単一移動トークン型バフのトークン ID（例: 'manty'） */
  mobileTokenId?: string;
  /** 単一移動トークン離脱後の残余持続バフかどうか */
  isTokenLinger?: boolean;
  /** 複数所持上限付き永続状態マーカー ID（例: 'raindrop'） */
  stateMarkerId?: string;
  /** 状態マーカーの昇格状態バフか（例: 【活性化】） */
  isMarkerPromoted?: boolean;
  /** 状態マーカーの累計 HP 消費しきい値トリガー由来バフか（例: P2『陰雨』） */
  isMarkerDrainTrigger?: boolean;
}

export interface AllyHpSnapshot {
  currentHp: number;
  maxHp: number;
  cumulativeHpDrained: number;
  markerDrainedHp: number;
  overflowHealTotal: number;
  overflowHealAtkTotal: number;
  /** modifier.id -> 累積溢れ回復変換固定 ATK */
  overflowHealAtkByModifierId: Record<string, number>;
  drainPctPerSec: number;
  lifestealRate: number;
  drainTriggerStacks: number;
  drainTriggerMaxStacks: number;
}

export interface OverlimitBuffSnapshot {
  modifierId: string;
  stacks: number;
  maxStacks: number;
  remainingF: number;
  maxDurationF: number;
  appliedAtF: number;
  expiresAtF: number | null;
}

export interface ExpiredBuffRecord {
  targetUnitId: string;
  isEnemyDebuff: boolean;
  sourceUnitId: string;
  sourceType: ModifierSourceType;
  modifier: ModifierSpec;
  appliedAtF: number;
  expiredAtF: number;
  uniqueGroupKey?: string;
  crimebrandId?: string;
  triggerEvent?: CrimebrandTriggerEvent;
  provenance?: StateProvenance;
}

export interface ActiveMarkInstance {
  tag: string;
  stacks: number;
  maxStacks: number;
  appliedAtF: number;
  expiresAtF: number | null;
  remainingF: number | null;
  sourceUnitId: string;
  firstProvenance?: StateProvenance;
  latestProvenance?: StateProvenance;
  /** ステータス変換（stat_transfer）の参照対象味方ユニット ID（例: 曜『災祭』の飲み込み対象） */
  transferTargetUnitId?: string;
  /** snapshot_on_cast 時点で対象味方に白値入替が発動していたかのスナップショット */
  snapshotWhiteStatSwapped?: 'atk_mdf' | 'atk_def' | null;
  /** 単一移動トークン型バフのトークン ID（例: 'manty'） */
  mobileTokenId?: string;
  /** 単一移動トークン離脱後の残余持続バフかどうか */
  isTokenLinger?: boolean;
  /** 複数所持上限付き永続状態マーカー ID（例: 'raindrop'） */
  stateMarkerId?: string;
  /** 状態マーカーの昇格状態バフか（例: 【活性化】） */
  isMarkerPromoted?: boolean;
  /** 状態マーカーの累計 HP 消費しきい値トリガー由来バフか（例: P2『陰雨』） */
  isMarkerDrainTrigger?: boolean;
}

export interface AllyHpSnapshot {
  currentHp: number;
  maxHp: number;
  cumulativeHpDrained: number;
  markerDrainedHp: number;
  overflowHealTotal: number;
  overflowHealAtkTotal: number;
  /** modifier.id -> 累積溢れ回復変換固定 ATK */
  overflowHealAtkByModifierId: Record<string, number>;
  drainPctPerSec: number;
  lifestealRate: number;
  drainTriggerStacks: number;
  drainTriggerMaxStacks: number;
}

export interface OverlimitBuffSnapshot {
  modifierId: string;
  stacks: number;
  maxStacks: number;
  remainingF: number;
  maxDurationF: number;
  appliedAtF: number;
  expiresAtF: number | null;
}

export interface ActiveFieldInstance {
  instanceId: string;
  fieldId: string;
  label: string;
  sourceUnitId: string;
  centerPos: GridPos;
  area: AreaSpec;
  tiles: GridPos[];
  appliedAtF: number;
  expiresAtF: number | null;
  remainingF: number | null;
  modifiers: ModifierSpec[];
  provenance?: StateProvenance;
}

export interface ActiveGroundDropInstance {
  instanceId: string;
  dropId: string;
  label: string;
  sourceUnitId: string;
  pos: GridPos;
  spawnedAtF: number;
  maxActive: number;
  sourceSummonInstanceId?: string;
}

export interface AllySnapshot {
  convictId: string;
  name: string;
  pos: GridPos;
  lastUltId: string | null;
  lastUlt?: LastUltProvenance | null;
  inputLockRemainingF: number;
  cancelGuardRemainingF: number;
  activePassives: ModifierSpec[];
  inactivePassives: Array<{ modifier: ModifierSpec; reason: string }>;
  activeBuffs: ActiveBuffInstance[];
  /** HP・自傷消費・吸血・溢れ回復スナップショット（HP トラッカー稼働編成のみ付与） */
  hpState?: AllyHpSnapshot;
}

export interface EnemySnapshot {
  instanceId: string;
  name: string;
  classification: EnemyInstance['classification'];
  isElite: boolean;
  size: GridSize;
  footprintDims: FootprintDims;
  allowAllyOverlap: boolean;
  waveId?: string;
  appeared: boolean;
  targetable: boolean;
  defeated: boolean;
  defeatedAtF?: number | null;
  pos: ContinuousPos;
  gridPos: GridPos;
  footprint: GridPos[];
  hasCore: boolean;
  maxCores: number;
  coreState: 'none' | 'hidden' | 'exposed' | 'broken';
  currentCores: number;
  maxExposedCores: number;
  breakRemainingF: number;
  coreBreakProvenance?: CoreBreakProvenance | null;
  marks: Record<string, ActiveMarkInstance>;
  debuffs: ActiveBuffInstance[];
  statGrades: EnemyInstance['stat_grades'];
  stats: EnemyInstance['stats'];
  /** 敵扱い召喚物メタデータ（通常のステージ敵では undefined） */
  isSummon?: boolean;
  summonId?: string;
  summonSourceUnitId?: string;
  damageRouting?: DamageRouting;
  linkedEnemyId?: string | null;
  untargetableByNormalAttack?: boolean;
  expiresAtF?: number | null;
  remainingF?: number | null;
}

export interface ActiveAllySummonSnapshot {
  instanceId: string;
  summonId: string;
  label: string;
  sourceUnitId: string;
  pos: GridPos;
  spawnedAtF: number;
  expiresAtF: number | null;
  remainingF: number | null;
  movable: boolean;
}

export interface BattleSnapshot {
  absF: number;
  subF: number;
  maxPriority: number;
  fps: number;
  timeLimitF: number;
  stageId: string;
  rosterId: string;
  chartId: string;
  selectedBuffs: string[];
  selectedModules: string[];
  allies: Record<string, AllySnapshot>;
  enemies: Record<string, EnemySnapshot>;
  fields: ActiveFieldInstance[];
  /** 盤面上に存在する味方側召喚物一覧（例: ガオ【七星】・チェルシー【シディー】等） */
  allySummons: ActiveAllySummonSnapshot[];
  /** 盤面上に存在する地面ドロップオブジェクト一覧（例: 【平和の羽】） */
  groundDrops: ActiveGroundDropInstance[];
  activeEvents: TimelineEvent[];
  // 戦闘状態・行動回数・直近移動コンテキスト
  lastMovedAllyId: string | null;
  lastMovedAllyProvenance: StateProvenance | null;
  potestasCastCount: number;
  ultCastCountByUnit: Record<string, number>;
  defeatedEnemyCount: number;
  /** ユニット別の累計敵撃破数（明示 enemy_defeat_killers または撃破直前の最終ダメージ付与者ベース） */
  defeatedCountByUnit: Record<string, number>;
  teamProfessionCount: number;
  expiredBuffs: ExpiredBuffRecord[];
  /** 単一移動トークンの現在所持者マップ（key = `${sourceUnitId}:${tokenId}`, value = bearerUnitId | null） */
  mobileTokenBearers: Record<string, string | null>;
  /** 複数所持状態マーカーの現在所持者一覧（key = `${sourceUnitId}:${markerId}`, value = bearerUnitId[]） */
  stateMarkerBearers: Record<string, string[]>;
  /** 複数所持状態マーカーの昇格中保持者マップ（key = `${sourceUnitId}:${markerId}`, value = Record<bearerId, remainingF | null>） */
  stateMarkerPromotedBearers: Record<string, Record<string, number | null>>;
  /** 局長権能【限界突破】消費バフ（深層狂瞳等）の現在スタック数・残り持続フレームスナップショット */
  overlimitBuff: OverlimitBuffSnapshot | null;
  /** 現在時刻における残移動回数（無制限ステージでは null） */
  remainingMoves: number | null;
  /** ステージの移動回数上限（無制限ステージでは null） */
  maxMoves: number | null;
  /** 現在時刻までに消費した移動回数（2人スワップは1消費・moves_to_targetは0消費） */
  usedMoves: number;
  /** ステージの移動範囲制限設定（未設定時は null） */
  moveRestriction: StageMoveRestrictionSpec | null;
}

export interface GetStateOptions {
  // 同一フレーム内の処理優先度上限（例: 20 を指定すると pri 30 破核・pri 40 マーク適用前の状態を復元）
  maxPriority?: number;
  locale?: Locale;
  /** 外部（DamageLedger 等）で再評価したフレーム単位 HP スナップショットの上書き */
  hpSnapshotsOverride?: Readonly<Record<string, AllyHpSnapshot>>;
}

interface MutableAllyState {
  convictId: string;
  name: string;
  pos: GridPos;
  lastUltId: string | null;
  lastUlt: LastUltProvenance | null;
  inputLockEndF: number;
  cancelGuardEndF: number;
  lastCancelMode: ActionSpec['cancel_mode'];
  activePassives: ModifierSpec[];
  inactivePassives: Array<{ modifier: ModifierSpec; reason: string }>;
  buffs: Map<string, ActiveBuffInstance>;
}

interface MutableEnemyState {
  spec: EnemyInstance;
  resolved: ResolvedEnemyTiming;
  defeated: boolean;
  coreState: 'none' | 'hidden' | 'exposed' | 'broken';
  currentCores: number;
  maxExposedCores: number;
  breakEndF: number | null;
  coreContributors: CoreDamageContribution[];
  coreBreakProvenance: CoreBreakProvenance | null;
  marks: Map<string, ActiveMarkInstance>;
  debuffs: Map<string, ActiveBuffInstance>;
  summonMeta?: {
    summonId: string;
    sourceUnitId: string;
    damageRouting: DamageRouting;
    linkedEnemyId: string | null;
    untargetableByNormalAttack: boolean;
    expiresAtF: number | null;
  };
}

function upsertBuff(
  map: Map<string, ActiveBuffInstance>,
  sourceUnitId: string,
  sourceType: ModifierSourceType,
  modifier: ModifierSpec,
  appliedAtF: number,
  expiresAtF: number | null,
  provenance?: StateProvenance,
  meta?: {
    uniqueGroupKey?: string;
    crimebrandId?: string;
    triggerEvent?: CrimebrandTriggerEvent;
    transferTargetUnitId?: string;
    snapshotWhiteStatSwapped?: 'atk_mdf' | 'atk_def' | null;
    mobileTokenId?: string;
    isTokenLinger?: boolean;
    stateMarkerId?: string;
    isMarkerPromoted?: boolean;
    isMarkerDrainTrigger?: boolean;
    sourceShackle?: number;
  }
): void {
  const key = makeBuffStateKey(sourceUnitId, modifier.id, meta?.uniqueGroupKey);
  const existing = map.get(key);
  const maxStacks = resolveEffectiveStackMax(modifier.stack, meta?.sourceShackle ?? 0);
  const addStacks = modifier.stack?.add_stacks ?? 1;
  if (!existing) {
    map.set(key, {
      sourceUnitId,
      sourceType,
      modifier,
      appliedAtF,
      expiresAtF,
      remainingF: null,
      stacks: Math.min(maxStacks, addStacks),
      uniqueGroupKey: meta?.uniqueGroupKey,
      crimebrandId: meta?.crimebrandId,
      triggerEvent: meta?.triggerEvent,
      firstProvenance: provenance ? { ...provenance } : undefined,
      latestProvenance: provenance ? { ...provenance } : undefined,
      transferTargetUnitId: meta?.transferTargetUnitId,
      snapshotWhiteStatSwapped: meta?.snapshotWhiteStatSwapped,
      mobileTokenId: meta?.mobileTokenId,
      isTokenLinger: meta?.isTokenLinger,
      stateMarkerId: meta?.stateMarkerId,
      isMarkerPromoted: meta?.isMarkerPromoted,
      isMarkerDrainTrigger: meta?.isMarkerDrainTrigger,
    });
    return;
  }

  const nextStacks = modifier.stack?.reset_stacks_on_apply
    ? Math.min(maxStacks, addStacks)
    : Math.min(maxStacks, existing.stacks + addStacks);
  const refresh = modifier.stack?.refresh_on_add ?? true;
  const bonusF = modifier.stack?.duration_bonus_per_stack_f ?? 0;

  let nextExpiresAtF = existing.expiresAtF;
  if (refresh) {
    nextExpiresAtF = expiresAtF;
  } else if (existing.expiresAtF !== null && bonusF > 0 && nextStacks > existing.stacks) {
    nextExpiresAtF = existing.expiresAtF + bonusF;
  }

  map.set(key, {
    ...existing,
    appliedAtF,
    expiresAtF: nextExpiresAtF,
    stacks: nextStacks,
    uniqueGroupKey: meta?.uniqueGroupKey ?? existing.uniqueGroupKey,
    crimebrandId: meta?.crimebrandId ?? existing.crimebrandId,
    triggerEvent: meta?.triggerEvent ?? existing.triggerEvent,
    firstProvenance: existing.firstProvenance ?? (provenance ? { ...provenance } : undefined),
    latestProvenance: provenance ? { ...provenance } : existing.latestProvenance,
    transferTargetUnitId: meta?.transferTargetUnitId ?? existing.transferTargetUnitId,
    snapshotWhiteStatSwapped:
      meta?.snapshotWhiteStatSwapped !== undefined
        ? meta.snapshotWhiteStatSwapped
        : existing.snapshotWhiteStatSwapped,
    mobileTokenId: meta?.mobileTokenId ?? existing.mobileTokenId,
    isTokenLinger:
      meta?.isTokenLinger !== undefined ? meta.isTokenLinger : existing.isTokenLinger,
    stateMarkerId: meta?.stateMarkerId ?? existing.stateMarkerId,
    isMarkerPromoted:
      meta?.isMarkerPromoted !== undefined ? meta.isMarkerPromoted : existing.isMarkerPromoted,
    isMarkerDrainTrigger:
      meta?.isMarkerDrainTrigger !== undefined
        ? meta.isMarkerDrainTrigger
        : existing.isMarkerDrainTrigger,
  });
}

type UnitMoveEvent = Extract<TimelineEvent, { kind: 'unit_move' }>;

function sameGridPos(a: GridPos, b: GridPos): boolean {
  return a.x === b.x && a.y === b.y;
}

function getUnitMoveMoverKey(mv: UnitMoveEvent): string {
  return mv.summonId ? `summon:${mv.actor}:${mv.summonId}` : mv.actor;
}

// 2人同時スワップ移動（操作主体 sub_f -> 押し出された交換相手 sub_f + 1）の相方 unit_move を検出する。
// 実機上スワップは同一フレーム内で不可分に成立するため、操作主体の (abs_f, sub_f) 時点で
// 相方の押し出し移動が未適用となって同マス重複が発生するのを防止する。
// 味方本体⇔移動可能な味方召喚物（例: ガオ⇔【七星】）のスワップも同じ moverKey 分離で不可分解決する。
function findAtomicSwapPartnerMove(
  events: readonly TimelineEvent[],
  startIndex: number,
  primaryMove: UnitMoveEvent
): UnitMoveEvent | null {
  const primaryStationary = sameGridPos(primaryMove.fromPos, primaryMove.toPos);
  const primaryMoverKey = getUnitMoveMoverKey(primaryMove);
  for (let j = startIndex + 1; j < events.length; j += 1) {
    const cand = events[j];
    if (!cand || cand.abs_f !== primaryMove.abs_f || cand.sub_f > primaryMove.sub_f + 1) {
      break;
    }
    if (
      cand.kind === 'unit_move' &&
      !cand.isSkillMove &&
      cand.sub_f >= primaryMove.sub_f &&
      cand.sub_f <= primaryMove.sub_f + 1 &&
      getUnitMoveMoverKey(cand) !== primaryMoverKey
    ) {
      // 通常スワップ（相方が操作主体の移動元へ入る）および同フレーム再スワップ戻し（双方元座標へ戻る）を不可分ペア扱い
      if (
        (!primaryStationary &&
          sameGridPos(cand.toPos, primaryMove.fromPos) &&
          sameGridPos(primaryMove.toPos, cand.fromPos)) ||
        (primaryStationary &&
          cand.sub_f === primaryMove.sub_f + 1 &&
          sameGridPos(cand.fromPos, cand.toPos))
      ) {
        return cand;
      }
    }
  }
  return null;
}

// 任意の (abs_f, sub_f) に対する盤面・戦闘状態スナップショットを O(イベント数) で決定的に算出する
export function getStateAt(
  sim: SimulationTimeline,
  absF: number,
  subF = 0,
  options: GetStateOptions = {}
): BattleSnapshot {
  const maxPriority = options.maxPriority ?? Number.MAX_SAFE_INTEGER;
  const locale = options.locale ?? DEFAULT_LOCALE;
  const targetTime = { abs_f: absF, sub_f: subF };

  const suppressedModsByUnit = new Map<string, Set<string>>();
  for (const cancel of sim.cancelledOpeningSummons ?? []) {
    if (cancel.suppressedModifierIds.length === 0) continue;
    const set = suppressedModsByUnit.get(cancel.unitId) ?? new Set<string>();
    for (const mid of cancel.suppressedModifierIds) {
      set.add(mid);
    }
    suppressedModsByUnit.set(cancel.unitId, set);
  }

  const maxMoves: number | null =
    sim.stage.move_limit !== undefined ? Math.max(0, Math.floor(sim.stage.move_limit)) : null;
  let remainingMoves: number | null = resolveStageInitialMoves(sim.stage);
  let usedMoves = 0;
  const moveRestriction = resolveStageMoveRestriction(sim.stage);
  let countedSwapPartnerMoveIds: Set<string> | null = null;
  let appliedMoveEventIds: Set<string> | null = null;

  const allyStates = new Map<string, MutableAllyState>();
  const rosterShackleById = new Map<string, number>();
  for (const entry of sim.roster.entries) {
    rosterShackleById.set(entry.convict_id, entry.shackle);
    const convict = sim.dataset.convicts[entry.convict_id];
    const initPos = sim.chart.initial_positions[entry.convict_id] ?? { x: 0, y: 0 };
    const activePassives: ModifierSpec[] = [];
    const inactivePassives: Array<{ modifier: ModifierSpec; reason: string }> = [];
    const suppressedMods = suppressedModsByUnit.get(entry.convict_id);

    if (convict) {
      let combinedPassives: readonly ModifierSpec[] = convict.passives;
      if (convict.reforge && entry.reforge && entry.reforge.stage > 0) {
        const unitReforge = resolveUnitReforge(convict, entry, sim.dataset.reforgeExAnchors);
        if ((unitReforge.passivePatches?.length ?? 0) > 0) {
          const patchedPassives: ModifierSpec[] = [];
          for (const passive of convict.passives) {
            const patched = applyReforgePassivePatches(passive, unitReforge);
            if (!patched.disabled) {
              patchedPassives.push(patched.modifier);
            }
          }
          combinedPassives =
            unitReforge.modifiers.length > 0
              ? [...patchedPassives, ...unitReforge.modifiers]
              : patchedPassives;
        } else if (unitReforge.modifiers.length > 0) {
          combinedPassives = [...convict.passives, ...unitReforge.modifiers];
        }
      }
      for (const passive of combinedPassives) {
        if (suppressedMods?.has(passive.id)) {
          inactivePassives.push({
            modifier: passive,
            reason: translate(locale, 'engine.req.openingSummonCancelled'),
          });
          continue;
        }
        if (passive.source_type === 'ecb' && entry.ecb_level <= 0) {
          inactivePassives.push({
            modifier: passive,
            reason: translate(locale, 'engine.req.ecbLocked'),
          });
          continue;
        }
        const req = checkRequires(passive.requires, entry, locale);
        if (req.satisfied) {
          activePassives.push(passive);
        } else {
          inactivePassives.push({
            modifier: passive,
            reason: req.reason ?? translate(locale, 'engine.req.fallback'),
          });
        }
      }
    }

    allyStates.set(entry.convict_id, {
      convictId: entry.convict_id,
      name: resolveLocalizedText(convict?.name, locale, undefined, entry.convict_id),
      pos: { x: initPos.x, y: initPos.y },
      lastUltId: null,
      lastUlt: null,
      inputLockEndF: 0,
      cancelGuardEndF: 0,
      lastCancelMode: 'after_lock',
      activePassives,
      inactivePassives,
      buffs: new Map(),
    });
  }

  const enemyStates = new Map<string, MutableEnemyState>();
  for (const resolved of sim.waveResolution.enemies) {
    const enemy = resolved.enemy;
    enemyStates.set(enemy.instance_id, {
      spec: enemy,
      resolved,
      defeated: false,
      coreState: enemy.core_spec.initial_state,
      currentCores: enemy.core_spec.initial_cores,
      maxExposedCores: enemy.core_spec.initial_cores,
      breakEndF: null,
      coreContributors: [],
      coreBreakProvenance: null,
      marks: new Map(),
      debuffs: new Map(),
    });
  }

  const isEnemyAliveAndTargetable = (enemy: MutableEnemyState, evAbsF: number): boolean =>
    enemy.resolved.reachable &&
    !enemy.defeated &&
    evAbsF >= enemy.resolved.targetableF &&
    (enemy.resolved.defeatedF === null || evAbsF < enemy.resolved.defeatedF);

  const activeFields: ActiveFieldInstance[] = [];
  const activeAllySummons: ActiveAllySummonSnapshot[] = [];
  const activeGroundDrops: ActiveGroundDropInstance[] = [];
  const applyAllySummonSpawn = (
    ev: Extract<TimelineEvent, { kind: 'ally_summon_spawn' }>
  ): void => {
    if (activeAllySummons.some((s) => s.instanceId === ev.summonInstanceId)) return;
    activeAllySummons.push({
      instanceId: ev.summonInstanceId,
      summonId: ev.summonId,
      label: resolveLocalizedText(ev.label, locale, undefined, ev.summonId),
      sourceUnitId: ev.sourceUnitId,
      pos: { x: ev.pos.x, y: ev.pos.y },
      spawnedAtF: ev.abs_f,
      expiresAtF: ev.expiresAtF,
      remainingF: null,
      movable: Boolean(ev.movable),
    });
  };
  const applyAllySummonDespawn = (
    ev: Extract<TimelineEvent, { kind: 'ally_summon_despawn' }>
  ): void => {
    const idx = activeAllySummons.findIndex((s) => s.instanceId === ev.summonInstanceId);
    if (idx >= 0) {
      activeAllySummons.splice(idx, 1);
    }
  };
  const activeEvents: TimelineEvent[] = [];
  const expiredBuffs: ExpiredBuffRecord[] = [];
  const expiredBuffKeySet = new Set<string>();
  const recordExpiredBuff = (rec: ExpiredBuffRecord): void => {
    const dedupKey = `${rec.isEnemyDebuff ? 'E' : 'A'}:${rec.targetUnitId}:${makeBuffStateKey(
      rec.sourceUnitId,
      rec.modifier.id,
      rec.uniqueGroupKey
    )}:${rec.expiredAtF}`;
    if (expiredBuffKeySet.has(dedupKey)) return;
    expiredBuffKeySet.add(dedupKey);
    expiredBuffs.push(rec);
  };

  let lastMovedAllyId: string | null = null;
  let lastMovedAllyProvenance: StateProvenance | null = null;
  let potestasCastCount = 0;
  const mobileTokenBearers: Record<string, string | null> = {};
  const chiefOverlimitBuffs = new Map<string, ActiveBuffInstance>();
  let defeatedEnemyCount = 0;
  const defeatedCountByUnit: Record<string, number> = {};
  const lastDamagerByEnemy = new Map<string, string>();
  const ultCastCountByUnit: Record<string, number> = {};
  const uniqueProfessions = new Set<string>();
  for (const entry of sim.roster.entries) {
    ultCastCountByUnit[entry.convict_id] = 0;
    const tendency = sim.dataset.convicts[entry.convict_id]?.tendency;
    if (tendency) {
      uniqueProfessions.add(tendency);
    }
  }
  const teamProfessionCount = uniqueProfessions.size;

  const applyUnitMove = (mv: UnitMoveEvent): void => {
    // 移動可能な味方召喚物（例: ガオ【七星】）の移動は対象召喚物の座標のみ更新し、
    // 召喚主本体の座標や直近移動味方（lastMovedAllyId）には干渉させない
    if (mv.summonId) {
      let targetSummon: ActiveAllySummonSnapshot | undefined;
      if (mv.summonInstanceId) {
        targetSummon = activeAllySummons.find((s) => s.instanceId === mv.summonInstanceId);
      }
      if (!targetSummon) {
        for (let idx = activeAllySummons.length - 1; idx >= 0; idx -= 1) {
          const cand = activeAllySummons[idx];
          if (cand && cand.sourceUnitId === mv.actor && cand.summonId === mv.summonId) {
            targetSummon = cand;
            break;
          }
        }
      }
      if (targetSummon) {
        targetSummon.pos = { x: mv.toPos.x, y: mv.toPos.y };
      }
      return;
    }

    const ally = allyStates.get(mv.actor);
    if (!ally) return;
    ally.pos = { x: mv.toPos.x, y: mv.toPos.y };
    // スワップ移動時は操作主体 (sub_f) -> 押し出された側 (sub_f + 1) の順に解決されるため、
    // 最後に解決された移動コマンドのアクターが直近移動味方となる
    lastMovedAllyId = mv.actor;
    lastMovedAllyProvenance = {
      commandId: mv.commandId,
      sourceUnitId: mv.actor,
      actionId: 'move',
      castAbsF: mv.abs_f,
      castSubF: mv.sub_f,
      effectAbsF: mv.abs_f,
      effectSubF: mv.sub_f,
      effectPriority: mv.priority,
    };
  };

  const applyBuffEvent = (ev: Extract<TimelineEvent, { kind: 'buff_apply' }>): void => {
    const isEnemyDebuff =
      ev.targetScope === 'enemy' ||
      ev.targetScope === 'all_enemies' ||
      ev.targetScope === 'target';
    const buffProv: StateProvenance = {
      commandId: ev.commandId,
      sourceUnitId: ev.sourceUnitId,
      actionId: ev.actionId,
      castAbsF: ev.castAbsF,
      castSubF: ev.castSubF,
      effectAbsF: ev.abs_f,
      effectSubF: ev.sub_f,
      effectPriority: ev.priority,
    };
    const transferTargetUnitId =
      ev.transferTargetUnitId ??
      (ev.modifier.stat_transfer?.source === 'caster' ? ev.sourceUnitId : undefined);
    let snapshotWhiteStatSwapped: 'atk_mdf' | 'atk_def' | null | undefined;
    if (
      ev.modifier.stat_transfer &&
      ev.modifier.stat_transfer.eval_mode === 'snapshot_on_cast' &&
      transferTargetUnitId
    ) {
      const tAlly = allyStates.get(transferTargetUnitId);
      let swapped: 'atk_mdf' | 'atk_def' | null = null;
      if (tAlly) {
        for (const b of tAlly.buffs.values()) {
          if (b.modifier.swap_white_stats) {
            swapped = b.modifier.swap_white_stats;
            break;
          }
        }
      }
      snapshotWhiteStatSwapped = swapped;
    }
    const buffMeta = {
      uniqueGroupKey: ev.uniqueGroupKey,
      crimebrandId: ev.crimebrandId,
      triggerEvent: ev.triggerEvent,
      transferTargetUnitId,
      snapshotWhiteStatSwapped,
      mobileTokenId: ev.mobileTokenId,
      isTokenLinger: ev.isTokenLinger,
      stateMarkerId: ev.stateMarkerId,
      isMarkerPromoted: ev.isMarkerPromoted,
      isMarkerDrainTrigger: ev.isMarkerDrainTrigger,
      sourceShackle: rosterShackleById.get(ev.sourceUnitId) ?? 0,
    };
    if (ev.mobileTokenId && !ev.isTokenLinger && ev.targetUnitIds.length > 0) {
      mobileTokenBearers[`${ev.sourceUnitId}:${ev.mobileTokenId}`] = ev.targetUnitIds[0]!;
    }
    if (!isEnemyDebuff && ev.modifier.id === 'chief_overlimit_atk') {
      upsertBuff(
        chiefOverlimitBuffs,
        ev.sourceUnitId,
        ev.sourceType,
        ev.modifier,
        ev.abs_f,
        ev.expiresAtF,
        buffProv,
        buffMeta
      );
    }
    for (const targetId of ev.targetUnitIds) {
      if (isEnemyDebuff) {
        const enemy = enemyStates.get(targetId);
        if (enemy && isEnemyAliveAndTargetable(enemy, ev.abs_f)) {
          upsertBuff(
            enemy.debuffs,
            ev.sourceUnitId,
            ev.sourceType,
            ev.modifier,
            ev.abs_f,
            ev.expiresAtF,
            buffProv,
            buffMeta
          );
        }
      } else {
        const ally = allyStates.get(targetId);
        if (ally) {
          upsertBuff(
            ally.buffs,
            ev.sourceUnitId,
            ev.sourceType,
            ev.modifier,
            ev.abs_f,
            ev.expiresAtF,
            buffProv,
            buffMeta
          );
        }
      }
    }
  };

  for (let evIdx = 0; evIdx < sim.events.length; evIdx += 1) {
    const ev = sim.events[evIdx]!;
    const cmp = compareTimePoint(ev, targetTime);
    if (cmp > 0) {
      break;
    }
    if (cmp === 0 && ev.priority > maxPriority) {
      continue;
    }
    if (cmp === 0) {
      activeEvents.push(ev);
    }

    switch (ev.kind) {
      case 'wave_start':
      case 'enemy_appear':
      case 'enemy_targetable':
      case 'energy_gain':
        break;

      case 'move_count_gain': {
        if (maxMoves !== null && remainingMoves !== null) {
          const next = remainingMoves + ev.amount;
          remainingMoves = ev.allowOverflow
            ? Math.max(0, next)
            : Math.min(maxMoves, Math.max(0, next));
        }
        break;
      }

      case 'enemy_defeat': {
        defeatedEnemyCount += 1;
        const killerUnitId =
          sim.chart.enemy_defeat_killers?.[ev.enemyId] ?? lastDamagerByEnemy.get(ev.enemyId);
        if (killerUnitId) {
          defeatedCountByUnit[killerUnitId] = (defeatedCountByUnit[killerUnitId] ?? 0) + 1;
        }
        const enemy = enemyStates.get(ev.enemyId);
        if (enemy) {
          enemy.defeated = true;
          enemy.coreState = enemy.spec.core_spec.has_core ? 'hidden' : 'none';
          enemy.currentCores = 0;
          enemy.breakEndF = null;
          enemy.coreContributors = [];
          enemy.coreBreakProvenance = null;
          enemy.marks.clear();
          enemy.debuffs.clear();
        }
        break;
      }

      case 'core_expose': {
        const enemy = enemyStates.get(ev.enemyId);
        if (
          enemy &&
          !enemy.defeated &&
          enemy.spec.core_spec.has_core &&
          enemy.coreState !== 'broken'
        ) {
          enemy.coreState = 'exposed';
          enemy.currentCores = ev.count;
          enemy.maxExposedCores = ev.count;
          enemy.coreContributors = [];
          enemy.coreBreakProvenance = null;
        }
        break;
      }

      case 'core_break_start': {
        const enemy = enemyStates.get(ev.enemyId);
        if (enemy && !enemy.defeated) {
          enemy.coreState = 'broken';
          enemy.currentCores = 0;
          enemy.breakEndF = ev.abs_f + ev.breakDurationF;
          enemy.coreBreakProvenance = {
            commandId: ev.sourceCommandId,
            sourceUnitId: ev.sourceActor,
            actionId: ev.sourceActionId,
            castAbsF: ev.sourceCastAbsF,
            castSubF: ev.sourceCastSubF,
            effectAbsF: ev.abs_f,
            effectSubF: ev.sub_f,
            effectPriority: ev.priority,
            seq: ev.sourceSeq,
            breakDurationF: ev.breakDurationF,
            contributors:
              ev.contributors !== undefined
                ? ev.contributors.map((c) => ({ ...c }))
                : enemy.coreContributors.map((c) => ({ ...c })),
          };
        }
        break;
      }

      case 'core_break_end': {
        const enemy = enemyStates.get(ev.enemyId);
        if (enemy && !enemy.defeated && enemy.coreState === 'broken' && enemy.breakEndF === ev.abs_f) {
          enemy.coreState = 'hidden';
          enemy.currentCores = 0;
          enemy.breakEndF = null;
          enemy.coreContributors = [];
          enemy.coreBreakProvenance = null;
        }
        break;
      }

      case 'command_input': {
        if (ev.command.actor === 'chief') {
          potestasCastCount += 1;
          break;
        }
        const ally = allyStates.get(ev.command.actor);
        if (!ally) break;

        // 楽章空切替（category: 'switch'）や移動では直前使用必殺ID (lastUltId) を上書きしない
        if (ev.actionCategory === 'ult') {
          ultCastCountByUnit[ev.command.actor] = (ultCastCountByUnit[ev.command.actor] ?? 0) + 1;
          ally.lastUltId = ev.command.action_id;
          ally.lastUlt = {
            actionId: ev.command.action_id,
            commandId: ev.command.id,
            castAbsF: ev.abs_f,
            castSubF: ev.sub_f,
          };
        }

        // 正規の空切替／移動キャンセルで効果保証硬直を解除
        if (
          ally.lastCancelMode === 'movement_switch_cancel' &&
          ev.command.purpose === 'cancel' &&
          (ev.actionCategory === 'switch' || ev.actionCategory === 'move')
        ) {
          ally.cancelGuardEndF = ev.abs_f;
        }

        if (ev.inputLockF > 0) {
          ally.inputLockEndF = Math.max(ally.inputLockEndF, ev.abs_f + ev.inputLockF);
        }
        if (ev.cancelGuardF > 0) {
          ally.cancelGuardEndF = Math.max(ally.cancelGuardEndF, ev.abs_f + ev.cancelGuardF);
          ally.lastCancelMode = ev.cancelMode;
        }
        break;
      }

      case 'unit_move': {
        if (appliedMoveEventIds?.has(ev.id)) {
          break;
        }
        applyUnitMove(ev);
        const swapPartner = !ev.isSkillMove
          ? findAtomicSwapPartnerMove(sim.events, evIdx, ev)
          : null;
        if (!ev.isSkillMove && !countedSwapPartnerMoveIds?.has(ev.id)) {
          usedMoves += 1;
          if (maxMoves !== null && remainingMoves !== null) {
            remainingMoves = Math.max(0, remainingMoves - 1);
          }
          if (swapPartner) {
            if (!countedSwapPartnerMoveIds) countedSwapPartnerMoveIds = new Set<string>();
            countedSwapPartnerMoveIds.add(swapPartner.id);
          }
        }
        // 現在時刻 (absF, subF) と一致する操作主体の移動に、直後 sub_f <= +1 のスワップ押し出し移動が
        // ペア存在する場合は不可分に解決し、同フレームでの同マス重複および lastMovedAllyId 不整合を防止する
        if (cmp === 0 && swapPartner && swapPartner.priority <= maxPriority) {
          if (!appliedMoveEventIds) appliedMoveEventIds = new Set<string>();
          appliedMoveEventIds.add(swapPartner.id);
          applyUnitMove(swapPartner);
          activeEvents.push(swapPartner);
          for (let j = evIdx + 1; j < sim.events.length; j += 1) {
            const follow = sim.events[j];
            if (
              !follow ||
              follow.abs_f !== swapPartner.abs_f ||
              follow.sub_f > swapPartner.sub_f
            ) {
              break;
            }
            if (
              follow.kind === 'buff_apply' &&
              follow.sub_f === swapPartner.sub_f &&
              follow.commandId === swapPartner.commandId &&
              follow.priority <= maxPriority
            ) {
              applyBuffEvent(follow);
              activeEvents.push(follow);
            } else if (
              follow.kind === 'ally_summon_spawn' &&
              follow.sub_f === swapPartner.sub_f &&
              (follow.commandId === swapPartner.commandId || follow.commandId === ev.commandId) &&
              follow.priority <= maxPriority
            ) {
              applyAllySummonSpawn(follow);
              activeEvents.push(follow);
            } else if (
              follow.kind === 'ally_summon_despawn' &&
              follow.sub_f === swapPartner.sub_f &&
              follow.priority <= maxPriority
            ) {
              applyAllySummonDespawn(follow);
              activeEvents.push(follow);
            }
          }
        }
        break;
      }

      case 'buff_apply': {
        applyBuffEvent(ev);
        break;
      }

      case 'buff_expire': {
        const key = makeBuffStateKey(ev.sourceUnitId, ev.modifierId, ev.uniqueGroupKey);
        if (ev.isEnemyDebuff) {
          const enemy = enemyStates.get(ev.targetUnitId);
          const cur = enemy?.debuffs.get(key);
          if (enemy && cur && (ev.force || cur.expiresAtF === ev.abs_f)) {
            recordExpiredBuff({
              targetUnitId: ev.targetUnitId,
              isEnemyDebuff: true,
              sourceUnitId: cur.sourceUnitId,
              sourceType: cur.sourceType,
              modifier: cur.modifier,
              appliedAtF: cur.appliedAtF,
              expiredAtF: ev.abs_f,
              uniqueGroupKey: cur.uniqueGroupKey,
              crimebrandId: cur.crimebrandId,
              triggerEvent: cur.triggerEvent,
              provenance: cur.latestProvenance ?? cur.firstProvenance,
            });
            enemy.debuffs.delete(key);
          }
        } else {
          const ally = allyStates.get(ev.targetUnitId);
          const cur = ally?.buffs.get(key);
          if (ally && cur && (ev.force || cur.expiresAtF === ev.abs_f)) {
            recordExpiredBuff({
              targetUnitId: ev.targetUnitId,
              isEnemyDebuff: false,
              sourceUnitId: cur.sourceUnitId,
              sourceType: cur.sourceType,
              modifier: cur.modifier,
              appliedAtF: cur.appliedAtF,
              expiredAtF: ev.abs_f,
              uniqueGroupKey: cur.uniqueGroupKey,
              crimebrandId: cur.crimebrandId,
              triggerEvent: cur.triggerEvent,
              provenance: cur.latestProvenance ?? cur.firstProvenance,
            });
            ally.buffs.delete(key);
          }
          if (ev.modifierId === 'chief_overlimit_atk') {
            const curOverlimit = chiefOverlimitBuffs.get(key);
            if (curOverlimit && (ev.force || curOverlimit.expiresAtF === ev.abs_f)) {
              chiefOverlimitBuffs.delete(key);
            }
          }
        }
        break;
      }

      case 'mark_expire': {
        const enemy = enemyStates.get(ev.enemyId);
        const cur = enemy?.marks.get(ev.tag);
        if (enemy && cur && cur.expiresAtF === ev.abs_f) {
          enemy.marks.delete(ev.tag);
        }
        break;
      }

      case 'field_expire': {
        const idx = activeFields.findIndex((f) => f.instanceId === ev.fieldInstanceId);
        if (idx >= 0) {
          activeFields.splice(idx, 1);
        }
        break;
      }

      case 'enemy_summon_spawn': {
        const syntheticSpec: EnemyInstance = {
          instance_id: ev.summonInstanceId,
          name: ev.label,
          classification: 'normal',
          size: '1x1',
          allow_ally_overlap: false,
          stat_grades: ev.inheritedStatGrades ?? {},
          stats: ev.inheritedStats ? { ...ev.inheritedStats } : { hp: null, def: null, mdf: null },
          spawn: {
            appear_f: ev.abs_f,
            targetable_f: ev.abs_f,
            pos: { x: ev.pos.x, y: ev.pos.y },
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
          instanceId: ev.summonInstanceId,
          enemy: syntheticSpec,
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
        enemyStates.set(ev.summonInstanceId, {
          spec: syntheticSpec,
          resolved: syntheticResolved,
          defeated: false,
          coreState: 'none',
          currentCores: 0,
          maxExposedCores: 0,
          breakEndF: null,
          coreContributors: [],
          coreBreakProvenance: null,
          marks: new Map(),
          debuffs: new Map(),
          summonMeta: {
            summonId: ev.summonId,
            sourceUnitId: ev.sourceUnitId,
            damageRouting: ev.damageRouting,
            linkedEnemyId: ev.linkedEnemyId,
            untargetableByNormalAttack: ev.untargetableByNormalAttack,
            expiresAtF: ev.expiresAtF,
          },
        });
        if (ev.auraFieldInstanceId && ev.auraModifiers && ev.auraTiles) {
          activeFields.push({
            instanceId: ev.auraFieldInstanceId,
            fieldId: `summon_aura:${ev.summonId}`,
            label: resolveLocalizedText(ev.label, locale, undefined, ev.summonId),
            sourceUnitId: ev.sourceUnitId,
            centerPos: { x: ev.pos.x, y: ev.pos.y },
            area: ev.auraArea ?? 'grid_3x3',
            tiles: ev.auraTiles.map((t) => ({ x: t.x, y: t.y })),
            appliedAtF: ev.abs_f,
            expiresAtF: ev.expiresAtF,
            remainingF: null,
            modifiers: ev.auraModifiers,
            provenance: {
              commandId: ev.commandId,
              sourceUnitId: ev.sourceUnitId,
              actionId: ev.actionId,
              effectAbsF: ev.abs_f,
              effectSubF: ev.sub_f,
              effectPriority: ev.priority,
            },
          });
        }
        break;
      }

      case 'enemy_summon_despawn': {
        const enemy = enemyStates.get(ev.summonInstanceId);
        if (enemy) {
          enemy.defeated = true;
          enemy.marks.clear();
          enemy.debuffs.clear();
        }
        if (ev.auraFieldInstanceId) {
          const idx = activeFields.findIndex((f) => f.instanceId === ev.auraFieldInstanceId);
          if (idx >= 0) {
            activeFields.splice(idx, 1);
          }
        }
        break;
      }

      case 'ally_summon_spawn': {
        applyAllySummonSpawn(ev);
        break;
      }

      case 'ally_summon_despawn': {
        applyAllySummonDespawn(ev);
        break;
      }

      case 'mark_consume': {
        const enemy = enemyStates.get(ev.enemyId);
        const cur = enemy?.marks.get(ev.tag);
        if (enemy && cur) {
          const remaining = cur.stacks - ev.stacksConsumed;
          if (remaining <= 0) {
            enemy.marks.delete(ev.tag);
          } else {
            enemy.marks.set(ev.tag, { ...cur, stacks: remaining });
          }
        }
        break;
      }

      case 'buff_stack_consume': {
        const ally = allyStates.get(ev.targetUnitId);
        if (ally) {
          const key = makeBuffStateKey(ev.sourceUnitId, ev.modifierId);
          const cur = ally.buffs.get(key);
          if (cur) {
            const nextStacks = cur.stacks - ev.amount;
            if (nextStacks <= 0) {
              ally.buffs.delete(key);
            } else {
              ally.buffs.set(key, { ...cur, stacks: nextStacks });
            }
          }
        }
        break;
      }

      case 'ground_drop_spawn': {
        activeGroundDrops.push({
          instanceId: ev.dropInstanceId,
          dropId: ev.dropId,
          label: resolveLocalizedText(ev.label, locale, undefined, ev.dropId),
          sourceUnitId: ev.sourceUnitId,
          pos: { x: ev.pos.x, y: ev.pos.y },
          spawnedAtF: ev.abs_f,
          maxActive: ev.maxActive,
          sourceSummonInstanceId: ev.sourceSummonInstanceId,
        });
        break;
      }

      case 'ground_drop_despawn': {
        const idx = activeGroundDrops.findIndex((d) => d.instanceId === ev.dropInstanceId);
        if (idx >= 0) {
          activeGroundDrops.splice(idx, 1);
        }
        break;
      }

      case 'ground_drop_collect': {
        if (ev.coreTargetEnemyId && ev.coreDamageDealt > 0) {
          const enemy = enemyStates.get(ev.coreTargetEnemyId);
          if (enemy && isEnemyAliveAndTargetable(enemy, ev.abs_f) && enemy.coreState === 'exposed') {
            const applied = Math.min(enemy.currentCores, ev.coreDamageDealt);
            enemy.currentCores = Math.max(0, enemy.currentCores - ev.coreDamageDealt);
            const dropProv: StateProvenance = {
              sourceUnitId: ev.collectorUnitId,
              actionId: ev.dropId,
              effectAbsF: ev.abs_f,
              effectSubF: ev.sub_f,
              effectPriority: ev.priority,
            };
            if (applied > 0) {
              enemy.coreContributors.push({
                ...dropProv,
                coreDamage: applied,
              });
            }
            if (enemy.currentCores === 0) {
              enemy.coreState = 'broken';
              enemy.breakEndF = ev.abs_f + enemy.spec.core_spec.break_duration_f;
              enemy.coreBreakProvenance = {
                ...dropProv,
                breakDurationF: enemy.spec.core_spec.break_duration_f,
                contributors: enemy.coreContributors.map((c) => ({ ...c })),
              };
            }
          }
        }
        break;
      }

      case 'cast_cancelled': {
        break;
      }

      case 'effect_hit': {
        const eff = ev.effect;
        const hitProv: StateProvenance = {
          commandId: ev.commandId,
          sourceUnitId: ev.actor,
          actionId: ev.actionId,
          castAbsF: ev.castAbsF,
          castSubF: ev.castSubF,
          effectAbsF: ev.abs_f,
          effectSubF: ev.sub_f,
          effectPriority: ev.priority,
          seq: ev.seq,
        };

        if (eff.type === 'dmg') {
          if (ev.actor !== 'chief') {
            for (const eid of ev.hitEnemyIds ?? ev.targetEnemyIds) {
              lastDamagerByEnemy.set(eid, ev.actor);
            }
          }
        } else if (eff.type === 'core') {
          for (const enemyId of ev.targetEnemyIds) {
            const enemy = enemyStates.get(enemyId);
            if (!enemy || !isEnemyAliveAndTargetable(enemy, ev.abs_f) || enemy.coreState !== 'exposed') {
              continue;
            }
            const appliedCoreDmg = Math.min(enemy.currentCores, eff.value);
            enemy.currentCores = Math.max(0, enemy.currentCores - eff.value);
            if (appliedCoreDmg > 0) {
              enemy.coreContributors.push({
                ...hitProv,
                coreDamage: appliedCoreDmg,
              });
            }
            if (enemy.currentCores === 0) {
              enemy.coreState = 'broken';
              enemy.breakEndF = ev.abs_f + enemy.spec.core_spec.break_duration_f;
              enemy.coreBreakProvenance = {
                ...hitProv,
                breakDurationF: enemy.spec.core_spec.break_duration_f,
                contributors: enemy.coreContributors.map((c) => ({ ...c })),
              };
            }
          }
        } else if (eff.type === 'mark') {
          for (const enemyId of ev.targetEnemyIds) {
            const enemy = enemyStates.get(enemyId);
            if (!enemy || !isEnemyAliveAndTargetable(enemy, ev.abs_f)) {
              continue;
            }
            const expiresAtF =
              eff.duration_f < PERMANENT_DURATION_F ? ev.abs_f + eff.duration_f : null;
            const prev = enemy.marks.get(eff.tag);
            const nextStacks = prev
              ? Math.min(eff.max_stacks, prev.stacks + 1)
              : Math.min(eff.max_stacks, 1);
            // 初回付与由来（firstProvenance）を維持しつつ最新スタック由来（latestProvenance）を更新する
            enemy.marks.set(eff.tag, {
              tag: eff.tag,
              stacks: nextStacks,
              maxStacks: eff.max_stacks,
              appliedAtF: ev.abs_f,
              expiresAtF,
              remainingF: null,
              sourceUnitId: ev.actor,
              firstProvenance: prev?.firstProvenance ? { ...prev.firstProvenance } : { ...hitProv },
              latestProvenance: { ...hitProv },
            });
          }
        } else if (eff.type === 'buff') {
          const mod = eff.modifier;
          const sourceType: ModifierSourceType =
            mod.source_type ??
            (ev.actor === 'chief' ? 'chief' : ev.actionCategory === 'ecb' ? 'ecb' : 'convict');
          const sourceShackle = rosterShackleById.get(ev.actor) ?? 0;
          const duration = mod.duration_f;
          const expiresAtF =
            mod.permanent_min_shackle !== undefined && sourceShackle >= mod.permanent_min_shackle
              ? null
              : duration !== undefined && duration < PERMANENT_DURATION_F
                ? ev.abs_f + duration
                : null;

          // stat_transfer バフ（例: 曜『災祭』の飲み込み対象味方 / L.L.『友好関係』の術者自身）の参照元をスナップショット
          let transferMeta: {
            transferTargetUnitId?: string;
            snapshotWhiteStatSwapped?: 'atk_mdf' | 'atk_def' | null;
            sourceShackle?: number;
          } = { sourceShackle };
          const resolvedTransferRef =
            mod.stat_transfer?.source === 'caster' ? ev.actor : ev.targetUnit;
          if (mod.stat_transfer && resolvedTransferRef && allyStates.has(resolvedTransferRef)) {
            const targetAllyState = allyStates.get(resolvedTransferRef);
            let swappedKind: 'atk_mdf' | 'atk_def' | null = null;
            if (targetAllyState) {
              for (const b of targetAllyState.buffs.values()) {
                if (b.modifier.swap_white_stats) {
                  swappedKind = b.modifier.swap_white_stats;
                  break;
                }
              }
            }
            transferMeta = {
              sourceShackle,
              transferTargetUnitId: resolvedTransferRef,
              snapshotWhiteStatSwapped: swappedKind,
            };
          }

          if (
            (eff.area_filter_allies || eff.exclude_self) &&
            ev.resolvedBuffTargetIds !== undefined &&
            mod.scope !== 'enemy' &&
            mod.scope !== 'all_enemies' &&
            mod.scope !== 'target'
          ) {
            for (const targetAllyId of ev.resolvedBuffTargetIds) {
              const ally = allyStates.get(targetAllyId);
              if (ally) {
                upsertBuff(
                  ally.buffs,
                  ev.actor,
                  sourceType,
                  mod,
                  ev.abs_f,
                  expiresAtF,
                  hitProv,
                  transferMeta
                );
              }
            }
          } else if (mod.scope === 'self') {
            const ally = allyStates.get(ev.actor);
            if (ally) {
              upsertBuff(
                ally.buffs,
                ev.actor,
                sourceType,
                mod,
                ev.abs_f,
                expiresAtF,
                hitProv,
                transferMeta
              );
            }
          } else if (mod.scope === 'team') {
            if (mod.id === 'chief_overlimit_atk') {
              upsertBuff(
                chiefOverlimitBuffs,
                ev.actor,
                sourceType,
                mod,
                ev.abs_f,
                expiresAtF,
                hitProv,
                transferMeta
              );
            }
            for (const ally of allyStates.values()) {
              upsertBuff(
                ally.buffs,
                ev.actor,
                sourceType,
                mod,
                ev.abs_f,
                expiresAtF,
                hitProv,
                transferMeta
              );
            }
          } else if (mod.scope === 'other_allies') {
            for (const ally of allyStates.values()) {
              if (ally.convictId !== ev.actor) {
                upsertBuff(
                  ally.buffs,
                  ev.actor,
                  sourceType,
                  mod,
                  ev.abs_f,
                  expiresAtF,
                  hitProv,
                  transferMeta
                );
              }
            }
          } else if (mod.scope === 'ally') {
            if (ev.lockedPos) {
              if (ev.resolvedAllyId) {
                const ally = allyStates.get(ev.resolvedAllyId);
                if (ally) {
                  upsertBuff(
                    ally.buffs,
                    ev.actor,
                    sourceType,
                    mod,
                    ev.abs_f,
                    expiresAtF,
                    hitProv,
                    transferMeta
                  );
                }
              }
            } else {
              const targetAllyId = ev.targetUnit ?? ev.actor;
              const ally = allyStates.get(targetAllyId);
              if (ally) {
                upsertBuff(
                  ally.buffs,
                  ev.actor,
                  sourceType,
                  mod,
                  ev.abs_f,
                  expiresAtF,
                  hitProv,
                  transferMeta
                );
              }
            }
          } else if (mod.scope === 'all_enemies') {
            for (const enemy of enemyStates.values()) {
              if (isEnemyAliveAndTargetable(enemy, ev.abs_f)) {
                upsertBuff(
                  enemy.debuffs,
                  ev.actor,
                  sourceType,
                  mod,
                  ev.abs_f,
                  expiresAtF,
                  hitProv,
                  transferMeta
                );
              }
            }
          } else {
            for (const enemyId of ev.targetEnemyIds) {
              const enemy = enemyStates.get(enemyId);
              if (enemy && isEnemyAliveAndTargetable(enemy, ev.abs_f)) {
                upsertBuff(
                  enemy.debuffs,
                  ev.actor,
                  sourceType,
                  mod,
                  ev.abs_f,
                  expiresAtF,
                  hitProv,
                  transferMeta
                );
              }
            }
          }
        } else if (eff.type === 'field') {
          const sameFields = activeFields.filter((f) => f.fieldId === eff.field_id);
          if (sameFields.length >= eff.max_instances) {
            if (eff.overflow === 'reject') {
              break;
            }
            const oldest = sameFields[0];
            if (oldest) {
              const removeIdx = activeFields.findIndex((f) => f.instanceId === oldest.instanceId);
              if (removeIdx >= 0) {
                activeFields.splice(removeIdx, 1);
              }
            }
          }
          const expiresAtF =
            eff.duration_f < PERMANENT_DURATION_F ? ev.abs_f + eff.duration_f : null;
          activeFields.push({
            instanceId: `${eff.field_id}@${ev.id}`,
            fieldId: eff.field_id,
            label: resolveLocalizedText(eff.label, locale, undefined, eff.field_id),
            sourceUnitId: ev.actor,
            centerPos: { ...ev.targetPos },
            area: eff.area,
            tiles: ev.affectedTiles.map((t) => ({ ...t })),
            appliedAtF: ev.abs_f,
            expiresAtF,
            remainingF: null,
            modifiers: eff.modifiers,
            provenance: { ...hitProv },
          });
        }
        break;
      }
    }
  }

  // スナップショット時点での残F・現在座標・フットプリントを確定出力
  const allies: Record<string, AllySnapshot> = {};
  const stateMarkerBearers: Record<string, string[]> = {};
  const stateMarkerPromotedBearers: Record<string, Record<string, number | null>> = {};
  const frameHpSnapshots =
    options?.hpSnapshotsOverride ?? sim.hpSimulation?.frameSnapshots.get(absF);

  for (const [id, st] of allyStates.entries()) {
    const activeBuffs: ActiveBuffInstance[] = [];
    for (const buff of st.buffs.values()) {
      if (buff.expiresAtF !== null && buff.expiresAtF <= absF) {
        continue;
      }
      const remainingF = buff.expiresAtF !== null ? Math.max(0, buff.expiresAtF - absF) : null;
      activeBuffs.push({
        ...buff,
        remainingF,
      });
      if (buff.stateMarkerId && !buff.isMarkerDrainTrigger && !buff.modifier.is_state_flag_only) {
        const mkKey = `${buff.sourceUnitId}:${buff.stateMarkerId}`;
        if (!buff.isMarkerPromoted) {
          const list = stateMarkerBearers[mkKey] ?? [];
          if (!list.includes(id)) {
            list.push(id);
            stateMarkerBearers[mkKey] = list;
          }
        } else if (
          buff.modifier.overflow_heal_to_atk_ratio === undefined &&
          buff.modifier.overflow_heal_to_atk_ratios_by_level === undefined
        ) {
          // 昇格本体バフ（3枷永続化される溢れ回復変換バフ自身とは分離して昇格状態を判定）
          const map = stateMarkerPromotedBearers[mkKey] ?? {};
          const prev = map[id];
          if (prev === undefined || (remainingF !== null && (prev === null || remainingF > prev))) {
            map[id] = remainingF;
          }
          stateMarkerPromotedBearers[mkKey] = map;
        }
      }
    }
    const hpState = frameHpSnapshots?.[id];
    allies[id] = {
      convictId: st.convictId,
      name: st.name,
      pos: { ...st.pos },
      lastUltId: st.lastUltId,
      lastUlt: st.lastUlt ? { ...st.lastUlt } : null,
      inputLockRemainingF: Math.max(0, st.inputLockEndF - absF),
      cancelGuardRemainingF: Math.max(0, st.cancelGuardEndF - absF),
      activePassives: [...st.activePassives],
      inactivePassives: [...st.inactivePassives],
      activeBuffs,
      ...(hpState ? { hpState } : {}),
    };
  }

  const enemies: Record<string, EnemySnapshot> = {};
  for (const [id, st] of enemyStates.entries()) {
    const resolved = st.resolved;
    const isSummonExpired =
      st.summonMeta?.expiresAtF !== null &&
      st.summonMeta?.expiresAtF !== undefined &&
      absF >= st.summonMeta.expiresAtF;
    const isDefeated = st.summonMeta
      ? st.defeated || isSummonExpired
      : resolved.reachable && resolved.defeatedF !== null && absF >= resolved.defeatedF;
    const appeared = st.summonMeta
      ? !isDefeated && absF >= resolved.appearF
      : resolved.reachable && absF >= resolved.appearF;
    const targetable = appeared && absF >= resolved.targetableF && !isDefeated;
    const pos = getEnemyPositionAt(st.spec, absF, resolved.path);
    const gridPos = toGridPos(pos);
    const footprintDims = resolveEnemyFootprintDims(st.spec);
    const footprint = getFootprintTiles(gridPos, st.spec.size, st.spec.footprint);

    const marks: Record<string, ActiveMarkInstance> = {};
    if (!isDefeated) {
      for (const [tag, mark] of st.marks.entries()) {
        if (mark.expiresAtF !== null && mark.expiresAtF <= absF) {
          continue;
        }
        marks[tag] = {
          ...mark,
          remainingF: mark.expiresAtF !== null ? Math.max(0, mark.expiresAtF - absF) : null,
        };
      }
    }

    const debuffs: ActiveBuffInstance[] = [];
    if (!isDefeated) {
      for (const d of st.debuffs.values()) {
        if (d.expiresAtF !== null && d.expiresAtF <= absF) {
          continue;
        }
        debuffs.push({
          ...d,
          remainingF: d.expiresAtF !== null ? Math.max(0, d.expiresAtF - absF) : null,
        });
      }
    }

    const breakRemainingF =
      !isDefeated && st.coreState === 'broken' && st.breakEndF !== null
        ? Math.max(0, st.breakEndF - absF)
        : 0;

    const summonRemainingF =
      st.summonMeta && st.summonMeta.expiresAtF !== null && !isDefeated
        ? Math.max(0, st.summonMeta.expiresAtF - absF)
        : null;

    const maxCores = st.spec.core_spec.has_core
      ? Math.max(
          st.spec.core_spec.initial_cores,
          ...st.spec.core_spec.expose_events.map((e) => e.count),
          1
        )
      : 0;
    const isElite =
      st.spec.is_elite !== undefined
        ? st.spec.is_elite
        : st.spec.classification === 'elite';

    enemies[id] = {
      instanceId: st.spec.instance_id,
      name: resolveLocalizedText(st.spec.name, locale, undefined, st.spec.instance_id),
      classification: st.spec.classification,
      isElite,
      size: st.spec.size,
      footprintDims,
      allowAllyOverlap: Boolean(st.spec.allow_ally_overlap),
      waveId: resolved.waveId,
      appeared,
      targetable,
      defeated: isDefeated,
      defeatedAtF: resolved.defeatedF,
      pos,
      gridPos,
      footprint,
      hasCore: st.spec.core_spec.has_core,
      maxCores,
      coreState: isDefeated ? (st.spec.core_spec.has_core ? 'hidden' : 'none') : st.coreState,
      currentCores: isDefeated ? 0 : st.currentCores,
      maxExposedCores: st.maxExposedCores,
      breakRemainingF,
      coreBreakProvenance:
        !isDefeated && st.coreState === 'broken' && st.coreBreakProvenance
          ? {
              ...st.coreBreakProvenance,
              contributors: st.coreBreakProvenance.contributors.map((c) => ({ ...c })),
            }
          : null,
      marks,
      debuffs,
      statGrades: st.spec.stat_grades,
      stats: st.spec.stats,
      ...(st.summonMeta
        ? {
            isSummon: true,
            summonId: st.summonMeta.summonId,
            summonSourceUnitId: st.summonMeta.sourceUnitId,
            damageRouting: st.summonMeta.damageRouting,
            linkedEnemyId: st.summonMeta.linkedEnemyId,
            untargetableByNormalAttack: st.summonMeta.untargetableByNormalAttack,
            expiresAtF: st.summonMeta.expiresAtF,
            remainingF: summonRemainingF,
          }
        : {}),
    };
  }

  const fields: ActiveFieldInstance[] = activeFields
    .filter((f) => f.expiresAtF === null || f.expiresAtF > absF)
    .map((f) => ({
      ...f,
      remainingF: f.expiresAtF !== null ? Math.max(0, f.expiresAtF - absF) : null,
    }));

  const allySummons: ActiveAllySummonSnapshot[] =
    activeAllySummons.length > 0
      ? activeAllySummons
          .filter((s) => s.expiresAtF === null || s.expiresAtF > absF)
          .map((s) => ({
            ...s,
            pos: { x: s.pos.x, y: s.pos.y },
            remainingF: s.expiresAtF !== null ? Math.max(0, s.expiresAtF - absF) : null,
          }))
      : activeAllySummons;

  let overlimitBuff: OverlimitBuffSnapshot | null = null;
  for (const buff of chiefOverlimitBuffs.values()) {
    if (buff.expiresAtF !== null && buff.expiresAtF <= absF) {
      continue;
    }
    const maxDurationF = Math.max(1, buff.modifier.duration_f ?? 90);
    const remainingF =
      buff.expiresAtF !== null ? Math.max(0, buff.expiresAtF - absF) : maxDurationF;
    overlimitBuff = {
      modifierId: buff.modifier.id,
      stacks: buff.stacks,
      maxStacks: buff.modifier.stack?.max ?? 10,
      remainingF,
      maxDurationF,
      appliedAtF: buff.appliedAtF,
      expiresAtF: buff.expiresAtF,
    };
    break;
  }

  return {
    absF,
    subF,
    maxPriority,
    fps: sim.fps,
    timeLimitF: sim.timeLimitF,
    stageId: sim.stageId,
    rosterId: sim.rosterId,
    chartId: sim.chartId,
    selectedBuffs: [...sim.chart.selected_buffs],
    selectedModules: [...sim.chart.selected_modules],
    allies,
    enemies,
    fields,
    allySummons,
    groundDrops: activeGroundDrops.map((d) => ({ ...d, pos: { ...d.pos } })),
    activeEvents,
    lastMovedAllyId,
    lastMovedAllyProvenance,
    potestasCastCount,
    ultCastCountByUnit,
    defeatedEnemyCount,
    defeatedCountByUnit,
    teamProfessionCount,
    expiredBuffs,
    mobileTokenBearers,
    stateMarkerBearers,
    stateMarkerPromotedBearers,
    overlimitBuff,
    remainingMoves,
    maxMoves,
    usedMoves,
    moveRestriction,
  };
}

/**
 * 任意フレームの BattleSnapshot から、対象ユニットの現在有効な攻撃範囲（基本 attack_range ＋
 * 有効パッシブ ＋ 再構築パッチ ＋ 現在アクティブなバフパッチ）を算出する純粋ヘルパ。
 */
export function resolveSnapshotUnitAttackRange(
  dataset: GameDataset,
  roster: RosterFile,
  snapshot: BattleSnapshot,
  unitId: string
): ResolvedUnitAttackRange {
  const convict = dataset.convicts[unitId];
  const rosterEntry = roster.entries.find((e) => e.convict_id === unitId);
  const resolvedReforge = resolveUnitReforge(convict, rosterEntry, dataset.reforgeExAnchors);
  const allySnap = snapshot.allies[unitId];
  return resolveUnitEffectiveAttackRange({
    convict,
    resolvedReforge,
    activePassiveModifiers: allySnap?.activePassives,
    activeBuffs: allySnap?.activeBuffs,
  });
}

/**
 * 任意フレームの BattleSnapshot から、対象ユニットの現在有効な攻撃範囲を盤面座標集合へ解決する純粋ヘルパ。
 */
export function resolveSnapshotUnitAttackRangeTiles(
  dataset: GameDataset,
  roster: RosterFile,
  snapshot: BattleSnapshot,
  unitId: string,
  options?: {
    anchor?: GridPos;
    board?: { width: number; height: number } | { cols: number; rows: number };
    facing?: AreaFacing;
  }
): GridPos[] {
  const allySnap = snapshot.allies[unitId];
  const anchor = options?.anchor ?? allySnap?.pos;
  const board = options?.board ?? dataset.stages[snapshot.stageId]?.grid;
  const selfAttackRange = resolveSnapshotUnitAttackRange(dataset, roster, snapshot, unitId);
  return resolveAreaTiles('self_attack_range', {
    anchor,
    board,
    facing: options?.facing,
    selfAttackRange,
  });
}
