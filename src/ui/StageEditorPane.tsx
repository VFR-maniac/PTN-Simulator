// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { useEffect, useMemo, useState } from 'react';
import {
  formatAreaSpecLabel,
  formatRemainingTime,
  resolveWaveDisplayName,
  type SimulationTimeline,
} from '../engine/index.ts';
import type { MessageKey } from '../i18n/index.ts';
import { useLocale } from '../i18n/LocaleContext.tsx';
import {
  resolveEnemyFootprintDims,
  type EnemyCoreSpec,
  type EnemyExposeEvent,
  type EnemyInstance,
  type Stage,
} from '../schema/index.ts';
import {
  detectMoveRestrictionPreset,
  getEnemyMaxCoreCount,
  STAGE_MOVE_LIMIT_ABYSS,
  STAGE_MOVE_LIMIT_SHADOW,
  summarizeStageTiles,
  updateEnemyLocalizedName,
  updateLocalizedOptionalText,
  type CreateBlankStageOptions,
  type EnemyPathPointInput,
  type EnemyPathPointPatch,
  type EnemyUpdatePatch,
  type StageMetaUpdatePatch,
  type StageMoveRestrictionPresetKey,
  type StagePaintTool,
  type StageWaveAddOptions,
  type StageWaveUpdatePatch,
} from './stage_editor.ts';
import { StageEnemyPathSection } from './StageEnemyPathSection.tsx';
import { StageWaveEditorSection } from './StageWaveEditorSection.tsx';
import { useTooltip } from './TooltipLayer.tsx';
import type { StageOptionItem } from './useStageEditor.ts';

export interface StageEditorPaneProps {
  sim: SimulationTimeline;
  draftStage: Stage;
  availableStages: readonly StageOptionItem[];
  isActiveStageCustom: boolean;
  onSelectStage: (stageId: string) => void;
  onCreateBlankStage: (options?: CreateBlankStageOptions) => void;
  onUpdateStageMeta: (patch: StageMetaUpdatePatch) => void;
  isStageDirty: boolean;
  canUndoStage: boolean;
  canRedoStage: boolean;
  onUndoStage: () => void;
  onRedoStage: () => void;
  onResetStage: () => void;
  onCopyStageYaml: () => void;
  stageYamlCopied: boolean;
  onDownloadStageYaml: () => void;
  paintTool: StagePaintTool;
  onSelectPaintTool: (tool: StagePaintTool) => void;
  onClearRestrictedTiles: () => void;
  selectedEnemyId: string | null;
  onSelectEnemy: (enemyId: string | null) => void;
  isPickingEnemyPos: boolean;
  onTogglePickEnemyPos: () => void;
  isPickingPathPoint: boolean;
  onTogglePickPathPoint: () => void;
  onAddEnemy: () => void;
  onDuplicateEnemy: (enemyId: string) => void;
  onRemoveEnemy: (enemyId: string) => void;
  onUpdateEnemy: (enemyId: string, patch: EnemyUpdatePatch) => void;
  onAddEnemyPathPoint: (enemyId: string, input?: EnemyPathPointInput) => void;
  onUpdateEnemyPathPoint: (enemyId: string, pointIndex: number, patch: EnemyPathPointPatch) => void;
  onRemoveEnemyPathPoint: (enemyId: string, pointIndex: number) => void;
  onClearEnemyPath: (enemyId: string) => void;
  onAddExposeEvent: (enemyId: string) => void;
  onUpdateExposeEvent: (
    enemyId: string,
    eventIndex: number,
    patch: Partial<EnemyExposeEvent>
  ) => void;
  onRemoveExposeEvent: (enemyId: string, eventIndex: number) => void;
  onAddWave: (options?: StageWaveAddOptions) => void;
  onUpdateWave: (waveId: string, patch: StageWaveUpdatePatch) => void;
  onMoveWave: (waveId: string, direction: 'up' | 'down') => void;
  onRemoveWave: (waveId: string) => void;
}

const PAINT_TOOL_DEFS: ReadonlyArray<{
  tool: StagePaintTool;
  labelKey: MessageKey;
  tipKey: MessageKey;
  swatchClass: string;
}> = [
  {
    tool: 'none',
    labelKey: 'stageEditor.tool.none',
    tipKey: 'stageEditor.toolTip.none',
    swatchClass: 'is-none',
  },
  {
    tool: 'normal',
    labelKey: 'stageEditor.tool.normal',
    tipKey: 'stageEditor.toolTip.normal',
    swatchClass: 'is-normal',
  },
  {
    tool: 'blocked',
    labelKey: 'stageEditor.tool.blocked',
    tipKey: 'stageEditor.toolTip.blocked',
    swatchClass: 'is-blocked',
  },
  {
    tool: 'ally_blocked',
    labelKey: 'stageEditor.tool.ally_blocked',
    tipKey: 'stageEditor.toolTip.ally_blocked',
    swatchClass: 'is-ally-blocked',
  },
  {
    tool: 'spawn',
    labelKey: 'stageEditor.tool.spawn',
    tipKey: 'stageEditor.toolTip.spawn',
    swatchClass: 'is-spawn',
  },
  {
    tool: 'chief',
    labelKey: 'stageEditor.tool.chief',
    tipKey: 'stageEditor.toolTip.chief',
    swatchClass: 'is-chief',
  },
];

const FOOTPRINT_PRESETS: ReadonlyArray<{ w: number; h: number }> = [
  { w: 1, h: 1 },
  { w: 2, h: 2 },
  { w: 3, h: 3 },
  { w: 4, h: 5 },
];

const CLASS_BADGE_LABELS: Record<EnemyInstance['classification'], string> = {
  boss: 'BOSS',
  elite: 'ELITE',
  normal: 'MOB',
  summon: 'SUMMON',
};

export function getStagePaintToolLabelKey(tool: StagePaintTool): MessageKey {
  switch (tool) {
    case 'normal':
      return 'stageEditor.tool.normal';
    case 'blocked':
      return 'stageEditor.tool.blocked';
    case 'ally_blocked':
      return 'stageEditor.tool.ally_blocked';
    case 'spawn':
      return 'stageEditor.tool.spawn';
    case 'chief':
      return 'stageEditor.tool.chief';
    default:
      return 'stageEditor.tool.none';
  }
}

