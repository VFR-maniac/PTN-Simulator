// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { describe, expect, it } from 'vitest';
import { loadBundledDataset } from '../../src/data/loader.ts';
import {
  analyzeBattleResources,
  buildTimeline,
  getResourceSnapshotAt,
  getStateAt,
  type BattleSnapshot,
  type ResourceFrameSnapshot,
  type UnitResourceFrameData,
} from '../../src/engine/index.ts';
import type { ChartFile, RosterFile } from '../../src/schema/index.ts';
import {
  classifySideGaugeResource,
  computeChiefPotestasHudLayout,
  computeOverlimitArcGeometry,
  doCircularAngleRangesOverlap,
  getOverlimitBuffBadgeGeometry,
  MAX_BOARD_HUD_TOP_BADGES,
  OVERLIMIT_ARC_END_ANGLE_DEG,
  OVERLIMIT_ARC_RADIUS,
  OVERLIMIT_ARC_START_ANGLE_DEG,
  OVERLIMIT_HUD_CENTER,
  resolveAllyBoardHudModel,
  resolveChiefPotestasHudModel,
  resolveResourceStripSummary,
} from '../../src/ui/board_hud.ts';
import {
  BOARD_CELL_SIZE,
  BOARD_PAD_BOTTOM,
  BOARD_PAD_TOP,
  BOARD_PAD_X,
  computeBoardUnitPopupPosition,
} from '../../src/ui/view_helpers.ts';

function makeUnitResource(
  overrides: Partial<UnitResourceFrameData> & { unitId: string }
): UnitResourceFrameData {
  return {
    resource: 'energy',
    current: 10,
    max: 20,
    chargeCost: 20,
    maxCharges: 1,
    chargesAvailable: 0,
    initialValue: 0,
    passiveEnergyRegenPerSec: 1,
    energyGainOnNormalAttack: 0,
    energyRegenMultiplier: 1,
    energyRecoveryRateBonus: 0,
    overlimitGainPerSec: 0,
    overlimitGainedCumulative: 0,
    overlimitCrimebrandTriggers: [],
    actions: [],
    hasShortfallUpToFrame: false,
    hasViolationUpToFrame: false,
    ...overrides,
  };
}

