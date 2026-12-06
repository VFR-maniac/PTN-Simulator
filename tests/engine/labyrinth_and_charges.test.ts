// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { describe, expect, it } from 'vitest';
import {
  analyzeBattleResources,
  buildDamageLedger,
  buildTimeline,
  getResourceSnapshotAt,
  getStateAt,
  resolveComplianceBonus,
  resolveConvictEffectiveBaseStats,
} from '../../src/engine/index.ts';
import {
  resolveEffectiveMaxCharges,
  resolveEffectiveUltCost,
  type ChartCommand,
  type EnemyInstance,
  type GameDataset,
  type RosterEntry,
} from '../../src/schema/index.ts';
import {
  resolveAllyBoardHudModel,
  resolveResourceStripSummary,
} from '../../src/ui/board_hud.ts';
import { loadClonedSampleDataset } from './fixtures.ts';

function makeTestEnemy(options: {
  id: string;
  ja: string;
  en: string;
  x: number;
  y: number;
  hasCore?: boolean;
  initialCores?: number;
  initialState?: 'none' | 'hidden' | 'exposed' | 'broken';
  classification?: 'normal' | 'elite' | 'boss' | 'summon';
}): EnemyInstance {
  const hasCore = options.hasCore ?? true;
  return {
    instance_id: options.id,
    name: { ja: options.ja, en: options.en },
    classification: options.classification ?? (hasCore ? 'elite' : 'normal'),
    size: '1x1',
    footprint: { w: 1, h: 1 },
    allow_ally_overlap: false,
    stats: { hp: 10000, def: 200, mdf: 200 },
    spawn: {
      appear_f: 0,
      targetable_f: 0,
      pos: { x: options.x, y: options.y },
    },
    core_spec: {
      has_core: hasCore,
      initial_state: options.initialState ?? (hasCore ? 'exposed' : 'none'),
      initial_cores: options.initialCores ?? (hasCore ? 1 : 0),
      break_duration_f: hasCore ? 150 : 0,
      expose_events: [],
    },
    path: [],
  };
}

function buildLabTestDataset(options: {
  shackle?: number;
  crimebrands?: string[];
  extraEntries?: RosterEntry[];
  extraPositions?: Record<string, { x: number; y: number }>;
  enemies?: EnemyInstance[];
  commands?: ChartCommand[];
  chiefPotestas?: string;
  initialChiefEnergy?: number;
} = {}): GameDataset {
  const ds = loadClonedSampleDataset();
  const baseStage = ds.stages.black_abyss_yakuzo!;

  ds.stages.lab_test_stage = {
    ...structuredClone(baseStage),
    id: 'lab_test_stage',
    name: { ja: 'ラビリンス検証盤面', en: 'Labyrinth Test Stage' },
    time_limit_f: 600,
    initial_chief_energy: options.initialChiefEnergy ?? 5,
    waves: undefined,
    enemies: options.enemies ?? [
      makeTestEnemy({ id: 'mob_core1_a', ja: '1コア雑魚A', en: '1-Core Mob A', x: 4, y: 2 }),
      makeTestEnemy({ id: 'mob_core1_b', ja: '1コア雑魚B', en: '1-Core Mob B', x: 5, y: 2 }),
    ],
  };

  const entries: RosterEntry[] = [
    {
      convict_id: 'labyrinth',
      level: 90,
      shackle: options.shackle ?? 0,
      compliance_pct: 100,
      overflow_level: 0,
      reforge_atk_bonus: 0,
      ecb_level: 1,
      skills: [10, 10, 10, 10],
      crimebrands: options.crimebrands ?? [],
      reconstructions: [],
    },
    ...(options.extraEntries ?? []),
  ];

  ds.rosters.lab_test_roster = {
    id: 'lab_test_roster',
    name: { ja: 'ラビリンス検証編成', en: 'Labyrinth Test Roster' },
    chief_potestas: options.chiefPotestas ?? 'empower',
    entries,
  };

  ds.charts.lab_test_chart = {
    id: 'lab_test_chart',
    name: { ja: 'ラビリンス検証チャート', en: 'Labyrinth Test Chart' },
    stage_id: 'lab_test_stage',
    roster_id: 'lab_test_roster',
    selected_buffs: [],
    selected_modules: [],
    initial_positions: {
      labyrinth: { x: 3, y: 2 },
      ...(options.extraPositions ?? {}),
    },
    commands: options.commands ?? [],
    lint_config: {
      min_global_input_gap_f: 0,
    },
  };

  return ds;
}

