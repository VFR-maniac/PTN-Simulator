// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import type { PointerEvent as ReactPointerEvent } from 'react';
import type { BattleSnapshot, SimulationTimeline } from '../engine/index.ts';
import { useLocale } from '../i18n/LocaleContext.tsx';
import {
  resolveEnemyFootprintDims,
  type EnemyInstance,
  type GridPos,
} from '../schema/index.ts';
import {
  canMoveUnitToTile,
  isAllyMoveCommand,
  type ActionTargetingInfo,
} from './chart_editor.ts';
import {
  checkEnemyPathBlockedCollision,
  clampEnemyOriginPos,
  getStagePaintToolLabelKey,
  type StagePaintTool,
} from './stage_editor.ts';
import { useTooltip } from './TooltipLayer.tsx';
import type { BoardTargetingState } from './types.ts';
import { BOARD_CELL_SIZE, BOARD_PAD_TOP, BOARD_PAD_X } from './view_helpers.ts';

const CELL_SIZE = BOARD_CELL_SIZE;
const PAD_X = BOARD_PAD_X;
const PAD_TOP = BOARD_PAD_TOP;

export interface TacticalBoardInteractionLayersProps {
  sim: SimulationTimeline;
  snapshot: BattleSnapshot;
  cols: number;
  rows: number;
  chiefPos: GridPos | undefined;
  isPickingTile: boolean;
  pickingIsAllyMove: boolean;
  pickedPos: GridPos | null;
  hoveredPickTile: GridPos | null;
  onHoverPickTile: (pos: GridPos | null) => void;
  onPickTile?: (pos: GridPos) => void;
  targetingAction: BoardTargetingState | null;
  activePreviewTargeting: ActionTargetingInfo | null;
  hoveredTargetTile: GridPos | null;
  onHoverTargetTile: (pos: GridPos | null) => void;
  onExecuteTargetingAtTile?: (pos: GridPos) => void;
  stagePaintTool: StagePaintTool;
  hoveredStageTile: GridPos | null;
  onHoverStageTile: (pos: GridPos | null) => void;
  onStagePaintPointerDown: (e: ReactPointerEvent<SVGGElement>, pos: GridPos) => void;
  isPickingStageEnemyPos: boolean;
  pickingStageEnemy: EnemyInstance | null;
  onPickStageEnemyPos?: (pos: GridPos) => void;
  stagePreviewEnemy: EnemyInstance | null;
  isPickingStagePathPoint: boolean;
  onPickStagePathPoint?: (pos: GridPos) => void;
}

export function TacticalBoardInteractionLayers({
  sim,
  snapshot,
  cols,
  rows,
  chiefPos,
  isPickingTile,
  pickingIsAllyMove,
  pickedPos,
  hoveredPickTile,
  onHoverPickTile,
  onPickTile,
  targetingAction,
  activePreviewTargeting,
  hoveredTargetTile,
  onHoverTargetTile,
  onExecuteTargetingAtTile,
  stagePaintTool,
  hoveredStageTile,
  onHoverStageTile,
  onStagePaintPointerDown,
  isPickingStageEnemyPos,
  pickingStageEnemy,
  onPickStageEnemyPos,
  stagePreviewEnemy,
  isPickingStagePathPoint,
  onPickStagePathPoint,
}: TacticalBoardInteractionLayersProps) {
  const { t, resolveText } = useLocale();
  const tooltip = useTooltip();

  return (
    <>
      {/* 8. 座標ピックアップ待機オーバーレイ（敵・味方・力場の上からも 1 クリックで任意マス指定可能。味方移動コマンド時は侵入不可マスをガード） */}
      {isPickingTile && (
        <g
          className="board-tile-picker-layer"
          onMouseLeave={() => onHoverPickTile(null)}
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
                  onMouseEnter={() => onHoverPickTile({ x, y })}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (isMoveBlocked) {
                      return;
                    }
                    onHoverPickTile(null);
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
          onMouseLeave={() => onHoverTargetTile(null)}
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
                    onMouseEnter={() => onHoverTargetTile({ x, y })}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (isMoveBlocked) {
                        return;
                      }
                      onHoverTargetTile(null);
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
          onMouseLeave={() => onHoverStageTile(null)}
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
                  chiefPos !== undefined &&
                  chiefPos.x === x &&
                  chiefPos.y === y;

                return (
                  <g
                    key={`paint-${x}-${y}`}
                    style={{ cursor: isChiefProtected ? 'not-allowed' : 'crosshair' }}
                    onMouseEnter={() => onHoverStageTile({ x, y })}
                    onPointerDown={(e) => onStagePaintPointerDown(e, { x, y })}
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
      {!isPickingTile &&
        !targetingAction &&
        stagePaintTool === 'none' &&
        isPickingStageEnemyPos &&
        pickingStageEnemy && (
          <g
            className="board-tile-picker-layer"
            onMouseLeave={() => onHoverStageTile(null)}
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
                          onMouseEnter={() => onHoverStageTile({ x, y })}
                          onClick={(e) => {
                            e.stopPropagation();
                            onHoverStageTile(null);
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
                        markerEnd={
                          isBlockedSeg ? 'url(#arrow-path-danger)' : 'url(#arrow-cyan)'
                        }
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
            onMouseLeave={() => onHoverStageTile(null)}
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
                          onMouseEnter={() => onHoverStageTile({ x, y })}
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
    </>
  );
}
