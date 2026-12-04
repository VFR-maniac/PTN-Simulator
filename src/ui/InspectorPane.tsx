// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { useState } from 'react';
import {
  getCurrentWaveAt,
  resolveWaveDisplayName,
  type BattleSnapshot,
  type EnemyDamageSummary,
  type LintDiagnostic,
  type SimulationTimeline,
} from '../engine/index.ts';
import { useLocale } from '../i18n/LocaleContext.tsx';
import type { ChartFile, DamageBreakdown, RosterFile } from '../schema/index.ts';
import type { CommandUpdatePatch } from './chart_editor.ts';
import { CommandEditorPane } from './CommandEditorPane.tsx';
import { FormulaInspector } from './FormulaInspector.tsx';
import { formatShortTime } from './playback.ts';
import type { OwnershipState } from './ownership_store.ts';
import type { RosterUnitParamsPatch } from './roster_editor.ts';
import { RosterEditorPane } from './RosterEditorPane.tsx';
import { useTooltip } from './TooltipLayer.tsx';
import type {
  CommandCausalIndex,
  CrimebrandFinderPresetRequest,
  DamageActionOption,
  EvalMomentMode,
  InspectorTab,
  LogRow,
  PhaseFlowCard,
  PhaseFlowGroup,
  PhaseFlowMilestone,
  ResolutionMode,
  RosterSubView,
  TimeDisplayMode,
  UiScale,
} from './types.ts';
import {
  countLintBySeverity,
  formatCompactCausalTime,
  formatWaveAdvanceReason,
  formatWaveCumulativeLossLabel,
  formatWaveLossLabel,
  getTendencyColor,
  getWaveAdvanceReasonIcon,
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
  // CommandEditorPane 用
  draftChart: ChartFile;
  maxFrame: number;
  isEditMode: boolean;
  isDirty: boolean;
  onEnableEditMode: () => void;
  selectedCommandId: string | null;
  onSelectCommand: (commandId: string | null) => void;
  activeEditorActorId?: string | null;
  explicitCommandSelectSeq?: number;
  onUpdateCommand: (commandId: string, patch: CommandUpdatePatch) => void;
  onDuplicateCommand: (commandId: string) => void;
  onDeleteCommand: (commandId: string) => void;
  onSetEnemyDefeat: (enemyId: string, absF: number | null) => void;
  onSetWaveClear: (waveId: string, absF: number | null) => void;
  isPickingTile: boolean;
  onTogglePickTile: () => void;
  activePotestasId: string;
  defaultPotestasId: string;
  onSelectPotestas: (potestasId: string) => void;
  // RosterEditorPane 用
  draftRoster: RosterFile;
  isRosterDirty: boolean;
  canUndoRoster: boolean;
  canRedoRoster: boolean;
  onUndoRoster: () => void;
  onRedoRoster: () => void;
  onResetRoster: () => void;
  onCopyRosterYaml: () => void;
  rosterYamlCopied: boolean;
  onDownloadRosterYaml: () => void;
  onUpdateRosterUnitParams: (unitId: string, patch: RosterUnitParamsPatch) => void;
  onSetAllSkillLevels: (unitId: string, level: number) => void;
  onSetRosterUnitAssist: (unitId: string, isAssist: boolean) => void;
  onEquipCrimebrand: (unitId: string, crimebrandId: string) => void;
  onUnequipCrimebrand: (unitId: string, crimebrandId: string) => void;
  onTransferCrimebrand: (toUnitId: string, crimebrandId: string) => void;
  onReplaceUnitCrimebrands: (unitId: string, crimebrandIds: readonly string[]) => void;
  onReplaceUnitCrimebrandsWithTransfer: (unitId: string, crimebrandIds: readonly string[]) => void;
  ownershipState: OwnershipState;
  onToggleCrimebrandOwned: (crimebrandId: string) => void;
  onToggleConvictOwned: (convictId: string) => void;
  onResetUnownedCrimebrands: () => void;
  rosterSubView: RosterSubView;
  onChangeRosterSubView: (subView: RosterSubView) => void;
  finderPresetRequest?: CrimebrandFinderPresetRequest | null;
  onOpenCrimebrandFinderForHit: (params: {
    unitId: string;
    enemyId: string;
    absF: number;
    subF: number;
    casterId: string;
    actionId: string;
    commandId?: string;
    stepIndex?: number;
    maxPriority?: number;
  }) => void;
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
  draftChart,
  maxFrame,
  isEditMode,
  isDirty,
  onEnableEditMode,
  selectedCommandId,
  onSelectCommand,
  activeEditorActorId = null,
  explicitCommandSelectSeq = 0,
  onUpdateCommand,
  onDuplicateCommand,
  onDeleteCommand,
  onSetEnemyDefeat,
  onSetWaveClear,
  isPickingTile,
  onTogglePickTile,
  activePotestasId,
  defaultPotestasId,
  onSelectPotestas,
  draftRoster,
  isRosterDirty,
  canUndoRoster,
  canRedoRoster,
  onUndoRoster,
  onRedoRoster,
  onResetRoster,
  onCopyRosterYaml,
  rosterYamlCopied,
  onDownloadRosterYaml,
  onUpdateRosterUnitParams,
  onSetAllSkillLevels,
  onSetRosterUnitAssist,
  onEquipCrimebrand,
  onUnequipCrimebrand,
  onTransferCrimebrand,
  onReplaceUnitCrimebrands,
  onReplaceUnitCrimebrandsWithTransfer,
  ownershipState,
  onToggleCrimebrandOwned,
  onToggleConvictOwned,
  onResetUnownedCrimebrands,
  rosterSubView,
  onChangeRosterSubView,
  finderPresetRequest,
  onOpenCrimebrandFinderForHit,
}: InspectorPaneProps) {
  const tooltip = useTooltip();
  const { locale, t, resolveText } = useLocale();
  const [waveSummaryOpen, setWaveSummaryOpen] = useState<boolean>(true);
  const currentWave = sim.waveResolution.hasExplicitWaves
    ? getCurrentWaveAt(sim.waveResolution, absF)
    : null;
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
    <section className="pane" aria-label={t('inspector.aria')}>
      <div className="tab-bar" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'log'}
          className={`tab-btn${activeTab === 'log' ? ' active' : ''}`}
          onClick={() => onSelectTab('log')}
        >
          <span>{resolutionMode === 1 ? t('inspector.tabFlow') : t('inspector.tabLog')}</span>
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
          <span>{t('inspector.tabLint')}</span>
          <span className={`badge ${lintBadgeClass}`}>{diagnostics.length}</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'formula'}
          className={`tab-btn${activeTab === 'formula' ? ' active' : ''}`}
          onClick={() => onSelectTab('formula')}
        >
          <span>{t('inspector.tabFormula')}</span>
          {breakdown && (
            <span className="badge badge-info">×{breakdown.totalEffectiveMultiplier.toFixed(2)}</span>
          )}
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'edit'}
          className={`tab-btn${activeTab === 'edit' ? ' active' : ''}${
            isEditMode ? ' is-edit-tab-active' : ''
          }`}
          onClick={() => onSelectTab('edit')}
        >
          <span>{t('inspector.tabEdit')}</span>
          <span className={`badge ${isDirty ? 'badge-dirty' : 'badge-muted'}`}>
            {draftChart.commands.length}
            {isDirty ? '●' : ''}
          </span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'roster'}
          className={`tab-btn${activeTab === 'roster' ? ' active' : ''}`}
          onClick={() => onSelectTab('roster')}
        >
          <span>{t('inspector.tabRoster')}</span>
          <span className={`badge ${isRosterDirty ? 'badge-dirty' : 'badge-muted'}`}>
            {draftRoster.entries.length}
            {isRosterDirty ? '●' : ''}
          </span>
        </button>
      </div>

      <div className="inspector-body">
        {/* [ログ] タブ: マルチ Wave サマリ ＋ 解像度1は phase 別手順カード、解像度2/3は時刻・アクター・アクション一覧 */}
        {activeTab === 'log' && (
          <>
            {sim.waveResolution.hasExplicitWaves && (
              <div className="wave-summary-card">
                <div className="wave-summary-header">
                  <button
                    type="button"
                    className="wave-summary-toggle"
                    aria-expanded={waveSummaryOpen}
                    onClick={() => setWaveSummaryOpen((prev) => !prev)}
                  >
                    <span>{waveSummaryOpen ? '▾' : '▸'}</span>
                    <strong>{t('inspector.waveSummaryTitle')}</strong>
                  </button>
                  <span
                    className={`badge ${
                      sim.waveResolution.totalLossF > 0 ? 'badge-warning' : 'badge-wave-optimal'
                    }`}
                  >
                    {sim.waveResolution.totalLossF > 0
                      ? t('inspector.waveSummaryTotalLoss', {
                          lossF: sim.waveResolution.totalLossF,
                        })
                      : t('inspector.waveSummaryOptimal')}
                  </span>
                </div>

                {waveSummaryOpen && (
                  <div className="wave-summary-list">
                    {sim.waveResolution.waves.map((wave) => {
                      const isCurrentWave = currentWave?.id === wave.id;
                      const waveName = resolveWaveDisplayName(wave, locale);
                      const reasonIcon = getWaveAdvanceReasonIcon(wave.advanceReason);
                      const reasonLabel = formatWaveAdvanceReason(wave.advanceReason, locale);
                      const lossText = formatWaveLossLabel(wave.lossF, locale);
                      const cumText = formatWaveCumulativeLossLabel(wave.cumulativeLossF, locale);
                      const startText =
                        wave.startF !== null
                          ? t('inspector.waveSummaryStart', {
                              time: formatShortTime(
                                wave.startF,
                                0,
                                sim.timeLimitF,
                                sim.fps,
                                timeDisplayMode,
                                locale
                              ),
                            })
                          : t('inspector.waveSummaryUnreached');

                      return (
                        <button
                          key={wave.id}
                          type="button"
                          disabled={wave.startF === null}
                          className={`wave-summary-row${isCurrentWave ? ' is-current' : ''}${
                            wave.startF === null ? ' is-unreached' : ''
                          }`}
                          onClick={() => {
                            if (wave.startF !== null) {
                              onSeek(wave.startF, 0);
                            }
                          }}
                          {...tooltip.bind(
                            {
                              title: waveName,
                              badge: `${reasonIcon} ${reasonLabel}`,
                              lines: [
                                startText,
                                `${t('inspector.waveSummaryLoss', { loss: lossText })} / ${t(
                                  'inspector.waveSummaryCum',
                                  { cum: cumText }
                                )}`,
                                ...(wave.startF !== null
                                  ? [t('inspector.waveSummaryClickHint')]
                                  : []),
                              ],
                              accent:
                                wave.advanceReason === 'timeout'
                                  ? 'amber'
                                  : wave.advanceReason === 'cleared'
                                    ? 'emerald'
                                    : 'cyan',
                            },
                            { stopPropagation: true, includeFocus: false }
                          )}
                        >
                          <span className="wave-summary-name">{waveName}</span>
                          <span className="log-time">{startText}</span>
                          <span
                            className={`badge ${
                              wave.advanceReason === 'cleared'
                                ? 'badge-wave-optimal'
                                : wave.advanceReason === 'timeout'
                                  ? 'badge-warning'
                                  : wave.advanceReason === 'final'
                                    ? 'badge-wave'
                                    : 'badge-muted'
                            }`}
                          >
                            {reasonIcon} {reasonLabel}
                          </span>
                          <span className="wave-summary-metrics">
                            {t('inspector.waveSummaryLoss', { loss: lossText })} · {cumText}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {resolutionMode === 1 ? (
              <div>
                <div className="pane-subtitle" style={{ marginBottom: '8px' }}>
                  {t('inspector.flowSubtitle')}
                </div>
                {phaseFlowGroups.length === 0 ? (
                  <div className="pane-subtitle">{t('inspector.flowEmpty')}</div>
                ) : (
                  phaseFlowGroups.map((group) => {
                    type FlowEntry =
                      | { kind: 'card'; abs_f: number; sub_f: number; order: number; card: PhaseFlowCard }
                      | { kind: 'milestone'; abs_f: number; sub_f: number; order: number; ms: PhaseFlowMilestone };
                    const entries: FlowEntry[] = [
                      ...(group.milestones ?? []).map((ms, idx) => ({
                        kind: 'milestone' as const,
                        abs_f: ms.abs_f,
                        sub_f: ms.sub_f,
                        order: ms.kind === 'wave_start' ? -1000 + idx : 1000 + idx,
                        ms,
                      })),
                      ...group.cards.map((card, idx) => ({
                        kind: 'card' as const,
                        abs_f: card.command.input_f,
                        sub_f: card.command.sub_f,
                        order: idx,
                        card,
                      })),
                    ].sort((a, b) => {
                      if (a.abs_f !== b.abs_f) return a.abs_f - b.abs_f;
                      if (a.sub_f !== b.sub_f) return a.sub_f - b.sub_f;
                      return a.order - b.order;
                    });

                    return (
                    <div key={group.phase} className="flow-group">
                      <div className="flow-phase-header">
                        <span>◆ {group.phase}</span>
                        <span className="badge badge-muted">
                          {t('inspector.flowStepCount', { count: group.cards.length })}
                        </span>
                      </div>
                      {entries.map((item) => {
                        if (item.kind === 'milestone') {
                          const { ms } = item;
                          const isCurrentMs = ms.abs_f === absF && ms.sub_f === subF;
                          const msTimeLabel = formatShortTime(
                            ms.abs_f,
                            ms.sub_f,
                            sim.timeLimitF,
                            sim.fps,
                            timeDisplayMode === 'frame' ? 'remaining' : timeDisplayMode,
                            locale
                          );
                          return (
                            <button
                              key={ms.id}
                              type="button"
                              className={`flow-milestone kind-${ms.kind}${
                                isCurrentMs ? ' is-current' : ''
                              }`}
                              onClick={() => onSeek(ms.abs_f, ms.sub_f)}
                            >
                              <div className="header-group">
                                <span
                                  className={`badge ${
                                    ms.kind === 'wave_start' ? 'badge-wave' : 'badge-defeat'
                                  }`}
                                >
                                  {ms.badge}
                                </span>
                                <strong>{ms.label}</strong>
                                {ms.detail && <span className="pane-subtitle">{ms.detail}</span>}
                              </div>
                              <span className="log-time">{msTimeLabel}</span>
                            </button>
                          );
                        }
                        const { card } = item;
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
                          timeDisplayMode === 'frame' ? 'remaining' : timeDisplayMode,
                          locale
                        );
                        const resolvedCardMemo = resolveText(card.command.memo);
                        return (
                          <div
                            key={card.command.id}
                            role="button"
                            tabIndex={0}
                            className={`flow-card${isCurrent ? ' is-current' : ''}${
                              isCausalLinked ? ' is-causal-linked' : ''
                            }`}
                            onClick={() => {
                              onSeek(card.command.input_f, card.command.sub_f);
                              onSelectCommand(card.command.id);
                            }}
                            onKeyDown={(e) => {
                              if (
                                e.target === e.currentTarget &&
                                (e.key === 'Enter' || e.key === ' ')
                              ) {
                                e.preventDefault();
                                onSeek(card.command.input_f, card.command.sub_f);
                                onSelectCommand(card.command.id);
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
                                  <span className="badge badge-cancel">{t('inspector.badgeCancel')}</span>
                                )}
                                {card.command.tier === 'frame_perfect' && (
                                  <span className="badge badge-warning">
                                    {t('inspector.badgeFramePerfect')}
                                  </span>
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
                                      title: t('inspector.jumpHitTipTitle'),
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
                                  {t('inspector.jumpHitChip', {
                                    time: formatCompactCausalTime(
                                      firstDelayed.hitAbsF,
                                      firstDelayed.hitSubF,
                                      sim.timeLimitF,
                                      sim.fps,
                                      timeDisplayMode === 'frame' ? 'remaining' : timeDisplayMode
                                    ),
                                    delayF: firstDelayed.delayF,
                                    multi:
                                      delayedHits.length > 1
                                        ? t('inspector.jumpHitMultiSuffix', {
                                            count: delayedHits.length,
                                          })
                                        : '',
                                  })}
                                </button>
                              </div>
                            )}

                            {card.targetLabel !== '—' && (
                              <div className="log-target">
                                {t('inspector.flowTarget', { target: card.targetLabel })}
                              </div>
                            )}

                            {card.dependencyLabels.length > 0 && (
                              <div className="flow-deps">
                                <span>{t('inspector.flowDeps')}</span>
                                {card.dependencyLabels.map((dep) => (
                                  <span key={dep} className="badge badge-warning">
                                    → {dep}
                                  </span>
                                ))}
                              </div>
                            )}

                            {resolvedCardMemo && <div className="log-memo">{resolvedCardMemo}</div>}
                          </div>
                        );
                      })}
                    </div>
                  );
                  })
                )}
              </div>
            ) : (
              <div>
                <div
                  className="header-row pane-subtitle"
                  style={{ marginBottom: '0.45rem' }}
                >
                  <span>
                    {showAllMoves
                      ? t('inspector.logMoveFilterAll')
                      : t('inspector.logMoveFilterCancel')}
                  </span>
                  <span>{t('inspector.logClickSeekHint')}</span>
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
                          row.kind === 'wave_start' ? ' is-wave-start' : ''
                        }${row.kind === 'enemy_defeat' ? ' is-enemy-defeat' : ''}${
                          row.isDamageHit ? ' is-dmg-hit' : ''
                        }${isCausalLinked ? ' is-causal-linked' : ''}`}
                        onClick={() => {
                          onSeek(row.abs_f, row.sub_f);
                          if (row.commandId) {
                            onSelectCommand(row.commandId);
                          }
                        }}
                        onKeyDown={(e) => {
                          if (
                            e.target === e.currentTarget &&
                            (e.key === 'Enter' || e.key === ' ')
                          ) {
                            e.preventDefault();
                            onSeek(row.abs_f, row.sub_f);
                            if (row.commandId) {
                              onSelectCommand(row.commandId);
                            }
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
                            timeDisplayMode,
                            locale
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
                                    title: t('inspector.instNumTipTitle', {
                                      inst: row.instanceLabel,
                                    }),
                                    lines: [t('inspector.instNumTipLine')],
                                    accent: 'cyan',
                                  },
                                  { stopPropagation: true, includeFocus: false }
                                )}
                              >
                                {row.instanceLabel}
                              </span>
                            )}
                            {row.isCancel && (
                              <span className="badge badge-cancel">
                                {t('inspector.badgeCancel')}
                              </span>
                            )}
                            {row.isMove && row.purpose === 'reposition' && (
                              <span className="badge badge-muted">
                                {t('inspector.badgeNormalMove')}
                              </span>
                            )}
                            {row.detailBadge && (
                              <span
                                className={`badge ${
                                  row.kind === 'wave_start'
                                    ? 'badge-wave'
                                    : row.kind === 'enemy_defeat'
                                      ? 'badge-defeat'
                                      : row.detailBadge === 'BREAK'
                                        ? 'badge-info'
                                        : row.detailBadge === 'CORE' ||
                                            row.kind === 'core_expose'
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
                                    title: t('inspector.dmgMultTipTitle', {
                                      mult: row.effectiveMultiplier.toFixed(2),
                                    }),
                                    lines: [
                                      t('inspector.dmgMultTipLine1'),
                                      t('inspector.dmgMultTipLine2'),
                                    ],
                                    accent: 'dmg',
                                  },
                                  { stopPropagation: true, includeFocus: false }
                                )}
                              >
                                ×{row.effectiveMultiplier.toFixed(2)}
                                {row.damageHitCount && row.damageHitCount > 1
                                  ? t('inspector.dmgMultTargets', { count: row.damageHitCount })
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
                                    title: t('inspector.jumpCastTipTitle'),
                                    lines: [
                                      t('inspector.jumpCastTipTime', {
                                        time: formatCompactCausalTime(
                                          causal.castAbsF,
                                          causal.castSubF,
                                          sim.timeLimitF,
                                          sim.fps,
                                          timeDisplayMode
                                        ),
                                        castF: causal.castAbsF,
                                      }),
                                      t('inspector.jumpCastTipDelay', { delayF: rowDelayF }),
                                    ],
                                    accent: 'cyan',
                                  },
                                  { stopPropagation: true }
                                )}
                              >
                                {t('inspector.jumpCastChip', {
                                  time: formatCompactCausalTime(
                                    causal.castAbsF,
                                    causal.castSubF,
                                    sim.timeLimitF,
                                    sim.fps,
                                    timeDisplayMode
                                  ),
                                  delayF: rowDelayF,
                                })}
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
                                    title: t('inspector.jumpHitTipTitle'),
                                    lines: delayedHitTooltipLines,
                                    accent: 'amber',
                                  },
                                  { stopPropagation: true }
                                )}
                              >
                                {t('inspector.jumpHitChip', {
                                  time: formatCompactCausalTime(
                                    firstDelayedHit.hitAbsF,
                                    firstDelayedHit.hitSubF,
                                    sim.timeLimitF,
                                    sim.fps,
                                    timeDisplayMode
                                  ),
                                  delayF: firstDelayedHit.delayF,
                                  multi:
                                    delayedHitsForCommand.length > 1
                                      ? t('inspector.jumpHitMultiSuffix', {
                                          count: delayedHitsForCommand.length,
                                        })
                                      : '',
                                })}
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
                {t('inspector.lintEmpty')}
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
                        timeDisplayMode,
                        locale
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
            onOpenCrimebrandFinderForHit={onOpenCrimebrandFinderForHit}
          />
        )}

        {/* [編集] タブ */}
        {activeTab === 'edit' && (
          <CommandEditorPane
            sim={sim}
            draftChart={draftChart}
            absF={absF}
            maxFrame={maxFrame}
            timeDisplayMode={timeDisplayMode}
            isEditMode={isEditMode}
            onEnableEditMode={onEnableEditMode}
            selectedCommandId={selectedCommandId}
            onSelectCommand={onSelectCommand}
            activeEditorActorId={activeEditorActorId}
            explicitCommandSelectSeq={explicitCommandSelectSeq}
            onUpdateCommand={onUpdateCommand}
            onDuplicateCommand={onDuplicateCommand}
            onDeleteCommand={onDeleteCommand}
            onSetEnemyDefeat={onSetEnemyDefeat}
            onSetWaveClear={onSetWaveClear}
            onSeek={onSeek}
            isPickingTile={isPickingTile}
            onTogglePickTile={onTogglePickTile}
            activePotestasId={activePotestasId}
            defaultPotestasId={defaultPotestasId}
            onSelectPotestas={onSelectPotestas}
            onHoverSource={onHoverSource}
            onHoverCommand={onHoverCommand}
          />
        )}

        {/* [編成] タブ */}
        {activeTab === 'roster' && (
          <RosterEditorPane
            sim={sim}
            draftRoster={draftRoster}
            draftChart={draftChart}
            subView={rosterSubView}
            onChangeSubView={onChangeRosterSubView}
            absF={absF}
            subF={subF}
            timeDisplayMode={timeDisplayMode}
            selectedEnemyId={selectedEnemyId}
            activeCasterId={activeCasterId}
            activeActionId={activeActionId}
            activeCommandId={isManualAction ? undefined : activeCommandId}
            activeSeq={isManualAction ? undefined : activeSeq}
            isAutoHit={isAutoHit}
            evalMaxPriority={evalSnapshot.maxPriority}
            finderPresetRequest={finderPresetRequest}
            isRosterDirty={isRosterDirty}
            canUndoRoster={canUndoRoster}
            canRedoRoster={canRedoRoster}
            onUndoRoster={onUndoRoster}
            onRedoRoster={onRedoRoster}
            onResetRoster={onResetRoster}
            onCopyRosterYaml={onCopyRosterYaml}
            rosterYamlCopied={rosterYamlCopied}
            onDownloadRosterYaml={onDownloadRosterYaml}
            activePotestasId={activePotestasId}
            onSelectPotestas={onSelectPotestas}
            onUpdateUnitParams={onUpdateRosterUnitParams}
            onSetAllSkillLevels={onSetAllSkillLevels}
            onSetUnitAssist={onSetRosterUnitAssist}
            onEquipCrimebrand={onEquipCrimebrand}
            onUnequipCrimebrand={onUnequipCrimebrand}
            onTransferCrimebrand={onTransferCrimebrand}
            onReplaceUnitCrimebrands={onReplaceUnitCrimebrands}
            onReplaceUnitCrimebrandsWithTransfer={onReplaceUnitCrimebrandsWithTransfer}
            ownershipState={ownershipState}
            onToggleCrimebrandOwned={onToggleCrimebrandOwned}
            onToggleConvictOwned={onToggleConvictOwned}
            onResetUnownedCrimebrands={onResetUnownedCrimebrands}
            onHoverSource={onHoverSource}
          />
        )}
      </div>
    </section>
  );
}