export function StageEditorPane({
  sim,
  draftStage,
  availableStages,
  isActiveStageCustom,
  onSelectStage,
  onCreateBlankStage,
  onUpdateStageMeta,
  isStageDirty,
  canUndoStage,
  canRedoStage,
  onUndoStage,
  onRedoStage,
  onResetStage,
  onCopyStageYaml,
  stageYamlCopied,
  onDownloadStageYaml,
  paintTool,
  onSelectPaintTool,
  onClearRestrictedTiles,
  selectedEnemyId,
  onSelectEnemy,
  isPickingEnemyPos,
  onTogglePickEnemyPos,
  isPickingPathPoint,
  onTogglePickPathPoint,
  onAddEnemy,
  onDuplicateEnemy,
  onRemoveEnemy,
  onUpdateEnemy,
  onAddEnemyPathPoint,
  onUpdateEnemyPathPoint,
  onRemoveEnemyPathPoint,
  onClearEnemyPath,
  onAddExposeEvent,
  onUpdateExposeEvent,
  onRemoveExposeEvent,
  onAddWave,
  onUpdateWave,
  onMoveWave,
  onRemoveWave,
}: StageEditorPaneProps) {
  const { locale, t, resolveText } = useLocale();
  const tooltip = useTooltip();

  const [blankIncludeSpawns, setBlankIncludeSpawns] = useState<boolean>(true);
  const [blankIncludeDummyEnemy, setBlankIncludeDummyEnemy] = useState<boolean>(true);

  const resolvedStageName = resolveText(draftStage.name, draftStage.id);
  const [stageNameDraft, setStageNameDraft] = useState<string>(resolvedStageName);
  useEffect(() => {
    setStageNameDraft(resolvedStageName);
  }, [draftStage.id, locale, resolvedStageName]);

  const resolvedStageDesc = draftStage.description
    ? resolveText(draftStage.description, '')
    : '';
  const [stageDescDraft, setStageDescDraft] = useState<string>(resolvedStageDesc);
  useEffect(() => {
    setStageDescDraft(resolvedStageDesc);
  }, [draftStage.id, locale, resolvedStageDesc]);

  const tileSummary = useMemo(() => summarizeStageTiles(draftStage), [draftStage]);
  const selectedEnemy = useMemo<EnemyInstance | null>(() => {
    if (draftStage.enemies.length === 0) return null;
    if (selectedEnemyId) {
      const hit = draftStage.enemies.find((e) => e.instance_id === selectedEnemyId);
      if (hit) return hit;
    }
    return draftStage.enemies[0] ?? null;
  }, [draftStage.enemies, selectedEnemyId]);

  const resolvedSelectedEnemyName = selectedEnemy
    ? resolveText(selectedEnemy.name, selectedEnemy.instance_id)
    : '';
  const [nameDraft, setNameDraft] = useState<string>(resolvedSelectedEnemyName);

  useEffect(() => {
    setNameDraft(resolvedSelectedEnemyName);
  }, [selectedEnemy?.instance_id, locale, resolvedSelectedEnemyName]);

  const { cols, rows } = draftStage.grid;
  const fps = sim.fps;
  const timeLimitF = draftStage.time_limit_f;

  const selectedDims = selectedEnemy ? resolveEnemyFootprintDims(selectedEnemy) : { w: 1, h: 1 };
  const validFootprintPresets = useMemo(
    () => FOOTPRINT_PRESETS.filter((p) => p.w <= cols && p.h <= rows),
    [cols, rows]
  );

  const formatFrameRem = (f: number): string =>
    t('stageEditor.frameTimeReadout', {
      rem: formatRemainingTime(Math.max(0, f), timeLimitF, fps),
    });

  return (
    <div className="stage-pane" aria-label={t('stageEditor.aria')}>
      {/* 1. ヘッダツールバー・ステージ切替・白紙新規作成・基本メタ編集 */}
      <div className="stage-card stage-header-card">
        <div className="stage-header-top">
          <div className="stage-title-wrap">
            <strong className="stage-title">{resolvedStageName}</strong>
            <span className="badge badge-muted">
              {t('stageEditor.gridBadge', { cols, rows })}
            </span>
            {isActiveStageCustom && (
              <span className="badge badge-info">{t('stageEditor.customStageBadge')}</span>
            )}
            {isStageDirty && (
              <span className="badge badge-dirty">{t('stageEditor.dirtyBadge')}</span>
            )}
          </div>
        </div>

        {/* ステージ切替 ＆ 白紙ステージ新規作成 */}
        <div className="stage-switcher-bar">
          <label className="stage-switcher-field">
            <span className="stage-field-label">{t('stageEditor.stageSelectLabel')}</span>
            <select
              className="stage-select"
              value={draftStage.id}
              onChange={(e) => onSelectStage(e.target.value)}
            >
              {availableStages.map((item) => {
                const displayName = resolveText(item.stage.name, item.id);
                const prefix = item.isCustom ? `[${t('stageEditor.customStageBadge')}] ` : '';
                const dirtyMark = item.isDirty ? ' *' : '';
                return (
                  <option key={item.id} value={item.id}>
                    {prefix}
                    {displayName}
                    {dirtyMark}
                  </option>
                );
              })}
            </select>
          </label>
          <button
            type="button"
            className="btn btn-sm btn-primary stage-new-blank-btn"
            onClick={() =>
              onCreateBlankStage({
                includeDefaultSpawns: blankIncludeSpawns,
                includeDummyEnemy: blankIncludeDummyEnemy,
              })
            }
            {...tooltip.bind({
              title: t('stageEditor.newBlankStageBtn'),
              lines: [t('stageEditor.newBlankStageTip')],
              accent: 'emerald',
            })}
          >
            {t('stageEditor.newBlankStageBtn')}
          </button>
        </div>

        <div className="stage-blank-options">
          <span className="stage-blank-options-label">{t('stageEditor.blankOptionsLabel')}</span>
          <label className="stage-checkbox-inline">
            <input
              type="checkbox"
              checked={blankIncludeSpawns}
              onChange={(e) => setBlankIncludeSpawns(e.target.checked)}
            />
            <span>{t('stageEditor.blankOptionSpawns')}</span>
          </label>
          <label className="stage-checkbox-inline">
            <input
              type="checkbox"
              checked={blankIncludeDummyEnemy}
              onChange={(e) => setBlankIncludeDummyEnemy(e.target.checked)}
            />
            <span>{t('stageEditor.blankOptionDummyEnemy')}</span>
          </label>
        </div>

        {/* ステージ基本メタ編集（ステージ名・説明・制限時間・局長権能有効） */}
        <div className="stage-meta-grid">
          <label className="stage-field stage-field-span2">
            <span className="stage-field-label">
              {t('stageEditor.stageNameLabel', { locale: locale.toUpperCase() })}
            </span>
            <input
              type="text"
              className="stage-input"
              value={stageNameDraft}
              onChange={(e) => {
                const val = e.target.value;
                setStageNameDraft(val);
                const nextName = updateEnemyLocalizedName(draftStage.name, locale, val);
                if (nextName !== draftStage.name) {
                  onUpdateStageMeta({ name: nextName });
                }
              }}
              onBlur={() => {
                if (stageNameDraft.trim().length === 0) {
                  setStageNameDraft(resolvedStageName);
                }
              }}
            />
          </label>

          <label className="stage-field stage-field-span2">
            <span className="stage-field-label">{t('stageEditor.stageDescLabel')}</span>
            <input
              type="text"
              className="stage-input"
              placeholder={t('stageEditor.stageDescPlaceholder')}
              value={stageDescDraft}
              onChange={(e) => {
                const val = e.target.value;
                setStageDescDraft(val);
                const nextDesc = updateLocalizedOptionalText(draftStage.description, locale, val);
                onUpdateStageMeta({ description: nextDesc });
              }}
            />
          </label>

          <label className="stage-field">
            <span className="stage-field-label">
              {t('stageEditor.timeLimitLabel')}{' '}
              <span className="stage-muted-inline">
                ({formatRemainingTime(0, timeLimitF, fps)})
              </span>
            </span>
            <input
              type="number"
              min={15}
              max={99999}
              step={15}
              className="stage-input"
              value={timeLimitF}
              onChange={(e) =>
                onUpdateStageMeta({ time_limit_f: Number(e.target.value) })
              }
            />
          </label>

          <label className="stage-checkbox-row stage-meta-chief-toggle">
            <input
              type="checkbox"
              checked={draftStage.chief_enabled}
              onChange={(e) => onUpdateStageMeta({ chief_enabled: e.target.checked })}
            />
            <span>{t('stageEditor.chiefEnabledLabel')}</span>
          </label>
        </div>

        {/* 移動回数上限（暗域35 / 暗影50 / 無制限）＆ 汎用移動範囲制限 */}
        {(() => {
          const moveLimit = draftStage.move_limit;
          const restrictPreset = detectMoveRestrictionPreset(draftStage.move_restriction);
          const restrictAnchor = draftStage.move_restriction_anchor ?? 'unit';
          const customAreaLabel =
            restrictPreset === 'custom' && draftStage.move_restriction
              ? formatAreaSpecLabel(draftStage.move_restriction)
              : '';
          return (
            <div className="stage-move-config">
              <div className="stage-section-head">
                <strong className="stage-section-title">{t('stageEditor.moveSectionTitle')}</strong>
              </div>
              <div className="stage-move-limit-row">
                <label className="stage-field stage-move-limit-field">
                  <span className="stage-field-label">{t('stageEditor.moveLimitLabel')}</span>
                  <input
                    type="number"
                    inputMode="numeric"
                    min={0}
                    max={999}
                    step={1}
                    className="stage-input"
                    placeholder={t('stageEditor.moveLimitPlaceholder')}
                    value={moveLimit ?? ''}
                    onChange={(e) => {
                      const raw = e.target.value.trim();
                      if (raw === '') {
                        onUpdateStageMeta({ move_limit: null });
                        return;
                      }
                      const parsed = Number(raw);
                      if (Number.isFinite(parsed)) {
                        onUpdateStageMeta({ move_limit: parsed });
                      }
                    }}
                  />
                </label>
                <div
                  className="stage-move-preset-row"
                  role="group"
                  aria-label={t('stageEditor.moveLimitLabel')}
                >
                  <button
                    type="button"
                    className={`btn btn-sm${moveLimit === undefined ? ' btn-primary' : ''}`}
                    aria-pressed={moveLimit === undefined}
                    onClick={() => onUpdateStageMeta({ move_limit: null })}
                  >
                    {t('stageEditor.movePresetUnlimited')}
                  </button>
                  <button
                    type="button"
                    className={`btn btn-sm${moveLimit === STAGE_MOVE_LIMIT_ABYSS ? ' btn-primary' : ''}`}
                    aria-pressed={moveLimit === STAGE_MOVE_LIMIT_ABYSS}
                    onClick={() => onUpdateStageMeta({ move_limit: STAGE_MOVE_LIMIT_ABYSS })}
                  >
                    {t('stageEditor.movePresetAbyss35')}
                  </button>
                  <button
                    type="button"
                    className={`btn btn-sm${moveLimit === STAGE_MOVE_LIMIT_SHADOW ? ' btn-primary' : ''}`}
                    aria-pressed={moveLimit === STAGE_MOVE_LIMIT_SHADOW}
                    onClick={() => onUpdateStageMeta({ move_limit: STAGE_MOVE_LIMIT_SHADOW })}
                  >
                    {t('stageEditor.movePresetShadow50')}
                  </button>
                </div>
              </div>

              <div className="stage-move-restrict-grid">
                <label className="stage-field">
                  <span className="stage-field-label">{t('stageEditor.moveRestrictLabel')}</span>
                  <select
                    className="stage-select"
                    value={restrictPreset}
                    onChange={(e) => {
                      const val = e.target.value as StageMoveRestrictionPresetKey;
                      if (val === 'none') {
                        onUpdateStageMeta({ move_restriction: null });
                      } else if (val === 'diamond_5' || val === 'diamond' || val === 'grid_3x3') {
                        onUpdateStageMeta({ move_restriction: val });
                      }
                    }}
                  >
                    <option value="none">{t('moveRestrict.preset.none')}</option>
                    <option value="diamond_5">{t('moveRestrict.preset.diamond_5')}</option>
                    <option value="diamond">{t('moveRestrict.preset.diamond')}</option>
                    <option value="grid_3x3">{t('moveRestrict.preset.grid_3x3')}</option>
                    {restrictPreset === 'custom' && (
                      <option value="custom">
                        {t('moveRestrict.preset.custom', { label: customAreaLabel })}
                      </option>
                    )}
                  </select>
                </label>

                {draftStage.move_restriction !== undefined && (
                  <div className="stage-field">
                    <span className="stage-field-label">
                      {t('stageEditor.moveRestrictAnchorLabel')}
                    </span>
                    <div
                      className="stage-move-anchor-group"
                      role="group"
                      aria-label={t('stageEditor.moveRestrictAnchorLabel')}
                    >
                      <button
                        type="button"
                        className={`btn btn-sm${restrictAnchor === 'unit' ? ' btn-primary' : ''}`}
                        aria-pressed={restrictAnchor === 'unit'}
                        onClick={() => onUpdateStageMeta({ move_restriction_anchor: 'unit' })}
                      >
                        {t('moveRestrict.anchor.unit')}
                      </button>
                      <button
                        type="button"
                        className={`btn btn-sm${restrictAnchor === 'board' ? ' btn-primary' : ''}`}
                        aria-pressed={restrictAnchor === 'board'}
                        onClick={() => onUpdateStageMeta({ move_restriction_anchor: 'board' })}
                      >
                        {t('moveRestrict.anchor.board')}
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {restrictPreset === 'custom' && (
                <p className="stage-move-custom-hint">
                  {t('stageEditor.moveRestrictCustomHint', { label: customAreaLabel })}
                </p>
              )}
            </div>
          );
        })()}

        <p className="stage-live-hint">{t('stageEditor.liveHint')}</p>
        <div className="stage-action-bar">
          <button
            type="button"
            className="btn btn-sm"
            disabled={!canUndoStage}
            onClick={onUndoStage}
            {...tooltip.bind({ title: t('stageEditor.undoTip'), accent: 'cyan' })}
          >
            {t('stageEditor.undoBtn')}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            disabled={!canRedoStage}
            onClick={onRedoStage}
            {...tooltip.bind({ title: t('stageEditor.redoTip'), accent: 'cyan' })}
          >
            {t('stageEditor.redoBtn')}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            disabled={!isStageDirty && !canUndoStage && !canRedoStage}
            onClick={onResetStage}
            {...tooltip.bind({ title: t('stageEditor.resetTip'), accent: 'amber' })}
          >
            {t('stageEditor.resetBtn')}
          </button>
          <button
            type="button"
            className={`btn btn-sm${stageYamlCopied ? ' btn-primary' : ''}`}
            onClick={onCopyStageYaml}
            {...tooltip.bind({ title: t('stageEditor.copyYamlTip'), accent: 'emerald' })}
          >
            {stageYamlCopied ? t('stageEditor.copiedYamlBtn') : t('stageEditor.copyYamlBtn')}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={onDownloadStageYaml}
            {...tooltip.bind({ title: t('stageEditor.downloadYamlTip'), accent: 'emerald' })}
          >
            {t('stageEditor.downloadYamlBtn')}
          </button>
        </div>
      </div>

      {/* 2. 盤面タイルペイントツールバー */}
      <div className="stage-card stage-paint-card">
        <div className="stage-section-head">
          <strong className="stage-section-title">{t('stageEditor.paintSectionTitle')}</strong>
          <span className="stage-tile-stats">
            {t('stageEditor.tileStats', {
              blocked: tileSummary.blockedCount,
              allyBlocked: tileSummary.allyBlockedCount,
              spawn: tileSummary.spawnCount,
            })}
          </span>
        </div>

        <div className="stage-paint-pills" role="group" aria-label={t('stageEditor.paintSectionTitle')}>
          {PAINT_TOOL_DEFS.map((item) => {
            const isActive = paintTool === item.tool;
            return (
              <button
                key={item.tool}
                type="button"
                aria-pressed={isActive}
                className={`stage-paint-pill ${item.swatchClass}${isActive ? ' active' : ''}`}
                onClick={() => onSelectPaintTool(item.tool)}
                {...tooltip.bind({
                  title: t(item.labelKey),
                  lines: [t(item.tipKey)],
                  accent:
                    item.tool === 'blocked'
                      ? 'amber'
                      : item.tool === 'ally_blocked'
                        ? 'violet'
                        : item.tool === 'spawn'
                          ? 'dmg'
                          : 'cyan',
                })}
              >
                <span className={`stage-paint-dot ${item.swatchClass}`} aria-hidden="true" />
                <span>{t(item.labelKey)}</span>
              </button>
            );
          })}
        </div>

        {paintTool !== 'none' && (
          <div className="stage-paint-active-hint">
            {t('stageEditor.paintActiveHint', {
              tool: t(getStagePaintToolLabelKey(paintTool)),
            })}
          </div>
        )}

        <div className="stage-paint-footer">
          <button
            type="button"
            className="btn btn-sm"
            disabled={tileSummary.blockedCount === 0 && tileSummary.allyBlockedCount === 0}
            onClick={onClearRestrictedTiles}
            {...tooltip.bind({
              title: t('stageEditor.clearRestrictedBtn'),
              lines: [t('stageEditor.clearRestrictedTip')],
              accent: 'amber',
            })}
          >
            {t('stageEditor.clearRestrictedBtn')}
          </button>
        </div>
      </div>

      {/* 2.5. Wave ＆ トリガー設定 */}
      <StageWaveEditorSection
        sim={sim}
        draftStage={draftStage}
        onAddWave={onAddWave}
        onUpdateWave={onUpdateWave}
        onMoveWave={onMoveWave}
        onRemoveWave={onRemoveWave}
      />

      {/* 3. 敵ユニット一覧 */}
      <div className="stage-card stage-enemy-list-card">
        <div className="stage-section-head">
          <strong className="stage-section-title">
            {t('stageEditor.enemySectionTitle', { count: draftStage.enemies.length })}
          </strong>
          <button
            type="button"
            className="btn btn-sm btn-primary"
            onClick={onAddEnemy}
            {...tooltip.bind({
              title: t('stageEditor.addEnemyBtn'),
              lines: [t('stageEditor.addEnemyTip')],
              accent: 'emerald',
            })}
          >
            {t('stageEditor.addEnemyBtn')}
          </button>
        </div>

        {draftStage.enemies.length === 0 ? (
          <div className="stage-empty-note">{t('stageEditor.noEnemies')}</div>
        ) : (
          <div className="stage-enemy-list">
            {draftStage.enemies.map((enemy) => {
              const isSelected = selectedEnemy?.instance_id === enemy.instance_id;
              const dims = resolveEnemyFootprintDims(enemy);
              const maxCores = getEnemyMaxCoreCount(enemy);
              const defText = enemy.stats.def !== null ? String(enemy.stats.def) : t('stageEditor.statNullShort');
              const mdfText = enemy.stats.mdf !== null ? String(enemy.stats.mdf) : t('stageEditor.statNullShort');

              return (
                <div
                  key={enemy.instance_id}
                  className={`stage-enemy-row${isSelected ? ' is-selected' : ''}`}
                >
                  <button
                    type="button"
                    className="stage-enemy-select-btn"
                    onClick={() => onSelectEnemy(enemy.instance_id)}
                  >
                    <span className={`stage-class-badge is-${enemy.classification}`}>
                      {CLASS_BADGE_LABELS[enemy.classification]}
                    </span>
                    <span className="stage-enemy-name">
                      {resolveText(enemy.name, enemy.instance_id)}
                    </span>
                    <span className="stage-enemy-meta">
                      {dims.w}×{dims.h} ·{' '}
                      {maxCores > 0
                        ? t('stageEditor.coreCountShort', { count: maxCores })
                        : t('stageEditor.noCoreShort')}{' '}
                      · D{defText}/M{mdfText}
                    </span>
                  </button>
                  <div className="stage-enemy-row-actions">
                    <button
                      type="button"
                      className="btn btn-xs"
                      onClick={() => onDuplicateEnemy(enemy.instance_id)}
                      {...tooltip.bind({
                        title: t('stageEditor.duplicateEnemyBtn'),
                        lines: [t('stageEditor.duplicateEnemyTip')],
                        accent: 'cyan',
                      })}
                    >
                      {t('stageEditor.duplicateEnemyBtn')}
                    </button>
                    <button
                      type="button"
                      className="btn btn-xs btn-danger"
                      onClick={() => onRemoveEnemy(enemy.instance_id)}
                      {...tooltip.bind({
                        title: t('stageEditor.deleteEnemyBtn'),
                        lines: [t('stageEditor.deleteEnemyTip')],
                        accent: 'dmg',
                      })}
                    >
                      {t('stageEditor.deleteEnemyBtn')}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* 4. 選択中の敵ユニット詳細エディタ */}
      {selectedEnemy && (
        <div className="stage-card stage-enemy-detail-card">
          <div className="stage-section-head">
            <strong className="stage-section-title">{t('stageEditor.enemyDetailTitle')}</strong>
            <span className="stage-enemy-id-chip">
              {t('stageEditor.enemyIdLabel')}: {selectedEnemy.instance_id}
            </span>
          </div>

          {/* 基本情報（表示名・種別・所属Wave） */}
          <div className="stage-form-grid">
            <label className="stage-field stage-field-span2">
              <span className="stage-field-label">
                {t('stageEditor.enemyNameLabel', { locale: locale.toUpperCase() })}
              </span>
              <input
                type="text"
                className="stage-input"
                value={nameDraft}
                onChange={(e) => {
                  const val = e.target.value;
                  setNameDraft(val);
                  const nextName = updateEnemyLocalizedName(selectedEnemy.name, locale, val);
                  if (nextName !== selectedEnemy.name) {
                    onUpdateEnemy(selectedEnemy.instance_id, { name: nextName });
                  }
                }}
                onBlur={() => {
                  if (nameDraft.trim().length === 0) {
                    setNameDraft(resolvedSelectedEnemyName);
                  }
                }}
              />
            </label>

            <label className="stage-field">
              <span className="stage-field-label">{t('stageEditor.enemyClassLabel')}</span>
              <select
                className="stage-select"
                value={selectedEnemy.classification}
                onChange={(e) =>
                  onUpdateEnemy(selectedEnemy.instance_id, {
                    classification: e.target.value as EnemyInstance['classification'],
                  })
                }
              >
                <option value="normal">{t('stageEditor.class.normal')}</option>
                <option value="elite">{t('stageEditor.class.elite')}</option>
                <option value="boss">{t('stageEditor.class.boss')}</option>
                <option value="summon">{t('stageEditor.class.summon')}</option>
              </select>
            </label>

            <label className="stage-field">
              <span className="stage-field-label">{t('stageEditor.waveLabel')}</span>
              <select
                className="stage-select"
                value={selectedEnemy.wave_id ?? ''}
                onChange={(e) =>
                  onUpdateEnemy(selectedEnemy.instance_id, {
                    wave_id: e.target.value === '' ? null : e.target.value,
                  })
                }
              >
                <option value="">{t('stageEditor.waveNone')}</option>
                {[...(draftStage.waves ?? [])]
                  .sort((a, b) => a.order - b.order)
                  .map((wave) => {
                    const resolved = sim.waveResolution.waveById[wave.id];
                    const waveLabel = resolved
                      ? resolveWaveDisplayName(resolved, locale)
                      : resolveText(wave.name, wave.id);
                    return (
                      <option key={wave.id} value={wave.id}>
                        {waveLabel}
                      </option>
                    );
                  })}
              </select>
            </label>
          </div>

          {/* ステータス（HP / DEF / MDF） */}
          <div className="stage-subsection">
            <div className="stage-subsection-title">{t('stageEditor.statsSectionTitle')}</div>
            <div className="stage-form-grid stage-stats-grid">
              <div className="stage-field stage-field-span2">
                <div className="stage-field-head-row">
                  <span className="stage-field-label">{t('stageEditor.hpLabel')}</span>
                  <label
                    className="stage-checkbox-inline"
                    {...tooltip.bind({
                      title: t('stageEditor.hpUnanalyzedToggle'),
                      lines: [t('stageEditor.hpUnanalyzedTip')],
                      accent: 'cyan',
                    })}
                  >
                    <input
                      type="checkbox"
                      checked={selectedEnemy.stats.hp === null}
                      onChange={(e) =>
                        onUpdateEnemy(selectedEnemy.instance_id, {
                          stats: { hp: e.target.checked ? null : 100000 },
                        })
                      }
                    />
                    <span>{t('stageEditor.hpUnanalyzedToggle')}</span>
                  </label>
                </div>
                <input
                  type="number"
                  min={0}
                  step={1000}
                  disabled={selectedEnemy.stats.hp === null}
                  className="stage-input"
                  placeholder={t('stageEditor.statUnanalyzedPlaceholder')}
                  value={selectedEnemy.stats.hp ?? ''}
                  onChange={(e) => {
                    const raw = e.target.value.trim();
                    onUpdateEnemy(selectedEnemy.instance_id, {
                      stats: { hp: raw === '' ? null : Number(raw) },
                    });
                  }}
                />
              </div>

              <label
                className="stage-field"
                {...tooltip.bind(
                  { title: t('stageEditor.defLabel'), lines: [t('stageEditor.clearStatTip')], accent: 'cyan' },
                  { includeFocus: false }
                )}
              >
                <span className="stage-field-label">{t('stageEditor.defLabel')}</span>
                <input
                  type="number"
                  min={0}
                  step={10}
                  className="stage-input"
                  placeholder={t('stageEditor.statUnanalyzedPlaceholder')}
                  value={selectedEnemy.stats.def ?? ''}
                  onChange={(e) => {
                    const raw = e.target.value.trim();
                    onUpdateEnemy(selectedEnemy.instance_id, {
                      stats: { def: raw === '' ? null : Number(raw) },
                    });
                  }}
                />
              </label>

              <label
                className="stage-field"
                {...tooltip.bind(
                  { title: t('stageEditor.mdfLabel'), lines: [t('stageEditor.clearStatTip')], accent: 'cyan' },
                  { includeFocus: false }
                )}
              >
                <span className="stage-field-label">{t('stageEditor.mdfLabel')}</span>
                <input
                  type="number"
                  min={0}
                  step={10}
                  className="stage-input"
                  placeholder={t('stageEditor.statUnanalyzedPlaceholder')}
                  value={selectedEnemy.stats.mdf ?? ''}
                  onChange={(e) => {
                    const raw = e.target.value.trim();
                    onUpdateEnemy(selectedEnemy.instance_id, {
                      stats: { mdf: raw === '' ? null : Number(raw) },
                    });
                  }}
                />
              </label>
            </div>
          </div>

          {/* 配置座標 ＆ 占有サイズ */}
          <div className="stage-subsection">
            <div className="stage-subsection-title">{t('stageEditor.posFootprintTitle')}</div>
            <div className="stage-pos-row">
              <label className="stage-field stage-field-compact">
                <span className="stage-field-label">{t('stageEditor.posXLabel')}</span>
                <input
                  type="number"
                  min={0}
                  max={Math.max(0, cols - selectedDims.w)}
                  step={1}
                  className="stage-input"
                  value={selectedEnemy.spawn.pos.x}
                  onChange={(e) =>
                    onUpdateEnemy(selectedEnemy.instance_id, {
                      spawn: {
                        pos: { x: Number(e.target.value), y: selectedEnemy.spawn.pos.y },
                      },
                    })
                  }
                />
              </label>
              <label className="stage-field stage-field-compact">
                <span className="stage-field-label">{t('stageEditor.posYLabel')}</span>
                <input
                  type="number"
                  min={0}
                  max={Math.max(0, rows - selectedDims.h)}
                  step={1}
                  className="stage-input"
                  value={selectedEnemy.spawn.pos.y}
                  onChange={(e) =>
                    onUpdateEnemy(selectedEnemy.instance_id, {
                      spawn: {
                        pos: { x: selectedEnemy.spawn.pos.x, y: Number(e.target.value) },
                      },
                    })
                  }
                />
              </label>
              <button
                type="button"
                className={`btn btn-sm stage-pick-btn${isPickingEnemyPos ? ' btn-primary' : ''}`}
                onClick={onTogglePickEnemyPos}
                {...tooltip.bind({
                  title: t('stageEditor.pickPosBtn'),
                  lines: [t('stageEditor.pickPosTip')],
                  accent: 'amber',
                })}
              >
                {isPickingEnemyPos
                  ? t('stageEditor.pickPosActiveBtn')
                  : t('stageEditor.pickPosBtn')}
              </button>
            </div>

            <div className="stage-footprint-row">
              <label className="stage-field stage-field-compact">
                <span className="stage-field-label">{t('stageEditor.widthLabel')}</span>
                <input
                  type="number"
                  min={1}
                  max={cols}
                  step={1}
                  className="stage-input"
                  value={selectedDims.w}
                  onChange={(e) =>
                    onUpdateEnemy(selectedEnemy.instance_id, {
                      footprint: { w: Number(e.target.value), h: selectedDims.h },
                    })
                  }
                />
              </label>
              <label className="stage-field stage-field-compact">
                <span className="stage-field-label">{t('stageEditor.heightLabel')}</span>
                <input
                  type="number"
                  min={1}
                  max={rows}
                  step={1}
                  className="stage-input"
                  value={selectedDims.h}
                  onChange={(e) =>
                    onUpdateEnemy(selectedEnemy.instance_id, {
                      footprint: { w: selectedDims.w, h: Number(e.target.value) },
                    })
                  }
                />
              </label>
              <div className="stage-preset-pills">
                {validFootprintPresets.map((preset) => {
                  const active = selectedDims.w === preset.w && selectedDims.h === preset.h;
                  return (
                    <button
                      key={`${preset.w}x${preset.h}`}
                      type="button"
                      className={`btn btn-xs${active ? ' btn-primary' : ''}`}
                      onClick={() =>
                        onUpdateEnemy(selectedEnemy.instance_id, {
                          footprint: { w: preset.w, h: preset.h },
                        })
                      }
                    >
                      {preset.w}×{preset.h}
                    </button>
                  );
                })}
              </div>
            </div>

            <label
              className="stage-checkbox-row"
              {...tooltip.bind({
                title: t('stageEditor.allowOverlapLabel'),
                lines: [t('stageEditor.allowOverlapTip')],
                accent: 'cyan',
              })}
            >
              <input
                type="checkbox"
                checked={Boolean(selectedEnemy.allow_ally_overlap)}
                onChange={(e) =>
                  onUpdateEnemy(selectedEnemy.instance_id, {
                    allow_ally_overlap: e.target.checked,
                  })
                }
              />
              <span>{t('stageEditor.allowOverlapLabel')}</span>
            </label>
          </div>

          {/* 出現・対象可・消滅タイムライン */}
          <div className="stage-subsection">
            <div className="stage-subsection-title">{t('stageEditor.spawnTimingTitle')}</div>
            {selectedEnemy.wave_id && (
              <div className="stage-wave-note">{t('stageEditor.waveRelativeNote')}</div>
            )}
            <div className="stage-timing-list">
              <div className="stage-timing-row">
                <label className="stage-timing-label" htmlFor="stage-enemy-appear-f">
                  {t('stageEditor.appearFLabel')}
                </label>
                <input
                  id="stage-enemy-appear-f"
                  type="number"
                  min={0}
                  max={timeLimitF}
                  step={1}
                  className="stage-input stage-input-frame"
                  value={selectedEnemy.spawn.appear_f}
                  onChange={(e) =>
                    onUpdateEnemy(selectedEnemy.instance_id, {
                      spawn: { appear_f: Number(e.target.value) },
                    })
                  }
                />
                <span className="stage-frame-readout">
                  {formatFrameRem(selectedEnemy.spawn.appear_f)}
                </span>
              </div>

              <div className="stage-timing-row">
                <label className="stage-timing-label" htmlFor="stage-enemy-targetable-f">
                  {t('stageEditor.targetableFLabel')}
                </label>
                <input
                  id="stage-enemy-targetable-f"
                  type="number"
                  min={0}
                  max={timeLimitF}
                  step={1}
                  className="stage-input stage-input-frame"
                  value={selectedEnemy.spawn.targetable_f}
                  onChange={(e) =>
                    onUpdateEnemy(selectedEnemy.instance_id, {
                      spawn: { targetable_f: Number(e.target.value) },
                    })
                  }
                />
                <span className="stage-frame-readout">
                  {formatFrameRem(selectedEnemy.spawn.targetable_f)}
                </span>
              </div>

              <div className="stage-timing-row">
                <label className="stage-timing-label" htmlFor="stage-enemy-despawn-f">
                  {t('stageEditor.despawnFLabel')}
                </label>
                <input
                  id="stage-enemy-despawn-f"
                  type="number"
                  min={0}
                  max={timeLimitF}
                  step={1}
                  className="stage-input stage-input-frame"
                  placeholder={t('stageEditor.despawnNonePlaceholder')}
                  value={selectedEnemy.spawn.despawn_f ?? ''}
                  onChange={(e) => {
                    const raw = e.target.value.trim();
                    onUpdateEnemy(selectedEnemy.instance_id, {
                      spawn: { despawn_f: raw === '' ? null : Number(raw) },
                    });
                  }}
                />
                <span className="stage-frame-readout">
                  {selectedEnemy.spawn.despawn_f !== undefined
                    ? formatFrameRem(selectedEnemy.spawn.despawn_f)
                    : '—'}
                </span>
              </div>
            </div>
          </div>

          {/* 移動パス（path キーフレーム） */}
          <StageEnemyPathSection
            sim={sim}
            draftStage={draftStage}
            enemy={selectedEnemy}
            isPickingPathPoint={isPickingPathPoint}
            onTogglePickPathPoint={onTogglePickPathPoint}
            onAddPathPoint={onAddEnemyPathPoint}
            onUpdatePathPoint={onUpdateEnemyPathPoint}
            onRemovePathPoint={onRemoveEnemyPathPoint}
            onClearPath={onClearEnemyPath}
          />

          {/* コア仕様 ＆ コア露出スケジュール */}
          <div className="stage-subsection">
            <div className="stage-subsection-title">{t('stageEditor.coreSectionTitle')}</div>

            <label className="stage-checkbox-row">
              <input
                type="checkbox"
                checked={selectedEnemy.core_spec.has_core}
                onChange={(e) => {
                  const hasCore = e.target.checked;
                  onUpdateEnemy(selectedEnemy.instance_id, {
                    core_spec: hasCore
                      ? {
                          has_core: true,
                          initial_state:
                            selectedEnemy.core_spec.initial_state === 'none'
                              ? 'hidden'
                              : selectedEnemy.core_spec.initial_state,
                        }
                      : {
                          has_core: false,
                          initial_state: 'none',
                          initial_cores: 0,
                          expose_events: [],
                        },
                  });
                }}
              />
              <span>{t('stageEditor.hasCoreLabel')}</span>
            </label>

            {selectedEnemy.core_spec.has_core && (
              <>
                <div className="stage-form-grid">
                  <label className="stage-field">
                    <span className="stage-field-label">
                      {t('stageEditor.initialCoreStateLabel')}
                    </span>
                    <select
                      className="stage-select"
                      value={selectedEnemy.core_spec.initial_state}
                      onChange={(e) => {
                        const nextState = e.target.value as EnemyCoreSpec['initial_state'];
                        onUpdateEnemy(selectedEnemy.instance_id, {
                          core_spec: {
                            has_core: true,
                            initial_state: nextState,
                            initial_cores:
                              nextState === 'exposed'
                                ? Math.max(1, selectedEnemy.core_spec.initial_cores)
                                : 0,
                          },
                        });
                      }}
                    >
                      <option value="hidden">{t('stageEditor.coreState.hidden')}</option>
                      <option value="exposed">{t('stageEditor.coreState.exposed')}</option>
                      <option value="broken">{t('stageEditor.coreState.broken')}</option>
                    </select>
                  </label>

                  {selectedEnemy.core_spec.initial_state === 'exposed' && (
                    <label className="stage-field">
                      <span className="stage-field-label">
                        {t('stageEditor.initialCoresLabel')}
                      </span>
                      <input
                        type="number"
                        min={1}
                        max={20}
                        step={1}
                        className="stage-input"
                        value={Math.max(1, selectedEnemy.core_spec.initial_cores)}
                        onChange={(e) =>
                          onUpdateEnemy(selectedEnemy.instance_id, {
                            core_spec: {
                              has_core: true,
                              initial_state: 'exposed',
                              initial_cores: Number(e.target.value),
                            },
                          })
                        }
                      />
                    </label>
                  )}

                  <label className="stage-field">
                    <span className="stage-field-label">
                      {t('stageEditor.breakDurationLabel')}{' '}
                      <span className="stage-muted-inline">
                        {t('stageEditor.breakDurationSec', {
                          sec: (selectedEnemy.core_spec.break_duration_f / Math.max(1, fps)).toFixed(
                            1
                          ),
                        })}
                      </span>
                    </span>
                    <input
                      type="number"
                      min={0}
                      max={timeLimitF}
                      step={15}
                      className="stage-input"
                      value={selectedEnemy.core_spec.break_duration_f}
                      onChange={(e) =>
                        onUpdateEnemy(selectedEnemy.instance_id, {
                          core_spec: {
                            break_duration_f: Number(e.target.value),
                          },
                        })
                      }
                    />
                  </label>
                </div>

                <div className="stage-expose-head">
                  <span className="stage-field-label">
                    {t('stageEditor.exposeEventsTitle', {
                      count: selectedEnemy.core_spec.expose_events.length,
                    })}
                  </span>
                  <button
                    type="button"
                    className="btn btn-xs"
                    onClick={() => onAddExposeEvent(selectedEnemy.instance_id)}
                    {...tooltip.bind({
                      title: t('stageEditor.addExposeBtn'),
                      lines: [t('stageEditor.addExposeTip')],
                      accent: 'amber',
                    })}
                  >
                    {t('stageEditor.addExposeBtn')}
                  </button>
                </div>

                {selectedEnemy.core_spec.expose_events.length === 0 ? (
                  <div className="stage-empty-note">{t('stageEditor.noExposeEvents')}</div>
                ) : (
                  <div className="stage-expose-list">
                    {selectedEnemy.core_spec.expose_events.map((ev, evIdx) => (
                      <div key={evIdx} className="stage-expose-row">
                        <select
                          className="stage-select stage-expose-clock"
                          value={ev.clock}
                          onChange={(e) =>
                            onUpdateExposeEvent(selectedEnemy.instance_id, evIdx, {
                              clock: e.target.value as EnemyExposeEvent['clock'],
                            })
                          }
                        >
                          <option value="stage_f">{t('stageEditor.exposeClock.stage_f')}</option>
                          <option value="enemy_active_f">
                            {t('stageEditor.exposeClock.enemy_active_f')}
                          </option>
                          <option value="hp_pct">{t('stageEditor.exposeClock.hp_pct')}</option>
                        </select>

                        {ev.clock === 'hp_pct' ? (
                          <>
                            <label className="stage-expose-mini">
                              <span>{t('stageEditor.exposePctLabel')}</span>
                              <input
                                type="number"
                                min={0}
                                max={100}
                                step={5}
                                className="stage-input stage-input-mini"
                                value={ev.pct ?? 50}
                                onChange={(e) =>
                                  onUpdateExposeEvent(selectedEnemy.instance_id, evIdx, {
                                    pct: Number(e.target.value),
                                  })
                                }
                              />
                            </label>
                            <label className="stage-expose-mini">
                              <span>{t('stageEditor.exposeFallbackFLabel')}</span>
                              <input
                                type="number"
                                min={0}
                                max={timeLimitF}
                                step={1}
                                className="stage-input stage-input-mini"
                                value={ev.fallback_f ?? 0}
                                onChange={(e) =>
                                  onUpdateExposeEvent(selectedEnemy.instance_id, evIdx, {
                                    fallback_f: Number(e.target.value),
                                  })
                                }
                              />
                            </label>
                          </>
                        ) : (
                          <label className="stage-expose-mini">
                            <span>{t('stageEditor.exposeAtFLabel')}</span>
                            <input
                              type="number"
                              min={0}
                              max={timeLimitF}
                              step={1}
                              className="stage-input stage-input-mini"
                              value={ev.at_f ?? 0}
                              onChange={(e) =>
                                onUpdateExposeEvent(selectedEnemy.instance_id, evIdx, {
                                  at_f: Number(e.target.value),
                                })
                              }
                            />
                            <span className="stage-frame-readout">
                              {formatFrameRem(ev.at_f ?? 0)}
                            </span>
                          </label>
                        )}

                        <label className="stage-expose-mini">
                          <span>{t('stageEditor.exposeCountLabel')}</span>
                          <input
                            type="number"
                            min={1}
                            max={20}
                            step={1}
                            className="stage-input stage-input-tiny"
                            value={ev.count}
                            onChange={(e) =>
                              onUpdateExposeEvent(selectedEnemy.instance_id, evIdx, {
                                count: Number(e.target.value),
                              })
                            }
                          />
                        </label>

                        <button
                          type="button"
                          className="btn btn-xs btn-danger"
                          aria-label={t('stageEditor.removeExposeTip')}
                          onClick={() => onRemoveExposeEvent(selectedEnemy.instance_id, evIdx)}
                          {...tooltip.bind({
                            title: t('stageEditor.removeExposeTip'),
                            accent: 'dmg',
                          })}
                        >
                          {t('stageEditor.removeExposeBtn')}
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
