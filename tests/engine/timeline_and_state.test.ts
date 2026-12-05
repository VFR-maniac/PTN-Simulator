// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { describe, expect, it } from 'vitest';
import {
  buildTimeline,
  compareEventOrder,
  formatElapsedTime,
  formatFramesAsClock,
  formatRemainingTime,
  getElapsedSeconds,
  getRemainingSeconds,
  getStateAt,
  resolveHitFrame,
} from '../../src/engine/index.ts';
import { loadClonedSampleDataset } from './fixtures.ts';

describe('15fps timeline resolution and state snapshots', () => {
  it('formats remaining and elapsed clocks in strict mm:ss.mm from integer centiseconds without 01:60.00 rollover bugs', () => {
    expect(getRemainingSeconds(92, 2250, 15)).toBe(143.87);
    expect(formatRemainingTime(0, 2250, 15)).toBe('02:30.00');
    expect(formatRemainingTime(92, 2250, 15)).toBe('02:23.87');
    expect(getRemainingSeconds(94, 2250, 15)).toBe(143.73);
    expect(formatRemainingTime(94, 2250, 15)).toBe('02:23.73');
    expect(formatRemainingTime(2250, 2250, 15)).toBe('00:00.00');
    // 超過（負値）は 00:00.00 へ安全クランプ
    expect(formatRemainingTime(2300, 2250, 15)).toBe('00:00.00');

    expect(getElapsedSeconds(90, 15)).toBe(6);
    expect(formatElapsedTime(0, 15)).toBe('00:00.00');
    expect(formatElapsedTime(90, 15)).toBe('00:06.00');
    expect(formatElapsedTime(92, 15)).toBe('00:06.13');

    // 繰り上がり境界テスト（59.996s が 01:60.00 にならず 02:00.00 へ繰り上がること）
    expect(formatFramesAsClock(119996, 1000)).toBe('02:00.00');
    expect(formatFramesAsClock(35999, 300)).toBe('02:00.00');
    expect(formatFramesAsClock(900, 15)).toBe('01:00.00');
    expect(formatFramesAsClock(-15, 15)).toBe('00:00.00');
    expect(formatFramesAsClock(-15, 15, { allowNegative: true })).toBe('-00:01.00');
  });

  it('expands yakuzo_sample fal_ecb (max_seq=2) into 92F and 94F with strict pri 20 -> 30 -> 40 order and core transitions', () => {
    const dataset = loadClonedSampleDataset();
    const sim = buildTimeline(dataset, 'yakuzo_sample', 'ja', { skipResourceFizzle: true });

    const falEcbHits = sim.events.filter(
      (ev): ev is Extract<typeof ev, { kind: 'effect_hit' }> =>
        ev.kind === 'effect_hit' && ev.commandId === 'cmd_2'
    );

    // max_seq: 2 により 92F(1爆目) と 94F(2爆目) のみ展開され、96F(3爆目) は展開されない
    const hitFrames = Array.from(new Set(falEcbHits.map((e) => e.abs_f)));
    expect(hitFrames).toEqual([92, 94]);
    expect(formatRemainingTime(92, sim.timeLimitF, sim.fps)).toBe('02:23.87');
    expect(formatRemainingTime(94, sim.timeLimitF, sim.fps)).toBe('02:23.73');
    expect(falEcbHits.some((e) => e.seq === 3)).toBe(false);

    // 92F 内では dmg(20) -> core(30) -> mark(40) の昇順が厳密に保たれる
    const hitsAt92 = falEcbHits.filter((e) => e.abs_f === 92);
    expect(hitsAt92.map((e) => [e.effect.type, e.priority])).toEqual([
      ['dmg', 20],
      ['core', 30],
      ['mark', 40],
    ]);

    // 90F コア露出直後: boss_yakuzo は exposed (4コア)
    const state90 = getStateAt(sim, 90);
    expect(state90.enemies.boss_yakuzo?.coreState).toBe('exposed');
    expect(state90.enemies.boss_yakuzo?.currentCores).toBe(4);
    expect(state90.enemies.boss_yakuzo?.marks.freeze_mark).toBeUndefined();

    // 92F の dmg(20) 評価時点: まだ freeze_mark 未付与、残コア 4
    const state92Dmg = getStateAt(sim, 92, 0, { maxPriority: 20 });
    expect(state92Dmg.enemies.boss_yakuzo?.marks.freeze_mark).toBeUndefined();
    expect(state92Dmg.enemies.boss_yakuzo?.currentCores).toBe(4);
    expect(state92Dmg.enemies.boss_yakuzo?.coreState).toBe('exposed');

    // 92F 終了時点（mark(40) 処理後）: freeze_mark 付与済み (1スタック)、残コア 2
    const state92End = getStateAt(sim, 92);
    expect(state92End.enemies.boss_yakuzo?.marks.freeze_mark?.stacks).toBe(1);
    expect(state92End.enemies.boss_yakuzo?.currentCores).toBe(2);
    expect(state92End.enemies.boss_yakuzo?.coreState).toBe('exposed');

    // 94F の 2爆目 dmg(20) 評価時点: freeze_mark 付与済み、まだ残コア 2
    const state94Dmg = getStateAt(sim, 94, 0, { maxPriority: 20 });
    expect(state94Dmg.enemies.boss_yakuzo?.marks.freeze_mark?.stacks).toBe(1);
    expect(state94Dmg.enemies.boss_yakuzo?.currentCores).toBe(2);

    // 94F 終了時点: 2爆目破核で残コア 4 -> 2 -> 0 となり即座に broken 遷移 (break_duration_f=150)
    const state94End = getStateAt(sim, 94);
    expect(state94End.enemies.boss_yakuzo?.coreState).toBe('broken');
    expect(state94End.enemies.boss_yakuzo?.currentCores).toBe(0);
    expect(state94End.enemies.boss_yakuzo?.breakRemainingF).toBe(150);
    expect(state94End.enemies.boss_yakuzo?.marks.freeze_mark?.stacks).toBe(2);

    // 244F (94 + 150) でブレイク終了し hidden へ復帰
    const state244 = getStateAt(sim, 244);
    expect(state244.enemies.boss_yakuzo?.coreState).toBe('hidden');
    expect(state244.enemies.boss_yakuzo?.breakRemainingF).toBe(0);

    // ランダムシーク・巻き戻しの決定論性確認
    expect(getStateAt(sim, 92)).toEqual(state92End);
  });

  it('preserves last_ult_id across switch actions and interpolates enemy movement paths', () => {
    const dataset = loadClonedSampleDataset();
    const sim = buildTimeline(dataset, 'yakuzo_sample', 'ja', { skipResourceFizzle: true });

    // 72F req_ult4 入力で lastUltId = 'req_ult4'、76F req_switch (category: switch) でも上書きされない
    expect(getStateAt(sim, 71).allies.requiem?.lastUltId).toBeNull();
    expect(getStateAt(sim, 72).allies.requiem?.lastUltId).toBe('req_ult4');
    expect(getStateAt(sim, 76).allies.requiem?.lastUltId).toBe('req_ult4');

    // mob_1: appear_f=45, targetable_f=52, path=(7,2)@45F -> (6,2)@105F
    const state40 = getStateAt(sim, 40);
    expect(state40.enemies.mob_1?.appeared).toBe(false);
    expect(state40.enemies.mob_1?.targetable).toBe(false);

    const state48 = getStateAt(sim, 48);
    expect(state48.enemies.mob_1?.appeared).toBe(true);
    expect(state48.enemies.mob_1?.targetable).toBe(false);

    const state75 = getStateAt(sim, 75);
    expect(state75.enemies.mob_1?.appeared).toBe(true);
    expect(state75.enemies.mob_1?.targetable).toBe(true);
    expect(state75.enemies.mob_1?.pos.x).toBeCloseTo(6.5, 5);
    expect(state75.enemies.mob_1?.pos.y).toBeCloseTo(2, 5);

    // boss_yakuzo (4x5 at 4,0 / x=4..7, y=0..4 / allow_ally_overlap: true) の占有フットプリント確認
    const expectedYakuzoFootprint = [];
    for (let x = 4; x <= 7; x += 1) {
      for (let y = 0; y <= 4; y += 1) {
        expectedYakuzoFootprint.push({ x, y });
      }
    }
    expect(state75.enemies.boss_yakuzo?.footprint).toEqual(expectedYakuzoFootprint);
    expect(state75.enemies.boss_yakuzo?.allowAllyOverlap).toBe(true);
    expect(state75.enemies.boss_yakuzo?.footprintDims).toEqual({ w: 4, h: 5 });
  });

  it('resolves axis_scan, distance (euclidean/manhattan), override_hit_f, and sub_f time-stop ordering', () => {
    // axis_scan: input_f=10, start_x=0, base_f=5, f_per_col=1.5, target.x=3 => 10 + round(5 + 4.5) = 20
    expect(
      resolveHitFrame(
        { mode: 'axis_scan', start_x: 0, base_f: 5, f_per_col: 1.5 },
        10,
        { x: 1, y: 1 },
        { x: 3, y: 2 }
      )
    ).toBe(20);

    // distance (euclidean): (1,1) -> (4,5) = dist 5, f_per_tile=1.5 => 7.5
    expect(
      resolveHitFrame(
        { mode: 'distance', base_f: 3, metric: 'euclidean', f_per_tile: 1.5, rounding: 'ceil' },
        20,
        { x: 1, y: 1 },
        { x: 4, y: 5 }
      )
    ).toBe(31); // 20 + 3 + ceil(7.5)=8

    // distance (manhattan): (1,1) -> (4,5) = dist 7, f_per_tile=1.5 => 10.5
    expect(
      resolveHitFrame(
        { mode: 'distance', base_f: 2, metric: 'manhattan', f_per_tile: 1.5, rounding: 'floor' },
        20,
        { x: 1, y: 1 },
        { x: 4, y: 5 }
      )
    ).toBe(32); // 20 + 2 + floor(10.5)=10

    // override_hit_f 優先
    expect(
      resolveHitFrame(
        { mode: 'distance', base_f: 2, metric: 'manhattan', f_per_tile: 1.5, rounding: 'floor' },
        20,
        { x: 1, y: 1 },
        { x: 4, y: 5 },
        99
      )
    ).toBe(99);

    // タイムライン展開上でも override_hit_f と sub_f ソート順が厳密に守られること
    const dataset = loadClonedSampleDataset();
    dataset.charts.yakuzo_sample.commands = [
      {
        id: 'ts_2',
        input_f: 50,
        sub_f: 2,
        actor: 'requiem',
        action_id: 'req_switch',
        purpose: 'action',
        depends_on: [],
        tier: 'core',
      },
      {
        id: 'ts_1',
        input_f: 50,
        sub_f: 1,
        actor: 'falulu',
        action_id: 'fal_ecb',
        purpose: 'action',
        target_pos: { x: 6, y: 1 },
        max_seq: 1,
        override_hit_f: 111,
        depends_on: [],
        tier: 'core',
      },
    ];

    const sim = buildTimeline(dataset, 'yakuzo_sample', 'ja', { skipResourceFizzle: true });
    const cmdInputs = sim.events.filter(
      (ev): ev is Extract<typeof ev, { kind: 'command_input' }> => ev.kind === 'command_input'
    );
    expect(cmdInputs.map((c) => `${c.command.id}@${c.abs_f}.${c.sub_f}`)).toEqual([
      'ts_1@50.1',
      'ts_2@50.2',
    ]);

    const overrideHits = sim.events.filter(
      (ev): ev is Extract<typeof ev, { kind: 'effect_hit' }> =>
        ev.kind === 'effect_hit' && ev.commandId === 'ts_1'
    );
    expect(overrideHits.every((h) => h.abs_f === 111)).toBe(true);

    // compareEventOrder 厳密ソート確認
    const keys = [
      { abs_f: 50, sub_f: 2, priority: 10, seqOrder: 1 },
      { abs_f: 50, sub_f: 1, priority: 40, seqOrder: 2 },
      { abs_f: 50, sub_f: 1, priority: 20, seqOrder: 3 },
      { abs_f: 49, sub_f: 3, priority: 50, seqOrder: 4 },
    ].sort(compareEventOrder);
    expect(keys.map((k) => `${k.abs_f}.${k.sub_f}:${k.priority}`)).toEqual([
      '49.3:50',
      '50.1:20',
      '50.1:40',
      '50.2:10',
    ]);
  });

  it('filters actions/passives when roster shackle or ecb_level does not satisfy requires', () => {
    const dataset = loadClonedSampleDataset();
    // ファルルを0枷へ変更 -> 2枷/5枷パッシブ (fal_s2_atk / fal_s5_atk) が除外・未適用理由付き記録され、0枷解放の P1 (fal_p1_sanctuary) は有効維持されること
    const falEntry = dataset.rosters.sample_roster.entries.find((e) => e.convict_id === 'falulu');
    if (falEntry) {
      falEntry.shackle = 0;
    }
    // fal_ecb 2爆目に min_shackle: 2 を追加してスキップ記録を確認
    const falEcb = dataset.convicts.falulu.actions.find((a) => a.id === 'fal_ecb');
    if (falEcb?.events[1]) {
      falEcb.events[1].requires = { min_shackle: 2 };
    }

    const sim = buildTimeline(dataset, 'yakuzo_sample', 'ja', { skipResourceFizzle: true });
    expect(sim.skippedSteps.some((s) => s.commandId === 'cmd_2' && s.seq === 2)).toBe(true);
    const snap = getStateAt(sim, 0);
    expect(snap.allies.falulu?.activePassives.some((p) => p.id === 'fal_p1_sanctuary')).toBe(true);
    expect(snap.allies.falulu?.activePassives.some((p) => p.id === 'fal_s2_atk')).toBe(false);
    expect(snap.allies.falulu?.activePassives.some((p) => p.id === 'fal_s5_atk')).toBe(false);
    expect(
      snap.allies.falulu?.inactivePassives.some((p) => p.modifier.id === 'fal_s2_atk')
    ).toBe(true);
    expect(
      snap.allies.falulu?.inactivePassives.some((p) => p.modifier.id === 'fal_s5_atk')
    ).toBe(true);
  });
});
