// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { describe, expect, it } from 'vitest';
import { loadBundledDataset } from '../../src/data/loader.ts';
import {
  analyzeBattleResources,
  buildDamageLedger,
  buildTimeline,
  evaluateDamageBreakdown,
  findOptimalCrimebrands,
  getResourceSnapshotAt,
  getStateAt,
  lintTimeline,
  resolveConvictEffectiveBaseStats,
  resolveUnitReforge,
  summarizeEnemyDamageAt,
  validateUnitReforge,
} from '../../src/engine/index.ts';
import { parseAndValidateYaml, validateDatasetIntegrity } from '../../src/safety/safety_guard.ts';
import {
  formatConvictCode,
  RosterFileSchema,
  type ChartFile,
  type Convict,
  type GameDataset,
  type ReforgeExAnchorSpec,
  type RosterEntry,
  type RosterFile,
  type Stage,
} from '../../src/schema/index.ts';
import {
  getReforgeExAnchorOptions,
  serializeRosterToYaml,
  setRosterReforgeExAnchor,
  setRosterUnitReforgeStage,
  shouldShowLegacyReforgeAtkInput,
  toggleRosterReforgeJumpStage,
  toggleRosterReforgeStatNode,
  toggleRosterUnitReforgeAnchor,
  toggleRosterUnitReforgeJump,
} from '../../src/ui/roster_editor.ts';
import { getActorActionOptions } from '../../src/ui/view_helpers.ts';

let cachedBundledDataset: GameDataset | null = null;

function loadClonedDataset(): GameDataset {
  if (!cachedBundledDataset) {
    const loaded = loadBundledDataset();
    if (!loaded.ok) {
      throw new Error(`Bundled dataset failed: ${JSON.stringify(loaded.issues)}`);
    }
    cachedBundledDataset = loaded.data;
  }
  return structuredClone(cachedBundledDataset);
}

interface BiancaTestScenarioOptions {
  biancaShackle?: number;
  biancaEcb?: number;
  biancaSkills?: [number, number, number, number];
  biancaReforge?: RosterEntry['reforge'];
  biancaCrimebrands?: string[];
  includeMargaret?: boolean;
  margaretShackle?: number;
  margaretEcb?: number;
  margaretPos?: { x: number; y: number };
  biancaPos?: { x: number; y: number };
  enemies?: Stage['enemies'];
  commands?: ChartFile['commands'];
  enemyDefeats?: ChartFile['enemy_defeats'];
  enemyDefeatKillers?: ChartFile['enemy_defeat_killers'];
  durationF?: number;
}

function buildBiancaScenario(opts: BiancaTestScenarioOptions = {}): {
  dataset: GameDataset;
  chartId: string;
  rosterId: string;
  stageId: string;
} {
  const dataset = loadClonedDataset();
  const stageId = 'stage_bianca_test';
  const rosterId = 'roster_bianca_test';
  const chartId = 'chart_bianca_test';

  const enemies: Stage['enemies'] = opts.enemies ?? [
    {
      instance_id: 'boss_1',
      name: { ja: 'テストボス', en: 'Test Boss' },
      classification: 'boss',
      size: '1x1',
      allow_ally_overlap: false,
      stats: { hp: 100000, def: 200, mdf: 200 },
      spawn: { pos: { x: 4, y: 2 }, appear_f: 0, targetable_f: 0 },
      core_spec: {
        has_core: true,
        initial_state: 'exposed',
        initial_cores: 2,
        break_duration_f: 150,
        expose_events: [],
      },
      path: [],
    },
  ];

  dataset.stages[stageId] = {
    id: stageId,
    name: { ja: 'ビアンカ検証ステージ', en: 'Bianca Test Stage' },
    grid: {
      cols: 8,
      rows: 5,
      blocked_tiles: [],
      ally_blocked_tiles: [],
      spawn_tiles: [],
      chief_pos: { x: 0, y: 2 },
    },
    time_limit_f: 1800,
    chief_enabled: true,
    stage_modifiers: [],
    enemies,
  };

  const entries: RosterEntry[] = [
    {
      convict_id: 'bianca',
      level: 90,
      shackle: opts.biancaShackle ?? 0,
      ecb_level: opts.biancaEcb ?? 1,
      skills: opts.biancaSkills ?? [10, 10, 10, 10],
      reconstructions: [],
      crimebrands: opts.biancaCrimebrands ?? [],
      ...(opts.biancaReforge ? { reforge: opts.biancaReforge } : {}),
    },
  ];

  const initialPositions: Record<string, { x: number; y: number }> = {
    bianca: opts.biancaPos ?? { x: 3, y: 2 },
  };

  if (opts.includeMargaret) {
    entries.push({
      convict_id: 'margaret',
      level: 90,
      shackle: opts.margaretShackle ?? 0,
      ecb_level: opts.margaretEcb ?? 1,
      skills: [10, 10, 10, 10],
      reconstructions: [],
      crimebrands: [],
    });
    // マルガリータ正面 (x+1, y) にビアンカを配置して開幕【護衛者】化させる
    initialPositions.margaret = opts.margaretPos ?? {
      x: (initialPositions.bianca!.x > 0 ? initialPositions.bianca!.x - 1 : 0),
      y: initialPositions.bianca!.y,
    };
  }

  dataset.rosters[rosterId] = {
    id: rosterId,
    name: { ja: 'ビアンカ検証編成', en: 'Bianca Test Roster' },
    chief_potestas: 'empower',
    entries,
  };

  dataset.charts[chartId] = {
    id: chartId,
    name: { ja: 'ビアンカ検証チャート', en: 'Bianca Test Chart' },
    stage_id: stageId,
    roster_id: rosterId,
    selected_buffs: [],
    selected_modules: [],
    initial_positions: initialPositions,
    lint_config: { min_global_input_gap_f: 0 },
    duration_f: opts.durationF ?? 600,
    enemy_defeats: opts.enemyDefeats,
    enemy_defeat_killers: opts.enemyDefeatKillers,
    commands: opts.commands ?? [],
  };

  return { dataset, chartId, rosterId, stageId };
}

