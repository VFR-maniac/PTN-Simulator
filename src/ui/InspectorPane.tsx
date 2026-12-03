// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import type {
  BattleSnapshot,
  EnemyDamageSummary,
  LintDiagnostic,
  SimulationTimeline,
} from '../engine/index.ts';
import type { DamageBreakdown } from '../schema/index.ts';
import { FormulaInspector } from './FormulaInspector.tsx';
import { formatShortTime } from './playback.ts';
import { useTooltip } from './TooltipLayer.tsx';
import type {
  CommandCausalIndex,
  DamageActionOption,
  EvalMomentMode,
  InspectorTab,
  LogRow,
  PhaseFlowGroup,
  ResolutionMode,
  TimeDisplayMode,
  UiScale,
} from './types.ts';
import {
  countLintBySeverity,
  formatCompactCausalTime,
  getTendencyColor,
} from './view_helpers.ts';

export interface InspectorPaneProps {
  sim: SimulationTimeline;
  evalSnapshot: BattleSnapshot;
  causalIndex: CommandCausalIndex;
  activeTab: InspectorTab;
  onSelectTab: (tab: InspectorTab) => void;
  absF: number;
  subF: number;
  timeDisplayMode: TimeDisplayMode;
  uiScale: UiScale;
  resolutionMode: ResolutionMode;
  showAllMoves: boolean;
  filteredLogRows: readonly LogRow[];
  phaseFlowGroups: readonly PhaseFlowGroup[];
  diagnostics: readonly LintDiagnostic[];
  onSeek: (absF: number, subF: number) => void;
  // FormulaInspector 用
  breakdown: DamageBreakdown | null;
  enemyDamageSummary: EnemyDamageSummary | null;
  selectedEnemyId: string;
  onSelectEnemy: (enemyId: string) => void;
  onJumpToHit: (absF: number, subF: number, enemyId: string) => void;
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

export function InspectorPane({
  sim,
  evalSnapshot,
  causalIndex,
  activeTab,
  onSelectTab,
  absF,
  subF,
  timeDisplayMode,
  uiScale,
  resolutionMode,
  showAllMoves,
  filteredLogRows,
  phaseFlowGroups,
  diagnostics,
  onSeek,
  breakdown,
  enemyDamageSummary,
  selectedEnemyId,
  onSelectEnemy,
  onJumpToHit,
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
}: InspectorPaneProps) {
  const tooltip = useTooltip();
  const lintCounts = countLintBySeverity(diagnostics);
  const lintBadgeClass =
    lintCounts.error > 0
      ? 'badge-error'
      : lintCounts.warning > 0
        ? 'badge-warning'
        : lintCounts.info > 0
          ? 'badge-info'
          : 'badge-muted';

  return (
    <section className="pane" aria-label="詳細インスペクタ">
      <div className="tab-bar" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'log'}
          className={`tab-btn${activeTab === 'log' ? ' active' : ''}`}
          onClick={() => onSelectTab('log')}
        >
          <span>{resolutionMode === 1 ? 'かんたんフロー' : 'ログ'}</span>
          <span className="badge badge-muted">
            {resolutionMode === 1
              ? phaseFlowGroups.reduce((acc, g) => acc + g.cards.length, 0)
              : filteredLogRows.length}
          </span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'lint'}
          className={`tab-btn${activeTab === 'lint' ? ' active' : ''}`}
          onClick={() => onSelectTab('lint')}
        >
          <span>警告</span>
          <span className={`badge ${lintBadgeClass}`}>{diagnostics.length}</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'formula'}
          className={`tab-btn${activeTab === 'formula' ? ' active' : ''}`}
          onClick={() => onSelectTab('formula')}
        >
          <span>計算式</span>
          {breakdown && (
            <span className="badge badge-info">×{breakdown.totalEffectiveMultiplier.toFixed(2)}</span>
          )}
        </button>
      </div>

      <div className="inspector-body">
        {/* [ログ] タブ: 解像度1は phase 別手順カード、解像度2/3は時刻・アクター・アクション一覧 */}
        {activeTab === 'log' && (
          <>
            {resolutionMode === 1 ? (
              <div>
                <div className="pane-subtitle" style={{ marginBottom: '8px' }}>
                  初級者ビュー（フェーズ別の操作手順と前提関係・メモを表示。カードクリックで盤面移動）
                </div>
                {phaseFlowGroups.length === 0 ? (
                  <div className="pane-subtitle">表示対象のコマンドがありません。</div>
                ) : (
                  phaseFlowGroups.map((group) => (
                    <div key={group.phase} className="flow-group">
                      <div className="flow-phase-header">
                        <span>◆ {group.phase}</span>
                        <span className="badge badge-muted">{group.cards.length} 手</span>
                      </div>
                      {group.cards.map((card) => {
                        const isCurrent =
                          card.command.input_f === absF && card.command.sub_f === subF;
                        const isCausalLinked =
                          hoveredCommandId !== null && hoveredCommandId === card.command.id;
                        const causal = causalIndex.byCommandId.get(card.command.id);
                        const delayedHits = causal
                          ? causal.hits.filter((h) => h.delayF > 0)
                          : [];
                        const firstDelayed = delayedHits[0];
                        const timeLabel = formatShortTime(
                          card.command.input_f,
                          card.command.sub_f,
                          sim.timeLimitF,
                          sim.fps,
                          timeDisplayMode === 'frame' ? 'remaining' : timeDisplayMode
                        );
                        return (
                          <div
                            key={card.command.id}
                            role="button"
                            tabIndex={0}
                            className={`flow-card${isCurrent ? ' is-current' : ''}${
                              isCausalLinked ? ' is-causal-linked' : ''
                            }`}
                            onClick={() => onSeek(card.command.input_f, card.command.sub_f)}
                            onKeyDown={(e) => {
                              if (
                                e.target === e.currentTarget &&
                                (e.key === 'Enter' || e.key === ' ')
                              ) {
                                e.preventDefault();
                                onSeek(card.command.input_f, card.command.sub_f);
                              }
                            }}
                            onMouseEnter={() => {
                              onHoverSource(card.command.actor);
                              onHoverCommand(card.command.id);
                            }}
                            onMouseLeave={() => {
                              onHoverSource(null);
                              onHoverCommand(null);
                            }}
                          >
                            <div className="flow-card-head">
                              <div className="header-group">
                                <span className="badge badge-info">#{card.order}</span>
                                <span
                                  className="legend-dot"
                                  style={{ background: getTendencyColor(card.tendency) }}
                                />
                                <strong>{card.actorName}</strong>
                                <span>{card.actionLabel}</span>
                                {causal?.instanceLabel && (
                                  <span className="badge badge-causal-idx">
                                    {causal.instanceLabel}
                                  </span>
                                )}
                                {card.isCancel && (
                                  <span className="badge badge-cancel">モーキャン</span>
                                )}
                                {card.command.tier === 'frame_perfect' && (
                                  <span className="badge badge-warning">精密タイミング</span>
                                )}
                              </div>
                              <span className="log-time">{timeLabel}</span>
                            </div>

                            {firstDelayed && (
                              <div className="header-group">
                                <button
                                  type="button"
                                  className="causal-jump-chip is-hit-target"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onSeek(firstDelayed.hitAbsF, firstDelayed.hitSubF);
                                  }}
                                  {...tooltip.bind(
                                    {
                                      title: '着弾フレームへ直接ジャンプ',
                                      lines: delayedHits.map(
                                        (h) =>
                                          `seq${h.seq}: ${formatCompactCausalTime(
                                            h.hitAbsF,
                                            h.hitSubF,
                                            sim.timeLimitF,
                                            sim.fps,
                                            timeDisplayMode === 'frame'
                                              ? 'remaining'
                                              : timeDisplayMode
                                          )} (+${h.delayF}F / ${h.hitAbsF}F)`
                                      ),
                                      accent: 'amber',
                                    },
                                    { stopPropagation: true }
                                  )}
                                >
                                  →{' '}
                                  {formatCompactCausalTime(
                                    firstDelayed.hitAbsF,
                                    firstDelayed.hitSubF,
                                    sim.timeLimitF,
                                    sim.fps,
                                    timeDisplayMode === 'frame' ? 'remaining' : timeDisplayMode
                                  )}
                                  着 (+{firstDelayed.delayF}F
                                  {delayedHits.length > 1 ? `・${delayedHits.length}段` : ''})
                                </button>
                              </div>
                            )}

                            {card.targetLabel !== '—' && (
                              <div className="log-target">対象: {card.targetLabel}</div>
                            )}

                            {card.dependencyLabels.length > 0 && (
                              <div className="flow-deps">
                                <span>前提:</span>
                                {card.dependencyLabels.map((dep) => (
                                  <span key={dep} className="badge badge-warning">
                                    → {dep}
                                  </span>
                                ))}
                              </div>
                            )}

                            {card.command.memo && (
                              <div className="log-memo">{card.command.memo}</div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  ))
                )}
              </div>
            ) : (
              <div>
                <div
                  className="header-row pane-subtitle"
                  style={{ marginBottom: '0.45rem' }}
                >
                  <span>
                    移動表示: {showAllMoves ? '全移動表示（reposition含む）' : 'モーキャンのみ（通常移動は非表示）'}
                  </span>
                  <span>行クリックで即時シーク</span>
                </div>

                <div className="log-list">
                  {filteredLogRows.map((row) => {
                    const isCurrent = row.abs_f === absF && row.sub_f === subF;
                    const isCausalLinked =
                      hoveredCommandId !== null &&
                      row.commandId !== undefined &&
                      row.commandId === hoveredCommandId;
                    const causal = row.commandId
                      ? causalIndex.byCommandId.get(row.commandId)
                      : undefined;
                    const rowDelayF =
                      causal && (row.kind === 'hit' || row.kind === 'core_break_start')
                        ? row.abs_f - causal.castAbsF
                        : 0;
                    const delayedHitsForCommand =
                      causal && row.kind === 'command'
                        ? causal.hits.filter((h) => h.delayF > 0)
                        : [];
                    const firstDelayedHit = delayedHitsForCommand[0];
                    const delayedHitTooltipLines = delayedHitsForCommand.map(
                      (h) =>
                        `seq${h.seq}: ${formatCompactCausalTime(
                          h.hitAbsF,
                          h.hitSubF,
                          sim.timeLimitF,
                          sim.fps,
                          timeDisplayMode
                        )} (+${h.delayF}F / ${h.hitAbsF}F)`
                    );

                    return (
                      <div
                        key={row.id}
                        role="button"
                        tabIndex={0}
                        className={`log-row${isCurrent ? ' is-current' : ''}${
                          row.isCancel ? ' is-cancel' : ''
                        }${row.kind === 'hit' ? ' is-hit' : ''}${
                          row.isDamageHit ? ' is-dmg-hit' : ''
                        }${isCausalLinked ? ' is-causal-linked' : ''}`}
                        onClick={() => onSeek(row.abs_f, row.sub_f)}
                        onKeyDown={(e) => {
                          if (
                            e.target === e.currentTarget &&
                            (e.key === 'Enter' || e.key === ' ')
                          ) {
                            e.preventDefault();
                            onSeek(row.abs_f, row.sub_f);
                          }
                        }}
                        onMouseEnter={() => {
                          onHoverSource(row.actorId);
                          onHoverCommand(row.commandId ?? null);
                        }}
                        onMouseLeave={() => {
                          onHoverSource(null);
                          onHoverCommand(null);
                        }}
                      >
                        <span className="log-time">
                          {formatShortTime(
                            row.abs_f,
                            row.sub_f,
                            sim.timeLimitF,
                            sim.fps,
                            timeDisplayMode
                          )}
                        </span>
                        <span
                          className="log-actor"
                          {...tooltip.bind(
                            { title: row.actorName, lines: [`ID: ${row.actorId}`] },
                            { stopPropagation: true, includeFocus: false }
                          )}
                        >
                          {row.actorName}
                        </span>
                        <div className="log-detail">
                          <div className="log-action-line">
                            <span
                              style={{
                                fontWeight: row.kind === 'command' || row.isDamageHit ? 700 : 500,
                              }}
                            >
                              {row.actionLabel}
                            </span>
                            {row.instanceLabel && (
                              <span
                                className="badge badge-causal-idx"
                                {...tooltip.bind(
                                  {
                                    title: `同一スキルの発動通し番号 (${row.instanceLabel})`,
                                    lines: ['同一キャラ・同一アクションの時系列順カウント'],
                                    accent: 'cyan',
                                  },
                                  { stopPropagation: true, includeFocus: false }
                                )}
                              >
                                {row.instanceLabel}
                              </span>
                            )}
                            {row.isCancel && <span className="badge badge-cancel">モーキャン</span>}
                            {row.isMove && row.purpose === 'reposition' && (
                              <span className="badge badge-muted">通常移動</span>
                            )}
                            {row.detailBadge && (
                              <span
                                className={`badge ${
                                  row.detailBadge === 'BREAK'
                                    ? 'badge-info'
                                    : row.detailBadge === 'CORE' || row.detailBadge === 'コア露出'
                                      ? 'badge-warning'
                                      : row.detailBadge === 'DMG'
                                        ? 'badge-dmg'
                                        : 'badge-muted'
                                }`}
                              >
                                {row.detailBadge}
                              </span>
                            )}
                            {row.isDamageHit && row.effectiveMultiplier !== undefined && (
                              <span
                                className="badge badge-dmg-mult"
                                {...tooltip.bind(
                                  {
                                    title: `実効倍率 ×${row.effectiveMultiplier.toFixed(2)}`,
                                    lines: [
                                      '着弾時点 (pri≤20) のスナップショットで事前算出済み',
                                      '行クリックで該当フレームへ移動します',
                                    ],
                                    accent: 'dmg',
                                  },
                                  { stopPropagation: true, includeFocus: false }
                                )}
                              >
                                ×{row.effectiveMultiplier.toFixed(2)}
                                {row.damageHitCount && row.damageHitCount > 1
                                  ? ` (${row.damageHitCount}体)`
                                  : ''}
                              </span>
                            )}
                            {/* 着弾行 → 発動元フレームへのワンクリックジャンプチップ */}
                            {causal && rowDelayF > 0 && (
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
                                      `着弾までの遅延: +${rowDelayF}F`,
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
                                発 (+{rowDelayF}F)
                              </button>
                            )}
                            {/* コマンド発動行 → 遅延着弾フレームへのワンクリックジャンプチップ */}
                            {firstDelayedHit && (
                              <button
                                type="button"
                                className="causal-jump-chip is-hit-target"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onSeek(firstDelayedHit.hitAbsF, firstDelayedHit.hitSubF);
                                }}
                                {...tooltip.bind(
                                  {
                                    title: '着弾フレームへ直接ジャンプ',
                                    lines: delayedHitTooltipLines,
                                    accent: 'amber',
                                  },
                                  { stopPropagation: true }
                                )}
                              >
                                →{' '}
                                {formatCompactCausalTime(
                                  firstDelayedHit.hitAbsF,
                                  firstDelayedHit.hitSubF,
                                  sim.timeLimitF,
                                  sim.fps,
                                  timeDisplayMode
                                )}
                                着 (+{firstDelayedHit.delayF}F
                                {delayedHitsForCommand.length > 1
                                  ? `・${delayedHitsForCommand.length}段`
                                  : ''}
                                )
                              </button>
                            )}
                            {row.targetLabel !== '—' && (
                              <span className="log-target">@ {row.targetLabel}</span>
                            )}
                          </div>
                          {row.memo && <div className="log-memo">{row.memo}</div>}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </>
        )}

        {/* [警告] タブ */}
        {activeTab === 'lint' && (
          <div>
            {diagnostics.length === 0 ? (
              <div style={{ padding: '16px', textAlign: 'center', color: '#34d399' }}>
                リント警告・エラーはありません（全タイミング整合チェック合格）
              </div>
            ) : (
              diagnostics.map((diag, idx) => (
                <button
                  key={`${diag.code}-${diag.commandId}-${diag.abs_f}-${idx}`}
                  type="button"
                  className={`lint-card sev-${diag.severity}`}
                  onClick={() => onSeek(diag.abs_f, diag.sub_f)}
                  onMouseEnter={() => {
                    if (diag.actor) onHoverSource(diag.actor);
                    if (diag.commandId) onHoverCommand(diag.commandId);
                  }}
                  onMouseLeave={() => {
                    onHoverSource(null);
                    onHoverCommand(null);
                  }}
                >
                  <div className="lint-head">
                    <span
                      className={`badge ${
                        diag.severity === 'error'
                          ? 'badge-error'
                          : diag.severity === 'warning'
                            ? 'badge-warning'
                            : 'badge-info'
                      }`}
                    >
                      {diag.severity.toUpperCase()}
                    </span>
                    <span className="log-time">
                      {formatShortTime(
                        diag.abs_f,
                        diag.sub_f,
                        sim.timeLimitF,
                        sim.fps,
                        timeDisplayMode
                      )}
                    </span>
                    <span className="lint-code">{diag.code}</span>
                  </div>
                  <div style={{ wordBreak: 'break-word' }}>{diag.message}</div>
                </button>
              ))
            )}
          </div>
        )}

        {/* [計算式] タブ */}
        {activeTab === 'formula' && (
          <FormulaInspector
            sim={sim}
            evalSnapshot={evalSnapshot}
            causalIndex={causalIndex}
            breakdown={breakdown}
            enemyDamageSummary={enemyDamageSummary}
            absF={absF}
            subF={subF}
            timeDisplayMode={timeDisplayMode}
            uiScale={uiScale}
            selectedEnemyId={selectedEnemyId}
            onSelectEnemy={onSelectEnemy}
            onJumpToHit={onJumpToHit}
            onSeek={onSeek}
            availableActions={availableActions}
            activeCasterId={activeCasterId}
            activeActionId={activeActionId}
            activeCommandId={activeCommandId}
            activeSeq={activeSeq}
            isManualAction={isManualAction}
            isAutoHit={isAutoHit}
            onSelectManualAction={onSelectManualAction}
            onResetAutoAction={onResetAutoAction}
            evalMomentMode={evalMomentMode}
            evalMomentLabel={evalMomentLabel}
            onChangeEvalMomentMode={onChangeEvalMomentMode}
            hoveredSourceUnitId={hoveredSourceUnitId}
            onHoverSource={onHoverSource}
            hoveredCommandId={hoveredCommandId}
            onHoverCommand={onHoverCommand}
          />
        )}
      </div>
    </section>
  );
}
