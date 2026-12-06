// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { describe, expect, it } from 'vitest';
import { loadBundledDataset } from '../../src/data/loader.ts';
import {
  analyzeBattleResources,
  buildDamageLedger,
  buildTimeline,
  detectSameFrameActiveCommandConflicts,
  evaluateDamageBreakdown,
  getReforgeCumulativeStatBonuses,
  getResourceSnapshotAt,
  getStateAt,
  lintTimeline,
  resolveUnitCombatStats,
  resolveUnitReforge,
} from '../../src/engine/index.ts';
import { validateDatasetIntegrity } from '../../src/safety/safety_guard.ts';
import {
  ConvictSchema,
  formatConvictCode,
  resolveEffectiveUltCost,
  type ChartCommand,
  type GameDataset,
  type GridPos,
  type RosterReforgeConfig,
  type Stage,
} from '../../src/schema/index.ts';

function cloneBundledDataset(): GameDataset {
  const loaded = loadBundledDataset();
  if (!loaded.ok) {
    throw new Error(`Bundled dataset failed: ${JSON.stringify(loaded.issues)}`);
  }
  return structuredClone(loaded.data);
}

type PartialCommand = Pick<ChartCommand, 'id' | 'input_f' | 'sub_f' | 'actor' | 'action_id'> &
  Partial<Omit<ChartCommand, 'id' | 'input_f' | 'sub_f' | 'actor' | 'action_id'>>;

function makeCmd(c: PartialCommand): ChartCommand {
  return {
    purpose: c.action_id === 'move' ? 'reposition' : 'action',
    depends_on: [],
    tier: 'core',
    ...c,
  };
}

interface OwoScenarioOptions {
  owoShackle?: number;
  owoEcbLevel?: number;
  owoSkills?: [number, number, number, number];
  owoReforge?: RosterReforgeConfig;
  owoCrimebrands?: string[];
  owoPos?: GridPos;
  allyId?: string;
  allyPos?: GridPos;
  extraAllies?: Array<{ id: string; pos: GridPos }>;
  enemies?: Array<{ id: string; pos: GridPos; cores?: number }>;
  moveLimit?: number;
  moveRestriction?: Stage['move_restriction'];
  moveRestrictionAnchor?: Stage['move_restriction_anchor'];
  commands?: PartialCommand[];
  summonDelayFrames?: number;
  moveSummonDelayFrames?: number;
}

function buildOwoTestScenario(opts: OwoScenarioOptions = {}): {
  dataset: GameDataset;
  chartId: string;
  stageId: string;
  rosterId: string;
} {
  const dataset = cloneBundledDataset();
  const allyId = opts.allyId ?? 'bianca';
  const stageId = 'test_owo_stage';
  const rosterId = 'test_owo_roster';
  const chartId = 'test_owo_chart';

  if (opts.summonDelayFrames !== undefined) {
    const ult = dataset.convicts.owo?.actions.find((a) => a.id === 'owo_ult');
    if (ult?.summon_co_cast) {
      ult.summon_co_cast.summon_delay_frames = opts.summonDelayFrames;
    }
  }
  if (opts.moveSummonDelayFrames !== undefined) {
    const ms = dataset.convicts.owo?.move_triggered_summons?.[0];
    if (ms) {
      ms.delay_frames = opts.moveSummonDelayFrames;
    }
  }

  const enemiesSpec = opts.enemies ?? [{ id: 'boss_1', pos: { x: 4, y: 2 }, cores: 2 }];
  dataset.stages[stageId] = {
    id: stageId,
    name: { ja: 'ガオ検証盤面', en: 'OwO Verification Board' },
    grid: {
      cols: 8,
      rows: 5,
      chief_pos: { x: 0, y: 2 },
      blocked_tiles: [],
      ally_blocked_tiles: [],
      spawn_tiles: [],
    },
    time_limit_f: 1800,
    chief_enabled: true,
    ...(opts.moveLimit !== undefined ? { move_limit: opts.moveLimit } : {}),
    ...(opts.moveRestriction !== undefined ? { move_restriction: opts.moveRestriction } : {}),
    ...(opts.moveRestrictionAnchor !== undefined
      ? { move_restriction_anchor: opts.moveRestrictionAnchor }
      : {}),
    stage_modifiers: [],
    enemies: enemiesSpec.map((e) => ({
      instance_id: e.id,
      name: { ja: e.id, en: e.id },
      classification: 'boss',
      size: '1x1',
      allow_ally_overlap: false,
      stat_grades: {},
      stats: { hp: 100000, def: 200, mdf: 200 },
      spawn: {
        appear_f: 0,
        targetable_f: 0,
        pos: { x: e.pos.x, y: e.pos.y },
      },
      core_spec: {
        has_core: (e.cores ?? 0) > 0,
        initial_state: (e.cores ?? 0) > 0 ? 'exposed' : 'none',
        initial_cores: e.cores ?? 0,
        break_duration_f: 150,
        expose_events: [],
      },
      path: [],
    })),
  };

  const entries = [
    {
      convict_id: 'owo',
      level: 90,
      shackle: opts.owoShackle ?? 4,
      ecb_level: opts.owoEcbLevel ?? 3,
      skills: opts.owoSkills ?? ([10, 10, 10, 10] as [number, number, number, number]),
      crimebrands: opts.owoCrimebrands ?? [],
      reconstructions: [],
      ...(opts.owoReforge ? { reforge: opts.owoReforge } : {}),
    },
    {
      convict_id: allyId,
      level: 90,
      shackle: 0,
      ecb_level: 0,
      skills: [10, 10, 10, 10] as [number, number, number, number],
      crimebrands: [],
      reconstructions: [],
    },
    ...(opts.extraAllies ?? []).map((ea) => ({
      convict_id: ea.id,
      level: 90,
      shackle: 0,
      ecb_level: 0,
      skills: [10, 10, 10, 10] as [number, number, number, number],
      crimebrands: [],
      reconstructions: [],
    })),
  ];

  dataset.rosters[rosterId] = {
    id: rosterId,
    name: { ja: 'ガオ検証編成', en: 'OwO Verification Roster' },
    chief_potestas: 'empower',
    entries,
  };

  const initialPositions: Record<string, GridPos> = {
    owo: opts.owoPos ?? { x: 3, y: 2 },
    [allyId]: opts.allyPos ?? { x: 4, y: 2 },
  };
  for (const ea of opts.extraAllies ?? []) {
    initialPositions[ea.id] = { x: ea.pos.x, y: ea.pos.y };
  }

  dataset.charts[chartId] = {
    id: chartId,
    name: { ja: 'ガオ検証譜面', en: 'OwO Verification Chart' },
    stage_id: stageId,
    roster_id: rosterId,
    initial_positions: initialPositions,
    selected_buffs: [],
    selected_modules: [],
    commands: (opts.commands ?? []).map(makeCmd),
    lint_config: {
      min_global_input_gap_f: 0,
    },
  };

  return { dataset, chartId, stageId, rosterId };
}

