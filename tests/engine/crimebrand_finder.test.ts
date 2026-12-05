// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { describe, expect, it } from 'vitest';
import {
  buildDamageLedger,
  buildTimeline,
  classifyCrimebrandCoreBreakDependency,
  classifyCrimebrandDamageAffinity,
  evaluateDamageBreakdown,
  findOptimalCrimebrands,
  generateValidCrimebrandLoadouts,
  getStateAt,
  matchesCrimebrandDamageTypeFilter,
} from '../../src/engine/index.ts';
import {
  usesResource,
  usesStandardEnergy,
  type Crimebrand,
} from '../../src/schema/index.ts';
import { loadClonedSampleDataset } from './fixtures.ts';

// ローカル開発環境の厳格基準（単発検索 < 500ms / 組合せ生成 < 100ms）を維持しつつ、
// GitHub Actions 共有仮想 CPU ランナーでの並列負荷ブレによる誤失敗を防ぐ環境別バジェット
const CI_ENV = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env
  ?.CI;
const IS_CI = Boolean(CI_ENV) && CI_ENV !== 'false' && CI_ENV !== '0';
const LOADOUT_GEN_BUDGET_MS = IS_CI ? 500 : 100;
const FINDER_SINGLE_BUDGET_MS = IS_CI ? 2500 : 500;

function makeCrimebrand(overrides: Partial<Crimebrand> & { id: string }): Crimebrand {
  return {
    id: overrides.id,
    name: overrides.name ?? { ja: overrides.id, en: overrides.id },
    description: overrides.description,
    rarity: overrides.rarity ?? 'S',
    set_size: overrides.set_size ?? (overrides.slots ? overrides.slots.length : 3),
    slots: overrides.slots ?? [1, 2, 3],
    triggers: overrides.triggers ?? ['always'],
    scope: overrides.scope,
    unique_in_team: overrides.unique_in_team,
    role_tags: overrides.role_tags,
    modifiers: overrides.modifiers ?? [],
    listeners: overrides.listeners ?? [],
    notes: overrides.notes,
  };
}

function pickLegacyFourCrimebrands(
  crimebrands: Readonly<Record<string, Crimebrand>>
): Record<string, Crimebrand> {
  const out: Record<string, Crimebrand> = {};
  for (const id of ['advent', 'mob_syndicate', 'belltower', 'embrace_of_the_dead']) {
    const cb = crimebrands[id];
    if (cb) out[id] = cb;
  }
  return out;
}

describe('Crimebrand Finder — legal 3-slot puzzle generation & pruning (src/engine/crimebrand_finder.ts)', () => {
  it('enumerates all legal I/II/III slot combinations without slot overlap or duplicates and respects exclusions & baseline', () => {
    const master: Record<string, Crimebrand> = {
      s1_a: makeCrimebrand({ id: 's1_a', slots: [1] }),
      s2_a: makeCrimebrand({ id: 's2_a', slots: [2] }),
      s3_a: makeCrimebrand({ id: 's3_a', slots: [3] }),
      s12_a: makeCrimebrand({ id: 's12_a', slots: [1, 2] }),
      s23_a: makeCrimebrand({ id: 's23_a', slots: [2, 3] }),
      s123_a: makeCrimebrand({ id: 's123_a', slots: [1, 2, 3] }),
    };

    const res = generateValidCrimebrandLoadouts(master, {
      baselineIds: ['s1_a', 's23_a'],
    });

    // Exact legal count:
    // empty(1) + singles(6) + 1+1 pairs(3) + 2+1 pairs(s12+s3, s23+s1 => 2) + 1+1+1 triple(1) = 13
    expect(res.totalLegalEstimate).toBe(13);
    expect(res.evaluatedCount).toBe(13);
    expect(res.wasPruned).toBe(false);

    // Every loadout has strictly unique IDs and non-overlapping slots
    const keys = new Set<string>();
    for (const lo of res.loadouts) {
      expect(keys.has(lo.key)).toBe(false);
      keys.add(lo.key);

      const usedSlots = new Set<number>();
      for (const cbId of lo.crimebrandIds) {
        for (const s of master[cbId]!.slots) {
          expect(usedSlots.has(s)).toBe(false);
          usedSlots.add(s);
        }
      }
      expect(lo.occupiedSlots).toEqual(Array.from(usedSlots).sort((a, b) => a - b));
    }

    // Contains 1x3, 2+1, 3x1, and empty
    expect(res.loadouts.some((l) => l.crimebrandIds.length === 0)).toBe(true);
    expect(res.loadouts.some((l) => l.crimebrandIds.join(',') === 's1_a,s2_a,s3_a')).toBe(true);
    expect(res.loadouts.some((l) => l.crimebrandIds.join(',') === 's1_a,s23_a' && l.isBaseline)).toBe(
      true
    );
    expect(res.loadouts.some((l) => l.crimebrandIds.join(',') === 's123_a')).toBe(true);

    // Exclude other ally's crimebrand ('s123_a'), while baseline ['s1_a', 's23_a'] stays included even if excluded
    const excluded = generateValidCrimebrandLoadouts(master, {
      baselineIds: ['s1_a', 's23_a'],
      excludeCrimebrandIds: new Set(['s123_a', 's23_a']),
    });
    expect(excluded.loadouts.some((l) => l.crimebrandIds.includes('s123_a'))).toBe(false);
    expect(excluded.loadouts.some((l) => l.isBaseline && l.crimebrandIds.join(',') === 's1_a,s23_a')).toBe(
      true
    );
  });

  it('deterministically prunes large synthetic catalogs (36+ crimebrands) within maxLoadouts while preserving baseline', () => {
    const master: Record<string, Crimebrand> = {};
    // 10 each of [1], [2], [3] => 10*10*10 = 1000 triples alone + 6 three-slots
    for (let i = 0; i < 10; i += 1) {
      master[`slot1_${i}`] = makeCrimebrand({
        id: `slot1_${i}`,
        slots: [1],
        modifiers: [
          {
            id: `m_s1_${i}`,
            label: `S1 ${i}`,
            scope: 'self',
            bucket: 'dmg_up',
            value: 0.02 * (i + 1),
          },
        ],
      });
      master[`slot2_${i}`] = makeCrimebrand({
        id: `slot2_${i}`,
        slots: [2],
        modifiers: [
          {
            id: `m_s2_${i}`,
            label: `S2 ${i}`,
            scope: 'self',
            bucket: 'atk_pct',
            value: 0.015 * (i + 1),
          },
        ],
      });
      master[`slot3_${i}`] = makeCrimebrand({
        id: `slot3_${i}`,
        slots: [3],
        modifiers: [
          {
            id: `m_s3_${i}`,
            label: `S3 ${i}`,
            scope: 'self',
            bucket: 'dmg_up',
            value: 0.01 * (i + 1),
          },
        ],
      });
    }
    for (let i = 0; i < 6; i += 1) {
      master[`full3_${i}`] = makeCrimebrand({
        id: `full3_${i}`,
        slots: [1, 2, 3],
        modifiers: [
          {
            id: `m_f3_${i}`,
            label: `Full ${i}`,
            scope: 'self',
            bucket: 'dmg_up',
            value: 0.05 * (i + 1),
          },
        ],
      });
    }

    const t0 = performance.now();
    const res1 = generateValidCrimebrandLoadouts(master, {
      baselineIds: ['slot1_0', 'slot2_0', 'slot3_0'],
      maxLoadouts: 120,
    });
    const elapsed = performance.now() - t0;
    const res2 = generateValidCrimebrandLoadouts(master, {
      baselineIds: ['slot1_0', 'slot2_0', 'slot3_0'],
      maxLoadouts: 120,
    });

    expect(res1.wasPruned).toBe(true);
    expect(res1.totalLegalEstimate).toBeGreaterThan(1000);
    expect(res1.evaluatedCount).toBeLessThanOrEqual(120);
    expect(elapsed).toBeLessThan(LOADOUT_GEN_BUDGET_MS);
    // Baseline is guaranteed to survive pruning even though it has the lowest heuristic score
    expect(res1.loadouts.some((l) => l.isBaseline)).toBe(true);
    // Top-potential triple should also be selected
    expect(
      res1.loadouts.some((l) => l.crimebrandIds.join(',') === 'slot1_9,slot2_9,slot3_9')
    ).toBe(true);
    // Strictly deterministic across repeated invocations
    expect(res1.loadouts.map((l) => l.key)).toEqual(res2.loadouts.map((l) => l.key));
  });
});

