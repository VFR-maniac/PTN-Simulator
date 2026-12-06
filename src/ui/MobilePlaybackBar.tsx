// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  BattleSnapshot,
  ResourceFrameSnapshot,
  SimulationTimeline,
} from '../engine/index.ts';
import { useLocale } from '../i18n/LocaleContext.tsx';
import type { GridPos } from '../schema/index.ts';
import {
  formatHudNumber,
  getOverlimitBuffBadgeGeometry,
  OVERLIMIT_HUD_VIEWBOX_SIZE,
  resolveChiefPotestasHudModel,
} from './board_hud.ts';
import { inspectActionTargeting } from './chart_editor.ts';
import { MobileEntityCard, type MobileEntityCardData } from './MobileEntityCard.tsx';
import { clampFrame } from './playback.ts';
import { useTooltip } from './TooltipLayer.tsx';
import type { BoardTargetingState } from './types.ts';
import { resolveActorName } from './view_helpers.ts';

export interface MobilePlaybackBarProps {
  absF: number;
  maxFrame: number;
  isPlaying: boolean;
  onSeek: (absF: number, subF: number) => void;
  onTogglePlay: () => void;
  onStepBackward: () => void;
  onStepForward: () => void;
  onSnapPrevEvent: () => void;
  onSnapNextEvent: () => void;
  isTimelineOpen: boolean;
  onToggleTimeline: () => void;
  // 盤面非重複・再生バー右端 2 段ぶち抜きスロット用 局長権能 HUD 連携
  sim: SimulationTimeline;
  snapshot: BattleSnapshot;
  resourceSnapshot: ResourceFrameSnapshot | null;
  activePotestasId?: string | null;
  isEditMode: boolean;
  targetingAction?: BoardTargetingState | null;
  onCastSkillOnBoard?: (actorId: string, actionId: string, targetPos?: GridPos) => void;
  onToggleClickTargeting?: (actorId: string, actionId: string) => void;
  onExpandBoardForTargeting?: () => void;
}

