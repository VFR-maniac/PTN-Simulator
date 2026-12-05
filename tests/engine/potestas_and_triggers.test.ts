// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { describe, expect, it } from 'vitest';
import {
  buildBreakdownCausalTimeline,
  buildTimeline,
  evaluateCondition,
  evaluateDamageBreakdown,
  evaluateFormula,
  findOptimalCrimebrands,
  getStateAt,
  lintTimeline,
} from '../../src/engine/index.ts';
import { validateDatasetIntegrity } from '../../src/safety/safety_guard.ts';
import type { Crimebrand } from '../../src/schema/index.ts';
import { inspectActionTargeting, moveUnitOnBoard } from '../../src/ui/chart_editor.ts';
import { buildEasyReplayFeed } from '../../src/ui/easy_replay_feed.ts';
import { buildLogRows, buildTimelineLanes } from '../../src/ui/view_helpers.ts';
import { loadClonedSampleDataset } from './fixtures.ts';

function makeTestCrimebrand(overrides: Partial<Crimebrand> & { id: string }): Crimebrand {
  return {
    id: overrides.id,
    name: overrides.name ?? { ja: overrides.id, en: overrides.id },
    description: overrides.description,
    rarity: overrides.rarity ?? 'S',
    set_size: overrides.set_size ?? (overrides.slots ? overrides.slots.length : 3),
    slots: overrides.slots ?? [1, 2, 3],
    triggers: overrides.triggers ?? ['always'],
    scope: overrides.scope,
    unique_in_team: overrides.unique_in_team,
    role_tags: overrides.role_tags,
    modifiers: overrides.modifiers ?? [],
    listeners: overrides.listeners ?? [],
    notes: overrides.notes,
  };
}

describe('Chief Potestas Empower +3F delay, tile lock, and lint diagnostics', () => {
  it('defines empower with +3F delay, on_cast_tile snapshot, and accurate JA/EN descriptions', () => {
    const dataset = loadClonedSampleDataset();
    const empower = dataset.chiefPotestas.empower;
    expect(empower).toBeDefined();
    expect(empower?.delay_f).toBe(3);
    expect(empower?.action.snapshot_mode).toBe('on_cast_tile');
    const step1 = empower?.action.events[0];
    expect(step1?.timing).toEqual({ mode: 'fixed', offset_f: 3 });

    const jaDesc = typeof empower?.description === 'object' ? empower.description.ja : empower?.description;
    const enDesc = typeof empower?.description === 'object' ? empower.description.en : empower?.description;
    const jaNotes = typeof empower?.notes === 'object' ? empower.notes.ja : empower?.notes;
    const enNotes = typeof empower?.notes === 'object' ? empower.notes.en : empower?.notes;

    expect(jaDesc).toContain('+3F');
    expect(enDesc).toContain('+3F');
    expect(jaNotes).not.toContain('即時回復');
    expect(jaNotes).not.toContain('瞬時に回復');
    expect(enNotes?.toLowerCase()).not.toContain('immediately restores');
    expect(enNotes?.toLowerCase()).not.toContain('instantly restores');
  });

  it('resolves hit, miss (POTESTAS_MISSED), and misfire (POTESTAS_RETARGETED) on +3F impact in JA and EN', () => {
    // 1. 正常着弾: 10Fで requiem を (2,2) へ移動後、20Fで empower(target_unit: requiem) -> 20F座標(2,2)ロック -> 23F正常着弾
    const hitDataset = loadClonedSampleDataset();
    hitDataset.charts.yakuzo_sample.commands = [
      {
        id: 'mv_pre',
        input_f: 10,
        sub_f: 0,
        actor: 'requiem',
        action_id: 'move',
        purpose: 'reposition',
        target_pos: { x: 2, y: 2 },
        depends_on: [],
        tier: 'core',
      },
      {
        id: 'emp_ok',
        input_f: 20,
        sub_f: 0,
        actor: 'chief',
        action_id: 'empower',
        purpose: 'action',
        target_unit: 'requiem',
        depends_on: [],
        tier: 'core',
      },
    ];
    const hitSim = buildTimeline(hitDataset, 'yakuzo_sample');
    const hitEv = hitSim.events.find(
      (ev) => ev.kind === 'effect_hit' && ev.commandId === 'emp_ok'
    );
    expect(hitEv?.kind).toBe('effect_hit');
    if (hitEv?.kind === 'effect_hit') {
      expect(hitEv.castAbsF).toBe(20);
      expect(hitEv.abs_f).toBe(23); // +3F 遅延着弾
      expect(hitEv.lockedPos).toEqual({ x: 2, y: 2 }); // 発動前移動に追従して 20F 時点で座標ロック
      expect(hitEv.intendedTargetUnit).toBe('requiem');
      expect(hitEv.resolvedAllyId).toBe('requiem');
      expect(hitEv.potestasOutcome).toBe('hit');
    }
    const hitLint = lintTimeline(hitSim, 'ja');
    expect(hitLint.some((d) => d.code === 'POTESTAS_MISSED' || d.code === 'POTESTAS_RETARGETED')).toBe(
      false
    );

    // 局長トラックに発動ピン(20F)と遅延着弾ピン(23F)が生成されること
    const lanesJa = buildTimelineLanes(hitSim, 100, undefined, undefined, 'ja');
    const chiefLane = lanesJa.find((l) => l.kind === 'chief');
    expect(chiefLane?.pins.some((p) => p.kind === 'chief' && p.abs_f === 20)).toBe(true);
    expect(chiefLane?.pins.some((p) => p.kind === 'hit_energy' && p.abs_f === 23)).toBe(true);

    // 2. 空振り: 20Fで empower(requiem @ 3,2) 発動 -> 21F (+1F) で空マス (2,2) へ移動 -> 23F空振り (POTESTAS_MISSED)
    const missDataset = loadClonedSampleDataset();
    missDataset.charts.yakuzo_sample.commands = [
      {
        id: 'emp_miss',
        input_f: 20,
        sub_f: 0,
        actor: 'chief',
        action_id: 'empower',
        purpose: 'action',
        target_unit: 'requiem',
        depends_on: [],
        tier: 'core',
      },
      {
        id: 'mv_dodge',
        input_f: 21,
        sub_f: 0,
        actor: 'requiem',
        action_id: 'move',
        purpose: 'reposition',
        target_pos: { x: 2, y: 2 },
        depends_on: [],
        tier: 'core',
      },
    ];
    const missSim = buildTimeline(missDataset, 'yakuzo_sample');
    const missEv = missSim.events.find(
      (ev) => ev.kind === 'effect_hit' && ev.commandId === 'emp_miss'
    );
    expect(missEv?.kind).toBe('effect_hit');
    if (missEv?.kind === 'effect_hit') {
      expect(missEv.abs_f).toBe(23);
      expect(missEv.lockedPos).toEqual({ x: 3, y: 2 });
      expect(missEv.resolvedAllyId).toBeNull();
      expect(missEv.potestasOutcome).toBe('missed');
    }

    const missLintJa = lintTimeline(missSim, 'ja').find((d) => d.code === 'POTESTAS_MISSED');
    const missLintEn = lintTimeline(missSim, 'en').find((d) => d.code === 'POTESTAS_MISSED');
    expect(missLintJa?.severity).toBe('warning');
    expect(missLintJa?.abs_f).toBe(23);
    expect(missLintJa?.message).toContain('空振り');
    expect(missLintEn?.severity).toBe('warning');
    expect(missLintEn?.message.toLowerCase()).toContain('missed');

    const missLogs = buildLogRows(missSim, undefined, undefined, 'ja');
    expect(missLogs.some((r) => r.commandId === 'emp_miss' && r.detailBadge === 'MISS')).toBe(true);

    // 3. 誤爆: 20Fで empower(requiem @ 3,2) 発動 -> 22F (+2F) で falulu とスワップ -> 23Fで falulu へ誤爆 (POTESTAS_RETARGETED)
    const retargetDataset = loadClonedSampleDataset();
    retargetDataset.charts.yakuzo_sample.commands = [
      {
        id: 'emp_misfire',
        input_f: 20,
        sub_f: 0,
        actor: 'chief',
        action_id: 'empower',
        purpose: 'action',
        target_unit: 'requiem',
        depends_on: [],
        tier: 'core',
      },
      {
        id: 'mv_swap_req',
        input_f: 22,
        sub_f: 0,
        actor: 'requiem',
        action_id: 'move',
        purpose: 'reposition',
        target_pos: { x: 4, y: 1 },
        depends_on: [],
        tier: 'core',
      },
      {
        id: 'mv_swap_fal',
        input_f: 22,
        sub_f: 1,
        actor: 'falulu',
        action_id: 'move',
        purpose: 'reposition',
        target_pos: { x: 3, y: 2 },
        depends_on: [],
        tier: 'core',
      },
    ];
    const retargetSim = buildTimeline(retargetDataset, 'yakuzo_sample');
    const retargetEv = retargetSim.events.find(
      (ev) => ev.kind === 'effect_hit' && ev.commandId === 'emp_misfire'
    );
    expect(retargetEv?.kind).toBe('effect_hit');
    if (retargetEv?.kind === 'effect_hit') {
      expect(retargetEv.abs_f).toBe(23);
      expect(retargetEv.lockedPos).toEqual({ x: 3, y: 2 });
      expect(retargetEv.intendedTargetUnit).toBe('requiem');
      expect(retargetEv.resolvedAllyId).toBe('falulu');
      expect(retargetEv.potestasOutcome).toBe('retargeted');
    }

    const retargetLintJa = lintTimeline(retargetSim, 'ja').find(
      (d) => d.code === 'POTESTAS_RETARGETED'
    );
    const retargetLintEn = lintTimeline(retargetSim, 'en').find(
      (d) => d.code === 'POTESTAS_RETARGETED'
    );
    expect(retargetLintJa?.severity).toBe('warning');
    expect(retargetLintJa?.abs_f).toBe(23);
    expect(retargetLintJa?.targetId).toBe('falulu');
    expect(retargetLintJa?.message).toContain('誤爆');
    expect(retargetLintEn?.severity).toBe('warning');
    expect(retargetLintEn?.message.toLowerCase()).toContain('retargeted');

    const retargetLogs = buildLogRows(retargetSim, undefined, undefined, 'ja');
    expect(retargetLogs.some((r) => r.commandId === 'emp_misfire' && r.detailBadge === 'MISFIRE')).toBe(
      true
    );
  });
});

