// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { DEFAULT_LOCALE, type Locale } from '../i18n/index.ts';
import type {
  Convict,
  GameDataset,
  ModifierSpec,
  RosterEntry,
  RosterFile,
  StateMarkerSpec,
} from '../schema/index.ts';
import {
  DEFAULT_CRIT_EVAL_MODE,
  evaluateDamageBreakdown,
  resolveOverflowHealParams,
  resolveUnitCombatStats,
  type DamageEvalOptions,
} from './breakdown.ts';
import { getStateAt, type AllyHpSnapshot, type BattleSnapshot } from './state.ts';
import { collectEquippedCrimebrandSlotStats, resolveConvictEffectiveBaseStats } from './stats.ts';
import { compareEventOrder, roundTo } from './time.ts';
import {
  checkRequires,
  makeBuffStateKey,
  type SimulationTimeline,
  type TimelineEvent,
} from './timeline.ts';

const THRESHOLD_EPSILON = 1e-9;

export interface HpSimulationResult {
  /** 15fps HP 消費しきい値到達により自動生成されたイベント（術者 EG 獲得・対象味方スタックバフ等） */
  generatedEvents: TimelineEvent[];
  /** ヒット直前時点の溢れ回復変換固定 ATK（key = `${ev.id}::${targetEnemyId}`, value = Record<modifierId, flatAtk>） */
  preHitOverflowAtkByHitKey: Map<string, Record<string, number>>;
  /** 各フレーム終了時点の味方 HP・自傷・溢れ回復スナップショット */
  frameSnapshots: Map<number, Record<string, AllyHpSnapshot>>;
}

function modifierHasHpMechanics(mod: ModifierSpec | undefined): boolean {
  if (!mod) return false;
  return Boolean(
    (typeof mod.hp_drain_pct_per_sec === 'number' && mod.hp_drain_pct_per_sec > 0) ||
      (typeof mod.lifesteal_rate === 'number' && mod.lifesteal_rate > 0) ||
      (typeof mod.overflow_heal_to_atk_ratio === 'number' && mod.overflow_heal_to_atk_ratio > 0) ||
      (mod.overflow_heal_to_atk_ratios_by_level && mod.overflow_heal_to_atk_ratios_by_level.length > 0)
  );
}

/**
 * 編成内に HP 自傷・吸血・溢れ回復・状態マーカー HP トリガーを使うユニット／刻印が含まれるか O(N) で判定する高速ガード。
 * 該当なしの場合はゼロコストでスキップし、既存編成・刻印ファインダー性能を一切劣化させない。
 */
export function hasHpTrackerMechanics(dataset: GameDataset, roster: RosterFile): boolean {
  for (const entry of roster.entries) {
    const convict = dataset.convicts[entry.convict_id];
    if (convict) {
      if (convict.state_markers && convict.state_markers.length > 0) {
        for (const mk of convict.state_markers) {
          if (mk.hp_drain_trigger) return true;
          if (mk.modifiers.some((m) => modifierHasHpMechanics(m))) return true;
          if (mk.promote?.modifiers.some((m) => modifierHasHpMechanics(m))) return true;
        }
      }
      if (convict.passives.some((m) => modifierHasHpMechanics(m))) return true;
      for (const tok of convict.mobile_tokens ?? []) {
        if (tok.modifiers.some((m) => modifierHasHpMechanics(m.modifier))) return true;
      }
      for (const act of convict.actions) {
        for (const step of act.events) {
          for (const eff of step.effects) {
            if (eff.type === 'buff' && modifierHasHpMechanics(eff.modifier)) return true;
            if (eff.type === 'field' && eff.modifiers.some((m) => modifierHasHpMechanics(m))) return true;
          }
        }
      }
    }
    for (const cbId of entry.crimebrands) {
      const cb = dataset.crimebrands[cbId];
      if (!cb) continue;
      if (cb.modifiers.some((m) => modifierHasHpMechanics(m))) return true;
      for (const trig of cb.triggers) {
        if (typeof trig === 'object' && trig !== null && trig.modifiers.some((m) => modifierHasHpMechanics(m))) {
          return true;
        }
      }
    }
  }
  return false;
}

