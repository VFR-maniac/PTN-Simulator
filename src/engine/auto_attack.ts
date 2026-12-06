// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { DEFAULT_LOCALE, type Locale } from '../i18n/index.ts';
import { getFootprintTiles } from '../safety/safety_guard.ts';
import type {
  AreaSpec,
  AutoAttackMotion,
  AutoAttackOverrideSpec,
  Convict,
  EffectAtom,
  GridPos,
  ModifierSpec,
  RosterEntry,
} from '../schema/index.ts';
import {
  isAreaSpecBoardWide,
  isAreaSpecSelfAnchored,
  resolveAreaTiles,
  resolveUnitAttackRangeTiles,
  tilesOverlap,
} from './area.ts';
import { resolveModifierValue } from './breakdown.ts';
import {
  getReforgeActionBuffDurationDeltaF,
  resolvePatchedActionArea,
  resolveUnitReforge,
  type ResolvedUnitReforge,
} from './reforge.ts';
import { collectEquippedCrimebrandSlotStats } from './stats.ts';
import {
  checkRequires,
  getEnemyPositionAt,
  makeBuffStateKey,
  resolveHitFrame,
  toGridPos,
  type SimulationTimeline,
  type TimelineEvent,
} from './timeline.ts';
import type { ResolvedEnemyTiming } from './waves.ts';

const PERMANENT_DURATION_F = 9999;

/** 攻撃速度デバフ等でゼロ除算・負数化しないための安全下限倍率 */
export const MIN_ATK_SPEED_MULTIPLIER = 0.1;

export interface ScaledAutoAttackTiming {
  durationF: number;
  guaranteeF: number;
  atkSpeedBonus: number;
  effectiveSpeed: number;
}

export interface ResolvedAutoAttackProfile {
  overrideId: string | null;
  actionId: string;
  motions: readonly AutoAttackMotion[];
  resetCycleOnEnter: boolean;
  resetCycleOnExit: boolean;
  requiredSelfBuffId: string | null;
  suppressLegacyActionIds: readonly string[];
}

export interface ResolvedAutoAttackSpec {
  acquireDelayF: number;
  moveLockF: number;
  baseProfile: ResolvedAutoAttackProfile;
  overrides: readonly ResolvedAutoAttackProfile[];
  suppressedLegacyActionIds: ReadonlySet<string>;
  isFallback: boolean;
}

export type AutoAttackSpanStatus =
  | 'completed'
  | 'ac_canceled'
  | 'early_canceled'
  | 'interrupted_by_skill';

export interface AutoAttackSpan {
  id: string;
  unitId: string;
  actionId: string;
  overrideId: string | null;
  motionId: string;
  motionIndex: number;
  /** 保証通過した累積攻撃回数（保証前キャンセル時は直前までの累積値） */
  attackCount: number;
  startF: number;
  guaranteeF: number;
  plannedEndF: number;
  actualEndF: number;
  status: AutoAttackSpanStatus;
  /** ダメージ発生保証フレームを通過したか */
  guaranteed: boolean;
  /** 後隙移動キャンセル（AC）で短縮したフレーム数（ac_canceled 以外は 0） */
  savedFrames: number;
  atkSpeedBonus: number;
  targetEnemyId: string | null;
  cancelCommandId?: string;
}

export interface CastCancelSpan {
  id: string;
  unitId: string;
  commandId: string;
  actionId: string;
  castStartF: number;
  cancelableFromF: number;
  plannedLockEndF: number;
  cancelF: number;
  savedFrames: number;
  cancelCommandId: string;
}

export interface AutoAttackSimulationOptions {
  locale?: Locale;
}

export interface AutoAttackSimulationResult {
  generatedEvents: TimelineEvent[];
  autoAttackSpans: AutoAttackSpan[];
  castCancelSpans: CastCancelSpan[];
  /** ユニットごとの保証通過済み累積通常攻撃回数 */
  attackCountByUnit: Record<string, number>;
}

/**
 * 15fps 階段式で通常攻撃モーションの総フレーム長と保証フレームをスケーリングする純粋関数。
 * - atkSpeedBonus === 0（または ignoresAttackSpeed === true）のときは元の整数値を 100% 厳密維持する。
 * - acquire_delay_f および move_lock_f には攻速バフを適用しない（呼び出し側で非対象として扱う）。
 */
export function scaleAutoAttackMotionTiming(
  motion: Pick<AutoAttackMotion, 'duration_f' | 'guarantee_f'>,
  atkSpeedBonus: number,
  ignoresAttackSpeed = false
): ScaledAutoAttackTiming {
  const baseDuration = Math.max(1, Math.round(motion.duration_f));
  const baseGuarantee = Math.max(1, Math.min(baseDuration, Math.round(motion.guarantee_f)));

  if (
    ignoresAttackSpeed ||
    !Number.isFinite(atkSpeedBonus) ||
    Math.abs(atkSpeedBonus) < 1e-12
  ) {
    return {
      durationF: baseDuration,
      guaranteeF: baseGuarantee,
      atkSpeedBonus: 0,
      effectiveSpeed: 1,
    };
  }

  const effectiveSpeed = Math.max(MIN_ATK_SPEED_MULTIPLIER, 1 + atkSpeedBonus);
  const durationF = Math.max(1, Math.ceil(baseDuration / effectiveSpeed));
  const guaranteeF = Math.max(1, Math.min(durationF, Math.ceil(baseGuarantee / effectiveSpeed)));

  return {
    durationF,
    guaranteeF,
    atkSpeedBonus,
    effectiveSpeed,
  };
}

/**
 * モーション内ステップの固定着弾 offset_f を 15fps 階段式でスケーリングする純粋関数。
 * - 攻速バフ 0% 時は元の整数値をそのまま返す。
 * - offset_f === guarantee_f の同期ステップは scaled.guaranteeF を直接返しズレを防ぐ。
 * - 弾速付き遠距離弾等で offset_f > duration_f の場合は durationF で丸め潰さない。
 */
export function scaleAutoAttackStepOffset(
  offsetF: number,
  motion: Pick<AutoAttackMotion, 'duration_f' | 'guarantee_f'>,
  scaled: ScaledAutoAttackTiming
): number {
  if (offsetF <= 0) {
    return 0;
  }
  if (scaled.effectiveSpeed === 1) {
    return offsetF;
  }
  if (offsetF === motion.guarantee_f) {
    return scaled.guaranteeF;
  }
  const raw = Math.max(1, Math.ceil(offsetF / scaled.effectiveSpeed));
  if (offsetF <= motion.duration_f) {
    return Math.max(1, Math.min(scaled.durationF, raw));
  }
  return raw;
}

/**
 * コンビクト定義から自動通常攻撃仕様を解決する純粋ヘルパ。
 * - auto_attack が明示されている場合はそれを正本として採用する。
 * - 未定義キャラでも no_normal_attack でなく normal アクションと base_stats.attack_speed があれば
 *   Math.ceil(fps / attack_speed) を暫定フレーム長とする長さ 1 のサイクルへ自動フォールバックする。
 * - データ欠損時は null を返し安全スキップする。
 */
