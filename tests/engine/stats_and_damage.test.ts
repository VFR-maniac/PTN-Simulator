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
  resolveComplianceBonus,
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

    // 眼目の鍵 0 / 1 / 2 / 3（Lv90）: 白値 base.atk は 743 + 服従度100%(+40) = 783 で一定、緑値 overflowBonusPct のみ変化
    const expectedPcts = [0, 0.03, 0.06, 0.1] as const;
    for (const ovLv of [0, 1, 2, 3] as const) {
      const res = resolveConvictEffectiveBaseStats(requiem, {
        ...baseEntry,
        level: 90,
        overflow_level: ovLv,
      });
      expect(res).not.toBeNull();
      expect(res!.rawLevel.atk).toBe(743);
      expect(res!.complianceAtkBonus).toBe(40);
      expect(res!.base.atk).toBe(783); // 白値へ充溢は絶対に混入しない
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

  it('resolves convict-specific 4-stat compliance white bonuses, default MAX (including Hella 200%), 0% zeroing, and legacy compliance_atk fallback', () => {
    const dataset = loadClonedSampleDataset();
    const requiem = dataset.convicts.requiem!;
    const lichen = dataset.convicts.lichen!;
    const hella = dataset.convicts.hella!;
    const che = dataset.convicts.che!;

    // 1. 省略時は各コンビクトの MAX（通常 100%、ヘラ 200%）が適用される
    const hellaDefault = resolveComplianceBonus(hella, undefined);
    expect(hellaDefault.source).toBe('default_max');
    expect(hellaDefault.pct).toBe(200);
    expect(hellaDefault.atk).toBe(39);
    expect(hellaDefault.def).toBe(12);
    expect(hellaDefault.mdf).toBe(10);
    expect(hellaDefault.hp).toBe(0);

    const hellaStatsDefault = resolveConvictEffectiveBaseStats(hella, {
      convict_id: 'hella',
      level: 90,
      shackle: 0,
      ecb_level: 1,
      skills: [10, 10, 10, 10],
      reconstructions: [],
      crimebrands: [],
    });
    expect(hellaStatsDefault!.base).toEqual({
      hp: 5251,
      atk: 583 + 39,
      def: 483 + 12,
      mdf: 411 + 10,
    });

    // ヘラの段階別チェック（100% -> ATK+25, 125% -> ATK+29/DEF+4/MDF+3, 0% -> すべて 0）
    expect(resolveComplianceBonus(hella, { compliance_pct: 100 })).toMatchObject({
      pct: 100,
      hp: 0,
      atk: 25,
      def: 0,
      mdf: 0,
    });
    expect(resolveComplianceBonus(hella, { compliance_pct: 125 })).toMatchObject({
      pct: 125,
      hp: 0,
      atk: 29,
      def: 4,
      mdf: 3,
    });
    expect(resolveComplianceBonus(hella, { compliance_pct: 0 })).toMatchObject({
      pct: 0,
      hp: 0,
      atk: 0,
      def: 0,
      mdf: 0,
    });

    // 2. 4 ステータス加算（離塵 HP+440 / MDF+45 / ATK+0、澈 ATK+20 / DEF+30）
    const lichenStats = resolveConvictEffectiveBaseStats(lichen, {
      convict_id: 'lichen',
      level: 90,
      shackle: 0,
      compliance_pct: 100,
      ecb_level: 3,
      skills: [10, 10, 10, 10],
      reconstructions: [],
      crimebrands: [],
    });
    expect(lichenStats!.base).toEqual({
      hp: 7662 + 440,
      atk: 467,
      def: 666,
      mdf: 769 + 45,
    });
    // 離塵【破禁】白値入替では服従度 MDF+45 を加算済みの白値 814 が ATK へ入れ替わり、仮置き ATK+38 は乗らない
    const lichenSwapped = resolveConvictEffectiveBaseStats(
      lichen,
      {
        convict_id: 'lichen',
        level: 90,
        shackle: 0,
        compliance_pct: 100,
        ecb_level: 3,
        skills: [10, 10, 10, 10],
        reconstructions: [],
        crimebrands: [],
      },
      { swapWhiteStats: 'atk_mdf' }
    );
    expect(lichenSwapped!.base.atk).toBe(769 + 45);
    expect(lichenSwapped!.base.mdf).toBe(467);

    const cheStats = resolveConvictEffectiveBaseStats(che, {
      convict_id: 'che',
      level: 90,
      shackle: 0,
      compliance_pct: 100,
      ecb_level: 1,
      skills: [10, 10, 10, 10],
      reconstructions: [],
      crimebrands: [],
    });
    expect(cheStats!.base.atk).toBe(560 + 20);
    expect(cheStats!.base.def).toBe(480 + 30);

    // 3. 後方互換フォールバック：compliance_pct 未指定かつ旧 compliance_atk / compliance_atk_bonus 明示時
    const legacyShort = resolveComplianceBonus(requiem, { compliance_atk: 35 });
    expect(legacyShort).toMatchObject({
      source: 'legacy_atk_fallback',
      pct: null,
      hp: 0,
      atk: 35,
      def: 0,
      mdf: 0,
    });
    const legacyLong = resolveComplianceBonus(requiem, {
      compliance_atk_bonus: 38,
      compliance: 100,
    });
    expect(legacyLong).toMatchObject({
      source: 'legacy_atk_fallback',
      pct: null,
      atk: 38,
    });
    // compliance_pct 明示時は旧フィールドより優先される（0% 指定で全加算 0）
    const pctWins = resolveComplianceBonus(requiem, {
      compliance_pct: 0,
      compliance_atk_bonus: 38,
      compliance_atk: 35,
    });
    expect(pctWins).toMatchObject({
      source: 'compliance_pct',
      pct: 0,
      hp: 0,
      atk: 0,
      def: 0,
      mdf: 0,
    });
  });
});

