// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { describe, expect, it } from 'vitest';
import {
  computeTooltipPosition,
  normalizeTooltipContent,
} from '../../src/ui/view_helpers.ts';

describe('Custom tooltip positioning and content normalization (src/ui/view_helpers.ts)', () => {
  it('places tooltip cleanly at default bottom-right offset when inside viewport', () => {
    const pos = computeTooltipPosition({
      pointerX: 240,
      pointerY: 180,
      tooltipWidth: 260,
      tooltipHeight: 90,
      viewportW: 1280,
      viewportH: 720,
      offsetX: 14,
      offsetY: 16,
      margin: 10,
    });

    expect(pos.flippedX).toBe(false);
    expect(pos.flippedY).toBe(false);
    expect(pos.left).toBe(254);
    expect(pos.top).toBe(196);
    expect(pos.left).toBeGreaterThanOrEqual(0);
    expect(pos.left + 260).toBeLessThanOrEqual(1280);
    expect(pos.top).toBeGreaterThanOrEqual(0);
    expect(pos.top + 90).toBeLessThanOrEqual(720);
  });

  it('flips horizontally to the left side when overflowing the right viewport edge', () => {
    const pos = computeTooltipPosition({
      pointerX: 1180,
      pointerY: 200,
      tooltipWidth: 260,
      tooltipHeight: 90,
      viewportW: 1280,
      viewportH: 720,
      offsetX: 14,
      offsetY: 16,
      margin: 10,
    });

    expect(pos.flippedX).toBe(true);
    expect(pos.flippedY).toBe(false);
    expect(pos.left).toBe(1180 - 14 - 260);
    expect(pos.top).toBe(216);
    expect(pos.left).toBeGreaterThanOrEqual(10);
    expect(pos.left + 260).toBeLessThanOrEqual(1270);
  });

  it('flips vertically upward when overflowing the bottom viewport edge (e.g. timeline bottom)', () => {
    const pos = computeTooltipPosition({
      pointerX: 300,
      pointerY: 690,
      tooltipWidth: 260,
      tooltipHeight: 110,
      viewportW: 1280,
      viewportH: 720,
      offsetX: 14,
      offsetY: 16,
      margin: 10,
    });

    expect(pos.flippedX).toBe(false);
    expect(pos.flippedY).toBe(true);
    expect(pos.left).toBe(314);
    expect(pos.top).toBe(690 - 16 - 110);
    expect(pos.top).toBeGreaterThanOrEqual(10);
    expect(pos.top + 110).toBeLessThanOrEqual(710);
  });

  it('flips both horizontally and vertically simultaneously at the bottom-right corner', () => {
    const pos = computeTooltipPosition({
      pointerX: 1255,
      pointerY: 705,
      tooltipWidth: 300,
      tooltipHeight: 120,
      viewportW: 1280,
      viewportH: 720,
      offsetX: 14,
      offsetY: 16,
      margin: 10,
    });

    expect(pos.flippedX).toBe(true);
    expect(pos.flippedY).toBe(true);
    expect(pos.left).toBe(1255 - 14 - 300);
    expect(pos.top).toBe(705 - 16 - 120);
    expect(pos.left).toBeGreaterThanOrEqual(0);
    expect(pos.left + 300).toBeLessThanOrEqual(1280);
    expect(pos.top).toBeGreaterThanOrEqual(0);
    expect(pos.top + 120).toBeLessThanOrEqual(720);
  });

  it('clamps strictly within all 4 viewport edges even on extreme narrow viewports', () => {
    const narrowCases = [
      { pointerX: 150, pointerY: 60, tooltipWidth: 280, tooltipHeight: 100, viewportW: 300, viewportH: 110 },
      { pointerX: 4, pointerY: 4, tooltipWidth: 298, tooltipHeight: 108, viewportW: 300, viewportH: 110 },
      { pointerX: 299, pointerY: 109, tooltipWidth: 300, tooltipHeight: 110, viewportW: 300, viewportH: 110 },
      { pointerX: -20, pointerY: -20, tooltipWidth: 220, tooltipHeight: 80, viewportW: 320, viewportH: 180 },
    ];

    for (const c of narrowCases) {
      const pos = computeTooltipPosition({
        ...c,
        offsetX: 14,
        offsetY: 16,
        margin: 10,
      });

      expect(pos.left).toBeGreaterThanOrEqual(0);
      expect(pos.left + c.tooltipWidth).toBeLessThanOrEqual(c.viewportW);
      expect(pos.top).toBeGreaterThanOrEqual(0);
      expect(pos.top + c.tooltipHeight).toBeLessThanOrEqual(c.viewportH);
    }
  });

  it('supports keyboard focus anchorRect positioning with automatic edge flipping', () => {
    const pos = computeTooltipPosition({
      pointerX: 0,
      pointerY: 0,
      tooltipWidth: 240,
      tooltipHeight: 80,
      viewportW: 1280,
      viewportH: 720,
      anchorRect: { left: 1160, top: 670, right: 1260, bottom: 704 },
      margin: 10,
    });

    expect(pos.flippedX).toBe(true);
    expect(pos.flippedY).toBe(true);
    expect(pos.left).toBe(1260 - 240);
    expect(pos.top).toBe(670 - 8 - 80);
    expect(pos.left).toBeGreaterThanOrEqual(0);
    expect(pos.left + 240).toBeLessThanOrEqual(1280);
    expect(pos.top).toBeGreaterThanOrEqual(0);
    expect(pos.top + 80).toBeLessThanOrEqual(720);
  });

  it('normalizes multi-line strings and structured TooltipContent cleanly', () => {
    const multi = normalizeTooltipContent('見出し行\n詳細1\n\n詳細2');
    expect(multi.title).toBe('見出し行');
    expect(multi.lines).toEqual(['詳細1', '詳細2']);

    const single = normalizeTooltipContent('単一行ツールチップ');
    expect(single.title).toBe('単一行ツールチップ');
    expect(single.lines).toBeUndefined();

    const structured = normalizeTooltipContent({
      title: '必殺4 #1',
      badge: 'DMG',
      lines: ['  倍率: ×38.55  ', '', '発動元: 72F (+24F)'],
      accent: 'dmg',
    });
    expect(structured.title).toBe('必殺4 #1');
    expect(structured.badge).toBe('DMG');
    expect(structured.lines).toEqual(['倍率: ×38.55', '発動元: 72F (+24F)']);
    expect(structured.accent).toBe('dmg');
  });
});
