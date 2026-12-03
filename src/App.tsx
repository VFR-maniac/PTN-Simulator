// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getBundledRawFiles, loadDatasetFromRawFiles } from './data/loader.ts';
import {
  buildDamageLedger,
  buildTimeline,
  evaluateDamageBreakdown,
  getStateAt,
  lintTimeline,
  summarizeEnemyDamageAt,
  type TimePoint,
} from './engine/index.ts';
import { useLocale } from './i18n/LocaleContext.tsx';
import type { SafetyValidationIssue } from './safety/safety_guard.ts';
import type { ChartFile, GameDataset, GridPos } from './schema/index.ts';
import {
  addCommand,
  commitChartEdit,
  createChartEditorState,
  deleteCommand,
  duplicateCommand,
  finalizeChartDragEdit,
  moveCommandFrame,
  previewChartEdit,
  redoChartEdit,
  resetChartEdits,
  serializeChartToYaml,
  setEnemyDefeatFrame,
  setWaveClearFrame,
  undoChartEdit,
  updateCommand,
  type AddCommandInput,
  type ChartEditorState,
  type CommandUpdatePatch,
} from './ui/chart_editor.ts';
import { ErrorPanel } from './ui/ErrorPanel.tsx';
import { HeaderBar } from './ui/HeaderBar.tsx';
import { InspectorPane } from './ui/InspectorPane.tsx';
import {
  buildSubFrameIndex,
  cycleTimeDisplayMode,
  extractEventTimePoints,
  getTimelineMaxFrame,
  jumpFrames,
  resetToStart,
  snapToAdjacentDamageFrame,
  snapToAdjacentEvent,
  stepBackward,
  stepForward,
  stepPlaybackSpeed,
} from './ui/playback.ts';
import { getShortcutHelpItems, resolveShortcutAction } from './ui/shortcuts.ts';
import { TacticalBoard } from './ui/TacticalBoard.tsx';
import { TimelinePane } from './ui/TimelinePane.tsx';
import { TooltipProvider } from './ui/TooltipLayer.tsx';
import type {
  EvalMomentMode,
  InspectorTab,
  PlaybackSpeed,
  ResolutionMode,
  TimeDisplayMode,
  UiScale,
  UploadedYamlFile,
} from './ui/types.ts';
import {
  buildCommandCausalIndex,
  buildLogRows,
  buildPhaseFlowGroups,
  buildTimelineLanes,
  cycleUiScale,
  filterLogRows,
  getAvailableDamageActions,
  loadUiScale,
  resolveActionLabel,
  resolveActorName,
  resolveAutoFormulaTarget,
  resolveBreakdownMaxPriority,
  saveUiScale,
} from './ui/view_helpers.ts';
import { applyUploadedYamlFiles } from './ui/yaml_upload.ts';

function pickInitialChartId(dataset: GameDataset): string {
  if (dataset.charts.yakuzo_sample) {
    return 'yakuzo_sample';
  }
  return Object.keys(dataset.charts)[0] ?? '';
}

