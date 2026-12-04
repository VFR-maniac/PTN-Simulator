// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { describe, expect, it } from 'vitest';
import {
  buildDamageLedger,
  buildTimeline,
  collectEquippedCrimebrandSlotStats,
  evaluateDamageBreakdown,
  getStateAt,
  interpolateBaseStat,
  OVERFLOW_STAT_BONUS_TABLE,
  resolveConvictEffectiveBaseStats,
  summarizeEnemyDamageAt,
} from '../../src/engine/index.ts';
import {
  DAMAGE_DISPLAY_STORAGE_KEY,
  formatEstimatedDamage,
  loadDamageDisplayMode,
  normalizeDamageDisplayMode,
  saveDamageDisplayMode,
  toggleDamageDisplayMode,
  type StorageLike,
} from '../../src/ui/view_helpers.ts';
import { loadClonedSampleDataset } from './fixtures.ts';

describe('Base stat growth interpolation & Convict Overflow green-value separation (stats.ts)', () => {
  it('guarantees exact Lv1 / Lv90 boundaries and monotonic growth across Lv1 -> 70 -> 80 -> 90 for all 6 convicts', () => {
    const dataset = loadClonedSampleDataset();
    const convictIds = ['requiem', 'falulu', 'jichuan', 'lichen', 'celine', 'yao'] as const;

    for (const id of convictIds) {
      const convict = dataset.convicts[id];
      expect(convict?.base_stats).toBeDefined();
      const { lv1, lv90 } = convict!.base_stats!;

      // 境界厳密一致（Lv<=1 -> lv1、Lv>=90 -> lv90）
      expect(interpolateBaseStat(lv1.atk, lv90.atk, 0)).toBe(lv1.atk);
      expect(interpolateBaseStat(lv1.atk, lv90.atk, 1)).toBe(lv1.atk);
      expect(interpolateBaseStat(lv1.atk, lv90.atk, 90)).toBe(lv90.atk);
      expect(interpolateBaseStat(lv1.atk, lv90.atk, 95)).toBe(lv90.atk);

      expect(interpolateBaseStat(lv1.hp, lv90.hp, 1)).toBe(lv1.hp);
      expect(interpolateBaseStat(lv1.hp, lv90.hp, 90)).toBe(lv90.hp);

      // Lv1 -> Lv70 -> Lv80 -> Lv90 の単調増加
      const atk1 = interpolateBaseStat(lv1.atk, lv90.atk, 1);
      const atk70 = interpolateBaseStat(lv1.atk, lv90.atk, 70);
      const atk80 = interpolateBaseStat(lv1.atk, lv90.atk, 80);
      const atk90 = interpolateBaseStat(lv1.atk, lv90.atk, 90);
      expect(atk1).toBeLessThan(atk70);
      expect(atk70).toBeLessThan(atk80);
      expect(atk80).toBeLessThan(atk90);

      // 全 Lv 1..90 の単調非減少性
      let prev = atk1;
      for (let lv = 2; lv <= 90; lv += 1) {
        const cur = interpolateBaseStat(lv1.atk, lv90.atk, lv);
        expect(cur).toBeGreaterThanOrEqual(prev);
        prev = cur;
      }
    }
  });

  it('strictly separates white baseAtk from Key of Eye green overflowBonusPct (0/+3%/+6%/+10%) and locks overflow below Lv90', () => {
    const dataset = loadClonedSampleDataset();
    const requiem = dataset.convicts.requiem!;
    const baseEntry = dataset.rosters.sample_roster!.entries.find(
      (e) => e.convict_id === 'requiem'
    )!;

    expect(OVERFLOW_STAT_BONUS_TABLE).toEqual([0, 0.03, 0.06, 0.1]);

    // 眼目の鍵 0 / 1 / 2 / 3（Lv90）: 白値 base.atk は一切変わらず 743 のまま、緑値 overflowBonusPct のみ変化
    const expectedPcts = [0, 0.03, 0.06, 0.1] as const;
    for (const ovLv of [0, 1, 2, 3] as const) {
      const res = resolveConvictEffectiveBaseStats(requiem, {
        ...baseEntry,
        level: 90,
        overflow_level: ovLv,
      });
      expect(res).not.toBeNull();
      expect(res!.rawLevel.atk).toBe(743);
      expect(res!.base.atk).toBe(743); // 白値へ充溢は絶対に混入しない
      expect(res!.overflowLevel).toBe(ovLv);
      expect(res!.overflowBonusPct).toBeCloseTo(expectedPcts[ovLv], 6);
    }

    // Lv < 90（例: Lv80）時は overflow_level: 3 が設定されていても強制 0
    const resLv80 = resolveConvictEffectiveBaseStats(requiem, {
      ...baseEntry,
      level: 80,
      overflow_level: 3,
    });
    expect(resLv80).not.toBeNull();
    expect(resLv80!.requestedOverflowLevel).toBe(3);
    expect(resLv80!.overflowLevel).toBe(0);
    expect(resLv80!.overflowBonusPct).toBe(0);
    expect(resLv80!.overflowBonusAtk).toBe(0);

    // 服従度 ATK（+38）および再構築深化 ATK（+40）は純粋白値へ加算され、充溢は依然として緑値側
    const resWithWhiteBonuses = resolveConvictEffectiveBaseStats(requiem, {
      ...baseEntry,
      level: 90,
      overflow_level: 3,
      compliance_atk_bonus: 38,
      reforge_atk_bonus: 40,
    });
    expect(resWithWhiteBonuses!.rawLevel.atk).toBe(743);
    expect(resWithWhiteBonuses!.base.atk).toBe(743 + 38 + 40); // 821（白値のみ）
    expect(resWithWhiteBonuses!.overflowBonusPct).toBeCloseTo(0.1, 6);
    expect(resWithWhiteBonuses!.overflowBonusAtk).toBe(Math.round(821 * 0.1));

    // base_stats 未定義のコンビクトでは null を返す
    const noStatsConvict = { ...requiem, base_stats: undefined };
    expect(resolveConvictEffectiveBaseStats(noStatsConvict, baseEntry)).toBeNull();
  });
});

