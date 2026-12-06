// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { useState } from 'react';
import type {
  ResourceFrameSnapshot,
  ResourceGainEvent,
  SimulationTimeline,
  UnitResourceFrameData,
} from '../engine/index.ts';
import { useLocale } from '../i18n/LocaleContext.tsx';
import {
  formatMoveRestrictionAnchorLabel,
  formatMoveRestrictionShortLabel,
  resolveResourceStripSummary,
  resolveStageMoveHudModel,
} from './board_hud.ts';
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

// インスペクタ上部に配置する折りたたみ可能な省スペース・リソース詳細ストリップ。
// 盤面側で全味方と局長のリソース残量が常時可視化されるため既定は 1 行折りたたみ状態とし、
// 折りたたみ時は『晴れ空の霧』・返還・警告等の要約バッジのみ表示、クリック展開で全詳細・CT・履歴を表示する。
export function ResourceHudStrip({
  sim,
  snapshot,
  onHoverSource,
}: ResourceHudStripProps) {
  const { locale, t, resolveText } = useLocale();
  const tooltip = useTooltip();
  const [expanded, setExpanded] = useState<boolean>(false);

  const potestasSpec = sim.dataset.chiefPotestas[snapshot.equippedPotestasId];
  const potestasName = resolveText(potestasSpec?.name, snapshot.equippedPotestasId);
  const unitList = Object.values(snapshot.units);
  const stripSummary = resolveResourceStripSummary(snapshot);

  const anyViolation = stripSummary.anyViolation;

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

  const resolveResourceShortName = (resource: ResourceGainEvent['resource']): string => {
    switch (resource) {
      case 'energy':
        return t('resource.kind.energy');
      case 'chief_energy':
        return t('resource.kind.chiefEnergy');
      case 'inspiration':
        return t('resource.kind.inspiration');
      case 'mark':
        return t('resource.kind.mark');
      case 'm_value':
        return t('resource.kind.mValue');
      case 'none':
        return t('resource.kind.none');
    }
  };

  const chiefRefundEvents = snapshot.gainEventsUpToFrame.filter(
    (ev) => ev.kind === 'ult_energy_refund' && ev.resource === 'chief_energy'
  );
  const chiefTipLines: string[] = [
    t('resourceHud.chiefTipCurrent', {
      current: formatNum(snapshot.chiefEnergy),
      max: snapshot.chiefMaxEnergy,
    }),
  ];
  for (const ev of chiefRefundEvents.slice(-4)) {
    const sourceName = resolveActorName(sim.dataset, ev.sourceUnitId, locale);
    const actorName = resolveActorName(sim.dataset, ev.triggerActorId ?? ev.sourceUnitId, locale);
    const bonusPct = Math.round((ev.bearerEnergyRecoveryRateBonus ?? 0) * 100);
    const ecbPct = Math.round((ev.ecbScale ?? 0) * 100);
    if (ev.isRetroactive) {
      chiefTipLines.push(
        t('resourceHud.chiefTipRefundRetro', {
          frame: ev.abs_f,
          delayF: ev.retroactiveDelayF ?? 0,
          winF: ev.retroactiveWindowF ?? 6,
          source: sourceName,
          actor: actorName,
          applied: formatNum(ev.appliedAmount),
          cost: formatNum(ev.ultCost ?? 0),
          bonusPct,
          ecbPct,
        })
      );
    } else {
      chiefTipLines.push(
        t('resourceHud.chiefTipRefundDirect', {
          frame: ev.abs_f,
          source: sourceName,
          actor: actorName,
          applied: formatNum(ev.appliedAmount),
          cost: formatNum(ev.ultCost ?? 0),
          bonusPct,
          ecbPct,
        })
      );
    }
  }

  const primaryMistSummary = stripSummary.mistTriggers[0] ?? null;
  const moveHud = resolveStageMoveHudModel({
    stage: sim.stage,
    resourceSnapshot: snapshot,
    locale,
  });
  const moveTipLines: string[] = [];
  if (moveHud.hasMoveLimit && moveHud.remainingMoves !== null && moveHud.maxMoves !== null) {
    moveTipLines.push(
      t('board.moveBadgeRemaining', {
        remaining: moveHud.remainingMoves,
        max: moveHud.maxMoves,
      })
    );
    moveTipLines.push(t('board.moveBadgeUsed', { used: moveHud.usedMoves }));
    if (moveHud.recoveredMoves > 0) {
      moveTipLines.push(t('board.moveBadgeRecovered', { recovered: moveHud.recoveredMoves }));
    }
    if (moveHud.isExhausted) {
      moveTipLines.push(t('board.moveBadgeExhausted'));
    }
    for (const ev of moveHud.recentRecoveryEvents) {
      const sourceText = ev.label
        ? resolveText(ev.label, ev.sourceId)
        : ev.sourceUnitId
          ? resolveActorName(sim.dataset, ev.sourceUnitId, locale)
          : ev.sourceId;
      moveTipLines.push(
        t('board.moveBadgeRecoveryEvent', {
          frame: ev.abs_f,
          applied: ev.appliedAmount,
          source: sourceText,
        })
      );
    }
  }

  return (
    <div
      className={`resource-hud${expanded ? ' is-expanded' : ' is-collapsed'}`}
      aria-label={t('resourceHud.aria')}
    >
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
          <span className="resource-hud-title">{t('resourceHud.detailTitle')}</span>
        </button>

        {/* 1行サマリ要約バッジ（残移動回数・移動制限・『晴れ空の霧』・返還・召喚消滅・警告のみ控えめに常時表示） */}
        {moveHud.hasMoveLimit && moveHud.remainingMoves !== null && moveHud.maxMoves !== null && (
          <span
            className={`resource-hud-summary-chip ${
              moveHud.isExhausted ? 'is-violation' : moveHud.isLow ? 'is-shortfall' : 'is-move'
            }`}
            {...tooltip.bind({
              title: t('board.moveBadgeTipTitle'),
              lines: moveTipLines,
              badge: `${moveHud.remainingMoves}/${moveHud.maxMoves}`,
              accent: moveHud.isExhausted ? 'dmg' : moveHud.isLow ? 'amber' : 'cyan',
            })}
          >
            {t('resourceHud.movesSummaryChip', {
              remaining: moveHud.remainingMoves,
              max: moveHud.maxMoves,
            })}
          </span>
        )}

        {moveHud.hasRestriction && moveHud.restrictionShortLabel && moveHud.moveRestriction && (
          <span
            className={`resource-hud-summary-chip ${
              stripSummary.hasMoveRestrictionViolation ? 'is-violation' : 'is-move-restrict'
            }`}
            {...tooltip.bind({
              title: t('board.moveRestrictTipTitle'),
              lines: [
                t('board.moveRestrictTipArea', {
                  area: moveHud.restrictionAreaLabel ?? moveHud.restrictionShortLabel,
                }),
                t('board.moveRestrictTipAnchor', {
                  anchor: formatMoveRestrictionAnchorLabel(moveHud.moveRestriction.anchor, locale),
                }),
                t('board.moveRestrictTipDesc'),
              ],
              accent: 'amber',
            })}
          >
            {t('resourceHud.moveRestrictSummaryChip', {
              label: moveHud.restrictionShortLabel,
            })}
          </span>
        )}

        {primaryMistSummary && (
          <span
            className="resource-hud-summary-chip is-mist"
            {...tooltip.bind({
              title: resolveText(
                sim.dataset.crimebrands[primaryMistSummary.crimebrandId]?.name,
                primaryMistSummary.crimebrandId
              ),
              lines: stripSummary.mistTriggers.map((m) => {
                const holderName = resolveActorName(sim.dataset, m.unitId, locale);
                return `${holderName}: ${formatNum(m.accumulated)}/${formatNum(m.threshold)} (${m.triggerCount}x${
                  m.remainingCooldownF > 0
                    ? ` / CT ${(m.remainingCooldownF / Math.max(1, snapshot.fps)).toFixed(1)}s`
                    : ''
                })`;
              }),
              accent: 'violet',
            })}
          >
            {primaryMistSummary.remainingCooldownF > 0
              ? t('resourceHud.summaryMistCdChip', {
                  sec: (primaryMistSummary.remainingCooldownF / Math.max(1, snapshot.fps)).toFixed(1),
                })
              : t('resourceHud.summaryMistChip', {
                  acc: Math.floor(primaryMistSummary.accumulated),
                  th: primaryMistSummary.threshold,
                })}
          </span>
        )}

        {stripSummary.activeRefundChargeCount > 0 && (
          <span
            className="resource-hud-summary-chip is-refund"
            {...tooltip.bind({
              title: t('resourceHud.chiefTipTitle', { potestas: potestasName }),
              lines: chiefTipLines,
              accent: 'emerald',
            })}
          >
            {t('resourceHud.summaryRefundActiveChip', {
              count: stripSummary.activeRefundChargeCount,
            })}
          </span>
        )}

        {stripSummary.activeRefundChargeCount === 0 && stripSummary.refundEventCount > 0 && (
          <span
            className="resource-hud-summary-chip is-refund"
            {...tooltip.bind({
              title: t('resourceHud.chiefTipTitle', { potestas: potestasName }),
              lines: chiefTipLines,
              accent: 'emerald',
            })}
          >
            {t('resourceHud.summaryRefundCountChip', {
              count: stripSummary.refundEventCount,
            })}
          </span>
        )}

        {stripSummary.coreBreakRefundCount > 0 && (
          <span
            className="resource-hud-summary-chip is-refund"
            {...tooltip.bind({
              title: t('resourceHud.coreBreakRefundSummaryTitle'),
              lines: snapshot.gainEventsUpToFrame
                .filter((ev) => ev.kind === 'core_break_refund')
                .slice(-4)
                .map((ev) =>
                  t('resourceHud.unitTipCoreBreakRefundEvent', {
                    frame: ev.abs_f,
                    applied: formatNum(ev.appliedAmount),
                    amount: formatNum(ev.amount),
                  })
                ),
              accent: 'emerald',
            })}
          >
            {t('resourceHud.summaryCoreBreakRefundChip', {
              count: stripSummary.coreBreakRefundCount,
            })}
          </span>
        )}

        {stripSummary.cancelledSummonCount > 0 && (
          <span className="resource-hud-summary-chip is-violation">
            {t('resourceHud.summarySummonLostChip', {
              count: stripSummary.cancelledSummonCount,
            })}
          </span>
        )}

        {anyViolation && (
          <span className="resource-hud-summary-chip is-violation">
            {t('resourceHud.summaryViolationChip')}
          </span>
        )}

        {!expanded &&
          !moveHud.hasMoveLimit &&
          !moveHud.hasRestriction &&
          !primaryMistSummary &&
          stripSummary.activeRefundChargeCount === 0 &&
          stripSummary.refundEventCount === 0 &&
          stripSummary.coreBreakRefundCount === 0 &&
          stripSummary.cancelledSummonCount === 0 &&
          !anyViolation && (
            <span className="resource-hud-collapsed-hint">{t('resourceHud.collapsedHint')}</span>
          )}
      </div>

      {expanded && (
        <div className="resource-hud-expanded-body">
          <div className="resource-hud-detail-chief-row">
            {/* 局長 EG バッジ（展開時詳細表示） */}
            <span
              className="resource-hud-chief-pill"
              {...tooltip.bind({
                title: t('resourceHud.chiefTipTitle', { potestas: potestasName }),
                lines: chiefTipLines,
                badge: potestasName,
                accent: 'cyan',
              })}
            >
              <span className="resource-hud-chief-label">{t('resourceHud.chiefLabel')}</span>
              <strong className="resource-hud-chief-val">
                {formatNum(snapshot.chiefEnergy)}/{snapshot.chiefMaxEnergy}
              </strong>
            </span>

            {/* ステージ残移動回数・制限詳細（設定ステージのみ展開表示） */}
            {(moveHud.hasMoveLimit || moveHud.hasRestriction) && (
              <span
                className={`resource-hud-chief-pill resource-hud-move-pill${
                  moveHud.isExhausted ? ' is-exhausted' : moveHud.isLow ? ' is-low' : ''
                }`}
                {...tooltip.bind({
                  title: t('board.moveBadgeTipTitle'),
                  lines:
                    moveTipLines.length > 0
                      ? moveTipLines
                      : [t('resourceHud.movesUnlimited')],
                  accent: moveHud.isExhausted ? 'dmg' : moveHud.isLow ? 'amber' : 'cyan',
                })}
              >
                <span className="resource-hud-chief-label">{t('resourceHud.movesLabel')}</span>
                <strong className="resource-hud-chief-val">
                  {moveHud.hasMoveLimit &&
                  moveHud.remainingMoves !== null &&
                  moveHud.maxMoves !== null
                    ? `${moveHud.remainingMoves}/${moveHud.maxMoves}`
                    : '∞'}
                </strong>
                {moveHud.hasRestriction && moveHud.moveRestriction && (
                  <span className="resource-hud-move-restrict-tag">
                    {formatMoveRestrictionShortLabel(moveHud.moveRestriction.area, locale)}
                  </span>
                )}
              </span>
            )}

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
          </div>

          {unitList.length > 0 && (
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
            if (unit.resource === 'energy' && unit.maxCharges > 1) {
              tipLines.push(
                t('resourceHud.unitTipCharges', {
                  avail: unit.chargesAvailable,
                  max: unit.maxCharges,
                  cost: formatNum(unit.chargeCost),
                  cap: formatNum(unit.max),
                })
              );
            }
            if (unit.overflowCollector) {
              if (unit.overflowCollector.disabledBySummonCancel) {
                tipLines.push(
                  t('resourceHud.unitTipOverflowPoolDisabled', {
                    max: formatNum(unit.overflowCollector.maxStorage),
                  })
                );
              } else {
                tipLines.push(
                  t('resourceHud.unitTipOverflowPool', {
                    stored: unit.overflowCollector.stored.toFixed(1),
                    max: formatNum(unit.overflowCollector.maxStorage),
                    pct: Math.round(unit.overflowCollector.convertRatio * 100),
                    cap: formatNum(unit.overflowCollector.maxCollectPerSec),
                    raw: formatNum(unit.overflowCollector.totalCollectedRaw),
                    rel: formatNum(unit.overflowCollector.totalReleased),
                  })
                );
              }
            }
            if (unit.openingSummonCancelled) {
              const summonLabel = resolveText(
                unit.openingSummonCancelled.summonName,
                unit.openingSummonCancelled.summonId
              );
              tipLines.push(
                t('resourceHud.unitTipSummonCancelled', {
                  summon: summonLabel,
                  movedF: unit.openingSummonCancelled.cancelledAtF,
                  cancelUntilF: unit.openingSummonCancelled.cancelUntilF,
                })
              );
            }
            const unitEnergySupplyEvents = snapshot.gainEventsUpToFrame.filter(
              (ev) =>
                ev.kind === 'effect_energy' &&
                ev.sourceUnitId === unit.unitId &&
                ev.targetUnitId !== unit.unitId
            );
            for (const ev of unitEnergySupplyEvents.slice(-3)) {
              const targetLabel = resolveActorName(sim.dataset, ev.targetUnitId, locale);
              tipLines.push(
                t('resourceHud.unitTipEnergySupplyEvent', {
                  frame: ev.abs_f,
                  target: targetLabel,
                  applied: formatNum(ev.appliedAmount),
                  base: formatNum(ev.baseAmount ?? ev.amount),
                  overflow: formatNum(ev.overflowReleased ?? 0),
                })
              );
            }
            if (unit.resource === 'energy' || unit.overlimitGainPerSec > 0) {
              if (unit.resource === 'energy' && unit.passiveEnergyRegenPerSec === 0) {
                tipLines.push(
                  unit.energyGainOnNormalAttack > 0
                    ? t('resourceHud.unitTipAttackRegen', {
                        gain: formatNum(unit.energyGainOnNormalAttack),
                      })
                    : t('resourceHud.unitTipNoPassiveRegen')
                );
              } else {
                tipLines.push(
                  t('resourceHud.unitTipRegen', {
                    regen: unit.energyRegenMultiplier.toFixed(2),
                  })
                );
              }
            }
            const unitNormalAttackGainEvents = snapshot.gainEventsUpToFrame.filter(
              (ev) => ev.kind === 'normal_attack_energy' && ev.targetUnitId === unit.unitId
            );
            if (unitNormalAttackGainEvents.length > 0) {
              const totalApplied = unitNormalAttackGainEvents.reduce(
                (acc, ev) => acc + ev.appliedAmount,
                0
              );
              tipLines.push(
                t('resourceHud.unitTipNormalAttackGainTotal', {
                  count: unitNormalAttackGainEvents.length,
                  applied: formatNum(totalApplied),
                })
              );
            }
            const unitCoreBreakRefundEvents = snapshot.gainEventsUpToFrame.filter(
              (ev) => ev.kind === 'core_break_refund' && ev.targetUnitId === unit.unitId
            );
            for (const ev of unitCoreBreakRefundEvents.slice(-3)) {
              tipLines.push(
                t('resourceHud.unitTipCoreBreakRefundEvent', {
                  frame: ev.abs_f,
                  applied: formatNum(ev.appliedAmount),
                  amount: formatNum(ev.amount),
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
            for (const trig of unit.overlimitCrimebrandTriggers) {
              const cb = sim.dataset.crimebrands[trig.crimebrandId];
              const cbName = resolveText(cb?.name, trig.crimebrandId);
              const scopeLabel =
                trig.scope === 'self'
                  ? t('resourceHud.overlimitScopeSelf')
                  : t('resourceHud.overlimitScopeTeam');
              tipLines.push(
                t('resourceHud.unitTipOverlimitCbLine', {
                  cb: cbName,
                  scope: scopeLabel,
                  acc: formatNum(trig.accumulated),
                  th: formatNum(trig.threshold),
                  gain: formatNum(trig.energyGain),
                  count: trig.triggerCount,
                })
              );
              if (trig.remainingCooldownF > 0) {
                tipLines.push(
                  t('resourceHud.unitTipOverlimitCbCd', {
                    remF: trig.remainingCooldownF,
                    remSec: (trig.remainingCooldownF / Math.max(1, snapshot.fps)).toFixed(1),
                    cdF: trig.cooldownF,
                  })
                );
              }
            }
            const unitOverlimitEvents = snapshot.gainEventsUpToFrame.filter(
              (ev) => ev.kind === 'overlimit_crimebrand' && ev.targetUnitId === unit.unitId
            );
            for (const ev of unitOverlimitEvents.slice(-3)) {
              const cb = ev.crimebrandId ? sim.dataset.crimebrands[ev.crimebrandId] : undefined;
              const cbName = resolveText(cb?.name, ev.crimebrandId ?? 'crimebrand');
              tipLines.push(
                t('resourceHud.unitTipOverlimitCbEvent', {
                  cb: cbName,
                  frame: ev.abs_f,
                  applied: formatNum(ev.appliedAmount),
                  amount: formatNum(ev.amount),
                })
              );
            }
            const activeCharge = snapshot.activeUltRefundCharges.find(
              (c) => c.bearerId === unit.unitId
            );
            if (activeCharge) {
              tipLines.push(
                t('resourceHud.unitTipRefundCharge', {
                  rem: activeCharge.remainingCharges,
                  max: activeCharge.maxCharges,
                  remF: activeCharge.remainingDurationF,
                  bonusPct: Math.round(activeCharge.bearerEnergyRecoveryRateBonus * 100),
                  ecbPct: Math.round(activeCharge.ecbScale * 100),
                })
              );
            }
            const unitRefundEvents = snapshot.gainEventsUpToFrame.filter(
              (ev) =>
                ev.kind === 'ult_energy_refund' &&
                (ev.sourceUnitId === unit.unitId ||
                  ev.targetUnitId === unit.unitId ||
                  ev.triggerActorId === unit.unitId)
            );
            for (const ev of unitRefundEvents.slice(-3)) {
              const targetLabel =
                ev.targetUnitId === 'chief'
                  ? t('resourceHud.chiefLabel')
                  : resolveActorName(sim.dataset, ev.targetUnitId, locale);
              const bonusPct = Math.round((ev.bearerEnergyRecoveryRateBonus ?? 0) * 100);
              const ecbPct = Math.round((ev.ecbScale ?? 0) * 100);
              if (ev.isRetroactive) {
                tipLines.push(
                  t('resourceHud.unitTipRefundEventRetro', {
                    frame: ev.abs_f,
                    delayF: ev.retroactiveDelayF ?? 0,
                    winF: ev.retroactiveWindowF ?? 6,
                    target: targetLabel,
                    resource: resolveResourceShortName(ev.resource),
                    applied: formatNum(ev.appliedAmount),
                    cost: formatNum(ev.ultCost ?? 0),
                    bonusPct,
                    ecbPct,
                  })
                );
              } else {
                tipLines.push(
                  t('resourceHud.unitTipRefundEventDirect', {
                    frame: ev.abs_f,
                    target: targetLabel,
                    resource: resolveResourceShortName(ev.resource),
                    applied: formatNum(ev.appliedAmount),
                    cost: formatNum(ev.ultCost ?? 0),
                    bonusPct,
                    ecbPct,
                  })
                );
              }
            }
            const latestRetroAtFrame = snapshot.gainEventsAtFrame.find(
              (ev) =>
                ev.kind === 'ult_energy_refund' &&
                ev.isRetroactive === true &&
                (ev.sourceUnitId === unit.unitId || ev.targetUnitId === unit.unitId)
            );
            const primaryOverlimitTrigger = unit.overlimitCrimebrandTriggers[0] ?? null;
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

            const chipClass = [
              'resource-hud-unit-chip',
              unit.hasViolationUpToFrame ? 'is-violation' : '',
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
                  accent: unit.hasViolationUpToFrame ? 'dmg' : 'cyan',
                })}
              >
                <span className="resource-hud-unit-name">{unitName}</span>
                <span className="resource-hud-unit-val">{resolveUnitResourceShort(unit)}</span>
                {unit.resource === 'energy' && unit.maxCharges > 1 && (
                  <span className="resource-hud-charge-tag">
                    {t('resourceHud.chargeTag', {
                      avail: unit.chargesAvailable,
                      max: unit.maxCharges,
                    })}
                  </span>
                )}
                {unit.overflowCollector && (
                  <span
                    className={`resource-hud-pool-tag${
                      unit.overflowCollector.disabledBySummonCancel ? ' is-disabled' : ''
                    }`}
                  >
                    {unit.overflowCollector.disabledBySummonCancel
                      ? t('resourceHud.overflowPoolDisabledTag')
                      : t('resourceHud.overflowPoolTag', {
                          stored: unit.overflowCollector.stored.toFixed(1),
                          max: formatNum(unit.overflowCollector.maxStorage),
                        })}
                  </span>
                )}
                {unit.openingSummonCancelled && (
                  <span className="resource-hud-summon-lost-tag">
                    {t('resourceHud.summonCancelledTag', {
                      summon: resolveText(
                        unit.openingSummonCancelled.summonName,
                        unit.openingSummonCancelled.summonId
                      ),
                    })}
                  </span>
                )}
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
                {activeCharge && (
                  <span className="resource-hud-refund-tag">
                    {t('resourceHud.refundReadyTag', {
                      rem: activeCharge.remainingCharges,
                      max: activeCharge.maxCharges,
                    })}
                  </span>
                )}
                {latestRetroAtFrame && (
                  <span className="resource-hud-retro-tag">
                    {t('resourceHud.retroTag', {
                      delayF: latestRetroAtFrame.retroactiveDelayF ?? 0,
                    })}
                  </span>
                )}
                {primaryOverlimitTrigger && (
                  <span className="resource-hud-mist-tag">
                    {t('resourceHud.mistTag', {
                      acc: Math.floor(primaryOverlimitTrigger.accumulated),
                      th: primaryOverlimitTrigger.threshold,
                    })}
                  </span>
                )}
              </span>
            );
          })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
