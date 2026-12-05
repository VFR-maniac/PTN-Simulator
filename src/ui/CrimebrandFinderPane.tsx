// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { useEffect, useMemo, useState } from 'react';
import {
  findOptimalCrimebrands,
  normalizeCrimebrandSlots,
  type AssumedActionRequirement,
  type CrimebrandDamageTypeFilter,
  type CrimebrandFinderHitTarget,
  type CrimebrandFinderMode,
  type CrimebrandFinderScope,
  type CrimebrandFinderScoreMetric,
  type CrimebrandSlot,
  type SimulationTimeline,
} from '../engine/index.ts';
import { useLocale } from '../i18n/LocaleContext.tsx';
import {
  isAssistRosterUnit,
  type ChartFile,
  type Crimebrand,
  type CritEvalMode,
  type Rarity,
  type RosterFile,
} from '../schema/index.ts';
import type { OwnershipState } from './ownership_store.ts';
import { formatShortTime } from './playback.ts';
import {
  formatCrimebrandSlotStats,
  getOtherAlliesEquippingCrimebrand,
} from './roster_editor.ts';
import { useTooltip } from './TooltipLayer.tsx';
import type { CrimebrandFinderPresetRequest, TimeDisplayMode } from './types.ts';
import {
  formatEstimatedDamage,
  formatMultiplier,
  resolveActionLabel,
  resolveActorName,
} from './view_helpers.ts';
import {
  MOBILE_VIRTUAL_DEF_PRESETS,
  MOBILE_VIRTUAL_DEF_STEP,
  stepVirtualDefenseValue,
  type ViewportLayoutMode,
} from './viewport_layout.ts';

const VIRTUAL_DEF_PRESETS = [400, 600, 800, 1000] as const;

const MIN_ALL_CRIT_PROB_PRESETS = [
  { value: 1.0, key: 'finder.minAllCritPreset100' },
  { value: 0.5, key: 'finder.minAllCritPreset50' },
  { value: 0.2, key: 'finder.minAllCritPreset20' },
  { value: 0.1, key: 'finder.minAllCritPreset10' },
  { value: 0.05, key: 'finder.minAllCritPreset5' },
  { value: 0.01, key: 'finder.minAllCritPreset1' },
  { value: 0, key: 'finder.minAllCritPresetNone' },
] as const;

function formatFinderProbPct(prob: number): string {
  const pct = prob * 100;
  if (pct > 0 && pct < 0.01) return '<0.01';
  if (pct < 1) return pct.toFixed(2);
  return pct.toFixed(1);
}

function formatFinderAttempts(attempts: number | null): string {
  if (attempts === null || !Number.isFinite(attempts)) return '∞';
  if (attempts >= 100) return Math.round(attempts).toLocaleString();
  if (Number.isInteger(attempts)) return String(attempts);
  return attempts.toFixed(1);
}

export interface CrimebrandFinderPaneProps {
  sim: SimulationTimeline;
  draftRoster: RosterFile;
  draftChart: ChartFile;
  absF: number;
  subF: number;
  timeDisplayMode: TimeDisplayMode;
  selectedEnemyId: string;
  activeCasterId: string;
  activeActionId: string;
  activeCommandId?: string;
  activeSeq?: number;
  isAutoHit: boolean;
  evalMaxPriority?: number;
  presetRequest?: CrimebrandFinderPresetRequest | null;
  ownershipState: OwnershipState;
  onReplaceUnitCrimebrands: (unitId: string, crimebrandIds: readonly string[]) => void;
  onReplaceUnitCrimebrandsWithTransfer: (unitId: string, crimebrandIds: readonly string[]) => void;
  onHoverSource: (unitId: string | null) => void;
  enemyDefOverride?: number | null;
  enemyMdfOverride?: number | null;
  onChangeEnemyDefOverride?: (val: number | null) => void;
  onChangeEnemyMdfOverride?: (val: number | null) => void;
  critMode?: CritEvalMode;
  onChangeCritMode?: (mode: CritEvalMode) => void;
  viewportMode?: ViewportLayoutMode;
}

function slotToRoman(slot: number): string {
  if (slot === 1) return 'I';
  if (slot === 2) return 'II';
  return 'III';
}

function formatSlotsRoman(slots: readonly number[]): string {
  const normalized = normalizeCrimebrandSlots(slots);
  return normalized.map((s) => slotToRoman(s)).join('/');
}

