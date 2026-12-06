// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { useEffect, useMemo, useState } from 'react';
import {
  OVERFLOW_STAT_BONUS_TABLE,
  resolveComplianceBonus,
  resolveConvictEffectiveBaseStats,
  resolveUnitReforge,
  type SimulationTimeline,
} from '../engine/index.ts';
import { useLocale } from '../i18n/LocaleContext.tsx';
import {
  formatConvictCode,
  isAssistRosterUnit,
  type ChartFile,
  type Convict,
  type Crimebrand,
  type CritEvalMode,
  type FrameAccuracy,
  type RosterEntry,
  type RosterFile,
  type RosterReforgeStage,
} from '../schema/index.ts';
import { CrimebrandFinderPane } from './CrimebrandFinderPane.tsx';
import type { OwnershipState } from './ownership_store.ts';
import {
  clampRosterLevel,
  clampSkillLevel,
  MOBILE_SKILL_PRESETS,
  type ViewportLayoutMode,
} from './viewport_layout.ts';
import {
  buildComplianceOptions,
  extractCrimebrandTags,
  filterConvicts,
  filterCrimebrands,
  formatCrimebrandSlotStats,
  getConflictingCrimebrandIds,
  getOtherAlliesEquippingCrimebrand,
  getReforgeExAnchorOptions,
  getReforgeStageUnlockBadges,
  getUnitCrimebrandSlots,
  MAX_ROSTER_UNITS,
  resolveSelectedComplianceOptionValue,
  setRosterReforgeExAnchor,
  setRosterUnitReforgeStage,
  shouldShowLegacyReforgeAtkInput,
  toggleRosterReforgeJumpStage,
  toggleRosterReforgeStatNode,
  toggleRosterUnitReforgeAnchor,
  type ConvictProfessionFilter,
  type CrimebrandCategoryTag,
  type CrimebrandRarityFilter,
  type CrimebrandSlotFilter,
  type RosterUnitParamsPatch,
} from './roster_editor.ts';
import { useTooltip } from './TooltipLayer.tsx';
import type {
  CrimebrandFinderPresetRequest,
  RosterSubView,
  TimeDisplayMode,
} from './types.ts';
import {
  getTendencyColor,
  getTendencyDisplayName,
  getTendencyShort,
  resolveActorName,
} from './view_helpers.ts';

export interface RosterEditorPaneProps {
  sim: SimulationTimeline;
  draftRoster: RosterFile;
  draftChart: ChartFile;
  subView: RosterSubView;
  onChangeSubView: (subView: RosterSubView) => void;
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
  finderPresetRequest?: CrimebrandFinderPresetRequest | null;
  isRosterDirty: boolean;
  canUndoRoster: boolean;
  canRedoRoster: boolean;
  onUndoRoster: () => void;
  onRedoRoster: () => void;
  onResetRoster: () => void;
  onCopyRosterYaml: () => void;
  rosterYamlCopied: boolean;
  onDownloadRosterYaml: () => void;
  activePotestasId: string;
  onSelectPotestas: (potestasId: string) => void;
  onUpdateUnitParams: (unitId: string, patch: RosterUnitParamsPatch) => void;
  onSetAllSkillLevels: (unitId: string, level: number) => void;
  onSetUnitAssist: (unitId: string, isAssist: boolean) => void;
  onEquipCrimebrand: (unitId: string, crimebrandId: string) => void;
  onUnequipCrimebrand: (unitId: string, crimebrandId: string) => void;
  onTransferCrimebrand: (toUnitId: string, crimebrandId: string) => void;
  onReplaceUnitCrimebrands: (unitId: string, crimebrandIds: readonly string[]) => void;
  onReplaceUnitCrimebrandsWithTransfer: (unitId: string, crimebrandIds: readonly string[]) => void;
  onAddConvictToRoster: (convictId: string) => void;
  onRemoveConvictFromRoster: (unitId: string) => void;
  onReplaceConvictInRoster: (oldUnitId: string, newConvictId: string) => void;
  ownershipState: OwnershipState;
  onToggleCrimebrandOwned: (crimebrandId: string) => void;
  onToggleConvictOwned: (convictId: string) => void;
  onResetUnownedCrimebrands: () => void;
  onHoverSource: (unitId: string | null) => void;
  enemyDefOverride?: number | null;
  enemyMdfOverride?: number | null;
  onChangeEnemyDefOverride?: (val: number | null) => void;
  onChangeEnemyMdfOverride?: (val: number | null) => void;
  critMode?: CritEvalMode;
  onChangeCritMode?: (mode: CritEvalMode) => void;
  viewportMode?: ViewportLayoutMode;
}

const SHACKLE_LEVELS = [0, 1, 2, 3, 4, 5] as const;
const QUICK_CHAR_LEVELS = [70, 80, 90] as const;
const OVERFLOW_LEVELS = [0, 1, 2, 3] as const;
const ECB_LEVELS = [0, 1, 2, 3] as const;
const SKILL_PRESETS = [7, 9, 10] as const;
const SLOT_FILTERS: readonly CrimebrandSlotFilter[] = ['all', 1, 2, 3];
const RARITY_FILTERS: readonly CrimebrandRarityFilter[] = ['all', 'S', 'A', 'B'];
const PROFESSION_FILTERS: readonly ConvictProfessionFilter[] = [
  'all',
  'endura',
  'fury',
  'umbra',
  'reticle',
  'arcane',
  'catalyst',
];
const TAG_FILTERS: readonly CrimebrandCategoryTag[] = [
  'all',
  'damage',
  'energy',
  'core',
  'conditional',
  'opening',
];

function slotToRoman(slot: number): string {
  if (slot === 1) return 'I';
  if (slot === 2) return 'II';
  return 'III';
}

function formatSlotsRoman(slots: readonly number[]): string {
  const normalized = slots.length > 0 ? slots : [1, 2, 3];
  return normalized.map((s) => slotToRoman(s)).join('/');
}

