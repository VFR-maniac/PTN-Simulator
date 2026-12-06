// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  formatRemainingTime,
  resolveWaveDisplayName,
  type LintDiagnostic,
  type SimulationTimeline,
} from '../engine/index.ts';
import { useLocale } from '../i18n/LocaleContext.tsx';
import {
  clampFrame,
  formatShortTime,
  getRecommendedViewEndFrame,
  getTimelineMaxFrame,
} from './playback.ts';
import { useTooltip } from './TooltipLayer.tsx';
import { formatVerificationCompactMark } from './verification_ui.ts';
import type {
  CommandCausalIndex,
  ResolutionMode,
  TimeDisplayMode,
  TimelineBand,
  TimelineLane,
  TimelinePin,
  TooltipAccent,
  UiScale,
} from './types.ts';
import {
  assignBuffBandSubRows,
  chooseTickSteps,
  clusterDamageSummaryPins,
  filterTimelineBandsForResolution,
  getTimelineHeaderWidth,
  layoutTimelinePins,
  normalizeTooltipContent,
} from './view_helpers.ts';

export interface TimelinePaneProps {
  sim: SimulationTimeline;
  lanes: readonly TimelineLane[];
  causalIndex: CommandCausalIndex;
  diagnostics: readonly LintDiagnostic[];
  absF: number;
  subF: number;
  timeDisplayMode: TimeDisplayMode;
  resolutionMode: ResolutionMode;
  uiScale: UiScale;
  hoveredSourceUnitId: string | null;
  hoveredCommandId: string | null;
  onSeek: (absF: number, subF: number) => void;
  onHoverSource: (unitId: string | null) => void;
  onHoverCommand: (commandId: string | null) => void;
  onClickLintMarker: (absF: number, subF: number) => void;
  onClickDamagePin: (absF: number, subF: number, targetEnemyId?: string, hitKey?: string) => void;
  // GUI 編集モード・1F ドラッグ編集
  isEditMode: boolean;
  onToggleEditMode: () => void;
  selectedCommandId: string | null;
  onSelectCommandForEdit: (commandId: string, openEditTab?: boolean) => void;
  onDragStartEdit: () => void;
  onDragPreviewCommand: (commandId: string, nextAbsF: number) => void;
  onDragPreviewEnemyDefeat: (enemyId: string, nextAbsF: number) => void;
  onDragEndEdit: () => void;
  onDragCancelEdit: () => void;
  datasetRevision: number;
}

interface ActivePinDrag {
  kind: 'command' | 'enemy_defeat';
  targetId: string;
  laneId: string;
  pinId: string;
  startAbsF: number;
  currentAbsF: number;
  leftPx: number;
}

const DRAG_THRESHOLD_PX = 3;

const MIN_PX_PER_FRAME = 0.45;
const MAX_PX_PER_FRAME = 34;

function getBandTooltipAccent(band: TimelineBand): TooltipAccent {
  if (band.isDebuff) {
    return 'dmg';
  }
  switch (band.kind) {
    case 'wave':
    case 'core_break':
      return 'cyan';
    case 'enemy_alive':
    case 'core_expose':
    case 'cancel_guard':
      return 'amber';
    case 'field':
      return 'violet';
    case 'buff':
      return band.isConditionalCrimebrand ? 'cyan' : 'emerald';
    case 'input_lock':
      return 'dmg';
  }
}

function getPinTooltipAccent(kind: TimelinePin['kind']): TooltipAccent {
  switch (kind) {
    case 'damage_summary':
    case 'hit_dmg':
    case 'enemy_defeat':
      return 'dmg';
    case 'hit_core':
    case 'hit_energy':
    case 'chief':
    case 'appear':
    case 'targetable':
      return 'amber';
    case 'cancel':
      return 'violet';
    default:
      return 'cyan';
  }
}

