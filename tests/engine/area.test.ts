// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { describe, expect, it } from 'vitest';
import { loadBundledDataset } from '../../src/data/loader.ts';
import {
  buildTimeline,
  evaluateDamageBreakdown,
  formatAreaSpecLabel,
  getAreaTiles,
  getStateAt,
  isFootprintInArea,
  isPosInArea,
  lintTimeline,
  resolveAreaTiles,
  resolveSnapshotUnitAttackRange,
  resolveSnapshotUnitAttackRangeTiles,
  resolveSummonAnchorPositions,
  resolveUnitAttackRangeTiles,
  resolveUnitEffectiveAttackRange,
  resolveUnitReforge,
} from '../../src/engine/index.ts';
import { parseAndValidateYaml } from '../../src/safety/safety_guard.ts';
import {
  AreaSpecSchema,
  AttackRangePatchSchema,
  ChartFileSchema,
  ConcreteAreaSpecSchema,
  ConvictSchema,
  RosterFileSchema,
  StageSchema,
  type ChartFile,
  type Convict,
  type GameDataset,
  type GridPos,
  type RosterFile,
  type Stage,
} from '../../src/schema/index.ts';

function posKeys(tiles: readonly GridPos[]): string[] {
  return tiles.map((t) => `${t.x},${t.y}`);
}

describe('Unified AreaSpec schema validation & safety_guard integration', () => {
  it('accepts all legacy presets, aliases, offsets, rect, and cells while rejecting invalid rects and self-reference', () => {
    const validSpecs = [
      'self',
      'target_unit',
      'single',
      'tile',
      'cross',
      'diamond_5',
      'diamond',
      'grid_3x3',
      'front_3x4',
      'row_col',
      'all_enemy_tiles',
      'global',
      'all_board',
      'self_attack_range',
      { offsets: [[0, 0], [-1, 0], [2, -1]] },
      { rect: { x_min: 1, x_max: 3, y_min: 0, y_max: 2 } },
      { rect: { x_min: 4, x_max: 4, y_min: 2, y_max: 2 } },
      { cells: [[0, 0], [7, 4]] },
    ];
    for (const spec of validSpecs) {
      expect(AreaSpecSchema.safeParse(spec).success).toBe(true);
    }

    // Invalid rects (x_min > x_max or y_min > y_max or non-integer)
    expect(
      AreaSpecSchema.safeParse({ rect: { x_min: 4, x_max: 2, y_min: 0, y_max: 2 } }).success
    ).toBe(false);
    expect(
      AreaSpecSchema.safeParse({ rect: { x_min: 0, x_max: 3, y_min: 3, y_max: 1 } }).success
    ).toBe(false);
    expect(
      AreaSpecSchema.safeParse({ rect: { x_min: 0.5, x_max: 2, y_min: 0, y_max: 1 } }).success
    ).toBe(false);

    // Unknown presets & mixed object shapes must be rejected
    expect(AreaSpecSchema.safeParse('unknown_shape').success).toBe(false);
    expect(
      AreaSpecSchema.safeParse({
        offsets: [[0, 0]],
        cells: [[0, 0]],
      }).success
    ).toBe(false);

    // ConcreteAreaSpecSchema & AttackRangePatchSchema reject self-referential 'self_attack_range'
    expect(ConcreteAreaSpecSchema.safeParse('self_attack_range').success).toBe(false);
    expect(AttackRangePatchSchema.safeParse({}).success).toBe(false);
    expect(AttackRangePatchSchema.safeParse({ replace: 'self_attack_range' }).success).toBe(false);
    expect(AttackRangePatchSchema.safeParse({ replace: 'grid_3x3' }).success).toBe(true);
    expect(
      AttackRangePatchSchema.safeParse({
        add_offsets: [[-1, 0]],
        remove_offsets: [[0, 0]],
      }).success
    ).toBe(true);

    // safety_guard YAML boundary strictly rejects invalid rect in convict action
    const badYaml = `
id: bad_rect_unit
name: Bad Rect Unit
tendency: reticle
actions:
  - id: bad_act
    name: Bad Act
    category: ult
    events:
      - seq: 1
        timing: { mode: fixed, offset_f: 0 }
        area: { rect: { x_min: 5, x_max: 2, y_min: 0, y_max: 1 } }
        effects: []
`;
    const parsedBad = parseAndValidateYaml(badYaml, ConvictSchema, {
      source: 'bad_rect_unit.yaml',
    });
    expect(parsedBad.ok).toBe(false);
  });
});

