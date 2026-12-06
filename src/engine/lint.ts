// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import {
  DEFAULT_LOCALE,
  getTendencyLabel,
  resolveLocalizedText,
  translate,
  type Locale,
} from '../i18n/index.ts';
import { getFootprintTiles } from '../safety/safety_guard.ts';
import {
  canAllyOccupyTile,
  canEnemyOccupyTile,
  getBoardTileType,
  getCommandMoverKey,
  isStageTileInBounds,
  resolveConvictSummonSpec,
  resolveRosterUnitOwnerId,
  type ActionSpec,
  type BoardTileType,
  type ChartCommand,
  type ChartFile,
  type GameDataset,
  type GridPos,
  type ModifierSpec,
} from '../schema/index.ts';
import {
  formatAreaSpecLabel,
  isAreaSpecBoardWide,
  isMoveTargetAllowedByRestriction,
  tilesOverlap,
} from './area.ts';
import { evaluateCondition, extractReferencedTargetMarks } from './expr.ts';
import { buildBattleExprContext, buildUnitExprContext } from './breakdown.ts';
import {
  getAllReforgeUnlockableActionIds,
  isActionLockedByReforge,
  validateUnitReforge,
} from './reforge.ts';
import { analyzeBattleResources } from './resources.ts';
import { getStateAt, type BattleSnapshot } from './state.ts';
import { compareTimePoint, formatRemainingTime } from './time.ts';
import {
  expandDamageTags,
  getEnemyPositionAt,
  toGridPos,
  type SimulationTimeline,
} from './timeline.ts';
import { resolveWaveDisplayName } from './waves.ts';

export type LintSeverity = 'error' | 'warning' | 'info';

export type LintCode =
  | 'INPUT_LOCK_VIOLATION'
  | 'CANCEL_GUARD_VIOLATION'
  | 'GLOBAL_INPUT_GAP_WARNING'
  | 'TARGET_NOT_TARGETABLE'
  | 'CORE_NOT_EXPOSED'
  | 'MISSING_SYNERGY_MARK'
  | 'TARGET_ALREADY_DEFEATED'
  | 'DEFEAT_BEFORE_APPEAR'
  | 'ECB_NOT_UNLOCKED'
  | 'POTESTAS_MISSED'
  | 'POTESTAS_RETARGETED'
  | 'CRIMEBRAND_COPY_LIMIT_EXCEEDED'
  | 'ACTION_MAX_USES_EXCEEDED'
  | 'ACTION_ON_COOLDOWN'
  | 'CHIEF_ENERGY_INSUFFICIENT'
  | 'UNIT_RESOURCE_INSUFFICIENT'
  | 'ALLY_ON_BLOCKED_TILE'
  | 'ENEMY_ON_BLOCKED_TILE'
  | 'OPENING_SUMMON_CANCELLED'
  | 'CAST_CANCELLED_BY_MOVE'
  | 'SUMMON_ON_ALLY_TILE'
  | 'REFORGE_CONFIG_INVALID'
  | 'REFORGE_EX_TENDENCY_MISMATCH'
  | 'REFORGE_COST_EXCEEDED'
  | 'REFORGE_ACTION_LOCKED'
  | 'SAME_FRAME_ACTIVE_COMMAND_CONFLICT'
  | 'INSUFFICIENT_MOVE_COUNT'
  | 'MOVE_OUT_OF_RESTRICTED_RANGE'
  | 'ALLY_SUMMON_MOVE_INVALID';

export interface LintDiagnostic {
  abs_f: number;
  sub_f: number;
  severity: LintSeverity;
  code: LintCode;
  commandId: string;
  actor?: string;
  actionId?: string;
  targetId?: string;
  message: string;
}

interface ActorGuardTracker {
  commandId: string;
  actionId: string;
  inputF: number;
  guardEndF: number;
  cancelMode: ActionSpec['cancel_mode'];
  cancelled: boolean;
}

interface ActorLockTracker {
  commandId: string;
  actionId: string;
  inputF: number;
  lockEndF: number;
}

const SEVERITY_RANK: Record<LintSeverity, number> = {
  error: 0,
  warning: 1,
  info: 2,
};

export type ActiveCommandDatasetLike = Partial<
  Pick<GameDataset, 'convicts' | 'chiefPotestas' | 'stages'>
>;

export interface SameFrameConflictCommandRef {
  /** 元の chart.commands 配列におけるインデックス */
  commandIndex: number;
  command: ChartCommand;
  /** 同一フレーム内の独立能動操作スロット番号（0始まり・2人スワップは同一スロット） */
  slotIndex: number;
  /** 不可分な 2 人スワップの相方コマンド ID（単独操作時は undefined） */
  swapPartnerCommandId?: string;
}

export interface SameFrameActiveCommandConflict {
  frame: number;
  /** 同一フレーム内の独立した能動操作数（2人スワップは1操作として計上） */
  operationCount: number;
  /** 衝突に関与する能動コマンド一覧（元の配列出現順） */
  commands: SameFrameConflictCommandRef[];
}

function sameTilePos(a: GridPos | undefined, b: GridPos | undefined): boolean {
  return Boolean(a && b && a.x === b.x && a.y === b.y);
}

function resolveCommandActionSpec(
  command: Pick<ChartCommand, 'actor' | 'action_id'>,
  dataset?: ActiveCommandDatasetLike | null
): ActionSpec | undefined {
  if (command.actor === 'chief' || command.action_id === 'move') {
    return undefined;
  }
  return dataset?.convicts?.[command.actor]?.actions.find((a) => a.id === command.action_id);
}

function isMoveLikeCommand(
  command: Pick<ChartCommand, 'actor' | 'action_id'>,
  dataset?: ActiveCommandDatasetLike | null
): boolean {
  if (command.actor === 'chief') {
    return false;
  }
  if (command.action_id === 'move') {
    return true;
  }
  return resolveCommandActionSpec(command, dataset)?.category === 'move';
}

// プレイヤーが実機上で手動操作する「能動コマンド」（1フレーム1操作上限の対象）かを判定する単一純粋ヘルパ。
// - 対象（true）: 移動（move / category: 'move'）、局長権能（actor === 'chief'）、必殺（ult）・専属（ecb）・切替（switch）等
// - 除外（false）: 通常攻撃（category: 'normal' / 'normal_attack'）およびパッシブ・開幕自動行動（'passive' / 'opening'）
export function isPlayerActiveCommand(
  command: Pick<ChartCommand, 'actor' | 'action_id'>,
  dataset?: ActiveCommandDatasetLike | null
): boolean {
  if (command.actor === 'chief') {
    return true;
  }
  if (command.action_id === 'move') {
    return true;
  }
  const action = resolveCommandActionSpec(command, dataset);
  if (action) {
    return (
      action.category !== 'normal' &&
      action.category !== 'passive' &&
      action.category !== 'opening'
    );
  }
  if (command.action_id === 'normal_attack') {
    return false;
  }
  return true;
}

