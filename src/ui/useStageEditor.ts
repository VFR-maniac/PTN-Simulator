// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { EnemyExposeEvent, GameDataset, GridPos, Stage } from '../schema/index.ts';
import {
  addEnemyExposeEvent,
  addEnemyPathPoint,
  addStageEnemy,
  addStageWave,
  applyStageTilePaint,
  clearEnemyPath,
  clearStageRestrictedTiles,
  commitStageEdit,
  createBlankStage,
  createStageEditorState,
  duplicateStageEnemy,
  finalizeStageDragEdit,
  moveStageWave,
  previewStageEdit,
  redoStageEdit,
  removeEnemyExposeEvent,
  removeEnemyPathPoint,
  removeStageEnemy,
  removeStageWave,
  resetStageEdits,
  serializeStageToYaml,
  undoStageEdit,
  updateEnemyExposeEvent,
  updateEnemyPathPoint,
  updateStageEnemy,
  updateStageMeta,
  updateStageWave,
  type CreateBlankStageOptions,
  type EnemyPathPointInput,
  type EnemyPathPointPatch,
  type EnemyUpdatePatch,
  type StageEditorState,
  type StageMetaUpdatePatch,
  type StagePaintTool,
  type StageWaveAddOptions,
  type StageWaveUpdatePatch,
} from './stage_editor.ts';
import type { InspectorTab } from './types.ts';

// App.tsx / useChartEditor.ts の肥大化を防ぐ独立ステージ編集コントローラフック。
// Draft Stage・Undo/Redo・盤面連続ペイント・敵ユニット CRUD ＆ 座標ピックアップ・
// 敵移動パス（path）CRUD ＆ 盤面クリック経由地追加・Wave 定義 CRUD・
// 白紙カスタムステージ生成＆プリセット安全切替・Stage YAML 出力を管理する。

export interface StageOptionItem {
  id: string;
  stage: Stage;
  isCustom: boolean;
  isDirty: boolean;
}

export interface UseStageEditorOptions {
  dataset: GameDataset | null;
  effectiveChartId: string;
  activeTab: InspectorTab;
}

