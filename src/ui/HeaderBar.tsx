// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { useRef } from 'react';
import type { ChartVerificationAnalysis } from '../engine/index.ts';
import { useLocale } from '../i18n/LocaleContext.tsx';
import type { ChartFile, CritEvalMode } from '../schema/index.ts';
import {
  formatClockDisplay,
  getTimeDisplayModeLabel,
  PLAYBACK_SPEEDS,
} from './playback.ts';
import { useTooltip } from './TooltipLayer.tsx';
import {
  formatHeaderVerificationBadgeText,
  type VerificationModalOpenOptions,
} from './verification_ui.ts';
import type {
  DamageDisplayMode,
  PaneLayoutOrder,
  PlaybackSpeed,
  ResolutionMode,
  SkillPaletteMode,
  TimeDisplayMode,
  UiScale,
} from './types.ts';
import { APP_VERSION } from './version.ts';
import { formatUiScalePercent } from './view_helpers.ts';
import type { ViewportLayoutMode } from './viewport_layout.ts';

export interface HeaderBarProps {
  charts: readonly ChartFile[];
  selectedChartId: string;
  onSelectChart: (chartId: string) => void;
  absF: number;
  subF: number;
  timeLimitF: number;
  fps: number;
  timeDisplayMode: TimeDisplayMode;
  onCycleTimeDisplayMode: () => void;
  uiScale: UiScale;
  onCycleUiScale: () => void;
  paneLayoutOrder: PaneLayoutOrder;
  onTogglePaneLayout: () => void;
  damageDisplayMode: DamageDisplayMode;
  onToggleDamageDisplayMode: () => void;
  critMode?: CritEvalMode;
  onChangeCritMode?: (mode: CritEvalMode) => void;
  isPlaying: boolean;
  onTogglePlay: () => void;
  playbackSpeed: PlaybackSpeed;
  onSelectSpeed: (speed: PlaybackSpeed) => void;
  onStepBackward: () => void;
  onStepForward: () => void;
  onJumpBackward1s: () => void;
  onJumpForward1s: () => void;
  onSnapPrevEvent: () => void;
  onSnapNextEvent: () => void;
  onSnapPrevDamage: () => void;
  onSnapNextDamage: () => void;
  damageFrameCount: number;
  onResetStart: () => void;
  showAllMoves: boolean;
  onToggleShowAllMoves: () => void;
  resolutionMode: ResolutionMode;
  onSelectResolutionMode: (mode: ResolutionMode) => void;
  onUploadFiles: (files: FileList | File[]) => void;
  hasLocalOverrides: boolean;
  uploadedLabels: readonly string[];
  onResetBundledData: () => void;
  onOpenShortcutHelp: () => void;
  // GUI 編集モード・履歴・YAML エクスポート・スキルパレット切替
  isEditMode: boolean;
  onToggleEditMode: () => void;
  skillPaletteMode: SkillPaletteMode;
  onToggleSkillPaletteMode: () => void;
  isDirty: boolean;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onResetEdits: () => void;
  onCopyYaml: () => void;
  yamlCopied: boolean;
  onDownloadYaml: () => void;
  // データ信頼度バッジ ＆ 情報募集中モーダル
  chartVerification?: ChartVerificationAnalysis | null;
  onOpenVerificationModal?: (options?: VerificationModalOpenOptions) => void;
  // モバイル 1 行ヘッダ対応
  viewportMode?: ViewportLayoutMode;
  onOpenMobileMenu?: () => void;
  isLandscapeFullscreen?: boolean;
  onToggleLandscapeFullscreen?: () => void;
}