// チャート内で同一 input_f にプレイヤーの能動コマンドが 2 操作以上重複しているフレームを
// input_f 昇順で構造化返却する純粋関数。
// 実機で 1 回の D&D 操作として成立する「2人スワップ（連続 sub_f で 2 味方の座標を完全交換）」は
// 単一の能動操作スロットとして扱い、誤検知および自動解消時のスワップ崩壊を防止する。
export function detectSameFrameActiveCommandConflicts(
  chart: Pick<ChartFile, 'initial_positions' | 'commands'> & { stage_id?: string },
  dataset?: ActiveCommandDatasetLike | null
): SameFrameActiveCommandConflict[] {
  if (chart.commands.length < 2) {
    return [];
  }

  interface IndexedCommand {
    commandIndex: number;
    command: ChartCommand;
  }

  const byFrame = new Map<number, IndexedCommand[]>();
  for (let i = 0; i < chart.commands.length; i += 1) {
    const cmd = chart.commands[i]!;
    const bucket = byFrame.get(cmd.input_f);
    if (bucket) {
      bucket.push({ commandIndex: i, command: cmd });
    } else {
      byFrame.set(cmd.input_f, [{ commandIndex: i, command: cmd }]);
    }
  }

  const sortedFrames = Array.from(byFrame.keys()).sort((a, b) => a - b);
  const stage = chart.stage_id ? dataset?.stages?.[chart.stage_id] : undefined;
  const hasMoveRestriction = Boolean(stage?.move_restriction);
  const unitPositions = new Map<string, GridPos>();
  for (const [unitId, pos] of Object.entries(chart.initial_positions)) {
    unitPositions.set(unitId, { x: pos.x, y: pos.y });
  }
  const lastMoveSummonTriggerF = new Map<string, number>();

  const conflicts: SameFrameActiveCommandConflict[] = [];

  for (const frame of sortedFrames) {
    const frameItems = byFrame.get(frame)!;
    const activeItems = frameItems.filter((item) => isPlayerActiveCommand(item.command, dataset));
    const swapPartnerByCmdId = new Map<string, ChartCommand>();
    const swapSecondaryCmdIds = new Set<string>();

    if (activeItems.length >= 2) {
      // 同一フレーム内の独立能動操作スロットを割り当てる（元の配列出現順を保持）
      const slotByLocalIdx = new Array<number>(activeItems.length).fill(-1);
      const partnerIdByLocalIdx = new Array<string | undefined>(activeItems.length).fill(undefined);
      let nextSlotIndex = 0;

      for (let i = 0; i < activeItems.length; i += 1) {
        if (slotByLocalIdx[i] !== -1) {
          continue;
        }
        const itemA = activeItems[i]!;
        const cmdA = itemA.command;
        const currentSlot = nextSlotIndex;
        nextSlotIndex += 1;
        slotByLocalIdx[i] = currentSlot;

        // 2者スワップ（味方本体／移動可能味方召喚物の座標完全交換または同F再スワップ戻し）の不可分相方を探索
        if (isMoveLikeCommand(cmdA, dataset) && cmdA.target_pos) {
          const moverKeyA = getCommandMoverKey(cmdA);
          const fromA = unitPositions.get(moverKeyA);
          if (fromA) {
            for (let j = i + 1; j < activeItems.length; j += 1) {
              if (slotByLocalIdx[j] !== -1) {
                continue;
              }
              const itemB = activeItems[j]!;
              const cmdB = itemB.command;
              const moverKeyB = getCommandMoverKey(cmdB);
              if (
                moverKeyB === moverKeyA ||
                !isMoveLikeCommand(cmdB, dataset) ||
                !cmdB.target_pos ||
                Math.abs(cmdA.sub_f - cmdB.sub_f) > 1
              ) {
                continue;
              }
              const fromB = unitPositions.get(moverKeyB);
              if (!fromB) {
                continue;
              }
              const isStandardSwap =
                !sameTilePos(fromA, fromB) &&
                sameTilePos(cmdA.target_pos, fromB) &&
                sameTilePos(cmdB.target_pos, fromA);
              const isReturnSwap =
                !sameTilePos(fromA, fromB) &&
                cmdB.sub_f === cmdA.sub_f + 1 &&
                sameTilePos(cmdA.target_pos, fromA) &&
                sameTilePos(cmdB.target_pos, fromB);
              if (isStandardSwap || isReturnSwap) {
                slotByLocalIdx[j] = currentSlot;
                partnerIdByLocalIdx[i] = cmdB.id;
                partnerIdByLocalIdx[j] = cmdA.id;
                swapPartnerByCmdId.set(cmdA.id, cmdB);
                swapSecondaryCmdIds.add(cmdB.id);
                break;
              }
            }
          }
        }
      }

      if (nextSlotIndex >= 2) {
        conflicts.push({
          frame,
          operationCount: nextSlotIndex,
          commands: activeItems.map((item, localIdx) => ({
            commandIndex: item.commandIndex,
            command: item.command,
            slotIndex: slotByLocalIdx[localIdx]!,
            swapPartnerCommandId: partnerIdByLocalIdx[localIdx],
          })),
        });
      }
    }

    // このフレームの移動・移動伴う必殺・味方召喚物出現を sub_f 昇順で座標追跡へ反映
    // stage.move_restriction 違反により不発となる移動（および不可分スワップペア）は座標を更新せず、
    // 後続フレームのスワップ認識がズレるのを防止する。
    const orderedForMove = [...frameItems].sort((a, b) =>
      a.command.sub_f !== b.command.sub_f
        ? a.command.sub_f - b.command.sub_f
        : a.commandIndex - b.commandIndex
    );
    const rejectedMoveIdsInFrame = new Set<string>();
    for (const { command } of orderedForMove) {
      if (command.actor === 'chief' || rejectedMoveIdsInFrame.has(command.id)) {
        continue;
      }
      if (command.summon_id) {
        if (command.action_id === 'move' && command.target_pos) {
          const moverKey = getCommandMoverKey(command);
          const prevPos = unitPositions.get(moverKey);
          if (!prevPos) {
            continue;
          }
          if (
            hasMoveRestriction &&
            stage &&
            !swapSecondaryCmdIds.has(command.id) &&
            !isMoveTargetAllowedByRestriction(stage, prevPos, command.target_pos)
          ) {
            rejectedMoveIdsInFrame.add(command.id);
            const partner = swapPartnerByCmdId.get(command.id);
            if (partner) rejectedMoveIdsInFrame.add(partner.id);
            continue;
          }
          unitPositions.set(moverKey, {
            x: command.target_pos.x,
            y: command.target_pos.y,
          });
        }
        continue;
      }
      const action = resolveCommandActionSpec(command, dataset);
      const isSkillMove = Boolean(action?.moves_to_target);
      if (
        command.target_pos &&
        (command.action_id === 'move' || action?.category === 'move' || isSkillMove)
      ) {
        const prevPos = unitPositions.get(command.actor);
        if (
          !isSkillMove &&
          hasMoveRestriction &&
          stage &&
          prevPos &&
          !swapSecondaryCmdIds.has(command.id) &&
          !isMoveTargetAllowedByRestriction(stage, prevPos, command.target_pos)
        ) {
          rejectedMoveIdsInFrame.add(command.id);
          const partner = swapPartnerByCmdId.get(command.id);
          if (partner) rejectedMoveIdsInFrame.add(partner.id);
          continue;
        }
        const nextPos: GridPos = { x: command.target_pos.x, y: command.target_pos.y };
        unitPositions.set(command.actor, nextPos);

        // 移動トリガー味方召喚物（例: ガオ【七星】）の座標も軽量追跡して召喚物スワップを 1 スロット認識する
        if (prevPos && !sameTilePos(prevPos, nextPos) && dataset?.convicts) {
          for (const [ownerId, conv] of Object.entries(dataset.convicts)) {
            if (!unitPositions.has(ownerId)) continue;
            for (const ms of conv.move_triggered_summons ?? []) {
              if (ms.faction !== 'ally') continue;
              if (isSkillMove && !ms.trigger_on_skill_move) continue;
              if (ms.mover_scope === 'self' && ownerId !== command.actor) continue;
              const trigKey = `${ownerId}:${ms.id}`;
              const lastF = lastMoveSummonTriggerF.get(trigKey);
              if (lastF !== undefined && frame - lastF < ms.cooldown_frames) continue;
              lastMoveSummonTriggerF.set(trigKey, frame);
              const spawnPos = ms.place_at === 'to_pos' ? nextPos : prevPos;
              unitPositions.set(`summon:${ownerId}:${ms.summon_id}`, {
                x: spawnPos.x,
                y: spawnPos.y,
              });
            }
          }
        }
      } else if (action) {
        for (const step of action.events) {
          for (const eff of step.effects) {
            if (eff.type === 'summon' && eff.faction === 'ally' && eff.movable) {
              const spawnPos = command.target_pos ?? unitPositions.get(command.actor);
              if (spawnPos) {
                unitPositions.set(`summon:${command.actor}:${eff.summon_id}`, {
                  x: spawnPos.x,
                  y: spawnPos.y,
                });
              }
            }
          }
        }
      }
    }
  }

  return conflicts;
}

// コマンドの実行主体名（通常アクターまたは「召喚主【召喚物】」形式）をロケール解決する純粋ヘルパ
export function formatCommandActorLabel(
  dataset: ActiveCommandDatasetLike | null | undefined,
  actorId: string,
  summonId: string | undefined,
  locale: Locale = DEFAULT_LOCALE
): string {
  const actorName =
    actorId === 'chief'
      ? translate(locale, 'actor.chief')
      : resolveLocalizedText(dataset?.convicts?.[actorId]?.name, locale, undefined, actorId);
  if (!summonId) {
    return actorName;
  }
  const spec = resolveConvictSummonSpec(dataset?.convicts?.[actorId], summonId);
  const summonName = resolveLocalizedText(spec?.label, locale, undefined, summonId);
  return translate(locale, 'actor.summonEntity', {
    owner: actorName,
    summon: summonName,
  });
}

// 衝突フレーム内の重複コマンド概要文字列を整形する純粋ヘルパ（リントおよび警告バー共通）
export function formatSameFrameConflictCommandsSummary(
  conflict: SameFrameActiveCommandConflict,
  dataset: ActiveCommandDatasetLike | null | undefined,
  locale: Locale = DEFAULT_LOCALE
): string {
  const resolveActor = (actorId: string, summonId?: string): string =>
    formatCommandActorLabel(dataset, actorId, summonId, locale);

  const resolveAction = (actorId: string, actionId: string): string => {
    if (actorId === 'chief') {
      return resolveLocalizedText(
        dataset?.chiefPotestas?.[actionId]?.name,
        locale,
        undefined,
        actionId
      );
    }
    if (actionId === 'move') {
      return translate(locale, 'actor.move');
    }
    const act = dataset?.convicts?.[actorId]?.actions.find((a) => a.id === actionId);
    return resolveLocalizedText(act?.name, locale, undefined, actionId);
  };

  const parts: string[] = [];
  const consumedSlots = new Set<number>();

  for (const ref of conflict.commands) {
    if (consumedSlots.has(ref.slotIndex)) {
      continue;
    }
    consumedSlots.add(ref.slotIndex);
    const slotRefs = conflict.commands.filter((r) => r.slotIndex === ref.slotIndex);
    if (slotRefs.length === 2 && slotRefs[0] && slotRefs[1]) {
      parts.push(
        translate(locale, 'sameFrameConflict.swapSummary', {
          actorA: resolveActor(slotRefs[0].command.actor, slotRefs[0].command.summon_id),
          actorB: resolveActor(slotRefs[1].command.actor, slotRefs[1].command.summon_id),
        })
      );
    } else {
      const cmd = ref.command;
      parts.push(
        `${resolveActor(cmd.actor, cmd.summon_id)}: ${resolveAction(cmd.actor, cmd.action_id)}`
      );
    }
  }

  return parts.join(' / ');
}

