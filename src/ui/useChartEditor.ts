// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import type { BattleSnapshot, SimulationTimeline } from '../engine/index.ts';
import { DEFAULT_LOCALE, type Locale } from '../i18n/index.ts';
import {
  resolveChartRoster,
  type ChartFile,
  type GameDataset,
  type GridPos,
  type RosterFile,
} from '../schema/index.ts';
import {
  addCommand,
  canPickTileForCommand,
  castSkillOnBoard,
  commitChartEdit,
  createChartEditorState,
  deleteCommand,
  duplicateCommand,
  finalizeChartDragEdit,
  findNearestCommandIdForActor,
  INITIAL_LIVE_AUTO_HOLD_STATE,
  moveAllySummonOnBoard,
  moveCommandFrame,
  moveUnitOnBoard,
  previewChartEdit,
  redoChartEdit,
  resetChartEdits,
  resolveAllSameFrameConflicts,
  resolveSameFrameConflict,
  serializeChartToYaml,
  setEnemyDefeatFrame,
  setWaveClearFrame,
  transitionLiveAutoHold,
  undoChartEdit,
  updateCommand,
  updateCommandMemo,
  type AddCommandInput,
  type ChartEditorState,
  type CommandUpdatePatch,
  type LiveAutoHoldEvent,
  type LiveAutoHoldState,
} from './chart_editor.ts';
import {
  addConvictToRoster,
  commitRosterAndChartEdit,
  commitRosterEdit,
  createRosterEditorState,
  equipCrimebrand,
  redoRosterAndChartEdit,
  redoRosterEdit,
  removeConvictFromRoster,
  replaceConvictInRoster,
  replaceUnitCrimebrands,
  replaceUnitCrimebrandsWithTransfer,
  resetRosterAndChartEdits,
  resetRosterEdits,
  serializeRosterToYaml,
  setAllSkillLevels,
  setRosterChiefPotestas,
  setRosterUnitAssist,
  transferCrimebrand,
  undoRosterAndChartEdit,
  undoRosterEdit,
  unequipCrimebrand,
  updateRosterUnitParams,
  type RosterEditorState,
  type RosterUnitParamsPatch,
} from './roster_editor.ts';
import type { BoardTargetingSource, BoardTargetingState } from './types.ts';
import { resolveDefaultPotestasId } from './view_helpers.ts';

