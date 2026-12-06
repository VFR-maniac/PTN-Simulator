// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

// 選択ヒット（または試算中アクション）専用の依存因果グラフ純粋ビルダー。
// React・DOM 非依存で、DamageBreakdown の依存トレースとタイムライン全体から
// 「成立を支えた動的依存（グルーピング済み）」「同F優先度差／直近F遅刻のニアミス依存」
// 「常駐効果」「未発動項目」および自動フォーカス時間窓を決定論的に構築する。

import {
  DEFAULT_LOCALE,
  resolveLocalizedText,
  resolveMarkLabel,
  translate,
  type Locale,
} from '../i18n/index.ts';
import {
  resolveChartRoster,
  type ActionSpec,
  type BucketEntryTrace,
  type DamageBreakdown,
  type DependencyKind,
  type EffectAtom,
  type GameDataset,
  type ModifierSourceType,
  type RulesFile,
} from '../schema/index.ts';
import {
  evaluateCondition,
  extractReferencedTargetMarks,
  extractReferencedTargetMarkStacks,
  referencesCasterLastUlt,
  referencesTargetCoreState,
} from './expr.ts';
import { buildBattleExprContext, buildUnitExprContext } from './breakdown.ts';
import { getStateAt, type BattleSnapshot } from './state.ts';
import { compareTimePoint } from './time.ts';
import { expandDamageTags, type SimulationTimeline, type TimelineEvent } from './timeline.ts';

export type DynamicDependencyKind = Exclude<DependencyKind, 'passive_always'>;

export type NearMissTimingKind =
  | 'same_frame_after_hit'
  | 'upcoming_after_hit'
  | 'expired_before_hit';

export interface CausalContributedEntry {
  bucketId: string;
  bucketLabel: string;
  entryLabel: string;
  sourceUnitId: string;
  sourceType: ModifierSourceType;
  rawValue: number;
  effectiveGainPct?: number;
  reason?: string;
}

export interface CausalPrimaryAttack {
  commandId?: string;
  casterId: string;
  actionId: string;
  targetEnemyId: string;
  castAbsF: number;
  castSubF: number;
  hitAbsF: number;
  hitSubF: number;
  delayF: number;
  seq?: number;
  baseMultiplier: number;
  totalEffectiveMultiplier: number;
  mode: DamageBreakdown['mode'];
  isSimulated: boolean;
  evalMaxPriority: number;
}

export interface CausalDependencyNode {
  id: string;
  kind: DynamicDependencyKind;
  label: string;
  shortLabel: string;
  sourceUnitId: string;
  commandId?: string;
  actionId?: string;
  castAbsF?: number;
  castSubF?: number;
  effectAbsF: number;
  effectSubF: number;
  effectPriority: number;
  seq?: number;
  delayF: number;
  leadBeforeHitF: number;
  stateKey?: string;
  detail?: string;
  bucketIds: string[];
  entryLabels: string[];
  contributedEntries: CausalContributedEntry[];
}

export interface CausalNearMissNode {
  id: string;
  kind: DynamicDependencyKind;
  timing: NearMissTimingKind;
  label: string;
  shortLabel: string;
  timingBadge: string;
  sourceUnitId: string;
  commandId?: string;
  actionId?: string;
  castAbsF?: number;
  castSubF?: number;
  effectAbsF: number;
  effectSubF: number;
  effectPriority: number;
  seq?: number;
  deltaF: number;
  stateKey?: string;
  detail?: string;
  bucketIds: string[];
  entryLabels: string[];
  contributedEntries: CausalContributedEntry[];
}

export interface CausalAlwaysOnEntry {
  id: string;
  bucketId: string;
  bucketLabel: string;
  entryLabel: string;
  sourceUnitId: string;
  sourceType: ModifierSourceType;
  rawValue: number;
  effectiveGainPct?: number;
  detail?: string;
}

export interface CausalInactiveEntry {
  id: string;
  kind: 'never_triggered';
  bucketId: string;
  bucketLabel: string;
  entryLabel: string;
  sourceUnitId: string;
  sourceType: ModifierSourceType;
  rawValue: number;
  reason?: string;
}

export interface BreakdownCausalTimeline {
  windowStartF: number;
  windowEndF: number;
  fps: number;
  timeLimitF: number;
  primaryAttack: CausalPrimaryAttack;
  activeDependencies: CausalDependencyNode[];
  nearMissDependencies: CausalNearMissNode[];
  alwaysOnEntries: CausalAlwaysOnEntry[];
  neverTriggeredEntries: CausalInactiveEntry[];
}

export interface BuildCausalTimelineOptions {
  eventId?: string;
  commandId?: string;
  castAbsF?: number;
  castSubF?: number;
  hitAbsF?: number;
  hitSubF?: number;
  seq?: number;
  evalMaxPriority?: number;
  nearMissHorizonF?: number;
  locale?: Locale;
}

