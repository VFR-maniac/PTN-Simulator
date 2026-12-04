// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import {
  resolveActionCostResource,
  usesStandardEnergy,
  type ActionSpec,
  type ChartFile,
  type Convict,
  type CostResource,
  type GameDataset,
  type RosterEntry,
  type RosterFile,
  type Stage,
} from '../schema/index.ts';
import type { SimulationTimeline, TimelineEvent } from './timeline.ts';

// 局長 EG・限界突破共有プール定数
export const DEFAULT_CHIEF_INITIAL_ENERGY = 3;
export const DEFAULT_CHIEF_MAX_ENERGY = 5;
export const OVERLIMIT_CHIEF_MAX_ENERGY = 10;
export const OVERLIMIT_GAUGE_PER_EG = 100;
export const DEFAULT_OVERLIMIT_SPEND_EG = 3;
export const CORE_BREAK_CHIEF_ENERGY_REWARD = 1;

// コンビクト 4 枷開幕通常エネルギーボーナス（収録の通常 EG 消費 4 体共通 +18）
const SHACKLE4_INITIAL_ENERGY_BONUS = 18;
const S4_ENERGY_BONUS_CONVICT_IDS = new Set(['requiem', 'yao', 'jichuan', 'falulu']);

// 刻印の開幕エネルギー加算値（data/master/crimebrands.yaml 正本カタログ準拠）
// 希望(hope): +5 / 回廊響音(corridor_echo): +8（通常 EG 消費キャラ usesStandardEnergy のみ適用）
const OPENING_ENERGY_CRIMEBRAND_BONUS: Readonly<Record<string, number>> = {
  hope: 5,
  corridor_echo: 8,
};

// シーリン【書籍】周期回復・上限仕様（開幕 2 層、上限 2 / 1 枷 3、周期 450F / 4 枷 375F）
const CELINE_INITIAL_TOME_STACKS = 2;
const CELINE_BASE_MAX_TOME_STACKS = 2;
const CELINE_S1_MAX_TOME_STACKS = 3;
const CELINE_BASE_TOME_INTERVAL_F = 450;
const CELINE_S4_TOME_INTERVAL_F = 375;

// ファルル狂熱フォーカス起爆時の固有エネルギー回復量
const FALULU_FRENZY_FOCUS_ENERGY_GAIN = 2;

export type ActionViolationKind = 'max_uses_exceeded' | 'cooldown_violation';

export interface ActionResourceViolation {
  kind: ActionViolationKind;
  commandId: string;
  actor: string;
  actionId: string;
  abs_f: number;
  sub_f: number;
  usedCount?: number;
  maxUses?: number;
  elapsedF?: number;
  cooldownF?: number;
  remainingCooldownF?: number;
  previousUseF?: number;
}

export interface ResourceShortfallRecord {
  kind: 'chief_energy' | 'unit_resource';
  commandId: string;
  actor: string;
  actionId: string;
  abs_f: number;
  sub_f: number;
  resource: CostResource;
  required: number;
  available: number;
  deficit: number;
}

export interface TrackedActionRecord {
  actor: string;
  actionId: string;
  category: ActionSpec['category'];
  maxUses: number | null;
  cooldownF: number;
  useFrames: number[];
}

export interface ActionUsageSnapshot {
  actionId: string;
  category: ActionSpec['category'];
  usedCount: number;
  maxUses: number | null;
  remainingUses: number | null;
  isMaxUsesExceeded: boolean;
  cooldownF: number;
  lastUsedAtF: number | null;
  remainingCooldownF: number;
  isOnCooldown: boolean;
}

export interface UnitResourceFrameData {
  unitId: string;
  resource: CostResource;
  current: number;
  max: number;
  initialValue: number;
  energyRegenMultiplier: number;
  overlimitGainPerSec: number;
  overlimitGainedCumulative: number;
  actions: ActionUsageSnapshot[];
  hasShortfallUpToFrame: boolean;
  hasViolationUpToFrame: boolean;
}

export interface ResourceFrameSnapshot {
  frame: number;
  fps: number;
  equippedPotestasId: string;
  isOverlimitEquipped: boolean;
  chiefEnergy: number;
  chiefMaxEnergy: number;
  chiefOverlimitGauge: number;
  chiefOverlimitPausedByCap: boolean;
  chiefOverlimitTotalGained: number;
  chiefOverlimitConversions: number;
  perUnitOverlimitGained: Record<string, number>;
  units: Record<string, UnitResourceFrameData>;
  chiefHasShortfallUpToFrame: boolean;
}