export function resolveConvictAutoAttackSpec(
  convict: Convict | undefined,
  fps = 15
): ResolvedAutoAttackSpec | null {
  if (!convict || convict.no_normal_attack === true) {
    return null;
  }

  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : 15;

  if (convict.auto_attack) {
    const aa = convict.auto_attack;
    const baseActionId =
      aa.action_id ??
      convict.actions.find((a) => a.category === 'normal')?.id ??
      'normal_attack';

    const suppressed = new Set<string>([baseActionId]);
    const overrides: ResolvedAutoAttackProfile[] = (aa.overrides ?? []).map(
      (ov: AutoAttackOverrideSpec) => {
        const ovActionId = ov.action_id ?? baseActionId;
        for (const legacyId of ov.suppress_legacy_action_ids ?? []) {
          suppressed.add(legacyId);
        }
        return {
          overrideId: ov.id,
          actionId: ovActionId,
          motions: ov.motions,
          resetCycleOnEnter: ov.reset_cycle_on_enter ?? true,
          resetCycleOnExit: ov.reset_cycle_on_exit ?? true,
          requiredSelfBuffId: ov.required_self_buff_id,
          suppressLegacyActionIds: ov.suppress_legacy_action_ids ?? [],
        };
      }
    );

    return {
      acquireDelayF: aa.acquire_delay_f ?? 1,
      moveLockF: aa.move_lock_f ?? 0,
      baseProfile: {
        overrideId: null,
        actionId: baseActionId,
        motions: aa.motions,
        resetCycleOnEnter: true,
        resetCycleOnExit: true,
        requiredSelfBuffId: null,
        suppressLegacyActionIds: [],
      },
      overrides,
      suppressedLegacyActionIds: suppressed,
      isFallback: false,
    };
  }

  // フォールバック：既存 normal アクション＋base_stats.attack_speed から長さ 1 のサイクルを構築
  const normalAction = convict.actions.find((a) => a.category === 'normal');
  const baseAtkSpeed = convict.base_stats?.attack_speed;
  if (
    !normalAction ||
    normalAction.events.length === 0 ||
    typeof baseAtkSpeed !== 'number' ||
    !Number.isFinite(baseAtkSpeed) ||
    baseAtkSpeed <= 0
  ) {
    return null;
  }

  const durationF = Math.max(1, Math.ceil(safeFps / baseAtkSpeed));
  const firstStep = normalAction.events[0];
  const rawGuarantee =
    firstStep && firstStep.timing.mode === 'fixed' && firstStep.timing.offset_f > 0
      ? firstStep.timing.offset_f
      : Math.ceil(durationF / 2);
  const guaranteeF = Math.max(1, Math.min(durationF, rawGuarantee));

  const suppressed = new Set<string>([normalAction.id]);
  const fallbackOverrides: ResolvedAutoAttackProfile[] = [];
  const seenBuffIds = new Set<string>();

  for (const act of convict.actions) {
    for (const step of act.events) {
      for (const eff of step.effects) {
        if (
          eff.type === 'buff' &&
          eff.modifier.replace_normal_attack_action_id &&
          (eff.modifier.scope === 'self' || eff.modifier.scope === 'ally') &&
          !seenBuffIds.has(eff.modifier.id)
        ) {
          const repAction = convict.actions.find(
            (a) => a.id === eff.modifier.replace_normal_attack_action_id
          );
          if (!repAction || repAction.events.length === 0) continue;
          seenBuffIds.add(eff.modifier.id);
          suppressed.add(repAction.id);
          const repFirst = repAction.events[0];
          const repRawG =
            repFirst && repFirst.timing.mode === 'fixed' && repFirst.timing.offset_f > 0
              ? repFirst.timing.offset_f
              : Math.ceil(durationF / 2);
          const repGuarantee = Math.max(1, Math.min(durationF, repRawG));
          fallbackOverrides.push({
            overrideId: `fallback_override_${eff.modifier.id}`,
            actionId: repAction.id,
            motions: [
              {
                id: `${repAction.id}_1`,
                duration_f: durationF,
                guarantee_f: repGuarantee,
                steps: repAction.events,
              },
            ],
            resetCycleOnEnter: true,
            resetCycleOnExit: true,
            requiredSelfBuffId: eff.modifier.id,
            suppressLegacyActionIds: [repAction.id],
          });
        }
      }
    }
  }

  return {
    acquireDelayF: 1,
    moveLockF: 0,
    baseProfile: {
      overrideId: null,
      actionId: normalAction.id,
      motions: [
        {
          id: `${normalAction.id}_1`,
          duration_f: durationF,
          guarantee_f: guaranteeF,
          steps: normalAction.events,
        },
      ],
      resetCycleOnEnter: true,
      resetCycleOnExit: true,
      requiredSelfBuffId: null,
      suppressLegacyActionIds: [],
    },
    overrides: fallbackOverrides,
    suppressedLegacyActionIds: suppressed,
    isFallback: true,
  };
}

/**
 * auto_attack_mode: 'on' 時に旧来の手動／仮周期通常攻撃と二重発火しないよう抑止すべき action_id 集合を返す。
 */
export function collectSuppressedLegacyNormalActionIds(
  convict: Convict | undefined,
  fps = 15
): ReadonlySet<string> {
  const resolved = resolveConvictAutoAttackSpec(convict, fps);
  return resolved ? resolved.suppressedLegacyActionIds : new Set<string>();
}

interface ActiveBuffEntry {
  key: string;
  sourceUnitId: string;
  modifier: ModifierSpec;
  stacks: number;
  expiresAtF: number | null;
}

interface ActiveFieldEntry {
  instanceId: string;
  modifiers: readonly ModifierSpec[];
  affectedTiles: readonly GridPos[];
  expiresAtF: number | null;
}

interface ActiveEnemySummonEntry {
  instanceId: string;
  pos: GridPos;
  untargetableByNormalAttack: boolean;
  targetable: boolean;
  defeated: boolean;
}

interface InFlightAutoAttack {
  spanId: string;
  profile: ResolvedAutoAttackProfile;
  motion: AutoAttackMotion;
  motionIndex: number;
  cycleLength: number;
  startF: number;
  guaranteeF: number;
  plannedEndF: number;
  scaled: ScaledAutoAttackTiming;
  guaranteed: boolean;
  targetEnemyId: string | null;
}

interface ActiveCastLock {
  commandId: string;
  actionId: string;
  castStartF: number;
  cancelableFromF: number;
  plannedLockEndF: number;
}

interface UnitFsmState {
  unitId: string;
  convict: Convict;
  rosterEntry: RosterEntry;
  resolvedReforge: ResolvedUnitReforge;
  spec: ResolvedAutoAttackSpec;
  activePassives: readonly ModifierSpec[];
  staticAtkSpeedBonus: number;
  /** モーションサイクル内の次に開始する段番号（guarantee_f 通過時のみ進行） */
  motionIndex: number;
  /** 保証通過した累積通常攻撃回数 */
  attackCount: number;
  lastProfileId: string | null;
  activeAA: InFlightAutoAttack | null;
  castLock: ActiveCastLock | null;
  moveLockUntilF: number | null;
  /** Idle 待機状態から射程内に敵を検知したフレーム（未検知時は null） */
  idleTargetDetectF: number | null;
  /** 直前に AA 完了・移動完了・詠唱硬直解除のいずれかを通過しており、acquire_delay_f なしで即時開始できるか */
  readyImmediate: boolean;
}

