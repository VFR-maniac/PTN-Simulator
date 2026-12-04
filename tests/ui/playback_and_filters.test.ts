// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { describe, expect, it } from 'vitest';
import { getBundledRawFiles } from '../../src/data/loader.ts';
import { buildDamageLedger, buildTimeline } from '../../src/engine/index.ts';
import {
  buildSubFrameIndex,
  cycleTimeDisplayMode,
  extractEventTimePoints,
  formatClockDisplay,
  formatShortTime,
  jumpFrames,
  resetToStart,
  snapToAdjacentDamageFrame,
  snapToAdjacentEvent,
  stepBackward,
  stepForward,
  stepPlaybackSpeed,
} from '../../src/ui/playback.ts';
import { APP_VERSION } from '../../src/ui/version.ts';
import {
  buildLogRows,
  buildPhaseFlowGroups,
  buildTimelineLanes,
  computeCausalMiniTimelineLayout,
  filterLogRows,
  layoutTimelinePins,
  resolveBreakdownMaxPriority,
} from '../../src/ui/view_helpers.ts';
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

    const sim = buildTimeline(dataset, 'yakuzo_sample');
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
          'roster_id: sample_roster',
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

    // 3. 既存チャートと同ID (yakuzo_sample) の上書き投入は DUPLICATE_ID にせず正常反映
    const validOverride = applyUploadedYamlFiles(baseRaw, [
      {
        name: 'edited_yakuzo.yaml',
        content: [
          'id: yakuzo_sample',
          'name: 上書き検証チャート',
          'stage_id: black_abyss_yakuzo',
          'roster_id: sample_roster',
          'initial_positions:',
          '  requiem: { x: 3, y: 2 }',
          '  falulu: { x: 4, y: 1 }',
          'commands: []',
        ].join('\n'),
      },
    ]);
    expect(validOverride.result.ok).toBe(true);
    expect(validOverride.preferredChartId).toBe('yakuzo_sample');
    if (validOverride.result.ok) {
      expect(validOverride.result.data.charts.yakuzo_sample?.name).toBe('上書き検証チャート');
    }
  });

  it('enriches DMG log rows, builds DMG summary lane, and staggers overlapping timeline pins across 2 tiers', () => {
    const dataset = loadClonedSampleDataset();
    const sim = buildTimeline(dataset, 'yakuzo_sample');
    const ledger = buildDamageLedger(sim, dataset.rules, dataset);

    const rows = buildLogRows(sim, ledger);
    const dmgRows = rows.filter((r) => r.isDamageHit);
    expect(dmgRows).toHaveLength(4);
    expect(dmgRows[0]?.effectiveMultiplier).toBeCloseTo(14.88, 2);
    expect(dmgRows[1]?.effectiveMultiplier).toBeCloseTo(22.35, 2);
    expect(dmgRows[2]?.effectiveMultiplier).toBeCloseTo(38.55, 2);
    expect(dmgRows[3]?.effectiveMultiplier).toBeCloseTo(38.55, 2);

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

  it('syncs APP_VERSION automatically from package.json', () => {
    expect(APP_VERSION).toBe('0.16.0');
  });
});
