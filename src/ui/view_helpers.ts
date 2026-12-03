// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import {
  compareTimePoint,
  formatRemainingTime,
  type BattleSnapshot,
  type DamageHitRecord,
  type DamageLedger,
  type LintDiagnostic,
  type SimulationTimeline,
  type TimelineEvent,
} from '../engine/index.ts';
import type { ChartCommand, GameDataset, RosterFile, Tendency } from '../schema/index.ts';
import type {
  DamageActionOption,
  EvalMomentMode,
  FormulaTargetSelection,
  LogRow,
  PhaseFlowCard,
  PhaseFlowGroup,
  PositionedTimelinePin,
  ResolutionMode,
  TimelineBand,
  TimelineLane,
  TimelinePin,
} from './types.ts';

export const TENDENCY_META: Record<
  Tendency,
  { label: string; short: string; color: string; bg: string }
> = {
  endura: { label: '堅忍', short: '堅', color: '#60a5fa', bg: '#1e3a5f' },
  fury: { label: 'フューリー', short: '狂', color: '#f87171', bg: '#5c1f25' },
  umbra: { label: 'アンブラ', short: '暗', color: '#c084fc', bg: '#3e215c' },
  reticle: { label: 'レチクル', short: '精', color: '#fbbf24', bg: '#543c14' },
  arcane: { label: 'アーケイン', short: '秘', color: '#38bdf8', bg: '#133d54' },
  catalyst: { label: 'カタリシス', short: '啓', color: '#34d399', bg: '#154736' },
};

export function getTendencyColor(tendency: Tendency | undefined): string {
  return tendency ? TENDENCY_META[tendency].color : '#94a3b8';
}

export function getTendencyBg(tendency: Tendency | undefined): string {
  return tendency ? TENDENCY_META[tendency].bg : '#273142';
}

export function getTendencyShort(tendency: Tendency | undefined): string {
  return tendency ? TENDENCY_META[tendency].short : '●';
}

export function getShortUnitName(name: string): string {
  return name.length <= 4 ? name : name.slice(0, 4);
}

export function resolveActorName(dataset: GameDataset, actorId: string): string {
  if (actorId === 'chief') {
    return '局長';
  }
  if (actorId === 'stage') {
    return 'ステージ';
  }
  const convict = dataset.convicts[actorId];
  if (convict) {
    return convict.name;
  }
  const mod = dataset.modules[actorId];
  if (mod) {
    return mod.name;
  }
  for (const st of Object.values(dataset.stages)) {
    const enemy = st.enemies.find((e) => e.instance_id === actorId);
    if (enemy) {
      return enemy.name;
    }
  }
  return actorId;
}

export function resolveActionLabel(dataset: GameDataset, actorId: string, actionId: string): string {
  if (actionId === 'move') {
    return '移動';
  }
  if (actorId === 'chief') {
    return dataset.chiefPotestas[actionId]?.name ?? actionId;
  }
  const convict = dataset.convicts[actorId];
  return convict?.actions.find((a) => a.id === actionId)?.name ?? actionId;
}

export function formatTargetLabel(
  sim: SimulationTimeline,
  targetPos?: { x: number; y: number },
  targetUnit?: string
): string {
  const parts: string[] = [];
  if (targetUnit) {
    const enemy = sim.stage.enemies.find((e) => e.instance_id === targetUnit);
    parts.push(enemy ? enemy.name : resolveActorName(sim.dataset, targetUnit));
  }
  if (targetPos) {
    parts.push(`(${targetPos.x},${targetPos.y})`);
  }
  return parts.length > 0 ? parts.join(' ') : '—';
}

function pickPrimaryHit(
  sim: SimulationTimeline,
  hits: readonly DamageHitRecord[]
): DamageHitRecord | undefined {
  if (hits.length === 0) return undefined;
  const bossIds = new Set(
    sim.stage.enemies.filter((e) => e.classification === 'boss').map((e) => e.instance_id)
  );
  const bossHit = hits.find((h) => bossIds.has(h.targetEnemyId));
  if (bossHit) return bossHit;
  let best = hits[0];
  for (const h of hits) {
    if (best && h.effectiveMultiplier > best.effectiveMultiplier) {
      best = h;
    }
  }
  return best;
}

