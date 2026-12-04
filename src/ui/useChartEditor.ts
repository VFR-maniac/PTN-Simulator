// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import type { BattleSnapshot, SimulationTimeline } from '../engine/index.ts';
import type { ChartFile, GameDataset, GridPos } from '../schema/index.ts';
import {
  addCommand,
  castSkillOnBoard,
  commitChartEdit,
  createChartEditorState,
  deleteCommand,
  duplicateCommand,
  finalizeChartDragEdit,
  moveCommandFrame,
  moveUnitOnBoard,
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
} from './chart_editor.ts';
import type { BoardTargetingSource, BoardTargetingState } from './types.ts';

// App.tsx から分離した GUI チャート編集コントローラフック。
// Draft Chart・Undo/Redo・盤面ダイレクト移動＆スキル発動・局長権能選択・
// 再生中オートホールド＆自動再開・YAML エクスポートの状態とコールバックを一元管理する。

export interface ChartEditorRuntimeContext {
  sim: SimulationTimeline | null;
  boardSnapshot: BattleSnapshot | null;
  maxFrame: number;
  absF: number;
  subF: number;
  isPlaying: boolean;
}

export interface UseChartEditorOptions {
  dataset: GameDataset | null;
  effectiveChartId: string;
  runtimeRef: MutableRefObject<ChartEditorRuntimeContext>;
  onSetPlaying: (playing: boolean) => void;
  onOpenEditTab: () => void;
}

