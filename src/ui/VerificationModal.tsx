// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { useEffect, useMemo, useRef, useState } from 'react';
import type { ActiveVerificationEntry, ChartVerificationAnalysis } from '../engine/index.ts';
import { useLocale } from '../i18n/LocaleContext.tsx';
import type { GameDataset, VerificationItem } from '../schema/index.ts';
import { useTooltip } from './TooltipLayer.tsx';
import {
  copyVerificationReportTemplate,
  DEFAULT_VERIFICATION_GLOBAL_FILTER,
  filterGlobalVerificationItems,
  formatActiveVerificationImpact,
  getVerificationCategoryLabel,
  getVerificationSourceTypeLabel,
  getVerificationStatusLabel,
  hasActiveGlobalVerificationFilter,
  VERIFICATION_CATEGORY_FILTERS,
  VERIFICATION_SOURCE_FILTERS,
  VERIFICATION_STATUS_FILTERS,
  type VerificationGlobalFilterState,
  type VerificationModalTab,
} from './verification_ui.ts';

export interface VerificationModalProps {
  isOpen: boolean;
  initialTab: VerificationModalTab;
  focusItemKey: string | null;
  openSeq: number;
  analysis: ChartVerificationAnalysis;
  dataset: GameDataset;
  onClose: () => void;
}

const COPY_FEEDBACK_MS = 1800;

