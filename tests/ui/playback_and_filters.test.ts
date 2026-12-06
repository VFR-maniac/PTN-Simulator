// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { describe, expect, it } from 'vitest';
import { getBundledRawFiles } from '../../src/data/loader.ts';
import {
  buildDamageLedger,
  buildTimeline,
  evaluateDamageBreakdown,
  getStateAt,
} from '../../src/engine/index.ts';
import { translate } from '../../src/i18n/index.ts';
import { moveUnitOnBoard } from '../../src/ui/chart_editor.ts';
import { buildTransientInfoNotice } from '../../src/ui/transient_warning.ts';
import {
  buildSubFrameIndex,
  cycleTimeDisplayMode,
  evaluatePlayStartWithConflictGuard,
  extractEventTimePoints,
  formatClockDisplay,
  formatShortTime,
  jumpFrames,
  resetToStart,
  selectPrimarySameFrameConflict,
  snapToAdjacentDamageFrame,
  snapToAdjacentEvent,
  stepBackward,
  stepForward,
  stepPlaybackFrameWithConflictGuard,
  stepPlaybackSpeed,
} from '../../src/ui/playback.ts';
import {
  buildBattleLogExportFilename,
  buildBattleLogExportText,
} from '../../src/ui/log_export.ts';
import { APP_VERSION } from '../../src/ui/version.ts';
import {
  assignBuffBandSubRows,
  buildLogRows,
  buildPhaseFlowGroups,
  buildTimelineBuffGroupKey,
  buildTimelineLanes,
  clusterDamageSummaryPins,
  computeCausalMiniTimelineLayout,
  consolidateTimelineBuffBands,
  deriveConditionalCrimebrandBuffSpans,
  filterLogRows,
  filterTimelineBandsForResolution,
  formatLogFrameSubLabel,
  layoutTimelinePins,
  resolveBreakdownMaxPriority,
} from '../../src/ui/view_helpers.ts';
import type { TimelineBand } from '../../src/ui/types.ts';
import { applyUploadedYamlFiles, formatUploadErrorReport } from '../../src/ui/yaml_upload.ts';
import { loadClonedSampleDataset } from '../engine/fixtures.ts';

