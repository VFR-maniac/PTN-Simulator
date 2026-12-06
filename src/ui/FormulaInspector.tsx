// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  buildBreakdownCausalTimeline,
  compareTimePoint,
  type BattleSnapshot,
  type EnemyDamageSummary,
  type SimulationTimeline,
} from '../engine/index.ts';
import { getCombineLabel, resolveMarkLabel } from '../i18n/index.ts';
import { useLocale } from '../i18n/LocaleContext.tsx';
import type {
  CritEligibilityReason,
  CritEvalMode,
  DamageBreakdown,
  VerificationItem,
} from '../schema/index.ts';
import { BreakdownCausalTimeline } from './BreakdownCausalTimeline.tsx';
import { formatShortTime } from './playback.ts';
import { SameFrameHitSwitcher } from './SameFrameHitSwitcher.tsx';
import { useTooltip } from './TooltipLayer.tsx';
import {
  copyVerificationReportTemplate,
  formatBreakdownVerificationBadgeText,
  formatVerificationCompactMark,
  formatVerificationTooltipLines,
  getVerificationCategoryLabel,
  getVerificationStatusLabel,
  type VerificationModalOpenOptions,
} from './verification_ui.ts';
import {
  MOBILE_VIRTUAL_DEF_PRESETS,
  MOBILE_VIRTUAL_DEF_STEP,
  stepVirtualDefenseValue,
  type ViewportLayoutMode,
} from './viewport_layout.ts';
import type {
  CausalNodeHoverFocus,
  CommandCausalIndex,
  DamageActionOption,
  DamageDisplayMode,
  EvalMomentMode,
  FormulaHoverFocus,
  ResolveSameFrameHitSelectionResult,
  SameFrameDamageHitOption,
  TimeDisplayMode,
  UiScale,
} from './types.ts';
import {
  formatCompactCausalTime,
  formatEnemySelectOptionLabel,
  formatEstimatedDamage,
  formatMultiplier,
  formatPctSigned,
  getTendencyColor,
  resolveActionLabel,
  resolveActorName,
} from './view_helpers.ts';

const VIRTUAL_DEF_PRESETS = [400, 600, 800, 1000] as const;

function formatProbPct(prob: number): string {
  const pct = prob * 100;
  if (pct > 0 && pct < 0.01) return '<0.01';
  if (pct < 1) return pct.toFixed(2);
  return pct.toFixed(1);
}

function formatAttempts(attempts: number | null): string {
  if (attempts === null || !Number.isFinite(attempts)) return '∞';
  if (attempts >= 100) return Math.round(attempts).toLocaleString();
  if (Number.isInteger(attempts)) return String(attempts);
  return attempts.toFixed(1);
}

export interface FormulaInspectorProps {
  sim: SimulationTimeline;
  evalSnapshot: BattleSnapshot;
  causalIndex: CommandCausalIndex;
  breakdown: DamageBreakdown | null;
  enemyDamageSummary: EnemyDamageSummary | null;
  absF: number;
  subF: number;
  timeDisplayMode: TimeDisplayMode;
  uiScale: UiScale;
  selectedEnemyId: string;
  onSelectEnemy: (enemyId: string) => void;
  onJumpToHit: (absF: number, subF: number, enemyId: string, hitKey?: string) => void;
  onSeek: (absF: number, subF: number) => void;
  sameFrameHitSelection?: ResolveSameFrameHitSelectionResult;
  onSelectSameFrameHit?: (hit: SameFrameDamageHitOption) => void;
  availableActions: readonly DamageActionOption[];
  activeCasterId: string;
  activeActionId: string;
  activeCommandId?: string;
  activeEventId?: string;
  activeSeq?: number;
  isManualAction: boolean;
  isAutoHit: boolean;
  onSelectManualAction: (casterId: string, actionId: string) => void;
  onResetAutoAction: () => void;
  evalMomentMode: EvalMomentMode;
  evalMomentLabel: string;
  onChangeEvalMomentMode: (mode: EvalMomentMode) => void;
  hoveredSourceUnitId: string | null;
  onHoverSource: (unitId: string | null) => void;
  hoveredCommandId: string | null;
  onHoverCommand: (commandId: string | null) => void;
  damageDisplayMode?: DamageDisplayMode;
  enemyDefOverride?: number | null;
  enemyMdfOverride?: number | null;
  onChangeEnemyDefOverride?: (val: number | null) => void;
  onChangeEnemyMdfOverride?: (val: number | null) => void;
  includeSlotStats?: boolean;
  onChangeIncludeSlotStats?: (enabled: boolean) => void;
  critMode?: CritEvalMode;
  onChangeCritMode?: (mode: CritEvalMode) => void;
  onOpenCrimebrandFinderForHit?: (params: {
    unitId: string;
    enemyId: string;
    absF: number;
    subF: number;
    casterId: string;
    actionId: string;
    commandId?: string;
    stepIndex?: number;
    maxPriority?: number;
  }) => void;
  onOpenVerificationModal?: (options?: VerificationModalOpenOptions) => void;
  viewportMode?: ViewportLayoutMode;
}

