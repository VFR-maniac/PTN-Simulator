// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { describe, expect, it } from 'vitest';
import {
  buildTimeline,
  evaluateDamageBreakdown,
  getStateAt,
} from '../../src/engine/index.ts';
import { loadClonedSampleDataset } from './fixtures.ts';

describe('Damage breakdown evaluation (breakdown.ts)', () => {
  it('traces multiplier progression and active/inactive transitions across 92F, 94F, and 96F', () => {
    const dataset = loadClonedSampleDataset();
    const sim = buildTimeline(dataset, 'yakuzo_sample', 'ja', { skipResourceFizzle: true });

    // 92F dmg(20) 評価時点: 未ブレイク・freeze_mark 未付与
    const state92Dmg = getStateAt(sim, 92, 0, { maxPriority: 20 });
    const bd92 = evaluateDamageBreakdown(
      state92Dmg,
      dataset.rules,
      dataset,
      'falulu',
      'fal_ecb',
      'boss_yakuzo',
      { seq: 1 }
    );

    expect(bd92.mode).toBe('multiplier_only'); // boss_yakuzo の stats.hp/def/mdf が null
    expect(bd92.baseMultiplier).toBe(24.0);
    // fal_s2_atk (+0.05, Falulu S3) * req_s2_elem_vuln (+0.24) => 24.0 * 1.05 * 1.24 = 31.248
    expect(bd92.totalEffectiveMultiplier).toBeCloseTo(31.248, 5);

    const elemVuln92 = bd92.buckets.find((b) => b.bucketId === 'elemental_vuln');
    expect(elemVuln92?.effectiveValue).toBeCloseTo(1.24, 5);
    expect(
      elemVuln92?.entries.find((e) => e.sourceUnitId === 'falulu')?.status
    ).toBe('inactive_condition');

    const dmgTaken92 = bd92.buckets.find((b) => b.bucketId === 'dmg_taken_up');
    expect(dmgTaken92?.effectiveValue).toBe(1.0);
    expect(dmgTaken92?.entries[0]?.status).toBe('inactive_condition');
    expect(dmgTaken92?.entries[0]?.reason).toContain('freeze_mark');

    const coreBreak92 = bd92.buckets.find((b) => b.bucketId === 'core_break_mul');
    expect(coreBreak92?.effectiveValue).toBe(1.0);
    expect(coreBreak92?.entries[0]?.status).toBe('inactive_condition');
    expect(coreBreak92?.entries[0]?.reason).toContain('残コア 4');

    // 94F 終了時点（freeze_mark 2層付与済み・コアブレイク済み）
    const state94Broken = getStateAt(sim, 94);
    const bd94 = evaluateDamageBreakdown(
      state94Broken,
      dataset.rules,
      dataset,
      'falulu',
      'fal_ecb',
      'boss_yakuzo',
      { seq: 2 }
    );
    // atk_pct: 1.05 (S2), elemental_vuln: 1 + 0.24 + 0.50 = 1.74, dmg_taken_up: 1 + 2 * 0.072 = 1.144, core_break_mul: 1.50
    // 24.0 * 1.05 * 1.74 * 1.144 * 1.50 = 75.243168
    expect(bd94.totalEffectiveMultiplier).toBeCloseTo(75.243168, 5);
    expect(bd94.buckets.find((b) => b.bucketId === 'core_break_mul')?.entries[0]?.status).toBe(
      'active'
    );
    expect(bd94.buckets.find((b) => b.bucketId === 'dmg_taken_up')?.entries[0]?.status).toBe(
      'active'
    );

    // 96F レクイエム req_ult4（burn タグ＋freeze_mark 2層付与済み＋ブレイク済み）
    const state96 = getStateAt(sim, 96);
    const bd96Req = evaluateDamageBreakdown(
      state96,
      dataset.rules,
      dataset,
      'requiem',
      'req_ult4',
      'boss_yakuzo'
    );
    // elemental_vuln(req_s2 1.24 のみ、fal_p2 被凍結は burn 非適用) * dmg_taken_up(1.144) * independent_mul(1.15) * core_break_mul(1.50)
    // 12.0 * 1.24 * 1.144 * 1.15 * 1.50 = 29.364192
    expect(bd96Req.totalEffectiveMultiplier).toBeCloseTo(29.364192, 5);
    const ind96 = bd96Req.buckets.find((b) => b.bucketId === 'independent_mul');
    expect(ind96?.entries.find((e) => e.label.includes('交錯共鳴'))?.status).toBe('active');
    expect(ind96?.entries.find((e) => e.label.includes('直前と別必殺'))?.status).toBe(
      'inactive_condition'
    );
  });

  it('computes additive dilution (effectiveGainPct) for sum buckets with multiple active entries', () => {
    const dataset = loadClonedSampleDataset();
    // レクイエムへ汎用刻印「降臨(+0.24)」と「亡者の抱擁(+0.40)」を装備して dmg_up 加算希釈を検証
    const reqRoster = dataset.rosters.sample_roster.entries.find(
      (e) => e.convict_id === 'requiem'
    );
    if (reqRoster) {
      reqRoster.crimebrands = ['advent', 'embrace_of_the_dead'];
    }
    // tag_implications (burn -> magic) 経由で選択モジュール abyss_magic_surge (+0.20) も重畳
    dataset.charts.yakuzo_sample.selected_modules = ['abyss_magic_surge'];

    const sim = buildTimeline(dataset, 'yakuzo_sample', 'ja', { skipResourceFizzle: true });
    const state96 = getStateAt(sim, 96);
    const bd = evaluateDamageBreakdown(
      state96,
      dataset.rules,
      dataset,
      'requiem',
      'req_ult4',
      'boss_yakuzo'
    );

    const dmgUp = bd.buckets.find((b) => b.bucketId === 'dmg_up');
    expect(dmgUp?.effectiveValue).toBeCloseTo(1.84, 5); // 1 + 0.24 + 0.40 + 0.20

    const adventEntry = dmgUp?.entries.find((e) => e.label.includes('降臨'));
    const embraceEntry = dmgUp?.entries.find((e) => e.label.includes('亡者の抱擁'));
    const moduleEntry = dmgUp?.entries.find((e) => e.sourceType === 'module');

    // 加算希釈により額面(24% / 40% / 20%)より低い実質伸び率が記録されること
    // advent: 0.24 / (1 + 0.60) * 100 = 15.00%
    expect(adventEntry?.effectiveGainPct).toBeCloseTo(15.0, 2);
    // embrace: 0.40 / (1 + 0.44) * 100 = 27.78%
    expect(embraceEntry?.effectiveGainPct).toBeCloseTo(27.78, 2);
    // module: 0.20 / (1 + 0.64) * 100 = 12.20%
    expect(moduleEntry?.effectiveGainPct).toBeCloseTo(12.2, 2);

    // elemental_vuln 側でも凍結攻撃（req_ult1）で +0.24 と +0.50 の加算希釈が算出されること
    const bdFreeze = evaluateDamageBreakdown(
      state96,
      dataset.rules,
      dataset,
      'requiem',
      'req_ult1',
      'boss_yakuzo'
    );
    const elemVuln = bdFreeze.buckets.find((b) => b.bucketId === 'elemental_vuln');
    const reqS2 = elemVuln?.entries.find((e) => e.sourceUnitId === 'requiem');
    const falP2 = elemVuln?.entries.find((e) => e.sourceUnitId === 'falulu');
    expect(elemVuln?.effectiveValue).toBeCloseTo(1.74, 5); // 1 + 0.24 + 0.50
    expect(reqS2?.effectiveGainPct).toBeCloseTo(16.0, 2); // 0.24 / 1.50 * 100 = 16.00%
    expect(falP2?.effectiveGainPct).toBeCloseTo(40.32, 2); // 0.50 / 1.24 * 100 = 40.32%
  });

  it('retains losing entries as discarded_by_max for both max_group and combine=max buckets', () => {
    const dataset = loadClonedSampleDataset();
    // テスト用に combine: 'max' 乗区を追加
    dataset.rules.buckets.push({
      id: 'max_aura',
      label: '最大値オーラ乗区',
      combine: 'max',
    });

    const sim = buildTimeline(dataset, 'yakuzo_sample', 'ja', { skipResourceFizzle: true });
    const state96 = getStateAt(sim, 96);
    const bd = evaluateDamageBreakdown(
      state96,
      dataset.rules,
      dataset,
      'requiem',
      'req_ult4',
      'boss_yakuzo',
      {
        extraModifiers: [
          {
            sourceUnitId: 'requiem',
            sourceType: 'convict',
            modifier: {
              id: 'aura_low',
              label: 'オーラ弱(+15%)',
              scope: 'self',
              bucket: 'max_aura',
              value: 0.15,
            },
          },
          {
            sourceUnitId: 'falulu',
            sourceType: 'convict',
            modifier: {
              id: 'aura_high',
              label: 'オーラ強(+35%)',
              scope: 'team',
              bucket: 'max_aura',
              value: 0.35,
            },
          },
          {
            sourceUnitId: 'requiem',
            sourceType: 'convict',
            modifier: {
              id: 'grp_low',
              label: '同枠バフ弱(+10%)',
              scope: 'self',
              bucket: 'atk_pct',
              value: 0.1,
              max_group: 'shared_atk_slot',
            },
          },
          {
            sourceUnitId: 'falulu',
            sourceType: 'convict',
            modifier: {
              id: 'grp_high',
              label: '同枠バフ強(+28%)',
              scope: 'team',
              bucket: 'atk_pct',
              value: 0.28,
              max_group: 'shared_atk_slot',
            },
          },
        ],
      }
    );

    const maxAura = bd.buckets.find((b) => b.bucketId === 'max_aura');
    expect(maxAura?.effectiveValue).toBeCloseTo(1.35, 5);
    expect(maxAura?.entries.find((e) => e.label === 'オーラ強(+35%)')?.status).toBe('active');
    const lostAura = maxAura?.entries.find((e) => e.label === 'オーラ弱(+15%)');
    expect(lostAura?.status).toBe('discarded_by_max');
    expect(lostAura?.reason).toContain('MAX参照');

    const atkBucket = bd.buckets.find((b) => b.bucketId === 'atk_pct');
    expect(atkBucket?.effectiveValue).toBeCloseTo(1.28, 5);
    const lostGrp = atkBucket?.entries.find((e) => e.label === '同枠バフ弱(+10%)');
    expect(lostGrp?.status).toBe('discarded_by_max');
    expect(lostGrp?.reason).toContain('shared_atk_slot');
  });

  it('switches to estimated_damage mode when target hp/def/mdf are resolved', () => {
    const dataset = loadClonedSampleDataset();
    const boss = dataset.stages.black_abyss_yakuzo.enemies[0];
    if (boss) {
      boss.stats = { hp: 1000000, def: 300, mdf: 250 };
    }
    const sim = buildTimeline(dataset, 'yakuzo_sample', 'ja', { skipResourceFizzle: true });
    const state96 = getStateAt(sim, 96);

    const bd = evaluateDamageBreakdown(
      state96,
      dataset.rules,
      dataset,
      'requiem',
      'req_ult4',
      'boss_yakuzo'
    );
    expect(bd.mode).toBe('estimated_damage');
  });
});