export function MobilePlaybackBar({
  absF,
  maxFrame,
  isPlaying,
  onSeek,
  onTogglePlay,
  onStepBackward,
  onStepForward,
  onSnapPrevEvent,
  onSnapNextEvent,
  isTimelineOpen,
  onToggleTimeline,
  sim,
  snapshot,
  resourceSnapshot,
  activePotestasId,
  isEditMode,
  targetingAction,
  onCastSkillOnBoard,
  onToggleClickTargeting,
  onExpandBoardForTargeting,
}: MobilePlaybackBarProps) {
  const { locale, t, resolveText } = useLocale();
  const tooltip = useTooltip();
  const railRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);
  const [isPotestasDetailOpen, setIsPotestasDetailOpen] = useState(false);

  const safeMax = Math.max(1, maxFrame);
  const progressPct = Math.max(0, Math.min(100, (absF / safeMax) * 100));

  const activePotestas = useMemo(() => {
    if (!sim.stage.chief_enabled) return undefined;
    if (activePotestasId && sim.dataset.chiefPotestas[activePotestasId]) {
      return sim.dataset.chiefPotestas[activePotestasId];
    }
    return Object.values(sim.dataset.chiefPotestas)[0];
  }, [sim.stage.chief_enabled, sim.dataset.chiefPotestas, activePotestasId]);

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

  // 編集モード突入や権能切替時は閲覧用タップ詳細カードを自動クローズ
  useEffect(() => {
    setIsPotestasDetailOpen(false);
  }, [isEditMode, activePotestas?.id]);

  // シーク計算は左右 padding 内側の .mobile-seek-rail 実幅基準で行い、0% / 100% 端でもつまみ中心と指位置を一致させる
  const seekFromClientX = useCallback(
    (clientX: number) => {
      const el = railRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0) return;
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      const nextF = clampFrame(Math.round(ratio * safeMax), safeMax);
      onSeek(nextF, 0);
    },
    [onSeek, safeMax]
  );

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    draggingRef.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    seekFromClientX(e.clientX);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    seekFromClientX(e.clientX);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (draggingRef.current) {
      draggingRef.current = false;
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    }
  };

  const showChiefDock = Boolean(sim.stage.chief_enabled && activePotestas && chiefPotestasHud);

  const chiefName = resolveActorName(sim.dataset, 'chief', locale);
  const potTooltipLines = useMemo<string[]>(() => {
    if (!activePotestas || !chiefPotestasHud) return [];
    const lines: string[] = [
      t('board.potestasHudEgLine', {
        current: formatHudNumber(chiefPotestasHud.currentEnergy),
        max: chiefPotestasHud.maxEnergy,
        cost: chiefPotestasHud.energyCost,
      }),
    ];
    const ol = chiefPotestasHud.overlimit;
    if (ol) {
      lines.push(
        t('board.potestasHudOverlimitPoolLine', {
          gauge: formatHudNumber(ol.gaugeValue),
          total: formatHudNumber(ol.totalGained),
          conversions: ol.conversions,
        })
      );
      if (ol.isEnergyCapReached) {
        lines.push(
          t('board.potestasHudOverlimitCapLine', {
            max: chiefPotestasHud.maxEnergy,
          })
        );
      }
      if (ol.isBuffActive) {
        lines.push(
          t('board.potestasHudOverlimitBuffLine', {
            stacks: ol.buffStacks,
            maxStacks: ol.buffMaxStacks,
            atkPct: ol.buffStacks * 4,
            remF: ol.buffRemainingF,
            sec: (ol.buffRemainingF / Math.max(1, sim.fps)).toFixed(1),
          })
        );
      } else {
        lines.push(
          t('board.potestasHudOverlimitBuffNone', {
            maxStacks: ol.buffMaxStacks,
          })
        );
      }
    }
    const potNotes = resolveText(activePotestas.notes ?? activePotestas.description);
    if (potNotes) {
      lines.push(potNotes);
    }
    if (isEditMode) {
      const potInfo = inspectActionTargeting(sim.dataset, 'chief', activePotestas.id);
      lines.push(
        potInfo.requiresTile ? t('board.potestasOrbHintTarget') : t('board.potestasOrbHintInstant'),
        t('board.potestasOrbChangeHint')
      );
    }
    return lines;
  }, [activePotestas, chiefPotestasHud, isEditMode, resolveText, sim.dataset, sim.fps, t]);

  const potestasDetailCard: MobileEntityCardData | null =
    !isEditMode && isPotestasDetailOpen && activePotestas && chiefPotestasHud
      ? {
          id: `chief_${activePotestas.id}`,
          kind: 'chief',
          title: `${chiefName}「${chiefPotestasHud.fullName}」`,
          badge: `${formatHudNumber(chiefPotestasHud.currentEnergy)}/${chiefPotestasHud.maxEnergy}`,
          accent: chiefPotestasHud.mode === 'overlimit' ? 'dmg' : 'amber',
          lines: potTooltipLines,
        }
      : null;

  const handleChiefOrbClick = () => {
    if (!activePotestas) return;
    if (!isEditMode) {
      setIsPotestasDetailOpen((prev) => !prev);
      return;
    }
    const potInfo = inspectActionTargeting(sim.dataset, 'chief', activePotestas.id);
    if (!potInfo.requiresTile) {
      onCastSkillOnBoard?.('chief', activePotestas.id);
      return;
    }
    onExpandBoardForTargeting?.();
    onToggleClickTargeting?.('chief', activePotestas.id);
  };

  const isTargetingPotestas = Boolean(
    isEditMode &&
      activePotestas &&
      targetingAction?.actorId === 'chief' &&
      targetingAction?.actionId === activePotestas.id
  );
  const isOverlimit = chiefPotestasHud?.mode === 'overlimit';
  const ol = chiefPotestasHud?.overlimit ?? null;
  const olArc = ol?.arc ?? null;
  const buffGeo = getOverlimitBuffBadgeGeometry();
  const buffOffset = ol
    ? buffGeo.ringCircumference * (1 - ol.buffRemainingRatio)
    : buffGeo.ringCircumference;

  return (
    <div className="mobile-playback-shell">
      <MobileEntityCard card={potestasDetailCard} onClose={() => setIsPotestasDetailOpen(false)} />
      <div
        className={`mobile-playback-bar${showChiefDock ? ' has-chief-dock' : ''}`}
        role="region"
        aria-label={t('mobile.playbackBarAria')}
      >
        {/* 左カラム: 上段タッチシークバー（左右余白でつまみ見切れゼロ）＋ 下段 6 ボタン */}
        <div className="mobile-playback-controls">
          <div
            className="mobile-seek-track"
            role="slider"
            tabIndex={0}
            aria-label={t('mobile.seekSliderAria')}
            aria-valuemin={0}
            aria-valuemax={safeMax}
            aria-valuenow={absF}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            onKeyDown={(e) => {
              if (e.key === 'ArrowLeft') {
                e.preventDefault();
                onStepBackward();
              } else if (e.key === 'ArrowRight') {
                e.preventDefault();
                onStepForward();
              }
            }}
          >
            <div ref={railRef} className="mobile-seek-rail">
              <div className="mobile-seek-fill" style={{ width: `${progressPct.toFixed(2)}%` }} />
              <div className="mobile-seek-thumb" style={{ left: `${progressPct.toFixed(2)}%` }} />
            </div>
          </div>

          <div className="mobile-playback-buttons">
            <button
              type="button"
              className="btn btn-sm mobile-pb-btn"
              onClick={onSnapPrevEvent}
            >
              {t('mobile.prevEventShort')}
            </button>
            <button
              type="button"
              className="btn btn-sm mobile-pb-btn"
              onClick={onStepBackward}
            >
              {t('mobile.stepBackShort')}
            </button>
            <button
              type="button"
              className={`btn btn-sm mobile-pb-btn mobile-pb-play${isPlaying ? ' is-playing' : ''}`}
              aria-pressed={isPlaying}
              onClick={onTogglePlay}
            >
              {isPlaying ? '⏸' : '▶'}
            </button>
            <button
              type="button"
              className="btn btn-sm mobile-pb-btn"
              onClick={onStepForward}
            >
              {t('mobile.stepForwardShort')}
            </button>
            <button
              type="button"
              className="btn btn-sm mobile-pb-btn"
              onClick={onSnapNextEvent}
            >
              {t('mobile.nextEventShort')}
            </button>
            <button
              type="button"
              className={`btn btn-sm mobile-pb-btn mobile-pb-tl${isTimelineOpen ? ' is-active' : ''}`}
              aria-pressed={isTimelineOpen}
              onClick={onToggleTimeline}
            >
              {t('mobile.detailTimelineBtn')}
            </button>
          </div>
        </div>

        {/* 右カラム: 2 段ぶち抜き 局長権能 HUD ドック（8×5 盤面マス被り 0px 保証） */}
        {showChiefDock && activePotestas && chiefPotestasHud && (
          <div className="mobile-playback-chief-slot">
            <div className={`mobile-dock-potestas-hud${isOverlimit ? ' is-overlimit' : ' is-standard'}`}>
              <button
                type="button"
                className={`board-potestas-orb mobile-dock-potestas-orb${
                  isOverlimit ? ' is-overlimit' : ''
                }${isEditMode ? ' is-editable' : ' is-readonly'}${
                  !chiefPotestasHud.canAfford ? ' is-insufficient' : ''
                }${isTargetingPotestas ? ' is-targeting' : ''}${
                  !isEditMode && isPotestasDetailOpen ? ' is-detail-open' : ''
                }`}
                aria-pressed={isEditMode ? isTargetingPotestas : isPotestasDetailOpen}
                aria-label={
                  isEditMode
                    ? t('board.potestasOrbAria', { name: chiefPotestasHud.fullName })
                    : t('board.potestasHudViewAria', {
                        name: chiefPotestasHud.fullName,
                        current: formatHudNumber(chiefPotestasHud.currentEnergy),
                        max: chiefPotestasHud.maxEnergy,
                      })
                }
                onClick={handleChiefOrbClick}
                {...tooltip.bind({
                  title: `${chiefName}「${chiefPotestasHud.fullName}」`,
                  badge: `${formatHudNumber(chiefPotestasHud.currentEnergy)}/${chiefPotestasHud.maxEnergy}`,
                  lines: potTooltipLines,
                  accent: isOverlimit ? 'dmg' : 'amber',
                })}
              >
                {/* 【限界突破】左上 120° 部分弧（150°→270°）＆ 右下 45° 【深層狂瞳】スタックバッジ非交差 SVG */}
                {isOverlimit && ol && olArc && (
                  <svg
                    className="board-potestas-overlimit-svg mobile-dock-overlimit-svg"
                    viewBox={`0 0 ${OVERLIMIT_HUD_VIEWBOX_SIZE} ${OVERLIMIT_HUD_VIEWBOX_SIZE}`}
                    aria-hidden="true"
                  >
                    <defs>
                      <linearGradient
                        id="mobile-dock-overlimit-arc-grad"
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
                          stroke="url(#mobile-dock-overlimit-arc-grad)"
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
                    <g transform={`translate(${buffGeo.cx.toFixed(2)}, ${buffGeo.cy.toFixed(2)})`}>
                      <circle cx="0" cy="0" r={buffGeo.outerRadius} fill="#090d16" />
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

                <span className="board-potestas-orb-symbol mobile-dock-orb-symbol" aria-hidden="true">
                  {chiefPotestasHud.symbol}
                </span>
                <span className="board-potestas-orb-label mobile-dock-orb-label">
                  {chiefPotestasHud.shortLabel}
                </span>
              </button>

              <div
                className={`board-potestas-eg-bar mobile-dock-potestas-eg-bar${
                  isOverlimit ? ' is-overlimit' : ' is-standard'
                }`}
                aria-hidden="true"
              >
                {isOverlimit && ol ? (
                  <span className="board-potestas-diamond-count mobile-dock-diamond-count">
                    <span className="board-potestas-diamond-glyph">◆</span>
                    <span>{formatHudNumber(chiefPotestasHud.currentEnergy)}</span>
                  </span>
                ) : (
                  <span className="board-potestas-dots mobile-dock-dots">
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
          </div>
        )}
      </div>
    </div>
  );
}