export function FormulaInspector({
  sim,
  evalSnapshot,
  causalIndex,
  breakdown,
  enemyDamageSummary,
  absF,
  subF,
  timeDisplayMode,
  uiScale,
  selectedEnemyId,
  onSelectEnemy,
  onJumpToHit,
  onSeek,
  sameFrameHitSelection,
  onSelectSameFrameHit,
  availableActions,
  activeCasterId,
  activeActionId,
  activeCommandId,
  activeEventId,
  activeSeq,
  isManualAction,
  isAutoHit,
  onSelectManualAction,
  onResetAutoAction,
  evalMomentMode,
  evalMomentLabel,
  onChangeEvalMomentMode,
  hoveredSourceUnitId,
  onHoverSource,
  hoveredCommandId,
  onHoverCommand,
  damageDisplayMode = 'multiplier',
  enemyDefOverride = null,
  enemyMdfOverride = null,
  onChangeEnemyDefOverride,
  onChangeEnemyMdfOverride,
  includeSlotStats = true,
  onChangeIncludeSlotStats,
  critMode = 'expected',
  onChangeCritMode,
  onOpenCrimebrandFinderForHit,
  onOpenVerificationModal,
  viewportMode = 'desktop',
}: FormulaInspectorProps) {
  const { locale, t, resolveText } = useLocale();
  const isMobileViewport = viewportMode !== 'desktop';
  // 空バケットは初期折りたたみ、エントリ有りバケットは初期展開（ユーザー手動切替を保持）
  const [collapsedMap, setCollapsedMap] = useState<Record<string, boolean>>({});
  const [hoveredFormulaFocus, setHoveredFormulaFocus] = useState<FormulaHoverFocus | null>(null);
  const [hoveredCausalFocus, setHoveredCausalFocus] = useState<CausalNodeHoverFocus | null>(null);
  const [verificationOpen, setVerificationOpen] = useState<boolean>(true);
  const [copiedVerifKey, setCopiedVerifKey] = useState<string | null>(null);
  const copyVerifTimerRef = useRef<number | null>(null);
  const tooltip = useTooltip();

  useEffect(() => {
    return () => {
      if (copyVerifTimerRef.current !== null) {
        window.clearTimeout(copyVerifTimerRef.current);
        copyVerifTimerRef.current = null;
      }
    };
  }, []);

  const handleCopyVerificationReport = async (item: VerificationItem) => {
    const res = await copyVerificationReportTemplate(item, locale);
    if (!res.ok) return;
    setCopiedVerifKey(item.itemKey);
    if (copyVerifTimerRef.current !== null) {
      window.clearTimeout(copyVerifTimerRef.current);
    }
    copyVerifTimerRef.current = window.setTimeout(() => {
      setCopiedVerifKey((prev) => (prev === item.itemKey ? null : prev));
      copyVerifTimerRef.current = null;
    }, 1800);
  };

  const causalTimeline = useMemo(() => {
    if (!breakdown) return null;
    const resolvedEvalMaxPriority =
      evalMomentMode === 'frame_end'
        ? Number.MAX_SAFE_INTEGER
        : (breakdown.evalMaxPriority ?? evalSnapshot.maxPriority);
    return buildBreakdownCausalTimeline(sim, sim.dataset.rules, sim.dataset, breakdown, {
      eventId: isManualAction ? undefined : activeEventId,
      commandId: isManualAction ? undefined : activeCommandId,
      seq: isManualAction ? undefined : activeSeq,
      evalMaxPriority: resolvedEvalMaxPriority,
      locale,
    });
  }, [
    sim,
    breakdown,
    isManualAction,
    activeEventId,
    activeCommandId,
    activeSeq,
    evalMomentMode,
    evalSnapshot.maxPriority,
    locale,
  ]);

  const breakdownEnemyId = breakdown?.targetEnemyId ?? selectedEnemyId;
  const enemySnap = evalSnapshot.enemies[breakdownEnemyId] ?? evalSnapshot.enemies[selectedEnemyId];
  const currentActionKey = `${activeCasterId}::${activeActionId}`;
  const currentFrameHits = enemyDamageSummary?.hitsAtCurrentFrame ?? [];
  const currentFrameDelta = currentFrameHits.reduce((acc, h) => acc + h.effectiveMultiplier, 0);
  const currentFrameEstDelta = currentFrameHits.reduce(
    (acc, h) => acc + (h.estimatedDamage ?? 0),
    0
  );
  const hasCurrentFrameEstDelta = currentFrameHits.some((h) => h.estimatedDamage !== null);
  const allEnemyHits = enemyDamageSummary?.allHits ?? [];
  const totalTimelineMult = allEnemyHits.reduce((acc, h) => acc + h.effectiveMultiplier, 0);
  const hasResolvedEnemyStats =
    enemySnap?.stats !== undefined &&
    enemySnap.stats.hp !== null &&
    enemySnap.stats.def !== null &&
    enemySnap.stats.mdf !== null;
  const statCtx = breakdown?.statContext ?? null;
  const critCtx = breakdown?.critContext ?? null;
  const enemyCritSummary = enemyDamageSummary?.critSummary ?? null;

  const getCritReasonLabel = (reason: CritEligibilityReason): string => {
    switch (reason) {
      case 'normal_default':
        return t('formula.critReasonNormalDefault');
      case 'action_allowed':
        return t('formula.critReasonActionAllowed');
      case 'skill_crit_enabled':
        return t('formula.critReasonSkillUnlocked');
      case 'guaranteed_crit':
        return t('formula.critReasonGuaranteed');
      case 'skill_default_disabled':
        return t('formula.critReasonSkillDisabled');
      case 'periodic_dot_disabled':
        return t('formula.critReasonDotDisabled');
      case 'forbidden':
        return t('formula.critReasonForbidden');
    }
  };

  const getCritModeLabel = (mode: CritEvalMode): string => {
    if (mode === 'guaranteed') return t('crit.modeGuaranteed');
    if (mode === 'all_crit') return t('crit.modeAllCrit');
    return t('crit.modeExpected');
  };

  const toggleBucket = (bucketId: string, currentlyOpen: boolean) => {
    setCollapsedMap((prev) => ({ ...prev, [bucketId]: currentlyOpen }));
  };

  // 全ヒット履歴に累積推移を付与（現在F以前は点灯、未来Fは薄字予定表示）
  let runningMult = 0;
  const hitHistoryRows = allEnemyHits.map((hit) => {
    runningMult += hit.effectiveMultiplier;
    const cmp = compareTimePoint({ abs_f: hit.absF, sub_f: hit.subF }, { abs_f: absF, sub_f: subF });
    return {
      hit,
      cumulativeAfter: runningMult,
      isCurrent: cmp === 0,
      isFuture: cmp > 0,
    };
  });

  return (
    <div>
      {/* 試算対象コントロール */}
      <div className="formula-controls">
        <div className="formula-control-row">
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', flex: '1 1 140px' }}>
            <span className="pane-subtitle">{t('formula.targetEnemy')}</span>
            <select
              className="ui-select"
              style={{ flex: 1, maxWidth: 'none' }}
              aria-label={t('formula.targetEnemyAria')}
              value={selectedEnemyId}
              onChange={(e) => onSelectEnemy(e.target.value)}
            >
              {sim.stage.enemies.map((e) => (
                <option key={e.instance_id} value={e.instance_id}>
                  {formatEnemySelectOptionLabel(sim, e, locale)}
                </option>
              ))}
            </select>
          </label>
          {enemySnap && (
            <div className="header-group">
              <span
                className={`badge ${
                  enemySnap.coreState === 'broken'
                    ? 'badge-info'
                    : enemySnap.coreState === 'exposed'
                      ? 'badge-warning'
                      : 'badge-muted'
                }`}
              >
                {enemySnap.coreState === 'broken'
                  ? t('formula.coreBroken', { frames: enemySnap.breakRemainingF })
                  : enemySnap.coreState === 'exposed'
                    ? t('formula.coreExposed', { cores: enemySnap.currentCores })
                    : enemySnap.hasCore
                      ? t('formula.coreHidden')
                      : t('formula.coreNone')}
              </span>
              {Object.values(enemySnap.marks).map((mk) => (
                <span key={mk.tag} className="badge badge-info">
                  {resolveMarkLabel(mk.tag, locale, sim.dataset.rules.mark_labels)} ×{mk.stacks}
                </span>
              ))}
            </div>
          )}
        </div>

        <div className="formula-control-row">
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', flex: '1 1 200px' }}>
            <span className="pane-subtitle">{t('formula.testAction')}</span>
            <select
              className="ui-select"
              style={{ flex: 1, maxWidth: 'none' }}
              aria-label={t('formula.testActionAria')}
              value={currentActionKey}
              onChange={(e) => {
                const [casterId, actionId] = e.target.value.split('::');
                if (casterId && actionId) {
                  onSelectManualAction(casterId, actionId);
                }
              }}
            >
              {availableActions.map((opt) => (
                <option key={`${opt.casterId}::${opt.actionId}`} value={`${opt.casterId}::${opt.actionId}`}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>
          {isManualAction ? (
            <button type="button" className="btn btn-sm btn-warn" onClick={onResetAutoAction}>
              {t('formula.manualResetBtn')}
            </button>
          ) : (
            <span className={`badge ${isAutoHit ? 'badge-success' : 'badge-muted'}`}>
              {isAutoHit ? t('formula.autoFocusBadge') : t('formula.standbyBadge')}
            </span>
          )}
        </div>

        <div className="formula-control-row" style={{ justifyContent: 'space-between' }}>
          <div className="segmented" role="group" aria-label={t('formula.evalMomentAria')}>
            <button
              type="button"
              className={`segmented-btn${evalMomentMode === 'auto' ? ' active' : ''}`}
              onClick={() => onChangeEvalMomentMode('auto')}
              {...tooltip.bind({
                title: t('formula.evalAutoTipTitle'),
                lines: [t('formula.evalAutoTipLine1'), t('formula.evalAutoTipLine2')],
                accent: 'cyan',
              })}
            >
              {t('formula.evalAuto')}
            </button>
            <button
              type="button"
              className={`segmented-btn${evalMomentMode === 'hit_pri20' ? ' active' : ''}`}
              onClick={() => onChangeEvalMomentMode('hit_pri20')}
              {...tooltip.bind({
                title: t('formula.evalHitTipTitle'),
                lines: [t('formula.evalHitTipLine')],
                accent: 'amber',
              })}
            >
              {t('formula.evalHit')}
            </button>
            <button
              type="button"
              className={`segmented-btn${evalMomentMode === 'frame_end' ? ' active' : ''}`}
              onClick={() => onChangeEvalMomentMode('frame_end')}
              {...tooltip.bind({
                title: t('formula.evalEndTipTitle'),
                lines: [t('formula.evalEndTipLine')],
                accent: 'emerald',
              })}
            >
              {t('formula.evalEnd')}
            </button>
          </div>
          <span className="pane-subtitle">{evalMomentLabel}</span>
        </div>

        {/* 同フレーム同時発生ダメージの 1 クリックヒット切替ストリップ（2 件以上時のみ表示） */}
        {sameFrameHitSelection && onSelectSameFrameHit && (
          <SameFrameHitSwitcher
            sim={sim}
            selection={sameFrameHitSelection}
            isManualAction={isManualAction}
            timeDisplayMode={timeDisplayMode}
            damageDisplayMode={damageDisplayMode}
            variant="formula"
            onSelectHit={onSelectSameFrameHit}
            onHoverSource={onHoverSource}
            onHoverCommand={onHoverCommand}
          />
        )}

        {/* 仮想敵 DEF / MDF 試算バー ＆ 刻印部位ステ合算トグル */}
        {onChangeEnemyDefOverride && onChangeEnemyMdfOverride && (
          <div
            className="virtual-def-bar"
            {...tooltip.bind(
              {
                title: t('formula.virtualDefTipTitle'),
                lines: [t('formula.virtualDefTipLine')],
                accent: 'cyan',
              },
              { includeFocus: false }
            )}
          >
            <div className="virtual-def-row">
              <span className="pane-subtitle" style={{ fontWeight: 700 }}>
                {t('formula.virtualDefTitle')}
              </span>
              <div className="roster-quick-btns">
                <button
                  type="button"
                  className={`btn btn-sm roster-mini-btn${
                    enemyDefOverride === null && enemyMdfOverride === null ? ' btn-active' : ''
                  }`}
                  onClick={() => {
                    onChangeEnemyDefOverride(null);
                    onChangeEnemyMdfOverride(null);
                  }}
                >
                  {t('formula.virtualDefStageDefault')}
                </button>
                {(isMobileViewport ? MOBILE_VIRTUAL_DEF_PRESETS : VIRTUAL_DEF_PRESETS).map((v) => (
                  <button
                    key={v}
                    type="button"
                    className={`btn btn-sm roster-mini-btn${
                      enemyDefOverride === v && enemyMdfOverride === v ? ' btn-active' : ''
                    }`}
                    onClick={() => {
                      onChangeEnemyDefOverride(v);
                      onChangeEnemyMdfOverride(v);
                    }}
                  >
                    {v}
                  </button>
                ))}
              </div>
            </div>
            <div className="virtual-def-inputs">
              {isMobileViewport ? (
                <>
                  <div className="mobile-def-stepper-cell">
                    <span className="mobile-def-stepper-label">{t('formula.virtualDefLabel')}</span>
                    <div className="mobile-stepper-group">
                      <button
                        type="button"
                        className="btn btn-sm mobile-stepper-btn"
                        onClick={() =>
                          onChangeEnemyDefOverride(
                            stepVirtualDefenseValue(enemyDefOverride, -MOBILE_VIRTUAL_DEF_STEP)
                          )
                        }
                      >
                        -{MOBILE_VIRTUAL_DEF_STEP}
                      </button>
                      <span className="mobile-stepper-val">
                        {enemyDefOverride ??
                          (enemySnap?.stats?.def !== null && enemySnap?.stats?.def !== undefined
                            ? enemySnap.stats.def
                            : '0')}
                      </span>
                      <button
                        type="button"
                        className="btn btn-sm mobile-stepper-btn"
                        onClick={() =>
                          onChangeEnemyDefOverride(
                            stepVirtualDefenseValue(enemyDefOverride, MOBILE_VIRTUAL_DEF_STEP)
                          )
                        }
                      >
                        +{MOBILE_VIRTUAL_DEF_STEP}
                      </button>
                    </div>
                  </div>
                  <div className="mobile-def-stepper-cell">
                    <span className="mobile-def-stepper-label">{t('formula.virtualMdfLabel')}</span>
                    <div className="mobile-stepper-group">
                      <button
                        type="button"
                        className="btn btn-sm mobile-stepper-btn"
                        onClick={() =>
                          onChangeEnemyMdfOverride(
                            stepVirtualDefenseValue(enemyMdfOverride, -MOBILE_VIRTUAL_DEF_STEP)
                          )
                        }
                      >
                        -{MOBILE_VIRTUAL_DEF_STEP}
                      </button>
                      <span className="mobile-stepper-val">
                        {enemyMdfOverride ??
                          (enemySnap?.stats?.mdf !== null && enemySnap?.stats?.mdf !== undefined
                            ? enemySnap.stats.mdf
                            : '0')}
                      </span>
                      <button
                        type="button"
                        className="btn btn-sm mobile-stepper-btn"
                        onClick={() =>
                          onChangeEnemyMdfOverride(
                            stepVirtualDefenseValue(enemyMdfOverride, MOBILE_VIRTUAL_DEF_STEP)
                          )
                        }
                      >
                        +{MOBILE_VIRTUAL_DEF_STEP}
                      </button>
                    </div>
                  </div>
                </>
              ) : (
                <>
                  <label className="virtual-def-input-cell">
                    <span>{t('formula.virtualDefLabel')}</span>
                    <input
                      type="number"
                      className="ui-input virtual-def-num"
                      aria-label={t('formula.virtualDefLabel')}
                      min={0}
                      max={9999}
                      step={50}
                      placeholder={
                        enemySnap?.stats?.def !== null && enemySnap?.stats?.def !== undefined
                          ? String(enemySnap.stats.def)
                          : '0'
                      }
                      value={enemyDefOverride ?? ''}
                      onChange={(e) => {
                        const raw = e.target.value.trim();
                        if (raw === '') {
                          onChangeEnemyDefOverride(null);
                        } else {
                          const n = Number.parseInt(raw, 10);
                          if (Number.isFinite(n)) onChangeEnemyDefOverride(Math.max(0, n));
                        }
                      }}
                    />
                  </label>
                  <label className="virtual-def-input-cell">
                    <span>{t('formula.virtualMdfLabel')}</span>
                    <input
                      type="number"
                      className="ui-input virtual-def-num"
                      aria-label={t('formula.virtualMdfLabel')}
                      min={0}
                      max={9999}
                      step={50}
                      placeholder={
                        enemySnap?.stats?.mdf !== null && enemySnap?.stats?.mdf !== undefined
                          ? String(enemySnap.stats.mdf)
                          : '0'
                      }
                      value={enemyMdfOverride ?? ''}
                      onChange={(e) => {
                        const raw = e.target.value.trim();
                        if (raw === '') {
                          onChangeEnemyMdfOverride(null);
                        } else {
                          const n = Number.parseInt(raw, 10);
                          if (Number.isFinite(n)) onChangeEnemyMdfOverride(Math.max(0, n));
                        }
                      }}
                    />
                  </label>
                </>
              )}
              {(enemyDefOverride !== null || enemyMdfOverride !== null) && (
                <button
                  type="button"
                  className="btn btn-sm roster-mini-btn"
                  onClick={() => {
                    onChangeEnemyDefOverride(null);
                    onChangeEnemyMdfOverride(null);
                  }}
                >
                  {t('formula.virtualDefResetBtn')}
                </button>
              )}
              {onChangeIncludeSlotStats && (
                <label
                  className="virtual-def-slot-toggle"
                  {...tooltip.bind(
                    {
                      title: t('formula.includeSlotStatsTipTitle'),
                      lines: [t('formula.includeSlotStatsTipLine')],
                      accent: 'emerald',
                    },
                    { stopPropagation: true, includeFocus: false }
                  )}
                >
                  <input
                    type="checkbox"
                    checked={includeSlotStats}
                    onChange={(e) => onChangeIncludeSlotStats(e.target.checked)}
                  />
                  <span>{t('formula.includeSlotStatsLabel')}</span>
                </label>
              )}
            </div>
          </div>
        )}
      </div>

      {/* 選択敵の累積ダメージ集計パネル */}
      {enemyDamageSummary && (
        <div className="cum-panel" aria-label={t('formula.cumAria')}>
          <div className="cum-header">
            <div>
              <div className="pane-subtitle">
                {t('formula.cumTitle', { enemy: enemySnap?.name ?? selectedEnemyId })}
              </div>
              <div className="cum-main-row">
                <span className="cum-total-val">
                  {damageDisplayMode === 'estimated_damage' &&
                  enemyDamageSummary.estimatedDamage !== null
                    ? t('formula.cumEstTotalLabel', {
                        dmg: formatEstimatedDamage(enemyDamageSummary.estimatedDamage),
                        mult: enemyDamageSummary.totalEffectiveMultiplier.toFixed(2),
                      })
                    : enemyDamageSummary.estimatedDamage !== null
                      ? `${t('formula.cumTotalLabel', {
                          mult: enemyDamageSummary.totalEffectiveMultiplier.toFixed(2),
                        })} (${formatEstimatedDamage(enemyDamageSummary.estimatedDamage)})`
                      : t('formula.cumTotalLabel', {
                          mult: enemyDamageSummary.totalEffectiveMultiplier.toFixed(2),
                        })}
                </span>
                <span className="badge badge-dmg">{enemyDamageSummary.hitCount} Hit</span>
                {currentFrameHits.length > 0 && (
                  <span className="badge badge-dmg-mult">
                    {damageDisplayMode === 'estimated_damage' && hasCurrentFrameEstDelta
                      ? t('formula.cumCurrentFrameEstDelta', {
                          dmg: formatEstimatedDamage(currentFrameEstDelta),
                        })
                      : t('formula.cumCurrentFrameDelta', { delta: currentFrameDelta.toFixed(2) })}
                  </span>
                )}
              </div>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '2px' }}>
              <span className={`badge ${hasResolvedEnemyStats ? 'badge-success' : 'badge-warning'}`}>
                {hasResolvedEnemyStats
                  ? t('formula.cumModeEstimated')
                  : t('formula.cumModeMultiplierOnly')}
              </span>
              {allEnemyHits.length > 0 && (
                <span className="pane-subtitle">
                  {t('formula.cumTimelineTotal', {
                    mult: totalTimelineMult.toFixed(2),
                    hits: allEnemyHits.length,
                  })}
                </span>
              )}
            </div>
          </div>

          {/* 動的クリティカル評価サマリ帯（全クリ確率・目安試行回数・非確定全外れ確率・最低クリ率ヒット） */}
          {enemyCritSummary && allEnemyHits.length > 0 && (
            <div className="crit-prob-strip">
              <span
                className={`badge ${
                  critMode === 'all_crit'
                    ? 'badge-warning'
                    : critMode === 'guaranteed'
                      ? 'badge-info'
                      : 'badge-muted'
                }`}
              >
                {t('crit.modeLabel')}: {getCritModeLabel(critMode)}
              </span>
              {enemyCritSummary.critEligibleHitCount === 0 ? (
                <span className="pane-subtitle">{t('formula.critSummaryNoEligible')}</span>
              ) : critMode === 'all_crit' ? (
                <>
                  <strong className="crit-prob-main is-all-crit">
                    {t('formula.critSummaryAllCrit', {
                      pct: formatProbPct(enemyCritSummary.allCritProbability),
                    })}
                  </strong>
                  <span className="pane-subtitle">
                    {t('formula.critSummaryAllCritAttempts', {
                      attempts: formatAttempts(enemyCritSummary.expectedAllCritAttempts),
                    })}
                  </span>
                </>
              ) : critMode === 'guaranteed' ? (
                <>
                  {enemyCritSummary.uncertainCritHitCount > 0 ? (
                    <>
                      <strong className="crit-prob-main is-guaranteed">
                        {t('formula.critSummaryAllMiss', {
                          pct: formatProbPct(enemyCritSummary.allMissProbability),
                        })}
                      </strong>
                      {enemyCritSummary.guaranteedOrFullCritHitCount > 0 && (
                        <span className="pane-subtitle">
                          {t('formula.critSummaryAllMissWithGuaranteed', {
                            count: enemyCritSummary.guaranteedOrFullCritHitCount,
                          })}
                        </span>
                      )}
                    </>
                  ) : (
                    <strong className="crit-prob-main is-guaranteed">
                      {t('formula.critSummaryNoUncertainWithGuaranteed', {
                        count: enemyCritSummary.guaranteedOrFullCritHitCount,
                      })}
                    </strong>
                  )}
                </>
              ) : (
                <>
                  <span className="crit-prob-main">
                    {t('formula.critSummaryAllCrit', {
                      pct: formatProbPct(enemyCritSummary.allCritProbability),
                    })}
                  </span>
                  {enemyCritSummary.uncertainCritHitCount > 0 && (
                    <span className="pane-subtitle">
                      {t('formula.critSummaryAllCritAttempts', {
                        attempts: formatAttempts(enemyCritSummary.expectedAllCritAttempts),
                      })}
                    </span>
                  )}
                </>
              )}
              {enemyCritSummary.minCritRateHit && (
                <span className="pane-subtitle crit-prob-min-hit">
                  {t('formula.critSummaryMinHit', {
                    pct: formatProbPct(enemyCritSummary.minCritRateHit.effectiveCritRate),
                    actor: resolveActorName(
                      sim.dataset,
                      enemyCritSummary.minCritRateHit.casterId,
                      locale
                    ),
                    action: resolveActionLabel(
                      sim.dataset,
                      enemyCritSummary.minCritRateHit.casterId,
                      enemyCritSummary.minCritRateHit.actionId,
                      locale
                    ),
                    frame: enemyCritSummary.minCritRateHit.absF,
                  })}
                </span>
              )}
              {onChangeCritMode && (
                <div className="segmented crit-inline-seg" role="group" aria-label={t('crit.modeGroupAria')}>
                  {(
                    [
                      { id: 'expected', label: t('crit.modeExpected') },
                      { id: 'guaranteed', label: t('crit.modeGuaranteed') },
                      { id: 'all_crit', label: t('crit.modeAllCrit') },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      className={`segmented-btn${critMode === opt.id ? ' active' : ''}`}
                      aria-pressed={critMode === opt.id}
                      onClick={() => onChangeCritMode(opt.id)}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* 味方別ダメージ寄与バー */}
          <div className="cum-section">
            <div className="cum-section-title">{t('formula.contribTitle')}</div>
            {enemyDamageSummary.byCaster.length === 0 ? (
              <div className="pane-subtitle">{t('formula.contribEmpty')}</div>
            ) : (
              <div className="contrib-list">
                {enemyDamageSummary.byCaster.map((c) => {
                  const convict = sim.dataset.convicts[c.casterId];
                  const barColor =
                    c.casterId === 'chief' ? '#eab308' : getTendencyColor(convict?.tendency);
                  return (
                    <div
                      key={c.casterId}
                      className={`contrib-row${hoveredSourceUnitId === c.casterId ? ' is-highlighted' : ''}`}
                      onMouseEnter={() => onHoverSource(c.casterId)}
                      onMouseLeave={() => onHoverSource(null)}
                    >
                      <div className="contrib-meta">
                        <span className="header-group">
                          <span className="legend-dot" style={{ background: barColor }} />
                          <strong>{resolveActorName(sim.dataset, c.casterId, locale)}</strong>
                          <span className="pane-subtitle">({c.hitCount} Hit)</span>
                        </span>
                        <span className="contrib-val">
                          {c.totalEffectiveMultiplier.toFixed(2)}x ({c.sharePct.toFixed(1)}%)
                        </span>
                      </div>
                      <div className="contrib-bar-track">
                        <div
                          className="contrib-bar-fill"
                          style={{
                            width: `${Math.max(2, Math.min(100, c.sharePct))}%`,
                            background: barColor,
                          }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* ダメージ発生履歴リスト（クリックで該当フレームへ即ジャンプ） */}
          <div className="cum-section">
            <div className="cum-section-title">
              <span>{t('formula.historyTitle')}</span>
              <span className="pane-subtitle">
                {t('formula.historyProgress', {
                  done: enemyDamageSummary.hitCount,
                  total: allEnemyHits.length,
                })}
              </span>
            </div>
            {hitHistoryRows.length === 0 ? (
              <div className="pane-subtitle">{t('formula.historyEmpty')}</div>
            ) : (
              <div className="hit-history-list">
                {hitHistoryRows.map(({ hit, cumulativeAfter, isCurrent, isFuture }) => {
                  const convict = sim.dataset.convicts[hit.casterId];
                  const dotColor =
                    hit.casterId === 'chief' ? '#eab308' : getTendencyColor(convict?.tendency);
                  const timeStr = formatShortTime(
                    hit.absF,
                    hit.subF,
                    sim.timeLimitF,
                    sim.fps,
                    timeDisplayMode === 'frame' ? 'remaining' : timeDisplayMode,
                    locale
                  );
                  const causal = causalIndex.byCommandId.get(hit.commandId);
                  const delayF = causal ? hit.absF - causal.castAbsF : 0;
                  const isMultiHit = causal ? causal.hits.length > 1 : hit.seq > 1;
                  const isCausalLinked =
                    hoveredCommandId !== null && hoveredCommandId === hit.commandId;

                  const casterName = resolveActorName(sim.dataset, hit.casterId, locale);
                  const actionName = resolveActionLabel(
                    sim.dataset,
                    hit.casterId,
                    hit.actionId,
                    locale
                  );
                  const hitRowTooltipLines = [
                    t('formula.historyTipTime', { time: timeStr, absF: hit.absF }),
                    t('formula.historyTipMult', {
                      delta: hit.effectiveMultiplier.toFixed(2),
                      cum: cumulativeAfter.toFixed(2),
                      broken: hit.isCoreBrokenAtHit ? ' [BREAK]' : '',
                    }),
                  ];
                  const hitDotMarkLabel =
                    hit.isPeriodicDot && hit.dotSourceMark
                      ? resolveMarkLabel(hit.dotSourceMark, locale, sim.dataset.rules.mark_labels)
                      : null;
                  if (hit.isPeriodicDot && hitDotMarkLabel) {
                    hitRowTooltipLines.push(
                      t('formula.dotTipLine', {
                        mark: hitDotMarkLabel,
                        tick: hit.dotTickIndex ?? hit.seq,
                        mode: t(
                          hit.dotEvaluationMode === 'snapshot_on_apply'
                            ? 'formula.dotModeSnapshot'
                            : 'formula.dotModeDynamic'
                        ),
                      })
                    );
                  }
                  if (causal && delayF > 0) {
                    hitRowTooltipLines.push(
                      t('formula.historyTipOrigin', {
                        time: formatCompactCausalTime(
                          causal.castAbsF,
                          causal.castSubF,
                          sim.timeLimitF,
                          sim.fps,
                          timeDisplayMode
                        ),
                        castF: causal.castAbsF,
                        delayF,
                      })
                    );
                  }
                  const hitVerifSummary = hit.verification ?? hit.breakdown.verification;
                  const hitVerifCompactMark = formatVerificationCompactMark(
                    hitVerifSummary?.totalPendingCount,
                    locale
                  );
                  if (hitVerifSummary && hitVerifSummary.totalPendingCount > 0) {
                    hitRowTooltipLines.push(
                      ...formatVerificationTooltipLines(hitVerifSummary, locale)
                    );
                  }
                  hitRowTooltipLines.push(t('formula.historyTipClick'));

                  const isSelectedHit =
                    !isManualAction &&
                    sameFrameHitSelection?.selectedHitKey !== null &&
                    sameFrameHitSelection?.selectedHitKey === hit.hitId;

                  return (
                    <div
                      key={hit.hitId}
                      role="button"
                      tabIndex={0}
                      className={`hit-history-row${isCurrent ? ' is-current' : ''}${
                        isSelectedHit ? ' is-selected-hit' : ''
                      }${
                        isFuture ? ' is-future' : ''
                      }${isCausalLinked ? ' is-causal-linked' : ''}`}
                      onClick={() => onJumpToHit(hit.absF, hit.subF, hit.targetEnemyId, hit.hitId)}
                      onKeyDown={(e) => {
                        if (
                          e.target === e.currentTarget &&
                          (e.key === 'Enter' || e.key === ' ')
                        ) {
                          e.preventDefault();
                          onJumpToHit(hit.absF, hit.subF, hit.targetEnemyId, hit.hitId);
                        }
                      }}
                      onMouseEnter={() => {
                        onHoverSource(hit.casterId);
                        onHoverCommand(hit.commandId);
                      }}
                      onMouseLeave={() => {
                        onHoverSource(null);
                        onHoverCommand(null);
                      }}
                      {...tooltip.bind({
                        title: `${t('format.actorAction', {
                          actor: casterName,
                          action: `${actionName}${causal?.instanceLabel ? ` ${causal.instanceLabel}` : ''}`,
                        })}${isMultiHit ? ` seq${hit.seq}` : ''}`,
                        lines: hitRowTooltipLines,
                        badge: hit.isPeriodicDot ? t('formula.dotBadge') : 'DMG',
                        accent: hit.isPeriodicDot ? 'amber' : 'dmg',
                      })}
                    >
                      <span className="hit-hist-time">
                        {timeStr}
                        <span className="hit-hist-frame"> ({hit.absF}F)</span>
                      </span>
                      <span className="hit-hist-actor">
                        <span className="legend-dot" style={{ background: dotColor }} />
                        <span>{casterName}</span>
                      </span>
                      <span className="hit-hist-skill">
                        <span className="hit-hist-skill-name">
                          {actionName}
                          {!hit.isPeriodicDot && isMultiHit ? ` seq${hit.seq}` : ''}
                        </span>
                        {hit.isPeriodicDot && (
                          <span
                            className="badge badge-dot"
                            {...tooltip.bind(
                              {
                                title: t('formula.dotTipTitle', {
                                  mark: hitDotMarkLabel ?? hit.dotSourceMark ?? 'DoT',
                                }),
                                lines: [
                                  t('formula.dotTipLine', {
                                    mark: hitDotMarkLabel ?? hit.dotSourceMark ?? 'DoT',
                                    tick: hit.dotTickIndex ?? hit.seq,
                                    mode: t(
                                      hit.dotEvaluationMode === 'snapshot_on_apply'
                                        ? 'formula.dotModeSnapshot'
                                        : 'formula.dotModeDynamic'
                                    ),
                                  }),
                                ],
                                accent: 'amber',
                              },
                              { stopPropagation: true, includeFocus: false }
                            )}
                          >
                            {t('formula.dotTickBadge', { tick: hit.dotTickIndex ?? hit.seq })}
                          </span>
                        )}
                        {causal?.instanceLabel && (
                          <span
                            className="badge badge-causal-idx"
                            {...tooltip.bind(
                              {
                                title: t('inspector.instNumTipTitle', {
                                  inst: causal.instanceLabel,
                                }),
                                lines: [t('inspector.instNumTipLine')],
                                accent: 'cyan',
                              },
                              { stopPropagation: true, includeFocus: false }
                            )}
                          >
                            {causal.instanceLabel}
                          </span>
                        )}
                        {causal && delayF > 0 && (
                          <button
                            type="button"
                            className="causal-jump-chip is-cast-source"
                            onClick={(e) => {
                              e.stopPropagation();
                              onSeek(causal.castAbsF, causal.castSubF);
                            }}
                            {...tooltip.bind(
                              {
                                title: t('inspector.jumpCastTipTitle'),
                                lines: [
                                  t('inspector.jumpCastTipTime', {
                                    time: formatCompactCausalTime(
                                      causal.castAbsF,
                                      causal.castSubF,
                                      sim.timeLimitF,
                                      sim.fps,
                                      timeDisplayMode
                                    ),
                                    castF: causal.castAbsF,
                                  }),
                                  t('inspector.jumpCastTipDelay', { delayF }),
                                ],
                                accent: 'cyan',
                              },
                              { stopPropagation: true }
                            )}
                          >
                            {t('inspector.jumpCastChip', {
                              time: formatCompactCausalTime(
                                causal.castAbsF,
                                causal.castSubF,
                                sim.timeLimitF,
                                sim.fps,
                                timeDisplayMode
                              ),
                              delayF,
                            })}
                          </button>
                        )}
                        {isSelectedHit && sameFrameHitSelection?.shouldShowSwitcher && (
                          <span className="badge badge-selected-hit">
                            {t('formula.historySelectedBadge')}
                          </span>
                        )}
                        {hit.isCoreBrokenAtHit && (
                          <span className="badge badge-info">BREAK</span>
                        )}
                        {hitVerifCompactMark && (
                          <span className="badge badge-verif-compact">{hitVerifCompactMark}</span>
                        )}
                        {isFuture && (
                          <span className="badge badge-muted">
                            {t('formula.historyFutureBadge')}
                          </span>
                        )}
                      </span>
                      <span className="hit-hist-nums">
                        {damageDisplayMode === 'estimated_damage' && hit.estimatedDamage !== null ? (
                          <>
                            <strong className="hit-hist-delta">
                              +{formatEstimatedDamage(hit.estimatedDamage)}
                            </strong>
                            <span className="hit-hist-cum">
                              (×{hit.effectiveMultiplier.toFixed(2)})
                            </span>
                          </>
                        ) : (
                          <>
                            <strong className="hit-hist-delta">
                              +{hit.effectiveMultiplier.toFixed(2)}x
                            </strong>
                            <span className="hit-hist-cum">
                              {hit.estimatedDamage !== null
                                ? `${formatEstimatedDamage(hit.estimatedDamage)} · → ${cumulativeAfter.toFixed(2)}x`
                                : `→ ${cumulativeAfter.toFixed(2)}x`}
                            </span>
                          </>
                        )}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {!breakdown ? (
        <div className="pane-subtitle" style={{ padding: '16px', textAlign: 'center' }}>
          {t('formula.noBreakdown')}
        </div>
      ) : (
        <>
          {/* 総合結果サマリ（推定実ダメージ ＆ 実効倍率 並記） */}
          <div className="formula-summary">
            <div className="formula-dual-metrics">
              <div className="formula-metric-block">
                <div className="pane-subtitle">{t('formula.summaryEstDmgLabel')}</div>
                <div className="formula-est-dmg-val">
                  {breakdown.estimatedDamage !== null && breakdown.estimatedDamage !== undefined
                    ? formatEstimatedDamage(breakdown.estimatedDamage)
                    : t('formula.summaryEstDmgUnavailable')}
                </div>
              </div>
              <div className="formula-metric-divider" aria-hidden="true" />
              <div className="formula-metric-block">
                <div className="pane-subtitle">
                  {t('formula.summaryMultSubLabel', {
                    base: formatMultiplier(breakdown.baseMultiplier),
                  })}
                </div>
                <div className="formula-total-val">
                  {formatMultiplier(breakdown.totalEffectiveMultiplier)}
                </div>
              </div>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '4px' }}>
              <div className="formula-summary-badges">
                {breakdown.isPeriodicDot && (
                  <span
                    className="badge badge-dot"
                    {...tooltip.bind({
                      title: t('formula.dotTipTitle', {
                        mark: breakdown.dotSourceMark
                          ? resolveMarkLabel(
                              breakdown.dotSourceMark,
                              locale,
                              sim.dataset.rules.mark_labels
                            )
                          : 'DoT',
                      }),
                      lines: [
                        t('formula.dotTipLine', {
                          mark: breakdown.dotSourceMark
                            ? resolveMarkLabel(
                                breakdown.dotSourceMark,
                                locale,
                                sim.dataset.rules.mark_labels
                              )
                            : 'DoT',
                          tick: breakdown.dotTickIndex ?? 1,
                          mode: t(
                            breakdown.dotEvaluationMode === 'snapshot_on_apply'
                              ? 'formula.dotModeSnapshot'
                              : 'formula.dotModeDynamic'
                          ),
                        }),
                      ],
                      accent: 'amber',
                    })}
                  >
                    {t('formula.dotSummaryBadge', {
                      mark: breakdown.dotSourceMark
                        ? resolveMarkLabel(
                            breakdown.dotSourceMark,
                            locale,
                            sim.dataset.rules.mark_labels
                          )
                        : 'DoT',
                      tick: breakdown.dotTickIndex ?? 1,
                    })}
                  </span>
                )}
                {breakdown.excludedFromScore && (
                  <span className="badge badge-warning">
                    {t('formula.routingIgnoreBadge')}
                  </span>
                )}
                {breakdown.damageRouting === 'transfer_to_linked_enemy' &&
                  breakdown.transferredToEnemyId && (
                    <span className="badge badge-info">
                      {t('formula.routingTransferBadge', {
                        target:
                          evalSnapshot.enemies[breakdown.transferredToEnemyId]?.name ??
                          breakdown.transferredToEnemyId,
                      })}
                    </span>
                  )}
                <span
                  className={`badge ${
                    breakdown.mode === 'estimated_damage' ? 'badge-success' : 'badge-warning'
                  }`}
                >
                  {breakdown.mode === 'estimated_damage'
                    ? t('formula.summaryModeEstimated')
                    : t('formula.summaryModeMultiplierOnly')}
                </span>
                {(breakdown.verification?.totalPendingCount ?? 0) > 0 ? (
                  <button
                    type="button"
                    className="badge badge-verif-pending-btn"
                    onClick={() => setVerificationOpen((prev) => !prev)}
                    aria-expanded={verificationOpen}
                    {...tooltip.bind({
                      title: t('verification.breakdownTipTitle'),
                      lines: [
                        ...formatVerificationTooltipLines(breakdown.verification, locale),
                        t('verification.breakdownTipToggle'),
                      ],
                      accent: 'amber',
                    })}
                  >
                    {formatBreakdownVerificationBadgeText(breakdown.verification, locale)}
                  </button>
                ) : (
                  <span
                    className="badge badge-success"
                    {...tooltip.bind(
                      {
                        title: t('verification.breakdownTipTitle'),
                        lines: [t('verification.breakdownTipVerified')],
                        accent: 'emerald',
                      },
                      { includeFocus: false }
                    )}
                  >
                    {formatBreakdownVerificationBadgeText(breakdown.verification, locale)}
                  </span>
                )}
              </div>
              <span className="pane-subtitle">
                {resolveActorName(sim.dataset, breakdown.casterId, locale)} / {breakdown.actionId}
              </span>
              {onOpenCrimebrandFinderForHit && sim.roster.entries.length > 0 && (
                <button
                  type="button"
                  className="btn btn-sm btn-primary formula-finder-btn"
                  onClick={() => {
                    const isRosterUnit = sim.roster.entries.some(
                      (e) => e.convict_id === breakdown.casterId
                    );
                    const targetUnitId = isRosterUnit
                      ? breakdown.casterId
                      : (sim.roster.entries[0]?.convict_id ?? '');
                    if (!targetUnitId) return;
                    onOpenCrimebrandFinderForHit({
                      unitId: targetUnitId,
                      enemyId: breakdown.targetEnemyId,
                      absF: breakdown.absF,
                      subF: breakdown.subF,
                      casterId: breakdown.casterId,
                      actionId: breakdown.actionId,
                      commandId: isManualAction ? undefined : activeCommandId,
                      stepIndex: isManualAction ? undefined : activeSeq,
                      maxPriority: evalSnapshot.maxPriority,
                    });
                  }}
                  {...tooltip.bind({
                    title: t('formula.findOptimalCbTipTitle'),
                    lines: [t('formula.findOptimalCbTipLine')],
                    accent: 'cyan',
                  })}
                >
                  ✦ {t('formula.findOptimalCbBtn')}
                </button>
              )}
            </div>
          </div>

          {/* このダメージの仮置き内訳（どこが埋まれば確定するか） */}
          {breakdown.verification && breakdown.verification.totalPendingCount > 0 && (
            <section
              className="formula-verif-panel"
              aria-label={t('verification.formulaPanelAria')}
            >
              <div className="formula-verif-header">
                <button
                  type="button"
                  className="formula-verif-toggle"
                  aria-expanded={verificationOpen}
                  onClick={() => setVerificationOpen((prev) => !prev)}
                >
                  <span>{verificationOpen ? '▾' : '▸'}</span>
                  <strong>{t('verification.formulaPanelTitle')}</strong>
                </button>
                <div className="header-group">
                  <span className="badge badge-verif-assumed">
                    {t('verification.formulaPanelCounts', {
                      total: breakdown.verification.totalPendingCount,
                      assumed: breakdown.verification.assumedCount,
                      estimated: breakdown.verification.estimatedCount,
                    })}
                  </span>
                  {onOpenVerificationModal && (
                    <button
                      type="button"
                      className="btn btn-sm formula-verif-all-btn"
                      onClick={() => onOpenVerificationModal({ tab: 'active' })}
                      {...tooltip.bind({
                        title: t('verification.viewInModalTipTitle'),
                        lines: [t('verification.viewInModalTipLine')],
                        accent: 'cyan',
                      })}
                    >
                      {t('verification.viewInModalBtn')}
                    </button>
                  )}
                </div>
              </div>

              {verificationOpen && (
                <div className="formula-verif-list">
                  {breakdown.verification.items.map((item) => {
                    const isAssumed = item.status === 'assumed';
                    const isCopied = copiedVerifKey === item.itemKey;
                    const sourceName = resolveText(item.sourceLabel, item.sourceId);
                    const summaryText = resolveText(item.summary, '');
                    const resolutionText = resolveText(item.resolutionHint, '');
                    const howToVerifyText = resolveText(item.howToVerify, '');

                    return (
                      <div
                        key={item.itemKey}
                        className={`formula-verif-card${isAssumed ? ' is-assumed' : ' is-estimated'}`}
                      >
                        <div className="formula-verif-card-head">
                          <div className="formula-verif-card-meta">
                            <span
                              className={`badge ${
                                isAssumed ? 'badge-verif-assumed' : 'badge-verif-estimated'
                              }`}
                            >
                              {getVerificationStatusLabel(item.status, locale)}
                            </span>
                            <span className="badge badge-muted">
                              {getVerificationCategoryLabel(item.category, locale)}
                            </span>
                            <strong className="formula-verif-source">{sourceName}</strong>
                            <code className="formula-verif-field">{item.fieldPath}</code>
                          </div>
                          <div className="formula-verif-card-actions">
                            <button
                              type="button"
                              className={`btn btn-sm${isCopied ? ' btn-active' : ' btn-primary'}`}
                              onClick={() => void handleCopyVerificationReport(item)}
                              {...tooltip.bind({
                                title: t('verification.copyReportTipTitle'),
                                lines: [t('verification.copyReportTipLine')],
                                accent: isCopied ? 'emerald' : 'cyan',
                              })}
                            >
                              {isCopied
                                ? t('verification.copiedReportBtn')
                                : t('verification.copyReportShortBtn')}
                            </button>
                            {onOpenVerificationModal && (
                              <button
                                type="button"
                                className="btn btn-sm"
                                onClick={() =>
                                  onOpenVerificationModal({ focusItemKey: item.itemKey })
                                }
                                {...tooltip.bind({
                                  title: t('verification.viewItemInModalTipTitle'),
                                  lines: [t('verification.viewItemInModalTipLine')],
                                  accent: 'cyan',
                                })}
                              >
                                {t('verification.viewInModalBtn')}
                              </button>
                            )}
                          </div>
                        </div>

                        <div className="formula-verif-current">
                          <span className="verification-kv-label">
                            {t('verification.currentValueLabel')}
                          </span>
                          <code className="verification-kv-code">{item.currentValue}</code>
                        </div>

                        {summaryText && <p className="formula-verif-summary">{summaryText}</p>}

                        {resolutionText && (
                          <div className="verification-resolution-box is-compact">
                            <div className="verification-resolution-head">
                              {t('verification.resolutionHintLabel')}
                            </div>
                            <div className="verification-resolution-body">{resolutionText}</div>
                          </div>
                        )}

                        {howToVerifyText && (
                          <div className="formula-verif-howto">
                            <span className="formula-verif-howto-label">
                              {t('verification.howToVerifyLabel')}:
                            </span>{' '}
                            <span>{howToVerifyText}</span>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          )}

          {/* 選択ヒット専用・依存因果ミニタイムライン（折りたたみトグル付き・既定展開） */}
          {causalTimeline && (
            <BreakdownCausalTimeline
              sim={sim}
              causalTimeline={causalTimeline}
              causalIndex={causalIndex}
              timeDisplayMode={timeDisplayMode}
              uiScale={uiScale}
              hoveredSourceUnitId={hoveredSourceUnitId}
              hoveredCommandId={hoveredCommandId}
              hoveredFormulaFocus={hoveredFormulaFocus}
              verificationSummary={breakdown.verification}
              sameFrameHitSelection={sameFrameHitSelection}
              isManualAction={isManualAction}
              damageDisplayMode={damageDisplayMode}
              onSelectSameFrameHit={onSelectSameFrameHit}
              onOpenVerificationModal={onOpenVerificationModal}
              onSeek={onSeek}
              onHoverSource={onHoverSource}
              onHoverCommand={onHoverCommand}
              onHoverCausalFocus={setHoveredCausalFocus}
            />
          )}

          {/* 攻防ステータス内訳カード（最終ATK − 最終DEF/MDF・最低保証5%保底） */}
          {statCtx && (
            <div className="stat-context-card">
              <div className="stat-context-head">
                <strong>{t('formula.statCardTitle')}</strong>
                <div className="header-group">
                  {statCtx.whiteStatSwapped && (
                    <span
                      className="badge badge-warning"
                      {...tooltip.bind(
                        {
                          title: t('formula.statWhiteSwapTipTitle'),
                          lines: [t('formula.statWhiteSwapTipLine')],
                          accent: 'amber',
                        },
                        { includeFocus: false }
                      )}
                    >
                      ⇄ {t('formula.statWhiteSwapBadge')}
                    </span>
                  )}
                  {statCtx.overflowBonusPct > 0 && (
                    <span className="badge badge-overflow-green">
                      {t('formula.statOverflowPill', {
                        pct: Math.round(statCtx.overflowBonusPct * 100),
                      })}
                    </span>
                  )}
                  {statCtx.slotStatsApplied &&
                    statCtx.slotStatsBreakdown.some((s) => s.applied) && (
                      <span className="badge badge-info">
                        {t('formula.statSlotStatsPill', {
                          count: statCtx.slotStatsBreakdown.filter((s) => s.applied).length,
                        })}
                      </span>
                    )}
                </div>
              </div>

              <div className="stat-context-rows">
                {/* 攻撃側: 白値 × (1 + 緑値ATK%) + 固定 = 最終ATK */}
                <div className="stat-context-row">
                  <span className="stat-ctx-key">{t('formula.statAtkRowLabel')}</span>
                  <div className="stat-ctx-formula">
                    <span className="stat-ctx-chip is-white">
                      {t('formula.statWhiteBase', { baseAtk: Math.round(statCtx.baseAtk) })}
                      <span className="stat-ctx-sub">
                        {' '}
                        (
                        {t('formula.statWhiteBreakdown', {
                          lv: statCtx.level,
                          raw: statCtx.rawLevelAtk,
                          comp:
                            statCtx.complianceAtkBonus > 0
                              ? ` +${statCtx.complianceAtkBonus}`
                              : '',
                          reforge:
                            statCtx.reforgeAtkBonus > 0 ? ` +${statCtx.reforgeAtkBonus}` : '',
                        })}
                        )
                      </span>
                    </span>
                    <span className="stat-ctx-op">×</span>
                    <span className="stat-ctx-chip is-green">
                      {t('formula.statGreenAtkPct', {
                        pct: (statCtx.atkPctUp * 100).toFixed(1),
                      })}
                    </span>
                    {statCtx.atkPctDown > 0 && (
                      <>
                        <span className="stat-ctx-op">×</span>
                        <span
                          className="stat-ctx-chip is-shred"
                          {...tooltip.bind(
                            {
                              title: t('formula.statSourcesTipTitle'),
                              lines: (statCtx.statModifiersBreakdown ?? [])
                                .filter((m) => m.kind === 'atk_down_pct')
                                .map((m) => `${m.label}: -${(m.value * 100).toFixed(1)}%`),
                              accent: 'amber',
                            },
                            { includeFocus: false }
                          )}
                        >
                          {t('formula.statAtkDown', {
                            pct: (statCtx.atkPctDown * 100).toFixed(1),
                          })}
                        </span>
                      </>
                    )}
                    {statCtx.atkFlat !== 0 && (
                      <>
                        <span className="stat-ctx-op">+</span>
                        <span
                          className="stat-ctx-chip is-green"
                          {...tooltip.bind(
                            {
                              title: t('formula.statSourcesTipTitle'),
                              lines: (statCtx.statModifiersBreakdown ?? [])
                                .filter((m) => m.kind === 'atk_flat')
                                .map(
                                  (m) =>
                                    `${m.label} [${resolveActorName(sim.dataset, m.sourceUnitId, locale)}]: +${m.value.toFixed(1)}`
                                ),
                              accent: 'emerald',
                            },
                            { includeFocus: false }
                          )}
                        >
                          {t('formula.statAtkFlat', { val: statCtx.atkFlat.toFixed(1) })}
                        </span>
                      </>
                    )}
                    <span className="stat-ctx-op">=</span>
                    <strong className="stat-ctx-result">
                      {t('formula.statFinalAtk', { val: statCtx.finalAtk.toFixed(1) })}
                    </strong>
                  </div>
                </div>

                {/* 防御側: 敵DEF/MDF × (1 - 減防%) × (1 - 貫通%) − 固定貫通 = 最終DEF/MDF */}
                <div className="stat-context-row">
                  <span className="stat-ctx-key">{t('formula.statDefRowLabel')}</span>
                  <div className="stat-ctx-formula">
                    {statCtx.defenseKind === 'true' ? (
                      <span className="stat-ctx-chip is-true">
                        {t('formula.statTrueDmgBypass')}
                      </span>
                    ) : (
                      <>
                        <span className="stat-ctx-chip">
                          {t('formula.statEnemyBaseDef', {
                            kind: statCtx.defenseKind === 'physical' ? 'DEF' : 'MDF',
                            val: statCtx.enemyBaseDef,
                          })}
                          <span className="stat-ctx-sub">
                            {' '}
                            [
                            {statCtx.enemyDefSource === 'override'
                              ? t('formula.statDefSourceOverride')
                              : t('formula.statDefSourceStage')}
                            ]
                          </span>
                        </span>
                        {statCtx.defDownPct > 0 && (
                          <>
                            <span className="stat-ctx-op">×</span>
                            <span
                              className="stat-ctx-chip is-shred"
                              {...tooltip.bind(
                                {
                                  title: t('formula.statSourcesTipTitle'),
                                  lines: (statCtx.statModifiersBreakdown ?? [])
                                    .filter((m) => m.kind === 'def_down_pct')
                                    .map(
                                      (m) =>
                                        `${m.label} [${resolveActorName(sim.dataset, m.sourceUnitId, locale)}]: -${(m.value * 100).toFixed(1)}%`
                                    ),
                                  accent: 'cyan',
                                },
                                { includeFocus: false }
                              )}
                            >
                              {statCtx.freezeMdfDownPct > 0 &&
                              Math.abs(statCtx.defDownPct - statCtx.freezeMdfDownPct) < 1e-6
                                ? t('formula.statFreezeMdfDetail', {
                                    pct: (statCtx.freezeMdfDownPct * 100).toFixed(0),
                                  })
                                : t('formula.statDefDown', {
                                    pct: (statCtx.defDownPct * 100).toFixed(1),
                                  })}
                            </span>
                          </>
                        )}
                        {statCtx.penetrationPct > 0 && (
                          <>
                            <span className="stat-ctx-op">×</span>
                            <span
                              className="stat-ctx-chip is-shred"
                              {...tooltip.bind(
                                {
                                  title: t('formula.statSourcesTipTitle'),
                                  lines: (statCtx.statModifiersBreakdown ?? [])
                                    .filter((m) => m.kind === 'penetration_pct')
                                    .map(
                                      (m) =>
                                        `${m.label} [${resolveActorName(sim.dataset, m.sourceUnitId, locale)}]: ${(m.value * 100).toFixed(1)}%`
                                    ),
                                  accent: 'cyan',
                                },
                                { includeFocus: false }
                              )}
                            >
                              {t('formula.statPenPct', {
                                pct: (statCtx.penetrationPct * 100).toFixed(1),
                              })}
                            </span>
                          </>
                        )}
                        {statCtx.penetrationFlat > 0 && (
                          <>
                            <span className="stat-ctx-op">−</span>
                            <span
                              className="stat-ctx-chip is-shred"
                              {...tooltip.bind(
                                {
                                  title: t('formula.statSourcesTipTitle'),
                                  lines: (statCtx.statModifiersBreakdown ?? [])
                                    .filter((m) => m.kind === 'penetration_flat')
                                    .map(
                                      (m) =>
                                        `${m.label} [${resolveActorName(sim.dataset, m.sourceUnitId, locale)}]: -${m.value.toFixed(1)}`
                                    ),
                                  accent: 'cyan',
                                },
                                { includeFocus: false }
                              )}
                            >
                              {t('formula.statPenFlat', {
                                val: statCtx.penetrationFlat.toFixed(1),
                              })}
                            </span>
                          </>
                        )}
                        <span className="stat-ctx-op">=</span>
                        <strong className="stat-ctx-result">
                          {t('formula.statFinalDef', {
                            kind: statCtx.defenseKind === 'physical' ? 'DEF' : 'MDF',
                            val: statCtx.finalDef.toFixed(1),
                          })}
                        </strong>
                      </>
                    )}
                  </div>
                </div>

                {/* 適用中の減防・貫通・固定ATK 由来チップ明細 */}
                {statCtx.statModifiersBreakdown && statCtx.statModifiersBreakdown.length > 0 && (
                  <div className="stat-context-row">
                    <span className="stat-ctx-key">{t('formula.statSourcesRowLabel')}</span>
                    <div className="stat-ctx-formula">
                      {statCtx.statModifiersBreakdown.map((sm, smIdx) => {
                        const valFormatted =
                          sm.unit === 'flat'
                            ? `${sm.kind === 'atk_flat' ? '+' : '-'}${sm.value.toFixed(1)}`
                            : `${sm.kind === 'penetration_pct' ? '' : '-'}${(sm.value * 100).toFixed(1)}%`;
                        return (
                          <span
                            key={`${sm.kind}-${sm.modifierId ?? sm.label}-${smIdx}`}
                            className={`stat-ctx-chip stat-ctx-source-chip ${
                              sm.kind === 'atk_flat' ? 'is-green' : 'is-shred'
                            }`}
                            onMouseEnter={() => onHoverSource(sm.sourceUnitId)}
                            onMouseLeave={() => onHoverSource(null)}
                            {...tooltip.bind(
                              {
                                title: sm.label,
                                lines: [
                                  `${resolveActorName(sim.dataset, sm.sourceUnitId, locale)}: ${valFormatted}`,
                                ],
                                accent: sm.kind === 'atk_flat' ? 'emerald' : 'cyan',
                              },
                              { includeFocus: false }
                            )}
                          >
                            {sm.label} ({valFormatted})
                          </span>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* 攻防差 ＆ 保底 5% 警告 */}
                <div className="stat-context-row">
                  <span className="stat-ctx-key">{t('formula.statDiffRowLabel')}</span>
                  <div className="stat-ctx-formula">
                    <strong className="stat-ctx-result is-accent">
                      {t('formula.statEffectiveAttack', {
                        val: statCtx.effectiveAttackTerm.toFixed(1),
                      })}
                    </strong>
                    {statCtx.isMinimumGuaranteed && (
                      <span
                        className="badge badge-min-guarantee"
                        {...tooltip.bind(
                          {
                            title: t('formula.statMinGuaranteeTipTitle'),
                            lines: [
                              t('formula.statMinGuaranteeTipLine', {
                                val: statCtx.effectiveAttackTerm.toFixed(1),
                              }),
                            ],
                            accent: 'dmg',
                          },
                          { includeFocus: false }
                        )}
                      >
                        ⚠ {t('formula.statMinGuaranteeBadge')}
                      </span>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* クリティカル乗区カード（ヒット単位の動的クリ率・超過変換・クリダメ倍率・適用モード結果） */}
          {critCtx && (
            <div className="stat-context-card crit-context-card">
              <div className="stat-context-head">
                <strong>{t('formula.critCardTitle')}</strong>
                <div className="header-group">
                  <span
                    className={`badge ${critCtx.canCrit ? 'badge-success' : 'badge-muted'}`}
                    {...tooltip.bind(
                      {
                        title: critCtx.canCrit
                          ? t('formula.critCanCritYes')
                          : t('formula.critCanCritNo'),
                        lines: [getCritReasonLabel(critCtx.canCritReason)],
                        accent: critCtx.canCrit ? 'emerald' : 'cyan',
                      },
                      { includeFocus: false }
                    )}
                  >
                    {critCtx.canCrit ? t('formula.critCanCritYes') : t('formula.critCanCritNo')}
                  </span>
                  {critCtx.guaranteedCrit && (
                    <span className="badge badge-warning">{t('formula.critGuaranteedBadge')}</span>
                  )}
                  {critCtx.canCritReason === 'skill_crit_enabled' && (
                    <span className="badge badge-info">
                      {t('formula.critSkillUnlockedBadge')}
                    </span>
                  )}
                  <span className="pane-subtitle">{getCritReasonLabel(critCtx.canCritReason)}</span>
                </div>
              </div>

              <div className="stat-context-rows">
                <div className="stat-context-row">
                  <span className="stat-ctx-key">{t('formula.critRateRow')}</span>
                  <div className="stat-ctx-formula">
                    <span
                      className="stat-ctx-chip is-green"
                      {...tooltip.bind(
                        {
                          title: t('formula.critRateRow'),
                          lines:
                            critCtx.sources.filter(
                              (s) => s.kind === 'base_crit_rate' || s.kind === 'crit_rate'
                            ).length > 0
                              ? critCtx.sources
                                  .filter(
                                    (s) => s.kind === 'base_crit_rate' || s.kind === 'crit_rate'
                                  )
                                  .map(
                                    (s) =>
                                      `${s.label} [${resolveActorName(sim.dataset, s.sourceUnitId, locale)}]: +${(s.value * 100).toFixed(1)}%`
                                  )
                              : ['0.0%'],
                          accent: 'emerald',
                        },
                        { includeFocus: false }
                      )}
                    >
                      {(critCtx.effectiveCritRate * 100).toFixed(1)}%
                    </span>
                    {critCtx.overflowCritRate > 0 && (
                      <span className="stat-ctx-chip is-shred">
                        {t('formula.critRateOverflowRaw', {
                          raw: (critCtx.rawCritRate * 100).toFixed(1),
                          overflow: (critCtx.overflowCritRate * 100).toFixed(1),
                        })}
                      </span>
                    )}
                  </div>
                </div>

                <div className="stat-context-row">
                  <span className="stat-ctx-key">{t('formula.critDmgRow')}</span>
                  <div className="stat-ctx-formula">
                    <span className="stat-ctx-chip is-white">
                      {(critCtx.baseCritDmgMult * 100).toFixed(0)}%
                    </span>
                    {critCtx.critDmgBonus !== 0 && (
                      <>
                        <span className="stat-ctx-op">+</span>
                        <span
                          className="stat-ctx-chip is-green"
                          {...tooltip.bind(
                            {
                              title: t('formula.critDmgRow'),
                              lines: critCtx.sources
                                .filter((s) => s.kind === 'crit_dmg')
                                .map(
                                  (s) =>
                                    `${s.label} [${resolveActorName(sim.dataset, s.sourceUnitId, locale)}]: +${(s.value * 100).toFixed(1)}%`
                                ),
                              accent: 'emerald',
                            },
                            { includeFocus: false }
                          )}
                        >
                          {(critCtx.critDmgBonus * 100).toFixed(1)}%
                        </span>
                      </>
                    )}
                    {critCtx.overflowConvertedCritDmg > 0 && (
                      <>
                        <span className="stat-ctx-op">+</span>
                        <span
                          className="stat-ctx-chip is-shred"
                          {...tooltip.bind(
                            {
                              title: t('formula.critOverflowConvChip', {
                                bonus: (critCtx.overflowConvertedCritDmg * 100).toFixed(1),
                              }),
                              lines: critCtx.sources
                                .filter((s) => s.kind === 'overflow_conversion')
                                .map((s) => `${s.label}: +${(s.value * 100).toFixed(1)}%`),
                              accent: 'amber',
                            },
                            { includeFocus: false }
                          )}
                        >
                          {t('formula.critOverflowConvChip', {
                            bonus: (critCtx.overflowConvertedCritDmg * 100).toFixed(1),
                          })}
                        </span>
                      </>
                    )}
                    <span className="stat-ctx-op">=</span>
                    <strong className="stat-ctx-result">
                      ×{critCtx.critDmgMult.toFixed(2)}
                    </strong>
                  </div>
                </div>

                <div className="stat-context-row">
                  <span className="stat-ctx-key">{t('formula.critAppliedRow')}</span>
                  <div className="stat-ctx-formula">
                    <span className="badge badge-muted">
                      {getCritModeLabel(critCtx.critMode)}
                    </span>
                    <strong className="stat-ctx-result is-accent">
                      ×{critCtx.appliedCritMultiplier.toFixed(3).replace(/0$/, '')}
                    </strong>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* 乗区カード一覧 */}
          <div className="bucket-list">
            {breakdown.buckets.map((bucket) => {
              const activeEntries = bucket.entries.filter((e) => e.status === 'active');
              const hasMultipleSumActive = bucket.combine === 'sum' && activeEntries.length >= 2;
              const defaultOpen = bucket.entries.length > 0;
              const isCollapsed = collapsedMap[bucket.bucketId] ?? !defaultOpen;
              const isOpen = !isCollapsed;

              const primarySourceId =
                activeEntries[0]?.sourceUnitId ?? bucket.entries[0]?.sourceUnitId ?? null;
              const isCausalCardHit =
                hoveredCausalFocus !== null &&
                hoveredCausalFocus.bucketIds.includes(bucket.bucketId);
              const isCardHighlighted =
                isCausalCardHit ||
                (hoveredSourceUnitId !== null &&
                  hoveredCausalFocus === null &&
                  bucket.entries.some((e) => e.sourceUnitId === hoveredSourceUnitId));

              return (
                <div
                  key={bucket.bucketId}
                  className={`bucket-card${isCardHighlighted ? ' is-highlighted' : ''}${
                    isCausalCardHit ? ' is-causal-focused' : ''
                  }`}
                  onMouseEnter={() => {
                    setHoveredFormulaFocus({ bucketId: bucket.bucketId });
                    if (primarySourceId) {
                      onHoverSource(primarySourceId);
                    }
                  }}
                  onMouseLeave={() => {
                    setHoveredFormulaFocus(null);
                    onHoverSource(null);
                    onHoverCommand(null);
                  }}
                >
                  <button
                    type="button"
                    className="bucket-head"
                    onClick={() => toggleBucket(bucket.bucketId, isOpen)}
                    aria-expanded={isOpen}
                  >
                    <div className="header-group">
                      <span style={{ color: '#94a3b8', width: '0.9rem' }}>{isOpen ? '▾' : '▸'}</span>
                      <strong className="bucket-title">{bucket.label}</strong>
                      <span className={`badge ${bucket.appliesToMultiplier === false ? 'badge-info' : 'badge-muted'}`}>
                        {bucket.appliesToMultiplier === false
                          ? t('formula.statBucketBadge')
                          : getCombineLabel(bucket.combine, locale)}
                      </span>
                      {bucket.entries.length > 0 && (
                        <span className="pane-subtitle">
                          {t('formula.bucketActiveCount', {
                            active: activeEntries.length,
                            total: bucket.entries.length,
                          })}
                        </span>
                      )}
                    </div>
                    <strong
                      className="bucket-mult"
                      style={{
                        color:
                          bucket.appliesToMultiplier === false
                            ? bucket.effectiveValue !== 0
                              ? '#38bdf8'
                              : '#94a3b8'
                            : bucket.effectiveValue > 1.0
                              ? '#34d399'
                              : '#94a3b8',
                      }}
                    >
                      {bucket.appliesToMultiplier === false
                        ? bucket.valueUnit === 'flat'
                          ? `${bucket.effectiveValue >= 0 ? '+' : ''}${bucket.effectiveValue.toFixed(1)}`
                          : formatPctSigned(bucket.effectiveValue)
                        : formatMultiplier(bucket.effectiveValue)}
                    </strong>
                  </button>

                  {isOpen && (
                    <div className="bucket-entries">
                      {bucket.entries.length === 0 ? (
                        <div className="pane-subtitle" style={{ padding: '2px 4px' }}>
                          {t('formula.bucketEmpty')}
                        </div>
                      ) : (
                        bucket.entries.map((entry, idx) => {
                          const entryDepCmdId =
                            entry.dependencies?.find((d) => d.commandId !== undefined)?.commandId ??
                            null;
                          const isEntryCausalFocused =
                            hoveredCausalFocus !== null &&
                            hoveredCausalFocus.bucketIds.includes(bucket.bucketId) &&
                            hoveredCausalFocus.entryLabels.includes(entry.label);

                          return (
                            <div
                              key={`${bucket.bucketId}-${entry.sourceUnitId}-${entry.label}-${idx}`}
                              className={`entry-row status-${entry.status}${
                                isEntryCausalFocused ? ' is-causal-focused' : ''
                              }`}
                              onMouseEnter={(e) => {
                                e.stopPropagation();
                                setHoveredFormulaFocus({
                                  bucketId: bucket.bucketId,
                                  entryLabel: entry.label,
                                  sourceUnitId: entry.sourceUnitId,
                                });
                                onHoverSource(entry.sourceUnitId);
                                if (entryDepCmdId) {
                                  onHoverCommand(entryDepCmdId);
                                }
                              }}
                              onMouseLeave={() => {
                                setHoveredFormulaFocus({ bucketId: bucket.bucketId });
                                onHoverSource(null);
                                onHoverCommand(null);
                              }}
                            >
                              <div className="entry-top">
                                <div className="header-group">
                                  <span
                                    className={`badge ${
                                      entry.status === 'active'
                                        ? 'badge-success'
                                        : entry.status === 'discarded_by_max'
                                          ? 'badge-warning'
                                          : 'badge-muted'
                                    }`}
                                    {...tooltip.bind(
                                      {
                                        title:
                                          entry.status === 'active'
                                            ? t('formula.entryTipTitleActive')
                                            : entry.status === 'discarded_by_max'
                                              ? t('formula.entryTipTitleDiscarded')
                                              : t('formula.entryTipTitleInactive'),
                                        lines: [
                                          `${entry.label} (${
                                            bucket.valueUnit === 'flat'
                                              ? `${entry.rawValue >= 0 ? '+' : ''}${entry.rawValue.toFixed(1)}`
                                              : formatPctSigned(entry.rawValue)
                                          })`,
                                          ...(entry.reason
                                            ? [t('formula.entryTipReason', { reason: entry.reason })]
                                            : []),
                                        ],
                                        accent:
                                          entry.status === 'active'
                                            ? 'emerald'
                                            : entry.status === 'discarded_by_max'
                                              ? 'amber'
                                              : 'cyan',
                                      },
                                      { stopPropagation: true, includeFocus: false }
                                    )}
                                  >
                                    {entry.status === 'active'
                                      ? t('formula.entryStatusActive')
                                      : entry.status === 'discarded_by_max'
                                        ? t('formula.entryStatusDiscarded')
                                        : t('formula.entryStatusInactive')}
                                  </span>
                                  <span className="entry-label" style={{ fontWeight: 600 }}>
                                    {entry.label}
                                  </span>
                                  <span className="pane-subtitle">
                                    [{resolveActorName(sim.dataset, entry.sourceUnitId, locale)}]
                                  </span>
                                </div>
                                <div className="header-group">
                                  <span className="entry-value">
                                    {bucket.valueUnit === 'flat'
                                      ? `${entry.rawValue >= 0 ? '+' : ''}${entry.rawValue.toFixed(1)}`
                                      : formatPctSigned(entry.rawValue)}
                                  </span>
                                  {entry.status === 'active' &&
                                    bucket.appliesToMultiplier !== false &&
                                    hasMultipleSumActive &&
                                    entry.effectiveGainPct !== undefined && (
                                      <span
                                        className="entry-dilution"
                                        {...tooltip.bind(
                                          {
                                            title: t('formula.dilutionTipTitle', {
                                              pct: entry.effectiveGainPct.toFixed(2),
                                            }),
                                            lines: [
                                              t('formula.dilutionTipNominal', {
                                                nominal: formatPctSigned(entry.rawValue),
                                              }),
                                              t('formula.dilutionTipDesc'),
                                            ],
                                            accent: 'amber',
                                          },
                                          { stopPropagation: true, includeFocus: false }
                                        )}
                                      >
                                        {t('formula.dilutionBadge', {
                                          pct: entry.effectiveGainPct.toFixed(2),
                                        })}
                                      </span>
                                    )}
                                </div>
                              </div>
                              {entry.reason && <div className="entry-reason">{entry.reason}</div>}
                            </div>
                          );
                        })
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
