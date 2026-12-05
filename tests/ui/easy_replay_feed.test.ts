// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { describe, expect, it } from 'vitest';
import { buildDamageLedger, buildTimeline } from '../../src/engine/index.ts';
import { moveUnitOnBoard } from '../../src/ui/chart_editor.ts';
import {
  buildEasyReplayFeed,
  countEasyReplayMoveItems,
  filterEasyReplayFeed,
  findActiveEasyReplayIndex,
} from '../../src/ui/easy_replay_feed.ts';
import {
  buildCommandCausalIndex,
  DEFAULT_PANE_LAYOUT_ORDER,
  loadPaneLayoutOrder,
  normalizePaneLayoutOrder,
  PANE_LAYOUT_STORAGE_KEY,
  savePaneLayoutOrder,
  togglePaneLayoutOrder,
  type StorageLike,
} from '../../src/ui/view_helpers.ts';
import { loadClonedSampleDataset } from '../engine/fixtures.ts';

describe('High-density Easy Replay action feed (src/ui/easy_replay_feed.ts)', () => {
  it('builds structured chronological action items from yakuzo_sample with target tiles, damage totals, core breaks, and delays', () => {
    const dataset = loadClonedSampleDataset();
    const sim = buildTimeline(dataset, 'yakuzo_sample', 'ja', { skipResourceFizzle: true });
    const ledger = buildDamageLedger(sim, dataset.rules, dataset, 'ja');
    const causal = buildCommandCausalIndex(sim, ledger, 'ja');

    const feed = buildEasyReplayFeed(sim, ledger, causal, 'ja');
    expect(feed).toHaveLength(5);

    // 1. 30F ファルル必殺（地雷設置・十字 row_col）
    const s1 = feed[0]!;
    expect(s1.index).toBe(1);
    expect(s1.commandId).toBe('cmd_1');
    expect(s1.absF).toBe(30);
    expect(s1.kind).toBe('ult');
    expect(s1.actorId).toBe('falulu');
    expect(s1.targetPos).toEqual({ x: 6, y: 1 });
    expect(s1.areaCells.length).toBeGreaterThan(1);
    expect(s1.impactDelayF).toBe(3);
    expect(s1.totalDamageMultiplier).toBeNull();
    expect(s1.phaseTag).toBe('開幕仕込み');
    expect(s1.note).toContain('地雷');

    // 2. 72F レクイエム必殺4 #1（+24F着弾・厄像 29.364192 + 雑魚A 14.88 = 合計与ダメ倍率 44.244192）
    const expectedCmd3Total = ledger.hits
      .filter((h) => h.commandId === 'cmd_3')
      .reduce((acc, h) => acc + h.effectiveMultiplier, 0);
    const s2 = feed[1]!;
    expect(s2.index).toBe(2);
    expect(s2.commandId).toBe('cmd_3');
    expect(s2.absF).toBe(72);
    expect(s2.kind).toBe('ult');
    expect(s2.targetPos).toEqual({ x: 6, y: 1 });
    expect(s2.targetLabel).toBe('封印崩しの厄像 +1');
    expect(s2.impactDelayF).toBe(24);
    expect(s2.totalDamageMultiplier).toBeCloseTo(expectedCmd3Total, 6);
    expect(s2.totalDamageMultiplier).toBeCloseTo(44.24, 2);
    expect(s2.instanceLabel).toBe('#1');

    // 3. 76F 楽章空切替（キャンセルバッジ）
    const s3 = feed[2]!;
    expect(s3.index).toBe(3);
    expect(s3.commandId).toBe('cmd_4');
    expect(s3.absF).toBe(76);
    expect(s3.kind).toBe('other');
    expect(s3.cancelBadge).toBe(true);
    expect(s3.targetPos).toBeNull();

    // 4. 77F レクイエム必殺4 #2
    const expectedCmd5Total = ledger.hits
      .filter((h) => h.commandId === 'cmd_5')
      .reduce((acc, h) => acc + h.effectiveMultiplier, 0);
    const s4 = feed[3]!;
    expect(s4.index).toBe(4);
    expect(s4.commandId).toBe('cmd_5');
    expect(s4.absF).toBe(77);
    expect(s4.totalDamageMultiplier).toBeCloseTo(expectedCmd5Total, 6);
    expect(s4.totalDamageMultiplier).toBeCloseTo(44.24, 2);
    expect(s4.instanceLabel).toBe('#2');

    // 5. 87F ファルル専属（2爆合算: 31.248 + 47.005056 = 78.253056・破核4）
    const s5 = feed[4]!;
    expect(s5.index).toBe(5);
    expect(s5.commandId).toBe('cmd_2');
    expect(s5.absF).toBe(87);
    expect(s5.kind).toBe('ecb');
    expect(s5.targetPos).toEqual({ x: 6, y: 1 });
    expect(s5.targetLabel).toBe('封印崩しの厄像');
    expect(s5.impactDelayF).toBe(5);
    expect(s5.totalDamageMultiplier).toBeCloseTo(78.25, 2);
    expect(s5.coreBreakCount).toBe(4);

    // 英語ロケールでも構造・数値が一致しラベルのみ英語化されること
    const simEn = buildTimeline(dataset, 'yakuzo_sample', 'en', { skipResourceFizzle: true });
    const ledgerEn = buildDamageLedger(simEn, dataset.rules, dataset, 'en');
    const causalEn = buildCommandCausalIndex(simEn, ledgerEn, 'en');
    const feedEn = buildEasyReplayFeed(simEn, ledgerEn, causalEn, 'en');
    expect(feedEn).toHaveLength(5);
    expect(feedEn[1]?.targetLabel).toBe('Seal-Breaker Idol +1');
    expect(feedEn[4]?.totalDamageMultiplier).toBeCloseTo(78.25, 2);
  });

  it('merges 2-unit swaps from moveUnitOnBoard into a single swap item and reports Chief Potestas hit/missed/retargeted outcomes', () => {
    const dataset = loadClonedSampleDataset();
    let chart = dataset.charts.yakuzo_sample;
    const stage = dataset.stages[chart.stage_id]!;

    // 1. 10F: moveUnitOnBoard により requiem (3,2) -> falulu (4,1) へ 2 人スワップ（sub_f 0 & 1）
    const swapRes = moveUnitOnBoard(chart, stage, 'requiem', { x: 4, y: 1 }, {
      absF: 10,
      subF: 0,
      dataset,
    });
    expect(swapRes.changed).toBe(true);
    expect(swapRes.swappedWithUnitId).toBe('falulu');
    chart = swapRes.chart;

    // 2. 20F: 単独移動（requiem (4,1) -> (2,2)）
    chart.commands.push({
      id: 'cmd_single_move',
      input_f: 20,
      sub_f: 0,
      actor: 'requiem',
      action_id: 'move',
      purpose: 'reposition',
      target_pos: { x: 2, y: 2 },
      depends_on: [],
      tier: 'core',
      memo: '位置調整',
    });

    // 3. 40F: 局長権能「能力付与」正常着弾（falulu は (3,2) に留まり +3F=43F で命中）
    chart.commands.push({
      id: 'cmd_emp_hit',
      input_f: 40,
      sub_f: 0,
      actor: 'chief',
      action_id: 'empower',
      purpose: 'action',
      target_unit: 'falulu',
      depends_on: [],
      tier: 'core',
    });

    // 4. 50F: 局長権能「能力付与」空振り（50Fで requiem (2,2) へ発動→51Fで (2,1) へ移動して53F空振り）
    chart.commands.push(
      {
        id: 'cmd_emp_miss',
        input_f: 50,
        sub_f: 0,
        actor: 'chief',
        action_id: 'empower',
        purpose: 'action',
        target_unit: 'requiem',
        depends_on: [],
        tier: 'core',
      },
      {
        id: 'cmd_dodge_miss',
        input_f: 51,
        sub_f: 0,
        actor: 'requiem',
        action_id: 'move',
        purpose: 'reposition',
        target_pos: { x: 2, y: 1 },
        depends_on: [],
        tier: 'core',
      }
    );

    // 5. 60F: 局長権能「能力付与」誤爆（60Fで falulu (3,2) へ発動→61Fで falulu と requiem がスワップし63Fで requiem へ誤爆）
    chart.commands.push(
      {
        id: 'cmd_emp_retarget',
        input_f: 60,
        sub_f: 0,
        actor: 'chief',
        action_id: 'empower',
        purpose: 'action',
        target_unit: 'falulu',
        depends_on: [],
        tier: 'core',
      },
      {
        id: 'cmd_swap_retarget_a',
        input_f: 61,
        sub_f: 0,
        actor: 'falulu',
        action_id: 'move',
        purpose: 'reposition',
        target_pos: { x: 2, y: 1 },
        depends_on: [],
        tier: 'core',
      },
      {
        id: 'cmd_swap_retarget_b',
        input_f: 61,
        sub_f: 0,
        actor: 'requiem',
        action_id: 'move',
        purpose: 'reposition',
        target_pos: { x: 3, y: 2 },
        depends_on: [],
        tier: 'core',
      }
    );

    dataset.charts.yakuzo_sample = chart;
    const sim = buildTimeline(dataset, 'yakuzo_sample', 'ja', { skipResourceFizzle: true });
    const ledger = buildDamageLedger(sim, dataset.rules, dataset, 'ja');
    const feed = buildEasyReplayFeed(sim, ledger, null, 'ja');

    // 10F の 2 コマンドが 1 行の swap へ統合されていること（操作主体 requiem, 交換相手 falulu）
    const swap10 = feed.filter((it) => it.absF === 10);
    expect(swap10).toHaveLength(1);
    expect(swap10[0]?.kind).toBe('swap');
    expect(swap10[0]?.actorId).toBe('requiem');
    expect(swap10[0]?.fromPos).toEqual({ x: 3, y: 2 });
    expect(swap10[0]?.targetPos).toEqual({ x: 4, y: 1 });
    expect(swap10[0]?.swapPartnerId).toBe('falulu');
    expect(swap10[0]?.swapPartnerLabel).toBe('ファルル');
    expect(swap10[0]?.secondaryCommandId).toBeDefined();

    // 20F の単独移動
    const move20 = feed.find((it) => it.commandId === 'cmd_single_move');
    expect(move20?.kind).toBe('move');
    expect(move20?.fromPos).toEqual({ x: 4, y: 1 });
    expect(move20?.targetPos).toEqual({ x: 2, y: 2 });

    // 40F 能力付与: 正常着弾 (hit)
    const empHit = feed.find((it) => it.commandId === 'cmd_emp_hit');
    expect(empHit?.kind).toBe('potestas');
    expect(empHit?.targetPos).toEqual({ x: 3, y: 2 });
    expect(empHit?.impactDelayF).toBe(3);
    expect(empHit?.potestasOutcome).toBe('hit');
    expect(empHit?.targetLabel).toBe('ファルル');

    // 50F 能力付与: 空振り (missed)
    const empMiss = feed.find((it) => it.commandId === 'cmd_emp_miss');
    expect(empMiss?.kind).toBe('potestas');
    expect(empMiss?.targetPos).toEqual({ x: 2, y: 2 });
    expect(empMiss?.potestasOutcome).toBe('missed');

    // 60F 能力付与: 誤爆 (retargeted -> レクイエム)
    const empRetarget = feed.find((it) => it.commandId === 'cmd_emp_retarget');
    expect(empRetarget?.kind).toBe('potestas');
    expect(empRetarget?.targetPos).toEqual({ x: 3, y: 2 });
    expect(empRetarget?.potestasOutcome).toBe('retargeted');
    expect(empRetarget?.targetLabel).toBe('レクイエム');

    // 61F 同一 sub_f 手書きスワップも 1 行へ統合されること
    const swap61 = feed.filter((it) => it.absF === 61);
    expect(swap61).toHaveLength(1);
    expect(swap61[0]?.kind).toBe('swap');
    expect(swap61[0]?.swapPartnerId).toBe('requiem');

    // フィルタ検証: showMoves=false で move/swap が除外され、showMoves=true で全件返る
    const moveCount = countEasyReplayMoveItems(feed);
    expect(moveCount).toBe(4); // swap10, move20, move51, swap61
    const allItems = filterEasyReplayFeed(feed, { showMoves: true });
    expect(allItems).toHaveLength(feed.length);
    const skillOnly = filterEasyReplayFeed(feed, { showMoves: false });
    expect(skillOnly).toHaveLength(feed.length - moveCount);
    expect(skillOnly.every((it) => it.kind !== 'move' && it.kind !== 'swap')).toBe(true);
  });

  it('finds the active action index accurately for currentFrame and optional subF', () => {
    const dataset = loadClonedSampleDataset();
    const sim = buildTimeline(dataset, 'yakuzo_sample', 'ja', { skipResourceFizzle: true });
    const feed = buildEasyReplayFeed(sim);
    // absF = [30, 72, 76, 77, 87]

    expect(findActiveEasyReplayIndex([], 50)).toBe(-1);
    expect(findActiveEasyReplayIndex(feed, 0)).toBe(-1);
    expect(findActiveEasyReplayIndex(feed, 29)).toBe(-1);
    expect(findActiveEasyReplayIndex(feed, 30)).toBe(0);
    expect(findActiveEasyReplayIndex(feed, 55)).toBe(0);
    expect(findActiveEasyReplayIndex(feed, 72)).toBe(1);
    expect(findActiveEasyReplayIndex(feed, 75)).toBe(1);
    expect(findActiveEasyReplayIndex(feed, 76)).toBe(2);
    expect(findActiveEasyReplayIndex(feed, 77)).toBe(3);
    expect(findActiveEasyReplayIndex(feed, 87)).toBe(4);
    expect(findActiveEasyReplayIndex(feed, 200)).toBe(4);

    // 同一フレーム複数 sub_f 時の厳密一致優先
    const multiSub = [
      { ...feed[0]!, id: 'a', absF: 50, subF: 0 },
      { ...feed[0]!, id: 'b', absF: 50, subF: 1 },
      { ...feed[0]!, id: 'c', absF: 60, subF: 0 },
    ];
    expect(findActiveEasyReplayIndex(multiSub, 50, 0)).toBe(0);
    expect(findActiveEasyReplayIndex(multiSub, 50, 1)).toBe(1);
    expect(findActiveEasyReplayIndex(multiSub, 50)).toBe(0);
    expect(findActiveEasyReplayIndex(multiSub, 55, 0)).toBe(1);
  });
});