describe('Unified pure area resolver (src/engine/area.ts)', () => {
  it('maintains 100% backward compatibility for all existing presets in deterministic (y asc, x asc) order', () => {
    const center = { x: 3, y: 2 };

    // single / tile / target_unit / self
    for (const preset of ['single', 'tile', 'target_unit', 'self'] as const) {
      expect(posKeys(resolveAreaTiles(preset, { anchor: center }))).toEqual(['3,2']);
      expect(getAreaTiles(preset, center, 8, 5)).toEqual([{ x: 3, y: 2 }]);
    }

    // cross / diamond_5 (5 tiles)
    const expectedCross = ['3,1', '2,2', '3,2', '4,2', '3,3'];
    expect(posKeys(resolveAreaTiles('cross', { anchor: center }))).toEqual(expectedCross);
    expect(posKeys(resolveAreaTiles('diamond_5', { anchor: center }))).toEqual(expectedCross);

    // grid_3x3 (9 tiles)
    expect(posKeys(resolveAreaTiles('grid_3x3', { anchor: center }))).toEqual([
      '2,1', '3,1', '4,1',
      '2,2', '3,2', '4,2',
      '2,3', '3,3', '4,3',
    ]);

    // diamond (13 tiles, Manhattan <= 2)
    const diamond = resolveAreaTiles('diamond', { anchor: center });
    expect(diamond).toHaveLength(13);
    expect(posKeys(diamond)).toEqual([
      '3,0',
      '2,1', '3,1', '4,1',
      '1,2', '2,2', '3,2', '4,2', '5,2',
      '2,3', '3,3', '4,3',
      '3,4',
    ]);

    // front_3x4 (12 tiles: x..x+3, y-1..y+1)
    expect(posKeys(resolveAreaTiles('front_3x4', { anchor: center }))).toEqual([
      '3,1', '4,1', '5,1', '6,1',
      '3,2', '4,2', '5,2', '6,2',
      '3,3', '4,3', '5,3', '6,3',
    ]);

    // row_col (8 + 5 - 1 = 12 tiles)
    const rowCol = resolveAreaTiles('row_col', { anchor: center });
    expect(rowCol).toHaveLength(12);
    expect(posKeys(rowCol)).toEqual([
      '3,0',
      '3,1',
      '0,2', '1,2', '2,2', '3,2', '4,2', '5,2', '6,2', '7,2',
      '3,3',
      '3,4',
    ]);

    // global / all_board / all_enemy_tiles (8*5 = 40 tiles, y asc -> x asc)
    const allBoard = resolveAreaTiles('all_board');
    const globalBoard = resolveAreaTiles('global');
    expect(allBoard).toHaveLength(40);
    expect(allBoard).toEqual(globalBoard);
    expect(allBoard[0]).toEqual({ x: 0, y: 0 });
    expect(allBoard[1]).toEqual({ x: 1, y: 0 });
    expect(allBoard[39]).toEqual({ x: 7, y: 4 });

    // O(1) inclusion helpers match resolveAreaTiles exactly across every cell
    for (const preset of ['single', 'cross', 'grid_3x3', 'diamond', 'front_3x4', 'row_col', 'all_board'] as const) {
      const set = new Set(posKeys(resolveAreaTiles(preset, { anchor: center })));
      for (let y = 0; y < 5; y += 1) {
        for (let x = 0; x < 8; x += 1) {
          expect(isPosInArea({ x, y }, preset, { anchor: center })).toBe(set.has(`${x},${y}`));
        }
      }
    }
  });

  it('expands rear tiles (dx < 0), L-shape, hollow donut offsets, and clips strictly at board edges', () => {
    // Rear + forward asymmetric L-shape with duplicate offset entry
    const lShape = {
      offsets: [
        [-2, 0],
        [-1, 0],
        [0, 0],
        [1, 0],
        [1, -1],
        [1, -2],
        [1, 0], // duplicate
      ] as [number, number][],
    };
    expect(posKeys(resolveAreaTiles(lShape, { anchor: { x: 3, y: 2 } }))).toEqual([
      '4,0',
      '4,1',
      '1,2', '2,2', '3,2', '4,2',
    ]);
    expect(formatAreaSpecLabel(lShape)).toBe('offsets(7)');

    // Clipping at top-left corner (0, 0): negative x/y tiles clipped out
    expect(posKeys(resolveAreaTiles(lShape, { anchor: { x: 0, y: 0 } }))).toEqual([
      '0,0', '1,0',
    ]);

    // Hollow 3x3 (donut: center (0,0) excluded)
    const hollow3x3 = {
      offsets: [
        [-1, -1], [0, -1], [1, -1],
        [-1, 0],           [1, 0],
        [-1, 1],  [0, 1],  [1, 1],
      ] as [number, number][],
    };
    const hollowTiles = resolveAreaTiles(hollow3x3, { anchor: { x: 4, y: 2 } });
    expect(hollowTiles).toHaveLength(8);
    expect(posKeys(hollowTiles)).not.toContain('4,2');
    expect(isPosInArea({ x: 4, y: 2 }, hollow3x3, { anchor: { x: 4, y: 2 } })).toBe(false);
    expect(isPosInArea({ x: 5, y: 2 }, hollow3x3, { anchor: { x: 4, y: 2 } })).toBe(true);
  });

  it('expands absolute rect & cells with clipping, deduplication, and anchor/facing invariance', () => {
    const rectSpec = { rect: { x_min: -1, x_max: 2, y_min: 3, y_max: 6 } };
    const rightTiles = resolveAreaTiles(rectSpec, {
      anchor: { x: 7, y: 0 },
      facing: 'right',
    });
    const leftTiles = resolveAreaTiles(rectSpec, {
      anchor: { x: 0, y: 0 },
      facing: 'left',
    });
    expect(posKeys(rightTiles)).toEqual(['0,3', '1,3', '2,3', '0,4', '1,4', '2,4']);
    expect(leftTiles).toEqual(rightTiles);
    expect(formatAreaSpecLabel(rectSpec)).toBe('rect(-1..2,3..6)');

    const cellsSpec = {
      cells: [
        [7, 4],
        [0, 0],
        [7, 4], // duplicate
        [-1, 2], // out of bounds
        [8, 1], // out of bounds
        [3, 1],
      ] as [number, number][],
    };
    const cellsRight = resolveAreaTiles(cellsSpec, { anchor: { x: 5, y: 2 }, facing: 'right' });
    const cellsLeft = resolveAreaTiles(cellsSpec, { anchor: { x: 1, y: 2 }, facing: 'left' });
    expect(posKeys(cellsRight)).toEqual(['0,0', '3,1', '7,4']);
    expect(cellsLeft).toEqual(cellsRight);
    expect(formatAreaSpecLabel(cellsSpec)).toBe('cells(6)');
  });

  it('mirrors front_3x4 and asymmetric offsets horizontally when facing is left', () => {
    const anchor = { x: 4, y: 2 };
    expect(posKeys(resolveAreaTiles('front_3x4', { anchor, facing: 'right' }))).toEqual([
      '4,1', '5,1', '6,1', '7,1',
      '4,2', '5,2', '6,2', '7,2',
      '4,3', '5,3', '6,3', '7,3',
    ]);
    expect(posKeys(resolveAreaTiles('front_3x4', { anchor, facing: 'left' }))).toEqual([
      '1,1', '2,1', '3,1', '4,1',
      '1,2', '2,2', '3,2', '4,2',
      '1,3', '2,3', '3,3', '4,3',
    ]);

    const asym = {
      offsets: [
        [-1, 0], // rear 1
        [1, -1], // front-up
        [2, 1],  // far front-down
      ] as [number, number][],
    };
    expect(posKeys(resolveAreaTiles(asym, { anchor, facing: 'right' }))).toEqual([
      '5,1', '3,2', '6,3',
    ]);
    expect(posKeys(resolveAreaTiles(asym, { anchor, facing: 'left' }))).toEqual([
      '3,1', '5,2', '2,3',
    ]);
  });

  it('resolves multi-anchor and summon-anchor unions with deduplication and alive filtering', () => {
    // Two overlapping 3x3 anchors at (2,2) and (4,2): overlap col x=3 (3 tiles) -> 18 - 3 = 15 tiles
    const unionTiles = resolveAreaTiles('grid_3x3', {
      anchors: [
        { x: 2, y: 2 },
        { x: 4, y: 2 },
      ],
    });
    expect(unionTiles).toHaveLength(15);
    expect(posKeys(unionTiles)).toEqual([
      '1,1', '2,1', '3,1', '4,1', '5,1',
      '1,2', '2,2', '3,2', '4,2', '5,2',
      '1,3', '2,3', '3,3', '4,3', '5,3',
    ]);

    // Summon anchors: filters by summonId, sourceUnitId, and alive !== false
    const summons = [
      { summonId: 'statue', sourceUnitId: 'u1', pos: { x: 1, y: 2 }, alive: true },
      { summonId: 'statue', sourceUnitId: 'u1', pos: { x: 3, y: 2 }, alive: true },
      { summonId: 'statue', sourceUnitId: 'u1', pos: { x: 6, y: 2 }, alive: false }, // dead
      { summonId: 'other_sum', sourceUnitId: 'u1', pos: { x: 7, y: 4 }, alive: true },
      { summonId: 'statue', sourceUnitId: 'u2', pos: { x: 6, y: 0 }, alive: true },
    ];
    expect(resolveSummonAnchorPositions(summons, 'statue', 'u1')).toEqual([
      { x: 1, y: 2 },
      { x: 3, y: 2 },
    ]);

    const auraUnion = resolveAreaTiles('cross', {
      summonAnchor: {
        summonId: 'statue',
        sourceUnitId: 'u1',
        summons,
      },
    });
    // Cross at (1,2) = (1,1),(0,2),(1,2),(2,2),(1,3); Cross at (3,2) = (3,1),(2,2),(3,2),(4,2),(3,3) -> 9 unique tiles
    expect(posKeys(auraUnion)).toEqual([
      '1,1', '3,1',
      '0,2', '1,2', '2,2', '3,2', '4,2',
      '1,3', '3,3',
    ]);

    // When no alive summons match, relative area resolves to [] while absolute rect still resolves
    expect(
      resolveAreaTiles('grid_3x3', {
        summonAnchor: {
          summonId: 'missing',
          summons,
        },
      })
    ).toEqual([]);
  });
});

