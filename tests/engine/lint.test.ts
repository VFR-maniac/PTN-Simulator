// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { describe, expect, it } from 'vitest';
import { buildTimeline, lintTimeline } from '../../src/engine/index.ts';
import { loadClonedSampleDataset } from './fixtures.ts';

describe('Tactical timeline linter (lint.ts)', () => {
  it('allows movement_switch_cancel with req_switch(purpose=cancel) and flags CANCEL_GUARD_VIOLATION when omitted', () => {
    const validDataset = loadClonedSampleDataset();
    const validSim = buildTimeline(validDataset, 'yakuzo_sample');
    const validDiags = lintTimeline(validSim);

    // 72F req_ult4 -> 76F req_switch(cancel) -> 77F req_ult4 は正規キャンセルのため CANCEL_GUARD_VIOLATION が出ない
    expect(validDiags.some((d) => d.code === 'CANCEL_GUARD_VIOLATION')).toBe(false);

    // 76F -> 77F (1F間隔) は既定の min_global_input_gap_f=2 未満のため GLOBAL_INPUT_GAP_WARNING が出る
    expect(
      validDiags.some((d) => d.code === 'GLOBAL_INPUT_GAP_WARNING' && d.commandId === 'cmd_5')
    ).toBe(true);

    // req_switch (cmd_4) を抜いた連続 req_ult4 では CANCEL_GUARD_VIOLATION が検出される
    const noCancelDataset = loadClonedSampleDataset();
    noCancelDataset.charts.yakuzo_sample.commands =
      noCancelDataset.charts.yakuzo_sample.commands.filter((c) => c.id !== 'cmd_4');
    const cmd5 = noCancelDataset.charts.yakuzo_sample.commands.find((c) => c.id === 'cmd_5');
    if (cmd5) {
      cmd5.depends_on = [];
    }

    const noCancelSim = buildTimeline(noCancelDataset, 'yakuzo_sample');
    const noCancelDiags = lintTimeline(noCancelSim);
    expect(
      noCancelDiags.some(
        (d) => d.code === 'CANCEL_GUARD_VIOLATION' && d.commandId === 'cmd_5' && d.abs_f === 77
      )
    ).toBe(true);
  });

  it('detects MISSING_SYNERGY_MARK on 92F first blast and clears it on 94F second blast', () => {
    const dataset = loadClonedSampleDataset();
    const sim = buildTimeline(dataset, 'yakuzo_sample');
    const diags = lintTimeline(sim);

    const markDiags = diags.filter((d) => d.code === 'MISSING_SYNERGY_MARK');
    // 92F の dmg(20) 時点では freeze_mark(40) 未付与のため検知される
    expect(
      markDiags.some(
        (d) =>
          d.abs_f === 92 &&
          d.commandId === 'cmd_2' &&
          d.targetId === 'boss_yakuzo' &&
          d.message.includes('freeze_mark')
      )
    ).toBe(true);
    // 94F の 2爆目では 92F で付与済みの freeze_mark があるため検知されない
    expect(markDiags.some((d) => d.abs_f === 94 && d.commandId === 'cmd_2')).toBe(false);
  });

  it('detects INPUT_LOCK_VIOLATION, TARGET_NOT_TARGETABLE, and CORE_NOT_EXPOSED', () => {
    const dataset = loadClonedSampleDataset();
    dataset.charts.yakuzo_sample.commands = [
      // 入力ロック違反: req_ult1 (input_lock_f=3) を 10F に入力し、12F (間隔2F < 3F) で次入力
      {
        id: 'lock_a',
        input_f: 10,
        sub_f: 0,
        actor: 'requiem',
        action_id: 'req_ult1',
        purpose: 'action',
        depends_on: [],
        tier: 'core',
      },
      {
        id: 'lock_b',
        input_f: 12,
        sub_f: 0,
        actor: 'requiem',
        action_id: 'req_ult1',
        purpose: 'action',
        depends_on: [],
        tier: 'core',
      },
      // 索敵前ターゲット違反: mob_1 は targetable_f=52 だが 48F に指定・52F前に着弾
      {
        id: 'early_target',
        input_f: 47,
        sub_f: 0,
        actor: 'requiem',
        action_id: 'req_ult1',
        purpose: 'action',
        target_unit: 'mob_1',
        depends_on: [],
        tier: 'core',
      },
      // コア未露出破核違反: boss_yakuzo は 90F コア露出だが 80F 入力 (85F着弾) で破核
      {
        id: 'early_core',
        input_f: 80,
        sub_f: 0,
        actor: 'falulu',
        action_id: 'fal_ecb',
        purpose: 'action',
        target_pos: { x: 6, y: 1 },
        max_seq: 1,
        depends_on: [],
        tier: 'core',
      },
    ];

    const sim = buildTimeline(dataset, 'yakuzo_sample');
    const diags = lintTimeline(sim);

    expect(
      diags.some(
        (d) =>
          d.code === 'INPUT_LOCK_VIOLATION' &&
          d.commandId === 'lock_b' &&
          d.severity === 'error'
      )
    ).toBe(true);
    expect(
      diags.some(
        (d) =>
          d.code === 'TARGET_NOT_TARGETABLE' &&
          d.commandId === 'early_target' &&
          d.targetId === 'mob_1'
      )
    ).toBe(true);
    expect(
      diags.some(
        (d) =>
          d.code === 'CORE_NOT_EXPOSED' &&
          d.commandId === 'early_core' &&
          d.targetId === 'boss_yakuzo' &&
          d.abs_f === 85
      )
    ).toBe(true);
  });

  it('emits CRIMEBRAND_COPY_LIMIT_EXCEEDED warning in JA/EN only when max_copies is exceeded across the roster', () => {
    // 1. max_copies: 1 刻印（belltower）を 2 味方同時装着 -> JA / EN 両方で warning 発報
    const dupDataset = loadClonedSampleDataset();
    dupDataset.rosters.sample_roster!.entries.find((e) => e.convict_id === 'requiem')!.crimebrands = [
      'belltower',
    ];
    dupDataset.rosters.sample_roster!.entries.find((e) => e.convict_id === 'falulu')!.crimebrands = [
      'belltower',
    ];
    const dupSim = buildTimeline(dupDataset, 'yakuzo_sample', 'ja');
    const diagsJa = lintTimeline(dupSim, 'ja');
    const copyWarnJa = diagsJa.find((d) => d.code === 'CRIMEBRAND_COPY_LIMIT_EXCEEDED');
    expect(copyWarnJa).toBeDefined();
    expect(copyWarnJa?.severity).toBe('warning');
    expect(copyWarnJa?.targetId).toBe('belltower');
    expect(copyWarnJa?.message).toContain('奏鳴鐘塔');
    expect(copyWarnJa?.message).toContain('レクイエム');
    expect(copyWarnJa?.message).toContain('ファルル');
    expect(copyWarnJa?.message).toContain('1');

    const dupSimEn = buildTimeline(dupDataset, 'yakuzo_sample', 'en');
    const diagsEn = lintTimeline(dupSimEn, 'en');
    const copyWarnEn = diagsEn.find((d) => d.code === 'CRIMEBRAND_COPY_LIMIT_EXCEEDED');
    expect(copyWarnEn).toBeDefined();
    expect(copyWarnEn?.severity).toBe('warning');
    expect(copyWarnEn?.message).toContain('Chiming Belltower');
    expect(copyWarnEn?.message).toContain('Requiem');
    expect(copyWarnEn?.message).toContain('Falulu');
    expect(copyWarnEn?.message).toContain('2/1');

    // 2. 1 名のみ装着時は発報しない
    const singleDataset = loadClonedSampleDataset();
    singleDataset.rosters.sample_roster!.entries.find((e) => e.convict_id === 'requiem')!.crimebrands = [
      'belltower',
    ];
    const singleDiags = lintTimeline(buildTimeline(singleDataset, 'yakuzo_sample'), 'ja');
    expect(singleDiags.some((d) => d.code === 'CRIMEBRAND_COPY_LIMIT_EXCEEDED')).toBe(false);

    // 3. max_copies 未指定の常設刻印（embrace_of_the_dead / corridor_echo / tuning_zero）は 2 名重複装着でも発報しない
    const multiDataset = loadClonedSampleDataset();
    multiDataset.rosters.sample_roster!.entries.find((e) => e.convict_id === 'requiem')!.crimebrands = [
      'tuning_zero',
      'corridor_echo',
    ];
    multiDataset.rosters.sample_roster!.entries.find((e) => e.convict_id === 'falulu')!.crimebrands = [
      'tuning_zero',
      'corridor_echo',
    ];
    const multiDiags = lintTimeline(buildTimeline(multiDataset, 'yakuzo_sample'), 'ja');
    expect(multiDiags.some((d) => d.code === 'CRIMEBRAND_COPY_LIMIT_EXCEEDED')).toBe(false);
  });
});
