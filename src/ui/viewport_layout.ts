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
}

export const MOBILE_CHIEF_HUD_SCALE = 0.56;
export const MOBILE_LEVEL_PRESETS: readonly number[] = [70, 80, 90];
export const MOBILE_SKILL_PRESETS: readonly number[] = [1, 7, 9, 10];
export const MOBILE_SHACKLE_VALUES: readonly number[] = [0, 1, 2, 3, 4, 5];
export const MOBILE_ECB_VALUES: readonly number[] = [0, 1, 2, 3];
export const MOBILE_VIRTUAL_DEF_PRESETS: readonly number[] = [0, 300, 600, 800];
export const MOBILE_VIRTUAL_DEF_STEP = 50;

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