describe('Crimebrand Finder — single_hit, chart_total, dilution, supporter scope & unique_in_team', () => {
  it('ranks crimebrands accurately with bucket dilution in single_hit and chart_total modes', () => {
    const dataset = loadClonedSampleDataset();
    // 合成刻印との純粋比較のため既存4種ベースに閉じたフィクスチャを使用（全104刻印実戦テストは別ケースで検証）
    dataset.crimebrands = pickLegacyFourCrimebrands(dataset.crimebrands);
    // Add a separate-bucket 1-slot + 2-slot combo and a strong atk_pct crimebrand to verify dilution
    dataset.crimebrands.atk_crest_1 = makeCrimebrand({
      id: 'atk_crest_1',
      name: { ja: '攻勢の紋章I', en: 'Assault Crest I' },
      slots: [1],
      modifiers: [
        {
          id: 'm_atk_crest_1',
          label: { ja: 'ATK+15%', en: 'ATK +15%' },
          source_type: 'crimebrand',
          scope: 'self',
          bucket: 'atk_pct',
          value: 0.15,
        },
      ],
    });
    dataset.crimebrands.indep_pair_23 = makeCrimebrand({
      id: 'indep_pair_23',
      name: { ja: '独立増幅対II/III', en: 'Independent Pair II/III' },
      slots: [2, 3],
      modifiers: [
        {
          id: 'm_indep_pair_23',
          label: { ja: '独立乗算+30%', en: 'Independent Mul +30%' },
          source_type: 'crimebrand',
          scope: 'self',
          bucket: 'independent_mul',
          value: 0.3,
        },
      ],
    });

    const roster = dataset.rosters.sample_roster!;
    const chart = dataset.charts.yakuzo_sample!;

    // Single hit: Requiem Ult4 at 96F on broken boss_yakuzo
    // Baseline (no cb): 29.364192x (12.0 * 1.24 * 1.144 * 1.15 * 1.50)
    // atk_crest_1 (+15% atk_pct) + indep_pair_23 (+30% independent_mul) => 1.15 * 1.30 = 1.495x (+49.5%)
    // embrace_of_the_dead (+40% dmg_up) => 1.40x (+40.0%)
    const singleRes = findOptimalCrimebrands({
      dataset,
      roster,
      chart,
      locale: 'ja',
      unitId: 'requiem',
      mode: 'single_hit',
      evaluationScope: 'self',
      skipResourceFizzle: true,
      hitTarget: {
        enemyId: 'boss_yakuzo',
        absF: 96,
        subF: 0,
        casterId: 'requiem',
        actionId: 'req_ult4',
        maxPriority: 20,
      },
    });

    expect(singleRes.baseline.score).toBeCloseTo(29.364192, 4);
    expect(singleRes.meta.evaluatedHitCount).toBe(1);
    expect(singleRes.rankings[0]?.crimebrandIds).toEqual(['atk_crest_1', 'indep_pair_23']);
    expect(singleRes.rankings[0]?.score).toBeCloseTo(29.364192 * 1.15 * 1.3, 3);
    expect(singleRes.rankings[0]?.deltaPct).toBeCloseTo(49.5, 1);
    expect(singleRes.rankings[0]?.activeHighlights.length).toBeGreaterThanOrEqual(2);

    // Chart total for Requiem (hits on boss_yakuzo + mob_1 = 4 hits, matching buildDamageLedger 100%)
    const baseSim = buildTimeline(dataset, 'yakuzo_sample', 'ja', { skipResourceFizzle: true });
    const baseLedger = buildDamageLedger(baseSim, dataset.rules, dataset);
    const reqLedgerHits = baseLedger.hits.filter((h) => h.casterId === 'requiem');
    const reqLedgerTotal = reqLedgerHits.reduce((acc, h) => acc + h.effectiveMultiplier, 0);

    const chartRes = findOptimalCrimebrands({
      dataset,
      roster,
      chart,
      locale: 'ja',
      unitId: 'requiem',
      mode: 'chart_total',
      evaluationScope: 'self',
      skipResourceFizzle: true,
    });

    expect(chartRes.meta.evaluatedHitCount).toBe(reqLedgerHits.length);
    expect(chartRes.meta.evaluatedHitCount).toBe(4);
    expect(chartRes.baseline.score).toBeCloseTo(reqLedgerTotal, 4);
    expect(chartRes.rankings[0]?.crimebrandIds).toEqual(['atk_crest_1', 'indep_pair_23']);
    expect(chartRes.rankings[0]?.deltaScore).toBeCloseTo(
      chartRes.rankings[0]!.score - chartRes.baseline.score,
      4
    );

    // Explicit additive dilution test: with +100% existing dmg_up, +25% atk_pct (+25% net) beats +40% dmg_up (+20% net)
    const dilutionDataset = loadClonedSampleDataset();
    dilutionDataset.convicts.requiem!.passives.push({
      id: 'req_heavy_dmg_up_test',
      label: 'Existing DMG Up +100%',
      scope: 'self',
      bucket: 'dmg_up',
      value: 1.0,
    });
    dilutionDataset.crimebrands = {
      dmg40: makeCrimebrand({
        id: 'dmg40',
        name: { ja: '与ダメ40刻印', en: 'DMG +40% Brand' },
        slots: [1, 2, 3],
        modifiers: [
          { id: 'm_dmg40', label: 'DMG +40%', scope: 'self', bucket: 'dmg_up', value: 0.4 },
        ],
      }),
      atk25: makeCrimebrand({
        id: 'atk25',
        name: { ja: '攻撃25刻印', en: 'ATK +25% Brand' },
        slots: [1, 2, 3],
        modifiers: [
          { id: 'm_atk25', label: 'ATK +25%', scope: 'self', bucket: 'atk_pct', value: 0.25 },
        ],
      }),
    };
    const dilRes = findOptimalCrimebrands({
      dataset: dilutionDataset,
      roster: dilutionDataset.rosters.sample_roster!,
      chart: dilutionDataset.charts.yakuzo_sample!,
      unitId: 'requiem',
      mode: 'single_hit',
      evaluationScope: 'self',
      hitTarget: {
        enemyId: 'boss_yakuzo',
        absF: 96,
        subF: 0,
        casterId: 'requiem',
        actionId: 'req_ult4',
        maxPriority: 20,
      },
    });
    expect(dilRes.rankings[0]?.crimebrandIds).toEqual(['atk25']);
    expect(dilRes.rankings[0]?.deltaPct).toBeCloseTo(25.0, 1);
    expect(dilRes.rankings[1]?.crimebrandIds).toEqual(['dmg40']);
    expect(dilRes.rankings[1]?.deltaPct).toBeCloseTo(20.0, 1);

    // Zero baseline score safely returns deltaPct === null (no NaN / Infinity)
    const emptyChartDataset = loadClonedSampleDataset();
    emptyChartDataset.charts.yakuzo_sample!.commands = [];
    const zeroRes = findOptimalCrimebrands({
      dataset: emptyChartDataset,
      roster: emptyChartDataset.rosters.sample_roster!,
      chart: emptyChartDataset.charts.yakuzo_sample!,
      unitId: 'requiem',
      mode: 'chart_total',
      evaluationScope: 'self',
    });
    expect(zeroRes.baseline.score).toBe(0);
    expect(zeroRes.rankings[0]?.deltaPct).toBeNull();

    // Verify belltower (on_enter, duration_f: 450) expires at 500F
    const lateRes = findOptimalCrimebrands({
      dataset,
      roster,
      chart,
      locale: 'en',
      unitId: 'requiem',
      mode: 'single_hit',
      evaluationScope: 'self',
      hitTarget: {
        enemyId: 'boss_yakuzo',
        absF: 500,
        subF: 0,
        casterId: 'requiem',
        actionId: 'req_ult4',
      },
    });
    const bellCandidate = lateRes.rankings.find(
      (r) => r.crimebrandIds.length === 1 && r.crimebrandIds[0] === 'belltower'
    );
    expect(bellCandidate).toBeDefined();
    expect(bellCandidate?.deltaScore).toBe(0);
    expect(bellCandidate?.inactiveReasons.some((r) => r.toLowerCase().includes('expired'))).toBe(true);
  });

  it('evaluates supporter crimebrands (scope: team / other_allies) and enforces unique_in_team without double-counting', () => {
    const dataset = loadClonedSampleDataset();
    dataset.crimebrands = pickLegacyFourCrimebrands(dataset.crimebrands);

    // Add supporter crimebrands mimicking Nightmare Revelation (team, unique_in_team) and Other-Allies aura
    dataset.crimebrands.nightmare_rev = makeCrimebrand({
      id: 'nightmare_rev',
      name: { ja: 'ナイトメアの啓示', en: 'Nightmare Revelation' },
      slots: [1, 2, 3],
      triggers: ['always'],
      scope: 'team',
      unique_in_team: true,
      role_tags: ['support', 'damage'],
      modifiers: [
        {
          id: 'cb_nightmare_atk',
          label: { ja: 'ナイトメアの啓示（全体ATK+18%）', en: 'Nightmare Revelation (Team ATK +18%)' },
          source_type: 'crimebrand',
          scope: 'self', // Inherits crimebrand scope: 'team'
          bucket: 'atk_pct',
          value: 0.18,
        },
      ],
    });
    dataset.crimebrands.shepherd_aura = makeCrimebrand({
      id: 'shepherd_aura',
      name: { ja: '牧者の導き', en: "Shepherd's Guidance" },
      slots: [1, 2, 3],
      triggers: ['always'],
      scope: 'other_allies',
      unique_in_team: true,
      role_tags: ['support', 'debuff'],
      modifiers: [
        {
          id: 'cb_shepherd_dmg',
          label: { ja: '牧者（他味方与ダメ+25%）', en: 'Shepherd (Other Allies DMG +25%)' },
          source_type: 'crimebrand',
          scope: 'self', // Inherits crimebrand scope: 'other_allies'
          bucket: 'dmg_up',
          value: 0.25,
        },
      ],
    });

    const roster = dataset.rosters.sample_roster!;
    const chart = dataset.charts.yakuzo_sample!;

    // 1. Optimize Falulu's crimebrands for target_ally = Requiem (single_hit at 96F)
    // shepherd_aura (+25% dmg_up to other allies) > nightmare_rev (+18% atk_pct to team) > self-only crimebrands (+0%)
    const supForReq = findOptimalCrimebrands({
      dataset,
      roster,
      chart,
      locale: 'ja',
      unitId: 'falulu',
      mode: 'single_hit',
      evaluationScope: 'target_ally',
      targetAllyId: 'requiem',
      skipResourceFizzle: true,
      hitTarget: {
        enemyId: 'boss_yakuzo',
        absF: 96,
        subF: 0,
        casterId: 'requiem',
        actionId: 'req_ult4',
        maxPriority: 20,
      },
    });
    expect(supForReq.rankings[0]?.crimebrandIds).toEqual(['shepherd_aura']);
    expect(supForReq.rankings[0]?.deltaPct).toBeCloseTo(25.0, 1);
    expect(supForReq.rankings[1]?.crimebrandIds).toEqual(['nightmare_rev']);
    expect(supForReq.rankings[1]?.deltaPct).toBeCloseTo(18.0, 1);

    // Self-only crimebrand on Falulu gives 0% boost to Requiem
    const embraceOnFal = supForReq.rankings.find(
      (r) => r.crimebrandIds.length === 1 && r.crimebrandIds[0] === 'embrace_of_the_dead'
    );
    expect(embraceOnFal?.deltaScore).toBe(0);

    // 2. Optimize Falulu's crimebrands for team_total across the whole chart (6 total hits: Falulu 2 + Requiem 4)
    const teamRes = findOptimalCrimebrands({
      dataset,
      roster,
      chart,
      locale: 'ja',
      unitId: 'falulu',
      mode: 'chart_total',
      evaluationScope: 'team_total',
      skipResourceFizzle: true,
    });
    expect(teamRes.meta.evaluatedHitCount).toBe(6);
    expect(teamRes.rankings[0]?.score).toBeGreaterThan(teamRes.baseline.score);
    // Falulu 2400% ECB accounts for ~47% of 2-unit chart damage, so belltower (+40% on Falulu = +31.30) leads team_total,
    // while both supporter sets (nightmare_rev +29.34, shepherd_aura +22.12) also contribute positive team delta
    expect(teamRes.rankings[0]?.crimebrandIds).toEqual(['belltower']);
    const teamNightmare = teamRes.rankings.find((r) => r.crimebrandIds.includes('nightmare_rev'));
    const teamShepherd = teamRes.rankings.find((r) => r.crimebrandIds.includes('shepherd_aura'));
    expect(teamNightmare?.deltaScore ?? 0).toBeGreaterThan(0);
    expect(teamShepherd?.deltaScore ?? 0).toBeGreaterThan(0);
    expect(teamNightmare!.deltaScore).toBeGreaterThan(teamShepherd!.deltaScore);

    // 3. unique_in_team: If Requiem ALREADY equips nightmare_rev, Falulu equipping nightmare_rev MUST NOT double-count!
    const dupDataset = loadClonedSampleDataset();
    dupDataset.crimebrands = pickLegacyFourCrimebrands(dupDataset.crimebrands);
    dupDataset.crimebrands.nightmare_rev = dataset.crimebrands.nightmare_rev;
    dupDataset.crimebrands.shepherd_aura = dataset.crimebrands.shepherd_aura;
    const dupRoster = dupDataset.rosters.sample_roster!;
    dupRoster.entries.find((e) => e.convict_id === 'requiem')!.crimebrands = ['nightmare_rev'];

    // Direct breakdown check with both wearing nightmare_rev vs only Requiem wearing it
    const simOne = buildTimeline(dupDataset, 'yakuzo_sample');
    const bdOne = evaluateDamageBreakdown(
      getStateAt(simOne, 96, 0, { maxPriority: 20 }),
      dupDataset.rules,
      dupDataset,
      'requiem',
      'req_ult4',
      'boss_yakuzo'
    );

    const dupBothDataset = loadClonedSampleDataset();
    dupBothDataset.crimebrands.nightmare_rev = dataset.crimebrands.nightmare_rev;
    dupBothDataset.rosters.sample_roster!.entries.find((e) => e.convict_id === 'requiem')!.crimebrands = [
      'nightmare_rev',
    ];
    dupBothDataset.rosters.sample_roster!.entries.find((e) => e.convict_id === 'falulu')!.crimebrands = [
      'nightmare_rev',
    ];
    const simBoth = buildTimeline(dupBothDataset, 'yakuzo_sample');
    const bdBoth = evaluateDamageBreakdown(
      getStateAt(simBoth, 96, 0, { maxPriority: 20 }),
      dupBothDataset.rules,
      dupBothDataset,
      'requiem',
      'req_ult4',
      'boss_yakuzo'
    );
    expect(bdBoth.totalEffectiveMultiplier).toBeCloseTo(bdOne.totalEffectiveMultiplier, 6);

    // Finder check: nightmare_rev for Falulu gives deltaScore === 0 and reports unique_in_team reason
    const uniqueFinderJa = findOptimalCrimebrands({
      dataset: dupDataset,
      roster: dupRoster,
      chart: dupDataset.charts.yakuzo_sample!,
      locale: 'ja',
      unitId: 'falulu',
      mode: 'chart_total',
      evaluationScope: 'target_ally',
      targetAllyId: 'requiem',
    });
    const nmCandJa = uniqueFinderJa.rankings.find(
      (r) => r.crimebrandIds.length === 1 && r.crimebrandIds[0] === 'nightmare_rev'
    );
    expect(nmCandJa?.deltaScore).toBe(0);
    expect(nmCandJa?.inactiveReasons.some((r) => r.includes('編成内唯一'))).toBe(true);
    // Shepherd aura (not yet equipped by anyone) wins #1!
    expect(uniqueFinderJa.rankings[0]?.crimebrandIds).toEqual(['shepherd_aura']);
  });

  it('extracts utilityReferences (energy / core_break / summon) and switches highlights/reasons cleanly between JA and EN', () => {
    const dataset = loadClonedSampleDataset();
    dataset.crimebrands = pickLegacyFourCrimebrands(dataset.crimebrands);
    dataset.crimebrands.tuning_zero = makeCrimebrand({
      id: 'tuning_zero',
      name: { ja: '調律・ゼロ', en: 'Tuning: Zero' },
      description: { ja: '開幕エネルギー回復', en: 'Initial energy recovery' },
      slots: [1],
      triggers: ['battle_init'],
      role_tags: ['energy'],
      modifiers: [],
    });
    dataset.crimebrands.soul_rift_core = makeCrimebrand({
      id: 'soul_rift_core',
      name: { ja: '破核補助刻印', en: 'Core Breaker Brand' },
      slots: [2, 3],
      triggers: ['on_core_break'],
      role_tags: ['core_break'],
      modifiers: [],
    });
    dataset.crimebrands.echo_summon = makeCrimebrand({
      id: 'echo_summon',
      name: { ja: '召喚共鳴', en: 'Summon Resonance' },
      slots: [1, 2, 3],
      triggers: ['always'],
      role_tags: ['summon'],
      modifiers: [],
    });

    // Equip tuning_zero on Requiem to verify slot compatibility notes
    const roster = dataset.rosters.sample_roster!;
    roster.entries.find((e) => e.convict_id === 'requiem')!.crimebrands = ['tuning_zero'];
    const chart = dataset.charts.yakuzo_sample!;

    const resJa = findOptimalCrimebrands({
      dataset,
      roster,
      chart,
      locale: 'ja',
      unitId: 'requiem',
      mode: 'single_hit',
      evaluationScope: 'self',
      hitTarget: {
        enemyId: 'boss_yakuzo',
        absF: 96,
        subF: 0,
        casterId: 'requiem',
        actionId: 'req_ult4',
        maxPriority: 20,
      },
    });
    const resEn = findOptimalCrimebrands({
      dataset,
      roster,
      chart,
      locale: 'en',
      unitId: 'requiem',
      mode: 'single_hit',
      evaluationScope: 'self',
      hitTarget: {
        enemyId: 'boss_yakuzo',
        absF: 96,
        subF: 0,
        casterId: 'requiem',
        actionId: 'req_ult4',
        maxPriority: 20,
      },
    });

    // Numerical parity between JA and EN
    expect(resEn.baseline.score).toBe(resJa.baseline.score);
    expect(resEn.rankings.map((r) => r.crimebrandIds.join(','))).toEqual(
      resJa.rankings.map((r) => r.crimebrandIds.join(','))
    );
    expect(resEn.rankings.map((r) => r.score)).toEqual(resJa.rankings.map((r) => r.score));

    // Utility references extracted completely with accurate slot compatibility notes
    const utilIdsJa = resJa.utilityReferences.map((u) => u.crimebrandId);
    expect(utilIdsJa).toContain('tuning_zero');
    expect(utilIdsJa).toContain('soul_rift_core');
    expect(utilIdsJa).toContain('echo_summon');

    const tuningJa = resJa.utilityReferences.find((u) => u.crimebrandId === 'tuning_zero')!;
    const soulJa = resJa.utilityReferences.find((u) => u.crimebrandId === 'soul_rift_core')!;
    const echoJa = resJa.utilityReferences.find((u) => u.crimebrandId === 'echo_summon')!;
    expect(tuningJa.isCurrentlyEquipped).toBe(true);
    expect(tuningJa.slotCompatibilityNote).toContain('現在装着中');
    expect(soulJa.slotCompatibilityNote).toContain('空きスロット II/III');
    expect(soulJa.suggestedLoadoutIds).toEqual(['tuning_zero', 'soul_rift_core']);
    expect(echoJa.slotCompatibilityNote).toContain('入替');
    expect(echoJa.suggestedLoadoutIds).toEqual(['echo_summon']);

    const soulEn = resEn.utilityReferences.find((u) => u.crimebrandId === 'soul_rift_core')!;
    const echoEn = resEn.utilityReferences.find((u) => u.crimebrandId === 'echo_summon')!;
    expect(soulEn.slotCompatibilityNote).toContain('open slot');
    expect(echoEn.slotCompatibilityNote).toContain('Swaps');

    // Highlights localize cleanly
    expect(resJa.rankings[0]?.activeHighlights[0]).toMatch(/[\u3040-\u30ff\u4e00-\u9faf]/);
    expect(resEn.rankings[0]?.activeHighlights[0]).toMatch(/[A-Za-z]/);
  });
});