export function useStageEditor({
  dataset,
  effectiveChartId,
  activeTab,
}: UseStageEditorOptions) {
  const chartNativeStageId = useMemo<string | null>(() => {
    if (!dataset || !effectiveChartId) return null;
    return dataset.charts[effectiveChartId]?.stage_id ?? null;
  }, [dataset, effectiveChartId]);

  const [customStages, setCustomStages] = useState<Record<string, Stage>>({});
  const [overrideStageId, setOverrideStageId] = useState<string | null>(null);
  const [stageStatesById, setStageStatesById] = useState<Record<string, StageEditorState>>({});

  const activeStageId = useMemo<string | null>(() => {
    if (overrideStageId) {
      if (dataset?.stages[overrideStageId] || customStages[overrideStageId]) {
        return overrideStageId;
      }
    }
    return chartNativeStageId;
  }, [overrideStageId, dataset, customStages, chartNativeStageId]);

  const baseStage = useMemo<Stage | null>(() => {
    if (!activeStageId) return null;
    return dataset?.stages[activeStageId] ?? customStages[activeStageId] ?? null;
  }, [activeStageId, dataset, customStages]);

  const [paintTool, setPaintTool] = useState<StagePaintTool>('none');
  const [selectedStageEnemyId, setSelectedStageEnemyId] = useState<string | null>(
    () => baseStage?.enemies[0]?.instance_id ?? null
  );
  const [isPickingEnemyPos, setIsPickingEnemyPos] = useState<boolean>(false);
  const [isPickingPathPoint, setIsPickingPathPoint] = useState<boolean>(false);
  const [stageYamlCopied, setStageYamlCopied] = useState<boolean>(false);

  const copyTimerRef = useRef<number | null>(null);
  const strokeBeforeStageRef = useRef<Stage | null>(null);
  const strokeSpawnModeRef = useRef<'add' | 'remove' | undefined>(undefined);
  const strokeLastTileKeyRef = useRef<string | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  // [ステージ] タブ以外へ切り替えたときは誤爆防止のためブラシ・座標ピックアップ・経由地追加モードを自動解除する
  useEffect(() => {
    if (activeTab !== 'stage') {
      setPaintTool('none');
      setIsPickingEnemyPos(false);
      setIsPickingPathPoint(false);
      strokeBeforeStageRef.current = null;
      strokeSpawnModeRef.current = undefined;
      strokeLastTileKeyRef.current = null;
    }
  }, [activeTab]);

  // ステージ切替・YAML 再読込時は常に最新の baseStage へ同期した編集状態を参照する
  const activeStageState = useMemo<StageEditorState | null>(() => {
    if (!baseStage) return null;
    const cached = stageStatesById[baseStage.id];
    if (cached && cached.baseStage.id === baseStage.id) {
      return cached;
    }
    return createStageEditorState(baseStage);
  }, [baseStage, stageStatesById]);

  const activeStageStateRef = useRef<StageEditorState | null>(activeStageState);
  activeStageStateRef.current = activeStageState;

  const paintToolRef = useRef<StagePaintTool>(paintTool);
  paintToolRef.current = paintTool;

  const datasetRef = useRef<GameDataset | null>(dataset);
  datasetRef.current = dataset;

  const customStagesRef = useRef<Record<string, Stage>>(customStages);
  customStagesRef.current = customStages;

  // 選択可能な全ステージ一覧（プリセット＋アップロード＋カスタム作成）
  const availableStages = useMemo<StageOptionItem[]>(() => {
    const items: StageOptionItem[] = [];
    const seen = new Set<string>();
    if (dataset) {
      for (const stage of Object.values(dataset.stages)) {
        seen.add(stage.id);
        const cached = stageStatesById[stage.id];
        items.push({
          id: stage.id,
          stage: cached ? cached.draftStage : stage,
          isCustom: false,
          isDirty: cached ? cached.isDirty : false,
        });
      }
    }
    for (const stage of Object.values(customStages)) {
      if (seen.has(stage.id)) continue;
      seen.add(stage.id);
      const cached = stageStatesById[stage.id];
      items.push({
        id: stage.id,
        stage: cached ? cached.draftStage : stage,
        isCustom: true,
        isDirty: cached ? cached.isDirty : false,
      });
    }
    return items;
  }, [dataset, customStages, stageStatesById]);

  // 選択中敵 ID が現在のステージに存在しない場合は先頭の敵へ安全フォールバック
  const effectiveSelectedEnemyId = useMemo<string | null>(() => {
    const enemies = activeStageState?.draftStage.enemies ?? [];
    if (enemies.length === 0) return null;
    if (selectedStageEnemyId && enemies.some((e) => e.instance_id === selectedStageEnemyId)) {
      return selectedStageEnemyId;
    }
    return enemies[0]?.instance_id ?? null;
  }, [activeStageState, selectedStageEnemyId]);

  const effectiveSelectedEnemyIdRef = useRef<string | null>(effectiveSelectedEnemyId);
  effectiveSelectedEnemyIdRef.current = effectiveSelectedEnemyId;

  const updateActiveStageState = useCallback(
    (updater: (cur: StageEditorState) => StageEditorState) => {
      setStageStatesById((prev) => {
        const cur = activeStageStateRef.current;
        if (!cur) return prev;
        const latest = prev[cur.baseStage.id] ?? cur;
        const next = updater(latest);
        if (next === latest && prev[cur.baseStage.id] === latest) {
          return prev;
        }
        return {
          ...prev,
          [cur.baseStage.id]: next,
        };
      });
    },
    []
  );

  const clearStageBoardModes = useCallback(() => {
    setPaintTool('none');
    setIsPickingEnemyPos(false);
    setIsPickingPathPoint(false);
    strokeBeforeStageRef.current = null;
    strokeSpawnModeRef.current = undefined;
    strokeLastTileKeyRef.current = null;
  }, []);

  const resetStageEditorForStage = useCallback(
    (
      stage: Stage | undefined,
      options: { clearCustomStages?: boolean; selectStageId?: string | null } = {}
    ) => {
      strokeBeforeStageRef.current = null;
      strokeSpawnModeRef.current = undefined;
      strokeLastTileKeyRef.current = null;
      setPaintTool('none');
      setIsPickingEnemyPos(false);
      setIsPickingPathPoint(false);
      setStageYamlCopied(false);
      if (options.clearCustomStages) {
        setCustomStages({});
        setStageStatesById(stage ? { [stage.id]: createStageEditorState(stage) } : {});
      } else if (stage) {
        setStageStatesById((prev) => ({
          ...prev,
          [stage.id]: createStageEditorState(stage),
        }));
      }
      setOverrideStageId(options.selectStageId ?? null);
      setSelectedStageEnemyId(stage?.enemies[0]?.instance_id ?? null);
    },
    []
  );

  // ---- ステージ切替 ＆ 白紙カスタムステージ新規作成 ----
  const handleSelectStage = useCallback(
    (stageId: string) => {
      clearStageBoardModes();
      setStageYamlCopied(false);
      setOverrideStageId(stageId === chartNativeStageId ? null : stageId);
      const cached = stageStatesById[stageId]?.draftStage;
      const target =
        cached ?? datasetRef.current?.stages[stageId] ?? customStagesRef.current[stageId] ?? null;
      setSelectedStageEnemyId(target?.enemies[0]?.instance_id ?? null);
    },
    [chartNativeStageId, clearStageBoardModes, stageStatesById]
  );

  const handleCreateBlankStage = useCallback(
    (options: CreateBlankStageOptions = {}) => {
      clearStageBoardModes();
      setStageYamlCopied(false);
      const existingIds = new Set<string>([
        ...Object.keys(datasetRef.current?.stages ?? {}),
        ...Object.keys(customStagesRef.current),
      ]);
      const blankStage = createBlankStage(existingIds, options);
      const initialState = createStageEditorState(blankStage);
      setCustomStages((prev) => ({
        ...prev,
        [blankStage.id]: blankStage,
      }));
      setStageStatesById((prev) => ({
        ...prev,
        [blankStage.id]: initialState,
      }));
      setOverrideStageId(blankStage.id);
      setSelectedStageEnemyId(blankStage.enemies[0]?.instance_id ?? null);
      return blankStage;
    },
    [clearStageBoardModes]
  );

  const handleUpdateStageMeta = useCallback(
    (patch: StageMetaUpdatePatch) => {
      updateActiveStageState((cur) => {
        const outcome = updateStageMeta(cur.draftStage, patch);
        return outcome.changed ? commitStageEdit(cur, outcome.stage) : cur;
      });
    },
    [updateActiveStageState]
  );

  // ---- 盤面ブラシ・座標ピック・経路ピックモード切替 ----
  const handleSelectPaintTool = useCallback((tool: StagePaintTool) => {
    setPaintTool((prev) => (prev === tool ? 'none' : tool));
    if (tool !== 'none') {
      setIsPickingEnemyPos(false);
      setIsPickingPathPoint(false);
    }
  }, []);

  const handleTogglePickEnemyPos = useCallback(() => {
    setIsPickingEnemyPos((prev) => {
      const next = !prev;
      if (next) {
        setPaintTool('none');
        setIsPickingPathPoint(false);
      }
      return next;
    });
  }, []);

  const handleTogglePickPathPoint = useCallback(() => {
    setIsPickingPathPoint((prev) => {
      const next = !prev;
      if (next) {
        setPaintTool('none');
        setIsPickingEnemyPos(false);
      }
      return next;
    });
  }, []);

  // ---- 盤面クリック＆ドラッグ連続ペイント（1ストローク = 1 Undo） ----
  const handleStageTilePaintStart = useCallback(
    (pos: GridPos) => {
      const cur = activeStageStateRef.current;
      const tool = paintToolRef.current;
      if (!cur || tool === 'none') return;
      strokeBeforeStageRef.current = cur.draftStage;
      strokeLastTileKeyRef.current = `${pos.x},${pos.y}`;
      const result = applyStageTilePaint(cur.draftStage, pos.x, pos.y, tool);
      strokeSpawnModeRef.current = result.resolvedSpawnMode;
      if (result.changed) {
        updateActiveStageState((latest) => previewStageEdit(latest, result.stage));
      }
    },
    [updateActiveStageState]
  );

  const handleStageTilePaintMove = useCallback(
    (pos: GridPos) => {
      const cur = activeStageStateRef.current;
      const tool = paintToolRef.current;
      if (!cur || tool === 'none' || !strokeBeforeStageRef.current) return;
      const key = `${pos.x},${pos.y}`;
      if (strokeLastTileKeyRef.current === key) return;
      strokeLastTileKeyRef.current = key;
      const result = applyStageTilePaint(cur.draftStage, pos.x, pos.y, tool, {
        spawnMode: strokeSpawnModeRef.current,
      });
      if (result.changed) {
        updateActiveStageState((latest) => previewStageEdit(latest, result.stage));
      }
    },
    [updateActiveStageState]
  );

  const handleStageTilePaintEnd = useCallback(() => {
    const before = strokeBeforeStageRef.current;
    strokeBeforeStageRef.current = null;
    strokeSpawnModeRef.current = undefined;
    strokeLastTileKeyRef.current = null;
    if (!before) return;
    updateActiveStageState((latest) => finalizeStageDragEdit(latest, before, latest.draftStage));
  }, [updateActiveStageState]);

  const handleClearRestrictedTiles = useCallback(() => {
    updateActiveStageState((cur) => {
      const outcome = clearStageRestrictedTiles(cur.draftStage);
      return outcome.changed ? commitStageEdit(cur, outcome.stage) : cur;
    });
  }, [updateActiveStageState]);

  // ---- 敵ユニット CRUD ＆ スペック更新 ----
  const handleAddStageEnemy = useCallback(() => {
    const cur = activeStageStateRef.current;
    if (!cur) return;
    const outcome = addStageEnemy(cur.draftStage);
    updateActiveStageState((latest) => commitStageEdit(latest, outcome.stage));
    setSelectedStageEnemyId(outcome.enemy.instance_id);
  }, [updateActiveStageState]);

  const handleDuplicateStageEnemy = useCallback(
    (enemyId: string) => {
      const cur = activeStageStateRef.current;
      if (!cur) return;
      const outcome = duplicateStageEnemy(cur.draftStage, enemyId);
      if (!outcome) return;
      updateActiveStageState((latest) => commitStageEdit(latest, outcome.stage));
      setSelectedStageEnemyId(outcome.enemy.instance_id);
    },
    [updateActiveStageState]
  );

  const handleRemoveStageEnemy = useCallback(
    (enemyId: string) => {
      const cur = activeStageStateRef.current;
      if (!cur) return;
      const outcome = removeStageEnemy(cur.draftStage, enemyId);
      if (!outcome.changed) return;
      updateActiveStageState((latest) => commitStageEdit(latest, outcome.stage));
      setIsPickingEnemyPos(false);
      setIsPickingPathPoint(false);
      setSelectedStageEnemyId((prev) =>
        prev === enemyId ? (outcome.stage.enemies[0]?.instance_id ?? null) : prev
      );
    },
    [updateActiveStageState]
  );

  const handleUpdateStageEnemy = useCallback(
    (enemyId: string, patch: EnemyUpdatePatch) => {
      updateActiveStageState((cur) => {
        const outcome = updateStageEnemy(cur.draftStage, enemyId, patch);
        return outcome.changed ? commitStageEdit(cur, outcome.stage) : cur;
      });
    },
    [updateActiveStageState]
  );

  const handlePickStageEnemyPos = useCallback(
    (pos: GridPos) => {
      const targetId = effectiveSelectedEnemyIdRef.current;
      if (targetId) {
        handleUpdateStageEnemy(targetId, { spawn: { pos } });
      }
      setIsPickingEnemyPos(false);
    },
    [handleUpdateStageEnemy]
  );

  // ---- 敵移動パス（path）CRUD ＆ 盤面クリック経由地追加 ----
  const handleAddEnemyPathPoint = useCallback(
    (enemyId: string, input: EnemyPathPointInput = {}) => {
      updateActiveStageState((cur) => {
        const outcome = addEnemyPathPoint(cur.draftStage, enemyId, input);
        return outcome.changed ? commitStageEdit(cur, outcome.stage) : cur;
      });
    },
    [updateActiveStageState]
  );

  const handlePickStagePathPoint = useCallback(
    (pos: GridPos) => {
      const targetId = effectiveSelectedEnemyIdRef.current;
      if (!targetId) {
        setIsPickingPathPoint(false);
        return;
      }
      handleAddEnemyPathPoint(targetId, { pos });
    },
    [handleAddEnemyPathPoint]
  );

  const handleUpdateEnemyPathPoint = useCallback(
    (enemyId: string, pointIndex: number, patch: EnemyPathPointPatch) => {
      updateActiveStageState((cur) => {
        const outcome = updateEnemyPathPoint(cur.draftStage, enemyId, pointIndex, patch);
        return outcome.changed ? commitStageEdit(cur, outcome.stage) : cur;
      });
    },
    [updateActiveStageState]
  );

  const handleRemoveEnemyPathPoint = useCallback(
    (enemyId: string, pointIndex: number) => {
      updateActiveStageState((cur) => {
        const outcome = removeEnemyPathPoint(cur.draftStage, enemyId, pointIndex);
        return outcome.changed ? commitStageEdit(cur, outcome.stage) : cur;
      });
    },
    [updateActiveStageState]
  );

  const handleClearEnemyPath = useCallback(
    (enemyId: string) => {
      updateActiveStageState((cur) => {
        const outcome = clearEnemyPath(cur.draftStage, enemyId);
        return outcome.changed ? commitStageEdit(cur, outcome.stage) : cur;
      });
    },
    [updateActiveStageState]
  );

  // ---- コア露出イベント CRUD ----
  const handleAddEnemyExposeEvent = useCallback(
    (enemyId: string) => {
      updateActiveStageState((cur) => {
        const outcome = addEnemyExposeEvent(cur.draftStage, enemyId);
        return outcome.changed ? commitStageEdit(cur, outcome.stage) : cur;
      });
    },
    [updateActiveStageState]
  );

  const handleUpdateEnemyExposeEvent = useCallback(
    (enemyId: string, eventIndex: number, patch: Partial<EnemyExposeEvent>) => {
      updateActiveStageState((cur) => {
        const outcome = updateEnemyExposeEvent(cur.draftStage, enemyId, eventIndex, patch);
        return outcome.changed ? commitStageEdit(cur, outcome.stage) : cur;
      });
    },
    [updateActiveStageState]
  );

  const handleRemoveEnemyExposeEvent = useCallback(
    (enemyId: string, eventIndex: number) => {
      updateActiveStageState((cur) => {
        const outcome = removeEnemyExposeEvent(cur.draftStage, enemyId, eventIndex);
        return outcome.changed ? commitStageEdit(cur, outcome.stage) : cur;
      });
    },
    [updateActiveStageState]
  );

  // ---- Wave 定義 ＆ トリガー CRUD ----
  const handleAddStageWave = useCallback(
    (options: StageWaveAddOptions = {}) => {
      updateActiveStageState((cur) => {
        const outcome = addStageWave(cur.draftStage, options);
        return commitStageEdit(cur, outcome.stage);
      });
    },
    [updateActiveStageState]
  );

  const handleUpdateStageWave = useCallback(
    (waveId: string, patch: StageWaveUpdatePatch) => {
      updateActiveStageState((cur) => {
        const outcome = updateStageWave(cur.draftStage, waveId, patch);
        return outcome.changed ? commitStageEdit(cur, outcome.stage) : cur;
      });
    },
    [updateActiveStageState]
  );

  const handleMoveStageWave = useCallback(
    (waveId: string, direction: 'up' | 'down') => {
      updateActiveStageState((cur) => {
        const outcome = moveStageWave(cur.draftStage, waveId, direction);
        return outcome.changed ? commitStageEdit(cur, outcome.stage) : cur;
      });
    },
    [updateActiveStageState]
  );

  const handleRemoveStageWave = useCallback(
    (waveId: string) => {
      updateActiveStageState((cur) => {
        const outcome = removeStageWave(cur.draftStage, waveId);
        return outcome.changed ? commitStageEdit(cur, outcome.stage) : cur;
      });
    },
    [updateActiveStageState]
  );

  // ---- Undo / Redo / Reset ----
  const handleUndoStageEdit = useCallback(() => {
    setIsPickingEnemyPos(false);
    setIsPickingPathPoint(false);
    updateActiveStageState((cur) => undoStageEdit(cur));
  }, [updateActiveStageState]);

  const handleRedoStageEdit = useCallback(() => {
    setIsPickingEnemyPos(false);
    setIsPickingPathPoint(false);
    updateActiveStageState((cur) => redoStageEdit(cur));
  }, [updateActiveStageState]);

  const handleResetStageEdits = useCallback(() => {
    clearStageBoardModes();
    updateActiveStageState((cur) => resetStageEdits(cur));
  }, [clearStageBoardModes, updateActiveStageState]);

  // ---- Stage YAML コピー＆ファイル保存（ObjectURL は即時解放） ----
  const handleCopyStageYaml = useCallback(() => {
    const cur = activeStageStateRef.current;
    if (!cur) return;
    const yamlText = serializeStageToYaml(cur.draftStage);
    const markCopied = () => {
      setStageYamlCopied(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        setStageYamlCopied(false);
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

  const handleDownloadStageYaml = useCallback(() => {
    const cur = activeStageStateRef.current;
    if (!cur) return;
    const yamlText = serializeStageToYaml(cur.draftStage);
    const blob = new Blob([yamlText], { type: 'text/yaml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    try {
      const a = document.createElement('a');
      a.href = url;
      a.download = `${cur.draftStage.id || 'stage'}.yaml`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    } finally {
      URL.revokeObjectURL(url);
    }
  }, []);

  const isActiveStageCustom = Boolean(activeStageId && customStages[activeStageId]);

  return {
    activeStageState,
    activeStageStateRef,
    customStages,
    availableStages,
    isActiveStageCustom,
    paintTool,
    setPaintTool,
    handleSelectPaintTool,
    selectedStageEnemyId: effectiveSelectedEnemyId,
    setSelectedStageEnemyId,
    isPickingEnemyPos,
    setIsPickingEnemyPos,
    handleTogglePickEnemyPos,
    isPickingPathPoint,
    setIsPickingPathPoint,
    handleTogglePickPathPoint,
    stageYamlCopied,
    clearStageBoardModes,
    resetStageEditorForStage,
    handleSelectStage,
    handleCreateBlankStage,
    handleUpdateStageMeta,
    handleStageTilePaintStart,
    handleStageTilePaintMove,
    handleStageTilePaintEnd,
    handleClearRestrictedTiles,
    handleAddStageEnemy,
    handleDuplicateStageEnemy,
    handleRemoveStageEnemy,
    handleUpdateStageEnemy,
    handlePickStageEnemyPos,
    handleAddEnemyPathPoint,
    handlePickStagePathPoint,
    handleUpdateEnemyPathPoint,
    handleRemoveEnemyPathPoint,
    handleClearEnemyPath,
    handleAddEnemyExposeEvent,
    handleUpdateEnemyExposeEvent,
    handleRemoveEnemyExposeEvent,
    handleAddStageWave,
    handleUpdateStageWave,
    handleMoveStageWave,
    handleRemoveStageWave,
    handleUndoStageEdit,
    handleRedoStageEdit,
    handleResetStageEdits,
    handleCopyStageYaml,
    handleDownloadStageYaml,
  };
}
