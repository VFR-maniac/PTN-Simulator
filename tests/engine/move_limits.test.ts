// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { describe, expect, it } from 'vitest';
import { loadBundledDataset } from '../../src/data/loader.ts';
import {
  analyzeBattleResources,
  buildTimeline,
  detectSameFrameActiveCommandConflicts,
  getResourceSnapshotAt,
  getStateAt,
  isMoveTargetAllowedByRestriction,
  lintTimeline,
  resolveStageMoveAllowedTiles,
} from '../../src/engine/index.ts';
import {
  StageSchema,
  type ChartCommand,
  type ChartFile,
  type Convict,
  type Crimebrand,
  type GameDataset,
  type RosterFile,
  type Stage,
} from '../../src/schema/index.ts';
import { buildBattleLogExportText } from '../../src/ui/log_export.ts';
import { buildTransientResourceWarning } from '../../src/ui/transient_warning.ts';

function getBundledDataset(): GameDataset {
  const loaded = loadBundledDataset();
  if (!loaded.ok) {
    throw new Error(`Failed to load bundled dataset: ${JSON.stringify(loaded.issues)}`);
  }
  return loaded.data;
}

function cloneDataset(base: GameDataset): GameDataset {
  return typeof structuredClone === 'function'
    ? structuredClone(base)
    : (JSON.parse(JSON.stringify(base)) as GameDataset);
}

function makeMoveCmd(
  id: string,
  actor: string,
  input_f: number,
  x: number,
  y: number,
  sub_f = 0
): ChartCommand {
  return {
    id,
    actor,
    action_id: 'move',
    input_f,
    sub_f,
    purpose: 'reposition',
    tier: 'core',
    target_pos: { x, y },
    depends_on: [],
  };
}

function makeTestScenario(
  base: GameDataset,
  overrides: {
    stagePatch?: Partial<Stage>;
    commands?: ChartCommand[];
    initialPositions?: Record<string, { x: number; y: number }>;
    selectedBuffs?: string[];
    rosterEntries?: RosterFile['entries'];
    extraConvicts?: Record<string, Convict>;
    extraCrimebrands?: Record<string, Crimebrand>;
    enemyDefeats?: Record<string, number>;
  } = {}
): { dataset: GameDataset; chartId: string } {
  const ds = cloneDataset(base);
  const baseStage = ds.stages.black_abyss_yakuzo!;
  const stage: Stage = {
    ...baseStage,
    id: 'test_move_stage',
    move_limit: undefined,
    initial_moves: undefined,
    move_restriction: undefined,
    move_restriction_anchor: undefined,
    move_recovery_events: undefined,
    stage_modifiers: [],
    ...overrides.stagePatch,
  };
  ds.stages[stage.id] = stage;

  if (overrides.extraConvicts) {
    for (const [id, conv] of Object.entries(overrides.extraConvicts)) {
      ds.convicts[id] = conv;
    }
  }
  if (overrides.extraCrimebrands) {
    for (const [id, cb] of Object.entries(overrides.extraCrimebrands)) {
      ds.crimebrands[id] = cb;
    }
  }

  const roster: RosterFile = {
    id: 'test_move_roster',
    name: 'Test Move Roster',
    entries: overrides.rosterEntries ?? [
      {
        convict_id: 'labyrinth',
        level: 90,
        shackle: 5,
        ecb_level: 3,
        skills: [10, 10, 10, 10],
        crimebrands: [],
        reconstructions: [],
      },
      {
        convict_id: 'hecate',
        level: 90,
        shackle: 5,
        ecb_level: 3,
        skills: [10, 10, 10, 10],
        crimebrands: [],
        reconstructions: [],
      },
    ],
  };
  ds.rosters[roster.id] = roster;

  const chart: ChartFile = {
    id: 'test_move_chart',
    name: 'Test Move Chart',
    stage_id: stage.id,
    roster_id: roster.id,
    selected_buffs: overrides.selectedBuffs ?? [],
    selected_modules: [],
    initial_positions: overrides.initialPositions ?? {
      labyrinth: { x: 2, y: 2 },
      hecate: { x: 3, y: 2 },
    },
    commands: overrides.commands ?? [],
    lint_config: {
      min_global_input_gap_f: 2,
    },
    ...(overrides.enemyDefeats ? { enemy_defeats: overrides.enemyDefeats } : {}),
  };
  ds.charts[chart.id] = chart;

  return { dataset: ds, chartId: chart.id };
}

