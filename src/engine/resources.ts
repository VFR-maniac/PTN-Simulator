// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import {
  getCommandMoverKey,
  resolveActionCostResource,
  resolveConvictSummonSpec,
  resolveEffectiveMaxCharges,
  resolveEffectiveUltCost,
  resolvePassiveEnergyRegenPerSec,
  resolveStageInitialMoves,
  resolveStageMoveRestriction,
  usesStandardEnergy,
  type ActionSpec,
  type ChartCommand,
  type ChartFile,
  type Convict,
  type CoreBreakEnergyRefundSpec,
  type CostResource,
  type CrimebrandOverlimitEnergyTriggerScope,
  type EffectAtom,
  type EnergyRecoveryBonusSpec,
  type GameDataset,
  type GridPos,
  type LocalizedText,
  type OverflowEnergyCollectorSpec,
  type Requires,
  type RosterEntry,
  type RosterFile,
  type SkillSlot,
  type Stage,
  type StageMoveRestrictionSpec,
  type UltEnergyRefundSpec,
} from '../schema/index.ts';
import { isMoveTargetAllowedByRestriction } from './area.ts';
import {
  allowsPassiveEnergyRegenDuringBuff,
  resolveUnitReforge,
  type ResolvedUnitReforge,
} from './reforge.ts';
import { resolveConvictEffectiveBaseStats } from './stats.ts';
import type { OpeningSummonCancellation, SimulationTimeline, TimelineEvent } from './timeline.ts';

// 局長 EG・限界突破共有プール定数
export const DEFAULT_CHIEF_INITIAL_ENERGY = 3;
export const DEFAULT_CHIEF_MAX_ENERGY = 5;
export const OVERLIMIT_CHIEF_MAX_ENERGY = 10;
export const OVERLIMIT_GAUGE_PER_EG = 100;
export const DEFAULT_OVERLIMIT_SPEND_EG = 3;
export const CORE_BREAK_CHIEF_ENERGY_REWARD = 1;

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

export type MoveRestrictionInfo = StageMoveRestrictionSpec;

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

export type RejectedCommandKind =
  | 'chief_energy'
  | 'unit_resource'
  | 'move_count'
  | 'move_restriction'
  | 'summon_move_invalid';

export type RejectedCommandReason =
  | 'insufficient_resource'
  | 'insufficient_move_count'
  | 'move_out_of_restricted_range'
  | 'summon_not_active'
  | 'summon_not_movable';

export interface RejectedCommandRecord {
  kind: RejectedCommandKind;
  commandId: string;
  actor: string;
  /** 味方召喚物移動コマンドの対象 summon_id */
  summonId?: string;
  actionId: string;
  abs_f: number;
  sub_f: number;
  resource: CostResource;
  required: number;
  available: number;
  deficit: number;
  reason: RejectedCommandReason;
  /** 移動不発時の移動元・移動先座標 */
  fromPos?: GridPos;
  toPos?: GridPos;
  /** 移動範囲制限違反時の制限定義 */
  moveRestriction?: MoveRestrictionInfo;
  /** 不可分 2 人スワップ同時不発時の相方コマンド ID・アクター・召喚物 ID */
  swapPartnerCommandId?: string;
  swapPartnerActor?: string;
  swapPartnerSummonId?: string;
  /** 不可分 2 人スワップの副次側（押し出し相手）レコードかどうか */
  isSwapSecondary?: boolean;
}

export interface MoveCountGainRecord {
  id: string;
  sourceType: 'stage' | 'stage_buff' | 'convict' | 'buff' | 'crimebrand' | 'chief';
  sourceId: string;
  sourceUnitId?: string;
  crimebrandId?: string;
  commandId?: string;
  actionId?: string;
  abs_f: number;
  sub_f: number;
  priority: number;
  /** クランプ前の理論回復量 */
  amount: number;
  /** 上限クランプ後の実加算量 */
  appliedAmount: number;
  allowOverflow: boolean;
  label?: LocalizedText;
}

export type ResourceGainEventKind =
  | 'opening_convict'
  | 'opening_crimebrand'
  | 'overlimit_crimebrand'
  | 'ult_energy_refund'
  | 'crimebrand_trigger'
  | 'effect_energy'
  | 'normal_attack_energy'
  | 'core_break_refund';

export interface EnergyRecoveryBonusBreakdownItem {
  id: string;
  label: LocalizedText;
  sourceType: 'convict' | 'crimebrand' | 'activation';
  value: number;
}

export interface ResourceGainBreakdownItem {
  specId: string;
  label?: LocalizedText;
  amount: number;
}

export interface ResourceGainEvent {
  id: string;
  kind: ResourceGainEventKind;
  abs_f: number;
  sub_f: number;
  priority: number;
  sourceUnitId: string;
  /** 付与先ユニット ID（局長 EG 返還時は 'chief'） */
  targetUnitId: string;
  /** 必殺技発動者 ID（局長 EG 消費必殺の返還時に発動キャラを追跡する用途） */
  triggerActorId?: string;
  resource: CostResource;
  /** クランプ前の理論付与量 */
  amount: number;
  /** 上限クランプ後の実加算量 */
  appliedAmount: number;
  /** 必殺供給等の基本供給量（溢れ EG 放出分を除く） */
  baseAmount?: number;
  /** 溢れ EG 貯蔵プールからの追加放出量 */
  overflowReleased?: number;
  crimebrandId?: string;
  specId?: string;
  /** 同一ユニット・同フレーム・同種別の複数ボーナス統合時の内訳 */
  specBreakdown?: ResourceGainBreakdownItem[];
  triggerCommandId?: string;
  triggerActionId?: string;
  /** コア破壊リチャージや通常攻撃ヒットで対象となった敵 ID */
  triggerEnemyId?: string;
  activationCommandId?: string;
  activationActionId?: string;
  ultCost?: number;
  bearerEnergyRecoveryRateBonus?: number;
  bearerBonusBreakdown?: EnergyRecoveryBonusBreakdownItem[];
  ecbScale?: number;
  isRetroactive?: boolean;
  retroactiveDelayF?: number;
  retroactiveWindowF?: number;
  overlimitScope?: CrimebrandOverlimitEnergyTriggerScope;
  overlimitThreshold?: number;
  overlimitCooldownF?: number;
}

export interface OverlimitTriggerStatusSnapshot {
  crimebrandId: string;
  scope: CrimebrandOverlimitEnergyTriggerScope;
  accumulated: number;
  threshold: number;
  energyGain: number;
  cooldownF: number;
  remainingCooldownF: number;
  triggerCount: number;
}

