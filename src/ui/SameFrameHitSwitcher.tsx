// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import type { SimulationTimeline } from '../engine/index.ts';
import { useLocale } from '../i18n/LocaleContext.tsx';
import { useTooltip } from './TooltipLayer.tsx';
import {
  formatCompactCausalTime,
  formatEstimatedDamage,
  formatMultiplier,
} from './view_helpers.ts';
import { formatVerificationTooltipLines } from './verification_ui.ts';
import type {
  DamageDisplayMode,
  ResolveSameFrameHitSelectionResult,
  SameFrameDamageHitOption,
  TimeDisplayMode,
  TooltipContent,
} from './types.ts';

export interface SameFrameHitSwitcherProps {
  sim: SimulationTimeline;
  selection: ResolveSameFrameHitSelectionResult;
  isManualAction: boolean;
  timeDisplayMode: TimeDisplayMode;
  damageDisplayMode: DamageDisplayMode;
  variant?: 'formula' | 'causal';
  onSelectHit: (hit: SameFrameDamageHitOption) => void;
  onHoverSource?: (unitId: string | null) => void;
  onHoverCommand?: (commandId: string | null) => void;
}

/**
 * 同一フレーム内に 2 件以上のダメージヒットが存在する場合のみ表示するコンパクトなヒット切替ストリップ。
 * 1 ヒットのみのフレームでは描画せず（null）、余計なノイズを出さない。
 */
export function SameFrameHitSwitcher({
  sim,
  selection,
  isManualAction,
  timeDisplayMode,
  damageDisplayMode,
  variant = 'formula',
  onSelectHit,
  onHoverSource,
  onHoverCommand,
}: SameFrameHitSwitcherProps) {
  const { locale, t } = useLocale();
  const tooltip = useTooltip();

  if (!selection.shouldShowSwitcher) {
    return null;
  }

  const buildHitTooltip = (
    hit: SameFrameDamageHitOption,
    isSelected: boolean
  ): TooltipContent => {
    const timeStr = formatCompactCausalTime(
      hit.absF,
      hit.subF,
      sim.timeLimitF,
      sim.fps,
      timeDisplayMode === 'frame' ? 'remaining' : timeDisplayMode
    );
    const multStr = formatMultiplier(hit.effectiveMultiplier);
    const lines: string[] = [
      t('formula.sameFrameHitTipTarget', { target: hit.targetEnemyName }),
    ];
    if (hit.routedTargetEnemyName) {
      lines.push(t('formula.sameFrameHitTipRouted', { target: hit.routedTargetEnemyName }));
    }
    if (hit.excludedFromScore) {
      lines.push(t('formula.sameFrameHitTipScoreExcluded'));
    }
    lines.push(
      t('formula.sameFrameHitTipTime', {
        time: timeStr,
        absF: hit.absF,
        subF: hit.subF,
        pri: hit.priority,
      })
    );
    if (hit.estimatedDamage !== null) {
      lines.push(
        t('formula.sameFrameHitTipDmgMult', {
          dmg: formatEstimatedDamage(hit.estimatedDamage),
          mult: multStr,
        })
      );
    } else {
      lines.push(t('formula.sameFrameHitTipMultOnly', { mult: multStr }));
    }
    if (hit.isCoreBrokenAtHit) {
      lines.push(t('formula.sameFrameHitTipBroken'));
    }
    const verifSummary = hit.record.verification ?? hit.record.breakdown.verification;
    if (verifSummary && verifSummary.totalPendingCount > 0) {
      lines.push(...formatVerificationTooltipLines(verifSummary, locale));
    }
    lines.push(
      isSelected
        ? t('formula.sameFrameHitTipSelected')
        : t('formula.sameFrameHitTipClick')
    );

    const actionWithInst = hit.instanceLabel
      ? `${hit.actionName} ${hit.instanceLabel}`
      : hit.actionName;
    return {
      title: t('format.actorAction', { actor: hit.unitName, action: actionWithInst }),
      lines,
      badge: hit.isPeriodicDot ? t('formula.dotBadge') : 'DMG',
      accent: hit.isPeriodicDot ? 'amber' : 'dmg',
    };
  };

  return (
    <div
      className={`same-frame-hit-strip is-variant-${variant}`}
      role="group"
      aria-label={t('formula.sameFrameHitsAria')}
    >
      <div className="same-frame-hit-strip-head">
        <span className="same-frame-hit-strip-label">
          {variant === 'causal'
            ? t('formula.sameFrameHitsCausalTitle', { count: selection.hits.length })
            : t('formula.sameFrameHitsTitle', { count: selection.hits.length })}
        </span>
      </div>
      <div className="same-frame-hit-pills">
        {selection.hits.map((hit) => {
          const isSelected = !isManualAction && selection.selectedHitKey === hit.hitKey;
          const metricLabel =
            damageDisplayMode === 'estimated_damage' && hit.estimatedDamage !== null
              ? formatEstimatedDamage(hit.estimatedDamage)
              : formatMultiplier(hit.effectiveMultiplier);

          return (
            <button
              key={hit.hitKey}
              type="button"
              className={`same-frame-hit-pill${isSelected ? ' is-active' : ''}${
                hit.isPeriodicDot ? ' is-dot' : ''
              }${hit.excludedFromScore ? ' is-excluded' : ''}`}
              aria-pressed={isSelected}
              onClick={() => onSelectHit(hit)}
              onMouseEnter={() => {
                onHoverSource?.(hit.unitId);
                onHoverCommand?.(hit.commandId);
              }}
              onMouseLeave={() => {
                onHoverSource?.(null);
                onHoverCommand?.(null);
              }}
              {...tooltip.bind(buildHitTooltip(hit, isSelected))}
            >
              <span
                className="same-frame-hit-dot"
                style={{ background: hit.unitColor }}
                aria-hidden="true"
              />
              <span className="same-frame-hit-unit">{hit.unitName}</span>
              <span className="same-frame-hit-skill">
                {hit.compactActionName}
                {hit.instanceLabel ? ` ${hit.instanceLabel}` : ''}
                {hit.isPeriodicDot && hit.dotTickIndex !== undefined ? ` T${hit.dotTickIndex}` : ''}
              </span>
              {selection.hasMultipleTargets && (
                <span className="same-frame-hit-target">@{hit.targetEnemyName}</span>
              )}
              {selection.hasMultipleSubFrames && (
                <span className="same-frame-hit-subf">
                  {t('formula.sameFrameHitSubF', { subF: hit.subF })}
                </span>
              )}
              <span className="same-frame-hit-metric">{metricLabel}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