describe('S-Rank Endura OwO (Reforge I-IV) & Generic Summon Co-Cast / Aura / Buff Scaling Engine', () => {
  it('validates owo.yaml schema, base stats Lv1/Lv90, compliance (+400 HP / +40 DEF), S4 cost (30->27), Reforge 14 anchors (cap 21, +3600 HP / +80 DEF), and pending_verifications', () => {
    const ds = cloneBundledDataset();
    expect(Object.keys(ds.convicts)).toHaveLength(21);
    expect(ds.rules.mark_labels?.pearl_mark).toEqual({ ja: '宝珠', en: 'Pearl' });

    const owo = ds.convicts.owo!;
    expect(owo).toBeDefined();
    expect(ConvictSchema.safeParse(owo).success).toBe(true);
    expect(formatConvictCode(owo.code)).toBe('MBCC-S-168');
    expect(owo.rarity).toBe('S');
    expect(owo.tendency).toBe('endura');
    expect(owo.ult_resource).toBe('energy');
    expect(owo.initial_energy).toBe(0);
    expect(owo.attack_range).toBeUndefined();
    expect(owo.base_stats?.lv1).toEqual({ hp: 1598, atk: 109, def: 162, mdf: 150 });
    expect(owo.base_stats?.lv90).toEqual({ hp: 6871, atk: 467, def: 696, mdf: 644 });
    expect(owo.base_stats?.block).toBe(2);
    expect(owo.base_stats?.attack_speed).toBe(0.67);

    // 服従度累計確定値（HP +400, ATK 0, DEF +40, MDF 0）
    const compHp = (owo.compliance_bonuses ?? []).reduce((s, b) => s + (b.hp ?? 0), 0);
    const compDef = (owo.compliance_bonuses ?? []).reduce((s, b) => s + (b.def ?? 0), 0);
    const compAtk = (owo.compliance_bonuses ?? []).reduce((s, b) => s + (b.atk ?? 0), 0);
    const compMdf = (owo.compliance_bonuses ?? []).reduce((s, b) => s + (b.mdf ?? 0), 0);
    expect({ hp: compHp, atk: compAtk, def: compDef, mdf: compMdf }).toEqual({
      hp: 400,
      atk: 0,
      def: 40,
      mdf: 0,
    });

    // 枷 4『共感』必殺コスト 30 -> 27
    const owoUlt = owo.actions.find((a) => a.id === 'owo_ult')!;
    expect(resolveEffectiveUltCost(owo, { shackle: 0 }, owoUlt)).toBe(30);
    expect(resolveEffectiveUltCost(owo, { shackle: 3 }, owoUlt)).toBe(30);
    expect(resolveEffectiveUltCost(owo, { shackle: 4 }, owoUlt)).toBe(27);
    expect(resolveEffectiveUltCost(owo, { shackle: 5 }, owoUlt)).toBe(27);

    // 極域再構築：段階 1-4、全 14 アンカー、コスト上限 21、深化累計 HP +3600 / DEF +80
    expect(owo.reforge?.stages).toHaveLength(4);
    expect(owo.reforge?.anchors).toHaveLength(14);
    const resolvedFull = resolveUnitReforge(
      owo,
      {
        convict_id: 'owo',
        reforge: { stage: 4, selected_anchor_ids: [] },
      },
      ds.reforgeExAnchors
    );
    expect(resolvedFull.baseCostCap).toBe(16);
    expect(resolvedFull.jumpCostBonus).toBe(5);
    expect(resolvedFull.maxCost).toBe(21);
    const statsQuad = getReforgeCumulativeStatBonuses(owo, {
      reforge: { stage: 4, selected_anchor_ids: [] },
    });
    expect(statsQuad).toEqual({ hp: 3600, atk: 0, def: 80, mdf: 0 });

    // pending_verifications 4 件が日英ヒント付きで明記されていること
    expect(owo.pending_verifications).toHaveLength(4);
    // reforge_ex.yaml は空維持
    expect(Object.keys(ds.reforgeExAnchors ?? {})).toHaveLength(0);
  });

  it('auto-summons [Qixing] on vacated tile after valid move / atomic swap, enforces 300F CT, respects delay_frames, and NEVER summons on rejected moves', () => {
    // 1. 正常移動 + CT 300F 制御 + 再配置置換
    const { dataset, chartId } = buildOwoTestScenario({
      owoPos: { x: 2, y: 2 },
      allyPos: { x: 5, y: 2 },
      commands: [
        { id: 'mv1', input_f: 15, sub_f: 0, actor: 'owo', action_id: 'move', target_pos: { x: 3, y: 2 } },
        // CT 300F 未満（15 + 299 = 314F）の移動では再配置されない
        { id: 'mv2', input_f: 314, sub_f: 0, actor: 'owo', action_id: 'move', target_pos: { x: 4, y: 2 } },
        // CT 300F 満了（15 + 300 = 315F）の移動で新しい移動元 (4,2) へ置換召喚される
        { id: 'mv3', input_f: 315, sub_f: 0, actor: 'owo', action_id: 'move', target_pos: { x: 5, y: 3 } },
      ],
    });
    const sim = buildTimeline(dataset, chartId);
    const spawns = sim.events.filter((e) => e.kind === 'ally_summon_spawn');
    const despawns = sim.events.filter((e) => e.kind === 'ally_summon_despawn');
    expect(spawns).toHaveLength(2);
    expect(spawns[0]).toMatchObject({ abs_f: 15, summonId: 'qixing', pos: { x: 2, y: 2 } });
    expect(spawns[1]).toMatchObject({ abs_f: 315, summonId: 'qixing', pos: { x: 4, y: 2 } });
    expect(despawns).toHaveLength(1);
    expect(despawns[0]).toMatchObject({ abs_f: 315, reason: 'replaced', pos: { x: 2, y: 2 } });

    const snapBefore = getStateAt(sim, 14);
    expect(snapBefore.allySummons).toHaveLength(0);
    const snapAfter1 = getStateAt(sim, 20);
    expect(snapAfter1.allySummons).toHaveLength(1);
    expect(snapAfter1.allySummons[0]?.pos).toEqual({ x: 2, y: 2 });
    const snapAfter3 = getStateAt(sim, 320);
    expect(snapAfter3.allySummons).toHaveLength(1);
    expect(snapAfter3.allySummons[0]?.pos).toEqual({ x: 4, y: 2 });

    // 2. 不可分 2 人スワップでの実移動でも元のマスへ召喚される（同 F のスナップショットにも即反映）
    const swapCase = buildOwoTestScenario({
      owoPos: { x: 2, y: 2 },
      allyPos: { x: 3, y: 2 },
      moveLimit: 1,
      commands: [
        { id: 'sw1', input_f: 10, sub_f: 0, actor: 'bianca', action_id: 'move', target_pos: { x: 2, y: 2 } },
        { id: 'sw2', input_f: 10, sub_f: 1, actor: 'owo', action_id: 'move', target_pos: { x: 3, y: 2 } },
      ],
    });
    const simSwap = buildTimeline(swapCase.dataset, swapCase.chartId);
    expect(simSwap.rejectedCommands).toHaveLength(0);
    const swapSnap = getStateAt(simSwap, 10);
    expect(swapSnap.allySummons).toHaveLength(1);
    expect(swapSnap.allySummons[0]?.pos).toEqual({ x: 2, y: 2 });

    // 3. 残移動不足（move_limit: 0）による不発移動では絶対に【七星】が召喚されない
    const zeroMoveCase = buildOwoTestScenario({
      owoPos: { x: 2, y: 2 },
      moveLimit: 0,
      commands: [
        { id: 'mv_fail', input_f: 15, sub_f: 0, actor: 'owo', action_id: 'move', target_pos: { x: 3, y: 2 } },
      ],
    });
    const simZero = buildTimeline(zeroMoveCase.dataset, zeroMoveCase.chartId);
    expect(simZero.rejectedCommands).toHaveLength(1);
    expect(simZero.rejectedCommands[0]?.reason).toBe('insufficient_move_count');
    expect(simZero.events.filter((e) => e.kind === 'ally_summon_spawn')).toHaveLength(0);
    expect(getStateAt(simZero, 20).allySummons).toHaveLength(0);

    // 4. 移動範囲制限外による不発移動（スワップ含む）でも絶対に【七星】が召喚されない
    const restrictedCase = buildOwoTestScenario({
      owoPos: { x: 2, y: 2 },
      allyPos: { x: 6, y: 2 },
      moveRestriction: 'cross',
      moveRestrictionAnchor: 'unit',
      commands: [
        { id: 'mv_oob', input_f: 15, sub_f: 0, actor: 'owo', action_id: 'move', target_pos: { x: 6, y: 2 } },
        { id: 'mv_oob_p', input_f: 15, sub_f: 1, actor: 'bianca', action_id: 'move', target_pos: { x: 2, y: 2 } },
      ],
    });
    const simRestricted = buildTimeline(restrictedCase.dataset, restrictedCase.chartId);
    expect(simRestricted.rejectedCommands.length).toBeGreaterThanOrEqual(1);
    expect(simRestricted.events.filter((e) => e.kind === 'ally_summon_spawn')).toHaveLength(0);

    // 5. delay_frames 設定で召喚発生フレームが遅延できること
    const delayCase = buildOwoTestScenario({
      owoPos: { x: 2, y: 2 },
      moveSummonDelayFrames: 4,
      commands: [
        { id: 'mv_d', input_f: 15, sub_f: 0, actor: 'owo', action_id: 'move', target_pos: { x: 3, y: 2 } },
      ],
    });
    const simDelay = buildTimeline(delayCase.dataset, delayCase.chartId);
    expect(getStateAt(simDelay, 18).allySummons).toHaveLength(0);
    expect(getStateAt(simDelay, 19).allySummons).toHaveLength(1);
  });

  it('co-casts Ult from [Qixing] for 2 core DMG on overlapping enemy, non-stacking 1x Crit/S3 buffs, and supports summon_delay_frames offset', () => {
    const { dataset, chartId } = buildOwoTestScenario({
      owoShackle: 4,
      owoPos: { x: 2, y: 2 },
      allyId: 'bianca',
      allyPos: { x: 3, y: 2 },
      extraAllies: [
        { id: 'emp', pos: { x: 1, y: 2 } },
        { id: 'hella', pos: { x: 7, y: 4 } },
      ],
      enemies: [
        { id: 'boss_overlap', pos: { x: 3, y: 2 }, cores: 2 },
        { id: 'mob_qixing', pos: { x: 1, y: 2 }, cores: 2 },
      ],
      summonDelayFrames: 4,
      commands: [
        { id: 'mv1', input_f: 15, sub_f: 0, actor: 'owo', action_id: 'move', target_pos: { x: 4, y: 2 } },
        { id: 'ult1', input_f: 420, sub_f: 0, actor: 'owo', action_id: 'owo_ult' },
      ],
    });
    const sim = buildTimeline(dataset, chartId);
    expect(sim.rejectedCommands).toHaveLength(0);

    // 本体着弾 423F（420 + 3F）：まだ七星連動（427F）は未着弾
    const snap423 = getStateAt(sim, 423);
    expect(snap423.enemies.boss_overlap?.currentCores).toBe(1);
    expect(snap423.enemies.mob_qixing?.currentCores).toBe(2);
    expect(snap423.allies.bianca?.activeBuffs.find((b) => b.modifier.id === 'owo_ult_crit_rate')?.stacks).toBe(1);
    expect(snap423.allies.emp?.activeBuffs.find((b) => b.modifier.id === 'owo_ult_crit_rate')).toBeUndefined();

    // 七星連動着弾 427F（423 + 4F）：重なり敵は 2 コア破壊、七星のみ敵は 1 コア削れ、重なり味方は 1 重のまま後着更新
    const snap427 = getStateAt(sim, 427);
    expect(snap427.enemies.boss_overlap?.currentCores).toBe(0);
    expect(snap427.enemies.boss_overlap?.coreState).toBe('broken');
    expect(snap427.enemies.mob_qixing?.currentCores).toBe(1);

    const biancaCrit = snap427.allies.bianca?.activeBuffs.find((b) => b.modifier.id === 'owo_ult_crit_rate');
    const biancaAtk = snap427.allies.bianca?.activeBuffs.find((b) => b.modifier.id === 'owo_s3_atk_up');
    expect(biancaCrit?.stacks).toBe(1);
    expect(biancaCrit?.expiresAtF).toBe(427 + 150);
    expect(biancaAtk?.stacks).toBe(1);
    expect(biancaAtk?.expiresAtF).toBe(427 + 150);

    const empCrit = snap427.allies.emp?.activeBuffs.find((b) => b.modifier.id === 'owo_ult_crit_rate');
    expect(empCrit?.stacks).toBe(1);
    expect(empCrit?.expiresAtF).toBe(427 + 150);

    expect(snap427.allies.hella?.activeBuffs.find((b) => b.modifier.id === 'owo_ult_crit_rate')).toBeUndefined();
    expect(snap427.allies.hella?.activeBuffs.find((b) => b.modifier.id === 'owo_s3_atk_up')).toBeUndefined();
  });

  it('applies 1 stack of ECB [Pearl] (+10% at Lv3) without [Qixing] and 2 stacks (+20% at Lv3) with [Qixing], excluding self', () => {
    // 1. 【七星】不在時 -> 1 スタック（Lv3 +10%）
    const withoutQixing = buildOwoTestScenario({
      owoEcbLevel: 3,
      commands: [
        { id: 'ecb_self', input_f: 10, sub_f: 0, actor: 'owo', action_id: 'owo_ecb', target_unit: 'owo' },
        { id: 'ecb_ally', input_f: 90, sub_f: 0, actor: 'owo', action_id: 'owo_ecb', target_unit: 'bianca' },
        { id: 'aa1', input_f: 100, sub_f: 0, actor: 'bianca', action_id: 'bianca_normal', target_unit: 'boss_1' },
      ],
    });
    const simNoQ = buildTimeline(withoutQixing.dataset, withoutQixing.chartId);
    const snapNoQ = getStateAt(simNoQ, 100);
    expect(snapNoQ.allies.owo?.activeBuffs.find((b) => b.modifier.id === 'pearl_mark')).toBeUndefined();
    const pearl1 = snapNoQ.allies.bianca?.activeBuffs.find((b) => b.modifier.id === 'pearl_mark');
    expect(pearl1?.stacks).toBe(1);

    const bdNoQ = evaluateDamageBreakdown(
      snapNoQ,
      withoutQixing.dataset.rules,
      withoutQixing.dataset,
      'bianca',
      'bianca_normal',
      'boss_1'
    );
    const pearlEntryNoQ = bdNoQ.buckets
      .find((b) => b.bucketId === 'dmg_up')!
      .entries.find((e) => e.modifierId === 'pearl_mark');
    expect(pearlEntryNoQ?.status).toBe('active');
    expect(pearlEntryNoQ?.rawValue).toBeCloseTo(0.10, 6);

    // 2. 【七星】存在時 -> 同時発動で 2 スタック（Lv3 +20%）
    const withQixing = buildOwoTestScenario({
      owoEcbLevel: 3,
      owoPos: { x: 2, y: 2 },
      commands: [
        { id: 'mv1', input_f: 15, sub_f: 0, actor: 'owo', action_id: 'move', target_pos: { x: 3, y: 2 } },
        { id: 'ecb1', input_f: 30, sub_f: 0, actor: 'owo', action_id: 'owo_ecb', target_unit: 'bianca' },
      ],
    });
    const simWithQ = buildTimeline(withQixing.dataset, withQixing.chartId);
    const snapWithQ = getStateAt(simWithQ, 40);
    const pearl2 = snapWithQ.allies.bianca?.activeBuffs.find((b) => b.modifier.id === 'pearl_mark');
    expect(pearl2?.stacks).toBe(2);

    const bdWithQ = evaluateDamageBreakdown(
      snapWithQ,
      withQixing.dataset.rules,
      withQixing.dataset,
      'bianca',
      'bianca_normal',
      'boss_1'
    );
    const pearlEntryWithQ = bdWithQ.buckets
      .find((b) => b.bucketId === 'dmg_up')!
      .entries.find((e) => e.modifierId === 'pearl_mark');
    expect(pearlEntryWithQ?.status).toBe('active');
    expect(pearlEntryWithQ?.rawValue).toBeCloseTo(0.20, 6);
  });

  it('replaces P1 DEF% with +24% energy recovery rate via Reforge I [Lion Blessing] while [Qixing] is active and stacks with Stage III +15% (+39% total)', () => {
    // 1. 通常 P1（再構築 OFF）：【七星】召喚前は DEF +0%、召喚後は DEF +24%
    const baseCase = buildOwoTestScenario({
      owoShackle: 0,
      owoPos: { x: 2, y: 2 },
      commands: [
        { id: 'mv1', input_f: 15, sub_f: 0, actor: 'owo', action_id: 'move', target_pos: { x: 3, y: 2 } },
      ],
    });
    const simBase = buildTimeline(baseCase.dataset, baseCase.chartId);
    const baseStatsBefore = resolveUnitCombatStats('owo', getStateAt(simBase, 10), baseCase.dataset, false)!;
    const baseStatsAfter = resolveUnitCombatStats('owo', getStateAt(simBase, 20), baseCase.dataset, false)!;
    expect(baseStatsAfter.effectiveDef).toBeCloseTo(baseStatsBefore.baseDef * 1.24, 2);

    // 2. 再構築『獅魂の加護』(+24% 回能, P1 DEF 置換) + 『エネルギー・再構築』(+15% 回能)
    const reforgeCase = buildOwoTestScenario({
      owoShackle: 4, // Ult cost 27
      owoPos: { x: 2, y: 2 },
      owoReforge: {
        stage: 3,
        selected_anchor_ids: ['owo_s1_lion_blessing', 'owo_s3_energy'],
      },
      commands: [
        { id: 'mv1', input_f: 15, sub_f: 0, actor: 'owo', action_id: 'move', target_pos: { x: 3, y: 2 } },
        // 15F まで 1.15/s (1.15 EG)、15F 以降は 1.39/s -> 300F 時点で 1.15 + 19*1.39 = 27.56 >= 27 EG 到達
        { id: 'ult_fast', input_f: 300, sub_f: 0, actor: 'owo', action_id: 'owo_ult' },
      ],
    });
    const simRf = buildTimeline(reforgeCase.dataset, reforgeCase.chartId);
    expect(simRf.rejectedCommands).toHaveLength(0);

    // P1 DEF% は置換無効化されていること（2枷 +5% のみ乗る）
    const rfStatsAfter = resolveUnitCombatStats('owo', getStateAt(simRf, 20), reforgeCase.dataset, false)!;
    expect(rfStatsAfter.effectiveDef).toBeCloseTo(rfStatsAfter.baseDef * 1.05, 2);

    // 回能速度の厳密検証：召喚前(15Fまで)は +15% のみ、召喚後(16F以降)は +15% + 24% = +39%
    const res = analyzeBattleResources(simRf);
    const egAt15 = getResourceSnapshotAt(res, 15).units.owo!.current;
    expect(egAt15).toBeCloseTo(1.15, 3);
    const egAt165 = getResourceSnapshotAt(res, 165).units.owo!.current; // 15F (1.15) + 10s * 1.39 = 15.05
    expect(egAt165).toBeCloseTo(1.15 + 13.9, 2);
  });

  it('evaluates P2 [Auspicious Lion Dance] spatial aura (S1 max 1 stack vs Reforge IV [Rousing Lion] all_board max 2 stacks)', () => {
    // 1. S1・再構築 OFF：本体(4,2)＆七星(2,2) 重なり味方 bianca(3,2) は最大 1 重 (+8%)、遠方 hella(7,4) は範囲外 (0%)
    const s1Case = buildOwoTestScenario({
      owoShackle: 1,
      owoPos: { x: 2, y: 2 },
      allyId: 'bianca',
      allyPos: { x: 3, y: 2 },
      extraAllies: [{ id: 'hella', pos: { x: 7, y: 4 } }],
      commands: [
        { id: 'mv1', input_f: 15, sub_f: 0, actor: 'owo', action_id: 'move', target_pos: { x: 4, y: 2 } },
      ],
    });
    const simS1 = buildTimeline(s1Case.dataset, s1Case.chartId);
    const snapS1 = getStateAt(simS1, 20);
    const bdBiancaS1 = evaluateDamageBreakdown(
      snapS1,
      s1Case.dataset.rules,
      s1Case.dataset,
      'bianca',
      'bianca_normal',
      'boss_1'
    );
    const p2BiancaS1 = bdBiancaS1.buckets
      .find((b) => b.bucketId === 'atk_pct')!
      .entries.find((e) => e.modifierId === 'owo_p2_atk_aura');
    expect(p2BiancaS1?.status).toBe('active');
    expect(p2BiancaS1?.rawValue).toBeCloseTo(0.08, 6);

    const bdHellaS1 = evaluateDamageBreakdown(
      snapS1,
      s1Case.dataset.rules,
      s1Case.dataset,
      'hella',
      'hella_normal',
      'boss_1'
    );
    const p2HellaS1 = bdHellaS1.buckets
      .find((b) => b.bucketId === 'atk_pct')!
      .entries.find((e) => e.modifierId === 'owo_p2_atk_aura');
    expect(p2HellaS1?.status).toBe('inactive_condition');

    // 2. S1 + 段階Ⅳ『奮い立つ獅子』：遠方 hella(7,4) にも届き、【七星】不在時は 1 重 (+8%)、存在時は 2 重 (+16%)
    const rousingCase = buildOwoTestScenario({
      owoShackle: 1,
      owoPos: { x: 2, y: 2 },
      allyId: 'hella',
      allyPos: { x: 7, y: 4 },
      owoReforge: {
        stage: 4,
        selected_anchor_ids: ['owo_s4_rousing_lion'],
      },
      commands: [
        { id: 'mv1', input_f: 30, sub_f: 0, actor: 'owo', action_id: 'move', target_pos: { x: 3, y: 2 } },
      ],
    });
    const simRousing = buildTimeline(rousingCase.dataset, rousingCase.chartId);

    const bdBeforeQ = evaluateDamageBreakdown(
      getStateAt(simRousing, 10),
      rousingCase.dataset.rules,
      rousingCase.dataset,
      'hella',
      'hella_normal',
      'boss_1'
    );
    const p2BeforeQ = bdBeforeQ.buckets
      .find((b) => b.bucketId === 'atk_pct')!
      .entries.find((e) => e.modifierId === 'owo_p2_atk_aura');
    expect(p2BeforeQ?.status).toBe('active');
    expect(p2BeforeQ?.rawValue).toBeCloseTo(0.08, 6);

    const bdAfterQ = evaluateDamageBreakdown(
      getStateAt(simRousing, 40),
      rousingCase.dataset.rules,
      rousingCase.dataset,
      'hella',
      'hella_normal',
      'boss_1'
    );
    const p2AfterQ = bdAfterQ.buckets
      .find((b) => b.bucketId === 'atk_pct')!
      .entries.find((e) => e.modifierId === 'owo_p2_atk_aura');
    expect(p2AfterQ?.status).toBe('active');
    expect(p2AfterQ?.rawValue).toBeCloseTo(0.16, 6);
  });

  it('enforces Stage II exclusive choice (Duration +75F vs Resonance x1.25) and matches all verified Reforge IV multiplicative buff values exactly', () => {
    const ds = cloneBundledDataset();
    // 1. 段階Ⅱ排他選択（祥福招来 vs 瑞気共鳴）の同時選択拒否
    const conflict = resolveUnitReforge(
      ds.convicts.owo,
      {
        convict_id: 'owo',
        reforge: {
          stage: 4,
          selected_anchor_ids: ['owo_s2_auspicious_arrival', 'owo_s2_auspicious_resonance'],
        },
      },
      ds.reforgeExAnchors
    );
    expect(conflict.issues.some((i) => i.code === 'REFORGE_EXCLUSIVE_GROUP_CONFLICT')).toBe(true);

    // 2. 『祥福招来・選択』持続 +75F（150F -> 225F = 15 秒）
    const extCase = buildOwoTestScenario({
      owoShackle: 4,
      owoReforge: {
        stage: 2,
        selected_anchor_ids: ['owo_s2_auspicious_arrival'],
      },
      commands: [
        { id: 'ult1', input_f: 420, sub_f: 0, actor: 'owo', action_id: 'owo_ult' },
      ],
    });
    const simExt = buildTimeline(extCase.dataset, extCase.chartId);
    const snapExt = getStateAt(simExt, 425);
    const critBuffExt = snapExt.allies.bianca?.activeBuffs.find((b) => b.modifier.id === 'owo_ult_crit_rate');
    const atkBuffExt = snapExt.allies.bianca?.activeBuffs.find((b) => b.modifier.id === 'owo_s3_atk_up');
    expect(critBuffExt?.expiresAtF).toBe(423 + 225);
    expect(atkBuffExt?.expiresAtF).toBe(423 + 225);

    // 3. 実機確定乗算検算：瑞気共鳴(×1.25) × 珠勢輝く(×1.25) + 奮い立つ獅子(2重) + 専属【宝珠】Lv3(2重)
    const fullCase = buildOwoTestScenario({
      owoShackle: 4,
      owoEcbLevel: 3,
      owoSkills: [10, 10, 10, 10],
      owoPos: { x: 2, y: 2 },
      allyId: 'bianca',
      allyPos: { x: 3, y: 2 },
      extraAllies: [{ id: 'emp', pos: { x: 3, y: 3 } }], // 【宝珠】未所持の比較味方
      owoReforge: {
        stage: 4,
        selected_anchor_ids: [
          'owo_s1_lion_blessing',
          'owo_s2_auspicious_resonance',
          'owo_s3_energy',
          'owo_s4_pearl_radiance',
          'owo_s4_rousing_lion',
        ],
      },
      commands: [
        { id: 'mv1', input_f: 15, sub_f: 0, actor: 'owo', action_id: 'move', target_pos: { x: 4, y: 2 } },
        { id: 'ecb1', input_f: 30, sub_f: 0, actor: 'owo', action_id: 'owo_ecb', target_unit: 'bianca' },
        { id: 'ult1', input_f: 330, sub_f: 0, actor: 'owo', action_id: 'owo_ult' },
        { id: 'bianca_aa', input_f: 340, sub_f: 0, actor: 'bianca', action_id: 'bianca_normal', target_unit: 'boss_1' },
        { id: 'emp_aa', input_f: 345, sub_f: 0, actor: 'emp', action_id: 'emp_normal', target_unit: 'boss_1' },
      ],
    });
    const simFull = buildTimeline(fullCase.dataset, fullCase.chartId);
    expect(simFull.rejectedCommands).toHaveLength(0);

    const ledger = buildDamageLedger(simFull, fullCase.dataset.rules, fullCase.dataset, 'ja', {
      critMode: 'expected',
    });
    const biancaHit = ledger.hits.find((h) => h.casterId === 'bianca')!;
    expect(biancaHit).toBeDefined();
    const bdBianca = biancaHit.breakdown;

    // 必殺クリ率 (Lv10 30%) * 1.25 * 1.25 = 0.46875 (46.875%)
    const critEntry = bdBianca.buckets
      .find((b) => b.bucketId === 'crit_rate')!
      .entries.find((e) => e.modifierId === 'owo_ult_crit_rate');
    expect(critEntry?.status).toBe('active');
    expect(critEntry?.rawValue).toBe(0.46875);

    // 枷 3『激励』ATK (12%) * 1.25 * 1.25 = 0.1875 (18.75%)
    const atkBucket = bdBianca.buckets.find((b) => b.bucketId === 'atk_pct')!;
    const s3AtkEntry = atkBucket.entries.find((e) => e.modifierId === 'owo_s3_atk_up');
    expect(s3AtkEntry?.status).toBe('active');
    expect(s3AtkEntry?.rawValue).toBe(0.1875);

    // P2『招福獅子舞』ATK (Lv10 8% * 2 重 * 1.25) = 0.20 (20%)
    const p2AtkEntry = atkBucket.entries.find((e) => e.modifierId === 'owo_p2_atk_aura');
    expect(p2AtkEntry?.status).toBe('active');
    expect(p2AtkEntry?.rawValue).toBe(0.2);

    // 枷 3 + P2 合算 = 38.75% (0.3875)
    expect((s3AtkEntry?.rawValue ?? 0) + (p2AtkEntry?.rawValue ?? 0)).toBe(0.3875);

    // 専属【宝珠】(Lv3 10% * 2 重 * 1.25) = 0.25 (25%)
    const pearlEntry = bdBianca.buckets
      .find((b) => b.bucketId === 'dmg_up')!
      .entries.find((e) => e.modifierId === 'pearl_mark');
    expect(pearlEntry?.status).toBe('active');
    expect(pearlEntry?.rawValue).toBe(0.25);

    // 比較：【宝珠】未所持の味方 emp には『珠勢輝く』が掛からず『瑞気共鳴』のみ適用される
    const empHit = ledger.hits.find((h) => h.casterId === 'emp')!;
    expect(empHit).toBeDefined();
    const bdEmp = empHit.breakdown;
    expect(
      bdEmp.buckets
        .find((b) => b.bucketId === 'crit_rate')!
        .entries.find((e) => e.modifierId === 'owo_ult_crit_rate')?.rawValue
    ).toBe(0.375); // 0.30 * 1.25
    expect(
      bdEmp.buckets
        .find((b) => b.bucketId === 'atk_pct')!
        .entries.find((e) => e.modifierId === 'owo_s3_atk_up')?.rawValue
    ).toBe(0.15); // 0.12 * 1.25
    expect(
      bdEmp.buckets
        .find((b) => b.bucketId === 'atk_pct')!
        .entries.find((e) => e.modifierId === 'owo_p2_atk_aura')?.rawValue
    ).toBe(0.16); // 0.08 * 2
  });

  it('maintains zero regression and < 500ms timeline/ledger budget across public presets', () => {
    const ds = cloneBundledDataset();
    const t0 = performance.now();
    for (const chartId of ['yakuzo_requiem6_sample', 'starter6_sample', 'waves_sample']) {
      const sim = buildTimeline(ds, chartId);
      const ledger = buildDamageLedger(sim);
      const diagnostics = lintTimeline(sim);
      expect(sim.events.length).toBeGreaterThan(0);
      expect(ledger.hits.length).toBeGreaterThan(0);
      expect(Array.isArray(diagnostics)).toBe(true);
    }
    const elapsedMs = performance.now() - t0;
    expect(elapsedMs).toBeLessThan(500);
  });

  it('casts OwO Ult instantaneously without target_pos and propagates moved Qixing coordinates to snapshot, Ult co-cast, and P2 spatial aura', () => {
    const sc = buildOwoTestScenario({
      owoShackle: 4,
      owoPos: { x: 2, y: 2 },
      allyId: 'bianca',
      allyPos: { x: 6, y: 2 }, // outside (2,2) 3x3 and (3,2) 3x3, inside (5,2) 3x3
      extraAllies: [{ id: 'emp', pos: { x: 1, y: 2 } }], // inside old Qixing (2,2) 3x3, outside new Qixing (5,2) 3x3 and OwO (3,2) 3x3
      enemies: [
        { id: 'enemy_body', pos: { x: 3, y: 1 }, cores: 1 }, // in OwO (3,2) 3x3 only
        { id: 'enemy_moved_qixing', pos: { x: 6, y: 1 }, cores: 1 }, // in moved Qixing (5,2) 3x3 only
      ],
      commands: [
        // 15F: OwO moves (2,2)->(3,2) -> summons movable [Qixing] at (2,2)
        { id: 'c_owo_move', input_f: 15, sub_f: 0, actor: 'owo', action_id: 'move', target_pos: { x: 3, y: 2 } },
        // 30F: Move [Qixing] from (2,2) to (5,2) (must NOT trigger OwO's move-summon trait)
        {
          id: 'c_qixing_move',
          input_f: 30,
          sub_f: 0,
          actor: 'owo',
          summon_id: 'qixing',
          action_id: 'move',
          target_pos: { x: 5, y: 2 },
        },
        // 420F: OwO has 27+ EG (S4), casts owo_ult WITHOUT target_pos (instant cast!)
        { id: 'c_owo_ult', input_f: 420, sub_f: 0, actor: 'owo', action_id: 'owo_ult' },
        // 430F: Bianca & EMP attack to verify P2 aura + Ult buff coordinates
        { id: 'c_bianca_aa', input_f: 430, sub_f: 0, actor: 'bianca', action_id: 'bianca_normal', target_unit: 'enemy_moved_qixing' },
        { id: 'c_emp_aa', input_f: 430, sub_f: 1, actor: 'emp', action_id: 'emp_normal', target_unit: 'enemy_body' },
      ],
    });

    const sim = buildTimeline(sc.dataset, sc.chartId);
    expect(sim.rejectedCommands).toHaveLength(0);

    // Before Qixing moves (20F): Qixing is at (2,2), movable: true, and EMP (1,2) is in P2 aura while Bianca (6,2) is not
    const snap20 = getStateAt(sim, 20, 0);
    expect(snap20.allySummons).toHaveLength(1);
    expect(snap20.allySummons[0]!.pos).toEqual({ x: 2, y: 2 });
    expect(snap20.allySummons[0]!.movable).toBe(true);
    expect(snap20.allies.owo!.pos).toEqual({ x: 3, y: 2 });

    // After Qixing moves (35F): Qixing is at (5,2), OwO stayed at (3,2), and no duplicate summon was spawned
    const snap35 = getStateAt(sim, 35, 0);
    expect(snap35.allySummons).toHaveLength(1);
    expect(snap35.allySummons[0]!.pos).toEqual({ x: 5, y: 2 });
    expect(snap35.allies.owo!.pos).toEqual({ x: 3, y: 2 });
    const spawnEvents = sim.events.filter((e) => e.kind === 'ally_summon_spawn');
    expect(spawnEvents).toHaveLength(1);

    // Ult at 420F (+3F -> 423F) without target_pos breaks BOTH enemy_body (around OwO 3,2) AND enemy_moved_qixing (around moved Qixing 5,2)
    const snap425 = getStateAt(sim, 425, 0);
    expect(snap425.enemies.enemy_body!.coreState).toBe('broken');
    expect(snap425.enemies.enemy_moved_qixing!.coreState).toBe('broken');

    // Bianca at (6,2) receives Ult Crit Rate (from moved Qixing 5,2) AND P2 ATK aura (from moved Qixing 5,2)
    const ledger = buildDamageLedger(sim);
    const biancaHit = ledger.hits.find((h) => h.casterId === 'bianca')!;
    expect(
      biancaHit.breakdown.buckets
        .find((b) => b.bucketId === 'crit_rate')!
        .entries.find((e) => e.modifierId === 'owo_ult_crit_rate')?.status
    ).toBe('active');
    expect(
      biancaHit.breakdown.buckets
        .find((b) => b.bucketId === 'atk_pct')!
        .entries.find((e) => e.modifierId === 'owo_p2_atk_aura')?.status
    ).toBe('active');

    // EMP at (1,2) is now outside both OwO (3,2) 3x3 and moved Qixing (5,2) 3x3 -> P2 aura inactive!
    const empHit = ledger.hits.find((h) => h.casterId === 'emp')!;
    const empP2 = empHit.breakdown.buckets
      .find((b) => b.bucketId === 'atk_pct')!
      .entries.find((e) => e.modifierId === 'owo_p2_atk_aura');
    expect(empP2?.status ?? 'inactive_condition').not.toBe('active');
  });

  it('handles atomic swaps between Qixing and OwO (before & after 300F CT in both orders) without triggering Qixing solo move-summon or infinite loops', () => {
    // Case 1: Qixing solo move after 300F CT must NOT trigger OwO's move_triggered_summons
    const scSoloAfterCt = buildOwoTestScenario({
      owoPos: { x: 2, y: 2 },
      moveLimit: 10,
      commands: [
        { id: 'c1', input_f: 15, sub_f: 0, actor: 'owo', action_id: 'move', target_pos: { x: 3, y: 2 } },
        {
          id: 'c2',
          input_f: 350, // > 15 + 300 CT
          sub_f: 0,
          actor: 'owo',
          summon_id: 'qixing',
          action_id: 'move',
          target_pos: { x: 4, y: 2 },
        },
      ],
    });
    const simSolo = buildTimeline(scSoloAfterCt.dataset, scSoloAfterCt.chartId);
    expect(simSolo.events.filter((e) => e.kind === 'ally_summon_spawn')).toHaveLength(1);
    expect(getStateAt(simSolo, 360, 0).allySummons[0]!.pos).toEqual({ x: 4, y: 2 });
    expect(getStateAt(simSolo, 360, 0).remainingMoves).toBe(8);

    // Case 2: Swap Qixing (primary sub_f=0) <-> OwO (partner sub_f=1) at 60F (before CT) AND OwO (primary) <-> Qixing (partner) at 360F (after CT)
    const scSwap = buildOwoTestScenario({
      owoPos: { x: 2, y: 2 },
      moveLimit: 10,
      commands: [
        // 15F: OwO (2,2)->(3,2), Qixing#1 spawns at (2,2) [usedMoves = 1]
        { id: 'm0', input_f: 15, sub_f: 0, actor: 'owo', action_id: 'move', target_pos: { x: 3, y: 2 } },
        // 60F (before CT): Qixing (2,2)->(3,2) swaps with OwO (3,2)->(2,2) [usedMoves = 2]
        { id: 's1_q', input_f: 60, sub_f: 0, actor: 'owo', summon_id: 'qixing', action_id: 'move', target_pos: { x: 3, y: 2 } },
        { id: 's1_o', input_f: 60, sub_f: 1, actor: 'owo', action_id: 'move', target_pos: { x: 2, y: 2 } },
        // 360F (after 300F CT): OwO (2,2)->(3,2) swaps with Qixing (3,2)->(2,2) [usedMoves = 3, CT triggers Qixing#2 at (2,2) replacing #1]
        { id: 's2_o', input_f: 360, sub_f: 0, actor: 'owo', action_id: 'move', target_pos: { x: 3, y: 2 } },
        { id: 's2_q', input_f: 360, sub_f: 1, actor: 'owo', summon_id: 'qixing', action_id: 'move', target_pos: { x: 2, y: 2 } },
      ],
    });

    // Neither swap frame should trigger a 1F active command conflict
    expect(
      detectSameFrameActiveCommandConflicts(scSwap.dataset.charts[scSwap.chartId]!, scSwap.dataset)
    ).toEqual([]);

    const simSwap = buildTimeline(scSwap.dataset, scSwap.chartId);
    expect(simSwap.rejectedCommands).toHaveLength(0);

    const snap60 = getStateAt(simSwap, 60, 0);
    expect(snap60.allies.owo!.pos).toEqual({ x: 2, y: 2 });
    expect(snap60.allySummons).toHaveLength(1);
    expect(snap60.allySummons[0]!.pos).toEqual({ x: 3, y: 2 });
    expect(snap60.usedMoves).toBe(2);
    expect(snap60.remainingMoves).toBe(8);

    const snap360 = getStateAt(simSwap, 360, 0);
    expect(snap360.allies.owo!.pos).toEqual({ x: 3, y: 2 });
    expect(snap360.allySummons).toHaveLength(1);
    expect(snap360.allySummons[0]!.pos).toEqual({ x: 2, y: 2 });
    expect(snap360.usedMoves).toBe(3);
    expect(snap360.remainingMoves).toBe(7);
    expect(simSwap.events.filter((e) => e.kind === 'ally_summon_spawn')).toHaveLength(2);
    expect(simSwap.events.filter((e) => e.kind === 'ally_summon_despawn')).toHaveLength(1);
  });

  it('safely rejects unsummoned and non-movable summon moves with lint warnings and rejects invalid summon_id in safety_guard', () => {
    // 1. Unsummoned frame (t=5 before OwO moves at t=15)
    const scUnsummoned = buildOwoTestScenario({
      owoPos: { x: 2, y: 2 },
      moveLimit: 5,
      commands: [
        {
          id: 'early_qixing',
          input_f: 5,
          sub_f: 0,
          actor: 'owo',
          summon_id: 'qixing',
          action_id: 'move',
          target_pos: { x: 4, y: 2 },
        },
        { id: 'owo_move', input_f: 15, sub_f: 0, actor: 'owo', action_id: 'move', target_pos: { x: 3, y: 2 } },
      ],
    });
    const simUnsummoned = buildTimeline(scUnsummoned.dataset, scUnsummoned.chartId);
    expect(simUnsummoned.rejectedCommands).toHaveLength(1);
    expect(simUnsummoned.rejectedCommands[0]!.kind).toBe('summon_move_invalid');
    expect(simUnsummoned.rejectedCommands[0]!.reason).toBe('summon_not_active');
    expect(getStateAt(simUnsummoned, 5, 0).remainingMoves).toBe(5);
    expect(getStateAt(simUnsummoned, 15, 0).remainingMoves).toBe(4);
    const unsummonedDiags = lintTimeline(simUnsummoned, 'ja').filter(
      (d) => d.code === 'ALLY_SUMMON_MOVE_INVALID'
    );
    expect(unsummonedDiags).toHaveLength(1);
    expect(unsummonedDiags[0]!.message).toContain('七星');

    // 2. Non-movable ally summon (Countess Chelsea's Sitri: movable default false) & enemy_targetable summon (Margaret's Statue of Peace)
    const scNonMovable = buildOwoTestScenario({
      owoPos: { x: 2, y: 2 },
      extraAllies: [
        { id: 'countess_chelsea', pos: { x: 1, y: 1 } },
        { id: 'margaret', pos: { x: 1, y: 3 } },
      ],
      moveLimit: 5,
      commands: [
        {
          id: 'move_sitri',
          input_f: 20,
          sub_f: 0,
          actor: 'countess_chelsea',
          summon_id: 'chelsea_sitri',
          action_id: 'move',
          target_pos: { x: 4, y: 1 },
        },
        {
          id: 'move_statue',
          input_f: 25,
          sub_f: 0,
          actor: 'margaret',
          summon_id: 'statue_of_peace',
          action_id: 'move',
          target_pos: { x: 4, y: 3 },
        },
      ],
    });
    const simNonMovable = buildTimeline(scNonMovable.dataset, scNonMovable.chartId);
    expect(simNonMovable.rejectedCommands).toHaveLength(2);
    expect(simNonMovable.rejectedCommands.every((r) => r.reason === 'summon_not_movable')).toBe(true);
    expect(getStateAt(simNonMovable, 30, 0).remainingMoves).toBe(5);
    expect(
      lintTimeline(simNonMovable, 'en').filter((d) => d.code === 'ALLY_SUMMON_MOVE_INVALID')
    ).toHaveLength(2);

    // 3. safety_guard rejects unknown summon_id, chief summon_id, and summon_id on non-move action
    const dsBad = cloneBundledDataset();
    const chartBad = structuredClone(scUnsummoned.dataset.charts[scUnsummoned.chartId]!);
    dsBad.stages[scUnsummoned.stageId] = scUnsummoned.dataset.stages[scUnsummoned.stageId]!;
    dsBad.rosters[scUnsummoned.rosterId] = scUnsummoned.dataset.rosters[scUnsummoned.rosterId]!;
    chartBad.commands = [
      makeCmd({ id: 'bad_unknown', input_f: 10, sub_f: 0, actor: 'owo', summon_id: 'nope', action_id: 'move', target_pos: { x: 3, y: 2 } }),
      makeCmd({ id: 'bad_non_move', input_f: 20, sub_f: 0, actor: 'owo', summon_id: 'qixing', action_id: 'owo_ult' }),
      makeCmd({ id: 'bad_chief', input_f: 30, sub_f: 0, actor: 'chief', summon_id: 'qixing', action_id: 'empower' }),
    ];
    dsBad.charts[scUnsummoned.chartId] = chartBad;
    const integrityIssues = validateDatasetIntegrity(dsBad, {}, 'ja');
    expect(integrityIssues.some((i) => i.code === 'MISSING_REFERENCE' && i.path.includes('summon_id'))).toBe(true);
    expect(integrityIssues.filter((i) => i.code === 'INVALID_SUMMON_COMMAND')).toHaveLength(2);
  });
});
