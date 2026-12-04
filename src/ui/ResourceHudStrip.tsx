// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { useState } from 'react';
import type {
  ResourceFrameSnapshot,
  SimulationTimeline,
  UnitResourceFrameData,
} from '../engine/index.ts';
import { useLocale } from '../i18n/LocaleContext.tsx';
import { useTooltip } from './TooltipLayer.tsx';
import { resolveActionLabel, resolveActorName } from './view_helpers.ts';

export interface ResourceHudStripProps {
  sim: SimulationTimeline;
  snapshot: ResourceFrameSnapshot;
  onHoverSource: (unitId: string | null) => void;
}

function formatNum(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

// インスペクタ上部に配置する折りたたみ可能なコンパクト・リソース状況ストリップ。
// .pane-board / .board-canvas-wrap の 0px レイアウト不変保証を保ったまま、
// 現在フレームの局長 EG・限界突破共有ゲージ・各味方残量・専属残回数・残 CT を一覧表示する。
export function ResourceHudStrip({
  sim,
  snapshot,
  onHoverSource,
}: ResourceHudStripProps) {
  const { locale, t, resolveText } = useLocale();
  const tooltip = useTooltip();
  const [expanded, setExpanded] = useState<boolean>(true);

  const potestasSpec = sim.dataset.chiefPotestas[snapshot.equippedPotestasId];
  const potestasName = resolveText(potestasSpec?.name, snapshot.equippedPotestasId);
  const unitList = Object.values(snapshot.units);

  const anyViolation = unitList.some((u) => u.hasViolationUpToFrame);
  const anyShortfall =
    snapshot.chiefHasShortfallUpToFrame || unitList.some((u) => u.hasShortfallUpToFrame);

  const gaugePct = Math.max(0, Math.min(100, Math.round(snapshot.chiefOverlimitGauge)));

  const overlimitLines: string[] = [
    t('resourceHud.overlimitTipGauge', {
      gauge: formatNum(snapshot.chiefOverlimitGauge),
      total: formatNum(snapshot.chiefOverlimitTotalGained),
      conversions: snapshot.chiefOverlimitConversions,
    }),
  ];
  if (snapshot.chiefOverlimitPausedByCap) {
    overlimitLines.push(
      t('resourceHud.overlimitTipPaused', {
        max: snapshot.chiefMaxEnergy,
      })
    );
  }
  const generators = unitList.filter(
    (u) => u.overlimitGainPerSec > 0 || u.overlimitGainedCumulative > 0
  );
  if (generators.length > 0) {
    for (const u of generators) {
      overlimitLines.push(
        t('resourceHud.overlimitTipUnitLine', {
          name: resolveActorName(sim.dataset, u.unitId, locale),
          gained: formatNum(u.overlimitGainedCumulative),
          rate: formatNum(u.overlimitGainPerSec),
          regen: u.energyRegenMultiplier.toFixed(2),
        })
      );
    }
  } else {
    overlimitLines.push(t('resourceHud.overlimitTipNoSource'));
  }

  const resolveUnitResourceShort = (unit: UnitResourceFrameData): string => {
    if (unit.resource === 'mark' && unit.unitId === 'celine') {
      return `${t('resource.short.tome')} ${formatNum(unit.current)}/${formatNum(unit.max)}`;
    }
    switch (unit.resource) {
      case 'energy':
        return `${formatNum(unit.current)}/${formatNum(unit.max)}`;
      case 'inspiration':
        return `${t('resource.short.inspiration')} ${formatNum(unit.current)}/${formatNum(unit.max)}`;
      case 'mark':
        return `${t('resource.short.mark')} ${formatNum(unit.current)}/${formatNum(unit.max)}`;
      case 'm_value':
        return unit.max > 0
          ? `${t('resource.short.mValue')} ${formatNum(unit.current)}/${formatNum(unit.max)}`
          : `${t('resource.short.mValue')} ${formatNum(unit.current)}`;
      case 'chief_energy':
        return t('resource.short.chiefEnergy');
      case 'none':
        return '—';
    }
  };

  const resolveUnitResourceFullLabel = (unit: UnitResourceFrameData): string => {
    if (unit.resource === 'mark' && unit.unitId === 'celine') {
      return t('resource.kind.tome');
    }
    switch (unit.resource) {
      case 'energy':
        return t('resource.kind.energy');
      case 'inspiration':
        return t('resource.kind.inspiration');
      case 'mark':
        return t('resource.kind.mark');
      case 'm_value':
        return t('resource.kind.mValue');
      case 'chief_energy':
        return t('resource.kind.chiefEnergy');
      case 'none':
        return t('resource.kind.none');
    }
  };

  return (
    <div className="resource-hud" aria-label={t('resourceHud.aria')}>
      <div className="resource-hud-bar">
        <button
          type="button"
          className="resource-hud-toggle"
          aria-expanded={expanded}
          onClick={() => setExpanded((prev) => !prev)}
          {...tooltip.bind({
            title: t('resourceHud.toggleTipTitle'),
            lines: [t('resourceHud.toggleTipLine')],
            accent: 'cyan',
          })}
        >
          <span className="resource-hud-chevron">{expanded ? '▾' : '▸'}</span>
          <span className="resource-hud-title">{t('resourceHud.title')}</span>
        </button>

        {/* 局長 EG バッジ（常時表示） */}
        <span
          className={`resource-hud-chief-pill${
            snapshot.chiefHasShortfallUpToFrame ? ' is-shortfall' : ''
          }`}
          {...tooltip.bind({
            title: t('resourceHud.chiefTipTitle', { potestas: potestasName }),
            lines: [
              t('resourceHud.chiefTipCurrent', {
                current: formatNum(snapshot.chiefEnergy),
                max: snapshot.chiefMaxEnergy,
              }),
              ...(snapshot.chiefHasShortfallUpToFrame
                ? [t('resourceHud.chiefTipShortfall')]
                : []),
            ],
            badge: potestasName,
            accent: snapshot.chiefHasShortfallUpToFrame ? 'amber' : 'cyan',
          })}
        >
          <span className="resource-hud-chief-label">{t('resourceHud.chiefLabel')}</span>
          <strong className="resource-hud-chief-val">
            {formatNum(snapshot.chiefEnergy)}/{snapshot.chiefMaxEnergy}
          </strong>
        </span>

        {/* 限界突破共有プール・プログレスバー（overlimit 装備時のみ） */}
        {snapshot.isOverlimitEquipped && (
          <span
            className={`resource-hud-overlimit${
              snapshot.chiefOverlimitPausedByCap ? ' is-paused' : ''
            }`}
            {...tooltip.bind({
              title: t('resourceHud.overlimitTipTitle'),
              lines: overlimitLines,
              badge: `${formatNum(snapshot.chiefOverlimitGauge)}/100`,
              accent: snapshot.chiefOverlimitPausedByCap ? 'amber' : 'violet',
            })}
          >
            <span className="resource-hud-overlimit-label">
              {t('resourceHud.overlimitLabel')}
            </span>
            <span className="resource-hud-progress-track" aria-hidden="true">
              <span
                className="resource-hud-progress-fill"
                style={{ width: `${gaugePct}%` }}
              />
            </span>
            <span className="resource-hud-overlimit-num">
              {Math.floor(snapshot.chiefOverlimitGauge)}/100
            </span>
            {snapshot.chiefOverlimitPausedByCap && (
              <span className="resource-hud-cap-badge">{t('resourceHud.overlimitPaused')}</span>
            )}
          </span>
        )}

        {!expanded && (anyViolation || anyShortfall) && (
          <span
            className={`resource-hud-alert-dot${anyViolation ? ' is-violation' : ' is-shortfall'}`}
            aria-hidden="true"
          />
        )}
      </div>

      {expanded && unitList.length > 0 && (
        <div className="resource-hud-units">
          {unitList.map((unit) => {
            const unitName = resolveActorName(sim.dataset, unit.unitId, locale);
            const primaryTrackedAction =
              unit.actions.find((a) => a.category === 'ecb') ?? unit.actions[0] ?? null;

            const tipLines: string[] = [];
            if (unit.max > 0) {
              tipLines.push(
                t('resourceHud.unitTipResource', {
                  resource: resolveUnitResourceFullLabel(unit),
                  current: formatNum(unit.current),
                  max: formatNum(unit.max),
                  init: formatNum(unit.initialValue),
                })
              );
            } else {
              tipLines.push(
                t('resourceHud.unitTipResourceNoCap', {
                  resource: resolveUnitResourceFullLabel(unit),
                  current: formatNum(unit.current),
                })
              );
            }
            if (unit.resource === 'energy' || unit.overlimitGainPerSec > 0) {
              tipLines.push(
                t('resourceHud.unitTipRegen', {
                  regen: unit.energyRegenMultiplier.toFixed(2),
                })
              );
            }
            if (unit.overlimitGainPerSec > 0 || unit.overlimitGainedCumulative > 0) {
              tipLines.push(
                t('resourceHud.unitTipOverlimit', {
                  gained: formatNum(unit.overlimitGainedCumulative),
                  rate: formatNum(unit.overlimitGainPerSec),
                })
              );
            }
            for (const act of unit.actions) {
              const actLabel = resolveActionLabel(sim.dataset, unit.unitId, act.actionId, locale);
              if (act.maxUses !== null) {
                tipLines.push(
                  t('resourceHud.unitTipActionUses', {
                    action: actLabel,
                    rem: act.remainingUses ?? 0,
                    max: act.maxUses,
                    used: act.usedCount,
                  })
                );
              }
              if (act.remainingCooldownF > 0) {
                tipLines.push(
                  t('resourceHud.unitTipActionCd', {
                    remF: act.remainingCooldownF,
                    remSec: (act.remainingCooldownF / Math.max(1, snapshot.fps)).toFixed(1),
                    cdF: act.cooldownF,
                  })
                );
              }
            }
            if (unit.hasViolationUpToFrame) {
              tipLines.push(t('resourceHud.unitTipViolation'));
            }
            if (unit.hasShortfallUpToFrame) {
              tipLines.push(t('resourceHud.unitTipShortfall'));
            }

            const chipClass = [
              'resource-hud-unit-chip',
              unit.hasViolationUpToFrame
                ? 'is-violation'
                : unit.hasShortfallUpToFrame
                  ? 'is-shortfall'
                  : '',
            ]
              .filter(Boolean)
              .join(' ');

            return (
              <span
                key={unit.unitId}
                className={chipClass}
                onMouseEnter={() => onHoverSource(unit.unitId)}
                onMouseLeave={() => onHoverSource(null)}
                {...tooltip.bind({
                  title: t('resourceHud.unitTipTitle', { name: unitName }),
                  lines: tipLines,
                  accent: unit.hasViolationUpToFrame
                    ? 'dmg'
                    : unit.hasShortfallUpToFrame
                      ? 'amber'
                      : 'cyan',
                })}
              >
                <span className="resource-hud-unit-name">{unitName}</span>
                <span className="resource-hud-unit-val">{resolveUnitResourceShort(unit)}</span>
                {primaryTrackedAction && primaryTrackedAction.maxUses !== null && (
                  <span
                    className={`resource-hud-ecb-tag${
                      primaryTrackedAction.isMaxUsesExceeded
                        ? ' is-exceeded'
                        : primaryTrackedAction.remainingUses === 0
                          ? ' is-empty'
                          : ''
                    }`}
                  >
                    {primaryTrackedAction.isMaxUsesExceeded
                      ? t('resourceHud.ecbOver')
                      : t('resourceHud.ecbRemain', {
                          rem: primaryTrackedAction.remainingUses ?? 0,
                          max: primaryTrackedAction.maxUses,
                        })}
                  </span>
                )}
                {primaryTrackedAction && primaryTrackedAction.remainingCooldownF > 0 && (
                  <span className="resource-hud-cd-tag">
                    {t('resourceHud.cdRemain', {
                      sec: (primaryTrackedAction.remainingCooldownF / Math.max(1, snapshot.fps)).toFixed(1),
                    })}
                  </span>
                )}
              </span>
            );
          })}
        </div>
      )}
    </div>
  );
}
