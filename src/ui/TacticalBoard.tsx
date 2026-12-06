// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  formatCommandActorLabel,
  formatRemainingTime,
  getCurrentWaveAt,
  isActionLockedByReforge,
  isAreaSpecSelfAnchored,
  isMoveTargetAllowedByRestriction,
  resolveAreaTiles,
  resolveSnapshotUnitAttackRangeTiles,
  resolveStageMoveAllowedTiles,
  resolveWaveDisplayName,
  type BattleSnapshot,
  type DamageSummaryAtTime,
  type ResourceFrameSnapshot,
  type SimulationTimeline,
  type TimelineEvent,
} from '../engine/index.ts';
import { resolveMarkLabel } from '../i18n/index.ts';
import { useLocale } from '../i18n/LocaleContext.tsx';
import type {
  DamageBreakdown,
  EnemyInstance,
  GridPos,
} from '../schema/index.ts';
import { BoardActionDock } from './BoardActionDock.tsx';
import {
  MobileEntityCard,
  type MobileEntityKind,
} from './MobileEntityCard.tsx';
import {
  MOBILE_CHIEF_HUD_SCALE,
  type ViewportLayoutMode,
} from './viewport_layout.ts';
import {
  computeChiefPotestasHudLayout,
  resolveBoardAllySummonTokens,
  resolveBoardFocusRangeOverlay,
  resolveChiefPotestasDockTarget,
  resolveChiefPotestasHudModel,
  resolveStageMoveHudModel,
  type BoardAllySummonToken,
  type BoardFocusRangeOverlay,
} from './board_hud.ts';
import {
  canMoveUnitToTile,
  inspectActionTargeting,
  resolveBoardOccupantAtTile,
  resolveMovableSummonAtTile,
} from './chart_editor.ts';
import type { StagePaintTool } from './stage_editor.ts';
import {
  resolveBoardTappedCardData,
  TacticalBoardEntities,
} from './TacticalBoardEntities.tsx';
import {
  TacticalBoardDragGhost,
  TacticalBoardHudOverlays,
} from './TacticalBoardHudOverlays.tsx';
import { TacticalBoardInteractionLayers } from './TacticalBoardInteractionLayers.tsx';
import {
  boardEnemyCenter as enemyCenter,
  boardTileCenter as tileCenter,
  parseBoardGridSize as parseSize,
  TacticalBoardBaseLayers,
  TacticalBoardEffectLayers,
  type BoardActiveUnitDragState as ActiveUnitDragState,
  type BoardActionArrow,
  type BoardEnemyLayout,
  type BoardSupplyLine,
} from './TacticalBoardOverlays.tsx';
import { useTooltip } from './TooltipLayer.tsx';
import type {
  BoardPopupInput,
  BoardRect,
  BoardSkillDragState,
  BoardTargetingState,
  CommandCausalIndex,
  DamageDisplayMode,
  HighlightedActionPreview,
  SkillPaletteMode,
  TooltipContent,
  UiScale,
} from './types.ts';
import {
  BOARD_CELL_SIZE,
  BOARD_PAD_BOTTOM,
  BOARD_PAD_TOP,
  BOARD_PAD_X,
  computeBoardUnitPopupPosition,
  formatEstimatedDamage,
  formatWaveAdvanceReason,
  formatWaveCumulativeLossLabel,
  formatWaveLossLabel,
  getBoardActorActivitiesAt,
  getTendencyColor,
  getWaveAdvanceReasonIcon,
  layoutBoardPopups,
  resolveActionLabel,
  resolveActorName,
  summarizeStageTileAttributes,
} from './view_helpers.ts';

export interface TacticalBoardProps {
  sim: SimulationTimeline;
  snapshot: BattleSnapshot;
  resourceSnapshot?: ResourceFrameSnapshot | null;
  damageSummary: DamageSummaryAtTime;
  causalIndex: CommandCausalIndex;
  selectedEnemyId: string | null;
  selectedAllyId: string | null;
  selectedAllySummonId?: string | null;
  hoveredSourceUnitId: string | null;
  hoveredCommandId: string | null;
  activeBreakdown: DamageBreakdown | null;
  onSelectEnemy: (enemyId: string) => void;
  onSelectAlly: (allyId: string) => void;
  onSelectAllySummon?: (summonInstanceId: string) => void;
  onClearSelection: () => void;
  onHoverSource: (unitId: string | null) => void;
  onHoverCommand: (commandId: string | null) => void;
  // GUI 編集用: 盤面クリックによる座標 (x, y) ピックアップモード
  isPickingTile?: boolean;
  pickingIsAllyMove?: boolean;
  pickingMoveAnchorPos?: GridPos | null;
  pickingTargetLabel?: string;
  pickedPos?: GridPos | null;
  onPickTile?: (pos: GridPos) => void;
  onCancelPickTile?: () => void;
  // GUI ダイレクト編集用: キャラアクティブ化・D&D移動・ポップアップ/ドック切替・丸型局長権能・オートホールド
  isEditMode?: boolean;
  skillPaletteMode?: SkillPaletteMode;
  uiScale?: UiScale;
  isAutoHoldPaused?: boolean;
  activeEditorActorId?: string | null;
  onToggleActiveEditorActor?: (actorId: string) => void;
  onDeactivateEditorActor?: () => void;
  activePotestasId?: string;
  targetingAction?: BoardTargetingState | null;
  onToggleClickTargeting?: (actorId: string, actionId: string) => void;
  onExecuteTargetingAtTile?: (pos: GridPos) => void;
  onCancelTargeting?: () => void;
  onMoveUnitOnBoard?: (unitId: string, toPos: GridPos) => void;
  onMoveAllySummonOnBoard?: (
    ownerUnitId: string,
    summonId: string,
    fromPos: GridPos,
    toPos: GridPos
  ) => void;
  onCastSkillOnBoard?: (actorId: string, actionId: string, targetPos?: GridPos) => void;
  onBeginLiveHold?: () => void;
  onEndLiveHold?: () => void;
  // かんたんリプレイ（左インスペクタ）ホバー／タップ連動ハイライトプレビュー
  highlightedActionPreview?: HighlightedActionPreview | null;
  damageDisplayMode?: DamageDisplayMode;
  // [ステージ] タブ連動: 盤面タイルペイント ＆ 敵ユニット座標・移動経路ピックアップ
  stagePaintTool?: StagePaintTool;
  onStageTilePaintStart?: (pos: GridPos) => void;
  onStageTilePaintMove?: (pos: GridPos) => void;
  onStageTilePaintEnd?: () => void;
  onExitStagePaint?: () => void;
  isPickingStageEnemyPos?: boolean;
  pickingStageEnemy?: EnemyInstance | null;
  onPickStageEnemyPos?: (pos: GridPos) => void;
  onCancelPickStageEnemyPos?: () => void;
  stagePreviewEnemy?: EnemyInstance | null;
  isPickingStagePathPoint?: boolean;
  onPickStagePathPoint?: (pos: GridPos) => void;
  onCancelPickStagePathPoint?: () => void;
  viewportMode?: ViewportLayoutMode;
}

const UNIT_DRAG_THRESHOLD_PX = 3;
const SKILL_DRAG_THRESHOLD_PX = 3;
const CLICK_SUPPRESS_WINDOW_MS = 80;

interface BoardCanvasMetrics {
  wrapW: number;
  wrapH: number;
  offsetX: number;
  offsetY: number;
  scale: number;
}

const CELL_SIZE = BOARD_CELL_SIZE;
const PAD_X = BOARD_PAD_X;
const PAD_TOP = BOARD_PAD_TOP;
const PAD_BOTTOM = BOARD_PAD_BOTTOM;