const DEFAULT_NEAR_MISS_HORIZON_F = 45;

function buildShortStateLabel(
  kind: DynamicDependencyKind,
  label: string,
  rules: RulesFile,
  locale: Locale,
  stateKey?: string
): string {
  if (kind === 'core_break') {
    return translate(locale, 'engine.cg.shortCoreBreak');
  }
  if (kind === 'mark') {
    const tagPart = stateKey?.split(':').pop();
    if (tagPart) {
      return translate(locale, 'engine.cg.shortMark', {
        mark: resolveMarkLabel(tagPart, locale, rules.mark_labels),
      });
    }
    return label.replace(/マーク付与$/, '付与');
  }
  if (kind === 'field') {
    const stripped = label.replace(/^(力場設置|Field):\s*/i, '');
    return translate(locale, 'engine.cg.shortField', { label: stripped });
  }
  if (kind === 'buff') {
    return label.replace(/^(バフ付与|デバフ付与|Buff|Debuff):\s*/i, '');
  }
  return label;
}

function resolveActionSpec(
  dataset: GameDataset,
  casterId: string,
  actionId: string
): ActionSpec | undefined {
  if (casterId === 'chief') {
    return dataset.chiefPotestas[actionId]?.action;
  }
  return dataset.convicts[casterId]?.actions.find((a) => a.id === actionId);
}

function resolveDamageEffect(
  action: ActionSpec | undefined,
  seq?: number
): { seq: number; dmgEffect: Extract<EffectAtom, { type: 'dmg' }> | undefined } {
  if (!action) {
    return { seq: seq ?? 1, dmgEffect: undefined };
  }
  if (seq !== undefined) {
    const step = action.events.find((s) => s.seq === seq);
    const dmg = step?.effects.find(
      (e): e is Extract<EffectAtom, { type: 'dmg' }> => e.type === 'dmg'
    );
    if (dmg) {
      return { seq, dmgEffect: dmg };
    }
  }
  for (const step of action.events) {
    const dmg = step.effects.find(
      (e): e is Extract<EffectAtom, { type: 'dmg' }> => e.type === 'dmg'
    );
    if (dmg) {
      return { seq: step.seq, dmgEffect: dmg };
    }
  }
  return { seq: seq ?? 1, dmgEffect: undefined };
}

function buildBaseExprEnv(
  snapshot: BattleSnapshot,
  rules: RulesFile,
  dataset: GameDataset,
  casterId: string,
  actionId: string,
  targetEnemyId: string,
  seq?: number
): Record<string, unknown> {
  const caster = dataset.convicts[casterId];
  const roster = resolveChartRoster(dataset, snapshot.chartId, snapshot.rosterId);
  const rosterEntry = roster?.entries.find((e) => e.convict_id === casterId);
  const casterSnap = snapshot.allies[casterId];
  const enemySnap = snapshot.enemies[targetEnemyId];
  const action = resolveActionSpec(dataset, casterId, actionId);
  const { seq: resolvedSeq, dmgEffect } = resolveDamageEffect(action, seq);
  const { tags: expandedTags, defenseKind } = expandDamageTags(
    dmgEffect?.damage_tags ?? [],
    rules,
    dmgEffect?.defense_kind
  );

  const currentMarks = enemySnap ? Object.keys(enemySnap.marks) : [];
  const markStacks: Record<string, number> = enemySnap
    ? Object.fromEntries(Object.entries(enemySnap.marks).map(([k, v]) => [k, v.stacks]))
    : {};

  const teamMembers = (roster?.entries ?? []).map((entry) => {
    const snap = snapshot.allies[entry.convict_id];
    return buildUnitExprContext(entry, dataset.convicts[entry.convict_id], {
      lastUltId: snap?.lastUltId ?? null,
      pos: snap?.pos ?? null,
      ultCastCount: snapshot.ultCastCountByUnit[entry.convict_id] ?? 0,
    });
  });
  const casterCtx = buildUnitExprContext(rosterEntry, caster, {
    idOverride: casterId,
    lastUltId: casterSnap?.lastUltId ?? null,
    pos: casterSnap?.pos ?? null,
    ultCastCount: snapshot.ultCastCountByUnit[casterId] ?? 0,
  });

  return {
    caster: casterCtx,
    unit: casterCtx,
    bearer: casterCtx,
    action: {
      id: actionId,
      category: action?.category ?? null,
    },
    target: {
      id: targetEnemyId,
      instance_id: targetEnemyId,
      classification: enemySnap?.classification ?? null,
      stat_grades: enemySnap?.statGrades ?? {},
      stats: enemySnap?.stats ?? { hp: null, def: null, mdf: null },
      core_state: enemySnap?.coreState ?? 'none',
      current_cores: enemySnap?.currentCores ?? 0,
      pos: enemySnap ? { x: enemySnap.gridPos.x, y: enemySnap.gridPos.y } : null,
      footprint: enemySnap ? enemySnap.footprint.map((t) => ({ x: t.x, y: t.y })) : [],
      marks: currentMarks,
      mark_stacks: markStacks,
    },
    event: {
      damage_tags: expandedTags,
      defense_kind: defenseKind,
      seq: resolvedSeq,
    },
    team: teamMembers,
    battle: buildBattleExprContext(snapshot),
  };
}

