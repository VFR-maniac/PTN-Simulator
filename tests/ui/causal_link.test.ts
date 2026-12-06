// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { describe, expect, it } from 'vitest';
import {
  buildBreakdownCausalTimeline,
  buildDamageLedger,
  buildTimeline,
  getStateAt,
} from '../../src/engine/index.ts';
import type { ChartFile, RosterEntry, Stage } from '../../src/schema/index.ts';
import {
  buildCommandCausalIndex,
  buildLogRows,
  buildTimelineLanes,
  formatCompactCausalTime,
  getBoardActorActivitiesAt,
  listSameFrameDamageHits,
  resolveBreakdownMaxPriority,
  resolveSameFrameDamageHitSelection,
} from '../../src/ui/view_helpers.ts';
import { loadClonedSampleDataset } from '../engine/fixtures.ts';

describe('Causal link index and board cast/hit separation (src/ui/view_helpers.ts)', () => {
  it('indexes repeated skills (#1/#2) and multi-hit branching accurately on yakuzo_sample', () => {
    const dataset = loadClonedSampleDataset();
    const sim = buildTimeline(dataset, 'yakuzo_sample', 'ja', { skipResourceFizzle: true });
    const ledger = buildDamageLedger(sim, dataset.rules, dataset);
    const index = buildCommandCausalIndex(sim, ledger);

    // レクイエム req_ult4 の 2 発を時系列順で #1 (72F -> 96F, +24F) / #2 (77F -> 101F, +24F) に採番・紐付け
    const req1 = index.byCommandId.get('cmd_3');
    const req2 = index.byCommandId.get('cmd_5');
    expect(req1).toBeDefined();
    expect(req2).toBeDefined();

    expect(req1?.actorId).toBe('requiem');
    expect(req1?.actionId).toBe('req_ult4');
    expect(req1?.castAbsF).toBe(72);
    expect(req1?.occurrenceIndex).toBe(1);
    expect(req1?.totalOccurrences).toBe(2);
    expect(req1?.instanceLabel).toBe('#1');
    expect(req1?.hasDelayedHit).toBe(true);
    expect(req1?.hits).toHaveLength(1);
    expect(req1?.hits[0]?.hitAbsF).toBe(96);
    expect(req1?.hits[0]?.delayF).toBe(24);
    expect(req1?.hits[0]?.seq).toBe(1);
    expect(req1?.hits[0]?.hasDamage).toBe(true);
    expect(req1?.hits[0]?.representativeMultiplier).toBeCloseTo(29.36, 2);

    expect(req2?.actorId).toBe('requiem');
    expect(req2?.actionId).toBe('req_ult4');
    expect(req2?.castAbsF).toBe(77);
    expect(req2?.occurrenceIndex).toBe(2);
    expect(req2?.totalOccurrences).toBe(2);
    expect(req2?.instanceLabel).toBe('#2');
    expect(req2?.hasDelayedHit).toBe(true);
    expect(req2?.hits).toHaveLength(1);
    expect(req2?.hits[0]?.hitAbsF).toBe(101);
    expect(req2?.hits[0]?.delayF).toBe(24);
    expect(req2?.hits[0]?.seq).toBe(1);
    expect(req2?.hits[0]?.hasDamage).toBe(true);
    expect(req2?.hits[0]?.representativeMultiplier).toBeCloseTo(29.36, 2);

    // ファルル fal_ecb（単発コマンド）は instanceLabel を省略し、87F -> [92F (+5F, seq1), 94F (+7F, seq2)] へ分岐
    const falEcb = index.byCommandId.get('cmd_2');
    expect(falEcb).toBeDefined();
    expect(falEcb?.actorId).toBe('falulu');
    expect(falEcb?.actionId).toBe('fal_ecb');
    expect(falEcb?.castAbsF).toBe(87);
    expect(falEcb?.occurrenceIndex).toBe(1);
    expect(falEcb?.totalOccurrences).toBe(1);
    expect(falEcb?.instanceLabel).toBe('');
    expect(falEcb?.hits).toHaveLength(2);
    expect(falEcb?.hits[0]?.hitAbsF).toBe(92);
    expect(falEcb?.hits[0]?.delayF).toBe(5);
    expect(falEcb?.hits[0]?.seq).toBe(1);
    expect(falEcb?.hits[0]?.representativeMultiplier).toBeCloseTo(31.25, 2);
    expect(falEcb?.hits[1]?.hitAbsF).toBe(94);
    expect(falEcb?.hits[1]?.delayF).toBe(7);
    expect(falEcb?.hits[1]?.seq).toBe(2);
    expect(falEcb?.hits[1]?.representativeMultiplier).toBeCloseTo(47.01, 2);

    // 空切替 (cmd_4) は着弾なし・単発
    const reqSwitch = index.byCommandId.get('cmd_4');
    expect(reqSwitch?.instanceLabel).toBe('');
    expect(reqSwitch?.hits).toHaveLength(0);
    expect(reqSwitch?.hasDelayedHit).toBe(false);
  });

  it('separates board actor casting vs delayed hit states cleanly across frames and edge cases', () => {
    const dataset = loadClonedSampleDataset();
    const sim = buildTimeline(dataset, 'yakuzo_sample', 'ja', { skipResourceFizzle: true });
    const ledger = buildDamageLedger(sim, dataset.rules, dataset);
    const index = buildCommandCausalIndex(sim, ledger);

    // 77F: レクイエム 2 発目発動フレーム -> casting のみ（遅延着弾ではない）
    const snap77 = getStateAt(sim, 77, 0);
    const act77 = getBoardActorActivitiesAt(snap77, index);
    expect(act77.requiem?.mode).toBe('casting');
    expect(act77.requiem?.casts).toHaveLength(1);
    expect(act77.requiem?.casts[0]?.commandId).toBe('cmd_5');
    expect(act77.requiem?.casts[0]?.instanceLabel).toBe('#2');
    expect(act77.requiem?.delayedHits).toHaveLength(0);
    expect(act77.falulu?.mode).toBe('idle');

    // 101F: レクイエム 2 発目の遅延着弾フレーム -> resolving_hit (delayF=24)、新規発動扱いしないこと
    const snap101 = getStateAt(sim, 101, 0);
    const act101 = getBoardActorActivitiesAt(snap101, index);
    expect(act101.requiem?.mode).toBe('resolving_hit');
    expect(act101.requiem?.casts).toHaveLength(0);
    expect(act101.requiem?.delayedHits).toHaveLength(1);
    expect(act101.requiem?.delayedHits[0]?.commandId).toBe('cmd_5');
    expect(act101.requiem?.delayedHits[0]?.castAbsF).toBe(77);
    expect(act101.requiem?.delayedHits[0]?.delayF).toBe(24);
    expect(act101.requiem?.delayedHits[0]?.instanceLabel).toBe('#2');

    // 92F: ファルル専属 1 爆目着弾フレーム -> resolving_hit (delayF=5)
    const snap92 = getStateAt(sim, 92, 0);
    const act92 = getBoardActorActivitiesAt(snap92, index);
    expect(act92.falulu?.mode).toBe('resolving_hit');
    expect(act92.falulu?.casts).toHaveLength(0);
    expect(act92.falulu?.delayedHits[0]?.castAbsF).toBe(87);
    expect(act92.falulu?.delayedHits[0]?.delayF).toBe(5);
    expect(act92.falulu?.delayedHits[0]?.seq).toBe(1);

    // 重複エッジケース: 101F（cmd_5 の +24F 遅延着弾 F）に別コマンドを同時入力した場合 -> mode='both'
    const overlapDataset = loadClonedSampleDataset();
    overlapDataset.charts.yakuzo_sample.commands.push({
      id: 'cmd_overlap_switch',
      input_f: 101,
      sub_f: 0,
      actor: 'requiem',
      action_id: 'req_switch',
      purpose: 'action',
      depends_on: [],
      tier: 'core',
    });
    const overlapSim = buildTimeline(overlapDataset, 'yakuzo_sample', 'ja', { skipResourceFizzle: true });
    const overlapIndex = buildCommandCausalIndex(overlapSim);
    const overlapAct101 = getBoardActorActivitiesAt(getStateAt(overlapSim, 101, 0), overlapIndex);
    expect(overlapAct101.requiem?.mode).toBe('both');
    expect(overlapAct101.requiem?.casts[0]?.commandId).toBe('cmd_overlap_switch');
    expect(overlapAct101.requiem?.delayedHits[0]?.commandId).toBe('cmd_5');
    expect(overlapAct101.requiem?.delayedHits[0]?.delayF).toBe(24);

    // 即時着弾エッジケース (delayF === 0): resolving_hit にせず casting + hasInstantHit=true 扱い
    const instantDataset = loadClonedSampleDataset();
    const reqUlt1 = instantDataset.convicts.requiem?.actions.find((a) => a.id === 'req_ult1');
    if (reqUlt1 && reqUlt1.events[0]) {
      reqUlt1.events[0].timing = { mode: 'fixed', offset_f: 0 };
    }
    instantDataset.charts.yakuzo_sample.commands.push({
      id: 'cmd_instant_ult1',
      input_f: 45,
      sub_f: 0,
      actor: 'requiem',
      action_id: 'req_ult1',
      purpose: 'action',
      target_pos: { x: 6, y: 1 },
      depends_on: [],
      tier: 'core',
    });
    const instantSim = buildTimeline(instantDataset, 'yakuzo_sample', 'ja', { skipResourceFizzle: true });
    const instantIndex = buildCommandCausalIndex(instantSim);
    const instantAct45 = getBoardActorActivitiesAt(getStateAt(instantSim, 45, 0), instantIndex);
    expect(instantAct45.requiem?.mode).toBe('casting');
    expect(instantAct45.requiem?.casts[0]?.hasInstantHit).toBe(true);
    expect(instantAct45.requiem?.delayedHits).toHaveLength(0);
  });

  it('enriches timeline pins, log rows, and compact causal time formatting consistently', () => {
    const dataset = loadClonedSampleDataset();
    const sim = buildTimeline(dataset, 'yakuzo_sample', 'ja', { skipResourceFizzle: true });
    const ledger = buildDamageLedger(sim, dataset.rules, dataset);
    const index = buildCommandCausalIndex(sim, ledger);

    // 77F = 残 02:24.87, 101F = 残 02:23.27
    expect(formatCompactCausalTime(77, 0, sim.timeLimitF, sim.fps, 'remaining')).toBe('02:24.87');
    expect(formatCompactCausalTime(101, 0, sim.timeLimitF, sim.fps, 'remaining')).toBe('02:23.27');
    expect(formatCompactCausalTime(77, 0, sim.timeLimitF, sim.fps, 'frame')).toBe('77F');

    const lanes = buildTimelineLanes(sim, sim.timeLimitF, ledger, index);
    const reqLane = lanes.find((l) => l.unitId === 'requiem');
    expect(reqLane).toBeDefined();

    const cast1Pin = reqLane?.pins.find((p) => p.kind === 'command' && p.commandId === 'cmd_3');
    const cast2Pin = reqLane?.pins.find((p) => p.kind === 'command' && p.commandId === 'cmd_5');
    const hit1Pin = reqLane?.pins.find((p) => p.kind === 'hit_dmg' && p.commandId === 'cmd_3');
    const hit2Pin = reqLane?.pins.find((p) => p.kind === 'hit_dmg' && p.commandId === 'cmd_5');

    expect(cast1Pin?.shortLabel).toBe('必殺4 #1');
    expect(cast2Pin?.shortLabel).toBe('必殺4 #2');
    expect(hit1Pin?.shortLabel).toBe('×29.4 #1');
    expect(hit2Pin?.shortLabel).toBe('×29.4 #2');
    expect(hit2Pin?.delayF).toBe(24);
    expect(hit2Pin?.castAbsF).toBe(77);

    // DMGサマリレーンにも commandId / commandIds が紐付いていること
    const summaryLane = lanes[0];
    const sum101 = summaryLane?.pins.find((p) => p.abs_f === 101);
    expect(sum101?.commandId).toBe('cmd_5');
    expect(sum101?.commandIds).toContain('cmd_5');

    // ログ行にも発動元時刻・遅延・通し番号・hitKey が付与されていること
    const rows = buildLogRows(sim, ledger, index);
    const dmg101 = rows.find((r) => r.isDamageHit && r.commandId === 'cmd_5');
    expect(dmg101?.instanceLabel).toBe('#2');
    expect(dmg101?.castAbsF).toBe(77);
    expect(dmg101?.delayF).toBe(24);
    expect(dmg101?.hitKey).toBeTruthy();
    expect(hit2Pin?.hitKey).toBe(dmg101?.hitKey);
  });
});

