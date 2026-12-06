// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getBundledRawFiles, loadDatasetFromRawFiles } from './data/loader.ts';
import {
  analyzeBattleResources,
  analyzeChartVerifications,
  buildDamageLedger,
  buildTimeline,
  detectSameFrameActiveCommandConflicts,
  evaluateDamageBreakdown,
  formatCommandActorLabel,
  getResourceSnapshotAt,
  getStateAt,
  lintTimeline,
  summarizeEnemyDamageAt,
  type RejectedCommandRecord,
  type TimePoint,
} from './engine/index.ts';
import { useLocale } from './i18n/LocaleContext.tsx';
import type { SafetyValidationIssue } from './safety/safety_guard.ts';
import {
  resolveChartRoster,
  type CritEvalMode,
  type GameDataset,
  type GridPos,
} from './schema/index.ts';
import { ErrorPanel } from './ui/ErrorPanel.tsx';
import { buildEasyReplayFeed } from './ui/easy_replay_feed.ts';
import {
  buildBattleLogExportFilename,
  buildBattleLogExportText,
} from './ui/log_export.ts';
import { HeaderBar } from './ui/HeaderBar.tsx';
import { InspectorPane } from './ui/InspectorPane.tsx';
import { MobileMenuSheet } from './ui/MobileMenuSheet.tsx';
import { MobilePlaybackBar } from './ui/MobilePlaybackBar.tsx';
import {
  loadOwnershipState,
  resetUnownedCrimebrands,
  saveOwnershipState,
  toggleConvictOwned,
  toggleCrimebrandOwned,
  type OwnershipState,
} from './ui/ownership_store.ts';
import {
  buildSubFrameIndex,
  cycleTimeDisplayMode,
  evaluatePlayStartWithConflictGuard,
  extractEventTimePoints,
  getTimelineMaxFrame,
  jumpFrames,
  resetToStart,
  snapToAdjacentDamageFrame,
  snapToAdjacentEvent,
  stepBackward,
  stepForward,
  stepPlaybackFrameWithConflictGuard,
  stepPlaybackSpeed,
} from './ui/playback.ts';
import { SameFrameConflictBanner } from './ui/SameFrameConflictBanner.tsx';
import { getShortcutHelpItems, resolveShortcutAction } from './ui/shortcuts.ts';
import { TacticalBoard } from './ui/TacticalBoard.tsx';
import { TimelinePane } from './ui/TimelinePane.tsx';
import { TooltipProvider } from './ui/TooltipLayer.tsx';
import { TransientWarningBanner } from './ui/TransientWarningBanner.tsx';
import {
  buildTransientInfoNotice,
  buildTransientResourceWarning,
  detectNewlyRejectedCommands,
  detectReachedRejectedCommands,
  isDismissableWarningKey,
  shouldShowTransientWarning,
  type TransientBannerMessage,
} from './ui/transient_warning.ts';
import { VerificationModal } from './ui/VerificationModal.tsx';
import {
  enterLandscapeFullscreen,
  exitLandscapeFullscreen,
  isFullscreenActive,
  isMobileViewportMode,
  resolveViewportLayoutMode,
  safeUnlockScreenOrientation,
  type ViewportLayoutMode,
} from './ui/viewport_layout.ts';
import {
  chooseInitialVerificationTab,
  copyTextWithFallback,
  type VerificationModalOpenOptions,
  type VerificationModalTab,
} from './ui/verification_ui.ts';
import type {
  BoardTargetingState,
  CrimebrandFinderPresetRequest,
  DamageDisplayMode,
  EasyReplayActionItem,
  EvalMomentMode,
  HighlightedActionPreview,
  InspectorTab,
  PaneLayoutOrder,
  PlaybackSpeed,
  ResolutionMode,
  RosterSubView,
  SameFrameDamageHitOption,
  SkillPaletteMode,
  TimeDisplayMode,
  UiScale,
  UploadedYamlFile,
} from './ui/types.ts';
import { isAllyMoveCommand } from './ui/chart_editor.ts';
import { reconcileChartForStage } from './ui/stage_editor.ts';
import {
  useChartEditor,
  type ChartEditorRuntimeContext,
} from './ui/useChartEditor.ts';
import { useStageEditor } from './ui/useStageEditor.ts';
import {
  buildCommandCausalIndex,
  buildLogRows,
  buildTimelineLanes,
  cycleSkillPaletteMode,
  cycleUiScale,
  filterLogRows,
  getAvailableDamageActions,
  listSameFrameDamageHits,
  loadDamageDisplayMode,
  loadPaneLayoutOrder,
  loadSkillPaletteMode,
  loadUiScale,
  resolveActionLabel,
  resolveAutoFormulaTarget,
  resolveBreakdownMaxPriority,
  resolveSameFrameDamageHitSelection,
  saveDamageDisplayMode,
  savePaneLayoutOrder,
  saveSkillPaletteMode,
  saveUiScale,
  toggleDamageDisplayMode,
  togglePaneLayoutOrder,
} from './ui/view_helpers.ts';
import { APP_VERSION } from './ui/version.ts';
import { applyUploadedYamlFiles } from './ui/yaml_upload.ts';

function pickInitialChartId(dataset: GameDataset): string {
  if (dataset.charts.yakuzo_requiem6_sample) {
    return 'yakuzo_requiem6_sample';
  }
  if (dataset.charts.starter6_sample) {
    return 'starter6_sample';
  }
  return Object.keys(dataset.charts)[0] ?? '';
}