describe('Playback stepping, clamping, and event snapping (src/ui/playback.ts)', () => {
  it('steps through regular frames and sub_f time-stop frames with boundary clamping', () => {
    const subIndex = new Map<number, number[]>([[10, [0, 1, 2]]]);
    const maxFrame = 12;

    // 0F 下限クランプ
    expect(stepBackward({ abs_f: 0, sub_f: 0 }, subIndex)).toEqual({ abs_f: 0, sub_f: 0 });

    // 時停フレーム 10F で sub_f を 0 -> 1 -> 2 -> 11F.0 と踏む
    expect(stepForward({ abs_f: 9, sub_f: 0 }, maxFrame, subIndex)).toEqual({
      abs_f: 10,
      sub_f: 0,
    });
    expect(stepForward({ abs_f: 10, sub_f: 0 }, maxFrame, subIndex)).toEqual({
      abs_f: 10,
      sub_f: 1,
    });
    expect(stepForward({ abs_f: 10, sub_f: 1 }, maxFrame, subIndex)).toEqual({
      abs_f: 10,
      sub_f: 2,
    });
    expect(stepForward({ abs_f: 10, sub_f: 2 }, maxFrame, subIndex)).toEqual({
      abs_f: 11,
      sub_f: 0,
    });

    // 逆送り: 11F.0 -> 10F.2 -> 10F.1 -> 10F.0 -> 9F.0
    expect(stepBackward({ abs_f: 11, sub_f: 0 }, subIndex)).toEqual({ abs_f: 10, sub_f: 2 });
    expect(stepBackward({ abs_f: 10, sub_f: 2 }, subIndex)).toEqual({ abs_f: 10, sub_f: 1 });
    expect(stepBackward({ abs_f: 10, sub_f: 1 }, subIndex)).toEqual({ abs_f: 10, sub_f: 0 });
    expect(stepBackward({ abs_f: 10, sub_f: 0 }, subIndex)).toEqual({ abs_f: 9, sub_f: 0 });

    // 終端クランプ
    expect(stepForward({ abs_f: 12, sub_f: 0 }, maxFrame, subIndex)).toEqual({
      abs_f: 12,
      sub_f: 0,
    });
  });

  it('handles 15F jumps, adjacent event snapping, 0F reset, and speed stepping', () => {
    const maxFrame = 100;
    expect(jumpFrames({ abs_f: 5, sub_f: 2 }, -15, maxFrame)).toEqual({ abs_f: 0, sub_f: 0 });
    expect(jumpFrames({ abs_f: 92, sub_f: 0 }, 15, maxFrame)).toEqual({ abs_f: 100, sub_f: 0 });
    expect(jumpFrames({ abs_f: 30, sub_f: 1 }, 15, maxFrame)).toEqual({ abs_f: 45, sub_f: 0 });
    expect(resetToStart()).toEqual({ abs_f: 0, sub_f: 0 });

    const events = [
      { abs_f: 0, sub_f: 0 },
      { abs_f: 30, sub_f: 0 },
      { abs_f: 76, sub_f: 0 },
      { abs_f: 76, sub_f: 1 },
      { abs_f: 92, sub_f: 0 },
    ];

    expect(snapToAdjacentEvent({ abs_f: 30, sub_f: 0 }, events, 'next')).toEqual({
      abs_f: 76,
      sub_f: 0,
    });
    expect(snapToAdjacentEvent({ abs_f: 76, sub_f: 0 }, events, 'next')).toEqual({
      abs_f: 76,
      sub_f: 1,
    });
    expect(snapToAdjacentEvent({ abs_f: 92, sub_f: 0 }, events, 'next')).toEqual({
      abs_f: 92,
      sub_f: 0,
    });
    expect(snapToAdjacentEvent({ abs_f: 76, sub_f: 1 }, events, 'prev')).toEqual({
      abs_f: 76,
      sub_f: 0,
    });
    expect(snapToAdjacentEvent({ abs_f: 10, sub_f: 0 }, events, 'prev')).toEqual({
      abs_f: 0,
      sub_f: 0,
    });

    expect(stepPlaybackSpeed(1.0, 'down')).toBe(0.5);
    expect(stepPlaybackSpeed(0.5, 'down')).toBe(0.25);
    expect(stepPlaybackSpeed(0.25, 'down')).toBe(0.25);
    expect(stepPlaybackSpeed(0.25, 'up')).toBe(0.5);
    expect(stepPlaybackSpeed(1.0, 'up')).toBe(1.0);
  });

  it('cycles time display modes and formats remaining/elapsed/frame clock labels in mm:ss.mm', () => {
    expect(cycleTimeDisplayMode('remaining')).toBe('elapsed');
    expect(cycleTimeDisplayMode('elapsed')).toBe('frame');
    expect(cycleTimeDisplayMode('frame')).toBe('remaining');

    const clockRem = formatClockDisplay(92, 0, 2250, 15, 'remaining');
    expect(clockRem.primary).toBe('残 02:23.87');
    expect(clockRem.secondary).toBe('(92F / sub:0 / 経過 00:06.13)');
    expect(clockRem.isTimeStop).toBe(false);

    const clockStart = formatClockDisplay(0, 0, 2250, 15, 'remaining');
    expect(clockStart.primary).toBe('残 02:30.00');
    expect(clockStart.secondary).toBe('(0F / sub:0 / 経過 00:00.00)');

    const clockSub = formatClockDisplay(92, 2, 2250, 15, 'frame');
    expect(clockSub.primary).toBe('92F.2');
    expect(clockSub.isTimeStop).toBe(true);

    expect(formatShortTime(92, 0, 2250, 15, 'remaining')).toBe('残 02:23.87');
    expect(formatShortTime(92, 0, 2250, 15, 'elapsed')).toBe('経過 00:06.13');
    expect(formatShortTime(92, 1, 2250, 15, 'frame')).toBe('92F.1');
  });

  it('snaps cleanly across damage-only frames with boundary preservation', () => {
    const dmgFrames = [
      { abs_f: 92, sub_f: 0 },
      { abs_f: 94, sub_f: 0 },
      { abs_f: 96, sub_f: 0 },
      { abs_f: 101, sub_f: 0 },
    ];

    expect(snapToAdjacentDamageFrame({ abs_f: 0, sub_f: 0 }, dmgFrames, 'next')).toEqual({
      abs_f: 92,
      sub_f: 0,
    });
    expect(snapToAdjacentDamageFrame({ abs_f: 92, sub_f: 0 }, dmgFrames, 'next')).toEqual({
      abs_f: 94,
      sub_f: 0,
    });
    expect(snapToAdjacentDamageFrame({ abs_f: 101, sub_f: 0 }, dmgFrames, 'next')).toEqual({
      abs_f: 101,
      sub_f: 0,
    });
    expect(snapToAdjacentDamageFrame({ abs_f: 101, sub_f: 0 }, dmgFrames, 'prev')).toEqual({
      abs_f: 96,
      sub_f: 0,
    });
    expect(snapToAdjacentDamageFrame({ abs_f: 92, sub_f: 0 }, dmgFrames, 'prev')).toEqual({
      abs_f: 92,
      sub_f: 0,
    });
    expect(snapToAdjacentDamageFrame({ abs_f: 50, sub_f: 0 }, [], 'next')).toEqual({
      abs_f: 50,
      sub_f: 0,
    });
  });

  it('guards playback against same-frame active command conflicts while allowing playback before/after and conflict-frame start blocking', () => {
    const emptySubIdx = new Map<number, number[]>();
    const conflicts = [30, 80];

    // 1. 衝突フレームより手前の区間は通常再生できる (10F -> +5F -> 15F)
    const beforeRes = stepPlaybackFrameWithConflictGuard(
      { abs_f: 10, sub_f: 0 },
      5,
      200,
      emptySubIdx,
      conflicts
    );
    expect(beforeRes).toEqual({
      nextPoint: { abs_f: 15, sub_f: 0 },
      playing: true,
      stopReason: 'none',
      stoppedAtConflictFrame: null,
    });

    // 2. 進行区間 (28F -> +5F -> 33F) が衝突フレーム 30F を跨ぐ場合は 30F で強制停止
    const crossRes = stepPlaybackFrameWithConflictGuard(
      { abs_f: 28, sub_f: 0 },
      5,
      200,
      emptySubIdx,
      conflicts
    );
    expect(crossRes).toEqual({
      nextPoint: { abs_f: 30, sub_f: 0 },
      playing: false,
      stopReason: 'same_frame_conflict_reached',
      stoppedAtConflictFrame: 30,
    });

    // 3. ちょうど衝突フレームに到達する場合 (29F -> +1F -> 30F) も 30F で強制停止
    const exactRes = stepPlaybackFrameWithConflictGuard(
      { abs_f: 29, sub_f: 0 },
      1,
      200,
      emptySubIdx,
      conflicts
    );
    expect(exactRes).toEqual({
      nextPoint: { abs_f: 30, sub_f: 0 },
      playing: false,
      stopReason: 'same_frame_conflict_reached',
      stoppedAtConflictFrame: 30,
    });

    // 4. 衝突フレーム上 (30F) での再生開始試行およびステップ試行は進行させず停止
    const startBlocked = evaluatePlayStartWithConflictGuard({ abs_f: 30, sub_f: 0 }, 200, conflicts);
    expect(startBlocked).toEqual({
      nextPoint: { abs_f: 30, sub_f: 0 },
      playing: false,
      stopReason: 'same_frame_conflict_at_start',
      stoppedAtConflictFrame: 30,
    });

    const stepOnConflict = stepPlaybackFrameWithConflictGuard(
      { abs_f: 30, sub_f: 0 },
      2,
      200,
      emptySubIdx,
      conflicts
    );
    expect(stepOnConflict).toEqual({
      nextPoint: { abs_f: 30, sub_f: 0 },
      playing: false,
      stopReason: 'same_frame_conflict_at_start',
      stoppedAtConflictFrame: 30,
    });

    // 5. 衝突フレーム以外の位置からの再生開始は許可（終端からは 0F へ巻き戻して開始）
    expect(evaluatePlayStartWithConflictGuard({ abs_f: 10, sub_f: 0 }, 200, conflicts)).toEqual({
      nextPoint: { abs_f: 10, sub_f: 0 },
      playing: true,
      stopReason: 'none',
      stoppedAtConflictFrame: null,
    });
    expect(evaluatePlayStartWithConflictGuard({ abs_f: 200, sub_f: 0 }, 200, [0, 30])).toEqual({
      nextPoint: { abs_f: 0, sub_f: 0 },
      playing: false,
      stopReason: 'same_frame_conflict_at_start',
      stoppedAtConflictFrame: 0,
    });

    // 6. 警告バー優先衝突フレーム選定（強制停止F > 現在F > 先頭F）
    const fakeConflicts = [
      { frame: 30, operationCount: 2, commands: [] },
      { frame: 80, operationCount: 2, commands: [] },
    ];
    expect(selectPrimarySameFrameConflict(fakeConflicts, 10, 80)?.frame).toBe(80);
    expect(selectPrimarySameFrameConflict(fakeConflicts, 80, null)?.frame).toBe(80);
    expect(selectPrimarySameFrameConflict(fakeConflicts, 10, null)?.frame).toBe(30);
    expect(selectPrimarySameFrameConflict([], 10, null)).toBeNull();
  });
});