interface CandidateFutureEvent {
  kind: DynamicDependencyKind;
  timing: NearMissTimingKind;
  label: string;
  shortLabel: string;
  timingBadge: string;
  sourceUnitId: string;
  commandId?: string;
  actionId?: string;
  castAbsF?: number;
  castSubF?: number;
  effectAbsF: number;
  effectSubF: number;
  effectPriority: number;
  seq?: number;
  deltaF: number;
  stateKey: string;
  detail?: string;
}

function classifyFutureTiming(
  ev: { abs_f: number; sub_f: number; priority: number },
  hitAbsF: number,
  hitSubF: number,
  evalMaxPriority: number,
  horizonF: number
): { timing: NearMissTimingKind; deltaF: number } | null {
  const cmp = compareTimePoint(ev, { abs_f: hitAbsF, sub_f: hitSubF });
  if (cmp < 0) {
    return null;
  }
  if (cmp === 0) {
    if (ev.priority > evalMaxPriority) {
      return { timing: 'same_frame_after_hit', deltaF: 0 };
    }
    return null;
  }
  const deltaF = ev.abs_f - hitAbsF;
  if (deltaF > horizonF) {
    return null;
  }
  return { timing: 'upcoming_after_hit', deltaF };
}

function findNearestFutureCoreBreak(
  sim: SimulationTimeline,
  targetEnemyId: string,
  hitAbsF: number,
  hitSubF: number,
  evalMaxPriority: number,
  horizonF: number,
  locale: Locale
): CandidateFutureEvent | null {
  for (const ev of sim.events) {
    if (ev.kind !== 'core_break_start' || ev.enemyId !== targetEnemyId) {
      continue;
    }
    const timingInfo = classifyFutureTiming(ev, hitAbsF, hitSubF, evalMaxPriority, horizonF);
    if (!timingInfo) {
      continue;
    }
    const timingBadge =
      timingInfo.timing === 'same_frame_after_hit'
        ? translate(locale, 'engine.cg.nmSameFrameBreakBadge', { pri: ev.priority })
        : translate(locale, 'engine.cg.nmUpcomingBreakBadge', { deltaF: timingInfo.deltaF });
    const detail =
      timingInfo.timing === 'same_frame_after_hit'
        ? translate(locale, 'engine.cg.nmSameFrameBreakDetail', { pri: ev.priority })
        : translate(locale, 'engine.cg.nmUpcomingBreakDetail', {
            deltaF: timingInfo.deltaF,
            absF: ev.abs_f,
          });

    return {
      kind: 'core_break',
      timing: timingInfo.timing,
      label: translate(locale, 'engine.bd.coreBreakTriggered'),
      shortLabel: translate(locale, 'engine.cg.nmBreakShort'),
      timingBadge,
      sourceUnitId: ev.sourceActor,
      commandId: ev.sourceCommandId,
      actionId: ev.sourceActionId,
      castAbsF: ev.sourceCastAbsF,
      castSubF: ev.sourceCastSubF,
      effectAbsF: ev.abs_f,
      effectSubF: ev.sub_f,
      effectPriority: ev.priority,
      seq: ev.sourceSeq,
      deltaF: timingInfo.deltaF,
      stateKey: `core_break:${targetEnemyId}`,
      detail,
    };
  }
  return null;
}