interface CompactResourceFrame {
  frame: number;
  chiefEnergy: number;
  chiefOverlimitGauge: number;
  chiefOverlimitPausedByCap: boolean;
  chiefOverlimitTotalGained: number;
  chiefOverlimitConversions: number;
  perUnitOverlimitGained: Record<string, number>;
  unitValues: Record<string, number>;
}

interface UnitResourceMeta {
  unitId: string;
  resource: CostResource;
  max: number;
  initialValue: number;
  energyRegenMultiplier: number;
  overlimitGainPerSec: number;
  markPeriodicIntervalF: number | null;
  usesStandardEg: boolean;
}

export interface ResourceAnalysisResult {
  fps: number;
  maxFrame: number;
  equippedPotestasId: string;
  isOverlimitEquipped: boolean;
  chiefInitialEnergy: number;
  chiefMaxEnergy: number;
  actionViolations: ActionResourceViolation[];
  resourceShortfalls: ResourceShortfallRecord[];
  perUnitOverlimitGained: Record<string, number>;
  trackedActions: TrackedActionRecord[];
  unitOrder: string[];
  /** 内部フレーム配列（直接参照せず getResourceSnapshotAt 経由で利用する） */
  readonly _frames: CompactResourceFrame[];
  readonly _unitMeta: Record<string, UnitResourceMeta>;
}

export type ResourceMasterData = Pick<
  GameDataset,
  'convicts' | 'crimebrands' | 'chiefPotestas' | 'modules' | 'rules'
>;

function roundResource(value: number): number {
  return Math.round(value * 10000) / 10000;
}

function resolveActionMaxUses(action: ActionSpec | undefined): number | null {
  if (!action) return null;
  if (action.max_uses !== undefined) {
    return action.max_uses;
  }
  if (action.uses_per_battle !== undefined) {
    return action.uses_per_battle;
  }
  return null;
}

function resolveActionCooldownF(
  action: ActionSpec | undefined,
  chiefPotCooldownF?: number
): number {
  if (action?.cooldown_f !== undefined) {
    return action.cooldown_f;
  }
  if (chiefPotCooldownF !== undefined && chiefPotCooldownF > 0) {
    return chiefPotCooldownF;
  }
  return 0;
}

// 編成キャラの実効エネルギー回復速度倍率を算出する（基礎 1.0 + 刻印 slot_stats + キャラ固有ボーナス）
function computeUnitEnergyRegenMultiplier(
  convict: Convict | undefined,
  entry: RosterEntry,
  master: ResourceMasterData
): number {
  let bonus = 0;

  // 刻印部位ステータス（slot_stats）の energy_regen 加算
  for (const cbId of entry.crimebrands) {
    const cb = master.crimebrands[cbId];
    if (!cb?.slot_stats) continue;
    for (const slotKey of ['1', '2', '3'] as const) {
      const slotStat = cb.slot_stats[slotKey];
      if (slotStat && slotStat.stat === 'energy_regen') {
        bonus += slotStat.value;
      }
    }
  }

  // 霽川固有：深化エネ回復速度 +10%、2 枷エネ回復速度 +10%
  if (convict?.id === 'jichuan') {
    bonus += 0.10;
    if (entry.shackle >= 2) {
      bonus += 0.10;
    }
  }

  return Math.max(0, 1 + bonus);
}