export function VerificationModal({
  isOpen,
  initialTab,
  focusItemKey,
  openSeq,
  analysis,
  dataset,
  onClose,
}: VerificationModalProps) {
  const { locale, t, resolveText } = useLocale();
  const tooltip = useTooltip();
  const [activeTab, setActiveTab] = useState<VerificationModalTab>(initialTab);
  const [filter, setFilter] = useState<VerificationGlobalFilterState>(
    DEFAULT_VERIFICATION_GLOBAL_FILTER
  );
  const [copiedItemKey, setCopiedItemKey] = useState<string | null>(null);
  const [highlightedKey, setHighlightedKey] = useState<string | null>(focusItemKey);
  const copyTimerRef = useRef<number | null>(null);
  const cardRefs = useRef<Map<string, HTMLElement>>(new Map());

  // モーダルが新しく開かれたときに初期タブ・フォーカス対象を同期する
  useEffect(() => {
    if (!isOpen) return;
    setActiveTab(initialTab);
    setHighlightedKey(focusItemKey);
    if (focusItemKey && initialTab === 'global') {
      // 指定項目がフィルタで隠れないよう全データタブの条件をリセットする
      setFilter(DEFAULT_VERIFICATION_GLOBAL_FILTER);
    }
  }, [isOpen, initialTab, focusItemKey, openSeq]);

  // フォーカス対象カードへ自動スクロール
  useEffect(() => {
    if (!isOpen || !highlightedKey) return;
    const rafId = window.requestAnimationFrame(() => {
      const targetEl = cardRefs.current.get(highlightedKey);
      if (targetEl && typeof targetEl.scrollIntoView === 'function') {
        targetEl.scrollIntoView({ block: 'center', behavior: 'smooth' });
      }
    });
    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, [isOpen, activeTab, highlightedKey, openSeq]);

  // アンマウント時にタイマーを 100% 解放する
  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, []);

  const activeItemKeySet = useMemo(
    () => new Set(analysis.activeItems.map((entry) => entry.item.itemKey)),
    [analysis.activeItems]
  );

  const filteredGlobalItems = useMemo(
    () => filterGlobalVerificationItems(analysis.globalItems, filter),
    [analysis.globalItems, filter]
  );

  const isFilterActive = hasActiveGlobalVerificationFilter(filter);

  const handleCopyReport = async (item: VerificationItem) => {
    const res = await copyVerificationReportTemplate(item, locale);
    if (!res.ok) return;
    setCopiedItemKey(item.itemKey);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      setCopiedItemKey((prev) => (prev === item.itemKey ? null : prev));
      copyTimerRef.current = null;
    }, COPY_FEEDBACK_MS);
  };

  if (!isOpen) {
    return null;
  }

  const renderItemCard = (
    item: VerificationItem,
    activeEntry?: ActiveVerificationEntry
  ) => {
    const isFocused = highlightedKey === item.itemKey;
    const isCopied = copiedItemKey === item.itemKey;
    const isAssumed = item.status === 'assumed';
    const sourceName = resolveText(item.sourceLabel, item.sourceId);
    const summaryText = resolveText(item.summary, '');
    const resolutionText = resolveText(item.resolutionHint, '');
    const howToVerifyText = resolveText(item.howToVerify, '');
    const isAlsoActiveInChart = !activeEntry && activeItemKeySet.has(item.itemKey);
    const impact = activeEntry
      ? formatActiveVerificationImpact(activeEntry, dataset, analysis.stageId, locale)
      : null;

    return (
      <article
        key={item.itemKey}
        ref={(el) => {
          if (el) {
            cardRefs.current.set(item.itemKey, el);
          } else {
            cardRefs.current.delete(item.itemKey);
          }
        }}
        className={`verification-card${isAssumed ? ' is-assumed' : ' is-estimated'}${
          isFocused ? ' is-focused' : ''
        }`}
      >
        <div className="verification-card-top">
          <div className="verification-card-badges">
            <span className={`badge ${isAssumed ? 'badge-verif-assumed' : 'badge-verif-estimated'}`}>
              {getVerificationStatusLabel(item.status, locale)}
            </span>
            <span className="badge badge-muted">
              {getVerificationCategoryLabel(item.category, locale)}
            </span>
            <span className="badge badge-info">
              {getVerificationSourceTypeLabel(item.sourceType, locale)}
            </span>
            {isAlsoActiveInChart && (
              <span className="badge badge-warning">
                {t('verification.cardActiveInChartBadge')}
              </span>
            )}
          </div>
          <button
            type="button"
            className={`btn btn-sm verification-copy-btn${isCopied ? ' btn-active' : ' btn-primary'}`}
            onClick={() => void handleCopyReport(item)}
            {...tooltip.bind({
              title: t('verification.copyReportTipTitle'),
              lines: [t('verification.copyReportTipLine')],
              accent: isCopied ? 'emerald' : 'cyan',
            })}
          >
            {isCopied ? t('verification.copiedReportBtn') : t('verification.copyReportBtn')}
          </button>
        </div>

        <div className="verification-card-title-row">
          <strong className="verification-card-source">{sourceName}</strong>
          <span className="verification-card-id">({item.sourceId})</span>
        </div>

        <div className="verification-card-paths">
          <span className="verification-path-chip">
            <span className="verification-path-label">{t('verification.fieldPathLabel')}</span>
            <code>{item.fieldPath}</code>
          </span>
          <span className="verification-path-chip">
            <span className="verification-path-label">{t('verification.filePathLabel')}</span>
            <code>{item.filePath}</code>
          </span>
        </div>

        {impact && (
          <div className="verification-impact-strip">
            <span className="badge badge-dmg">{impact.hitText}</span>
            {impact.unitNames.length > 0 && (
              <span className="verification-impact-meta">
                <strong>{t('verification.impactUnitsLabel')}:</strong> {impact.unitNames.join(' / ')}
              </span>
            )}
            {impact.enemyNames.length > 0 && (
              <span className="verification-impact-meta">
                <strong>{t('verification.impactEnemiesLabel')}:</strong>{' '}
                {impact.enemyNames.join(' / ')}
              </span>
            )}
          </div>
        )}

        <div className="verification-current-value">
          <span className="verification-kv-label">{t('verification.currentValueLabel')}</span>
          <code className="verification-kv-code">{item.currentValue}</code>
        </div>

        {summaryText && <p className="verification-summary-text">{summaryText}</p>}

        {resolutionText && (
          <div className="verification-resolution-box">
            <div className="verification-resolution-head">
              {t('verification.resolutionHintLabel')}
            </div>
            <div className="verification-resolution-body">{resolutionText}</div>
          </div>
        )}

        {howToVerifyText && (
          <div className="verification-howto-box">
            <div className="verification-howto-head">{t('verification.howToVerifyLabel')}</div>
            <div className="verification-howto-body">{howToVerifyText}</div>
          </div>
        )}
      </article>
    );
  };

  return (
    <div
      className="verification-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={t('verification.modalAria')}
      onClick={onClose}
    >
      <div className="verification-modal" onClick={(e) => e.stopPropagation()}>
        <div className="verification-modal-header">
          <div className="verification-modal-title-wrap">
            <h2 className="verification-modal-title">{t('verification.modalTitle')}</h2>
            <p className="verification-modal-subtitle">{t('verification.modalSubtitle')}</p>
          </div>
          <button
            type="button"
            className="btn btn-sm"
            onClick={onClose}
            aria-label={t('verification.closeBtn')}
          >
            {t('verification.closeBtn')}
          </button>
        </div>

        {/* 2 タブ切替バー */}
        <div className="verification-modal-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'active'}
            className={`verification-tab-btn${activeTab === 'active' ? ' is-active' : ''}`}
            onClick={() => setActiveTab('active')}
          >
            <span>{t('verification.tabActive', { count: analysis.activeTotalCount })}</span>
            <span
              className={`badge ${
                analysis.activeTotalCount > 0 ? 'badge-verif-assumed' : 'badge-success'
              }`}
            >
              {analysis.activeTotalCount}
            </span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'global'}
            className={`verification-tab-btn${activeTab === 'global' ? ' is-active' : ''}`}
            onClick={() => setActiveTab('global')}
          >
            <span>{t('verification.tabGlobal', { count: analysis.globalTotalCount })}</span>
            <span className="badge badge-info">{analysis.globalTotalCount}</span>
          </button>
        </div>

        {/* タブ別ヘッダサマリ・フィルタ */}
        {activeTab === 'active' ? (
          <div className="verification-summary-bar">
            <span
              className={`badge ${
                analysis.activeTotalCount > 0 ? 'badge-verif-assumed' : 'badge-success'
              }`}
            >
              {analysis.activeTotalCount > 0
                ? t('verification.activeSummaryCounts', {
                    assumed: analysis.activeAssumedCount,
                    estimated: analysis.activeEstimatedCount,
                  })
                : t('verification.activeSummaryNone')}
            </span>
            <span className="pane-subtitle">
              {t('verification.activeSummaryHits', {
                affected: analysis.affectedHitCount,
                total: analysis.totalHitCount,
              })}
            </span>
          </div>
        ) : (
          <div className="verification-filter-bar">
            <div className="verification-filter-row">
              <div className="verification-search-wrap">
                <input
                  type="search"
                  className="ui-input verification-search-input"
                  aria-label={t('verification.searchAria')}
                  placeholder={t('verification.searchPlaceholder')}
                  value={filter.query}
                  onChange={(e) => setFilter((prev) => ({ ...prev, query: e.target.value }))}
                />
                {filter.query.length > 0 && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => setFilter((prev) => ({ ...prev, query: '' }))}
                    aria-label={t('verification.clearSearchAria')}
                  >
                    ×
                  </button>
                )}
              </div>

              <div className="segmented" role="group" aria-label={t('verification.filterStatusAria')}>
                {VERIFICATION_STATUS_FILTERS.map((st) => (
                  <button
                    key={st}
                    type="button"
                    className={`segmented-btn${filter.status === st ? ' active' : ''}`}
                    onClick={() => setFilter((prev) => ({ ...prev, status: st }))}
                  >
                    {st === 'all'
                      ? t('verification.filterAll')
                      : getVerificationStatusLabel(st, locale)}
                  </button>
                ))}
              </div>
            </div>

            <div className="verification-filter-row">
              <label className="verification-filter-select-label">
                <span className="pane-subtitle">{t('verification.filterCategoryLabel')}</span>
                <select
                  className="ui-select"
                  aria-label={t('verification.filterCategoryLabel')}
                  value={filter.category}
                  onChange={(e) =>
                    setFilter((prev) => ({
                      ...prev,
                      category: e.target.value as VerificationGlobalFilterState['category'],
                    }))
                  }
                >
                  {VERIFICATION_CATEGORY_FILTERS.map((cat) => (
                    <option key={cat} value={cat}>
                      {cat === 'all'
                        ? t('verification.filterAll')
                        : getVerificationCategoryLabel(cat, locale)}
                    </option>
                  ))}
                </select>
              </label>

              <label className="verification-filter-select-label">
                <span className="pane-subtitle">{t('verification.filterSourceLabel')}</span>
                <select
                  className="ui-select"
                  aria-label={t('verification.filterSourceLabel')}
                  value={filter.sourceType}
                  onChange={(e) =>
                    setFilter((prev) => ({
                      ...prev,
                      sourceType: e.target.value as VerificationGlobalFilterState['sourceType'],
                    }))
                  }
                >
                  {VERIFICATION_SOURCE_FILTERS.map((src) => (
                    <option key={src} value={src}>
                      {src === 'all'
                        ? t('verification.filterAll')
                        : getVerificationSourceTypeLabel(src, locale)}
                    </option>
                  ))}
                </select>
              </label>

              <span className="pane-subtitle verification-filter-count">
                {t('verification.filterResultCount', {
                  shown: filteredGlobalItems.length,
                  total: analysis.globalTotalCount,
                })}
              </span>

              {isFilterActive && (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setFilter(DEFAULT_VERIFICATION_GLOBAL_FILTER)}
                >
                  {t('verification.resetFiltersBtn')}
                </button>
              )}
            </div>
          </div>
        )}

        {/* スクロール可能な項目カード一覧 */}
        <div className="verification-modal-body">
          {activeTab === 'active' ? (
            analysis.activeItems.length === 0 ? (
              <div className="verification-empty-state">
                <div className="verification-empty-title">
                  {t('verification.emptyActiveTitle')}
                </div>
                <p className="pane-subtitle">{t('verification.emptyActiveBody')}</p>
                {analysis.globalTotalCount > 0 && (
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    onClick={() => setActiveTab('global')}
                  >
                    {t('verification.openGlobalFromEmptyBtn', {
                      count: analysis.globalTotalCount,
                    })}
                  </button>
                )}
              </div>
            ) : (
              <div className="verification-card-list">
                {analysis.activeItems.map((entry) => renderItemCard(entry.item, entry))}
              </div>
            )
          ) : filteredGlobalItems.length === 0 ? (
            <div className="verification-empty-state">
              <div className="verification-empty-title">
                {t('verification.emptyGlobalFilteredTitle')}
              </div>
              <p className="pane-subtitle">{t('verification.emptyGlobalFilteredBody')}</p>
              {isFilterActive && (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setFilter(DEFAULT_VERIFICATION_GLOBAL_FILTER)}
                >
                  {t('verification.resetFiltersBtn')}
                </button>
              )}
            </div>
          ) : (
            <div className="verification-card-list">
              {filteredGlobalItems.map((item) => renderItemCard(item))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