describe('Same-frame simultaneous damage hit switching and causal graph sync', () => {
  function buildMargaretBiancaChainFixture() {
    const ds = loadClonedSampleDataset();
    const stageId = 'test_same_frame_chain_stage';
    const rosterId = 'test_same_frame_chain_roster';
    const chartId = 'test_same_frame_chain_chart';

    const stage: Stage = {
      id: stageId,
      name: { ja: '同時着弾検証盤面', en: 'Same-Frame Chain Stage' },
      grid: {
        cols: 8,
        rows: 5,
        chief_pos: { x: 0, y: 2 },
        spawn_tiles: [{ x: 7, y: 2 }],
        blocked_tiles: [],
        ally_blocked_tiles: [],
      },
      time_limit_f: 900,
      chief_enabled: true,
      stage_modifiers: [],
      enemies: [
        {
          instance_id: 'boss_main',
          name: { ja: 'メインボス', en: 'Main Boss' },
          classification: 'boss',
          size: '1x1',
          allow_ally_overlap: false,
          stat_grades: {},
          stats: { hp: 200000, def: 200, mdf: 200 },
          spawn: { pos: { x: 4, y: 2 }, appear_f: 0, targetable_f: 0 },
          core_spec: {
            has_core: true,
            initial_state: 'exposed',
            initial_cores: 2,
            break_duration_f: 150,
            expose_events: [],
          },
          path: [],
        },
        {
          instance_id: 'far_elite',
          name: { ja: '遠隔エリート', en: 'Far Elite' },
          classification: 'elite',
          size: '1x1',
          allow_ally_overlap: false,
          stat_grades: {},
          stats: { hp: 50000, def: 150, mdf: 150 },
          spawn: { pos: { x: 7, y: 0 }, appear_f: 0, targetable_f: 0 },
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

    const entries: RosterEntry[] = [
      {
        convict_id: 'margaret',
        level: 90,
        shackle: 5,
        compliance_pct: 100,
        ecb_level: 1,
        skills: [10, 10, 10, 10],
        reconstructions: [],
        crimebrands: [],
      },
      {
        convict_id: 'bianca',
        level: 90,
        shackle: 4,
        compliance_pct: 100,
        ecb_level: 3,
        skills: [10, 10, 10, 10],
        reconstructions: [],
        crimebrands: [],
      },
      {
        convict_id: 'owo',
        level: 90,
        shackle: 5,
        compliance_pct: 100,
        ecb_level: 3,
        skills: [10, 10, 10, 10],
        reconstructions: [],
        crimebrands: [],
      },
    ];

    const chart: ChartFile = {
      id: chartId,
      name: { ja: '同F連鎖検証チャート', en: 'Same-Frame Chain Chart' },
      stage_id: stageId,
      roster_id: rosterId,
      duration_f: 450,
      initial_positions: {
        margaret: { x: 2, y: 2 },
        bianca: { x: 3, y: 2 },
        owo: { x: 2, y: 1 },
      },
      commands: [
        // 60F: ガオ必殺（味方へクリ率バフ＋範囲バフ）
        {
          id: 'cmd_owo_ult',
          input_f: 60,
          sub_f: 0,
          actor: 'owo',
          action_id: 'owo_ult',
          purpose: 'action',
          target_pos: { x: 3, y: 2 },
          depends_on: [],
          tier: 'core',
        },
        // 150F: マルガリータ必殺『最後通牒』(+5F=155F 彫像召喚＋破綻付与＋初回護衛行動)
        {
          id: 'cmd_marg_ult',
          input_f: 150,
          sub_f: 0,
          actor: 'margaret',
          action_id: 'margaret_ult',
          purpose: 'action',
          target_pos: { x: 4, y: 2 },
          depends_on: [],
          tier: 'core',
        },
        // 160F: ビアンカ必殺『焦点』 -> 周期的に破綻消去→マルガリータ【護衛行動】→ビアンカ【特殊フォーカス】が同F連鎖
        {
          id: 'cmd_bianca_ult',
          input_f: 160,
          sub_f: 0,
          actor: 'bianca',
          action_id: 'bianca_ult',
          purpose: 'action',
          depends_on: ['cmd_marg_ult'],
          tier: 'core',
        },
      ],
      enemy_defeats: {},
      enemy_defeat_killers: {},
      wave_clears: {},
      selected_buffs: [],
      selected_modules: [],
      lint_config: {
        min_global_input_gap_f: 1,
      },
    };

    ds.stages[stageId] = stage;
    ds.rosters[rosterId] = {
      id: rosterId,
      name: { ja: '同F連鎖検証編成', en: 'Same-Frame Chain Roster' },
      entries,
    };
    ds.charts[chartId] = chart;

    const sim = buildTimeline(ds, chartId, 'ja', { skipResourceFizzle: true });
    const ledger = buildDamageLedger(sim, ds.rules, ds, 'ja');
    const causalIndex = buildCommandCausalIndex(sim, ledger, 'ja');
    return { ds, sim, ledger, causalIndex };
  }

  it('lists all simultaneous hits on a Margaret -> Bianca chain frame and switches breakdown & causal graph cleanly', () => {
    const { ds, sim, ledger, causalIndex } = buildMargaretBiancaChainFixture();

    // マルガリータとビアンカの両方が同一フレームでダメージヒットを出しているフレームを特定
    const framesByAbsF = new Map<number, Set<string>>();
    for (const h of ledger.hits) {
      const set = framesByAbsF.get(h.absF) ?? new Set<string>();
      set.add(h.casterId);
      framesByAbsF.set(h.absF, set);
    }
    const chainFrame = Array.from(framesByAbsF.entries()).find(
      ([, casters]) => casters.has('margaret') && casters.has('bianca')
    )?.[0];
    expect(chainFrame).toBeDefined();

    const sameFrameHits = listSameFrameDamageHits(sim, ledger, chainFrame!, causalIndex, 'ja');
    expect(sameFrameHits.length).toBeGreaterThanOrEqual(2);

    // 決定論的ソート順 (subF, priority, seqOrder, hitId) の不変条件検証
    for (let i = 1; i < sameFrameHits.length; i += 1) {
      const prev = sameFrameHits[i - 1]!;
      const curr = sameFrameHits[i]!;
      const ordered =
        prev.subF < curr.subF ||
        (prev.subF === curr.subF &&
          (prev.priority < curr.priority ||
            (prev.priority === curr.priority &&
              (prev.seqOrder < curr.seqOrder ||
                (prev.seqOrder === curr.seqOrder &&
                  prev.hitId.localeCompare(curr.hitId) <= 0)))));
      expect(ordered).toBe(true);
    }

    const margHit = sameFrameHits.find(
      (h) => h.unitId === 'margaret' && h.targetEnemyId === 'boss_main'
    );
    const biancaHit = sameFrameHits.find(
      (h) => h.unitId === 'bianca' && h.targetEnemyId === 'boss_main'
    );
    expect(margHit).toBeDefined();
    expect(biancaHit).toBeDefined();
    expect(margHit!.hitKey).not.toBe(biancaHit!.hitKey);

    // 初期自動解決では切替ストリップが有効になり、複数敵/召喚物があれば hasMultipleTargets も真になる
    const initialSel = resolveSameFrameDamageHitSelection({
      hits: sameFrameHits,
      subF: 0,
      selectedHitKey: null,
      preferredEnemyId: 'boss_main',
    });
    expect(initialSel.shouldShowSwitcher).toBe(true);
    expect(initialSel.selectedHit).not.toBeNull();
    expect(initialSel.hasMultipleTargets).toBe(
      new Set(sameFrameHits.map((h) => h.targetEnemyId)).size > 1
    );

    // selectedHitKey をマルガリータ → ビアンカへ切り替えると、breakdown と causal_graph が別キャラへ即座に同期する
    const margSel = resolveSameFrameDamageHitSelection({
      hits: sameFrameHits,
      subF: 0,
      selectedHitKey: margHit!.hitKey,
      preferredEnemyId: 'boss_main',
    });
    const biancaSel = resolveSameFrameDamageHitSelection({
      hits: sameFrameHits,
      subF: 0,
      selectedHitKey: biancaHit!.hitKey,
      preferredEnemyId: 'boss_main',
    });
    expect(margSel.selectedHit?.unitId).toBe('margaret');
    expect(biancaSel.selectedHit?.unitId).toBe('bianca');
    expect(margSel.selectedHit?.record.breakdown.casterId).toBe('margaret');
    expect(biancaSel.selectedHit?.record.breakdown.casterId).toBe('bianca');

    // 連鎖追撃ヒット固有の priority が自動評価時点として反映されること（pri<=20 固定落ちの防止）
    const biancaEvalMoment = resolveBreakdownMaxPriority(
      'auto',
      true,
      'ja',
      biancaSel.selectedHit!.priority
    );
    expect(biancaEvalMoment.maxPriority).toBe(biancaSel.selectedHit!.priority);

    const margCausal = buildBreakdownCausalTimeline(
      sim,
      ds.rules,
      ds,
      margSel.selectedHit!.record.breakdown,
      {
        eventId: margSel.selectedHit!.eventId,
        commandId: margSel.selectedHit!.commandId,
        seq: margSel.selectedHit!.seq,
        evalMaxPriority: margSel.selectedHit!.priority,
        locale: 'ja',
      }
    );
    const biancaCausal = buildBreakdownCausalTimeline(
      sim,
      ds.rules,
      ds,
      biancaSel.selectedHit!.record.breakdown,
      {
        eventId: biancaSel.selectedHit!.eventId,
        commandId: biancaSel.selectedHit!.commandId,
        seq: biancaSel.selectedHit!.seq,
        evalMaxPriority: biancaSel.selectedHit!.priority,
        locale: 'ja',
      }
    );

    expect(margCausal.primaryAttack.casterId).toBe('margaret');
    expect(margCausal.primaryAttack.actionId).toBe(margHit!.actionId);
    expect(biancaCausal.primaryAttack.casterId).toBe('bianca');
    expect(biancaCausal.primaryAttack.actionId).toBe(biancaHit!.actionId);
    // ビアンカの連鎖ヒット側では起点バフ／デバフ（マルガリータ由来デバフまたはガオ由来バフ等）が動的依存として追跡できること
    const biancaDepSources = new Set(biancaCausal.activeDependencies.map((d) => d.sourceUnitId));
    expect(biancaDepSources.has('margaret') || biancaDepSources.has('owo')).toBe(true);
  });

  it('falls back cleanly across frame transitions, respects preferredUnitId/preferredEnemyId, and stays clean on 0/1-hit frames', () => {
    const dataset = loadClonedSampleDataset();
    const sim = buildTimeline(dataset, 'yakuzo_sample', 'ja', { skipResourceFizzle: true });
    const ledger = buildDamageLedger(sim, dataset.rules, dataset, 'ja');
    const causalIndex = buildCommandCausalIndex(sim, ledger, 'ja');

    // 0 ヒットフレーム（0F）: 空・切替UI非表示・無効参照なし
    const hits0 = listSameFrameDamageHits(sim, ledger, 0, causalIndex, 'ja');
    expect(hits0).toHaveLength(0);
    const sel0 = resolveSameFrameDamageHitSelection({
      hits: hits0,
      subF: 0,
      selectedHitKey: 'stale_hit_key',
    });
    expect(sel0.shouldShowSwitcher).toBe(false);
    expect(sel0.selectedHit).toBeNull();
    expect(sel0.selectedHitKey).toBeNull();

    // 1 ヒットのみのフレームを特定: 余計な切替ストリップを出さず既存と同等の挙動
    const hitCountByFrame = new Map<number, number>();
    for (const h of ledger.hits) {
      hitCountByFrame.set(h.absF, (hitCountByFrame.get(h.absF) ?? 0) + 1);
    }
    const singleHitFrame = Array.from(hitCountByFrame.entries()).find(
      ([, count]) => count === 1
    )?.[0];
    expect(singleHitFrame).toBeDefined();

    const hitsSingle = listSameFrameDamageHits(sim, ledger, singleHitFrame!, causalIndex, 'ja');
    expect(hitsSingle).toHaveLength(1);
    const selSingle = resolveSameFrameDamageHitSelection({
      hits: hitsSingle,
      subF: hitsSingle[0]!.subF,
      selectedHitKey: 'non_existent_key_from_previous_frame',
    });
    expect(selSingle.shouldShowSwitcher).toBe(false);
    expect(selSingle.selectedHit?.hitKey).toBe(hitsSingle[0]!.hitKey);
    expect(selSingle.selectedHitKey).toBe(hitsSingle[0]!.hitKey);

    // 同一フレーム複数ヒット時に、無効な selectedHitKey から preferredUnitId / preferredEnemyId へ自然にフォールバックする
    const { sim: chainSim, ledger: chainLedger, causalIndex: chainIdx } =
      buildMargaretBiancaChainFixture();
    const multiFrames = Array.from(new Set(chainLedger.hits.map((h) => h.absF))).filter((f) => {
      const hs = listSameFrameDamageHits(chainSim, chainLedger, f, chainIdx, 'ja');
      return hs.some((h) => h.unitId === 'margaret') && hs.some((h) => h.unitId === 'bianca');
    });
    expect(multiFrames.length).toBeGreaterThanOrEqual(1);
    const f0 = multiFrames[0]!;
    const frameHits = listSameFrameDamageHits(chainSim, chainLedger, f0, chainIdx, 'ja');

    // 前のフレームの無効キー + preferredUnitId='bianca' -> ビアンカのヒットを優先選択
    const fallbackBianca = resolveSameFrameDamageHitSelection({
      hits: frameHits,
      subF: 0,
      selectedHitKey: 'previous_frame_hit_key',
      preferredEnemyId: 'boss_main',
      preferredUnitId: 'bianca',
    });
    expect(fallbackBianca.shouldShowSwitcher).toBe(true);
    expect(fallbackBianca.selectedHit?.unitId).toBe('bianca');
    expect(fallbackBianca.selectedHit?.targetEnemyId).toBe('boss_main');

    // 複数敵ターゲット切替: 別ターゲット（彫像または遠隔エリート）を preferredEnemyId に指定した場合
    const altTargetHit = frameHits.find((h) => h.targetEnemyId !== 'boss_main');
    if (altTargetHit) {
      const fallbackAltTarget = resolveSameFrameDamageHitSelection({
        hits: frameHits,
        subF: 0,
        selectedHitKey: null,
        preferredEnemyId: altTargetHit.targetEnemyId,
      });
      expect(fallbackAltTarget.selectedHit?.targetEnemyId).toBe(altTargetHit.targetEnemyId);
    }
  });
});
