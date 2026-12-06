// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { describe, expect, it } from 'vitest';
import { loadBundledDataset } from '../../src/data/loader.ts';
import {
  analyzeBattleResources,
  buildDamageLedger,
  buildTimeline,
  evaluateDamageBreakdown,
  findOptimalCrimebrands,
  getAreaTiles,
  getResourceSnapshotAt,
  getStateAt,
  lintTimeline,
  resolveComplianceBonus,
  summarizeEnemyDamageAt,
} from '../../src/engine/index.ts';
import {
  formatConvictCode,
  type ChartCommand,
  type ChartFile,
  type Convict,
  type GameDataset,
  type RosterEntry,
  type Stage,
} from '../../src/schema/index.ts';
import { resolveAllyBoardHudModel } from '../../src/ui/board_hud.ts';
import { buildTimelineLanes } from '../../src/ui/view_helpers.ts';

function buildMargaretTestDataset(options?: {
  margaretShackle?: number;
  margaretEcb?: number;
  margaretSkills?: [number, number, number, number];
  protectorId?: string;
  protectorPos?: { x: number; y: number } | null;
  margaretPos?: { x: number; y: number };
  protectorCrimebrands?: string[];
  extraAllies?: Array<{ entry: RosterEntry; pos: { x: number; y: number } }>;
  enemies?: Stage['enemies'];
  commands?: ChartCommand[];
  durationF?: number;
  customConvict?: Convict;
}): GameDataset {
  const loaded = loadBundledDataset();
  if (!loaded.ok) {
    throw new Error(`Failed to load bundled dataset: ${JSON.stringify(loaded.issues)}`);
  }
  const ds = structuredClone(loaded.data);
  if (options?.customConvict) {
    ds.convicts[options.customConvict.id] = options.customConvict;
  }

  const margaretPos = options?.margaretPos ?? { x: 2, y: 2 };
  const protectorId = options?.protectorId ?? 'emp';
  const protectorPos =
    options?.protectorPos === undefined ? { x: margaretPos.x + 1, y: margaretPos.y } : options.protectorPos;

  const entries: RosterEntry[] = [
    {
      convict_id: 'margaret',
      level: 90,
      shackle: options?.margaretShackle ?? 5,
      compliance_pct: 100,
      ecb_level: options?.margaretEcb ?? 3,
      skills: options?.margaretSkills ?? [10, 10, 10, 10],
      reconstructions: [],
      crimebrands: [],
    },
  ];
  const initialPositions: Record<string, { x: number; y: number }> = {
    margaret: margaretPos,
  };

  if (protectorPos !== null) {
    entries.push({
      convict_id: protectorId,
      level: 90,
      shackle: 5,
      compliance_pct: 100,
      ecb_level: 3,
      skills: [10, 10, 10, 10],
      reconstructions: [],
      crimebrands: options?.protectorCrimebrands ?? [],
    });
    initialPositions[protectorId] = protectorPos;
  }

  for (const extra of options?.extraAllies ?? []) {
    entries.push(extra.entry);
    initialPositions[extra.entry.convict_id] = extra.pos;
  }

  const stage: Stage = {
    id: 'test_margaret_stage',
    name: { ja: 'マルガリータ検証盤面', en: 'Margaret Verification Stage' },
    grid: {
      cols: 8,
      rows: 5,
      chief_pos: { x: 0, y: 2 },
      spawn_tiles: [{ x: 7, y: 2 }],
      blocked_tiles: [],
      ally_blocked_tiles: [],
    },
    time_limit_f: 2250,
    chief_enabled: true,
    stage_modifiers: [],
    enemies: options?.enemies ?? [
      {
        instance_id: 'boss_main',
        name: { ja: '検証ボス', en: 'Test Boss' },
        classification: 'boss',
        size: '1x1',
        allow_ally_overlap: false,
        stat_grades: {},
        stats: { hp: 1000000, def: 200, mdf: 200 },
        spawn: { appear_f: 0, targetable_f: 0, pos: { x: 5, y: 2 } },
        core_spec: {
          has_core: true,
          initial_state: 'exposed',
          initial_cores: 3,
          break_duration_f: 150,
          expose_events: [],
        },
        path: [],
      },
    ],
  };

  ds.stages[stage.id] = stage;
  ds.rosters.test_margaret_roster = {
    id: 'test_margaret_roster',
    name: { ja: 'マルガリータ検証編成', en: 'Margaret Test Roster' },
    chief_potestas: 'empower',
    entries,
  };

  const chart: ChartFile = {
    id: 'test_margaret_chart',
    name: { ja: 'マルガリータ検証譜面', en: 'Margaret Test Chart' },
    stage_id: stage.id,
    roster_id: 'test_margaret_roster',
    duration_f: options?.durationF ?? 600,
    selected_buffs: [],
    selected_modules: [],
    initial_positions: initialPositions,
    commands: options?.commands ?? [],
    enemy_defeats: {},
    wave_clears: {},
    lint_config: {
      min_global_input_gap_f: 1,
    },
  };
  ds.charts[chart.id] = chart;
  return ds;
}

