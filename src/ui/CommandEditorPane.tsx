// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { useEffect, useMemo, useState } from 'react';
import {
  resolveWaveDisplayName,
  type SimulationTimeline,
} from '../engine/index.ts';
import { useLocale } from '../i18n/LocaleContext.tsx';
import type { ChartCommand, ChartFile, GridPos } from '../schema/index.ts';
import {
  updateLocalizedTextField,
  type AddCommandInput,
  type CommandUpdatePatch,
} from './chart_editor.ts';
import { formatShortTime } from './playback.ts';
import { useTooltip } from './TooltipLayer.tsx';
import type { TimeDisplayMode } from './types.ts';
import {
  formatEnemySelectOptionLabel,
  getActorActionOptions,
  resolveActionLabel,
  resolveActorName,
} from './view_helpers.ts';

export interface CommandEditorPaneProps {
  sim: SimulationTimeline;
  draftChart: ChartFile;
  absF: number;
  subF: number;
  maxFrame: number;
  timeDisplayMode: TimeDisplayMode;
  isEditMode: boolean;
  onEnableEditMode: () => void;
  selectedCommandId: string | null;
  onSelectCommand: (commandId: string | null) => void;
  onAddCommand: (input: AddCommandInput) => void;
  onUpdateCommand: (commandId: string, patch: CommandUpdatePatch) => void;
  onDuplicateCommand: (commandId: string) => void;
  onDeleteCommand: (commandId: string) => void;
  onSetEnemyDefeat: (enemyId: string, absF: number | null) => void;
  onSetWaveClear: (waveId: string, absF: number | null) => void;
  onSeek: (absF: number, subF: number) => void;
  isPickingTile: boolean;
  onTogglePickTile: () => void;
  onHoverSource: (unitId: string | null) => void;
  onHoverCommand: (commandId: string | null) => void;
}

