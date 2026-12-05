// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { useEffect, useMemo, useState } from 'react';
import {
  formatRemainingTime,
  resolveWaveDisplayName,
  type SimulationTimeline,
} from '../engine/index.ts';
import { useLocale } from '../i18n/LocaleContext.tsx';
import type { Stage, StageWave } from '../schema/index.ts';
import {
  DEFAULT_WAVE_TIMEOUT_F,
  getStageWaveTriggerMode,
  updateLocalizedOptionalText,
  type StageWaveAddOptions,
  type StageWaveTriggerMode,
  type StageWaveUpdatePatch,
} from './stage_editor.ts';
import { useTooltip } from './TooltipLayer.tsx';

export interface StageWaveEditorSectionProps {
  sim: SimulationTimeline;
  draftStage: Stage;
  onAddWave: (options?: StageWaveAddOptions) => void;
  onUpdateWave: (waveId: string, patch: StageWaveUpdatePatch) => void;
  onMoveWave: (waveId: string, direction: 'up' | 'down') => void;
  onRemoveWave: (waveId: string) => void;
}

interface WaveRowProps {
  wave: StageWave;
  index: number;
  total: number;
  fps: number;
  timeLimitF: number;
  assignedCount: number;
  resolvedStartF: number | null;
  onUpdateWave: (waveId: string, patch: StageWaveUpdatePatch) => void;
  onMoveWave: (waveId: string, direction: 'up' | 'down') => void;
  onRemoveWave: (waveId: string) => void;
}

function StageWaveRow({
  wave,
  index,
  total,
  fps,
  timeLimitF,
  assignedCount,
  resolvedStartF,
  onUpdateWave,
  onMoveWave,
  onRemoveWave,
}: WaveRowProps) {
  const { locale, t, resolveText } = useLocale();
  const tooltip = useTooltip();

  const resolvedName = wave.name
    ? resolveText(wave.name, resolveWaveDisplayName({ order: wave.order, name: wave.name }, locale))
    : '';
  const [nameDraft, setNameDraft] = useState<string>(resolvedName);

  useEffect(() => {
    setNameDraft(resolvedName);
  }, [wave.id, locale, resolvedName]);

  const isFirst = index === 0;
  const isFinal = index === total - 1;
  const triggerMode = getStageWaveTriggerMode(wave);
  const formatSec = (f: number): string =>
    t('stageEditor.waveSecReadout', { sec: (Math.max(0, f) / Math.max(1, fps)).toFixed(1) });

  return (
    <div className="stage-wave-item">
      <div className="stage-wave-item-head">
        <span className="stage-wave-order-badge">W{wave.order}</span>
        <input
          type="text"
          className="stage-input stage-wave-name-input"
          placeholder={t('wave.defaultName', { order: wave.order })}
          value={nameDraft}
          onChange={(e) => {
            const val = e.target.value;
            setNameDraft(val);
            const nextLocalized = updateLocalizedOptionalText(wave.name, locale, val);
            onUpdateWave(wave.id, { name: nextLocalized });
          }}
        />
        <span className="stage-wave-count-chip">
          {t('stageEditor.waveAssignedEnemies', { count: assignedCount })}
        </span>
        <div className="stage-wave-item-actions">
          <button
            type="button"
            className="btn btn-xs"
            disabled={isFirst}
            aria-label={t('stageEditor.waveMoveUpTip')}
            onClick={() => onMoveWave(wave.id, 'up')}
            {...tooltip.bind({ title: t('stageEditor.waveMoveUpTip'), accent: 'cyan' })}
          >
            ↑
          </button>
          <button
            type="button"
            className="btn btn-xs"
            disabled={isFinal}
            aria-label={t('stageEditor.waveMoveDownTip')}
            onClick={() => onMoveWave(wave.id, 'down')}
            {...tooltip.bind({ title: t('stageEditor.waveMoveDownTip'), accent: 'cyan' })}
          >
            ↓
          </button>
          <button
            type="button"
            className="btn btn-xs btn-danger"
            aria-label={t('stageEditor.waveDeleteTip')}
            onClick={() => onRemoveWave(wave.id)}
            {...tooltip.bind({
              title: t('stageEditor.waveDeleteTip'),
              lines: [t('stageEditor.waveDeleteDesc')],
              accent: 'dmg',
            })}
          >
            {t('stageEditor.deleteEnemyBtn')}
          </button>
        </div>
      </div>

      <div className="stage-wave-controls">
        {isFirst && (
          <label className="stage-field stage-field-compact">
            <span className="stage-field-label">
              {t('stageEditor.waveInitialDelayLabel')}{' '}
              <span className="stage-muted-inline">{formatSec(wave.initial_delay_f ?? 0)}</span>
            </span>
            <input
              type="number"
              min={0}
              max={timeLimitF}
              step={15}
              className="stage-input"
              value={wave.initial_delay_f ?? 0}
              onChange={(e) =>
                onUpdateWave(wave.id, { initial_delay_f: Number(e.target.value) })
              }
            />
          </label>
        )}

        {isFinal ? (
          <div className="stage-wave-final-note">
            <span className="badge badge-muted">{t('stageEditor.waveFinalBadge')}</span>
            <span>
              {resolvedStartF !== null
                ? t('stageEditor.waveResolvedStart', {
                    f: resolvedStartF,
                    rem: formatRemainingTime(resolvedStartF, timeLimitF, fps),
                  })
                : t('stageEditor.waveUnreached')}
            </span>
          </div>
        ) : (
          <>
            <label className="stage-field">
              <span className="stage-field-label">{t('stageEditor.waveTriggerModeLabel')}</span>
              <select
                className="stage-select"
                value={triggerMode}
                onChange={(e) => {
                  const nextMode = e.target.value as StageWaveTriggerMode;
                  onUpdateWave(wave.id, {
                    triggerMode: nextMode,
                    ...(nextMode === 'clear_or_timeout'
                      ? { timeout_f: wave.timeout_f ?? DEFAULT_WAVE_TIMEOUT_F }
                      : {}),
                  });
                }}
              >
                <option value="clear_or_timeout">
                  {t('stageEditor.waveTrigger.clear_or_timeout')}
                </option>
                <option value="clear_only">{t('stageEditor.waveTrigger.clear_only')}</option>
              </select>
            </label>

            {triggerMode === 'clear_or_timeout' && (
              <label className="stage-field stage-field-compact">
                <span className="stage-field-label">
                  {t('stageEditor.waveTimeoutLabel')}{' '}
                  <span className="stage-muted-inline">
                    {formatSec(wave.timeout_f ?? DEFAULT_WAVE_TIMEOUT_F)}
                  </span>
                </span>
                <input
                  type="number"
                  min={0}
                  max={timeLimitF}
                  step={15}
                  className="stage-input"
                  value={wave.timeout_f ?? DEFAULT_WAVE_TIMEOUT_F}
                  onChange={(e) =>
                    onUpdateWave(wave.id, { timeout_f: Number(e.target.value) })
                  }
                />
              </label>
            )}

            <label className="stage-field stage-field-compact">
              <span className="stage-field-label">
                {t('stageEditor.waveNextDelayLabel')}{' '}
                <span className="stage-muted-inline">{formatSec(wave.next_wave_delay_f ?? 0)}</span>
              </span>
              <input
                type="number"
                min={0}
                max={timeLimitF}
                step={5}
                className="stage-input"
                value={wave.next_wave_delay_f ?? 0}
                onChange={(e) =>
                  onUpdateWave(wave.id, { next_wave_delay_f: Number(e.target.value) })
                }
              />
            </label>
          </>
        )}
      </div>

      {!isFinal && (
        <div className="stage-wave-status-line">
          <span className="stage-wave-id-code">{wave.id}</span>
          <span>
            {resolvedStartF !== null
              ? t('stageEditor.waveResolvedStart', {
                  f: resolvedStartF,
                  rem: formatRemainingTime(resolvedStartF, timeLimitF, fps),
                })
              : t('stageEditor.waveUnreached')}
          </span>
        </div>
      )}
    </div>
  );
}

