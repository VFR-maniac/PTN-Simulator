// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { describe, expect, it } from 'vitest';
import {
  buildBreakdownCausalTimeline,
  buildTimeline,
  evaluateDamageBreakdown,
  getStateAt,
} from '../../src/engine/index.ts';
import { loadClonedSampleDataset } from './fixtures.ts';

describe('Provenance tracking and focused causal mini-timeline (causal_graph.ts)', () => {
  it('extracts and groups active dependencies and always-on entries for yakuzo_sample 96F (req_ult4 #1)', () => {
    const dataset = loadClonedSampleDataset();
    const sim = buildTimeline(dataset, 'yakuzo_sample', 'ja', { skipResourceFizzle: true });

    const state96 = getStateAt(sim, 96, 0, { maxPriority: 20 });
    const bd96 = evaluateDamageBreakdown(
      state96,
      dataset.rules,
      dataset,
      'requiem',
      'req_ult4',
      'boss_yakuzo'
    );

    expect(bd96.totalEffectiveMultiplier).toBeCloseTo(29.364192, 5);

    const causal = buildBreakdownCausalTimeline(sim, dataset.rules, dataset, bd96);

    // 1. 主攻撃: cmd_3 (72F発 → 96F着弾, delayF = 24, 実着弾)
    expect(causal.primaryAttack.isSimulated).toBe(false);
    expect(causal.primaryAttack.commandId).toBe('cmd_3');
    expect(causal.primaryAttack.castAbsF).toBe(72);
    expect(causal.primaryAttack.hitAbsF).toBe(96);
    expect(causal.primaryAttack.delayF).toBe(24);
    expect(causal.primaryAttack.totalEffectiveMultiplier).toBeCloseTo(29.364192, 5);

    // 2. 動的依存ノード: 92F 凍結マーク付与（P1被スキルダメUP・交錯共鳴の2乗区を1ノードへ束ねる）＋ 94F コアブレイク
    expect(causal.activeDependencies).toHaveLength(2);

    const markDep = causal.activeDependencies.find((d) => d.kind === 'mark');
    expect(markDep).toBeDefined();
    expect(markDep?.commandId).toBe('cmd_2');
    expect(markDep?.sourceUnitId).toBe('falulu');
    expect(markDep?.actionId).toBe('fal_ecb');
    expect(markDep?.castAbsF).toBe(87);
    expect(markDep?.effectAbsF).toBe(92);
    expect(markDep?.effectPriority).toBe(40);
    expect(markDep?.delayF).toBe(5);
    expect(markDep?.leadBeforeHitF).toBe(4);
    expect(markDep?.bucketIds).toEqual(
      expect.arrayContaining(['dmg_taken_up', 'independent_mul'])
    );
    expect(markDep?.contributedEntries).toHaveLength(2);
    expect(markDep?.entryLabels.some((l) => l.includes('交錯共鳴'))).toBe(true);
    expect(markDep?.entryLabels.some((l) => l.includes('幸福聖域'))).toBe(true);
    // 被凍結+50% (fal_p2_freeze_vuln) は燃焼攻撃のため未適用項目へ整理される
    expect(
      causal.neverTriggeredEntries.some((e) => e.entryLabel.includes('被凍結+50%'))
    ).toBe(true);

    const breakDep = causal.activeDependencies.find((d) => d.kind === 'core_break');
    expect(breakDep).toBeDefined();
    expect(breakDep?.commandId).toBe('cmd_2');
    expect(breakDep?.sourceUnitId).toBe('falulu');
    expect(breakDep?.actionId).toBe('fal_ecb');
    expect(breakDep?.castAbsF).toBe(87);
    expect(breakDep?.effectAbsF).toBe(94);
    expect(breakDep?.effectPriority).toBe(30);
    expect(breakDep?.delayF).toBe(7);
    expect(breakDep?.leadBeforeHitF).toBe(2);
    expect(breakDep?.bucketIds).toEqual(['core_break_mul']);

    // 3. 常駐エントリ: レクイエム 2枷（被凍結/被燃焼+24%）
    expect(causal.alwaysOnEntries).toHaveLength(1);
    expect(causal.alwaysOnEntries[0]?.sourceUnitId).toBe('requiem');
    expect(causal.alwaysOnEntries[0]?.entryLabel).toContain('2枷');

    // 4. ニアミスなし・未来でも発動しない項目（P1 別必殺・単体対象ボーナス）が整理される
    expect(causal.nearMissDependencies).toHaveLength(0);
    expect(causal.neverTriggeredEntries.some((e) => e.entryLabel.includes('直前と別必殺'))).toBe(
      true
    );

    // 5. 自動フォーカス時間窓が 72F〜96F を余裕付きで収めること
    expect(causal.windowStartF).toBeLessThan(72);
    expect(causal.windowEndF).toBeGreaterThan(96);
  });

  it('detects same-frame pri 40 freeze_mark and upcoming +2F core break near misses at 92F (fal_ecb seq1, pri<=20)', () => {
    const dataset = loadClonedSampleDataset();
    const sim = buildTimeline(dataset, 'yakuzo_sample', 'ja', { skipResourceFizzle: true });

    const state92 = getStateAt(sim, 92, 0, { maxPriority: 20 });
    const bd92 = evaluateDamageBreakdown(
      state92,
      dataset.rules,
      dataset,
      'falulu',
      'fal_ecb',
      'boss_yakuzo',
      { seq: 1 }
    );

    expect(bd92.totalEffectiveMultiplier).toBeCloseTo(31.248, 5);

    const causal = buildBreakdownCausalTimeline(sim, dataset.rules, dataset, bd92, { seq: 1 });

    expect(causal.primaryAttack.isSimulated).toBe(false);
    expect(causal.primaryAttack.commandId).toBe('cmd_2');
    expect(causal.primaryAttack.castAbsF).toBe(87);
    expect(causal.primaryAttack.hitAbsF).toBe(92);
    expect(causal.primaryAttack.delayF).toBe(5);
    expect(causal.activeDependencies).toHaveLength(0);
    // 常駐: レクイエム 2枷 (+24% elemental_vuln) + ファルル 2枷 (+5% atk_pct)
    expect(causal.alwaysOnEntries).toHaveLength(2);

    // ニアミス 2 件: 92F pri 40 凍結付与 (same_frame_after_hit) ＋ 94F ブレイク (upcoming_after_hit, +2F)
    expect(causal.nearMissDependencies).toHaveLength(2);

    const markNearMiss = causal.nearMissDependencies.find((n) => n.kind === 'mark');
    expect(markNearMiss).toBeDefined();
    expect(markNearMiss?.timing).toBe('same_frame_after_hit');
    expect(markNearMiss?.deltaF).toBe(0);
    expect(markNearMiss?.commandId).toBe('cmd_2');
    expect(markNearMiss?.castAbsF).toBe(87);
    expect(markNearMiss?.effectAbsF).toBe(92);
    expect(markNearMiss?.effectPriority).toBe(40);
    expect(markNearMiss?.bucketIds).toEqual(
      expect.arrayContaining(['elemental_vuln', 'dmg_taken_up'])
    );
    expect(markNearMiss?.contributedEntries).toHaveLength(2);

    const breakNearMiss = causal.nearMissDependencies.find((n) => n.kind === 'core_break');
    expect(breakNearMiss).toBeDefined();
    expect(breakNearMiss?.timing).toBe('upcoming_after_hit');
    expect(breakNearMiss?.deltaF).toBe(2);
    expect(breakNearMiss?.commandId).toBe('cmd_2');
    expect(breakNearMiss?.effectAbsF).toBe(94);
    expect(breakNearMiss?.effectPriority).toBe(30);
    expect(breakNearMiss?.bucketIds).toEqual(['core_break_mul']);
  });

  it('promotes 92F freeze_mark to active and detects same-frame pri 30 core break near miss at 94F (fal_ecb seq2, pri<=20)', () => {
    const dataset = loadClonedSampleDataset();
    const sim = buildTimeline(dataset, 'yakuzo_sample', 'ja', { skipResourceFizzle: true });

    const state94 = getStateAt(sim, 94, 0, { maxPriority: 20 });
    const bd94 = evaluateDamageBreakdown(
      state94,
      dataset.rules,
      dataset,
      'falulu',
      'fal_ecb',
      'boss_yakuzo',
      { seq: 2 }
    );

    expect(bd94.totalEffectiveMultiplier).toBeCloseTo(47.005056, 5);

    const causal = buildBreakdownCausalTimeline(sim, dataset.rules, dataset, bd94, { seq: 2 });

    expect(causal.primaryAttack.commandId).toBe('cmd_2');
    expect(causal.primaryAttack.hitAbsF).toBe(94);
    expect(causal.primaryAttack.delayF).toBe(7);

    // 92F 付与の凍結マークが activeDependencies へ昇格
    expect(causal.activeDependencies).toHaveLength(1);
    const markDep = causal.activeDependencies[0];
    expect(markDep?.kind).toBe('mark');
    expect(markDep?.effectAbsF).toBe(92);
    expect(markDep?.effectPriority).toBe(40);
    expect(markDep?.bucketIds).toEqual(
      expect.arrayContaining(['elemental_vuln', 'dmg_taken_up'])
    );

    // 94F pri 30 のコアブレイクが same_frame_after_hit として検出されること
    expect(causal.nearMissDependencies).toHaveLength(1);
    const breakNearMiss = causal.nearMissDependencies[0];
    expect(breakNearMiss?.kind).toBe('core_break');
    expect(breakNearMiss?.timing).toBe('same_frame_after_hit');
    expect(breakNearMiss?.deltaF).toBe(0);
    expect(breakNearMiss?.effectAbsF).toBe(94);
    expect(breakNearMiss?.effectPriority).toBe(30);
  });

  it('tracks buff, field, last_ult provenance and marks non-hit frames as simulated', () => {
    const dataset = loadClonedSampleDataset();
    // テスト用に力場（fal_ult）へモディファイアを追加し、さらに req_ecb（時限バフ）と req_ult1（直前別必殺）を挿入
    const falUlt = dataset.convicts.falulu?.actions.find((a) => a.id === 'fal_ult');
    const fieldEff = falUlt?.events[0]?.effects[0];
    if (fieldEff && fieldEff.type === 'field') {
      fieldEff.modifiers.push({
        id: 'fal_mine_field_bonus',
        label: '幸福聖域（力場与ダメ+10%）',
        scope: 'enemy',
        bucket: 'dmg_up',
        value: 0.1,
      });
    }

    dataset.charts.yakuzo_sample.commands.unshift(
      {
        id: 'cmd_req_ecb',
        input_f: 20,
        sub_f: 0,
        actor: 'requiem',
        action_id: 'req_ecb',
        purpose: 'action',
        depends_on: [],
        tier: 'core',
      },
      {
        id: 'cmd_req_ult1',
        input_f: 40,
        sub_f: 0,
        actor: 'requiem',
        action_id: 'req_ult1',
        purpose: 'action',
        depends_on: [],
        tier: 'core',
      }
    );

    const sim = buildTimeline(dataset, 'yakuzo_sample', 'ja', { skipResourceFizzle: true });

    // 60F（着弾コマンドのない待機フレーム）で req_ult4 を手動試算
    // この時点で req_ecb (20F発→23F付与), fal_ult 力場 (30F発→33F設置), req_ult1 (40F発→last_ult_id='req_ult1', 48F凍結付与) が成立済み
    const state60 = getStateAt(sim, 60);
    expect(state60.allies.requiem?.lastUlt).toEqual({
      actionId: 'req_ult1',
      commandId: 'cmd_req_ult1',
      castAbsF: 40,
      castSubF: 0,
    });

    const bd60 = evaluateDamageBreakdown(
      state60,
      dataset.rules,
      dataset,
      'requiem',
      'req_ult4',
      'boss_yakuzo'
    );
    const causal60 = buildBreakdownCausalTimeline(sim, dataset.rules, dataset, bd60);

    expect(causal60.primaryAttack.isSimulated).toBe(true);
    expect(causal60.primaryAttack.delayF).toBe(0);

    const kinds = causal60.activeDependencies.map((d) => d.kind);
    expect(kinds).toEqual(expect.arrayContaining(['buff', 'field', 'last_ult', 'mark']));

    const buffDep = causal60.activeDependencies.find((d) => d.kind === 'buff');
    expect(buffDep?.commandId).toBe('cmd_req_ecb');
    expect(buffDep?.castAbsF).toBe(20);
    expect(buffDep?.effectAbsF).toBe(23);

    const fieldDep = causal60.activeDependencies.find((d) => d.kind === 'field');
    expect(fieldDep?.commandId).toBe('cmd_1');
    expect(fieldDep?.castAbsF).toBe(30);
    expect(fieldDep?.effectAbsF).toBe(33);

    const lastUltDep = causal60.activeDependencies.find((d) => d.kind === 'last_ult');
    expect(lastUltDep?.commandId).toBe('cmd_req_ult1');
    expect(lastUltDep?.castAbsF).toBe(40);
  });
});