// キャラ別リソースの初期値・上限・回復パラメータを解決する
function buildUnitResourceMeta(
  entry: RosterEntry,
  convict: Convict | undefined,
  master: ResourceMasterData
): UnitResourceMeta {
  const resource: CostResource = convict?.ult_resource ?? 'energy';
  const usesStandardEg = usesStandardEnergy(convict);
  const energyRegenMultiplier = computeUnitEnergyRegenMultiplier(convict, entry, master);
  const overlimitGainPerSec = convict?.overlimit_gain_per_sec ?? 0;

  if (usesStandardEg) {
    const max = convict?.max_energy ?? convict?.base_stats_lv90?.max_energy ?? 30;
    let initial = convict?.initial_energy ?? 0;

    // 4 枷開幕 +18 ボーナス（収録 4 体およびカスタム標準 EG コンビクトへ整合適用）
    if (
      entry.shackle >= 4 &&
      (S4_ENERGY_BONUS_CONVICT_IDS.has(entry.convict_id) || convict?.initial_energy === undefined)
    ) {
      initial += SHACKLE4_INITIAL_ENERGY_BONUS;
    }

    // 開幕エネルギー系刻印ボーナス（通常 EG 消費キャラのみ適用）
    for (const cbId of entry.crimebrands) {
      const cbBonus = OPENING_ENERGY_CRIMEBRAND_BONUS[cbId];
      if (cbBonus !== undefined) {
        initial += cbBonus;
      }
    }

    const clampedInit = max > 0 ? Math.min(max, Math.max(0, initial)) : Math.max(0, initial);
    return {
      unitId: entry.convict_id,
      resource: 'energy',
      max,
      initialValue: clampedInit,
      energyRegenMultiplier,
      overlimitGainPerSec,
      markPeriodicIntervalF: null,
      usesStandardEg: true,
    };
  }

  if (resource === 'inspiration') {
    const max = convict?.max_energy ?? convict?.base_stats_lv90?.max_energy ?? 60;
    let initial = convict?.initial_energy ?? 0;
    if (entry.ecb_level > 0) {
      const ecbMap = convict?.ecb?.effects_by_level?.[String(entry.ecb_level)];
      const ecbInit = ecbMap?.initial_inspiration;
      if (typeof ecbInit === 'number' && Number.isFinite(ecbInit)) {
        initial += ecbInit;
      }
    }
    return {
      unitId: entry.convict_id,
      resource: 'inspiration',
      max,
      initialValue: max > 0 ? Math.min(max, Math.max(0, initial)) : Math.max(0, initial),
      energyRegenMultiplier,
      overlimitGainPerSec,
      markPeriodicIntervalF: null,
      usesStandardEg: false,
    };
  }

  if (resource === 'mark') {
    const isCeline = entry.convict_id === 'celine';
    const max = isCeline
      ? entry.shackle >= 1
        ? CELINE_S1_MAX_TOME_STACKS
        : CELINE_BASE_MAX_TOME_STACKS
      : (convict?.max_energy ?? 3);
    const initial = isCeline
      ? Math.min(max, CELINE_INITIAL_TOME_STACKS)
      : Math.min(max, convict?.initial_energy ?? 0);
    const intervalF = isCeline
      ? entry.shackle >= 4
        ? CELINE_S4_TOME_INTERVAL_F
        : CELINE_BASE_TOME_INTERVAL_F
      : null;
    return {
      unitId: entry.convict_id,
      resource: 'mark',
      max,
      initialValue: initial,
      energyRegenMultiplier,
      overlimitGainPerSec,
      markPeriodicIntervalF: intervalF,
      usesStandardEg: false,
    };
  }

  // m_value / chief_energy / none: 安全な残量スロットのみ保持し通常 EG 誤加算を防止
  const max = convict?.max_energy ?? convict?.base_stats_lv90?.max_energy ?? 0;
  const initial = convict?.initial_energy ?? 0;
  return {
    unitId: entry.convict_id,
    resource,
    max,
    initialValue: max > 0 ? Math.min(max, Math.max(0, initial)) : Math.max(0, initial),
    energyRegenMultiplier,
    overlimitGainPerSec,
    markPeriodicIntervalF: null,
    usesStandardEg: false,
  };
}

