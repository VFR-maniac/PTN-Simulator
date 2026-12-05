// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { describe, expect, it } from 'vitest';
import { loadBundledDataset } from '../../src/data/loader.ts';
import {
  analyzeBattleResources,
  analyzeChartVerifications,
  BASE_STAT_INTERPOLATION_ITEM_KEY,
  buildDamageLedger,
  buildTimeline,
  collectGlobalPendingVerifications,
  evaluateDamageBreakdown,
  findOptimalCrimebrands,
  formatVerificationReportTemplate,
  getStateAt,
} from '../../src/engine/index.ts';
import {
  ChartFileSchema,
  ConvictSchema,
  PendingVerificationListSchema,
  RosterFileSchema,
  type ChartFile,
  type GameDataset,
  type RosterFile,
} from '../../src/schema/index.ts';

const CI_ENV = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env
  ?.CI;
const IS_CI = Boolean(CI_ENV) && CI_ENV !== 'false' && CI_ENV !== '0';
const FINDER_BUDGET_MS = IS_CI ? 2500 : 500;

function loadValidDataset(): GameDataset {
  const res = loadBundledDataset();
  if (!res.ok) {
    throw new Error(`Expected bundled dataset to load cleanly: ${JSON.stringify(res.issues)}`);
  }
  return res.data;
}