function collectSynergyModifiers(
  sim: SimulationTimeline,
  snapshot: BattleSnapshot,
  casterId: string,
  targetEnemyId: string
): ModifierSpec[] {
  const mods: ModifierSpec[] = [];

  for (const ally of Object.values(snapshot.allies)) {
    const isCaster = ally.convictId === casterId;
    for (const p of ally.activePassives) {
      if (
        isCaster ||
        p.scope === 'team' ||
        p.scope === 'all_enemies' ||
        p.scope === 'enemy'
      ) {
        mods.push(p);
      }
    }
    for (const b of ally.activeBuffs) {
      if (isCaster || b.modifier.scope === 'team') {
        mods.push(b.modifier);
      }
    }

    const rosterEntry = sim.roster.entries.find((e) => e.convict_id === ally.convictId);
    if (rosterEntry) {
      for (const cbId of rosterEntry.crimebrands) {
        const cb = sim.dataset.crimebrands[cbId];
        if (!cb) continue;
        if (!cb.triggers.includes('always') && !cb.triggers.includes('battle_init')) {
          continue;
        }
        for (const m of cb.modifiers) {
          if (isCaster || m.scope === 'team' || m.scope === 'all_enemies') {
            mods.push(m);
          }
        }
      }
    }
  }

  const enemy = snapshot.enemies[targetEnemyId];
  if (enemy) {
    for (const d of enemy.debuffs) {
      mods.push(d.modifier);
    }
  }

  for (const buffId of sim.chart.selected_buffs) {
    const stageMod = sim.stage.stage_modifiers.find((m) => m.id === buffId);
    if (stageMod) {
      mods.push(stageMod);
    }
  }

  for (const modId of sim.chart.selected_modules) {
    const modSpec = sim.dataset.modules[modId];
    if (modSpec) {
      mods.push(...modSpec.modifiers);
    }
  }

  return mods;
}

function buildLintExprEnv(
  sim: SimulationTimeline,
  snapshot: BattleSnapshot,
  casterId: string,
  actionId: string,
  targetEnemyId: string,
  expandedTags: readonly string[],
  defenseKind: string,
  overrideMarks?: readonly string[]
): Record<string, unknown> {
  const caster = sim.dataset.convicts[casterId];
  const ally = snapshot.allies[casterId];
  const enemy = snapshot.enemies[targetEnemyId];
  const rosterEntry = sim.roster.entries.find((e) => e.convict_id === casterId);

  const team = sim.roster.entries.map((e) => {
    const snap = snapshot.allies[e.convict_id];
    return buildUnitExprContext(e, sim.dataset.convicts[e.convict_id], {
      lastUltId: snap?.lastUltId ?? null,
      pos: snap?.pos ?? null,
      ultCastCount: snapshot.ultCastCountByUnit[e.convict_id] ?? 0,
    });
  });

  const casterCtx = buildUnitExprContext(rosterEntry, caster, {
    idOverride: casterId,
    lastUltId: ally?.lastUltId ?? null,
    pos: ally?.pos ?? null,
    ultCastCount: snapshot.ultCastCountByUnit[casterId] ?? 0,
  });

  return {
    caster: casterCtx,
    unit: casterCtx,
    bearer: casterCtx,
    action: {
      id: actionId,
    },
    target: {
      id: targetEnemyId,
      instance_id: targetEnemyId,
      classification: enemy?.classification ?? null,
      stat_grades: enemy?.statGrades ?? {},
      stats: enemy?.stats ?? { hp: null, def: null, mdf: null },
      core_state: enemy?.coreState ?? 'none',
      current_cores: enemy?.currentCores ?? 0,
      pos: enemy ? { x: enemy.gridPos.x, y: enemy.gridPos.y } : null,
      footprint: enemy ? enemy.footprint.map((t) => ({ x: t.x, y: t.y })) : [],
      marks: overrideMarks ? [...overrideMarks] : enemy ? Object.keys(enemy.marks) : [],
    },
    event: {
      damage_tags: [...expandedTags],
      defense_kind: defenseKind,
    },
    team,
    battle: buildBattleExprContext(snapshot),
  };
}