export function HeaderBar({
  charts,
  selectedChartId,
  onSelectChart,
  absF,
  subF,
  timeLimitF,
  fps,
  timeDisplayMode,
  onCycleTimeDisplayMode,
  uiScale,
  onCycleUiScale,
  paneLayoutOrder,
  onTogglePaneLayout,
  damageDisplayMode,
  onToggleDamageDisplayMode,
  critMode = 'expected',
  onChangeCritMode,
  isPlaying,
  onTogglePlay,
  playbackSpeed,
  onSelectSpeed,
  onStepBackward,
  onStepForward,
  onJumpBackward1s,
  onJumpForward1s,
  onSnapPrevEvent,
  onSnapNextEvent,
  onSnapPrevDamage,
  onSnapNextDamage,
  damageFrameCount,
  onResetStart,
  showAllMoves,
  onToggleShowAllMoves,
  resolutionMode,
  onSelectResolutionMode,
  onUploadFiles,
  hasLocalOverrides,
  uploadedLabels,
  onResetBundledData,
  onOpenShortcutHelp,
  isEditMode,
  onToggleEditMode,
  skillPaletteMode,
  onToggleSkillPaletteMode,
  isDirty,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  onResetEdits,
  onCopyYaml,
  yamlCopied,
  onDownloadYaml,
  chartVerification = null,
  onOpenVerificationModal,
  viewportMode = 'desktop',
  onOpenMobileMenu,
  isLandscapeFullscreen = false,
  onToggleLandscapeFullscreen,
}: HeaderBarProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const tooltip = useTooltip();
  const { locale, toggleLocale, t, resolveText } = useLocale();
  const clock = formatClockDisplay(absF, subF, timeLimitF, fps, timeDisplayMode, locale);
  const scalePercent = formatUiScalePercent(uiScale);

  // モバイル縦・横画面時は極薄 1 行ヘッダ（38〜42px）へ圧縮し、詳細設定は ☰ メニュードロワーへ集約
  if (viewportMode !== 'desktop') {
    const hasActivePending = (chartVerification?.activeTotalCount ?? 0) > 0;
    const hasActiveAssumed = (chartVerification?.activeAssumedCount ?? 0) > 0;
    const verifStateClass = hasActiveAssumed
      ? 'is-assumed'
      : hasActivePending
        ? 'is-estimated'
        : 'is-verified';

    const selectedChartObj = charts.find((chart) => chart.id === selectedChartId);
    const selectedChartLabel = selectedChartObj
      ? resolveText(selectedChartObj.name, selectedChartObj.id)
      : selectedChartId;

    return (
      <header className="header-bar is-mobile-header">
        <div className="mobile-header-row">
          <select
            className="ui-select mobile-chart-select"
            aria-label={t('header.chartSelectAria')}
            title={selectedChartLabel}
            value={selectedChartId}
            onChange={(e) => onSelectChart(e.target.value)}
          >
            {charts.map((chart) => (
              <option key={chart.id} value={chart.id}>
                {resolveText(chart.name, chart.id)}
              </option>
            ))}
          </select>

          <button
            type="button"
            className={`mobile-clock-pill${clock.isTimeStop ? ' is-timestop' : ''}`}
            aria-label={t('header.timeModeAria')}
            onClick={onCycleTimeDisplayMode}
          >
            {clock.primary}
          </button>

          {chartVerification && onOpenVerificationModal && (
            <button
              type="button"
              className={`btn btn-sm mobile-verif-pill ${verifStateClass}`}
              onClick={() => onOpenVerificationModal()}
            >
              {hasActivePending ? `⚠${chartVerification.activeTotalCount}` : '✓'}
            </button>
          )}

          {onToggleLandscapeFullscreen && (
            <button
              type="button"
              className={`btn btn-sm mobile-landscape-toggle-btn${isLandscapeFullscreen ? ' is-active' : ''}`}
              aria-label={
                isLandscapeFullscreen
                  ? t('mobile.landscapeExitAria')
                  : t('mobile.landscapeEnterAria')
              }
              aria-pressed={isLandscapeFullscreen}
              onClick={onToggleLandscapeFullscreen}
              {...tooltip.bind({
                title: isLandscapeFullscreen
                  ? t('mobile.landscapeExitBtn')
                  : t('mobile.landscapeEnterBtn'),
                lines: [t('mobile.landscapeTipLine')],
                accent: 'cyan',
              })}
            >
              {isLandscapeFullscreen ? '↺' : '↻'}
            </button>
          )}

          <button
            type="button"
            className="btn btn-sm mobile-menu-trigger-btn"
            aria-label={t('mobile.menuOpenAria')}
            onClick={onOpenMobileMenu}
          >
            ☰
          </button>
        </div>
      </header>
    );
  }

  return (
    <header className="header-bar">
      {/* 上段: ブランド / チャート切替 / メイン時計 / ローカルYAML読込・言語・文字倍率 */}
      <div className="header-row">
        <div className="header-group">
          <div
            className="brand-title"
            {...tooltip.bind(
              {
                title: t('header.brandTipTitle', { version: APP_VERSION }),
                lines: [t('header.brandTipLine1'), t('header.brandTipLine2')],
                accent: 'cyan',
              },
              { includeFocus: false }
            )}
          >
            <span>ptn_simulator</span>
            <span className="brand-version">v{APP_VERSION}</span>
          </div>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
            <span className="pane-subtitle">{t('header.chart')}</span>
            <select
              className="ui-select"
              aria-label={t('header.chartSelectAria')}
              value={selectedChartId}
              onChange={(e) => onSelectChart(e.target.value)}
            >
              {charts.map((chart) => (
                <option key={chart.id} value={chart.id}>
                  {resolveText(chart.name, chart.id)} ({chart.id})
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className={`btn btn-sm btn-edit-mode${isEditMode ? ' is-active' : ''}`}
            aria-pressed={isEditMode}
            onClick={onToggleEditMode}
            {...tooltip.bind({
              title: t('header.editModeTipTitle'),
              lines: [t('header.editModeTipLine1'), t('header.editModeTipLine2')],
              accent: isEditMode ? 'amber' : 'cyan',
            })}
          >
            <span>✎ {t('header.editModeBtn')}</span>
            <span
              className={`edit-mode-dot${isEditMode ? ' is-on' : ''}`}
              aria-hidden="true"
            />
          </button>
        </div>

        {/* メイン時計（残り時間大表示 + sub_f 時停強調） */}
        <div className="header-group">
          <div
            className={`clock-box${clock.isTimeStop ? ' timestop' : ''}`}
            {...tooltip.bind(
              {
                title: t('header.clockTipTitle'),
                lines: [t('header.clockTipLine1'), t('header.clockTipLine2')],
                accent: clock.isTimeStop ? 'amber' : 'cyan',
              },
              { includeFocus: false }
            )}
          >
            <span className="clock-primary">{clock.primary}</span>
            {clock.isTimeStop && (
              <span className="clock-timestop-tag">{t('header.timeStopTag', { subF })}</span>
            )}
            {resolutionMode !== 1 && <span className="clock-secondary">{clock.secondary}</span>}
          </div>
          <button
            type="button"
            className="btn btn-sm"
            onClick={onCycleTimeDisplayMode}
            aria-label={t('header.timeModeAria')}
            {...tooltip.bind({
              title: t('header.timeModeTipTitle'),
              lines: [t('header.timeModeTipLine1'), t('header.timeModeTipLine2')],
              accent: 'cyan',
            })}
          >
            {t('header.timeModeBtn', { mode: getTimeDisplayModeLabel(timeDisplayMode, locale) })}
          </button>
        </div>

        {/* ローカルYAML読込 & 言語切替 & 文字倍率 & ヘルプ */}
        <div className="header-group">
          {chartVerification && onOpenVerificationModal && (
            <button
              type="button"
              className={`btn btn-sm btn-verification ${
                chartVerification.activeTotalCount > 0 ? 'is-pending' : 'is-verified'
              }`}
              aria-label={t('verification.headerBadgeAria')}
              onClick={() => onOpenVerificationModal()}
              {...tooltip.bind({
                title: t('verification.headerBadgeTipTitle'),
                lines: [
                  chartVerification.activeTotalCount > 0
                    ? t('verification.headerBadgeTipPending', {
                        assumed: chartVerification.activeAssumedCount,
                        estimated: chartVerification.activeEstimatedCount,
                      })
                    : t('verification.headerBadgeTipVerified', {
                        global: chartVerification.globalTotalCount,
                      }),
                  t('verification.headerBadgeTipHits', {
                    affected: chartVerification.affectedHitCount,
                    total: chartVerification.totalHitCount,
                    global: chartVerification.globalTotalCount,
                  }),
                ],
                accent: chartVerification.activeTotalCount > 0 ? 'amber' : 'emerald',
              })}
            >
              {formatHeaderVerificationBadgeText(chartVerification.activeTotalCount, locale)}
            </button>
          )}
          <input
            ref={fileInputRef}
            type="file"
            accept=".yaml,.yml"
            multiple
            style={{ display: 'none' }}
            onChange={(e) => {
              if (e.target.files && e.target.files.length > 0) {
                onUploadFiles(e.target.files);
                e.target.value = '';
              }
            }}
          />
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => fileInputRef.current?.click()}
            {...tooltip.bind({
              title: t('header.uploadTipTitle'),
              lines: [t('header.uploadTipLine1'), t('header.uploadTipLine2')],
              accent: 'cyan',
            })}
          >
            {t('header.uploadBtn')}
          </button>
          {hasLocalOverrides && (
            <button
              type="button"
              className="btn btn-sm btn-warn"
              onClick={onResetBundledData}
              {...tooltip.bind({
                title: t('header.resetBundledTipTitle'),
                lines: [
                  t('header.resetBundledTipLine', {
                    count: uploadedLabels.length,
                    files: uploadedLabels.join(', '),
                  }),
                ],
                accent: 'amber',
              })}
            >
              {t('header.resetBundledBtn', { count: uploadedLabels.length })}
            </button>
          )}
          <button
            type="button"
            className={`btn btn-sm${paneLayoutOrder === 'board-left' ? ' btn-active' : ''}`}
            onClick={onTogglePaneLayout}
            aria-label={t('header.swapPanesAria')}
            aria-pressed={paneLayoutOrder === 'board-left'}
            {...tooltip.bind({
              title: t('header.swapPanesTipTitle'),
              lines: [
                paneLayoutOrder === 'inspector-left'
                  ? t('header.swapPanesTipCurrentInspectorLeft')
                  : t('header.swapPanesTipCurrentBoardLeft'),
                t('header.swapPanesTipHint'),
              ],
              accent: 'cyan',
            })}
          >
            {t('header.swapPanesBtn')}
          </button>
          <button
            type="button"
            className={`btn btn-sm${locale !== 'ja' ? ' btn-active' : ''}`}
            onClick={toggleLocale}
            aria-label={t('header.langAria')}
            {...tooltip.bind({
              title: t('header.langTipTitle'),
              lines: [t('header.langTipLine1'), t('header.langTipLine2')],
              accent: 'cyan',
            })}
          >
            {t('header.langBtn')}
          </button>
          <button
            type="button"
            className={`btn btn-sm${uiScale > 1 ? ' btn-active' : ''}`}
            onClick={onCycleUiScale}
            aria-label={t('header.uiScaleAria', { percent: scalePercent })}
            {...tooltip.bind({
              title: t('header.uiScaleTipTitle', { percent: scalePercent }),
              lines: [t('header.uiScaleTipLine1'), t('header.uiScaleTipLine2')],
              accent: 'cyan',
            })}
          >
            {t('header.uiScaleBtn', { percent: scalePercent })}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={onOpenShortcutHelp}
            {...tooltip.bind({
              title: t('header.shortcutTipTitle'),
              lines: [t('header.shortcutTipLine')],
              accent: 'cyan',
            })}
          >
            {t('header.shortcutBtn')}
          </button>
        </div>
      </div>

      {/* 下段: 再生トランスポート / 再生速度 / 移動ログフィルタ / 解像度切替 */}
      <div className="header-row">
        <div className="header-group">
          <button
            type="button"
            className="btn btn-sm"
            onClick={onResetStart}
            aria-label={t('header.resetStartAria')}
            {...tooltip.bind({
              title: t('header.resetStartTipTitle'),
              lines: [t('header.resetStartTipLine')],
            })}
          >
            |&lt; 0F
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={onSnapPrevEvent}
            aria-label={t('header.prevEvAria')}
            {...tooltip.bind({
              title: t('header.prevEvTipTitle'),
              lines: [t('header.prevEvTipLine')],
            })}
          >
            {t('header.prevEvBtn')}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={onJumpBackward1s}
            aria-label={t('header.jumpBackAria')}
            {...tooltip.bind({
              title: t('header.jumpBackTipTitle'),
              lines: [t('header.jumpBackTipLine')],
            })}
          >
            -1s
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={onStepBackward}
            aria-label={t('header.stepBackAria')}
            {...tooltip.bind({
              title: t('header.stepBackTipTitle'),
              lines: [t('header.stepBackTipLine1'), t('header.stepBackTipLine2')],
            })}
          >
            -1F
          </button>
          <button
            type="button"
            className={`btn btn-sm ${isPlaying ? 'btn-warn' : 'btn-primary'}`}
            onClick={onTogglePlay}
            aria-label={isPlaying ? t('header.pauseAria') : t('header.playAria')}
            style={{ minWidth: '6.2rem' }}
            {...tooltip.bind({
              title: isPlaying ? t('header.pauseTipTitle') : t('header.playTipTitle'),
              lines: [t('header.playTipLine')],
              accent: isPlaying ? 'amber' : 'cyan',
            })}
          >
            {isPlaying ? t('header.pauseBtn') : t('header.playBtn')}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={onStepForward}
            aria-label={t('header.stepFwdAria')}
            {...tooltip.bind({
              title: t('header.stepFwdTipTitle'),
              lines: [t('header.stepFwdTipLine1'), t('header.stepFwdTipLine2')],
            })}
          >
            +1F
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={onJumpForward1s}
            aria-label={t('header.jumpFwdAria')}
            {...tooltip.bind({
              title: t('header.jumpFwdTipTitle'),
              lines: [t('header.jumpFwdTipLine')],
            })}
          >
            +1s
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={onSnapNextEvent}
            aria-label={t('header.nextEvAria')}
            {...tooltip.bind({
              title: t('header.nextEvTipTitle'),
              lines: [t('header.nextEvTipLine')],
            })}
          >
            {t('header.nextEvBtn')}
          </button>
          <button
            type="button"
            className="btn btn-sm btn-dmg"
            disabled={damageFrameCount === 0}
            onClick={onSnapPrevDamage}
            aria-label={t('header.prevDmgAria')}
            {...tooltip.bind({
              title: t('header.prevDmgTipTitle'),
              lines: [t('header.prevDmgTipLine')],
              accent: 'dmg',
            })}
          >
            {t('header.prevDmgBtn')}
          </button>
          <button
            type="button"
            className="btn btn-sm btn-dmg"
            disabled={damageFrameCount === 0}
            onClick={onSnapNextDamage}
            aria-label={t('header.nextDmgAria')}
            {...tooltip.bind({
              title: t('header.nextDmgTipTitle'),
              lines: [t('header.nextDmgTipLine')],
              accent: 'dmg',
            })}
          >
            {t('header.nextDmgBtn')}
          </button>

          <div className="segmented" role="group" aria-label={t('header.speedGroupAria')}>
            {PLAYBACK_SPEEDS.map((spd) => {
              const spdText = spd.toFixed(2).replace(/\.00$/, '.0');
              return (
                <button
                  key={spd}
                  type="button"
                  className={`segmented-btn${playbackSpeed === spd ? ' active' : ''}`}
                  onClick={() => onSelectSpeed(spd)}
                  {...tooltip.bind({
                    title: t('header.speedTipTitle', { speed: spdText }),
                    lines: [t('header.speedTipLine')],
                  })}
                >
                  {spdText}x
                </button>
              );
            })}
          </div>
        </div>

        <div className="header-group">
          <button
            type="button"
            className={`btn btn-sm${damageDisplayMode === 'estimated_damage' ? ' btn-active' : ''}`}
            aria-pressed={damageDisplayMode === 'estimated_damage'}
            aria-label={t('header.dmgDisplayAria')}
            onClick={onToggleDamageDisplayMode}
            {...tooltip.bind({
              title: t('header.dmgDisplayTipTitle'),
              lines: [t('header.dmgDisplayTipLine1'), t('header.dmgDisplayTipLine2')],
              accent: damageDisplayMode === 'estimated_damage' ? 'emerald' : 'cyan',
            })}
          >
            {t('header.dmgDisplayBtn', {
              mode:
                damageDisplayMode === 'estimated_damage'
                  ? t('header.dmgDisplayEst')
                  : t('header.dmgDisplayMult'),
            })}
          </button>

          <button
            type="button"
            className={`btn btn-sm${showAllMoves ? ' btn-active' : ''}`}
            onClick={onToggleShowAllMoves}
            {...tooltip.bind({
              title: t('header.moveFilterTipTitle'),
              lines: [
                t('header.moveFilterTipLine1'),
                t('header.moveFilterTipLine2'),
                t('header.moveFilterTipLine3'),
              ],
              accent: 'violet',
            })}
          >
            {t('header.moveFilterBtn', {
              mode: showAllMoves ? t('header.moveFilterAll') : t('header.moveFilterCancelOnly'),
            })}
          </button>

          <div className="segmented" role="group" aria-label={t('header.resGroupAria')}>
            <button
              type="button"
              className={`segmented-btn${resolutionMode === 1 ? ' active' : ''}`}
              onClick={() => onSelectResolutionMode(1)}
              {...tooltip.bind({
                title: t('header.res1Label'),
                lines: [t('header.res1TipLine1'), t('header.res1TipLine2')],
                accent: 'cyan',
              })}
            >
              {t('header.res1Label')}
            </button>
            <button
              type="button"
              className={`segmented-btn${resolutionMode === 2 ? ' active' : ''}`}
              onClick={() => onSelectResolutionMode(2)}
              {...tooltip.bind({
                title: t('header.res2Label'),
                lines: [t('header.res2TipLine1'), t('header.res2TipLine2')],
                accent: 'emerald',
              })}
            >
              {t('header.res2Label')}
            </button>
            <button
              type="button"
              className={`segmented-btn${resolutionMode === 3 ? ' active' : ''}`}
              onClick={() => onSelectResolutionMode(3)}
              {...tooltip.bind({
                title: t('header.res3Label'),
                lines: [t('header.res3TipLine1'), t('header.res3TipLine2')],
                accent: 'cyan',
              })}
            >
              {t('header.res3Label')}
            </button>
          </div>
        </div>
      </div>

      {/* 編集・YAML 固定高サブツールバー（常時レンダリングで編集モード ON/OFF 時の 0px レイアウト不変を保証） */}
      <div
        className={`header-row header-edit-row${
          isEditMode ? ' is-edit-active' : isDirty ? ' is-dirty-view' : ' is-view-mode'
        }`}
      >
        <div className="header-group">
          <span
            className={`badge header-mode-pill${isEditMode ? ' is-edit' : ' is-view'}`}
            {...tooltip.bind(
              {
                title: isEditMode ? t('header.modeBadgeEdit') : t('header.modeBadgeView'),
                lines: [
                  isEditMode ? t('header.modeBadgeTipEdit') : t('header.modeBadgeTipView'),
                ],
                accent: isEditMode ? 'amber' : 'cyan',
              },
              { includeFocus: false }
            )}
          >
            {isEditMode ? t('header.modeBadgeEdit') : t('header.modeBadgeView')}
          </span>
          <button
            type="button"
            className="btn btn-sm"
            disabled={!canUndo}
            onClick={onUndo}
            {...tooltip.bind({
              title: t('header.undoTipTitle'),
              lines: [t('header.undoTipLine')],
              accent: 'cyan',
            })}
          >
            {t('header.undoBtn')}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            disabled={!canRedo}
            onClick={onRedo}
            {...tooltip.bind({
              title: t('header.redoTipTitle'),
              lines: [t('header.redoTipLine')],
              accent: 'cyan',
            })}
          >
            {t('header.redoBtn')}
          </button>
          <button
            type="button"
            className="btn btn-sm btn-warn"
            disabled={!isDirty}
            onClick={onResetEdits}
            {...tooltip.bind({
              title: t('header.resetEditsTipTitle'),
              lines: [t('header.resetEditsTipLine')],
              accent: 'amber',
            })}
          >
            {t('header.resetEditsBtn')}
          </button>
          <button
            type="button"
            className={`btn btn-sm${isEditMode && skillPaletteMode === 'dock' ? ' btn-active' : ''}`}
            disabled={!isEditMode}
            aria-label={t('header.skillUiAria', {
              mode:
                skillPaletteMode === 'popup'
                  ? t('header.skillUiPopup')
                  : t('header.skillUiDock'),
            })}
            onClick={onToggleSkillPaletteMode}
            {...tooltip.bind({
              title: t('header.skillUiTipTitle'),
              lines: [t('header.skillUiTipLine1'), t('header.skillUiTipLine2')],
              accent: 'cyan',
            })}
          >
            {t('header.skillUiBtn', {
              mode:
                skillPaletteMode === 'popup'
                  ? t('header.skillUiPopup')
                  : t('header.skillUiDock'),
            })}
          </button>
          {isDirty && (
            <span
              className="badge badge-dirty"
              {...tooltip.bind(
                {
                  title: t('header.dirtyTipTitle'),
                  lines: [t('header.dirtyTipLine')],
                  accent: 'amber',
                },
                { includeFocus: false }
              )}
            >
              {t('header.dirtyBadge')}
            </span>
          )}
        </div>
        <div className="header-group">
          {onChangeCritMode && (
            <div className="header-crit-group">
              <span className="pane-subtitle">{t('crit.modeLabel')}:</span>
              <div
                className="segmented"
                role="group"
                aria-label={t('crit.modeGroupAria')}
                {...tooltip.bind(
                  {
                    title: t('crit.modeTipTitle'),
                    lines: [
                      t('crit.modeTipExpected'),
                      t('crit.modeTipGuaranteed'),
                      t('crit.modeTipAllCrit'),
                    ],
                    accent: critMode === 'all_crit' ? 'amber' : 'cyan',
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
                    className={`segmented-btn${critMode === opt.id ? ' active' : ''}`}
                    aria-pressed={critMode === opt.id}
                    onClick={() => onChangeCritMode(opt.id)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          )}
          <button
            type="button"
            className={`btn btn-sm${yamlCopied ? ' btn-active' : ''}`}
            onClick={onCopyYaml}
            {...tooltip.bind({
              title: t('header.copyYamlTipTitle'),
              lines: [t('header.copyYamlTipLine')],
              accent: 'emerald',
            })}
          >
            {yamlCopied ? t('header.copiedYamlBtn') : t('header.copyYamlBtn')}
          </button>
          <button
            type="button"
            className="btn btn-sm btn-primary"
            onClick={onDownloadYaml}
            {...tooltip.bind({
              title: t('header.saveYamlTipTitle'),
              lines: [t('header.saveYamlTipLine', { file: `${selectedChartId || 'chart'}.yaml` })],
              accent: 'cyan',
            })}
          >
            {t('header.saveYamlBtn')}
          </button>
        </div>
      </div>
    </header>
  );
}
