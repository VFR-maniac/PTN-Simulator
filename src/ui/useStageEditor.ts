// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { EnemyExposeEvent, GameDataset, GridPos, Stage } from '../schema/index.ts';
import {
  addEnemyExposeEvent,
  addStageEnemy,
  applyStageTilePaint,
  clearStageRestrictedTiles,
  commitStageEdit,
  createStageEditorState,
  duplicateStageEnemy,
  finalizeStageDragEdit,
  previewStageEdit,
  redoStageEdit,
  removeEnemyExposeEvent,
  removeStageEnemy,
  resetStageEdits,
  serializeStageToYaml,
  undoStageEdit,
  updateEnemyExposeEvent,
  updateStageEnemy,
  type EnemyUpdatePatch,
  type StageEditorState,
  type StagePaintTool,
} from './stage_editor.ts';
import type { InspectorTab } from './types.ts';

// App.tsx / useChartEditor.ts の肥大化を防ぐ独立ステージ編集コントローラフック。
// Draft Stage・Undo/Redo・盤面連続ペイント・敵ユニット CRUD ＆ 座標ピックアップ・Stage YAML 出力を管理する。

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
  const baseStage = useMemo<Stage | null>(() => {
    if (!dataset || !effectiveChartId) return null;
    const chart = dataset.charts[effectiveChartId];
    if (!chart) return null;
    return dataset.stages[chart.stage_id] ?? null;
  }, [dataset, effectiveChartId]);

  const [stageEditorState, setStageEditorState] = useState<StageEditorState | null>(() =>
    baseStage ? createStageEditorState(baseStage) : null
  );
  const [paintTool, setPaintTool] = useState<StagePaintTool>('none');
  const [selectedStageEnemyId, setSelectedStageEnemyId] = useState<string | null>(
    () => baseStage?.enemies[0]?.instance_id ?? null
  );
  const [isPickingEnemyPos, setIsPickingEnemyPos] = useState<boolean>(false);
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

  // [ステージ] タブ以外へ切り替えたときは誤爆防止のためブラシ＆敵座標ピックアップを自動解除する
  useEffect(() => {
    if (activeTab !== 'stage') {
      setPaintTool('none');
      setIsPickingEnemyPos(false);
      strokeBeforeStageRef.current = null;
      strokeSpawnModeRef.current = undefined;
      strokeLastTileKeyRef.current = null;
    }
  }, [activeTab]);

  // ステージ切替・YAML 再読込時は常に最新の baseStage へ同期した編集状態を参照する
  const activeStageState = useMemo<StageEditorState | null>(() => {
    if (!baseStage) return null;
    if (stageEditorState && stageEditorState.baseStage.id === baseStage.id) {
      return stageEditorState;
    }
    return createStageEditorState(baseStage);
  }, [baseStage, stageEditorState]);

  const activeStageStateRef = useRef<StageEditorState | null>(activeStageState);
  activeStageStateRef.current = activeStageState;

  const paintToolRef = useRef<StagePaintTool>(paintTool);
  paintToolRef.current = paintTool;

  // 選択中敵 ID が現在のステージに存在しない場合は先頭の敵へ安全フォールバック
  const effectiveSelectedEnemyId = useMemo<string | null>(() => {
    const enemies = activeStageState?.draftStage.enemies ?? [];
    if (enemies.length === 0) return null;
    if (selectedStageEnemyId && enemies.some((e) => e.instance_id === selectedStageEnemyId)) {
      return selectedStageEnemyId;
    }
    return enemies[0]?.instance_id ?? null;
  }, [activeStageState, selectedStageEnemyId]);

  const clearStageBoardModes = useCallback(() => {
    setPaintTool('none');
    setIsPickingEnemyPos(false);
    strokeBeforeStageRef.current = null;
    strokeSpawnModeRef.current = undefined;
    strokeLastTileKeyRef.current = null;
  }, []);

  const resetStageEditorForStage = useCallback((stage: Stage | undefined) => {
    strokeBeforeStageRef.current = null;
    strokeSpawnModeRef.current = undefined;
    strokeLastTileKeyRef.current = null;
    setPaintTool('none');
    setIsPickingEnemyPos(false);
    setStageYamlCopied(false);
    setStageEditorState(stage ? createStageEditorState(stage) : null);
    setSelectedStageEnemyId(stage?.enemies[0]?.instance_id ?? null);
  }, []);

  const handleSelectPaintTool = useCallback((tool: StagePaintTool) => {
    setPaintTool((prev) => (prev === tool ? 'none' : tool));
    if (tool !== 'none') {
      setIsPickingEnemyPos(false);
    }
  }, []);

  const handleTogglePickEnemyPos = useCallback(() => {
    setIsPickingEnemyPos((prev) => {
      const next = !prev;
      if (next) {
        setPaintTool('none');
      }
      return next;
    });
  }, []);

  // ---- 盤面クリック＆ドラッグ連続ペイント（1ストローク = 1 Undo） ----
  const handleStageTilePaintStart = useCallback((pos: GridPos) => {
    const cur = activeStageStateRef.current;
    const tool = paintToolRef.current;
    if (!cur || tool === 'none') return;
    strokeBeforeStageRef.current = cur.draftStage;
    strokeLastTileKeyRef.current = `${pos.x},${pos.y}`;
    const result = applyStageTilePaint(cur.draftStage, pos.x, pos.y, tool);
    strokeSpawnModeRef.current = result.resolvedSpawnMode;
    if (result.changed) {
      setStageEditorState(previewStageEdit(cur, result.stage));
    }
  }, []);

  const handleStageTilePaintMove = useCallback((pos: GridPos) => {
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
      setStageEditorState(previewStageEdit(cur, result.stage));
    }
  }, []);

  const handleStageTilePaintEnd = useCallback(() => {
    const before = strokeBeforeStageRef.current;
    strokeBeforeStageRef.current = null;
    strokeSpawnModeRef.current = undefined;
    strokeLastTileKeyRef.current = null;
    if (!before) return;
    setStageEditorState((prev) => {
      const cur = prev ?? activeStageStateRef.current;
      if (!cur) return cur;
      return finalizeStageDragEdit(cur, before, cur.draftStage);
    });
  }, []);

  const handleClearRestrictedTiles = useCallback(() => {
    setStageEditorState((prev) => {
      const cur = prev ?? activeStageStateRef.current;
      if (!cur) return cur;
      const outcome = clearStageRestrictedTiles(cur.draftStage);
      return outcome.changed ? commitStageEdit(cur, outcome.stage) : cur;
    });
  }, []);

  // ---- 敵ユニット CRUD ＆ スペック更新 ----
  const handleAddStageEnemy = useCallback(() => {
    const cur = activeStageStateRef.current;
    if (!cur) return;
    const outcome = addStageEnemy(cur.draftStage);
    setStageEditorState(commitStageEdit(cur, outcome.stage));
    setSelectedStageEnemyId(outcome.enemy.instance_id);
  }, []);

  const handleDuplicateStageEnemy = useCallback((enemyId: string) => {
    const cur = activeStageStateRef.current;
    if (!cur) return;
    const outcome = duplicateStageEnemy(cur.draftStage, enemyId);
    if (!outcome) return;
    setStageEditorState(commitStageEdit(cur, outcome.stage));
    setSelectedStageEnemyId(outcome.enemy.instance_id);
  }, []);

  const handleRemoveStageEnemy = useCallback((enemyId: string) => {
    const cur = activeStageStateRef.current;
    if (!cur) return;
    const outcome = removeStageEnemy(cur.draftStage, enemyId);
    if (!outcome.changed) return;
    setStageEditorState(commitStageEdit(cur, outcome.stage));
    setIsPickingEnemyPos(false);
    setSelectedStageEnemyId((prev) =>
      prev === enemyId ? (outcome.stage.enemies[0]?.instance_id ?? null) : prev
    );
  }, []);

  const handleUpdateStageEnemy = useCallback((enemyId: string, patch: EnemyUpdatePatch) => {
    setStageEditorState((prev) => {
      const cur = prev ?? activeStageStateRef.current;
      if (!cur) return cur;
      const outcome = updateStageEnemy(cur.draftStage, enemyId, patch);
      return outcome.changed ? commitStageEdit(cur, outcome.stage) : cur;
    });
  }, []);

  const handlePickStageEnemyPos = useCallback(
    (pos: GridPos) => {
      const targetId = effectiveSelectedEnemyId;
      if (targetId) {
        handleUpdateStageEnemy(targetId, { spawn: { pos } });
      }
      setIsPickingEnemyPos(false);
    },
    [effectiveSelectedEnemyId, handleUpdateStageEnemy]
  );

  const handleAddEnemyExposeEvent = useCallback((enemyId: string) => {
    setStageEditorState((prev) => {
      const cur = prev ?? activeStageStateRef.current;
      if (!cur) return cur;
      const outcome = addEnemyExposeEvent(cur.draftStage, enemyId);
      return outcome.changed ? commitStageEdit(cur, outcome.stage) : cur;
    });
  }, []);

  const handleUpdateEnemyExposeEvent = useCallback(
    (enemyId: string, eventIndex: number, patch: Partial<EnemyExposeEvent>) => {
      setStageEditorState((prev) => {
        const cur = prev ?? activeStageStateRef.current;
        if (!cur) return cur;
        const outcome = updateEnemyExposeEvent(cur.draftStage, enemyId, eventIndex, patch);
        return outcome.changed ? commitStageEdit(cur, outcome.stage) : cur;
      });
    },
    []
  );

  const handleRemoveEnemyExposeEvent = useCallback((enemyId: string, eventIndex: number) => {
    setStageEditorState((prev) => {
      const cur = prev ?? activeStageStateRef.current;
      if (!cur) return cur;
      const outcome = removeEnemyExposeEvent(cur.draftStage, enemyId, eventIndex);
      return outcome.changed ? commitStageEdit(cur, outcome.stage) : cur;
    });
  }, []);

  // ---- Undo / Redo / Reset ----
  const handleUndoStageEdit = useCallback(() => {
    setIsPickingEnemyPos(false);
    setStageEditorState((prev) => {
      const cur = prev ?? activeStageStateRef.current;
      return cur ? undoStageEdit(cur) : cur;
    });
  }, []);

  const handleRedoStageEdit = useCallback(() => {
    setIsPickingEnemyPos(false);
    setStageEditorState((prev) => {
      const cur = prev ?? activeStageStateRef.current;
      return cur ? redoStageEdit(cur) : cur;
    });
  }, []);

  const handleResetStageEdits = useCallback(() => {
    clearStageBoardModes();
    setStageEditorState((prev) => {
      const cur = prev ?? activeStageStateRef.current;
      return cur ? resetStageEdits(cur) : cur;
    });
  }, [clearStageBoardModes]);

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

  return {
    activeStageState,
    activeStageStateRef,
    paintTool,
    setPaintTool,
    handleSelectPaintTool,
    selectedStageEnemyId: effectiveSelectedEnemyId,
    setSelectedStageEnemyId,
    isPickingEnemyPos,
    setIsPickingEnemyPos,
    handleTogglePickEnemyPos,
    stageYamlCopied,
    clearStageBoardModes,
    resetStageEditorForStage,
    handleStageTilePaintStart,
    handleStageTilePaintMove,
    handleStageTilePaintEnd,
    handleClearRestrictedTiles,
    handleAddStageEnemy,
    handleDuplicateStageEnemy,
    handleRemoveStageEnemy,
    handleUpdateStageEnemy,
    handlePickStageEnemyPos,
    handleAddEnemyExposeEvent,
    handleUpdateEnemyExposeEvent,
    handleRemoveEnemyExposeEvent,
    handleUndoStageEdit,
    handleRedoStageEdit,
    handleResetStageEdits,
    handleCopyStageYaml,
    handleDownloadStageYaml,
  };
}
