// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { useMemo, useState } from 'react';
import {
  buildBreakdownCausalTimeline,
  compareTimePoint,
  type BattleSnapshot,
  type EnemyDamageSummary,
  type SimulationTimeline,
} from '../engine/index.ts';
import type { CombineRule, DamageBreakdown } from '../schema/index.ts';
import { BreakdownCausalTimeline } from './BreakdownCausalTimeline.tsx';
import { formatShortTime } from './playback.ts';
import { useTooltip } from './TooltipLayer.tsx';
import type {
  CausalNodeHoverFocus,
  CommandCausalIndex,
  DamageActionOption,
  EvalMomentMode,
  FormulaHoverFocus,
  TimeDisplayMode,
  UiScale,
} from './types.ts';
import {
  formatCompactCausalTime,
  formatMultiplier,
  formatPctSigned,
  getTendencyColor,
  resolveActionLabel,
  resolveActorName,
} from './view_helpers.ts';

export interface FormulaInspectorProps {
  sim: SimulationTimeline;
  evalSnapshot: BattleSnapshot;
  causalIndex: CommandCausalIndex;
  breakdown: DamageBreakdown | null;
  enemyDamageSummary: EnemyDamageSummary | null;
  absF: number;
  subF: number;
  timeDisplayMode: TimeDisplayMode;
  uiScale: UiScale;
  selectedEnemyId: string;
  onSelectEnemy: (enemyId: string) => void;
  onJumpToHit: (absF: number, subF: number, enemyId: string) => void;
  onSeek: (absF: number, subF: number) => void;
  availableActions: readonly DamageActionOption[];
  activeCasterId: string;
  activeActionId: string;
  activeCommandId?: string;
  activeSeq?: number;
  isManualAction: boolean;
  isAutoHit: boolean;
  onSelectManualAction: (casterId: string, actionId: string) => void;
  onResetAutoAction: () => void;
  evalMomentMode: EvalMomentMode;
  evalMomentLabel: string;
  onChangeEvalMomentMode: (mode: EvalMomentMode) => void;
  hoveredSourceUnitId: string | null;
  onHoverSource: (unitId: string | null) => void;
  hoveredCommandId: string | null;
  onHoverCommand: (commandId: string | null) => void;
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
  causalIndex,
  breakdown,
  enemyDamageSummary,
  absF,
  subF,
  timeDisplayMode,
  uiScale,
  selectedEnemyId,
  onSelectEnemy,
  onJumpToHit,
  onSeek,
  availableActions,
  activeCasterId,
  activeActionId,
  activeCommandId,
  activeSeq,
  isManualAction,
  isAutoHit,
  onSelectManualAction,
  onResetAutoAction,
  evalMomentMode,
  evalMomentLabel,
  onChangeEvalMomentMode,
  hoveredSourceUnitId,
  onHoverSource,
  hoveredCommandId,
  onHoverCommand,
}: FormulaInspectorProps) {
  // 空バケットは初期折りたたみ、エントリ有りバケットは初期展開（ユーザー手動切替を保持）
  const [collapsedMap, setCollapsedMap] = useState<Record<string, boolean>>({});
  const [hoveredFormulaFocus, setHoveredFormulaFocus] = useState<FormulaHoverFocus | null>(null);
  const [hoveredCausalFocus, setHoveredCausalFocus] = useState<CausalNodeHoverFocus | null>(null);
  const tooltip = useTooltip();

  const causalTimeline = useMemo(() => {
    if (!breakdown) return null;
    return buildBreakdownCausalTimeline(sim, sim.dataset.rules, sim.dataset, breakdown, {
      commandId: isManualAction ? undefined : activeCommandId,
      seq: isManualAction ? undefined : activeSeq,
      evalMaxPriority: evalSnapshot.maxPriority,
    });
  }, [sim, breakdown, isManualAction, activeCommandId, activeSeq, evalSnapshot.maxPriority]);

  const enemySnap = evalSnapshot.enemies[selectedEnemyId];
  const currentActionKey = `${activeCasterId}::${activeActionId}`;
  const currentFrameHits = enemyDamageSummary?.hitsAtCurrentFrame ?? [];
  const currentFrameDelta = currentFrameHits.reduce((acc, h) => acc + h.effectiveMultiplier, 0);
  const allEnemyHits = enemyDamageSummary?.allHits ?? [];
  const totalTimelineMult = allEnemyHits.reduce((acc, h) => acc + h.effectiveMultiplier, 0);
  const hasResolvedEnemyStats =
    enemySnap?.stats !== undefined &&
    enemySnap.stats.hp !== null &&
    enemySnap.stats.def !== null &&
    enemySnap.stats.mdf !== null;

  const toggleBucket = (bucketId: string, currentlyOpen: boolean) => {
    setCollapsedMap((prev) => ({ ...prev, [bucketId]: currentlyOpen }));
  };

  // 全ヒット履歴に累積推移を付与（現在F以前は点灯、未来Fは薄字予定表示）
  let runningMult = 0;
  const hitHistoryRows = allEnemyHits.map((hit) => {
    runningMult += hit.effectiveMultiplier;
    const cmp = compareTimePoint({ abs_f: hit.absF, sub_f: hit.subF }, { abs_f: absF, sub_f: subF });
    return {
      hit,
      cumulativeAfter: runningMult,
      isCurrent: cmp === 0,
      isFuture: cmp > 0,
    };
  });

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
              {...tooltip.bind({
                title: '評価時点: 自動',
                lines: [
                  'ダメージ着弾フレームでは pri≤20（破核・マーク適用前）を参照',
                  '非着弾フレームではフレーム終了時の全効果反映状態を参照',
                ],
                accent: 'cyan',
              })}
            >
              自動
            </button>
            <button
              type="button"
              className={`segmented-btn${evalMomentMode === 'hit_pri20' ? ' active' : ''}`}
              onClick={() => onChangeEvalMomentMode('hit_pri20')}
              {...tooltip.bind({
                title: '評価時点: 着弾時点 (pri≤20)',
                lines: ['常に pri≤20（ダメージ着弾瞬間・同F破核/マーク適用前）で試算'],
                accent: 'amber',
              })}
            >
              着弾時点 (pri≤20)
            </button>
            <button
              type="button"
              className={`segmented-btn${evalMomentMode === 'frame_end' ? ' active' : ''}`}
              onClick={() => onChangeEvalMomentMode('frame_end')}
              {...tooltip.bind({
                title: '評価時点: F終了時 (全pri)',
                lines: ['同フレームの破核・マーク・バフ適用完了後の状態で試算'],
                accent: 'emerald',
              })}
            >
              F終了時 (全pri)
            </button>
          </div>
          <span className="pane-subtitle">{evalMomentLabel}</span>
        </div>
      </div>

      {/* 選択敵の累積ダメージ集計パネル */}
      {enemyDamageSummary && (
        <div className="cum-panel" aria-label="選択敵の累積ダメージ集計">
          <div className="cum-header">
            <div>
              <div className="pane-subtitle">
                選択敵の累積ダメージ集計（{enemySnap?.name ?? selectedEnemyId}）
              </div>
              <div className="cum-main-row">
                <span className="cum-total-val">
                  累積実効倍率: {enemyDamageSummary.totalEffectiveMultiplier.toFixed(2)}x
                </span>
                <span className="badge badge-dmg">{enemyDamageSummary.hitCount} Hit</span>
                {currentFrameHits.length > 0 && (
                  <span className="badge badge-dmg-mult">
                    当F +{currentFrameDelta.toFixed(2)}x
                  </span>
                )}
              </div>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '2px' }}>
              <span className={`badge ${hasResolvedEnemyStats ? 'badge-success' : 'badge-warning'}`}>
                {hasResolvedEnemyStats ? '推定ダメージ対応' : '防御未解析（実効倍率合算）'}
              </span>
              {allEnemyHits.length > 0 && (
                <span className="pane-subtitle">
                  全譜面合計: {totalTimelineMult.toFixed(2)}x ({allEnemyHits.length} Hit)
                </span>
              )}
            </div>
          </div>

          {/* 味方別ダメージ寄与バー */}
          <div className="cum-section">
            <div className="cum-section-title">味方別ダメージ寄与</div>
            {enemyDamageSummary.byCaster.length === 0 ? (
              <div className="pane-subtitle">
                現在フレームまでの着弾ダメージはまだありません（0.00x / 0 Hit）
              </div>
            ) : (
              <div className="contrib-list">
                {enemyDamageSummary.byCaster.map((c) => {
                  const convict = sim.dataset.convicts[c.casterId];
                  const barColor =
                    c.casterId === 'chief' ? '#eab308' : getTendencyColor(convict?.tendency);
                  return (
                    <div
                      key={c.casterId}
                      className={`contrib-row${hoveredSourceUnitId === c.casterId ? ' is-highlighted' : ''}`}
                      onMouseEnter={() => onHoverSource(c.casterId)}
                      onMouseLeave={() => onHoverSource(null)}
                    >
                      <div className="contrib-meta">
                        <span className="header-group">
                          <span className="legend-dot" style={{ background: barColor }} />
                          <strong>{resolveActorName(sim.dataset, c.casterId)}</strong>
                          <span className="pane-subtitle">({c.hitCount} Hit)</span>
                        </span>
                        <span className="contrib-val">
                          {c.totalEffectiveMultiplier.toFixed(2)}x ({c.sharePct.toFixed(1)}%)
                        </span>
                      </div>
                      <div className="contrib-bar-track">
                        <div
                          className="contrib-bar-fill"
                          style={{
                            width: `${Math.max(2, Math.min(100, c.sharePct))}%`,
                            background: barColor,
                          }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* ダメージ発生履歴リスト（クリックで該当フレームへ即ジャンプ） */}
          <div className="cum-section">
            <div className="cum-section-title">
              <span>ダメージ発生履歴（クリックで即ジャンプ）</span>
              <span className="pane-subtitle">
                消化 {enemyDamageSummary.hitCount}/{allEnemyHits.length} Hit
              </span>
            </div>
            {hitHistoryRows.length === 0 ? (
              <div className="pane-subtitle">この敵に対するダメージ着弾イベントはありません。</div>
            ) : (
              <div className="hit-history-list">
                {hitHistoryRows.map(({ hit, cumulativeAfter, isCurrent, isFuture }) => {
                  const convict = sim.dataset.convicts[hit.casterId];
                  const dotColor =
                    hit.casterId === 'chief' ? '#eab308' : getTendencyColor(convict?.tendency);
                  const timeStr = formatShortTime(
                    hit.absF,
                    hit.subF,
                    sim.timeLimitF,
                    sim.fps,
                    timeDisplayMode === 'frame' ? 'remaining' : timeDisplayMode
                  );
                  const causal = causalIndex.byCommandId.get(hit.commandId);
                  const delayF = causal ? hit.absF - causal.castAbsF : 0;
                  const isMultiHit = causal ? causal.hits.length > 1 : hit.seq > 1;
                  const isCausalLinked =
                    hoveredCommandId !== null && hoveredCommandId === hit.commandId;

                  const casterName = resolveActorName(sim.dataset, hit.casterId);
                  const actionName = resolveActionLabel(sim.dataset, hit.casterId, hit.actionId);
                  const hitRowTooltipLines = [
                    `着弾時刻: ${timeStr} (${hit.absF}F)`,
                    `倍率: +${hit.effectiveMultiplier.toFixed(2)}x → 累積 ${cumulativeAfter.toFixed(2)}x${
                      hit.isCoreBrokenAtHit ? ' [BREAK]' : ''
                    }`,
                  ];
                  if (causal && delayF > 0) {
                    hitRowTooltipLines.push(
                      `発動元: ${formatCompactCausalTime(
                        causal.castAbsF,
                        causal.castSubF,
                        sim.timeLimitF,
                        sim.fps,
                        timeDisplayMode
                      )} (${causal.castAbsF}F / +${delayF}F)`
                    );
                  }
                  hitRowTooltipLines.push('クリックで着弾フレームへ移動');

                  return (
                    <div
                      key={hit.hitId}
                      role="button"
                      tabIndex={0}
                      className={`hit-history-row${isCurrent ? ' is-current' : ''}${
                        isFuture ? ' is-future' : ''
                      }${isCausalLinked ? ' is-causal-linked' : ''}`}
                      onClick={() => onJumpToHit(hit.absF, hit.subF, hit.targetEnemyId)}
                      onKeyDown={(e) => {
                        if (
                          e.target === e.currentTarget &&
                          (e.key === 'Enter' || e.key === ' ')
                        ) {
                          e.preventDefault();
                          onJumpToHit(hit.absF, hit.subF, hit.targetEnemyId);
                        }
                      }}
                      onMouseEnter={() => {
                        onHoverSource(hit.casterId);
                        onHoverCommand(hit.commandId);
                      }}
                      onMouseLeave={() => {
                        onHoverSource(null);
                        onHoverCommand(null);
                      }}
                      {...tooltip.bind({
                        title: `${casterName}「${actionName}${
                          causal?.instanceLabel ? ` ${causal.instanceLabel}` : ''
                        }」${isMultiHit ? ` seq${hit.seq}` : ''}`,
                        lines: hitRowTooltipLines,
                        badge: 'DMG',
                        accent: 'dmg',
                      })}
                    >
                      <span className="hit-hist-time">
                        {timeStr}
                        <span className="hit-hist-frame"> ({hit.absF}F)</span>
                      </span>
                      <span className="hit-hist-actor">
                        <span className="legend-dot" style={{ background: dotColor }} />
                        <span>{casterName}</span>
                      </span>
                      <span className="hit-hist-skill">
                        <span className="hit-hist-skill-name">
                          {actionName}
                          {isMultiHit ? ` seq${hit.seq}` : ''}
                        </span>
                        {causal?.instanceLabel && (
                          <span
                            className="badge badge-causal-idx"
                            {...tooltip.bind(
                              {
                                title: `同一スキルの発動通し番号 (${causal.instanceLabel})`,
                                lines: ['同一キャラ・同一アクションの時系列順カウント'],
                                accent: 'cyan',
                              },
                              { stopPropagation: true, includeFocus: false }
                            )}
                          >
                            {causal.instanceLabel}
                          </span>
                        )}
                        {causal && delayF > 0 && (
                          <button
                            type="button"
                            className="causal-jump-chip is-cast-source"
                            onClick={(e) => {
                              e.stopPropagation();
                              onSeek(causal.castAbsF, causal.castSubF);
                            }}
                            {...tooltip.bind(
                              {
                                title: '発動元フレームへ直接ジャンプ',
                                lines: [
                                  `発動時刻: ${formatCompactCausalTime(
                                    causal.castAbsF,
                                    causal.castSubF,
                                    sim.timeLimitF,
                                    sim.fps,
                                    timeDisplayMode
                                  )} (${causal.castAbsF}F)`,
                                  `着弾までの遅延: +${delayF}F`,
                                ],
                                accent: 'cyan',
                              },
                              { stopPropagation: true }
                            )}
                          >
                            {formatCompactCausalTime(
                              causal.castAbsF,
                              causal.castSubF,
                              sim.timeLimitF,
                              sim.fps,
                              timeDisplayMode
                            )}
                            発 (+{delayF}F)
                          </button>
                        )}
                        {hit.isCoreBrokenAtHit && (
                          <span className="badge badge-info">BREAK</span>
                        )}
                        {isFuture && <span className="badge badge-muted">予定</span>}
                      </span>
                      <span className="hit-hist-nums">
                        <strong className="hit-hist-delta">
                          +{hit.effectiveMultiplier.toFixed(2)}x
                        </strong>
                        <span className="hit-hist-cum">→ {cumulativeAfter.toFixed(2)}x</span>
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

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

          {/* 選択ヒット専用・依存因果ミニタイムライン（折りたたみトグル付き・既定展開） */}
          {causalTimeline && (
            <BreakdownCausalTimeline
              sim={sim}
              causalTimeline={causalTimeline}
              causalIndex={causalIndex}
              timeDisplayMode={timeDisplayMode}
              uiScale={uiScale}
              hoveredSourceUnitId={hoveredSourceUnitId}
              hoveredCommandId={hoveredCommandId}
              hoveredFormulaFocus={hoveredFormulaFocus}
              onSeek={onSeek}
              onHoverSource={onHoverSource}
              onHoverCommand={onHoverCommand}
              onHoverCausalFocus={setHoveredCausalFocus}
            />
          )}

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
              const isCausalCardHit =
                hoveredCausalFocus !== null &&
                hoveredCausalFocus.bucketIds.includes(bucket.bucketId);
              const isCardHighlighted =
                isCausalCardHit ||
                (hoveredSourceUnitId !== null &&
                  hoveredCausalFocus === null &&
                  bucket.entries.some((e) => e.sourceUnitId === hoveredSourceUnitId));

              return (
                <div
                  key={bucket.bucketId}
                  className={`bucket-card${isCardHighlighted ? ' is-highlighted' : ''}${
                    isCausalCardHit ? ' is-causal-focused' : ''
                  }`}
                  onMouseEnter={() => {
                    setHoveredFormulaFocus({ bucketId: bucket.bucketId });
                    if (primarySourceId) {
                      onHoverSource(primarySourceId);
                    }
                  }}
                  onMouseLeave={() => {
                    setHoveredFormulaFocus(null);
                    onHoverSource(null);
                    onHoverCommand(null);
                  }}
                >
                  <button
                    type="button"
                    className="bucket-head"
                    onClick={() => toggleBucket(bucket.bucketId, isOpen)}
                    aria-expanded={isOpen}
                  >
                    <div className="header-group">
                      <span style={{ color: '#94a3b8', width: '0.9rem' }}>{isOpen ? '▾' : '▸'}</span>
                      <strong className="bucket-title">{bucket.label}</strong>
                      <span className="badge badge-muted">{COMBINE_LABELS[bucket.combine]}</span>
                      {bucket.entries.length > 0 && (
                        <span className="pane-subtitle">
                          有効 {activeEntries.length}/{bucket.entries.length}
                        </span>
                      )}
                    </div>
                    <strong
                      className="bucket-mult"
                      style={{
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
                        bucket.entries.map((entry, idx) => {
                          const entryDepCmdId =
                            entry.dependencies?.find((d) => d.commandId !== undefined)?.commandId ??
                            null;
                          const isEntryCausalFocused =
                            hoveredCausalFocus !== null &&
                            hoveredCausalFocus.bucketIds.includes(bucket.bucketId) &&
                            hoveredCausalFocus.entryLabels.includes(entry.label);

                          return (
                            <div
                              key={`${bucket.bucketId}-${entry.sourceUnitId}-${entry.label}-${idx}`}
                              className={`entry-row status-${entry.status}${
                                isEntryCausalFocused ? ' is-causal-focused' : ''
                              }`}
                              onMouseEnter={(e) => {
                                e.stopPropagation();
                                setHoveredFormulaFocus({
                                  bucketId: bucket.bucketId,
                                  entryLabel: entry.label,
                                  sourceUnitId: entry.sourceUnitId,
                                });
                                onHoverSource(entry.sourceUnitId);
                                if (entryDepCmdId) {
                                  onHoverCommand(entryDepCmdId);
                                }
                              }}
                              onMouseLeave={() => {
                                setHoveredFormulaFocus({ bucketId: bucket.bucketId });
                                onHoverSource(null);
                                onHoverCommand(null);
                              }}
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
                                    {...tooltip.bind(
                                      {
                                        title:
                                          entry.status === 'active'
                                            ? '採用中モディファイア'
                                            : entry.status === 'discarded_by_max'
                                              ? 'MAX 参照により不採用'
                                              : '条件未達により未発動',
                                        lines: [
                                          `${entry.label} (${formatPctSigned(entry.rawValue)})`,
                                          ...(entry.reason ? [`理由: ${entry.reason}`] : []),
                                        ],
                                        accent:
                                          entry.status === 'active'
                                            ? 'emerald'
                                            : entry.status === 'discarded_by_max'
                                              ? 'amber'
                                              : 'cyan',
                                      },
                                      { stopPropagation: true, includeFocus: false }
                                    )}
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
                                  <span className="entry-value">
                                    {formatPctSigned(entry.rawValue)}
                                  </span>
                                  {entry.status === 'active' &&
                                    hasMultipleSumActive &&
                                    entry.effectiveGainPct !== undefined && (
                                      <span
                                        className="entry-dilution"
                                        {...tooltip.bind(
                                          {
                                            title: `加算希釈後の実質伸び率 (+${entry.effectiveGainPct.toFixed(2)}%)`,
                                            lines: [
                                              `名目値: ${formatPctSigned(entry.rawValue)}`,
                                              '同一加算 (sum) 乗区の他バフを含めた実質的な最終ダメージ増加割合',
                                            ],
                                            accent: 'amber',
                                          },
                                          { stopPropagation: true, includeFocus: false }
                                        )}
                                      >
                                        実質 +{entry.effectiveGainPct.toFixed(2)}%
                                      </span>
                                    )}
                                </div>
                              </div>
                              {entry.reason && <div className="entry-reason">{entry.reason}</div>}
                            </div>
                          );
                        })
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