// 専属必殺の使用回数・CT、局長 EG＆限界突破共有プール、キャラ別リソース収支を 15fps で純粋解析する
export function analyzeBattleResources(
  timeline: SimulationTimeline,
  chartArg?: ChartFile,
  rosterArg?: RosterFile,
  masterArg?: ResourceMasterData,
  stageArg?: Stage
): ResourceAnalysisResult {
  const chart = chartArg ?? timeline.chart;
  const roster = rosterArg ?? timeline.roster;
  const master = masterArg ?? timeline.dataset;
  const stage = stageArg ?? timeline.stage;
  const fps = Math.max(1, timeline.fps || master.rules.fps || 15);

  const equippedPotestasId =
    roster.chief_potestas ?? Object.keys(master.chiefPotestas)[0] ?? 'empower';
  const isOverlimitEquipped = equippedPotestasId === 'overlimit';
  const chiefMaxEnergy = isOverlimitEquipped
    ? OVERLIMIT_CHIEF_MAX_ENERGY
    : DEFAULT_CHIEF_MAX_ENERGY;
  const rawChiefInitial = stage.initial_chief_energy ?? DEFAULT_CHIEF_INITIAL_ENERGY;
  const chiefInitialEnergy = Math.max(0, Math.min(chiefMaxEnergy, rawChiefInitial));

  // スキップされたコマンド（専属未開放や action.requires 未達で不発のもの）は回数・消費対象外にする
  const skippedCommandIds = new Set<string>();
  for (const sk of timeline.skippedSteps) {
    if (sk.seq === undefined) {
      skippedCommandIds.add(sk.commandId);
    }
  }

  // 最大フレーム決定（タイムライン制限時間・全イベント・全コマンドを網羅）
  let maxFrame = Math.max(0, stage.time_limit_f);
  for (const ev of timeline.events) {
    if (ev.abs_f > maxFrame) maxFrame = ev.abs_f;
  }
  for (const cmd of chart.commands) {
    if (cmd.input_f > maxFrame) maxFrame = cmd.input_f;
  }

  // 編成ユニットごとのリソースメタ初期化
  const unitOrder: string[] = [];
  const unitMeta: Record<string, UnitResourceMeta> = {};
  const rosterById = new Map<string, RosterEntry>();
  const unitValues: Record<string, number> = {};
  const perUnitOverlimitGained: Record<string, number> = {};

  for (const entry of roster.entries) {
    const uid = entry.convict_id;
    rosterById.set(uid, entry);
    unitOrder.push(uid);
    const convict = master.convicts[uid];
    const meta = buildUnitResourceMeta(entry, convict, master);
    unitMeta[uid] = meta;
    unitValues[uid] = meta.initialValue;
    perUnitOverlimitGained[uid] = 0;
  }

  // 追跡対象の回数・CT 付きアクションを事前登録（HUD で未使用時も残回数を表示できるようにする）
  const trackedActionsMap = new Map<string, TrackedActionRecord>();
  for (const entry of roster.entries) {
    const convict = master.convicts[entry.convict_id];
    if (!convict) continue;
    for (const act of convict.actions) {
      const maxUses = resolveActionMaxUses(act);
      const cooldownF = resolveActionCooldownF(act);
      if (maxUses !== null || cooldownF > 0) {
        const key = `${entry.convict_id}:${act.id}`;
        trackedActionsMap.set(key, {
          actor: entry.convict_id,
          actionId: act.id,
          category: act.category,
          maxUses,
          cooldownF,
          useFrames: [],
        });
      }
    }
  }

  // イベントを abs_f ごとにグルーピング（timeline.events は既に厳密ソート済み）
  const eventsByFrame = new Map<number, TimelineEvent[]>();
  for (const ev of timeline.events) {
    if (ev.abs_f < 0) continue;
    let list = eventsByFrame.get(ev.abs_f);
    if (!list) {
      list = [];
      eventsByFrame.set(ev.abs_f, list);
    }
    list.push(ev);
  }

  // 周期エネルギー回復ティック（例: req_ult2 の 45F ごと +1 × 4 回）の予約キュー
  const scheduledPeriodicEnergy = new Map<number, Array<{ unitId: string; amount: number }>>();
  const scheduleEnergyTick = (targetFrame: number, unitId: string, amount: number): void => {
    if (targetFrame < 0 || targetFrame > maxFrame || amount === 0) return;
    let list = scheduledPeriodicEnergy.get(targetFrame);
    if (!list) {
      list = [];
      scheduledPeriodicEnergy.set(targetFrame, list);
    }
    list.push({ unitId, amount });
  };

  const addStandardEnergy = (unitId: string, amount: number): void => {
    const meta = unitMeta[unitId];
    if (!meta || !meta.usesStandardEg || amount === 0) return;
    const prev = unitValues[unitId] ?? 0;
    const next = prev + amount;
    unitValues[unitId] = meta.max > 0 ? Math.min(meta.max, Math.max(0, next)) : Math.max(0, next);
  };

  const actionViolations: ActionResourceViolation[] = [];
  const resourceShortfalls: ResourceShortfallRecord[] = [];
  const frames: CompactResourceFrame[] = new Array(maxFrame + 1);

  let chiefEnergy = chiefInitialEnergy;
  let chiefOverlimitGauge = 0;
  let chiefOverlimitTotalGained = 0;
  let chiefOverlimitConversions = 0;

  // アクション使用回数・CT 追跡用カウンタ
  const actionUseCounts = new Map<string, number>();
  const actionLastUsedF = new Map<string, number>();

  for (let f = 0; f <= maxFrame; f += 1) {
    // 1. フレーム進行に伴う自然回復・周期回復・限界突破共有プール蓄積（f >= 1）
    if (f >= 1) {
      // (a) キャラ別自然回復・書籍周期回復
      for (const uid of unitOrder) {
        const meta = unitMeta[uid]!;
        if (meta.usesStandardEg) {
          addStandardEnergy(uid, (1 / fps) * meta.energyRegenMultiplier);
        } else if (
          meta.resource === 'mark' &&
          meta.markPeriodicIntervalF !== null &&
          meta.markPeriodicIntervalF > 0 &&
          f % meta.markPeriodicIntervalF === 0
        ) {
          const prev = unitValues[uid] ?? 0;
          unitValues[uid] = Math.min(meta.max, prev + 1);
        }
      }

      // (b) 局長『限界突破』装備時：編成全員の限界突破値を単一共有プールへ加算し 100 点ごとに局長 EG +1
      if (isOverlimitEquipped) {
        let framePoolGain = 0;
        for (const uid of unitOrder) {
          const meta = unitMeta[uid]!;
          if (meta.overlimitGainPerSec <= 0) continue;
          const delta = (meta.overlimitGainPerSec * meta.energyRegenMultiplier) / fps;
          perUnitOverlimitGained[uid] = (perUnitOverlimitGained[uid] ?? 0) + delta;
          chiefOverlimitTotalGained += delta;
          framePoolGain += delta;
        }
        // 局長 EG が上限（10）満タンの間は変換停止（ゲージ進行も停止し、消費後に空きができてから再開）
        if (framePoolGain > 0 && chiefEnergy < chiefMaxEnergy) {
          chiefOverlimitGauge += framePoolGain;
          while (chiefOverlimitGauge >= OVERLIMIT_GAUGE_PER_EG && chiefEnergy < chiefMaxEnergy) {
            chiefOverlimitGauge -= OVERLIMIT_GAUGE_PER_EG;
            chiefEnergy = Math.min(chiefMaxEnergy, chiefEnergy + 1);
            chiefOverlimitConversions += 1;
          }
          // 上限到達時の余剰ゲージは変換停止状態でキャップ
          if (chiefEnergy >= chiefMaxEnergy) {
            chiefOverlimitGauge = Math.min(OVERLIMIT_GAUGE_PER_EG - 0.0001, chiefOverlimitGauge);
          }
        }
      }
    }

    // 2. このフレームに予定されていた周期エネルギー回復ティックを反映
    const periodicTicks = scheduledPeriodicEnergy.get(f);
    if (periodicTicks) {
      for (const tick of periodicTicks) {
        addStandardEnergy(tick.unitId, tick.amount);
      }
    }

    // 3. このフレームのタイムラインイベントを厳密ソート順に処理
    const frameEvents = eventsByFrame.get(f);
    if (frameEvents) {
      for (const ev of frameEvents) {
        if (ev.kind === 'command_input') {
          const cmd = ev.command;
          if (cmd.action_id === 'move' || skippedCommandIds.has(cmd.id)) {
            continue;
          }

          if (cmd.actor === 'chief') {
            const chiefPot = master.chiefPotestas[cmd.action_id];
            const action = chiefPot?.action;
            const trackKey = `chief:${cmd.action_id}`;

            // 局長権能の回数・CT チェック（定義がある場合のみ）
            const maxUses = resolveActionMaxUses(action);
            const cooldownF = resolveActionCooldownF(action, chiefPot?.cooldown_f);
            if (maxUses !== null || cooldownF > 0) {
              const prevUses = actionUseCounts.get(trackKey) ?? 0;
              const nextUses = prevUses + 1;
              const prevF = actionLastUsedF.get(trackKey);
              if (maxUses !== null && nextUses > maxUses) {
                actionViolations.push({
                  kind: 'max_uses_exceeded',
                  commandId: cmd.id,
                  actor: 'chief',
                  actionId: cmd.action_id,
                  abs_f: cmd.input_f,
                  sub_f: cmd.sub_f,
                  usedCount: nextUses,
                  maxUses,
                });
              }
              if (cooldownF > 0 && prevF !== undefined && cmd.input_f - prevF < cooldownF) {
                const elapsedF = cmd.input_f - prevF;
                actionViolations.push({
                  kind: 'cooldown_violation',
                  commandId: cmd.id,
                  actor: 'chief',
                  actionId: cmd.action_id,
                  abs_f: cmd.input_f,
                  sub_f: cmd.sub_f,
                  elapsedF,
                  cooldownF,
                  remainingCooldownF: cooldownF - elapsedF,
                  previousUseF: prevF,
                });
              }
              actionUseCounts.set(trackKey, nextUses);
              actionLastUsedF.set(trackKey, cmd.input_f);
              let rec = trackedActionsMap.get(trackKey);
              if (!rec) {
                rec = {
                  actor: 'chief',
                  actionId: cmd.action_id,
                  category: action?.category ?? 'ult',
                  maxUses,
                  cooldownF,
                  useFrames: [],
                };
                trackedActionsMap.set(trackKey, rec);
              }
              rec.useFrames.push(cmd.input_f);
            }

            // 局長 EG 消費
            const spendEg =
              cmd.action_id === 'overlimit'
                ? Math.max(
                    1,
                    Math.min(
                      OVERLIMIT_CHIEF_MAX_ENERGY,
                      Math.round(
                        cmd.potestas_spend_eg ?? chiefPot?.energy_cost ?? DEFAULT_OVERLIMIT_SPEND_EG
                      )
                    )
                  )
                : (chiefPot?.energy_cost ?? action?.energy_cost ?? 0);

            if (spendEg > 0) {
              if (chiefEnergy + 1e-6 < spendEg) {
                resourceShortfalls.push({
                  kind: 'chief_energy',
                  commandId: cmd.id,
                  actor: 'chief',
                  actionId: cmd.action_id,
                  abs_f: cmd.input_f,
                  sub_f: cmd.sub_f,
                  resource: 'chief_energy',
                  required: spendEg,
                  available: roundResource(chiefEnergy),
                  deficit: roundResource(spendEg - chiefEnergy),
                });
              }
              chiefEnergy = Math.max(0, chiefEnergy - spendEg);
            }
            continue;
          }

          // 味方コンビクトのコマンド処理
          const convict = master.convicts[cmd.actor];
          const action = convict?.actions.find((a) => a.id === cmd.action_id);
          if (!action) continue;

          // (1) 回数上限・クールタイムチェック
          const maxUses = resolveActionMaxUses(action);
          const cooldownF = resolveActionCooldownF(action);
          if (maxUses !== null || cooldownF > 0) {
            const trackKey = `${cmd.actor}:${cmd.action_id}`;
            const prevUses = actionUseCounts.get(trackKey) ?? 0;
            const nextUses = prevUses + 1;
            const prevF = actionLastUsedF.get(trackKey);

            if (maxUses !== null && nextUses > maxUses) {
              actionViolations.push({
                kind: 'max_uses_exceeded',
                commandId: cmd.id,
                actor: cmd.actor,
                actionId: cmd.action_id,
                abs_f: cmd.input_f,
                sub_f: cmd.sub_f,
                usedCount: nextUses,
                maxUses,
              });
            }
            if (cooldownF > 0 && prevF !== undefined && cmd.input_f - prevF < cooldownF) {
              const elapsedF = cmd.input_f - prevF;
              actionViolations.push({
                kind: 'cooldown_violation',
                commandId: cmd.id,
                actor: cmd.actor,
                actionId: cmd.action_id,
                abs_f: cmd.input_f,
                sub_f: cmd.sub_f,
                elapsedF,
                cooldownF,
                remainingCooldownF: cooldownF - elapsedF,
                previousUseF: prevF,
              });
            }

            actionUseCounts.set(trackKey, nextUses);
            actionLastUsedF.set(trackKey, cmd.input_f);
            let rec = trackedActionsMap.get(trackKey);
            if (!rec) {
              rec = {
                actor: cmd.actor,
                actionId: cmd.action_id,
                category: action.category,
                maxUses,
                cooldownF,
                useFrames: [],
              };
              trackedActionsMap.set(trackKey, rec);
            }
            rec.useFrames.push(cmd.input_f);
          }

          // (2) 消費リソース処理
          const costResource = resolveActionCostResource(action, convict);
          const cost = action.energy_cost ?? 0;
          if (cost > 0 && costResource !== 'none') {
            if (costResource === 'chief_energy') {
              if (chiefEnergy + 1e-6 < cost) {
                resourceShortfalls.push({
                  kind: 'chief_energy',
                  commandId: cmd.id,
                  actor: cmd.actor,
                  actionId: cmd.action_id,
                  abs_f: cmd.input_f,
                  sub_f: cmd.sub_f,
                  resource: 'chief_energy',
                  required: cost,
                  available: roundResource(chiefEnergy),
                  deficit: roundResource(cost - chiefEnergy),
                });
              }
              chiefEnergy = Math.max(0, chiefEnergy - cost);
            } else {
              const avail = unitValues[cmd.actor] ?? 0;
              if (avail + 1e-6 < cost) {
                resourceShortfalls.push({
                  kind: 'unit_resource',
                  commandId: cmd.id,
                  actor: cmd.actor,
                  actionId: cmd.action_id,
                  abs_f: cmd.input_f,
                  sub_f: cmd.sub_f,
                  resource: costResource,
                  required: cost,
                  available: roundResource(avail),
                  deficit: roundResource(cost - avail),
                });
              }
              unitValues[cmd.actor] = Math.max(0, avail - cost);
            }
          }

          // 曜『災祭』固有仕様：味方飲み込み直後に自身のエネルギーを満タンへ回復し『堕日』へ切替
          if (cmd.actor === 'yao' && cmd.action_id === 'yao_ult_calamity') {
            const yaoMeta = unitMeta.yao;
            if (yaoMeta && yaoMeta.usesStandardEg && yaoMeta.max > 0) {
              unitValues.yao = yaoMeta.max;
            }
          }
          continue;
        }

        if (ev.kind === 'core_break_start') {
          // コア破壊報酬：局長 EG +1（上限キャップ）
          chiefEnergy = Math.min(chiefMaxEnergy, chiefEnergy + CORE_BREAK_CHIEF_ENERGY_REWARD);
          continue;
        }

        if (ev.kind === 'energy_gain') {
          // 刻印イベント起動トリガー由来エネルギー回復（通常 EG 消費味方のみ加算）
          for (const targetUid of ev.targetUnitIds) {
            addStandardEnergy(targetUid, ev.amount);
          }
          continue;
        }

        if (ev.kind === 'effect_hit') {
          // ファルル狂熱フォーカス起爆時の固有エネルギー回復（+2）
          if (
            ev.actor === 'falulu' &&
            ev.actionId === 'fal_ecb' &&
            ev.effect.type === 'dmg'
          ) {
            addStandardEnergy('falulu', FALULU_FRENZY_FOCUS_ENERGY_GAIN);
          }

          if (ev.effect.type === 'energy') {
            const eff = ev.effect;
            if (ev.lockedPos) {
              // 能力付与など座標ロック型局長権能：空振り（missed）時は非加算、着弾／誤爆時は実着弾味方へ加算
              if (ev.potestasOutcome !== 'missed' && ev.resolvedAllyId) {
                const targetMeta = unitMeta[ev.resolvedAllyId];
                const mult = eff.scales_with_regen && targetMeta ? targetMeta.energyRegenMultiplier : 1;
                addStandardEnergy(ev.resolvedAllyId, eff.amount * mult);
              }
            } else {
              let targetIds: string[];
              if (eff.target === 'self') {
                targetIds = ev.actor === 'chief' ? [] : [ev.actor];
              } else if (eff.target === 'target_ally') {
                targetIds =
                  ev.targetUnit && rosterById.has(ev.targetUnit) ? [ev.targetUnit] : [];
              } else {
                targetIds = [...unitOrder];
              }

              for (const targetUid of targetIds) {
                const targetMeta = unitMeta[targetUid];
                if (!targetMeta || !targetMeta.usesStandardEg) continue;
                const mult = eff.scales_with_regen ? targetMeta.energyRegenMultiplier : 1;
                if (eff.kind === 'instant_gain') {
                  addStandardEnergy(targetUid, eff.amount * mult);
                } else if (eff.kind === 'periodic_gain') {
                  const interval = eff.interval_f ?? 15;
                  const ticks = eff.ticks ?? 1;
                  for (let k = 1; k <= ticks; k += 1) {
                    scheduleEnergyTick(f + interval * k, targetUid, eff.amount * mult);
                  }
                }
              }
            }
          }
          continue;
        }
      }
    }

    // 4. フレーム f のスナップショットを確定保存
    const unitValuesSnap: Record<string, number> = {};
    const overlimitSnap: Record<string, number> = {};
    for (const uid of unitOrder) {
      unitValuesSnap[uid] = roundResource(unitValues[uid] ?? 0);
      overlimitSnap[uid] = roundResource(perUnitOverlimitGained[uid] ?? 0);
    }

    frames[f] = {
      frame: f,
      chiefEnergy: roundResource(chiefEnergy),
      chiefOverlimitGauge: roundResource(chiefOverlimitGauge),
      chiefOverlimitPausedByCap: isOverlimitEquipped && chiefEnergy >= chiefMaxEnergy,
      chiefOverlimitTotalGained: roundResource(chiefOverlimitTotalGained),
      chiefOverlimitConversions,
      perUnitOverlimitGained: overlimitSnap,
      unitValues: unitValuesSnap,
    };
  }

  const finalOverlimitGained: Record<string, number> = {};
  for (const uid of unitOrder) {
    finalOverlimitGained[uid] = roundResource(perUnitOverlimitGained[uid] ?? 0);
  }

  return {
    fps,
    maxFrame,
    equippedPotestasId,
    isOverlimitEquipped,
    chiefInitialEnergy,
    chiefMaxEnergy,
    actionViolations,
    resourceShortfalls,
    perUnitOverlimitGained: finalOverlimitGained,
    trackedActions: Array.from(trackedActionsMap.values()),
    unitOrder,
    _frames: frames,
    _unitMeta: unitMeta,
  };
}

