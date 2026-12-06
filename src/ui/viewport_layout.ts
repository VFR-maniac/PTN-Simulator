// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.
// React/DOM 非依存の純粋ビューポートレイアウト判定＆モバイル操作定数モジュール。

export type ViewportLayoutMode = 'desktop' | 'mobile_landscape' | 'mobile_portrait';

export const DESKTOP_MIN_WIDTH = 1024;
export const DESKTOP_MIN_HEIGHT = 540;

export interface ViewportLayoutSpec {
  mode: ViewportLayoutMode;
  isMobile: boolean;
  isLandscape: boolean;
  isPortrait: boolean;
  showDesktopHeader: boolean;
  showMobileHeader: boolean;
  showMobilePlaybackBar: boolean;
  defaultTimelineVisible: boolean;
  boardCollapsible: boolean;
  preferImeLessControls: boolean;
  chiefHudScale: number;
  chiefHudDockTarget: 'board_overlay' | 'playback_bar';
}

export const MOBILE_CHIEF_HUD_SCALE = 0.56;
export const MOBILE_SEEK_TRACK_INLINE_PADDING_PX = 12;
export const MOBILE_SEEK_THUMB_RADIUS_PX = 9;
export const MOBILE_LEVEL_PRESETS: readonly number[] = [70, 80, 90];
export const MOBILE_SKILL_PRESETS: readonly number[] = [1, 7, 9, 10];
export const MOBILE_SHACKLE_VALUES: readonly number[] = [0, 1, 2, 3, 4, 5];
export const MOBILE_ECB_VALUES: readonly number[] = [0, 1, 2, 3];
export const MOBILE_VIRTUAL_DEF_PRESETS: readonly number[] = [0, 300, 600, 800];
export const MOBILE_VIRTUAL_DEF_STEP = 50;

export interface FullscreenElementLike {
  requestFullscreen?: () => Promise<void> | void;
  webkitRequestFullscreen?: () => Promise<void> | void;
}

export interface FullscreenDocumentLike {
  documentElement?: FullscreenElementLike | null;
  fullscreenElement?: unknown;
  webkitFullscreenElement?: unknown;
  exitFullscreen?: () => Promise<void> | void;
  webkitExitFullscreen?: () => Promise<void> | void;
}

export interface ScreenOrientationLike {
  type?: string;
  lock?: (orientation: 'landscape' | 'portrait' | 'any') => Promise<void> | void;
  unlock?: () => void;
}

export interface FullscreenOrientationEnv {
  doc?: FullscreenDocumentLike | null;
  orientation?: ScreenOrientationLike | null;
}

export interface LandscapeFullscreenEnterResult {
  ok: boolean;
  fullscreenEntered: boolean;
  orientationLocked: boolean;
  unsupported: boolean;
  reason?: 'unsupported' | 'fullscreen_failed' | 'orientation_lock_failed';
}

export interface LandscapeFullscreenExitResult {
  ok: boolean;
  fullscreenExited: boolean;
  orientationUnlocked: boolean;
}

/**
 * ビューポート幅・高さから 3 モード（desktop / mobile_landscape / mobile_portrait）を決定論的に判定する。
 * - desktop: width >= 1024 && height >= 540（既存 3 ペイン・0px レイアウト不変）
 * - mobile_landscape: !desktop && width > height（スマホ横画面・左右 2 ペイン）
 * - mobile_portrait: !desktop && width <= height（スマホ縦画面・上下 2 段）
 */
export function resolveViewportLayoutMode(width: number, height: number): ViewportLayoutMode {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return 'desktop';
  }
  if (width >= DESKTOP_MIN_WIDTH && height >= DESKTOP_MIN_HEIGHT) {
    return 'desktop';
  }
  return width > height ? 'mobile_landscape' : 'mobile_portrait';
}

export function isMobileViewportMode(mode: ViewportLayoutMode): boolean {
  return mode !== 'desktop';
}

export function getViewportLayoutSpec(mode: ViewportLayoutMode): ViewportLayoutSpec {
  const isMobile = mode !== 'desktop';
  const isLandscape = mode === 'mobile_landscape';
  const isPortrait = mode === 'mobile_portrait';
  return {
    mode,
    isMobile,
    isLandscape,
    isPortrait,
    showDesktopHeader: !isMobile,
    showMobileHeader: isMobile,
    showMobilePlaybackBar: isMobile,
    defaultTimelineVisible: !isMobile,
    boardCollapsible: isPortrait,
    preferImeLessControls: isMobile,
    chiefHudScale: isMobile ? MOBILE_CHIEF_HUD_SCALE : 1.0,
    chiefHudDockTarget: isMobile ? 'playback_bar' : 'board_overlay',
  };
}

/**
 * ブラウザ標準 API（ベンダープレフィックス含む）から全画面・画面回転制御環境を安全に取得する。
 * Node.js テスト環境等の DOM 非存在環境でも例外を投げず空オブジェクトを返す。
 */
