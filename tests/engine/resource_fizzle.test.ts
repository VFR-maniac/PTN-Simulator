// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { describe, expect, it } from 'vitest';
import { loadBundledDataset } from '../../src/data/loader.ts';
import {
  analyzeBattleResources,
  buildDamageLedger,
  buildTimeline,
  getResourceSnapshotAt,
  getStateAt,
  lintTimeline,
} from '../../src/engine/index.ts';
import type { GameDataset } from '../../src/schema/index.ts';
import { buildEasyReplayFeed } from '../../src/ui/easy_replay_feed.ts';
import { buildLogRows, buildTimelineLanes } from '../../src/ui/view_helpers.ts';

function cloneBundled(): GameDataset {
  const loaded = loadBundledDataset();
  if (!loaded.ok) {
    throw new Error(`Bundled dataset must be valid: ${JSON.stringify(loaded.issues)}`);
  }
  return structuredClone(loaded.data);
}

describe('Resource non-consumption and complete command fizzle (real-game parity)', () => {
  it('preserves standard EG without zeroing and completely fizzles damage, core break, buffs, marks, movement, and combat logs', () => {
    const ds = cloneBundled();
    const roster = ds.rosters.yakuzo_requiem6_roster!;
    // ラビリンス（攻撃回復型・移動伴うコア破壊必殺）とレクイエム（通常EG消費・凍結マーク＆ダメ）で同時検証
    const reqEntry = roster.entries.find((e) => e.convict_id === 'requiem')!;
    reqEntry.shackle = 0; // 開幕 EG 0
    reqEntry.crimebrands = [];

    // 離塵・ファルル・霽川を外し自然回復 1.0 EG/s の素状態へ（150F 時点で 10.0 EG < 必要 20 EG）
    roster.entries = [
      reqEntry,
      {
        convict_id: 'labyrinth',
        level: 90,
        shackle: 0,
        compliance_pct: 100,
        ecb_level: 0,
        skills: [10, 10, 10, 10],
        crimebrands: [],
        reconstructions: [],
      },
    ];
    ds.charts.yakuzo_requiem6_sample.initial_positions = {
      requiem: { x: 3, y: 2 },
      labyrinth: { x: 2, y: 2 },
    };
    ds.charts.yakuzo_requiem6_sample.commands = [
      {
        id: 'req_fizzle_150',
        input_f: 150,
        sub_f: 0,
        actor: 'requiem',
        action_id: 'req_ult3', // cost 20, dmg + 1 core + tearfire debuff + freeze
        target_pos: { x: 5, y: 2 },
        purpose: 'action',
        depends_on: [],
        tier: 'core',
      },
      {
        id: 'lab_fizzle_150',
        input_f: 150,
        sub_f: 1,
        actor: 'labyrinth',
        action_id: 'labyrinth_ult', // cost 20, moves_to_target: true, dmg + core
        target_pos: { x: 5, y: 2 },
        purpose: 'action',
        depends_on: [],
        tier: 'core',
      },
    ];

    const sim = buildTimeline(ds, 'yakuzo_requiem6_sample', 'ja');
    const res = analyzeBattleResources(sim);

    // 1. 構造化不発レコードが 2 件とも正確に返却される
    expect(sim.rejectedCommands).toHaveLength(2);
    expect(res.rejectedCommands).toEqual(sim.rejectedCommands);
    const reqRej = sim.rejectedCommands.find((r) => r.commandId === 'req_fizzle_150');
    expect(reqRej).toMatchObject({
      kind: 'unit_resource',
      actor: 'requiem',
      actionId: 'req_ult3',
      abs_f: 150,
      resource: 'energy',
      required: 20,
      available: 10,
      deficit: 10,
      reason: 'insufficient_resource',
    });

    // 2. EG 非消費（0 蒸発なし）：150F で 10.0 EG をそのまま維持し、165F で 11.0 EG へ自然回復継続
    expect(getResourceSnapshotAt(res, 150).units.requiem?.current).toBeCloseTo(10, 4);
    expect(getResourceSnapshotAt(res, 165).units.requiem?.current).toBeCloseTo(11, 4);
    expect(getResourceSnapshotAt(res, 150).units.labyrinth?.current).toBe(0);

    // 3. 完全不発：ダメージ・コアダメ・デバフ・マーク・移動・イベント一切ゼロ
    expect(
      sim.events.filter(
        (ev) =>
          ('commandId' in ev && (ev.commandId === 'req_fizzle_150' || ev.commandId === 'lab_fizzle_150')) ||
          (ev.kind === 'command_input' &&
            (ev.command.id === 'req_fizzle_150' || ev.command.id === 'lab_fizzle_150'))
      )
    ).toHaveLength(0);

    const ledger = buildDamageLedger(sim, ds.rules, ds, 'ja');
    expect(ledger.hits).toHaveLength(0);

    const st160 = getStateAt(sim, 160, 0);
    // コアは露出 4 のまま一切削られていない
    expect(st160.enemies.boss_yakuzo?.currentCores).toBe(4);
    expect(st160.enemies.boss_yakuzo?.coreState).toBe('exposed');
    expect(Object.keys(st160.enemies.boss_yakuzo?.marks ?? {})).toHaveLength(0);
    expect(st160.enemies.boss_yakuzo?.debuffs).toHaveLength(0);
    // ラビリンスの moves_to_target 移動も不発のため初期座標 (2,2) から動いていない
    expect(st160.allies.labyrinth?.pos).toEqual({ x: 2, y: 2 });

    // 4. 戦闘ログ（ログタブ・かんたんリプレイ）へ実行イベントや不発警告が一切残らない
    const logRows = buildLogRows(sim, ledger, undefined, 'ja');
    expect(logRows.some((r) => r.commandId === 'req_fizzle_150' || r.commandId === 'lab_fizzle_150')).toBe(false);
    const replayFeed = buildEasyReplayFeed(sim, ledger, undefined, 'ja');
    expect(replayFeed).toHaveLength(0);

    // 5. タイムライン上のレーンには控えめな不発ピン（isRejected: true）と不足内訳ツールチップが出る
    const lanes = buildTimelineLanes(sim, sim.timeLimitF, ledger, undefined, 'ja');
    const reqLane = lanes.find((l) => l.unitId === 'requiem');
    const rejPin = reqLane?.pins.find((p) => p.commandId === 'req_fizzle_150');
    expect(rejPin?.isRejected).toBe(true);
    expect(rejPin?.tooltip).toContain('150F');
    expect(rejPin?.tooltip).toContain('10');
    expect(rejPin?.tooltip).toContain('20');
  });

  it('fizzles periodic DoT (Lichen Departing Flame) completely when inspiration is insufficient while keeping current inspiration intact', () => {
    const ds = cloneBundled();
    const roster = ds.rosters.yakuzo_requiem6_roster!;
    const lic = roster.entries.find((e) => e.convict_id === 'lichen')!;
    lic.ecb_level = 1; // 開幕霊感 30 (< 必要 60)
    ds.charts.yakuzo_requiem6_sample.commands = [
      {
        id: 'lic_fizzle',
        input_f: 30,
        sub_f: 0,
        actor: 'lichen',
        action_id: 'lichen_ult',
        target_pos: { x: 5, y: 1 },
        purpose: 'action',
        depends_on: [],
        tier: 'core',
      },
    ];

    const sim = buildTimeline(ds, 'yakuzo_requiem6_sample', 'ja');
    const res = analyzeBattleResources(sim);
    expect(sim.rejectedCommands).toHaveLength(1);
    expect(sim.rejectedCommands[0]).toMatchObject({
      commandId: 'lic_fizzle',
      resource: 'inspiration',
      available: 30,
      required: 60,
      deficit: 30,
    });
    // 霊感値 30 は 0 にならずそのまま保持される
    expect(getResourceSnapshotAt(res, 30).units.lichen?.current).toBe(30);
    // 燃焼マークも周期 DoT ティックも一切発生しない
    expect(sim.events.some((ev) => ev.kind === 'effect_hit' && ev.isPeriodicDot)).toBe(false);
    expect(getStateAt(sim, 60, 0).enemies.boss_yakuzo?.marks.departing_flame).toBeUndefined();
  });

  it('preserves Chief EG and fizzles Empower / Overlimit completely when Chief EG is insufficient', () => {
    const ds = cloneBundled();
    ds.stages.black_abyss_yakuzo.initial_chief_energy = 2;
    ds.rosters.yakuzo_requiem6_roster!.chief_potestas = 'overlimit';
    // 限界突破ゲージを稼ぐ霽川を除き、L.L. のみにして P2 on_potestas 回能バフも非発火であることを検証
    ds.rosters.yakuzo_requiem6_roster!.entries = [
      {
        convict_id: 'll',
        level: 90,
        shackle: 0, // S3 (+1 Chief EG) なし -> 開幕局長 EG = 2
        compliance_pct: 100,
        ecb_level: 0,
        skills: [10, 10, 10, 10],
        crimebrands: [],
        reconstructions: [],
      },
    ];
    ds.charts.yakuzo_requiem6_sample.initial_positions = { ll: { x: 2, y: 2 } };
    ds.charts.yakuzo_requiem6_sample.commands = [
      {
        id: 'ol_fizzle_4',
        input_f: 20,
        sub_f: 0,
        actor: 'chief',
        action_id: 'overlimit',
        potestas_spend_eg: 4, // 必要 4 > 所持 2 -> 不発・局長 EG 2 維持
        purpose: 'action',
        depends_on: [],
        tier: 'core',
      },
      {
        id: 'emp_ok_1',
        input_f: 40,
        sub_f: 0,
        actor: 'chief',
        action_id: 'empower', // 必要 1 <= 所持 2 -> 正常発火 (2 -> 1)
        target_unit: 'll',
        target_pos: { x: 2, y: 2 },
        purpose: 'action',
        depends_on: [],
        tier: 'core',
      },
    ];

    const sim = buildTimeline(ds, 'yakuzo_requiem6_sample', 'ja');
    const res = analyzeBattleResources(sim);

    expect(sim.rejectedCommands).toHaveLength(1);
    expect(sim.rejectedCommands[0]).toMatchObject({
      kind: 'chief_energy',
      commandId: 'ol_fizzle_4',
      actor: 'chief',
      actionId: 'overlimit',
      available: 2,
      required: 4,
      deficit: 2,
    });
    // 20F 不発時: 局長 EG は 0 にならず 2 を維持、深層狂瞳バフなし、L.L. P2 on_potestas 回能バフも未発動
    expect(getResourceSnapshotAt(res, 20).chiefEnergy).toBe(2);
    expect(getResourceSnapshotAt(res, 20).units.ll?.energyRegenMultiplier).toBeCloseTo(1.0, 4);
    expect(getStateAt(sim, 25, 0).overlimitBuff).toBeNull();
    // 維持された局長 EG 2 を使って 40F の Empower は正常発火（2 -> 1）し、43F で L.L. へ +10 EG 供給
    expect(getResourceSnapshotAt(res, 40).chiefEnergy).toBe(1);
    expect(getResourceSnapshotAt(res, 40).units.ll?.energyRegenMultiplier).toBeCloseTo(1.2, 4);
    expect(getResourceSnapshotAt(res, 43).units.ll?.current).toBeGreaterThan(12);
  });

  it('converges causal chain fizzles when an upstream EG supplier (L.L. Ult) fizzles and starves downstream ally Ults', () => {
    const ds = cloneBundled();
    const roster = ds.rosters.yakuzo_requiem6_roster!;
    roster.chief_potestas = 'empower';
    roster.entries = [
      {
        convict_id: 'll',
        level: 90,
        shackle: 0, // 開幕 0 EG、必殺コスト 24 (Lv10)
        compliance_pct: 100,
        ecb_level: 0,
        skills: [10, 10, 10, 10],
        crimebrands: [],
        reconstructions: [],
      },
      {
        convict_id: 'requiem',
        level: 90,
        shackle: 0, // 開幕 0 EG、必殺コスト 20 -> 150F 時点で 10 EG のみ（L.L. の +12 供給があれば 22 >= 20 で撃てた）
        compliance_pct: 100,
        ecb_level: 0,
        skills: [10, 10, 10, 10],
        crimebrands: [],
        reconstructions: [],
      },
    ];
    ds.charts.yakuzo_requiem6_sample.initial_positions = {
      ll: { x: 2, y: 2 },
      requiem: { x: 3, y: 2 },
    };
    ds.charts.yakuzo_requiem6_sample.commands = [
      {
        id: 'll_supply_fizzle',
        input_f: 140, // 140F 時点で L.L. は 9.33 EG (< 24) -> 不発
        sub_f: 0,
        actor: 'll',
        action_id: 'll_ult',
        target_unit: 'requiem',
        purpose: 'action',
        depends_on: [],
        tier: 'core',
      },
      {
        id: 'req_downstream_fizzle',
        input_f: 150, // L.L. 供給 (+12) が来ないため 10.0 EG (< 20) -> 連鎖不発！
        sub_f: 0,
        actor: 'requiem',
        action_id: 'req_ult4',
        target_pos: { x: 5, y: 2 },
        purpose: 'action',
        depends_on: ['ll_supply_fizzle'],
        tier: 'core',
      },
    ];

    const sim = buildTimeline(ds, 'yakuzo_requiem6_sample', 'ja');
    const res = analyzeBattleResources(sim);

    // 固定点収束により、上流 L.L. 必殺と下流レクイエム必殺の両方が連鎖不発として正確に確定する
    expect(sim.rejectedCommands.map((r) => r.commandId)).toEqual([
      'll_supply_fizzle',
      'req_downstream_fizzle',
    ]);
    // どちらの EG も 0 潰しされず自然回復のまま維持される
    expect(getResourceSnapshotAt(res, 140).units.ll?.current).toBeCloseTo(140 / 15, 3);
    expect(getResourceSnapshotAt(res, 150).units.requiem?.current).toBeCloseTo(150 / 15, 3);
    // L.L. からの EG 供給イベントもレクイエムの着弾ダメージも 0 件
    expect(res.gainEvents.filter((g) => g.kind === 'effect_energy')).toHaveLength(0);
    expect(buildDamageLedger(sim, ds.rules, ds, 'ja').hits).toHaveLength(0);

    // 上流 L.L. が十分溜まったフレーム（360F = 24 EG）へ移動し、レクイエムも 370F（24.67+12 -> 20 EG）へ移すと連鎖全体が正常発火
    ds.charts.yakuzo_requiem6_sample.commands[0]!.input_f = 360;
    ds.charts.yakuzo_requiem6_sample.commands[1]!.input_f = 370;
    const simRecovered = buildTimeline(ds, 'yakuzo_requiem6_sample', 'ja');
    const resRecovered = analyzeBattleResources(simRecovered);

    expect(simRecovered.rejectedCommands).toHaveLength(0);
    // L.L. 360F で 24 -> 0 消費、362F で供給 (+12)、レクイエム 370F で 36.6667 (24.6667+12) -> 16.6667 へ規定コスト 20 のみ正確消費
    expect(getResourceSnapshotAt(resRecovered, 360).units.ll?.current).toBeCloseTo(0, 3);
    expect(resRecovered.gainEvents.filter((g) => g.kind === 'effect_energy')).toHaveLength(1);
    expect(getResourceSnapshotAt(resRecovered, 370).units.requiem?.current).toBeCloseTo(
      370 / 15 + 12 - 20,
      3
    );
    expect(buildDamageLedger(simRecovered, ds.rules, ds, 'ja').hits.length).toBeGreaterThan(0);
  });

  it('guarantees zero unintended fizzles and zero errors/warnings across all 3 bundled public charts', () => {
    const loaded = loadBundledDataset();
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) throw new Error('Bundled dataset failed');

    for (const chartId of ['yakuzo_requiem6_sample', 'starter6_sample', 'waves_sample']) {
      const sim = buildTimeline(loaded.data, chartId, 'ja');
      const res = analyzeBattleResources(sim);
      const diags = lintTimeline(sim, 'ja');

      expect(sim.rejectedCommands).toEqual([]);
      expect(res.resourceShortfalls).toEqual([]);
      expect(res.actionViolations).toEqual([]);
      expect(diags.filter((d) => d.severity === 'error' || d.severity === 'warning')).toEqual([]);
    }
  });
});
