// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import {
  formatElapsedTime,
  formatRemainingTime,
  getCurrentWaveAt,
  resolveWaveDisplayName,
  type BattleSnapshot,
  type EnemyDamageSummary,
  type LintDiagnostic,
  type ResourceFrameSnapshot,
  type SimulationTimeline,
} from '../engine/index.ts';
import type { Locale } from '../i18n/index.ts';
import { useLocale } from '../i18n/LocaleContext.tsx';
import type {
  ChartFile,
  CritEvalMode,
  DamageBreakdown,
  EnemyExposeEvent,
  RosterFile,
  Stage,
} from '../schema/index.ts';
import type { CommandUpdatePatch } from './chart_editor.ts';
import { CommandEditorPane } from './CommandEditorPane.tsx';
import {
  countEasyReplayMoveItems,
  filterEasyReplayFeed,
  findActiveEasyReplayIndex,
  formatEasyReplayActionName,
} from './easy_replay_feed.ts';
import { FormulaInspector } from './FormulaInspector.tsx';
import { sanitizeExportFilenameSegment } from './log_export.ts';
import { formatShortTime } from './playback.ts';
import type { OwnershipState } from './ownership_store.ts';
import type { RosterUnitParamsPatch } from './roster_editor.ts';
import { RosterEditorPane } from './RosterEditorPane.tsx';
import { ResourceHudStrip } from './ResourceHudStrip.tsx';
import type {
  CreateBlankStageOptions,
  EnemyPathPointInput,
  EnemyPathPointPatch,
  EnemyUpdatePatch,
  StageMetaUpdatePatch,
  StagePaintTool,
  StageWaveAddOptions,
  StageWaveUpdatePatch,
} from './stage_editor.ts';
import { StageEditorPane } from './StageEditorPane.tsx';
import type { ViewportLayoutMode } from './viewport_layout.ts';
import { useTooltip } from './TooltipLayer.tsx';
import type { StageOptionItem } from './useStageEditor.ts';
import type { VerificationModalOpenOptions } from './verification_ui.ts';
import type {
  CommandCausalIndex,
  CrimebrandFinderPresetRequest,
  DamageActionOption,
  DamageDisplayMode,
  EasyReplayActionItem,
  EasyReplayActionKind,
  EvalMomentMode,
  InspectorTab,
  LogRow,
  ResolveSameFrameHitSelectionResult,
  ResolutionMode,
  RosterSubView,
  SameFrameDamageHitOption,
  TimeDisplayMode,
  UiScale,
} from './types.ts';
import {
  countLintBySeverity,
  formatCompactCausalTime,
  formatEstimatedDamage,
  formatLogFrameSubLabel,
  formatWaveAdvanceReason,
  formatWaveCumulativeLossLabel,
  formatWaveLossLabel,
  getWaveAdvanceReasonIcon,
} from './view_helpers.ts';

export interface InspectorPaneProps {
  sim: SimulationTimeline;
  evalSnapshot: BattleSnapshot;
  resourceSnapshot?: ResourceFrameSnapshot | null;
  causalIndex: CommandCausalIndex;
  activeTab: InspectorTab;
  onSelectTab: (tab: InspectorTab) => void;
  absF: number;
  subF: number;
  timeDisplayMode: TimeDisplayMode;
  damageDisplayMode?: DamageDisplayMode;
  enemyDefOverride?: number | null;
  enemyMdfOverride?: number | null;
  onChangeEnemyDefOverride?: (val: number | null) => void;
  onChangeEnemyMdfOverride?: (val: number | null) => void;
  includeSlotStats?: boolean;
  onChangeIncludeSlotStats?: (enabled: boolean) => void;
  critMode?: CritEvalMode;
  onChangeCritMode?: (mode: CritEvalMode) => void;
  uiScale: UiScale;
  resolutionMode: ResolutionMode;
  showAllMoves: boolean;
  filteredLogRows: readonly LogRow[];
  easyReplayFeed: readonly EasyReplayActionItem[];
  onCopyBattleLog?: () => void;
  battleLogCopied?: boolean;
  onDownloadBattleLog?: () => void;
  isPlaying: boolean;
  pinnedEasyReplayId: string | null;
  onHoverEasyReplayItem: (item: EasyReplayActionItem | null) => void;
  onSelectEasyReplayItem: (item: EasyReplayActionItem) => void;
  diagnostics: readonly LintDiagnostic[];
  onSeek: (absF: number, subF: number) => void;
  // FormulaInspector 用
  breakdown: DamageBreakdown | null;
  enemyDamageSummary: EnemyDamageSummary | null;
  selectedEnemyId: string;
  onSelectEnemy: (enemyId: string) => void;
  onJumpToHit: (absF: number, subF: number, enemyId: string, hitKey?: string) => void;
  sameFrameHitSelection?: ResolveSameFrameHitSelectionResult;
  onSelectSameFrameHit?: (hit: SameFrameDamageHitOption) => void;
  onSelectDamageHitKey?: (hitKey: string) => void;
  availableActions: readonly DamageActionOption[];
  activeCasterId: string;
  activeActionId: string;
  activeCommandId?: string;
  activeEventId?: string;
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
  onUpdateCommandMemo?: (
    commandId: string,
    nextRawMemo: string | null,
    locale: Locale,
    secondaryCommandId?: string
  ) => void;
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
  onAddConvictToRoster: (convictId: string) => void;
  onRemoveConvictFromRoster: (unitId: string) => void;
  onReplaceConvictInRoster: (oldUnitId: string, newConvictId: string) => void;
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
  onOpenVerificationModal?: (options?: VerificationModalOpenOptions) => void;
  // StageEditorPane 用
  draftStage: Stage;
  availableStages: readonly StageOptionItem[];
  isActiveStageCustom: boolean;
  onSelectStage: (stageId: string) => void;
  onCreateBlankStage: (options?: CreateBlankStageOptions) => void;
  onUpdateStageMeta: (patch: StageMetaUpdatePatch) => void;
  isStageDirty: boolean;
  canUndoStage: boolean;
  canRedoStage: boolean;
  onUndoStage: () => void;
  onRedoStage: () => void;
  onResetStage: () => void;
  onCopyStageYaml: () => void;
  stageYamlCopied: boolean;
  onDownloadStageYaml: () => void;
  stagePaintTool: StagePaintTool;
  onSelectStagePaintTool: (tool: StagePaintTool) => void;
  onClearStageRestrictedTiles: () => void;
  selectedStageEnemyId: string | null;
  onSelectStageEnemy: (enemyId: string | null) => void;
  isPickingStageEnemyPos: boolean;
  onTogglePickStageEnemyPos: () => void;
  isPickingStagePathPoint: boolean;
  onTogglePickStagePathPoint: () => void;
  onAddStageEnemy: () => void;
  onDuplicateStageEnemy: (enemyId: string) => void;
  onRemoveStageEnemy: (enemyId: string) => void;
  onUpdateStageEnemy: (enemyId: string, patch: EnemyUpdatePatch) => void;
  onAddStageEnemyPathPoint: (enemyId: string, input?: EnemyPathPointInput) => void;
  onUpdateStageEnemyPathPoint: (
    enemyId: string,
    pointIndex: number,
    patch: EnemyPathPointPatch
  ) => void;
  onRemoveStageEnemyPathPoint: (enemyId: string, pointIndex: number) => void;
  onClearStageEnemyPath: (enemyId: string) => void;
  onAddStageEnemyExposeEvent: (enemyId: string) => void;
  onUpdateStageEnemyExposeEvent: (
    enemyId: string,
    eventIndex: number,
    patch: Partial<EnemyExposeEvent>
  ) => void;
  onRemoveStageEnemyExposeEvent: (enemyId: string, eventIndex: number) => void;
  onAddStageWave: (options?: StageWaveAddOptions) => void;
  onUpdateStageWave: (waveId: string, patch: StageWaveUpdatePatch) => void;
  onMoveStageWave: (waveId: string, direction: 'up' | 'down') => void;
  onRemoveStageWave: (waveId: string) => void;
  viewportMode?: ViewportLayoutMode;
}

