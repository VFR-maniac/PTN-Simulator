// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import {
  formatRemainingTime,
  formatSameFrameConflictCommandsSummary,
  type ActiveCommandDatasetLike,
  type SameFrameActiveCommandConflict,
} from '../engine/index.ts';
import { useLocale } from '../i18n/LocaleContext.tsx';
import { selectPrimarySameFrameConflict } from './playback.ts';
import { useTooltip } from './TooltipLayer.tsx';

export interface SameFrameConflictBannerProps {
  conflicts: readonly SameFrameActiveCommandConflict[];
  dataset: ActiveCommandDatasetLike | null | undefined;
  currentFrame: number;
  timeLimitF: number;
  fps: number;
  stoppedConflictFrame: number | null;
  stopFlashSeq: number;
  onJumpToFrame: (frame: number) => void;
  onResolveFrame: (frame: number) => void;
  onResolveAll: () => void;
}

// 同一フレーム（input_f）に能動コマンドが 2 操作以上重複している間ずっと即時表示される常駐警告バー。
// 親のフローティングオーバーレイ層内に配置することで PC 3ペイン／固定高 Row 3 のレイアウトシフト 0px と
// モバイル 360px 級での横オーバーフローゼロを両立し、戦闘ログには一切残さない。
export function SameFrameConflictBanner({
  conflicts,
  dataset,
  currentFrame,
  timeLimitF,
  fps,
  stoppedConflictFrame,
  stopFlashSeq,
  onJumpToFrame,
  onResolveFrame,
  onResolveAll,
}: SameFrameConflictBannerProps) {
  const { locale, t } = useLocale();
  const tooltip = useTooltip();

  const primary = selectPrimarySameFrameConflict(conflicts, currentFrame, stoppedConflictFrame);
  if (!primary) {
    return null;
  }

  const totalFrames = conflicts.length;
  const remainingClock = formatRemainingTime(primary.frame, timeLimitF, fps);
  const commandsSummary = formatSameFrameConflictCommandsSummary(primary, dataset, locale);
  const isStoppedHighlight =
    stoppedConflictFrame !== null && stoppedConflictFrame === primary.frame;

  const headline =
    totalFrames > 1
      ? t('sameFrameConflict.headlineMulti', {
          totalFrames,
          clock: remainingClock,
          frame: primary.frame,
          opCount: primary.operationCount,
        })
      : t('sameFrameConflict.headlineSingle', {
          clock: remainingClock,
          frame: primary.frame,
          opCount: primary.operationCount,
        });

  const jumpTip = {
    title: t('sameFrameConflict.jumpTipTitle'),
    lines: [
      t('sameFrameConflict.jumpTipBody', {
        clock: remainingClock,
        frame: primary.frame,
      }),
    ],
  };

  const shiftTip = {
    title: t('sameFrameConflict.shiftTipTitle'),
    lines: [t('sameFrameConflict.shiftTipBody')],
  };

  const resolveAllTip = {
    title: t('sameFrameConflict.resolveAllTipTitle'),
    lines: [t('sameFrameConflict.resolveAllTipBody', { count: totalFrames })],
  };

  return (
    <div
      key={isStoppedHighlight ? `stopped-${stopFlashSeq}` : 'active'}
      className={`same-frame-conflict-banner${isStoppedHighlight ? ' same-frame-conflict-banner--stopped' : ''}`}
      role="alert"
      aria-live="assertive"
      aria-label={t('sameFrameConflict.aria')}
    >
      <div className="same-frame-conflict-top">
        <span className="same-frame-conflict-icon" aria-hidden="true">
          ⛔
        </span>
        <div className="same-frame-conflict-body">
          {isStoppedHighlight && (
            <div className="same-frame-conflict-stopped-badge">
              {t('sameFrameConflict.stoppedBadge')}
            </div>
          )}
          <div className="same-frame-conflict-headline">{headline}</div>
          <div className="same-frame-conflict-commands">
            {t('sameFrameConflict.commandsLabel', { commands: commandsSummary })}
          </div>
        </div>
      </div>
      <div className="same-frame-conflict-actions">
        <button
          type="button"
          className="same-frame-conflict-btn same-frame-conflict-btn--jump"
          onClick={() => onJumpToFrame(primary.frame)}
          {...tooltip.bind<HTMLButtonElement>(jumpTip)}
        >
          {t('sameFrameConflict.jumpBtn')}
        </button>
        <button
          type="button"
          className="same-frame-conflict-btn same-frame-conflict-btn--shift"
          onClick={() => onResolveFrame(primary.frame)}
          {...tooltip.bind<HTMLButtonElement>(shiftTip)}
        >
          {t('sameFrameConflict.shiftBtn')}
        </button>
        {totalFrames >= 2 && (
          <button
            type="button"
            className="same-frame-conflict-btn same-frame-conflict-btn--all"
            onClick={onResolveAll}
            {...tooltip.bind<HTMLButtonElement>(resolveAllTip)}
          >
            {t('sameFrameConflict.resolveAllBtn', { count: totalFrames })}
          </button>
        )}
      </div>
    </div>
  );
}