describe('Crimebrand Finder — full 104-crimebrand catalog, rarity filtering, fast-skip optimization & benchmark', () => {
  it('filters loadouts and utility references strictly by allowedRarities (S / A / B / multi)', () => {
    const dataset = loadClonedSampleDataset();
    const roster = dataset.rosters.sample_roster!;
    const chart = dataset.charts.yakuzo_sample!;

    // generateValidCrimebrandLoadouts レアリティ絞り込み
    const bGen = generateValidCrimebrandLoadouts(dataset.crimebrands, {
      allowedRarities: ['B'],
    });
    expect(bGen.loadouts.length).toBeGreaterThan(1);
    for (const lo of bGen.loadouts) {
      for (const id of lo.crimebrandIds) {
        expect(dataset.crimebrands[id]?.rarity).toBe('B');
      }
    }

    // findOptimalCrimebrands: B 級限定探索（レクイエム魔法攻撃に対しシンジケート・栄誉 [1,2,3] が最上位）
    const bRes = findOptimalCrimebrands({
      dataset,
      roster,
      chart,
      locale: 'ja',
      unitId: 'requiem',
      mode: 'single_hit',
      evaluationScope: 'self',
      allowedRarities: ['B'],
      hitTarget: {
        enemyId: 'boss_yakuzo',
        absF: 96,
        subF: 0,
        casterId: 'requiem',
        actionId: 'req_ult4',
        maxPriority: 20,
      },
    });
    expect(bRes.rankings[0]?.crimebrandIds).toEqual(['syndicate_glory']);
    expect(bRes.rankings[0]?.deltaPct).toBeCloseTo(15.0, 1);
    for (const cand of bRes.rankings) {
      if (cand.isCurrent) continue;
      for (const id of cand.crimebrandIds) {
        expect(dataset.crimebrands[id]?.rarity).toBe('B');
      }
    }

    // A 級限定探索（粉砕戦線 [2,3] ATK+15% 等が上位に入り、S/B が混入しないこと）
    const aRes = findOptimalCrimebrands({
      dataset,
      roster,
      chart,
      locale: 'ja',
      unitId: 'requiem',
      mode: 'single_hit',
      evaluationScope: 'self',
      allowedRarities: ['A'],
      hitTarget: {
        enemyId: 'boss_yakuzo',
        absF: 96,
        subF: 0,
        casterId: 'requiem',
        actionId: 'req_ult4',
        maxPriority: 20,
      },
    });
    expect(aRes.rankings[0]?.score).toBeGreaterThan(aRes.baseline.score);
    for (const cand of aRes.rankings) {
      if (cand.isCurrent) continue;
      for (const id of cand.crimebrandIds) {
        expect(dataset.crimebrands[id]?.rarity).toBe('A');
      }
    }
    for (const uRef of aRes.utilityReferences) {
      expect(dataset.crimebrands[uRef.crimebrandId]?.rarity).toBe('A');
    }
  });

  it('safely skips full rebuilds for unfired event triggers with 100% numerical parity and fast response across all 104 crimebrands', () => {
    const dataset = loadClonedSampleDataset();
    const roster = dataset.rosters.sample_roster!;
    const chart = dataset.charts.yakuzo_sample!;

    // 1. yakuzo_sample は局長権能 0 回・敵撃破 0 回・移動 0 回のため、
    //    on_potestas / on_enemy_defeat / on_move 刻印はフル再シムを安全スキップする
    const t0 = performance.now();
    const singleRes = findOptimalCrimebrands({
      dataset,
      roster,
      chart,
      locale: 'ja',
      unitId: 'requiem',
      mode: 'single_hit',
      evaluationScope: 'self',
      hitTarget: {
        enemyId: 'boss_yakuzo',
        absF: 96,
        subF: 0,
        casterId: 'requiem',
        actionId: 'req_ult4',
        maxPriority: 20,
      },
    });
    const singleElapsed = performance.now() - t0;

    const t1 = performance.now();
    const chartRes = findOptimalCrimebrands({
      dataset,
      roster,
      chart,
      locale: 'ja',
      unitId: 'requiem',
      mode: 'chart_total',
      evaluationScope: 'self',
    });
    const chartElapsed = performance.now() - t1;

    // 応答速度ベンチマーク（全104刻印に対して単発・チャート全体ともにローカル < 500ms / CI < 2500ms）
    expect(singleElapsed).toBeLessThan(FINDER_SINGLE_BUDGET_MS);
    expect(chartElapsed).toBeLessThan(FINDER_SINGLE_BUDGET_MS);
    expect(singleRes.meta.totalLegalEstimate).toBeGreaterThan(1500);
    expect(singleRes.meta.wasPruned).toBe(true);
    expect(singleRes.meta.fastPathCount ?? 0).toBeGreaterThan(singleRes.meta.fullSimCount ?? 0);
    expect(chartRes.meta.fastPathCount ?? 0).toBeGreaterThan(chartRes.meta.fullSimCount ?? 0);

    // 上位ランキングが手動フル再シミュレーション結果と小数6桁まで完全一致すること
    for (const cand of singleRes.rankings.slice(0, 5)) {
      const checkDs = loadClonedSampleDataset();
      checkDs.rosters.sample_roster!.entries.find((e) => e.convict_id === 'requiem')!.crimebrands = [
        ...cand.crimebrandIds,
      ];
      const checkSim = buildTimeline(checkDs, 'yakuzo_sample', 'ja');
      const checkBd = evaluateDamageBreakdown(
        getStateAt(checkSim, 96, 0, { maxPriority: 20, locale: 'ja' }),
        checkDs.rules,
        checkDs,
        'requiem',
        'req_ult4',
        'boss_yakuzo',
        { locale: 'ja' }
      );
      expect(cand.score).toBeCloseTo(checkBd.totalEffectiveMultiplier, 5);
    }

    for (const cand of chartRes.rankings.slice(0, 3)) {
      const checkDs = loadClonedSampleDataset();
      checkDs.rosters.sample_roster!.entries.find((e) => e.convict_id === 'requiem')!.crimebrands = [
        ...cand.crimebrandIds,
      ];
      const checkSim = buildTimeline(checkDs, 'yakuzo_sample', 'ja');
      const checkLedger = buildDamageLedger(checkSim, checkDs.rules, checkDs, 'ja');
      const reqTotal = checkLedger.hits
        .filter((h) => h.casterId === 'requiem')
        .reduce((acc, h) => acc + h.effectiveMultiplier, 0);
      expect(cand.score).toBeCloseTo(reqTotal, 5);
    }

    // 主要上位刻印（亡者の抱擁 / 奏鳴鐘塔 / 幻月+粉砕戦線 等）が枝刈りで脱落せず上位選出されること
    const topSingleIds = new Set(singleRes.rankings.flatMap((r) => r.crimebrandIds));
    expect(
      topSingleIds.has('embrace_of_the_dead') ||
        topSingleIds.has('belltower') ||
        topSingleIds.has('illusive_moon')
    ).toBe(true);

    // 2. 局長権能（empower @ 70F）を追加すると、深度汚染・牧者が発火して上位へ浮上し
    //    サポーター評価（ファルル → レクイエム）で牧者・心の早世・裂界深淵等が上位選出されること
    const potDataset = loadClonedSampleDataset();
    potDataset.charts.yakuzo_sample!.commands.unshift({
      id: 'cmd_emp_70',
      input_f: 70,
      sub_f: 0,
      actor: 'chief',
      action_id: 'empower',
      purpose: 'action',
      target_unit: 'requiem',
      depends_on: [],
      tier: 'core',
    });

    const supRes = findOptimalCrimebrands({
      dataset: potDataset,
      roster: potDataset.rosters.sample_roster!,
      chart: potDataset.charts.yakuzo_sample!,
      locale: 'ja',
      unitId: 'falulu',
      mode: 'single_hit',
      evaluationScope: 'target_ally',
      targetAllyId: 'requiem',
      skipResourceFizzle: true,
      hitTarget: {
        enemyId: 'boss_yakuzo',
        absF: 96,
        subF: 0,
        casterId: 'requiem',
        actionId: 'req_ult4',
        maxPriority: 20,
      },
    });
    expect(supRes.meta.elapsedMs).toBeLessThan(FINDER_SINGLE_BUDGET_MS);
    const supTopAll = new Set(supRes.rankings.flatMap((r) => r.crimebrandIds));
    // ファルルは 94F にコア破壊するため「心の早世」(+20% 被ダメ)＋70F権能で「牧者」(+12% 被ダメ) や「裂界深淵」等が上位選出される
    expect(supTopAll.has('early_demise')).toBe(true);
    expect(supTopAll.has('rift_abyss') || supTopAll.has('shepherd')).toBe(true);
    expect(supRes.rankings[0]!.score).toBeGreaterThan(supRes.baseline.score);

    // レクイエム本人側でも 70F 権能連動の深度汚染 [3] が [1,2] 系と組んで上位に現れること
    const reqPotRes = findOptimalCrimebrands({
      dataset: potDataset,
      roster: potDataset.rosters.sample_roster!,
      chart: potDataset.charts.yakuzo_sample!,
      locale: 'ja',
      unitId: 'requiem',
      mode: 'single_hit',
      evaluationScope: 'self',
      skipResourceFizzle: true,
      hitTarget: {
        enemyId: 'boss_yakuzo',
        absF: 96,
        subF: 0,
        casterId: 'requiem',
        actionId: 'req_ult4',
        maxPriority: 20,
      },
    });
    expect(reqPotRes.meta.elapsedMs).toBeLessThan(FINDER_SINGLE_BUDGET_MS);
    const reqPotIds = new Set(reqPotRes.rankings.flatMap((r) => r.crimebrandIds));
    expect(reqPotIds.has('deep_pollution')).toBe(true);
  });

  it('excludes unowned crimebrands from rankings and utilityReferences, preserves unowned baseline comparison, and union-merges with excludeOtherAlliesEquipped', () => {
    const dataset = loadClonedSampleDataset();
    const roster = dataset.rosters.sample_roster!;
    const chart = dataset.charts.yakuzo_sample!;

    // 1. まず全所持で 96F レクイエム単発 1 位セットを確認
    const fullRes = findOptimalCrimebrands({
      dataset,
      roster,
      chart,
      locale: 'ja',
      unitId: 'requiem',
      mode: 'single_hit',
      evaluationScope: 'self',
      hitTarget: {
        enemyId: 'boss_yakuzo',
        absF: 96,
        subF: 0,
        casterId: 'requiem',
        actionId: 'req_ult4',
        maxPriority: 20,
      },
    });
    const top1Ids = fullRes.rankings[0]!.crimebrandIds;
    expect(top1Ids.length).toBeGreaterThan(0);

    // 2. 1位刻印と belltower・tuning_zero を未所持指定するとランキングおよび utilityReferences から完全除外され次善が 1 位へ浮上
    const unownedSet = new Set<string>([...top1Ids, 'belltower', 'tuning_zero']);
    const ownedOnlyRes = findOptimalCrimebrands({
      dataset,
      roster,
      chart,
      locale: 'ja',
      unitId: 'requiem',
      mode: 'single_hit',
      evaluationScope: 'self',
      excludeCrimebrandIds: unownedSet,
      hitTarget: {
        enemyId: 'boss_yakuzo',
        absF: 96,
        subF: 0,
        casterId: 'requiem',
        actionId: 'req_ult4',
        maxPriority: 20,
      },
    });
    expect(ownedOnlyRes.meta.excludedUnownedCount).toBe(unownedSet.size);
    for (const cand of ownedOnlyRes.rankings) {
      for (const id of cand.crimebrandIds) {
        expect(unownedSet.has(id)).toBe(false);
      }
    }
    expect(ownedOnlyRes.utilityReferences.some((u) => unownedSet.has(u.crimebrandId))).toBe(false);
    expect(ownedOnlyRes.rankings[0]!.score).toBeGreaterThan(ownedOnlyRes.baseline.score);
    expect(ownedOnlyRes.rankings[0]!.crimebrandIds).not.toEqual(top1Ids);

    // 3. 重要エッジケース：現行装備（baseline）に未所持刻印 belltower を装着中でも、
    //    baseline 自体は壊さず基準比較用として算出しつつ、ランキングからは除外して代替の手持ち最適解を提案すること
    const dsUnownedBase = loadClonedSampleDataset();
    dsUnownedBase.rosters.sample_roster!.entries.find((e) => e.convict_id === 'requiem')!.crimebrands = [
      'belltower',
    ];
    // 同時に utility 刻印 tuning_zero が装着中でも未所持なら utilityReferences から隠れることも検証
    const dsUnownedUtilBase = loadClonedSampleDataset();
    dsUnownedUtilBase.rosters.sample_roster!.entries.find((e) => e.convict_id === 'requiem')!.crimebrands = [
      'tuning_zero',
    ];

    const unownedBaselineRes = findOptimalCrimebrands({
      dataset: dsUnownedBase,
      roster: dsUnownedBase.rosters.sample_roster!,
      chart: dsUnownedBase.charts.yakuzo_sample!,
      locale: 'ja',
      unitId: 'requiem',
      mode: 'single_hit',
      evaluationScope: 'self',
      excludeCrimebrandIds: new Set(['belltower']),
      skipResourceFizzle: true,
      hitTarget: {
        enemyId: 'boss_yakuzo',
        absF: 96,
        subF: 0,
        casterId: 'requiem',
        actionId: 'req_ult4',
        maxPriority: 20,
      },
    });
    // baseline は belltower の実計算倍率（+40% dmg_up => 29.364192 * 1.4 = 41.1098688）を正確に保持
    expect(unownedBaselineRes.baseline.crimebrandIds).toEqual(['belltower']);
    expect(unownedBaselineRes.baseline.score).toBeCloseTo(29.364192 * 1.4, 3);
    // ランキングには未所持 belltower が一切混入せず、代替の手持ち最適セットが #1 に提案される
    expect(unownedBaselineRes.rankings.length).toBeGreaterThan(0);
    expect(unownedBaselineRes.rankings.some((r) => r.crimebrandIds.includes('belltower'))).toBe(false);
    expect(unownedBaselineRes.rankings[0]!.rank).toBe(1);
    expect(unownedBaselineRes.rankings[0]!.isCurrent).toBe(false);
    expect(unownedBaselineRes.rankings[0]!.deltaScore).toBeCloseTo(
      unownedBaselineRes.rankings[0]!.score - unownedBaselineRes.baseline.score,
      4
    );

    const unownedUtilRes = findOptimalCrimebrands({
      dataset: dsUnownedUtilBase,
      roster: dsUnownedUtilBase.rosters.sample_roster!,
      chart: dsUnownedUtilBase.charts.yakuzo_sample!,
      locale: 'ja',
      unitId: 'requiem',
      mode: 'single_hit',
      evaluationScope: 'self',
      excludeCrimebrandIds: new Set(['tuning_zero']),
      hitTarget: {
        enemyId: 'boss_yakuzo',
        absF: 96,
        subF: 0,
        casterId: 'requiem',
        actionId: 'req_ult4',
        maxPriority: 20,
      },
    });
    expect(unownedUtilRes.baseline.crimebrandIds).toEqual(['tuning_zero']);
    expect(unownedUtilRes.utilityReferences.some((u) => u.crimebrandId === 'tuning_zero')).toBe(false);

    // 4. excludeOtherAlliesEquipped と excludeCrimebrandIds の和集合マージ検証
    const unionDs = loadClonedSampleDataset();
    unionDs.rosters.sample_roster!.entries.find((e) => e.convict_id === 'falulu')!.crimebrands = [
      'embrace_of_the_dead',
    ];
    const unionRes = findOptimalCrimebrands({
      dataset: unionDs,
      roster: unionDs.rosters.sample_roster!,
      chart: unionDs.charts.yakuzo_sample!,
      locale: 'ja',
      unitId: 'requiem',
      mode: 'single_hit',
      evaluationScope: 'self',
      excludeOtherAlliesEquipped: true,
      excludeCrimebrandIds: new Set(['belltower']),
      hitTarget: {
        enemyId: 'boss_yakuzo',
        absF: 96,
        subF: 0,
        casterId: 'requiem',
        actionId: 'req_ult4',
        maxPriority: 20,
      },
    });
    for (const cand of unionRes.rankings) {
      expect(cand.crimebrandIds).not.toContain('embrace_of_the_dead');
      expect(cand.crimebrandIds).not.toContain('belltower');
    }
  });

  it('enforces max_copies by default (excluding other-ally 1-set crimebrands while allowing farmable duplicates, own 1-set, baseline preservation, and opt-out)', () => {
    // 1. 他味方（ファルル）が 1 セット限定（belltower, believer）と常設複数可（embrace_of_the_dead, tuning_zero）を装着しているケース
    const ds1 = loadClonedSampleDataset();
    // ファルルへ 1限定(belltower) + 1限定ユーティリティ(believer: [1], energy) を個別テスト
    ds1.rosters.sample_roster!.entries.find((e) => e.convict_id === 'falulu')!.crimebrands = [
      'belltower',
    ];
    const resDefault = findOptimalCrimebrands({
      dataset: ds1,
      roster: ds1.rosters.sample_roster!,
      chart: ds1.charts.yakuzo_sample!,
      locale: 'ja',
      unitId: 'requiem',
      mode: 'single_hit',
      evaluationScope: 'self',
      hitTarget: {
        enemyId: 'boss_yakuzo',
        absF: 96,
        subF: 0,
        casterId: 'requiem',
        actionId: 'req_ult4',
        maxPriority: 20,
      },
    });
    expect(resDefault.meta.excludedCopyLimitCount).toBe(1);
    const blockedBell = resDefault.rankings.find((r) => r.crimebrandIds.includes('belltower'));
    expect(blockedBell).toBeDefined();
    expect(blockedBell?.isCopyLimitBlocked).toBe(true);
    expect(blockedBell?.availableRank).toBeNull();
    expect(blockedBell?.copyLimitConflicts).toEqual([
      { crimebrandId: 'belltower', holderUnitIds: ['falulu'] },
    ]);
    // 装備可能な通常候補（!isCopyLimitBlocked）が topN 枠（既定 12 件）欠けずに並び、belltower を含まないこと
    const availDefault = resDefault.rankings.filter((r) => !r.isCopyLimitBlocked);
    expect(availDefault).toHaveLength(12);
    expect(availDefault.some((r) => r.crimebrandIds.includes('belltower'))).toBe(false);

    // 1セット限定ユーティリティ刻印（believer: [1], role_tags: energy, max_copies: 1）は他味方装着中も
    // 消去せず copyLimitHolders 付きで参考候補へ保持され、常設刻印 corridor_echo は競合なしで残る
    const dsUtil = loadClonedSampleDataset();
    dsUtil.rosters.sample_roster!.entries.find((e) => e.convict_id === 'falulu')!.crimebrands = [
      'believer',
      'corridor_echo',
    ];
    const resUtil = findOptimalCrimebrands({
      dataset: dsUtil,
      roster: dsUtil.rosters.sample_roster!,
      chart: dsUtil.charts.yakuzo_sample!,
      locale: 'ja',
      unitId: 'requiem',
      mode: 'single_hit',
      evaluationScope: 'self',
      hitTarget: {
        enemyId: 'boss_yakuzo',
        absF: 96,
        subF: 0,
        casterId: 'requiem',
        actionId: 'req_ult4',
        maxPriority: 20,
      },
    });
    expect(resUtil.meta.excludedCopyLimitCount).toBe(1);
    const believerUtil = resUtil.utilityReferences.find((u) => u.crimebrandId === 'believer');
    expect(believerUtil?.copyLimitHolders).toEqual(['falulu']);
    const availUtilRankings = resUtil.rankings.filter((r) => !r.isCopyLimitBlocked);
    expect(availUtilRankings.some((r) => r.crimebrandIds.includes('believer'))).toBe(false);

    // 2. 常設複数所持可刻印（embrace_of_the_dead / tuning_zero）は他味方が装着中でも enforceCopyLimit: true で通常候補に残る
    const dsFarmable = loadClonedSampleDataset();
    dsFarmable.rosters.sample_roster!.entries.find((e) => e.convict_id === 'falulu')!.crimebrands = [
      'embrace_of_the_dead',
    ];
    const resFarmable = findOptimalCrimebrands({
      dataset: dsFarmable,
      roster: dsFarmable.rosters.sample_roster!,
      chart: dsFarmable.charts.yakuzo_sample!,
      locale: 'ja',
      unitId: 'requiem',
      mode: 'single_hit',
      evaluationScope: 'self',
      skipResourceFizzle: true,
      hitTarget: {
        enemyId: 'boss_yakuzo',
        absF: 96,
        subF: 0,
        casterId: 'requiem',
        actionId: 'req_ult4',
        maxPriority: 20,
      },
    });
    expect(resFarmable.meta.excludedCopyLimitCount).toBe(0);
    expect(
      resFarmable.rankings.some(
        (r) => !r.isCopyLimitBlocked && r.crimebrandIds.includes('embrace_of_the_dead')
      )
    ).toBe(true);

    // 3. 対象キャラ本人のみが 1 セット限定（belltower）を装着中で他味方は未装着 -> 通常候補およびランキングに残る
    const dsSelf = loadClonedSampleDataset();
    dsSelf.rosters.sample_roster!.entries.find((e) => e.convict_id === 'requiem')!.crimebrands = [
      'belltower',
    ];
    const resSelf = findOptimalCrimebrands({
      dataset: dsSelf,
      roster: dsSelf.rosters.sample_roster!,
      chart: dsSelf.charts.yakuzo_sample!,
      locale: 'ja',
      unitId: 'requiem',
      mode: 'single_hit',
      evaluationScope: 'self',
      hitTarget: {
        enemyId: 'boss_yakuzo',
        absF: 96,
        subF: 0,
        casterId: 'requiem',
        actionId: 'req_ult4',
        maxPriority: 20,
      },
    });
    expect(resSelf.meta.excludedCopyLimitCount).toBe(0);
    expect(
      resSelf.rankings.some((r) => !r.isCopyLimitBlocked && r.crimebrandIds.includes('belltower'))
    ).toBe(true);

    // 4. 本人と他味方の双方がすでに max_copies: 1（belltower）を重複装着している場合：
    //    baseline スコアは壊さず維持しつつ、重複行は isCopyLimitBlocked としてグレーアウト保持し、
    //    装備可能な代替最適セットも topN 枠欠けずに提案する
    const dsOverlap = loadClonedSampleDataset();
    dsOverlap.rosters.sample_roster!.entries.find((e) => e.convict_id === 'requiem')!.crimebrands = [
      'belltower',
    ];
    dsOverlap.rosters.sample_roster!.entries.find((e) => e.convict_id === 'falulu')!.crimebrands = [
      'belltower',
    ];
    const resOverlap = findOptimalCrimebrands({
      dataset: dsOverlap,
      roster: dsOverlap.rosters.sample_roster!,
      chart: dsOverlap.charts.yakuzo_sample!,
      locale: 'ja',
      unitId: 'requiem',
      mode: 'single_hit',
      evaluationScope: 'self',
      skipResourceFizzle: true,
      hitTarget: {
        enemyId: 'boss_yakuzo',
        absF: 96,
        subF: 0,
        casterId: 'requiem',
        actionId: 'req_ult4',
        maxPriority: 20,
      },
    });
    expect(resOverlap.meta.excludedCopyLimitCount).toBe(1);
    expect(resOverlap.baseline.crimebrandIds).toEqual(['belltower']);
    expect(resOverlap.baseline.score).toBeCloseTo(29.364192 * 1.4, 3);
    const overlapBell = resOverlap.rankings.find((r) => r.crimebrandIds.includes('belltower'));
    expect(overlapBell?.isCopyLimitBlocked).toBe(true);
    expect(overlapBell?.availableRank).toBeNull();
    const overlapAvail = resOverlap.rankings.filter((r) => !r.isCopyLimitBlocked);
    expect(overlapAvail).toHaveLength(12);
    expect(overlapAvail.some((r) => r.crimebrandIds.includes('belltower'))).toBe(false);

    // 5. enforceCopyLimit: false で 1 セット制限制約を解除できること
    const resRelaxed = findOptimalCrimebrands({
      dataset: ds1,
      roster: ds1.rosters.sample_roster!,
      chart: ds1.charts.yakuzo_sample!,
      locale: 'ja',
      unitId: 'requiem',
      mode: 'single_hit',
      evaluationScope: 'self',
      enforceCopyLimit: false,
      hitTarget: {
        enemyId: 'boss_yakuzo',
        absF: 96,
        subF: 0,
        casterId: 'requiem',
        actionId: 'req_ult4',
        maxPriority: 20,
      },
    });
    expect(resRelaxed.meta.excludedCopyLimitCount).toBe(0);
    expect(
      resRelaxed.rankings.some(
        (r) => !r.isCopyLimitBlocked && r.crimebrandIds.includes('belltower')
      )
    ).toBe(true);
  });

  it('shows copy-limit-blocked belltower greyed-out without reducing topN for self Falulu, and ranks belltower #1 available when Falulu is Assist', () => {
    // 1. 自前レクイエムが belltower (max_copies: 1) を装備中に自前ファルルを検索（92F/94F ファルル専属チャート全体）
    const selfDs = loadClonedSampleDataset();
    selfDs.rosters.sample_roster!.entries.find((e) => e.convict_id === 'requiem')!.crimebrands = [
      'belltower',
    ];
    selfDs.rosters.sample_roster!.entries.find((e) => e.convict_id === 'falulu')!.crimebrands = [];

    const topN = 10;
    const selfRes = findOptimalCrimebrands({
      dataset: selfDs,
      roster: selfDs.rosters.sample_roster!,
      chart: selfDs.charts.yakuzo_sample!,
      locale: 'ja',
      unitId: 'falulu',
      mode: 'chart_total',
      evaluationScope: 'self',
      topN,
      skipResourceFizzle: true,
    });

    // belltower がスコア上位にグレーアウト行（isCopyLimitBlocked: true, availableRank: null）として出現
    const bellSelf = selfRes.rankings.find(
      (r) => r.crimebrandIds.length === 1 && r.crimebrandIds[0] === 'belltower'
    );
    expect(bellSelf).toBeDefined();
    expect(bellSelf?.isCopyLimitBlocked).toBe(true);
    expect(bellSelf?.availableRank).toBeNull();
    expect(bellSelf?.copyLimitConflicts).toEqual([
      { crimebrandId: 'belltower', holderUnitIds: ['requiem'] },
    ]);
    expect(selfRes.meta.excludedCopyLimitCount).toBe(1);
    expect(selfRes.meta.copyLimitBlockedCandidateCount).toBeGreaterThanOrEqual(1);

    // 装備可能な通常候補（!isCopyLimitBlocked）は topN 件欠けずに標準競技順位（同率タイ対応）で並ぶ
    const availableSelf = selfRes.rankings.filter((r) => !r.isCopyLimitBlocked);
    expect(availableSelf).toHaveLength(topN);
    expect(availableSelf[0]?.availableRank).toBe(1);
    for (let i = 1; i < availableSelf.length; i += 1) {
      const prev = availableSelf[i - 1]!;
      const cur = availableSelf[i]!;
      if (Math.abs(cur.score - prev.score) <= 1e-4) {
        expect(cur.availableRank).toBe(prev.availableRank);
      } else {
        expect(cur.availableRank).toBe(i + 1);
      }
    }
    // 全体ランキングはスコア降順を維持していること
    for (let i = 1; i < selfRes.rankings.length; i += 1) {
      expect(selfRes.rankings[i - 1]!.score).toBeGreaterThanOrEqual(
        selfRes.rankings[i]!.score - 1e-9
      );
    }

    // 2. ファルルを助戦 (owner_id: 'assist:falulu') にすると別在庫プール扱いになり、
    //    自前レクイエムが belltower を装備中でもブロックされず通常 1 位 (availableRank: 1) で選出される
    const assistDs = loadClonedSampleDataset();
    assistDs.rosters.sample_roster!.entries.find((e) => e.convict_id === 'requiem')!.crimebrands = [
      'belltower',
    ];
    const assistFalulu = assistDs.rosters.sample_roster!.entries.find(
      (e) => e.convict_id === 'falulu'
    )!;
    assistFalulu.owner_id = 'assist:falulu';
    assistFalulu.crimebrands = [];

    const assistRes = findOptimalCrimebrands({
      dataset: assistDs,
      roster: assistDs.rosters.sample_roster!,
      chart: assistDs.charts.yakuzo_sample!,
      locale: 'ja',
      unitId: 'falulu',
      mode: 'chart_total',
      evaluationScope: 'self',
      topN,
      skipResourceFizzle: true,
    });

    expect(assistRes.meta.excludedCopyLimitCount).toBe(0);
    expect(assistRes.meta.copyLimitBlockedCandidateCount).toBe(0);
    expect(assistRes.rankings).toHaveLength(topN);
    expect(assistRes.rankings[0]?.crimebrandIds).toEqual(['belltower']);
    expect(assistRes.rankings[0]?.isCopyLimitBlocked).toBe(false);
    expect(assistRes.rankings[0]?.availableRank).toBe(1);
    expect(assistRes.rankings[0]?.copyLimitConflicts).toBeUndefined();
  });

  it('evaluates scoreMetric=estimated_damage + includeCrimebrandSlotStats=true across all 104 crimebrands with 100% fast-path parity and high-DEF slot ATK% sensitivity', () => {
    const dataset = loadClonedSampleDataset();
    const reqEntry = dataset.rosters.sample_roster!.entries.find(
      (e) => e.convict_id === 'requiem'
    )!;
    reqEntry.level = 90;
    reqEntry.overflow_level = 3; // 眼目の鍵 3 (+10% 緑値)

    // 高防御環境（MDF=700）＋部位ステ合算で全 104 刻印を推定実ダメージ基準で探索
    const finderRes = findOptimalCrimebrands({
      dataset,
      roster: dataset.rosters.sample_roster!,
      chart: dataset.charts.yakuzo_sample!,
      locale: 'ja',
      unitId: 'requiem',
      mode: 'single_hit',
      evaluationScope: 'self',
      scoreMetric: 'estimated_damage',
      includeCrimebrandSlotStats: true,
      enemyMdfOverride: 700,
      hitTarget: {
        enemyId: 'boss_yakuzo',
        absF: 96,
        subF: 0,
        casterId: 'requiem',
        actionId: 'req_ult4',
        maxPriority: 20,
      },
      topN: 8,
    });

    expect(finderRes.scoreMetric).toBe('estimated_damage');
    expect(finderRes.includeCrimebrandSlotStats).toBe(true);
    expect(finderRes.baseline.estimatedDamage).not.toBeNull();
    expect(finderRes.baseline.score).toBeCloseTo(finderRes.baseline.estimatedDamage!, 2);
    expect(finderRes.rankings.length).toBeGreaterThan(0);
    expect(finderRes.meta.fastPathCount).toBeGreaterThan(0);

    // 上位 5 件すべてについて、手動フル再シミュレーション結果と推定実ダメージ・倍率が 100% 完全一致することをロック
    for (const cand of finderRes.rankings.slice(0, 5)) {
      const manualDs = loadClonedSampleDataset();
      const manualReq = manualDs.rosters.sample_roster!.entries.find(
        (e) => e.convict_id === 'requiem'
      )!;
      manualReq.level = 90;
      manualReq.overflow_level = 3;
      manualReq.crimebrands = [...cand.crimebrandIds];

      const manualSim = buildTimeline(manualDs, 'yakuzo_sample');
      const manualSnap = getStateAt(manualSim, 96, 0, { maxPriority: 20 });
      const manualBd = evaluateDamageBreakdown(
        manualSnap,
        manualDs.rules,
        manualDs,
        'requiem',
        'req_ult4',
        'boss_yakuzo',
        {
          includeCrimebrandSlotStats: true,
          enemyMdfOverride: 700,
        }
      );

      expect(cand.estimatedDamage).toBeCloseTo(manualBd.estimatedDamage!, 2);
      expect(cand.score).toBeCloseTo(manualBd.estimatedDamage!, 2);
      expect(cand.multiplierScore).toBeCloseTo(manualBd.totalEffectiveMultiplier, 5);
    }

    // 高防御下で部位 I ATK+6% を持つ刻印を slot_stats 込みで評価した場合、slot_stats 無しより明確に高スコアとなること
    const finderNoSlots = findOptimalCrimebrands({
      dataset,
      roster: dataset.rosters.sample_roster!,
      chart: dataset.charts.yakuzo_sample!,
      locale: 'ja',
      unitId: 'requiem',
      mode: 'single_hit',
      evaluationScope: 'self',
      scoreMetric: 'estimated_damage',
      includeCrimebrandSlotStats: false,
      enemyMdfOverride: 700,
      hitTarget: {
        enemyId: 'boss_yakuzo',
        absF: 96,
        subF: 0,
        casterId: 'requiem',
        actionId: 'req_ult4',
        maxPriority: 20,
      },
      topN: 8,
    });
    expect(finderRes.rankings[0]!.estimatedDamage!).toBeGreaterThan(
      finderNoSlots.rankings[0]!.estimatedDamage!
    );
  });

  it('ranks Murky Cavern + Oasis at the top for Lichen in high-MDF 6-unit team_total & target_ally (Requiem) search with exact manual parity and < 500ms speed', () => {
    const dataset = loadClonedSampleDataset();
    const roster = dataset.rosters.yakuzo_requiem6_roster!;
    const chart = dataset.charts.yakuzo_requiem6_sample!;

    // 1. team_total（MDF=800 高防御環境で離塵の最適刻印を全104刻印から探索）
    const t0 = performance.now();
    const teamRes = findOptimalCrimebrands({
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
      topN: 12,
    });
    const teamElapsed = performance.now() - t0;

    expect(teamElapsed).toBeLessThan(FINDER_SINGLE_BUDGET_MS);
    expect(teamRes.baseline.estimatedDamage).not.toBeNull();
    // 暗濁の洞窟 + オアシスの組み合わせが上位ランキング（Top 5 以内）に必ず浮上すること
    const teamComboRank = teamRes.rankings.findIndex(
      (r) =>
        !r.isCopyLimitBlocked &&
        r.crimebrandIds.includes('murky_cavern') &&
        r.crimebrandIds.includes('oasis')
    );
    expect(teamComboRank).toBeGreaterThanOrEqual(0);
    expect(teamComboRank).toBeLessThan(5);
    const teamCombo = teamRes.rankings[teamComboRank]!;
    expect(teamCombo.score).toBeGreaterThan(teamRes.baseline.score);
    // 効果理由リストへ減防（オアシス）と装備者MDF連動（暗濁の洞窟）が表示されること
    expect(teamCombo.activeHighlights.some((h) => h.includes('オアシス') && h.includes('敵MDF'))).toBe(
      true
    );
    expect(teamCombo.activeHighlights.some((h) => h.includes('暗濁の洞窟'))).toBe(true);

    // 上位 3 件＋暗濁＆オアシス候補が手動フル再シミュレーション結果と小数点以下まで完全一致すること
    const toVerify = Array.from(new Set([...teamRes.rankings.slice(0, 3), teamCombo]));
    for (const cand of toVerify) {
      const manualDs = loadClonedSampleDataset();
      manualDs.rosters.yakuzo_requiem6_roster!.entries.find(
        (e) => e.convict_id === 'lichen'
      )!.crimebrands = [...cand.crimebrandIds];
      const manualSim = buildTimeline(manualDs, 'yakuzo_requiem6_sample', 'ja');
      const manualLedger = buildDamageLedger(manualSim, manualDs.rules, manualDs, 'ja', {
        includeCrimebrandSlotStats: true,
        enemyMdfOverride: 800,
      });
      const expectedDmg = manualLedger.hits.reduce((acc, h) => acc + (h.estimatedDamage ?? 0), 0);
      const expectedMult = manualLedger.hits.reduce((acc, h) => acc + h.effectiveMultiplier, 0);
      expect(cand.estimatedDamage).toBeCloseTo(expectedDmg, 1);
      expect(cand.score).toBeCloseTo(expectedDmg, 1);
      expect(cand.multiplierScore).toBeCloseTo(expectedMult, 4);
    }

    // 2. target_ally = レクイエム（高防御 MDF=800 で離塵の支援刻印を探索）
    const t1 = performance.now();
    const targetRes = findOptimalCrimebrands({
      dataset,
      roster,
      chart,
      locale: 'ja',
      unitId: 'lichen',
      mode: 'chart_total',
      evaluationScope: 'target_ally',
      targetAllyId: 'requiem',
      scoreMetric: 'estimated_damage',
      includeCrimebrandSlotStats: true,
      enemyMdfOverride: 800,
      topN: 12,
    });
    const targetElapsed = performance.now() - t1;

    expect(targetElapsed).toBeLessThan(FINDER_SINGLE_BUDGET_MS);
    const targetComboRank = targetRes.rankings.findIndex(
      (r) =>
        !r.isCopyLimitBlocked &&
        r.crimebrandIds.includes('murky_cavern') &&
        r.crimebrandIds.includes('oasis')
    );
    expect(targetComboRank).toBeGreaterThanOrEqual(0);
    expect(targetComboRank).toBeLessThan(5);
    expect(targetRes.rankings[targetComboRank]!.score).toBeGreaterThan(targetRes.baseline.score);
  });

  it('filters dead energy/atk_speed/normal-attack crimebrands via 2-axis resource & convict aptitude metadata (Lichen, Celine, Immortal hybrid vs M-only)', () => {
    const dataset = loadClonedSampleDataset();
    const roster = dataset.rosters.yakuzo_requiem6_roster!;
    const chart = dataset.charts.yakuzo_requiem6_sample!;

    // 1. 離塵（ult_resource: inspiration, no_normal_attack: true, ignores_attack_speed: true）
    const lichenRes = findOptimalCrimebrands({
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
      assumeConditionalTriggers: true,
    });
    const lichenUtilIds = lichenRes.utilityReferences.map((u) => u.crimebrandId);
    expect(lichenUtilIds).not.toContain('corridor_echo');
    expect(lichenUtilIds).not.toContain('tuning_zero');
    expect(lichenUtilIds).not.toContain('hope');
    expect(lichenUtilIds).not.toContain('otherworld_phantom_flower');
    expect(lichenUtilIds).not.toContain('singularity');
    // 発動仮定 ON でも no_normal_attack の離塵に対して通常攻撃起点（soul_rift）は仮定発火しない
    for (const cand of lichenRes.rankings) {
      if (cand.crimebrandIds.includes('soul_rift')) {
        expect(cand.assumedDetails?.some((d) => d.crimebrandId === 'soul_rift')).toBe(false);
      }
    }

    // 2. シーリン（ult_resource: mark）：通常 EG 参考刻印を自動除外
    const celineRes = findOptimalCrimebrands({
      dataset,
      roster,
      chart,
      locale: 'ja',
      unitId: 'celine',
      mode: 'chart_total',
      evaluationScope: 'team_total',
      scoreMetric: 'estimated_damage',
      includeCrimebrandSlotStats: true,
    });
    const celineUtilIds = celineRes.utilityReferences.map((u) => u.crimebrandId);
    expect(celineUtilIds).not.toContain('corridor_echo');
    expect(celineUtilIds).not.toContain('tuning_zero');
    expect(celineUtilIds).not.toContain('hope');

    // 3. 合成テスト：不朽・併用型（ult_resource: 'energy', secondary_resources: ['m_value']）vs M値単独型（ult_resource: 'm_value'）
    const hybridDs = loadClonedSampleDataset();
    hybridDs.convicts.falulu!.ult_resource = 'energy';
    hybridDs.convicts.falulu!.secondary_resources = ['m_value'];
    expect(usesStandardEnergy(hybridDs.convicts.falulu)).toBe(true);
    expect(usesResource(hybridDs.convicts.falulu, 'energy')).toBe(true);
    expect(usesResource(hybridDs.convicts.falulu, 'm_value')).toBe(true);

    const hybridRes = findOptimalCrimebrands({
      dataset: hybridDs,
      roster: hybridDs.rosters.sample_roster!,
      chart: hybridDs.charts.yakuzo_sample!,
      locale: 'ja',
      unitId: 'falulu',
      mode: 'chart_total',
      evaluationScope: 'self',
    });
    expect(
      hybridRes.utilityReferences.some(
        (u) => u.crimebrandId === 'corridor_echo' || u.crimebrandId === 'tuning_zero'
      )
    ).toBe(true);

    const mOnlyDs = loadClonedSampleDataset();
    mOnlyDs.convicts.falulu!.ult_resource = 'm_value';
    mOnlyDs.convicts.falulu!.secondary_resources = [];
    expect(usesStandardEnergy(mOnlyDs.convicts.falulu)).toBe(false);
    expect(usesResource(mOnlyDs.convicts.falulu, 'm_value')).toBe(true);
    expect(usesResource(mOnlyDs.convicts.falulu, 'energy')).toBe(false);

    const mOnlyRes = findOptimalCrimebrands({
      dataset: mOnlyDs,
      roster: mOnlyDs.rosters.sample_roster!,
      chart: mOnlyDs.charts.yakuzo_sample!,
      locale: 'ja',
      unitId: 'falulu',
      mode: 'chart_total',
      evaluationScope: 'self',
    });
    const mOnlyUtilIds = mOnlyRes.utilityReferences.map((u) => u.crimebrandId);
    expect(mOnlyUtilIds).not.toContain('corridor_echo');
    expect(mOnlyUtilIds).not.toContain('tuning_zero');
    expect(mOnlyUtilIds).not.toContain('hope');
  });

  it('collapses zero-delta remainder-slot padding into minimal core with freeSlots and assigns Standard Competition Ranking (1, 1, 3)', () => {
    // 1. 高防御離塵（assumeConditionalTriggers: false）で murky_cavern + oasis の増分ゼロ枠 III パディングが 1 件へ代表集約されること
    const dataset = loadClonedSampleDataset();
    const roster = dataset.rosters.yakuzo_requiem6_roster!;
    const chart = dataset.charts.yakuzo_requiem6_sample!;

    const strictLichen = findOptimalCrimebrands({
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
      assumeConditionalTriggers: false,
      topN: 12,
    });

    const coreMatch = strictLichen.rankings.find(
      (r) =>
        !r.isCopyLimitBlocked &&
        r.crimebrandIds.length === 2 &&
        r.crimebrandIds.includes('murky_cavern') &&
        r.crimebrandIds.includes('oasis')
    );
    expect(coreMatch).toBeDefined();
    expect(coreMatch?.freeSlots).toEqual([3]);

    // 同一スコアの枠 III パディング（murky_cavern + oasis + 余り枠）が代表コアと並存して上位を埋め尽くしていないこと
    const redundantPaddings = strictLichen.rankings.filter(
      (r) =>
        !r.isCopyLimitBlocked &&
        r.crimebrandIds.length === 3 &&
        r.crimebrandIds.includes('murky_cavern') &&
        r.crimebrandIds.includes('oasis') &&
        Math.abs(r.score - coreMatch!.score) <= 1e-4
    );
    expect(redundantPaddings).toHaveLength(0);

    // 2. 標準競技順位（1, 1, 3, ...）：完全同点の別構成 2 つ＋下位 1 つで 1, 1, 3 となること
    const tieDs = loadClonedSampleDataset();
    tieDs.crimebrands = {
      tie_a: makeCrimebrand({
        id: 'tie_a',
        slots: [1, 2, 3],
        modifiers: [{ id: 'm_tie_a', label: 'A +30%', scope: 'self', bucket: 'dmg_up', value: 0.3 }],
      }),
      tie_b: makeCrimebrand({
        id: 'tie_b',
        slots: [1, 2, 3],
        modifiers: [{ id: 'm_tie_b', label: 'B +30%', scope: 'self', bucket: 'atk_pct', value: 0.3 }],
      }),
      third_c: makeCrimebrand({
        id: 'third_c',
        slots: [1, 2, 3],
        modifiers: [{ id: 'm_third_c', label: 'C +10%', scope: 'self', bucket: 'dmg_up', value: 0.1 }],
      }),
    };
    const tieRes = findOptimalCrimebrands({
      dataset: tieDs,
      roster: tieDs.rosters.sample_roster!,
      chart: tieDs.charts.yakuzo_sample!,
      locale: 'ja',
      unitId: 'requiem',
      mode: 'single_hit',
      evaluationScope: 'self',
      hitTarget: {
        enemyId: 'boss_yakuzo',
        absF: 96,
        subF: 0,
        casterId: 'requiem',
        actionId: 'req_ult4',
        maxPriority: 20,
      },
    });
    expect(tieRes.rankings[0]?.availableRank).toBe(1);
    expect(tieRes.rankings[1]?.availableRank).toBe(1);
    expect(tieRes.rankings[2]?.availableRank).toBe(3);
    expect(tieRes.rankings[0]?.score).toBeCloseTo(tieRes.rankings[1]!.score, 4);
    expect(tieRes.rankings[2]!.score).toBeLessThan(tieRes.rankings[0]!.score);
  });

  it('elevates Murky Cavern + Oasis + End of the Road with assumedRequirements=[move] when assumeConditionalTriggers=true (< 500ms), drops [move] when chart has real move, and reports conditionalPotentials when OFF', () => {
    const dataset = loadClonedSampleDataset();
    const roster = dataset.rosters.yakuzo_requiem6_roster!;
    const chart = dataset.charts.yakuzo_requiem6_sample!;

    // 1. 移動なしチャート + assumeConditionalTriggers: true -> 暗濁の洞窟 + オアシス + 道の果てが ['move'] 付きで 1 位帯へ浮上 (< 500ms)
    const t0 = performance.now();
    const assumedRes = findOptimalCrimebrands({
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
      assumeConditionalTriggers: true,
      topN: 12,
    });
    const elapsed = performance.now() - t0;

    expect(elapsed).toBeLessThan(FINDER_SINGLE_BUDGET_MS);
    expect(assumedRes.assumeConditionalTriggers).toBe(true);
    const eorTrio = assumedRes.rankings.find(
      (r) =>
        !r.isCopyLimitBlocked &&
        r.crimebrandIds.includes('murky_cavern') &&
        r.crimebrandIds.includes('oasis') &&
        r.crimebrandIds.includes('end_of_the_road')
    );
    expect(eorTrio).toBeDefined();
    // 服従度 100% 白値加算の反映により全員の白値 ATK が上昇したことで、固定減防（暗濁+オアシス）と乗算デバフ（心の早世）が僅差で競合し上位 2 位以内へ浮上
    expect(eorTrio?.availableRank).toBeLessThanOrEqual(2);
    expect(eorTrio?.assumedRequirements).toEqual(['move']);
    expect(eorTrio?.assumedDetails).toEqual([
      { crimebrandId: 'end_of_the_road', requirements: ['move'] },
    ]);

    // 2. チャートへ実移動を追加すると、道の果ては実発火扱いとなり assumedRequirements に 'move' が付かないこと
    const movedDs = loadClonedSampleDataset();
    movedDs.charts.yakuzo_requiem6_sample!.commands.push({
      id: 'cmd_real_move_req',
      input_f: 85,
      sub_f: 0,
      actor: 'requiem',
      action_id: 'move',
      purpose: 'reposition',
      target_pos: { x: 3, y: 1 },
      depends_on: [],
      tier: 'optimize',
    });
    const movedRes = findOptimalCrimebrands({
      dataset: movedDs,
      roster: movedDs.rosters.yakuzo_requiem6_roster!,
      chart: movedDs.charts.yakuzo_requiem6_sample!,
      locale: 'ja',
      unitId: 'lichen',
      mode: 'chart_total',
      evaluationScope: 'team_total',
      scoreMetric: 'estimated_damage',
      includeCrimebrandSlotStats: true,
      enemyMdfOverride: 800,
      assumeConditionalTriggers: true,
      topN: 12,
    });
    const movedEorTrio = movedRes.rankings.find(
      (r) =>
        !r.isCopyLimitBlocked &&
        r.crimebrandIds.includes('murky_cavern') &&
        r.crimebrandIds.includes('oasis') &&
        r.crimebrandIds.includes('end_of_the_road')
    );
    expect(movedEorTrio).toBeDefined();
    expect(movedEorTrio?.assumedRequirements ?? []).not.toContain('move');

    // 3. 発動仮定 OFF（厳密チャート実測モード）時：移動なしチャートで conditionalPotentials に end_of_the_road (['move']) が提示されること
    const offRes = findOptimalCrimebrands({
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
      assumeConditionalTriggers: false,
      topN: 12,
    });
    expect(offRes.assumeConditionalTriggers).toBe(false);
    expect(offRes.conditionalPotentials).toBeDefined();
    const eorPotential = offRes.conditionalPotentials?.find(
      (p) => p.crimebrandId === 'end_of_the_road'
    );
    expect(eorPotential).toBeDefined();
    expect(eorPotential?.requiredActions).toEqual(['move']);
    expect(eorPotential?.potentialDeltaPct).toBeGreaterThan(0);
  });
});