export function App() {
  const { locale, t, resolveText } = useLocale();

  const initialBundled = useMemo(() => {
    const raw = getBundledRawFiles();
    const res = loadDatasetFromRawFiles(raw);
    return { raw, res };
  }, []);

  const [rawFiles, setRawFiles] = useState<Record<string, string>>(initialBundled.raw);
  const [dataset, setDataset] = useState<GameDataset | null>(
    initialBundled.res.ok ? initialBundled.res.data : null
  );
  const [fatalIssues, setFatalIssues] = useState<SafetyValidationIssue[]>(
    initialBundled.res.ok ? [] : initialBundled.res.issues
  );
  const [uploadErrors, setUploadErrors] = useState<SafetyValidationIssue[]>([]);
  const [uploadedLabels, setUploadedLabels] = useState<string[]>([]);

  const [selectedChartId, setSelectedChartId] = useState<string>(() =>
    initialBundled.res.ok ? pickInitialChartId(initialBundled.res.data) : ''
  );
  const [datasetRevision, setDatasetRevision] = useState<number>(0);

  // 再生・時刻・表示モード状態
  const [timePoint, setTimePoint] = useState<TimePoint>({ abs_f: 0, sub_f: 0 });
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const isPlayingRef = useRef<boolean>(false);
  isPlayingRef.current = isPlaying;
  // 同フレーム能動コマンド重複による再生強制停止の強調表示状態
  const [conflictStopNotice, setConflictStopNotice] = useState<{
    frame: number;
    seq: number;
  } | null>(null);
  const [playbackSpeed, setPlaybackSpeed] = useState<PlaybackSpeed>(1.0);
  const [timeDisplayMode, setTimeDisplayMode] = useState<TimeDisplayMode>('remaining');
  const [showAllMoves, setShowAllMoves] = useState<boolean>(false);
  const [resolutionMode, setResolutionMode] = useState<ResolutionMode>(3);
  const [uiScale, setUiScale] = useState<UiScale>(() => loadUiScale());
  const [paneLayoutOrder, setPaneLayoutOrder] = useState<PaneLayoutOrder>(() =>
    loadPaneLayoutOrder()
  );
  const [skillPaletteMode, setSkillPaletteMode] = useState<SkillPaletteMode>(() =>
    loadSkillPaletteMode()
  );
  const [damageDisplayMode, setDamageDisplayMode] = useState<DamageDisplayMode>(() =>
    loadDamageDisplayMode()
  );
  const [enemyDefOverride, setEnemyDefOverride] = useState<number | null>(null);
  const [enemyMdfOverride, setEnemyMdfOverride] = useState<number | null>(null);
  const [includeSlotStats, setIncludeSlotStats] = useState<boolean>(true);
  const [critMode, setCritMode] = useState<CritEvalMode>('expected');
  const [ownershipState, setOwnershipState] = useState<OwnershipState>(() => loadOwnershipState());
  // 一時的なリソース不足不発警告・ブラウザ機能案内（戦闘ログ・履歴へは一切書き込まず、任意キー／クリックで即時消去）
  const [transientWarning, setTransientWarning] = useState<TransientBannerMessage | null>(null);
  const transientWarningRef = useRef<TransientBannerMessage | null>(null);
  transientWarningRef.current = transientWarning;
  const prevRejectedTrackingRef = useRef<{
    chartId: string;
    rejected: readonly RejectedCommandRecord[];
  } | null>(null);
  const prevPlaybackFrameRef = useRef<{
    chartId: string;
    frame: number;
  } | null>(null);
  const lastShownWarningSigRef = useRef<string | null>(null);

  const dismissTransientWarning = useCallback(() => {
    setTransientWarning(null);
  }, []);

  // 構造化戦闘ログのクリップボードコピーフィードバック状態（アンマウント時にタイマー解放）
  const [battleLogCopied, setBattleLogCopied] = useState<boolean>(false);
  const battleLogCopyTimerRef = useRef<number | null>(null);
  useEffect(() => {
    return () => {
      if (battleLogCopyTimerRef.current !== null) {
        window.clearTimeout(battleLogCopyTimerRef.current);
        battleLogCopyTimerRef.current = null;
      }
    };
  }, []);

  // UI表示倍率 (100% / 115% / 130%) をルートCSS変数 --ui-scale へ即時反映し安全に永続化する
  useEffect(() => {
    document.documentElement.style.setProperty('--ui-scale', String(uiScale));
    saveUiScale(uiScale);
  }, [uiScale]);

  useEffect(() => {
    savePaneLayoutOrder(paneLayoutOrder);
  }, [paneLayoutOrder]);

  useEffect(() => {
    saveSkillPaletteMode(skillPaletteMode);
  }, [skillPaletteMode]);

  useEffect(() => {
    saveDamageDisplayMode(damageDisplayMode);
  }, [damageDisplayMode]);

  useEffect(() => {
    saveOwnershipState(ownershipState);
  }, [ownershipState]);

  const handleCycleUiScale = useCallback(() => {
    setUiScale((prev) => cycleUiScale(prev));
  }, []);

  const handleTogglePaneLayout = useCallback(() => {
    setPaneLayoutOrder((prev) => togglePaneLayoutOrder(prev));
  }, []);

  const handleToggleDamageDisplayMode = useCallback(() => {
    setDamageDisplayMode((prev) => toggleDamageDisplayMode(prev));
  }, []);

  const handleToggleSkillPaletteMode = useCallback(() => {
    setSkillPaletteMode((prev) => cycleSkillPaletteMode(prev));
  }, []);

  const handleToggleCrimebrandOwned = useCallback((crimebrandId: string) => {
    setOwnershipState((prev) => toggleCrimebrandOwned(prev, crimebrandId));
  }, []);

  const handleToggleConvictOwned = useCallback((convictId: string) => {
    setOwnershipState((prev) => toggleConvictOwned(prev, convictId));
  }, []);

  const handleResetUnownedCrimebrands = useCallback(() => {
    setOwnershipState((prev) => resetUnownedCrimebrands(prev));
  }, []);

  // ペイン間連動状態
  const [activeTab, setActiveTab] = useState<InspectorTab>('log');
  const [rosterSubView, setRosterSubView] = useState<RosterSubView>('params');
  const [finderPresetRequest, setFinderPresetRequest] =
    useState<CrimebrandFinderPresetRequest | null>(null);
  const [selectedEnemyId, setSelectedEnemyId] = useState<string | null>(null);
  const [selectedAllyId, setSelectedAllyId] = useState<string | null>(null);
  const [selectedAllySummonId, setSelectedAllySummonId] = useState<string | null>(null);
  const [hoveredSourceUnitId, setHoveredSourceUnitId] = useState<string | null>(null);
  const [hoveredCommandId, setHoveredCommandId] = useState<string | null>(null);
  const [hoveredEasyReplayItem, setHoveredEasyReplayItem] = useState<EasyReplayActionItem | null>(
    null
  );
  const [pinnedEasyReplayId, setPinnedEasyReplayId] = useState<string | null>(null);
  const [manualFormulaAction, setManualFormulaAction] = useState<{
    casterId: string;
    actionId: string;
  } | null>(null);
  const [selectedDamageHitKey, setSelectedDamageHitKey] = useState<string | null>(null);
  const [lastSelectedHitUnitId, setLastSelectedHitUnitId] = useState<string | null>(null);
  const [evalMomentMode, setEvalMomentMode] = useState<EvalMomentMode>('auto');
  const [isDraggingOver, setIsDraggingOver] = useState<boolean>(false);
  const [showShortcutHelp, setShowShortcutHelp] = useState<boolean>(false);
  const [viewportMode, setViewportMode] = useState<ViewportLayoutMode>(() =>
    typeof window !== 'undefined'
      ? resolveViewportLayoutMode(window.innerWidth, window.innerHeight)
      : 'desktop'
  );
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState<boolean>(false);
  const [isMobileTimelineOpen, setIsMobileTimelineOpen] = useState<boolean>(false);
  const [isMobileBoardCollapsed, setIsMobileBoardCollapsed] = useState<boolean>(false);
  const [isLandscapeFullscreen, setIsLandscapeFullscreen] = useState<boolean>(() =>
    isFullscreenActive()
  );
  const isMobileViewport = isMobileViewportMode(viewportMode);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleResize = () => {
      const nextMode = resolveViewportLayoutMode(window.innerWidth, window.innerHeight);
      setViewportMode(nextMode);
      if (nextMode === 'desktop') {
        setIsMobileMenuOpen(false);
        setIsMobileTimelineOpen(false);
        setIsMobileBoardCollapsed(false);
      } else if (nextMode === 'mobile_landscape') {
        setIsMobileBoardCollapsed(false);
      }
    };
    const handleFullscreenChange = () => {
      const active = isFullscreenActive();
      setIsLandscapeFullscreen(active);
      if (!active) {
        safeUnlockScreenOrientation();
      }
      handleResize();
    };
    window.addEventListener('resize', handleResize);
    window.addEventListener('orientationchange', handleResize);
    document.addEventListener('fullscreenchange', handleFullscreenChange);
    document.addEventListener('webkitfullscreenchange', handleFullscreenChange);
    return () => {
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('orientationchange', handleResize);
      document.removeEventListener('fullscreenchange', handleFullscreenChange);
      document.removeEventListener('webkitfullscreenchange', handleFullscreenChange);
    };
  }, []);

  const handleToggleLandscapeFullscreen = useCallback(async () => {
    if (isLandscapeFullscreen || isFullscreenActive()) {
      await exitLandscapeFullscreen();
      setIsLandscapeFullscreen(false);
      return;
    }
    const res = await enterLandscapeFullscreen();
    const active = isFullscreenActive() || res.orientationLocked;
    setIsLandscapeFullscreen(active);
    if (!res.ok || res.unsupported) {
      const notice = buildTransientInfoNotice(
        `notice|landscape_unsupported|${Date.now()}`,
        t('mobile.landscapeUnsupportedHeadline'),
        t('mobile.landscapeUnsupportedDetail'),
        locale
      );
      lastShownWarningSigRef.current = notice.signature;
      setTransientWarning(notice);
    }
  }, [isLandscapeFullscreen, locale, t]);
  const [verificationModal, setVerificationModal] = useState<{
    open: boolean;
    initialTab: VerificationModalTab;
    focusItemKey: string | null;
    openSeq: number;
  }>({
    open: false,
    initialTab: 'active',
    focusItemKey: null,
    openSeq: 0,
  });
  const dragDepthRef = useRef<number>(0);

  const effectiveChartId = useMemo(() => {
    if (!dataset) return '';
    if (selectedChartId && dataset.charts[selectedChartId]) {
      return selectedChartId;
    }
    return pickInitialChartId(dataset);
  }, [dataset, selectedChartId]);

  const handleOpenEditTab = useCallback(() => {
    setActiveTab('edit');
  }, []);

  const handleOpenCrimebrandFinderForHit = useCallback(
    (params: {
      unitId: string;
      enemyId: string;
      absF: number;
      subF: number;
      casterId: string;
      actionId: string;
      commandId?: string;
      stepIndex?: number;
      maxPriority?: number;
    }) => {
      const isSelfHit = params.casterId === params.unitId;
      setFinderPresetRequest((prev) => ({
        seq: (prev?.seq ?? 0) + 1,
        unitId: params.unitId,
        mode: 'single_hit',
        evaluationScope: isSelfHit ? 'self' : 'team_total',
        hitTarget: {
          enemyId: params.enemyId,
          absF: params.absF,
          subF: params.subF,
          casterId: params.casterId,
          actionId: params.actionId,
          commandId: params.commandId,
          stepIndex: params.stepIndex,
          maxPriority: params.maxPriority,
        },
      }));
      setRosterSubView('finder');
      setActiveTab('roster');
    },
    []
  );

  // GUI チャート編集コントローラフック（Draft Chart・Undo/Redo・盤面操作・オートホールド・YAML出力）
  const editorRuntimeRef = useRef<ChartEditorRuntimeContext>({
    sim: null,
    boardSnapshot: null,
    maxFrame: 0,
    absF: 0,
    subF: 0,
    isPlaying: false,
  });

  const editor = useChartEditor({
    dataset,
    effectiveChartId,
    runtimeRef: editorRuntimeRef,
    onSetPlaying: setIsPlaying,
    onOpenEditTab: handleOpenEditTab,
  });

  const stageEditor = useStageEditor({
    dataset,
    effectiveChartId,
    activeTab,
  });

  // Draft Chart + Draft Roster + Draft Stage（カスタム白紙ステージ含む）を統合した作業用データセット
  // 敵削除・Wave削除・白紙ステージ切替時にチャート側参照（stage_id / enemy_defeats / wave_clears / target_unit）を
  // 非破壊で安全整合することで、元プリセットを壊さず即座に再シミュレーション・リント・編集継続できる。
  const workingDataset = useMemo<GameDataset | null>(() => {
    const base = editor.workingDataset;
    if (!base || !stageEditor.activeStageState) {
      return base;
    }
    const draftStage = stageEditor.activeStageState.draftStage;
    const mergedStages: Record<string, (typeof base.stages)[string]> = {
      ...base.stages,
      ...stageEditor.customStages,
      [draftStage.id]: draftStage,
    };

    const currentChart = effectiveChartId ? base.charts[effectiveChartId] : undefined;
    const currentRoster = currentChart ? resolveChartRoster(base, currentChart) : undefined;
    const validAllyIds = currentRoster
      ? new Set(currentRoster.entries.map((entry) => entry.convict_id))
      : undefined;
    const reconciledChart = currentChart
      ? reconcileChartForStage(currentChart, draftStage, validAllyIds)
      : undefined;

    const stagesChanged =
      Object.keys(stageEditor.customStages).length > 0 || base.stages[draftStage.id] !== draftStage;
    const chartChanged =
      currentChart !== undefined &&
      reconciledChart !== undefined &&
      reconciledChart !== currentChart;

    if (!stagesChanged && !chartChanged) {
      return base;
    }
    return {
      ...base,
      stages: mergedStages,
      ...(chartChanged && effectiveChartId && reconciledChart
        ? {
            charts: {
              ...base.charts,
              [effectiveChartId]: reconciledChart,
            },
          }
        : {}),
    };
  }, [editor.workingDataset, stageEditor.activeStageState, stageEditor.customStages, effectiveChartId]);

  const charts = useMemo(
    () => (workingDataset ? Object.values(workingDataset.charts) : []),
    [workingDataset]
  );

  const sim = useMemo(() => {
    if (!workingDataset || !effectiveChartId) return null;
    try {
      return buildTimeline(workingDataset, effectiveChartId, locale);
    } catch {
      return null;
    }
  }, [workingDataset, effectiveChartId, locale]);

  const diagnostics = useMemo(() => (sim ? lintTimeline(sim, locale) : []), [sim, locale]);
  const sameFrameConflicts = useMemo(
    () => (sim ? detectSameFrameActiveCommandConflicts(sim.chart, sim.dataset) : []),
    [sim]
  );
  const conflictFrames = useMemo(
    () => sameFrameConflicts.map((c) => c.frame),
    [sameFrameConflicts]
  );
  const conflictFramesRef = useRef<readonly number[]>(conflictFrames);
  conflictFramesRef.current = conflictFrames;

  const triggerConflictStopNotice = useCallback((frame: number) => {
    setConflictStopNotice((prev) => ({
      frame,
      seq: (prev?.seq ?? 0) + 1,
    }));
  }, []);

  // チャート切替時や該当フレームの重複解消時に強制停止強調をクリーンに解除する
  useEffect(() => {
    setConflictStopNotice((prev) => {
      if (!prev) return null;
      return sameFrameConflicts.some((c) => c.frame === prev.frame) ? prev : null;
    });
  }, [sameFrameConflicts, effectiveChartId]);

  const resourceAnalysis = useMemo(
    () => (sim ? analyzeBattleResources(sim) : null),
    [sim]
  );

  // 編集トリガー：GUI 編集によって新たにリソース不足不発が発生した瞬間だけ一時警告を表示（チャート切替初回は非発火）
  useEffect(() => {
    if (!sim || !effectiveChartId) {
      prevRejectedTrackingRef.current = null;
      lastShownWarningSigRef.current = null;
      setTransientWarning(null);
      return;
    }
    const currentRejected = sim.rejectedCommands ?? [];
    const prev = prevRejectedTrackingRef.current;
    if (!prev || prev.chartId !== effectiveChartId) {
      prevRejectedTrackingRef.current = { chartId: effectiveChartId, rejected: currentRejected };
      lastShownWarningSigRef.current = null;
      setTransientWarning(null);
      return;
    }
    const newlyRejected = detectNewlyRejectedCommands(prev.rejected, currentRejected);
    prevRejectedTrackingRef.current = { chartId: effectiveChartId, rejected: currentRejected };
    if (newlyRejected.length > 0) {
      const candidate = buildTransientResourceWarning(newlyRejected, sim, 'edit', locale);
      if (shouldShowTransientWarning(candidate, lastShownWarningSigRef.current)) {
        lastShownWarningSigRef.current = candidate.signature;
        setTransientWarning(candidate);
      }
    } else if (
      currentRejected.length === 0 &&
      transientWarningRef.current &&
      transientWarningRef.current.trigger !== 'notice'
    ) {
      lastShownWarningSigRef.current = null;
      setTransientWarning(null);
    }
  }, [sim, effectiveChartId, locale]);

  // 再生／シークトリガー：不発コマンドのフレームへ到達・通過した瞬間に一時警告を表示（同一フレーム静止時は重複再表示しない）
  useEffect(() => {
    if (!sim || !effectiveChartId) {
      prevPlaybackFrameRef.current = null;
      return;
    }
    const prev = prevPlaybackFrameRef.current;
    const nextFrame = timePoint.abs_f;
    if (!prev || prev.chartId !== effectiveChartId) {
      prevPlaybackFrameRef.current = { chartId: effectiveChartId, frame: nextFrame };
      return;
    }
    const prevFrame = prev.frame;
    prevPlaybackFrameRef.current = { chartId: effectiveChartId, frame: nextFrame };
    if (prevFrame === nextFrame) {
      return;
    }
    const reached = detectReachedRejectedCommands(prevFrame, nextFrame, sim.rejectedCommands ?? []);
    if (reached.length > 0) {
      const candidate = buildTransientResourceWarning(reached, sim, 'playback', locale);
      if (shouldShowTransientWarning(candidate, lastShownWarningSigRef.current)) {
        lastShownWarningSigRef.current = candidate.signature;
        setTransientWarning(candidate);
      }
    } else if (lastShownWarningSigRef.current?.startsWith('playback|')) {
      lastShownWarningSigRef.current = null;
    }
  }, [sim, effectiveChartId, timePoint.abs_f, locale]);
  const resourceSnapshot = useMemo(
    () => (resourceAnalysis ? getResourceSnapshotAt(resourceAnalysis, timePoint.abs_f) : null),
    [resourceAnalysis, timePoint.abs_f]
  );
  const damageEvalOptions = useMemo(
    () => ({
      enemyDefOverride,
      enemyMdfOverride,
      includeCrimebrandSlotStats: includeSlotStats,
      critMode,
    }),
    [enemyDefOverride, enemyMdfOverride, includeSlotStats, critMode]
  );
  const damageLedger = useMemo(
    () =>
      sim
        ? buildDamageLedger(sim, sim.dataset.rules, sim.dataset, locale, damageEvalOptions)
        : null,
    [sim, locale, damageEvalOptions]
  );
  const chartVerification = useMemo(
    () =>
      sim && damageLedger
        ? analyzeChartVerifications(
            sim.dataset,
            sim.roster,
            sim.stage,
            sim,
            damageLedger,
            resourceAnalysis ?? undefined
          )
        : null,
    [sim, damageLedger, resourceAnalysis]
  );
  const handleOpenVerificationModal = useCallback(
    (options?: VerificationModalOpenOptions) => {
      const initialTab = chooseInitialVerificationTab(chartVerification, options);
      setVerificationModal((prev) => ({
        open: true,
        initialTab,
        focusItemKey: options?.focusItemKey ?? null,
        openSeq: prev.openSeq + 1,
      }));
    },
    [chartVerification]
  );
  const handleCloseVerificationModal = useCallback(() => {
    setVerificationModal((prev) => (prev.open ? { ...prev, open: false } : prev));
  }, []);
  const causalIndex = useMemo(
    () =>
      sim
        ? buildCommandCausalIndex(sim, damageLedger ?? undefined, locale)
        : { byCommandId: new Map(), entries: [] },
    [sim, damageLedger, locale]
  );
  const maxFrame = useMemo(() => (sim ? getTimelineMaxFrame(sim) : 0), [sim]);
  const subFrameIndex = useMemo(
    () => (sim ? buildSubFrameIndex(sim) : new Map<number, number[]>()),
    [sim]
  );
  const eventTimePoints = useMemo(() => (sim ? extractEventTimePoints(sim) : []), [sim]);
  const damageFrames = useMemo(
    () => (damageLedger ? damageLedger.damageFrames : []),
    [damageLedger]
  );
  const allLogRows = useMemo(
    () => (sim ? buildLogRows(sim, damageLedger ?? undefined, causalIndex, locale) : []),
    [sim, damageLedger, causalIndex, locale]
  );
  const filteredLogRows = useMemo(
    () => filterLogRows(allLogRows, showAllMoves, resolutionMode),
    [allLogRows, showAllMoves, resolutionMode]
  );
  const easyReplayFeed = useMemo(
    () => (sim ? buildEasyReplayFeed(sim, damageLedger, causalIndex, locale) : []),
    [sim, damageLedger, causalIndex, locale]
  );

  const handleCopyBattleLog = useCallback(() => {
    if (!sim) return;
    const text = buildBattleLogExportText({
      sim,
      ledger: damageLedger,
      resourceAnalysis,
      locale,
      critMode,
      timeDisplayMode,
      maxFrame,
      mode: 'full',
    });
    const lineCount = text.split('\n').length;
    void copyTextWithFallback(text).then((ok) => {
      if (ok) {
        setBattleLogCopied(true);
        if (battleLogCopyTimerRef.current !== null) {
          window.clearTimeout(battleLogCopyTimerRef.current);
        }
        battleLogCopyTimerRef.current = window.setTimeout(() => {
          setBattleLogCopied(false);
          battleLogCopyTimerRef.current = null;
        }, 2000);
        const notice = buildTransientInfoNotice(
          `notice|battle_log_copy_ok|${Date.now()}`,
          t('logExport.copySuccessHeadline'),
          t('logExport.copySuccessDetail', { lines: lineCount }),
          locale
        );
        lastShownWarningSigRef.current = notice.signature;
        setTransientWarning(notice);
      } else {
        const notice = buildTransientInfoNotice(
          `notice|battle_log_copy_fail|${Date.now()}`,
          t('logExport.copyFailHeadline'),
          t('logExport.copyFailDetail'),
          locale
        );
        lastShownWarningSigRef.current = notice.signature;
        setTransientWarning(notice);
      }
    });
  }, [sim, damageLedger, resourceAnalysis, locale, critMode, timeDisplayMode, maxFrame, t]);

  const handleDownloadBattleLog = useCallback(() => {
    if (!sim) return;
    const text = buildBattleLogExportText({
      sim,
      ledger: damageLedger,
      resourceAnalysis,
      locale,
      critMode,
      timeDisplayMode,
      maxFrame,
      mode: 'full',
    });
    const filename = buildBattleLogExportFilename(sim.chartId);
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    try {
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    } finally {
      URL.revokeObjectURL(url);
    }
  }, [sim, damageLedger, resourceAnalysis, locale, critMode, timeDisplayMode, maxFrame]);
  const pinnedEasyReplayItem = useMemo(
    () =>
      pinnedEasyReplayId
        ? (easyReplayFeed.find((it) => it.id === pinnedEasyReplayId) ?? null)
        : null,
    [easyReplayFeed, pinnedEasyReplayId]
  );
  const highlightedActionPreview = useMemo<HighlightedActionPreview | null>(() => {
    if (hoveredEasyReplayItem) {
      return { source: 'hover', item: hoveredEasyReplayItem };
    }
    if (pinnedEasyReplayItem) {
      return { source: 'pin', item: pinnedEasyReplayItem };
    }
    return null;
  }, [hoveredEasyReplayItem, pinnedEasyReplayItem]);
  const timelineLanes = useMemo(
    () =>
      sim
        ? buildTimelineLanes(
            sim,
            maxFrame,
            damageLedger ?? undefined,
            causalIndex,
            locale,
            damageDisplayMode
          )
        : [],
    [sim, maxFrame, damageLedger, causalIndex, locale, damageDisplayMode]
  );
  const availableDamageActions = useMemo(
    () => (sim ? getAvailableDamageActions(sim.dataset, sim.roster, locale) : []),
    [sim, locale]
  );
  const shortcutHelpItems = useMemo(() => getShortcutHelpItems(locale), [locale]);

  // 盤面描画用スナップショット（フレーム終了時点の全イベント反映状態）
  const boardSnapshot = useMemo(() => {
    if (!sim) return null;
    const hpOverrides = damageLedger?.hpSimulation?.frameSnapshots.get(timePoint.abs_f);
    return getStateAt(sim, timePoint.abs_f, timePoint.sub_f, {
      locale,
      ...(hpOverrides ? { hpSnapshotsOverride: hpOverrides } : {}),
    });
  }, [sim, damageLedger, timePoint.abs_f, timePoint.sub_f, locale]);

  // 編集フックが常に最新の sim / snapshot / 時刻 / 再生状態を参照できるよう同期更新
  editorRuntimeRef.current = {
    sim,
    boardSnapshot,
    maxFrame,
    absF: timePoint.abs_f,
    subF: timePoint.sub_f,
    isPlaying,
  };

  // 現在時点までの敵別累積ダメージ集計
  const damageSummary = useMemo(() => {
    if (!damageLedger) return null;
    return summarizeEnemyDamageAt(damageLedger, timePoint.abs_f, timePoint.sub_f);
  }, [damageLedger, timePoint.abs_f, timePoint.sub_f]);

  // 計算式インスペクタ用の対象敵ID（未選択時は先頭の敵＝ボスを既定参照）
  const formulaTargetEnemyId = useMemo(() => {
    if (!sim) return '';
    if (selectedEnemyId && sim.stage.enemies.some((e) => e.instance_id === selectedEnemyId)) {
      return selectedEnemyId;
    }
    const boss = sim.stage.enemies.find((e) => e.classification === 'boss');
    return boss?.instance_id ?? sim.stage.enemies[0]?.instance_id ?? '';
  }, [sim, selectedEnemyId]);

  const autoFormulaTarget = useMemo(() => {
    if (!boardSnapshot || !formulaTargetEnemyId) return null;
    return resolveAutoFormulaTarget(boardSnapshot, formulaTargetEnemyId, availableDamageActions);
  }, [boardSnapshot, formulaTargetEnemyId, availableDamageActions]);

  // 同一フレーム（abs_f）に存在する全ダメージヒット一覧と選択中ヒットの単一解決
  const sameFrameDamageHits = useMemo(
    () =>
      sim && damageLedger
        ? listSameFrameDamageHits(sim, damageLedger, timePoint.abs_f, causalIndex, locale)
        : [],
    [sim, damageLedger, timePoint.abs_f, causalIndex, locale]
  );

  const sameFrameHitSelection = useMemo(
    () =>
      resolveSameFrameDamageHitSelection({
        hits: sameFrameDamageHits,
        subF: timePoint.sub_f,
        selectedHitKey: selectedDamageHitKey,
        preferredEnemyId: selectedEnemyId ?? formulaTargetEnemyId,
        preferredUnitId: lastSelectedHitUnitId,
      }),
    [
      sameFrameDamageHits,
      timePoint.sub_f,
      selectedDamageHitKey,
      selectedEnemyId,
      formulaTargetEnemyId,
      lastSelectedHitUnitId,
    ]
  );

  const selectedFrameHit = sameFrameHitSelection.selectedHit;

  // フレーム移動・チャート更新等で選択中ヒットキーが新フレームに存在しなくなった場合は自動で正規化し無効参照を残さない
  useEffect(() => {
    if (
      selectedDamageHitKey !== null &&
      !sameFrameDamageHits.some((h) => h.hitKey === selectedDamageHitKey)
    ) {
      setSelectedDamageHitKey(sameFrameHitSelection.selectedHitKey);
    }
  }, [selectedDamageHitKey, sameFrameDamageHits, sameFrameHitSelection.selectedHitKey]);

  const activeFormulaCasterId = useMemo(() => {
    if (
      manualFormulaAction &&
      boardSnapshot?.allies[manualFormulaAction.casterId]
    ) {
      return manualFormulaAction.casterId;
    }
    return selectedFrameHit?.unitId ?? autoFormulaTarget?.casterId ?? '';
  }, [manualFormulaAction, boardSnapshot, selectedFrameHit, autoFormulaTarget]);
  const activeFormulaActionId = useMemo(() => {
    if (
      manualFormulaAction &&
      boardSnapshot?.allies[manualFormulaAction.casterId]
    ) {
      return manualFormulaAction.actionId;
    }
    return selectedFrameHit?.actionId ?? autoFormulaTarget?.actionId ?? '';
  }, [manualFormulaAction, boardSnapshot, selectedFrameHit, autoFormulaTarget]);

  const activeFormulaCommandId = manualFormulaAction
    ? undefined
    : (selectedFrameHit?.commandId ?? autoFormulaTarget?.commandId);
  const activeFormulaEventId = manualFormulaAction
    ? undefined
    : (selectedFrameHit?.eventId ?? autoFormulaTarget?.eventId);
  const activeFormulaSeq = manualFormulaAction
    ? undefined
    : (selectedFrameHit?.seq ?? autoFormulaTarget?.seq);

  const hasActiveDmgHit = Boolean(selectedFrameHit ?? autoFormulaTarget?.isAutoHit);
  const activeHitPriority = !manualFormulaAction ? selectedFrameHit?.priority : undefined;
  const evalMoment = useMemo(
    () => resolveBreakdownMaxPriority(evalMomentMode, hasActiveDmgHit, locale, activeHitPriority),
    [evalMomentMode, hasActiveDmgHit, locale, activeHitPriority]
  );

  // 計算式評価用スナップショット（着弾Fでは選択ヒット固有 priority 相当で 92F未凍結→94F凍結や同F連鎖追撃のバフ順序を厳密観測）
  const evalSnapshot = useMemo(() => {
    if (!sim) return null;
    const hpOverrides = damageLedger?.hpSimulation?.frameSnapshots.get(timePoint.abs_f);
    return getStateAt(sim, timePoint.abs_f, timePoint.sub_f, {
      ...(evalMoment.maxPriority !== undefined ? { maxPriority: evalMoment.maxPriority } : {}),
      locale,
      ...(hpOverrides ? { hpSnapshotsOverride: hpOverrides } : {}),
    });
  }, [sim, damageLedger, timePoint.abs_f, timePoint.sub_f, evalMoment.maxPriority, locale]);

  const activeBreakdown = useMemo(() => {
    if (
      !sim ||
      !evalSnapshot ||
      !activeFormulaCasterId ||
      !activeFormulaActionId
    ) {
      return null;
    }

    // 自動モードかつ選択中実ヒットが存在する場合は、DamageLedger で厳密評価済みの breakdown をそのまま単一正本として返す
    if (!manualFormulaAction && selectedFrameHit && evalMomentMode === 'auto') {
      return selectedFrameHit.record.breakdown;
    }

    const effectiveTargetEnemyId =
      (!manualFormulaAction && selectedFrameHit?.targetEnemyId) || formulaTargetEnemyId;
    if (!effectiveTargetEnemyId) {
      return null;
    }

    if (!manualFormulaAction && selectedFrameHit) {
      const matchedEvent = sim.events.find(
        (ev): ev is Extract<(typeof sim.events)[number], { kind: 'effect_hit' }> =>
          ev.kind === 'effect_hit' &&
          ev.effect.type === 'dmg' &&
          ev.id === selectedFrameHit.eventId
      );
      const dmgEff = matchedEvent?.effect.type === 'dmg' ? matchedEvent.effect : undefined;
      const dotApplySnap =
        matchedEvent?.isPeriodicDot &&
        matchedEvent.dotEvaluationMode === 'snapshot_on_apply' &&
        matchedEvent.dotAppliedAtF !== undefined
          ? getStateAt(sim, matchedEvent.dotAppliedAtF, 0, { locale })
          : undefined;
      const preHitOverflowAtk = damageLedger?.hpSimulation?.preHitOverflowAtkByHitKey.get(
        selectedFrameHit.hitId
      );
      return evaluateDamageBreakdown(
        evalSnapshot,
        sim.dataset.rules,
        sim.dataset,
        selectedFrameHit.unitId,
        selectedFrameHit.actionId,
        effectiveTargetEnemyId,
        {
          seq: selectedFrameHit.seq,
          ...(dmgEff
            ? {
                baseMultiplierOverride: dmgEff.mult,
                damageTagsOverride: dmgEff.damage_tags,
                defenseKindOverride: dmgEff.defense_kind,
                ...(dmgEff.can_crit !== undefined ? { canCritOverride: dmgEff.can_crit } : {}),
                ...(dmgEff.guaranteed_crit !== undefined
                  ? { guaranteedCritOverride: dmgEff.guaranteed_crit }
                  : {}),
                critModeSpecOverride: dmgEff.crit_mode,
              }
            : {}),
          ...(matchedEvent?.isPeriodicDot && matchedEvent.dotId && matchedEvent.dotSourceMark
            ? {
                periodicDot: {
                  dotId: matchedEvent.dotId,
                  sourceMark: matchedEvent.dotSourceMark,
                  tickIndex: matchedEvent.dotTickIndex ?? matchedEvent.seq,
                  stacksAtTick: matchedEvent.dotStacksAtTick ?? 1,
                  appliedAtF: matchedEvent.dotAppliedAtF ?? matchedEvent.castAbsF,
                  evaluationMode: matchedEvent.dotEvaluationMode ?? 'dynamic',
                  multFormula: matchedEvent.dotMultFormula,
                  verificationIds: matchedEvent.dotVerificationIds,
                  ...(dotApplySnap ? { applySnapshot: dotApplySnap } : {}),
                },
              }
            : {}),
          ...(preHitOverflowAtk ? { overflowHealAtkOverrides: preHitOverflowAtk } : {}),
          locale,
          ...damageEvalOptions,
        }
      );
    }

    const autoDot = !manualFormulaAction ? autoFormulaTarget?.periodicDot : undefined;
    const autoDotApplySnapshot =
      autoDot?.evaluationMode === 'snapshot_on_apply'
        ? getStateAt(sim, autoDot.appliedAtF, 0, { locale })
        : undefined;
    const matchedLedgerHit =
      !manualFormulaAction && damageLedger?.hpSimulation
        ? damageLedger.hits.find(
            (h) =>
              h.absF === timePoint.abs_f &&
              h.subF === timePoint.sub_f &&
              h.casterId === activeFormulaCasterId &&
              h.actionId === activeFormulaActionId &&
              h.targetEnemyId === effectiveTargetEnemyId &&
              (autoFormulaTarget?.seq === undefined || h.seq === autoFormulaTarget.seq)
          )
        : undefined;
    const preHitOverflowAtk = matchedLedgerHit
      ? damageLedger?.hpSimulation?.preHitOverflowAtkByHitKey.get(matchedLedgerHit.hitId)
      : undefined;
    return evaluateDamageBreakdown(
      evalSnapshot,
      sim.dataset.rules,
      sim.dataset,
      activeFormulaCasterId,
      activeFormulaActionId,
      effectiveTargetEnemyId,
      !manualFormulaAction && autoFormulaTarget?.seq !== undefined
        ? {
            seq: autoFormulaTarget.seq,
            ...(autoFormulaTarget.baseMultiplierOverride !== undefined
              ? { baseMultiplierOverride: autoFormulaTarget.baseMultiplierOverride }
              : {}),
            ...(autoFormulaTarget.damageTagsOverride !== undefined
              ? { damageTagsOverride: autoFormulaTarget.damageTagsOverride }
              : {}),
            ...(autoFormulaTarget.defenseKindOverride !== undefined
              ? { defenseKindOverride: autoFormulaTarget.defenseKindOverride }
              : {}),
            ...(autoDot
              ? {
                  periodicDot: {
                    ...autoDot,
                    ...(autoDotApplySnapshot ? { applySnapshot: autoDotApplySnapshot } : {}),
                  },
                }
              : {}),
            ...(preHitOverflowAtk ? { overflowHealAtkOverrides: preHitOverflowAtk } : {}),
            locale,
            ...damageEvalOptions,
          }
        : {
            ...(preHitOverflowAtk ? { overflowHealAtkOverrides: preHitOverflowAtk } : {}),
            locale,
            ...damageEvalOptions,
          }
    );
  }, [
    sim,
    damageLedger,
    timePoint.abs_f,
    timePoint.sub_f,
    evalSnapshot,
    evalMomentMode,
    selectedFrameHit,
    formulaTargetEnemyId,
    activeFormulaCasterId,
    activeFormulaActionId,
    manualFormulaAction,
    autoFormulaTarget,
    locale,
    damageEvalOptions,
  ]);

  // チャート切替ハンドラ
  const handleSelectChart = useCallback(
    (chartId: string, nextDataset?: GameDataset) => {
      const targetDataset = nextDataset ?? dataset;
      setSelectedChartId(chartId);
      setIsPlaying(false);
      setTimePoint({ abs_f: 0, sub_f: 0 });
      setSelectedEnemyId(null);
      setSelectedAllyId(null);
      setSelectedAllySummonId(null);
      setSelectedDamageHitKey(null);
      setLastSelectedHitUnitId(null);
      setHoveredSourceUnitId(null);
      setHoveredCommandId(null);
      setHoveredEasyReplayItem(null);
      setPinnedEasyReplayId(null);
      setManualFormulaAction(null);
      const nextChart = targetDataset?.charts[chartId];
      const nextRoster =
        nextChart && targetDataset ? resolveChartRoster(targetDataset, nextChart) : undefined;
      const nextStage = nextChart ? targetDataset?.stages[nextChart.stage_id] : undefined;
      editor.resetEditorForChart(nextChart, nextRoster);
      stageEditor.resetStageEditorForStage(nextStage);
    },
    [dataset, editor.resetEditorForChart, stageEditor.resetStageEditorForStage]
  );

  // シーク・コマ送りハンドラ群（明示的な再生操作時はオートホールド記憶とピン留めをクリーンにクリア）
  const handleSeek = useCallback(
    (absF: number, subF: number) => {
      editor.clearAutoHoldMemory();
      setPinnedEasyReplayId(null);
      setIsPlaying(false);
      setTimePoint({ abs_f: Math.max(0, Math.min(maxFrame, absF)), sub_f: Math.max(0, subF) });
    },
    [maxFrame, editor.clearAutoHoldMemory]
  );

  // かんたんリプレイ行クリック: 発動フレームへ即時シーク＋盤面ハイライトピン留め切替＋編集モード時選択同期
  const handleSelectEasyReplayItem = useCallback(
    (item: EasyReplayActionItem) => {
      editor.clearAutoHoldMemory();
      setIsPlaying(false);
      setTimePoint({
        abs_f: Math.max(0, Math.min(maxFrame, item.absF)),
        sub_f: Math.max(0, item.subF),
      });
      setPinnedEasyReplayId((prev) => (prev === item.id ? null : item.id));
      if (editor.isEditMode && item.commandId) {
        editor.setSelectedCommandId(item.commandId);
      }
    },
    [maxFrame, editor.clearAutoHoldMemory, editor.isEditMode, editor.setSelectedCommandId]
  );

  const handleStepForward = useCallback(() => {
    editor.clearAutoHoldMemory();
    setPinnedEasyReplayId(null);
    setIsPlaying(false);
    setTimePoint((prev) => stepForward(prev, maxFrame, subFrameIndex));
  }, [maxFrame, subFrameIndex, editor.clearAutoHoldMemory]);

  const handleStepBackward = useCallback(() => {
    editor.clearAutoHoldMemory();
    setPinnedEasyReplayId(null);
    setIsPlaying(false);
    setTimePoint((prev) => stepBackward(prev, subFrameIndex));
  }, [subFrameIndex, editor.clearAutoHoldMemory]);

  const handleJumpBackward1s = useCallback(() => {
    editor.clearAutoHoldMemory();
    setPinnedEasyReplayId(null);
    setIsPlaying(false);
    const step1s = sim ? sim.fps : 15;
    setTimePoint((prev) => jumpFrames(prev, -step1s, maxFrame));
  }, [sim, maxFrame, editor.clearAutoHoldMemory]);

  const handleJumpForward1s = useCallback(() => {
    editor.clearAutoHoldMemory();
    setPinnedEasyReplayId(null);
    setIsPlaying(false);
    const step1s = sim ? sim.fps : 15;
    setTimePoint((prev) => jumpFrames(prev, step1s, maxFrame));
  }, [sim, maxFrame, editor.clearAutoHoldMemory]);

  const handleSnapPrevEvent = useCallback(() => {
    editor.clearAutoHoldMemory();
    setPinnedEasyReplayId(null);
    setIsPlaying(false);
    setTimePoint((prev) => snapToAdjacentEvent(prev, eventTimePoints, 'prev'));
  }, [eventTimePoints, editor.clearAutoHoldMemory]);

  const handleSnapNextEvent = useCallback(() => {
    editor.clearAutoHoldMemory();
    setPinnedEasyReplayId(null);
    setIsPlaying(false);
    setTimePoint((prev) => snapToAdjacentEvent(prev, eventTimePoints, 'next'));
  }, [eventTimePoints, editor.clearAutoHoldMemory]);

  const handleSnapPrevDamage = useCallback(() => {
    editor.clearAutoHoldMemory();
    setPinnedEasyReplayId(null);
    setIsPlaying(false);
    setTimePoint((prev) => snapToAdjacentDamageFrame(prev, damageFrames, 'prev'));
  }, [damageFrames, editor.clearAutoHoldMemory]);

  const handleSnapNextDamage = useCallback(() => {
    editor.clearAutoHoldMemory();
    setPinnedEasyReplayId(null);
    setIsPlaying(false);
    setTimePoint((prev) => snapToAdjacentDamageFrame(prev, damageFrames, 'next'));
  }, [damageFrames, editor.clearAutoHoldMemory]);

  const resolveStageEnemyIdForHit = useCallback(
    (targetEnemyId?: string, routedTargetEnemyId?: string): string | null => {
      if (!sim) return null;
      if (targetEnemyId && sim.stage.enemies.some((e) => e.instance_id === targetEnemyId)) {
        return targetEnemyId;
      }
      if (
        routedTargetEnemyId &&
        sim.stage.enemies.some((e) => e.instance_id === routedTargetEnemyId)
      ) {
        return routedTargetEnemyId;
      }
      return null;
    },
    [sim]
  );

  const handleSelectSameFrameHit = useCallback(
    (hit: SameFrameDamageHitOption) => {
      editor.clearAutoHoldMemory();
      setPinnedEasyReplayId(null);
      setIsPlaying(false);
      setSelectedDamageHitKey(hit.hitKey);
      setLastSelectedHitUnitId(hit.unitId);
      setManualFormulaAction(null);
      if (
        hit.absF !== timePointRef.current.abs_f ||
        hit.subF !== timePointRef.current.sub_f
      ) {
        setTimePoint({
          abs_f: Math.max(0, Math.min(maxFrame, hit.absF)),
          sub_f: Math.max(0, hit.subF),
        });
      }
      const stageEnemyId = resolveStageEnemyIdForHit(
        hit.targetEnemyId,
        hit.routedTargetEnemyId
      );
      if (stageEnemyId) {
        setSelectedEnemyId(stageEnemyId);
        setSelectedAllyId(null);
        setSelectedAllySummonId(null);
      }
    },
    [maxFrame, editor.clearAutoHoldMemory, resolveStageEnemyIdForHit]
  );

  const handleSelectDamageHitKey = useCallback(
    (hitKey: string) => {
      setSelectedDamageHitKey(hitKey);
      setManualFormulaAction(null);
      const hit = damageLedger?.hits.find((h) => h.hitId === hitKey);
      if (hit) {
        setLastSelectedHitUnitId(hit.casterId);
        const stageEnemyId = resolveStageEnemyIdForHit(
          hit.targetEnemyId,
          hit.routedTargetEnemyId
        );
        if (stageEnemyId) {
          setSelectedEnemyId(stageEnemyId);
          setSelectedAllyId(null);
          setSelectedAllySummonId(null);
        }
      }
    },
    [damageLedger, resolveStageEnemyIdForHit]
  );

  const handleClickDamagePin = useCallback(
    (absF: number, subF: number, targetEnemyId?: string, hitKey?: string) => {
      editor.clearAutoHoldMemory();
      setPinnedEasyReplayId(null);
      setIsPlaying(false);
      setTimePoint({ abs_f: Math.max(0, Math.min(maxFrame, absF)), sub_f: Math.max(0, subF) });
      const matchedHit = hitKey ? damageLedger?.hits.find((h) => h.hitId === hitKey) : undefined;
      setSelectedDamageHitKey(hitKey ?? null);
      if (matchedHit) {
        setLastSelectedHitUnitId(matchedHit.casterId);
      }
      const stageEnemyId = resolveStageEnemyIdForHit(
        targetEnemyId ?? matchedHit?.targetEnemyId,
        matchedHit?.routedTargetEnemyId
      );
      if (stageEnemyId) {
        setSelectedEnemyId(stageEnemyId);
        setSelectedAllyId(null);
        setSelectedAllySummonId(null);
      }
      setManualFormulaAction(null);
      setActiveTab('formula');
    },
    [maxFrame, editor.clearAutoHoldMemory, damageLedger, resolveStageEnemyIdForHit]
  );

  const handleResetStart = useCallback(() => {
    editor.clearAutoHoldMemory();
    setPinnedEasyReplayId(null);
    setIsPlaying(false);
    setTimePoint(resetToStart());
  }, [editor.clearAutoHoldMemory]);

  const timePointRef = useRef<TimePoint>(timePoint);
  timePointRef.current = timePoint;

  const handleTogglePlay = useCallback(() => {
    editor.clearAutoHoldMemory();
    setPinnedEasyReplayId(null);
    if (isPlayingRef.current) {
      setIsPlaying(false);
      return;
    }
    const guard = evaluatePlayStartWithConflictGuard(
      timePointRef.current,
      maxFrame,
      conflictFramesRef.current
    );
    timePointRef.current = guard.nextPoint;
    setTimePoint(guard.nextPoint);
    if (!guard.playing && guard.stoppedAtConflictFrame !== null) {
      setIsPlaying(false);
      triggerConflictStopNotice(guard.stoppedAtConflictFrame);
      return;
    }
    setConflictStopNotice(null);
    setIsPlaying(true);
  }, [maxFrame, editor.clearAutoHoldMemory, triggerConflictStopNotice]);

  // 15fps requestAnimationFrame 再生ループ（アンマウント・停止時に100%解放）

  useEffect(() => {
    if (!isPlaying || !sim) {
      return;
    }

    let rafId = 0;
    let lastTs: number | null = null;
    let accMs = 0;
    const stepIntervalMs = 1000 / Math.max(1, sim.fps);

    const tick = (now: number) => {
      if (lastTs !== null) {
        const deltaMs = Math.min(250, now - lastTs);
        accMs += deltaMs * playbackSpeed;

        if (accMs >= stepIntervalMs) {
          const steps = Math.floor(accMs / stepIntervalMs);
          accMs -= steps * stepIntervalMs;

          const guard = stepPlaybackFrameWithConflictGuard(
            timePointRef.current,
            steps,
            maxFrame,
            subFrameIndex,
            conflictFramesRef.current
          );

          timePointRef.current = guard.nextPoint;
          setTimePoint(guard.nextPoint);

          if (!guard.playing) {
            setIsPlaying(false);
            if (guard.stoppedAtConflictFrame !== null) {
              triggerConflictStopNotice(guard.stoppedAtConflictFrame);
            }
            return;
          }
        }
      }
      lastTs = now;
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, [isPlaying, sim, playbackSpeed, maxFrame, subFrameIndex, triggerConflictStopNotice]);

  // Fキー押しっぱなし局長権能ターゲティング制御（1回発動で即解除・再押下まで再待機しない安全設計）
  const fKeyHeldRef = useRef<boolean>(false);
  const fKeyConsumedRef = useRef<boolean>(false);
  const targetingActionRef = useRef<BoardTargetingState | null>(editor.targetingAction);
  targetingActionRef.current = editor.targetingAction;

  const handleExecuteTargetingAtTile = useCallback(
    (pos: GridPos) => {
      const currentTarget = targetingActionRef.current;
      if (!currentTarget) return;
      if (currentTarget.source === 'hotkey_f') {
        fKeyConsumedRef.current = true;
      }
      editor.handleCastSkillOnBoard(currentTarget.actorId, currentTarget.actionId, pos);
    },
    [editor.handleCastSkillOnBoard]
  );

  const handleCancelTargeting = useCallback(() => {
    if (targetingActionRef.current?.source === 'hotkey_f') {
      fKeyConsumedRef.current = true;
    }
    editor.deactivateEditorActor();
  }, [editor.deactivateEditorActor]);

  // 左手完結キーボードショートカット ＋ Fキー押しっぱなし局長権能（入力欄フォーカス時は無効化）
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // 一時的なリソース不足不発警告が表示中の場合、修飾キー単体を除く任意キー押下で即座に消去する。
      // preventDefault や return は行わず、INPUT 入力や既存ショートカット操作を一切阻害しない。
      if (
        transientWarningRef.current &&
        isDismissableWarningKey({
          key: event.key,
          code: event.code,
          shiftKey: event.shiftKey,
          ctrlKey: event.ctrlKey,
          metaKey: event.metaKey,
          altKey: event.altKey,
        })
      ) {
        setTransientWarning(null);
      }

      if (event.key === 'Escape' && !event.isComposing && !event.defaultPrevented) {
        if (verificationModal.open) {
          event.preventDefault();
          handleCloseVerificationModal();
          return;
        }
        if (editor.isPickingTile) {
          event.preventDefault();
          editor.setIsPickingTile(false);
          return;
        }
        if (
          stageEditor.paintTool !== 'none' ||
          stageEditor.isPickingEnemyPos ||
          stageEditor.isPickingPathPoint
        ) {
          event.preventDefault();
          stageEditor.clearStageBoardModes();
          return;
        }
        if (targetingActionRef.current || editor.activeEditorActorId) {
          event.preventDefault();
          if (targetingActionRef.current?.source === 'hotkey_f') {
            fKeyConsumedRef.current = true;
          }
          editor.deactivateEditorActor();
          setSelectedAllyId(null);
          setSelectedAllySummonId(null);
          return;
        }
        if (isMobileMenuOpen) {
          event.preventDefault();
          setIsMobileMenuOpen(false);
          return;
        }
        if (isMobileTimelineOpen) {
          event.preventDefault();
          setIsMobileTimelineOpen(false);
          return;
        }
        if (showShortcutHelp) {
          event.preventDefault();
          setShowShortcutHelp(false);
          return;
        }
        setPinnedEasyReplayId(null);
        setSelectedAllySummonId(null);
      }

      const target = event.target as HTMLElement | null;
      const match = resolveShortcutAction(
        {
          key: event.key,
          code: event.code,
          shiftKey: event.shiftKey,
          ctrlKey: event.ctrlKey,
          metaKey: event.metaKey,
          altKey: event.altKey,
          isComposing: event.isComposing,
          target: target
            ? {
                tagName: target.tagName,
                isContentEditable: target.isContentEditable,
                contentEditable: target.contentEditable,
              }
            : null,
        },
        {
          isEditMode: editor.isEditMode,
          isModalOpen:
            verificationModal.open || showShortcutHelp || isMobileMenuOpen || isMobileTimelineOpen,
        }
      );

      if (!match) {
        return;
      }

      if (match.action === 'hold_chief_potestas') {
        const chiefEnabled = Boolean(editorRuntimeRef.current.sim?.stage.chief_enabled);
        if (!chiefEnabled || !editor.activePotestasId) {
          return;
        }
        if (!event.repeat && !fKeyHeldRef.current && !fKeyConsumedRef.current) {
          fKeyHeldRef.current = true;
          editor.startTargeting('chief', editor.activePotestasId, 'hotkey_f');
        }
        return;
      }

      if (match.action === 'undo_edit' || match.action === 'redo_edit') {
        const stageState = stageEditor.activeStageStateRef.current;
        if (
          activeTab === 'stage' &&
          stageState &&
          (stageState.past.length > 0 || stageState.future.length > 0)
        ) {
          event.preventDefault();
          if (match.action === 'undo_edit') {
            stageEditor.handleUndoStageEdit();
          } else {
            stageEditor.handleRedoStageEdit();
          }
          return;
        }
        const rosterState = editor.activeRosterStateRef.current;
        if (
          activeTab === 'roster' &&
          rosterState &&
          (rosterState.past.length > 0 || rosterState.future.length > 0)
        ) {
          event.preventDefault();
          if (match.action === 'undo_edit') {
            editor.handleUndoRosterEdit();
          } else {
            editor.handleRedoRosterEdit();
          }
          return;
        }
        const canTriggerEditHistory =
          editor.isEditMode || Boolean(editor.activeEditorStateRef.current?.isDirty);
        if (!canTriggerEditHistory) {
          return;
        }
        event.preventDefault();
        if (match.action === 'undo_edit') {
          editor.handleUndoEdit();
        } else {
          editor.handleRedoEdit();
        }
        return;
      }

      if (match.preventDefault) {
        event.preventDefault();
      }

      switch (match.action) {
        case 'toggle_play':
          handleTogglePlay();
          break;
        case 'step_backward':
          handleStepBackward();
          break;
        case 'step_forward':
          handleStepForward();
          break;
        case 'jump_backward_1s':
          handleJumpBackward1s();
          break;
        case 'jump_forward_1s':
          handleJumpForward1s();
          break;
        case 'snap_prev_event':
          handleSnapPrevEvent();
          break;
        case 'snap_next_event':
          handleSnapNextEvent();
          break;
        case 'snap_prev_damage':
          handleSnapPrevDamage();
          break;
        case 'snap_next_damage':
          handleSnapNextDamage();
          break;
        case 'reset_start':
          handleResetStart();
          break;
        case 'toggle_move_filter':
          setShowAllMoves((prev) => !prev);
          break;
        case 'cycle_time_mode':
          setTimeDisplayMode((prev) => cycleTimeDisplayMode(prev));
          break;
        case 'speed_down':
          setPlaybackSpeed((prev) => stepPlaybackSpeed(prev, 'down'));
          break;
        case 'speed_up':
          setPlaybackSpeed((prev) => stepPlaybackSpeed(prev, 'up'));
          break;
        case 'set_resolution_1':
          setResolutionMode(1);
          break;
        case 'set_resolution_2':
          setResolutionMode(2);
          break;
        case 'set_resolution_3':
          setResolutionMode(3);
          break;
      }
    };

    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() === 'f') {
        fKeyHeldRef.current = false;
        fKeyConsumedRef.current = false;
        if (targetingActionRef.current?.source === 'hotkey_f') {
          editor.clearTargeting(true);
        }
      }
    };

    const onWindowBlur = () => {
      fKeyHeldRef.current = false;
      fKeyConsumedRef.current = false;
      if (targetingActionRef.current?.source === 'hotkey_f') {
        editor.clearTargeting(true);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onWindowBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onWindowBlur);
    };
  }, [
    verificationModal.open,
    handleCloseVerificationModal,
    showShortcutHelp,
    isMobileMenuOpen,
    isMobileTimelineOpen,
    activeTab,
    editor.isPickingTile,
    editor.setIsPickingTile,
    editor.isEditMode,
    editor.activeEditorActorId,
    editor.deactivateEditorActor,
    editor.activePotestasId,
    editor.activeEditorStateRef,
    editor.activeRosterStateRef,
    editor.startTargeting,
    editor.clearTargeting,
    editor.handleUndoEdit,
    editor.handleRedoEdit,
    editor.handleUndoRosterEdit,
    editor.handleRedoRosterEdit,
    stageEditor.paintTool,
    stageEditor.isPickingEnemyPos,
    stageEditor.isPickingPathPoint,
    stageEditor.clearStageBoardModes,
    stageEditor.activeStageStateRef,
    stageEditor.handleUndoStageEdit,
    stageEditor.handleRedoStageEdit,
    handleTogglePlay,
    handleStepBackward,
    handleStepForward,
    handleJumpBackward1s,
    handleJumpForward1s,
    handleSnapPrevEvent,
    handleSnapNextEvent,
    handleSnapPrevDamage,
    handleSnapNextDamage,
    handleResetStart,
  ]);

  // ローカル YAML 統合適用（ファイル選択・ドラッグ＆ドロップ・クリップボード読込共通）
  const applyUploadedBatch = useCallback(
    (uploaded: UploadedYamlFile[]): boolean => {
      if (uploaded.length === 0) return false;

      const mergeOutcome = applyUploadedYamlFiles(rawFiles, uploaded, locale);
      if (!mergeOutcome.result.ok) {
        setUploadErrors(mergeOutcome.result.issues);
        return false;
      }

      setUploadErrors([]);
      setFatalIssues([]);
      setRawFiles(mergeOutcome.mergedRawFiles);
      setDataset(mergeOutcome.result.data);
      setDatasetRevision((rev) => rev + 1);
      setUploadedLabels((prev) => {
        const next = new Set(prev);
        for (const lbl of mergeOutcome.appliedLabels) {
          next.add(lbl);
        }
        return Array.from(next);
      });

      if (
        mergeOutcome.preferredChartId &&
        mergeOutcome.result.data.charts[mergeOutcome.preferredChartId]
      ) {
        handleSelectChart(mergeOutcome.preferredChartId, mergeOutcome.result.data);
      } else {
        const keepId =
          effectiveChartId && mergeOutcome.result.data.charts[effectiveChartId]
            ? effectiveChartId
            : pickInitialChartId(mergeOutcome.result.data);
        const keepChart = mergeOutcome.result.data.charts[keepId];
        const keepRoster = keepChart
          ? resolveChartRoster(mergeOutcome.result.data, keepChart)
          : undefined;
        const keepStageId =
          mergeOutcome.preferredStageId &&
          mergeOutcome.result.data.stages[mergeOutcome.preferredStageId]
            ? mergeOutcome.preferredStageId
            : keepChart?.stage_id;
        const keepStage = keepStageId
          ? mergeOutcome.result.data.stages[keepStageId]
          : undefined;
        editor.resetEditorForChart(keepChart, keepRoster);
        stageEditor.resetStageEditorForStage(keepStage, {
          selectStageId:
            keepStageId && keepStageId !== keepChart?.stage_id ? keepStageId : null,
        });
      }
      return true;
    },
    [
      rawFiles,
      handleSelectChart,
      effectiveChartId,
      editor.resetEditorForChart,
      stageEditor.resetStageEditorForStage,
      locale,
    ]
  );

  // ローカル YAML 読込（ファイル選択・ドラッグ＆ドロップ共通）
  const handleUploadFiles = useCallback(
    async (fileList: FileList | File[]) => {
      const files = Array.from(fileList);
      if (files.length === 0) return;

      const uploaded: UploadedYamlFile[] = [];
      for (const file of files) {
        try {
          const content = await file.text();
          uploaded.push({ name: file.name, content });
        } catch (err: unknown) {
          setUploadErrors([
            {
              code: 'YAML_SYNTAX_ERROR',
              source: file.name,
              path: '(file)',
              message: err instanceof Error ? err.message : t('app.fileReadError'),
            },
          ]);
          return;
        }
      }

      applyUploadedBatch(uploaded);
    },
    [applyUploadedBatch, t]
  );

  // クリップボード／テキスト直接貼り付けからの YAML 読込（Zero Trust + safety_guard 経由）
  const handleImportYamlText = useCallback(
    (yamlText: string, fileName: string = 'clipboard.yaml'): boolean => {
      return applyUploadedBatch([{ name: fileName, content: yamlText }]);
    },
    [applyUploadedBatch]
  );

  const handleResetBundledData = useCallback(() => {
    const freshRaw = getBundledRawFiles();
    const res = loadDatasetFromRawFiles(freshRaw, { locale });
    setUploadErrors([]);
    setUploadedLabels([]);
    setRawFiles(freshRaw);
    setDatasetRevision((rev) => rev + 1);
    if (res.ok) {
      setFatalIssues([]);
      setDataset(res.data);
      stageEditor.resetStageEditorForStage(undefined, { clearCustomStages: true });
      handleSelectChart(pickInitialChartId(res.data), res.data);
    } else {
      setDataset(null);
      setFatalIssues(res.issues);
      editor.resetEditorForChart(undefined);
      stageEditor.resetStageEditorForStage(undefined, { clearCustomStages: true });
    }
  }, [handleSelectChart, editor.resetEditorForChart, stageEditor.resetStageEditorForStage, locale]);

  // 盤面ユニット選択連動
  const handleSelectEnemyFromBoard = useCallback((enemyId: string) => {
    setPinnedEasyReplayId(null);
    setSelectedEnemyId(enemyId);
    setSelectedDamageHitKey(null);
    setSelectedAllyId(null);
    setSelectedAllySummonId(null);
    setActiveTab('formula');
  }, []);

  const handleSelectAllyFromBoard = useCallback((allyId: string) => {
    setPinnedEasyReplayId(null);
    setSelectedAllyId((prev) => (prev === allyId ? null : allyId));
    setSelectedEnemyId(null);
    setSelectedAllySummonId(null);
  }, []);

  const handleSelectAllySummonFromBoard = useCallback((summonInstanceId: string) => {
    setPinnedEasyReplayId(null);
    setSelectedAllySummonId((prev) => (prev === summonInstanceId ? null : summonInstanceId));
    setSelectedAllyId(null);
    setSelectedEnemyId(null);
  }, []);

  const handleClearSelection = useCallback(() => {
    setPinnedEasyReplayId(null);
    setSelectedEnemyId(null);
    setSelectedAllyId(null);
    setSelectedAllySummonId(null);
    if (targetingActionRef.current?.source === 'hotkey_f') {
      fKeyConsumedRef.current = true;
    }
    editor.deactivateEditorActor();
  }, [editor.deactivateEditorActor]);

  // バンドル初期データそのものが破損している場合の安全フォールバック画面
  if (
    !dataset ||
    !editor.activeEditorState ||
    !editor.activeRosterState ||
    !stageEditor.activeStageState ||
    !sim ||
    !boardSnapshot ||
    !evalSnapshot ||
    !damageSummary
  ) {
    return (
      <div style={{ padding: '20px', height: '100vh', overflow: 'auto' }}>
        <ErrorPanel
          variant="full"
          title={t('app.fatalErrorTitle')}
          issues={
            fatalIssues.length > 0
              ? fatalIssues
              : [
                  {
                    code: 'MISSING_REFERENCE',
                    source: 'dataset',
                    path: '(root)',
                    message: t('app.noChartError'),
                  },
                ]
          }
          onResetBundled={handleResetBundledData}
        />
      </div>
    );
  }

  const selectedCommandForEdit =
    editor.selectedCommandId !== null
      ? (editor.activeEditorState.draftChart.commands.find(
          (c) => c.id === editor.selectedCommandId
        ) ?? null)
      : editor.activeEditorActorId !== null
        ? null
        : (editor.activeEditorState.draftChart.commands[0] ?? null);
  const pickingTargetLabel = selectedCommandForEdit
    ? `${formatCommandActorLabel(
        sim.dataset,
        selectedCommandForEdit.actor,
        selectedCommandForEdit.summon_id,
        locale
      )}「${resolveActionLabel(
        sim.dataset,
        selectedCommandForEdit.actor,
        selectedCommandForEdit.action_id,
        locale
      )}」 (${selectedCommandForEdit.id})`
    : undefined;
  const pickingIsAllyMove = isAllyMoveCommand(sim.dataset, selectedCommandForEdit);
  const pickingMoveAnchorPos: GridPos | null = (() => {
    if (!pickingIsAllyMove || !selectedCommandForEdit || !boardSnapshot) {
      return null;
    }
    if (selectedCommandForEdit.summon_id) {
      const matchedSummon = (boardSnapshot.allySummons ?? []).find(
        (s) =>
          s.sourceUnitId === selectedCommandForEdit.actor &&
          s.summonId === selectedCommandForEdit.summon_id
      );
      return matchedSummon ? matchedSummon.pos : null;
    }
    return boardSnapshot.allies[selectedCommandForEdit.actor]?.pos ?? null;
  })();

  return (
    <TooltipProvider>
      <div
        className={`app-shell viewport-${viewportMode}${isMobileViewport ? ' is-mobile-viewport' : ''}${
          isDraggingOver ? ' is-dragging' : ''
        }`}
        data-drop-hint={t('app.dropHint')}
        onDragEnter={(e) => {
          e.preventDefault();
          dragDepthRef.current += 1;
          setIsDraggingOver(true);
        }}
        onDragOver={(e) => {
          e.preventDefault();
        }}
        onDragLeave={(e) => {
          e.preventDefault();
          dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
          if (dragDepthRef.current === 0) {
            setIsDraggingOver(false);
          }
        }}
        onDrop={(e) => {
          e.preventDefault();
          dragDepthRef.current = 0;
          setIsDraggingOver(false);
          if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
            void handleUploadFiles(e.dataTransfer.files);
          }
        }}
      >
        {/* 上部ヘッダ ＋ ローカルYAML検証エラーバナー（発生時のみ） */}
        <div className="app-header-wrap">
          <HeaderBar
            charts={charts}
            selectedChartId={effectiveChartId}
            onSelectChart={handleSelectChart}
            absF={timePoint.abs_f}
            subF={timePoint.sub_f}
            timeLimitF={sim.timeLimitF}
            fps={sim.fps}
            timeDisplayMode={timeDisplayMode}
            onCycleTimeDisplayMode={() => setTimeDisplayMode((prev) => cycleTimeDisplayMode(prev))}
            uiScale={uiScale}
            onCycleUiScale={handleCycleUiScale}
            paneLayoutOrder={paneLayoutOrder}
            onTogglePaneLayout={handleTogglePaneLayout}
            damageDisplayMode={damageDisplayMode}
            onToggleDamageDisplayMode={handleToggleDamageDisplayMode}
            critMode={critMode}
            onChangeCritMode={setCritMode}
            isPlaying={isPlaying}
            onTogglePlay={handleTogglePlay}
            playbackSpeed={playbackSpeed}
            onSelectSpeed={setPlaybackSpeed}
            onStepBackward={handleStepBackward}
            onStepForward={handleStepForward}
            onJumpBackward1s={handleJumpBackward1s}
            onJumpForward1s={handleJumpForward1s}
            onSnapPrevEvent={handleSnapPrevEvent}
            onSnapNextEvent={handleSnapNextEvent}
            onSnapPrevDamage={handleSnapPrevDamage}
            onSnapNextDamage={handleSnapNextDamage}
            damageFrameCount={damageFrames.length}
            onResetStart={handleResetStart}
            showAllMoves={showAllMoves}
            onToggleShowAllMoves={() => setShowAllMoves((prev) => !prev)}
            resolutionMode={resolutionMode}
            onSelectResolutionMode={setResolutionMode}
            onUploadFiles={(files) => void handleUploadFiles(files)}
            hasLocalOverrides={uploadedLabels.length > 0}
            uploadedLabels={uploadedLabels}
            onResetBundledData={handleResetBundledData}
            onOpenShortcutHelp={() => setShowShortcutHelp(true)}
            isEditMode={editor.isEditMode}
            onToggleEditMode={editor.handleToggleEditMode}
            skillPaletteMode={skillPaletteMode}
            onToggleSkillPaletteMode={handleToggleSkillPaletteMode}
            isDirty={editor.activeEditorState.isDirty}
            canUndo={editor.activeEditorState.past.length > 0}
            canRedo={editor.activeEditorState.future.length > 0}
            onUndo={editor.handleUndoEdit}
            onRedo={editor.handleRedoEdit}
            onResetEdits={editor.handleResetEdits}
            onCopyYaml={editor.handleCopyYaml}
            yamlCopied={editor.yamlCopied}
            onDownloadYaml={editor.handleDownloadYaml}
            chartVerification={chartVerification}
            onOpenVerificationModal={handleOpenVerificationModal}
            viewportMode={viewportMode}
            onOpenMobileMenu={() => setIsMobileMenuOpen(true)}
            isLandscapeFullscreen={isLandscapeFullscreen}
            onToggleLandscapeFullscreen={() => void handleToggleLandscapeFullscreen()}
          />
          {uploadErrors.length > 0 && (
            <ErrorPanel
              title={t('app.uploadErrorTitle')}
              issues={uploadErrors}
              onDismiss={() => setUploadErrors([])}
              onResetBundled={uploadedLabels.length > 0 ? handleResetBundledData : undefined}
            />
          )}
        </div>

        {/* 中段: 既定は左 インスペクタ / 右 2Dタクティカル盤面（左右入替トグル対応・CSS order により状態維持のまま入替） */}
        <main className={`middle-panes layout-${paneLayoutOrder}`}>
          <InspectorPane
            sim={sim}
            evalSnapshot={evalSnapshot}
            resourceSnapshot={resourceSnapshot}
            causalIndex={causalIndex}
            activeTab={activeTab}
            onSelectTab={setActiveTab}
            absF={timePoint.abs_f}
            subF={timePoint.sub_f}
            timeDisplayMode={timeDisplayMode}
            damageDisplayMode={damageDisplayMode}
            enemyDefOverride={enemyDefOverride}
            enemyMdfOverride={enemyMdfOverride}
            onChangeEnemyDefOverride={setEnemyDefOverride}
            onChangeEnemyMdfOverride={setEnemyMdfOverride}
            includeSlotStats={includeSlotStats}
            onChangeIncludeSlotStats={setIncludeSlotStats}
            critMode={critMode}
            onChangeCritMode={setCritMode}
            uiScale={uiScale}
            resolutionMode={resolutionMode}
            showAllMoves={showAllMoves}
            filteredLogRows={filteredLogRows}
            easyReplayFeed={easyReplayFeed}
            onCopyBattleLog={handleCopyBattleLog}
            battleLogCopied={battleLogCopied}
            onDownloadBattleLog={handleDownloadBattleLog}
            isPlaying={isPlaying}
            pinnedEasyReplayId={pinnedEasyReplayItem?.id ?? null}
            onHoverEasyReplayItem={setHoveredEasyReplayItem}
            onSelectEasyReplayItem={handleSelectEasyReplayItem}
            diagnostics={diagnostics}
            onSeek={handleSeek}
            breakdown={activeBreakdown}
            enemyDamageSummary={
              formulaTargetEnemyId ? (damageSummary.byEnemy[formulaTargetEnemyId] ?? null) : null
            }
            selectedEnemyId={formulaTargetEnemyId}
            onSelectEnemy={(enemyId) => {
              setSelectedEnemyId(enemyId);
              setSelectedDamageHitKey(null);
              setSelectedAllyId(null);
              setSelectedAllySummonId(null);
            }}
            onJumpToHit={(f, sf, enemyId, hitKey) =>
              handleClickDamagePin(f, sf, enemyId, hitKey)
            }
            sameFrameHitSelection={sameFrameHitSelection}
            onSelectSameFrameHit={handleSelectSameFrameHit}
            onSelectDamageHitKey={handleSelectDamageHitKey}
            availableActions={availableDamageActions}
            activeCasterId={activeFormulaCasterId}
            activeActionId={activeFormulaActionId}
            activeCommandId={activeFormulaCommandId}
            activeEventId={activeFormulaEventId}
            activeSeq={activeFormulaSeq}
            isManualAction={manualFormulaAction !== null}
            isAutoHit={hasActiveDmgHit}
            onSelectManualAction={(casterId, actionId) =>
              setManualFormulaAction({ casterId, actionId })
            }
            onResetAutoAction={() => setManualFormulaAction(null)}
            evalMomentMode={evalMomentMode}
            evalMomentLabel={evalMoment.label}
            onChangeEvalMomentMode={setEvalMomentMode}
            hoveredSourceUnitId={hoveredSourceUnitId}
            onHoverSource={setHoveredSourceUnitId}
            hoveredCommandId={hoveredCommandId}
            onHoverCommand={setHoveredCommandId}
            draftChart={editor.activeEditorState.draftChart}
            maxFrame={maxFrame}
            isEditMode={editor.isEditMode}
            isDirty={editor.activeEditorState.isDirty}
            onEnableEditMode={editor.handleEnableEditMode}
            selectedCommandId={selectedCommandForEdit?.id ?? null}
            onSelectCommand={editor.setSelectedCommandId}
            activeEditorActorId={editor.activeEditorActorId}
            explicitCommandSelectSeq={editor.explicitCommandSelectSeq}
            onUpdateCommand={editor.handleUpdateCommand}
            onUpdateCommandMemo={editor.handleUpdateCommandMemo}
            onDuplicateCommand={editor.handleDuplicateCommand}
            onDeleteCommand={editor.handleDeleteCommand}
            onSetEnemyDefeat={editor.handleSetEnemyDefeat}
            onSetWaveClear={editor.handleSetWaveClear}
            isPickingTile={editor.isPickingTile}
            onTogglePickTile={() => editor.setIsPickingTile((prev) => !prev)}
            activePotestasId={editor.activePotestasId}
            defaultPotestasId={editor.defaultPotestasId}
            onSelectPotestas={editor.setActivePotestasId}
            draftRoster={editor.activeRosterState.draftRoster}
            isRosterDirty={editor.activeRosterState.isDirty}
            canUndoRoster={editor.activeRosterState.past.length > 0}
            canRedoRoster={editor.activeRosterState.future.length > 0}
            onUndoRoster={editor.handleUndoRosterEdit}
            onRedoRoster={editor.handleRedoRosterEdit}
            onResetRoster={editor.handleResetRosterEdits}
            onCopyRosterYaml={editor.handleCopyRosterYaml}
            rosterYamlCopied={editor.rosterYamlCopied}
            onDownloadRosterYaml={editor.handleDownloadRosterYaml}
            onUpdateRosterUnitParams={editor.handleUpdateRosterUnitParams}
            onSetAllSkillLevels={editor.handleSetAllSkillLevels}
            onSetRosterUnitAssist={editor.handleSetRosterUnitAssist}
            onEquipCrimebrand={editor.handleEquipCrimebrand}
            onUnequipCrimebrand={editor.handleUnequipCrimebrand}
            onTransferCrimebrand={editor.handleTransferCrimebrand}
            onReplaceUnitCrimebrands={editor.handleReplaceUnitCrimebrands}
            onReplaceUnitCrimebrandsWithTransfer={editor.handleReplaceUnitCrimebrandsWithTransfer}
            onAddConvictToRoster={editor.handleAddConvictToRoster}
            onRemoveConvictFromRoster={editor.handleRemoveConvictFromRoster}
            onReplaceConvictInRoster={editor.handleReplaceConvictInRoster}
            ownershipState={ownershipState}
            onToggleCrimebrandOwned={handleToggleCrimebrandOwned}
            onToggleConvictOwned={handleToggleConvictOwned}
            onResetUnownedCrimebrands={handleResetUnownedCrimebrands}
            rosterSubView={rosterSubView}
            onChangeRosterSubView={setRosterSubView}
            finderPresetRequest={finderPresetRequest}
            onOpenCrimebrandFinderForHit={handleOpenCrimebrandFinderForHit}
            onOpenVerificationModal={handleOpenVerificationModal}
            draftStage={stageEditor.activeStageState.draftStage}
            availableStages={stageEditor.availableStages}
            isActiveStageCustom={stageEditor.isActiveStageCustom}
            onSelectStage={(stageId) => {
              setSelectedEnemyId(null);
              setSelectedDamageHitKey(null);
              setLastSelectedHitUnitId(null);
              stageEditor.handleSelectStage(stageId);
            }}
            onCreateBlankStage={(opts) => {
              setSelectedEnemyId(null);
              setSelectedDamageHitKey(null);
              setLastSelectedHitUnitId(null);
              stageEditor.handleCreateBlankStage(opts);
            }}
            onUpdateStageMeta={stageEditor.handleUpdateStageMeta}
            isStageDirty={stageEditor.activeStageState.isDirty}
            canUndoStage={stageEditor.activeStageState.past.length > 0}
            canRedoStage={stageEditor.activeStageState.future.length > 0}
            onUndoStage={stageEditor.handleUndoStageEdit}
            onRedoStage={stageEditor.handleRedoStageEdit}
            onResetStage={stageEditor.handleResetStageEdits}
            onCopyStageYaml={stageEditor.handleCopyStageYaml}
            stageYamlCopied={stageEditor.stageYamlCopied}
            onDownloadStageYaml={stageEditor.handleDownloadStageYaml}
            stagePaintTool={stageEditor.paintTool}
            onSelectStagePaintTool={(tool) => {
              if (tool !== 'none') {
                editor.setIsPickingTile(false);
                editor.deactivateEditorActor();
              }
              stageEditor.handleSelectPaintTool(tool);
            }}
            onClearStageRestrictedTiles={stageEditor.handleClearRestrictedTiles}
            selectedStageEnemyId={stageEditor.selectedStageEnemyId}
            onSelectStageEnemy={stageEditor.setSelectedStageEnemyId}
            isPickingStageEnemyPos={stageEditor.isPickingEnemyPos}
            onTogglePickStageEnemyPos={() => {
              if (!stageEditor.isPickingEnemyPos) {
                editor.setIsPickingTile(false);
                editor.deactivateEditorActor();
              }
              stageEditor.handleTogglePickEnemyPos();
            }}
            isPickingStagePathPoint={stageEditor.isPickingPathPoint}
            onTogglePickStagePathPoint={() => {
              if (!stageEditor.isPickingPathPoint) {
                editor.setIsPickingTile(false);
                editor.deactivateEditorActor();
              }
              stageEditor.handleTogglePickPathPoint();
            }}
            onAddStageEnemy={stageEditor.handleAddStageEnemy}
            onDuplicateStageEnemy={stageEditor.handleDuplicateStageEnemy}
            onRemoveStageEnemy={stageEditor.handleRemoveStageEnemy}
            onUpdateStageEnemy={stageEditor.handleUpdateStageEnemy}
            onAddStageEnemyPathPoint={stageEditor.handleAddEnemyPathPoint}
            onUpdateStageEnemyPathPoint={stageEditor.handleUpdateEnemyPathPoint}
            onRemoveStageEnemyPathPoint={stageEditor.handleRemoveEnemyPathPoint}
            onClearStageEnemyPath={stageEditor.handleClearEnemyPath}
            onAddStageEnemyExposeEvent={stageEditor.handleAddEnemyExposeEvent}
            onUpdateStageEnemyExposeEvent={stageEditor.handleUpdateEnemyExposeEvent}
            onRemoveStageEnemyExposeEvent={stageEditor.handleRemoveEnemyExposeEvent}
            onAddStageWave={stageEditor.handleAddStageWave}
            onUpdateStageWave={stageEditor.handleUpdateStageWave}
            onMoveStageWave={stageEditor.handleMoveStageWave}
            onRemoveStageWave={stageEditor.handleRemoveStageWave}
            viewportMode={viewportMode}
          />

          {(() => {
            const tacticalBoardEl = (
              <TacticalBoard
                sim={sim}
                snapshot={boardSnapshot}
                resourceSnapshot={resourceSnapshot}
                damageSummary={damageSummary}
                causalIndex={causalIndex}
                selectedEnemyId={selectedEnemyId}
                selectedAllyId={selectedAllyId}
                selectedAllySummonId={selectedAllySummonId}
                hoveredSourceUnitId={hoveredSourceUnitId}
                hoveredCommandId={hoveredCommandId}
                activeBreakdown={activeBreakdown}
                onSelectEnemy={handleSelectEnemyFromBoard}
                onSelectAlly={handleSelectAllyFromBoard}
                onSelectAllySummon={handleSelectAllySummonFromBoard}
                onClearSelection={handleClearSelection}
                onHoverSource={setHoveredSourceUnitId}
                onHoverCommand={setHoveredCommandId}
                isPickingTile={editor.isPickingTile}
                pickingIsAllyMove={pickingIsAllyMove}
                pickingMoveAnchorPos={pickingMoveAnchorPos}
                pickingTargetLabel={pickingTargetLabel}
                pickedPos={selectedCommandForEdit?.target_pos ?? null}
                onPickTile={editor.handlePickTile}
                onCancelPickTile={() => editor.setIsPickingTile(false)}
                isEditMode={editor.isEditMode}
                skillPaletteMode={skillPaletteMode}
                uiScale={uiScale}
                isAutoHoldPaused={editor.isAutoHoldPaused}
                activeEditorActorId={editor.activeEditorActorId}
                onToggleActiveEditorActor={editor.handleToggleActiveEditorActor}
                onDeactivateEditorActor={editor.deactivateEditorActor}
                activePotestasId={editor.activePotestasId}
                targetingAction={editor.targetingAction}
                onToggleClickTargeting={editor.toggleClickTargeting}
                onExecuteTargetingAtTile={handleExecuteTargetingAtTile}
                onCancelTargeting={handleCancelTargeting}
                onMoveUnitOnBoard={editor.handleMoveUnitOnBoard}
      onMoveAllySummonOnBoard={editor.handleMoveAllySummonOnBoard}
                onCastSkillOnBoard={editor.handleCastSkillOnBoard}
                onBeginLiveHold={editor.beginLiveHold}
                onEndLiveHold={editor.endLiveHold}
                highlightedActionPreview={highlightedActionPreview}
                damageDisplayMode={damageDisplayMode}
                stagePaintTool={stageEditor.paintTool}
                onStageTilePaintStart={stageEditor.handleStageTilePaintStart}
                onStageTilePaintMove={stageEditor.handleStageTilePaintMove}
                onStageTilePaintEnd={stageEditor.handleStageTilePaintEnd}
                onExitStagePaint={() => stageEditor.setPaintTool('none')}
                isPickingStageEnemyPos={stageEditor.isPickingEnemyPos}
                pickingStageEnemy={
                  stageEditor.selectedStageEnemyId
                    ? (stageEditor.activeStageState.draftStage.enemies.find(
                        (e) => e.instance_id === stageEditor.selectedStageEnemyId
                      ) ?? null)
                    : null
                }
                onPickStageEnemyPos={stageEditor.handlePickStageEnemyPos}
                onCancelPickStageEnemyPos={() => stageEditor.setIsPickingEnemyPos(false)}
                stagePreviewEnemy={
                  activeTab === 'stage' && stageEditor.selectedStageEnemyId
                    ? (stageEditor.activeStageState.draftStage.enemies.find(
                        (e) => e.instance_id === stageEditor.selectedStageEnemyId
                      ) ?? null)
                    : null
                }
                isPickingStagePathPoint={stageEditor.isPickingPathPoint}
                onPickStagePathPoint={stageEditor.handlePickStagePathPoint}
                onCancelPickStagePathPoint={() => stageEditor.setIsPickingPathPoint(false)}
                viewportMode={viewportMode}
              />
            );

            if (!isMobileViewport) {
              return tacticalBoardEl;
            }

            const showCollapsedStrip =
              viewportMode === 'mobile_portrait' && isMobileBoardCollapsed;

            return (
              <div
                className={`mobile-board-column${showCollapsedStrip ? ' is-board-collapsed' : ''}`}
              >
                {showCollapsedStrip ? (
                  <div className="mobile-board-collapsed-bar">
                    <span className="mobile-board-collapsed-label">
                      {t('mobile.boardCollapsedLabel')}
                    </span>
                    <button
                      type="button"
                      className="btn btn-sm btn-primary mobile-tap-btn"
                      onClick={() => setIsMobileBoardCollapsed(false)}
                    >
                      {t('mobile.boardExpandBtn')}
                    </button>
                  </div>
                ) : (
                  <>
                    {viewportMode === 'mobile_portrait' && (
                      <div className="mobile-board-collapse-strip">
                        <span className="mobile-board-stage-label">
                          {resolveText(sim.stage.name, sim.stage.id)} ({sim.stage.grid.cols}×
                          {sim.stage.grid.rows})
                        </span>
                        <button
                          type="button"
                          className="btn btn-sm mobile-board-collapse-btn"
                          onClick={() => setIsMobileBoardCollapsed(true)}
                        >
                          {t('mobile.boardCollapseBtn')}
                        </button>
                      </div>
                    )}
                    {tacticalBoardEl}
                  </>
                )}

                <MobilePlaybackBar
                  absF={timePoint.abs_f}
                  maxFrame={maxFrame}
                  isPlaying={isPlaying}
                  onSeek={handleSeek}
                  onTogglePlay={handleTogglePlay}
                  onStepBackward={handleStepBackward}
                  onStepForward={handleStepForward}
                  onSnapPrevEvent={handleSnapPrevEvent}
                  onSnapNextEvent={handleSnapNextEvent}
                  isTimelineOpen={isMobileTimelineOpen}
                  onToggleTimeline={() => setIsMobileTimelineOpen((prev) => !prev)}
                  sim={sim}
                  snapshot={boardSnapshot}
                  resourceSnapshot={resourceSnapshot}
                  activePotestasId={editor.activePotestasId}
                  isEditMode={editor.isEditMode}
                  targetingAction={editor.targetingAction}
                  onCastSkillOnBoard={editor.handleCastSkillOnBoard}
                  onToggleClickTargeting={editor.toggleClickTargeting}
                  onExpandBoardForTargeting={() => setIsMobileBoardCollapsed(false)}
                />
              </div>
            );
          })()}
        </main>

        {/* 下段: 15fps インタラクティブ・タイムライン（デスクトップ時は常時表示、モバイル時は [詳細TL] トグルでオーバーレイ展開） */}
        {(() => {
          const timelineEl = (
            <TimelinePane
              sim={sim}
              lanes={timelineLanes}
              causalIndex={causalIndex}
              diagnostics={diagnostics}
              absF={timePoint.abs_f}
              subF={timePoint.sub_f}
              timeDisplayMode={timeDisplayMode}
              resolutionMode={resolutionMode}
              uiScale={uiScale}
              hoveredSourceUnitId={hoveredSourceUnitId}
              hoveredCommandId={hoveredCommandId}
              onSeek={handleSeek}
              onHoverSource={setHoveredSourceUnitId}
              onHoverCommand={setHoveredCommandId}
              onClickLintMarker={(f, sf) => {
                handleSeek(f, sf);
                setActiveTab('lint');
                if (isMobileViewport) {
                  setIsMobileTimelineOpen(false);
                }
              }}
              onClickDamagePin={(f, sf, enemyId, hitKey) => {
                handleClickDamagePin(f, sf, enemyId, hitKey);
                if (isMobileViewport) {
                  setIsMobileTimelineOpen(false);
                }
              }}
              isEditMode={editor.isEditMode}
              onToggleEditMode={editor.handleToggleEditMode}
              selectedCommandId={selectedCommandForEdit?.id ?? null}
              onSelectCommandForEdit={editor.handleSelectCommandForEdit}
              onDragStartEdit={editor.handleDragStartEdit}
              onDragPreviewCommand={editor.handleDragPreviewCommand}
              onDragPreviewEnemyDefeat={editor.handleDragPreviewEnemyDefeat}
              onDragEndEdit={editor.handleDragEndEdit}
              onDragCancelEdit={editor.handleDragCancelEdit}
              datasetRevision={datasetRevision}
            />
          );

          if (!isMobileViewport) {
            return timelineEl;
          }

          if (!isMobileTimelineOpen) {
            return null;
          }

          return (
            <div
              className="mobile-timeline-sheet-backdrop"
              role="dialog"
              aria-modal="true"
              aria-label={t('mobile.detailTimelineTitle')}
              onClick={() => setIsMobileTimelineOpen(false)}
            >
              <div
                className="mobile-timeline-sheet"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="mobile-timeline-sheet-head">
                  <strong>{t('mobile.detailTimelineTitle')}</strong>
                  <button
                    type="button"
                    className="btn btn-sm mobile-tap-btn"
                    onClick={() => setIsMobileTimelineOpen(false)}
                  >
                    ✕ {t('mobile.detailTimelineClose')}
                  </button>
                </div>
                <div className="mobile-timeline-sheet-body">{timelineEl}</div>
              </div>
            </div>
          );
        })()}

        {/* モバイル メニュードロワー（設定・YAML読込／クリップボード直接読込・言語・倍率・クリ評価を集約） */}
        {isMobileViewport && (
          <MobileMenuSheet
            isOpen={isMobileMenuOpen}
            onClose={() => setIsMobileMenuOpen(false)}
            onUploadFiles={(files) => void handleUploadFiles(files)}
            onImportYamlText={handleImportYamlText}
            hasLocalOverrides={uploadedLabels.length > 0}
            uploadedLabels={uploadedLabels}
            onResetBundledData={handleResetBundledData}
            onCopyYaml={editor.handleCopyYaml}
            yamlCopied={editor.yamlCopied}
            onDownloadYaml={editor.handleDownloadYaml}
            onCopyBattleLog={handleCopyBattleLog}
            battleLogCopied={battleLogCopied}
            onDownloadBattleLog={handleDownloadBattleLog}
            isEditMode={editor.isEditMode}
            onToggleEditMode={editor.handleToggleEditMode}
            isDirty={editor.activeEditorState.isDirty}
            canUndo={editor.activeEditorState.past.length > 0}
            canRedo={editor.activeEditorState.future.length > 0}
            onUndo={editor.handleUndoEdit}
            onRedo={editor.handleRedoEdit}
            onResetEdits={editor.handleResetEdits}
            playbackSpeed={playbackSpeed}
            onSelectSpeed={setPlaybackSpeed}
            onResetStart={handleResetStart}
            showAllMoves={showAllMoves}
            onToggleShowAllMoves={() => setShowAllMoves((prev) => !prev)}
            resolutionMode={resolutionMode}
            onSelectResolutionMode={setResolutionMode}
            timeDisplayMode={timeDisplayMode}
            onCycleTimeDisplayMode={() => setTimeDisplayMode((prev) => cycleTimeDisplayMode(prev))}
            damageDisplayMode={damageDisplayMode}
            onToggleDamageDisplayMode={handleToggleDamageDisplayMode}
            critMode={critMode}
            onChangeCritMode={setCritMode}
            uiScale={uiScale}
            onCycleUiScale={handleCycleUiScale}
            isLandscapeFullscreen={isLandscapeFullscreen}
            onToggleLandscapeFullscreen={() => void handleToggleLandscapeFullscreen()}
            chartVerification={chartVerification}
            onOpenVerificationModal={handleOpenVerificationModal}
          />
        )}

        {/* 0px レイアウトシフトなフローティング警告オーバーレイ領域（同フレーム重複常駐バー＋一時消失バナーの非重複共存） */}
        {(sameFrameConflicts.length > 0 || transientWarning !== null) && (
          <div className="floating-warning-stack">
            <SameFrameConflictBanner
              conflicts={sameFrameConflicts}
              dataset={sim.dataset}
              currentFrame={timePoint.abs_f}
              timeLimitF={sim.timeLimitF}
              fps={sim.fps}
              stoppedConflictFrame={conflictStopNotice?.frame ?? null}
              stopFlashSeq={conflictStopNotice?.seq ?? 0}
              onJumpToFrame={(frame) => {
                setConflictStopNotice(null);
                handleSeek(frame, 0);
              }}
              onResolveFrame={editor.handleResolveSameFrameConflict}
              onResolveAll={editor.handleResolveAllSameFrameConflicts}
            />
            <TransientWarningBanner
              warning={transientWarning}
              onDismiss={dismissTransientWarning}
              stacked
            />
          </div>
        )}

        {/* データ検証状況 ＆ 情報募集中モーダル */}
        {chartVerification && (
          <VerificationModal
            isOpen={verificationModal.open}
            initialTab={verificationModal.initialTab}
            focusItemKey={verificationModal.focusItemKey}
            openSeq={verificationModal.openSeq}
            analysis={chartVerification}
            dataset={sim.dataset}
            onClose={handleCloseVerificationModal}
          />
        )}

        {/* ショートカット一覧モーダル */}
        {showShortcutHelp && (
          <div
            className="shortcut-modal-backdrop"
            role="dialog"
            aria-modal="true"
            aria-label={t('app.shortcutModalAria')}
            onClick={() => setShowShortcutHelp(false)}
          >
            <div className="shortcut-modal" onClick={(e) => e.stopPropagation()}>
              <div className="header-row">
                <h2 style={{ margin: 0, fontSize: '1.15rem', color: '#bae6fd' }}>
                  {t('app.shortcutModalTitle')}
                </h2>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setShowShortcutHelp(false)}
                >
                  {t('app.shortcutModalClose')}
                </button>
              </div>
              <p className="pane-subtitle" style={{ margin: '6px 0 4px' }}>
                {t('app.shortcutModalNote')}
              </p>
              <table className="shortcut-table">
                <tbody>
                  {shortcutHelpItems.map((item) => (
                    <tr key={item.keys}>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        <span className="kbd">{item.keys}</span>
                      </td>
                      <td>{item.desc}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <section className="shortcut-modal-disclaimer" aria-label={t('app.disclaimerTitle')}>
                <h3 className="shortcut-modal-disclaimer-title">{t('app.disclaimerTitle')}</h3>
                <p className="shortcut-modal-disclaimer-meta">
                  {t('app.disclaimerVersion', { version: APP_VERSION })}
                </p>
                <p className="shortcut-modal-disclaimer-text">{t('app.disclaimerBody')}</p>
                <p className="shortcut-modal-disclaimer-text">{t('app.disclaimerPolicy')}</p>
              </section>
            </div>
          </div>
        )}
      </div>
    </TooltipProvider>
  );
}

export default App;
