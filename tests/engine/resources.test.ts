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
    // 1. overlimit 装備 + 霽川（1枷: 深化 +10% => 回復速度 1.1x => 6.6点/秒 = 0.44点/F）
    //    初期局長 EG = 3、上限 = 10（変換 7 回 = 700 点で満タン、約 1591F で到達）
    //    1800F に potestas_spend_eg: 5 を消費 -> 10 -> 5、さらに 2100F で 100 点以上再蓄積して EG 変換が再開
    const ds = loadClonedSampleDataset();
    ds.rosters.yakuzo_requiem6_roster!.chief_potestas = 'overlimit';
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

    // 0F: 初期 EG 3、ゲージ 0
    const snap0 = getResourceSnapshotAt(analysis, 0);
    expect(snap0.chiefEnergy).toBe(3);
    expect(snap0.chiefOverlimitGauge).toBe(0);

    // 228F: 228 * (6 * 1.1 / 15) = 100.32点 -> 初回 +1 変換成立で局長 EG = 4
    const snap227 = getResourceSnapshotAt(analysis, 227);
    const snap228 = getResourceSnapshotAt(analysis, 228);
    expect(snap227.chiefEnergy).toBe(3);
    expect(snap228.chiefEnergy).toBe(4);
    expect(snap228.perUnitOverlimitGained.jichuan).toBeCloseTo(228 * 0.44, 2);

    // 1700F: 上限 10 到達済み・満タン変換停止中（1750F でも 10 のまま増えない）
    const snap1700 = getResourceSnapshotAt(analysis, 1700);
    const snap1750 = getResourceSnapshotAt(analysis, 1750);
    expect(snap1700.chiefEnergy).toBe(10);
    expect(snap1700.chiefOverlimitPausedByCap).toBe(true);
    expect(snap1750.chiefEnergy).toBe(10);
    expect(snap1750.chiefOverlimitConversions).toBe(snap1700.chiefOverlimitConversions);
    // キャラ別累計は満タン中も追跡継続（将来の『晴れ空の霧』個人 200 点判定用）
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
      // 60F 必殺消費 60: Lv3 なら不足なし・残 0、Lv0-2 なら UNIT_RESOURCE_INSUFFICIENT (info)
      expect(getResourceSnapshotAt(resLic, 60).units.lichen?.current).toBe(0);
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
});