interface TrackedBuffEntry {
  key: string;
  sourceUnitId: string;
  modifier: ModifierSpec;
  expiresAtF: number | null;
  stateMarkerId?: string;
  isMarkerPromoted?: boolean;
  isMarkerDrainTrigger?: boolean;
  stacks: number;
}

interface OverflowAccumulatorState {
  sourceUnitId: string;
  modifier: ModifierSpec;
  stateMarkerId?: string;
  accumulating: boolean;
  persistsAfterPromote: boolean;
  atkBonus: number;
}

interface MutableAllyHpState {
  unitId: string;
  maxHp: number;
  currentHp: number;
  cumulativeHpDrained: number;
  overflowHealTotal: number;
  activeBuffs: Map<string, TrackedBuffEntry>;
  /** key = `${sourceUnitId}:${markerId}` -> 当該マーカーセッション内の累計自傷 HP（端数保持） */
  markerDrainAccum: Map<string, number>;
  /** key = `${sourceUnitId}:${markerId}` -> 累計しきい値到達済み回数 */
  markerDrainTriggeredSteps: Map<string, number>;
  /** key = `${sourceUnitId}:${markerId}` -> 現在の P2 付与スタック数 */
  markerDrainStacks: Map<string, number>;
  /** key = modifier.id -> 溢れ回復変換状態 */
  overflowAccumulators: Map<string, OverflowAccumulatorState>;
}

function resolveInitialUnitMaxHp(
  convict: Convict | undefined,
  entry: RosterEntry,
  dataset: GameDataset,
  includeSlotStats: boolean
): number {
  const resolved = resolveConvictEffectiveBaseStats(convict, entry);
  const baseHp = resolved?.base.hp ?? convict?.base_stats_lv90?.hp ?? 5000;
  let hpPctUp = resolved?.overflowBonusPct ?? 0;
  let hpFlat = 0;

  if (includeSlotStats) {
    const equipped = collectEquippedCrimebrandSlotStats(entry, dataset.crimebrands);
    for (const item of equipped.entries) {
      if (item.stat === 'hp_pct') hpPctUp += item.value;
      else if (item.stat === 'hp_flat') hpFlat += item.value;
    }
  }

  return roundTo(Math.max(1, baseHp * (1 + hpPctUp) + hpFlat), 4);
}

/**
 * 15fps 決定論的「味方 HP・自傷消費・吸血・溢れ回復（overflowHeal）→ ステータス変換」シミュレータ。
 * - 開幕 0F で全味方を currentHp = maxHp で初期化
 * - 毎フレーム自傷（hp_drain_pct_per_sec、最低 1 HP 止め）と 15fps 端数繰越によるしきい値トリガー（EG +1 & スタックバフ）を発火
 * - ダメージヒットごとに逐次評価で吸血回復 → overflowHeal 算出 → P1 ATK 累積（術者現在 ATK 係数上限クランプ）を更新し、
 *   2 発目以降のダメージ計算へ循環ループなしで正確に反映する。
 */
