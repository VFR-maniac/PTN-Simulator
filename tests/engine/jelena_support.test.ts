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
  resolveComplianceBonus,
  resolveConvictEffectiveBaseStats,
  resolveUnitCombatStats,
} from '../../src/engine/index.ts';
import {
  ChartCommandSchema,
  formatConvictCode,
  resolveEffectiveMaxCharges,
  resolveEffectiveUltCost,
  StageSchema,
  type ChartCommand,
  type GameDataset,
  type RosterEntry,
} from '../../src/schema/index.ts';
import { resolveAllyBoardHudModel } from '../../src/ui/board_hud.ts';

function loadClonedDataset(): GameDataset {
  const loaded = loadBundledDataset();
  if (!loaded.ok) {
    throw new Error(`Bundled dataset failed: ${JSON.stringify(loaded.issues)}`);
  }
  return structuredClone(loaded.data);
}

function makeRosterEntry(
  convictId: string,
  overrides: Partial<RosterEntry> = {}
): RosterEntry {
  return {
    convict_id: convictId,
    level: 90,
    shackle: 0,
    compliance_pct: 100,
    overflow_level: 0,
    reforge_atk_bonus: 0,
    ecb_level: 0,
    skills: [10, 10, 10, 10],
    crimebrands: [],
    reconstructions: [],
    ...overrides,
  };
}

type TestChartCommandInput = Partial<ChartCommand> &
  Pick<ChartCommand, 'id' | 'input_f' | 'actor' | 'action_id'>;

function buildJelenaScenario(
  ds: GameDataset,
  params: {
    entries: RosterEntry[];
    initialPositions: Record<string, { x: number; y: number }>;
    commands: TestChartCommandInput[];
    timeLimitF?: number;
    enemyDef?: number;
    enemyMdf?: number;
  }
): string {
  const stageId = 'jelena_test_stage';
  const rosterId = 'jelena_test_roster';
  const chartId = 'jelena_test_chart';

  ds.stages[stageId] = StageSchema.parse({
    id: stageId,
    name: { ja: 'イェレナ検証ステージ', en: 'Jelena Test Stage' },
    grid: { cols: 8, rows: 5, chief_pos: { x: 0, y: 2 } },
    time_limit_f: params.timeLimitF ?? 900,
    chief_potestas_enabled: true,
    enemies: [
      {
        instance_id: 'boss_dummy',
        name: { ja: '検証ボス', en: 'Test Boss' },
        classification: 'boss',
        size: '1x1',
        allow_ally_overlap: false,
        spawn: {
          appear_f: 0,
          targetable_f: 0,
          pos: { x: 6, y: 2 },
        },
        core_spec: {
          has_core: false,
          initial_state: 'none',
          break_duration_f: 150,
          core_broken_mul: 1.5,
          expose_events: [],
        },
        stats: {
          hp: 9999999,
          def: params.enemyDef ?? 300,
          mdf: params.enemyMdf ?? 300,
        },
        path: [],
      },
    ],
  });

  ds.rosters[rosterId] = {
    id: rosterId,
    name: { ja: 'イェレナ検証編成', en: 'Jelena Test Roster' },
    entries: params.entries,
  };

  ds.charts[chartId] = {
    id: chartId,
    name: { ja: 'イェレナ検証チャート', en: 'Jelena Test Chart' },
    stage_id: stageId,
    roster_id: rosterId,
    initial_positions: params.initialPositions,
    commands: params.commands.map((c) => ChartCommandSchema.parse(c)),
    selected_buffs: [],
    selected_modules: [],
    lint_config: {
      min_global_input_gap_f: 0,
    },
  };

  return chartId;
}

