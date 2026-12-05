// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { describe, expect, it } from 'vitest';
import { loadBundledDataset } from '../../src/data/loader.ts';
import {
  analyzeBattleResources,
  analyzeChartVerifications,
  buildDamageLedger,
  buildTimeline,
  evaluateDamageBreakdown,
  getResourceSnapshotAt,
  getStateAt,
  lintTimeline,
  resolveActionEnergyCost,
  resolveComplianceBonus,
  resolveConvictEffectiveBaseStats,
} from '../../src/engine/index.ts';
import type { ChartCommand, GameDataset, RosterEntry } from '../../src/schema/index.ts';

function buildLlTestDataset(options?: {
  llShackle?: number;
  llEcbLevel?: number;
  llSkills?: [number, number, number, number];
  llCrimebrands?: string[];
  potestas?: string;
  initialChiefEnergy?: number;
  extraEntries?: RosterEntry[];
  extraPositions?: Record<string, { x: number; y: number }>;
  commands?: ChartCommand[];
}): GameDataset {
  const loaded = loadBundledDataset();
  if (!loaded.ok) {
    throw new Error(`Bundled dataset failed: ${JSON.stringify(loaded.issues)}`);
  }
  const ds = structuredClone(loaded.data);
  const stage = ds.stages.black_abyss_yakuzo!;
  if (options?.initialChiefEnergy !== undefined) {
    stage.initial_chief_energy = options.initialChiefEnergy;
  }

  const llEntry: RosterEntry = {
    convict_id: 'll',
    level: 90,
    compliance_pct: 100,
    shackle: options?.llShackle ?? 0,
    ecb_level: options?.llEcbLevel ?? 3,
    skills: options?.llSkills ?? [10, 10, 10, 10],
    reconstructions: [],
    crimebrands: options?.llCrimebrands ?? [],
  };

  const requiemEntry: RosterEntry = {
    convict_id: 'requiem',
    level: 90,
    compliance_pct: 100,
    shackle: 0,
    ecb_level: 1,
    skills: [10, 10, 10, 10],
    reconstructions: [],
    crimebrands: [],
  };

  const faluluEntry: RosterEntry = {
    convict_id: 'falulu',
    level: 90,
    compliance_pct: 100,
    shackle: 0,
    ecb_level: 1,
    skills: [10, 10, 10, 10],
    reconstructions: [],
    crimebrands: [],
  };

  ds.rosters.ll_test_roster = {
    id: 'll_test_roster',
    name: { ja: 'L.L. 検証編成', en: 'L.L. Test Roster' },
    chief_potestas: options?.potestas ?? 'empower',
    entries: [llEntry, requiemEntry, faluluEntry, ...(options?.extraEntries ?? [])],
  };

  ds.charts.ll_test_chart = {
    id: 'll_test_chart',
    name: { ja: 'L.L. 検証チャート', en: 'L.L. Test Chart' },
    stage_id: 'black_abyss_yakuzo',
    roster_id: 'll_test_roster',
    selected_buffs: [],
    selected_modules: [],
    initial_positions: {
      ll: { x: 1, y: 1 },
      requiem: { x: 2, y: 2 },
      falulu: { x: 2, y: 3 },
      ...(options?.extraPositions ?? {}),
    },
    lint_config: { min_global_input_gap_f: 2 },
    commands: options?.commands ?? [],
  };

  return ds;
}