describe('Generic Reforge I/F, S-Rank Reticle Bianca, and Margaret x Bianca Weakspot Chains', () => {
  it('validates generic Reforge white-stat accumulation, cost caps/jump, safety_guard & lint rejection, and crimebrand_finder integration', () => {
    const ds = loadClonedDataset();
    expect(Object.keys(ds.convicts)).toHaveLength(21);
    const bianca = ds.convicts.bianca!;
    expect(bianca).toBeDefined();
    expect(formatConvictCode(bianca.code)).toBe('MBCC-S-301');
    expect(bianca.rarity).toBe('S');
    expect(bianca.tendency).toBe('reticle');
    expect(bianca.damage_type).toBe('physical');
    expect(bianca.reforge?.stages).toHaveLength(4);
    expect(bianca.reforge?.anchors).toHaveLength(14);
    expect(bianca.reforge?.jump_bonus_mode).toBe('cumulative');
    expect((bianca.pending_verifications ?? []).length).toBeGreaterThanOrEqual(5);
    expect(
      (bianca.pending_verifications ?? []).some((pv) => pv.id === 'bianca_reforge_jump_cost_mode')
    ).toBe(false);
    // 本番 EX カタログは捏造なしの空マスタとして正常ロードされる
    expect(Object.keys(ds.reforgeExAnchors ?? {})).toHaveLength(0);

    // 段階 0 -> 1 -> 2 -> 3 -> 4 の白値累積加算（HP +250/段階, ATK +25/段階 -> 段階Ⅳ +1000 HP, +100 ATK）
    const baseEntry: RosterEntry = {
      convict_id: 'bianca',
      level: 90,
      shackle: 0,
      ecb_level: 1,
      skills: [10, 10, 10, 10],
      reconstructions: [],
      crimebrands: [],
    };
    const statsOff = resolveConvictEffectiveBaseStats(bianca, baseEntry)!;
    expect(statsOff.base.hp).toBe(3963);
    expect(statsOff.base.atk).toBe(696 + 32); // Lv90 696 + 服従度 32 = 728
    expect(statsOff.complianceBonus.atk).toBe(32);
    expect(statsOff.reforgeStage).toBe(0);
    expect(statsOff.reforgeBonus).toEqual({ hp: 0, atk: 0, def: 0, mdf: 0 });

    const statsStage1 = resolveConvictEffectiveBaseStats(bianca, {
      ...baseEntry,
      reforge: { stage: 1, selected_anchor_ids: [] },
    })!;
    expect(statsStage1.base.hp).toBe(3963 + 250);
    expect(statsStage1.base.atk).toBe(728 + 25);

    const statsStage4 = resolveConvictEffectiveBaseStats(bianca, {
      ...baseEntry,
      reforge: { stage: 4, selected_anchor_ids: [] },
    })!;
    expect(statsStage4.base.hp).toBe(3963 + 1000);
    expect(statsStage4.base.atk).toBe(728 + 100);
    expect(statsStage4.reforgeStage).toBe(4);
    expect(statsStage4.reforgeBonus).toEqual({ hp: 1000, atk: 100, def: 0, mdf: 0 });

    // 実機確定：累計加算コスト上限（最大 21）＆ 深化 1〜4 / ジャンプ 1〜2 の実機解放条件メタデータ・個別未開放テスト
    const resolvedStage3Default = resolveUnitReforge(bianca, {
      ...baseEntry,
      reforge: { stage: 3, selected_anchor_ids: [] },
    });
    expect(resolvedStage3Default.maxCost).toBe(14); // 12 + 2（デフォルト全開放）
    expect(resolvedStage3Default.baseCostCap).toBe(12);
    expect(resolvedStage3Default.jumpCostBonus).toBe(2);

    const resolvedStage4Default = resolveUnitReforge(bianca, {
      ...baseEntry,
      reforge: { stage: 4, selected_anchor_ids: [] },
    });
    expect(resolvedStage4Default.maxCost).toBe(21); // 16 + 2 + 3 = 21
    expect(resolvedStage4Default.baseCostCap).toBe(16);
    expect(resolvedStage4Default.jumpCostBonus).toBe(5);
    expect(resolvedStage4Default.statBonuses).toEqual({ hp: 1000, atk: 100, def: 0, mdf: 0 });
    expect(resolvedStage4Default.disabledNodeCount).toBe(0);
    // 深化 1〜4（累計 4 / 6 / 10 / 14 鋲）＆ ジャンプ 1〜2（累計 8 / 12 鋲）解放条件メタデータ検証
    expect(resolvedStage4Default.statNodes.map((n) => ({
      id: n.id,
      stage: n.stage,
      req: n.requiredUnlockedNodes,
      enabled: n.enabled,
    }))).toEqual([
      { id: 'stage_1_stat', stage: 1, req: 4, enabled: true },
      { id: 'stage_2_stat', stage: 2, req: 6, enabled: true },
      { id: 'stage_3_stat', stage: 3, req: 10, enabled: true },
      { id: 'stage_4_stat', stage: 4, req: 14, enabled: true },
    ]);
    expect(resolvedStage4Default.jumpNodes.map((n) => ({
      stage: n.stage,
      idx: n.jumpIndex,
      bonus: n.costBonus,
      req: n.requiredUnlockedNodes,
      enabled: n.enabled,
    }))).toEqual([
      { stage: 3, idx: 1, bonus: 2, req: 8, enabled: true },
      { stage: 4, idx: 2, bonus: 3, req: 12, enabled: true },
    ]);

    // ジャンプ個別未開放 ＆ 旧 jump_unlocked: false 後方互換検証
    expect(
      resolveUnitReforge(bianca, {
        ...baseEntry,
        reforge: { stage: 4, disabled_jump_stages: [3], selected_anchor_ids: [] },
      }).maxCost
    ).toBe(19); // 16 + 3
    expect(
      resolveUnitReforge(bianca, {
        ...baseEntry,
        reforge: { stage: 4, disabled_jump_stages: [4], selected_anchor_ids: [] },
      }).maxCost
    ).toBe(18); // 16 + 2
    expect(
      resolveUnitReforge(bianca, {
        ...baseEntry,
        reforge: { stage: 4, disabled_jump_stages: [3, 4], selected_anchor_ids: [] },
      }).maxCost
    ).toBe(16);
    expect(
      resolveUnitReforge(bianca, {
        ...baseEntry,
        reforge: { stage: 4, jump_unlocked: false, selected_anchor_ids: [] },
      }).maxCost
    ).toBe(16);

    // 深化 4 のみ未開放で白値加算が HP +750 / ATK +75 へ減少し evaluateDamageBreakdown へ正確反映
    const statsMinusStage4 = resolveConvictEffectiveBaseStats(bianca, {
      ...baseEntry,
      reforge: { stage: 4, disabled_stat_node_ids: ['stage_4_stat'], selected_anchor_ids: [] },
    })!;
    expect(statsMinusStage4.reforgeBonus).toEqual({ hp: 750, atk: 75, def: 0, mdf: 0 });
    expect(statsMinusStage4.base.hp).toBe(3963 + 750);
    expect(statsMinusStage4.base.atk).toBe(728 + 75);

    const bdFullStatScen = buildBiancaScenario({
      biancaReforge: { stage: 4, selected_anchor_ids: [] },
      commands: [],
    });
    const bdMinus4StatScen = buildBiancaScenario({
      biancaReforge: { stage: 4, disabled_stat_node_ids: ['stage_4_stat'], selected_anchor_ids: [] },
      commands: [],
    });
    const bdFullStat = evaluateDamageBreakdown(
      getStateAt(buildTimeline(bdFullStatScen.dataset, bdFullStatScen.chartId, 'ja'), 10),
      bdFullStatScen.dataset.rules,
      bdFullStatScen.dataset,
      'bianca',
      'bianca_normal',
      'boss_1'
    );
    const bdMinus4Stat = evaluateDamageBreakdown(
      getStateAt(buildTimeline(bdMinus4StatScen.dataset, bdMinus4StatScen.chartId, 'ja'), 10),
      bdMinus4StatScen.dataset.rules,
      bdMinus4StatScen.dataset,
      'bianca',
      'bianca_normal',
      'boss_1'
    );
    expect(bdFullStat.statContext?.baseAtk).toBe(728 + 100);
    expect(bdMinus4Stat.statContext?.baseAtk).toBe(728 + 75);
    expect(bdMinus4Stat.statContext?.reforgeStatBonus).toEqual({ hp: 750, atk: 75, def: 0, mdf: 0 });
    expect(bdFullStat.estimatedDamage!).toBeGreaterThan(bdMinus4Stat.estimatedDamage!);

    // 違反検出（未対応キャラ・未知アンカー・min_stage違反・排他グループ重複・コスト超過・未解放アクション使用）
    const unsupportedIssues = validateUnitReforge(ds.convicts.requiem, {
      ...baseEntry,
      convict_id: 'requiem',
      reforge: { stage: 1, selected_anchor_ids: [] },
    });
    expect(unsupportedIssues.map((i) => i.code)).toContain('REFORGE_UNSUPPORTED');

    const badReforgeScenario = buildBiancaScenario({
      biancaReforge: {
        stage: 2,
        selected_anchor_ids: [
          'nonexistent_anchor',
          'bianca_s3_dmg_up', // min_stage: 3 > stage 2
          'bianca_s2_shutter_burst',
          'bianca_s2_relentless_pursuit', // exclusive_group: stage2_choice conflict
          'bianca_s1_spiral_of_silence', // +3
          'bianca_s1_closeup_reforge', // +3 -> total 5 + 3 + 3 = 11 > cap 8
        ],
      },
      commands: [
        {
          id: 'cmd_locked_hot_topic',
          input_f: 30,
          sub_f: 0,
          actor: 'bianca',
          action_id: 'bianca_reforge_hot_topic',
          purpose: 'action',
          target_pos: { x: 4, y: 2 },
          depends_on: [],
          tier: 'core',
        },
      ],
    });
    const integrityIssues = validateDatasetIntegrity(badReforgeScenario.dataset, {}, 'en');
    expect(integrityIssues.length).toBeGreaterThan(0);
    const codes = integrityIssues.map((i) => i.code);
    expect(codes).toContain('REFORGE_UNKNOWN_ANCHOR');
    expect(codes).toContain('REFORGE_ANCHOR_STAGE_LOCKED');
    expect(codes).toContain('REFORGE_EXCLUSIVE_GROUP_CONFLICT');
    expect(codes).toContain('REFORGE_COST_EXCEEDED');
    expect(codes).toContain('REFORGE_ACTION_LOCKED');

    const badSim = buildTimeline(badReforgeScenario.dataset, badReforgeScenario.chartId, 'ja');
    const badLintCodes = lintTimeline(badSim, 'ja').map((d) => d.code);
    expect(badLintCodes).toContain('REFORGE_CONFIG_INVALID');
    expect(badLintCodes).toContain('REFORGE_COST_EXCEEDED');
    expect(badLintCodes).toContain('REFORGE_ACTION_LOCKED');

    // Crimebrand Finder での再構築 ON / OFF スコア差分反映（キャッシュ衝突ゼロ・高速応答）
    const offScenario = buildBiancaScenario({
      biancaShackle: 4,
      biancaEcb: 1,
      commands: [
        {
          id: 'cmd_ult',
          input_f: 150,
          sub_f: 0,
          actor: 'bianca',
          action_id: 'bianca_ult',
          purpose: 'action',
          depends_on: [],
          tier: 'core',
        },
        {
          id: 'cmd_n1',
          input_f: 165,
          sub_f: 0,
          actor: 'bianca',
          action_id: 'bianca_normal',
          purpose: 'action',
          target_unit: 'boss_1',
          depends_on: ['cmd_ult'],
          tier: 'core',
        },
      ],
    });
    const onScenario = buildBiancaScenario({
      biancaShackle: 4,
      biancaEcb: 1,
      biancaReforge: {
        stage: 4,
        selected_anchor_ids: ['bianca_s1_crit_rate', 'bianca_s1_crit_dmg', 'bianca_s2_atk'],
      },
      commands: offScenario.dataset.charts[offScenario.chartId]!.commands,
    });

    const t0 = performance.now();
    const resOff = findOptimalCrimebrands({
      dataset: offScenario.dataset,
      roster: offScenario.dataset.rosters[offScenario.rosterId]!,
      chart: offScenario.dataset.charts[offScenario.chartId]!,
      unitId: 'bianca',
      mode: 'chart_total',
      evaluationScope: 'self',
      scoreMetric: 'estimated_damage',
      critMode: 'expected',
      topN: 5,
    });
    const resOn = findOptimalCrimebrands({
      dataset: onScenario.dataset,
      roster: onScenario.dataset.rosters[onScenario.rosterId]!,
      chart: onScenario.dataset.charts[onScenario.chartId]!,
      unitId: 'bianca',
      mode: 'chart_total',
      evaluationScope: 'self',
      scoreMetric: 'estimated_damage',
      critMode: 'expected',
      topN: 5,
    });
    const elapsed = performance.now() - t0;

    expect(resOn.baseline.score).toBeGreaterThan(resOff.baseline.score);
    expect(resOn.rankings[0]!.score).toBeGreaterThan(resOff.rankings[0]!.score);
    expect(elapsed).toBeLessThan(1000);
  });

  it('verifies Bianca base kit: S4 +15 opening EG, Ult Focus transform & passive EG pause (accepts external EG), P1 1.5s auto Weakspot consume, P2 Zoom 10 vs S1 15 permanent, and S3 flat Phys Pen max +120', () => {
    // 1) 4枷開幕 EG +15・必殺『焦点』(24 EG)中の自然 EG 回復停止 vs 外部供給受取・通常→【フォーカス】変身
    const scen = buildBiancaScenario({
      biancaShackle: 4,
      biancaEcb: 0, // 専属 OFF で純粋に必殺・P1・P2・3枷のみ検証
      commands: [
        // 0F 開幕 EG 15 -> 9s(135F) 自然回復 +9 で 24 EG 到達 -> 150F で必殺発動
        {
          id: 'cmd_ult',
          input_f: 150,
          sub_f: 0,
          actor: 'bianca',
          action_id: 'bianca_ult',
          purpose: 'action',
          depends_on: [],
          tier: 'core',
        },
        // 165F で通常『露光』入力 -> 必殺継続中(150..330F)のため自動で【フォーカス】へ変身
        {
          id: 'cmd_transformed_normal',
          input_f: 165,
          sub_f: 0,
          actor: 'bianca',
          action_id: 'bianca_normal',
          purpose: 'action',
          target_pos: { x: 4, y: 2 },
          depends_on: ['cmd_ult'],
          tier: 'core',
        },
        // 210F で局長権能『能力付与』(外部 EG +10) -> 自然回復停止中でも外部供給は受取可能
        {
          id: 'cmd_empower',
          input_f: 210,
          sub_f: 0,
          actor: 'chief',
          action_id: 'empower',
          purpose: 'action',
          target_unit: 'bianca',
          depends_on: [],
          tier: 'core',
        },
      ],
      durationF: 450,
    });

    const sim = buildTimeline(scen.dataset, scen.chartId, 'ja');
    const resources = analyzeBattleResources(sim);

    // 開幕 EG +15 検証
    const res0 = getResourceSnapshotAt(resources, 0);
    expect(res0.units.bianca!.current).toBeCloseTo(15, 2);

    // 150F で 24 消費し 0 へ。200F まで自然回復停止のため 0 のまま
    const res200 = getResourceSnapshotAt(resources, 200);
    expect(res200.units.bianca!.current).toBeCloseTo(0, 2);

    // 210F 能力付与（+3F 着弾 = 213F）で外部 EG +10 を受取、その後 330F まで自然回復停止のため 10 のまま
    const res300 = getResourceSnapshotAt(resources, 300);
    expect(res300.units.bianca!.current).toBeCloseTo(10, 2);

    // 330F で必殺終了 -> 360F(2秒経過) で自然回復再開し 12.0 へ
    const res360 = getResourceSnapshotAt(resources, 360);
    expect(res360.units.bianca!.current).toBeCloseTo(12, 2);

    // 通常コマンドが自動で bianca_focus へ変身し、P2【ズーム】を付与していること
    const focusHits = sim.events.filter(
      (e): e is Extract<typeof e, { kind: 'effect_hit' }> =>
        e.kind === 'effect_hit' &&
        e.actor === 'bianca' &&
        e.actionId === 'bianca_focus' &&
        e.effect.type === 'dmg'
    );
    expect(focusHits.length).toBeGreaterThanOrEqual(1);
    const stAfterHit = getStateAt(sim, 175);
    expect(stAfterHit.enemies.boss_1!.debuffs.find((d) => d.modifier.id === 'bianca_p2_zoom')?.stacks).toBe(1);

    // 2) S0【ズーム】10層上限＆150F失効 vs S1【ズーム】15層上限＆永続化
    const focusCmds: ChartFile['commands'] = Array.from({ length: 16 }, (_, idx) => ({
      id: `cmd_f_${idx}`,
      input_f: 10 + idx * 5,
      sub_f: 0,
      actor: 'bianca',
      action_id: 'bianca_focus',
      purpose: 'action' as const,
      target_pos: { x: 4, y: 2 },
      depends_on: [],
      tier: 'core' as const,
    }));

    const s0ZoomScen = buildBiancaScenario({
      biancaShackle: 0,
      biancaEcb: 0,
      commands: focusCmds,
      durationF: 400,
    });
    const s0Sim = buildTimeline(s0ZoomScen.dataset, s0ZoomScen.chartId, 'ja');
    // 最後の着弾: 10 + 15*5 + 3 = 88F -> 直後は上限 10 層、+150F = 238F 経過後の 250F で失効
    const s0StMid = getStateAt(s0Sim, 95);
    expect(s0StMid.enemies.boss_1!.debuffs.find((d) => d.modifier.id === 'bianca_p2_zoom')?.stacks).toBe(10);
    const s0Bd = evaluateDamageBreakdown(s0StMid, s0ZoomScen.dataset.rules, s0ZoomScen.dataset, 'bianca', 'bianca_focus', 'boss_1');
    const s0ZoomEntry = s0Bd.buckets
      .find((b) => b.bucketId === 'dmg_taken_up')
      ?.entries.find((e) => e.modifierId === 'bianca_p2_zoom');
    expect(s0ZoomEntry?.status).toBe('active');
    expect(s0ZoomEntry?.rawValue).toBeCloseTo(0.9, 4); // 10層 × 9% = +90%

    const s0StLate = getStateAt(s0Sim, 260);
    expect(s0StLate.enemies.boss_1!.debuffs.find((d) => d.modifier.id === 'bianca_p2_zoom')).toBeUndefined();

    const s1ZoomScen = buildBiancaScenario({
      biancaShackle: 1,
      biancaEcb: 0,
      commands: focusCmds,
      durationF: 400,
    });
    const s1Sim = buildTimeline(s1ZoomScen.dataset, s1ZoomScen.chartId, 'ja');
    // 1枷：15層上限かつ 260F でも永続残存（15層 × 9% = +135%）
    const s1StLate = getStateAt(s1Sim, 260);
    expect(s1StLate.enemies.boss_1!.debuffs.find((d) => d.modifier.id === 'bianca_p2_zoom')?.stacks).toBe(15);
    const s1Bd = evaluateDamageBreakdown(s1StLate, s1ZoomScen.dataset.rules, s1ZoomScen.dataset, 'bianca', 'bianca_focus', 'boss_1');
    const s1ZoomEntry = s1Bd.buckets
      .find((b) => b.bucketId === 'dmg_taken_up')
      ?.entries.find((e) => e.modifierId === 'bianca_p2_zoom');
    expect(s1ZoomEntry?.rawValue).toBeCloseTo(1.35, 4);
  });

  it('reproduces Margaret x Bianca Weakspot Pythagoras chain, 3/sec (15F) rate limit, infinite-recursion guard, S3 +120 flat pen, and Statue ignore_in_score ledger accuracy', () => {
    const scen = buildBiancaScenario({
      biancaShackle: 4,
      biancaEcb: 3, // Lv3 特殊フォーカス倍率 = 300% * 50% = 150%
      includeMargaret: true,
      margaretShackle: 5, // 開幕 EG +20 -> 150F で必殺『最後通牒』(30 EG) 発動可
      margaretEcb: 1,
      biancaPos: { x: 3, y: 2 },
      margaretPos: { x: 2, y: 2 }, // 正面 (3,2) のビアンカが開幕【護衛者】化
      enemies: [
        {
          instance_id: 'boss_main',
          name: { ja: 'メインボス', en: 'Main Boss' },
          classification: 'boss',
          size: '1x1',
          allow_ally_overlap: false,
          stats: { hp: 200000, def: 200, mdf: 200 },
          spawn: { pos: { x: 4, y: 2 }, appear_f: 0, targetable_f: 0 },
          core_spec: {
            has_core: true,
            initial_state: 'exposed',
            initial_cores: 2,
            break_duration_f: 150,
            expose_events: [],
          },
          path: [],
        },
        {
          instance_id: 'far_elite',
          name: { ja: '遠隔エリート', en: 'Far Elite' },
          classification: 'elite',
          size: '1x1',
          allow_ally_overlap: false,
          stats: { hp: 50000, def: 150, mdf: 150 },
          spawn: { pos: { x: 7, y: 0 }, appear_f: 0, targetable_f: 0 },
          core_spec: { has_core: false, initial_state: 'none', initial_cores: 0, break_duration_f: 150, expose_events: [] },
          path: [],
        },
      ],
      commands: [
        // 150F: マルガリータ必殺『最後通牒』(+5F 召喚完了=155F: 彫像召喚 + 【破綻】付与 + 初回【護衛行動】)
        {
          id: 'cmd_marg_ult',
          input_f: 150,
          sub_f: 0,
          actor: 'margaret',
          action_id: 'margaret_ult',
          purpose: 'action',
          target_pos: { x: 4, y: 2 },
          depends_on: [],
          tier: 'core',
        },
        // 160F: ビアンカ必殺『焦点』 -> 初回+1F(161F)・以後1.5s(+23F固定)ごとに範囲内敵の【破綻】自動消去＆追加【フォーカス】
        {
          id: 'cmd_bianca_ult',
          input_f: 160,
          sub_f: 0,
          actor: 'bianca',
          action_id: 'bianca_ult',
          purpose: 'action',
          depends_on: ['cmd_marg_ult'],
          tier: 'core',
        },
      ],
      durationF: 450,
    });

    const sim = buildTimeline(scen.dataset, scen.chartId, 'ja');

    // 1. マルガリータの【護衛者】がビアンカであること
    const st0 = getStateAt(sim, 0);
    expect(st0.stateMarkerBearers['margaret:protector']).toEqual(['bianca']);

    // 2. ビアンカ P1（初回+1F・+23F 固定周期）およびマルガリータ特性（+38F 固定周期）により【破綻】消去が発生し、
    //    【護衛行動】とビアンカ専属『裁決の眼』特殊【フォーカス】が連鎖発火していること
    const markConsumes = sim.events.filter((e) => e.kind === 'mark_consume' && e.tag === 'weakspot');
    expect(markConsumes.length).toBeGreaterThanOrEqual(6);

    const p1ExtraFocusHits = sim.events.filter(
      (e): e is Extract<typeof e, { kind: 'effect_hit' }> =>
        e.kind === 'effect_hit' &&
        e.actor === 'bianca' &&
        e.actionId === 'bianca_focus' &&
        e.effect.type === 'dmg'
    );
    expect(p1ExtraFocusHits.length).toBeGreaterThanOrEqual(4);

    const specialFocusHits = sim.events.filter(
      (e): e is Extract<typeof e, { kind: 'effect_hit' }> =>
        e.kind === 'effect_hit' &&
        e.actor === 'bianca' &&
        e.actionId === 'bianca_ecb_special_focus' &&
        e.effect.type === 'dmg'
    );
    expect(specialFocusHits.length).toBeGreaterThanOrEqual(5);

    // 専属 Lv3 倍率継承（3.00 * 0.50 = 1.50）・通常扱い can_crit: true・戦場全体（遠隔 far_elite にも命中）
    for (const hit of specialFocusHits) {
      expect(hit.effect.type === 'dmg' ? hit.effect.mult : 0).toBeCloseTo(1.5, 4);
      expect(hit.effect.type === 'dmg' ? hit.effect.can_crit : false).toBe(true);
      expect(hit.targetEnemyIds).toContain('boss_main');
      expect(hit.targetEnemyIds).toContain('far_elite');
    }

    // 3. 1 秒（15F）あたり最大 3 回レート制限（どの 15F スライディング窓 [t, t+14] 内でも発火 <= 3 回）
    const triggerFrames = specialFocusHits.map((h) => h.abs_f);
    for (const f of triggerFrames) {
      const countInWindow = triggerFrames.filter((t) => t >= f && t < f + 15).length;
      expect(countInWindow).toBeLessThanOrEqual(3);
    }

    // 4. 3枷物理貫通が【破綻】消去連鎖で最大 5 層 (+120 点) に到達していること
    const stMid = getStateAt(sim, 310);
    const penBuff = stMid.allies.bianca!.activeBuffs.find(
      (b) => b.modifier.id === 'bianca_s3_phys_pen_flat'
    );
    expect(penBuff?.stacks).toBe(5);
    const bdMid = evaluateDamageBreakdown(
      stMid,
      scen.dataset.rules,
      scen.dataset,
      'bianca',
      'bianca_ecb_special_focus',
      'boss_main'
    );
    expect(bdMid.statContext?.penetrationFlat).toBeCloseTo(120, 2);

    // 5. 【平和の彫像】への特殊フォーカス命中自体は ignore_in_score で台帳集計から除外され、ボス本体は正確に計上されること
    const ledger = buildDamageLedger(sim, sim.dataset.rules, sim.dataset, 'ja');
    const statueHits = ledger.hits.filter((h) => h.targetEnemyId.startsWith('statue_of_peace#'));
    expect(statueHits.length).toBeGreaterThan(0);
    expect(statueHits.every((h) => h.excludedFromScore && h.damageRouting === 'ignore_in_score')).toBe(true);
    // ビアンカ専属特殊【フォーカス】自身も彫像へ命中しつつ ignore_in_score 除外され、ボス本体へは計上されること
    const biancaStatueHits = statueHits.filter(
      (h) => h.casterId === 'bianca' && h.actionId === 'bianca_ecb_special_focus'
    );
    expect(biancaStatueHits.length).toBeGreaterThan(0);
    const biancaBossSpecialHits = ledger.hits.filter(
      (h) =>
        h.casterId === 'bianca' &&
        h.actionId === 'bianca_ecb_special_focus' &&
        h.targetEnemyId === 'boss_main' &&
        !h.excludedFromScore
    );
    expect(biancaBossSpecialHits.length).toBeGreaterThanOrEqual(5);

    const summaryAtEnd = summarizeEnemyDamageAt(ledger, 450);
    const bossSummary = summaryAtEnd.byEnemy.boss_main;
    expect(bossSummary).toBeDefined();
    expect(bossSummary!.hitCount).toBeGreaterThanOrEqual(5);
    expect(bossSummary!.totalEffectiveMultiplier).toBeGreaterThan(10);
    const statueId = statueHits[0]!.targetEnemyId;
    const statueSummary = summaryAtEnd.byEnemy[statueId];
    expect(statueSummary?.totalEffectiveMultiplier ?? 0).toBe(0);
    expect(statueSummary?.estimatedDamage ?? 0).toBe(0);
  });

  it('verifies all major Bianca Reforge Stage I-IV nodes (Shutter Burst, Close-Up >=10, Spiral of Silence, Relentless Pursuit, Coreless/Elite, Forbidden Fruit, Hot Topic 1.25x, Public Opinion vs Exclusive Interview kill decay)', () => {
    // A) 段階Ⅱ『シャッター連写・選択』：必殺継続中も自然 EG 回復が止まらないこと
    const shutterScen = buildBiancaScenario({
      biancaShackle: 4,
      biancaEcb: 0,
      biancaReforge: {
        stage: 2,
        selected_anchor_ids: ['bianca_s2_shutter_burst'],
      },
      commands: [
        {
          id: 'cmd_ult',
          input_f: 150,
          sub_f: 0,
          actor: 'bianca',
          action_id: 'bianca_ult',
          purpose: 'action',
          depends_on: [],
          tier: 'core',
        },
      ],
      durationF: 360,
    });
    const shutterSim = buildTimeline(shutterScen.dataset, shutterScen.chartId, 'ja');
    const shutterRes = analyzeBattleResources(shutterSim);
    // 150F で 24 消費 -> 0 -> 180F(2秒経過) で自然回復 +2.0 へ
    expect(getResourceSnapshotAt(shutterRes, 180).units.bianca!.current).toBeCloseTo(2.0, 2);
    // 330F(12秒経過) で自然回復 +12.0 へ
    expect(getResourceSnapshotAt(shutterRes, 330).units.bianca!.current).toBeCloseTo(12.0, 2);

    // B) 段階Ⅰ『クローズアップ』(10層被物理+20%)・『沈黙の螺旋』(ズーム敵数×+5%)・段階Ⅱ『連続追及』(ズーム層×+2%被通常)・
    //    段階Ⅲ『ダメージアップ』(コアなし+15%)・『首狩り』(エリート+15%)・『真実の禁断の果実』(コスト0・最大+25%)・
    //    段階Ⅳ『ホットトピック追跡』(最大HP最高敵1体へ【焦点】225F・全フォーカス独立1.25x)・『世論の場・選択』(戦場全体化)
    const tenFocusCmds: ChartFile['commands'] = Array.from({ length: 10 }, (_, idx) => ({
      id: `cmd_f_${idx}`,
      input_f: 20 + idx * 5,
      sub_f: 0,
      actor: 'bianca',
      action_id: 'bianca_focus',
      purpose: 'action' as const,
      target_pos: { x: 3, y: 2 },
      depends_on: [],
      tier: 'core' as const,
    }));
    const fullReforgeScen = buildBiancaScenario({
      biancaShackle: 1,
      biancaEcb: 1,
      biancaReforge: {
        stage: 4,
        jump_unlocked: true,
        selected_anchor_ids: [
          'bianca_s1_closeup_reforge', // 3
          'bianca_s1_spiral_of_silence', // 3
          'bianca_s2_relentless_pursuit', // 5
          'bianca_s3_forbidden_fruit', // 0
          'bianca_s4_hot_topic', // 5
          'bianca_s4_public_opinion', // 3 -> total 19 == cap 19 (16 + jump 3)
        ],
      },
      enemies: [
        {
          instance_id: 'boss_hi',
          name: { ja: '高HPボス', en: 'High-HP Boss' },
          classification: 'boss',
          size: '1x1',
          allow_ally_overlap: false,
          stats: { hp: 300000, def: 100, mdf: 100 },
          spawn: { pos: { x: 4, y: 2 }, appear_f: 0, targetable_f: 0 },
          core_spec: { has_core: true, initial_state: 'exposed', initial_cores: 2, break_duration_f: 150, expose_events: [] },
          path: [],
        },
        {
          instance_id: 'mob_same_tile',
          name: { ja: '同マス雑魚', en: 'Same-Tile Mob' },
          classification: 'normal',
          size: '1x1',
          allow_ally_overlap: false,
          stats: { hp: 10000, def: 100, mdf: 100 },
          spawn: { pos: { x: 4, y: 2 }, appear_f: 0, targetable_f: 0 },
          core_spec: { has_core: false, initial_state: 'none', initial_cores: 0, break_duration_f: 150, expose_events: [] },
          path: [],
        },
        {
          instance_id: 'far_elite',
          name: { ja: '遠隔エリート', en: 'Far Elite' },
          classification: 'elite',
          size: '1x1',
          allow_ally_overlap: false,
          stats: { hp: 40000, def: 100, mdf: 100 },
          spawn: { pos: { x: 7, y: 0 }, appear_f: 0, targetable_f: 0 },
          core_spec: { has_core: false, initial_state: 'none', initial_cores: 0, break_duration_f: 150, expose_events: [] },
          path: [],
        },
      ],
      commands: [
        ...tenFocusCmds,
        {
          id: 'cmd_hot_topic',
          input_f: 80,
          sub_f: 0,
          actor: 'bianca',
          action_id: 'bianca_reforge_hot_topic',
          purpose: 'action',
          target_pos: { x: 4, y: 2 }, // boss_hi(300k) と mob_same_tile(10k) が同マス -> boss_hi のみ付与
          depends_on: [],
          tier: 'core',
        },
      ],
      durationF: 400,
    });

    const fullSim = buildTimeline(fullReforgeScen.dataset, fullReforgeScen.chartId, 'ja');
    // 9層時点（9発目着弾 = 20+8*5+3 = 63F -> 65F）ではクローズアップ・再構築(>=10層)は未発動
    const st9 = getStateAt(fullSim, 65);
    const bd9 = evaluateDamageBreakdown(st9, fullReforgeScen.dataset.rules, fullReforgeScen.dataset, 'bianca', 'bianca_focus', 'boss_hi');
    const closeupAt9 = bd9.buckets
      .find((b) => b.bucketId === 'dmg_taken_up')
      ?.entries.find((e) => e.modifierId === 'bianca_rf_s1_closeup');
    expect(closeupAt9?.status).toBe('inactive_condition');

    // 10層到達＋ホットトピック追跡後（90F）
    const st10 = getStateAt(fullSim, 90);
    // 世論の場・選択により遠隔の far_elite にも【ズーム】10層が入っている（戦場全体化）
    expect(st10.enemies.far_elite!.debuffs.find((d) => d.modifier.id === 'bianca_p2_zoom')?.stacks).toBe(10);
    // ホットトピック追跡【焦点】は同マスの最大HP最高敵 boss_hi のみ付与され mob_same_tile には非付与
    expect(st10.enemies.boss_hi!.debuffs.some((d) => d.modifier.id === 'bianca_hot_topic_focus')).toBe(true);
    expect(st10.enemies.mob_same_tile!.debuffs.some((d) => d.modifier.id === 'bianca_hot_topic_focus')).toBe(false);

    const bdFocus = evaluateDamageBreakdown(st10, fullReforgeScen.dataset.rules, fullReforgeScen.dataset, 'bianca', 'bianca_focus', 'boss_hi');
    // クローズアップ・再構築(+20%) 発動
    expect(
      bdFocus.buckets.find((b) => b.bucketId === 'dmg_taken_up')?.entries.find((e) => e.modifierId === 'bianca_rf_s1_closeup')?.rawValue
    ).toBeCloseTo(0.2, 4);
    // 連続追及・選択（10層 × 2% = +20%）発動
    expect(
      bdFocus.buckets.find((b) => b.bucketId === 'dmg_taken_up')?.entries.find((e) => e.modifierId === 'bianca_rf_s2_relentless_pursuit')?.rawValue
    ).toBeCloseTo(0.2, 4);
    // 沈黙の螺旋（3体所持 × 5% = +15%）発動
    expect(
      bdFocus.buckets.find((b) => b.bucketId === 'dmg_up')?.entries.find((e) => e.modifierId === 'bianca_rf_s1_spiral_of_silence')?.rawValue
    ).toBeCloseTo(0.15, 4);
    // ホットトピック追跡【焦点】独立乗算 1.25x が bianca_focus へ発動
    expect(bdFocus.buckets.find((b) => b.bucketId === 'independent_mul')?.effectiveValue).toBeCloseTo(1.25, 4);

    // 同じ対象でも通常『露光』(bianca_normal) には【焦点】1.25x が掛からないこと
    const bdNormal = evaluateDamageBreakdown(st10, fullReforgeScen.dataset.rules, fullReforgeScen.dataset, 'bianca', 'bianca_normal', 'boss_hi');
    expect(bdNormal.buckets.find((b) => b.bucketId === 'independent_mul')?.effectiveValue).toBeCloseTo(1.0, 4);

    // C) 段階Ⅲ『ダメージアップ』(コアなし敵) / 『首狩り』(エリート敵) / 段階Ⅳ『独占インタビュー』(撃破数減衰)
    const interviewScen = buildBiancaScenario({
      biancaShackle: 0,
      biancaEcb: 1,
      biancaReforge: {
        stage: 4,
        selected_anchor_ids: [
          'bianca_s3_dmg_up', // 2
          'bianca_s3_headhunter', // 2
          'bianca_s3_forbidden_fruit', // 0
          'bianca_s4_exclusive_interview', // 3
        ],
      },
      enemies: [
        {
          instance_id: 'elite_coreless',
          name: { ja: 'コアなしエリート', en: 'Coreless Elite' },
          classification: 'elite',
          size: '1x1',
          allow_ally_overlap: false,
          stats: { hp: 50000, def: 100, mdf: 100 },
          spawn: { pos: { x: 4, y: 2 }, appear_f: 0, targetable_f: 0 },
          core_spec: { has_core: false, initial_state: 'none', initial_cores: 0, break_duration_f: 150, expose_events: [] },
          path: [],
        },
        {
          instance_id: 'mob_1',
          name: { ja: '撃破雑魚1', en: 'Mob 1' },
          classification: 'normal',
          size: '1x1',
          allow_ally_overlap: false,
          stats: { hp: 1000, def: 50, mdf: 50 },
          spawn: { pos: { x: 4, y: 1 }, appear_f: 0, targetable_f: 0 },
          core_spec: { has_core: false, initial_state: 'none', initial_cores: 0, break_duration_f: 150, expose_events: [] },
          path: [],
        },
        {
          instance_id: 'mob_2',
          name: { ja: '撃破雑魚2', en: 'Mob 2' },
          classification: 'normal',
          size: '1x1',
          allow_ally_overlap: false,
          stats: { hp: 1000, def: 50, mdf: 50 },
          spawn: { pos: { x: 4, y: 3 }, appear_f: 0, targetable_f: 0 },
          core_spec: { has_core: false, initial_state: 'none', initial_cores: 0, break_duration_f: 150, expose_events: [] },
          path: [],
        },
      ],
      commands: [
        {
          id: 'cmd_focus_kill',
          input_f: 10,
          sub_f: 0,
          actor: 'bianca',
          action_id: 'bianca_focus',
          purpose: 'action',
          target_pos: { x: 4, y: 2 },
          depends_on: [],
          tier: 'core',
        },
      ],
      enemyDefeats: { mob_1: 20, mob_2: 40 },
      durationF: 100,
    });

    const intSim = buildTimeline(interviewScen.dataset, interviewScen.chartId, 'ja');
    // 0撃破時(15F): 独占インタビュー +25.0%、コアなし+15%・エリート+15% 両方発動
    const st0Kills = getStateAt(intSim, 15);
    const bd0Kills = evaluateDamageBreakdown(
      st0Kills,
      interviewScen.dataset.rules,
      interviewScen.dataset,
      'bianca',
      'bianca_ecb_special_focus',
      'elite_coreless'
    );
    const dmgEntries0 = bd0Kills.buckets.find((b) => b.bucketId === 'dmg_up')!.entries;
    expect(dmgEntries0.find((e) => e.modifierId === 'bianca_rf_s3_no_core_dmg')?.status).toBe('active');
    expect(dmgEntries0.find((e) => e.modifierId === 'bianca_rf_s3_elite_dmg')?.status).toBe('active');
    expect(dmgEntries0.find((e) => e.modifierId === 'bianca_rf_s4_exclusive_interview')?.rawValue).toBeCloseTo(0.25, 4);

    // ビアンカが 2 体撃破後(50F): +25.0% - 2 * 0.5% = +24.0%
    const st2Kills = getStateAt(intSim, 50);
    expect(st2Kills.defeatedCountByUnit.bianca).toBe(2);
    const bd2Kills = evaluateDamageBreakdown(
      st2Kills,
      interviewScen.dataset.rules,
      interviewScen.dataset,
      'bianca',
      'bianca_ecb_special_focus',
      'elite_coreless'
    );
    expect(
      bd2Kills.buckets
        .find((b) => b.bucketId === 'dmg_up')!
        .entries.find((e) => e.modifierId === 'bianca_rf_s4_exclusive_interview')?.rawValue
    ).toBeCloseTo(0.24, 4);

    // D) 段階Ⅲ『ビアンカ・真実の禁断の果実』（コスト0・【破綻】消去で通常ダメ+5%最大5層=+25%）
    const fruitScen = buildBiancaScenario({
      biancaShackle: 4,
      biancaEcb: 1,
      includeMargaret: true,
      margaretShackle: 5,
      biancaReforge: {
        stage: 3,
        selected_anchor_ids: ['bianca_s3_forbidden_fruit'],
      },
      commands: [
        {
          id: 'cmd_m_ult',
          input_f: 150,
          sub_f: 0,
          actor: 'margaret',
          action_id: 'margaret_ult',
          purpose: 'action',
          target_pos: { x: 4, y: 2 },
          depends_on: [],
          tier: 'core',
        },
        {
          id: 'cmd_b_ult',
          input_f: 160,
          sub_f: 0,
          actor: 'bianca',
          action_id: 'bianca_ult',
          purpose: 'action',
          depends_on: ['cmd_m_ult'],
          tier: 'core',
        },
      ],
      durationF: 400,
    });
    const fruitSim = buildTimeline(fruitScen.dataset, fruitScen.chartId, 'ja');
    const stFruit = getStateAt(fruitSim, 350);
    const fruitBuff = stFruit.allies.bianca!.activeBuffs.find(
      (b) => b.modifier.id === 'bianca_rf_s3_forbidden_fruit_buff'
    );
    expect(fruitBuff?.stacks).toBe(5);
    const bdFruit = evaluateDamageBreakdown(
      stFruit,
      fruitScen.dataset.rules,
      fruitScen.dataset,
      'bianca',
      'bianca_focus',
      'boss_1'
    );
    expect(
      bdFruit.buckets
        .find((b) => b.bucketId === 'dmg_up')!
        .entries.find((e) => e.modifierId === 'bianca_rf_s3_forbidden_fruit_buff')?.rawValue
    ).toBeCloseTo(0.25, 4);
  });

  it('verifies Reforge Roster UI controller (exclusive auto-switch, cost cap guard, stage prune), YAML round-trip, and action unlock filtering', () => {
    const { dataset, rosterId } = buildBiancaScenario();
    let roster: RosterFile = dataset.rosters[rosterId]!;

    // 初期状態（Reforge OFF）：ホットトピック追跡は編集アクション候補から隠蔽される
    const actionsOff = getActorActionOptions(dataset, 'bianca', 'ja', roster);
    expect(actionsOff.some((a) => a.id === 'bianca_reforge_hot_topic')).toBe(false);

    // 段階 4 へ設定・排他グループ自動切替検証
    roster = setRosterUnitReforgeStage(roster, 'bianca', 4, dataset.convicts);
    const pick1 = toggleRosterUnitReforgeAnchor(roster, 'bianca', 'bianca_s2_shutter_burst', dataset.convicts);
    expect(pick1.changed).toBe(true);
    expect(pick1.reason).toBe('selected');
    roster = pick1.roster;

    // 同一排他グループ（stage2_choice）の連続追及をクリック -> 自動切替
    const pick2 = toggleRosterUnitReforgeAnchor(roster, 'bianca', 'bianca_s2_relentless_pursuit', dataset.convicts);
    expect(pick2.changed).toBe(true);
    expect(pick2.reason).toBe('switched_exclusive');
    expect(pick2.replacedAnchorId).toBe('bianca_s2_shutter_burst');
    roster = pick2.roster;
    expect(roster.entries[0]!.reforge?.selected_anchor_ids).toEqual(['bianca_s2_relentless_pursuit']);

    // ホットトピック追跡選択 -> 編集アクション候補へ出現
    const pickHot = toggleRosterUnitReforgeAnchor(roster, 'bianca', 'bianca_s4_hot_topic', dataset.convicts);
    expect(pickHot.changed).toBe(true);
    roster = pickHot.roster;
    const actionsOn = getActorActionOptions(dataset, 'bianca', 'ja', roster);
    expect(actionsOn.some((a) => a.id === 'bianca_reforge_hot_topic')).toBe(true);

    // コスト上限（段階Ⅳデフォルト全開放 = 21）超過防止検証：
    // 現在 5(連続追及) + 5(ホットトピック) = 10、+3(世論の場) = 13、+3(沈黙) = 16、+3(クローズアップ) = 19、+2(ATK) = 21 -> さらに +2(攻速) は拒否
    roster = toggleRosterUnitReforgeAnchor(roster, 'bianca', 'bianca_s4_public_opinion', dataset.convicts).roster;
    roster = toggleRosterUnitReforgeAnchor(roster, 'bianca', 'bianca_s1_spiral_of_silence', dataset.convicts).roster;
    roster = toggleRosterUnitReforgeAnchor(roster, 'bianca', 'bianca_s1_closeup_reforge', dataset.convicts).roster;
    roster = toggleRosterUnitReforgeAnchor(roster, 'bianca', 'bianca_s2_atk', dataset.convicts).roster;
    expect(resolveUnitReforge(dataset.convicts.bianca, roster.entries[0]).usedCost).toBe(21);
    const overPick = toggleRosterUnitReforgeAnchor(roster, 'bianca', 'bianca_s2_atk_spd', dataset.convicts);
    expect(overPick.changed).toBe(false);
    expect(overPick.reason).toBe('cost_exceeded');

    // ジャンプ1(段階Ⅲ)のみ未開放にすると上限 19 へ縮小し超過アンカーが安全剪定される
    roster = toggleRosterReforgeJumpStage(roster, 'bianca', 3, false, dataset.convicts);
    expect(roster.entries[0]!.reforge?.disabled_jump_stages).toEqual([3]);
    expect(resolveUnitReforge(dataset.convicts.bianca, roster.entries[0]).maxCost).toBe(19);
    expect(resolveUnitReforge(dataset.convicts.bianca, roster.entries[0]).usedCost).toBeLessThanOrEqual(19);

    // 深化4のみ未開放 -> クリーンな YAML ラウンドトリップ（全解放へ戻すと不要な空配列を出さない）
    roster = toggleRosterReforgeStatNode(roster, 'bianca', 'stage_4_stat', false, dataset.convicts);
    const yamlPartial = serializeRosterToYaml(roster, dataset.convicts);
    expect(yamlPartial).toContain('disabled_stat_node_ids');
    expect(yamlPartial).toContain('disabled_jump_stages');
    const parsedPartial = parseAndValidateYaml(yamlPartial, RosterFileSchema, {
      source: 'test_bianca_partial_roster.yaml',
    });
    expect(parsedPartial.ok).toBe(true);
    if (parsedPartial.ok) {
      expect(parsedPartial.data.entries[0]!.reforge).toEqual(roster.entries[0]!.reforge);
    }

    // 個別未開放をすべて全解放へ戻すと disabled_* が省略されクリーンな YAML になる
    roster = toggleRosterReforgeStatNode(roster, 'bianca', 'stage_4_stat', true, dataset.convicts);
    roster = toggleRosterReforgeJumpStage(roster, 'bianca', 3, true, dataset.convicts);
    expect(roster.entries[0]!.reforge?.disabled_stat_node_ids).toBeUndefined();
    expect(roster.entries[0]!.reforge?.disabled_jump_stages).toBeUndefined();
    const yamlClean = serializeRosterToYaml(roster, dataset.convicts);
    expect(yamlClean).not.toContain('disabled_stat_node_ids');
    expect(yamlClean).not.toContain('disabled_jump_stages');
    expect(yamlClean).not.toContain('selected_ex_anchor_ids');

    // 後方互換ヘルパ toggleRosterUnitReforgeJump(false) で全ジャンプ未開放 (16) に切替可能
    roster = toggleRosterUnitReforgeJump(roster, 'bianca', false, dataset.convicts);
    expect(resolveUnitReforge(dataset.convicts.bianca, roster.entries[0]).maxCost).toBe(16);

    // 段階を 4 -> 1 へ引き下げると範囲外のアンカーおよび未開放ジャンプ／深化設定が自動掃除される
    roster = toggleRosterReforgeStatNode(roster, 'bianca', 'stage_4_stat', false, dataset.convicts);
    roster = setRosterUnitReforgeStage(roster, 'bianca', 1, dataset.convicts);
    expect(roster.entries[0]!.reforge?.stage).toBe(1);
    expect(roster.entries[0]!.reforge?.disabled_stat_node_ids).toBeUndefined();
    expect(roster.entries[0]!.reforge?.disabled_jump_stages).toBeUndefined();
    const resolvedAfterPrune = resolveUnitReforge(dataset.convicts.bianca, roster.entries[0]);
    expect(resolvedAfterPrune.usedCost).toBeLessThanOrEqual(4);
    expect(resolvedAfterPrune.issues).toHaveLength(0);

    // 構造化 reforge 対応キャラ（ビアンカ）では旧「再構築ATK」手動入力欄が非表示、非対応キャラ（マルガリータ等）は表示
    expect(shouldShowLegacyReforgeAtkInput(dataset.convicts.bianca)).toBe(false);
    expect(shouldShowLegacyReforgeAtkInput(dataset.convicts.margaret)).toBe(true);
  });

  it('validates generic Reforge EX catalog across all 3 eligibility patterns, cost cap overflow, crimebrand_finder integration, and YAML round-trip', () => {
    const exEnduraCatalyst: ReforgeExAnchorSpec = {
      id: 'ex_fixture_endura_catalyst',
      name: { ja: 'テストEX（エンデュア/カタリシス限定）', en: 'Fixture EX (Endura/Catalyst)' },
      summary: { ja: '与ダメ +20%（コスト 3）', en: '+20% DMG (Cost 3)' },
      source_convict_id: 'dummy_source',
      cost: 3,
      min_stage: 1,
      allowed_tendencies: ['endura', 'catalyst'],
      modifiers: [
        {
          id: 'mod_ex_endura_catalyst_dmg',
          label: { ja: 'EX効果（与ダメ+20%）', en: 'EX Effect (+20% DMG)' },
          source_type: 'convict',
          scope: 'self',
          bucket: 'dmg_up',
          value: 0.2,
          action_ids: [],
        },
      ],
      action_patches: [],
      unlock_action_ids: [],
    };
    const exUniversalReticle: ReforgeExAnchorSpec = {
      id: 'ex_fixture_all_tendencies',
      name: { ja: 'テストEX（全特化対応）', en: 'Fixture EX (All Tendencies)' },
      summary: { ja: 'ATK +15%（コスト 3）', en: '+15% ATK (Cost 3)' },
      cost: 3,
      min_stage: 1,
      modifiers: [
        {
          id: 'mod_ex_all_atk',
          label: { ja: 'EX効果（ATK+15%）', en: 'EX Effect (+15% ATK)' },
          source_type: 'convict',
          scope: 'self',
          bucket: 'atk_pct',
          value: 0.15,
          action_ids: [],
        },
      ],
      action_patches: [],
      unlock_action_ids: [],
    };
    const exCatalog: Record<string, ReforgeExAnchorSpec> = {
      [exEnduraCatalyst.id]: exEnduraCatalyst,
      [exUniversalReticle.id]: exUniversalReticle,
    };

    // Pattern 1-A: 再構築実装済み＋特化一致（ダミー再構築カタリシスへ endura/catalyst 限定 EX を装備）
    const catScen = buildBiancaScenario({
      includeMargaret: true,
      commands: [
        {
          id: 'cmd_cat_normal',
          input_f: 30,
          sub_f: 0,
          actor: 'margaret',
          action_id: 'margaret_normal',
          purpose: 'action',
          target_unit: 'boss_1',
          depends_on: [],
          tier: 'core',
        },
      ],
    });
    catScen.dataset.reforgeExAnchors = exCatalog;
    // テスト用ダミー再構築カタリシス（マルガリータを複製して reforge を付与）
    const dummyCatalystReforge: Convict = structuredClone(catScen.dataset.convicts.margaret!);
    dummyCatalystReforge.reforge = {
      jump_bonus_mode: 'cumulative',
      stages: [
        { stage: 1, base_cost_cap: 4, stat_bonuses: { hp: 250, atk: 25 } },
        { stage: 2, base_cost_cap: 8, stat_bonuses: { hp: 250, atk: 25 } },
        { stage: 3, base_cost_cap: 12, jump_cost_bonus: 2, stat_bonuses: { hp: 250, atk: 25 } },
        { stage: 4, base_cost_cap: 16, jump_cost_bonus: 3, stat_bonuses: { hp: 250, atk: 25 } },
      ],
      anchors: [],
    };
    catScen.dataset.convicts.margaret = dummyCatalystReforge;

    const catEntryBase = catScen.dataset.rosters[catScen.rosterId]!.entries.find(
      (e) => e.convict_id === 'margaret'
    )!;
    catEntryBase.reforge = { stage: 2, selected_anchor_ids: [] };
    const simCatNoEx = buildTimeline(catScen.dataset, catScen.chartId, 'ja');
    const bdCatNoEx = evaluateDamageBreakdown(
      getStateAt(simCatNoEx, 35),
      catScen.dataset.rules,
      catScen.dataset,
      'margaret',
      'margaret_normal',
      'boss_1'
    );

    const equipCatRes = setRosterReforgeExAnchor(
      catScen.dataset.rosters[catScen.rosterId]!,
      'margaret',
      exEnduraCatalyst.id,
      catScen.dataset.convicts,
      exCatalog
    );
    expect(equipCatRes.changed).toBe(true);
    expect(equipCatRes.reason).toBe('selected');
    catScen.dataset.rosters[catScen.rosterId] = equipCatRes.roster;
    const catEntryWithEx = equipCatRes.roster.entries.find((e) => e.convict_id === 'margaret')!;
    const resolvedCatEx = resolveUnitReforge(dummyCatalystReforge, catEntryWithEx, exCatalog);
    expect(resolvedCatEx.issues).toHaveLength(0);
    expect(resolvedCatEx.usedCost).toBe(3);
    expect(resolvedCatEx.selectedExAnchors.map((a) => a.id)).toEqual([exEnduraCatalyst.id]);
    expect(validateDatasetIntegrity(catScen.dataset, {}, 'ja')).toHaveLength(0);

    const simCatWithEx = buildTimeline(catScen.dataset, catScen.chartId, 'ja');
    const bdCatWithEx = evaluateDamageBreakdown(
      getStateAt(simCatWithEx, 35),
      catScen.dataset.rules,
      catScen.dataset,
      'margaret',
      'margaret_normal',
      'boss_1'
    );
    expect(bdCatWithEx.estimatedDamage!).toBeGreaterThan(bdCatNoEx.estimatedDamage!);
    expect(
      bdCatWithEx.buckets
        .find((b) => b.bucketId === 'dmg_up')
        ?.entries.find((e) => e.modifierId === 'mod_ex_endura_catalyst_dmg')?.status
    ).toBe('active');

    // Pattern 1-B: 全特化 EX をビアンカへ装備 -> コスト合算・モディファイア・crimebrand_finder 評価反映
    const biancaExScen = buildBiancaScenario({
      biancaShackle: 4,
      biancaEcb: 1,
      biancaReforge: { stage: 4, selected_anchor_ids: [] },
      commands: [
        {
          id: 'cmd_b_n1',
          input_f: 30,
          sub_f: 0,
          actor: 'bianca',
          action_id: 'bianca_normal',
          purpose: 'action',
          target_unit: 'boss_1',
          depends_on: [],
          tier: 'core',
        },
      ],
    });
    biancaExScen.dataset.reforgeExAnchors = exCatalog;
    const finderNoEx = findOptimalCrimebrands({
      dataset: biancaExScen.dataset,
      roster: biancaExScen.dataset.rosters[biancaExScen.rosterId]!,
      chart: biancaExScen.dataset.charts[biancaExScen.chartId]!,
      unitId: 'bianca',
      mode: 'chart_total',
      evaluationScope: 'self',
      scoreMetric: 'estimated_damage',
      critMode: 'expected',
      topN: 3,
    });
    const equipBiancaEx = setRosterReforgeExAnchor(
      biancaExScen.dataset.rosters[biancaExScen.rosterId]!,
      'bianca',
      exUniversalReticle.id,
      biancaExScen.dataset.convicts,
      exCatalog
    );
    expect(equipBiancaEx.changed).toBe(true);
    biancaExScen.dataset.rosters[biancaExScen.rosterId] = equipBiancaEx.roster;
    const finderWithEx = findOptimalCrimebrands({
      dataset: biancaExScen.dataset,
      roster: equipBiancaEx.roster,
      chart: biancaExScen.dataset.charts[biancaExScen.chartId]!,
      unitId: 'bianca',
      mode: 'chart_total',
      evaluationScope: 'self',
      scoreMetric: 'estimated_damage',
      critMode: 'expected',
      topN: 3,
    });
    expect(finderWithEx.baseline.score).toBeGreaterThan(finderNoEx.baseline.score);

    // YAML ラウンドトリップ確認
    const exYaml = serializeRosterToYaml(equipBiancaEx.roster, biancaExScen.dataset.convicts);
    expect(exYaml).toContain('selected_ex_anchor_ids');
    expect(exYaml).toContain(exUniversalReticle.id);
    const parsedExYaml = parseAndValidateYaml(exYaml, RosterFileSchema, {
      source: 'test_bianca_ex_roundtrip.yaml',
    });
    expect(parsedExYaml.ok).toBe(true);
    if (parsedExYaml.ok) {
      expect(parsedExYaml.data.entries[0]!.reforge?.selected_ex_anchor_ids).toEqual([
        exUniversalReticle.id,
      ]);
    }

    // Pattern 2: 再構築実装済み＋特化不一致（endura/catalyst 限定 EX をレチクル bianca へ装備）
    const mismatchScen = buildBiancaScenario({
      biancaReforge: {
        stage: 4,
        selected_anchor_ids: [],
        selected_ex_anchor_ids: [exEnduraCatalyst.id],
      },
    });
    mismatchScen.dataset.reforgeExAnchors = exCatalog;
    const mismatchSafetyCodes = validateDatasetIntegrity(mismatchScen.dataset, {}, 'ja').map(
      (i) => i.code
    );
    expect(mismatchSafetyCodes).toContain('REFORGE_EX_TENDENCY_MISMATCH');
    const mismatchSim = buildTimeline(mismatchScen.dataset, mismatchScen.chartId, 'ja');
    const mismatchLintCodes = lintTimeline(mismatchSim, 'ja').map((d) => d.code);
    expect(mismatchLintCodes).toContain('REFORGE_EX_TENDENCY_MISMATCH');
    const resolvedMismatch = resolveUnitReforge(
      mismatchScen.dataset.convicts.bianca,
      mismatchScen.dataset.rosters[mismatchScen.rosterId]!.entries[0],
      exCatalog
    );
    expect(resolvedMismatch.modifiers).toHaveLength(0);

    // UI フィルタ＆純粋ヘルパでも特化不一致 EX は選択不可判定
    const uiOptionsBianca = getReforgeExAnchorOptions(
      biancaExScen.dataset.convicts.bianca,
      resolveUnitReforge(
        biancaExScen.dataset.convicts.bianca,
        biancaExScen.dataset.rosters[biancaExScen.rosterId]!.entries[0],
        exCatalog
      ),
      exCatalog
    );
    const optMismatch = uiOptionsBianca.find((o) => o.anchor.id === exEnduraCatalyst.id)!;
    expect(optMismatch.eligible).toBe(false);
    expect(optMismatch.disabled).toBe(true);
    expect(optMismatch.ineligibleReason).toBe('tendency_mismatch');
    const rejectUiMismatch = setRosterReforgeExAnchor(
      biancaExScen.dataset.rosters[biancaExScen.rosterId]!,
      'bianca',
      exEnduraCatalyst.id,
      biancaExScen.dataset.convicts,
      exCatalog
    );
    expect(rejectUiMismatch.changed).toBe(false);
    expect(rejectUiMismatch.reason).toBe('tendency_mismatch');

    // Pattern 3: 再構築未実装＋特化一致（特化 catalyst 一致だが再構築未実装の margaret へ EX を指定 -> 厳格拒否）
    const unsupportedExScen = buildBiancaScenario({
      includeMargaret: true,
    });
    unsupportedExScen.dataset.reforgeExAnchors = exCatalog;
    const realMargEntry = unsupportedExScen.dataset.rosters[unsupportedExScen.rosterId]!.entries.find(
      (e) => e.convict_id === 'margaret'
    )!;
    realMargEntry.reforge = {
      stage: 1,
      selected_anchor_ids: [],
      selected_ex_anchor_ids: [exEnduraCatalyst.id],
    };
    const unsupportedResolved = resolveUnitReforge(
      unsupportedExScen.dataset.convicts.margaret,
      realMargEntry,
      exCatalog
    );
    expect(unsupportedResolved.supported).toBe(false);
    expect(unsupportedResolved.modifiers).toHaveLength(0);
    expect(unsupportedResolved.selectedExAnchors).toHaveLength(0);
    expect(unsupportedResolved.issues.map((i) => i.code)).toContain('REFORGE_UNSUPPORTED');

    const unsupportedSafetyCodes = validateDatasetIntegrity(
      unsupportedExScen.dataset,
      {},
      'ja'
    ).map((i) => i.code);
    expect(unsupportedSafetyCodes).toContain('REFORGE_UNSUPPORTED');
    const unsupportedLintCodes = lintTimeline(
      buildTimeline(unsupportedExScen.dataset, unsupportedExScen.chartId, 'ja'),
      'ja'
    ).map((d) => d.code);
    expect(unsupportedLintCodes).toContain('REFORGE_CONFIG_INVALID');
    expect(
      setRosterReforgeExAnchor(
        unsupportedExScen.dataset.rosters[unsupportedExScen.rosterId]!,
        'margaret',
        exEnduraCatalyst.id,
        unsupportedExScen.dataset.convicts,
        exCatalog
      ).reason
    ).toBe('unsupported');

    // stage: 0 での EX 指定も拒否（効果ゼロ）
    const stage0ExScen = buildBiancaScenario({
      biancaReforge: {
        stage: 0,
        selected_anchor_ids: [],
        selected_ex_anchor_ids: [exUniversalReticle.id],
      },
    });
    stage0ExScen.dataset.reforgeExAnchors = exCatalog;
    const stage0Resolved = resolveUnitReforge(
      stage0ExScen.dataset.convicts.bianca,
      stage0ExScen.dataset.rosters[stage0ExScen.rosterId]!.entries[0],
      exCatalog
    );
    expect(stage0Resolved.modifiers).toHaveLength(0);
    expect(stage0Resolved.issues.map((i) => i.code)).toContain('REFORGE_EX_STAGE_LOCKED');

    // EX コスト込みで上限 21 を超過した場合の REFORGE_COST_EXCEEDED 検出
    const exOverCapScen = buildBiancaScenario({
      biancaReforge: {
        stage: 4,
        selected_anchor_ids: [
          'bianca_s1_closeup_reforge', // 3
          'bianca_s1_spiral_of_silence', // 3
          'bianca_s2_relentless_pursuit', // 5
          'bianca_s4_hot_topic', // 5
          'bianca_s4_public_opinion', // 3
          'bianca_s2_atk', // 2 -> normal sum = 21
        ],
        selected_ex_anchor_ids: [exUniversalReticle.id], // +3 -> total 24 > 21
      },
    });
    exOverCapScen.dataset.reforgeExAnchors = exCatalog;
    expect(
      validateDatasetIntegrity(exOverCapScen.dataset, {}, 'ja').map((i) => i.code)
    ).toContain('REFORGE_COST_EXCEEDED');
    expect(
      lintTimeline(buildTimeline(exOverCapScen.dataset, exOverCapScen.chartId, 'ja'), 'ja').map(
        (d) => d.code
      )
    ).toContain('REFORGE_COST_EXCEEDED');
  });

  it('triggers Bianca P1 periodic weakspot consume with Court of Public Opinion OFF within front_3x4 range on 4x5 boss & statue', () => {
    const yakuzoEnemies: Stage['enemies'] = [
      {
        instance_id: 'yakuzo',
        name: { ja: '封印崩しの厄像', en: 'Seal-Breaker Idol' },
        classification: 'boss',
        size: '2x2',
        footprint: { w: 4, h: 5 },
        allow_ally_overlap: true,
        stats: { hp: 500000, def: 200, mdf: 200 },
        spawn: { pos: { x: 4, y: 0 }, appear_f: 0, targetable_f: 0 },
        core_spec: {
          has_core: true,
          initial_state: 'exposed',
          initial_cores: 4,
          break_duration_f: 150,
          expose_events: [],
        },
        path: [],
      },
    ];

    // ケース A: ビアンカ (2, 2) に配置・『世論の場・選択』OFF（『独占インタビュー・選択』ON）
    // front_3x4 (x=2..5, y=1..3) は 4×5 厄像 (x=4..7, y=0..4) と 彫像 (4, 2) の両方に交差するため、
    // P1 周期【破綻】消去 (初回+1F・+23F 固定周期) が正常に複数回発火する。
    const scenCenter = buildBiancaScenario({
      biancaShackle: 4,
      biancaEcb: 3,
      biancaPos: { x: 2, y: 2 },
      includeMargaret: true,
      margaretShackle: 5,
      margaretEcb: 1,
      margaretPos: { x: 1, y: 2 },
      biancaReforge: {
        stage: 4,
        selected_anchor_ids: ['bianca_s4_exclusive_interview'],
      },
      enemies: yakuzoEnemies,
      durationF: 450,
      commands: [
        {
          id: 'cmd_marg_ult',
          input_f: 150,
          sub_f: 0,
          actor: 'margaret',
          action_id: 'margaret_ult',
          purpose: 'action',
          target_pos: { x: 4, y: 2 },
          depends_on: [],
          tier: 'core',
        },
        {
          id: 'cmd_bianca_ult',
          input_f: 160,
          sub_f: 0,
          actor: 'bianca',
          action_id: 'bianca_ult',
          purpose: 'action',
          depends_on: [],
          tier: 'core',
        },
      ],
    });
    const simCenter = buildTimeline(scenCenter.dataset, scenCenter.chartId, 'ja');
    const p1ConsumesCenter = simCenter.events.filter(
      (e) =>
        e.kind === 'mark_consume' &&
        e.consumerUnitId === 'bianca' &&
        e.actionId === 'bianca_p1_auto_weakspot'
    );
    expect(p1ConsumesCenter.length).toBeGreaterThanOrEqual(2);
    const p1FollowUpHitsCenter = simCenter.events.filter(
      (e) =>
        e.kind === 'effect_hit' &&
        e.actor === 'bianca' &&
        e.actionId === 'bianca_focus' &&
        e.commandId.startsWith('pc_bianca_p1_auto_weakspot_') &&
        e.effect.type === 'dmg' &&
        (e.hitEnemyIds?.length ?? 0) > 0
    );
    expect(p1FollowUpHitsCenter.length).toBeGreaterThanOrEqual(2);

    // ケース B: ビアンカ (2, 0) に配置・『世論の場・選択』OFF
    // front_3x4 (x=2..5, y=0..1) は 4×5 厄像 (x=4..7, y=0..4) と交差するため P1 は厄像へ正常発火する。
    // 一方で射程外の遠方雑魚 (7, 4) には『世論の場・選択』OFF 時は当たらない。
    const scenTop = buildBiancaScenario({
      biancaShackle: 4,
      biancaEcb: 1,
      biancaPos: { x: 2, y: 0 },
      includeMargaret: true,
      margaretShackle: 5,
      margaretEcb: 1,
      margaretPos: { x: 1, y: 0 },
      biancaReforge: {
        stage: 4,
        selected_anchor_ids: ['bianca_s4_exclusive_interview'],
      },
      enemies: [
        ...yakuzoEnemies,
        {
          instance_id: 'far_mob',
          name: { ja: '遠方雑魚', en: 'Far Mob' },
          classification: 'normal',
          size: '1x1',
          allow_ally_overlap: false,
          stats: { hp: 50000, def: 100, mdf: 100 },
          spawn: { pos: { x: 7, y: 4 }, appear_f: 0, targetable_f: 0 },
          core_spec: {
            has_core: false,
            initial_state: 'none',
            initial_cores: 0,
            break_duration_f: 0,
            expose_events: [],
          },
          path: [],
        },
      ],
      durationF: 450,
      commands: [
        {
          id: 'cmd_marg_ult_top',
          input_f: 150,
          sub_f: 0,
          actor: 'margaret',
          action_id: 'margaret_ult',
          purpose: 'action',
          target_pos: { x: 4, y: 0 },
          depends_on: [],
          tier: 'core',
        },
        {
          id: 'cmd_bianca_ult_top',
          input_f: 160,
          sub_f: 0,
          actor: 'bianca',
          action_id: 'bianca_ult',
          purpose: 'action',
          depends_on: [],
          tier: 'core',
        },
      ],
    });
    const simTop = buildTimeline(scenTop.dataset, scenTop.chartId, 'ja');
    const p1ConsumesTop = simTop.events.filter(
      (e) =>
        e.kind === 'mark_consume' &&
        e.consumerUnitId === 'bianca' &&
        e.actionId === 'bianca_p1_auto_weakspot'
    );
    expect(p1ConsumesTop.length).toBeGreaterThanOrEqual(2);
    expect(p1ConsumesTop.every((e) => e.kind === 'mark_consume' && e.enemyId !== 'far_mob')).toBe(
      true
    );
    const p1FocusHitsTop = simTop.events.filter(
      (e) =>
        e.kind === 'effect_hit' &&
        e.actor === 'bianca' &&
        e.actionId === 'bianca_focus' &&
        e.commandId.startsWith('pc_bianca_p1_auto_weakspot_') &&
        e.effect.type === 'dmg'
    );
    expect(p1FocusHitsTop.length).toBeGreaterThanOrEqual(2);
    for (const hitEv of p1FocusHitsTop) {
      if (hitEv.kind !== 'effect_hit') continue;
      expect(hitEv.hitEnemyIds).toContain('yakuzo');
      expect(hitEv.hitEnemyIds).not.toContain('far_mob');
    }
  });

  it('excludes same-frame stack_zero despawned statue_of_peace from subsequent same-frame P2 Zoom buff_apply', () => {
    // ビアンカをマルガリータより先頭に配置し、同一フレーム mark_consume 連鎖内で
    // 専属【特殊フォーカス】＆ P2【ズーム】生成と statue_of_peace#1 の stack_zero 消滅が競合する状況を再現
    const scen = buildBiancaScenario({
      biancaShackle: 4,
      biancaEcb: 3,
      biancaPos: { x: 2, y: 2 },
      includeMargaret: true,
      margaretShackle: 5,
      margaretEcb: 1,
      margaretPos: { x: 1, y: 2 },
      biancaReforge: {
        stage: 4,
        selected_anchor_ids: ['bianca_s4_public_opinion'],
      },
      durationF: 600,
      commands: [
        {
          id: 'cmd_marg_ult_despawn',
          input_f: 150,
          sub_f: 0,
          actor: 'margaret',
          action_id: 'margaret_ult',
          purpose: 'action',
          target_pos: { x: 4, y: 2 },
          depends_on: [],
          tier: 'core',
        },
        {
          id: 'cmd_bianca_ult_despawn',
          input_f: 160,
          sub_f: 0,
          actor: 'bianca',
          action_id: 'bianca_ult',
          purpose: 'action',
          depends_on: [],
          tier: 'core',
        },
      ],
    });

    const sim = buildTimeline(scen.dataset, scen.chartId, 'ja');
    const despawnEv = sim.events.find(
      (e) =>
        e.kind === 'enemy_summon_despawn' &&
        e.summonId === 'statue_of_peace' &&
        e.reason === 'stack_zero'
    );
    expect(despawnEv).toBeDefined();
    if (!despawnEv || despawnEv.kind !== 'enemy_summon_despawn') return;

    const despawnF = despawnEv.abs_f;
    const summonInstanceId = despawnEv.summonInstanceId;

    // 同フレームで消滅した statue_of_peace#1 に対し、消滅後の同フレーム buff_apply（P2【ズーム】等）へ残留していないこと
    const despawnIdx = sim.events.findIndex((e) => e.id === despawnEv.id);
    const sameFrameZoomBuffs = sim.events
      .slice(despawnIdx + 1)
      .filter(
        (e) =>
          e.kind === 'buff_apply' &&
          e.abs_f === despawnF &&
          e.modifier.id === 'bianca_p2_zoom'
      );
    expect(sameFrameZoomBuffs.length).toBeGreaterThan(0);
    for (const bEv of sameFrameZoomBuffs) {
      if (bEv.kind !== 'buff_apply') continue;
      expect(bEv.targetUnitIds).not.toContain(summonInstanceId);
      expect(bEv.targetUnitIds).toContain('boss_1');
    }
    // 消滅以降の全 buff_apply にも statue_of_peace#1 が一切含まれないこと
    for (const ev of sim.events.slice(despawnIdx + 1)) {
      if (ev.kind === 'buff_apply') {
        expect(ev.targetUnitIds).not.toContain(summonInstanceId);
      }
    }

    // 消滅後の同フレーム時点スナップショットでも statue_of_peace#1 に P2【ズーム】が残存していないこと
    const snapAfter = getStateAt(sim, despawnF, 0);
    const summonSnap = snapAfter.enemies[summonInstanceId];
    expect(summonSnap?.defeated).toBe(true);
    expect(summonSnap?.debuffs.some((d) => d.modifier.id === 'bianca_p2_zoom')).toBe(false);
  });

  it('matches live 15fps golden measurement for Bianca P1 auto-consume (30F ult -> 31F -> 54F -> 77F, initial_delay_f=1 + fixed 23F), buff end boundary, and omitted initial_delay_f compatibility', () => {
    // 1. 実機 15fps ゴールデン検証: マルガリータ 15F 必殺(20F彫像) ＋ ビアンカ 30F 必殺
    //    ビアンカ P1 は 30+1=31F で初回即発火し、以後 +23F 固定（31, 54, 77, 100, 123, 146, 169, 192F）で回り、
    //    必殺バフ終了(30+180=210F)以降は発火しないこと。
    const scen = buildBiancaScenario({
      biancaShackle: 4,
      biancaEcb: 3,
      biancaPos: { x: 2, y: 2 },
      includeMargaret: true,
      margaretShackle: 5,
      margaretEcb: 1,
      margaretPos: { x: 1, y: 2 },
      durationF: 260,
      commands: [
        {
          id: 'cmd_m_ult_15',
          input_f: 15,
          sub_f: 0,
          actor: 'margaret',
          action_id: 'margaret_ult',
          purpose: 'action',
          target_pos: { x: 4, y: 2 },
          depends_on: [],
          tier: 'core',
        },
        {
          id: 'cmd_b_ult_30',
          input_f: 30,
          sub_f: 0,
          actor: 'bianca',
          action_id: 'bianca_ult',
          purpose: 'action',
          depends_on: [],
          tier: 'core',
        },
      ],
    });
    const sim = buildTimeline(scen.dataset, scen.chartId, 'ja', { skipResourceFizzle: true });

    const p1ConsumeFrames = sim.events
      .filter(
        (e) =>
          e.kind === 'mark_consume' &&
          e.triggerKind === 'periodic_auto' &&
          e.actionId === 'bianca_p1_auto_weakspot'
      )
      .map((e) => e.abs_f);
    expect(p1ConsumeFrames.slice(0, 3)).toEqual([31, 54, 77]);
    expect(p1ConsumeFrames).toEqual([31, 54, 77, 100, 123, 146, 169, 192]);
    // 必殺バフ終了 (30 + 180 = 210F) 以降は発火しない
    expect(p1ConsumeFrames.every((f) => f < 210)).toBe(true);

    // 2. 後方互換＆小数 interval_frames 切り上げ固定ステップ＆終了フレーム境界 (tickF === expiresAtF は発火しない) の検証
    const scenCompat = buildBiancaScenario({
      biancaShackle: 4,
      biancaEcb: 1,
      biancaPos: { x: 2, y: 2 },
      includeMargaret: true,
      margaretShackle: 5,
      margaretEcb: 1,
      margaretPos: { x: 1, y: 2 },
      durationF: 140,
      commands: [
        {
          id: 'cmd_m_ult_15_compat',
          input_f: 15,
          sub_f: 0,
          actor: 'margaret',
          action_id: 'margaret_ult',
          purpose: 'action',
          target_pos: { x: 4, y: 2 },
          depends_on: [],
          tier: 'core',
        },
        {
          id: 'cmd_b_ult_30_compat',
          input_f: 30,
          sub_f: 0,
          actor: 'bianca',
          action_id: 'bianca_ult',
          purpose: 'action',
          depends_on: [],
          tier: 'core',
        },
      ],
    });
    const biancaConvict = scenCompat.dataset.convicts.bianca!;
    const p1Spec = biancaConvict.periodic_mark_consumers![0]!;
    p1Spec.interval_frames = 22.5;
    delete p1Spec.initial_delay_f;
    // バフ持続を 69F（30F + 69F = 99F 終了）に短縮し、ちょうど 99F (30 + 3*23) 境界で範囲外発火しないことも検証
    const ultBuffEff = biancaConvict.actions
      .find((a) => a.id === 'bianca_ult')
      ?.events[0]?.effects.find((e) => e.type === 'buff');
    expect(ultBuffEff?.type).toBe('buff');
    if (ultBuffEff?.type === 'buff') {
      ultBuffEff.modifier.duration_f = 69;
    }

    const simCompat = buildTimeline(scenCompat.dataset, scenCompat.chartId, 'ja', {
      skipResourceFizzle: true,
    });
    const compatFrames = simCompat.events
      .filter(
        (e) =>
          e.kind === 'mark_consume' &&
          e.triggerKind === 'periodic_auto' &&
          e.actionId === 'bianca_p1_auto_weakspot'
      )
      .map((e) => e.abs_f);
    // initial_delay_f 省略時は originF + ceil(22.5) = 30 + 23 = 53F から +23F 固定 (53, 76)、99F === expiresAtF は発火せず
    expect(compatFrames).toEqual([53, 76]);
  });
});