export function getBrowserFullscreenOrientationEnv(): FullscreenOrientationEnv {
  const doc =
    typeof document !== 'undefined' ? (document as unknown as FullscreenDocumentLike) : null;
  const orientation =
    typeof screen !== 'undefined' && screen && 'orientation' in screen
      ? ((screen as { orientation?: ScreenOrientationLike }).orientation ?? null)
      : null;
  return { doc, orientation };
}

/**
 * 現在フルスクリーン状態であるかを安全に判定する（ベンダープレフィックス対応）。
 */
export function isFullscreenActive(
  env: FullscreenOrientationEnv = getBrowserFullscreenOrientationEnv()
): boolean {
  const doc = env.doc;
  if (!doc) return false;
  return Boolean(doc.fullscreenElement || doc.webkitFullscreenElement);
}

/**
 * ブラウザの全画面化＋横画面ロック（縦ロック端末対応）を安全に試行する純粋オーケストレータ。
 * 1. documentElement.requestFullscreen() / webkitRequestFullscreen() を試行
 * 2. screen.orientation.lock('landscape') を試行
 * いずれも非対応または権限拒否時は例外を握り潰さず構造化結果（unsupported: true）で返却する。
 */
export async function enterLandscapeFullscreen(
  env: FullscreenOrientationEnv = getBrowserFullscreenOrientationEnv()
): Promise<LandscapeFullscreenEnterResult> {
  const docEl = env.doc?.documentElement ?? null;
  const orientation = env.orientation ?? null;

  const hasFullscreenFn = Boolean(
    docEl && (typeof docEl.requestFullscreen === 'function' || typeof docEl.webkitRequestFullscreen === 'function')
  );
  const hasOrientationLockFn = Boolean(orientation && typeof orientation.lock === 'function');

  if (!hasFullscreenFn && !hasOrientationLockFn) {
    return {
      ok: false,
      fullscreenEntered: false,
      orientationLocked: false,
      unsupported: true,
      reason: 'unsupported',
    };
  }

  let fullscreenEntered = isFullscreenActive(env);
  let fullscreenAttemptFailed = false;
  if (!fullscreenEntered && docEl) {
    try {
      if (typeof docEl.requestFullscreen === 'function') {
        await docEl.requestFullscreen();
        fullscreenEntered = true;
      } else if (typeof docEl.webkitRequestFullscreen === 'function') {
        await docEl.webkitRequestFullscreen();
        fullscreenEntered = true;
      }
    } catch {
      fullscreenAttemptFailed = true;
    }
  }

  let orientationLocked = false;
  if (hasOrientationLockFn && orientation?.lock) {
    try {
      await orientation.lock('landscape');
      orientationLocked = true;
    } catch {
      orientationLocked = false;
    }
  }

  if (orientationLocked) {
    return {
      ok: true,
      fullscreenEntered,
      orientationLocked: true,
      unsupported: false,
    };
  }

  if (fullscreenEntered) {
    return {
      ok: false,
      fullscreenEntered: true,
      orientationLocked: false,
      unsupported: true,
      reason: 'orientation_lock_failed',
    };
  }

  return {
    ok: false,
    fullscreenEntered: false,
    orientationLocked: false,
    unsupported: true,
    reason: fullscreenAttemptFailed ? 'fullscreen_failed' : 'unsupported',
  };
}

/**
 * 画面回転ロックのみを安全に解除する（OS 戻るボタン等で全画面解除された際の後始末にも使用）。
 */
export function safeUnlockScreenOrientation(
  env: FullscreenOrientationEnv = getBrowserFullscreenOrientationEnv()
): boolean {
  const orientation = env.orientation ?? null;
  if (!orientation || typeof orientation.unlock !== 'function') {
    return false;
  }
  try {
    orientation.unlock();
    return true;
  } catch {
    return false;
  }
}

/**
 * 横画面ロック解除および全画面解除を安全に実行する。
 */
export async function exitLandscapeFullscreen(
  env: FullscreenOrientationEnv = getBrowserFullscreenOrientationEnv()
): Promise<LandscapeFullscreenExitResult> {
  const orientationUnlocked = safeUnlockScreenOrientation(env);

  let fullscreenExited = false;
  const doc = env.doc ?? null;
  if (doc && isFullscreenActive(env)) {
    try {
      if (typeof doc.exitFullscreen === 'function') {
        await doc.exitFullscreen();
        fullscreenExited = true;
      } else if (typeof doc.webkitExitFullscreen === 'function') {
        await doc.webkitExitFullscreen();
        fullscreenExited = true;
      }
    } catch {
      fullscreenExited = false;
    }
  }

  return {
    ok: true,
    fullscreenExited,
    orientationUnlocked,
  };
}

/**
 * モバイル IME レス操作向けの仮想敵 DEF/MDF 増減純粋ヘルパ（0〜9999 にクランプ）。
 */
export function stepVirtualDefenseValue(current: number | null, delta: number): number {
  const base = current ?? 0;
  const next = Math.round(base + delta);
  return Math.max(0, Math.min(9999, next));
}

export function clampRosterLevel(level: number): number {
  return Math.max(1, Math.min(90, Math.round(level)));
}

export function clampSkillLevel(level: number): number {
  return Math.max(1, Math.min(10, Math.round(level)));
}