export function StageWaveEditorSection({
  sim,
  draftStage,
  onAddWave,
  onUpdateWave,
  onMoveWave,
  onRemoveWave,
}: StageWaveEditorSectionProps) {
  const { t } = useLocale();
  const tooltip = useTooltip();

  const sortedWaves = useMemo(
    () => [...(draftStage.waves ?? [])].sort((a, b) => a.order - b.order),
    [draftStage.waves]
  );

  const enemyCountByWaveId = useMemo(() => {
    const counts = new Map<string, number>();
    for (const enemy of draftStage.enemies) {
      if (enemy.wave_id) {
        counts.set(enemy.wave_id, (counts.get(enemy.wave_id) ?? 0) + 1);
      }
    }
    return counts;
  }, [draftStage.enemies]);

  return (
    <div className="stage-card stage-wave-card">
      <div className="stage-section-head">
        <strong className="stage-section-title">
          {t('stageEditor.waveSectionTitle', { count: sortedWaves.length })}
        </strong>
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => onAddWave()}
          {...tooltip.bind({
            title: t('stageEditor.addWaveBtn'),
            lines: [t('stageEditor.addWaveTip')],
            accent: 'violet',
          })}
        >
          {t('stageEditor.addWaveBtn')}
        </button>
      </div>

      {sortedWaves.length === 0 ? (
        <div className="stage-empty-note">{t('stageEditor.noWaves')}</div>
      ) : (
        <div className="stage-wave-list">
          {sortedWaves.map((wave, idx) => {
            const resolved = sim.waveResolution.waveById[wave.id];
            return (
              <StageWaveRow
                key={wave.id}
                wave={wave}
                index={idx}
                total={sortedWaves.length}
                fps={sim.fps}
                timeLimitF={draftStage.time_limit_f}
                assignedCount={enemyCountByWaveId.get(wave.id) ?? 0}
                resolvedStartF={resolved ? resolved.startF : null}
                onUpdateWave={onUpdateWave}
                onMoveWave={onMoveWave}
                onRemoveWave={onRemoveWave}
              />
            );
          })}
        </div>
      )}
    </div>
  );
}
