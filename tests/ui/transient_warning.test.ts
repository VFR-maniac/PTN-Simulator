// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { describe, expect, it } from 'vitest';
import { loadBundledDataset } from '../../src/data/loader.ts';
import { buildTimeline, type RejectedCommandRecord } from '../../src/engine/index.ts';
import { resolveShortcutAction } from '../../src/ui/shortcuts.ts';
import {
  buildTransientResourceWarning,
  detectNewlyRejectedCommands,
  detectReachedRejectedCommands,
  isDismissableWarningKey,
  shouldShowTransientWarning,
} from '../../src/ui/transient_warning.ts';

function makeRejected(overrides: Partial<RejectedCommandRecord> = {}): RejectedCommandRecord {
  return {
    kind: 'unit_resource',
    commandId: 'cmd_test_1',
    actor: 'falulu',
    actionId: 'fal_ult',
    abs_f: 20,
    sub_f: 0,
    resource: 'energy',
    required: 24,
    available: 1.6,
    deficit: 22.4,
    reason: 'insufficient_resource',
    ...overrides,
  };
}

describe('Transient resource warning pure controller & any-key dismissal (src/ui/transient_warning.ts)', () => {
  it('dismisses on any non-modifier key (including while typing in INPUT/TEXTAREA/SELECT without blocking input) and ignores modifier-only keys', () => {
    // 修飾キー単体は無視する
    for (const modKey of ['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'AltGraph']) {
      expect(isDismissableWarningKey({ key: modKey })).toBe(false);
    }

    // 通常の任意キーはすべて即時消去対象
    for (const key of ['a', ' ', 'Enter', 'Escape', 'ArrowRight', '1', 'Backspace', 'F2']) {
      expect(isDismissableWarningKey({ key })).toBe(true);
    }

    // テキスト入力欄フォーカス中でも警告自体は消去可能でありつつ、背面ショートカットは抑止（入力非阻害）
    const inputEvent = { key: 'a', target: { tagName: 'INPUT' } };
    expect(isDismissableWarningKey(inputEvent)).toBe(true);
    expect(resolveShortcutAction(inputEvent)).toBeNull();

    const textareaEvent = { key: ' ', target: { tagName: 'TEXTAREA' } };
    expect(isDismissableWarningKey(textareaEvent)).toBe(true);
    expect(resolveShortcutAction(textareaEvent)).toBeNull();

    const selectEvent = { key: 'ArrowDown', target: { tagName: 'SELECT' } };
    expect(isDismissableWarningKey(selectEvent)).toBe(true);
    expect(resolveShortcutAction(selectEvent)).toBeNull();
  });

  it('detects newly introduced shortfalls on edit and prevents duplicate re-trigger on unchanged state', () => {
    const r1 = makeRejected({ commandId: 'c1', abs_f: 20 });
    const r2 = makeRejected({ commandId: 'c2', abs_f: 50, actor: 'requiem', actionId: 'req_ult4', required: 20, available: 5, deficit: 15 });

    // 新規追加検知
    expect(detectNewlyRejectedCommands([], [r1])).toEqual([r1]);
    // 変化なし（再レンダー等）では空配列 -> 重複再表示なし
    expect(detectNewlyRejectedCommands([r1], [r1])).toEqual([]);
    // 追加 1 件増えた場合は増分のみ返す
    expect(detectNewlyRejectedCommands([r1], [r2, r1])).toEqual([r2]);
    // 同じコマンドでもフレームや不足内訳が変化した場合は再検知
    const r1Moved = makeRejected({ commandId: 'c1', abs_f: 35, available: 2.8, deficit: 21.2 });
    expect(detectNewlyRejectedCommands([r1], [r1Moved])).toEqual([r1Moved]);
  });

  it('detects reached rejected commands during playback/seek and stays silent on stationary frames', () => {
    const r1 = makeRejected({ commandId: 'c1', abs_f: 20 });
    const r2 = makeRejected({ commandId: 'c2', abs_f: 60 });
    const list = [r2, r1];

    // 同一フレーム静止 -> 常に空（無限再表示ループ防止）
    expect(detectReachedRejectedCommands(20, 20, list)).toEqual([]);
    // 再生で 19 -> 20 へ到達
    expect(detectReachedRejectedCommands(19, 20, list)).toEqual([r1]);
    // 早送り／1秒ジャンプで 15 -> 30 と通過
    expect(detectReachedRejectedCommands(15, 30, list)).toEqual([r1]);
    // 複数通過時は昇順返却
    expect(detectReachedRejectedCommands(0, 75, list)).toEqual([r1, r2]);
    // 逆方向シークは不発フレームちょうどへ着地した時のみ発火
    expect(detectReachedRejectedCommands(40, 20, list)).toEqual([r1]);
    expect(detectReachedRejectedCommands(40, 15, list)).toEqual([]);
  });

  it('formats bilingual (JA/EN) single & multi-item transient warning banners with remaining clock, deficit breakdown, and signature dedupe', () => {
    const loaded = loadBundledDataset();
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;

    const sim = buildTimeline(loaded.data, 'yakuzo_requiem6_sample', 'ja');
    const r1 = makeRejected({ commandId: 'c1', abs_f: 20, available: 1.6, required: 24, deficit: 22.4 });
    const r2 = makeRejected({
      kind: 'chief_energy',
      commandId: 'c2',
      actor: 'chief',
      actionId: 'empower',
      abs_f: 20,
      sub_f: 1,
      resource: 'chief_energy',
      available: 0,
      required: 1,
      deficit: 1,
    });

    const singleJa = buildTransientResourceWarning([r1], sim, 'edit', 'ja');
    expect(singleJa).not.toBeNull();
    expect(singleJa?.headline).toContain('02:28.67');
    expect(singleJa?.headline).toContain('20F');
    expect(singleJa?.headline).toContain('ファルル');
    expect(singleJa?.headline).toContain('不発');
    expect(singleJa?.detail).toContain('1.6');
    expect(singleJa?.detail).toContain('24');
    expect(singleJa?.detail).toContain('-22.4');
    expect(singleJa?.dismissHint).toContain('任意のキー');

    const multiEn = buildTransientResourceWarning([r1, r2], sim, 'playback', 'en');
    expect(multiEn).not.toBeNull();
    expect(multiEn?.extraCount).toBe(1);
    expect(multiEn?.headline).toContain('02:28.67');
    expect(multiEn?.headline).toContain('20F');
    expect(multiEn?.headline).toContain('Falulu');
    expect(multiEn?.headline).toContain('+1 more');
    expect(multiEn?.detail).toContain('1.6');
    expect(multiEn?.detail).toContain('24');
    expect(multiEn?.detail).toContain('-22.4');
    expect(multiEn?.dismissHint).toContain('any key');

    // 重複シグネチャ抑止
    expect(shouldShowTransientWarning(singleJa, null)).toBe(true);
    expect(shouldShowTransientWarning(singleJa, singleJa!.signature)).toBe(false);
    expect(shouldShowTransientWarning(multiEn, singleJa!.signature)).toBe(true);
    expect(shouldShowTransientWarning(null, null)).toBe(false);
  });
});