// タイムラインからログ行を生成する（コマンド・着弾・コア露出・ブレイク）
export function buildLogRows(sim: SimulationTimeline, ledger?: DamageLedger): LogRow[] {
  const rows: LogRow[] = [];
  const hitsByEventId = new Map<string, DamageHitRecord[]>();
  if (ledger) {
    for (const hit of ledger.hits) {
      const list = hitsByEventId.get(hit.eventId) ?? [];
      list.push(hit);
      hitsByEventId.set(hit.eventId, list);
    }
  }

  for (const ev of sim.events) {
    if (ev.kind === 'command_input') {
      const cmd = ev.command;
      const isMove = cmd.action_id === 'move';
      const isCancel = cmd.purpose === 'cancel';
      rows.push({
        id: ev.id,
        abs_f: ev.abs_f,
        sub_f: ev.sub_f,
        priority: ev.priority,
        kind: 'command',
        actorId: cmd.actor,
        actorName: resolveActorName(sim.dataset, cmd.actor),
        actionId: cmd.action_id,
        actionLabel: resolveActionLabel(sim.dataset, cmd.actor, cmd.action_id),
        targetLabel: formatTargetLabel(sim, cmd.target_pos, cmd.target_unit),
        memo: cmd.memo,
        phase: cmd.phase,
        tier: cmd.tier,
        purpose: cmd.purpose,
        isMove,
        isCancel,
        actionCategory: ev.actionCategory,
        commandId: cmd.id,
      });
      continue;
    }

    if (ev.kind === 'core_expose') {
      const enemy = sim.stage.enemies.find((e) => e.instance_id === ev.enemyId);
      rows.push({
        id: ev.id,
        abs_f: ev.abs_f,
        sub_f: ev.sub_f,
        priority: ev.priority,
        kind: 'core_expose',
        actorId: ev.enemyId,
        actorName: enemy?.name ?? ev.enemyId,
        actionId: 'core_expose',
        actionLabel: `コア露出 (◆${ev.count})`,
        targetLabel: enemy?.name ?? ev.enemyId,
        memo: ev.note,
        isMove: false,
        isCancel: false,
        detailBadge: 'コア露出',
      });
      continue;
    }

    if (ev.kind === 'core_break_start') {
      const enemy = sim.stage.enemies.find((e) => e.instance_id === ev.enemyId);
      rows.push({
        id: ev.id,
        abs_f: ev.abs_f,
        sub_f: ev.sub_f,
        priority: ev.priority,
        kind: 'core_break_start',
        actorId: ev.sourceActor,
        actorName: resolveActorName(sim.dataset, ev.sourceActor),
        actionId: 'core_break',
        actionLabel: `コアブレイク (${(ev.breakDurationF / sim.fps).toFixed(1)}s)`,
        targetLabel: enemy?.name ?? ev.enemyId,
        isMove: false,
        isCancel: false,
        commandId: ev.sourceCommandId,
        detailBadge: 'BREAK',
      });
      continue;
    }

    if (ev.kind === 'core_break_end') {
      const enemy = sim.stage.enemies.find((e) => e.instance_id === ev.enemyId);
      rows.push({
        id: ev.id,
        abs_f: ev.abs_f,
        sub_f: ev.sub_f,
        priority: ev.priority,
        kind: 'core_break_end',
        actorId: ev.enemyId,
        actorName: enemy?.name ?? ev.enemyId,
        actionId: 'core_break_end',
        actionLabel: 'ブレイク終了',
        targetLabel: enemy?.name ?? ev.enemyId,
        isMove: false,
        isCancel: false,
        detailBadge: '回復',
      });
      continue;
    }

    if (ev.kind === 'effect_hit') {
      const eff = ev.effect;
      const baseAction = resolveActionLabel(sim.dataset, ev.actor, ev.actionId);
      let detail = '';
      let badge = '';
      let isDamageHit = false;
      let effectiveMultiplier: number | undefined;
      let damageHitCount: number | undefined;
      let targetEnemyId: string | undefined;
      let extraMemo: string | undefined;

      if (eff.type === 'dmg') {
        isDamageHit = true;
        const eventHits = hitsByEventId.get(ev.id) ?? [];
        const primary = pickPrimaryHit(sim, eventHits);
        if (primary) {
          effectiveMultiplier = primary.effectiveMultiplier;
          targetEnemyId = primary.targetEnemyId;
          damageHitCount = eventHits.length;
          if (eventHits.length > 1) {
            extraMemo = eventHits
              .map((h) => {
                const ename =
                  sim.stage.enemies.find((e) => e.instance_id === h.targetEnemyId)?.name ??
                  h.targetEnemyId;
                return `${ename} ×${h.effectiveMultiplier.toFixed(2)}`;
              })
              .join(' / ');
          }
        } else {
          targetEnemyId = ev.targetEnemyIds[0];
        }
        detail = `${baseAction} 着弾 [seq${ev.seq} / 基礎×${eff.mult}]`;
        badge = 'DMG';
      } else if (eff.type === 'core') {
        detail = `${baseAction} 破核 [seq${ev.seq} -${eff.value}]`;
        badge = 'CORE';
      } else if (eff.type === 'mark') {
        detail = `${baseAction} マーク付与 [${eff.tag}]`;
        badge = 'MARK';
      } else if (eff.type === 'field') {
        detail = `${baseAction} 力場展開 [${eff.label}]`;
        badge = 'FIELD';
      } else if (eff.type === 'buff') {
        detail = `${baseAction} バフ [${eff.modifier.label}]`;
        badge = 'BUFF';
      } else if (eff.type === 'energy') {
        detail = `${baseAction} エネルギー +${eff.amount}`;
        badge = 'EN';
      } else {
        continue;
      }

      const targetEnemies = ev.targetEnemyIds
        .map((id) => sim.stage.enemies.find((e) => e.instance_id === id)?.name ?? id)
        .join(', ');

      rows.push({
        id: ev.id,
        abs_f: ev.abs_f,
        sub_f: ev.sub_f,
        priority: ev.priority,
        kind: 'hit',
        actorId: ev.actor,
        actorName: resolveActorName(sim.dataset, ev.actor),
        actionId: ev.actionId,
        actionLabel: detail,
        targetLabel: targetEnemies || `(${ev.targetPos.x},${ev.targetPos.y})`,
        memo: extraMemo,
        isMove: false,
        isCancel: false,
        commandId: ev.commandId,
        detailBadge: badge,
        isDamageHit,
        effectiveMultiplier,
        damageHitCount,
        targetEnemyId,
        seq: ev.seq,
      });
    }
  }

  return rows;
}