interface CandidateTarget {
  id: string;
  pos: GridPos;
  distToChief: number;
  distToUnit: number;
}

function manhattanDist(a: GridPos, b: GridPos): number {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
}

function computeStaticAtkSpeedBonusForUnit(
  sim: SimulationTimeline,
  unitId: string,
  rosterEntry: RosterEntry,
  resolvedReforgeByUnit: ReadonlyMap<string, ResolvedUnitReforge>
): number {
  const { dataset, roster, chart } = sim;
  const convict = dataset.convicts[unitId];
  if (!convict || convict.ignores_attack_speed === true) {
    return 0;
  }

  let bonus = 0;

  const addModIfApplicable = (
    mod: ModifierSpec,
    sourceUnitId: string,
    sourceEntry: RosterEntry | undefined
  ) => {
    if (mod.bucket !== 'atk_speed') return;
    if (mod.condition) return;
    if (!checkRequires(mod.requires, sourceEntry).satisfied) return;
    if (mod.scope === 'self' && sourceUnitId !== unitId) return;
    if (mod.scope === 'other_allies' && sourceUnitId === unitId) return;
    if (mod.scope !== 'self' && mod.scope !== 'team' && mod.scope !== 'other_allies') return;
    const baseVal = resolveModifierValue(mod, sourceEntry, dataset.convicts[sourceUnitId]);
    const rawVal =
      mod.value_cap !== undefined ? Math.min(baseVal, mod.value_cap) : baseVal;
    if (Number.isFinite(rawVal)) {
      bonus += rawVal;
    }
  };

  for (const entry of roster.entries) {
    const srcConvict = dataset.convicts[entry.convict_id];
    if (!srcConvict) continue;
    for (const passive of srcConvict.passives) {
      addModIfApplicable(passive, entry.convict_id, entry);
    }
    const rf = resolvedReforgeByUnit.get(entry.convict_id);
    if (rf) {
      for (const rfMod of rf.modifiers) {
        addModIfApplicable(rfMod, entry.convict_id, entry);
      }
    }
    for (const cbId of entry.crimebrands) {
      const cb = dataset.crimebrands[cbId];
      if (!cb) continue;
      for (const cbMod of cb.modifiers) {
        addModIfApplicable(cbMod, entry.convict_id, entry);
      }
    }
  }

  // 装備刻印の部位ステータス（slot_stats）由来 atk_speed
  const slotStats = collectEquippedCrimebrandSlotStats(rosterEntry, dataset.crimebrands);
  const slotAtkSpeed = slotStats.totals.atk_speed ?? 0;
  if (Number.isFinite(slotAtkSpeed)) {
    bonus += slotAtkSpeed;
  }

  // ステージ選択バフ（stage.stage_modifiers）・選択モジュール由来 atk_speed
  for (const buffId of chart.selected_buffs) {
    const stageMod = sim.stage.stage_modifiers.find((m) => m.id === buffId);
    if (stageMod && stageMod.bucket === 'atk_speed' && !stageMod.condition) {
      const v = resolveModifierValue(stageMod, undefined, undefined);
      if (Number.isFinite(v)) {
        bonus += v;
      }
    }
  }
  for (const modId of chart.selected_modules) {
    const modSpec = dataset.modules[modId];
    if (!modSpec) continue;
    for (const mod of modSpec.modifiers) {
      if (mod.bucket === 'atk_speed' && !mod.condition) {
        const v = resolveModifierValue(mod, undefined, undefined);
        if (Number.isFinite(v)) {
          bonus += v;
        }
      }
    }
  }

  return bonus;
}

function resolveDynamicAtkSpeedBonusAt(
  unitState: UnitFsmState,
  unitPos: GridPos,
  activeBuffs: ReadonlyMap<string, ActiveBuffEntry> | undefined,
  activeFields: ReadonlyMap<string, ActiveFieldEntry>,
  rosterById: ReadonlyMap<string, RosterEntry>,
  convictsById: Readonly<Record<string, Convict>>,
  absF: number
): number {
  if (unitState.convict.ignores_attack_speed === true) {
    return 0;
  }

  let bonus = unitState.staticAtkSpeedBonus;

  if (activeBuffs) {
    for (const entry of activeBuffs.values()) {
      if (entry.stacks <= 0) continue;
      if (entry.expiresAtF !== null && absF >= entry.expiresAtF) continue;
      const mod = entry.modifier;
      if (mod.bucket !== 'atk_speed') continue;
      if (mod.condition) continue;
      const baseVal = resolveModifierValue(
        mod,
        rosterById.get(entry.sourceUnitId),
        convictsById[entry.sourceUnitId]
      );
      const rawVal = baseVal * entry.stacks;
      const capped =
        mod.value_cap !== undefined ? Math.min(rawVal, mod.value_cap) : rawVal;
      if (Number.isFinite(capped)) {
        bonus += capped;
      }
    }
  }

  for (const field of activeFields.values()) {
    if (field.expiresAtF !== null && absF >= field.expiresAtF) continue;
    const onTile = field.affectedTiles.some(
      (t) => t.x === unitPos.x && t.y === unitPos.y
    );
    if (!onTile) continue;
    for (const mod of field.modifiers) {
      if (mod.bucket !== 'atk_speed') continue;
      if (mod.condition) continue;
      if (mod.scope !== 'team' && mod.scope !== 'ally' && mod.scope !== 'self') continue;
      const baseVal = resolveModifierValue(mod, undefined, undefined);
      if (Number.isFinite(baseVal)) {
        bonus += baseVal;
      }
    }
  }

  return bonus;
}

function hasLiveSelfBuff(
  activeBuffs: ReadonlyMap<string, ActiveBuffEntry> | undefined,
  buffId: string,
  absF: number
): boolean {
  if (!activeBuffs) return false;
  for (const entry of activeBuffs.values()) {
    if (entry.modifier.id !== buffId) continue;
    if (entry.stacks <= 0) continue;
    if (entry.expiresAtF !== null && absF >= entry.expiresAtF) continue;
    return true;
  }
  return false;
}

function resolveActiveProfileForUnit(
  unitState: UnitFsmState,
  activeBuffs: ReadonlyMap<string, ActiveBuffEntry> | undefined,
  absF: number
): ResolvedAutoAttackProfile {
  for (const ov of unitState.spec.overrides) {
    if (ov.requiredSelfBuffId && hasLiveSelfBuff(activeBuffs, ov.requiredSelfBuffId, absF)) {
      return ov;
    }
  }
  return unitState.spec.baseProfile;
}