describe('stage move limits, recovery hooks, and move range restrictions', () => {
  it('validates StageSchema move_limit / initial_moves / move_restriction and rejects initial_moves > move_limit', () => {
    const ds = getBundledDataset();
    const baseStage = ds.stages.black_abyss_yakuzo!;
    expect(baseStage.move_limit).toBe(35);
    expect(ds.stages.black_abyss_waves_sample!.move_limit).toBe(35);

    const valid = StageSchema.safeParse({
      ...baseStage,
      move_limit: 50,
      initial_moves: 30,
      move_restriction: 'diamond',
      move_restriction_anchor: 'unit',
    });
    expect(valid.success).toBe(true);

    const invalid = StageSchema.safeParse({
      ...baseStage,
      move_limit: 10,
      initial_moves: 15,
    });
    expect(invalid.success).toBe(false);
  });

  it('keeps all 3 public charts at 0 fizzles and 0 warnings/errors with move_limit: 35', () => {
    const ds = getBundledDataset();
    const publicCharts = ['yakuzo_requiem6_sample', 'starter6_sample', 'waves_sample'];

    for (const chartId of publicCharts) {
      const sim = buildTimeline(ds, chartId, 'ja');
      expect(sim.rejectedCommands).toHaveLength(0);
      const diags = lintTimeline(sim, 'ja');
      const warnOrErr = diags.filter((d) => d.severity === 'error' || d.severity === 'warning');
      expect(warnOrErr).toHaveLength(0);

      const res = analyzeBattleResources(sim);
      expect(res.maxMoves).toBe(35);
      const snap0 = getResourceSnapshotAt(res, 0);
      expect(snap0.remainingMoves).toBeLessThanOrEqual(35);
      expect(snap0.maxMoves).toBe(35);
    }
  });

  it('preserves 100% backward compatibility on unlimited stages and counts Abyss 35 / Shadow 50 accurately', () => {
    const base = getBundledDataset();

    // Unlimited stage (move_limit omitted)
    const unlimited = makeTestScenario(base, {
      stagePatch: { move_limit: undefined },
      commands: [
        makeMoveCmd('m1', 'labyrinth', 15, 2, 1),
        makeMoveCmd('m2', 'labyrinth', 30, 2, 2),
      ],
    });
    const simUnlimited = buildTimeline(unlimited.dataset, unlimited.chartId);
    expect(simUnlimited.rejectedCommands).toHaveLength(0);
    const resUnlimited = analyzeBattleResources(simUnlimited);
    expect(resUnlimited.maxMoves).toBeNull();
    expect(getResourceSnapshotAt(resUnlimited, 30).remainingMoves).toBeNull();
    expect(getResourceSnapshotAt(resUnlimited, 30).usedMoves).toBe(2);
    expect(getStateAt(simUnlimited, 30, 0).remainingMoves).toBeNull();
    expect(getStateAt(simUnlimited, 30, 0).usedMoves).toBe(2);

    // Abyss 35 and Shadow 50
    for (const limit of [35, 50]) {
      const sc = makeTestScenario(base, {
        stagePatch: { move_limit: limit },
        commands: [
          makeMoveCmd('m1', 'labyrinth', 10, 2, 1),
          makeMoveCmd('m2', 'labyrinth', 20, 2, 2),
          makeMoveCmd('m3', 'hecate', 30, 3, 1),
        ],
      });
      const sim = buildTimeline(sc.dataset, sc.chartId);
      const res = analyzeBattleResources(sim);
      expect(getResourceSnapshotAt(res, 0).remainingMoves).toBe(limit);
      expect(getResourceSnapshotAt(res, 10).remainingMoves).toBe(limit - 1);
      expect(getResourceSnapshotAt(res, 20).remainingMoves).toBe(limit - 2);
      expect(getResourceSnapshotAt(res, 30).remainingMoves).toBe(limit - 3);
      expect(getStateAt(sim, 30, 0).remainingMoves).toBe(limit - 3);
      expect(getStateAt(sim, 30, 0).maxMoves).toBe(limit);
      expect(getStateAt(sim, 30, 0).usedMoves).toBe(3);
    }
  });

  it('consumes 1 move for normal move, 1 move total for atomic 2-person swap (|sub_f| <= 1), and 0 moves for skill moves_to_target', () => {
    const base = getBundledDataset();
    // Give labyrinth opening energy so ult (moves_to_target: true) executes cleanly
    const labClone = structuredClone(base.convicts.labyrinth!);
    labClone.initial_energy = 30;

    const sc = makeTestScenario(base, {
      stagePatch: { move_limit: 35 },
      extraConvicts: { labyrinth: labClone },
      initialPositions: {
        labyrinth: { x: 2, y: 2 },
        hecate: { x: 3, y: 2 },
      },
      commands: [
        // 1. Atomic swap with sub_f diff 1 -> costs 1 (35 -> 34)
        makeMoveCmd('swap1_a', 'labyrinth', 15, 3, 2, 0),
        makeMoveCmd('swap1_b', 'hecate', 15, 2, 2, 1),
        // 2. Atomic swap with sub_f diff 0 -> costs 1 (34 -> 33)
        makeMoveCmd('swap2_a', 'labyrinth', 30, 2, 2, 0),
        makeMoveCmd('swap2_b', 'hecate', 30, 3, 2, 0),
        // 3. Skill moves_to_target (labyrinth ult) -> costs 0 (still 33)
        {
          id: 'lab_ult',
          actor: 'labyrinth',
          action_id: 'labyrinth_ult',
          input_f: 45,
          sub_f: 0,
          purpose: 'action',
          tier: 'core',
          target_pos: { x: 4, y: 2 },
          depends_on: [],
        },
        // 4. Normal move -> costs 1 (33 -> 32)
        makeMoveCmd('normal_mv', 'hecate', 60, 3, 1, 0),
      ],
    });

    const sim = buildTimeline(sc.dataset, sc.chartId);
    expect(sim.rejectedCommands).toHaveLength(0);
    const res = analyzeBattleResources(sim);

    expect(getResourceSnapshotAt(res, 15).remainingMoves).toBe(34);
    expect(getResourceSnapshotAt(res, 15).usedMoves).toBe(1);
    expect(getStateAt(sim, 15, 0).remainingMoves).toBe(34);
    expect(getStateAt(sim, 15, 1).remainingMoves).toBe(34);

    expect(getResourceSnapshotAt(res, 30).remainingMoves).toBe(33);
    expect(getStateAt(sim, 30, 0).remainingMoves).toBe(33);

    // After Labyrinth ult moves_to_target -> 0 moves consumed, position updated to (4, 2)
    expect(getResourceSnapshotAt(res, 45).remainingMoves).toBe(33);
    expect(getStateAt(sim, 45, 0).remainingMoves).toBe(33);
    expect(getStateAt(sim, 45, 0).allies.labyrinth!.pos).toEqual({ x: 4, y: 2 });

    // After normal move -> 32 remaining
    expect(getResourceSnapshotAt(res, 60).remainingMoves).toBe(32);
    expect(getResourceSnapshotAt(res, 60).usedMoves).toBe(3);
    expect(getStateAt(sim, 60, 0).remainingMoves).toBe(32);
  });

  it('recovers moves via stage effects, buff/skill effects, and crimebrands with clamping and allow_move_overflow', () => {
    const base = getBundledDataset();

    // Custom convict action with move_count effect + buff with move_count_gain
    const testConvict: Convict = {
      ...structuredClone(base.convicts.hecate!),
      id: 'hecate',
      actions: [
        ...structuredClone(base.convicts.hecate!.actions),
        {
          id: 'grant_moves_clamp',
          name: 'Move Recovery (Clamp)',
          category: 'ult',
          input_lock_f: 0,
          cancel_guard_f: 0,
          cancel_mode: 'after_lock',
          snapshot_mode: 'on_hit',
          speed_scaling: 'fixed',
          energy_cost: 0,
          reset_on_enter: true,
          events: [
            {
              seq: 1,
              timing: { mode: 'fixed', offset_f: 0 },
              area: 'self',
              effects: [
                {
                  type: 'move_count',
                  pri: 50,
                  amount: 5,
                  allow_move_overflow: false,
                },
              ],
              confidence: 'measured',
            },
          ],
        },
        {
          id: 'grant_moves_overflow_buff',
          name: 'Move Recovery Buff (Overflow)',
          category: 'ult',
          input_lock_f: 0,
          cancel_guard_f: 0,
          cancel_mode: 'after_lock',
          snapshot_mode: 'on_hit',
          speed_scaling: 'fixed',
          energy_cost: 0,
          reset_on_enter: true,
          events: [
            {
              seq: 1,
              timing: { mode: 'fixed', offset_f: 0 },
              area: 'self',
              effects: [
                {
                  type: 'buff',
                  pri: 40,
                  modifier: {
                    id: 'mv_overflow_buff',
                    label: 'Overflow Moves',
                    scope: 'self',
                    bucket: 'atk_pct',
                    value: 0,
                    is_state_flag_only: true,
                    duration_f: 30,
                    move_count_gain: 3,
                    allow_move_overflow: true,
                  },
                },
              ],
              confidence: 'measured',
            },
          ],
        },
      ],
    };

    const testCb: Crimebrand = {
      id: 'test_move_cb',
      name: 'Test Move Crimebrand',
      rarity: 'S',
      set_size: 1,
      slots: [1],
      opening_move_count_gain: 2,
      allow_move_overflow: false,
      triggers: [
        {
          id: 'on_move_refund',
          event: 'on_move',
          actor_filter: 'bearer',
          delay_f: 5,
          cooldown_f: 0,
          max_stacks: 1,
          refresh_on_add: true,
          target_scope: 'self',
          modifiers: [],
          move_count_gain: 1,
          allow_move_overflow: false,
        },
      ],
      modifiers: [],
      listeners: [],
    };

    const sc = makeTestScenario(base, {
      stagePatch: {
        move_limit: 5,
        initial_moves: 1,
        move_recovery_events: [
          {
            id: 'stage_at_30',
            label: 'Stage Supply',
            trigger: 'at_frame',
            at_f: 30,
            amount: 2,
            allow_move_overflow: false,
            delay_f: 0,
            cooldown_f: 0,
          },
        ],
      },
      extraConvicts: { hecate: testConvict },
      extraCrimebrands: { test_move_cb: testCb },
      rosterEntries: [
        {
          convict_id: 'labyrinth',
          level: 90,
          shackle: 5,
          ecb_level: 3,
          skills: [10, 10, 10, 10],
          crimebrands: ['test_move_cb'],
          reconstructions: [],
        },
        {
          convict_id: 'hecate',
          level: 90,
          shackle: 5,
          ecb_level: 3,
          skills: [10, 10, 10, 10],
          crimebrands: [],
          reconstructions: [],
        },
      ],
      commands: [
        // 0F: initial 1 + opening crimebrand +2 = 3
        // 10F: move (3 -> 2), triggers on_move +1 at 15F (2 -> 3)
        makeMoveCmd('m1', 'labyrinth', 10, 2, 1),
        // 30F: stage_at_30 +2 (3 -> 5, clamped at 5)
        // 40F: skill move_count +5 with allow_move_overflow: false -> stays clamped at 5
        {
          id: 'cast_clamp',
          actor: 'hecate',
          action_id: 'grant_moves_clamp',
          input_f: 40,
          sub_f: 0,
          purpose: 'action',
          tier: 'core',
          depends_on: [],
        },
        // 50F: buff move_count_gain +3 with allow_move_overflow: true -> 5 + 3 = 8!
        {
          id: 'cast_overflow',
          actor: 'hecate',
          action_id: 'grant_moves_overflow_buff',
          input_f: 50,
          sub_f: 0,
          purpose: 'action',
          tier: 'core',
          depends_on: [],
        },
      ],
    });

    const sim = buildTimeline(sc.dataset, sc.chartId);
    expect(sim.rejectedCommands).toHaveLength(0);
    const res = analyzeBattleResources(sim);

    expect(getResourceSnapshotAt(res, 0).remainingMoves).toBe(3);
    expect(getResourceSnapshotAt(res, 10).remainingMoves).toBe(2);
    expect(getResourceSnapshotAt(res, 15).remainingMoves).toBe(3);
    expect(getResourceSnapshotAt(res, 30).remainingMoves).toBe(5);
    expect(getResourceSnapshotAt(res, 40).remainingMoves).toBe(5);
    expect(getResourceSnapshotAt(res, 50).remainingMoves).toBe(8);
    expect(getStateAt(sim, 50, 0).remainingMoves).toBe(8);
  });

  it('fizzles moves at 0 remaining moves without changing coordinates and emits INSUFFICIENT_MOVE_COUNT lint and transient warning', () => {
    const base = getBundledDataset();
    const sc = makeTestScenario(base, {
      stagePatch: {
        move_limit: 1,
        move_recovery_events: [
          {
            id: 'recover_at_40',
            trigger: 'at_frame',
            at_f: 40,
            amount: 1,
            allow_move_overflow: false,
            delay_f: 0,
            cooldown_f: 0,
          },
        ],
      },
      commands: [
        // 10F: succeeds (1 -> 0), labyrinth moves (2,2) -> (2,1)
        makeMoveCmd('m1', 'labyrinth', 10, 2, 1),
        // 20F: exhausted (0 left) -> fizzles! position stays (2,1)
        makeMoveCmd('m2_fizzle', 'labyrinth', 20, 1, 1),
        // 30F: atomic swap while exhausted -> BOTH fizzle! positions stay (2,1) & (3,2)
        makeMoveCmd('m3_swap_a', 'labyrinth', 30, 3, 2, 0),
        makeMoveCmd('m3_swap_b', 'hecate', 30, 2, 1, 1),
        // 40F: stage recovers +1 -> 45F move succeeds (1 -> 0)!
        makeMoveCmd('m4_after_recover', 'labyrinth', 45, 2, 2),
      ],
    });

    const sim = buildTimeline(sc.dataset, sc.chartId);
    const rejectedIds = sim.rejectedCommands.map((r) => r.commandId);
    expect(rejectedIds).toContain('m2_fizzle');
    expect(rejectedIds).toContain('m3_swap_a');
    expect(rejectedIds).toContain('m3_swap_b');
    expect(rejectedIds).not.toContain('m1');
    expect(rejectedIds).not.toContain('m4_after_recover');

    // Coordinates unchanged on fizzled moves
    expect(getStateAt(sim, 20, 0).allies.labyrinth!.pos).toEqual({ x: 2, y: 1 });
    expect(getStateAt(sim, 30, 0).allies.labyrinth!.pos).toEqual({ x: 2, y: 1 });
    expect(getStateAt(sim, 30, 0).allies.hecate!.pos).toEqual({ x: 3, y: 2 });
    // After recovery at 40F, move at 45F succeeds
    expect(getStateAt(sim, 45, 0).allies.labyrinth!.pos).toEqual({ x: 2, y: 2 });
    expect(getStateAt(sim, 45, 0).remainingMoves).toBe(0);

    // Lint emits INSUFFICIENT_MOVE_COUNT (1 for m2_fizzle + 1 combined for swap pair = 2)
    const diags = lintTimeline(sim, 'ja').filter((d) => d.code === 'INSUFFICIENT_MOVE_COUNT');
    expect(diags).toHaveLength(2);
    expect(diags[0]!.severity).toBe('warning');

    // Transient warning formats cleanly
    const warn = buildTransientResourceWarning(sim.rejectedCommands, sim, 'edit', 'ja');
    expect(warn).not.toBeNull();
    expect(warn!.headline).toContain('残移動回数不足');
    expect(warn!.extraCount).toBe(1); // swap secondary excluded from extra count

    // Log export includes [META] move limit and [REJECT]
    const exported = buildBattleLogExportText({ sim, locale: 'ja', mode: 'full' });
    expect(exported).toContain('移動回数上限: 1');
    expect(exported).toContain('[REJECT]');
  });

  it('enforces move_restriction (diamond_5, diamond, custom offsets, board rect) and fizzles out-of-range moves and swaps atomically without consuming moves', () => {
    const base = getBundledDataset();

    // 1. diamond_5 (unit-centered cross 1-tile): (2,2)->(2,1) ok, (2,2)->(3,3) diagonal fizzles
    const scCross = makeTestScenario(base, {
      stagePatch: {
        move_limit: 10,
        move_restriction: 'diamond_5',
        move_restriction_anchor: 'unit',
      },
      commands: [
        makeMoveCmd('ok_ortho', 'labyrinth', 10, 2, 1),
        makeMoveCmd('bad_diag', 'labyrinth', 20, 3, 2), // from (2,1) -> (3,2) is Manhattan 2 (outside diamond_5)
      ],
    });
    const simCross = buildTimeline(scCross.dataset, scCross.chartId);
    expect(simCross.rejectedCommands.map((r) => r.commandId)).toEqual(['bad_diag']);
    expect(simCross.rejectedCommands[0]!.reason).toBe('move_out_of_restricted_range');
    expect(getStateAt(simCross, 20, 0).allies.labyrinth!.pos).toEqual({ x: 2, y: 1 });
    // Fizzled move did NOT consume move count (10 -> 9, stays 9)
    expect(getStateAt(simCross, 20, 0).remainingMoves).toBe(9);
    expect(
      lintTimeline(simCross, 'ja').filter((d) => d.code === 'MOVE_OUT_OF_RESTRICTED_RANGE')
    ).toHaveLength(1);

    // 2. diamond (13-tile Manhattan <= 2) + atomic 2-person swap out of range fizzles BOTH units
    const scDiamondSwap = makeTestScenario(base, {
      stagePatch: {
        move_limit: 10,
        move_restriction: 'diamond',
        move_restriction_anchor: 'unit',
      },
      initialPositions: {
        labyrinth: { x: 1, y: 2 },
        hecate: { x: 5, y: 2 }, // Manhattan distance 4 > 2
      },
      commands: [
        // Swap with distance 4 -> primary (1,2)->(5,2) out of diamond -> BOTH must fizzle!
        makeMoveCmd('swap_far_a', 'labyrinth', 15, 5, 2, 0),
        makeMoveCmd('swap_far_b', 'hecate', 15, 1, 2, 1),
        // Valid Manhattan 2 move: (1,2) -> (3,2)
        makeMoveCmd('ok_diamond', 'labyrinth', 30, 3, 2, 0),
      ],
    });
    const simDiamond = buildTimeline(scDiamondSwap.dataset, scDiamondSwap.chartId);
    expect(simDiamond.rejectedCommands.map((r) => r.commandId)).toEqual([
      'swap_far_a',
      'swap_far_b',
    ]);
    // At 15F neither unit moved and 0 moves consumed
    expect(getStateAt(simDiamond, 15, 0).allies.labyrinth!.pos).toEqual({ x: 1, y: 2 });
    expect(getStateAt(simDiamond, 15, 0).allies.hecate!.pos).toEqual({ x: 5, y: 2 });
    expect(getStateAt(simDiamond, 15, 0).remainingMoves).toBe(10);
    // At 30F valid move succeeded (10 -> 9)
    expect(getStateAt(simDiamond, 30, 0).allies.labyrinth!.pos).toEqual({ x: 3, y: 2 });
    expect(getStateAt(simDiamond, 30, 0).remainingMoves).toBe(9);
    // Single combined lint warning for the rejected swap pair
    const swapDiags = lintTimeline(simDiamond, 'ja').filter(
      (d) => d.code === 'MOVE_OUT_OF_RESTRICTED_RANGE'
    );
    expect(swapDiags).toHaveLength(1);
    expect(swapDiags[0]!.message).toContain('スワップ');

    // 3. Custom offsets: only right +1 or down +1 allowed
    const scOffsets = makeTestScenario(base, {
      stagePatch: {
        move_restriction: { offsets: [[1, 0], [0, 1]] },
        move_restriction_anchor: 'unit',
      },
      initialPositions: {
        labyrinth: { x: 2, y: 2 },
        hecate: { x: 0, y: 0 },
      },
      commands: [
        makeMoveCmd('bad_left', 'labyrinth', 10, 1, 2), // [-1, 0] disallowed
        makeMoveCmd('ok_right', 'labyrinth', 20, 3, 2), // [+1, 0] allowed
      ],
    });
    const simOffsets = buildTimeline(scOffsets.dataset, scOffsets.chartId);
    expect(simOffsets.rejectedCommands.map((r) => r.commandId)).toEqual(['bad_left']);
    expect(getStateAt(simOffsets, 20, 0).allies.labyrinth!.pos).toEqual({ x: 3, y: 2 });

    // 4. Board-absolute rect: { x_min: 1, x_max: 3, y_min: 1, y_max: 3 }
    const scRect = makeTestScenario(base, {
      stagePatch: {
        move_restriction: { rect: { x_min: 1, x_max: 3, y_min: 1, y_max: 3 } },
        move_restriction_anchor: 'board',
      },
      initialPositions: {
        labyrinth: { x: 0, y: 0 },
        hecate: { x: 1, y: 1 },
      },
      commands: [
        // Inside rect (even from (0,0) -> (3,3)): allowed
        makeMoveCmd('in_rect', 'labyrinth', 10, 3, 3),
        // Outside rect (3,3) -> (4,3): fizzles
        makeMoveCmd('out_rect', 'labyrinth', 20, 4, 3),
      ],
    });
    const simRect = buildTimeline(scRect.dataset, scRect.chartId);
    expect(simRect.rejectedCommands.map((r) => r.commandId)).toEqual(['out_rect']);
    expect(getStateAt(simRect, 20, 0).allies.labyrinth!.pos).toEqual({ x: 3, y: 3 });

    // Direct area helper check
    const allowedTiles = resolveStageMoveAllowedTiles(scRect.dataset.stages.test_move_stage!, {
      x: 0,
      y: 0,
    });
    expect(allowedTiles).toHaveLength(9);
    expect(
      isMoveTargetAllowedByRestriction(
        scRect.dataset.stages.test_move_stage!,
        { x: 0, y: 0 },
        { x: 3, y: 3 }
      )
    ).toBe(true);
    expect(
      isMoveTargetAllowedByRestriction(
        scRect.dataset.stages.test_move_stage!,
        { x: 3, y: 3 },
        { x: 4, y: 3 }
      )
    ).toBe(false);
  });

  it('respects skipResourceFizzle: true without breaking existing fixture behavior', () => {
    const base = getBundledDataset();
    const sc = makeTestScenario(base, {
      stagePatch: { move_limit: 0 },
      commands: [makeMoveCmd('m1', 'labyrinth', 10, 2, 1)],
    });
    const simSkipped = buildTimeline(sc.dataset, sc.chartId, 'ja', { skipResourceFizzle: true });
    expect(simSkipped.rejectedCommands).toHaveLength(0);
    expect(getStateAt(simSkipped, 10, 0).allies.labyrinth!.pos).toEqual({ x: 2, y: 1 });
  });

  it('enforces move_limit, stage.move_restriction (diamond & diamond_5, anchor=unit), atomic swaps, and 1F conflict exclusion on movable ally summons (OwO Qixing)', () => {
    const base = getBundledDataset();
    const ds = cloneDataset(base);
    const stageId = 'test_qixing_move_limits_stage';
    const rosterId = 'test_qixing_move_limits_roster';
    const chartId = 'test_qixing_move_limits_chart';

    ds.stages[stageId] = {
      id: stageId,
      name: { ja: '七星移動制限テスト', en: 'Qixing Move Limits Test' },
      grid: {
        cols: 8,
        rows: 5,
        chief_pos: { x: 0, y: 2 },
        blocked_tiles: [],
        ally_blocked_tiles: [],
        spawn_tiles: [],
      },
      time_limit_f: 1800,
      chief_enabled: true,
      move_limit: 3,
      move_restriction: 'diamond', // Manhattan distance <= 2 from mover's tile
      move_restriction_anchor: 'unit',
      stage_modifiers: [],
      enemies: [
        {
          instance_id: 'boss',
          name: { ja: 'ボス', en: 'Boss' },
          classification: 'boss',
          size: '1x1',
          allow_ally_overlap: false,
          stat_grades: {},
          stats: { hp: 100000, def: 100, mdf: 100 },
          spawn: { appear_f: 0, targetable_f: 0, pos: { x: 6, y: 2 } },
          core_spec: {
            has_core: false,
            initial_state: 'none',
            initial_cores: 0,
            break_duration_f: 150,
            expose_events: [],
          },
          path: [],
        },
      ],
    };

    ds.rosters[rosterId] = {
      id: rosterId,
      name: { ja: 'ガオ＋ビアンカ', en: 'OwO + Bianca' },
      entries: [
        {
          convict_id: 'owo',
          level: 90,
          shackle: 4,
          ecb_level: 3,
          skills: [10, 10, 10, 10],
          crimebrands: [],
          reconstructions: [],
        },
        {
          convict_id: 'bianca',
          level: 90,
          shackle: 0,
          ecb_level: 0,
          skills: [10, 10, 10, 10],
          crimebrands: [],
          reconstructions: [],
        },
      ],
    };

    const makeQixingMove = (
      id: string,
      inputF: number,
      x: number,
      y: number,
      subF = 0
    ): ChartCommand => ({
      id,
      input_f: inputF,
      sub_f: subF,
      actor: 'owo',
      summon_id: 'qixing',
      action_id: 'move',
      purpose: 'reposition',
      target_pos: { x, y },
      depends_on: [],
      tier: 'core',
    });

    ds.charts[chartId] = {
      id: chartId,
      name: { ja: '七星移動制限テスト譜面', en: 'Qixing Move Limits Chart' },
      stage_id: stageId,
      roster_id: rosterId,
      selected_buffs: [],
      selected_modules: [],
      initial_positions: {
        owo: { x: 2, y: 2 },
        bianca: { x: 5, y: 2 },
      },
      lint_config: { min_global_input_gap_f: 2 },
      commands: [
        // 15F: OwO (2,2)->(3,2) [dist 1 <= 2, moves 3->2], spawns Qixing at (2,2)
        makeMoveCmd('m_owo', 'owo', 15, 3, 2),
        // 30F: Qixing (2,2)->(5,2) swap with Bianca (5,2)->(2,2): dist 3 > 2 -> BOTH fizzle, moves stay 2!
        makeQixingMove('swap_far_q', 30, 5, 2, 0),
        makeMoveCmd('swap_far_b', 'bianca', 30, 2, 2, 1),
        // 45F: Qixing (2,2)->(4,2) [dist 2 <= 2, moves 2->1]
        makeQixingMove('q_ok', 45, 4, 2, 0),
        // 60F: Qixing (4,2)->(5,2) swap with Bianca (5,2)->(4,2) [dist 1 <= 2, atomic pair 1 move: moves 1->0]
        makeQixingMove('swap_ok_q', 60, 5, 2, 0),
        makeMoveCmd('swap_ok_b', 'bianca', 60, 4, 2, 1),
        // 75F: Qixing (5,2)->(5,3) at 0 remaining moves -> fizzles with INSUFFICIENT_MOVE_COUNT
        makeQixingMove('q_exhausted', 75, 5, 3, 0),
      ],
    };

    // Valid atomic swaps must NOT trigger 1F active command conflict
    expect(detectSameFrameActiveCommandConflicts(ds.charts[chartId]!, ds)).toEqual([]);

    const sim = buildTimeline(ds, chartId);
    expect(sim.rejectedCommands.map((r) => ({ id: r.commandId, reason: r.reason, summonId: r.summonId }))).toEqual([
      { id: 'swap_far_q', reason: 'move_out_of_restricted_range', summonId: 'qixing' },
      { id: 'swap_far_b', reason: 'move_out_of_restricted_range', summonId: undefined },
      { id: 'q_exhausted', reason: 'insufficient_move_count', summonId: 'qixing' },
    ]);

    // 30F: out-of-range swap left both Qixing and Bianca unmoved and moves unchanged at 2
    const snap30 = getStateAt(sim, 30, 0);
    expect(snap30.allySummons[0]!.pos).toEqual({ x: 2, y: 2 });
    expect(snap30.allies.bianca!.pos).toEqual({ x: 5, y: 2 });
    expect(snap30.remainingMoves).toBe(2);

    // 45F: in-range Qixing move succeeded (2 -> 1)
    const snap45 = getStateAt(sim, 45, 0);
    expect(snap45.allySummons[0]!.pos).toEqual({ x: 4, y: 2 });
    expect(snap45.remainingMoves).toBe(1);

    // 60F: in-range Qixing <-> Bianca swap succeeded and consumed 1 move total (1 -> 0)
    const snap60 = getStateAt(sim, 60, 0);
    expect(snap60.allySummons[0]!.pos).toEqual({ x: 5, y: 2 });
    expect(snap60.allies.bianca!.pos).toEqual({ x: 4, y: 2 });
    expect(snap60.remainingMoves).toBe(0);

    // 75F: exhausted move left Qixing at (5,2)
    const snap75 = getStateAt(sim, 75, 0);
    expect(snap75.allySummons[0]!.pos).toEqual({ x: 5, y: 2 });
    expect(snap75.remainingMoves).toBe(0);

    // Lint + transient warning + log export all name Qixing cleanly
    const diags = lintTimeline(sim, 'ja');
    const restrictDiags = diags.filter((d) => d.code === 'MOVE_OUT_OF_RESTRICTED_RANGE');
    const countDiags = diags.filter((d) => d.code === 'INSUFFICIENT_MOVE_COUNT');
    expect(restrictDiags).toHaveLength(1);
    expect(restrictDiags[0]!.message).toContain('七星');
    expect(countDiags).toHaveLength(1);
    expect(countDiags[0]!.message).toContain('七星');

    const warnExhausted = buildTransientResourceWarning(
      sim.rejectedCommands.filter((r) => r.commandId === 'q_exhausted'),
      sim,
      'edit',
      'ja'
    );
    expect(warnExhausted?.headline).toContain('七星');

    const exportText = buildBattleLogExportText({ sim, locale: 'ja', mode: 'full' });
    expect(exportText).toContain('ガオ【七星】');
    expect(exportText).toContain('summon=qixing');

    // Verify diamond_5 (Manhattan <= 1) restriction on Qixing as well, plus 1F non-swap conflict detection
    ds.stages[stageId]!.move_restriction = 'diamond_5';
    ds.stages[stageId]!.move_limit = 10;
    ds.charts[chartId]!.commands = [
      makeMoveCmd('d5_owo', 'owo', 15, 3, 2),
      makeQixingMove('d5_bad_diag', 30, 3, 3, 0), // Manhattan dist 2 from (2,2) -> out of diamond_5
      makeQixingMove('d5_ok_adj', 45, 2, 3, 0), // Manhattan dist 1 from (2,2) -> allowed
      makeMoveCmd('d5_conflict_bianca', 'bianca', 45, 5, 3, 0), // non-swap same-frame active command -> conflict!
    ];
    const d5Conflicts = detectSameFrameActiveCommandConflicts(ds.charts[chartId]!, ds);
    expect(d5Conflicts).toHaveLength(1);
    expect(d5Conflicts[0]!.frame).toBe(45);

    const simD5 = buildTimeline(ds, chartId);
    expect(simD5.rejectedCommands.map((r) => r.commandId)).toEqual(['d5_bad_diag']);
    expect(getStateAt(simD5, 45, 0).allySummons[0]!.pos).toEqual({ x: 2, y: 3 });
  });
});