describe('Verification Registry & Per-Hit Pending Verification Tracer (v0.23.0)', () => {
  it('collects global pending verifications across all masters without duplicates and excludes verified entries (e.g. Requiem req_ult1 8F)', () => {
    const dataset = loadValidDataset();
    const globalItems = collectGlobalPendingVerifications(dataset);

    expect(globalItems.length).toBeGreaterThan(20);

    // itemKey の重複が一切ないこと
    const keys = globalItems.map((it) => it.itemKey);
    expect(new Set(keys).size).toBe(keys.length);

    // 必須ソース種別（convict / crimebrand / potestas / stage / engine）がすべて網羅されていること
    const sourceTypes = new Set(globalItems.map((it) => it.sourceType));
    expect(sourceTypes.has('convict')).toBe(true);
    expect(sourceTypes.has('crimebrand')).toBe(true);
    expect(sourceTypes.has('potestas')).toBe(true);
    expect(sourceTypes.has('stage')).toBe(true);
    expect(sourceTypes.has('engine')).toBe(true);

    // 組み込み中間レベル補間ルール（estimated）が含まれること
    const interp = globalItems.find((it) => it.itemKey === BASE_STAT_INTERPOLATION_ITEM_KEY);
    expect(interp).toBeDefined();
    expect(interp?.status).toBe('estimated');
    expect(interp?.category).toBe('base_stat_curve');
    expect(interp?.filePath).toBe('src/engine/stats.ts');

    // 確定済みの項目を誤計上していないこと：
    // 1. レクイエム req_ult1 (8F, confidence: measured) は未検証一覧に含まれない
    const reqItems = globalItems.filter((it) => it.sourceType === 'convict' && it.sourceId === 'requiem');
    expect(reqItems.some((it) => it.scope?.skill_ids?.includes('req_ult1'))).toBe(false);
    expect(reqItems.some((it) => it.fieldPath.includes('req_ult1'))).toBe(false);
    // 2. レクイエムの仮置きアクション（req_ult2 / req_ult3 / req_ecb / req_normal）は重複なく収録される
    expect(reqItems.some((it) => it.scope?.skill_ids?.includes('req_ult2'))).toBe(true);
    expect(reqItems.some((it) => it.scope?.skill_ids?.includes('req_ult3'))).toBe(true);
    expect(reqItems.some((it) => it.scope?.skill_ids?.includes('req_ecb'))).toBe(true);
    // 3. 局長権能 empower (3F, confidence: measured) は未検証一覧に含まれない
    expect(globalItems.some((it) => it.sourceType === 'potestas' && it.sourceId === 'empower')).toBe(false);
    // 4. 全18体の Lv1/Lv90 基礎ステ（HP/ATK/DEF/MDF）は未検証扱いされず、確定済み16体の服従度報酬も未検証扱いされない
    //    （ラビリンス服従度 30〜50%・イェレナ攻速および服従度 50% ATK は estimated として正直に登録される）
    expect(
      globalItems.some(
        (it) =>
          it.sourceType === 'convict' &&
          (it.fieldPath.includes('base_stats.lv1') || it.fieldPath.includes('base_stats.lv90'))
      )
    ).toBe(false);
    expect(
      globalItems.some(
        (it) =>
          it.sourceType === 'convict' &&
          it.sourceId !== 'labyrinth' &&
          it.sourceId !== 'jelena' &&
          it.fieldPath.includes('compliance_bonuses')
      )
    ).toBe(false);
    expect(
      globalItems.some(
        (it) =>
          it.sourceType === 'convict' &&
          it.sourceId === 'labyrinth' &&
          it.status === 'estimated' &&
          it.fieldPath.includes('compliance_bonuses')
      )
    ).toBe(true);
    expect(
      globalItems.some(
        (it) =>
          it.sourceType === 'convict' &&
          it.sourceId === 'jelena' &&
          it.status === 'estimated' &&
          it.fieldPath === 'compliance_bonuses[4].atk'
      )
    ).toBe(true);

    // 5. Falulu (measured_cn) は estimated のグローバル実機再検算と assumed の通常攻撃が重複なく登録される
    const falItems = globalItems.filter((it) => it.sourceType === 'convict' && it.sourceId === 'falulu');
    expect(falItems.some((it) => it.status === 'estimated' && it.scope?.skill_ids?.includes('fal_ecb'))).toBe(true);
    expect(falItems.some((it) => it.status === 'assumed' && it.scope?.skill_ids?.includes('fal_normal'))).toBe(true);
    expect(falItems.some((it) => it.origin === 'frame_accuracy')).toBe(false);

    // 6. Stage 仮置き（厄像 DEF/MDF 600・コア露出 90F）が収録されていること
    expect(globalItems.some((it) => it.itemKey === 'stage:black_abyss_yakuzo:yakuzo_boss_def_mdf')).toBe(true);
    expect(globalItems.some((it) => it.itemKey === 'stage:black_abyss_yakuzo:yakuzo_boss_core_expose')).toBe(true);

    // 7. Zod スキーマが重複 ID を厳格に拒絶すること
    const dupRes = PendingVerificationListSchema.safeParse([
      {
        id: 'dup_id',
        field_path: 'a.b',
        status: 'assumed',
        category: 'frame_timing',
        current_value: '3F',
        summary: 'a',
        how_to_verify: 'b',
      },
      {
        id: 'dup_id',
        field_path: 'c.d',
        status: 'assumed',
        category: 'frame_timing',
        current_value: '4F',
        summary: 'c',
        how_to_verify: 'd',
      },
    ]);
    expect(dupRes.success).toBe(false);

    // 8. カスタム YAML（pending_verifications 未記述・confidence: assumed のみ）も自動抽出で統合されること
    const customConvict = ConvictSchema.parse({
      id: 'custom_test_unit',
      name: { ja: 'カスタム検証体', en: 'Custom Test Unit' },
      rarity: 'S',
      tendency: 'arcane',
      frame_accuracy: 'provisional',
      actions: [
        {
          id: 'custom_ult',
          name: { ja: 'カスタム必殺', en: 'Custom Ult' },
          category: 'ult',
          events: [
            {
              seq: 1,
              timing: { mode: 'fixed', offset_f: 6 },
              area: 'tile',
              confidence: 'assumed',
              effects: [{ type: 'dmg', pri: 20, mult: 5.0, defense_kind: 'magic', damage_tags: ['ult'] }],
            },
          ],
        },
      ],
    });
    const customDataset: GameDataset = {
      ...dataset,
      convicts: { ...dataset.convicts, [customConvict.id]: customConvict },
    };
    const customGlobal = collectGlobalPendingVerifications(customDataset);
    const customItems = customGlobal.filter(
      (it) => it.sourceType === 'convict' && it.sourceId === 'custom_test_unit'
    );
    expect(customItems).toHaveLength(1);
    expect(customItems[0]?.origin).toBe('event_confidence');
    expect(customItems[0]?.status).toBe('assumed');
    expect(customItems[0]?.scope?.skill_ids).toEqual(['custom_ult']);
  });

  it('traces per-damage-event pending verifications strictly without leaking unrelated units, unused skills, or Lv90 interpolation', () => {
    const baseDataset = loadValidDataset();

    // 検証用ミニ編成：Requiem (Lv90) + Yao (Lv90、未発動・無関係)
    const testRoster: RosterFile = RosterFileSchema.parse({
      id: 'verify_strict_roster',
      name: { ja: '検証用編成', en: 'Verification Roster' },
      chief_potestas: 'empower',
      entries: [
        {
          convict_id: 'requiem',
          level: 90,
          shackle: 0,
          compliance_pct: 100,
          ecb_level: 0,
          skills: [10, 10, 10, 10],
          crimebrands: [],
        },
        {
          convict_id: 'yao',
          level: 90,
          shackle: 0,
          compliance_pct: 100,
          ecb_level: 0,
          skills: [10, 10, 10, 10],
          crimebrands: [],
        },
      ],
    });

    const testChart: ChartFile = ChartFileSchema.parse({
      id: 'verify_strict_chart',
      name: { ja: '検証用チャート', en: 'Verification Chart' },
      stage_id: 'black_abyss_yakuzo',
      roster_id: testRoster.id,
      initial_positions: {
        requiem: { x: 3, y: 2 },
        yao: { x: 2, y: 2 },
      },
      commands: [
        {
          id: 'cmd_req_u1',
          input_f: 300,
          sub_f: 0,
          actor: 'requiem',
          action_id: 'req_ult1',
          target_pos: { x: 5, y: 2 },
        },
        {
          id: 'cmd_req_u2',
          input_f: 600,
          sub_f: 0,
          actor: 'requiem',
          action_id: 'req_ult2',
          target_pos: { x: 5, y: 2 },
        },
      ],
    });

    const dataset: GameDataset = {
      ...baseDataset,
      rosters: { ...baseDataset.rosters, [testRoster.id]: testRoster },
      charts: { ...baseDataset.charts, [testChart.id]: testChart },
    };

    const sim = buildTimeline(dataset, testChart.id);
    const ledger = buildDamageLedger(sim, dataset.rules, dataset, 'ja');

    // 1. req_ult1 (8F, measured) -> boss_yakuzo (18F)
    const ult1Hit = ledger.hits.find((h) => h.actionId === 'req_ult1' && h.targetEnemyId === 'boss_yakuzo');
    expect(ult1Hit).toBeDefined();
    const ult1Keys = (ult1Hit?.breakdown.verification?.items ?? []).map((it) => it.itemKey);

    // 対象敵 boss_yakuzo の参考 DEF/MDF とコア露出タイミングは計上される
    expect(ult1Keys).toContain('stage:black_abyss_yakuzo:yakuzo_boss_def_mdf');
    expect(ult1Keys).toContain('stage:black_abyss_yakuzo:yakuzo_boss_core_expose');
    // req_ult1 自体は実測済み(8F)なので requiem の仮置きは 0 件
    expect(ult1Keys.some((k) => k.startsWith('convict:requiem:'))).toBe(false);
    // 無関係な味方 yao や mob_1 の仮置き、Lv90 補間は一切混入しない
    expect(ult1Keys.some((k) => k.startsWith('convict:yao:'))).toBe(false);
    expect(ult1Keys).not.toContain('stage:black_abyss_yakuzo:yakuzo_mob1_def_mdf');
    expect(ult1Keys).not.toContain(BASE_STAT_INTERPOLATION_ITEM_KEY);
    // DamageHitRecord 側ミラーが breakdown.verification と一致すること
    expect(ult1Hit?.verification).toEqual(ult1Hit?.breakdown.verification);

    // 2. 仮想敵 MDF 上書き時はステージ参考 DEF/MDF 仮置きが外れること
    const hitSnap308 = getStateAt(sim, 308, 0, { maxPriority: 20 });
    const overriddenBd = evaluateDamageBreakdown(
      hitSnap308,
      dataset.rules,
      dataset,
      'requiem',
      'req_ult1',
      'boss_yakuzo',
      { seq: 1, enemyMdfOverride: 500 }
    );
    const overriddenKeys = (overriddenBd.verification?.items ?? []).map((it) => it.itemKey);
    expect(overriddenKeys).not.toContain('stage:black_abyss_yakuzo:yakuzo_boss_def_mdf');

    // 3. req_ult2 (4F, assumed) -> boss_yakuzo (34F) では req_ult2_timing のみが追加計上され、req_ult3 / req_ecb は混入しない
    const ult2Hit = ledger.hits.find((h) => h.actionId === 'req_ult2' && h.targetEnemyId === 'boss_yakuzo');
    expect(ult2Hit).toBeDefined();
    const ult2Keys = (ult2Hit?.breakdown.verification?.items ?? []).map((it) => it.itemKey);
    expect(ult2Keys).toContain('convict:requiem:req_ult2_timing');
    expect(ult2Keys).not.toContain('convict:requiem:req_ult3_timing');
    expect(ult2Keys).not.toContain('convict:requiem:req_ecb_timing');

    // 4. 攻撃者が Lv80 の場合は中間レベル補間 (estimated) が発火し、Lv1 / Lv90 では発火しないこと
    const lv80Roster: RosterFile = {
      ...testRoster,
      id: 'verify_lv80_roster',
      entries: testRoster.entries.map((e) =>
        e.convict_id === 'requiem' ? { ...e, level: 80 } : e
      ),
    };
    const lv1Roster: RosterFile = {
      ...testRoster,
      id: 'verify_lv1_roster',
      entries: testRoster.entries.map((e) =>
        e.convict_id === 'requiem' ? { ...e, level: 1 } : e
      ),
    };
    const lvDataset: GameDataset = {
      ...dataset,
      rosters: {
        ...dataset.rosters,
        [lv80Roster.id]: lv80Roster,
        [lv1Roster.id]: lv1Roster,
      },
      charts: {
        ...dataset.charts,
        chart_lv80: { ...testChart, id: 'chart_lv80', roster_id: lv80Roster.id },
        chart_lv1: { ...testChart, id: 'chart_lv1', roster_id: lv1Roster.id },
      },
    };

    const sim80 = buildTimeline(lvDataset, 'chart_lv80');
    const bd80 = evaluateDamageBreakdown(
      getStateAt(sim80, 18, 0, { maxPriority: 20 }),
      lvDataset.rules,
      lvDataset,
      'requiem',
      'req_ult1',
      'boss_yakuzo',
      { seq: 1 }
    );
    expect(bd80.verification?.estimatedCount).toBe(1);
    expect(bd80.verification?.items.some((it) => it.itemKey === BASE_STAT_INTERPOLATION_ITEM_KEY)).toBe(true);

    const sim1 = buildTimeline(lvDataset, 'chart_lv1');
    const bd1 = evaluateDamageBreakdown(
      getStateAt(sim1, 18, 0, { maxPriority: 20 }),
      lvDataset.rules,
      lvDataset,
      'requiem',
      'req_ult1',
      'boss_yakuzo',
      { seq: 1 }
    );
    expect(bd1.verification?.items.some((it) => it.itemKey === BASE_STAT_INTERPOLATION_ITEM_KEY)).toBe(false);

    // 5. 白値転送元（曜『災祭』の飲み込み対象・離塵）が Lv80 の場合、攻撃者曜が Lv90 でも中間補間が正しくトレースされること
    const yakuzoRoster = baseDataset.rosters.yakuzo_requiem6_roster!;
    const lv80LichenRoster: RosterFile = {
      ...yakuzoRoster,
      id: 'yakuzo_lv80_lichen_roster',
      entries: yakuzoRoster.entries.map((e) =>
        e.convict_id === 'lichen' ? { ...e, level: 80 } : e
      ),
    };
    const yakuzoChart = baseDataset.charts.yakuzo_requiem6_sample!;
    const transferDataset: GameDataset = {
      ...baseDataset,
      rosters: { ...baseDataset.rosters, [lv80LichenRoster.id]: lv80LichenRoster },
      charts: {
        ...baseDataset.charts,
        yakuzo_lv80_lichen_chart: {
          ...yakuzoChart,
          id: 'yakuzo_lv80_lichen_chart',
          roster_id: lv80LichenRoster.id,
        },
      },
    };
    const transferSim = buildTimeline(transferDataset, 'yakuzo_lv80_lichen_chart');
    const transferLedger = buildDamageLedger(transferSim, transferDataset.rules, transferDataset, 'ja');
    const yaoSunHit = transferLedger.hits.find((h) => h.casterId === 'yao' && h.actionId === 'yao_ult_sun');
    expect(yaoSunHit).toBeDefined();
    expect(
      yaoSunHit?.breakdown.verification?.items.some((it) => it.itemKey === BASE_STAT_INTERPOLATION_ITEM_KEY)
    ).toBe(true);
    // 一方、白値転送元ではない Requiem の hit には離塵 Lv80 の補間が混入しないこと
    const reqUlt4Hit = transferLedger.hits.find((h) => h.casterId === 'requiem' && h.actionId === 'req_ult4');
    expect(reqUlt4Hit).toBeDefined();
    expect(
      reqUlt4Hit?.breakdown.verification?.items.some((it) => it.itemKey === BASE_STAT_INTERPOLATION_ITEM_KEY)
    ).toBe(false);
  });

  it('separates activeItems from globalItems accurately in analyzeChartVerifications', () => {
    const dataset = loadValidDataset();
    const chart = dataset.charts.yakuzo_requiem6_sample!;
    const roster = dataset.rosters[chart.roster_id]!;
    const stage = dataset.stages[chart.stage_id]!;

    const sim = buildTimeline(dataset, chart.id);
    const ledger = buildDamageLedger(sim, dataset.rules, dataset, 'ja');
    const analysis = analyzeChartVerifications(dataset, roster, stage, sim, ledger);

    expect(analysis.stageId).toBe(stage.id);
    expect(analysis.rosterId).toBe(roster.id);
    expect(analysis.chartId).toBe(chart.id);
    expect(analysis.totalHitCount).toBe(ledger.hits.length);
    expect(analysis.activeTotalCount).toBeGreaterThan(0);
    expect(analysis.globalTotalCount).toBeGreaterThan(analysis.activeTotalCount);

    const activeKeys = analysis.activeItems.map((e) => e.item.itemKey);
    // チャートで実際に影響している仮置きが含まれること（req_ult4 全敵マス着弾により mob_1 も被弾対象）
    expect(activeKeys).toContain('stage:black_abyss_yakuzo:yakuzo_boss_def_mdf');
    expect(activeKeys).toContain('stage:black_abyss_yakuzo:yakuzo_boss_core_expose');
    expect(activeKeys).toContain('stage:black_abyss_yakuzo:yakuzo_mob1_def_mdf');
    expect(activeKeys).toContain('convict:yao:yao_ult_sun_timing');
    expect(activeKeys).toContain('convict:lichen:lichen_ult_timing');
    expect(activeKeys).toContain('convict:falulu:fal_cn_timing_gl_crosscheck');

    // チャートに無関係な項目（別ステージ・未発動スキル・未編成キャラ・未装着刻印・未使用権能・Lv90補間）は
    // activeItems へ混入しないが、globalItems には存在する
    expect(activeKeys).not.toContain('stage:black_abyss_waves_sample:waves_w3_boss_spec');
    expect(activeKeys).not.toContain('convict:requiem:req_ult2_timing');
    expect(activeKeys).not.toContain('convict:ariel:ariel_ult_timing');
    expect(activeKeys).not.toContain('crimebrand:oasis:oasis_mdf_reduction_order');
    expect(activeKeys).not.toContain('potestas:ignite:ignite_hit_timing');
    expect(activeKeys).not.toContain(BASE_STAT_INTERPOLATION_ITEM_KEY);

    const globalKeys = analysis.globalItems.map((it) => it.itemKey);
    expect(globalKeys).toContain('stage:black_abyss_waves_sample:waves_w3_boss_spec');
    expect(globalKeys).toContain('convict:requiem:req_ult2_timing');
    expect(globalKeys).toContain('convict:ariel:ariel_ult_timing');
    expect(globalKeys).toContain('crimebrand:oasis:oasis_mdf_reduction_order');
    expect(globalKeys).toContain('potestas:ignite:ignite_hit_timing');
    expect(globalKeys).toContain(BASE_STAT_INTERPOLATION_ITEM_KEY);
  });

  it('formats structured bilingual Markdown verification report templates with all required fields', () => {
    const dataset = loadValidDataset();
    const globalItems = collectGlobalPendingVerifications(dataset);
    const bossDefItem = globalItems.find(
      (it) => it.itemKey === 'stage:black_abyss_yakuzo:yakuzo_boss_def_mdf'
    );
    expect(bossDefItem).toBeDefined();

    const jaReport = formatVerificationReportTemplate(bossDefItem!, 'ja');
    expect(jaReport).toContain('black_abyss_yakuzo');
    expect(jaReport).toContain('data/stages/black_abyss_yakuzo.yaml');
    expect(jaReport).toContain('enemies.boss_yakuzo.stats');
    expect(jaReport).toContain('DEF 600 / MDF 600');
    expect(jaReport).toContain('実測値');
    expect(jaReport).toContain('検証環境');
    expect(jaReport).toContain('録画フレームレート');
    expect(jaReport).toContain('検証手順ヒント');
    // ローカル絶対パスが混入していないこと
    expect(jaReport).not.toMatch(/file:\/\/\/|[A-Za-z]:\\/);

    const enReport = formatVerificationReportTemplate(bossDefItem!, 'en');
    expect(enReport).toContain('black_abyss_yakuzo');
    expect(enReport).toContain('data/stages/black_abyss_yakuzo.yaml');
    expect(enReport).toContain('enemies.boss_yakuzo.stats');
    expect(enReport).toContain('DEF 600 / MDF 600');
    expect(enReport).toContain('Measured Value');
    expect(enReport).toContain('Verification Environment');
    expect(enReport).toContain('Recording Frame Rate');
    expect(enReport).toContain('Verification Hint');
    expect(enReport).not.toMatch(/file:\/\/\/|[A-Za-z]:\\/);
  });

  it('preserves crimebrand_finder fast-path performance (< 500ms locally) by opting out of verification tracing', () => {
    const dataset = loadValidDataset();
    const chart = dataset.charts.yakuzo_requiem6_sample!;
    const roster = dataset.rosters[chart.roster_id]!;

    const result = findOptimalCrimebrands({
      dataset,
      roster,
      chart,
      unitId: 'requiem',
      mode: 'chart_total',
      evaluationScope: 'self',
      scoreMetric: 'estimated_damage',
      includeCrimebrandSlotStats: true,
    });

    expect(result.rankings.length).toBeGreaterThan(0);
    expect(result.meta.elapsedMs).toBeLessThan(FINDER_BUDGET_MS);
  });

  it('tracks Jichuan ECB retroactive refund window and Clear Sky Mist pending_verifications strictly when triggered in resourceAnalysis', () => {
    const base = loadValidDataset();
    const globalItems = collectGlobalPendingVerifications(base);
    const retroGlobal = globalItems.find(
      (it) => it.itemKey === 'convict:jichuan:jichuan_ecb_retroactive_window'
    );
    expect(retroGlobal).toBeDefined();
    expect(retroGlobal?.status).toBe('assumed');
    expect(retroGlobal?.category).toBe('resource_or_trigger');
    expect(formatVerificationReportTemplate(retroGlobal!, 'ja')).toContain('retroactive_window_f');
    expect(formatVerificationReportTemplate(retroGlobal!, 'en')).toContain('retroactive_window_f');

    // 1. 先出し返還のみのチャートでは retroactive_window 仮置きを activeItems に水増し計上しないこと
    const dsDirect = structuredClone(base);
    dsDirect.charts.yakuzo_requiem6_sample!.commands = [
      {
        id: 'jic_first',
        input_f: 20,
        sub_f: 0,
        actor: 'jichuan',
        action_id: 'jichuan_ult_human',
        purpose: 'action',
        depends_on: [],
        tier: 'core',
      },
      {
        id: 'req_after',
        input_f: 30,
        sub_f: 0,
        actor: 'requiem',
        action_id: 'req_ult4',
        target_pos: { x: 5, y: 2 },
        purpose: 'action',
        depends_on: [],
        tier: 'core',
      },
    ];
    const simDirect = buildTimeline(dsDirect, 'yakuzo_requiem6_sample');
    const ledgerDirect = buildDamageLedger(simDirect, dsDirect.rules, dsDirect, 'ja');
    const resDirect = analyzeBattleResources(simDirect);
    const verDirect = analyzeChartVerifications(
      dsDirect,
      simDirect.roster,
      simDirect.stage,
      simDirect,
      ledgerDirect,
      resDirect
    );
    expect(
      verDirect.activeItems.some(
        (e) => e.item.itemKey === 'convict:jichuan:jichuan_ecb_retroactive_window'
      )
    ).toBe(false);

    // 2. 後出し返還 (+4F) が実際に成立したチャートでは activeItems へ厳密に計上されること
    const dsRetro = structuredClone(base);
    dsRetro.charts.yakuzo_requiem6_sample!.commands = [
      {
        id: 'req_before',
        input_f: 300,
        sub_f: 0,
        actor: 'requiem',
        action_id: 'req_ult4',
        target_pos: { x: 5, y: 2 },
        purpose: 'action',
        depends_on: [],
        tier: 'core',
      },
      {
        id: 'jic_retro',
        input_f: 304,
        sub_f: 0,
        actor: 'jichuan',
        action_id: 'jichuan_ult_human',
        purpose: 'action',
        depends_on: [],
        tier: 'core',
      },
    ];
    const simRetro = buildTimeline(dsRetro, 'yakuzo_requiem6_sample');
    const ledgerRetro = buildDamageLedger(simRetro, dsRetro.rules, dsRetro, 'ja');
    const resRetro = analyzeBattleResources(simRetro);
    const verRetro = analyzeChartVerifications(
      dsRetro,
      simRetro.roster,
      simRetro.stage,
      simRetro,
      ledgerRetro,
      resRetro
    );
    const activeRetro = verRetro.activeItems.find(
      (e) => e.item.itemKey === 'convict:jichuan:jichuan_ecb_retroactive_window'
    );
    expect(activeRetro).toBeDefined();
    expect(activeRetro?.affectedUnitIds).toContain('jichuan');
    expect(activeRetro?.affectedUnitIds).toContain('requiem');

    // 3. 晴れ空の霧が（限界突破値を稼がない味方への装備でもチーム累計で）実際に発火したチャートでは crimebrand pending_verification が activeItems へ計上されること
    const dsMist = structuredClone(base);
    dsMist.rosters.yakuzo_requiem6_roster!.chief_potestas = 'overlimit';
    dsMist.rosters.yakuzo_requiem6_roster!.entries.find(
      (e) => e.convict_id === 'requiem'
    )!.crimebrands = ['mist_under_clear_sky'];
    dsMist.charts.yakuzo_requiem6_sample!.commands = [];
    const simMist = buildTimeline(dsMist, 'yakuzo_requiem6_sample');
    const ledgerMist = buildDamageLedger(simMist, dsMist.rules, dsMist, 'ja');
    const resMist = analyzeBattleResources(simMist);
    const verMist = analyzeChartVerifications(
      dsMist,
      simMist.roster,
      simMist.stage,
      simMist,
      ledgerMist,
      resMist
    );
    const activeMist = verMist.activeItems.find(
      (e) => e.item.itemKey === 'crimebrand:mist_under_clear_sky:mist_under_clear_sky_carryover'
    );
    expect(activeMist).toBeDefined();
    expect(activeMist?.affectedUnitIds).toContain('requiem');
  });
});
