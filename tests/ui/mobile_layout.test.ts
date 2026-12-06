// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { describe, expect, it } from 'vitest';
import headerBarSource from '../../src/ui/HeaderBar.tsx?raw';
import inspectorPaneSource from '../../src/ui/InspectorPane.tsx?raw';
import mobileMenuSheetSource from '../../src/ui/MobileMenuSheet.tsx?raw';
import mobilePlaybackBarSource from '../../src/ui/MobilePlaybackBar.tsx?raw';
import tacticalBoardSource from '../../src/ui/TacticalBoard.tsx?raw';
import {
  computeChiefPotestasHudLayout,
  computeMobileDockChiefHudGeometry,
  computeOverlimitArcGeometry,
  doCircularAngleRangesOverlap,
  getOverlimitBuffBadgeGeometry,
  resolveChiefPotestasDockTarget,
} from '../../src/ui/board_hud.ts';
import {
  BOARD_CELL_SIZE,
  BOARD_PAD_BOTTOM,
  BOARD_PAD_TOP,
  BOARD_PAD_X,
} from '../../src/ui/view_helpers.ts';
import {
  clampRosterLevel,
  clampSkillLevel,
  DESKTOP_MIN_HEIGHT,
  DESKTOP_MIN_WIDTH,
  enterLandscapeFullscreen,
  exitLandscapeFullscreen,
  getViewportLayoutSpec,
  isFullscreenActive,
  isMobileViewportMode,
  MOBILE_CHIEF_HUD_SCALE,
  MOBILE_SEEK_THUMB_RADIUS_PX,
  MOBILE_SEEK_TRACK_INLINE_PADDING_PX,
  MOBILE_VIRTUAL_DEF_PRESETS,
  MOBILE_VIRTUAL_DEF_STEP,
  resolveViewportLayoutMode,
  safeUnlockScreenOrientation,
  stepVirtualDefenseValue,
  type FullscreenOrientationEnv,
} from '../../src/ui/viewport_layout.ts';

