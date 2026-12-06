// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { describe, expect, it } from 'vitest';
import {
  isEditableTarget,
  resolveShortcutAction,
  type ShortcutAction,
} from '../../src/ui/shortcuts.ts';

describe('Keyboard shortcuts controller (src/ui/shortcuts.ts)', () => {
  it('maps all left-hand and arrow shortcuts to expected actions', () => {
    const cases: Array<{
      event: Parameters<typeof resolveShortcutAction>[0];
      expected: ShortcutAction;
      preventDefault: boolean;
    }> = [
      { event: { key: ' ', code: 'Space' }, expected: 'toggle_play', preventDefault: true },
      { event: { key: 'a' }, expected: 'step_backward', preventDefault: false },
      { event: { key: 'A' }, expected: 'step_backward', preventDefault: false },
      { event: { key: 'ArrowLeft' }, expected: 'step_backward', preventDefault: true },
      { event: { key: ',' }, expected: 'step_backward', preventDefault: false },
      { event: { key: 'd' }, expected: 'step_forward', preventDefault: false },
      { event: { key: 'D' }, expected: 'step_forward', preventDefault: false },
      { event: { key: 'ArrowRight' }, expected: 'step_forward', preventDefault: true },
      { event: { key: '.' }, expected: 'step_forward', preventDefault: false },
      { event: { key: 'q' }, expected: 'jump_backward_1s', preventDefault: false },
      { event: { key: 'Q' }, expected: 'jump_backward_1s', preventDefault: false },
      {
        event: { key: 'ArrowLeft', shiftKey: true },
        expected: 'jump_backward_1s',
        preventDefault: true,
      },
      { event: { key: 'e' }, expected: 'jump_forward_1s', preventDefault: false },
      { event: { key: 'E' }, expected: 'jump_forward_1s', preventDefault: false },
      {
        event: { key: 'ArrowRight', shiftKey: true },
        expected: 'jump_forward_1s',
        preventDefault: true,
      },
      { event: { key: 'w' }, expected: 'snap_prev_event', preventDefault: false },
      { event: { key: 'ArrowUp' }, expected: 'snap_prev_event', preventDefault: true },
      { event: { key: 's' }, expected: 'snap_next_event', preventDefault: false },
      { event: { key: 'ArrowDown' }, expected: 'snap_next_event', preventDefault: true },
      { event: { key: 'W', shiftKey: true }, expected: 'snap_prev_damage', preventDefault: false },
      { event: { key: 'S', shiftKey: true }, expected: 'snap_next_damage', preventDefault: false },
      {
        event: { key: 'ArrowUp', shiftKey: true },
        expected: 'snap_prev_damage',
        preventDefault: true,
      },
      {
        event: { key: 'ArrowDown', shiftKey: true },
        expected: 'snap_next_damage',
        preventDefault: true,
      },
      { event: { key: 'k' }, expected: 'snap_prev_damage', preventDefault: false },
      { event: { key: 'K' }, expected: 'snap_prev_damage', preventDefault: false },
      { event: { key: 'j' }, expected: 'snap_next_damage', preventDefault: false },
      { event: { key: 'J' }, expected: 'snap_next_damage', preventDefault: false },
      { event: { key: 'r' }, expected: 'reset_start', preventDefault: false },
      { event: { key: 'Home' }, expected: 'reset_start', preventDefault: true },
      { event: { key: 'm' }, expected: 'toggle_move_filter', preventDefault: false },
      { event: { key: 'M' }, expected: 'toggle_move_filter', preventDefault: false },
      { event: { key: 't' }, expected: 'cycle_time_mode', preventDefault: false },
      { event: { key: 'T' }, expected: 'cycle_time_mode', preventDefault: false },
      { event: { key: 'z' }, expected: 'speed_down', preventDefault: false },
      { event: { key: '[' }, expected: 'speed_down', preventDefault: false },
      { event: { key: 'x' }, expected: 'speed_up', preventDefault: false },
      { event: { key: ']' }, expected: 'speed_up', preventDefault: false },
      { event: { key: '1' }, expected: 'set_resolution_1', preventDefault: false },
      { event: { key: '2' }, expected: 'set_resolution_2', preventDefault: false },
      { event: { key: '3' }, expected: 'set_resolution_3', preventDefault: false },
    ];

    for (const c of cases) {
      const match = resolveShortcutAction(c.event);
      expect(match).toEqual({
        action: c.expected,
        preventDefault: c.preventDefault,
      });
    }
  });

  it('disables all shortcuts when focus is inside input, textarea, select, or contentEditable', () => {
    const editableTargets = [
      { tagName: 'INPUT' },
      { tagName: 'input' },
      { tagName: 'TEXTAREA' },
      { tagName: 'SELECT' },
      { tagName: 'DIV', isContentEditable: true },
      { tagName: 'SPAN', contentEditable: 'true' },
      { tagName: 'DIV', contentEditable: '' },
    ];

    for (const target of editableTargets) {
      expect(isEditableTarget(target)).toBe(true);
      expect(resolveShortcutAction({ key: ' ', target })).toBeNull();
      expect(resolveShortcutAction({ key: 'a', target })).toBeNull();
      expect(resolveShortcutAction({ key: 'm', target })).toBeNull();
      expect(resolveShortcutAction({ key: 'ArrowRight', target })).toBeNull();
    }

    expect(isEditableTarget({ tagName: 'DIV', isContentEditable: false })).toBe(false);
    expect(isEditableTarget({ tagName: 'BUTTON' })).toBe(false);
    expect(isEditableTarget(null)).toBe(false);
    expect(resolveShortcutAction({ key: 'd', target: { tagName: 'BUTTON' } })).toEqual({
      action: 'step_forward',
      preventDefault: false,
    });
  });

  it('maps Ctrl/Meta Undo and Redo shortcuts and disables them inside editable targets', () => {
    expect(resolveShortcutAction({ key: 'z', ctrlKey: true })).toEqual({
      action: 'undo_edit',
      preventDefault: true,
    });
    expect(resolveShortcutAction({ key: 'z', metaKey: true })).toEqual({
      action: 'undo_edit',
      preventDefault: true,
    });
    expect(resolveShortcutAction({ key: 'y', ctrlKey: true })).toEqual({
      action: 'redo_edit',
      preventDefault: true,
    });
    expect(resolveShortcutAction({ key: 'Z', ctrlKey: true, shiftKey: true })).toEqual({
      action: 'redo_edit',
      preventDefault: true,
    });
    expect(resolveShortcutAction({ key: 'z', metaKey: true, shiftKey: true })).toEqual({
      action: 'redo_edit',
      preventDefault: true,
    });

    // 編集欄フォーカス時はブラウザ標準テキスト Undo/Redo を妨害しないため必ず無効化
    for (const target of [
      { tagName: 'INPUT' },
      { tagName: 'TEXTAREA' },
      { tagName: 'SELECT' },
      { tagName: 'DIV', isContentEditable: true },
    ]) {
      expect(resolveShortcutAction({ key: 'z', ctrlKey: true, target })).toBeNull();
      expect(resolveShortcutAction({ key: 'y', ctrlKey: true, target })).toBeNull();
      expect(resolveShortcutAction({ key: 'z', metaKey: true, shiftKey: true, target })).toBeNull();
    }
  });

  it('ignores shortcuts when Ctrl, Meta, or Alt modifiers are held or key is unbound', () => {
    expect(resolveShortcutAction({ key: 'r', ctrlKey: true })).toBeNull();
    expect(resolveShortcutAction({ key: 't', metaKey: true })).toBeNull();
    expect(resolveShortcutAction({ key: 'z', ctrlKey: true, altKey: true })).toBeNull();
    expect(resolveShortcutAction({ key: 'a', altKey: true })).toBeNull();
    expect(resolveShortcutAction({ key: 'f' })).toBeNull();
    expect(resolveShortcutAction({ key: 'g' }, { isEditMode: true })).toBeNull();
  });

  it('activates Chief Potestas hold targeting on F only in edit mode outside editable targets', () => {
    // 観覧モード（既定）では無効
    expect(resolveShortcutAction({ key: 'f' }, { isEditMode: false })).toBeNull();
    expect(resolveShortcutAction({ key: 'F' })).toBeNull();

    // 編集モード ON 時のみ有効（大文字・小文字両対応）
    expect(resolveShortcutAction({ key: 'f' }, { isEditMode: true })).toEqual({
      action: 'hold_chief_potestas',
      preventDefault: false,
    });
    expect(resolveShortcutAction({ key: 'F' }, { isEditMode: true })).toEqual({
      action: 'hold_chief_potestas',
      preventDefault: false,
    });

    // 修飾キー（Ctrl+F 検索 / Meta+F / Alt+F）や入力欄フォーカス中は無効
    expect(resolveShortcutAction({ key: 'f', ctrlKey: true }, { isEditMode: true })).toBeNull();
    expect(resolveShortcutAction({ key: 'f', metaKey: true }, { isEditMode: true })).toBeNull();
    expect(resolveShortcutAction({ key: 'f', altKey: true }, { isEditMode: true })).toBeNull();

    for (const target of [
      { tagName: 'INPUT' },
      { tagName: 'TEXTAREA' },
      { tagName: 'SELECT' },
      { tagName: 'DIV', isContentEditable: true },
    ]) {
      expect(resolveShortcutAction({ key: 'f', target }, { isEditMode: true })).toBeNull();
    }

    // 既存ショートカットと非衝突であることを確認
    expect(resolveShortcutAction({ key: 'a' }, { isEditMode: true })?.action).toBe('step_backward');
    expect(resolveShortcutAction({ key: 'd' }, { isEditMode: true })?.action).toBe('step_forward');
    expect(resolveShortcutAction({ key: 'r' }, { isEditMode: true })?.action).toBe('reset_start');
  });

  it('suppresses all shortcuts while IME composition is active', () => {
    expect(resolveShortcutAction({ key: ' ', isComposing: true })).toBeNull();
    expect(resolveShortcutAction({ key: 'a', isComposing: true }, { isEditMode: true })).toBeNull();
    expect(resolveShortcutAction({ key: 'f', isComposing: true }, { isEditMode: true })).toBeNull();
    expect(
      resolveShortcutAction({ key: 'z', ctrlKey: true, isComposing: true }, { isEditMode: true })
    ).toBeNull();
  });
});
