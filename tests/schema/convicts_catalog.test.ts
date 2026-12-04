// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { describe, expect, it } from 'vitest';
import { loadBundledDataset } from '../../src/data/loader.ts';
import {
  buildDamageLedger,
  buildTimeline,
  evaluateDamageBreakdown,
  getStateAt,
  lintTimeline,
} from '../../src/engine/index.ts';
import { validateDatasetIntegrity } from '../../src/safety/safety_guard.ts';
import {
  ConvictSchema,
  formatConvictCode,
  usesResource,
  usesStandardEnergy,
} from '../../src/schema/index.ts';
import { canMoveUnitToTile, moveUnitOnBoard } from '../../src/ui/chart_editor.ts';

const EXPECTED_CONVICT_IDS = ['requiem', 'falulu', 'jichuan', 'lichen', 'celine', 'yao'] as const;

describe('Convicts catalog, base_stats, 4x5 Yakuzo overlap, and 6-unit Requiem burst chart', () => {
  it('validates all 6 bundled convicts through ConvictSchema and safety_guard with consistent base_stats and frame_accuracy', () => {
    const loaded = loadBundledDataset();
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) {
      throw new Error(`Bundled dataset failed: ${JSON.stringify(loaded.issues)}`);
    }

    const { data } = loaded;
    const convictIds = Object.keys(data.convicts);
    expect(convictIds).toHaveLength(6);
    expect(new Set(convictIds).size).toBe(6);

    for (const id of EXPECTED_CONVICT_IDS) {
      const convict = data.convicts[id];
      expect(convict).toBeDefined();
      const reParsed = ConvictSchema.safeParse(convict);
      expect(reParsed.success).toBe(true);

      // base_stats の Lv1/Lv90 整合（PtN S級標準の約 4.25〜4.35 倍成長率）および攻速・ブロック検証
      expect(convict.base_stats).toBeDefined();
      const bs = convict.base_stats!;
      expect(bs.attack_speed).toBeGreaterThan(0);
      expect(bs.block).toBeGreaterThanOrEqual(1);
      for (const statKey of ['hp', 'atk', 'def', 'mdf'] as const) {
        const v1 = bs.lv1[statKey];
        const v90 = bs.lv90[statKey];
        expect(v1).toBeGreaterThan(0);
        expect(v90).toBeGreaterThan(v1);
        const ratio = v90 / v1;
        expect(ratio).toBeGreaterThan(4.2);
        expect(ratio).toBeLessThan(4.4);
      }

      // frame_accuracy メタ区分と識別コード
      expect(['measured_gl', 'measured_cn', 'provisional']).toContain(convict.frame_accuracy);
      expect(formatConvictCode(convict.code).length).toBeGreaterThan(0);
      expect(convict.actions.length).toBeGreaterThanOrEqual(2);
    }

    // 新規 4 コンビクト固有のコード・特化・スキル Lv1..10 / 専属 Lv1..3 スケール単調増加検証
    expect(formatConvictCode(data.convicts.jichuan.code)).toBe('MBCC-S-124');
    expect(data.convicts.jichuan.tendency).toBe('catalyst');
    expect(formatConvictCode(data.convicts.lichen.code)).toBe('MBCC-S-396');
    expect(data.convicts.lichen.tendency).toBe('endura');
    expect(data.convicts.lichen.base_stats?.block).toBe(2);
    expect(formatConvictCode(data.convicts.celine.code)).toBe('MBCC-S-726');
    expect(data.convicts.celine.tendency).toBe('catalyst');
    expect(formatConvictCode(data.convicts.yao.code)).toBe('MBCC-S-192');
    expect(data.convicts.yao.tendency).toBe('fury');

    // 曜 必殺②『堕日』脱手5段ヒット（各段 Lv1..10 300%->600%）および 5枷 ATK+5% 検証
    const yaoSun = data.convicts.yao.actions.find((a) => a.id === 'yao_ult_sun');
    expect(yaoSun?.cancel_mode).toBe('full_offhand');
    expect(yaoSun?.events).toHaveLength(5);
    const firstSunDmg = yaoSun?.events[0]?.effects.find((e) => e.type === 'dmg');
    expect(firstSunDmg?.type === 'dmg' && firstSunDmg.level_multipliers).toHaveLength(10);
    if (firstSunDmg?.type === 'dmg' && firstSunDmg.level_multipliers) {
      expect(firstSunDmg.level_multipliers[0]).toBeCloseTo(3.0, 2);
      expect(firstSunDmg.level_multipliers[9]).toBeCloseTo(6.0, 2);
      for (let i = 1; i < firstSunDmg.level_multipliers.length; i += 1) {
        expect(firstSunDmg.level_multipliers[i]!).toBeGreaterThanOrEqual(
          firstSunDmg.level_multipliers[i - 1]!
        );
      }
    }
    expect(data.convicts.yao.passives.some((p) => p.id === 'yao_s5_atk' && p.requires?.min_shackle === 5)).toBe(
      true
    );

    // 離塵 専属 Lv1..3 ＆ P2『三清の響き』Lv1..10（300%->600%）
    const lichenBell = data.convicts.lichen.actions.find((a) => a.id === 'lichen_p2_bell');
    const bellDmg = lichenBell?.events[0]?.effects.find((e) => e.type === 'dmg');
    expect(bellDmg?.type === 'dmg' && bellDmg.level_multipliers?.[0]).toBeCloseTo(3.0, 2);
    expect(bellDmg?.type === 'dmg' && bellDmg.level_multipliers?.[9]).toBeCloseTo(6.0, 2);

    // シーリン 専属 Lv1..3（400%/600%/800% + 1コアダメ）
    const celineEcb = data.convicts.celine.actions.find((a) => a.id === 'celine_ecb');
    const celineEcbDmg = celineEcb?.events[0]?.effects.find((e) => e.type === 'dmg');
    expect(celineEcbDmg?.type === 'dmg' && celineEcbDmg.ecb_multipliers).toEqual([4.0, 6.0, 8.0]);

    // 霽川 P2/S1/必殺/専属 の構成検証
    const jichuanHeaven = data.convicts.jichuan.actions.find((a) => a.id === 'jichuan_ult_heaven');
    expect(jichuanHeaven?.energy_cost).toBe(36);
    expect(jichuanHeaven?.events).toHaveLength(2);

    // 2 軸リソース定義（ult_resource / secondary_resources）および攻速・通常攻撃適性メタの検証
    expect(data.convicts.lichen.ult_resource).toBe('inspiration');
    expect(data.convicts.lichen.ignores_attack_speed).toBe(true);
    expect(data.convicts.lichen.no_normal_attack).toBe(true);
    expect(usesStandardEnergy(data.convicts.lichen)).toBe(false);
    expect(usesResource(data.convicts.lichen, 'inspiration')).toBe(true);
    expect(usesResource(data.convicts.lichen, 'energy')).toBe(false);

    expect(data.convicts.celine.ult_resource).toBe('mark');
    expect(data.convicts.celine.ignores_attack_speed).toBe(false);
    expect(data.convicts.celine.no_normal_attack).toBe(false);
    expect(usesStandardEnergy(data.convicts.celine)).toBe(false);
    expect(usesResource(data.convicts.celine, 'mark')).toBe(true);

    expect(data.convicts.jichuan.ult_resource).toBe('energy');
    expect(data.convicts.jichuan.secondary_resources).toEqual(['overlimit']);
    expect(usesStandardEnergy(data.convicts.jichuan)).toBe(true);
    expect(usesResource(data.convicts.jichuan, 'energy')).toBe(true);
    expect(usesResource(data.convicts.jichuan, 'overlimit')).toBe(true);

    expect(data.convicts.requiem.ult_resource).toBe('energy');
    expect(data.convicts.requiem.ignores_attack_speed).toBe(true);
    expect(data.convicts.requiem.no_normal_attack).toBe(true);
    expect(usesStandardEnergy(data.convicts.requiem)).toBe(true);

    expect(data.convicts.falulu.ult_resource).toBe('energy');
    expect(usesStandardEnergy(data.convicts.falulu)).toBe(true);
    expect(data.convicts.yao.ult_resource).toBe('energy');
    expect(usesStandardEnergy(data.convicts.yao)).toBe(true);

    // 6 コンビクトの max_uses / cooldown_f / energy_cost / cost_resource / overlimit_gain_per_sec 整合検証
    expect(data.convicts.requiem.actions.find((a) => a.id === 'req_ecb')?.max_uses).toBe(1);
    for (const ultId of ['req_ult1', 'req_ult2', 'req_ult3', 'req_ult4']) {
      expect(data.convicts.requiem.actions.find((a) => a.id === ultId)?.energy_cost).toBe(20);
    }
    expect(data.convicts.yao.actions.find((a) => a.id === 'yao_ecb')?.max_uses).toBe(1);
    expect(data.convicts.yao.actions.find((a) => a.id === 'yao_ult_calamity')?.energy_cost).toBe(18);
    expect(data.convicts.yao.actions.find((a) => a.id === 'yao_ult_sun')?.energy_cost).toBe(2);

    const celineEcbSpec = data.convicts.celine.actions.find((a) => a.id === 'celine_ecb');
    expect(celineEcbSpec?.max_uses).toBe(3);
    expect(celineEcbSpec?.cooldown_f).toBe(450);
    const celineUltSpec = data.convicts.celine.actions.find((a) => a.id === 'celine_ult');
    expect(celineUltSpec?.energy_cost).toBe(1);
    expect(celineUltSpec?.cost_resource).toBe('mark');

    const lichenUltSpec = data.convicts.lichen.actions.find((a) => a.id === 'lichen_ult');
    expect(lichenUltSpec?.energy_cost).toBe(60);
    expect(lichenUltSpec?.cost_resource).toBe('inspiration');

    expect(data.convicts.jichuan.overlimit_gain_per_sec).toBe(6);
    expect(data.convicts.jichuan.actions.find((a) => a.id === 'jichuan_ult_heaven')?.energy_cost).toBe(36);
    expect(data.convicts.jichuan.actions.find((a) => a.id === 'jichuan_ult_human')?.energy_cost).toBe(36);
    expect(data.convicts.jichuan.actions.find((a) => a.id === 'jichuan_ult_earth')?.energy_cost).toBe(36);

    expect(data.convicts.falulu.actions.find((a) => a.id === 'fal_ult')?.energy_cost).toBe(24);
    const falEcbSpec = data.convicts.falulu.actions.find((a) => a.id === 'fal_ecb');
    expect(falEcbSpec?.energy_cost).toBe(24);
    expect(falEcbSpec?.cost_resource).toBe('energy');
    expect(falEcbSpec?.max_uses).toBeUndefined();

    expect(validateDatasetIntegrity(data)).toEqual([]);
  });

  it('verifies boss_yakuzo 4x5 (x=4..7, y=0..4) allow_ally_overlap and ally placement/move/swap over boss tiles', () => {
    const loaded = loadBundledDataset();
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) throw new Error('Expected valid dataset');

    const dataset = structuredClone(loaded.data);
    const stage = dataset.stages.black_abyss_yakuzo!;
    const boss = stage.enemies.find((e) => e.instance_id === 'boss_yakuzo')!;

    expect(boss.size).toBe('4x5');
    expect(boss.footprint).toEqual({ w: 4, h: 5 });
    expect(boss.spawn.pos).toEqual({ x: 4, y: 0 });
    expect(boss.allow_ally_overlap).toBe(true);

    // x=4..6, y=0..4 および (7,0), (7,4) は巨大ボス判定マス上であっても味方移動可能であること
    for (let x = 4; x <= 6; x += 1) {
      for (let y = 0; y <= 4; y += 1) {
        expect(canMoveUnitToTile(stage, { x, y })).toBe(true);
      }
    }
    expect(canMoveUnitToTile(stage, { x: 7, y: 0 })).toBe(true);
    expect(canMoveUnitToTile(stage, { x: 7, y: 4 })).toBe(true);

    // 巨大ボス重なり座標 (x=4..7, y=0..4) へ味方を初期配置・移動・スワップしても safety_guard とエンジンが正常動作
    dataset.charts.yakuzo_sample.initial_positions = {
      requiem: { x: 4, y: 2 },
      falulu: { x: 5, y: 1 },
    };
    expect(validateDatasetIntegrity(dataset)).toEqual([]);

    // 移動: falulu (5,1) -> (6,3)（ボス占有マス上）
    const moved = moveUnitOnBoard(
      dataset.charts.yakuzo_sample,
      stage,
      'falulu',
      { x: 6, y: 3 },
      { absF: 15, subF: 0, maxFrame: 2250, dataset }
    );
    expect(moved.changed).toBe(true);
    expect(moved.swappedWithUnitId).toBeNull();

    // スワップ: requiem (4,2) ⇄ falulu (6,3)（双方ボス占有マス上）
    const swapped = moveUnitOnBoard(
      moved.chart,
      stage,
      'requiem',
      { x: 6, y: 3 },
      { absF: 40, subF: 0, maxFrame: 2250, dataset }
    );
    expect(swapped.changed).toBe(true);
    expect(swapped.swappedWithUnitId).toBe('falulu');

    dataset.charts.yakuzo_sample = swapped.chart;
    expect(validateDatasetIntegrity(dataset)).toEqual([]);

    const sim = buildTimeline(dataset, 'yakuzo_sample');
    const st40 = getStateAt(sim, 40, 0);
    expect(st40.allies.requiem?.pos).toEqual({ x: 6, y: 3 });
    expect(st40.allies.falulu?.pos).toEqual({ x: 4, y: 2 });
    expect(st40.enemies.boss_yakuzo?.footprint).toHaveLength(20);
  });

  it('simulates yakuzo_requiem6_roster + yakuzo_requiem6_sample end-to-end with zero errors and active 6-unit synergies', () => {
    const loaded = loadBundledDataset();
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) throw new Error('Expected valid dataset');

    const { data } = loaded;
    const roster = data.rosters.yakuzo_requiem6_roster;
    const chart = data.charts.yakuzo_requiem6_sample;
    expect(roster).toBeDefined();
    expect(chart).toBeDefined();
    expect(roster.entries).toHaveLength(6);
    expect(Object.keys(chart.initial_positions)).toHaveLength(6);

    const sim = buildTimeline(data, 'yakuzo_requiem6_sample');
    const diagnostics = lintTimeline(sim);
    expect(diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(diagnostics.filter((d) => d.severity === 'warning')).toEqual([]);

    // 94F で離塵(1コア) + ファルル専属2段(2+2コア)により4コア破壊成立
    const st94End = getStateAt(sim, 94, 0);
    expect(st94End.enemies.boss_yakuzo?.coreState).toBe('broken');

    // 96F レクイエム必殺4着弾: 霽川P2【天】印（後方x=3 < x=5）・天道陣活性化・専属独立追加ダメ・離塵被スキルダメUP・シーリン書籍・曜P2燃焼ダメUPが同時乗算
    const st96 = getStateAt(sim, 96, 0, { maxPriority: 20 });
    const bdReq = evaluateDamageBreakdown(
      st96,
      data.rules,
      data,
      'requiem',
      'req_ult4',
      'boss_yakuzo'
    );
    const activeModIds = new Set(
      bdReq.buckets.flatMap((b) =>
        b.entries.filter((e) => e.status === 'active').map((e) => e.modifierId)
      )
    );
    expect(activeModIds.has('jichuan_p2_heaven_skill')).toBe(true);
    expect(activeModIds.has('jichuan_p2_heaven_elem')).toBe(true);
    expect(activeModIds.has('jichuan_s1_heaven_elem')).toBe(true);
    expect(activeModIds.has('jichuan_heaven_array_base')).toBe(true);
    expect(activeModIds.has('jichuan_p1_heaven_activate')).toBe(true);
    expect(activeModIds.has('jichuan_ecb_heaven_extra')).toBe(true);
    expect(activeModIds.has('lichen_ult_skill_vuln')).toBe(true);
    expect(activeModIds.has('lichen_s1_team_dmg')).toBe(true);
    expect(activeModIds.has('celine_tome_p1_dmg')).toBe(true);
    expect(activeModIds.has('yao_p2_burn_dmg')).toBe(true);
    expect(bdReq.totalEffectiveMultiplier).toBeGreaterThan(100);

    // 曜 必殺②『堕日』5段ヒットが全段ボスに着弾すること
    const ledger = buildDamageLedger(sim, data.rules, data);
    const yaoBossHits = ledger.hits.filter(
      (h) => h.casterId === 'yao' && h.actionId === 'yao_ult_sun' && h.targetEnemyId === 'boss_yakuzo'
    );
    expect(yaoBossHits).toHaveLength(5);
  });

  it('verifies Requiem Ult 1-4 + ECB (Frozen Embers +20% field & S3 Tearfire +30% 225F + 1 core dmg) and Falulu official specs / CN 15fps notes', () => {
    const loaded = loadBundledDataset();
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) throw new Error('Expected valid dataset');

    const { data } = loaded;
    const requiem = data.convicts.requiem;
    expect(requiem).toBeDefined();
    expect(requiem.ecb?.name).toEqual({ ja: '永世の約束', en: 'Eternal Promise' });
    const reqActionIds = requiem.actions.map((a) => a.id);
    expect(reqActionIds).toEqual(
      expect.arrayContaining([
        'req_normal',
        'req_ult1',
        'req_ult2',
        'req_ult3',
        'req_ult4',
        'req_switch',
        'req_ecb',
      ])
    );

    const reqFrameNotesJa =
      typeof requiem.frame_notes === 'object' ? requiem.frame_notes.ja : requiem.frame_notes;
    expect(reqFrameNotesJa).toContain('24F');
    expect(reqFrameNotesJa).toContain('8F');
    expect(reqFrameNotesJa).toContain('+2F');

    // ファルル公式名称・大陸 15fps 実測フレーム整合検証
    const falulu = data.convicts.falulu;
    expect(falulu).toBeDefined();
    expect(falulu.frame_accuracy).toBe('measured_cn');
    expect(falulu.ecb?.name).toEqual({ ja: '輝きの方程式', en: 'Equation of Radiance' });
    expect(falulu.actions.map((a) => a.id)).toEqual(
      expect.arrayContaining(['fal_normal', 'fal_ult', 'fal_ecb'])
    );
    const falUlt = falulu.actions.find((a) => a.id === 'fal_ult');
    const falEcb = falulu.actions.find((a) => a.id === 'fal_ecb');
    expect(typeof falUlt?.name === 'object' ? falUlt.name.ja : falUlt?.name).toContain('幸福降臨式');
    expect(typeof falEcb?.name === 'object' ? falEcb.name.ja : falEcb?.name).toContain('注目の的');
    const falFrameNotesJa =
      typeof falulu.frame_notes === 'object' ? falulu.frame_notes.ja : falulu.frame_notes;
    expect(falFrameNotesJa).toContain('3F');
    expect(falFrameNotesJa).toContain('5F');
    expect(falFrameNotesJa).toContain('+2F');

    // レクイエム必殺2（【氷結の残り火】力場 +20%）および必殺3（1コアダメ + 3枷【涙火】被ダメ+30% 225F）の実計算検証
    const dataset = structuredClone(data);
    dataset.charts.yakuzo_sample.commands = [
      {
        id: 'cmd_req_ult2',
        input_f: 20,
        sub_f: 0,
        actor: 'requiem',
        action_id: 'req_ult2',
        purpose: 'action',
        target_pos: { x: 5, y: 2 },
        depends_on: [],
        tier: 'core',
      },
      {
        id: 'cmd_req_ult3',
        input_f: 90,
        sub_f: 0,
        actor: 'requiem',
        action_id: 'req_ult3',
        purpose: 'action',
        target_pos: { x: 5, y: 2 },
        depends_on: [],
        tier: 'core',
      },
    ];

    const sim = buildTimeline(dataset, 'yakuzo_sample');

    // 24F (20+4): 【氷結の残り火】力場が展開され、レクイエムの与ダメUP乗区に +20% が適用（ファルルには非適用）
    const st30 = getStateAt(sim, 30);
    expect(st30.fields.some((f) => f.fieldId === 'req_frozen_embers')).toBe(true);
    const bdReqField = evaluateDamageBreakdown(
      st30,
      dataset.rules,
      dataset,
      'requiem',
      'req_ult4',
      'boss_yakuzo'
    );
    const embersReq = bdReqField.buckets
      .find((b) => b.bucketId === 'dmg_up')
      ?.entries.find((e) => e.modifierId === 'req_ult2_embers_dmg_up');
    expect(embersReq?.status).toBe('active');
    expect(embersReq?.rawValue).toBeCloseTo(0.2, 6);

    const bdFalField = evaluateDamageBreakdown(
      st30,
      dataset.rules,
      dataset,
      'falulu',
      'fal_ecb',
      'boss_yakuzo',
      { seq: 1 }
    );
    const embersFal = bdFalField.buckets
      .find((b) => b.bucketId === 'dmg_up')
      ?.entries.find((e) => e.modifierId === 'req_ult2_embers_dmg_up');
    expect(embersFal?.status).toBe('inactive_condition');

    // 94F (90+4): req_ult3 が boss_yakuzo (90F で 4コア露出) のコアを 4 -> 3 へ削り、3枷【涙火】被ダメ+30% (225F) を付与
    const st95 = getStateAt(sim, 95);
    expect(st95.enemies.boss_yakuzo?.currentCores).toBe(3);
    expect(st95.enemies.boss_yakuzo?.marks.tearfire_mark?.stacks).toBe(1);
    const bdTearfire = evaluateDamageBreakdown(
      st95,
      dataset.rules,
      dataset,
      'requiem',
      'req_ult4',
      'boss_yakuzo'
    );
    const tearfireEntry = bdTearfire.buckets
      .find((b) => b.bucketId === 'dmg_taken_up')
      ?.entries.find((e) => e.modifierId === 'req_s3_tearfire_vuln');
    expect(tearfireEntry?.status).toBe('active');
    expect(tearfireEntry?.rawValue).toBeCloseTo(0.3, 6);

    // 94 + 225 = 319F で【涙火】デバフおよびマークが期限切れになること
    const st319 = getStateAt(sim, 319);
    expect(st319.enemies.boss_yakuzo?.marks.tearfire_mark).toBeUndefined();
    expect(
      st319.enemies.boss_yakuzo?.debuffs.some((d) => d.modifier.id === 'req_s3_tearfire_vuln')
    ).toBe(false);

    // 2枷以下では【涙火】ステップがスキップされること
    const datasetS2 = structuredClone(dataset);
    const reqEntry = datasetS2.rosters.sample_roster.entries.find(
      (e) => e.convict_id === 'requiem'
    );
    if (reqEntry) reqEntry.shackle = 2;
    const simS2 = buildTimeline(datasetS2, 'yakuzo_sample');
    const st95S2 = getStateAt(simS2, 95);
    expect(st95S2.enemies.boss_yakuzo?.currentCores).toBe(3);
    expect(st95S2.enemies.boss_yakuzo?.marks.tearfire_mark).toBeUndefined();
    expect(
      st95S2.enemies.boss_yakuzo?.debuffs.some((d) => d.modifier.id === 'req_s3_tearfire_vuln')
    ).toBe(false);
  });
});
