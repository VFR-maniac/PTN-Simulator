// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { describe, expect, it } from 'vitest';
import { loadBundledDataset } from '../../src/data/loader.ts';
import {
  buildDamageLedger,
  buildTimeline,
  evaluateDamageBreakdown,
  getStateAt,
  lintTimeline,
  resolveComplianceBonus,
} from '../../src/engine/index.ts';
import { validateDatasetIntegrity } from '../../src/safety/safety_guard.ts';
import {
  ConvictSchema,
  formatConvictCode,
  getConvictComplianceMaxPct,
  usesResource,
  usesStandardEnergy,
} from '../../src/schema/index.ts';
import { canMoveUnitToTile, moveUnitOnBoard } from '../../src/ui/chart_editor.ts';
import { loadDatasetWithLegacyFixtures } from '../fixtures/legacy_dataset.ts';

const EXISTING_S_CONVICT_IDS = ['requiem', 'falulu', 'jichuan', 'lichen', 'celine', 'yao', 'll', 'jelena', 'margaret', 'bianca', 'owo'] as const;
const STARTER_9_CONVICT_IDS = [
  'hella',
  'hecate',
  'emp',
  'che',
  'demolia',
  'kk',
  'ariel',
  'ninety_nine',
  'countess_chelsea',
] as const;
const GENERAL_B_CONVICT_IDS = ['labyrinth'] as const;
const EXPECTED_CONVICT_IDS = [
  ...EXISTING_S_CONVICT_IDS,
  ...STARTER_9_CONVICT_IDS,
  ...GENERAL_B_CONVICT_IDS,
] as const;

