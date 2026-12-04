// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { describe, expect, it } from 'vitest';
import { loadBundledDataset } from '../../src/data/loader.ts';
import {
  analyzeChartVerifications,
  buildDamageLedger,
  buildTimeline,
  type ActiveVerificationEntry,
  type DamageHitRecord,
} from '../../src/engine/index.ts';
import type { DamageVerificationSummary, VerificationItem } from '../../src/schema/index.ts';
import { resolveShortcutAction } from '../../src/ui/shortcuts.ts';
import {
  aggregateHitRecordsVerification,
  chooseInitialVerificationTab,
  copyTextWithFallback,
  copyVerificationReportTemplate,
  DEFAULT_VERIFICATION_GLOBAL_FILTER,
  filterGlobalVerificationItems,
  formatActiveVerificationImpact,
  formatBreakdownVerificationBadgeText,
  formatHeaderVerificationBadgeText,
  formatVerificationCompactMark,
  formatVerificationTooltipLines,
  getVerificationCategoryLabel,
  getVerificationSourceTypeLabel,
  getVerificationStatusLabel,
  hasActiveGlobalVerificationFilter,
} from '../../src/ui/verification_ui.ts';
import { buildCommandCausalIndex, buildTimelineLanes } from '../../src/ui/view_helpers.ts';

function makeSampleItem(overrides: Partial<VerificationItem> = {}): VerificationItem {
  return {
    itemKey: 'convict:test_unit:timing_1',
    sourceType: 'convict',
    sourceId: 'test_unit',
    sourceLabel: { ja: 'テスト被験体', en: 'Test Subject' },
    filePath: 'data/master/convicts/test_unit.yaml',
    fieldPath: 'actions.ult.events[0].timing',
    status: 'assumed',
    category: 'frame_timing',
    currentValue: '12F (fixed)',
    summary: { ja: '必殺着弾フレームが未実測です。', en: 'Ult hit frame is unmeasured.' },
    howToVerify: { ja: '15fps 録画で計測してください。', en: 'Measure with 15fps clip.' },
    resolutionHint: { ja: '実測値反映で解除されます。', en: 'Clears once verified.' },
    origin: 'explicit',
    ...overrides,
  };
}

