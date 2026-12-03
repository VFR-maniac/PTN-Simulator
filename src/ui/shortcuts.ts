// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

// 左手完結キーボードショートカットの純粋マッピングと入力フォーカス競合防止ガード。
// DOM グローバルに依存せず、Vitest から直接イベント構造体を渡してテスト可能にする。

export type ShortcutAction =
  | 'toggle_play'
  | 'step_backward'
  | 'step_forward'
  | 'jump_backward_1s'
  | 'jump_forward_1s'
  | 'snap_prev_event'
  | 'snap_next_event'
  | 'snap_prev_damage'
  | 'snap_next_damage'
  | 'reset_start'
  | 'toggle_move_filter'
  | 'cycle_time_mode'
  | 'speed_down'
  | 'speed_up'
  | 'set_resolution_1'
  | 'set_resolution_2'
  | 'set_resolution_3';

export interface ShortcutTargetLike {
  tagName?: string;
  isContentEditable?: boolean;
  contentEditable?: string;
}

export interface ShortcutKeyEventLike {
  key: string;
  code?: string;
  shiftKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  target?: ShortcutTargetLike | null;
}

export interface ShortcutMatch {
  action: ShortcutAction;
  preventDefault: boolean;
}

const EDITABLE_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT']);

export function isEditableTarget(target: ShortcutTargetLike | null | undefined): boolean {
  if (!target) {
    return false;
  }
  if (typeof target.tagName === 'string' && EDITABLE_TAGS.has(target.tagName.toUpperCase())) {
    return true;
  }
  if (target.isContentEditable === true) {
    return true;
  }
  if (target.contentEditable === 'true' || target.contentEditable === '') {
    return true;
  }
  return false;
}

export function resolveShortcutAction(event: ShortcutKeyEventLike): ShortcutMatch | null {
  // ブラウザ標準ショートカット（Ctrl+C, Ctrl+R 等）および編集フィールド入力中はすべて無効化
  if (event.ctrlKey || event.metaKey || event.altKey) {
    return null;
  }
  if (isEditableTarget(event.target)) {
    return null;
  }

  const key = event.key;
  const lower = key.length === 1 ? key.toLowerCase() : key;
  const shift = Boolean(event.shiftKey);

  if (key === ' ' || key === 'Spacebar' || event.code === 'Space') {
    return { action: 'toggle_play', preventDefault: true };
  }

  if (key === 'ArrowLeft') {
    return {
      action: shift ? 'jump_backward_1s' : 'step_backward',
      preventDefault: true,
    };
  }
  if (key === 'ArrowRight') {
    return {
      action: shift ? 'jump_forward_1s' : 'step_forward',
      preventDefault: true,
    };
  }
  if (key === 'ArrowUp') {
    return {
      action: shift ? 'snap_prev_damage' : 'snap_prev_event',
      preventDefault: true,
    };
  }
  if (key === 'ArrowDown') {
    return {
      action: shift ? 'snap_next_damage' : 'snap_next_event',
      preventDefault: true,
    };
  }
  if (key === 'Home') {
    return { action: 'reset_start', preventDefault: true };
  }

  switch (lower) {
    case 'a':
    case ',':
      return { action: 'step_backward', preventDefault: false };
    case 'd':
    case '.':
      return { action: 'step_forward', preventDefault: false };
    case 'q':
      return { action: 'jump_backward_1s', preventDefault: false };
    case 'e':
      return { action: 'jump_forward_1s', preventDefault: false };
    case 'w':
      return {
        action: shift ? 'snap_prev_damage' : 'snap_prev_event',
        preventDefault: false,
      };
    case 's':
      return {
        action: shift ? 'snap_next_damage' : 'snap_next_event',
        preventDefault: false,
      };
    case 'k':
      return { action: 'snap_prev_damage', preventDefault: false };
    case 'j':
      return { action: 'snap_next_damage', preventDefault: false };
    case 'r':
      return { action: 'reset_start', preventDefault: false };
    case 'm':
      return { action: 'toggle_move_filter', preventDefault: false };
    case 't':
      return { action: 'cycle_time_mode', preventDefault: false };
    case 'z':
    case '[':
      return { action: 'speed_down', preventDefault: false };
    case 'x':
    case ']':
      return { action: 'speed_up', preventDefault: false };
    case '1':
      return { action: 'set_resolution_1', preventDefault: false };
    case '2':
      return { action: 'set_resolution_2', preventDefault: false };
    case '3':
      return { action: 'set_resolution_3', preventDefault: false };
    default:
      return null;
  }
}

export const SHORTCUT_HELP_ITEMS: ReadonlyArray<{ keys: string; desc: string }> = [
  { keys: 'Space', desc: '再生 / 一時停止' },
  { keys: 'A / D / ← / → / , / .', desc: '1ステップ（時停は sub_f）戻る / 進む' },
  { keys: 'Q / E / Shift+← / →', desc: '15F（1秒）戻る / 進む' },
  { keys: 'W / S / ↑ / ↓', desc: '前 / 次のイベントへスナップ' },
  { keys: 'Shift+W / S / Shift+↑ / ↓ / K / J', desc: '前 / 次のダメージ発生Fへスナップ' },
  { keys: 'R / Home', desc: '0F へリセット' },
  { keys: 'M', desc: '移動ログ切替（モーキャンのみ ⇔ 全移動）' },
  { keys: 'T', desc: '時間表記切替（残り時間 mm:ss.mm → 経過 → 整数F）' },
  { keys: 'Z / X / [ / ]', desc: '再生速度（0.25x / 0.5x / 1.0x）' },
  { keys: '1 / 2 / 3', desc: '解像度切替（フロー / バフ帯 / 15fps詳細）' },
];