describe('Crimebrand Finder — core-break effect exclusion (0-core burst) & 4-way damage affinity filter (v0.19.3)', () => {
  it('classifies all 104 crimebrands accurately for core-break dependency and 4-way damage affinity', () => {
    const dataset = loadClonedSampleDataset();
    const allCbs = Object.values(dataset.crimebrands);
    expect(allCbs).toHaveLength(104);

    // Core-break dependency classification
    const cbCounts = { core_break_only: 0, hybrid: 0, none: 0 };
    for (const cb of allCbs) {
      cbCounts[classifyCrimebrandCoreBreakDependency(cb)] += 1;
    }
    expect(cbCounts.core_break_only).toBe(9);
    expect(cbCounts.hybrid).toBe(1);
    expect(cbCounts.none).toBe(94);
    expect(cbCounts.core_break_only + cbCounts.hybrid + cbCounts.none).toBe(104);

    expect(classifyCrimebrandCoreBreakDependency(dataset.crimebrands.early_demise!)).toBe('core_break_only');
    expect(classifyCrimebrandCoreBreakDependency(dataset.crimebrands.embrace_of_the_dead!)).toBe('core_break_only');
    expect(classifyCrimebrandCoreBreakDependency(dataset.crimebrands.golden_city!)).toBe('core_break_only');
    expect(classifyCrimebrandCoreBreakDependency(dataset.crimebrands.paradise_regained!)).toBe('core_break_only');
    expect(classifyCrimebrandCoreBreakDependency(dataset.crimebrands.city_of_nonexistence!)).toBe('hybrid');
    expect(classifyCrimebrandCoreBreakDependency(dataset.crimebrands.belltower!)).toBe('none');
    expect(classifyCrimebrandCoreBreakDependency(dataset.crimebrands.oasis!)).toBe('none');

    // Synthetic target.is_broken condition support
    const synCoreOnly = makeCrimebrand({
      id: 'syn_is_broken_only',
      modifiers: [
        { id: 'm_sb', label: 'Broken', scope: 'self', bucket: 'dmg_up', value: 0.3, condition: 'target.is_broken' },
      ],
    });
    const synHybrid = makeCrimebrand({
      id: 'syn_is_broken_hybrid',
      modifiers: [
        { id: 'm_sb1', label: 'Broken', scope: 'self', bucket: 'dmg_up', value: 0.2, condition: 'target.is_broken' },
        { id: 'm_sb2', label: 'Always', scope: 'self', bucket: 'atk_pct', value: 0.1 },
      ],
    });
    expect(classifyCrimebrandCoreBreakDependency(synCoreOnly)).toBe('core_break_only');
    expect(classifyCrimebrandCoreBreakDependency(synHybrid)).toBe('hybrid');

    // 4-way damage affinity classification
    const affCounts = { physical_only: 0, magic_only: 0, true_only: 0, universal: 0 };
    for (const cb of allCbs) {
      affCounts[classifyCrimebrandDamageAffinity(cb)] += 1;
    }
    expect(affCounts.physical_only).toBe(10);
    // break_cause_set_effect（因を破り果を定める）の汎用クリ率/クリダメ効果接続により universal へ正当分類（magic_only: 14 -> 13, universal: 76 -> 77）
    expect(affCounts.magic_only).toBe(13);
    expect(affCounts.true_only).toBe(4);
    expect(affCounts.universal).toBe(77);
    expect(
      affCounts.physical_only + affCounts.magic_only + affCounts.true_only + affCounts.universal
    ).toBe(104);

    expect(classifyCrimebrandDamageAffinity(dataset.crimebrands.soul_rift!)).toBe('physical_only');
    expect(classifyCrimebrandDamageAffinity(dataset.crimebrands.beneath_the_false_face!)).toBe('physical_only');
    expect(classifyCrimebrandDamageAffinity(dataset.crimebrands.into_the_fire!)).toBe('physical_only');
    expect(classifyCrimebrandDamageAffinity(dataset.crimebrands.oasis!)).toBe('magic_only');
    expect(classifyCrimebrandDamageAffinity(dataset.crimebrands.end_of_the_road!)).toBe('magic_only');
    expect(classifyCrimebrandDamageAffinity(dataset.crimebrands.darkest_light!)).toBe('magic_only');
    expect(classifyCrimebrandDamageAffinity(dataset.crimebrands.city_of_nonexistence!)).toBe('magic_only');
    expect(classifyCrimebrandDamageAffinity(dataset.crimebrands.rift_abyss!)).toBe('magic_only');
    expect(classifyCrimebrandDamageAffinity(dataset.crimebrands.bloom_in_ashes!)).toBe('true_only');
    expect(classifyCrimebrandDamageAffinity(dataset.crimebrands.belltower!)).toBe('universal');
    expect(classifyCrimebrandDamageAffinity(dataset.crimebrands.justice!)).toBe('universal');
    expect(classifyCrimebrandDamageAffinity(dataset.crimebrands.nightmare_revelation!)).toBe('universal');
    expect(classifyCrimebrandDamageAffinity(dataset.crimebrands.shepherd!)).toBe('universal');

    expect(matchesCrimebrandDamageTypeFilter(dataset.crimebrands.soul_rift!, 'physical')).toBe(true);
    expect(matchesCrimebrandDamageTypeFilter(dataset.crimebrands.soul_rift!, 'magic')).toBe(false);
    expect(matchesCrimebrandDamageTypeFilter(dataset.crimebrands.soul_rift!, 'true')).toBe(false);
    expect(matchesCrimebrandDamageTypeFilter(dataset.crimebrands.oasis!, 'magic')).toBe(true);
    expect(matchesCrimebrandDamageTypeFilter(dataset.crimebrands.oasis!, 'physical')).toBe(false);
    expect(matchesCrimebrandDamageTypeFilter(dataset.crimebrands.oasis!, 'true')).toBe(false);
    expect(matchesCrimebrandDamageTypeFilter(dataset.crimebrands.bloom_in_ashes!, 'true')).toBe(true);
    expect(matchesCrimebrandDamageTypeFilter(dataset.crimebrands.bloom_in_ashes!, 'physical')).toBe(false);
    expect(matchesCrimebrandDamageTypeFilter(dataset.crimebrands.bloom_in_ashes!, 'magic')).toBe(false);
    expect(matchesCrimebrandDamageTypeFilter(dataset.crimebrands.belltower!, 'true')).toBe(true);
  });

  it('excludes core_break_only crimebrands while keeping hybrid city_of_nonexistence evaluated via non-break magic pen only, and suppresses core_break assumptions', () => {
    // 1. Direct breakdown verification: city_of_nonexistence with 3 potestas casts on broken boss_yakuzo (96F, MDF 800)
    const directDs = loadClonedSampleDataset();
    directDs.charts.yakuzo_sample!.commands.unshift(
      {
        id: 'cmd_emp_10',
        input_f: 10,
        sub_f: 0,
        actor: 'chief',
        action_id: 'empower',
        purpose: 'action',
        target_unit: 'requiem',
        depends_on: [],
        tier: 'core',
      },
      {
        id: 'cmd_emp_30',
        input_f: 30,
        sub_f: 0,
        actor: 'chief',
        action_id: 'empower',
        purpose: 'action',
        target_unit: 'requiem',
        depends_on: [],
        tier: 'core',
      },
      {
        id: 'cmd_emp_50',
        input_f: 50,
        sub_f: 0,
        actor: 'chief',
        action_id: 'empower',
        purpose: 'action',
        target_unit: 'requiem',
        depends_on: [],
        tier: 'core',
      }
    );

    const baseSim = buildTimeline(directDs, 'yakuzo_sample', 'ja', { skipResourceFizzle: true });
    const baseState96 = getStateAt(baseSim, 96, 0, { maxPriority: 20, locale: 'ja' });
    const baseBd = evaluateDamageBreakdown(
      baseState96,
      directDs.rules,
      directDs,
      'requiem',
      'req_ult4',
      'boss_yakuzo',
      { locale: 'ja', enemyMdfOverride: 600, includeCrimebrandSlotStats: false }
    );

    // Equip city_of_nonexistence on Falulu (team scope: +1.5%/stack magic pen + +2.5%/stack broken dmg)
    directDs.rosters.sample_roster!.entries.find((e) => e.convict_id === 'falulu')!.crimebrands = [
      'city_of_nonexistence',
    ];
    const citySim = buildTimeline(directDs, 'yakuzo_sample', 'ja', { skipResourceFizzle: true });
    const cityState96 = getStateAt(citySim, 96, 0, { maxPriority: 20, locale: 'ja' });

    const bdWithBreak = evaluateDamageBreakdown(
      cityState96,
      directDs.rules,
      directDs,
      'requiem',
      'req_ult4',
      'boss_yakuzo',
      {
        locale: 'ja',
        enemyMdfOverride: 600,
        includeCrimebrandSlotStats: false,
        ignoreCoreBreakEffects: false,
      }
    );
    const bdNoBreak = evaluateDamageBreakdown(
      cityState96,
      directDs.rules,
      directDs,
      'requiem',
      'req_ult4',
      'boss_yakuzo',
      {
        locale: 'ja',
        enemyMdfOverride: 600,
        includeCrimebrandSlotStats: false,
        ignoreCoreBreakEffects: true,
      }
    );

    // With ignoreCoreBreakEffects=false: broken DMG (+7.5%) AND magic pen (+4.5%) both active
    const brokenEntryFull = bdWithBreak.buckets
      .find((b) => b.bucketId === 'dmg_up')
      ?.entries.find((e) => e.modifierId === 'cb_city_nonexist_broken');
    const mpenEntryFull = bdWithBreak.buckets
      .find((b) => b.bucketId === 'magic_pen_pct')
      ?.entries.find((e) => e.modifierId === 'cb_city_nonexist_mpen');
    expect(brokenEntryFull?.status).toBe('active');
    expect(mpenEntryFull?.status).toBe('active');
    expect(bdWithBreak.statContext?.penetrationPct).toBeCloseTo(0.045, 6);

    // With ignoreCoreBreakEffects=true: broken DMG is disabled, magic pen (+4.5%) STILL active!
    const brokenEntryNoBreak = bdNoBreak.buckets
      .find((b) => b.bucketId === 'dmg_up')
      ?.entries.find((e) => e.modifierId === 'cb_city_nonexist_broken');
    const mpenEntryNoBreak = bdNoBreak.buckets
      .find((b) => b.bucketId === 'magic_pen_pct')
      ?.entries.find((e) => e.modifierId === 'cb_city_nonexist_mpen');
    expect(brokenEntryNoBreak?.status).toBe('inactive_condition');
    expect(mpenEntryNoBreak?.status).toBe('active');
    expect(bdNoBreak.totalEffectiveMultiplier).toBeCloseTo(baseBd.totalEffectiveMultiplier, 6);
    expect(bdNoBreak.statContext?.penetrationPct).toBeCloseTo(0.045, 6);
    expect(bdNoBreak.estimatedDamage!).toBeGreaterThan(baseBd.estimatedDamage!);
    expect(bdNoBreak.estimatedDamage!).toBeLessThan(bdWithBreak.estimatedDamage!);

    // 2. Finder verification with excludeCoreBreakEffects=true across all 104 crimebrands
    const finderDs = loadClonedSampleDataset();
    // Focused catalog containing core_break_only + hybrid + universal to assert exact presence & scoring
    const subsetDs = loadClonedSampleDataset();
    subsetDs.crimebrands = {
      early_demise: finderDs.crimebrands.early_demise!,
      embrace_of_the_dead: finderDs.crimebrands.embrace_of_the_dead!,
      golden_city: finderDs.crimebrands.golden_city!,
      paradise_regained: finderDs.crimebrands.paradise_regained!,
      city_of_nonexistence: finderDs.crimebrands.city_of_nonexistence!,
      justice: finderDs.crimebrands.justice!,
    };

    const subRes = findOptimalCrimebrands({
      dataset: subsetDs,
      roster: subsetDs.rosters.sample_roster!,
      chart: subsetDs.charts.yakuzo_sample!,
      locale: 'ja',
      unitId: 'falulu',
      mode: 'single_hit',
      evaluationScope: 'target_ally',
      targetAllyId: 'requiem',
      scoreMetric: 'estimated_damage',
      includeCrimebrandSlotStats: false,
      enemyMdfOverride: 600,
      assumeConditionalTriggers: true,
      excludeCoreBreakEffects: true,
      hitTarget: {
        enemyId: 'boss_yakuzo',
        absF: 96,
        subF: 0,
        casterId: 'requiem',
        actionId: 'req_ult4',
        maxPriority: 20,
      },
    });

    const rankedIds = new Set(subRes.rankings.flatMap((r) => r.crimebrandIds));
    const utilIds = new Set(subRes.utilityReferences.map((u) => u.crimebrandId));
    expect(rankedIds.has('early_demise')).toBe(false);
    expect(rankedIds.has('embrace_of_the_dead')).toBe(false);
    expect(rankedIds.has('golden_city')).toBe(false);
    expect(utilIds.has('early_demise')).toBe(false);
    expect(utilIds.has('paradise_regained')).toBe(false);

    // Hybrid city_of_nonexistence remains in rankings, scores via magic pen (+1.5%), and ONLY assumes 'potestas' (never 'core_break')
    const cityCand = subRes.rankings.find(
      (r) => r.crimebrandIds.length === 1 && r.crimebrandIds[0] === 'city_of_nonexistence'
    );
    expect(cityCand).toBeDefined();
    expect(cityCand!.score).toBeGreaterThan(subRes.baseline.score);
    expect(cityCand!.multiplierScore).toBeCloseTo(subRes.baseline.multiplierScore!, 5);
    expect(cityCand!.assumedRequirements).toEqual(['potestas']);
    expect(cityCand!.activeHighlights.some((h) => h.includes('魔法貫通'))).toBe(true);
    for (const cand of subRes.rankings) {
      expect(cand.assumedRequirements ?? []).not.toContain('core_break');
    }

    // 3. Full 104-crimebrand check with assumeConditionalTriggers=false (conditionalPotentials) and true (rankings)
    const t0 = performance.now();
    const fullOffRes = findOptimalCrimebrands({
      dataset: finderDs,
      roster: finderDs.rosters.sample_roster!,
      chart: finderDs.charts.yakuzo_sample!,
      locale: 'ja',
      unitId: 'falulu',
      mode: 'chart_total',
      evaluationScope: 'team_total',
      scoreMetric: 'estimated_damage',
      includeCrimebrandSlotStats: true,
      enemyMdfOverride: 800,
      assumeConditionalTriggers: false,
      excludeCoreBreakEffects: true,
    });
    const elapsedFullOff = performance.now() - t0;
    expect(elapsedFullOff).toBeLessThan(FINDER_SINGLE_BUDGET_MS);
    expect(fullOffRes.excludeCoreBreakEffects).toBe(true);
    expect(fullOffRes.meta.excludedCoreBreakCount).toBe(9);
    for (const r of fullOffRes.rankings) {
      for (const id of r.crimebrandIds) {
        expect(classifyCrimebrandCoreBreakDependency(finderDs.crimebrands[id]!)).not.toBe('core_break_only');
      }
    }
    for (const p of fullOffRes.conditionalPotentials ?? []) {
      expect(classifyCrimebrandCoreBreakDependency(finderDs.crimebrands[p.crimebrandId]!)).not.toBe(
        'core_break_only'
      );
      expect(p.requiredActions).not.toContain('core_break');
    }
    for (const u of fullOffRes.utilityReferences) {
      expect(classifyCrimebrandCoreBreakDependency(finderDs.crimebrands[u.crimebrandId]!)).not.toBe(
        'core_break_only'
      );
    }

    const t1 = performance.now();
    const fullOnRes = findOptimalCrimebrands({
      dataset: finderDs,
      roster: finderDs.rosters.yakuzo_requiem6_roster!,
      chart: finderDs.charts.yakuzo_requiem6_sample!,
      locale: 'ja',
      unitId: 'falulu',
      mode: 'chart_total',
      evaluationScope: 'team_total',
      scoreMetric: 'estimated_damage',
      includeCrimebrandSlotStats: true,
      enemyMdfOverride: 800,
      assumeConditionalTriggers: true,
      excludeCoreBreakEffects: true,
    });
    const elapsedFullOn = performance.now() - t1;
    expect(elapsedFullOn).toBeLessThan(FINDER_SINGLE_BUDGET_MS);
    for (const r of fullOnRes.rankings) {
      expect(r.assumedRequirements ?? []).not.toContain('core_break');
      for (const id of r.crimebrandIds) {
        expect(classifyCrimebrandCoreBreakDependency(finderDs.crimebrands[id]!)).not.toBe('core_break_only');
      }
    }
  });

  it('filters opposite-attribute crimebrands cleanly across physical / magic / true before pruning while staying < 500ms', () => {
    const dataset = loadClonedSampleDataset();
    const roster = dataset.rosters.yakuzo_requiem6_roster!;
    const chart = dataset.charts.yakuzo_requiem6_sample!;

    // 1. damageTypeFilter: 'physical' -> excludes magic_only & true_only, keeps physical_only + universal
    const tPhys = performance.now();
    const physRes = findOptimalCrimebrands({
      dataset,
      roster,
      chart,
      locale: 'ja',
      unitId: 'lichen',
      mode: 'chart_total',
      evaluationScope: 'team_total',
      scoreMetric: 'estimated_damage',
      includeCrimebrandSlotStats: true,
      enemyDefOverride: 800,
      enemyMdfOverride: 800,
      assumeConditionalTriggers: true,
      damageTypeFilter: 'physical',
    });
    const physElapsed = performance.now() - tPhys;
    expect(physElapsed).toBeLessThan(FINDER_SINGLE_BUDGET_MS);
    expect(physRes.damageTypeFilter).toBe('physical');
    expect(physRes.meta.excludedDamageTypeCount).toBe(17); // 13 magic_only + 4 true_only
    for (const cand of physRes.rankings) {
      if (cand.isCurrent) continue;
      for (const id of cand.crimebrandIds) {
        const aff = classifyCrimebrandDamageAffinity(dataset.crimebrands[id]!);
        expect(aff === 'physical_only' || aff === 'universal').toBe(true);
      }
    }
    for (const u of physRes.utilityReferences) {
      const aff = classifyCrimebrandDamageAffinity(dataset.crimebrands[u.crimebrandId]!);
      expect(aff === 'physical_only' || aff === 'universal').toBe(true);
    }

    // 2. damageTypeFilter: 'magic' -> excludes physical_only & true_only, keeps magic_only + universal
    const tMag = performance.now();
    const magRes = findOptimalCrimebrands({
      dataset,
      roster,
      chart,
      locale: 'ja',
      unitId: 'lichen',
      mode: 'chart_total',
      evaluationScope: 'team_total',
      scoreMetric: 'estimated_damage',
      includeCrimebrandSlotStats: true,
      enemyDefOverride: 800,
      enemyMdfOverride: 800,
      assumeConditionalTriggers: true,
      damageTypeFilter: 'magic',
    });
    const magElapsed = performance.now() - tMag;
    expect(magElapsed).toBeLessThan(FINDER_SINGLE_BUDGET_MS);
    expect(magRes.damageTypeFilter).toBe('magic');
    expect(magRes.meta.excludedDamageTypeCount).toBe(14); // 10 physical_only + 4 true_only
    for (const cand of magRes.rankings) {
      if (cand.isCurrent) continue;
      for (const id of cand.crimebrandIds) {
        const aff = classifyCrimebrandDamageAffinity(dataset.crimebrands[id]!);
        expect(aff === 'magic_only' || aff === 'universal').toBe(true);
      }
    }
    // Oasis + End of the Road (magic_only) + Murky Cavern (universal) remain top-ranked for magic team
    expect(
      magRes.rankings.some(
        (r) =>
          r.crimebrandIds.includes('murky_cavern') &&
          r.crimebrandIds.includes('oasis') &&
          r.crimebrandIds.includes('end_of_the_road')
      )
    ).toBe(true);

    // 3. damageTypeFilter: 'true' -> excludes physical_only & magic_only, keeps true_only (bloom_in_ashes) + universal
    const tTrue = performance.now();
    const trueRes = findOptimalCrimebrands({
      dataset,
      roster,
      chart,
      locale: 'ja',
      unitId: 'requiem',
      mode: 'single_hit',
      evaluationScope: 'self',
      scoreMetric: 'estimated_damage',
      includeCrimebrandSlotStats: true,
      enemyDefOverride: 800,
      enemyMdfOverride: 800,
      assumeConditionalTriggers: true,
      damageTypeFilter: 'true',
      hitTarget: {
        enemyId: 'boss_yakuzo',
        absF: 96,
        subF: 0,
        casterId: 'requiem',
        actionId: 'req_ult4',
        maxPriority: 20,
      },
    });
    const trueElapsed = performance.now() - tTrue;
    expect(trueElapsed).toBeLessThan(FINDER_SINGLE_BUDGET_MS);
    expect(trueRes.damageTypeFilter).toBe('true');
    expect(trueRes.meta.excludedDamageTypeCount).toBe(23); // 10 physical_only + 13 magic_only
    for (const cand of trueRes.rankings) {
      if (cand.isCurrent) continue;
      for (const id of cand.crimebrandIds) {
        const aff = classifyCrimebrandDamageAffinity(dataset.crimebrands[id]!);
        expect(aff === 'true_only' || aff === 'universal').toBe(true);
      }
    }
    for (const u of trueRes.utilityReferences) {
      const aff = classifyCrimebrandDamageAffinity(dataset.crimebrands[u.crimebrandId]!);
      expect(aff === 'true_only' || aff === 'universal').toBe(true);
    }
  });
});