describe('Viewport 3-mode layout resolver & mobile helpers (src/ui/viewport_layout.ts)', () => {
  it('resolves desktop, mobile_landscape, and mobile_portrait across exact boundary dimensions', () => {
    // Desktop (>= 1024 x >= 540)
    expect(resolveViewportLayoutMode(1920, 1080)).toBe('desktop');
    expect(resolveViewportLayoutMode(3840, 2160)).toBe('desktop');
    expect(resolveViewportLayoutMode(DESKTOP_MIN_WIDTH, DESKTOP_MIN_HEIGHT)).toBe('desktop');
    expect(resolveViewportLayoutMode(1280, 720)).toBe('desktop');

    // Mobile landscape (!desktop && width > height)
    expect(resolveViewportLayoutMode(800, 360)).toBe('mobile_landscape');
    expect(resolveViewportLayoutMode(844, 390)).toBe('mobile_landscape');
    expect(resolveViewportLayoutMode(915, 412)).toBe('mobile_landscape');
    expect(resolveViewportLayoutMode(1023, 540)).toBe('mobile_landscape');
    expect(resolveViewportLayoutMode(1024, 539)).toBe('mobile_landscape');

    // Mobile portrait (!desktop && width <= height)
    expect(resolveViewportLayoutMode(320, 568)).toBe('mobile_portrait');
    expect(resolveViewportLayoutMode(360, 800)).toBe('mobile_portrait');
    expect(resolveViewportLayoutMode(390, 844)).toBe('mobile_portrait');
    expect(resolveViewportLayoutMode(412, 915)).toBe('mobile_portrait');
    expect(resolveViewportLayoutMode(540, 540)).toBe('mobile_portrait');
    expect(resolveViewportLayoutMode(768, 1024)).toBe('mobile_portrait');

    // Invalid / non-positive dimensions fallback safely to desktop
    expect(resolveViewportLayoutMode(0, 0)).toBe('desktop');
    expect(resolveViewportLayoutMode(-100, 500)).toBe('desktop');
    expect(resolveViewportLayoutMode(Number.NaN, 800)).toBe('desktop');
  });

  it('returns consistent layout specs for each viewport mode', () => {
    const desktopSpec = getViewportLayoutSpec('desktop');
    expect(isMobileViewportMode('desktop')).toBe(false);
    expect(desktopSpec.isMobile).toBe(false);
    expect(desktopSpec.showDesktopHeader).toBe(true);
    expect(desktopSpec.showMobileHeader).toBe(false);
    expect(desktopSpec.showMobilePlaybackBar).toBe(false);
    expect(desktopSpec.defaultTimelineVisible).toBe(true);
    expect(desktopSpec.boardCollapsible).toBe(false);
    expect(desktopSpec.preferImeLessControls).toBe(false);
    expect(desktopSpec.chiefHudScale).toBe(1.0);
    expect(desktopSpec.chiefHudDockTarget).toBe('board_overlay');

    const landscapeSpec = getViewportLayoutSpec('mobile_landscape');
    expect(isMobileViewportMode('mobile_landscape')).toBe(true);
    expect(landscapeSpec.isMobile).toBe(true);
    expect(landscapeSpec.isLandscape).toBe(true);
    expect(landscapeSpec.isPortrait).toBe(false);
    expect(landscapeSpec.showMobileHeader).toBe(true);
    expect(landscapeSpec.showMobilePlaybackBar).toBe(true);
    expect(landscapeSpec.defaultTimelineVisible).toBe(false);
    expect(landscapeSpec.boardCollapsible).toBe(false);
    expect(landscapeSpec.preferImeLessControls).toBe(true);
    expect(landscapeSpec.chiefHudScale).toBe(MOBILE_CHIEF_HUD_SCALE);
    expect(landscapeSpec.chiefHudDockTarget).toBe('playback_bar');

    const portraitSpec = getViewportLayoutSpec('mobile_portrait');
    expect(isMobileViewportMode('mobile_portrait')).toBe(true);
    expect(portraitSpec.isMobile).toBe(true);
    expect(portraitSpec.isPortrait).toBe(true);
    expect(portraitSpec.isLandscape).toBe(false);
    expect(portraitSpec.showMobileHeader).toBe(true);
    expect(portraitSpec.showMobilePlaybackBar).toBe(true);
    expect(portraitSpec.defaultTimelineVisible).toBe(false);
    expect(portraitSpec.boardCollapsible).toBe(true);
    expect(portraitSpec.preferImeLessControls).toBe(true);
    expect(portraitSpec.chiefHudScale).toBe(MOBILE_CHIEF_HUD_SCALE);
    expect(portraitSpec.chiefHudDockTarget).toBe('playback_bar');
  });

  it('clamps IME-less stepper helpers cleanly for virtual DEF/MDF, unit level, and skill levels', () => {
    expect(MOBILE_VIRTUAL_DEF_PRESETS).toEqual([0, 300, 600, 800]);
    expect(stepVirtualDefenseValue(null, MOBILE_VIRTUAL_DEF_STEP)).toBe(50);
    expect(stepVirtualDefenseValue(null, -MOBILE_VIRTUAL_DEF_STEP)).toBe(0);
    expect(stepVirtualDefenseValue(300, 50)).toBe(350);
    expect(stepVirtualDefenseValue(300, -50)).toBe(250);
    expect(stepVirtualDefenseValue(25, -50)).toBe(0);
    expect(stepVirtualDefenseValue(9980, 50)).toBe(9999);

    expect(clampRosterLevel(0)).toBe(1);
    expect(clampRosterLevel(70)).toBe(70);
    expect(clampRosterLevel(95)).toBe(90);

    expect(clampSkillLevel(0)).toBe(1);
    expect(clampSkillLevel(7)).toBe(7);
    expect(clampSkillLevel(15)).toBe(10);
  });

  it('keeps Chief Potestas HUD anchored in bottom-right of board container at mobile compact scale without arc/badge overlap', () => {
    const svgW = BOARD_PAD_X * 2 + 8 * BOARD_CELL_SIZE;
    const svgH = BOARD_PAD_TOP + 5 * BOARD_CELL_SIZE + BOARD_PAD_BOTTOM;

    const computeForWrap = (wrapW: number, wrapH: number) => {
      const scale = Math.min(wrapW / svgW, wrapH / svgH);
      return computeChiefPotestasHudLayout({
        wrapW,
        wrapH,
        offsetX: (wrapW - svgW * scale) / 2,
        offsetY: (wrapH - svgH * scale) / 2,
        scale,
        cols: 8,
        rows: 5,
        cellSize: BOARD_CELL_SIZE,
        padX: BOARD_PAD_X,
        padTop: BOARD_PAD_TOP,
        uiScale: 1.0,
        hudScale: MOBILE_CHIEF_HUD_SCALE,
      });
    };

    const landscapeBoardHud = computeForWrap(500, 270);
    expect(landscapeBoardHud.coreDiameterPx).toBeGreaterThanOrEqual(52);
    expect(landscapeBoardHud.coreDiameterPx).toBeLessThanOrEqual(60);
    expect(landscapeBoardHud.left).toBeGreaterThanOrEqual(0);
    expect(landscapeBoardHud.top).toBeGreaterThanOrEqual(0);
    expect(landscapeBoardHud.left + landscapeBoardHud.width).toBeLessThanOrEqual(500);
    expect(landscapeBoardHud.top + landscapeBoardHud.height).toBeLessThanOrEqual(270);

    const portraitBoardHud = computeForWrap(390, 230);
    expect(portraitBoardHud.coreDiameterPx).toBeGreaterThanOrEqual(52);
    expect(portraitBoardHud.coreDiameterPx).toBeLessThanOrEqual(60);
    expect(portraitBoardHud.left).toBeGreaterThanOrEqual(0);
    expect(portraitBoardHud.top).toBeGreaterThanOrEqual(0);
    expect(portraitBoardHud.left + portraitBoardHud.width).toBeLessThanOrEqual(390);
    expect(portraitBoardHud.top + portraitBoardHud.height).toBeLessThanOrEqual(230);

    // 360x800 縦画面・800x360 横画面・320px 狭小画面での 4 辺内包クランプ検証
    for (const [w, h] of [
      [360, 220],
      [320, 180],
      [472, 190],
      [360, 120],
    ] as const) {
      const hud = computeForWrap(w, h);
      expect(hud.left).toBeGreaterThanOrEqual(0);
      expect(hud.top).toBeGreaterThanOrEqual(0);
      expect(hud.left + hud.width).toBeLessThanOrEqual(w);
      expect(hud.top + hud.height).toBeLessThanOrEqual(h);
    }

    const arc = computeOverlimitArcGeometry(1.0);
    const badge = getOverlimitBuffBadgeGeometry();
    expect(
      doCircularAngleRangesOverlap(
        arc.startAngleDeg,
        arc.endAngleDeg,
        badge.occupiedStartAngleDeg,
        badge.occupiedEndAngleDeg
      )
    ).toBe(false);
  });

  it('locks mobile CSS overflow containment, portrait board-first ordering, and real DOM class alignment', async () => {
    const fsModuleId = 'node:fs';
    const fs = (await import(/* @vite-ignore */ fsModuleId)) as {
      readFileSync: (path: URL, encoding: 'utf8') => string;
    };
    const stylesCss = fs.readFileSync(new URL('../../src/ui/styles.css', import.meta.url), 'utf8');

    // 1. 実際の TSX コンポーネントのルートクラス名がモバイル CSS セレクタと 1:1 一致すること（死んだセレクタ再発防止）
    expect(inspectorPaneSource).toContain('className="pane pane-inspector"');
    expect(inspectorPaneSource).toContain('className="tab-bar"');
    expect(tacticalBoardSource).toContain('className="pane pane-board"');

    // 2. .app-shell.is-mobile-viewport の厳格幅封じ込め（minmax(0, 1fr) / min-width: 0 / overflow-x: clip）
    const mobileRootMatch = stylesCss.match(/\.app-shell\.is-mobile-viewport\s*\{[^}]*\}/);
    expect(mobileRootMatch).not.toBeNull();
    const mobileRootRule = mobileRootMatch![0];
    expect(mobileRootRule).toContain('grid-template-columns: minmax(0, 1fr)');
    expect(mobileRootRule).toContain('min-width: 0');
    expect(mobileRootRule).toContain('overflow-x: clip');
    expect(mobileRootRule).toContain('max-width: 100%');

    // 3. モバイル 1 行ヘッダのチャート選択セレクトが 360px 幅で省略縮小すること
    const mobileSelectMatch = stylesCss.match(/\.mobile-chart-select\s*\{[^}]*\}/);
    expect(mobileSelectMatch).not.toBeNull();
    const mobileSelectRule = mobileSelectMatch![0];
    expect(mobileSelectRule).toContain('flex: 1 1 0');
    expect(mobileSelectRule).toContain('width: 0');
    expect(mobileSelectRule).toContain('min-width: 0');
    expect(mobileSelectRule).toContain('text-overflow: ellipsis');

    // 4. 縦画面（mobile_portrait）で盤面カラムが上 (order: 1)・インスペクタが下 (order: 2) に固定されること
    const portraitBoardOrderMatch = stylesCss.match(
      /\.app-shell\.viewport-mobile_portrait\s+\.middle-panes\s*>\s*\.mobile-board-column\s*\{[^}]*\}/
    );
    const portraitInspectorOrderMatch = stylesCss.match(
      /\.app-shell\.viewport-mobile_portrait\s+\.middle-panes\s*>\s*\.pane-inspector\s*\{[^}]*\}/
    );
    expect(portraitBoardOrderMatch).not.toBeNull();
    expect(portraitInspectorOrderMatch).not.toBeNull();
    expect(portraitBoardOrderMatch![0]).toContain('order: 1');
    expect(portraitInspectorOrderMatch![0]).toContain('order: 2');

    // 5. 盤面 SVG 縮小・再生バー右端 2 カラム局長権能ドック・シークバー左右余白・メニュー文字溢れ防止・重複トグル排除
    expect(stylesCss).toContain('.app-shell.viewport-mobile_portrait .pane-board .board-svg');
    expect(stylesCss).toContain('.mobile-dock-overlimit-svg');
    expect(stylesCss).toContain('.app-shell.is-mobile-viewport .tab-bar');
    expect(stylesCss).toContain('.app-shell.is-mobile-viewport .log-row');
    expect(stylesCss).toContain('.app-shell.is-mobile-viewport .log-time-col');
    expect(stylesCss).toContain('.app-shell.is-mobile-viewport .log-time-sub');
    expect(stylesCss).toContain('.app-shell.is-mobile-viewport .easy-replay-row');
    expect(stylesCss).toContain('.app-shell.is-mobile-viewport .easy-replay-body');
    expect(stylesCss).toContain('.app-shell.is-mobile-viewport .easy-replay-note-col');
    expect(stylesCss).toContain('.app-shell.is-mobile-viewport .editor-memo-row');
    expect(stylesCss).not.toContain('.inspector-pane');
    expect(stylesCss).not.toContain('.board-pane');
    expect(stylesCss).not.toContain('.inspector-tabs');

    // 6. MobilePlaybackBar の 2 カラム構成（minmax(0, 1fr) auto, gap: 8px）とシークバー左右余白（>= サム半径 9px）
    const playbackBarMatch = stylesCss.match(/^\.mobile-playback-bar\s*\{[^}]*\}/m);
    expect(playbackBarMatch).not.toBeNull();
    expect(playbackBarMatch![0]).toContain('display: grid');
    expect(playbackBarMatch![0]).toContain('grid-template-columns: minmax(0, 1fr) auto');
    expect(playbackBarMatch![0]).toContain('align-items: center');
    expect(playbackBarMatch![0]).toContain('gap: 8px');

    const seekTrackMatch = stylesCss.match(/^\.mobile-seek-track\s*\{[^}]*\}/m);
    expect(seekTrackMatch).not.toBeNull();
    expect(seekTrackMatch![0]).toContain(`padding-inline: ${MOBILE_SEEK_TRACK_INLINE_PADDING_PX}px`);
    expect(seekTrackMatch![0]).toContain('box-sizing: border-box');
    expect(MOBILE_SEEK_TRACK_INLINE_PADDING_PX).toBeGreaterThanOrEqual(MOBILE_SEEK_THUMB_RADIUS_PX);

    // 7. モバイルでは盤面オーバーレイ局長権能を非表示化し、MobilePlaybackBar 右端スロットへ配置すること
    expect(tacticalBoardSource).toContain("resolveChiefPotestasDockTarget(isMobileViewport) === 'board_overlay'");
    expect(mobilePlaybackBarSource).toContain('mobile-playback-chief-slot');
    expect(mobilePlaybackBarSource).toContain('resolveChiefPotestasHudModel');

    // 8. ヘッダ重複 ▲ トグル削除 ＆ 横画面切替ボタン（useTooltip 付き・ネイティブ title 禁止・>= 34px）
    expect(headerBarSource).not.toContain('mobile-board-toggle-pill');
    expect(headerBarSource).not.toContain('onToggleBoardCollapsed');
    expect(headerBarSource).toContain('mobile-landscape-toggle-btn');
    const landscapeBtnMatch = stylesCss.match(/\.mobile-landscape-toggle-btn\s*\{[^}]*\}/);
    expect(landscapeBtnMatch).not.toBeNull();
    expect(landscapeBtnMatch![0]).toContain('min-width: 34px');
    expect(landscapeBtnMatch![0]).toContain('min-height: 34px');

    // 9. MobileMenuSheet から ⌨ 操作キー・(D&D可) を除外し、全ボタン溢れ防止＆免責フッターを保証
    expect(mobileMenuSheetSource).not.toContain('onOpenShortcutHelp');
    expect(mobileMenuSheetSource).not.toContain("t('header.shortcutBtn')");
    expect(mobileMenuSheetSource).not.toContain("t('header.uploadBtn')");
    expect(mobileMenuSheetSource).toContain("t('mobile.fileLoadYamlBtn')");
    expect(mobileMenuSheetSource).toContain('mobile-menu-footer');
    expect(mobileMenuSheetSource).toContain('onToggleLandscapeFullscreen');

    const menuBtnRuleMatch = stylesCss.match(
      /\.mobile-menu-drawer\s+\.mobile-tap-btn,\s*\.mobile-menu-drawer\s+\.mobile-chip-btn\s*\{[^}]*\}/
    );
    expect(menuBtnRuleMatch).not.toBeNull();
    expect(menuBtnRuleMatch![0]).toContain('min-width: 0');
    expect(menuBtnRuleMatch![0]).toContain('overflow: hidden');
    expect(menuBtnRuleMatch![0]).toContain('text-overflow: ellipsis');
    expect(menuBtnRuleMatch![0]).toContain('white-space: nowrap');
  });

  it('docks Chief Potestas HUD into MobilePlaybackBar on mobile with 0px board overlap and non-overlapping arc/badge geometry', () => {
    expect(resolveChiefPotestasDockTarget(false)).toBe('board_overlay');
    expect(resolveChiefPotestasDockTarget(true)).toBe('playback_bar');

    const geo = computeMobileDockChiefHudGeometry();
    expect(geo.overlapsBoardTiles).toBe(false);
    expect(geo.slotWidthPx).toBeGreaterThanOrEqual(64);
    expect(geo.slotWidthPx).toBeLessThanOrEqual(72);
    expect(geo.orbDiameterPx).toBeGreaterThanOrEqual(48);
    expect(geo.orbDiameterPx).toBeLessThanOrEqual(54);
    expect(geo.arcAndBadgeOverlap).toBe(false);
    expect(geo.fitsInSlotWidth).toBe(true);
    expect(geo.fitsInSlotHeight).toBe(true);
    expect(geo.egBarTopRelativeToOrbBottomPx).toBeGreaterThan(geo.badgeBottomRelativeToOrbBottomPx);
  });

  it('handles landscape fullscreen enter, exit, vendor prefix, and unsupported browser fallbacks safely', async () => {
    // 1. 正常成功経路（Android Chrome 等: requestFullscreen -> screen.orientation.lock('landscape')）
    const callOrder: string[] = [];
    let fsEl: object | null = null;
    const supportedEnv: FullscreenOrientationEnv = {
      doc: {
        get fullscreenElement() {
          return fsEl;
        },
        documentElement: {
          requestFullscreen: async () => {
            callOrder.push('requestFullscreen');
            fsEl = {};
          },
        },
        exitFullscreen: async () => {
          callOrder.push('exitFullscreen');
          fsEl = null;
        },
      },
      orientation: {
        type: 'portrait-primary',
        lock: async (mode) => {
          callOrder.push(`lock:${mode}`);
        },
        unlock: () => {
          callOrder.push('unlock');
        },
      },
    };

    expect(isFullscreenActive(supportedEnv)).toBe(false);
    const enterRes = await enterLandscapeFullscreen(supportedEnv);
    expect(enterRes).toEqual({
      ok: true,
      fullscreenEntered: true,
      orientationLocked: true,
      unsupported: false,
    });
    expect(isFullscreenActive(supportedEnv)).toBe(true);
    expect(callOrder).toEqual(['requestFullscreen', 'lock:landscape']);

    const exitRes = await exitLandscapeFullscreen(supportedEnv);
    expect(exitRes).toEqual({
      ok: true,
      fullscreenExited: true,
      orientationUnlocked: true,
    });
    expect(isFullscreenActive(supportedEnv)).toBe(false);
    expect(callOrder).toEqual(['requestFullscreen', 'lock:landscape', 'unlock', 'exitFullscreen']);

    // 2. ベンダープレフィックス経路（webkitRequestFullscreen / webkitExitFullscreen）
    let webkitFsEl: object | null = null;
    const webkitEnv: FullscreenOrientationEnv = {
      doc: {
        get webkitFullscreenElement() {
          return webkitFsEl;
        },
        documentElement: {
          webkitRequestFullscreen: async () => {
            webkitFsEl = {};
          },
        },
        webkitExitFullscreen: async () => {
          webkitFsEl = null;
        },
      },
      orientation: {
        lock: async () => {},
        unlock: () => {},
      },
    };
    const webkitEnter = await enterLandscapeFullscreen(webkitEnv);
    expect(webkitEnter.ok).toBe(true);
    expect(webkitEnter.fullscreenEntered).toBe(true);
    expect(isFullscreenActive(webkitEnv)).toBe(true);
    const webkitExit = await exitLandscapeFullscreen(webkitEnv);
    expect(webkitExit.fullscreenExited).toBe(true);
    expect(isFullscreenActive(webkitEnv)).toBe(false);

    // 3. 非対応ブラウザ安全フォールバック（iOS Safari 等: requestFullscreen / orientation.lock 非対応）
    const iosEnv: FullscreenOrientationEnv = {
      doc: {
        documentElement: {},
      },
      orientation: null,
    };
    const iosEnter = await enterLandscapeFullscreen(iosEnv);
    expect(iosEnter.ok).toBe(false);
    expect(iosEnter.unsupported).toBe(true);
    expect(iosEnter.reason).toBe('unsupported');
    expect(safeUnlockScreenOrientation(iosEnv)).toBe(false);

    // 4. 例外／権限拒否時の安全キャッチ（NotSupportedError 等）
    const rejectedEnv: FullscreenOrientationEnv = {
      doc: {
        fullscreenElement: null,
        documentElement: {
          requestFullscreen: async () => {},
        },
      },
      orientation: {
        lock: async () => {
          throw new Error('NotSupportedError');
        },
        unlock: () => {
          throw new Error('unlock failed');
        },
      },
    };
    const rejEnter = await enterLandscapeFullscreen(rejectedEnv);
    expect(rejEnter.ok).toBe(false);
    expect(rejEnter.fullscreenEntered).toBe(true);
    expect(rejEnter.orientationLocked).toBe(false);
    expect(rejEnter.unsupported).toBe(true);
    expect(rejEnter.reason).toBe('orientation_lock_failed');
    expect(safeUnlockScreenOrientation(rejectedEnv)).toBe(false);
  });
});