export function simulateBattleHpAndOverflow(
  sim: SimulationTimeline,
  options?: DamageEvalOptions & { locale?: Locale; skipGeneratedEvents?: boolean }
): HpSimulationResult {
  const dataset = sim.dataset;
  const roster = sim.roster;
  const fps = Math.max(1, sim.fps);
  const locale = options?.locale ?? DEFAULT_LOCALE;
  const includeSlotStats = Boolean(options?.includeCrimebrandSlotStats);
  const critMode = options?.critMode ?? DEFAULT_CRIT_EVAL_MODE;
  const skipGeneratedEvents = Boolean(options?.skipGeneratedEvents);

  const rosterById = new Map<string, RosterEntry>();
  for (const entry of roster.entries) {
    rosterById.set(entry.convict_id, entry);
  }

  // 登録済み状態マーカーの索引（key = `${ownerUnitId}:${markerId}`）
  const markerSpecByKey = new Map<
    string,
    { ownerUnitId: string; marker: StateMarkerSpec; rosterEntry: RosterEntry }
  >();
  for (const entry of roster.entries) {
    const convict = dataset.convicts[entry.convict_id];
    if (!convict?.state_markers) continue;
    for (const mk of convict.state_markers) {
      markerSpecByKey.set(`${entry.convict_id}:${mk.id}`, {
        ownerUnitId: entry.convict_id,
        marker: mk,
        rosterEntry: entry,
      });
    }
  }

  // 味方 HP 状態の 0F 初期化
  const allyHpMap = new Map<string, MutableAllyHpState>();
  const allyIds: string[] = [];
  for (const entry of roster.entries) {
    const uid = entry.convict_id;
    const convict = dataset.convicts[uid];
    const maxHp = resolveInitialUnitMaxHp(convict, entry, dataset, includeSlotStats);
    allyIds.push(uid);
    allyHpMap.set(uid, {
      unitId: uid,
      maxHp,
      currentHp: maxHp,
      cumulativeHpDrained: 0,
      overflowHealTotal: 0,
      activeBuffs: new Map(),
      markerDrainAccum: new Map(),
      markerDrainTriggeredSteps: new Map(),
      markerDrainStacks: new Map(),
      overflowAccumulators: new Map(),
    });
  }

  // パッシブ由来の常時吸血／自傷を集計するヘルパ
  const passiveLifestealByUnit = new Map<string, number>();
  const passiveDrainByUnit = new Map<string, number>();
  for (const entry of roster.entries) {
    const uid = entry.convict_id;
    const convict = dataset.convicts[uid];
    if (!convict) continue;
    let ls = 0;
    let dr = 0;
    for (const p of convict.passives) {
      if (!checkRequires(p.requires, entry).satisfied) continue;
      if (p.scope === 'self' || p.scope === 'team') {
        if (typeof p.lifesteal_rate === 'number' && p.lifesteal_rate > 0) ls += p.lifesteal_rate;
        if (typeof p.hp_drain_pct_per_sec === 'number' && p.hp_drain_pct_per_sec > 0) {
          dr += p.hp_drain_pct_per_sec;
        }
      }
    }
    passiveLifestealByUnit.set(uid, ls);
    passiveDrainByUnit.set(uid, dr);
  }

  // イベントをフレーム別に事前グルーピング（各フレーム内は compareEventOrder 順）
  const sortedBaseEvents = [...sim.events].sort(compareEventOrder);
  const eventsByFrame = new Map<number, TimelineEvent[]>();
  let maxSeqOrder = 0;
  for (const ev of sortedBaseEvents) {
    if (ev.seqOrder > maxSeqOrder) maxSeqOrder = ev.seqOrder;
    const list = eventsByFrame.get(ev.abs_f);
    if (list) list.push(ev);
    else eventsByFrame.set(ev.abs_f, [ev]);
  }

  let genSeqCounter = maxSeqOrder + 10000;
  let genIdCounter = 1;
  const generatedEvents: TimelineEvent[] = [];
  const preHitOverflowAtkByHitKey = new Map<string, Record<string, number>>();
  const frameSnapshots = new Map<number, Record<string, AllyHpSnapshot>>();

  // 生成イベントを統合した評価用 sim キャッシュ（ヒット評価時のみ遅延再構築）
  let mergedSimForEval: SimulationTimeline = sim;
  let mergedGeneratedCount = 0;
  const getEvalSim = (): SimulationTimeline => {
    if (generatedEvents.length === mergedGeneratedCount) {
      return mergedSimForEval;
    }
    const mergedEvents = [...sortedBaseEvents, ...generatedEvents].sort(compareEventOrder);
    mergedSimForEval = {
      ...sim,
      events: mergedEvents,
    };
    mergedGeneratedCount = generatedEvents.length;
    return mergedSimForEval;
  };

  const getDrainAndLifesteal = (
    st: MutableAllyHpState
  ): {
    totalDrainPctPerSec: number;
    lifestealRate: number;
    drainByMarkerKey: Map<string, number>;
  } => {
    let totalDrain = passiveDrainByUnit.get(st.unitId) ?? 0;
    let lifesteal = passiveLifestealByUnit.get(st.unitId) ?? 0;
    const drainByMarkerKey = new Map<string, number>();

    for (const buff of st.activeBuffs.values()) {
      const dr = buff.modifier.hp_drain_pct_per_sec;
      if (typeof dr === 'number' && dr > 0) {
        totalDrain += dr;
        if (buff.stateMarkerId) {
          const mkKey = `${buff.sourceUnitId}:${buff.stateMarkerId}`;
          drainByMarkerKey.set(mkKey, (drainByMarkerKey.get(mkKey) ?? 0) + dr);
        }
      }
      const ls = buff.modifier.lifesteal_rate;
      if (typeof ls === 'number' && ls > 0) {
        lifesteal += ls;
      }
    }
    return { totalDrainPctPerSec: totalDrain, lifestealRate: lifesteal, drainByMarkerKey };
  };

  const buildOverflowAtkRecord = (st: MutableAllyHpState): Record<string, number> => {
    const out: Record<string, number> = {};
    for (const [modId, acc] of st.overflowAccumulators.entries()) {
      if (acc.atkBonus > 0) {
        out[modId] = roundTo(acc.atkBonus, 4);
      }
    }
    return out;
  };

  const captureFrameSnapshot = (f: number): void => {
    const snap: Record<string, AllyHpSnapshot> = {};
    for (const uid of allyIds) {
      const st = allyHpMap.get(uid)!;
      const { totalDrainPctPerSec, lifestealRate } = getDrainAndLifesteal(st);
      const overflowByMod = buildOverflowAtkRecord(st);
      let overflowAtkTotal = 0;
      for (const v of Object.values(overflowByMod)) overflowAtkTotal += v;

      let markerDrainedHp = 0;
      let drainTriggerStacks = 0;
      let drainTriggerMaxStacks = 0;
      for (const [mkKey, accum] of st.markerDrainAccum.entries()) {
        markerDrainedHp += accum;
        const reg = markerSpecByKey.get(mkKey);
        const maxSt = reg?.marker.hp_drain_trigger?.bearer_stack_modifier?.stack?.max ?? 0;
        if (maxSt > drainTriggerMaxStacks) drainTriggerMaxStacks = maxSt;
        drainTriggerStacks += st.markerDrainStacks.get(mkKey) ?? 0;
      }

      snap[uid] = {
        currentHp: roundTo(st.currentHp, 2),
        maxHp: roundTo(st.maxHp, 2),
        cumulativeHpDrained: roundTo(st.cumulativeHpDrained, 2),
        markerDrainedHp: roundTo(markerDrainedHp, 2),
        overflowHealTotal: roundTo(st.overflowHealTotal, 2),
        overflowHealAtkTotal: roundTo(overflowAtkTotal, 4),
        overflowHealAtkByModifierId: overflowByMod,
        drainPctPerSec: roundTo(totalDrainPctPerSec, 6),
        lifestealRate: roundTo(lifestealRate, 6),
        drainTriggerStacks,
        drainTriggerMaxStacks,
      };
    }
    frameSnapshots.set(f, snap);
  };

  const applyBuffApplyToTracker = (ev: Extract<TimelineEvent, { kind: 'buff_apply' }>): void => {
    const isEnemyDebuff =
      ev.targetScope === 'enemy' ||
      ev.targetScope === 'all_enemies' ||
      ev.targetScope === 'target';
    if (isEnemyDebuff) return;

    const srcRoster = rosterById.get(ev.sourceUnitId);
    const overflowParams = resolveOverflowHealParams(ev.modifier, srcRoster);

    for (const targetUid of ev.targetUnitIds) {
      const st = allyHpMap.get(targetUid);
      if (!st) continue;
      const key = makeBuffStateKey(ev.sourceUnitId, ev.modifier.id, ev.uniqueGroupKey);
      const existing = st.activeBuffs.get(key);
      const maxStacks = ev.modifier.stack?.max ?? 1;
      const addStacks = ev.modifier.stack?.add_stacks ?? 1;
      const nextStacks = existing ? Math.min(maxStacks, existing.stacks + addStacks) : Math.min(maxStacks, addStacks);
      st.activeBuffs.set(key, {
        key,
        sourceUnitId: ev.sourceUnitId,
        modifier: ev.modifier,
        expiresAtF: ev.expiresAtF,
        stateMarkerId: ev.stateMarkerId,
        isMarkerPromoted: ev.isMarkerPromoted,
        isMarkerDrainTrigger: ev.isMarkerDrainTrigger,
        stacks: nextStacks,
      });

      if (ev.isMarkerDrainTrigger && ev.stateMarkerId) {
        const mkKey = `${ev.sourceUnitId}:${ev.stateMarkerId}`;
        st.markerDrainStacks.set(mkKey, nextStacks);
      }

      if (overflowParams) {
        const prevAcc = st.overflowAccumulators.get(ev.modifier.id);
        st.overflowAccumulators.set(ev.modifier.id, {
          sourceUnitId: ev.sourceUnitId,
          modifier: ev.modifier,
          stateMarkerId: ev.stateMarkerId,
          accumulating: true,
          persistsAfterPromote: overflowParams.persistsAfterPromote,
          atkBonus: prevAcc ? prevAcc.atkBonus : 0,
        });
      }
    }
  };

  const applyBuffExpireToTracker = (ev: Extract<TimelineEvent, { kind: 'buff_expire' }>): void => {
    if (ev.isEnemyDebuff) return;
    const st = allyHpMap.get(ev.targetUnitId);
    if (!st) return;
    const key = makeBuffStateKey(ev.sourceUnitId, ev.modifierId, ev.uniqueGroupKey);
    const cur = st.activeBuffs.get(key);
    if (!cur) return;
    if (!ev.force && cur.expiresAtF !== ev.abs_f) return;

    st.activeBuffs.delete(key);

    if (cur.stateMarkerId) {
      const mkKey = `${cur.sourceUnitId}:${cur.stateMarkerId}`;
      if (!cur.isMarkerPromoted && !cur.isMarkerDrainTrigger) {
        // マーカー本体消去：累計自傷カウンタ・P2 スタック・連動溢れ回復 ATK を一括リセット
        const stillHasMarkerBase = Array.from(st.activeBuffs.values()).some(
          (b) =>
            b.sourceUnitId === cur.sourceUnitId &&
            b.stateMarkerId === cur.stateMarkerId &&
            !b.isMarkerPromoted &&
            !b.isMarkerDrainTrigger
        );
        if (!stillHasMarkerBase) {
          st.markerDrainAccum.delete(mkKey);
          st.markerDrainTriggeredSteps.delete(mkKey);
          st.markerDrainStacks.delete(mkKey);
          for (const [modId, acc] of st.overflowAccumulators.entries()) {
            if (
              acc.sourceUnitId === cur.sourceUnitId &&
              acc.stateMarkerId === cur.stateMarkerId
            ) {
              st.overflowAccumulators.delete(modId);
            }
          }
        }
      } else if (cur.isMarkerPromoted) {
        // 昇格バフ終了：通常の溢れ回復変換バフは消去、3枷永続化対象は新規累積を停止しつつ蓄積済み ATK を維持
        const stillHasPromotedCore = Array.from(st.activeBuffs.values()).some(
          (b) =>
            b.sourceUnitId === cur.sourceUnitId &&
            b.stateMarkerId === cur.stateMarkerId &&
            b.isMarkerPromoted &&
            b.modifier.overflow_heal_to_atk_ratio === undefined &&
            b.modifier.overflow_heal_to_atk_ratios_by_level === undefined
        );
        if (!stillHasPromotedCore) {
          for (const [modId, acc] of st.overflowAccumulators.entries()) {
            if (
              acc.sourceUnitId === cur.sourceUnitId &&
              acc.stateMarkerId === cur.stateMarkerId
            ) {
              if (acc.persistsAfterPromote) {
                acc.accumulating = false;
              } else {
                st.overflowAccumulators.delete(modId);
              }
            }
          }
        }
      }
    } else if (st.overflowAccumulators.has(cur.modifier.id)) {
      st.overflowAccumulators.delete(cur.modifier.id);
    }
  };

  // フレームループ（0F 〜 timeLimitF）
  const maxFrame = Math.max(0, sim.timeLimitF);
  for (let f = 0; f <= maxFrame; f += 1) {
    // 1. f >= 1: 直前区間 [f-1, f] の 15fps 自傷 HP 消費を解決（f に失効するバフの最終 1F を正確に含めるため buff_expire 前に処理）
    if (f >= 1) {
      for (const uid of allyIds) {
        const st = allyHpMap.get(uid)!;
        const { totalDrainPctPerSec, drainByMarkerKey } = getDrainAndLifesteal(st);
        if (totalDrainPctPerSec <= 0) continue;

        const rawDrain = st.maxHp * (totalDrainPctPerSec / fps);
        const actualDrain = Math.max(0, Math.min(rawDrain, st.currentHp - 1));
        if (actualDrain <= 0) continue;

        st.currentHp = Math.max(1, st.currentHp - actualDrain);
        st.cumulativeHpDrained += actualDrain;

        // 状態マーカーの累計 HP 消費しきい値トリガー（15fps 端数繰越を保持）
        for (const [mkKey, mkDrainPct] of drainByMarkerKey.entries()) {
          const reg = markerSpecByKey.get(mkKey);
          const trigger = reg?.marker.hp_drain_trigger;
          if (!reg || !trigger) continue;
          if (!checkRequires(trigger.requires, reg.rosterEntry).satisfied) continue;

          const share = totalDrainPctPerSec > 0 ? mkDrainPct / totalDrainPctPerSec : 0;
          const markerDrain = actualDrain * share;
          const prevAccum = st.markerDrainAccum.get(mkKey) ?? 0;
          const nextAccum = prevAccum + markerDrain;
          st.markerDrainAccum.set(mkKey, nextAccum);

          const prevSteps = st.markerDrainTriggeredSteps.get(mkKey) ?? 0;
          const nextSteps = Math.floor((nextAccum + THRESHOLD_EPSILON) / trigger.threshold_hp);
          const deltaSteps = nextSteps - prevSteps;
          if (deltaSteps > 0) {
            st.markerDrainTriggeredSteps.set(mkKey, nextSteps);
            if (!skipGeneratedEvents && trigger.caster_energy_gain > 0) {
              const egEvent: TimelineEvent = {
                id: `hp_drain_eg_${genIdCounter++}`,
                kind: 'energy_gain',
                sourceUnitId: reg.ownerUnitId,
                sourceType: 'convict',
                targetUnitIds: [reg.ownerUnitId],
                amount: trigger.caster_energy_gain * deltaSteps,
                label: reg.marker.label,
                abs_f: f,
                sub_f: 0,
                priority: 15,
                seqOrder: genSeqCounter++,
              };
              generatedEvents.push(egEvent);
            }
            if (!skipGeneratedEvents && trigger.bearer_stack_modifier) {
              const stackMod = trigger.bearer_stack_modifier;
              if (checkRequires(stackMod.requires, reg.rosterEntry).satisfied) {
                for (let stepIdx = 0; stepIdx < deltaSteps; stepIdx += 1) {
                  const buffEv: Extract<TimelineEvent, { kind: 'buff_apply' }> = {
                    id: `hp_drain_buff_${genIdCounter++}`,
                    kind: 'buff_apply',
                    sourceUnitId: reg.ownerUnitId,
                    sourceType: stackMod.source_type ?? 'convict',
                    targetScope: 'ally',
                    targetUnitIds: [uid],
                    modifier: stackMod,
                    expiresAtF: null,
                    stateMarkerId: reg.marker.id,
                    isMarkerPromoted: false,
                    isMarkerDrainTrigger: true,
                    abs_f: f,
                    sub_f: 0,
                    priority: 15,
                    seqOrder: genSeqCounter++,
                  };
                  generatedEvents.push(buffEv);
                  applyBuffApplyToTracker(buffEv);
                }
              }
            }
          }
        }
      }
    }

    // 2. フレーム f のイベントを厳密順序で処理（バフ付与／失効、ダメージヒット時の吸血＆溢れ回復→ATK変換）
    const frameEvs = eventsByFrame.get(f);
    if (frameEvs && frameEvs.length > 0) {
      let cachedHitSnapKey = '';
      let cachedHitSnap: BattleSnapshot | null = null;
      let cachedHitSnapGenCount = -1;

      for (const ev of frameEvs) {
        if (ev.kind === 'buff_apply') {
          applyBuffApplyToTracker(ev);
        } else if (ev.kind === 'buff_expire') {
          applyBuffExpireToTracker(ev);
        } else if (ev.kind === 'effect_hit' && ev.effect.type === 'dmg') {
          const attackerHp = allyHpMap.get(ev.actor);
          if (!attackerHp) continue;

          const { lifestealRate } = getDrainAndLifesteal(attackerHp);

          for (const targetEnemyId of ev.targetEnemyIds) {
            const hitKey = `${ev.id}::${targetEnemyId}`;
            const preHitOverflow = buildOverflowAtkRecord(attackerHp);
            // 空オブジェクトでも必ず記録し、同一フレーム終了時点の post-hit スナップショットが Hit 1 自身へ逆流するのを防ぐ
            preHitOverflowAtkByHitKey.set(hitKey, preHitOverflow);

            if (lifestealRate <= 0) continue;

            const evalSim = getEvalSim();
            const snapKey = `${ev.abs_f}:${ev.sub_f}:${ev.priority}`;
            if (
              !cachedHitSnap ||
              cachedHitSnapKey !== snapKey ||
              cachedHitSnapGenCount !== mergedGeneratedCount
            ) {
              cachedHitSnap = getStateAt(evalSim, ev.abs_f, ev.sub_f, {
                maxPriority: ev.priority,
                locale,
              });
              cachedHitSnapKey = snapKey;
              cachedHitSnapGenCount = mergedGeneratedCount;
            }
            const enemySnap = cachedHitSnap.enemies[targetEnemyId];
            if (!enemySnap || !enemySnap.appeared || !enemySnap.targetable || enemySnap.defeated) {
              continue;
            }

            const bd = evaluateDamageBreakdown(
              cachedHitSnap,
              dataset.rules,
              dataset,
              ev.actor,
              ev.actionId,
              targetEnemyId,
              {
                seq: ev.seq,
                damageTagsOverride: ev.effect.damage_tags,
                defenseKindOverride: ev.effect.defense_kind,
                baseMultiplierOverride: ev.effect.mult,
                locale,
                enemyDefOverride: options?.enemyDefOverride,
                enemyMdfOverride: options?.enemyMdfOverride,
                includeCrimebrandSlotStats: includeSlotStats,
                critMode,
                ...(ev.effect.can_crit !== undefined ? { canCritOverride: ev.effect.can_crit } : {}),
                ...(ev.effect.guaranteed_crit !== undefined
                  ? { guaranteedCritOverride: ev.effect.guaranteed_crit }
                  : {}),
                critModeSpecOverride: ev.effect.crit_mode,
                overflowHealAtkOverrides: preHitOverflow,
                skipDependencies: true,
                skipVerification: true,
              }
            );

            const hitActualDamage = bd.estimatedDamage ?? 0;
            if (hitActualDamage <= 0) continue;

            const healAmount = hitActualDamage * lifestealRate;
            const overflowHeal = Math.max(0, attackerHp.currentHp + healAmount - attackerHp.maxHp);
            attackerHp.currentHp = Math.min(attackerHp.maxHp, attackerHp.currentHp + healAmount);
            attackerHp.overflowHealTotal += overflowHeal;

            if (overflowHeal > 0 && attackerHp.overflowAccumulators.size > 0) {
              for (const acc of attackerHp.overflowAccumulators.values()) {
                if (!acc.accumulating) continue;
                const srcRoster = rosterById.get(acc.sourceUnitId);
                const params = resolveOverflowHealParams(acc.modifier, srcRoster);
                if (!params || params.ratio <= 0) continue;

                let capAtk = Number.POSITIVE_INFINITY;
                if (params.capCasterAtkRatio !== null) {
                  const casterStats = resolveUnitCombatStats(
                    acc.sourceUnitId,
                    cachedHitSnap,
                    dataset,
                    includeSlotStats
                  );
                  const casterCurrentAtk = casterStats?.effectiveAtk ?? 0;
                  capAtk = Math.max(0, casterCurrentAtk * params.capCasterAtkRatio);
                }
                acc.atkBonus = Math.min(capAtk, acc.atkBonus + overflowHeal * params.ratio);
              }
            }
          }
        }
      }
    }

    // 3. 当フレーム終了時点のスナップショットを記録
    captureFrameSnapshot(f);
  }

  return {
    generatedEvents,
    preHitOverflowAtkByHitKey,
    frameSnapshots,
  };
}