describe('Swap move ordering, lastMovedAllyId, and spatial/battle expression context', () => {
  it('orders 2-unit swap as operator (sub_f) -> displaced ally (sub_f + 1) and applies End-of-the-Road buff to the displaced ally', () => {
    const dataset = loadClonedSampleDataset();
    const stage = dataset.stages.black_abyss_yakuzo!;
    // 「道の果て」相当の刻印：直近移動味方に独立与ダメ +20%
    dataset.crimebrands.end_of_road = makeTestCrimebrand({
      id: 'end_of_road',
      name: { ja: '道の果て', en: 'End of the Road' },
      slots: [1, 2, 3],
      triggers: ['always'],
      scope: 'team',
      modifiers: [
        {
          id: 'cb_end_of_road_dmg',
          label: { ja: '道の果て（直近移動味方与ダメ+20%）', en: 'End of the Road (Last Moved DMG +20%)' },
          source_type: 'crimebrand',
          scope: 'team',
          bucket: 'dmg_up',
          value: 0.2,
          condition: 'caster.id == battle.last_moved_ally_id',
        },
      ],
    });
    // ファルルへ「道の果て」を装備
    dataset.rosters.sample_roster.entries.find((e) => e.convict_id === 'falulu')!.crimebrands = [
      'end_of_road',
    ];

    // 初期配置: requiem=(3,2), falulu=(4,1)
    // ケース1: ファルル (B) を掴んでレクイエム (A) のマス (3,2) へ 50F でスワップ移動
    const swapBtoA = moveUnitOnBoard(
      dataset.charts.yakuzo_sample,
      stage,
      'falulu',
      { x: 3, y: 2 },
      { absF: 50, subF: 0, maxFrame: 2250, dataset }
    );
    expect(swapBtoA.changed).toBe(true);
    expect(swapBtoA.swappedWithUnitId).toBe('requiem');
    const falCmd = swapBtoA.chart.commands.find((c) => c.id === swapBtoA.commandIds[0])!;
    const reqCmd = swapBtoA.chart.commands.find((c) => c.id === swapBtoA.commandIds[1])!;
    expect(falCmd.actor).toBe('falulu');
    expect(falCmd.sub_f).toBe(0);
    expect(reqCmd.actor).toBe('requiem');
    expect(reqCmd.sub_f).toBe(1);

    dataset.charts.yakuzo_sample = swapBtoA.chart;
    const sim1 = buildTimeline(dataset, 'yakuzo_sample');
    const st1 = getStateAt(sim1, 96, 0, { maxPriority: 20 });
    // 押し出されたレクイエム側が直近移動味方になる
    expect(st1.lastMovedAllyId).toBe('requiem');

    const bdReq1 = evaluateDamageBreakdown(st1, dataset.rules, dataset, 'requiem', 'req_ult4', 'boss_yakuzo');
    const bdFal1 = evaluateDamageBreakdown(st1, dataset.rules, dataset, 'falulu', 'fal_ecb', 'boss_yakuzo');
    expect(
      bdReq1.buckets.find((b) => b.bucketId === 'dmg_up')?.entries.find((e) => e.modifierId === 'cb_end_of_road_dmg')?.status
    ).toBe('active');
    expect(
      bdFal1.buckets.find((b) => b.bucketId === 'dmg_up')?.entries.find((e) => e.modifierId === 'cb_end_of_road_dmg')?.status
    ).toBe('inactive_condition');

    // ケース2: 逆にレクイエム (A) を掴んでファルル (B) のマス (4,1) へスワップ移動 -> ファルルにだけ乗る
    const dataset2 = loadClonedSampleDataset();
    dataset2.crimebrands.end_of_road = dataset.crimebrands.end_of_road;
    dataset2.rosters.sample_roster.entries.find((e) => e.convict_id === 'falulu')!.crimebrands = [
      'end_of_road',
    ];
    const swapAtoB = moveUnitOnBoard(
      dataset2.charts.yakuzo_sample,
      stage,
      'requiem',
      { x: 4, y: 1 },
      { absF: 50, subF: 0, maxFrame: 2250, dataset: dataset2 }
    );
    const reqCmd2 = swapAtoB.chart.commands.find((c) => c.id === swapAtoB.commandIds[0])!;
    const falCmd2 = swapAtoB.chart.commands.find((c) => c.id === swapAtoB.commandIds[1])!;
    expect(reqCmd2.actor).toBe('requiem');
    expect(reqCmd2.sub_f).toBe(0);
    expect(falCmd2.actor).toBe('falulu');
    expect(falCmd2.sub_f).toBe(1);

    dataset2.charts.yakuzo_sample = swapAtoB.chart;
    const sim2 = buildTimeline(dataset2, 'yakuzo_sample');
    const st2 = getStateAt(sim2, 96, 0, { maxPriority: 20 });
    expect(st2.lastMovedAllyId).toBe('falulu');

    const bdReq2 = evaluateDamageBreakdown(st2, dataset2.rules, dataset2, 'requiem', 'req_ult4', 'boss_yakuzo');
    const bdFal2 = evaluateDamageBreakdown(st2, dataset2.rules, dataset2, 'falulu', 'fal_ecb', 'boss_yakuzo');
    expect(
      bdReq2.buckets.find((b) => b.bucketId === 'dmg_up')?.entries.find((e) => e.modifierId === 'cb_end_of_road_dmg')?.status
    ).toBe('inactive_condition');
    expect(
      bdFal2.buckets.find((b) => b.bucketId === 'dmg_up')?.entries.find((e) => e.modifierId === 'cb_end_of_road_dmg')?.status
    ).toBe('active');
  });

  it('evaluates spatial helpers (front tile, 3x3, manhattan), team_profession_count, and bearer_unique_profession accurately', () => {
    // 1. expr.ts 単体検証: is_in_front_of / is_within_3x3 / manhattan_dist / is_within_manhattan / chebyshev_dist
    const posEnv = {
      bearer: { pos: { x: 3, y: 2 } },
      frontAlly: { pos: { x: 4, y: 2 } },
      backAlly: { pos: { x: 2, y: 2 } },
      diagAlly: { pos: { x: 4, y: 3 } },
      farEnemy: { pos: { x: 6, y: 2 } },
    };
    expect(evaluateCondition('is_in_front_of(frontAlly.pos, bearer.pos)', posEnv)).toEqual({
      ok: true,
      value: true,
    });
    expect(evaluateCondition('is_in_front_of(backAlly.pos, bearer.pos)', posEnv)).toEqual({
      ok: true,
      value: false,
    });
    expect(evaluateCondition('is_within_3x3(bearer.pos, diagAlly.pos)', posEnv)).toEqual({
      ok: true,
      value: true,
    });
    expect(evaluateCondition('is_within_3x3(bearer.pos, farEnemy.pos)', posEnv)).toEqual({
      ok: true,
      value: false,
    });
    expect(evaluateFormula('manhattan_dist(bearer.pos, diagAlly.pos)', posEnv)).toEqual({
      ok: true,
      value: 2,
    });
    expect(evaluateCondition('is_within_manhattan(bearer.pos, diagAlly.pos, 2)', posEnv)).toEqual({
      ok: true,
      value: true,
    });
    expect(evaluateCondition('is_within_manhattan(bearer.pos, farEnemy.pos, 2)', posEnv)).toEqual({
      ok: true,
      value: false,
    });

    // 2. breakdown.ts 連動検証: 暗潮の灯台（前方1マス）/ 裂界深淵（特化種類数）/ 因を破り果を定める（同特化単独）
    const dataset = loadClonedSampleDataset();
    dataset.crimebrands.dark_beacon = makeTestCrimebrand({
      id: 'dark_beacon',
      name: { ja: '暗潮の灯台', en: 'Dark Beacon' },
      slots: [1],
      triggers: ['always'],
      scope: 'other_allies',
      modifiers: [
        {
          id: 'cb_dark_beacon_front',
          label: '暗潮の灯台（前方1マス与ダメ+15%）',
          scope: 'other_allies',
          bucket: 'dmg_up',
          value: 0.15,
          condition: 'is_in_front_of_bearer',
        },
      ],
    });
    dataset.crimebrands.rift_abyss = makeTestCrimebrand({
      id: 'rift_abyss',
      name: { ja: '裂界深淵', en: 'Rift Abyss' },
      slots: [2],
      triggers: ['always'],
      modifiers: [
        {
          id: 'cb_rift_abyss_prof',
          label: '裂界深淵（特化種類数×5%ATK）',
          scope: 'self',
          bucket: 'atk_pct',
          formula: '0.05 * battle.team_profession_count',
        },
      ],
    });
    dataset.crimebrands.break_cause = makeTestCrimebrand({
      id: 'break_cause',
      name: { ja: '因を破り果を定める', en: 'Break Cause' },
      slots: [3],
      triggers: ['always'],
      modifiers: [
        {
          id: 'cb_break_cause_solo',
          label: '因を破り果を定める（単独特化与ダメ+18%）',
          scope: 'self',
          bucket: 'dmg_up',
          value: 0.18,
          condition: 'bearer_unique_profession',
        },
      ],
    });

    // requiem(arcane) を (4,1), falulu(catalyst) を (3,1) に配置 -> requiem は falulu の前方1マス (3+1, 1)
    dataset.charts.yakuzo_sample.initial_positions = {
      falulu: { x: 3, y: 1 },
      requiem: { x: 4, y: 1 },
    };
    dataset.rosters.sample_roster.entries.find((e) => e.convict_id === 'falulu')!.crimebrands = [
      'dark_beacon',
    ];
    dataset.rosters.sample_roster.entries.find((e) => e.convict_id === 'requiem')!.crimebrands = [
      'rift_abyss',
      'break_cause',
    ];

    const sim = buildTimeline(dataset, 'yakuzo_sample', 'ja', { skipResourceFizzle: true });
    const snap = getStateAt(sim, 96, 0, { maxPriority: 20 });
    expect(snap.teamProfessionCount).toBe(2); // arcane + catalyst

    const bd = evaluateDamageBreakdown(snap, dataset.rules, dataset, 'requiem', 'req_ult4', 'boss_yakuzo');
    const dmgEntries = bd.buckets.find((b) => b.bucketId === 'dmg_up')?.entries ?? [];
    const atkEntries = bd.buckets.find((b) => b.bucketId === 'atk_pct')?.entries ?? [];
    expect(dmgEntries.find((e) => e.modifierId === 'cb_dark_beacon_front')?.status).toBe('active');
    expect(dmgEntries.find((e) => e.modifierId === 'cb_break_cause_solo')?.status).toBe('active');
    expect(atkEntries.find((e) => e.modifierId === 'cb_rift_abyss_prof')?.rawValue).toBeCloseTo(0.1, 6); // 2 * 0.05

    // falulu の特化を arcane に変更し、位置を (3,2) にずらすと:
    // 前方マス不成立・特化種類数1・単独特化不成立になること
    dataset.convicts.falulu!.tendency = 'arcane';
    dataset.charts.yakuzo_sample.initial_positions.falulu = { x: 3, y: 2 };
    const sim2 = buildTimeline(dataset, 'yakuzo_sample');
    const snap2 = getStateAt(sim2, 96, 0, { maxPriority: 20 });
    expect(snap2.teamProfessionCount).toBe(1);
    const bd2 = evaluateDamageBreakdown(snap2, dataset.rules, dataset, 'requiem', 'req_ult4', 'boss_yakuzo');
    const dmgEntries2 = bd2.buckets.find((b) => b.bucketId === 'dmg_up')?.entries ?? [];
    const atkEntries2 = bd2.buckets.find((b) => b.bucketId === 'atk_pct')?.entries ?? [];
    expect(dmgEntries2.find((e) => e.modifierId === 'cb_dark_beacon_front')?.status).toBe('inactive_condition');
    expect(dmgEntries2.find((e) => e.modifierId === 'cb_break_cause_solo')?.status).toBe('inactive_condition');
    expect(atkEntries2.find((e) => e.modifierId === 'cb_rift_abyss_prof')?.rawValue).toBeCloseTo(0.05, 6);
  });
});

