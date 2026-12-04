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
import { ConvictSchema, formatConvictCode } from '../../src/schema/index.ts';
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
});
