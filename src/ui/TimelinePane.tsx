// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { LintDiagnostic, SimulationTimeline } from '../engine/index.ts';
import {
  clampFrame,
  formatShortTime,
  getRecommendedViewEndFrame,
  getTimelineMaxFrame,
} from './playback.ts';
import type { ResolutionMode, TimeDisplayMode, TimelineLane } from './types.ts';
import { layoutTimelinePins } from './view_helpers.ts';

export interface TimelinePaneProps {
  sim: SimulationTimeline;
  lanes: readonly TimelineLane[];
  diagnostics: readonly LintDiagnostic[];
  absF: number;
  subF: number;
  timeDisplayMode: TimeDisplayMode;
  resolutionMode: ResolutionMode;
  hoveredSourceUnitId: string | null;
  onSeek: (absF: number, subF: number) => void;
  onHoverSource: (unitId: string | null) => void;
  onClickLintMarker: (absF: number, subF: number) => void;
  onClickDamagePin: (absF: number, subF: number, targetEnemyId?: string) => void;
}

const LANE_HEADER_W = 152;
const MIN_PX_PER_FRAME = 0.45;
const MAX_PX_PER_FRAME = 34;

function chooseTickSteps(pxPerFrame: number): { majorStepF: number; minorStepF: number } {
  // mm:ss.mm 目盛り（例: "残 02:23.87"）が重ならないよう十分な水平間隔を確保する
  if (pxPerFrame >= 18) {
    return { majorStepF: 5, minorStepF: 1 };
  }
  if (pxPerFrame >= 7.5) {
    return { majorStepF: 15, minorStepF: 5 };
  }
  if (pxPerFrame >= 3.2) {
    return { majorStepF: 30, minorStepF: 15 };
  }
  if (pxPerFrame >= 1.35) {
    return { majorStepF: 75, minorStepF: 15 };
  }
  return { majorStepF: 150, minorStepF: 75 };
}

