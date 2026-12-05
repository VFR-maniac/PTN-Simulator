// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { describe, expect, it } from 'vitest';
import {
  analyzeChartVerifications,
  buildDamageLedger,
  buildTimeline,
  collectGlobalPendingVerifications,
  findOptimalCrimebrands,
  formatVerificationReportTemplate,
  getStateAt,
  lintTimeline,
} from '../../src/engine/index.ts';
import { buildEasyReplayFeed } from '../../src/ui/easy_replay_feed.ts';
import { snapToAdjacentDamageFrame } from '../../src/ui/playback.ts';
import {
  buildTimelineLanes,
  getAvailableDamageActions,
  layoutTimelinePins,
  resolveAutoFormulaTarget,
} from '../../src/ui/view_helpers.ts';
import { loadClonedSampleDataset } from './fixtures.ts';

const CI_ENV = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env
  ?.CI;
const IS_CI = Boolean(CI_ENV) && CI_ENV !== 'false' && CI_ENV !== '0';
const FINDER_BUDGET_MS = IS_CI ? 2500 : 500;

describe('Generic Data-Driven Periodic DoT Engine & Lichen Departing Flame (periodic_dot)', () => {
  it('generates 15F periodic DoT ticks with strict duration expiry, enemy defeat, despawn, untargetable, and chart duration_f stops', () => {
    const dataset = loadClonedSampleDataset();
    const chart = dataset.charts.yakuzo_requiem6_sample!;
    const stage = dataset.stages.black_abyss_yakuzo!;

    // 1. 単発付与（30F持続・初回遅延15F・間隔15F）→ 付与30F + 15F = 45F, 60F の計2ティックで自動終了
    chart.commands = [
      {
        id: 'lic_burn_1',
        input_f: 30,
        sub_f: 0,
        actor: 'lichen',
        action_id: 'lichen_normal_burn',
        target_pos: { x: 5, y: 1 },
        purpose: 'action',
        depends_on: [],
        tier: 'core',
      },
    ];
    const simSingle = buildTimeline(dataset, 'yakuzo_requiem6_sample', 'ja');
    const ledgerSingle = buildDamageLedger(simSingle, dataset.rules, dataset, 'ja');
    const bossDotHits = ledgerSingle.hits.filter(
      (h) => h.targetEnemyId === 'boss_yakuzo' && h.isPeriodicDot
    );
    expect(bossDotHits.map((h) => h.absF)).toEqual([45, 60]);
    expect(bossDotHits.map((h) => h.dotTickIndex)).toEqual([1, 2]);
    expect(bossDotHits[0]?.dotId).toBe('lichen_departing_flame_dot');
    expect(bossDotHits[0]?.dotSourceMark).toBe('burn_mark');
    expect(bossDotHits[0]?.breakdown.isPeriodicDot).toBe(true);
    expect(bossDotHits[0]?.breakdown.dotSourceMark).toBe('burn_mark');
    expect(bossDotHits[0]?.breakdown.dotTickIndex).toBe(1);
    expect(bossDotHits[0]?.breakdown.dotEvaluationMode).toBe('dynamic');
    expect(bossDotHits[0]?.priority).toBe(20);
    // DoT ティックに対する誤警告（MISSING_MARK_PREREQ 等）が一切出ないこと
    expect(lintTimeline(simSingle).filter((d) => d.severity !== 'info')).toEqual([]);

    // 2. 敵撃破（enemy_defeats: 50F）で 60F のティックが厳密に停止すること
    const dsDefeat = loadClonedSampleDataset();
    dsDefeat.charts.yakuzo_requiem6_sample!.commands = [...chart.commands];
    dsDefeat.charts.yakuzo_requiem6_sample!.enemy_defeats = { boss_yakuzo: 50 };
    const simDefeat = buildTimeline(dsDefeat, 'yakuzo_requiem6_sample', 'ja');
    const ledgerDefeat = buildDamageLedger(simDefeat, dsDefeat.rules, dsDefeat, 'ja');
    expect(
      ledgerDefeat.hits
        .filter((h) => h.targetEnemyId === 'boss_yakuzo' && h.isPeriodicDot)
        .map((h) => h.absF)
    ).toEqual([45]);

    // 3. 敵消滅（spawn.despawn_f: 55F）およびチャート終端（chart.duration_f: 50F）で停止すること
    const dsDespawn = loadClonedSampleDataset();
    dsDespawn.charts.yakuzo_requiem6_sample!.commands = [...chart.commands];
    const bossDespawn = dsDespawn.stages[stage.id]!.enemies.find(
      (e) => e.instance_id === 'boss_yakuzo'
    )!;
    bossDespawn.spawn.despawn_f = 55;
    const simDespawn = buildTimeline(dsDespawn, 'yakuzo_requiem6_sample', 'ja');
    const ledgerDespawn = buildDamageLedger(simDespawn, dsDespawn.rules, dsDespawn, 'ja');
    expect(
      ledgerDespawn.hits
        .filter((h) => h.targetEnemyId === 'boss_yakuzo' && h.isPeriodicDot)
        .map((h) => h.absF)
    ).toEqual([45]);

    const dsDuration = loadClonedSampleDataset();
    dsDuration.charts.yakuzo_requiem6_sample!.commands = [...chart.commands];
    dsDuration.charts.yakuzo_requiem6_sample!.duration_f = 50;
    const simDuration = buildTimeline(dsDuration, 'yakuzo_requiem6_sample', 'ja');
    const ledgerDuration = buildDamageLedger(simDuration, dsDuration.rules, dsDuration, 'ja');
    expect(
      ledgerDuration.hits
        .filter((h) => h.targetEnemyId === 'boss_yakuzo' && h.isPeriodicDot)
        .map((h) => h.absF)
    ).toEqual([45]);

    // 4. targetable_f 未到達（mob_1: appear_f=45, targetable_f=52）の敵には付与・DoT ティック生成されないこと
    const dsUntargetable = loadClonedSampleDataset();
    dsUntargetable.charts.yakuzo_requiem6_sample!.initial_positions.lichen = { x: 7, y: 2 };
    dsUntargetable.charts.yakuzo_requiem6_sample!.commands = [
      {
        id: 'lic_early_mob',
        input_f: 48,
        sub_f: 0,
        actor: 'lichen',
        action_id: 'lichen_normal_burn',
        target_pos: { x: 7, y: 2 },
        purpose: 'action',
        depends_on: [],
        tier: 'core',
      },
    ];
    const simUntarg = buildTimeline(dsUntargetable, 'yakuzo_requiem6_sample', 'ja');
    const ledgerUntarg = buildDamageLedger(simUntarg, dsUntargetable.rules, dsUntargetable, 'ja');
    expect(ledgerUntarg.hits.filter((h) => h.targetEnemyId === 'mob_1')).toHaveLength(0);
  });

  it('scales with stacks, extends duration on refresh, and distinguishes keep_phase vs reset timer modes & custom mult_formula', () => {
    // 1. keep_phase（既定）: 10F(1層) -> 20F再付与(2層・期限50F) -> 35F再付与(3層・期限65F)
    //    位相維持なので 25F(1層), 40F(3層), 55F(3層) でティックし、期限 65F 内に 70F は入らない
    const dsKeep = loadClonedSampleDataset();
    dsKeep.charts.yakuzo_requiem6_sample!.commands = [
      {
        id: 'b1',
        input_f: 10,
        sub_f: 0,
        actor: 'lichen',
        action_id: 'lichen_normal_burn',
        target_pos: { x: 5, y: 1 },
        purpose: 'action',
        depends_on: [],
        tier: 'core',
      },
      {
        id: 'b2',
        input_f: 20,
        sub_f: 0,
        actor: 'lichen',
        action_id: 'lichen_normal_burn',
        target_pos: { x: 5, y: 1 },
        purpose: 'action',
        depends_on: [],
        tier: 'core',
      },
      {
        id: 'b3',
        input_f: 35,
        sub_f: 0,
        actor: 'lichen',
        action_id: 'lichen_normal_burn',
        target_pos: { x: 5, y: 1 },
        purpose: 'action',
        depends_on: [],
        tier: 'core',
      },
    ];
    const simKeep = buildTimeline(dsKeep, 'yakuzo_requiem6_sample', 'ja');
    const ledgerKeep = buildDamageLedger(simKeep, dsKeep.rules, dsKeep, 'ja');
    const keepHits = ledgerKeep.hits.filter((h) => h.isPeriodicDot);
    expect(keepHits.map((h) => h.absF)).toEqual([25, 40, 55]);
    // 25F時点では 20F 再付与済みのため 2層(baseMult=2.0)、40F/55F では 3層(baseMult=3.0)
    expect(keepHits.map((h) => h.breakdown.baseMultiplier)).toEqual([2, 3, 3]);

    // 2. reset モード: 10F付与(初回予定25F) -> 20F再付与で位相リセット(20+15=35F, 50F)
    const dsReset = loadClonedSampleDataset();
    dsReset.convicts.lichen!.periodic_dots[0]!.timer_refresh_mode = 'reset';
    dsReset.charts.yakuzo_requiem6_sample!.commands = [
      {
        id: 'r1',
        input_f: 10,
        sub_f: 0,
        actor: 'lichen',
        action_id: 'lichen_normal_burn',
        target_pos: { x: 5, y: 1 },
        purpose: 'action',
        depends_on: [],
        tier: 'core',
      },
      {
        id: 'r2',
        input_f: 20,
        sub_f: 0,
        actor: 'lichen',
        action_id: 'lichen_normal_burn',
        target_pos: { x: 5, y: 1 },
        purpose: 'action',
        depends_on: [],
        tier: 'core',
      },
    ];
    const simReset = buildTimeline(dsReset, 'yakuzo_requiem6_sample', 'ja');
    const ledgerReset = buildDamageLedger(simReset, dsReset.rules, dsReset, 'ja');
    const resetHits = ledgerReset.hits.filter((h) => h.isPeriodicDot);
    expect(resetHits.map((h) => h.absF)).toEqual([35, 50]);
    expect(resetHits.map((h) => h.breakdown.baseMultiplier)).toEqual([2, 2]);

    // 3. スキル Lv1 (0.50) と mult_formula（target.mark_stacks.burn_mark 参照）連動検証
    const dsFormula = loadClonedSampleDataset();
    dsFormula.rosters.yakuzo_requiem6_roster!.entries.find(
      (e) => e.convict_id === 'lichen'
    )!.skills = [1, 10, 10, 10];
    dsFormula.convicts.lichen!.periodic_dots[0]!.mult_formula =
      'base_mult * (1 + 0.5 * target.mark_stacks.burn_mark)';
    dsFormula.charts.yakuzo_requiem6_sample!.commands = [
      {
        id: 'f1',
        input_f: 10,
        sub_f: 0,
        actor: 'lichen',
        action_id: 'lichen_normal_burn',
        target_pos: { x: 5, y: 1 },
        purpose: 'action',
        depends_on: [],
        tier: 'core',
      },
      {
        id: 'f2',
        input_f: 15,
        sub_f: 0,
        actor: 'lichen',
        action_id: 'lichen_normal_burn',
        target_pos: { x: 5, y: 1 },
        purpose: 'action',
        depends_on: [],
        tier: 'core',
      },
    ];
    const simFormula = buildTimeline(dsFormula, 'yakuzo_requiem6_sample', 'ja');
    const ledgerFormula = buildDamageLedger(simFormula, dsFormula.rules, dsFormula, 'ja');
    const formulaHits = ledgerFormula.hits.filter((h) => h.isPeriodicDot);
    // base_mult = 0.50 (Lv1), 2 stacks => 0.50 * (1 + 0.5 * 2) = 1.00
    expect(formulaHits.map((h) => h.absF)).toEqual([25, 40]);
    expect(formulaHits[0]?.breakdown.baseMultiplier).toBeCloseTo(1.0, 6);
    expect(formulaHits[1]?.breakdown.baseMultiplier).toBeCloseTo(1.0, 6);
  });

  it('hand-verifies Lichen Unsealed white-stat swap (814), S4 x1.5 burn mark scaling, MDF subtraction, 5% min guarantee floor, and dynamic vs snapshot_on_apply', () => {
    const buildScenario = (evaluationMode: 'dynamic' | 'snapshot_on_apply') => {
      const ds = loadClonedSampleDataset();
      const roster = ds.rosters.yakuzo_requiem6_roster!;
      // 他キャラ由来の刻印・パッシブ干渉を完全に排除して手計算検算しやすい単騎構成にする
      roster.entries = [
        {
          convict_id: 'lichen',
          level: 90,
          shackle: 4, // S1 (+20% dmg_up during Unsealed) + S4 (burn_mark_dot independent_mul x1.5)
          compliance_pct: 100, // MDF +45 => Unsealed white ATK = 769 + 45 = 814
          overflow_level: 0,
          reforge_atk_bonus: 0,
          ecb_level: 3,
          skills: [10, 10, 10, 10],
          crimebrands: [],
          reconstructions: [],
        },
      ];
      ds.convicts.lichen!.periodic_dots[0]!.evaluation_mode = evaluationMode;
      ds.charts.yakuzo_requiem6_sample!.initial_positions = { lichen: { x: 5, y: 1 } };
      // 10F: 禁錮状態で離火付与（25F Tick#1: 禁錮 / 40F Tick#2: 33F破禁後）
      // 30F: 必殺『炎の要訣』(+3F=33Fで破禁突入: 白値ATK 467→814, 深化ATK+5%, S1与ダメ+20%, 敵被スキルダメUP+30%)
      ds.charts.yakuzo_requiem6_sample!.commands = [
        {
          id: 'c_burn',
          input_f: 10,
          sub_f: 0,
          actor: 'lichen',
          action_id: 'lichen_normal_burn',
          target_pos: { x: 5, y: 1 },
          purpose: 'action',
          depends_on: [],
          tier: 'core',
        },
        {
          id: 'c_ult',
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
      return ds;
    };

    // A. dynamic（既定仕様）
    const dsDyn = buildScenario('dynamic');
    const simDyn = buildTimeline(dsDyn, 'yakuzo_requiem6_sample', 'ja');
    const ledgerDyn = buildDamageLedger(simDyn, dsDyn.rules, dsDyn, 'ja', {
      enemyMdfOverride: 600,
      includeCrimebrandSlotStats: false,
    });
    const dynHits = ledgerDyn.hits.filter((h) => h.isPeriodicDot);
    expect(dynHits.map((h) => h.absF)).toEqual([25, 40]);

    // Tick #1 @ 25F (禁錮):
    //   baseAtk = 467, atkPctUp = 0 -> finalAtk = 467
    //   enemyMdf = 600 -> 467 - 600 < 467 * 0.05 = 23.35 -> 5% 保底発動!
    //   multiplierWithoutAtk = 1.00 * 1.50 (S4 burn_mark_dot) = 1.50
    //   estimatedDamage = 23.35 * 1.50 = 35.025 -> 35.03
    const tick1 = dynHits[0]!;
    expect(tick1.breakdown.statContext?.whiteStatSwapped).toBe(false);
    expect(tick1.breakdown.statContext?.baseAtk).toBe(467);
    expect(tick1.breakdown.statContext?.isMinimumGuaranteed).toBe(true);
    expect(tick1.breakdown.statContext?.effectiveAttackTerm).toBeCloseTo(467 * 0.05, 4);
    expect(tick1.effectiveMultiplier).toBeCloseTo(1.5, 6);
    expect(tick1.estimatedDamage).toBeCloseTo(467 * 0.05 * 1.5, 2);

    // Tick #2 @ 40F (破禁中・動的評価):
    //   baseAtk = 814 (769 + 45), atkPctUp = 0.05 (深化【破禁】) -> finalAtk = 814 * 1.05 = 854.7
    //   enemyMdf = 600 -> effectiveAttackTerm = 854.7 - 600 = 254.7 (保底解除!)
    //   dmg_up = +20% (1枷), independent_mul = x1.50 (4枷), 敵被スキルダメUP(+30%) は 'skill' タグ非所持のため非適用!
    //   multiplierWithoutAtk = 1.00 * 1.20 * 1.50 = 1.80
    //   totalEffectiveMultiplier = 1.00 * 1.05 * 1.20 * 1.50 = 1.89
    //   estimatedDamage = 254.7 * 1.80 = 458.46
    const tick2 = dynHits[1]!;
    expect(tick2.breakdown.statContext?.whiteStatSwapped).toBe(true);
    expect(tick2.breakdown.statContext?.baseAtk).toBe(814);
    expect(tick2.breakdown.statContext?.finalAtk).toBeCloseTo(854.7, 2);
    expect(tick2.breakdown.statContext?.isMinimumGuaranteed).toBe(false);
    expect(tick2.breakdown.statContext?.effectiveAttackTerm).toBeCloseTo(254.7, 2);
    expect(tick2.effectiveMultiplier).toBeCloseTo(1.89, 6);
    expect(tick2.estimatedDamage).toBeCloseTo(254.7 * 1.8, 2);
    // 必殺の被スキルダメUP が DoT へ誤適用されていないことを明示検証
    const skillVulnEntry = tick2.breakdown.buckets
      .find((b) => b.bucketId === 'dmg_taken_up')
      ?.entries.find((e) => e.modifierId === 'lichen_ult_skill_vuln');
    expect(skillVulnEntry?.status).toBe('inactive_condition');

    // B. snapshot_on_apply（付与時 10F スナップショット比較）:
    //    40F Tick#2 でも 10F 禁錮時の白値 ATK 467（入替なし・深化ATK+5%なし）を保持しつつ、
    //    動的乗区（S1 与ダメ+20%・S4 x1.5）は適用され、MDF 600 に対して 5% 保底が維持される
    const dsSnap = buildScenario('snapshot_on_apply');
    const simSnap = buildTimeline(dsSnap, 'yakuzo_requiem6_sample', 'ja');
    const ledgerSnap = buildDamageLedger(simSnap, dsSnap.rules, dsSnap, 'ja', {
      enemyMdfOverride: 600,
      includeCrimebrandSlotStats: false,
    });
    const snapTick2 = ledgerSnap.hits.filter((h) => h.isPeriodicDot)[1]!;
    expect(snapTick2.breakdown.dotEvaluationMode).toBe('snapshot_on_apply');
    expect(snapTick2.breakdown.statContext?.whiteStatSwapped).toBe(false);
    expect(snapTick2.breakdown.statContext?.baseAtk).toBe(467);
    expect(snapTick2.breakdown.statContext?.atkPctUp).toBe(0);
    expect(snapTick2.breakdown.statContext?.isMinimumGuaranteed).toBe(true);
    expect(snapTick2.estimatedDamage).toBeCloseTo(467 * 0.05 * 1.8, 2);
  });

  it('strictly scopes Lichen DoT pending_verifications to actual DoT ticks without leaking into non-DoT hits or other units', () => {
    const base = loadClonedSampleDataset();
    const globalItems = collectGlobalPendingVerifications(base);
    const dotPhaseItem = globalItems.find(
      (it) => it.itemKey === 'convict:lichen:lichen_dot_tick_phase'
    );
    const dotEvalItem = globalItems.find(
      (it) => it.itemKey === 'convict:lichen:lichen_dot_unsealed_stat_eval'
    );
    expect(dotPhaseItem?.status).toBe('assumed');
    expect(dotEvalItem?.status).toBe('assumed');
    expect(formatVerificationReportTemplate(dotPhaseItem!, 'ja')).toContain('first_tick_delay_f');
    expect(formatVerificationReportTemplate(dotEvalItem!, 'en')).toContain('evaluation_mode');

    // 1. 既定 yakuzo_requiem6_sample（離塵は離火未発動、レクイエム・曜のみ burn_mark 付与）:
    //    applier_scope: 'self' により離塵 DoT は発生せず、仮置きも activeItems へ誤計上されない
    const simBase = buildTimeline(base, 'yakuzo_requiem6_sample', 'ja');
    const ledgerBase = buildDamageLedger(simBase, base.rules, base, 'ja');
    expect(ledgerBase.hits.some((h) => h.isPeriodicDot)).toBe(false);
    const verifBase = analyzeChartVerifications(
      base,
      base.rosters.yakuzo_requiem6_roster!,
      base.stages.black_abyss_yakuzo!,
      simBase,
      ledgerBase
    );
    const baseActiveKeys = verifBase.activeItems.map((a) => a.item.itemKey);
    expect(baseActiveKeys).not.toContain('convict:lichen:lichen_dot_tick_phase');
    expect(baseActiveKeys).not.toContain('convict:lichen:lichen_dot_unsealed_stat_eval');

    // 2. 離塵が離火を発動して DoT ティックが実発生した場合:
    //    DoT ヒットの breakdown.verification と analyzeChartVerifications.activeItems に厳密計上され、
    //    同チャート内の別キャラヒット（レクイエム等）には混入しない
    const dsWithDot = loadClonedSampleDataset();
    dsWithDot.charts.yakuzo_requiem6_sample!.commands.push({
      id: 'cmd_lichen_burn',
      input_f: 80,
      sub_f: 0,
      actor: 'lichen',
      action_id: 'lichen_normal_burn',
      target_pos: { x: 5, y: 1 },
      purpose: 'action',
      depends_on: [],
      tier: 'core',
    });
    const simWithDot = buildTimeline(dsWithDot, 'yakuzo_requiem6_sample', 'ja');
    const ledgerWithDot = buildDamageLedger(simWithDot, dsWithDot.rules, dsWithDot, 'ja');
    const dotHits = ledgerWithDot.hits.filter((h) => h.isPeriodicDot);
    expect(dotHits.map((h) => h.absF)).toEqual([95, 110]);
    for (const dh of dotHits) {
      const keys = dh.breakdown.verification?.items.map((it) => it.itemKey) ?? [];
      expect(keys).toContain('convict:lichen:lichen_dot_tick_phase');
      expect(keys).toContain('convict:lichen:lichen_dot_unsealed_stat_eval');
    }
    const reqHit = ledgerWithDot.hits.find((h) => h.casterId === 'requiem' && !h.isPeriodicDot)!;
    const reqKeys = reqHit.breakdown.verification?.items.map((it) => it.itemKey) ?? [];
    expect(reqKeys).not.toContain('convict:lichen:lichen_dot_tick_phase');
    expect(reqKeys).not.toContain('convict:lichen:lichen_dot_unsealed_stat_eval');

    const verifWithDot = analyzeChartVerifications(
      dsWithDot,
      dsWithDot.rosters.yakuzo_requiem6_roster!,
      dsWithDot.stages.black_abyss_yakuzo!,
      simWithDot,
      ledgerWithDot
    );
    const activeKeys = verifWithDot.activeItems.map((a) => a.item.itemKey);
    expect(activeKeys).toContain('convict:lichen:lichen_dot_tick_phase');
    expect(activeKeys).toContain('convict:lichen:lichen_dot_unsealed_stat_eval');
  });

  it('preserves crimebrand_finder < 500ms performance and exact manual parity with heavy Periodic DoT ticks on yakuzo_requiem6_sample', () => {
    const dataset = loadClonedSampleDataset();
    const chart = dataset.charts.yakuzo_requiem6_sample!;
    const roster = dataset.rosters.yakuzo_requiem6_roster!;
    // 15F 刻みで離火を 8 回連続投入して大量の周期 DoT ティックを発生させる負荷シナリオ
    for (let f = 15; f <= 120; f += 15) {
      chart.commands.push({
        id: `cmd_dot_${f}`,
        input_f: f,
        sub_f: 0,
        actor: 'lichen',
        action_id: 'lichen_normal_burn',
        target_pos: { x: 5, y: 1 },
        purpose: 'action',
        depends_on: [],
        tier: 'core',
      });
    }

    // 並列 Vitest 実行時のコールド JIT スパイクを除外するための計測前軽量ウォームアップ
    findOptimalCrimebrands({
      dataset,
      roster,
      chart,
      locale: 'ja',
      unitId: 'lichen',
      mode: 'chart_total',
      evaluationScope: 'team_total',
      scoreMetric: 'estimated_damage',
      includeCrimebrandSlotStats: true,
      enemyMdfOverride: 800,
      topN: 3,
    });

    const t0 = performance.now();
    const res = findOptimalCrimebrands({
      dataset,
      roster,
      chart,
      locale: 'ja',
      unitId: 'lichen',
      mode: 'chart_total',
      evaluationScope: 'team_total',
      scoreMetric: 'estimated_damage',
      includeCrimebrandSlotStats: true,
      enemyMdfOverride: 800,
      topN: 8,
    });
    const elapsed = performance.now() - t0;

    expect(elapsed).toBeLessThan(FINDER_BUDGET_MS);
    expect(res.rankings.length).toBeGreaterThan(0);

    // 上位 2 件が手動フル再シミュレーション結果（DoT ティック込み）と完全一致すること
    for (const cand of res.rankings.slice(0, 2)) {
      const manualDs = loadClonedSampleDataset();
      manualDs.charts.yakuzo_requiem6_sample!.commands = structuredClone(chart.commands);
      manualDs.rosters.yakuzo_requiem6_roster!.entries.find(
        (e) => e.convict_id === 'lichen'
      )!.crimebrands = [...cand.crimebrandIds];
      const manualSim = buildTimeline(manualDs, 'yakuzo_requiem6_sample', 'ja');
      const manualLedger = buildDamageLedger(manualSim, manualDs.rules, manualDs, 'ja', {
        includeCrimebrandSlotStats: true,
        enemyMdfOverride: 800,
      });
      expect(manualLedger.hits.some((h) => h.isPeriodicDot)).toBe(true);
      const expectedDmg = manualLedger.hits.reduce((acc, h) => acc + (h.estimatedDamage ?? 0), 0);
      const expectedMult = manualLedger.hits.reduce((acc, h) => acc + h.effectiveMultiplier, 0);
      expect(cand.estimatedDamage).toBeCloseTo(expectedDmg, 1);
      expect(cand.multiplierScore).toBeCloseTo(expectedMult, 4);
    }
  });

  it('integrates Periodic DoT cleanly with UI timeline lanes, compact pin layout, auto formula focus, easy replay feed, and damage frame snapping', () => {
    const dataset = loadClonedSampleDataset();
    dataset.charts.yakuzo_requiem6_sample!.commands.push({
      id: 'cmd_lic_ui_dot',
      input_f: 40,
      sub_f: 0,
      actor: 'lichen',
      action_id: 'lichen_normal_burn',
      target_pos: { x: 5, y: 1 },
      purpose: 'action',
      depends_on: [],
      tier: 'core',
    });

    const sim = buildTimeline(dataset, 'yakuzo_requiem6_sample', 'ja');
    const ledger = buildDamageLedger(sim, dataset.rules, dataset, 'ja');

    // 1. 55F / 70F の DoT ティックへダメージフレームスナップできること
    const nextFrom40 = snapToAdjacentDamageFrame({ abs_f: 40, sub_f: 0 }, ledger.damageFrames, 'next');
    expect(nextFrom40).toEqual({ abs_f: 55, sub_f: 0 });
    const nextFrom55 = snapToAdjacentDamageFrame({ abs_f: 55, sub_f: 0 }, ledger.damageFrames, 'next');
    expect(nextFrom55).toEqual({ abs_f: 70, sub_f: 0 });

    // 2. resolveAutoFormulaTarget が 55F の DoT ティックへ自動フォーカスし periodicDot メタデータを渡すこと
    const availableOpts = getAvailableDamageActions(dataset, sim.roster, 'ja');
    expect(
      availableOpts.some((o) => o.casterId === 'lichen' && o.actionId === 'lichen_normal_burn')
    ).toBe(true);
    const snap55 = getStateAt(sim, 55, 0, { maxPriority: 20, locale: 'ja' });
    const autoTarget = resolveAutoFormulaTarget(snap55, 'boss_yakuzo', availableOpts);
    expect(autoTarget?.isAutoHit).toBe(true);
    expect(autoTarget?.casterId).toBe('lichen');
    expect(autoTarget?.periodicDot?.dotId).toBe('lichen_departing_flame_dot');
    expect(autoTarget?.periodicDot?.tickIndex).toBe(1);

    // 3. TimelinePane 用レーン＆レイアウトで 15F DoT ピンが isPeriodicDot として低ズーム時コンパクト化されること
    const lanes = buildTimelineLanes(sim, 150, ledger, undefined, 'ja', 'multiplier');
    const summaryLane = lanes.find((l) => l.kind === 'damage_summary')!;
    const dotSummaryPin = summaryLane.pins.find((p) => p.abs_f === 55);
    expect(dotSummaryPin?.isPeriodicDot).toBe(true);
    const positionedLowZoom = layoutTimelinePins(summaryLane.pins, 3.0, 'damage_summary', 1.0);
    const placedDotPin = positionedLowZoom.find((p) => p.pin.abs_f === 55);
    expect(placedDotPin?.showLabel).toBe(false);

    // 4. かんたんリプレイフィードが DoT 導入後も正常生成されること
    const feed = buildEasyReplayFeed(sim, ledger, null, 'ja');
    expect(feed.length).toBeGreaterThanOrEqual(10);
    expect(feed.some((item) => item.commandId === 'cmd_lic_ui_dot')).toBe(true);
  });
});
