// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import type {
  BattleSnapshot,
  DamageHitRecord,
  EnemySnapshot,
  SimulationTimeline,
} from '../engine/index.ts';
import { useLocale } from '../i18n/LocaleContext.tsx';
import type { GridPos, GridSize } from '../schema/index.ts';
import type {
  BoardAllySummonToken,
  BoardFocusRangeOverlay,
} from './board_hud.ts';
import { canMoveUnitToTile, type ActionTargetingInfo } from './chart_editor.ts';
import { useTooltip } from './TooltipLayer.tsx';
import type {
  BoardRect,
  BoardTargetingState,
  EasyReplayActionKind,
  HighlightedActionPreview,
  PositionedBoardPopup,
  TooltipContent,
} from './types.ts';
import {
  BOARD_CELL_SIZE,
  BOARD_PAD_TOP,
  BOARD_PAD_X,
  resolveActorName,
  resolveBoardTileVisualMeta,
} from './view_helpers.ts';

const CELL_SIZE = BOARD_CELL_SIZE;
const PAD_X = BOARD_PAD_X;
const PAD_TOP = BOARD_PAD_TOP;

export interface BoardActiveUnitDragState {
  unitId: string;
  /** 移動可能な味方召喚物トークン（例: ガオ【七星】）をドラッグ中の場合に指定 */
  summonId?: string;
  summonInstanceId?: string;
  summonLabel?: string;
  fromPos: GridPos;
  hoveredTile: GridPos | null;
}

export interface BoardEnemyLayout {
  enemy: EnemySnapshot;
  w: number;
  h: number;
  isOverlapBoss: boolean;
  floorRect: BoardRect;
  ex: number;
  ey: number;
  ew: number;
  eh: number;
  sourceRect: BoardRect;
  isLargeBox: boolean;
  isSelected: boolean;
  isHovered: boolean;
  markList: EnemySnapshot['marks'][string][];
  visibleMarks: EnemySnapshot['marks'][string][];
  hiddenMarkCount: number;
  marksTooltip: string;
  cumMult: number;
  cumEstDmg: number | null;
  cumHits: number;
  hitsNow: DamageHitRecord[];
  hasHitNow: boolean;
  nameFontSize: number;
  nameBaselineY: number;
  coreRect: BoardRect | null;
  untargetableRect: BoardRect | null;
  cumRect: BoardRect;
  markStripRect: BoardRect | null;
  cumBadgeText: string;
}