export function TimelinePane({
  sim,
  lanes,
  causalIndex,
  diagnostics,
  absF,
  subF,
  timeDisplayMode,
  resolutionMode,
  uiScale,
  hoveredSourceUnitId,
  hoveredCommandId,
  onSeek,
  onHoverSource,
  onHoverCommand,
  onClickLintMarker,
  onClickDamagePin,
  isEditMode,
  onToggleEditMode,
  selectedCommandId,
  onSelectCommandForEdit,
  onDragStartEdit,
  onDragPreviewCommand,
  onDragPreviewEnemyDefeat,
  onDragEndEdit,
  onDragCancelEdit,
  datasetRevision,
}: TimelinePaneProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const rulerTrackRef = useRef<HTMLDivElement | null>(null);
  const isScrubbingRef = useRef(false);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const suppressNextClickRef = useRef(false);
  const [activeDrag, setActiveDrag] = useState<ActivePinDrag | null>(null);

  const laneHeaderW = getTimelineHeaderWidth(uiScale);
  const laneHeaderWRef = useRef<number>(laneHeaderW);
  laneHeaderWRef.current = laneHeaderW;
  const maxFrame = useMemo(() => getTimelineMaxFrame(sim), [sim]);
  const activeEndFrame = useMemo(() => getRecommendedViewEndFrame(sim), [sim]);
  const activeEndFrameRef = useRef<number>(activeEndFrame);
  activeEndFrameRef.current = activeEndFrame;

  const tooltip = useTooltip();
  const { locale, t } = useLocale();
  const [pxPerFrame, setPxPerFrame] = useState<number>(4.5);
  const pxPerFrameRef = useRef<number>(pxPerFrame);
  pxPerFrameRef.current = pxPerFrame;
  const maxFrameRef = useRef<number>(maxFrame);
  maxFrameRef.current = maxFrame;

  const dragCallbacksRef = useRef({
    onSelectCommandForEdit,
    onDragStartEdit,
    onDragPreviewCommand,
    onDragPreviewEnemyDefeat,
    onDragEndEdit,
    onDragCancelEdit,
  });
  dragCallbacksRef.current = {
    onSelectCommandForEdit,
    onDragStartEdit,
    onDragPreviewCommand,
    onDragPreviewEnemyDefeat,
    onDragEndEdit,
    onDragCancelEdit,
  };

  // アンマウント時にドラッグ用 window リスナーを 100% 解放する
  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
    };
  }, []);

  // チャート切替またはローカルYAML再読込時のみズーム自動フィット（編集・ドラッグ中にズームやスクロールが飛ばないよう保護）
  const fitRange = useCallback((endFrame: number) => {
    const containerW = scrollRef.current?.clientWidth ?? 960;
    const trackW = Math.max(300, containerW - laneHeaderWRef.current - 24);
    const nextPx = Math.max(
      MIN_PX_PER_FRAME,
      Math.min(MAX_PX_PER_FRAME, trackW / Math.max(30, endFrame))
    );
    setPxPerFrame(nextPx);
    if (scrollRef.current) {
      scrollRef.current.scrollLeft = 0;
    }
  }, []);

  useEffect(() => {
    fitRange(activeEndFrameRef.current);
  }, [sim.chartId, datasetRevision, fitRange]);

  const startPinDrag = useCallback(
    (
      e: React.PointerEvent<HTMLButtonElement>,
      pin: TimelinePin,
      lane: TimelineLane,
      dragKind: 'command' | 'enemy_defeat',
      targetId: string
    ) => {
      if (!isEditMode || e.button !== 0) {
        return;
      }
      e.stopPropagation();

      dragCleanupRef.current?.();
      dragCleanupRef.current = null;

      const startClientX = e.clientX;
      const startAbsF = pin.abs_f;
      let hasMoved = false;
      let lastPreviewF = startAbsF;

      const cleanup = () => {
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', onPointerUp);
        window.removeEventListener('pointercancel', onPointerCancel);
        window.removeEventListener('keydown', onKeyDown, true);
        dragCleanupRef.current = null;
      };

      const onPointerMove = (ev: PointerEvent) => {
        const deltaPx = ev.clientX - startClientX;
        if (!hasMoved && Math.abs(deltaPx) < DRAG_THRESHOLD_PX) {
          return;
        }
        const curPxPerF = Math.max(0.01, pxPerFrameRef.current);
        const nextAbsF = clampFrame(
          startAbsF + Math.round(deltaPx / curPxPerF),
          maxFrameRef.current
        );

        if (!hasMoved) {
          hasMoved = true;
          tooltip.hideAll();
          dragCallbacksRef.current.onDragStartEdit();
          if (dragKind === 'command') {
            dragCallbacksRef.current.onSelectCommandForEdit(targetId, false);
          }
          setActiveDrag({
            kind: dragKind,
            targetId,
            laneId: lane.id,
            pinId: pin.id,
            startAbsF,
            currentAbsF: nextAbsF,
            leftPx: nextAbsF * curPxPerF,
          });
        }

        if (nextAbsF !== lastPreviewF) {
          lastPreviewF = nextAbsF;
          if (dragKind === 'command') {
            dragCallbacksRef.current.onDragPreviewCommand(targetId, nextAbsF);
          } else {
            dragCallbacksRef.current.onDragPreviewEnemyDefeat(targetId, nextAbsF);
          }
          setActiveDrag({
            kind: dragKind,
            targetId,
            laneId: lane.id,
            pinId: pin.id,
            startAbsF,
            currentAbsF: nextAbsF,
            leftPx: nextAbsF * curPxPerF,
          });
        }
      };

      const finishDrag = (cancelled: boolean) => {
        cleanup();
        setActiveDrag(null);
        if (hasMoved) {
          suppressNextClickRef.current = true;
          window.setTimeout(() => {
            suppressNextClickRef.current = false;
          }, 0);
          if (cancelled) {
            dragCallbacksRef.current.onDragCancelEdit();
          } else {
            dragCallbacksRef.current.onDragEndEdit();
          }
        }
      };

      const onPointerUp = () => finishDrag(false);
      const onPointerCancel = () => finishDrag(true);

      const onKeyDown = (ev: KeyboardEvent) => {
        if (ev.key === 'Escape') {
          ev.preventDefault();
          ev.stopPropagation();
          finishDrag(true);
        }
      };

      window.addEventListener('pointermove', onPointerMove);
      window.addEventListener('pointerup', onPointerUp);
      window.addEventListener('pointercancel', onPointerCancel);
      window.addEventListener('keydown', onKeyDown, true);
      dragCleanupRef.current = cleanup;
    },
    [isEditMode, tooltip]
  );

  // 再生・コマ送り中にプレイヘッドが画面外へ出た場合は水平スクロールを追従させる
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || isScrubbingRef.current) return;
    const headX = absF * pxPerFrame;
    const visibleW = Math.max(120, el.clientWidth - laneHeaderW);
    if (headX < el.scrollLeft + 24) {
      el.scrollLeft = Math.max(0, headX - 40);
    } else if (headX > el.scrollLeft + visibleW - 40) {
      el.scrollLeft = Math.max(0, headX - visibleW + 80);
    }
  }, [absF, pxPerFrame, laneHeaderW]);

  const trackWidthPx = Math.max(600, Math.ceil(maxFrame * pxPerFrame) + 60);
  const { majorStepF, minorStepF } = chooseTickSteps(pxPerFrame, uiScale);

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

  const playheadLeftPx = laneHeaderW + absF * pxPerFrame;
  const laneHeightPx = Math.round(60 * uiScale);

  // 因果ハイライト対象の commandId 集合（ホバー優先、未ホバー時はプレイヘッド上の発動／着弾コマンドを自動強調）
  const activeCausalCommandIds = useMemo(() => {
    const set = new Set<string>();
    if (hoveredCommandId) {
      set.add(hoveredCommandId);
      return set;
    }
    for (const entry of causalIndex.entries) {
      if (entry.castAbsF === absF && entry.castSubF === subF) {
        set.add(entry.commandId);
        continue;
      }
      if (entry.hits.some((h) => h.hitAbsF === absF && h.hitSubF === subF)) {
        set.add(entry.commandId);
      }
    }
    return set;
  }, [causalIndex, hoveredCommandId, absF, subF]);

  const hasCausalFocus = activeCausalCommandIds.size > 0;

  return (
    <section
      className={`timeline-pane${isEditMode ? ' is-edit-mode' : ''}${
        activeDrag ? ' is-dragging-pin' : ''
      }`}
      aria-label={t('timeline.aria')}
    >
      <div className="timeline-toolbar">
        <div className="header-group">
          <span className="pane-title">
            {resolutionMode === 1
              ? t('timeline.titleFlow')
              : resolutionMode === 2
                ? t('timeline.titleBuff')
                : t('timeline.titleDetail')}
          </span>
          <span className="pane-subtitle">
            {isEditMode
              ? t('timeline.toolbarEditHint', { px: pxPerFrame.toFixed(1) })
              : t('timeline.toolbarHint', { px: pxPerFrame.toFixed(1) })}
          </span>
        </div>

        <div className="header-group">
          <button
            type="button"
            className={`btn btn-sm btn-edit-mode${isEditMode ? ' is-active' : ''}`}
            aria-pressed={isEditMode}
            onClick={onToggleEditMode}
            {...tooltip.bind({
              title: t('header.editModeTipTitle'),
              lines: [t('header.editModeTipLine1'), t('header.editModeTipLine2')],
              accent: isEditMode ? 'amber' : 'cyan',
            })}
          >
            <span>{isEditMode ? '✎ ' : ''}{t('timeline.editModeBtn')}</span>
            {isEditMode && <span className="edit-mode-dot" aria-hidden="true" />}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => adjustZoom(1 / 1.35)}
            {...tooltip.bind({
              title: t('timeline.zoomOutTipTitle'),
              lines: [t('timeline.zoomOutTipLine')],
            })}
          >
            {t('timeline.zoomOutBtn')}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => adjustZoom(1.35)}
            {...tooltip.bind({
              title: t('timeline.zoomInTipTitle'),
              lines: [t('timeline.zoomInTipLine')],
              accent: 'cyan',
            })}
          >
            {t('timeline.zoomInBtn')}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => fitRange(activeEndFrame)}
            {...tooltip.bind({
              title: t('timeline.fitActiveTipTitle'),
              lines: [t('timeline.fitActiveTipLine', { endF: activeEndFrame })],
            })}
          >
            {t('timeline.fitActiveBtn')}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => fitRange(maxFrame)}
            {...tooltip.bind({
              title: t('timeline.fitAllTipTitle'),
              lines: [t('timeline.fitAllTipLine', { maxF: maxFrame })],
            })}
          >
            {t('timeline.fitAllBtn', { maxF: maxFrame })}
          </button>
        </div>
      </div>

      <div ref={scrollRef} className="timeline-scroll">
        <div className="timeline-canvas" style={{ width: `${laneHeaderW + trackWidthPx}px` }}>
          {/* プレイヘッド縦線 */}
          <div
            className={`tl-playhead${subF > 0 ? ' timestop' : ''}`}
            style={{ left: `${playheadLeftPx}px` }}
          />

          {/* 全トラック貫通 Wave 境界縦破線（startF > 0 の到達済み Wave 開始点） */}
          {sim.waveResolution.hasExplicitWaves &&
            sim.waveResolution.waves.map((wave) => {
              if (wave.startF === null || wave.startF <= 0) {
                return null;
              }
              return (
                <div
                  key={`wave-boundary-${wave.id}`}
                  className="tl-wave-boundary"
                  style={{ left: `${laneHeaderW + wave.startF * pxPerFrame}px` }}
                  aria-hidden="true"
                />
              );
            })}

          {/* 上部ルーラー（ドラッグスクラブ対応） */}
          <div className="timeline-ruler-row">
            <div className="timeline-lane-header-sticky">
              <span className="tl-ruler-heading">{t('timeline.rulerHeading')}</span>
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
              {ticks.map((tItem) => (
                <div
                  key={tItem.f}
                  className={`timeline-tick${tItem.isMajor ? '' : ' is-minor'}`}
                  style={{ left: `${tItem.f * pxPerFrame}px` }}
                >
                  {tItem.isMajor
                    ? formatShortTime(
                        tItem.f,
                        0,
                        sim.timeLimitF,
                        sim.fps,
                        resolutionMode === 1 && timeDisplayMode === 'frame'
                          ? 'remaining'
                          : timeDisplayMode,
                        locale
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
                    timeDisplayMode,
                    locale
                  );
                  const lintAccent: TooltipAccent =
                    d.severity === 'error'
                      ? 'dmg'
                      : d.severity === 'warning'
                        ? 'amber'
                        : 'cyan';
                  return (
                    <button
                      key={`lint-dot-${d.code}-${d.abs_f}-${idx}`}
                      type="button"
                      className="tl-lint-dot"
                      aria-label={`${d.severity.toUpperCase()} ${d.code} ${lintTime}`}
                      style={{
                        left: `${d.abs_f * pxPerFrame}px`,
                        background:
                          d.severity === 'error'
                            ? '#fb7185'
                            : d.severity === 'warning'
                              ? '#fbbf24'
                              : '#38bdf8',
                      }}
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        onClickLintMarker(d.abs_f, d.sub_f);
                      }}
                      {...tooltip.bind(
                        {
                          title: d.code,
                          badge: d.severity.toUpperCase(),
                          lines: [
                            t('timeline.lintTipTime', { time: lintTime, absF: d.abs_f }),
                            d.message,
                            t('timeline.lintTipClick'),
                          ],
                          accent: lintAccent,
                        },
                        { stopPropagation: true }
                      )}
                    />
                  );
                })}
            </div>
          </div>

          {/* 縦軸レーン（Wave帯・ダメージ発生サマリ・敵・局長・各味方） */}
          {lanes.map((lane) => {
            const isWaveLane = lane.kind === 'wave';
            const isDamageSummaryLane = lane.kind === 'damage_summary';
            const isHighlighted =
              !isWaveLane && !isDamageSummaryLane && hoveredSourceUnitId === lane.unitId;
            const visibleBands = filterTimelineBandsForResolution(lane.bands, resolutionMode);
            const bandSubRows = assignBuffBandSubRows(visibleBands);
            let maxBandSubRowCount = 1;
            for (const slot of bandSubRows.values()) {
              if (slot.rowCount > maxBandSubRowCount) {
                maxBandSubRowCount = slot.rowCount;
              }
            }
            const bandBaseTop =
              lane.kind === 'enemy'
                ? 34 * uiScale
                : resolutionMode === 2
                  ? 8 * uiScale
                  : 30 * uiScale;
            const bandAvailH =
              lane.kind === 'enemy'
                ? 22 * uiScale
                : resolutionMode === 2
                  ? 44 * uiScale
                  : 26 * uiScale;
            const bandRowGap = Math.max(1, Math.round(1.5 * uiScale));
            const minBandRowH = Math.max(8, Math.round(9 * uiScale));
            const computedBandRowH =
              maxBandSubRowCount > 1
                ? Math.max(
                    minBandRowH,
                    (bandAvailH - bandRowGap * (maxBandSubRowCount - 1)) / maxBandSubRowCount
                  )
                : bandAvailH;
            const neededBandBottom =
              maxBandSubRowCount > 1
                ? Math.ceil(
                    bandBaseTop +
                      maxBandSubRowCount * computedBandRowH +
                      (maxBandSubRowCount - 1) * bandRowGap +
                      4 * uiScale
                  )
                : 0;
            const visiblePins = lane.pins.filter((p) => {
              if (isDamageSummaryLane || p.kind === 'enemy_defeat') {
                return true;
              }
              if (resolutionMode === 1) {
                return (
                  p.kind === 'command' ||
                  p.kind === 'cancel' ||
                  p.kind === 'chief' ||
                  p.kind === 'hit_dmg' ||
                  p.kind === 'hit_energy'
                );
              }
              if (resolutionMode === 2) {
                return p.kind !== 'move';
              }
              return true;
            });

            const effectivePins = isDamageSummaryLane
              ? clusterDamageSummaryPins(visiblePins, pxPerFrame, uiScale, {
                  timeLimitF: sim.timeLimitF,
                  fps: sim.fps,
                  locale,
                })
              : visiblePins;

            const positionedPins = layoutTimelinePins(effectivePins, pxPerFrame, lane.kind, uiScale);
            const hasTier1Pin = positionedPins.some((pp) => pp.tier === 1);
            const neededPinBottom = hasTier1Pin
              ? Math.ceil((isDamageSummaryLane ? 66 : 64) * uiScale)
              : 0;
            const requiredLaneHeight = Math.max(neededBandBottom, neededPinBottom);
            const extraLaneHeightStyle =
              requiredLaneHeight > laneHeightPx
                ? { minHeight: `${requiredLaneHeight}px`, height: `${requiredLaneHeight}px` }
                : undefined;

            // 味方／局長トラック内の「発動 ──→ 遅延着弾」SVGアークを算出（クモの巣防止のため非アクティブ時は極薄表示）
            const causalArcs: Array<{
              key: string;
              commandId: string;
              x1: number;
              y1: number;
              x2: number;
              y2: number;
              pathD: string;
              midX: number;
              midY: number;
              delayLabel: string;
              pillW: number;
              pillH: number;
              hasDamage: boolean;
              isActive: boolean;
              isHovered: boolean;
            }> = [];

            if (lane.kind === 'ally' || lane.kind === 'chief') {
              const tierCenterY = (tier: 0 | 1): number =>
                tier === 0 ? Math.round(15 * uiScale) : Math.round(42 * uiScale);

              for (const entry of causalIndex.entries) {
                if (entry.actorId !== lane.unitId) continue;
                const castPositioned = positionedPins.find(
                  (pp) =>
                    pp.pin.commandId === entry.commandId &&
                    (pp.pin.kind === 'command' ||
                      pp.pin.kind === 'cancel' ||
                      pp.pin.kind === 'chief')
                );
                const x1 = castPositioned ? castPositioned.leftPx : entry.castAbsF * pxPerFrame;
                const y1 = tierCenterY(castPositioned?.tier ?? 0);
                const isActive = activeCausalCommandIds.has(entry.commandId);
                const isHovered = hoveredCommandId === entry.commandId;

                for (const hit of entry.hits) {
                  if (hit.delayF <= 0) continue;
                  const shouldShowArc =
                    hit.hasDamage ||
                    hit.effectTypes.includes('energy') ||
                    (resolutionMode >= 2 &&
                      hit.effectTypes.some(
                        (t) => t === 'core' || t === 'field' || t === 'buff' || t === 'mark'
                      ));
                  if (!shouldShowArc) continue;

                  const hitPositioned =
                    positionedPins.find(
                      (pp) =>
                        pp.pin.commandId === entry.commandId &&
                        pp.pin.kind === 'hit_dmg' &&
                        pp.pin.seq === hit.seq
                    ) ??
                    positionedPins.find(
                      (pp) =>
                        pp.pin.commandId === entry.commandId &&
                        pp.pin.abs_f === hit.hitAbsF &&
                        (pp.pin.kind === 'hit_core' ||
                          pp.pin.kind === 'hit_energy' ||
                          pp.pin.kind === 'hit_buff')
                    );

                  const x2 = hitPositioned ? hitPositioned.leftPx : hit.hitAbsF * pxPerFrame;
                  const y2 = hitPositioned ? tierCenterY(hitPositioned.tier) : tierCenterY(1);
                  const dx = Math.max(8, x2 - x1);
                  const qx = (x1 + x2) / 2;

                  let qy: number;
                  if (entry.hits.length > 1) {
                    // 多段着弾（例: ファルル専属 5F/7F）は段ごとに上下へ曲線・ラベルを分離し接触を防ぐ
                    qy =
                      hit.seq % 2 === 1
                        ? Math.round(4 * uiScale)
                        : Math.round(laneHeightPx - 6 * uiScale);
                  } else if (Math.abs(y2 - y1) < 4) {
                    const bow = Math.round((15 + ((entry.occurrenceIndex - 1) % 2) * 5) * uiScale);
                    qy = y1 < laneHeightPx / 2 ? y1 + bow : y1 - bow;
                  } else {
                    const ratio = entry.occurrenceIndex % 2 === 1 ? 0.22 : 0.78;
                    qy = y1 + (y2 - y1) * ratio;
                  }

                  const midX = 0.25 * x1 + 0.5 * qx + 0.25 * x2;
                  const rawMidY = 0.25 * y1 + 0.5 * qy + 0.25 * y2;
                  const pillH = Math.round(16 * uiScale);
                  const minMidY = Math.ceil(pillH / 2) + 2;
                  const maxMidY = laneHeightPx - Math.ceil(pillH / 2) - 2;
                  const midY = Math.max(minMidY, Math.min(maxMidY, rawMidY));

                  const delayLabel =
                    entry.hits.length > 1 && dx >= 38 * uiScale
                      ? `seq${hit.seq} +${hit.delayF}F`
                      : entry.instanceLabel && dx >= 46 * uiScale
                        ? `${entry.instanceLabel} +${hit.delayF}F`
                        : `+${hit.delayF}F`;
                  const pillW = Math.ceil(
                    Math.max(36, delayLabel.length * 6.8 + 12) * uiScale
                  );

                  causalArcs.push({
                    key: `arc-${entry.commandId}-s${hit.seq}-${hit.hitAbsF}`,
                    commandId: entry.commandId,
                    x1,
                    y1,
                    x2,
                    y2,
                    pathD: `M ${x1} ${y1} Q ${qx} ${qy} ${x2} ${y2}`,
                    midX,
                    midY,
                    delayLabel,
                    pillW,
                    pillH,
                    hasDamage: hit.hasDamage,
                    isActive,
                    isHovered,
                  });
                }
              }
            }

            const inactiveArcs = causalArcs.filter((a) => !a.isActive);
            const activeArcs = causalArcs.filter((a) => a.isActive);

            return (
              <div
                key={lane.id}
                className={`timeline-lane-row${isHighlighted ? ' is-highlighted' : ''}${
                  isWaveLane ? ' lane-wave' : ''
                }${isDamageSummaryLane ? ' lane-damage-summary' : ''}${
                  resolutionMode === 2 ? ' mode-buff' : ''
                }`}
                style={extraLaneHeightStyle}
                onMouseEnter={() => {
                  if (!isWaveLane && !isDamageSummaryLane) {
                    onHoverSource(lane.unitId);
                  }
                }}
                onMouseLeave={() => {
                  onHoverSource(null);
                  onHoverCommand(null);
                }}
              >
                <div className="timeline-lane-header-sticky">
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', minWidth: 0 }}>
                    <span className="legend-dot" style={{ background: lane.accentColor }} />
                    <span
                      className="tl-lane-name"
                      style={{
                        color: isDamageSummaryLane
                          ? '#fda4af'
                          : isWaveLane
                            ? '#7dd3fc'
                            : undefined,
                      }}
                      {...tooltip.bind(
                        {
                          title: lane.label,
                          lines: lane.sublabel ? [lane.sublabel] : undefined,
                          accent: isDamageSummaryLane ? 'dmg' : 'cyan',
                        },
                        { includeFocus: false }
                      )}
                    >
                      {lane.label}
                    </span>
                  </div>
                  {lane.sublabel && <span className="tl-lane-sub">{lane.sublabel}</span>}
                </div>

                <div
                  className="timeline-lane-track"
                  style={{ width: `${trackWidthPx}px` }}
                  onClick={(e) => {
                    if (suppressNextClickRef.current) {
                      suppressNextClickRef.current = false;
                      return;
                    }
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
                    const minBandLabelW = Math.round(42 * uiScale);
                    const bandTip = normalizeTooltipContent(band.tooltip);
                    const waveColorClass =
                      band.kind === 'wave'
                        ? ` wave-color-${((band.waveOrder ?? 1) - 1) % 3}`
                        : '';
                    const theoF = band.waveTheoreticalClearF ?? null;
                    const effEndF = band.waveEffectiveEndF ?? null;
                    const theoOffsetPx =
                      band.kind === 'wave' && theoF !== null
                        ? Math.max(0, Math.min(width, (theoF - band.startF) * pxPerFrame))
                        : null;
                    const lossSpanPx =
                      band.kind === 'wave' &&
                      theoF !== null &&
                      effEndF !== null &&
                      effEndF > theoF &&
                      theoOffsetPx !== null
                        ? Math.max(
                            0,
                            Math.min(width - theoOffsetPx, (effEndF - theoF) * pxPerFrame)
                          )
                        : 0;
                    const waveInfo =
                      band.waveId !== undefined ? sim.waveResolution.waveById[band.waveId] : undefined;

                    const subRowSlot = bandSubRows.get(band.id);
                    let bandVerticalStyle: { top?: string; height?: string } = {};
                    if (subRowSlot && subRowSlot.rowCount > 1) {
                      bandVerticalStyle = {
                        top: `${(bandBaseTop + subRowSlot.row * (computedBandRowH + bandRowGap)).toFixed(1)}px`,
                        height: `${computedBandRowH.toFixed(1)}px`,
                      };
                    }

                    return (
                      <div
                        key={band.id}
                        className={`tl-band kind-${band.kind}${waveColorClass}${
                          band.isConditionalCrimebrand ? ' is-conditional' : ''
                        }${band.isDebuff ? ' is-debuff' : ''}${
                          subRowSlot && subRowSlot.rowCount > 1 ? ' is-stacked' : ''
                        }`}
                        style={{ left: `${left}px`, width: `${width}px`, ...bandVerticalStyle }}
                        onClick={(e) => {
                          e.stopPropagation();
                          onSeek(band.startF, 0);
                        }}
                        {...tooltip.bind(
                          {
                            ...bandTip,
                            accent: getBandTooltipAccent(band),
                          },
                          { stopPropagation: true, includeFocus: false }
                        )}
                      >
                        {lossSpanPx > 1 && theoOffsetPx !== null && (
                          <div
                            className="tl-wave-loss-span"
                            style={{ left: `${theoOffsetPx}px`, width: `${lossSpanPx}px` }}
                            aria-hidden="true"
                          />
                        )}
                        <span className="tl-band-text">
                          {width >= minBandLabelW ? band.label : ''}
                        </span>
                        {theoOffsetPx !== null && theoF !== null && (
                          <button
                            type="button"
                            className="tl-wave-theo-marker"
                            style={{ left: `${theoOffsetPx}px` }}
                            aria-label={t('timeline.waveMarkerTipTitle', {
                              name: waveInfo
                                ? resolveWaveDisplayName(waveInfo, locale)
                                : band.label,
                            })}
                            onClick={(e) => {
                              e.stopPropagation();
                              onSeek(theoF, 0);
                            }}
                            {...tooltip.bind(
                              {
                                title: t('timeline.waveMarkerTipTitle', {
                                  name: waveInfo
                                    ? resolveWaveDisplayName(waveInfo, locale)
                                    : band.label,
                                }),
                                badge: `${theoF}F`,
                                lines: [
                                  t('timeline.laneTimeLine', {
                                    time: `${t('header.clockRemPrefix')} ${formatRemainingTime(
                                      theoF,
                                      sim.timeLimitF,
                                      sim.fps
                                    )} / ${theoF}F`,
                                  }),
                                  t('timeline.waveMarkerTipDesc'),
                                ],
                                accent: 'emerald',
                              },
                              { stopPropagation: true }
                            )}
                          >
                            ◆
                          </button>
                        )}
                      </div>
                    );
                  })}

                  {/* 背景レイヤー: 未強調の因果リンクアーク（低不透明度・細破線でクモの巣化を防止） */}
                  {inactiveArcs.length > 0 && (
                    <svg
                      className="tl-causal-svg is-bg-layer"
                      width={trackWidthPx}
                      height={laneHeightPx}
                      aria-hidden="true"
                    >
                      {inactiveArcs.map((arc) => (
                        <g key={arc.key} opacity={hasCausalFocus ? 0.16 : 0.36}>
                          <path
                            d={arc.pathD}
                            fill="none"
                            stroke={arc.hasDamage ? '#fb923c' : '#38bdf8'}
                            strokeWidth={1.35}
                            strokeDasharray="4 3"
                          />
                          <circle
                            cx={arc.x1}
                            cy={arc.y1}
                            r={2.4}
                            fill="#38bdf8"
                          />
                          <circle
                            cx={arc.x2}
                            cy={arc.y2}
                            r={2.6}
                            fill={arc.hasDamage ? '#fb7185' : '#38bdf8'}
                          />
                        </g>
                      ))}
                    </svg>
                  )}

                  {positionedPins.map(({ pin, leftPx, tier, displayText, showLabel }) => {
                    const isDmgPin = pin.kind === 'damage_summary' || pin.kind === 'hit_dmg';
                    const isActiveNow =
                      pin.clusterFrames && pin.clusterFrames.length > 0
                        ? pin.clusterFrames.some((f) => f.abs_f === absF && f.sub_f === subF)
                        : pin.abs_f === absF && pin.sub_f === subF;
                    const pinCommandIds =
                      pin.commandIds && pin.commandIds.length > 0
                        ? pin.commandIds
                        : pin.commandId
                          ? [pin.commandId]
                          : [];
                    const isCausalLinked =
                      pinCommandIds.length > 0 &&
                      pinCommandIds.some((cid) => activeCausalCommandIds.has(cid));
                    const isCausalDimmed =
                      hasCausalFocus && pinCommandIds.length > 0 && !isCausalLinked;
                    const symbol = pin.isRejected
                      ? '✕'
                      : pin.isCastCancelled
                        ? '⊘'
                        : pin.isPeriodicDot
                        ? '•'
                        : pin.kind === 'damage_summary'
                          ? '✦'
                          : pin.kind === 'hit_dmg'
                            ? '◆'
                            : pin.kind === 'hit_core'
                              ? '◇'
                              : pin.kind === 'enemy_defeat'
                                ? '✕'
                                : pin.kind === 'cancel'
                                  ? '⚡'
                                  : pin.kind === 'chief'
                                    ? '★'
                                    : pin.kind === 'move'
                                      ? '→'
                                      : pin.kind === 'command'
                                        ? '▸'
                                        : '●';

                    const isDraggableCommandPin =
                      isEditMode &&
                      Boolean(pin.commandId) &&
                      (pin.kind === 'command' ||
                        pin.kind === 'cancel' ||
                        pin.kind === 'chief' ||
                        pin.kind === 'move');
                    const isDraggableDefeatPin =
                      isEditMode &&
                      pin.kind === 'enemy_defeat' &&
                      Boolean(pin.sourceUnitId);
                    const isDraggablePin = isDraggableCommandPin || isDraggableDefeatPin;
                    const isBeingDragged =
                      activeDrag !== null &&
                      ((activeDrag.kind === 'command' &&
                        isDraggableCommandPin &&
                        activeDrag.targetId === pin.commandId) ||
                        (activeDrag.kind === 'enemy_defeat' &&
                          isDraggableDefeatPin &&
                          activeDrag.targetId === pin.sourceUnitId));
                    const isSelectedForEdit =
                      isEditMode &&
                      selectedCommandId !== null &&
                      pin.commandId === selectedCommandId &&
                      isDraggableCommandPin;

                    const pinTip = normalizeTooltipContent(pin.tooltip);
                    const pinTipLines = [
                      ...(pinTip.lines ?? []),
                      ...(isDraggableCommandPin
                        ? [t('timeline.pinDragHint')]
                        : isDraggableDefeatPin
                          ? [t('timeline.defeatDragHint')]
                          : []),
                    ];
                    const pinBadge = pin.isRejected
                      ? t('timeline.pinBadgeRejected')
                      : pin.isCastCancelled
                        ? t('timeline.pinBadgeCastCancelled')
                        : pin.isPeriodicDot
                        ? t('timeline.pinBadgeDot')
                        : pin.kind === 'damage_summary' || pin.kind === 'hit_dmg'
                          ? 'DMG'
                          : pin.kind === 'hit_core'
                            ? 'CORE'
                            : pin.kind === 'hit_energy'
                              ? 'EN'
                              : pin.kind === 'enemy_defeat'
                                ? t('timeline.pinBadgeDefeat')
                                : pin.kind === 'cancel'
                                  ? 'CANCEL'
                                  : pin.kind === 'chief'
                                    ? t('timeline.pinBadgeChief')
                                    : undefined;

                    const pinVerifMark =
                      isDmgPin && !pin.isPeriodicDot
                        ? formatVerificationCompactMark(pin.pendingVerificationCount, locale)
                        : null;

                    return (
                      <button
                        key={pin.id}
                        type="button"
                        className={`tl-pin kind-${pin.kind} tier-${tier}${
                          pin.isClustered ? ' is-clustered' : ''
                        }${
                          pin.isRejected ? ' is-rejected' : ''
                        }${
                          pin.isCastCancelled ? ' is-cast-cancelled' : ''
                        }${
                          pin.isPeriodicDot ? ' is-periodic-dot' : ''
                        }${
                          showLabel ? ' has-label' : ' is-compact'
                        }${isActiveNow ? ' is-current' : ''}${
                          isCausalLinked ? ' is-causal-active' : ''
                        }${isCausalDimmed ? ' is-causal-dimmed' : ''}${
                          isDraggablePin ? ' is-draggable' : ''
                        }${isSelectedForEdit ? ' is-edit-selected' : ''}${
                          isBeingDragged ? ' is-dragging' : ''
                        }${pinVerifMark ? ' has-pending-verif' : ''}`}
                        style={{ left: `${leftPx}px` }}
                        aria-label={pinTip.title}
                        onPointerDown={(e) => {
                          if (isDraggableCommandPin && pin.commandId) {
                            startPinDrag(e, pin, lane, 'command', pin.commandId);
                          } else if (isDraggableDefeatPin && pin.sourceUnitId) {
                            startPinDrag(e, pin, lane, 'enemy_defeat', pin.sourceUnitId);
                          }
                        }}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (suppressNextClickRef.current) {
                            suppressNextClickRef.current = false;
                            return;
                          }
                          if (isDmgPin) {
                            onClickDamagePin(pin.abs_f, pin.sub_f, pin.targetEnemyId, pin.hitKey);
                          } else {
                            onSeek(pin.abs_f, pin.sub_f);
                            if (isEditMode && pin.commandId) {
                              onSelectCommandForEdit(pin.commandId, true);
                            }
                          }
                        }}
                        onMouseEnter={() => {
                          if (pin.sourceUnitId) {
                            onHoverSource(pin.sourceUnitId);
                          }
                          if (pin.commandId) {
                            onHoverCommand(pin.commandId);
                          }
                        }}
                        onMouseLeave={() => {
                          onHoverSource(null);
                          onHoverCommand(null);
                        }}
                        {...tooltip.bind(
                          activeDrag
                            ? null
                            : {
                                ...pinTip,
                                lines: pinTipLines,
                                badge: pinBadge,
                                accent:
                                  pin.isRejected || pin.isCastCancelled
                                    ? 'amber'
                                    : getPinTooltipAccent(pin.kind),
                              },
                          { stopPropagation: true }
                        )}
                      >
                        <span className="tl-pin-symbol">{symbol}</span>
                        {showLabel && displayText && (
                          <span className="tl-pin-label">{displayText}</span>
                        )}
                        {pinVerifMark && (
                          <span className="tl-pin-verif">{pinVerifMark}</span>
                        )}
                      </button>
                    );
                  })}

                  {/* ドラッグ中ライブプレビューピル（例: 70F (残 02:25.33) / -2F） */}
                  {activeDrag && activeDrag.laneId === lane.id && (
                    <div
                      className="tl-drag-preview-pill"
                      style={{ left: `${activeDrag.leftPx}px` }}
                      aria-live="polite"
                    >
                      {t('timeline.dragPreviewPill', {
                        absF: activeDrag.currentAbsF,
                        rem: `${t('header.clockRemPrefix')} ${formatRemainingTime(
                          activeDrag.currentAbsF,
                          sim.timeLimitF,
                          sim.fps
                        )}`,
                        delta: `${
                          activeDrag.currentAbsF - activeDrag.startAbsF >= 0 ? '+' : ''
                        }${activeDrag.currentAbsF - activeDrag.startAbsF}`,
                      })}
                    </div>
                  )}

                  {/* 前面レイヤー: ホバー中／現在F関連コマンドの鮮明な発光アーク＋遅延ラベル */}
                  {activeArcs.length > 0 && (
                    <svg
                      className="tl-causal-svg is-active-layer"
                      width={trackWidthPx}
                      height={laneHeightPx}
                      aria-hidden="true"
                    >
                      {activeArcs.map((arc) => {
                        const strokeColor = arc.hasDamage
                          ? arc.isHovered
                            ? '#fde047'
                            : '#fb923c'
                          : '#38bdf8';
                        return (
                          <g key={arc.key}>
                            {/* 外側グロー線 */}
                            <path
                              d={arc.pathD}
                              fill="none"
                              stroke={strokeColor}
                              strokeWidth={5.2}
                              strokeOpacity={0.28}
                              strokeLinecap="round"
                            />
                            {/* 主アーク線 */}
                            <path
                              d={arc.pathD}
                              fill="none"
                              stroke={strokeColor}
                              strokeWidth={2.4}
                              strokeLinecap="round"
                            />
                            {/* 発動点（シアン）＆着弾点（橙／赤）マーカー */}
                            <circle
                              cx={arc.x1}
                              cy={arc.y1}
                              r={4}
                              fill="#38bdf8"
                              stroke="#0b0e15"
                              strokeWidth={1.3}
                            />
                            <circle
                              cx={arc.x2}
                              cy={arc.y2}
                              r={4.2}
                              fill={arc.hasDamage ? '#fb7185' : '#38bdf8'}
                              stroke="#fde047"
                              strokeWidth={1.3}
                            />
                            {/* アーク中央の遅延ラベルピル（例: +24F / seq1 +5F） */}
                            <rect
                              x={arc.midX - arc.pillW / 2}
                              y={arc.midY - arc.pillH / 2}
                              width={arc.pillW}
                              height={arc.pillH}
                              rx={Math.round(8 * uiScale)}
                              fill="rgba(11, 14, 21, 0.95)"
                              stroke={strokeColor}
                              strokeWidth={1.35}
                            />
                            <text
                              x={arc.midX}
                              y={arc.midY + Math.round(4 * uiScale)}
                              textAnchor="middle"
                              fontSize={Math.round(10.5 * uiScale)}
                              fontWeight="700"
                              fontFamily="Consolas, Cascadia Mono, monospace"
                              fill="#fef3c7"
                            >
                              {arc.delayLabel}
                            </text>
                          </g>
                        );
                      })}
                    </svg>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