export function CommandEditorPane({
  sim,
  draftChart,
  absF,
  subF,
  maxFrame,
  timeDisplayMode,
  isEditMode,
  onEnableEditMode,
  selectedCommandId,
  onSelectCommand,
  onAddCommand,
  onUpdateCommand,
  onDuplicateCommand,
  onDeleteCommand,
  onSetEnemyDefeat,
  onSetWaveClear,
  onSeek,
  isPickingTile,
  onTogglePickTile,
  onHoverSource,
  onHoverCommand,
}: CommandEditorPaneProps) {
  const { locale, t, resolveText } = useLocale();
  const tooltip = useTooltip();
  const { cols, rows } = sim.stage.grid;

  // 編成中コンビクト＋（許可時は）局長をアクター選択肢として構築
  const actorOptions = useMemo(() => {
    const list: Array<{ id: string; label: string }> = sim.roster.entries.map((entry) => ({
      id: entry.convict_id,
      label: resolveActorName(sim.dataset, entry.convict_id, locale),
    }));
    if (sim.stage.chief_enabled) {
      list.push({ id: 'chief', label: resolveActorName(sim.dataset, 'chief', locale) });
    }
    return list;
  }, [sim.roster.entries, sim.stage.chief_enabled, sim.dataset, locale]);

  // 新規コマンド追加バー用のローカル選択状態
  const [newActorId, setNewActorId] = useState<string>(() => actorOptions[0]?.id ?? '');
  const effectiveNewActorId = actorOptions.some((a) => a.id === newActorId)
    ? newActorId
    : (actorOptions[0]?.id ?? '');

  const newActorActionOptions = useMemo(
    () => getActorActionOptions(sim.dataset, effectiveNewActorId, locale),
    [sim.dataset, effectiveNewActorId, locale]
  );

  const [newActionId, setNewActionId] = useState<string>(() => newActorActionOptions[0]?.id ?? '');
  const effectiveNewActionId = newActorActionOptions.some((a) => a.id === newActionId)
    ? newActionId
    : (newActorActionOptions[0]?.id ?? '');

  useEffect(() => {
    if (effectiveNewActorId !== newActorId) {
      setNewActorId(effectiveNewActorId);
    }
  }, [effectiveNewActorId, newActorId]);

  useEffect(() => {
    if (effectiveNewActionId !== newActionId) {
      setNewActionId(effectiveNewActionId);
    }
  }, [effectiveNewActionId, newActionId]);

  // コマンド一覧（時系列順）
  const sortedCommands = useMemo(() => {
    return [...draftChart.commands].sort((a, b) => {
      if (a.input_f !== b.input_f) return a.input_f - b.input_f;
      if (a.sub_f !== b.sub_f) return a.sub_f - b.sub_f;
      return a.id.localeCompare(b.id);
    });
  }, [draftChart.commands]);

  const selectedCommand: ChartCommand | null = useMemo(() => {
    if (sortedCommands.length === 0) return null;
    if (selectedCommandId) {
      const found = sortedCommands.find((c) => c.id === selectedCommandId);
      if (found) return found;
    }
    return sortedCommands[0] ?? null;
  }, [sortedCommands, selectedCommandId]);

  // 選択中コマンドが有効な ID とずれた場合は親へ安全同期
  useEffect(() => {
    if (selectedCommand && selectedCommand.id !== selectedCommandId) {
      onSelectCommand(selectedCommand.id);
    } else if (!selectedCommand && selectedCommandId !== null) {
      onSelectCommand(null);
    }
  }, [selectedCommand, selectedCommandId, onSelectCommand]);

  const selectedActionOptions = useMemo(
    () =>
      selectedCommand
        ? getActorActionOptions(sim.dataset, selectedCommand.actor, locale)
        : [],
    [sim.dataset, selectedCommand, locale]
  );

  const currentFrameTime = formatShortTime(
    absF,
    subF,
    sim.timeLimitF,
    sim.fps,
    timeDisplayMode,
    locale
  );

  const handleQuickAdd = () => {
    if (!effectiveNewActorId || !effectiveNewActionId) {
      return;
    }
    const defaultPos: GridPos | undefined =
      effectiveNewActionId === 'move'
        ? (draftChart.initial_positions[effectiveNewActorId] ?? { x: 0, y: 0 })
        : undefined;
    onAddCommand({
      input_f: absF,
      sub_f: subF,
      actor: effectiveNewActorId,
      action_id: effectiveNewActionId,
      purpose: effectiveNewActionId === 'move' ? 'reposition' : 'action',
      target_pos: defaultPos,
      tier: 'core',
    });
  };

  const clampX = (val: number): number => Math.max(0, Math.min(cols - 1, Math.round(val)));
  const clampY = (val: number): number => Math.max(0, Math.min(rows - 1, Math.round(val)));

  return (
    <div className="editor-pane" aria-label={t('editor.aria')}>
      {!isEditMode && (
        <div className="editor-mode-notice">
          <span>{t('editor.editModeBannerOff')}</span>
          <button type="button" className="btn btn-sm btn-primary" onClick={onEnableEditMode}>
            {t('editor.enableEditBtn')}
          </button>
        </div>
      )}

      {/* 1. 新規コマンド追加バー */}
      <section className="editor-card">
        <div className="editor-card-head">
          <strong>{t('editor.addSectionTitle')}</strong>
          <span className="badge badge-info">
            {t('editor.currentFrameBadge', { absF, time: currentFrameTime })}
          </span>
        </div>
        <div className="editor-add-grid">
          <label className="editor-field">
            <span className="editor-label">{t('editor.actorLabel')}</span>
            <select
              className="ui-select editor-select"
              value={effectiveNewActorId}
              onChange={(e) => {
                const nextActor = e.target.value;
                setNewActorId(nextActor);
                const opts = getActorActionOptions(sim.dataset, nextActor, locale);
                setNewActionId(opts[0]?.id ?? '');
              }}
            >
              {actorOptions.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.label}
                </option>
              ))}
            </select>
          </label>
          <label className="editor-field">
            <span className="editor-label">{t('editor.actionLabel')}</span>
            <select
              className="ui-select editor-select"
              value={effectiveNewActionId}
              onChange={(e) => setNewActionId(e.target.value)}
            >
              {newActorActionOptions.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label} ({opt.id})
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="btn btn-sm btn-primary editor-add-btn"
            disabled={!effectiveNewActorId || !effectiveNewActionId}
            onClick={handleQuickAdd}
            {...tooltip.bind({
              title: t('editor.addCommandTipTitle'),
              lines: [t('editor.addCommandTipLine')],
              accent: 'cyan',
            })}
          >
            {t('editor.addCommandBtn')}
          </button>
        </div>
      </section>

      {/* 2. 選択コマンド詳細エディタ */}
      <section className="editor-card">
        <div className="editor-card-head">
          <strong>{t('editor.selectSectionTitle')}</strong>
          {selectedCommand && (
            <span className="badge badge-muted">{selectedCommand.id}</span>
          )}
        </div>

        {sortedCommands.length === 0 || !selectedCommand ? (
          <div className="pane-subtitle" style={{ padding: '8px 2px' }}>
            {t('editor.emptyCommands')}
          </div>
        ) : (
          <div className="editor-form">
            <label className="editor-field">
              <span className="editor-label">{t('editor.commandSelectLabel')}</span>
              <select
                className="ui-select editor-select"
                aria-label={t('editor.commandSelectAria')}
                value={selectedCommand.id}
                onChange={(e) => onSelectCommand(e.target.value)}
                onMouseEnter={() => {
                  onHoverSource(selectedCommand.actor);
                  onHoverCommand(selectedCommand.id);
                }}
                onMouseLeave={() => {
                  onHoverSource(null);
                  onHoverCommand(null);
                }}
              >
                {sortedCommands.map((cmd) => (
                  <option key={cmd.id} value={cmd.id}>
                    {cmd.input_f}F{cmd.sub_f > 0 ? `.${cmd.sub_f}` : ''} ·{' '}
                    {resolveActorName(sim.dataset, cmd.actor, locale)}「
                    {resolveActionLabel(sim.dataset, cmd.actor, cmd.action_id, locale)}」 ({cmd.id})
                  </option>
                ))}
              </select>
            </label>

            {/* input_f / sub_f */}
            <div className="editor-row-split">
              <div className="editor-field">
                <div className="editor-label-row">
                  <span className="editor-label">{t('editor.inputFLabel')}</span>
                  <span className="pane-subtitle">
                    {formatShortTime(
                      selectedCommand.input_f,
                      selectedCommand.sub_f,
                      sim.timeLimitF,
                      sim.fps,
                      timeDisplayMode,
                      locale
                    )}
                  </span>
                </div>
                <div className="editor-stepper">
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() =>
                      onUpdateCommand(selectedCommand.id, {
                        input_f: selectedCommand.input_f - 5,
                      })
                    }
                  >
                    -5F
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() =>
                      onUpdateCommand(selectedCommand.id, {
                        input_f: selectedCommand.input_f - 1,
                      })
                    }
                  >
                    -1F
                  </button>
                  <input
                    type="number"
                    className="ui-input editor-num-input"
                    min={0}
                    max={maxFrame}
                    step={1}
                    value={selectedCommand.input_f}
                    onChange={(e) => {
                      const val = Number.parseInt(e.target.value, 10);
                      if (Number.isFinite(val)) {
                        onUpdateCommand(selectedCommand.id, { input_f: val });
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() =>
                      onUpdateCommand(selectedCommand.id, {
                        input_f: selectedCommand.input_f + 1,
                      })
                    }
                  >
                    +1F
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() =>
                      onUpdateCommand(selectedCommand.id, {
                        input_f: selectedCommand.input_f + 5,
                      })
                    }
                  >
                    +5F
                  </button>
                </div>
              </div>

              <label className="editor-field editor-subf-field">
                <span className="editor-label">{t('editor.subFLabel')}</span>
                <input
                  type="number"
                  className="ui-input editor-num-input"
                  min={0}
                  step={1}
                  value={selectedCommand.sub_f}
                  onChange={(e) => {
                    const val = Number.parseInt(e.target.value, 10);
                    if (Number.isFinite(val)) {
                      onUpdateCommand(selectedCommand.id, { sub_f: Math.max(0, val) });
                    }
                  }}
                />
              </label>
            </div>

            {/* actor & action_id */}
            <div className="editor-row-2col">
              <label className="editor-field">
                <span className="editor-label">{t('editor.actorLabel')}</span>
                <select
                  className="ui-select editor-select"
                  value={selectedCommand.actor}
                  onChange={(e) => {
                    const nextActor = e.target.value;
                    const nextActions = getActorActionOptions(sim.dataset, nextActor, locale);
                    const keepAction = nextActions.some((a) => a.id === selectedCommand.action_id);
                    const nextActionId = keepAction
                      ? selectedCommand.action_id
                      : (nextActions[0]?.id ?? 'move');
                    onUpdateCommand(selectedCommand.id, {
                      actor: nextActor,
                      action_id: nextActionId,
                    });
                  }}
                >
                  {actorOptions.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="editor-field">
                <span className="editor-label">{t('editor.actionLabel')}</span>
                <select
                  className="ui-select editor-select"
                  value={selectedCommand.action_id}
                  onChange={(e) =>
                    onUpdateCommand(selectedCommand.id, { action_id: e.target.value })
                  }
                >
                  {selectedActionOptions.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label} ({opt.id})
                    </option>
                  ))}
                </select>
              </label>
            </div>

            {/* target_unit */}
            <label className="editor-field">
              <span className="editor-label">{t('editor.targetUnitLabel')}</span>
              <select
                className="ui-select editor-select"
                value={selectedCommand.target_unit ?? ''}
                onChange={(e) =>
                  onUpdateCommand(selectedCommand.id, {
                    target_unit: e.target.value || null,
                  })
                }
              >
                <option value="">{t('editor.unsetOption')}</option>
                {sim.stage.enemies.map((enemy) => (
                  <option key={enemy.instance_id} value={enemy.instance_id}>
                    {formatEnemySelectOptionLabel(sim, enemy, locale)}
                  </option>
                ))}
                {sim.roster.entries.map((entry) => (
                  <option key={`ally-${entry.convict_id}`} value={entry.convict_id}>
                    {resolveActorName(sim.dataset, entry.convict_id, locale)} ({entry.convict_id})
                  </option>
                ))}
              </select>
            </label>

            {/* target_pos + 盤面マス指定 */}
            <div className="editor-field">
              <span className="editor-label">{t('editor.targetPosLabel')}</span>
              <div className="editor-pos-row">
                <label className="editor-inline-num">
                  <span>X</span>
                  <input
                    type="number"
                    className="ui-input editor-coord-input"
                    min={0}
                    max={cols - 1}
                    placeholder="—"
                    value={selectedCommand.target_pos?.x ?? ''}
                    onChange={(e) => {
                      if (e.target.value === '') {
                        onUpdateCommand(selectedCommand.id, { target_pos: null });
                        return;
                      }
                      const x = Number.parseInt(e.target.value, 10);
                      if (Number.isFinite(x)) {
                        onUpdateCommand(selectedCommand.id, {
                          target_pos: {
                            x: clampX(x),
                            y: clampY(selectedCommand.target_pos?.y ?? 0),
                          },
                        });
                      }
                    }}
                  />
                </label>
                <label className="editor-inline-num">
                  <span>Y</span>
                  <input
                    type="number"
                    className="ui-input editor-coord-input"
                    min={0}
                    max={rows - 1}
                    placeholder="—"
                    value={selectedCommand.target_pos?.y ?? ''}
                    onChange={(e) => {
                      if (e.target.value === '') {
                        onUpdateCommand(selectedCommand.id, { target_pos: null });
                        return;
                      }
                      const y = Number.parseInt(e.target.value, 10);
                      if (Number.isFinite(y)) {
                        onUpdateCommand(selectedCommand.id, {
                          target_pos: {
                            x: clampX(selectedCommand.target_pos?.x ?? 0),
                            y: clampY(y),
                          },
                        });
                      }
                    }}
                  />
                </label>
                <button
                  type="button"
                  className={`btn btn-sm${isPickingTile ? ' btn-warn' : ' btn-primary'}`}
                  aria-pressed={isPickingTile}
                  onClick={onTogglePickTile}
                  {...tooltip.bind({
                    title: t('editor.pickBoardTipTitle'),
                    lines: [t('editor.pickBoardTipLine')],
                    accent: isPickingTile ? 'amber' : 'cyan',
                  })}
                >
                  {isPickingTile ? t('editor.pickBoardActiveBtn') : t('editor.pickBoardBtn')}
                </button>
                {selectedCommand.target_pos && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() =>
                      onUpdateCommand(selectedCommand.id, { target_pos: null })
                    }
                  >
                    {t('editor.clearPosBtn')}
                  </button>
                )}
              </div>
            </div>

            {/* purpose & tier */}
            <div className="editor-row-2col">
              <label className="editor-field">
                <span className="editor-label">{t('editor.purposeLabel')}</span>
                <select
                  className="ui-select editor-select"
                  value={selectedCommand.purpose}
                  onChange={(e) =>
                    onUpdateCommand(selectedCommand.id, {
                      purpose: e.target.value as ChartCommand['purpose'],
                    })
                  }
                >
                  <option value="action">{t('editor.purposeAction')}</option>
                  <option value="cancel">{t('editor.purposeCancel')}</option>
                  <option value="reposition">{t('editor.purposeReposition')}</option>
                </select>
              </label>

              <label className="editor-field">
                <span className="editor-label">{t('editor.tierLabel')}</span>
                <select
                  className="ui-select editor-select"
                  value={selectedCommand.tier}
                  onChange={(e) =>
                    onUpdateCommand(selectedCommand.id, {
                      tier: e.target.value as ChartCommand['tier'],
                    })
                  }
                >
                  <option value="core">{t('editor.tierCore')}</option>
                  <option value="optimize">{t('editor.tierOptimize')}</option>
                  <option value="frame_perfect">{t('editor.tierFramePerfect')}</option>
                </select>
              </label>
            </div>

            {/* max_seq & override_hit_f */}
            <div className="editor-row-2col">
              <label className="editor-field">
                <span className="editor-label">{t('editor.maxSeqLabel')}</span>
                <input
                  type="number"
                  className="ui-input"
                  min={1}
                  step={1}
                  placeholder={t('editor.optionalPlaceholder')}
                  value={selectedCommand.max_seq ?? ''}
                  onChange={(e) => {
                    if (e.target.value === '') {
                      onUpdateCommand(selectedCommand.id, { max_seq: null });
                      return;
                    }
                    const val = Number.parseInt(e.target.value, 10);
                    if (Number.isFinite(val) && val >= 1) {
                      onUpdateCommand(selectedCommand.id, { max_seq: val });
                    }
                  }}
                />
              </label>

              <label className="editor-field">
                <span className="editor-label">{t('editor.overrideHitFLabel')}</span>
                <input
                  type="number"
                  className="ui-input"
                  min={0}
                  max={maxFrame}
                  step={1}
                  placeholder={t('editor.optionalPlaceholder')}
                  value={selectedCommand.override_hit_f ?? ''}
                  onChange={(e) => {
                    if (e.target.value === '') {
                      onUpdateCommand(selectedCommand.id, { override_hit_f: null });
                      return;
                    }
                    const val = Number.parseInt(e.target.value, 10);
                    if (Number.isFinite(val) && val >= 0) {
                      onUpdateCommand(selectedCommand.id, { override_hit_f: val });
                    }
                  }}
                />
              </label>
            </div>

            {/* phase & memo */}
            <label className="editor-field">
              <span className="editor-label">{t('editor.phaseLabel')}</span>
              <input
                type="text"
                className="ui-input"
                placeholder={t('editor.optionalPlaceholder')}
                value={resolveText(selectedCommand.phase)}
                onChange={(e) =>
                  onUpdateCommand(selectedCommand.id, {
                    phase:
                      updateLocalizedTextField(selectedCommand.phase, e.target.value, locale) ??
                      null,
                  })
                }
              />
            </label>

            <label className="editor-field">
              <span className="editor-label">{t('editor.memoLabel')}</span>
              <input
                type="text"
                className="ui-input"
                placeholder={t('editor.optionalPlaceholder')}
                value={resolveText(selectedCommand.memo)}
                onChange={(e) =>
                  onUpdateCommand(selectedCommand.id, {
                    memo:
                      updateLocalizedTextField(selectedCommand.memo, e.target.value, locale) ??
                      null,
                  })
                }
              />
            </label>

            {/* コマンド操作ボタン群 */}
            <div className="editor-action-bar">
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => onSeek(selectedCommand.input_f, selectedCommand.sub_f)}
              >
                {t('editor.jumpBtn')}
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => onDuplicateCommand(selectedCommand.id)}
              >
                {t('editor.duplicateBtn')}
              </button>
              <button
                type="button"
                className="btn btn-sm btn-danger"
                onClick={() => onDeleteCommand(selectedCommand.id)}
                {...tooltip.bind({
                  title: t('editor.deleteTipTitle'),
                  lines: [t('editor.deleteTipLine')],
                  accent: 'dmg',
                })}
              >
                {t('editor.deleteBtn')}
              </button>
            </div>
          </div>
        )}
      </section>

      {/* 3. 敵撃破フレーム（enemy_defeats）エディタ */}
      <section className="editor-card">
        <div className="editor-card-head">
          <strong>{t('editor.defeatsSectionTitle')}</strong>
          <span className="badge badge-muted">
            {Object.keys(draftChart.enemy_defeats ?? {}).length} / {sim.stage.enemies.length}
          </span>
        </div>
        <div className="pane-subtitle" style={{ marginBottom: '0.45rem' }}>
          {t('editor.defeatsSectionDesc')}
        </div>
        <div className="editor-defeat-list">
          {sim.stage.enemies.map((enemy) => {
            const resolved = sim.waveResolution.enemyById[enemy.instance_id];
            const waveInfo =
              resolved?.waveId !== undefined
                ? sim.waveResolution.waveById[resolved.waveId]
                : undefined;
            const defeatF = draftChart.enemy_defeats?.[enemy.instance_id];
            const hasDefeat = defeatF !== undefined;

            return (
              <div
                key={enemy.instance_id}
                className="editor-defeat-row"
                onMouseEnter={() => onHoverSource(enemy.instance_id)}
                onMouseLeave={() => onHoverSource(null)}
              >
                <div className="editor-defeat-info">
                  <div className="editor-defeat-name">
                    {waveInfo && !waveInfo.isImplicit && (
                      <span className="badge badge-wave">W{waveInfo.order}</span>
                    )}
                    <strong>{resolveText(enemy.name, enemy.instance_id)}</strong>
                  </div>
                  <span className="pane-subtitle">
                    {resolved?.reachable
                      ? t('editor.enemyAppearMeta', { appearF: resolved.appearF })
                      : t('editor.enemyUnreachedMeta')}
                  </span>
                </div>
                <div className="editor-defeat-controls">
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={!hasDefeat}
                    onClick={() => {
                      if (hasDefeat) {
                        onSetEnemyDefeat(enemy.instance_id, defeatF - 1);
                      }
                    }}
                  >
                    -1F
                  </button>
                  <input
                    type="number"
                    className="ui-input editor-defeat-input"
                    min={0}
                    max={maxFrame}
                    step={1}
                    placeholder="—"
                    value={defeatF ?? ''}
                    onChange={(e) => {
                      if (e.target.value === '') {
                        onSetEnemyDefeat(enemy.instance_id, null);
                        return;
                      }
                      const val = Number.parseInt(e.target.value, 10);
                      if (Number.isFinite(val)) {
                        onSetEnemyDefeat(enemy.instance_id, val);
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={!hasDefeat}
                    onClick={() => {
                      if (hasDefeat) {
                        onSetEnemyDefeat(enemy.instance_id, defeatF + 1);
                      }
                    }}
                  >
                    +1F
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    onClick={() => onSetEnemyDefeat(enemy.instance_id, absF)}
                    {...tooltip.bind({
                      title: t('editor.setCurrentFTip', { absF }),
                      accent: 'cyan',
                    })}
                  >
                    {t('editor.setCurrentFBtn')}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={!hasDefeat}
                    onClick={() => onSetEnemyDefeat(enemy.instance_id, null)}
                  >
                    {t('editor.unsetBtn')}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* 4. マルチ Wave 全滅指定（wave_clears）エディタ */}
      {sim.waveResolution.hasExplicitWaves && (
        <section className="editor-card">
          <div className="editor-card-head">
            <strong>{t('editor.waveClearsSectionTitle')}</strong>
            <span className="badge badge-muted">
              {Object.keys(draftChart.wave_clears ?? {}).length} / {sim.waveResolution.waves.length}
            </span>
          </div>
          <div className="editor-defeat-list">
            {sim.waveResolution.waves.map((wave) => {
              const clearF = draftChart.wave_clears?.[wave.id];
              const hasClear = clearF !== undefined;

              return (
                <div key={wave.id} className="editor-defeat-row">
                  <div className="editor-defeat-info">
                    <div className="editor-defeat-name">
                      <span className="badge badge-wave">W{wave.order}</span>
                      <strong>{resolveWaveDisplayName(wave, locale)}</strong>
                    </div>
                    <span className="pane-subtitle">
                      {wave.startF !== null && wave.theoreticalEarliestClearF !== null
                        ? t('editor.waveClearMeta', {
                            startF: wave.startF,
                            earliestF: wave.theoreticalEarliestClearF,
                          })
                        : t('editor.waveUnreachedMeta')}
                    </span>
                  </div>
                  <div className="editor-defeat-controls">
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={!hasClear}
                      onClick={() => {
                        if (hasClear) {
                          onSetWaveClear(wave.id, clearF - 1);
                        }
                      }}
                    >
                      -1F
                    </button>
                    <input
                      type="number"
                      className="ui-input editor-defeat-input"
                      min={0}
                      max={maxFrame}
                      step={1}
                      placeholder="—"
                      value={clearF ?? ''}
                      onChange={(e) => {
                        if (e.target.value === '') {
                          onSetWaveClear(wave.id, null);
                          return;
                        }
                        const val = Number.parseInt(e.target.value, 10);
                        if (Number.isFinite(val)) {
                          onSetWaveClear(wave.id, val);
                        }
                      }}
                    />
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={!hasClear}
                      onClick={() => {
                        if (hasClear) {
                          onSetWaveClear(wave.id, clearF + 1);
                        }
                      }}
                    >
                      +1F
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      onClick={() => onSetWaveClear(wave.id, absF)}
                      {...tooltip.bind({
                        title: t('editor.setCurrentFTip', { absF }),
                        accent: 'cyan',
                      })}
                    >
                      {t('editor.setCurrentFBtn')}
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={!hasClear}
                      onClick={() => onSetWaveClear(wave.id, null)}
                    >
                      {t('editor.unsetBtn')}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}
