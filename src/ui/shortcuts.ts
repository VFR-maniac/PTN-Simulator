// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { DEFAULT_LOCALE, translate, type Locale, type MessageKey } from '../i18n/index.ts';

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
  | 'set_resolution_3'
  | 'undo_edit'
  | 'redo_edit'
  | 'hold_chief_potestas';

export interface ResolveShortcutOptions {
  isEditMode?: boolean;
  /** モーダル表示中は背面の再生・編集ショートカットをすべて抑止する */
  isModalOpen?: boolean;
}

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
  isComposing?: boolean;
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

export function resolveShortcutAction(
  event: ShortcutKeyEventLike,
  options: ResolveShortcutOptions = {}
): ShortcutMatch | null {
  // モーダル表示中・IME 変換中・編集フィールド入力中は背面ショートカットの誤爆を完全に抑止する
  if (event.isComposing || options.isModalOpen || isEditableTarget(event.target)) {
    return null;
  }

  const key = event.key;
  const lower = key.length === 1 ? key.toLowerCase() : key;
  const shift = Boolean(event.shiftKey);
  const hasCmdOrCtrl = Boolean(event.ctrlKey || event.metaKey);

  // Ctrl/Cmd 修飾キー付きはチャート編集 Undo / Redo のみ受け付け、他のブラウザ標準ショートカットは透過する
  if (hasCmdOrCtrl) {
    if (event.altKey) {
      return null;
    }
    if (lower === 'z') {
      return { action: shift ? 'redo_edit' : 'undo_edit', preventDefault: true };
    }
    if (lower === 'y' && !shift) {
      return { action: 'redo_edit', preventDefault: true };
    }
    return null;
  }

  if (event.altKey) {
    return null;
  }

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
    case 'f':
      if (options.isEditMode) {
        return { action: 'hold_chief_potestas', preventDefault: false };
      }
      return null;
    default:
      return null;
  }
}

const SHORTCUT_HELP_DEFS: ReadonlyArray<{ keys: string; descKey: MessageKey }> = [
  { keys: 'Space', descKey: 'shortcut.toggle_play' },
  { keys: 'A / D / ← / → / , / .', descKey: 'shortcut.step' },
  { keys: 'Q / E / Shift+← / →', descKey: 'shortcut.jump1s' },
  { keys: 'W / S / ↑ / ↓', descKey: 'shortcut.snapEvent' },
  { keys: 'Shift+W / S / Shift+↑ / ↓ / K / J', descKey: 'shortcut.snapDamage' },
  { keys: 'R / Home', descKey: 'shortcut.reset' },
  { keys: 'M', descKey: 'shortcut.moveFilter' },
  { keys: 'T', descKey: 'shortcut.timeMode' },
  { keys: 'Z / X / [ / ]', descKey: 'shortcut.speed' },
  { keys: '1 / 2 / 3', descKey: 'shortcut.resolution' },
  { keys: 'F (Hold)', descKey: 'shortcut.holdChiefPotestas' },
  { keys: 'Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z', descKey: 'shortcut.undoRedo' },
];

export function getShortcutHelpItems(
  locale: Locale = DEFAULT_LOCALE
): ReadonlyArray<{ keys: string; desc: string }> {
  return SHORTCUT_HELP_DEFS.map((item) => ({
    keys: item.keys,
    desc: translate(locale, item.descKey),
  }));
}

export const SHORTCUT_HELP_ITEMS: ReadonlyArray<{ keys: string; desc: string }> =
  getShortcutHelpItems(DEFAULT_LOCALE);
