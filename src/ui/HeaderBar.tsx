// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { useRef } from 'react';
import type { ChartFile } from '../schema/index.ts';
import {
  formatClockDisplay,
  getTimeDisplayModeLabel,
  PLAYBACK_SPEEDS,
} from './playback.ts';
import type { PlaybackSpeed, ResolutionMode, TimeDisplayMode, UiScale } from './types.ts';
import { APP_VERSION } from './version.ts';
import { formatUiScalePercent } from './view_helpers.ts';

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
}: HeaderBarProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const clock = formatClockDisplay(absF, subF, timeLimitF, fps, timeDisplayMode);

  return (
    <header className="header-bar">
      {/* 上段: ブランド / チャート切替 / メイン時計 / ローカルYAML読込 */}
      <div className="header-row">
        <div className="header-group">
          <div className="brand-title">
            <span>ptn_simulator</span>
            <span className="brand-version">v{APP_VERSION}</span>
          </div>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
            <span className="pane-subtitle">チャート</span>
            <select
              className="ui-select"
              aria-label="チャート選択"
              value={selectedChartId}
              onChange={(e) => onSelectChart(e.target.value)}
            >
              {charts.map((chart) => (
                <option key={chart.id} value={chart.id}>
                  {chart.name} ({chart.id})
                </option>
              ))}
            </select>
          </label>
        </div>

        {/* メイン時計（残り時間大表示 + sub_f 時停強調） */}
        <div className="header-group">
          <div
            className={`clock-box${clock.isTimeStop ? ' timestop' : ''}`}
            title="メイン時計（Tキーまたは横のボタンで表記切替）"
          >
            <span className="clock-primary">{clock.primary}</span>
            {clock.isTimeStop && <span className="clock-timestop-tag">時停 sub:{subF}</span>}
            {resolutionMode !== 1 && <span className="clock-secondary">{clock.secondary}</span>}
          </div>
          <button
            type="button"
            className="btn btn-sm"
            onClick={onCycleTimeDisplayMode}
            title="時間表記を切替（Tキー）: 残り時間 → 経過時間 → 整数F"
          >
            表記: {getTimeDisplayModeLabel(timeDisplayMode)}
          </button>
        </div>

        {/* ローカルYAML読込 & ヘルプ */}
        <div className="header-group">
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
            title="ローカルのチャート／マスタ／ステージ YAML を選択または画面へドラッグ＆ドロップ"
          >
            YAML読込 (D&amp;D可)
          </button>
          {hasLocalOverrides && (
            <button
              type="button"
              className="btn btn-sm btn-warn"
              onClick={onResetBundledData}
              title={`読込済み: ${uploadedLabels.join(', ')}`}
            >
              初期データへ戻す ({uploadedLabels.length})
            </button>
          )}
          <button
            type="button"
            className={`btn btn-sm${uiScale > 1 ? ' btn-active' : ''}`}
            onClick={onCycleUiScale}
            title="UI表示倍率を切替（100% → 115% → 130% → 100%）"
            aria-label={`UI表示倍率 ${formatUiScalePercent(uiScale)}`}
          >
            文字 {formatUiScalePercent(uiScale)}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={onOpenShortcutHelp}
            title="左手完結キーボードショートカット一覧"
          >
            操作キー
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
            title="0Fへリセット (R / Home)"
          >
            |&lt; 0F
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={onSnapPrevEvent}
            title="前のイベントへスナップ (W / ↑)"
          >
            &lt;&lt;前Ev
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={onJumpBackward1s}
            title="15F(1秒)戻る (Q / Shift+←)"
          >
            -1s
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={onStepBackward}
            title="1ステップ戻る (A / ← / ,)"
          >
            -1F
          </button>
          <button
            type="button"
            className={`btn btn-sm ${isPlaying ? 'btn-warn' : 'btn-primary'}`}
            onClick={onTogglePlay}
            title="再生 / 一時停止 (Space)"
            style={{ minWidth: '6.2rem' }}
          >
            {isPlaying ? '❚❚ 停止' : '▶ 再生'}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={onStepForward}
            title="1ステップ進む (D / → / .)"
          >
            +1F
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={onJumpForward1s}
            title="15F(1秒)進む (E / Shift+→)"
          >
            +1s
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={onSnapNextEvent}
            title="次のイベントへスナップ (S / ↓)"
          >
            次Ev&gt;&gt;
          </button>
          <button
            type="button"
            className="btn btn-sm btn-dmg"
            disabled={damageFrameCount === 0}
            onClick={onSnapPrevDamage}
            title="前のダメージ発生フレームへスナップ (Shift+W / Shift+↑ / K)"
          >
            ◀ 前DMG
          </button>
          <button
            type="button"
            className="btn btn-sm btn-dmg"
            disabled={damageFrameCount === 0}
            onClick={onSnapNextDamage}
            title="次のダメージ発生フレームへスナップ (Shift+S / Shift+↓ / J)"
          >
            次DMG ▶
          </button>

          <div className="segmented" role="group" aria-label="再生速度">
            {PLAYBACK_SPEEDS.map((spd) => (
              <button
                key={spd}
                type="button"
                className={`segmented-btn${playbackSpeed === spd ? ' active' : ''}`}
                onClick={() => onSelectSpeed(spd)}
                title="再生速度切替 (Z / X または [ / ])"
              >
                {spd.toFixed(2).replace(/\.00$/, '.0')}x
              </button>
            ))}
          </div>
        </div>

        <div className="header-group">
          <button
            type="button"
            className={`btn btn-sm${showAllMoves ? ' btn-active' : ''}`}
            onClick={onToggleShowAllMoves}
            title="移動ログフィルタ切替 (Mキー)"
          >
            移動ログ: {showAllMoves ? '全移動表示' : 'モーキャンのみ'}
          </button>

          <div className="segmented" role="group" aria-label="表示解像度モード">
            <button
              type="button"
              className={`segmented-btn${resolutionMode === 1 ? ' active' : ''}`}
              onClick={() => onSelectResolutionMode(1)}
              title="初級者向け手順カード表示 (1キー)"
            >
              1: かんたんフロー
            </button>
            <button
              type="button"
              className={`segmented-btn${resolutionMode === 2 ? ' active' : ''}`}
              onClick={() => onSelectResolutionMode(2)}
              title="コア露出・ブレイク・バフ帯を強調 (2キー)"
            >
              2: バフ帯
            </button>
            <button
              type="button"
              className={`segmented-btn${resolutionMode === 3 ? ' active' : ''}`}
              onClick={() => onSelectResolutionMode(3)}
              title="全15fps情報・ロック帯・詳細ログを表示 (3キー)"
            >
              3: 15fps詳細
            </button>
          </div>
        </div>
      </div>
    </header>
  );
}
