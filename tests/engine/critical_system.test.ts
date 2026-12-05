// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { describe, expect, it } from 'vitest';
import { loadBundledDataset } from '../../src/data/loader.ts';
import {
  BASE_CRIT_DMG_MULT,
  buildDamageLedger,
  buildTimeline,
  evaluateDamageBreakdown,
  findOptimalCrimebrands,
  getStateAt,
  summarizeEnemyDamageAt,
} from '../../src/engine/index.ts';
import type {
  ChartCommand,
  ChartFile,
  Convict,
  Crimebrand,
  GameDataset,
  RosterFile,
  Stage,
} from '../../src/schema/index.ts';

function mkCmd(
  cmd: Pick<ChartCommand, 'id' | 'input_f' | 'actor' | 'action_id'> &
    Partial<Omit<ChartCommand, 'id' | 'input_f' | 'actor' | 'action_id'>>
): ChartCommand {
  return {
    sub_f: 0,
    purpose: 'action',
    depends_on: [],
    tier: 'core',
    ...cmd,
  };
}

function createSyntheticCritDataset(): GameDataset {
  const loaded = loadBundledDataset();
  if (!loaded.ok) {
    throw new Error('Bundled dataset must load cleanly');
  }
  const base = structuredClone(loaded.data);

  const critCarry: Convict = {
    id: 'syn_crit_carry',
    name: { ja: '検証クリ主砲', en: 'Synthetic Crit Carry' },
    rarity: 'S',
    tendency: 'umbra',
    combat_tags: ['physical', 'crit'],
    ult_resource: 'energy',
    max_energy: 20,
    initial_energy: 20,
    base_crit_rate: 0.25,
    base_stats: {
      lv1: { hp: 1000, atk: 200, def: 100, mdf: 100 },
      lv90: { hp: 4000, atk: 1000, def: 300, mdf: 300 },
      attack_speed: 1.0,
      block: 1,
    },
    mobile_tokens: [],
    passives: [],
    periodic_dots: [
      {
        id: 'syn_bleed_dot',
        mark_tag: 'bleed_mark',
        tick_interval_f: 15,
        first_tick_delay_f: 15,
        timer_refresh_mode: 'keep_phase',
        mult: 1.0,
        scale_by_stacks: false,
        defense_kind: 'physical',
        damage_tags: ['dot', 'physical'],
        crit_mode: 'forbidden',
        priority: 20,
        evaluation_mode: 'dynamic',
        applier_scope: 'self',
        max_ticks_per_application: 10,
      },
    ],
    actions: [
      {
        id: 'syn_normal',
        name: { ja: '通常斬撃', en: 'Normal Slash' },
        category: 'normal',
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
                mult: 1.0,
                defense_kind: 'physical',
                damage_tags: ['normal', 'physical'],
                crit_mode: 'requires_enable',
              },
            ],
          },
        ],
      },
      {
        id: 'syn_ult_default_nocrit',
        name: { ja: '通常仕様必殺', en: 'Standard Ult' },
        category: 'ult',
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
                mult: 2.0,
                defense_kind: 'physical',
                damage_tags: ['skill', 'ult', 'physical'],
                crit_mode: 'requires_enable',
              },
            ],
          },
        ],
      },
      {
        id: 'syn_ult_forbidden',
        name: { ja: 'クリ不可必殺', en: 'Forbidden Crit Ult' },
        category: 'ult',
        can_crit: false,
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
                mult: 2.0,
                defense_kind: 'physical',
                damage_tags: ['skill', 'ult', 'physical'],
                crit_mode: 'forbidden',
              },
            ],
          },
        ],
      },
      {
        id: 'syn_ult_guaranteed',
        name: { ja: '確定クリ必殺', en: 'Guaranteed Crit Ult' },
        category: 'ult',
        can_crit: true,
        guaranteed_crit: true,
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
                mult: 2.0,
                defense_kind: 'physical',
                damage_tags: ['skill', 'ult', 'physical'],
                crit_mode: 'allowed',
                guaranteed_crit: true,
              },
            ],
          },
        ],
      },
      {
        id: 'syn_apply_bleed',
        name: { ja: '流血付与', en: 'Apply Bleed' },
        category: 'ecb',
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
                type: 'mark',
                pri: 40,
                tag: 'bleed_mark',
                duration_f: 45,
                max_stacks: 1,
              },
            ],
          },
        ],
      },
      {
        id: 'syn_crit_buff_burst',
        name: { ja: 'バーストクリバフ', en: 'Burst Crit Buff' },
        category: 'switch',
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
            area: 'self',
            confidence: 'measured',
            effects: [
              {
                type: 'buff',
                pri: 40,
                modifier: {
                  id: 'syn_burst_crit_rate',
                  label: { ja: 'バーストクリ率+35%', en: 'Burst Crit Rate +35%' },
                  scope: 'self',
                  bucket: 'crit_rate',
                  value: 0.35,
                  duration_f: 30,
                },
              },
              {
                type: 'buff',
                pri: 40,
                modifier: {
                  id: 'syn_burst_crit_dmg',
                  label: { ja: 'バーストクリダメ+40%', en: 'Burst Crit DMG +40%' },
                  scope: 'self',
                  bucket: 'crit_dmg',
                  value: 0.4,
                  duration_f: 30,
                },
              },
            ],
          },
        ],
      },
      {
        id: 'syn_enable_skill_crit_buff',
        name: { ja: 'スキルクリ解放バフ', en: 'Enable Skill Crit Buff' },
        category: 'switch',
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
            area: 'self',
            confidence: 'measured',
            effects: [
              {
                type: 'buff',
                pri: 40,
                modifier: {
                  id: 'syn_mod_enable_skill_crit',
                  label: { ja: 'スキルクリ解放', en: 'Enable Skill Crit' },
                  scope: 'self',
                  bucket: 'crit_rate',
                  value: 0,
                  enable_skill_crit: true,
                  duration_f: 60,
                },
              },
            ],
          },
        ],
      },
      {
        id: 'syn_overflow_buff',
        name: { ja: '超過クリ率バフ', en: 'Overflow Crit Buff' },
        category: 'switch',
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
            area: 'self',
            confidence: 'measured',
            effects: [
              {
                type: 'buff',
                pri: 40,
                modifier: {
                  id: 'syn_overflow_rate_boost',
                  label: { ja: '超過クリ率+105%', en: 'Overflow Crit Rate +105%' },
                  scope: 'self',
                  bucket: 'crit_rate',
                  value: 1.05,
                  duration_f: 30,
                },
              },
              {
                type: 'buff',
                pri: 40,
                modifier: {
                  id: 'syn_overflow_converter',
                  label: { ja: '超過クリ率→クリダメ変換(1:1)', en: 'Overflow Crit->DMG (1:1)' },
                  scope: 'self',
                  bucket: 'crit_dmg',
                  value: 0,
                  overflow_crit_rate_to_crit_dmg_ratio: 1.0,
                  duration_f: 30,
                },
              },
            ],
          },
        ],
      },
    ],
    listeners: [],
    reconstructions: [],
  };

  const stage: Stage = {
    id: 'syn_crit_stage',
    name: { ja: 'クリ検証ステージ', en: 'Crit Test Stage' },
    grid: {
      cols: 6,
      rows: 4,
      blocked_tiles: [],
      ally_blocked_tiles: [],
      spawn_tiles: [{ x: 5, y: 1 }],
      chief_pos: { x: 0, y: 1 },
    },
    time_limit_f: 900,
    chief_enabled: true,
    stage_modifiers: [],
    enemies: [
      {
        instance_id: 'syn_dummy',
        name: { ja: '検証カカシ', en: 'Test Dummy' },
        classification: 'boss',
        size: '1x1',
        allow_ally_overlap: false,
        stats: { hp: 999999, def: 200, mdf: 200 },
        spawn: { pos: { x: 4, y: 1 }, appear_f: 0, targetable_f: 0 },
        core_spec: {
          has_core: false,
          initial_state: 'none',
          initial_cores: 0,
          break_duration_f: 150,
          expose_events: [],
        },
        path: [],
      },
    ],
  };

  const roster: RosterFile = {
    id: 'syn_crit_roster',
    name: { ja: 'クリ検証編成', en: 'Crit Test Roster' },
    entries: [
      {
        convict_id: 'syn_crit_carry',
        level: 90,
        shackle: 0,
        ecb_level: 1,
        skills: [10, 10, 10, 10],
        crimebrands: [],
        reconstructions: [],
      },
    ],
  };

  const chart: ChartFile = {
    id: 'syn_crit_chart',
    name: { ja: 'クリ検証チャート', en: 'Crit Test Chart' },
    stage_id: stage.id,
    roster_id: roster.id,
    initial_positions: { syn_crit_carry: { x: 3, y: 1 } },
    selected_buffs: [],
    selected_modules: [],
    lint_config: {
      min_global_input_gap_f: 0,
    },
    commands: [
      // Hit 1 @ 10F: base crit rate 25%, crit dmg 1.50x
      mkCmd({ id: 'c1', input_f: 10, actor: 'syn_crit_carry', action_id: 'syn_normal', target_unit: 'syn_dummy' }),
      // Buff @ 20F (expires @ 50F): +35% crit rate -> 60%, +40% crit dmg -> 1.90x
      mkCmd({ id: 'c2', input_f: 20, actor: 'syn_crit_carry', action_id: 'syn_crit_buff_burst' }),
      // Hit 2 @ 30F (inside buff window): 60% crit rate, 1.90x crit dmg
      mkCmd({ id: 'c3', input_f: 30, actor: 'syn_crit_carry', action_id: 'syn_normal', target_unit: 'syn_dummy' }),
      // Hit 3 @ 60F (after buff expires): 25% crit rate, 1.50x crit dmg
      mkCmd({ id: 'c4', input_f: 60, actor: 'syn_crit_carry', action_id: 'syn_normal', target_unit: 'syn_dummy' }),
    ],
  };

  base.convicts[critCarry.id] = critCarry;
  base.stages[stage.id] = stage;
  base.rosters[roster.id] = roster;
  base.charts[chart.id] = chart;
  return base;
}

