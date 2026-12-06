// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { describe, expect, it } from 'vitest';
import { loadBundledDataset } from '../../src/data/loader.ts';
import {
  buildTimeline,
  detectSameFrameActiveCommandConflicts,
  evaluateDamageBreakdown,
  getStateAt,
  isPlayerActiveCommand,
  lintTimeline,
} from '../../src/engine/index.ts';
import { loadClonedSampleDataset } from './fixtures.ts';

describe('Tactical timeline linter (lint.ts)', () => {
  it('allows movement_switch_cancel with req_switch(purpose=cancel) and flags CANCEL_GUARD_VIOLATION when omitted', () => {
    const validDataset = loadClonedSampleDataset();
    const validSim = buildTimeline(validDataset, 'yakuzo_sample', 'ja', { skipResourceFizzle: true });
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

    const noCancelSim = buildTimeline(noCancelDataset, 'yakuzo_sample', 'ja', { skipResourceFizzle: true });
    const noCancelDiags = lintTimeline(noCancelSim);
    expect(
      noCancelDiags.some(
        (d) => d.code === 'CANCEL_GUARD_VIOLATION' && d.commandId === 'cmd_5' && d.abs_f === 77
      )
    ).toBe(true);
  });

  it('detects MISSING_SYNERGY_MARK on 92F first blast and clears it on 94F second blast', () => {
    const dataset = loadClonedSampleDataset();
    const sim = buildTimeline(dataset, 'yakuzo_sample', 'ja', { skipResourceFizzle: true });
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

    const sim = buildTimeline(dataset, 'yakuzo_sample', 'ja', { skipResourceFizzle: true });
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

  it('evaluates CRIMEBRAND_COPY_LIMIT_EXCEEDED per owner_id inventory pool while preserving team-wide unique_in_team deduplication', () => {
    // 1. 自前 (owner_id 未指定='self') + 助戦 (owner_id='assist:falulu') が同じ 1 セット限定刻印 (belltower) を同時装着
    //    -> 別在庫プールのため CRIMEBRAND_COPY_LIMIT_EXCEEDED は発報しない
    const assistDs = loadClonedSampleDataset();
    const reqAssist = assistDs.rosters.sample_roster!.entries.find((e) => e.convict_id === 'requiem')!;
    const falAssist = assistDs.rosters.sample_roster!.entries.find((e) => e.convict_id === 'falulu')!;
    reqAssist.crimebrands = ['belltower'];
    falAssist.owner_id = 'assist:falulu';
    falAssist.crimebrands = ['belltower'];
    const assistDiags = lintTimeline(buildTimeline(assistDs, 'yakuzo_sample', 'ja'), 'ja');
    expect(assistDiags.some((d) => d.code === 'CRIMEBRAND_COPY_LIMIT_EXCEEDED')).toBe(false);

    // 2. 同一の他局長 owner_id ('assist:friend_a') を共有する 2 味方が同じ max_copies: 1 刻印を重複装着
    //    -> 同一在庫プール超過として CRIMEBRAND_COPY_LIMIT_EXCEEDED を発報する
    const sharedFriendDs = loadClonedSampleDataset();
    const reqShared = sharedFriendDs.rosters.sample_roster!.entries.find(
      (e) => e.convict_id === 'requiem'
    )!;
    const falShared = sharedFriendDs.rosters.sample_roster!.entries.find(
      (e) => e.convict_id === 'falulu'
    )!;
    reqShared.owner_id = 'assist:friend_a';
    reqShared.crimebrands = ['belltower'];
    falShared.owner_id = 'assist:friend_a';
    falShared.crimebrands = ['belltower'];
    const sharedDiags = lintTimeline(buildTimeline(sharedFriendDs, 'yakuzo_sample', 'ja'), 'ja');
    expect(
      sharedDiags.some(
        (d) => d.code === 'CRIMEBRAND_COPY_LIMIT_EXCEEDED' && d.targetId === 'belltower'
      )
    ).toBe(true);

    // 3. unique_in_team: true 刻印 (rift_abyss: max_copies=1 かつ unique_in_team=true) を
    //    自前レクイエム + 助戦ファルルの別プールで重複装着した場合：
    //    - コピー上限リント警告は発報しない（別在庫プールのため）
    //    - 効果の「唯一」は実機仕様どおり編成全体（全プール横断）で 1 回のみ適用され二重加算されない
    const singleUniqueDs = loadClonedSampleDataset();
    singleUniqueDs.rosters.sample_roster!.entries.find((e) => e.convict_id === 'requiem')!.crimebrands =
      ['rift_abyss'];
    singleUniqueDs.rosters.sample_roster!.entries.find((e) => e.convict_id === 'falulu')!.crimebrands =
      [];
    const singleUniqueSim = buildTimeline(singleUniqueDs, 'yakuzo_sample', 'ja');
    const singleBd = evaluateDamageBreakdown(
      getStateAt(singleUniqueSim, 96, 0, { maxPriority: 20, locale: 'ja' }),
      singleUniqueDs.rules,
      singleUniqueDs,
      'requiem',
      'req_ult4',
      'boss_yakuzo',
      { locale: 'ja' }
    );

    const dualPoolUniqueDs = loadClonedSampleDataset();
    const reqUnique = dualPoolUniqueDs.rosters.sample_roster!.entries.find(
      (e) => e.convict_id === 'requiem'
    )!;
    const falUnique = dualPoolUniqueDs.rosters.sample_roster!.entries.find(
      (e) => e.convict_id === 'falulu'
    )!;
    reqUnique.crimebrands = ['rift_abyss'];
    falUnique.owner_id = 'assist:falulu';
    falUnique.crimebrands = ['rift_abyss'];
    const dualPoolUniqueSim = buildTimeline(dualPoolUniqueDs, 'yakuzo_sample', 'ja');
    const dualPoolUniqueDiags = lintTimeline(dualPoolUniqueSim, 'ja');
    expect(dualPoolUniqueDiags.some((d) => d.code === 'CRIMEBRAND_COPY_LIMIT_EXCEEDED')).toBe(false);

    const dualBd = evaluateDamageBreakdown(
      getStateAt(dualPoolUniqueSim, 96, 0, { maxPriority: 20, locale: 'ja' }),
      dualPoolUniqueDs.rules,
      dualPoolUniqueDs,
      'requiem',
      'req_ult4',
      'boss_yakuzo',
      { locale: 'ja' }
    );
    expect(dualBd.totalEffectiveMultiplier).toBeCloseTo(singleBd.totalEffectiveMultiplier, 6);
    const dmgUpEntries =
      dualBd.buckets
        .find((b) => b.bucketId === 'dmg_up')
        ?.entries.filter((e) => e.modifierId === 'cb_rift_abyss_mdmg' && e.status === 'active') ?? [];
    expect(dmgUpEntries).toHaveLength(1);
  });

  it('detects ALLY_ON_BLOCKED_TILE for initial positions, move destinations (including 2-unit swaps), and chief overlap', () => {
    const ds = loadClonedSampleDataset();
    const stage = ds.stages.black_abyss_yakuzo!;
    stage.grid.blocked_tiles = [
      { x: 1, y: 1 },
      { x: 0, y: 2 }, // chief_pos と重複
    ];
    stage.grid.ally_blocked_tiles = [{ x: 2, y: 3 }];

    // 初期配置: requiem を rock (1,1)、falulu を ally_blocked (2,3) へ配置
    ds.charts.yakuzo_sample.initial_positions.requiem = { x: 1, y: 1 };
    ds.charts.yakuzo_sample.initial_positions.falulu = { x: 2, y: 3 };
    // 移動コマンド: 2人スワップ相当で requiem -> (2,3) [ally_blocked]、falulu -> (1,1) [blocked]
    ds.charts.yakuzo_sample.commands.push(
      {
        id: 'move_swap_a',
        input_f: 30,
        sub_f: 0,
        actor: 'requiem',
        action_id: 'move',
        purpose: 'reposition',
        target_pos: { x: 2, y: 3 },
        depends_on: [],
        tier: 'core',
      },
      {
        id: 'move_swap_b',
        input_f: 30,
        sub_f: 1,
        actor: 'falulu',
        action_id: 'move',
        purpose: 'reposition',
        target_pos: { x: 1, y: 1 },
        depends_on: [],
        tier: 'core',
      }
    );

    const sim = buildTimeline(ds, 'yakuzo_sample', 'ja');
    const diags = lintTimeline(sim, 'ja').filter((d) => d.code === 'ALLY_ON_BLOCKED_TILE');

    // 局長重複 (1) + 初期配置2名 (2) + スワップ移動双方 (2) = 計 5 件を漏れなく error 検出
    expect(diags).toHaveLength(5);
    expect(diags.every((d) => d.severity === 'error')).toBe(true);
    expect(diags.some((d) => d.actor === 'chief' && d.abs_f === 0)).toBe(true);
    expect(diags.some((d) => d.actor === 'requiem' && d.commandId === '' && d.abs_f === 0)).toBe(
      true
    );
    expect(diags.some((d) => d.actor === 'falulu' && d.commandId === '' && d.abs_f === 0)).toBe(
      true
    );
    expect(diags.some((d) => d.actor === 'requiem' && d.commandId === 'move_swap_a')).toBe(true);
    expect(diags.some((d) => d.actor === 'falulu' && d.commandId === 'move_swap_b')).toBe(true);
  });

  it('detects ENEMY_ON_BLOCKED_TILE on rock tiles (spawn, footprint, and path) while allowing enemies on ally_blocked tiles', () => {
    const ds = loadClonedSampleDataset();
    const stage = ds.stages.black_abyss_yakuzo!;

    // 1. ally_blocked 上に敵が出現・滞在・通過しても ENEMY_ON_BLOCKED_TILE は 0 件
    stage.grid.blocked_tiles = [];
    stage.grid.ally_blocked_tiles = [
      { x: 7, y: 2 },
      { x: 6, y: 2 },
      { x: 5, y: 1 },
    ];
    const simAllyBlockedOnly = buildTimeline(ds, 'yakuzo_sample', 'ja');
    const diagsAllyBlockedOnly = lintTimeline(simAllyBlockedOnly, 'ja').filter(
      (d) => d.code === 'ENEMY_ON_BLOCKED_TILE'
    );
    expect(diagsAllyBlockedOnly).toHaveLength(0);

    // 2. blocked_tiles（岩）が敵の出現位置・巨大ボスフットプリント・移動経路上にある場合は error 検出
    const dsBlocked = loadClonedSampleDataset();
    const stageBlocked = dsBlocked.stages.black_abyss_yakuzo!;
    // boss_yakuzo は (4,0) 4x5 (x=4..7, y=0..4) のため (5,0) でフットプリント重複
    // mob_1 は (7,2) -> (6,2) 移動のため、経路を (7,2) -> (3,2) に伸ばし中間岩 (5,2) 通過も検証
    stageBlocked.grid.blocked_tiles = [
      { x: 5, y: 0 },
      { x: 5, y: 2 },
    ];
    const mob = stageBlocked.enemies.find((e) => e.instance_id === 'mob_1')!;
    mob.path = [
      { f: 45, pos: { x: 7, y: 2 } },
      { f: 105, pos: { x: 3, y: 2 } },
    ];
    const simBlocked = buildTimeline(dsBlocked, 'yakuzo_sample', 'en');
    const enemyDiags = lintTimeline(simBlocked, 'en').filter(
      (d) => d.code === 'ENEMY_ON_BLOCKED_TILE'
    );
    expect(enemyDiags.length).toBeGreaterThanOrEqual(2);
    expect(enemyDiags.every((d) => d.severity === 'error')).toBe(true);
    expect(enemyDiags.some((d) => d.targetId === 'boss_yakuzo' && d.message.includes('(5, 0)'))).toBe(
      true
    );
    expect(enemyDiags.some((d) => d.targetId === 'mob_1' && d.message.includes('(5, 2)'))).toBe(
      true
    );
  });

  it('produces zero ALLY_ON_BLOCKED_TILE / ENEMY_ON_BLOCKED_TILE false positives across all bundled public charts', () => {
    const loaded = loadBundledDataset();
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) throw new Error('Expected valid bundled dataset');

    for (const chartId of ['yakuzo_requiem6_sample', 'starter6_sample', 'waves_sample']) {
      const sim = buildTimeline(loaded.data, chartId, 'ja');
      const tileDiags = lintTimeline(sim, 'ja').filter(
        (d) => d.code === 'ALLY_ON_BLOCKED_TILE' || d.code === 'ENEMY_ON_BLOCKED_TILE'
      );
      expect(tileDiags).toEqual([]);
    }
  });

  it('emits OPENING_SUMMON_CANCELLED at <= 10F and produces zero warnings at >= 11F in both JA and EN', () => {
    const ds10 = loadClonedSampleDataset();
    const rosterId = ds10.charts.yakuzo_sample!.roster_id;
    ds10.rosters[rosterId]!.entries.push({
      convict_id: 'll',
      level: 90,
      shackle: 0,
      ecb_level: 3,
      skills: [10, 10, 10, 10],
      reconstructions: [],
      crimebrands: [],
    });
    ds10.charts.yakuzo_sample!.initial_positions.ll = { x: 1, y: 2 };
    ds10.charts.yakuzo_sample!.commands = [
      {
        id: 'll_move_10f',
        input_f: 10,
        sub_f: 0,
        actor: 'll',
        action_id: 'move',
        purpose: 'reposition',
        target_pos: { x: 2, y: 2 },
        depends_on: [],
        tier: 'core',
      },
    ];

    const sim10Ja = buildTimeline(ds10, 'yakuzo_sample', 'ja');
    const diags10Ja = lintTimeline(sim10Ja, 'ja').filter(
      (d) => d.code === 'OPENING_SUMMON_CANCELLED'
    );
    expect(diags10Ja).toHaveLength(1);
    expect(diags10Ja[0]?.severity).toBe('warning');
    expect(diags10Ja[0]?.abs_f).toBe(10);
    expect(diags10Ja[0]?.message).toContain('10F');
    expect(diags10Ja[0]?.message).toContain('02:29.33');
    expect(diags10Ja[0]?.message).toContain('11F');
    expect(diags10Ja[0]?.message).toContain('02:29.27');
    expect(diags10Ja[0]?.message).toContain('【タマちゃん】');

    const diags10En = lintTimeline(sim10Ja, 'en').filter(
      (d) => d.code === 'OPENING_SUMMON_CANCELLED'
    );
    expect(diags10En).toHaveLength(1);
    expect(diags10En[0]?.message).toContain('02:29.33');
    expect(diags10En[0]?.message).toContain('02:29.27');
    expect(diags10En[0]?.message).toContain('[Manty]');

    // 11F 以降の移動では警告ゼロ
    const ds11 = structuredClone(ds10);
    ds11.charts.yakuzo_sample!.commands[0]!.input_f = 11;
    const sim11 = buildTimeline(ds11, 'yakuzo_sample', 'ja');
    const diags11 = lintTimeline(sim11, 'ja').filter(
      (d) => d.code === 'OPENING_SUMMON_CANCELLED'
    );
    expect(diags11).toHaveLength(0);
  });

  it('detects same-frame active command conflicts (move+ult, ult+potestas, cross-unit ults), excludes AA, honors atomic 2-unit swaps, and verifies public charts', () => {
    const ds = loadClonedSampleDataset();

    // 1. 能動コマンド判定ヘルパの厳密検証（AA は除外、移動・必殺・専属・切替・局長権能は能動）
    expect(isPlayerActiveCommand({ actor: 'requiem', action_id: 'req_normal' }, ds)).toBe(false);
    expect(isPlayerActiveCommand({ actor: 'requiem', action_id: 'normal_attack' }, ds)).toBe(false);
    expect(isPlayerActiveCommand({ actor: 'requiem', action_id: 'move' }, ds)).toBe(true);
    expect(isPlayerActiveCommand({ actor: 'requiem', action_id: 'req_ult4' }, ds)).toBe(true);
    expect(isPlayerActiveCommand({ actor: 'requiem', action_id: 'req_switch' }, ds)).toBe(true);
    expect(isPlayerActiveCommand({ actor: 'falulu', action_id: 'fal_ecb' }, ds)).toBe(true);
    expect(isPlayerActiveCommand({ actor: 'chief', action_id: 'empower' }, ds)).toBe(true);

    // 2. 異なるフレーム (10F vs 11F) および AA + 能動の同フレームは衝突しない
    ds.charts.yakuzo_sample!.commands = [
      {
        id: 'aa_10',
        input_f: 10,
        sub_f: 0,
        actor: 'requiem',
        action_id: 'req_normal',
        purpose: 'action',
        target_unit: 'boss_yakuzo',
        depends_on: [],
        tier: 'core',
      },
      {
        id: 'ult_10',
        input_f: 10,
        sub_f: 0,
        actor: 'requiem',
        action_id: 'req_ult4',
        purpose: 'action',
        target_pos: { x: 5, y: 2 },
        depends_on: [],
        tier: 'core',
      },
      {
        id: 'ult_11',
        input_f: 11,
        sub_f: 0,
        actor: 'falulu',
        action_id: 'fal_ult',
        purpose: 'action',
        target_pos: { x: 5, y: 1 },
        depends_on: [],
        tier: 'core',
      },
    ];
    expect(detectSameFrameActiveCommandConflicts(ds.charts.yakuzo_sample!, ds)).toEqual([]);

    // 3. 同一フレーム重複 3 パターン（移動+必殺 @20F、必殺+局長権能 @30F、別キャラ同F必殺 @40F）＋不可分スワップ @50F
    ds.charts.yakuzo_sample!.commands = [
      // 20F: 移動 + 必殺
      {
        id: 'c_move_20',
        input_f: 20,
        sub_f: 0,
        actor: 'requiem',
        action_id: 'move',
        purpose: 'reposition',
        target_pos: { x: 2, y: 2 },
        depends_on: [],
        tier: 'core',
      },
      {
        id: 'c_ult_20',
        input_f: 20,
        sub_f: 0,
        actor: 'falulu',
        action_id: 'fal_ult',
        purpose: 'action',
        target_pos: { x: 5, y: 1 },
        depends_on: [],
        tier: 'core',
      },
      // 30F: 必殺 + 局長権能
      {
        id: 'c_ult_30',
        input_f: 30,
        sub_f: 0,
        actor: 'requiem',
        action_id: 'req_ult4',
        purpose: 'action',
        target_pos: { x: 5, y: 2 },
        depends_on: [],
        tier: 'core',
      },
      {
        id: 'c_pot_30',
        input_f: 30,
        sub_f: 0,
        actor: 'chief',
        action_id: 'empower',
        purpose: 'action',
        target_unit: 'requiem',
        target_pos: { x: 2, y: 2 },
        depends_on: [],
        tier: 'core',
      },
      // 40F: 別キャラ同F必殺
      {
        id: 'c_ult_40a',
        input_f: 40,
        sub_f: 0,
        actor: 'requiem',
        action_id: 'req_ult4',
        purpose: 'action',
        target_pos: { x: 5, y: 2 },
        depends_on: [],
        tier: 'core',
      },
      {
        id: 'c_ult_40b',
        input_f: 40,
        sub_f: 0,
        actor: 'falulu',
        action_id: 'fal_ult',
        purpose: 'action',
        target_pos: { x: 5, y: 1 },
        depends_on: [],
        tier: 'core',
      },
      // 50F: requiem(2,2) ⇄ falulu(4,1) の不可分 2 人スワップ（実機1操作のため衝突扱いしない）
      {
        id: 'c_swap_50a',
        input_f: 50,
        sub_f: 0,
        actor: 'requiem',
        action_id: 'move',
        purpose: 'reposition',
        target_pos: { x: 4, y: 1 },
        depends_on: [],
        tier: 'core',
      },
      {
        id: 'c_swap_50b',
        input_f: 50,
        sub_f: 1,
        actor: 'falulu',
        action_id: 'move',
        purpose: 'reposition',
        target_pos: { x: 2, y: 2 },
        depends_on: [],
        tier: 'core',
      },
    ];

    const conflicts = detectSameFrameActiveCommandConflicts(ds.charts.yakuzo_sample!, ds);
    expect(conflicts.map((c) => c.frame)).toEqual([20, 30, 40]);
    expect(conflicts[0]?.operationCount).toBe(2);
    expect(conflicts[0]?.commands.map((c) => c.command.id)).toEqual(['c_move_20', 'c_ult_20']);
    expect(conflicts[0]?.commands.map((c) => c.commandIndex)).toEqual([0, 1]);

    // lintTimeline 統合（JA / EN 両対応の error 診断）
    const sim = buildTimeline(ds, 'yakuzo_sample', 'ja', { skipResourceFizzle: true });
    const lintJa = lintTimeline(sim, 'ja').filter(
      (d) => d.code === 'SAME_FRAME_ACTIVE_COMMAND_CONFLICT'
    );
    expect(lintJa.map((d) => d.abs_f)).toEqual([20, 30, 40]);
    expect(lintJa.every((d) => d.severity === 'error')).toBe(true);
    expect(lintJa[0]?.message).toContain('20F');

    const lintEn = lintTimeline(sim, 'en').filter(
      (d) => d.code === 'SAME_FRAME_ACTIVE_COMMAND_CONFLICT'
    );
    expect(lintEn.map((d) => d.abs_f)).toEqual([20, 30, 40]);
    expect(lintEn[0]?.message).toContain('20F');

    // 4. 全公開チャート（yakuzo_requiem6_sample / starter6_sample / waves_sample）の健全性検証
    const loaded = loadBundledDataset();
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) throw new Error('Expected valid bundled dataset');
    for (const chartId of ['yakuzo_requiem6_sample', 'starter6_sample', 'waves_sample']) {
      const chart = loaded.data.charts[chartId]!;
      expect(detectSameFrameActiveCommandConflicts(chart, loaded.data)).toEqual([]);
      const pubSim = buildTimeline(loaded.data, chartId, 'ja');
      expect(
        lintTimeline(pubSim, 'ja').filter((d) => d.code === 'SAME_FRAME_ACTIVE_COMMAND_CONFLICT')
      ).toEqual([]);
    }
  });
});