export function useChartEditor({
  dataset,
  effectiveChartId,
  runtimeRef,
  onSetPlaying,
  onOpenEditTab,
}: UseChartEditorOptions) {
  const baseChart = useMemo(
    () => (dataset && effectiveChartId ? (dataset.charts[effectiveChartId] ?? null) : null),
    [dataset, effectiveChartId]
  );

  // 観覧中の誤操作防止のため編集モード既定は OFF
  const [isEditMode, setIsEditMode] = useState<boolean>(false);
  const [editorState, setEditorState] = useState<ChartEditorState | null>(() =>
    baseChart ? createChartEditorState(baseChart) : null
  );
  const [selectedCommandId, setSelectedCommandId] = useState<string | null>(
    () => baseChart?.commands[0]?.id ?? null
  );
  const [activeEditorActorId, setActiveEditorActorId] = useState<string | null>(null);
  const [selectedPotestasId, setSelectedPotestasId] = useState<string>(() =>
    dataset ? (Object.keys(dataset.chiefPotestas)[0] ?? '') : ''
  );
  const [targetingAction, setTargetingAction] = useState<BoardTargetingState | null>(null);
  const [isPickingTile, setIsPickingTile] = useState<boolean>(false);
  const [isAutoHoldPaused, setIsAutoHoldPaused] = useState<boolean>(false);
  const [yamlCopied, setYamlCopied] = useState<boolean>(false);

  const dragBeforeChartRef = useRef<ChartFile | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const isAutoHoldActiveRef = useRef<boolean>(false);
  const wasPlayingBeforeHoldRef = useRef<boolean>(false);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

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

  const activePotestasId = useMemo(() => {
    if (!dataset) return '';
    if (selectedPotestasId && dataset.chiefPotestas[selectedPotestasId]) {
      return selectedPotestasId;
    }
    return Object.keys(dataset.chiefPotestas)[0] ?? '';
  }, [dataset, selectedPotestasId]);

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

  // ---- 再生中オートホールド（操作開始で一時停止 → 確定/キャンセルで元状態へ自動再開） ----
  const beginLiveHold = useCallback(() => {
    if (isAutoHoldActiveRef.current) {
      return;
    }
    isAutoHoldActiveRef.current = true;
    const playingNow = runtimeRef.current.isPlaying;
    wasPlayingBeforeHoldRef.current = playingNow;
    if (playingNow) {
      setIsAutoHoldPaused(true);
      onSetPlaying(false);
    }
  }, [runtimeRef, onSetPlaying]);

  const endLiveHold = useCallback(
    (allowResume = true) => {
      const shouldResume = allowResume && wasPlayingBeforeHoldRef.current;
      isAutoHoldActiveRef.current = false;
      wasPlayingBeforeHoldRef.current = false;
      setIsAutoHoldPaused(false);
      if (shouldResume) {
        onSetPlaying(true);
      }
    },
    [onSetPlaying]
  );

  const clearTargeting = useCallback(
    (allowResume = true) => {
      setTargetingAction(null);
      if (isAutoHoldActiveRef.current) {
        endLiveHold(allowResume);
      }
    },
    [endLiveHold]
  );

  const startTargeting = useCallback(
    (actorId: string, actionId: string, source: BoardTargetingSource) => {
      setIsPickingTile(false);
      setTargetingAction({ actorId, actionId, source });
      beginLiveHold();
    },
    [beginLiveHold]
  );

  const toggleClickTargeting = useCallback(
    (actorId: string, actionId: string) => {
      setTargetingAction((prev) => {
        if (
          prev &&
          prev.source === 'click' &&
          prev.actorId === actorId &&
          prev.actionId === actionId
        ) {
          endLiveHold(true);
          return null;
        }
        setIsPickingTile(false);
        beginLiveHold();
        return { actorId, actionId, source: 'click' };
      });
    },
    [beginLiveHold, endLiveHold]
  );

  // チャート切替・再読込時のクリーン初期化
  const resetEditorForChart = useCallback(
    (chart: ChartFile | undefined) => {
      dragBeforeChartRef.current = null;
      isAutoHoldActiveRef.current = false;
      wasPlayingBeforeHoldRef.current = false;
      setIsAutoHoldPaused(false);
      setTargetingAction(null);
      setIsPickingTile(false);
      setActiveEditorActorId(null);
      setEditorState(chart ? createChartEditorState(chart) : null);
      setSelectedCommandId(chart?.commands[0]?.id ?? null);
      setYamlCopied(false);
    },
    []
  );

  const syncActorFromCommand = useCallback(
    (commandId: string | null) => {
      if (!commandId) {
        return;
      }
      const cur = activeEditorStateRef.current;
      const cmd = cur?.draftChart.commands.find((c) => c.id === commandId);
      if (!cmd) {
        return;
      }
      const rosterEntries = runtimeRef.current.sim?.roster.entries ?? [];
      if (cmd.actor !== 'chief' && rosterEntries.some((e) => e.convict_id === cmd.actor)) {
        setActiveEditorActorId(cmd.actor);
      } else if (cmd.actor === 'chief') {
        setActiveEditorActorId(null);
      }
    },
    [runtimeRef]
  );

  const handleToggleEditMode = useCallback(() => {
    setIsEditMode((prev) => {
      const next = !prev;
      if (next) {
        onOpenEditTab();
        const cur = activeEditorStateRef.current;
        if (cur && !selectedCommandId) {
          const firstId = cur.draftChart.commands[0]?.id ?? null;
          setSelectedCommandId(firstId);
          syncActorFromCommand(firstId);
        }
      } else {
        setIsPickingTile(false);
        setActiveEditorActorId(null);
        clearTargeting(true);
      }
      return next;
    });
  }, [onOpenEditTab, selectedCommandId, syncActorFromCommand, clearTargeting]);

  const handleEnableEditMode = useCallback(() => {
    setIsEditMode(true);
  }, []);

  const handleToggleActiveEditorActor = useCallback(
    (actorId: string | null) => {
      setActiveEditorActorId((prev) => {
        const next = actorId !== null && prev === actorId ? null : actorId;
        if (next !== prev) {
          setTargetingAction((curTarget) => {
            if (curTarget && curTarget.source === 'click' && curTarget.actorId !== 'chief') {
              endLiveHold(true);
              return null;
            }
            return curTarget;
          });
        }
        return next;
      });
    },
    [endLiveHold]
  );

  const handleSelectCommand = useCallback(
    (commandId: string | null) => {
      setSelectedCommandId(commandId);
      syncActorFromCommand(commandId);
    },
    [syncActorFromCommand]
  );

  const handleSelectCommandForEdit = useCallback(
    (commandId: string, openEditTab = false) => {
      setSelectedCommandId(commandId);
      syncActorFromCommand(commandId);
      if (openEditTab) {
        onOpenEditTab();
      }
    },
    [syncActorFromCommand, onOpenEditTab]
  );

  const handleUndoEdit = useCallback(() => {
    setIsPickingTile(false);
    clearTargeting(false);
    setEditorState((prev) => {
      const cur = prev ?? activeEditorStateRef.current;
      return cur ? undoChartEdit(cur) : cur;
    });
  }, [clearTargeting]);

  const handleRedoEdit = useCallback(() => {
    setIsPickingTile(false);
    clearTargeting(false);
    setEditorState((prev) => {
      const cur = prev ?? activeEditorStateRef.current;
      return cur ? redoChartEdit(cur) : cur;
    });
  }, [clearTargeting]);

  const handleResetEdits = useCallback(() => {
    setIsPickingTile(false);
    clearTargeting(false);
    dragBeforeChartRef.current = null;
    setEditorState((prev) => {
      const cur = prev ?? activeEditorStateRef.current;
      if (!cur) return cur;
      const reverted = resetChartEdits(cur);
      const firstId = reverted.draftChart.commands[0]?.id ?? null;
      setSelectedCommandId(firstId);
      return reverted;
    });
  }, [clearTargeting]);

  const handleAddCommand = useCallback(
    (input: AddCommandInput) => {
      const cur = activeEditorStateRef.current;
      if (!cur) return;
      const { chart: nextChart, command } = addCommand(
        cur.draftChart,
        input,
        runtimeRef.current.maxFrame
      );
      setEditorState(commitChartEdit(cur, nextChart));
      setSelectedCommandId(command.id);
      if (command.actor !== 'chief') {
        setActiveEditorActorId(command.actor);
      }
      setIsEditMode(true);
      onOpenEditTab();
    },
    [runtimeRef, onOpenEditTab]
  );

  const handleUpdateCommand = useCallback(
    (commandId: string, patch: CommandUpdatePatch) => {
      setIsEditMode(true);
      setEditorState((prev) => {
        const cur = prev ?? activeEditorStateRef.current;
        if (!cur) return cur;
        const nextChart = updateCommand(
          cur.draftChart,
          commandId,
          patch,
          runtimeRef.current.maxFrame
        );
        return commitChartEdit(cur, nextChart);
      });
      if (patch.actor) {
        if (patch.actor === 'chief') {
          setActiveEditorActorId(null);
        } else {
          setActiveEditorActorId(patch.actor);
        }
      }
    },
    [runtimeRef]
  );

  const handleDuplicateCommand = useCallback(
    (commandId: string) => {
      const cur = activeEditorStateRef.current;
      if (!cur) return;
      const dup = duplicateCommand(cur.draftChart, commandId, 1, runtimeRef.current.maxFrame);
      if (!dup) return;
      setIsEditMode(true);
      setEditorState(commitChartEdit(cur, dup.chart));
      setSelectedCommandId(dup.command.id);
    },
    [runtimeRef]
  );

  const handleDeleteCommand = useCallback((commandId: string) => {
    const cur = activeEditorStateRef.current;
    if (!cur) return;
    const nextChart = deleteCommand(cur.draftChart, commandId);
    setIsEditMode(true);
    setIsPickingTile(false);
    setEditorState(commitChartEdit(cur, nextChart));
    const fallbackId = nextChart.commands[0]?.id ?? null;
    setSelectedCommandId(fallbackId);
  }, []);

  const handleSetEnemyDefeat = useCallback(
    (enemyId: string, absF: number | null) => {
      setIsEditMode(true);
      setEditorState((prev) => {
        const cur = prev ?? activeEditorStateRef.current;
        if (!cur) return cur;
        const nextChart = setEnemyDefeatFrame(
          cur.draftChart,
          enemyId,
          absF,
          runtimeRef.current.maxFrame
        );
        return commitChartEdit(cur, nextChart);
      });
    },
    [runtimeRef]
  );

  const handleSetWaveClear = useCallback(
    (waveId: string, absF: number | null) => {
      setIsEditMode(true);
      setEditorState((prev) => {
        const cur = prev ?? activeEditorStateRef.current;
        if (!cur) return cur;
        const nextChart = setWaveClearFrame(
          cur.draftChart,
          waveId,
          absF,
          runtimeRef.current.maxFrame
        );
        return commitChartEdit(cur, nextChart);
      });
    },
    [runtimeRef]
  );

  // ---- 盤面ダイレクト操作（ユニット直接移動・スキル＆局長権能発動） ----
  const handleMoveUnitOnBoard = useCallback(
    (unitId: string, toPos: GridPos): boolean => {
      const cur = activeEditorStateRef.current;
      const { sim, boardSnapshot, maxFrame, absF, subF } = runtimeRef.current;
      if (!cur || !sim) return false;

      const currentAllyPositions: Record<string, GridPos> | undefined = boardSnapshot
        ? Object.fromEntries(
            Object.values(boardSnapshot.allies).map((a) => [a.convictId, { ...a.pos }])
          )
        : undefined;

      const result = moveUnitOnBoard(cur.draftChart, sim.stage, unitId, toPos, {
        absF,
        subF,
        maxFrame,
        currentAllyPositions,
        dataset: sim.dataset,
      });

      if (!result.changed) {
        return false;
      }

      setIsEditMode(true);
      setEditorState(commitChartEdit(cur, result.chart));
      if (result.commandIds.length > 0) {
        setSelectedCommandId(result.commandIds[0]!);
      }
      setActiveEditorActorId(unitId);
      return true;
    },
    [runtimeRef]
  );

  const handleCastSkillOnBoard = useCallback(
    (actorId: string, actionId: string, targetPos?: GridPos): string | null => {
      const cur = activeEditorStateRef.current;
      const { sim, boardSnapshot, maxFrame, absF, subF } = runtimeRef.current;
      if (!cur || !sim) return null;

      const result = castSkillOnBoard(cur.draftChart, {
        actorId,
        actionId,
        absF,
        subF,
        maxFrame,
        targetPos,
        dataset: sim.dataset,
        snapshot: boardSnapshot ?? undefined,
      });

      setIsEditMode(true);
      setEditorState(commitChartEdit(cur, result.chart));
      setSelectedCommandId(result.commandId);
      if (actorId !== 'chief') {
        setActiveEditorActorId(actorId);
      }
      return result.commandId;
    },
    [runtimeRef]
  );

  // ---- タイムライン 1F 直接ドラッグ編集コールバック群 ----
  const handleDragStartEdit = useCallback(() => {
    onSetPlaying(false);
    setIsPickingTile(false);
    clearTargeting(false);
    const cur = activeEditorStateRef.current;
    dragBeforeChartRef.current = cur ? cur.draftChart : null;
  }, [onSetPlaying, clearTargeting]);

  const handleDragPreviewCommand = useCallback(
    (commandId: string, nextAbsF: number) => {
      setEditorState((prev) => {
        const cur = prev ?? activeEditorStateRef.current;
        if (!cur) return cur;
        const nextChart = moveCommandFrame(
          cur.draftChart,
          commandId,
          nextAbsF,
          runtimeRef.current.maxFrame
        );
        return previewChartEdit(cur, nextChart);
      });
    },
    [runtimeRef]
  );

  const handleDragPreviewEnemyDefeat = useCallback(
    (enemyId: string, nextAbsF: number) => {
      setEditorState((prev) => {
        const cur = prev ?? activeEditorStateRef.current;
        if (!cur) return cur;
        const nextChart = setEnemyDefeatFrame(
          cur.draftChart,
          enemyId,
          nextAbsF,
          runtimeRef.current.maxFrame
        );
        return previewChartEdit(cur, nextChart);
      });
    },
    [runtimeRef]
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

  // 盤面クリックによる座標 (x, y) ピックアップ反映（右ペイン [盤面でマス指定] 用）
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

    const fallbackCopy = () => {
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
    };

    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      void navigator.clipboard.writeText(yamlText).then(markCopied, fallbackCopy);
    } else {
      fallbackCopy();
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

  return {
    isEditMode,
    activeEditorState,
    activeEditorStateRef,
    workingDataset,
    selectedCommandId,
    setSelectedCommandId: handleSelectCommand,
    activeEditorActorId,
    setActiveEditorActorId,
    handleToggleActiveEditorActor,
    activePotestasId,
    setActivePotestasId: setSelectedPotestasId,
    targetingAction,
    startTargeting,
    toggleClickTargeting,
    clearTargeting,
    isPickingTile,
    setIsPickingTile,
    isAutoHoldPaused,
    beginLiveHold,
    endLiveHold,
    yamlCopied,
    resetEditorForChart,
    handleToggleEditMode,
    handleEnableEditMode,
    handleUndoEdit,
    handleRedoEdit,
    handleResetEdits,
    handleSelectCommandForEdit,
    handleAddCommand,
    handleUpdateCommand,
    handleDuplicateCommand,
    handleDeleteCommand,
    handleSetEnemyDefeat,
    handleSetWaveClear,
    handleMoveUnitOnBoard,
    handleCastSkillOnBoard,
    handleDragStartEdit,
    handleDragPreviewCommand,
    handleDragPreviewEnemyDefeat,
    handleDragEndEdit,
    handleDragCancelEdit,
    handlePickTile,
    handleCopyYaml,
    handleDownloadYaml,
  };
}