export function CrimebrandFinderPane({
  sim,
  draftRoster,
  draftChart,
  absF,
  subF,
  timeDisplayMode,
  selectedEnemyId,
  activeCasterId,
  activeActionId,
  activeCommandId,
  activeSeq,
  isAutoHit,
  evalMaxPriority,
  presetRequest,
  ownershipState,
  onReplaceUnitCrimebrands,
  onReplaceUnitCrimebrandsWithTransfer,
  onHoverSource,
  enemyDefOverride = null,
  enemyMdfOverride = null,
  onChangeEnemyDefOverride,
  onChangeEnemyMdfOverride,
  critMode: controlledCritMode,
  onChangeCritMode,
  viewportMode = 'desktop',
}: CrimebrandFinderPaneProps) {
  const { locale, t, resolveText } = useLocale();
  const tooltip = useTooltip();
  const isMobileViewport = viewportMode !== 'desktop';

  const rosterUnitIds = useMemo(
    () => draftRoster.entries.map((e) => e.convict_id),
    [draftRoster.entries]
  );

  const [unitId, setUnitId] = useState<string>(() => {
    if (presetRequest?.unitId && rosterUnitIds.includes(presetRequest.unitId)) {
      return presetRequest.unitId;
    }
    return rosterUnitIds[0] ?? '';
  });
  const [mode, setMode] = useState<CrimebrandFinderMode>(() =>
    presetRequest?.mode ?? (isAutoHit ? 'single_hit' : 'chart_total')
  );
  const [evaluationScope, setEvaluationScope] = useState<CrimebrandFinderScope>(
    () => presetRequest?.evaluationScope ?? 'self'
  );
  const [targetAllyId, setTargetAllyId] = useState<string>(() => {
    const other = rosterUnitIds.find((id) => id !== unitId);
    return other ?? rosterUnitIds[0] ?? '';
  });
  const [excludeOtherAlliesEquipped, setExcludeOtherAlliesEquipped] = useState<boolean>(false);
  const [enforceCopyLimit, setEnforceCopyLimit] = useState<boolean>(true);
  const [excludeUnowned, setExcludeUnowned] = useState<boolean>(true);
  const [scoreMetric, setScoreMetric] = useState<CrimebrandFinderScoreMetric>('estimated_damage');
  const [includeSlotStats, setIncludeSlotStats] = useState<boolean>(true);
  // UI 既定は ON（エンジン API 既定 false と分離し、未配置の移動・配置・権能等の最大火力ポテンシャルを上位へ浮上させる）
  const [assumeConditionalTriggers, setAssumeConditionalTriggers] = useState<boolean>(true);
  // 0 コア速攻モード（既定 OFF）＆ 4 属性ダメージフィルタ（既定 'all'）
  const [excludeCoreBreakEffects, setExcludeCoreBreakEffects] = useState<boolean>(false);
  const [damageTypeFilter, setDamageTypeFilter] = useState<CrimebrandDamageTypeFilter>('all');
  // クリティカル評価モード（親 App と連動、未指定時はローカル保持）＆ 全クリ最低達成確率フィルタ
  const [localCritMode, setLocalCritMode] = useState<CritEvalMode>('expected');
  const activeCritMode: CritEvalMode = controlledCritMode ?? localCritMode;
  const handleSelectCritMode = (nextMode: CritEvalMode) => {
    setLocalCritMode(nextMode);
    onChangeCritMode?.(nextMode);
  };
  const [minAllCritProbability, setMinAllCritProbability] = useState<number>(0);
  // 空配列 = ALL（全レアリティ対象）、1〜2件指定 = 該当レアリティのみ探索対象
  const [selectedRarities, setSelectedRarities] = useState<Rarity[]>([]);

  const unownedCrimebrandSet = useMemo(
    () => new Set<string>(ownershipState.unownedCrimebrandIds),
    [ownershipState.unownedCrimebrandIds]
  );
  const catalogUnownedCount = useMemo(
    () =>
      ownershipState.unownedCrimebrandIds.filter((id) => Boolean(sim.dataset.crimebrands[id]))
        .length,
    [ownershipState.unownedCrimebrandIds, sim.dataset.crimebrands]
  );
  const [pinnedHitTarget, setPinnedHitTarget] = useState<CrimebrandFinderHitTarget | null>(
    () => presetRequest?.hitTarget ?? null
  );
  const [expandedDetailMap, setExpandedDetailMap] = useState<Record<string, boolean>>({});
  const [utilityOpen, setUtilityOpen] = useState<boolean>(true);

  // [計算式] タブからの「この1撃の最適刻印を探す」直結リクエストを反映
  useEffect(() => {
    if (!presetRequest) return;
    const validUnit = rosterUnitIds.includes(presetRequest.unitId)
      ? presetRequest.unitId
      : (rosterUnitIds[0] ?? '');
    if (validUnit) {
      setUnitId(validUnit);
    }
    setMode(presetRequest.mode);
    setEvaluationScope(presetRequest.evaluationScope ?? 'self');
    setPinnedHitTarget(presetRequest.hitTarget ?? null);
  }, [presetRequest?.seq]); // eslint-disable-line react-hooks/exhaustive-deps

  // 編成切替等で選択キャラが消えた場合の安全フォールバック
  const effectiveUnitId = rosterUnitIds.includes(unitId) ? unitId : (rosterUnitIds[0] ?? '');
  const effectiveUnitEntry = useMemo(
    () => draftRoster.entries.find((e) => e.convict_id === effectiveUnitId),
    [draftRoster.entries, effectiveUnitId]
  );
  const isTargetAssist = isAssistRosterUnit(effectiveUnitEntry);
  const effectiveTargetAllyId = rosterUnitIds.includes(targetAllyId)
    ? targetAllyId
    : (rosterUnitIds.find((id) => id !== effectiveUnitId) ?? effectiveUnitId);

  // タイムライン位置やチャートが変わったらピン留めヒットを解除し最新フレームに追従
  useEffect(() => {
    if (
      pinnedHitTarget &&
      (pinnedHitTarget.absF !== absF || (pinnedHitTarget.subF ?? 0) !== subF)
    ) {
      setPinnedHitTarget(null);
    }
  }, [absF, subF, draftChart.id, pinnedHitTarget]);

  const liveHitTarget = useMemo<CrimebrandFinderHitTarget | undefined>(() => {
    if (!selectedEnemyId) return undefined;
    return {
      enemyId: selectedEnemyId,
      absF,
      subF,
      casterId: activeCasterId || undefined,
      actionId: activeActionId || undefined,
      commandId: activeCommandId,
      stepIndex: activeSeq,
      maxPriority: evalMaxPriority,
    };
  }, [
    selectedEnemyId,
    absF,
    subF,
    activeCasterId,
    activeActionId,
    activeCommandId,
    activeSeq,
    evalMaxPriority,
  ]);

  const activeHitTarget = pinnedHitTarget ?? liveHitTarget;

  const finderResult = useMemo(() => {
    if (!effectiveUnitId) return null;
    return findOptimalCrimebrands({
      dataset: sim.dataset,
      roster: draftRoster,
      chart: draftChart,
      locale,
      unitId: effectiveUnitId,
      mode,
      evaluationScope,
      targetAllyId: evaluationScope === 'target_ally' ? effectiveTargetAllyId : undefined,
      hitTarget: mode === 'single_hit' ? activeHitTarget : undefined,
      excludeOtherAlliesEquipped,
      enforceCopyLimit,
      // 助戦キャラは他局長の所持枠のため自前未所持リストを自動適用しない
      excludeCrimebrandIds:
        !isTargetAssist && excludeUnowned && unownedCrimebrandSet.size > 0
          ? unownedCrimebrandSet
          : undefined,
      allowedRarities: selectedRarities.length > 0 ? selectedRarities : undefined,
      scoreMetric,
      includeCrimebrandSlotStats: includeSlotStats,
      enemyDefOverride,
      enemyMdfOverride,
      assumeConditionalTriggers,
      excludeCoreBreakEffects,
      damageTypeFilter,
      critMode: activeCritMode,
      minAllCritProbability: activeCritMode === 'all_crit' ? minAllCritProbability : 0,
      topN: 12,
    });
  }, [
    sim.dataset,
    draftRoster,
    draftChart,
    locale,
    effectiveUnitId,
    isTargetAssist,
    mode,
    evaluationScope,
    effectiveTargetAllyId,
    activeHitTarget,
    excludeOtherAlliesEquipped,
    enforceCopyLimit,
    excludeUnowned,
    unownedCrimebrandSet,
    selectedRarities,
    scoreMetric,
    includeSlotStats,
    enemyDefOverride,
    enemyMdfOverride,
    assumeConditionalTriggers,
    excludeCoreBreakEffects,
    damageTypeFilter,
    activeCritMode,
    minAllCritProbability,
  ]);

  const toggleFinderRarity = (rarity: Rarity) => {
    setSelectedRarities((prev) => {
      const next = prev.includes(rarity)
        ? prev.filter((r) => r !== rarity)
        : [...prev, rarity];
      // 全3種選択または0種選択は ALL（空配列）へ正規化
      if (next.length === 0 || next.length === 3) {
        return [];
      }
      return next;
    });
  };

  const getRoleTagLabel = (tag: string): string => {
    switch (tag) {
      case 'energy':
        return t('finder.roleTagEnergy');
      case 'damage':
        return t('finder.roleTagDamage');
      case 'debuff':
        return t('finder.roleTagDebuff');
      case 'support':
        return t('finder.roleTagSupport');
      case 'core_break':
        return t('finder.roleTagCoreBreak');
      case 'summon':
        return t('finder.roleTagSummon');
      case 'crit':
        return t('finder.roleTagCrit');
      case 'opening':
        return t('finder.roleTagOpening');
      case 'defense':
        return t('finder.roleTagDefense');
      case 'heal':
        return t('finder.roleTagHeal');
      case 'utility':
        return t('finder.roleTagUtility');
      default:
        return tag;
    }
  };

  const buildCbTooltipLines = (cb: Crimebrand | undefined, fallbackId: string): string[] => {
    if (!cb) return [fallbackId];
    const lines: string[] = [];
    if (cb.max_copies === 1) {
      lines.push(t('roster.oneSetTooltipLine'));
    }
    const slotStatsStr = formatCrimebrandSlotStats(cb, locale);
    if (slotStatsStr.length > 0) {
      lines.push(t('roster.slotStatsLine', { stats: slotStatsStr }));
    }
    const desc = resolveText(cb.description);
    if (desc.length > 0) {
      lines.push(desc);
    } else {
      const modLines = cb.modifiers
        .map((m) => resolveText(m.label, m.id))
        .filter((s) => s.length > 0);
      if (modLines.length > 0) {
        lines.push(...modLines);
      } else {
        const note = resolveText(cb.notes);
        if (note.length > 0) lines.push(note);
      }
    }
    return lines.length > 0 ? lines : [fallbackId];
  };

  const baselineHasCopyLimitConflict = useMemo(() => {
    if (!enforceCopyLimit || !finderResult) return false;
    return finderResult.baseline.crimebrandIds.some((cbId) => {
      const cb = sim.dataset.crimebrands[cbId];
      if (cb?.max_copies === undefined) return false;
      const samePoolOthers = getOtherAlliesEquippingCrimebrand(
        draftRoster,
        effectiveUnitId,
        cbId
      );
      return samePoolOthers.length >= cb.max_copies;
    });
  }, [enforceCopyLimit, finderResult, sim.dataset.crimebrands, draftRoster, effectiveUnitId]);

  const equippedPotestasName = useMemo(() => {
    const potId = draftRoster.chief_potestas ?? Object.keys(sim.dataset.chiefPotestas)[0];
    const potSpec = potId ? sim.dataset.chiefPotestas[potId] : undefined;
    if (potSpec) {
      return resolveText(potSpec.name, potSpec.id);
    }
    return t('finder.needsActionPotestasFallback');
  }, [draftRoster.chief_potestas, sim.dataset.chiefPotestas, resolveText, t]);

  const getAssumedActionLabel = (req: AssumedActionRequirement): string => {
    switch (req) {
      case 'move':
        return t('finder.needsActionMove');
      case 'front_tile':
        return t('finder.needsActionFrontTile');
      case 'reposition':
        return t('finder.needsActionReposition');
      case 'potestas':
        return equippedPotestasName;
      case 'ult':
        return t('finder.needsActionUlt');
      case 'core_break':
        return t('finder.needsActionCoreBreak');
      case 'enemy_defeat':
        return t('finder.needsActionEnemyDefeat');
    }
  };

  const tiedRankSet = useMemo(() => {
    const counts = new Map<number, number>();
    for (const cand of finderResult?.rankings ?? []) {
      if (cand.isCopyLimitBlocked || cand.availableRank == null) continue;
      counts.set(cand.availableRank, (counts.get(cand.availableRank) ?? 0) + 1);
    }
    const tied = new Set<number>();
    for (const [rank, count] of counts.entries()) {
      if (count >= 2) tied.add(rank);
    }
    return tied;
  }, [finderResult]);

  const renderCrimebrandChips = (
    ids: readonly string[],
    freeSlots?: readonly CrimebrandSlot[]
  ) => {
    if (ids.length === 0) {
      return <span className="finder-empty-chip">{t('finder.emptyLoadoutName')}</span>;
    }
    return (
      <>
        {ids.map((cbId) => {
          const cb = sim.dataset.crimebrands[cbId];
          const name = cb ? resolveText(cb.name, cb.id) : cbId;
          const slotsLabel = cb ? formatSlotsRoman(cb.slots) : 'I/II/III';
          const rarity = cb?.rarity ?? 'S';
          const isCbUnowned = !isTargetAssist && unownedCrimebrandSet.has(cbId);
          const isOneSet = cb?.max_copies === 1;
          return (
            <span
              key={cbId}
              className={`finder-cb-chip is-rarity-${rarity}${isCbUnowned ? ' is-unowned-chip' : ''}`}
              {...tooltip.bind(
                {
                  title: `${name} [${slotsLabel}]`,
                  lines: [
                    ...(isCbUnowned ? [t('roster.unownedEquippedWarning')] : []),
                    ...buildCbTooltipLines(cb, cbId),
                  ],
                  badge: isCbUnowned
                    ? `${rarity} · ${t('roster.unownedBadge')}`
                    : isOneSet
                      ? `${rarity} · ${t('roster.oneSetBadge')}`
                      : rarity,
                  accent: isCbUnowned
                    ? 'amber'
                    : rarity === 'S'
                      ? 'amber'
                      : rarity === 'A'
                        ? 'violet'
                        : 'cyan',
                },
                { includeFocus: false }
              )}
            >
              <span className={`badge badge-rarity-${rarity} finder-cb-rarity-tag`}>{rarity}</span>
              <span className="finder-cb-slot-tag">{slotsLabel}</span>
              <span className="finder-cb-name">{name}</span>
              {isCbUnowned && <span className="roster-unowned-dot" aria-hidden="true" />}
            </span>
          );
        })}
        {freeSlots && freeSlots.length > 0 && (
          <span
            className="finder-free-slot-chip"
            {...tooltip.bind(
              {
                title: t('finder.freeSlotTipTitle'),
                lines: [t('finder.freeSlotTipLine')],
                accent: 'cyan',
              },
              { includeFocus: false }
            )}
          >
            {t('finder.freeSlotChip', { slots: formatSlotsRoman(freeSlots) })}
          </span>
        )}
      </>
    );
  };

  const formatDeltaBadge = (deltaPct: number | null, deltaScore: number) => {
    if (deltaPct === null) {
      if (Math.abs(deltaScore) < 1e-6) {
        return { text: t('finder.deltaZero'), cls: 'is-neutral' };
      }
      const sign = deltaScore > 0 ? '+' : '';
      return {
        text:
          scoreMetric === 'estimated_damage'
            ? `${sign}${formatEstimatedDamage(Math.abs(deltaScore))}`
            : `${sign}${deltaScore.toFixed(2)}x`,
        cls: deltaScore > 0 ? 'is-positive' : 'is-negative',
      };
    }
    if (Math.abs(deltaPct) < 0.05) {
      return { text: t('finder.deltaZero'), cls: 'is-neutral' };
    }
    const sign = deltaPct > 0 ? '+' : '';
    return {
      text: `${sign}${deltaPct.toFixed(1)}%`,
      cls: deltaPct > 0 ? 'is-positive' : 'is-negative',
    };
  };

  // 単発モードの対象ヒット表示情報
  const hitContextSummary = useMemo(() => {
    if (mode !== 'single_hit' || !activeHitTarget) return null;
    const enemySpec = sim.stage.enemies.find((e) => e.instance_id === activeHitTarget.enemyId);
    const enemyName = enemySpec
      ? resolveText(enemySpec.name, enemySpec.instance_id)
      : activeHitTarget.enemyId;
    const displayActorId =
      evaluationScope === 'self'
        ? effectiveUnitId
        : evaluationScope === 'target_ally'
          ? effectiveTargetAllyId
          : (activeHitTarget.casterId ?? effectiveUnitId);
    const actorName = resolveActorName(sim.dataset, displayActorId, locale);
    const actionLabel = activeHitTarget.actionId
      ? resolveActionLabel(sim.dataset, displayActorId, activeHitTarget.actionId, locale)
      : '—';
    const timeStr = formatShortTime(
      activeHitTarget.absF,
      activeHitTarget.subF ?? 0,
      sim.timeLimitF,
      sim.fps,
      timeDisplayMode,
      locale
    );
    return t('finder.hitContextSummary', {
      actor: actorName,
      action: actionLabel,
      enemy: enemyName,
      time: timeStr,
      absF: activeHitTarget.absF,
    });
  }, [
    mode,
    activeHitTarget,
    sim,
    evaluationScope,
    effectiveUnitId,
    effectiveTargetAllyId,
    locale,
    timeDisplayMode,
    resolveText,
    t,
  ]);

  return (
    <div className="finder-pane" aria-label={t('finder.aria')}>
      {/* 1. 検索条件カード */}
      <section className="editor-card finder-conditions-card">
        <div className="editor-card-head">
          <strong>{t('finder.conditionsTitle')}</strong>
        </div>

        <div className="finder-form">
          {/* 対象キャラ選択 */}
          <label className="roster-field">
            <span className="editor-label">{t('finder.targetUnitLabel')}</span>
            <select
              className="ui-select editor-select"
              aria-label={t('finder.targetUnitLabel')}
              value={effectiveUnitId}
              onChange={(e) => {
                setUnitId(e.target.value);
                setPinnedHitTarget(null);
              }}
              onMouseEnter={() => effectiveUnitId && onHoverSource(effectiveUnitId)}
              onMouseLeave={() => onHoverSource(null)}
            >
              {draftRoster.entries.map((entry) => (
                <option key={entry.convict_id} value={entry.convict_id}>
                  {resolveActorName(sim.dataset, entry.convict_id, locale)}
                  {isAssistRosterUnit(entry) ? t('finder.assistUnitSuffix') : ''} ({entry.convict_id})
                </option>
              ))}
            </select>
            {isTargetAssist && (
              <div
                className="finder-assist-banner"
                {...tooltip.bind(
                  {
                    title: t('roster.assistTipTitle'),
                    lines: [t('roster.assistTipLine1'), t('roster.assistTipLine2')],
                    accent: 'cyan',
                  },
                  { includeFocus: false }
                )}
              >
                <span className="badge badge-assist">{t('roster.assistBadge')}</span>
                <span>{t('finder.assistPoolBanner')}</span>
              </div>
            )}
          </label>

          {/* 評価モード切替（選択ヒット単発 ⇔ 現行チャート全体） */}
          <div className="roster-field">
            <span className="editor-label">{t('finder.modeLabel')}</span>
            <div className="roster-seg-group" role="group" aria-label={t('finder.modeLabel')}>
              <button
                type="button"
                className={`roster-seg-btn${mode === 'single_hit' ? ' active' : ''}`}
                aria-pressed={mode === 'single_hit'}
                onClick={() => setMode('single_hit')}
              >
                {t('finder.modeSingleHit')}
              </button>
              <button
                type="button"
                className={`roster-seg-btn${mode === 'chart_total' ? ' active' : ''}`}
                aria-pressed={mode === 'chart_total'}
                onClick={() => setMode('chart_total')}
              >
                {t('finder.modeChartTotal')}
              </button>
            </div>
            {mode === 'single_hit' && (
              <div className="finder-hit-context">
                {hitContextSummary && (
                  <div className="finder-hit-pill">
                    <span className="badge badge-info">{t('finder.hitContextLabel')}</span>
                    <span>{hitContextSummary}</span>
                  </div>
                )}
                {!pinnedHitTarget && !isAutoHit && (
                  <div className="finder-fallback-note">{t('finder.hitFallbackNotice')}</div>
                )}
              </div>
            )}
          </div>

          {/* 評価対象（スコープ）切替 */}
          <div className="roster-field">
            <span className="editor-label">{t('finder.scopeLabel')}</span>
            <div className="roster-seg-group" role="group" aria-label={t('finder.scopeLabel')}>
              <button
                type="button"
                className={`roster-seg-btn${evaluationScope === 'self' ? ' active' : ''}`}
                aria-pressed={evaluationScope === 'self'}
                onClick={() => setEvaluationScope('self')}
              >
                {t('finder.scopeSelf')}
              </button>
              <button
                type="button"
                className={`roster-seg-btn${evaluationScope === 'team_total' ? ' active' : ''}`}
                aria-pressed={evaluationScope === 'team_total'}
                onClick={() => setEvaluationScope('team_total')}
              >
                {t('finder.scopeTeamTotal')}
              </button>
              <button
                type="button"
                className={`roster-seg-btn${evaluationScope === 'target_ally' ? ' active' : ''}`}
                aria-pressed={evaluationScope === 'target_ally'}
                onClick={() => setEvaluationScope('target_ally')}
              >
                {t('finder.scopeTargetAlly')}
              </button>
            </div>
          </div>

          {/* 指定アタッカー選択（target_ally 時のみ表示） */}
          {evaluationScope === 'target_ally' && (
            <label className="roster-field">
              <span className="editor-label">{t('finder.targetAllyLabel')}</span>
              <select
                className="ui-select editor-select"
                aria-label={t('finder.targetAllyLabel')}
                value={effectiveTargetAllyId}
                onChange={(e) => setTargetAllyId(e.target.value)}
              >
                {draftRoster.entries.map((entry) => (
                  <option key={entry.convict_id} value={entry.convict_id}>
                    {resolveActorName(sim.dataset, entry.convict_id, locale)} ({entry.convict_id})
                  </option>
                ))}
              </select>
            </label>
          )}

          {/* 評価指標切替（推定実ダメ ⇔ 実効倍率）＆ 刻印部位ステ合算 ＆ 仮想敵 DEF/MDF */}
          <div className="roster-field">
            <span className="editor-label">{t('finder.metricLabel')}</span>
            <div
              className="roster-seg-group"
              role="group"
              aria-label={t('finder.metricLabel')}
              {...tooltip.bind(
                {
                  title: t('finder.metricTipTitle'),
                  lines: [t('finder.metricTipLine')],
                  accent: 'emerald',
                },
                { includeFocus: false }
              )}
            >
              <button
                type="button"
                className={`roster-seg-btn${scoreMetric === 'estimated_damage' ? ' active' : ''}`}
                aria-pressed={scoreMetric === 'estimated_damage'}
                onClick={() => {
                  setScoreMetric('estimated_damage');
                  setIncludeSlotStats(true);
                }}
              >
                {t('finder.metricEstDamage')}
              </button>
              <button
                type="button"
                className={`roster-seg-btn${scoreMetric === 'multiplier' ? ' active' : ''}`}
                aria-pressed={scoreMetric === 'multiplier'}
                onClick={() => setScoreMetric('multiplier')}
              >
                {t('finder.metricMultiplier')}
              </button>
            </div>
          </div>

          <label
            className="finder-checkbox-row"
            {...tooltip.bind(
              {
                title: t('finder.includeSlotStatsTipTitle'),
                lines: [t('finder.includeSlotStatsTipLine')],
                accent: 'emerald',
              },
              { includeFocus: false }
            )}
          >
            <input
              type="checkbox"
              checked={includeSlotStats}
              onChange={(e) => setIncludeSlotStats(e.target.checked)}
            />
            <span>{t('finder.includeSlotStatsLabel')}</span>
          </label>

          {/* 条件付き刻印の発動仮定モード（UI 既定 ON） */}
          <label
            className="finder-checkbox-row"
            {...tooltip.bind(
              {
                title: t('finder.assumeTriggersTipTitle'),
                lines: [t('finder.assumeTriggersTipLine')],
                accent: 'amber',
              },
              { includeFocus: false }
            )}
          >
            <input
              type="checkbox"
              checked={assumeConditionalTriggers}
              onChange={(e) => setAssumeConditionalTriggers(e.target.checked)}
            />
            <span>{t('finder.assumeTriggersLabel')}</span>
          </label>

          {/* 0 コア速攻モード：コアブレイク前提効果を除外 */}
          <label
            className="finder-checkbox-row"
            {...tooltip.bind(
              {
                title: t('finder.excludeCoreBreakTipTitle'),
                lines: [t('finder.excludeCoreBreakTipLine')],
                accent: 'cyan',
              },
              { includeFocus: false }
            )}
          >
            <input
              type="checkbox"
              checked={excludeCoreBreakEffects}
              onChange={(e) => setExcludeCoreBreakEffects(e.target.checked)}
            />
            <span>{t('finder.excludeCoreBreakLabel')}</span>
          </label>

          {/* 4 属性ダメージフィルタ（すべて / 物理 / 魔法 / 防御無視） */}
          <div className="roster-field">
            <span className="editor-label">{t('finder.damageAffinityLabel')}</span>
            <div
              className="roster-seg-group finder-affinity-group"
              role="group"
              aria-label={t('finder.damageAffinityAria')}
              {...tooltip.bind(
                {
                  title: t('finder.damageAffinityTipTitle'),
                  lines: [t('finder.damageAffinityTipLine')],
                  accent: 'cyan',
                },
                { includeFocus: false }
              )}
            >
              {(
                [
                  { id: 'all', label: t('finder.damageAffinityAll') },
                  { id: 'physical', label: t('finder.damageAffinityPhysical') },
                  { id: 'magic', label: t('finder.damageAffinityMagic') },
                  { id: 'true', label: t('finder.damageAffinityTrue') },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  className={`roster-seg-btn finder-affinity-btn is-affinity-${opt.id}${
                    damageTypeFilter === opt.id ? ' active' : ''
                  }`}
                  aria-pressed={damageTypeFilter === opt.id}
                  onClick={() => setDamageTypeFilter(opt.id)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {/* クリティカル評価モード（期待値 / 最低保証 / 全クリ）＆ 全クリ時のみ最低全クリ確率フィルタ */}
          <div className="roster-field">
            <span className="editor-label">{t('finder.critModeLabel')}</span>
            <div
              className="roster-seg-group"
              role="group"
              aria-label={t('finder.critModeAria')}
              {...tooltip.bind(
                {
                  title: t('crit.modeTipTitle'),
                  lines: [
                    t('crit.modeTipExpected'),
                    t('crit.modeTipGuaranteed'),
                    t('crit.modeTipAllCrit'),
                  ],
                  accent: activeCritMode === 'all_crit' ? 'amber' : 'cyan',
                },
                { includeFocus: false }
              )}
            >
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
                  className={`roster-seg-btn${activeCritMode === opt.id ? ' active' : ''}`}
                  aria-pressed={activeCritMode === opt.id}
                  onClick={() => handleSelectCritMode(opt.id)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {activeCritMode === 'all_crit' && (
            <div className="roster-field">
              <span className="editor-label">{t('finder.minAllCritProbLabel')}</span>
              <div
                className="roster-quick-btns finder-crit-cutoff-btns"
                role="group"
                aria-label={t('finder.minAllCritProbAria')}
                {...tooltip.bind(
                  {
                    title: t('finder.minAllCritProbTipTitle'),
                    lines: [t('finder.minAllCritProbTipLine')],
                    accent: 'amber',
                  },
                  { includeFocus: false }
                )}
              >
                {MIN_ALL_CRIT_PROB_PRESETS.map((preset) => {
                  const isActive = Math.abs(minAllCritProbability - preset.value) < 1e-9;
                  return (
                    <button
                      key={preset.key}
                      type="button"
                      className={`btn btn-sm roster-mini-btn${isActive ? ' btn-active' : ''}`}
                      aria-pressed={isActive}
                      onClick={() => setMinAllCritProbability(preset.value)}
                    >
                      {t(preset.key)}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {onChangeEnemyDefOverride && onChangeEnemyMdfOverride && (
            <div className="virtual-def-bar is-compact">
              <div className="virtual-def-row">
                <span className="editor-label">{t('formula.virtualDefTitle')}</span>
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
                        <span className="mobile-stepper-val">{enemyDefOverride ?? '—'}</span>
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
                        <span className="mobile-stepper-val">{enemyMdfOverride ?? '—'}</span>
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
                        min={0}
                        max={9999}
                        step={50}
                        placeholder="—"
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
                        min={0}
                        max={9999}
                        step={50}
                        placeholder="—"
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
              </div>
            </div>
          )}

          {/* 探索対象レアリティフィルタ（ALL / S / A / B） */}
          <div className="roster-field">
            <span className="editor-label">{t('finder.rarityFilterLabel')}</span>
            <div
              className="roster-seg-group roster-rarity-group"
              role="group"
              aria-label={t('finder.rarityFilterAria')}
              {...tooltip.bind(
                {
                  title: t('finder.rarityFilterTipTitle'),
                  lines: [t('finder.rarityFilterTipLine')],
                  accent: 'amber',
                },
                { includeFocus: false }
              )}
            >
              <button
                type="button"
                className={`roster-seg-btn roster-rarity-btn${
                  selectedRarities.length === 0 ? ' active' : ''
                }`}
                aria-pressed={selectedRarities.length === 0}
                onClick={() => setSelectedRarities([])}
              >
                {t('finder.rarityFilterAll')}
              </button>
              {(['S', 'A', 'B'] as const).map((r) => {
                const isSelected = selectedRarities.includes(r);
                return (
                  <button
                    key={r}
                    type="button"
                    className={`roster-seg-btn roster-rarity-btn is-rarity-${r}${
                      isSelected ? ' active' : ''
                    }`}
                    aria-pressed={isSelected}
                    onClick={() => toggleFinderRarity(r)}
                  >
                    {r}
                  </button>
                );
              })}
            </div>
          </div>

          {/* 未所持刻印を除外（既定 ON・助戦キャラ時は自動バイパス） */}
          <label
            className={`finder-checkbox-row${isTargetAssist ? ' is-bypassed' : ''}`}
            {...tooltip.bind(
              {
                title: t('finder.excludeUnownedTipTitle'),
                lines: [
                  ...(isTargetAssist ? [t('finder.unownedBypassedTipLine')] : []),
                  t('finder.excludeUnownedTipLine'),
                ],
                accent: isTargetAssist ? 'cyan' : 'amber',
              },
              { includeFocus: false }
            )}
          >
            <input
              type="checkbox"
              checked={excludeUnowned}
              disabled={isTargetAssist}
              onChange={(e) => setExcludeUnowned(e.target.checked)}
            />
            <span>{t('finder.excludeUnownedLabel', { count: catalogUnownedCount })}</span>
            {isTargetAssist && (
              <span className="badge badge-muted">{t('finder.unownedBypassedBadge')}</span>
            )}
          </label>

          {/* 1セット限定の上限を考慮（既定 ON） */}
          <label
            className="finder-checkbox-row"
            {...tooltip.bind(
              {
                title: t('finder.enforceCopyLimitTipTitle'),
                lines: [t('finder.enforceCopyLimitTipLine')],
                accent: 'violet',
              },
              { includeFocus: false }
            )}
          >
            <input
              type="checkbox"
              checked={enforceCopyLimit}
              onChange={(e) => setEnforceCopyLimit(e.target.checked)}
            />
            <span>{t('finder.enforceCopyLimitLabel')}</span>
          </label>

          {/* 他キャラ装着中の刻印を除外 */}
          <label
            className="finder-checkbox-row"
            {...tooltip.bind(
              {
                title: t('finder.excludeEquippedTipTitle'),
                lines: [t('finder.excludeEquippedTipLine')],
                accent: 'cyan',
              },
              { includeFocus: false }
            )}
          >
            <input
              type="checkbox"
              checked={excludeOtherAlliesEquipped}
              onChange={(e) => setExcludeOtherAlliesEquipped(e.target.checked)}
            />
            <span>{t('finder.excludeEquippedLabel')}</span>
          </label>
        </div>
      </section>

      {/* 2. 現行装備ベースライン＆探索メタバー */}
      {finderResult && (
        <>
          <section className="editor-card finder-baseline-card">
            <div className="finder-baseline-head">
              <strong>{t('finder.baselineTitle')}</strong>
              <span className="badge badge-info">
                {finderResult.baseline.estimatedDamage !== null &&
                finderResult.baseline.estimatedDamage !== undefined
                  ? t('finder.baselineEstDmg', {
                      dmg: formatEstimatedDamage(finderResult.baseline.estimatedDamage),
                      mult: (
                        finderResult.baseline.multiplierScore ?? finderResult.baseline.score
                      ).toFixed(2),
                    })
                  : t('finder.baselineScore', {
                      score: finderResult.baseline.score.toFixed(2),
                    })}
              </span>
            </div>
            <div className="finder-cb-chip-row">
              {renderCrimebrandChips(finderResult.baseline.crimebrandIds)}
            </div>
            <div className="finder-meta-bar">
              <span className="pane-subtitle">
                {t('finder.metaStats', {
                  count: finderResult.meta.evaluatedLoadouts,
                  ms: finderResult.meta.elapsedMs.toFixed(1),
                  hits: finderResult.meta.evaluatedHitCount,
                })}
              </span>
              <div className="finder-meta-badges">
                {!isTargetAssist &&
                  excludeUnowned &&
                  (finderResult.meta.excludedUnownedCount ?? 0) > 0 && (
                  <span
                    className="badge badge-unowned"
                    {...tooltip.bind(
                      {
                        title: t('finder.excludedUnownedMetaTipTitle'),
                        lines: [
                          t('finder.excludedUnownedMetaTipLine', {
                            count: finderResult.meta.excludedUnownedCount ?? 0,
                          }),
                        ],
                        accent: 'amber',
                      },
                      { includeFocus: false }
                    )}
                  >
                    {t('finder.excludedUnownedMeta', {
                      count: finderResult.meta.excludedUnownedCount ?? 0,
                    })}
                  </span>
                )}
                {enforceCopyLimit && (finderResult.meta.excludedCopyLimitCount ?? 0) > 0 && (
                  <span
                    className="badge badge-copy-limit"
                    {...tooltip.bind(
                      {
                        title: t('finder.excludedCopyLimitMetaTipTitle'),
                        lines: [
                          t('finder.excludedCopyLimitMetaTipLine', {
                            count: finderResult.meta.excludedCopyLimitCount ?? 0,
                          }),
                        ],
                        accent: 'violet',
                      },
                      { includeFocus: false }
                    )}
                  >
                    {t('finder.excludedCopyLimitMeta', {
                      count: finderResult.meta.excludedCopyLimitCount ?? 0,
                    })}
                  </span>
                )}
                {excludeCoreBreakEffects && (finderResult.meta.excludedCoreBreakCount ?? 0) > 0 && (
                  <span
                    className="badge badge-info"
                    {...tooltip.bind(
                      {
                        title: t('finder.excludedCoreBreakMetaTipTitle'),
                        lines: [
                          t('finder.excludedCoreBreakMetaTipLine', {
                            count: finderResult.meta.excludedCoreBreakCount ?? 0,
                          }),
                        ],
                        accent: 'cyan',
                      },
                      { includeFocus: false }
                    )}
                  >
                    {t('finder.excludedCoreBreakMeta', {
                      count: finderResult.meta.excludedCoreBreakCount ?? 0,
                    })}
                  </span>
                )}
                {damageTypeFilter !== 'all' &&
                  (finderResult.meta.excludedDamageTypeCount ?? 0) > 0 && (
                    <span
                      className="badge badge-info"
                      {...tooltip.bind(
                        {
                          title: t('finder.excludedDamageTypeMetaTipTitle'),
                          lines: [
                            t('finder.excludedDamageTypeMetaTipLine', {
                              affinity:
                                damageTypeFilter === 'physical'
                                  ? t('finder.damageAffinityPhysical')
                                  : damageTypeFilter === 'magic'
                                    ? t('finder.damageAffinityMagic')
                                    : t('finder.damageAffinityTrue'),
                              count: finderResult.meta.excludedDamageTypeCount ?? 0,
                            }),
                          ],
                          accent: 'cyan',
                        },
                        { includeFocus: false }
                      )}
                    >
                      {t('finder.excludedDamageTypeMeta', {
                        count: finderResult.meta.excludedDamageTypeCount ?? 0,
                      })}
                    </span>
                  )}
                {activeCritMode === 'all_crit' &&
                  minAllCritProbability > 0 &&
                  (finderResult.meta.excludedByMinAllCritProbCount ?? 0) > 0 && (
                    <span
                      className="badge badge-warning"
                      {...tooltip.bind(
                        {
                          title: t('finder.excludedMinCritMetaTipTitle'),
                          lines: [
                            t('finder.excludedMinCritMetaTipLine', {
                              pct: (minAllCritProbability * 100).toFixed(1).replace(/\.0$/, ''),
                              count: finderResult.meta.excludedByMinAllCritProbCount ?? 0,
                            }),
                          ],
                          accent: 'amber',
                        },
                        { includeFocus: false }
                      )}
                    >
                      {t('finder.excludedMinCritMeta', {
                        count: finderResult.meta.excludedByMinAllCritProbCount ?? 0,
                      })}
                    </span>
                  )}
                {finderResult.meta.wasPruned && (
                  <span
                    className="badge badge-warning"
                    {...tooltip.bind(
                      {
                        title: t('finder.prunedTipTitle'),
                        lines: [
                          t('finder.prunedTipLine', {
                            total: finderResult.meta.totalLegalEstimate,
                            evaluated: finderResult.meta.evaluatedLoadouts,
                          }),
                        ],
                        accent: 'amber',
                      },
                      { includeFocus: false }
                    )}
                  >
                    {t('finder.prunedBadge')}
                  </span>
                )}
              </div>
            </div>
            {!isTargetAssist &&
              excludeUnowned &&
              finderResult.baseline.crimebrandIds.some((id) => unownedCrimebrandSet.has(id)) && (
                <div className="finder-fallback-note">{t('finder.baselineHasUnownedNote')}</div>
              )}
            {baselineHasCopyLimitConflict && (
              <div className="finder-fallback-note">{t('finder.baselineHasCopyLimitNote')}</div>
            )}
            {finderResult.meta.evaluatedHitCount === 0 && (
              <div className="finder-fallback-note">{t('finder.noHitsNotice')}</div>
            )}
          </section>

          {/* 3. ランキング一覧カード */}
          <section className="finder-rankings-section">
            <div className="finder-section-head">
              <strong>
                {t('finder.rankingsTitle', { count: finderResult.rankings.length })}
              </strong>
            </div>

            <div className="finder-ranking-list">
              {finderResult.rankings.length === 0 && finderResult.emptyReason && (
                <div className="finder-empty-cutoff-box" role="status">
                  <p>{finderResult.emptyReason}</p>
                  {activeCritMode === 'all_crit' && minAllCritProbability > 0 && (
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      onClick={() => setMinAllCritProbability(0)}
                    >
                      {t('finder.emptyCutoffRelaxBtn')}
                    </button>
                  )}
                </div>
              )}
              {finderResult.rankings.map((cand) => {
                const candKey = `${cand.rank}:${cand.crimebrandIds.join(',')}`;
                const delta = formatDeltaBadge(cand.deltaPct, cand.deltaScore);
                const detailCount =
                  cand.activeHighlights.length + cand.inactiveReasons.length;
                const isDetailsOpen = Boolean(expandedDetailMap[candKey]);
                const isBlocked = Boolean(cand.isCopyLimitBlocked);
                const displayRank = cand.availableRank ?? cand.rank;
                const conflictHolderIds = Array.from(
                  new Set((cand.copyLimitConflicts ?? []).flatMap((c) => c.holderUnitIds))
                );
                const holderNames = conflictHolderIds
                  .map((uid) => resolveActorName(sim.dataset, uid, locale))
                  .join(', ');
                const hasOneSetConflict = (cand.copyLimitConflicts ?? []).some(
                  (c) => sim.dataset.crimebrands[c.crimebrandId]?.max_copies === 1
                );

                return (
                  <div
                    key={candKey}
                    className={`finder-rank-card${cand.isCurrent && !isBlocked ? ' is-current' : ''}${
                      !isBlocked && displayRank === 1 && !cand.isCurrent ? ' is-top-pick' : ''
                    }${isBlocked ? ' is-copy-limit-blocked' : ''}`}
                  >
                    <div className="finder-rank-main">
                      <div className="finder-rank-left">
                        <div className="finder-rank-top-row">
                          {isBlocked ? (
                            <span className="finder-rank-badge is-in-use">
                              {t('finder.inUseBadge')}
                            </span>
                          ) : (
                            <span
                              className={`finder-rank-badge${
                                displayRank === 1
                                  ? ' is-gold'
                                  : displayRank === 2
                                    ? ' is-silver'
                                    : displayRank === 3
                                      ? ' is-bronze'
                                      : ''
                              }${tiedRankSet.has(displayRank) ? ' is-tied' : ''}`}
                              {...(tiedRankSet.has(displayRank)
                                ? tooltip.bind(
                                    {
                                      title: t('finder.tiedRankTipTitle', { rank: displayRank }),
                                      lines: [t('finder.tiedRankTipLine')],
                                      accent: 'cyan',
                                    },
                                    { includeFocus: false }
                                  )
                                : {})}
                            >
                              #{displayRank}
                            </span>
                          )}
                          <div className="finder-cb-chip-row">
                            {renderCrimebrandChips(cand.crimebrandIds, cand.freeSlots)}
                          </div>
                          {cand.assumedRequirements &&
                            cand.assumedRequirements.length > 0 &&
                            cand.assumedRequirements.map((req) => {
                              const actionLabel = getAssumedActionLabel(req);
                              const relatedCbs = (cand.assumedDetails ?? [])
                                .filter((d) => d.requirements.includes(req))
                                .map((d) => {
                                  const cbSpec = sim.dataset.crimebrands[d.crimebrandId];
                                  return cbSpec
                                    ? resolveText(cbSpec.name, cbSpec.id)
                                    : d.crimebrandId;
                                });
                              return (
                                <span
                                  key={`req-${req}`}
                                  className="finder-needs-action-badge"
                                  {...tooltip.bind(
                                    {
                                      title: t('finder.needsActionTipTitle'),
                                      lines: [
                                        relatedCbs.length > 0
                                          ? t('finder.needsActionTipDetail', {
                                              crimebrands: relatedCbs.join(' / '),
                                              action: actionLabel,
                                            })
                                          : t('finder.needsActionTipGeneric', {
                                              action: actionLabel,
                                            }),
                                      ],
                                      accent: 'amber',
                                    },
                                    { includeFocus: false }
                                  )}
                                >
                                  {t('finder.needsActionBadge', { action: actionLabel })}
                                </span>
                              );
                            })}
                          {isBlocked && hasOneSetConflict && (
                            <span className="badge badge-copy-limit">
                              {t('roster.oneSetBadge')}
                            </span>
                          )}
                          {isBlocked && holderNames && (
                            <span className="badge badge-ally-equipped">
                              {t('roster.equippedByAllyBadge', { allies: holderNames })}
                            </span>
                          )}
                        </div>

                        <div className="finder-score-row">
                          {scoreMetric === 'estimated_damage' &&
                          cand.estimatedDamage !== null &&
                          cand.estimatedDamage !== undefined ? (
                            <>
                              <strong className="finder-score-val">
                                {formatEstimatedDamage(cand.estimatedDamage)}
                              </strong>
                              <span className="finder-score-sub">
                                {formatMultiplier(cand.multiplierScore ?? 0)}
                              </span>
                            </>
                          ) : (
                            <>
                              <strong className="finder-score-val">
                                {formatMultiplier(cand.multiplierScore ?? cand.score)}
                              </strong>
                              {cand.estimatedDamage !== null &&
                                cand.estimatedDamage !== undefined && (
                                  <span className="finder-score-sub">
                                    {formatEstimatedDamage(cand.estimatedDamage)}
                                  </span>
                                )}
                            </>
                          )}
                          <span
                            className={`finder-delta-badge ${delta.cls}`}
                            {...tooltip.bind(
                              {
                                title: t('finder.deltaScoreTipTitle'),
                                lines: [
                                  cand.estimatedDamage !== null &&
                                  cand.estimatedDamage !== undefined
                                    ? t('finder.deltaEstDmgTipLine', {
                                        dmg: formatEstimatedDamage(cand.estimatedDamage),
                                        mult: (cand.multiplierScore ?? cand.score).toFixed(2),
                                        delta: delta.text,
                                      })
                                    : t('finder.deltaScoreTipLine', {
                                        score: cand.score.toFixed(2),
                                        delta: `${cand.deltaScore >= 0 ? '+' : ''}${cand.deltaScore.toFixed(2)}x`,
                                      }),
                                ],
                                accent:
                                  delta.cls === 'is-positive'
                                    ? 'emerald'
                                    : delta.cls === 'is-negative'
                                      ? 'dmg'
                                      : 'cyan',
                              },
                              { includeFocus: false }
                            )}
                          >
                            {delta.text}
                          </span>
                          {cand.roleTags.length > 0 && (
                            <div className="finder-role-tags">
                              {cand.roleTags.map((tg) => (
                                <span key={tg} className="roster-mini-tag">
                                  {getRoleTagLabel(tg)}
                                </span>
                              ))}
                            </div>
                          )}
                          {(cand.critSummary?.critCapableHitCount ?? 0) > 0 && (
                            <div
                              className="finder-crit-pills"
                              {...tooltip.bind(
                                {
                                  title: t('finder.critProbTipTitle'),
                                  lines: [
                                    t('finder.critProbTipAllCrit', {
                                      pct: formatFinderProbPct(cand.allCritProbability),
                                      attempts: formatFinderAttempts(cand.expectedAllCritAttempts),
                                    }),
                                    t('finder.critProbTipAllMiss', {
                                      pct: formatFinderProbPct(cand.allMissProbability),
                                      uncertain: cand.critSummary?.uncertainCritHitCount ?? 0,
                                      guaranteed:
                                        cand.critSummary?.guaranteedOrFullCritHitCount ?? 0,
                                    }),
                                    ...(cand.minHitCritRate !== null
                                      ? [
                                          t('finder.critProbTipMinHit', {
                                            pct: formatFinderProbPct(cand.minHitCritRate),
                                            capable: cand.critSummary?.critCapableHitCount ?? 0,
                                          }),
                                        ]
                                      : []),
                                  ],
                                  accent:
                                    cand.allCritProbability >= 0.999
                                      ? 'emerald'
                                      : cand.allCritProbability >= 0.2
                                        ? 'cyan'
                                        : 'amber',
                                },
                                { includeFocus: false }
                              )}
                            >
                              <span className="badge badge-crit-prob">
                                {t('finder.critProbBadge', {
                                  pct: formatFinderProbPct(cand.allCritProbability),
                                })}
                              </span>
                              {cand.minHitCritRate !== null && (
                                <span className="badge badge-muted">
                                  {t('finder.critMinHitBadge', {
                                    pct: formatFinderProbPct(cand.minHitCritRate),
                                  })}
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="finder-rank-action">
                        {isBlocked ? (
                          <button
                            type="button"
                            className="btn btn-sm btn-transfer"
                            onClick={() =>
                              onReplaceUnitCrimebrandsWithTransfer(
                                effectiveUnitId,
                                cand.crimebrandIds
                              )
                            }
                            {...tooltip.bind({
                              title: t('finder.swapTryOnTipTitle'),
                              lines: [t('finder.swapTryOnTipLine', { from: holderNames })],
                              accent: 'amber',
                            })}
                          >
                            {t('finder.swapTryOnBtn')}
                          </button>
                        ) : cand.isCurrent ? (
                          <span className="badge badge-wave-optimal">
                            {t('finder.equippedBadge')}
                          </span>
                        ) : (
                          <button
                            type="button"
                            className="btn btn-sm btn-primary"
                            onClick={() =>
                              onReplaceUnitCrimebrands(effectiveUnitId, cand.crimebrandIds)
                            }
                            {...tooltip.bind({
                              title: t('finder.tryOnTipTitle'),
                              lines: [t('finder.tryOnTipLine')],
                              accent: 'emerald',
                            })}
                          >
                            {t('finder.tryOnBtn')}
                          </button>
                        )}
                      </div>
                    </div>

                    {/* 発動効果ハイライト ＆ 未発動理由（簡潔ピル＋折りたたみ展開） */}
                    {detailCount > 0 && (
                      <div className="finder-effects-box">
                        <div className="finder-effects-preview">
                          {cand.activeHighlights.slice(0, 2).map((h, i) => (
                            <span key={`ah-${i}`} className="finder-effect-pill is-active">
                              ✓ {h}
                            </span>
                          ))}
                          {cand.activeHighlights.length === 0 &&
                            cand.inactiveReasons.slice(0, 1).map((r, i) => (
                              <span key={`ir-${i}`} className="finder-effect-pill is-inactive">
                                ✕ {r}
                              </span>
                            ))}
                          {(detailCount > 2 ||
                            (cand.activeHighlights.length > 0 &&
                              cand.inactiveReasons.length > 0)) && (
                            <button
                              type="button"
                              className="finder-details-toggle"
                              aria-expanded={isDetailsOpen}
                              onClick={() =>
                                setExpandedDetailMap((prev) => ({
                                  ...prev,
                                  [candKey]: !prev[candKey],
                                }))
                              }
                            >
                              {isDetailsOpen
                                ? t('finder.detailsToggleClose')
                                : t('finder.detailsToggleOpen', { count: detailCount })}
                            </button>
                          )}
                        </div>

                        {isDetailsOpen && (
                          <div className="finder-effects-expanded">
                            {cand.activeHighlights.length > 0 && (
                              <div className="finder-effect-group">
                                <span className="finder-effect-group-title is-active">
                                  {t('finder.highlightsLabel')}
                                </span>
                                {cand.activeHighlights.map((h, i) => (
                                  <div key={`ex-ah-${i}`} className="finder-effect-line is-active">
                                    ✓ {h}
                                  </div>
                                ))}
                              </div>
                            )}
                            {cand.inactiveReasons.length > 0 && (
                              <div className="finder-effect-group">
                                <span className="finder-effect-group-title is-inactive">
                                  {t('finder.inactiveLabel')}
                                </span>
                                {cand.inactiveReasons.map((r, i) => (
                                  <div
                                    key={`ex-ir-${i}`}
                                    className="finder-effect-line is-inactive"
                                  >
                                    ✕ {r}
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>

          {/* 3.5. 発動仮定 OFF 時：アクション追加で伸びる有力刻印セクション（案A） */}
          {!assumeConditionalTriggers &&
            finderResult.conditionalPotentials &&
            finderResult.conditionalPotentials.length > 0 && (
              <section className="editor-card finder-potentials-card">
                <div className="editor-card-head">
                  <strong>
                    {t('finder.conditionalPotentialsTitle', {
                      count: finderResult.conditionalPotentials.length,
                    })}
                  </strong>
                </div>
                <div className="pane-subtitle">{t('finder.conditionalPotentialsDesc')}</div>
                <div className="finder-utility-list">
                  {finderResult.conditionalPotentials.map((pot) => {
                    const cb = sim.dataset.crimebrands[pot.crimebrandId];
                    const cbName = cb ? resolveText(cb.name, cb.id) : pot.crimebrandId;
                    const rarity = cb?.rarity ?? 'S';
                    const slots = normalizeCrimebrandSlots(cb?.slots);
                    const slotsLabel = formatSlotsRoman(slots);
                    const holders = pot.copyLimitHolders ?? [];
                    const isPotBlocked = holders.length > 0;
                    const holderNames = holders
                      .map((uid) => resolveActorName(sim.dataset, uid, locale))
                      .join(', ');
                    const targetMask = slots.reduce((m, s) => m | (1 << (s - 1)), 0);
                    const keptIds = finderResult.baseline.crimebrandIds.filter((id) => {
                      if (id === pot.crimebrandId) return false;
                      const curSpec = sim.dataset.crimebrands[id];
                      const curSlots = normalizeCrimebrandSlots(curSpec?.slots);
                      const curMask = curSlots.reduce((m, s) => m | (1 << (s - 1)), 0);
                      return (curMask & targetMask) === 0;
                    });
                    const suggestedIds = [...keptIds, pot.crimebrandId];
                    const isAlreadyEquipped = finderResult.baseline.crimebrandIds.includes(
                      pot.crimebrandId
                    );

                    return (
                      <div
                        key={pot.crimebrandId}
                        className={`finder-utility-row${
                          isPotBlocked ? ' is-copy-limit-blocked' : ''
                        }`}
                      >
                        <div
                          className="finder-utility-info"
                          {...tooltip.bind(
                            {
                              title: `${cbName} [${slotsLabel}]`,
                              lines: [
                                resolveText(pot.reason),
                                ...buildCbTooltipLines(cb, pot.crimebrandId),
                              ],
                              badge:
                                cb?.max_copies === 1
                                  ? `${rarity} · ${t('roster.oneSetBadge')}`
                                  : rarity,
                              accent: 'amber',
                            },
                            { includeFocus: false }
                          )}
                        >
                          <div className="finder-rank-top-row">
                            <span className={`badge badge-rarity-${rarity}`}>{rarity}</span>
                            <span className="finder-cb-slot-tag">{slotsLabel}</span>
                            <strong>{cbName}</strong>
                            {pot.requiredActions.map((req) => (
                              <span key={`pot-${req}`} className="finder-needs-action-badge">
                                {t('finder.needsActionBadge', {
                                  action: getAssumedActionLabel(req),
                                })}
                              </span>
                            ))}
                            <span className="finder-delta-badge is-positive">
                              {t('finder.conditionalPotentialDelta', {
                                pct: pot.potentialDeltaPct.toFixed(1),
                              })}
                            </span>
                            {isPotBlocked && holderNames && (
                              <span className="badge badge-ally-equipped">
                                {t('roster.equippedByAllyBadge', { allies: holderNames })}
                              </span>
                            )}
                          </div>
                          <div className="pane-subtitle">{resolveText(pot.reason)}</div>
                        </div>
                        <div className="finder-rank-action">
                          {isPotBlocked ? (
                            <button
                              type="button"
                              className="btn btn-sm btn-transfer"
                              onClick={() =>
                                onReplaceUnitCrimebrandsWithTransfer(
                                  effectiveUnitId,
                                  suggestedIds
                                )
                              }
                              {...tooltip.bind({
                                title: t('finder.swapTryOnTipTitle'),
                                lines: [t('finder.swapTryOnTipLine', { from: holderNames })],
                                accent: 'amber',
                              })}
                            >
                              {t('finder.swapTryOnBtn')}
                            </button>
                          ) : isAlreadyEquipped ? (
                            <span className="badge badge-wave-optimal">
                              {t('finder.equippedBadge')}
                            </span>
                          ) : (
                            <button
                              type="button"
                              className="btn btn-sm btn-primary"
                              onClick={() =>
                                onReplaceUnitCrimebrands(effectiveUnitId, suggestedIds)
                              }
                              {...tooltip.bind({
                                title: t('finder.tryOnTipTitle'),
                                lines: [t('finder.tryOnTipLine')],
                                accent: 'emerald',
                              })}
                            >
                              {t('finder.tryOnBtn')}
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            )}

          {/* 4. 参考候補セクション（エネルギー回復・破核・召喚系など・折りたたみ可能） */}
          {finderResult.utilityReferences.length > 0 && (
            <section className="editor-card finder-utility-card">
              <button
                type="button"
                className="finder-utility-head"
                aria-expanded={utilityOpen}
                onClick={() => setUtilityOpen((prev) => !prev)}
              >
                <span>{utilityOpen ? '▾' : '▸'}</span>
                <strong>
                  {t('finder.utilityTitle', {
                    count: finderResult.utilityReferences.length,
                  })}
                </strong>
              </button>

              {utilityOpen && (
                <div className="finder-utility-body">
                  <div className="pane-subtitle">{t('finder.utilityDesc')}</div>
                  <div className="finder-utility-list">
                    {finderResult.utilityReferences.map((uRef) => {
                      const cb = sim.dataset.crimebrands[uRef.crimebrandId];
                      const cbName = cb ? resolveText(cb.name, cb.id) : uRef.crimebrandId;
                      const rarity = cb?.rarity ?? 'S';
                      const slotsLabel = formatSlotsRoman(uRef.slots);
                      const holders = uRef.copyLimitHolders ?? [];
                      const isUtilBlocked = holders.length > 0;
                      const holderNames = holders
                        .map((uid) => resolveActorName(sim.dataset, uid, locale))
                        .join(', ');
                      return (
                        <div
                          key={uRef.crimebrandId}
                          className={`finder-utility-row${
                            isUtilBlocked ? ' is-copy-limit-blocked' : ''
                          }`}
                        >
                          <div
                            className="finder-utility-info"
                            {...tooltip.bind(
                              {
                                title: `${cbName} [${slotsLabel}]`,
                                lines: [
                                  ...(isUtilBlocked
                                    ? [t('finder.swapTryOnTipLine', { from: holderNames })]
                                    : []),
                                  ...buildCbTooltipLines(cb, uRef.crimebrandId),
                                ],
                                badge:
                                  cb?.max_copies === 1
                                    ? `${rarity} · ${t('roster.oneSetBadge')}`
                                    : rarity,
                                accent: isUtilBlocked
                                  ? 'amber'
                                  : rarity === 'S'
                                    ? 'amber'
                                    : rarity === 'A'
                                      ? 'violet'
                                      : 'cyan',
                              },
                              { includeFocus: false }
                            )}
                          >
                            <div className="finder-rank-top-row">
                              {isUtilBlocked && (
                                <span className="finder-rank-badge is-in-use">
                                  {t('finder.inUseBadge')}
                                </span>
                              )}
                              <span className={`badge badge-rarity-${rarity}`}>{rarity}</span>
                              <span className="finder-cb-slot-tag">{slotsLabel}</span>
                              <strong>{cbName}</strong>
                              {isUtilBlocked && cb?.max_copies === 1 && (
                                <span className="badge badge-copy-limit">
                                  {t('roster.oneSetBadge')}
                                </span>
                              )}
                              {isUtilBlocked && holderNames && (
                                <span className="badge badge-ally-equipped">
                                  {t('roster.equippedByAllyBadge', { allies: holderNames })}
                                </span>
                              )}
                              {uRef.roleTags.map((tg) => (
                                <span key={tg} className="roster-mini-tag">
                                  {getRoleTagLabel(tg)}
                                </span>
                              ))}
                            </div>
                            <div className="pane-subtitle">{uRef.slotCompatibilityNote}</div>
                          </div>
                          <div className="finder-rank-action">
                            {isUtilBlocked ? (
                              <button
                                type="button"
                                className="btn btn-sm btn-transfer"
                                onClick={() =>
                                  onReplaceUnitCrimebrandsWithTransfer(
                                    effectiveUnitId,
                                    uRef.suggestedLoadoutIds
                                  )
                                }
                                {...tooltip.bind({
                                  title: t('finder.swapTryOnTipTitle'),
                                  lines: [
                                    uRef.slotCompatibilityNote,
                                    t('finder.swapTryOnTipLine', { from: holderNames }),
                                  ],
                                  accent: 'amber',
                                })}
                              >
                                {t('finder.swapTryOnBtn')}
                              </button>
                            ) : uRef.isCurrentlyEquipped ? (
                              <span className="badge badge-wave-optimal">
                                {t('finder.equippedBadge')}
                              </span>
                            ) : (
                              <button
                                type="button"
                                className="btn btn-sm btn-primary"
                                onClick={() =>
                                  onReplaceUnitCrimebrands(
                                    effectiveUnitId,
                                    uRef.suggestedLoadoutIds
                                  )
                                }
                                {...tooltip.bind({
                                  title: t('finder.tryOnTipTitle'),
                                  lines: [
                                    uRef.slotCompatibilityNote,
                                    t('finder.tryOnTipLine'),
                                  ],
                                  accent: 'cyan',
                                })}
                              >
                                {t('finder.tryOnBtn')}
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </section>
          )}
        </>
      )}
    </div>
  );
}
