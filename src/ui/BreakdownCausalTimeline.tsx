// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { useMemo, useState } from 'react';
import type {
  BreakdownCausalTimeline as BreakdownCausalTimelineModel,
  CausalContributedEntry,
  CausalDependencyNode,
  CausalNearMissNode,
  DynamicDependencyKind,
  SimulationTimeline,
} from '../engine/index.ts';
import { useTooltip } from './TooltipLayer.tsx';
import type {
  CausalNodeHoverFocus,
  CommandCausalIndex,
  FormulaHoverFocus,
  TimeDisplayMode,
  TooltipAccent,
  TooltipContent,
  UiScale,
} from './types.ts';
import {
  computeCausalMiniTimelineLayout,
  formatCompactCausalTime,
  formatMultiplier,
  formatPctSigned,
  getTendencyColor,
  makeCompactActionName,
  makeCompactCausalEntryLabel,
  resolveActionLabel,
  resolveActorName,
} from './view_helpers.ts';

export interface BreakdownCausalTimelineProps {
  sim: SimulationTimeline;
  causalTimeline: BreakdownCausalTimelineModel;
  causalIndex: CommandCausalIndex;
  timeDisplayMode: TimeDisplayMode;
  uiScale: UiScale;
  hoveredSourceUnitId: string | null;
  hoveredCommandId: string | null;
  hoveredFormulaFocus: FormulaHoverFocus | null;
  onSeek: (absF: number, subF: number) => void;
  onHoverSource: (unitId: string | null) => void;
  onHoverCommand: (commandId: string | null) => void;
  onHoverCausalFocus: (focus: CausalNodeHoverFocus | null) => void;
}

const KIND_STYLES: Record<
  DynamicDependencyKind,
  { color: string; stroke: string; fill: string; accent: TooltipAccent; tag: string }
> = {
  mark: {
    color: '#38bdf8',
    stroke: '#7dd3fc',
    fill: 'rgba(14, 165, 233, 0.28)',
    accent: 'cyan',
    tag: 'マーク',
  },
  core_break: {
    color: '#fb7185',
    stroke: '#fda4af',
    fill: 'rgba(244, 63, 94, 0.28)',
    accent: 'dmg',
    tag: 'ブレイク',
  },
  field: {
    color: '#c084fc',
    stroke: '#d8b4fe',
    fill: 'rgba(168, 85, 247, 0.28)',
    accent: 'violet',
    tag: '力場',
  },
  buff: {
    color: '#34d399',
    stroke: '#6ee7b7',
    fill: 'rgba(16, 185, 129, 0.28)',
    accent: 'emerald',
    tag: 'バフ',
  },
  last_ult: {
    color: '#fbbf24',
    stroke: '#fde68a',
    fill: 'rgba(245, 158, 11, 0.28)',
    accent: 'amber',
    tag: '直前必殺',
  },
};

function matchesFormulaFocus(
  entries: readonly CausalContributedEntry[],
  focus: FormulaHoverFocus | null
): boolean {
  if (!focus) return false;
  return entries.some((e) => {
    if (focus.bucketId && e.bucketId !== focus.bucketId) return false;
    if (focus.entryLabel && e.entryLabel !== focus.entryLabel) return false;
    if (focus.sourceUnitId && e.sourceUnitId !== focus.sourceUnitId) return false;
    return true;
  });
}

function summarizeContributionsBadge(
  kind: DynamicDependencyKind,
  entries: readonly CausalContributedEntry[]
): string {
  if (kind === 'core_break' && entries.length <= 1) {
    return 'ブレイク ×1.50';
  }
  const labels = entries.map((e) => makeCompactCausalEntryLabel(e.entryLabel));
  const unique = Array.from(new Set(labels));
  if (unique.length <= 2) {
    return unique.join(' + ');
  }
  const joined3 = unique.slice(0, 3).join(' + ');
  if (joined3.length <= 20 && unique.length === 3) {
    return joined3;
  }
  return `${unique.slice(0, 2).join(' + ')} +${unique.length - 2}`;
}

function renderDiamondPoints(cx: number, cy: number, r: number): string {
  return `${cx},${cy - r} ${cx + r},${cy} ${cx},${cy + r} ${cx - r},${cy}`;
}

function renderStarPoints(cx: number, cy: number, outerR: number, innerR: number): string {
  const pts: string[] = [];
  for (let i = 0; i < 10; i += 1) {
    const angle = (-Math.PI / 2) + (i * Math.PI) / 5;
    const r = i % 2 === 0 ? outerR : innerR;
    pts.push(`${(cx + Math.cos(angle) * r).toFixed(2)},${(cy + Math.sin(angle) * r).toFixed(2)}`);
  }
  return pts.join(' ');
}

function buildConvergingArcPath(x1: number, y1: number, x2: number, y2: number): string {
  const dx = x2 - x1;
  // 状態成立ノード（◆）から主攻撃着弾ノード（★）へ向かう滑らかな合流ベジェ曲線
  const cx1 = x1 + Math.max(18, dx * 0.52);
  const cy1 = y1;
  const cx2 = x2 - Math.max(8, dx * 0.12);
  const cy2 = y2 + Math.min(22, (y1 - y2) * 0.36);
  return `M ${x1.toFixed(2)} ${y1.toFixed(2)} C ${cx1.toFixed(2)} ${cy1.toFixed(2)}, ${cx2.toFixed(2)} ${cy2.toFixed(2)}, ${x2.toFixed(2)} ${(y2 + 6).toFixed(2)}`;
}