describe('Convicts catalog (21 units), starter6 sample, 4x5 Yakuzo overlap, and public presets', () => {
  it('validates all 21 bundled convicts through ConvictSchema and safety_guard with consistent base_stats, rarity growth, and 2-axis resources', () => {
    const loaded = loadBundledDataset();
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) {
      throw new Error(`Bundled dataset failed: ${JSON.stringify(loaded.issues)}`);
    }

    const { data } = loaded;
    const convictIds = Object.keys(data.convicts);
    expect(convictIds).toHaveLength(21);
    expect(new Set(convictIds).size).toBe(21);

    for (const id of EXPECTED_CONVICT_IDS) {
      const convict = data.convicts[id];
      expect(convict).toBeDefined();
      const reParsed = ConvictSchema.safeParse(convict);
      expect(reParsed.success).toBe(true);

      // base_stats の Lv1/Lv90 成長率整合（S級 ~4.30x / A級 ~4.14x / B級 ~3.83〜4.00x）および攻速・ブロック検証
      expect(convict.base_stats).toBeDefined();
      const bs = convict.base_stats!;
      expect(bs.attack_speed).toBeGreaterThan(0);
      expect(bs.block).toBeGreaterThanOrEqual(1);
      const [minRatio, maxRatio] =
        convict.rarity === 'S'
          ? [4.2, 4.4]
          : convict.rarity === 'A'
            ? [4.05, 4.25]
            : [3.8, 4.1];
      for (const statKey of ['hp', 'atk', 'def', 'mdf'] as const) {
        const v1 = bs.lv1[statKey];
        const v90 = bs.lv90[statKey];
        expect(v1).toBeGreaterThan(0);
        expect(v90).toBeGreaterThan(v1);
        const ratio = v90 / v1;
        expect(ratio).toBeGreaterThan(minRatio);
        expect(ratio).toBeLessThan(maxRatio);
      }

      // frame_accuracy メタ区分と識別コード
      expect(['measured_gl', 'measured_cn', 'provisional']).toContain(convict.frame_accuracy);
      expect(formatConvictCode(convict.code).length).toBeGreaterThan(0);
      expect(convict.actions.length).toBeGreaterThanOrEqual(2);
    }

    // 新規スターター 9 体の公式コード・レアリティ・特化・通常エネルギー系整合検証
    expect(formatConvictCode(data.convicts.hella.code)).toBe('MBCC-S-098');
    expect(data.convicts.hella.rarity).toBe('B');
    expect(data.convicts.hella.tendency).toBe('fury');

    expect(formatConvictCode(data.convicts.hecate.code)).toBe('MBCC-S-019');
    expect(data.convicts.hecate.rarity).toBe('A');
    expect(data.convicts.hecate.tendency).toBe('arcane');

    expect(formatConvictCode(data.convicts.emp.code)).toBe('MBCC-S-107');
    expect(data.convicts.emp.rarity).toBe('B');
    expect(data.convicts.emp.tendency).toBe('reticle');

    expect(formatConvictCode(data.convicts.che.code)).toBe('MBCC-S-270');
    expect(data.convicts.che.rarity).toBe('B');
    expect(data.convicts.che.tendency).toBe('fury');

    expect(formatConvictCode(data.convicts.demolia.code)).toBe('MBCC-S-117');
    expect(data.convicts.demolia.rarity).toBe('B');
    expect(data.convicts.demolia.tendency).toBe('endura');
    expect(data.convicts.demolia.base_stats?.block).toBe(2);

    expect(formatConvictCode(data.convicts.kk.code)).toBe('MBCC-S-217');
    expect(data.convicts.kk.rarity).toBe('B');
    expect(data.convicts.kk.tendency).toBe('endura');
    expect(data.convicts.kk.base_stats?.block).toBe(2);

    expect(formatConvictCode(data.convicts.ariel.code)).toBe('MBCC-S-193');
    expect(data.convicts.ariel.rarity).toBe('A');
    expect(data.convicts.ariel.tendency).toBe('catalyst');

    expect(formatConvictCode(data.convicts.ninety_nine.code)).toBe('MBCC-S-099');
    expect(data.convicts.ninety_nine.rarity).toBe('A');
    expect(data.convicts.ninety_nine.tendency).toBe('fury');

    expect(formatConvictCode(data.convicts.countess_chelsea.code)).toBe('MBCC-S-148');
    expect(data.convicts.countess_chelsea.rarity).toBe('A');
    expect(data.convicts.countess_chelsea.tendency).toBe('endura');

    for (const starterId of STARTER_9_CONVICT_IDS) {
      expect(data.convicts[starterId].ult_resource).toBe('energy');
      expect(usesStandardEnergy(data.convicts[starterId])).toBe(true);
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
    expect(formatConvictCode(data.convicts.ll.code)).toBe('MBCC-S-112');
    expect(data.convicts.ll.tendency).toBe('catalyst');
    expect(data.convicts.ll.max_charges).toBe(2);
    expect(data.convicts.ll.opening_summon_guard?.cancel_until_f).toBe(10);
    expect(data.convicts.ll.base_stats?.lv1).toEqual({ hp: 1056, atk: 125, def: 51, mdf: 56 });
    expect(data.convicts.ll.base_stats?.lv90).toEqual({ hp: 4540, atk: 536, def: 218, mdf: 240 });

    // ラビリンス（B 級アンブラ・攻撃回復型・2 チャージ・4 枷 -3・コア破壊リチャージ）検証
    expect(formatConvictCode(data.convicts.labyrinth.code)).toBe('MBCC-S-163');
    expect(data.convicts.labyrinth.rarity).toBe('B');
    expect(data.convicts.labyrinth.tendency).toBe('umbra');
    expect(data.convicts.labyrinth.passive_energy_regen_per_sec).toBe(0);
    expect(data.convicts.labyrinth.energy_gain_on_normal_attack).toBe(1);
    expect(data.convicts.labyrinth.max_energy).toBe(20);
    expect(data.convicts.labyrinth.max_charges).toBe(2);
    expect(data.convicts.labyrinth.core_break_energy_refund?.mode).toBe('full_charge');
    expect(data.convicts.labyrinth.base_stats?.lv1).toEqual({ hp: 1094, atk: 136, def: 78, mdf: 76 });
    expect(data.convicts.labyrinth.base_stats?.lv90).toEqual({ hp: 4375, atk: 543, def: 311, mdf: 303 });
    expect(data.convicts.labyrinth.base_stats?.attack_speed).toBe(0.86);
    expect(data.convicts.labyrinth.base_stats?.block).toBe(1);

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

    // 霽川のエネルギー回復速度アップ＆専属【活性化-人印】返還定義・pending_verifications 整合検証
    const jichuanRegenIds = (data.convicts.jichuan.energy_recovery_bonuses ?? []).map((b) => b.id);
    expect(jichuanRegenIds).toEqual(
      expect.arrayContaining([
        'jichuan_deepen_regen',
        'jichuan_s2_regen',
        'jichuan_p2_human_regen',
        'jichuan_human_array_base',
      ])
    );
    expect(data.convicts.jichuan.ult_energy_refund?.retroactive_window_f).toBe(6);
    expect(data.convicts.jichuan.ult_energy_refund?.scale_by_ecb_level).toEqual([0.5, 0.75, 1.0]);
    expect(data.convicts.jichuan.ult_energy_refund?.eligible_resources).toEqual([
      'energy',
      'chief_energy',
    ]);
    expect(
      data.convicts.jichuan.pending_verifications?.some(
        (pv) =>
          pv.id === 'jichuan_ecb_retroactive_window' &&
          pv.status === 'assumed' &&
          pv.category === 'resource_or_trigger'
      )
    ).toBe(true);

    expect(data.convicts.falulu.actions.find((a) => a.id === 'fal_ult')?.energy_cost).toBe(24);
    const falEcbSpec = data.convicts.falulu.actions.find((a) => a.id === 'fal_ecb');
    expect(falEcbSpec?.energy_cost).toBe(24);
    expect(falEcbSpec?.cost_resource).toBe('energy');
    expect(falEcbSpec?.max_uses).toBeUndefined();

    expect(validateDatasetIntegrity(data)).toEqual([]);
  });

  it('verifies boss_yakuzo 4x5 (x=4..7, y=0..4) allow_ally_overlap and ally placement/move/swap over boss tiles', () => {
    const loaded = loadDatasetWithLegacyFixtures();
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
    const loaded = loadDatasetWithLegacyFixtures();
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
    // S5 レクイエム（開幕+18）が 30F で 20/20 EG 到達、35F/45F の能力付与2発で 90F に再満タン到達する実機収支で検証する
    const dataset = structuredClone(data);
    dataset.charts.yakuzo_sample.commands = [
      {
        id: 'cmd_req_ult2',
        input_f: 30,
        sub_f: 0,
        actor: 'requiem',
        action_id: 'req_ult2',
        purpose: 'action',
        target_pos: { x: 5, y: 2 },
        depends_on: [],
        tier: 'core',
      },
      {
        id: 'cmd_emp_1',
        input_f: 35,
        sub_f: 0,
        actor: 'chief',
        action_id: 'empower',
        purpose: 'action',
        target_unit: 'requiem',
        target_pos: { x: 3, y: 2 },
        depends_on: [],
        tier: 'core',
      },
      {
        id: 'cmd_emp_2',
        input_f: 45,
        sub_f: 0,
        actor: 'chief',
        action_id: 'empower',
        purpose: 'action',
        target_unit: 'requiem',
        target_pos: { x: 3, y: 2 },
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

    // 34F (30+4): 【氷結の残り火】力場が展開され、レクイエムの与ダメUP乗区に +20% が適用（ファルルには非適用）
    const st30 = getStateAt(sim, 40);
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

  it('verifies Hecate team Magic Penetration boosts ally estimatedDamage vs high MDF and Che 2-core break + stacked DMG Taken Up debuff', () => {
    const loaded = loadBundledDataset();
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) throw new Error('Expected valid dataset');

    // 1. ヘカテー P2『怪しき影』全体魔法貫通（magic_pen_pct）が高 MDF 敵に対する味方（レクイエム）の estimatedDamage を押し上げること
    const withHecate = structuredClone(loaded.data);
    withHecate.rosters.yakuzo_requiem6_roster.entries[5] = {
      convict_id: 'hecate',
      level: 90,
      shackle: 5,
      compliance: 100,
      ecb_level: 3,
      skills: [10, 10, 10, 10],
      reconstructions: [],
      crimebrands: [],
    };
    withHecate.charts.yakuzo_requiem6_sample.initial_positions.hecate = { x: 2, y: 2 };
    delete withHecate.charts.yakuzo_requiem6_sample.initial_positions.yao;
    withHecate.charts.yakuzo_requiem6_sample.commands =
      withHecate.charts.yakuzo_requiem6_sample.commands.filter((c) => c.actor !== 'yao');

    const withoutHecate = structuredClone(withHecate);
    withoutHecate.rosters.yakuzo_requiem6_roster.entries =
      withoutHecate.rosters.yakuzo_requiem6_roster.entries.filter((e) => e.convict_id !== 'hecate');
    delete withoutHecate.charts.yakuzo_requiem6_sample.initial_positions.hecate;

    const simWith = buildTimeline(withHecate, 'yakuzo_requiem6_sample');
    const simWithout = buildTimeline(withoutHecate, 'yakuzo_requiem6_sample');
    const stWith = getStateAt(simWith, 96, 0, { maxPriority: 20 });
    const stWithout = getStateAt(simWithout, 96, 0, { maxPriority: 20 });

    const bdWith = evaluateDamageBreakdown(
      stWith,
      withHecate.rules,
      withHecate,
      'requiem',
      'req_ult4',
      'boss_yakuzo',
      { enemyMdfOverride: 600 }
    );
    const bdWithout = evaluateDamageBreakdown(
      stWithout,
      withoutHecate.rules,
      withoutHecate,
      'requiem',
      'req_ult4',
      'boss_yakuzo',
      { enemyMdfOverride: 600 }
    );

    const penBucket = bdWith.buckets.find((b) => b.bucketId === 'magic_pen_pct');
    const hecatePenEntry = penBucket?.entries.find((e) => e.modifierId === 'hecate_p2_magic_pen');
    expect(hecatePenEntry?.status).toBe('active');
    expect(hecatePenEntry?.rawValue).toBeCloseTo(0.18, 6);
    expect(bdWith.statContext?.penetrationPct ?? 0).toBeCloseTo(0.18, 6);
    // 凍結マーク MDF-4% とヘカテー魔法貫通 18% が乗算適用され、ヘカテー無し比で finalDef が 18% 低下すること
    const defWithout = bdWithout.statContext?.finalDef ?? 600;
    expect(bdWith.statContext?.finalDef ?? 600).toBeCloseTo(defWithout * (1 - 0.18), 4);
    expect(bdWith.estimatedDamage!).toBeGreaterThan(bdWithout.estimatedDamage!);

    // 2. 澈の 2 コア破核 + 【追跡】マーク + P1 被ダメ UP スタックデバフがタイムライン＆evaluateDamageBreakdown へ反映されること
    const starterSim = buildTimeline(loaded.data, 'starter6_sample');
    expect(starterSim.rejectedCommands).toEqual([]);

    // 309F: 澈必殺着弾 (305F+4F) で boss_yakuzo (90F 4コア露出) が 4 -> 2 コア＆track_mark 付与
    const st309 = getStateAt(starterSim, 309, 0);
    expect(st309.enemies.boss_yakuzo?.currentCores).toBe(2);
    expect(st309.enemies.boss_yakuzo?.marks.track_mark?.stacks).toBe(1);

    // 316F: EMP (1コア) + ヘカテー (2コア) で 4 コアブレイク成立
    const st316 = getStateAt(starterSim, 316, 0);
    expect(st316.enemies.boss_yakuzo?.coreState).toBe('broken');

    // 335F: 澈の通常2回 (321F, 329F) により P1 被ダメ UP が 2 層スタックしてヘラ追撃へ乗る
    const st335 = getStateAt(starterSim, 335, 0, { maxPriority: 20 });
    const cheDebuff = st335.enemies.boss_yakuzo?.debuffs.find(
      (d) => d.modifier.id === 'che_p1_dmg_taken'
    );
    expect(cheDebuff?.stacks).toBe(2);

    const bdHella = evaluateDamageBreakdown(
      st335,
      loaded.data.rules,
      loaded.data,
      'hella',
      'hella_ult_bang',
      'boss_yakuzo'
    );
    const cheVulnEntry = bdHella.buckets
      .find((b) => b.bucketId === 'dmg_taken_up')
      ?.entries.find((e) => e.modifierId === 'che_p1_dmg_taken');
    expect(cheVulnEntry?.status).toBe('active');
    // starter6_roster の澈スキル Lv7 -> P1 = 3.7%/層 × 2層 = 7.4%
    expect(cheVulnEntry?.rawValue).toBeCloseTo(0.074, 6);
  });

  it('excludes legacy 2-unit presets from loadBundledDataset and runs all 3 public charts with zero errors and warnings', () => {
    const loaded = loadBundledDataset();
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) {
      throw new Error(`Bundled dataset failed: ${JSON.stringify(loaded.issues)}`);
    }

    const { data } = loaded;
    // 旧2名プリセットは公開バンドルから完全除外されていること
    expect(data.charts.yakuzo_sample).toBeUndefined();
    expect(data.rosters.sample_roster).toBeUndefined();

    // 公開チャート 3 種すべてが存在し、無エラー・警告ゼロでシミュレーション完走すること
    const publicChartIds = Object.keys(data.charts).sort();
    expect(publicChartIds).toEqual(['starter6_sample', 'waves_sample', 'yakuzo_requiem6_sample']);

    for (const chartId of publicChartIds) {
      const sim = buildTimeline(data, chartId);
      const diagnostics = lintTimeline(sim);
      expect(diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
      expect(diagnostics.filter((d) => d.severity === 'warning')).toEqual([]);

      const ledger = buildDamageLedger(sim, data.rules, data);
      expect(ledger.hits.length).toBeGreaterThan(0);
    }
  });

  it('locks calibrated Global specs for Requiem Ult 1 (8F measured_gl) and Falulu Lv10 (2400% ECB, P1 +7.2%x5=+36%, P2 +50% Freeze, S2/S5 ATK +5%)', () => {
    const loaded = loadDatasetWithLegacyFixtures();
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) throw new Error('Expected valid dataset');

    const { data } = loaded;
    const requiem = data.convicts.requiem;
    const falulu = data.convicts.falulu;

    // 1. Requiem: frame_accuracy = measured_gl, req_ult1 offset_f = 8 (measured), no 4F compatibility caveats
    expect(requiem.frame_accuracy).toBe('measured_gl');
    const reqUlt1 = requiem.actions.find((a) => a.id === 'req_ult1');
    expect(reqUlt1?.events[0]?.timing).toEqual({ mode: 'fixed', offset_f: 8 });
    expect(reqUlt1?.events[0]?.confidence).toBe('measured');
    const reqNotesJa = typeof requiem.frame_notes === 'object' ? requiem.frame_notes.ja : requiem.frame_notes ?? '';
    const reqNotesEn = typeof requiem.frame_notes === 'object' ? requiem.frame_notes.en : '';
    expect(reqNotesJa).not.toContain('offset_f は 4');
    expect(reqNotesEn).not.toContain('kept at 4');

    // Timeline verification: casting req_ult1 at 30F (20/20 EG) lands at 38F (30 + 8)
    const dsReq8 = structuredClone(data);
    dsReq8.charts.yakuzo_sample.commands = [
      {
        id: 'cmd_req_ult1_8f',
        input_f: 30,
        sub_f: 0,
        actor: 'requiem',
        action_id: 'req_ult1',
        purpose: 'action',
        depends_on: [],
        tier: 'core',
      },
    ];
    const simReq8 = buildTimeline(dsReq8, 'yakuzo_sample');
    const ult1DmgEv = simReq8.events.find(
      (ev) => ev.kind === 'effect_hit' && ev.commandId === 'cmd_req_ult1_8f' && ev.effect.type === 'dmg'
    );
    expect(ult1DmgEv?.abs_f).toBe(38);

    // 2. Falulu: fal_ecb 2400% (Lv1 1200% -> Lv10 2400%) across all 3 blasts
    const falEcb = falulu.actions.find((a) => a.id === 'fal_ecb');
    expect(falEcb?.events).toHaveLength(3);
    for (const step of falEcb?.events ?? []) {
      const dmg = step.effects.find((e) => e.type === 'dmg');
      expect(dmg?.type === 'dmg' ? dmg.mult : null).toBe(24.0);
      expect(dmg?.type === 'dmg' ? dmg.level_multipliers?.[0] : null).toBe(12.0);
      expect(dmg?.type === 'dmg' ? dmg.level_multipliers?.[9] : null).toBe(24.0);
    }

    // 3. Falulu P1 (+7.2%/Freeze stack up to 5 stacks = +36% Skill DMG Taken, active from S0, Lv1=+3.6%/stack),
    //    P2 (+50% Freeze Vuln on Freeze tags only, Lv1=+25%), and S2/S5 (ATK +5% each)
    const dsFal = structuredClone(data);
    dsFal.rosters.sample_roster.entries = dsFal.rosters.sample_roster.entries.map((entry) => ({
      ...entry,
      shackle: 0,
      ecb_level: 3,
      skills: [10, 10, 10, 10],
      crimebrands: [],
    }));
    // Cast 5 req_ult1s (each +1 freeze_mark) to verify 1 -> 5 stack scaling and 5-stack cap
    dsFal.charts.yakuzo_sample.commands = [
      { id: 'f1', input_f: 10, sub_f: 0, actor: 'requiem', action_id: 'req_ult1', purpose: 'action', depends_on: [], tier: 'core' },
      { id: 'f2', input_f: 20, sub_f: 0, actor: 'requiem', action_id: 'req_ult1', purpose: 'action', depends_on: [], tier: 'core' },
      { id: 'f3', input_f: 30, sub_f: 0, actor: 'requiem', action_id: 'req_ult1', purpose: 'action', depends_on: [], tier: 'core' },
      { id: 'f4', input_f: 40, sub_f: 0, actor: 'requiem', action_id: 'req_ult1', purpose: 'action', depends_on: [], tier: 'core' },
      { id: 'f5', input_f: 50, sub_f: 0, actor: 'requiem', action_id: 'req_ult1', purpose: 'action', depends_on: [], tier: 'core' },
      { id: 'f6', input_f: 60, sub_f: 0, actor: 'requiem', action_id: 'req_ult1', purpose: 'action', depends_on: [], tier: 'core' },
    ];
    const simFal = buildTimeline(dsFal, 'yakuzo_sample', 'ja', { skipResourceFizzle: true });

    // Before first freeze_mark (at 10F): P1 must be inactive_condition with condFailed (never formulaError)
    const bdBeforeFreeze = evaluateDamageBreakdown(
      getStateAt(simFal, 10),
      dsFal.rules,
      dsFal,
      'falulu',
      'fal_ecb',
      'boss_yakuzo',
      { seq: 1 }
    );
    const p1Before = bdBeforeFreeze.buckets
      .find((b) => b.bucketId === 'dmg_taken_up')
      ?.entries.find((e) => e.modifierId === 'fal_p1_sanctuary');
    expect(p1Before?.status).toBe('inactive_condition');
    expect(p1Before?.reason).toContain('freeze_mark');
    expect(p1Before?.reason).not.toContain('数式エラー');

    // At 18F (1 stack): P1 = +7.2%, P2 = +50% on Freeze skill (fal_ecb)
    const bd1Stack = evaluateDamageBreakdown(
      getStateAt(simFal, 18),
      dsFal.rules,
      dsFal,
      'falulu',
      'fal_ecb',
      'boss_yakuzo',
      { seq: 1 }
    );
    expect(bd1Stack.buckets.find((b) => b.bucketId === 'dmg_taken_up')?.effectiveValue).toBeCloseTo(1.072, 6);
    expect(bd1Stack.buckets.find((b) => b.bucketId === 'elemental_vuln')?.effectiveValue).toBeCloseTo(1.5, 6);
    // S0 Falulu: S2/S5 ATK inactive => atk_pct = 1.0
    expect(bd1Stack.buckets.find((b) => b.bucketId === 'atk_pct')?.effectiveValue).toBeCloseTo(1.0, 6);

    // At 68F (6 casts applied -> capped at 5 freeze_mark stacks): P1 = 5 * 7.2% = +36% (1.36)
    const bd5Stack = evaluateDamageBreakdown(
      getStateAt(simFal, 68),
      dsFal.rules,
      dsFal,
      'falulu',
      'fal_ecb',
      'boss_yakuzo',
      { seq: 1 }
    );
    expect(bd5Stack.buckets.find((b) => b.bucketId === 'dmg_taken_up')?.effectiveValue).toBeCloseTo(1.36, 6);
    expect(bd5Stack.buckets.find((b) => b.bucketId === 'elemental_vuln')?.effectiveValue).toBeCloseTo(1.5, 6);
    // Non-skill normal attack (fal_normal): P1 skill vuln & P2 freeze vuln both inactive
    const bdNormal = evaluateDamageBreakdown(
      getStateAt(simFal, 68),
      dsFal.rules,
      dsFal,
      'falulu',
      'fal_normal',
      'boss_yakuzo'
    );
    expect(bdNormal.buckets.find((b) => b.bucketId === 'dmg_taken_up')?.effectiveValue).toBeCloseTo(1.0, 6);
    expect(bdNormal.buckets.find((b) => b.bucketId === 'elemental_vuln')?.effectiveValue).toBeCloseTo(1.0, 6);

    // Burn skill (req_ult4) on frozen boss: P1 skill vuln (+36%) active, P2 freeze vuln inactive
    const bdBurn = evaluateDamageBreakdown(
      getStateAt(simFal, 68),
      dsFal.rules,
      dsFal,
      'requiem',
      'req_ult4',
      'boss_yakuzo'
    );
    expect(bdBurn.buckets.find((b) => b.bucketId === 'dmg_taken_up')?.effectiveValue).toBeCloseTo(1.36, 6);
    expect(bdBurn.buckets.find((b) => b.bucketId === 'elemental_vuln')?.effectiveValue).toBeCloseTo(1.0, 6);

    // S2 (+5%) and S5 (+5% => +10% total) ATK verification + Lv1 skill scaling (P1 +3.6%x5=+18%, P2 +25%, ECB 12.0)
    const dsS2 = structuredClone(dsFal);
    dsS2.rosters.sample_roster.entries[1]!.shackle = 2;
    const simS2 = buildTimeline(dsS2, 'yakuzo_sample', 'ja', { skipResourceFizzle: true });
    const bdS2 = evaluateDamageBreakdown(getStateAt(simS2, 68), dsS2.rules, dsS2, 'falulu', 'fal_ecb', 'boss_yakuzo', { seq: 1 });
    expect(bdS2.buckets.find((b) => b.bucketId === 'atk_pct')?.effectiveValue).toBeCloseTo(1.05, 6);

    const dsS5 = structuredClone(dsFal);
    dsS5.rosters.sample_roster.entries[1]!.shackle = 5;
    const simS5 = buildTimeline(dsS5, 'yakuzo_sample', 'ja', { skipResourceFizzle: true });
    const bdS5 = evaluateDamageBreakdown(getStateAt(simS5, 68), dsS5.rules, dsS5, 'falulu', 'fal_ecb', 'boss_yakuzo', { seq: 1 });
    expect(bdS5.buckets.find((b) => b.bucketId === 'atk_pct')?.effectiveValue).toBeCloseTo(1.10, 6);
    // 24.0 * 1.10 (S2+S5) * 1.50 (P2) * 1.36 (P1 5 stacks) = 53.856
    expect(bdS5.totalEffectiveMultiplier).toBeCloseTo(53.856, 5);

    const dsLv1 = structuredClone(dsFal);
    dsLv1.rosters.sample_roster.entries[1]!.skills = [1, 1, 1, 1];
    const simLv1 = buildTimeline(dsLv1, 'yakuzo_sample', 'ja', { skipResourceFizzle: true });
    const bdLv1 = evaluateDamageBreakdown(getStateAt(simLv1, 68), dsLv1.rules, dsLv1, 'falulu', 'fal_ecb', 'boss_yakuzo', { seq: 1 });
    expect(bdLv1.baseMultiplier).toBe(12.0);
    expect(bdLv1.buckets.find((b) => b.bucketId === 'dmg_taken_up')?.effectiveValue).toBeCloseTo(1.18, 6);
    expect(bdLv1.buckets.find((b) => b.bucketId === 'elemental_vuln')?.effectiveValue).toBeCloseTo(1.25, 6);
  });

  it('verifies compliance_max_pct, strictly ascending compliance_bonuses, and exact cumulative MAX stats across all 17 convicts and public rosters', () => {
    const loaded = loadBundledDataset();
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) throw new Error('Expected valid dataset');

    const expectedMaxTable: Record<
      string,
      { maxPct: number; hp: number; atk: number; def: number; mdf: number }
    > = {
      requiem: { maxPct: 100, hp: 0, atk: 40, def: 0, mdf: 0 },
      falulu: { maxPct: 100, hp: 0, atk: 38, def: 0, mdf: 0 },
      jichuan: { maxPct: 100, hp: 260, atk: 23, def: 0, mdf: 0 },
      lichen: { maxPct: 100, hp: 440, atk: 0, def: 0, mdf: 45 },
      celine: { maxPct: 100, hp: 254, atk: 20, def: 0, mdf: 0 },
      yao: { maxPct: 100, hp: 0, atk: 31, def: 0, mdf: 0 },
      ll: { maxPct: 100, hp: 211, atk: 12, def: 0, mdf: 0 },
      jelena: { maxPct: 100, hp: 214, atk: 13, def: 0, mdf: 0 },
      margaret: { maxPct: 100, hp: 203, atk: 14, def: 0, mdf: 0 },
      hella: { maxPct: 200, hp: 0, atk: 39, def: 12, mdf: 10 },
      hecate: { maxPct: 100, hp: 0, atk: 23, def: 0, mdf: 15 },
      emp: { maxPct: 100, hp: 0, atk: 30, def: 0, mdf: 0 },
      che: { maxPct: 100, hp: 0, atk: 20, def: 30, mdf: 0 },
      demolia: { maxPct: 100, hp: 405, atk: 0, def: 0, mdf: 35 },
      kk: { maxPct: 100, hp: 0, atk: 0, def: 30, mdf: 0 },
      ariel: { maxPct: 100, hp: 230, atk: 20, def: 0, mdf: 0 },
      ninety_nine: { maxPct: 100, hp: 320, atk: 23, def: 0, mdf: 0 },
      countess_chelsea: { maxPct: 100, hp: 275, atk: 0, def: 0, mdf: 35 },
      labyrinth: { maxPct: 100, hp: 0, atk: 25, def: 0, mdf: 0 },
    };

    expect(Object.keys(expectedMaxTable)).toHaveLength(19);

    for (const [id, exp] of Object.entries(expectedMaxTable)) {
      const convict = loaded.data.convicts[id];
      expect(convict).toBeDefined();
      expect(getConvictComplianceMaxPct(convict)).toBe(exp.maxPct);
      const steps = convict!.compliance_bonuses ?? [];
      expect(steps.length).toBeGreaterThanOrEqual(5);

      // 厳密昇順・正の整数・上限以下チェック
      let prevPct = 0;
      for (const step of steps) {
        expect(Number.isInteger(step.pct)).toBe(true);
        expect(step.pct).toBeGreaterThan(prevPct);
        expect(step.pct).toBeLessThanOrEqual(exp.maxPct);
        prevPct = step.pct;
      }

      // 省略時 MAX の累計 4 ステータス完全一致
      const maxBonus = resolveComplianceBonus(convict, undefined);
      expect(maxBonus.pct).toBe(exp.maxPct);
      expect(maxBonus.hp).toBe(exp.hp);
      expect(maxBonus.atk).toBe(exp.atk);
      expect(maxBonus.def).toBe(exp.def);
      expect(maxBonus.mdf).toBe(exp.mdf);
    }

    // ヘラの 50%〜100% 中間累計検証（ATK +25 / DEF +0 / MDF +0）
    const hellaMid = resolveComplianceBonus(loaded.data.convicts.hella, { compliance_pct: 100 });
    expect(hellaMid.atk).toBe(25);
    expect(hellaMid.def).toBe(0);
    expect(hellaMid.mdf).toBe(0);

    // 公開編成プリセットはすべて各キャラ MAX の compliance_pct を保持（ヘラのみ 200）
    for (const entry of loaded.data.rosters.yakuzo_requiem6_roster!.entries) {
      expect(entry.compliance_pct).toBe(100);
    }
    for (const entry of loaded.data.rosters.starter6_roster!.entries) {
      expect(entry.compliance_pct).toBe(entry.convict_id === 'hella' ? 200 : 100);
    }

    // ConvictSchema バリデーション：重複・降順・上限超過・非正の pct を厳格棄却すること
    const reqBase = loaded.data.convicts.requiem!;
    expect(
      ConvictSchema.safeParse({
        ...reqBase,
        compliance_bonuses: [
          { pct: 10, atk: 8 },
          { pct: 10, atk: 8 },
        ],
      }).success
    ).toBe(false);
    expect(
      ConvictSchema.safeParse({
        ...reqBase,
        compliance_bonuses: [
          { pct: 20, atk: 8 },
          { pct: 10, atk: 8 },
        ],
      }).success
    ).toBe(false);
    expect(
      ConvictSchema.safeParse({
        ...reqBase,
        compliance_max_pct: 100,
        compliance_bonuses: [{ pct: 125, atk: 4 }],
      }).success
    ).toBe(false);
    expect(
      ConvictSchema.safeParse({
        ...reqBase,
        compliance_bonuses: [{ pct: 0, atk: 8 }],
      }).success
    ).toBe(false);
  });
});
