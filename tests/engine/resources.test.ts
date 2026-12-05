// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { describe, expect, it } from 'vitest';
import {
  analyzeBattleResources,
  buildTimeline,
  evaluateDamageBreakdown,
  getResourceSnapshotAt,
  getStateAt,
  lintTimeline,
} from '../../src/engine/index.ts';
import { parseAndValidateYaml } from '../../src/safety/safety_guard.ts';
import { ChartFileSchema, resolveActionCostResource } from '../../src/schema/index.ts';
import {
  createChartEditorState,
  commitChartEdit,
  serializeChartToYaml,
  undoChartEdit,
  updateCommand,
} from '../../src/ui/chart_editor.ts';
import { loadClonedSampleDataset } from './fixtures.ts';

describe('Battle resources, ECB uses/CD, Overlimit shared pool, and per-unit tracking (resources.ts)', () => {
  it('enforces max_uses and cooldown_f for Requiem ECB (1 use) and Celine ECB (3 uses, 450F CD)', () => {
    // 1. レクイエム専属 2 回使用 -> 2 回目で ACTION_MAX_USES_EXCEEDED
    const dsReq = loadClonedSampleDataset();
    dsReq.charts.yakuzo_sample.commands = [
      {
        id: 'req_ecb_1',
        input_f: 30,
        sub_f: 0,
        actor: 'requiem',
        action_id: 'req_ecb',
        purpose: 'action',
        depends_on: [],
        tier: 'core',
      },
      {
        id: 'req_ecb_2',
        input_f: 300,
        sub_f: 0,
        actor: 'requiem',
        action_id: 'req_ecb',
        purpose: 'action',
        depends_on: [],
        tier: 'core',
      },
    ];
    const simReq = buildTimeline(dsReq, 'yakuzo_sample');
    const resReq = analyzeBattleResources(
      simReq,
      simReq.chart,
      simReq.roster,
      simReq.dataset,
      simReq.stage
    );
    expect(resReq.actionViolations).toHaveLength(1);
    expect(resReq.actionViolations[0]?.kind).toBe('max_uses_exceeded');
    expect(resReq.actionViolations[0]?.commandId).toBe('req_ecb_2');

    const lintReqJa = lintTimeline(simReq, 'ja');
    const lintReqEn = lintTimeline(simReq, 'en');
    expect(
      lintReqJa.some(
        (d) =>
          d.code === 'ACTION_MAX_USES_EXCEEDED' &&
          d.commandId === 'req_ecb_2' &&
          d.severity === 'warning'
      )
    ).toBe(true);
    expect(lintReqEn.map((d) => d.code)).toEqual(lintReqJa.map((d) => d.code));

    // スナップショットの残回数追跡: 20F は 1/1、40F は 0/1、310F は超過
    const snapReq20 = getResourceSnapshotAt(resReq, 20);
    expect(snapReq20.units.requiem?.actions.find((a) => a.actionId === 'req_ecb')?.remainingUses).toBe(1);
    const snapReq40 = getResourceSnapshotAt(resReq, 40);
    expect(snapReq40.units.requiem?.actions.find((a) => a.actionId === 'req_ecb')?.remainingUses).toBe(0);
    const snapReq310 = getResourceSnapshotAt(resReq, 310);
    expect(
      snapReq310.units.requiem?.actions.find((a) => a.actionId === 'req_ecb')?.isMaxUsesExceeded
    ).toBe(true);

    // 2. シーリン専属 450F 未満再発動 -> ACTION_ON_COOLDOWN
    const dsCelCd = loadClonedSampleDataset();
    dsCelCd.charts.yakuzo_requiem6_sample.commands = [
      {
        id: 'cel_ecb_1',
        input_f: 30,
        sub_f: 0,
        actor: 'celine',
        action_id: 'celine_ecb',
        purpose: 'action',
        target_pos: { x: 5, y: 1 },
        depends_on: [],
        tier: 'core',
      },
      {
        id: 'cel_ecb_early',
        input_f: 400, // 経過 370F < 450F
        sub_f: 0,
        actor: 'celine',
        action_id: 'celine_ecb',
        purpose: 'action',
        target_pos: { x: 5, y: 1 },
        depends_on: [],
        tier: 'core',
      },
    ];
    const simCelCd = buildTimeline(dsCelCd, 'yakuzo_requiem6_sample');
    const resCelCd = analyzeBattleResources(simCelCd);
    expect(resCelCd.actionViolations).toHaveLength(1);
    expect(resCelCd.actionViolations[0]?.kind).toBe('cooldown_violation');
    expect(resCelCd.actionViolations[0]?.remainingCooldownF).toBe(80);

    const lintCelCd = lintTimeline(simCelCd, 'ja');
    expect(
      lintCelCd.some(
        (d) =>
          d.code === 'ACTION_ON_COOLDOWN' &&
          d.commandId === 'cel_ecb_early' &&
          d.severity === 'warning'
      )
    ).toBe(true);

    // 100F 時点の残 CT 確認: 450 - (100 - 30) = 380F
    const snapCel100 = getResourceSnapshotAt(resCelCd, 100);
    const celAction100 = snapCel100.units.celine?.actions.find((a) => a.actionId === 'celine_ecb');
    expect(celAction100?.remainingUses).toBe(2);
    expect(celAction100?.remainingCooldownF).toBe(380);
    expect(celAction100?.isOnCooldown).toBe(true);

    // 3. シーリン専属 450F 間隔で 3 回 -> 無違反、4 回目で ACTION_MAX_USES_EXCEEDED
    const dsCel3 = loadClonedSampleDataset();
    dsCel3.charts.yakuzo_requiem6_sample.commands = [
      {
        id: 'cel_ok_1',
        input_f: 30,
        sub_f: 0,
        actor: 'celine',
        action_id: 'celine_ecb',
        purpose: 'action',
        target_pos: { x: 5, y: 1 },
        depends_on: [],
        tier: 'core',
      },
      {
        id: 'cel_ok_2',
        input_f: 480, // +450F
        sub_f: 0,
        actor: 'celine',
        action_id: 'celine_ecb',
        purpose: 'action',
        target_pos: { x: 5, y: 1 },
        depends_on: [],
        tier: 'core',
      },
      {
        id: 'cel_ok_3',
        input_f: 930, // +450F
        sub_f: 0,
        actor: 'celine',
        action_id: 'celine_ecb',
        purpose: 'action',
        target_pos: { x: 5, y: 1 },
        depends_on: [],
        tier: 'core',
      },
    ];
    const simCel3 = buildTimeline(dsCel3, 'yakuzo_requiem6_sample');
    const lintCel3 = lintTimeline(simCel3, 'ja');
    expect(
      lintCel3.some(
        (d) => d.code === 'ACTION_MAX_USES_EXCEEDED' || d.code === 'ACTION_ON_COOLDOWN'
      )
    ).toBe(false);

    // 4 回目を +450F (1380F) に追加 -> CT 違反なし・回数上限超過のみ発報
    const dsCel4 = structuredClone(dsCel3);
    dsCel4.charts.yakuzo_requiem6_sample.commands.push({
      id: 'cel_over_4',
      input_f: 1380,
      sub_f: 0,
      actor: 'celine',
      action_id: 'celine_ecb',
      purpose: 'action',
      target_pos: { x: 5, y: 1 },
      depends_on: [],
      tier: 'core',
    });
    const simCel4 = buildTimeline(dsCel4, 'yakuzo_requiem6_sample');
    const lintCel4 = lintTimeline(simCel4, 'ja');
    expect(lintCel4.some((d) => d.code === 'ACTION_ON_COOLDOWN')).toBe(false);
    expect(
      lintCel4.some(
        (d) => d.code === 'ACTION_MAX_USES_EXCEEDED' && d.commandId === 'cel_over_4'
      )
    ).toBe(true);
  });

  it('tracks Overlimit shared pool (100 pts -> +1 Chief EG, cap 10 pause/resume, perUnitOverlimitGained), potestas_spend_eg, and auto Deep Mania on chief_energy Ult', () => {
    // 1. overlimit 装備 + 霽川（1枷・スキルLv10: 深化 +10% + 開幕人道陣 +20% + P2人印 +60% = +90% => 回復速度 1.90x => 11.4点/秒 = 0.76点/F）
    //    初期局長 EG = 3、上限 = 10（変換 7 回 = 700 点で満タン、約 922F で到達）
    //    1800F に potestas_spend_eg: 5 を消費 -> 10 -> 5、さらに 2100F で 100 点以上再蓄積して EG 変換が再開
    const ds = loadClonedSampleDataset();
    ds.rosters.yakuzo_requiem6_roster!.chief_potestas = 'overlimit';
    ds.rosters.yakuzo_requiem6_roster!.entries.find((e) => e.convict_id === 'jichuan')!.shackle = 1;
    // 霽川以外の余計なコマンドを外し、1800F に overlimit (spend 5) を配置
    ds.charts.yakuzo_requiem6_sample.commands = [
      {
        id: 'ol_spend5',
        input_f: 1800,
        sub_f: 0,
        actor: 'chief',
        action_id: 'overlimit',
        potestas_spend_eg: 5,
        purpose: 'action',
        depends_on: [],
        tier: 'core',
      },
    ];

    const sim = buildTimeline(ds, 'yakuzo_requiem6_sample');
    const analysis = analyzeBattleResources(sim);
    expect(analysis.isOverlimitEquipped).toBe(true);
    expect(analysis.chiefInitialEnergy).toBe(3);
    expect(analysis.chiefMaxEnergy).toBe(10);

    // 0F: 初期 EG 3、ゲージ 0、霽川の開幕回復速度倍率 1.90x
    const snap0 = getResourceSnapshotAt(analysis, 0);
    expect(snap0.chiefEnergy).toBe(3);
    expect(snap0.chiefOverlimitGauge).toBe(0);
    expect(snap0.units.jichuan?.energyRegenMultiplier).toBeCloseTo(1.9, 4);

    // 131F: 131 * 0.76 = 99.56点 -> 未変換、132F: 132 * 0.76 = 100.32点 -> 初回 +1 変換成立で局長 EG = 4
    const snap131 = getResourceSnapshotAt(analysis, 131);
    const snap132 = getResourceSnapshotAt(analysis, 132);
    expect(snap131.chiefEnergy).toBe(3);
    expect(snap132.chiefEnergy).toBe(4);
    expect(snap132.perUnitOverlimitGained.jichuan).toBeCloseTo(132 * 0.76, 2);

    // 1700F: 上限 10 到達済み・満タン変換停止中（1750F でも 10 のまま増えない）
    const snap1700 = getResourceSnapshotAt(analysis, 1700);
    const snap1750 = getResourceSnapshotAt(analysis, 1750);
    expect(snap1700.chiefEnergy).toBe(10);
    expect(snap1700.chiefOverlimitPausedByCap).toBe(true);
    expect(snap1750.chiefEnergy).toBe(10);
    expect(snap1750.chiefOverlimitConversions).toBe(snap1700.chiefOverlimitConversions);
    // キャラ別・チーム累計は局長 EG 満タン中も追跡継続（『晴れ空の霧』チーム 200 点判定等に使用）
    expect(snap1750.perUnitOverlimitGained.jichuan).toBeGreaterThan(
      snap1700.perUnitOverlimitGained.jichuan!
    );

    // 1800F: potestas_spend_eg: 5 消費 -> 局長 EG 10 -> 5、【深層狂瞳】5 層（ATK +20%）付与
    const snap1800 = getResourceSnapshotAt(analysis, 1800);
    expect(snap1800.chiefEnergy).toBe(5);
    expect(snap1800.chiefOverlimitPausedByCap).toBe(false);

    const st1805 = getStateAt(sim, 1805, 0);
    const deepMania = st1805.allies.requiem?.activeBuffs.find(
      (b) => b.modifier.id === 'chief_overlimit_atk'
    );
    expect(deepMania?.stacks).toBe(5);
    const bd1805 = evaluateDamageBreakdown(
      st1805,
      ds.rules,
      ds,
      'requiem',
      'req_ult4',
      'boss_yakuzo'
    );
    const overlimitEntry = bd1805.buckets
      .find((b) => b.bucketId === 'atk_pct')
      ?.entries.find((e) => e.modifierId === 'chief_overlimit_atk');
    expect(overlimitEntry?.status).toBe('active');
    expect(overlimitEntry?.rawValue).toBeCloseTo(0.20, 6);

    // 消費後 2100F（+300F = +132点）で変換再開し 5 -> 6 以上へ回復
    const snap2100 = getResourceSnapshotAt(analysis, 2100);
    expect(snap2100.chiefEnergy).toBeGreaterThanOrEqual(6);

    // 2. potestas_spend_eg の編集 Undo/Redo・YAML ラウンドトリップ（未指定時は省略）
    const editor0 = createChartEditorState(ds.charts.yakuzo_requiem6_sample);
    const yamlWith5 = serializeChartToYaml(editor0.draftChart);
    expect(yamlWith5).toContain('potestas_spend_eg: 5');
    const reparsed5 = parseAndValidateYaml(yamlWith5, ChartFileSchema, { source: 'test.yaml' });
    expect(reparsed5.ok).toBe(true);
    if (reparsed5.ok) {
      expect(reparsed5.data.commands[0]?.potestas_spend_eg).toBe(5);
    }

    const clearedChart = updateCommand(editor0.draftChart, 'ol_spend5', {
      potestas_spend_eg: null,
    });
    const editor1 = commitChartEdit(editor0, clearedChart);
    const yamlDefault = serializeChartToYaml(editor1.draftChart);
    expect(yamlDefault).not.toContain('potestas_spend_eg');
    const editorUndo = undoChartEdit(editor1);
    expect(editorUndo.draftChart.commands[0]?.potestas_spend_eg).toBe(5);

    // 3. 合成 chief_energy 必殺（消費 2）で消費点数分の【深層狂瞳】2 層（ATK +8%）自動付与＆局長 EG -2
    const dsChiefUlt = loadClonedSampleDataset();
    dsChiefUlt.rosters.sample_roster!.chief_potestas = 'overlimit';
    dsChiefUlt.convicts.requiem!.actions.push({
      id: 'req_synth_chief_ult',
      name: { ja: '合成・局長EG消費必殺', en: 'Synthetic Chief-EG Ult' },
      category: 'ult',
      input_lock_f: 3,
      cancel_guard_f: 3,
      cancel_mode: 'after_lock',
      snapshot_mode: 'on_hit',
      speed_scaling: 'fixed',
      energy_cost: 2,
      cost_resource: 'chief_energy',
      reset_on_enter: true,
      events: [],
    });
    dsChiefUlt.charts.yakuzo_sample.commands = [
      {
        id: 'synth_chief_cast',
        input_f: 30,
        sub_f: 0,
        actor: 'requiem',
        action_id: 'req_synth_chief_ult',
        purpose: 'action',
        depends_on: [],
        tier: 'core',
      },
    ];

    const simChiefUlt = buildTimeline(dsChiefUlt, 'yakuzo_sample');
    const st30 = getStateAt(simChiefUlt, 30, 0);
    const autoDeepMania = st30.allies.requiem?.activeBuffs.find(
      (b) => b.modifier.id === 'chief_overlimit_atk'
    );
    expect(autoDeepMania?.stacks).toBe(2);
    const bd30 = evaluateDamageBreakdown(
      st30,
      dsChiefUlt.rules,
      dsChiefUlt,
      'requiem',
      'req_ult4',
      'boss_yakuzo'
    );
    const autoAtkEntry = bd30.buckets
      .find((b) => b.bucketId === 'atk_pct')
      ?.entries.find((e) => e.modifierId === 'chief_overlimit_atk');
    expect(autoAtkEntry?.status).toBe('active');
    expect(autoAtkEntry?.rawValue).toBeCloseTo(0.08, 6);

    // 局長 EG も 3 -> 1 へ消費されていること
    const resChiefUlt = analyzeBattleResources(simChiefUlt);
    expect(getResourceSnapshotAt(resChiefUlt, 30).chiefEnergy).toBe(1);
    // 90F 持続後に 120F で期限切れ
    expect(
      getStateAt(simChiefUlt, 120, 0).allies.requiem?.activeBuffs.some(
        (b) => b.modifier.id === 'chief_overlimit_atk'
      )
    ).toBe(false);
  });

  it('tracks standard energy (natural regen, S4 +18, Empower hit +10 / miss +0, crimebrand gain), Lichen Inspiration (ECB Lv0-3), and Celine Tomes (450F / S4 375F)', () => {
    // 1. 通常 EG：4枷 +18、自然回復 1/15 per frame、能力付与着弾 +10 vs 空振り +0、刻印 hope (+5) & tuning_zero (+3)
    const dsHit = loadClonedSampleDataset();
    dsHit.rosters.sample_roster!.chief_potestas = 'empower';
    const reqEntry = dsHit.rosters.sample_roster!.entries.find((e) => e.convict_id === 'requiem')!;
    const falEntry = dsHit.rosters.sample_roster!.entries.find((e) => e.convict_id === 'falulu')!;
    reqEntry.shackle = 4; // 開幕 +18 / max 20
    falEntry.shackle = 3; // 開幕 0 / max 24
    falEntry.crimebrands = ['hope', 'tuning_zero']; // hope 開幕 +5, tuning_zero 権能時(+1F) +3
    dsHit.charts.yakuzo_sample.commands = [
      {
        id: 'emp_hit',
        input_f: 15, // 1.0s: falulu は開幕5 + 自然1 = 6、16Fに tuning_zero +3、18Fに empower +10
        sub_f: 0,
        actor: 'chief',
        action_id: 'empower',
        target_unit: 'falulu',
        target_pos: { x: 4, y: 1 },
        purpose: 'action',
        depends_on: [],
        tier: 'core',
      },
    ];
    const simHit = buildTimeline(dsHit, 'yakuzo_sample');
    const resHit = analyzeBattleResources(simHit);

    const s0 = getResourceSnapshotAt(resHit, 0);
    expect(s0.units.requiem?.current).toBe(18);
    expect(s0.units.falulu?.current).toBe(5); // hope +5

    // 15F: requiem 18 + 1 = 19、falulu 5 + 1 = 6、chief 3 -> 2
    const s15 = getResourceSnapshotAt(resHit, 15);
    expect(s15.units.requiem?.current).toBeCloseTo(19, 3);
    expect(s15.units.falulu?.current).toBeCloseTo(6, 3);
    expect(s15.chiefEnergy).toBe(2);

    // 16F: tuning_zero (+3) 発火 -> falulu = 5 + 16/15 + 3 = 9.0667
    const s16 = getResourceSnapshotAt(resHit, 16);
    expect(s16.units.falulu?.current).toBeCloseTo(5 + 16 / 15 + 3, 2);

    // 18F: empower 着弾 (+10) -> falulu = 5 + 18/15 + 3 + 10 = 19.2
    const s18 = getResourceSnapshotAt(resHit, 18);
    expect(s18.units.falulu?.current).toBeCloseTo(5 + 18 / 15 + 3 + 10, 2);

    // 空振りケース: 16F に falulu が移動して (4,1) が空になる -> 18F の empower は POTESTAS_MISSED で非加算！
    const dsMiss = structuredClone(dsHit);
    dsMiss.charts.yakuzo_sample.commands.push({
      id: 'fal_dodge',
      input_f: 16,
      sub_f: 0,
      actor: 'falulu',
      action_id: 'move',
      target_pos: { x: 3, y: 1 },
      purpose: 'reposition',
      depends_on: [],
      tier: 'core',
    });
    const simMiss = buildTimeline(dsMiss, 'yakuzo_sample');
    const resMiss = analyzeBattleResources(simMiss);
    const s18Miss = getResourceSnapshotAt(resMiss, 18);
    expect(s18Miss.units.falulu?.current).toBeCloseTo(5 + 18 / 15 + 3, 2); // +10 が非加算

    // 2. 離塵（霊感値）: 専属 Lv0/1/2/3 で開幕 0/30/45/60、自然回復・empower 誤加算ゼロ、必殺 60 消費
    for (const [ecbLv, expectedInit] of [
      [0, 0],
      [1, 30],
      [2, 45],
      [3, 60],
    ] as const) {
      const dsLic = loadClonedSampleDataset();
      const licEntry = dsLic.rosters.yakuzo_requiem6_roster!.entries.find(
        (e) => e.convict_id === 'lichen'
      )!;
      licEntry.ecb_level = ecbLv;
      licEntry.crimebrands = ['hope']; // 通常エネ刻印は非適用であること
      dsLic.charts.yakuzo_requiem6_sample.commands = [
        {
          id: 'emp_to_lichen',
          input_f: 10,
          sub_f: 0,
          actor: 'chief',
          action_id: 'empower',
          target_unit: 'lichen',
          target_pos: { x: 5, y: 1 },
          purpose: 'action',
          depends_on: [],
          tier: 'core',
        },
        {
          id: 'lic_cast',
          input_f: 60,
          sub_f: 0,
          actor: 'lichen',
          action_id: 'lichen_ult',
          target_pos: { x: 5, y: 0 },
          purpose: 'action',
          depends_on: [],
          tier: 'core',
        },
      ];
      const simLic = buildTimeline(dsLic, 'yakuzo_requiem6_sample');
      const resLic = analyzeBattleResources(simLic);
      expect(getResourceSnapshotAt(resLic, 0).units.lichen?.current).toBe(expectedInit);
      // 30F（empower 着弾後・自然経過後）でも誤加算されない
      expect(getResourceSnapshotAt(resLic, 30).units.lichen?.current).toBe(expectedInit);
      // 60F 必殺消費 60: Lv3 なら不足なし・残 0、Lv0-2 なら不発・非消費（expectedInit をそのまま維持）＆ UNIT_RESOURCE_INSUFFICIENT (info)
      expect(getResourceSnapshotAt(resLic, 60).units.lichen?.current).toBe(
        ecbLv === 3 ? 0 : expectedInit
      );
      const shortfalls = resLic.resourceShortfalls.filter(
        (s) => s.actor === 'lichen' && s.actionId === 'lichen_ult'
      );
      if (ecbLv === 3) {
        expect(shortfalls).toHaveLength(0);
      } else {
        expect(shortfalls).toHaveLength(1);
        expect(shortfalls[0]?.deficit).toBe(60 - expectedInit);
        const lintLic = lintTimeline(simLic, 'ja');
        expect(
          lintLic.some(
            (d) =>
              d.code === 'UNIT_RESOURCE_INSUFFICIENT' &&
              d.severity === 'info' &&
              d.commandId === 'lic_cast'
          )
        ).toBe(true);
      }
    }

    // 3. シーリン（書籍）: 開幕 2 層・1 枷上限 3・450F 回復（4 枷は 375F 回復）・必殺 1 消費
    const dsCelS1 = loadClonedSampleDataset();
    dsCelS1.rosters.yakuzo_requiem6_roster!.entries.find((e) => e.convict_id === 'celine')!.shackle = 1;
    dsCelS1.charts.yakuzo_requiem6_sample.commands = [
      {
        id: 'cel_ult_1',
        input_f: 30,
        sub_f: 0,
        actor: 'celine',
        action_id: 'celine_ult',
        target_unit: 'requiem',
        purpose: 'action',
        depends_on: [],
        tier: 'core',
      },
    ];
    const simCelS1 = buildTimeline(dsCelS1, 'yakuzo_requiem6_sample');
    const resCelS1 = analyzeBattleResources(simCelS1);
    expect(getResourceSnapshotAt(resCelS1, 0).units.celine?.current).toBe(2);
    expect(getResourceSnapshotAt(resCelS1, 30).units.celine?.current).toBe(1);
    expect(getResourceSnapshotAt(resCelS1, 449).units.celine?.current).toBe(1);
    expect(getResourceSnapshotAt(resCelS1, 450).units.celine?.current).toBe(2);
    expect(getResourceSnapshotAt(resCelS1, 900).units.celine?.current).toBe(3); // 1 枷上限 3
    expect(getResourceSnapshotAt(resCelS1, 1350).units.celine?.current).toBe(3);

    // 4 枷シーリン: 375F ごとに +1 層
    const dsCelS4 = structuredClone(dsCelS1);
    dsCelS4.rosters.yakuzo_requiem6_roster!.entries.find((e) => e.convict_id === 'celine')!.shackle = 4;
    const simCelS4 = buildTimeline(dsCelS4, 'yakuzo_requiem6_sample');
    const resCelS4 = analyzeBattleResources(simCelS4);
    expect(getResourceSnapshotAt(resCelS4, 374).units.celine?.current).toBe(1);
    expect(getResourceSnapshotAt(resCelS4, 375).units.celine?.current).toBe(2);
    expect(getResourceSnapshotAt(resCelS4, 750).units.celine?.current).toBe(3);

    // resolveActionCostResource の既定解決ルール確認
    expect(
      resolveActionCostResource(
        { category: 'ecb', cost_resource: undefined },
        { ult_resource: 'energy' }
      )
    ).toBe('none');
    expect(
      resolveActionCostResource(
        { category: 'ult', cost_resource: undefined },
        { ult_resource: 'inspiration' }
      )
    ).toBe('inspiration');
    expect(
      resolveActionCostResource(
        { category: 'ecb', cost_resource: 'energy' },
        { ult_resource: 'energy' }
      )
    ).toBe('energy');
  });

  it('data-drives opening_energy_gain crimebrands (hope, corridor_echo, custom) and never adds to non-standard energy units', () => {
    const ds = loadClonedSampleDataset();
    // カスタム開幕エネルギー刻印を動的登録（ハードコード撤去の証明）
    ds.crimebrands.custom_opening_12 = {
      id: 'custom_opening_12',
      name: { ja: 'カスタム開幕+12', en: 'Custom Opening +12' },
      rarity: 'S',
      set_size: 1,
      slots: [1],
      opening_energy_gain: 12,
      triggers: ['battle_init'],
      modifiers: [],
      listeners: [],
    };

    const roster = ds.rosters.yakuzo_requiem6_roster!;
    const fal = roster.entries.find((e) => e.convict_id === 'falulu')!;
    const req = roster.entries.find((e) => e.convict_id === 'requiem')!;
    const lic = roster.entries.find((e) => e.convict_id === 'lichen')!;
    const cel = roster.entries.find((e) => e.convict_id === 'celine')!;

    fal.shackle = 0; // max 24, init 0 -> hope(+5) + corridor_echo(+8) = 13
    fal.crimebrands = ['hope', 'corridor_echo'];
    req.shackle = 0; // max 20, init 0 -> custom_opening_12(+12) + corridor_echo(+8) = 20
    req.crimebrands = ['custom_opening_12', 'corridor_echo'];
    // 非標準エネルギー型（inspiration / mark）へ装備しても誤加算ゼロ
    lic.ecb_level = 0;
    lic.crimebrands = ['hope', 'corridor_echo'];
    cel.shackle = 0;
    cel.crimebrands = ['hope', 'corridor_echo'];

    ds.charts.yakuzo_requiem6_sample.commands = [];
    const sim = buildTimeline(ds, 'yakuzo_requiem6_sample');
    const res = analyzeBattleResources(sim);
    const snap0 = getResourceSnapshotAt(res, 0);

    expect(snap0.units.falulu?.current).toBe(13);
    expect(snap0.units.requiem?.current).toBe(20);
    expect(snap0.units.lichen?.current).toBe(0);
    expect(snap0.units.celine?.current).toBe(2); // 書籍初期2のまま不変
    expect(
      res.gainEvents.filter((e) => e.kind === 'opening_crimebrand' && e.targetUnitId === 'falulu')
    ).toHaveLength(2);
    expect(
      res.gainEvents.filter((e) => e.kind === 'opening_crimebrand' && e.targetUnitId === 'lichen')
    ).toHaveLength(0);
  });

  it('triggers Mist Under Clear Sky on team-shared Overlimit gain (non-generator bearer, multi-bearer independent CT/clamping, standard energy only, and continues while Chief EG is capped at 10/10)', () => {
    const ds = loadClonedSampleDataset();
    const roster = ds.rosters.yakuzo_requiem6_roster!;
    roster.chief_potestas = 'overlimit';
    // 開始時から局長 EG 満タン (10/10) にし、局長 EG 変換停止中でもチーム累計で継続発動することを同時検証
    const stageId = ds.charts.yakuzo_requiem6_sample.stage_id;
    ds.stages[stageId]!.initial_chief_energy = 10;

    // 霽川のみ限界突破値を獲得（6/s × 1.9x = 11.4/s = 0.76/F -> 264F で 200.64 到達、527F で 400.52 到達）
    const jicEntry = roster.entries.find((e) => e.convict_id === 'jichuan')!;
    const reqEntry = roster.entries.find((e) => e.convict_id === 'requiem')!;
    const falEntry = roster.entries.find((e) => e.convict_id === 'falulu')!;
    const licEntry = roster.entries.find((e) => e.convict_id === 'lichen')!;
    const celEntry = roster.entries.find((e) => e.convict_id === 'celine')!;

    jicEntry.shackle = 0;
    jicEntry.skills = [10, 10, 10, 10];
    jicEntry.crimebrands = []; // 深化 0.10 + P2 0.60 + 人道陣 0.20 = +0.90 (1.9x)

    // 限界突破値を一切生成しない通常エネルギー型 2 名（自前＋助戦想定）へ同時装備
    ds.convicts.requiem!.max_energy = 100;
    reqEntry.shackle = 0;
    reqEntry.crimebrands = ['mist_under_clear_sky'];

    // falulu は max_energy=23 とし、264F (自然回復 264/15×1.2=21.12 + 4 = 25.12 -> 23 クランプ) で装備者ごとの独立クランプも検証
    ds.convicts.falulu!.max_energy = 23;
    falEntry.shackle = 0;
    falEntry.owner_id = 'assist:friend';
    falEntry.crimebrands = ['mist_under_clear_sky'];

    // 非標準エネルギー型（inspiration / mark）へ装備しても発火・誤加算されないこと
    licEntry.ecb_level = 0;
    licEntry.crimebrands = ['mist_under_clear_sky'];
    celEntry.shackle = 0;
    celEntry.crimebrands = ['mist_under_clear_sky'];

    ds.charts.yakuzo_requiem6_sample.commands = [];
    const sim = buildTimeline(ds, 'yakuzo_requiem6_sample');
    const res = analyzeBattleResources(sim);

    // 局長 EG は 10/10 満タンのまま変換停止中（変換回数 0）でも、晴れ空の霧は 264F・527F で正常発動すること
    const snap263 = getResourceSnapshotAt(res, 263);
    const snap264 = getResourceSnapshotAt(res, 264);
    const snap527 = getResourceSnapshotAt(res, 527);
    expect(snap264.chiefEnergy).toBe(10);
    expect(snap264.chiefOverlimitPausedByCap).toBe(true);
    expect(snap264.chiefOverlimitConversions).toBe(0);
    expect(snap527.chiefOverlimitPausedByCap).toBe(true);
    expect(snap527.chiefOverlimitConversions).toBe(0);

    // 限界突破値 0/s の装備者 requiem へ、霽川が稼いだチーム累計 200 点毎に +4 回復が発動すること
    // （霽川【人道陣】基礎により味方全体の自然回復倍率は 1.2x）
    const mistEventsReq = res.gainEvents.filter(
      (e) => e.kind === 'overlimit_crimebrand' && e.targetUnitId === 'requiem'
    );
    expect(mistEventsReq.slice(0, 2).map((e) => e.abs_f)).toEqual([264, 527]);
    expect(mistEventsReq[0]?.crimebrandId).toBe('mist_under_clear_sky');
    expect(mistEventsReq[0]?.overlimitScope).toBe('team');
    expect(mistEventsReq[0]?.amount).toBe(4);
    expect(mistEventsReq[0]?.appliedAmount).toBe(4);
    expect(snap263.units.requiem?.overlimitGainedCumulative).toBe(0);
    expect(snap263.units.requiem?.current).toBeCloseTo((263 / 15) * 1.2, 3);
    expect(snap264.units.requiem?.current).toBeCloseTo((264 / 15) * 1.2 + 4, 3);
    expect(snap264.units.requiem?.overlimitCrimebrandTriggers[0]?.scope).toBe('team');
    expect(snap264.units.requiem?.overlimitCrimebrandTriggers[0]?.triggerCount).toBe(1);
    expect(snap527.units.requiem?.overlimitCrimebrandTriggers[0]?.triggerCount).toBe(2);
    expect(snap527.units.requiem?.current).toBeCloseTo((527 / 15) * 1.2 + 8, 3);

    // 同時装備者 falulu も独立して発動し、自身の上限 23 で正しくクランプされること
    const mistEventsFal = res.gainEvents.filter(
      (e) => e.kind === 'overlimit_crimebrand' && e.targetUnitId === 'falulu'
    );
    expect(mistEventsFal.slice(0, 2).map((e) => e.abs_f)).toEqual([264, 527]);
    expect(mistEventsFal[0]?.amount).toBe(4);
    expect(mistEventsFal[0]?.appliedAmount).toBeCloseTo(23 - (264 / 15) * 1.2, 3);
    expect(snap264.units.falulu?.current).toBe(23);
    expect(snap264.units.falulu?.overlimitCrimebrandTriggers[0]?.triggerCount).toBe(1);

    // 装備していない供給元（jichuan）および非標準 EG キャラ（lichen / celine）には誤発動しないこと
    expect(
      res.gainEvents.filter((e) => e.kind === 'overlimit_crimebrand' && e.targetUnitId === 'jichuan')
    ).toHaveLength(0);
    expect(
      res.gainEvents.filter((e) => e.kind === 'overlimit_crimebrand' && e.targetUnitId === 'lichen')
    ).toHaveLength(0);
    expect(
      res.gainEvents.filter((e) => e.kind === 'overlimit_crimebrand' && e.targetUnitId === 'celine')
    ).toHaveLength(0);
    expect(snap527.units.lichen?.current).toBe(0);
    expect(snap527.units.celine?.current).toBe(2);
  });

  it('enforces 75F CD suppression & re-trigger, independent per-bearer CDs, scope=self isolation, and potestas gating for overlimit_energy_trigger', () => {
    const ds = loadClonedSampleDataset();
    const roster = ds.rosters.yakuzo_requiem6_roster!;
    roster.chief_potestas = 'overlimit';
    // 初期局長 EG 3 -> 700点 (175F) で 10/10 満タン到達後も継続発火することを連続タイムラインで確認
    const stageId = ds.charts.yakuzo_requiem6_sample.stage_id;
    ds.stages[stageId]!.initial_chief_energy = 3;

    // 供給元 jichuan のみ 60点/秒 (= 4点/F, 50F で 200点到達、回能ボーナスなしに固定)
    ds.convicts.jichuan!.overlimit_gain_per_sec = 60;
    ds.convicts.jichuan!.energy_recovery_bonuses = [];
    ds.convicts.requiem!.max_energy = 100;
    ds.convicts.yao!.max_energy = 100;
    ds.convicts.jichuan!.max_energy = 100;

    // 独立 CT 検証用カスタム刻印（チーム累計・CT 30F）と個人限定検証用カスタム刻印（scope: 'self'）
    ds.crimebrands.custom_team_short_cd = {
      id: 'custom_team_short_cd',
      name: { ja: 'チーム短CT検証', en: 'Team Short CD Test' },
      rarity: 'S',
      set_size: 3,
      slots: [1, 2, 3],
      triggers: ['always'],
      overlimit_energy_trigger: {
        scope: 'team',
        threshold: 200,
        energy_gain: 4,
        cooldown_f: 30,
      },
      modifiers: [],
      listeners: [],
    };
    ds.crimebrands.custom_self_only = {
      id: 'custom_self_only',
      name: { ja: '個人限定検証', en: 'Self Only Test' },
      rarity: 'S',
      set_size: 3,
      slots: [1, 2, 3],
      triggers: ['always'],
      overlimit_energy_trigger: {
        scope: 'self',
        threshold: 200,
        energy_gain: 4,
        cooldown_f: 75,
      },
      modifiers: [],
      listeners: [],
    };

    const jicEntry = roster.entries.find((e) => e.convict_id === 'jichuan')!;
    const reqEntry = roster.entries.find((e) => e.convict_id === 'requiem')!;
    const yaoEntry = roster.entries.find((e) => e.convict_id === 'yao')!;
    const falEntry = roster.entries.find((e) => e.convict_id === 'falulu')!;

    jicEntry.shackle = 0;
    jicEntry.crimebrands = ['custom_self_only'];
    reqEntry.shackle = 0;
    reqEntry.crimebrands = ['mist_under_clear_sky']; // team, 200点, CT 75F
    yaoEntry.shackle = 0;
    yaoEntry.crimebrands = ['custom_team_short_cd']; // team, 200点, CT 30F
    falEntry.shackle = 0;
    falEntry.crimebrands = ['custom_self_only']; // self, 獲得 0/s -> 不発

    ds.charts.yakuzo_requiem6_sample.commands = [];
    const sim = buildTimeline(ds, 'yakuzo_requiem6_sample');
    const res = analyzeBattleResources(sim);

    // requiem (晴れ空の霧 CT 75F): 50F (1回目) -> 100F CT中抑制 -> 125F (2回目) -> 200F (局長EG満タン到達後 3回目) -> 275F (4回目)
    const mistEventsReq = res.gainEvents.filter(
      (e) => e.kind === 'overlimit_crimebrand' && e.targetUnitId === 'requiem'
    );
    expect(mistEventsReq.slice(0, 4).map((e) => e.abs_f)).toEqual([50, 125, 200, 275]);

    const snap49 = getResourceSnapshotAt(res, 49);
    const snap50 = getResourceSnapshotAt(res, 50);
    const snap100 = getResourceSnapshotAt(res, 100);
    const snap124 = getResourceSnapshotAt(res, 124);
    const snap125 = getResourceSnapshotAt(res, 125);
    const snap200 = getResourceSnapshotAt(res, 200);
    expect(snap49.units.requiem?.current).toBeCloseTo(49 / 15, 3);
    expect(snap50.units.requiem?.current).toBeCloseTo(50 / 15 + 4, 3);
    expect(snap50.units.requiem?.overlimitCrimebrandTriggers[0]?.triggerCount).toBe(1);
    expect(snap100.units.requiem?.overlimitCrimebrandTriggers[0]?.triggerCount).toBe(1);
    expect(snap100.units.requiem?.overlimitCrimebrandTriggers[0]?.remainingCooldownF).toBe(25);
    expect(snap124.units.requiem?.overlimitCrimebrandTriggers[0]?.triggerCount).toBe(1);
    expect(snap125.units.requiem?.overlimitCrimebrandTriggers[0]?.triggerCount).toBe(2);
    expect(snap125.units.requiem?.current).toBeCloseTo(125 / 15 + 8, 3);
    // 175F で局長 EG 10/10 満タン到達後、200F でも晴れ空の霧は 3 回目が継続発火していること
    expect(snap200.chiefEnergy).toBe(10);
    expect(snap200.chiefOverlimitPausedByCap).toBe(true);
    expect(snap200.units.requiem?.overlimitCrimebrandTriggers[0]?.triggerCount).toBe(3);

    // yao (team, CT 30F): 50F, 100F, 150F, 200F と requiem の CT 75F に干渉されず独立動作すること
    const yaoEvents = res.gainEvents.filter(
      (e) => e.kind === 'overlimit_crimebrand' && e.targetUnitId === 'yao'
    );
    expect(yaoEvents.slice(0, 4).map((e) => e.abs_f)).toEqual([50, 100, 150, 200]);
    expect(snap100.units.yao?.overlimitCrimebrandTriggers[0]?.triggerCount).toBe(2);
    expect(snap100.units.yao?.overlimitCrimebrandTriggers[0]?.remainingCooldownF).toBe(30);

    // scope: 'self' は個人獲得分のみカウント（jichuan は発火、0/s の falulu は不発）
    const jicSelfEvents = res.gainEvents.filter(
      (e) => e.kind === 'overlimit_crimebrand' && e.targetUnitId === 'jichuan'
    );
    expect(jicSelfEvents.slice(0, 3).map((e) => e.abs_f)).toEqual([50, 125, 200]);
    expect(jicSelfEvents[0]?.overlimitScope).toBe('self');
    expect(
      res.gainEvents.filter((e) => e.kind === 'overlimit_crimebrand' && e.targetUnitId === 'falulu')
    ).toHaveLength(0);

    // overlimit 以外の権能装備時は不発であること
    const dsEmp = structuredClone(ds);
    dsEmp.rosters.yakuzo_requiem6_roster!.chief_potestas = 'empower';
    const simEmp = buildTimeline(dsEmp, 'yakuzo_requiem6_sample');
    const resEmp = analyzeBattleResources(simEmp);
    expect(resEmp.gainEvents.filter((e) => e.kind === 'overlimit_crimebrand')).toHaveLength(0);
  });

  it('computes Jichuan ECB [Activated Human Seal] refund (ECB Lv1-3 × total regen bonus, standard & chief EG, once per activation, S4 cross-array, and retroactive window ±6F/7F boundary)', () => {
    // 1. 専属 Lv1/2/3 (50/75/100%) × 霽川自身の回能速度アップ合計（深化+10%, 2枷+10%, P2人印+60%, 人道陣+20%, P1活性化+20%, 刻印slot+10%, 刻印set+5% = +135%）
    for (const [ecbLv, expectedScale] of [
      [1, 0.5],
      [2, 0.75],
      [3, 1.0],
    ] as const) {
      const ds = loadClonedSampleDataset();
      ds.crimebrands.custom_regen_set = {
        id: 'custom_regen_set',
        name: { ja: 'カスタム回能+5%', en: 'Custom Regen +5%' },
        rarity: 'S',
        set_size: 1,
        slots: [2],
        energy_recovery_rate_bonus: 0.05,
        triggers: ['always'],
        modifiers: [],
        listeners: [],
      };
      // クランプ前の理論返還量を検証するため一時的に max_energy を 50 に引き上げ
      ds.convicts.requiem!.max_energy = 50;
      const roster = ds.rosters.yakuzo_requiem6_roster!;
      const jic = roster.entries.find((e) => e.convict_id === 'jichuan')!;
      const req = roster.entries.find((e) => e.convict_id === 'requiem')!;
      jic.shackle = 2; // 深化 0.10 + 2枷 0.10 + P2 0.60 + 人道陣 0.20 + P1活性化 0.20 + 刻印 0.10 + 0.05 = 1.35
      jic.ecb_level = ecbLv;
      jic.skills = [10, 10, 10, 10];
      jic.crimebrands = ['flame_of_reborn_summon', 'custom_regen_set'];
      req.shackle = 4; // 開幕 +18 -> 30F 時点で十分満タン消費可能
      req.crimebrands = ['hope']; // +5 => 23

      ds.charts.yakuzo_requiem6_sample.commands = [
        {
          id: 'jic_human',
          input_f: 300,
          sub_f: 0,
          actor: 'jichuan',
          action_id: 'jichuan_ult_human',
          purpose: 'action',
          depends_on: [],
          tier: 'core',
        },
        {
          id: 'req_u1',
          input_f: 310,
          sub_f: 0,
          actor: 'requiem',
          action_id: 'req_ult4',
          target_pos: { x: 5, y: 2 },
          purpose: 'action',
          depends_on: [],
          tier: 'core',
        },
        // 同一活性化中の 2 回目必殺（1 回限定のため返還されないこと）
        {
          id: 'fal_u2',
          input_f: 325,
          sub_f: 0,
          actor: 'falulu',
          action_id: 'fal_ult',
          target_pos: { x: 5, y: 1 },
          purpose: 'action',
          depends_on: [],
          tier: 'core',
        },
      ];

      const sim = buildTimeline(ds, 'yakuzo_requiem6_sample');
      const res = analyzeBattleResources(sim);
      const refunds = res.gainEvents.filter((e) => e.kind === 'ult_energy_refund');
      expect(refunds).toHaveLength(1); // 1 回の活性化につき 1 回限定
      const ev = refunds[0]!;
      expect(ev.isRetroactive).toBe(false);
      expect(ev.retroactiveDelayF).toBe(0);
      expect(ev.targetUnitId).toBe('requiem');
      expect(ev.ultCost).toBe(20);
      expect(ev.bearerEnergyRecoveryRateBonus).toBeCloseTo(1.35, 4);
      expect(ev.ecbScale).toBe(expectedScale);
      const expectedRefund = 20 * 1.35 * expectedScale;
      expect(ev.amount).toBeCloseTo(expectedRefund, 3);
      expect(ev.appliedAmount).toBeCloseTo(expectedRefund, 3);
    }

    // 2. 通常 EG の上限クランプ（requiem 2チャージ上限 40）＋ 専属 Lv0 は不発 ＋ 4 枷他陣必殺（天道陣）同時活性化
    {
      const ds = loadClonedSampleDataset();
      const roster = ds.rosters.yakuzo_requiem6_roster!;
      const jic = roster.entries.find((e) => e.convict_id === 'jichuan')!;
      const req = roster.entries.find((e) => e.convict_id === 'requiem')!;
      jic.shackle = 4; // 4枷: 天道陣必殺でも人道陣同時活性化
      jic.ecb_level = 3; // 100%, bonus = 0.10+0.10+0.60+0.20+0.20 = 1.20 -> raw = 20 * 1.20 = 24
      jic.crimebrands = [];
      req.shackle = 4; // 開幕 18 -> 300F (20s) 時点で 2チャージ上限 40 満タン -> 20消費で残 20 -> 返還 24 が 40 へクランプ (+20)
      req.crimebrands = [];
      ds.charts.yakuzo_requiem6_sample.commands = [
        {
          id: 'jic_heaven_s4',
          input_f: 290,
          sub_f: 0,
          actor: 'jichuan',
          action_id: 'jichuan_ult_heaven',
          purpose: 'action',
          depends_on: [],
          tier: 'core',
        },
        {
          id: 'req_u_clamp',
          input_f: 300,
          sub_f: 0,
          actor: 'requiem',
          action_id: 'req_ult4',
          target_pos: { x: 5, y: 2 },
          purpose: 'action',
          depends_on: [],
          tier: 'core',
        },
      ];
      const simS4 = buildTimeline(ds, 'yakuzo_requiem6_sample');
      const resS4 = analyzeBattleResources(simS4);
      const refundsS4 = resS4.gainEvents.filter((e) => e.kind === 'ult_energy_refund');
      expect(refundsS4).toHaveLength(1);
      expect(refundsS4[0]?.amount).toBeCloseTo(24, 3);
      expect(refundsS4[0]?.appliedAmount).toBeCloseTo(20, 3);
      expect(getResourceSnapshotAt(resS4, 300).units.requiem?.current).toBe(40);

      // 専属 Lv0 は不発
      const dsEcb0 = structuredClone(ds);
      dsEcb0.rosters.yakuzo_requiem6_roster!.entries.find((e) => e.convict_id === 'jichuan')!.ecb_level = 0;
      const resEcb0 = analyzeBattleResources(buildTimeline(dsEcb0, 'yakuzo_requiem6_sample'));
      expect(resEcb0.gainEvents.filter((e) => e.kind === 'ult_energy_refund')).toHaveLength(0);
    }

    // 3. 局長エネルギー（chief_energy）消費必殺の返還 ＆ 上限 10 クランプ
    {
      const ds = loadClonedSampleDataset();
      ds.rosters.yakuzo_requiem6_roster!.chief_potestas = 'overlimit';
      ds.stages.black_abyss_yakuzo!.initial_chief_energy = 10;
      ds.convicts.requiem!.actions.push({
        id: 'req_chief_ult',
        name: { ja: '局長EG必殺', en: 'Chief EG Ult' },
        category: 'ult',
        input_lock_f: 3,
        cancel_guard_f: 3,
        cancel_mode: 'after_lock',
        snapshot_mode: 'on_hit',
        speed_scaling: 'fixed',
        energy_cost: 4,
        cost_resource: 'chief_energy',
        reset_on_enter: true,
        events: [],
      });
      const jic = ds.rosters.yakuzo_requiem6_roster!.entries.find((e) => e.convict_id === 'jichuan')!;
      jic.shackle = 1; // 深化 0.10 + P2 0.60 + 人道陣 0.20 + P1活性化 0.20 = 1.10
      jic.ecb_level = 1; // 50% -> raw refund = 4 * 1.10 * 0.50 = 2.2 (10 - 4 + 2.2 = 8.2)
      jic.crimebrands = [];
      ds.charts.yakuzo_requiem6_sample.commands = [
        {
          id: 'jic_h',
          input_f: 300,
          sub_f: 0,
          actor: 'jichuan',
          action_id: 'jichuan_ult_human',
          purpose: 'action',
          depends_on: [],
          tier: 'core',
        },
        {
          id: 'req_chief_cast',
          input_f: 305,
          sub_f: 0,
          actor: 'requiem',
          action_id: 'req_chief_ult',
          purpose: 'action',
          depends_on: [],
          tier: 'core',
        },
      ];
      const resLv1 = analyzeBattleResources(buildTimeline(ds, 'yakuzo_requiem6_sample'));
      const refLv1 = resLv1.gainEvents.find((e) => e.kind === 'ult_energy_refund');
      expect(refLv1?.resource).toBe('chief_energy');
      expect(refLv1?.targetUnitId).toBe('chief');
      expect(refLv1?.amount).toBeCloseTo(2.2, 3);
      expect(getResourceSnapshotAt(resLv1, 305).chiefEnergy).toBeCloseTo(8.2, 3);

      // Lv3 (100%): raw = 4.4 -> 6 + 4.4 = 10.4 -> 上限 10 クランプ
      const dsLv3 = structuredClone(ds);
      dsLv3.rosters.yakuzo_requiem6_roster!.entries.find((e) => e.convict_id === 'jichuan')!.ecb_level = 3;
      const resLv3 = analyzeBattleResources(buildTimeline(dsLv3, 'yakuzo_requiem6_sample'));
      const refLv3 = resLv3.gainEvents.find((e) => e.kind === 'ult_energy_refund');
      expect(refLv3?.amount).toBeCloseTo(4.4, 3);
      expect(refLv3?.appliedAmount).toBeCloseTo(4.0, 3);
      expect(getResourceSnapshotAt(resLv3, 305).chiefEnergy).toBe(10);
    }

    // 4. 後出し返還（Retroactive Window）の厳密境界検証: 同一F (0F) / +6F 成立 vs +7F 不成立 ＋ 返還後連続必殺で不足誤爆ゼロ
    const runRetroCase = (jichuanF: number, jichuanSubF: number, addFollowUpReqUlt = false) => {
      const ds = loadClonedSampleDataset();
      const roster = ds.rosters.yakuzo_requiem6_roster!;
      const jic = roster.entries.find((e) => e.convict_id === 'jichuan')!;
      const req = roster.entries.find((e) => e.convict_id === 'requiem')!;
      jic.shackle = 1; // bonus = 1.10, Lv3 -> refund = 22 -> clamp 20 (300F 時点で 36/36 EG 満タン)
      jic.ecb_level = 3;
      jic.crimebrands = [];
      req.shackle = 0; // 開幕 0 -> 300F 時点で 24 EG (1チャージ分のみ保有: 返還なしだと2発目が確実に不足する)
      req.crimebrands = [];
      ds.charts.yakuzo_requiem6_sample.commands = [
        {
          id: 'req_first',
          input_f: 300,
          sub_f: 0,
          actor: 'requiem',
          action_id: 'req_ult4',
          target_pos: { x: 5, y: 2 },
          purpose: 'action',
          depends_on: [],
          tier: 'core',
        },
        {
          id: 'jic_late',
          input_f: jichuanF,
          sub_f: jichuanSubF,
          actor: 'jichuan',
          action_id: 'jichuan_ult_human',
          purpose: 'action',
          depends_on: [],
          tier: 'core',
        },
        ...(addFollowUpReqUlt
          ? [
              {
                id: 'req_second',
                input_f: jichuanF + 1,
                sub_f: 0,
                actor: 'requiem',
                action_id: 'req_ult4',
                target_pos: { x: 5, y: 2 },
                purpose: 'action' as const,
                depends_on: [],
                tier: 'core' as const,
              },
            ]
          : []),
      ];
      const sim = buildTimeline(ds, 'yakuzo_requiem6_sample');
      return { sim, res: analyzeBattleResources(sim), lint: lintTimeline(sim, 'ja') };
    };

    // 同一実フレーム (300F, sub_f: 0 -> sub_f: 1): 後出し成立 (delay = 0)
    const sameFrame = runRetroCase(300, 1);
    const sameRef = sameFrame.res.gainEvents.filter((e) => e.kind === 'ult_energy_refund');
    expect(sameRef).toHaveLength(1);
    expect(sameRef[0]?.isRetroactive).toBe(true);
    expect(sameRef[0]?.retroactiveDelayF).toBe(0);

    // +6F (300F -> 306F): 猶予ウィンドウ上限ちょうどで後出し成立 ＋ 307F 連続必殺で不足リント誤爆ゼロ
    const plus6 = runRetroCase(306, 0, true);
    const plus6Ref = plus6.res.gainEvents.filter((e) => e.kind === 'ult_energy_refund');
    expect(plus6Ref).toHaveLength(1);
    expect(plus6Ref[0]?.isRetroactive).toBe(true);
    expect(plus6Ref[0]?.retroactiveDelayF).toBe(6);
    expect(plus6Ref[0]?.abs_f).toBe(306);
    expect(
      plus6.lint.some(
        (d) => d.code === 'UNIT_RESOURCE_INSUFFICIENT' && d.commandId === 'req_second'
      )
    ).toBe(false);

    // +7F (300F -> 307F): 猶予超過で後出し不成立（308F の req_second は不足で不発となり返還も発火しない）
    const plus7 = runRetroCase(307, 0, true);
    const plus7Retro = plus7.res.gainEvents.filter(
      (e) => e.kind === 'ult_energy_refund' && e.isRetroactive
    );
    expect(plus7Retro).toHaveLength(0);
    expect(
      plus7.lint.some(
        (d) => d.code === 'UNIT_RESOURCE_INSUFFICIENT' && d.commandId === 'req_second'
      )
    ).toBe(true);
  });
});
