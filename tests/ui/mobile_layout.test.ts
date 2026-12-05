// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { describe, expect, it } from 'vitest';
import {
  computeChiefPotestasHudLayout,
  computeOverlimitArcGeometry,
  doCircularAngleRangesOverlap,
  getOverlimitBuffBadgeGeometry,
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
  getViewportLayoutSpec,
  isMobileViewportMode,
  MOBILE_CHIEF_HUD_SCALE,
  MOBILE_VIRTUAL_DEF_PRESETS,
  MOBILE_VIRTUAL_DEF_STEP,
  resolveViewportLayoutMode,
  stepVirtualDefenseValue,
} from '../../src/ui/viewport_layout.ts';

describe('Viewport 3-mode layout resolver & mobile helpers (src/ui/viewport_layout.ts)', () => {
  it('resolves desktop, mobile_landscape, and mobile_portrait across exact boundary dimensions', () => {
    // Desktop (>= 1024 x >= 540)
    expect(resolveViewportLayoutMode(1920, 1080)).toBe('desktop');
    expect(resolveViewportLayoutMode(3840, 2160)).toBe('desktop');
    expect(resolveViewportLayoutMode(DESKTOP_MIN_WIDTH, DESKTOP_MIN_HEIGHT)).toBe('desktop');
    expect(resolveViewportLayoutMode(1280, 720)).toBe('desktop');

    // Mobile landscape (!desktop && width > height)
    expect(resolveViewportLayoutMode(844, 390)).toBe('mobile_landscape');
    expect(resolveViewportLayoutMode(915, 412)).toBe('mobile_landscape');
    expect(resolveViewportLayoutMode(1023, 540)).toBe('mobile_landscape');
    expect(resolveViewportLayoutMode(1024, 539)).toBe('mobile_landscape');

    // Mobile portrait (!desktop && width <= height)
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
});