export function App() {
  const { locale, t } = useLocale();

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

  // GUI タイムライン編集モード・Draft Chart 状態（観覧中の誤操作防止のため既定 OFF）
  const [isEditMode, setIsEditMode] = useState<boolean>(false);
  const [editorState, setEditorState] = useState<ChartEditorState | null>(() => {
    if (!initialBundled.res.ok) return null;
    const initId = pickInitialChartId(initialBundled.res.data);
    const initChart = initialBundled.res.data.charts[initId];
    return initChart ? createChartEditorState(initChart) : null;
  });
  const [selectedCommandId, setSelectedCommandId] = useState<string | null>(null);
  const [isPickingTile, setIsPickingTile] = useState<boolean>(false);
  const [yamlCopied, setYamlCopied] = useState<boolean>(false);
  const dragBeforeChartRef = useRef<ChartFile | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  // 再生・時刻・表示モード状態
  const [timePoint, setTimePoint] = useState<TimePoint>({ abs_f: 0, sub_f: 0 });
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [playbackSpeed, setPlaybackSpeed] = useState<PlaybackSpeed>(1.0);
  const [timeDisplayMode, setTimeDisplayMode] = useState<TimeDisplayMode>('remaining');
  const [showAllMoves, setShowAllMoves] = useState<boolean>(false);
  const [resolutionMode, setResolutionMode] = useState<ResolutionMode>(3);
  const [uiScale, setUiScale] = useState<UiScale>(() => loadUiScale());

  // UI表示倍率 (100% / 115% / 130%) をルートCSS変数 --ui-scale へ即時反映し安全に永続化する
  useEffect(() => {
    document.documentElement.style.setProperty('--ui-scale', String(uiScale));
    saveUiScale(uiScale);
  }, [uiScale]);

  const handleCycleUiScale = useCallback(() => {
    setUiScale((prev) => cycleUiScale(prev));
  }, []);

  // ペイン間連動状態
  const [activeTab, setActiveTab] = useState<InspectorTab>('log');
  const [selectedEnemyId, setSelectedEnemyId] = useState<string | null>(null);
  const [selectedAllyId, setSelectedAllyId] = useState<string | null>(null);
  const [hoveredSourceUnitId, setHoveredSourceUnitId] = useState<string | null>(null);
  const [hoveredCommandId, setHoveredCommandId] = useState<string | null>(null);
  const [manualFormulaAction, setManualFormulaAction] = useState<{
    casterId: string;
    actionId: string;
  } | null>(null);
  const [evalMomentMode, setEvalMomentMode] = useState<EvalMomentMode>('auto');
  const [isDraggingOver, setIsDraggingOver] = useState<boolean>(false);
  const [showShortcutHelp, setShowShortcutHelp] = useState<boolean>(false);
  const dragDepthRef = useRef<number>(0);

  const effectiveChartId = useMemo(() => {
    if (!dataset) return '';
    if (selectedChartId && dataset.charts[selectedChartId]) {
      return selectedChartId;
    }
    return pickInitialChartId(dataset);
  }, [dataset, selectedChartId]);

  const baseChart = useMemo(
    () => (dataset && effectiveChartId ? (dataset.charts[effectiveChartId] ?? null) : null),
    [dataset, effectiveChartId]
  );

  // チャート切替・再読込直後でも確実に現在の baseChart に同期した編集状態を参照する
  const activeEditorState = useMemo(() => {
    if (!baseChart) return null;
    if (editorState && editorState.baseChart.id === baseChart.id) {
      return editorState;
    }
    return createChartEditorState(baseChart);
  }, [baseChart, editorState]);

  const activeEditorStateRef = useRef<ChartEditorState | null>(activeEditorState);
  activeEditorStateRef.current = activeEditorState;

  // Draft Chart を合成した作業用データセット（全ペインと計算エンジンへライブ反映）
  const workingDataset = useMemo<GameDataset | null>(() => {
    if (!dataset) return null;
    if (!effectiveChartId || !activeEditorState) {
      return dataset;
    }
    return {
      ...dataset,
      charts: {
        ...dataset.charts,
        [effectiveChartId]: activeEditorState.draftChart,
      },
    };
  }, [dataset, effectiveChartId, activeEditorState]);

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
  const damageLedger = useMemo(
    () => (sim ? buildDamageLedger(sim, sim.dataset.rules, sim.dataset, locale) : null),
    [sim, locale]
  );
  const causalIndex = useMemo(
    () =>
      sim
        ? buildCommandCausalIndex(sim, damageLedger ?? undefined, locale)
        : { byCommandId: new Map(), entries: [] },
    [sim, damageLedger, locale]
  );
  const maxFrame = useMemo(() => (sim ? getTimelineMaxFrame(sim) : 0), [sim]);
  const subFrameIndex = useMemo(() => (sim ? buildSubFrameIndex(sim) : new Map<number, number[]>()), [sim]);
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
  const phaseFlowGroups = useMemo(
    () => (sim ? buildPhaseFlowGroups(sim, showAllMoves, locale) : []),
    [sim, showAllMoves, locale]
  );
  const timelineLanes = useMemo(
    () => (sim ? buildTimelineLanes(sim, maxFrame, damageLedger ?? undefined, causalIndex, locale) : []),
    [sim, maxFrame, damageLedger, causalIndex, locale]
  );
  const availableDamageActions = useMemo(
    () => (sim ? getAvailableDamageActions(sim.dataset, sim.roster, locale) : []),
    [sim, locale]
  );
  const shortcutHelpItems = useMemo(() => getShortcutHelpItems(locale), [locale]);

  // チャート切替時の安全な状態リセット（編集ドラフト・履歴・座標指定もクリーン初期化）
  const resetEditorForChart = useCallback((chart: ChartFile | undefined) => {
    dragBeforeChartRef.current = null;
    setEditorState(chart ? createChartEditorState(chart) : null);
    setSelectedCommandId(chart?.commands[0]?.id ?? null);
    setIsPickingTile(false);
    setYamlCopied(false);
  }, []);

  const handleSelectChart = useCallback(
    (chartId: string, nextDataset?: GameDataset) => {
      const targetDataset = nextDataset ?? dataset;
      setSelectedChartId(chartId);
      setIsPlaying(false);
      setTimePoint({ abs_f: 0, sub_f: 0 });
      setSelectedEnemyId(null);
      setSelectedAllyId(null);
      setHoveredSourceUnitId(null);
      setHoveredCommandId(null);
      setManualFormulaAction(null);
      resetEditorForChart(targetDataset?.charts[chartId]);
    },
    [dataset, resetEditorForChart]
  );

  // ---- GUI タイムライン編集ハンドラ群 ----
  const handleToggleEditMode = useCallback(() => {
    setIsEditMode((prev) => {
      const next = !prev;
      if (next) {
        setActiveTab('edit');
        const cur = activeEditorStateRef.current;
        if (cur && !selectedCommandId) {
          setSelectedCommandId(cur.draftChart.commands[0]?.id ?? null);
        }
      } else {
        setIsPickingTile(false);
      }
      return next;
    });
  }, [selectedCommandId]);

  const handleEnableEditMode = useCallback(() => {
    setIsEditMode(true);
  }, []);

  const handleUndoEdit = useCallback(() => {
    setIsPickingTile(false);
    setEditorState((prev) => {
      const cur = prev ?? activeEditorStateRef.current;
      return cur ? undoChartEdit(cur) : cur;
    });
  }, []);

  const handleRedoEdit = useCallback(() => {
    setIsPickingTile(false);
    setEditorState((prev) => {
      const cur = prev ?? activeEditorStateRef.current;
      return cur ? redoChartEdit(cur) : cur;
    });
  }, []);

  const handleResetEdits = useCallback(() => {
    setIsPickingTile(false);
    dragBeforeChartRef.current = null;
    setEditorState((prev) => {
      const cur = prev ?? activeEditorStateRef.current;
      if (!cur) return cur;
      const reverted = resetChartEdits(cur);
      setSelectedCommandId(reverted.draftChart.commands[0]?.id ?? null);
      return reverted;
    });
  }, []);

  const handleSelectCommandForEdit = useCallback(
    (commandId: string, openEditTab = false) => {
      setSelectedCommandId(commandId);
      if (openEditTab) {
        setActiveTab('edit');
      }
    },
    []
  );

  const handleAddCommand = useCallback(
    (input: AddCommandInput) => {
      const cur = activeEditorStateRef.current;
      if (!cur) return;
      const { chart: nextChart, command } = addCommand(cur.draftChart, input, maxFrame);
      setEditorState(commitChartEdit(cur, nextChart));
      setSelectedCommandId(command.id);
      setIsEditMode(true);
      setActiveTab('edit');
    },
    [maxFrame]
  );

  const handleUpdateCommand = useCallback(
    (commandId: string, patch: CommandUpdatePatch) => {
      setIsEditMode(true);
      setEditorState((prev) => {
        const cur = prev ?? activeEditorStateRef.current;
        if (!cur) return cur;
        const nextChart = updateCommand(cur.draftChart, commandId, patch, maxFrame);
        return commitChartEdit(cur, nextChart);
      });
    },
    [maxFrame]
  );

  const handleDuplicateCommand = useCallback(
    (commandId: string) => {
      const cur = activeEditorStateRef.current;
      if (!cur) return;
      const dup = duplicateCommand(cur.draftChart, commandId, 1, maxFrame);
      if (!dup) return;
      setIsEditMode(true);
      setEditorState(commitChartEdit(cur, dup.chart));
      setSelectedCommandId(dup.command.id);
    },
    [maxFrame]
  );

  const handleDeleteCommand = useCallback((commandId: string) => {
    const cur = activeEditorStateRef.current;
    if (!cur) return;
    const nextChart = deleteCommand(cur.draftChart, commandId);
    setIsEditMode(true);
    setIsPickingTile(false);
    setEditorState(commitChartEdit(cur, nextChart));
    setSelectedCommandId(nextChart.commands[0]?.id ?? null);
  }, []);

  const handleSetEnemyDefeat = useCallback(
    (enemyId: string, absF: number | null) => {
      setIsEditMode(true);
      setEditorState((prev) => {
        const cur = prev ?? activeEditorStateRef.current;
        if (!cur) return cur;
        const nextChart = setEnemyDefeatFrame(cur.draftChart, enemyId, absF, maxFrame);
        return commitChartEdit(cur, nextChart);
      });
    },
    [maxFrame]
  );

  const handleSetWaveClear = useCallback(
    (waveId: string, absF: number | null) => {
      setIsEditMode(true);
      setEditorState((prev) => {
        const cur = prev ?? activeEditorStateRef.current;
        if (!cur) return cur;
        const nextChart = setWaveClearFrame(cur.draftChart, waveId, absF, maxFrame);
        return commitChartEdit(cur, nextChart);
      });
    },
    [maxFrame]
  );

  // タイムライン 1F 直接ドラッグ編集コールバック群（ドラッグ中は履歴肥大化させず解放時に 1 ステップ確定）
  const handleDragStartEdit = useCallback(() => {
    setIsPlaying(false);
    setIsPickingTile(false);
    const cur = activeEditorStateRef.current;
    dragBeforeChartRef.current = cur ? cur.draftChart : null;
  }, []);

  const handleDragPreviewCommand = useCallback(
    (commandId: string, nextAbsF: number) => {
      setEditorState((prev) => {
        const cur = prev ?? activeEditorStateRef.current;
        if (!cur) return cur;
        const nextChart = moveCommandFrame(cur.draftChart, commandId, nextAbsF, maxFrame);
        return previewChartEdit(cur, nextChart);
      });
    },
    [maxFrame]
  );

  const handleDragPreviewEnemyDefeat = useCallback(
    (enemyId: string, nextAbsF: number) => {
      setEditorState((prev) => {
        const cur = prev ?? activeEditorStateRef.current;
        if (!cur) return cur;
        const nextChart = setEnemyDefeatFrame(cur.draftChart, enemyId, nextAbsF, maxFrame);
        return previewChartEdit(cur, nextChart);
      });
    },
    [maxFrame]
  );

  const handleDragEndEdit = useCallback(() => {
    const before = dragBeforeChartRef.current;
    dragBeforeChartRef.current = null;
    if (!before) return;
    setEditorState((prev) => {
      const cur = prev ?? activeEditorStateRef.current;
      if (!cur) return cur;
      return finalizeChartDragEdit(cur, before, cur.draftChart);
    });
  }, []);

  const handleDragCancelEdit = useCallback(() => {
    const before = dragBeforeChartRef.current;
    dragBeforeChartRef.current = null;
    if (!before) return;
    setEditorState((prev) => {
      const cur = prev ?? activeEditorStateRef.current;
      if (!cur) return cur;
      return previewChartEdit(cur, before);
    });
  }, []);

  // 盤面クリックによる座標 (x, y) ピックアップ反映
  const handlePickTile = useCallback(
    (pos: GridPos) => {
      const cur = activeEditorStateRef.current;
      const targetCmdId = selectedCommandId ?? cur?.draftChart.commands[0]?.id ?? null;
      if (targetCmdId) {
        handleUpdateCommand(targetCmdId, { target_pos: pos });
      }
      setIsPickingTile(false);
    },
    [selectedCommandId, handleUpdateCommand]
  );

  // YAML クリップボードコピー ＆ ファイル保存（ObjectURL は即時解放）
  const handleCopyYaml = useCallback(() => {
    const cur = activeEditorStateRef.current;
    if (!cur) return;
    const yamlText = serializeChartToYaml(cur.draftChart);
    const markCopied = () => {
      setYamlCopied(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        setYamlCopied(false);
        copyTimerRef.current = null;
      }, 2000);
    };

    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      void navigator.clipboard.writeText(yamlText).then(markCopied, () => {
        // クリップボード API 不可時のフォールバック
        const ta = document.createElement('textarea');
        ta.value = yamlText;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        try {
          document.execCommand('copy');
          markCopied();
        } finally {
          document.body.removeChild(ta);
        }
      });
    } else {
      const ta = document.createElement('textarea');
      ta.value = yamlText;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand('copy');
        markCopied();
      } finally {
        document.body.removeChild(ta);
      }
    }
  }, []);

  const handleDownloadYaml = useCallback(() => {
    const cur = activeEditorStateRef.current;
    if (!cur) return;
    const yamlText = serializeChartToYaml(cur.draftChart);
    const blob = new Blob([yamlText], { type: 'text/yaml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    try {
      const a = document.createElement('a');
      a.href = url;
      a.download = `${cur.draftChart.id || 'chart'}.yaml`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    } finally {
      URL.revokeObjectURL(url);
    }
  }, []);

  // 盤面描画用スナップショット（フレーム終了時点の全イベント反映状態）
  const boardSnapshot = useMemo(() => {
    if (!sim) return null;
    return getStateAt(sim, timePoint.abs_f, timePoint.sub_f, { locale });
  }, [sim, timePoint.abs_f, timePoint.sub_f, locale]);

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

  const activeFormulaCasterId =
    manualFormulaAction?.casterId ?? autoFormulaTarget?.casterId ?? '';
  const activeFormulaActionId =
    manualFormulaAction?.actionId ?? autoFormulaTarget?.actionId ?? '';

  const hasActiveDmgHit = Boolean(autoFormulaTarget?.isAutoHit);
  const evalMoment = useMemo(
    () => resolveBreakdownMaxPriority(evalMomentMode, hasActiveDmgHit, locale),
    [evalMomentMode, hasActiveDmgHit, locale]
  );

  // 計算式評価用スナップショット（着弾Fでは pri≤20 相当で 92F未凍結→94F凍結＆ブレイク変化を観測可能にする）
  const evalSnapshot = useMemo(() => {
    if (!sim) return null;
    return getStateAt(
      sim,
      timePoint.abs_f,
      timePoint.sub_f,
      evalMoment.maxPriority !== undefined
        ? { maxPriority: evalMoment.maxPriority, locale }
        : { locale }
    );
  }, [sim, timePoint.abs_f, timePoint.sub_f, evalMoment.maxPriority, locale]);

  const activeBreakdown = useMemo(() => {
    if (!sim || !evalSnapshot || !formulaTargetEnemyId || !activeFormulaCasterId || !activeFormulaActionId) {
      return null;
    }
    return evaluateDamageBreakdown(
      evalSnapshot,
      sim.dataset.rules,
      sim.dataset,
      activeFormulaCasterId,
      activeFormulaActionId,
      formulaTargetEnemyId,
      !manualFormulaAction && autoFormulaTarget?.seq !== undefined
        ? { seq: autoFormulaTarget.seq, locale }
        : { locale }
    );
  }, [
    sim,
    evalSnapshot,
    formulaTargetEnemyId,
    activeFormulaCasterId,
    activeFormulaActionId,
    manualFormulaAction,
    autoFormulaTarget,
    locale,
  ]);

  // シーク・コマ送りハンドラ群
  const handleSeek = useCallback((absF: number, subF: number) => {
    setIsPlaying(false);
    setTimePoint({ abs_f: Math.max(0, Math.min(maxFrame, absF)), sub_f: Math.max(0, subF) });
  }, [maxFrame]);

  const handleStepForward = useCallback(() => {
    setIsPlaying(false);
    setTimePoint((prev) => stepForward(prev, maxFrame, subFrameIndex));
  }, [maxFrame, subFrameIndex]);

  const handleStepBackward = useCallback(() => {
    setIsPlaying(false);
    setTimePoint((prev) => stepBackward(prev, subFrameIndex));
  }, [subFrameIndex]);

  const handleJumpBackward1s = useCallback(() => {
    setIsPlaying(false);
    const step1s = sim ? sim.fps : 15;
    setTimePoint((prev) => jumpFrames(prev, -step1s, maxFrame));
  }, [sim, maxFrame]);

  const handleJumpForward1s = useCallback(() => {
    setIsPlaying(false);
    const step1s = sim ? sim.fps : 15;
    setTimePoint((prev) => jumpFrames(prev, step1s, maxFrame));
  }, [sim, maxFrame]);

  const handleSnapPrevEvent = useCallback(() => {
    setIsPlaying(false);
    setTimePoint((prev) => snapToAdjacentEvent(prev, eventTimePoints, 'prev'));
  }, [eventTimePoints]);

  const handleSnapNextEvent = useCallback(() => {
    setIsPlaying(false);
    setTimePoint((prev) => snapToAdjacentEvent(prev, eventTimePoints, 'next'));
  }, [eventTimePoints]);

  const handleSnapPrevDamage = useCallback(() => {
    setIsPlaying(false);
    setTimePoint((prev) => snapToAdjacentDamageFrame(prev, damageFrames, 'prev'));
  }, [damageFrames]);

  const handleSnapNextDamage = useCallback(() => {
    setIsPlaying(false);
    setTimePoint((prev) => snapToAdjacentDamageFrame(prev, damageFrames, 'next'));
  }, [damageFrames]);

  const handleClickDamagePin = useCallback(
    (absF: number, subF: number, targetEnemyId?: string) => {
      setIsPlaying(false);
      setTimePoint({ abs_f: Math.max(0, Math.min(maxFrame, absF)), sub_f: Math.max(0, subF) });
      if (targetEnemyId) {
        setSelectedEnemyId(targetEnemyId);
        setSelectedAllyId(null);
      }
      setManualFormulaAction(null);
      setActiveTab('formula');
    },
    [maxFrame]
  );

  const handleResetStart = useCallback(() => {
    setIsPlaying(false);
    setTimePoint(resetToStart());
  }, []);

  const handleTogglePlay = useCallback(() => {
    setIsPlaying((prev) => {
      if (!prev && timePoint.abs_f >= maxFrame) {
        setTimePoint({ abs_f: 0, sub_f: 0 });
      }
      return !prev;
    });
  }, [timePoint.abs_f, maxFrame]);

  // 15fps requestAnimationFrame 再生ループ（アンマウント・停止時に100%解放）
  const timePointRef = useRef<TimePoint>(timePoint);
  timePointRef.current = timePoint;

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

          let next = timePointRef.current;
          let reachedEnd = false;
          for (let i = 0; i < steps; i += 1) {
            const candidate = stepForward(next, maxFrame, subFrameIndex);
            if (candidate.abs_f === next.abs_f && candidate.sub_f === next.sub_f) {
              reachedEnd = true;
              break;
            }
            next = candidate;
          }

          timePointRef.current = next;
          setTimePoint(next);

          if (reachedEnd) {
            setIsPlaying(false);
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
  }, [isPlaying, sim, playbackSpeed, maxFrame, subFrameIndex]);

  // 左手完結キーボードショートカット（input/textarea/select/contentEditable フォーカス時は無効化）
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (isPickingTile) {
          event.preventDefault();
          setIsPickingTile(false);
          return;
        }
        if (showShortcutHelp) {
          setShowShortcutHelp(false);
          return;
        }
      }

      const target = event.target as HTMLElement | null;
      const match = resolveShortcutAction({
        key: event.key,
        code: event.code,
        shiftKey: event.shiftKey,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        altKey: event.altKey,
        target: target
          ? {
              tagName: target.tagName,
              isContentEditable: target.isContentEditable,
              contentEditable: target.contentEditable,
            }
          : null,
      });

      if (!match) {
        return;
      }

      if (match.action === 'undo_edit' || match.action === 'redo_edit') {
        const canTriggerEditHistory =
          isEditMode || Boolean(activeEditorStateRef.current?.isDirty);
        if (!canTriggerEditHistory) {
          return;
        }
        event.preventDefault();
        if (match.action === 'undo_edit') {
          handleUndoEdit();
        } else {
          handleRedoEdit();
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

    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [
    showShortcutHelp,
    isPickingTile,
    isEditMode,
    handleUndoEdit,
    handleRedoEdit,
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

      const mergeOutcome = applyUploadedYamlFiles(rawFiles, uploaded, locale);
      if (!mergeOutcome.result.ok) {
        setUploadErrors(mergeOutcome.result.issues);
        return;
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
        resetEditorForChart(mergeOutcome.result.data.charts[keepId]);
      }
    },
    [rawFiles, handleSelectChart, effectiveChartId, resetEditorForChart, locale, t]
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
      handleSelectChart(pickInitialChartId(res.data), res.data);
    } else {
      setDataset(null);
      setFatalIssues(res.issues);
      resetEditorForChart(undefined);
    }
  }, [handleSelectChart, resetEditorForChart, locale]);

  // 盤面ユニット選択連動
  const handleSelectEnemyFromBoard = useCallback((enemyId: string) => {
    setSelectedEnemyId(enemyId);
    setSelectedAllyId(null);
    setActiveTab('formula');
  }, []);

  const handleSelectAllyFromBoard = useCallback((allyId: string) => {
    setSelectedAllyId((prev) => (prev === allyId ? null : allyId));
    setSelectedEnemyId(null);
  }, []);

  const handleClearSelection = useCallback(() => {
    setSelectedEnemyId(null);
    setSelectedAllyId(null);
  }, []);

  // バンドル初期データそのものが破損している場合の安全フォールバック画面
  if (!dataset || !activeEditorState || !sim || !boardSnapshot || !evalSnapshot || !damageSummary) {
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
    activeEditorState.draftChart.commands.find((c) => c.id === selectedCommandId) ??
    activeEditorState.draftChart.commands[0] ??
    null;
  const pickingTargetLabel = selectedCommandForEdit
    ? `${resolveActorName(sim.dataset, selectedCommandForEdit.actor, locale)}「${resolveActionLabel(
        sim.dataset,
        selectedCommandForEdit.actor,
        selectedCommandForEdit.action_id,
        locale
      )}」 (${selectedCommandForEdit.id})`
    : undefined;

  return (
    <TooltipProvider>
      <div
        className={`app-shell${isDraggingOver ? ' is-dragging' : ''}`}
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
      <div>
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
          isEditMode={isEditMode}
          onToggleEditMode={handleToggleEditMode}
          isDirty={activeEditorState.isDirty}
          canUndo={activeEditorState.past.length > 0}
          canRedo={activeEditorState.future.length > 0}
          onUndo={handleUndoEdit}
          onRedo={handleRedoEdit}
          onResetEdits={handleResetEdits}
          onCopyYaml={handleCopyYaml}
          yamlCopied={yamlCopied}
          onDownloadYaml={handleDownloadYaml}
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

      {/* 中段: 左 2Dタクティカル盤面 / 右 ログ・警告・計算式インスペクタ */}
      <main className="middle-panes">
        <TacticalBoard
          sim={sim}
          snapshot={boardSnapshot}
          damageSummary={damageSummary}
          causalIndex={causalIndex}
          selectedEnemyId={selectedEnemyId}
          selectedAllyId={selectedAllyId}
          hoveredSourceUnitId={hoveredSourceUnitId}
          hoveredCommandId={hoveredCommandId}
          activeBreakdown={activeBreakdown}
          onSelectEnemy={handleSelectEnemyFromBoard}
          onSelectAlly={handleSelectAllyFromBoard}
          onClearSelection={handleClearSelection}
          onHoverSource={setHoveredSourceUnitId}
          onHoverCommand={setHoveredCommandId}
          isPickingTile={isPickingTile}
          pickingTargetLabel={pickingTargetLabel}
          pickedPos={selectedCommandForEdit?.target_pos ?? null}
          onPickTile={handlePickTile}
          onCancelPickTile={() => setIsPickingTile(false)}
        />

        <InspectorPane
          sim={sim}
          evalSnapshot={evalSnapshot}
          causalIndex={causalIndex}
          activeTab={activeTab}
          onSelectTab={setActiveTab}
          absF={timePoint.abs_f}
          subF={timePoint.sub_f}
          timeDisplayMode={timeDisplayMode}
          uiScale={uiScale}
          resolutionMode={resolutionMode}
          showAllMoves={showAllMoves}
          filteredLogRows={filteredLogRows}
          phaseFlowGroups={phaseFlowGroups}
          diagnostics={diagnostics}
          onSeek={handleSeek}
          breakdown={activeBreakdown}
          enemyDamageSummary={
            formulaTargetEnemyId ? (damageSummary.byEnemy[formulaTargetEnemyId] ?? null) : null
          }
          selectedEnemyId={formulaTargetEnemyId}
          onSelectEnemy={(enemyId) => {
            setSelectedEnemyId(enemyId);
            setSelectedAllyId(null);
          }}
          onJumpToHit={(f, sf, enemyId) => handleClickDamagePin(f, sf, enemyId)}
          availableActions={availableDamageActions}
          activeCasterId={activeFormulaCasterId}
          activeActionId={activeFormulaActionId}
          activeCommandId={manualFormulaAction ? undefined : autoFormulaTarget?.commandId}
          activeSeq={manualFormulaAction ? undefined : autoFormulaTarget?.seq}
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
          draftChart={activeEditorState.draftChart}
          maxFrame={maxFrame}
          isEditMode={isEditMode}
          isDirty={activeEditorState.isDirty}
          onEnableEditMode={handleEnableEditMode}
          selectedCommandId={selectedCommandForEdit?.id ?? null}
          onSelectCommand={setSelectedCommandId}
          onAddCommand={handleAddCommand}
          onUpdateCommand={handleUpdateCommand}
          onDuplicateCommand={handleDuplicateCommand}
          onDeleteCommand={handleDeleteCommand}
          onSetEnemyDefeat={handleSetEnemyDefeat}
          onSetWaveClear={handleSetWaveClear}
          isPickingTile={isPickingTile}
          onTogglePickTile={() => setIsPickingTile((prev) => !prev)}
        />
      </main>

      {/* 下段: 15fps インタラクティブ・タイムライン */}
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
        }}
        onClickDamagePin={handleClickDamagePin}
        isEditMode={isEditMode}
        onToggleEditMode={handleToggleEditMode}
        selectedCommandId={selectedCommandForEdit?.id ?? null}
        onSelectCommandForEdit={handleSelectCommandForEdit}
        onDragStartEdit={handleDragStartEdit}
        onDragPreviewCommand={handleDragPreviewCommand}
        onDragPreviewEnemyDefeat={handleDragPreviewEnemyDefeat}
        onDragEndEdit={handleDragEndEdit}
        onDragCancelEdit={handleDragCancelEdit}
        datasetRevision={datasetRevision}
      />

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
          </div>
        </div>
      )}
      </div>
    </TooltipProvider>
  );
}

export default App;