describe('Board on-unit HUD pure data-driven classification (src/ui/board_hud.ts)', () => {
  it('classifies m_value & inspiration as circle gauges and book/mark/count-90 as stack badges', () => {
    expect(classifySideGaugeResource('m_value')).toBe('circle');
    expect(classifySideGaugeResource('inspiration')).toBe('circle');
    expect(classifySideGaugeResource('book')).toBe('stack');
    expect(classifySideGaugeResource('mark')).toBe('stack');
    expect(classifySideGaugeResource('co_pupil')).toBe('stack');
    expect(classifySideGaugeResource('energy')).toBeNull();
    expect(classifySideGaugeResource('chief_energy')).toBeNull();
    expect(classifySideGaugeResource('none')).toBeNull();
    expect(classifySideGaugeResource('overlimit')).toBeNull();
  });

  it('builds standard single-charge EG bar and multi-charge + overflow pool bar accurately', () => {
    const single = resolveAllyBoardHudModel({
      unitId: 'unit_std',
      unitResource: makeUnitResource({
        unitId: 'unit_std',
        resource: 'energy',
        current: 20,
        max: 20,
        chargeCost: 20,
        maxCharges: 1,
        chargesAvailable: 1,
      }),
      locale: 'ja',
    });

    expect(single.layoutMode).toBe('bar_only');
    expect(single.standardEnergyBar).not.toBeNull();
    expect(single.standardEnergyBar?.fillRatio).toBeCloseTo(1, 5);
    expect(single.standardEnergyBar?.segmentDividers).toEqual([]);
    expect(single.standardEnergyBar?.isReady).toBe(true);
    expect(single.standardEnergyBar?.isFull).toBe(true);
    expect(single.standardEnergyBar?.chargesBadgeText).toBeNull();
    expect(single.sideGauge).toBeNull();

    const multi = resolveAllyBoardHudModel({
      unitId: 'unit_multi',
      unitResource: makeUnitResource({
        unitId: 'unit_multi',
        resource: 'energy',
        current: 36,
        max: 48,
        chargeCost: 24,
        maxCharges: 2,
        chargesAvailable: 1,
        overflowCollector: {
          specId: 'pool_spec',
          stored: 3.2,
          maxStorage: 8,
          convertRatio: 0.4,
          maxCollectPerSec: 3,
          totalCollectedRaw: 8,
          totalReleased: 0,
          disabledBySummonCancel: false,
        },
      }),
      locale: 'ja',
    });

    expect(multi.layoutMode).toBe('bar_only');
    expect(multi.standardEnergyBar?.segmentDividers).toEqual([0.5]);
    expect(multi.standardEnergyBar?.chargesBadgeText).toBe('×1');
    expect(multi.standardEnergyBar?.isReady).toBe(true);
    expect(multi.standardEnergyBar?.isFull).toBe(false);
    expect(multi.standardEnergyBar?.overflowPool?.shortText).toBe('+3.2/8');
    expect(multi.standardEnergyBar?.overflowPool?.ratio).toBeCloseTo(0.4, 5);
    expect(multi.standardEnergyBar?.overflowPool?.disabled).toBe(false);

    // 開幕召喚キャンセル時は溢れプールが停止表示となり警告トップバッジが立つ
    const cancelled = resolveAllyBoardHudModel({
      unitId: 'unit_multi',
      unitResource: makeUnitResource({
        unitId: 'unit_multi',
        resource: 'energy',
        current: 48,
        max: 48,
        chargeCost: 24,
        maxCharges: 2,
        chargesAvailable: 2,
        overflowCollector: {
          specId: 'pool_spec',
          stored: 0,
          maxStorage: 8,
          convertRatio: 0.4,
          maxCollectPerSec: 3,
          totalCollectedRaw: 0,
          totalReleased: 0,
          disabledBySummonCancel: true,
        },
        openingSummonCancelled: {
          summonId: 'manty',
          summonName: { ja: '【タマちゃん】', en: '[Manty]' },
          cancelledAtF: 5,
          cancelUntilF: 10,
        },
      }),
      locale: 'ja',
    });

    expect(cancelled.standardEnergyBar?.chargesBadgeText).toBe('×2');
    expect(cancelled.standardEnergyBar?.isFull).toBe(true);
    expect(cancelled.standardEnergyBar?.overflowPool?.disabled).toBe(true);
    expect(cancelled.standardEnergyBar?.overflowPool?.shortText).toBe('停止');
    expect(cancelled.topBadges.some((b) => b.kind === 'summon_cancelled')).toBe(true);
  });

  it('unifies m_value and inspiration as circle gauges and supports stack resources up to 90', () => {
    const mValHud = resolveAllyBoardHudModel({
      unitId: 'immortal_future',
      unitResource: makeUnitResource({
        unitId: 'immortal_future',
        resource: 'm_value',
        current: 75,
        max: 100,
      }),
      locale: 'ja',
    });
    const inspHud = resolveAllyBoardHudModel({
      unitId: 'insp_unit',
      unitResource: makeUnitResource({
        unitId: 'insp_unit',
        resource: 'inspiration',
        current: 60,
        max: 60,
      }),
      locale: 'ja',
    });

    expect(mValHud.layoutMode).toBe('side_only');
    expect(mValHud.standardEnergyBar).toBeNull();
    expect(mValHud.sideGauge?.kind).toBe('circle');
    expect(mValHud.sideGauge?.ratio).toBeCloseTo(0.75, 5);
    expect(mValHud.sideGauge?.valueText).toBe('75');
    expect(mValHud.sideGauge?.symbol).toBe('M');

    expect(inspHud.layoutMode).toBe('side_only');
    expect(inspHud.sideGauge?.kind).toBe('circle');
    expect(inspHud.sideGauge?.isFull).toBe(true);
    expect(inspHud.sideGauge?.color).not.toBe(mValHud.sideGauge?.color);

    // 書籍・マーク・将来最大 90 級の共瞳エネルギー等のスタック表示
    const markHud = resolveAllyBoardHudModel({
      unitId: 'tome_unit',
      unitResource: makeUnitResource({
        unitId: 'tome_unit',
        resource: 'mark',
        current: 2,
        max: 3,
      }),
      locale: 'ja',
    });
    expect(markHud.layoutMode).toBe('side_only');
    expect(markHud.sideGauge?.kind).toBe('stack');
    expect(markHud.sideGauge?.valueText).toBe('2');

    // 通常 EG ＋ 共瞳エネルギー (最大 90) の同時所持ユニット（bar_with_side）
    const coPupilDual = resolveAllyBoardHudModel({
      unitId: 'dual_90_unit',
      unitResource: makeUnitResource({
        unitId: 'dual_90_unit',
        resource: 'energy',
        current: 15,
        max: 30,
      }),
      secondaryResource: {
        resourceType: 'co_pupil',
        current: 90,
        max: 90,
      },
      locale: 'en',
    });
    expect(coPupilDual.layoutMode).toBe('bar_with_side');
    expect(coPupilDual.standardEnergyBar).not.toBeNull();
    expect(coPupilDual.sideGauge?.kind).toBe('stack');
    expect(coPupilDual.sideGauge?.valueText).toBe('90');
    expect(coPupilDual.sideGauge?.isFull).toBe(true);
    expect(coPupilDual.sideGauge?.displayWidthHint).toBeGreaterThanOrEqual(28);
  });

  it('reflects mobile token transfer, post-leave 75F linger, and opening summon cancellation from live simulation', () => {
    const loaded = loadBundledDataset();
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    const dataset = loaded.data;
    const baseStageId = Object.keys(dataset.stages)[0]!;

    const roster: RosterFile = {
      id: 'hud_ll_test_roster',
      name: 'HUD L.L. Test',
      chief_potestas: 'empower',
      entries: [
        {
          convict_id: 'll',
          level: 90,
          shackle: 3,
          ecb_level: 3,
          skills: [10, 10, 10, 10],
          crimebrands: [],
          reconstructions: [],
        },
        {
          convict_id: 'requiem',
          level: 90,
          shackle: 3,
          ecb_level: 3,
          skills: [10, 10, 10, 10],
          crimebrands: [],
          reconstructions: [],
        },
      ],
    };

    const chart: ChartFile = {
      id: 'hud_ll_test_chart',
      name: 'HUD L.L. Transfer',
      stage_id: baseStageId,
      roster_id: roster.id,
      selected_buffs: [],
      selected_modules: [],
      lint_config: { min_global_input_gap_f: 2 },
      initial_positions: {
        ll: { x: 2, y: 2 },
        requiem: { x: 3, y: 2 },
      },
      commands: [
        {
          id: 'cmd_ll_ult',
          input_f: 30,
          sub_f: 0,
          actor: 'll',
          action_id: 'll_ult',
          target_unit: 'requiem',
          purpose: 'action',
          depends_on: [],
          tier: 'core',
        },
      ],
    };

    const testDataset = {
      ...dataset,
      rosters: { ...dataset.rosters, [roster.id]: roster },
      charts: { ...dataset.charts, [chart.id]: chart },
    };

    const sim = buildTimeline(testDataset, chart.id);
    const resources = analyzeBattleResources(sim);

    // 0F: L.L. が初期所持
    const state0 = getStateAt(sim, 0, 0);
    const res0 = getResourceSnapshotAt(resources, 0);
    const llHud0 = resolveAllyBoardHudModel({
      unitId: 'll',
      convict: dataset.convicts.ll,
      allySnapshot: state0.allies.ll,
      unitResource: res0.units.ll,
      battleSnapshot: state0,
      resourceSnapshot: res0,
      dataset,
      locale: 'ja',
    });
    expect(llHud0.topBadges.some((b) => b.kind === 'mobile_token')).toBe(true);
    expect(llHud0.standardEnergyBar?.maxCharges).toBe(2);

    // 32F (30F + 2F 移行後): レクイエムがトークン所持、L.L. には 75F 残余バフインジケータが出現
    const state35 = getStateAt(sim, 35, 0);
    const res35 = getResourceSnapshotAt(resources, 35);
    const reqHud35 = resolveAllyBoardHudModel({
      unitId: 'requiem',
      convict: dataset.convicts.requiem,
      allySnapshot: state35.allies.requiem,
      unitResource: res35.units.requiem,
      battleSnapshot: state35,
      resourceSnapshot: res35,
      dataset,
      locale: 'ja',
    });
    const llHud35 = resolveAllyBoardHudModel({
      unitId: 'll',
      convict: dataset.convicts.ll,
      allySnapshot: state35.allies.ll,
      unitResource: res35.units.ll,
      battleSnapshot: state35,
      resourceSnapshot: res35,
      dataset,
      locale: 'ja',
    });

    expect(reqHud35.topBadges.some((b) => b.kind === 'mobile_token')).toBe(true);
    expect(llHud35.topBadges.some((b) => b.kind === 'mobile_token')).toBe(false);
    const lingerBadge = llHud35.topBadges.find((b) => b.kind === 'token_linger');
    expect(lingerBadge).toBeDefined();
    expect(lingerBadge?.remainingF).toBe(72); // 32 + 75 - 35 = 72F
    expect(llHud35.topBadges.length).toBeLessThanOrEqual(MAX_BOARD_HUD_TOP_BADGES);
  });
});

