// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import type {
  BattleSnapshot,
  DamageSummaryAtTime,
  SimulationTimeline,
  TimelineEvent,
} from '../engine/index.ts';
import type { DamageBreakdown, GridSize } from '../schema/index.ts';
import {
  getTendencyBg,
  getTendencyColor,
  getTendencyShort,
  resolveActorName,
} from './view_helpers.ts';

export interface TacticalBoardProps {
  sim: SimulationTimeline;
  snapshot: BattleSnapshot;
  damageSummary: DamageSummaryAtTime;
  selectedEnemyId: string | null;
  selectedAllyId: string | null;
  hoveredSourceUnitId: string | null;
  activeBreakdown: DamageBreakdown | null;
  onSelectEnemy: (enemyId: string) => void;
  onSelectAlly: (allyId: string) => void;
  onClearSelection: () => void;
  onHoverSource: (unitId: string | null) => void;
}

const CELL_SIZE = 74;
const PAD_X = 30;
const PAD_Y = 30;

const MARK_LABELS: Record<string, string> = {
  freeze_mark: '凍結',
  burn_mark: '燃焼',
  fear_mark: '恐怖',
  bleed_mark: '流血',
  electro_mark: '感電',
};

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
    cy: PAD_Y + (y + 0.5) * CELL_SIZE,
  };
}

function enemyCenter(x: number, y: number, size: GridSize): { cx: number; cy: number } {
  const { w, h } = parseSize(size);
  return {
    cx: PAD_X + (x + w * 0.5) * CELL_SIZE,
    cy: PAD_Y + (y + h * 0.5) * CELL_SIZE,
  };
}

function formatMarkShort(tag: string): string {
  return MARK_LABELS[tag] ?? tag.replace(/_mark$/, '');
}