// App.tsx から分離した GUI チャート編集コントローラフック。
// Draft Chart・Undo/Redo・盤面ダイレクト移動＆スキル発動・編成既定の局長権能選択・
// キャラアクティブ化起点オートホールド＆自動再開・YAML エクスポートを一元管理する。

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

  const baseRoster = useMemo(
    () => (dataset && baseChart ? (resolveChartRoster(dataset, baseChart) ?? null) : null),
    [dataset, baseChart]
  );

  const defaultPotestasId = useMemo(
    () => resolveDefaultPotestasId(dataset, baseRoster),
    [dataset, baseRoster]
  );

  // 観覧中の誤操作防止のため編集モード既定は OFF
  const [isEditMode, setIsEditMode] = useState<boolean>(false);
  const [editorState, setEditorState] = useState<ChartEditorState | null>(() =>
    baseChart ? createChartEditorState(baseChart) : null
  );
  const [rosterEditorState, setRosterEditorState] = useState<RosterEditorState | null>(() =>
    baseRoster ? createRosterEditorState(baseRoster) : null
  );
  const [selectedCommandId, setSelectedCommandId] = useState<string | null>(
    () => baseChart?.commands[0]?.id ?? null
  );
  const [activeEditorActorId, setActiveEditorActorId] = useState<string | null>(null);
  const [explicitCommandSelectSeq, setExplicitCommandSelectSeq] = useState<number>(0);
  const [targetingAction, setTargetingAction] = useState<BoardTargetingState | null>(null);
  const [isPickingTile, setIsPickingTile] = useState<boolean>(false);
  const [isAutoHoldPaused, setIsAutoHoldPaused] = useState<boolean>(false);
  const [yamlCopied, setYamlCopied] = useState<boolean>(false);
  const [rosterYamlCopied, setRosterYamlCopied] = useState<boolean>(false);

  const dragBeforeChartRef = useRef<ChartFile | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const rosterCopyTimerRef = useRef<number | null>(null);
  const autoHoldRef = useRef<LiveAutoHoldState>({ ...INITIAL_LIVE_AUTO_HOLD_STATE });
  const targetingActionRef = useRef<BoardTargetingState | null>(null);
  targetingActionRef.current = targetingAction;

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      if (rosterCopyTimerRef.current !== null) {
        window.clearTimeout(rosterCopyTimerRef.current);
      }
    };
  }, []);

  // チャート切替・再読込直後でも確実に現在の baseChart / baseRoster に同期した編集状態を参照する
  const activeEditorState = useMemo(() => {
    if (!baseChart) return null;
    if (editorState && editorState.baseChart.id === baseChart.id) {
      return editorState;
    }
    return createChartEditorState(baseChart);
  }, [baseChart, editorState]);

  const activeRosterState = useMemo(() => {
    if (!baseRoster) return null;
    if (rosterEditorState && rosterEditorState.baseRoster.id === baseRoster.id) {
      return rosterEditorState;
    }
    return createRosterEditorState(baseRoster);
  }, [baseRoster, rosterEditorState]);

  const activeEditorStateRef = useRef<ChartEditorState | null>(activeEditorState);
  activeEditorStateRef.current = activeEditorState;

  const activeRosterStateRef = useRef<RosterEditorState | null>(activeRosterState);
  activeRosterStateRef.current = activeRosterState;

  const datasetRef = useRef<GameDataset | null>(dataset);
  datasetRef.current = dataset;

  // 装備中の局長権能は draftRoster.chief_potestas を単一ソースとして管理する
  // （[編成]タブ・[編集]タブ・盤面右下丸ボタン・Fキー・Roster YAML出力がすべて連動）
  const activePotestasId = useMemo(() => {
    if (!dataset) return '';
    const rosterPot = activeRosterState?.draftRoster.chief_potestas;
    if (rosterPot && dataset.chiefPotestas[rosterPot]) {
      return rosterPot;
    }
    return defaultPotestasId;
  }, [dataset, activeRosterState, defaultPotestasId]);

  const setActivePotestasId = useCallback((potestasId: string) => {
    setRosterEditorState((prev) => {
      const cur = prev ?? activeRosterStateRef.current;
      if (!cur) return cur;
      return commitRosterEdit(cur, setRosterChiefPotestas(cur.draftRoster, potestasId));
    });
  }, []);

  // Draft Chart ＆ Draft Roster を合成した作業用データセット（全ペインと計算エンジンへライブ反映）
  const workingDataset = useMemo<GameDataset | null>(() => {
    if (!dataset) return null;
    const nextCharts =
      effectiveChartId && activeEditorState
        ? {
            ...dataset.charts,
            [effectiveChartId]:
              activeEditorState.draftChart.roster !== undefined
                ? { ...activeEditorState.draftChart, roster: undefined }
                : activeEditorState.draftChart,
          }
        : dataset.charts;
    const nextRosters =
      baseChart && activeRosterState
        ? { ...dataset.rosters, [baseChart.roster_id]: activeRosterState.draftRoster }
        : dataset.rosters;
    if (nextCharts === dataset.charts && nextRosters === dataset.rosters) {
      return dataset;
    }
    return {
      ...dataset,
      charts: nextCharts,
      rosters: nextRosters,
    };
  }, [dataset, effectiveChartId, baseChart, activeEditorState, activeRosterState]);

  // ---- 純粋状態機械による再生中オートホールド ＆ アクティブキャラ制御 ----
  const dispatchAutoHold = useCallback(
    (event: LiveAutoHoldEvent): LiveAutoHoldState => {
      const result = transitionLiveAutoHold(autoHoldRef.current, event);
      autoHoldRef.current = result.state;
      setActiveEditorActorId(result.state.activeActorId);
      setIsAutoHoldPaused(result.state.isHoldPaused);
      if (result.playbackCommand === 'pause') {
        onSetPlaying(false);
      } else if (result.playbackCommand === 'resume') {
        onSetPlaying(true);
      }
      return result.state;
    },
    [onSetPlaying]
  );

  const beginLiveHold = useCallback(() => {
    setTargetingAction(null);
    dispatchAutoHold({ type: 'begin_drag', isPlaying: runtimeRef.current.isPlaying });
  }, [dispatchAutoHold, runtimeRef]);

  const endLiveHold = useCallback(() => {
    dispatchAutoHold({ type: 'end_drag' });
  }, [dispatchAutoHold]);

  const clearAutoHoldMemory = useCallback(() => {
    dispatchAutoHold({ type: 'user_explicit_playback' });
  }, [dispatchAutoHold]);

  const clearTargeting = useCallback(
    (allowResume = true) => {
      setTargetingAction(null);
      dispatchAutoHold({ type: 'end_targeting', allowResume });
    },
    [dispatchAutoHold]
  );

  const deactivateEditorActor = useCallback(() => {
    setTargetingAction(null);
    dispatchAutoHold({ type: 'deactivate_actor' });
  }, [dispatchAutoHold]);

  const startTargeting = useCallback(
    (actorId: string, actionId: string, source: BoardTargetingSource) => {
      setIsPickingTile(false);
      setTargetingAction({ actorId, actionId, source });
      dispatchAutoHold({ type: 'begin_targeting', isPlaying: runtimeRef.current.isPlaying });
    },
    [dispatchAutoHold, runtimeRef]
  );

  const toggleClickTargeting = useCallback(
    (actorId: string, actionId: string) => {
      const prev = targetingActionRef.current;
      if (
        prev &&
        prev.source === 'click' &&
        prev.actorId === actorId &&
        prev.actionId === actionId
      ) {
        setTargetingAction(null);
        dispatchAutoHold({ type: 'end_targeting', allowResume: true });
        return;
      }
      setIsPickingTile(false);
      setTargetingAction({ actorId, actionId, source: 'click' });
      dispatchAutoHold({ type: 'begin_targeting', isPlaying: runtimeRef.current.isPlaying });
    },
    [dispatchAutoHold, runtimeRef]
  );

  // チャート切替・再読込時のクリーン初期化
  const resetEditorForChart = useCallback(
    (chart: ChartFile | undefined, roster?: RosterFile) => {
      dragBeforeChartRef.current = null;
      autoHoldRef.current = { ...INITIAL_LIVE_AUTO_HOLD_STATE };
      setIsAutoHoldPaused(false);
      setTargetingAction(null);
      setIsPickingTile(false);
      setActiveEditorActorId(null);
      setEditorState(chart ? createChartEditorState(chart) : null);
      setRosterEditorState(roster ? createRosterEditorState(roster) : null);
      setSelectedCommandId(chart?.commands[0]?.id ?? null);
      setYamlCopied(false);
      setRosterYamlCopied(false);
    },
    []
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
        }
      } else {
        setIsPickingTile(false);
        setTargetingAction(null);
        // 編集モード OFF 切替時もアクティブ解除＆オートホールド自動再開を一貫実行
        dispatchAutoHold({ type: 'deactivate_actor' });
      }
      return next;
    });
  }, [onOpenEditTab, selectedCommandId, dispatchAutoHold]);

  const handleEnableEditMode = useCallback(() => {
    setIsEditMode(true);
  }, []);

  const handleToggleActiveEditorActor = useCallback(
    (actorId: string | null) => {
      setTargetingAction(null);
      if (actorId === null) {
        dispatchAutoHold({ type: 'deactivate_actor' });
        return;
      }
      const nextHold = dispatchAutoHold({
        type: 'activate_actor',
        actorId,
        isPlaying: runtimeRef.current.isPlaying,
      });
      // 盤面／ドックでキャラを明示アクティブ化した瞬間、右ペイン [編集] タブの選択コマンドを
      // 当該キャラの現在フレーム最寄りコマンド（同F優先→直前F→最寄りF、0件時は null）へ自動同期する
      if (nextHold.activeActorId) {
        const cur = activeEditorStateRef.current;
        if (cur) {
          const nearestId = findNearestCommandIdForActor(
            cur.draftChart.commands,
            nextHold.activeActorId,
            runtimeRef.current.absF,
            runtimeRef.current.subF
          );
          setSelectedCommandId(nearestId);
        }
      }
    },
    [dispatchAutoHold, runtimeRef]
  );

  const handleSelectCommand = useCallback((commandId: string | null) => {
    setSelectedCommandId(commandId);
    if (commandId !== null) {
      setExplicitCommandSelectSeq((n) => n + 1);
    }
  }, []);

  const handleSelectCommandForEdit = useCallback(
    (commandId: string, openEditTab = false) => {
      setSelectedCommandId(commandId);
      setExplicitCommandSelectSeq((n) => n + 1);
      if (openEditTab) {
        onOpenEditTab();
      }
    },
    [onOpenEditTab]
  );

  const handleUndoEdit = useCallback(() => {
    setIsPickingTile(false);
    setTargetingAction(null);
    dispatchAutoHold({ type: 'reset' });
    setEditorState((prev) => {
      const cur = prev ?? activeEditorStateRef.current;
      return cur ? undoChartEdit(cur) : cur;
    });
  }, [dispatchAutoHold]);

  const handleRedoEdit = useCallback(() => {
    setIsPickingTile(false);
    setTargetingAction(null);
    dispatchAutoHold({ type: 'reset' });
    setEditorState((prev) => {
      const cur = prev ?? activeEditorStateRef.current;
      return cur ? redoChartEdit(cur) : cur;
    });
  }, [dispatchAutoHold]);

  const handleResetEdits = useCallback(() => {
    setIsPickingTile(false);
    setTargetingAction(null);
    dispatchAutoHold({ type: 'reset' });
    dragBeforeChartRef.current = null;
    setEditorState((prev) => {
      const cur = prev ?? activeEditorStateRef.current;
      if (!cur) return cur;
      const reverted = resetChartEdits(cur);
      const firstId = reverted.draftChart.commands[0]?.id ?? null;
      setSelectedCommandId(firstId);
      return reverted;
    });
  }, [dispatchAutoHold]);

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
    },
    [runtimeRef]
  );

  const handleUpdateCommandMemo = useCallback(
    (
      commandId: string,
      nextRawMemo: string | null,
      locale: Locale = DEFAULT_LOCALE,
      secondaryCommandId?: string
    ) => {
      const cur = activeEditorStateRef.current;
      if (!cur) return;
      const previewNext = updateCommandMemo(
        cur.draftChart,
        commandId,
        nextRawMemo,
        locale,
        secondaryCommandId
      );
      if (previewNext === cur.draftChart) {
        return;
      }
      setIsEditMode(true);
      setEditorState((prev) => {
        const latest = prev ?? cur;
        const nextChart = updateCommandMemo(
          latest.draftChart,
          commandId,
          nextRawMemo,
          locale,
          secondaryCommandId
        );
        return commitChartEdit(latest, nextChart);
      });
    },
    []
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

  // 同フレーム能動コマンド重複を 1 操作の Undo 単位で解消するハンドラ
  const handleResolveSameFrameConflict = useCallback(
    (targetFrame: number) => {
      const cur = activeEditorStateRef.current;
      if (!cur) return;
      const nextChart = resolveSameFrameConflict(
        cur.draftChart,
        targetFrame,
        datasetRef.current,
        { maxFrame: runtimeRef.current.maxFrame }
      );
      if (nextChart === cur.draftChart) {
        return;
      }
      setIsEditMode(true);
      setEditorState(commitChartEdit(cur, nextChart));
    },
    [runtimeRef]
  );

  const handleResolveAllSameFrameConflicts = useCallback(() => {
    const cur = activeEditorStateRef.current;
    if (!cur) return;
    const nextChart = resolveAllSameFrameConflicts(cur.draftChart, datasetRef.current, {
      maxFrame: runtimeRef.current.maxFrame,
    });
    if (nextChart === cur.draftChart) {
      return;
    }
    setIsEditMode(true);
    setEditorState(commitChartEdit(cur, nextChart));
  }, [runtimeRef]);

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
      const currentAllySummons = boardSnapshot
        ? (boardSnapshot.allySummons ?? []).map((s) => ({
            ownerUnitId: s.sourceUnitId,
            summonId: s.summonId,
            instanceId: s.instanceId,
            pos: { ...s.pos },
            movable: Boolean(s.movable),
          }))
        : undefined;

      const result = moveUnitOnBoard(cur.draftChart, sim.stage, unitId, toPos, {
        absF,
        subF,
        maxFrame,
        currentAllyPositions,
        currentAllySummons,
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
      return true;
    },
    [runtimeRef]
  );

  const handleMoveAllySummonOnBoard = useCallback(
    (ownerUnitId: string, summonId: string, fromPos: GridPos, toPos: GridPos): boolean => {
      const cur = activeEditorStateRef.current;
      const { sim, boardSnapshot, maxFrame, absF, subF } = runtimeRef.current;
      if (!cur || !sim) return false;

      const currentAllyPositions: Record<string, GridPos> | undefined = boardSnapshot
        ? Object.fromEntries(
            Object.values(boardSnapshot.allies).map((a) => [a.convictId, { ...a.pos }])
          )
        : undefined;
      const currentAllySummons = boardSnapshot
        ? (boardSnapshot.allySummons ?? []).map((s) => ({
            ownerUnitId: s.sourceUnitId,
            summonId: s.summonId,
            instanceId: s.instanceId,
            pos: { ...s.pos },
            movable: Boolean(s.movable),
          }))
        : undefined;

      const result = moveAllySummonOnBoard(
        cur.draftChart,
        sim.stage,
        ownerUnitId,
        summonId,
        fromPos,
        toPos,
        {
          absF,
          subF,
          maxFrame,
          currentAllyPositions,
          currentAllySummons,
          dataset: sim.dataset,
        }
      );

      if (!result.changed) {
        return false;
      }

      setIsEditMode(true);
      setEditorState(commitChartEdit(cur, result.chart));
      if (result.commandIds.length > 0) {
        setSelectedCommandId(result.commandIds[0]!);
      }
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
      // 発動完了と同時にアクティブ解除・ターゲティング終了・オートホールド自動再開を一貫実行
      setTargetingAction(null);
      dispatchAutoHold({ type: 'cast_complete' });
      return result.commandId;
    },
    [runtimeRef, dispatchAutoHold]
  );

  // ---- タイムライン 1F 直接ドラッグ編集コールバック群 ----
  const handleDragStartEdit = useCallback(() => {
    dispatchAutoHold({ type: 'user_explicit_playback' });
    onSetPlaying(false);
    setIsPickingTile(false);
    setTargetingAction(null);
    const cur = activeEditorStateRef.current;
    dragBeforeChartRef.current = cur ? cur.draftChart : null;
  }, [onSetPlaying, dispatchAutoHold]);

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
  // 味方移動コマンドの場合は blocked / ally_blocked / spawn / chief タイルへの指定を拒否する
  const handlePickTile = useCallback(
    (pos: GridPos) => {
      const cur = activeEditorStateRef.current;
      const { sim } = runtimeRef.current;
      const targetCmdId = selectedCommandId ?? cur?.draftChart.commands[0]?.id ?? null;
      if (targetCmdId && cur) {
        const targetCmd = cur.draftChart.commands.find((c) => c.id === targetCmdId) ?? null;
        if (sim && !canPickTileForCommand(sim.stage, sim.dataset, targetCmd, pos)) {
          return;
        }
        handleUpdateCommand(targetCmdId, { target_pos: pos });
      }
      setIsPickingTile(false);
    },
    [selectedCommandId, handleUpdateCommand, runtimeRef]
  );

  const buildCurrentChartYaml = useCallback((): string | null => {
    const cur = activeEditorStateRef.current;
    if (!cur) return null;
    const curDataset = datasetRef.current;
    const curRoster = activeRosterStateRef.current;
    const datasetRoster = curDataset?.rosters[cur.draftChart.roster_id];
    // インライン roster のみの独自 roster_id（loader.ts が chart.roster と同一参照を登録したケース）は
    // 再エクスポート時にも roster: を省略せず 1 ファイル完全再現性を維持する
    const externalBaseRoster =
      cur.baseChart.roster !== undefined &&
      (!datasetRoster || datasetRoster === cur.baseChart.roster)
        ? undefined
        : datasetRoster;
    return serializeChartToYaml(cur.draftChart, {
      activeRoster: curRoster?.draftRoster,
      baseRoster: externalBaseRoster,
      convictMaster: curDataset?.convicts,
    });
  }, []);

  // YAML クリップボードコピー ＆ ファイル保存（ObjectURL は即時解放）
  const handleCopyYaml = useCallback(() => {
    const yamlText = buildCurrentChartYaml();
    if (yamlText === null) return;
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
  }, [buildCurrentChartYaml]);

  const handleDownloadYaml = useCallback(() => {
    const cur = activeEditorStateRef.current;
    const yamlText = buildCurrentChartYaml();
    if (!cur || yamlText === null) return;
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
  }, [buildCurrentChartYaml]);

  // ---- 編成（Roster）編集ハンドラ群（観覧モードのまま即時シミュレーション反映） ----
  const handleUpdateRosterUnitParams = useCallback(
    (unitId: string, patch: RosterUnitParamsPatch) => {
      setRosterEditorState((prev) => {
        const cur = prev ?? activeRosterStateRef.current;
        if (!cur) return cur;
        return commitRosterEdit(
          cur,
          updateRosterUnitParams(cur.draftRoster, unitId, patch, dataset?.convicts)
        );
      });
    },
    [dataset]
  );

  const handleSetAllSkillLevels = useCallback((unitId: string, level: number) => {
    setRosterEditorState((prev) => {
      const cur = prev ?? activeRosterStateRef.current;
      if (!cur) return cur;
      return commitRosterEdit(cur, setAllSkillLevels(cur.draftRoster, unitId, level));
    });
  }, []);

  const handleEquipCrimebrand = useCallback(
    (unitId: string, crimebrandId: string) => {
      if (!dataset) return;
      setRosterEditorState((prev) => {
        const cur = prev ?? activeRosterStateRef.current;
        if (!cur) return cur;
        const outcome = equipCrimebrand(
          cur.draftRoster,
          unitId,
          crimebrandId,
          dataset.crimebrands
        );
        return outcome.changed ? commitRosterEdit(cur, outcome.roster) : cur;
      });
    },
    [dataset]
  );

  const handleUnequipCrimebrand = useCallback((unitId: string, crimebrandId: string) => {
    setRosterEditorState((prev) => {
      const cur = prev ?? activeRosterStateRef.current;
      if (!cur) return cur;
      return commitRosterEdit(cur, unequipCrimebrand(cur.draftRoster, unitId, crimebrandId));
    });
  }, []);

  const handleTransferCrimebrand = useCallback(
    (toUnitId: string, crimebrandId: string) => {
      if (!dataset) return;
      setRosterEditorState((prev) => {
        const cur = prev ?? activeRosterStateRef.current;
        if (!cur) return cur;
        const outcome = transferCrimebrand(
          cur.draftRoster,
          toUnitId,
          crimebrandId,
          dataset.crimebrands
        );
        return outcome.changed ? commitRosterEdit(cur, outcome.roster) : cur;
      });
    },
    [dataset]
  );

  const handleSetRosterUnitAssist = useCallback((unitId: string, isAssist: boolean) => {
    setRosterEditorState((prev) => {
      const cur = prev ?? activeRosterStateRef.current;
      if (!cur) return cur;
      return commitRosterEdit(cur, setRosterUnitAssist(cur.draftRoster, unitId, isAssist));
    });
  }, []);

  const handleReplaceUnitCrimebrands = useCallback(
    (unitId: string, crimebrandIds: readonly string[]) => {
      if (!dataset) return;
      setRosterEditorState((prev) => {
        const cur = prev ?? activeRosterStateRef.current;
        if (!cur) return cur;
        const outcome = replaceUnitCrimebrands(
          cur.draftRoster,
          unitId,
          crimebrandIds,
          dataset.crimebrands
        );
        return outcome.changed ? commitRosterEdit(cur, outcome.roster) : cur;
      });
    },
    [dataset]
  );

  const handleReplaceUnitCrimebrandsWithTransfer = useCallback(
    (unitId: string, crimebrandIds: readonly string[]) => {
      if (!dataset) return;
      setRosterEditorState((prev) => {
        const cur = prev ?? activeRosterStateRef.current;
        if (!cur) return cur;
        const outcome = replaceUnitCrimebrandsWithTransfer(
          cur.draftRoster,
          unitId,
          crimebrandIds,
          dataset.crimebrands
        );
        return outcome.changed ? commitRosterEdit(cur, outcome.roster) : cur;
      });
    },
    [dataset]
  );

  const handleAddConvictToRoster = useCallback(
    (convictId: string) => {
      const curRoster = activeRosterStateRef.current;
      const curChart = activeEditorStateRef.current;
      const sim = runtimeRef.current.sim;
      if (!dataset || !curRoster || !curChart || !sim) return;
      const outcome = addConvictToRoster(
        curRoster.draftRoster,
        curChart.draftChart,
        convictId,
        dataset.convicts,
        sim.stage
      );
      if (!outcome.changed) return;
      const coupled = commitRosterAndChartEdit(curRoster, curChart, outcome.roster, outcome.chart);
      setRosterEditorState(coupled.rosterState);
      setEditorState(coupled.chartState);
    },
    [dataset, runtimeRef]
  );

  const handleRemoveConvictFromRoster = useCallback(
    (unitId: string) => {
      const curRoster = activeRosterStateRef.current;
      const curChart = activeEditorStateRef.current;
      if (!curRoster || !curChart) return;
      const outcome = removeConvictFromRoster(curRoster.draftRoster, curChart.draftChart, unitId);
      if (!outcome.changed) return;
      const coupled = commitRosterAndChartEdit(curRoster, curChart, outcome.roster, outcome.chart);
      setRosterEditorState(coupled.rosterState);
      setEditorState(coupled.chartState);
      if (autoHoldRef.current.activeActorId === unitId) {
        dispatchAutoHold({ type: 'deactivate_actor' });
      }
      if (selectedCommandId && outcome.removedCommandIds.includes(selectedCommandId)) {
        setSelectedCommandId(outcome.chart.commands[0]?.id ?? null);
      }
    },
    [dispatchAutoHold, selectedCommandId]
  );

  const handleReplaceConvictInRoster = useCallback(
    (oldUnitId: string, newConvictId: string) => {
      const curRoster = activeRosterStateRef.current;
      const curChart = activeEditorStateRef.current;
      if (!dataset || !curRoster || !curChart) return;
      const outcome = replaceConvictInRoster(
        curRoster.draftRoster,
        curChart.draftChart,
        oldUnitId,
        newConvictId,
        dataset.convicts
      );
      if (!outcome.changed) return;
      const coupled = commitRosterAndChartEdit(curRoster, curChart, outcome.roster, outcome.chart);
      setRosterEditorState(coupled.rosterState);
      setEditorState(coupled.chartState);
      if (autoHoldRef.current.activeActorId === oldUnitId) {
        dispatchAutoHold({ type: 'deactivate_actor' });
      }
      if (selectedCommandId && outcome.removedCommandIds.includes(selectedCommandId)) {
        setSelectedCommandId(outcome.chart.commands[0]?.id ?? null);
      }
    },
    [dataset, dispatchAutoHold, selectedCommandId]
  );

  const handleUndoRosterEdit = useCallback(() => {
    const curRoster = activeRosterStateRef.current;
    const curChart = activeEditorStateRef.current;
    if (!curRoster) return;
    if (!curChart) {
      setRosterEditorState(undoRosterEdit(curRoster));
      return;
    }
    const coupled = undoRosterAndChartEdit(curRoster, curChart);
    setRosterEditorState(coupled.rosterState);
    if (coupled.chartState !== curChart) {
      setEditorState(coupled.chartState);
    }
  }, []);

  const handleRedoRosterEdit = useCallback(() => {
    const curRoster = activeRosterStateRef.current;
    const curChart = activeEditorStateRef.current;
    if (!curRoster) return;
    if (!curChart) {
      setRosterEditorState(redoRosterEdit(curRoster));
      return;
    }
    const coupled = redoRosterAndChartEdit(curRoster, curChart);
    setRosterEditorState(coupled.rosterState);
    if (coupled.chartState !== curChart) {
      setEditorState(coupled.chartState);
    }
  }, []);

  const handleResetRosterEdits = useCallback(() => {
    const curRoster = activeRosterStateRef.current;
    const curChart = activeEditorStateRef.current;
    if (!curRoster) return;
    if (!curChart) {
      setRosterEditorState(resetRosterEdits(curRoster));
      return;
    }
    const coupled = resetRosterAndChartEdits(curRoster, curChart);
    setRosterEditorState(coupled.rosterState);
    if (coupled.chartState !== curChart) {
      setEditorState(coupled.chartState);
    }
  }, []);

  const handleCopyRosterYaml = useCallback(() => {
    const cur = activeRosterStateRef.current;
    if (!cur) return;
    const yamlText = serializeRosterToYaml(cur.draftRoster, dataset?.convicts);
    const markCopied = () => {
      setRosterYamlCopied(true);
      if (rosterCopyTimerRef.current !== null) {
        window.clearTimeout(rosterCopyTimerRef.current);
      }
      rosterCopyTimerRef.current = window.setTimeout(() => {
        setRosterYamlCopied(false);
        rosterCopyTimerRef.current = null;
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
  }, [dataset]);

  const handleDownloadRosterYaml = useCallback(() => {
    const cur = activeRosterStateRef.current;
    if (!cur) return;
    const yamlText = serializeRosterToYaml(cur.draftRoster, dataset?.convicts);
    const blob = new Blob([yamlText], { type: 'text/yaml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    try {
      const a = document.createElement('a');
      a.href = url;
      a.download = `${cur.draftRoster.id || 'roster'}.yaml`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    } finally {
      URL.revokeObjectURL(url);
    }
  }, [dataset]);

  return {
    isEditMode,
    activeEditorState,
    activeEditorStateRef,
    activeRosterState,
    activeRosterStateRef,
    workingDataset,
    selectedCommandId,
    setSelectedCommandId: handleSelectCommand,
    explicitCommandSelectSeq,
    activeEditorActorId,
    deactivateEditorActor,
    handleToggleActiveEditorActor,
    activePotestasId,
    defaultPotestasId,
    setActivePotestasId,
    targetingAction,
    startTargeting,
    toggleClickTargeting,
    clearTargeting,
    isPickingTile,
    setIsPickingTile,
    isAutoHoldPaused,
    beginLiveHold,
    endLiveHold,
    clearAutoHoldMemory,
    yamlCopied,
    rosterYamlCopied,
    resetEditorForChart,
    handleToggleEditMode,
    handleEnableEditMode,
    handleUndoEdit,
    handleRedoEdit,
    handleResetEdits,
    handleSelectCommandForEdit,
    handleAddCommand,
    handleUpdateCommand,
    handleUpdateCommandMemo,
    handleDuplicateCommand,
    handleDeleteCommand,
    handleSetEnemyDefeat,
    handleSetWaveClear,
    handleResolveSameFrameConflict,
    handleResolveAllSameFrameConflicts,
    handleMoveUnitOnBoard,
    handleMoveAllySummonOnBoard,
    handleCastSkillOnBoard,
    handleDragStartEdit,
    handleDragPreviewCommand,
    handleDragPreviewEnemyDefeat,
    handleDragEndEdit,
    handleDragCancelEdit,
    handlePickTile,
    handleCopyYaml,
    handleDownloadYaml,
    handleUpdateRosterUnitParams,
    handleSetAllSkillLevels,
    handleSetRosterUnitAssist,
    handleEquipCrimebrand,
    handleUnequipCrimebrand,
    handleTransferCrimebrand,
    handleReplaceUnitCrimebrands,
    handleReplaceUnitCrimebrandsWithTransfer,
    handleAddConvictToRoster,
    handleRemoveConvictFromRoster,
    handleReplaceConvictInRoster,
    handleUndoRosterEdit,
    handleRedoRosterEdit,
    handleResetRosterEdits,
    handleCopyRosterYaml,
    handleDownloadRosterYaml,
  };
}