describe('S-Rank Catalyst Margaret, Enemy-Faction Summons, Cast Move-Cancel, Weakspot Reactions, and Ground Drops', () => {
  it('validates Margaret master specs (19 convicts), base stats, compliance (+14 ATK/+203 HP), S2/S5 opening +20 EG, +15% regen, 2-charge cap 60, and opening Protector designation', () => {
    const ds = buildMargaretTestDataset({ margaretShackle: 5 });
    expect(Object.keys(ds.convicts)).toHaveLength(21);

    const margaret = ds.convicts.margaret!;
    expect(formatConvictCode(margaret.code)).toBe('MBCC-S-029');
    expect(margaret.rarity).toBe('S');
    expect(margaret.tendency).toBe('catalyst');
    expect(margaret.max_energy).toBe(30);
    expect(margaret.max_charges).toBe(2);
    expect(margaret.base_stats?.lv1).toEqual({ hp: 1017, atk: 136, def: 55, mdf: 56 });
    expect(margaret.base_stats?.lv90).toEqual({ hp: 4372, atk: 584, def: 236, mdf: 240 });
    expect(margaret.base_stats?.attack_speed).toBe(0.86);
    expect(margaret.base_stats?.block).toBe(1);

    const compMax = resolveComplianceBonus(margaret, { compliance_pct: 100 });
    expect(compMax.atk).toBe(14);
    expect(compMax.hp).toBe(203);

    // 必須 5 件の pending_verifications 登録確認（2.5s=+38F 周期は実測確定済みのため解除、連鎖ディレイ帰属を追加）
    const pvIds = (margaret.pending_verifications ?? []).map((pv) => pv.id);
    expect(pvIds).toEqual(
      expect.arrayContaining([
        'margaret_cast_cancel_eg_consumption',
        'margaret_initial_escort_stack_cost',
        'margaret_weakspot_chain_delay',
        'margaret_s1_diamond_tiles',
        'margaret_escort_action_normal_scaling',
      ])
    );
    expect(pvIds).not.toContain('margaret_auto_weakspot_discretization');

    // S5 開幕 EG +20 (S2 +10 + S5 +10), 回能 +15% (1.15 EG/s), 2チャージ上限 60
    const simS5 = buildTimeline(ds, 'test_margaret_chart');
    const resS5 = analyzeBattleResources(simS5);
    const snap0 = getResourceSnapshotAt(resS5, 0);
    expect(snap0.units.margaret?.current).toBeCloseTo(20, 4);
    expect(snap0.units.margaret?.max).toBe(60);
    expect(snap0.units.margaret?.maxCharges).toBe(2);

    // 15F (1秒) 経過: 20 + 1.15 = 21.15 EG
    const snap15 = getResourceSnapshotAt(resS5, 15);
    expect(snap15.units.margaret?.current).toBeCloseTo(21.15, 2);

    // S2 では開幕 EG +10 のみ
    const dsS2 = buildMargaretTestDataset({ margaretShackle: 2 });
    const resS2 = analyzeBattleResources(buildTimeline(dsS2, 'test_margaret_chart'));
    expect(getResourceSnapshotAt(resS2, 0).units.margaret?.current).toBeCloseTo(10, 4);

    // 開幕正面 (x+1, y) の味方が永続【護衛者】化、正面不在時はマルガリータ自身へフォールバック
    const st0 = getStateAt(simS5, 0);
    expect(st0.stateMarkerBearers['margaret:protector']).toEqual(['emp']);

    const dsSelfFallback = buildMargaretTestDataset({
      margaretPos: { x: 2, y: 2 },
      protectorPos: null,
    });
    const st0Self = getStateAt(buildTimeline(dsSelfFallback, 'test_margaret_chart'), 0);
    expect(st0Self.stateMarkerBearers['margaret:protector']).toEqual(['margaret']);
  });

  it('enforces 5F cast delay & <=4F move-cancel (cancelling summon/marks/follow-up at +4F while succeeding at +5F) and warns on ally-occupied summon tile', () => {
    // 1. t0=150F 必殺入力 + t0+4F=154F 移動 -> 完全キャンセル（彫像・破綻・護衛スタック・初回護衛行動すべて不発）
    const dsCancelled = buildMargaretTestDataset({
      commands: [
        {
          id: 'cmd_ult_cancel',
          input_f: 150,
          sub_f: 0,
          actor: 'margaret',
          action_id: 'margaret_ult',
          purpose: 'action',
          target_pos: { x: 5, y: 2 },
          depends_on: [],
          tier: 'core',
        },
        {
          id: 'cmd_move_154',
          input_f: 154,
          sub_f: 0,
          actor: 'margaret',
          action_id: 'move',
          purpose: 'cancel',
          target_pos: { x: 2, y: 1 },
          depends_on: [],
          tier: 'core',
        },
      ],
    });
    const simCancelled = buildTimeline(dsCancelled, 'test_margaret_chart');
    expect(simCancelled.cancelledCasts).toHaveLength(1);
    expect(simCancelled.cancelledCasts[0]?.commandId).toBe('cmd_ult_cancel');
    expect(simCancelled.cancelledCasts[0]?.cancelledAtF).toBe(154);
    expect(simCancelled.events.some((e) => e.kind === 'cast_cancelled' && e.commandId === 'cmd_ult_cancel')).toBe(
      true
    );
    expect(simCancelled.events.some((e) => e.kind === 'enemy_summon_spawn')).toBe(false);

    const st155Cancelled = getStateAt(simCancelled, 155);
    expect(Object.values(st155Cancelled.enemies).some((e) => e.isSummon)).toBe(false);
    expect(st155Cancelled.enemies.boss_main?.marks.weakspot).toBeUndefined();
    expect(
      st155Cancelled.allies.emp?.activeBuffs.some((b) => b.modifier.id === 'margaret_escort_stacks')
    ).toBe(false);

    // リント警告 ＆ タイムラインピン装飾検証
    const lintCancelled = lintTimeline(simCancelled);
    expect(lintCancelled.some((d) => d.code === 'CAST_CANCELLED_BY_MOVE')).toBe(true);
    const lanesCancelled = buildTimelineLanes(simCancelled, 600, undefined, undefined, 'ja');
    const margaretLane = lanesCancelled.find((l) => l.unitId === 'margaret');
    const cancelledPin = margaretLane?.pins.find((p) => p.commandId === 'cmd_ult_cancel');
    expect(cancelledPin?.isCastCancelled).toBe(true);

    // 2. t0=150F 必殺入力 + t0+5F=155F 移動 -> 召喚成功（+5F で彫像召喚・破綻付与・護衛12層・初回護衛行動すべて成立）
    const dsSuccess = buildMargaretTestDataset({
      commands: [
        {
          id: 'cmd_ult_ok',
          input_f: 150,
          sub_f: 0,
          actor: 'margaret',
          action_id: 'margaret_ult',
          purpose: 'action',
          target_pos: { x: 4, y: 2 },
          depends_on: [],
          tier: 'core',
        },
        {
          id: 'cmd_move_155',
          input_f: 155,
          sub_f: 0,
          actor: 'margaret',
          action_id: 'move',
          purpose: 'reposition',
          target_pos: { x: 2, y: 1 },
          depends_on: [],
          tier: 'core',
        },
      ],
    });
    const simOk = buildTimeline(dsSuccess, 'test_margaret_chart');
    expect(simOk.cancelledCasts).toHaveLength(0);
    const spawnEv = simOk.events.find((e) => e.kind === 'enemy_summon_spawn');
    expect(spawnEv?.abs_f).toBe(155);

    const st154Before = getStateAt(simOk, 154);
    expect(Object.values(st154Before.enemies).some((e) => e.isSummon)).toBe(false);

    const st155After = getStateAt(simOk, 155);
    const statue = Object.values(st155After.enemies).find((e) => e.isSummon);
    expect(statue).toBeDefined();
    expect(statue?.summonId).toBe('statue_of_peace');
    expect(statue?.damageRouting).toBe('ignore_in_score');
    expect(statue?.marks.weakspot?.stacks).toBe(1);
    expect(st155After.enemies.boss_main?.marks.weakspot?.stacks).toBe(1);
    const escortBuff = st155After.allies.emp?.activeBuffs.find(
      (b) => b.modifier.id === 'margaret_escort_stacks'
    );
    expect(escortBuff?.stacks).toBe(12);

    // 初回【護衛行動】ヒットが +5F (155F) にボスへ着弾していること
    const ledgerOk = buildDamageLedger(simOk, dsSuccess.rules, dsSuccess);
    const initialBossHit = ledgerOk.hits.find(
      (h) =>
        h.absF === 155 &&
        h.actionId === 'margaret_escort_action' &&
        h.targetEnemyId === 'boss_main'
    );
    expect(initialBossHit).toBeDefined();
    expect(initialBossHit?.breakdown.baseMultiplier).toBeCloseTo(2.56, 6);
    expect(initialBossHit?.breakdown.critContext?.canCrit).toBe(true);

    // 盤面 HUD topBadges に【護衛者】と【護衛×12】が表示されること
    const hudProtector = resolveAllyBoardHudModel({
      unitId: 'emp',
      convict: dsSuccess.convicts.emp,
      allySnapshot: st155After.allies.emp,
      battleSnapshot: st155After,
      dataset: dsSuccess,
      locale: 'ja',
    });
    expect(hudProtector.topBadges.some((b) => b.id === 'marker:margaret:protector')).toBe(true);
    expect(
      hudProtector.topBadges.some(
        (b) => b.id === 'state_flag:margaret:margaret_escort_stacks' && b.shortLabel.includes('×12')
      )
    ).toBe(true);

    // 3. cannot_summon_on_ally_tile: 味方占有マス (3, 2) へ召喚しようとすると警告が出て召喚されない
    const dsAllyTile = buildMargaretTestDataset({
      commands: [
        {
          id: 'cmd_ult_on_ally',
          input_f: 150,
          sub_f: 0,
          actor: 'margaret',
          action_id: 'margaret_ult',
          purpose: 'action',
          target_pos: { x: 3, y: 2 }, // emp が占有中
          depends_on: [],
          tier: 'core',
        },
      ],
    });
    const simAllyTile = buildTimeline(dsAllyTile, 'test_margaret_chart');
    expect(simAllyTile.summonOnAllyTileWarnings).toHaveLength(1);
    expect(simAllyTile.summonOnAllyTileWarnings[0]?.occupantAllyId).toBe('emp');
    expect(simAllyTile.events.some((e) => e.kind === 'enemy_summon_spawn')).toBe(false);
    expect(lintTimeline(simAllyTile).some((d) => d.code === 'SUMMON_ON_ALLY_TILE')).toBe(true);
  });

  it('verifies all 3 enemy-faction summon damage_routing modes (ignore_in_score, transfer_to_linked_enemy, normal_enemy) in DamageLedger, Judgment alive_enemy_count, and CrimebrandFinder', () => {
    // Mode A: ignore_in_score（【平和の彫像】）
    // - 盤面生存敵数が 1 -> 2 へ増えることで『審判』が +140% (<=1体) -> +70% (2-3体) へ低下
    // - 彫像消滅後 (155 + 300 = 455F) に生存敵数が 1 へ戻り『審判』が +140% へ復帰
    // - 彫像へのヒットは台帳ヒットとして透明記録されるが、excludedFromScore: true かつ台帳合計・ファインダースコアから完全除外
    const dsIgnore = buildMargaretTestDataset({
      margaretShackle: 5,
      protectorCrimebrands: ['judgment'],
      commands: [
        {
          id: 'cmd_ult_statue',
          input_f: 150,
          sub_f: 0,
          actor: 'margaret',
          action_id: 'margaret_ult',
          purpose: 'action',
          target_pos: { x: 4, y: 2 },
          depends_on: [],
          tier: 'core',
        },
        {
          id: 'cmd_emp_ult_before',
          input_f: 100,
          sub_f: 0,
          actor: 'emp',
          action_id: 'emp_normal',
          purpose: 'action',
          target_unit: 'boss_main',
          target_pos: { x: 5, y: 2 },
          depends_on: [],
          tier: 'core',
        },
        {
          id: 'cmd_emp_ult_during',
          input_f: 160,
          sub_f: 0,
          actor: 'emp',
          action_id: 'emp_normal',
          purpose: 'action',
          target_unit: 'boss_main',
          target_pos: { x: 5, y: 2 },
          depends_on: [],
          tier: 'core',
        },
        {
          id: 'cmd_emp_ult_after',
          input_f: 460,
          sub_f: 0,
          actor: 'emp',
          action_id: 'emp_normal',
          purpose: 'action',
          target_unit: 'boss_main',
          target_pos: { x: 5, y: 2 },
          depends_on: [],
          tier: 'core',
        },
      ],
    });
    const simIgnore = buildTimeline(dsIgnore, 'test_margaret_chart');

    // 100F (彫像なし): alive_enemy_count = 1 -> 審判 +140%
    const bdBefore = evaluateDamageBreakdown(
      getStateAt(simIgnore, 103, 0, { maxPriority: 20 }),
      dsIgnore.rules,
      dsIgnore,
      'emp',
      'emp_normal',
      'boss_main'
    );
    expect(
      bdBefore.buckets
        .find((b) => b.bucketId === 'crit_dmg')
        ?.entries.find((e) => e.modifierId === 'cb_judgment_crit_dmg_le1')?.status
    ).toBe('active');

    // 163F (彫像生存中): alive_enemy_count = 2 -> 審判 <=1 が inactive、2-3体 +70% が active
    const bdDuring = evaluateDamageBreakdown(
      getStateAt(simIgnore, 163, 0, { maxPriority: 20 }),
      dsIgnore.rules,
      dsIgnore,
      'emp',
      'emp_normal',
      'boss_main'
    );
    expect(
      bdDuring.buckets
        .find((b) => b.bucketId === 'crit_dmg')
        ?.entries.find((e) => e.modifierId === 'cb_judgment_crit_dmg_le1')?.status
    ).toBe('inactive_condition');
    expect(
      bdDuring.buckets
        .find((b) => b.bucketId === 'crit_dmg')
        ?.entries.find((e) => e.modifierId === 'cb_judgment_crit_dmg_le3')?.status
    ).toBe('active');

    // 463F (彫像消滅後): alive_enemy_count = 1 -> 審判 +140% へ復帰
    const bdAfter = evaluateDamageBreakdown(
      getStateAt(simIgnore, 463, 0, { maxPriority: 20 }),
      dsIgnore.rules,
      dsIgnore,
      'emp',
      'emp_normal',
      'boss_main'
    );
    expect(
      bdAfter.buckets
        .find((b) => b.bucketId === 'crit_dmg')
        ?.entries.find((e) => e.modifierId === 'cb_judgment_crit_dmg_le1')?.status
    ).toBe('active');

    // 台帳合計検証: 彫像ヒットは excludedFromScore: true として存在するが totalEffectiveMultiplier に加算されない
    const ledgerIgnore = buildDamageLedger(simIgnore, dsIgnore.rules, dsIgnore);
    const statueHits = ledgerIgnore.hits.filter((h) => h.targetEnemyId.startsWith('statue_of_peace#'));
    expect(statueHits.length).toBeGreaterThan(0);
    expect(statueHits.every((h) => h.excludedFromScore === true && h.damageRouting === 'ignore_in_score')).toBe(
      true
    );
    const summaryAt155 = summarizeEnemyDamageAt(ledgerIgnore, 155, 0);
    const bossOnlyMult155 = ledgerIgnore.hits
      .filter((h) => h.absF <= 155 && !h.excludedFromScore)
      .reduce((acc, h) => acc + h.effectiveMultiplier, 0);
    expect(summaryAt155.totalEffectiveMultiplier).toBeCloseTo(bossOnlyMult155, 5);
    const statueId = statueHits[0]!.targetEnemyId;
    expect(summaryAt155.byEnemy[statueId]?.totalEffectiveMultiplier ?? 0).toBe(0);

    // crimebrand_finder スコア検証: 彫像へのヒットはスコアに含まれない（マルガリータ自身評価はボスヒット分のみ）
    const finderIgnore = findOptimalCrimebrands({
      dataset: dsIgnore,
      roster: dsIgnore.rosters.test_margaret_roster!,
      chart: dsIgnore.charts.test_margaret_chart!,
      unitId: 'margaret',
      mode: 'chart_total',
      evaluationScope: 'self',
      scoreMetric: 'multiplier',
      topN: 3,
    });
    const margaretBossOnlyTotal = ledgerIgnore.hits
      .filter((h) => h.casterId === 'margaret' && !h.excludedFromScore)
      .reduce((acc, h) => acc + h.effectiveMultiplier, 0);
    expect(finderIgnore.baseline.score).toBeCloseTo(margaretBossOnlyTotal, 4);

    // Mode B & C: transfer_to_linked_enemy（カベルネ【魂の実】汎用受け皿）および normal_enemy の直接比較検証
    const makeGenericSummoner = (routing: 'transfer_to_linked_enemy' | 'normal_enemy'): Convict => ({
      id: 'generic_summoner',
      name: { ja: '汎用召喚テスト', en: 'Generic Summoner' },
      rarity: 'S',
      tendency: 'catalyst',
      combat_tags: ['summon'],
      ult_resource: 'energy',
      max_energy: 20,
      base_stats: {
        lv1: { hp: 1000, atk: 150, def: 50, mdf: 50 },
        lv90: { hp: 4300, atk: 600, def: 215, mdf: 215 },
        attack_speed: 0.8,
        block: 1,
      },
      mobile_tokens: [],
      passives: [],
      periodic_dots: [],
      listeners: [],
      reconstructions: [],
      actions: [
        {
          id: 'spawn_linked',
          name: { ja: '魂の実召喚', en: 'Spawn Soul Fruit' },
          category: 'ult',
          input_lock_f: 0,
          cancel_guard_f: 0,
          cancel_mode: 'full_offhand',
          snapshot_mode: 'on_hit',
          speed_scaling: 'fixed',
          energy_cost: 0,
          cost_resource: 'none',
          reset_on_enter: true,
          events: [
            {
              seq: 1,
              timing: { mode: 'fixed', offset_f: 0 },
              area: 'tile',
              confidence: 'measured',
              effects: [
                {
                  type: 'summon',
                  pri: 12,
                  summon_id: 'soul_fruit',
                  label: { ja: '魂の実', en: 'Soul Fruit' },
                  faction: 'enemy_targetable',
                  damage_routing: routing,
                  duration_f: 150,
                  duration_frames: 150,
                  max_instances: 1,
                  max_active: 1,
                  untargetable_by_normal_attack: false,
                  cannot_summon_on_ally_tile: false,
                  linked_enemy_mode: 'target_unit',
                },
              ],
            },
          ],
        },
        {
          id: 'aoe_blast',
          name: { ja: '3x3範囲砲撃', en: '3x3 AoE Blast' },
          category: 'normal',
          can_crit: false,
          input_lock_f: 0,
          cancel_guard_f: 0,
          cancel_mode: 'full_offhand',
          snapshot_mode: 'on_hit',
          speed_scaling: 'fixed',
          energy_cost: 0,
          cost_resource: 'none',
          reset_on_enter: true,
          events: [
            {
              seq: 1,
              timing: { mode: 'fixed', offset_f: 0 },
              area: 'grid_3x3',
              confidence: 'measured',
              effects: [
                {
                  type: 'dmg',
                  pri: 20,
                  mult: 2.0,
                  defense_kind: 'physical',
                  damage_tags: ['skill', 'physical'],
                  crit_mode: 'forbidden',
                  can_crit: false,
                },
              ],
            },
          ],
        },
      ],
    });

    // 召喚物なしの単発 3x3 ヒットを基準にする
    const dsBaseOnly = buildMargaretTestDataset({
      customConvict: makeGenericSummoner('transfer_to_linked_enemy'),
      extraAllies: [
        {
          entry: {
            convict_id: 'generic_summoner',
            level: 90,
            shackle: 0,
            compliance_pct: 100,
            ecb_level: 0,
            skills: [10, 10, 10, 10],
            reconstructions: [],
            crimebrands: [],
          },
          pos: { x: 1, y: 2 },
        },
      ],
      commands: [
        {
          id: 'cmd_aoe_only',
          input_f: 20,
          sub_f: 0,
          actor: 'generic_summoner',
          action_id: 'aoe_blast',
          purpose: 'action',
          target_pos: { x: 5, y: 2 },
          depends_on: [],
          tier: 'core',
        },
      ],
    });
    const simBaseOnly = buildTimeline(dsBaseOnly, 'test_margaret_chart');
    const ledgerBaseOnly = buildDamageLedger(simBaseOnly, dsBaseOnly.rules, dsBaseOnly);
    const sumBaseOnly = summarizeEnemyDamageAt(ledgerBaseOnly, 30, 0);
    const baseBossDmg = sumBaseOnly.byEnemy.boss_main!.estimatedDamage!;
    const baseBossMult = sumBaseOnly.byEnemy.boss_main!.totalEffectiveMultiplier;
    const finderBase = findOptimalCrimebrands({
      dataset: dsBaseOnly,
      roster: dsBaseOnly.rosters.test_margaret_roster!,
      chart: dsBaseOnly.charts.test_margaret_chart!,
      unitId: 'generic_summoner',
      mode: 'chart_total',
      evaluationScope: 'self',
      scoreMetric: 'estimated_damage',
      topN: 3,
    });

    // Mode B: transfer_to_linked_enemy -> ボス (5,2) とリンク召喚物 (4,2) へ同時 3x3 ヒットでボス実効ダメージ・ファインダースコアが厳密 2 倍
    const dsTransfer = buildMargaretTestDataset({
      customConvict: makeGenericSummoner('transfer_to_linked_enemy'),
      extraAllies: [
        {
          entry: {
            convict_id: 'generic_summoner',
            level: 90,
            shackle: 0,
            compliance_pct: 100,
            ecb_level: 0,
            skills: [10, 10, 10, 10],
            reconstructions: [],
            crimebrands: [],
          },
          pos: { x: 1, y: 2 },
        },
      ],
      commands: [
        {
          id: 'cmd_spawn_sf',
          input_f: 10,
          sub_f: 0,
          actor: 'generic_summoner',
          action_id: 'spawn_linked',
          purpose: 'action',
          target_unit: 'boss_main',
          target_pos: { x: 4, y: 2 },
          depends_on: [],
          tier: 'core',
        },
        {
          id: 'cmd_aoe_double',
          input_f: 20,
          sub_f: 0,
          actor: 'generic_summoner',
          action_id: 'aoe_blast',
          purpose: 'action',
          target_pos: { x: 5, y: 2 },
          depends_on: [],
          tier: 'core',
        },
      ],
    });
    const simTransfer = buildTimeline(dsTransfer, 'test_margaret_chart');
    const ledgerTransfer = buildDamageLedger(simTransfer, dsTransfer.rules, dsTransfer);
    const sumTransfer = summarizeEnemyDamageAt(ledgerTransfer, 30, 0);
    expect(sumTransfer.byEnemy.boss_main!.totalEffectiveMultiplier).toBeCloseTo(baseBossMult * 2, 5);
    expect(sumTransfer.byEnemy.boss_main!.estimatedDamage!).toBeCloseTo(baseBossDmg * 2, 1);
    expect(sumTransfer.totalEstimatedDamage!).toBeCloseTo(baseBossDmg * 2, 1);

    const finderTransfer = findOptimalCrimebrands({
      dataset: dsTransfer,
      roster: dsTransfer.rosters.test_margaret_roster!,
      chart: dsTransfer.charts.test_margaret_chart!,
      unitId: 'generic_summoner',
      mode: 'chart_total',
      evaluationScope: 'self',
      scoreMetric: 'estimated_damage',
      topN: 3,
    });
    expect(finderTransfer.baseline.score).toBeCloseTo(finderBase.baseline.score * 2, 1);

    // Mode C: normal_enemy -> 召喚物自身へ独立計上され、ボス単体計上は 1 倍のまま・合計のみ 2 倍
    const dsNormal = buildMargaretTestDataset({
      customConvict: makeGenericSummoner('normal_enemy'),
      extraAllies: [
        {
          entry: {
            convict_id: 'generic_summoner',
            level: 90,
            shackle: 0,
            compliance_pct: 100,
            ecb_level: 0,
            skills: [10, 10, 10, 10],
            reconstructions: [],
            crimebrands: [],
          },
          pos: { x: 1, y: 2 },
        },
      ],
      commands: [
        {
          id: 'cmd_spawn_norm',
          input_f: 10,
          sub_f: 0,
          actor: 'generic_summoner',
          action_id: 'spawn_linked',
          purpose: 'action',
          target_unit: 'boss_main',
          target_pos: { x: 4, y: 2 },
          depends_on: [],
          tier: 'core',
        },
        {
          id: 'cmd_aoe_norm',
          input_f: 20,
          sub_f: 0,
          actor: 'generic_summoner',
          action_id: 'aoe_blast',
          purpose: 'action',
          target_pos: { x: 5, y: 2 },
          depends_on: [],
          tier: 'core',
        },
      ],
    });
    const simNormal = buildTimeline(dsNormal, 'test_margaret_chart');
    const ledgerNormal = buildDamageLedger(simNormal, dsNormal.rules, dsNormal);
    const sumNormal = summarizeEnemyDamageAt(ledgerNormal, 30, 0);
    expect(sumNormal.byEnemy.boss_main!.totalEffectiveMultiplier).toBeCloseTo(baseBossMult, 5);
    expect(sumNormal.totalEffectiveMultiplier).toBeCloseTo(baseBossMult * 2, 5);
  });

  it('verifies P1 (+9.6% -> +24.0% max 24 stacks), P2 (S0 +10%/+25% vs S1 +40% & 13-tile diamond), S3 (+24% vs weakspot), S4 (+1 EG every 2 consumes), 38F fixed auto-consume, and stack-0 despawn', () => {
    // 1. 菱形 13 マス範囲ジオメトリ検証
    const diamondTiles = getAreaTiles('diamond', { x: 4, y: 2 }, 8, 5);
    expect(diamondTiles).toHaveLength(13);
    expect(diamondTiles.some((t) => t.x === 6 && t.y === 2)).toBe(true); // 距離2 右端
    expect(diamondTiles.some((t) => t.x === 4 && t.y === 0)).toBe(true); // 距離2 上端
    expect(diamondTiles.some((t) => t.x === 6 && t.y === 3)).toBe(false); // 距離3 外側

    // 2. S0 vs S1: P2 被物理ダメ（S0: 常時+10%＋追撃30F追加+15%＝+25%、S1: 追加2倍＝+40%＋菱形距離2敵へ命中）
    const twoEnemies: Stage['enemies'] = [
      {
        instance_id: 'boss_near',
        name: { ja: '近距離ボス', en: 'Near Boss' },
        classification: 'boss',
        size: '1x1',
        allow_ally_overlap: false,
        stat_grades: {},
        stats: { hp: 1000000, def: 200, mdf: 200 },
        spawn: { appear_f: 0, targetable_f: 0, pos: { x: 5, y: 2 } }, // 彫像 (4,2) から距離 1 (3x3内)
        core_spec: { has_core: false, initial_state: 'none', initial_cores: 0, break_duration_f: 0, expose_events: [] },
        path: [],
      },
      {
        instance_id: 'boss_tip',
        name: { ja: '菱形先端ボス', en: 'Diamond Tip Boss' },
        classification: 'elite',
        size: '1x1',
        allow_ally_overlap: false,
        stat_grades: {},
        stats: { hp: 1000000, def: 200, mdf: 200 },
        spawn: { appear_f: 0, targetable_f: 0, pos: { x: 6, y: 2 } }, // 彫像 (4,2) から距離 2 (3x3外・菱形内)
        core_spec: { has_core: false, initial_state: 'none', initial_cores: 0, break_duration_f: 0, expose_events: [] },
        path: [],
      },
    ];

    const ultCmd: ChartCommand = {
      id: 'cmd_m_ult',
      input_f: 450, // S0 でも 0 + 450/15*1.15 = 34.5 EG >= 30 で発動可能
      sub_f: 0,
      actor: 'margaret',
      action_id: 'margaret_ult',
      purpose: 'action',
      target_pos: { x: 4, y: 2 },
      depends_on: [],
      tier: 'core',
    };

    // S0 検証
    const dsS0 = buildMargaretTestDataset({
      margaretShackle: 0,
      enemies: twoEnemies,
      commands: [ultCmd],
      durationF: 900,
    });
    const simS0 = buildTimeline(dsS0, 'test_margaret_chart');
    // 455F (+5F召喚・初回護衛行動完了後): boss_near には P2 常時+10% + 追撃後30F +15% = +25%
    const stS0_460 = getStateAt(simS0, 460);
    const bdS0NearPhys = evaluateDamageBreakdown(stS0_460, dsS0.rules, dsS0, 'emp', 'emp_normal', 'boss_near');
    expect(bdS0NearPhys.buckets.find((b) => b.bucketId === 'dmg_taken_up')?.effectiveValue).toBeCloseTo(
      1.25,
      6
    );
    // 魔法攻撃には被物理ダメ UP が乗らないこと
    const bdS0NearMagic = evaluateDamageBreakdown(
      stS0_460,
      dsS0.rules,
      dsS0,
      'emp',
      'emp_normal',
      'boss_near',
      { defenseKindOverride: 'magic', damageTagsOverride: ['normal', 'magic'] }
    );
    expect(bdS0NearMagic.buckets.find((b) => b.bucketId === 'dmg_taken_up')?.effectiveValue).toBeCloseTo(
      1.0,
      6
    );
    // S0 は 3x3 なので距離 2 の boss_tip には【破綻】も P2 も入らない
    expect(stS0_460.enemies.boss_tip?.marks.weakspot).toBeUndefined();
    const bdS0Tip = evaluateDamageBreakdown(stS0_460, dsS0.rules, dsS0, 'emp', 'emp_normal', 'boss_tip');
    expect(bdS0Tip.buckets.find((b) => b.bucketId === 'dmg_taken_up')?.effectiveValue).toBeCloseTo(1.0, 6);

    // 486F (455 + 31F, 追撃30Fデバフ切れ、次+38F固定自動消去=493F前): 常時 +10% のみへ戻る
    const bdS0_486 = evaluateDamageBreakdown(
      getStateAt(simS0, 486),
      dsS0.rules,
      dsS0,
      'emp',
      'emp_normal',
      'boss_near'
    );
    expect(bdS0_486.buckets.find((b) => b.bucketId === 'dmg_taken_up')?.effectiveValue).toBeCloseTo(1.1, 6);

    // 2.5s (+38F 整数固定周期) 自動消去周期の検証: 455 + 38 = 493F, +76 = 531F, +114 = 569F, +152 = 607F
    const autoConsumeFrames = simS0.events
      .filter((e) => e.kind === 'mark_consume' && e.triggerKind === 'periodic_auto')
      .map((e) => e.abs_f);
    expect(autoConsumeFrames.slice(0, 4)).toEqual([493, 531, 569, 607]);

    // S1 検証: 菱形拡大により距離 2 の boss_tip にも【破綻】＋ P2 常時+10%＋追撃2倍+30% = +40% が適用される
    const dsS1 = buildMargaretTestDataset({
      margaretShackle: 1,
      enemies: twoEnemies,
      commands: [ultCmd],
      durationF: 600,
    });
    const simS1 = buildTimeline(dsS1, 'test_margaret_chart');
    const stS1_460 = getStateAt(simS1, 460);
    expect(stS1_460.enemies.boss_tip?.marks.weakspot?.stacks).toBe(1);
    const bdS1Tip = evaluateDamageBreakdown(stS1_460, dsS1.rules, dsS1, 'emp', 'emp_normal', 'boss_tip');
    expect(bdS1Tip.buckets.find((b) => b.bucketId === 'dmg_taken_up')?.effectiveValue).toBeCloseTo(1.4, 6);
    // S1 では 3枷『諫言』未開放のため dmg_up = 1.0
    expect(bdS1Tip.buckets.find((b) => b.bucketId === 'dmg_up')?.effectiveValue).toBeCloseTo(1.0, 6);

    // 3. S3『諫言』(+24% vs weakspot のみ・未付与敵には乗らない)・P1 24層累積 (+9.6% -> +24.0%)・S4 2消費ごと EG+1・スタック0消滅
    // テスト用【破綻】消費アクションを持つカスタム護衛者を用意して 25 回連続消費を検証
    const weakspotConsumer: Convict = {
      id: 'ws_breaker',
      name: { ja: '破綻消費テスト', en: 'Weakspot Breaker' },
      rarity: 'S',
      tendency: 'reticle',
      combat_tags: ['weakspot', 'physical'],
      ult_resource: 'energy',
      max_energy: 30,
      base_stats: {
        lv1: { hp: 1000, atk: 150, def: 50, mdf: 50 },
        lv90: { hp: 4300, atk: 600, def: 215, mdf: 215 },
        attack_speed: 1.0,
        block: 1,
      },
      mobile_tokens: [],
      passives: [],
      periodic_dots: [],
      listeners: [],
      reconstructions: [],
      actions: [
        {
          id: 'consume_ws',
          name: { ja: '破綻撃破', en: 'Pop Weakspot' },
          category: 'normal',
          can_crit: true,
          input_lock_f: 0,
          cancel_guard_f: 0,
          cancel_mode: 'full_offhand',
          snapshot_mode: 'on_hit',
          speed_scaling: 'fixed',
          energy_cost: 0,
          cost_resource: 'none',
          reset_on_enter: true,
          events: [
            {
              seq: 1,
              timing: { mode: 'fixed', offset_f: 0 },
              area: 'target_unit',
              confidence: 'measured',
              effects: [
                { type: 'mark_consume', pri: 35, tag: 'weakspot', stacks: 1 },
                {
                  type: 'dmg',
                  pri: 20,
                  mult: 1.0,
                  defense_kind: 'physical',
                  damage_tags: ['normal', 'physical'],
                  crit_mode: 'allowed',
                  can_crit: true,
                },
              ],
            },
          ],
        },
      ],
    };

    // 彫像1体目 (150F入力->155F召喚) で12回手動消費 -> 12回目(178F)でスタック0消滅、
    // 彫像2体目 (550F入力->555F召喚) で12回手動消費 -> 計24層到達、さらに彫像3体目で25回目消費しても24層キャップ維持
    const commands: ChartCommand[] = [
      {
        id: 'ult_1',
        input_f: 150,
        sub_f: 0,
        actor: 'margaret',
        action_id: 'margaret_ult',
        purpose: 'action',
        target_pos: { x: 4, y: 2 },
        depends_on: [],
        tier: 'core',
      },
    ];
    for (let i = 0; i < 12; i += 1) {
      commands.push({
        id: `pop_1_${i}`,
        input_f: 156 + i * 2, // 156, 158, ..., 178F (+38F自動消去=193Fより前に12回完遂)
        sub_f: 0,
        actor: 'ws_breaker',
        action_id: 'consume_ws',
        purpose: 'action',
        target_unit: 'boss_near',
        target_pos: { x: 5, y: 2 },
        depends_on: [],
        tier: 'core',
      });
    }
    commands.push({
      id: 'ult_2',
      input_f: 550,
      sub_f: 0,
      actor: 'margaret',
      action_id: 'margaret_ult',
      purpose: 'action',
      target_pos: { x: 4, y: 2 },
      depends_on: [],
      tier: 'core',
    });
    for (let i = 0; i < 12; i += 1) {
      commands.push({
        id: `pop_2_${i}`,
        input_f: 556 + i * 2, // 556..578F -> 計24回消費
        sub_f: 0,
        actor: 'ws_breaker',
        action_id: 'consume_ws',
        purpose: 'action',
        target_unit: 'boss_near',
        target_pos: { x: 5, y: 2 },
        depends_on: [],
        tier: 'core',
      });
    }
    commands.push({
      id: 'ult_3',
      input_f: 950,
      sub_f: 0,
      actor: 'margaret',
      action_id: 'margaret_ult',
      purpose: 'action',
      target_pos: { x: 4, y: 2 },
      depends_on: [],
      tier: 'core',
    });
    commands.push({
      id: 'pop_3_0',
      input_f: 956, // 25回目消費 -> 24層上限クランプ確認
      sub_f: 0,
      actor: 'ws_breaker',
      action_id: 'consume_ws',
      purpose: 'action',
      target_unit: 'boss_near',
      target_pos: { x: 5, y: 2 },
      depends_on: [],
      tier: 'core',
    });

    const dsFull = buildMargaretTestDataset({
      margaretShackle: 5,
      customConvict: weakspotConsumer,
      protectorId: 'ws_breaker',
      enemies: [
        twoEnemies[0]!,
        {
          ...twoEnemies[1]!,
          instance_id: 'boss_far_unmarked',
          spawn: { appear_f: 0, targetable_f: 0, pos: { x: 7, y: 4 } }, // 範囲外・破綻未付与
        },
      ],
      commands,
      durationF: 1050,
    });
    const simFull = buildTimeline(dsFull, 'test_margaret_chart');

    // 0消費時点 (155F): P1 基礎クリ率 +9.6%、3枷『諫言』破綻ありボスへ +24%、未付与敵へは 0%
    const st155 = getStateAt(simFull, 155);
    const bd0Consumed = evaluateDamageBreakdown(
      st155,
      dsFull.rules,
      dsFull,
      'ws_breaker',
      'consume_ws',
      'boss_near'
    );
    expect(bd0Consumed.critContext?.rawCritRate).toBeCloseTo(0.096, 6);
    expect(bd0Consumed.buckets.find((b) => b.bucketId === 'dmg_up')?.effectiveValue).toBeCloseTo(1.24, 6);

    const bdUnmarked = evaluateDamageBreakdown(
      st155,
      dsFull.rules,
      dsFull,
      'ws_breaker',
      'consume_ws',
      'boss_far_unmarked'
    );
    const s3Unmarked = bdUnmarked.buckets
      .find((b) => b.bucketId === 'dmg_up')
      ?.entries.find((e) => e.modifierId === 'margaret_s3_weakspot_dmg');
    expect(s3Unmarked?.status).toBe('inactive_condition');

    // 1回消費直後 (157F): +9.6% + 0.6% = +10.2%
    const bd1Consumed = evaluateDamageBreakdown(
      getStateAt(simFull, 157),
      dsFull.rules,
      dsFull,
      'ws_breaker',
      'consume_ws',
      'boss_near'
    );
    expect(bd1Consumed.critContext?.rawCritRate).toBeCloseTo(0.102, 6);

    // 12回消費時点 (178F): 彫像1体目が stack_zero で即消滅していること
    const despawn1 = simFull.events.find(
      (e) => e.kind === 'enemy_summon_despawn' && e.summonInstanceId === 'statue_of_peace#1'
    );
    expect(despawn1?.kind === 'enemy_summon_despawn' ? despawn1.reason : null).toBe('stack_zero');
    expect(despawn1?.abs_f).toBe(178);
    expect(
      evaluateDamageBreakdown(
        getStateAt(simFull, 180),
        dsFull.rules,
        dsFull,
        'ws_breaker',
        'consume_ws',
        'boss_near'
      ).critContext?.rawCritRate
    ).toBeCloseTo(0.096 + 12 * 0.006, 6);

    // 24回消費時点 (580F): +9.6% + 24 * 0.6% = +24.0%
    expect(
      evaluateDamageBreakdown(
        getStateAt(simFull, 580),
        dsFull.rules,
        dsFull,
        'ws_breaker',
        'consume_ws',
        'boss_near'
      ).critContext?.rawCritRate
    ).toBeCloseTo(0.24, 6);

    // 25回消費時点 (960F): 最大24層クランプで +24.0% 維持
    expect(
      evaluateDamageBreakdown(
        getStateAt(simFull, 960),
        dsFull.rules,
        dsFull,
        'ws_breaker',
        'consume_ws',
        'boss_near'
      ).critContext?.rawCritRate
    ).toBeCloseTo(0.24, 6);

    // S4『互恵』検証: 2消費ごとにマルガリータと護衛者双方へ +1 EG
    // 960F までの手動 25 消費 -> floor(25/2) = 12 回発火、さらに 993F (955+38F) の自動消去 26 回目で 13 回目が発火
    const s4EgEvents = simFull.events.filter(
      (e): e is Extract<typeof e, { kind: 'energy_gain' }> =>
        e.kind === 'energy_gain' && e.sourceUnitId === 'margaret' && e.amount === 1
    );
    expect(s4EgEvents.filter((e) => e.abs_f <= 960)).toHaveLength(12);
    expect(s4EgEvents).toHaveLength(13);
    expect(s4EgEvents[0]?.abs_f).toBe(158); // 2回目消費フレーム
    expect(s4EgEvents[12]?.abs_f).toBe(993); // 26回目(+38F自動消去)フレーム
    expect(s4EgEvents[0]?.targetUnitIds.sort()).toEqual(['margaret', 'ws_breaker']);
  });

  it('verifies ECB Peace ground drop [Feather of Peace] spawn (timeout/replace/stack_zero), Lv1/2/3 cap (1/2/3), and Margaret pickup dealing 1 Core DMG to most-exposed-core enemy', () => {
    const multiCoreEnemies: Stage['enemies'] = [
      {
        instance_id: 'enemy_1core',
        name: { ja: '1コア敵', en: '1-Core Enemy' },
        classification: 'elite',
        size: '1x1',
        allow_ally_overlap: false,
        stat_grades: {},
        stats: { hp: 100000, def: 100, mdf: 100 },
        spawn: { appear_f: 0, targetable_f: 0, pos: { x: 6, y: 1 } },
        core_spec: {
          has_core: true,
          initial_state: 'exposed',
          initial_cores: 1,
          break_duration_f: 150,
          expose_events: [],
        },
        path: [],
      },
      {
        instance_id: 'enemy_3core',
        name: { ja: '3コアボス', en: '3-Core Boss' },
        classification: 'boss',
        size: '1x1',
        allow_ally_overlap: false,
        stat_grades: {},
        stats: { hp: 500000, def: 200, mdf: 200 },
        spawn: { appear_f: 0, targetable_f: 0, pos: { x: 6, y: 3 } },
        core_spec: {
          has_core: true,
          initial_state: 'exposed',
          initial_cores: 3,
          break_duration_f: 150,
          expose_events: [],
        },
        path: [],
      },
    ];

    // 必殺を 4 回連続展開して置換消滅 3 回 + 最終時間切れ消滅 1 回を発生させ、専属 Lv1/2/3 の同時上限 1/2/3 枚を検証
    const replaceCommands: ChartCommand[] = [
      {
        id: 'u1',
        input_f: 150,
        sub_f: 0,
        actor: 'margaret',
        action_id: 'margaret_ult',
        purpose: 'action',
        target_pos: { x: 4, y: 1 },
        depends_on: [],
        tier: 'core',
      },
      {
        id: 'u2',
        input_f: 550,
        sub_f: 0,
        actor: 'margaret',
        action_id: 'margaret_ult',
        purpose: 'action',
        target_pos: { x: 4, y: 2 },
        depends_on: [],
        tier: 'core',
      },
      {
        id: 'u3',
        input_f: 560, // u2(555F) を 565F で置換消滅 -> (4,2) へ羽生成
        sub_f: 0,
        actor: 'margaret',
        action_id: 'margaret_ult',
        purpose: 'action',
        target_pos: { x: 4, y: 3 },
        depends_on: [],
        tier: 'core',
      },
      {
        id: 'u4',
        input_f: 960, // u3(565+300=865F) は時間切れ消滅で羽生成済み、u4(965+300=1265F) で4枚目生成
        sub_f: 0,
        actor: 'margaret',
        action_id: 'margaret_ult',
        purpose: 'action',
        target_pos: { x: 4, y: 4 },
        depends_on: [],
        tier: 'core',
      },
    ];

    // ECB Lv0: 羽は一切生成されない
    const dsEcb0 = buildMargaretTestDataset({
      margaretShackle: 5,
      margaretEcb: 0,
      enemies: multiCoreEnemies,
      commands: replaceCommands,
      durationF: 1400,
    });
    const stEcb0 = getStateAt(buildTimeline(dsEcb0, 'test_margaret_chart', 'ja', { skipResourceFizzle: true }), 1300);
    expect(stEcb0.groundDrops).toHaveLength(0);

    // ECB Lv1 / Lv2 / Lv3: 上限が厳密に 1 / 2 / 3 枚へクランプ
    for (const ecbLv of [1, 2, 3] as const) {
      const dsLv = buildMargaretTestDataset({
        margaretShackle: 5,
        margaretEcb: ecbLv,
        enemies: multiCoreEnemies,
        commands: replaceCommands,
        durationF: 1400,
      });
      const simLv = buildTimeline(dsLv, 'test_margaret_chart', 'ja', { skipResourceFizzle: true });
      const stEnd = getStateAt(simLv, 1300);
      expect(stEnd.groundDrops).toHaveLength(ecbLv);
    }

    // 回収トリガー検証:
    // (4,1) に羽1、(4,2) に羽2、(4,3) に羽3 が並んでいる状態でマルガリータが順番に移動回収:
    // - 1枚目回収 (900F): 露出コア最多は enemy_3core (3コア > 1コア) -> enemy_3core が 3 -> 2
    // - 2枚目回収 (910F): 露出コア最多は enemy_3core (2コア > 1コア) -> enemy_3core が 2 -> 1
    // - 3枚目回収 (920F): enemy_1core (1) と enemy_3core (1) が同数 -> 決定論的タイブレーク ('enemy_1core' < 'enemy_3core') で enemy_1core が 1 -> 0 ブレイク!
    const dsPickup = buildMargaretTestDataset({
      margaretShackle: 5,
      margaretEcb: 3,
      enemies: multiCoreEnemies,
      commands: [
        ...replaceCommands.slice(0, 3), // 155+300=455Fで(4,1)羽、565F置換で(4,2)羽、865F時間切れで(4,3)羽 -> 870F時点で計3枚
        {
          id: 'mv_pick_1',
          input_f: 900,
          sub_f: 0,
          actor: 'margaret',
          action_id: 'move',
          purpose: 'reposition',
          target_pos: { x: 4, y: 1 },
          depends_on: [],
          tier: 'core',
        },
        {
          id: 'mv_pick_2',
          input_f: 910,
          sub_f: 0,
          actor: 'margaret',
          action_id: 'move',
          purpose: 'reposition',
          target_pos: { x: 4, y: 2 },
          depends_on: [],
          tier: 'core',
        },
        {
          id: 'mv_pick_3',
          input_f: 920,
          sub_f: 0,
          actor: 'margaret',
          action_id: 'move',
          purpose: 'reposition',
          target_pos: { x: 4, y: 3 },
          depends_on: [],
          tier: 'core',
        },
      ],
      durationF: 1000,
    });
    const simPickup = buildTimeline(dsPickup, 'test_margaret_chart', 'ja', { skipResourceFizzle: true });
    expect(getStateAt(simPickup, 870).groundDrops).toHaveLength(3);

    const st900 = getStateAt(simPickup, 900);
    expect(st900.groundDrops).toHaveLength(2);
    expect(st900.enemies.enemy_3core?.currentCores).toBe(2);
    expect(st900.enemies.enemy_1core?.currentCores).toBe(1);

    const st910 = getStateAt(simPickup, 910);
    expect(st910.groundDrops).toHaveLength(1);
    expect(st910.enemies.enemy_3core?.currentCores).toBe(1);
    expect(st910.enemies.enemy_1core?.currentCores).toBe(1);

    const st920 = getStateAt(simPickup, 920);
    expect(st920.groundDrops).toHaveLength(0);
    expect(st920.enemies.enemy_1core?.coreState).toBe('broken');
    expect(st920.enemies.enemy_1core?.currentCores).toBe(0);
    expect(st920.enemies.enemy_3core?.currentCores).toBe(1);

    // 露出コア敵不在時は回収してもコアダメージ 0
    const dsNoCores = buildMargaretTestDataset({
      margaretShackle: 5,
      margaretEcb: 3,
      enemies: [
        {
          ...multiCoreEnemies[0]!,
          core_spec: { has_core: false, initial_state: 'none', initial_cores: 0, break_duration_f: 0, expose_events: [] },
        },
      ],
      commands: [
        replaceCommands[0]!, // 155+300=455F で (4,1) に羽生成
        {
          id: 'mv_pick_nocore',
          input_f: 460,
          sub_f: 0,
          actor: 'margaret',
          action_id: 'move',
          purpose: 'reposition',
          target_pos: { x: 4, y: 1 },
          depends_on: [],
          tier: 'core',
        },
      ],
      durationF: 500,
    });
    const simNoCores = buildTimeline(dsNoCores, 'test_margaret_chart', 'ja', { skipResourceFizzle: true });
    const collectNoCoreEv = simNoCores.events.find((e) => e.kind === 'ground_drop_collect');
    expect(collectNoCoreEv?.kind === 'ground_drop_collect' ? collectNoCoreEv.coreDamageDealt : -1).toBe(0);
    expect(collectNoCoreEv?.kind === 'ground_drop_collect' ? collectNoCoreEv.coreTargetEnemyId : 'x').toBeNull();
  });

  it('matches live 15fps golden measurement for Margaret Statue of Peace Escort Action (15F ult -> 20F initial -> 58F -> 96F -> 134F -> 172F fixed +38F) and fractional ceil compatibility', () => {
    const ds = buildMargaretTestDataset({
      margaretShackle: 5,
      commands: [
        {
          id: 'cmd_m_ult_15',
          input_f: 15,
          sub_f: 0,
          actor: 'margaret',
          action_id: 'margaret_ult',
          purpose: 'action',
          target_pos: { x: 4, y: 2 },
          depends_on: [],
          tier: 'core',
        },
      ],
      durationF: 200,
    });
    const sim = buildTimeline(ds, 'test_margaret_chart', 'ja', { skipResourceFizzle: true });

    const periodicConsumeFrames = sim.events
      .filter(
        (e) =>
          e.kind === 'mark_consume' &&
          e.triggerKind === 'periodic_auto' &&
          e.actionId === 'margaret_trait_auto_weakspot'
      )
      .map((e) => e.abs_f);
    expect(periodicConsumeFrames).toEqual([58, 96, 134, 172]);

    const escortActionHitFrames = sim.events
      .filter(
        (e) =>
          e.kind === 'effect_hit' &&
          e.actor === 'margaret' &&
          e.actionId === 'margaret_escort_action' &&
          e.effect.type === 'dmg'
      )
      .map((e) => e.abs_f);
    // 20F (+5F 召喚同時初回護衛行動) -> 58F (+38F) -> 96F (+38F) -> 134F (+38F) -> 172F (+38F)
    expect(escortActionHitFrames).toEqual([20, 58, 96, 134, 172]);

    // 後方互換確認: 小数 interval_frames (37.5) ＋ initial_delay_f 省略時も ceil(37.5)=38F の固定ステップでブレゼロ
    const dsFrac = buildMargaretTestDataset({
      margaretShackle: 5,
      commands: [
        {
          id: 'cmd_m_ult_15_frac',
          input_f: 15,
          sub_f: 0,
          actor: 'margaret',
          action_id: 'margaret_ult',
          purpose: 'action',
          target_pos: { x: 4, y: 2 },
          depends_on: [],
          tier: 'core',
        },
      ],
      durationF: 200,
    });
    const consumer = dsFrac.convicts.margaret?.periodic_mark_consumers?.[0];
    expect(consumer).toBeDefined();
    consumer!.interval_frames = 37.5;
    delete consumer!.initial_delay_f;
    const simFrac = buildTimeline(dsFrac, 'test_margaret_chart', 'ja', { skipResourceFizzle: true });
    const fracConsumeFrames = simFrac.events
      .filter(
        (e) =>
          e.kind === 'mark_consume' &&
          e.triggerKind === 'periodic_auto' &&
          e.actionId === 'margaret_trait_auto_weakspot'
      )
      .map((e) => e.abs_f);
    expect(fracConsumeFrames).toEqual([58, 96, 134, 172]);
  });
});