function findNearestFutureMarkForCondition(
  sim: SimulationTimeline,
  rules: RulesFile,
  targetEnemyId: string,
  condition: string,
  baseEnv: Record<string, unknown>,
  snapshot: BattleSnapshot,
  hitAbsF: number,
  hitSubF: number,
  evalMaxPriority: number,
  horizonF: number,
  locale: Locale
): CandidateFutureEvent | null {
  const enemySpec = sim.stage.enemies.find((e) => e.instance_id === targetEnemyId);
  if (!enemySpec) {
    return null;
  }

  const refTags = Array.from(
    new Set([
      ...extractReferencedTargetMarks(condition),
      ...extractReferencedTargetMarkStacks(condition),
    ])
  );
  if (refTags.length === 0) {
    return null;
  }

  const enemySnap = snapshot.enemies[targetEnemyId];
  const currentMarks = enemySnap ? Object.keys(enemySnap.marks) : [];
  const currentStacks: Record<string, number> = enemySnap
    ? Object.fromEntries(Object.entries(enemySnap.marks).map(([k, v]) => [k, v.stacks]))
    : {};

  // 反実仮想チェック: 当該マークが追加・増層された場合に条件式が実際に成立するか検証する
  // （例: ダメージタグ自体が不一致でマークが付いても成立しない項目をニアミス誤検出しないため）
  const satisfyingTags = new Set<string>();
  const baseTarget = baseEnv.target as Record<string, unknown>;
  for (const tag of refTags) {
    const nextMarks = currentMarks.includes(tag) ? currentMarks : [...currentMarks, tag];
    const nextStacks = { ...currentStacks, [tag]: (currentStacks[tag] ?? 0) + 1 };
    const cfEnv: Record<string, unknown> = {
      ...baseEnv,
      target: {
        ...baseTarget,
        marks: nextMarks,
        mark_stacks: nextStacks,
      },
    };
    const cfRes = evaluateCondition(condition, cfEnv);
    if (cfRes.ok && cfRes.value) {
      satisfyingTags.add(tag);
    }
  }

  if (satisfyingTags.size === 0) {
    return null;
  }

  for (const ev of sim.events) {
    if (
      ev.kind !== 'effect_hit' ||
      ev.effect.type !== 'mark' ||
      !satisfyingTags.has(ev.effect.tag) ||
      !ev.targetEnemyIds.includes(targetEnemyId) ||
      ev.abs_f < enemySpec.spawn.targetable_f
    ) {
      continue;
    }
    const timingInfo = classifyFutureTiming(ev, hitAbsF, hitSubF, evalMaxPriority, horizonF);
    if (!timingInfo) {
      continue;
    }
    const shortMark = resolveMarkLabel(ev.effect.tag, locale, rules.mark_labels);
    const timingBadge =
      timingInfo.timing === 'same_frame_after_hit'
        ? translate(locale, 'engine.cg.nmSameFrameMarkBadge', {
            pri: ev.priority,
            mark: shortMark,
          })
        : translate(locale, 'engine.cg.nmUpcomingMarkBadge', {
            deltaF: timingInfo.deltaF,
            mark: shortMark,
          });
    const detail =
      timingInfo.timing === 'same_frame_after_hit'
        ? translate(locale, 'engine.cg.nmSameFrameMarkDetail', {
            tag: ev.effect.tag,
            pri: ev.priority,
          })
        : translate(locale, 'engine.cg.nmUpcomingMarkDetail', {
            deltaF: timingInfo.deltaF,
            absF: ev.abs_f,
            tag: ev.effect.tag,
          });

    return {
      kind: 'mark',
      timing: timingInfo.timing,
      label: translate(locale, 'engine.bd.depMark', { mark: shortMark }),
      shortLabel: translate(locale, 'engine.cg.shortMark', { mark: shortMark }),
      timingBadge,
      sourceUnitId: ev.actor,
      commandId: ev.commandId,
      actionId: ev.actionId,
      castAbsF: ev.castAbsF,
      castSubF: ev.castSubF,
      effectAbsF: ev.abs_f,
      effectSubF: ev.sub_f,
      effectPriority: ev.priority,
      seq: ev.seq,
      deltaF: timingInfo.deltaF,
      stateKey: `mark:${targetEnemyId}:${ev.effect.tag}`,
      detail,
    };
  }

  return null;
}

function findNearestFutureLastUltForCondition(
  sim: SimulationTimeline,
  casterId: string,
  condition: string,
  baseEnv: Record<string, unknown>,
  hitAbsF: number,
  hitSubF: number,
  evalMaxPriority: number,
  horizonF: number,
  locale: Locale
): CandidateFutureEvent | null {
  if (!referencesCasterLastUlt(condition)) {
    return null;
  }
  const baseCaster = baseEnv.caster as Record<string, unknown>;

  for (const ev of sim.events) {
    if (
      ev.kind !== 'command_input' ||
      ev.command.actor !== casterId ||
      ev.actionCategory !== 'ult'
    ) {
      continue;
    }
    const timingInfo = classifyFutureTiming(ev, hitAbsF, hitSubF, evalMaxPriority, horizonF);
    if (!timingInfo) {
      continue;
    }
    const cfEnv: Record<string, unknown> = {
      ...baseEnv,
      caster: {
        ...baseCaster,
        last_ult_id: ev.command.action_id,
      },
    };
    const cfRes = evaluateCondition(condition, cfEnv);
    if (!cfRes.ok || !cfRes.value) {
      continue;
    }
    const timingBadge =
      timingInfo.timing === 'same_frame_after_hit'
        ? translate(locale, 'engine.cg.nmSameFrameLastUltBadge', { pri: ev.priority })
        : translate(locale, 'engine.cg.nmUpcomingLastUltBadge', { deltaF: timingInfo.deltaF });
    return {
      kind: 'last_ult',
      timing: timingInfo.timing,
      label: translate(locale, 'engine.cg.nmLastUltLabel', { actionId: ev.command.action_id }),
      shortLabel: translate(locale, 'engine.cg.nmLastUltShort'),
      timingBadge,
      sourceUnitId: casterId,
      commandId: ev.command.id,
      actionId: ev.command.action_id,
      castAbsF: ev.abs_f,
      castSubF: ev.sub_f,
      effectAbsF: ev.abs_f,
      effectSubF: ev.sub_f,
      effectPriority: ev.priority,
      deltaF: timingInfo.deltaF,
      stateKey: `last_ult:${casterId}:${ev.command.id}`,
      detail: translate(locale, 'engine.cg.nmLastUltDetail', {
        deltaF: timingInfo.deltaF,
        absF: ev.abs_f,
        actionId: ev.command.action_id,
      }),
    };
  }
  return null;
}

