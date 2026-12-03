// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { describe, expect, it } from 'vitest';
import {
  buildDamageLedger,
  buildTimeline,
  summarizeEnemyDamageAt,
} from '../../src/engine/index.ts';
import { loadClonedSampleDataset } from './fixtures.ts';

describe('DamageLedger pre-aggregation and cumulative summary (damage_ledger.ts)', () => {
  it('pre-aggregates yakuzo_sample hits at 92F, 94F, 96F, and 101F with monotonic accumulation and 100% caster shares', () => {
    const dataset = loadClonedSampleDataset();
    const sim = buildTimeline(dataset, 'yakuzo_sample');
    const ledger = buildDamageLedger(sim, dataset.rules, dataset);

    // ダメージ発生ユニークフレームは 92F, 94F, 96F, 101F の 4 時点
    expect(ledger.damageFrames).toEqual([
      { abs_f: 92, sub_f: 0 },
      { abs_f: 94, sub_f: 0 },
      { abs_f: 96, sub_f: 0 },
      { abs_f: 101, sub_f: 0 },
    ]);

    const bossHits = ledger.hits.filter((h) => h.targetEnemyId === 'boss_yakuzo');
    expect(bossHits).toHaveLength(4);
    expect(bossHits.map((h) => h.absF)).toEqual([92, 94, 96, 101]);

    // 単発実効倍率の厳密検証（すべて着弾時点 pri<=20 で評価）
    // 92F: 12.0 * 1.24 = 14.88 (未凍結・未ブレイク)
    expect(bossHits[0]?.casterId).toBe('falulu');
    expect(bossHits[0]?.effectiveMultiplier).toBeCloseTo(14.88, 5);
    expect(bossHits[0]?.isCoreBrokenAtHit).toBe(false);
    expect(bossHits[0]?.mode).toBe('multiplier_only');

    // 94F: 12.0 * 1.49 * 1.25 = 22.35 (凍結済み・pri=30破核前のため未ブレイク)
    expect(bossHits[1]?.casterId).toBe('falulu');
    expect(bossHits[1]?.effectiveMultiplier).toBeCloseTo(22.35, 5);
    expect(bossHits[1]?.isCoreBrokenAtHit).toBe(false);

    // 96F: 12.0 * 1.49 * 1.25 * 1.15 * 1.50 = 38.55375 (凍結＋ブレイク＋交錯共鳴)
    expect(bossHits[2]?.casterId).toBe('requiem');
    expect(bossHits[2]?.effectiveMultiplier).toBeCloseTo(38.55375, 5);
    expect(bossHits[2]?.isCoreBrokenAtHit).toBe(true);
    expect(bossHits[2]?.damageTags).toEqual(expect.arrayContaining(['burn', 'magic', 'ult', 'skill']));

    // 101F: 2発目 req_ult4 も同一状態のため 38.55375
    expect(bossHits[3]?.casterId).toBe('requiem');
    expect(bossHits[3]?.effectiveMultiplier).toBeCloseTo(38.55375, 5);
    expect(bossHits[3]?.isCoreBrokenAtHit).toBe(true);

    // 0F 時点: ゼロ安全返却（NaN や未定義オブジェクトにならないこと）
    const sum0 = summarizeEnemyDamageAt(ledger, 0, 0);
    expect(sum0.totalEffectiveMultiplier).toBe(0);
    expect(sum0.totalHitCount).toBe(0);
    expect(sum0.hitsAtCurrentFrame).toEqual([]);
    const boss0 = sum0.byEnemy.boss_yakuzo;
    expect(boss0?.totalEffectiveMultiplier).toBe(0);
    expect(boss0?.hitCount).toBe(0);
    expect(boss0?.byCaster).toEqual([]);
    expect(boss0?.hitsAtCurrentFrame).toEqual([]);
    expect(boss0?.recentHits).toEqual([]);
    expect(boss0?.allHits).toHaveLength(4);

    // 92F -> 94F -> 95F(非着弾F) -> 96F -> 101F の単調増加検証
    const sum92 = summarizeEnemyDamageAt(ledger, 92, 0).byEnemy.boss_yakuzo;
    const sum94 = summarizeEnemyDamageAt(ledger, 94, 0).byEnemy.boss_yakuzo;
    const sum95 = summarizeEnemyDamageAt(ledger, 95, 0).byEnemy.boss_yakuzo;
    const sum96 = summarizeEnemyDamageAt(ledger, 96, 0).byEnemy.boss_yakuzo;
    const sum101 = summarizeEnemyDamageAt(ledger, 101, 0).byEnemy.boss_yakuzo;

    expect(sum92?.totalEffectiveMultiplier).toBeCloseTo(14.88, 5);
    expect(sum92?.hitCount).toBe(1);
    expect(sum92?.hitsAtCurrentFrame).toHaveLength(1);

    expect(sum94?.totalEffectiveMultiplier).toBeCloseTo(37.23, 5);
    expect(sum94?.hitCount).toBe(2);
    expect(sum94?.hitsAtCurrentFrame).toHaveLength(1);

    // 95F は非着弾フレームなので累積維持・hitsAtCurrentFrame は空
    expect(sum95?.totalEffectiveMultiplier).toBeCloseTo(37.23, 5);
    expect(sum95?.hitsAtCurrentFrame).toHaveLength(0);

    // 96F 時点: 75.78375 (3 Hit)、レクイエム 50.87% / ファルル 49.13% で合計 100%
    expect(sum96?.totalEffectiveMultiplier).toBeCloseTo(75.78375, 5);
    expect(sum96?.hitCount).toBe(3);
    expect(sum96?.hitsAtCurrentFrame).toHaveLength(1);
    expect(sum96?.byCaster).toHaveLength(2);
    expect(sum96?.byCaster[0]?.casterId).toBe('requiem');
    expect(sum96?.byCaster[0]?.totalEffectiveMultiplier).toBeCloseTo(38.55375, 5);
    expect(sum96?.byCaster[1]?.casterId).toBe('falulu');
    expect(sum96?.byCaster[1]?.totalEffectiveMultiplier).toBeCloseTo(37.23, 5);
    const shareSum96 = (sum96?.byCaster ?? []).reduce((acc, c) => acc + c.sharePct, 0);
    expect(shareSum96).toBeCloseTo(100, 2);

    // 101F 時点: 114.3375 (4 Hit)、レクイエム 77.1075 / ファルル 37.23、合計 100%
    expect(sum101?.totalEffectiveMultiplier).toBeCloseTo(114.3375, 5);
    expect(sum101?.hitCount).toBe(4);
    expect(sum101?.recentHits).toHaveLength(4);
    const shareSum101 = (sum101?.byCaster ?? []).reduce((acc, c) => acc + c.sharePct, 0);
    expect(shareSum101).toBeCloseTo(100, 2);

    // 単調増加性の明示確認
    const v0 = boss0?.totalEffectiveMultiplier ?? -1;
    const v92 = sum92?.totalEffectiveMultiplier ?? -1;
    const v94 = sum94?.totalEffectiveMultiplier ?? -1;
    const v96 = sum96?.totalEffectiveMultiplier ?? -1;
    const v101 = sum101?.totalEffectiveMultiplier ?? -1;
    expect(v0).toBeLessThan(v92);
    expect(v92).toBeLessThan(v94);
    expect(v94).toBeLessThan(v96);
    expect(v96).toBeLessThan(v101);
  });

  it('skips untargetable enemies before targetable_f when constructing damage hits', () => {
    const dataset = loadClonedSampleDataset();
    // mob_1 は appear_f=45, targetable_f=52。47F入力(51F着弾)の req_ult1 を投入しても mob_1 へは未索敵のため着弾計上しない
    dataset.charts.yakuzo_sample.commands = [
      {
        id: 'early_ult1',
        input_f: 47,
        sub_f: 0,
        actor: 'requiem',
        action_id: 'req_ult1',
        purpose: 'action',
        depends_on: [],
        tier: 'core',
      },
    ];
    const sim = buildTimeline(dataset, 'yakuzo_sample');
    const ledger = buildDamageLedger(sim, dataset.rules, dataset);

    expect(ledger.hits.some((h) => h.targetEnemyId === 'boss_yakuzo' && h.absF === 51)).toBe(true);
    expect(ledger.hits.some((h) => h.targetEnemyId === 'mob_1')).toBe(false);
  });
});