export interface BoardActionArrow {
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

export interface BoardSupplyLine {
  key: string;
  sourceUnitId: string;
  from: { cx: number; cy: number };
  to: { cx: number; cy: number };
  color: string;
  emphasized: boolean;
}

export interface BoardPreviewSpec {
  actorId: string;
  actionId: string;
  tile: GridPos | null;
}

export function parseBoardGridSize(size: GridSize): { w: number; h: number } {
  const [wStr, hStr] = size.split('x');
  return {
    w: Math.max(1, Number(wStr) || 1),
    h: Math.max(1, Number(hStr) || 1),
  };
}

export function boardTileCenter(x: number, y: number): { cx: number; cy: number } {
  return {
    cx: PAD_X + (x + 0.5) * CELL_SIZE,
    cy: PAD_TOP + (y + 0.5) * CELL_SIZE,
  };
}

export function boardEnemyCenter(
  x: number,
  y: number,
  size: GridSize,
  footprintDims?: { w: number; h: number }
): { cx: number; cy: number } {
  const { w, h } = footprintDims ?? parseBoardGridSize(size);
  return {
    cx: PAD_X + (x + w * 0.5) * CELL_SIZE,
    cy: PAD_TOP + (y + h * 0.5) * CELL_SIZE,
  };
}

export function buildBoardHexPoints(cx: number, cy: number, r: number): string {
  const pts: string[] = [];
  for (let i = 0; i < 6; i += 1) {
    const angle = ((i * 60 - 90) * Math.PI) / 180;
    pts.push(`${(cx + r * Math.cos(angle)).toFixed(2)},${(cy + r * Math.sin(angle)).toFixed(2)}`);
  }
  return pts.join(' ');
}

export interface TacticalBoardBaseLayersProps {
  sim: SimulationTimeline;
  snapshot: BattleSnapshot;
  cols: number;
  rows: number;
  svgW: number;
  hitTileSet: ReadonlySet<string>;
  hoveredSourceUnitId: string | null;
  selectedAllyId: string | null;
  moveGuideAllowedSet: ReadonlySet<string> | null;
  overlapBossLayouts: readonly BoardEnemyLayout[];
  focusRangeOverlay: BoardFocusRangeOverlay;
  boardAllySummons: readonly BoardAllySummonToken[];
  supplyLines: readonly BoardSupplyLine[];
  onClearSelection: () => void;
  onHoverSource: (unitId: string | null) => void;
}

export function TacticalBoardBaseLayers({
  sim,
  snapshot,
  cols,
  rows,
  svgW,
  hitTileSet,
  hoveredSourceUnitId,
  selectedAllyId,
  moveGuideAllowedSet,
  overlapBossLayouts,
  focusRangeOverlay,
  boardAllySummons,
  supplyLines,
  onClearSelection,
  onHoverSource,
}: TacticalBoardBaseLayersProps) {
  const { locale, t, resolveText } = useLocale();
  const tooltip = useTooltip();

  return (
    <>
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
            <g key={key} onClick={onClearSelection} {...tileTooltipBind}>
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
              fill={
                enemy.coreState === 'broken'
                  ? 'rgba(186, 230, 253, 0.72)'
                  : 'rgba(254, 205, 211, 0.72)'
              }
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
            {field.tiles.map((tile) => (
              <rect
                key={`${field.instanceId}-${tile.x}-${tile.y}`}
                x={PAD_X + tile.x * CELL_SIZE + 4}
                y={PAD_TOP + tile.y * CELL_SIZE + 4}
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
                    focusRangeOverlay.ownerUnitId &&
                    (() => {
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
        focusRangeOverlay.linkedOwnerUnitId &&
        (() => {
          const focusSummonId = focusRangeOverlay.focus.instanceId;
          const focusedSummon = boardAllySummons.find((s) => s.instanceId === focusSummonId);
          const ownerAlly = snapshot.allies[focusRangeOverlay.linkedOwnerUnitId];
          if (!focusedSummon || !ownerAlly) return null;
          const sumBase = boardTileCenter(focusedSummon.pos.x, focusedSummon.pos.y);
          const sx = sumBase.cx + focusedSummon.offsetX;
          const sy = sumBase.cy + focusedSummon.offsetY;
          const ownerPt = boardTileCenter(ownerAlly.pos.x, ownerAlly.pos.y);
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
    </>
  );
}

export interface TacticalBoardEffectLayersProps {
  snapshot: BattleSnapshot;
  chiefPos: GridPos | undefined;
  svgW: number;
  svgH: number;
  hoveredCommandId: string | null;
  actionArrows: readonly BoardActionArrow[];
  positionedPopups: readonly PositionedBoardPopup[];
  sourceRectByPopupId: ReadonlyMap<string, BoardRect>;
  unitDrag: BoardActiveUnitDragState | null;
  unitDragHoveredTile: GridPos | null;
  unitDragIsValid: boolean;
  unitDragMovesExhausted: boolean;
  unitDragOutOfRange: boolean;
  unitDragSwapAlly: { name: string } | null;
  activePreviewSpec: BoardPreviewSpec | null;
  activePreviewTargeting: ActionTargetingInfo | null;
  previewAreaTiles: readonly GridPos[];
  previewMatchedEnemyIds: ReadonlySet<string>;
  enemyLayouts: readonly BoardEnemyLayout[];
  highlightedActionPreview: HighlightedActionPreview | null;
  isPickingTile: boolean;
  targetingAction: BoardTargetingState | null;
  onHoverCommand: (commandId: string | null) => void;
  onHoverSource: (unitId: string | null) => void;
}

export function TacticalBoardEffectLayers({
  snapshot,
  chiefPos,
  svgW,
  svgH,
  hoveredCommandId,
  actionArrows,
  positionedPopups,
  sourceRectByPopupId,
  unitDrag,
  unitDragHoveredTile,
  unitDragIsValid,
  unitDragMovesExhausted,
  unitDragOutOfRange,
  unitDragSwapAlly,
  activePreviewSpec,
  activePreviewTargeting,
  previewAreaTiles,
  previewMatchedEnemyIds,
  enemyLayouts,
  highlightedActionPreview,
  isPickingTile,
  targetingAction,
  onHoverCommand,
  onHoverSource,
}: TacticalBoardEffectLayersProps) {
  const { t } = useLocale();
  const tooltip = useTooltip();

  return (
    <>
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
            const fromPt = boardTileCenter(unitDrag.fromPos.x, unitDrag.fromPos.y);
            const toTile = unitDragHoveredTile;
            const toPt = toTile ? boardTileCenter(toTile.x, toTile.y) : null;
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
                  fill={
                    unitDragSwapAlly ? 'rgba(251, 191, 36, 0.18)' : 'rgba(56, 189, 248, 0.14)'
                  }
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
                ? chiefPos
                : snapshot.allies[activePreviewSpec.actorId]?.pos;
            if (!originPos) return null;
            const fromPt = boardTileCenter(originPos.x, originPos.y);
            const toPt = boardTileCenter(activePreviewSpec.tile.x, activePreviewSpec.tile.y);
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
                ? (chiefPos ?? null)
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
                      cx={boardTileCenter(actorPos.x, actorPos.y).cx}
                      cy={boardTileCenter(actorPos.x, actorPos.y).cy - 4}
                      r={24}
                      fill="none"
                      stroke={accent}
                      strokeWidth={2.6}
                      strokeOpacity={0.85}
                      strokeDasharray={isPin ? undefined : '5 3'}
                    />
                    <circle
                      cx={boardTileCenter(actorPos.x, actorPos.y).cx}
                      cy={boardTileCenter(actorPos.x, actorPos.y).cy - 4}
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
                    cx={boardTileCenter(swapPartnerPos.x, swapPartnerPos.y).cx}
                    cy={boardTileCenter(swapPartnerPos.x, swapPartnerPos.y).cy - 4}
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
                    x1={boardTileCenter(actorPos.x, actorPos.y).cx}
                    y1={boardTileCenter(actorPos.x, actorPos.y).cy}
                    x2={boardTileCenter(targetPos.x, targetPos.y).cx}
                    y2={boardTileCenter(targetPos.x, targetPos.y).cy}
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
                {showMoveArrow &&
                  fromPos &&
                  targetPos &&
                  (() => {
                    const fPt = boardTileCenter(fromPos.x, fromPos.y);
                    const tPt = boardTileCenter(targetPos.x, targetPos.y);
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
    </>
  );
}
