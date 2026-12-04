// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

// データ信頼度・仮置き検証状況 UI 向けの純粋ロジック・フィルタリング・フォーマット・コピー補助モジュール。
// React に依存せず、Vitest から直接決定論的に検証できる構造を維持する。

import {
  formatVerificationReportTemplate,
  type ActiveVerificationEntry,
  type ChartVerificationAnalysis,
  type DamageHitRecord,
} from '../engine/index.ts';
import {
  DEFAULT_LOCALE,
  resolveLocalizedText,
  translate,
  type Locale,
  type MessageKey,
} from '../i18n/index.ts';
import type {
  DamageVerificationSummary,
  GameDataset,
  PendingVerificationStatus,
  VerificationCategory,
  VerificationItem,
  VerificationSourceType,
} from '../schema/index.ts';

export type VerificationModalTab = 'active' | 'global';
export type VerificationStatusFilter = 'all' | PendingVerificationStatus;
export type VerificationCategoryFilter = 'all' | VerificationCategory;
export type VerificationSourceFilter = 'all' | VerificationSourceType;

export interface VerificationGlobalFilterState {
  status: VerificationStatusFilter;
  category: VerificationCategoryFilter;
  sourceType: VerificationSourceFilter;
  query: string;
}

export const DEFAULT_VERIFICATION_GLOBAL_FILTER: VerificationGlobalFilterState = {
  status: 'all',
  category: 'all',
  sourceType: 'all',
  query: '',
};

export const VERIFICATION_STATUS_FILTERS: readonly VerificationStatusFilter[] = [
  'all',
  'assumed',
  'estimated',
];

export const VERIFICATION_CATEGORY_FILTERS: readonly VerificationCategoryFilter[] = [
  'all',
  'frame_timing',
  'multiplier_or_formula',
  'base_stat_curve',
  'enemy_spec',
  'resource_or_trigger',
  'other',
];

export const VERIFICATION_SOURCE_FILTERS: readonly VerificationSourceFilter[] = [
  'all',
  'convict',
  'stage',
  'crimebrand',
  'potestas',
  'engine',
  'rules',
];

export interface VerificationModalOpenOptions {
  tab?: VerificationModalTab;
  focusItemKey?: string | null;
}

export interface ClipboardCopyEnvironment {
  writeText?: (text: string) => Promise<void>;
  fallbackCopy?: (text: string) => boolean;
}

const STATUS_LABEL_KEY_MAP: Record<PendingVerificationStatus, MessageKey> = {
  assumed: 'verification.status.assumed',
  estimated: 'verification.status.estimated',
};

const CATEGORY_LABEL_KEY_MAP: Record<VerificationCategory, MessageKey> = {
  frame_timing: 'verification.category.frame_timing',
  multiplier_or_formula: 'verification.category.multiplier_or_formula',
  base_stat_curve: 'verification.category.base_stat_curve',
  enemy_spec: 'verification.category.enemy_spec',
  resource_or_trigger: 'verification.category.resource_or_trigger',
  other: 'verification.category.other',
};

const SOURCE_TYPE_LABEL_KEY_MAP: Record<VerificationSourceType, MessageKey> = {
  convict: 'verification.source.convict',
  stage: 'verification.source.stage',
  crimebrand: 'verification.source.crimebrand',
  potestas: 'verification.source.potestas',
  engine: 'verification.source.engine',
  rules: 'verification.source.rules',
};

export function getVerificationStatusLabel(
  status: PendingVerificationStatus,
  locale: Locale = DEFAULT_LOCALE
): string {
  return translate(locale, STATUS_LABEL_KEY_MAP[status]);
}

export function getVerificationCategoryLabel(
  category: VerificationCategory,
  locale: Locale = DEFAULT_LOCALE
): string {
  return translate(locale, CATEGORY_LABEL_KEY_MAP[category]);
}

export function getVerificationSourceTypeLabel(
  sourceType: VerificationSourceType,
  locale: Locale = DEFAULT_LOCALE
): string {
  return translate(locale, SOURCE_TYPE_LABEL_KEY_MAP[sourceType]);
}

/**
 * モーダル起動時の初期タブを決定する。
 * - 明示指定された tab があれば優先する
 * - focusItemKey が指定された場合は、activeItems に存在すれば 'active'、なければ 'global'
 * - 未指定時は activeTotalCount > 0 なら 'active'、0 件なら 'global'
 */
