// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import {
  compareTimePoint,
  DEFAULT_FPS,
  formatElapsedTime,
  formatFrameLabel,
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
  AllyBadgeStackInput,
  AllyBadgeStackLayout,
  BoardActorActivityState,
  BoardActorCastActivity,
  BoardActorDelayedHitActivity,
  BoardPopupInput,
  BoardRect,
  BoardViewport,
  CausalEffectKind,
  CausalHitPoint,
  CausalMiniTimelineLayout,
  CausalMiniTimelineLayoutInput,
  CommandCausalEntry,
  CommandCausalIndex,
  DamageActionOption,
  EvalMomentMode,
  FormulaTargetSelection,
  LogRow,
  PhaseFlowCard,
  PhaseFlowGroup,
  PositionedBoardPopup,
  PositionedTimelinePin,
  ResolutionMode,
  TimeDisplayMode,
  TimelineBand,
  TimelineLane,
  TimelinePin,
  TooltipContent,
  TooltipInput,
  TooltipPositionInput,
  TooltipPositionResult,
  UiScale,
} from './types.ts';

export const UI_SCALE_PRESETS: readonly UiScale[] = [1.0, 1.15, 1.3];
export const DEFAULT_UI_SCALE: UiScale = 1.0;
export const UI_SCALE_STORAGE_KEY = 'ptn_simulator:ui_scale';

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

// 未知の値・破損文字列・非数値が渡されても例外を投げず既定値 1.0 へ安全フォールバックする
export function normalizeUiScale(raw: unknown): UiScale {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const matched = UI_SCALE_PRESETS.find((preset) => Math.abs(preset - raw) < 1e-6);
    return matched ?? DEFAULT_UI_SCALE;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
      return DEFAULT_UI_SCALE;
    }
    const parsed = Number(trimmed);
    if (Number.isFinite(parsed)) {
      const matched = UI_SCALE_PRESETS.find((preset) => Math.abs(preset - parsed) < 1e-6);
      return matched ?? DEFAULT_UI_SCALE;
    }
  }
  return DEFAULT_UI_SCALE;
}

export function cycleUiScale(current: UiScale): UiScale {
  const idx = UI_SCALE_PRESETS.indexOf(current);
  if (idx < 0) {
    return DEFAULT_UI_SCALE;
  }
  return UI_SCALE_PRESETS[(idx + 1) % UI_SCALE_PRESETS.length] ?? DEFAULT_UI_SCALE;
}

export function formatUiScalePercent(scale: UiScale): string {
  return `${Math.round(scale * 100)}%`;
}

function getDefaultStorage(): StorageLike | null {
  try {
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis) {
      return (globalThis as { localStorage?: StorageLike }).localStorage ?? null;
    }
  } catch {
    return null;
  }
  return null;
}

export function loadUiScale(storage?: StorageLike | null): UiScale {
  const target = storage === undefined ? getDefaultStorage() : storage;
  if (!target) {
    return DEFAULT_UI_SCALE;
  }
  try {
    const raw = target.getItem(UI_SCALE_STORAGE_KEY);
    return normalizeUiScale(raw);
  } catch {
    return DEFAULT_UI_SCALE;
  }
}

export function saveUiScale(scale: UiScale, storage?: StorageLike | null): boolean {
  const target = storage === undefined ? getDefaultStorage() : storage;
  if (!target) {
    return false;
  }
  try {
    target.setItem(UI_SCALE_STORAGE_KEY, String(normalizeUiScale(scale)));
    return true;
  } catch {
    return false;
  }
}

export function getTimelineHeaderWidth(uiScale: number = 1.0): number {
  const safeScale = Number.isFinite(uiScale) && uiScale > 0 ? uiScale : DEFAULT_UI_SCALE;
  return Math.round(176 * safeScale);
}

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

// 因果チップ向けのコンパクト時刻表記（例: 02:24.87 / 00:05.13 / 77F）
export function formatCompactCausalTime(
  absF: number,
  subF: number,
  timeLimitF: number,
  fps: number,
  mode: TimeDisplayMode
): string {
  const safeFps = fps > 0 ? fps : DEFAULT_FPS;
  const subSuffix = subF > 0 ? `[s${subF}]` : '';
  switch (mode) {
    case 'remaining':
      return `${formatRemainingTime(absF, timeLimitF, safeFps)}${subSuffix}`;
    case 'elapsed':
      return `${formatElapsedTime(absF, safeFps)}${subSuffix}`;
    case 'frame':
      return formatFrameLabel(absF, subF);
  }
}