// 移動フィルタ（既定: reposition 非表示・cancel 保持）と解像度モードに応じてログ行をフィルタリングする
export function filterLogRows(
  rows: readonly LogRow[],
  showAllMoves: boolean,
  resolutionMode: ResolutionMode = 3
): LogRow[] {
  return rows.filter((row) => {
    // 通常移動 (purpose: 'reposition') はデフォルト非表示、モーキャン (purpose: 'cancel') は常に表示
    if (!showAllMoves && row.isMove && row.purpose === 'reposition') {
      return false;
    }
    if (resolutionMode === 2) {
      // バフ帯モードではコマンドとコア露出・ブレイク節目に整理表示する
      return row.kind !== 'hit';
    }
    return true;
  });
}

// 解像度モード 1（かんたんフロー）用の phase 別手順カードを構築する
export function buildPhaseFlowGroups(
  sim: SimulationTimeline,
  showAllMoves: boolean
): PhaseFlowGroup[] {
  const commandIndexById = new Map<string, { order: number; cmd: ChartCommand }>();
  const visibleCommands = sim.sortedCommands.filter(
    (cmd) => showAllMoves || !(cmd.action_id === 'move' && cmd.purpose === 'reposition')
  );

  visibleCommands.forEach((cmd, idx) => {
    commandIndexById.set(cmd.id, { order: idx + 1, cmd });
  });

  const groupMap = new Map<string, PhaseFlowCard[]>();

  visibleCommands.forEach((cmd, idx) => {
    const phase = cmd.phase && cmd.phase.trim().length > 0 ? cmd.phase.trim() : '基本手順';
    const convict = cmd.actor === 'chief' ? undefined : sim.dataset.convicts[cmd.actor];
    const dependencyLabels = cmd.depends_on.map((depId) => {
      const found = commandIndexById.get(depId);
      if (!found) {
        return depId;
      }
      const depActor = resolveActorName(sim.dataset, found.cmd.actor);
      const depAction = resolveActionLabel(sim.dataset, found.cmd.actor, found.cmd.action_id);
      return `#${found.order} ${depActor}「${depAction}」`;
    });

    const card: PhaseFlowCard = {
      order: idx + 1,
      command: cmd,
      actorName: resolveActorName(sim.dataset, cmd.actor),
      tendency: convict?.tendency,
      actionLabel: resolveActionLabel(sim.dataset, cmd.actor, cmd.action_id),
      targetLabel: formatTargetLabel(sim, cmd.target_pos, cmd.target_unit),
      dependencyLabels,
      isCancel: cmd.purpose === 'cancel',
    };

    const list = groupMap.get(phase) ?? [];
    list.push(card);
    groupMap.set(phase, list);
  });

  return Array.from(groupMap.entries()).map(([phase, cards]) => ({
    phase,
    cards,
  }));
}