describe('Estimated real damage, zero double-counting, green dilution, defense floor & slot_stats (breakdown.ts)', () => {
  it('proves zero double-counting of atk_pct: enemyDef=0, atkFlat=0, overflow=0, no slot_stats => estimatedDamage === baseAtk * effectiveMultiplier', () => {
    const dataset = loadClonedSampleDataset();
    const sim = buildTimeline(dataset, 'yakuzo_sample');
    const state96 = getStateAt(sim, 96, 0, { maxPriority: 20 });

    // 霽川天道陣 (+40%) + シーリン 3枷 (+30%) 相当の ATK% バフを積んだ状態で検証
    const bd = evaluateDamageBreakdown(
      state96,
      dataset.rules,
      dataset,
      'requiem',
      'req_ult4',
      'boss_yakuzo',
      {
        enemyDefOverride: 0,
        enemyMdfOverride: 0,
        includeCrimebrandSlotStats: false,
        extraModifiers: [
          {
            sourceUnitId: 'jichuan',
            sourceType: 'field',
            modifier: {
              id: 'test_jichuan_atk40',
              label: '天道陣 ATK+40%',
              scope: 'team',
              bucket: 'atk_pct',
              value: 0.4,
            },
          },
          {
            sourceUnitId: 'celine',
            sourceType: 'convict',
            modifier: {
              id: 'test_celine_s3_atk30',
              label: 'シーリン3枷 ATK+30%',
              scope: 'team',
              bucket: 'atk_pct',
              value: 0.3,
            },
          },
        ],
      }
    );

    expect(bd.statContext).not.toBeNull();
    expect(bd.statContext!.baseAtk).toBe(743);
    expect(bd.statContext!.atkPctUp).toBeCloseTo(0.7, 6);
    expect(bd.statContext!.finalAtk).toBeCloseTo(743 * 1.7, 3);
    expect(bd.statContext!.finalDef).toBe(0);
    expect(bd.estimatedDamage).not.toBeNull();

    // 二重計上ゼロ証明: estimatedDamage === baseAtk * totalEffectiveMultiplier（丸め誤差 0.05 以内）
    const expected = bd.statContext!.baseAtk * bd.totalEffectiveMultiplier;
    expect(bd.estimatedDamage!).toBeCloseTo(expected, 1);
  });

  it('proves additive dilution of Key of Eye (+10% green ATK%): +100% existing ATK% yields +5.0% real gain (2.10 / 2.00 = 1.05), not +10%', () => {
    const dataset = loadClonedSampleDataset();
    const reqEntry = dataset.rosters.sample_roster!.entries.find(
      (e) => e.convict_id === 'requiem'
    )!;
    const sim0 = buildTimeline(dataset, 'yakuzo_sample');
    const st96_0 = getStateAt(sim0, 96, 0, { maxPriority: 20 });

    const buff100 = [
      {
        sourceUnitId: 'jichuan',
        sourceType: 'field' as const,
        modifier: {
          id: 'test_existing_atk100',
          label: '既存ATK+100%',
          scope: 'team' as const,
          bucket: 'atk_pct',
          value: 1.0,
        },
      },
    ];

    const bdOv0 = evaluateDamageBreakdown(
      st96_0,
      dataset.rules,
      dataset,
      'requiem',
      'req_ult4',
      'boss_yakuzo',
      {
        enemyDefOverride: 0,
        enemyMdfOverride: 0,
        includeCrimebrandSlotStats: false,
        extraModifiers: buff100,
      }
    );

    reqEntry.overflow_level = 3; // 眼目の鍵 3 (+10% 緑値)
    const sim3 = buildTimeline(dataset, 'yakuzo_sample');
    const st96_3 = getStateAt(sim3, 96, 0, { maxPriority: 20 });

    const bdOv3 = evaluateDamageBreakdown(
      st96_3,
      dataset.rules,
      dataset,
      'requiem',
      'req_ult4',
      'boss_yakuzo',
      {
        enemyDefOverride: 0,
        enemyMdfOverride: 0,
        includeCrimebrandSlotStats: false,
        extraModifiers: buff100,
      }
    );

    // 白値 baseAtk は不変、緑値 atkPctUp が 1.00 -> 1.10 に加算希釈
    expect(bdOv0.statContext!.baseAtk).toBe(743);
    expect(bdOv3.statContext!.baseAtk).toBe(743);
    expect(bdOv0.statContext!.atkPctUp).toBeCloseTo(1.0, 6);
    expect(bdOv3.statContext!.atkPctUp).toBeCloseTo(1.1, 6);

    // 防御 0 での実ダメージ伸び率が厳密に 2.10 / 2.00 = 1.05 (+5.0%) であること
    const ratio = bdOv3.estimatedDamage! / bdOv0.estimatedDamage!;
    expect(ratio).toBeCloseTo(1.05, 4);

    // atk_pct バケット内の充溢エントリの実効伸び率（effectiveGainPct）も +5.0%
    const atkBucket = bdOv3.buckets.find((b) => b.bucketId === 'atk_pct');
    const ovEntry = atkBucket?.entries.find((e) => e.modifierId === '__convict_overflow_atk__');
    expect(ovEntry?.status).toBe('active');
    expect(ovEntry?.rawValue).toBeCloseTo(0.1, 6);
    expect(ovEntry?.effectiveGainPct).toBeCloseTo(5.0, 2);
  });

  it('demonstrates high-DEF leverage when unbuffed (~50% MDF): +10% overflow increases real damage by ~+20%', () => {
    const dataset = loadClonedSampleDataset();
    const reqEntry = dataset.rosters.sample_roster!.entries.find(
      (e) => e.convict_id === 'requiem'
    )!;
    // 92F 時点（凍結マーク無し・外部 ATK% 0%）で検証し、MDF を白値 ATK 743 のちょうど 50% (371.5) に設定
    const sim0 = buildTimeline(dataset, 'yakuzo_sample');
    const st92_0 = getStateAt(sim0, 92, 0, { maxPriority: 20 });
    const halfMdf = 743 * 0.5;

    const bd0 = evaluateDamageBreakdown(
      st92_0,
      dataset.rules,
      dataset,
      'requiem',
      'req_ult4',
      'boss_yakuzo',
      {
        enemyMdfOverride: halfMdf,
        includeCrimebrandSlotStats: false,
      }
    );

    reqEntry.overflow_level = 3; // +10% 緑値
    const sim3 = buildTimeline(dataset, 'yakuzo_sample');
    const st92_3 = getStateAt(sim3, 92, 0, { maxPriority: 20 });

    const bd3 = evaluateDamageBreakdown(
      st92_3,
      dataset.rules,
      dataset,
      'requiem',
      'req_ult4',
      'boss_yakuzo',
      {
        enemyMdfOverride: halfMdf,
        includeCrimebrandSlotStats: false,
      }
    );

    // (743 * 1.10 - 371.5) / (743 - 371.5) = 1.20 (+20.0%)
    const ratio = bd3.estimatedDamage! / bd0.estimatedDamage!;
    expect(ratio).toBeCloseTo(1.2, 3);
    expect(ratio).toBeGreaterThan(1.18);
  });

  it('enforces the 5% minimum guarantee floor when enemy defense >= finalAtk', () => {
    const dataset = loadClonedSampleDataset();
    const sim = buildTimeline(dataset, 'yakuzo_sample');
    const st92 = getStateAt(sim, 92, 0, { maxPriority: 20 });

    const bd = evaluateDamageBreakdown(
      st92,
      dataset.rules,
      dataset,
      'requiem',
      'req_ult4',
      'boss_yakuzo',
      {
        enemyMdfOverride: 1500, // finalAtk 743 を大幅に超過
        includeCrimebrandSlotStats: false,
      }
    );

    expect(bd.statContext).not.toBeNull();
    expect(bd.statContext!.isMinimumGuaranteed).toBe(true);
    expect(bd.statContext!.effectiveAttackTerm).toBeCloseTo(bd.statContext!.finalAtk * 0.05, 3);
    expect(bd.estimatedDamage!).toBeGreaterThan(0);
  });

  it('applies freeze_mark MDF -2%/stack (max -10% at 5 stacks) ONLY to magic damage and never to physical or true damage', () => {
    const dataset = loadClonedSampleDataset();
    const sim = buildTimeline(dataset, 'yakuzo_sample');
    const st96 = getStateAt(sim, 96, 0, { maxPriority: 20 });

    // 敵の freeze_mark を 5 層（最大）へ設定
    const bossSnap = st96.enemies.boss_yakuzo!;
    bossSnap.marks.freeze_mark = {
      tag: 'freeze_mark',
      stacks: 5,
      maxStacks: 5,
      sourceUnitId: 'falulu',
      appliedAtF: 92,
      expiresAtF: 192,
      remainingF: 100,
    };

    const bdMagic = evaluateDamageBreakdown(
      st96,
      dataset.rules,
      dataset,
      'requiem',
      'req_ult4',
      'boss_yakuzo',
      {
        defenseKindOverride: 'magic',
        enemyMdfOverride: 600,
        includeCrimebrandSlotStats: false,
      }
    );
    expect(bdMagic.statContext!.freezeMdfDownPct).toBeCloseTo(0.1, 6);
    expect(bdMagic.statContext!.defDownPct).toBeCloseTo(0.1, 6);
    expect(bdMagic.statContext!.finalDef).toBeCloseTo(540, 4); // 600 * (1 - 0.10) = 540

    // 物理ダメージには凍結 MDF 減算を誤適用しない
    const bdPhys = evaluateDamageBreakdown(
      st96,
      dataset.rules,
      dataset,
      'requiem',
      'req_ult4',
      'boss_yakuzo',
      {
        defenseKindOverride: 'physical',
        enemyDefOverride: 600,
        includeCrimebrandSlotStats: false,
      }
    );
    expect(bdPhys.statContext!.freezeMdfDownPct).toBe(0);
    expect(bdPhys.statContext!.defDownPct).toBe(0);
    expect(bdPhys.statContext!.finalDef).toBeCloseTo(600, 4);

    // 防御無視（true）は finalDef === 0 かつ freezeMdfDownPct === 0
    const bdTrue = evaluateDamageBreakdown(
      st96,
      dataset.rules,
      dataset,
      'requiem',
      'req_ult4',
      'boss_yakuzo',
      {
        defenseKindOverride: 'true',
        enemyMdfOverride: 600,
        includeCrimebrandSlotStats: false,
      }
    );
    expect(bdTrue.statContext!.freezeMdfDownPct).toBe(0);
    expect(bdTrue.statContext!.enemyBaseDef).toBe(0);
    expect(bdTrue.statContext!.finalDef).toBe(0);
  });

  it('aggregates crimebrand slot_stats when includeCrimebrandSlotStats=true while preserving exact legacy multiplier by default', () => {
    const dataset = loadClonedSampleDataset();
    const reqEntry = dataset.rosters.sample_roster!.entries.find(
      (e) => e.convict_id === 'requiem'
    )!;
    // embrace_of_the_dead: Slot I = atk_pct +6%, Slot III = dmg_up +10% 等を持つ 3枠刻印
    reqEntry.crimebrands = ['embrace_of_the_dead'];

    const slotSummary = collectEquippedCrimebrandSlotStats(reqEntry, dataset.crimebrands);
    expect(slotSummary.totals.atk_pct).toBeGreaterThan(0);

    const sim = buildTimeline(dataset, 'yakuzo_sample');
    const st96 = getStateAt(sim, 96, 0, { maxPriority: 20 });

    // 既定呼び出し（includeCrimebrandSlotStats 省略 = false）: 従来倍率完全一致
    const bdDefault = evaluateDamageBreakdown(
      st96,
      dataset.rules,
      dataset,
      'requiem',
      'req_ult4',
      'boss_yakuzo'
    );
    expect(bdDefault.statContext!.slotStatsApplied).toBe(false);
    expect(bdDefault.totalEffectiveMultiplier).toBeCloseTo(38.55375 * 1.4, 5);

    // slot_stats 合算有効時: ATK%・与ダメ% が反映され実ダメージ・倍率ともに上昇する
    const bdWithSlots = evaluateDamageBreakdown(
      st96,
      dataset.rules,
      dataset,
      'requiem',
      'req_ult4',
      'boss_yakuzo',
      { includeCrimebrandSlotStats: true }
    );
    expect(bdWithSlots.statContext!.slotStatsApplied).toBe(true);
    expect(bdWithSlots.statContext!.atkPctUp).toBeGreaterThan(bdDefault.statContext!.atkPctUp);
    expect(bdWithSlots.estimatedDamage!).toBeGreaterThan(bdDefault.estimatedDamage!);
    expect(bdWithSlots.statContext!.slotStatsBreakdown.some((s) => s.applied)).toBe(true);
  });

  it('populates estimatedDamage sums in DamageLedger & summarizeEnemyDamageAt and persists DamageDisplayMode safely', () => {
    const dataset = loadClonedSampleDataset();
    const sim = buildTimeline(dataset, 'yakuzo_sample');
    const ledger = buildDamageLedger(sim, dataset.rules, dataset, 'ja', {
      includeCrimebrandSlotStats: true,
    });
    expect(ledger.hits.length).toBeGreaterThan(0);
    expect(ledger.hits.every((h) => h.estimatedDamage !== null && h.estimatedDamage > 0)).toBe(true);

    const summary = summarizeEnemyDamageAt(ledger, 101, 0);
    expect(summary.totalEstimatedDamage).not.toBeNull();
    expect(summary.totalEstimatedDamage!).toBeGreaterThan(0);
    const bossSum = summary.byEnemy.boss_yakuzo!;
    expect(bossSum.estimatedDamage).not.toBeNull();
    expect(bossSum.byCaster.every((c) => c.estimatedDamage !== null)).toBe(true);

    // DamageDisplayMode 永続化・正規化・整形ヘルパ検証
    const store = new Map<string, string>();
    const mockStorage: StorageLike = {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => {
        store.set(k, v);
      },
    };
    expect(loadDamageDisplayMode(mockStorage)).toBe('multiplier');
    expect(toggleDamageDisplayMode('multiplier')).toBe('estimated_damage');
    expect(toggleDamageDisplayMode('estimated_damage')).toBe('multiplier');
    expect(normalizeDamageDisplayMode('garbage')).toBe('multiplier');
    expect(saveDamageDisplayMode('estimated_damage', mockStorage)).toBe(true);
    expect(store.get(DAMAGE_DISPLAY_STORAGE_KEY)).toBe('estimated_damage');
    expect(loadDamageDisplayMode(mockStorage)).toBe('estimated_damage');
    expect(formatEstimatedDamage(142850)).toBe('142,850');
    expect(formatEstimatedDamage(142850, true)).toBe('142.9k');
  });
});