function formatResourceAmount(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

function resolveResourceLabel(
  resource: string,
  actorId: string,
  locale: Locale
): string {
  if (resource === 'mark' && actorId === 'celine') {
    return translate(locale, 'resource.kind.tome');
  }
  switch (resource) {
    case 'energy':
      return translate(locale, 'resource.kind.energy');
    case 'inspiration':
      return translate(locale, 'resource.kind.inspiration');
    case 'mark':
      return translate(locale, 'resource.kind.mark');
    case 'm_value':
      return translate(locale, 'resource.kind.mValue');
    case 'chief_energy':
      return translate(locale, 'resource.kind.chiefEnergy');
    default:
      return resource;
  }
}

function formatBoardTileTypeLabel(tileType: BoardTileType, locale: Locale): string {
  if (tileType === 'blocked') {
    return translate(locale, 'engine.lint.tileType.blocked');
  }
  if (tileType === 'ally_blocked') {
    return translate(locale, 'engine.lint.tileType.allyBlocked');
  }
  return tileType;
}

// 展開済みタイムラインおよび状態遷移から全18種の戦術リント診断を検出する
export function lintTimeline(
  sim: SimulationTimeline,
  locale: Locale = DEFAULT_LOCALE
): LintDiagnostic[] {
  const diagnostics: LintDiagnostic[] = [];
  const resolvedEnemyById = sim.waveResolution.enemyById;

  const actorLocks = new Map<string, ActorLockTracker>();
  const actorGuards = new Map<string, ActorGuardTracker>();
  let prevGlobalCmd: { id: string; input_f: number; sub_f: number; actor: string } | null = null;
  const minGlobalGapF = sim.chart.lint_config.min_global_input_gap_f;

  // 重複診断抑止キー（同一コマンド・対象・フレーム・コードの二重報告を防止）
  const reportedTargetable = new Set<string>();
  const reportedDefeated = new Set<string>();
  const reportedPotestas = new Set<string>();

  // 0a. 在庫プール（owner_id）単位の 1 セット限定刻印など max_copies 上限超過診断（非破壊 warning）
  // 助戦キャラは他局長の所持枠（別 owner_id）のため自前との重複装着を正規仕様として許可する。
  // 一方で効果の unique_in_team は実機仕様どおり編成全体（全プール横断）で 1 回のみ適用を維持する。
  const wearersByPoolAndCrimebrand = new Map<
    string,
    { ownerId: string; cbId: string; unitIds: string[] }
  >();
  for (const entry of sim.roster.entries) {
    const ownerId = resolveRosterUnitOwnerId(entry);
    const seenOnUnit = new Set<string>();
    for (const cbId of entry.crimebrands) {
      if (seenOnUnit.has(cbId)) continue;
      seenOnUnit.add(cbId);
      const poolKey = `${ownerId}\0${cbId}`;
      const bucket = wearersByPoolAndCrimebrand.get(poolKey);
      if (bucket) {
        bucket.unitIds.push(entry.convict_id);
      } else {
        wearersByPoolAndCrimebrand.set(poolKey, {
          ownerId,
          cbId,
          unitIds: [entry.convict_id],
        });
      }
    }
  }
  for (const { cbId, unitIds } of wearersByPoolAndCrimebrand.values()) {
    const cb = sim.dataset.crimebrands[cbId];
    if (!cb || cb.max_copies === undefined || unitIds.length <= cb.max_copies) {
      continue;
    }
    const cbName = resolveLocalizedText(cb.name, locale, undefined, cb.id);
    const allyNames = unitIds.map((uid) =>
      resolveLocalizedText(sim.dataset.convicts[uid]?.name, locale, undefined, uid)
    );
    diagnostics.push({
      abs_f: 0,
      sub_f: 0,
      severity: 'warning',
      code: 'CRIMEBRAND_COPY_LIMIT_EXCEEDED',
      commandId: '',
      actor: unitIds[0],
      targetId: cbId,
      message: translate(locale, 'engine.lint.crimebrandCopyLimitExceeded', {
        name: cbName,
        count: unitIds.length,
        maxCopies: cb.max_copies,
        allies: allyNames.join(locale === 'ja' ? '・' : ', '),
      }),
    });
  }

  // 0b. Wave・撃破タイミングの物理矛盾診断（出現前の撃破指定 / 最終敵出現前の全滅指定）
  for (const re of sim.waveResolution.enemies) {
    if (re.hasDefeatBeforeAppearAnomaly && re.rawDefeatedF !== null) {
      diagnostics.push({
        abs_f: re.rawDefeatedF,
        sub_f: 0,
        severity: 'warning',
        code: 'DEFEAT_BEFORE_APPEAR',
        commandId: '',
        targetId: re.instanceId,
        message: translate(locale, 'engine.lint.defeatBeforeAppear', {
          enemy: resolveLocalizedText(re.enemy.name, locale, undefined, re.instanceId),
          defeatedF: re.rawDefeatedF,
          appearF: re.appearF,
        }),
      });
    }
  }

  const waveClears = sim.chart.wave_clears ?? {};
  for (const wave of sim.waveResolution.waves) {
    const rawWaveClear = waveClears[wave.id];
    if (
      rawWaveClear !== undefined &&
      wave.theoreticalEarliestClearF !== null &&
      rawWaveClear < wave.theoreticalEarliestClearF
    ) {
      diagnostics.push({
        abs_f: rawWaveClear,
        sub_f: 0,
        severity: 'warning',
        code: 'DEFEAT_BEFORE_APPEAR',
        commandId: '',
        targetId: wave.id,
        message: translate(locale, 'engine.lint.waveClearBeforeSpawn', {
          wave: resolveWaveDisplayName(wave, locale),
          clearF: rawWaveClear,
          earliestF: wave.theoreticalEarliestClearF,
        }),
      });
    }
  }

  // 0c. 盤面タイル属性（blocked / ally_blocked）に基づく配置・移動・敵経路検証
  // 単一ソースヘルパ (getBoardTileType / canAllyOccupyTile / canEnemyOccupyTile) を参照し二重判定を防ぐ
  const chiefPos = sim.stage.grid.chief_pos;
  if (
    chiefPos &&
    isStageTileInBounds(sim.stage, chiefPos.x, chiefPos.y) &&
    getBoardTileType(sim.stage, chiefPos.x, chiefPos.y) === 'blocked'
  ) {
    diagnostics.push({
      abs_f: 0,
      sub_f: 0,
      severity: 'error',
      code: 'ALLY_ON_BLOCKED_TILE',
      commandId: '',
      actor: 'chief',
      message: translate(locale, 'engine.lint.chiefOnBlockedTile', {
        x: chiefPos.x,
        y: chiefPos.y,
      }),
    });
  }

  for (const [unitId, pos] of Object.entries(sim.chart.initial_positions)) {
    if (isStageTileInBounds(sim.stage, pos.x, pos.y) && !canAllyOccupyTile(sim.stage, pos.x, pos.y)) {
      const tileType = getBoardTileType(sim.stage, pos.x, pos.y);
      const actorName = resolveLocalizedText(
        sim.dataset.convicts[unitId]?.name,
        locale,
        undefined,
        unitId
      );
      diagnostics.push({
        abs_f: 0,
        sub_f: 0,
        severity: 'error',
        code: 'ALLY_ON_BLOCKED_TILE',
        commandId: '',
        actor: unitId,
        message: translate(locale, 'engine.lint.allyInitialOnBlockedTile', {
          actor: actorName,
          x: pos.x,
          y: pos.y,
          tileType: formatBoardTileTypeLabel(tileType, locale),
        }),
      });
    }
  }

  // 味方移動コマンド（2人スワップ移動の双方を含む）の移動先タイル検証
  // sim.events では command_input が unit_move より先に並ぶため、unit_move を先に評価し
  // 同一 commandId の二重報告を確実に防止する
  const reportedAllyMoveTileCmds = new Set<string>();
  for (const ev of sim.events) {
    if (ev.kind !== 'unit_move' || reportedAllyMoveTileCmds.has(ev.commandId)) {
      continue;
    }
    reportedAllyMoveTileCmds.add(ev.commandId);
    if (
      isStageTileInBounds(sim.stage, ev.toPos.x, ev.toPos.y) &&
      !canAllyOccupyTile(sim.stage, ev.toPos.x, ev.toPos.y)
    ) {
      const tileType = getBoardTileType(sim.stage, ev.toPos.x, ev.toPos.y);
      const actorName = formatCommandActorLabel(sim.dataset, ev.actor, ev.summonId, locale);
      diagnostics.push({
        abs_f: ev.abs_f,
        sub_f: ev.sub_f,
        severity: 'error',
        code: 'ALLY_ON_BLOCKED_TILE',
        commandId: ev.commandId,
        actor: ev.actor,
        actionId: 'move',
        message: translate(locale, 'engine.lint.allyMoveOnBlockedTile', {
          actor: actorName,
          x: ev.toPos.x,
          y: ev.toPos.y,
          tileType: formatBoardTileTypeLabel(tileType, locale),
        }),
      });
    }
  }
  for (const ev of sim.events) {
    if (
      ev.kind !== 'command_input' ||
      ev.actionCategory !== 'move' ||
      ev.command.actor === 'chief' ||
      !ev.command.target_pos ||
      reportedAllyMoveTileCmds.has(ev.command.id)
    ) {
      continue;
    }
    reportedAllyMoveTileCmds.add(ev.command.id);
    const dest = ev.command.target_pos;
    if (
      isStageTileInBounds(sim.stage, dest.x, dest.y) &&
      !canAllyOccupyTile(sim.stage, dest.x, dest.y)
    ) {
      const tileType = getBoardTileType(sim.stage, dest.x, dest.y);
      const actorName = formatCommandActorLabel(
        sim.dataset,
        ev.command.actor,
        ev.command.summon_id,
        locale
      );
      diagnostics.push({
        abs_f: ev.abs_f,
        sub_f: ev.sub_f,
        severity: 'error',
        code: 'ALLY_ON_BLOCKED_TILE',
        commandId: ev.command.id,
        actor: ev.command.actor,
        actionId: ev.command.action_id,
        message: translate(locale, 'engine.lint.allyMoveOnBlockedTile', {
          actor: actorName,
          x: dest.x,
          y: dest.y,
          tileType: formatBoardTileTypeLabel(tileType, locale),
        }),
      });
    }
  }

  // 敵ユニットの初期配置・フットプリント占有マス・移動先が 'blocked' タイルと重なるか検証
  // （'ally_blocked' 上の敵配置・通過は canEnemyOccupyTile === true のため正常許容）
  if ((sim.stage.grid.blocked_tiles ?? []).length > 0) {
    for (const re of sim.waveResolution.enemies) {
      const enemyName = resolveLocalizedText(re.enemy.name, locale, undefined, re.instanceId);
      const collectBlockedOverlap = (basePos: GridPos): GridPos[] =>
        getFootprintTiles(basePos, re.enemy.size, re.enemy.footprint).filter(
          (tile) =>
            isStageTileInBounds(sim.stage, tile.x, tile.y) &&
            !canEnemyOccupyTile(sim.stage, tile.x, tile.y)
        );
      const formatTileList = (tiles: readonly GridPos[]): string =>
        tiles.map((t) => `(${t.x}, ${t.y})`).join(', ');

      const checkedEnemyFrames = new Set<string>();
      const spawnBlocked = collectBlockedOverlap(re.enemy.spawn.pos);
      checkedEnemyFrames.add(`${re.appearF}:${re.enemy.spawn.pos.x},${re.enemy.spawn.pos.y}`);
      if (spawnBlocked.length > 0) {
        diagnostics.push({
          abs_f: re.appearF,
          sub_f: 0,
          severity: 'error',
          code: 'ENEMY_ON_BLOCKED_TILE',
          commandId: '',
          targetId: re.instanceId,
          message: translate(locale, 'engine.lint.enemySpawnOnBlockedTile', {
            enemy: enemyName,
            x: re.enemy.spawn.pos.x,
            y: re.enemy.spawn.pos.y,
            tiles: formatTileList(spawnBlocked),
          }),
        });
      }

      const sortedPath = [...re.path].sort((a, b) => a.f - b.f);
      for (const kf of sortedPath) {
        const key = `${kf.f}:${kf.pos.x},${kf.pos.y}`;
        if (checkedEnemyFrames.has(key)) continue;
        checkedEnemyFrames.add(key);
        const kfBlocked = collectBlockedOverlap(kf.pos);
        if (kfBlocked.length > 0) {
          diagnostics.push({
            abs_f: kf.f,
            sub_f: 0,
            severity: 'error',
            code: 'ENEMY_ON_BLOCKED_TILE',
            commandId: '',
            targetId: re.instanceId,
            message: translate(locale, 'engine.lint.enemyPathOnBlockedTile', {
              enemy: enemyName,
              x: kf.pos.x,
              y: kf.pos.y,
              tiles: formatTileList(kfBlocked),
            }),
          });
        }
      }

      // キーフレーム間の線形移動で完全侵入不可マスを通過するケースも検知
      for (let i = 0; i < sortedPath.length - 1; i += 1) {
        const k0 = sortedPath[i]!;
        const k1 = sortedPath[i + 1]!;
        if (k1.f <= k0.f) continue;
        const dx = k1.pos.x - k0.pos.x;
        const dy = k1.pos.y - k0.pos.y;
        if (dx === 0 && dy === 0) continue;
        const steps = Math.max(Math.abs(dx), Math.abs(dy)) * 2;
        const seenSegPos = new Set<string>([
          `${k0.pos.x},${k0.pos.y}`,
          `${k1.pos.x},${k1.pos.y}`,
        ]);
        for (let step = 1; step < steps; step += 1) {
          const t = step / steps;
          const midPos = toGridPos({ x: k0.pos.x + dx * t, y: k0.pos.y + dy * t });
          const posKey = `${midPos.x},${midPos.y}`;
          if (seenSegPos.has(posKey)) continue;
          seenSegPos.add(posKey);
          const midBlocked = collectBlockedOverlap(midPos);
          if (midBlocked.length > 0) {
            const atF = Math.round(k0.f + (k1.f - k0.f) * t);
            diagnostics.push({
              abs_f: atF,
              sub_f: 0,
              severity: 'error',
              code: 'ENEMY_ON_BLOCKED_TILE',
              commandId: '',
              targetId: re.instanceId,
              message: translate(locale, 'engine.lint.enemyPathOnBlockedTile', {
                enemy: enemyName,
                x: midPos.x,
                y: midPos.y,
                tiles: formatTileList(midBlocked),
              }),
            });
          }
        }
      }
    }
  }

  // 1. コマンド入力レベルのリント（入力ロック / 効果保証・正規キャンセル / 全体入力間隔 / 索敵前ロック）
  const cmdEvents = sim.events.filter(
    (ev): ev is Extract<typeof ev, { kind: 'command_input' }> => ev.kind === 'command_input'
  );

  for (const ev of cmdEvents) {
    const cmd = ev.command;

    // (0) 専属刻印未開放（ecb_level === 0）での専属アクション発動警告
    if (ev.actionCategory === 'ecb' && cmd.actor !== 'chief') {
      const rosterEntry = sim.roster.entries.find((e) => e.convict_id === cmd.actor);
      const actorConvict = sim.dataset.convicts[cmd.actor];
      const isReforgeUnlockable = getAllReforgeUnlockableActionIds(
        actorConvict,
        sim.dataset.reforgeExAnchors
      ).has(cmd.action_id);
      if (rosterEntry && rosterEntry.ecb_level <= 0 && !isReforgeUnlockable) {
        diagnostics.push({
          abs_f: cmd.input_f,
          sub_f: cmd.sub_f,
          severity: 'warning',
          code: 'ECB_NOT_UNLOCKED',
          commandId: cmd.id,
          actor: cmd.actor,
          actionId: cmd.action_id,
          message: translate(locale, 'engine.lint.ecbNotUnlocked', {
            actor: resolveLocalizedText(
              sim.dataset.convicts[cmd.actor]?.name,
              locale,
              undefined,
              cmd.actor
            ),
            action: cmd.action_id,
          }),
        });
      }
    }

    // (a) エミュレータ／実機遅延マージン警告（全キャラ通算）
    if (
      minGlobalGapF > 0 &&
      prevGlobalCmd !== null &&
      cmd.sub_f === 0 &&
      prevGlobalCmd.sub_f === 0
    ) {
      const gap = cmd.input_f - prevGlobalCmd.input_f;
      if (gap < minGlobalGapF) {
        diagnostics.push({
          abs_f: cmd.input_f,
          sub_f: cmd.sub_f,
          severity: 'warning',
          code: 'GLOBAL_INPUT_GAP_WARNING',
          commandId: cmd.id,
          actor: cmd.actor,
          actionId: cmd.action_id,
          message: translate(locale, 'engine.lint.globalInputGap', {
            prevId: prevGlobalCmd.id,
            prevF: prevGlobalCmd.input_f,
            gap,
            minGap: minGlobalGapF,
          }),
        });
      }
    }
    prevGlobalCmd = { id: cmd.id, input_f: cmd.input_f, sub_f: cmd.sub_f, actor: cmd.actor };

    // (b) 同一キャラの入力ロック違反
    const prevLock = actorLocks.get(cmd.actor);
    if (prevLock && cmd.input_f < prevLock.lockEndF) {
      diagnostics.push({
        abs_f: cmd.input_f,
        sub_f: cmd.sub_f,
        severity: 'error',
        code: 'INPUT_LOCK_VIOLATION',
        commandId: cmd.id,
        actor: cmd.actor,
        actionId: cmd.action_id,
        message: translate(locale, 'engine.lint.inputLock', {
          actor: cmd.actor,
          prevAction: prevLock.actionId,
          prevF: prevLock.inputF,
          lockEndF: prevLock.lockEndF,
        }),
      });
    }

    // (c) 同一キャラの効果保証・不発リスク違反（movement_switch_cancel の正規空切替／移動キャンセルは許可）
    const prevGuard = actorGuards.get(cmd.actor);
    if (prevGuard && !prevGuard.cancelled && cmd.input_f < prevGuard.guardEndF) {
      const isValidSwitchOrMoveCancel =
        prevGuard.cancelMode === 'movement_switch_cancel' &&
        cmd.purpose === 'cancel' &&
        (ev.actionCategory === 'switch' || cmd.action_id === 'move');

      if (isValidSwitchOrMoveCancel) {
        prevGuard.cancelled = true;
      } else if (prevGuard.cancelMode !== 'full_offhand') {
        diagnostics.push({
          abs_f: cmd.input_f,
          sub_f: cmd.sub_f,
          severity: 'warning',
          code: 'CANCEL_GUARD_VIOLATION',
          commandId: cmd.id,
          actor: cmd.actor,
          actionId: cmd.action_id,
          message: translate(locale, 'engine.lint.cancelGuard', {
            actor: cmd.actor,
            prevAction: prevGuard.actionId,
            prevF: prevGuard.inputF,
            guardEndF: prevGuard.guardEndF,
          }),
        });
      }
    }

    if (ev.inputLockF > 0) {
      actorLocks.set(cmd.actor, {
        commandId: cmd.id,
        actionId: cmd.action_id,
        inputF: cmd.input_f,
        lockEndF: cmd.input_f + ev.inputLockF,
      });
    }

    if (ev.cancelGuardF > 0) {
      actorGuards.set(cmd.actor, {
        commandId: cmd.id,
        actionId: cmd.action_id,
        inputF: cmd.input_f,
        guardEndF: cmd.input_f + ev.cancelGuardF,
        cancelMode: ev.cancelMode,
        cancelled: false,
      });
    }

    // (d) 索敵解禁前の明示ターゲットロック警告
    if (cmd.target_unit) {
      const resolvedTarget = resolvedEnemyById[cmd.target_unit];
      if (resolvedTarget && resolvedTarget.reachable && cmd.input_f < resolvedTarget.targetableF) {
        const key = `lock:${cmd.id}:${resolvedTarget.instanceId}`;
        if (!reportedTargetable.has(key)) {
          reportedTargetable.add(key);
          diagnostics.push({
            abs_f: cmd.input_f,
            sub_f: cmd.sub_f,
            severity: 'warning',
            code: 'TARGET_NOT_TARGETABLE',
            commandId: cmd.id,
            actor: cmd.actor,
            actionId: cmd.action_id,
            targetId: resolvedTarget.instanceId,
            message: translate(locale, 'engine.lint.targetNotTargetableLock', {
              enemy: resolveLocalizedText(
                resolvedTarget.enemy.name,
                locale,
                undefined,
                resolvedTarget.instanceId
              ),
              targetableF: resolvedTarget.targetableF,
              inputF: cmd.input_f,
            }),
          });
        }
      }
    }
  }

  // 2. 着弾イベントレベルのリント（索敵未解禁着弾 / コア未露出破核 / 前提マーク未付与）
  // 同一フレーム内で複数コアダメが連続する場合も正確に判定するため、コア状態はイベント順に追跡する
  const liveCoreState = new Map<string, { state: 'none' | 'hidden' | 'exposed' | 'broken'; cores: number }>();
  for (const enemy of sim.stage.enemies) {
    liveCoreState.set(enemy.instance_id, {
      state: enemy.core_spec.initial_state,
      cores: enemy.core_spec.initial_cores,
    });
  }

  for (const ev of sim.events) {
    if (ev.kind === 'core_expose') {
      const rt = liveCoreState.get(ev.enemyId);
      if (rt && rt.state !== 'broken') {
        rt.state = 'exposed';
        rt.cores = ev.count;
      }
      continue;
    }
    if (ev.kind === 'core_break_start') {
      const rt = liveCoreState.get(ev.enemyId);
      if (rt) {
        rt.state = 'broken';
        rt.cores = 0;
      }
      continue;
    }
    if (ev.kind === 'core_break_end') {
      const rt = liveCoreState.get(ev.enemyId);
      if (rt && rt.state === 'broken') {
        rt.state = 'hidden';
        rt.cores = 0;
      }
      continue;
    }

    if (ev.kind !== 'effect_hit') {
      continue;
    }

    // 局長権能（能力付与等）の +3F 座標ロック着弾結果診断（空振り / 別味方誤爆）
    if (ev.lockedPos && (ev.potestasOutcome === 'missed' || ev.potestasOutcome === 'retargeted')) {
      const potKey = `${ev.potestasOutcome}:${ev.commandId}:${ev.seq}:${ev.abs_f}`;
      if (!reportedPotestas.has(potKey)) {
        reportedPotestas.add(potKey);
        const potActionName = resolveLocalizedText(
          sim.dataset.chiefPotestas[ev.actionId]?.name,
          locale,
          undefined,
          ev.actionId
        );
        const intendedName = ev.intendedTargetUnit
          ? resolveLocalizedText(
              sim.dataset.convicts[ev.intendedTargetUnit]?.name,
              locale,
              undefined,
              ev.intendedTargetUnit
            )
          : undefined;
        if (ev.potestasOutcome === 'missed') {
          diagnostics.push({
            abs_f: ev.abs_f,
            sub_f: ev.sub_f,
            severity: 'warning',
            code: 'POTESTAS_MISSED',
            commandId: ev.commandId,
            actor: ev.actor,
            actionId: ev.actionId,
            targetId: ev.intendedTargetUnit,
            message: intendedName
              ? translate(locale, 'engine.lint.potestasMissed', {
                  action: potActionName,
                  castF: ev.castAbsF,
                  hitF: ev.abs_f,
                  x: ev.lockedPos.x,
                  y: ev.lockedPos.y,
                  intended: intendedName,
                })
              : translate(locale, 'engine.lint.potestasMissedNoTarget', {
                  action: potActionName,
                  castF: ev.castAbsF,
                  hitF: ev.abs_f,
                  x: ev.lockedPos.x,
                  y: ev.lockedPos.y,
                }),
          });
        } else if (ev.resolvedAllyId) {
          const actualName = resolveLocalizedText(
            sim.dataset.convicts[ev.resolvedAllyId]?.name,
            locale,
            undefined,
            ev.resolvedAllyId
          );
          diagnostics.push({
            abs_f: ev.abs_f,
            sub_f: ev.sub_f,
            severity: 'warning',
            code: 'POTESTAS_RETARGETED',
            commandId: ev.commandId,
            actor: ev.actor,
            actionId: ev.actionId,
            targetId: ev.resolvedAllyId,
            message: translate(locale, 'engine.lint.potestasRetargeted', {
              action: potActionName,
              castF: ev.castAbsF,
              hitF: ev.abs_f,
              x: ev.lockedPos.x,
              y: ev.lockedPos.y,
              intended: intendedName ?? ev.intendedTargetUnit ?? '',
              actual: actualName,
            }),
          });
        }
      }
    }

    const eff = ev.effect;

    // 撃破・退場済みの敵への着弾チェック（明示ターゲット／空振り範囲着弾の両方を検出）
    const isEnemyOffensiveEffect =
      eff.type === 'dmg' ||
      eff.type === 'core' ||
      eff.type === 'mark' ||
      (eff.type === 'buff' && (eff.modifier.scope === 'enemy' || eff.modifier.scope === 'target'));

    if (isEnemyOffensiveEffect) {
      const defeatedTargets = new Set<string>();
      for (const enemyId of ev.targetEnemyIds) {
        const re = resolvedEnemyById[enemyId];
        if (re && re.reachable && re.defeatedF !== null && ev.abs_f >= re.defeatedF) {
          defeatedTargets.add(enemyId);
        }
      }
      // 範囲攻撃が生存敵へ1体も当たらず、すでに撃破退場した敵の跡地タイルに着弾した場合も警告する
      if (ev.targetEnemyIds.length === 0 && ev.area !== 'self' && !isAreaSpecBoardWide(ev.area)) {
        for (const re of sim.waveResolution.enemies) {
          if (!re.reachable || re.defeatedF === null || ev.abs_f < re.defeatedF) {
            continue;
          }
          const lastPos = toGridPos(getEnemyPositionAt(re.enemy, re.defeatedF, re.path));
          const footprint = getFootprintTiles(lastPos, re.enemy.size, re.enemy.footprint);
          if (tilesOverlap(ev.affectedTiles, footprint)) {
            defeatedTargets.add(re.instanceId);
          }
        }
      }

      for (const enemyId of defeatedTargets) {
        const re = resolvedEnemyById[enemyId];
        if (!re || re.defeatedF === null) continue;
        const key = `defeated:${ev.commandId}:${ev.seq}:${enemyId}:${ev.abs_f}`;
        if (!reportedDefeated.has(key)) {
          reportedDefeated.add(key);
          diagnostics.push({
            abs_f: ev.abs_f,
            sub_f: ev.sub_f,
            severity: 'warning',
            code: 'TARGET_ALREADY_DEFEATED',
            commandId: ev.commandId,
            actor: ev.actor,
            actionId: ev.actionId,
            targetId: enemyId,
            message: translate(locale, 'engine.lint.targetAlreadyDefeated', {
              action: ev.actionId,
              seq: ev.seq,
              enemy: resolveLocalizedText(re.enemy.name, locale, undefined, re.instanceId),
              defeatedF: re.defeatedF,
            }),
          });
        }
      }
    }

    // 索敵未解禁の敵への着弾チェック
    if (eff.type === 'dmg' || eff.type === 'core' || eff.type === 'mark') {
      for (const enemyId of ev.targetEnemyIds) {
        const re = resolvedEnemyById[enemyId];
        if (
          re &&
          re.reachable &&
          (re.defeatedF === null || ev.abs_f < re.defeatedF) &&
          ev.abs_f < re.targetableF
        ) {
          const key = `hit:${ev.commandId}:${ev.seq}:${enemyId}:${ev.abs_f}`;
          if (!reportedTargetable.has(key)) {
            reportedTargetable.add(key);
            diagnostics.push({
              abs_f: ev.abs_f,
              sub_f: ev.sub_f,
              severity: 'warning',
              code: 'TARGET_NOT_TARGETABLE',
              commandId: ev.commandId,
              actor: ev.actor,
              actionId: ev.actionId,
              targetId: enemyId,
              message: translate(locale, 'engine.lint.targetNotTargetableHit', {
                action: ev.actionId,
                seq: ev.seq,
                enemy: resolveLocalizedText(re.enemy.name, locale, undefined, re.instanceId),
                targetableF: re.targetableF,
              }),
            });
          }
        }
      }
    }

    // コア未露出状態でのコアダメージ着弾チェック
    if (eff.type === 'core') {
      for (const enemyId of ev.targetEnemyIds) {
        const re = resolvedEnemyById[enemyId];
        if (
          !re ||
          !re.reachable ||
          ev.abs_f < re.targetableF ||
          (re.defeatedF !== null && ev.abs_f >= re.defeatedF)
        ) {
          continue;
        }
        const rt = liveCoreState.get(enemyId);
        if (!rt || rt.state !== 'exposed') {
          diagnostics.push({
            abs_f: ev.abs_f,
            sub_f: ev.sub_f,
            severity: 'warning',
            code: 'CORE_NOT_EXPOSED',
            commandId: ev.commandId,
            actor: ev.actor,
            actionId: ev.actionId,
            targetId: enemyId,
            message: translate(locale, 'engine.lint.coreNotExposed', {
              enemy: resolveLocalizedText(re.enemy.name, locale, undefined, re.instanceId),
              state: rt?.state ?? 'none',
            }),
          });
        } else {
          rt.cores = Math.max(0, rt.cores - eff.value);
          if (rt.cores === 0) {
            rt.state = 'broken';
          }
        }
      }
    }

    // ダメージ着弾時点（pri 20）で前提シナジーマークが未付与か検証（周期 DoT ティックでの警告連打は除外）
    if (eff.type === 'dmg' && !ev.isPeriodicDot) {
      // pri 20 実行時点の状態（同フレームの pri 40 マーク付与は未実行）を参照
      const preHitSnapshot = getStateAt(sim, ev.abs_f, ev.sub_f, {
        maxPriority: ev.priority - 1,
        locale,
      });
      const { tags: expandedTags, defenseKind } = expandDamageTags(
        eff.damage_tags,
        sim.dataset.rules,
        eff.defense_kind
      );

      for (const enemyId of ev.targetEnemyIds) {
        const enemySnap = preHitSnapshot.enemies[enemyId];
        if (!enemySnap || !enemySnap.targetable) {
          continue;
        }

        const candidateMods = collectSynergyModifiers(sim, preHitSnapshot, ev.actor, enemyId);
        const missingByTag = new Map<string, string[]>();

        for (const mod of candidateMods) {
          if (!mod.condition) continue;
          const referencedMarks = extractReferencedTargetMarks(mod.condition);
          if (referencedMarks.length === 0) continue;

          const currentMarks = Object.keys(enemySnap.marks);
          const envNow = buildLintExprEnv(
            sim,
            preHitSnapshot,
            ev.actor,
            ev.actionId,
            enemyId,
            expandedTags,
            defenseKind,
            currentMarks
          );
          const nowRes = evaluateCondition(mod.condition, envNow);
          if (!nowRes.ok || nowRes.value) {
            continue;
          }

          // 反実仮想チェック: 当該マークが1つ付与されていれば条件が真になる場合のみ「未付与」と判定
          for (const markTag of referencedMarks) {
            if (currentMarks.includes(markTag)) {
              continue;
            }
            const envWithMark = buildLintExprEnv(
              sim,
              preHitSnapshot,
              ev.actor,
              ev.actionId,
              enemyId,
              expandedTags,
              defenseKind,
              [...currentMarks, markTag]
            );
            const withMarkRes = evaluateCondition(mod.condition, envWithMark);
            if (withMarkRes.ok && withMarkRes.value) {
              const labels = missingByTag.get(markTag) ?? [];
              const resolvedModLabel = resolveLocalizedText(mod.label, locale, undefined, mod.id);
              if (!labels.includes(resolvedModLabel)) {
                labels.push(resolvedModLabel);
              }
              missingByTag.set(markTag, labels);
            }
          }
        }

        for (const [markTag, labels] of missingByTag.entries()) {
          diagnostics.push({
            abs_f: ev.abs_f,
            sub_f: ev.sub_f,
            severity: 'info',
            code: 'MISSING_SYNERGY_MARK',
            commandId: ev.commandId,
            actor: ev.actor,
            actionId: ev.actionId,
            targetId: enemyId,
            message: translate(locale, 'engine.lint.missingSynergyMark', {
              action: ev.actionId,
              seq: ev.seq,
              enemy: enemySnap.name,
              mark: markTag,
              labels: labels.join(' / '),
            }),
          });
        }
      }
    }
  }

  // 3. 専属回数上限・クールタイム違反およびリソース不足リント（analyzeBattleResources 統合）
  // 既存サンプル譜面の error / warning ゼロ互換を維持するため、回数・CT 違反は warning、リソース不足は info 区分とする
  const resourceAnalysis = analyzeBattleResources(sim);
  const resolveActorLabel = (actorId: string): string =>
    actorId === 'chief'
      ? translate(locale, 'actor.chief')
      : resolveLocalizedText(sim.dataset.convicts[actorId]?.name, locale, undefined, actorId);
  const resolveActionName = (actorId: string, actionId: string): string => {
    if (actorId === 'chief') {
      return resolveLocalizedText(
        sim.dataset.chiefPotestas[actionId]?.name,
        locale,
        undefined,
        actionId
      );
    }
    const act = sim.dataset.convicts[actorId]?.actions.find((a) => a.id === actionId);
    return resolveLocalizedText(act?.name, locale, undefined, actionId);
  };

  for (const v of resourceAnalysis.actionViolations) {
    const actorLabel = resolveActorLabel(v.actor);
    const actionLabel = resolveActionName(v.actor, v.actionId);
    if (v.kind === 'max_uses_exceeded') {
      diagnostics.push({
        abs_f: v.abs_f,
        sub_f: v.sub_f,
        severity: 'warning',
        code: 'ACTION_MAX_USES_EXCEEDED',
        commandId: v.commandId,
        actor: v.actor,
        actionId: v.actionId,
        message: translate(locale, 'engine.lint.actionMaxUsesExceeded', {
          actor: actorLabel,
          action: actionLabel,
          used: v.usedCount ?? 0,
          maxUses: v.maxUses ?? 0,
        }),
      });
    } else if (v.kind === 'cooldown_violation') {
      const cdSec = ((v.cooldownF ?? 0) / Math.max(1, sim.fps)).toFixed(1);
      const remSec = ((v.remainingCooldownF ?? 0) / Math.max(1, sim.fps)).toFixed(1);
      diagnostics.push({
        abs_f: v.abs_f,
        sub_f: v.sub_f,
        severity: 'warning',
        code: 'ACTION_ON_COOLDOWN',
        commandId: v.commandId,
        actor: v.actor,
        actionId: v.actionId,
        message: translate(locale, 'engine.lint.actionOnCooldown', {
          actor: actorLabel,
          action: actionLabel,
          elapsedF: v.elapsedF ?? 0,
          cooldownF: v.cooldownF ?? 0,
          cdSec,
          remainingF: v.remainingCooldownF ?? 0,
          remSec,
        }),
      });
    }
  }

  for (const sf of resourceAnalysis.resourceShortfalls) {
    const actorLabel = resolveActorLabel(sf.actor);
    const actionLabel = resolveActionName(sf.actor, sf.actionId);
    if (sf.kind === 'chief_energy') {
      diagnostics.push({
        abs_f: sf.abs_f,
        sub_f: sf.sub_f,
        severity: 'info',
        code: 'CHIEF_ENERGY_INSUFFICIENT',
        commandId: sf.commandId,
        actor: sf.actor,
        actionId: sf.actionId,
        message: translate(locale, 'engine.lint.chiefEnergyInsufficient', {
          actor: actorLabel,
          action: actionLabel,
          required: formatResourceAmount(sf.required),
          available: formatResourceAmount(sf.available),
          deficit: formatResourceAmount(sf.deficit),
        }),
      });
    } else {
      diagnostics.push({
        abs_f: sf.abs_f,
        sub_f: sf.sub_f,
        severity: 'info',
        code: 'UNIT_RESOURCE_INSUFFICIENT',
        commandId: sf.commandId,
        actor: sf.actor,
        actionId: sf.actionId,
        message: translate(locale, 'engine.lint.unitResourceInsufficient', {
          actor: actorLabel,
          action: actionLabel,
          resource: resolveResourceLabel(sf.resource, sf.actor, locale),
          required: formatResourceAmount(sf.required),
          available: formatResourceAmount(sf.available),
          deficit: formatResourceAmount(sf.deficit),
        }),
      });
    }
  }

  // 3.5. 移動回数枯渇・移動範囲制限外・召喚物移動不可/未召喚による不発リント（2者スワップは先頭側 1 件に集約）
  for (const rej of resourceAnalysis.rejectedCommands) {
    if (rej.isSwapSecondary) continue;
    if (
      rej.kind !== 'move_count' &&
      rej.kind !== 'move_restriction' &&
      rej.kind !== 'summon_move_invalid'
    ) {
      continue;
    }
    const actorLabel = formatCommandActorLabel(sim.dataset, rej.actor, rej.summonId, locale);
    const partnerLabel = rej.swapPartnerActor
      ? formatCommandActorLabel(sim.dataset, rej.swapPartnerActor, rej.swapPartnerSummonId, locale)
      : '';
    const fromX = rej.fromPos?.x ?? 0;
    const fromY = rej.fromPos?.y ?? 0;
    const toX = rej.toPos?.x ?? 0;
    const toY = rej.toPos?.y ?? 0;

    if (rej.kind === 'summon_move_invalid') {
      const spec = rej.summonId
        ? resolveConvictSummonSpec(sim.dataset.convicts[rej.actor], rej.summonId)
        : null;
      const summonName = resolveLocalizedText(spec?.label, locale, undefined, rej.summonId ?? '');
      const ownerName = resolveActorLabel(rej.actor);
      diagnostics.push({
        abs_f: rej.abs_f,
        sub_f: rej.sub_f,
        severity: 'warning',
        code: 'ALLY_SUMMON_MOVE_INVALID',
        commandId: rej.commandId,
        actor: rej.actor,
        actionId: rej.actionId,
        targetId: rej.summonId,
        message:
          rej.reason === 'summon_not_movable'
            ? translate(locale, 'engine.lint.summonMoveNotMovable', {
                owner: ownerName,
                summon: summonName,
                toX,
                toY,
              })
            : translate(locale, 'engine.lint.summonMoveNotActive', {
                owner: ownerName,
                summon: summonName,
                toX,
                toY,
              }),
      });
    } else if (rej.kind === 'move_count') {
      diagnostics.push({
        abs_f: rej.abs_f,
        sub_f: rej.sub_f,
        severity: 'warning',
        code: 'INSUFFICIENT_MOVE_COUNT',
        commandId: rej.commandId,
        actor: rej.actor,
        actionId: rej.actionId,
        message: rej.swapPartnerActor
          ? translate(locale, 'engine.lint.insufficientMoveCountSwap', {
              actor: actorLabel,
              partner: partnerLabel,
              fromX,
              fromY,
              toX,
              toY,
              available: formatResourceAmount(rej.available),
            })
          : translate(locale, 'engine.lint.insufficientMoveCount', {
              actor: actorLabel,
              fromX,
              fromY,
              toX,
              toY,
              available: formatResourceAmount(rej.available),
            }),
      });
    } else {
      const areaText = rej.moveRestriction ? formatAreaSpecLabel(rej.moveRestriction.area) : '';
      const anchorText =
        rej.moveRestriction?.anchor === 'board'
          ? translate(locale, 'moveRestrict.anchor.board')
          : translate(locale, 'moveRestrict.anchor.unit');
      diagnostics.push({
        abs_f: rej.abs_f,
        sub_f: rej.sub_f,
        severity: 'warning',
        code: 'MOVE_OUT_OF_RESTRICTED_RANGE',
        commandId: rej.commandId,
        actor: rej.actor,
        actionId: rej.actionId,
        message: rej.swapPartnerActor
          ? translate(locale, 'engine.lint.moveOutOfRestrictedRangeSwap', {
              actor: actorLabel,
              partner: partnerLabel,
              fromX,
              fromY,
              toX,
              toY,
              area: areaText,
              anchor: anchorText,
            })
          : translate(locale, 'engine.lint.moveOutOfRestrictedRange', {
              actor: actorLabel,
              fromX,
              fromY,
              toX,
              toY,
              area: areaText,
              anchor: anchorText,
            }),
      });
    }
  }

  // 4. 開幕召喚キャンセル警告（opening_summon_guard: 例 L.L. 10F 以内移動で【タマちゃん】消滅、11F 以降維持）
  for (const cancel of sim.cancelledOpeningSummons ?? []) {
    const actorLabel = resolveActorLabel(cancel.unitId);
    const summonLabel = resolveLocalizedText(cancel.summonName, locale, undefined, cancel.summonId);
    const cancelUntilClock = formatRemainingTime(cancel.cancelUntilF, sim.timeLimitF, sim.fps);
    const safeF = cancel.cancelUntilF + 1;
    const safeClock = formatRemainingTime(safeF, sim.timeLimitF, sim.fps);
    diagnostics.push({
      abs_f: cancel.cancelledAtF,
      sub_f: cancel.cancelledAtSubF,
      severity: 'warning',
      code: 'OPENING_SUMMON_CANCELLED',
      commandId: cancel.commandId,
      actor: cancel.unitId,
      actionId: 'move',
      targetId: cancel.summonId,
      message: translate(locale, 'engine.lint.openingSummonCancelled', {
        actor: actorLabel,
        summon: summonLabel,
        movedF: cancel.cancelledAtF,
        cancelUntilF: cancel.cancelUntilF,
        cancelUntilClock,
        safeF,
        safeClock,
      }),
    });
  }

  // 5. 詠唱中移動キャンセル警告（cancel_on_move_during_cast: [t0, t0 + cast_delay_frames) 内の移動で召喚・着弾キャンセル）
  for (const cancel of sim.cancelledCasts ?? []) {
    const actorLabel = resolveActorLabel(cancel.actor);
    const actionLabel = resolveActionName(cancel.actor, cancel.actionId);
    const safeF = cancel.castAbsF + cancel.castDelayFrames;
    const safeClock = formatRemainingTime(safeF, sim.timeLimitF, sim.fps);
    diagnostics.push({
      abs_f: cancel.cancelledAtF,
      sub_f: cancel.cancelledAtSubF,
      severity: 'warning',
      code: 'CAST_CANCELLED_BY_MOVE',
      commandId: cancel.commandId,
      actor: cancel.actor,
      actionId: cancel.actionId,
      targetId: cancel.moveCommandId,
      message: translate(locale, 'engine.lint.castCancelledByMove', {
        actor: actorLabel,
        action: actionLabel,
        castF: cancel.castAbsF,
        movedF: cancel.cancelledAtF,
        delayF: cancel.castDelayFrames,
        safeF,
        safeClock,
      }),
    });
  }

  // 6. 味方占有マスへの召喚不可警告（cannot_summon_on_ally_tile）
  for (const warn of sim.summonOnAllyTileWarnings ?? []) {
    const actorLabel = resolveActorLabel(warn.actor);
    const summonLabel = resolveLocalizedText(warn.summonLabel, locale, undefined, warn.summonId);
    const occupantLabel = resolveActorLabel(warn.occupantAllyId);
    diagnostics.push({
      abs_f: warn.absF,
      sub_f: warn.subF,
      severity: 'warning',
      code: 'SUMMON_ON_ALLY_TILE',
      commandId: warn.commandId,
      actor: warn.actor,
      actionId: warn.actionId,
      targetId: warn.summonId,
      message: translate(locale, 'engine.lint.summonOnAllyTile', {
        actor: actorLabel,
        summon: summonLabel,
        x: warn.pos.x,
        y: warn.pos.y,
        occupant: occupantLabel,
      }),
    });
  }

  // 7. 汎用再構築（Reforge）＆汎用 EX 設定の整合性・特化制限・コスト上限・未解放アクション使用チェック
  for (const rEntry of sim.roster.entries) {
    const convict = sim.dataset.convicts[rEntry.convict_id];
    const actorLabel = resolveActorLabel(rEntry.convict_id);
    const rIssues = validateUnitReforge(convict, rEntry, sim.dataset.reforgeExAnchors);
    for (const rIssue of rIssues) {
      if (rIssue.code === 'REFORGE_COST_EXCEEDED') {
        diagnostics.push({
          abs_f: 0,
          sub_f: 0,
          severity: 'error',
          code: 'REFORGE_COST_EXCEEDED',
          commandId: `roster:${rEntry.convict_id}:reforge`,
          actor: rEntry.convict_id,
          message: translate(locale, 'engine.lint.reforgeCostExceeded', {
            actor: actorLabel,
            usedCost: rIssue.usedCost ?? 0,
            maxCost: rIssue.maxCost ?? 0,
          }),
        });
      } else if (rIssue.code === 'REFORGE_EX_TENDENCY_MISMATCH') {
        diagnostics.push({
          abs_f: 0,
          sub_f: 0,
          severity: 'error',
          code: 'REFORGE_EX_TENDENCY_MISMATCH',
          commandId: `roster:${rEntry.convict_id}:reforge`,
          actor: rEntry.convict_id,
          targetId: rIssue.exAnchorId,
          message: translate(locale, 'engine.lint.reforgeExTendencyMismatch', {
            actor: actorLabel,
            exAnchorId: rIssue.exAnchorId ?? '',
            tendency: rIssue.convictTendency
              ? getTendencyLabel(rIssue.convictTendency, locale)
              : '',
            allowed: (rIssue.allowedTendencies ?? [])
              .map((td) => getTendencyLabel(td, locale))
              .join(' / '),
          }),
        });
      } else {
        let msgKey:
          | 'engine.lint.reforgeUnsupported'
          | 'engine.lint.reforgeUnknownAnchor'
          | 'engine.lint.reforgeDuplicateAnchor'
          | 'engine.lint.reforgeAnchorStageLocked'
          | 'engine.lint.reforgeExclusiveConflict'
          | 'engine.lint.reforgeUnknownExAnchor'
          | 'engine.lint.reforgeDuplicateExAnchor'
          | 'engine.lint.reforgeExStageLocked'
          | 'engine.lint.reforgeExLimitExceeded';
        switch (rIssue.code) {
          case 'REFORGE_UNSUPPORTED':
            msgKey = 'engine.lint.reforgeUnsupported';
            break;
          case 'REFORGE_UNKNOWN_ANCHOR':
            msgKey = 'engine.lint.reforgeUnknownAnchor';
            break;
          case 'REFORGE_DUPLICATE_ANCHOR':
            msgKey = 'engine.lint.reforgeDuplicateAnchor';
            break;
          case 'REFORGE_ANCHOR_STAGE_LOCKED':
            msgKey = 'engine.lint.reforgeAnchorStageLocked';
            break;
          case 'REFORGE_EXCLUSIVE_GROUP_CONFLICT':
            msgKey = 'engine.lint.reforgeExclusiveConflict';
            break;
          case 'REFORGE_UNKNOWN_EX_ANCHOR':
            msgKey = 'engine.lint.reforgeUnknownExAnchor';
            break;
          case 'REFORGE_DUPLICATE_EX_ANCHOR':
            msgKey = 'engine.lint.reforgeDuplicateExAnchor';
            break;
          case 'REFORGE_EX_STAGE_LOCKED':
            msgKey = 'engine.lint.reforgeExStageLocked';
            break;
          case 'REFORGE_EX_LIMIT_EXCEEDED':
            msgKey = 'engine.lint.reforgeExLimitExceeded';
            break;
        }
        diagnostics.push({
          abs_f: 0,
          sub_f: 0,
          severity: 'error',
          code: 'REFORGE_CONFIG_INVALID',
          commandId: `roster:${rEntry.convict_id}:reforge`,
          actor: rEntry.convict_id,
          targetId: rIssue.exAnchorId ?? rIssue.anchorId,
          message: translate(locale, msgKey, {
            actor: actorLabel,
            anchorId: rIssue.anchorId ?? '',
            exAnchorId: rIssue.exAnchorId ?? '',
            requiredStage: rIssue.requiredStage ?? 1,
            currentStage: rIssue.currentStage ?? 0,
            group: rIssue.exclusiveGroup ?? '',
            max: rIssue.maxExAnchors ?? 1,
          }),
        });
      }
    }
  }

  for (const cmd of sim.chart.commands) {
    if (cmd.actor === 'chief' || cmd.action_id === 'move') continue;
    const convict = sim.dataset.convicts[cmd.actor];
    const rEntry = sim.roster.entries.find((e) => e.convict_id === cmd.actor);
    const lockInfo = isActionLockedByReforge(
      convict,
      rEntry,
      cmd.action_id,
      sim.dataset.reforgeExAnchors
    );
    if (lockInfo.locked) {
      diagnostics.push({
        abs_f: cmd.input_f,
        sub_f: cmd.sub_f,
        severity: 'error',
        code: 'REFORGE_ACTION_LOCKED',
        commandId: cmd.id,
        actor: cmd.actor,
        actionId: cmd.action_id,
        message: translate(locale, 'engine.lint.reforgeActionLocked', {
          actor: resolveActorLabel(cmd.actor),
          action: resolveActionName(cmd.actor, cmd.action_id),
          anchors: lockInfo.requiredAnchorIds.join(', '),
        }),
      });
    }
  }

  // 7. 同一フレーム（input_f）の能動コマンド重複診断（実機 15fps の 1F 1操作排他制限）
  const sameFrameConflicts = detectSameFrameActiveCommandConflicts(sim.chart, sim.dataset);
  for (const conflict of sameFrameConflicts) {
    const primaryDuplicate =
      conflict.commands.find((ref) => ref.slotIndex >= 1)?.command ??
      conflict.commands[1]?.command ??
      conflict.commands[0]?.command;
    if (!primaryDuplicate) {
      continue;
    }
    diagnostics.push({
      abs_f: conflict.frame,
      sub_f: 0,
      severity: 'error',
      code: 'SAME_FRAME_ACTIVE_COMMAND_CONFLICT',
      commandId: primaryDuplicate.id,
      actor: primaryDuplicate.actor,
      actionId: primaryDuplicate.action_id,
      message: translate(locale, 'engine.lint.sameFrameActiveCommandConflict', {
        frame: conflict.frame,
        count: conflict.operationCount,
        commands: formatSameFrameConflictCommandsSummary(conflict, sim.dataset, locale),
      }),
    });
  }

  diagnostics.sort((a, b) => {
    const timeCmp = compareTimePoint(a, b);
    if (timeCmp !== 0) return timeCmp;
    const sevCmp = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
    if (sevCmp !== 0) return sevCmp;
    const codeCmp = a.code.localeCompare(b.code);
    if (codeCmp !== 0) return codeCmp;
    return (a.targetId ?? '').localeCompare(b.targetId ?? '');
  });

  return diagnostics;
}