// タイムライン短ラベル用に括弧付き詳細名を簡潔化する（例: "必殺4（憤怒の炎）" -> "必殺4"）
export function makeCompactActionName(actionLabel: string): string {
  const parenIdx = actionLabel.search(/[（(]/);
  if (parenIdx >= 2) {
    return actionLabel.slice(0, parenIdx).trim();
  }
  return actionLabel.length > 6 ? `${actionLabel.slice(0, 6)}…` : actionLabel;
}

function toCausalEffectKind(effectType: string): CausalEffectKind | null {
  switch (effectType) {
    case 'dmg':
    case 'core':
    case 'mark':
    case 'field':
    case 'buff':
    case 'energy':
      return effectType;
    default:
      return null;
  }
}

// タイムラインおよび DamageLedger から commandId 単位の「発動 ⇔ 全着弾」因果索引を構築する純粋関数。
// 同一アクター・同一 action_id の複数回発動には時系列順で #1, #2... を自動採番し、
// 単発アクションでは instanceLabel を空文字として冗長表記を避ける。
export function buildCommandCausalIndex(
  sim: SimulationTimeline,
  ledger?: DamageLedger
): CommandCausalIndex {
  const hitsByEventId = new Map<string, DamageHitRecord[]>();
  if (ledger) {
    for (const hit of ledger.hits) {
      const list = hitsByEventId.get(hit.eventId) ?? [];
      list.push(hit);
      hitsByEventId.set(hit.eventId, list);
    }
  }

  // 1. 全 command_input を時系列順に抽出し、(actor, action_id) ごとの総出現数を確定する
  const commandEvents = sim.events.filter(
    (ev): ev is Extract<TimelineEvent, { kind: 'command_input' }> => ev.kind === 'command_input'
  );

  const totalCountByKey = new Map<string, number>();
  for (const ev of commandEvents) {
    const key = `${ev.command.actor}::${ev.command.action_id}`;
    totalCountByKey.set(key, (totalCountByKey.get(key) ?? 0) + 1);
  }

  const seenCountByKey = new Map<string, number>();
  const entryMap = new Map<string, CommandCausalEntry>();
  const entries: CommandCausalEntry[] = [];

  for (const ev of commandEvents) {
    const cmd = ev.command;
    const key = `${cmd.actor}::${cmd.action_id}`;
    const occ = (seenCountByKey.get(key) ?? 0) + 1;
    seenCountByKey.set(key, occ);
    const total = totalCountByKey.get(key) ?? 1;
    const entry: CommandCausalEntry = {
      commandId: cmd.id,
      actorId: cmd.actor,
      actionId: cmd.action_id,
      actionName: resolveActionLabel(sim.dataset, cmd.actor, cmd.action_id),
      castAbsF: ev.abs_f,
      castSubF: ev.sub_f,
      occurrenceIndex: occ,
      totalOccurrences: total,
      instanceLabel: total > 1 ? `#${occ}` : '',
      hasDelayedHit: false,
      hits: [],
      damageHits: [],
      maxDelayF: 0,
    };
    entryMap.set(cmd.id, entry);
    entries.push(entry);
  }

  // 2. 各 effect_hit を (commandId, hitAbsF, hitSubF, seq) で集約して着弾ポイント一覧へ紐付ける
  const hitGroupMap = new Map<string, CausalHitPoint>();

  for (const ev of sim.events) {
    if (ev.kind !== 'effect_hit') continue;
    const entry = entryMap.get(ev.commandId);
    if (!entry) continue;

    const effKind = toCausalEffectKind(ev.effect.type);
    if (!effKind) continue;

    const groupKey = `${ev.commandId}::${ev.abs_f}:${ev.sub_f}::${ev.seq}`;
    let point = hitGroupMap.get(groupKey);
    if (!point) {
      point = {
        eventId: ev.id,
        hitAbsF: ev.abs_f,
        hitSubF: ev.sub_f,
        delayF: ev.abs_f - entry.castAbsF,
        seq: ev.seq,
        effectTypes: [],
        hasDamage: false,
        targetEnemyIds: [],
      };
      hitGroupMap.set(groupKey, point);
      entry.hits.push(point);
    }

    if (!point.effectTypes.includes(effKind)) {
      point.effectTypes.push(effKind);
    }
    for (const enemyId of ev.targetEnemyIds) {
      if (!point.targetEnemyIds.includes(enemyId)) {
        point.targetEnemyIds.push(enemyId);
      }
    }

    if (effKind === 'dmg') {
      point.hasDamage = true;
      point.eventId = ev.id;
      const eventHits = hitsByEventId.get(ev.id) ?? [];
      const primary = pickPrimaryHit(sim, eventHits);
      if (primary !== undefined) {
        point.representativeMultiplier = primary.effectiveMultiplier;
      }
    }
  }

  // 3. 着弾ポイントの時系列・seq 昇順ソートとサマリ派生値の確定
  for (const entry of entries) {
    entry.hits.sort((a, b) => {
      const timeCmp = compareTimePoint(
        { abs_f: a.hitAbsF, sub_f: a.hitSubF },
        { abs_f: b.hitAbsF, sub_f: b.hitSubF }
      );
      if (timeCmp !== 0) return timeCmp;
      return a.seq - b.seq;
    });
    entry.damageHits = entry.hits.filter((h) => h.hasDamage);
    entry.hasDelayedHit = entry.hits.some((h) => h.delayF > 0);
    entry.maxDelayF = entry.hits.reduce((acc, h) => Math.max(acc, h.delayF), 0);
  }

  return {
    byCommandId: entryMap,
    entries,
  };
}

// 指定フレームスナップショット上の各アクター状態を
// 「今フレームの新規発動 (casting)」と「過去フレーム発動スキルの遅延着弾 (resolving_hit)」へ明確分離する。
// delayF === 0 の同フレーム着弾は即時発動＆着弾として casting 側へ統合し、遅延着弾とは区別する。
export function getBoardActorActivitiesAt(
  snapshot: BattleSnapshot,
  causalIndex: CommandCausalIndex
): Record<string, BoardActorActivityState> {
  const result: Record<string, BoardActorActivityState> = {};

  const ensureActor = (actorId: string): BoardActorActivityState => {
    let state = result[actorId];
    if (!state) {
      state = {
        actorId,
        mode: 'idle',
        casts: [],
        delayedHits: [],
      };
      result[actorId] = state;
    }
    return state;
  };

  for (const allyId of Object.keys(snapshot.allies)) {
    ensureActor(allyId);
  }

  // 同フレーム内で即時着弾 (delayF === 0) を伴うコマンドIDを先行収集する
  const instantHitCommandIds = new Set<string>();
  for (const ev of snapshot.activeEvents) {
    if (ev.kind !== 'effect_hit') continue;
    const entry = causalIndex.byCommandId.get(ev.commandId);
    const delayF = entry ? ev.abs_f - entry.castAbsF : 0;
    if (delayF === 0) {
      instantHitCommandIds.add(ev.commandId);
    }
  }

  const delayedGroupMap = new Map<string, BoardActorDelayedHitActivity>();

  for (const ev of snapshot.activeEvents) {
    if (ev.kind === 'command_input') {
      const cmd = ev.command;
      const entry = causalIndex.byCommandId.get(cmd.id);
      const actorState = ensureActor(cmd.actor);
      const castActivity: BoardActorCastActivity = {
        commandId: cmd.id,
        actionId: cmd.action_id,
        actionName: entry?.actionName ?? cmd.action_id,
        instanceLabel: entry?.instanceLabel ?? '',
        isMove: cmd.action_id === 'move',
        isCancel: cmd.purpose === 'cancel',
        hasInstantHit: instantHitCommandIds.has(cmd.id),
      };
      actorState.casts.push(castActivity);
      continue;
    }

    if (ev.kind === 'effect_hit') {
      const entry = causalIndex.byCommandId.get(ev.commandId);
      const delayF = entry ? ev.abs_f - entry.castAbsF : 0;
      if (delayF <= 0) {
        // delayF === 0 は即時発動＆着弾として casting 側で扱う
        continue;
      }
      const effKind = toCausalEffectKind(ev.effect.type);
      if (!effKind) continue;

      const actorState = ensureActor(ev.actor);
      const groupKey = `${ev.actor}::${ev.commandId}::${ev.seq}`;
      let delayed = delayedGroupMap.get(groupKey);
      if (!delayed) {
        delayed = {
          commandId: ev.commandId,
          actionId: ev.actionId,
          actionName: entry?.actionName ?? ev.actionId,
          instanceLabel: entry?.instanceLabel ?? '',
          castAbsF: entry?.castAbsF ?? ev.abs_f - delayF,
          castSubF: entry?.castSubF ?? 0,
          delayF,
          seq: ev.seq,
          hasDamage: false,
          effectTypes: [],
          targetEnemyIds: [],
        };
        delayedGroupMap.set(groupKey, delayed);
        actorState.delayedHits.push(delayed);
      }

      if (!delayed.effectTypes.includes(effKind)) {
        delayed.effectTypes.push(effKind);
      }
      if (effKind === 'dmg') {
        delayed.hasDamage = true;
      }
      for (const enemyId of ev.targetEnemyIds) {
        if (!delayed.targetEnemyIds.includes(enemyId)) {
          delayed.targetEnemyIds.push(enemyId);
        }
      }
    }
  }

  for (const state of Object.values(result)) {
    const hasCast = state.casts.length > 0;
    const hasDelayed = state.delayedHits.length > 0;
    state.mode =
      hasCast && hasDelayed
        ? 'both'
        : hasCast
          ? 'casting'
          : hasDelayed
            ? 'resolving_hit'
            : 'idle';
  }

  return result;
}

// タイムラインからログ行を生成する（コマンド・着弾・コア露出・ブレイク）
export function buildLogRows(
  sim: SimulationTimeline,
  ledger?: DamageLedger,
  causalIndex?: CommandCausalIndex
): LogRow[] {
  const rows: LogRow[] = [];
  const resolvedCausal = causalIndex ?? buildCommandCausalIndex(sim, ledger);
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
      const causal = resolvedCausal.byCommandId.get(cmd.id);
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
        instanceLabel: causal?.instanceLabel || undefined,
        castAbsF: ev.abs_f,
        castSubF: ev.sub_f,
        delayF: 0,
        isMultiHit: causal ? causal.hits.length > 1 : false,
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
      const causal = resolvedCausal.byCommandId.get(ev.sourceCommandId);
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
        instanceLabel: causal?.instanceLabel || undefined,
        castAbsF: causal?.castAbsF,
        castSubF: causal?.castSubF,
        delayF: causal ? ev.abs_f - causal.castAbsF : undefined,
        isMultiHit: causal ? causal.hits.length > 1 : false,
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
      const causal = resolvedCausal.byCommandId.get(ev.commandId);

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
        instanceLabel: causal?.instanceLabel || undefined,
        castAbsF: causal?.castAbsF,
        castSubF: causal?.castSubF,
        delayF: causal ? ev.abs_f - causal.castAbsF : undefined,
        isMultiHit: causal ? causal.hits.length > 1 : false,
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
  ledger?: DamageLedger,
  causalIndex?: CommandCausalIndex
): TimelineLane[] {
  const lanes: TimelineLane[] = [];
  const resolvedCausal = causalIndex ?? buildCommandCausalIndex(sim, ledger);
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
      const commandIds = Array.from(new Set(frameHits.map((h) => h.commandId)));
      const primaryCausal = primary ? resolvedCausal.byCommandId.get(primary.commandId) : undefined;
      const singleCmdTag =
        commandIds.length === 1 && primaryCausal?.instanceLabel
          ? ` ${primaryCausal.instanceLabel}`
          : '';

      const label =
        uniqueTargets > 1
          ? `×${primaryEnemyMult.toFixed(2)}${singleCmdTag} (+${uniqueTargets - 1})`
          : `×${primaryEnemyMult.toFixed(2)}${singleCmdTag}`;
      const shortLabel = `×${primaryEnemyMult.toFixed(1)}${singleCmdTag}`;

      const detailLines = frameHits.map((h) => {
        const casterName = resolveActorName(sim.dataset, h.casterId);
        const actionName = resolveActionLabel(sim.dataset, h.casterId, h.actionId);
        const enemyName =
          sim.stage.enemies.find((e) => e.instance_id === h.targetEnemyId)?.name ??
          h.targetEnemyId;
        const hitCausal = resolvedCausal.byCommandId.get(h.commandId);
        const instSuffix = hitCausal?.instanceLabel ? ` ${hitCausal.instanceLabel}` : '';
        const delayF = hitCausal ? h.absF - hitCausal.castAbsF : 0;
        const delayInfo =
          hitCausal && delayF > 0
            ? `（${formatRemainingTime(hitCausal.castAbsF, sim.timeLimitF, sim.fps)}発 +${delayF}F）`
            : '（即時着弾）';
        return `• ${casterName}「${actionName}${instSuffix}」→ ${enemyName}  ×${h.effectiveMultiplier.toFixed(2)}${
          h.isCoreBrokenAtHit ? ' [BREAK]' : ''
        } ${delayInfo}`;
      });

      dmgSummaryPins.push({
        id: `dmg_sum_${pt.abs_f}_${pt.sub_f}`,
        abs_f: pt.abs_f,
        sub_f: pt.sub_f,
        kind: 'damage_summary',
        label,
        shortLabel,
        tooltip: [
          `DMG 着弾サマリ — ${fmtTipTime(pt.abs_f)}`,
          ...detailLines,
          'クリックで計算式タブへフォーカス',
        ].join('\n'),
        commandId: primary?.commandId,
        commandIds,
        sourceUnitId: primary?.casterId,
        targetEnemyId: primaryEnemyId,
        actionId: primary?.actionId,
        seq: primary?.seq,
        instanceLabel: primaryCausal?.instanceLabel || undefined,
        castAbsF: primaryCausal?.castAbsF,
        delayF: primary && primaryCausal ? primary.absF - primaryCausal.castAbsF : undefined,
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
      tooltip: [`${enemy.name} — 出現`, `時刻: ${fmtTipTime(enemy.spawn.appear_f)}`].join('\n'),
      sourceUnitId: enemy.instance_id,
    });
    if (enemy.spawn.targetable_f !== enemy.spawn.appear_f) {
      pins.push({
        id: `targetable_${enemy.instance_id}`,
        abs_f: enemy.spawn.targetable_f,
        sub_f: 0,
        kind: 'targetable',
        label: '索敵可',
        tooltip: [`${enemy.name} — 索敵解禁`, `時刻: ${fmtTipTime(enemy.spawn.targetable_f)}`].join('\n'),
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
            tooltip: [
              `${enemy.name} — コア露出 ◆${currentExposeCount}`,
              `期間: ${fmtTipTime(currentExposeStart)} 〜 ${fmtTipTime(ev.abs_f)}`,
              `持続: ${ev.abs_f - currentExposeStart}F`,
            ].join('\n'),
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
            tooltip: [
              `${enemy.name} — コアブレイク (×1.5)`,
              `期間: ${fmtTipTime(currentBreakStart)} 〜 ${fmtTipTime(ev.abs_f)}`,
              `持続: ${ev.abs_f - currentBreakStart}F`,
            ].join('\n'),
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
        tooltip: [
          `${enemy.name} — コア露出 ◆${currentExposeCount}`,
          `開始: ${fmtTipTime(currentExposeStart)}〜（終端まで）`,
        ].join('\n'),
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
        tooltip: [
          `${enemy.name} — コアブレイク (×1.5)`,
          `開始: ${fmtTipTime(currentBreakStart)}〜（終端まで）`,
        ].join('\n'),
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
      const causal = resolvedCausal.byCommandId.get(ev.command.id);
      const instSuffix = causal?.instanceLabel ? ` ${causal.instanceLabel}` : '';
      const tipLines = [
        `局長権能「${lbl}${instSuffix}」`,
        `発動時刻: ${fmtTipTime(ev.abs_f)}`,
      ];
      if (ev.command.memo) {
        tipLines.push(`メモ: ${ev.command.memo}`);
      }
      return {
        id: ev.id,
        abs_f: ev.abs_f,
        sub_f: ev.sub_f,
        kind: 'chief',
        label: `${lbl}${instSuffix}`,
        shortLabel: `${makeCompactActionName(lbl)}${instSuffix}`,
        tooltip: tipLines.join('\n'),
        commandId: ev.command.id,
        sourceUnitId: 'chief',
        actionId: ev.command.action_id,
        instanceLabel: causal?.instanceLabel || undefined,
        castAbsF: ev.abs_f,
        delayF: 0,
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
          openCancelGuard.tooltip += `\n状態: ${fmtTipTime(ev.abs_f)} で正規キャンセル`;
          openCancelGuard = null;
        }

        if (ev.inputLockF > 0) {
          bands.push({
            id: `lock_${ev.id}`,
            kind: 'input_lock',
            startF: ev.abs_f,
            endF: ev.abs_f + ev.inputLockF,
            label: `ロック ${ev.inputLockF}F`,
            tooltip: [
              `${actionLabel} — 入力ロック (${ev.inputLockF}F)`,
              `期間: ${fmtTipTime(ev.abs_f)} 〜 ${fmtTipTime(ev.abs_f + ev.inputLockF)}`,
            ].join('\n'),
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
            tooltip: [
              `${actionLabel} — 効果保証 (${ev.cancelGuardF}F)`,
              `期間: ${fmtTipTime(ev.abs_f)} 〜 ${fmtTipTime(ev.abs_f + ev.cancelGuardF)}`,
            ].join('\n'),
            sourceUnitId: entry.convict_id,
          };
          bands.push(guardBand);
          openCancelGuard = guardBand;
          lastCancelMode = ev.cancelMode;
        }

        const causal = resolvedCausal.byCommandId.get(cmd.id);
        const instSuffix = causal?.instanceLabel ? ` ${causal.instanceLabel}` : '';
        const compactAction = makeCompactActionName(actionLabel);
        const cmdTipLines: string[] = [
          `${convict?.name ?? entry.convict_id}「${actionLabel}${instSuffix}」`,
          `発動時刻: ${fmtTipTime(ev.abs_f)}`,
        ];
        if (causal && causal.hasDelayedHit) {
          const delayedHits = causal.hits.filter((h) => h.delayF > 0);
          for (const h of delayedHits) {
            const multStr =
              h.representativeMultiplier !== undefined
                ? ` / ×${h.representativeMultiplier.toFixed(2)}`
                : '';
            const seqStr = delayedHits.length > 1 ? `seq${h.seq} ` : '';
            cmdTipLines.push(`着弾 (${seqStr}+${h.delayF}F): ${fmtTipTime(h.hitAbsF)}${multStr}`);
          }
        }
        if (cmd.memo) {
          cmdTipLines.push(`メモ: ${cmd.memo}`);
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
          label: `${actionLabel}${instSuffix}`,
          shortLabel: `${compactAction}${instSuffix}`,
          tooltip: cmdTipLines.join('\n'),
          commandId: cmd.id,
          sourceUnitId: entry.convict_id,
          actionId: cmd.action_id,
          instanceLabel: causal?.instanceLabel || undefined,
          castAbsF: ev.abs_f,
          delayF: 0,
        });
      } else if (ev.kind === 'effect_hit' && ev.actor === entry.convict_id) {
        const eff = ev.effect;
        const actionLabel = resolveActionLabel(sim.dataset, ev.actor, ev.actionId);
        const causal = resolvedCausal.byCommandId.get(ev.commandId);
        const instLabel = causal?.instanceLabel ?? '';
        const instSuffix = instLabel ? ` ${instLabel}` : '';
        const isMultiHit = causal ? causal.hits.length > 1 : false;
        const delayF = causal ? ev.abs_f - causal.castAbsF : 0;

        if (eff.type === 'dmg') {
          const eventHits = hitsByEventId.get(ev.id) ?? [];
          const primary = pickPrimaryHit(sim, eventHits);
          const effMult = primary?.effectiveMultiplier;
          const multText = effMult !== undefined ? `×${effMult.toFixed(2)}` : `基礎×${eff.mult}`;
          const shortBase = effMult !== undefined ? `×${effMult.toFixed(1)}` : `s${ev.seq}`;
          const fullTag = [instLabel, isMultiHit ? `seq${ev.seq}` : ''].filter(Boolean).join(' ');
          const shortTag = [instLabel, isMultiHit ? `s${ev.seq}` : ''].filter(Boolean).join(' ');
          const targetNames = ev.targetEnemyIds
            .map((id) => sim.stage.enemies.find((e) => e.instance_id === id)?.name ?? id)
            .join(', ');
          const dmgTipLines: string[] = [
            `${convict?.name ?? entry.convict_id}「${actionLabel}${instSuffix}」ダメージ着弾 (seq${ev.seq})`,
            `着弾時刻: ${fmtTipTime(ev.abs_f)}`,
            `実効倍率: ${multText}${targetNames ? ` → ${targetNames}` : ''}`,
          ];
          if (causal && delayF > 0) {
            dmgTipLines.push(`発動元: ${fmtTipTime(causal.castAbsF)} (+${delayF}F)`);
          }
          dmgTipLines.push('クリックで計算式タブへフォーカス');

          pins.push({
            id: ev.id,
            abs_f: ev.abs_f,
            sub_f: ev.sub_f,
            kind: 'hit_dmg',
            label: fullTag ? `DMG ${multText} ${fullTag}` : `DMG ${multText}`,
            shortLabel: shortTag ? `${shortBase} ${shortTag}` : shortBase,
            tooltip: dmgTipLines.join('\n'),
            commandId: ev.commandId,
            sourceUnitId: entry.convict_id,
            targetEnemyId: primary?.targetEnemyId ?? ev.targetEnemyIds[0],
            actionId: ev.actionId,
            seq: ev.seq,
            instanceLabel: instLabel || undefined,
            castAbsF: causal?.castAbsF,
            delayF,
            effectiveMultiplier: effMult,
          });
        } else if (eff.type === 'core') {
          const coreTipLines: string[] = [
            `${convict?.name ?? entry.convict_id}「${actionLabel}${instSuffix}」破核 (-${eff.value})`,
            `着弾時刻: ${fmtTipTime(ev.abs_f)}`,
          ];
          if (causal && delayF > 0) {
            coreTipLines.push(`発動元: ${fmtTipTime(causal.castAbsF)} (+${delayF}F)`);
          }
          pins.push({
            id: ev.id,
            abs_f: ev.abs_f,
            sub_f: ev.sub_f,
            kind: 'hit_core',
            label: instSuffix ? `破核-${eff.value}${instSuffix}` : `破核-${eff.value}`,
            shortLabel: `-${eff.value}`,
            tooltip: coreTipLines.join('\n'),
            commandId: ev.commandId,
            sourceUnitId: entry.convict_id,
            actionId: ev.actionId,
            seq: ev.seq,
            instanceLabel: instLabel || undefined,
            castAbsF: causal?.castAbsF,
            delayF,
          });
        } else if (eff.type === 'field') {
          const endF = eff.duration_f < 9999 ? Math.min(maxFrame, ev.abs_f + eff.duration_f) : maxFrame;
          bands.push({
            id: `field_${ev.id}`,
            kind: 'field',
            startF: ev.abs_f,
            endF,
            label: eff.label,
            tooltip: [
              `力場「${eff.label}」`,
              `期間: ${fmtTipTime(ev.abs_f)} 〜 ${fmtTipTime(endF)}`,
              `持続: ${endF - ev.abs_f}F`,
            ].join('\n'),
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
            tooltip: [
              `バフ「${eff.modifier.label}」`,
              `期間: ${fmtTipTime(ev.abs_f)} 〜 ${fmtTipTime(endF)}`,
              `持続: ${endF - ev.abs_f}F`,
            ].join('\n'),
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
          tooltip: [
            `バフ「${ev.modifier.label}」`,
            `期間: ${fmtTipTime(ev.abs_f)} 〜 ${fmtTipTime(endF)}`,
            `持続: ${endF - ev.abs_f}F`,
          ].join('\n'),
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

// 拡大後フォント（既定 100% で 12px〜13px 相当）と UI 表示倍率に応じた推定ピンラベル幅（px）を算出する。
export function estimatePinTextWidthPx(text: string, uiScale: number = 1.0): number {
  const safeScale = Number.isFinite(uiScale) && uiScale > 0 ? uiScale : DEFAULT_UI_SCALE;
  let units = 0;
  for (const ch of text) {
    units += ch.charCodeAt(0) > 0x7f ? 12.8 : 7.8;
  }
  // アイコン記号＋左右パディング＋枠線分の安全余裕（32px）を加算して実倍率でスケーリング
  return Math.ceil(Math.max(48, units + 32) * safeScale);
}

// 拡大フォントおよび UI 表示倍率に連動して、mm:ss.mm 目盛り同士が接触しないルーラー間隔を選択する。
export function chooseTickSteps(
  pxPerFrame: number,
  uiScale: number = 1.0
): { majorStepF: number; minorStepF: number } {
  const safeScale = Number.isFinite(uiScale) && uiScale > 0 ? uiScale : DEFAULT_UI_SCALE;
  // "残 02:23.87" の実測幅＋余白を保証する最小主目盛り間隔（100%で 108px、130%で 140.4px）
  const minMajorPx = 108 * safeScale;
  const candidates: ReadonlyArray<{ majorStepF: number; minorStepF: number }> = [
    { majorStepF: 5, minorStepF: 1 },
    { majorStepF: 15, minorStepF: 5 },
    { majorStepF: 30, minorStepF: 15 },
    { majorStepF: 75, minorStepF: 15 },
    { majorStepF: 150, minorStepF: 75 },
    { majorStepF: 300, minorStepF: 75 },
    { majorStepF: 450, minorStepF: 150 },
  ];
  for (const step of candidates) {
    if (step.majorStepF * pxPerFrame >= minMajorPx) {
      return step;
    }
  }
  return { majorStepF: 450, minorStepF: 150 };
}

// 同一トラック内の近接ピン同士でラベルが重ならないよう、ズーム倍率・UI表示倍率と水平衝突判定に応じて
// 上下 2 段（tier 0 / tier 1）へ自動オフセット配置し、極端な密集時はマーカー主体表示へ縮退する。
export function layoutTimelinePins(
  pins: readonly TimelinePin[],
  pxPerFrame: number,
  laneKind: TimelineLane['kind'],
  uiScale: number = 1.0
): PositionedTimelinePin[] {
  const safeScale = Number.isFinite(uiScale) && uiScale > 0 ? uiScale : DEFAULT_UI_SCALE;
  const sorted = [...pins].sort((a, b) => compareTimePoint(a, b));
  const tierEndX: [number, number] = [-Infinity, -Infinity];
  const positioned: PositionedTimelinePin[] = [];

  for (const pin of sorted) {
    const leftPx = pin.abs_f * pxPerFrame;
    const isHitPin = pin.kind === 'hit_dmg' || pin.kind === 'hit_core';

    // 低ズーム時はラベルを省略または短縮してマーカー主体にする（UI倍率拡大時はフル表記閾値も比例調整）
    let wantLabel = false;
    let candidateText = pin.label;

    if (laneKind === 'damage_summary') {
      wantLabel = pxPerFrame >= 1.8 * Math.sqrt(safeScale);
      candidateText = pxPerFrame >= 5.5 * safeScale ? pin.label : (pin.shortLabel ?? pin.label);
    } else if (pin.kind === 'hit_dmg') {
      wantLabel = pxPerFrame >= 3.2 * Math.sqrt(safeScale);
      candidateText = pxPerFrame >= 8.0 * safeScale ? pin.label : (pin.shortLabel ?? pin.label);
    } else if (pin.kind === 'command' || pin.kind === 'cancel' || pin.kind === 'chief') {
      wantLabel = pxPerFrame >= 3.0 * Math.sqrt(safeScale);
      candidateText = pxPerFrame >= 9.2 * safeScale ? pin.label : (pin.shortLabel ?? pin.label);
    } else if (pin.kind === 'appear' || pin.kind === 'targetable') {
      wantLabel = pxPerFrame >= 4.0 * Math.sqrt(safeScale);
      candidateText = pin.label;
    }

    const estWidth = wantLabel
      ? estimatePinTextWidthPx(candidateText, safeScale)
      : Math.ceil(24 * safeScale);
    const gap = Math.ceil(6 * safeScale);
    const compactWidth = Math.ceil(22 * safeScale);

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
      tierEndX[fallbackTier] = Math.max(tierEndX[fallbackTier], leftPx + compactWidth);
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

export function rectsOverlap(a: BoardRect, b: BoardRect, pad: number = 0): boolean {
  return (
    a.x < b.x + b.width + pad &&
    a.x + a.width + pad > b.x &&
    a.y < b.y + b.height + pad &&
    a.y + a.height + pad > b.y
  );
}

function rectIntersectionArea(a: BoardRect, b: BoardRect, pad: number = 0): number {
  const ox = Math.min(a.x + a.width + pad, b.x + b.width + pad) - Math.max(a.x - pad, b.x - pad);
  if (ox <= 0) return 0;
  const oy = Math.min(a.y + a.height + pad, b.y + b.height + pad) - Math.max(a.y - pad, b.y - pad);
  if (oy <= 0) return 0;
  return ox * oy;
}

function clampPopupToViewport(
  x: number,
  y: number,
  width: number,
  height: number,
  viewport: BoardViewport
): BoardRect {
  const margin = viewport.margin ?? 4;
  const maxX = Math.max(margin, viewport.width - width - margin);
  const maxY = Math.max(margin, viewport.height - height - margin);
  return {
    x: Math.max(margin, Math.min(maxX, x)),
    y: Math.max(margin, Math.min(maxY, y)),
    width,
    height,
  };
}

function computeLeaderStart(rect: BoardRect, anchorX: number, anchorY: number): { x: number; y: number } {
  const clampedX = Math.max(rect.x + 6, Math.min(rect.x + rect.width - 6, anchorX));
  if (anchorY <= rect.y) {
    return { x: clampedX, y: rect.y };
  }
  if (anchorY >= rect.y + rect.height) {
    return { x: clampedX, y: rect.y + rect.height };
  }
  const clampedY = Math.max(rect.y + 4, Math.min(rect.y + rect.height - 4, anchorY));
  if (anchorX < rect.x) {
    return { x: rect.x, y: clampedY };
  }
  return { x: rect.x + rect.width, y: clampedY };
}

// 盤面上のダメージポップアップ同士および他敵の重要バッジ領域との矩形衝突を回避し、
// 盤面ビューポート内に収まる最適位置へ自動オフセット配置する純粋レイアウト関数。
export function layoutBoardPopups(
  popups: readonly BoardPopupInput[],
  obstacles: readonly BoardRect[],
  viewport: BoardViewport
): PositionedBoardPopup[] {
  if (popups.length === 0) {
    return [];
  }

  // 上側・左側の発生元から決定論的に配置し、返却時に元の入力順へ復元する
  const indexed = popups.map((popup, index) => ({ popup, index }));
  indexed.sort((a, b) => {
    if (a.popup.sourceRect.y !== b.popup.sourceRect.y) {
      return a.popup.sourceRect.y - b.popup.sourceRect.y;
    }
    if (a.popup.sourceRect.x !== b.popup.sourceRect.x) {
      return a.popup.sourceRect.x - b.popup.sourceRect.x;
    }
    return a.popup.id.localeCompare(b.popup.id);
  });

  const placedRects: BoardRect[] = [];
  const resultsByIndex: Array<PositionedBoardPopup | undefined> = new Array(popups.length);
  const gap = 5;
  const popupPad = 3;
  const obstaclePad = 2;

  for (const { popup, index } of indexed) {
    const sr = popup.sourceRect;
    const w = popup.width;
    const h = popup.height;

    const preferredRect = clampPopupToViewport(
      sr.x + (sr.width - w) / 2,
      sr.y - h - gap,
      w,
      h,
      viewport
    );

    const rawCandidates: Array<{ x: number; y: number; rank: number }> = [
      // 1. 発生元の直上（中央・右寄せ・左寄せ）
      { x: sr.x + (sr.width - w) / 2, y: sr.y - h - gap, rank: 0 },
      { x: sr.x + sr.width - w + 4, y: sr.y - h - gap, rank: 1 },
      { x: sr.x - 4, y: sr.y - h - gap, rank: 2 },
      // 2. 発生元の直下（重複敵の背面バッジ回避時の自然な退避先）
      { x: sr.x + (sr.width - w) / 2, y: sr.y + sr.height + gap, rank: 3 },
      { x: sr.x + sr.width - w + 4, y: sr.y + sr.height + gap, rank: 4 },
      { x: sr.x - 4, y: sr.y + sr.height + gap, rank: 5 },
      // 3. 発生元の左側・右側
      { x: sr.x - w - gap, y: sr.y + (sr.height - h) / 2, rank: 6 },
      { x: sr.x - w - gap, y: sr.y, rank: 7 },
      { x: sr.x - w - gap, y: sr.y + sr.height - h, rank: 8 },
      { x: sr.x + sr.width + gap, y: sr.y + (sr.height - h) / 2, rank: 9 },
      { x: sr.x + sr.width + gap, y: sr.y, rank: 10 },
      { x: sr.x + sr.width + gap, y: sr.y + sr.height - h, rank: 11 },
      // 4. 上下 2 段目・斜め退避
      { x: sr.x + (sr.width - w) / 2, y: sr.y - (h + gap) * 2, rank: 12 },
      { x: sr.x + (sr.width - w) / 2, y: sr.y + sr.height + h + gap * 2, rank: 13 },
      { x: sr.x - w - gap, y: sr.y - h - gap, rank: 14 },
      { x: sr.x + sr.width + gap, y: sr.y - h - gap, rank: 15 },
      { x: sr.x - w - gap, y: sr.y + sr.height + gap, rank: 16 },
      { x: sr.x + sr.width + gap, y: sr.y + sr.height + gap, rank: 17 },
    ];

    // 密集時の最終安全網として、ビューポート内の格子候補も追加探索する
    const margin = viewport.margin ?? 4;
    const stepX = Math.max(24, Math.floor(w * 0.5));
    const stepY = Math.max(20, h + 4);
    let sweepRank = 20;
    for (let cy = margin; cy <= Math.max(margin, viewport.height - h - margin); cy += stepY) {
      for (let cx = margin; cx <= Math.max(margin, viewport.width - w - margin); cx += stepX) {
        rawCandidates.push({ x: cx, y: cy, rank: sweepRank });
        sweepRank += 1;
      }
    }

    let bestRect = preferredRect;
    let bestScore = Infinity;

    for (const cand of rawCandidates) {
      const rect = clampPopupToViewport(cand.x, cand.y, w, h, viewport);
      let popupOverlap = 0;
      for (const existing of placedRects) {
        popupOverlap += rectIntersectionArea(rect, existing, popupPad);
      }

      let obstacleOverlap = 0;
      for (const obs of obstacles) {
        obstacleOverlap += rectIntersectionArea(rect, obs, obstaclePad);
      }

      const cx = rect.x + rect.width / 2;
      const cy = rect.y + rect.height / 2;
      const dist = Math.hypot(cx - popup.anchorX, cy - popup.anchorY);

      // 衝突ゼロを絶対優先し、同条件なら発生元に近く優先順位の高い候補を採用
      const score = popupOverlap * 1_000_000 + obstacleOverlap * 10_000 + dist + cand.rank * 3;
      if (score < bestScore) {
        bestScore = score;
        bestRect = rect;
        if (popupOverlap === 0 && obstacleOverlap === 0 && cand.rank <= 2) {
          break;
        }
      }
    }

    placedRects.push(bestRect);

    const movedDist = Math.hypot(bestRect.x - preferredRect.x, bestRect.y - preferredRect.y);
    const displaced = movedDist > 8;
    const leaderStart = computeLeaderStart(bestRect, popup.anchorX, popup.anchorY);

    resultsByIndex[index] = {
      id: popup.id,
      x: bestRect.x,
      y: bestRect.y,
      width: bestRect.width,
      height: bestRect.height,
      text: popup.text,
      anchorX: popup.anchorX,
      anchorY: popup.anchorY,
      displaced,
      leaderFromX: leaderStart.x,
      leaderFromY: leaderStart.y,
    };
  }

  return resultsByIndex.filter((item): item is PositionedBoardPopup => item !== undefined);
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
      commandId: activeDmgHit.commandId,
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
      commandId: anyDmgHit.commandId,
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

// 盤面 SVG 座標定数（y = 0 最上段で味方3段バッジが同時表示されても上端クリップしない余白を正本化）
export const BOARD_CELL_SIZE = 74;
export const BOARD_PAD_X = 30;
export const BOARD_PAD_TOP = 38;
export const BOARD_PAD_BOTTOM = 30;
export const BOARD_ALLY_MIN_TOP_Y = 2;

// 味方コマ上部の3段バッジ（遅延着弾・新規発動・LOCK）の縦積み位置を純粋算出する。
// y = 0 最上段マスで3段が同時表示される場合でも SVG 上端（minTopY >= 2）を1pxも突き抜けないことを保証する。
export function computeAllyBadgeStackLayout(input: AllyBadgeStackInput): AllyBadgeStackLayout {
  const cellSize = input.cellSize ?? BOARD_CELL_SIZE;
  const padTop = input.padTop ?? BOARD_PAD_TOP;
  const minTopY = input.minTopY ?? BOARD_ALLY_MIN_TOP_Y;

  const cy = padTop + (input.tileY + 0.5) * cellSize;
  const circleCy = cy - 6;
  const stepY = 16;

  let nextY = circleCy - 30;
  let hitBadgeY: number | null = null;
  let castBadgeY: number | null = null;
  let lockBadgeY: number | null = null;

  if (input.hasDelayedHit) {
    hitBadgeY = nextY;
    nextY -= stepY;
  }
  if (input.hasCast) {
    castBadgeY = nextY;
    nextY -= stepY;
  }
  if (input.hasLock) {
    lockBadgeY = nextY;
  }

  // 安全退避: 呼び出し側の padTop が狭い構成でも、最上段バッジが minTopY 未満へはみ出す場合は
  // バッジ群の相対順序と非重複を保ったまま minTopY ラインまで下方シフトする。
  const ys = [hitBadgeY, castBadgeY, lockBadgeY].filter((v): v is number => v !== null);
  let topmostY = ys.length > 0 ? Math.min(...ys) : null;
  if (topmostY !== null && topmostY < minTopY) {
    const shift = minTopY - topmostY;
    if (hitBadgeY !== null) hitBadgeY += shift;
    if (castBadgeY !== null) castBadgeY += shift;
    if (lockBadgeY !== null) lockBadgeY += shift;
    topmostY = minTopY;
  }

  return {
    hitBadgeY,
    castBadgeY,
    lockBadgeY,
    topmostY,
  };
}

// 文字列（\n 区切り）または構造化 TooltipContent を共通表示フォーマットへ正規化する
export function normalizeTooltipContent(input: TooltipInput): TooltipContent {
  if (typeof input !== 'string') {
    const cleanLines = (input.lines ?? []).map((l) => l.trim()).filter((l) => l.length > 0);
    return {
      title: input.title,
      lines: cleanLines.length > 0 ? cleanLines : undefined,
      badge: input.badge,
      accent: input.accent,
    };
  }

  const rawLines = input
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  if (rawLines.length === 0) {
    return { title: '' };
  }
  if (rawLines.length === 1) {
    return { title: rawLines[0] ?? '' };
  }
  return {
    title: rawLines[0] ?? '',
    lines: rawLines.slice(1),
  };
}

// カーソル位置（またはキーボードフォーカス時のアンカー矩形）とツールチップ実測寸法・ビューポート寸法から、
// 4辺のいずれからも1ピクセルもはみ出さない (left, top) を決定論的に算出する純粋関数。
// 基本はカーソル右下へオフセット配置し、右端到達時は左反転、下端到達時は上反転、狭画面時は全辺クランプする。
export function computeTooltipPosition(input: TooltipPositionInput): TooltipPositionResult {
  const safeW = Math.max(0, Number.isFinite(input.tooltipWidth) ? input.tooltipWidth : 0);
  const safeH = Math.max(0, Number.isFinite(input.tooltipHeight) ? input.tooltipHeight : 0);
  const safeVpW = Math.max(0, Number.isFinite(input.viewportW) ? input.viewportW : 0);
  const safeVpH = Math.max(0, Number.isFinite(input.viewportH) ? input.viewportH : 0);
  const offsetX = input.offsetX ?? 14;
  const offsetY = input.offsetY ?? 16;
  const rawMargin = Math.max(0, input.margin ?? 10);

  // 狭ビューポート時は安全余白を自動で縮め、safeW <= safeVpW の限り 0 <= left && left + safeW <= safeVpW を絶対保証する
  const effMarginX = Math.floor(Math.min(rawMargin, Math.max(0, (safeVpW - safeW) / 2)));
  const effMarginY = Math.floor(Math.min(rawMargin, Math.max(0, (safeVpH - safeH) / 2)));
  const maxLeft = Math.max(0, Math.floor(safeVpW - safeW - effMarginX));
  const minLeft = Math.min(effMarginX, maxLeft);
  const maxTop = Math.max(0, Math.floor(safeVpH - safeH - effMarginY));
  const minTop = Math.min(effMarginY, maxTop);

  let candidateLeft: number;
  let candidateTop: number;
  let flippedX = false;
  let flippedY = false;

  if (input.anchorRect) {
    const anchor = input.anchorRect;
    candidateLeft = anchor.left;
    if (candidateLeft + safeW > safeVpW - effMarginX) {
      candidateLeft = anchor.right - safeW;
      flippedX = true;
    }
    candidateTop = anchor.bottom + 8;
    if (candidateTop + safeH > safeVpH - effMarginY) {
      candidateTop = anchor.top - 8 - safeH;
      flippedY = true;
    }
  } else {
    candidateLeft = input.pointerX + offsetX;
    if (candidateLeft + safeW > safeVpW - effMarginX) {
      candidateLeft = input.pointerX - offsetX - safeW;
      flippedX = true;
    }
    candidateTop = input.pointerY + offsetY;
    if (candidateTop + safeH > safeVpH - effMarginY) {
      candidateTop = input.pointerY - offsetY - safeH;
      flippedY = true;
    }
  }

  const left = Math.max(minLeft, Math.min(maxLeft, Math.round(candidateLeft)));
  const top = Math.max(minTop, Math.min(maxTop, Math.round(candidateTop)));

  return {
    left,
    top,
    flippedX,
    flippedY,
  };
}

// 計算式タブ内「依存因果ミニタイムライン」SVG の座標・目盛り・レーン配置を決定論的に算出する純粋関数。
// 左列（アクター名＋種別）・中央プロット領域（発動→成立→着弾合流アーク）・右列（寄与乗区サマリバッジ）を
// 3カラム構造で分離することで、近接フレーム（例: 92F/94F/96F）でも文字・ノード・アークの重なりを防ぐ。
export function computeCausalMiniTimelineLayout(
  input: CausalMiniTimelineLayoutInput
): CausalMiniTimelineLayout {
  const safeScale =
    input.uiScale !== undefined && Number.isFinite(input.uiScale) && input.uiScale > 0
      ? input.uiScale
      : DEFAULT_UI_SCALE;
  const svgWidth = Math.max(460, Math.round(input.svgWidth ?? 640));
  const leftLabelWidth = Math.round(112 * Math.min(1.12, Math.sqrt(safeScale)));
  const rightBadgeWidth = Math.round(154 * Math.min(1.12, Math.sqrt(safeScale)));
  const plotStartX = leftLabelWidth + 14;
  const rightBadgeX = svgWidth - rightBadgeWidth - 6;
  const plotEndX = Math.max(plotStartX + 140, rightBadgeX - 14);
  const plotWidth = plotEndX - plotStartX;

  const startF = Math.min(input.windowStartF, input.windowEndF);
  const endF = Math.max(startF + 1, input.windowEndF);
  const spanF = endF - startF;

  const frameToX = (absF: number): number => {
    const clamped = Math.max(startF, Math.min(endF, absF));
    const ratio = (clamped - startF) / spanF;
    return Number((plotStartX + ratio * plotWidth).toFixed(2));
  };

  // 目盛りラベル同士が接触しない最小間隔（約 68px 以上）を満たす整数ステップを選択
  const minTickPx = 68;
  const stepCandidates = [1, 2, 3, 5, 10, 15, 30, 45, 60, 75, 150, 300];
  let chosenStep = stepCandidates[stepCandidates.length - 1] ?? 15;
  for (const step of stepCandidates) {
    if ((step / spanF) * plotWidth >= minTickPx) {
      chosenStep = step;
      break;
    }
  }

  const ticks: number[] = [];
  const firstTick = Math.ceil(startF / chosenStep) * chosenStep;
  for (let f = firstTick; f <= endF; f += chosenStep) {
    ticks.push(f);
  }
  if (ticks.length === 0) {
    ticks.push(startF, endF);
  }

  const rulerY = 26;
  const laneHeight = 40;
  const primaryLaneY = rulerY + 30;
  const activeLaneYs: number[] = [];
  for (let i = 0; i < input.activeCount; i += 1) {
    activeLaneYs.push(primaryLaneY + (i + 1) * laneHeight);
  }

  const lastActiveOrPrimaryY =
    activeLaneYs.length > 0 ? (activeLaneYs[activeLaneYs.length - 1] ?? primaryLaneY) : primaryLaneY;

  let nearMissDividerY: number | null = null;
  const nearMissLaneYs: number[] = [];
  if (input.nearMissCount > 0) {
    nearMissDividerY = lastActiveOrPrimaryY + Math.round(laneHeight * 0.62);
    for (let j = 0; j < input.nearMissCount; j += 1) {
      nearMissLaneYs.push(nearMissDividerY + 26 + j * laneHeight);
    }
  }

  const lastLaneY =
    nearMissLaneYs.length > 0
      ? (nearMissLaneYs[nearMissLaneYs.length - 1] ?? lastActiveOrPrimaryY)
      : lastActiveOrPrimaryY;
  const svgHeight = lastLaneY + 26;

  const hitX = frameToX(input.hitAbsF);
  // 同F着弾直後（例: pri 20 着弾に対し同F pri 40 付与）は着弾基準線のすぐ右へオフセット表示
  const sameFrameOffsetPx = Math.max(20, Math.min(34, plotWidth * 0.085));
  const sameFrameNearMissX = Number(Math.min(plotEndX - 8, hitX + sameFrameOffsetPx).toFixed(2));

  return {
    svgWidth,
    svgHeight,
    leftLabelWidth,
    plotStartX,
    plotEndX,
    plotWidth,
    rightBadgeX,
    rightBadgeWidth,
    rulerY,
    primaryLaneY,
    laneHeight,
    activeLaneYs,
    nearMissDividerY,
    nearMissLaneYs,
    ticks,
    hitX,
    sameFrameNearMissX,
    frameToX,
  };
}

// 依存因果ミニタイムラインの寄与乗区サマリバッジ用に長いモディファイア名を簡潔化する
export function makeCompactCausalEntryLabel(entryLabel: string): string {
  const normalized = entryLabel
    .replace(/^パッシブ(\d+)/, 'P$1')
    .replace(/【([^】]+)】/g, ' $1 ')
    .replace(/（([^）]+)）/g, ' $1')
    .replace(/\(([^)]+)\)/g, ' $1')
    .replace(/\s+/g, ' ')
    .trim();

  if (normalized.includes('交錯共鳴')) return 'P2共鳴';
  if (normalized.includes('幸福聖域')) return '1枷聖域';
  if (normalized.includes('被凍結') && normalized.startsWith('P2')) return '被凍結+25%';
  if (normalized.includes('コアブレイク')) return 'ブレイク ×1.50';
  if (normalized.length <= 10) return normalized;
  return `${normalized.slice(0, 9)}…`;
}