// タイムラインの各トラック（ダメージサマリ・敵・局長・各味方）の帯・ピンを構築する
export function buildTimelineLanes(
  sim: SimulationTimeline,
  maxFrame: number,
  ledger?: DamageLedger
): TimelineLane[] {
  const lanes: TimelineLane[] = [];
  const fmtTipTime = (absF: number): string =>
    `残 ${formatRemainingTime(absF, sim.timeLimitF, sim.fps)} / ${absF}F`;

  const hitsByEventId = new Map<string, DamageHitRecord[]>();
  if (ledger) {
    for (const hit of ledger.hits) {
      const list = hitsByEventId.get(hit.eventId) ?? [];
      list.push(hit);
      hitsByEventId.set(hit.eventId, list);
    }
  }

  // 0. ダメージ発生（DMG）サマリレーン（最上段に固定配置し、着弾Fと倍率を一望できるようにする）
  if (ledger) {
    const hitsByTimeKey = new Map<string, DamageHitRecord[]>();
    for (const hit of ledger.hits) {
      const key = `${hit.absF}:${hit.subF}`;
      const list = hitsByTimeKey.get(key) ?? [];
      list.push(hit);
      hitsByTimeKey.set(key, list);
    }

    const dmgSummaryPins: TimelinePin[] = [];
    for (const pt of ledger.damageFrames) {
      const key = `${pt.abs_f}:${pt.sub_f}`;
      const frameHits = hitsByTimeKey.get(key) ?? [];
      if (frameHits.length === 0) continue;

      const primary = pickPrimaryHit(sim, frameHits);
      const primaryEnemyId = primary?.targetEnemyId ?? frameHits[0]?.targetEnemyId;
      const primaryEnemyHits = frameHits.filter((h) => h.targetEnemyId === primaryEnemyId);
      const primaryEnemyMult = primaryEnemyHits.reduce((acc, h) => acc + h.effectiveMultiplier, 0);
      const uniqueTargets = new Set(frameHits.map((h) => h.targetEnemyId)).size;

      const label =
        uniqueTargets > 1
          ? `×${primaryEnemyMult.toFixed(2)} (+${uniqueTargets - 1})`
          : `×${primaryEnemyMult.toFixed(2)}`;
      const shortLabel = `×${primaryEnemyMult.toFixed(1)}`;

      const detailLines = frameHits.map((h) => {
        const casterName = resolveActorName(sim.dataset, h.casterId);
        const actionName = resolveActionLabel(sim.dataset, h.casterId, h.actionId);
        const enemyName =
          sim.stage.enemies.find((e) => e.instance_id === h.targetEnemyId)?.name ??
          h.targetEnemyId;
        return `${casterName}「${actionName}」→ ${enemyName} ×${h.effectiveMultiplier.toFixed(2)}${
          h.isCoreBrokenAtHit ? ' [BREAK]' : ''
        }`;
      });

      dmgSummaryPins.push({
        id: `dmg_sum_${pt.abs_f}_${pt.sub_f}`,
        abs_f: pt.abs_f,
        sub_f: pt.sub_f,
        kind: 'damage_summary',
        label,
        shortLabel,
        tooltip: `[DMG ${fmtTipTime(pt.abs_f)}] ${detailLines.join(' ／ ')}`,
        sourceUnitId: primary?.casterId,
        targetEnemyId: primaryEnemyId,
        actionId: primary?.actionId,
        seq: primary?.seq,
        effectiveMultiplier: primaryEnemyMult,
        hitCount: frameHits.length,
      });
    }

    lanes.push({
      id: 'lane_damage_summary',
      unitId: '__damage_summary__',
      kind: 'damage_summary',
      label: 'ダメージ発生 (DMG)',
      sublabel: `${ledger.damageFrames.length}F / ${ledger.hits.length} Hit`,
      accentColor: '#fb7185',
      bands: [],
      pins: dmgSummaryPins,
    });
  }

  // 1. 敵レーン（コア露出帯・ブレイク帯・出現／索敵ピン）
  for (const enemy of sim.stage.enemies) {
    const bands: TimelineBand[] = [];
    const pins: TimelinePin[] = [];

    pins.push({
      id: `appear_${enemy.instance_id}`,
      abs_f: enemy.spawn.appear_f,
      sub_f: 0,
      kind: 'appear',
      label: '出現',
      tooltip: `${enemy.name} 出現 (${fmtTipTime(enemy.spawn.appear_f)})`,
      sourceUnitId: enemy.instance_id,
    });
    if (enemy.spawn.targetable_f !== enemy.spawn.appear_f) {
      pins.push({
        id: `targetable_${enemy.instance_id}`,
        abs_f: enemy.spawn.targetable_f,
        sub_f: 0,
        kind: 'targetable',
        label: '索敵可',
        tooltip: `${enemy.name} 索敵解禁 (${fmtTipTime(enemy.spawn.targetable_f)})`,
        sourceUnitId: enemy.instance_id,
      });
    }

    let currentExposeStart: number | null =
      enemy.core_spec.initial_state === 'exposed' ? enemy.spawn.appear_f : null;
    let currentExposeCount = enemy.core_spec.initial_cores;
    let currentBreakStart: number | null = null;

    for (const ev of sim.events) {
      if (ev.kind === 'core_expose' && ev.enemyId === enemy.instance_id) {
        currentExposeStart = ev.abs_f;
        currentExposeCount = ev.count;
      } else if (ev.kind === 'core_break_start' && ev.enemyId === enemy.instance_id) {
        if (currentExposeStart !== null) {
          bands.push({
            id: `expose_${enemy.instance_id}_${currentExposeStart}`,
            kind: 'core_expose',
            startF: currentExposeStart,
            endF: ev.abs_f,
            label: `露出 ◆${currentExposeCount}`,
            tooltip: `${enemy.name} コア露出 ◆${currentExposeCount} (${fmtTipTime(currentExposeStart)} 〜 ${fmtTipTime(ev.abs_f)})`,
            sourceUnitId: enemy.instance_id,
          });
          currentExposeStart = null;
        }
        currentBreakStart = ev.abs_f;
      } else if (ev.kind === 'core_break_end' && ev.enemyId === enemy.instance_id) {
        if (currentBreakStart !== null) {
          bands.push({
            id: `break_${enemy.instance_id}_${currentBreakStart}`,
            kind: 'core_break',
            startF: currentBreakStart,
            endF: ev.abs_f,
            label: 'BREAK ×1.5',
            tooltip: `${enemy.name} コアブレイク (${fmtTipTime(currentBreakStart)} 〜 ${fmtTipTime(ev.abs_f)})`,
            sourceUnitId: enemy.instance_id,
          });
          currentBreakStart = null;
        }
      }
    }

    if (currentExposeStart !== null) {
      bands.push({
        id: `expose_${enemy.instance_id}_${currentExposeStart}`,
        kind: 'core_expose',
        startF: currentExposeStart,
        endF: maxFrame,
        label: `露出 ◆${currentExposeCount}`,
        tooltip: `${enemy.name} コア露出 ◆${currentExposeCount} (${fmtTipTime(currentExposeStart)}〜)`,
        sourceUnitId: enemy.instance_id,
      });
    }
    if (currentBreakStart !== null) {
      bands.push({
        id: `break_${enemy.instance_id}_${currentBreakStart}`,
        kind: 'core_break',
        startF: currentBreakStart,
        endF: maxFrame,
        label: 'BREAK ×1.5',
        tooltip: `${enemy.name} コアブレイク (${fmtTipTime(currentBreakStart)}〜)`,
        sourceUnitId: enemy.instance_id,
      });
    }

    lanes.push({
      id: `lane_enemy_${enemy.instance_id}`,
      unitId: enemy.instance_id,
      kind: 'enemy',
      label: enemy.name,
      sublabel: enemy.classification === 'boss' ? `BOSS ${enemy.size}` : enemy.size,
      accentColor: enemy.classification === 'boss' ? '#f43f5e' : '#fb923c',
      bands,
      pins,
    });
  }

  // 2. 局長レーン（chief_enabled または局長コマンドがある場合）
  const chiefCmds = sim.events.filter(
    (ev): ev is Extract<TimelineEvent, { kind: 'command_input' }> =>
      ev.kind === 'command_input' && ev.command.actor === 'chief'
  );
  if (sim.stage.chief_enabled || chiefCmds.length > 0) {
    const chiefPins: TimelinePin[] = chiefCmds.map((ev) => {
      const lbl = resolveActionLabel(sim.dataset, 'chief', ev.command.action_id);
      return {
        id: ev.id,
        abs_f: ev.abs_f,
        sub_f: ev.sub_f,
        kind: 'chief',
        label: lbl,
        tooltip: `局長権能「${lbl}」(${fmtTipTime(ev.abs_f)})${ev.command.memo ? ` — ${ev.command.memo}` : ''}`,
        commandId: ev.command.id,
        sourceUnitId: 'chief',
      };
    });
    lanes.push({
      id: 'lane_chief',
      unitId: 'chief',
      kind: 'chief',
      label: '局長',
      sublabel: '権能',
      accentColor: '#eab308',
      bands: [],
      pins: chiefPins,
    });
  }

  // 3. 味方レーン（入力ロック帯・効果保証帯・力場帯・バフ帯・コマンド／着弾ピン）
  for (const entry of sim.roster.entries) {
    const convict = sim.dataset.convicts[entry.convict_id];
    const bands: TimelineBand[] = [];
    const pins: TimelinePin[] = [];

    let openCancelGuard: TimelineBand | null = null;
    let lastCancelMode: string = 'after_lock';

    for (const ev of sim.events) {
      if (ev.kind === 'command_input' && ev.command.actor === entry.convict_id) {
        const cmd = ev.command;
        const actionLabel = resolveActionLabel(sim.dataset, cmd.actor, cmd.action_id);

        if (
          openCancelGuard &&
          lastCancelMode === 'movement_switch_cancel' &&
          cmd.purpose === 'cancel' &&
          (ev.actionCategory === 'switch' || cmd.action_id === 'move') &&
          ev.abs_f < openCancelGuard.endF
        ) {
          openCancelGuard.endF = ev.abs_f;
          openCancelGuard.tooltip += `（${fmtTipTime(ev.abs_f)} で正規キャンセル）`;
          openCancelGuard = null;
        }

        if (ev.inputLockF > 0) {
          bands.push({
            id: `lock_${ev.id}`,
            kind: 'input_lock',
            startF: ev.abs_f,
            endF: ev.abs_f + ev.inputLockF,
            label: `ロック ${ev.inputLockF}F`,
            tooltip: `${actionLabel} 入力ロック (${fmtTipTime(ev.abs_f)} 〜 ${fmtTipTime(ev.abs_f + ev.inputLockF)})`,
            sourceUnitId: entry.convict_id,
          });
        }
        if (ev.cancelGuardF > 0) {
          const guardBand: TimelineBand = {
            id: `guard_${ev.id}`,
            kind: 'cancel_guard',
            startF: ev.abs_f,
            endF: ev.abs_f + ev.cancelGuardF,
            label: `保証 ${ev.cancelGuardF}F`,
            tooltip: `${actionLabel} 効果保証 (${fmtTipTime(ev.abs_f)} 〜 ${fmtTipTime(ev.abs_f + ev.cancelGuardF)})`,
            sourceUnitId: entry.convict_id,
          };
          bands.push(guardBand);
          openCancelGuard = guardBand;
          lastCancelMode = ev.cancelMode;
        }

        pins.push({
          id: ev.id,
          abs_f: ev.abs_f,
          sub_f: ev.sub_f,
          kind:
            cmd.purpose === 'cancel'
              ? 'cancel'
              : cmd.action_id === 'move'
                ? 'move'
                : 'command',
          label: actionLabel,
          shortLabel: actionLabel.length > 6 ? `${actionLabel.slice(0, 6)}…` : actionLabel,
          tooltip: `${convict?.name ?? entry.convict_id} 「${actionLabel}」(${fmtTipTime(ev.abs_f)})${cmd.memo ? ` — ${cmd.memo}` : ''}`,
          commandId: cmd.id,
          sourceUnitId: entry.convict_id,
          actionId: cmd.action_id,
        });
      } else if (ev.kind === 'effect_hit' && ev.actor === entry.convict_id) {
        const eff = ev.effect;
        const actionLabel = resolveActionLabel(sim.dataset, ev.actor, ev.actionId);
        if (eff.type === 'dmg') {
          const eventHits = hitsByEventId.get(ev.id) ?? [];
          const primary = pickPrimaryHit(sim, eventHits);
          const effMult = primary?.effectiveMultiplier;
          const multText = effMult !== undefined ? `×${effMult.toFixed(2)}` : `基礎×${eff.mult}`;
          pins.push({
            id: ev.id,
            abs_f: ev.abs_f,
            sub_f: ev.sub_f,
            kind: 'hit_dmg',
            label: `DMG ${multText}`,
            shortLabel: effMult !== undefined ? `×${effMult.toFixed(1)}` : `s${ev.seq}`,
            tooltip: `${actionLabel} ダメージ着弾 seq${ev.seq} ${multText} (${fmtTipTime(ev.abs_f)})`,
            commandId: ev.commandId,
            sourceUnitId: entry.convict_id,
            targetEnemyId: primary?.targetEnemyId ?? ev.targetEnemyIds[0],
            actionId: ev.actionId,
            seq: ev.seq,
            effectiveMultiplier: effMult,
          });
        } else if (eff.type === 'core') {
          pins.push({
            id: ev.id,
            abs_f: ev.abs_f,
            sub_f: ev.sub_f,
            kind: 'hit_core',
            label: `破核-${eff.value}`,
            shortLabel: `-${eff.value}`,
            tooltip: `${actionLabel} 破核 -${eff.value} (${fmtTipTime(ev.abs_f)})`,
            commandId: ev.commandId,
            sourceUnitId: entry.convict_id,
          });
        } else if (eff.type === 'field') {
          const endF = eff.duration_f < 9999 ? Math.min(maxFrame, ev.abs_f + eff.duration_f) : maxFrame;
          bands.push({
            id: `field_${ev.id}`,
            kind: 'field',
            startF: ev.abs_f,
            endF,
            label: eff.label,
            tooltip: `力場「${eff.label}」(${fmtTipTime(ev.abs_f)} 〜 ${fmtTipTime(endF)})`,
            sourceUnitId: entry.convict_id,
          });
        } else if (eff.type === 'buff') {
          const dur = eff.modifier.duration_f;
          const endF = dur !== undefined && dur < 9999 ? Math.min(maxFrame, ev.abs_f + dur) : maxFrame;
          bands.push({
            id: `buff_${ev.id}`,
            kind: 'buff',
            startF: ev.abs_f,
            endF,
            label: eff.modifier.label,
            tooltip: `バフ「${eff.modifier.label}」(${fmtTipTime(ev.abs_f)} 〜 ${fmtTipTime(endF)})`,
            sourceUnitId: entry.convict_id,
          });
        }
      } else if (ev.kind === 'buff_apply' && ev.sourceUnitId === entry.convict_id) {
        const endF = ev.expiresAtF !== null ? Math.min(maxFrame, ev.expiresAtF) : maxFrame;
        bands.push({
          id: `cb_buff_${ev.id}`,
          kind: 'buff',
          startF: ev.abs_f,
          endF,
          label: ev.modifier.label,
          tooltip: `${ev.modifier.label} (${fmtTipTime(ev.abs_f)} 〜 ${fmtTipTime(endF)})`,
          sourceUnitId: entry.convict_id,
        });
      }
    }

    lanes.push({
      id: `lane_ally_${entry.convict_id}`,
      unitId: entry.convict_id,
      kind: 'ally',
      label: convict?.name ?? entry.convict_id,
      sublabel: `${entry.shackle}枷 / 専${entry.ecb_level}`,
      accentColor: getTendencyColor(convict?.tendency),
      bands,
      pins,
    });
  }

  return lanes;
}