export interface ActiveUltRefundChargeSnapshot {
  bearerId: string;
  specId: string;
  remainingCharges: number;
  maxCharges: number;
  remainingDurationF: number;
  bearerEnergyRecoveryRateBonus: number;
  bearerBonusBreakdown: EnergyRecoveryBonusBreakdownItem[];
  ecbScale: number;
  eligibleTargetUnitIds: string[];
  retroactiveWindowF: number;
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

export interface OverflowCollectorSnapshot {
  specId: string;
  stored: number;
  maxStorage: number;
  convertRatio: number;
  maxCollectPerSec: number;
  totalCollectedRaw: number;
  totalReleased: number;
  disabledBySummonCancel: boolean;
  verificationId?: string;
}

export interface OpeningSummonCancellationSnapshot {
  summonId: string;
  summonName: LocalizedText;
  cancelledAtF: number;
  cancelUntilF: number;
}

export interface TriggeredTimedRegenRecord {
  unitId: string;
  bonusId: string;
  verificationId?: string;
}

export interface UnitResourceFrameData {
  unitId: string;
  resource: CostResource;
  current: number;
  max: number;
  /** 1 チャージ分の必要コスト（単一チャージ型では max と一致） */
  chargeCost: number;
  /** 最大チャージ数（既定 1、L.L. 等は 2） */
  maxCharges: number;
  /** 現在時点で発動可能なチャージ数 */
  chargesAvailable: number;
  initialValue: number;
  /** 毎秒の自然回復レート（既定 1、攻撃回復型は 0） */
  passiveEnergyRegenPerSec: number;
  /** 通常攻撃ヒット 1 回あたりの獲得 EG（既定 0、攻撃回復型は 1 等） */
  energyGainOnNormalAttack: number;
  energyRegenMultiplier: number;
  energyRecoveryRateBonus: number;
  overlimitGainPerSec: number;
  overlimitGainedCumulative: number;
  overlimitCrimebrandTriggers: OverlimitTriggerStatusSnapshot[];
  overflowCollector?: OverflowCollectorSnapshot;
  openingSummonCancelled?: OpeningSummonCancellationSnapshot;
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
  gainEventsUpToFrame: ResourceGainEvent[];
  gainEventsAtFrame: ResourceGainEvent[];
  activeUltRefundCharges: ActiveUltRefundChargeSnapshot[];
  /** 現在フレームの残移動回数（無制限ステージでは null） */
  remainingMoves: number | null;
  /** ステージの移動回数上限（無制限ステージでは null） */
  maxMoves: number | null;
  /** ステージの初期移動回数（無制限ステージでは null） */
  initialMoves: number | null;
  /** 現在フレームまでに消費した移動回数（2人スワップは1消費・moves_to_targetは0消費） */
  usedMoves: number;
  /** 現在フレームまでに実回復した移動回数累計 */
  recoveredMoves: number;
  /** ステージの移動範囲制限設定（未設定時は null） */
  moveRestriction: MoveRestrictionInfo | null;
  moveGainEventsUpToFrame: MoveCountGainRecord[];
  moveGainEventsAtFrame: MoveCountGainRecord[];
  hasMoveShortfallUpToFrame: boolean;
  hasMoveRestrictionViolationUpToFrame: boolean;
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
  unitRegenBonuses: Record<string, number>;
  remainingMoves: number | null;
  usedMoves: number;
  recoveredMoves: number;
  overlimitTriggersByUnit?: Record<string, OverlimitTriggerStatusSnapshot[]>;
  overflowCollectorsByUnit?: Record<string, OverflowCollectorSnapshot>;
  activeUltRefundCharges?: ActiveUltRefundChargeSnapshot[];
}

interface UnitResourceMeta {
  unitId: string;
  resource: CostResource;
  max: number;
  chargeCost: number;
  maxCharges: number;
  initialValue: number;
  passiveEnergyRegenPerSec: number;
  energyGainOnNormalAttack: number;
  initialEnergyRegenMultiplier: number;
  overlimitGainPerSec: number;
  markPeriodicIntervalF: number | null;
  usesStandardEg: boolean;
  openingSummonCancelled?: OpeningSummonCancellationSnapshot;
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
  /** リソース不足・移動回数枯渇・移動範囲制限外により不発（非消費・効果ゼロ）となったコマンド一覧 */
  rejectedCommands: RejectedCommandRecord[];
  gainEvents: ResourceGainEvent[];
  /** ステージの移動回数上限（無制限ステージでは null） */
  maxMoves: number | null;
  /** ステージの初期移動回数（無制限ステージでは null） */
  initialMoves: number | null;
  /** ステージの移動範囲制限設定（未設定時は null） */
  moveRestriction: MoveRestrictionInfo | null;
  /** ステージ・バフ・スキル・刻印由来の移動回数回復イベント履歴 */
  moveGainEvents: MoveCountGainRecord[];
  /** 戦闘全体で消費した総移動回数 */
  totalUsedMoves: number;
  /** 戦闘全体で実回復した総移動回数 */
  totalRecoveredMoves: number;
  perUnitOverlimitGained: Record<string, number>;
  overflowCollectors: Record<string, OverflowCollectorSnapshot>;
  triggeredTimedRegen: TriggeredTimedRegenRecord[];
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

function matchesEntryRequires(
  requires: Requires,
  entry: RosterEntry | undefined,
  resolvedReforge?: ResolvedUnitReforge
): boolean {
  if (!requires) return true;
  if (!entry) return false;
  if (requires.min_shackle !== undefined && entry.shackle < requires.min_shackle) {
    return false;
  }
  if (requires.max_shackle !== undefined && entry.shackle > requires.max_shackle) {
    return false;
  }
  if (requires.min_ecb_level !== undefined && entry.ecb_level < requires.min_ecb_level) {
    return false;
  }
  if (requires.crimebrand !== undefined && !entry.crimebrands.includes(requires.crimebrand)) {
    return false;
  }
  if (requires.min_reforge_stage !== undefined) {
    const stage = resolvedReforge ? resolvedReforge.stage : (entry.reforge?.stage ?? 0);
    if (stage < requires.min_reforge_stage) {
      return false;
    }
  }
  if (requires.reforge_anchor_id !== undefined) {
    const hasAnchor = resolvedReforge
      ? resolvedReforge.selectedAnchorIdSet.has(requires.reforge_anchor_id) ||
        resolvedReforge.selectedExAnchorIdSet.has(requires.reforge_anchor_id)
      : Boolean(
          entry.reforge?.selected_anchor_ids?.includes(requires.reforge_anchor_id) ||
            entry.reforge?.selected_ex_anchor_ids?.includes(requires.reforge_anchor_id)
        );
    if (!hasAnchor) {
      return false;
    }
  }
  return true;
}

function getRosterSkillLevel(entry: RosterEntry | undefined, slot: SkillSlot | undefined): number {
  const skills = entry?.skills ?? [10, 10, 10, 10];
  switch (slot) {
    case 'normal':
      return skills[0] ?? 10;
    case 'ult':
      return skills[1] ?? 10;
    case 'passive1':
      return skills[2] ?? 10;
    case 'passive2':
      return skills[3] ?? 10;
    default:
      return 10;
  }
}

function resolveLevelScaledValue(
  baseValue: number,
  valuesByLevel: readonly number[] | undefined,
  skillSlot: SkillSlot | undefined,
  entry: RosterEntry | undefined
): number {
  if (!valuesByLevel || valuesByLevel.length === 0) {
    return baseValue;
  }
  const lv = getRosterSkillLevel(entry, skillSlot);
  const idx = Math.max(0, Math.min(valuesByLevel.length - 1, Math.round(lv) - 1));
  return valuesByLevel[idx] ?? baseValue;
}

export function resolveActionEnergyCost(
  action: ActionSpec | undefined,
  entry: RosterEntry | undefined,
  convict?: Convict
): number {
  if (!action) return 0;
  return resolveEffectiveUltCost(convict, entry, action);
}

function resolveEnergyEffectAmount(
  eff: Extract<EffectAtom, { type: 'energy' }>,
  entry: RosterEntry | undefined
): number {
  let base = resolveLevelScaledValue(eff.amount, eff.amounts_by_level, eff.skill_slot, entry);
  if (entry && eff.shackle_bonuses) {
    for (const sb of eff.shackle_bonuses) {
      if (entry.shackle >= sb.min_shackle) {
        base += sb.bonus;
      }
    }
  }
  return base;
}

interface ConvictEnergyBonusEntry {
  sourceUnitId: string;
  spec: EnergyRecoveryBonusSpec;
  resolvedValue: number;
  isPermanent: boolean;
}

interface TimedRegenBonusState {
  key: string;
  id: string;
  label: LocalizedText;
  sourceUnitId: string;
  scope: 'self' | 'team' | 'other_allies';
  value: number;
  stacks: number;
  expiresAtF: number;
}

interface OverflowCollectorRuntimeState {
  unitId: string;
  spec: OverflowEnergyCollectorSpec;
  convertRatio: number;
  maxStorage: number;
  maxCollectPerSec: number;
  stored: number;
  currentSecBucket: number;
  collectedInCurrentSec: number;
  totalCollectedRaw: number;
  totalReleased: number;
  disabledBySummonCancel: boolean;
}

interface OverlimitCrimebrandRuntimeState {
  unitId: string;
  crimebrandId: string;
  scope: CrimebrandOverlimitEnergyTriggerScope;
  threshold: number;
  energyGain: number;
  cooldownF: number;
  accumulated: number;
  lastTriggerF: number | null;
  triggerCount: number;
}

interface UltEnergyRefundRuntimeState {
  bearerId: string;
  spec: UltEnergyRefundSpec;
  entry: RosterEntry;
  ecbUnlocked: boolean;
  ecbScale: number;
  eligibleTargetUnitIds: string[];
  eligibleTargetSet: Set<string>;
  eligibleResources: Set<CostResource>;
  remainingCharges: number;
  expiresAtF: number;
  lastActivationCommandId: string | null;
  lastActivationActionId: string | null;
  lastActivationF: number | null;
}

interface ScheduledRefundActivation {
  bearerId: string;
  commandId: string;
  actionId: string;
  sub_f: number;
  durationF: number;
}

interface EligibleUltCastRecord {
  commandId: string;
  actor: string;
  actionId: string;
  castF: number;
  castSubF: number;
  costResource: CostResource;
  cost: number;
  refunded: boolean;
}

// 【天】印等の必殺返還対象味方リストを初期配置・実効基礎 ATK に基づきデータ駆動解決する
function resolveUltRefundTargets(
  bearerId: string,
  spec: UltEnergyRefundSpec,
  bearerEntry: RosterEntry,
  roster: RosterFile,
  chart: ChartFile,
  master: ResourceMasterData
): string[] {
  if (spec.target_selector === 'team') {
    return roster.entries.map((e) => e.convict_id);
  }
  if (spec.target_selector === 'other_allies') {
    return roster.entries.filter((e) => e.convict_id !== bearerId).map((e) => e.convict_id);
  }

  // 'rear_highest_atk': 装備者より後方（盤面左側 x < bx）にいる最高 ATK 味方（枷条件で複数枠対応）
  const bearerPos = chart.initial_positions[bearerId];
  if (!bearerPos) return [];

  const maxTargets =
    spec.bonus_target_count && bearerEntry.shackle >= spec.bonus_target_count.min_shackle
      ? spec.bonus_target_count.count
      : spec.base_target_count;

  const candidates: Array<{ unitId: string; atk: number; order: number }> = [];
  roster.entries.forEach((entry, order) => {
    const uid = entry.convict_id;
    if (uid === bearerId) return;
    const pos = chart.initial_positions[uid];
    if (!pos || pos.x >= bearerPos.x) return;
    const convict = master.convicts[uid];
    const effectiveBase = convict ? resolveConvictEffectiveBaseStats(convict, entry) : null;
    const atk = effectiveBase?.base.atk ?? entry.stat_override?.atk ?? convict?.base_stats_lv90?.atk ?? 0;
    candidates.push({ unitId: uid, atk, order });
  });

  candidates.sort((a, b) => {
    if (b.atk !== a.atk) return b.atk - a.atk;
    return a.order - b.order;
  });

  return candidates.slice(0, maxTargets).map((c) => c.unitId);
}

function resolveEcbRefundScale(
  spec: UltEnergyRefundSpec,
  convict: Convict | undefined,
  entry: RosterEntry
): number {
  if (entry.ecb_level <= 0) return 0;
  if (spec.scale_by_ecb_level && spec.scale_by_ecb_level.length > 0) {
    const idx = Math.max(
      0,
      Math.min(spec.scale_by_ecb_level.length - 1, Math.round(entry.ecb_level) - 1)
    );
    return spec.scale_by_ecb_level[idx] ?? 0;
  }
  const ecbMap = convict?.ecb?.effects_by_level?.[String(entry.ecb_level)];
  const ratio = ecbMap?.energy_refund_ratio;
  return typeof ratio === 'number' && Number.isFinite(ratio) ? Math.max(0, ratio) : 0;
}

// 専属必殺の使用回数・CT、局長 EG＆限界突破共有プール、晴れ空の霧・開幕エネ刻印・必殺エネ返還を 15fps で純粋解析する
export function analyzeBattleResources(
  timeline: SimulationTimeline,
  chartArg?: ChartFile,
  rosterArg?: RosterFile,
  masterArg?: ResourceMasterData,
  stageArg?: Stage
): ResourceAnalysisResult {
  if (!chartArg && !rosterArg && !masterArg && !stageArg && timeline.resourceAnalysis) {
    return timeline.resourceAnalysis;
  }
  return computeBattleResources(timeline, chartArg, rosterArg, masterArg, stageArg);
}

// buildTimeline 内部の固定点解決からも直接呼び出せるキャッシュ非経由の純粋リソース解析パス
export function computeBattleResources(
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
  let rawChiefInitial = stage.initial_chief_energy ?? DEFAULT_CHIEF_INITIAL_ENERGY;
  const openingChiefGainQueue: Array<{
    unitId: string;
    specId: string;
    label?: LocalizedText;
    amount: number;
  }> = [];
  for (const entry of roster.entries) {
    const convict = master.convicts[entry.convict_id];
    for (const bonus of convict?.opening_resource_bonuses ?? []) {
      if (bonus.resource !== 'chief_energy') continue;
      if (!matchesEntryRequires(bonus.requires, entry)) continue;
      if (bonus.amount === 0) continue;
      openingChiefGainQueue.push({
        unitId: entry.convict_id,
        specId: bonus.id,
        label: bonus.label,
        amount: bonus.amount,
      });
    }
  }
  const baseChiefClamped = Math.max(0, Math.min(chiefMaxEnergy, rawChiefInitial));
  let runningChiefInitial = baseChiefClamped;
  const openingChiefGainByUnit = new Map<
    string,
    {
      unitId: string;
      amount: number;
      applied: number;
      parts: ResourceGainBreakdownItem[];
    }
  >();
  for (const g of openingChiefGainQueue) {
    const before = runningChiefInitial;
    runningChiefInitial = Math.max(0, Math.min(chiefMaxEnergy, runningChiefInitial + g.amount));
    const appliedDelta = roundResource(Math.max(0, runningChiefInitial - before));
    const existing = openingChiefGainByUnit.get(g.unitId);
    if (existing) {
      existing.amount = roundResource(existing.amount + g.amount);
      existing.applied = roundResource(existing.applied + appliedDelta);
      existing.parts.push({
        specId: g.specId,
        label: g.label,
        amount: roundResource(g.amount),
      });
    } else {
      openingChiefGainByUnit.set(g.unitId, {
        unitId: g.unitId,
        amount: roundResource(g.amount),
        applied: appliedDelta,
        parts: [{ specId: g.specId, label: g.label, amount: roundResource(g.amount) }],
      });
    }
  }
  const chiefInitialEnergy = runningChiefInitial;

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

  let gainEventSeq = 0;
  const nextGainEventId = (prefix: string): string => {
    gainEventSeq += 1;
    return `${prefix}_${gainEventSeq}`;
  };

  // 編成ユニットごとのエネルギー回復速度アップ定義（コンビクト固有 + 再構築 + 刻印）をデータ駆動収集
  const resolvedReforgeByUnit = new Map<string, ResolvedUnitReforge>();
  const convictRegenBonuses: ConvictEnergyBonusEntry[] = [];
  const arrayBonusActive = new Map<string, boolean>();
  const crimebrandRegenItemsByUnit = new Map<string, EnergyRecoveryBonusBreakdownItem[]>();
  const activeTimedRegenBonuses = new Map<string, TimedRegenBonusState>();
  const activeSummonCountsByUnit = new Map<string, Map<string, number>>();

  const incrementActiveSummon = (sourceUnitId: string, summonId: string): void => {
    let byId = activeSummonCountsByUnit.get(sourceUnitId);
    if (!byId) {
      byId = new Map<string, number>();
      activeSummonCountsByUnit.set(sourceUnitId, byId);
    }
    byId.set(summonId, (byId.get(summonId) ?? 0) + 1);
  };

  const decrementActiveSummon = (sourceUnitId: string, summonId: string): void => {
    const byId = activeSummonCountsByUnit.get(sourceUnitId);
    if (!byId) return;
    const next = (byId.get(summonId) ?? 0) - 1;
    if (next <= 0) {
      byId.delete(summonId);
    } else {
      byId.set(summonId, next);
    }
  };

  for (const entry of roster.entries) {
    const uid = entry.convict_id;
    const convict = master.convicts[uid];
    const resolvedReforge = resolveUnitReforge(
      convict,
      entry,
      timeline.dataset.reforgeExAnchors
    );
    resolvedReforgeByUnit.set(uid, resolvedReforge);

    // 刻印の回能速度ボーナス（slot_stats の energy_regen およびセット効果 energy_recovery_rate_bonus）
    const cbItems: EnergyRecoveryBonusBreakdownItem[] = [];
    const seenCbIds = new Set<string>();
    for (const cbId of entry.crimebrands) {
      if (seenCbIds.has(cbId)) continue;
      seenCbIds.add(cbId);
      const cb = master.crimebrands[cbId];
      if (!cb) continue;

      if (cb.slot_stats) {
        for (const slotKey of ['1', '2', '3'] as const) {
          const slotStat = cb.slot_stats[slotKey];
          if (slotStat && slotStat.stat === 'energy_regen' && slotStat.value !== 0) {
            cbItems.push({
              id: `cb_slot_${cb.id}_${slotKey}`,
              label: cb.name,
              sourceType: 'crimebrand',
              value: slotStat.value,
            });
          }
        }
      }
      if (
        typeof cb.energy_recovery_rate_bonus === 'number' &&
        Number.isFinite(cb.energy_recovery_rate_bonus) &&
        cb.energy_recovery_rate_bonus !== 0
      ) {
        cbItems.push({
          id: `cb_set_${cb.id}`,
          label: cb.name,
          sourceType: 'crimebrand',
          value: cb.energy_recovery_rate_bonus,
        });
      }
    }
    crimebrandRegenItemsByUnit.set(uid, cbItems);

    // コンビクト固有＋再構築アンカー由来のエネルギー回復速度アップ（深化・枷・パッシブ・法陣切替・再構築）
    const allRegenSpecs =
      (resolvedReforge.energyRecoveryBonuses?.length ?? 0) > 0
        ? [
            ...(convict?.energy_recovery_bonuses ?? []),
            ...(resolvedReforge.energyRecoveryBonuses ?? []),
          ]
        : (convict?.energy_recovery_bonuses ?? []);
    for (const spec of allRegenSpecs) {
      if (!matchesEntryRequires(spec.requires, entry, resolvedReforge)) continue;
      const resolvedValue = resolveLevelScaledValue(
        spec.value,
        spec.values_by_level,
        spec.skill_slot,
        entry
      );
      const isPermanent =
        spec.permanent_min_shackle !== undefined && entry.shackle >= spec.permanent_min_shackle;
      const key = `${uid}:${spec.id}`;
      arrayBonusActive.set(key, true);
      convictRegenBonuses.push({
        sourceUnitId: uid,
        spec,
        resolvedValue,
        isPermanent,
      });
    }
  }

  // 任意フレーム f における対象ユニット uid のエネルギー回復速度アップ合計および内訳を動的解決する
  const resolveUnitEnergyRegenAt = (
    uid: string,
    frame: number
  ): { totalBonus: number; multiplier: number; breakdown: EnergyRecoveryBonusBreakdownItem[] } => {
    let totalBonus = 0;
    const breakdown: EnergyRecoveryBonusBreakdownItem[] = [];

    const cbItems = crimebrandRegenItemsByUnit.get(uid);
    if (cbItems) {
      for (const item of cbItems) {
        totalBonus += item.value;
        breakdown.push(item);
      }
    }

    for (const item of convictRegenBonuses) {
      if (item.spec.trigger_on !== 'always') continue;
      const applies =
        item.spec.scope === 'team' ||
        (item.spec.scope === 'self' && item.sourceUnitId === uid) ||
        (item.spec.scope === 'other_allies' && item.sourceUnitId !== uid);
      if (!applies) continue;
      const key = `${item.sourceUnitId}:${item.spec.id}`;
      if (!item.isPermanent && arrayBonusActive.get(key) === false) continue;
      if (item.spec.require_active_summon_id !== undefined) {
        const count =
          activeSummonCountsByUnit
            .get(item.sourceUnitId)
            ?.get(item.spec.require_active_summon_id) ?? 0;
        if (count <= 0) continue;
      }
      totalBonus += item.resolvedValue;
      breakdown.push({
        id: item.spec.id,
        label: item.spec.label,
        sourceType: 'convict',
        value: item.resolvedValue,
      });
    }

    for (const timed of activeTimedRegenBonuses.values()) {
      if (frame >= timed.expiresAtF) continue;
      const applies =
        timed.scope === 'team' ||
        (timed.scope === 'self' && timed.sourceUnitId === uid) ||
        (timed.scope === 'other_allies' && timed.sourceUnitId !== uid);
      if (!applies) continue;
      totalBonus += timed.value;
      breakdown.push({
        id: timed.id,
        label: timed.label,
        sourceType: 'activation',
        value: timed.value,
      });
    }

    const clampedBonus = Math.max(-1, totalBonus);
    return {
      totalBonus: roundResource(totalBonus),
      multiplier: Math.max(0, 1 + clampedBonus),
      breakdown,
    };
  };

  // 編成ユニットごとのリソースメタ・開幕エネルギー刻印・晴れ空の霧・必殺返還ギミック初期化
  const unitOrder: string[] = [];
  const unitMeta: Record<string, UnitResourceMeta> = {};
  const rosterById = new Map<string, RosterEntry>();
  const unitValues: Record<string, number> = {};
  const perUnitOverlimitGained: Record<string, number> = {};
  const gainEvents: ResourceGainEvent[] = [];
  for (const cg of openingChiefGainByUnit.values()) {
    gainEvents.push({
      id: nextGainEventId('open_chief'),
      kind: 'opening_convict',
      abs_f: 0,
      sub_f: 0,
      priority: 50,
      sourceUnitId: cg.unitId,
      targetUnitId: 'chief',
      resource: 'chief_energy',
      amount: roundResource(cg.amount),
      appliedAmount: roundResource(cg.applied),
      specId:
        cg.parts.length === 1 ? cg.parts[0]!.specId : cg.parts.map((p) => p.specId).join('+'),
      ...(cg.parts.length > 1 ? { specBreakdown: cg.parts } : {}),
    });
  }

  const cancelledSummonByUnit = new Map<string, OpeningSummonCancellation>();
  for (const cancel of timeline.cancelledOpeningSummons ?? []) {
    if (!cancelledSummonByUnit.has(cancel.unitId)) {
      cancelledSummonByUnit.set(cancel.unitId, cancel);
    }
  }

  const overlimitTriggersByUnit = new Map<string, OverlimitCrimebrandRuntimeState[]>();
  const overflowCollectors: OverflowCollectorRuntimeState[] = [];
  const overflowCollectorByUnit = new Map<string, OverflowCollectorRuntimeState>();
  const triggeredTimedRegenMap = new Map<string, TriggeredTimedRegenRecord>();
  const ultRefundStates: UltEnergyRefundRuntimeState[] = [];
  const ultRefundByBearer = new Map<string, UltEnergyRefundRuntimeState>();
  const coreBreakRefundEntries: Array<{ unitId: string; spec: CoreBreakEnergyRefundSpec }> = [];
  const passiveRegenPauseWindowsByUnit = new Map<
    string,
    Array<{ startF: number; endF: number; actionId: string }>
  >();

  for (const entry of roster.entries) {
    const uid = entry.convict_id;
    rosterById.set(uid, entry);
    unitOrder.push(uid);
    const convict = master.convicts[uid];

    const resource: CostResource = convict?.ult_resource ?? 'energy';
    const usesStandardEg = usesStandardEnergy(convict);
    const initialRegen = resolveUnitEnergyRegenAt(uid, 0);
    const overlimitGainPerSec = convict?.overlimit_gain_per_sec ?? 0;
    const cancelRec = cancelledSummonByUnit.get(uid);
    const openingSummonCancelled: OpeningSummonCancellationSnapshot | undefined = cancelRec
      ? {
          summonId: cancelRec.summonId,
          summonName: cancelRec.summonName,
          cancelledAtF: cancelRec.cancelledAtF,
          cancelUntilF: cancelRec.cancelUntilF,
        }
      : undefined;

    let meta: UnitResourceMeta;
    const passiveRegenPerSec = resolvePassiveEnergyRegenPerSec(convict);
    const energyGainOnNormalAttack = Math.max(0, convict?.energy_gain_on_normal_attack ?? 0);

    if (usesStandardEg) {
      const chargeCost = resolveEffectiveUltCost(convict, entry);
      const maxCharges = resolveEffectiveMaxCharges(convict, entry.shackle);
      const max = chargeCost * maxCharges;
      let initial = convict?.initial_energy ?? 0;

      // 開幕自身 EG 獲得：全コンビクトで opening_resource_bonuses による完全データ駆動へ統一
      // 同一ユニット・0F・同種別の複数ボーナス（例：2枷+10 ＆ 5枷+10）は合算した 1 イベントへ統合する
      const openingSelfParts: ResourceGainBreakdownItem[] = [];
      let openingSelfRawTotal = 0;
      const beforeOpeningSelf = max > 0 ? Math.min(max, Math.max(0, initial)) : Math.max(0, initial);
      for (const bonus of convict?.opening_resource_bonuses ?? []) {
        if (bonus.resource !== 'energy') continue;
        if (!matchesEntryRequires(bonus.requires, entry)) continue;
        if (bonus.amount === 0) continue;
        initial += bonus.amount;
        openingSelfRawTotal += bonus.amount;
        openingSelfParts.push({
          specId: bonus.id,
          label: bonus.label,
          amount: roundResource(bonus.amount),
        });
      }
      if (openingSelfParts.length > 0) {
        const afterOpeningSelf = max > 0 ? Math.min(max, Math.max(0, initial)) : Math.max(0, initial);
        gainEvents.push({
          id: nextGainEventId('open_unit'),
          kind: 'opening_convict',
          abs_f: 0,
          sub_f: 0,
          priority: 50,
          sourceUnitId: uid,
          targetUnitId: uid,
          resource: 'energy',
          amount: roundResource(openingSelfRawTotal),
          appliedAmount: roundResource(Math.max(0, afterOpeningSelf - beforeOpeningSelf)),
          specId:
            openingSelfParts.length === 1
              ? openingSelfParts[0]!.specId
              : openingSelfParts.map((p) => p.specId).join('+'),
          ...(openingSelfParts.length > 1 ? { specBreakdown: openingSelfParts } : {}),
        });
      }

      // 開幕エネルギー刻印の完全データ駆動加算（通常 EG 消費キャラ usesStandardEnergy のみ適用）
      const seenOpeningCb = new Set<string>();
      for (const cbId of entry.crimebrands) {
        if (seenOpeningCb.has(cbId)) continue;
        seenOpeningCb.add(cbId);
        const cb = master.crimebrands[cbId];
        const openingGain = cb?.opening_energy_gain;
        if (typeof openingGain === 'number' && Number.isFinite(openingGain) && openingGain > 0) {
          const before = max > 0 ? Math.min(max, Math.max(0, initial)) : Math.max(0, initial);
          initial += openingGain;
          const after = max > 0 ? Math.min(max, Math.max(0, initial)) : Math.max(0, initial);
          gainEvents.push({
            id: nextGainEventId('open_cb'),
            kind: 'opening_crimebrand',
            abs_f: 0,
            sub_f: 0,
            priority: 50,
            sourceUnitId: uid,
            targetUnitId: uid,
            resource: 'energy',
            amount: openingGain,
            appliedAmount: roundResource(Math.max(0, after - before)),
            crimebrandId: cb.id,
          });
        }
      }

      const clampedInit = max > 0 ? Math.min(max, Math.max(0, initial)) : Math.max(0, initial);
      meta = {
        unitId: uid,
        resource: 'energy',
        max,
        chargeCost,
        maxCharges,
        initialValue: clampedInit,
        passiveEnergyRegenPerSec: passiveRegenPerSec,
        energyGainOnNormalAttack,
        initialEnergyRegenMultiplier: initialRegen.multiplier,
        overlimitGainPerSec,
        markPeriodicIntervalF: null,
        usesStandardEg: true,
        openingSummonCancelled,
      };
    } else if (resource === 'inspiration') {
      const max = convict?.max_energy ?? convict?.base_stats_lv90?.max_energy ?? 60;
      let initial = convict?.initial_energy ?? 0;
      if (entry.ecb_level > 0) {
        const ecbMap = convict?.ecb?.effects_by_level?.[String(entry.ecb_level)];
        const ecbInit = ecbMap?.initial_inspiration;
        if (typeof ecbInit === 'number' && Number.isFinite(ecbInit)) {
          initial += ecbInit;
        }
      }
      meta = {
        unitId: uid,
        resource: 'inspiration',
        max,
        chargeCost: max,
        maxCharges: 1,
        initialValue: max > 0 ? Math.min(max, Math.max(0, initial)) : Math.max(0, initial),
        passiveEnergyRegenPerSec: 0,
        energyGainOnNormalAttack: 0,
        initialEnergyRegenMultiplier: initialRegen.multiplier,
        overlimitGainPerSec,
        markPeriodicIntervalF: null,
        usesStandardEg: false,
        openingSummonCancelled,
      };
    } else if (resource === 'mark') {
      const isCeline = uid === 'celine';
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
      meta = {
        unitId: uid,
        resource: 'mark',
        max,
        chargeCost: 1,
        maxCharges: max,
        initialValue: initial,
        passiveEnergyRegenPerSec: 0,
        energyGainOnNormalAttack: 0,
        initialEnergyRegenMultiplier: initialRegen.multiplier,
        overlimitGainPerSec,
        markPeriodicIntervalF: intervalF,
        usesStandardEg: false,
        openingSummonCancelled,
      };
    } else {
      // m_value / chief_energy / none: 安全な残量スロットのみ保持し通常 EG 誤加算を防止
      const max = convict?.max_energy ?? convict?.base_stats_lv90?.max_energy ?? 0;
      const initial = convict?.initial_energy ?? 0;
      meta = {
        unitId: uid,
        resource,
        max,
        chargeCost: max,
        maxCharges: 1,
        initialValue: max > 0 ? Math.min(max, Math.max(0, initial)) : Math.max(0, initial),
        passiveEnergyRegenPerSec: 0,
        energyGainOnNormalAttack: 0,
        initialEnergyRegenMultiplier: initialRegen.multiplier,
        overlimitGainPerSec,
        markPeriodicIntervalF: null,
        usesStandardEg: false,
        openingSummonCancelled,
      };
    }

    // コア破壊時エネルギーリチャージ（例: ラビリンス狂瞳深化『契約終了』）の登録
    if (usesStandardEg && convict?.core_break_energy_refund) {
      const cbSpec = convict.core_break_energy_refund;
      const minShackleOk = cbSpec.min_shackle === undefined || entry.shackle >= cbSpec.min_shackle;
      if (minShackleOk && matchesEntryRequires(cbSpec.requires, entry)) {
        coreBreakRefundEntries.push({ unitId: uid, spec: cbSpec });
      }
    }

    unitMeta[uid] = meta;
    unitValues[uid] = meta.initialValue;
    perUnitOverlimitGained[uid] = 0;

    // 溢れエネルギー収集・貯蔵プール（例: L.L. 専属『交響曲第14番』）の初期化
    if (convict?.overflow_energy_collector && matchesEntryRequires(convict.overflow_energy_collector.requires, entry)) {
      const spec = convict.overflow_energy_collector;
      const ecbIdx = Math.max(
        0,
        Math.min(
          Math.min(spec.convert_ratio_by_ecb_level.length, spec.max_storage_by_ecb_level.length) - 1,
          Math.max(1, Math.round(entry.ecb_level)) - 1
        )
      );
      const convertRatio = spec.convert_ratio_by_ecb_level[ecbIdx] ?? 0;
      const maxStorage = spec.max_storage_by_ecb_level[ecbIdx] ?? 0;
      const disabledBySummonCancel = Boolean(cancelRec?.disablesOverflowCollector);
      const collectorRt: OverflowCollectorRuntimeState = {
        unitId: uid,
        spec,
        convertRatio,
        maxStorage,
        maxCollectPerSec: spec.max_collect_per_sec,
        stored: 0,
        currentSecBucket: -1,
        collectedInCurrentSec: 0,
        totalCollectedRaw: 0,
        totalReleased: 0,
        disabledBySummonCancel,
      };
      overflowCollectors.push(collectorRt);
      overflowCollectorByUnit.set(uid, collectorRt);
    }

    // 限界突破値累計エネルギー回復トリガー（例: 晴れ空の霧）の初期化（通常 EG 消費キャラのみ対象）
    if (usesStandardEg) {
      const unitTriggers: OverlimitCrimebrandRuntimeState[] = [];
      const seenTriggerCb = new Set<string>();
      for (const cbId of entry.crimebrands) {
        if (seenTriggerCb.has(cbId)) continue;
        seenTriggerCb.add(cbId);
        const cb = master.crimebrands[cbId];
        if (!cb?.overlimit_energy_trigger) continue;
        unitTriggers.push({
          unitId: uid,
          crimebrandId: cb.id,
          scope: cb.overlimit_energy_trigger.scope ?? 'team',
          threshold: cb.overlimit_energy_trigger.threshold,
          energyGain: cb.overlimit_energy_trigger.energy_gain,
          cooldownF: cb.overlimit_energy_trigger.cooldown_f,
          accumulated: 0,
          lastTriggerF: null,
          triggerCount: 0,
        });
      }
      if (unitTriggers.length > 0) {
        overlimitTriggersByUnit.set(uid, unitTriggers);
      }
    }

    // 必殺エネルギー返還ギミック（例: 霽川 専属【活性化-人印】）の初期化
    if (convict?.ult_energy_refund) {
      const spec = convict.ult_energy_refund;
      const eligibleTargetUnitIds = resolveUltRefundTargets(
        uid,
        spec,
        entry,
        roster,
        chart,
        master
      );
      const rt: UltEnergyRefundRuntimeState = {
        bearerId: uid,
        spec,
        entry,
        ecbUnlocked: matchesEntryRequires(spec.requires, entry),
        ecbScale: resolveEcbRefundScale(spec, convict, entry),
        eligibleTargetUnitIds,
        eligibleTargetSet: new Set(eligibleTargetUnitIds),
        eligibleResources: new Set(spec.eligible_resources),
        remainingCharges: 0,
        expiresAtF: -1,
        lastActivationCommandId: null,
        lastActivationActionId: null,
        lastActivationF: null,
      };
      ultRefundStates.push(rt);
      ultRefundByBearer.set(uid, rt);
    }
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

  // イベントを abs_f ごとにグルーピング（timeline.events は既に (abs_f, sub_f, priority) で厳密ソート済み）
  const eventsByFrame = new Map<number, TimelineEvent[]>();
  const emittedCommandIds = new Set<string>();
  for (const ev of timeline.events) {
    if (ev.abs_f < 0) continue;
    if (ev.kind === 'command_input') {
      emittedCommandIds.add(ev.command.id);
    }
    let list = eventsByFrame.get(ev.abs_f);
    if (!list) {
      list = [];
      eventsByFrame.set(ev.abs_f, list);
    }
    list.push(ev);
  }

  // 不発抑止により timeline.events から除外されたコマンドも、現在フレームの実残量に対して再評価できるよう合成挿入する。
  // これにより固定点解決パスでも不発コマンド集合と残量・不足内訳を欠落なく整合算出できる。
  const commandOrderMap = new Map<string, number>();
  const sortedChartCommands = chart.commands
    .map((cmd, idx) => ({ cmd, idx }))
    .sort((a, b) => {
      if (a.cmd.input_f !== b.cmd.input_f) return a.cmd.input_f - b.cmd.input_f;
      if (a.cmd.sub_f !== b.cmd.sub_f) return a.cmd.sub_f - b.cmd.sub_f;
      return a.idx - b.idx;
    });
  const dirtyFrames = new Set<number>();
  for (let i = 0; i < sortedChartCommands.length; i += 1) {
    const cmd = sortedChartCommands[i]!.cmd;
    commandOrderMap.set(cmd.id, i);
    if (cmd.input_f < 0) continue;
    if (emittedCommandIds.has(cmd.id) || skippedCommandIds.has(cmd.id)) continue;
    let list = eventsByFrame.get(cmd.input_f);
    if (!list) {
      list = [];
      eventsByFrame.set(cmd.input_f, list);
    }
    const isMoveCmd = cmd.action_id === 'move';
    const actionSpec = isMoveCmd
      ? undefined
      : cmd.actor === 'chief'
        ? master.chiefPotestas[cmd.action_id]?.action
        : master.convicts[cmd.actor]?.actions.find((a) => a.id === cmd.action_id);
    list.push({
      id: `__rejected_probe_${cmd.id}`,
      kind: 'command_input',
      command: cmd,
      actionCategory: isMoveCmd ? 'move' : (actionSpec?.category ?? 'ult'),
      inputLockF: isMoveCmd ? 0 : (actionSpec?.input_lock_f ?? 0),
      cancelGuardF: isMoveCmd ? 0 : (actionSpec?.cancel_guard_f ?? 0),
      cancelMode: isMoveCmd ? 'full_offhand' : (actionSpec?.cancel_mode ?? 'after_lock'),
      abs_f: cmd.input_f,
      sub_f: cmd.sub_f,
      priority: 10,
      seqOrder: 1_000_000 + i,
    });
    dirtyFrames.add(cmd.input_f);
  }
  for (const frameKey of dirtyFrames) {
    const list = eventsByFrame.get(frameKey);
    if (!list || list.length <= 1) continue;
    list.sort((a, b) => {
      if (a.sub_f !== b.sub_f) return a.sub_f - b.sub_f;
      if (a.priority !== b.priority) return a.priority - b.priority;
      if (a.kind === 'command_input' && b.kind === 'command_input') {
        const oa = commandOrderMap.get(a.command.id) ?? a.seqOrder;
        const ob = commandOrderMap.get(b.command.id) ?? b.seqOrder;
        if (oa !== ob) return oa - ob;
      }
      return a.seqOrder - b.seqOrder;
    });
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

  // 遅延活性化キュー（offset_f > 0 のカスタム返還仕様にも対応）
  const scheduledRefundActivations = new Map<number, ScheduledRefundActivation[]>();
  const scheduleRefundActivation = (targetFrame: number, item: ScheduledRefundActivation): void => {
    if (targetFrame < 0 || targetFrame > maxFrame) return;
    let list = scheduledRefundActivations.get(targetFrame);
    if (!list) {
      list = [];
      scheduledRefundActivations.set(targetFrame, list);
    }
    list.push(item);
  };

  // 溢れエネルギーを稼働中の溢れ収集プール（例: L.L. 専属『交響曲第14番』）へ決定論的に蓄積する。
  // 決定論的仕様（未実測細部は pending_verifications へ assumed 登録）：
  // - 1秒（fps = 15F）バケット単位で max_collect_per_sec（例: 3点/秒）上限を管理し、複数味方の同時溢れは unitOrder 順に配分する。
  // - 15fps 単位の端数を切り捨てず保持し、convertRatio（20%/30%/40%）を掛けて maxStorage（6/7/8点）で上限クランプする。
  // - 開幕召喚キャンセル（disabledBySummonCancel）時は収集を完全停止（0）する。
  const feedOverflowCollectors = (sourceUnitId: string, overflowRaw: number, frame: number): void => {
    if (overflowRaw <= 0 || frame < 1 || overflowCollectors.length === 0) return;
    const secBucket = Math.floor((frame - 1) / fps);
    for (const col of overflowCollectors) {
      if (col.disabledBySummonCancel || col.maxStorage <= 0 || col.convertRatio <= 0) continue;
      const eligible =
        col.spec.source_scope === 'team' ||
        (col.spec.source_scope === 'other_allies' && col.unitId !== sourceUnitId) ||
        (col.spec.source_scope === 'self' && col.unitId === sourceUnitId);
      if (!eligible) continue;

      if (col.currentSecBucket !== secBucket) {
        col.currentSecBucket = secBucket;
        col.collectedInCurrentSec = 0;
      }
      const remainingSecBudget = Math.max(0, col.maxCollectPerSec - col.collectedInCurrentSec);
      if (remainingSecBudget <= 1e-9) continue;
      const collectedRaw = Math.min(overflowRaw, remainingSecBudget);
      if (collectedRaw <= 0) continue;

      col.collectedInCurrentSec += collectedRaw;
      col.totalCollectedRaw += collectedRaw;
      col.stored = Math.min(col.maxStorage, col.stored + collectedRaw * col.convertRatio);
    }
  };

  // 通常 EG を上限クランプ付きで加算し、実加算量を返す（超過した溢れ分は collectOverflow 有効時に収集プールへ送る）
  const addStandardEnergy = (
    unitId: string,
    amount: number,
    options?: { frame?: number; collectOverflow?: boolean; allowOverflow?: boolean }
  ): number => {
    const meta = unitMeta[unitId];
    if (!meta || !meta.usesStandardEg || amount === 0) return 0;
    const prev = unitValues[unitId] ?? 0;
    const next = prev + amount;
    const clamped = options?.allowOverflow
      ? Math.max(0, next)
      : meta.max > 0
        ? Math.min(meta.max, Math.max(0, next))
        : Math.max(0, next);
    unitValues[unitId] = clamped;
    if (!options?.allowOverflow && meta.max > 0 && next > meta.max && options?.collectOverflow && options.frame !== undefined) {
      feedOverflowCollectors(unitId, next - meta.max, options.frame);
    }
    return Math.max(0, clamped - prev);
  };

  const actionViolations: ActionResourceViolation[] = [];
  const resourceShortfalls: ResourceShortfallRecord[] = [];
  const rejectedCommands: RejectedCommandRecord[] = [];
  const moveGainEvents: MoveCountGainRecord[] = [];
  const frames: CompactResourceFrame[] = new Array(maxFrame + 1);

  const maxMoves: number | null =
    stage.move_limit !== undefined ? Math.max(0, Math.floor(stage.move_limit)) : null;
  const initialMoves: number | null = resolveStageInitialMoves(stage);
  const moveRestriction: MoveRestrictionInfo | null = resolveStageMoveRestriction(stage);
  let remainingMoves: number | null = initialMoves;
  let usedMoves = 0;
  let recoveredMoves = 0;

  // 移動範囲制限＆不可分 2 人スワップ判定のためのリアルタイム味方座標マップ（不発移動では更新しない）
  const liveUnitPositions = new Map<string, GridPos>();
  for (const [uid, pos] of Object.entries(chart.initial_positions)) {
    liveUnitPositions.set(uid, { x: pos.x, y: pos.y });
  }
  interface LiveAllySummonEntry {
    instanceId: string;
    sourceUnitId: string;
    summonId: string;
    pos: GridPos;
    movable: boolean;
  }
  const liveAllySummonsByKey = new Map<string, LiveAllySummonEntry[]>();
  const getActiveAllySummon = (
    ownerUnitId: string,
    summonId: string
  ): LiveAllySummonEntry | null => {
    const list = liveAllySummonsByKey.get(`summon:${ownerUnitId}:${summonId}`);
    if (!list || list.length === 0) return null;
    return list[list.length - 1] ?? null;
  };
  const getLiveMoverPos = (cmd: Pick<ChartCommand, 'actor' | 'summon_id'>): GridPos | null => {
    if (cmd.summon_id) {
      const entry = getActiveAllySummon(cmd.actor, cmd.summon_id);
      return entry ? entry.pos : null;
    }
    return liveUnitPositions.get(cmd.actor) ?? { x: 0, y: 0 };
  };
  const setLiveMoverPos = (
    cmd: Pick<ChartCommand, 'actor' | 'summon_id'>,
    pos: GridPos
  ): void => {
    if (cmd.summon_id) {
      const entry = getActiveAllySummon(cmd.actor, cmd.summon_id);
      if (entry) {
        entry.pos = { x: pos.x, y: pos.y };
      }
      return;
    }
    liveUnitPositions.set(cmd.actor, { x: pos.x, y: pos.y });
  };
  const samePos = (a: GridPos | undefined, b: GridPos | undefined): boolean =>
    Boolean(a && b && a.x === b.x && a.y === b.y);

  let chiefEnergy = chiefInitialEnergy;
  let chiefOverlimitGauge = 0;
  let chiefOverlimitTotalGained = 0;
  let chiefOverlimitConversions = 0;

  // アクション使用回数・CT 追跡用カウンタ
  const actionUseCounts = new Map<string, number>();
  const actionLastUsedF = new Map<string, number>();

  // 未返還の対象必殺技履歴（後出し Retroactive Window 判定用）
  const recentEligibleUlts: EligibleUltCastRecord[] = [];

  // 正本式: refund = ultCost × bearerEnergyRecoveryRateBonus × ecbScale
  // 返還後は対象リソース（通常 EG は対象キャラの上限、局長 EG は chiefMaxEnergy）で上限クランプする。
  const executeUltEnergyRefund = (
    rt: UltEnergyRefundRuntimeState,
    ultRec: EligibleUltCastRecord,
    applyF: number,
    applySubF: number,
    isRetroactive: boolean,
    retroactiveDelayF: number
  ): void => {
    const regenInfo = resolveUnitEnergyRegenAt(rt.bearerId, applyF);
    const bearerBonus = Math.max(0, regenInfo.totalBonus);
    const rawRefund = ultRec.cost * bearerBonus * rt.ecbScale;

    let applied = 0;
    let targetUnitId = ultRec.actor;
    if (ultRec.costResource === 'energy') {
      applied = addStandardEnergy(ultRec.actor, rawRefund, {
        frame: applyF,
        collectOverflow: true,
      });
    } else if (ultRec.costResource === 'chief_energy') {
      targetUnitId = 'chief';
      const before = chiefEnergy;
      chiefEnergy = Math.min(chiefMaxEnergy, Math.max(0, chiefEnergy + rawRefund));
      applied = Math.max(0, chiefEnergy - before);
    }

    gainEvents.push({
      id: nextGainEventId('ult_refund'),
      kind: 'ult_energy_refund',
      abs_f: applyF,
      sub_f: applySubF,
      priority: 50,
      sourceUnitId: rt.bearerId,
      targetUnitId,
      triggerActorId: ultRec.actor,
      resource: ultRec.costResource,
      amount: roundResource(rawRefund),
      appliedAmount: roundResource(applied),
      specId: rt.spec.id,
      triggerCommandId: ultRec.commandId,
      triggerActionId: ultRec.actionId,
      activationCommandId: rt.lastActivationCommandId ?? undefined,
      activationActionId: rt.lastActivationActionId ?? undefined,
      ultCost: ultRec.cost,
      bearerEnergyRecoveryRateBonus: roundResource(bearerBonus),
      bearerBonusBreakdown: regenInfo.breakdown.map((b) => ({ ...b })),
      ecbScale: rt.ecbScale,
      isRetroactive,
      retroactiveDelayF,
      retroactiveWindowF: rt.spec.retroactive_window_f,
    });
  };

  // 【人道陣】活性化＋専属【活性化-人印】チャージ生成およびシビアな後出し返還判定
  const activateUltEnergyRefund = (
    rt: UltEnergyRefundRuntimeState,
    actF: number,
    actSubF: number,
    commandId: string,
    actionId: string,
    durationF: number
  ): void => {
    // (a) 活性化中のエネルギー回復速度アップ（P1 活性化 150F 等：専属 Lv0 でも発動）
    if (rt.spec.activation_regen_bonus) {
      const arb = rt.spec.activation_regen_bonus;
      const val = resolveLevelScaledValue(arb.value, arb.values_by_level, arb.skill_slot, rt.entry);
      const key = `${rt.bearerId}:${arb.id}`;
      activeTimedRegenBonuses.set(key, {
        key,
        id: arb.id,
        label: arb.label,
        sourceUnitId: rt.bearerId,
        scope: arb.scope,
        value: val,
        stacks: 1,
        expiresAtF: actF + durationF,
      });
    }

    // (b) 専属解放済みなら 1 回の活性化につき max_refunds_per_activation 回（既定 1 回）の返還チャージを付与
    if (!rt.ecbUnlocked || rt.ecbScale <= 0) {
      return;
    }

    rt.remainingCharges = rt.spec.max_refunds_per_activation;
    rt.expiresAtF = actF + durationF;
    rt.lastActivationCommandId = commandId;
    rt.lastActivationActionId = actionId;
    rt.lastActivationF = actF;

    // (c) 後出し返還（Retroactive Window）：
    //     未返還の直前必殺 (castF, castSubF) が以下のいずれかを満たせば直近から遡及返還を実行しチャージ消費
    //     1. 同一実フレーム actF === castF（時停連続入力の直前 sub_f）
    //     2. 0 < actF - castF <= retroactive_window_f（既定 6F = 0.40s）
    const windowF = rt.spec.retroactive_window_f;
    for (let i = recentEligibleUlts.length - 1; i >= 0 && rt.remainingCharges > 0; i -= 1) {
      const rec = recentEligibleUlts[i]!;
      if (rec.refunded) continue;
      if (!rt.eligibleTargetSet.has(rec.actor)) continue;
      if (!rt.eligibleResources.has(rec.costResource)) continue;
      const delayF = actF - rec.castF;
      const isSameFrame = delayF === 0;
      const isWithinWindow = delayF > 0 && delayF <= windowF;
      if (!isSameFrame && !isWithinWindow) continue;

      executeUltEnergyRefund(rt, rec, actF, actSubF, true, delayF);
      rec.refunded = true;
      rt.remainingCharges -= 1;
    }
  };

  for (let f = 0; f <= maxFrame; f += 1) {
    // 1. フレーム進行に伴う自然回復・周期回復・限界突破共有プール蓄積・晴れ空の霧トリガー処理（f >= 1）
    if (f >= 1) {
      // フレーム f 開始時点の各ユニット動的回能速度倍率を算出
      const frameRegenMult = new Map<string, number>();
      for (const uid of unitOrder) {
        frameRegenMult.set(uid, resolveUnitEnergyRegenAt(uid, f).multiplier);
      }

      // (a) キャラ別自然回復・書籍周期回復
      // passiveEnergyRegenPerSec === 0 の攻撃回復型（例: ラビリンス）は回能速度バフ下でも 0 * rate = 0 を維持
      // バフ継続中の自然 EG 回復停止ウィンドウ（pause_passive_energy_regen）中は自然回復のみスキップ（外部供給は通常通り受取）
      for (const uid of unitOrder) {
        const meta = unitMeta[uid]!;
        const regenMult = frameRegenMult.get(uid) ?? 1;
        if (meta.usesStandardEg) {
          const pauseWindows = passiveRegenPauseWindowsByUnit.get(uid);
          const isPassivePaused =
            pauseWindows !== undefined &&
            pauseWindows.some((w) => f > w.startF && f <= w.endF);
          if (meta.passiveEnergyRegenPerSec > 0 && !isPassivePaused) {
            addStandardEnergy(uid, (meta.passiveEnergyRegenPerSec / fps) * regenMult, {
              frame: f,
              collectOverflow: true,
            });
          }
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
      //     あわせてチーム共有（既定）／個人累計の限界突破値増分を時系列順で『晴れ空の霧』等トリガーへ反映する
      if (isOverlimitEquipped) {
        let framePoolGain = 0;
        const frameGainByUnit = new Map<string, number>();
        for (const uid of unitOrder) {
          const meta = unitMeta[uid]!;
          if (meta.overlimitGainPerSec <= 0) continue;
          const regenMult = frameRegenMult.get(uid) ?? 1;
          const delta = (meta.overlimitGainPerSec * regenMult) / fps;
          perUnitOverlimitGained[uid] = (perUnitOverlimitGained[uid] ?? 0) + delta;
          chiefOverlimitTotalGained += delta;
          framePoolGain += delta;
          frameGainByUnit.set(uid, delta);
        }

        // 限界突破値累計トリガー（例: 晴れ空の霧 チーム累計200点毎に装備者エネ+4・CT 75F）
        // 実機検証済み仕様：
        // - scope: 'team'（既定）はチーム全体（共有プール）の獲得増分でカウントするため、
        //   限界突破値を稼がない味方が装備していても別味方の獲得分で装備者自身の通常 EG が回復する。
        // - 局長 EG 上限（10/10）到達で局長 EG への変換が停止している間も継続加算・発動する。
        // - 複数味方が同時装備している場合も、各自独立の進捗カウンタ・CT 75F で動作する。
        // 未実測仮置き（pending_verifications 登録済み）：
        // - CT 75F 中に 200 点へ到達・超過した場合の端数繰り越しと CT 明け再発火タイミング細部。
        if (framePoolGain > 0 && overlimitTriggersByUnit.size > 0) {
          for (const uid of unitOrder) {
            const meta = unitMeta[uid];
            if (!meta || !meta.usesStandardEg) continue;
            const unitTriggers = overlimitTriggersByUnit.get(uid);
            if (!unitTriggers) continue;
            const unitDelta = frameGainByUnit.get(uid) ?? 0;

            for (const trig of unitTriggers) {
              const triggerDelta = trig.scope === 'self' ? unitDelta : framePoolGain;
              if (triggerDelta <= 0) continue;
              trig.accumulated += triggerDelta;
              const isOffCooldown =
                trig.lastTriggerF === null || f - trig.lastTriggerF >= trig.cooldownF;
              if (trig.accumulated + 1e-9 >= trig.threshold && isOffCooldown) {
                trig.accumulated = Math.max(0, trig.accumulated - trig.threshold);
                trig.lastTriggerF = f;
                trig.triggerCount += 1;
                const applied = addStandardEnergy(uid, trig.energyGain, {
                  frame: f,
                  collectOverflow: true,
                });
                gainEvents.push({
                  id: nextGainEventId('ol_cb'),
                  kind: 'overlimit_crimebrand',
                  abs_f: f,
                  sub_f: 0,
                  priority: 50,
                  sourceUnitId: uid,
                  targetUnitId: uid,
                  resource: 'energy',
                  amount: trig.energyGain,
                  appliedAmount: roundResource(applied),
                  crimebrandId: trig.crimebrandId,
                  overlimitScope: trig.scope,
                  overlimitThreshold: trig.threshold,
                  overlimitCooldownF: trig.cooldownF,
                });
              }
            }
          }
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

    // 2. このフレームに予定されていた周期エネルギー回復ティック・遅延活性化を反映
    const periodicTicks = scheduledPeriodicEnergy.get(f);
    if (periodicTicks) {
      for (const tick of periodicTicks) {
        addStandardEnergy(tick.unitId, tick.amount, {
          frame: f,
          collectOverflow: true,
        });
      }
    }

    const delayedActivations = scheduledRefundActivations.get(f);
    if (delayedActivations) {
      for (const act of delayedActivations) {
        const rt = ultRefundByBearer.get(act.bearerId);
        if (rt) {
          activateUltEnergyRefund(rt, f, act.sub_f, act.commandId, act.actionId, act.durationF);
        }
      }
    }

    // 3. このフレームのタイムラインイベントを厳密ソート順 (abs_f, sub_f, priority) に処理
    const frameEvents = eventsByFrame.get(f);
    if (frameEvents) {
      let handledSwapMoveIds: Set<string> | null = null;
      for (let evIdx = 0; evIdx < frameEvents.length; evIdx += 1) {
        const ev = frameEvents[evIdx]!;

        if (ev.kind === 'ally_summon_spawn' || ev.kind === 'enemy_summon_spawn') {
          incrementActiveSummon(ev.sourceUnitId, ev.summonId);
          if (ev.kind === 'ally_summon_spawn') {
            const key = `summon:${ev.sourceUnitId}:${ev.summonId}`;
            const list = liveAllySummonsByKey.get(key) ?? [];
            if (!list.some((item) => item.instanceId === ev.summonInstanceId)) {
              list.push({
                instanceId: ev.summonInstanceId,
                sourceUnitId: ev.sourceUnitId,
                summonId: ev.summonId,
                pos: { x: ev.pos.x, y: ev.pos.y },
                movable: Boolean(ev.movable),
              });
              liveAllySummonsByKey.set(key, list);
            }
          }
          continue;
        }

        if (ev.kind === 'ally_summon_despawn' || ev.kind === 'enemy_summon_despawn') {
          decrementActiveSummon(ev.sourceUnitId, ev.summonId);
          if (ev.kind === 'ally_summon_despawn') {
            const key = `summon:${ev.sourceUnitId}:${ev.summonId}`;
            const list = liveAllySummonsByKey.get(key);
            if (list) {
              const idx = list.findIndex((item) => item.instanceId === ev.summonInstanceId);
              if (idx >= 0) {
                list.splice(idx, 1);
              }
            }
          }
          continue;
        }

        if (ev.kind === 'move_count_gain') {
          if (maxMoves !== null && remainingMoves !== null) {
            const before = remainingMoves;
            const next = before + ev.amount;
            const after = ev.allowOverflow
              ? Math.max(0, next)
              : Math.min(maxMoves, Math.max(0, next));
            const applied = Math.max(0, after - before);
            remainingMoves = after;
            recoveredMoves += applied;
            moveGainEvents.push({
              id: ev.id,
              sourceType: ev.sourceType,
              sourceId: ev.sourceId,
              sourceUnitId: ev.sourceUnitId,
              crimebrandId: ev.crimebrandId,
              commandId: ev.commandId,
              actionId: ev.actionId,
              abs_f: ev.abs_f,
              sub_f: ev.sub_f,
              priority: ev.priority,
              amount: ev.amount,
              appliedAmount: applied,
              allowOverflow: ev.allowOverflow,
              label: ev.label,
            });
          }
          continue;
        }

        if (ev.kind === 'command_input') {
          const cmd = ev.command;
          if (skippedCommandIds.has(cmd.id)) {
            continue;
          }

          if (cmd.action_id === 'move') {
            if (handledSwapMoveIds?.has(cmd.id)) {
              continue;
            }
            const moverKeyA = getCommandMoverKey(cmd);

            // (0) 味方召喚物移動コマンドの前提チェック（movable: true かつ現在戦場に存在していること）
            if (cmd.summon_id) {
              const activeSummonA = getActiveAllySummon(cmd.actor, cmd.summon_id);
              const specA = resolveConvictSummonSpec(master.convicts[cmd.actor], cmd.summon_id);
              const specMovable = activeSummonA ? activeSummonA.movable : Boolean(specA?.movable);
              if (!specMovable) {
                rejectedCommands.push({
                  kind: 'summon_move_invalid',
                  commandId: cmd.id,
                  actor: cmd.actor,
                  summonId: cmd.summon_id,
                  actionId: cmd.action_id,
                  abs_f: cmd.input_f,
                  sub_f: cmd.sub_f,
                  resource: 'none',
                  required: 0,
                  available: remainingMoves ?? 0,
                  deficit: 0,
                  reason: 'summon_not_movable',
                  ...(activeSummonA ? { fromPos: { ...activeSummonA.pos } } : {}),
                  ...(cmd.target_pos ? { toPos: { ...cmd.target_pos } } : {}),
                });
                continue;
              }
              if (!activeSummonA) {
                rejectedCommands.push({
                  kind: 'summon_move_invalid',
                  commandId: cmd.id,
                  actor: cmd.actor,
                  summonId: cmd.summon_id,
                  actionId: cmd.action_id,
                  abs_f: cmd.input_f,
                  sub_f: cmd.sub_f,
                  resource: 'none',
                  required: 0,
                  available: remainingMoves ?? 0,
                  deficit: 0,
                  reason: 'summon_not_active',
                  ...(cmd.target_pos ? { toPos: { ...cmd.target_pos } } : {}),
                });
                continue;
              }
            }

            const fromA = getLiveMoverPos(cmd) ?? { x: 0, y: 0 };
            const toA = cmd.target_pos ?? fromA;

            // 同一フレーム・|sub_f_A - sub_f_B| <= 1 かつ 2 者（味方本体／移動可能味方召喚物）の座標交換となる不可分スワップ相方を検出
            let swapPartner: ChartCommand | null = null;
            if (cmd.target_pos) {
              for (let j = evIdx + 1; j < frameEvents.length; j += 1) {
                const cand = frameEvents[j];
                if (!cand || cand.kind !== 'command_input') continue;
                const cmdB = cand.command;
                const moverKeyB = getCommandMoverKey(cmdB);
                if (
                  cmdB.action_id !== 'move' ||
                  moverKeyB === moverKeyA ||
                  !cmdB.target_pos ||
                  skippedCommandIds.has(cmdB.id) ||
                  handledSwapMoveIds?.has(cmdB.id) ||
                  Math.abs(cmdB.sub_f - cmd.sub_f) > 1
                ) {
                  continue;
                }
                if (cmdB.summon_id) {
                  const activeSummonB = getActiveAllySummon(cmdB.actor, cmdB.summon_id);
                  if (!activeSummonB || !activeSummonB.movable) {
                    continue;
                  }
                }
                const fromB = getLiveMoverPos(cmdB);
                if (!fromB) continue;
                const isStandardSwap =
                  !samePos(fromA, fromB) &&
                  samePos(cmd.target_pos, fromB) &&
                  samePos(cmdB.target_pos, fromA);
                const isReturnSwap =
                  !samePos(fromA, fromB) &&
                  cmdB.sub_f === cmd.sub_f + 1 &&
                  samePos(cmd.target_pos, fromA) &&
                  samePos(cmdB.target_pos, fromB);
                if (isStandardSwap || isReturnSwap) {
                  swapPartner = cmdB;
                  break;
                }
              }
            }

            // (1) 移動回数上限チェック（残 0 時は消費せず完全不発・2者スワップ時はペア同時不発）
            if (maxMoves !== null && remainingMoves !== null && remainingMoves < 1) {
              rejectedCommands.push({
                kind: 'move_count',
                commandId: cmd.id,
                actor: cmd.actor,
                ...(cmd.summon_id ? { summonId: cmd.summon_id } : {}),
                actionId: cmd.action_id,
                abs_f: cmd.input_f,
                sub_f: cmd.sub_f,
                resource: 'none',
                required: 1,
                available: remainingMoves,
                deficit: 1,
                reason: 'insufficient_move_count',
                fromPos: { ...fromA },
                toPos: { ...toA },
                ...(swapPartner
                  ? {
                      swapPartnerCommandId: swapPartner.id,
                      swapPartnerActor: swapPartner.actor,
                      ...(swapPartner.summon_id
                        ? { swapPartnerSummonId: swapPartner.summon_id }
                        : {}),
                    }
                  : {}),
              });
              if (swapPartner) {
                if (!handledSwapMoveIds) handledSwapMoveIds = new Set<string>();
                handledSwapMoveIds.add(swapPartner.id);
                const fromB = getLiveMoverPos(swapPartner) ?? { x: 0, y: 0 };
                const toB = swapPartner.target_pos ?? fromB;
                rejectedCommands.push({
                  kind: 'move_count',
                  commandId: swapPartner.id,
                  actor: swapPartner.actor,
                  ...(swapPartner.summon_id ? { summonId: swapPartner.summon_id } : {}),
                  actionId: swapPartner.action_id,
                  abs_f: swapPartner.input_f,
                  sub_f: swapPartner.sub_f,
                  resource: 'none',
                  required: 1,
                  available: remainingMoves,
                  deficit: 1,
                  reason: 'insufficient_move_count',
                  fromPos: { ...fromB },
                  toPos: { ...toB },
                  swapPartnerCommandId: cmd.id,
                  swapPartnerActor: cmd.actor,
                  ...(cmd.summon_id ? { swapPartnerSummonId: cmd.summon_id } : {}),
                  isSwapSecondary: true,
                });
              }
              continue;
            }

            // (2) 移動範囲制限チェック（操作主体先頭側の fromA -> toA が制限外ならペアごと完全不発・回数非消費）
            if (moveRestriction && !isMoveTargetAllowedByRestriction(stage, fromA, toA)) {
              rejectedCommands.push({
                kind: 'move_restriction',
                commandId: cmd.id,
                actor: cmd.actor,
                ...(cmd.summon_id ? { summonId: cmd.summon_id } : {}),
                actionId: cmd.action_id,
                abs_f: cmd.input_f,
                sub_f: cmd.sub_f,
                resource: 'none',
                required: 0,
                available: remainingMoves ?? 0,
                deficit: 0,
                reason: 'move_out_of_restricted_range',
                fromPos: { ...fromA },
                toPos: { ...toA },
                moveRestriction,
                ...(swapPartner
                  ? {
                      swapPartnerCommandId: swapPartner.id,
                      swapPartnerActor: swapPartner.actor,
                      ...(swapPartner.summon_id
                        ? { swapPartnerSummonId: swapPartner.summon_id }
                        : {}),
                    }
                  : {}),
              });
              if (swapPartner) {
                if (!handledSwapMoveIds) handledSwapMoveIds = new Set<string>();
                handledSwapMoveIds.add(swapPartner.id);
                const fromB = getLiveMoverPos(swapPartner) ?? { x: 0, y: 0 };
                const toB = swapPartner.target_pos ?? fromB;
                rejectedCommands.push({
                  kind: 'move_restriction',
                  commandId: swapPartner.id,
                  actor: swapPartner.actor,
                  ...(swapPartner.summon_id ? { summonId: swapPartner.summon_id } : {}),
                  actionId: swapPartner.action_id,
                  abs_f: swapPartner.input_f,
                  sub_f: swapPartner.sub_f,
                  resource: 'none',
                  required: 0,
                  available: remainingMoves ?? 0,
                  deficit: 0,
                  reason: 'move_out_of_restricted_range',
                  fromPos: { ...fromB },
                  toPos: { ...toB },
                  moveRestriction,
                  swapPartnerCommandId: cmd.id,
                  swapPartnerActor: cmd.actor,
                  ...(cmd.summon_id ? { swapPartnerSummonId: cmd.summon_id } : {}),
                  isSwapSecondary: true,
                });
              }
              continue;
            }

            // (3) 移動／不可分 2 者スワップ成立：ペア全体で 1 消費し、現在座標を更新
            usedMoves += 1;
            if (maxMoves !== null && remainingMoves !== null) {
              remainingMoves = Math.max(0, remainingMoves - 1);
            }
            setLiveMoverPos(cmd, toA);
            if (swapPartner) {
              if (!handledSwapMoveIds) handledSwapMoveIds = new Set<string>();
              handledSwapMoveIds.add(swapPartner.id);
              const toB = swapPartner.target_pos ?? fromA;
              setLiveMoverPos(swapPartner, toB);
            }
            continue;
          }

          if (cmd.actor === 'chief') {
            const chiefPot = master.chiefPotestas[cmd.action_id];
            const action = chiefPot?.action;
            const trackKey = `chief:${cmd.action_id}`;

            // 局長 EG 充足チェックを最優先で実行（不足時は非消費＋完全不発：回数・CT・on_potestas 回能バフも一切発火させない）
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

            if (spendEg > 0 && chiefEnergy + 1e-6 < spendEg) {
              const shortfall: ResourceShortfallRecord = {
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
              };
              resourceShortfalls.push(shortfall);
              rejectedCommands.push({
                ...shortfall,
                reason: 'insufficient_resource',
              });
              continue;
            }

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

            // 局長 EG 消費（充足確認済みのため実消費分のみ減算）
            if (spendEg > 0) {
              chiefEnergy = Math.max(0, chiefEnergy - spendEg);
            }

            // 局長権能トリガー型・時限エネルギー回復速度アップ（例: L.L. P2『再接続』120F）を発火
            for (const item of convictRegenBonuses) {
              if (item.spec.trigger_on !== 'on_potestas') continue;
              const dur = item.spec.duration_f ?? 120;
              const maxStacks = item.spec.max_stacks ?? 1;
              const key = `${item.sourceUnitId}:${item.spec.id}`;
              const existing = activeTimedRegenBonuses.get(key);
              const isStillActive = existing !== undefined && f < existing.expiresAtF;
              const nextStacks = isStillActive
                ? Math.min(maxStacks, existing.stacks + 1)
                : 1;
              const nextExpires =
                isStillActive && !item.spec.refresh_on_add ? existing.expiresAtF : f + dur;
              activeTimedRegenBonuses.set(key, {
                key,
                id: item.spec.id,
                label: item.spec.label,
                sourceUnitId: item.sourceUnitId,
                scope: item.spec.scope,
                value: item.resolvedValue * nextStacks,
                stacks: nextStacks,
                expiresAtF: nextExpires,
              });
              if (!triggeredTimedRegenMap.has(key)) {
                triggeredTimedRegenMap.set(key, {
                  unitId: item.sourceUnitId,
                  bonusId: item.spec.id,
                  verificationId: item.spec.verification_id,
                });
              }
            }
            continue;
          }

          // 味方コンビクトのコマンド処理
          const convict = master.convicts[cmd.actor];
          const action = convict?.actions.find((a) => a.id === cmd.action_id);
          if (!action) continue;

          // (1) 消費リソース充足チェック（不足時は非消費＋完全不発：回数・CT・法陣切替・返還・曜再満タンを一切発火させない）
          const costResource = resolveActionCostResource(action, convict);
          const cost = resolveActionEnergyCost(action, rosterById.get(cmd.actor), convict);
          if (cost > 0 && costResource !== 'none') {
            if (costResource === 'chief_energy') {
              if (chiefEnergy + 1e-6 < cost) {
                const shortfall: ResourceShortfallRecord = {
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
                };
                resourceShortfalls.push(shortfall);
                rejectedCommands.push({
                  ...shortfall,
                  reason: 'insufficient_resource',
                });
                continue;
              }
              chiefEnergy = Math.max(0, chiefEnergy - cost);
            } else {
              const avail = unitValues[cmd.actor] ?? 0;
              if (avail + 1e-6 < cost) {
                const shortfall: ResourceShortfallRecord = {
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
                };
                resourceShortfalls.push(shortfall);
                rejectedCommands.push({
                  ...shortfall,
                  reason: 'insufficient_resource',
                });
                continue;
              }
              unitValues[cmd.actor] = Math.max(0, avail - cost);
            }
          }

          // スキル効果による自己移動（moves_to_target: true）は移動回数 0 消費かつ移動制限対象外だが、
          // 後続の通常移動の現在座標起点・スワップ判定と整合させるためリアルタイム座標マップへ反映する
          if (action.moves_to_target && cmd.target_pos) {
            const fromPos = liveUnitPositions.get(cmd.actor) ?? { x: 0, y: 0 };
            const toPos = { x: cmd.target_pos.x, y: cmd.target_pos.y };
            if (!samePos(fromPos, toPos)) {
              let displacedAllyId: string | null = null;
              for (const [otherId, pos] of liveUnitPositions.entries()) {
                if (otherId !== cmd.actor && samePos(pos, toPos)) {
                  displacedAllyId = otherId;
                  break;
                }
              }
              liveUnitPositions.set(cmd.actor, { ...toPos });
              if (displacedAllyId) {
                liveUnitPositions.set(displacedAllyId, { ...fromPos });
              }
            }
          }

          // (2) 回数上限・クールタイムチェック（実発動時のみ使用回数・CT を記録）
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

          // (3) 法陣切替による常駐回能バフの ON / OFF 更新（例: 人道陣⇔天道陣・地道陣、4枷は常駐維持）
          for (const item of convictRegenBonuses) {
            if (item.sourceUnitId !== cmd.actor || item.isPermanent) continue;
            const key = `${item.sourceUnitId}:${item.spec.id}`;
            if (item.spec.reactivated_by_actions?.includes(cmd.action_id)) {
              arrayBonusActive.set(key, true);
            } else if (item.spec.deactivated_by_actions?.includes(cmd.action_id)) {
              arrayBonusActive.set(key, false);
            }
          }

          // (3.5) バフ継続中の自然 EG 回復停止ウィンドウ登録（再構築 action_patches.allow_passive_energy_regen_during_buff で解除可）
          const actorReforge = resolvedReforgeByUnit.get(cmd.actor);
          if (!allowsPassiveEnergyRegenDuringBuff(action.id, actorReforge)) {
            const castDelayF = action.cast_delay_frames ?? 0;
            for (const step of action.events) {
              const stepOffsetF = step.timing.mode === 'fixed' ? step.timing.offset_f : 0;
              const startF = cmd.input_f + castDelayF + stepOffsetF;
              for (const eff of step.effects) {
                if (
                  eff.type === 'buff' &&
                  (eff.modifier.pause_passive_energy_regen === true ||
                    action.pause_passive_energy_regen === true) &&
                  (eff.modifier.scope === 'self' || eff.modifier.scope === 'ally')
                ) {
                  const dur = eff.modifier.duration_f;
                  const endF =
                    dur !== undefined && dur < 9999 ? startF + dur : Number.POSITIVE_INFINITY;
                  const windows = passiveRegenPauseWindowsByUnit.get(cmd.actor) ?? [];
                  windows.push({ startF, endF, actionId: action.id });
                  passiveRegenPauseWindowsByUnit.set(cmd.actor, windows);
                }
              }
            }
          }

          // (4) 必殺エネルギー返還ギミックの活性化処理（例: 霽川 人道陣必殺／4枷他陣必殺）
          const actorRefundState = ultRefundByBearer.get(cmd.actor);
          if (actorRefundState) {
            const matchedActivation = actorRefundState.spec.activation_actions.find(
              (a) =>
                a.action_id === cmd.action_id &&
                matchesEntryRequires(a.requires, actorRefundState.entry)
            );
            if (matchedActivation) {
              if (matchedActivation.offset_f === 0) {
                activateUltEnergyRefund(
                  actorRefundState,
                  cmd.input_f,
                  cmd.sub_f,
                  cmd.id,
                  cmd.action_id,
                  matchedActivation.duration_f
                );
              } else {
                scheduleRefundActivation(cmd.input_f + matchedActivation.offset_f, {
                  bearerId: cmd.actor,
                  commandId: cmd.id,
                  actionId: cmd.action_id,
                  sub_f: cmd.sub_f,
                  durationF: matchedActivation.duration_f,
                });
              }
            }
          }

          // (5) 必殺技発動に対する先出し返還 ＆ 未返還必殺の記録（後出し Retroactive 判定用）
          const isRefundableUltCast =
            cost > 0 &&
            (action.category === 'ult' ||
              (action.category === 'ecb' &&
                (costResource === 'energy' || costResource === 'chief_energy')));
          if (isRefundableUltCast && costResource !== 'none') {
            const ultRec: EligibleUltCastRecord = {
              commandId: cmd.id,
              actor: cmd.actor,
              actionId: cmd.action_id,
              castF: cmd.input_f,
              castSubF: cmd.sub_f,
              costResource,
              cost,
              refunded: false,
            };

            for (const rt of ultRefundStates) {
              if (!rt.ecbUnlocked || rt.ecbScale <= 0) continue;
              if (rt.remainingCharges <= 0 || f >= rt.expiresAtF) continue;
              if (!rt.eligibleTargetSet.has(cmd.actor)) continue;
              if (!rt.eligibleResources.has(costResource)) continue;

              executeUltEnergyRefund(rt, ultRec, cmd.input_f, cmd.sub_f, false, 0);
              ultRec.refunded = true;
              rt.remainingCharges -= 1;
              break;
            }

            if (!ultRec.refunded) {
              recentEligibleUlts.push(ultRec);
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

          // コア破壊時エネルギーリチャージ（例: ラビリンス狂瞳深化『契約終了』）
          // コア残数が > 0 から 0 へ遷移した敵 1 体ごとに core_break_start が 1 件生成されるため、
          // 2 体同時ブレイク時は 2 回発火し最大チャージ上限（例: 2×effectiveUltCost）まで満タン回復する。
          for (const entry of coreBreakRefundEntries) {
            const { unitId: targetUid, spec } = entry;
            const matchesScope =
              spec.trigger_scope === 'any_break' ||
              (spec.trigger_scope === 'self_break' && ev.sourceActor === targetUid);
            if (!matchesScope) continue;
            const targetMeta = unitMeta[targetUid];
            if (!targetMeta || !targetMeta.usesStandardEg) continue;
            const gainAmount =
              spec.mode === 'full_charge' ? targetMeta.chargeCost : (spec.amount ?? 0);
            if (gainAmount <= 0) continue;
            const applied = addStandardEnergy(targetUid, gainAmount, {
              frame: f,
              collectOverflow: true,
            });
            gainEvents.push({
              id: nextGainEventId('cb_break'),
              kind: 'core_break_refund',
              abs_f: ev.abs_f,
              sub_f: ev.sub_f,
              priority: ev.priority,
              sourceUnitId: ev.sourceActor,
              targetUnitId: targetUid,
              resource: 'energy',
              amount: roundResource(gainAmount),
              appliedAmount: roundResource(applied),
              specId: spec.id ?? 'core_break_refund',
              triggerCommandId: ev.sourceCommandId,
              triggerActionId: ev.sourceActionId,
              triggerEnemyId: ev.enemyId,
              ultCost: targetMeta.chargeCost,
            });
          }
          continue;
        }

        if (ev.kind === 'energy_gain') {
          // 刻印イベント起動トリガーおよびコンビクト由来（例: 自傷HP消費しきい値）のエネルギー回復
          const gainKind: ResourceGainEventKind =
            ev.sourceType === 'crimebrand' ? 'crimebrand_trigger' : 'effect_energy';
          const idPrefix = ev.sourceType === 'crimebrand' ? 'cb_trig' : 'eff_eg';
          for (const targetUid of ev.targetUnitIds) {
            const applied = addStandardEnergy(targetUid, ev.amount, {
              frame: f,
              collectOverflow: true,
            });
            if (ev.amount > 0) {
              gainEvents.push({
                id: nextGainEventId(idPrefix),
                kind: gainKind,
                abs_f: ev.abs_f,
                sub_f: ev.sub_f,
                priority: ev.priority,
                sourceUnitId: ev.sourceUnitId,
                targetUnitId: targetUid,
                resource: 'energy',
                amount: roundResource(ev.amount),
                appliedAmount: roundResource(applied),
                crimebrandId: ev.crimebrandId,
              });
            }
          }
          continue;
        }

        if (ev.kind === 'effect_hit') {
          // 通常攻撃（category === 'normal' かつ非 DoT）のダメージ実命中時 EG 獲得（例: ラビリンス +1 EG/hit）
          if (
            ev.effect.type === 'dmg' &&
            ev.actionCategory === 'normal' &&
            !ev.isPeriodicDot &&
            ev.actor !== 'chief'
          ) {
            const actorMeta = unitMeta[ev.actor];
            const hitIds = ev.hitEnemyIds ?? ev.targetEnemyIds;
            const gainAmount =
              ev.autoAttackEnergyGain !== undefined
                ? Math.max(0, ev.autoAttackEnergyGain)
                : (actorMeta?.energyGainOnNormalAttack ?? 0);
            if (
              actorMeta &&
              actorMeta.usesStandardEg &&
              gainAmount > 0 &&
              hitIds.length > 0
            ) {
              const applied = addStandardEnergy(ev.actor, gainAmount, {
                frame: f,
                collectOverflow: true,
              });
              gainEvents.push({
                id: nextGainEventId('aa_eg'),
                kind: 'normal_attack_energy',
                abs_f: ev.abs_f,
                sub_f: ev.sub_f,
                priority: ev.priority,
                sourceUnitId: ev.actor,
                targetUnitId: ev.actor,
                resource: 'energy',
                amount: roundResource(gainAmount),
                appliedAmount: roundResource(applied),
                triggerCommandId: ev.commandId,
                triggerActionId: ev.actionId,
                triggerEnemyId: hitIds[0],
              });
            }
          }

          // ファルル狂熱フォーカス起爆時の固有エネルギー回復（+2）
          if (
            ev.actor === 'falulu' &&
            ev.actionId === 'fal_ecb' &&
            ev.effect.type === 'dmg'
          ) {
            addStandardEnergy('falulu', FALULU_FRENZY_FOCUS_ENERGY_GAIN, {
              frame: f,
              collectOverflow: true,
            });
          }

          if (ev.effect.type === 'energy') {
            const eff = ev.effect;
            const actorEntry = ev.actor === 'chief' ? undefined : rosterById.get(ev.actor);
            const resolvedBaseAmount = resolveEnergyEffectAmount(eff, actorEntry);
            if (ev.lockedPos) {
              // 能力付与など座標ロック型局長権能：空振り（missed）時は非加算、着弾／誤爆時は実着弾味方へ加算
              if (ev.potestasOutcome !== 'missed' && ev.resolvedAllyId) {
                const targetRegen = resolveUnitEnergyRegenAt(ev.resolvedAllyId, f);
                const mult = eff.scales_with_regen ? targetRegen.multiplier : 1;
                const gainVal = resolvedBaseAmount * mult;
                const applied = addStandardEnergy(ev.resolvedAllyId, gainVal, {
                  frame: f,
                  collectOverflow: true,
                  allowOverflow: eff.allow_target_overflow === true,
                });
                gainEvents.push({
                  id: nextGainEventId('eff_eg'),
                  kind: 'effect_energy',
                  abs_f: ev.abs_f,
                  sub_f: ev.sub_f,
                  priority: ev.priority,
                  sourceUnitId: ev.actor,
                  targetUnitId: ev.resolvedAllyId,
                  resource: 'energy',
                  amount: roundResource(gainVal),
                  appliedAmount: roundResource(applied),
                  baseAmount: roundResource(gainVal),
                  triggerCommandId: ev.commandId,
                  triggerActionId: ev.actionId,
                });
              }
            } else {
              let targetIds: string[];
              if (eff.target === 'self') {
                targetIds = ev.actor === 'chief' ? [] : [ev.actor];
              } else if (eff.target === 'target_ally') {
                const validTarget =
                  ev.targetUnit &&
                  rosterById.has(ev.targetUnit) &&
                  !(eff.exclude_self && ev.targetUnit === ev.actor);
                targetIds = validTarget && ev.targetUnit ? [ev.targetUnit] : [];
              } else {
                targetIds = eff.exclude_self
                  ? unitOrder.filter((id) => id !== ev.actor)
                  : [...unitOrder];
              }

              // 溢れ EG 貯蔵プール全量放出（例: L.L. 専属『交響曲第14番』）
              // 対象に通常 EG 使用味方が 1 名以上いる時のみプールを消費して追加供給する
              const collectorRt =
                eff.release_overflow_pool && ev.actor !== 'chief'
                  ? overflowCollectorByUnit.get(ev.actor)
                  : undefined;

              for (const targetUid of targetIds) {
                const targetMeta = unitMeta[targetUid];
                if (!targetMeta || !targetMeta.usesStandardEg) continue;
                const targetRegen = resolveUnitEnergyRegenAt(targetUid, f);
                const mult = eff.scales_with_regen ? targetRegen.multiplier : 1;
                const baseGain = resolvedBaseAmount * mult;
                let overflowRelease = 0;
                if (collectorRt && !collectorRt.disabledBySummonCancel && collectorRt.stored > 0) {
                  overflowRelease = collectorRt.stored;
                  collectorRt.stored = 0;
                  collectorRt.totalReleased += overflowRelease;
                }
                const totalGain = baseGain + overflowRelease;
                if (eff.kind === 'instant_gain') {
                  const applied = addStandardEnergy(targetUid, totalGain, {
                    frame: f,
                    collectOverflow: !eff.release_overflow_pool,
                    allowOverflow: eff.allow_target_overflow === true,
                  });
                  gainEvents.push({
                    id: nextGainEventId('eff_eg'),
                    kind: 'effect_energy',
                    abs_f: ev.abs_f,
                    sub_f: ev.sub_f,
                    priority: ev.priority,
                    sourceUnitId: ev.actor,
                    targetUnitId: targetUid,
                    resource: 'energy',
                    amount: roundResource(totalGain),
                    appliedAmount: roundResource(applied),
                    baseAmount: roundResource(baseGain),
                    ...(overflowRelease > 0
                      ? { overflowReleased: roundResource(overflowRelease) }
                      : {}),
                    triggerCommandId: ev.commandId,
                    triggerActionId: ev.actionId,
                  });
                } else if (eff.kind === 'periodic_gain') {
                  const interval = eff.interval_f ?? 15;
                  const ticks = eff.ticks ?? 1;
                  for (let k = 1; k <= ticks; k += 1) {
                    scheduleEnergyTick(f + interval * k, targetUid, baseGain);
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
    const unitRegenBonusesSnap: Record<string, number> = {};
    for (const uid of unitOrder) {
      unitValuesSnap[uid] = roundResource(unitValues[uid] ?? 0);
      overlimitSnap[uid] = roundResource(perUnitOverlimitGained[uid] ?? 0);
      unitRegenBonusesSnap[uid] = resolveUnitEnergyRegenAt(uid, f).totalBonus;
    }

    let overlimitTriggersSnap: Record<string, OverlimitTriggerStatusSnapshot[]> | undefined;
    if (isOverlimitEquipped && overlimitTriggersByUnit.size > 0) {
      overlimitTriggersSnap = {};
      for (const [uid, trigList] of overlimitTriggersByUnit.entries()) {
        overlimitTriggersSnap[uid] = trigList.map((trig) => ({
          crimebrandId: trig.crimebrandId,
          scope: trig.scope,
          accumulated: roundResource(trig.accumulated),
          threshold: trig.threshold,
          energyGain: trig.energyGain,
          cooldownF: trig.cooldownF,
          remainingCooldownF:
            trig.lastTriggerF !== null && trig.cooldownF > 0
              ? Math.max(0, trig.cooldownF - (f - trig.lastTriggerF))
              : 0,
          triggerCount: trig.triggerCount,
        }));
      }
    }

    let activeRefundSnap: ActiveUltRefundChargeSnapshot[] | undefined;
    if (ultRefundStates.length > 0) {
      const activeList: ActiveUltRefundChargeSnapshot[] = [];
      for (const rt of ultRefundStates) {
        if (!rt.ecbUnlocked || rt.ecbScale <= 0) continue;
        if (rt.remainingCharges <= 0 || f >= rt.expiresAtF) continue;
        const regenInfo = resolveUnitEnergyRegenAt(rt.bearerId, f);
        activeList.push({
          bearerId: rt.bearerId,
          specId: rt.spec.id,
          remainingCharges: rt.remainingCharges,
          maxCharges: rt.spec.max_refunds_per_activation,
          remainingDurationF: Math.max(0, rt.expiresAtF - f),
          bearerEnergyRecoveryRateBonus: roundResource(Math.max(0, regenInfo.totalBonus)),
          bearerBonusBreakdown: regenInfo.breakdown.map((b) => ({ ...b })),
          ecbScale: rt.ecbScale,
          eligibleTargetUnitIds: [...rt.eligibleTargetUnitIds],
          retroactiveWindowF: rt.spec.retroactive_window_f,
        });
      }
      if (activeList.length > 0) {
        activeRefundSnap = activeList;
      }
    }

    let overflowCollectorsSnap: Record<string, OverflowCollectorSnapshot> | undefined;
    if (overflowCollectors.length > 0) {
      overflowCollectorsSnap = {};
      for (const col of overflowCollectors) {
        overflowCollectorsSnap[col.unitId] = {
          specId: col.spec.id,
          stored: roundResource(col.stored),
          maxStorage: col.maxStorage,
          convertRatio: col.convertRatio,
          maxCollectPerSec: col.maxCollectPerSec,
          totalCollectedRaw: roundResource(col.totalCollectedRaw),
          totalReleased: roundResource(col.totalReleased),
          disabledBySummonCancel: col.disabledBySummonCancel,
          ...(col.spec.verification_id ? { verificationId: col.spec.verification_id } : {}),
        };
      }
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
      unitRegenBonuses: unitRegenBonusesSnap,
      remainingMoves,
      usedMoves,
      recoveredMoves,
      ...(overlimitTriggersSnap ? { overlimitTriggersByUnit: overlimitTriggersSnap } : {}),
      ...(overflowCollectorsSnap ? { overflowCollectorsByUnit: overflowCollectorsSnap } : {}),
      ...(activeRefundSnap ? { activeUltRefundCharges: activeRefundSnap } : {}),
    };
  }

  const finalOverlimitGained: Record<string, number> = {};
  for (const uid of unitOrder) {
    finalOverlimitGained[uid] = roundResource(perUnitOverlimitGained[uid] ?? 0);
  }
  const finalOverflowCollectors: Record<string, OverflowCollectorSnapshot> = {};
  for (const col of overflowCollectors) {
    finalOverflowCollectors[col.unitId] = {
      specId: col.spec.id,
      stored: roundResource(col.stored),
      maxStorage: col.maxStorage,
      convertRatio: col.convertRatio,
      maxCollectPerSec: col.maxCollectPerSec,
      totalCollectedRaw: roundResource(col.totalCollectedRaw),
      totalReleased: roundResource(col.totalReleased),
      disabledBySummonCancel: col.disabledBySummonCancel,
      ...(col.spec.verification_id ? { verificationId: col.spec.verification_id } : {}),
    };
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
    rejectedCommands,
    gainEvents,
    maxMoves,
    initialMoves,
    moveRestriction,
    moveGainEvents,
    totalUsedMoves: usedMoves,
    totalRecoveredMoves: recoveredMoves,
    perUnitOverlimitGained: finalOverlimitGained,
    overflowCollectors: finalOverflowCollectors,
    triggeredTimedRegen: Array.from(triggeredTimedRegenMap.values()),
    trackedActions: Array.from(trackedActionsMap.values()),
    unitOrder,
    _frames: frames,
    _unitMeta: unitMeta,
  };
}

// 任意フレームにおける局長 EG・限界突破ゲージ・各味方残量・専属残回数・残 CT・主要回復イベントスナップショットを取得する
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
    const regenBonus = compact?.unitRegenBonuses[uid] ?? meta.initialEnergyRegenMultiplier - 1;
    const currentVal = compact?.unitValues[uid] ?? meta.initialValue;
    const chargesAvailable =
      meta.chargeCost > 0
        ? Math.min(meta.maxCharges, Math.floor((currentVal + 1e-6) / meta.chargeCost))
        : 0;
    const overflowCollector = compact?.overflowCollectorsByUnit?.[uid];
    units[uid] = {
      unitId: uid,
      resource: meta.resource,
      current: currentVal,
      max: meta.max,
      chargeCost: meta.chargeCost,
      maxCharges: meta.maxCharges,
      chargesAvailable,
      initialValue: meta.initialValue,
      passiveEnergyRegenPerSec: meta.passiveEnergyRegenPerSec,
      energyGainOnNormalAttack: meta.energyGainOnNormalAttack,
      energyRegenMultiplier: roundResource(Math.max(0, 1 + regenBonus)),
      energyRecoveryRateBonus: roundResource(regenBonus),
      overlimitGainPerSec: meta.overlimitGainPerSec,
      overlimitGainedCumulative: compact?.perUnitOverlimitGained[uid] ?? 0,
      overlimitCrimebrandTriggers: compact?.overlimitTriggersByUnit?.[uid] ?? [],
      ...(overflowCollector ? { overflowCollector } : {}),
      ...(meta.openingSummonCancelled
        ? { openingSummonCancelled: meta.openingSummonCancelled }
        : {}),
      actions: actionsByUnit.get(uid) ?? [],
      hasShortfallUpToFrame,
      hasViolationUpToFrame,
    };
  }

  const gainEventsUpToFrame = analysis.gainEvents.filter((ev) => ev.abs_f <= safeFrame);
  const gainEventsAtFrame = gainEventsUpToFrame.filter((ev) => ev.abs_f === safeFrame);
  const moveGainEventsUpToFrame = analysis.moveGainEvents.filter((ev) => ev.abs_f <= safeFrame);
  const moveGainEventsAtFrame = moveGainEventsUpToFrame.filter((ev) => ev.abs_f === safeFrame);
  const hasMoveShortfallUpToFrame = analysis.rejectedCommands.some(
    (r) => r.kind === 'move_count' && r.abs_f <= safeFrame
  );
  const hasMoveRestrictionViolationUpToFrame = analysis.rejectedCommands.some(
    (r) => r.kind === 'move_restriction' && r.abs_f <= safeFrame
  );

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
    gainEventsUpToFrame,
    gainEventsAtFrame,
    activeUltRefundCharges: compact?.activeUltRefundCharges ?? [],
    remainingMoves: compact ? compact.remainingMoves : analysis.initialMoves,
    maxMoves: analysis.maxMoves,
    initialMoves: analysis.initialMoves,
    usedMoves: compact?.usedMoves ?? 0,
    recoveredMoves: compact?.recoveredMoves ?? 0,
    moveRestriction: analysis.moveRestriction,
    moveGainEventsUpToFrame,
    moveGainEventsAtFrame,
    hasMoveShortfallUpToFrame,
    hasMoveRestrictionViolationUpToFrame,
  };
}