describe('PaneLayoutOrder persistence and fallback (src/ui/view_helpers.ts)', () => {
  it('defaults to inspector-left, toggles cleanly, persists to storage, and safely falls back on corruption or errors', () => {
    expect(DEFAULT_PANE_LAYOUT_ORDER).toBe('inspector-left');
    expect(normalizePaneLayoutOrder('inspector-left')).toBe('inspector-left');
    expect(normalizePaneLayoutOrder('board-left')).toBe('board-left');
    expect(normalizePaneLayoutOrder('  board-left  ')).toBe('board-left');
    expect(normalizePaneLayoutOrder('unknown')).toBe('inspector-left');
    expect(normalizePaneLayoutOrder(null)).toBe('inspector-left');
    expect(normalizePaneLayoutOrder(123)).toBe('inspector-left');

    expect(togglePaneLayoutOrder('inspector-left')).toBe('board-left');
    expect(togglePaneLayoutOrder('board-left')).toBe('inspector-left');

    const mem = new Map<string, string>();
    const mockStorage: StorageLike = {
      getItem: (key) => mem.get(key) ?? null,
      setItem: (key, val) => {
        mem.set(key, val);
      },
    };

    expect(loadPaneLayoutOrder(mockStorage)).toBe('inspector-left');
    expect(savePaneLayoutOrder('board-left', mockStorage)).toBe(true);
    expect(mem.get(PANE_LAYOUT_STORAGE_KEY)).toBe('board-left');
    expect(loadPaneLayoutOrder(mockStorage)).toBe('board-left');

    // 破損値は既定値 inspector-left へ安全フォールバック
    mem.set(PANE_LAYOUT_STORAGE_KEY, '{corrupted}');
    expect(loadPaneLayoutOrder(mockStorage)).toBe('inspector-left');

    // null ストレージおよび例外送出ストレージでクラッシュしないこと
    expect(loadPaneLayoutOrder(null)).toBe('inspector-left');
    expect(savePaneLayoutOrder('board-left', null)).toBe(false);

    const throwingStorage: StorageLike = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    };
    expect(loadPaneLayoutOrder(throwingStorage)).toBe('inspector-left');
    expect(savePaneLayoutOrder('board-left', throwingStorage)).toBe(false);
  });
});
