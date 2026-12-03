// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import type { BattleSnapshot, LintDiagnostic, SimulationTimeline, TimelineEvent } from '../engine/index.ts';
import type { ChartCommand, GameDataset, RosterFile, Tendency } from '../schema/index.ts';
import type {
  DamageActionOption,
  EvalMomentMode,
  FormulaTargetSelection,
  LogRow,
  PhaseFlowCard,
  PhaseFlowGroup,
  ResolutionMode,
  TimelineBand,
  TimelineLane,
  TimelinePin,
} from './types.ts';

export const TENDENCY_META: Record<Tendency, { label: string; color: string; bg: string }> = {
  endura: { label: '堅忍', color: '#60a5fa', bg: '#1e3a5f' },
  fury: { label: 'フューリー', color: '#f87171', bg: '#5c1f25' },
  umbra: { label: 'アンブラ', color: '#c084fc', bg: '#3e215c' },
  reticle: { label: 'レチクル', color: '#fbbf24', bg: '#543c14' },
  arcane: { label: 'アーケイン', color: '#38bdf8', bg: '#133d54' },
  catalyst: { label: 'カタリシス', color: '#34d399', bg: '#154736' },
};

export function getTendencyColor(tendency: Tendency | undefined): string {
  return tendency ? TENDENCY_META[tendency].color : '#94a3b8';
}

export function getTendencyBg(tendency: Tendency | undefined): string {
  return tendency ? TENDENCY_META[tendency].bg : '#273142';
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

// タイムラインからログ行を生成する（コマンド・着弾・コア露出・ブレイク）
export function buildLogRows(sim: SimulationTimeline): LogRow[] {
  const rows: LogRow[] = [];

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
      if (eff.type === 'dmg') {
        detail = `${baseAction} 着弾 [seq${ev.seq} ×${eff.mult}]`;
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
        isMove: false,
        isCancel: false,
        commandId: ev.commandId,
        detailBadge: badge,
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

// タイムラインの各トラック（敵・局長・各味方）の帯・ピンを構築する
export function buildTimelineLanes(
  sim: SimulationTimeline,
  maxFrame: number
): TimelineLane[] {
  const lanes: TimelineLane[] = [];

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
      tooltip: `${enemy.name} 出現 (${enemy.spawn.appear_f}F)`,
      sourceUnitId: enemy.instance_id,
    });
    if (enemy.spawn.targetable_f !== enemy.spawn.appear_f) {
      pins.push({
        id: `targetable_${enemy.instance_id}`,
        abs_f: enemy.spawn.targetable_f,
        sub_f: 0,
        kind: 'targetable',
        label: '索敵可',
        tooltip: `${enemy.name} 索敵解禁 (${enemy.spawn.targetable_f}F)`,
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
            tooltip: `${enemy.name} コア露出 ◆${currentExposeCount} (${currentExposeStart}F〜${ev.abs_f}F)`,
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
            tooltip: `${enemy.name} コアブレイク (${currentBreakStart}F〜${ev.abs_f}F)`,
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
        tooltip: `${enemy.name} コア露出 ◆${currentExposeCount} (${currentExposeStart}F〜)`,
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
        tooltip: `${enemy.name} コアブレイク (${currentBreakStart}F〜)`,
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
        tooltip: `局長権能「${lbl}」(${ev.abs_f}F)${ev.command.memo ? ` — ${ev.command.memo}` : ''}`,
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
          openCancelGuard.tooltip += `（${ev.abs_f}F で正規キャンセル）`;
          openCancelGuard = null;
        }

        if (ev.inputLockF > 0) {
          bands.push({
            id: `lock_${ev.id}`,
            kind: 'input_lock',
            startF: ev.abs_f,
            endF: ev.abs_f + ev.inputLockF,
            label: `ロック ${ev.inputLockF}F`,
            tooltip: `${actionLabel} 入力ロック (${ev.abs_f}F〜${ev.abs_f + ev.inputLockF}F)`,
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
            tooltip: `${actionLabel} 効果保証 (${ev.abs_f}F〜${ev.abs_f + ev.cancelGuardF}F)`,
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
          tooltip: `${convict?.name ?? entry.convict_id} 「${actionLabel}」(${ev.abs_f}F)${cmd.memo ? ` — ${cmd.memo}` : ''}`,
          commandId: cmd.id,
          sourceUnitId: entry.convict_id,
        });
      } else if (ev.kind === 'effect_hit' && ev.actor === entry.convict_id) {
        const eff = ev.effect;
        const actionLabel = resolveActionLabel(sim.dataset, ev.actor, ev.actionId);
        if (eff.type === 'dmg') {
          pins.push({
            id: ev.id,
            abs_f: ev.abs_f,
            sub_f: ev.sub_f,
            kind: 'hit_dmg',
            label: `▼seq${ev.seq}`,
            tooltip: `${actionLabel} ダメージ着弾 seq${ev.seq} ×${eff.mult} (${ev.abs_f}F)`,
            commandId: ev.commandId,
            sourceUnitId: entry.convict_id,
          });
        } else if (eff.type === 'core') {
          pins.push({
            id: ev.id,
            abs_f: ev.abs_f,
            sub_f: ev.sub_f,
            kind: 'hit_core',
            label: `◆-${eff.value}`,
            tooltip: `${actionLabel} 破核 -${eff.value} (${ev.abs_f}F)`,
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
            tooltip: `力場「${eff.label}」(${ev.abs_f}F〜${endF}F)`,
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
            tooltip: `バフ「${eff.modifier.label}」(${ev.abs_f}F〜${endF}F)`,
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
          tooltip: `${ev.modifier.label} (${ev.abs_f}F〜${endF}F)`,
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