describe('S-Rank Catalyst Jelena, 15fps HP/Drain/Overflow Tracker, Crit DMG Transfer, and Multi-Bearer State Markers', () => {
  it('validates Jelena Lv1/Lv90 white stats, compliance, 18-convict catalog, 2-charge 22 EG, S4 +18 opening EG, S2/S5+Mania +35% regen, and pending_verifications', () => {
    const ds = loadClonedDataset();
    expect(Object.keys(ds.convicts)).toHaveLength(19);

    const jelena = ds.convicts.jelena!;
    expect(jelena).toBeDefined();
    expect(formatConvictCode(jelena.code)).toBe('MBCC-S-016');
    expect(jelena.rarity).toBe('S');
    expect(jelena.tendency).toBe('catalyst');
    expect(jelena.base_stats?.lv1).toEqual({ hp: 1073, atk: 131, def: 54, mdf: 54 });
    expect(jelena.base_stats?.lv90).toEqual({ hp: 4613, atk: 562, def: 231, mdf: 231 });
    expect(jelena.base_stats?.block).toBe(1);

    const compMax = resolveComplianceBonus(jelena, undefined);
    expect(compMax).toMatchObject({ pct: 100, hp: 214, atk: 13, def: 0, mdf: 0 });
    const base90 = resolveConvictEffectiveBaseStats(jelena, makeRosterEntry('jelena'));
    expect(base90?.base).toEqual({ hp: 4827, atk: 575, def: 231, mdf: 231 });

    expect(resolveEffectiveUltCost(jelena, { shackle: 0 })).toBe(22);
    expect(resolveEffectiveMaxCharges(jelena, 0)).toBe(2);

    // 必須 pending_verifications 登録確認
    const pvIds = new Set((jelena.pending_verifications ?? []).map((p) => p.id));
    expect(pvIds.has('jelena_attack_speed')).toBe(true);
    expect(pvIds.has('jelena_compliance_50_atk')).toBe(true);
    expect(pvIds.has('jelena_ecb_lv2_values')).toBe(true);
    expect(pvIds.has('jelena_ecb_amp_cap_order')).toBe(true);
    expect(pvIds.has('jelena_action_frames')).toBe(true);
    expect(pvIds.has('jelena_s1_opening_range')).toBe(true);
    expect(pvIds.has('jelena_backward_move_removal')).toBe(true);
    expect(pvIds.has('jelena_overflow_eviction_order')).toBe(true);
    expect(pvIds.has('jelena_hp_model_no_enemy_hits')).toBe(true);

    // 4枷開幕+18 ＆ 狂瞳深化(+15%)+2枷(+10%)+5枷(+10%) = +35% 回能速度検証
    const chartId = buildJelenaScenario(ds, {
      entries: [makeRosterEntry('jelena', { shackle: 5 })],
      initialPositions: { jelena: { x: 2, y: 2 } },
      commands: [],
      timeLimitF: 150,
    });
    const sim = buildTimeline(ds, chartId);
    const res = analyzeBattleResources(sim);
    const snap0 = getResourceSnapshotAt(res, 0);
    const j0 = snap0.units.jelena!;
    expect(j0.current).toBeCloseTo(18, 4);
    expect(j0.max).toBe(44); // 22 * 2 charges
    expect(j0.energyRecoveryRateBonus).toBeCloseTo(0.35, 6);

    // 10秒(150F)で 18 + 10 * 1.35 = 31.5 EG
    const snap150 = getResourceSnapshotAt(res, 150);
    expect(snap150.units.jelena!.current).toBeCloseTo(31.5, 4);
  });

  it('verifies caster crit_dmg_total stat_transfer (+100% bare, +108% with +20% crit_dmg CB), ECB Liberation 1.2x/1.4x/1.6x amplification, and +200% upper cap', () => {
    // 1. 素クリダメ 150%・専属未発動: 固定 +40% + 150% * 40% = +100% (+1.00) -> 合計クリダメ倍率 2.50x
    const runCritCheck = (opts: {
      jelenaCrimebrands?: string[];
      includeSlotStats?: boolean;
      ecbLevel?: number;
      castEcb?: boolean;
      extraJelenaCritDmg?: number;
    }) => {
      const ds = loadClonedDataset();
      if (opts.extraJelenaCritDmg) {
        ds.convicts.jelena!.passives.push({
          id: 'test_extra_crit_dmg',
          label: 'Test Extra Crit DMG',
          scope: 'self',
          bucket: 'crit_dmg',
          value: opts.extraJelenaCritDmg,
        });
      }
      const cmds: TestChartCommandInput[] = [
        // 0F S1 開幕付与で req は【雨滴】所持 → 60F 必殺で【活性化】へ昇格
        { id: 'c1', input_f: 60, sub_f: 0, actor: 'jelena', action_id: 'jelena_ult', target_unit: 'requiem' },
      ];
      if (opts.castEcb) {
        cmds.push({ id: 'c2', input_f: 75, sub_f: 0, actor: 'jelena', action_id: 'jelena_ecb' });
      }
      cmds.push({
        id: 'c3',
        input_f: 90,
        sub_f: 0,
        actor: 'requiem',
        action_id: 'req_normal',
        target_pos: { x: 6, y: 2 },
      });
      const chartId = buildJelenaScenario(ds, {
        entries: [
          makeRosterEntry('jelena', {
            shackle: 4,
            ecb_level: opts.ecbLevel ?? 0,
            crimebrands: opts.jelenaCrimebrands ?? [],
          }),
          makeRosterEntry('requiem', { shackle: 0 }),
        ],
        initialPositions: {
          jelena: { x: 2, y: 2 },
          requiem: { x: 3, y: 2 }, // 正面隣接 -> S1 開幕【雨滴】自動付与
        },
        commands: cmds,
        timeLimitF: 300,
      });
      const sim = buildTimeline(ds, chartId);
      const snap = getStateAt(sim, 93, 0, { maxPriority: 20 });
      const bd = evaluateDamageBreakdown(snap, ds.rules, ds, 'requiem', 'req_normal', 'boss_dummy', {
        critMode: 'all_crit',
        includeCrimebrandSlotStats: opts.includeSlotStats ?? false,
      });
      const critBucket = bd.buckets.find((b) => b.bucketId === 'crit_dmg');
      const actEntry = critBucket?.entries.find(
        (e) => e.modifierId === 'jelena_raindrop_activated_crit_dmg' && e.status === 'active'
      );
      return { bd, actEntry, critDmgBonus: bd.critContext?.critDmgBonus ?? 0 };
    };

    // 基準 1: 素クリダメ 150%・専属未発動 -> +100% (+1.00)
    const bare = runCritCheck({});
    expect(bare.actEntry?.rawValue).toBeCloseTo(1.0, 5);
    expect(bare.bd.critContext?.critDmgMult).toBeCloseTo(2.5, 5);
    expect(bare.bd.critContext?.rawCritRate).toBeCloseTo(0.1, 5); // 【雨滴】Lv10 +10%

    // 基準 2: イェレナへクリダメ +20% 刻印（合計 170%） -> +40% + 170% * 40% = +108% (+1.08)
    const plus20 = runCritCheck({ extraJelenaCritDmg: 0.2 });
    expect(plus20.actEntry?.rawValue).toBeCloseTo(1.08, 5);
    expect(plus20.bd.critContext?.critDmgMult).toBeCloseTo(2.58, 5);

    // 基準 3: 専属【解放】Lv1 (1.2x) / Lv2 (1.4x) / Lv3 (1.6x)
    const ecb1 = runCritCheck({ ecbLevel: 1, castEcb: true });
    expect(ecb1.actEntry?.rawValue).toBeCloseTo(1.2, 5);
    const ecb2 = runCritCheck({ ecbLevel: 2, castEcb: true });
    expect(ecb2.actEntry?.rawValue).toBeCloseTo(1.4, 5);
    const ecb3 = runCritCheck({ ecbLevel: 3, castEcb: true });
    expect(ecb3.actEntry?.rawValue).toBeCloseTo(1.6, 5);

    // 基準 4: 専属 Lv3 (1.6x) + 術者クリダメ盛（+150% -> 合計 300%: 0.4 + 3.0*0.4 = 1.6 -> *1.6 = 2.56 -> 上限 +2.00 でクランプ）
    const capped = runCritCheck({ ecbLevel: 3, castEcb: true, extraJelenaCritDmg: 1.5 });
    expect(capped.actEntry?.rawValue).toBeCloseTo(2.0, 5);
    expect(capped.bd.critContext?.critDmgMult).toBeCloseTo(3.5, 5);
  });

  it('tracks 15fps deterministic HP drain (1.5%/s & 5.0%/s), 1-HP floor clamp, and P2 600-HP threshold (+1 Jelena EG & +3% DMG Up max 10 stacks)', () => {
    const ds = loadClonedDataset();
    // テスト用：1枷開幕【雨滴】付与（0F）、60Fで【活性化】（150F、60F〜210F）
    const chartId = buildJelenaScenario(ds, {
      entries: [
        makeRosterEntry('jelena', { shackle: 4 }),
        makeRosterEntry('requiem', { shackle: 0 }),
      ],
      initialPositions: {
        jelena: { x: 2, y: 2 },
        requiem: { x: 3, y: 2 },
      },
      commands: [
        { id: 'c_act', input_f: 60, sub_f: 0, actor: 'jelena', action_id: 'jelena_ult', target_unit: 'requiem' },
      ],
      timeLimitF: 600,
    });

    const sim = buildTimeline(ds, chartId);
    const reqMaxHp = resolveConvictEffectiveBaseStats(
      ds.convicts.requiem,
      makeRosterEntry('requiem')
    )!.base.hp;

    // 0F 初期化: currentHp === maxHp, drained === 0
    const s0 = getStateAt(sim, 0, 0);
    expect(s0.allies.requiem!.hpState?.maxHp).toBeCloseTo(reqMaxHp, 2);
    expect(s0.allies.requiem!.hpState?.currentHp).toBeCloseTo(reqMaxHp, 2);
    expect(s0.allies.requiem!.hpState?.cumulativeHpDrained).toBe(0);

    // 60F（4.0秒間の【雨滴】1.5%/s）: 消費量 = reqMaxHp * 0.015 * 4 = reqMaxHp * 0.06
    const expectedDrain60 = reqMaxHp * 0.015 * 4;
    const s60 = getStateAt(sim, 60, 0);
    expect(s60.allies.requiem!.hpState?.cumulativeHpDrained).toBeCloseTo(expectedDrain60, 1);
    expect(s60.allies.requiem!.hpState?.currentHp).toBeCloseTo(reqMaxHp - expectedDrain60, 1);

    // 210F（60F〜210Fの150F=10.0秒間は【活性化】5.0%/s → +50%消費）
    const expectedDrain210 = expectedDrain60 + reqMaxHp * 0.05 * 10;
    const s210 = getStateAt(sim, 210, 0);
    expect(s210.allies.requiem!.hpState?.cumulativeHpDrained).toBeCloseTo(expectedDrain210, 1);
    expect(s210.allies.requiem!.hpState?.currentHp).toBeCloseTo(reqMaxHp - expectedDrain210, 1);

    // 累計600HPごとに P2 陰雨スタック ＆ イェレナ EG +1 が厳密発火していること（Requiem 4181 * 0.56 = 2341.36 -> 3回到達）
    const expectedP2StacksAt210 = Math.min(10, Math.floor(expectedDrain210 / 600));
    expect(expectedP2StacksAt210).toBe(3);
    const p2Buff = s210.allies.requiem!.activeBuffs.find(
      (b) => b.modifier.id === 'jelena_p2_gloom_rain_dmg'
    );
    expect(p2Buff?.stacks).toBe(expectedP2StacksAt210);

    // イェレナの resources.ts に P2 由来 EG +1 が累積反映されていること
    const res = analyzeBattleResources(sim);
    const egEvents = res.gainEvents.filter(
      (e) => e.kind === 'effect_energy' && e.targetUnitId === 'jelena' && e.abs_f <= 210
    );
    const totalP2Eg = egEvents.reduce((sum, e) => sum + e.amount, 0);
    expect(totalP2Eg).toBe(expectedP2StacksAt210);

    // 1 HP 保底検証：長時間（1800F）自傷しても currentHp >= 1 で止まり、0 以下にならない
    const dsFloor = loadClonedDataset();
    const floorChartId = buildJelenaScenario(dsFloor, {
      entries: [
        makeRosterEntry('jelena', { shackle: 4 }),
        makeRosterEntry('requiem', { shackle: 0 }),
      ],
      initialPositions: { jelena: { x: 2, y: 2 }, requiem: { x: 3, y: 2 } },
      commands: [
        { id: 'c1', input_f: 60, sub_f: 0, actor: 'jelena', action_id: 'jelena_ult', target_unit: 'requiem' },
        { id: 'c2', input_f: 210, sub_f: 0, actor: 'jelena', action_id: 'jelena_ult', target_unit: 'requiem' },
      ],
      timeLimitF: 1800,
    });
    const floorSim = buildTimeline(dsFloor, floorChartId);
    const sEnd = getStateAt(floorSim, 1800, 0);
    expect(sEnd.allies.requiem!.hpState!.currentHp).toBe(1);
    expect(sEnd.allies.requiem!.hpState!.cumulativeHpDrained).toBeCloseTo(reqMaxHp - 1, 1);
  });

  it('applies sequential lifesteal -> overflowHeal -> P1 flat ATK (hit 1 boosts hit 2), enforces S0/S1 25% vs S3 40% cap, and preserves S3 P1 after Activation expires', () => {
    const runWithEnoughEg = (shackle: number) => {
      const ds = loadClonedDataset();
      // 吸血・溢れ回復の段階的検証用：中火力ヒット（部分獲得）と超高火力バースト（上限クランプ）を持つテストアクションを追加
      ds.convicts.requiem!.actions.push(
        {
          id: 'test_mid_hit',
          name: 'Test Mid Hit',
          category: 'normal',
          can_crit: true,
          input_lock_f: 0,
          cancel_guard_f: 0,
          cancel_mode: 'after_lock',
          snapshot_mode: 'on_hit',
          speed_scaling: 'fixed',
          energy_cost: 0,
          reset_on_enter: true,
          events: [
            {
              seq: 1,
              timing: { mode: 'fixed', offset_f: 0 },
              area: 'target_unit',
              confidence: 'measured',
              effects: [
                {
                  type: 'dmg',
                  pri: 20,
                  mult: 10.0,
                  defense_kind: 'magic',
                  damage_tags: ['normal', 'magic'],
                  crit_mode: 'allowed',
                  can_crit: true,
                },
              ],
            },
          ],
        },
        {
          id: 'test_huge_hit',
          name: 'Test Huge Hit',
          category: 'normal',
          can_crit: true,
          input_lock_f: 0,
          cancel_guard_f: 0,
          cancel_mode: 'after_lock',
          snapshot_mode: 'on_hit',
          speed_scaling: 'fixed',
          energy_cost: 0,
          reset_on_enter: true,
          events: [
            {
              seq: 1,
              timing: { mode: 'fixed', offset_f: 0 },
              area: 'target_unit',
              confidence: 'measured',
              effects: [
                {
                  type: 'dmg',
                  pri: 20,
                  mult: 80.0,
                  defense_kind: 'magic',
                  damage_tags: ['normal', 'magic'],
                  crit_mode: 'allowed',
                  can_crit: true,
                },
              ],
            },
          ],
        }
      );

      const chartId = buildJelenaScenario(ds, {
        entries: [
          makeRosterEntry('jelena', { shackle }),
          makeRosterEntry('requiem', { shackle: 0 }),
        ],
        initialPositions: {
          jelena: { x: 2, y: 2 },
          requiem: { x: 3, y: 2 },
        },
        commands: [
          // 開幕 0F/1F 能力付与×2 でイェレナへ +20 EG 供給 → 30F (2s) で EG>=22 到達し即【活性化】（30F〜180F）
          { id: 'emp1', input_f: 0, sub_f: 0, actor: 'chief', action_id: 'empower', target_pos: { x: 2, y: 2 }, target_unit: 'jelena' },
          { id: 'emp2', input_f: 1, sub_f: 0, actor: 'chief', action_id: 'empower', target_pos: { x: 2, y: 2 }, target_unit: 'jelena' },
          { id: 'c_ult', input_f: 30, sub_f: 0, actor: 'jelena', action_id: 'jelena_ult', target_unit: 'requiem' },
          // 35F Hit 1: 中火力（~18,000ダメ → 4%吸血 ~720HP → 溢れ回復 ~500HP → P1 ATK 部分獲得 ~+35、Hit 1 自身は P1=0）
          { id: 'hit1', input_f: 35, sub_f: 0, actor: 'requiem', action_id: 'test_mid_hit', target_pos: { x: 6, y: 2 } },
          // 40F Hit 2: Hit 1 後の部分 P1 ATK がそのまま加算されて Hit 1 よりダメージ増加＋さらに超高火力で上限クランプ到達
          { id: 'hit2', input_f: 40, sub_f: 0, actor: 'requiem', action_id: 'test_mid_hit', target_pos: { x: 6, y: 2 } },
          { id: 'hit_cap', input_f: 50, sub_f: 0, actor: 'requiem', action_id: 'test_huge_hit', target_pos: { x: 6, y: 2 } },
          // 60F Hit 3: 上限到達後の確認（S1: 25% of Jelena ATK / S3: 40% of Jelena ATK）
          { id: 'hit3', input_f: 60, sub_f: 0, actor: 'requiem', action_id: 'test_mid_hit', target_pos: { x: 6, y: 2 } },
          // 210F Hit 4: 【活性化】(180F)終了後・【雨滴】継続中 → S1 は P1 消滅、S3 は永続維持
          { id: 'hit4', input_f: 210, sub_f: 0, actor: 'requiem', action_id: 'test_mid_hit', target_pos: { x: 6, y: 2 } },
        ],
        timeLimitF: 260,
        enemyMdf: 0,
      });
      ds.rosters.jelena_test_roster!.chief_potestas = 'empower';
      const sim = buildTimeline(ds, chartId);
      const ledger = buildDamageLedger(sim, ds.rules, ds, 'ja', { critMode: 'all_crit' });
      const snap60 = getStateAt(sim, 60, 0);
      const jelenaAtk = resolveUnitCombatStats('jelena', snap60, ds, false)!.effectiveAtk;
      return { sim, ledger, jelenaAtk };
    };

    const s1 = runWithEnoughEg(1);
    const s3 = runWithEnoughEg(3);

    const s1Hit1 = s1.ledger.hits.find((h) => h.commandId === 'hit1')!;
    const s1Hit2 = s1.ledger.hits.find((h) => h.commandId === 'hit2')!;
    const s1Hit3 = s1.ledger.hits.find((h) => h.commandId === 'hit3')!;
    const s1Hit4 = s1.ledger.hits.find((h) => h.commandId === 'hit4')!;

    // 1) 逐次因果：Hit 1 は P1=0、Hit 1 の吸血溢れ回復により Hit 2 は 0 < P1 < cap かつ Hit 2 実ダメ > Hit 1 実ダメ
    const p1AtHit1 = s1Hit1.breakdown.statContext?.atkFlat ?? 0;
    const p1AtHit2 = s1Hit2.breakdown.statContext?.atkFlat ?? 0;
    const p1AtHit3 = s1Hit3.breakdown.statContext?.atkFlat ?? 0;
    const p1AtHit4 = s1Hit4.breakdown.statContext?.atkFlat ?? 0;
    expect(p1AtHit1).toBe(0);
    expect(p1AtHit2).toBeGreaterThan(0);
    expect(p1AtHit2).toBeLessThan(s1.jelenaAtk * 0.25);
    expect(s1Hit2.estimatedDamage!).toBeGreaterThan(s1Hit1.estimatedDamage!);

    // 2) 上限クランプ検証：超高火力ヒット後は厳密にイェレナ現在 ATK × 25%（S1）でクランプ
    expect(p1AtHit3).toBeCloseTo(s1.jelenaAtk * 0.25, 2);
    // 3) S1 では【活性化】終了後（210F）に P1 ATK が 0 へ消滅
    expect(p1AtHit4).toBe(0);

    // 4) S3 では上限が 40%（25% + 15%）へ拡大し、【活性化】終了後（210F）も【雨滴】継続中なら永続維持！
    const s3Hit3 = s3.ledger.hits.find((h) => h.commandId === 'hit3')!;
    const s3Hit4 = s3.ledger.hits.find((h) => h.commandId === 'hit4')!;
    const s3P1AtHit3 = s3Hit3.breakdown.statContext?.atkFlat ?? 0;
    const s3P1AtHit4 = s3Hit4.breakdown.statContext?.atkFlat ?? 0;
    expect(s3P1AtHit3).toBeCloseTo(s3.jelenaAtk * 0.40, 2);
    expect(s3P1AtHit3).toBeGreaterThan(p1AtHit3);
    expect(s3P1AtHit4).toBeCloseTo(s3.jelenaAtk * 0.40, 2);
  });

  it('enforces multi-bearer marker lifecycle: S0 cap 1 vs S1 cap 2 FIFO oldest eviction, S1 adjacent highest-ATK opening grant, backward move removal, and ECB Liberation mass activation & end mass clear', () => {
    const ds = loadClonedDataset();
    // 配置: Jelena (2,2), Requiem (3,2 正面・高ATK), Hecate (2,1 上隣接・低ATK), Yao (4,2 非隣接)
    const chartId = buildJelenaScenario(ds, {
      entries: [
        makeRosterEntry('jelena', { shackle: 4, ecb_level: 3 }),
        makeRosterEntry('requiem', { shackle: 0 }),
        makeRosterEntry('hecate', { shackle: 0 }),
        makeRosterEntry('yao', { shackle: 0 }),
      ],
      initialPositions: {
        jelena: { x: 2, y: 2 },
        requiem: { x: 3, y: 2 },
        hecate: { x: 2, y: 1 },
        yao: { x: 4, y: 2 },
      },
      commands: [
        // 0F: S1 開幕自動付与で隣接最高 ATK の requiem へ【雨滴】付与（hecate より requiem が高 ATK）
        // 60F: hecate へ【雨滴】付与 → 1枷上限 2 名なので [requiem, hecate] の 2 名保持
        { id: 'c_hec', input_f: 60, sub_f: 0, actor: 'jelena', action_id: 'jelena_ult', target_unit: 'hecate' },
        // 330F: yao へ【雨滴】付与 → 上限 2 名超過により最古の requiem が解除され [hecate, yao] へ置換
        { id: 'c_yao', input_f: 330, sub_f: 0, actor: 'jelena', action_id: 'jelena_ult', target_unit: 'yao' },
        // 360F: hecate がイェレナ (x=2) より後方 (x=1, y=1) へ移動 → hecate の【雨滴】自動消去（残り [yao]）
        { id: 'c_back', input_f: 360, sub_f: 0, actor: 'hecate', action_id: 'move', target_pos: { x: 1, y: 1 } },
        // 390F: 専属【解放】Lv3 (225F: 390F〜615F) 発動 → 保持中の yao が即時【活性化】
        { id: 'c_ecb', input_f: 390, sub_f: 0, actor: 'jelena', action_id: 'jelena_ecb' },
        // 600F (解放中): requiem へ新規【雨滴】付与 → 【解放】期間中なので即座に自動【活性化】！
        { id: 'c_req_during_ecb', input_f: 600, sub_f: 0, actor: 'jelena', action_id: 'jelena_ult', target_unit: 'requiem' },
        // 615F: 【解放】終了 → yao / requiem 双方の【雨滴】・【活性化】・連動バフが一括消去！
      ],
      timeLimitF: 700,
    });

    const sim = buildTimeline(ds, chartId);

    // 0F: 隣接最高 ATK の requiem のみ【雨滴】保持
    const s0 = getStateAt(sim, 0, 0);
    expect(s0.stateMarkerBearers['jelena:raindrop']).toEqual(['requiem']);

    // 60F: [requiem, hecate] の 2 名同時保持
    const s60 = getStateAt(sim, 60, 0);
    expect(s60.stateMarkerBearers['jelena:raindrop']).toEqual(['requiem', 'hecate']);

    // 330F: yao 付与で最古の requiem 解除（連動 P2 バフも同時消去）→ [hecate, yao]
    const s330 = getStateAt(sim, 330, 0);
    expect(s330.stateMarkerBearers['jelena:raindrop']).toEqual(['hecate', 'yao']);
    expect(
      s330.allies.requiem!.activeBuffs.some((b) => b.stateMarkerId === 'raindrop')
    ).toBe(false);

    // 360F: hecate が後方 (x=1 < casterX=2) 移動で即消去 → [yao]
    const s360 = getStateAt(sim, 360, 0);
    expect(s360.stateMarkerBearers['jelena:raindrop']).toEqual(['yao']);
    expect(
      s360.allies.hecate!.activeBuffs.some((b) => b.stateMarkerId === 'raindrop')
    ).toBe(false);

    // 390F: 専属【解放】Lv3 発動 → yao が即時【活性化】、イェレナ自身は【解放】状態フラグ保持
    const s390 = getStateAt(sim, 390, 0);
    expect('yao' in (s390.stateMarkerPromotedBearers['jelena:raindrop'] ?? {})).toBe(true);
    expect(
      s390.allies.jelena!.activeBuffs.some((b) => b.modifier.id === 'jelena_ecb_liberation')
    ).toBe(true);

    // 600F: 【解放】中の新規付与（requiem）も即時自動【活性化】
    const s600 = getStateAt(sim, 600, 0);
    expect(s600.stateMarkerBearers['jelena:raindrop']).toEqual(['requiem', 'yao']);
    expect('requiem' in (s600.stateMarkerPromotedBearers['jelena:raindrop'] ?? {})).toBe(true);
    expect('yao' in (s600.stateMarkerPromotedBearers['jelena:raindrop'] ?? {})).toBe(true);

    // 615F: 【解放】終了フレームで全保持者の【雨滴】・【活性化】・連動バフが一括消去
    const s615 = getStateAt(sim, 615, 0);
    expect(s615.stateMarkerBearers['jelena:raindrop']).toBeUndefined();
    expect(s615.stateMarkerPromotedBearers['jelena:raindrop']).toBeUndefined();
    expect(s615.allies.yao!.activeBuffs.some((b) => b.stateMarkerId === 'raindrop')).toBe(false);
    expect(s615.allies.requiem!.activeBuffs.some((b) => b.stateMarkerId === 'raindrop')).toBe(false);

    // 盤面 HUD topBadges 検証：60F（雨滴）・600F（活性化＋解放）・615F（消去済み）
    const hud60Req = resolveAllyBoardHudModel({
      unitId: 'requiem',
      convict: ds.convicts.requiem,
      allySnapshot: s60.allies.requiem,
      battleSnapshot: s60,
      dataset: ds,
      locale: 'ja',
    });
    expect(hud60Req.topBadges.some((b) => b.kind === 'state_marker')).toBe(true);

    const hud600Req = resolveAllyBoardHudModel({
      unitId: 'requiem',
      convict: ds.convicts.requiem,
      allySnapshot: s600.allies.requiem,
      battleSnapshot: s600,
      dataset: ds,
      locale: 'ja',
    });
    expect(hud600Req.topBadges.some((b) => b.kind === 'state_marker_promoted')).toBe(true);

    const hud615Req = resolveAllyBoardHudModel({
      unitId: 'requiem',
      convict: ds.convicts.requiem,
      allySnapshot: s615.allies.requiem,
      battleSnapshot: s615,
      dataset: ds,
      locale: 'ja',
    });
    expect(
      hud615Req.topBadges.some(
        (b) => b.kind === 'state_marker' || b.kind === 'state_marker_promoted'
      )
    ).toBe(false);

    // 0枷検証：開幕自動付与なし＆同時上限 1 名（2人目付与で 1人目が即解除）
    const dsS0 = loadClonedDataset();
    const s0ChartId = buildJelenaScenario(dsS0, {
      entries: [
        makeRosterEntry('jelena', { shackle: 0 }),
        makeRosterEntry('requiem', { shackle: 0 }),
        makeRosterEntry('hecate', { shackle: 0 }),
      ],
      initialPositions: {
        jelena: { x: 2, y: 2 },
        requiem: { x: 3, y: 2 },
        hecate: { x: 2, y: 1 },
      },
      commands: [
        { id: 's0_a', input_f: 300, sub_f: 0, actor: 'jelena', action_id: 'jelena_ult', target_unit: 'requiem' },
        { id: 's0_b', input_f: 600, sub_f: 0, actor: 'jelena', action_id: 'jelena_ult', target_unit: 'hecate' },
      ],
      timeLimitF: 660,
    });
    const simS0 = buildTimeline(dsS0, s0ChartId);
    expect(getStateAt(simS0, 0, 0).stateMarkerBearers['jelena:raindrop']).toBeUndefined();
    expect(getStateAt(simS0, 300, 0).stateMarkerBearers['jelena:raindrop']).toEqual(['requiem']);
    expect(getStateAt(simS0, 600, 0).stateMarkerBearers['jelena:raindrop']).toEqual(['hecate']);
  });

  it('integrates with crimebrand_finder (team_total & target_ally crit_dmg transfer) within < 500ms budget', () => {
    const ds = loadClonedDataset();
    const chartId = buildJelenaScenario(ds, {
      entries: [
        makeRosterEntry('jelena', { shackle: 4, ecb_level: 3 }),
        makeRosterEntry('requiem', { shackle: 0 }),
      ],
      initialPositions: {
        jelena: { x: 2, y: 2 },
        requiem: { x: 3, y: 2 },
      },
      commands: [
        { id: 'c_act', input_f: 60, sub_f: 0, actor: 'jelena', action_id: 'jelena_ult', target_unit: 'requiem' },
        { id: 'c_ecb', input_f: 75, sub_f: 0, actor: 'jelena', action_id: 'jelena_ecb' },
        { id: 'c_hit', input_f: 90, sub_f: 0, actor: 'requiem', action_id: 'req_normal', target_pos: { x: 6, y: 2 } },
      ],
      timeLimitF: 180,
    });

    const chart = ds.charts[chartId]!;
    const roster = ds.rosters[chart.roster_id]!;
    const result = findOptimalCrimebrands({
      dataset: ds,
      roster,
      chart,
      unitId: 'jelena',
      mode: 'chart_total',
      evaluationScope: 'team_total',
      scoreMetric: 'estimated_damage',
      includeCrimebrandSlotStats: true,
      critMode: 'all_crit',
    });

    expect(result.rankings.length).toBeGreaterThan(0);
    // イェレナ本人のクリダメ／チームバフ刻印変更がチーム総ダメージを正しく引き上げること
    expect(result.rankings[0]!.score).toBeGreaterThan(result.baseline.score);
    expect(result.meta.elapsedMs).toBeLessThan(500);
  });
});