describe('Dynamic self_attack_range composition (Base + Reforge + Buffs + Expiry + Timeline/Breakdown)', () => {
  it('composes base attack_range + Reforge + buff replace/add_offsets/remove_offsets and preserves zero-patch fast path', () => {
    const baseConvict: Pick<Convict, 'attack_range'> = { attack_range: 'front_3x4' };

    // Fast path: no reforge / no range buffs
    const fast = resolveUnitEffectiveAttackRange({ convict: baseConvict });
    expect(fast.hasDynamicPatches).toBe(false);
    expect(fast.baseSpec).toBe('front_3x4');
    expect(fast.normalizedOffsets).toBeUndefined();

    // Base front_3x4 + Reforge add rear [-1, 0] + Buff add [4, 0] & remove [0, -1], [0, 1]
    const patchedTiles = resolveUnitAttackRangeTiles(
      {
        convict: baseConvict,
        resolvedReforge: {
          attackRangePatches: [{ add_offsets: [[-1, 0]] }],
          modifiers: [],
        },
        activeBuffs: [
          {
            attack_range_patch: {
              add_offsets: [[4, 0]],
              remove_offsets: [
                [0, -1],
                [0, 1],
              ],
            },
          },
        ],
      },
      { anchor: { x: 2, y: 2 } }
    );
    // Base 12 + rear(1,2) + far(6,2) - (2,1) - (2,3) = 12 tiles
    expect(posKeys(patchedTiles)).toEqual([
      '3,1', '4,1', '5,1',
      '1,2', '2,2', '3,2', '4,2', '5,2', '6,2',
      '3,3', '4,3', '5,3',
    ]);

    // Facing left mirrors the entire composed range
    const mirroredTiles = resolveUnitAttackRangeTiles(
      {
        convict: baseConvict,
        resolvedReforge: {
          attackRangePatches: [{ add_offsets: [[-1, 0]] }],
          modifiers: [],
        },
      },
      { anchor: { x: 4, y: 2 }, facing: 'left' }
    );
    // front_3x4 left at (4,2) = x=1..4, y=1..3 plus rear [-1,0] mirrored to +1 -> (5,2)
    expect(mirroredTiles).toHaveLength(13);
    expect(posKeys(mirroredTiles)).toContain('5,2');
    expect(posKeys(mirroredTiles)).toContain('1,2');

    // Buff replace: 'global' + subsequent remove_offsets: [[0, 0]] -> 39 tiles (board minus self tile)
    const globalMinusSelf = resolveUnitAttackRangeTiles(
      {
        convict: baseConvict,
        activeBuffs: [
          { attack_range_patch: { replace: 'global' } },
          { attack_range_patch: { remove_offsets: [[0, 0]] } },
        ],
      },
      { anchor: { x: 3, y: 2 } }
    );
    expect(globalMinusSelf).toHaveLength(39);
    expect(posKeys(globalMinusSelf)).not.toContain('3,2');
  });

  it('dynamically resolves self_attack_range across timeline hits, snapshot helpers, and breakdown conditions before/during/after buff expiry', () => {
    const loaded = loadBundledDataset();
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    const baseDataset = loaded.data;

    const testConvict: Convict = ConvictSchema.parse({
      id: 'range_tester',
      name: { ja: 'レンジ検証ユニット', en: 'Range Tester' },
      rarity: 'S',
      tendency: 'reticle',
      damage_type: 'physical',
      attack_range: 'front_3x4',
      max_energy: 20,
      base_stats: {
        lv1: { hp: 1000, atk: 200, def: 100, mdf: 100 },
        lv90: { hp: 4000, atk: 700, def: 200, mdf: 200 },
        attack_speed: 1.0,
        block: 1,
      },
      passives: [
        {
          id: 'passive_in_self_range_decl',
          label: { ja: '射程内ダメUP(宣言)', en: 'In-Range DMG Up (Decl)' },
          source_type: 'convict',
          scope: 'self',
          bucket: 'dmg_up',
          value: 0.25,
          target_in_area: 'self_attack_range',
        },
        {
          id: 'passive_in_self_range_expr',
          label: { ja: '射程内ATK UP(式)', en: 'In-Range ATK Up (Expr)' },
          source_type: 'convict',
          scope: 'self',
          bucket: 'atk_pct',
          value: 0.20,
          condition: 'enemy_in_self_attack_range',
        },
      ],
      reforge: {
        stages: [{ stage: 1, base_cost_cap: 5, stat_bonuses: {} }],
        anchors: [
          {
            id: 'rf_rear_tile',
            name: { ja: '後方1マス拡張', en: 'Rear Tile Expansion' },
            min_stage: 1,
            cost: 2,
            attack_range_patches: [{ add_offsets: [[-1, 0]] }],
          },
        ],
      },
      actions: [
        {
          id: 'range_sweep',
          name: { ja: 'レンジ掃射', en: 'Range Sweep' },
          category: 'normal',
          energy_cost: 0,
          events: [
            {
              seq: 1,
              timing: { mode: 'fixed', offset_f: 0 },
              area: 'self_attack_range',
              effects: [
                {
                  type: 'dmg',
                  pri: 20,
                  mult: 1.0,
                  defense_kind: 'physical',
                  damage_tags: ['normal', 'physical'],
                },
              ],
            },
          ],
        },
        {
          id: 'range_buff_cast',
          name: { ja: '射程拡張バフ', en: 'Range Buff Cast' },
          category: 'ult',
          energy_cost: 0,
          events: [
            {
              seq: 1,
              timing: { mode: 'fixed', offset_f: 0 },
              area: 'self',
              effects: [
                {
                  type: 'buff',
                  pri: 15,
                  modifier: {
                    id: 'buff_far_snipe',
                    label: { ja: '長距離スナイプ(60F)', en: 'Far Snipe (60F)' },
                    source_type: 'convict',
                    scope: 'self',
                    bucket: 'dmg_up',
                    value: 0,
                    is_state_flag_only: true,
                    duration_f: 60,
                    attack_range_patch: {
                      add_offsets: [[4, 0]],
                      remove_offsets: [[0, 0]],
                    },
                  },
                },
              ],
            },
          ],
        },
      ],
    });

    const stage: Stage = StageSchema.parse({
      id: 'range_test_stage',
      name: { ja: 'レンジ検証盤面', en: 'Range Test Stage' },
      time_limit_f: 1800,
      chief_potestas_enabled: false,
      grid: {
        cols: 8,
        rows: 5,
        chief_pos: { x: 0, y: 2 },
        spawn_tiles: [],
        blocked_tiles: [],
        ally_blocked_tiles: [],
      },
      enemies: [
        {
          instance_id: 'enemy_rear',
          name: { ja: '後方敵', en: 'Rear Enemy' },
          classification: 'normal',
          size: '1x1',
          stats: { hp: null, def: null, mdf: null },
          spawn: { appear_f: 0, targetable_f: 0, pos: { x: 1, y: 2 } },
          core_spec: { has_core: false, initial_state: 'none', initial_cores: 0, break_duration_f: 0, expose_events: [] },
        },
        {
          instance_id: 'enemy_self_tile',
          name: { ja: '自マス敵', en: 'Self-Tile Enemy' },
          classification: 'normal',
          size: '1x1',
          stats: { hp: null, def: null, mdf: null },
          spawn: { appear_f: 0, targetable_f: 0, pos: { x: 2, y: 2 } },
          core_spec: { has_core: false, initial_state: 'none', initial_cores: 0, break_duration_f: 0, expose_events: [] },
        },
        {
          instance_id: 'enemy_far',
          name: { ja: '遠距離敵', en: 'Far Enemy' },
          classification: 'normal',
          size: '1x1',
          stats: { hp: null, def: null, mdf: null },
          spawn: { appear_f: 0, targetable_f: 0, pos: { x: 6, y: 2 } },
          core_spec: { has_core: false, initial_state: 'none', initial_cores: 0, break_duration_f: 0, expose_events: [] },
        },
      ],
    });

    const roster: RosterFile = RosterFileSchema.parse({
      id: 'range_test_roster',
      name: 'Range Test Roster',
      entries: [
        {
          convict_id: 'range_tester',
          level: 90,
          shackle: 0,
          ecb_level: 0,
          skills: [10, 10, 10, 10],
          crimebrands: [],
          reforge: {
            stage: 1,
            selected_anchor_ids: ['rf_rear_tile'],
          },
        },
      ],
    });

    // Caster at (2, 2):
    // - 5F (before buff): Reforge adds (1,2), base front_3x4 covers (2..5, 1..3) -> hits enemy_rear & enemy_self_tile, misses enemy_far (6,2)
    // - 10F: casts range_buff_cast (60F -> expires at 70F): adds (6,2), removes (2,2)
    // - 30F (during buff): hits enemy_rear (1,2) & enemy_far (6,2), misses enemy_self_tile (2,2)
    // - 80F (after expiry): restores to base + Reforge -> hits enemy_rear (1,2) & enemy_self_tile (2,2), misses enemy_far (6,2)
    const chart: ChartFile = ChartFileSchema.parse({
      id: 'range_test_chart',
      name: 'Range Test Chart',
      stage_id: stage.id,
      roster_id: roster.id,
      initial_positions: { range_tester: { x: 2, y: 2 } },
      commands: [
        { id: 'c_before', input_f: 5, sub_f: 0, actor: 'range_tester', action_id: 'range_sweep', purpose: 'action', tier: 'core' },
        { id: 'c_buff', input_f: 10, sub_f: 0, actor: 'range_tester', action_id: 'range_buff_cast', purpose: 'action', tier: 'core' },
        { id: 'c_during', input_f: 30, sub_f: 0, actor: 'range_tester', action_id: 'range_sweep', purpose: 'action', tier: 'core' },
        { id: 'c_after', input_f: 80, sub_f: 0, actor: 'range_tester', action_id: 'range_sweep', purpose: 'action', tier: 'core' },
      ],
      lint_config: { min_global_input_gap_f: 0 },
    });

    const dataset: GameDataset = {
      ...baseDataset,
      convicts: { ...baseDataset.convicts, [testConvict.id]: testConvict },
      stages: { ...baseDataset.stages, [stage.id]: stage },
      rosters: { ...baseDataset.rosters, [roster.id]: roster },
      charts: { ...baseDataset.charts, [chart.id]: chart },
    };

    const sim = buildTimeline(dataset, chart.id);
    const sweepHits = sim.events.filter(
      (ev): ev is Extract<(typeof sim.events)[number], { kind: 'effect_hit' }> =>
        ev.kind === 'effect_hit' && ev.actionId === 'range_sweep'
    );
    expect(sweepHits).toHaveLength(3);

    const hitBefore = sweepHits.find((e) => e.commandId === 'c_before')!;
    const hitDuring = sweepHits.find((e) => e.commandId === 'c_during')!;
    const hitAfter = sweepHits.find((e) => e.commandId === 'c_after')!;

    expect(hitBefore.targetEnemyIds.sort()).toEqual(['enemy_rear', 'enemy_self_tile']);
    expect(hitDuring.targetEnemyIds.sort()).toEqual(['enemy_far', 'enemy_rear']);
    expect(hitAfter.targetEnemyIds.sort()).toEqual(['enemy_rear', 'enemy_self_tile']);

    // Snapshot helpers at 5F / 30F / 80F
    const stBefore = getStateAt(sim, 5);
    const stDuring = getStateAt(sim, 30);
    const stAfter = getStateAt(sim, 80);

    const tilesBefore = posKeys(resolveSnapshotUnitAttackRangeTiles(dataset, roster, stBefore, 'range_tester'));
    const tilesDuring = posKeys(resolveSnapshotUnitAttackRangeTiles(dataset, roster, stDuring, 'range_tester'));
    const tilesAfter = posKeys(resolveSnapshotUnitAttackRangeTiles(dataset, roster, stAfter, 'range_tester'));

    expect(tilesBefore).toContain('1,2');
    expect(tilesBefore).toContain('2,2');
    expect(tilesBefore).not.toContain('6,2');

    expect(tilesDuring).toContain('1,2');
    expect(tilesDuring).not.toContain('2,2');
    expect(tilesDuring).toContain('6,2');

    expect(tilesAfter).toEqual(tilesBefore);
    expect(resolveSnapshotUnitAttackRange(dataset, roster, stDuring, 'range_tester').hasDynamicPatches).toBe(true);

    // Breakdown conditions (target_in_area: 'self_attack_range' and expr 'enemy_in_self_attack_range')
    const bdFarDuring = evaluateDamageBreakdown(
      stDuring,
      dataset.rules,
      dataset,
      'range_tester',
      'range_sweep',
      'enemy_far'
    );
    const bdFarAfter = evaluateDamageBreakdown(
      stAfter,
      dataset.rules,
      dataset,
      'range_tester',
      'range_sweep',
      'enemy_far'
    );
    const dmgBucketDuring = bdFarDuring.buckets.find((b) => b.bucketId === 'dmg_up')!;
    const atkBucketDuring = bdFarDuring.buckets.find((b) => b.bucketId === 'atk_pct')!;
    expect(dmgBucketDuring.entries.find((e) => e.modifierId === 'passive_in_self_range_decl')?.status).toBe('active');
    expect(atkBucketDuring.entries.find((e) => e.modifierId === 'passive_in_self_range_expr')?.status).toBe('active');

    const dmgBucketAfter = bdFarAfter.buckets.find((b) => b.bucketId === 'dmg_up')!;
    const atkBucketAfter = bdFarAfter.buckets.find((b) => b.bucketId === 'atk_pct')!;
    expect(dmgBucketAfter.entries.find((e) => e.modifierId === 'passive_in_self_range_decl')?.status).toBe('inactive_condition');
    expect(atkBucketAfter.entries.find((e) => e.modifierId === 'passive_in_self_range_expr')?.status).toBe('inactive_condition');

    // Lint runs cleanly with zero errors
    const lintIssues = lintTimeline(sim);
    expect(lintIssues.filter((i) => i.severity === 'error')).toHaveLength(0);
  });

  it('aligns bundled Reticle convicts (Bianca & EMP) attack_range and resolves Bianca self_attack_range dynamically', () => {
    const loaded = loadBundledDataset();
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    const dataset = loaded.data;
    const bianca = dataset.convicts.bianca;
    const emp = dataset.convicts.emp;

    expect(bianca?.attack_range).toBe('front_3x4');
    expect(emp?.attack_range).toBe('front_3x4');

    const biancaFocusStep = bianca?.actions.find((a) => a.id === 'bianca_focus')?.events[0];
    expect(biancaFocusStep?.area).toBe('self_attack_range');

    // Bianca without Reforge -> self_attack_range resolves to 12 tiles (front_3x4)
    const noReforge = resolveUnitReforge(bianca, undefined, dataset.reforgeExAnchors);
    const baseTiles = resolveAreaTiles('self_attack_range', {
      anchor: { x: 2, y: 2 },
      selfAttackRange: { convict: bianca, resolvedReforge: noReforge },
    });
    expect(baseTiles).toHaveLength(12);
    expect(
      isFootprintInArea(
        [
          { x: 4, y: 2 },
          { x: 5, y: 2 },
        ],
        'self_attack_range',
        {
          anchor: { x: 2, y: 2 },
          selfAttackRange: { convict: bianca, resolvedReforge: noReforge },
        }
      )
    ).toBe(true);
  });
});