export function chooseInitialVerificationTab(
  analysis: Pick<ChartVerificationAnalysis, 'activeTotalCount' | 'activeItems'> | null,
  options?: VerificationModalOpenOptions
): VerificationModalTab {
  if (options?.tab) {
    return options.tab;
  }
  if (options?.focusItemKey && analysis) {
    const existsInActive = analysis.activeItems.some(
      (entry) => entry.item.itemKey === options.focusItemKey
    );
    return existsInActive ? 'active' : 'global';
  }
  if (analysis && analysis.activeTotalCount > 0) {
    return 'active';
  }
  return 'global';
}

export function hasActiveGlobalVerificationFilter(
  filter: VerificationGlobalFilterState
): boolean {
  return (
    filter.status !== 'all' ||
    filter.category !== 'all' ||
    filter.sourceType !== 'all' ||
    filter.query.trim().length > 0
  );
}

/**
 * 全データ情報募集中リスト（globalItems）をステータス・カテゴリ・ソース種別・日英部分一致クエリで絞り込む。
 * スペース区切りの複数トークンはすべて AND 一致とし、日英どちらの表示中でも両言語の表記で検索できる。
 */
export function filterGlobalVerificationItems(
  items: readonly VerificationItem[],
  filter: VerificationGlobalFilterState
): VerificationItem[] {
  const tokens = filter.query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((tok) => tok.length > 0);

  return items.filter((item) => {
    if (filter.status !== 'all' && item.status !== filter.status) {
      return false;
    }
    if (filter.category !== 'all' && item.category !== filter.category) {
      return false;
    }
    if (filter.sourceType !== 'all' && item.sourceType !== filter.sourceType) {
      return false;
    }
    if (tokens.length === 0) {
      return true;
    }

    const haystack = [
      item.itemKey,
      item.sourceId,
      item.sourceType,
      item.category,
      item.status,
      item.filePath,
      item.fieldPath,
      item.currentValue,
      resolveLocalizedText(item.sourceLabel, 'ja', undefined, ''),
      resolveLocalizedText(item.sourceLabel, 'en', undefined, ''),
      resolveLocalizedText(item.summary, 'ja', undefined, ''),
      resolveLocalizedText(item.summary, 'en', undefined, ''),
      resolveLocalizedText(item.resolutionHint, 'ja', undefined, ''),
      resolveLocalizedText(item.resolutionHint, 'en', undefined, ''),
      resolveLocalizedText(item.howToVerify, 'ja', undefined, ''),
      resolveLocalizedText(item.howToVerify, 'en', undefined, ''),
    ]
      .join('\n')
      .toLowerCase();

    return tokens.every((tok) => haystack.includes(tok));
  });
}

/** ヘッダ用バッジの短縮表示テキストを生成する */
export function formatHeaderVerificationBadgeText(
  activeTotalCount: number,
  locale: Locale = DEFAULT_LOCALE
): string {
  if (activeTotalCount > 0) {
    return translate(locale, 'verification.headerBadgePending', { count: activeTotalCount });
  }
  return translate(locale, 'verification.headerBadgeVerified');
}

/** 計算式サマリヘッダ用の検証ステータスバッジ文言を生成する */
export function formatBreakdownVerificationBadgeText(
  summary: DamageVerificationSummary | undefined,
  locale: Locale = DEFAULT_LOCALE
): string {
  if (!summary || summary.totalPendingCount <= 0) {
    return translate(locale, 'verification.breakdownVerified');
  }
  return translate(locale, 'verification.breakdownPending', {
    total: summary.totalPendingCount,
    assumed: summary.assumedCount,
    estimated: summary.estimatedCount,
  });
}

/** タイムライン／因果タイムライン／ヒット履歴向けのコンパクト仮置きマーク（例: 仮2 / ?2）を返す */
export function formatVerificationCompactMark(
  pendingCount: number | undefined,
  locale: Locale = DEFAULT_LOCALE
): string | null {
  if (!pendingCount || pendingCount <= 0) {
    return null;
  }
  return translate(locale, 'verification.compactMark', { count: pendingCount });
}

/** 複数の DamageHitRecord の仮置き項目を重複排除して統合サマリ化する（タイムライン集約ピン用） */
export function aggregateHitRecordsVerification(
  hits: readonly DamageHitRecord[]
): DamageVerificationSummary {
  const byKey = new Map<string, VerificationItem>();
  for (const hit of hits) {
    const items = hit.verification?.items ?? hit.breakdown.verification?.items ?? [];
    for (const item of items) {
      if (!byKey.has(item.itemKey)) {
        byKey.set(item.itemKey, item);
      }
    }
  }
  const items = Array.from(byKey.values()).sort((a, b) => {
    if (a.status !== b.status) {
      return a.status === 'assumed' ? -1 : 1;
    }
    return a.itemKey.localeCompare(b.itemKey);
  });
  let assumedCount = 0;
  let estimatedCount = 0;
  for (const item of items) {
    if (item.status === 'assumed') assumedCount += 1;
    else estimatedCount += 1;
  }
  return {
    assumedCount,
    estimatedCount,
    totalPendingCount: items.length,
    items,
  };
}

