// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { useState } from 'react';
import type { BattleSnapshot, SimulationTimeline } from '../engine/index.ts';
import type { CombineRule, DamageBreakdown } from '../schema/index.ts';
import type { DamageActionOption, EvalMomentMode } from './types.ts';
import {
  formatMultiplier,
  formatPctSigned,
  resolveActorName,
} from './view_helpers.ts';

export interface FormulaInspectorProps {
  sim: SimulationTimeline;
  evalSnapshot: BattleSnapshot;
  breakdown: DamageBreakdown | null;
  selectedEnemyId: string;
  onSelectEnemy: (enemyId: string) => void;
  availableActions: readonly DamageActionOption[];
  activeCasterId: string;
  activeActionId: string;
  isManualAction: boolean;
  isAutoHit: boolean;
  onSelectManualAction: (casterId: string, actionId: string) => void;
  onResetAutoAction: () => void;
  evalMomentMode: EvalMomentMode;
  evalMomentLabel: string;
  onChangeEvalMomentMode: (mode: EvalMomentMode) => void;
  hoveredSourceUnitId: string | null;
  onHoverSource: (unitId: string | null) => void;
}

const COMBINE_LABELS: Record<CombineRule, string> = {
  sum: '加算 sum',
  mul: '乗算 mul',
  max: '最大 max',
  replace: '置換 replace',
};

