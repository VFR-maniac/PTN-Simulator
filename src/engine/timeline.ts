// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { DEFAULT_LOCALE, translate, type Locale } from '../i18n/index.ts';
import { getFootprintTiles } from '../safety/safety_guard.ts';
import {
  getStructuredCrimebrandTriggers,
  resolveActionCostResource,
  resolveEffectiveStateMarkerMaxBearers,
  type ActionSpec,
  type ChartCommand,
  type ChartFile,
  type CrimebrandTriggerActorFilter,
  type CrimebrandTriggerEvent,
  type CrimebrandTriggerTargetScope,
  type DefenseKind,
  type EffectAtom,
  type EnemyInstance,
  type EventBusTopic,
  type GameDataset,
  type GridPos,
  type LocalizedText,
  type MobileTokenSpec,
  type ModifierSourceType,
  type ModifierSpec,
  type PeriodicDotEvaluationMode,
  type PeriodicDotSpec,
  type Requires,
  type RosterEntry,
  type RosterFile,
  type RulesFile,
  type Stage,
  type StateMarkerMassPromoteAction,
  type StateMarkerSpec,
  type Timing,
} from '../schema/index.ts';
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
      fromPos: GridPos;
      toPos: GridPos;
      purpose: ChartCommand['purpose'];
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
      area: string;
      casterPos: GridPos;
      targetPos: GridPos;
      targetUnit?: string;
      affectedTiles: GridPos[];
      targetEnemyIds: string[];
      /** ダメージ命中時に生存・対象可能だった実命中敵 ID（空振り除外） */
      hitEnemyIds?: string[];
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
      kind: 'mark_expire';
      enemyId: string;
      tag: string;
    })
  | (EventOrderKey & {
      id: string;
      kind: 'field_expire';
      fieldInstanceId: string;
      fieldId: string;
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
  /** リソース不足により不発（非消費・効果ゼロ）となったコマンド一覧 */
  rejectedCommands: RejectedCommandRecord[];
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

export function getAreaTiles(area: string, center: GridPos, cols: number, rows: number): GridPos[] {
  const tiles: GridPos[] = [];
  const pushIfValid = (x: number, y: number): void => {
    if (x >= 0 && x < cols && y >= 0 && y < rows) {
      tiles.push({ x, y });
    }
  };

  switch (area) {
    case 'tile':
    case 'target_unit':
    case 'self':
      pushIfValid(center.x, center.y);
      break;
    case 'cross':
    case 'diamond_5':
      pushIfValid(center.x, center.y);
      pushIfValid(center.x - 1, center.y);
      pushIfValid(center.x + 1, center.y);
      pushIfValid(center.x, center.y - 1);
      pushIfValid(center.x, center.y + 1);
      break;
    case 'grid_3x3':
      for (let dx = -1; dx <= 1; dx += 1) {
        for (let dy = -1; dy <= 1; dy += 1) {
          pushIfValid(center.x + dx, center.y + dy);
        }
      }
      break;
    case 'row_col':
      for (let x = 0; x < cols; x += 1) {
        pushIfValid(x, center.y);
      }
      for (let y = 0; y < rows; y += 1) {
        if (y !== center.y) {
          pushIfValid(center.x, y);
        }
      }
      break;
    case 'global':
    case 'all_enemy_tiles':
      for (let x = 0; x < cols; x += 1) {
        for (let y = 0; y < rows; y += 1) {
          tiles.push({ x, y });
        }
      }
      break;
    default:
      pushIfValid(center.x, center.y);
      break;
  }

  return tiles;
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

function resolveTargetEnemyIds(
  waveResolution: StageWaveResolution,
  area: string,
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

  if (area === 'global') {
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
  if (targetUnit && resolvedById[targetUnit] && area === 'tile') {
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
  const roster = dataset.rosters[chart.roster_id];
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

function buildTimelineSinglePass(
  dataset: GameDataset,
  chart: ChartFile,
  stage: Stage,
  roster: RosterFile,
  locale: Locale,
  blockedCommandIds: ReadonlySet<string>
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
  type PendingQueueItem =
    | TimelineEvent
    | InternalDotTickItem
    | InternalMobileTokenTransferItem
    | InternalStateMarkerGrantItem
    | InternalStateMarkerMassPromoteItem
    | InternalStateMarkerMassClearItem;

  const pendingQueue: PendingQueueItem[] = [];
  const skippedSteps: SkippedStepRecord[] = [];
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
        cmd.action_id === 'move' &&
        cmd.input_f <= guard.cancel_until_f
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

  for (const cmd of sortedCommands) {
    if (cmd.action_id === 'move') {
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
        abs_f: cmd.input_f,
        sub_f: cmd.sub_f,
        priority: 10,
        seqOrder: allocSeq(),
      });
      allyPosMap.set(cmd.actor, { ...toPos });
      continue;
    }

    const action = getActionForCommand(dataset, cmd);
    if (!action) {
      continue;
    }

    const rosterEntry = cmd.actor === 'chief' ? undefined : rosterMap.get(cmd.actor);
    const ecbLocked = action.category === 'ecb' && rosterEntry !== undefined && rosterEntry.ecb_level <= 0;
    const actionReq: RequiresCheckResult = ecbLocked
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
    const resolveStepHitF = (timing: Timing): number => {
      const base = resolveHitFrame(timing, cmd.input_f, casterPos, targetPos);
      if (
        chiefPot?.delay_f !== undefined &&
        chiefPot.delay_f > 0 &&
        timing.mode === 'fixed' &&
        timing.offset_f === 0
      ) {
        return cmd.input_f + chiefPot.delay_f;
      }
      return base;
    };

    const firstStep = eligibleSteps[0];
    const firstBaseHitF = firstStep ? resolveStepHitF(firstStep.timing) : cmd.input_f;

    for (const step of eligibleSteps) {
      const stepReq = checkRequires(step.requires, rosterEntry, locale);
      if (!stepReq.satisfied) {
        skippedSteps.push({
          commandId: cmd.id,
          actor: cmd.actor,
          actionId: cmd.action_id,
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

      // snapshot_mode: on_cast_tile の場合は発動フレームの生存敵占有マスをロックする
      let affectedTiles: GridPos[];
      if (step.area === 'all_enemy_tiles') {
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
        affectedTiles = locked.length > 0 ? locked : getAreaTiles('tile', targetPos, stage.grid.cols, stage.grid.rows);
      } else {
        affectedTiles = getAreaTiles(step.area, targetPos, stage.grid.cols, stage.grid.rows);
      }

      const targetEnemyIds = resolveTargetEnemyIds(
        waveResolution,
        step.area,
        affectedTiles,
        cmd.target_unit,
        hitF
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

        pendingQueue.push({
          id: allocId('hit'),
          kind: 'effect_hit',
          commandId: cmd.id,
          actor: cmd.actor,
          actionId: cmd.action_id,
          actionCategory: action.category,
          castAbsF: cmd.input_f,
          castSubF: cmd.sub_f,
          seq: step.seq,
          area: step.area,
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

  const getAliveTargetableEnemyIdsAt = (absF: number): string[] =>
    waveResolution.enemies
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
        if (waveResolution.enemyById[triggerTargetId]) {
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
      liveAllyPosMap.set(ev.actor, { x: ev.toPos.x, y: ev.toPos.y });
      finalEvents.push(ev);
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
      if (ev.resolveEnemiesAtApply && ev.targetScope === 'all_enemies') {
        ev.targetUnitIds = getAliveTargetableEnemyIdsAt(ev.abs_f);
      }
      if (ev.targetUnitIds.length === 0) {
        continue;
      }
      finalEvents.push(ev);
      const isEnemyDebuff =
        ev.targetScope === 'enemy' ||
        ev.targetScope === 'all_enemies' ||
        ev.targetScope === 'target';
      const stateKey = makeBuffStateKey(ev.sourceUnitId, ev.modifier.id, ev.uniqueGroupKey);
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
          const rt = enemyRuntime.get(enemyId);
          if (!rt || rt.defeated || !rt.targetable || rt.coreState !== 'exposed') {
            continue;
          }
          const appliedCoreDmg = Math.min(rt.currentCores, eff.value);
          rt.currentCores = Math.max(0, rt.currentCores - eff.value);
          if (appliedCoreDmg > 0) {
            rt.coreContributors.push({
              commandId: ev.commandId,
              sourceUnitId: ev.actor,
              actionId: ev.actionId,
              castAbsF: ev.castAbsF,
              castSubF: ev.castSubF,
              effectAbsF: ev.abs_f,
              effectSubF: ev.sub_f,
              effectPriority: ev.priority,
              seq: ev.seq,
              coreDamage: appliedCoreDmg,
            });
          }
          if (rt.currentCores === 0) {
            const breakDur = rt.spec.core_spec.break_duration_f;
            rt.coreState = 'broken';
            rt.breakEndF = ev.abs_f + breakDur;
            // 同フレーム pri=30 で即座にブレイク開始イベントを記録
            insertSorted({
              id: allocId('break_start'),
              kind: 'core_break_start',
              enemyId,
              sourceCommandId: ev.commandId,
              sourceActor: ev.actor,
              sourceActionId: ev.actionId,
              sourceCastAbsF: ev.castAbsF,
              sourceCastSubF: ev.castSubF,
              sourceSeq: ev.seq,
              contributors: rt.coreContributors.map((c) => ({ ...c })),
              breakDurationF: breakDur,
              abs_f: ev.abs_f,
              sub_f: ev.sub_f,
              priority: 30,
              seqOrder: allocSeq(),
            });
            insertSorted({
              id: allocId('break_end'),
              kind: 'core_break_end',
              enemyId,
              abs_f: ev.abs_f + breakDur,
              sub_f: 0,
              priority: 9,
              seqOrder: allocSeq(),
            });
          }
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
        const duration = mod.duration_f;
        const expiresAtF =
          duration !== undefined && duration < PERMANENT_DURATION_F ? ev.abs_f + duration : null;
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
        } else if (mod.scope === 'all_enemies') {
          targets = getAliveTargetableEnemyIdsAt(ev.abs_f);
        } else {
          targets = ev.targetEnemyIds.filter((eid) => {
            const rt = enemyRuntime.get(eid);
            return Boolean(rt && !rt.defeated && rt.targetable);
          });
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
    rejectedCommands: [],
  };

  // HP 自傷・吸血・溢れ回復トラッカー稼働編成のみ 15fps 決定論的シミュレーションを実行（非対象編成はゼロコスト通過）
  if (hasHpTrackerMechanics(dataset, roster)) {
    const hpSim = simulateBattleHpAndOverflow(sim, { locale });
    if (hpSim.generatedEvents.length > 0) {
      sim.events = [...sim.events, ...hpSim.generatedEvents].sort(compareEventOrder);
    }
    sim.hpSimulation = hpSim;
  }

  return sim;
}