describe('Dynamic Critical Hit Engine, 3 Modes, Overflow Conversion & Finder Cutoff (v0.34.0)', () => {
  it('enforces can_crit defaults (normal=true, ult/ecb/dot=false), enable_skill_crit unlock, forbidden guard, and guaranteed_crit', () => {
    const ds = createSyntheticCritDataset();
    const chart = ds.charts.syn_crit_chart!;
    chart.commands = [
      mkCmd({ id: 'n1', input_f: 5, actor: 'syn_crit_carry', action_id: 'syn_normal', target_unit: 'syn_dummy' }),
      mkCmd({ id: 'u1', input_f: 10, actor: 'syn_crit_carry', action_id: 'syn_ult_default_nocrit', target_unit: 'syn_dummy' }),
      mkCmd({ id: 'b1', input_f: 15, actor: 'syn_crit_carry', action_id: 'syn_apply_bleed', target_unit: 'syn_dummy' }),
      mkCmd({ id: 'e1', input_f: 40, actor: 'syn_crit_carry', action_id: 'syn_enable_skill_crit_buff' }),
      mkCmd({ id: 'u2', input_f: 50, actor: 'syn_crit_carry', action_id: 'syn_ult_default_nocrit', target_unit: 'syn_dummy' }),
      mkCmd({ id: 'u3', input_f: 55, actor: 'syn_crit_carry', action_id: 'syn_ult_forbidden', target_unit: 'syn_dummy' }),
      mkCmd({ id: 'u4', input_f: 60, actor: 'syn_crit_carry', action_id: 'syn_ult_guaranteed', target_unit: 'syn_dummy' }),
    ];

    const sim = buildTimeline(ds, chart.id, 'ja', { skipResourceFizzle: true });

    // 1. Normal attack: canCrit = true (normal_default), 25% rate, 1.50x crit dmg -> expected 1 + 0.25*0.5 = 1.125
    const snapN1 = getStateAt(sim, 5, 0, { maxPriority: 20 });
    const bdN1 = evaluateDamageBreakdown(snapN1, ds.rules, ds, 'syn_crit_carry', 'syn_normal', 'syn_dummy');
    expect(bdN1.critContext?.canCrit).toBe(true);
    expect(bdN1.critContext?.canCritReason).toBe('normal_default');
    expect(bdN1.critContext?.baseCritDmgMult).toBe(BASE_CRIT_DMG_MULT);
    expect(bdN1.critContext?.appliedCritMultiplier).toBeCloseTo(1.125, 6);
    expect(bdN1.totalEffectiveMultiplier).toBeCloseTo(1.125, 6);

    // 2. Standard Ult (before enable_skill_crit): canCrit = false -> appliedCritMultiplier = 1.0
    const snapU1 = getStateAt(sim, 10, 0, { maxPriority: 20 });
    const bdU1 = evaluateDamageBreakdown(snapU1, ds.rules, ds, 'syn_crit_carry', 'syn_ult_default_nocrit', 'syn_dummy');
    expect(bdU1.critContext?.canCrit).toBe(false);
    expect(bdU1.critContext?.canCritReason).toBe('skill_default_disabled');
    expect(bdU1.critContext?.appliedCritMultiplier).toBe(1.0);
    expect(bdU1.totalEffectiveMultiplier).toBeCloseTo(2.0, 6);

    // 3. Periodic DoT tick (@ 30F): canCrit = false (periodic_dot_disabled) even with 25% base crit rate
    const ledger = buildDamageLedger(sim, ds.rules, ds, 'ja', { critMode: 'all_crit' });
    const dotHit = ledger.hits.find((h) => h.isPeriodicDot);
    expect(dotHit).toBeDefined();
    expect(dotHit?.breakdown.critContext?.canCrit).toBe(false);
    expect(dotHit?.breakdown.critContext?.canCritReason).toBe('periodic_dot_disabled');
    expect(dotHit?.breakdown.critContext?.appliedCritMultiplier).toBe(1.0);

    // 4. Standard Ult after enable_skill_crit (@ 50F): canCrit = true (skill_crit_enabled)
    const snapU2 = getStateAt(sim, 50, 0, { maxPriority: 20 });
    const bdU2 = evaluateDamageBreakdown(snapU2, ds.rules, ds, 'syn_crit_carry', 'syn_ult_default_nocrit', 'syn_dummy');
    expect(bdU2.critContext?.canCrit).toBe(true);
    expect(bdU2.critContext?.canCritReason).toBe('skill_crit_enabled');
    expect(bdU2.critContext?.appliedCritMultiplier).toBeCloseTo(1.125, 6);
    expect(bdU2.totalEffectiveMultiplier).toBeCloseTo(2.25, 6);

    // 5. Forbidden Ult even during enable_skill_crit (@ 55F): remains canCrit = false (forbidden)
    const snapU3 = getStateAt(sim, 55, 0, { maxPriority: 20 });
    const bdU3 = evaluateDamageBreakdown(snapU3, ds.rules, ds, 'syn_crit_carry', 'syn_ult_forbidden', 'syn_dummy');
    expect(bdU3.critContext?.canCrit).toBe(false);
    expect(bdU3.critContext?.canCritReason).toBe('forbidden');
    expect(bdU3.critContext?.appliedCritMultiplier).toBe(1.0);

    // 6. Guaranteed Crit Ult (@ 60F): even with 0% crit rate and guaranteed mode, crits for 1.50x!
    ds.convicts.syn_crit_carry!.base_crit_rate = 0;
    const snapU4 = getStateAt(sim, 60, 0, { maxPriority: 20 });
    const bdU4Guaranteed = evaluateDamageBreakdown(
      snapU4,
      ds.rules,
      ds,
      'syn_crit_carry',
      'syn_ult_guaranteed',
      'syn_dummy',
      { critMode: 'guaranteed' }
    );
    expect(bdU4Guaranteed.critContext?.canCrit).toBe(true);
    expect(bdU4Guaranteed.critContext?.guaranteedCrit).toBe(true);
    expect(bdU4Guaranteed.critContext?.hitCritProbability).toBe(1.0);
    expect(bdU4Guaranteed.critContext?.appliedCritMultiplier).toBeCloseTo(1.5, 6);
    expect(bdU4Guaranteed.totalEffectiveMultiplier).toBeCloseTo(3.0, 6);
  });

  it('hand-verifies frame-dynamic crit rates, 3 eval modes (expected/guaranteed/all_crit), and exact CritProbabilitySummary', () => {
    const ds = createSyntheticCritDataset();
    const sim = buildTimeline(ds, 'syn_crit_chart', 'ja', { skipResourceFizzle: true });

    // Hit 1 (10F): p=0.25, cdmg=1.50 -> expected=1.125, guaranteed=1.0, all_crit=1.50
    // Hit 2 (30F): p=0.60, cdmg=1.90 -> expected=1 + 0.60*0.90 = 1.54, guaranteed=1.0, all_crit=1.90
    // Hit 3 (60F): p=0.25, cdmg=1.50 -> expected=1.125, guaranteed=1.0, all_crit=1.50
    // Expected total mult = 1.125 + 1.54 + 1.125 = 3.79
    // Guaranteed total mult = 1.0 + 1.0 + 1.0 = 3.00
    // All-Crit total mult = 1.50 + 1.90 + 1.50 = 4.90
    // All-Crit prob = 0.25 * 0.60 * 0.25 = 0.0375 (1 / 0.0375 = 26.67 attempts)
    // All-Miss prob = 0.75 * 0.40 * 0.75 = 0.225

    const ledgerExpected = buildDamageLedger(sim, ds.rules, ds, 'ja', { critMode: 'expected' });
    const ledgerGuaranteed = buildDamageLedger(sim, ds.rules, ds, 'ja', { critMode: 'guaranteed' });
    const ledgerAllCrit = buildDamageLedger(sim, ds.rules, ds, 'ja', { critMode: 'all_crit' });

    const sumExpected = summarizeEnemyDamageAt(ledgerExpected, 900);
    const sumGuaranteed = summarizeEnemyDamageAt(ledgerGuaranteed, 900);
    const sumAllCrit = summarizeEnemyDamageAt(ledgerAllCrit, 900);

    expect(sumExpected.totalEffectiveMultiplier).toBeCloseTo(3.79, 6);
    expect(sumGuaranteed.totalEffectiveMultiplier).toBeCloseTo(3.0, 6);
    expect(sumAllCrit.totalEffectiveMultiplier).toBeCloseTo(4.9, 6);

    // Estimated damage hand check: ATK=1000, DEF=200 -> effAtkTerm=800
    // Expected: 800 * (1.125 + 1.54 + 1.125) = 900 + 1232 + 900 = 3032
    // Guaranteed: 800 * 3 = 2400
    // All-Crit: 800 * (1.50 + 1.90 + 1.50) = 1200 + 1520 + 1200 = 3920
    expect(sumExpected.totalEstimatedDamage).toBeCloseTo(3032, 2);
    expect(sumGuaranteed.totalEstimatedDamage).toBeCloseTo(2400, 2);
    expect(sumAllCrit.totalEstimatedDamage).toBeCloseTo(3920, 2);

    // Probability summary exact verification
    expect(ledgerAllCrit.critSummary.critCapableHitCount).toBe(3);
    expect(ledgerAllCrit.critSummary.critEligibleHitCount).toBe(3);
    expect(ledgerAllCrit.critSummary.uncertainCritHitCount).toBe(3);
    expect(ledgerAllCrit.critSummary.guaranteedOrFullCritHitCount).toBe(0);
    expect(ledgerAllCrit.critSummary.allCritProbability).toBeCloseTo(0.0375, 8);
    expect(ledgerAllCrit.critSummary.expectedAllCritAttempts).toBeCloseTo(26.67, 2);
    expect(ledgerAllCrit.critSummary.allMissProbability).toBeCloseTo(0.225, 8);
    expect(ledgerAllCrit.critSummary.minCritRateHit?.effectiveCritRate).toBeCloseTo(0.25, 6);
    expect(ledgerAllCrit.critSummary.minCritRateHit?.absF).toBe(10);
    expect(ledgerAllCrit.critSummary.minCritRateHit?.actionId).toBe('syn_normal');

    // Mixed guaranteed + uncertain hit check: guaranteed hit does NOT multiply into allMissProbability
    ds.charts.syn_crit_chart!.commands.push(
      mkCmd({
        id: 'c5',
        input_f: 70,
        actor: 'syn_crit_carry',
        action_id: 'syn_ult_guaranteed',
        target_unit: 'syn_dummy',
      })
    );
    const simMixed = buildTimeline(ds, 'syn_crit_chart', 'ja', { skipResourceFizzle: true });
    const ledgerMixed = buildDamageLedger(simMixed, ds.rules, ds, 'ja', { critMode: 'guaranteed' });
    expect(ledgerMixed.critSummary.guaranteedOrFullCritHitCount).toBe(1);
    expect(ledgerMixed.critSummary.uncertainCritHitCount).toBe(3);
    expect(ledgerMixed.critSummary.allCritProbability).toBeCloseTo(0.0375, 8);
    expect(ledgerMixed.critSummary.allMissProbability).toBeCloseTo(0.225, 8);
    // In guaranteed mode, c5 still crits (2.0 * 1.5 = 3.0), while c1/c3/c4 miss (1.0 each) -> total 6.0
    expect(summarizeEnemyDamageAt(ledgerMixed, 900).totalEffectiveMultiplier).toBeCloseTo(6.0, 6);
  });

  it('converts overflow rawCritRate (> 100%) to Crit DMG dynamically inside burst windows and enforces optional cap', () => {
    const ds = createSyntheticCritDataset();
    ds.charts.syn_crit_chart!.commands = [
      // Hit 1 @ 10F (outside burst): rawCritRate = 0.25, no overflow
      mkCmd({ id: 'o1', input_f: 10, actor: 'syn_crit_carry', action_id: 'syn_normal', target_unit: 'syn_dummy' }),
      // Burst @ 20F..50F: +105% crit rate -> rawCritRate = 1.30, ratio = 1.0 -> +30% crit dmg
      mkCmd({ id: 'o2', input_f: 20, actor: 'syn_crit_carry', action_id: 'syn_overflow_buff' }),
      // Hit 2 @ 30F (inside burst): rawCritRate = 1.30, effectiveCritRate = 1.00, overflow = 0.30, critDmgMult = 1.80
      mkCmd({ id: 'o3', input_f: 30, actor: 'syn_crit_carry', action_id: 'syn_normal', target_unit: 'syn_dummy' }),
      // Hit 3 @ 60F (after burst): rawCritRate = 0.25, no overflow
      mkCmd({ id: 'o4', input_f: 60, actor: 'syn_crit_carry', action_id: 'syn_normal', target_unit: 'syn_dummy' }),
    ];

    const sim = buildTimeline(ds, 'syn_crit_chart', 'ja', { skipResourceFizzle: true });
    const snapInBurst = getStateAt(sim, 30, 0, { maxPriority: 20 });
    const snapOutBurst = getStateAt(sim, 60, 0, { maxPriority: 20 });

    for (const mode of ['expected', 'guaranteed', 'all_crit'] as const) {
      const bdIn = evaluateDamageBreakdown(
        snapInBurst,
        ds.rules,
        ds,
        'syn_crit_carry',
        'syn_normal',
        'syn_dummy',
        { critMode: mode }
      );
      expect(bdIn.critContext?.rawCritRate).toBeCloseTo(1.3, 6);
      expect(bdIn.critContext?.effectiveCritRate).toBeCloseTo(1.0, 6);
      expect(bdIn.critContext?.overflowCritRate).toBeCloseTo(0.3, 6);
      expect(bdIn.critContext?.overflowConvertedCritDmg).toBeCloseTo(0.3, 6);
      expect(bdIn.critContext?.critDmgMult).toBeCloseTo(1.8, 6);
      expect(bdIn.critContext?.appliedCritMultiplier).toBeCloseTo(1.8, 6);
    }

    const bdOut = evaluateDamageBreakdown(
      snapOutBurst,
      ds.rules,
      ds,
      'syn_crit_carry',
      'syn_normal',
      'syn_dummy',
      { critMode: 'expected' }
    );
    expect(bdOut.critContext?.rawCritRate).toBeCloseTo(0.25, 6);
    expect(bdOut.critContext?.overflowCritRate).toBe(0);
    expect(bdOut.critContext?.overflowConvertedCritDmg).toBe(0);
    expect(bdOut.critContext?.critDmgMult).toBeCloseTo(1.5, 6);

    // Stage modifier with 2:1 ratio and 0.40 cap: overflow 0.30 * 2.0 = 0.60 -> capped to 0.40
    ds.stages.syn_crit_stage!.stage_modifiers = [
      {
        id: 'stage_overflow_cap',
        label: { ja: 'ステージ超過変換(2:1・上限40%)', en: 'Stage Overflow Conv (2:1, Cap 40%)' },
        scope: 'team',
        bucket: 'crit_dmg',
        value: 0,
        overflow_crit_rate_to_crit_dmg_ratio: 2.0,
        overflow_crit_rate_to_crit_dmg_cap: 0.4,
      },
    ];
    // Combine with existing 1:1 converter (0.30) + stage capped (0.40) -> total converted = 0.70 -> critDmgMult = 2.20
    const bdCapped = evaluateDamageBreakdown(
      snapInBurst,
      ds.rules,
      ds,
      'syn_crit_carry',
      'syn_normal',
      'syn_dummy',
      { critMode: 'expected', selectedBuffs: ['stage_overflow_cap'] }
    );
    expect(bdCapped.critContext?.overflowConvertedCritDmg).toBeCloseTo(0.7, 6);
    expect(bdCapped.critContext?.critDmgMult).toBeCloseTo(2.2, 6);
  });

  it('evaluates dynamic crit and enforces minAllCritProbability cutoff in crimebrand_finder without crashing on empty results', () => {
    const ds = createSyntheticCritDataset();
    ds.convicts.syn_crit_carry!.base_crit_rate = 0.1; // 10% base crit rate across 3 hits
    ds.charts.syn_crit_chart!.commands = [
      mkCmd({ id: 'f1', input_f: 10, actor: 'syn_crit_carry', action_id: 'syn_normal', target_unit: 'syn_dummy' }),
      mkCmd({ id: 'f2', input_f: 25, actor: 'syn_crit_carry', action_id: 'syn_normal', target_unit: 'syn_dummy' }),
      mkCmd({ id: 'f3', input_f: 40, actor: 'syn_crit_carry', action_id: 'syn_normal', target_unit: 'syn_dummy' }),
    ];

    // Controlled 3-crimebrand mini catalog to hand-verify exact cutoff & subset retention
    const cbHighDmgLowRate: Crimebrand = {
      id: 'cb_gamble_cdmg',
      name: { ja: '上振れクリダメ刻印', en: 'Gamble Crit DMG' },
      rarity: 'S',
      set_size: 3,
      slots: [1, 2, 3],
      triggers: ['always'],
      role_tags: ['crit', 'damage'],
      modifiers: [
        {
          id: 'm_gamble_cdmg',
          label: { ja: 'クリダメ+200%', en: 'Crit DMG +200%' },
          source_type: 'crimebrand',
          scope: 'self',
          bucket: 'crit_dmg',
          value: 2.0,
        },
      ],
      listeners: [],
    };
    const cbFullRate: Crimebrand = {
      id: 'cb_full_crate',
      name: { ja: '確定クリ率刻印', en: 'Full Crit Rate' },
      rarity: 'S',
      set_size: 2,
      slots: [1, 2],
      triggers: ['always'],
      role_tags: ['crit'],
      modifiers: [
        {
          id: 'm_full_crate',
          label: { ja: 'クリ率+90%', en: 'Crit Rate +90%' },
          source_type: 'crimebrand',
          scope: 'self',
          bucket: 'crit_rate',
          value: 0.9,
        },
      ],
      listeners: [],
    };
    const cbSlot3Cdmg: Crimebrand = {
      id: 'cb_slot3_cdmg',
      name: { ja: '3枠クリダメ刻印', en: 'Slot III Crit DMG' },
      rarity: 'S',
      set_size: 1,
      slots: [3],
      triggers: ['always'],
      role_tags: ['crit', 'damage'],
      modifiers: [
        {
          id: 'm_slot3_cdmg',
          label: { ja: 'クリダメ+50%', en: 'Crit DMG +50%' },
          source_type: 'crimebrand',
          scope: 'self',
          bucket: 'crit_dmg',
          value: 0.5,
        },
      ],
      listeners: [],
    };
    ds.crimebrands = {
      cb_gamble_cdmg: cbHighDmgLowRate,
      cb_full_crate: cbFullRate,
      cb_slot3_cdmg: cbSlot3Cdmg,
    };

    const roster = ds.rosters.syn_crit_roster!;
    const chart = ds.charts.syn_crit_chart!;

    // 1. All-Crit with no cutoff: cb_gamble_cdmg wins (3.50x * 3 = 10.50x) despite 0.1^3 = 0.1% all-crit prob
    const noCutoffRes = findOptimalCrimebrands({
      dataset: ds,
      roster,
      chart,
      locale: 'ja',
      unitId: 'syn_crit_carry',
      mode: 'chart_total',
      evaluationScope: 'self',
      scoreMetric: 'multiplier',
      critMode: 'all_crit',
      minAllCritProbability: 0,
      skipResourceFizzle: true,
    });
    expect(noCutoffRes.rankings[0]?.crimebrandIds).toEqual(['cb_gamble_cdmg']);
    expect(noCutoffRes.rankings[0]?.score).toBeCloseTo(10.5, 6);
    expect(noCutoffRes.rankings[0]?.allCritProbability).toBeCloseTo(0.001, 8);
    expect(noCutoffRes.rankings[0]?.minHitCritRate).toBeCloseTo(0.1, 6);

    // 2. All-Crit with 50% (or 100%) cutoff: cb_gamble_cdmg is excluded, [cb_full_crate, cb_slot3_cdmg] wins (2.00x * 3 = 6.00x, 100% all-crit)!
    //    Also confirms subset collapse does NOT drop cb_full_crate when it raises allCritProbability from 0.1% to 100%!
    const cutoff100Res = findOptimalCrimebrands({
      dataset: ds,
      roster,
      chart,
      locale: 'ja',
      unitId: 'syn_crit_carry',
      mode: 'chart_total',
      evaluationScope: 'self',
      scoreMetric: 'multiplier',
      critMode: 'all_crit',
      minAllCritProbability: 1.0,
      skipResourceFizzle: true,
    });
    expect(cutoff100Res.rankings.length).toBeGreaterThan(0);
    expect(cutoff100Res.rankings[0]?.crimebrandIds).toEqual(['cb_full_crate', 'cb_slot3_cdmg']);
    expect(cutoff100Res.rankings[0]?.score).toBeCloseTo(6.0, 6);
    expect(cutoff100Res.rankings[0]?.allCritProbability).toBeCloseTo(1.0, 6);
    expect(cutoff100Res.rankings[0]?.minHitCritRate).toBeCloseTo(1.0, 6);
    expect(cutoff100Res.meta.excludedByMinAllCritProbCount).toBeGreaterThan(0);
    expect(cutoff100Res.rankings.some((r) => r.crimebrandIds.includes('cb_gamble_cdmg'))).toBe(false);

    // 3. Impossible cutoff: remove cb_full_crate so max possible crit rate is 10% (all-crit = 0.1%)
    delete ds.crimebrands.cb_full_crate;
    const emptyResJa = findOptimalCrimebrands({
      dataset: ds,
      roster,
      chart,
      locale: 'ja',
      unitId: 'syn_crit_carry',
      mode: 'chart_total',
      evaluationScope: 'self',
      scoreMetric: 'multiplier',
      critMode: 'all_crit',
      minAllCritProbability: 0.5,
      skipResourceFizzle: true,
    });
    expect(emptyResJa.rankings).toEqual([]);
    expect(emptyResJa.emptyReason).toBeDefined();
    expect(emptyResJa.emptyReason).toContain('50%');
    expect(emptyResJa.baseline.allCritProbability).toBeCloseTo(0.001, 8);

    const emptyResEn = findOptimalCrimebrands({
      dataset: ds,
      roster,
      chart,
      locale: 'en',
      unitId: 'syn_crit_carry',
      mode: 'chart_total',
      evaluationScope: 'self',
      scoreMetric: 'multiplier',
      critMode: 'all_crit',
      minAllCritProbability: 0.5,
      skipResourceFizzle: true,
    });
    expect(emptyResEn.rankings).toEqual([]);
    expect(emptyResEn.emptyReason).toContain('50%');
  });

  it('connects master crimebrands.yaml crit effects (overturned_tower, shackles_of_life, judgment, break_cause_set_effect, slot III crit_rate/crit_dmg)', () => {
    const ds = createSyntheticCritDataset();
    ds.convicts.syn_crit_carry!.base_crit_rate = 0;

    // 1. overturned_tower (+12% crit_rate) + judgment (<=1 enemy: +140% crit_dmg, slot III +10% crit_rate)
    //    With includeCrimebrandSlotStats: true -> critRate = 22%, critDmg = 1.5 + 1.4 = 2.90x
    //    Expected mult = 1 + 0.22 * (2.90 - 1) = 1.418, All-Crit mult = 2.90
    //    Also slot I of overturned_tower has atk_pct +6% -> bucket atk_pct = 1.06 -> totalExpected = 1.06 * 1.418 = 1.50308
    ds.rosters.syn_crit_roster!.entries[0]!.crimebrands = ['overturned_tower', 'judgment'];
    const sim = buildTimeline(ds, 'syn_crit_chart', 'ja', { skipResourceFizzle: true });
    const snap = getStateAt(sim, 10, 0, { maxPriority: 20 });

    const bdTowerJudg = evaluateDamageBreakdown(
      snap,
      ds.rules,
      ds,
      'syn_crit_carry',
      'syn_normal',
      'syn_dummy',
      { includeCrimebrandSlotStats: true, critMode: 'expected' }
    );
    expect(bdTowerJudg.critContext?.rawCritRate).toBeCloseTo(0.22, 6);
    expect(bdTowerJudg.critContext?.critDmgMult).toBeCloseTo(2.9, 6);
    expect(bdTowerJudg.critContext?.appliedCritMultiplier).toBeCloseTo(1.418, 6);
    expect(bdTowerJudg.totalEffectiveMultiplier).toBeCloseTo(1.06 * 1.418, 5);

    // 2. break_cause_set_effect (sole umbra on field -> +18%+12%=30% crit_rate, +90%+60%=+150% crit_dmg -> 3.00x)
    ds.rosters.syn_crit_roster!.entries[0]!.crimebrands = ['break_cause_set_effect'];
    const bdBreakCause = evaluateDamageBreakdown(
      snap,
      ds.rules,
      ds,
      'syn_crit_carry',
      'syn_normal',
      'syn_dummy',
      { includeCrimebrandSlotStats: false, critMode: 'expected' }
    );
    expect(bdBreakCause.critContext?.rawCritRate).toBeCloseTo(0.3, 6);
    expect(bdBreakCause.critContext?.critDmgMult).toBeCloseTo(3.0, 6);
    // expected = 1 + 0.30 * (3.0 - 1) = 1.60
    expect(bdBreakCause.critContext?.appliedCritMultiplier).toBeCloseTo(1.6, 6);

    // 3. shackles_of_life (+50% crit_dmg, slot III +8% crit_rate)
    ds.rosters.syn_crit_roster!.entries[0]!.crimebrands = ['shackles_of_life'];
    const bdShackles = evaluateDamageBreakdown(
      snap,
      ds.rules,
      ds,
      'syn_crit_carry',
      'syn_normal',
      'syn_dummy',
      { includeCrimebrandSlotStats: true, critMode: 'all_crit' }
    );
    expect(bdShackles.critContext?.rawCritRate).toBeCloseTo(0.08, 6);
    expect(bdShackles.critContext?.critDmgMult).toBeCloseTo(2.0, 6);
    expect(bdShackles.critContext?.appliedCritMultiplier).toBeCloseTo(2.0, 6);

    // 4. Full 104-crimebrand finder on crit-capable normal-attack carry ranks break_cause_set_effect / tower+judgment cleanly
    ds.rosters.syn_crit_roster!.entries[0]!.crimebrands = [];
    ds.charts.syn_crit_chart!.commands = [
      mkCmd({ id: 'm1', input_f: 10, actor: 'syn_crit_carry', action_id: 'syn_normal', target_unit: 'syn_dummy' }),
    ];
    const finderRes = findOptimalCrimebrands({
      dataset: ds,
      roster: ds.rosters.syn_crit_roster!,
      chart: ds.charts.syn_crit_chart!,
      locale: 'ja',
      unitId: 'syn_crit_carry',
      mode: 'single_hit',
      evaluationScope: 'self',
      scoreMetric: 'multiplier',
      includeCrimebrandSlotStats: true,
      critMode: 'expected',
      skipResourceFizzle: true,
    });
    expect(finderRes.rankings.length).toBeGreaterThan(0);
    // break_cause_set_effect (sole tendency: 1.06 ATK * 1.60 crit = 1.696x) should beat non-crit loadouts
    expect(
      finderRes.rankings.slice(0, 3).some((r) => r.crimebrandIds.includes('break_cause_set_effect'))
    ).toBe(true);
    expect(finderRes.meta.elapsedMs).toBeLessThan(500);
  });

  it('reflects frame-dynamic burst-window overflow crit conversion inside crimebrand_finder rankings and preserves 0% crit parity on public charts', () => {
    const ds = createSyntheticCritDataset();
    ds.convicts.syn_crit_carry!.base_crit_rate = 0.25;
    // Hit 1 @ 10F (outside burst): base 25%
    // Overflow burst @ 20F..50F: +105% crit rate (total 130%) + 1:1 overflow conversion
    // Hit 2 @ 30F (inside burst): 130% -> 100% eff + 30% overflow -> +30% crit dmg
    // Hit 3 @ 60F (after burst): base 25%
    ds.charts.syn_crit_chart!.commands = [
      mkCmd({ id: 'd1', input_f: 10, actor: 'syn_crit_carry', action_id: 'syn_normal', target_unit: 'syn_dummy' }),
      mkCmd({ id: 'd2', input_f: 20, actor: 'syn_crit_carry', action_id: 'syn_overflow_buff' }),
      mkCmd({ id: 'd3', input_f: 30, actor: 'syn_crit_carry', action_id: 'syn_normal', target_unit: 'syn_dummy' }),
      mkCmd({ id: 'd4', input_f: 60, actor: 'syn_crit_carry', action_id: 'syn_normal', target_unit: 'syn_dummy' }),
    ];
    // Compare +20% crit_rate crimebrand vs +10% dmg_up crimebrand:
    // With +20% crit_rate:
    //   Hit 1 & 3: p=0.45, cdmg=1.50 -> expected = 1 + 0.45*0.5 = 1.225 each (x2 = 2.45)
    //   Hit 2 (burst): raw=1.50 -> eff=1.0, overflow=0.50 -> cdmg=2.00
    //   Total expected = 2.45 + 2.00 = 4.45
    // With +10% dmg_up:
    //   Hit 1 & 3: 1.10 * 1.125 = 1.2375 each (x2 = 2.475)
    //   Hit 2 (burst): 1.10 * 1.80 = 1.98
    //   Total expected = 4.455 (close, verify exact hand-computed numbers!)
    const cbRate20: Crimebrand = {
      id: 'cb_rate_20',
      name: { ja: 'クリ率+20%', en: 'Crit Rate +20%' },
      rarity: 'S',
      set_size: 3,
      slots: [1, 2, 3],
      triggers: ['always'],
      role_tags: ['crit'],
      modifiers: [
        {
          id: 'm_rate_20',
          label: { ja: 'クリ率+20%', en: 'Crit Rate +20%' },
          source_type: 'crimebrand',
          scope: 'self',
          bucket: 'crit_rate',
          value: 0.2,
        },
      ],
      listeners: [],
    };
    const cbRate40: Crimebrand = {
      id: 'cb_rate_40',
      name: { ja: 'クリ率+40%', en: 'Crit Rate +40%' },
      rarity: 'S',
      set_size: 3,
      slots: [1, 2, 3],
      triggers: ['always'],
      role_tags: ['crit'],
      modifiers: [
        {
          id: 'm_rate_40',
          label: { ja: 'クリ率+40%', en: 'Crit Rate +40%' },
          source_type: 'crimebrand',
          scope: 'self',
          bucket: 'crit_rate',
          value: 0.4,
        },
      ],
      listeners: [],
    };
    const cbDmg10: Crimebrand = {
      id: 'cb_dmg_10',
      name: { ja: '与ダメ+10%', en: 'DMG +10%' },
      rarity: 'S',
      set_size: 3,
      slots: [1, 2, 3],
      triggers: ['always'],
      role_tags: ['damage'],
      modifiers: [
        {
          id: 'm_dmg_10',
          label: { ja: '与ダメ+10%', en: 'DMG +10%' },
          source_type: 'crimebrand',
          scope: 'self',
          bucket: 'dmg_up',
          value: 0.1,
        },
      ],
      listeners: [],
    };
    ds.crimebrands = { cb_rate_20: cbRate20, cb_rate_40: cbRate40, cb_dmg_10: cbDmg10 };

    const res = findOptimalCrimebrands({
      dataset: ds,
      roster: ds.rosters.syn_crit_roster!,
      chart: ds.charts.syn_crit_chart!,
      locale: 'ja',
      unitId: 'syn_crit_carry',
      mode: 'chart_total',
      evaluationScope: 'self',
      scoreMetric: 'multiplier',
      critMode: 'expected',
      skipResourceFizzle: true,
    });
    // cb_rate_40: Hit 1 & 3 (p=0.65 -> 1.325 * 2 = 2.65) + Hit 2 (raw=1.70 -> cdmg=2.20) = 4.85
    expect(res.rankings[0]?.crimebrandIds).toEqual(['cb_rate_40']);
    expect(res.rankings[0]?.score).toBeCloseTo(4.85, 6);
    expect(res.rankings[0]?.allCritProbability).toBeCloseTo(0.65 * 1.0 * 0.65, 6);
    expect(res.rankings[0]?.minHitCritRate).toBeCloseTo(0.65, 6);

    const dmg10Cand = res.rankings.find((r) => r.crimebrandIds.includes('cb_dmg_10'));
    const rate20Cand = res.rankings.find((r) => r.crimebrandIds.includes('cb_rate_20'));
    expect(dmg10Cand?.score).toBeCloseTo(4.455, 6);
    expect(rate20Cand?.score).toBeCloseTo(4.45, 6);

    // Public bundled charts parity: with default 0% crit rate (no slot_stats), all 3 modes match identically on yakuzo_requiem6_sample
    const loaded = loadBundledDataset();
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    const pubSim = buildTimeline(loaded.data, 'yakuzo_requiem6_sample', 'ja');
    const lExp = buildDamageLedger(pubSim, loaded.data.rules, loaded.data, 'ja', { critMode: 'expected' });
    const lGua = buildDamageLedger(pubSim, loaded.data.rules, loaded.data, 'ja', { critMode: 'guaranteed' });
    const lAll = buildDamageLedger(pubSim, loaded.data.rules, loaded.data, 'ja', { critMode: 'all_crit' });
    const sExp = summarizeEnemyDamageAt(lExp, pubSim.timeLimitF);
    const sGua = summarizeEnemyDamageAt(lGua, pubSim.timeLimitF);
    const sAll = summarizeEnemyDamageAt(lAll, pubSim.timeLimitF);
    expect(sExp.totalEffectiveMultiplier).toBeCloseTo(sGua.totalEffectiveMultiplier, 6);
    expect(sExp.totalEffectiveMultiplier).toBeCloseTo(sAll.totalEffectiveMultiplier, 6);
  });
});