export function TacticalBoard({
  sim,
  snapshot,
  damageSummary,
  selectedEnemyId,
  selectedAllyId,
  hoveredSourceUnitId,
  activeBreakdown,
  onSelectEnemy,
  onSelectAlly,
  onClearSelection,
  onHoverSource,
}: TacticalBoardProps) {
  const { cols, rows, blocked_tiles, spawn_tiles, chief_pos } = sim.stage.grid;
  const svgW = PAD_X * 2 + cols * CELL_SIZE;
  const svgH = PAD_Y * 2 + rows * CELL_SIZE;

  const blockedSet = new Set(blocked_tiles.map((t) => `${t.x},${t.y}`));
  const spawnSet = new Set(spawn_tiles.map((t) => `${t.x},${t.y}`));

  // 現在フレームで発動／着弾中のイベント抽出
  const activeCastActors = new Set<string>();
  const activeHits: Array<Extract<TimelineEvent, { kind: 'effect_hit' }>> = [];
  const activeMoves: Array<Extract<TimelineEvent, { kind: 'unit_move' }>> = [];

  for (const ev of snapshot.activeEvents) {
    if (ev.kind === 'command_input') {
      activeCastActors.add(ev.command.actor);
    } else if (ev.kind === 'effect_hit') {
      activeHits.push(ev);
      activeCastActors.add(ev.actor);
    } else if (ev.kind === 'unit_move') {
      activeMoves.push(ev);
      activeCastActors.add(ev.actor);
    }
  }

  // 効果範囲ハイライトマス（現在フレーム着弾中の affectedTiles を集約）
  const hitTileSet = new Set<string>();
  for (const hit of activeHits) {
    for (const t of hit.affectedTiles) {
      hitTileSet.add(`${t.x},${t.y}`);
    }
  }

  // 発動元 → 対象矢印（重複排除）
  const actionArrows: Array<{
    key: string;
    from: { cx: number; cy: number };
    to: { cx: number; cy: number };
    color: string;
    dashed?: boolean;
  }> = [];
  const arrowKeys = new Set<string>();

  for (const hit of activeHits) {
    const fromPt =
      hit.actor === 'chief' && chief_pos
        ? tileCenter(chief_pos.x, chief_pos.y)
        : tileCenter(hit.casterPos.x, hit.casterPos.y);

    if (hit.targetEnemyIds.length > 0) {
      for (const eId of hit.targetEnemyIds) {
        const enemy = snapshot.enemies[eId];
        if (!enemy || !enemy.appeared) continue;
        const toPt = enemyCenter(enemy.pos.x, enemy.pos.y, enemy.size);
        const key = `${hit.actor}->${eId}:${hit.effect.type}`;
        if (!arrowKeys.has(key)) {
          arrowKeys.add(key);
          actionArrows.push({
            key,
            from: fromPt,
            to: toPt,
            color:
              hit.effect.type === 'core'
                ? '#fbbf24'
                : hit.effect.type === 'mark'
                  ? '#38bdf8'
                  : hit.effect.type === 'field'
                    ? '#c084fc'
                    : '#fb7185',
          });
        }
      }
    } else if (hit.area !== 'self') {
      const toPt = tileCenter(hit.targetPos.x, hit.targetPos.y);
      const key = `${hit.actor}->(${hit.targetPos.x},${hit.targetPos.y}):${hit.effect.type}`;
      if (!arrowKeys.has(key)) {
        arrowKeys.add(key);
        actionArrows.push({
          key,
          from: fromPt,
          to: toPt,
          color: hit.effect.type === 'field' ? '#c084fc' : '#fb7185',
        });
      }
    }
  }

  for (const mv of activeMoves) {
    const fromPt = tileCenter(mv.fromPos.x, mv.fromPos.y);
    const toPt = tileCenter(mv.toPos.x, mv.toPos.y);
    actionArrows.push({
      key: `move:${mv.id}`,
      from: fromPt,
      to: toPt,
      color: mv.purpose === 'cancel' ? '#c084fc' : '#94a3b8',
      dashed: true,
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
    if (targetEnemy && targetEnemy.appeared) {
      const toPt = enemyCenter(targetEnemy.pos.x, targetEnemy.pos.y, targetEnemy.size);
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
        if (!enemy.appeared) continue;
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
            to: enemyCenter(enemy.pos.x, enemy.pos.y, enemy.size),
            color: accent,
            emphasized: true,
          });
        }
      }
    }
  }

  const selectedLabel = selectedEnemyId
    ? `選択敵: ${snapshot.enemies[selectedEnemyId]?.name ?? selectedEnemyId}`
    : selectedAllyId
      ? `選択味方: ${resolveActorName(sim.dataset, selectedAllyId)}`
      : 'コマをクリックで詳細＆供給ライン表示';

  return (
    <section className="pane pane-left" aria-label="2Dタクティカル盤面">
      <div className="pane-header">
        <div className="pane-title">
          <span>2D タクティカル盤面</span>
          <span className="pane-subtitle">
            {sim.stage.name} ({cols}×{rows})
          </span>
        </div>
        <div className="header-group">
          <span className="pane-subtitle">{selectedLabel}</span>
          {(selectedEnemyId || selectedAllyId) && (
            <button type="button" className="btn btn-sm" onClick={onClearSelection}>
              選択解除
            </button>
          )}
        </div>
      </div>

      <div className="board-stage">
        <svg
          className="board-svg"
          viewBox={`0 0 ${svgW} ${svgH}`}
          preserveAspectRatio="xMidYMid meet"
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              onClearSelection();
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
              <line x1="0" y1="0" x2="0" y2="10" stroke="#334155" strokeWidth="3" />
            </pattern>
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
          </defs>

          {/* 1. グリッド背景（通行不可・出怪口・局長マスを区別） */}
          {Array.from({ length: rows }).map((_, y) =>
            Array.from({ length: cols }).map((__, x) => {
              const key = `${x},${y}`;
              const isBlocked = blockedSet.has(key);
              const isSpawn = spawnSet.has(key);
              const isChief = chief_pos?.x === x && chief_pos?.y === y;
              const isHitTile = hitTileSet.has(key);
              const rx = PAD_X + x * CELL_SIZE;
              const ry = PAD_Y + y * CELL_SIZE;

              let fill = '#131a29';
              let stroke = '#253149';
              if (isBlocked) {
                fill = 'url(#blockedHatch)';
                stroke = '#334155';
              } else if (isSpawn) {
                fill = '#25141c';
                stroke = '#7f293c';
              } else if (isChief) {
                fill = '#211f14';
                stroke = '#8a7228';
              }

              return (
                <g key={key} onClick={onClearSelection}>
                  <rect
                    x={rx + 2}
                    y={ry + 2}
                    width={CELL_SIZE - 4}
                    height={CELL_SIZE - 4}
                    rx={6}
                    fill={fill}
                    stroke={stroke}
                    strokeWidth={1.2}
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
                    fill="#52627f"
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
                      出怪口
                    </text>
                  )}
                  {isBlocked && (
                    <text
                      x={rx + CELL_SIZE / 2}
                      y={ry + CELL_SIZE / 2 + 4}
                      textAnchor="middle"
                      fontSize="11"
                      fontWeight="700"
                      fill="#64748b"
                    >
                      不可
                    </text>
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
                        局長
                      </text>
                    </g>
                  )}
                </g>
              );
            })
          )}

          {/* 2. 設置中の力場（fields）範囲オーバーレイ */}
          {snapshot.fields.map((field) => {
            const isHighlighted =
              hoveredSourceUnitId === field.sourceUnitId || selectedAllyId === field.sourceUnitId;
            return (
              <g key={field.instanceId} style={{ pointerEvents: 'none' }}>
                {field.tiles.map((t) => (
                  <rect
                    key={`${field.instanceId}-${t.x}-${t.y}`}
                    x={PAD_X + t.x * CELL_SIZE + 4}
                    y={PAD_Y + t.y * CELL_SIZE + 4}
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
                <text
                  x={PAD_X + field.centerPos.x * CELL_SIZE + CELL_SIZE / 2}
                  y={PAD_Y + field.centerPos.y * CELL_SIZE + CELL_SIZE - 8}
                  textAnchor="middle"
                  fontSize="9.5"
                  fontWeight="700"
                  fill="#e9d5ff"
                >
                  {field.label}
                  {field.remainingF !== null ? ` ${(field.remainingF / sim.fps).toFixed(1)}s` : ''}
                </text>
              </g>
            );
          })}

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

          {/* 4. 敵インスタンス（フットプリント全体・未出現非表示・未索敵半透明・コア＆累積DMG＆マークバッジ） */}
          {Object.values(snapshot.enemies).map((enemy) => {
            if (!enemy.appeared) {
              return null;
            }
            const { w, h } = parseSize(enemy.size);
            const ex = PAD_X + enemy.pos.x * CELL_SIZE + 5;
            const ey = PAD_Y + enemy.pos.y * CELL_SIZE + 5;
            const ew = w * CELL_SIZE - 10;
            const eh = h * CELL_SIZE - 10;
            const isSelected = selectedEnemyId === enemy.instanceId;
            const isHovered = hoveredSourceUnitId === enemy.instanceId;
            const markList = Object.values(enemy.marks);
            const enemyDmg = damageSummary.byEnemy[enemy.instanceId];
            const cumMult = enemyDmg?.totalEffectiveMultiplier ?? 0;
            const cumHits = enemyDmg?.hitCount ?? 0;
            const hasHitNow = (enemyDmg?.hitsAtCurrentFrame.length ?? 0) > 0;
            const isLargeBox = eh > 80;

            const nameFontSize = Math.max(
              8.5,
              Math.min(isLargeBox ? 12.5 : 10.5, ((ew - 8) / Math.max(1, enemy.name.length)) * 1.05)
            );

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

            const cumBadgeText =
              cumHits > 0
                ? isLargeBox
                  ? `累積 ${cumMult.toFixed(2)}x (${cumHits} Hit)`
                  : `累積 ${cumMult.toFixed(1)}x (${cumHits})`
                : '累積 0.00x';

            const cumBadgeY = isLargeBox
              ? ey + (enemy.hasCore ? 51 : 30)
              : ey + eh - 19;

            return (
              <g
                key={enemy.instanceId}
                opacity={enemy.targetable ? 1 : 0.48}
                style={{ cursor: 'pointer' }}
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectEnemy(enemy.instanceId);
                }}
                onMouseEnter={() => onHoverSource(enemy.instanceId)}
                onMouseLeave={() => onHoverSource(null)}
              >
                <title>
                  {enemy.name} — 累積 {cumMult.toFixed(2)}x ({cumHits} Hit)
                </title>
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
                {(isSelected || isHovered) && (
                  <rect
                    x={ex - 3}
                    y={ey - 3}
                    width={ew + 6}
                    height={eh + 6}
                    rx={10}
                    fill="none"
                    stroke={isSelected ? '#38bdf8' : '#fde047'}
                    strokeWidth={2.2}
                    strokeOpacity={0.88}
                  />
                )}
                <rect
                  x={ex}
                  y={ey}
                  width={ew}
                  height={eh}
                  rx={8}
                  fill={
                    hasHitNow
                      ? enemy.coreState === 'broken'
                        ? '#2b243b'
                        : '#431826'
                      : enemy.coreState === 'broken'
                        ? '#12293e'
                        : '#2a141f'
                  }
                  stroke={borderColor}
                  strokeWidth={hasHitNow ? 2.6 : 2}
                />

                {/* 敵名（動的フォントサイズで文字切れ防止） */}
                <text
                  x={ex + ew / 2}
                  y={ey + (isLargeBox ? 19 : 15.5)}
                  textAnchor="middle"
                  fontSize={nameFontSize}
                  fontWeight="700"
                  fill="#ffe4e6"
                >
                  {enemy.name}
                </text>

                {/* 未索敵バッジ */}
                {!enemy.targetable && (
                  <g>
                    <rect
                      x={ex + ew / 2 - 22}
                      y={isLargeBox ? ey + eh - 42 : ey + 21}
                      width={44}
                      height={15}
                      rx={4}
                      fill="#0f172a"
                      stroke="#94a3b8"
                      strokeWidth={1}
                    />
                    <text
                      x={ex + ew / 2}
                      y={isLargeBox ? ey + eh - 31.5 : ey + 31.5}
                      textAnchor="middle"
                      fontSize="9"
                      fontWeight="700"
                      fill="#cbd5e1"
                    >
                      未索敵
                    </text>
                  </g>
                )}

                {/* コア状態バッジ */}
                {enemy.hasCore && (
                  <g>
                    <rect
                      x={ex + 6}
                      y={ey + (isLargeBox ? 27 : 22)}
                      width={ew - 12}
                      height={19}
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
                      x={ex + ew / 2}
                      y={ey + (isLargeBox ? 40 : 34.5)}
                      textAnchor="middle"
                      fontSize="10"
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
                        ? `BREAK 残${(enemy.breakRemainingF / sim.fps).toFixed(1)}s`
                        : enemy.coreState === 'exposed'
                          ? `露出 ◆${enemy.currentCores}`
                          : 'コア未露出'}
                    </text>
                  </g>
                )}

                {/* 累積ダメージバッジ（常時表示・0 Hit時は控えめ表示） */}
                <g>
                  <rect
                    x={ex + (isLargeBox ? 6 : 3)}
                    y={cumBadgeY}
                    width={ew - (isLargeBox ? 12 : 6)}
                    height={isLargeBox ? 21 : 16}
                    rx={4}
                    fill={
                      hasHitNow
                        ? 'rgba(249, 115, 22, 0.36)'
                        : cumHits > 0
                          ? 'rgba(249, 115, 22, 0.2)'
                          : 'rgba(15, 23, 42, 0.52)'
                    }
                    stroke={
                      hasHitNow
                        ? '#fb923c'
                        : cumHits > 0
                          ? 'rgba(251, 146, 60, 0.65)'
                          : 'rgba(71, 85, 105, 0.55)'
                    }
                    strokeWidth={hasHitNow ? 1.4 : 1}
                  />
                  <text
                    x={ex + ew / 2}
                    y={cumBadgeY + (isLargeBox ? 14 : 11)}
                    textAnchor="middle"
                    fontSize={isLargeBox ? '10' : '8'}
                    fontWeight="700"
                    fill={cumHits > 0 ? '#ffedd5' : '#64748b'}
                  >
                    {cumBadgeText}
                  </text>
                </g>

                {/* 付与済みマーク（スタック数付きミニバッジ） */}
                {markList.length > 0 && (
                  <g>
                    {markList.slice(0, 3).map((mk, idx) => {
                      const badgeW = Math.min(58, (ew - 12) / Math.min(markList.length, 3) - 2);
                      const bx = ex + 6 + idx * (badgeW + 3);
                      const by = isLargeBox ? ey + eh - 23 : ey + eh + 2;
                      const isFreeze = mk.tag.includes('freeze');
                      const isBurn = mk.tag.includes('burn');
                      return (
                        <g key={mk.tag}>
                          <rect
                            x={bx}
                            y={by}
                            width={badgeW}
                            height={17}
                            rx={4}
                            fill={
                              isFreeze
                                ? 'rgba(56, 189, 248, 0.28)'
                                : isBurn
                                  ? 'rgba(251, 113, 133, 0.3)'
                                  : 'rgba(192, 132, 252, 0.28)'
                            }
                            stroke={isFreeze ? '#38bdf8' : isBurn ? '#fb7185' : '#c084fc'}
                            strokeWidth={1}
                          />
                          <text
                            x={bx + badgeW / 2}
                            y={by + 11.5}
                            textAnchor="middle"
                            fontSize="9"
                            fontWeight="700"
                            fill="#f8fafc"
                          >
                            {formatMarkShort(mk.tag)}×{mk.stacks}
                          </text>
                        </g>
                      );
                    })}
                  </g>
                )}
              </g>
            );
          })}

          {/* 5. 味方コンビクト（円内特化エンブレム＋下部ピルでフルネーム見切れゼロ表示） */}
          {Object.values(snapshot.allies).map((ally) => {
            const convict = sim.dataset.convicts[ally.convictId];
            const color = getTendencyColor(convict?.tendency);
            const bg = getTendencyBg(convict?.tendency);
            const emblem = getTendencyShort(convict?.tendency);
            const { cx, cy } = tileCenter(ally.pos.x, ally.pos.y);
            const circleCy = cy - 6;
            const isSelected = selectedAllyId === ally.convictId;
            const isHovered = hoveredSourceUnitId === ally.convictId;
            const isCasting = activeCastActors.has(ally.convictId);

            const nameLen = ally.name.length;
            const nameFontSize = nameLen <= 5 ? 10 : nameLen <= 7 ? 9 : 8.2;
            const pillW = Math.max(
              52,
              Math.min(CELL_SIZE + 18, Math.ceil(nameLen * (nameFontSize + 0.8) + 12))
            );
            const pillH = 17;
            const pillY = cy + 12;

            return (
              <g
                key={ally.convictId}
                style={{ cursor: 'pointer' }}
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectAlly(ally.convictId);
                }}
                onMouseEnter={() => onHoverSource(ally.convictId)}
                onMouseLeave={() => onHoverSource(null)}
              >
                <title>{ally.name}</title>
                {(isHovered || isSelected) && (
                  <circle
                    cx={cx}
                    cy={circleCy}
                    r={23}
                    fill={isHovered ? 'rgba(253, 224, 71, 0.22)' : 'rgba(56, 189, 248, 0.18)'}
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
                    stroke="#fbbf24"
                    strokeWidth={2}
                    strokeDasharray="4 2"
                  />
                )}
                <circle cx={cx} cy={circleCy} r={17} fill={bg} stroke={color} strokeWidth={2.2} />
                <text
                  x={cx}
                  y={circleCy + 4.5}
                  textAnchor="middle"
                  fontSize="12.5"
                  fontWeight="700"
                  fill={color}
                >
                  {emblem}
                </text>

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

                {isCasting && (
                  <g>
                    <rect
                      x={cx - 18}
                      y={circleCy - 30}
                      width={36}
                      height={14}
                      rx={3}
                      fill="#fbbf24"
                    />
                    <text
                      x={cx}
                      y={circleCy - 20}
                      textAnchor="middle"
                      fontSize="8.5"
                      fontWeight="700"
                      fill="#0b0e15"
                    >
                      発動中
                    </text>
                  </g>
                )}
                {ally.inputLockRemainingF > 0 && (
                  <g>
                    <rect
                      x={cx - 23}
                      y={isCasting ? circleCy - 45 : circleCy - 30}
                      width={46}
                      height={13}
                      rx={3}
                      fill="rgba(15, 23, 42, 0.92)"
                      stroke="#fb7185"
                      strokeWidth={0.9}
                    />
                    <text
                      x={cx}
                      y={(isCasting ? circleCy - 45 : circleCy - 30) + 9.5}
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

          {/* 6. 現在フレームの発動／着弾／移動矢印 */}
          {actionArrows.map((arrow) => {
            const markerId =
              arrow.color === '#fbbf24'
                ? 'url(#arrow-core)'
                : arrow.color === '#38bdf8'
                  ? 'url(#arrow-cyan)'
                  : arrow.color === '#c084fc'
                    ? 'url(#arrow-violet)'
                    : 'url(#arrow-dmg)';
            return (
              <line
                key={arrow.key}
                x1={arrow.from.cx}
                y1={arrow.from.cy}
                x2={arrow.to.cx}
                y2={arrow.to.cy}
                stroke={arrow.color}
                strokeWidth={2.4}
                strokeDasharray={arrow.dashed ? '5 3' : undefined}
                markerEnd={markerId}
                style={{ pointerEvents: 'none' }}
              />
            );
          })}

          {/* 7. 最前面: 当フレーム発生ダメージのポップアップバッジ（他要素に隠れない最上位レイヤー） */}
          {Object.values(snapshot.enemies).map((enemy) => {
            if (!enemy.appeared) return null;
            const enemyDmg = damageSummary.byEnemy[enemy.instanceId];
            const hitsNow = enemyDmg?.hitsAtCurrentFrame ?? [];
            if (hitsNow.length === 0) return null;

            const { w } = parseSize(enemy.size);
            const ex = PAD_X + enemy.pos.x * CELL_SIZE + 5;
            const ey = PAD_Y + enemy.pos.y * CELL_SIZE + 5;
            const ew = w * CELL_SIZE - 10;
            const frameSum = hitsNow.reduce((acc, h) => acc + h.effectiveMultiplier, 0);
            const popupText =
              hitsNow.length > 1
                ? `DMG +${frameSum.toFixed(2)}x (${hitsNow.length}Hit)`
                : `DMG +${frameSum.toFixed(2)}x`;
            const popupW = Math.max(88, Math.ceil(popupText.length * 6.8 + 16));
            const popupH = 20;
            const popupX = Math.min(svgW - popupW - 4, Math.max(4, ex + ew - popupW + 8));
            const popupY = Math.max(4, ey - 22);

            return (
              <g key={`dmg-popup-${enemy.instanceId}`} style={{ pointerEvents: 'none' }}>
                <rect
                  x={popupX}
                  y={popupY}
                  width={popupW}
                  height={popupH}
                  rx={6}
                  fill="#be123c"
                  stroke="#fde047"
                  strokeWidth={1.6}
                />
                <text
                  x={popupX + popupW / 2}
                  y={popupY + 13.5}
                  textAnchor="middle"
                  fontSize="10.5"
                  fontWeight="700"
                  fill="#fff7ed"
                >
                  {popupText}
                </text>
              </g>
            );
          })}
        </svg>
      </div>

      <div className="board-footer">
        <div className="header-group">
          <span className="legend-item">
            <span className="legend-dot" style={{ background: '#fb923c' }} />
            コア露出 / 累積DMG
          </span>
          <span className="legend-item">
            <span className="legend-dot" style={{ background: '#38bdf8' }} />
            ブレイク中
          </span>
          <span className="legend-item">
            <span className="legend-dot" style={{ background: '#c084fc' }} />
            力場範囲
          </span>
          <span className="legend-item">
            <span className="legend-dot" style={{ background: '#fb7185' }} />
            DMG着弾フラッシュ
          </span>
        </div>
        <span>敵タップ→計算式＆累積詳細 / カードホバー→発生源発光</span>
      </div>
    </section>
  );
}