describe('Event-triggered crimebrands (timeline, state, causal graph, safety, and finder)', () => {
  it('handles Tuning: Zero (on_potestas +1F delay & 150F CT) even when Empower misses on impact', () => {
    const dataset = loadClonedSampleDataset();
    dataset.crimebrands.tuning_zero_trig = makeTestCrimebrand({
      id: 'tuning_zero_trig',
      name: { ja: '調律・ゼロ', en: 'Tuning: Zero' },
      slots: [1],
      triggers: [
        {
          event: 'on_potestas',
          delay_f: 1,
          cooldown_f: 150,
          max_stacks: 1,
          refresh_on_add: true,
          target_scope: 'self',
          modifiers: [],
          energy_gain: 3,
        },
      ],
    });
    dataset.rosters.sample_roster.entries.find((e) => e.convict_id === 'requiem')!.crimebrands = [
      'tuning_zero_trig',
    ];

    dataset.charts.yakuzo_sample.commands = [
      // 30F 発動 -> 31F に移動して能力付与自体は空振りするが、調律・ゼロは権能発動 30F 起点で 31F (+1F) に発火！
      {
        id: 'emp_1',
        input_f: 30,
        sub_f: 0,
        actor: 'chief',
        action_id: 'empower',
        purpose: 'action',
        target_unit: 'requiem',
        depends_on: [],
        tier: 'core',
      },
      {
        id: 'mv_31',
        input_f: 31,
        sub_f: 0,
        actor: 'requiem',
        action_id: 'move',
        purpose: 'reposition',
        target_pos: { x: 2, y: 2 },
        depends_on: [],
        tier: 'core',
      },
      // 100F 発動 (経過 70F < CT 150F) -> CT 中のため無視
      {
        id: 'emp_2',
        input_f: 100,
        sub_f: 0,
        actor: 'chief',
        action_id: 'empower',
        purpose: 'action',
        target_unit: 'requiem',
        depends_on: [],
        tier: 'core',
      },
      // 180F 発動 (経過 150F >= CT 150F) -> 181F (+1F) に再発火！
      {
        id: 'emp_3',
        input_f: 180,
        sub_f: 0,
        actor: 'chief',
        action_id: 'empower',
        purpose: 'action',
        target_unit: 'requiem',
        depends_on: [],
        tier: 'core',
      },
    ];

    const sim = buildTimeline(dataset, 'yakuzo_sample', 'ja', { skipResourceFizzle: true });
    const enEvents = sim.events.filter(
      (ev): ev is Extract<typeof ev, { kind: 'energy_gain' }> =>
        ev.kind === 'energy_gain' && ev.crimebrandId === 'tuning_zero_trig'
    );
    expect(enEvents).toHaveLength(2);
    expect(enEvents[0]?.abs_f).toBe(31);
    expect(enEvents[0]?.amount).toBe(3);
    expect(enEvents[0]?.targetUnitIds).toEqual(['requiem']);
    expect(enEvents[1]?.abs_f).toBe(181);
    expect(enEvents[1]?.amount).toBe(3);

    // potestasCastCount は 3 回として追跡されること
    const st200 = getStateAt(sim, 200);
    expect(st200.potestasCastCount).toBe(3);
  });

  it('handles Shepherd (on_potestas 75F enemies_all unique_in_team), expiration near-miss, and City of Sins stacking up to 8', () => {
    const dataset = loadClonedSampleDataset();
    dataset.crimebrands.shepherd = makeTestCrimebrand({
      id: 'shepherd',
      name: { ja: '牧者', en: 'Shepherd' },
      slots: [1, 2, 3],
      unique_in_team: true,
      triggers: [
        {
          event: 'on_potestas',
          delay_f: 0,
          cooldown_f: 0,
          duration_f: 75,
          max_stacks: 1,
          refresh_on_add: true,
          target_scope: 'enemies_all',
          modifiers: [
            {
              id: 'cb_shepherd_vuln',
              label: { ja: '牧者（敵全体被ダメ+12%）', en: 'Shepherd (All Enemies DMG Taken +12%)' },
              source_type: 'crimebrand',
              scope: 'all_enemies',
              bucket: 'dmg_taken_up',
              value: 0.12,
            },
          ],
        },
      ],
    });
    // 編成内2人とも牧者を装着（unique_in_team で二重加算しないことを検証）
    dataset.rosters.sample_roster.entries.find((e) => e.convict_id === 'requiem')!.crimebrands = [
      'shepherd',
    ];
    dataset.rosters.sample_roster.entries.find((e) => e.convict_id === 'falulu')!.crimebrands = [
      'shepherd',
    ];

    // 20F に権能発動 -> 20F..94F の 75F 間有効、95F で期限切れ！
    // yakuzo_sample の 94F (fal_ecb seq2) には乗り、96F (req_ult4) では 1F 前に切れている！
    dataset.charts.yakuzo_sample.commands.unshift({
      id: 'cmd_emp_20',
      input_f: 20,
      sub_f: 0,
      actor: 'chief',
      action_id: 'empower',
      purpose: 'action',
      target_unit: 'requiem',
      depends_on: [],
      tier: 'core',
    });

    const sim = buildTimeline(dataset, 'yakuzo_sample', 'ja', { skipResourceFizzle: true });

    // 94F (有効最終F): 牧者 +12% が 1 回分のみ適用（二重加算なし）
    const st94 = getStateAt(sim, 94, 0, { maxPriority: 20 });
    const bd94 = evaluateDamageBreakdown(st94, dataset.rules, dataset, 'falulu', 'fal_ecb', 'boss_yakuzo', {
      seq: 2,
    });
    const shepherd94 = bd94.buckets
      .find((b) => b.bucketId === 'dmg_taken_up')
      ?.entries.filter((e) => e.modifierId === 'cb_shepherd_vuln');
    expect(shepherd94).toHaveLength(1);
    expect(shepherd94?.[0]?.status).toBe('active');
    expect(shepherd94?.[0]?.rawValue).toBeCloseTo(0.12, 6);
    expect(shepherd94?.[0]?.dependencies?.[0]?.commandId).toBe('cmd_emp_20');

    // 96F (95F に期限切れ -> 1F 早く切れた！): 牧者は非適用＆因果グラフで expired_before_hit ニアミス検出
    const st96 = getStateAt(sim, 96, 0, { maxPriority: 20 });
    const bd96 = evaluateDamageBreakdown(st96, dataset.rules, dataset, 'requiem', 'req_ult4', 'boss_yakuzo');
    const shepherd96 = bd96.buckets
      .find((b) => b.bucketId === 'dmg_taken_up')
      ?.entries.filter((e) => e.modifierId === 'cb_shepherd_vuln');
    expect(shepherd96).toHaveLength(0);

    const causal96 = buildBreakdownCausalTimeline(sim, dataset.rules, dataset, bd96);
    const expiredNm = causal96.nearMissDependencies.find((n) => n.timing === 'expired_before_hit');
    expect(expiredNm).toBeDefined();
    expect(expiredNm?.effectAbsF).toBe(95);
    expect(expiredNm?.deltaF).toBe(1);
    expect(expiredNm?.commandId).toBe('cmd_emp_20');

    // 存在しない都市相当: on_potestas 永続 max_stacks: 8（10回撃っても8スタック上限）
    const cityDataset = loadClonedSampleDataset();
    cityDataset.crimebrands.city_of_sins = makeTestCrimebrand({
      id: 'city_of_sins',
      name: { ja: '存在しない都市', en: 'City of Nonexistence' },
      slots: [1, 2, 3],
      triggers: [
        {
          event: 'on_potestas',
          delay_f: 0,
          cooldown_f: 0,
          duration_f: null,
          max_stacks: 8,
          refresh_on_add: true,
          target_scope: 'team',
          modifiers: [
            {
              id: 'cb_city_atk',
              label: '存在しない都市（権能ごとATK+2%）',
              source_type: 'crimebrand',
              scope: 'team',
              bucket: 'atk_pct',
              value: 0.02,
            },
          ],
        },
      ],
    });
    cityDataset.rosters.sample_roster.entries.find((e) => e.convict_id === 'falulu')!.crimebrands = [
      'city_of_sins',
    ];
    for (let i = 0; i < 10; i += 1) {
      cityDataset.charts.yakuzo_sample.commands.push({
        id: `emp_stack_${i}`,
        input_f: 5 + i * 5,
        sub_f: 0,
        actor: 'chief',
        action_id: 'empower',
        purpose: 'action',
        target_unit: 'requiem',
        depends_on: [],
        tier: 'core',
      });
    }
    const citySim = buildTimeline(cityDataset, 'yakuzo_sample', 'ja', { skipResourceFizzle: true });
    const stCity = getStateAt(citySim, 96, 0, { maxPriority: 20 });
    const cityBuff = stCity.allies.requiem?.activeBuffs.find((b) => b.modifier.id === 'cb_city_atk');
    expect(cityBuff?.stacks).toBe(8);
    const bdCity = evaluateDamageBreakdown(
      stCity,
      cityDataset.rules,
      cityDataset,
      'requiem',
      'req_ult4',
      'boss_yakuzo'
    );
    const cityEntry = bdCity.buckets
      .find((b) => b.bucketId === 'atk_pct')
      ?.entries.find((e) => e.modifierId === 'cb_city_atk');
    expect(cityEntry?.rawValue).toBeCloseTo(0.16, 6); // 8 * 0.02
  });

  it('handles Afterglow (on_ult other_allies_3x3 + CT) and Early Demise (on_core_break trigger_target 225F)', () => {
    const dataset = loadClonedSampleDataset();
    dataset.crimebrands.afterglow = makeTestCrimebrand({
      id: 'afterglow',
      name: { ja: '残照', en: 'Afterglow' },
      slots: [1, 2],
      triggers: [
        {
          event: 'on_ult',
          delay_f: 0,
          cooldown_f: 300,
          duration_f: 180,
          max_stacks: 1,
          refresh_on_add: true,
          target_scope: 'other_allies_3x3',
          modifiers: [
            {
              id: 'cb_afterglow_atk',
              label: '残照（周囲3×3味方ATK+10%）',
              source_type: 'crimebrand',
              scope: 'other_allies',
              bucket: 'atk_pct',
              value: 0.1,
            },
          ],
        },
      ],
    });
    dataset.crimebrands.early_demise = makeTestCrimebrand({
      id: 'early_demise',
      name: { ja: '心の早世', en: 'Early Demise' },
      slots: [3],
      triggers: [
        {
          event: 'on_core_break',
          delay_f: 0,
          cooldown_f: 0,
          duration_f: 225,
          max_stacks: 1,
          refresh_on_add: true,
          target_scope: 'trigger_target',
          modifiers: [
            {
              id: 'cb_early_demise_vuln',
              label: '心の早世（破核敵被ダメ+20%）',
              source_type: 'crimebrand',
              scope: 'enemy',
              bucket: 'dmg_taken_up',
              value: 0.2,
            },
          ],
        },
      ],
    });

    // falulu(4,1) に残照＋心の早世を装備。requiem(3,2) は 3x3 範囲内（dx=1, dy=1）
    dataset.rosters.sample_roster.entries.find((e) => e.convict_id === 'falulu')!.crimebrands = [
      'afterglow',
      'early_demise',
    ];

    const simIn = buildTimeline(dataset, 'yakuzo_sample', 'ja', { skipResourceFizzle: true });
    // 30F で falulu が fal_ult 発動 -> 30F..209F の間 requiem(3x3内) に残照 +10% 付与、falulu 自身には付かない
    const st96 = getStateAt(simIn, 96, 0, { maxPriority: 20 });
    expect(st96.ultCastCountByUnit.falulu).toBe(1);
    expect(st96.allies.requiem?.activeBuffs.some((b) => b.modifier.id === 'cb_afterglow_atk')).toBe(true);
    expect(st96.allies.falulu?.activeBuffs.some((b) => b.modifier.id === 'cb_afterglow_atk')).toBe(false);

    // 94F で falulu が boss_yakuzo を破核 -> 94F(pri 40) に心の早世 +20% 付与 -> 94F(pri<=20)には乗らず 96F から乗る
    const st94Pre = getStateAt(simIn, 94, 0, { maxPriority: 20 });
    expect(st94Pre.enemies.boss_yakuzo?.debuffs.some((d) => d.modifier.id === 'cb_early_demise_vuln')).toBe(
      false
    );
    expect(st96.enemies.boss_yakuzo?.debuffs.some((d) => d.modifier.id === 'cb_early_demise_vuln')).toBe(
      true
    );
    // 破核していない mob_1 には乗らない
    expect(st96.enemies.mob_1?.debuffs.some((d) => d.modifier.id === 'cb_early_demise_vuln')).toBe(false);
    // 94 + 225 = 319F で期限切れ
    const st319 = getStateAt(simIn, 319);
    expect(st319.enemies.boss_yakuzo?.debuffs.some((d) => d.modifier.id === 'cb_early_demise_vuln')).toBe(
      false
    );

    // requiem を 3x3 範囲外 (1,4) へ動かすと残照が付かないこと
    const datasetOut = loadClonedSampleDataset();
    datasetOut.crimebrands.afterglow = dataset.crimebrands.afterglow;
    datasetOut.rosters.sample_roster.entries.find((e) => e.convict_id === 'falulu')!.crimebrands = [
      'afterglow',
    ];
    datasetOut.charts.yakuzo_sample.initial_positions.requiem = { x: 1, y: 4 };
    const simOut = buildTimeline(datasetOut, 'yakuzo_sample');
    const stOut96 = getStateAt(simOut, 96);
    expect(stOut96.allies.requiem?.activeBuffs.some((b) => b.modifier.id === 'cb_afterglow_atk')).toBe(
      false
    );

    // safety_guard が構造化トリガー内の未定義バケットを確実に棄却すること
    const badDataset = loadClonedSampleDataset();
    badDataset.crimebrands.bad_trig = makeTestCrimebrand({
      id: 'bad_trig',
      triggers: [
        {
          event: 'on_potestas',
          delay_f: 0,
          cooldown_f: 0,
          max_stacks: 1,
          refresh_on_add: true,
          target_scope: 'self',
          modifiers: [
            {
              id: 'bad_mod',
              label: 'Bad Mod',
              scope: 'self',
              bucket: 'nonexistent_bucket',
              value: 0.1,
            },
          ],
        },
      ],
    });
    const issues = validateDatasetIntegrity(badDataset, {}, 'en');
    expect(issues.some((i) => i.code === 'MISSING_REFERENCE' && i.path.includes('bad_trig'))).toBe(
      true
    );
  });

  it('handles on_move and on_enemy_defeat triggers along with defeatedEnemyCount tracking', () => {
    const dataset = loadClonedSampleDataset();
    dataset.crimebrands.path_to_death = makeTestCrimebrand({
      id: 'path_to_death',
      name: { ja: '死への道', en: 'Path to Death' },
      slots: [1, 2],
      triggers: [
        {
          event: 'on_enemy_defeat',
          delay_f: 0,
          cooldown_f: 0,
          duration_f: null,
          max_stacks: 10,
          refresh_on_add: true,
          target_scope: 'self',
          modifiers: [
            {
              id: 'cb_path_death_atk',
              label: '死への道（撃破ごとATK+3%）',
              source_type: 'crimebrand',
              scope: 'self',
              bucket: 'atk_pct',
              value: 0.03,
            },
          ],
        },
      ],
    });
    dataset.crimebrands.swift_step = makeTestCrimebrand({
      id: 'swift_step',
      name: { ja: '疾歩', en: 'Swift Step' },
      slots: [3],
      triggers: [
        {
          event: 'on_move',
          delay_f: 0,
          cooldown_f: 0,
          duration_f: 60,
          max_stacks: 1,
          refresh_on_add: true,
          target_scope: 'self',
          modifiers: [
            {
              id: 'cb_swift_step_dmg',
              label: '疾歩（移動後4秒与ダメ+15%）',
              source_type: 'crimebrand',
              scope: 'self',
              bucket: 'dmg_up',
              value: 0.15,
            },
          ],
        },
      ],
    });
    const wavesRoster = dataset.rosters[dataset.charts.waves_sample.roster_id]!;
    wavesRoster.entries.find((e) => e.convict_id === 'requiem')!.crimebrands = [
      'path_to_death',
      'swift_step',
    ];

    // waves_sample では 24F(w1_scout_a), 35F(w1_scout_b), 110F(w2_elite) の 3 体が 354F 着弾前に撃破される
    dataset.charts.waves_sample.commands.push({
      id: 'wcmd_move_320',
      input_f: 320,
      sub_f: 0,
      actor: 'requiem',
      action_id: 'move',
      purpose: 'reposition',
      target_pos: { x: 4, y: 2 },
      depends_on: [],
      tier: 'core',
    });

    const sim = buildTimeline(dataset, 'waves_sample');
    const st354 = getStateAt(sim, 354, 0, { maxPriority: 20 });
    expect(st354.defeatedEnemyCount).toBe(3);

    const deathBuff = st354.allies.requiem?.activeBuffs.find(
      (b) => b.modifier.id === 'cb_path_death_atk'
    );
    expect(deathBuff?.stacks).toBe(3);

    const stepBuff = st354.allies.requiem?.activeBuffs.find(
      (b) => b.modifier.id === 'cb_swift_step_dmg'
    );
    expect(stepBuff?.stacks).toBe(1);
    expect(stepBuff?.expiresAtF).toBe(380); // 320 + 60

    // 380F では疾歩は期限切れ、死への道は永続維持（かつ w3_boss 撃破 365F により 4 スタック）
    const st380 = getStateAt(sim, 380);
    expect(st380.defeatedEnemyCount).toBe(4);
    expect(st380.allies.requiem?.activeBuffs.some((b) => b.modifier.id === 'cb_swift_step_dmg')).toBe(
      false
    );
    expect(
      st380.allies.requiem?.activeBuffs.find((b) => b.modifier.id === 'cb_path_death_atk')?.stacks
    ).toBe(4);
  });

  it('connects event-triggered crimebrands into findOptimalCrimebrands accurately based on chart timing', () => {
    const dataset = loadClonedSampleDataset();
    dataset.crimebrands = {
      // 権能発動から 75F 間、全敵被ダメ +25%（チャートに権能が噛み合う時だけ最強）
      shepherd_strong: makeTestCrimebrand({
        id: 'shepherd_strong',
        name: { ja: '牧者(検証)', en: 'Shepherd (Test)' },
        slots: [1, 2, 3],
        unique_in_team: true,
        triggers: [
          {
            event: 'on_potestas',
            delay_f: 0,
            cooldown_f: 0,
            duration_f: 75,
            max_stacks: 1,
            refresh_on_add: true,
            target_scope: 'enemies_all',
            modifiers: [
              {
                id: 'cb_shep_test_vuln',
                label: '牧者（被ダメ+25%）',
                source_type: 'crimebrand',
                scope: 'all_enemies',
                bucket: 'dmg_taken_up',
                value: 0.25,
              },
            ],
          },
        ],
      }),
      // 破核時に破核敵へ被ダメ +35%（falulu が 94F で破核するため requiem の 96F/101F へ直撃）
      early_demise_strong: makeTestCrimebrand({
        id: 'early_demise_strong',
        name: { ja: '心の早世(検証)', en: 'Early Demise (Test)' },
        slots: [1, 2, 3],
        triggers: [
          {
            event: 'on_core_break',
            delay_f: 0,
            cooldown_f: 0,
            duration_f: 225,
            max_stacks: 1,
            refresh_on_add: true,
            target_scope: 'trigger_target',
            modifiers: [
              {
                id: 'cb_ed_test_vuln',
                label: '心の早世（破核敵被ダメ+35%）',
                source_type: 'crimebrand',
                scope: 'enemy',
                bucket: 'dmg_taken_up',
                value: 0.35,
              },
            ],
          },
        ],
      }),
      // 常駐チーム ATK +10%
      steady_support: makeTestCrimebrand({
        id: 'steady_support',
        name: { ja: '常駐支援', en: 'Steady Support' },
        slots: [1, 2, 3],
        triggers: ['always'],
        scope: 'team',
        modifiers: [
          {
            id: 'cb_steady_atk',
            label: '常駐ATK+10%',
            source_type: 'crimebrand',
            scope: 'team',
            bucket: 'atk_pct',
            value: 0.1,
          },
        ],
      }),
      // 調律・ゼロ（エネルギーのみ） -> utilityReferences へ自動抽出
      tuning_zero_util: makeTestCrimebrand({
        id: 'tuning_zero_util',
        name: { ja: '調律・ゼロ', en: 'Tuning: Zero' },
        slots: [1],
        triggers: [
          {
            event: 'on_potestas',
            delay_f: 1,
            cooldown_f: 150,
            max_stacks: 1,
            refresh_on_add: true,
            target_scope: 'self',
            modifiers: [],
            energy_gain: 3,
          },
        ],
      }),
    };

    // 1. 権能なしチャートで falulu の刻印を target_ally = requiem (96F 単発) 評価:
    //    falulu は 94F で破核するため early_demise_strong (+35% dmg_taken_up) が 1 位、
    //    steady_support (+10% atk_pct) が 2 位、権能未発動の shepherd_strong は +0% となる
    const noPotRes = findOptimalCrimebrands({
      dataset,
      roster: dataset.rosters.sample_roster!,
      chart: dataset.charts.yakuzo_sample!,
      skipResourceFizzle: true,
      locale: 'ja',
      unitId: 'falulu',
      mode: 'single_hit',
      evaluationScope: 'target_ally',
      targetAllyId: 'requiem',
      hitTarget: {
        enemyId: 'boss_yakuzo',
        absF: 96,
        subF: 0,
        casterId: 'requiem',
        actionId: 'req_ult4',
        maxPriority: 20,
      },
    });
    expect(noPotRes.rankings[0]?.crimebrandIds).toEqual(['early_demise_strong']);
    expect(noPotRes.rankings[1]?.crimebrandIds).toEqual(['steady_support']);
    const shepNoPot = noPotRes.rankings.find(
      (r) => r.crimebrandIds.length === 1 && r.crimebrandIds[0] === 'shepherd_strong'
    );
    expect(shepNoPot?.deltaScore).toBe(0);
    expect(noPotRes.utilityReferences.some((u) => u.crimebrandId === 'tuning_zero_util')).toBe(true);

    // 2. 80F に局長権能を追加すると shepherd_strong (80F..154F 有効) が 96F に噛み合い、steady_support を抜いて上位へ浮上する
    const withPotChart = {
      ...dataset.charts.yakuzo_sample!,
      commands: [
        ...dataset.charts.yakuzo_sample!.commands,
        {
          id: 'cmd_emp_80',
          input_f: 80,
          sub_f: 0,
          actor: 'chief',
          action_id: 'empower',
          purpose: 'action' as const,
          target_unit: 'requiem',
          depends_on: [],
          tier: 'core' as const,
        },
      ],
    };
    const withPotRes = findOptimalCrimebrands({
      dataset,
      roster: dataset.rosters.sample_roster!,
      chart: withPotChart,
      skipResourceFizzle: true,
      locale: 'ja',
      unitId: 'falulu',
      mode: 'single_hit',
      evaluationScope: 'target_ally',
      targetAllyId: 'requiem',
      hitTarget: {
        enemyId: 'boss_yakuzo',
        absF: 96,
        subF: 0,
        casterId: 'requiem',
        actionId: 'req_ult4',
        maxPriority: 20,
      },
    });
    // early_demise (+35% on 1.144 -> +30.59%) > shepherd (+25% on 1.144 -> +21.85%) > steady (+10%)
    expect(withPotRes.rankings[0]?.crimebrandIds).toEqual(['early_demise_strong']);
    expect(withPotRes.rankings[1]?.crimebrandIds).toEqual(['shepherd_strong']);
    expect(withPotRes.rankings[1]?.deltaPct).toBeCloseTo((0.25 / 1.144) * 100, 1);
    expect(withPotRes.rankings[2]?.crimebrandIds).toEqual(['steady_support']);
  });
});

