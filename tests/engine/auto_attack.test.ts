// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { describe, expect, it } from 'vitest';
import {
  buildTimeline,
  getStateAt,
  scaleAutoAttackMotionTiming,
  scaleAutoAttackStepOffset,
  type SimulationTimeline,
  type TimelineEvent,
} from '../../src/engine/index.ts';
import type { ChartCommand, Convict, EnemyInstance, GameDataset, Stage } from '../../src/schema/index.ts';
import { buildBattleLogExportText } from '../../src/ui/log_export.ts';
import { loadClonedSampleDataset } from './fixtures.ts';

function cloneDataset(): GameDataset {
  return loadClonedSampleDataset();
}

function getAutoAttackDmgFrames(
  sim: SimulationTimeline,
  unitId: string,
  actionId?: string
): number[] {
  return sim.events
    .filter(
      (ev): ev is Extract<TimelineEvent, { kind: 'effect_hit' }> =>
        ev.kind === 'effect_hit' &&
        ev.isAutoAttack === true &&
        ev.actor === unitId &&
        ev.effect.type === 'dmg' &&
        (actionId === undefined || ev.actionId === actionId)
    )
    .map((ev) => ev.abs_f);
}

interface BuildBiancaScenarioOptions {
  commands?: ChartCommand[];
  durationF?: number;
  enemyPath?: Array<{ f: number; pos: { x: number; y: number } }>;
  enemySpawnPos?: { x: number; y: number };
  biancaPos?: { x: number; y: number };
  biancaInitialEnergy?: number;
  biancaShackle?: number;
  selectedBuffs?: string[];
  stageModifiers?: Stage['stage_modifiers'];
  moveLimit?: number;
  initialMoves?: number;
  moveRestriction?: Stage['move_restriction'];
  moveRestrictionAnchor?: Stage['move_restriction_anchor'];
  mutateBianca?: (convict: Convict) => void;
  autoAttackMode?: 'on' | 'off';
}

function buildBiancaScenario(opts: BuildBiancaScenarioOptions = {}) {
  const dataset = cloneDataset();
  const bianca = dataset.convicts.bianca!;
  if (opts.biancaInitialEnergy !== undefined) {
    bianca.initial_energy = opts.biancaInitialEnergy;
  }
  if (opts.mutateBianca) {
    opts.mutateBianca(bianca);
  }

  const stageId = 'aa_test_stage';
  const rosterId = 'aa_test_roster';
  const chartId = 'aa_test_chart';

  const enemy: EnemyInstance = {
    instance_id: 'boss_1',
    name: { ja: 'テストボス', en: 'Test Boss' },
    classification: 'boss',
    size: '1x1',
    allow_ally_overlap: false,
    stats: { hp: null, def: 200, mdf: 200 },
    spawn: {
      appear_f: 0,
      targetable_f: 0,
      pos: opts.enemySpawnPos ?? { x: 4, y: 2 },
    },
    core_spec: {
      has_core: false,
      initial_cores: 0,
      initial_state: 'none',
      break_duration_f: 0,
      expose_events: [],
    },
    path: opts.enemyPath ?? [],
  };

  dataset.stages[stageId] = {
    id: stageId,
    name: { ja: 'AA 検証ステージ', en: 'AA Test Stage' },
    time_limit_f: 2700,
    grid: {
      cols: 8,
      rows: 5,
      chief_pos: { x: 0, y: 2 },
      blocked_tiles: [],
      ally_blocked_tiles: [],
      spawn_tiles: [],
    },
    chief_enabled: true,
    ...(opts.moveLimit !== undefined ? { move_limit: opts.moveLimit } : {}),
    ...(opts.initialMoves !== undefined ? { initial_moves: opts.initialMoves } : {}),
    ...(opts.moveRestriction !== undefined ? { move_restriction: opts.moveRestriction } : {}),
    ...(opts.moveRestrictionAnchor !== undefined
      ? { move_restriction_anchor: opts.moveRestrictionAnchor }
      : {}),
    stage_modifiers: opts.stageModifiers ?? [],
    enemies: [enemy],
  };

  dataset.rosters[rosterId] = {
    id: rosterId,
    name: { ja: 'ビアンカ単体編成', en: 'Solo Bianca Roster' },
    chief_potestas: 'empower',
    entries: [
      {
        convict_id: 'bianca',
        level: 90,
        shackle: opts.biancaShackle ?? 4,
        ecb_level: 1,
        skills: [10, 10, 10, 10],
        reconstructions: [],
        crimebrands: [],
      },
    ],
  };

  dataset.charts[chartId] = {
    id: chartId,
    name: { ja: 'ビアンカ AA 検証チャート', en: 'Bianca AA Test Chart' },
    stage_id: stageId,
    roster_id: rosterId,
    auto_attack_mode: opts.autoAttackMode ?? 'on',
    selected_buffs: opts.selectedBuffs ?? [],
    selected_modules: [],
    initial_positions: {
      bianca: opts.biancaPos ?? { x: 2, y: 2 },
    },
    lint_config: { min_global_input_gap_f: 0 },
    duration_f: opts.durationF ?? 120,
    commands: opts.commands ?? [],
  };

  return { dataset, chartId };
}