function findPrimaryHitEvent(
  sim: SimulationTimeline,
  breakdown: DamageBreakdown,
  hitAbsF: number,
  hitSubF: number,
  options: BuildCausalTimelineOptions
): Extract<TimelineEvent, { kind: 'effect_hit' }> | undefined {
  const dmgHitsAtTime = sim.events.filter(
    (ev): ev is Extract<TimelineEvent, { kind: 'effect_hit' }> =>
      ev.kind === 'effect_hit' &&
      ev.effect.type === 'dmg' &&
      ev.abs_f === hitAbsF &&
      ev.sub_f === hitSubF &&
      ev.actor === breakdown.casterId &&
      ev.actionId === breakdown.actionId
  );

  if (options.eventId) {
    const byEventId = dmgHitsAtTime.find((ev) => ev.id === options.eventId);
    if (byEventId) return byEventId;
  }

  if (options.commandId) {
    const byCmd = dmgHitsAtTime.find(
      (ev) =>
        ev.commandId === options.commandId &&
        (options.seq === undefined || ev.seq === options.seq)
    );
    if (byCmd) return byCmd;
  }

  if (options.seq !== undefined) {
    const bySeqAndTarget = dmgHitsAtTime.find(
      (ev) => ev.seq === options.seq && ev.targetEnemyIds.includes(breakdown.targetEnemyId)
    );
    if (bySeqAndTarget) return bySeqAndTarget;
    const bySeq = dmgHitsAtTime.find((ev) => ev.seq === options.seq);
    if (bySeq) return bySeq;
  }

  const byTarget = dmgHitsAtTime.find((ev) => ev.targetEnemyIds.includes(breakdown.targetEnemyId));
  return byTarget ?? dmgHitsAtTime[0];
}