describe('Estimated real damage, zero double-counting, green dilution, defense floor & slot_stats (breakdown.ts)', () => {
  it('proves zero double-counting of atk_pct: enemyDef=0, atkFlat=0, overflow=0, no slot_stats => estimatedDamage === baseAtk * effectiveMultiplier', () => {
    const dataset = loadClonedSampleDataset();
    const sim = buildTimeline(dataset, 'yakuzo_sample', 'ja', { skipResourceFizzle: true });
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
    expect(bd.statContext!.baseAtk).toBe(783); // Lv90 743 + 服従度100% 40
    expect(bd.statContext!.atkPctUp).toBeCloseTo(0.7, 6);
    expect(bd.statContext!.finalAtk).toBeCloseTo(783 * 1.7, 3);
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

    // 白値 baseAtk は不変（743 + 服従度40 = 783）、緑値 atkPctUp が 1.00 -> 1.10 に加算希釈
    expect(bdOv0.statContext!.baseAtk).toBe(783);
    expect(bdOv3.statContext!.baseAtk).toBe(783);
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
    // 92F 時点（凍結マーク無し・外部 ATK% 0%）で検証し、MDF を白値 ATK 783 (743+40) のちょうど 50% (391.5) に設定
    const sim0 = buildTimeline(dataset, 'yakuzo_sample');
    const st92_0 = getStateAt(sim0, 92, 0, { maxPriority: 20 });
    const halfMdf = 783 * 0.5;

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
    const sim = buildTimeline(dataset, 'yakuzo_sample', 'ja', { skipResourceFizzle: true });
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
    const sim = buildTimeline(dataset, 'yakuzo_sample', 'ja', { skipResourceFizzle: true });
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

    const sim = buildTimeline(dataset, 'yakuzo_sample', 'ja', { skipResourceFizzle: true });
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
    expect(bdDefault.totalEffectiveMultiplier).toBeCloseTo(29.364192 * 1.4, 5);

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
    const sim = buildTimeline(dataset, 'yakuzo_sample', 'ja', { skipResourceFizzle: true });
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

describe('DEF/MDF down, penetration, flat ATK, Lichen Unsealed swap & Yao Calamity stat transfer (v0.19.1)', () => {
  it('applies stat-only buckets exclusively to statContext/estimatedDamage without altering effectiveMultiplier, isolating physical/magic/true and summing freeze MDF', () => {
    const dataset = loadClonedSampleDataset();
    const sim = buildTimeline(dataset, 'yakuzo_sample', 'ja', { skipResourceFizzle: true });
    const st96 = getStateAt(sim, 96, 0, { maxPriority: 20 });

    // 凍結マークを 5 層（-10% MDF）に設定
    st96.enemies.boss_yakuzo!.marks.freeze_mark = {
      tag: 'freeze_mark',
      stacks: 5,
      maxStacks: 5,
      sourceUnitId: 'falulu',
      appliedAtF: 92,
      expiresAtF: 192,
      remainingF: 100,
    };

    const baseMagic = evaluateDamageBreakdown(
      st96,
      dataset.rules,
      dataset,
      'requiem',
      'req_ult4',
      'boss_yakuzo',
      {
        defenseKindOverride: 'magic',
        enemyMdfOverride: 800,
        includeCrimebrandSlotStats: false,
      }
    );

    // 魔法・物理両方の減防・貫通・固定ATKを同時投入し、魔法攻撃へ魔法系＋固定ATKのみが反映されることを検証
    const mixedMods = [
      {
        sourceUnitId: 'jichuan',
        sourceType: 'convict' as const,
        modifier: {
          id: 'test_mdf_down_20',
          label: 'MDFダウン20%',
          scope: 'enemy' as const,
          bucket: 'mdf_down_pct',
          value: 0.2,
        },
      },
      {
        sourceUnitId: 'jichuan',
        sourceType: 'convict' as const,
        modifier: {
          id: 'test_def_down_30',
          label: 'DEFダウン30%',
          scope: 'enemy' as const,
          bucket: 'def_down_pct',
          value: 0.3,
        },
      },
      {
        sourceUnitId: 'requiem',
        sourceType: 'crimebrand' as const,
        modifier: {
          id: 'test_magic_pen_15',
          label: '魔法貫通15%',
          scope: 'self' as const,
          bucket: 'magic_pen_pct',
          value: 0.15,
        },
      },
      {
        sourceUnitId: 'requiem',
        sourceType: 'crimebrand' as const,
        modifier: {
          id: 'test_phys_pen_25',
          label: '物理貫通25%',
          scope: 'self' as const,
          bucket: 'phys_pen_pct',
          value: 0.25,
        },
      },
      {
        sourceUnitId: 'lichen',
        sourceType: 'crimebrand' as const,
        modifier: {
          id: 'test_mdf_pen_flat_100',
          label: '魔法固定貫通100',
          scope: 'all_enemies' as const,
          bucket: 'mdf_pen_flat',
          value: 100,
        },
      },
      {
        sourceUnitId: 'requiem',
        sourceType: 'crimebrand' as const,
        modifier: {
          id: 'test_def_pen_flat_225',
          label: '物理固定貫通225',
          scope: 'self' as const,
          bucket: 'def_pen_flat',
          value: 225,
        },
      },
      {
        sourceUnitId: 'yao',
        sourceType: 'convict' as const,
        modifier: {
          id: 'test_atk_flat_200',
          label: '固定ATK+200',
          scope: 'self' as const,
          bucket: 'atk_flat',
          value: 200,
        },
      },
    ];

    const magicWithMods = evaluateDamageBreakdown(
      st96,
      dataset.rules,
      dataset,
      'requiem',
      'req_ult4',
      'boss_yakuzo',
      {
        defenseKindOverride: 'magic',
        enemyMdfOverride: 800,
        includeCrimebrandSlotStats: false,
        extraModifiers: mixedMods,
      }
    );

    // 重要：effectiveMultiplier は 100% 不変
    expect(magicWithMods.totalEffectiveMultiplier).toBeCloseTo(
      baseMagic.totalEffectiveMultiplier,
      6
    );
    // 凍結 -10% + MDFダウン -20% = -30%（DEFダウン30%は非混入）
    expect(magicWithMods.statContext!.freezeMdfDownPct).toBeCloseTo(0.1, 6);
    expect(magicWithMods.statContext!.defDownPct).toBeCloseTo(0.3, 6);
    expect(magicWithMods.statContext!.penetrationPct).toBeCloseTo(0.15, 6);
    expect(magicWithMods.statContext!.penetrationFlat).toBeCloseTo(100, 4);
    expect(magicWithMods.statContext!.atkFlat).toBeCloseTo(200, 4);
    // 最終 MDF = 800 * (1 - 0.30) * (1 - 0.15) - 100 = 800 * 0.70 * 0.85 - 100 = 376
    expect(magicWithMods.statContext!.finalDef).toBeCloseTo(376, 4);
    expect(magicWithMods.statContext!.finalAtk).toBeCloseTo(783 + 200, 4);
    expect(magicWithMods.estimatedDamage!).toBeGreaterThan(baseMagic.estimatedDamage!);

    // 物理ダメージでは DEFダウン30% / 物理貫通25% / 物理固定貫通225 のみ適用（凍結・魔法系は完全隔離）
    const physWithMods = evaluateDamageBreakdown(
      st96,
      dataset.rules,
      dataset,
      'requiem',
      'req_ult4',
      'boss_yakuzo',
      {
        defenseKindOverride: 'physical',
        enemyDefOverride: 800,
        includeCrimebrandSlotStats: false,
        extraModifiers: mixedMods,
      }
    );
    expect(physWithMods.statContext!.freezeMdfDownPct).toBe(0);
    expect(physWithMods.statContext!.defDownPct).toBeCloseTo(0.3, 6);
    expect(physWithMods.statContext!.penetrationPct).toBeCloseTo(0.25, 6);
    expect(physWithMods.statContext!.penetrationFlat).toBeCloseTo(225, 4);
    // 最終 DEF = 800 * 0.70 * 0.75 - 225 = 195
    expect(physWithMods.statContext!.finalDef).toBeCloseTo(195, 4);

    // 防御無視（true）では減防・貫通に関わらず finalDef === 0、固定ATK+200 は正常反映
    const trueWithMods = evaluateDamageBreakdown(
      st96,
      dataset.rules,
      dataset,
      'requiem',
      'req_ult4',
      'boss_yakuzo',
      {
        defenseKindOverride: 'true',
        enemyMdfOverride: 800,
        includeCrimebrandSlotStats: false,
        extraModifiers: mixedMods,
      }
    );
    expect(trueWithMods.statContext!.finalDef).toBe(0);
    expect(trueWithMods.statContext!.atkFlat).toBeCloseTo(200, 4);
  });

  it('swaps Lichen white ATK (467) <-> MDF (769) during Unsealed (180F) and transfers pure white base ATK to Yao Calamity without Key of Eye green bleed', () => {
    const dataset = loadClonedSampleDataset();
    const roster = dataset.rosters.yakuzo_requiem6_roster!;
    const lichenEntry = roster.entries.find((e) => e.convict_id === 'lichen')!;
    lichenEntry.level = 90;
    lichenEntry.shackle = 5; // 2枷/5枷 MDF+10%/+10%
    lichenEntry.overflow_level = 3; // 眼目の鍵3 (+10% 緑値・白値参照へは絶対に混入させない)

    const sim = buildTimeline(dataset, 'yakuzo_requiem6_sample');

    // 1. 破禁前（50F・禁錮状態）の離塵：白値 ATK=467, MDF=769
    const st50 = getStateAt(sim, 50, 0);
    const bdLichenSealed = evaluateDamageBreakdown(
      st50,
      dataset.rules,
      dataset,
      'lichen',
      'lichen_normal_burn',
      'boss_yakuzo',
      { enemyMdfOverride: 0, includeCrimebrandSlotStats: false }
    );
    expect(bdLichenSealed.statContext!.whiteStatSwapped).toBe(false);
    expect(bdLichenSealed.statContext!.baseAtk).toBe(467);
    // 緑値 ATK% = 眼目の鍵 10% + ナイトメア啓示 6% = 16%
    expect(bdLichenSealed.statContext!.atkPctUp).toBeCloseTo(0.16, 6);

    // 2. 破禁中（96F・cmd_8 90F+3F=93F〜273F）の離塵：白値入替により服従度 MDF+45 込みの白値 ATK=814 (769+45)（緑値バフは入替後白値 814 へ掛かる）
    const st96 = getStateAt(sim, 96, 0, { maxPriority: 20 });
    const bdLichenUnsealed = evaluateDamageBreakdown(
      st96,
      dataset.rules,
      dataset,
      'lichen',
      'lichen_p2_bell',
      'boss_yakuzo',
      { enemyMdfOverride: 0, includeCrimebrandSlotStats: false }
    );
    expect(bdLichenUnsealed.statContext!.whiteStatSwapped).toBe(true);
    expect(bdLichenUnsealed.statContext!.baseAtk).toBe(814);
    expect(bdLichenUnsealed.statContext!.rawLevelAtk).toBe(769);
    expect(bdLichenUnsealed.statContext!.complianceAtkBonus).toBe(45);
    // 緑値 ATK% = 眼目の鍵 10% + 深化【破禁】5% + ナイトメア啓示 6% + 霽川天道陣 40% = 61%（入替後白値 814 に掛かる）
    expect(bdLichenUnsealed.statContext!.atkPctUp).toBeCloseTo(0.61, 6);
    expect(bdLichenUnsealed.statContext!.finalAtk).toBeCloseTo(814 * 1.61, 2);

    // 3. 曜『災祭』(cmd_9 @ 95F, target_unit: lichen, 3枷, 必殺Lv10 = 60% + 1枷20% = 80%)
    //    破禁中離塵の純粋白値基礎ATK (814 = 769 + 服従度MDF 45) を参照し、眼目の鍵3 (+10% 緑値) を混入させず 814 * 0.80 = 651.2 を固定ATK加算
    const st101 = getStateAt(sim, 101, 0, { maxPriority: 20 });
    const bdYao = evaluateDamageBreakdown(
      st101,
      dataset.rules,
      dataset,
      'yao',
      'yao_ult_sun',
      'boss_yakuzo',
      { seq: 1, enemyMdfOverride: 600, includeCrimebrandSlotStats: false }
    );
    expect(bdYao.statContext!.baseAtk).toBe(657 + 31); // 曜 Lv90 657 + 服従度100% 31 = 688
    expect(bdYao.statContext!.atkFlat).toBeCloseTo(814 * 0.8, 2);
    expect(bdYao.statContext!.finalAtk).toBeGreaterThan(688 + 651);

    // 4. 対象味方未指定の『災祭』でもクラッシュせず atkFlat = 0 へ安全フォールバックすること
    const dsNoTarget = loadClonedSampleDataset();
    const cmd9 = dsNoTarget.charts.yakuzo_requiem6_sample!.commands.find((c) => c.id === 'cmd_9')!;
    cmd9.target_unit = undefined;
    const simNoTarget = buildTimeline(dsNoTarget, 'yakuzo_requiem6_sample');
    const st101NoTarget = getStateAt(simNoTarget, 101, 0, { maxPriority: 20 });
    const bdYaoNoTarget = evaluateDamageBreakdown(
      st101NoTarget,
      dsNoTarget.rules,
      dsNoTarget,
      'yao',
      'yao_ult_sun',
      'boss_yakuzo',
      { seq: 1, enemyMdfOverride: 600, includeCrimebrandSlotStats: false }
    );
    expect(bdYaoNoTarget.statContext!.atkFlat).toBe(0);
    expect(bdYaoNoTarget.estimatedDamage!).toBeLessThan(bdYao.estimatedDamage!);
  });

  it('verifies real damage gain from Murky Cavern + Oasis, Soul Rift, Beneath the False Face, and Darkest Light against high-DEF/MDF bosses', () => {
    // 1. 暗濁の洞窟 + オアシス（離塵装備 → レクイエム魔法攻撃への実ダメージ上昇）
    const dsBase = loadClonedSampleDataset();
    dsBase.rosters.yakuzo_requiem6_roster!.entries.find((e) => e.convict_id === 'lichen')!.crimebrands = [];
    const simBase = buildTimeline(dsBase, 'yakuzo_requiem6_sample');
    const bdBase = evaluateDamageBreakdown(
      getStateAt(simBase, 96, 0, { maxPriority: 20 }),
      dsBase.rules,
      dsBase,
      'requiem',
      'req_ult4',
      'boss_yakuzo',
      { enemyMdfOverride: 800, includeCrimebrandSlotStats: true }
    );

    const dsOasis = loadClonedSampleDataset();
    dsOasis.rosters.yakuzo_requiem6_roster!.entries.find((e) => e.convict_id === 'lichen')!.crimebrands = [
      'oasis',
    ];
    const simOasis = buildTimeline(dsOasis, 'yakuzo_requiem6_sample');
    const bdOasis = evaluateDamageBreakdown(
      getStateAt(simOasis, 96, 0, { maxPriority: 20 }),
      dsOasis.rules,
      dsOasis,
      'requiem',
      'req_ult4',
      'boss_yakuzo',
      { enemyMdfOverride: 800, includeCrimebrandSlotStats: true }
    );

    const dsCombo = loadClonedSampleDataset();
    dsCombo.rosters.yakuzo_requiem6_roster!.entries.find((e) => e.convict_id === 'lichen')!.crimebrands = [
      'murky_cavern',
      'oasis',
    ];
    const simCombo = buildTimeline(dsCombo, 'yakuzo_requiem6_sample');
    const bdCombo = evaluateDamageBreakdown(
      getStateAt(simCombo, 96, 0, { maxPriority: 20 }),
      dsCombo.rules,
      dsCombo,
      'requiem',
      'req_ult4',
      'boss_yakuzo',
      { enemyMdfOverride: 800, includeCrimebrandSlotStats: true }
    );

    // 破禁中離塵(S1): MDF=467 -> オアシス単体 56.04 減防、暗濁(+150開幕 +150必殺後 = +300)併用で MDF=767 -> 92.04 減防
    expect(bdOasis.statContext!.penetrationFlat).toBeCloseTo(467 * 0.12, 2);
    expect(bdCombo.statContext!.penetrationFlat).toBeCloseTo((467 + 300) * 0.12, 2);
    expect(bdCombo.totalEffectiveMultiplier).toBeCloseTo(bdBase.totalEffectiveMultiplier, 6);
    expect(bdOasis.estimatedDamage!).toBeGreaterThan(bdBase.estimatedDamage!);
    expect(bdCombo.estimatedDamage!).toBeGreaterThan(bdOasis.estimatedDamage!);

    // 2. 魂の亀裂（通常攻撃3回命中で敵DEF-12%）& 虚顔の下（常駐物理貫通+100 + 必殺後+125 = +225）
    const dsPhys = loadClonedSampleDataset();
    dsPhys.rosters.sample_roster!.entries.find((e) => e.convict_id === 'falulu')!.crimebrands = [
      'soul_rift',
    ];
    dsPhys.rosters.sample_roster!.entries.find((e) => e.convict_id === 'requiem')!.crimebrands = [
      'beneath_the_false_face',
    ];
    dsPhys.charts.yakuzo_sample!.commands = [
      {
        id: 'na_1',
        input_f: 20,
        sub_f: 0,
        actor: 'falulu',
        action_id: 'fal_normal',
        purpose: 'action',
        target_unit: 'boss_yakuzo',
        depends_on: [],
        tier: 'core',
      },
      {
        id: 'na_2',
        input_f: 35,
        sub_f: 0,
        actor: 'falulu',
        action_id: 'fal_normal',
        purpose: 'action',
        target_unit: 'boss_yakuzo',
        depends_on: [],
        tier: 'core',
      },
      {
        id: 'na_3',
        input_f: 50,
        sub_f: 0,
        actor: 'falulu',
        action_id: 'fal_normal',
        purpose: 'action',
        target_unit: 'boss_yakuzo',
        depends_on: [],
        tier: 'core',
      },
      {
        id: 'req_u',
        input_f: 60,
        sub_f: 0,
        actor: 'requiem',
        action_id: 'req_ult4',
        purpose: 'action',
        target_pos: { x: 5, y: 2 },
        depends_on: [],
        tier: 'core',
      },
    ];
    const simPhys = buildTimeline(dsPhys, 'yakuzo_sample');
    const st70 = getStateAt(simPhys, 70, 0);
    const bdPhysTest = evaluateDamageBreakdown(
      st70,
      dsPhys.rules,
      dsPhys,
      'requiem',
      'req_ult4',
      'boss_yakuzo',
      { defenseKindOverride: 'physical', enemyDefOverride: 800, includeCrimebrandSlotStats: false }
    );
    // 魂の亀裂 3層 (-12%) + 虚顔の下 (+100 常駐 + 125 必殺後10秒 = +225 物理貫通)
    // 最終 DEF = 800 * (1 - 0.12) - 225 = 704 - 225 = 479
    expect(bdPhysTest.statContext!.defDownPct).toBeCloseTo(0.12, 6);
    expect(bdPhysTest.statContext!.penetrationFlat).toBeCloseTo(225, 4);
    expect(bdPhysTest.statContext!.finalDef).toBeCloseTo(479, 4);

    // 3. 至暗の光（3秒毎+1層・必殺後+5層 CT 45F、合計上限210）
    const dsDark = loadClonedSampleDataset();
    dsDark.rosters.sample_roster!.entries.find((e) => e.convict_id === 'requiem')!.crimebrands = [
      'darkest_light',
    ];
    const simDark = buildTimeline(dsDark, 'yakuzo_sample');
    // yakuzo_sample: requiem 72F & 77F 必殺（CT 45F により 72F のみ +5層 = +70）、96F 時間経過 floor(96/45)=2層 = +28 => 計 98 魔法貫通
    const bdDark96 = evaluateDamageBreakdown(
      getStateAt(simDark, 96, 0, { maxPriority: 20 }),
      dsDark.rules,
      dsDark,
      'requiem',
      'req_ult4',
      'boss_yakuzo',
      { enemyMdfOverride: 800, includeCrimebrandSlotStats: false }
    );
    expect(bdDark96.statContext!.penetrationFlat).toBeCloseTo(98, 4);
  });
});