// 任意フレームにおける局長 EG・限界突破ゲージ・各味方残量・専属残回数・残 CT スナップショットを取得する
export function getResourceSnapshotAt(
  analysis: ResourceAnalysisResult,
  frame: number
): ResourceFrameSnapshot {
  const safeFrame = Number.isFinite(frame)
    ? Math.max(0, Math.min(analysis.maxFrame, Math.floor(frame)))
    : 0;
  const compact = analysis._frames[safeFrame] ?? analysis._frames[analysis._frames.length - 1];

  const chiefHasShortfallUpToFrame = analysis.resourceShortfalls.some(
    (s) => s.kind === 'chief_energy' && s.abs_f <= safeFrame
  );

  const actionsByUnit = new Map<string, ActionUsageSnapshot[]>();
  for (const rec of analysis.trackedActions) {
    if (rec.actor === 'chief') continue;
    let usedCount = 0;
    let lastUsedAtF: number | null = null;
    for (const uf of rec.useFrames) {
      if (uf <= safeFrame) {
        usedCount += 1;
        lastUsedAtF = uf;
      } else {
        break;
      }
    }
    const remainingUses =
      rec.maxUses !== null ? Math.max(0, rec.maxUses - usedCount) : null;
    const isMaxUsesExceeded = rec.maxUses !== null && usedCount > rec.maxUses;
    const remainingCooldownF =
      lastUsedAtF !== null && rec.cooldownF > 0
        ? Math.max(0, rec.cooldownF - (safeFrame - lastUsedAtF))
        : 0;

    let list = actionsByUnit.get(rec.actor);
    if (!list) {
      list = [];
      actionsByUnit.set(rec.actor, list);
    }
    list.push({
      actionId: rec.actionId,
      category: rec.category,
      usedCount,
      maxUses: rec.maxUses,
      remainingUses,
      isMaxUsesExceeded,
      cooldownF: rec.cooldownF,
      lastUsedAtF,
      remainingCooldownF,
      isOnCooldown: remainingCooldownF > 0,
    });
  }

  const units: Record<string, UnitResourceFrameData> = {};
  for (const uid of analysis.unitOrder) {
    const meta = analysis._unitMeta[uid]!;
    const hasShortfallUpToFrame = analysis.resourceShortfalls.some(
      (s) => s.kind === 'unit_resource' && s.actor === uid && s.abs_f <= safeFrame
    );
    const hasViolationUpToFrame = analysis.actionViolations.some(
      (v) => v.actor === uid && v.abs_f <= safeFrame
    );
    units[uid] = {
      unitId: uid,
      resource: meta.resource,
      current: compact?.unitValues[uid] ?? meta.initialValue,
      max: meta.max,
      initialValue: meta.initialValue,
      energyRegenMultiplier: meta.energyRegenMultiplier,
      overlimitGainPerSec: meta.overlimitGainPerSec,
      overlimitGainedCumulative: compact?.perUnitOverlimitGained[uid] ?? 0,
      actions: actionsByUnit.get(uid) ?? [],
      hasShortfallUpToFrame,
      hasViolationUpToFrame,
    };
  }

  return {
    frame: safeFrame,
    fps: analysis.fps,
    equippedPotestasId: analysis.equippedPotestasId,
    isOverlimitEquipped: analysis.isOverlimitEquipped,
    chiefEnergy: compact?.chiefEnergy ?? analysis.chiefInitialEnergy,
    chiefMaxEnergy: analysis.chiefMaxEnergy,
    chiefOverlimitGauge: compact?.chiefOverlimitGauge ?? 0,
    chiefOverlimitPausedByCap: compact?.chiefOverlimitPausedByCap ?? false,
    chiefOverlimitTotalGained: compact?.chiefOverlimitTotalGained ?? 0,
    chiefOverlimitConversions: compact?.chiefOverlimitConversions ?? 0,
    perUnitOverlimitGained: { ...(compact?.perUnitOverlimitGained ?? {}) },
    units,
    chiefHasShortfallUpToFrame,
  };
}