export function TimelinePane({
  sim,
  lanes,
  diagnostics,
  absF,
  subF,
  timeDisplayMode,
  resolutionMode,
  hoveredSourceUnitId,
  onSeek,
  onHoverSource,
  onClickLintMarker,
  onClickDamagePin,
}: TimelinePaneProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const rulerTrackRef = useRef<HTMLDivElement | null>(null);
  const isScrubbingRef = useRef(false);

  const maxFrame = useMemo(() => getTimelineMaxFrame(sim), [sim]);
  const activeEndFrame = useMemo(() => getRecommendedViewEndFrame(sim), [sim]);

  const [pxPerFrame, setPxPerFrame] = useState<number>(4.5);
  const [hoverInfo, setHoverInfo] = useState<string | null>(null);

  // チャート切替時はアクティブ領域がちょうど見やすく収まるズーム倍率へ自動調整
  const fitRange = useCallback((endFrame: number) => {
    const containerW = scrollRef.current?.clientWidth ?? 960;
    const trackW = Math.max(300, containerW - LANE_HEADER_W - 24);
    const nextPx = Math.max(MIN_PX_PER_FRAME, Math.min(MAX_PX_PER_FRAME, trackW / Math.max(30, endFrame)));
    setPxPerFrame(nextPx);
    if (scrollRef.current) {
      scrollRef.current.scrollLeft = 0;
    }
  }, []);

  useEffect(() => {
    fitRange(activeEndFrame);
  }, [sim.chartId, activeEndFrame, fitRange]);

  // 再生・コマ送り中にプレイヘッドが画面外へ出た場合は水平スクロールを追従させる
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || isScrubbingRef.current) return;
    const headX = absF * pxPerFrame;
    const visibleW = Math.max(120, el.clientWidth - LANE_HEADER_W);
    if (headX < el.scrollLeft + 24) {
      el.scrollLeft = Math.max(0, headX - 40);
    } else if (headX > el.scrollLeft + visibleW - 40) {
      el.scrollLeft = Math.max(0, headX - visibleW + 80);
    }
  }, [absF, pxPerFrame]);

  const trackWidthPx = Math.max(600, Math.ceil(maxFrame * pxPerFrame) + 60);
  const { majorStepF, minorStepF } = chooseTickSteps(pxPerFrame);

  const ticks = useMemo(() => {
    const result: Array<{ f: number; isMajor: boolean }> = [];
    for (let f = 0; f <= maxFrame; f += minorStepF) {
      result.push({ f, isMajor: f % majorStepF === 0 });
    }
    return result;
  }, [maxFrame, majorStepF, minorStepF]);

  const frameFromClientX = useCallback(
    (clientX: number): number => {
      const trackEl = rulerTrackRef.current;
      if (!trackEl) return absF;
      const rect = trackEl.getBoundingClientRect();
      const relX = Math.max(0, clientX - rect.left);
      return clampFrame(Math.round(relX / pxPerFrame), maxFrame);
    },
    [absF, maxFrame, pxPerFrame]
  );

  const handleRulerPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    isScrubbingRef.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    const nextF = frameFromClientX(e.clientX);
    onSeek(nextF, 0);
  };

  const handleRulerPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isScrubbingRef.current) return;
    const nextF = frameFromClientX(e.clientX);
    onSeek(nextF, 0);
  };

  const handleRulerPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (isScrubbingRef.current) {
      isScrubbingRef.current = false;
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    }
  };

  const adjustZoom = useCallback((factor: number) => {
    setPxPerFrame((prev) => Math.max(MIN_PX_PER_FRAME, Math.min(MAX_PX_PER_FRAME, prev * factor)));
  }, []);

  // passive: false のネイティブ wheel リスナーで登録・クリーンアップし、ズーム時の不要スクロールと警告を防止
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onNativeWheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.24 : 1 / 1.24;
        adjustZoom(factor);
      }
    };
    el.addEventListener('wheel', onNativeWheel, { passive: false });
    return () => {
      el.removeEventListener('wheel', onNativeWheel);
    };
  }, [adjustZoom]);

  const playheadLeftPx = LANE_HEADER_W + absF * pxPerFrame;

  return (
    <section className="timeline-pane" aria-label="15fps タイムライン">
      <div className="timeline-toolbar">
        <div className="header-group">
          <span className="pane-title">
            {resolutionMode === 1
              ? 'フロー概観タイムライン'
              : resolutionMode === 2
                ? 'バフ・ブレイク帯タイムライン'
                : '15fps 詳細タイムライン'}
          </span>
          <span className="pane-subtitle">
            ルーラードラッグでスクラブ / ホイールで拡大縮小 ({pxPerFrame.toFixed(1)}px/F)
          </span>
        </div>

        <div className="header-group">
          {hoverInfo && <div className="tl-tooltip">{hoverInfo}</div>}
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => adjustZoom(1 / 1.35)}
            title="タイムラインを縮小"
          >
            − 縮小
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => adjustZoom(1.35)}
            title="タイムラインを拡大（1F単位まで確認可）"
          >
            ＋ 拡大
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => fitRange(activeEndFrame)}
            title="アクティブ範囲にフィット"
          >
            アクティブ域
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => fitRange(maxFrame)}
            title="制限時間全体を表示"
          >
            全体 ({maxFrame}F)
          </button>
        </div>
      </div>

      <div ref={scrollRef} className="timeline-scroll">
        <div className="timeline-canvas" style={{ width: `${LANE_HEADER_W + trackWidthPx}px` }}>
          {/* プレイヘッド縦線 */}
          <div
            className={`tl-playhead${subF > 0 ? ' timestop' : ''}`}
            style={{ left: `${playheadLeftPx}px` }}
          />

          {/* 上部ルーラー（ドラッグスクラブ対応） */}
          <div className="timeline-ruler-row">
            <div className="timeline-lane-header-sticky">
              <span style={{ fontSize: '0.73rem', fontWeight: 700, color: '#94a3b8' }}>
                トラック / 時刻軸
              </span>
            </div>
            <div
              ref={rulerTrackRef}
              className="timeline-ruler-track"
              style={{ width: `${trackWidthPx}px` }}
              onPointerDown={handleRulerPointerDown}
              onPointerMove={handleRulerPointerMove}
              onPointerUp={handleRulerPointerUp}
              onPointerCancel={handleRulerPointerUp}
            >
              {ticks.map((t) => (
                <div
                  key={t.f}
                  className={`timeline-tick${t.isMajor ? '' : ' is-minor'}`}
                  style={{ left: `${t.f * pxPerFrame}px` }}
                >
                  {t.isMajor
                    ? formatShortTime(
                        t.f,
                        0,
                        sim.timeLimitF,
                        sim.fps,
                        resolutionMode === 1 && timeDisplayMode === 'frame'
                          ? 'remaining'
                          : timeDisplayMode
                      )
                    : null}
                </div>
              ))}

              {/* リント警告マーカー */}
              {resolutionMode === 3 &&
                diagnostics.map((d, idx) => {
                  const lintTime = formatShortTime(
                    d.abs_f,
                    d.sub_f,
                    sim.timeLimitF,
                    sim.fps,
                    timeDisplayMode
                  );
                  const lintTip = `[${d.severity.toUpperCase()} ${lintTime}] ${d.code}: ${d.message}`;
                  return (
                    <button
                      key={`lint-dot-${d.code}-${d.abs_f}-${idx}`}
                      type="button"
                      className="tl-lint-dot"
                      style={{
                        left: `${d.abs_f * pxPerFrame}px`,
                        background:
                          d.severity === 'error'
                            ? '#fb7185'
                            : d.severity === 'warning'
                              ? '#fbbf24'
                              : '#38bdf8',
                      }}
                      title={lintTip}
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        onClickLintMarker(d.abs_f, d.sub_f);
                      }}
                      onMouseEnter={() => setHoverInfo(lintTip)}
                      onMouseLeave={() => setHoverInfo(null)}
                    />
                  );
                })}
            </div>
          </div>

          {/* 縦軸レーン（ダメージ発生サマリ・敵・局長・各味方） */}
          {lanes.map((lane) => {
            const isDamageSummaryLane = lane.kind === 'damage_summary';
            const isHighlighted = !isDamageSummaryLane && hoveredSourceUnitId === lane.unitId;
            const visibleBands = lane.bands.filter((b) => {
              if (resolutionMode === 1) {
                return b.kind === 'core_expose' || b.kind === 'core_break' || b.kind === 'field';
              }
              if (resolutionMode === 2) {
                return b.kind !== 'input_lock' && b.kind !== 'cancel_guard';
              }
              return true;
            });

            const visiblePins = lane.pins.filter((p) => {
              if (isDamageSummaryLane) {
                return true;
              }
              if (resolutionMode === 1) {
                return (
                  p.kind === 'command' ||
                  p.kind === 'cancel' ||
                  p.kind === 'chief' ||
                  p.kind === 'hit_dmg'
                );
              }
              if (resolutionMode === 2) {
                return p.kind !== 'move';
              }
              return true;
            });

            const positionedPins = layoutTimelinePins(visiblePins, pxPerFrame, lane.kind);

            return (
              <div
                key={lane.id}
                className={`timeline-lane-row${isHighlighted ? ' is-highlighted' : ''}${
                  isDamageSummaryLane ? ' lane-damage-summary' : ''
                }${resolutionMode === 2 ? ' mode-buff' : ''}`}
                onMouseEnter={() => {
                  if (!isDamageSummaryLane) {
                    onHoverSource(lane.unitId);
                  }
                }}
                onMouseLeave={() => onHoverSource(null)}
              >
                <div className="timeline-lane-header-sticky">
                  <div style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
                    <span className="legend-dot" style={{ background: lane.accentColor }} />
                    <span
                      style={{
                        fontWeight: 700,
                        fontSize: '0.78rem',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                        color: isDamageSummaryLane ? '#fda4af' : undefined,
                      }}
                      title={lane.label}
                    >
                      {lane.label}
                    </span>
                  </div>
                  {lane.sublabel && (
                    <span style={{ fontSize: '0.68rem', color: '#8ea0c0' }}>{lane.sublabel}</span>
                  )}
                </div>

                <div
                  className="timeline-lane-track"
                  style={{ width: `${trackWidthPx}px` }}
                  onClick={(e) => {
                    const rect = e.currentTarget.getBoundingClientRect();
                    const clickedF = clampFrame(
                      Math.round((e.clientX - rect.left) / pxPerFrame),
                      maxFrame
                    );
                    onSeek(clickedF, 0);
                  }}
                >
                  {visibleBands.map((band) => {
                    const left = band.startF * pxPerFrame;
                    const width = Math.max(4, (band.endF - band.startF) * pxPerFrame);
                    return (
                      <div
                        key={band.id}
                        className={`tl-band kind-${band.kind}`}
                        style={{ left: `${left}px`, width: `${width}px` }}
                        title={band.tooltip}
                        onClick={(e) => {
                          e.stopPropagation();
                          onSeek(band.startF, 0);
                        }}
                        onMouseEnter={() => setHoverInfo(band.tooltip)}
                        onMouseLeave={() => setHoverInfo(null)}
                      >
                        {width >= 28 ? band.label : ''}
                      </div>
                    );
                  })}

                  {positionedPins.map(({ pin, leftPx, tier, displayText, showLabel }) => {
                    const isDmgPin = pin.kind === 'damage_summary' || pin.kind === 'hit_dmg';
                    const isActiveNow = pin.abs_f === absF && pin.sub_f === subF;
                    const symbol =
                      pin.kind === 'damage_summary'
                        ? '✦'
                        : pin.kind === 'hit_dmg'
                          ? '◆'
                          : pin.kind === 'hit_core'
                            ? '◇'
                            : pin.kind === 'cancel'
                              ? '⚡'
                              : pin.kind === 'chief'
                                ? '★'
                                : pin.kind === 'move'
                                  ? '→'
                                  : pin.kind === 'command'
                                    ? '▸'
                                    : '●';

                    return (
                      <button
                        key={pin.id}
                        type="button"
                        className={`tl-pin kind-${pin.kind} tier-${tier}${
                          showLabel ? ' has-label' : ' is-compact'
                        }${isActiveNow ? ' is-current' : ''}`}
                        style={{ left: `${leftPx}px` }}
                        title={pin.tooltip}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (isDmgPin) {
                            onClickDamagePin(pin.abs_f, pin.sub_f, pin.targetEnemyId);
                          } else {
                            onSeek(pin.abs_f, pin.sub_f);
                          }
                        }}
                        onMouseEnter={() => {
                          setHoverInfo(pin.tooltip);
                          if (pin.sourceUnitId) {
                            onHoverSource(pin.sourceUnitId);
                          }
                        }}
                        onMouseLeave={() => {
                          setHoverInfo(null);
                          onHoverSource(null);
                        }}
                      >
                        <span className="tl-pin-symbol">{symbol}</span>
                        {showLabel && displayText && (
                          <span className="tl-pin-label">{displayText}</span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