function makeMove(
  id: string,
  actor: string,
  inputF: number,
  x: number,
  y: number,
  purpose: ChartCommand['purpose'] = 'cancel',
  summonId?: string
): ChartCommand {
  return {
    id,
    input_f: inputF,
    sub_f: 0,
    actor,
    ...(summonId ? { summon_id: summonId } : {}),
    action_id: 'move',
    purpose,
    target_pos: { x, y },
    depends_on: [],
    tier: 'core',
  };
}

describe('15fps Auto-Attack, Motion Cycle, and Animation Cancel Engine (src/engine/auto_attack.ts)', () => {
  it('1. locks Bianca idle auto-attack alternating cycle: 10F -> 27F (+17) -> 42F (+15) -> 59F (+17) -> 74F (+15)', () => {
    const { dataset, chartId } = buildBiancaScenario({ durationF: 85 });
    const sim = buildTimeline(dataset, chartId);

    const hitFrames = getAutoAttackDmgFrames(sim, 'bianca', 'bianca_normal');
    expect(hitFrames).toEqual([10, 27, 42, 59, 74]);

    const intervals = hitFrames.slice(1).map((f, idx) => f - hitFrames[idx]!);
    expect(intervals).toEqual([17, 15, 17, 15]);

    const motionIds = sim.autoAttackSpans
      .filter((s) => s.unitId === 'bianca')
      .map((s) => s.motionId);
    expect(motionIds).toEqual(['aa_1', 'aa_2', 'aa_1', 'aa_2', 'aa_1']);
  });

  it('2. applies acquire_delay_f identically when an enemy enters range mid-battle (17F entry -> 27F M1 hit)', () => {
    // Bianca at (2, 2) has front_3x4 range: x in [2..5], y in [1..3].
    // Enemy starts at (7, 2) [out of range], crosses into x=5 (Math.round(x) === 5) at exactly 17F.
    const { dataset, chartId } = buildBiancaScenario({
      durationF: 40,
      enemySpawnPos: { x: 7, y: 2 },
      enemyPath: [
        { f: 0, pos: { x: 7, y: 2 } },
        { f: 16, pos: { x: 6, y: 2 } },
        { f: 17, pos: { x: 5, y: 2 } },
        { f: 40, pos: { x: 5, y: 2 } },
      ],
    });
    const sim = buildTimeline(dataset, chartId);

    const hitFrames = getAutoAttackDmgFrames(sim, 'bianca', 'bianca_normal');
    expect(hitFrames[0]).toBe(27);
    expect(sim.autoAttackSpans[0]?.startF).toBe(18);
    expect(sim.autoAttackSpans[0]?.guaranteeF).toBe(27);
    expect(sim.autoAttackSpans[0]?.motionId).toBe('aa_1');
  });

  it('3. locks Bianca continuous move-cancel (AC): 10F move -> 20F (M2) move -> 29F (M1) with savedFrames', () => {
    const { dataset, chartId } = buildBiancaScenario({
      durationF: 35,
      commands: [
        makeMove('ac_1', 'bianca', 10, 2, 1),
        makeMove('ac_2', 'bianca', 20, 2, 2),
      ],
    });
    const sim = buildTimeline(dataset, chartId);

    const hitFrames = getAutoAttackDmgFrames(sim, 'bianca', 'bianca_normal');
    expect(hitFrames).toEqual([10, 20, 29]);

    const spans = sim.autoAttackSpans.filter((s) => s.unitId === 'bianca');
    expect(spans).toHaveLength(3);
    expect(spans[0]).toMatchObject({
      motionId: 'aa_1',
      motionIndex: 0,
      startF: 1,
      guaranteeF: 10,
      plannedEndF: 17,
      actualEndF: 10,
      status: 'ac_canceled',
      guaranteed: true,
      savedFrames: 7,
      cancelCommandId: 'ac_1',
    });
    expect(spans[1]).toMatchObject({
      motionId: 'aa_2',
      motionIndex: 1,
      startF: 10,
      guaranteeF: 20,
      plannedEndF: 26,
      actualEndF: 20,
      status: 'ac_canceled',
      guaranteed: true,
      savedFrames: 6,
      cancelCommandId: 'ac_2',
    });
    expect(spans[2]).toMatchObject({
      motionId: 'aa_1',
      motionIndex: 0,
      startF: 20,
      guaranteeF: 29,
      guaranteed: true,
    });
  });

  it('4. handles mid-backswing AC (15F -> 25F M2) and 1F-too-early cancel (24F fizzle, keeps M2 -> 34F)', () => {
    // 4A: Mid-backswing move at 15F -> M2 hits at 25F
    const scA = buildBiancaScenario({
      durationF: 35,
      commands: [makeMove('mv_15', 'bianca', 15, 2, 1)],
    });
    const simA = buildTimeline(scA.dataset, scA.chartId);
    expect(getAutoAttackDmgFrames(simA, 'bianca', 'bianca_normal')).toEqual([10, 25]);
    expect(simA.autoAttackSpans[0]).toMatchObject({
      status: 'ac_canceled',
      actualEndF: 15,
      savedFrames: 2,
    });

    // 4B: Move at 15F, then move 1F too early at 24F (< 25F guarantee) -> M2 missed, motionIndex stays 1 (M2) -> 34F
    const scB = buildBiancaScenario({
      durationF: 40,
      commands: [
        makeMove('mv_15', 'bianca', 15, 2, 1),
        makeMove('mv_24_early', 'bianca', 24, 2, 2),
      ],
    });
    const simB = buildTimeline(scB.dataset, scB.chartId);
    expect(getAutoAttackDmgFrames(simB, 'bianca', 'bianca_normal')).toEqual([10, 34]);

    const spansB = simB.autoAttackSpans.filter((s) => s.unitId === 'bianca');
    expect(spansB[1]).toMatchObject({
      motionId: 'aa_2',
      motionIndex: 1,
      startF: 15,
      guaranteeF: 25,
      actualEndF: 24,
      status: 'early_canceled',
      guaranteed: false,
      savedFrames: 0,
      cancelCommandId: 'mv_24_early',
    });
    expect(spansB[2]).toMatchObject({
      motionId: 'aa_2',
      motionIndex: 1,
      startF: 24,
      guaranteeF: 34,
      guaranteed: true,
    });
  });

  it('5. locks Bianca Ult Focus (15F) + un-canceled empowered [Focus] cadence: 53F -> 76F -> 99F without double-fire', () => {
    const { dataset, chartId } = buildBiancaScenario({
      durationF: 105,
      biancaInitialEnergy: 24,
      commands: [
        {
          id: 'ult_15',
          input_f: 15,
          sub_f: 0,
          actor: 'bianca',
          action_id: 'bianca_ult',
          purpose: 'action',
          depends_on: [],
          tier: 'core',
        },
        // Legacy manual bianca_focus command in auto_attack_mode: 'on' must be suppressed (zero double-fire)
        {
          id: 'legacy_focus_53',
          input_f: 50,
          sub_f: 0,
          actor: 'bianca',
          action_id: 'bianca_focus',
          purpose: 'action',
          depends_on: [],
          tier: 'core',
        },
      ],
    });
    const sim = buildTimeline(dataset, chartId);

    // M1 at 10F before Ult, then empowered [Focus] at 53F (+38F), 76F (+23F), 99F (+23F)
    expect(getAutoAttackDmgFrames(sim, 'bianca', 'bianca_normal')).toEqual([10]);
    expect(getAutoAttackDmgFrames(sim, 'bianca', 'bianca_focus')).toEqual([53, 76, 99]);

    // P2 [Zoom] debuff from [Focus] auto-attacks must apply cleanly via timeline event loop (3 stacks by 100F)
    const snap100 = getStateAt(sim, 100);
    const zoomDebuff = snap100.enemies.boss_1?.debuffs.find(
      (d) => d.modifier.id === 'bianca_p2_zoom'
    );
    expect(zoomDebuff?.stacks).toBe(3);

    // Zero duplicate manual focus event
    const allFocusDmgEvents = sim.events.filter(
      (ev) =>
        ev.kind === 'effect_hit' &&
        ev.actor === 'bianca' &&
        ev.actionId === 'bianca_focus' &&
        ev.effect.type === 'dmg'
    );
    expect(allFocusDmgEvents).toHaveLength(3);
  });

  it('6. locks Bianca Ult cast-lock move-cancel: Ult 15F -> Move 22F -> first [Focus] hits at 40F (+18F)', () => {
    const { dataset, chartId } = buildBiancaScenario({
      durationF: 65,
      biancaInitialEnergy: 24,
      commands: [
        {
          id: 'ult_15',
          input_f: 15,
          sub_f: 0,
          actor: 'bianca',
          action_id: 'bianca_ult',
          purpose: 'action',
          depends_on: [],
          tier: 'core',
        },
        makeMove('ult_ac_22', 'bianca', 22, 2, 1),
      ],
    });
    const sim = buildTimeline(dataset, chartId);

    expect(getAutoAttackDmgFrames(sim, 'bianca', 'bianca_normal')).toEqual([10]);
    expect(getAutoAttackDmgFrames(sim, 'bianca', 'bianca_focus')).toEqual([40, 63]);

    expect(sim.castCancelSpans).toHaveLength(1);
    expect(sim.castCancelSpans[0]).toMatchObject({
      unitId: 'bianca',
      commandId: 'ult_15',
      actionId: 'bianca_ult',
      castStartF: 15,
      cancelableFromF: 16,
      plannedLockEndF: 35,
      cancelF: 22,
      savedFrames: 13,
      cancelCommandId: 'ult_ac_22',
    });
  });

  it('7. supports Candidate B parameters (acquire_delay_f=2, move_lock_f=1) with 0F error parity across all cases', () => {
    const applyCandidateB = (convict: Convict) => {
      convict.auto_attack!.acquire_delay_f = 2;
      convict.auto_attack!.move_lock_f = 1;
      convict.auto_attack!.motions[0]!.guarantee_f = 8;
      convict.auto_attack!.motions[0]!.steps[0]!.timing = { mode: 'fixed', offset_f: 8 };
      convict.auto_attack!.motions[1]!.guarantee_f = 9;
      convict.auto_attack!.motions[1]!.steps[0]!.timing = { mode: 'fixed', offset_f: 9 };
      const focusOv = convict.auto_attack!.overrides![0]!;
      focusOv.motions[0]!.guarantee_f = 17;
      focusOv.motions[0]!.steps[0]!.timing = { mode: 'fixed', offset_f: 17 };
      const ult = convict.actions.find((a) => a.id === 'bianca_ult')!;
      ult.cast_lock_f = 21;
    };

    // Idle
    const idleSc = buildBiancaScenario({ durationF: 85, mutateBianca: applyCandidateB });
    expect(
      getAutoAttackDmgFrames(buildTimeline(idleSc.dataset, idleSc.chartId), 'bianca', 'bianca_normal')
    ).toEqual([10, 27, 42, 59, 74]);

    // Continuous AC
    const acSc = buildBiancaScenario({
      durationF: 35,
      mutateBianca: applyCandidateB,
      commands: [
        makeMove('ac_1', 'bianca', 10, 2, 1),
        makeMove('ac_2', 'bianca', 20, 2, 2),
      ],
    });
    expect(
      getAutoAttackDmgFrames(buildTimeline(acSc.dataset, acSc.chartId), 'bianca', 'bianca_normal')
    ).toEqual([10, 20, 29]);

    // Early cancel at 24F -> repeats M2 -> 34F
    const earlySc = buildBiancaScenario({
      durationF: 40,
      mutateBianca: applyCandidateB,
      commands: [
        makeMove('mv_15', 'bianca', 15, 2, 1),
        makeMove('mv_24', 'bianca', 24, 2, 2),
      ],
    });
    expect(
      getAutoAttackDmgFrames(
        buildTimeline(earlySc.dataset, earlySc.chartId),
        'bianca',
        'bianca_normal'
      )
    ).toEqual([10, 34]);

    // Ult + AC at 22F -> 40F
    const ultAcSc = buildBiancaScenario({
      durationF: 65,
      biancaInitialEnergy: 24,
      mutateBianca: applyCandidateB,
      commands: [
        {
          id: 'ult_15',
          input_f: 15,
          sub_f: 0,
          actor: 'bianca',
          action_id: 'bianca_ult',
          purpose: 'action',
          depends_on: [],
          tier: 'core',
        },
        makeMove('ult_ac_22', 'bianca', 22, 2, 1),
      ],
    });
    expect(
      getAutoAttackDmgFrames(
        buildTimeline(ultAcSc.dataset, ultAcSc.chartId),
        'bianca',
        'bianca_focus'
      )
    ).toEqual([40, 63]);
  });

  it('8. ignores fizzled moves (0 moves / move_restriction) and ally summon moves for AA/cast-lock cancel', () => {
    // 8A: move_limit: 0 -> move at 10F fizzles -> Bianca keeps idle cadence (10F, 27F, 42F)
    const scZeroMove = buildBiancaScenario({
      durationF: 50,
      moveLimit: 0,
      commands: [makeMove('fizzle_0move', 'bianca', 10, 2, 1)],
    });
    const simZeroMove = buildTimeline(scZeroMove.dataset, scZeroMove.chartId);
    expect(simZeroMove.rejectedCommands.map((r) => r.commandId)).toEqual(['fizzle_0move']);
    expect(getAutoAttackDmgFrames(simZeroMove, 'bianca', 'bianca_normal')).toEqual([10, 27, 42]);
    expect(simZeroMove.autoAttackSpans.some((s) => s.status === 'ac_canceled')).toBe(false);

    // 8B: move_restriction ('cross', anchor 'unit') -> move 2 tiles away (2,2)->(5,2) fizzles -> no cancel
    const scRestrict = buildBiancaScenario({
      durationF: 50,
      moveLimit: 10,
      moveRestriction: 'cross',
      moveRestrictionAnchor: 'unit',
      commands: [makeMove('fizzle_restrict', 'bianca', 10, 5, 2)],
    });
    const simRestrict = buildTimeline(scRestrict.dataset, scRestrict.chartId);
    expect(simRestrict.rejectedCommands.map((r) => r.commandId)).toEqual(['fizzle_restrict']);
    expect(getAutoAttackDmgFrames(simRestrict, 'bianca', 'bianca_normal')).toEqual([10, 27, 42]);

    // 8C: Ally summon move (OwO's Qixing) does NOT cancel OwO's own auto-attack
    const ds = cloneDataset();
    const owo = ds.convicts.owo!;
    owo.attack_range = 'front_3x4';
    owo.auto_attack = {
      acquire_delay_f: 1,
      move_lock_f: 0,
      action_id: 'owo_normal',
      motions: [
        {
          id: 'owo_m1',
          duration_f: 20,
          guarantee_f: 10,
          steps: owo.actions.find((a) => a.id === 'owo_normal')!.events.map((s) => ({
            ...s,
            timing: { mode: 'fixed' as const, offset_f: 10 },
          })),
        },
      ],
    };
    const stageId = 'owo_summon_aa_stage';
    const rosterId = 'owo_summon_aa_roster';
    const chartId = 'owo_summon_aa_chart';
    ds.stages[stageId] = {
      id: stageId,
      name: { ja: 'ガオ召喚テスト', en: 'OwO Summon AA Test' },
      time_limit_f: 2700,
      grid: {
        cols: 8,
        rows: 5,
        chief_pos: { x: 0, y: 2 },
        blocked_tiles: [],
        ally_blocked_tiles: [],
        spawn_tiles: [],
      },
      chief_enabled: true,
      stage_modifiers: [],
      enemies: [
        {
          instance_id: 'boss_1',
          name: { ja: 'ボス', en: 'Boss' },
          classification: 'boss',
          size: '1x1',
          allow_ally_overlap: false,
          stats: { hp: null, def: 200, mdf: 200 },
          spawn: { appear_f: 0, targetable_f: 0, pos: { x: 4, y: 2 } },
          core_spec: {
            has_core: false,
            initial_cores: 0,
            initial_state: 'none',
            break_duration_f: 0,
            expose_events: [],
          },
          path: [],
        },
      ],
    };
    ds.rosters[rosterId] = {
      id: rosterId,
      name: { ja: 'ガオ単体', en: 'Solo OwO' },
      chief_potestas: 'empower',
      entries: [
        {
          convict_id: 'owo',
          level: 90,
          shackle: 0,
          ecb_level: 1,
          skills: [10, 10, 10, 10],
          reconstructions: [],
          crimebrands: [],
        },
      ],
    };
    ds.charts[chartId] = {
      id: chartId,
      name: { ja: 'ガオ召喚移動非干渉テスト', en: 'OwO Summon Move Non-Interference' },
      stage_id: stageId,
      roster_id: rosterId,
      auto_attack_mode: 'on',
      selected_buffs: [],
      selected_modules: [],
      initial_positions: { owo: { x: 2, y: 2 } },
      lint_config: { min_global_input_gap_f: 0 },
      duration_f: 65,
      commands: [
        // 15F body move spawns Qixing at (2, 2); OwO moves to (2, 1) and restarts AA at 15F -> guarantee at 25F, end at 35F
        makeMove('owo_body_move', 'owo', 15, 2, 1, 'reposition'),
        // 20F Qixing summon move (before OwO's 25F guarantee!) must NOT cancel OwO's AA
        makeMove('qixing_move', 'owo', 20, 3, 2, 'reposition', 'qixing'),
      ],
    };
    const simOwo = buildTimeline(ds, chartId);
    // Opening M1: start 1 -> hit 11, AC at 15 -> M1 #2: start 15 -> hit 25 (NOT cancelled by 20F Qixing move!), end 35 -> M1 #3: hit 45 -> M1 #4: hit 65
    expect(getAutoAttackDmgFrames(simOwo, 'owo', 'owo_normal')).toEqual([11, 25, 45, 65]);
    expect(
      simOwo.autoAttackSpans.some((s) => s.cancelCommandId === 'qixing_move')
    ).toBe(false);
  });

  it('9. scales 15fps step-function ATK speed (without scaling acquire_delay/move_lock), preserves ranged projectiles, and feeds AA energy into fixed-point convergence', () => {
    // 9A: Pure scaling verification (+50% ATK Speed)
    const m1Scaled = scaleAutoAttackMotionTiming({ duration_f: 16, guarantee_f: 9 }, 0.5);
    expect(m1Scaled).toMatchObject({ durationF: 11, guaranteeF: 6 });
    const m2Scaled = scaleAutoAttackMotionTiming({ duration_f: 16, guarantee_f: 10 }, 0.5);
    expect(m2Scaled).toMatchObject({ durationF: 11, guaranteeF: 7 });
    const focusScaled = scaleAutoAttackMotionTiming({ duration_f: 23, guarantee_f: 18 }, 0.5);
    expect(focusScaled).toMatchObject({ durationF: 16, guaranteeF: 12 });
    expect(scaleAutoAttackStepOffset(18, { duration_f: 23, guarantee_f: 18 }, focusScaled)).toBe(
      12
    );
    // ignoresAttackSpeed bypasses scaling
    expect(scaleAutoAttackMotionTiming({ duration_f: 23, guarantee_f: 18 }, 0.5, true)).toMatchObject(
      { durationF: 23, guaranteeF: 18 }
    );

    // 9B: Live Bianca +50% stage ATK Speed buff -> acquire_delay_f=1 unchanged (starts 1F), M1 hits 1+6=7F, ends 1+11=12F, M2 hits 12+7=19F;
    // Ult at 15F -> Focus starts 35F -> hits 35+12=47F, 51+12=63F (+16F interval!)
    const scAspd = buildBiancaScenario({
      durationF: 75,
      biancaInitialEnergy: 24,
      selectedBuffs: ['test_aspd_50'],
      stageModifiers: [
        {
          id: 'test_aspd_50',
          label: { ja: '攻速+50%', en: 'ATK Speed +50%' },
          source_type: 'stage',
          scope: 'team',
          bucket: 'atk_speed',
          value: 0.5,
          description: { ja: 'テスト用攻速+50%', en: 'Test +50% ATK Speed' },
        },
      ],
      commands: [
        {
          id: 'ult_15',
          input_f: 15,
          sub_f: 0,
          actor: 'bianca',
          action_id: 'bianca_ult',
          purpose: 'action',
          depends_on: [],
          tier: 'core',
        },
      ],
    });
    const simAspd = buildTimeline(scAspd.dataset, scAspd.chartId);
    expect(getAutoAttackDmgFrames(simAspd, 'bianca', 'bianca_normal')).toEqual([7]);
    expect(getAutoAttackDmgFrames(simAspd, 'bianca', 'bianca_focus')).toEqual([47, 63]);

    // 9C: Ranged projectile (offset_f > guarantee_f) still lands after guarantee-frame AC
    const scProj = buildBiancaScenario({
      durationF: 30,
      mutateBianca: (convict) => {
        convict.auto_attack = {
          acquire_delay_f: 1,
          move_lock_f: 0,
          action_id: 'bianca_normal',
          motions: [
            {
              id: 'proj_1',
              duration_f: 16,
              guarantee_f: 8,
              steps: [
                {
                  ...convict.actions.find((a) => a.id === 'bianca_normal')!.events[0]!,
                  timing: { mode: 'fixed', offset_f: 13 },
                },
              ],
            },
          ],
        };
      },
      // Start at 1F -> guarantee at 9F -> move AC at 9F! Projectile lands at 1+13 = 14F even though canceled at 9F!
      // Next swing starts at 9F -> guarantee at 17F -> projectile lands at 9+13 = 22F!
      commands: [makeMove('proj_ac_9', 'bianca', 9, 2, 1)],
    });
    const simProj = buildTimeline(scProj.dataset, scProj.chartId);
    expect(getAutoAttackDmgFrames(simProj, 'bianca', 'bianca_normal')).toEqual([14, 22]);
    expect(simProj.autoAttackSpans[0]).toMatchObject({
      status: 'ac_canceled',
      guaranteeF: 9,
      actualEndF: 9,
      savedFrames: 8,
    });

    // 9D: Fallback auto-attack + attack-regen EG (Labyrinth: passive 0 EG/s, +1 EG per AA hit)
    // With 16 initial EG (needs 4 AA hits to reach 20 EG for Ult at 55F):
    // - Without AC (duration ceil(15/0.86)=18F, guarantee=3F): hits at 4F, 22F, 40F -> only 3 hits (19 EG) before 55F -> Ult FIZZLES!
    // - With AC at 4F, 12F, 20F -> hits at 4F, 7F, 15F, 23F -> 4 hits (20 EG) before 55F -> Ult SUCCEEDS via fixed-point convergence!
    const buildLabScenario = (commands: ChartCommand[]) => {
      const ds = cloneDataset();
      const lab = ds.convicts.labyrinth!;
      lab.attack_range = 'front_3x4';
      lab.initial_energy = 16;
      const stageId = 'lab_aa_stage';
      const rosterId = 'lab_aa_roster';
      const chartId = 'lab_aa_chart';
      ds.stages[stageId] = {
        id: stageId,
        name: { ja: 'ラビリンス AA テスト', en: 'Labyrinth AA Test' },
        time_limit_f: 2700,
        grid: {
          cols: 8,
          rows: 5,
          chief_pos: { x: 0, y: 2 },
          blocked_tiles: [],
          ally_blocked_tiles: [],
          spawn_tiles: [],
        },
        chief_enabled: true,
        stage_modifiers: [],
        enemies: [
          {
            instance_id: 'boss_1',
            name: { ja: 'ボス', en: 'Boss' },
            classification: 'boss',
            size: '1x1',
            allow_ally_overlap: false,
            stats: { hp: null, def: 200, mdf: 200 },
            spawn: { appear_f: 0, targetable_f: 0, pos: { x: 4, y: 2 } },
            core_spec: {
              has_core: false,
              initial_cores: 0,
              initial_state: 'none',
              break_duration_f: 0,
              expose_events: [],
            },
            path: [],
          },
        ],
      };
      ds.rosters[rosterId] = {
        id: rosterId,
        name: { ja: 'ラビリンス単体', en: 'Solo Labyrinth' },
        chief_potestas: 'empower',
        entries: [
          {
            convict_id: 'labyrinth',
            level: 90,
            shackle: 0,
            ecb_level: 1,
            skills: [10, 10, 10, 10],
            reconstructions: [],
            crimebrands: [],
          },
        ],
      };
      ds.charts[chartId] = {
        id: chartId,
        name: { ja: 'ラビリンス EG 連動テスト', en: 'Labyrinth EG Convergence Test' },
        stage_id: stageId,
        roster_id: rosterId,
        auto_attack_mode: 'on',
        selected_buffs: [],
        selected_modules: [],
        initial_positions: { labyrinth: { x: 2, y: 2 } },
        lint_config: { min_global_input_gap_f: 0 },
        duration_f: 70,
        commands,
      };
      return { ds, chartId };
    };

    const ultCmd: ChartCommand = {
      id: 'lab_ult_55',
      input_f: 55,
      sub_f: 0,
      actor: 'labyrinth',
      action_id: 'labyrinth_ult',
      purpose: 'action',
      target_pos: { x: 4, y: 2 },
      depends_on: [],
      tier: 'core',
    };

    const noAc = buildLabScenario([ultCmd]);
    const simNoAc = buildTimeline(noAc.ds, noAc.chartId);
    expect(simNoAc.rejectedCommands.map((r) => r.commandId)).toEqual(['lab_ult_55']);

    const withAc = buildLabScenario([
      makeMove('lab_ac_1', 'labyrinth', 4, 2, 1),
      makeMove('lab_ac_2', 'labyrinth', 12, 2, 2),
      makeMove('lab_ac_3', 'labyrinth', 20, 2, 1),
      ultCmd,
    ]);
    const simWithAc = buildTimeline(withAc.ds, withAc.chartId);
    expect(simWithAc.rejectedCommands).toHaveLength(0);
    const aaEgEvents =
      simWithAc.resourceAnalysis?.gainEvents.filter((g) => g.kind === 'normal_attack_energy') ?? [];
    expect(aaEgEvents.length).toBeGreaterThanOrEqual(4);
  });

  it('10. guarantees 100% backward compatibility when auto_attack_mode is omitted/off and exports AA diagnostics cleanly in log_export', () => {
    const dataset = cloneDataset();
    for (const publicChartId of [
      'yakuzo_requiem6_sample',
      'starter6_sample',
      'waves_sample',
    ]) {
      const sim = buildTimeline(dataset, publicChartId);
      expect(sim.chart.auto_attack_mode).toBeUndefined();
      expect(sim.autoAttackSpans).toEqual([]);
      expect(sim.castCancelSpans).toEqual([]);
      expect(
        sim.events.some((ev) => ev.kind === 'effect_hit' && ev.isAutoAttack === true)
      ).toBe(false);
    }

    // Export battle log with AC, early cancel, and Ult cast-lock AC
    const scLog = buildBiancaScenario({
      durationF: 65,
      biancaInitialEnergy: 24,
      commands: [
        makeMove('ac_10', 'bianca', 10, 2, 1),
        {
          id: 'ult_15',
          input_f: 15,
          sub_f: 0,
          actor: 'bianca',
          action_id: 'bianca_ult',
          purpose: 'action',
          depends_on: [],
          tier: 'core',
        },
        makeMove('ult_ac_22', 'bianca', 22, 2, 2),
      ],
    });
    const simLog = buildTimeline(scLog.dataset, scLog.chartId);
    const logJa = buildBattleLogExportText({ sim: simLog, locale: 'ja', mode: 'full' });
    const logEn = buildBattleLogExportText({ sim: simLog, locale: 'en', mode: 'full' });

    expect(logJa).toContain('自動通常攻撃: on');
    expect(logJa).toContain('[自動AA:aa_1]');
    expect(logJa).toContain('後隙モーキャン（AC） (-7F');
    expect(logJa).toContain('詠唱硬直モーキャン（AC） (-13F');
    expect(logJa).toContain('[自動AA:focus_1]');

    expect(logEn).toContain('Auto Attack Mode: on');
    expect(logEn).toContain('[Auto AA:aa_1]');
    expect(logEn).toContain('backswing AC cancel (-7F');
    expect(logEn).toContain('cast-lock AC cancel (-13F');
    expect(logEn).toContain('[Auto AA:focus_1]');
  });

  it('11. keeps Bianca P1 1.5s periodic [Weakspot] auto-consume independent and active during auto_attack_mode: on', () => {
    const { dataset, chartId } = buildBiancaScenario({
      durationF: 80,
      biancaInitialEnergy: 24,
      mutateBianca: (convict) => {
        // Inject a one-off mark application on Ult cast for deterministic [Weakspot] presence
        const ult = convict.actions.find((a) => a.id === 'bianca_ult')!;
        ult.events.push({
          seq: 2,
          timing: { mode: 'fixed', offset_f: 0 },
          area: 'global',
          confidence: 'assumed',
          effects: [
            {
              type: 'mark',
              pri: 20,
              tag: 'weakspot',
              max_stacks: 3,
              duration_f: 200,
            },
          ],
        });
      },
      commands: [
        {
          id: 'ult_15',
          input_f: 15,
          sub_f: 0,
          actor: 'bianca',
          action_id: 'bianca_ult',
          purpose: 'action',
          depends_on: [],
          tier: 'core',
        },
      ],
    });
    const sim = buildTimeline(dataset, chartId);

    // Empowered AA [Focus] still hits at 53F and 76F
    expect(getAutoAttackDmgFrames(sim, 'bianca', 'bianca_focus')).toEqual([53, 76]);

    // Independently, P1 periodic_mark_consumers consumes [Weakspot] at 15 + 1 = 16F (initial_delay_f=1, then +23F fixed; non-AA follow-up)
    const p1ConsumeEvents = sim.events.filter(
      (ev) => ev.kind === 'mark_consume' && ev.consumerUnitId === 'bianca' && ev.tag === 'weakspot'
    );
    expect(p1ConsumeEvents.length).toBeGreaterThanOrEqual(1);
    expect(p1ConsumeEvents[0]?.abs_f).toBe(16);
    const nonAaFocusHits = sim.events.filter(
      (ev) =>
        ev.kind === 'effect_hit' &&
        ev.actor === 'bianca' &&
        ev.actionId === 'bianca_focus' &&
        ev.effect.type === 'dmg' &&
        ev.isAutoAttack !== true
    );
    expect(nonAaFocusHits.length).toBeGreaterThanOrEqual(1);
  });
});
