// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { useRef } from 'react';
import type { ChartFile } from '../schema/index.ts';
import {
  formatClockDisplay,
  getTimeDisplayModeLabel,
  PLAYBACK_SPEEDS,
} from './playback.ts';
import { useTooltip } from './TooltipLayer.tsx';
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
  const tooltip = useTooltip();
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
            {...tooltip.bind(
              {
                title: 'メイン時計（実機タイマー準拠）',
                lines: ['Tキーまたは横のボタンで表記切替', '残り時間 → 経過時間 → 整数F'],
                accent: clock.isTimeStop ? 'amber' : 'cyan',
              },
              { includeFocus: false }
            )}
          >
            <span className="clock-primary">{clock.primary}</span>
            {clock.isTimeStop && <span className="clock-timestop-tag">時停 sub:{subF}</span>}
            {resolutionMode !== 1 && <span className="clock-secondary">{clock.secondary}</span>}
          </div>
          <button
            type="button"
            className="btn btn-sm"
            onClick={onCycleTimeDisplayMode}
            aria-label="時間表記を切替"
            {...tooltip.bind({
              title: '時間表記を切替',
              lines: ['残り時間 (mm:ss.mm) → 経過時間 → 整数F', 'ショートカット: T'],
              accent: 'cyan',
            })}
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
            {...tooltip.bind({
              title: 'ローカル YAML 読込',
              lines: [
                'チャート / マスタ / ステージ / 編成の YAML を選択',
                '画面への直接ドラッグ＆ドロップにも対応',
              ],
              accent: 'cyan',
            })}
          >
            YAML読込 (D&amp;D可)
          </button>
          {hasLocalOverrides && (
            <button
              type="button"
              className="btn btn-sm btn-warn"
              onClick={onResetBundledData}
              {...tooltip.bind({
                title: 'バンドル初期データへ戻す',
                lines: [`読込済み (${uploadedLabels.length}): ${uploadedLabels.join(', ')}`],
                accent: 'amber',
              })}
            >
              初期データへ戻す ({uploadedLabels.length})
            </button>
          )}
          <button
            type="button"
            className={`btn btn-sm${uiScale > 1 ? ' btn-active' : ''}`}
            onClick={onCycleUiScale}
            aria-label={`UI表示倍率 ${formatUiScalePercent(uiScale)}`}
            {...tooltip.bind({
              title: `UI表示倍率を切替（現在 ${formatUiScalePercent(uiScale)}）`,
              lines: ['100% → 115% → 130% → 100%', '全ペインの文字・コントロール・ツールチップが比例拡大します'],
              accent: 'cyan',
            })}
          >
            文字 {formatUiScalePercent(uiScale)}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={onOpenShortcutHelp}
            {...tooltip.bind({
              title: '左手完結キーボードショートカット一覧',
              lines: ['Space / A・D / Q・E / W・S / K・J / R / M / T / Z・X / 1〜3'],
              accent: 'cyan',
            })}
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
            aria-label="0Fへリセット"
            {...tooltip.bind({
              title: '0Fへリセット',
              lines: ['ショートカット: R / Home'],
            })}
          >
            |&lt; 0F
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={onSnapPrevEvent}
            aria-label="前のイベントへスナップ"
            {...tooltip.bind({
              title: '前のイベントへスナップ',
              lines: ['ショートカット: W / ↑'],
            })}
          >
            &lt;&lt;前Ev
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={onJumpBackward1s}
            aria-label="15F(1秒)戻る"
            {...tooltip.bind({
              title: '15F (1秒) 戻る',
              lines: ['ショートカット: Q / Shift+←'],
            })}
          >
            -1s
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={onStepBackward}
            aria-label="1ステップ戻る"
            {...tooltip.bind({
              title: '1ステップ戻る',
              lines: ['通常時は 1F、時停中は sub_f 単位で戻る', 'ショートカット: A / ← / ,'],
            })}
          >
            -1F
          </button>
          <button
            type="button"
            className={`btn btn-sm ${isPlaying ? 'btn-warn' : 'btn-primary'}`}
            onClick={onTogglePlay}
            aria-label={isPlaying ? '一時停止' : '再生'}
            style={{ minWidth: '6.2rem' }}
            {...tooltip.bind({
              title: isPlaying ? '再生を一時停止' : '15fps タイムラインを再生',
              lines: ['ショートカット: Space'],
              accent: isPlaying ? 'amber' : 'cyan',
            })}
          >
            {isPlaying ? '❚❚ 停止' : '▶ 再生'}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={onStepForward}
            aria-label="1ステップ進む"
            {...tooltip.bind({
              title: '1ステップ進む',
              lines: ['通常時は 1F、時停中は sub_f 単位で進む', 'ショートカット: D / → / .'],
            })}
          >
            +1F
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={onJumpForward1s}
            aria-label="15F(1秒)進む"
            {...tooltip.bind({
              title: '15F (1秒) 進む',
              lines: ['ショートカット: E / Shift+→'],
            })}
          >
            +1s
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={onSnapNextEvent}
            aria-label="次のイベントへスナップ"
            {...tooltip.bind({
              title: '次のイベントへスナップ',
              lines: ['ショートカット: S / ↓'],
            })}
          >
            次Ev&gt;&gt;
          </button>
          <button
            type="button"
            className="btn btn-sm btn-dmg"
            disabled={damageFrameCount === 0}
            onClick={onSnapPrevDamage}
            aria-label="前のダメージ発生フレームへスナップ"
            {...tooltip.bind({
              title: '前のダメージ発生フレームへスナップ',
              lines: ['ショートカット: Shift+W / Shift+↑ / K'],
              accent: 'dmg',
            })}
          >
            ◀ 前DMG
          </button>
          <button
            type="button"
            className="btn btn-sm btn-dmg"
            disabled={damageFrameCount === 0}
            onClick={onSnapNextDamage}
            aria-label="次のダメージ発生フレームへスナップ"
            {...tooltip.bind({
              title: '次のダメージ発生フレームへスナップ',
              lines: ['ショートカット: Shift+S / Shift+↓ / J'],
              accent: 'dmg',
            })}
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
                {...tooltip.bind({
                  title: `再生速度 ${spd.toFixed(2).replace(/\.00$/, '.0')}x`,
                  lines: ['ショートカット: Z / X または [ / ]'],
                })}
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
            {...tooltip.bind({
              title: '移動ログフィルタを切替',
              lines: [
                '既定: モーキャン (cancel) のみ表示',
                '全移動表示: 通常位置調整 (reposition) も含める',
                'ショートカット: M',
              ],
              accent: 'violet',
            })}
          >
            移動ログ: {showAllMoves ? '全移動表示' : 'モーキャンのみ'}
          </button>

          <div className="segmented" role="group" aria-label="表示解像度モード">
            <button
              type="button"
              className={`segmented-btn${resolutionMode === 1 ? ' active' : ''}`}
              onClick={() => onSelectResolutionMode(1)}
              {...tooltip.bind({
                title: '1: かんたんフロー',
                lines: ['初級者向けのフェーズ別手順カード・前提関係・メモを表示', 'ショートカット: 1'],
                accent: 'cyan',
              })}
            >
              1: かんたんフロー
            </button>
            <button
              type="button"
              className={`segmented-btn${resolutionMode === 2 ? ' active' : ''}`}
              onClick={() => onSelectResolutionMode(2)}
              {...tooltip.bind({
                title: '2: バフ帯',
                lines: ['コア露出・ブレイク・力場／バフ帯を強調して整理表示', 'ショートカット: 2'],
                accent: 'emerald',
              })}
            >
              2: バフ帯
            </button>
            <button
              type="button"
              className={`segmented-btn${resolutionMode === 3 ? ' active' : ''}`}
              onClick={() => onSelectResolutionMode(3)}
              {...tooltip.bind({
                title: '3: 15fps詳細',
                lines: ['全入力ロック帯・効果保証帯・全着弾ピン・リント警告を表示', 'ショートカット: 3'],
                accent: 'cyan',
              })}
            >
              3: 15fps詳細
            </button>
          </div>
        </div>
      </div>
    </header>
  );
}
