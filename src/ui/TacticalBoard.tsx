// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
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
import {
  resolveEnemyFootprintDims,
  type DamageBreakdown,
  type EnemyInstance,
  type GridPos,
  type GridSize,
} from '../schema/index.ts';
import { BoardActionDock, getSkillCategoryTagKey } from './BoardActionDock.tsx';
import {
  MobileEntityCard,
  type MobileEntityCardData,
  type MobileEntityKind,
} from './MobileEntityCard.tsx';
import {
  MOBILE_CHIEF_HUD_SCALE,
  type ViewportLayoutMode,
} from './viewport_layout.ts';
import {
  computeChiefPotestasHudLayout,
  computeStandardEnergyHudLayout,
  formatHudNumber,
  getOverlimitBuffBadgeGeometry,
  OVERLIMIT_HUD_VIEWBOX_SIZE,
  resolveAllyBoardHudModel,
  resolveBoardAllySummonTokens,
  resolveBoardFocusRangeOverlay,
  resolveChiefPotestasDockTarget,
  resolveChiefPotestasHudModel,
  resolveStageMoveHudModel,
  type AllyBoardHudModel,
  type BoardAllySummonToken,
  type BoardFocusRangeOverlay,
} from './board_hud.ts';
import {
  canMoveUnitToTile,
  inspectActionTargeting,
  isAllyMoveCommand,
  resolveBoardOccupantAtTile,
} from './chart_editor.ts';
import {
  checkEnemyPathBlockedCollision,
  clampEnemyOriginPos,
  type StagePaintTool,
} from './stage_editor.ts';
import { getStagePaintToolLabelKey } from './StageEditorPane.tsx';
import { useTooltip } from './TooltipLayer.tsx';
import type {
  BoardPopupInput,
  BoardRect,
  BoardSkillDragState,
  BoardTargetingState,
  CommandCausalIndex,
  DamageDisplayMode,
  EasyReplayActionKind,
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
  computeAllyBadgeStackLayout,
  computeBoardUnitPopupPosition,
  formatEstimatedDamage,
  formatWaveAdvanceReason,
  formatWaveCumulativeLossLabel,
  formatWaveLossLabel,
  getBoardActorActivitiesAt,
  getTendencyBg,
  getTendencyColor,
  getTendencyDisplayName,
  getTendencyShort,
  getWaveAdvanceReasonIcon,
  layoutBoardPopups,
  makeCompactActionName,
  resolveActionLabel,
  resolveActorName,
  resolveBoardTileVisualMeta,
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

interface ActiveUnitDragState {
  unitId: string;
  fromPos: GridPos;
  hoveredTile: GridPos | null;
}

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

function parseSize(size: GridSize): { w: number; h: number } {
  const [wStr, hStr] = size.split('x');
  return {
    w: Math.max(1, Number(wStr) || 1),
    h: Math.max(1, Number(hStr) || 1),
  };
}

function tileCenter(x: number, y: number): { cx: number; cy: number } {
  return {
    cx: PAD_X + (x + 0.5) * CELL_SIZE,
    cy: PAD_TOP + (y + 0.5) * CELL_SIZE,
  };
}

function enemyCenter(
  x: number,
  y: number,
  size: GridSize,
  footprintDims?: { w: number; h: number }
): { cx: number; cy: number } {
  const { w, h } = footprintDims ?? parseSize(size);
  return {
    cx: PAD_X + (x + w * 0.5) * CELL_SIZE,
    cy: PAD_TOP + (y + h * 0.5) * CELL_SIZE,
  };
}

function buildHexPoints(cx: number, cy: number, r: number): string {
  const pts: string[] = [];
  for (let i = 0; i < 6; i += 1) {
    const angle = ((i * 60 - 90) * Math.PI) / 180;
    pts.push(`${(cx + r * Math.cos(angle)).toFixed(2)},${(cy + r * Math.sin(angle)).toFixed(2)}`);
  }
  return pts.join(' ');
}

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

  const arrowMap = new Map<
    string,
    {
      key: string;
      commandId?: string;
      sourceUnitId?: string;
      from: { cx: number; cy: number };
      to: { cx: number; cy: number };
      color: string;
      priority: number;
      dashed?: boolean;
      label?: string;
      tooltip?: TooltipContent;
    }
  >();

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
    actionArrows.push({
      key: `move:${mv.id}`,
      commandId: mv.commandId,
      sourceUnitId: mv.actor,
      from: fromPt,
      to: toPt,
      color: isCancelMove ? '#c084fc' : '#94a3b8',
      priority: 0,
      dashed: true,
      tooltip: {
        title: `${resolveActorName(sim.dataset, mv.actor, locale)} — ${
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
        accent: isCancelMove ? 'violet' : 'cyan',
      },
    });
  }

  // クモの巣防止: 選択中の敵または味方がある時のみ供給ラインを描画する
  const supplyLines: Array<{
    key: string;
    sourceUnitId: string;
    from: { cx: number; cy: number };
    to: { cx: number; cy: number };
    color: string;
    emphasized: boolean;
  }> = [];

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

  const enemyLayouts = appearedEnemies.map((enemy) => {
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
    const anchor = isAreaSpecSelfAnchored(activePreviewTargeting.previewArea)
      ? (snapshot.allies[activePreviewSpec.actorId]?.pos ?? activePreviewSpec.tile)
      : activePreviewSpec.tile;
    return resolveAreaTiles(activePreviewTargeting.previewArea, {
      anchor,
      board: { cols, rows },
    });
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
    return null;
  }, [
    sim.stage.move_restriction,
    sim.stage.move_restriction_anchor,
    isStageBoardModeActive,
    unitDrag,
    isPickingTile,
    pickingIsAllyMove,
    isEditMode,
    targetingAction,
    activeEditorActorId,
    selectedAllyId,
    snapshot.allies,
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
  const unitDragSwapAlly = (() => {
    if (!unitDrag || !unitDragHoveredTile || !unitDragIsValid) {
      return null;
    }
    const allyPosMap: Record<string, GridPos> = {};
    for (const a of Object.values(snapshot.allies)) {
      allyPosMap[a.convictId] = a.pos;
    }
    const occupantId = resolveBoardOccupantAtTile(allyPosMap, unitDragHoveredTile, unitDrag.unitId);
    return occupantId ? (snapshot.allies[occupantId] ?? null) : null;
  })();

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
      {(() => {
        let resolvedTappedCard: MobileEntityCardData | null = null;
        return (
          <>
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

          {/* 1. グリッド背景（完全侵入不可［岩］・味方侵入不可［敵専用］・出怪口・局長マスを区別） */}
          {Array.from({ length: rows }).map((_, y) =>
            Array.from({ length: cols }).map((__, x) => {
              const key = `${x},${y}`;
              const tileMeta = resolveBoardTileVisualMeta(sim.stage, x, y);
              const { isBlocked, isAllyBlocked, isSpawn, isChief } = tileMeta;
              const isHitTile = hitTileSet.has(key);
              const rx = PAD_X + x * CELL_SIZE;
              const ry = PAD_TOP + y * CELL_SIZE;
              const tileTooltipBind = isBlocked
                ? tooltip.bind(
                    {
                      title: t('board.blockedTileTipTitle', { x, y }),
                      lines: [t('board.blockedTileTipDesc')],
                      accent: 'amber',
                    },
                    { includeFocus: false }
                  )
                : isAllyBlocked
                  ? tooltip.bind(
                      {
                        title: t('board.allyBlockedTileTipTitle', { x, y }),
                        lines: [t('board.allyBlockedTileTipDesc')],
                        accent: 'violet',
                      },
                      { includeFocus: false }
                    )
                  : {};

              return (
                <g key={key} onClick={handleBoardClearSelection} {...tileTooltipBind}>
                  <rect
                    x={rx + 2}
                    y={ry + 2}
                    width={CELL_SIZE - 4}
                    height={CELL_SIZE - 4}
                    rx={6}
                    fill={tileMeta.fill}
                    stroke={tileMeta.stroke}
                    strokeWidth={tileMeta.strokeWidth}
                    strokeDasharray={tileMeta.strokeDasharray}
                  />
                  {isHitTile && (
                    <rect
                      x={rx + 3}
                      y={ry + 3}
                      width={CELL_SIZE - 6}
                      height={CELL_SIZE - 6}
                      rx={5}
                      fill="rgba(251, 113, 133, 0.22)"
                      stroke="#fb7185"
                      strokeWidth={1.6}
                    />
                  )}
                  <text
                    x={rx + 7}
                    y={ry + 14}
                    fontSize="9"
                    fill={isBlocked ? '#94a3b8' : isAllyBlocked ? '#f9a8d4' : '#52627f'}
                    fontFamily="Consolas, monospace"
                  >
                    {x},{y}
                  </text>
                  {isSpawn && (
                    <text
                      x={rx + CELL_SIZE - 6}
                      y={ry + CELL_SIZE - 7}
                      textAnchor="end"
                      fontSize="9"
                      fontWeight="700"
                      fill="#fda4af"
                    >
                      {t('board.spawnTile')}
                    </text>
                  )}
                  {isBlocked && (
                    <g style={{ pointerEvents: 'none' }}>
                      {/* 岩・障害物（完全侵入不可）の幾何学アイコン＋コンパクトラベル */}
                      <polygon
                        points={`${rx + CELL_SIZE / 2 - 12},${ry + CELL_SIZE / 2 + 5} ${rx + CELL_SIZE / 2 - 8},${ry + CELL_SIZE / 2 - 7} ${rx + CELL_SIZE / 2 + 1},${ry + CELL_SIZE / 2 - 11} ${rx + CELL_SIZE / 2 + 11},${ry + CELL_SIZE / 2 - 4} ${rx + CELL_SIZE / 2 + 13},${ry + CELL_SIZE / 2 + 5}`}
                        fill="rgba(71, 85, 105, 0.72)"
                        stroke="#94a3b8"
                        strokeWidth={1.4}
                        strokeLinejoin="round"
                      />
                      <line
                        x1={rx + CELL_SIZE / 2 - 3}
                        y1={ry + CELL_SIZE / 2 - 6}
                        x2={rx + CELL_SIZE / 2 + 4}
                        y2={ry + CELL_SIZE / 2 + 1}
                        stroke="#cbd5e1"
                        strokeWidth={1.1}
                        opacity={0.75}
                      />
                      <text
                        x={rx + CELL_SIZE / 2}
                        y={ry + CELL_SIZE / 2 + 19}
                        textAnchor="middle"
                        fontSize="9.5"
                        fontWeight="700"
                        fill="#cbd5e1"
                      >
                        {t('board.blockedTile')}
                      </text>
                    </g>
                  )}
                  {isAllyBlocked && (
                    <g style={{ pointerEvents: 'none' }}>
                      {/* 味方侵入不可（敵専用レーン・穴）の立入禁止アイコン＋コンパクトラベル */}
                      <circle
                        cx={rx + CELL_SIZE / 2}
                        cy={ry + CELL_SIZE / 2 - 3}
                        r={9}
                        fill="rgba(219, 39, 119, 0.14)"
                        stroke="#f472b6"
                        strokeWidth={1.5}
                      />
                      <line
                        x1={rx + CELL_SIZE / 2 - 6}
                        y1={ry + CELL_SIZE / 2 + 3}
                        x2={rx + CELL_SIZE / 2 + 6}
                        y2={ry + CELL_SIZE / 2 - 9}
                        stroke="#f472b6"
                        strokeWidth={1.6}
                      />
                      <text
                        x={rx + CELL_SIZE / 2}
                        y={ry + CELL_SIZE / 2 + (isSpawn ? 14 : 18)}
                        textAnchor="middle"
                        fontSize="9"
                        fontWeight="700"
                        fill="#f9a8d4"
                      >
                        {t('board.allyBlockedTile')}
                      </text>
                    </g>
                  )}
                  {isChief && (
                    <g>
                      <circle
                        cx={rx + CELL_SIZE / 2}
                        cy={ry + CELL_SIZE / 2 - 5}
                        r={15}
                        fill={
                          hoveredSourceUnitId === 'chief'
                            ? 'rgba(234, 179, 8, 0.35)'
                            : 'rgba(234, 179, 8, 0.16)'
                        }
                        stroke={hoveredSourceUnitId === 'chief' ? '#fde047' : '#ca8a04'}
                        strokeWidth={hoveredSourceUnitId === 'chief' ? 2.5 : 1.5}
                      />
                      <text
                        x={rx + CELL_SIZE / 2}
                        y={ry + CELL_SIZE / 2 - 1}
                        textAnchor="middle"
                        fontSize="12"
                        fontWeight="700"
                        fill="#fde047"
                      >
                        ★
                      </text>
                      <rect
                        x={rx + CELL_SIZE / 2 - 22}
                        y={ry + CELL_SIZE / 2 + 12}
                        width={44}
                        height={16}
                        rx={5}
                        fill="rgba(15, 23, 42, 0.94)"
                        stroke={hoveredSourceUnitId === 'chief' ? '#fde047' : '#ca8a04'}
                        strokeWidth={1.1}
                      />
                      <text
                        x={rx + CELL_SIZE / 2}
                        y={ry + CELL_SIZE / 2 + 23.5}
                        textAnchor="middle"
                        fontSize="10"
                        fontWeight="700"
                        fill="#fef08a"
                      >
                        {t('board.chiefLabel')}
                      </text>
                    </g>
                  )}
                </g>
              );
            })
          )}

          {/* 1.25. 移動範囲制限の視覚ガイド（編集モードで対象ユニット選択・ドラッグ・移動先ピックアップ中のみ表示・pointer-events: none） */}
          {moveGuideAllowedSet && (
            <g className="board-move-restriction-guide" style={{ pointerEvents: 'none' }}>
              {Array.from({ length: rows }).map((_, y) =>
                Array.from({ length: cols }).map((__, x) => {
                  const key = `${x},${y}`;
                  const rx = PAD_X + x * CELL_SIZE;
                  const ry = PAD_TOP + y * CELL_SIZE;
                  const isAllowed =
                    moveGuideAllowedSet.has(key) && canMoveUnitToTile(sim.stage, { x, y });
                  return isAllowed ? (
                    <rect
                      key={`mv-guide-${key}`}
                      x={rx + 3}
                      y={ry + 3}
                      width={CELL_SIZE - 6}
                      height={CELL_SIZE - 6}
                      rx={5}
                      fill="rgba(56, 189, 248, 0.13)"
                      stroke="rgba(56, 189, 248, 0.72)"
                      strokeWidth={1.6}
                      strokeDasharray="4 2.5"
                    />
                  ) : (
                    <rect
                      key={`mv-guide-${key}`}
                      x={rx + 2}
                      y={ry + 2}
                      width={CELL_SIZE - 4}
                      height={CELL_SIZE - 4}
                      rx={5}
                      fill="rgba(8, 12, 22, 0.48)"
                      stroke="rgba(244, 63, 94, 0.22)"
                      strokeWidth={1}
                    />
                  );
                })
              )}
            </g>
          )}

          {/* 1.5. 巨大ボス下層（allow_ally_overlap: true のダメージ判定床レイヤー・pointer-events: none で味方操作非干渉） */}
          {overlapBossLayouts.map((layout) => {
            const { enemy, floorRect, isSelected, isHovered, hasHitNow, w, h } = layout;
            const floorBorder = hasHitNow
              ? '#fb7185'
              : isSelected
                ? '#38bdf8'
                : isHovered
                  ? '#fde047'
                  : enemy.coreState === 'broken'
                    ? '#38bdf8'
                    : enemy.coreState === 'exposed'
                      ? '#fb923c'
                      : '#e11d48';
            const floorFill = hasHitNow
              ? 'rgba(251, 113, 133, 0.24)'
              : enemy.coreState === 'broken'
                ? 'rgba(56, 189, 248, 0.14)'
                : 'rgba(225, 29, 72, 0.15)';
            return (
              <g
                key={`giant-boss-floor-${enemy.instanceId}`}
                opacity={enemy.targetable ? 1 : 0.45}
                style={{ pointerEvents: 'none' }}
              >
                <rect
                  x={floorRect.x}
                  y={floorRect.y}
                  width={floorRect.width}
                  height={floorRect.height}
                  rx={10}
                  fill={floorFill}
                />
                <rect
                  x={floorRect.x}
                  y={floorRect.y}
                  width={floorRect.width}
                  height={floorRect.height}
                  rx={10}
                  fill="url(#giantBossFloorHatch)"
                  stroke={floorBorder}
                  strokeWidth={hasHitNow || isSelected ? 2.6 : 1.8}
                  strokeOpacity={0.92}
                />
                {/* 巨大ボス占有フットプリント内の各マス境界補助枠（範囲攻撃の判定域を一目で視認） */}
                {enemy.footprint.map((ft) => (
                  <rect
                    key={`gb-tile-${enemy.instanceId}-${ft.x}-${ft.y}`}
                    x={PAD_X + ft.x * CELL_SIZE + 4}
                    y={PAD_TOP + ft.y * CELL_SIZE + 4}
                    width={CELL_SIZE - 8}
                    height={CELL_SIZE - 8}
                    rx={5}
                    fill="none"
                    stroke={
                      enemy.coreState === 'broken'
                        ? 'rgba(56, 189, 248, 0.24)'
                        : 'rgba(244, 63, 94, 0.24)'
                    }
                    strokeWidth={1}
                    strokeDasharray="3 3"
                  />
                ))}
                {/* 下端左寄りに控えめなフットプリント表記（味方コマと非干渉） */}
                <text
                  x={floorRect.x + 8}
                  y={floorRect.y + floorRect.height - 6}
                  fontSize="9.2"
                  fontWeight="700"
                  fill={enemy.coreState === 'broken' ? 'rgba(186, 230, 253, 0.72)' : 'rgba(254, 205, 211, 0.72)'}
                  fontFamily="Consolas, monospace"
                >
                  BOSS {w}×{h}
                </text>
              </g>
            );
          })}

          {/* 2. 設置中の力場（fields）範囲オーバーレイ */}
          {snapshot.fields.map((field) => {
            const isHighlighted =
              hoveredSourceUnitId === field.sourceUnitId || selectedAllyId === field.sourceUnitId;
            const fieldLabelText = `${field.label}${
              field.remainingF !== null ? ` ${(field.remainingF / sim.fps).toFixed(1)}s` : ''
            }`;
            const isAsciiField = /^[\x20-\x7e]+$/.test(fieldLabelText);
            const labelW = Math.max(
              54,
              Math.ceil(fieldLabelText.length * (isAsciiField ? 5.6 : 6.8) + 12)
            );
            const labelX = PAD_X + field.centerPos.x * CELL_SIZE + CELL_SIZE / 2;
            const labelY = PAD_TOP + field.centerPos.y * CELL_SIZE + CELL_SIZE - 8;
            const fieldTipLines: string[] = [
              t('board.fieldSource', {
                actor: resolveActorName(sim.dataset, field.sourceUnitId, locale),
              }),
              field.remainingF !== null
                ? t('board.fieldRemaining', {
                    sec: (field.remainingF / sim.fps).toFixed(2),
                    frames: field.remainingF,
                  })
                : t('board.fieldPermanent'),
              t('board.fieldArea', {
                count: field.tiles.length,
                x: field.centerPos.x,
                y: field.centerPos.y,
              }),
            ];
            if (field.modifiers.length > 0) {
              fieldTipLines.push(
                t('board.fieldEffects', {
                  effects: field.modifiers.map((m) => resolveText(m.label, m.id)).join(' / '),
                })
              );
            }
            return (
              <g key={field.instanceId} style={{ pointerEvents: 'none' }}>
                {field.tiles.map((t) => (
                  <rect
                    key={`${field.instanceId}-${t.x}-${t.y}`}
                    x={PAD_X + t.x * CELL_SIZE + 4}
                    y={PAD_TOP + t.y * CELL_SIZE + 4}
                    width={CELL_SIZE - 8}
                    height={CELL_SIZE - 8}
                    rx={5}
                    fill={
                      isHighlighted ? 'rgba(192, 132, 252, 0.28)' : 'rgba(192, 132, 252, 0.14)'
                    }
                    stroke={isHighlighted ? '#e9d5ff' : 'rgba(192, 132, 252, 0.55)'}
                    strokeWidth={isHighlighted ? 2 : 1.2}
                    strokeDasharray="4 3"
                  />
                ))}
                <g
                  style={{ pointerEvents: 'auto', cursor: 'help' }}
                  onMouseEnter={() => onHoverSource(field.sourceUnitId)}
                  onMouseLeave={() => onHoverSource(null)}
                  {...tooltip.bind(
                    {
                      title: t('board.fieldTitle', { label: field.label }),
                      badge: 'FIELD',
                      lines: fieldTipLines,
                      accent: 'violet',
                    },
                    { stopPropagation: true, includeFocus: false }
                  )}
                >
                  <rect
                    x={labelX - labelW / 2}
                    y={labelY - 10.5}
                    width={labelW}
                    height={14}
                    rx={4}
                    fill="rgba(18, 12, 32, 0.86)"
                    stroke={isHighlighted ? '#e9d5ff' : 'rgba(192, 132, 252, 0.65)'}
                    strokeWidth={1}
                  />
                  <text
                    x={labelX}
                    y={labelY}
                    textAnchor="middle"
                    fontSize="9.2"
                    fontWeight="700"
                    fill="#f3e8ff"
                  >
                    {fieldLabelText}
                  </text>
                </g>
              </g>
            );
          })}

          {/* 2.2. フォーカス対象の現在有効攻撃射程 ＆ 空間オーラ範囲（pointer-events: none で操作を一切妨害しない） */}
          {!focusRangeOverlay.isSuppressed &&
            (focusRangeOverlay.hasAttackRange || focusRangeOverlay.spatialAuras.length > 0) && (
              <g className="board-focus-range-overlay" style={{ pointerEvents: 'none' }}>
                {/* 2.2a. 現在有効攻撃射程（未定義キャラは空・再構築／バフ変化をリアルタイム反映） */}
                {focusRangeOverlay.hasAttackRange &&
                  (focusRangeOverlay.attackRangeIsAllBoard ? (
                    <g>
                      <rect
                        x={PAD_X - 2}
                        y={PAD_TOP - 2}
                        width={cols * CELL_SIZE + 4}
                        height={rows * CELL_SIZE + 4}
                        rx={8}
                        fill="rgba(56, 189, 248, 0.03)"
                        stroke="#38bdf8"
                        strokeWidth={2}
                        strokeOpacity={0.72}
                        strokeDasharray="6 3"
                      />
                      {!focusRangeOverlay.spatialAuras.some((a) => a.isAllBoard) &&
                        focusRangeOverlay.ownerUnitId && (() => {
                          const pillText = t('board.overlayAllBoardRangePill', {
                            owner: resolveActorName(
                              sim.dataset,
                              focusRangeOverlay.ownerUnitId,
                              locale
                            ),
                          });
                          const isAscii = /^[\x20-\x7e]+$/.test(pillText);
                          const pillW = Math.min(
                            svgW - 12,
                            Math.max(120, Math.ceil(pillText.length * (isAscii ? 5.6 : 7.8) + 16))
                          );
                          const pillY = PAD_TOP + rows * CELL_SIZE + 6;
                          return (
                            <g>
                              <rect
                                x={(svgW - pillW) / 2}
                                y={pillY}
                                width={pillW}
                                height={17}
                                rx={5}
                                fill="rgba(8, 22, 38, 0.92)"
                                stroke="#38bdf8"
                                strokeWidth={1.1}
                              />
                              <text
                                x={svgW / 2}
                                y={pillY + 11.6}
                                textAnchor="middle"
                                fontSize="9.2"
                                fontWeight="700"
                                fill="#bae6fd"
                              >
                                {pillText}
                              </text>
                            </g>
                          );
                        })()}
                    </g>
                  ) : (
                    <g>
                      {focusRangeOverlay.attackRangeTiles.map((tile) => {
                        const tx = PAD_X + tile.x * CELL_SIZE;
                        const ty = PAD_TOP + tile.y * CELL_SIZE;
                        return (
                          <g key={`focus-atk-range-${tile.x}-${tile.y}`}>
                            <rect
                              x={tx + 3}
                              y={ty + 3}
                              width={CELL_SIZE - 6}
                              height={CELL_SIZE - 6}
                              rx={5}
                              fill={
                                focusRangeOverlay.attackRangeHasDynamicPatches
                                  ? 'rgba(56, 189, 248, 0.13)'
                                  : 'rgba(56, 189, 248, 0.095)'
                              }
                              stroke={
                                focusRangeOverlay.attackRangeHasDynamicPatches
                                  ? '#7dd3fc'
                                  : 'rgba(56, 189, 248, 0.56)'
                              }
                              strokeWidth={
                                focusRangeOverlay.attackRangeHasDynamicPatches ? 1.65 : 1.3
                              }
                              strokeDasharray={
                                focusRangeOverlay.attackRangeHasDynamicPatches ? '5 3' : undefined
                              }
                            />
                          </g>
                        );
                      })}
                    </g>
                  ))}

                {/* 2.2b. 空間オーラ範囲（本体／召喚物／重複分類・戦場全体時は目に優しい外周フレーム表現へ自動切替） */}
                {focusRangeOverlay.spatialAuras.map((aura) => {
                  if (aura.isAllBoard) {
                    const isDoubleActive = aura.maxActiveStacksOnBoard >= 2;
                    const frameStroke = isDoubleActive ? '#fde047' : '#34d399';
                    const veilFill = isDoubleActive
                      ? 'rgba(250, 204, 21, 0.032)'
                      : 'rgba(52, 211, 153, 0.032)';
                    const pillText = t('board.overlayAllBoardAuraPill', {
                      label: aura.label,
                      maxStacks: aura.maxStacks,
                      activeStacks: aura.maxActiveStacksOnBoard,
                    });
                    const isAscii = /^[\x20-\x7e]+$/.test(pillText);
                    const pillW = Math.min(
                      svgW - 12,
                      Math.max(150, Math.ceil(pillText.length * (isAscii ? 5.2 : 7.0) + 18))
                    );
                    const pillY = PAD_TOP + rows * CELL_SIZE + 6;
                    return (
                      <g key={`focus-aura-all-${aura.modifierId}`}>
                        <rect
                          x={PAD_X - 3}
                          y={PAD_TOP - 3}
                          width={cols * CELL_SIZE + 6}
                          height={rows * CELL_SIZE + 6}
                          rx={9}
                          fill={veilFill}
                          stroke={frameStroke}
                          strokeWidth={2.2}
                          strokeOpacity={0.82}
                        />
                        {isDoubleActive && (
                          <rect
                            x={PAD_X + 1}
                            y={PAD_TOP + 1}
                            width={cols * CELL_SIZE - 2}
                            height={rows * CELL_SIZE - 2}
                            rx={6}
                            fill="none"
                            stroke="#34d399"
                            strokeWidth={1.3}
                            strokeOpacity={0.68}
                            strokeDasharray="6 4"
                          />
                        )}
                        <rect
                          x={(svgW - pillW) / 2}
                          y={pillY}
                          width={pillW}
                          height={17}
                          rx={5}
                          fill="rgba(7, 20, 24, 0.94)"
                          stroke={frameStroke}
                          strokeWidth={1.15}
                        />
                        <text
                          x={svgW / 2}
                          y={pillY + 11.6}
                          textAnchor="middle"
                          fontSize="8.8"
                          fontWeight="700"
                          fill={isDoubleActive ? '#fef08a' : '#a7f3d0'}
                        >
                          {pillText}
                        </text>
                      </g>
                    );
                  }

                  return (
                    <g key={`focus-aura-${aura.modifierId}`}>
                      {aura.tiles.map((tile) => {
                        const tx = PAD_X + tile.pos.x * CELL_SIZE;
                        const ty = PAD_TOP + tile.pos.y * CELL_SIZE;
                        const isOverlap = tile.kind === 'overlap';
                        const isSummonOnly = tile.kind === 'summon_only';
                        const isStackable = aura.maxStacks > 1;
                        return (
                          <g key={`aura-${aura.modifierId}-${tile.pos.x}-${tile.pos.y}`}>
                            <rect
                              x={tx + 4}
                              y={ty + 4}
                              width={CELL_SIZE - 8}
                              height={CELL_SIZE - 8}
                              rx={5}
                              fill={
                                isOverlap
                                  ? isStackable
                                    ? 'rgba(250, 204, 21, 0.13)'
                                    : 'rgba(45, 212, 191, 0.15)'
                                  : isSummonOnly
                                    ? 'rgba(251, 191, 36, 0.11)'
                                    : 'rgba(52, 211, 153, 0.12)'
                              }
                              stroke={
                                isOverlap
                                  ? isStackable
                                    ? '#fde047'
                                    : '#5eead4'
                                  : isSummonOnly
                                    ? 'rgba(251, 191, 36, 0.68)'
                                    : 'rgba(52, 211, 153, 0.58)'
                              }
                              strokeWidth={isOverlap ? 1.85 : 1.4}
                              strokeDasharray={isSummonOnly ? '5 3' : undefined}
                            />
                            {isOverlap && (
                              <>
                                <rect
                                  x={tx + 4}
                                  y={ty + 4}
                                  width={CELL_SIZE - 8}
                                  height={CELL_SIZE - 8}
                                  rx={5}
                                  fill={
                                    isStackable
                                      ? 'url(#spatialAuraOverlapHatch)'
                                      : 'url(#spatialAuraOverlapSingleHatch)'
                                  }
                                />
                                <text
                                  x={tx + CELL_SIZE - 6}
                                  y={ty + 13}
                                  textAnchor="end"
                                  fontSize="7.5"
                                  fontWeight="800"
                                  fill={isStackable ? '#fef08a' : '#99f6e4'}
                                  opacity={0.92}
                                >
                                  {tile.effectiveStacks >= 2
                                    ? `×${tile.effectiveStacks}`
                                    : t('board.overlayAuraOverlapTag')}
                                </text>
                              </>
                            )}
                          </g>
                        );
                      })}
                    </g>
                  );
                })}
              </g>
            )}

          {/* 2.3. 召喚物フォーカス時の召喚主紐付きライン（pointer-events: none） */}
          {!focusRangeOverlay.isSuppressed &&
            focusRangeOverlay.focus?.kind === 'ally_summon' &&
            focusRangeOverlay.linkedOwnerUnitId && (() => {
              const focusSummonId = focusRangeOverlay.focus.instanceId;
              const focusedSummon = boardAllySummons.find(
                (s) => s.instanceId === focusSummonId
              );
              const ownerAlly = snapshot.allies[focusRangeOverlay.linkedOwnerUnitId];
              if (!focusedSummon || !ownerAlly) return null;
              const sumBase = tileCenter(focusedSummon.pos.x, focusedSummon.pos.y);
              const sx = sumBase.cx + focusedSummon.offsetX;
              const sy = sumBase.cy + focusedSummon.offsetY;
              const ownerPt = tileCenter(ownerAlly.pos.x, ownerAlly.pos.y);
              const ox = ownerPt.cx;
              const oy = ownerPt.cy - 4;
              if (Math.hypot(sx - ox, sy - oy) < 8) return null;
              const midX = (sx + ox) / 2;
              const midY = (sy + oy) / 2 - 18;
              return (
                <path
                  d={`M ${ox} ${oy} Q ${midX} ${midY} ${sx} ${sy}`}
                  fill="none"
                  stroke={focusedSummon.ownerColor}
                  strokeWidth={2}
                  strokeDasharray="5 3"
                  strokeOpacity={0.85}
                  style={{ pointerEvents: 'none' }}
                />
              );
            })()}

          {/* 3. 選択ユニット連動の供給ライン（未選択時は描画しない） */}
          {supplyLines.map((line) => {
            const midX = (line.from.cx + line.to.cx) / 2;
            const midY = (line.from.cy + line.to.cy) / 2 - 22;
            return (
              <path
                key={line.key}
                d={`M ${line.from.cx} ${line.from.cy} Q ${midX} ${midY} ${line.to.cx} ${line.to.cy}`}
                fill="none"
                stroke={line.color}
                strokeWidth={line.emphasized ? 3.2 : 1.8}
                strokeOpacity={line.emphasized ? 0.95 : 0.62}
                strokeDasharray={line.emphasized ? undefined : '5 4'}
                style={{ pointerEvents: 'none' }}
              />
            );
          })}

          {/* 4. 敵インスタンス（巨大ボス情報カード → 通常敵コマ。味方コマより下層に配置して味方D&D/スワップを最優先確保） */}
          {[...overlapBossLayouts, ...regularEnemyLayouts].map((layout) => {
            const {
              enemy,
              ex,
              ey,
              ew,
              eh,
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
            } = layout;

            const borderColor = hasHitNow
              ? '#fb7185'
              : isSelected
                ? '#38bdf8'
                : isHovered
                  ? '#fde047'
                  : enemy.coreState === 'broken'
                    ? '#38bdf8'
                    : enemy.coreState === 'exposed'
                      ? '#fb923c'
                      : '#e11d48';

            const coreStatusLine =
              enemy.coreState === 'broken'
                ? t('board.enemyCoreBroken', {
                    sec: (enemy.breakRemainingF / sim.fps).toFixed(2),
                    frames: enemy.breakRemainingF,
                  })
                : enemy.coreState === 'exposed'
                  ? t('board.enemyCoreExposed', {
                      current: enemy.currentCores,
                      max: enemy.maxExposedCores,
                    })
                  : enemy.hasCore
                    ? t('board.enemyCoreHidden')
                    : t('board.enemyCoreNone');

            const isEnemySummon = Boolean(enemy.isSummon);
            const linkedEnemyName =
              enemy.linkedEnemyId && snapshot.enemies[enemy.linkedEnemyId]
                ? snapshot.enemies[enemy.linkedEnemyId]!.name
                : enemy.linkedEnemyId ?? '';
            const summonRoutingBadge = isEnemySummon
              ? enemy.damageRouting === 'ignore_in_score'
                ? t('board.enemySummonRoutingIgnore')
                : enemy.damageRouting === 'transfer_to_linked_enemy'
                  ? t('board.enemySummonRoutingTransfer', { target: linkedEnemyName })
                  : t('board.enemySummonRoutingNormal')
              : null;

            const enemyWaveInfo =
              enemy.waveId !== undefined ? sim.waveResolution.waveById[enemy.waveId] : undefined;
            const enemyTipLines: string[] = [];
            if (isEnemySummon) {
              enemyTipLines.push(
                t('board.enemySummonTipSource', {
                  source: resolveActorName(sim.dataset, enemy.summonSourceUnitId ?? '', locale),
                  x: enemy.gridPos.x,
                  y: enemy.gridPos.y,
                })
              );
              if (enemy.damageRouting === 'ignore_in_score') {
                enemyTipLines.push(t('board.enemySummonTipRoutingIgnore'));
              } else if (enemy.damageRouting === 'transfer_to_linked_enemy') {
                enemyTipLines.push(
                  t('board.enemySummonTipRoutingTransfer', { target: linkedEnemyName })
                );
              } else {
                enemyTipLines.push(t('board.enemySummonTipRoutingNormal'));
              }
              if (enemy.untargetableByNormalAttack) {
                enemyTipLines.push(t('board.enemySummonTipUntargetableNormal'));
              }
              if (enemy.remainingF !== null && enemy.remainingF !== undefined) {
                enemyTipLines.push(
                  t('board.enemySummonTipRemaining', {
                    rem: `${(enemy.remainingF / sim.fps).toFixed(1)}s`,
                    frames: enemy.remainingF,
                  })
                );
              }
            }
            if (enemyWaveInfo && !enemyWaveInfo.isImplicit) {
              enemyTipLines.push(
                t('board.enemyWaveLine', {
                  wave: resolveWaveDisplayName(enemyWaveInfo, locale),
                })
              );
            }
            if (enemy.defeatedAtF !== null && enemy.defeatedAtF !== undefined) {
              enemyTipLines.push(
                t('board.enemyDefeatPlanned', {
                  time: `${t('header.clockRemPrefix')} ${formatRemainingTime(
                    enemy.defeatedAtF,
                    sim.timeLimitF,
                    sim.fps
                  )}`,
                  frames: enemy.defeatedAtF,
                })
              );
            }
            enemyTipLines.push(
              `${coreStatusLine}${enemy.targetable ? '' : t('board.enemyUntargetableSuffix')}`,
              cumEstDmg !== null
                ? t('board.enemyCumEstDamage', {
                    dmg: formatEstimatedDamage(cumEstDmg),
                    mult: cumMult.toFixed(2),
                    hits: cumHits,
                  })
                : t('board.enemyCumDamage', { mult: cumMult.toFixed(2), hits: cumHits })
            );
            if (hitsNow.length > 0) {
              const nowSum = hitsNow.reduce((acc, h) => acc + h.effectiveMultiplier, 0);
              const hitDetails = hitsNow
                .map(
                  (h) =>
                    `${resolveActorName(sim.dataset, h.casterId, locale)} ×${h.effectiveMultiplier.toFixed(2)}`
                )
                .join(' / ');
              enemyTipLines.push(
                t('board.enemyCurrentHits', { sum: nowSum.toFixed(2), details: hitDetails })
              );
            }
            if (markList.length > 0) {
              enemyTipLines.push(
                t('board.enemyMarks', { count: markList.length, marks: marksTooltip })
              );
            }
            enemyTipLines.push(t('board.enemyClickHint'));

            const enemyTooltip: TooltipContent = {
              title: isEnemySummon
                ? t('board.enemySummonTipTitle', { name: enemy.name })
                : `${enemy.name} (${enemy.size}${enemy.classification === 'boss' ? ' / BOSS' : ''})`,
              badge: isEnemySummon
                ? summonRoutingBadge ?? t('board.enemySummonBadge')
                : enemy.coreState === 'broken'
                  ? 'BREAK'
                  : enemy.coreState === 'exposed'
                    ? t('board.enemyCoreBadgeExposedLarge', { cores: enemy.currentCores })
                    : undefined,
              lines: enemyTipLines,
              accent: isEnemySummon
                ? 'violet'
                : hasHitNow
                  ? 'dmg'
                  : enemy.coreState === 'broken'
                    ? 'cyan'
                    : enemy.coreState === 'exposed'
                      ? 'amber'
                      : 'dmg',
            };

            const markDetailLines = markList.map((mk) => {
              const remStr =
                mk.remainingF !== null
                  ? t('board.enemyMarkRemaining', {
                      sec: (mk.remainingF / sim.fps).toFixed(1),
                      frames: mk.remainingF,
                    })
                  : t('board.enemyMarkPermanent');
              return t('board.enemyMarkLine', {
                mark: formatMarkShort(mk.tag),
                stacks: mk.stacks,
                rem: remStr,
                source: resolveActorName(sim.dataset, mk.sourceUnitId, locale),
              });
            });

            if (
              tappedEntity &&
              (tappedEntity.kind === 'enemy' || tappedEntity.kind === 'summon') &&
              tappedEntity.id === enemy.instanceId
            ) {
              resolvedTappedCard = {
                id: enemy.instanceId,
                kind: isEnemySummon ? 'summon' : 'enemy',
                title: enemyTooltip.title,
                badge: enemyTooltip.badge,
                accent: enemyTooltip.accent,
                pos: enemy.pos,
                lines: enemyTooltip.lines ?? [],
                enemyId: isEnemySummon ? undefined : enemy.instanceId,
              };
            }

            return (
              <g
                key={enemy.instanceId}
                opacity={enemy.targetable ? 1 : 0.48}
                style={{ cursor: 'pointer' }}
                onClick={(e) => {
                  e.stopPropagation();
                  if (shouldUseTapCard()) {
                    setTappedEntity({
                      kind: isEnemySummon ? 'summon' : 'enemy',
                      id: enemy.instanceId,
                    });
                    if (!isMobileViewport) {
                      onSelectEnemy(enemy.instanceId);
                    }
                  } else {
                    onSelectEnemy(enemy.instanceId);
                  }
                }}
                onMouseEnter={() => onHoverSource(enemy.instanceId)}
                onMouseLeave={() => onHoverSource(null)}
                {...tooltip.bind(enemyTooltip, { includeFocus: false })}
              >
                {hasHitNow && (
                  <rect
                    x={ex - 5}
                    y={ey - 5}
                    width={ew + 10}
                    height={eh + 10}
                    rx={12}
                    fill="rgba(251, 113, 133, 0.16)"
                    stroke="#fb7185"
                    strokeWidth={3.2}
                    strokeOpacity={0.95}
                  />
                )}
                <rect
                  x={ex}
                  y={ey}
                  width={ew}
                  height={eh}
                  rx={8}
                  fill={
                    isEnemySummon
                      ? hasHitNow
                        ? '#3b245e'
                        : '#1f1638'
                      : hasHitNow
                        ? enemy.coreState === 'broken'
                          ? '#2b243b'
                          : '#431826'
                        : enemy.coreState === 'broken'
                          ? '#12293e'
                          : '#2a141f'
                  }
                  stroke={isEnemySummon ? (hasHitNow ? '#c084fc' : '#a78bfa') : borderColor}
                  strokeWidth={hasHitNow ? 2.6 : 2}
                  strokeDasharray={isEnemySummon ? '5 3' : undefined}
                />

                {/* 敵扱い召喚物コーナー識別バッジ */}
                {isEnemySummon && (
                  <g style={{ pointerEvents: 'none' }}>
                    <rect
                      x={ex + 3}
                      y={ey + 3}
                      width={26}
                      height={12}
                      rx={3}
                      fill="rgba(109, 40, 217, 0.9)"
                      stroke="#c4b5fd"
                      strokeWidth={0.9}
                    />
                    <text
                      x={ex + 16}
                      y={ey + 11.4}
                      textAnchor="middle"
                      fontSize="7.6"
                      fontWeight="800"
                      fill="#f5f3ff"
                    >
                      {t('board.enemySummonBadge')}
                    </text>
                  </g>
                )}

                {/* 敵名（動的フォントサイズで文字切れ防止） */}
                <text
                  x={ex + ew / 2}
                  y={nameBaselineY}
                  textAnchor="middle"
                  fontSize={nameFontSize}
                  fontWeight="700"
                  fill="#ffe4e6"
                >
                  {enemy.name}
                </text>

                {/* 未索敵バッジ */}
                {untargetableRect && (
                  <g>
                    <rect
                      x={untargetableRect.x}
                      y={untargetableRect.y}
                      width={untargetableRect.width}
                      height={untargetableRect.height}
                      rx={4}
                      fill="#0f172a"
                      stroke="#94a3b8"
                      strokeWidth={1}
                    />
                    <text
                      x={untargetableRect.x + untargetableRect.width / 2}
                      y={untargetableRect.y + untargetableRect.height * 0.72}
                      textAnchor="middle"
                      fontSize={isLargeBox ? '9.8' : '9'}
                      fontWeight="700"
                      fill="#cbd5e1"
                    >
                      {t('board.enemyUntargetable')}
                    </text>
                  </g>
                )}

                {/* コア状態バッジ */}
                {coreRect && (
                  <g>
                    <rect
                      x={coreRect.x}
                      y={coreRect.y}
                      width={coreRect.width}
                      height={coreRect.height}
                      rx={5}
                      fill={
                        enemy.coreState === 'broken'
                          ? 'rgba(56, 189, 248, 0.28)'
                          : enemy.coreState === 'exposed'
                            ? 'rgba(251, 146, 60, 0.28)'
                            : 'rgba(100, 116, 139, 0.25)'
                      }
                      stroke={
                        enemy.coreState === 'broken'
                          ? '#38bdf8'
                          : enemy.coreState === 'exposed'
                            ? '#fb923c'
                            : '#64748b'
                      }
                      strokeWidth={1.2}
                    />
                    <text
                      x={coreRect.x + coreRect.width / 2}
                      y={coreRect.y + coreRect.height * 0.7}
                      textAnchor="middle"
                      fontSize={isLargeBox ? '10.8' : '8.8'}
                      fontWeight="700"
                      fill={
                        enemy.coreState === 'broken'
                          ? '#bae6fd'
                          : enemy.coreState === 'exposed'
                            ? '#fed7aa'
                            : '#94a3b8'
                      }
                    >
                      {enemy.coreState === 'broken'
                        ? isLargeBox
                          ? t('board.enemyCoreBadgeBrokenLarge', {
                              sec: (enemy.breakRemainingF / sim.fps).toFixed(1),
                            })
                          : t('board.enemyCoreBadgeBrokenSmall', {
                              sec: (enemy.breakRemainingF / sim.fps).toFixed(0),
                            })
                        : enemy.coreState === 'exposed'
                          ? isLargeBox
                            ? t('board.enemyCoreBadgeExposedLarge', { cores: enemy.currentCores })
                            : `◆${enemy.currentCores}`
                          : isLargeBox
                            ? t('board.enemyCoreBadgeHiddenLarge')
                            : t('board.enemyCoreBadgeHiddenSmall')}
                    </text>
                  </g>
                )}

                {/* 累積ダメージバッジ（常時表示・0 Hit時は控えめ表示） */}
                <g>
                  <rect
                    x={cumRect.x}
                    y={cumRect.y}
                    width={cumRect.width}
                    height={cumRect.height}
                    rx={4}
                    fill={
                      hasHitNow
                        ? 'rgba(249, 115, 22, 0.36)'
                        : cumHits > 0
                          ? 'rgba(249, 115, 22, 0.22)'
                          : 'rgba(15, 23, 42, 0.56)'
                    }
                    stroke={
                      hasHitNow
                        ? '#fb923c'
                        : cumHits > 0
                          ? 'rgba(251, 146, 60, 0.68)'
                          : 'rgba(71, 85, 105, 0.6)'
                    }
                    strokeWidth={hasHitNow ? 1.4 : 1}
                  />
                  <text
                    x={cumRect.x + cumRect.width / 2}
                    y={cumRect.y + cumRect.height * 0.7}
                    textAnchor="middle"
                    fontSize={isLargeBox ? '10.8' : enemy.hasCore ? '8.4' : '9'}
                    fontWeight="700"
                    fill={
                      isEnemySummon && enemy.damageRouting === 'ignore_in_score'
                        ? '#ddd6fe'
                        : cumHits > 0
                          ? '#ffedd5'
                          : '#8496b5'
                    }
                  >
                    {isEnemySummon && enemy.damageRouting === 'ignore_in_score'
                      ? t('board.enemySummonRoutingIgnore')
                      : cumBadgeText}
                  </text>
                </g>

                {/* 付与済みマーク（コマ境界内に必ず収め、超過時は +N バッジ＋カスタムツールチップへ集約） */}
                {markStripRect && visibleMarks.length > 0 && (
                  <g
                    {...tooltip.bind(
                      {
                        title: t('board.enemyMarkHeader', {
                          name: enemy.name,
                          count: markList.length,
                        }),
                        badge: 'MARKS',
                        lines: markDetailLines,
                        accent: 'cyan',
                      },
                      { stopPropagation: true, includeFocus: false }
                    )}
                  >
                    {(() => {
                      const gap = isLargeBox ? 3 : 2;
                      const overflowW = hiddenMarkCount > 0 ? (isLargeBox ? 28 : 20) : 0;
                      const availW = markStripRect.width - (hiddenMarkCount > 0 ? overflowW + gap : 0);
                      const count = visibleMarks.length;
                      const pillW = Math.min(
                        isLargeBox ? 64 : availW,
                        (availW - gap * (count - 1)) / Math.max(1, count)
                      );
                      const fontSize = isLargeBox ? 9.8 : enemy.hasCore ? 8.2 : 9.4;

                      return (
                        <>
                          {visibleMarks.map((mk, idx) => {
                            const bx = markStripRect.x + idx * (pillW + gap);
                            const isFreeze = mk.tag.includes('freeze');
                            const isBurn = mk.tag.includes('burn');
                            const isWeakspot = mk.tag === 'weakspot';
                            return (
                              <g key={mk.tag}>
                                <rect
                                  x={bx}
                                  y={markStripRect.y}
                                  width={pillW}
                                  height={markStripRect.height}
                                  rx={4}
                                  fill={
                                    isFreeze
                                      ? 'rgba(56, 189, 248, 0.3)'
                                      : isBurn
                                        ? 'rgba(251, 113, 133, 0.32)'
                                        : isWeakspot
                                          ? 'rgba(245, 158, 11, 0.34)'
                                          : 'rgba(192, 132, 252, 0.3)'
                                  }
                                  stroke={
                                    isFreeze
                                      ? '#38bdf8'
                                      : isBurn
                                        ? '#fb7185'
                                        : isWeakspot
                                          ? '#f59e0b'
                                          : '#c084fc'
                                  }
                                  strokeWidth={1}
                                />
                                <text
                                  x={bx + pillW / 2}
                                  y={markStripRect.y + markStripRect.height * 0.7}
                                  textAnchor="middle"
                                  fontSize={fontSize}
                                  fontWeight="700"
                                  fill="#f8fafc"
                                >
                                  {formatMarkShort(mk.tag)}×{mk.stacks}
                                </text>
                              </g>
                            );
                          })}
                          {hiddenMarkCount > 0 && (
                            <g>
                              <rect
                                x={markStripRect.x + count * (pillW + gap)}
                                y={markStripRect.y}
                                width={overflowW}
                                height={markStripRect.height}
                                rx={4}
                                fill="rgba(15, 23, 42, 0.9)"
                                stroke="#94a3b8"
                                strokeWidth={1}
                              />
                              <text
                                x={markStripRect.x + count * (pillW + gap) + overflowW / 2}
                                y={markStripRect.y + markStripRect.height * 0.7}
                                textAnchor="middle"
                                fontSize={isLargeBox ? 9.5 : 8.5}
                                fontWeight="700"
                                fill="#e2e8f0"
                              >
                                +{hiddenMarkCount}
                              </text>
                            </g>
                          )}
                        </>
                      );
                    })()}
                  </g>
                )}
              </g>
            );
          })}

          {/* 4.5. 選択・ホバー中の敵輪郭（敵重複時でも背面の選択対象を明確に判別できる非遮蔽リング） */}
          {regularEnemyLayouts.map((layout) => {
            if (!layout.isSelected && !layout.isHovered) {
              return null;
            }
            const ringColor = layout.isSelected ? '#38bdf8' : '#fde047';
            return (
              <rect
                key={`enemy-outline-${layout.enemy.instanceId}`}
                x={layout.ex - 3}
                y={layout.ey - 3}
                width={layout.ew + 6}
                height={layout.eh + 6}
                rx={10}
                fill="none"
                stroke={ringColor}
                strokeWidth={layout.isSelected ? 2.8 : 2.3}
                strokeDasharray={layout.isSelected ? undefined : '6 3'}
                strokeOpacity={0.95}
                style={{ pointerEvents: 'none' }}
              />
            );
          })}

          {/* 4.7. 地面ドロップオブジェクト（例: 【平和の羽】・踏破回収トリガー） */}
          {(snapshot.groundDrops ?? []).map((drop, dIdx) => {
            const tileX = PAD_X + drop.pos.x * CELL_SIZE;
            const tileY = PAD_TOP + drop.pos.y * CELL_SIZE;
            // 同マスに複数枚重なる場合は左下へわずかにずらして識別可能にする
            const sameTileBefore = (snapshot.groundDrops ?? [])
              .slice(0, dIdx)
              .filter((other) => other.pos.x === drop.pos.x && other.pos.y === drop.pos.y).length;
            const markerCx = tileX + CELL_SIZE - 16 - sameTileBefore * 16;
            const markerCy = tileY + CELL_SIZE - 15;
            const dropTooltip: TooltipContent = {
              title: t('board.groundDropTipTitle', { name: drop.label }),
              badge: t('board.groundDropBadge'),
              lines: [
                t('board.groundDropTipSource', {
                  source: resolveActorName(sim.dataset, drop.sourceUnitId, locale),
                  x: drop.pos.x,
                  y: drop.pos.y,
                  max: drop.maxActive,
                }),
                t('board.groundDropTipHint'),
              ],
              accent: 'amber',
            };
            if (tappedEntity && tappedEntity.kind === 'drop' && tappedEntity.id === drop.instanceId) {
              resolvedTappedCard = {
                id: drop.instanceId,
                kind: 'drop',
                title: dropTooltip.title,
                badge: dropTooltip.badge,
                accent: dropTooltip.accent,
                pos: drop.pos,
                lines: dropTooltip.lines ?? [],
              };
            }
            return (
              <g
                key={drop.instanceId}
                style={{ cursor: 'pointer' }}
                onClick={(e) => {
                  e.stopPropagation();
                  if (shouldUseTapCard()) {
                    setTappedEntity({ kind: 'drop', id: drop.instanceId });
                  }
                }}
                {...tooltip.bind(dropTooltip, { stopPropagation: true, includeFocus: false })}
              >
                <polygon
                  points={`${markerCx},${markerCy - 11} ${markerCx + 11},${markerCy} ${markerCx},${markerCy + 11} ${markerCx - 11},${markerCy}`}
                  fill="rgba(251, 191, 36, 0.92)"
                  stroke="#fef3c7"
                  strokeWidth={1.6}
                />
                <text
                  x={markerCx}
                  y={markerCy + 3.4}
                  textAnchor="middle"
                  fontSize="8.5"
                  fontWeight="800"
                  fill="#451a03"
                  style={{ pointerEvents: 'none' }}
                >
                  {t('board.groundDropBadge')}
                </text>
              </g>
            );
          })}

          {/* 5. 味方コンビクト（円内特化エンブレム＋下部ピルでフルネーム見切れゼロ表示・発動/遅延着弾バッジ分離） */}
          {Object.values(snapshot.allies).map((ally) => {
            const convict = sim.dataset.convicts[ally.convictId];
            const color = getTendencyColor(convict?.tendency);
            const bg = getTendencyBg(convict?.tendency);
            const emblem = getTendencyShort(convict?.tendency, locale);
            const { cx, cy } = tileCenter(ally.pos.x, ally.pos.y);
            const circleCy = cy - 4;
            const unitResource = resourceSnapshot?.units[ally.convictId];
            const allyHud: AllyBoardHudModel = resolveAllyBoardHudModel({
              unitId: ally.convictId,
              convict,
              allySnapshot: ally,
              unitResource,
              battleSnapshot: snapshot,
              resourceSnapshot,
              dataset: sim.dataset,
              locale,
            });
            const isSelected = selectedAllyId === ally.convictId;
            const activity = actorActivities[ally.convictId];
            const isCasting = activity?.mode === 'casting' || activity?.mode === 'both';
            const isResolvingHit = activity?.mode === 'resolving_hit' || activity?.mode === 'both';
            const isCommandHovered =
              hoveredCommandId !== null &&
              Boolean(
                activity?.casts.some((c) => c.commandId === hoveredCommandId) ||
                  activity?.delayedHits.some((h) => h.commandId === hoveredCommandId)
              );
            const isHovered = hoveredSourceUnitId === ally.convictId || isCommandHovered;

            const primaryCast = activity?.casts[0];
            const primaryDelayed =
              activity?.delayedHits.find((h) => h.hasDamage) ?? activity?.delayedHits[0];

            const castBadgeText = primaryCast
              ? primaryCast.instanceLabel
                ? t('board.allyCastBadgeInst', { inst: primaryCast.instanceLabel })
                : t('board.allyCastBadge')
              : t('board.allyCastBadge');
            const isAsciiCast = /^[\x20-\x7e]+$/.test(castBadgeText);
            const castBadgeW = Math.max(
              36,
              Math.ceil(castBadgeText.length * (isAsciiCast ? 6.2 : 8.4) + 10)
            );

            const hitBadgeText = primaryDelayed
              ? t('board.allyHitBadgeDelayed', { delayF: primaryDelayed.delayF })
              : t('board.allyHitBadge');
            const isAsciiHit = /^[\x20-\x7e]+$/.test(hitBadgeText);
            const hitBadgeW = Math.max(
              58,
              Math.ceil(hitBadgeText.length * (isAsciiHit ? 5.6 : 6.5) + 10)
            );

            // 上部バッジの縦積み位置（着弾 → 発動 → LOCK の順に重なりゼロ・y=0 上端クリップ防止を純粋算出で保証）
            const { hitBadgeY, castBadgeY, lockBadgeY } = computeAllyBadgeStackLayout({
              tileY: ally.pos.y,
              hasDelayedHit: isResolvingHit,
              hasCast: isCasting,
              hasLock: ally.inputLockRemainingF > 0,
            });

            const tendencyLabel = convict
              ? getTendencyDisplayName(convict.tendency, locale)
              : t('actor.allyFallback');
            const allyTipLines: string[] = [
              `${t('board.allyTipCoords', { x: ally.pos.x, y: ally.pos.y })}${
                ally.inputLockRemainingF > 0
                  ? t('board.allyTipLock', { frames: ally.inputLockRemainingF })
                  : ''
              }${
                ally.cancelGuardRemainingF > 0
                  ? t('board.allyTipGuard', { frames: ally.cancelGuardRemainingF })
                  : ''
              }`,
            ];
            if (activity && activity.casts.length > 0) {
              for (const c of activity.casts) {
                allyTipLines.push(
                  t('board.allyTipCast', {
                    action: c.actionName,
                    inst: c.instanceLabel ? ` ${c.instanceLabel}` : '',
                    instant: c.hasInstantHit ? t('board.allyTipInstantHit') : '',
                  })
                );
              }
            }
            if (activity && activity.delayedHits.length > 0) {
              for (const h of activity.delayedHits) {
                allyTipLines.push(
                  t('board.allyTipDelayedHit', {
                    action: h.actionName,
                    inst: h.instanceLabel ? ` ${h.instanceLabel}` : '',
                    time: formatRemainingTime(h.castAbsF, sim.timeLimitF, sim.fps),
                    delayF: h.delayF,
                  })
                );
              }
            }
            if (allyHud.standardEnergyBar) {
              const bar = allyHud.standardEnergyBar;
              allyTipLines.push(
                t('board.allyHudEgLine', {
                  current: formatHudNumber(bar.current),
                  max: formatHudNumber(bar.max),
                })
              );
              if (bar.maxCharges > 1 || bar.readyCharges > 1) {
                allyTipLines.push(
                  t('board.allyHudEgChargesLine', {
                    avail: bar.readyCharges,
                    max: Math.max(bar.maxCharges, bar.readyCharges),
                    cost: formatHudNumber(bar.chargeCost),
                  })
                );
              }
              if (bar.isAttackRegenOnly) {
                allyTipLines.push(
                  bar.energyGainOnNormalAttack > 0
                    ? t('board.allyHudAttackRegenLine', {
                        gain: formatHudNumber(bar.energyGainOnNormalAttack),
                      })
                    : t('board.allyHudNoPassiveRegenLine')
                );
              }
              if (resourceSnapshot) {
                const unitCoreRefunds = resourceSnapshot.gainEventsUpToFrame.filter(
                  (ev) => ev.kind === 'core_break_refund' && ev.targetUnitId === allyHud.unitId
                );
                for (const ev of unitCoreRefunds.slice(-2)) {
                  allyTipLines.push(
                    t('board.allyHudCoreBreakRefundLine', {
                      frame: ev.abs_f,
                      applied: formatHudNumber(ev.appliedAmount),
                      amount: formatHudNumber(ev.amount),
                    })
                  );
                }
              }
              if (bar.overflowPool) {
                allyTipLines.push(
                  bar.overflowPool.disabled
                    ? t('board.allyHudOverflowOffLine')
                    : t('board.allyHudOverflowLine', {
                        stored: bar.overflowPool.stored.toFixed(1),
                        max: formatHudNumber(bar.overflowPool.maxStorage),
                      })
                );
              }
            }
            if (allyHud.sideGauge) {
              const sg = allyHud.sideGauge;
              const sideLabel =
                sg.resourceType === 'm_value'
                  ? t('resource.kind.mValue')
                  : sg.resourceType === 'inspiration'
                    ? t('resource.kind.inspiration')
                    : sg.resourceType === 'book'
                      ? t('resource.kind.tome')
                      : sg.resourceType === 'mark'
                        ? t('resource.kind.mark')
                        : sg.resourceType;
              allyTipLines.push(
                sg.max > 0
                  ? t('board.allyHudSideLine', {
                      label: sideLabel,
                      current: sg.valueText,
                      max: formatHudNumber(sg.max),
                    })
                  : t('board.allyHudSideNoCapLine', {
                      label: sideLabel,
                      current: sg.valueText,
                    })
              );
            }
            for (const topBadge of allyHud.topBadges) {
              if (topBadge.kind === 'mobile_token') {
                allyTipLines.push(t('board.allyHudTokenLine', { label: topBadge.fullLabel }));
              } else if (topBadge.kind === 'token_linger') {
                const remF = topBadge.remainingF ?? 0;
                allyTipLines.push(
                  t('board.allyHudTokenLingerLine', {
                    label: topBadge.fullLabel,
                    remF,
                    sec: (remF / Math.max(1, sim.fps)).toFixed(1),
                  })
                );
              } else if (topBadge.kind === 'state_marker') {
                allyTipLines.push(t('board.allyHudMarkerLine', { label: topBadge.fullLabel }));
              } else if (topBadge.kind === 'state_marker_promoted') {
                const remF = topBadge.remainingF ?? 0;
                allyTipLines.push(
                  t('board.allyHudMarkerPromotedLine', {
                    label: topBadge.fullLabel,
                    remF,
                    sec: (remF / Math.max(1, sim.fps)).toFixed(1),
                  })
                );
              } else {
                allyTipLines.push(t('board.allyHudStatusLine', { label: topBadge.fullLabel }));
              }
            }
            if (ally.hpState) {
              const hp = ally.hpState;
              const showHpDetails =
                hp.drainPctPerSec > 0 ||
                hp.cumulativeHpDrained > 0 ||
                hp.overflowHealAtkTotal > 0 ||
                hp.overflowHealTotal > 0 ||
                hp.drainTriggerStacks > 0 ||
                allyHud.topBadges.some(
                  (b) => b.kind === 'state_marker' || b.kind === 'state_marker_promoted'
                );
              if (showHpDetails) {
                allyTipLines.push(
                  t('board.allyHudHpLine', {
                    current: Math.round(hp.currentHp).toLocaleString(),
                    max: Math.round(hp.maxHp).toLocaleString(),
                    drained: Math.round(hp.cumulativeHpDrained).toLocaleString(),
                  })
                );
                if (hp.drainTriggerStacks > 0 || hp.drainTriggerMaxStacks > 0) {
                  allyTipLines.push(
                    t('board.allyHudDrainStackLine', {
                      stacks: hp.drainTriggerStacks,
                      max: hp.drainTriggerMaxStacks || 10,
                    })
                  );
                }
                if (hp.overflowHealAtkTotal > 0 || hp.overflowHealTotal > 0) {
                  allyTipLines.push(
                    t('board.allyHudOverflowAtkLine', {
                      atk: hp.overflowHealAtkTotal.toFixed(1),
                      overflow: Math.round(hp.overflowHealTotal).toLocaleString(),
                    })
                  );
                }
              }
            }
            const extraRangeAuraLines = allyRangeAuraTipMap.get(ally.convictId);
            if (extraRangeAuraLines && extraRangeAuraLines.length > 0) {
              for (const line of extraRangeAuraLines) {
                allyTipLines.push(line);
              }
            }
            allyTipLines.push(
              isEditMode ? t('board.allyTipEditHint') : t('board.allyTipClickHint')
            );

            const isEditorActive = isEditMode && activeEditorActorId === ally.convictId;
            const isBeingDragged = unitDrag?.unitId === ally.convictId;
            const isPreviewTargetAlly = previewMatchedAllyId === ally.convictId;
            const isLinkedSummonOwner =
              !focusRangeOverlay.isSuppressed &&
              focusRangeOverlay.linkedOwnerUnitId === ally.convictId;

            const allyTooltip: TooltipContent = {
              title: t('board.allyTitle', { name: ally.name, tendency: tendencyLabel }),
              badge:
                isResolvingHit && isCasting
                  ? t('board.allyBadgeBoth')
                  : isResolvingHit
                    ? t('board.allyBadgeDelayed')
                    : isCasting
                      ? t('board.allyBadgeCast')
                      : undefined,
              lines: allyTipLines,
              accent: isResolvingHit ? 'amber' : isCasting ? 'cyan' : 'emerald',
            };

            const nameLen = ally.name.length;
            const isAsciiAlly = /^[\x20-\x7e]+$/.test(ally.name);
            const nameFontSize = isAsciiAlly
              ? nameLen <= 7
                ? 9.6
                : nameLen <= 10
                  ? 8.8
                  : 8.0
              : nameLen <= 5
                ? 10
                : nameLen <= 7
                  ? 9
                  : 8.2;
            const charWidth = isAsciiAlly ? nameFontSize * 0.66 : nameFontSize + 0.8;
            const pillW = Math.max(
              52,
              Math.min(CELL_SIZE + 18, Math.ceil(nameLen * charWidth + 12))
            );
            const pillH = 17;
            const pillY = cy + 12;

            if (tappedEntity && tappedEntity.kind === 'ally' && tappedEntity.id === ally.convictId) {
              resolvedTappedCard = {
                id: ally.convictId,
                kind: 'ally',
                title: allyTooltip.title,
                badge: allyTooltip.badge,
                accent: allyTooltip.accent,
                pos: ally.pos,
                lines: allyTooltip.lines ?? [],
              };
            }

            return (
              <g
                key={ally.convictId}
                opacity={isBeingDragged ? 0.55 : 1}
                style={{
                  cursor: isEditMode ? (isBeingDragged ? 'grabbing' : 'grab') : 'pointer',
                  touchAction: isEditMode ? 'none' : undefined,
                }}
                onPointerDown={(e) => handleAllyPointerDown(e, ally.convictId, ally.pos)}
                onClick={(e) => {
                  e.stopPropagation();
                  if (performance.now() < suppressAllyClickUntilRef.current) {
                    suppressAllyClickUntilRef.current = 0;
                    return;
                  }
                  if (isEditMode && onToggleActiveEditorActor) {
                    onToggleActiveEditorActor(ally.convictId);
                  }
                  if (shouldUseTapCard()) {
                    setTappedEntity({ kind: 'ally', id: ally.convictId });
                  }
                  onSelectAlly(ally.convictId);
                }}
                onMouseEnter={() => {
                  onHoverSource(ally.convictId);
                  const activeCmdId = primaryDelayed?.commandId ?? primaryCast?.commandId ?? null;
                  if (activeCmdId) {
                    onHoverCommand(activeCmdId);
                  }
                }}
                onMouseLeave={() => {
                  onHoverSource(null);
                  onHoverCommand(null);
                }}
                {...tooltip.bind(allyTooltip, { includeFocus: false })}
              >
                {isEditorActive && (
                  <>
                    <circle
                      cx={cx}
                      cy={circleCy}
                      r={26.5}
                      fill="rgba(56, 189, 248, 0.16)"
                      stroke="#38bdf8"
                      strokeWidth={2.8}
                    />
                    <circle
                      cx={cx}
                      cy={circleCy}
                      r={23}
                      fill="none"
                      stroke="#fde047"
                      strokeWidth={1.6}
                      strokeDasharray="5 3"
                    />
                  </>
                )}
                {isLinkedSummonOwner && (
                  <circle
                    cx={cx}
                    cy={circleCy}
                    r={25}
                    fill="none"
                    stroke={color}
                    strokeWidth={2.2}
                    strokeDasharray="5 3"
                    strokeOpacity={0.92}
                    style={{ pointerEvents: 'none' }}
                  />
                )}
                {isPreviewTargetAlly && (
                  <circle
                    cx={cx}
                    cy={circleCy}
                    r={27}
                    fill="rgba(251, 191, 36, 0.24)"
                    stroke="#fde047"
                    strokeWidth={3}
                  />
                )}
                {(isHovered || (isSelected && !isEditorActive)) && (
                  <circle
                    cx={cx}
                    cy={circleCy}
                    r={23.5}
                    fill={isHovered ? 'rgba(253, 224, 71, 0.24)' : 'rgba(56, 189, 248, 0.18)'}
                    stroke={isHovered ? '#fde047' : '#38bdf8'}
                    strokeWidth={2.4}
                  />
                )}
                {isCasting && (
                  <circle
                    cx={cx}
                    cy={circleCy}
                    r={20.5}
                    fill="none"
                    stroke="#38bdf8"
                    strokeWidth={2.2}
                    strokeDasharray="4 2"
                  />
                )}
                {isResolvingHit && (
                  <circle
                    cx={cx}
                    cy={circleCy}
                    r={isCasting ? 22.8 : 20.5}
                    fill="none"
                    stroke="#fb923c"
                    strokeWidth={2.2}
                    strokeDasharray={isCasting ? '2 2' : '4 2'}
                  />
                )}
                <circle cx={cx} cy={circleCy} r={16} fill={bg} stroke={color} strokeWidth={2.2} />
                <text
                  x={cx}
                  y={circleCy + (emblem.length >= 3 ? 3.4 : 4.2)}
                  textAnchor="middle"
                  fontSize={emblem.length >= 3 ? '9.4' : '12'}
                  fontWeight="700"
                  fill={color}
                >
                  {emblem}
                </text>

                {/* オンユニット常時リソース HUD（頭上中央 EG 1チャージ進捗横バー＋右側チャージ完了アイコン / 左隣サークル・スタックゲージ / 上側トークン・状態チップ） */}
                {allyHud.hasAnyHud && (() => {
                  // 実機準拠の一貫した頭上視線位置（通常 EG / 固有リソース単独 / 両持ちで縦位置を完全統一）
                  const hudPlateY = cy - 35.5;
                  const hasOverflowSub = Boolean(allyHud.standardEnergyBar?.overflowPool);
                  const hudPlateH = hasOverflowSub ? 15.5 : 13.5;
                  const hudCenterY = hudPlateY + hudPlateH / 2;
                  const sg = allyHud.sideGauge;
                  const bar = allyHud.standardEnergyBar;

                  const barLayout = bar
                    ? computeStandardEnergyHudLayout({
                        cx,
                        hudPlateY,
                        hudPlateH,
                        cellSize: CELL_SIZE,
                        bar,
                        sideGauge: sg,
                      })
                    : null;

                  const plateW = barLayout
                    ? barLayout.plateW
                    : allyHud.layoutMode === 'side_only' && sg
                      ? Math.max(36, Math.min(58, sg.displayWidthHint + 16))
                      : 0;
                  const plateX = barLayout ? barLayout.plateX : cx - plateW / 2;

                  const topBadgeY = Math.max(2, hudPlateY - 12.5);
                  const hasActionBadges = isResolvingHit || isCasting || ally.inputLockRemainingF > 0;

                  const renderSideGaugeAt = (gx: number, gy: number, compactWithBar: boolean) => {
                    if (!sg) return null;
                    if (sg.kind === 'circle') {
                      const r = compactWithBar ? 5.2 : 5.6;
                      const circ = 2 * Math.PI * r;
                      const dashOffset = circ * (1 - sg.ratio);
                      return (
                        <g>
                          {(sg.isFull || sg.isSpecialActive) && (
                            <circle
                              cx={gx}
                              cy={gy}
                              r={r + 1.8}
                              fill="none"
                              stroke={sg.isSpecialActive ? '#fbbf24' : sg.glowColor}
                              strokeWidth={1.1}
                              strokeOpacity={0.85}
                            />
                          )}
                          <circle
                            cx={gx}
                            cy={gy}
                            r={r}
                            fill="rgba(7, 11, 20, 0.96)"
                            stroke="rgba(148, 163, 184, 0.36)"
                            strokeWidth={1.9}
                          />
                          <circle
                            cx={gx}
                            cy={gy}
                            r={r}
                            fill="none"
                            stroke={sg.isSpecialActive ? '#fbbf24' : sg.color}
                            strokeWidth={2.0}
                            strokeDasharray={`${circ.toFixed(2)} ${circ.toFixed(2)}`}
                            strokeDashoffset={dashOffset.toFixed(2)}
                            strokeLinecap="round"
                            transform={`rotate(-90 ${gx} ${gy})`}
                          />
                          <text
                            x={gx}
                            y={gy + 2.3}
                            textAnchor="middle"
                            fontSize={sg.symbol.length > 1 ? '4.8' : '5.8'}
                            fontWeight="800"
                            fill={sg.glowColor}
                          >
                            {sg.symbol}
                          </text>
                        </g>
                      );
                    }
                    // スタック数型（書籍 / マーク / 最大90系カウント）: 2桁最大90まで崩れず読める幅設計
                    const badgeW = compactWithBar ? Math.max(20, sg.displayWidthHint - 4) : Math.max(28, sg.displayWidthHint);
                    const badgeH = 10.8;
                    const bx = gx - badgeW / 2;
                    const by = gy - badgeH / 2;
                    return (
                      <g>
                        <rect
                          x={bx}
                          y={by}
                          width={badgeW}
                          height={badgeH}
                          rx={3}
                          fill="rgba(8, 20, 34, 0.96)"
                          stroke={sg.isFull ? '#fde047' : sg.color}
                          strokeWidth={sg.isFull ? 1.15 : 0.95}
                        />
                        <polygon
                          points={`${bx + 5.2},${gy - 2.6} ${bx + 7.6},${gy} ${bx + 5.2},${gy + 2.6} ${bx + 2.8},${gy}`}
                          fill={sg.color}
                        />
                        <text
                          x={bx + badgeW - 3}
                          y={gy + 2.7}
                          textAnchor="end"
                          fontSize="7.4"
                          fontWeight="800"
                          fill={sg.isFull ? '#fef08a' : '#f8fafc'}
                        >
                          {sg.valueText}
                        </text>
                      </g>
                    );
                  };

                  return (
                    <g pointerEvents="none">
                      {/* 上側状態トークン／法陣・形態チップ（最大2個・詳細ツールチップ連携） */}
                      {allyHud.topBadges.length > 0 && !hasActionBadges && (() => {
                        const chipSpecs = allyHud.topBadges.map((b) => {
                          const isAsciiChip = /^[\x20-\x7e]+$/.test(b.shortLabel);
                          const w = Math.max(
                            22,
                            Math.min(44, Math.ceil(b.shortLabel.length * (isAsciiChip ? 5.2 : 7.6) + 7))
                          );
                          return { badge: b, w };
                        });
                        const gap = 2.5;
                        const totalW =
                          chipSpecs.reduce((sum, item) => sum + item.w, 0) +
                          Math.max(0, chipSpecs.length - 1) * gap;
                        let cursorX = cx - totalW / 2;
                        return (
                          <g>
                            {chipSpecs.map(({ badge, w }) => {
                              const x = cursorX;
                              cursorX += w + gap;
                              return (
                                <g key={badge.id}>
                                  <rect
                                    x={x}
                                    y={topBadgeY}
                                    width={w}
                                    height={11}
                                    rx={3}
                                    fill={badge.bgColor}
                                    stroke={badge.borderColor}
                                    strokeWidth={0.95}
                                    strokeDasharray={badge.dashed ? '2.2 1.5' : undefined}
                                  />
                                  <text
                                    x={x + w / 2}
                                    y={topBadgeY + 8.1}
                                    textAnchor="middle"
                                    fontSize="7.1"
                                    fontWeight="700"
                                    fill={badge.color}
                                  >
                                    {badge.shortLabel}
                                  </text>
                                </g>
                              );
                            })}
                          </g>
                        );
                      })()}

                      {/* 高コントラスト背景プレート（4×5 巨大ボス赤床の上でもパキッと可読） */}
                      {plateW > 0 && (
                        <rect
                          x={plateX}
                          y={hudPlateY}
                          width={plateW}
                          height={hudPlateH}
                          rx={3.8}
                          fill="rgba(6, 10, 19, 0.93)"
                          stroke={
                            allyHud.hasViolation
                              ? '#fb7185'
                              : bar?.isMaxFull || sg?.isFull || sg?.isSpecialActive
                                ? 'rgba(253, 224, 71, 0.85)'
                                : bar?.isReady
                                  ? 'rgba(125, 211, 252, 0.78)'
                                  : 'rgba(148, 163, 184, 0.45)'
                          }
                          strokeWidth={bar?.isMaxFull || bar?.isReady || sg?.isFull ? 1.15 : 0.9}
                        />
                      )}

                      {/* パターン A: 通常 EG 1チャージ単位進捗横バー＋右側チャージ完了スパークアイコン群 */}
                      {bar && barLayout && (() => {
                        const {
                          sideCenterX,
                          barX,
                          barY,
                          barW,
                          barH,
                          fillW,
                          chargeIcons,
                          compactTextPos,
                          overflow,
                        } = barLayout;
                        const fillPaint = bar.isMaxFull
                          ? 'url(#boardEgBarMaxFullGrad)'
                          : bar.isReady
                            ? 'url(#boardEgBarReadyGrad)'
                            : '#38bdf8';
                        const trackStroke = bar.isMaxFull
                          ? 'rgba(253, 224, 71, 0.85)'
                          : bar.isReady
                            ? 'rgba(125, 211, 252, 0.72)'
                            : 'rgba(148, 163, 184, 0.35)';
                        const sparkFill = bar.isMaxFull
                          ? 'url(#boardChargeSparkFullGrad)'
                          : 'url(#boardChargeSparkGrad)';
                        const sparkHalo = bar.isMaxFull
                          ? 'rgba(253, 224, 71, 0.36)'
                          : 'rgba(125, 211, 252, 0.32)';
                        const barFillClass = bar.isMaxFull
                          ? 'board-unit-eg-bar-fill is-max-full'
                          : bar.isReady
                            ? 'board-unit-eg-bar-fill is-ready'
                            : 'board-unit-eg-bar-fill';
                        const sparkClass = bar.isMaxFull
                          ? 'board-unit-eg-spark is-max-full'
                          : 'board-unit-eg-spark';

                        return (
                          <g>
                            {sg &&
                              sideCenterX !== null &&
                              renderSideGaugeAt(sideCenterX, hudCenterY, true)}
                            {/* 横バートラック（1 チャージ単位ゲージ） */}
                            <rect
                              x={barX}
                              y={barY}
                              width={barW}
                              height={barH}
                              rx={2}
                              fill="#0f172a"
                              stroke={trackStroke}
                              strokeWidth={bar.isReady || bar.isMaxFull ? 0.85 : 0.65}
                            />
                            {/* 横バー進捗（1 チャージ分の端数進捗、上限満タン時は 100% 発光） */}
                            {fillW > 0.2 && (
                              <g className={barFillClass}>
                                <rect
                                  x={barX}
                                  y={barY}
                                  width={fillW}
                                  height={barH}
                                  rx={2}
                                  fill={fillPaint}
                                />
                                {(bar.isReady || bar.isMaxFull) && fillW > 3 && (
                                  <rect
                                    x={barX + 1}
                                    y={barY + 0.65}
                                    width={Math.max(1, fillW - 2)}
                                    height={1.05}
                                    rx={0.5}
                                    fill="rgba(255, 255, 255, 0.62)"
                                  />
                                )}
                              </g>
                            )}
                            {/* バー右側：チャージ完了スパークアイコン（1〜3 個個別点灯 / 4 個以上は 1 個＋×N 集約） */}
                            {chargeIcons.map((icon, idx) => {
                              const ix = icon.cx;
                              const iy = icon.cy;
                              const rx = icon.rx;
                              const ry = icon.ry;
                              const innerX = rx * 0.42;
                              const innerY = ry * 0.34;
                              const sparkPoints = [
                                `${ix.toFixed(2)},${(iy - ry).toFixed(2)}`,
                                `${(ix + innerX).toFixed(2)},${(iy - innerY).toFixed(2)}`,
                                `${(ix + rx).toFixed(2)},${iy.toFixed(2)}`,
                                `${(ix + innerX).toFixed(2)},${(iy + innerY).toFixed(2)}`,
                                `${ix.toFixed(2)},${(iy + ry).toFixed(2)}`,
                                `${(ix - innerX).toFixed(2)},${(iy + innerY).toFixed(2)}`,
                                `${(ix - rx).toFixed(2)},${iy.toFixed(2)}`,
                                `${(ix - innerX).toFixed(2)},${(iy - innerY).toFixed(2)}`,
                              ].join(' ');
                              return (
                                <g key={idx} className={sparkClass}>
                                  <circle
                                    cx={ix}
                                    cy={iy}
                                    r={Math.max(rx, ry) + 0.35}
                                    fill={sparkHalo}
                                  />
                                  <polygon
                                    points={sparkPoints}
                                    fill={sparkFill}
                                    stroke="#020617"
                                    strokeWidth={1.15}
                                    strokeLinejoin="round"
                                    paintOrder="stroke"
                                  />
                                  <circle
                                    cx={ix}
                                    cy={iy}
                                    r={0.85}
                                    fill="#ffffff"
                                  />
                                </g>
                              );
                            })}
                            {/* 多チャージ（4 個以上）時のコンパクト集約ラベル（×N） */}
                            {bar.chargeIconMode === 'compact' &&
                              bar.compactChargeText &&
                              compactTextPos && (
                                <text
                                  x={compactTextPos.x}
                                  y={compactTextPos.y}
                                  textAnchor="end"
                                  fontSize="6.7"
                                  fontWeight="800"
                                  fill={bar.isMaxFull ? '#fef08a' : '#e0f2fe'}
                                  stroke="#020617"
                                  strokeWidth={1.3}
                                  paintOrder="stroke"
                                >
                                  {bar.compactChargeText}
                                </text>
                              )}
                            {/* 溢れ EG 貯蔵プール・サブバー＆残量（バー＆チャージアイコン直下へ安全分離） */}
                            {bar.overflowPool && overflow && (
                              <g>
                                <rect
                                  x={overflow.barX}
                                  y={overflow.barY}
                                  width={overflow.barW}
                                  height={overflow.barH}
                                  rx={1.2}
                                  fill="#0f172a"
                                  stroke="rgba(16, 185, 129, 0.38)"
                                  strokeWidth={0.5}
                                />
                                {!bar.overflowPool.disabled && overflow.fillW > 0.2 && (
                                  <rect
                                    x={overflow.barX}
                                    y={overflow.barY}
                                    width={overflow.fillW}
                                    height={overflow.barH}
                                    rx={1.2}
                                    fill="#34d399"
                                  />
                                )}
                                <text
                                  x={overflow.textX}
                                  y={overflow.textY}
                                  textAnchor="end"
                                  fontSize="5.2"
                                  fontWeight="700"
                                  fill={bar.overflowPool.disabled ? '#fb7185' : '#6ee7b7'}
                                >
                                  {bar.overflowPool.disabled
                                    ? bar.overflowPool.shortText
                                    : `+${bar.overflowPool.stored.toFixed(1)}`}
                                </text>
                              </g>
                            )}
                          </g>
                        );
                      })()}

                      {/* パターン B: 固有リソース単独（離塵・シーリン・将来の M値/共瞳 90 等） */}
                      {!bar && sg && (
                        <g>
                          {sg.kind === 'circle' ? (
                            <>
                              {renderSideGaugeAt(plateX + 9.5, hudCenterY, false)}
                              <text
                                x={plateX + plateW - 4.2}
                                y={hudCenterY + 2.7}
                                textAnchor="end"
                                fontSize="7.6"
                                fontWeight="800"
                                fill={sg.isFull || sg.isSpecialActive ? '#fef08a' : '#f8fafc'}
                              >
                                {sg.max > 0 ? `${sg.valueText}/${formatHudNumber(sg.max)}` : sg.valueText}
                              </text>
                            </>
                          ) : (
                            renderSideGaugeAt(cx, hudCenterY, false)
                          )}
                        </g>
                      )}
                    </g>
                  );
                })()}

                {/* 下部フルネームピル（1文字も見切れない動的幅） */}
                <rect
                  x={cx - pillW / 2}
                  y={pillY}
                  width={pillW}
                  height={pillH}
                  rx={5}
                  fill="rgba(11, 14, 21, 0.94)"
                  stroke={isHovered ? '#fde047' : isSelected ? '#38bdf8' : color}
                  strokeWidth={1.2}
                />
                <text
                  x={cx}
                  y={pillY + 12}
                  textAnchor="middle"
                  fontSize={nameFontSize}
                  fontWeight="700"
                  fill="#f8fafc"
                >
                  {ally.name}
                </text>

                {/* 遅延着弾バッジ（橙〜赤系: 過去フレーム発動のスキル着弾を明示） */}
                {isResolvingHit && hitBadgeY !== null && (
                  <g>
                    <rect
                      x={cx - hitBadgeW / 2}
                      y={hitBadgeY}
                      width={hitBadgeW}
                      height={14}
                      rx={3.5}
                      fill="#c2410c"
                      stroke="#fdba74"
                      strokeWidth={1}
                    />
                    <text
                      x={cx}
                      y={hitBadgeY + 10.2}
                      textAnchor="middle"
                      fontSize="8.6"
                      fontWeight="700"
                      fill="#fff7ed"
                    >
                      {hitBadgeText}
                    </text>
                  </g>
                )}

                {/* コマンド新規発動バッジ（青〜シアン系: 今まさに発動入力したフレームを明示） */}
                {isCasting && castBadgeY !== null && (
                  <g>
                    <rect
                      x={cx - castBadgeW / 2}
                      y={castBadgeY}
                      width={castBadgeW}
                      height={14}
                      rx={3.5}
                      fill="#0284c7"
                      stroke="#7dd3fc"
                      strokeWidth={1}
                    />
                    <text
                      x={cx}
                      y={castBadgeY + 10.2}
                      textAnchor="middle"
                      fontSize="8.8"
                      fontWeight="700"
                      fill="#f0f9ff"
                    >
                      {castBadgeText}
                    </text>
                  </g>
                )}

                {lockBadgeY !== null && (
                  <g>
                    <rect
                      x={cx - 23}
                      y={lockBadgeY}
                      width={46}
                      height={13}
                      rx={3}
                      fill="rgba(15, 23, 42, 0.92)"
                      stroke="#fb7185"
                      strokeWidth={0.9}
                    />
                    <text
                      x={cx}
                      y={lockBadgeY + 9.5}
                      textAnchor="middle"
                      fontSize="8.2"
                      fontWeight="700"
                      fill="#fda4af"
                    >
                      LOCK {ally.inputLockRemainingF}F
                    </text>
                  </g>
                )}
              </g>
            );
          })}

          {/* 5.2. 味方召喚物トークン（六角破線枠＋召喚主特化カラー継承＋同マス共存非干渉レイアウト） */}
          {boardAllySummons.map((token) => {
            const base = tileCenter(token.pos.x, token.pos.y);
            const sx = base.cx + token.offsetX;
            const sy = base.cy + token.offsetY;
            const isHighlighted = token.isSelected || token.isHovered || token.isOwnerFocused;

            const summonTipLines: string[] = [
              t('board.allySummonTipOwner', {
                owner: token.ownerName,
                x: token.pos.x,
                y: token.pos.y,
              }),
              token.isPermanent
                ? t('board.allySummonTipPermanent')
                : t('board.allySummonTipRemaining', {
                    sec: ((token.remainingF ?? 0) / Math.max(1, sim.fps)).toFixed(1),
                    frames: token.remainingF ?? 0,
                  }),
            ];
            for (const aura of token.activeAuras) {
              summonTipLines.push(
                t('board.allySummonTipAuraActive', {
                  label: aura.label,
                  area: aura.areaLabel,
                  maxStacks: aura.maxStacks,
                })
              );
            }
            for (const aura of token.inactiveAuras) {
              summonTipLines.push(
                t('board.allySummonTipAuraInactive', {
                  label: aura.label,
                  reason: aura.inactiveReason ?? '',
                })
              );
            }
            summonTipLines.push(t('board.allySummonTipClickHint'));

            const summonTooltip: TooltipContent = {
              title: t('board.allySummonTipTitle', { name: token.name }),
              badge: t('board.allySummonBadge'),
              lines: summonTipLines,
              accent: 'emerald',
            };

            if (
              tappedEntity &&
              tappedEntity.kind === 'ally_summon' &&
              tappedEntity.id === token.instanceId
            ) {
              resolvedTappedCard = {
                id: token.instanceId,
                kind: 'ally_summon',
                title: summonTooltip.title,
                badge: summonTooltip.badge,
                accent: summonTooltip.accent,
                pos: token.pos,
                lines: summonTooltip.lines ?? [],
              };
            }

            const isAsciiShort = /^[\x20-\x7e]+$/.test(token.shortName);
            const nameFontSize = isAsciiShort
              ? token.shortName.length <= 6
                ? 8.8
                : 7.8
              : token.shortName.length <= 3
                ? 9.2
                : 8.4;
            const nameCharW = isAsciiShort ? nameFontSize * 0.62 : nameFontSize + 0.8;
            const namePillW = Math.max(
              38,
              Math.min(CELL_SIZE - 6, Math.ceil(token.shortName.length * nameCharW + 10))
            );
            const compactGlyph = isAsciiShort
              ? token.shortName.slice(0, 2).toUpperCase()
              : token.shortName.slice(0, 2);

            return (
              <g
                key={token.instanceId}
                className="board-ally-summon-token"
                style={{ cursor: 'pointer' }}
                onPointerDown={(e) => {
                  e.stopPropagation();
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  handleSelectAllySummon(token.instanceId);
                  if (shouldUseTapCard()) {
                    setTappedEntity({ kind: 'ally_summon', id: token.instanceId });
                  }
                }}
                onMouseEnter={() => setHoveredAllySummonId(token.instanceId)}
                onMouseLeave={() => setHoveredAllySummonId(null)}
                {...tooltip.bind(summonTooltip, { stopPropagation: true, includeFocus: false })}
              >
                {token.isCompact ? (
                  <>
                    {isHighlighted && (
                      <polygon
                        points={buildHexPoints(sx, sy, 13.5)}
                        fill="rgba(52, 211, 153, 0.22)"
                        stroke={token.isHovered ? '#fde047' : token.ownerColor}
                        strokeWidth={1.6}
                      />
                    )}
                    <polygon
                      points={buildHexPoints(sx, sy, 10.5)}
                      fill={token.ownerBg}
                      stroke={token.isSelected ? '#fde047' : token.ownerColor}
                      strokeWidth={1.7}
                      strokeDasharray="3 1.5"
                    />
                    <polygon
                      points={buildHexPoints(sx, sy, 8.2)}
                      fill="rgba(6, 12, 24, 0.55)"
                      stroke={token.ownerColor}
                      strokeWidth={0.7}
                      strokeOpacity={0.72}
                    />
                    <text
                      x={sx}
                      y={sy + 2.6}
                      textAnchor="middle"
                      fontSize={compactGlyph.length >= 2 ? '6.6' : '7.4'}
                      fontWeight="800"
                      fill="#f8fafc"
                      style={{ pointerEvents: 'none' }}
                    >
                      {compactGlyph}
                    </text>
                  </>
                ) : (
                  <>
                    {isHighlighted && (
                      <polygon
                        points={buildHexPoints(sx, sy - 2, 20.5)}
                        fill={
                          token.isHovered
                            ? 'rgba(253, 224, 71, 0.22)'
                            : 'rgba(52, 211, 153, 0.18)'
                        }
                        stroke={token.isHovered || token.isSelected ? '#fde047' : token.ownerColor}
                        strokeWidth={2}
                      />
                    )}
                    {/* 外周破線六角バッジ（召喚主の特化カラーを継承） */}
                    <polygon
                      points={buildHexPoints(sx, sy - 2, 16.5)}
                      fill={token.ownerBg}
                      stroke={token.isSelected ? '#fde047' : token.ownerColor}
                      strokeWidth={2}
                      strokeDasharray="4 2"
                    />
                    <polygon
                      points={buildHexPoints(sx, sy - 2, 13.2)}
                      fill="rgba(8, 15, 28, 0.52)"
                      stroke={token.ownerColor}
                      strokeWidth={0.9}
                      strokeOpacity={0.72}
                    />
                    {/* 中央4芒星エンブレム */}
                    <polygon
                      points={`${sx},${sy - 8.5} ${sx + 2.4},${sy - 4.4} ${sx + 6.5},${sy - 2} ${sx + 2.4},${sy + 0.4} ${sx},${sy + 4.5} ${sx - 2.4},${sy + 0.4} ${sx - 6.5},${sy - 2} ${sx - 2.4},${sy - 4.4}`}
                      fill={token.ownerColor}
                      opacity={0.95}
                      style={{ pointerEvents: 'none' }}
                    />
                    {/* 上部「召喚 / SUM」識別マーク */}
                    <rect
                      x={sx - 13}
                      y={sy - 28}
                      width={26}
                      height={11}
                      rx={3.5}
                      fill="rgba(7, 17, 26, 0.94)"
                      stroke={token.ownerColor}
                      strokeWidth={0.95}
                    />
                    <text
                      x={sx}
                      y={sy - 20.1}
                      textAnchor="middle"
                      fontSize="7.2"
                      fontWeight="800"
                      fill={token.ownerColor}
                      style={{ pointerEvents: 'none' }}
                    >
                      {t('board.allySummonBadge')}
                    </text>
                    {/* 有限持続時間時のコンパクト残り秒数チップ */}
                    {!token.isPermanent && token.remainingF !== null && (
                      <g style={{ pointerEvents: 'none' }}>
                        <rect
                          x={sx + 10}
                          y={sy - 16}
                          width={24}
                          height={10.5}
                          rx={3}
                          fill="rgba(15, 23, 42, 0.94)"
                          stroke="#fbbf24"
                          strokeWidth={0.8}
                        />
                        <text
                          x={sx + 22}
                          y={sy - 8.5}
                          textAnchor="middle"
                          fontSize="6.6"
                          fontWeight="700"
                          fontFamily="Consolas, monospace"
                          fill="#fde68a"
                        >
                          {(token.remainingF / Math.max(1, sim.fps)).toFixed(0)}s
                        </text>
                      </g>
                    )}
                    {/* 下部コンパクト名称ピル（セル境界内収容保証） */}
                    <rect
                      x={sx - namePillW / 2}
                      y={sy + 14}
                      width={namePillW}
                      height={14.5}
                      rx={4}
                      fill="rgba(9, 14, 24, 0.94)"
                      stroke={token.isSelected ? '#fde047' : token.ownerColor}
                      strokeWidth={1.05}
                    />
                    <text
                      x={sx}
                      y={sy + 24}
                      textAnchor="middle"
                      fontSize={nameFontSize}
                      fontWeight="700"
                      fill="#f1f5f9"
                      style={{ pointerEvents: 'none' }}
                    >
                      {token.shortName}
                    </text>
                  </>
                )}
              </g>
            );
          })}

          {/* 6. 現在フレームの発動／着弾／移動矢印（スキル識別・遅延ラベル＆ホバー連動強調） */}
          {actionArrows.map((arrow, idx) => {
            const markerId =
              arrow.color === '#fbbf24'
                ? 'url(#arrow-core)'
                : arrow.color === '#38bdf8'
                  ? 'url(#arrow-cyan)'
                  : arrow.color === '#c084fc'
                    ? 'url(#arrow-violet)'
                    : 'url(#arrow-dmg)';
            const isCmdHighlighted =
              hoveredCommandId !== null && arrow.commandId === hoveredCommandId;
            const isDimmed =
              hoveredCommandId !== null &&
              arrow.commandId !== undefined &&
              arrow.commandId !== hoveredCommandId;

            const dx = arrow.to.cx - arrow.from.cx;
            const dy = arrow.to.cy - arrow.from.cy;
            const len = Math.max(1, Math.hypot(dx, dy));
            // 矢印中点（44%地点）から法線方向へ僅かにずらして矢印線・敵バッジとの重なりを避ける
            const nx = -dy / len;
            const ny = dx / len;
            const sideSign = idx % 2 === 0 ? -1 : 1;
            const rawMidX = arrow.from.cx + dx * 0.44 + nx * 13 * sideSign;
            const rawMidY = arrow.from.cy + dy * 0.44 + ny * 13 * sideSign;
            const pillText = arrow.label ?? '';
            const pillW = pillText ? Math.max(40, Math.ceil(pillText.length * 6.4 + 12)) : 0;
            const pillH = 16;
            const midX = Math.max(pillW / 2 + 4, Math.min(svgW - pillW / 2 - 4, rawMidX));
            const midY = Math.max(pillH / 2 + 4, Math.min(svgH - pillH / 2 - 4, rawMidY));

            return (
              <g
                key={arrow.key}
                opacity={isDimmed ? 0.32 : 1}
                onMouseEnter={() => {
                  if (arrow.commandId) onHoverCommand(arrow.commandId);
                  if (arrow.sourceUnitId) onHoverSource(arrow.sourceUnitId);
                }}
                onMouseLeave={() => {
                  onHoverCommand(null);
                  onHoverSource(null);
                }}
                {...tooltip.bind(arrow.tooltip, { stopPropagation: true, includeFocus: false })}
              >
                {isCmdHighlighted && (
                  <line
                    x1={arrow.from.cx}
                    y1={arrow.from.cy}
                    x2={arrow.to.cx}
                    y2={arrow.to.cy}
                    stroke="#fde047"
                    strokeWidth={6.5}
                    strokeOpacity={0.38}
                    strokeLinecap="round"
                    style={{ pointerEvents: 'none' }}
                  />
                )}
                <line
                  x1={arrow.from.cx}
                  y1={arrow.from.cy}
                  x2={arrow.to.cx}
                  y2={arrow.to.cy}
                  stroke={isCmdHighlighted ? '#fde047' : arrow.color}
                  strokeWidth={isCmdHighlighted ? 3.8 : 2.5}
                  strokeDasharray={arrow.dashed ? '5 3' : undefined}
                  markerEnd={markerId}
                  style={{ cursor: arrow.commandId ? 'pointer' : 'default' }}
                />
                {pillText && len >= 36 && (
                  <g style={{ cursor: arrow.commandId ? 'pointer' : 'default' }}>
                    <rect
                      x={midX - pillW / 2}
                      y={midY - pillH / 2}
                      width={pillW}
                      height={pillH}
                      rx={8}
                      fill={isCmdHighlighted ? '#451a03' : 'rgba(11, 14, 21, 0.92)'}
                      stroke={isCmdHighlighted ? '#fde047' : arrow.color}
                      strokeWidth={isCmdHighlighted ? 1.8 : 1.2}
                    />
                    <text
                      x={midX}
                      y={midY + 3.6}
                      textAnchor="middle"
                      fontSize="9.5"
                      fontWeight="700"
                      fontFamily="Consolas, Cascadia Mono, monospace"
                      fill={isCmdHighlighted ? '#fef08a' : '#ffedd5'}
                    >
                      {pillText}
                    </text>
                  </g>
                )}
              </g>
            );
          })}

          {/* 7. 最前面: 当フレーム発生ダメージのポップアップバッジ（layoutBoardPopups で衝突回避済み） */}
          {positionedPopups.map((popup) => {
            const sr = sourceRectByPopupId.get(popup.id);
            let targetX = popup.anchorX;
            let targetY = popup.anchorY;
            if (sr) {
              // 引き出し線の終点を発生元敵の外周辺上へ吸着させ、コマ内の文字を横切らないようにする
              targetX = Math.max(sr.x + 6, Math.min(sr.x + sr.width - 6, popup.leaderFromX));
              if (popup.y >= sr.y + sr.height) {
                targetY = sr.y + sr.height;
              } else if (popup.y + popup.height <= sr.y) {
                targetY = sr.y;
              } else if (popup.x + popup.width <= sr.x) {
                targetX = sr.x;
                targetY = Math.max(sr.y + 6, Math.min(sr.y + sr.height - 6, popup.leaderFromY));
              } else if (popup.x >= sr.x + sr.width) {
                targetX = sr.x + sr.width;
                targetY = Math.max(sr.y + 6, Math.min(sr.y + sr.height - 6, popup.leaderFromY));
              }
            }

            return (
              <g key={popup.id} style={{ pointerEvents: 'none' }}>
                {popup.displaced && (
                  <>
                    <line
                      x1={popup.leaderFromX}
                      y1={popup.leaderFromY}
                      x2={targetX}
                      y2={targetY}
                      stroke="#fde047"
                      strokeWidth={1.4}
                      strokeDasharray="3 2"
                      strokeOpacity={0.92}
                    />
                    <circle
                      cx={targetX}
                      cy={targetY}
                      r={3}
                      fill="#fde047"
                      stroke="#be123c"
                      strokeWidth={1.2}
                    />
                  </>
                )}
                <rect
                  x={popup.x}
                  y={popup.y}
                  width={popup.width}
                  height={popup.height}
                  rx={6}
                  fill="#be123c"
                  stroke="#fde047"
                  strokeWidth={1.6}
                />
                <text
                  x={popup.x + popup.width / 2}
                  y={popup.y + popup.height * 0.68}
                  textAnchor="middle"
                  fontSize="11"
                  fontWeight="700"
                  fill="#fff7ed"
                >
                  {popup.text}
                </text>
              </g>
            );
          })}

          {/* 7.5. 盤面コマ直接 D&D 移動プレビュー（有効＝緑〜シアン / スワップ＝アンバー / 不可＝赤） */}
          {unitDrag && (
            <g style={{ pointerEvents: 'none' }}>
              {(() => {
                const fromPt = tileCenter(unitDrag.fromPos.x, unitDrag.fromPos.y);
                const toTile = unitDragHoveredTile;
                const toPt = toTile ? tileCenter(toTile.x, toTile.y) : null;
                const isSameTile =
                  toTile !== null &&
                  toTile.x === unitDrag.fromPos.x &&
                  toTile.y === unitDrag.fromPos.y;
                const dragWillFizzle = unitDragMovesExhausted || unitDragOutOfRange;
                const accentStroke = !toTile
                  ? '#94a3b8'
                  : !unitDragIsValid || dragWillFizzle
                    ? '#fb7185'
                    : unitDragSwapAlly
                      ? '#fbbf24'
                      : '#34d399';
                const accentFill = !toTile
                  ? 'transparent'
                  : !unitDragIsValid || dragWillFizzle
                    ? 'rgba(251, 113, 133, 0.24)'
                    : unitDragSwapAlly
                      ? 'rgba(251, 191, 36, 0.26)'
                      : 'rgba(52, 211, 153, 0.24)';

                return (
                  <>
                    <rect
                      x={PAD_X + unitDrag.fromPos.x * CELL_SIZE + 3}
                      y={PAD_TOP + unitDrag.fromPos.y * CELL_SIZE + 3}
                      width={CELL_SIZE - 6}
                      height={CELL_SIZE - 6}
                      rx={6}
                      fill={unitDragSwapAlly ? 'rgba(251, 191, 36, 0.18)' : 'rgba(56, 189, 248, 0.14)'}
                      stroke={unitDragSwapAlly ? '#fbbf24' : '#38bdf8'}
                      strokeWidth={2}
                      strokeDasharray="4 3"
                    />
                    {toTile && toPt && (
                      <>
                        <rect
                          x={PAD_X + toTile.x * CELL_SIZE + 3}
                          y={PAD_TOP + toTile.y * CELL_SIZE + 3}
                          width={CELL_SIZE - 6}
                          height={CELL_SIZE - 6}
                          rx={6}
                          fill={accentFill}
                          stroke={accentStroke}
                          strokeWidth={2.6}
                        />
                        {!isSameTile && (
                          <line
                            x1={fromPt.cx}
                            y1={fromPt.cy}
                            x2={toPt.cx}
                            y2={toPt.cy}
                            stroke={accentStroke}
                            strokeWidth={2.6}
                            strokeDasharray={unitDragSwapAlly ? undefined : '5 3'}
                            markerStart={unitDragSwapAlly ? 'url(#arrow-core)' : undefined}
                            markerEnd={
                              !unitDragIsValid
                                ? 'url(#arrow-dmg)'
                                : unitDragSwapAlly
                                  ? 'url(#arrow-core)'
                                  : 'url(#arrow-cyan)'
                            }
                          />
                        )}
                        {unitDragSwapAlly && !isSameTile && (
                          <g>
                            <rect
                              x={(fromPt.cx + toPt.cx) / 2 - 13}
                              y={(fromPt.cy + toPt.cy) / 2 - 9}
                              width={26}
                              height={18}
                              rx={9}
                              fill="rgba(11, 14, 21, 0.94)"
                              stroke="#fbbf24"
                              strokeWidth={1.4}
                            />
                            <text
                              x={(fromPt.cx + toPt.cx) / 2}
                              y={(fromPt.cy + toPt.cy) / 2 + 3.8}
                              textAnchor="middle"
                              fontSize="11.5"
                              fontWeight="700"
                              fill="#fde68a"
                            >
                              ⇄
                            </text>
                          </g>
                        )}
                        <circle
                          cx={toPt.cx}
                          cy={toPt.cy - 4}
                          r={16}
                          fill="rgba(11, 14, 21, 0.62)"
                          stroke={accentStroke}
                          strokeWidth={2.2}
                          strokeDasharray="4 2"
                        />
                        {(() => {
                          const badgeText = !unitDragIsValid
                            ? t('board.dragBlockedBadge')
                            : unitDragMovesExhausted
                              ? t('board.dragMoveExhaustedBadge')
                              : unitDragOutOfRange
                                ? t('board.dragMoveOutOfRangeBadge')
                                : unitDragSwapAlly
                                  ? `${t('board.dragSwapBadge')} ${unitDragSwapAlly.name}`
                                  : `${toTile.x},${toTile.y}`;
                          const isAsciiBadge = /^[\x20-\x7e]+$/.test(badgeText);
                          const badgeW = Math.max(
                            52,
                            Math.min(
                              CELL_SIZE + 28,
                              Math.ceil(badgeText.length * (isAsciiBadge ? 6.0 : 8.8) + 12)
                            )
                          );
                          const badgeX = Math.max(
                            4,
                            Math.min(svgW - badgeW - 4, toPt.cx - badgeW / 2)
                          );
                          return (
                            <>
                              <rect
                                x={badgeX}
                                y={toPt.cy + 11}
                                width={badgeW}
                                height={16}
                                rx={4}
                                fill="rgba(11, 14, 21, 0.94)"
                                stroke={accentStroke}
                                strokeWidth={1.2}
                              />
                              <text
                                x={badgeX + badgeW / 2}
                                y={toPt.cy + 22.5}
                                textAnchor="middle"
                                fontSize="9.2"
                                fontWeight="700"
                                fill="#f8fafc"
                              >
                                {badgeText}
                              </text>
                            </>
                          );
                        })()}
                      </>
                    )}
                  </>
                );
              })()}
            </g>
          )}

          {/* 7.6. スキル＆局長権能 D&D / ターゲティング時の効果範囲・対象プレビュー */}
          {activePreviewSpec && activePreviewSpec.tile && activePreviewTargeting && (
            <g style={{ pointerEvents: 'none' }}>
              {previewAreaTiles.map((pt) => {
                const isCenter =
                  pt.x === activePreviewSpec.tile!.x && pt.y === activePreviewSpec.tile!.y;
                const isChiefSkill = activePreviewSpec.actorId === 'chief';
                return (
                  <rect
                    key={`skill-preview-${pt.x}-${pt.y}`}
                    x={PAD_X + pt.x * CELL_SIZE + 3}
                    y={PAD_TOP + pt.y * CELL_SIZE + 3}
                    width={CELL_SIZE - 6}
                    height={CELL_SIZE - 6}
                    rx={6}
                    fill={
                      isChiefSkill
                        ? isCenter
                          ? 'rgba(251, 191, 36, 0.34)'
                          : 'rgba(251, 191, 36, 0.16)'
                        : isCenter
                          ? 'rgba(56, 189, 248, 0.34)'
                          : 'rgba(56, 189, 248, 0.16)'
                    }
                    stroke={isChiefSkill ? '#fbbf24' : '#38bdf8'}
                    strokeWidth={isCenter ? 2.5 : 1.4}
                    strokeDasharray={isCenter ? undefined : '4 2'}
                  />
                );
              })}

              {/* 範囲内の対象敵ハイライト枠 */}
              {enemyLayouts
                .filter((layout) => previewMatchedEnemyIds.has(layout.enemy.instanceId))
                .map((layout) => (
                  <rect
                    key={`preview-enemy-${layout.enemy.instanceId}`}
                    x={layout.ex - 4}
                    y={layout.ey - 4}
                    width={layout.ew + 8}
                    height={layout.eh + 8}
                    rx={10}
                    fill="rgba(251, 113, 133, 0.18)"
                    stroke="#fb7185"
                    strokeWidth={2.8}
                  />
                ))}

              {/* 発動元 → ターゲットタイル案内矢印 */}
              {(() => {
                const originPos =
                  activePreviewSpec.actorId === 'chief'
                    ? chief_pos
                    : snapshot.allies[activePreviewSpec.actorId]?.pos;
                if (!originPos) return null;
                const fromPt = tileCenter(originPos.x, originPos.y);
                const toPt = tileCenter(activePreviewSpec.tile.x, activePreviewSpec.tile.y);
                const isChiefSkill = activePreviewSpec.actorId === 'chief';
                return (
                  <line
                    x1={fromPt.cx}
                    y1={fromPt.cy}
                    x2={toPt.cx}
                    y2={toPt.cy}
                    stroke={isChiefSkill ? '#fbbf24' : '#38bdf8'}
                    strokeWidth={2.4}
                    strokeDasharray="5 3"
                    markerEnd={isChiefSkill ? 'url(#arrow-core)' : 'url(#arrow-cyan)'}
                  />
                );
              })()}
            </g>
          )}

          {/* 7.7. かんたんリプレイ連動ライブハイライト層（ホバー／ピン留め：指定マス・効果範囲・移動/入替矢印・発動キャラリング、0pxレイアウト不変） */}
          {highlightedActionPreview && !isPickingTile && !targetingAction && (
            <g className="board-action-preview-layer" style={{ pointerEvents: 'none' }}>
              {(() => {
                const { source, item } = highlightedActionPreview;
                const isPin = source === 'pin';
                const kindLabelMap: Record<EasyReplayActionKind, string> = {
                  ult: t('easyReplay.kind.ult'),
                  ecb: t('easyReplay.kind.ecb'),
                  potestas: t('easyReplay.kind.potestas'),
                  move: t('board.previewMoveBadge'),
                  swap: t('board.previewSwapBadge'),
                  other: t('easyReplay.kind.other'),
                };
                const accent =
                  item.potestasOutcome === 'missed'
                    ? '#fb7185'
                    : item.potestasOutcome === 'retargeted'
                      ? '#fb923c'
                      : item.kind === 'swap'
                        ? '#fbbf24'
                        : item.kind === 'move'
                          ? item.cancelBadge
                            ? '#c084fc'
                            : '#38bdf8'
                          : item.actorColor || '#38bdf8';

                const isBroadArea = item.areaCells.length > 15;
                const actorPos: GridPos | null =
                  item.actorId === 'chief'
                    ? (chief_pos ?? null)
                    : (snapshot.allies[item.actorId]?.pos ?? item.fromPos ?? null);
                const swapPartnerPos: GridPos | null = item.swapPartnerId
                  ? (snapshot.allies[item.swapPartnerId]?.pos ?? item.targetPos ?? null)
                  : null;

                const targetPos = item.targetPos;
                const fromPos = item.fromPos ?? null;
                const showMoveArrow =
                  (item.kind === 'move' || item.kind === 'swap') &&
                  fromPos !== null &&
                  targetPos !== null &&
                  (fromPos.x !== targetPos.x || fromPos.y !== targetPos.y);
                const showSkillConnector =
                  !showMoveArrow &&
                  actorPos !== null &&
                  targetPos !== null &&
                  (actorPos.x !== targetPos.x || actorPos.y !== targetPos.y);

                const targetLabelText = targetPos
                  ? `${isPin ? `${t('board.previewPinPrefix')} ` : ''}(${targetPos.x},${targetPos.y}) ${kindLabelMap[item.kind]}`
                  : '';
                const pillW = targetLabelText
                  ? Math.max(66, Math.ceil(targetLabelText.length * 7.2 + 16))
                  : 0;
                const pillH = 19;
                const rawPillX = targetPos
                  ? PAD_X + (targetPos.x + 0.5) * CELL_SIZE - pillW / 2
                  : 0;
                const rawPillY = targetPos ? PAD_TOP + targetPos.y * CELL_SIZE - pillH - 3 : 0;
                const clampedPillX = Math.max(4, Math.min(svgW - pillW - 4, rawPillX));
                const clampedPillY =
                  rawPillY < 4
                    ? targetPos
                      ? Math.min(svgH - pillH - 4, PAD_TOP + (targetPos.y + 1) * CELL_SIZE + 3)
                      : 4
                    : rawPillY;

                return (
                  <>
                    {/* 効果範囲ハイライトマス群 */}
                    {item.areaCells.map((cell) => {
                      const isTargetCenter =
                        targetPos !== null && cell.x === targetPos.x && cell.y === targetPos.y;
                      if (isTargetCenter) return null;
                      return (
                        <rect
                          key={`er-area-${cell.x}-${cell.y}`}
                          x={PAD_X + cell.x * CELL_SIZE + 3}
                          y={PAD_TOP + cell.y * CELL_SIZE + 3}
                          width={CELL_SIZE - 6}
                          height={CELL_SIZE - 6}
                          rx={6}
                          fill={accent}
                          fillOpacity={isBroadArea ? 0.09 : 0.18}
                          stroke={accent}
                          strokeOpacity={isBroadArea ? 0.42 : 0.72}
                          strokeWidth={1.5}
                          strokeDasharray="4 2"
                        />
                      );
                    })}

                    {/* 移動・スワップ元マス枠 */}
                    {showMoveArrow && fromPos && (
                      <rect
                        x={PAD_X + fromPos.x * CELL_SIZE + 3}
                        y={PAD_TOP + fromPos.y * CELL_SIZE + 3}
                        width={CELL_SIZE - 6}
                        height={CELL_SIZE - 6}
                        rx={6}
                        fill={accent}
                        fillOpacity={0.14}
                        stroke={accent}
                        strokeWidth={2}
                        strokeDasharray="4 3"
                      />
                    )}

                    {/* 発動キャラリング（誰が発動するか） */}
                    {actorPos && (
                      <g>
                        <circle
                          cx={tileCenter(actorPos.x, actorPos.y).cx}
                          cy={tileCenter(actorPos.x, actorPos.y).cy - 4}
                          r={24}
                          fill="none"
                          stroke={accent}
                          strokeWidth={2.6}
                          strokeOpacity={0.85}
                          strokeDasharray={isPin ? undefined : '5 3'}
                        />
                        <circle
                          cx={tileCenter(actorPos.x, actorPos.y).cx}
                          cy={tileCenter(actorPos.x, actorPos.y).cy - 4}
                          r={28}
                          fill="none"
                          stroke={accent}
                          strokeWidth={1.3}
                          strokeOpacity={0.45}
                        />
                      </g>
                    )}

                    {/* スワップ交換相手キャラの副リング */}
                    {item.kind === 'swap' && swapPartnerPos && (
                      <circle
                        cx={tileCenter(swapPartnerPos.x, swapPartnerPos.y).cx}
                        cy={tileCenter(swapPartnerPos.x, swapPartnerPos.y).cy - 4}
                        r={24}
                        fill="none"
                        stroke="#fbbf24"
                        strokeWidth={2.2}
                        strokeOpacity={0.8}
                        strokeDasharray="4 2"
                      />
                    )}

                    {/* スキル発動元 → 指定マスの補助接続線 */}
                    {showSkillConnector && actorPos && targetPos && (
                      <line
                        x1={tileCenter(actorPos.x, actorPos.y).cx}
                        y1={tileCenter(actorPos.x, actorPos.y).cy}
                        x2={tileCenter(targetPos.x, targetPos.y).cx}
                        y2={tileCenter(targetPos.x, targetPos.y).cy}
                        stroke={accent}
                        strokeWidth={2.2}
                        strokeOpacity={0.78}
                        strokeDasharray="5 3"
                        markerEnd={
                          item.kind === 'potestas' ? 'url(#arrow-preview-gold)' : 'url(#arrow-cyan)'
                        }
                      />
                    )}

                    {/* 移動・2人スワップ方向矢印（スワップは双方向 ⇄） */}
                    {showMoveArrow && fromPos && targetPos && (() => {
                      const fPt = tileCenter(fromPos.x, fromPos.y);
                      const tPt = tileCenter(targetPos.x, targetPos.y);
                      const midX = (fPt.cx + tPt.cx) / 2;
                      const midY = (fPt.cy + tPt.cy) / 2;
                      const moveMarker =
                        item.kind === 'swap'
                          ? 'url(#arrow-preview-gold)'
                          : item.cancelBadge
                            ? 'url(#arrow-violet)'
                            : 'url(#arrow-cyan)';
                      return (
                        <g>
                          <line
                            x1={fPt.cx}
                            y1={fPt.cy}
                            x2={tPt.cx}
                            y2={tPt.cy}
                            stroke="#0b0e15"
                            strokeWidth={6}
                            strokeOpacity={0.65}
                            strokeLinecap="round"
                          />
                          <line
                            x1={fPt.cx}
                            y1={fPt.cy}
                            x2={tPt.cx}
                            y2={tPt.cy}
                            stroke={accent}
                            strokeWidth={3.2}
                            strokeDasharray={item.kind === 'swap' ? undefined : '6 3'}
                            markerStart={item.kind === 'swap' ? moveMarker : undefined}
                            markerEnd={moveMarker}
                          />
                          {item.kind === 'swap' && (
                            <g>
                              <rect
                                x={midX - 14}
                                y={midY - 10}
                                width={28}
                                height={20}
                                rx={10}
                                fill="rgba(11, 14, 21, 0.94)"
                                stroke="#fbbf24"
                                strokeWidth={1.6}
                              />
                              <text
                                x={midX}
                                y={midY + 4}
                                textAnchor="middle"
                                fontSize="12"
                                fontWeight="700"
                                fill="#fde68a"
                              >
                                ⇄
                              </text>
                            </g>
                          )}
                        </g>
                      );
                    })()}

                    {/* 指定マスの発光パルス枠 ＆ 座標／技ラベルピル */}
                    {targetPos && (
                      <g>
                        <rect
                          className="board-action-preview-pulse"
                          x={PAD_X + targetPos.x * CELL_SIZE + 2}
                          y={PAD_TOP + targetPos.y * CELL_SIZE + 2}
                          width={CELL_SIZE - 4}
                          height={CELL_SIZE - 4}
                          rx={7}
                          fill={accent}
                          fillOpacity={isPin ? 0.28 : 0.24}
                          stroke={accent}
                          strokeWidth={isPin ? 3.2 : 2.8}
                        />
                        <rect
                          x={PAD_X + targetPos.x * CELL_SIZE + 5}
                          y={PAD_TOP + targetPos.y * CELL_SIZE + 5}
                          width={CELL_SIZE - 10}
                          height={CELL_SIZE - 10}
                          rx={5}
                          fill="none"
                          stroke="#ffffff"
                          strokeOpacity={0.65}
                          strokeWidth={1.1}
                          strokeDasharray="3 3"
                        />
                        <rect
                          x={clampedPillX}
                          y={clampedPillY}
                          width={pillW}
                          height={pillH}
                          rx={5}
                          fill="rgba(11, 14, 21, 0.95)"
                          stroke={accent}
                          strokeWidth={1.6}
                        />
                        <text
                          x={clampedPillX + pillW / 2}
                          y={clampedPillY + 13}
                          textAnchor="middle"
                          fontSize="10.2"
                          fontWeight="700"
                          fontFamily="Consolas, Cascadia Mono, monospace"
                          fill="#f8fafc"
                        >
                          {targetLabelText}
                        </text>
                      </g>
                    )}
                  </>
                );
              })()}
            </g>
          )}

          {/* 8. 座標ピックアップ待機オーバーレイ（敵・味方・力場の上からも 1 クリックで任意マス指定可能。味方移動コマンド時は侵入不可マスをガード） */}
          {isPickingTile && (
            <g
              className="board-tile-picker-layer"
              onMouseLeave={() => setHoveredPickTile(null)}
            >
              {Array.from({ length: rows }).map((_, y) =>
                Array.from({ length: cols }).map((__, x) => {
                  const rx = PAD_X + x * CELL_SIZE;
                  const ry = PAD_TOP + y * CELL_SIZE;
                  const isHovered = hoveredPickTile?.x === x && hoveredPickTile?.y === y;
                  const isCurrentPicked = pickedPos?.x === x && pickedPos?.y === y;
                  const isMoveBlocked = pickingIsAllyMove && !canMoveUnitToTile(sim.stage, { x, y });
                  return (
                    <g
                      key={`pick-${x}-${y}`}
                      style={{ cursor: isMoveBlocked ? 'not-allowed' : 'crosshair' }}
                      onMouseEnter={() => setHoveredPickTile({ x, y })}
                      onClick={(e) => {
                        e.stopPropagation();
                        if (isMoveBlocked) {
                          return;
                        }
                        setHoveredPickTile(null);
                        onPickTile?.({ x, y });
                      }}
                      {...tooltip.bind(
                        isMoveBlocked
                          ? {
                              title: t('board.pickTileBlockedTip', { x, y }),
                              lines: [t('board.pickTileBlockedDesc')],
                              accent: 'dmg',
                            }
                          : {
                              title: t('board.pickTileTip', { x, y }),
                              accent: 'amber',
                            },
                        { stopPropagation: true, includeFocus: false }
                      )}
                    >
                      <rect
                        x={rx + 2}
                        y={ry + 2}
                        width={CELL_SIZE - 4}
                        height={CELL_SIZE - 4}
                        rx={6}
                        fill={
                          isMoveBlocked
                            ? isHovered
                              ? 'rgba(244, 63, 94, 0.28)'
                              : 'rgba(15, 23, 42, 0.42)'
                            : isHovered
                              ? 'rgba(56, 189, 248, 0.34)'
                              : isCurrentPicked
                                ? 'rgba(251, 191, 36, 0.22)'
                                : 'rgba(15, 23, 42, 0.14)'
                        }
                        stroke={
                          isMoveBlocked
                            ? isHovered
                              ? '#fb7185'
                              : 'rgba(244, 63, 94, 0.5)'
                            : isHovered
                              ? '#38bdf8'
                              : isCurrentPicked
                                ? '#fbbf24'
                                : 'rgba(148, 163, 184, 0.32)'
                        }
                        strokeWidth={isHovered ? 2.4 : isCurrentPicked ? 2 : 1}
                        strokeDasharray={isMoveBlocked ? '4 3' : isHovered ? undefined : '4 3'}
                      />
                      {(isHovered || isCurrentPicked) && (
                        <g style={{ pointerEvents: 'none' }}>
                          <rect
                            x={rx + CELL_SIZE / 2 - 22}
                            y={ry + CELL_SIZE / 2 - 10}
                            width={44}
                            height={20}
                            rx={5}
                            fill="rgba(11, 14, 21, 0.92)"
                            stroke={isMoveBlocked ? '#fb7185' : isHovered ? '#38bdf8' : '#fbbf24'}
                            strokeWidth={1.3}
                          />
                          <text
                            x={rx + CELL_SIZE / 2}
                            y={ry + CELL_SIZE / 2 + 4}
                            textAnchor="middle"
                            fontSize="11"
                            fontWeight="700"
                            fontFamily="Consolas, monospace"
                            fill={isMoveBlocked ? '#fda4af' : isHovered ? '#e0f2fe' : '#fde68a'}
                          >
                            {isMoveBlocked ? '✕' : `${x},${y}`}
                          </text>
                        </g>
                      )}
                    </g>
                  );
                })
              )}
            </g>
          )}

          {/* 8.5. スキル／局長権能 ターゲティング待機クリック層（スキル対象は敵が ally_blocked 上に居ても指定可、味方移動アクションのみガード） */}
          {!isPickingTile && targetingAction && (
            <g
              className="board-tile-picker-layer"
              onMouseLeave={() => setHoveredTargetTile(null)}
            >
              {(() => {
                const targetingIsAllyMove = isAllyMoveCommand(sim.dataset, {
                  actor: targetingAction.actorId,
                  action_id: targetingAction.actionId,
                });
                return Array.from({ length: rows }).map((_, y) =>
                  Array.from({ length: cols }).map((__, x) => {
                    const rx = PAD_X + x * CELL_SIZE;
                    const ry = PAD_TOP + y * CELL_SIZE;
                    const isHovered = hoveredTargetTile?.x === x && hoveredTargetTile?.y === y;
                    const isMoveBlocked =
                      targetingIsAllyMove && !canMoveUnitToTile(sim.stage, { x, y });
                    const allyOnTile = Object.values(snapshot.allies).find(
                      (a) => a.pos.x === x && a.pos.y === y
                    );
                    const enemyOnTile = Object.values(snapshot.enemies).find(
                      (en) =>
                        en.appeared &&
                        !en.defeated &&
                        en.footprint.some((ft) => ft.x === x && ft.y === y)
                    );
                    const unitLabel = activePreviewTargeting?.isAllyTargeted
                      ? allyOnTile?.name
                      : enemyOnTile?.name;

                    return (
                      <g
                        key={`target-${x}-${y}`}
                        style={{ cursor: isMoveBlocked ? 'not-allowed' : 'crosshair' }}
                        onMouseEnter={() => setHoveredTargetTile({ x, y })}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (isMoveBlocked) {
                            return;
                          }
                          setHoveredTargetTile(null);
                          onExecuteTargetingAtTile?.({ x, y });
                        }}
                        {...tooltip.bind(
                          isMoveBlocked
                            ? {
                                title: t('board.pickTileBlockedTip', { x, y }),
                                lines: [t('board.pickTileBlockedDesc')],
                                accent: 'dmg',
                              }
                            : {
                                title: unitLabel
                                  ? t('board.targetingTileUnitTip', { name: unitLabel, x, y })
                                  : t('board.targetingTileTip', { x, y }),
                                accent: targetingAction.actorId === 'chief' ? 'amber' : 'cyan',
                              },
                          { stopPropagation: true, includeFocus: false }
                        )}
                      >
                        <rect
                          x={rx + 2}
                          y={ry + 2}
                          width={CELL_SIZE - 4}
                          height={CELL_SIZE - 4}
                          rx={6}
                          fill={
                            isMoveBlocked
                              ? isHovered
                                ? 'rgba(244, 63, 94, 0.24)'
                                : 'rgba(15, 23, 42, 0.34)'
                              : isHovered
                                ? 'rgba(255, 255, 255, 0.04)'
                                : 'transparent'
                          }
                          stroke={
                            isMoveBlocked
                              ? isHovered
                                ? '#fb7185'
                                : 'rgba(244, 63, 94, 0.45)'
                              : isHovered
                                ? targetingAction.actorId === 'chief'
                                  ? '#fde047'
                                  : '#38bdf8'
                                : 'rgba(148, 163, 184, 0.16)'
                          }
                          strokeWidth={isHovered ? 2 : 0.8}
                          strokeDasharray={isMoveBlocked ? '4 3' : undefined}
                        />
                      </g>
                    );
                  })
                );
              })()}
            </g>
          )}
          {/* 8.6. [ステージ] 盤面タイルペイント層（クリック＆ドラッグ連続塗布、chief_pos への岩塗布は保護） */}
          {!isPickingTile && !targetingAction && stagePaintTool !== 'none' && (
            <g
              className="board-stage-paint-layer"
              onMouseLeave={() => setHoveredStageTile(null)}
            >
              {(() => {
                const toolLabel = t(getStagePaintToolLabelKey(stagePaintTool));
                const brushStroke =
                  stagePaintTool === 'blocked'
                    ? '#94a3b8'
                    : stagePaintTool === 'ally_blocked'
                      ? '#c084fc'
                      : stagePaintTool === 'spawn'
                        ? '#fb7185'
                        : stagePaintTool === 'chief'
                          ? '#fbbf24'
                          : '#38bdf8';
                const brushFill =
                  stagePaintTool === 'blocked'
                    ? 'rgba(148, 163, 184, 0.32)'
                    : stagePaintTool === 'ally_blocked'
                      ? 'rgba(192, 132, 252, 0.30)'
                      : stagePaintTool === 'spawn'
                        ? 'rgba(251, 113, 133, 0.30)'
                        : stagePaintTool === 'chief'
                          ? 'rgba(251, 191, 36, 0.30)'
                          : 'rgba(56, 189, 248, 0.28)';

                return Array.from({ length: rows }).map((_, y) =>
                  Array.from({ length: cols }).map((__, x) => {
                    const rx = PAD_X + x * CELL_SIZE;
                    const ry = PAD_TOP + y * CELL_SIZE;
                    const isHovered = hoveredStageTile?.x === x && hoveredStageTile?.y === y;
                    const isChiefProtected =
                      stagePaintTool === 'blocked' &&
                      chief_pos !== undefined &&
                      chief_pos.x === x &&
                      chief_pos.y === y;

                    return (
                      <g
                        key={`paint-${x}-${y}`}
                        style={{ cursor: isChiefProtected ? 'not-allowed' : 'crosshair' }}
                        onMouseEnter={() => setHoveredStageTile({ x, y })}
                        onPointerDown={(e) => handleStagePaintPointerDown(e, { x, y })}
                        onClick={(e) => e.stopPropagation()}
                        {...tooltip.bind(
                          isChiefProtected
                            ? {
                                title: t('board.stagePaintChiefProtectedTip', { x, y }),
                                lines: [t('board.stagePaintChiefProtectedDesc')],
                                accent: 'dmg',
                              }
                            : {
                                title: t('board.stagePaintTileTip', { tool: toolLabel, x, y }),
                                accent:
                                  stagePaintTool === 'blocked' || stagePaintTool === 'chief'
                                    ? 'amber'
                                    : stagePaintTool === 'ally_blocked'
                                      ? 'violet'
                                      : stagePaintTool === 'spawn'
                                        ? 'dmg'
                                        : 'cyan',
                              },
                          { stopPropagation: true, includeFocus: false }
                        )}
                      >
                        <rect
                          x={rx + 2}
                          y={ry + 2}
                          width={CELL_SIZE - 4}
                          height={CELL_SIZE - 4}
                          rx={6}
                          fill={
                            isChiefProtected
                              ? isHovered
                                ? 'rgba(244, 63, 94, 0.32)'
                                : 'rgba(244, 63, 94, 0.12)'
                              : isHovered
                                ? brushFill
                                : 'transparent'
                          }
                          stroke={
                            isChiefProtected
                              ? '#fb7185'
                              : isHovered
                                ? brushStroke
                                : 'rgba(148, 163, 184, 0.22)'
                          }
                          strokeWidth={isHovered ? 2.4 : 0.9}
                          strokeDasharray={isChiefProtected ? '4 3' : isHovered ? undefined : '3 3'}
                        />
                      </g>
                    );
                  })
                );
              })()}
            </g>
          )}

          {/* 8.7. [ステージ] 敵ユニット初期配置マス指定オーバーレイ（フットプリント境界プレビュー付き） */}
          {!isPickingTile && !targetingAction && stagePaintTool === 'none' && isPickingStageEnemyPos && pickingStageEnemy && (
            <g
              className="board-tile-picker-layer"
              onMouseLeave={() => setHoveredStageTile(null)}
            >
              {(() => {
                const dims = resolveEnemyFootprintDims(pickingStageEnemy);
                const enemyName = resolveText(pickingStageEnemy.name, pickingStageEnemy.instance_id);
                const clampedPreview = hoveredStageTile
                  ? clampEnemyOriginPos(sim.stage, hoveredStageTile, dims)
                  : null;
                return (
                  <>
                    {Array.from({ length: rows }).map((_, y) =>
                      Array.from({ length: cols }).map((__, x) => {
                        const rx = PAD_X + x * CELL_SIZE;
                        const ry = PAD_TOP + y * CELL_SIZE;
                        const clamped = clampEnemyOriginPos(sim.stage, { x, y }, dims);
                        const isInPreview =
                          clampedPreview !== null &&
                          x >= clampedPreview.x &&
                          x < clampedPreview.x + dims.w &&
                          y >= clampedPreview.y &&
                          y < clampedPreview.y + dims.h;
                        const isCurrentOrigin =
                          pickingStageEnemy.spawn.pos.x === x &&
                          pickingStageEnemy.spawn.pos.y === y;
                        return (
                          <g
                            key={`stage-enemy-pick-${x}-${y}`}
                            style={{ cursor: 'crosshair' }}
                            onMouseEnter={() => setHoveredStageTile({ x, y })}
                            onClick={(e) => {
                              e.stopPropagation();
                              setHoveredStageTile(null);
                              onPickStageEnemyPos?.(clamped);
                            }}
                            {...tooltip.bind(
                              {
                                title: t('board.stageEnemyPickTileTip', {
                                  name: enemyName,
                                  x: clamped.x,
                                  y: clamped.y,
                                }),
                                accent: 'amber',
                              },
                              { stopPropagation: true, includeFocus: false }
                            )}
                          >
                            <rect
                              x={rx + 2}
                              y={ry + 2}
                              width={CELL_SIZE - 4}
                              height={CELL_SIZE - 4}
                              rx={6}
                              fill={
                                isInPreview
                                  ? 'rgba(251, 191, 36, 0.28)'
                                  : isCurrentOrigin
                                    ? 'rgba(56, 189, 248, 0.22)'
                                    : 'rgba(15, 23, 42, 0.14)'
                              }
                              stroke={
                                isInPreview
                                  ? '#fbbf24'
                                  : isCurrentOrigin
                                    ? '#38bdf8'
                                    : 'rgba(148, 163, 184, 0.28)'
                              }
                              strokeWidth={isInPreview ? 2.2 : isCurrentOrigin ? 1.8 : 0.9}
                              strokeDasharray={isInPreview ? undefined : '4 3'}
                            />
                          </g>
                        );
                      })
                    )}
                    {clampedPreview && (
                      <rect
                        x={PAD_X + clampedPreview.x * CELL_SIZE + 3}
                        y={PAD_TOP + clampedPreview.y * CELL_SIZE + 3}
                        width={dims.w * CELL_SIZE - 6}
                        height={dims.h * CELL_SIZE - 6}
                        rx={8}
                        fill="none"
                        stroke="#fde047"
                        strokeWidth={2.5}
                        style={{ pointerEvents: 'none' }}
                      />
                    )}
                  </>
                );
              })()}
            </g>
          )}

          {/* 8.75. [ステージ] 選択中の敵ユニット移動パス（path）2D ルートプレビュー */}
          {!isPickingTile && !targetingAction && stagePreviewEnemy && (
            <g className="board-stage-path-preview" style={{ pointerEvents: 'none' }}>
              {(() => {
                const dims = resolveEnemyFootprintDims(stagePreviewEnemy);
                const sortedPath = [...stagePreviewEnemy.path].sort((a, b) => a.f - b.f);
                const routePoints =
                  sortedPath.length > 0
                    ? sortedPath
                    : [{ f: stagePreviewEnemy.spawn.appear_f, pos: stagePreviewEnemy.spawn.pos }];
                const blockedCheck = checkEnemyPathBlockedCollision(sim.stage, stagePreviewEnemy);
                const blockedPointSet = new Set(blockedCheck.blockedPointIndices);
                const blockedSegSet = new Set(blockedCheck.blockedSegmentIndices);

                const toCenter = (pos: GridPos) => ({
                  cx: PAD_X + (pos.x + dims.w / 2) * CELL_SIZE,
                  cy: PAD_TOP + (pos.y + dims.h / 2) * CELL_SIZE,
                });

                const centers = routePoints.map((pt) => toCenter(pt.pos));
                const showSingleMarker = sortedPath.length > 0 || isPickingStagePathPoint;
                if (!showSingleMarker) {
                  return null;
                }

                const hoverClamped =
                  isPickingStagePathPoint && hoveredStageTile
                    ? clampEnemyOriginPos(sim.stage, hoveredStageTile, dims)
                    : null;
                const hoverCenter = hoverClamped ? toCenter(hoverClamped) : null;
                const lastCenter = centers[centers.length - 1] ?? null;

                return (
                  <>
                    {/* 区間折れ線矢印（i -> i + 1） */}
                    {centers.map((c0, idx) => {
                      const c1 = centers[idx + 1];
                      if (!c1) return null;
                      const dx = c1.cx - c0.cx;
                      const dy = c1.cy - c0.cy;
                      const dist = Math.hypot(dx, dy);
                      if (dist < 1) return null;
                      const trimStart = Math.min(12, dist * 0.2);
                      const trimEnd = Math.min(16, dist * 0.28);
                      const ux = dx / dist;
                      const uy = dy / dist;
                      const x1 = c0.cx + ux * trimStart;
                      const y1 = c0.cy + uy * trimStart;
                      const x2 = c1.cx - ux * trimEnd;
                      const y2 = c1.cy - uy * trimEnd;
                      const isBlockedSeg = blockedSegSet.has(idx);
                      return (
                        <g key={`stage-path-seg-${idx}`}>
                          <line
                            x1={x1}
                            y1={y1}
                            x2={x2}
                            y2={y2}
                            stroke="rgba(15, 23, 42, 0.85)"
                            strokeWidth={6}
                            strokeLinecap="round"
                          />
                          <line
                            x1={x1}
                            y1={y1}
                            x2={x2}
                            y2={y2}
                            stroke={isBlockedSeg ? '#f87171' : '#38bdf8'}
                            strokeWidth={3.2}
                            strokeLinecap="round"
                            markerEnd={isBlockedSeg ? 'url(#arrow-path-danger)' : 'url(#arrow-cyan)'}
                          />
                        </g>
                      );
                    })}

                    {/* 盤面クリック経由地追加中のライブ予測矢印 */}
                    {hoverCenter && lastCenter && (
                      <line
                        x1={lastCenter.cx}
                        y1={lastCenter.cy}
                        x2={hoverCenter.cx}
                        y2={hoverCenter.cy}
                        stroke="#fbbf24"
                        strokeWidth={2.6}
                        strokeDasharray="6 4"
                        strokeLinecap="round"
                        markerEnd="url(#arrow-preview-gold)"
                      />
                    )}

                    {/* 経由番号ドット（1, 2, 3...） */}
                    {centers.map((c, idx) => {
                      const isOrigin = idx === 0;
                      const isBlockedPt = sortedPath.length > 0 && blockedPointSet.has(idx);
                      const fillColor = isBlockedPt
                        ? '#ef4444'
                        : isOrigin
                          ? '#f59e0b'
                          : '#0ea5e9';
                      const strokeColor = isBlockedPt
                        ? '#fecaca'
                        : isOrigin
                          ? '#fef3c7'
                          : '#e0f2fe';
                      return (
                        <g key={`stage-path-node-${idx}`}>
                          <circle
                            cx={c.cx}
                            cy={c.cy}
                            r={12}
                            fill="rgba(15, 23, 42, 0.88)"
                          />
                          <circle
                            cx={c.cx}
                            cy={c.cy}
                            r={10}
                            fill={fillColor}
                            stroke={strokeColor}
                            strokeWidth={2}
                          />
                          <text
                            x={c.cx}
                            y={c.cy + 4}
                            textAnchor="middle"
                            fontSize={11}
                            fontWeight={800}
                            fill="#0f172a"
                          >
                            {idx + 1}
                          </text>
                        </g>
                      );
                    })}
                  </>
                );
              })()}
            </g>
          )}

          {/* 8.8. [ステージ] 敵移動パス（path）盤面クリック経由地追加オーバーレイ */}
          {!isPickingTile &&
            !targetingAction &&
            stagePaintTool === 'none' &&
            !isPickingStageEnemyPos &&
            isPickingStagePathPoint &&
            stagePreviewEnemy && (
              <g
                className="board-tile-picker-layer"
                onMouseLeave={() => setHoveredStageTile(null)}
              >
                {(() => {
                  const dims = resolveEnemyFootprintDims(stagePreviewEnemy);
                  const enemyName = resolveText(
                    stagePreviewEnemy.name,
                    stagePreviewEnemy.instance_id
                  );
                  const clampedPreview = hoveredStageTile
                    ? clampEnemyOriginPos(sim.stage, hoveredStageTile, dims)
                    : null;
                  return (
                    <>
                      {Array.from({ length: rows }).map((_, y) =>
                        Array.from({ length: cols }).map((__, x) => {
                          const rx = PAD_X + x * CELL_SIZE;
                          const ry = PAD_TOP + y * CELL_SIZE;
                          const clamped = clampEnemyOriginPos(sim.stage, { x, y }, dims);
                          const isInPreview =
                            clampedPreview !== null &&
                            x >= clampedPreview.x &&
                            x < clampedPreview.x + dims.w &&
                            y >= clampedPreview.y &&
                            y < clampedPreview.y + dims.h;
                          return (
                            <g
                              key={`stage-path-pick-${x}-${y}`}
                              style={{ cursor: 'crosshair' }}
                              onMouseEnter={() => setHoveredStageTile({ x, y })}
                              onClick={(e) => {
                                e.stopPropagation();
                                onPickStagePathPoint?.(clamped);
                              }}
                              {...tooltip.bind(
                                {
                                  title: t('board.stagePathPickTileTip', {
                                    name: enemyName,
                                    x: clamped.x,
                                    y: clamped.y,
                                  }),
                                  accent: 'cyan',
                                },
                                { stopPropagation: true, includeFocus: false }
                              )}
                            >
                              <rect
                                x={rx + 2}
                                y={ry + 2}
                                width={CELL_SIZE - 4}
                                height={CELL_SIZE - 4}
                                rx={6}
                                fill={
                                  isInPreview
                                    ? 'rgba(56, 189, 248, 0.24)'
                                    : 'rgba(15, 23, 42, 0.12)'
                                }
                                stroke={
                                  isInPreview
                                    ? '#38bdf8'
                                    : 'rgba(148, 163, 184, 0.24)'
                                }
                                strokeWidth={isInPreview ? 2.2 : 0.85}
                                strokeDasharray={isInPreview ? undefined : '4 3'}
                              />
                            </g>
                          );
                        })
                      )}
                      {clampedPreview && (
                        <rect
                          x={PAD_X + clampedPreview.x * CELL_SIZE + 3}
                          y={PAD_TOP + clampedPreview.y * CELL_SIZE + 3}
                          width={dims.w * CELL_SIZE - 6}
                          height={dims.h * CELL_SIZE - 6}
                          rx={8}
                          fill="none"
                          stroke="#38bdf8"
                          strokeWidth={2.5}
                          style={{ pointerEvents: 'none' }}
                        />
                      )}
                    </>
                  );
                })()}
              </g>
            )}
        </svg>

        {/* オーバーレイ層 1: 上端中央フローティング案内バナー（座標指定 / ターゲティング / ステージペイント / 経路追加 / 操作中ポーズ） */}
        {(isPickingTile ||
          targetingAction !== null ||
          stagePaintTool !== 'none' ||
          isPickingStageEnemyPos ||
          isPickingStagePathPoint ||
          isAutoHoldPaused) && (
          <div className="board-overlay-top" role="status" aria-live="polite">
            {isPickingTile && (
              <div className="board-floating-pill is-pick">
                <span className="badge badge-warning">{t('board.pickBannerTitle')}</span>
                <span className="board-floating-text">
                  {t('board.pickBannerDesc', { target: pickingTargetLabel ?? 'command' })}
                </span>
                {onCancelPickTile && (
                  <button type="button" className="btn btn-sm" onClick={onCancelPickTile}>
                    {t('board.pickCancelBtn')}
                  </button>
                )}
              </div>
            )}

            {!isPickingTile && !targetingAction && stagePaintTool !== 'none' && (
              <div className="board-floating-pill is-stage-paint">
                <span className="badge badge-info">{t('board.stagePaintBannerBadge')}</span>
                <span className="board-floating-text">
                  {t('board.stagePaintBannerDesc', {
                    tool: t(getStagePaintToolLabelKey(stagePaintTool)),
                  })}
                </span>
                {onExitStagePaint && (
                  <button type="button" className="btn btn-sm" onClick={onExitStagePaint}>
                    {t('board.stagePaintExitBtn')}
                  </button>
                )}
              </div>
            )}

            {!isPickingTile &&
              !targetingAction &&
              stagePaintTool === 'none' &&
              isPickingStageEnemyPos &&
              pickingStageEnemy && (
                <div className="board-floating-pill is-pick">
                  <span className="badge badge-warning">
                    {t('board.stageEnemyPickBannerTitle')}
                  </span>
                  <span className="board-floating-text">
                    {t('board.stageEnemyPickBannerDesc', {
                      name: resolveText(pickingStageEnemy.name, pickingStageEnemy.instance_id),
                      size: `${resolveEnemyFootprintDims(pickingStageEnemy).w}×${resolveEnemyFootprintDims(pickingStageEnemy).h}`,
                    })}
                  </span>
                  {onCancelPickStageEnemyPos && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={onCancelPickStageEnemyPos}
                    >
                      {t('board.pickCancelBtn')}
                    </button>
                  )}
                </div>
              )}

            {!isPickingTile &&
              !targetingAction &&
              stagePaintTool === 'none' &&
              !isPickingStageEnemyPos &&
              isPickingStagePathPoint &&
              stagePreviewEnemy && (
                <div className="board-floating-pill is-stage-paint">
                  <span className="badge badge-info">
                    {t('board.stagePathPickBannerTitle')}
                  </span>
                  <span className="board-floating-text">
                    {t('board.stagePathPickBannerDesc', {
                      name: resolveText(stagePreviewEnemy.name, stagePreviewEnemy.instance_id),
                      count: stagePreviewEnemy.path.length,
                    })}
                  </span>
                  {onCancelPickStagePathPoint && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={onCancelPickStagePathPoint}
                    >
                      {t('board.stagePaintExitBtn')}
                    </button>
                  )}
                </div>
              )}

            {!isPickingTile && targetingAction && (
              <div
                className={`board-floating-pill${
                  targetingAction.source === 'hotkey_f' ? ' is-hotkey-f' : ' is-targeting'
                }`}
              >
                <span className="badge badge-warning">
                  {targetingAction.source === 'hotkey_f' ? '★ F' : '⌖'}{' '}
                  {t('board.targetingBannerTitle')}
                </span>
                <span className="board-floating-text">
                  {targetingAction.source === 'hotkey_f'
                    ? t('board.targetingBannerFHint')
                    : t('board.targetingBannerDesc', {
                        actor: resolveActorName(sim.dataset, targetingAction.actorId, locale),
                        action: resolveActionLabel(
                          sim.dataset,
                          targetingAction.actorId,
                          targetingAction.actionId,
                          locale
                        ),
                      })}
                </span>
                {isAutoHoldPaused && (
                  <span className="badge board-autohold-badge">❚❚ {t('board.autoHoldBadge')}</span>
                )}
                {onCancelTargeting && (
                  <button type="button" className="btn btn-sm" onClick={onCancelTargeting}>
                    {t('board.targetingCancelBtn')}
                  </button>
                )}
              </div>
            )}

            {!isPickingTile &&
              !targetingAction &&
              stagePaintTool === 'none' &&
              !isPickingStageEnemyPos &&
              !isPickingStagePathPoint &&
              isAutoHoldPaused && (
              <div
                className="board-floating-pill is-autohold"
                {...tooltip.bind(
                  {
                    title: t('board.autoHoldTipTitle'),
                    lines: [t('board.autoHoldTipLine')],
                    accent: 'amber',
                  },
                  { includeFocus: false }
                )}
              >
                <span className="board-autohold-dot" aria-hidden="true" />
                <span>❚❚ {t('board.autoHoldBadge')}</span>
              </div>
            )}
          </div>
        )}

        {/* オーバーレイ層 2: キャラ横スキルポップアップ（popup 方式・既定、ドラッグ／ターゲティング中は即非表示） */}
        {shouldShowUnitSkillPopup &&
          unitSkillPopupPos &&
          activeEditorActorId &&
          activeConvict && (
            <div
              ref={popupRef}
              className={`board-unit-skill-popup place-${unitSkillPopupPos.placement}`}
              role="dialog"
              aria-label={t('board.popupAria', {
                name: resolveActorName(sim.dataset, activeEditorActorId, locale),
              })}
              style={{
                left: `${unitSkillPopupPos.left}px`,
                top: `${unitSkillPopupPos.top}px`,
              }}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="board-unit-popup-head">
                <span className="board-unit-popup-actor">
                  <span
                    className="dock-actor-dot"
                    style={{ background: getTendencyColor(activeConvict.tendency) }}
                  />
                  <strong>{resolveActorName(sim.dataset, activeEditorActorId, locale)}</strong>
                </span>
                <button
                  type="button"
                  className="board-unit-popup-close"
                  aria-label={t('board.popupCloseAria')}
                  onClick={() => (onDeactivateEditorActor ?? onClearSelection)()}
                  {...tooltip.bind({
                    title: t('board.popupCloseTip'),
                    accent: 'cyan',
                  })}
                >
                  ×
                </button>
              </div>
              <div className="board-unit-popup-list">
                {activePopupSkills.length === 0 ? (
                  <span className="dock-guide">{t('dock.noSkills')}</span>
                ) : (
                  activePopupSkills.map((action) => {
                    const actorName = resolveActorName(sim.dataset, activeEditorActorId, locale);
                    const actorColor = getTendencyColor(activeConvict.tendency);
                    const fullLabel = resolveText(action.name, action.id);
                    const shortLabel = makeCompactActionName(fullLabel);
                    const targeting = inspectActionTargeting(
                      sim.dataset,
                      activeEditorActorId,
                      action.id
                    );
                    const catLabel = t(getSkillCategoryTagKey(action.category));
                    const hintLine = targeting.requiresTile
                      ? t('dock.skillTargetHint')
                      : t('dock.skillInstantHint');
                    const noteText = resolveText(action.notes);

                    return (
                      <button
                        key={action.id}
                        type="button"
                        className={`board-popup-skill-btn cat-${action.category}`}
                        onPointerDown={(e) =>
                          handleStartSkillButtonDrag(
                            e,
                            activeEditorActorId,
                            action.id,
                            fullLabel,
                            actorName,
                            actorColor
                          )
                        }
                        onClick={() => handleActionButtonClick(activeEditorActorId, action.id)}
                        {...tooltip.bind({
                          title: `${actorName} — ${fullLabel}`,
                          badge: catLabel,
                          lines: [hintLine, ...(noteText ? [noteText] : [])],
                          accent: action.category === 'switch' ? 'violet' : 'cyan',
                        })}
                      >
                        <span className="dock-skill-cat">{catLabel}</span>
                        <span className="board-popup-skill-name">{shortLabel}</span>
                        <span className="dock-skill-mode" aria-hidden="true">
                          {targeting.requiresTile ? '⌖' : '⚡'}
                        </span>
                      </button>
                    );
                  })
                )}
              </div>
            </div>
          )}

        {/* オーバーレイ層 2.5: モバイル専用・残移動回数＆移動制限コンパクトピル（ヘッダ非表示環境でも 0px シフトで常時視認） */}
        {isMobileViewport && (stageMoveHud.hasMoveLimit || stageMoveHud.hasRestriction) && (
          <div className="board-mobile-move-hud">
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
                    width="11"
                    height="11"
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
                  <span>{stageMoveHud.restrictionShortLabel}</span>
                </span>
              )}
          </div>
        )}

        {/* オーバーレイ層 3: 盤面右下寄り・大型丸型局長権能 HUD（閲覧・編集モード共通常時表示／0px シフト・通常＆限界突破の 2 モード自動切替） */}
        {showPotestasOrb && activePotestas && chiefPotestasHud && (
          <div
            className={`board-potestas-orb-wrap${isEditMode ? ' is-edit-mode' : ' is-view-mode'}${
              isMobileViewport ? ' is-mobile-compact' : ''
            }${
              unitDrag ||
              isStageBoardModeActive ||
              isPickingTile ||
              (targetingAction && targetingAction.actorId !== 'chief')
                ? ' is-board-passthrough'
                : ''
            }`}
            style={
              chiefPotestasHudLayout
                ? ({
                    left: `${chiefPotestasHudLayout.left}px`,
                    top: `${chiefPotestasHudLayout.top}px`,
                    width: `${chiefPotestasHudLayout.width}px`,
                    right: 'auto',
                    bottom: 'auto',
                    '--potestas-hud-scale': String(chiefPotestasHudLayout.hudScale),
                  } as CSSProperties)
                : undefined
            }
          >
            {(() => {
              const chiefName = resolveActorName(sim.dataset, 'chief', locale);
              const potName = chiefPotestasHud.fullName;
              const potNotes = resolveText(activePotestas.notes ?? activePotestas.description);
              const potInfo = inspectActionTargeting(sim.dataset, 'chief', activePotestas.id);
              const isTargetingPotestas =
                isEditMode &&
                targetingAction?.actorId === 'chief' &&
                targetingAction?.actionId === activePotestas.id;
              const isHotkeyHeld = isTargetingPotestas && targetingAction?.source === 'hotkey_f';
              const isOverlimit = chiefPotestasHud.mode === 'overlimit';
              const ol = chiefPotestasHud.overlimit;

              const potTooltipLines: string[] = [
                t('board.potestasHudEgLine', {
                  current: formatHudNumber(chiefPotestasHud.currentEnergy),
                  max: chiefPotestasHud.maxEnergy,
                  cost: chiefPotestasHud.energyCost,
                }),
              ];
              if (ol) {
                potTooltipLines.push(
                  t('board.potestasHudOverlimitPoolLine', {
                    gauge: formatHudNumber(ol.gaugeValue),
                    total: formatHudNumber(ol.totalGained),
                    conversions: ol.conversions,
                  })
                );
                if (ol.isEnergyCapReached) {
                  potTooltipLines.push(
                    t('board.potestasHudOverlimitCapLine', {
                      max: chiefPotestasHud.maxEnergy,
                    })
                  );
                }
                if (ol.isBuffActive) {
                  potTooltipLines.push(
                    t('board.potestasHudOverlimitBuffLine', {
                      stacks: ol.buffStacks,
                      maxStacks: ol.buffMaxStacks,
                      atkPct: ol.buffStacks * 4,
                      remF: ol.buffRemainingF,
                      sec: (ol.buffRemainingF / Math.max(1, sim.fps)).toFixed(1),
                    })
                  );
                } else {
                  potTooltipLines.push(
                    t('board.potestasHudOverlimitBuffNone', {
                      maxStacks: ol.buffMaxStacks,
                    })
                  );
                }
              }
              if (potNotes) {
                potTooltipLines.push(potNotes);
              }
              if (isEditMode) {
                potTooltipLines.push(
                  potInfo.requiresTile
                    ? t('board.potestasOrbHintTarget')
                    : t('board.potestasOrbHintInstant'),
                  t('board.potestasOrbChangeHint')
                );
              } else {
                potTooltipLines.push(t('board.potestasHudViewHint'));
              }

              // 左上〜真上の限界突破部分弧アーク＆右下【深層狂瞳】バッジの純粋ジオメトリ参照
              const olArc = ol?.arc ?? null;
              const buffGeo = getOverlimitBuffBadgeGeometry();
              const buffOffset = ol
                ? buffGeo.ringCircumference * (1 - ol.buffRemainingRatio)
                : buffGeo.ringCircumference;

              return (
                <div className={`board-potestas-hud${isOverlimit ? ' is-overlimit' : ' is-standard'}`}>
                  <button
                    type="button"
                    className={`board-potestas-orb${isOverlimit ? ' is-overlimit' : ''}${
                      isEditMode ? ' is-editable' : ' is-readonly'
                    }${!chiefPotestasHud.canAfford ? ' is-insufficient' : ''}${
                      isTargetingPotestas ? ' is-targeting' : ''
                    }${isHotkeyHeld ? ' is-hotkey-held' : ''}`}
                    aria-pressed={isEditMode ? isTargetingPotestas : undefined}
                    aria-label={
                      isEditMode
                        ? t('board.potestasOrbAria', { name: potName })
                        : t('board.potestasHudViewAria', {
                            name: potName,
                            current: formatHudNumber(chiefPotestasHud.currentEnergy),
                            max: chiefPotestasHud.maxEnergy,
                          })
                    }
                    onPointerDown={(e) => {
                      if (!isEditMode) return;
                      handleStartSkillButtonDrag(
                        e,
                        'chief',
                        activePotestas.id,
                        potName,
                        chiefName,
                        isOverlimit ? '#f87171' : '#fbbf24'
                      );
                    }}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (!isEditMode) return;
                      handleActionButtonClick('chief', activePotestas.id);
                    }}
                    {...tooltip.bind({
                      title: `${chiefName}「${potName}」`,
                      badge: isEditMode ? 'F' : `${formatHudNumber(chiefPotestasHud.currentEnergy)}/${chiefPotestasHud.maxEnergy}`,
                      lines: potTooltipLines,
                      accent: isOverlimit ? 'dmg' : 'amber',
                    })}
                  >
                    {/* 左上部分弧（8時→12時）＆右下赤丸バフ SVG オーバーレイ（限界突破モード専用・幾何学的非交差） */}
                    {isOverlimit && ol && olArc && (
                      <svg
                        className="board-potestas-overlimit-svg"
                        viewBox={`0 0 ${OVERLIMIT_HUD_VIEWBOX_SIZE} ${OVERLIMIT_HUD_VIEWBOX_SIZE}`}
                        aria-hidden="true"
                      >
                        <defs>
                          <linearGradient
                            id="overlimit-arc-grad"
                            gradientUnits="userSpaceOnUse"
                            x1={olArc.startPoint.x.toFixed(2)}
                            y1={olArc.startPoint.y.toFixed(2)}
                            x2={olArc.endPoint.x.toFixed(2)}
                            y2={olArc.endPoint.y.toFixed(2)}
                          >
                            {ol.isEnergyCapReached ? (
                              <>
                                <stop offset="0%" stopColor="#f97316" />
                                <stop offset="55%" stopColor="#fbbf24" />
                                <stop offset="100%" stopColor="#fef08a" />
                              </>
                            ) : (
                              <>
                                <stop offset="0%" stopColor="#dc2626" />
                                <stop offset="48%" stopColor="#ef4444" />
                                <stop offset="82%" stopColor="#f97316" />
                                <stop offset="100%" stopColor="#fbbf24" />
                              </>
                            )}
                          </linearGradient>
                        </defs>
                        {/* 0..100 部分弧ベース（暗色ベゼル＋半透明ダークトラックで始点〜終点レールを明示） */}
                        <path
                          d={olArc.trackPath}
                          fill="none"
                          stroke="rgba(9, 13, 22, 0.9)"
                          strokeWidth="9.2"
                          strokeLinecap="round"
                        />
                        <path
                          d={olArc.trackPath}
                          fill="none"
                          stroke="rgba(127, 29, 29, 0.54)"
                          strokeWidth="6.4"
                          strokeLinecap="round"
                        />
                        {/* 始点（0%・8時方向）と終点（100%・12時方向）の極小アンカー目盛り */}
                        <circle
                          cx={olArc.startPoint.x}
                          cy={olArc.startPoint.y}
                          r="1.6"
                          fill="rgba(254, 202, 202, 0.55)"
                        />
                        <circle
                          cx={olArc.endPoint.x}
                          cy={olArc.endPoint.y}
                          r="1.6"
                          fill="rgba(254, 240, 138, 0.65)"
                        />
                        {/* 0..100 部分弧進捗（発光ベース＋赤〜橙グラデーション本体＋先端ハイライト） */}
                        {olArc.progressPath && (
                          <>
                            <path
                              d={olArc.progressPath}
                              fill="none"
                              stroke={
                                ol.isEnergyCapReached
                                  ? 'rgba(251, 191, 36, 0.42)'
                                  : 'rgba(248, 113, 113, 0.44)'
                              }
                              strokeWidth="10.2"
                              strokeLinecap="round"
                            />
                            <path
                              d={olArc.progressPath}
                              fill="none"
                              stroke="url(#overlimit-arc-grad)"
                              strokeWidth="6.2"
                              strokeLinecap="round"
                            />
                            <circle
                              cx={olArc.progressEndPoint.x}
                              cy={olArc.progressEndPoint.y}
                              r="2.2"
                              fill={ol.isEnergyCapReached ? '#fef9c3' : '#ffedd5'}
                            />
                          </>
                        )}
                        {/* 右下赤丸バフバッジ＋外周残り時間リング（【深層狂瞳】・4時半方向で部分弧と完全分離） */}
                        <g transform={`translate(${buffGeo.cx.toFixed(2)}, ${buffGeo.cy.toFixed(2)})`}>
                          <circle
                            cx="0"
                            cy="0"
                            r={buffGeo.outerRadius}
                            fill="#090d16"
                          />
                          <circle
                            cx="0"
                            cy="0"
                            r={buffGeo.ringRadius}
                            fill={ol.isBuffActive ? '#b91c1c' : '#1e293b'}
                            stroke={
                              ol.isBuffActive
                                ? 'rgba(254, 202, 202, 0.38)'
                                : 'rgba(148, 163, 184, 0.34)'
                            }
                            strokeWidth="2.6"
                          />
                          {ol.isBuffActive && (
                            <circle
                              cx="0"
                              cy="0"
                              r={buffGeo.ringRadius}
                              fill="none"
                              stroke="#fde047"
                              strokeWidth="2.8"
                              strokeLinecap="round"
                              strokeDasharray={`${buffGeo.ringCircumference.toFixed(2)} ${buffGeo.ringCircumference.toFixed(2)}`}
                              strokeDashoffset={buffOffset.toFixed(2)}
                              transform="rotate(-90)"
                            />
                          )}
                          <text
                            x="0"
                            y="4.8"
                            textAnchor="middle"
                            fontSize="13.5"
                            fontWeight="800"
                            fill={ol.isBuffActive ? '#ffffff' : '#94a3b8'}
                          >
                            {ol.buffStacks}
                          </text>
                        </g>
                      </svg>
                    )}

                    <span className="board-potestas-orb-symbol" aria-hidden="true">
                      {chiefPotestasHud.symbol}
                    </span>
                    <span className="board-potestas-orb-label">{chiefPotestasHud.shortLabel}</span>

                    {isEditMode && (
                      <span className="board-potestas-orb-fkey" aria-hidden="true">
                        F
                      </span>
                    )}
                  </button>

                  {/* アイコン直下の局長 EG インジケータ（通常権能: ひし形ドット / 限界突破: ◆ 数字） */}
                  <div
                    className={`board-potestas-eg-bar${isOverlimit ? ' is-overlimit' : ' is-standard'}`}
                    aria-hidden="true"
                  >
                    {isOverlimit && ol ? (
                      <span className="board-potestas-diamond-count">
                        <span className="board-potestas-diamond-glyph">◆</span>
                        <span>{formatHudNumber(chiefPotestasHud.currentEnergy)}</span>
                      </span>
                    ) : (
                      <span className="board-potestas-dots">
                        {chiefPotestasHud.dots.map((dot) => (
                          <span
                            key={dot.index}
                            className={`board-potestas-dot${
                              dot.filled
                                ? ' is-filled'
                                : dot.fillRatio > 0.05
                                  ? ' is-partial'
                                  : ' is-empty'
                            }`}
                          >
                            {dot.filled ? '◆' : '◇'}
                          </span>
                        ))}
                      </span>
                    )}
                  </div>
                </div>
              );
            })()}
          </div>
        )}
      </div>

      {/* モバイル／タッチ入力時のホバー脱却タップ詳細カード（盤面直下表示・外タップ／×で閉じる） */}
      <MobileEntityCard
        card={resolvedTappedCard}
        onClose={() => setTappedEntity(null)}
        onOpenFormula={(enemyId) => onSelectEnemy(enemyId)}
      />
          </>
        );
      })()}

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
      {skillDrag && (
        <div
          className="board-skill-drag-ghost"
          style={{
            left: `${skillDrag.clientX + 14}px`,
            top: `${skillDrag.clientY - 14}px`,
            borderColor: skillDrag.accentColor,
          }}
        >
          <span className="board-skill-drag-dot" style={{ background: skillDrag.accentColor }} />
          <strong>
            {skillDrag.actorName}「{skillDrag.actionLabel}」
          </strong>
          <span className="board-skill-drag-coord">
            {skillDrag.hoveredTile
              ? `(${skillDrag.hoveredTile.x}, ${skillDrag.hoveredTile.y})`
              : t('board.dragCancelOutside')}
          </span>
        </div>
      )}
    </section>
  );
}