export function InspectorPane({
  sim,
  evalSnapshot,
  resourceSnapshot = null,
  causalIndex,
  activeTab,
  onSelectTab,
  absF,
  subF,
  timeDisplayMode,
  damageDisplayMode = 'multiplier',
  enemyDefOverride = null,
  enemyMdfOverride = null,
  onChangeEnemyDefOverride,
  onChangeEnemyMdfOverride,
  includeSlotStats = true,
  onChangeIncludeSlotStats,
  critMode = 'expected',
  onChangeCritMode,
  uiScale,
  resolutionMode,
  showAllMoves,
  filteredLogRows,
  easyReplayFeed,
  onCopyBattleLog,
  battleLogCopied = false,
  onDownloadBattleLog,
  isPlaying,
  pinnedEasyReplayId,
  onHoverEasyReplayItem,
  onSelectEasyReplayItem,
  diagnostics,
  onSeek,
  breakdown,
  enemyDamageSummary,
  selectedEnemyId,
  onSelectEnemy,
  onJumpToHit,
  sameFrameHitSelection,
  onSelectSameFrameHit,
  onSelectDamageHitKey,
  availableActions,
  activeCasterId,
  activeActionId,
  activeCommandId,
  activeEventId,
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
  onUpdateCommandMemo,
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
  onAddConvictToRoster,
  onRemoveConvictFromRoster,
  onReplaceConvictInRoster,
  ownershipState,
  onToggleCrimebrandOwned,
  onToggleConvictOwned,
  onResetUnownedCrimebrands,
  rosterSubView,
  onChangeRosterSubView,
  finderPresetRequest,
  onOpenCrimebrandFinderForHit,
  onOpenVerificationModal,
  draftStage,
  availableStages,
  isActiveStageCustom,
  onSelectStage,
  onCreateBlankStage,
  onUpdateStageMeta,
  isStageDirty,
  canUndoStage,
  canRedoStage,
  onUndoStage,
  onRedoStage,
  onResetStage,
  onCopyStageYaml,
  stageYamlCopied,
  onDownloadStageYaml,
  stagePaintTool,
  onSelectStagePaintTool,
  onClearStageRestrictedTiles,
  selectedStageEnemyId,
  onSelectStageEnemy,
  isPickingStageEnemyPos,
  onTogglePickStageEnemyPos,
  isPickingStagePathPoint,
  onTogglePickStagePathPoint,
  onAddStageEnemy,
  onDuplicateStageEnemy,
  onRemoveStageEnemy,
  onUpdateStageEnemy,
  onAddStageEnemyPathPoint,
  onUpdateStageEnemyPathPoint,
  onRemoveStageEnemyPathPoint,
  onClearStageEnemyPath,
  onAddStageEnemyExposeEvent,
  onUpdateStageEnemyExposeEvent,
  onRemoveStageEnemyExposeEvent,
  onAddStageWave,
  onUpdateStageWave,
  onMoveStageWave,
  onRemoveStageWave,
  viewportMode = 'desktop',
}: InspectorPaneProps) {
  const tooltip = useTooltip();
  const { locale, t } = useLocale();
  const isMobileViewport = viewportMode !== 'desktop';
  const [waveSummaryOpen, setWaveSummaryOpen] = useState<boolean>(true);
  const [easyReplayShowMoves, setEasyReplayShowMoves] = useState<boolean>(true);
  const [easyReplayAutoFollow, setEasyReplayAutoFollow] = useState<boolean>(true);
  const [editingNoteRowId, setEditingNoteRowId] = useState<string | null>(null);
  const [editingNoteDraft, setEditingNoteDraft] = useState<string>('');
  const inspectorBodyRef = useRef<HTMLDivElement | null>(null);
  const easyReplayRowRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const inlineNoteInputRef = useRef<HTMLInputElement | null>(null);
  const inlineNoteCancelledRef = useRef<boolean>(false);

  // 編集モード解除・チャート切替時はインラインメモ編集中状態を安全に閉じる
  useEffect(() => {
    if (!isEditMode) {
      setEditingNoteRowId(null);
    }
  }, [isEditMode]);

  useEffect(() => {
    setEditingNoteRowId(null);
  }, [sim.chartId]);

  useEffect(() => {
    if (editingNoteRowId !== null) {
      const inputEl = inlineNoteInputRef.current;
      if (inputEl) {
        inputEl.focus();
        inputEl.select();
      }
    }
  }, [editingNoteRowId]);

  const openInlineNoteEditor = (item: EasyReplayActionItem) => {
    if (!isEditMode) return;
    tooltip.hideAll();
    inlineNoteCancelledRef.current = false;
    setEditingNoteRowId(item.id);
    setEditingNoteDraft(item.note ?? '');
  };

  const cancelInlineNote = () => {
    inlineNoteCancelledRef.current = true;
    setEditingNoteRowId(null);
  };

  const commitInlineNote = (item: EasyReplayActionItem) => {
    if (inlineNoteCancelledRef.current) {
      inlineNoteCancelledRef.current = false;
      return;
    }
    if (onUpdateCommandMemo) {
      onUpdateCommandMemo(item.commandId, editingNoteDraft, locale, item.secondaryCommandId);
    } else {
      const trimmed = editingNoteDraft.trim();
      onUpdateCommand(item.commandId, { memo: trimmed.length > 0 ? trimmed : null });
    }
    setEditingNoteRowId(null);
  };

  const easyReplayMoveCount = useMemo(
    () => countEasyReplayMoveItems(easyReplayFeed),
    [easyReplayFeed]
  );
  const visibleEasyReplayItems = useMemo(
    () => filterEasyReplayFeed(easyReplayFeed, { showMoves: easyReplayShowMoves }),
    [easyReplayFeed, easyReplayShowMoves]
  );
  const activeEasyReplayIndex = useMemo(
    () => findActiveEasyReplayIndex(visibleEasyReplayItems, absF, subF),
    [visibleEasyReplayItems, absF, subF]
  );
  const activeEasyReplayId =
    activeEasyReplayIndex >= 0 ? (visibleEasyReplayItems[activeEasyReplayIndex]?.id ?? null) : null;

  // 再生追従 ON 時は、現在通過中のアクション行が視界外へ出たときだけインスペクタ内部を滑らかにスクロールする
  useEffect(() => {
    if (!easyReplayAutoFollow || activeTab !== 'log' || resolutionMode !== 1 || !activeEasyReplayId) {
      return;
    }
    const container = inspectorBodyRef.current;
    const rowEl = easyReplayRowRefs.current.get(activeEasyReplayId);
    if (!container || !rowEl) {
      return;
    }
    const cRect = container.getBoundingClientRect();
    const rRect = rowEl.getBoundingClientRect();
    const topSafe = cRect.top + 42;
    const bottomSafe = cRect.bottom - 10;
    if (rRect.top < topSafe || rRect.bottom > bottomSafe) {
      const targetTop = container.scrollTop + (rRect.top - cRect.top) - container.clientHeight * 0.35;
      container.scrollTo({
        top: Math.max(0, targetTop),
        behavior: isPlaying ? 'smooth' : 'auto',
      });
    }
  }, [easyReplayAutoFollow, activeTab, resolutionMode, activeEasyReplayId, isPlaying]);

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
    <section className="pane pane-inspector" aria-label={t('inspector.aria')}>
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
            {resolutionMode === 1 ? visibleEasyReplayItems.length : filteredLogRows.length}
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
            <span className="badge badge-info">
              {damageDisplayMode === 'estimated_damage' &&
              breakdown.estimatedDamage !== null &&
              breakdown.estimatedDamage !== undefined
                ? formatEstimatedDamage(breakdown.estimatedDamage, true)
                : `×${breakdown.totalEffectiveMultiplier.toFixed(2)}`}
            </span>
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

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'stage'}
          className={`tab-btn${activeTab === 'stage' ? ' active' : ''}${
            stagePaintTool !== 'none' || isPickingStageEnemyPos || isPickingStagePathPoint
              ? ' is-edit-tab-active'
              : ''
          }`}
          onClick={() => onSelectTab('stage')}
        >
          <span>{t('inspector.tabStage')}</span>
          <span className={`badge ${isStageDirty ? 'badge-dirty' : 'badge-muted'}`}>
            {draftStage.enemies.length}
            {isStageDirty ? '●' : ''}
          </span>
        </button>
      </div>

      {resourceSnapshot && (
        <ResourceHudStrip
          sim={sim}
          snapshot={resourceSnapshot}
          onHoverSource={onHoverSource}
        />
      )}

      <div ref={inspectorBodyRef} className="inspector-body">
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
              <div className="easy-replay-container">
                {/* 上部スティッキーツールバー（件数・表示切替・ログ出力） */}
                <div className="easy-replay-toolbar">
                  <span className="easy-replay-count">
                    {visibleEasyReplayItems.length !== easyReplayFeed.length
                      ? t('easyReplay.stepCountFiltered', {
                          shown: visibleEasyReplayItems.length,
                          total: easyReplayFeed.length,
                        })
                      : t('easyReplay.stepCount', { count: visibleEasyReplayItems.length })}
                  </span>
                  <div className="easy-replay-toolbar-actions">
                    <button
                      type="button"
                      className={`easy-replay-toggle${easyReplayShowMoves ? ' is-on' : ''}`}
                      aria-pressed={easyReplayShowMoves}
                      onClick={() => setEasyReplayShowMoves((prev) => !prev)}
                      {...tooltip.bind({
                        title: t('easyReplay.showMovesTipTitle'),
                        lines: [
                          t('easyReplay.showMovesTipLine1'),
                          t('easyReplay.showMovesTipLine2'),
                        ],
                        accent: 'cyan',
                      })}
                    >
                      <span className="easy-replay-check" aria-hidden="true">
                        {easyReplayShowMoves ? '✓' : ''}
                      </span>
                      <span>
                        {easyReplayMoveCount > 0
                          ? t('easyReplay.showMovesBtn', { count: easyReplayMoveCount })
                          : t('easyReplay.showMovesBtnZero')}
                      </span>
                    </button>
                    <button
                      type="button"
                      className={`easy-replay-toggle${easyReplayAutoFollow ? ' is-on' : ''}`}
                      aria-pressed={easyReplayAutoFollow}
                      onClick={() => setEasyReplayAutoFollow((prev) => !prev)}
                      {...tooltip.bind({
                        title: t('easyReplay.autoFollowTipTitle'),
                        lines: [t('easyReplay.autoFollowTipLine')],
                        accent: 'emerald',
                      })}
                    >
                      <span className="easy-replay-check" aria-hidden="true">
                        {easyReplayAutoFollow ? '✓' : ''}
                      </span>
                      <span>{t('easyReplay.autoFollowBtn')}</span>
                    </button>
                    {onCopyBattleLog && (
                      <button
                        type="button"
                        className={`log-export-btn${battleLogCopied ? ' is-copied' : ''}`}
                        onClick={onCopyBattleLog}
                        {...tooltip.bind({
                          title: t('logExport.copyTipTitle'),
                          lines: [t('logExport.copyTipLine1'), t('logExport.copyTipLine2')],
                          accent: 'cyan',
                        })}
                      >
                        {battleLogCopied ? t('logExport.copiedBtn') : t('logExport.copyBtn')}
                      </button>
                    )}
                    {onDownloadBattleLog && (
                      <button
                        type="button"
                        className="log-export-btn"
                        onClick={onDownloadBattleLog}
                        {...tooltip.bind({
                          title: t('logExport.saveTipTitle'),
                          lines: [
                            t('logExport.saveTipLine1'),
                            t('logExport.saveTipLine2', {
                              file: `ptn_log_${sanitizeExportFilenameSegment(sim.chartId)}_YYYYMMDD-HHMMSS.txt`,
                            }),
                          ],
                          accent: 'emerald',
                        })}
                      >
                        {t('logExport.saveBtn')}
                      </button>
                    )}
                  </div>
                </div>

                {visibleEasyReplayItems.length === 0 ? (
                  <div className="pane-subtitle" style={{ padding: '12px 4px' }}>
                    {t('easyReplay.empty')}
                  </div>
                ) : (
                  <div className="easy-replay-list">
                    {(() => {
                      const kindLabels: Record<EasyReplayActionKind, string> = {
                        ult: t('easyReplay.kind.ult'),
                        ecb: t('easyReplay.kind.ecb'),
                        potestas: t('easyReplay.kind.potestas'),
                        move: t('easyReplay.kind.move'),
                        swap: t('easyReplay.kind.swap'),
                        other: t('easyReplay.kind.other'),
                      };

                      return visibleEasyReplayItems.map((item, idx) => {
                        const prevPhase =
                          idx > 0 ? visibleEasyReplayItems[idx - 1]?.phaseTag : undefined;
                        const showPhaseDivider = Boolean(
                          item.phaseTag && item.phaseTag !== prevPhase
                        );
                        const isActive = idx === activeEasyReplayIndex;
                        const isExactFrame = item.absF === absF && item.subF === subF;
                        const isFuture =
                          activeEasyReplayIndex === -1 || idx > activeEasyReplayIndex;
                        const isPinned = pinnedEasyReplayId === item.id;
                        const isCausalLinked =
                          hoveredCommandId !== null &&
                          (hoveredCommandId === item.commandId ||
                            hoveredCommandId === item.secondaryCommandId);

                        const remStr = formatRemainingTime(item.absF, sim.timeLimitF, sim.fps);
                        const elapStr = formatElapsedTime(item.absF, sim.fps);
                        const subSuffix = item.subF > 0 ? `.${item.subF}` : '';
                        const primaryTime = formatShortTime(
                          item.absF,
                          item.subF,
                          sim.timeLimitF,
                          sim.fps,
                          timeDisplayMode,
                          locale
                        );
                        const secondaryTime =
                          formatLogFrameSubLabel(item.absF, item.subF, timeDisplayMode) ?? remStr;

                        const kindLabel = kindLabels[item.kind];
                        const displayActionName = formatEasyReplayActionName(
                          item.actionLabel,
                          item.kind,
                          kindLabel
                        );

                        // 指定マス＆対象チップ表示
                        let targetChipText = '';
                        if (item.kind === 'swap' && item.fromPos && item.targetPos) {
                          targetChipText = `(${item.fromPos.x},${item.fromPos.y})→(${item.targetPos.x},${item.targetPos.y}) ⇄ ${item.swapPartnerLabel ?? ''}`;
                        } else if (item.kind === 'move' && item.fromPos && item.targetPos) {
                          targetChipText = `(${item.fromPos.x},${item.fromPos.y})→(${item.targetPos.x},${item.targetPos.y})`;
                        } else if (item.targetPos || item.targetLabel) {
                          const coordPart = item.targetPos
                            ? `(${item.targetPos.x},${item.targetPos.y})`
                            : '';
                          const labelPart = item.targetLabel ?? '';
                          targetChipText = `→ ${coordPart}${coordPart && labelPart ? ' ' : ''}${labelPart}`;
                        }

                        const isMoveOrSwap = item.kind === 'move' || item.kind === 'swap';
                        const inlineTargetInActionLine = isMoveOrSwap && Boolean(targetChipText);
                        const hasMetaRow = Boolean(
                          (!inlineTargetInActionLine && targetChipText) ||
                            item.potestasOutcome === 'missed' ||
                            item.potestasOutcome === 'retargeted' ||
                            (item.totalDamageMultiplier !== null &&
                              item.totalDamageMultiplier !== undefined) ||
                            (item.coreBreakCount !== undefined && item.coreBreakCount > 0) ||
                            (item.impactDelayF !== undefined && item.impactDelayF > 0) ||
                            isPinned
                        );

                        // リッチカスタムツールチップ（全文メモ・正確な座標・倍率・権能判定）
                        const tipLines: string[] = [
                          t('easyReplay.tipTimeLine', {
                            rem: remStr,
                            elap: elapStr,
                            absF: item.absF,
                            subSuffix,
                          }),
                        ];
                        if (item.kind === 'swap' && item.fromPos && item.targetPos) {
                          tipLines.push(
                            t('easyReplay.tipSwapPath', {
                              fx: item.fromPos.x,
                              fy: item.fromPos.y,
                              tx: item.targetPos.x,
                              ty: item.targetPos.y,
                              partner: item.swapPartnerLabel ?? '',
                            })
                          );
                        } else if (item.kind === 'move' && item.fromPos && item.targetPos) {
                          tipLines.push(
                            t('easyReplay.tipMovePath', {
                              fx: item.fromPos.x,
                              fy: item.fromPos.y,
                              tx: item.targetPos.x,
                              ty: item.targetPos.y,
                            })
                          );
                        } else if (item.targetPos) {
                          tipLines.push(
                            t('easyReplay.tipTargetTile', {
                              x: item.targetPos.x,
                              y: item.targetPos.y,
                              target: item.targetLabel ? ` ${item.targetLabel}` : '',
                            })
                          );
                        }
                        if (item.impactDelayF !== undefined && item.impactDelayF > 0) {
                          tipLines.push(t('easyReplay.tipDelay', { delayF: item.impactDelayF }));
                        }
                        if (
                          item.totalDamageMultiplier !== null &&
                          item.totalDamageMultiplier !== undefined
                        ) {
                          if (
                            item.totalEstimatedDamage !== null &&
                            item.totalEstimatedDamage !== undefined
                          ) {
                            tipLines.push(
                              t('easyReplay.tipEstDamage', {
                                dmg: formatEstimatedDamage(item.totalEstimatedDamage),
                                mult: item.totalDamageMultiplier.toFixed(2),
                              })
                            );
                          } else {
                            tipLines.push(
                              t('easyReplay.tipDamage', {
                                mult: item.totalDamageMultiplier.toFixed(2),
                              })
                            );
                          }
                        }
                        if (item.coreBreakCount !== undefined && item.coreBreakCount > 0) {
                          tipLines.push(t('easyReplay.tipCore', { count: item.coreBreakCount }));
                        }
                        if (item.potestasOutcome === 'missed') {
                          tipLines.push(t('easyReplay.tipPotestasMissed'));
                        } else if (item.potestasOutcome === 'retargeted') {
                          tipLines.push(
                            t('easyReplay.tipPotestasRetargeted', {
                              target: item.targetLabel ?? '?',
                            })
                          );
                        }
                        if (item.note) {
                          tipLines.push(t('easyReplay.tipNote', { note: item.note }));
                        }
                        tipLines.push(t('easyReplay.tipClickHint'));

                        const tipAccent =
                          item.potestasOutcome === 'missed'
                            ? 'dmg'
                            : item.potestasOutcome === 'retargeted' ||
                                item.kind === 'potestas' ||
                                item.kind === 'swap'
                              ? 'amber'
                              : item.cancelBadge
                                ? 'violet'
                                : 'cyan';

                        const tooltipBind = tooltip.bind(
                          {
                            title: `#${item.index} ${item.actorLabel} — ${item.actionLabel}${
                              item.instanceLabel ? ` ${item.instanceLabel}` : ''
                            }`,
                            badge: kindLabel,
                            lines: tipLines,
                            accent: tipAccent,
                          },
                          { includeFocus: false }
                        );

                        const hasNoteText = Boolean(item.note);
                        const isEditingThisNote = isEditMode && editingNoteRowId === item.id;
                        const showNoteColumn = hasNoteText || isEditMode;

                        return (
                          <div key={item.id} className="easy-replay-entry-wrap">
                            {showPhaseDivider && (
                              <div className="easy-replay-phase-divider" aria-label={item.phaseTag}>
                                <span className="easy-replay-phase-line" aria-hidden="true" />
                                <span className="easy-replay-phase-label">{item.phaseTag}</span>
                                <span className="easy-replay-phase-line" aria-hidden="true" />
                              </div>
                            )}
                            <div
                              ref={(el) => {
                                if (el) {
                                  easyReplayRowRefs.current.set(item.id, el);
                                } else {
                                  easyReplayRowRefs.current.delete(item.id);
                                }
                              }}
                              role="button"
                              tabIndex={0}
                              style={{ '--er-accent': item.actorColor } as CSSProperties}
                              className={`easy-replay-row kind-${item.kind}${
                                isActive ? ' is-active' : ''
                              }${isExactFrame ? ' is-exact' : ''}${
                                isFuture ? ' is-future' : ''
                              }${isPinned ? ' is-pinned' : ''}${
                                isCausalLinked ? ' is-causal-linked' : ''
                              }${showNoteColumn ? ' has-note-col' : ' no-note-col'}${
                                isEditingThisNote ? ' is-editing-note' : ''
                              }`}
                              onClick={() => onSelectEasyReplayItem(item)}
                              onKeyDown={(e) => {
                                if (
                                  e.target === e.currentTarget &&
                                  (e.key === 'Enter' || e.key === ' ')
                                ) {
                                  e.preventDefault();
                                  onSelectEasyReplayItem(item);
                                }
                              }}
                              {...tooltipBind}
                              onMouseEnter={() => {
                                onHoverEasyReplayItem(item);
                                onHoverSource(item.actorId);
                                onHoverCommand(item.commandId);
                              }}
                              onMouseLeave={() => {
                                onHoverEasyReplayItem(null);
                                onHoverSource(null);
                                onHoverCommand(null);
                              }}
                            >
                              {/* 第 1 カラム：時刻列（固定幅・上揃え） */}
                              <div className="easy-replay-time-col">
                                <span className="easy-replay-time">{primaryTime}</span>
                                <span className="easy-replay-time-sub">
                                  <span className="easy-replay-seq">#{item.index}</span>
                                  <span className="easy-replay-frame">{secondaryTime}</span>
                                </span>
                              </div>

                              {/* 第 2 カラム：アクター名列（固定幅・上揃え） */}
                              <div className="easy-replay-actor-col">
                                <span className="easy-replay-actor-dot" aria-hidden="true" />
                                <span className="easy-replay-actor">{item.actorLabel}</span>
                              </div>

                              {/* 第 3 カラム：アクション本文列（メモ非表示時は第 3〜4 列を貫通展開） */}
                              <div className="easy-replay-body">
                                <div className="easy-replay-action-line">
                                  <span className={`easy-replay-kind kind-${item.kind}`}>
                                    {kindLabel}
                                  </span>
                                  {displayActionName && (
                                    <span className="easy-replay-action-name">
                                      {displayActionName}
                                    </span>
                                  )}
                                  {inlineTargetInActionLine && (
                                    <span
                                      className={`easy-replay-target${
                                        item.kind === 'swap' ? ' is-swap' : ''
                                      }${item.kind === 'move' ? ' is-move' : ''}`}
                                    >
                                      {targetChipText}
                                    </span>
                                  )}
                                  {item.instanceLabel && (
                                    <span className="easy-replay-inst">{item.instanceLabel}</span>
                                  )}
                                  {item.cancelBadge && (
                                    <span className="badge badge-cancel easy-replay-mini-badge">
                                      {t('easyReplay.badgeCancel')}
                                    </span>
                                  )}
                                </div>

                                {hasMetaRow && (
                                  <div className="easy-replay-meta">
                                    {!inlineTargetInActionLine && targetChipText && (
                                      <span
                                        className={`easy-replay-target${
                                          item.kind === 'swap' ? ' is-swap' : ''
                                        }${item.kind === 'move' ? ' is-move' : ''}`}
                                      >
                                        {targetChipText}
                                      </span>
                                    )}
                                    {item.potestasOutcome === 'missed' && (
                                      <span className="badge badge-error easy-replay-mini-badge">
                                        {t('easyReplay.badgeMiss')}
                                      </span>
                                    )}
                                    {item.potestasOutcome === 'retargeted' && (
                                      <span className="badge badge-warning easy-replay-mini-badge">
                                        {t('easyReplay.badgeRetargeted')}
                                      </span>
                                    )}
                                    {item.totalDamageMultiplier !== null &&
                                      item.totalDamageMultiplier !== undefined && (
                                        <span className="badge badge-dmg-mult easy-replay-mini-badge">
                                          {damageDisplayMode === 'estimated_damage' &&
                                          item.totalEstimatedDamage !== null &&
                                          item.totalEstimatedDamage !== undefined
                                            ? formatEstimatedDamage(item.totalEstimatedDamage, true)
                                            : `×${item.totalDamageMultiplier.toFixed(2)}`}
                                        </span>
                                      )}
                                    {item.coreBreakCount !== undefined &&
                                      item.coreBreakCount > 0 && (
                                        <span className="badge badge-warning easy-replay-mini-badge">
                                          ◆{item.coreBreakCount}
                                        </span>
                                      )}
                                    {item.impactDelayF !== undefined && item.impactDelayF > 0 && (
                                      <span className="easy-replay-delay">+{item.impactDelayF}F</span>
                                    )}
                                    {isPinned && (
                                      <span className="badge badge-info easy-replay-mini-badge">
                                        {t('easyReplay.badgePinned')}
                                      </span>
                                    )}
                                  </div>
                                )}
                              </div>

                              {/* 第 4 カラム：メモ列（PC 横配置で縦幅を圧縮・編集モード時はインライン編集対応） */}
                              {showNoteColumn && (
                                <div className="easy-replay-note-col">
                                  {isEditingThisNote ? (
                                    <div
                                      className="easy-replay-note-editor"
                                      onClick={(e) => e.stopPropagation()}
                                      onKeyDown={(e) => e.stopPropagation()}
                                    >
                                      <input
                                        ref={inlineNoteInputRef}
                                        type="text"
                                        className="ui-input easy-replay-note-input"
                                        aria-label={t('easyReplay.noteInputAria')}
                                        placeholder={t('easyReplay.noteInputPlaceholder')}
                                        value={editingNoteDraft}
                                        onChange={(e) => setEditingNoteDraft(e.target.value)}
                                        onBlur={() => commitInlineNote(item)}
                                        onKeyDown={(e) => {
                                          e.stopPropagation();
                                          if (e.nativeEvent.isComposing || e.keyCode === 229) {
                                            return;
                                          }
                                          if (e.key === 'Enter') {
                                            e.preventDefault();
                                            commitInlineNote(item);
                                          } else if (e.key === 'Escape') {
                                            e.preventDefault();
                                            cancelInlineNote();
                                          }
                                        }}
                                      />
                                      <button
                                        type="button"
                                        className="easy-replay-note-action-btn is-save"
                                        aria-label={t('easyReplay.noteSaveAria')}
                                        onMouseDown={(e) => e.preventDefault()}
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          commitInlineNote(item);
                                        }}
                                      >
                                        ✓
                                      </button>
                                      <button
                                        type="button"
                                        className="easy-replay-note-action-btn is-cancel"
                                        aria-label={t('easyReplay.noteCancelAria')}
                                        onMouseDown={(e) => e.preventDefault()}
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          cancelInlineNote();
                                        }}
                                      >
                                        ×
                                      </button>
                                    </div>
                                  ) : hasNoteText && isEditMode ? (
                                    <button
                                      type="button"
                                      className="easy-replay-note is-editable"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        openInlineNoteEditor(item);
                                      }}
                                      onKeyDown={(e) => {
                                        if (e.key === 'Enter' || e.key === ' ') {
                                          e.stopPropagation();
                                        }
                                      }}
                                      {...tooltip.bind(
                                        {
                                          title: t('easyReplay.editNoteTipTitle'),
                                          lines: [t('easyReplay.editNoteTipLine')],
                                          accent: 'cyan',
                                        },
                                        { stopPropagation: true, includeFocus: false }
                                      )}
                                    >
                                      {item.note}
                                    </button>
                                  ) : hasNoteText ? (
                                    <div className="easy-replay-note">{item.note}</div>
                                  ) : (
                                    <button
                                      type="button"
                                      className="easy-replay-note-add-btn"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        openInlineNoteEditor(item);
                                      }}
                                      onKeyDown={(e) => {
                                        if (e.key === 'Enter' || e.key === ' ') {
                                          e.stopPropagation();
                                        }
                                      }}
                                      {...tooltip.bind(
                                        {
                                          title: t('easyReplay.addNoteTipTitle'),
                                          lines: [t('easyReplay.addNoteTipLine')],
                                          accent: 'cyan',
                                        },
                                        { stopPropagation: true, includeFocus: false }
                                      )}
                                    >
                                      {t('easyReplay.addNoteBtn')}
                                    </button>
                                  )}
                                </div>
                              )}
                            </div>
                          </div>
                        );
                      });
                    })()}
                  </div>
                )}
              </div>
            ) : (
              <div>
                <div className="log-detail-toolbar pane-subtitle">
                  <div className="log-detail-toolbar-meta">
                    <span>
                      {showAllMoves
                        ? t('inspector.logMoveFilterAll')
                        : t('inspector.logMoveFilterCancel')}
                    </span>
                    <span className="log-detail-toolbar-sep" aria-hidden="true">
                      ·
                    </span>
                    <span>{t('inspector.logClickSeekHint')}</span>
                  </div>
                  {(onCopyBattleLog || onDownloadBattleLog) && (
                    <div className="log-detail-toolbar-actions">
                      {onCopyBattleLog && (
                        <button
                          type="button"
                          className={`log-export-btn${battleLogCopied ? ' is-copied' : ''}`}
                          onClick={onCopyBattleLog}
                          {...tooltip.bind({
                            title: t('logExport.copyTipTitle'),
                            lines: [t('logExport.copyTipLine1'), t('logExport.copyTipLine2')],
                            accent: 'cyan',
                          })}
                        >
                          {battleLogCopied ? t('logExport.copiedBtn') : t('logExport.copyBtn')}
                        </button>
                      )}
                      {onDownloadBattleLog && (
                        <button
                          type="button"
                          className="log-export-btn"
                          onClick={onDownloadBattleLog}
                          {...tooltip.bind({
                            title: t('logExport.saveTipTitle'),
                            lines: [
                              t('logExport.saveTipLine1'),
                              t('logExport.saveTipLine2', {
                                file: `ptn_log_${sanitizeExportFilenameSegment(sim.chartId)}_YYYYMMDD-HHMMSS.txt`,
                              }),
                            ],
                            accent: 'emerald',
                          })}
                        >
                          {t('logExport.saveBtn')}
                        </button>
                      )}
                    </div>
                  )}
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
                    const markConsumeTooltipPayload = row.markConsumeTriggerKind
                      ? {
                          title: t('inspector.logMarkConsumeTipTitle'),
                          lines: [
                            ...(row.markConsumeSourceDisplay
                              ? [
                                  t('inspector.logMarkConsumeTipSource', {
                                    source: row.markConsumeSourceDisplay,
                                  }),
                                ]
                              : []),
                            t('inspector.logMarkConsumeTipTrigger', {
                              trigger:
                                row.markConsumeTriggerKind === 'periodic_auto'
                                  ? t('inspector.logMarkTriggerPeriodicAuto')
                                  : row.markConsumeTriggerKind === 'action'
                                    ? t('inspector.logMarkTriggerAction')
                                    : t('inspector.logMarkTriggerManual'),
                            }),
                            t('inspector.logMarkConsumeTipActor', { actor: row.actorName }),
                            ...(row.markConsumeSourceModifierId
                              ? [
                                  t('inspector.logMarkConsumeTipModifierId', {
                                    id: row.markConsumeSourceModifierId,
                                  }),
                                ]
                              : []),
                          ],
                          accent: 'cyan' as const,
                        }
                      : null;

                    const frameSubLabel = formatLogFrameSubLabel(
                      row.abs_f,
                      row.sub_f,
                      timeDisplayMode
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
                          if (row.isDamageHit && row.hitKey) {
                            onSelectDamageHitKey?.(row.hitKey);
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
                            if (row.isDamageHit && row.hitKey) {
                              onSelectDamageHitKey?.(row.hitKey);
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
                        <div className="log-time-col">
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
                          {frameSubLabel && (
                            <span className="log-time-sub">{frameSubLabel}</span>
                          )}
                        </div>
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
                              {...(markConsumeTooltipPayload
                                ? tooltip.bind(markConsumeTooltipPayload, {
                                    stopPropagation: true,
                                    includeFocus: false,
                                  })
                                : {})}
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
                                {...(markConsumeTooltipPayload
                                  ? tooltip.bind(markConsumeTooltipPayload, {
                                      stopPropagation: true,
                                      includeFocus: false,
                                    })
                                  : {})}
                              >
                                {row.detailBadge}
                              </span>
                            )}
                            {row.isDamageHit && row.effectiveMultiplier !== undefined && (
                              <span
                                className="badge badge-dmg-mult"
                                {...tooltip.bind(
                                  {
                                    title:
                                      row.estimatedDamage !== null &&
                                      row.estimatedDamage !== undefined
                                        ? t('inspector.dmgEstTipTitle', {
                                            dmg: formatEstimatedDamage(row.estimatedDamage),
                                            mult: row.effectiveMultiplier.toFixed(2),
                                          })
                                        : t('inspector.dmgMultTipTitle', {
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
                                {damageDisplayMode === 'estimated_damage' &&
                                row.estimatedDamage !== null &&
                                row.estimatedDamage !== undefined
                                  ? formatEstimatedDamage(row.estimatedDamage)
                                  : `×${row.effectiveMultiplier.toFixed(2)}`}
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
            sameFrameHitSelection={sameFrameHitSelection}
            onSelectSameFrameHit={onSelectSameFrameHit}
            availableActions={availableActions}
            activeCasterId={activeCasterId}
            activeActionId={activeActionId}
            activeCommandId={activeCommandId}
            activeEventId={activeEventId}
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
            damageDisplayMode={damageDisplayMode}
            enemyDefOverride={enemyDefOverride}
            enemyMdfOverride={enemyMdfOverride}
            onChangeEnemyDefOverride={onChangeEnemyDefOverride}
            onChangeEnemyMdfOverride={onChangeEnemyMdfOverride}
            includeSlotStats={includeSlotStats}
            onChangeIncludeSlotStats={onChangeIncludeSlotStats}
            critMode={critMode}
            onChangeCritMode={onChangeCritMode}
            onOpenCrimebrandFinderForHit={onOpenCrimebrandFinderForHit}
            onOpenVerificationModal={onOpenVerificationModal}
            viewportMode={viewportMode}
          />
        )}

        {/* [編集] タブ */}
        {activeTab === 'edit' && (
          <>
            {isMobileViewport && (
              <div className="mobile-pc-hint">{t('mobile.pcRecommendedEditHint')}</div>
            )}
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
              onUpdateCommandMemo={onUpdateCommandMemo}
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
          </>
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
            onAddConvictToRoster={onAddConvictToRoster}
            onRemoveConvictFromRoster={onRemoveConvictFromRoster}
            onReplaceConvictInRoster={onReplaceConvictInRoster}
            ownershipState={ownershipState}
            onToggleCrimebrandOwned={onToggleCrimebrandOwned}
            onToggleConvictOwned={onToggleConvictOwned}
            onResetUnownedCrimebrands={onResetUnownedCrimebrands}
            onHoverSource={onHoverSource}
            enemyDefOverride={enemyDefOverride}
            enemyMdfOverride={enemyMdfOverride}
            onChangeEnemyDefOverride={onChangeEnemyDefOverride}
            onChangeEnemyMdfOverride={onChangeEnemyMdfOverride}
            critMode={critMode}
            onChangeCritMode={onChangeCritMode}
            viewportMode={viewportMode}
          />
        )}

        {/* [ステージ] タブ */}
        {activeTab === 'stage' && (
          <>
            {isMobileViewport && (
              <div className="mobile-pc-hint">{t('mobile.pcRecommendedStageHint')}</div>
            )}
            <StageEditorPane
            sim={sim}
            draftStage={draftStage}
            availableStages={availableStages}
            isActiveStageCustom={isActiveStageCustom}
            onSelectStage={onSelectStage}
            onCreateBlankStage={onCreateBlankStage}
            onUpdateStageMeta={onUpdateStageMeta}
            isStageDirty={isStageDirty}
            canUndoStage={canUndoStage}
            canRedoStage={canRedoStage}
            onUndoStage={onUndoStage}
            onRedoStage={onRedoStage}
            onResetStage={onResetStage}
            onCopyStageYaml={onCopyStageYaml}
            stageYamlCopied={stageYamlCopied}
            onDownloadStageYaml={onDownloadStageYaml}
            paintTool={stagePaintTool}
            onSelectPaintTool={onSelectStagePaintTool}
            onClearRestrictedTiles={onClearStageRestrictedTiles}
            selectedEnemyId={selectedStageEnemyId}
            onSelectEnemy={onSelectStageEnemy}
            isPickingEnemyPos={isPickingStageEnemyPos}
            onTogglePickEnemyPos={onTogglePickStageEnemyPos}
            isPickingPathPoint={isPickingStagePathPoint}
            onTogglePickPathPoint={onTogglePickStagePathPoint}
            onAddEnemy={onAddStageEnemy}
            onDuplicateEnemy={onDuplicateStageEnemy}
            onRemoveEnemy={onRemoveStageEnemy}
            onUpdateEnemy={onUpdateStageEnemy}
            onAddEnemyPathPoint={onAddStageEnemyPathPoint}
            onUpdateEnemyPathPoint={onUpdateStageEnemyPathPoint}
            onRemoveEnemyPathPoint={onRemoveStageEnemyPathPoint}
            onClearEnemyPath={onClearStageEnemyPath}
            onAddExposeEvent={onAddStageEnemyExposeEvent}
            onUpdateExposeEvent={onUpdateStageEnemyExposeEvent}
            onRemoveExposeEvent={onRemoveStageEnemyExposeEvent}
            onAddWave={onAddStageWave}
            onUpdateWave={onUpdateStageWave}
            onMoveWave={onMoveStageWave}
            onRemoveWave={onRemoveStageWave}
          />
          </>
        )}
      </div>
    </section>
  );
}
