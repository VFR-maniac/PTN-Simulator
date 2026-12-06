// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  formatCommandActorLabel,
  resolveWaveDisplayName,
  type SimulationTimeline,
} from '../engine/index.ts';
import type { Locale } from '../i18n/index.ts';
import { useLocale } from '../i18n/LocaleContext.tsx';
import {
  listConvictMovableAllySummons,
  resolveConvictSummonSpec,
  type ChartCommand,
  type ChartFile,
} from '../schema/index.ts';
import {
  inspectActionTargeting,
  updateLocalizedTextField,
  type CommandUpdatePatch,
} from './chart_editor.ts';
import { formatShortTime } from './playback.ts';
import { useTooltip } from './TooltipLayer.tsx';
import type { TimeDisplayMode } from './types.ts';
import {
  formatEnemySelectOptionLabel,
  formatTargetLabel,
  getActorActionOptions,
  resolveActionLabel,
  resolveActorName,
} from './view_helpers.ts';

export interface CommandEditorPaneProps {
  sim: SimulationTimeline;
  draftChart: ChartFile;
  absF: number;
  maxFrame: number;
  timeDisplayMode: TimeDisplayMode;
  isEditMode: boolean;
  onEnableEditMode: () => void;
  selectedCommandId: string | null;
  onSelectCommand: (commandId: string | null) => void;
  activeEditorActorId?: string | null;
  explicitCommandSelectSeq?: number;
  onUpdateCommand: (commandId: string, patch: CommandUpdatePatch) => void;
  onUpdateCommandMemo?: (
    commandId: string,
    nextRawMemo: string | null,
    locale: Locale,
    secondaryCommandId?: string
  ) => void;
  onDuplicateCommand: (commandId: string) => void;
  onDeleteCommand: (commandId: string) => void;
  onSetEnemyDefeat: (enemyId: string, absF: number | null) => void;
  onSetWaveClear: (waveId: string, absF: number | null) => void;
  onSeek: (absF: number, subF: number) => void;
  isPickingTile: boolean;
  onTogglePickTile: () => void;
  activePotestasId: string;
  defaultPotestasId: string;
  onSelectPotestas: (potestasId: string) => void;
  onHoverSource: (unitId: string | null) => void;
  onHoverCommand: (commandId: string | null) => void;
}