// 同一トラック内の近接ピン同士でラベルが重ならないよう、ズーム倍率と水平衝突判定に応じて
// 上下 2 段（tier 0 / tier 1）へ自動オフセット配置し、極端な密集時はマーカー主体表示へ縮退する。
export function layoutTimelinePins(
  pins: readonly TimelinePin[],
  pxPerFrame: number,
  laneKind: TimelineLane['kind']
): PositionedTimelinePin[] {
  const sorted = [...pins].sort((a, b) => compareTimePoint(a, b));
  const tierEndX: [number, number] = [-Infinity, -Infinity];
  const positioned: PositionedTimelinePin[] = [];

  for (const pin of sorted) {
    const leftPx = pin.abs_f * pxPerFrame;
    const isHitPin = pin.kind === 'hit_dmg' || pin.kind === 'hit_core';

    // 低ズーム時はラベルを省略または短縮してマーカー主体にする
    let wantLabel = false;
    let candidateText = pin.label;

    if (laneKind === 'damage_summary') {
      wantLabel = pxPerFrame >= 1.8;
      candidateText = pxPerFrame >= 5.0 ? pin.label : (pin.shortLabel ?? pin.label);
    } else if (pin.kind === 'hit_dmg') {
      wantLabel = pxPerFrame >= 3.2;
      candidateText = pxPerFrame >= 7.5 ? pin.label : (pin.shortLabel ?? pin.label);
    } else if (pin.kind === 'command' || pin.kind === 'cancel' || pin.kind === 'chief') {
      wantLabel = pxPerFrame >= 3.0;
      candidateText = pxPerFrame >= 8.5 ? pin.label : (pin.shortLabel ?? pin.label);
    } else if (pin.kind === 'appear' || pin.kind === 'targetable') {
      wantLabel = pxPerFrame >= 4.0;
      candidateText = pin.label;
    }

    // 推定テキスト幅（日本語・英数字混在での安全余裕を含む）
    const estWidth = wantLabel ? Math.max(36, candidateText.length * 8.2 + 24) : 18;
    const gap = 4;

    // 味方レーンではコマンド入力を上段(0)、着弾ピン(DMG/CORE)を下段(1)優先にして視認性を分離する
    const preferredOrder: ReadonlyArray<0 | 1> =
      laneKind === 'ally' && isHitPin ? [1, 0] : [0, 1];

    let chosenTier: 0 | 1 | null = null;
    if (wantLabel) {
      for (const t of preferredOrder) {
        if (leftPx >= tierEndX[t] + gap) {
          chosenTier = t;
          break;
        }
      }
    }

    if (chosenTier !== null) {
      tierEndX[chosenTier] = leftPx + estWidth;
      positioned.push({
        pin,
        leftPx,
        tier: chosenTier,
        displayText: candidateText,
        showLabel: true,
      });
    } else {
      // ラベル付きで 2 段とも衝突する場合、または低ズーム時はコンパクトマーカーとして空いている段へ配置
      const fallbackTier: 0 | 1 =
        tierEndX[preferredOrder[0]] <= tierEndX[preferredOrder[1]]
          ? preferredOrder[0]
          : preferredOrder[1];
      tierEndX[fallbackTier] = Math.max(tierEndX[fallbackTier], leftPx + 16);
      positioned.push({
        pin,
        leftPx,
        tier: fallbackTier,
        displayText: '',
        showLabel: false,
      });
    }
  }

  return positioned;
}

