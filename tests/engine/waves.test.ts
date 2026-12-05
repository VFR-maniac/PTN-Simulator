// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { describe, expect, it } from 'vitest';
import { loadBundledDataset } from '../../src/data/loader.ts';
import {
  buildDamageLedger,
  buildTimeline,
  evaluateDamageBreakdown,
  getCurrentWaveAt,
  getStateAt,
  lintTimeline,
  resolveStageWaves,
} from '../../src/engine/index.ts';
import { formatSafetyIssues, validateDatasetIntegrity } from '../../src/safety/safety_guard.ts';
import type { GameDataset } from '../../src/schema/index.ts';
import { buildLogRows, buildPhaseFlowGroups, buildTimelineLanes } from '../../src/ui/view_helpers.ts';
import { loadClonedSampleDataset } from './fixtures.ts';

function cloneBundled(): GameDataset {
  const loaded = loadBundledDataset();
  if (!loaded.ok) {
    throw new Error(`Bundled dataset must be valid: ${formatSafetyIssues(loaded.issues)}`);
  }
  return structuredClone(loaded.data);
}

describe('Wave progression, relative sliding, enemy defeats, and loss analysis (src/engine/waves.ts)', () => {
  it('preserves 100% backward compatibility on stages without waves (yakuzo_sample.yaml)', () => {
    const dataset = loadClonedSampleDataset();
    const sim = buildTimeline(dataset, 'yakuzo_sample', 'ja', { skipResourceFizzle: true });

    expect(sim.waveResolution.hasExplicitWaves).toBe(false);
    expect(sim.waveResolution.waves).toHaveLength(1);
    expect(sim.waveResolution.waves[0]?.isImplicit).toBe(true);
    expect(sim.waveResolution.waves[0]?.startF).toBe(0);
    expect(sim.events.some((ev) => ev.kind === 'wave_start')).toBe(false);
    expect(sim.events.some((ev) => ev.kind === 'enemy_defeat')).toBe(false);

    const bossTiming = sim.waveResolution.enemyById.boss_yakuzo;
    expect(bossTiming?.appearF).toBe(0);
    expect(bossTiming?.targetableF).toBe(0);
    expect(bossTiming?.defeatedF).toBeNull();

    const snap96 = getStateAt(sim, 96, 0, { maxPriority: 20 });
    expect(snap96.enemies.boss_yakuzo?.appeared).toBe(true);
    expect(snap96.enemies.boss_yakuzo?.targetable).toBe(true);
    expect(snap96.enemies.boss_yakuzo?.defeated).toBe(false);

    const ledger = buildDamageLedger(sim, dataset.rules, dataset);
    expect(ledger.damageFrames).toHaveLength(4);
    const bossHits = ledger.hits.filter((h) => h.targetEnemyId === 'boss_yakuzo');
    expect(bossHits).toHaveLength(4);
    expect(bossHits[2]?.effectiveMultiplier).toBeCloseTo(29.364192, 4);
  });

  it('computes optimal 0-loss early clears, timeout transitions, and cascading relative sliding across 3 waves', () => {
    const dataset = cloneBundled();
    const stage = dataset.stages.black_abyss_waves_sample;
    const chart = dataset.charts.waves_sample;
    expect(stage).toBeDefined();
    expect(chart).toBeDefined();

    // Case A: 全 Wave を理論最速で全滅突破 -> lossF === 0, cumulativeLossF === 0
    const optimalChart = structuredClone(chart);
    optimalChart.enemy_defeats = {
      w1_scout_a: 20,
      w1_scout_b: 30, // Wave 1 lastSpawnOffsetF = 30 -> theoreticalEarliestClearF = 30
      w2_elite: 55,
      w2_guard: 65, // Wave 2 startF = 30 + 15 = 45, lastSpawnOffsetF = 20 -> earliest = 65
      w3_boss: 80, // Wave 3 startF = 65 + 15 = 80, lastSpawnOffsetF = 0 -> earliest = 80
    };
    const optRes = resolveStageWaves(stage, optimalChart);
    expect(optRes.hasExplicitWaves).toBe(true);
    expect(optRes.totalLossF).toBe(0);

    const optW1 = optRes.waveById.wave_1;
    const optW2 = optRes.waveById.wave_2;
    const optW3 = optRes.waveById.wave_3;
    expect(optW1?.startF).toBe(0);
    expect(optW1?.advanceReason).toBe('cleared');
    expect(optW1?.lossF).toBe(0);
    expect(optW1?.cumulativeLossF).toBe(0);

    expect(optW2?.startF).toBe(45);
    expect(optW2?.theoreticalStartF).toBe(45);
    expect(optW2?.advanceReason).toBe('cleared');
    expect(optW2?.lossF).toBe(0);
    expect(optW2?.cumulativeLossF).toBe(0);

    expect(optW3?.startF).toBe(80);
    expect(optW3?.theoreticalStartF).toBe(80);
    expect(optW3?.advanceReason).toBe('final');
    expect(optW3?.lossF).toBe(0);
    expect(optW3?.cumulativeLossF).toBe(0);

    // Case B: Wave 1 の撃破を +20F 遅延させると、Wave 2/3 全敵の appearF / targetableF / path / exposeEvents が +20F 連動スライドすること
    const delayedChart = structuredClone(optimalChart);
    delayedChart.enemy_defeats = {
      w1_scout_a: 20,
      w1_scout_b: 50, // +20F 遅延 -> Wave 2 start = 65
      w2_elite: 75,
      w2_guard: 85, // Wave 2 理論最速 (65+20=85) で突破 -> Wave 3 start = 100
      w3_boss: 100,
    };
    const delRes = resolveStageWaves(stage, delayedChart);
    expect(delRes.waveById.wave_1?.lossF).toBe(20);
    expect(delRes.waveById.wave_2?.startF).toBe(65);
    expect(delRes.waveById.wave_2?.cumulativeLossF).toBe(20);
    expect(delRes.waveById.wave_2?.lossF).toBe(0);
    expect(delRes.waveById.wave_3?.startF).toBe(100);
    expect(delRes.waveById.wave_3?.cumulativeLossF).toBe(20);

    // Wave 2 中ボス (appear=0, targetable=6, path=[0,30], expose stage_f=30) の連動スライド検証
    const w2EliteOpt = optRes.enemyById.w2_elite;
    const w2EliteDel = delRes.enemyById.w2_elite;
    expect(w2EliteDel.appearF - w2EliteOpt.appearF).toBe(20);
    expect(w2EliteDel.targetableF - w2EliteOpt.targetableF).toBe(20);
    expect(w2EliteDel.path[0]?.f).toBe(65);
    expect(w2EliteDel.path[1]?.f).toBe(95);
    expect(w2EliteDel.exposeEvents[0]?.absF).toBe(95); // 65 + 30

    // Wave 3 ボス (appear=0, targetable=6, expose stage_f=45) の連動スライド検証
    const w3BossDel = delRes.enemyById.w3_boss;
    expect(w3BossDel.appearF).toBe(100);
    expect(w3BossDel.targetableF).toBe(106);
    expect(w3BossDel.exposeEvents[0]?.absF).toBe(145);

    // Case C: タイマー満了 (timeout) による強制移行と、wave_clears 簡易指定および未到達 Wave の非出現
    const timeoutChart = structuredClone(chart);
    timeoutChart.enemy_defeats = { w1_scout_a: 20 }; // w1_scout_b 撃破なし -> timeout_f: 180 で移行
    timeoutChart.wave_clears = { wave_2: 240 }; // Wave 2 は 180+15=195開始、240全滅 -> Wave 3 は 255開始
    const toRes = resolveStageWaves(stage, timeoutChart);
    expect(toRes.waveById.wave_1?.advanceReason).toBe('timeout');
    expect(toRes.waveById.wave_1?.effectiveEndF).toBe(180);
    expect(toRes.waveById.wave_2?.startF).toBe(195);
    expect(toRes.waveById.wave_2?.advanceReason).toBe('cleared');
    expect(toRes.waveById.wave_3?.startF).toBe(255);
    // wave_clears フォールバックにより Wave 2 の全敵が 240F 撃破扱いになること
    expect(toRes.enemyById.w2_elite?.defeatedF).toBe(240);
    expect(toRes.enemyById.w2_guard?.defeatedF).toBe(240);

    // Case D: timeout_f: null かつ全滅未指定の Wave の次 Wave は unreached となりタイムラインへ出現しないこと
    const unreachedDataset = cloneBundled();
    unreachedDataset.stages.black_abyss_waves_sample.waves![0]!.timeout_f = null;
    unreachedDataset.charts.waves_sample.enemy_defeats = { w1_scout_a: 20 };
    unreachedDataset.charts.waves_sample.wave_clears = undefined;
    const unreachedSim = buildTimeline(unreachedDataset, 'waves_sample');
    expect(unreachedSim.waveResolution.waveById.wave_1?.advanceReason).toBe('unreached');
    expect(unreachedSim.waveResolution.waveById.wave_2?.startF).toBeNull();
    expect(unreachedSim.waveResolution.enemyById.w2_elite?.reachable).toBe(false);
    expect(
      unreachedSim.events.some(
        (ev) => ev.kind === 'enemy_appear' && ev.enemyId === 'w2_elite'
      )
    ).toBe(false);
  });

  it('handles enemy defeat exit, DamageLedger exclusion, single-target bonus, and Wave lint diagnostics (ja & en)', () => {
    const dataset = cloneBundled();
    // テスト用シナリオ:
    // - w1_scout_a を 15F に撃破（wcmd_1 の 22F 着弾は撃破後なので計上除外＆TARGET_ALREADY_DEFEATED 対象）
    // - w1_scout_b を 10F に撃破（出現 30F より前なので DEFEAT_BEFORE_APPEAR 検出）
    // - さらに明示 target_unit で撃破済み w1_scout_a へ着弾するコマンドを追加
    const chart = dataset.charts.waves_sample;
    chart.enemy_defeats = {
      w1_scout_a: 15,
      w1_scout_b: 10, // appearF=30 より前 -> DEFEAT_BEFORE_APPEAR
      w2_elite: 110,
      w3_boss: 365,
    };
    chart.commands = [
      {
        id: 'late_hit_on_defeated',
        input_f: 20,
        sub_f: 0,
        actor: 'falulu',
        action_id: 'fal_ecb',
        purpose: 'action',
        target_unit: 'w1_scout_a',
        target_pos: { x: 6, y: 1 },
        max_seq: 1, // 25F 着弾 (w1_scout_a 撃破 15F の後)
        depends_on: [],
        tier: 'core',
      },
    ];

    const sim = buildTimeline(dataset, 'waves_sample');

    // 撃破前 (14F) は生存・索敵可、撃破時点 (15F) 以降は defeated=true, targetable=false
    const snap14 = getStateAt(sim, 14, 0);
    expect(snap14.enemies.w1_scout_a?.defeated).toBe(false);
    expect(snap14.enemies.w1_scout_a?.targetable).toBe(true);

    const snap15 = getStateAt(sim, 15, 0);
    expect(snap15.enemies.w1_scout_a?.defeated).toBe(true);
    expect(snap15.enemies.w1_scout_a?.targetable).toBe(false);

    // 撃破済み敵への 25F 着弾は DamageLedger へ計上されず、マークも付与されないこと
    const snap25 = getStateAt(sim, 25, 0);
    expect(Object.keys(snap25.enemies.w1_scout_a?.marks ?? {})).toHaveLength(0);
    const ledger = buildDamageLedger(sim, dataset.rules, dataset);
    expect(ledger.hits.some((h) => h.targetEnemyId === 'w1_scout_a')).toBe(false);

    // 単体対象ボーナス: w1_scout_a が退場済みで場に残っている敵が 1 体 (w1_scout_b 出現 30F、または他単体敵) のとき有効化されること
    const singleTargetDataset = cloneBundled();
    singleTargetDataset.charts.waves_sample.enemy_defeats = {
      w1_scout_a: 24,
      w1_scout_b: 35,
      w2_elite: 110,
      w2_guard: 120,
      w3_boss: 365,
    };
    const stSim = buildTimeline(singleTargetDataset, 'waves_sample');
    // Wave 3 (startF = 120 + 15 = 135) 時点では前 Wave 全敵退場済み・w3_boss 単体のみ生存
    const stSnap = getStateAt(stSim, 145, 0);
    const bd = evaluateDamageBreakdown(
      stSnap,
      singleTargetDataset.rules,
      singleTargetDataset,
      'requiem',
      'req_ult4',
      'w3_boss'
    );
    const skillScale = bd.buckets.find((b) => b.bucketId === 'skill_scale');
    expect(skillScale?.entries.some((e) => e.status === 'active' && e.rawValue === 0.4)).toBe(true);

    // リント診断（JA / EN 両ロケール対応）: TARGET_ALREADY_DEFEATED と DEFEAT_BEFORE_APPEAR を検出
    const diagsJa = lintTimeline(sim, 'ja');
    const diagsEn = lintTimeline(sim, 'en');

    const defeatedJa = diagsJa.find((d) => d.code === 'TARGET_ALREADY_DEFEATED');
    const defeatedEn = diagsEn.find((d) => d.code === 'TARGET_ALREADY_DEFEATED');
    expect(defeatedJa?.severity).toBe('warning');
    expect(defeatedJa?.message).toContain('撃破');
    expect(defeatedEn?.severity).toBe('warning');
    expect(defeatedEn?.message).toContain('already-defeated');

    const beforeAppearJa = diagsJa.find((d) => d.code === 'DEFEAT_BEFORE_APPEAR');
    const beforeAppearEn = diagsEn.find((d) => d.code === 'DEFEAT_BEFORE_APPEAR');
    expect(beforeAppearJa?.severity).toBe('warning');
    expect(beforeAppearJa?.message).toContain('出現フレーム');
    expect(beforeAppearEn?.severity).toBe('warning');
    expect(beforeAppearEn?.message).toContain('earlier than its resolved appear frame');

    // wave_clears が theoreticalEarliestClearF より前の矛盾も DEFEAT_BEFORE_APPEAR で検出
    const badClearDataset = cloneBundled();
    badClearDataset.charts.waves_sample.enemy_defeats = undefined;
    badClearDataset.charts.waves_sample.wave_clears = { wave_1: 12 }; // earliest = 30
    const badClearSim = buildTimeline(badClearDataset, 'waves_sample');
    const badClearDiags = lintTimeline(badClearSim, 'ja');
    expect(badClearDiags.some((d) => d.code === 'DEFEAT_BEFORE_APPEAR' && d.targetId === 'wave_1')).toBe(
      true
    );
    // 安全クランプにより次 Wave 開始は 30 + 15 = 45F へ保護されること
    expect(badClearSim.waveResolution.waveById.wave_2?.startF).toBe(45);
  });

  it('loads and validates the bundled waves_sample.yaml end-to-end with UI wave lanes and log rows', () => {
    const dataset = cloneBundled();
    expect(validateDatasetIntegrity(dataset)).toEqual([]);
    expect(dataset.stages.black_abyss_waves_sample).toBeDefined();
    expect(dataset.charts.waves_sample).toBeDefined();

    const sim = buildTimeline(dataset, 'waves_sample', 'ja');
    const diags = lintTimeline(sim, 'ja');
    const hardErrors = diags.filter((d) => d.severity === 'error' || d.severity === 'warning');
    expect(hardErrors).toEqual([]);

    // Wave 1 (+5F cleared) -> Wave 2 (50F start, 290F timeout) -> Wave 3 (305F start)
    expect(sim.waveResolution.waveById.wave_1?.advanceReason).toBe('cleared');
    expect(sim.waveResolution.waveById.wave_1?.lossF).toBe(5);
    expect(sim.waveResolution.waveById.wave_2?.startF).toBe(50);
    expect(sim.waveResolution.waveById.wave_2?.advanceReason).toBe('timeout');
    expect(sim.waveResolution.waveById.wave_3?.startF).toBe(305);
    expect(getCurrentWaveAt(sim.waveResolution, 0)?.id).toBe('wave_1');
    expect(getCurrentWaveAt(sim.waveResolution, 50)?.id).toBe('wave_2');
    expect(getCurrentWaveAt(sim.waveResolution, 305)?.id).toBe('wave_3');

    // Wave 3 ボスのコア露出 (305+45=350F) -> 352F ブレイク -> 354F/360F 着弾 -> 365F 撃破退場
    const snap354 = getStateAt(sim, 354, 0, { maxPriority: 20 });
    expect(snap354.enemies.w3_boss?.coreState).toBe('broken');
    expect(snap354.enemies.w3_boss?.defeated).toBe(false);

    const snap365 = getStateAt(sim, 365, 0);
    expect(snap365.enemies.w3_boss?.defeated).toBe(true);
    expect(snap365.enemies.w3_boss?.targetable).toBe(false);

    // UI ヘルパ検証: 最上段 Wave 帯レーン・敵生存期間バー・撃破ピン・ログ行・フローマイルストーン
    const ledger = buildDamageLedger(sim, dataset.rules, dataset, 'ja');
    const lanes = buildTimelineLanes(sim, sim.timeLimitF, ledger, undefined, 'ja');
    expect(lanes[0]?.kind).toBe('wave');
    expect(lanes[0]?.bands).toHaveLength(3);
    expect(lanes[1]?.kind).toBe('damage_summary');

    const w3BossLane = lanes.find((l) => l.unitId === 'w3_boss');
    expect(w3BossLane?.bands.some((b) => b.kind === 'enemy_alive')).toBe(true);
    expect(w3BossLane?.pins.some((p) => p.kind === 'enemy_defeat' && p.abs_f === 365)).toBe(true);

    const logs = buildLogRows(sim, ledger, undefined, 'ja');
    expect(logs.filter((r) => r.kind === 'wave_start')).toHaveLength(3);
    expect(logs.filter((r) => r.kind === 'enemy_defeat')).toHaveLength(4);

    const flowGroups = buildPhaseFlowGroups(sim, false, 'ja');
    const allMilestones = flowGroups.flatMap((g) => g.milestones ?? []);
    expect(allMilestones.some((m) => m.kind === 'wave_start')).toBe(true);
    expect(allMilestones.some((m) => m.kind === 'enemy_defeat')).toBe(true);
  });
});