// 右ペイン [編集] タブ（スリム化構成）:
// 新規追加は左ペイン 2D 盤面ダイレクト操作（D&D移動・アクションドック・右下局長権能 / Fキー）へ一本化し、
// 本パネルは「1. 選択コマンドのクイック調整」「2. 詳細オプション（折りたたみ・既定閉じ）」「3. 敵撃破＆Wave全滅（折りたたみ）」の 3 階層へ整理する。
export function CommandEditorPane({
  sim,
  draftChart,
  absF,
  maxFrame,
  timeDisplayMode,
  isEditMode,
  onEnableEditMode,
  selectedCommandId,
  onSelectCommand,
  activeEditorActorId = null,
  explicitCommandSelectSeq = 0,
  onUpdateCommand,
  onUpdateCommandMemo,
  onDuplicateCommand,
  onDeleteCommand,
  onSetEnemyDefeat,
  onSetWaveClear,
  onSeek,
  isPickingTile,
  onTogglePickTile,
  activePotestasId,
  defaultPotestasId,
  onSelectPotestas,
  onHoverSource,
  onHoverCommand,
}: CommandEditorPaneProps) {
  const { locale, t, resolveText } = useLocale();
  const tooltip = useTooltip();
  const { cols, rows } = sim.stage.grid;

  const [advancedOpen, setAdvancedOpen] = useState<boolean>(false);
  const [defeatsOpen, setDefeatsOpen] = useState<boolean>(false);
  const [showAllCommandsOverride, setShowAllCommandsOverride] = useState<boolean>(false);
  const [memoDraft, setMemoDraft] = useState<string>('');
  const memoEscapeCancelledRef = useRef<boolean>(false);

  // アクティブキャラが切り替わったら毎回そのキャラ優先の整合表示へリセットする
  useEffect(() => {
    setShowAllCommandsOverride(false);
  }, [activeEditorActorId]);

  // タイムラインやドロップダウンから明示的に別コマンドが選択された場合は全コマンド編集表示へ切替
  useEffect(() => {
    if (explicitCommandSelectSeq > 0) {
      setShowAllCommandsOverride(true);
    }
  }, [explicitCommandSelectSeq]);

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

  // コマンド一覧（時系列順）
  const sortedCommands = useMemo(() => {
    return [...draftChart.commands].sort((a, b) => {
      if (a.input_f !== b.input_f) return a.input_f - b.input_f;
      if (a.sub_f !== b.sub_f) return a.sub_f - b.sub_f;
      return a.id.localeCompare(b.id);
    });
  }, [draftChart.commands]);

  const explicitSelectedCommand: ChartCommand | null = useMemo(() => {
    if (!selectedCommandId) return null;
    return sortedCommands.find((c) => c.id === selectedCommandId) ?? null;
  }, [sortedCommands, selectedCommandId]);

  const activeActorCommands = useMemo(() => {
    if (!activeEditorActorId) return [];
    return sortedCommands.filter((c) => c.actor === activeEditorActorId);
  }, [sortedCommands, activeEditorActorId]);

  // 盤面でコンビクトを操作中なのにコマンドが 0 件、あるいは別キャラのコマンドになっている場合は
  // 無関係な別キャラのフォームを出さず整合的な案内パネル＋全コマンド切替を表示する
  const shouldShowActiveActorNotice =
    activeEditorActorId !== null &&
    !showAllCommandsOverride &&
    (activeActorCommands.length === 0 ||
      !explicitSelectedCommand ||
      explicitSelectedCommand.actor !== activeEditorActorId);

  const selectedCommand: ChartCommand | null = useMemo(() => {
    if (shouldShowActiveActorNotice) return null;
    if (sortedCommands.length === 0) return null;
    if (explicitSelectedCommand) return explicitSelectedCommand;
    return sortedCommands[0] ?? null;
  }, [shouldShowActiveActorNotice, sortedCommands, explicitSelectedCommand]);

  useEffect(() => {
    if (shouldShowActiveActorNotice) {
      return;
    }
    if (selectedCommand && selectedCommand.id !== selectedCommandId) {
      onSelectCommand(selectedCommand.id);
    } else if (!selectedCommand && selectedCommandId !== null) {
      onSelectCommand(null);
    }
  }, [shouldShowActiveActorNotice, selectedCommand, selectedCommandId, onSelectCommand]);

  // 選択コマンド切替・Undo/Redo・言語切替時にメモ下書きを同期する（スペース入力や IME 変換を阻害しないため確定時のみコミット）
  const selectedCommandMemoText = selectedCommand ? resolveText(selectedCommand.memo) : '';
  useEffect(() => {
    memoEscapeCancelledRef.current = false;
    setMemoDraft(selectedCommandMemoText);
  }, [selectedCommand?.id, selectedCommandMemoText, locale]);

  const commitMemoDraft = (command: ChartCommand, rawValue: string | null) => {
    if (onUpdateCommandMemo) {
      onUpdateCommandMemo(command.id, rawValue, locale);
      return;
    }
    onUpdateCommand(command.id, {
      memo:
        rawValue !== null
          ? (updateLocalizedTextField(command.memo, rawValue, locale) ?? null)
          : null,
    });
  };

  const selectedActionOptions = useMemo(
    () =>
      selectedCommand
        ? getActorActionOptions(
            sim.dataset,
            selectedCommand.actor,
            locale,
            sim.roster,
            selectedCommand.action_id
          )
        : [],
    [sim.dataset, sim.roster, selectedCommand, locale]
  );

  const selectedCommandTargeting = useMemo(
    () =>
      selectedCommand
        ? inspectActionTargeting(sim.dataset, selectedCommand.actor, selectedCommand.action_id)
        : null,
    [sim.dataset, selectedCommand]
  );

  const selectedActorMovableSummons = useMemo(() => {
    if (!selectedCommand || selectedCommand.actor === 'chief') return [];
    const convict = sim.dataset.convicts[selectedCommand.actor];
    const movables = listConvictMovableAllySummons(convict);
    if (
      selectedCommand.summon_id &&
      !movables.some((m) => m.summonId === selectedCommand.summon_id)
    ) {
      const existing = resolveConvictSummonSpec(convict, selectedCommand.summon_id);
      if (existing) {
        return [...movables, existing];
      }
    }
    return movables;
  }, [sim.dataset.convicts, selectedCommand]);

  const clampX = (val: number): number => Math.max(0, Math.min(cols - 1, Math.round(val)));
  const clampY = (val: number): number => Math.max(0, Math.min(rows - 1, Math.round(val)));

  const configuredDefeatCount = Object.keys(draftChart.enemy_defeats ?? {}).length;
  const configuredWaveClearCount = Object.keys(draftChart.wave_clears ?? {}).length;
  const potestasList = useMemo(
    () => Object.values(sim.dataset.chiefPotestas),
    [sim.dataset.chiefPotestas]
  );
  const activePotestas = activePotestasId ? sim.dataset.chiefPotestas[activePotestasId] : undefined;
  const activePotestasNotes = resolveText(activePotestas?.notes ?? activePotestas?.description);

  return (
    <div className="editor-pane" aria-label={t('editor.aria')}>
      {!isEditMode ? (
        <div className="editor-mode-notice">
          <span>{t('editor.editModeBannerOff')}</span>
          <button type="button" className="btn btn-sm btn-primary" onClick={onEnableEditMode}>
            {t('editor.enableEditBtn')}
          </button>
        </div>
      ) : (
        <div className="editor-direct-hint">{t('editor.boardDirectHint')}</div>
      )}

      {/* 1 戦闘 1 種類: 装備中の局長権能セレクト（編成既定で初期化・右下丸ボタン＆Fキーへ即時反映） */}
      {sim.stage.chief_enabled && potestasList.length > 0 && (
        <div
          className="editor-potestas-bar"
          {...tooltip.bind(
            {
              title: t('editor.equippedPotestasTipTitle'),
              lines: [
                t('editor.equippedPotestasTipLine'),
                ...(activePotestasNotes ? [activePotestasNotes] : []),
              ],
              badge: 'F',
              accent: 'amber',
            },
            { includeFocus: false }
          )}
        >
          <div className="editor-potestas-meta">
            <span className="editor-potestas-label">★ {t('editor.equippedPotestasLabel')}</span>
            {activePotestasId === defaultPotestasId && (
              <span className="badge badge-muted">{t('editor.equippedPotestasDefaultBadge')}</span>
            )}
          </div>
          <select
            className="ui-select editor-potestas-select"
            aria-label={t('editor.equippedPotestasAria')}
            value={activePotestasId}
            onChange={(e) => onSelectPotestas(e.target.value)}
          >
            {potestasList.map((pot) => (
              <option key={pot.id} value={pot.id}>
                {resolveText(pot.name, pot.id)} ({pot.id})
              </option>
            ))}
          </select>
        </div>
      )}

      {/* セクション 1: 選択コマンドのクイック調整 */}
      <section className="editor-card">
        <div className="editor-card-head">
          <strong>{t('editor.quickSectionTitle')}</strong>
          {selectedCommand && (
            <div className="header-group">
              <span className="badge badge-info">
                {formatCommandActorLabel(
                  sim.dataset,
                  selectedCommand.actor,
                  selectedCommand.summon_id,
                  locale
                )}
                「
                {resolveActionLabel(
                  sim.dataset,
                  selectedCommand.actor,
                  selectedCommand.action_id,
                  locale
                )}
                」
              </span>
              <span className="badge badge-muted">{selectedCommand.id}</span>
            </div>
          )}
        </div>

        {shouldShowActiveActorNotice && activeEditorActorId ? (
          <div className="editor-actor-sync-notice">
            <div className="header-group">
              <span className="badge badge-info">
                {t('editor.activeActorNoticeTitle', {
                  actor: resolveActorName(sim.dataset, activeEditorActorId, locale),
                })}
              </span>
            </div>
            <p className="editor-actor-sync-desc">
              {activeActorCommands.length === 0
                ? t('editor.activeActorEmptyDesc')
                : t('editor.activeActorMismatchDesc')}
            </p>
            {sortedCommands.length > 0 && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  setShowAllCommandsOverride(true);
                  if (!explicitSelectedCommand && sortedCommands[0]) {
                    onSelectCommand(sortedCommands[0].id);
                  }
                }}
              >
                {t('editor.showAllCommandsBtn')}
              </button>
            )}
          </div>
        ) : sortedCommands.length === 0 || !selectedCommand ? (
          <div className="pane-subtitle" style={{ padding: '8px 2px' }}>
            {t('editor.emptyCommandsDirect')}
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
                    {formatCommandActorLabel(sim.dataset, cmd.actor, cmd.summon_id, locale)}「
                    {resolveActionLabel(sim.dataset, cmd.actor, cmd.action_id, locale)}」 ({cmd.id})
                  </option>
                ))}
              </select>
            </label>

            {/* 時刻微調整 (-5F / -1F / 入力 / +1F / +5F ＋ 残り時間 mm:ss.mm) */}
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

            {/* 局長権能『限界突破』の消費局長 EG 指定（1..10、未指定時は既定 3・YAML 省略） */}
            {selectedCommand.actor === 'chief' && selectedCommand.action_id === 'overlimit' && (
              <div
                className="editor-field editor-spend-eg-field"
                {...tooltip.bind(
                  {
                    title: t('editor.potestasSpendEgTipTitle'),
                    lines: [t('editor.potestasSpendEgTipLine')],
                    badge: '1–10 EG',
                    accent: 'violet',
                  },
                  { includeFocus: false }
                )}
              >
                <div className="editor-label-row">
                  <span className="editor-label">{t('editor.potestasSpendEgLabel')}</span>
                  <span className="pane-subtitle">
                    {t('editor.potestasSpendEgPreview', {
                      stacks: selectedCommand.potestas_spend_eg ?? 3,
                      atkPct: (selectedCommand.potestas_spend_eg ?? 3) * 4,
                    })}
                  </span>
                </div>
                <div className="editor-spend-eg-controls">
                  <input
                    type="number"
                    className="ui-input editor-spend-eg-input"
                    aria-label={t('editor.potestasSpendEgAria')}
                    min={1}
                    max={10}
                    step={1}
                    placeholder="3"
                    value={selectedCommand.potestas_spend_eg ?? ''}
                    onChange={(e) => {
                      if (e.target.value === '') {
                        onUpdateCommand(selectedCommand.id, { potestas_spend_eg: null });
                        return;
                      }
                      const val = Number.parseInt(e.target.value, 10);
                      if (Number.isFinite(val)) {
                        const clamped = Math.max(1, Math.min(10, val));
                        onUpdateCommand(selectedCommand.id, { potestas_spend_eg: clamped });
                      }
                    }}
                  />
                  <div className="editor-spend-eg-pills">
                    {([3, 5, 8, 10] as const).map((preset) => {
                      const effective = selectedCommand.potestas_spend_eg ?? 3;
                      const isActive =
                        selectedCommand.potestas_spend_eg !== undefined
                          ? selectedCommand.potestas_spend_eg === preset
                          : preset === 3;
                      return (
                        <button
                          key={preset}
                          type="button"
                          className={`btn btn-sm editor-spend-eg-pill${
                            isActive && effective === preset ? ' btn-primary' : ''
                          }`}
                          onClick={() =>
                            onUpdateCommand(selectedCommand.id, {
                              potestas_spend_eg: preset,
                            })
                          }
                        >
                          {preset}
                        </button>
                      );
                    })}
                    {selectedCommand.potestas_spend_eg !== undefined && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() =>
                          onUpdateCommand(selectedCommand.id, { potestas_spend_eg: null })
                        }
                      >
                        {t('editor.potestasSpendEgDefaultBtn')}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* 対象確認＆盤面マス変更ボタン（即時発動・マス指定不要スキルはマス指定ボタンを抑止） */}
            <div className="editor-field">
              <div className="editor-label-row">
                <span className="editor-label">{t('editor.targetSummaryLabel')}</span>
                <span className="pane-subtitle">
                  {selectedCommand.target_unit || selectedCommand.target_pos
                    ? formatTargetLabel(
                        sim,
                        selectedCommand.target_pos,
                        selectedCommand.target_unit,
                        locale
                      )
                    : selectedCommandTargeting && !selectedCommandTargeting.requiresTile
                      ? t('editor.targetInstantSelf')
                      : t('editor.targetNone')}
                </span>
              </div>
              {(selectedCommandTargeting?.requiresTile !== false ||
                selectedCommand.target_pos !== undefined) && (
                <div className="editor-pos-row">
                  {selectedCommandTargeting?.requiresTile !== false && (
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
                  )}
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
              )}
            </div>

            {/* メモ */}
            <div className="editor-field">
              <span className="editor-label">{t('editor.memoLabel')}</span>
              <div className="editor-memo-row">
                <input
                  type="text"
                  className="ui-input editor-memo-input"
                  aria-label={t('editor.memoLabel')}
                  placeholder={t('editor.memoPlaceholder')}
                  value={memoDraft}
                  onChange={(e) => {
                    memoEscapeCancelledRef.current = false;
                    setMemoDraft(e.target.value);
                  }}
                  onBlur={() => {
                    if (memoEscapeCancelledRef.current) {
                      memoEscapeCancelledRef.current = false;
                      return;
                    }
                    commitMemoDraft(selectedCommand, memoDraft);
                  }}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.nativeEvent.isComposing || e.keyCode === 229) {
                      return;
                    }
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      commitMemoDraft(selectedCommand, memoDraft);
                      e.currentTarget.blur();
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      memoEscapeCancelledRef.current = true;
                      setMemoDraft(selectedCommandMemoText);
                      e.currentTarget.blur();
                    }
                  }}
                />
                {(memoDraft.trim().length > 0 || selectedCommand.memo !== undefined) && (
                  <button
                    type="button"
                    className="btn btn-sm editor-memo-clear-btn"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      memoEscapeCancelledRef.current = false;
                      setMemoDraft('');
                      commitMemoDraft(selectedCommand, null);
                    }}
                    {...tooltip.bind({
                      title: t('editor.memoClearTipTitle'),
                      lines: [t('editor.memoClearTipLine')],
                      accent: 'amber',
                    })}
                  >
                    {t('editor.memoClearBtn')}
                  </button>
                )}
              </div>
            </div>

            {/* クイック操作ボタン群 */}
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

      {/* セクション 2: 詳細オプション（折りたたみ・既定閉じ） */}
      {selectedCommand && (
        <section className="editor-card editor-collapsible-card">
          <button
            type="button"
            className="editor-collapse-toggle"
            aria-expanded={advancedOpen}
            onClick={() => setAdvancedOpen((prev) => !prev)}
          >
            <span className="editor-collapse-title">
              <span>{advancedOpen ? '▾' : '▸'}</span>
              <strong>{t('editor.advancedToggle')}</strong>
            </span>
            <span className="badge badge-muted">
              {selectedCommand.purpose}
              {selectedCommand.sub_f > 0 ? ` · sub:${selectedCommand.sub_f}` : ''}
              {selectedCommand.max_seq !== undefined ? ` · seq≤${selectedCommand.max_seq}` : ''}
              {selectedCommand.potestas_spend_eg !== undefined
                ? ` · EG:${selectedCommand.potestas_spend_eg}`
                : ''}
            </span>
          </button>

          {advancedOpen && (
            <div className="editor-form editor-collapse-body">
              {/* actor & action_id */}
              <div className="editor-row-2col">
                <label className="editor-field">
                  <span className="editor-label">{t('editor.actorLabel')}</span>
                  <select
                    className="ui-select editor-select"
                    value={selectedCommand.actor}
                    onChange={(e) => {
                      const nextActor = e.target.value;
                      const nextActions = getActorActionOptions(
                        sim.dataset,
                        nextActor,
                        locale,
                        sim.roster
                      );
                      const keepAction = nextActions.some(
                        (a) => a.id === selectedCommand.action_id
                      );
                      const nextActionId = keepAction
                        ? selectedCommand.action_id
                        : (nextActions[0]?.id ?? 'move');
                      onUpdateCommand(selectedCommand.id, {
                        actor: nextActor,
                        action_id: nextActionId,
                        summon_id: null,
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
                    onChange={(e) => {
                      const nextActionId = e.target.value;
                      const nextTargeting = inspectActionTargeting(
                        sim.dataset,
                        selectedCommand.actor,
                        nextActionId
                      );
                      onUpdateCommand(selectedCommand.id, {
                        action_id: nextActionId,
                        ...(nextActionId !== 'move' ? { summon_id: null } : {}),
                        ...(!nextTargeting.requiresTile
                          ? { target_pos: null, target_unit: null }
                          : {}),
                      });
                    }}
                  >
                    {selectedActionOptions.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {opt.label} ({opt.id})
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              {/* 移動対象（本体 vs 移動可能な味方召喚物） */}
              {selectedCommand.action_id === 'move' &&
                selectedActorMovableSummons.length > 0 && (
                  <label className="editor-field">
                    <span className="editor-label">{t('editor.moveTargetEntityLabel')}</span>
                    <select
                      className="ui-select editor-select"
                      value={selectedCommand.summon_id ?? ''}
                      onChange={(e) =>
                        onUpdateCommand(selectedCommand.id, {
                          summon_id: e.target.value || null,
                        })
                      }
                    >
                      <option value="">
                        {t('editor.moveTargetSelfOption', {
                          actor: resolveActorName(sim.dataset, selectedCommand.actor, locale),
                        })}
                      </option>
                      {selectedActorMovableSummons.map((s) => (
                        <option key={s.summonId} value={s.summonId}>
                          {t('editor.moveTargetSummonOption', {
                            summon: resolveText(s.label, s.summonId),
                            id: s.summonId,
                          })}
                        </option>
                      ))}
                    </select>
                  </label>
                )}

              {/* target_unit & manual X/Y */}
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

              <div className="editor-row-split">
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

              {/* phase */}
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
            </div>
          )}
        </section>
      )}

      {/* セクション 3: 敵撃破 ＆ Wave 全滅設定（折りたたみ） */}
      <section className="editor-card editor-collapsible-card">
        <button
          type="button"
          className="editor-collapse-toggle"
          aria-expanded={defeatsOpen}
          onClick={() => setDefeatsOpen((prev) => !prev)}
        >
          <span className="editor-collapse-title">
            <span>{defeatsOpen ? '▾' : '▸'}</span>
            <strong>{t('editor.defeatsToggle')}</strong>
          </span>
          <span className="badge badge-muted">
            {configuredDefeatCount}/{sim.stage.enemies.length}
            {sim.waveResolution.hasExplicitWaves
              ? ` · W ${configuredWaveClearCount}/${sim.waveResolution.waves.length}`
              : ''}
          </span>
        </button>

        {defeatsOpen && (
          <div className="editor-collapse-body">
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

            {sim.waveResolution.hasExplicitWaves && (
              <div className="editor-wave-subblock">
                <div className="editor-card-head" style={{ marginTop: '0.6rem' }}>
                  <strong>{t('editor.waveClearsSectionTitle')}</strong>
                  <span className="badge badge-muted">
                    {configuredWaveClearCount} / {sim.waveResolution.waves.length}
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
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