// 選択中（または試算中）の DamageBreakdown から、専用フォーカス因果タイムラインデータを純粋算出する
export function buildBreakdownCausalTimeline(
  sim: SimulationTimeline,
  rules: RulesFile,
  dataset: GameDataset,
  breakdown: DamageBreakdown,
  options: BuildCausalTimelineOptions = {}
): BreakdownCausalTimeline {
  const locale: Locale = options.locale ?? DEFAULT_LOCALE;
  const hitAbsF = options.hitAbsF ?? breakdown.absF;
  const hitSubF = options.hitSubF ?? breakdown.subF;
  const horizonF = options.nearMissHorizonF ?? DEFAULT_NEAR_MISS_HORIZON_F;

  const matchedHitEv = findPrimaryHitEvent(sim, breakdown, hitAbsF, hitSubF, options);
  const resolvedCommandId = options.commandId ?? matchedHitEv?.commandId;

  let castAbsF = options.castAbsF;
  let castSubF = options.castSubF;
  if (castAbsF === undefined && matchedHitEv) {
    castAbsF = matchedHitEv.castAbsF;
    castSubF = matchedHitEv.castSubF;
  } else if (castAbsF === undefined && resolvedCommandId) {
    const cmdEv = sim.events.find(
      (ev): ev is Extract<TimelineEvent, { kind: 'command_input' }> =>
        ev.kind === 'command_input' && ev.command.id === resolvedCommandId
    );
    if (cmdEv) {
      castAbsF = cmdEv.abs_f;
      castSubF = cmdEv.sub_f;
    }
  }

  const isSimulated = matchedHitEv === undefined && options.commandId === undefined;
  const resolvedCastAbsF = castAbsF ?? hitAbsF;
  const resolvedCastSubF = castSubF ?? hitSubF;
  const resolvedSeq = options.seq ?? matchedHitEv?.seq;
  const evalMaxPriority =
    options.evalMaxPriority ??
    breakdown.evalMaxPriority ??
    (isSimulated ? Number.MAX_SAFE_INTEGER : 20);

  const primaryAttack: CausalPrimaryAttack = {
    commandId: resolvedCommandId,
    casterId: breakdown.casterId,
    actionId: breakdown.actionId,
    targetEnemyId: breakdown.targetEnemyId,
    castAbsF: resolvedCastAbsF,
    castSubF: resolvedCastSubF,
    hitAbsF,
    hitSubF,
    delayF: Math.max(0, hitAbsF - resolvedCastAbsF),
    seq: resolvedSeq,
    baseMultiplier: breakdown.baseMultiplier,
    totalEffectiveMultiplier: breakdown.totalEffectiveMultiplier,
    mode: breakdown.mode,
    isSimulated,
    evalMaxPriority,
  };

  // 1. 有効エントリ（status === 'active'）から動的依存ノードをグルーピング抽出＆常駐エントリを分離
  const activeGroupMap = new Map<string, CausalDependencyNode>();
  const alwaysOnEntries: CausalAlwaysOnEntry[] = [];

  for (const bucket of breakdown.buckets) {
    for (let idx = 0; idx < bucket.entries.length; idx += 1) {
      const entry: BucketEntryTrace | undefined = bucket.entries[idx];
      if (!entry || entry.status !== 'active') continue;

      const deps = entry.dependencies ?? [];
      const dynamicDeps = deps.filter(
        (d): d is typeof d & { kind: DynamicDependencyKind } => d.kind !== 'passive_always'
      );

      if (dynamicDeps.length === 0) {
        const passiveDep = deps.find((d) => d.kind === 'passive_always');
        alwaysOnEntries.push({
          id: `always:${bucket.bucketId}:${entry.sourceUnitId}:${entry.modifierId ?? idx}`,
          bucketId: bucket.bucketId,
          bucketLabel: bucket.label,
          entryLabel: entry.label,
          sourceUnitId: entry.sourceUnitId,
          sourceType: entry.sourceType,
          rawValue: entry.rawValue,
          effectiveGainPct: entry.effectiveGainPct,
          detail: passiveDep?.detail ?? entry.reason,
        });
        continue;
      }

      const contribution: CausalContributedEntry = {
        bucketId: bucket.bucketId,
        bucketLabel: bucket.label,
        entryLabel: entry.label,
        sourceUnitId: entry.sourceUnitId,
        sourceType: entry.sourceType,
        rawValue: entry.rawValue,
        effectiveGainPct: entry.effectiveGainPct,
        reason: entry.reason,
      };

      for (const dep of dynamicDeps) {
        const effAbsF = dep.effectAbsF ?? hitAbsF;
        const effSubF = dep.effectSubF ?? 0;
        const effPri = dep.effectPriority ?? 40;
        const groupKey = [
          dep.kind,
          dep.stateKey ?? dep.label,
          dep.commandId ?? '',
          dep.sourceUnitId,
          effAbsF,
          effSubF,
          effPri,
        ].join('|');

        let node = activeGroupMap.get(groupKey);
        if (!node) {
          node = {
            id: `dep:${groupKey}`,
            kind: dep.kind,
            label: dep.label,
            shortLabel: buildShortStateLabel(dep.kind, dep.label, rules, locale, dep.stateKey),
            sourceUnitId: dep.sourceUnitId,
            commandId: dep.commandId,
            actionId: dep.actionId,
            castAbsF: dep.castAbsF,
            castSubF: dep.castSubF,
            effectAbsF: effAbsF,
            effectSubF: effSubF,
            effectPriority: effPri,
            seq: dep.seq,
            delayF: dep.castAbsF !== undefined ? Math.max(0, effAbsF - dep.castAbsF) : 0,
            leadBeforeHitF: Math.max(0, hitAbsF - effAbsF),
            stateKey: dep.stateKey,
            detail: dep.detail,
            bucketIds: [],
            entryLabels: [],
            contributedEntries: [],
          };
          activeGroupMap.set(groupKey, node);
        }

        if (!node.bucketIds.includes(bucket.bucketId)) {
          node.bucketIds.push(bucket.bucketId);
        }
        if (!node.entryLabels.includes(entry.label)) {
          node.entryLabels.push(entry.label);
        }
        node.contributedEntries.push(contribution);
      }
    }
  }

  const activeDependencies = Array.from(activeGroupMap.values()).sort((a, b) => {
    if (a.effectAbsF !== b.effectAbsF) return a.effectAbsF - b.effectAbsF;
    if (a.effectSubF !== b.effectSubF) return a.effectSubF - b.effectSubF;
    if (a.effectPriority !== b.effectPriority) return a.effectPriority - b.effectPriority;
    const aCast = a.castAbsF ?? a.effectAbsF;
    const bCast = b.castAbsF ?? b.effectAbsF;
    if (aCast !== bCast) return aCast - bCast;
    return a.id.localeCompare(b.id);
  });

  // 2. 条件未達エントリ（status === 'inactive_condition'）について未来イベントからニアミス探索
  const nearMissMap = new Map<string, CausalNearMissNode>();
  const neverTriggeredEntries: CausalInactiveEntry[] = [];

  const hasInactiveEntries = breakdown.buckets.some((b) =>
    b.entries.some((e) => e.status === 'inactive_condition')
  );
  const evalSnapshot = getStateAt(sim, hitAbsF, hitSubF, { maxPriority: evalMaxPriority, locale });
  const baseExprEnv = hasInactiveEntries
    ? buildBaseExprEnv(
        evalSnapshot,
        rules,
        dataset,
        breakdown.casterId,
        breakdown.actionId,
        breakdown.targetEnemyId,
        resolvedSeq
      )
    : null;

  for (const bucket of breakdown.buckets) {
    for (let idx = 0; idx < bucket.entries.length; idx += 1) {
      const entry = bucket.entries[idx];
      if (!entry || entry.status !== 'inactive_condition') continue;

      let matchedFuture: CandidateFutureEvent | null = null;

      if (
        bucket.bucketId === 'core_break_mul' ||
        entry.modifierId === '__core_break__' ||
        (entry.conditionExpr !== undefined && referencesTargetCoreState(entry.conditionExpr))
      ) {
        matchedFuture = findNearestFutureCoreBreak(
          sim,
          breakdown.targetEnemyId,
          hitAbsF,
          hitSubF,
          evalMaxPriority,
          horizonF,
          locale
        );
      } else if (entry.conditionExpr && evalSnapshot && baseExprEnv) {
        matchedFuture = findNearestFutureMarkForCondition(
          sim,
          rules,
          breakdown.targetEnemyId,
          entry.conditionExpr,
          baseExprEnv,
          evalSnapshot,
          hitAbsF,
          hitSubF,
          evalMaxPriority,
          horizonF,
          locale
        );
        if (!matchedFuture) {
          matchedFuture = findNearestFutureLastUltForCondition(
            sim,
            breakdown.casterId,
            entry.conditionExpr,
            baseExprEnv,
            hitAbsF,
            hitSubF,
            evalMaxPriority,
            horizonF,
            locale
          );
        }
      }

      if (!matchedFuture) {
        neverTriggeredEntries.push({
          id: `never:${bucket.bucketId}:${entry.sourceUnitId}:${entry.modifierId ?? idx}`,
          kind: 'never_triggered',
          bucketId: bucket.bucketId,
          bucketLabel: bucket.label,
          entryLabel: entry.label,
          sourceUnitId: entry.sourceUnitId,
          sourceType: entry.sourceType,
          rawValue: entry.rawValue,
          reason: entry.reason,
        });
        continue;
      }

      const nmKey = [
        matchedFuture.kind,
        matchedFuture.timing,
        matchedFuture.stateKey,
        matchedFuture.commandId ?? '',
        matchedFuture.effectAbsF,
        matchedFuture.effectSubF,
        matchedFuture.effectPriority,
      ].join('|');

      let nmNode = nearMissMap.get(nmKey);
      if (!nmNode) {
        nmNode = {
          id: `nearmiss:${nmKey}`,
          kind: matchedFuture.kind,
          timing: matchedFuture.timing,
          label: matchedFuture.label,
          shortLabel: matchedFuture.shortLabel,
          timingBadge: matchedFuture.timingBadge,
          sourceUnitId: matchedFuture.sourceUnitId,
          commandId: matchedFuture.commandId,
          actionId: matchedFuture.actionId,
          castAbsF: matchedFuture.castAbsF,
          castSubF: matchedFuture.castSubF,
          effectAbsF: matchedFuture.effectAbsF,
          effectSubF: matchedFuture.effectSubF,
          effectPriority: matchedFuture.effectPriority,
          seq: matchedFuture.seq,
          deltaF: matchedFuture.deltaF,
          stateKey: matchedFuture.stateKey,
          detail: matchedFuture.detail,
          bucketIds: [],
          entryLabels: [],
          contributedEntries: [],
        };
        nearMissMap.set(nmKey, nmNode);
      }

      if (!nmNode.bucketIds.includes(bucket.bucketId)) {
        nmNode.bucketIds.push(bucket.bucketId);
      }
      if (!nmNode.entryLabels.includes(entry.label)) {
        nmNode.entryLabels.push(entry.label);
      }
      nmNode.contributedEntries.push({
        bucketId: bucket.bucketId,
        bucketLabel: bucket.label,
        entryLabel: entry.label,
        sourceUnitId: entry.sourceUnitId,
        sourceType: entry.sourceType,
        rawValue: entry.rawValue,
        reason: entry.reason,
      });
    }
  }

  // 2.5. 着弾直前（horizonF 以内）に期限切れとなった時限刻印・バフ／デバフを expired_before_hit ニアミスとして抽出
  const activeBuffStateKeys = new Set<string>(
    activeDependencies.map((d) => d.stateKey).filter((k): k is string => Boolean(k))
  );
  for (const exp of evalSnapshot.expiredBuffs) {
    const appliesToHit = exp.isEnemyDebuff
      ? exp.targetUnitId === breakdown.targetEnemyId
      : exp.targetUnitId === breakdown.casterId;
    if (!appliesToHit) continue;
    const deltaF = hitAbsF - exp.expiredAtF;
    if (deltaF < 0 || deltaF > horizonF) continue;

    // 同一修飾子が着弾時点で再適用されて有効な場合は期限切れニアミスにしない
    const activeStateKey = exp.isEnemyDebuff
      ? `debuff:${breakdown.targetEnemyId}:${exp.uniqueGroupKey ?? exp.sourceUnitId}:${exp.modifier.id}`
      : `buff:${exp.uniqueGroupKey ?? exp.sourceUnitId}:${exp.modifier.id}`;
    if (activeBuffStateKeys.has(activeStateKey)) continue;

    const bucketRule = rules.buckets.find((b) => b.id === exp.modifier.bucket);
    const modLabel = resolveLocalizedText(exp.modifier.label, locale, undefined, exp.modifier.id);
    const bucketLabel = bucketRule
      ? resolveLocalizedText(bucketRule.label, locale, undefined, bucketRule.id)
      : exp.modifier.bucket;
    const displayDeltaF = Math.max(0, deltaF);
    const nmKey = [
      'buff',
      'expired_before_hit',
      activeStateKey,
      exp.provenance?.commandId ?? '',
      exp.expiredAtF,
    ].join('|');

    if (!nearMissMap.has(nmKey)) {
      nearMissMap.set(nmKey, {
        id: `nearmiss:${nmKey}`,
        kind: 'buff',
        timing: 'expired_before_hit',
        label: modLabel,
        shortLabel: translate(locale, 'engine.cg.shortExpiredBuff', { label: modLabel }),
        timingBadge: translate(locale, 'engine.cg.nmExpiredBuffBadge', { deltaF: displayDeltaF }),
        sourceUnitId: exp.sourceUnitId,
        commandId: exp.provenance?.commandId,
        actionId: exp.provenance?.actionId,
        castAbsF: exp.provenance?.castAbsF ?? exp.appliedAtF,
        castSubF: exp.provenance?.castSubF ?? 0,
        effectAbsF: exp.expiredAtF,
        effectSubF: 0,
        effectPriority: 9,
        deltaF: displayDeltaF,
        stateKey: activeStateKey,
        detail: translate(locale, 'engine.cg.nmExpiredBuffDetail', {
          deltaF: displayDeltaF,
          expiredF: exp.expiredAtF,
          label: modLabel,
        }),
        bucketIds: [exp.modifier.bucket],
        entryLabels: [modLabel],
        contributedEntries: [
          {
            bucketId: exp.modifier.bucket,
            bucketLabel,
            entryLabel: modLabel,
            sourceUnitId: exp.sourceUnitId,
            sourceType: exp.sourceType,
            rawValue: exp.modifier.value ?? 0,
            reason: translate(locale, 'engine.bd.expiredBuffReason', {
              expiredF: exp.expiredAtF,
              deltaF: displayDeltaF,
            }),
          },
        ],
      });
    }
  }

  const nearMissDependencies = Array.from(nearMissMap.values()).sort((a, b) => {
    if (a.effectAbsF !== b.effectAbsF) return a.effectAbsF - b.effectAbsF;
    if (a.effectSubF !== b.effectSubF) return a.effectSubF - b.effectSubF;
    if (a.effectPriority !== b.effectPriority) return a.effectPriority - b.effectPriority;
    return a.id.localeCompare(b.id);
  });

  // 3. 自動フォーカス時間窓（windowStartF / windowEndF）の算出
  const involvedFrames: number[] = [primaryAttack.castAbsF, primaryAttack.hitAbsF];
  for (const dep of activeDependencies) {
    if (dep.castAbsF !== undefined) involvedFrames.push(dep.castAbsF);
    involvedFrames.push(dep.effectAbsF);
  }
  for (const nm of nearMissDependencies) {
    if (nm.castAbsF !== undefined) involvedFrames.push(nm.castAbsF);
    involvedFrames.push(nm.effectAbsF);
  }

  const minF = Math.min(...involvedFrames);
  const maxF = Math.max(...involvedFrames);
  const rawSpan = Math.max(4, maxF - minF);
  const hasSameFrameNearMiss = nearMissDependencies.some(
    (nm) => nm.timing === 'same_frame_after_hit'
  );
  const leftPad = Math.max(2, Math.min(8, Math.ceil(rawSpan * 0.12)));
  const rightPad = Math.max(
    nearMissDependencies.length > 0 || hasSameFrameNearMiss ? 4 : 3,
    Math.min(10, Math.ceil(rawSpan * 0.2))
  );

  const windowStartF = Math.max(0, minF - leftPad);
  const windowEndF = Math.min(sim.timeLimitF, Math.max(windowStartF + 6, maxF + rightPad));

  return {
    windowStartF,
    windowEndF,
    fps: sim.fps,
    timeLimitF: sim.timeLimitF,
    primaryAttack,
    activeDependencies,
    nearMissDependencies,
    alwaysOnEntries,
    neverTriggeredEntries,
  };
}
