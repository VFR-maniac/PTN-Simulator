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
import type {
  DamageActionOption,
  EvalMomentMode,
  InspectorTab,
  LogRow,
  PhaseFlowGroup,
  ResolutionMode,
  TimeDisplayMode,
} from './types.ts';
import { countLintBySeverity, getTendencyColor } from './view_helpers.ts';

export interface InspectorPaneProps {
  sim: SimulationTimeline;
  evalSnapshot: BattleSnapshot;
  activeTab: InspectorTab;
  onSelectTab: (tab: InspectorTab) => void;
  absF: number;
  subF: number;
  timeDisplayMode: TimeDisplayMode;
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

export function InspectorPane({
  sim,
  evalSnapshot,
  activeTab,
  onSelectTab,
  absF,
  subF,
  timeDisplayMode,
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
  isManualAction,
  isAutoHit,
  onSelectManualAction,
  onResetAutoAction,
  evalMomentMode,
  evalMomentLabel,
  onChangeEvalMomentMode,
  hoveredSourceUnitId,
  onHoverSource,
}: InspectorPaneProps) {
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
                        const timeLabel = formatShortTime(
                          card.command.input_f,
                          card.command.sub_f,
                          sim.timeLimitF,
                          sim.fps,
                          timeDisplayMode === 'frame' ? 'remaining' : timeDisplayMode
                        );
                        return (
                          <button
                            key={card.command.id}
                            type="button"
                            className={`flow-card${isCurrent ? ' is-current' : ''}`}
                            onClick={() => onSeek(card.command.input_f, card.command.sub_f)}
                            onMouseEnter={() => onHoverSource(card.command.actor)}
                            onMouseLeave={() => onHoverSource(null)}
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
                                {card.isCancel && (
                                  <span className="badge badge-cancel">モーキャン</span>
                                )}
                                {card.command.tier === 'frame_perfect' && (
                                  <span className="badge badge-warning">精密タイミング</span>
                                )}
                              </div>
                              <span className="log-time">{timeLabel}</span>
                            </div>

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
                          </button>
                        );
                      })}
                    </div>
                  ))
                )}
              </div>
            ) : (
              <div>
                <div
                  className="header-row"
                  style={{ marginBottom: '6px', fontSize: '0.75rem', color: '#98a9c7' }}
                >
                  <span>
                    移動表示: {showAllMoves ? '全移動表示（reposition含む）' : 'モーキャンのみ（通常移動は非表示）'}
                  </span>
                  <span>行クリックで即時シーク</span>
                </div>

                <div className="log-list">
                  {filteredLogRows.map((row) => {
                    const isCurrent = row.abs_f === absF && row.sub_f === subF;
                    return (
                      <button
                        key={row.id}
                        type="button"
                        className={`log-row${isCurrent ? ' is-current' : ''}${
                          row.isCancel ? ' is-cancel' : ''
                        }${row.kind === 'hit' ? ' is-hit' : ''}${
                          row.isDamageHit ? ' is-dmg-hit' : ''
                        }`}
                        onClick={() => onSeek(row.abs_f, row.sub_f)}
                        onMouseEnter={() => onHoverSource(row.actorId)}
                        onMouseLeave={() => onHoverSource(null)}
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
                        <span className="log-actor" title={row.actorName}>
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
                                title="着弾時点 (pri≤20) で算出済みの実効倍率"
                              >
                                ×{row.effectiveMultiplier.toFixed(2)}
                                {row.damageHitCount && row.damageHitCount > 1
                                  ? ` (${row.damageHitCount}体)`
                                  : ''}
                              </span>
                            )}
                            {row.targetLabel !== '—' && (
                              <span className="log-target">@ {row.targetLabel}</span>
                            )}
                          </div>
                          {row.memo && <div className="log-memo">{row.memo}</div>}
                        </div>
                      </button>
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
                  }}
                  onMouseLeave={() => onHoverSource(null)}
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
            breakdown={breakdown}
            enemyDamageSummary={enemyDamageSummary}
            absF={absF}
            subF={subF}
            timeDisplayMode={timeDisplayMode}
            selectedEnemyId={selectedEnemyId}
            onSelectEnemy={onSelectEnemy}
            onJumpToHit={onJumpToHit}
            availableActions={availableActions}
            activeCasterId={activeCasterId}
            activeActionId={activeActionId}
            isManualAction={isManualAction}
            isAutoHit={isAutoHit}
            onSelectManualAction={onSelectManualAction}
            onResetAutoAction={onResetAutoAction}
            evalMomentMode={evalMomentMode}
            evalMomentLabel={evalMomentLabel}
            onChangeEvalMomentMode={onChangeEvalMomentMode}
            hoveredSourceUnitId={hoveredSourceUnitId}
            onHoverSource={onHoverSource}
          />
        )}
      </div>
    </section>
  );
}