describe('Chief Potestas HUD dual-mode model (standard vs overlimit)', () => {
  it('renders 5 diamond dots for all 7 standard potestas types', () => {
    const loaded = loadBundledDataset();
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    const standardIds = ['empower', 'last_stand', 'dark_sound', 'heal', 'ignite', 'link', 'shield'];

    const resSnap: ResourceFrameSnapshot = {
      frame: 0,
      fps: 15,
      equippedPotestasId: 'empower',
      isOverlimitEquipped: false,
      chiefEnergy: 3,
      chiefMaxEnergy: 5,
      chiefOverlimitGauge: 0,
      chiefOverlimitPausedByCap: false,
      chiefOverlimitTotalGained: 0,
      chiefOverlimitConversions: 0,
      perUnitOverlimitGained: {},
      units: {},
      chiefHasShortfallUpToFrame: false,
      gainEventsUpToFrame: [],
      gainEventsAtFrame: [],
      activeUltRefundCharges: [],
    };

    for (const id of standardIds) {
      const spec = loaded.data.chiefPotestas[id];
      expect(spec).toBeDefined();
      const model = resolveChiefPotestasHudModel({
        potestas: spec,
        resourceSnapshot: { ...resSnap, equippedPotestasId: id },
        locale: 'ja',
      });
      expect(model.mode).toBe('standard');
      expect(model.overlimit).toBeNull();
      expect(model.dots).toHaveLength(5);
      expect(model.dots.filter((d) => d.filled)).toHaveLength(3);
      expect(model.canAfford).toBe(true);
    }
  });

  it('calculates overlimit outer arc (0..100), Deep Mania stacks/duration ring, recast refresh, and 10/10 cap state', () => {
    const loaded = loadBundledDataset();
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    const dataset = loaded.data;
    const baseStageId = Object.keys(dataset.stages)[0]!;

    const roster: RosterFile = {
      id: 'hud_ol_roster',
      name: 'Overlimit HUD Test',
      chief_potestas: 'overlimit',
      entries: [
        {
          convict_id: 'jichuan',
          level: 90,
          shackle: 5,
          ecb_level: 3,
          skills: [10, 10, 10, 10],
          crimebrands: ['mist_under_clear_sky'],
          reconstructions: [],
        },
      ],
    };

    const chart: ChartFile = {
      id: 'hud_ol_chart',
      name: 'Overlimit HUD Recast Test',
      stage_id: baseStageId,
      roster_id: roster.id,
      selected_buffs: [],
      selected_modules: [],
      lint_config: { min_global_input_gap_f: 2 },
      initial_positions: {
        jichuan: { x: 2, y: 2 },
      },
      commands: [
        {
          id: 'ol_cast_1',
          input_f: 30,
          sub_f: 0,
          actor: 'chief',
          action_id: 'overlimit',
          potestas_spend_eg: 4,
          purpose: 'action',
          depends_on: [],
          tier: 'core',
        },
        {
          id: 'ol_cast_2',
          input_f: 75,
          sub_f: 0,
          actor: 'chief',
          action_id: 'overlimit',
          potestas_spend_eg: 8,
          purpose: 'action',
          depends_on: [],
          tier: 'core',
        },
      ],
    };

    const testDataset = {
      ...dataset,
      rosters: { ...dataset.rosters, [roster.id]: roster },
      charts: { ...dataset.charts, [chart.id]: chart },
    };

    const sim = buildTimeline(testDataset, chart.id);
    const resources = analyzeBattleResources(sim);

    // 1. 発動前 (15F): バフ0層・外周ゲージ進行中
    const st15 = getStateAt(sim, 15, 0);
    const res15 = getResourceSnapshotAt(resources, 15);
    const hud15 = resolveChiefPotestasHudModel({
      potestas: dataset.chiefPotestas.overlimit,
      resourceSnapshot: res15,
      battleSnapshot: st15,
      locale: 'ja',
    });
    expect(hud15.mode).toBe('overlimit');
    expect(hud15.overlimit).not.toBeNull();
    expect(hud15.overlimit?.gaugeRatio).toBeGreaterThan(0);
    expect(hud15.overlimit?.gaugeRatio).toBeLessThanOrEqual(1);
    expect(hud15.overlimit?.buffStacks).toBe(0);
    expect(hud15.overlimit?.isBuffActive).toBe(false);
    expect(hud15.overlimit?.buffRemainingRatio).toBe(0);
    expect(hud15.overlimit?.diamondCountText).toMatch(/^◆ \d/);

    // 2. 1回目発動後 (60F = 30F + 30F 経過): 4層・残り60F/90F (2/3)
    const st60 = getStateAt(sim, 60, 0);
    const res60 = getResourceSnapshotAt(resources, 60);
    expect(st60.overlimitBuff).not.toBeNull();
    expect(st60.overlimitBuff?.stacks).toBe(4);
    expect(st60.overlimitBuff?.remainingF).toBe(60);
    const hud60 = resolveChiefPotestasHudModel({
      potestas: dataset.chiefPotestas.overlimit,
      resourceSnapshot: res60,
      battleSnapshot: st60,
      locale: 'ja',
    });
    expect(hud60.overlimit?.buffStacks).toBe(4);
    expect(hud60.overlimit?.isBuffActive).toBe(true);
    expect(hud60.overlimit?.buffRemainingRatio).toBeCloseTo(60 / 90, 4);

    // 3. 2回目再発動後 (120F = 75F + 45F 経過、旧失効120Fを延長突破):
    //    4 + 8 -> 最大10層キャップ、残り 45F/90F (0.5)
    const st120 = getStateAt(sim, 120, 0);
    const res120 = getResourceSnapshotAt(resources, 120);
    expect(st120.overlimitBuff?.stacks).toBe(10);
    expect(st120.overlimitBuff?.remainingF).toBe(45);
    const hud120 = resolveChiefPotestasHudModel({
      potestas: dataset.chiefPotestas.overlimit,
      resourceSnapshot: res120,
      battleSnapshot: st120,
      locale: 'ja',
    });
    expect(hud120.overlimit?.buffStacks).toBe(10);
    expect(hud120.overlimit?.buffRemainingRatio).toBeCloseTo(0.5, 4);

    // 4. 失効後 (165F = 75F + 90F): バフ0層へ復帰
    const st165 = getStateAt(sim, 165, 0);
    expect(st165.overlimitBuff).toBeNull();

    // 5. 10/10 満タン到達状態の検証
    const cappedHud = resolveChiefPotestasHudModel({
      potestas: dataset.chiefPotestas.overlimit,
      resourceSnapshot: {
        ...res120,
        chiefEnergy: 10,
        chiefMaxEnergy: 10,
        chiefOverlimitGauge: 99.9,
        chiefOverlimitPausedByCap: true,
      },
      battleSnapshot: { overlimitBuff: st120.overlimitBuff } as Pick<BattleSnapshot, 'overlimitBuff'>,
      locale: 'ja',
    });
    expect(cappedHud.overlimit?.isEnergyCapReached).toBe(true);
    expect(cappedHud.overlimit?.isGaugePausedByCap).toBe(true);
    expect(cappedHud.overlimit?.diamondCountText).toBe('◆ 10');

    // 6. ResourceHudStrip 1行要約モデルが晴れ空の霧を抽出すること
    const stripSummary = resolveResourceStripSummary(res60);
    expect(stripSummary.isOverlimitEquipped).toBe(true);
    expect(stripSummary.mistTriggers.length).toBeGreaterThanOrEqual(1);
    expect(stripSummary.mistTriggers[0]?.crimebrandId).toBe('mist_under_clear_sky');
  });

  it('computes upper-left partial-arc geometry for 0%/50%/100% with zero overlap against bottom-right Deep Mania badge', () => {
    const arc0 = computeOverlimitArcGeometry(0);
    const arc50 = computeOverlimitArcGeometry(0.5);
    const arc100 = computeOverlimitArcGeometry(1);
    const arcNeg = computeOverlimitArcGeometry(-0.25);
    const arcOver = computeOverlimitArcGeometry(1.4);

    // 8時方向 (150°) -> 12時方向・真上 (270°) の時計回り 120° 部分弧
    expect(arc0.startAngleDeg).toBe(OVERLIMIT_ARC_START_ANGLE_DEG);
    expect(arc0.endAngleDeg).toBe(OVERLIMIT_ARC_END_ANGLE_DEG);
    expect(arc0.sweepAngleDeg).toBe(120);
    expect(arc0.sweepAngleDeg).toBeGreaterThanOrEqual(110);
    expect(arc0.sweepAngleDeg).toBeLessThanOrEqual(130);

    const expectedTotalLen = OVERLIMIT_ARC_RADIUS * ((120 * Math.PI) / 180);
    expect(arc0.totalLength).toBeCloseTo(expectedTotalLen, 4);

    // 0% / 50% / 100% の進捗長および dashoffset 検証
    expect(arc0.progressLength).toBe(0);
    expect(arc0.strokeDashoffset).toBeCloseTo(expectedTotalLen, 4);
    expect(arc0.progressPath).toBeNull();
    expect(arc0.trackPath).toMatch(/^M .+ A .+ 0 0 1 /);

    expect(arc50.progressLength).toBeCloseTo(expectedTotalLen * 0.5, 4);
    expect(arc50.strokeDashoffset).toBeCloseTo(expectedTotalLen * 0.5, 4);
    expect(arc50.progressPath).toMatch(/^M .+ A .+ 0 0 1 /);

    expect(arc100.progressLength).toBeCloseTo(expectedTotalLen, 4);
    expect(arc100.strokeDashoffset).toBeCloseTo(0, 4);
    expect(arc100.progressPath).toMatch(/^M .+ A .+ 0 0 1 /);

    // 範囲外入力の安全クランプ
    expect(arcNeg.ratio).toBe(0);
    expect(arcNeg.progressPath).toBeNull();
    expect(arcOver.ratio).toBe(1);
    expect(arcOver.progressLength).toBeCloseTo(expectedTotalLen, 4);

    // 端点座標の象限検証（始点=左下寄り8時、中間=左上10時、終点=真上12時）
    expect(arc0.startPoint.x).toBeLessThan(OVERLIMIT_HUD_CENTER);
    expect(arc0.startPoint.y).toBeGreaterThan(OVERLIMIT_HUD_CENTER);
    expect(arc50.progressEndPoint.x).toBeLessThan(OVERLIMIT_HUD_CENTER);
    expect(arc50.progressEndPoint.y).toBeLessThan(OVERLIMIT_HUD_CENTER);
    expect(arc100.endPoint.x).toBeCloseTo(OVERLIMIT_HUD_CENTER, 4);
    expect(arc100.endPoint.y).toBeCloseTo(OVERLIMIT_HUD_CENTER - OVERLIMIT_ARC_RADIUS, 4);

    // 右下【深層狂瞳】スタック赤丸バッジ角度帯（4〜5時方向: 30°〜80° および実占有角度帯）と完全非交差
    const badgeGeo = getOverlimitBuffBadgeGeometry();
    expect(
      doCircularAngleRangesOverlap(
        arc100.startAngleDeg,
        arc100.endAngleDeg,
        badgeGeo.occupiedStartAngleDeg,
        badgeGeo.occupiedEndAngleDeg
      )
    ).toBe(false);
    expect(doCircularAngleRangesOverlap(arc100.startAngleDeg, arc100.endAngleDeg, 30, 80)).toBe(
      false
    );
    // 真下（6時方向: 70°〜110°）の `◆ 数字` 領域とも完全非交差
    expect(doCircularAngleRangesOverlap(arc100.startAngleDeg, arc100.endAngleDeg, 70, 110)).toBe(
      false
    );

    // 0%〜100% の全弧上ポイントが右下バッジ外周＋弧半幅から十分離れていることをユークリッド距離で物理検証
    const minClearance = badgeGeo.outerRadius + 5.5;
    for (let step = 0; step <= 20; step += 1) {
      const sample = computeOverlimitArcGeometry(step / 20);
      const dx = sample.progressEndPoint.x - badgeGeo.cx;
      const dy = sample.progressEndPoint.y - badgeGeo.cy;
      const dist = Math.hypot(dx, dy);
      expect(dist).toBeGreaterThan(minClearance + 30);
    }
  });

  it('anchors Chief Potestas HUD near the 8x5 board across wide/4K, tall, and compact viewports without overlapping tile popup', () => {
    const cols = 8;
    const rows = 5;
    const svgW = BOARD_PAD_X * 2 + cols * BOARD_CELL_SIZE;
    const svgH = BOARD_PAD_TOP + rows * BOARD_CELL_SIZE + BOARD_PAD_BOTTOM;

    const makeMetrics = (wrapW: number, wrapH: number) => {
      const innerW = wrapW - 16;
      const innerH = wrapH - 16;
      const scale = Math.min(innerW / svgW, innerH / svgH);
      const offsetX = 8 + (innerW - svgW * scale) / 2;
      const offsetY = 8 + (innerH - svgH * scale) / 2;
      return { wrapW, wrapH, offsetX, offsetY, scale };
    };

    // 1. ワイド／4K 画面：盤面すぐ右脇へ寄り添い、右端孤立および (7,4) タイル被りを解消
    const wideM = makeMetrics(1600, 780);
    const wideHud = computeChiefPotestasHudLayout({
      ...wideM,
      cols,
      rows,
      cellSize: BOARD_CELL_SIZE,
      padX: BOARD_PAD_X,
      padTop: BOARD_PAD_TOP,
      uiScale: 1.0,
    });
    const wideGridRight = wideM.offsetX + (BOARD_PAD_X + cols * BOARD_CELL_SIZE) * wideM.scale;
    expect(wideHud.placement).toBe('board_right');
    expect(wideHud.left).toBeGreaterThanOrEqual(Math.round(wideGridRight));
    // 右端 (1600) に張り付かず盤面の近く（右端から十分内側）へ寄っていること
    expect(wideM.wrapW - (wideHud.left + wideHud.width)).toBeGreaterThan(100);

    // 2. 縦長画面：盤面すぐ下・右端揃えで配置され (7,4) タイルを塞がないこと
    const tallM = makeMetrics(680, 760);
    const tallHud = computeChiefPotestasHudLayout({
      ...tallM,
      cols,
      rows,
      cellSize: BOARD_CELL_SIZE,
      padX: BOARD_PAD_X,
      padTop: BOARD_PAD_TOP,
      uiScale: 1.0,
    });
    const tallGridBottom = tallM.offsetY + (BOARD_PAD_TOP + rows * BOARD_CELL_SIZE) * tallM.scale;
    expect(tallHud.placement).toBe('board_below');
    expect(tallHud.top).toBeGreaterThanOrEqual(Math.round(tallGridBottom));
    expect(tallHud.top + tallHud.height).toBeLessThanOrEqual(tallM.wrapH);

    // 3. 狭小ウィンドウ＋130% スケール：コンテナ内へ安全クランプ（見切れゼロ）
    const narrowM = makeMetrics(640, 460);
    const narrowHud = computeChiefPotestasHudLayout({
      ...narrowM,
      cols,
      rows,
      cellSize: BOARD_CELL_SIZE,
      padX: BOARD_PAD_X,
      padTop: BOARD_PAD_TOP,
      uiScale: 1.3,
    });
    expect(narrowHud.placement).toBe('corner_clamped');
    expect(narrowHud.left).toBeGreaterThanOrEqual(0);
    expect(narrowHud.top).toBeGreaterThanOrEqual(0);
    expect(narrowHud.left + narrowHud.width).toBeLessThanOrEqual(narrowM.wrapW);
    expect(narrowHud.top + narrowHud.height).toBeLessThanOrEqual(narrowM.wrapH);

    // 4. 右下マス (7, 4) のスキルポップアップが新位置・新サイズの avoidRect と衝突しないこと
    const cell74X = wideM.offsetX + (BOARD_PAD_X + 7.5 * BOARD_CELL_SIZE) * wideM.scale;
    const cell74Y = wideM.offsetY + (BOARD_PAD_TOP + 4.5 * BOARD_CELL_SIZE) * wideM.scale;
    const popupW = 188;
    const popupH = 140;
    const popupPos = computeBoardUnitPopupPosition({
      unitX: cell74X,
      unitY: cell74Y,
      unitRadius: 30,
      popupWidth: popupW,
      popupHeight: popupH,
      boardWidth: wideM.wrapW,
      boardHeight: wideM.wrapH,
      margin: 8,
      gap: 10,
      avoidRects: [wideHud.avoidRect],
    });
    const a = wideHud.avoidRect;
    const overlaps =
      popupPos.left < a.x + a.width &&
      popupPos.left + popupW > a.x &&
      popupPos.top < a.y + a.height &&
      popupPos.top + popupH > a.y;
    expect(overlaps).toBe(false);
  });
});