function getEffectiveAttackRangeForMotion(
  sim: SimulationTimeline,
  unitState: UnitFsmState,
  unitPos: GridPos,
  activeBuffs: ReadonlyMap<string, ActiveBuffEntry> | undefined,
  profile: ResolvedAutoAttackProfile,
  motion: AutoAttackMotion,
  absF: number
): { isBoardWide: boolean; tiles: GridPos[] } {
  const firstStep = motion.steps[0];
  if (firstStep) {
    const patchedArea = resolvePatchedActionArea(
      profile.actionId,
      firstStep.area,
      firstStep.area_shackle_overrides,
      unitState.rosterEntry.shackle ?? 0,
      unitState.resolvedReforge
    );
    if (isAreaSpecBoardWide(patchedArea)) {
      return {
        isBoardWide: true,
        tiles: resolveAreaTiles(patchedArea, {
          anchor: unitPos,
          board: sim.stage.grid,
        }),
      };
    }
  }

  const liveBuffList = activeBuffs
    ? Array.from(activeBuffs.values()).filter(
        (b) => b.stacks > 0 && (b.expiresAtF === null || absF < b.expiresAtF)
      )
    : [];

  const tiles = resolveUnitAttackRangeTiles(
    {
      convict: unitState.convict,
      resolvedReforge: unitState.resolvedReforge,
      activePassiveModifiers: unitState.activePassives,
      activeBuffs: liveBuffList,
    },
    {
      anchor: unitPos,
      board: sim.stage.grid,
    }
  );

  return {
    isBoardWide: false,
    tiles,
  };
}

function selectTargetInRange(
  sim: SimulationTimeline,
  unitPos: GridPos,
  chiefPos: GridPos,
  rangeInfo: { isBoardWide: boolean; tiles: readonly GridPos[] },
  isSingleTargetMotion: boolean,
  enemyDefeated: ReadonlySet<string>,
  activeEnemySummons: ReadonlyMap<string, ActiveEnemySummonEntry>,
  absF: number
): CandidateTarget | null {
  const candidates: CandidateTarget[] = [];

  for (const re of sim.waveResolution.enemies) {
    if (!re.reachable) continue;
    if (absF < re.targetableF) continue;
    if (re.defeatedF !== null && absF >= re.defeatedF) continue;
    if (enemyDefeated.has(re.enemy.instance_id)) continue;

    const gPos = toGridPos(getEnemyPositionAt(re.enemy, absF, re.path));
    const footprint = getFootprintTiles(gPos, re.enemy.size, re.enemy.footprint);
    if (!rangeInfo.isBoardWide && !tilesOverlap(rangeInfo.tiles, footprint)) {
      continue;
    }

    candidates.push({
      id: re.enemy.instance_id,
      pos: gPos,
      distToChief: manhattanDist(gPos, chiefPos),
      distToUnit: manhattanDist(gPos, unitPos),
    });
  }

  for (const sum of activeEnemySummons.values()) {
    if (sum.defeated || !sum.targetable) continue;
    if (isSingleTargetMotion && sum.untargetableByNormalAttack) continue;
    if (
      !rangeInfo.isBoardWide &&
      !rangeInfo.tiles.some((t) => t.x === sum.pos.x && t.y === sum.pos.y)
    ) {
      continue;
    }
    candidates.push({
      id: sum.instanceId,
      pos: sum.pos,
      distToChief: manhattanDist(sum.pos, chiefPos),
      distToUnit: manhattanDist(sum.pos, unitPos),
    });
  }

  if (candidates.length === 0) {
    return null;
  }

  candidates.sort((a, b) => {
    if (a.distToChief !== b.distToChief) return a.distToChief - b.distToChief;
    if (a.distToUnit !== b.distToUnit) return a.distToUnit - b.distToUnit;
    return a.id.localeCompare(b.id);
  });

  return candidates[0] ?? null;
}

function getEnemyPosIfAliveTargetable(
  sim: SimulationTimeline,
  enemyId: string,
  enemyDefeated: ReadonlySet<string>,
  activeEnemySummons: ReadonlyMap<string, ActiveEnemySummonEntry>,
  absF: number
): GridPos | null {
  const sum = activeEnemySummons.get(enemyId);
  if (sum) {
    if (sum.defeated || !sum.targetable) return null;
    return sum.pos;
  }
  if (enemyDefeated.has(enemyId)) return null;
  const re: ResolvedEnemyTiming | undefined = sim.waveResolution.enemies.find(
    (e) => e.enemy.instance_id === enemyId
  );
  if (!re || !re.reachable) return null;
  if (absF < re.targetableF) return null;
  if (re.defeatedF !== null && absF >= re.defeatedF) return null;
  return toGridPos(getEnemyPositionAt(re.enemy, absF, re.path));
}

function resolveEnemiesInAreaAtFrame(
  sim: SimulationTimeline,
  area: AreaSpec,
  affectedTiles: readonly GridPos[],
  targetUnit: string | undefined,
  enemyDefeated: ReadonlySet<string>,
  activeEnemySummons: ReadonlyMap<string, ActiveEnemySummonEntry>,
  isSingleTargetNormal: boolean,
  absF: number
): string[] {
  if (area === 'self') {
    return [];
  }
  if (area === 'target_unit') {
    if (!targetUnit) return [];
    const pos = getEnemyPosIfAliveTargetable(
      sim,
      targetUnit,
      enemyDefeated,
      activeEnemySummons,
      absF
    );
    return pos ? [targetUnit] : [];
  }

  const isBoardWide = isAreaSpecBoardWide(area);
  const hitIds: string[] = [];
  for (const re of sim.waveResolution.enemies) {
    if (!re.reachable) continue;
    if (absF < re.targetableF) continue;
    if (re.defeatedF !== null && absF >= re.defeatedF) continue;
    if (enemyDefeated.has(re.enemy.instance_id)) continue;

    if (isBoardWide) {
      hitIds.push(re.enemy.instance_id);
      continue;
    }
    const gPos = toGridPos(getEnemyPositionAt(re.enemy, absF, re.path));
    const footprint = getFootprintTiles(gPos, re.enemy.size, re.enemy.footprint);
    if (tilesOverlap(affectedTiles, footprint)) {
      hitIds.push(re.enemy.instance_id);
    }
  }

  for (const sum of activeEnemySummons.values()) {
    if (sum.defeated || !sum.targetable) continue;
    if (isSingleTargetNormal && sum.untargetableByNormalAttack) continue;
    if (
      isBoardWide ||
      affectedTiles.some((t) => t.x === sum.pos.x && t.y === sum.pos.y)
    ) {
      hitIds.push(sum.instanceId);
    }
  }

  return hitIds;
}

/**
 * 15fps 自動通常攻撃（AA）・モーションサイクル・待機索敵遅延・移動キャンセル（AC）・
 * 必殺詠唱硬直キャンセル（cast_lock_f / cancelable_from_f）を決定論的に解決する純粋コアエンジン。
 */