/** ツールチップへ追記する仮置き内訳行リストを生成する */
export function formatVerificationTooltipLines(
  summary: DamageVerificationSummary | undefined,
  locale: Locale = DEFAULT_LOCALE,
  maxItems = 4
): string[] {
  if (!summary || summary.totalPendingCount <= 0) {
    return [];
  }
  const lines: string[] = [
    translate(locale, 'verification.tooltipSummary', {
      total: summary.totalPendingCount,
      assumed: summary.assumedCount,
      estimated: summary.estimatedCount,
    }),
  ];
  const visible = summary.items.slice(0, maxItems);
  for (const item of visible) {
    const sourceName = resolveLocalizedText(item.sourceLabel, locale, undefined, item.sourceId);
    const statusLabel = getVerificationStatusLabel(item.status, locale);
    lines.push(`• [${statusLabel}] ${sourceName}: ${item.fieldPath}`);
  }
  const remaining = summary.items.length - visible.length;
  if (remaining > 0) {
    lines.push(translate(locale, 'verification.tooltipMore', { count: remaining }));
  }
  return lines;
}

/** チャート影響中エントリの対象ユニット・敵・ヒット数サマリ文字列を整形する */
export function formatActiveVerificationImpact(
  entry: ActiveVerificationEntry,
  dataset: GameDataset,
  stageId: string,
  locale: Locale = DEFAULT_LOCALE
): {
  hitText: string;
  unitNames: string[];
  enemyNames: string[];
} {
  const hitText =
    entry.affectedHitCount > 0
      ? translate(locale, 'verification.impactHits', { count: entry.affectedHitCount })
      : translate(locale, 'verification.impactTimelineOnly');

  const unitIdSet = new Set<string>([...entry.affectedUnitIds, ...entry.affectedCasterIds]);
  const unitNames = Array.from(unitIdSet)
    .sort()
    .map((uid) => {
      if (uid === 'chief') {
        return translate(locale, 'actor.chief');
      }
      const convict = dataset.convicts[uid];
      return convict ? resolveLocalizedText(convict.name, locale, undefined, uid) : uid;
    });

  const stage = dataset.stages[stageId];
  const enemyNames = entry.affectedTargetIds.map((eid) => {
    const enemy = stage?.enemies.find((e) => e.instance_id === eid);
    return enemy ? resolveLocalizedText(enemy.name, locale, undefined, eid) : eid;
  });

  return { hitText, unitNames, enemyNames };
}

function defaultDomFallbackCopy(text: string): boolean {
  if (typeof document === 'undefined' || !document.body) {
    return false;
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    ta.style.pointerEvents = 'none';
    document.body.appendChild(ta);
    ta.select();
    const ok = typeof document.execCommand === 'function' ? document.execCommand('copy') : false;
    document.body.removeChild(ta);
    return Boolean(ok);
  } catch {
    return false;
  }
}

/**
 * Clipboard API を優先使用し、非対応環境・権限拒否時は一時 textarea + execCommand('copy') へ安全にフォールバックする。
 */
export async function copyTextWithFallback(
  text: string,
  env?: ClipboardCopyEnvironment
): Promise<boolean> {
  const writeText =
    env?.writeText ??
    (typeof navigator !== 'undefined' &&
    navigator.clipboard &&
    typeof navigator.clipboard.writeText === 'function'
      ? (value: string) => navigator.clipboard.writeText(value)
      : undefined);

  if (writeText) {
    try {
      await writeText(text);
      return true;
    } catch {
      // Clipboard API が権限・非セキュアコンテキスト等で失敗した場合はフォールバックへ遷移
    }
  }

  const fallback = env?.fallbackCopy ?? defaultDomFallbackCopy;
  try {
    return Boolean(fallback(text));
  } catch {
    return false;
  }
}

/** 指定 VerificationItem の日英実測報告 Markdown テンプレートを生成してクリップボードへコピーする */
export async function copyVerificationReportTemplate(
  item: VerificationItem,
  locale: Locale = DEFAULT_LOCALE,
  env?: ClipboardCopyEnvironment
): Promise<{ ok: boolean; text: string }> {
  const text = formatVerificationReportTemplate(item, locale);
  const ok = await copyTextWithFallback(text, env);
  return { ok, text };
}
