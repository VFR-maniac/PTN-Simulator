// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { describe, expect, it } from 'vitest';
import { loadBundledDataset } from '../../src/data/loader.ts';
import { ConvictSchema } from '../../src/schema/index.ts';

describe('Sample YAML dataset validation', () => {
  it('loads and validates all bundled 5-layer YAML files with zero integrity issues', () => {
    const result = loadBundledDataset();
    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error(`Expected valid dataset, got issues: ${JSON.stringify(result.issues)}`);
    }

    const { data } = result;

    // 1. Rules
    expect(data.rules.fps).toBe(15);
    expect(data.rules.buckets.length).toBeGreaterThanOrEqual(8);
    expect(data.rules.tag_implications).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ tag: 'burn', implies: ['magic'], default_defense_kind: 'magic' }),
        expect.objectContaining({ tag: 'freeze', implies: ['magic'], default_defense_kind: 'magic' }),
        expect.objectContaining({
          tag: 'wind_erosion',
          implies: ['physical'],
          default_defense_kind: 'physical',
        }),
      ])
    );

    // 2. Master — Convicts
    const requiem = data.convicts.requiem;
    expect(requiem).toBeDefined();
    expect(requiem.ecb?.action_id).toBe('req_ecb');
    const reqUlt4 = requiem.actions.find((a) => a.id === 'req_ult4');
    expect(reqUlt4?.cancel_guard_f).toBe(24);
    expect(reqUlt4?.cancel_mode).toBe('movement_switch_cancel');
    const reqEcb = requiem.actions.find((a) => a.id === 'req_ecb');
    expect(reqEcb?.reset_on_enter).toBe(false);
    expect(reqEcb?.uses_per_battle).toBe(1);

    const falulu = data.convicts.falulu;
    expect(falulu).toBeDefined();
    const falEcb = falulu.actions.find((a) => a.id === 'fal_ecb');
    expect(falEcb?.events).toHaveLength(3);
    expect(falEcb?.events.map((step) => (step.timing.mode === 'fixed' ? step.timing.offset_f : -1))).toEqual([
      5, 7, 9,
    ]);
    for (const step of falEcb?.events ?? []) {
      const typesAndPris = step.effects.map((e) => [e.type, e.pri]);
      expect(typesAndPris).toEqual([
        ['dmg', 20],
        ['core', 30],
        ['mark', 40],
      ]);
    }
    const firstHit = falEcb?.events[0]?.effects[0];
    const secondHit = falEcb?.events[1]?.effects[0];
    expect(firstHit?.type === 'dmg' && firstHit.damage_tags.includes('ecb_buffed')).toBe(false);
    expect(secondHit?.type === 'dmg' && secondHit.damage_tags.includes('ecb_buffed')).toBe(true);

    // 3. Master — Crimebrands, Chief Potestas, Modules
    expect(Object.keys(data.crimebrands)).toEqual(
      expect.arrayContaining(['advent', 'mob_syndicate', 'belltower', 'embrace_of_the_dead'])
    );
    expect(Object.keys(data.chiefPotestas)).toEqual(
      expect.arrayContaining(['empower', 'last_stand'])
    );
    expect(Object.keys(data.modules)).toEqual(expect.arrayContaining(['abyss_magic_surge']));

    // 4. Stages
    const stage = data.stages.black_abyss_yakuzo;
    expect(stage).toBeDefined();
    expect(stage.grid.cols).toBe(8);
    expect(stage.grid.rows).toBe(5);
    expect(stage.time_limit_f).toBe(2250);
    const boss = stage.enemies.find((e) => e.instance_id === 'boss_yakuzo');
    expect(boss?.size).toBe('4x5');
    expect(boss?.footprint).toEqual({ w: 4, h: 5 });
    expect(boss?.allow_ally_overlap).toBe(true);
    expect(boss?.spawn.pos).toEqual({ x: 4, y: 0 });
    expect(boss?.stat_grades?.hp).toBe('S');
    expect(boss?.stats).toEqual({ hp: null, def: 600, mdf: 600 });
    expect(boss?.core_spec.has_core).toBe(true);
    expect(boss?.core_spec.initial_state).toBe('hidden');
    expect(boss?.core_spec.expose_events[0]).toMatchObject({
      clock: 'stage_f',
      at_f: 90,
      count: 4,
    });

    const mob = stage.enemies.find((e) => e.instance_id === 'mob_1');
    expect(mob?.spawn.appear_f).toBe(45);
    expect(mob?.spawn.targetable_f).toBe(52);
    expect(mob?.path).toEqual(
      expect.arrayContaining([expect.objectContaining({ f: 105, pos: { x: 6, y: 2 } })])
    );

    // 5. Rosters & Charts（旧 2 名プリセットは公開バンドルから除去済み、公開 3 チャート・2 編成を検証）
    expect(data.rosters.sample_roster).toBeUndefined();
    expect(data.charts.yakuzo_sample).toBeUndefined();

    const req6Roster = data.rosters.yakuzo_requiem6_roster;
    expect(req6Roster?.entries).toHaveLength(6);
    expect(req6Roster?.entries.find((e) => e.convict_id === 'requiem')?.shackle).toBe(5);
    expect(req6Roster?.entries.find((e) => e.convict_id === 'falulu')?.shackle).toBe(3);

    const req6Chart = data.charts.yakuzo_requiem6_sample;
    expect(req6Chart).toBeDefined();
    expect(req6Chart.commands.length).toBeGreaterThanOrEqual(10);
    expect(req6Chart.commands.find((c) => c.id === 'cmd_7')?.max_seq).toBe(2);
    expect(req6Chart.commands.find((c) => c.id === 'cmd_5')?.purpose).toBe('cancel');

    const starterRoster = data.rosters.starter6_roster;
    expect(starterRoster?.entries).toHaveLength(6);
    expect(data.charts.starter6_sample).toBeDefined();
    expect(data.charts.waves_sample).toBeDefined();
    expect(data.charts.waves_sample.roster_id).toBe('yakuzo_requiem6_roster');
  });

  it('supports future-extension schema primitives without stripping fields', () => {
    const parsed = ConvictSchema.safeParse({
      id: 'ext_probe',
      name: '拡張検証ユニット',
      code: { raw: 'DIM-S-001', prefix: 'DIM', number: '001' },
      rarity: 'S',
      tendency: 'catalyst',
      combat_tags: ['summon', 'crit_enable'],
      profile: {
        height_cm: 168,
        gender: 'female',
        birthplace: 'syndicate',
        trait: null,
        faction: 'independent',
        birthday: '05-12',
      },
      passives: [
        {
          id: 'mod_transfer',
          label: 'ステ変換＆クリティカル解放検証',
          scope: 'ally',
          bucket: 'atk_pct',
          max_group: 'elem_resonance',
          stat_transfer: {
            stat_basis: 'base_atk',
            eval_mode: 'snapshot_on_cast',
            ratio: 0.35,
            cap_ratio: 0.6,
          },
          enable_crit_filter: "'skill' in event.damage_tags",
        },
      ],
      actions: [
        {
          id: 'ext_scan_ult',
          name: 'スキャン・飛翔体・召喚・時停',
          category: 'ult',
          events: [
            {
              seq: 1,
              timing: { mode: 'axis_scan', start_x: 0, base_f: 5, f_per_col: 2 },
              effects: [{ type: 'time_stop', auto_sequence: ['ext_scan_ult'], scale: 1.0 }],
            },
            {
              seq: 2,
              timing: {
                mode: 'distance',
                base_f: 3,
                metric: 'euclidean',
                f_per_tile: 1.5,
                rounding: 'ceil',
              },
              effects: [
                {
                  type: 'summon',
                  summon_id: 'probe_doll',
                  label: '召喚ユニット',
                  faction: 'ally',
                  inherit: {
                    stats: 'snapshot',
                    modifiers: 'snapshot',
                    exclude_tags: ['self_only'],
                  },
                },
              ],
            },
          ],
        },
      ],
      listeners: [
        {
          id: 'on_core_broken_hook',
          on: 'CORE_BROKEN',
          icd_f: 15,
          emit: { delay_f: 0, action_id: 'ext_scan_ult' },
        },
      ],
      reconstructions: [
        {
          node_id: 'rec_node_a',
          name: '再構築ノードA',
          slot: 'slot_1',
          patches: [{ target_action: 'ext_scan_ult', override: { energy_cost: 20 } }],
        },
      ],
    });

    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.listeners).toHaveLength(1);
      expect(parsed.data.reconstructions).toHaveLength(1);
      expect(parsed.data.passives[0]?.stat_transfer?.eval_mode).toBe('snapshot_on_cast');
    }
  });
});