describe('Labyrinth (B-Rank Umbra), Attack-Regen Energy, Core-Break Recharge, and Multi-Charge Shackle Scaling', () => {
  it('validates Labyrinth Lv1/Lv90 base stats, compliance (+25 ATK), 18-unit catalog, and shackle cost scaling (20 -> 17 at S4)', () => {
    const ds = loadClonedSampleDataset();
    expect(Object.keys(ds.convicts)).toHaveLength(21);

    const lab = ds.convicts.labyrinth!;
    expect(lab).toBeDefined();
    expect(lab.rarity).toBe('B');
    expect(lab.tendency).toBe('umbra');
    expect(lab.base_stats?.lv1).toEqual({ hp: 1094, atk: 136, def: 78, mdf: 76 });
    expect(lab.base_stats?.lv90).toEqual({ hp: 4375, atk: 543, def: 311, mdf: 303 });
    expect(lab.base_stats?.attack_speed).toBe(0.86);
    expect(lab.base_stats?.block).toBe(1);

    const compMax = resolveComplianceBonus(lab, undefined);
    expect(compMax).toMatchObject({ pct: 100, hp: 0, atk: 25, def: 0, mdf: 0 });
    const effBase = resolveConvictEffectiveBaseStats(lab, {
      convict_id: 'labyrinth',
      level: 90,
      shackle: 0,
      compliance_pct: 100,
      overflow_level: 0,
      reforge_atk_bonus: 0,
      ecb_level: 0,
      skills: [10, 10, 10, 10],
      crimebrands: [],
      reconstructions: [],
    });
    expect(effBase?.base.atk).toBe(543 + 25);

    // 0..3 枷: 消費 20 × 2 チャージ = 上限 40 / 4..5 枷: 消費 17 × 2 チャージ = 上限 34
    for (const s of [0, 1, 2, 3]) {
      expect(resolveEffectiveUltCost(lab, { shackle: s })).toBe(20);
      expect(resolveEffectiveMaxCharges(lab, s)).toBe(2);
    }
    for (const s of [4, 5]) {
      expect(resolveEffectiveUltCost(lab, { shackle: s })).toBe(17);
      expect(resolveEffectiveMaxCharges(lab, s)).toBe(2);
    }
  });

  it('enforces passive_energy_regen_per_sec=0 even under regen rate buffs, gains +1 EG per Normal Attack hit, and accepts external EG grants', () => {
    const ds = buildLabTestDataset({
      shackle: 0,
      // 調律・ゼロ（回能速度バフ）＋ 希望（開幕 +5）を装備しても自然回復は 0 のまま
      crimebrands: ['hope', 'tuning_zero'],
      extraEntries: [
        {
          // 霽川（開幕 人道陣 チーム回能速度 +20%）を同伴させても 0 * rate = 0 を維持
          convict_id: 'jichuan',
          level: 90,
          shackle: 0,
          compliance_pct: 100,
          overflow_level: 0,
          reforge_atk_bonus: 0,
          ecb_level: 0,
          skills: [10, 10, 10, 10],
          crimebrands: [],
          reconstructions: [],
        },
      ],
      extraPositions: { jichuan: { x: 2, y: 2 } },
      commands: [
        // 30F: 手動通常攻撃（+3F = 33F 着弾 -> +1 EG）
        {
          id: 'lab_aa_1',
          input_f: 30,
          sub_f: 0,
          actor: 'labyrinth',
          action_id: 'labyrinth_normal',
          target_unit: 'mob_core1_a',
          purpose: 'action',
          depends_on: [],
          tier: 'core',
        },
        // 45F: 手動通常攻撃 2 回目（+3F = 48F 着弾 -> +1 EG）
        {
          id: 'lab_aa_2',
          input_f: 45,
          sub_f: 0,
          actor: 'labyrinth',
          action_id: 'labyrinth_normal',
          target_unit: 'mob_core1_a',
          purpose: 'action',
          depends_on: [],
          tier: 'core',
        },
        // 60F: 局長権能『能力付与』（+3F = 63F 着弾 -> 外部 EG +10 は正常受取）
        {
          id: 'chief_emp',
          input_f: 60,
          sub_f: 0,
          actor: 'chief',
          action_id: 'empower',
          target_pos: { x: 3, y: 2 },
          target_unit: 'labyrinth',
          purpose: 'action',
          depends_on: [],
          tier: 'core',
        },
      ],
    });

    const sim = buildTimeline(ds, 'lab_test_chart');
    const res = analyzeBattleResources(sim);

    // 0F: 希望 (+5) のみ、自然回復 0
    const snap0 = getResourceSnapshotAt(res, 0);
    expect(snap0.units.labyrinth?.current).toBe(5);
    expect(snap0.units.labyrinth?.passiveEnergyRegenPerSec).toBe(0);
    expect(snap0.units.labyrinth?.energyGainOnNormalAttack).toBe(1);
    expect(snap0.units.labyrinth?.energyRegenMultiplier).toBeGreaterThan(1.0);

    // 32F (通常 1 回目着弾直前): 2 秒以上経過しても回能速度バフ込みで自然回復は完全 0（残 5 のまま）
    expect(getResourceSnapshotAt(res, 32).units.labyrinth?.current).toBe(5);

    // 33F (通常 1 回目着弾): +1 -> 6
    expect(getResourceSnapshotAt(res, 33).units.labyrinth?.current).toBe(6);

    // 47F -> 48F (通常 2 回目着弾): 6 -> 7
    expect(getResourceSnapshotAt(res, 47).units.labyrinth?.current).toBe(6);
    expect(getResourceSnapshotAt(res, 48).units.labyrinth?.current).toBe(7);

    // 60F 局長権能発動で tuning_zero (+3 @ 61F) と empower 本体 (+10 @ 63F) が加算され 7 + 3 + 10 = 20
    // その後 120F まで回能速度バフ下でも自然回復 0 のまま 20 を完全維持すること
    expect(getResourceSnapshotAt(res, 63).units.labyrinth?.current).toBe(20);
    expect(getResourceSnapshotAt(res, 120).units.labyrinth?.current).toBe(20);

    // normal_attack_energy イベントが厳密に 2 件記録されていること
    const aaEvents = res.gainEvents.filter((e) => e.kind === 'normal_attack_energy');
    expect(aaEvents).toHaveLength(2);
    expect(aaEvents.map((e) => e.abs_f)).toEqual([33, 48]);
    expect(aaEvents.every((e) => e.appliedAmount === 1)).toBe(true);
  });

  it('triggers Mania Intensify Contract Termination per broken enemy (1-break = +20/+17, simultaneous 2-break refills full 2-charge cap 40/34, ignores non-break/already-broken/coreless)', () => {
    // 1. S0 (cost 20, cap 40): 1 体ブレイクで +20、2 体同時ブレイクで +40（満タン 2 チャージ到達）
    const runBreakScenario = (shackle: number, enemies: EnemyInstance[]) => {
      const ds = buildLabTestDataset({
        shackle,
        enemies,
        commands: [
          // 10F, 20F: 能力付与 ×2 で 20 EG 確保（+3F = 13F, 23F -> 20 EG）
          {
            id: 'emp1',
            input_f: 10,
            sub_f: 0,
            actor: 'chief',
            action_id: 'empower',
            target_pos: { x: 3, y: 2 },
            target_unit: 'labyrinth',
            purpose: 'action',
            depends_on: [],
            tier: 'core',
          },
          {
            id: 'emp2',
            input_f: 20,
            sub_f: 0,
            actor: 'chief',
            action_id: 'empower',
            target_pos: { x: 3, y: 2 },
            target_unit: 'labyrinth',
            purpose: 'action',
            depends_on: [],
            tier: 'core',
          },
          // 30F: 必殺『粛清指令』で (4,2) へ移動＋周囲 3×3 攻撃（seq1 @ 32F で 1 コアダメ）
          {
            id: 'lab_ult_1',
            input_f: 30,
            sub_f: 0,
            actor: 'labyrinth',
            action_id: 'labyrinth_ult',
            target_pos: { x: 4, y: 2 },
            purpose: 'action',
            depends_on: [],
            tier: 'core',
          },
        ],
      });
      const sim = buildTimeline(ds, 'lab_test_chart');
      const res = analyzeBattleResources(sim);
      return { ds, sim, res };
    };

    // Case A: S0・1 体ブレイク -> 20 消費 (残 0) -> 32F で +20 リチャージ (残 20 / 1 チャージ)
    const singleEnemy: EnemyInstance[] = [
      makeTestEnemy({ id: 'mob_single', ja: '1コア敵', en: '1-Core Enemy', x: 4, y: 2 }),
    ];
    const s0Single = runBreakScenario(0, singleEnemy);
    expect(getResourceSnapshotAt(s0Single.res, 30).units.labyrinth?.current).toBe(0);
    const s0Single32 = getResourceSnapshotAt(s0Single.res, 32);
    expect(s0Single32.units.labyrinth?.current).toBe(20);
    expect(s0Single32.units.labyrinth?.chargesAvailable).toBe(1);
    const s0SingleRefunds = s0Single.res.gainEvents.filter((e) => e.kind === 'core_break_refund');
    expect(s0SingleRefunds).toHaveLength(1);
    expect(s0SingleRefunds[0]?.abs_f).toBe(32);
    expect(s0SingleRefunds[0]?.amount).toBe(20);
    expect(s0SingleRefunds[0]?.appliedAmount).toBe(20);
    // 移動必殺により (3,2) -> (4,2) へ移動し、P2『戦闘形態』バフが発動していること
    const st32 = getStateAt(s0Single.sim, 32);
    expect(st32.allies.labyrinth?.pos).toEqual({ x: 4, y: 2 });
    expect(
      st32.allies.labyrinth?.activeBuffs.some((b) => b.modifier.id === 'labyrinth_p2_combat_form')
    ).toBe(true);

    // Case B: S0・2 体同時ブレイク -> 20 消費 (残 0) -> 32F で 2 回発火 (+20 +20 = 40 満タン 2 チャージ!)
    const twoEnemies: EnemyInstance[] = [
      makeTestEnemy({ id: 'mob_a', ja: '1コアA', en: '1-Core A', x: 4, y: 2 }),
      makeTestEnemy({ id: 'mob_b', ja: '1コアB', en: '1-Core B', x: 5, y: 2 }),
    ];
    const s0Double = runBreakScenario(0, twoEnemies);
    const s0Double32 = getResourceSnapshotAt(s0Double.res, 32);
    expect(s0Double32.units.labyrinth?.current).toBe(40);
    expect(s0Double32.units.labyrinth?.max).toBe(40);
    expect(s0Double32.units.labyrinth?.chargesAvailable).toBe(2);
    const s0DoubleRefunds = s0Double.res.gainEvents.filter((e) => e.kind === 'core_break_refund');
    expect(s0DoubleRefunds).toHaveLength(2);
    expect(s0DoubleRefunds.every((e) => e.abs_f === 32 && e.amount === 20)).toBe(true);

    // Case C: S4 (cost 17, cap 34)・2 体同時ブレイク -> 20 -> 17消費(残3) -> 32F で +17 +17 -> 上限 34 クランプ (2チャージ満タン!)
    const s4Double = runBreakScenario(4, twoEnemies);
    expect(getResourceSnapshotAt(s4Double.res, 30).units.labyrinth?.current).toBe(3);
    const s4Double32 = getResourceSnapshotAt(s4Double.res, 32);
    expect(s4Double32.units.labyrinth?.chargeCost).toBe(17);
    expect(s4Double32.units.labyrinth?.max).toBe(34);
    expect(s4Double32.units.labyrinth?.current).toBe(34);
    expect(s4Double32.units.labyrinth?.chargesAvailable).toBe(2);
    const s4Refunds = s4Double.res.gainEvents.filter((e) => e.kind === 'core_break_refund');
    expect(s4Refunds).toHaveLength(2);
    expect(s4Refunds[0]?.amount).toBe(17);
    expect(s4Refunds[0]?.appliedAmount).toBe(17);
    expect(s4Refunds[1]?.amount).toBe(17);
    expect(s4Refunds[1]?.appliedAmount).toBe(14); // 20 + 17 -> 34 clamp

    // Case D: 誤発火ガード（2コア敵へ1コアダメで未ブレイク / 既にブレイク済み敵 / コアなし敵 では 0 回発火）
    const nonBreakEnemies: EnemyInstance[] = [
      makeTestEnemy({ id: 'mob_2core', ja: '2コア敵', en: '2-Core Enemy', x: 4, y: 2, initialCores: 2 }),
      makeTestEnemy({
        id: 'mob_already_broken',
        ja: 'ブレイク済敵',
        en: 'Already Broken',
        x: 5,
        y: 2,
        initialCores: 0,
        initialState: 'broken',
      }),
      makeTestEnemy({ id: 'mob_no_core', ja: 'コアなし敵', en: 'Coreless Enemy', x: 4, y: 1, hasCore: false }),
    ];
    const noTrigger = runBreakScenario(0, nonBreakEnemies);
    expect(noTrigger.res.gainEvents.filter((e) => e.kind === 'core_break_refund')).toHaveLength(0);
    expect(getResourceSnapshotAt(noTrigger.res, 32).units.labyrinth?.current).toBe(0);

    // 盤面 HUD モデル・ResourceStripSummary 連動検証（1チャージ単位進捗バー＋右側チャージ完了アイコン）
    const hudLab = resolveAllyBoardHudModel({
      unitId: 'labyrinth',
      convict: s0Double.ds.convicts.labyrinth,
      unitResource: s0Double32.units.labyrinth,
      locale: 'ja',
    });
    expect(hudLab.standardEnergyBar?.maxCharges).toBe(2);
    expect(hudLab.standardEnergyBar?.readyCharges).toBe(2);
    expect(hudLab.standardEnergyBar?.barFillRatio).toBeCloseTo(1, 5);
    expect(hudLab.standardEnergyBar?.isMaxFull).toBe(true);
    expect(hudLab.standardEnergyBar?.chargeIconMode).toBe('icons');
    expect(hudLab.standardEnergyBar?.chargeIconCount).toBe(2);
    expect(hudLab.standardEnergyBar?.compactChargeText).toBeNull();
    expect(hudLab.standardEnergyBar?.isAttackRegenOnly).toBe(true);
    expect(hudLab.standardEnergyBar?.energyGainOnNormalAttack).toBe(1);
    const stripSummary = resolveResourceStripSummary(s0Double32);
    expect(stripSummary.coreBreakRefundCount).toBe(2);

    // 背後攻撃 P1『生体電気』発動確認（敵 (4,2) に対しラビリンス (5,2) から通常攻撃）
    const backstabDs = buildLabTestDataset({
      enemies: singleEnemy,
      commands: [
        {
          id: 'aa_backstab',
          input_f: 10,
          sub_f: 0,
          actor: 'labyrinth',
          action_id: 'labyrinth_normal',
          target_unit: 'mob_single',
          purpose: 'action',
          depends_on: [],
          tier: 'core',
        },
      ],
    });
    backstabDs.charts.lab_test_chart!.initial_positions.labyrinth = { x: 5, y: 2 };
    const backstabLedger = buildDamageLedger(buildTimeline(backstabDs, 'lab_test_chart'), backstabDs.rules, backstabDs);
    const p1Entry = backstabLedger.hits[0]?.breakdown.buckets
      .find((b) => b.bucketId === 'atk_pct')
      ?.entries.find((e) => e.modifierId === 'labyrinth_p1_bioelectricity');
    expect(p1Entry?.status).toBe('active');
    expect(p1Entry?.rawValue).toBeCloseTo(0.144, 4);
  });

  it('verifies Requiem (max_charges=2, cap 40), Falulu (S0-S2: 1 charge cap 24 vs S3-S5: 2 charges cap 48), board HUD charge icons, and data-driven S4 +18 opening energy regression', () => {
    // 1. レクイエム無凸 (S0): max_charges=2, chargeCost=20, max=40
    const dsReqFal = loadClonedSampleDataset();
    dsReqFal.charts.yakuzo_requiem6_sample!.commands = [];
    const roster = dsReqFal.rosters.yakuzo_requiem6_roster!;
    const reqEntry = roster.entries.find((e) => e.convict_id === 'requiem')!;
    const falEntry = roster.entries.find((e) => e.convict_id === 'falulu')!;
    const yaoEntry = roster.entries.find((e) => e.convict_id === 'yao')!;
    const jicEntry = roster.entries.find((e) => e.convict_id === 'jichuan')!;

    reqEntry.shackle = 0;
    reqEntry.crimebrands = [];
    falEntry.shackle = 2; // 0..2枷: 1 チャージ上限 24
    falEntry.crimebrands = [];
    yaoEntry.shackle = 3; // 3枷: 開幕 0
    yaoEntry.crimebrands = [];
    jicEntry.shackle = 3; // 3枷: 開幕 0
    jicEntry.crimebrands = [];

    const simLow = buildTimeline(dsReqFal, 'yakuzo_requiem6_sample');
    const resLow = analyzeBattleResources(simLow);
    const snapLow0 = getResourceSnapshotAt(resLow, 0);
    const snapLow600 = getResourceSnapshotAt(resLow, 600); // 40 秒経過で全員満タン

    expect(snapLow0.units.requiem?.maxCharges).toBe(2);
    expect(snapLow0.units.requiem?.chargeCost).toBe(20);
    expect(snapLow0.units.requiem?.max).toBe(40);
    expect(snapLow0.units.requiem?.current).toBe(0);
    expect(snapLow600.units.requiem?.current).toBe(40);
    expect(snapLow600.units.requiem?.chargesAvailable).toBe(2);

    expect(snapLow0.units.falulu?.maxCharges).toBe(1);
    expect(snapLow0.units.falulu?.chargeCost).toBe(24);
    expect(snapLow0.units.falulu?.max).toBe(24);
    expect(snapLow600.units.falulu?.current).toBe(24); // 2枷以下は上限 24 でクランプ
    expect(snapLow600.units.falulu?.chargesAvailable).toBe(1);

    // 3枷以下では 4枷開幕 +18 が発火しないこと
    expect(snapLow0.units.yao?.current).toBe(0);
    expect(snapLow0.units.jichuan?.current).toBe(0);

    // 盤面 HUD チャージ完了アイコン検証（レクイエム 2個点灯満タン / ファルル2枷 1個点灯満タン）
    const hudReq = resolveAllyBoardHudModel({
      unitId: 'requiem',
      convict: dsReqFal.convicts.requiem,
      unitResource: snapLow600.units.requiem,
      locale: 'ja',
    });
    expect(hudReq.standardEnergyBar?.readyCharges).toBe(2);
    expect(hudReq.standardEnergyBar?.barFillRatio).toBeCloseTo(1, 5);
    expect(hudReq.standardEnergyBar?.isMaxFull).toBe(true);
    expect(hudReq.standardEnergyBar?.chargeIconMode).toBe('icons');
    expect(hudReq.standardEnergyBar?.chargeIconCount).toBe(2);

    const hudFalS2 = resolveAllyBoardHudModel({
      unitId: 'falulu',
      convict: dsReqFal.convicts.falulu,
      unitResource: snapLow600.units.falulu,
      locale: 'ja',
    });
    expect(hudFalS2.standardEnergyBar?.readyCharges).toBe(1);
    expect(hudFalS2.standardEnergyBar?.barFillRatio).toBeCloseTo(1, 5);
    expect(hudFalS2.standardEnergyBar?.isMaxFull).toBe(true);
    expect(hudFalS2.standardEnergyBar?.chargeIconMode).toBe('icons');
    expect(hudFalS2.standardEnergyBar?.chargeIconCount).toBe(1);

    // 2. ファルル 3 枷＋S4 開幕 +18 完全データ駆動回帰（requiem / falulu / yao / jichuan）
    reqEntry.shackle = 4;
    falEntry.shackle = 4; // 3枷チャージ+1 (max=48) + 4枷開幕 +18
    yaoEntry.shackle = 4; // 4枷開幕 +18
    jicEntry.shackle = 4; // 4枷開幕 +18

    const simHigh = buildTimeline(dsReqFal, 'yakuzo_requiem6_sample');
    const resHigh = analyzeBattleResources(simHigh);
    const snapHigh0 = getResourceSnapshotAt(resHigh, 0);
    const snapHigh600 = getResourceSnapshotAt(resHigh, 600);

    expect(snapHigh0.units.requiem?.current).toBe(18);
    expect(snapHigh0.units.falulu?.current).toBe(18);
    expect(snapHigh0.units.falulu?.maxCharges).toBe(2);
    expect(snapHigh0.units.falulu?.chargeCost).toBe(24);
    expect(snapHigh0.units.falulu?.max).toBe(48);
    expect(snapHigh600.units.falulu?.current).toBe(48); // 3枷以上は上限 48 でクランプ
    expect(snapHigh600.units.falulu?.chargesAvailable).toBe(2);
    expect(snapHigh0.units.yao?.current).toBe(18);
    expect(snapHigh0.units.jichuan?.current).toBe(18);

    // すべて opening_resource_bonuses 由来の opening_convict イベントとして記録されること
    const openingConvictIds = new Set(
      resHigh.gainEvents
        .filter((e) => e.kind === 'opening_convict' && e.resource === 'energy')
        .map((e) => e.targetUnitId)
    );
    expect(openingConvictIds.has('requiem')).toBe(true);
    expect(openingConvictIds.has('falulu')).toBe(true);
    expect(openingConvictIds.has('yao')).toBe(true);
    expect(openingConvictIds.has('jichuan')).toBe(true);

    const hudFalS4 = resolveAllyBoardHudModel({
      unitId: 'falulu',
      convict: dsReqFal.convicts.falulu,
      unitResource: snapHigh600.units.falulu,
      locale: 'ja',
    });
    expect(hudFalS4.standardEnergyBar?.readyCharges).toBe(2);
    expect(hudFalS4.standardEnergyBar?.barFillRatio).toBeCloseTo(1, 5);
    expect(hudFalS4.standardEnergyBar?.isMaxFull).toBe(true);
    expect(hudFalS4.standardEnergyBar?.chargeIconMode).toBe('icons');
    expect(hudFalS4.standardEnergyBar?.chargeIconCount).toBe(2);

    // 3. ハードコード撤廃確認：4枷開幕 +18 を持たないキャラ（labyrinth / emp）は S4 でも開幕 0（emp は消費 -3 のみ）
    const dsNonBonus = buildLabTestDataset({
      shackle: 4,
      extraEntries: [
        {
          convict_id: 'emp',
          level: 90,
          shackle: 4,
          compliance_pct: 100,
          overflow_level: 0,
          reforge_atk_bonus: 0,
          ecb_level: 0,
          skills: [10, 10, 10, 10],
          crimebrands: [],
          reconstructions: [],
        },
        {
          convict_id: 'che',
          level: 90,
          shackle: 4,
          compliance_pct: 100,
          overflow_level: 0,
          reforge_atk_bonus: 0,
          ecb_level: 0,
          skills: [10, 10, 10, 10],
          crimebrands: [],
          reconstructions: [],
        },
        {
          convict_id: 'demolia',
          level: 90,
          shackle: 4,
          compliance_pct: 100,
          overflow_level: 0,
          reforge_atk_bonus: 0,
          ecb_level: 0,
          skills: [10, 10, 10, 10],
          crimebrands: [],
          reconstructions: [],
        },
      ],
      extraPositions: { emp: { x: 1, y: 2 }, che: { x: 2, y: 1 }, demolia: { x: 2, y: 3 } },
    });
    const resNonBonus = analyzeBattleResources(buildTimeline(dsNonBonus, 'lab_test_chart'));
    const snapNon0 = getResourceSnapshotAt(resNonBonus, 0);
    expect(snapNon0.units.labyrinth?.current).toBe(0);
    expect(snapNon0.units.labyrinth?.chargeCost).toBe(17);
    expect(snapNon0.units.emp?.current).toBe(0);
    expect(snapNon0.units.emp?.chargeCost).toBe(25); // 28 - 3
    expect(snapNon0.units.che?.current).toBe(10); // 4枷開幕 +10
    expect(snapNon0.units.demolia?.current).toBe(0);
    expect(snapNon0.units.demolia?.chargeCost).toBe(32); // 35 - 3
    expect(snapNon0.units.demolia?.maxCharges).toBe(2); // 1枷チャージ +1
    expect(snapNon0.units.demolia?.max).toBe(64);
  });
});
