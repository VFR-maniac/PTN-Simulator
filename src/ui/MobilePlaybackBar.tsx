// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { useCallback, useRef } from 'react';
import { useLocale } from '../i18n/LocaleContext.tsx';
import { clampFrame } from './playback.ts';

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
}: MobilePlaybackBarProps) {
  const { t } = useLocale();
  const trackRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);

  const safeMax = Math.max(1, maxFrame);
  const progressPct = Math.max(0, Math.min(100, (absF / safeMax) * 100));

  const seekFromClientX = useCallback(
    (clientX: number) => {
      const el = trackRef.current;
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

  return (
    <div className="mobile-playback-bar" role="region" aria-label={t('mobile.playbackBarAria')}>
      {/* 太めのタッチドラッグ対応シークバー */}
      <div
        ref={trackRef}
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
        <div className="mobile-seek-rail">
          <div className="mobile-seek-fill" style={{ width: `${progressPct.toFixed(2)}%` }} />
          <div className="mobile-seek-thumb" style={{ left: `${progressPct.toFixed(2)}%` }} />
        </div>
      </div>

      {/* 親指操作ボタン群（横溢れゼロ・全ボタン >= 36px・touch-action: manipulation） */}
      <div className="mobile-playback-buttons">
        <button
          type="button"
          className="btn btn-sm mobile-pb-btn"
          onClick={onSnapPrevEvent}
        >
          ⏮ {t('mobile.prevEventShort')}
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
          {t('mobile.nextEventShort')} ⏭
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
  );
}