export function simulateAutoAttacks(
  baseSim: SimulationTimeline,
  options?: AutoAttackSimulationOptions
): AutoAttackSimulationResult {
  const locale: Locale = options?.locale ?? DEFAULT_LOCALE;
  const { dataset, stage, roster, chart, fps } = baseSim;
  const maxFrame = chart.duration_f ?? stage.time_limit_f;
  const chiefPos: GridPos = stage.grid.chief_pos ?? { x: 0, y: 0 };

  const resolvedReforgeByUnit = new Map<string, ResolvedUnitReforge>();
  const rosterById = new Map<string, RosterEntry>();
  for (const entry of roster.entries) {
    rosterById.set(entry.convict_id, entry);
    const conv = dataset.convicts[entry.convict_id];
    resolvedReforgeByUnit.set(
      entry.convict_id,
      resolveUnitReforge(conv, entry, dataset.reforgeExAnchors)
    );
  }

  const unitStates: UnitFsmState[] = [];

  for (const entry of roster.entries) {
    const convict = dataset.convicts[entry.convict_id];
    const spec = resolveConvictAutoAttackSpec(convict, fps);
    if (!convict || !spec) continue;

    const resolvedReforge = resolvedReforgeByUnit.get(entry.convict_id)!;
    const activePassives = convict.passives.filter((p) =>
      checkRequires(p.requires, entry, locale).satisfied
    );
    const staticAtkSpeedBonus = computeStaticAtkSpeedBonusForUnit(
      baseSim,
      entry.convict_id,
      entry,
      resolvedReforgeByUnit
    );

    const st: UnitFsmState = {
      unitId: entry.convict_id,
      convict,
      rosterEntry: entry,
      resolvedReforge,
      spec,
      activePassives,
      staticAtkSpeedBonus,
      motionIndex: 0,
      attackCount: 0,
      lastProfileId: null,
      activeAA: null,
      castLock: null,
      moveLockUntilF: null,
      idleTargetDetectF: null,
      readyImmediate: false,
    };
    unitStates.push(st);
  }

  if (unitStates.length === 0) {
    return {
      generatedEvents: [],
      autoAttackSpans: [],
      castCancelSpans: [],
      attackCountByUnit: {},
    };
  }

  // 詠唱キャンセル・条件未達スキップされたコマンドを除外するための集合を構築
  const cancelledCastCmdIds = new Set<string>(
    baseSim.cancelledCasts.map((c) => c.commandId)
  );
  const skippedWholeCmdIds = new Set<string>(
    baseSim.skippedSteps.filter((s) => s.seq === undefined).map((s) => s.commandId)
  );

  // 有効な本体移動コマンド（召喚物移動・スキル自己移動・不発移動を除外）をフレーム別索引化
  const validBodyMovesByFrame = new Map<
    number,
    Map<string, { commandId: string; toPos: GridPos }>
  >();
  // 有効な能動スキルコマンド（必殺・専属・スキル等）をフレーム別索引化
  const activeSkillsByFrame = new Map<
    number,
    Map<
      string,
      { commandId: string; actionId: string; castLockF: number; cancelableFromF: number }
    >
  >();

  for (const ev of baseSim.events) {
    if (ev.kind === 'unit_move' && !ev.summonId && !ev.isSkillMove) {
      let frameMap = validBodyMovesByFrame.get(ev.abs_f);
      if (!frameMap) {
        frameMap = new Map();
        validBodyMovesByFrame.set(ev.abs_f, frameMap);
      }
      frameMap.set(ev.actor, {
        commandId: ev.commandId,
        toPos: { x: ev.toPos.x, y: ev.toPos.y },
      });
    } else if (
      ev.kind === 'command_input' &&
      ev.command.actor !== 'chief' &&
      ev.actionCategory !== 'move' &&
      ev.actionCategory !== 'normal' &&
      !cancelledCastCmdIds.has(ev.command.id) &&
      !skippedWholeCmdIds.has(ev.command.id)
    ) {
      const convict = dataset.convicts[ev.command.actor];
      const action = convict?.actions.find((a) => a.id === ev.command.action_id);
      const castLockF = Math.max(0, action?.cast_lock_f ?? 0);
      const cancelableFromF =
        action?.cancelable_from_f !== undefined
          ? Math.max(0, Math.min(castLockF, action.cancelable_from_f))
          : castLockF;
      let frameMap = activeSkillsByFrame.get(ev.abs_f);
      if (!frameMap) {
        frameMap = new Map();
        activeSkillsByFrame.set(ev.abs_f, frameMap);
      }
      frameMap.set(ev.command.actor, {
        commandId: ev.command.id,
        actionId: ev.command.action_id,
        castLockF,
        cancelableFromF,
      });
    }
  }

  // 増分バトル状態（baseSim.events を 1 パス走査でフレーム同期）
  const allyPos = new Map<string, GridPos>();
  for (const [uid, pos] of Object.entries(chart.initial_positions)) {
    allyPos.set(uid, { x: pos.x, y: pos.y });
  }
  const activeBuffsByUnit = new Map<string, Map<string, ActiveBuffEntry>>();
  const activeFields = new Map<string, ActiveFieldEntry>();
  const activeEnemySummons = new Map<string, ActiveEnemySummonEntry>();
  const enemyDefeated = new Set<string>();

  const upsertAllyBuff = (
    targetUid: string,
    sourceUnitId: string,
    mod: ModifierSpec,
    expiresAtF: number | null,
    uniqueGroupKey?: string
  ): void => {
    const key = makeBuffStateKey(sourceUnitId, mod.id, uniqueGroupKey);
    const addStacks = mod.stack?.add_stacks ?? 1;
    const maxStacks = mod.stack?.max ?? 1;
    let unitMap = activeBuffsByUnit.get(targetUid);
    if (!unitMap) {
      unitMap = new Map();
      activeBuffsByUnit.set(targetUid, unitMap);
    }
    const existing = unitMap.get(key);
    if (existing && !mod.stack?.reset_stacks_on_apply) {
      existing.stacks = Math.min(maxStacks, existing.stacks + addStacks);
      if (mod.stack?.refresh_on_add !== false || expiresAtF === null) {
        existing.expiresAtF = expiresAtF;
      }
    } else {
      unitMap.set(key, {
        key,
        sourceUnitId,
        modifier: mod,
        stacks: Math.min(maxStacks, addStacks),
        expiresAtF,
      });
    }
  };

  const applyBuffApplyEvent = (
    ev: Extract<TimelineEvent, { kind: 'buff_apply' }>
  ): void => {
    if (
      ev.targetScope !== 'self' &&
      ev.targetScope !== 'ally' &&
      ev.targetScope !== 'team' &&
      ev.targetScope !== 'other_allies'
    ) {
      return;
    }
    for (const targetUid of ev.targetUnitIds) {
      upsertAllyBuff(targetUid, ev.sourceUnitId, ev.modifier, ev.expiresAtF, ev.uniqueGroupKey);
    }
  };

  const applyEffectBuffHitEvent = (
    ev: Extract<TimelineEvent, { kind: 'effect_hit' }>
  ): void => {
    if (ev.effect.type !== 'buff') return;
    const eff = ev.effect;
    const mod = eff.modifier;
    if (
      mod.scope !== 'self' &&
      mod.scope !== 'ally' &&
      mod.scope !== 'team' &&
      mod.scope !== 'other_allies'
    ) {
      return;
    }
    if (ev.potestasOutcome === 'missed') {
      return;
    }
    const sourceShackle = rosterById.get(ev.actor)?.shackle ?? 0;
    const isPerm =
      (mod.permanent_min_shackle !== undefined && sourceShackle >= mod.permanent_min_shackle) ||
      mod.duration_f === undefined ||
      mod.duration_f >= PERMANENT_DURATION_F;
    const expiresAtF = isPerm ? null : ev.abs_f + (mod.duration_f ?? 0);

    let targets: string[];
    if (ev.resolvedBuffTargetIds !== undefined) {
      targets = ev.resolvedBuffTargetIds;
    } else if (mod.scope === 'self') {
      targets = [ev.actor];
    } else if (mod.scope === 'team') {
      targets = roster.entries.map((r) => r.convict_id);
    } else if (mod.scope === 'other_allies') {
      targets = roster.entries
        .filter((r) => r.convict_id !== ev.actor)
        .map((r) => r.convict_id);
    } else {
      // scope === 'ally'
      if (ev.lockedPos) {
        targets = ev.resolvedAllyId ? [ev.resolvedAllyId] : [];
      } else if (ev.targetUnit) {
        targets = [ev.targetUnit];
      } else {
        targets = [ev.actor];
      }
    }

    for (const targetUid of targets) {
      upsertAllyBuff(targetUid, ev.actor, mod, expiresAtF);
    }
  };

  const applyBuffExpireEvent = (
    ev: Extract<TimelineEvent, { kind: 'buff_expire' }>
  ): void => {
    if (ev.isEnemyDebuff) return;
    const unitMap = activeBuffsByUnit.get(ev.targetUnitId);
    if (!unitMap) return;
    const key = makeBuffStateKey(ev.sourceUnitId, ev.modifierId, ev.uniqueGroupKey);
    const existing = unitMap.get(key);
    if (!existing) return;
    if (
      ev.force ||
      existing.expiresAtF === null ||
      existing.expiresAtF <= ev.abs_f
    ) {
      unitMap.delete(key);
    }
  };

  const applyBuffStackConsumeEvent = (
    ev: Extract<TimelineEvent, { kind: 'buff_stack_consume' }>
  ): void => {
    const unitMap = activeBuffsByUnit.get(ev.targetUnitId);
    if (!unitMap) return;
    const key = makeBuffStateKey(ev.sourceUnitId, ev.modifierId);
    const existing = unitMap.get(key);
    if (!existing) return;
    existing.stacks = Math.max(0, ev.remainingStacks);
    if (existing.stacks <= 0) {
      unitMap.delete(key);
    }
  };

  const events = baseSim.events;
  let evCursor = 0;

  const generatedEvents: TimelineEvent[] = [];
  const autoAttackSpans: AutoAttackSpan[] = [];
  const castCancelSpans: CastCancelSpan[] = [];
  let spanSeq = 1;
  let castCancelSeq = 1;
  let hitSeq = 1;

  const emitGuaranteedMotionSteps = (
    unitState: UnitFsmState,
    aa: InFlightAutoAttack,
    casterPos: GridPos,
    guaranteeFrame: number
  ): void => {
    const { profile, motion, scaled } = aa;
    const activeBuffs = activeBuffsByUnit.get(unitState.unitId);
    const liveBuffList = activeBuffs
      ? Array.from(activeBuffs.values()).filter(
          (b) => b.stacks > 0 && (b.expiresAtF === null || guaranteeFrame < b.expiresAtF)
        )
      : [];

    // ターゲットが保証到達前に撃破されていた場合は射程内の別敵を再選定（なければ空振り）
    let resolvedTargetId = aa.targetEnemyId;
    let resolvedTargetPos: GridPos | null = resolvedTargetId
      ? getEnemyPosIfAliveTargetable(
          baseSim,
          resolvedTargetId,
          enemyDefeated,
          activeEnemySummons,
          guaranteeFrame
        )
      : null;

    if (!resolvedTargetPos) {
      const rangeInfo = getEffectiveAttackRangeForMotion(
        baseSim,
        unitState,
        casterPos,
        activeBuffs,
        profile,
        motion,
        guaranteeFrame
      );
      const isSingleTarget = motion.steps.every((s) => s.area === 'target_unit');
      const reacquired = selectTargetInRange(
        baseSim,
        casterPos,
        chiefPos,
        rangeInfo,
        isSingleTarget,
        enemyDefeated,
        activeEnemySummons,
        guaranteeFrame
      );
      resolvedTargetId = reacquired?.id ?? null;
      resolvedTargetPos = reacquired?.pos ?? null;
      aa.targetEnemyId = resolvedTargetId;
    }

    const baseTargetPos: GridPos = resolvedTargetPos ?? casterPos;
    let dmgStepEmitted = false;

    for (const step of motion.steps) {
      if (!checkRequires(step.requires, unitState.rosterEntry, locale).satisfied) {
        continue;
      }

      let hitF: number;
      if (step.timing.mode === 'fixed') {
        const scaledOffset = scaleAutoAttackStepOffset(
          step.timing.offset_f,
          motion,
          scaled
        );
        // 保証フレーム到達後の確定着弾（offset < guarantee の異常ケースでも過去フレームへ逆流させない）
        hitF = Math.max(guaranteeFrame, aa.startF + scaledOffset);
      } else {
        hitF = Math.max(
          guaranteeFrame,
          resolveHitFrame(step.timing, aa.startF, casterPos, baseTargetPos)
        );
      }

      if (hitF > maxFrame) {
        continue;
      }

      const effectiveStepArea = resolvePatchedActionArea(
        profile.actionId,
        step.area,
        step.area_shackle_overrides,
        unitState.rosterEntry.shackle ?? 0,
        unitState.resolvedReforge
      );

      const areaCenter =
        step.area_anchor === 'caster' || isAreaSpecSelfAnchored(effectiveStepArea)
          ? casterPos
          : baseTargetPos;

      const affectedTiles = resolveAreaTiles(effectiveStepArea, {
        anchor: areaCenter,
        board: stage.grid,
        ...(effectiveStepArea === 'self_attack_range'
          ? {
              selfAttackRange: {
                convict: unitState.convict,
                resolvedReforge: unitState.resolvedReforge,
                activePassiveModifiers: unitState.activePassives,
                activeBuffs: liveBuffList,
              },
            }
          : {}),
      });

      const targetEnemyIds = resolveEnemiesInAreaAtFrame(
        baseSim,
        effectiveStepArea,
        affectedTiles,
        resolvedTargetId ?? undefined,
        enemyDefeated,
        activeEnemySummons,
        effectiveStepArea === 'target_unit',
        hitF
      );

      const sortedEffects = step.effects
        .map((eff, idx) => ({ eff, idx }))
        .sort((a, b) => (a.eff.pri !== b.eff.pri ? a.eff.pri - b.eff.pri : a.idx - b.idx));

      for (const { eff } of sortedEffects) {
        let effectiveEffect: EffectAtom = eff;
        if (effectiveEffect.type === 'buff') {
          const durationDeltaF = getReforgeActionBuffDurationDeltaF(
            profile.actionId,
            effectiveEffect.modifier.id,
            unitState.resolvedReforge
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

        // 多段ダメージステップを持つ 1 モーションで AA エネルギー回復が重複加算されないよう、
        // 初回ダメージステップのみ motion.energy_gain（未指定時は convict 既定）を適用し、2 段目以降は 0 とする
        let autoAttackEnergyGain: number | undefined;
        if (effectiveEffect.type === 'dmg') {
          if (!dmgStepEmitted) {
            dmgStepEmitted = true;
            if (motion.energy_gain !== undefined) {
              autoAttackEnergyGain = motion.energy_gain;
            }
          } else {
            autoAttackEnergyGain = 0;
          }
        }

        const hitId = `aa_hit_${hitSeq}`;
        hitSeq += 1;

        generatedEvents.push({
          id: hitId,
          kind: 'effect_hit',
          commandId: aa.spanId,
          actor: unitState.unitId,
          actionId: profile.actionId,
          actionCategory: 'normal',
          castAbsF: aa.startF,
          castSubF: 0,
          seq: step.seq,
          area: effectiveStepArea,
          ...(step.target_selector !== undefined ? { targetSelector: step.target_selector } : {}),
          casterPos: { x: casterPos.x, y: casterPos.y },
          targetPos: { x: baseTargetPos.x, y: baseTargetPos.y },
          targetUnit: resolvedTargetId ?? undefined,
          affectedTiles,
          targetEnemyIds,
          effect: effectiveEffect,
          isAutoAttack: true,
          autoAttackMotionId: motion.id,
          autoAttackMotionIndex: aa.motionIndex,
          autoAttackSpanId: aa.spanId,
          ...(autoAttackEnergyGain !== undefined ? { autoAttackEnergyGain } : {}),
          abs_f: hitF,
          sub_f: 0,
          priority: eff.pri,
          seqOrder: 0,
        });
      }
    }
  };

  const finalizeSpan = (
    unitState: UnitFsmState,
    aa: InFlightAutoAttack,
    status: AutoAttackSpanStatus,
    actualEndF: number,
    cancelCommandId?: string
  ): void => {
    const savedFrames =
      status === 'ac_canceled' ? Math.max(0, aa.plannedEndF - actualEndF) : 0;
    autoAttackSpans.push({
      id: aa.spanId,
      unitId: unitState.unitId,
      actionId: aa.profile.actionId,
      overrideId: aa.profile.overrideId,
      motionId: aa.motion.id,
      motionIndex: aa.motionIndex,
      attackCount: unitState.attackCount,
      startF: aa.startF,
      guaranteeF: aa.guaranteeF,
      plannedEndF: aa.plannedEndF,
      actualEndF,
      status,
      guaranteed: aa.guaranteed,
      savedFrames,
      atkSpeedBonus: aa.scaled.atkSpeedBonus,
      targetEnemyId: aa.targetEnemyId,
      ...(cancelCommandId !== undefined ? { cancelCommandId } : {}),
    });
  };

  // 15fps フレーム走査：0 .. maxFrame
  for (let f = 0; f <= maxFrame; f += 1) {
    // 1. 当フレームに到達した失効・撃破・召喚・バフ変化イベントを先取り収集
    const deferredBuffApplies: Array<Extract<TimelineEvent, { kind: 'buff_apply' }>> = [];
    const deferredEffectBuffHits: Array<Extract<TimelineEvent, { kind: 'effect_hit' }>> = [];
    const deferredFieldHits: Array<Extract<TimelineEvent, { kind: 'effect_hit' }>> = [];
    const deferredSkillMoves: Array<Extract<TimelineEvent, { kind: 'unit_move' }>> = [];

    while (evCursor < events.length && events[evCursor]!.abs_f <= f) {
      const ev = events[evCursor]!;
      evCursor += 1;

      if (ev.kind === 'enemy_defeat') {
        enemyDefeated.add(ev.enemyId);
        const sum = activeEnemySummons.get(ev.enemyId);
        if (sum) sum.defeated = true;
      } else if (ev.kind === 'enemy_summon_spawn') {
        activeEnemySummons.set(ev.summonInstanceId, {
          instanceId: ev.summonInstanceId,
          pos: { x: ev.pos.x, y: ev.pos.y },
          untargetableByNormalAttack: ev.untargetableByNormalAttack === true,
          targetable: true,
          defeated: false,
        });
      } else if (ev.kind === 'enemy_summon_despawn') {
        activeEnemySummons.delete(ev.summonInstanceId);
      } else if (ev.kind === 'buff_expire') {
        applyBuffExpireEvent(ev);
      } else if (ev.kind === 'buff_stack_consume') {
        applyBuffStackConsumeEvent(ev);
      } else if (ev.kind === 'field_expire') {
        activeFields.delete(ev.fieldInstanceId);
      } else if (ev.kind === 'buff_apply') {
        deferredBuffApplies.push(ev);
      } else if (ev.kind === 'effect_hit' && ev.effect.type === 'buff') {
        deferredEffectBuffHits.push(ev);
      } else if (ev.kind === 'effect_hit' && ev.effect.type === 'field') {
        deferredFieldHits.push(ev);
      } else if (ev.kind === 'unit_move' && !ev.summonId && ev.isSkillMove) {
        deferredSkillMoves.push(ev);
      }
    }

    // 2. 進行中 AA の保証フレーム到達・完了フレーム到達を移動・スキル割込より先に評価
    //    （例: guaranteeF === 10F と 10F 移動キャンセルが同フレームなら、保証通過＋着弾成立＋次モーション進行後に後隙 AC）
    for (const unitState of unitStates) {
      const aa = unitState.activeAA;
      if (!aa) continue;

      if (!aa.guaranteed && f >= aa.guaranteeF) {
        aa.guaranteed = true;
        unitState.attackCount += 1;
        unitState.motionIndex = (aa.motionIndex + 1) % aa.cycleLength;
        const casterPos = allyPos.get(unitState.unitId) ?? { x: 0, y: 0 };
        emitGuaranteedMotionSteps(unitState, aa, casterPos, f);
      }

      if (f >= aa.plannedEndF) {
        finalizeSpan(unitState, aa, 'completed', f);
        unitState.activeAA = null;
        unitState.readyImmediate = true;
      }
    }

    // 3. 詠唱硬直・移動ロックの自然満了
    for (const unitState of unitStates) {
      if (unitState.castLock && f >= unitState.castLock.plannedLockEndF) {
        unitState.castLock = null;
        unitState.readyImmediate = true;
      }
      if (unitState.moveLockUntilF !== null && f >= unitState.moveLockUntilF) {
        unitState.moveLockUntilF = null;
        unitState.readyImmediate = true;
      }
    }

    // 4. 当フレームのバフ付与・フィールド展開・スキル自己移動を反映
    for (const ev of deferredBuffApplies) {
      applyBuffApplyEvent(ev);
    }
    for (const ev of deferredEffectBuffHits) {
      applyEffectBuffHitEvent(ev);
    }
    for (const ev of deferredFieldHits) {
      if (ev.effect.type === 'field') {
        const instanceId = `${ev.effect.field_id}@${ev.id}`;
        activeFields.set(instanceId, {
          instanceId,
          modifiers: ev.effect.modifiers,
          affectedTiles: ev.affectedTiles,
          expiresAtF:
            ev.effect.duration_f < PERMANENT_DURATION_F
              ? ev.abs_f + ev.effect.duration_f
              : null,
        });
      }
    }
    for (const ev of deferredSkillMoves) {
      allyPos.set(ev.actor, { x: ev.toPos.x, y: ev.toPos.y });
    }

    // 5. 当フレームの有効能動スキルおよび有効本体移動（AC・早すぎキャンセル・詠唱硬直キャンセル）を処理
    const frameSkills = activeSkillsByFrame.get(f);
    const frameMoves = validBodyMovesByFrame.get(f);

    for (const unitState of unitStates) {
      const skillCmd = frameSkills?.get(unitState.unitId);
      if (skillCmd) {
        if (unitState.activeAA) {
          finalizeSpan(
            unitState,
            unitState.activeAA,
            'interrupted_by_skill',
            f,
            skillCmd.commandId
          );
          unitState.activeAA = null;
        }
        unitState.idleTargetDetectF = null;
        unitState.moveLockUntilF = null;
        unitState.readyImmediate = false;
        if (skillCmd.castLockF > 0) {
          unitState.castLock = {
            commandId: skillCmd.commandId,
            actionId: skillCmd.actionId,
            castStartF: f,
            cancelableFromF: f + skillCmd.cancelableFromF,
            plannedLockEndF: f + skillCmd.castLockF,
          };
        } else {
          unitState.castLock = null;
          unitState.readyImmediate = true;
        }
      }

      const moveCmd = frameMoves?.get(unitState.unitId);
      if (moveCmd) {
        allyPos.set(unitState.unitId, { x: moveCmd.toPos.x, y: moveCmd.toPos.y });

        if (unitState.castLock) {
          if (
            f >= unitState.castLock.cancelableFromF &&
            f < unitState.castLock.plannedLockEndF
          ) {
            const cl = unitState.castLock;
            castCancelSpans.push({
              id: `cast_ac_${castCancelSeq}`,
              unitId: unitState.unitId,
              commandId: cl.commandId,
              actionId: cl.actionId,
              castStartF: cl.castStartF,
              cancelableFromF: cl.cancelableFromF,
              plannedLockEndF: cl.plannedLockEndF,
              cancelF: f,
              savedFrames: Math.max(0, cl.plannedLockEndF - f),
              cancelCommandId: moveCmd.commandId,
            });
            castCancelSeq += 1;
            unitState.castLock = null;
            unitState.idleTargetDetectF = null;
            if (unitState.spec.moveLockF > 0) {
              unitState.moveLockUntilF = f + unitState.spec.moveLockF;
              unitState.readyImmediate = false;
            } else {
              unitState.moveLockUntilF = null;
              unitState.readyImmediate = true;
            }
          }
          // cancelableFromF 未満の移動では詠唱硬直解除を行わない
        } else if (unitState.activeAA) {
          const aa = unitState.activeAA;
          const status: AutoAttackSpanStatus = aa.guaranteed
            ? 'ac_canceled'
            : 'early_canceled';
          finalizeSpan(unitState, aa, status, f, moveCmd.commandId);
          unitState.activeAA = null;
          unitState.idleTargetDetectF = null;
          if (unitState.spec.moveLockF > 0) {
            unitState.moveLockUntilF = f + unitState.spec.moveLockF;
            unitState.readyImmediate = false;
          } else {
            unitState.moveLockUntilF = null;
            unitState.readyImmediate = true;
          }
        } else {
          unitState.idleTargetDetectF = null;
          if (unitState.spec.moveLockF > 0) {
            unitState.moveLockUntilF = f + unitState.spec.moveLockF;
            unitState.readyImmediate = false;
          } else {
            unitState.moveLockUntilF = null;
            unitState.readyImmediate = true;
          }
        }
      }
    }

    // 6. 攻撃・詠唱硬直・移動ロックのいずれにも入っていないユニットのターゲット捕捉＆次 AA 開始
    for (const unitState of unitStates) {
      if (
        unitState.activeAA !== null ||
        unitState.castLock !== null ||
        unitState.moveLockUntilF !== null
      ) {
        continue;
      }

      const activeBuffs = activeBuffsByUnit.get(unitState.unitId);
      const profile = resolveActiveProfileForUnit(unitState, activeBuffs, f);

      if (profile.overrideId !== unitState.lastProfileId) {
        if (unitState.lastProfileId !== null) {
          const prevOverride = unitState.spec.overrides.find(
            (o) => o.overrideId === unitState.lastProfileId
          );
          if (!prevOverride || prevOverride.resetCycleOnExit) {
            unitState.motionIndex = 0;
          }
        }
        if (profile.overrideId !== null && profile.resetCycleOnEnter) {
          unitState.motionIndex = 0;
        }
        unitState.lastProfileId = profile.overrideId;
      }

      const cycleLength = profile.motions.length;
      if (cycleLength === 0) continue;
      unitState.motionIndex = unitState.motionIndex % cycleLength;
      const motion = profile.motions[unitState.motionIndex]!;

      const unitPos = allyPos.get(unitState.unitId) ?? { x: 0, y: 0 };
      const rangeInfo = getEffectiveAttackRangeForMotion(
        baseSim,
        unitState,
        unitPos,
        activeBuffs,
        profile,
        motion,
        f
      );
      const isSingleTarget = motion.steps.every((s) => s.area === 'target_unit');
      const target = selectTargetInRange(
        baseSim,
        unitPos,
        chiefPos,
        rangeInfo,
        isSingleTarget,
        enemyDefeated,
        activeEnemySummons,
        f
      );

      if (!target) {
        unitState.readyImmediate = false;
        unitState.idleTargetDetectF = null;
        continue;
      }

      let shouldStartNow = false;
      if (unitState.readyImmediate) {
        shouldStartNow = true;
      } else {
        if (unitState.idleTargetDetectF === null) {
          unitState.idleTargetDetectF = f;
        }
        if (f >= unitState.idleTargetDetectF + unitState.spec.acquireDelayF) {
          shouldStartNow = true;
        }
      }

      if (!shouldStartNow) {
        continue;
      }

      const atkSpeedBonus = resolveDynamicAtkSpeedBonusAt(
        unitState,
        unitPos,
        activeBuffs,
        activeFields,
        rosterById,
        dataset.convicts,
        f
      );
      const scaled = scaleAutoAttackMotionTiming(
        motion,
        atkSpeedBonus,
        unitState.convict.ignores_attack_speed === true
      );

      const spanId = `aa_span_${spanSeq}`;
      spanSeq += 1;

      unitState.activeAA = {
        spanId,
        profile,
        motion,
        motionIndex: unitState.motionIndex,
        cycleLength,
        startF: f,
        guaranteeF: f + scaled.guaranteeF,
        plannedEndF: f + scaled.durationF,
        scaled,
        guaranteed: false,
        targetEnemyId: target.id,
      };
      unitState.readyImmediate = false;
      unitState.idleTargetDetectF = null;
    }
  }

  // シミュレーション終端時点で保証通過済みかつ未完了の AA スパンを確定記録
  for (const unitState of unitStates) {
    const aa = unitState.activeAA;
    if (aa && aa.guaranteed) {
      finalizeSpan(unitState, aa, 'completed', Math.min(maxFrame, aa.plannedEndF));
    }
  }

  const attackCountByUnit: Record<string, number> = {};
  for (const unitState of unitStates) {
    attackCountByUnit[unitState.unitId] = unitState.attackCount;
  }

  return {
    generatedEvents,
    autoAttackSpans,
    castCancelSpans,
    attackCountByUnit,
  };
}
