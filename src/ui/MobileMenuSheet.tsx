// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { useEffect, useRef, useState } from 'react';
import type { ChartVerificationAnalysis } from '../engine/index.ts';
import { useLocale } from '../i18n/LocaleContext.tsx';
import type { CritEvalMode } from '../schema/index.ts';
import { getTimeDisplayModeLabel, PLAYBACK_SPEEDS } from './playback.ts';
import type {
  DamageDisplayMode,
  PlaybackSpeed,
  ResolutionMode,
  TimeDisplayMode,
  UiScale,
} from './types.ts';
import { APP_VERSION } from './version.ts';
import {
  formatHeaderVerificationBadgeText,
  type VerificationModalOpenOptions,
} from './verification_ui.ts';
import { formatUiScalePercent } from './view_helpers.ts';

export interface MobileMenuSheetProps {
  isOpen: boolean;
  onClose: () => void;
  // YAML 読込・クリップボード・出力
  onUploadFiles: (files: FileList | File[]) => void;
  onImportYamlText: (yamlText: string, fileName?: string) => boolean;
  hasLocalOverrides: boolean;
  uploadedLabels: readonly string[];
  onResetBundledData: () => void;
  onCopyYaml: () => void;
  yamlCopied: boolean;
  onDownloadYaml: () => void;
  onCopyBattleLog?: () => void;
  battleLogCopied?: boolean;
  onDownloadBattleLog?: () => void;
  // 再生・編集
  isEditMode: boolean;
  onToggleEditMode: () => void;
  isDirty: boolean;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onResetEdits: () => void;
  playbackSpeed: PlaybackSpeed;
  onSelectSpeed: (speed: PlaybackSpeed) => void;
  onResetStart: () => void;
  showAllMoves: boolean;
  onToggleShowAllMoves: () => void;
  resolutionMode: ResolutionMode;
  onSelectResolutionMode: (mode: ResolutionMode) => void;
  timeDisplayMode: TimeDisplayMode;
  onCycleTimeDisplayMode: () => void;
  // 表示・評価
  damageDisplayMode: DamageDisplayMode;
  onToggleDamageDisplayMode: () => void;
  critMode: CritEvalMode;
  onChangeCritMode: (mode: CritEvalMode) => void;
  uiScale: UiScale;
  onCycleUiScale: () => void;
  isLandscapeFullscreen: boolean;
  onToggleLandscapeFullscreen: () => void;
  // 検証・ヘルプ
  chartVerification?: ChartVerificationAnalysis | null;
  onOpenVerificationModal?: (options?: VerificationModalOpenOptions) => void;
}