export function TacticalBoard({
  sim,
  snapshot,
  resourceSnapshot = null,
  damageSummary,
  causalIndex,
  selectedEnemyId,
  selectedAllyId,
  selectedAllySummonId = null,
  hoveredSourceUnitId,
  hoveredCommandId,
  activeBreakdown,
  onSelectEnemy,
  onSelectAlly,
  onSelectAllySummon,
  onClearSelection,
  onHoverSource,
  onHoverCommand,
  isPickingTile = false,
  pickingIsAllyMove = false,
  pickingMoveAnchorPos = null,
  pickingTargetLabel,
  pickedPos = null,
  onPickTile,
  onCancelPickTile,
  isEditMode = false,
  skillPaletteMode = 'popup',
  uiScale = 1.0,
  isAutoHoldPaused = false,
  activeEditorActorId = null,
  onToggleActiveEditorActor,
  onDeactivateEditorActor,
  activePotestasId = '',
  targetingAction = null,
  onToggleClickTargeting,
  onExecuteTargetingAtTile,
  onCancelTargeting,
  onMoveUnitOnBoard,
  onMoveAllySummonOnBoard,
  onCastSkillOnBoard,
  onBeginLiveHold,
  onEndLiveHold,
  highlightedActionPreview = null,
  damageDisplayMode = 'multiplier',
  stagePaintTool = 'none',
  onStageTilePaintStart,
  onStageTilePaintMove,
  onStageTilePaintEnd,
  onExitStagePaint,
  isPickingStageEnemyPos = false,
  pickingStageEnemy = null,
  onPickStageEnemyPos,
  onCancelPickStageEnemyPos,
  stagePreviewEnemy = null,
  isPickingStagePathPoint = false,
  onPickStagePathPoint,
  onCancelPickStagePathPoint,
  viewportMode = 'desktop',
}: TacticalBoardProps) {
  const { locale, t, resolveText } = useLocale();
  const tooltip = useTooltip();
  const isMobileViewport = viewportMode !== 'desktop';
  const chiefHudScale = isMobileViewport ? MOBILE_CHIEF_HUD_SCALE : 1.0;
  const [tappedEntity, setTappedEntity] = useState<{ kind: MobileEntityKind; id: string } | null>(
    null
  );
  const [hoveredAllySummonId, setHoveredAllySummonId] = useState<string | null>(null);
  const [localSelectedSummonId, setLocalSelectedSummonId] = useState<string | null>(null);
  const effectiveSelectedSummonId = onSelectAllySummon
    ? selectedAllySummonId
    : localSelectedSummonId;
  const handleSelectAllySummon = useCallback(
    (summonInstanceId: string) => {
      if (onSelectAllySummon) {
        onSelectAllySummon(summonInstanceId);
      } else {
        setLocalSelectedSummonId((prev) => (prev === summonInstanceId ? null : summonInstanceId));
      }
    },
    [onSelectAllySummon]
  );
  const lastPointerTypeRef = useRef<string>('mouse');
  const shouldUseTapCard = () => isMobileViewport || lastPointerTypeRef.current === 'touch';
  const handleBoardClearSelection = useCallback(() => {
    setTappedEntity(null);
    setLocalSelectedSummonId(null);
    onClearSelection();
  }, [onClearSelection]);
  const boardWrapRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const popupRef = useRef<HTMLDivElement | null>(null);
  const unitDragCleanupRef = useRef<(() => void) | null>(null);
  const skillDragCleanupRef = useRef<(() => void) | null>(null);
  const stagePaintCleanupRef = useRef<(() => void) | null>(null);
  const suppressAllyClickUntilRef = useRef<number>(0);
  const suppressActionClickUntilRef = useRef<number>(0);

  const [hoveredPickTile, setHoveredPickTile] = useState<GridPos | null>(null);
  const [hoveredTargetTile, setHoveredTargetTile] = useState<GridPos | null>(null);
  const [hoveredStageTile, setHoveredStageTile] = useState<GridPos | null>(null);
  const [unitDrag, setUnitDrag] = useState<ActiveUnitDragState | null>(null);
  const [skillDrag, setSkillDrag] = useState<BoardSkillDragState | null>(null);
  const [boardMetrics, setBoardMetrics] = useState<BoardCanvasMetrics | null>(null);
  const [popupSize, setPopupSize] = useState<{ width: number; height: number } | null>(null);

  useEffect(() => {
    return () => {
      unitDragCleanupRef.current?.();
      unitDragCleanupRef.current = null;
      skillDragCleanupRef.current?.();
      skillDragCleanupRef.current = null;
      stagePaintCleanupRef.current?.();
      stagePaintCleanupRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!targetingAction) {
      setHoveredTargetTile(null);
    }
  }, [targetingAction]);

  useEffect(() => {
    if (stagePaintTool === 'none' && !isPickingStageEnemyPos && !isPickingStagePathPoint) {
      setHoveredStageTile(null);
      stagePaintCleanupRef.current?.();
      stagePaintCleanupRef.current = null;
    }
  }, [stagePaintTool, isPickingStageEnemyPos, isPickingStagePathPoint]);

  const formatMarkShort = (tag: string): string =>
    resolveMarkLabel(tag, locale, sim.dataset.rules.mark_labels);
  const { cols, rows, chief_pos } = sim.stage.grid;
  const tileAttrSummary = summarizeStageTileAttributes(sim.stage);
  const svgW = PAD_X * 2 + cols * CELL_SIZE;
  const svgH = PAD_TOP + rows * CELL_SIZE + PAD_BOTTOM;

  // 盤面ラッパーと SVG 実描画領域の座標・倍率を追跡（ポップアップの正確配置＆リサイズ追従）
  const measureBoardMetrics = useCallback(() => {
    const wrap = boardWrapRef.current;
    const svg = svgRef.current;
    if (!wrap || !svg) return;
    const wrapRect = wrap.getBoundingClientRect();
    const svgRect = svg.getBoundingClientRect();
    if (wrapRect.width <= 0 || wrapRect.height <= 0 || svgRect.width <= 0 || svgRect.height <= 0) {
      return;
    }
    const scale = Math.min(svgRect.width / svgW, svgRect.height / svgH);
    const renderedW = svgW * scale;
    const renderedH = svgH * scale;
    const offsetX = svgRect.left - wrapRect.left + (svgRect.width - renderedW) / 2;
    const offsetY = svgRect.top - wrapRect.top + (svgRect.height - renderedH) / 2;
    setBoardMetrics((prev) => {
      if (
        prev &&
        Math.abs(prev.wrapW - wrapRect.width) < 0.5 &&
        Math.abs(prev.wrapH - wrapRect.height) < 0.5 &&
        Math.abs(prev.offsetX - offsetX) < 0.5 &&
        Math.abs(prev.offsetY - offsetY) < 0.5 &&
        Math.abs(prev.scale - scale) < 1e-4
      ) {
        return prev;
      }
      return {
        wrapW: wrapRect.width,
        wrapH: wrapRect.height,
        offsetX,
        offsetY,
        scale,
      };
    });
  }, [svgW, svgH]);

  useEffect(() => {
    measureBoardMetrics();
    const wrap = boardWrapRef.current;
    const svg = svgRef.current;
    if (typeof ResizeObserver === 'function' && wrap && svg) {
      const observer = new ResizeObserver(() => {
        measureBoardMetrics();
      });
      observer.observe(wrap);
      observer.observe(svg);
      return () => {
        observer.disconnect();
      };
    }
    window.addEventListener('resize', measureBoardMetrics);
    return () => {
      window.removeEventListener('resize', measureBoardMetrics);
    };
  }, [measureBoardMetrics, isEditMode, skillPaletteMode, uiScale, viewportMode]);

  // クライアント座標 (clientX, clientY) を SVG viewBox 逆変換で盤面タイル (x, y) へ正確マッピングする
  const resolveTileAtClientPoint = useCallback(
    (clientX: number, clientY: number): GridPos | null => {
      const svg = svgRef.current;
      if (!svg) return null;

      let svgX: number;
      let svgY: number;

      const ctm = typeof svg.getScreenCTM === 'function' ? svg.getScreenCTM() : null;
      if (ctm && ctm.a !== 0 && ctm.d !== 0) {
        const pt = svg.createSVGPoint();
        pt.x = clientX;
        pt.y = clientY;
        const transformed = pt.matrixTransform(ctm.inverse());
        svgX = transformed.x;
        svgY = transformed.y;
      } else {
        const rect = svg.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return null;
        const scale = Math.min(rect.width / svgW, rect.height / svgH);
        const renderedW = svgW * scale;
        const renderedH = svgH * scale;
        const offsetX = rect.left + (rect.width - renderedW) / 2;
        const offsetY = rect.top + (rect.height - renderedH) / 2;
        svgX = (clientX - offsetX) / scale;
        svgY = (clientY - offsetY) / scale;
      }

      const tx = Math.floor((svgX - PAD_X) / CELL_SIZE);
      const ty = Math.floor((svgY - PAD_TOP) / CELL_SIZE);
      if (tx < 0 || tx >= cols || ty < 0 || ty >= rows) {
        return null;
      }
      return { x: tx, y: ty };
    },
    [cols, rows, svgW, svgH]
  );

  const isStageBoardModeActive =
    stagePaintTool !== 'none' || isPickingStageEnemyPos || isPickingStagePathPoint;

  // [ステージ] タブの盤面タイル連続ペイント（クリック＆ドラッグで 1 ストローク = 1 Undo）
  const handleStagePaintPointerDown = useCallback(
    (e: React.PointerEvent<SVGGElement>, pos: GridPos) => {
      if (stagePaintTool === 'none' || e.button !== 0) {
        return;
      }
      e.stopPropagation();
      e.preventDefault();
      stagePaintCleanupRef.current?.();
      onStageTilePaintStart?.(pos);

      const cleanup = () => {
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', onPointerUp);
        window.removeEventListener('pointercancel', onPointerUp);
        stagePaintCleanupRef.current = null;
      };

      const onPointerMove = (ev: PointerEvent) => {
        const nextTile = resolveTileAtClientPoint(ev.clientX, ev.clientY);
        setHoveredStageTile(nextTile);
        if (nextTile) {
          onStageTilePaintMove?.(nextTile);
        }
      };

      const onPointerUp = () => {
        cleanup();
        onStageTilePaintEnd?.();
      };

      window.addEventListener('pointermove', onPointerMove);
      window.addEventListener('pointerup', onPointerUp);
      window.addEventListener('pointercancel', onPointerUp);
      stagePaintCleanupRef.current = cleanup;
    },
    [
      stagePaintTool,
      onStageTilePaintStart,
      onStageTilePaintMove,
      onStageTilePaintEnd,
      resolveTileAtClientPoint,
    ]
  );

  // 編集モード時の味方コマ直接ドラッグ＆ドロップ（3px 未満はタップ＝アクティブ切替／再タップ解除）
  const handleAllyPointerDown = (
    e: React.PointerEvent<SVGGElement>,
    unitId: string,
    fromPos: GridPos
  ) => {
    if (
      !isEditMode ||
      isPickingTile ||
      targetingAction !== null ||
      isStageBoardModeActive ||
      e.button !== 0
    ) {
      return;
    }
    e.stopPropagation();
    unitDragCleanupRef.current?.();

    const startX = e.clientX;
    const startY = e.clientY;
    let hasDragged = false;
    let latestTile: GridPos | null = fromPos;

    const cleanup = () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKeyDown);
      unitDragCleanupRef.current = null;
    };

    const onPointerMove = (ev: PointerEvent) => {
      const dist = Math.hypot(ev.clientX - startX, ev.clientY - startY);
      if (!hasDragged) {
        if (dist < UNIT_DRAG_THRESHOLD_PX) {
          return;
        }
        hasDragged = true;
        onBeginLiveHold?.();
      }
      latestTile = resolveTileAtClientPoint(ev.clientX, ev.clientY);
      setUnitDrag({
        unitId,
        fromPos,
        hoveredTile: latestTile,
      });
    };

    const onPointerUp = (ev: PointerEvent) => {
      cleanup();
      if (!hasDragged) {
        return;
      }
      suppressAllyClickUntilRef.current = performance.now() + CLICK_SUPPRESS_WINDOW_MS;
      const dropTile = resolveTileAtClientPoint(ev.clientX, ev.clientY);
      setUnitDrag(null);
      if (
        dropTile &&
        canMoveUnitToTile(sim.stage, dropTile) &&
        (dropTile.x !== fromPos.x || dropTile.y !== fromPos.y)
      ) {
        onMoveUnitOnBoard?.(unitId, dropTile);
      }
      onEndLiveHold?.();
    };

    const onCancel = () => {
      cleanup();
      if (hasDragged) {
        suppressAllyClickUntilRef.current = performance.now() + CLICK_SUPPRESS_WINDOW_MS;
        setUnitDrag(null);
        onEndLiveHold?.();
      }
    };

    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && hasDragged) {
        ev.preventDefault();
        onCancel();
      }
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKeyDown);
    unitDragCleanupRef.current = cleanup;
  };

  // 編集モード時の移動可能味方召喚物トークン（movable: true、例: ガオ【七星】）直接 D&D 移動
  const handleAllySummonPointerDown = (
    e: React.PointerEvent<SVGGElement>,
    token: BoardAllySummonToken
  ) => {
    if (
      !isEditMode ||
      !token.movable ||
      isPickingTile ||
      targetingAction !== null ||
      isStageBoardModeActive ||
      e.button !== 0
    ) {
      return;
    }
    e.stopPropagation();
    unitDragCleanupRef.current?.();

    const startX = e.clientX;
    const startY = e.clientY;
    const fromPos: GridPos = { x: token.pos.x, y: token.pos.y };
    let hasDragged = false;
    let latestTile: GridPos | null = fromPos;

    const cleanup = () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKeyDown);
      unitDragCleanupRef.current = null;
    };

    const onPointerMove = (ev: PointerEvent) => {
      const dist = Math.hypot(ev.clientX - startX, ev.clientY - startY);
      if (!hasDragged) {
        if (dist < UNIT_DRAG_THRESHOLD_PX) {
          return;
        }
        hasDragged = true;
        onBeginLiveHold?.();
      }
      latestTile = resolveTileAtClientPoint(ev.clientX, ev.clientY);
      setUnitDrag({
        unitId: token.ownerUnitId,
        summonId: token.summonId,
        summonInstanceId: token.instanceId,
        summonLabel: token.name,
        fromPos,
        hoveredTile: latestTile,
      });
    };

    const onPointerUp = (ev: PointerEvent) => {
      cleanup();
      if (!hasDragged) {
        return;
      }
      suppressAllyClickUntilRef.current = performance.now() + CLICK_SUPPRESS_WINDOW_MS;
      const dropTile = resolveTileAtClientPoint(ev.clientX, ev.clientY);
      setUnitDrag(null);
      if (
        dropTile &&
        canMoveUnitToTile(sim.stage, dropTile) &&
        (dropTile.x !== fromPos.x || dropTile.y !== fromPos.y)
      ) {
        onMoveAllySummonOnBoard?.(token.ownerUnitId, token.summonId, fromPos, dropTile);
      }
      onEndLiveHold?.();
    };

    const onCancel = () => {
      cleanup();
      if (hasDragged) {
        suppressAllyClickUntilRef.current = performance.now() + CLICK_SUPPRESS_WINDOW_MS;
        setUnitDrag(null);
        onEndLiveHold?.();
      }
    };

    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && hasDragged) {
        ev.preventDefault();
        onCancel();
      }
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKeyDown);
    unitDragCleanupRef.current = cleanup;
  };

  // ポップアップ・下ドック・右下丸型権能ボタン共通のスキル D&D ＆クリックハンドラ。
  // ドラッグリスナーを TacticalBoard 側で保持することで、ポップアップがドラッグ開始直後に
  // 非表示（アンマウント）されても D&D 終了・キャンセルまで安全に追従し解放できる。
  const handleStartSkillButtonDrag = useCallback(
    (
      e: ReactPointerEvent<HTMLButtonElement>,
      actorId: string,
      actionId: string,
      actionLabel: string,
      actorName: string,
      accentColor: string
    ) => {
      if (e.button !== 0) return;
      e.stopPropagation();

      skillDragCleanupRef.current?.();
      const startX = e.clientX;
      const startY = e.clientY;
      let hasDragged = false;

      const cleanup = () => {
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', onPointerUp);
        window.removeEventListener('pointercancel', onCancel);
        window.removeEventListener('keydown', onKeyDown);
        skillDragCleanupRef.current = null;
      };

      const onPointerMove = (ev: PointerEvent) => {
        const dist = Math.hypot(ev.clientX - startX, ev.clientY - startY);
        if (!hasDragged) {
          if (dist < SKILL_DRAG_THRESHOLD_PX) {
            return;
          }
          hasDragged = true;
          onBeginLiveHold?.();
        }
        const hoveredTile = resolveTileAtClientPoint(ev.clientX, ev.clientY);
        setSkillDrag({
          actorId,
          actionId,
          actionLabel,
          actorName,
          accentColor,
          clientX: ev.clientX,
          clientY: ev.clientY,
          hoveredTile,
        });
      };

      const onPointerUp = (ev: PointerEvent) => {
        cleanup();
        if (!hasDragged) {
          return;
        }
        suppressActionClickUntilRef.current = performance.now() + CLICK_SUPPRESS_WINDOW_MS;
        const dropTile = resolveTileAtClientPoint(ev.clientX, ev.clientY);
        setSkillDrag(null);
        if (dropTile) {
          onCastSkillOnBoard?.(actorId, actionId, dropTile);
        } else {
          onEndLiveHold?.();
        }
      };

      const onCancel = () => {
        cleanup();
        if (hasDragged) {
          suppressActionClickUntilRef.current = performance.now() + CLICK_SUPPRESS_WINDOW_MS;
          setSkillDrag(null);
          onEndLiveHold?.();
        }
      };

      const onKeyDown = (ev: KeyboardEvent) => {
        if (ev.key === 'Escape' && hasDragged) {
          ev.preventDefault();
          onCancel();
        }
      };

      window.addEventListener('pointermove', onPointerMove);
      window.addEventListener('pointerup', onPointerUp);
      window.addEventListener('pointercancel', onCancel);
      window.addEventListener('keydown', onKeyDown);
      skillDragCleanupRef.current = cleanup;
    },
    [onBeginLiveHold, onCastSkillOnBoard, onEndLiveHold, resolveTileAtClientPoint]
  );

  const handleActionButtonClick = useCallback(
    (actorId: string, actionId: string) => {
      if (performance.now() < suppressActionClickUntilRef.current) {
        suppressActionClickUntilRef.current = 0;
        return;
      }
      const info = inspectActionTargeting(sim.dataset, actorId, actionId);
      if (!info.requiresTile) {
        onCastSkillOnBoard?.(actorId, actionId);
        return;
      }
      onToggleClickTargeting?.(actorId, actionId);
    },
    [sim.dataset, onCastSkillOnBoard, onToggleClickTargeting]
  );

  const activeConvict = activeEditorActorId ? sim.dataset.convicts[activeEditorActorId] : undefined;
  const activeRosterEntry = activeEditorActorId
    ? sim.roster.entries.find((e) => e.convict_id === activeEditorActorId)
    : undefined;
  const activePopupSkills = useMemo(() => {
    if (!activeConvict) return [];
    return activeConvict.actions.filter(
      (action) =>
        action.category !== 'move' &&
        !isActionLockedByReforge(
          activeConvict,
          activeRosterEntry,
          action.id,
          sim.dataset.reforgeExAnchors
        ).locked
    );
  }, [activeConvict, activeRosterEntry, sim.dataset.reforgeExAnchors]);

  const activePopupAlly = activeEditorActorId ? snapshot.allies[activeEditorActorId] : undefined;
  const shouldShowUnitSkillPopup = Boolean(
    isEditMode &&
      skillPaletteMode === 'popup' &&
      activeEditorActorId &&
      activeConvict &&
      activePopupAlly &&
      !unitDrag &&
      !skillDrag &&
      !targetingAction &&
      !isPickingTile &&
      !isStageBoardModeActive
  );

  useLayoutEffect(() => {
    if (!shouldShowUnitSkillPopup) {
      return;
    }
    const el = popupRef.current;
    if (!el) return;
    const nextW = el.offsetWidth;
    const nextH = el.offsetHeight;
    if (nextW > 0 && nextH > 0) {
      setPopupSize((prev) =>
        prev && Math.abs(prev.width - nextW) < 1 && Math.abs(prev.height - nextH) < 1
          ? prev
          : { width: nextW, height: nextH }
      );
    }
  }, [shouldShowUnitSkillPopup, activeEditorActorId, activePopupSkills.length, uiScale, locale]);

  const activePotestas = useMemo(() => {
    if (!sim.stage.chief_enabled) return undefined;
    if (activePotestasId && sim.dataset.chiefPotestas[activePotestasId]) {
      return sim.dataset.chiefPotestas[activePotestasId];
    }
    return Object.values(sim.dataset.chiefPotestas)[0];
  }, [sim.stage.chief_enabled, sim.dataset.chiefPotestas, activePotestasId]);

  // モバイル縦・横ともに局長権能 HUD は MobilePlaybackBar 右端ドックへ配置するため盤面 SVG 上では非表示とし、8×5 タイル被り 0px を保証する
  const showPotestasOrb = Boolean(
    resolveChiefPotestasDockTarget(isMobileViewport) === 'board_overlay' &&
      sim.stage.chief_enabled &&
      activePotestas
  );

  const chiefPotestasHud = useMemo(
    () =>
      activePotestas
        ? resolveChiefPotestasHudModel({
            potestas: activePotestas,
            resourceSnapshot,
            battleSnapshot: snapshot,
            locale,
          })
        : null,
    [activePotestas, resourceSnapshot, snapshot, locale]
  );

  const chiefPotestasHudLayout = useMemo(() => {
    if (!showPotestasOrb || !boardMetrics) return null;
    return computeChiefPotestasHudLayout({
      wrapW: boardMetrics.wrapW,
      wrapH: boardMetrics.wrapH,
      offsetX: boardMetrics.offsetX,
      offsetY: boardMetrics.offsetY,
      scale: boardMetrics.scale,
      cols,
      rows,
      cellSize: CELL_SIZE,
      padX: PAD_X,
      padTop: PAD_TOP,
      uiScale,
      hudScale: chiefHudScale,
    });
  }, [showPotestasOrb, boardMetrics, cols, rows, uiScale, chiefHudScale]);

  // キャラ横ポップアップの盤面ラッパー内ピクセル座標算出（右端左反転・上下クランプ・右下権能HUD回避）
  const unitSkillPopupPos = useMemo(() => {
    if (!shouldShowUnitSkillPopup || !activePopupAlly) {
      return null;
    }
    const metrics: BoardCanvasMetrics = boardMetrics ?? {
      wrapW: svgW,
      wrapH: svgH,
      offsetX: 0,
      offsetY: 0,
      scale: 1,
    };
    const center = tileCenter(activePopupAlly.pos.x, activePopupAlly.pos.y);
    const unitX = metrics.offsetX + center.cx * metrics.scale;
    const unitY = metrics.offsetY + center.cy * metrics.scale;
    const unitRadius = Math.max(18, CELL_SIZE * 0.44 * metrics.scale);
    const estWidth = popupSize?.width ?? Math.round(188 * uiScale);
    const estHeight =
      popupSize?.height ?? Math.round((38 + Math.max(1, activePopupSkills.length) * 34) * uiScale);
    const hudLayout =
      chiefPotestasHudLayout ??
      (showPotestasOrb
        ? computeChiefPotestasHudLayout({
            wrapW: metrics.wrapW,
            wrapH: metrics.wrapH,
            offsetX: metrics.offsetX,
            offsetY: metrics.offsetY,
            scale: metrics.scale,
            cols,
            rows,
            cellSize: CELL_SIZE,
            padX: PAD_X,
            padTop: PAD_TOP,
            uiScale,
            hudScale: chiefHudScale,
          })
        : null);
    const avoidRects: BoardRect[] = hudLayout ? [hudLayout.avoidRect] : [];

    return computeBoardUnitPopupPosition({
      unitX,
      unitY,
      unitRadius,
      popupWidth: estWidth,
      popupHeight: estHeight,
      boardWidth: metrics.wrapW,
      boardHeight: metrics.wrapH,
      margin: 8,
      gap: 10,
      avoidRects,
    });
  }, [
    shouldShowUnitSkillPopup,
    activePopupAlly,
    boardMetrics,
    svgW,
    svgH,
    cols,
    rows,
    popupSize,
    uiScale,
    activePopupSkills.length,
    showPotestasOrb,
    chiefPotestasHudLayout,
  ]);

  // 現在フレームのアクター状態（新規発動 casting / 遅延着弾 resolving_hit / 重複 both）を純粋算出で明確分離
  const actorActivities = getBoardActorActivitiesAt(snapshot, causalIndex);

  const activeHits: Array<Extract<TimelineEvent, { kind: 'effect_hit' }>> = [];
  const activeMoves: Array<Extract<TimelineEvent, { kind: 'unit_move' }>> = [];

  for (const ev of snapshot.activeEvents) {
    if (ev.kind === 'effect_hit') {
      activeHits.push(ev);
    } else if (ev.kind === 'unit_move') {
      activeMoves.push(ev);
    }
  }

  // 効果範囲ハイライトマス（現在フレーム着弾中の affectedTiles を集約）
  const hitTileSet = new Set<string>();
  for (const hit of activeHits) {
    for (const t of hit.affectedTiles) {
      hitTileSet.add(`${t.x},${t.y}`);
    }
  }

  // 発動元 → 対象矢印（同一コマンド×同一対象の重複効果は最高優先度 1 本へ集約し、スキル識別＋遅延ラベルを付与）
  const effectPriority = (type: string): number =>
    type === 'dmg' ? 4 : type === 'core' ? 3 : type === 'mark' ? 2 : type === 'field' ? 1 : 0;

  const arrowMap = new Map<string, BoardActionArrow>();

  for (const hit of activeHits) {
    const fromPt =
      hit.actor === 'chief' && chief_pos
        ? tileCenter(chief_pos.x, chief_pos.y)
        : tileCenter(hit.casterPos.x, hit.casterPos.y);

    const causal = causalIndex.byCommandId.get(hit.commandId);
    const delayF = causal ? hit.abs_f - causal.castAbsF : 0;
    const isMultiHit = causal ? causal.hits.length > 1 : false;
    const instLabel = causal?.instanceLabel ?? '';
    const actionName = resolveActionLabel(sim.dataset, hit.actor, hit.actionId, locale);
    const actorName = resolveActorName(sim.dataset, hit.actor, locale);

    const idParts = [
      instLabel,
      isMultiHit ? `seq${hit.seq}` : '',
      delayF > 0 ? `+${delayF}F` : '',
    ].filter(Boolean);
    const arrowLabel = idParts.length > 0 ? idParts.join(' ') : undefined;
    const effectLabel =
      hit.effect.type === 'dmg'
        ? t('board.effectDmg')
        : hit.effect.type === 'core'
          ? t('board.effectCore')
          : hit.effect.type === 'mark'
            ? t('board.effectMark')
            : hit.effect.type === 'field'
              ? t('board.effectField')
              : t('board.effectOther');
    const arrowTipLines: string[] = [
      causal && delayF > 0
        ? t('board.arrowOriginDelayed', {
            time: formatRemainingTime(causal.castAbsF, sim.timeLimitF, sim.fps),
            castF: causal.castAbsF,
            delayF,
          })
        : t('board.arrowOriginInstant'),
    ];
    if (hit.targetEnemyIds.length > 0) {
      const targetNames = hit.targetEnemyIds
        .map((id) => snapshot.enemies[id]?.name ?? id)
        .join(', ');
      arrowTipLines.push(t('board.arrowTargets', { targets: targetNames }));
    }
    const arrowTooltip: TooltipContent = {
      title: `${t('format.actorAction', {
        actor: actorName,
        action: `${actionName}${instLabel ? ` ${instLabel}` : ''}`,
      })}${isMultiHit ? ` seq${hit.seq}` : ''}`,
      badge: effectLabel,
      lines: arrowTipLines,
      accent:
        hit.effect.type === 'dmg'
          ? 'dmg'
          : hit.effect.type === 'core'
            ? 'amber'
            : hit.effect.type === 'field'
              ? 'violet'
              : 'cyan',
    };

    const pri = effectPriority(hit.effect.type);
    const color =
      hit.effect.type === 'core'
        ? '#fbbf24'
        : hit.effect.type === 'mark'
          ? '#38bdf8'
          : hit.effect.type === 'field'
            ? '#c084fc'
            : '#fb7185';

    if (hit.targetEnemyIds.length > 0) {
      for (const eId of hit.targetEnemyIds) {
        const enemy = snapshot.enemies[eId];
        if (!enemy || !enemy.appeared || enemy.defeated) continue;
        const toPt = enemyCenter(enemy.pos.x, enemy.pos.y, enemy.size, enemy.footprintDims);
        const key = `${hit.commandId}:${hit.actor}->${eId}:s${hit.seq}`;
        const existing = arrowMap.get(key);
        if (!existing || pri > existing.priority) {
          arrowMap.set(key, {
            key,
            commandId: hit.commandId,
            sourceUnitId: hit.actor,
            from: fromPt,
            to: toPt,
            color,
            priority: pri,
            label: arrowLabel,
            tooltip: arrowTooltip,
          });
        }
      }
    } else if (hit.area !== 'self') {
      const toPt = tileCenter(hit.targetPos.x, hit.targetPos.y);
      const key = `${hit.commandId}:${hit.actor}->(${hit.targetPos.x},${hit.targetPos.y}):s${hit.seq}`;
      const existing = arrowMap.get(key);
      if (!existing || pri > existing.priority) {
        arrowMap.set(key, {
          key,
          commandId: hit.commandId,
          sourceUnitId: hit.actor,
          from: fromPt,
          to: toPt,
          color: hit.effect.type === 'field' ? '#c084fc' : color,
          priority: pri,
          label: arrowLabel,
          tooltip: arrowTooltip,
        });
      }
    }
  }

  const actionArrows = Array.from(arrowMap.values());

  for (const mv of activeMoves) {
    const fromPt = tileCenter(mv.fromPos.x, mv.fromPos.y);
    const toPt = tileCenter(mv.toPos.x, mv.toPos.y);
    const isCancelMove = mv.purpose === 'cancel';
    const isSummonMove = Boolean(mv.summonId);
    const moverDisplayName = formatCommandActorLabel(sim.dataset, mv.actor, mv.summonId, locale);
    actionArrows.push({
      key: `move:${mv.id}`,
      commandId: mv.commandId,
      sourceUnitId: mv.actor,
      from: fromPt,
      to: toPt,
      color: isCancelMove ? '#c084fc' : isSummonMove ? '#34d399' : '#94a3b8',
      priority: 0,
      dashed: true,
      tooltip: {
        title: `${moverDisplayName} — ${
          isCancelMove ? t('board.arrowMoveCancel') : t('board.arrowMove')
        }`,
        badge: isCancelMove ? 'CANCEL' : 'MOVE',
        lines: [
          t('board.arrowPath', {
            fx: mv.fromPos.x,
            fy: mv.fromPos.y,
            tx: mv.toPos.x,
            ty: mv.toPos.y,
          }),
        ],
        accent: isCancelMove ? 'violet' : isSummonMove ? 'emerald' : 'cyan',
      },
    });
  }

  // クモの巣防止: 選択中の敵または味方がある時のみ供給ラインを描画する
  const supplyLines: BoardSupplyLine[] = [];

  if (selectedEnemyId) {
    const targetEnemy = snapshot.enemies[selectedEnemyId];
    if (targetEnemy && targetEnemy.appeared && !targetEnemy.defeated) {
      const toPt = enemyCenter(
        targetEnemy.pos.x,
        targetEnemy.pos.y,
        targetEnemy.size,
        targetEnemy.footprintDims
      );
      const sourceIds = new Set<string>();

      // 有効な計算式エントリ・対象敵のマーク・デバフから発生源ユニットを収集
      if (activeBreakdown && activeBreakdown.targetEnemyId === selectedEnemyId) {
        for (const bucket of activeBreakdown.buckets) {
          for (const entry of bucket.entries) {
            if (entry.status === 'active' && entry.sourceUnitId !== selectedEnemyId) {
              sourceIds.add(entry.sourceUnitId);
            }
          }
        }
      }
      for (const mark of Object.values(targetEnemy.marks)) {
        sourceIds.add(mark.sourceUnitId);
      }
      for (const debuff of targetEnemy.debuffs) {
        sourceIds.add(debuff.sourceUnitId);
      }

      // 味方ユニットからの供給ライン
      for (const srcId of sourceIds) {
        const ally = snapshot.allies[srcId];
        if (ally) {
          const convict = sim.dataset.convicts[srcId];
          const fromPt = tileCenter(ally.pos.x, ally.pos.y);
          supplyLines.push({
            key: `supply-ally-${srcId}->${selectedEnemyId}`,
            sourceUnitId: srcId,
            from: fromPt,
            to: toPt,
            color: getTendencyColor(convict?.tendency),
            emphasized: hoveredSourceUnitId === srcId,
          });
        } else if (srcId === 'chief' && chief_pos) {
          supplyLines.push({
            key: `supply-chief->${selectedEnemyId}`,
            sourceUnitId: 'chief',
            from: tileCenter(chief_pos.x, chief_pos.y),
            to: toPt,
            color: '#eab308',
            emphasized: hoveredSourceUnitId === 'chief',
          });
        }
      }

      // 対象敵のフットプリントと重なる設置中の力場からの供給ライン
      for (const field of snapshot.fields) {
        const overlaps = field.tiles.some((ft) =>
          targetEnemy.footprint.some((et) => et.x === ft.x && et.y === ft.y)
        );
        if (overlaps) {
          const fromPt = tileCenter(field.centerPos.x, field.centerPos.y);
          supplyLines.push({
            key: `supply-field-${field.instanceId}->${selectedEnemyId}`,
            sourceUnitId: field.sourceUnitId,
            from: fromPt,
            to: toPt,
            color: '#c084fc',
            emphasized: hoveredSourceUnitId === field.sourceUnitId,
          });
        }
      }
    }
  } else if (selectedAllyId) {
    const ally = snapshot.allies[selectedAllyId];
    if (ally) {
      const fromPt = tileCenter(ally.pos.x, ally.pos.y);
      const convict = sim.dataset.convicts[selectedAllyId];
      const accent = getTendencyColor(convict?.tendency);

      for (const enemy of Object.values(snapshot.enemies)) {
        if (!enemy.appeared || enemy.defeated) continue;
        const hasMarkFromAlly = Object.values(enemy.marks).some(
          (m) => m.sourceUnitId === selectedAllyId
        );
        const hasDebuffFromAlly = enemy.debuffs.some((d) => d.sourceUnitId === selectedAllyId);
        const hasTeamPassive = ally.activePassives.some(
          (p) => p.scope === 'all_enemies' || p.scope === 'enemy'
        );
        if (hasMarkFromAlly || hasDebuffFromAlly || hasTeamPassive) {
          supplyLines.push({
            key: `ally-link-${selectedAllyId}->${enemy.instanceId}`,
            sourceUnitId: selectedAllyId,
            from: fromPt,
            to: enemyCenter(enemy.pos.x, enemy.pos.y, enemy.size, enemy.footprintDims),
            color: accent,
            emphasized: true,
          });
        }
      }
    }
  }

  // 敵コマのレイアウト計算・重なり順整理（撃破退場済み defeated は非表示、大サイズ背面・小サイズ前面でクリック性確保）
  const appearedEnemies = Object.values(snapshot.enemies)
    .filter((enemy) => enemy.appeared && !enemy.defeated)
    .sort((a, b) => {
      const sa = a.footprintDims ?? parseSize(a.size);
      const sb = b.footprintDims ?? parseSize(b.size);
      const areaDiff = sb.w * sb.h - sa.w * sa.h;
      if (areaDiff !== 0) return areaDiff;
      return a.instanceId.localeCompare(b.instanceId);
    });

  const enemyLayouts: BoardEnemyLayout[] = appearedEnemies.map((enemy) => {
    const { w, h } = enemy.footprintDims ?? parseSize(enemy.size);
    const isOverlapBoss = Boolean(enemy.allowAllyOverlap);
    const floorX = PAD_X + enemy.pos.x * CELL_SIZE + 3;
    const floorY = PAD_TOP + enemy.pos.y * CELL_SIZE + 3;
    const floorW = w * CELL_SIZE - 6;
    const floorH = h * CELL_SIZE - 6;

    const markList = Object.values(enemy.marks);
    const enemyDmg = damageSummary.byEnemy[enemy.instanceId];
    const cumMult = enemyDmg?.totalEffectiveMultiplier ?? 0;
    const cumEstDmg = enemyDmg?.estimatedDamage ?? null;
    const cumHits = enemyDmg?.hitCount ?? 0;
    const hitsNow = enemyDmg?.hitsAtCurrentFrame ?? [];
    const hasHitNow = hitsNow.length > 0;
    const isSelected = selectedEnemyId === enemy.instanceId;
    const isHovered = hoveredSourceUnitId === enemy.instanceId;

    // 巨大ボス (allow_ally_overlap: true) は味方操作の多い左側 (x=4..5) を塞がないよう
    // 右端上部 (x=6..7 側) へコンパクトなクリック可能情報カードを配置する
    let ex: number;
    let ey: number;
    let ew: number;
    let eh: number;
    if (isOverlapBoss) {
      ew = Math.min(floorW - 8, Math.max(134, Math.min(2, w) * CELL_SIZE - 10));
      const baseH = 26 + (enemy.hasCore ? 23 : 0) + 24 + (markList.length > 0 ? 22 : 0) + (!enemy.targetable ? 19 : 0) + 8;
      eh = Math.min(floorH - 8, Math.max(76, baseH));
      ex = floorX + floorW - ew - 4;
      ey = floorY + 4;
    } else {
      ex = PAD_X + enemy.pos.x * CELL_SIZE + 5;
      ey = PAD_TOP + enemy.pos.y * CELL_SIZE + 5;
      ew = w * CELL_SIZE - 10;
      eh = h * CELL_SIZE - 10;
    }

    const isLargeBox = isOverlapBoss || eh > 80;

    const isAsciiName = /^[\x20-\x7e]+$/.test(enemy.name);
    const nameFactor = isAsciiName ? 1.55 : 1.05;
    const nameFontSize = Math.max(
      isLargeBox ? 9.5 : 8.4,
      Math.min(
        isOverlapBoss ? 12.2 : isLargeBox ? 13.5 : 10.6,
        ((ew - (isLargeBox ? 10 : 6)) / Math.max(1, enemy.name.length)) * nameFactor
      )
    );
    const nameBaselineY = ey + (isOverlapBoss ? 17.5 : isLargeBox ? 20 : enemy.hasCore ? 12 : 13.5);

    // 1x1 コマ内でも全バッジがコマ境界 [ey, ey + eh] 内に収まるよう密度制御する
    let coreRect: BoardRect | null = null;
    let untargetableRect: BoardRect | null = null;
    let cumRect: BoardRect;
    let markStripRect: BoardRect | null = null;

    if (isOverlapBoss) {
      let curY = ey + 23;
      if (enemy.hasCore) {
        coreRect = { x: ex + 6, y: curY, width: ew - 12, height: 19 };
        curY += 23;
      }
      cumRect = { x: ex + 6, y: curY, width: ew - 12, height: 20 };
      curY += 24;
      if (!enemy.targetable) {
        untargetableRect = { x: ex + ew / 2 - 28, y: curY, width: 56, height: 16 };
        curY += 19;
      }
      if (markList.length > 0) {
        markStripRect = { x: ex + 6, y: Math.min(curY, ey + eh - 22), width: ew - 12, height: 18 };
      }
    } else if (isLargeBox) {
      if (enemy.hasCore) {
        coreRect = { x: ex + 6, y: ey + 27, width: ew - 12, height: 21 };
      }
      cumRect = {
        x: ex + 6,
        y: ey + (enemy.hasCore ? 53 : 31),
        width: ew - 12,
        height: 22,
      };
      if (!enemy.targetable) {
        untargetableRect = { x: ex + ew / 2 - 28, y: ey + eh - 47, width: 56, height: 17 };
      }
      if (markList.length > 0) {
        markStripRect = { x: ex + 6, y: ey + eh - 24, width: ew - 12, height: 19 };
      }
    } else if (enemy.hasCore) {
      coreRect = { x: ex + 3, y: ey + 15, width: ew - 6, height: 15 };
      cumRect = { x: ex + 3, y: ey + 32, width: ew - 6, height: 14 };
      if (!enemy.targetable) {
        untargetableRect = { x: ex + ew / 2 - 23, y: ey + 47, width: 46, height: 14 };
      } else if (markList.length > 0) {
        markStripRect = { x: ex + 3, y: ey + 47, width: ew - 6, height: 14 };
      }
    } else {
      if (!enemy.targetable) {
        untargetableRect = { x: ex + ew / 2 - 23, y: ey + 18, width: 46, height: 16 };
        cumRect = { x: ex + 3, y: ey + 39, width: ew - 6, height: 19 };
      } else if (markList.length > 0) {
        cumRect = { x: ex + 3, y: ey + 19, width: ew - 6, height: 18 };
        markStripRect = { x: ex + 3, y: ey + 40, width: ew - 6, height: 19 };
      } else {
        cumRect = { x: ex + 3, y: ey + 31, width: ew - 6, height: 20 };
      }
    }

    const useEstBoardDisplay =
      damageDisplayMode === 'estimated_damage' && cumEstDmg !== null;
    const cumBadgeText =
      cumHits > 0
        ? useEstBoardDisplay
          ? isLargeBox
            ? `${formatEstimatedDamage(cumEstDmg, true)} (${cumHits}Hit)`
            : formatEstimatedDamage(cumEstDmg, true)
          : isLargeBox
            ? t('board.enemyCumBadgeLarge', { mult: cumMult.toFixed(2), hits: cumHits })
            : t('board.enemyCumBadgeSmall', { mult: cumMult.toFixed(1) })
        : isLargeBox
          ? t('board.enemyCumBadgeZeroLarge')
          : t('board.enemyCumBadgeZeroSmall');

    // マーク数が多い場合は表示数を制限して +N バッジ＋ツールチップへ集約する
    const maxMarkSlots = isLargeBox ? 3 : 1;
    const hasMarkOverflow = markList.length > maxMarkSlots;
    const visibleMarks = hasMarkOverflow
      ? markList.slice(0, Math.max(1, isLargeBox ? maxMarkSlots - 1 : 1))
      : markList;
    const hiddenMarkCount = Math.max(0, markList.length - visibleMarks.length);
    const marksTooltip = markList.map((mk) => `${formatMarkShort(mk.tag)}×${mk.stacks}`).join(' / ');

    return {
      enemy,
      w,
      h,
      isOverlapBoss,
      floorRect: { x: floorX, y: floorY, width: floorW, height: floorH },
      ex,
      ey,
      ew,
      eh,
      sourceRect: { x: ex, y: ey, width: ew, height: eh },
      isLargeBox,
      isSelected,
      isHovered,
      markList,
      visibleMarks,
      hiddenMarkCount,
      marksTooltip,
      cumMult,
      cumEstDmg,
      cumHits,
      hitsNow,
      hasHitNow,
      nameFontSize,
      nameBaselineY,
      coreRect,
      untargetableRect,
      cumRect,
      markStripRect,
      cumBadgeText,
    };
  });

  const overlapBossLayouts = enemyLayouts.filter((l) => l.isOverlapBoss);
  const regularEnemyLayouts = enemyLayouts.filter((l) => !l.isOverlapBoss);

  // ポップアップ衝突回避用の障害物矩形（全出現敵の名前・コア・累積DMG・未索敵・マーク領域）
  const popupObstacles: BoardRect[] = [];
  for (const layout of enemyLayouts) {
    popupObstacles.push({
      x: layout.ex + 2,
      y: layout.ey + 2,
      width: layout.ew - 4,
      height: layout.isLargeBox ? 22 : 15,
    });
    if (layout.coreRect) popupObstacles.push(layout.coreRect);
    popupObstacles.push(layout.cumRect);
    if (layout.untargetableRect) popupObstacles.push(layout.untargetableRect);
    if (layout.markStripRect) popupObstacles.push(layout.markStripRect);
  }

  const popupInputs: BoardPopupInput[] = [];
  const sourceRectByPopupId = new Map<string, BoardRect>();
  for (const layout of enemyLayouts) {
    if (layout.hitsNow.length === 0) continue;
    const frameSum = layout.hitsNow.reduce((acc, h) => acc + h.effectiveMultiplier, 0);
    const hasFrameEst = layout.hitsNow.some((h) => h.estimatedDamage !== null);
    const frameEstSum = layout.hitsNow.reduce((acc, h) => acc + (h.estimatedDamage ?? 0), 0);
    const useEstPopup = damageDisplayMode === 'estimated_damage' && hasFrameEst;
    const popupValText = useEstPopup
      ? formatEstimatedDamage(frameEstSum, false)
      : `${frameSum.toFixed(2)}x`;
    const popupText =
      layout.hitsNow.length > 1
        ? `DMG +${popupValText} (${layout.hitsNow.length}Hit)`
        : `DMG +${popupValText}`;
    const popupW = Math.max(96, Math.ceil(popupText.length * 7.4 + 18));
    const popupH = 22;
    const id = `dmg-popup-${layout.enemy.instanceId}`;
    sourceRectByPopupId.set(id, layout.sourceRect);
    popupInputs.push({
      id,
      anchorX: layout.ex + layout.ew / 2,
      anchorY: layout.ey + layout.eh / 2,
      sourceRect: layout.sourceRect,
      width: popupW,
      height: popupH,
      text: popupText,
    });
  }

  const positionedPopups = layoutBoardPopups(popupInputs, popupObstacles, {
    width: svgW,
    height: svgH,
    margin: 4,
  });

  const currentWave = sim.waveResolution.hasExplicitWaves
    ? getCurrentWaveAt(sim.waveResolution, snapshot.absF)
    : null;
  const totalWaves = sim.waveResolution.waves.length;

  // スキル D&D または ターゲティング待機（クリック／F押下）の盤面プレビュー算出
  const activePreviewSpec = skillDrag
    ? { actorId: skillDrag.actorId, actionId: skillDrag.actionId, tile: skillDrag.hoveredTile }
    : targetingAction
      ? {
          actorId: targetingAction.actorId,
          actionId: targetingAction.actionId,
          tile: hoveredTargetTile,
        }
      : null;

  const activePreviewTargeting = activePreviewSpec
    ? inspectActionTargeting(sim.dataset, activePreviewSpec.actorId, activePreviewSpec.actionId)
    : null;

  const previewAreaTiles: GridPos[] = (() => {
    if (!activePreviewSpec || !activePreviewSpec.tile || !activePreviewTargeting) {
      return [];
    }
    if (activePreviewTargeting.previewArea === 'all_enemy_tiles') {
      const seen = new Set<string>();
      const tiles: GridPos[] = [];
      for (const enemy of Object.values(snapshot.enemies)) {
        if (!enemy.appeared || enemy.defeated) continue;
        for (const ft of enemy.footprint) {
          const k = `${ft.x},${ft.y}`;
          if (!seen.has(k)) {
            seen.add(k);
            tiles.push(ft);
          }
        }
      }
      return tiles.length > 0
        ? tiles
        : resolveAreaTiles('all_enemy_tiles', {
            anchor: activePreviewSpec.tile,
            board: { cols, rows },
          });
    }
    if (activePreviewTargeting.previewArea === 'self_attack_range') {
      const actorSnap = snapshot.allies[activePreviewSpec.actorId];
      const anchor = actorSnap?.pos ?? activePreviewSpec.tile;
      return resolveSnapshotUnitAttackRangeTiles(
        sim.dataset,
        sim.roster,
        snapshot,
        activePreviewSpec.actorId,
        { anchor, board: { cols, rows } }
      );
    }
    const anchor =
      !activePreviewTargeting.requiresTile || isAreaSpecSelfAnchored(activePreviewTargeting.previewArea)
        ? (snapshot.allies[activePreviewSpec.actorId]?.pos ?? activePreviewSpec.tile)
        : activePreviewSpec.tile;
    const baseTiles = resolveAreaTiles(activePreviewTargeting.previewArea, {
      anchor,
      board: { cols, rows },
    });
    const coCast = activePreviewTargeting.action?.summon_co_cast;
    if (coCast && coCast.anchor_mode === 'summon_pos') {
      const seen = new Set(baseTiles.map((pt) => `${pt.x},${pt.y}`));
      const merged = [...baseTiles];
      for (const s of snapshot.allySummons ?? []) {
        if (s.sourceUnitId !== activePreviewSpec.actorId || s.summonId !== coCast.summon_id) {
          continue;
        }
        for (const pt of resolveAreaTiles(activePreviewTargeting.previewArea, {
          anchor: s.pos,
          board: { cols, rows },
        })) {
          const k = `${pt.x},${pt.y}`;
          if (!seen.has(k)) {
            seen.add(k);
            merged.push(pt);
          }
        }
      }
      return merged;
    }
    return baseTiles;
  })();

  const previewAreaTileKeySet = new Set(previewAreaTiles.map((pt) => `${pt.x},${pt.y}`));

  const previewMatchedAllyId =
    activePreviewSpec?.tile && activePreviewTargeting?.isAllyTargeted
      ? (Object.values(snapshot.allies).find(
          (a) =>
            a.pos.x === activePreviewSpec.tile!.x && a.pos.y === activePreviewSpec.tile!.y
        )?.convictId ?? null)
      : null;

  const previewMatchedEnemyIds = new Set<string>();
  if (
    activePreviewSpec?.tile &&
    activePreviewTargeting &&
    !activePreviewTargeting.isAllyTargeted &&
    activePreviewTargeting.previewArea !== 'self'
  ) {
    for (const enemy of Object.values(snapshot.enemies)) {
      if (!enemy.appeared || enemy.defeated) continue;
      if (enemy.footprint.some((ft) => previewAreaTileKeySet.has(`${ft.x},${ft.y}`))) {
        previewMatchedEnemyIds.add(enemy.instanceId);
      }
    }
  }

  const stageMoveHud = useMemo(
    () =>
      resolveStageMoveHudModel({
        stage: sim.stage,
        resourceSnapshot,
        battleSnapshot: snapshot,
        locale,
      }),
    [sim.stage, resourceSnapshot, snapshot, locale]
  );

  const stageMoveTipLines = useMemo<string[]>(() => {
    if (!stageMoveHud.hasMoveLimit || stageMoveHud.remainingMoves === null || stageMoveHud.maxMoves === null) {
      return [];
    }
    const lines: string[] = [
      t('board.moveBadgeRemaining', {
        remaining: stageMoveHud.remainingMoves,
        max: stageMoveHud.maxMoves,
      }),
      t('board.moveBadgeUsed', { used: stageMoveHud.usedMoves }),
    ];
    if (stageMoveHud.recoveredMoves > 0) {
      lines.push(t('board.moveBadgeRecovered', { recovered: stageMoveHud.recoveredMoves }));
    }
    if (stageMoveHud.isExhausted) {
      lines.push(t('board.moveBadgeExhausted'));
    }
    for (const ev of stageMoveHud.recentRecoveryEvents) {
      const sourceText = ev.label
        ? resolveText(ev.label, ev.sourceId)
        : ev.sourceUnitId
          ? resolveActorName(sim.dataset, ev.sourceUnitId, locale)
          : ev.sourceId;
      lines.push(
        t('board.moveBadgeRecoveryEvent', {
          frame: ev.abs_f,
          applied: ev.appliedAmount,
          source: sourceText,
        })
      );
    }
    return lines;
  }, [stageMoveHud, sim.dataset, locale, t, resolveText]);

  // 編集モードで移動対象ユニットを選択・ドラッグ中かつ move_restriction がある場合の許可マス視覚ガイド
  const moveGuideAnchorPos = useMemo<GridPos | null>(() => {
    if (!sim.stage.move_restriction || isStageBoardModeActive) {
      return null;
    }
    if (unitDrag) {
      return unitDrag.fromPos;
    }
    if (isPickingTile && pickingIsAllyMove) {
      if (pickingMoveAnchorPos) {
        return pickingMoveAnchorPos;
      }
      const pickAlly =
        (activeEditorActorId ? snapshot.allies[activeEditorActorId] : undefined) ??
        (selectedAllyId ? snapshot.allies[selectedAllyId] : undefined);
      if (pickAlly) {
        return pickAlly.pos;
      }
      if (sim.stage.move_restriction_anchor === 'board') {
        return { x: 0, y: 0 };
      }
    }
    if (isEditMode && !targetingAction && activeEditorActorId) {
      const activeAlly = snapshot.allies[activeEditorActorId];
      if (activeAlly) {
        return activeAlly.pos;
      }
    }
    if (isEditMode && !targetingAction && effectiveSelectedSummonId) {
      const selectedSummon = (snapshot.allySummons ?? []).find(
        (s) => s.instanceId === effectiveSelectedSummonId && s.movable
      );
      if (selectedSummon) {
        return selectedSummon.pos;
      }
    }
    return null;
  }, [
    sim.stage.move_restriction,
    sim.stage.move_restriction_anchor,
    isStageBoardModeActive,
    unitDrag,
    isPickingTile,
    pickingIsAllyMove,
    pickingMoveAnchorPos,
    isEditMode,
    targetingAction,
    activeEditorActorId,
    selectedAllyId,
    effectiveSelectedSummonId,
    snapshot.allies,
    snapshot.allySummons,
  ]);

  const moveGuideAllowedSet = useMemo<Set<string> | null>(() => {
    if (!sim.stage.move_restriction || !moveGuideAnchorPos) {
      return null;
    }
    const allowed = resolveStageMoveAllowedTiles(sim.stage, moveGuideAnchorPos);
    if (!allowed) return null;
    return new Set(allowed.map((p) => `${p.x},${p.y}`));
  }, [sim.stage, moveGuideAnchorPos]);

  // フォーカス対象（ホバー優先＞選択）の現在有効攻撃射程＆空間オーラ範囲（操作プレビュー中は自動抑制）
  const focusRangeOverlay = useMemo<BoardFocusRangeOverlay>(
    () =>
      resolveBoardFocusRangeOverlay({
        dataset: sim.dataset,
        roster: sim.roster,
        snapshot,
        board: { cols, rows },
        hoveredAllyId: hoveredSourceUnitId,
        selectedAllyId,
        hoveredAllySummonId,
        selectedAllySummonId: effectiveSelectedSummonId,
        suppression: {
          hasSkillPreview: Boolean(activePreviewSpec || highlightedActionPreview),
          isUnitDragging: Boolean(unitDrag),
          hasMoveRestrictionGuide: Boolean(moveGuideAllowedSet),
          isPickingTile,
          isStageEditing:
            isStageBoardModeActive ||
            Boolean(stagePreviewEnemy && stagePreviewEnemy.path.length > 0),
        },
        locale,
      }),
    [
      sim.dataset,
      sim.roster,
      snapshot,
      cols,
      rows,
      hoveredSourceUnitId,
      selectedAllyId,
      hoveredAllySummonId,
      effectiveSelectedSummonId,
      activePreviewSpec,
      highlightedActionPreview,
      unitDrag,
      moveGuideAllowedSet,
      isPickingTile,
      isStageBoardModeActive,
      stagePreviewEnemy,
      locale,
    ]
  );

  // 生存中味方召喚物トークン描画モデル（同マス共存オフセット・召喚主特化カラー継承・オーラ要約付き）
  const boardAllySummons = useMemo<BoardAllySummonToken[]>(
    () =>
      resolveBoardAllySummonTokens({
        snapshot,
        dataset: sim.dataset,
        roster: sim.roster,
        board: { cols, rows },
        locale,
        selectedSummonInstanceId: effectiveSelectedSummonId,
        hoveredSummonInstanceId: hoveredAllySummonId,
        focusedOwnerUnitId: focusRangeOverlay.ownerUnitId,
      }),
    [
      snapshot,
      sim.dataset,
      sim.roster,
      cols,
      rows,
      locale,
      effectiveSelectedSummonId,
      hoveredAllySummonId,
      focusRangeOverlay.ownerUnitId,
    ]
  );

  // 味方ユニットごとのツールチップ用・現在有効射程＆空間オーラ要約（単一ソース算出）
  const allyRangeAuraTipMap = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const allyId of Object.keys(snapshot.allies)) {
      const ov = resolveBoardFocusRangeOverlay({
        dataset: sim.dataset,
        roster: sim.roster,
        snapshot,
        board: { cols, rows },
        selectedAllyId: allyId,
        locale,
      });
      const lines: string[] = [];
      if (ov.hasAttackRange && ov.attackRangeLabel) {
        lines.push(
          t(
            ov.attackRangeHasDynamicPatches
              ? 'board.allyTipAttackRangePatched'
              : 'board.allyTipAttackRange',
            {
              area: ov.attackRangeLabel,
              count: ov.attackRangeTiles.length,
            }
          )
        );
      }
      for (const aura of ov.spatialAuras) {
        if (aura.overlapTiles.length > 0 && !aura.isAllBoard) {
          lines.push(
            t('board.allyTipSpatialAuraOverlap', {
              label: aura.label,
              area: aura.areaLabel,
              overlapCount: aura.overlapTiles.length,
              maxStacks: aura.maxStacks,
            })
          );
        } else {
          lines.push(
            t('board.allyTipSpatialAura', {
              label: aura.label,
              area: aura.areaLabel,
              maxStacks: aura.maxStacks,
            })
          );
        }
      }
      if (lines.length > 0) {
        map.set(allyId, lines);
      }
    }
    return map;
  }, [sim.dataset, sim.roster, snapshot, cols, rows, locale, t]);

  const selectedAllySummonToken =
    boardAllySummons.find((s) => s.instanceId === effectiveSelectedSummonId) ?? null;

  const selectedLabel =
    isEditMode && activeEditorActorId
      ? t('board.activeEditAlly', {
          name: resolveActorName(sim.dataset, activeEditorActorId, locale),
        })
      : selectedEnemyId
        ? t('board.selectedEnemy', {
            name: snapshot.enemies[selectedEnemyId]?.name ?? selectedEnemyId,
          })
        : selectedAllySummonToken
          ? t('board.selectedAllySummon', {
              name: selectedAllySummonToken.name,
              owner: selectedAllySummonToken.ownerName,
            })
          : selectedAllyId
            ? t('board.selectedAlly', {
                name: resolveActorName(sim.dataset, selectedAllyId, locale),
              })
            : t('board.selectHint');

  // ユニット直接 D&D プレビュー用の相手味方・有効性チェック（moveUnitOnBoard と同一の占有解決ヘルパを共有）
  const unitDragHoveredTile = unitDrag?.hoveredTile ?? null;
  const unitDragIsValid = unitDragHoveredTile
    ? canMoveUnitToTile(sim.stage, unitDragHoveredTile)
    : false;
  const unitDragIsSameTile =
    unitDrag !== null &&
    unitDragHoveredTile !== null &&
    unitDragHoveredTile.x === unitDrag.fromPos.x &&
    unitDragHoveredTile.y === unitDrag.fromPos.y;
  const unitDragOutOfRange =
    unitDrag !== null &&
    unitDragHoveredTile !== null &&
    unitDragIsValid &&
    !unitDragIsSameTile &&
    sim.stage.move_restriction !== undefined &&
    !isMoveTargetAllowedByRestriction(sim.stage, unitDrag.fromPos, unitDragHoveredTile);
  const unitDragMovesExhausted =
    unitDrag !== null &&
    unitDragHoveredTile !== null &&
    unitDragIsValid &&
    !unitDragIsSameTile &&
    stageMoveHud.isExhausted;
  const unitDragSwapAlly: { name: string } | null = (() => {
    if (!unitDrag || !unitDragHoveredTile || !unitDragIsValid) {
      return null;
    }
    const allyPosMap: Record<string, GridPos> = {};
    for (const a of Object.values(snapshot.allies)) {
      allyPosMap[a.convictId] = a.pos;
    }
    const summonMovables = boardAllySummons.map((s) => ({
      ownerUnitId: s.ownerUnitId,
      summonId: s.summonId,
      instanceId: s.instanceId,
      pos: s.pos,
      movable: s.movable,
    }));
    if (unitDrag.summonId) {
      // 召喚物ドラッグ時は移動先にいる任意の味方本体（召喚主含む）または別の移動可能召喚物とスワップ
      const occupantId = resolveBoardOccupantAtTile(allyPosMap, unitDragHoveredTile);
      if (occupantId && snapshot.allies[occupantId]) {
        return { name: snapshot.allies[occupantId]!.name };
      }
      const otherSummon = resolveMovableSummonAtTile(summonMovables, unitDragHoveredTile, {
        ownerUnitId: unitDrag.unitId,
        summonId: unitDrag.summonId,
      });
      if (otherSummon) {
        const tok = boardAllySummons.find(
          (b) => b.ownerUnitId === otherSummon.ownerUnitId && b.summonId === otherSummon.summonId
        );
        return { name: tok?.name ?? otherSummon.summonId };
      }
      return null;
    }
    const occupantId = resolveBoardOccupantAtTile(allyPosMap, unitDragHoveredTile, unitDrag.unitId);
    if (occupantId && snapshot.allies[occupantId]) {
      return { name: snapshot.allies[occupantId]!.name };
    }
    const swapSummon = resolveMovableSummonAtTile(summonMovables, unitDragHoveredTile);
    if (swapSummon) {
      const tok = boardAllySummons.find(
        (b) => b.ownerUnitId === swapSummon.ownerUnitId && b.summonId === swapSummon.summonId
      );
      return { name: tok?.name ?? swapSummon.summonId };
    }
    return null;
  })();

  const resolvedTappedCard = resolveBoardTappedCardData({
    tappedEntity,
    sim,
    snapshot,
    resourceSnapshot,
    overlapBossLayouts,
    regularEnemyLayouts,
    actorActivities,
    allyRangeAuraTipMap,
    boardAllySummons,
    isEditMode,
    locale,
    t,
  });

  return (
    <section className="pane pane-board" aria-label={t('board.aria')}>
      <div className="pane-header">
        <div className="pane-title">
          <span>{t('board.title')}</span>
          <span className="pane-subtitle">
            {resolveText(sim.stage.name, sim.stage.id)} ({cols}×{rows})
          </span>
          {currentWave && (
            <span
              className={`badge board-wave-badge${
                (currentWave.cumulativeLossF ?? 0) > 0 ? ' has-loss' : ' is-optimal'
              }`}
              {...tooltip.bind(
                {
                  title: t('board.waveBadgeTipTitle', {
                    name: resolveWaveDisplayName(currentWave, locale),
                    current: currentWave.order,
                    total: totalWaves,
                  }),
                  badge: `${getWaveAdvanceReasonIcon(currentWave.advanceReason)} ${formatWaveAdvanceReason(
                    currentWave.advanceReason,
                    locale
                  )}`,
                  lines: [
                    currentWave.startF !== null
                      ? t('board.waveBadgeStart', {
                          time: formatRemainingTime(currentWave.startF, sim.timeLimitF, sim.fps),
                          startF: currentWave.startF,
                        })
                      : t('wave.reason.unreached'),
                    t('board.waveBadgeReason', {
                      reason: formatWaveAdvanceReason(currentWave.advanceReason, locale),
                    }),
                    t('board.waveBadgeLoss', {
                      loss: formatWaveLossLabel(currentWave.lossF, locale),
                      cumLoss: formatWaveCumulativeLossLabel(currentWave.cumulativeLossF, locale),
                    }),
                  ],
                  accent: (currentWave.cumulativeLossF ?? 0) > 0 ? 'amber' : 'emerald',
                },
                { includeFocus: false }
              )}
            >
              <span>
                {t('board.waveBadge', { current: currentWave.order, total: totalWaves })}
              </span>
              <span className="board-wave-loss">
                {formatWaveCumulativeLossLabel(currentWave.cumulativeLossF, locale)}
              </span>
            </span>
          )}
          {stageMoveHud.hasMoveLimit &&
            stageMoveHud.remainingMoves !== null &&
            stageMoveHud.maxMoves !== null && (
              <span
                className={`badge board-move-badge${
                  stageMoveHud.isExhausted
                    ? ' is-exhausted'
                    : stageMoveHud.isLow
                      ? ' is-low'
                      : ' is-normal'
                }`}
                {...tooltip.bind(
                  {
                    title: t('board.moveBadgeTipTitle'),
                    badge: `${stageMoveHud.remainingMoves} / ${stageMoveHud.maxMoves}`,
                    lines: stageMoveTipLines,
                    accent: stageMoveHud.isExhausted
                      ? 'dmg'
                      : stageMoveHud.isLow
                        ? 'amber'
                        : 'cyan',
                  },
                  { includeFocus: false }
                )}
              >
                <svg
                  className="board-move-icon"
                  viewBox="0 0 16 16"
                  width="12"
                  height="12"
                  aria-hidden="true"
                >
                  <path
                    d="M3 5h8.5M9.5 2.5L12 5l-2.5 2.5M13 11H4.5M6.5 8.5L4 11l2.5 2.5"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.7"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
                <span>
                  {stageMoveHud.remainingMoves}/{stageMoveHud.maxMoves}
                </span>
              </span>
            )}
          {stageMoveHud.hasRestriction &&
            stageMoveHud.restrictionShortLabel &&
            stageMoveHud.restrictionAnchorLabel && (
              <span
                className="badge board-move-restrict-badge"
                {...tooltip.bind(
                  {
                    title: t('board.moveRestrictTipTitle'),
                    badge: stageMoveHud.restrictionShortLabel,
                    lines: [
                      t('board.moveRestrictTipArea', {
                        area:
                          stageMoveHud.restrictionAreaLabel ?? stageMoveHud.restrictionShortLabel,
                      }),
                      t('board.moveRestrictTipAnchor', {
                        anchor: stageMoveHud.restrictionAnchorLabel,
                      }),
                      t('board.moveRestrictTipDesc'),
                    ],
                    accent: 'amber',
                  },
                  { includeFocus: false }
                )}
              >
                <span aria-hidden="true">◇</span>
                <span>
                  {t('board.moveRestrictBadge', { label: stageMoveHud.restrictionShortLabel })}
                </span>
              </span>
            )}
        </div>
        <div className="header-group board-header-status">
          <span className="pane-subtitle board-selected-label">{selectedLabel}</span>
          {(selectedEnemyId || selectedAllyId || selectedAllySummonToken || activeEditorActorId) && (
            <button type="button" className="btn btn-sm" onClick={handleBoardClearSelection}>
              {t('board.clearSelection')}
            </button>
          )}
        </div>
      </div>

      {/* 盤面コンテナ: position: relative で全案内バナー・キャラ横ポップアップ・右下丸型権能を絶対配置オーバーレイ化し、レイアウトシフトを完全ゼロ化する */}
      <div
        ref={boardWrapRef}
        className={`board-stage board-canvas-wrap${
          isPickingTile || targetingAction || isStageBoardModeActive ? ' is-picking-tile' : ''
        }${unitDrag ? ' is-unit-dragging' : ''}`}
        onPointerDownCapture={(e) => {
          lastPointerTypeRef.current = e.pointerType || 'mouse';
        }}
      >
        <svg
          ref={svgRef}
          className="board-svg"
          viewBox={`0 0 ${svgW} ${svgH}`}
          preserveAspectRatio="xMidYMid meet"
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              handleBoardClearSelection();
            }
          }}
        >
          <defs>
            <pattern
              id="blockedHatch"
              width="10"
              height="10"
              patternTransform="rotate(45 0 0)"
              patternUnits="userSpaceOnUse"
            >
              <rect width="10" height="10" fill="#172031" />
              <line x1="0" y1="0" x2="0" y2="10" stroke="#475569" strokeWidth="2.8" />
            </pattern>
            <pattern
              id="allyBlockedHatch"
              width="10"
              height="10"
              patternTransform="rotate(-45 0 0)"
              patternUnits="userSpaceOnUse"
            >
              <rect width="10" height="10" fill="#211424" />
              <line
                x1="0"
                y1="0"
                x2="0"
                y2="10"
                stroke="rgba(219, 39, 119, 0.34)"
                strokeWidth="2.2"
              />
            </pattern>
            <pattern
              id="giantBossFloorHatch"
              width="16"
              height="16"
              patternTransform="rotate(45 0 0)"
              patternUnits="userSpaceOnUse"
            >
              <line
                x1="0"
                y1="0"
                x2="0"
                y2="16"
                stroke="rgba(225, 29, 72, 0.16)"
                strokeWidth="2"
              />
            </pattern>
            <pattern
              id="spatialAuraOverlapHatch"
              width="10"
              height="10"
              patternTransform="rotate(45 0 0)"
              patternUnits="userSpaceOnUse"
            >
              <line
                x1="0"
                y1="0"
                x2="0"
                y2="10"
                stroke="rgba(250, 204, 21, 0.28)"
                strokeWidth="1.9"
              />
            </pattern>
            <pattern
              id="spatialAuraOverlapSingleHatch"
              width="10"
              height="10"
              patternTransform="rotate(45 0 0)"
              patternUnits="userSpaceOnUse"
            >
              <line
                x1="0"
                y1="0"
                x2="0"
                y2="10"
                stroke="rgba(94, 234, 212, 0.24)"
                strokeWidth="1.7"
              />
            </pattern>
            <linearGradient id="boardEgBarReadyGrad" x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#38bdf8" />
              <stop offset="70%" stopColor="#7dd3fc" />
              <stop offset="100%" stopColor="#e0f2fe" />
            </linearGradient>
            <linearGradient id="boardEgBarMaxFullGrad" x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#f59e0b" />
              <stop offset="55%" stopColor="#fde047" />
              <stop offset="100%" stopColor="#fef9c3" />
            </linearGradient>
            <linearGradient id="boardChargeSparkGrad" x1="0%" y1="0%" x2="0%" y2="100%">
              <stop offset="0%" stopColor="#ffffff" />
              <stop offset="55%" stopColor="#bae6fd" />
              <stop offset="100%" stopColor="#38bdf8" />
            </linearGradient>
            <linearGradient id="boardChargeSparkFullGrad" x1="0%" y1="0%" x2="0%" y2="100%">
              <stop offset="0%" stopColor="#ffffff" />
              <stop offset="50%" stopColor="#fef08a" />
              <stop offset="100%" stopColor="#facc15" />
            </linearGradient>
            <marker
              id="arrow-dmg"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 1 L 10 5 L 0 9 z" fill="#fb7185" />
            </marker>
            <marker
              id="arrow-core"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 1 L 10 5 L 0 9 z" fill="#fbbf24" />
            </marker>
            <marker
              id="arrow-cyan"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 1 L 10 5 L 0 9 z" fill="#38bdf8" />
            </marker>
            <marker
              id="arrow-violet"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 1 L 10 5 L 0 9 z" fill="#c084fc" />
            </marker>
            <marker
              id="arrow-preview-gold"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 1 L 10 5 L 0 9 z" fill="#fbbf24" />
            </marker>
            <marker
              id="arrow-path-danger"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 1 L 10 5 L 0 9 z" fill="#f87171" />
            </marker>
          </defs>
          <TacticalBoardBaseLayers
            sim={sim}
            snapshot={snapshot}
            cols={cols}
            rows={rows}
            svgW={svgW}
            hitTileSet={hitTileSet}
            hoveredSourceUnitId={hoveredSourceUnitId}
            selectedAllyId={selectedAllyId}
            moveGuideAllowedSet={moveGuideAllowedSet}
            overlapBossLayouts={overlapBossLayouts}
            focusRangeOverlay={focusRangeOverlay}
            boardAllySummons={boardAllySummons}
            supplyLines={supplyLines}
            onClearSelection={handleBoardClearSelection}
            onHoverSource={onHoverSource}
          />

          <TacticalBoardEntities
            sim={sim}
            snapshot={snapshot}
            resourceSnapshot={resourceSnapshot}
            overlapBossLayouts={overlapBossLayouts}
            regularEnemyLayouts={regularEnemyLayouts}
            actorActivities={actorActivities}
            allyRangeAuraTipMap={allyRangeAuraTipMap}
            boardAllySummons={boardAllySummons}
            focusRangeOverlay={focusRangeOverlay}
            selectedAllyId={selectedAllyId}
            hoveredSourceUnitId={hoveredSourceUnitId}
            hoveredCommandId={hoveredCommandId}
            isEditMode={isEditMode}
            isMobileViewport={isMobileViewport}
            activeEditorActorId={activeEditorActorId}
            unitDrag={unitDrag}
            previewMatchedAllyId={previewMatchedAllyId}
            suppressAllyClickUntilRef={suppressAllyClickUntilRef}
            shouldUseTapCard={shouldUseTapCard}
            onSetTappedEntity={setTappedEntity}
            onSelectEnemy={onSelectEnemy}
            onSelectAlly={onSelectAlly}
            onSelectAllySummon={handleSelectAllySummon}
            onToggleActiveEditorActor={onToggleActiveEditorActor}
            onHoverSource={onHoverSource}
            onHoverCommand={onHoverCommand}
            onHoverAllySummon={setHoveredAllySummonId}
            onAllyPointerDown={handleAllyPointerDown}
            onAllySummonPointerDown={handleAllySummonPointerDown}
          />

          <TacticalBoardEffectLayers
            snapshot={snapshot}
            chiefPos={chief_pos}
            svgW={svgW}
            svgH={svgH}
            hoveredCommandId={hoveredCommandId}
            actionArrows={actionArrows}
            positionedPopups={positionedPopups}
            sourceRectByPopupId={sourceRectByPopupId}
            unitDrag={unitDrag}
            unitDragHoveredTile={unitDragHoveredTile}
            unitDragIsValid={unitDragIsValid}
            unitDragMovesExhausted={unitDragMovesExhausted}
            unitDragOutOfRange={unitDragOutOfRange}
            unitDragSwapAlly={unitDragSwapAlly}
            activePreviewSpec={activePreviewSpec}
            activePreviewTargeting={activePreviewTargeting}
            previewAreaTiles={previewAreaTiles}
            previewMatchedEnemyIds={previewMatchedEnemyIds}
            enemyLayouts={enemyLayouts}
            highlightedActionPreview={highlightedActionPreview}
            isPickingTile={isPickingTile}
            targetingAction={targetingAction}
            onHoverCommand={onHoverCommand}
            onHoverSource={onHoverSource}
          />

          <TacticalBoardInteractionLayers
            sim={sim}
            snapshot={snapshot}
            cols={cols}
            rows={rows}
            chiefPos={chief_pos}
            isPickingTile={isPickingTile}
            pickingIsAllyMove={pickingIsAllyMove}
            pickedPos={pickedPos}
            hoveredPickTile={hoveredPickTile}
            onHoverPickTile={setHoveredPickTile}
            onPickTile={onPickTile}
            targetingAction={targetingAction}
            activePreviewTargeting={activePreviewTargeting}
            hoveredTargetTile={hoveredTargetTile}
            onHoverTargetTile={setHoveredTargetTile}
            onExecuteTargetingAtTile={onExecuteTargetingAtTile}
            stagePaintTool={stagePaintTool}
            hoveredStageTile={hoveredStageTile}
            onHoverStageTile={setHoveredStageTile}
            onStagePaintPointerDown={handleStagePaintPointerDown}
            isPickingStageEnemyPos={isPickingStageEnemyPos}
            pickingStageEnemy={pickingStageEnemy}
            onPickStageEnemyPos={onPickStageEnemyPos}
            stagePreviewEnemy={stagePreviewEnemy}
            isPickingStagePathPoint={isPickingStagePathPoint}
            onPickStagePathPoint={onPickStagePathPoint}
          />
        </svg>

        <TacticalBoardHudOverlays
          sim={sim}
          isEditMode={isEditMode}
          isMobileViewport={isMobileViewport}
          isAutoHoldPaused={isAutoHoldPaused}
          isPickingTile={isPickingTile}
          pickingTargetLabel={pickingTargetLabel}
          onCancelPickTile={onCancelPickTile}
          targetingAction={targetingAction}
          onCancelTargeting={onCancelTargeting}
          stagePaintTool={stagePaintTool}
          onExitStagePaint={onExitStagePaint}
          isPickingStageEnemyPos={isPickingStageEnemyPos}
          pickingStageEnemy={pickingStageEnemy}
          onCancelPickStageEnemyPos={onCancelPickStageEnemyPos}
          stagePreviewEnemy={stagePreviewEnemy}
          isPickingStagePathPoint={isPickingStagePathPoint}
          onCancelPickStagePathPoint={onCancelPickStagePathPoint}
          isStageBoardModeActive={isStageBoardModeActive}
          unitDrag={unitDrag}
          shouldShowUnitSkillPopup={shouldShowUnitSkillPopup}
          unitSkillPopupPos={unitSkillPopupPos}
          popupRef={popupRef}
          activeEditorActorId={activeEditorActorId}
          activeConvict={activeConvict}
          activePopupSkills={activePopupSkills}
          onDeactivateEditorActor={onDeactivateEditorActor}
          onClearSelection={onClearSelection}
          onStartSkillButtonDrag={handleStartSkillButtonDrag}
          onActionButtonClick={handleActionButtonClick}
          stageMoveHud={stageMoveHud}
          stageMoveTipLines={stageMoveTipLines}
          showPotestasOrb={showPotestasOrb}
          activePotestas={activePotestas}
          chiefPotestasHud={chiefPotestasHud}
          chiefPotestasHudLayout={chiefPotestasHudLayout}
        />
      </div>

      {/* モバイル／タッチ入力時のホバー脱却タップ詳細カード（盤面直下表示・外タップ／×で閉じる） */}
      <MobileEntityCard
        card={resolvedTappedCard}
        onClose={() => setTappedEntity(null)}
        onOpenFormula={(enemyId) => onSelectEnemy(enemyId)}
      />

      {/* 盤面下ドック方式（skillPaletteMode === 'dock' 選択時は常時固定高さ予約し、編集モード切替時の 0px シフトを保証） */}
      {skillPaletteMode === 'dock' && onToggleActiveEditorActor && (
        <BoardActionDock
          sim={sim}
          isEditMode={isEditMode}
          activeEditorActorId={activeEditorActorId}
          onToggleActiveActor={onToggleActiveEditorActor}
          targetingAction={targetingAction}
          onStartSkillDrag={handleStartSkillButtonDrag}
          onActionButtonClick={handleActionButtonClick}
        />
      )}

      <div className="board-footer">
        <div className="header-group">
          <span className="legend-item">
            <span className="legend-dot" style={{ background: '#0284c7' }} />
            {t('board.legendCast')}
          </span>
          <span className="legend-item">
            <span className="legend-dot" style={{ background: '#c2410c' }} />
            {t('board.legendDelayedHit')}
          </span>
          <span className="legend-item">
            <span className="legend-dot" style={{ background: '#fb923c' }} />
            {t('board.legendExposeCum')}
          </span>
          <span className="legend-item">
            <span className="legend-dot" style={{ background: '#38bdf8' }} />
            {t('board.legendBroken')}
          </span>
          <span className="legend-item">
            <span className="legend-dot" style={{ background: '#c084fc' }} />
            {t('board.legendField')}
          </span>
          <span className="legend-item">
            <span className="legend-dot" style={{ background: '#fb7185' }} />
            {t('board.legendDmgFlash')}
          </span>
          {tileAttrSummary.blockedCount > 0 && (
            <span
              className="legend-item"
              {...tooltip.bind(
                {
                  title: t('board.legendBlocked'),
                  lines: [t('board.blockedTileTipDesc')],
                  accent: 'amber',
                },
                { includeFocus: false }
              )}
            >
              <span className="legend-dot legend-swatch-blocked" />
              {t('board.legendBlocked')}
            </span>
          )}
          {tileAttrSummary.allyBlockedCount > 0 && (
            <span
              className="legend-item"
              {...tooltip.bind(
                {
                  title: t('board.legendAllyBlocked'),
                  lines: [t('board.allyBlockedTileTipDesc')],
                  accent: 'violet',
                },
                { includeFocus: false }
              )}
            >
              <span className="legend-dot legend-swatch-ally-blocked" />
              {t('board.legendAllyBlocked')}
            </span>
          )}
          {boardAllySummons.length > 0 && (
            <span
              className="legend-item"
              {...tooltip.bind(
                {
                  title: t('board.legendAllySummon'),
                  lines: [t('board.legendAllySummonDesc')],
                  accent: 'emerald',
                },
                { includeFocus: false }
              )}
            >
              <span className="legend-dot legend-swatch-ally-summon" />
              {t('board.legendAllySummon')}
            </span>
          )}
          {!focusRangeOverlay.isSuppressed && focusRangeOverlay.hasAttackRange && (
            <span className="legend-item">
              <span className="legend-dot legend-swatch-attack-range" />
              {t('board.legendAttackRange')}
            </span>
          )}
          {!focusRangeOverlay.isSuppressed && focusRangeOverlay.spatialAuras.length > 0 && (
            <span className="legend-item">
              <span className="legend-dot legend-swatch-spatial-aura" />
              {t('board.legendSpatialAura')}
            </span>
          )}
          {!focusRangeOverlay.isSuppressed &&
            focusRangeOverlay.spatialAuras.some((a) => !a.isAllBoard && a.overlapTiles.length > 0) && (
              <span className="legend-item">
                <span className="legend-dot legend-swatch-aura-overlap" />
                {t('board.legendAuraOverlap')}
              </span>
            )}
        </div>
        <span
          className="board-footer-hint"
          {...tooltip.bind(
            {
              title: t('board.title'),
              lines: [isEditMode ? t('board.footerEditHint') : t('board.footerHint')],
              accent: isEditMode ? 'amber' : 'cyan',
            },
            { includeFocus: false }
          )}
        >
          {isEditMode ? t('board.footerEditHint') : t('board.footerHint')}
        </span>
      </div>

      {/* スキル／局長権能 ドラッグ中のフローティングゴーストピル */}
      <TacticalBoardDragGhost skillDrag={skillDrag} />
    </section>
  );
}