// ドロップダウンで手動試算可能なダメージ持ちアクション一覧を抽出する
export function getAvailableDamageActions(
  dataset: GameDataset,
  roster: RosterFile
): DamageActionOption[] {
  const options: DamageActionOption[] = [];
  for (const entry of roster.entries) {
    const convict = dataset.convicts[entry.convict_id];
    if (!convict) continue;
    for (const action of convict.actions) {
      const hasDmg = action.events.some((step) =>
        step.effects.some((eff) => eff.type === 'dmg')
      );
      if (hasDmg) {
        options.push({
          casterId: convict.id,
          casterName: convict.name,
          actionId: action.id,
          actionName: action.name,
          label: `${convict.name} — ${action.name}`,
        });
      }
    }
  }
  return options;
}

// 現在フレームで選択中の敵へ着弾中のダメージアクションがあれば自動フォーカスする
export function resolveAutoFormulaTarget(
  snapshot: BattleSnapshot,
  selectedEnemyId: string,
  availableOptions: readonly DamageActionOption[]
): FormulaTargetSelection | null {
  const activeDmgHit = snapshot.activeEvents.find(
    (ev): ev is Extract<TimelineEvent, { kind: 'effect_hit' }> =>
      ev.kind === 'effect_hit' &&
      ev.effect.type === 'dmg' &&
      (ev.targetEnemyIds.includes(selectedEnemyId) || ev.targetEnemyIds.length === 0)
  );
  if (activeDmgHit) {
    return {
      casterId: activeDmgHit.actor,
      actionId: activeDmgHit.actionId,
      seq: activeDmgHit.seq,
      isAutoHit: true,
    };
  }

  const anyDmgHit = snapshot.activeEvents.find(
    (ev): ev is Extract<TimelineEvent, { kind: 'effect_hit' }> =>
      ev.kind === 'effect_hit' && ev.effect.type === 'dmg'
  );
  if (anyDmgHit) {
    return {
      casterId: anyDmgHit.actor,
      actionId: anyDmgHit.actionId,
      seq: anyDmgHit.seq,
      isAutoHit: true,
    };
  }

  const first = availableOptions[0];
  if (!first) {
    return null;
  }
  return {
    casterId: first.casterId,
    actionId: first.actionId,
    isAutoHit: false,
  };
}