describe('Log filtering, phase flow, and YAML upload safety (src/ui/view_helpers.ts, yaml_upload.ts)', () => {
  it('excludes reposition moves by default while keeping cancel moves, and toggles all moves', () => {
    const dataset = loadClonedSampleDataset();
    dataset.charts.yakuzo_sample.commands.push(
      {
        id: 'cmd_reposition',
        input_f: 15,
        sub_f: 0,
        actor: 'requiem',
        action_id: 'move',
        purpose: 'reposition',
        target_pos: { x: 2, y: 2 },
        depends_on: [],
        tier: 'core',
        memo: '通常位置調整',
      },
      {
        id: 'cmd_move_cancel',
        input_f: 50,
        sub_f: 1,
        actor: 'falulu',
        action_id: 'move',
        purpose: 'cancel',
        target_pos: { x: 4, y: 2 },
        depends_on: [],
        tier: 'optimize',
        memo: 'モーキャン移動',
      }
    );

    const sim = buildTimeline(dataset, 'yakuzo_sample', 'ja', { skipResourceFizzle: true });
    const subIdx = buildSubFrameIndex(sim);
    expect(subIdx.get(50)).toEqual([0, 1]);
    expect(extractEventTimePoints(sim).some((p) => p.abs_f === 50 && p.sub_f === 1)).toBe(true);

    const rows = buildLogRows(sim);
    const defaultFiltered = filterLogRows(rows, false, 3);
    expect(defaultFiltered.some((r) => r.commandId === 'cmd_reposition')).toBe(false);
    expect(defaultFiltered.some((r) => r.commandId === 'cmd_move_cancel' && r.isCancel)).toBe(true);
    expect(defaultFiltered.some((r) => r.commandId === 'cmd_4' && r.isCancel)).toBe(true);

    const allMovesShown = filterLogRows(rows, true, 3);
    expect(allMovesShown.some((r) => r.commandId === 'cmd_reposition')).toBe(true);

    // バフ帯モード (2) では細かい着弾サブ行を整理してコマンドとブレイク節目を残す
    const buffModeRows = filterLogRows(rows, false, 2);
    expect(buffModeRows.some((r) => r.kind === 'hit')).toBe(false);
    expect(buffModeRows.some((r) => r.kind === 'core_break_start')).toBe(true);

    // かんたんフロー (1) では phase 別にグルーピングされ depends_on が人間可読に解決される
    const groups = buildPhaseFlowGroups(sim, false);
    expect(groups.map((g) => g.phase)).toContain('開幕仕込み');
    expect(groups.map((g) => g.phase)).toContain('コアブレイク');
    const breakGroup = groups.find((g) => g.phase === 'コアブレイク');
    expect(breakGroup?.cards[0]?.dependencyLabels[0]).toContain('ファルル');

    // 評価時点解決: auto は着弾フレームで pri<=20 を選択
    expect(resolveBreakdownMaxPriority('auto', true).maxPriority).toBe(20);
    expect(resolveBreakdownMaxPriority('auto', false).maxPriority).toBeUndefined();
    expect(resolveBreakdownMaxPriority('frame_end', true).maxPriority).toBeUndefined();
  });

  it('validates uploaded local YAML safely and formats syntax/reference errors cleanly', () => {
    const baseRaw = getBundledRawFiles();

    // 1. 構文エラーのあるローカルYAML投入でクラッシュせずファイル名・位置付きエラーを返却
    const badSyntax = applyUploadedYamlFiles(baseRaw, [
      { name: 'broken_chart.yaml', content: 'id: bad\ncommands: [unclosed' },
    ]);
    expect(badSyntax.result.ok).toBe(false);
    if (!badSyntax.result.ok) {
      expect(badSyntax.result.issues[0]?.code).toBe('YAML_SYNTAX_ERROR');
      expect(badSyntax.result.issues[0]?.source).toBe('broken_chart.yaml');
      const report = formatUploadErrorReport(badSyntax.result.issues);
      expect(report).toContain('broken_chart.yaml');
      expect(report).toContain('YAML_SYNTAX_ERROR');
    }

    // 2. 未定義 stage_id 参照のあるチャート投入で MISSING_REFERENCE を返却
    const badRef = applyUploadedYamlFiles(baseRaw, [
      {
        name: 'missing_stage.yaml',
        content: [
          'id: custom_bad_ref',
          'name: 未定義参照テスト',
          'stage_id: nonexistent_stage',
          'roster_id: yakuzo_requiem6_roster',
          'initial_positions:',
          '  requiem: { x: 3, y: 2 }',
          'commands: []',
        ].join('\n'),
      },
    ]);
    expect(badRef.result.ok).toBe(false);
    if (!badRef.result.ok) {
      expect(badRef.result.issues.some((i) => i.code === 'MISSING_REFERENCE')).toBe(true);
      expect(badRef.result.issues.some((i) => i.source === 'missing_stage.yaml')).toBe(true);
    }

    // 3. 既存チャートと同ID (yakuzo_requiem6_sample) の上書き投入は DUPLICATE_ID にせず正常反映
    const validOverride = applyUploadedYamlFiles(baseRaw, [
      {
        name: 'edited_yakuzo6.yaml',
        content: [
          'id: yakuzo_requiem6_sample',
          'name: 上書き検証チャート',
          'stage_id: black_abyss_yakuzo',
          'roster_id: yakuzo_requiem6_roster',
          'initial_positions:',
          '  requiem: { x: 3, y: 2 }',
          '  falulu: { x: 4, y: 1 }',
          'commands: []',
        ].join('\n'),
      },
    ]);
    expect(validOverride.result.ok).toBe(true);
    expect(validOverride.preferredChartId).toBe('yakuzo_requiem6_sample');
    if (validOverride.result.ok) {
      expect(validOverride.result.data.charts.yakuzo_requiem6_sample?.name).toBe('上書き検証チャート');
    }
  });

  it('enriches DMG log rows, builds DMG summary lane, and staggers overlapping timeline pins across 2 tiers', () => {
    const dataset = loadClonedSampleDataset();
    const sim = buildTimeline(dataset, 'yakuzo_sample', 'ja', { skipResourceFizzle: true });
    const ledger = buildDamageLedger(sim, dataset.rules, dataset);

    const rows = buildLogRows(sim, ledger);
    const dmgRows = rows.filter((r) => r.isDamageHit);
    expect(dmgRows).toHaveLength(4);
    expect(dmgRows[0]?.effectiveMultiplier).toBeCloseTo(31.25, 2);
    expect(dmgRows[1]?.effectiveMultiplier).toBeCloseTo(47.01, 2);
    expect(dmgRows[2]?.effectiveMultiplier).toBeCloseTo(29.36, 2);
    expect(dmgRows[3]?.effectiveMultiplier).toBeCloseTo(29.36, 2);

    const lanes = buildTimelineLanes(sim, sim.timeLimitF, ledger);
    expect(lanes[0]?.kind).toBe('damage_summary');
    expect(lanes[0]?.pins).toHaveLength(4);
    expect(lanes[0]?.pins[0]?.tooltip).toContain('02:23.87');

    // 近接する 72F / 76F / 77F のコマンドピンで 2 段自動オフセットまたはコンパクト縮退が働き重ならないこと
    const reqLane = lanes.find((l) => l.unitId === 'requiem');
    expect(reqLane).toBeDefined();
    const placed = layoutTimelinePins(reqLane?.pins ?? [], 5.0, 'ally');
    const cmdPins = placed.filter((p) => p.pin.kind === 'command' || p.pin.kind === 'cancel');
    expect(cmdPins.length).toBeGreaterThanOrEqual(3);
    // 72F と 76F は距離 20px (< ラベル幅) のため、同じ段でラベル重なりを起こさないこと
    const p72 = cmdPins.find((p) => p.pin.abs_f === 72);
    const p76 = cmdPins.find((p) => p.pin.abs_f === 76);
    expect(p72?.showLabel).toBe(true);
    expect(p76?.tier).not.toBe(p72?.tier);
  });

  it('computes non-overlapping causal mini-timeline coordinates with safe same-frame near-miss offset', () => {
    const layout = computeCausalMiniTimelineLayout({
      windowStartF: 68,
      windowEndF: 101,
      hitAbsF: 96,
      activeCount: 2,
      nearMissCount: 2,
      hasSameFrameNearMiss: true,
      svgWidth: 640,
      uiScale: 1.15,
    });

    expect(layout.svgWidth).toBe(640);
    expect(layout.activeLaneYs).toHaveLength(2);
    expect(layout.nearMissLaneYs).toHaveLength(2);
    expect(layout.nearMissDividerY).not.toBeNull();
    expect(layout.plotStartX).toBeGreaterThan(layout.leftLabelWidth);
    expect(layout.plotEndX).toBeLessThan(layout.rightBadgeX);
    expect(layout.rightBadgeX + layout.rightBadgeWidth).toBeLessThanOrEqual(layout.svgWidth);

    // 着弾位置はプロット内、同Fニアミスオフセットは着弾基準線より右かつプロット内に収まること
    expect(layout.hitX).toBeGreaterThanOrEqual(layout.plotStartX);
    expect(layout.hitX).toBeLessThanOrEqual(layout.plotEndX);
    expect(layout.sameFrameNearMissX).toBeGreaterThan(layout.hitX);
    expect(layout.sameFrameNearMissX).toBeLessThanOrEqual(layout.plotEndX);

    // 目盛り同士が水平衝突しないこと（最小 60px 以上）
    for (let i = 1; i < layout.ticks.length; i += 1) {
      const prev = layout.ticks[i - 1]!;
      const cur = layout.ticks[i]!;
      expect(layout.frameToX(cur) - layout.frameToX(prev)).toBeGreaterThanOrEqual(60);
    }

    // ★着弾ピル領域 (hitFlagRect) とルーラー目盛りテキスト行 (tickLabelTopY..BottomY) が厳密に縦分離され重ならないこと
    expect(layout.hitFlagRect.y + layout.hitFlagRect.height).toBeLessThan(layout.tickLabelTopY);
    expect(layout.tickLabelBottomY).toBeLessThan(layout.rulerY);
    expect(layout.hitFlagRect.x).toBeGreaterThanOrEqual(layout.plotStartX - 6);
    expect(layout.hitFlagRect.x + layout.hitFlagRect.width).toBeLessThanOrEqual(
      layout.plotEndX + 6
    );

    // 複数ニアミス行の最終行でも下部ラベル (+2F / pri40) が見切れない十分な下部余白が確保されていること
    const lastNearMissY = layout.nearMissLaneYs[layout.nearMissLaneYs.length - 1]!;
    expect(layout.svgHeight - lastNearMissY).toBeGreaterThanOrEqual(30);
    expect(layout.nearMissLaneYs[0]! - layout.nearMissDividerY!).toBeGreaterThanOrEqual(30);
  });

  it('derives conditional crimebrand buff spans (End of the Road / Dark Beacon) with zero double-counting and preserves buff/debuff bars in resolution 1', () => {
    const dataset = loadClonedSampleDataset();
    const stage = dataset.stages.black_abyss_yakuzo!;

    // 1. 「道の果て」をファルルへ装備し、54F でファルル -> レクイエムへスワップ
    dataset.rosters.sample_roster.entries.find((e) => e.convict_id === 'falulu')!.crimebrands = [
      'end_of_the_road',
    ];
    const swapFalToReq = moveUnitOnBoard(dataset.charts.yakuzo_sample, stage, 'falulu', { x: 3, y: 2 }, {
      absF: 54,
      subF: 0,
      maxFrame: 2250,
      dataset,
    });
    dataset.charts.yakuzo_sample = swapFalToReq.chart;
    const sim1 = buildTimeline(dataset, 'yakuzo_sample', 'ja', { skipResourceFizzle: true });

    const spans1 = deriveConditionalCrimebrandBuffSpans(sim1, sim1.timeLimitF, 'ja');
    expect(spans1).toHaveLength(1);
    expect(spans1[0]?.crimebrandId).toBe('end_of_the_road');
    expect(spans1[0]?.bearerUnitId).toBe('falulu');
    expect(spans1[0]?.targetUnitId).toBe('requiem');
    expect(spans1[0]?.startF).toBe(54);
    expect(spans1[0]?.endF).toBe(sim1.timeLimitF);
    expect(spans1[0]?.tooltip).toContain('道の果て');
    expect(spans1[0]?.tooltip).toContain('ファルル');
    expect(spans1[0]?.tooltip).toContain('レクイエム');

    const lanes1 = buildTimelineLanes(sim1, sim1.timeLimitF, undefined, undefined, 'ja');
    const reqLane1 = lanes1.find((l) => l.unitId === 'requiem')!;
    const falLane1 = lanes1.find((l) => l.unitId === 'falulu')!;
    expect(reqLane1.bands.filter((b) => b.crimebrandId === 'end_of_the_road')).toHaveLength(1);
    expect(falLane1.bands.filter((b) => b.crimebrandId === 'end_of_the_road')).toHaveLength(0);

    // 二重加算厳禁検証: evaluateDamageBreakdown で道の果ては +12% が 1 件のみ active
    const st96 = getStateAt(sim1, 96, 0, { maxPriority: 20 });
    const bd96 = evaluateDamageBreakdown(st96, dataset.rules, dataset, 'requiem', 'req_ult4', 'boss_yakuzo');
    const eorEntries = bd96.buckets
      .find((b) => b.bucketId === 'dmg_up')
      ?.entries.filter((e) => e.modifierId === 'cb_end_of_road_mdmg');
    expect(eorEntries).toHaveLength(1);
    expect(eorEntries?.[0]?.status).toBe('active');
    expect(eorEntries?.[0]?.rawValue).toBeCloseTo(0.12, 6);

    // 2. さらに 80F でファルルが空きマス (5,1) へ移動 → 54..80F がレクイエム、80..endF がファルルへ切替
    const moveFal80 = moveUnitOnBoard(dataset.charts.yakuzo_sample, stage, 'falulu', { x: 5, y: 1 }, {
      absF: 80,
      subF: 0,
      maxFrame: 2250,
      dataset,
    });
    const datasetSwitched = {
      ...dataset,
      charts: { ...dataset.charts, yakuzo_sample: moveFal80.chart },
    };
    const simSwitched = buildTimeline(datasetSwitched, 'yakuzo_sample', 'ja', { skipResourceFizzle: true });
    const switchedSpans = deriveConditionalCrimebrandBuffSpans(simSwitched, simSwitched.timeLimitF, 'ja');
    expect(switchedSpans).toHaveLength(2);
    expect(switchedSpans[0]).toMatchObject({ targetUnitId: 'requiem', startF: 54, endF: 80 });
    expect(switchedSpans[1]).toMatchObject({
      targetUnitId: 'falulu',
      startF: 80,
      endF: simSwitched.timeLimitF,
    });

    // unique_in_team: true を 2 人へ同時装備しても対象トラックに二重生成されないこと
    const dupDataset = loadClonedSampleDataset();
    dupDataset.rosters.sample_roster.entries.find((e) => e.convict_id === 'falulu')!.crimebrands = [
      'end_of_the_road',
    ];
    dupDataset.rosters.sample_roster.entries.find((e) => e.convict_id === 'requiem')!.crimebrands = [
      'end_of_the_road',
    ];
    dupDataset.charts.yakuzo_sample = swapFalToReq.chart;
    const dupSim = buildTimeline(dupDataset, 'yakuzo_sample', 'ja', { skipResourceFizzle: true });
    expect(deriveConditionalCrimebrandBuffSpans(dupSim, dupSim.timeLimitF, 'ja')).toHaveLength(1);

    // 3. 逆スワップ（レクイエム -> ファルル）時はファルル側トラックのみに道の果てバフ区間が生成される
    const revDataset = loadClonedSampleDataset();
    revDataset.rosters.sample_roster.entries.find((e) => e.convict_id === 'falulu')!.crimebrands = [
      'end_of_the_road',
    ];
    const swapReqToFal = moveUnitOnBoard(
      revDataset.charts.yakuzo_sample,
      stage,
      'requiem',
      { x: 4, y: 1 },
      { absF: 54, subF: 0, maxFrame: 2250, dataset: revDataset }
    );
    revDataset.charts.yakuzo_sample = swapReqToFal.chart;
    const revSim = buildTimeline(revDataset, 'yakuzo_sample', 'ja', { skipResourceFizzle: true });
    const revSpans = deriveConditionalCrimebrandBuffSpans(revSim, revSim.timeLimitF, 'ja');
    expect(revSpans).toHaveLength(1);
    expect(revSpans[0]).toMatchObject({ targetUnitId: 'falulu', startF: 54, endF: revSim.timeLimitF });

    // 4. 「暗潮の灯台」前方1マス (bx + 1, by) 区間導出 ＆ 非二重加算検証 (+15%)
    const beaconDataset = loadClonedSampleDataset();
    beaconDataset.charts.yakuzo_sample.initial_positions = {
      falulu: { x: 3, y: 1 },
      requiem: { x: 4, y: 1 }, // falulu の前方1マス (3+1, 1)
    };
    beaconDataset.rosters.sample_roster.entries.find((e) => e.convict_id === 'falulu')!.crimebrands = [
      'dark_beacon',
    ];
    // 50F でレクイエムが (4,2) へ離脱し、70F で再び (4,1) へ復帰
    let beaconChart = moveUnitOnBoard(beaconDataset.charts.yakuzo_sample, stage, 'requiem', { x: 4, y: 2 }, {
      absF: 50,
      subF: 0,
      maxFrame: 2250,
      dataset: beaconDataset,
    }).chart;
    beaconChart = moveUnitOnBoard(beaconChart, stage, 'requiem', { x: 4, y: 1 }, {
      absF: 70,
      subF: 0,
      maxFrame: 2250,
      dataset: beaconDataset,
    }).chart;
    beaconDataset.charts.yakuzo_sample = beaconChart;
    const beaconSim = buildTimeline(beaconDataset, 'yakuzo_sample', 'ja', { skipResourceFizzle: true });

    const beaconSpans = deriveConditionalCrimebrandBuffSpans(beaconSim, beaconSim.timeLimitF, 'ja');
    expect(beaconSpans).toHaveLength(2);
    expect(beaconSpans[0]).toMatchObject({
      crimebrandId: 'dark_beacon',
      bearerUnitId: 'falulu',
      targetUnitId: 'requiem',
      startF: 0,
      endF: 50,
    });
    expect(beaconSpans[1]).toMatchObject({
      crimebrandId: 'dark_beacon',
      bearerUnitId: 'falulu',
      targetUnitId: 'requiem',
      startF: 70,
      endF: beaconSim.timeLimitF,
    });

    const stBeacon96 = getStateAt(beaconSim, 96, 0, { maxPriority: 20 });
    const bdBeacon = evaluateDamageBreakdown(
      stBeacon96,
      beaconDataset.rules,
      beaconDataset,
      'requiem',
      'req_ult4',
      'boss_yakuzo'
    );
    const beaconEntries = bdBeacon.buckets
      .find((b) => b.bucketId === 'dmg_up')
      ?.entries.filter((e) => e.modifierId === 'cb_dark_beacon_front');
    expect(beaconEntries).toHaveLength(1);
    expect(beaconEntries?.[0]?.status).toBe('active');
    expect(beaconEntries?.[0]?.rawValue).toBeCloseTo(0.15, 6);

    // 5. 解像度 1（かんたんリプレイ）で通常バフ・状態連動刻印バフ・敵デバフバーが省略されず保持されること
    const res1Dataset = loadClonedSampleDataset();
    res1Dataset.rosters.sample_roster.entries.find((e) => e.convict_id === 'requiem')!.crimebrands = [
      'belltower',
    ];
    res1Dataset.rosters.sample_roster.entries.find((e) => e.convict_id === 'falulu')!.crimebrands = [
      'early_demise',
      'end_of_the_road',
    ];
    res1Dataset.charts.yakuzo_sample = swapFalToReq.chart;
    const res1Sim = buildTimeline(res1Dataset, 'yakuzo_sample', 'ja', { skipResourceFizzle: true });
    const res1Lanes = buildTimelineLanes(res1Sim, res1Sim.timeLimitF, undefined, undefined, 'ja');
    const res1ReqLane = res1Lanes.find((l) => l.unitId === 'requiem')!;
    const res1BossLane = res1Lanes.find((l) => l.unitId === 'boss_yakuzo')!;

    // requiem には 奏鳴鐘塔 (on_enter) と 道の果て (conditional) の両方が存在し、解像度 1 でも両方残る
    const reqBandsRes1 = filterTimelineBandsForResolution(res1ReqLane.bands, 1);
    expect(reqBandsRes1.some((b) => b.crimebrandId === 'belltower')).toBe(true);
    expect(reqBandsRes1.some((b) => b.crimebrandId === 'end_of_the_road')).toBe(true);
    // 入力ロック帯・効果保証帯は解像度 1・2 では省略され、解像度 3 では残る
    expect(reqBandsRes1.some((b) => b.kind === 'input_lock' || b.kind === 'cancel_guard')).toBe(false);
    expect(
      filterTimelineBandsForResolution(res1ReqLane.bands, 3).some(
        (b) => b.kind === 'input_lock' || b.kind === 'cancel_guard'
      )
    ).toBe(true);

    // 重複バフ（奏鳴鐘塔 0..450F & 道の果て 54..2250F）は縦サブ行へ非衝突分離される
    const subRows = assignBuffBandSubRows(reqBandsRes1);
    const bellBand = reqBandsRes1.find((b) => b.crimebrandId === 'belltower')!;
    const eorBand = reqBandsRes1.find((b) => b.crimebrandId === 'end_of_the_road')!;
    expect(subRows.get(bellBand.id)?.rowCount).toBeGreaterThanOrEqual(2);
    expect(subRows.get(bellBand.id)?.row).not.toBe(subRows.get(eorBand.id)?.row);

    // 敵トラックの「心の早世」デバフバーも解像度 1 で非省略保持される
    const bossBandsRes1 = filterTimelineBandsForResolution(res1BossLane.bands, 1);
    expect(bossBandsRes1.some((b) => b.isDebuff && b.crimebrandId === 'early_demise')).toBe(true);
  });

  it('consolidates high-frequency repeated buff/debuff refreshes into a single lane without staircase stacking', () => {
    const groupKey = buildTimelineBuffGroupKey('buff', false, 'bianca', 'bianca_zoom');
    const repeatedBands: TimelineBand[] = [];
    // 18回連続リフレッシュ（10F間隔で持続90F・最大10スタック）
    for (let i = 0; i < 18; i += 1) {
      const startF = i * 10;
      repeatedBands.push({
        id: `zoom_${i}`,
        kind: 'buff',
        startF,
        endF: startF + 90,
        label: 'ズーム',
        tooltip: `バフ「ズーム」\n期間: ${startF}F 〜 ${startF + 90}F`,
        sourceUnitId: 'bianca',
        targetUnitId: 'bianca',
        buffId: 'bianca_zoom',
        buffGroupKey: groupKey,
        stackAdd: 1,
        stackMax: 10,
      });
    }
    // 一度切れた後の再付与区間（400F..490F）
    repeatedBands.push({
      id: 'zoom_later',
      kind: 'buff',
      startF: 400,
      endF: 490,
      label: 'ズーム',
      tooltip: 'バフ「ズーム」\n期間: 400F 〜 490F',
      sourceUnitId: 'bianca',
      targetUnitId: 'bianca',
      buffId: 'bianca_zoom',
      buffGroupKey: groupKey,
      stackAdd: 1,
      stackMax: 10,
    });
    // 別種のバフ（重なり回避で別サブ行に配置されるべき）
    repeatedBands.push({
      id: 'other_buff',
      kind: 'buff',
      startF: 30,
      endF: 200,
      label: '別種バフ',
      tooltip: 'バフ「別種バフ」\n期間: 30F 〜 200F',
      sourceUnitId: 'margaret',
      targetUnitId: 'bianca',
      buffId: 'margaret_p1_stack_crit_rate',
      buffGroupKey: buildTimelineBuffGroupKey('buff', false, 'margaret', 'margaret_p1_stack_crit_rate'),
    });

    // 1. 直接 assignBuffBandSubRows へ重複 19 本を渡しても同一 buffId は 1 レーン固定（計 2 行）
    const rawSubRows = assignBuffBandSubRows(repeatedBands);
    const firstZoomRow = rawSubRows.get('zoom_0')!.row;
    for (let i = 1; i < 18; i += 1) {
      expect(rawSubRows.get(`zoom_${i}`)?.row).toBe(firstZoomRow);
    }
    expect(rawSubRows.get('zoom_later')?.row).toBe(firstZoomRow);
    expect(rawSubRows.get('other_buff')?.row).not.toBe(firstZoomRow);
    expect(rawSubRows.get('zoom_0')?.rowCount).toBe(2);

    // 2. consolidateTimelineBuffBands で連続 18 回リフレッシュが 1 本へ連結され、スタック推移と更新回数が保持される
    const consolidated = consolidateTimelineBuffBands(repeatedBands, 2700, 15, 'ja');
    const zoomBands = consolidated.filter((b) => b.buffId === 'bianca_zoom');
    expect(zoomBands).toHaveLength(2);
    expect(zoomBands[0]?.startF).toBe(0);
    expect(zoomBands[0]?.endF).toBe(17 * 10 + 90);
    expect(zoomBands[0]?.refreshCount).toBe(18);
    expect(zoomBands[0]?.maxStackCount).toBe(10);
    expect(zoomBands[0]?.label).toContain('1→10');
    expect(zoomBands[1]?.startF).toBe(400);
    expect(zoomBands[1]?.endF).toBe(490);

    const subRows = assignBuffBandSubRows(consolidated);
    expect(subRows.get(zoomBands[0]!.id)?.row).toBe(subRows.get(zoomBands[1]!.id)?.row);
    expect(subRows.get(zoomBands[0]!.id)?.rowCount).toBe(2);
  });

  it('keeps Margaret x Bianca high-frequency Weakspot buff/debuff lanes consolidated in real simulation', () => {
    const dataset = loadClonedSampleDataset();
    dataset.rosters.weakspot_test_roster = {
      id: 'weakspot_test_roster',
      name: { ja: '破綻タイムライン検証', en: 'Weakspot Timeline Test' },
      entries: [
        {
          convict_id: 'margaret',
          level: 90,
          shackle: 5,
          ecb_level: 3,
          skills: [10, 10, 10, 10],
          crimebrands: [],
          reconstructions: [],
        },
        {
          convict_id: 'bianca',
          level: 90,
          shackle: 5,
          ecb_level: 3,
          skills: [10, 10, 10, 10],
          crimebrands: [],
          reconstructions: [],
        },
      ],
    };
    dataset.charts.weakspot_test_chart = {
      id: 'weakspot_test_chart',
      name: { ja: '破綻高頻度テスト', en: 'Weakspot High-Freq Test' },
      stage_id: 'black_abyss_yakuzo',
      roster_id: 'weakspot_test_roster',
      selected_buffs: [],
      selected_modules: [],
      initial_positions: {
        margaret: { x: 2, y: 2 },
        bianca: { x: 3, y: 2 },
      },
      commands: [
        {
          id: 'c1',
          input_f: 5,
          sub_f: 0,
          actor: 'margaret',
          action_id: 'margaret_ult',
          target_pos: { x: 4, y: 2 },
          purpose: 'action',
          depends_on: [],
          tier: 'core',
        },
        {
          id: 'c2',
          input_f: 15,
          sub_f: 0,
          actor: 'bianca',
          action_id: 'bianca_ult',
          target_pos: { x: 4, y: 2 },
          purpose: 'action',
          depends_on: [],
          tier: 'core',
        },
        ...Array.from({ length: 16 }, (_, idx) => ({
          id: `n_${idx}`,
          input_f: 30 + idx * 15,
          sub_f: 0,
          actor: 'bianca',
          action_id: 'bianca_focus',
          target_pos: { x: 5, y: 2 },
          purpose: 'action' as const,
          depends_on: [] as string[],
          tier: 'core' as const,
        })),
      ],
      lint_config: dataset.charts.yakuzo_requiem6_sample!.lint_config,
    };

    const sim = buildTimeline(dataset, 'weakspot_test_chart', 'ja', { skipResourceFizzle: true });
    const lanes = buildTimelineLanes(sim, sim.timeLimitF, undefined, undefined, 'ja');

    let sawConsolidatedBand = false;
    for (const lane of lanes) {
      if (lane.kind !== 'ally' && lane.kind !== 'enemy') continue;
      const buffBands = lane.bands.filter((b) => b.kind === 'buff' || b.kind === 'field');
      if (buffBands.some((b) => (b.refreshCount ?? 1) >= 2)) {
        sawConsolidatedBand = true;
      }
      const subRows = assignBuffBandSubRows(buffBands);
      // 同一 buffGroupKey の全帯は必ず同一の 1 サブ行に収束すること
      const rowByGroup = new Map<string, number>();
      for (const band of buffBands) {
        if (!band.buffGroupKey) continue;
        const slot = subRows.get(band.id);
        expect(slot).toBeDefined();
        const prevRow = rowByGroup.get(band.buffGroupKey);
        if (prevRow === undefined) {
          rowByGroup.set(band.buffGroupKey, slot!.row);
        } else {
          expect(slot!.row).toBe(prevRow);
        }
      }
      // 階段状増殖していないこと（同一トラックの総サブ行数が異なる buffGroupKey 数を決して超えない）
      const uniqueGroups = new Set(buffBands.map((b) => b.buffGroupKey ?? b.id)).size;
      const maxRowCount = buffBands.reduce((acc, b) => Math.max(acc, subRows.get(b.id)?.rowCount ?? 0), 0);
      expect(maxRowCount).toBeLessThanOrEqual(Math.max(1, uniqueGroups));
    }
    expect(sawConsolidatedBand).toBe(true);
  });

  it('provides concise mobile playback & menu labels and builds transient info notices cleanly in ja/en', () => {
    expect(translate('ja', 'mobile.detailTimelineBtn')).toBe('TL');
    expect(translate('en', 'mobile.detailTimelineBtn')).toBe('TL');
    expect(translate('ja', 'mobile.clipboardYamlBtn')).toBe('📋 クリップボード読込');
    expect(translate('en', 'mobile.clipboardYamlBtn')).toBe('📋 Paste YAML');
    expect(translate('ja', 'mobile.fileLoadYamlBtn')).toBe('📂 ファイル読込');
    expect(translate('en', 'mobile.fileLoadYamlBtn')).toBe('📂 Load File');
    expect(translate('ja', 'mobile.fileLoadYamlBtn')).not.toContain('D&D');
    expect(translate('en', 'mobile.fileLoadYamlBtn')).not.toContain('D&D');

    const jaNotice = buildTransientInfoNotice(
      'notice|landscape_unsupported',
      translate('ja', 'mobile.landscapeUnsupportedHeadline'),
      translate('ja', 'mobile.landscapeUnsupportedDetail'),
      'ja'
    );
    expect(jaNotice.trigger).toBe('notice');
    expect(jaNotice.headline).toContain('自動回転ロック解除に非対応');
    expect(jaNotice.detail).toContain('画面回転ロックを解除');

    const enNotice = buildTransientInfoNotice(
      'notice|landscape_unsupported',
      translate('en', 'mobile.landscapeUnsupportedHeadline'),
      translate('en', 'mobile.landscapeUnsupportedDetail'),
      'en'
    );
    expect(enNotice.trigger).toBe('notice');
    expect(enNotice.headline).toContain('rotation lock');
  });

  it('preserves full-span DMG summary pins without trailing truncation and clusters high-frequency hits across zoom levels', () => {
    const dataset = loadClonedSampleDataset();
    // 5体の敵を配置し、マルガリータ×再構築ビアンカ『世論の場・選択』ONで 150 Hit 超・全期間(30F〜540F+)を検証
    const stageId = 'stage_dmg_summary_fullspan';
    dataset.stages[stageId] = {
      id: stageId,
      name: { ja: '高頻度DMG検証ステージ', en: 'High-Freq DMG Test Stage' },
      grid: {
        cols: 8,
        rows: 5,
        blocked_tiles: [],
        ally_blocked_tiles: [],
        spawn_tiles: [],
        chief_pos: { x: 0, y: 2 },
      },
      time_limit_f: 1800,
      chief_enabled: true,
      stage_modifiers: [],
      enemies: [
        {
          instance_id: 'boss_main',
          name: { ja: '検証ボス', en: 'Test Boss' },
          classification: 'boss',
          size: '1x1',
          allow_ally_overlap: false,
          stats: { hp: 500000, def: 200, mdf: 200 },
          spawn: { pos: { x: 4, y: 2 }, appear_f: 0, targetable_f: 0 },
          core_spec: { has_core: false, initial_state: 'none', initial_cores: 0, break_duration_f: 150, expose_events: [] },
          path: [],
        },
        ...([1, 2, 3, 4] as const).map((idx) => ({
          instance_id: `mob_${idx}`,
          name: { ja: `雑魚${idx}`, en: `Mob ${idx}` },
          classification: 'normal' as const,
          size: '1x1' as const,
          allow_ally_overlap: false,
          stats: { hp: 100000, def: 150, mdf: 150 },
          spawn: { pos: { x: 4 + (idx % 3), y: idx % 5 }, appear_f: 0, targetable_f: 0 },
          core_spec: { has_core: false, initial_state: 'none' as const, initial_cores: 0, break_duration_f: 150, expose_events: [] },
          path: [],
        })),
      ],
    };

    dataset.rosters.high_freq_dmg_roster = {
      id: 'high_freq_dmg_roster',
      name: { ja: 'マルガリータ×再構築ビアンカ検証', en: 'Margaret x Reforge Bianca Test' },
      chief_potestas: 'empower',
      entries: [
        {
          convict_id: 'margaret',
          level: 90,
          shackle: 5,
          ecb_level: 3,
          skills: [10, 10, 10, 10],
          crimebrands: [],
          reconstructions: [],
        },
        {
          convict_id: 'bianca',
          level: 90,
          shackle: 5,
          ecb_level: 3,
          skills: [10, 10, 10, 10],
          crimebrands: [],
          reconstructions: [],
          reforge: {
            stage: 4,
            selected_anchor_ids: ['bianca_s2_shutter_burst', 'bianca_s4_public_opinion'],
          },
        },
      ],
    };

    dataset.charts.high_freq_dmg_chart = {
      id: 'high_freq_dmg_chart',
      name: { ja: '高頻度DMG全期間テスト', en: 'High-Freq DMG Full-Span Test' },
      stage_id: stageId,
      roster_id: 'high_freq_dmg_roster',
      selected_buffs: [],
      selected_modules: [],
      initial_positions: {
        margaret: { x: 2, y: 2 },
        bianca: { x: 3, y: 2 },
      },
      duration_f: 600,
      commands: [
        {
          id: 'm_ult_1',
          input_f: 5,
          sub_f: 0,
          actor: 'margaret',
          action_id: 'margaret_ult',
          target_pos: { x: 4, y: 2 },
          purpose: 'action',
          depends_on: [],
          tier: 'core',
        },
        {
          id: 'b_ult_1',
          input_f: 15,
          sub_f: 0,
          actor: 'bianca',
          action_id: 'bianca_ult',
          target_pos: { x: 4, y: 2 },
          purpose: 'action',
          depends_on: [],
          tier: 'core',
        },
        {
          id: 'b_ult_2',
          input_f: 220,
          sub_f: 0,
          actor: 'bianca',
          action_id: 'bianca_ult',
          target_pos: { x: 4, y: 2 },
          purpose: 'action',
          depends_on: [],
          tier: 'core',
        },
        {
          id: 'b_ult_3',
          input_f: 420,
          sub_f: 0,
          actor: 'bianca',
          action_id: 'bianca_ult',
          target_pos: { x: 4, y: 2 },
          purpose: 'action',
          depends_on: [],
          tier: 'core',
        },
        // 30F 〜 555F まで 15F 刻みで 36 発の全体【フォーカス】を連続発生させる
        ...Array.from({ length: 36 }, (_, idx) => ({
          id: `bf_${idx}`,
          input_f: 30 + idx * 15,
          sub_f: 0,
          actor: 'bianca',
          action_id: 'bianca_focus',
          target_pos: { x: 4, y: 2 },
          purpose: 'action' as const,
          depends_on: [] as string[],
          tier: 'core' as const,
        })),
      ],
      lint_config: dataset.charts.yakuzo_requiem6_sample!.lint_config,
    };

    const sim = buildTimeline(dataset, 'high_freq_dmg_chart', 'ja', { skipResourceFizzle: true });
    const ledger = buildDamageLedger(sim, dataset.rules, dataset, 'ja');
    expect(ledger.hits.length).toBeGreaterThanOrEqual(150);
    expect(ledger.damageFrames.length).toBeGreaterThanOrEqual(25);

    const firstDmgF = ledger.damageFrames[0]!.abs_f;
    const lastDmgF = ledger.damageFrames[ledger.damageFrames.length - 1]!.abs_f;
    expect(lastDmgF).toBeGreaterThanOrEqual(540);

    const lanes = buildTimelineLanes(sim, sim.timeLimitF, ledger, undefined, 'ja');
    const dmgLane = lanes.find((l) => l.kind === 'damage_summary');
    expect(dmgLane).toBeDefined();
    // 1. 生成ピン群が先頭 10 件等で打ち切られず全 damageFrames を 100% 保持すること
    expect(dmgLane!.pins).toHaveLength(ledger.damageFrames.length);
    expect(dmgLane!.pins[0]?.abs_f).toBe(firstDmgF);
    expect(dmgLane!.pins[dmgLane!.pins.length - 1]?.abs_f).toBe(lastDmgF);

    // 2. 低・中・高ズームのいずれでも先頭から最終ダメージ発生フレームまで欠落ゼロでカバーすること
    for (const pxPerFrame of [0.8, 2.5, 12.0]) {
      const clustered = clusterDamageSummaryPins(dmgLane!.pins, pxPerFrame, 1.0, {
        timeLimitF: sim.timeLimitF,
        fps: sim.fps,
        locale: 'ja',
      });
      expect(clustered.length).toBeGreaterThanOrEqual(2);
      expect(clustered[0]!.clusterStartF).toBe(firstDmgF);
      expect(clustered[clustered.length - 1]!.clusterEndF).toBe(lastDmgF);

      // 合算 Hit 数および網羅フレーム数が元の ledger と 100% 一致すること
      const totalClusterHits = clustered.reduce((acc, p) => acc + (p.hitCount ?? 1), 0);
      expect(totalClusterHits).toBe(ledger.hits.length);
      const totalCoveredFrames = clustered.reduce((acc, p) => acc + (p.clusterFrameCount ?? 1), 0);
      expect(totalCoveredFrames).toBe(ledger.damageFrames.length);

      // 低ズーム時は近接連打が適切にクラスタ集約されつつ、チェーン膨張で 1 ピンに潰れないこと
      if (pxPerFrame <= 1.0) {
        expect(clustered.length).toBeLessThan(dmgLane!.pins.length);
        expect(clustered.length).toBeGreaterThanOrEqual(5);
        const sampleCluster = clustered.find((p) => p.isClustered);
        expect(sampleCluster).toBeDefined();
        expect(sampleCluster!.tooltip).toContain('Hit');
        expect(sampleCluster!.commandIds && sampleCluster!.commandIds.length).toBeGreaterThanOrEqual(1);
      }

      // layoutTimelinePins 適用後も 1 ピンも破棄されず末尾フレームまで到達すること
      const placed = layoutTimelinePins(clustered, pxPerFrame, 'damage_summary', 1.0);
      expect(placed).toHaveLength(clustered.length);
      const lastPlaced = placed[placed.length - 1]!;
      expect(lastPlaced.pin.clusterEndF).toBe(lastDmgF);
      expect(lastPlaced.leftPx).toBeGreaterThanOrEqual((lastPlaced.pin.clusterStartF ?? 0) * pxPerFrame);
    }
  });

  it('syncs APP_VERSION automatically from package.json and exports full vs filtered battle logs cleanly', () => {
    expect(APP_VERSION).toBe('0.49.0');

    const dataset = loadClonedSampleDataset();
    const sim = buildTimeline(dataset, 'yakuzo_requiem6_sample', 'ja');
    const fullLog = buildBattleLogExportText({
      sim,
      locale: 'ja',
      mode: 'full',
    });
    const filteredLog = buildBattleLogExportText({
      sim,
      locale: 'ja',
      mode: 'filtered',
      showAllMoves: false,
      resolutionMode: 1,
    });
    expect(fullLog).toContain(`v${APP_VERSION}`);
    expect(fullLog.length).toBeGreaterThan(filteredLog.length);
    expect(buildBattleLogExportFilename(sim.chartId, new Date(2026, 0, 2, 3, 4, 5))).toBe(
      'ptn_log_yakuzo_requiem6_sample_20260102-030405.txt'
    );
  });

  it('formats [Log] tab time-column frame sub-labels for remaining/elapsed, suppresses duplicates in frame mode, and locks desktop 3-column layout invariants', async () => {
    // 1. remaining / elapsed 時は整数フレーム（時停時は既存規約の NF.sub）を返す
    expect(formatLogFrameSubLabel(0, 0, 'remaining')).toBe('0F');
    expect(formatLogFrameSubLabel(132, 0, 'remaining')).toBe('132F');
    expect(formatLogFrameSubLabel(132, 0, 'elapsed')).toBe('132F');
    expect(formatLogFrameSubLabel(132, 1, 'remaining')).toBe('132F.1');
    expect(formatLogFrameSubLabel(132, 2, 'elapsed')).toBe('132F.2');

    // 2. frame 表記モード時は上段の formatShortTime 自体がフレーム数になるため下段サブ行を自動抑止する
    expect(formatShortTime(132, 0, 2700, 15, 'frame', 'ja')).toBe('132F');
    expect(formatShortTime(132, 1, 2700, 15, 'frame', 'ja')).toBe('132F.1');
    expect(formatLogFrameSubLabel(132, 0, 'frame')).toBeNull();
    expect(formatLogFrameSubLabel(132, 1, 'frame')).toBeNull();

    // 3. InspectorPane.tsx がバフ帯・15fps詳細ログと簡単リプレイ双方で formatLogFrameSubLabel を経由していること
    const fsModuleId = 'node:fs';
    const fs = (await import(/* @vite-ignore */ fsModuleId)) as {
      readFileSync: (path: URL, encoding: 'utf8') => string;
    };
    const inspectorTsx = fs.readFileSync(
      new URL('../../src/ui/InspectorPane.tsx', import.meta.url),
      'utf8'
    );
    const stylesCss = fs.readFileSync(
      new URL('../../src/ui/styles.css', import.meta.url),
      'utf8'
    );

    expect(inspectorTsx).toMatch(
      /formatLogFrameSubLabel\(\s*row\.abs_f,\s*row\.sub_f,\s*timeDisplayMode\s*\)/
    );
    expect(inspectorTsx).toMatch(
      /formatLogFrameSubLabel\(\s*item\.absF,\s*item\.subF,\s*timeDisplayMode\s*\)/
    );
    expect(inspectorTsx).toContain('className="log-time-col"');
    expect(inspectorTsx).toContain('className="log-time-sub"');

    // 4. PC 固定 3 カラム（8.6rem 6.8rem minmax(0, 1fr)）・上揃え・tabular-nums 縦一直線の物理ロック
    const logRowRule = stylesCss.match(/^\.log-row\s*\{[^}]*\}/m);
    const logTimeColRule = stylesCss.match(/^\.log-time-col\s*\{[^}]*\}/m);
    const logTimeSubRule = stylesCss.match(/^\.log-time-sub\s*\{[^}]*\}/m);
    expect(logRowRule).not.toBeNull();
    expect(logTimeColRule).not.toBeNull();
    expect(logTimeSubRule).not.toBeNull();
    expect(logRowRule![0]).toContain('grid-template-columns: 8.6rem 6.8rem minmax(0, 1fr)');
    expect(logRowRule![0]).toContain('align-items: start');
    expect(logTimeColRule![0]).toContain('flex-direction: column');
    expect(logTimeColRule![0]).toContain('align-items: flex-start');
    expect(logTimeColRule![0]).toContain('font-variant-numeric: tabular-nums');
    expect(logTimeSubRule![0]).toContain('font-variant-numeric: tabular-nums');
  });
});