// [計算式] タブ内の独立フォーカス枠：選択中（または試算中）の1撃に対する依存因果ミニタイムライン
export function BreakdownCausalTimeline({
  sim,
  causalTimeline,
  causalIndex,
  timeDisplayMode,
  uiScale,
  hoveredSourceUnitId,
  hoveredCommandId,
  hoveredFormulaFocus,
  onSeek,
  onHoverSource,
  onHoverCommand,
  onHoverCausalFocus,
}: BreakdownCausalTimelineProps) {
  const [isOpen, setIsOpen] = useState<boolean>(true);
  const [localHoverNodeId, setLocalHoverNodeId] = useState<string | null>(null);
  const tooltip = useTooltip();

  const {
    windowStartF,
    windowEndF,
    primaryAttack,
    activeDependencies,
    nearMissDependencies,
    alwaysOnEntries,
    neverTriggeredEntries,
  } = causalTimeline;

  const hasSameFrameNearMiss = nearMissDependencies.some(
    (nm) => nm.timing === 'same_frame_after_hit'
  );

  const layout = useMemo(
    () =>
      computeCausalMiniTimelineLayout({
        windowStartF,
        windowEndF,
        hitAbsF: primaryAttack.hitAbsF,
        activeCount: activeDependencies.length,
        nearMissCount: nearMissDependencies.length,
        hasSameFrameNearMiss,
        svgWidth: 640,
        uiScale,
      }),
    [
      windowStartF,
      windowEndF,
      primaryAttack.hitAbsF,
      activeDependencies.length,
      nearMissDependencies.length,
      hasSameFrameNearMiss,
      uiScale,
    ]
  );

  const fmtTime = (absF: number, subF = 0): string =>
    formatCompactCausalTime(absF, subF, sim.timeLimitF, sim.fps, timeDisplayMode);

  const fmtClockPair = (absF: number, subF = 0): string =>
    `${formatCompactCausalTime(
      absF,
      subF,
      sim.timeLimitF,
      sim.fps,
      timeDisplayMode === 'frame' ? 'remaining' : timeDisplayMode
    )} (${absF}F${subF > 0 ? `.${subF}` : ''})`;

  const primaryCasterName = resolveActorName(sim.dataset, primaryAttack.casterId);
  const primaryActionName = resolveActionLabel(
    sim.dataset,
    primaryAttack.casterId,
    primaryAttack.actionId
  );
  const primaryCausal = primaryAttack.commandId
    ? causalIndex.byCommandId.get(primaryAttack.commandId)
    : undefined;
  const primaryInstanceTag = primaryCausal?.instanceLabel ? ` ${primaryCausal.instanceLabel}` : '';
  const primaryCasterColor =
    primaryAttack.casterId === 'chief'
      ? '#eab308'
      : getTendencyColor(sim.dataset.convicts[primaryAttack.casterId]?.tendency);

  const hasFormulaFocus = hoveredFormulaFocus !== null;

  const clearHover = () => {
    setLocalHoverNodeId(null);
    onHoverSource(null);
    onHoverCommand(null);
    onHoverCausalFocus(null);
  };

  const enterDependencyHover = (node: CausalDependencyNode | CausalNearMissNode) => {
    setLocalHoverNodeId(node.id);
    onHoverSource(node.sourceUnitId);
    onHoverCommand(node.commandId ?? null);
    onHoverCausalFocus({
      nodeId: node.id,
      bucketIds: node.bucketIds,
      entryLabels: node.entryLabels,
    });
  };

  const buildDepTooltip = (dep: CausalDependencyNode, focusCast: boolean): TooltipContent => {
    const actorName = resolveActorName(sim.dataset, dep.sourceUnitId);
    const actName = dep.actionId
      ? resolveActionLabel(sim.dataset, dep.sourceUnitId, dep.actionId)
      : dep.label;
    const lines: string[] = [];
    if (dep.castAbsF !== undefined) {
      lines.push(
        `発動元: ${actorName}「${actName}」 ${fmtClockPair(dep.castAbsF, dep.castSubF ?? 0)}${
          dep.delayF > 0 ? ` (成立まで +${dep.delayF}F)` : ''
        }`
      );
    }
    lines.push(
      `状態成立: ${fmtClockPair(dep.effectAbsF, dep.effectSubF)} / pri ${dep.effectPriority}${
        dep.leadBeforeHitF > 0 ? `（着弾の ${dep.leadBeforeHitF}F 前）` : '（同F成立）'
      }`
    );
    lines.push(`寄与エントリ (${dep.contributedEntries.length}件):`);
    for (const c of dep.contributedEntries) {
      const gainStr =
        c.effectiveGainPct !== undefined ? ` / 実質+${c.effectiveGainPct.toFixed(1)}%` : '';
      lines.push(`• [${c.bucketLabel}] ${c.entryLabel} (${formatPctSigned(c.rawValue)}${gainStr})`);
    }
    lines.push(
      focusCast && dep.castAbsF !== undefined
        ? 'クリックで発動フレームへジャンプ'
        : 'クリックで状態成立フレームへジャンプ'
    );
    return {
      title: `${dep.label} — ${actorName}`,
      lines,
      badge: KIND_STYLES[dep.kind].tag,
      accent: KIND_STYLES[dep.kind].accent,
    };
  };

  const buildNearMissTooltip = (nm: CausalNearMissNode, focusCast: boolean): TooltipContent => {
    const actorName = resolveActorName(sim.dataset, nm.sourceUnitId);
    const actName = nm.actionId
      ? resolveActionLabel(sim.dataset, nm.sourceUnitId, nm.actionId)
      : nm.label;
    const lines: string[] = [];
    if (nm.detail) {
      lines.push(nm.detail);
    }
    if (nm.castAbsF !== undefined) {
      lines.push(`発動元: ${actorName}「${actName}」 ${fmtClockPair(nm.castAbsF, nm.castSubF ?? 0)}`);
    }
    lines.push(`発生予定: ${fmtClockPair(nm.effectAbsF, nm.effectSubF)} / pri ${nm.effectPriority}`);
    lines.push(`未達となった乗区エントリ (${nm.contributedEntries.length}件):`);
    for (const c of nm.contributedEntries) {
      lines.push(`• [${c.bucketLabel}] ${c.entryLabel} (${formatPctSigned(c.rawValue)})`);
    }
    lines.push(
      focusCast && nm.castAbsF !== undefined
        ? 'クリックで発動フレームへジャンプ'
        : 'クリックで発生フレームへジャンプ'
    );
    return {
      title: `ニアミス未達: ${nm.label}`,
      lines,
      badge: nm.timing === 'same_frame_after_hit' ? `同F pri${nm.effectPriority}` : `+${nm.deltaF}F`,
      accent: 'amber',
    };
  };

  const primaryCastX = layout.frameToX(primaryAttack.castAbsF);
  const primaryHitX = layout.hitX;
  const primaryHasDelay = !primaryAttack.isSimulated && primaryAttack.delayF > 0;
  const primaryIsHovered =
    (hoveredCommandId !== null && hoveredCommandId === primaryAttack.commandId) ||
    localHoverNodeId === '__primary__';

  const primaryTooltip: TooltipContent = {
    title: `${primaryCasterName}「${primaryActionName}${primaryInstanceTag}」${
      primaryAttack.seq !== undefined && primaryCausal && primaryCausal.hits.length > 1
        ? ` seq${primaryAttack.seq}`
        : ''
    }`,
    lines: [
      primaryAttack.isSimulated
        ? `手動／待機試算: ${fmtClockPair(primaryAttack.hitAbsF, primaryAttack.hitSubF)}`
        : `発動: ${fmtClockPair(primaryAttack.castAbsF, primaryAttack.castSubF)} → 着弾: ${fmtClockPair(
            primaryAttack.hitAbsF,
            primaryAttack.hitSubF
          )} (+${primaryAttack.delayF}F)`,
      `実効倍率: ${formatMultiplier(primaryAttack.totalEffectiveMultiplier)}（基礎 ${formatMultiplier(
        primaryAttack.baseMultiplier
      )}）`,
      `評価優先度上限: ${
        primaryAttack.evalMaxPriority < Number.MAX_SAFE_INTEGER
          ? `pri ≤ ${primaryAttack.evalMaxPriority}`
          : 'F終了時 (全pri)'
      }`,
      'クリックで該当フレームへジャンプ',
    ],
    badge: primaryAttack.isSimulated ? '試算' : '着弾',
    accent: 'dmg',
  };

  return (
    <section className="causal-mini-card" aria-label="この着弾の成立タイムライン">
      <div className="causal-mini-header">
        <button
          type="button"
          className="causal-mini-toggle"
          aria-expanded={isOpen}
          onClick={() => setIsOpen((prev) => !prev)}
        >
          <span className="causal-mini-chevron">{isOpen ? '▾' : '▸'}</span>
          <strong className="causal-mini-title">
            {primaryAttack.isSimulated
              ? 'この試算の成立タイムライン'
              : 'この着弾の成立タイムライン'}
          </strong>
        </button>

        <div className="causal-mini-meta">
          <span className="causal-mini-window">
            {fmtTime(windowStartF)} 〜 {fmtTime(windowEndF)}
            <span className="causal-mini-window-f">
              {' '}
              ({windowStartF}F〜{windowEndF}F)
            </span>
          </span>
          {activeDependencies.length > 0 && (
            <span className="badge badge-info">依存 {activeDependencies.length}</span>
          )}
          {nearMissDependencies.length > 0 && (
            <span className="badge badge-warning">ニアミス {nearMissDependencies.length}</span>
          )}
        </div>
      </div>

      {isOpen && (
        <div className="causal-mini-body">
          <div className="causal-mini-svg-wrap">
            <svg
              className="causal-mini-svg"
              viewBox={`0 0 ${layout.svgWidth} ${layout.svgHeight}`}
              role="img"
              aria-label="選択ヒットの依存因果ミニタイムライン図"
            >
              <defs>
                <marker
                  id="causal-arrow-primary"
                  viewBox="0 0 10 10"
                  refX="8"
                  refY="5"
                  markerWidth="6"
                  markerHeight="6"
                  orient="auto-start-reverse"
                >
                  <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="#fb7185" />
                </marker>
                <marker
                  id="causal-arrow-dep"
                  viewBox="0 0 10 10"
                  refX="7"
                  refY="5"
                  markerWidth="5"
                  markerHeight="5"
                  orient="auto-start-reverse"
                >
                  <path d="M 0 2 L 8 5 L 0 8 z" fill="context-stroke" />
                </marker>
              </defs>

              {/* プロット背景帯 */}
              <rect
                x={layout.plotStartX - 6}
                y={layout.rulerY}
                width={layout.plotWidth + 12}
                height={layout.svgHeight - layout.rulerY - 6}
                rx={6}
                fill="rgba(8, 12, 21, 0.72)"
                stroke="rgba(51, 65, 85, 0.5)"
                strokeWidth={1}
              />

              {/* 上部時間軸ルーラーと縦ガイド線 */}
              <line
                x1={layout.plotStartX - 6}
                y1={layout.rulerY}
                x2={layout.plotEndX + 6}
                y2={layout.rulerY}
                stroke="rgba(100, 116, 139, 0.45)"
                strokeWidth={1}
              />
              {layout.ticks.map((tickF) => {
                const tx = layout.frameToX(tickF);
                const tooCloseToHit = Math.abs(tx - primaryHitX) < 32;
                return (
                  <g key={`tick-${tickF}`}>
                    <line
                      x1={tx}
                      y1={layout.rulerY}
                      x2={tx}
                      y2={layout.svgHeight - 8}
                      stroke="rgba(71, 85, 105, 0.28)"
                      strokeWidth={1}
                      strokeDasharray="2 3"
                    />
                    <line
                      x1={tx}
                      y1={layout.rulerY - 4}
                      x2={tx}
                      y2={layout.rulerY}
                      stroke="rgba(148, 163, 184, 0.55)"
                      strokeWidth={1}
                    />
                    {!tooCloseToHit && (
                      <text
                        x={tx}
                        y={layout.rulerY - 8}
                        textAnchor="middle"
                        className="causal-svg-tick"
                      >
                        {fmtTime(tickF)}
                      </text>
                    )}
                  </g>
                );
              })}

              {/* 主攻撃の着弾基準線（★着弾） */}
              <g className="causal-hit-ref-line">
                <line
                  x1={primaryHitX}
                  y1={layout.rulerY}
                  x2={primaryHitX}
                  y2={layout.svgHeight - 6}
                  stroke="#fb7185"
                  strokeWidth={1.8}
                  strokeDasharray="4 3"
                  opacity={0.85}
                />
                <rect
                  x={primaryHitX - 38}
                  y={3}
                  width={76}
                  height={18}
                  rx={9}
                  fill="rgba(225, 29, 72, 0.9)"
                  stroke="#fda4af"
                  strokeWidth={1}
                />
                <text
                  x={primaryHitX}
                  y={15.5}
                  textAnchor="middle"
                  className="causal-svg-hit-flag"
                >
                  {primaryAttack.isSimulated
                    ? `★試算 ${primaryAttack.hitAbsF}F`
                    : `★着弾 ${primaryAttack.hitAbsF}F`}
                </text>
              </g>

              {/* 各動的依存からの合流アーク（ノード背面に描画して視認性を保つ） */}
              {activeDependencies.map((dep, idx) => {
                const laneY = layout.activeLaneYs[idx] ?? layout.primaryLaneY + (idx + 1) * layout.laneHeight;
                const effX = layout.frameToX(dep.effectAbsF);
                const st = KIND_STYLES[dep.kind];
                const isFocused =
                  localHoverNodeId === dep.id ||
                  matchesFormulaFocus(dep.contributedEntries, hoveredFormulaFocus) ||
                  (hoveredCommandId !== null && hoveredCommandId === dep.commandId);
                const isDimmed =
                  (hasFormulaFocus && !matchesFormulaFocus(dep.contributedEntries, hoveredFormulaFocus)) ||
                  (localHoverNodeId !== null && localHoverNodeId !== dep.id);
                const arcPath = buildConvergingArcPath(effX, laneY, primaryHitX, layout.primaryLaneY);

                return (
                  <g
                    key={`arc-${dep.id}`}
                    className={`causal-svg-arc-group${isFocused ? ' is-focused' : ''}${
                      isDimmed ? ' is-dimmed' : ''
                    }`}
                    onMouseEnter={() => enterDependencyHover(dep)}
                    onMouseLeave={clearHover}
                    onClick={() => onSeek(dep.effectAbsF, dep.effectSubF)}
                    {...tooltip.bind(buildDepTooltip(dep, false), { includeFocus: false })}
                  >
                    {/* ホバーしやすさのための不可視ヒットパス */}
                    <path d={arcPath} fill="none" stroke="transparent" strokeWidth={12} />
                    <path
                      d={arcPath}
                      fill="none"
                      stroke={isFocused ? '#fde047' : st.color}
                      strokeWidth={isFocused ? 3.2 : 2.1}
                      strokeLinecap="round"
                      opacity={isDimmed ? 0.2 : isFocused ? 1 : 0.82}
                      style={
                        isFocused
                          ? { filter: 'drop-shadow(0 0 5px rgba(253, 224, 71, 0.8))' }
                          : undefined
                      }
                    />
                  </g>
                );
              })}

              {/* レーン 1: 主攻撃（発動 ──(+NF)──▶ ★着弾） */}
              <g className={`causal-svg-lane${primaryIsHovered ? ' is-focused' : ''}`}>
                {/* 左列ラベル */}
                <circle cx={10} cy={layout.primaryLaneY - 5} r={4.5} fill={primaryCasterColor} />
                <text x={20} y={layout.primaryLaneY - 1} className="causal-svg-lane-actor">
                  {primaryCasterName}
                </text>
                <text x={20} y={layout.primaryLaneY + 13} className="causal-svg-lane-sub">
                  {makeCompactActionName(primaryActionName)}
                  {primaryInstanceTag}
                </text>

                {/* 発動→着弾の矢印線（遅延がある場合） */}
                {primaryHasDelay && (
                  <>
                    <line
                      x1={primaryCastX + 6}
                      y1={layout.primaryLaneY}
                      x2={primaryHitX - 10}
                      y2={layout.primaryLaneY}
                      stroke={primaryIsHovered ? '#fde047' : '#fb7185'}
                      strokeWidth={primaryIsHovered ? 3.2 : 2.5}
                      markerEnd="url(#causal-arrow-primary)"
                    />
                    {primaryHitX - primaryCastX >= 36 && (
                      <g>
                        <rect
                          x={(primaryCastX + primaryHitX) / 2 - 20}
                          y={layout.primaryLaneY - 19}
                          width={40}
                          height={15}
                          rx={7}
                          fill="rgba(15, 23, 42, 0.92)"
                          stroke="rgba(251, 113, 133, 0.65)"
                          strokeWidth={1}
                        />
                        <text
                          x={(primaryCastX + primaryHitX) / 2}
                          y={layout.primaryLaneY - 8.5}
                          textAnchor="middle"
                          className="causal-svg-delay-pill"
                        >
                          +{primaryAttack.delayF}F
                        </text>
                      </g>
                    )}

                    {/* 主攻撃 発動ノード ● */}
                    <g
                      className="causal-svg-clickable"
                      onMouseEnter={() => {
                        setLocalHoverNodeId('__primary__');
                        onHoverSource(primaryAttack.casterId);
                        onHoverCommand(primaryAttack.commandId ?? null);
                      }}
                      onMouseLeave={clearHover}
                      onClick={() => onSeek(primaryAttack.castAbsF, primaryAttack.castSubF)}
                      {...tooltip.bind(
                        {
                          title: `主攻撃 発動 — ${primaryCasterName}「${primaryActionName}${primaryInstanceTag}」`,
                          lines: [
                            `発動時刻: ${fmtClockPair(primaryAttack.castAbsF, primaryAttack.castSubF)}`,
                            `着弾時刻: ${fmtClockPair(primaryAttack.hitAbsF, primaryAttack.hitSubF)} (+${primaryAttack.delayF}F)`,
                            'クリックで発動フレームへジャンプ',
                          ],
                          badge: '発動',
                          accent: 'cyan',
                        },
                        { includeFocus: false }
                      )}
                    >
                      <circle
                        cx={primaryCastX}
                        cy={layout.primaryLaneY}
                        r={6.5}
                        fill="#0f172a"
                        stroke={primaryIsHovered ? '#fde047' : '#38bdf8'}
                        strokeWidth={2.4}
                      />
                      <text
                        x={primaryCastX}
                        y={layout.primaryLaneY + 17}
                        textAnchor="middle"
                        className="causal-svg-node-f"
                      >
                        発 {primaryAttack.castAbsF}F
                      </text>
                    </g>
                  </>
                )}

                {/* 主攻撃 着弾／試算ノード ★ */}
                <g
                  className="causal-svg-clickable"
                  onMouseEnter={() => {
                    setLocalHoverNodeId('__primary__');
                    onHoverSource(primaryAttack.casterId);
                    onHoverCommand(primaryAttack.commandId ?? null);
                  }}
                  onMouseLeave={clearHover}
                  onClick={() => onSeek(primaryAttack.hitAbsF, primaryAttack.hitSubF)}
                  {...tooltip.bind(primaryTooltip, { includeFocus: false })}
                >
                  <polygon
                    points={renderStarPoints(primaryHitX, layout.primaryLaneY, 9.5, 4.4)}
                    fill={primaryAttack.isSimulated ? '#38bdf8' : '#fb7185'}
                    stroke="#fff1f2"
                    strokeWidth={1.3}
                  />
                </g>

                {/* 右列サマリ：実効倍率バッジ */}
                <g
                  className="causal-svg-clickable"
                  onClick={() => onSeek(primaryAttack.hitAbsF, primaryAttack.hitSubF)}
                  {...tooltip.bind(primaryTooltip, { includeFocus: false })}
                >
                  <rect
                    x={layout.rightBadgeX}
                    y={layout.primaryLaneY - 12}
                    width={layout.rightBadgeWidth}
                    height={24}
                    rx={5}
                    fill={
                      primaryAttack.isSimulated
                        ? 'rgba(14, 165, 233, 0.22)'
                        : 'rgba(225, 29, 72, 0.28)'
                    }
                    stroke={primaryAttack.isSimulated ? '#38bdf8' : '#fb7185'}
                    strokeWidth={1.2}
                  />
                  <text
                    x={layout.rightBadgeX + layout.rightBadgeWidth / 2}
                    y={layout.primaryLaneY + 4}
                    textAnchor="middle"
                    className="causal-svg-primary-mult"
                  >
                    {primaryAttack.isSimulated ? '試算 ' : '着弾 '}
                    {formatMultiplier(primaryAttack.totalEffectiveMultiplier)}
                  </text>
                </g>
              </g>

              {/* レーン 2 以降: 関与する動的依存ノード（状態成立単位でグルーピング済み） */}
              {activeDependencies.map((dep, idx) => {
                const laneY = layout.activeLaneYs[idx] ?? layout.primaryLaneY + (idx + 1) * layout.laneHeight;
                const effX = layout.frameToX(dep.effectAbsF);
                const castX = dep.castAbsF !== undefined ? layout.frameToX(dep.castAbsF) : null;
                const hasCastSpan = castX !== null && dep.delayF > 0 && effX - castX >= 6;
                const st = KIND_STYLES[dep.kind];
                const actorName = resolveActorName(sim.dataset, dep.sourceUnitId);
                const actorColor =
                  dep.sourceUnitId === 'chief'
                    ? '#eab308'
                    : getTendencyColor(sim.dataset.convicts[dep.sourceUnitId]?.tendency);

                const isFocused =
                  localHoverNodeId === dep.id ||
                  matchesFormulaFocus(dep.contributedEntries, hoveredFormulaFocus) ||
                  (hoveredCommandId !== null && hoveredCommandId === dep.commandId) ||
                  (hoveredSourceUnitId !== null &&
                    !hasFormulaFocus &&
                    hoveredCommandId === null &&
                    hoveredSourceUnitId === dep.sourceUnitId);
                const isDimmed =
                  (hasFormulaFocus && !matchesFormulaFocus(dep.contributedEntries, hoveredFormulaFocus)) ||
                  (localHoverNodeId !== null && localHoverNodeId !== dep.id);

                const badgeText = summarizeContributionsBadge(dep.kind, dep.contributedEntries);

                return (
                  <g
                    key={dep.id}
                    className={`causal-svg-lane${isFocused ? ' is-focused' : ''}${
                      isDimmed ? ' is-dimmed' : ''
                    }`}
                  >
                    {/* レーン横区切り線 */}
                    <line
                      x1={4}
                      y1={laneY - layout.laneHeight / 2}
                      x2={layout.svgWidth - 4}
                      y2={laneY - layout.laneHeight / 2}
                      stroke="rgba(51, 65, 85, 0.35)"
                      strokeWidth={1}
                    />

                    {/* 左列：発生源アクター＋成立状態名 */}
                    <circle cx={10} cy={laneY - 5} r={4.2} fill={actorColor} />
                    <text x={20} y={laneY - 1} className="causal-svg-lane-actor">
                      {actorName}
                    </text>
                    <text x={20} y={laneY + 13} className="causal-svg-lane-sub" fill={st.stroke}>
                      {dep.shortLabel}
                    </text>

                    {/* 発動 → 状態成立の実線 */}
                    {hasCastSpan && castX !== null && (
                      <>
                        <line
                          x1={castX + 5.5}
                          y1={laneY}
                          x2={effX - 8}
                          y2={laneY}
                          stroke={isFocused ? '#fde047' : st.color}
                          strokeWidth={isFocused ? 2.6 : 2}
                        />
                        {effX - castX >= 28 && (
                          <text
                            x={(castX + effX) / 2}
                            y={laneY - 7}
                            textAnchor="middle"
                            className="causal-svg-span-label"
                          >
                            +{dep.delayF}F
                          </text>
                        )}

                        {/* 依存コマンド発動ノード ● */}
                        <g
                          className="causal-svg-clickable"
                          onMouseEnter={() => enterDependencyHover(dep)}
                          onMouseLeave={clearHover}
                          onClick={() => onSeek(dep.castAbsF ?? dep.effectAbsF, dep.castSubF ?? 0)}
                          {...tooltip.bind(buildDepTooltip(dep, true), { includeFocus: false })}
                        >
                          <circle
                            cx={castX}
                            cy={laneY}
                            r={5.5}
                            fill="#0f172a"
                            stroke={isFocused ? '#fde047' : st.stroke}
                            strokeWidth={2}
                          />
                          <text
                            x={castX}
                            y={laneY + 16}
                            textAnchor="middle"
                            className="causal-svg-node-f"
                          >
                            {dep.castAbsF}F
                          </text>
                        </g>
                      </>
                    )}

                    {/* 状態成立ノード ◆ */}
                    <g
                      className="causal-svg-clickable"
                      onMouseEnter={() => enterDependencyHover(dep)}
                      onMouseLeave={clearHover}
                      onClick={() => onSeek(dep.effectAbsF, dep.effectSubF)}
                      {...tooltip.bind(buildDepTooltip(dep, false), { includeFocus: false })}
                    >
                      <polygon
                        points={renderDiamondPoints(effX, laneY, isFocused ? 8.2 : 7)}
                        fill={isFocused ? '#fde047' : st.color}
                        stroke="#0b0e15"
                        strokeWidth={1.4}
                      />
                      <text
                        x={effX}
                        y={laneY + 17}
                        textAnchor="middle"
                        className="causal-svg-node-f is-strong"
                      >
                        {dep.effectAbsF}F
                      </text>
                    </g>

                    {/* 右列：寄与乗区サマリバッジ */}
                    <g
                      className="causal-svg-clickable"
                      onMouseEnter={() => enterDependencyHover(dep)}
                      onMouseLeave={clearHover}
                      onClick={() => onSeek(dep.effectAbsF, dep.effectSubF)}
                      {...tooltip.bind(buildDepTooltip(dep, false), { includeFocus: false })}
                    >
                      <rect
                        x={layout.rightBadgeX}
                        y={laneY - 11}
                        width={layout.rightBadgeWidth}
                        height={22}
                        rx={5}
                        fill={isFocused ? 'rgba(250, 204, 21, 0.24)' : st.fill}
                        stroke={isFocused ? '#fde047' : st.stroke}
                        strokeWidth={isFocused ? 1.5 : 1}
                      />
                      <text
                        x={layout.rightBadgeX + layout.rightBadgeWidth / 2}
                        y={laneY + 3.5}
                        textAnchor="middle"
                        className="causal-svg-contrib-badge"
                      >
                        {badgeText}
                      </text>
                    </g>
                  </g>
                );
              })}

              {/* 動的依存が0件の場合の簡潔メッセージ */}
              {activeDependencies.length === 0 && nearMissDependencies.length === 0 && (
                <text
                  x={layout.plotStartX + layout.plotWidth / 2}
                  y={layout.svgHeight - 8}
                  textAnchor="middle"
                  className="causal-svg-empty-note"
                >
                  この着弾を支える動的依存コマンドはありません（常駐効果・基礎倍率のみ）
                </text>
              )}

              {/* ニアミス依存（存在時のみ） */}
              {nearMissDependencies.length > 0 && layout.nearMissDividerY !== null && (
                <g className="causal-svg-nearmiss-section">
                  <line
                    x1={4}
                    y1={layout.nearMissDividerY}
                    x2={layout.svgWidth - 4}
                    y2={layout.nearMissDividerY}
                    stroke="rgba(251, 191, 36, 0.5)"
                    strokeWidth={1}
                    strokeDasharray="4 3"
                  />
                  <text
                    x={10}
                    y={layout.nearMissDividerY + 12}
                    className="causal-svg-nearmiss-heading"
                  >
                    ◇ 惜しくも間に合わなかった依存（ニアミス）
                  </text>

                  {nearMissDependencies.map((nm, j) => {
                    const laneY =
                      layout.nearMissLaneYs[j] ??
                      layout.nearMissDividerY! + 26 + j * layout.laneHeight;
                    const isSameFrame = nm.timing === 'same_frame_after_hit';
                    const nmX = isSameFrame
                      ? layout.sameFrameNearMissX
                      : layout.frameToX(nm.effectAbsF);
                    const castX = nm.castAbsF !== undefined ? layout.frameToX(nm.castAbsF) : null;
                    const actorName = resolveActorName(sim.dataset, nm.sourceUnitId);
                    const actorColor =
                      nm.sourceUnitId === 'chief'
                        ? '#eab308'
                        : getTendencyColor(sim.dataset.convicts[nm.sourceUnitId]?.tendency);

                    const isFocused =
                      localHoverNodeId === nm.id ||
                      matchesFormulaFocus(nm.contributedEntries, hoveredFormulaFocus) ||
                      (hoveredCommandId !== null && hoveredCommandId === nm.commandId);
                    const isDimmed =
                      (hasFormulaFocus &&
                        !matchesFormulaFocus(nm.contributedEntries, hoveredFormulaFocus)) ||
                      (localHoverNodeId !== null && localHoverNodeId !== nm.id);

                    return (
                      <g
                        key={nm.id}
                        className={`causal-svg-lane is-nearmiss${isFocused ? ' is-focused' : ''}${
                          isDimmed ? ' is-dimmed' : ''
                        }`}
                      >
                        {/* 左列 */}
                        <circle
                          cx={10}
                          cy={laneY - 5}
                          r={4}
                          fill="none"
                          stroke={actorColor}
                          strokeWidth={1.6}
                          strokeDasharray="2 1"
                        />
                        <text x={20} y={laneY - 1} className="causal-svg-lane-actor is-muted">
                          {actorName}
                        </text>
                        <text x={20} y={laneY + 13} className="causal-svg-lane-sub is-amber">
                          未達: {nm.shortLabel}
                        </text>

                        {/* 発動元（存在時）からニアミス位置までの破線 */}
                        {castX !== null && nmX - castX >= 8 && (
                          <>
                            <line
                              x1={castX + 5}
                              y1={laneY}
                              x2={nmX - 7}
                              y2={laneY}
                              stroke={isFocused ? '#fde047' : 'rgba(251, 191, 36, 0.58)'}
                              strokeWidth={1.6}
                              strokeDasharray="4 3"
                            />
                            <g
                              className="causal-svg-clickable"
                              onMouseEnter={() => enterDependencyHover(nm)}
                              onMouseLeave={clearHover}
                              onClick={() => onSeek(nm.castAbsF ?? nm.effectAbsF, nm.castSubF ?? 0)}
                              {...tooltip.bind(buildNearMissTooltip(nm, true), {
                                includeFocus: false,
                              })}
                            >
                              <circle
                                cx={castX}
                                cy={laneY}
                                r={5}
                                fill="#0f172a"
                                stroke={isFocused ? '#fde047' : '#fbbf24'}
                                strokeWidth={1.6}
                                strokeDasharray="2 1.5"
                              />
                              <text
                                x={castX}
                                y={laneY + 16}
                                textAnchor="middle"
                                className="causal-svg-node-f"
                              >
                                {nm.castAbsF}F
                              </text>
                            </g>
                          </>
                        )}

                        {/* 着弾基準線からニアミス点への遅刻ギャップ表示 */}
                        <line
                          x1={primaryHitX + 2}
                          y1={laneY}
                          x2={nmX - 7}
                          y2={laneY}
                          stroke="#fbbf24"
                          strokeWidth={2}
                          strokeDasharray="2 2"
                        />

                        {/* ニアミス状態ノード ◇ */}
                        <g
                          className="causal-svg-clickable"
                          onMouseEnter={() => enterDependencyHover(nm)}
                          onMouseLeave={clearHover}
                          onClick={() => onSeek(nm.effectAbsF, nm.effectSubF)}
                          {...tooltip.bind(buildNearMissTooltip(nm, false), {
                            includeFocus: false,
                          })}
                        >
                          <polygon
                            points={renderDiamondPoints(nmX, laneY, isFocused ? 8 : 7)}
                            fill="rgba(245, 158, 11, 0.22)"
                            stroke={isFocused ? '#fde047' : '#fbbf24'}
                            strokeWidth={1.8}
                            strokeDasharray="3 1.5"
                          />
                          <text
                            x={nmX}
                            y={laneY + 17}
                            textAnchor="middle"
                            className="causal-svg-node-f is-amber"
                          >
                            {isSameFrame ? `pri${nm.effectPriority}` : `+${nm.deltaF}F`}
                          </text>
                        </g>

                        {/* 右列：ニアミス理由サマリバッジ */}
                        <g
                          className="causal-svg-clickable"
                          onMouseEnter={() => enterDependencyHover(nm)}
                          onMouseLeave={clearHover}
                          onClick={() => onSeek(nm.effectAbsF, nm.effectSubF)}
                          {...tooltip.bind(buildNearMissTooltip(nm, false), {
                            includeFocus: false,
                          })}
                        >
                          <rect
                            x={layout.rightBadgeX}
                            y={laneY - 11}
                            width={layout.rightBadgeWidth}
                            height={22}
                            rx={5}
                            fill={
                              isFocused
                                ? 'rgba(250, 204, 21, 0.26)'
                                : 'rgba(245, 158, 11, 0.14)'
                            }
                            stroke={isFocused ? '#fde047' : 'rgba(251, 191, 36, 0.72)'}
                            strokeWidth={1.1}
                            strokeDasharray="3 2"
                          />
                          <text
                            x={layout.rightBadgeX + layout.rightBadgeWidth / 2}
                            y={laneY + 3.5}
                            textAnchor="middle"
                            className="causal-svg-nearmiss-badge"
                          >
                            ◇ {nm.timingBadge}
                          </text>
                        </g>
                      </g>
                    );
                  })}
                </g>
              )}
            </svg>
          </div>

          {/* 下部コンパクト帯：常駐パッシブ ＆ 未来にも発生しない未発動チップ */}
          {(alwaysOnEntries.length > 0 || neverTriggeredEntries.length > 0) && (
            <div className="causal-chip-strip" aria-label="常駐・未発動サマリ">
              {alwaysOnEntries.map((item) => {
                const isFocused =
                  hoveredFormulaFocus !== null &&
                  (!hoveredFormulaFocus.bucketId ||
                    hoveredFormulaFocus.bucketId === item.bucketId) &&
                  (!hoveredFormulaFocus.entryLabel ||
                    hoveredFormulaFocus.entryLabel === item.entryLabel);
                const isDimmed = hasFormulaFocus && !isFocused;
                return (
                  <span
                    key={item.id}
                    className={`causal-chip is-always${isFocused ? ' is-focused' : ''}${
                      isDimmed ? ' is-dimmed' : ''
                    }`}
                    onMouseEnter={() => {
                      onHoverSource(item.sourceUnitId);
                      onHoverCausalFocus({
                        nodeId: item.id,
                        bucketIds: [item.bucketId],
                        entryLabels: [item.entryLabel],
                      });
                    }}
                    onMouseLeave={clearHover}
                    {...tooltip.bind(
                      {
                        title: `常駐効果: ${item.entryLabel}`,
                        lines: [
                          `発生源: ${resolveActorName(sim.dataset, item.sourceUnitId)}`,
                          `乗区: ${item.bucketLabel} (${formatPctSigned(item.rawValue)}${
                            item.effectiveGainPct !== undefined
                              ? ` / 実質+${item.effectiveGainPct.toFixed(1)}%`
                              : ''
                          })`,
                          ...(item.detail ? [`詳細: ${item.detail}`] : []),
                        ],
                        badge: '常駐',
                        accent: 'emerald',
                      },
                      { includeFocus: false }
                    )}
                  >
                    <span className="causal-chip-tag">常駐</span>
                    <span>
                      {makeCompactCausalEntryLabel(item.entryLabel)}{' '}
                      {formatPctSigned(item.rawValue)}
                    </span>
                  </span>
                );
              })}

              {neverTriggeredEntries.map((item) => {
                const isFocused =
                  hoveredFormulaFocus !== null &&
                  (!hoveredFormulaFocus.bucketId ||
                    hoveredFormulaFocus.bucketId === item.bucketId) &&
                  (!hoveredFormulaFocus.entryLabel ||
                    hoveredFormulaFocus.entryLabel === item.entryLabel);
                const isDimmed = hasFormulaFocus && !isFocused;
                return (
                  <span
                    key={item.id}
                    className={`causal-chip is-never${isFocused ? ' is-focused' : ''}${
                      isDimmed ? ' is-dimmed' : ''
                    }`}
                    onMouseEnter={() => {
                      onHoverSource(item.sourceUnitId);
                      onHoverCausalFocus({
                        nodeId: item.id,
                        bucketIds: [item.bucketId],
                        entryLabels: [item.entryLabel],
                      });
                    }}
                    onMouseLeave={clearHover}
                    {...tooltip.bind(
                      {
                        title: `未発動: ${item.entryLabel}`,
                        lines: [
                          `発生源: ${resolveActorName(sim.dataset, item.sourceUnitId)}`,
                          `乗区: ${item.bucketLabel} (名目 ${formatPctSigned(item.rawValue)})`,
                          ...(item.reason ? [`理由: ${item.reason}`] : []),
                          'このタイムライン上では条件を満たす後続イベントがありません',
                        ],
                        badge: '未発動',
                        accent: 'cyan',
                      },
                      { includeFocus: false }
                    )}
                  >
                    <span className="causal-chip-tag">未発動</span>
                    <span>{makeCompactCausalEntryLabel(item.entryLabel)}</span>
                  </span>
                );
              })}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