describe('Verification UI pure helpers, modal tab selection, filtering, and copy fallback', () => {
  it('chooses initial modal tab based on explicit override, focusItemKey, and active count', () => {
    const activeItem = makeSampleItem({ itemKey: 'convict:a:k1' });
    const entry: ActiveVerificationEntry = {
      item: activeItem,
      affectedHitCount: 3,
      affectedCasterIds: ['a'],
      affectedActionIds: ['ult'],
      affectedTargetIds: ['boss_1'],
      affectedUnitIds: ['a'],
    };

    expect(chooseInitialVerificationTab(null)).toBe('global');
    expect(chooseInitialVerificationTab({ activeTotalCount: 0, activeItems: [] })).toBe('global');
    expect(chooseInitialVerificationTab({ activeTotalCount: 1, activeItems: [entry] })).toBe(
      'active'
    );
    expect(
      chooseInitialVerificationTab({ activeTotalCount: 1, activeItems: [entry] }, { tab: 'global' })
    ).toBe('global');
    expect(
      chooseInitialVerificationTab(
        { activeTotalCount: 1, activeItems: [entry] },
        { focusItemKey: 'convict:a:k1' }
      )
    ).toBe('active');
    expect(
      chooseInitialVerificationTab(
        { activeTotalCount: 1, activeItems: [entry] },
        { focusItemKey: 'stage:other:k9' }
      )
    ).toBe('global');
  });

  it('filters global verification items by status, category, source type, and bilingual multi-token query', () => {
    const items: VerificationItem[] = [
      makeSampleItem({
        itemKey: 'convict:hera:timing',
        sourceType: 'convict',
        sourceId: 'hera',
        sourceLabel: { ja: 'ヘラ', en: 'Hella' },
        fieldPath: 'actions.hella_ult.events[0].timing',
        status: 'assumed',
        category: 'frame_timing',
        summary: { ja: '狂暴化モーションのフレーム仮置き', en: 'Frenzy motion timing placeholder' },
      }),
      makeSampleItem({
        itemKey: 'stage:yakuzo:def',
        sourceType: 'stage',
        sourceId: 'black_abyss_yakuzo',
        sourceLabel: { ja: '厄像', en: 'Yakuzo' },
        fieldPath: 'enemies.boss_yakuzo.stats.def',
        status: 'estimated',
        category: 'enemy_spec',
        summary: { ja: '敵防御値の推定値', en: 'Estimated boss DEF spec' },
      }),
      makeSampleItem({
        itemKey: 'engine:stats:base_stat_interpolation',
        sourceType: 'engine',
        sourceId: 'stats',
        sourceLabel: { ja: '基礎ステータス成長補間エンジン', en: 'Base Stat Growth Interpolation' },
        fieldPath: 'BASE_STAT_GROWTH_ANCHORS',
        status: 'estimated',
        category: 'base_stat_curve',
        summary: { ja: 'Lv2〜Lv89 の区分線形補間', en: 'Piecewise-linear Lv2-Lv89 curve' },
      }),
      makeSampleItem({
        itemKey: 'crimebrand:cb_1:trigger',
        sourceType: 'crimebrand',
        sourceId: 'cb_1',
        sourceLabel: { ja: 'テスト刻印', en: 'Test Crimebrand' },
        fieldPath: 'triggers[0].cooldown_f',
        status: 'assumed',
        category: 'resource_or_trigger',
        summary: { ja: 'トリガーCT未実測', en: 'Trigger cooldown unverified' },
      }),
    ];

    expect(hasActiveGlobalVerificationFilter(DEFAULT_VERIFICATION_GLOBAL_FILTER)).toBe(false);
    expect(filterGlobalVerificationItems(items, DEFAULT_VERIFICATION_GLOBAL_FILTER)).toHaveLength(4);

    // ステータス絞り込み
    expect(
      filterGlobalVerificationItems(items, {
        ...DEFAULT_VERIFICATION_GLOBAL_FILTER,
        status: 'assumed',
      }).map((i) => i.itemKey)
    ).toEqual(['convict:hera:timing', 'crimebrand:cb_1:trigger']);

    // カテゴリ絞り込み
    expect(
      filterGlobalVerificationItems(items, {
        ...DEFAULT_VERIFICATION_GLOBAL_FILTER,
        category: 'enemy_spec',
      }).map((i) => i.itemKey)
    ).toEqual(['stage:yakuzo:def']);

    // ソース種別絞り込み
    expect(
      filterGlobalVerificationItems(items, {
        ...DEFAULT_VERIFICATION_GLOBAL_FILTER,
        sourceType: 'engine',
      }).map((i) => i.itemKey)
    ).toEqual(['engine:stats:base_stat_interpolation']);

    // 日英検索 + 複数トークン AND 一致
    const jaSearch = filterGlobalVerificationItems(items, {
      ...DEFAULT_VERIFICATION_GLOBAL_FILTER,
      query: 'ヘラ 仮置き',
    });
    expect(jaSearch.map((i) => i.itemKey)).toEqual(['convict:hera:timing']);

    const enSearch = filterGlobalVerificationItems(items, {
      ...DEFAULT_VERIFICATION_GLOBAL_FILTER,
      query: 'hella timing',
    });
    expect(enSearch.map((i) => i.itemKey)).toEqual(['convict:hera:timing']);

    const fieldSearch = filterGlobalVerificationItems(items, {
      ...DEFAULT_VERIFICATION_GLOBAL_FILTER,
      query: 'BASE_STAT_GROWTH_ANCHORS',
    });
    expect(fieldSearch.map((i) => i.itemKey)).toEqual(['engine:stats:base_stat_interpolation']);

    expect(
      hasActiveGlobalVerificationFilter({
        ...DEFAULT_VERIFICATION_GLOBAL_FILTER,
        query: 'yakuzo',
      })
    ).toBe(true);
  });

  it('formats header badges, breakdown badges, compact marks, and tooltip lines in JA and EN', () => {
    const itemA = makeSampleItem({ itemKey: 'a', status: 'assumed' });
    const itemE = makeSampleItem({
      itemKey: 'e',
      status: 'estimated',
      sourceLabel: { ja: '推定対象', en: 'Est Target' },
      fieldPath: 'stats.def',
    });
    const summary: DamageVerificationSummary = {
      assumedCount: 1,
      estimatedCount: 1,
      totalPendingCount: 2,
      items: [itemA, itemE],
    };

    expect(formatHeaderVerificationBadgeText(3, 'ja')).toBe('⚠ 仮置き 3件');
    expect(formatHeaderVerificationBadgeText(0, 'ja')).toBe('✓ 確定値のみ');
    expect(formatHeaderVerificationBadgeText(3, 'en')).toBe('⚠ 3 Assumed/Est.');
    expect(formatHeaderVerificationBadgeText(0, 'en')).toBe('✓ Verified Only');

    expect(formatBreakdownVerificationBadgeText(summary, 'ja')).toBe(
      '⚠ 仮置き 2件 (未実測1 / 推定1)'
    );
    expect(formatBreakdownVerificationBadgeText(summary, 'en')).toBe(
      '⚠ 2 Pending (1 Assumed / 1 Est.)'
    );
    expect(formatBreakdownVerificationBadgeText(undefined, 'ja')).toBe('✓ 確定値のみ');
    expect(formatBreakdownVerificationBadgeText(undefined, 'en')).toBe('✓ Verified Only');

    expect(formatVerificationCompactMark(2, 'ja')).toBe('仮2');
    expect(formatVerificationCompactMark(2, 'en')).toBe('?2');
    expect(formatVerificationCompactMark(0, 'ja')).toBeNull();
    expect(formatVerificationCompactMark(undefined, 'en')).toBeNull();

    const jaLines = formatVerificationTooltipLines(summary, 'ja', 1);
    expect(jaLines[0]).toContain('仮置き 2件');
    expect(jaLines[1]).toContain('テスト被験体');
    expect(jaLines[2]).toContain('+1');

    const enLines = formatVerificationTooltipLines(summary, 'en', 4);
    expect(enLines[0]).toContain('2 Pending');
    expect(enLines[1]).toContain('Test Subject');
    expect(enLines[2]).toContain('Est Target');

    expect(getVerificationStatusLabel('assumed', 'ja')).toBe('未実測');
    expect(getVerificationStatusLabel('estimated', 'en')).toBe('Estimated');
    expect(getVerificationCategoryLabel('frame_timing', 'ja')).toBe('フレーム');
    expect(getVerificationSourceTypeLabel('crimebrand', 'en')).toBe('Crimebrand');
  });

  it('aggregates multiple hit verification summaries with deduplication and assumed-first ordering', () => {
    const itemA = makeSampleItem({ itemKey: 'convict:a:timing', status: 'assumed' });
    const itemE = makeSampleItem({ itemKey: 'stage:s1:def', status: 'estimated' });

    const hit1 = {
      verification: {
        assumedCount: 0,
        estimatedCount: 1,
        totalPendingCount: 1,
        items: [itemE],
      },
      breakdown: { verification: undefined },
    } as unknown as DamageHitRecord;
    const hit2 = {
      verification: {
        assumedCount: 1,
        estimatedCount: 1,
        totalPendingCount: 2,
        items: [itemA, itemE],
      },
      breakdown: { verification: undefined },
    } as unknown as DamageHitRecord;

    const aggregated = aggregateHitRecordsVerification([hit1, hit2]);
    expect(aggregated.totalPendingCount).toBe(2);
    expect(aggregated.assumedCount).toBe(1);
    expect(aggregated.estimatedCount).toBe(1);
    expect(aggregated.items.map((it) => it.itemKey)).toEqual([
      'convict:a:timing',
      'stage:s1:def',
    ]);
  });

  it('copies report template via Clipboard API and safely falls back when Clipboard API fails', async () => {
    const item = makeSampleItem();
    let copiedViaApi = '';
    const okApi = await copyVerificationReportTemplate(item, 'ja', {
      writeText: async (text) => {
        copiedViaApi = text;
      },
      fallbackCopy: () => false,
    });
    expect(okApi.ok).toBe(true);
    expect(copiedViaApi).toContain('## 実測検証レポート');
    expect(copiedViaApi).toContain(item.fieldPath);

    let copiedViaFallback = '';
    const okFallback = await copyVerificationReportTemplate(item, 'en', {
      writeText: async () => {
        throw new Error('Clipboard permission denied');
      },
      fallbackCopy: (text) => {
        copiedViaFallback = text;
        return true;
      },
    });
    expect(okFallback.ok).toBe(true);
    expect(copiedViaFallback).toContain('## Verification Report');
    expect(copiedViaFallback).toContain(item.fieldPath);

    const failBoth = await copyTextWithFallback('sample', {
      writeText: async () => {
        throw new Error('denied');
      },
      fallbackCopy: () => false,
    });
    expect(failBoth).toBe(false);
  });

  it('suppresses background playback and edit shortcuts while a modal is open', () => {
    expect(resolveShortcutAction({ key: ' ' }, { isModalOpen: true })).toBeNull();
    expect(resolveShortcutAction({ key: 'a' }, { isModalOpen: true })).toBeNull();
    expect(resolveShortcutAction({ key: 'd' }, { isModalOpen: true })).toBeNull();
    expect(resolveShortcutAction({ key: 'f' }, { isEditMode: true, isModalOpen: true })).toBeNull();
    expect(
      resolveShortcutAction({ key: 'z', ctrlKey: true }, { isEditMode: true, isModalOpen: true })
    ).toBeNull();

    // モーダル閉時は通常通りショートカットが解決される
    expect(resolveShortcutAction({ key: ' ' }, { isModalOpen: false })?.action).toBe('toggle_play');
    expect(
      resolveShortcutAction({ key: 'f' }, { isEditMode: true, isModalOpen: false })?.action
    ).toBe('hold_chief_potestas');
  });

  it('attaches pending verification counts and tooltip lines to timeline damage pins on bundled datasets', () => {
    const loaded = loadBundledDataset();
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;

    const dataset = loaded.data;
    const sim = buildTimeline(dataset, 'yakuzo_requiem6_sample', 'ja');
    const ledger = buildDamageLedger(sim, dataset.rules, dataset, 'ja');
    const analysis = analyzeChartVerifications(dataset, sim.roster, sim.stage, sim, ledger);
    const causal = buildCommandCausalIndex(sim, ledger, 'ja');
    const lanes = buildTimelineLanes(sim, 300, ledger, causal, 'ja');

    expect(analysis.globalTotalCount).toBeGreaterThan(0);
    if (analysis.activeItems.length > 0) {
      const impact = formatActiveVerificationImpact(
        analysis.activeItems[0],
        dataset,
        sim.stage.id,
        'ja'
      );
      expect(impact.hitText.length).toBeGreaterThan(0);
    }

    const dmgSummaryLane = lanes.find((l) => l.kind === 'damage_summary');
    expect(dmgSummaryLane).toBeDefined();
    const hitsWithPending = ledger.hits.filter(
      (h) => (h.verification?.totalPendingCount ?? 0) > 0
    );
    if (hitsWithPending.length > 0 && dmgSummaryLane) {
      const pinsWithPending = dmgSummaryLane.pins.filter(
        (p) => (p.pendingVerificationCount ?? 0) > 0
      );
      expect(pinsWithPending.length).toBeGreaterThan(0);
      expect(pinsWithPending[0]?.tooltip).toContain('仮置き');
    }
  });
});