describe('All 8 Global Chief Potestas catalog, Dark Sound core break, Overlimit stacking, and non-misfire guarantees', () => {
  const EXPECTED_POTESTAS: ReadonlyArray<{ id: string; ja: string; en: string }> = [
    { id: 'empower', ja: '能力付与', en: 'Empower' },
    { id: 'last_stand', ja: '背水の陣', en: 'Last Stand' },
    { id: 'overlimit', ja: '限界突破', en: 'Overlimit' },
    { id: 'dark_sound', ja: '残響', en: 'Dark Sound' },
    { id: 'heal', ja: '回復', en: 'Heal' },
    { id: 'ignite', ja: '起爆', en: 'Ignite' },
    { id: 'link', ja: 'リンク', en: 'Link' },
    { id: 'shield', ja: '庇護', en: 'Shield' },
  ];

  it('locks all 8 official Chief Potestas with exact JA/EN names, zero legacy wording, and correct targeting modes', () => {
    const dataset = loadClonedSampleDataset();
    const ids = Object.keys(dataset.chiefPotestas);
    expect(ids).toHaveLength(8);
    expect(ids).toEqual(EXPECTED_POTESTAS.map((p) => p.id));

    for (const expected of EXPECTED_POTESTAS) {
      const pot = dataset.chiefPotestas[expected.id];
      expect(pot).toBeDefined();
      expect(pot?.name).toEqual({ ja: expected.ja, en: expected.en });
      const rawJson = JSON.stringify(pot);
      expect(rawJson).not.toContain('賦与');
    }

    // 能力付与: 消費1・エネ+10・+3F座標ロック
    const empower = dataset.chiefPotestas.empower!;
    expect(empower.energy_cost).toBe(1);
    const empowerEff = empower.action.events[0]?.effects[0];
    expect(empowerEff?.type === 'energy' && empowerEff.amount).toBe(10);

    // ターゲット種別整合（味方単体 / 味方3x3 / 敵1マス・十字 / 即時全体）
    expect(inspectActionTargeting(dataset, 'chief', 'empower')).toMatchObject({
      targetMode: 'ally_tile',
      isAllyTargeted: true,
      requiresTile: true,
    });
    expect(inspectActionTargeting(dataset, 'chief', 'heal')).toMatchObject({
      targetMode: 'ally_tile',
      isAllyTargeted: true,
      requiresTile: true,
    });
    expect(inspectActionTargeting(dataset, 'chief', 'link')).toMatchObject({
      targetMode: 'ally_tile',
      isAllyTargeted: true,
      requiresTile: true,
    });
    expect(inspectActionTargeting(dataset, 'chief', 'shield')).toMatchObject({
      targetMode: 'area_tile',
      requiresTile: true,
      previewArea: 'grid_3x3',
    });
    expect(inspectActionTargeting(dataset, 'chief', 'dark_sound')).toMatchObject({
      targetMode: 'enemy_tile',
      requiresTile: true,
      previewArea: 'tile',
    });
    expect(inspectActionTargeting(dataset, 'chief', 'ignite')).toMatchObject({
      targetMode: 'area_tile',
      requiresTile: true,
      previewArea: 'cross',
    });
    expect(inspectActionTargeting(dataset, 'chief', 'last_stand')).toMatchObject({
      targetMode: 'instant',
      requiresTile: false,
      previewArea: 'global',
    });
    expect(inspectActionTargeting(dataset, 'chief', 'overlimit')).toMatchObject({
      targetMode: 'instant',
      requiresTile: false,
      previewArea: 'global',
    });
  });

  it('applies Overlimit Deep Mania ATK buff (3 stacks = +12% default, caps at 10 stacks = +40%, 90F duration) in breakdown and timeline', () => {
    const dataset = loadClonedSampleDataset();
    // 1回目(30F): 3層 (+12%), 2回目(50F): 6層 (+24%), 3回目(70F): 9層 (+36%), 4回目(90F): 10層上限 (+40%, 180F失効)
    dataset.charts.yakuzo_sample.commands = [
      {
        id: 'ov_1',
        input_f: 30,
        sub_f: 0,
        actor: 'chief',
        action_id: 'overlimit',
        purpose: 'action',
        depends_on: [],
        tier: 'core',
      },
      {
        id: 'ov_2',
        input_f: 50,
        sub_f: 0,
        actor: 'chief',
        action_id: 'overlimit',
        purpose: 'action',
        depends_on: [],
        tier: 'core',
      },
      {
        id: 'ov_3',
        input_f: 70,
        sub_f: 0,
        actor: 'chief',
        action_id: 'overlimit',
        purpose: 'action',
        depends_on: [],
        tier: 'core',
      },
      {
        id: 'ov_4',
        input_f: 90,
        sub_f: 0,
        actor: 'chief',
        action_id: 'overlimit',
        purpose: 'action',
        depends_on: [],
        tier: 'core',
      },
    ];

    const sim = buildTimeline(dataset, 'yakuzo_sample', 'ja', { skipResourceFizzle: true });

    // 1回発動後 (35F): 3層 -> ATK +12%
    const st35 = getStateAt(sim, 35);
    expect(
      st35.allies.requiem?.activeBuffs.find((b) => b.modifier.id === 'chief_overlimit_atk')?.stacks
    ).toBe(3);
    const bd35 = evaluateDamageBreakdown(st35, dataset.rules, dataset, 'requiem', 'req_ult4', 'boss_yakuzo');
    const atk35 = bd35.buckets.find((b) => b.bucketId === 'atk_pct');
    expect(atk35?.effectiveValue).toBeCloseTo(1.12, 6);

    // 4回発動後 (95F): 最大 10 層上限 -> ATK +40%
    const st95 = getStateAt(sim, 95);
    expect(
      st95.allies.requiem?.activeBuffs.find((b) => b.modifier.id === 'chief_overlimit_atk')?.stacks
    ).toBe(10);
    const bd95 = evaluateDamageBreakdown(st95, dataset.rules, dataset, 'requiem', 'req_ult4', 'boss_yakuzo');
    const atk95 = bd95.buckets.find((b) => b.bucketId === 'atk_pct');
    expect(atk95?.effectiveValue).toBeCloseTo(1.4, 6);

    // 90 + 90 = 180F で期限切れ
    const st180 = getStateAt(sim, 180);
    expect(
      st180.allies.requiem?.activeBuffs.some((b) => b.modifier.id === 'chief_overlimit_atk')
    ).toBe(false);

    // 局長レーンにバフ帯が表示され、POTESTAS_MISSED / POTESTAS_RETARGETED が誤爆しないこと
    const lanes = buildTimelineLanes(sim, 200, undefined, undefined, 'ja');
    const chiefLane = lanes.find((l) => l.kind === 'chief');
    expect(chiefLane?.bands.length).toBeGreaterThanOrEqual(1);
    const lint = lintTimeline(sim, 'ja');
    expect(lint.some((d) => d.code === 'POTESTAS_MISSED' || d.code === 'POTESTAS_RETARGETED')).toBe(
      false
    );
  });

  it('triggers Core Break via Dark Sound (1 core dmg) and never misfires Empower tile-lock lint on other potestas', () => {
    const dataset = loadClonedSampleDataset();
    // boss_yakuzo は 90F で 4コア露出。90F/92F/94F/96F に残響4発を撃ち込んでコア破壊を発生させ、他権能も併走検証する
    dataset.charts.yakuzo_sample.commands = [
      {
        id: 'ds_1',
        input_f: 90,
        sub_f: 0,
        actor: 'chief',
        action_id: 'dark_sound',
        purpose: 'action',
        target_pos: { x: 5, y: 2 },
        depends_on: [],
        tier: 'core',
      },
      {
        id: 'ds_2',
        input_f: 92,
        sub_f: 0,
        actor: 'chief',
        action_id: 'dark_sound',
        purpose: 'action',
        target_pos: { x: 5, y: 2 },
        depends_on: [],
        tier: 'core',
      },
      {
        id: 'ds_3',
        input_f: 94,
        sub_f: 0,
        actor: 'chief',
        action_id: 'dark_sound',
        purpose: 'action',
        target_pos: { x: 5, y: 2 },
        depends_on: [],
        tier: 'core',
      },
      {
        id: 'ds_4',
        input_f: 96,
        sub_f: 0,
        actor: 'chief',
        action_id: 'dark_sound',
        purpose: 'action',
        target_pos: { x: 5, y: 2 },
        depends_on: [],
        tier: 'core',
      },
      {
        id: 'ign_1',
        input_f: 100,
        sub_f: 0,
        actor: 'chief',
        action_id: 'ignite',
        purpose: 'action',
        target_pos: { x: 5, y: 2 },
        depends_on: [],
        tier: 'core',
      },
      {
        id: 'heal_1',
        input_f: 110,
        sub_f: 0,
        actor: 'chief',
        action_id: 'heal',
        purpose: 'action',
        target_unit: 'requiem',
        depends_on: [],
        tier: 'core',
      },
      {
        id: 'link_1',
        input_f: 120,
        sub_f: 0,
        actor: 'chief',
        action_id: 'link',
        purpose: 'action',
        target_unit: 'requiem',
        depends_on: [],
        tier: 'core',
      },
      {
        id: 'shield_1',
        input_f: 130,
        sub_f: 0,
        actor: 'chief',
        action_id: 'shield',
        purpose: 'action',
        target_pos: { x: 3, y: 2 },
        depends_on: [],
        tier: 'core',
      },
    ];

    const sim = buildTimeline(dataset, 'yakuzo_sample', 'ja', { skipResourceFizzle: true });
    expect(getStateAt(sim, 90).enemies.boss_yakuzo?.currentCores).toBe(3);
    expect(getStateAt(sim, 96).enemies.boss_yakuzo?.coreState).toBe('broken');
    expect(getStateAt(sim, 103).enemies.boss_yakuzo?.marks.stun_mark?.stacks).toBe(1);
    expect(
      getStateAt(sim, 125).allies.requiem?.activeBuffs.some(
        (b) => b.modifier.id === 'chief_link_share'
      )
    ).toBe(true);
    expect(getStateAt(sim, 135).fields.some((f) => f.fieldId === 'chief_shield_zone')).toBe(true);

    // 補助権能（heal / link / shield）が DamageBreakdown へ 0% のノイズ行を混入させないこと
    const bd135 = evaluateDamageBreakdown(
      getStateAt(sim, 135),
      dataset.rules,
      dataset,
      'requiem',
      'req_ult4',
      'boss_yakuzo'
    );
    expect(
      bd135.buckets.some((b) =>
        b.entries.some(
          (e) => e.modifierId === 'chief_link_share' || e.modifierId === 'chief_heal_restore'
        )
      )
    ).toBe(false);

    // Empower 以外の全権能で POTESTAS_MISSED / POTESTAS_RETARGETED が誤爆しないこと
    const lint = lintTimeline(sim, 'ja');
    expect(lint.some((d) => d.code === 'POTESTAS_MISSED' || d.code === 'POTESTAS_RETARGETED')).toBe(
      false
    );

    // タイムライン帯（link 150F / shield 150F）＆ かんたんリプレイ生成確認
    const lanes = buildTimelineLanes(sim, 300, undefined, undefined, 'ja');
    const chiefLane = lanes.find((l) => l.kind === 'chief');
    expect(chiefLane?.bands.some((b) => b.kind === 'buff' && b.endF - b.startF === 150)).toBe(true);
    expect(chiefLane?.bands.some((b) => b.kind === 'field' && b.endF - b.startF === 150)).toBe(true);

    const feed = buildEasyReplayFeed(sim, null, null, 'ja');
    expect(feed.find((it) => it.commandId === 'ds_1')?.coreBreakCount).toBe(1);
    expect(feed.find((it) => it.commandId === 'ds_1')?.targetLabel).toBe('封印崩しの厄像');
    expect(feed.find((it) => it.commandId === 'ign_1')?.areaCells.length).toBe(5);
    expect(feed.find((it) => it.commandId === 'shield_1')?.areaCells.length).toBe(9);
  });
});