export function MobileMenuSheet({
  isOpen,
  onClose,
  onUploadFiles,
  onImportYamlText,
  hasLocalOverrides,
  uploadedLabels,
  onResetBundledData,
  onCopyYaml,
  yamlCopied,
  onDownloadYaml,
  onCopyBattleLog,
  battleLogCopied = false,
  onDownloadBattleLog,
  isEditMode,
  onToggleEditMode,
  isDirty,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  onResetEdits,
  playbackSpeed,
  onSelectSpeed,
  onResetStart,
  showAllMoves,
  onToggleShowAllMoves,
  resolutionMode,
  onSelectResolutionMode,
  timeDisplayMode,
  onCycleTimeDisplayMode,
  damageDisplayMode,
  onToggleDamageDisplayMode,
  critMode,
  onChangeCritMode,
  uiScale,
  onCycleUiScale,
  isLandscapeFullscreen,
  onToggleLandscapeFullscreen,
  chartVerification = null,
  onOpenVerificationModal,
}: MobileMenuSheetProps) {
  const { locale, toggleLocale, t } = useLocale();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [clipboardBusy, setClipboardBusy] = useState(false);
  const [clipboardNotice, setClipboardNotice] = useState<string | null>(null);
  const [showPasteFallback, setShowPasteFallback] = useState(false);
  const [pastedText, setPastedText] = useState('');

  useEffect(() => {
    if (!isOpen) {
      setClipboardNotice(null);
      setShowPasteFallback(false);
      setPastedText('');
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [isOpen, onClose]);

  if (!isOpen) {
    return null;
  }

  const handleReadClipboardYaml = async () => {
    setClipboardNotice(null);
    if (typeof navigator === 'undefined' || !navigator.clipboard || !navigator.clipboard.readText) {
      setShowPasteFallback(true);
      return;
    }
    setClipboardBusy(true);
    try {
      const text = await navigator.clipboard.readText();
      if (!text || !text.trim()) {
        setClipboardNotice(t('mobile.clipboardYamlEmpty'));
        return;
      }
      const ok = onImportYamlText(text, 'clipboard.yaml');
      if (ok) {
        onClose();
      } else {
        // 検証エラー時は App 側の ErrorPanel を見せるためドロワーを閉じる
        onClose();
      }
    } catch {
      // 権限拒否時のみ安全な貼り付けフォールバック欄を展開（通常時は IME を出さずに完結）
      setShowPasteFallback(true);
    } finally {
      setClipboardBusy(false);
    }
  };

  const handleApplyFallbackPaste = () => {
    if (!pastedText.trim()) {
      setClipboardNotice(t('mobile.clipboardYamlEmpty'));
      return;
    }
    onImportYamlText(pastedText, 'pasted.yaml');
    setShowPasteFallback(false);
    setPastedText('');
    onClose();
  };

  const scalePercent = formatUiScalePercent(uiScale);

  return (
    <div
      className="mobile-menu-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={t('mobile.menuTitle')}
      onClick={onClose}
    >
      <div className="mobile-menu-drawer" onClick={(e) => e.stopPropagation()}>
        <div className="mobile-menu-header">
          <div className="mobile-menu-title-group">
            <span className="mobile-menu-title">{t('mobile.menuTitle')}</span>
            <span className="brand-version">v{APP_VERSION}</span>
          </div>
          <button
            type="button"
            className="btn btn-sm mobile-tap-btn"
            onClick={onClose}
          >
            ✕ {t('mobile.menuCloseBtn')}
          </button>
        </div>

        <div className="mobile-menu-body">
          {/* 1. YAML 読込 ＆ 出力 */}
          <section className="mobile-menu-section">
            <h3 className="mobile-menu-section-title">{t('mobile.menuSectionYaml')}</h3>
            <div className="mobile-menu-grid">
              <button
                type="button"
                className="btn btn-sm btn-primary mobile-tap-btn"
                disabled={clipboardBusy}
                onClick={() => void handleReadClipboardYaml()}
              >
                {clipboardBusy ? t('mobile.clipboardYamlReading') : t('mobile.clipboardYamlBtn')}
              </button>
              <button
                type="button"
                className="btn btn-sm mobile-tap-btn"
                onClick={() => fileInputRef.current?.click()}
              >
                {t('mobile.fileLoadYamlBtn')}
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept=".yaml,.yml,text/yaml,text/plain"
                multiple
                style={{ display: 'none' }}
                onChange={(e) => {
                  if (e.target.files && e.target.files.length > 0) {
                    onUploadFiles(e.target.files);
                    e.target.value = '';
                    onClose();
                  }
                }}
              />
            </div>

            {clipboardNotice && <div className="mobile-menu-notice">{clipboardNotice}</div>}

            {showPasteFallback && (
              <div className="mobile-paste-fallback">
                <div className="mobile-paste-fallback-title">
                  {t('mobile.clipboardYamlFallbackTitle')}
                </div>
                <p className="mobile-paste-fallback-hint">
                  {t('mobile.clipboardYamlFallbackHint')}
                </p>
                <textarea
                  className="mobile-paste-textarea"
                  rows={5}
                  value={pastedText}
                  onChange={(e) => setPastedText(e.target.value)}
                  placeholder={t('mobile.clipboardYamlFallbackPlaceholder')}
                />
                <div className="mobile-menu-grid">
                  <button
                    type="button"
                    className="btn btn-sm btn-primary mobile-tap-btn"
                    onClick={handleApplyFallbackPaste}
                  >
                    {t('mobile.clipboardYamlFallbackApply')}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm mobile-tap-btn"
                    onClick={() => {
                      setShowPasteFallback(false);
                      setPastedText('');
                    }}
                  >
                    {t('mobile.menuCloseBtn')}
                  </button>
                </div>
              </div>
            )}

            <div className="mobile-menu-grid">
              <button
                type="button"
                className="btn btn-sm mobile-tap-btn"
                onClick={onCopyYaml}
              >
                {yamlCopied ? t('header.copiedYamlBtn') : t('header.copyYamlBtn')}
              </button>
              <button
                type="button"
                className="btn btn-sm mobile-tap-btn"
                onClick={onDownloadYaml}
              >
                {t('header.saveYamlBtn')}
              </button>
            </div>

            {(onCopyBattleLog || onDownloadBattleLog) && (
              <div className="mobile-menu-grid">
                {onCopyBattleLog && (
                  <button
                    type="button"
                    className={`btn btn-sm mobile-tap-btn${battleLogCopied ? ' is-copied' : ''}`}
                    onClick={onCopyBattleLog}
                  >
                    {battleLogCopied ? t('logExport.copiedBtn') : t('logExport.copyBtn')}
                  </button>
                )}
                {onDownloadBattleLog && (
                  <button
                    type="button"
                    className="btn btn-sm mobile-tap-btn"
                    onClick={onDownloadBattleLog}
                  >
                    {t('logExport.saveBtn')}
                  </button>
                )}
              </div>
            )}

            {hasLocalOverrides && (
              <button
                type="button"
                className="btn btn-sm btn-danger mobile-tap-btn mobile-menu-full-btn"
                onClick={() => {
                  onResetBundledData();
                  onClose();
                }}
              >
                {t('header.resetBundledBtn', { count: uploadedLabels.length })}
              </button>
            )}
          </section>

          {/* 2. 表示・評価設定 */}
          <section className="mobile-menu-section">
            <h3 className="mobile-menu-section-title">{t('mobile.menuSectionDisplay')}</h3>
            <div className="mobile-menu-row">
              <span className="mobile-menu-label">{t('crit.modeLabel')}</span>
              <div className="mobile-chip-row">
                {(['expected', 'guaranteed', 'all_crit'] as const).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    className={`btn btn-sm mobile-chip-btn${critMode === mode ? ' is-active' : ''}`}
                    aria-pressed={critMode === mode}
                    onClick={() => onChangeCritMode(mode)}
                  >
                    {mode === 'expected'
                      ? t('crit.modeExpected')
                      : mode === 'guaranteed'
                        ? t('crit.modeGuaranteed')
                        : t('crit.modeAllCrit')}
                  </button>
                ))}
              </div>
            </div>

            <div className="mobile-menu-grid">
              <button
                type="button"
                className="btn btn-sm mobile-tap-btn"
                onClick={onToggleDamageDisplayMode}
              >
                {damageDisplayMode === 'estimated_damage'
                  ? t('header.dmgDisplayEst')
                  : t('header.dmgDisplayMult')}
              </button>
              <button
                type="button"
                className="btn btn-sm mobile-tap-btn"
                onClick={onCycleTimeDisplayMode}
              >
                ⏱ {getTimeDisplayModeLabel(timeDisplayMode, locale)}
              </button>
              <button
                type="button"
                className="btn btn-sm mobile-tap-btn"
                onClick={toggleLocale}
              >
                🌐 {locale === 'ja' ? '日本語 → EN' : 'English → JA'}
              </button>
              <button
                type="button"
                className="btn btn-sm mobile-tap-btn"
                onClick={onCycleUiScale}
              >
                Aa {scalePercent}
              </button>
            </div>

            <button
              type="button"
              className={`btn btn-sm mobile-tap-btn mobile-menu-full-btn${isLandscapeFullscreen ? ' is-active' : ''}`}
              aria-pressed={isLandscapeFullscreen}
              onClick={() => {
                onClose();
                onToggleLandscapeFullscreen();
              }}
            >
              {isLandscapeFullscreen
                ? t('mobile.landscapeExitBtn')
                : t('mobile.landscapeEnterBtn')}
            </button>
          </section>

          {/* 3. 再生 ＆ 編集モード */}
          <section className="mobile-menu-section">
            <h3 className="mobile-menu-section-title">{t('mobile.menuSectionPlayback')}</h3>
            <div className="mobile-menu-row">
              <span className="mobile-menu-label">{t('header.speedGroupAria')}</span>
              <div className="mobile-chip-row">
                {PLAYBACK_SPEEDS.map((spd) => (
                  <button
                    key={spd}
                    type="button"
                    className={`btn btn-sm mobile-chip-btn${playbackSpeed === spd ? ' is-active' : ''}`}
                    aria-pressed={playbackSpeed === spd}
                    onClick={() => onSelectSpeed(spd)}
                  >
                    {spd}x
                  </button>
                ))}
              </div>
            </div>

            <div className="mobile-menu-row">
              <span className="mobile-menu-label">{t('header.resGroupAria')}</span>
              <div className="mobile-chip-row">
                {([1, 2, 3] as const).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    className={`btn btn-sm mobile-chip-btn${resolutionMode === mode ? ' is-active' : ''}`}
                    aria-pressed={resolutionMode === mode}
                    onClick={() => onSelectResolutionMode(mode)}
                  >
                    {mode === 1
                      ? t('header.res1Label')
                      : mode === 2
                        ? t('header.res2Label')
                        : t('header.res3Label')}
                  </button>
                ))}
              </div>
            </div>

            <div className="mobile-menu-grid">
              <button
                type="button"
                className={`btn btn-sm mobile-tap-btn${showAllMoves ? ' is-active' : ''}`}
                aria-pressed={showAllMoves}
                onClick={onToggleShowAllMoves}
              >
                {showAllMoves ? t('header.moveFilterAll') : t('header.moveFilterCancelOnly')}
              </button>
              <button
                type="button"
                className="btn btn-sm mobile-tap-btn"
                onClick={() => {
                  onResetStart();
                  onClose();
                }}
              >
                ⏮ 0F
              </button>
              <button
                type="button"
                className={`btn btn-sm mobile-tap-btn${isEditMode ? ' is-active' : ''}`}
                aria-pressed={isEditMode}
                onClick={onToggleEditMode}
              >
                ✎ {t('header.editModeBtn')}
              </button>
              {isEditMode && (
                <div className="mobile-chip-row">
                  <button
                    type="button"
                    className="btn btn-sm mobile-chip-btn"
                    disabled={!canUndo}
                    onClick={onUndo}
                  >
                    ↶
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm mobile-chip-btn"
                    disabled={!canRedo}
                    onClick={onRedo}
                  >
                    ↷
                  </button>
                  {isDirty && (
                    <button
                      type="button"
                      className="btn btn-sm btn-danger mobile-chip-btn"
                      onClick={onResetEdits}
                    >
                      ↺
                    </button>
                  )}
                </div>
              )}
            </div>
          </section>

          {/* 4. 検証・ヘルプ（スマホ無意味なキーボード操作キーボタンは除外し、最下部へ非公式免責を配置） */}
          {chartVerification && onOpenVerificationModal && (
            <section className="mobile-menu-section">
              <h3 className="mobile-menu-section-title">{t('mobile.menuSectionTools')}</h3>
              <button
                type="button"
                className="btn btn-sm mobile-tap-btn mobile-menu-full-btn"
                onClick={() => {
                  onClose();
                  onOpenVerificationModal();
                }}
              >
                {formatHeaderVerificationBadgeText(chartVerification.activeTotalCount, locale)}
              </button>
            </section>
          )}
        </div>

        <footer className="mobile-menu-footer">{t('mobile.menuDisclaimerNote')}</footer>
      </div>
    </div>
  );
}