export function FormulaInspector({
  sim,
  evalSnapshot,
  breakdown,
  selectedEnemyId,
  onSelectEnemy,
  availableActions,
  activeCasterId,
  activeActionId,
  isManualAction,
  isAutoHit,
  onSelectManualAction,
  onResetAutoAction,
  evalMomentMode,
  evalMomentLabel,
  onChangeEvalMomentMode,
  hoveredSourceUnitId,
  onHoverSource,
}: FormulaInspectorProps) {
  // 空バケットは初期折りたたみ、エントリ有りバケットは初期展開（ユーザー手動切替を保持）
  const [collapsedMap, setCollapsedMap] = useState<Record<string, boolean>>({});

  const enemySnap = evalSnapshot.enemies[selectedEnemyId];
  const currentActionKey = `${activeCasterId}::${activeActionId}`;

  const toggleBucket = (bucketId: string, currentlyOpen: boolean) => {
    setCollapsedMap((prev) => ({ ...prev, [bucketId]: currentlyOpen }));
  };

  return (
    <div>
      {/* 試算対象コントロール */}
      <div className="formula-controls">
        <div className="formula-control-row">
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', flex: '1 1 140px' }}>
            <span className="pane-subtitle">対象敵</span>
            <select
              className="ui-select"
              style={{ flex: 1, maxWidth: 'none' }}
              aria-label="計算対象敵"
              value={selectedEnemyId}
              onChange={(e) => onSelectEnemy(e.target.value)}
            >
              {sim.stage.enemies.map((e) => (
                <option key={e.instance_id} value={e.instance_id}>
                  {e.name} ({e.instance_id})
                </option>
              ))}
            </select>
          </label>
          {enemySnap && (
            <div className="header-group">
              <span
                className={`badge ${
                  enemySnap.coreState === 'broken'
                    ? 'badge-info'
                    : enemySnap.coreState === 'exposed'
                      ? 'badge-warning'
                      : 'badge-muted'
                }`}
              >
                {enemySnap.coreState === 'broken'
                  ? `BREAK 残${enemySnap.breakRemainingF}F`
                  : enemySnap.coreState === 'exposed'
                    ? `露出 ◆${enemySnap.currentCores}`
                    : enemySnap.hasCore
                      ? '未露出'
                      : 'コア無'}
              </span>
              {Object.values(enemySnap.marks).map((mk) => (
                <span key={mk.tag} className="badge badge-info">
                  {mk.tag} ×{mk.stacks}
                </span>
              ))}
            </div>
          )}
        </div>

        <div className="formula-control-row">
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', flex: '1 1 200px' }}>
            <span className="pane-subtitle">試算技</span>
            <select
              className="ui-select"
              style={{ flex: 1, maxWidth: 'none' }}
              aria-label="試算アクション選択"
              value={currentActionKey}
              onChange={(e) => {
                const [casterId, actionId] = e.target.value.split('::');
                if (casterId && actionId) {
                  onSelectManualAction(casterId, actionId);
                }
              }}
            >
              {availableActions.map((opt) => (
                <option key={`${opt.casterId}::${opt.actionId}`} value={`${opt.casterId}::${opt.actionId}`}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>
          {isManualAction ? (
            <button type="button" className="btn btn-sm btn-warn" onClick={onResetAutoAction}>
              手動試算中（自動へ戻す）
            </button>
          ) : (
            <span className={`badge ${isAutoHit ? 'badge-success' : 'badge-muted'}`}>
              {isAutoHit ? '着弾自動フォーカス' : '待機試算'}
            </span>
          )}
        </div>

        <div className="formula-control-row" style={{ justifyContent: 'space-between' }}>
          <div className="segmented" role="group" aria-label="評価時点切替">
            <button
              type="button"
              className={`segmented-btn${evalMomentMode === 'auto' ? ' active' : ''}`}
              onClick={() => onChangeEvalMomentMode('auto')}
              title="着弾フレームは pri≤20（破核・マーク適用前）、非着弾フレームは F終了時を参照"
            >
              自動
            </button>
            <button
              type="button"
              className={`segmented-btn${evalMomentMode === 'hit_pri20' ? ' active' : ''}`}
              onClick={() => onChangeEvalMomentMode('hit_pri20')}
              title="常に pri≤20（ダメージ着弾瞬間）の状態で試算"
            >
              着弾時点 (pri≤20)
            </button>
            <button
              type="button"
              className={`segmented-btn${evalMomentMode === 'frame_end' ? ' active' : ''}`}
              onClick={() => onChangeEvalMomentMode('frame_end')}
              title="同フレームの破核・マーク・バフ適用後の状態で試算"
            >
              F終了時 (全pri)
            </button>
          </div>
          <span className="pane-subtitle">{evalMomentLabel}</span>
        </div>
      </div>

      {!breakdown ? (
        <div className="pane-subtitle" style={{ padding: '16px', textAlign: 'center' }}>
          試算可能な対象敵またはダメージアクションがありません。
        </div>
      ) : (
        <>
          {/* 総合倍率サマリ */}
          <div className="formula-summary">
            <div>
              <div className="pane-subtitle">総合実効倍率（基礎 {formatMultiplier(breakdown.baseMultiplier)}）</div>
              <div className="formula-total-val">
                {formatMultiplier(breakdown.totalEffectiveMultiplier)}
              </div>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '4px' }}>
              <span
                className={`badge ${
                  breakdown.mode === 'estimated_damage' ? 'badge-success' : 'badge-warning'
                }`}
              >
                {breakdown.mode === 'estimated_damage'
                  ? '推定ダメージモード'
                  : '実効倍率モード (防御未解析)'}
              </span>
              <span className="pane-subtitle">
                {resolveActorName(sim.dataset, breakdown.casterId)} / {breakdown.actionId}
              </span>
            </div>
          </div>

          {/* 乗区カード一覧 */}
          <div className="bucket-list">
            {breakdown.buckets.map((bucket) => {
              const activeEntries = bucket.entries.filter((e) => e.status === 'active');
              const hasMultipleSumActive = bucket.combine === 'sum' && activeEntries.length >= 2;
              const defaultOpen = bucket.entries.length > 0;
              const isCollapsed = collapsedMap[bucket.bucketId] ?? !defaultOpen;
              const isOpen = !isCollapsed;

              const primarySourceId =
                activeEntries[0]?.sourceUnitId ?? bucket.entries[0]?.sourceUnitId ?? null;
              const isCardHighlighted =
                hoveredSourceUnitId !== null &&
                bucket.entries.some((e) => e.sourceUnitId === hoveredSourceUnitId);

              return (
                <div
                  key={bucket.bucketId}
                  className={`bucket-card${isCardHighlighted ? ' is-highlighted' : ''}`}
                  onMouseEnter={() => {
                    if (primarySourceId) {
                      onHoverSource(primarySourceId);
                    }
                  }}
                  onMouseLeave={() => onHoverSource(null)}
                >
                  <button
                    type="button"
                    className="bucket-head"
                    onClick={() => toggleBucket(bucket.bucketId, isOpen)}
                    aria-expanded={isOpen}
                  >
                    <div className="header-group">
                      <span style={{ color: '#94a3b8', width: '12px' }}>{isOpen ? '▾' : '▸'}</span>
                      <strong style={{ fontSize: '0.84rem' }}>{bucket.label}</strong>
                      <span className="badge badge-muted">{COMBINE_LABELS[bucket.combine]}</span>
                      {bucket.entries.length > 0 && (
                        <span className="pane-subtitle">
                          有効 {activeEntries.length}/{bucket.entries.length}
                        </span>
                      )}
                    </div>
                    <strong
                      style={{
                        fontFamily: 'Consolas, monospace',
                        fontSize: '0.92rem',
                        color: bucket.effectiveValue > 1.0 ? '#34d399' : '#94a3b8',
                      }}
                    >
                      {formatMultiplier(bucket.effectiveValue)}
                    </strong>
                  </button>

                  {isOpen && (
                    <div className="bucket-entries">
                      {bucket.entries.length === 0 ? (
                        <div className="pane-subtitle" style={{ padding: '2px 4px' }}>
                          該当モディファイアなし（等倍 ×1.00）
                        </div>
                      ) : (
                        bucket.entries.map((entry, idx) => (
                          <div
                            key={`${bucket.bucketId}-${entry.sourceUnitId}-${entry.label}-${idx}`}
                            className={`entry-row status-${entry.status}`}
                            onMouseEnter={(e) => {
                              e.stopPropagation();
                              onHoverSource(entry.sourceUnitId);
                            }}
                            onMouseLeave={() => onHoverSource(null)}
                          >
                            <div className="entry-top">
                              <div className="header-group">
                                <span
                                  className={`badge ${
                                    entry.status === 'active'
                                      ? 'badge-success'
                                      : entry.status === 'discarded_by_max'
                                        ? 'badge-warning'
                                        : 'badge-muted'
                                  }`}
                                >
                                  {entry.status === 'active'
                                    ? '採用'
                                    : entry.status === 'discarded_by_max'
                                      ? 'MAX不採用'
                                      : '未発動'}
                                </span>
                                <span className="entry-label" style={{ fontWeight: 600 }}>
                                  {entry.label}
                                </span>
                                <span className="pane-subtitle">
                                  [{resolveActorName(sim.dataset, entry.sourceUnitId)}]
                                </span>
                              </div>
                              <div className="header-group">
                                <span className="entry-value">{formatPctSigned(entry.rawValue)}</span>
                                {entry.status === 'active' &&
                                  hasMultipleSumActive &&
                                  entry.effectiveGainPct !== undefined && (
                                    <span
                                      className="entry-dilution"
                                      title="同一加算乗区での加算希釈後の実質ダメージ伸び率"
                                    >
                                      実質 +{entry.effectiveGainPct.toFixed(2)}%
                                    </span>
                                  )}
                              </div>
                            </div>
                            {entry.reason && <div className="entry-reason">{entry.reason}</div>}
                          </div>
                        ))
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