describe('S-Rank Catalyst +\\L.L./+ and generic data-driven support mechanics', () => {
  it('validates L.L. Lv1/Lv90 base stats, compliance (+211 HP / +12 ATK), cost_by_level (33->24), and max_charges=2 capacity', () => {
    const ds = buildLlTestDataset({ llSkills: [10, 1, 10, 10] });
    const ll = ds.convicts.ll!;
    const llUlt = ll.actions.find((a) => a.id === 'll_ult')!;

    expect(ll.base_stats?.lv1).toEqual({ hp: 1056, atk: 125, def: 51, mdf: 56 });
    expect(ll.base_stats?.lv90).toEqual({ hp: 4540, atk: 536, def: 218, mdf: 240 });

    const compMax = resolveComplianceBonus(ll, { compliance_pct: 100 });
    expect(compMax.hp).toBe(211);
    expect(compMax.atk).toBe(12);
    expect(compMax.def).toBe(0);
    expect(compMax.mdf).toBe(0);

    const effBase = resolveConvictEffectiveBaseStats(ll, ds.rosters.ll_test_roster!.entries[0]!);
    expect(effBase?.base.hp).toBe(4540 + 211);
    expect(effBase?.base.atk).toBe(536 + 12); // 548

    // Ult Lv1: 消費 33 × 2チャージ = 上限 66
    expect(resolveActionEnergyCost(llUlt, ds.rosters.ll_test_roster!.entries[0]!)).toBe(33);
    const simLv1 = buildTimeline(ds, 'll_test_chart');
    const resLv1 = analyzeBattleResources(simLv1);
    const snapLv1 = getResourceSnapshotAt(resLv1, 0);
    expect(snapLv1.units.ll?.chargeCost).toBe(33);
    expect(snapLv1.units.ll?.maxCharges).toBe(2);
    expect(snapLv1.units.ll?.max).toBe(66);

    // Ult Lv10: 消費 24 × 2チャージ = 上限 48
    const dsLv10 = buildLlTestDataset({ llSkills: [10, 10, 10, 10] });
    expect(resolveActionEnergyCost(llUlt, dsLv10.rosters.ll_test_roster!.entries[0]!)).toBe(24);
    const simLv10 = buildTimeline(dsLv10, 'll_test_chart');
    const resLv10 = analyzeBattleResources(simLv10);
    const snapLv10 = getResourceSnapshotAt(resLv10, 0);
    expect(snapLv10.units.ll?.chargeCost).toBe(24);
    expect(snapLv10.units.ll?.maxCharges).toBe(2);
    expect(snapLv10.units.ll?.max).toBe(48);
  });

  it('delivers Ult Data Transfer EG strictly at +2F (+1F unapplied, +2F applied), supports Lv10 (12) / S1 (16), 2-charge cast, and excludes self and non-standard-EG units', () => {
    // S0, Lv10, ECB Lv0（溢れプールなしで基本供給のみ検証）
    // 720F (48s) で L.L. は自然回復により 48/48 (2/2 チャージ) 到達
    const dsS0 = buildLlTestDataset({
      llShackle: 0,
      llEcbLevel: 0,
      extraEntries: [
        {
          convict_id: 'lichen',
          level: 90,
          compliance_pct: 100,
          shackle: 0,
          ecb_level: 0,
          skills: [10, 10, 10, 10],
          reconstructions: [],
          crimebrands: [],
        },
      ],
      extraPositions: { lichen: { x: 3, y: 2 } },
      commands: [
        // 720F: requiem 必殺で EG を 0 へ消費（20消費）
        {
          id: 'req_spend',
          input_f: 720,
          sub_f: 0,
          actor: 'requiem',
          action_id: 'req_ult1',
          purpose: 'action',
          target_pos: { x: 4, y: 2 },
          depends_on: [],
          tier: 'core',
        },
        // 720F: L.L. 1チャージ目必殺 -> requiem (+2F = 722F で +12 EG)
        {
          id: 'll_ult_1',
          input_f: 720,
          sub_f: 1,
          actor: 'll',
          action_id: 'll_ult',
          purpose: 'action',
          target_unit: 'requiem',
          depends_on: [],
          tier: 'core',
        },
        // 735F: L.L. 2チャージ目必殺 -> lichen（通常 EG 非使用: inspiration なので誤加算されないこと）
        {
          id: 'll_ult_2_non_eg',
          input_f: 735,
          sub_f: 0,
          actor: 'll',
          action_id: 'll_ult',
          purpose: 'action',
          target_unit: 'lichen',
          depends_on: [],
          tier: 'core',
        },
      ],
    });

    const simS0 = buildTimeline(dsS0, 'll_test_chart');
    const resS0 = analyzeBattleResources(simS0);

    // 720F 時点で L.L. は 48/48 -> 1チャージ消費で 24/48 (残1チャージ)
    // requiem は max_charges=2 (上限 40) のため 720F で 40/40 -> 20消費で残 20
    const snap720 = getResourceSnapshotAt(resS0, 720);
    expect(snap720.units.ll?.current).toBeCloseTo(24, 3);
    expect(snap720.units.ll?.chargesAvailable).toBe(1);
    expect(snap720.units.requiem?.current).toBeCloseTo(20, 3);

    // +1F (721F): まだ未反映（20 + 自然回復 1/15 のみ）
    const snap721 = getResourceSnapshotAt(resS0, 721);
    expect(snap721.units.requiem?.current).toBeCloseTo(20 + 1 / 15, 3);

    // +2F (722F): 基本供給 +12 が厳密反映（20 + 自然回復 2/15 + 12 = 32.1333）
    const snap722 = getResourceSnapshotAt(resS0, 722);
    expect(snap722.units.requiem?.current).toBeCloseTo(32 + 2 / 15, 3);

    // 2チャージ消費（735F）で shortfall 発生なし、かつ通常 EG 非使用の lichen (inspiration) へ誤加算ゼロ
    expect(resS0.resourceShortfalls.filter((s) => s.actor === 'll')).toHaveLength(0);
    const snap737 = getResourceSnapshotAt(resS0, 737);
    expect(snap737.units.lichen?.current).toBe(0);
    // 720F (24) -> 735F (+1 -> 25, -24 -> 1) -> 737F (+2/15)
    expect(snap737.units.ll?.current).toBeCloseTo(1 + 2 / 15, 3);

    // S1 (1枷 +4 => 16 EG) および self 対象除外検証
    const dsS1 = buildLlTestDataset({
      llShackle: 1,
      llEcbLevel: 0,
      commands: [
        {
          id: 'req_spend',
          input_f: 450,
          sub_f: 0,
          actor: 'requiem',
          action_id: 'req_ult1',
          purpose: 'action',
          target_pos: { x: 4, y: 2 },
          depends_on: [],
          tier: 'core',
        },
        {
          id: 'll_ult_s1',
          input_f: 450,
          sub_f: 1,
          actor: 'll',
          action_id: 'll_ult',
          purpose: 'action',
          target_unit: 'requiem',
          depends_on: [],
          tier: 'core',
        },
        // 自身対象指定は exclude_self により供給スキップ
        {
          id: 'll_ult_self',
          input_f: 900,
          sub_f: 0,
          actor: 'll',
          action_id: 'll_ult',
          purpose: 'action',
          target_unit: 'll',
          depends_on: [],
          tier: 'core',
        },
      ],
    });
    const simS1 = buildTimeline(dsS1, 'll_test_chart');
    const resS1 = analyzeBattleResources(simS1);
    // 450F (30s): requiem (上限 40) は 30 -> 20消費で残 10 -> 451F で 10+1/15、452F で 10+16+2/15 = 26+2/15
    expect(getResourceSnapshotAt(resS1, 451).units.requiem?.current).toBeCloseTo(10 + 1 / 15, 3);
    expect(getResourceSnapshotAt(resS1, 452).units.requiem?.current).toBeCloseTo(26 + 2 / 15, 3);
    // 900F 自身対象指定では +16 自己供給されない（900F: 48->24, 902F: 24 + 2/15）
    const snap900 = getResourceSnapshotAt(resS1, 900);
    const snap902 = getResourceSnapshotAt(resS1, 902);
    expect(snap902.units.ll?.current).toBeCloseTo((snap900.units.ll?.current ?? 0) + 2 / 15, 3);
  });

  it('verifies S3 opening Chief EG (+1, 10-cap clamp) & permanent team ATK (+3% x max 5 = +15%), S4 (+18 self EG), S2/S5 (+7.5% x2 regen), and P2 (+20% regen for 120F on potestas)', () => {
    // 1. S5 L.L. + Overlimit (initialChiefEnergy = 10 -> 10+1 は 10 にクランプ)
    const dsClamp = buildLlTestDataset({
      llShackle: 5,
      potestas: 'overlimit',
      initialChiefEnergy: 10,
    });
    const resClamp = analyzeBattleResources(buildTimeline(dsClamp, 'll_test_chart'));
    expect(resClamp.chiefInitialEnergy).toBe(10);
    expect(resClamp.chiefMaxEnergy).toBe(10);

    // 2. S5 L.L. + Overlimit (6 回の権能発動を実機局長 EG 範囲内で検証: initialChiefEnergy=6 -> S3 +1 で 7、各回 spend=1 で 6 回全発火)
    //    あわせて Empower 初期値 3 + S3(+1) = 4 も独立確認
    const dsEmpInit = buildLlTestDataset({
      llShackle: 5,
      llEcbLevel: 0,
      potestas: 'empower',
      initialChiefEnergy: 3,
      commands: [],
    });
    expect(analyzeBattleResources(buildTimeline(dsEmpInit, 'll_test_chart')).chiefInitialEnergy).toBe(4);

    const potestasCmds: ChartCommand[] = [15, 45, 75, 105, 135, 165].map((f, idx) => ({
      id: `pot_${idx + 1}`,
      input_f: f,
      sub_f: 0,
      actor: 'chief',
      action_id: 'overlimit',
      potestas_spend_eg: 1,
      purpose: 'action',
      depends_on: [],
      tier: 'core',
    }));

    const dsFull = buildLlTestDataset({
      llShackle: 5,
      llEcbLevel: 0,
      potestas: 'overlimit',
      initialChiefEnergy: 6,
      commands: potestasCmds,
    });
    const simFull = buildTimeline(dsFull, 'll_test_chart');
    const resFull = analyzeBattleResources(simFull);

    // 開幕値検算
    const snap0 = getResourceSnapshotAt(resFull, 0);
    expect(snap0.chiefEnergy).toBe(7); // 6 + S3(1)
    expect(snap0.units.ll?.current).toBe(18); // S4(+18)
    expect(snap0.units.ll?.energyRecoveryRateBonus).toBeCloseTo(0.15, 4); // S2(7.5%) + S5(7.5%)
    expect(snap0.units.ll?.energyRegenMultiplier).toBeCloseTo(1.15, 4);

    // 15F 権能発動前 (14F): 回能 1.15x、エネルギー 18 + 14 * (1.15 / 15)
    const snap14 = getResourceSnapshotAt(resFull, 14);
    expect(snap14.units.ll?.energyRegenMultiplier).toBeCloseTo(1.15, 4);
    expect(snap14.units.ll?.current).toBeCloseTo(18 + (14 * 1.15) / 15, 3);

    // 15F 権能発動直後: P2 (+20%) が重なり 1.35x へ上昇
    const snap15 = getResourceSnapshotAt(resFull, 15);
    expect(snap15.units.ll?.energyRecoveryRateBonus).toBeCloseTo(0.35, 4);
    expect(snap15.units.ll?.energyRegenMultiplier).toBeCloseTo(1.35, 4);

    // 最終権能 165F から 119F 後 (284F): まだ P2 (+20%) 有効 (1.35x)
    expect(getResourceSnapshotAt(resFull, 284).units.ll?.energyRegenMultiplier).toBeCloseTo(1.35, 4);
    // 最終権能 165F から 120F 後 (285F): P2 終了し 1.15x へ復帰
    expect(getResourceSnapshotAt(resFull, 285).units.ll?.energyRegenMultiplier).toBeCloseTo(1.15, 4);

    // S3 永続チーム ATK バフ検算：1回 (+3%), 3回 (+9%), 5回 (+15%), 6回 (最大5層クランプ +15%)
    const checkS3Atk = (frame: number, expectedStacks: number, expectedPct: number) => {
      const st = getStateAt(simFull, frame);
      const s3Buff = st.allies.requiem?.activeBuffs.find(
        (b) => b.modifier.id === 'll_s3_potestas_team_atk'
      );
      expect(s3Buff?.stacks).toBe(expectedStacks);
      expect(s3Buff?.expiresAtF).toBeNull();
      const bd = evaluateDamageBreakdown(
        st,
        dsFull.rules,
        dsFull,
        'requiem',
        'req_ult1',
        'boss_yakuzo'
      );
      const atkEntry = bd.buckets
        .find((b) => b.bucketId === 'atk_pct')
        ?.entries.find((e) => e.modifierId === 'll_s3_potestas_team_atk');
      expect(atkEntry?.status).toBe('active');
      expect(atkEntry?.rawValue).toBeCloseTo(expectedPct, 4);
    };

    checkS3Atk(20, 1, 0.03);
    checkS3Atk(80, 3, 0.09);
    checkS3Atk(140, 5, 0.15);
    checkS3Atk(200, 5, 0.15); // 6回目発動後も 5層 (+15%) 上限
  });

  it('models mobile token [Manty] transfer: P1 Skill DMG (+30%) lingers 75F on previous bearer while Deepen ATK (+10% L.L. ATK) transfers immediately', () => {
    const ds = buildLlTestDataset({
      llShackle: 4, // 開幕 EG 18 -> 90F (6s) で 24 EG 到達
      llEcbLevel: 0,
      commands: [
        // 100F: L.L. 必殺 -> requiem へ転送 (+2F = 102F でトークン移動)
        {
          id: 'll_to_req',
          input_f: 100,
          sub_f: 0,
          actor: 'll',
          action_id: 'll_ult',
          purpose: 'action',
          target_unit: 'requiem',
          depends_on: [],
          tier: 'core',
        },
        // 500F: L.L. 必殺 -> falulu へ再転送 (+2F = 502F で requiem から falulu へ移動)
        {
          id: 'll_to_fal',
          input_f: 500,
          sub_f: 0,
          actor: 'll',
          action_id: 'll_ult',
          purpose: 'action',
          target_unit: 'falulu',
          depends_on: [],
          tier: 'core',
        },
      ],
    });

    const sim = buildTimeline(ds, 'll_test_chart');

    // 0F: L.L. 自身が初期所持
    const st0 = getStateAt(sim, 0);
    expect(st0.mobileTokenBearers['ll:manty']).toBe('ll');
    expect(st0.allies.ll?.activeBuffs.some((b) => b.modifier.id === 'll_p1_singularity')).toBe(true);
    expect(st0.allies.ll?.activeBuffs.some((b) => b.modifier.id === 'll_deepen_friendship')).toBe(
      true
    );
    expect(st0.allies.requiem?.activeBuffs.some((b) => b.modifier.id === 'll_p1_singularity')).toBe(
      false
    );

    // 101F (+1F): まだ L.L. 所持（+2F 移行前）
    const st101 = getStateAt(sim, 101);
    expect(st101.mobileTokenBearers['ll:manty']).toBe('ll');

    // 102F (+2F): requiem へ移動完了！
    const st102 = getStateAt(sim, 102);
    expect(st102.mobileTokenBearers['ll:manty']).toBe('requiem');
    // 移動先 requiem: P1 (+30%) & 深化 (+54.8 ATK) が永続付与
    const reqP1 = st102.allies.requiem?.activeBuffs.find(
      (b) => b.modifier.id === 'll_p1_singularity'
    );
    const reqDeepen = st102.allies.requiem?.activeBuffs.find(
      (b) => b.modifier.id === 'll_deepen_friendship'
    );
    expect(reqP1?.expiresAtF).toBeNull();
    expect(reqDeepen?.expiresAtF).toBeNull();

    // 移動元 L.L.: 深化は即終了、P1 のみ 75F (expiresAtF = 177) 残存
    expect(st102.allies.ll?.activeBuffs.some((b) => b.modifier.id === 'll_deepen_friendship')).toBe(
      false
    );
    const llLinger = st102.allies.ll?.activeBuffs.find(
      (b) => b.modifier.id === 'll_p1_singularity'
    );
    expect(llLinger?.expiresAtF).toBe(177); // 102 + 75

    // requiem のスキルダメージ内訳検算: P1 +30% & 深化 ATK +54.8 (= (536+12)*0.10)
    const bdReqSkill = evaluateDamageBreakdown(
      st102,
      ds.rules,
      ds,
      'requiem',
      'req_ult1',
      'boss_yakuzo'
    );
    const p1Entry = bdReqSkill.buckets
      .find((b) => b.bucketId === 'dmg_up')
      ?.entries.find((e) => e.modifierId === 'll_p1_singularity');
    expect(p1Entry?.status).toBe('active');
    expect(p1Entry?.rawValue).toBeCloseTo(0.3, 4);

    const deepenEntry = bdReqSkill.buckets
      .find((b) => b.bucketId === 'atk_flat')
      ?.entries.find((e) => e.modifierId === 'll_deepen_friendship');
    expect(deepenEntry?.status).toBe('active');
    expect(deepenEntry?.rawValue).toBeCloseTo(54.8, 3);
    expect(bdReqSkill.statContext?.atkFlat).toBeCloseTo(54.8, 3);

    // 176F (離脱から 74F 経過・残 1F = 75F目): L.L. の P1 まだ残存
    const st176 = getStateAt(sim, 176);
    const llAt176 = st176.allies.ll?.activeBuffs.find(
      (b) => b.modifier.id === 'll_p1_singularity'
    );
    expect(llAt176?.remainingF).toBe(1);

    // 177F (離脱から 75F 経過・76F目境界): L.L. の P1 終了
    const st177 = getStateAt(sim, 177);
    expect(st177.allies.ll?.activeBuffs.some((b) => b.modifier.id === 'll_p1_singularity')).toBe(
      false
    );

    // 502F: requiem -> falulu への2回目移動（デュアルDPS 75F 同時恩恵ウィンドウ検証）
    const st502 = getStateAt(sim, 502);
    expect(st502.mobileTokenBearers['ll:manty']).toBe('falulu');
    expect(
      st502.allies.requiem?.activeBuffs.some((b) => b.modifier.id === 'll_deepen_friendship')
    ).toBe(false);
    expect(
      st502.allies.requiem?.activeBuffs.find((b) => b.modifier.id === 'll_p1_singularity')
        ?.expiresAtF
    ).toBe(577);
    expect(
      st502.allies.falulu?.activeBuffs.some((b) => b.modifier.id === 'll_p1_singularity')
    ).toBe(true);
    expect(
      st502.allies.falulu?.activeBuffs.some((b) => b.modifier.id === 'll_deepen_friendship')
    ).toBe(true);

    // 576F (残1F): 両者とも P1 スキルダメ +30% 有効、577F: requiem 終了・falulu 継続
    expect(
      getStateAt(sim, 576).allies.requiem?.activeBuffs.some(
        (b) => b.modifier.id === 'll_p1_singularity'
      )
    ).toBe(true);
    expect(
      getStateAt(sim, 577).allies.requiem?.activeBuffs.some(
        (b) => b.modifier.id === 'll_p1_singularity'
      )
    ).toBe(false);
    expect(
      getStateAt(sim, 577).allies.falulu?.activeBuffs.some(
        (b) => b.modifier.id === 'll_p1_singularity'
      )
    ).toBe(true);
  });

  it('collects team overflow EG in ECB Symphony No. 14 (max 3/s, 20%/30%/40%, cap 6/7/8) and releases full pool on Ult +2F', () => {
    // チーム全体から 3.0 点/秒超の溢れを発生させるため 4 名（yao / hella / che / requiem）を配置
    // yao(S4:18/18=0s満タン), hella(S4+刻印13/18=5s満タン), che(S4+刻印23/28=5s満タン), requiem(S4+刻印31/40=9s満タン)
    const extraUnits: RosterEntry[] = [
      {
        convict_id: 'yao',
        level: 90,
        compliance_pct: 100,
        shackle: 4,
        ecb_level: 1,
        skills: [10, 10, 10, 10],
        reconstructions: [],
        crimebrands: [],
      },
      {
        convict_id: 'che',
        level: 90,
        compliance_pct: 100,
        shackle: 4,
        ecb_level: 1,
        skills: [10, 10, 10, 10],
        reconstructions: [],
        crimebrands: ['hope', 'corridor_echo'],
      },
      {
        convict_id: 'hella',
        level: 90,
        compliance_pct: 100,
        shackle: 4,
        ecb_level: 1,
        skills: [10, 10, 10, 10],
        reconstructions: [],
        crimebrands: ['hope', 'corridor_echo'],
      },
    ];
    const extraPos = { yao: { x: 3, y: 1 }, che: { x: 1, y: 3 }, hella: { x: 3, y: 3 } };

    // ECB Lv1 (20% / cap 6), Lv2 (30% / cap 7), Lv3 (40% / cap 8) を横串検証
    for (const [ecbLv, expectedRatio, expectedCap] of [
      [1, 0.2, 6],
      [2, 0.3, 7],
      [3, 0.4, 8],
    ] as const) {
      const ds = buildLlTestDataset({
        llShackle: 0,
        llEcbLevel: ecbLv,
        extraEntries: extraUnits,
        extraPositions: extraPos,
        commands: [
          // 1200F (80s): プール満タン到達後に requiem が必殺消費 -> L.L. が放出
          {
            id: 'req_spend',
            input_f: 1200,
            sub_f: 0,
            actor: 'requiem',
            action_id: 'req_ult1',
            purpose: 'action',
            target_pos: { x: 4, y: 2 },
            depends_on: [],
            tier: 'core',
          },
          {
            id: 'll_dump',
            input_f: 1200,
            sub_f: 1,
            actor: 'll',
            action_id: 'll_ult',
            purpose: 'action',
            target_unit: 'requiem',
            depends_on: [],
            tier: 'core',
          },
        ],
      });
      // 全員 S4、requiem にも開幕刻印 (+13 -> 31/40 = 9s満タン) を装備して 9s..10s で 4.0/s 溢れを発生させる
      for (const e of ds.rosters.ll_test_roster!.entries) {
        if (e.convict_id !== 'll') e.shackle = 4;
        if (e.convict_id === 'requiem') e.crimebrands = ['hope', 'corridor_echo'];
      }

      const sim = buildTimeline(ds, 'll_test_chart');
      const res = analyzeBattleResources(sim);

      // 最初の 1 秒 (15F): yao のみ開幕 18/18 満タンで毎秒 1.0 溢れ -> 1.0 * expectedRatio 収集
      const snap15 = getResourceSnapshotAt(res, 15);
      expect(snap15.units.ll?.overflowCollector?.stored).toBeCloseTo(1.0 * expectedRatio, 3);

      // 135F..150F (9s..10s) の 1 秒間は yao/hella/che/requiem の 4 名が満タン（4.0/s 溢れ）だが
      // 毎秒上限 3.0 点でキャップされる（9s 時点累計 raw 17 点 -> 10s 時点 20 点なので Lv1/2/3 いずれも上限手前〜到達の純粋 3.0 点増分）
      const snap135 = getResourceSnapshotAt(res, 135);
      const snap150 = getResourceSnapshotAt(res, 150);
      const delta1Sec =
        (snap150.units.ll?.overflowCollector?.stored ?? 0) -
        (snap135.units.ll?.overflowCollector?.stored ?? 0);
      expect(delta1Sec).toBeCloseTo(3.0 * expectedRatio, 3);

      // 1200F (放出前): 貯蔵上限 (6 / 7 / 8) に到達してキャップされている
      const snap1200 = getResourceSnapshotAt(res, 1200);
      expect(snap1200.units.ll?.overflowCollector?.stored).toBeCloseTo(expectedCap, 3);
      expect(snap1200.units.ll?.overflowCollector?.maxStorage).toBe(expectedCap);

      // 1202F (+2F 放出時): プール全量消費（0へリセット）＆ requiem (40->20残) へ基本 12 + expectedCap が供給（max 40 でクランプ）
      const snap1202 = getResourceSnapshotAt(res, 1202);
      expect(snap1202.units.ll?.overflowCollector?.stored).toBe(0);
      const dumpEv = res.gainEvents.find(
        (ev) => ev.kind === 'effect_energy' && ev.triggerCommandId === 'll_dump'
      );
      expect(dumpEv?.abs_f).toBe(1202);
      expect(dumpEv?.baseAmount).toBeCloseTo(12, 3);
      expect(dumpEv?.overflowReleased).toBeCloseTo(expectedCap, 3);
      expect(dumpEv?.amount).toBeCloseTo(12 + expectedCap, 3);
      expect(snap1202.units.requiem?.current).toBeCloseTo(Math.min(40, 20 + 12 + expectedCap + 2 / 15), 3);
    }
  });

  it('enforces opening summon cancel boundary (10F cancels Manty + buffs + overflow collector while keeping base Ult EG supply; 11F preserves everything)', () => {
    const buildBoundaryScenario = (moveFrame: number) => {
      const ds = buildLlTestDataset({
        llShackle: 4, // 1枷(+4 => 16 EG供給), 4枷(開幕18 EG)
        llEcbLevel: 3, // 40% / cap 8
        extraEntries: [
          {
            convict_id: 'yao',
            level: 90,
            compliance_pct: 100,
            shackle: 4, // 開幕 18/18 満タン -> 毎秒 1.0 溢れ発生源
            ecb_level: 1,
            skills: [10, 10, 10, 10],
            reconstructions: [],
            crimebrands: [],
          },
        ],
        extraPositions: { yao: { x: 3, y: 1 } },
        commands: [
          {
            id: 'll_open_move',
            input_f: moveFrame,
            sub_f: 0,
            actor: 'll',
            action_id: 'move',
            purpose: 'reposition',
            target_pos: { x: 1, y: 2 },
            depends_on: [],
            tier: 'core',
          },
          {
            id: 'req_spend',
            input_f: 300,
            sub_f: 0,
            actor: 'requiem',
            action_id: 'req_ult1',
            purpose: 'action',
            target_pos: { x: 4, y: 2 },
            depends_on: [],
            tier: 'core',
          },
          {
            id: 'll_supply',
            input_f: 300,
            sub_f: 1,
            actor: 'll',
            action_id: 'll_ult',
            purpose: 'action',
            target_unit: 'requiem',
            depends_on: [],
            tier: 'core',
          },
        ],
      });
      const sim = buildTimeline(ds, 'll_test_chart');
      const res = analyzeBattleResources(sim);
      const diags = lintTimeline(sim, 'ja').filter((d) => d.code === 'OPENING_SUMMON_CANCELLED');
      return { ds, sim, res, diags };
    };

    // Case 1: abs_f = 10 で移動 -> 【タマちゃん】消滅、リント発火、P1/深化/溢れ収集すべて無効、基本 EG 供給 (16) は正常稼働！
    const case10 = buildBoundaryScenario(10);
    expect(case10.diags).toHaveLength(1);
    expect(case10.sim.cancelledOpeningSummons).toHaveLength(1);

    const st10After = getStateAt(case10.sim, 302);
    expect(st10After.mobileTokenBearers['ll:manty']).toBeUndefined();
    expect(
      st10After.allies.requiem?.activeBuffs.some((b) => b.modifier.id === 'll_p1_singularity')
    ).toBe(false);
    expect(
      st10After.allies.requiem?.activeBuffs.some((b) => b.modifier.id === 'll_deepen_friendship')
    ).toBe(false);

    // 溢れ収集は完全停止 (0)
    const snap10BeforeUlt = getResourceSnapshotAt(case10.res, 300);
    expect(snap10BeforeUlt.units.ll?.overflowCollector?.disabledBySummonCancel).toBe(true);
    expect(snap10BeforeUlt.units.ll?.overflowCollector?.stored).toBe(0);
    expect(snap10BeforeUlt.units.ll?.openingSummonCancelled?.cancelledAtF).toBe(10);

    // ただし基本 EG 供給 (Lv10 12 + S1 4 = 16) は +2F (302F) で正常稼働！
    const snap10AfterUlt = getResourceSnapshotAt(case10.res, 302);
    expect(snap10AfterUlt.units.requiem?.current).toBeCloseTo(16 + 2 / 15, 3);
    const supplyEv10 = case10.res.gainEvents.find(
      (ev) => ev.kind === 'effect_energy' && ev.triggerCommandId === 'll_supply'
    );
    expect(supplyEv10?.baseAmount).toBeCloseTo(16, 3);
    expect(supplyEv10?.overflowReleased).toBeUndefined();

    // Case 2: abs_f = 11 で移動 -> リント 0 件、【タマちゃん】生存、P1/深化/溢れ収集すべて正常稼働！
    const case11 = buildBoundaryScenario(11);
    expect(case11.diags).toHaveLength(0);
    expect(case11.sim.cancelledOpeningSummons).toHaveLength(0);

    const st11After = getStateAt(case11.sim, 302);
    expect(st11After.mobileTokenBearers['ll:manty']).toBe('requiem');
    expect(
      st11After.allies.requiem?.activeBuffs.some((b) => b.modifier.id === 'll_p1_singularity')
    ).toBe(true);
    expect(
      st11After.allies.requiem?.activeBuffs.some((b) => b.modifier.id === 'll_deepen_friendship')
    ).toBe(true);

    // 溢れ収集が稼働しており、300F 時点で満タン (8.0) または正の貯蔵量がある
    const snap11BeforeUlt = getResourceSnapshotAt(case11.res, 300);
    expect(snap11BeforeUlt.units.ll?.overflowCollector?.disabledBySummonCancel).toBe(false);
    expect(snap11BeforeUlt.units.ll?.overflowCollector?.stored).toBeGreaterThan(0);

    // 302F (+2F): 基本 16 + 溢れ放出分 8.0 + 自然 2/15 = 24.1333 が requiem (max_charges=2 上限 40) へ全額到達
    const snap11AfterUlt = getResourceSnapshotAt(case11.res, 302);
    expect(snap11AfterUlt.units.requiem?.current).toBeCloseTo(16 + 8 + 2 / 15, 3);
    expect(snap11AfterUlt.units.ll?.overflowCollector?.stored).toBe(0);

    // Verification 連携: L.L. 使用チャートで仮置きが正しく紐付き、無関係な既存チャートへは漏れない
    const ledger11 = buildDamageLedger(case11.sim);
    const verif11 = analyzeChartVerifications(
      case11.ds,
      case11.sim.roster,
      case11.sim.stage,
      case11.sim,
      ledger11,
      case11.res
    );
    const activeKeys11 = new Set(verif11.activeItems.map((a) => a.item.itemKey));
    expect(activeKeys11.has('convict:ll:ll_ecb_overflow_tick_details')).toBe(true);
    // 実測確定の +2F 供給タイミングは仮置き計上されないこと
    expect(activeKeys11.has('convict:ll:event_timing:ll_ult:seq1')).toBe(false);

    // 既存公開チャート（L.L. 不採用）へ L.L. の未検証項目が漏洩しないこと
    const pubSim = buildTimeline(case11.ds, 'yakuzo_requiem6_sample');
    const pubVerif = analyzeChartVerifications(
      case11.ds,
      pubSim.roster,
      pubSim.stage,
      pubSim,
      buildDamageLedger(pubSim),
      analyzeBattleResources(pubSim)
    );
    expect(pubVerif.activeItems.some((a) => a.item.sourceId === 'll')).toBe(false);
  });
});