// 計算式評価に用いる maxPriority を解決する（着弾フレームでの pri 20 観測と F終了時切替を両立）
export function resolveBreakdownMaxPriority(
  mode: EvalMomentMode,
  hasActiveDmgHit: boolean
): { maxPriority: number | undefined; label: string } {
  if (mode === 'hit_pri20') {
    return { maxPriority: 20, label: '着弾時点 (pri≤20)' };
  }
  if (mode === 'frame_end') {
    return { maxPriority: undefined, label: 'F終了時 (全pri反映)' };
  }
  // auto: ダメージ着弾フレームでは pri 20（破核・マーク付与前）を自動適用し、非着弾フレームは F終了時を参照
  if (hasActiveDmgHit) {
    return { maxPriority: 20, label: '自動: 着弾時点 (pri≤20)' };
  }
  return { maxPriority: undefined, label: '自動: F終了時 (全pri反映)' };
}

export function formatPctSigned(rawValue: number): string {
  const pct = rawValue * 100;
  const sign = pct >= 0 ? '+' : '';
  return `${sign}${pct.toFixed(1)}%`;
}

export function formatMultiplier(val: number): string {
  return `×${val.toFixed(2)}`;
}

export function countLintBySeverity(diagnostics: readonly LintDiagnostic[]): {
  error: number;
  warning: number;
  info: number;
} {
  let error = 0;
  let warning = 0;
  let info = 0;
  for (const d of diagnostics) {
    if (d.severity === 'error') error += 1;
    else if (d.severity === 'warning') warning += 1;
    else info += 1;
  }
  return { error, warning, info };
}