export function RosterEditorPane({
  sim,
  draftRoster,
  draftChart,
  subView,
  onChangeSubView,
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
  finderPresetRequest,
  isRosterDirty,
  canUndoRoster,
  canRedoRoster,
  onUndoRoster,
  onRedoRoster,
  onResetRoster,
  onCopyRosterYaml,
  rosterYamlCopied,
  onDownloadRosterYaml,
  activePotestasId,
  onSelectPotestas,
  onUpdateUnitParams,
  onSetAllSkillLevels,
  onSetUnitAssist,
  onEquipCrimebrand,
  onUnequipCrimebrand,
  onTransferCrimebrand,
  onReplaceUnitCrimebrands,
  onReplaceUnitCrimebrandsWithTransfer,
  onAddConvictToRoster,
  onRemoveConvictFromRoster,
  onReplaceConvictInRoster,
  ownershipState,
  onToggleCrimebrandOwned,
  onToggleConvictOwned,
  onResetUnownedCrimebrands,
  onHoverSource,
  enemyDefOverride = null,
  enemyMdfOverride = null,
  onChangeEnemyDefOverride,
  onChangeEnemyMdfOverride,
  critMode = 'expected',
  onChangeCritMode,
  viewportMode = 'desktop',
}: RosterEditorPaneProps) {
  const { locale, t, resolveText } = useLocale();
  const tooltip = useTooltip();
  const isMobileViewport = viewportMode !== 'desktop';
  const [cbTextSearchOpen, setCbTextSearchOpen] = useState(false);
  const [memberTextSearchOpen, setMemberTextSearchOpen] = useState(false);

  const [expandedUnitId, setExpandedUnitId] = useState<string | null>(
    () => draftRoster.entries[0]?.convict_id ?? null
  );
  const [reforgeUnlockEditByUnit, setReforgeUnlockEditByUnit] = useState<
    Record<string, boolean>
  >({});
  const [pickerOpenUnitId, setPickerOpenUnitId] = useState<string | null>(null);
  const [memberPickerMode, setMemberPickerMode] = useState<
    { kind: 'add' } | { kind: 'replace'; targetUnitId: string } | null
  >(null);
  const [memberSearchQuery, setMemberSearchQuery] = useState<string>('');
  const [memberRarityFilter, setMemberRarityFilter] = useState<CrimebrandRarityFilter>('all');
  const [memberProfessionFilter, setMemberProfessionFilter] =
    useState<ConvictProfessionFilter>('all');
  const [hideUnownedConvicts, setHideUnownedConvicts] = useState<boolean>(false);

  useEffect(() => {
    setExpandedUnitId(draftRoster.entries[0]?.convict_id ?? null);
    setPickerOpenUnitId(null);
    setMemberPickerMode(null);
  }, [draftRoster.id]);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [rarityFilter, setRarityFilter] = useState<CrimebrandRarityFilter>('all');
  const [slotFilter, setSlotFilter] = useState<CrimebrandSlotFilter>('all');
  const [tagFilter, setTagFilter] = useState<CrimebrandCategoryTag>('all');
  const [hideUnowned, setHideUnowned] = useState<boolean>(false);

  const unownedCrimebrandSet = useMemo(
    () => new Set<string>(ownershipState.unownedCrimebrandIds),
    [ownershipState.unownedCrimebrandIds]
  );
  const unownedConvictSet = useMemo(
    () => new Set<string>(ownershipState.unownedConvictIds),
    [ownershipState.unownedConvictIds]
  );
  const unownedCbCount = ownershipState.unownedCrimebrandIds.length;
  const unownedConvictCount = ownershipState.unownedConvictIds.length;

  const deployedUnitIds = useMemo(
    () => new Set<string>(draftRoster.entries.map((e) => e.convict_id)),
    [draftRoster.entries]
  );
  const isAtMaxUnits = draftRoster.entries.length >= MAX_ROSTER_UNITS;
  const canRemoveUnits = draftRoster.entries.length > 1;
  const remainingSlots = Math.max(0, MAX_ROSTER_UNITS - draftRoster.entries.length);

  const allConvicts = useMemo(
    () => Object.values(sim.dataset.convicts),
    [sim.dataset.convicts]
  );
  const filteredConvicts = useMemo(
    () =>
      filterConvicts(
        allConvicts,
        {
          query: memberSearchQuery,
          rarityFilter: memberRarityFilter,
          professionFilter: memberProfessionFilter,
          hideUnowned: hideUnownedConvicts,
          unownedIds: unownedConvictSet,
        },
        locale
      ),
    [
      allConvicts,
      memberSearchQuery,
      memberRarityFilter,
      memberProfessionFilter,
      hideUnownedConvicts,
      unownedConvictSet,
      locale,
    ]
  );

  const getFrameAccuracyLabel = (acc: FrameAccuracy): string => {
    switch (acc) {
      case 'measured_gl':
        return t('roster.frameAcc.measured_gl');
      case 'measured_cn':
        return t('roster.frameAcc.measured_cn');
      case 'provisional':
        return t('roster.frameAcc.provisional');
    }
  };

  const getFrameAccuracyDefaultNote = (acc: FrameAccuracy): string => {
    switch (acc) {
      case 'measured_gl':
        return t('roster.frameAccDefaultNote.measured_gl');
      case 'measured_cn':
        return t('roster.frameAccDefaultNote.measured_cn');
      case 'provisional':
        return t('roster.frameAccDefaultNote.provisional');
    }
  };

  const renderFrameAccuracyBadge = (convict: Convict | undefined) => {
    const acc = convict?.frame_accuracy;
    if (!acc) return null;
    const label = getFrameAccuracyLabel(acc);
    const notesText = resolveText(convict.frame_notes);
    const accent = acc === 'measured_gl' ? 'emerald' : acc === 'measured_cn' ? 'cyan' : 'amber';
    return (
      <span
        className={`badge badge-frame-acc is-${acc}`}
        {...tooltip.bind(
          {
            title: t('roster.frameAccTipTitle', { label }),
            lines: [notesText || getFrameAccuracyDefaultNote(acc)],
            accent,
          },
          { stopPropagation: true, includeFocus: false }
        )}
      >
        {label}
      </span>
    );
  };

  const potestasList = useMemo(
    () => Object.values(sim.dataset.chiefPotestas),
    [sim.dataset.chiefPotestas]
  );
  const allCrimebrands = useMemo(
    () => Object.values(sim.dataset.crimebrands),
    [sim.dataset.crimebrands]
  );
  const pickerTargetEntry = useMemo(
    () =>
      pickerOpenUnitId
        ? draftRoster.entries.find((e) => e.convict_id === pickerOpenUnitId)
        : undefined,
    [draftRoster.entries, pickerOpenUnitId]
  );
  const isPickerForAssist = isAssistRosterUnit(pickerTargetEntry);

  const filteredCrimebrands = useMemo(
    () =>
      filterCrimebrands(allCrimebrands, {
        query: searchQuery,
        rarityFilter,
        slotFilter,
        tagFilter,
        hideUnowned: isPickerForAssist ? false : hideUnowned,
        unownedIds: unownedCrimebrandSet,
      }),
    [
      allCrimebrands,
      searchQuery,
      rarityFilter,
      slotFilter,
      tagFilter,
      hideUnowned,
      isPickerForAssist,
      unownedCrimebrandSet,
    ]
  );

  const activePotestas = activePotestasId
    ? sim.dataset.chiefPotestas[activePotestasId]
    : undefined;
  const activePotestasNote = resolveText(activePotestas?.notes ?? activePotestas?.description);

  const rosterFileName = `${draftRoster.id || 'roster'}.yaml`;

  const getTagLabel = (tag: CrimebrandCategoryTag): string => {
    switch (tag) {
      case 'all':
        return t('roster.tagAll');
      case 'damage':
        return t('roster.tagDamage');
      case 'energy':
        return t('roster.tagEnergy');
      case 'core':
        return t('roster.tagCore');
      case 'conditional':
        return t('roster.tagConditional');
      case 'opening':
        return t('roster.tagOpening');
    }
  };

  const renderCrimebrandSummary = (cb: Crimebrand): string => {
    const desc = resolveText(cb.description);
    if (desc.length > 0) {
      return desc;
    }
    const modLabels = cb.modifiers
      .map((m) => resolveText(m.label, m.id))
      .filter((s) => s.length > 0);
    if (modLabels.length > 0) {
      return modLabels.join(' / ');
    }
    return resolveText(cb.notes);
  };

  const buildCrimebrandTooltipLines = (cb: Crimebrand): string[] => {
    const lines: string[] = [];
    if (cb.max_copies === 1) {
      lines.push(t('roster.oneSetTooltipLine'));
    }
    const slotStatsStr = formatCrimebrandSlotStats(cb, locale);
    if (slotStatsStr.length > 0) {
      lines.push(t('roster.slotStatsLine', { stats: slotStatsStr }));
    }
    const summary = renderCrimebrandSummary(cb);
    if (summary.length > 0) {
      lines.push(summary);
    }
    const note = resolveText(cb.notes);
    if (note.length > 0 && note !== summary) {
      lines.push(note);
    }
    return lines;
  };

  const renderUnitCard = (entry: RosterEntry) => {
    const convict = sim.dataset.convicts[entry.convict_id];
    const unitName = resolveActorName(sim.dataset, entry.convict_id, locale);
    const tendencyColor = getTendencyColor(convict?.tendency);
    const tendencyShort = getTendencyShort(convict?.tendency, locale);
    const isExpanded = expandedUnitId === entry.convict_id;
    const isPickerOpen = pickerOpenUnitId === entry.convict_id;
    const slots = getUnitCrimebrandSlots(entry, sim.dataset.crimebrands);
    const ecbName = convict?.ecb ? resolveText(convict.ecb.name) : '';
    const isConvictUnowned = unownedConvictSet.has(entry.convict_id);
    const isAssist = isAssistRosterUnit(entry);
    const effectiveStats = resolveConvictEffectiveBaseStats(convict, entry);
    const isOverflowUnlocked = entry.level === 90;
    const currentOverflowLv = entry.overflow_level ?? 0;
    const complianceBonus = effectiveStats?.complianceBonus ?? resolveComplianceBonus(convict, entry);
    const complianceOptions = buildComplianceOptions(convict, locale);
    const isLegacyComplianceAtk = complianceBonus.source === 'legacy_atk_fallback';
    const selectedComplianceValue = isLegacyComplianceAtk
      ? '__legacy__'
      : String(
          resolveSelectedComplianceOptionValue(
            complianceOptions,
            complianceBonus.pct ?? complianceBonus.maxPct
          )
        );
    const currentReforgeAtk = entry.reforge_atk_bonus ?? 0;

    return (
      <section
        key={entry.convict_id}
        className={`roster-unit-card${isExpanded ? ' is-expanded' : ''}${
          isConvictUnowned ? ' is-unowned' : ''
        }${isAssist ? ' is-assist' : ''}`}
        onMouseEnter={() => onHoverSource(entry.convict_id)}
        onMouseLeave={() => onHoverSource(null)}
      >
        <div className="roster-unit-head-bar">
          <button
            type="button"
            className="roster-unit-head"
            aria-expanded={isExpanded}
            onClick={() =>
              setExpandedUnitId((prev) => (prev === entry.convict_id ? null : entry.convict_id))
            }
          >
            <div className="roster-unit-title">
              <span className="roster-unit-chevron">{isExpanded ? '▾' : '▸'}</span>
              <span className="legend-dot" style={{ background: tendencyColor }} />
              <span
                className="roster-tendency-badge"
                style={{ borderColor: tendencyColor, color: tendencyColor }}
              >
                {tendencyShort}
              </span>
              <strong>{unitName}</strong>
              {renderFrameAccuracyBadge(convict)}
              {isAssist && (
                <span
                  className="badge badge-assist"
                  {...tooltip.bind(
                    {
                      title: t('roster.assistTipTitle'),
                      lines: [t('roster.assistTipLine1'), t('roster.assistTipLine2')],
                      accent: 'cyan',
                    },
                    { stopPropagation: true, includeFocus: false }
                  )}
                >
                  {t('roster.assistBadge')}
                </span>
              )}
              {isConvictUnowned && (
                <span className="badge badge-unowned">{t('roster.unownedBadge')}</span>
              )}
            </div>
            <span className="roster-unit-summary-chip">
              {t('roster.unitSummaryChip', {
                level: entry.level,
                shackle: entry.shackle,
                ecb: entry.ecb_level,
                s0: entry.skills[0],
                s1: entry.skills[1],
                s2: entry.skills[2],
                s3: entry.skills[3],
              })}
            </span>
          </button>
          <div className="roster-unit-head-actions">
            <button
              type="button"
              className={`roster-assist-toggle-btn${isAssist ? ' is-assist' : ''}`}
              aria-pressed={isAssist}
              aria-label={`${t('roster.assistTipTitle')}: ${unitName}`}
              onClick={() => onSetUnitAssist(entry.convict_id, !isAssist)}
              {...tooltip.bind({
                title: t('roster.assistTipTitle'),
                lines: [t('roster.assistTipLine1'), t('roster.assistTipLine2')],
                accent: isAssist ? 'cyan' : 'violet',
              })}
            >
              {t('roster.assistBtn')}
            </button>
            <button
              type="button"
              className={`roster-own-toggle-btn roster-convict-own-btn${
                isConvictUnowned ? ' is-unowned' : ''
              }`}
              aria-pressed={isConvictUnowned}
              aria-label={`${t('roster.toggleConvictOwnedTipTitle')}: ${unitName}`}
              onClick={() => onToggleConvictOwned(entry.convict_id)}
              {...tooltip.bind({
                title: t('roster.toggleConvictOwnedTipTitle'),
                lines: [
                  isConvictUnowned
                    ? t('roster.toggleConvictOwnedToOwned', { name: unitName })
                    : t('roster.toggleConvictOwnedToUnowned', { name: unitName }),
                ],
                accent: isConvictUnowned ? 'amber' : 'cyan',
              })}
            >
              {isConvictUnowned ? t('roster.unownedBtn') : t('roster.ownedBtn')}
            </button>
            <button
              type="button"
              className={`roster-member-action-btn${
                memberPickerMode?.kind === 'replace' &&
                memberPickerMode.targetUnitId === entry.convict_id
                  ? ' is-active'
                  : ''
              }`}
              aria-label={`${t('roster.cardReplaceBtn')}: ${unitName}`}
              onClick={() =>
                setMemberPickerMode((prev) =>
                  prev?.kind === 'replace' && prev.targetUnitId === entry.convict_id
                    ? null
                    : { kind: 'replace', targetUnitId: entry.convict_id }
                )
              }
              {...tooltip.bind({
                title: t('roster.cardReplaceTipTitle'),
                lines: [t('roster.cardReplaceTipLine', { name: unitName })],
                accent: 'cyan',
              })}
            >
              {t('roster.cardReplaceBtn')}
            </button>
            <button
              type="button"
              className="roster-member-action-btn is-remove"
              disabled={!canRemoveUnits}
              aria-label={`${t('roster.cardRemoveBtn')}: ${unitName}`}
              onClick={() => {
                if (!canRemoveUnits) return;
                if (
                  memberPickerMode?.kind === 'replace' &&
                  memberPickerMode.targetUnitId === entry.convict_id
                ) {
                  setMemberPickerMode(null);
                }
                if (expandedUnitId === entry.convict_id) {
                  const fallback = draftRoster.entries.find(
                    (e) => e.convict_id !== entry.convict_id
                  );
                  setExpandedUnitId(fallback?.convict_id ?? null);
                }
                onRemoveConvictFromRoster(entry.convict_id);
              }}
              {...tooltip.bind({
                title: canRemoveUnits
                  ? t('roster.cardRemoveTipTitle')
                  : t('roster.cardRemoveMinTipTitle'),
                lines: [
                  canRemoveUnits
                    ? t('roster.cardRemoveTipLine', { name: unitName })
                    : t('roster.cardRemoveMinTipLine'),
                ],
                accent: canRemoveUnits ? 'dmg' : 'amber',
              })}
            >
              {t('roster.cardRemoveBtn')}
            </button>
          </div>
        </div>

        {isExpanded && (
          <div className="roster-unit-body">
            {/* 1. 枷数 (0〜5) 6 連セグメント */}
            <div className="roster-field">
              <div className="editor-label-row">
                <span className="editor-label">{t('roster.shackleLabel')}</span>
                <span className="badge badge-info">
                  {t('roster.shackleBtn', { n: entry.shackle })}
                </span>
              </div>
              <div className="roster-seg-group" role="group" aria-label={t('roster.shackleLabel')}>
                {SHACKLE_LEVELS.map((sh) => (
                  <button
                    key={sh}
                    type="button"
                    className={`roster-seg-btn${entry.shackle === sh ? ' active' : ''}`}
                    aria-pressed={entry.shackle === sh}
                    onClick={() => onUpdateUnitParams(entry.convict_id, { shackle: sh })}
                  >
                    {t('roster.shackleBtn', { n: sh })}
                  </button>
                ))}
              </div>
            </div>

            {/* 2. キャラ Lv (1〜90) ＋ 専属刻印 Lv (0〜3) */}
            <div className="roster-grid-2col">
              <div className="roster-field">
                <span className="editor-label">{t('roster.levelLabel')}</span>
                <div className="roster-level-row">
                  {isMobileViewport ? (
                    <div className="mobile-stepper-group">
                      <button
                        type="button"
                        className="btn btn-sm mobile-stepper-btn"
                        disabled={entry.level <= 1}
                        onClick={() =>
                          onUpdateUnitParams(entry.convict_id, {
                            level: clampRosterLevel(entry.level - 1),
                          })
                        }
                      >
                        -1
                      </button>
                      <span className="mobile-stepper-val">Lv.{entry.level}</span>
                      <button
                        type="button"
                        className="btn btn-sm mobile-stepper-btn"
                        disabled={entry.level >= 90}
                        onClick={() =>
                          onUpdateUnitParams(entry.convict_id, {
                            level: clampRosterLevel(entry.level + 1),
                          })
                        }
                      >
                        +1
                      </button>
                    </div>
                  ) : (
                    <input
                      type="number"
                      className="ui-input roster-lv-input"
                      aria-label={t('roster.levelLabel')}
                      min={1}
                      max={90}
                      step={1}
                      value={entry.level}
                      onChange={(e) => {
                        const val = Number.parseInt(e.target.value, 10);
                        if (Number.isFinite(val)) {
                          onUpdateUnitParams(entry.convict_id, { level: val });
                        }
                      }}
                    />
                  )}
                  <div className="roster-quick-btns">
                    {QUICK_CHAR_LEVELS.map((lv) => (
                      <button
                        key={lv}
                        type="button"
                        className={`btn btn-sm roster-mini-btn${entry.level === lv ? ' btn-active' : ''}`}
                        onClick={() => onUpdateUnitParams(entry.convict_id, { level: lv })}
                      >
                        {lv}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="roster-field">
                <div className="editor-label-row">
                  <span className="editor-label">{t('roster.ecbLabel')}</span>
                  {ecbName && <span className="pane-subtitle roster-ecb-name">{ecbName}</span>}
                </div>
                <div
                  className="roster-seg-group"
                  role="group"
                  aria-label={t('roster.ecbLabel')}
                  {...tooltip.bind(
                    {
                      title: ecbName
                        ? `${t('roster.ecbLabel')} — ${ecbName}`
                        : t('roster.ecbLabel'),
                      lines: [t('roster.ecbLockedTip')],
                      accent: entry.ecb_level === 0 ? 'amber' : 'violet',
                    },
                    { includeFocus: false }
                  )}
                >
                  {ECB_LEVELS.map((ecbLv) => (
                    <button
                      key={ecbLv}
                      type="button"
                      className={`roster-seg-btn${entry.ecb_level === ecbLv ? ' active' : ''}${
                        ecbLv === 0 && entry.ecb_level === 0 ? ' is-locked' : ''
                      }`}
                      aria-pressed={entry.ecb_level === ecbLv}
                      onClick={() => onUpdateUnitParams(entry.convict_id, { ecb_level: ecbLv })}
                    >
                      {ecbLv === 0 ? t('roster.ecbLocked') : t('roster.ecbLv', { n: ecbLv })}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* 2.5. 眼目の鍵（充溢・緑値）＆ 服従度・再構築 白値ATK ＆ リアルタイムステータスバー */}
            <div className="roster-stats-section">
              <div className="roster-grid-2col">
                <div className="roster-field">
                  <div className="editor-label-row">
                    <span className="editor-label">{t('roster.overflowLabel')}</span>
                    {!isOverflowUnlocked && (
                      <span className="badge badge-muted">Lv.90</span>
                    )}
                  </div>
                  <div
                    className={`roster-seg-group${!isOverflowUnlocked ? ' is-disabled' : ''}`}
                    role="group"
                    aria-label={t('roster.overflowLabel')}
                    {...tooltip.bind(
                      isOverflowUnlocked
                        ? {
                            title: t('roster.overflowActiveTipTitle'),
                            lines: [
                              t('roster.overflowActiveTipLine1'),
                              t('roster.overflowActiveTipLine2'),
                            ],
                            accent: 'emerald',
                          }
                        : {
                            title: t('roster.overflowLockedTipTitle'),
                            lines: [
                              t('roster.overflowLockedTipLine1', { level: entry.level }),
                              t('roster.overflowLockedTipLine2'),
                            ],
                            accent: 'amber',
                          },
                      { includeFocus: false }
                    )}
                  >
                    {OVERFLOW_LEVELS.map((ovLv) => {
                      const pct = Math.round(OVERFLOW_STAT_BONUS_TABLE[ovLv] * 100);
                      const isActive = isOverflowUnlocked && currentOverflowLv === ovLv;
                      return (
                        <button
                          key={ovLv}
                          type="button"
                          disabled={!isOverflowUnlocked}
                          className={`roster-seg-btn${isActive ? ' active is-overflow-active' : ''}`}
                          aria-pressed={isActive}
                          onClick={() =>
                            onUpdateUnitParams(entry.convict_id, { overflow_level: ovLv })
                          }
                        >
                          {ovLv === 0
                            ? t('roster.overflowNone')
                            : t('roster.overflowKey', { n: ovLv, pct })}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="roster-field">
                  <div
                    className={
                      shouldShowLegacyReforgeAtkInput(convict)
                        ? 'roster-white-bonus-grid'
                        : 'roster-white-bonus-grid is-single-col'
                    }
                  >
                    <div
                      className="roster-white-bonus-cell roster-compliance-cell"
                      {...tooltip.bind(
                        {
                          title: t('roster.complianceTipTitle'),
                          lines: [t('roster.complianceTipLine1'), t('roster.complianceTipLine2')],
                          accent: 'cyan',
                        },
                        { includeFocus: false }
                      )}
                    >
                      <span className="editor-label">{t('roster.complianceLabel')}</span>
                      <div className="roster-bonus-input-row">
                        <select
                          className="ui-select roster-compliance-select"
                          aria-label={t('roster.complianceLabel')}
                          value={selectedComplianceValue}
                          onChange={(e) => {
                            if (e.target.value === '__legacy__') return;
                            const val = Number.parseInt(e.target.value, 10);
                            if (Number.isFinite(val)) {
                              onUpdateUnitParams(entry.convict_id, {
                                compliance_pct: val,
                              });
                            }
                          }}
                        >
                          {isLegacyComplianceAtk && (
                            <option value="__legacy__">
                              {t('roster.complianceLegacyOption', { atk: complianceBonus.atk })}
                            </option>
                          )}
                          {complianceOptions.map((opt) => (
                            <option key={opt.value} value={String(opt.value)}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    {shouldShowLegacyReforgeAtkInput(convict) && (
                      <div
                        className="roster-white-bonus-cell"
                        {...tooltip.bind(
                          {
                            title: t('roster.reforgeAtkTipTitle'),
                            lines: [t('roster.reforgeAtkTipLine')],
                            accent: 'cyan',
                          },
                          { includeFocus: false }
                        )}
                      >
                        <span className="editor-label">{t('roster.reforgeAtkLabel')}</span>
                        <div className="roster-bonus-input-row">
                          <input
                            type="number"
                            className="ui-input roster-bonus-input"
                            aria-label={t('roster.reforgeAtkLabel')}
                            min={0}
                            max={300}
                            step={1}
                            value={currentReforgeAtk}
                            onChange={(e) => {
                              const val = Number.parseFloat(e.target.value);
                              onUpdateUnitParams(entry.convict_id, {
                                reforge_atk_bonus: Number.isFinite(val) ? val : 0,
                              });
                            }}
                          />
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {effectiveStats && (
                <div className="roster-live-stats-bar">
                  <span className="roster-live-stats-white">
                    {t('roster.liveStatsWhite', {
                      hp: effectiveStats.base.hp,
                      atk: effectiveStats.base.atk,
                      def: effectiveStats.base.def,
                      mdf: effectiveStats.base.mdf,
                    })}
                  </span>
                  {effectiveStats.overflowLevel > 0 && (
                    <span
                      className="badge badge-overflow-green"
                      {...tooltip.bind(
                        {
                          title: t('roster.liveStatsOverflowTipTitle', {
                            level: effectiveStats.overflowLevel,
                            pct: Math.round(effectiveStats.overflowBonusPct * 100),
                          }),
                          lines: [
                            t('roster.liveStatsOverflowTipLine1', {
                              approx: effectiveStats.overflowBonusAtk,
                              baseAtk: effectiveStats.base.atk,
                              pct: Math.round(effectiveStats.overflowBonusPct * 100),
                            }),
                            t('roster.liveStatsOverflowTipLine2'),
                          ],
                          accent: 'emerald',
                        },
                        { includeFocus: false }
                      )}
                    >
                      {t('roster.liveStatsOverflowBadge', {
                        pct: Math.round(effectiveStats.overflowBonusPct * 100),
                      })}
                    </span>
                  )}
                </div>
              )}
            </div>

            {/* 2.5. 汎用再構築（Reforge）パネル（再構築対応コンビクトのみ表示） */}
            {convict?.reforge && (() => {
              const reforgeSpec = convict.reforge;
              const reforgeExAnchors = sim.dataset.reforgeExAnchors;
              const resolvedReforge = resolveUnitReforge(convict, entry, reforgeExAnchors);
              const stageLabels: Record<RosterReforgeStage, string> = {
                0: t('roster.reforgeStageOff'),
                1: t('roster.reforgeStageRoman1'),
                2: t('roster.reforgeStageRoman2'),
                3: t('roster.reforgeStageRoman3'),
                4: t('roster.reforgeStageRoman4'),
              };
              const stageNumbers = [1, 2, 3, 4] as const;
              const anchorById = new Map(reforgeSpec.anchors.map((a) => [a.id, a]));
              const isUnlockEditMode = Boolean(reforgeUnlockEditByUnit[entry.convict_id]);

              const formatStatQuadShort = (q: {
                hp: number;
                atk: number;
                def: number;
                mdf: number;
              }): string => {
                const parts: string[] = [];
                if (q.hp > 0) parts.push(`HP+${q.hp}`);
                if (q.atk > 0) parts.push(`ATK+${q.atk}`);
                if (q.def > 0) parts.push(`DEF+${q.def}`);
                if (q.mdf > 0) parts.push(`MDF+${q.mdf}`);
                return parts.length > 0 ? parts.join(', ') : 'HP+0, ATK+0';
              };

              const whiteSummaryParts: string[] = [];
              if (resolvedReforge.statBonuses.hp > 0 || resolvedReforge.statBonuses.atk > 0) {
                whiteSummaryParts.push(`HP +${resolvedReforge.statBonuses.hp}`);
                whiteSummaryParts.push(`ATK +${resolvedReforge.statBonuses.atk}`);
              } else {
                whiteSummaryParts.push('HP +0', 'ATK +0');
              }
              if (resolvedReforge.statBonuses.def > 0) {
                whiteSummaryParts.push(`DEF +${resolvedReforge.statBonuses.def}`);
              }
              if (resolvedReforge.statBonuses.mdf > 0) {
                whiteSummaryParts.push(`MDF +${resolvedReforge.statBonuses.mdf}`);
              }
              const whiteStatsSummaryText = `${t('roster.reforgeWhiteStatsPrefix')}${whiteSummaryParts.join(' / ')}`;

              const stageUnlockSummary = getReforgeStageUnlockBadges(reforgeSpec, resolvedReforge);

              const exOptions =
                resolvedReforge.stage > 0
                  ? getReforgeExAnchorOptions(convict, resolvedReforge, reforgeExAnchors)
                  : [];

              return (
                <div className="roster-reforge-panel">
                  <div className="roster-reforge-head">
                    <span className="roster-reforge-title">{t('roster.reforgePanelTitle')}</span>
                    <div className="roster-reforge-head-meta">
                      {resolvedReforge.stage > 0 && (
                        <>
                          <span
                            className={`badge roster-reforge-cost-badge${
                              resolvedReforge.remainingCost < 0 ? ' is-over' : ''
                            }`}
                          >
                            {t('roster.reforgeCostBadge', {
                              used: resolvedReforge.usedCost,
                              max: resolvedReforge.maxCost,
                            })}
                            {' ('}
                            {t('roster.reforgeCostRemaining', {
                              rem: resolvedReforge.remainingCost,
                            })}
                            {')'}
                          </span>
                          {resolvedReforge.jumpCostBonus > 0 && (
                            <span className="roster-reforge-cost-breakdown">
                              {t('roster.reforgeCostBreakdown', {
                                base: resolvedReforge.baseCostCap,
                                jump: resolvedReforge.jumpCostBonus,
                              })}
                            </span>
                          )}
                          <span className="roster-reforge-white-meta">
                            {whiteStatsSummaryText}
                          </span>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="roster-reforge-controls">
                    <div className="roster-reforge-stage-group" role="group" aria-label={t('roster.reforgeStageLabel')}>
                      <span className="editor-label">{t('roster.reforgeStageLabel')}</span>
                      <div className="roster-pill-row">
                        {([0, 1, 2, 3, 4] as const).map((st) => {
                          const exists = st === 0 || reforgeSpec.stages.some((s) => s.stage === st);
                          if (!exists) return null;
                          const isActive = resolvedReforge.stage === st;
                          return (
                            <button
                              key={st}
                              type="button"
                              className={`btn btn-sm roster-pill-btn${isActive ? ' btn-active' : ''}`}
                              aria-pressed={isActive}
                              onClick={() => {
                                if (st === 0 && isUnlockEditMode) {
                                  setReforgeUnlockEditByUnit((prev) => ({
                                    ...prev,
                                    [entry.convict_id]: false,
                                  }));
                                }
                                const nextRoster = setRosterUnitReforgeStage(
                                  draftRoster,
                                  entry.convict_id,
                                  st,
                                  sim.dataset.convicts,
                                  reforgeExAnchors
                                );
                                const nextEntry = nextRoster.entries.find(
                                  (e) => e.convict_id === entry.convict_id
                                );
                                onUpdateUnitParams(entry.convict_id, {
                                  reforge: nextEntry?.reforge ?? null,
                                });
                              }}
                            >
                              {stageLabels[st]}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {resolvedReforge.stage > 0 && stageUnlockSummary.reachedCount > 0 && (
                      <button
                        type="button"
                        className={`btn btn-sm roster-reforge-unlock-toggle${
                          isUnlockEditMode ? ' is-editing' : ''
                        }`}
                        aria-pressed={isUnlockEditMode}
                        onClick={() => {
                          setReforgeUnlockEditByUnit((prev) => ({
                            ...prev,
                            [entry.convict_id]: !prev[entry.convict_id],
                          }));
                        }}
                        {...tooltip.bind(
                          {
                            title: t('roster.reforgeUnlockAdjustTipTitle'),
                            lines: [
                              isUnlockEditMode
                                ? t('roster.reforgeUnlockAdjustTipLineEditing')
                                : t('roster.reforgeUnlockAdjustTipLineLocked'),
                            ],
                            accent: isUnlockEditMode ? 'amber' : 'cyan',
                          },
                          { includeFocus: false }
                        )}
                      >
                        <span>
                          {isUnlockEditMode
                            ? t('roster.reforgeUnlockAdjustDoneBtn')
                            : t('roster.reforgeUnlockAdjustBtn')}
                        </span>
                        {stageUnlockSummary.disabledCount > 0 && (
                          <span className="roster-reforge-unlock-badge is-partial">
                            {t('roster.reforgeUnlockDisabledBadge', {
                              count: stageUnlockSummary.disabledCount,
                            })}
                          </span>
                        )}
                      </button>
                    )}
                  </div>

                  {resolvedReforge.stage > 0 && (
                    <div className="roster-reforge-stages-list">
                      {stageNumbers.map((stageNum) => {
                        const stageAnchors = reforgeSpec.anchors.filter(
                          (a) => a.min_stage === stageNum
                        );
                        const stageBadges = stageUnlockSummary.badgesByStage[stageNum];
                        if (stageAnchors.length === 0 && stageBadges.length === 0) return null;
                        const stageLocked = stageNum > resolvedReforge.stage;
                        return (
                          <div
                            key={stageNum}
                            className={`roster-reforge-stage-block${stageLocked ? ' is-locked' : ''}`}
                          >
                            <div className="roster-reforge-stage-head">
                              <div className="roster-reforge-stage-heading">
                                {t('roster.reforgeStageGroupTitle', {
                                  stage: stageLabels[stageNum],
                                })}
                              </div>
                              {stageBadges.length > 0 && (
                                <div className="roster-reforge-stage-badges">
                                  {stageBadges.map((badge) => {
                                    const roman = stageLabels[badge.stage];
                                    const shortText =
                                      badge.kind === 'stat'
                                        ? t('roster.reforgeStatBadgeShort', { stage: badge.stage })
                                        : t('roster.reforgeJumpBadgeShort', {
                                            index: badge.jumpIndex ?? 1,
                                            bonus: badge.costBonus ?? 0,
                                          });
                                    const effectLine =
                                      badge.kind === 'stat'
                                        ? t('roster.reforgeNodeTipEffectStat', {
                                            stats: formatStatQuadShort(
                                              badge.statBonuses ?? { hp: 0, atk: 0, def: 0, mdf: 0 }
                                            ),
                                          })
                                        : t('roster.reforgeNodeTipEffectJump', {
                                            bonus: badge.costBonus ?? 0,
                                          });
                                    const statusLine =
                                      badge.status === 'locked_stage'
                                        ? t('roster.reforgeNodeTipStatusStageLocked', { roman })
                                        : badge.status === 'enabled'
                                          ? t('roster.reforgeNodeTipStatusEnabled')
                                          : t('roster.reforgeNodeTipStatusDisabled');
                                    const canToggleNow =
                                      isUnlockEditMode && badge.interactiveInEditMode;
                                    const tipLines: string[] = [
                                      t('roster.reforgeNodeTipRequired', {
                                        roman,
                                        nodes: badge.requiredUnlockedNodes,
                                      }),
                                      effectLine,
                                      statusLine,
                                    ];
                                    if (badge.interactiveInEditMode) {
                                      tipLines.push(
                                        canToggleNow
                                          ? t('roster.reforgeNodeTipEditHint')
                                          : t('roster.reforgeNodeTipLockedHint')
                                      );
                                    }
                                    const tipContent = {
                                      title: shortText,
                                      lines: tipLines,
                                      accent:
                                        badge.status === 'disabled'
                                          ? ('amber' as const)
                                          : badge.kind === 'jump'
                                            ? ('cyan' as const)
                                            : ('emerald' as const),
                                    };
                                    const pillClass = `roster-reforge-node-pill${
                                      badge.kind === 'jump' ? ' is-jump' : ' is-stat'
                                    }${
                                      badge.status === 'enabled'
                                        ? ' is-enabled'
                                        : badge.status === 'disabled'
                                          ? ' is-off'
                                          : ' is-stage-locked'
                                    }${canToggleNow ? ' is-editable' : ' is-readonly'}`;

                                    if (canToggleNow) {
                                      const isEnabled = badge.status === 'enabled';
                                      return (
                                        <button
                                          key={badge.key}
                                          type="button"
                                          aria-pressed={isEnabled}
                                          className={pillClass}
                                          onClick={() => {
                                            const nextRoster =
                                              badge.kind === 'stat' && badge.statNodeId
                                                ? toggleRosterReforgeStatNode(
                                                    draftRoster,
                                                    entry.convict_id,
                                                    badge.statNodeId,
                                                    !isEnabled,
                                                    sim.dataset.convicts,
                                                    reforgeExAnchors
                                                  )
                                                : toggleRosterReforgeJumpStage(
                                                    draftRoster,
                                                    entry.convict_id,
                                                    badge.stage,
                                                    !isEnabled,
                                                    sim.dataset.convicts,
                                                    reforgeExAnchors
                                                  );
                                            const nextEntry = nextRoster.entries.find(
                                              (u) => u.convict_id === entry.convict_id
                                            );
                                            onUpdateUnitParams(entry.convict_id, {
                                              reforge: nextEntry?.reforge ?? null,
                                            });
                                          }}
                                          {...tooltip.bind(tipContent, { includeFocus: false })}
                                        >
                                          <span
                                            className="roster-reforge-node-mark"
                                            aria-hidden="true"
                                          >
                                            {isEnabled ? '✓' : '×'}
                                          </span>
                                          <span>{shortText}</span>
                                        </button>
                                      );
                                    }

                                    return (
                                      <span
                                        key={badge.key}
                                        className={pillClass}
                                        aria-disabled="true"
                                        {...tooltip.bind(tipContent, { includeFocus: false })}
                                      >
                                        {badge.status === 'disabled' && (
                                          <span
                                            className="roster-reforge-node-mark"
                                            aria-hidden="true"
                                          >
                                            ×
                                          </span>
                                        )}
                                        <span>{shortText}</span>
                                      </span>
                                    );
                                  })}
                                </div>
                              )}
                            </div>
                            <div className="roster-reforge-anchor-grid">
                              {stageAnchors.map((anchor) => {
                                const isSelected = resolvedReforge.selectedAnchorIdSet.has(anchor.id);
                                const replacedCost =
                                  !isSelected && anchor.exclusive_group
                                    ? (() => {
                                        const curConflict = (
                                          entry.reforge?.selected_anchor_ids ?? []
                                        ).find(
                                          (id) =>
                                            anchorById.get(id)?.exclusive_group ===
                                            anchor.exclusive_group
                                        );
                                        return curConflict
                                          ? (anchorById.get(curConflict)?.cost ?? 0)
                                          : 0;
                                      })()
                                    : 0;
                                const effectiveAddedCost = anchor.cost - replacedCost;
                                const wouldExceedCost =
                                  !isSelected &&
                                  !stageLocked &&
                                  resolvedReforge.usedCost + effectiveAddedCost >
                                    resolvedReforge.maxCost;
                                const isDisabled = stageLocked || wouldExceedCost;

                                const anchorName = resolveText(anchor.name, anchor.id);
                                const tipLines: string[] = [];
                                if (anchor.summary) {
                                  tipLines.push(resolveText(anchor.summary));
                                }
                                tipLines.push(
                                  t('roster.reforgeAnchorTipCost', {
                                    cost: anchor.cost,
                                    stage: stageLabels[anchor.min_stage],
                                  })
                                );
                                if (anchor.exclusive_group) {
                                  tipLines.push(
                                    t('roster.reforgeAnchorTipExclusive', {
                                      group: anchor.exclusive_group,
                                    })
                                  );
                                }
                                if (anchor.unlock_action_ids.length > 0) {
                                  const actionNames = anchor.unlock_action_ids
                                    .map((aid) => {
                                      const act = convict.actions.find((a) => a.id === aid);
                                      return act ? resolveText(act.name, aid) : aid;
                                    })
                                    .join(', ');
                                  tipLines.push(
                                    t('roster.reforgeAnchorTipUnlocks', { actions: actionNames })
                                  );
                                }
                                if (stageLocked) {
                                  tipLines.push(
                                    t('roster.reforgeAnchorLockedHint', {
                                      stage: stageLabels[anchor.min_stage],
                                    })
                                  );
                                } else if (wouldExceedCost) {
                                  tipLines.push(
                                    t('roster.reforgeAnchorCostOverHint', {
                                      cost: anchor.cost,
                                      rem: resolvedReforge.remainingCost + replacedCost,
                                    })
                                  );
                                }

                                return (
                                  <button
                                    key={anchor.id}
                                    type="button"
                                    disabled={isDisabled}
                                    aria-pressed={isSelected}
                                    className={`roster-reforge-anchor-btn${
                                      isSelected ? ' is-selected' : ''
                                    }${anchor.exclusive_group ? ' is-exclusive' : ''}${
                                      isDisabled ? ' is-disabled' : ''
                                    }`}
                                    onClick={() => {
                                      const res = toggleRosterUnitReforgeAnchor(
                                        draftRoster,
                                        entry.convict_id,
                                        anchor.id,
                                        sim.dataset.convicts,
                                        reforgeExAnchors
                                      );
                                      if (!res.changed) return;
                                      const nextEntry = res.roster.entries.find(
                                        (item) => item.convict_id === entry.convict_id
                                      );
                                      onUpdateUnitParams(entry.convict_id, {
                                        reforge: nextEntry?.reforge ?? null,
                                      });
                                    }}
                                    {...tooltip.bind(
                                      {
                                        title: anchorName,
                                        lines: tipLines,
                                        accent: isSelected ? 'emerald' : 'cyan',
                                      },
                                      { includeFocus: false }
                                    )}
                                  >
                                    <span className="roster-reforge-anchor-cost">
                                      {anchor.cost}
                                    </span>
                                    <span className="roster-reforge-anchor-name">
                                      {anchorName}
                                    </span>
                                    {anchor.exclusive_group && (
                                      <span className="roster-reforge-excl-tag">
                                        {t('roster.reforgeExclusiveBadge')}
                                      </span>
                                    )}
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        );
                      })}

                      {/* EX（限突鋲地点）セクション（再構築実装済みかつ段階Ⅰ以上のみ表示） */}
                      {exOptions.length === 0 ? (
                        <div className="roster-reforge-ex-empty">
                          {t('roster.reforgeExEmptyNotice')}
                        </div>
                      ) : (
                        <div className="roster-reforge-ex-section">
                          <div className="roster-reforge-stage-heading">
                            {t('roster.reforgeExSectionTitle')}
                          </div>
                          <div className="roster-reforge-anchor-grid">
                            <button
                              type="button"
                              aria-pressed={resolvedReforge.selectedExAnchors.length === 0}
                              className={`roster-reforge-anchor-btn roster-reforge-ex-none-btn${
                                resolvedReforge.selectedExAnchors.length === 0 ? ' is-selected' : ''
                              }`}
                              onClick={() => {
                                const res = setRosterReforgeExAnchor(
                                  draftRoster,
                                  entry.convict_id,
                                  null,
                                  sim.dataset.convicts,
                                  reforgeExAnchors
                                );
                                if (!res.changed) return;
                                const nextEntry = res.roster.entries.find(
                                  (item) => item.convict_id === entry.convict_id
                                );
                                onUpdateUnitParams(entry.convict_id, {
                                  reforge: nextEntry?.reforge ?? null,
                                });
                              }}
                            >
                              <span className="roster-reforge-anchor-name">
                                {t('roster.reforgeExNoneOption')}
                              </span>
                            </button>

                            {exOptions.map((opt) => {
                              const ex = opt.anchor;
                              const exName = resolveText(ex.name, ex.id);
                              const allowedTendencyText =
                                ex.allowed_tendencies && ex.allowed_tendencies.length > 0
                                  ? ex.allowed_tendencies
                                      .map((td) => getTendencyDisplayName(td, locale))
                                      .join(' / ')
                                  : '';
                              const tipLines: string[] = [];
                              if (ex.summary) {
                                tipLines.push(resolveText(ex.summary));
                              }
                              tipLines.push(
                                t('roster.reforgeAnchorTipCost', {
                                  cost: ex.cost,
                                  stage: stageLabels[ex.min_stage],
                                })
                              );
                              tipLines.push(
                                allowedTendencyText
                                  ? t('roster.reforgeExTipTendencies', {
                                      tendencies: allowedTendencyText,
                                    })
                                  : t('roster.reforgeExTipAllTendencies')
                              );
                              if (opt.ineligibleReason === 'tendency_mismatch') {
                                tipLines.push(
                                  t('roster.reforgeExTendencyMismatchHint', {
                                    tendencies: allowedTendencyText,
                                  })
                                );
                              } else if (opt.ineligibleReason === 'stage_locked') {
                                tipLines.push(
                                  t('roster.reforgeAnchorLockedHint', {
                                    stage: stageLabels[ex.min_stage],
                                  })
                                );
                              } else if (opt.wouldExceedCost) {
                                const currentExCost = resolvedReforge.selectedExAnchors.reduce(
                                  (sum, curEx) => sum + curEx.cost,
                                  0
                                );
                                tipLines.push(
                                  t('roster.reforgeAnchorCostOverHint', {
                                    cost: ex.cost,
                                    rem: resolvedReforge.remainingCost + currentExCost,
                                  })
                                );
                              }

                              return (
                                <button
                                  key={ex.id}
                                  type="button"
                                  disabled={opt.disabled}
                                  aria-pressed={opt.selected}
                                  className={`roster-reforge-anchor-btn roster-reforge-ex-btn${
                                    opt.selected ? ' is-selected' : ''
                                  }${opt.disabled ? ' is-disabled' : ''}`}
                                  onClick={() => {
                                    const res = setRosterReforgeExAnchor(
                                      draftRoster,
                                      entry.convict_id,
                                      opt.selected ? null : ex.id,
                                      sim.dataset.convicts,
                                      reforgeExAnchors
                                    );
                                    if (!res.changed) return;
                                    const nextEntry = res.roster.entries.find(
                                      (item) => item.convict_id === entry.convict_id
                                    );
                                    onUpdateUnitParams(entry.convict_id, {
                                      reforge: nextEntry?.reforge ?? null,
                                    });
                                  }}
                                  {...tooltip.bind(
                                    {
                                      title: exName,
                                      lines: tipLines,
                                      accent: opt.selected
                                        ? 'emerald'
                                        : opt.ineligibleReason === 'tendency_mismatch'
                                          ? 'amber'
                                          : 'cyan',
                                    },
                                    { includeFocus: false }
                                  )}
                                >
                                  <span className="roster-reforge-anchor-cost">{ex.cost}</span>
                                  <span className="roster-reforge-anchor-name">{exName}</span>
                                  {allowedTendencyText && (
                                    <span
                                      className={`roster-reforge-tendency-tag${
                                        opt.ineligibleReason === 'tendency_mismatch'
                                          ? ' is-mismatch'
                                          : ''
                                      }`}
                                    >
                                      {t('roster.reforgeExTendencyRestriction', {
                                        tendencies: allowedTendencyText,
                                      })}
                                    </span>
                                  )}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })()}

            {/* 3. スキル Lv (1〜10) 4 枠 ＋ 一括プリセット (7 / 9 / 10) */}
            <div className="roster-field">
              <div className="editor-label-row">
                <span className="editor-label">{t('roster.skillsLabel')}</span>
                <div className="roster-quick-btns">
                  {SKILL_PRESETS.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      className={`btn btn-sm roster-mini-btn${
                        entry.skills.every((s) => s === preset) ? ' btn-active' : ''
                      }`}
                      onClick={() => onSetAllSkillLevels(entry.convict_id, preset)}
                    >
                      {t('roster.skillPresetBtn', { lv: preset })}
                    </button>
                  ))}
                </div>
              </div>
              <div className={`roster-skills-grid${isMobileViewport ? ' is-mobile-imeless' : ''}`}>
                {(
                  [
                    { key: 'normal', idx: 0, label: t('roster.skillNormal') },
                    { key: 'ult', idx: 1, label: t('roster.skillUlt') },
                    { key: 'passive1', idx: 2, label: t('roster.skillPassive1') },
                    { key: 'passive2', idx: 3, label: t('roster.skillPassive2') },
                  ] as const
                ).map((item) => {
                  const currentLv = entry.skills[item.idx];
                  if (isMobileViewport) {
                    return (
                      <div key={item.key} className="mobile-skill-row">
                        <span className="mobile-skill-label">{item.label}</span>
                        <div className="mobile-skill-controls">
                          <div className="mobile-chip-row">
                            {MOBILE_SKILL_PRESETS.map((lv) => (
                              <button
                                key={lv}
                                type="button"
                                className={`btn btn-sm mobile-skill-preset-btn${
                                  currentLv === lv ? ' btn-active' : ''
                                }`}
                                onClick={() =>
                                  onUpdateUnitParams(entry.convict_id, {
                                    skill_levels: { [item.key]: lv },
                                  })
                                }
                              >
                                {lv}
                              </button>
                            ))}
                          </div>
                          <div className="mobile-stepper-group">
                            <button
                              type="button"
                              className="btn btn-sm mobile-stepper-btn"
                              disabled={currentLv <= 1}
                              onClick={() =>
                                onUpdateUnitParams(entry.convict_id, {
                                  skill_levels: { [item.key]: clampSkillLevel(currentLv - 1) },
                                })
                              }
                            >
                              -1
                            </button>
                            <span className="mobile-stepper-val">{currentLv}</span>
                            <button
                              type="button"
                              className="btn btn-sm mobile-stepper-btn"
                              disabled={currentLv >= 10}
                              onClick={() =>
                                onUpdateUnitParams(entry.convict_id, {
                                  skill_levels: { [item.key]: clampSkillLevel(currentLv + 1) },
                                })
                              }
                            >
                              +1
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  }
                  return (
                    <label key={item.key} className="roster-skill-cell">
                      <span>{item.label}</span>
                      <input
                        type="number"
                        className="ui-input roster-skill-input"
                        min={1}
                        max={10}
                        step={1}
                        value={currentLv}
                        onChange={(e) => {
                          const val = Number.parseInt(e.target.value, 10);
                          if (Number.isFinite(val)) {
                            onUpdateUnitParams(entry.convict_id, {
                              skill_levels: { [item.key]: val },
                            });
                          }
                        }}
                      />
                    </label>
                  );
                })}
              </div>
            </div>

            {/* 4. 装着刻印 (スロット I / II / III 可視化 ＋ 個別解除 ＋ 検索ピッカー展開) */}
            <div className="roster-field">
              <div className="editor-label-row">
                <span className="editor-label">{t('roster.crimebrandsLabel')}</span>
                <button
                  type="button"
                  className={`btn btn-sm${isPickerOpen ? ' btn-active' : ' btn-primary'}`}
                  aria-expanded={isPickerOpen}
                  onClick={() =>
                    setPickerOpenUnitId((prev) =>
                      prev === entry.convict_id ? null : entry.convict_id
                    )
                  }
                >
                  {isPickerOpen
                    ? t('roster.pickerToggleClose')
                    : t('roster.pickerToggleOpen')}
                </button>
              </div>

              <div className="roster-cb-slots">
                {(
                  [
                    { num: 1, roman: 'I', cbId: slots.slot1 },
                    { num: 2, roman: 'II', cbId: slots.slot2 },
                    { num: 3, roman: 'III', cbId: slots.slot3 },
                  ] as const
                ).map((sl) => {
                  const cbSpec = sl.cbId ? sim.dataset.crimebrands[sl.cbId] : undefined;
                  const cbName = cbSpec ? resolveText(cbSpec.name, cbSpec.id) : sl.cbId;
                  const isSlotUnowned = Boolean(
                    !isAssist && sl.cbId && unownedCrimebrandSet.has(sl.cbId)
                  );
                  const otherSlotAllies = sl.cbId
                    ? getOtherAlliesEquippingCrimebrand(draftRoster, entry.convict_id, sl.cbId)
                    : [];
                  const isSlotCopyExceeded = Boolean(
                    cbSpec?.max_copies !== undefined &&
                      otherSlotAllies.length + 1 > cbSpec.max_copies
                  );
                  const otherSlotAlliesLabel = otherSlotAllies
                    .map((uid) => resolveActorName(sim.dataset, uid, locale))
                    .join(locale === 'ja' ? '・' : ', ');
                  return (
                    <div
                      key={sl.num}
                      className={`roster-cb-slot-pill${sl.cbId ? ' is-occupied' : ''}${
                        isSlotUnowned ? ' is-unowned-equipped' : ''
                      }${isSlotCopyExceeded ? ' is-copy-limit-exceeded' : ''}`}
                      {...(cbSpec
                        ? tooltip.bind(
                            {
                              title: `${t('roster.slotLabel', { roman: sl.roman })}: ${cbName}`,
                              lines: [
                                ...(isSlotCopyExceeded && cbSpec.max_copies !== undefined
                                  ? [
                                      t('roster.copyLimitExceededWarning', {
                                        maxCopies: cbSpec.max_copies,
                                        allies: otherSlotAlliesLabel,
                                      }),
                                    ]
                                  : []),
                                ...(isSlotUnowned ? [t('roster.unownedEquippedWarning')] : []),
                                ...buildCrimebrandTooltipLines(cbSpec),
                              ],
                              badge: isSlotCopyExceeded
                                ? `${cbSpec.rarity} · ${t('roster.copyLimitExceededBadge')}`
                                : isSlotUnowned
                                  ? `${cbSpec.rarity} · ${t('roster.unownedBadge')}`
                                  : cbSpec.max_copies === 1
                                    ? `${cbSpec.rarity} · ${t('roster.oneSetBadge')}`
                                    : `${cbSpec.rarity} · ${formatSlotsRoman(cbSpec.slots)}`,
                              accent: isSlotCopyExceeded
                                ? 'dmg'
                                : isSlotUnowned
                                  ? 'amber'
                                  : cbSpec.rarity === 'S'
                                    ? 'amber'
                                    : cbSpec.rarity === 'A'
                                      ? 'violet'
                                      : 'cyan',
                            },
                            { includeFocus: false }
                          )
                        : {})}
                    >
                      <span className="roster-cb-slot-roman">{sl.roman}</span>
                      <span className="roster-cb-slot-name">
                        {cbName ?? t('roster.slotEmpty')}
                      </span>
                      {isSlotCopyExceeded && (
                        <span className="roster-copy-limit-dot" aria-hidden="true" />
                      )}
                      {isSlotUnowned && (
                        <span className="roster-unowned-dot" aria-hidden="true" />
                      )}
                    </div>
                  );
                })}
              </div>

              {entry.crimebrands.length > 0 && (
                <div className="roster-equipped-list">
                  {entry.crimebrands.map((cbId) => {
                    const cbSpec = sim.dataset.crimebrands[cbId];
                    const cbName = cbSpec ? resolveText(cbSpec.name, cbSpec.id) : cbId;
                    const isEquippedUnowned = !isAssist && unownedCrimebrandSet.has(cbId);
                    const otherChipAllies = getOtherAlliesEquippingCrimebrand(
                      draftRoster,
                      entry.convict_id,
                      cbId
                    );
                    const isChipCopyExceeded = Boolean(
                      cbSpec?.max_copies !== undefined &&
                        otherChipAllies.length + 1 > cbSpec.max_copies
                    );
                    const otherChipAlliesLabel = otherChipAllies
                      .map((uid) => resolveActorName(sim.dataset, uid, locale))
                      .join(locale === 'ja' ? '・' : ', ');
                    return (
                      <div
                        key={cbId}
                        className={`roster-equipped-chip${
                          isEquippedUnowned ? ' is-unowned-equipped' : ''
                        }${isChipCopyExceeded ? ' is-copy-limit-exceeded' : ''}`}
                      >
                        {cbSpec && (
                          <span className={`badge badge-rarity-${cbSpec.rarity}`}>
                            {cbSpec.rarity}
                          </span>
                        )}
                        <span className="badge badge-muted">
                          {cbSpec ? formatSlotsRoman(cbSpec.slots) : 'I/II/III'}
                        </span>
                        <span className="roster-equipped-name">{cbName}</span>
                        {isChipCopyExceeded && cbSpec?.max_copies !== undefined && (
                          <span
                            className="badge badge-copy-limit-warn"
                            {...tooltip.bind(
                              {
                                title: cbName,
                                lines: [
                                  t('roster.copyLimitExceededWarning', {
                                    maxCopies: cbSpec.max_copies,
                                    allies: otherChipAlliesLabel,
                                  }),
                                ],
                                accent: 'dmg',
                              },
                              { includeFocus: false }
                            )}
                          >
                            {t('roster.copyLimitExceededBadge')}
                          </span>
                        )}
                        {isEquippedUnowned && (
                          <span
                            className="badge badge-unowned"
                            {...tooltip.bind(
                              {
                                title: cbName,
                                lines: [t('roster.unownedEquippedWarning')],
                                accent: 'amber',
                              },
                              { includeFocus: false }
                            )}
                          >
                            {t('roster.unownedBadge')}
                          </span>
                        )}
                        <button
                          type="button"
                          className="roster-unequip-btn"
                          aria-label={`${t('roster.unequipBtn')}: ${cbName}`}
                          onClick={() => onUnequipCrimebrand(entry.convict_id, cbId)}
                          {...tooltip.bind({
                            title: t('roster.unequipBtn'),
                            lines: [t('roster.unequipTip', { name: cbName })],
                            accent: 'dmg',
                          })}
                        >
                          ×
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* 刻印絞り込み検索ピッカー（モバイル時はタグ／部位絞り込みを前面に出し、テキスト検索は虫眼鏡タップ時のみ展開） */}
              {isPickerOpen && (
                <div className="roster-cb-picker">
                  <div className="roster-cb-picker-top">
                    {!isMobileViewport || cbTextSearchOpen ? (
                      <input
                        type="text"
                        className="ui-input roster-cb-search"
                        aria-label={t('roster.searchAria')}
                        placeholder={t('roster.searchPlaceholder')}
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                      />
                    ) : null}
                    {isMobileViewport && (
                      <button
                        type="button"
                        className={`btn btn-sm mobile-search-toggle-btn${
                          cbTextSearchOpen || searchQuery ? ' btn-active' : ''
                        }`}
                        aria-expanded={cbTextSearchOpen}
                        onClick={() => {
                          if (cbTextSearchOpen) {
                            setCbTextSearchOpen(false);
                            setSearchQuery('');
                          } else {
                            setCbTextSearchOpen(true);
                          }
                        }}
                      >
                        {cbTextSearchOpen
                          ? t('mobile.imeSearchCloseBtn')
                          : t('mobile.imeSearchOpenBtn')}
                      </button>
                    )}
                    <span className="pane-subtitle roster-cb-count">
                      {t('roster.pickerCount', {
                        shown: filteredCrimebrands.length,
                        total: allCrimebrands.length,
                      })}
                    </span>
                  </div>

                  <div className="roster-cb-filter-row">
                    <div
                      className="roster-seg-group roster-rarity-group"
                      role="group"
                      aria-label={t('roster.rarityFilterAria')}
                    >
                      {RARITY_FILTERS.map((rf) => (
                        <button
                          key={rf}
                          type="button"
                          className={`roster-seg-btn roster-rarity-btn${
                            rf !== 'all' ? ` is-rarity-${rf}` : ''
                          }${rarityFilter === rf ? ' active' : ''}`}
                          aria-pressed={rarityFilter === rf}
                          onClick={() => setRarityFilter(rf)}
                        >
                          {rf === 'all' ? t('roster.rarityFilterAll') : rf}
                        </button>
                      ))}
                    </div>

                    <div className="roster-seg-group">
                      {SLOT_FILTERS.map((sf) => (
                        <button
                          key={String(sf)}
                          type="button"
                          className={`roster-seg-btn${slotFilter === sf ? ' active' : ''}`}
                          aria-pressed={slotFilter === sf}
                          onClick={() => setSlotFilter(sf)}
                        >
                          {sf === 'all' ? t('roster.slotFilterAll') : slotToRoman(sf)}
                        </button>
                      ))}
                    </div>

                    <div className="roster-tag-chips">
                      {TAG_FILTERS.map((tg) => (
                        <button
                          key={tg}
                          type="button"
                          className={`roster-tag-chip${tagFilter === tg ? ' active' : ''}`}
                          aria-pressed={tagFilter === tg}
                          onClick={() => setTagFilter(tg)}
                        >
                          {getTagLabel(tg)}
                        </button>
                      ))}
                    </div>

                    <div className="roster-cb-ownership-bar">
                      {isAssist ? (
                        <div className="roster-assist-picker-note">
                          <span className="badge badge-assist">{t('roster.assistBadge')}</span>
                          <span>{t('roster.assistPickerNotice')}</span>
                        </div>
                      ) : (
                        <>
                          <label
                            className="roster-ownership-toggle"
                            {...tooltip.bind(
                              {
                                title: t('roster.hideUnownedTipTitle'),
                                lines: [t('roster.hideUnownedTipLine')],
                                accent: 'amber',
                              },
                              { includeFocus: false }
                            )}
                          >
                            <input
                              type="checkbox"
                              checked={hideUnowned}
                              onChange={(e) => setHideUnowned(e.target.checked)}
                            />
                            <span>{t('roster.hideUnownedLabel')}</span>
                            <span
                              className={`badge ${unownedCbCount > 0 ? 'badge-unowned' : 'badge-muted'}`}
                            >
                              {t('roster.unownedCountBadge', { count: unownedCbCount })}
                            </span>
                          </label>
                          {unownedCbCount > 0 && (
                            <button
                              type="button"
                              className="btn btn-sm roster-mini-btn"
                              onClick={onResetUnownedCrimebrands}
                              {...tooltip.bind({
                                title: t('roster.resetUnownedCbTipTitle'),
                                lines: [
                                  t('roster.resetUnownedCbTipLine', { count: unownedCbCount }),
                                ],
                                accent: 'cyan',
                              })}
                            >
                              {t('roster.resetUnownedCbBtn')}
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  </div>

                  {filteredCrimebrands.length === 0 ? (
                    <div className="roster-cb-empty">
                      <span>{t('roster.pickerEmpty')}</span>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => {
                          setSearchQuery('');
                          setRarityFilter('all');
                          setSlotFilter('all');
                          setTagFilter('all');
                          setHideUnowned(false);
                        }}
                      >
                        {t('roster.pickerResetFilter')}
                      </button>
                    </div>
                  ) : (
                    <div className="roster-cb-candidates">
                      {filteredCrimebrands.map((cb) => {
                        const isEquipped = entry.crimebrands.includes(cb.id);
                        const isSelfCbUnowned = unownedCrimebrandSet.has(cb.id);
                        const isCbUnowned = !isAssist && isSelfCbUnowned;
                        const otherAllyIds = getOtherAlliesEquippingCrimebrand(
                          draftRoster,
                          entry.convict_id,
                          cb.id
                        );
                        const otherAllyNames = otherAllyIds
                          .map((uid) => resolveActorName(sim.dataset, uid, locale))
                          .join(locale === 'ja' ? '・' : ', ');
                        const isAtCopyLimitByOthers =
                          cb.max_copies !== undefined && otherAllyIds.length >= cb.max_copies;
                        const conflicts = isEquipped
                          ? []
                          : getConflictingCrimebrandIds(entry, cb.id, sim.dataset.crimebrands);
                        const cbName = resolveText(cb.name, cb.id);
                        const summary = renderCrimebrandSummary(cb);
                        const slotStatsStr = formatCrimebrandSlotStats(cb, locale);
                        const tags = extractCrimebrandTags(cb);
                        const conflictNames = conflicts
                          .map((cid) =>
                            resolveText(sim.dataset.crimebrands[cid]?.name, cid)
                          )
                          .join(', ');
                        const transferFromNames =
                          cb.max_copies !== undefined
                            ? otherAllyIds
                                .slice(0, Math.max(1, otherAllyIds.length + 1 - cb.max_copies))
                                .map((uid) => resolveActorName(sim.dataset, uid, locale))
                                .join(locale === 'ja' ? '・' : ', ')
                            : otherAllyNames;

                        return (
                          <div
                            key={cb.id}
                            className={`roster-cb-row${isEquipped ? ' is-equipped' : ''}${
                              isCbUnowned ? ' is-unowned' : ''
                            }${isAtCopyLimitByOthers && !isEquipped ? ' is-copy-limit-held' : ''}`}
                          >
                            <div
                              className="roster-cb-row-info"
                              {...tooltip.bind(
                                {
                                  title: `${cbName} [${formatSlotsRoman(cb.slots)}]`,
                                  lines: [
                                    ...(isAtCopyLimitByOthers
                                      ? [
                                          t('roster.equippedByAllyTipLine', {
                                            allies: otherAllyNames,
                                          }),
                                        ]
                                      : []),
                                    ...(isCbUnowned ? [t('roster.unownedEquippedWarning')] : []),
                                    ...buildCrimebrandTooltipLines(cb),
                                  ],
                                  badge: isCbUnowned
                                    ? `${cb.rarity} · ${t('roster.unownedBadge')}`
                                    : cb.max_copies === 1
                                      ? `${cb.rarity} · ${t('roster.oneSetBadge')}`
                                      : cb.rarity,
                                  accent: isCbUnowned
                                    ? 'amber'
                                    : cb.rarity === 'S'
                                      ? 'amber'
                                      : cb.rarity === 'A'
                                        ? 'violet'
                                        : 'cyan',
                                },
                                { includeFocus: false }
                              )}
                            >
                              <div className="roster-cb-row-head">
                                <span className={`badge badge-rarity-${cb.rarity}`}>
                                  {cb.rarity}
                                </span>
                                <strong>{cbName}</strong>
                                <span className="badge badge-info">
                                  {formatSlotsRoman(cb.slots)}
                                </span>
                                {cb.max_copies === 1 && (
                                  <span
                                    className="badge badge-copy-limit"
                                    {...tooltip.bind(
                                      {
                                        title: t('roster.oneSetTipTitle'),
                                        lines: [t('roster.oneSetTipLine')],
                                        accent: 'violet',
                                      },
                                      { stopPropagation: true, includeFocus: false }
                                    )}
                                  >
                                    {t('roster.oneSetBadge')}
                                  </span>
                                )}
                                {isAtCopyLimitByOthers && (
                                  <span
                                    className="badge badge-ally-equipped"
                                    {...tooltip.bind(
                                      {
                                        title: t('roster.equippedByAllyTipTitle'),
                                        lines: [
                                          t('roster.equippedByAllyTipLine', {
                                            allies: otherAllyNames,
                                          }),
                                        ],
                                        accent: 'amber',
                                      },
                                      { stopPropagation: true, includeFocus: false }
                                    )}
                                  >
                                    {t('roster.equippedByAllyBadge', {
                                      allies: otherAllyNames,
                                    })}
                                  </span>
                                )}
                                {isEquipped && (
                                  <span className="badge badge-wave-optimal">
                                    {t('roster.equippedBadge')}
                                  </span>
                                )}
                                {isCbUnowned && (
                                  <span className="badge badge-unowned">
                                    {t('roster.unownedBadge')}
                                  </span>
                                )}
                              </div>
                              {summary && <div className="roster-cb-row-desc">{summary}</div>}
                              {slotStatsStr && (
                                <div className="roster-cb-slot-stats">{slotStatsStr}</div>
                              )}
                              {tags.length > 0 && (
                                <div className="roster-cb-row-tags">
                                  {tags.map((tg) => (
                                    <span key={tg} className="roster-mini-tag">
                                      {getTagLabel(tg)}
                                    </span>
                                  ))}
                                </div>
                              )}
                            </div>

                            <div className="roster-cb-row-actions">
                              <button
                                type="button"
                                className={`roster-own-toggle-btn${isSelfCbUnowned ? ' is-unowned' : ''}`}
                                aria-pressed={isSelfCbUnowned}
                                aria-label={`${t('roster.toggleCbOwnedTipTitle')}: ${cbName}`}
                                onClick={() => onToggleCrimebrandOwned(cb.id)}
                                {...tooltip.bind({
                                  title: t('roster.toggleCbOwnedTipTitle'),
                                  lines: [
                                    isSelfCbUnowned
                                      ? t('roster.toggleCbOwnedToOwned', { name: cbName })
                                      : t('roster.toggleCbOwnedToUnowned', { name: cbName }),
                                  ],
                                  accent: isSelfCbUnowned ? 'amber' : 'cyan',
                                })}
                              >
                                {isSelfCbUnowned ? t('roster.unownedBtn') : t('roster.ownedBtn')}
                              </button>

                              {isEquipped ? (
                                <button
                                  type="button"
                                  className="btn btn-sm btn-danger"
                                  onClick={() => onUnequipCrimebrand(entry.convict_id, cb.id)}
                                >
                                  {t('roster.unequipBtn')}
                                </button>
                              ) : isAtCopyLimitByOthers ? (
                                <button
                                  type="button"
                                  className="btn btn-sm btn-transfer"
                                  onClick={() => onTransferCrimebrand(entry.convict_id, cb.id)}
                                  {...tooltip.bind({
                                    title: t('roster.transferTipTitle'),
                                    lines: [
                                      t('roster.transferTipLine', {
                                        from: transferFromNames,
                                        name: cbName,
                                      }),
                                      ...(conflicts.length > 0
                                        ? [
                                            t('roster.transferSwapTipLine', {
                                              others: conflictNames,
                                            }),
                                          ]
                                        : []),
                                    ],
                                    accent: 'amber',
                                  })}
                                >
                                  {t('roster.transferEquipBtn')}
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  className={`btn btn-sm${
                                    conflicts.length > 0 ? ' btn-warn' : ' btn-primary'
                                  }`}
                                  onClick={() => onEquipCrimebrand(entry.convict_id, cb.id)}
                                  {...(conflicts.length > 0
                                    ? tooltip.bind({
                                        title: t('roster.swapTipTitle'),
                                        lines: [
                                          t('roster.swapTipLine', {
                                            others: conflictNames,
                                            name: cbName,
                                          }),
                                        ],
                                        accent: 'amber',
                                      })
                                    : {})}
                                >
                                  {conflicts.length > 0
                                    ? t('roster.swapBtn')
                                    : t('roster.equipBtn')}
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </section>
    );
  };

  return (
    <div className="roster-pane" aria-label={t('roster.aria')}>
      {/* 0. [編成] サブビュー切替（編成パラメータ ⇔ 最適刻印検索） */}
      <div className="roster-subview-bar" role="tablist" aria-label={t('roster.subViewAria')}>
        <button
          type="button"
          role="tab"
          aria-selected={subView === 'params'}
          className={`roster-subview-btn${subView === 'params' ? ' active' : ''}`}
          onClick={() => onChangeSubView('params')}
        >
          {t('roster.subViewParams')}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={subView === 'finder'}
          className={`roster-subview-btn${subView === 'finder' ? ' active' : ''}`}
          onClick={() => onChangeSubView('finder')}
        >
          ✦ {t('roster.subViewFinder')}
        </button>
      </div>

      {/* 1. 編成ヘッダ＆アクションバー（両サブビュー共通で 1 クリック試着後の Undo/YAML 出力を即実行可能） */}
      <section className="editor-card roster-header-card">
        <div className="editor-card-head">
          <div className="header-group">
            <strong>{resolveText(draftRoster.name, draftRoster.id)}</strong>
            <span className="badge badge-muted">{draftRoster.id}</span>
            <span
              className={`badge ${isAtMaxUnits ? 'badge-wave-optimal' : 'badge-info'} roster-deployed-badge`}
            >
              {t('roster.deployedCountBadge', {
                count: draftRoster.entries.length,
                max: MAX_ROSTER_UNITS,
              })}
            </span>
            {isRosterDirty && (
              <span className="badge badge-dirty">{t('roster.dirtyBadge')}</span>
            )}
          </div>
          {subView === 'params' && (
            <button
              type="button"
              className={`btn btn-sm${memberPickerMode?.kind === 'add' ? ' btn-active' : ' btn-primary'}`}
              disabled={isAtMaxUnits && memberPickerMode?.kind !== 'add'}
              aria-expanded={memberPickerMode?.kind === 'add'}
              onClick={() =>
                setMemberPickerMode((prev) => (prev?.kind === 'add' ? null : { kind: 'add' }))
              }
              {...tooltip.bind({
                title: isAtMaxUnits
                  ? t('roster.addConvictMaxTipTitle')
                  : t('roster.addConvictTipTitle'),
                lines: [
                  isAtMaxUnits
                    ? t('roster.addConvictMaxTipLine')
                    : t('roster.addConvictTipLine'),
                ],
                accent: isAtMaxUnits ? 'amber' : 'cyan',
              })}
            >
              {memberPickerMode?.kind === 'add'
                ? t('roster.addConvictCloseBtn')
                : t('roster.addConvictBtn')}
            </button>
          )}
        </div>
        {subView === 'params' && (
          <div className="pane-subtitle roster-live-hint">{t('roster.liveHint')}</div>
        )}
        <div className="roster-action-bar">
          <button
            type="button"
            className="btn btn-sm"
            disabled={!canUndoRoster}
            onClick={onUndoRoster}
            {...tooltip.bind({
              title: t('roster.undoTipTitle'),
              lines: [t('roster.undoTipLine')],
              accent: 'cyan',
            })}
          >
            {t('roster.undoBtn')}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            disabled={!canRedoRoster}
            onClick={onRedoRoster}
            {...tooltip.bind({
              title: t('roster.redoTipTitle'),
              lines: [t('roster.redoTipLine')],
              accent: 'cyan',
            })}
          >
            {t('roster.redoBtn')}
          </button>
          <button
            type="button"
            className="btn btn-sm btn-warn"
            disabled={!isRosterDirty}
            onClick={onResetRoster}
            {...tooltip.bind({
              title: t('roster.resetTipTitle'),
              lines: [t('roster.resetTipLine')],
              accent: 'amber',
            })}
          >
            {t('roster.resetBtn')}
          </button>
          <button
            type="button"
            className={`btn btn-sm${rosterYamlCopied ? ' btn-active' : ''}`}
            onClick={onCopyRosterYaml}
            {...tooltip.bind({
              title: t('roster.copyYamlTipTitle'),
              lines: [t('roster.copyYamlTipLine')],
              accent: 'emerald',
            })}
          >
            {rosterYamlCopied ? t('roster.copiedYamlBtn') : t('roster.copyYamlBtn')}
          </button>
          <button
            type="button"
            className="btn btn-sm btn-primary"
            onClick={onDownloadRosterYaml}
            {...tooltip.bind({
              title: t('roster.saveYamlTipTitle'),
              lines: [t('roster.saveYamlTipLine', { file: rosterFileName })],
              accent: 'cyan',
            })}
          >
            {t('roster.saveYamlBtn')}
          </button>
        </div>
      </section>

      {subView === 'finder' ? (
        <CrimebrandFinderPane
          sim={sim}
          draftRoster={draftRoster}
          draftChart={draftChart}
          absF={absF}
          subF={subF}
          timeDisplayMode={timeDisplayMode}
          selectedEnemyId={selectedEnemyId}
          activeCasterId={activeCasterId}
          activeActionId={activeActionId}
          activeCommandId={activeCommandId}
          activeSeq={activeSeq}
          isAutoHit={isAutoHit}
          evalMaxPriority={evalMaxPriority}
          presetRequest={finderPresetRequest}
          ownershipState={ownershipState}
          onReplaceUnitCrimebrands={onReplaceUnitCrimebrands}
          onReplaceUnitCrimebrandsWithTransfer={onReplaceUnitCrimebrandsWithTransfer}
          onHoverSource={onHoverSource}
          enemyDefOverride={enemyDefOverride}
          enemyMdfOverride={enemyMdfOverride}
          onChangeEnemyDefOverride={onChangeEnemyDefOverride}
          onChangeEnemyMdfOverride={onChangeEnemyMdfOverride}
          critMode={critMode}
          onChangeCritMode={onChangeCritMode}
          viewportMode={viewportMode}
        />
      ) : (
        <>
          {/* 2. 装備中の局長権能（1 戦闘 1 種類・draftRoster.chief_potestas と完全単一ソース） */}
          {sim.stage.chief_enabled && potestasList.length > 0 && (
            <section
              className="editor-potestas-bar roster-potestas-card"
              {...tooltip.bind(
                {
                  title: t('roster.potestasTitle'),
                  lines: [
                    t('roster.potestasSyncHint'),
                    ...(activePotestasNote ? [activePotestasNote] : []),
                  ],
                  badge: 'F',
                  accent: 'amber',
                },
                { includeFocus: false }
              )}
            >
              <div className="editor-potestas-meta">
                <span className="editor-potestas-label">★ {t('roster.potestasTitle')}</span>
                <span className="badge badge-info">{t('roster.potestasSyncBadge')}</span>
              </div>
              <select
                className="ui-select editor-potestas-select"
                aria-label={t('roster.potestasTitle')}
                value={activePotestasId}
                onChange={(e) => onSelectPotestas(e.target.value)}
              >
                {potestasList.map((pot) => (
                  <option key={pot.id} value={pot.id}>
                    {resolveText(pot.name, pot.id)} ({pot.id})
                  </option>
                ))}
              </select>
            </section>
          )}

          {/* 2.5. 展開式コンビクト追加／入替ピッカー（最大 6 名・レアリティ／特化／未所持フィルタ＆フレーム精度表示） */}
          {memberPickerMode !== null && (
            <section className="editor-card roster-member-picker">
              <div className="editor-card-head">
                <strong>
                  {memberPickerMode.kind === 'add'
                    ? t('roster.memberPickerAddTitle', { remaining: remainingSlots })
                    : t('roster.memberPickerReplaceTitle', {
                        name: resolveActorName(sim.dataset, memberPickerMode.targetUnitId, locale),
                      })}
                </strong>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setMemberPickerMode(null)}
                >
                  {t('roster.memberPickerCloseBtn')}
                </button>
              </div>

              <div className="roster-cb-picker-top">
                {!isMobileViewport || memberTextSearchOpen ? (
                  <input
                    type="text"
                    className="ui-input roster-cb-search"
                    aria-label={t('roster.memberSearchAria')}
                    placeholder={t('roster.memberSearchPlaceholder')}
                    value={memberSearchQuery}
                    onChange={(e) => setMemberSearchQuery(e.target.value)}
                  />
                ) : null}
                {isMobileViewport && (
                  <button
                    type="button"
                    className={`btn btn-sm mobile-search-toggle-btn${
                      memberTextSearchOpen || memberSearchQuery ? ' btn-active' : ''
                    }`}
                    aria-expanded={memberTextSearchOpen}
                    onClick={() => {
                      if (memberTextSearchOpen) {
                        setMemberTextSearchOpen(false);
                        setMemberSearchQuery('');
                      } else {
                        setMemberTextSearchOpen(true);
                      }
                    }}
                  >
                    {memberTextSearchOpen
                      ? t('mobile.imeSearchCloseBtn')
                      : t('mobile.imeSearchOpenBtn')}
                  </button>
                )}
                <span className="pane-subtitle roster-cb-count">
                  {t('roster.memberCount', {
                    shown: filteredConvicts.length,
                    total: allConvicts.length,
                  })}
                </span>
              </div>

              <div className="roster-cb-filter-row">
                <div
                  className="roster-seg-group roster-rarity-group"
                  role="group"
                  aria-label={t('roster.rarityFilterAria')}
                >
                  {RARITY_FILTERS.map((rf) => (
                    <button
                      key={rf}
                      type="button"
                      className={`roster-seg-btn roster-rarity-btn${
                        rf !== 'all' ? ` is-rarity-${rf}` : ''
                      }${memberRarityFilter === rf ? ' active' : ''}`}
                      aria-pressed={memberRarityFilter === rf}
                      onClick={() => setMemberRarityFilter(rf)}
                    >
                      {rf === 'all' ? t('roster.rarityFilterAll') : rf}
                    </button>
                  ))}
                </div>

                <div
                  className="roster-tag-chips"
                  role="group"
                  aria-label={t('roster.professionFilterAria')}
                >
                  {PROFESSION_FILTERS.map((pf) => (
                    <button
                      key={pf}
                      type="button"
                      className={`roster-tag-chip${memberProfessionFilter === pf ? ' active' : ''}`}
                      aria-pressed={memberProfessionFilter === pf}
                      style={
                        pf !== 'all' && memberProfessionFilter !== pf
                          ? { borderColor: getTendencyColor(pf), color: getTendencyColor(pf) }
                          : undefined
                      }
                      onClick={() => setMemberProfessionFilter(pf)}
                    >
                      {pf === 'all'
                        ? t('roster.professionFilterAll')
                        : getTendencyDisplayName(pf, locale)}
                    </button>
                  ))}
                </div>

                <div className="roster-cb-ownership-bar">
                  <label
                    className="roster-ownership-toggle"
                    {...tooltip.bind(
                      {
                        title: t('roster.hideUnownedConvictsTipTitle'),
                        lines: [t('roster.hideUnownedConvictsTipLine')],
                        accent: 'amber',
                      },
                      { includeFocus: false }
                    )}
                  >
                    <input
                      type="checkbox"
                      checked={hideUnownedConvicts}
                      onChange={(e) => setHideUnownedConvicts(e.target.checked)}
                    />
                    <span>{t('roster.hideUnownedConvictsLabel')}</span>
                    <span
                      className={`badge ${unownedConvictCount > 0 ? 'badge-unowned' : 'badge-muted'}`}
                    >
                      {t('roster.unownedCountBadge', { count: unownedConvictCount })}
                    </span>
                  </label>
                </div>
              </div>

              {filteredConvicts.length === 0 ? (
                <div className="roster-cb-empty">
                  <span>{t('roster.memberPickerEmpty')}</span>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      setMemberSearchQuery('');
                      setMemberRarityFilter('all');
                      setMemberProfessionFilter('all');
                      setHideUnownedConvicts(false);
                    }}
                  >
                    {t('roster.pickerResetFilter')}
                  </button>
                </div>
              ) : (
                <div className="roster-member-candidates">
                  {filteredConvicts.map((convict) => {
                    const cName = resolveText(convict.name, convict.id);
                    const codeStr = formatConvictCode(convict.code);
                    const isDeployed = deployedUnitIds.has(convict.id);
                    const isUnowned = unownedConvictSet.has(convict.id);
                    const tColor = getTendencyColor(convict.tendency);
                    const tShort = getTendencyShort(convict.tendency, locale);
                    const desc = resolveText(convict.description);
                    const canApply =
                      memberPickerMode.kind === 'add'
                        ? !isDeployed && !isAtMaxUnits
                        : !isDeployed;

                    return (
                      <div
                        key={convict.id}
                        className={`roster-member-row${isDeployed ? ' is-deployed' : ''}${
                          isUnowned ? ' is-unowned' : ''
                        }`}
                      >
                        <div
                          className="roster-member-row-info"
                          {...tooltip.bind(
                            {
                              title: `${cName}${codeStr ? ` (${codeStr})` : ''}`,
                              badge: `${convict.rarity} · ${getTendencyDisplayName(convict.tendency, locale)}`,
                              lines: [
                                ...(desc ? [desc] : []),
                                ...(convict.frame_notes
                                  ? [resolveText(convict.frame_notes)]
                                  : []),
                              ],
                              accent:
                                convict.rarity === 'S'
                                  ? 'amber'
                                  : convict.rarity === 'A'
                                    ? 'violet'
                                    : 'cyan',
                            },
                            { includeFocus: false }
                          )}
                        >
                          <div className="roster-cb-row-head">
                            <span className={`badge badge-rarity-${convict.rarity}`}>
                              {convict.rarity}
                            </span>
                            <span
                              className="roster-tendency-badge"
                              style={{ borderColor: tColor, color: tColor }}
                            >
                              {tShort}
                            </span>
                            <strong>{cName}</strong>
                            {codeStr && <span className="roster-member-code">{codeStr}</span>}
                            {renderFrameAccuracyBadge(convict)}
                            {isDeployed && (
                              <span className="badge badge-wave-optimal">
                                {t('roster.inRosterBadge')}
                              </span>
                            )}
                            {isUnowned && (
                              <span className="badge badge-unowned">
                                {t('roster.unownedBadge')}
                              </span>
                            )}
                          </div>
                          {desc && <div className="roster-cb-row-desc">{desc}</div>}
                        </div>

                        <div className="roster-cb-row-actions">
                          <button
                            type="button"
                            className={`roster-own-toggle-btn${isUnowned ? ' is-unowned' : ''}`}
                            aria-pressed={isUnowned}
                            aria-label={`${t('roster.toggleConvictOwnedTipTitle')}: ${cName}`}
                            onClick={() => onToggleConvictOwned(convict.id)}
                            {...tooltip.bind({
                              title: t('roster.toggleConvictOwnedTipTitle'),
                              lines: [
                                isUnowned
                                  ? t('roster.toggleConvictOwnedToOwned', { name: cName })
                                  : t('roster.toggleConvictOwnedToUnowned', { name: cName }),
                              ],
                              accent: isUnowned ? 'amber' : 'cyan',
                            })}
                          >
                            {isUnowned ? t('roster.unownedBtn') : t('roster.ownedBtn')}
                          </button>

                          <button
                            type="button"
                            className={`btn btn-sm${canApply ? ' btn-primary' : ''}`}
                            disabled={!canApply}
                            onClick={() => {
                              if (!canApply) return;
                              if (memberPickerMode.kind === 'add') {
                                onAddConvictToRoster(convict.id);
                                setExpandedUnitId(convict.id);
                                if (draftRoster.entries.length + 1 >= MAX_ROSTER_UNITS) {
                                  setMemberPickerMode(null);
                                }
                              } else {
                                onReplaceConvictInRoster(
                                  memberPickerMode.targetUnitId,
                                  convict.id
                                );
                                setExpandedUnitId(convict.id);
                                setMemberPickerMode(null);
                              }
                            }}
                          >
                            {memberPickerMode.kind === 'add'
                              ? t('roster.memberAddActionBtn')
                              : t('roster.memberReplaceActionBtn')}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          )}

          {/* 3. コンビクト編成カード一覧 */}
          <div className="roster-unit-list">{draftRoster.entries.map(renderUnitCard)}</div>
        </>
      )}
    </div>
  );
}
