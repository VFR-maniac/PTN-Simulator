// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { describe, expect, it } from 'vitest';
import type { BoardPopupInput, BoardRect, TimelinePin, UiScale } from '../../src/ui/types.ts';
import {
  BOARD_ALLY_MIN_TOP_Y,
  BOARD_PAD_TOP,
  chooseTickSteps,
  computeAllyBadgeStackLayout,
  computeBoardUnitPopupPosition,
  cycleUiScale,
  DEFAULT_UI_SCALE,
  estimatePinTextWidthPx,
  formatUiScalePercent,
  getTimelineHeaderWidth,
  layoutBoardPopups,
  layoutTimelinePins,
  loadUiScale,
  normalizeUiScale,
  rectsOverlap,
  resolveBoardTileVisualMeta,
  saveUiScale,
  summarizeStageTileAttributes,
  UI_SCALE_PRESETS,
  UI_SCALE_STORAGE_KEY,
  type StorageLike,
} from '../../src/ui/view_helpers.ts';

function createMemoryStorage(initial?: Record<string, string>): StorageLike {
  const store = new Map<string, string>(Object.entries(initial ?? {}));
  return {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => {
      store.set(key, value);
    },
  };
}

describe('UI display scale helpers (src/ui/view_helpers.ts)', () => {
  it('cycles through 100% -> 115% -> 130% -> 100% and formats percentage labels', () => {
    expect(UI_SCALE_PRESETS).toEqual([1.0, 1.15, 1.3]);
    expect(cycleUiScale(1.0)).toBe(1.15);
    expect(cycleUiScale(1.15)).toBe(1.3);
    expect(cycleUiScale(1.3)).toBe(1.0);

    expect(formatUiScalePercent(1.0)).toBe('100%');
    expect(formatUiScalePercent(1.15)).toBe('115%');
    expect(formatUiScalePercent(1.3)).toBe('130%');
    expect(getTimelineHeaderWidth(1.0)).toBe(176);
    expect(getTimelineHeaderWidth(1.3)).toBe(Math.round(176 * 1.3));
  });

  it('normalizes valid values and safely falls back to 1.0 on invalid, corrupted, or unavailable storage', () => {
    expect(normalizeUiScale(1)).toBe(1.0);
    expect(normalizeUiScale('1.15')).toBe(1.15);
    expect(normalizeUiScale(' 1.3 ')).toBe(1.3);

    // 破損値・未知値・非数値はいずれも例外なく既定値 1.0 へフォールバック
    for (const invalid of [null, undefined, '', '   ', 'abc', '2.0', '0.5', NaN, Infinity, -1, {}]) {
      expect(normalizeUiScale(invalid)).toBe(DEFAULT_UI_SCALE);
    }

    // 正常な保存・読み込みラウンドトリップ
    const mem = createMemoryStorage();
    expect(saveUiScale(1.15, mem)).toBe(true);
    expect(mem.getItem(UI_SCALE_STORAGE_KEY)).toBe('1.15');
    expect(loadUiScale(mem)).toBe(1.15);

    // 破損文字列が入っている場合も安全フォールバック
    const corrupted = createMemoryStorage({ [UI_SCALE_STORAGE_KEY]: '{corrupt_json' });
    expect(loadUiScale(corrupted)).toBe(1.0);

    // ストレージ未提供（null）および例外送出ストレージでもクラッシュしない
    expect(loadUiScale(null)).toBe(1.0);
    expect(saveUiScale(1.3, null)).toBe(false);

    const throwingStorage: StorageLike = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    };
    expect(loadUiScale(throwingStorage)).toBe(1.0);
    expect(saveUiScale(1.3, throwingStorage)).toBe(false);
  });
});

describe('Board popup collision avoidance (layoutBoardPopups)', () => {
  const viewport = { width: 652, height: 430, margin: 4 };

  it('prevents popup-to-popup and popup-to-badge overlap when 2x2 boss and 1x1 mob overlap', () => {
    // 8x5 盤面 (CELL=74, PAD=30): boss_yakuzo (2x2 at 6,1) と mob_1 (1x1 at 6.21,2) の同時着弾再現
    const bossRect: BoardRect = { x: 479, y: 109, width: 138, height: 138 };
    const mobRect: BoardRect = { x: 494.5, y: 183, width: 64, height: 64 };

    // 全出現敵の重要バッジ領域（名前・コア・累積DMG・マーク）
    const obstacles: BoardRect[] = [
      // boss_yakuzo 重要バッジ
      { x: 481, y: 111, width: 134, height: 22 },
      { x: 485, y: 136, width: 126, height: 21 },
      { x: 485, y: 162, width: 126, height: 22 }, // 累積 (3 Hit) バッジ
      { x: 485, y: 223, width: 126, height: 19 },
      // mob_1 重要バッジ
      { x: 496.5, y: 185, width: 60, height: 15 },
      { x: 497.5, y: 202, width: 58, height: 18 },
      { x: 497.5, y: 223, width: 58, height: 19 },
    ];

    const inputs: BoardPopupInput[] = [
      {
        id: 'dmg-popup-boss_yakuzo',
        anchorX: bossRect.x + bossRect.width / 2,
        anchorY: bossRect.y + bossRect.height / 2,
        sourceRect: bossRect,
        width: 112,
        height: 22,
        text: 'DMG +38.55x',
      },
      {
        id: 'dmg-popup-mob_1',
        anchorX: mobRect.x + mobRect.width / 2,
        anchorY: mobRect.y + mobRect.height / 2,
        sourceRect: mobRect,
        width: 112,
        height: 22,
        text: 'DMG +14.88x',
      },
    ];

    const placed = layoutBoardPopups(inputs, obstacles, viewport);
    expect(placed).toHaveLength(2);

    const bossPopup = placed.find((p) => p.id === 'dmg-popup-boss_yakuzo');
    const mobPopup = placed.find((p) => p.id === 'dmg-popup-mob_1');
    expect(bossPopup).toBeDefined();
    expect(mobPopup).toBeDefined();
    if (!bossPopup || !mobPopup) {
      return;
    }

    // 1. ポップアップ同士の重なりゼロ
    expect(rectsOverlap(bossPopup, mobPopup)).toBe(false);

    // 2. いずれの敵重要バッジ（特にボスの累積バッジ）とも重なりゼロ
    for (const p of placed) {
      for (const obs of obstacles) {
        expect(rectsOverlap(p, obs)).toBe(false);
      }
      // 3. 盤面ビューポート内へ厳密にクランプされていること
      expect(p.x).toBeGreaterThanOrEqual(4);
      expect(p.y).toBeGreaterThanOrEqual(4);
      expect(p.x + p.width).toBeLessThanOrEqual(viewport.width - 4);
      expect(p.y + p.height).toBeLessThanOrEqual(viewport.height - 4);
    }

    // 4. 雑魚Aポップアップは背面ボスバッジを回避するため直上以外へ退避し引き出し線フラグが立つこと
    expect(mobPopup.displaced).toBe(true);
  });

  it('clamps popups at viewport corners and resolves 3 simultaneous overlapping popups without collision', () => {
    const cornerPopups: BoardPopupInput[] = [
      {
        id: 'top-left',
        anchorX: 35,
        anchorY: 12,
        sourceRect: { x: 8, y: 6, width: 64, height: 64 },
        width: 120,
        height: 22,
        text: 'DMG +12.00x',
      },
      {
        id: 'top-left-overlap-a',
        anchorX: 40,
        anchorY: 16,
        sourceRect: { x: 12, y: 10, width: 64, height: 64 },
        width: 120,
        height: 22,
        text: 'DMG +24.00x',
      },
      {
        id: 'bottom-right',
        anchorX: 615,
        anchorY: 400,
        sourceRect: { x: 580, y: 360, width: 64, height: 64 },
        width: 130,
        height: 22,
        text: 'DMG +99.99x',
      },
    ];

    const placed = layoutBoardPopups(cornerPopups, [], viewport);
    expect(placed).toHaveLength(3);

    for (let i = 0; i < placed.length; i += 1) {
      const p = placed[i];
      if (!p) continue;
      expect(p.x).toBeGreaterThanOrEqual(4);
      expect(p.y).toBeGreaterThanOrEqual(4);
      expect(p.x + p.width).toBeLessThanOrEqual(viewport.width - 4);
      expect(p.y + p.height).toBeLessThanOrEqual(viewport.height - 4);

      for (let j = i + 1; j < placed.length; j += 1) {
        const other = placed[j];
        if (!other) continue;
        expect(rectsOverlap(p, other)).toBe(false);
      }
    }
  });
});

describe('Scaled timeline 2-tier pin layout and ruler tick spacing', () => {
  it('separates adjacent pins into 2 tiers without same-tier overlap across UI scales', () => {
    expect(estimatePinTextWidthPx('×38.55', 1.3)).toBeGreaterThan(
      estimatePinTextWidthPx('×38.55', 1.0)
    );

    const dmgPins: TimelinePin[] = [
      { id: 'd1', abs_f: 92, sub_f: 0, kind: 'damage_summary', label: '×14.88', shortLabel: '×14.9', tooltip: '92F' },
      { id: 'd2', abs_f: 94, sub_f: 0, kind: 'damage_summary', label: '×22.35', shortLabel: '×22.4', tooltip: '94F' },
      { id: 'd3', abs_f: 96, sub_f: 0, kind: 'damage_summary', label: '×38.55', shortLabel: '×38.6', tooltip: '96F' },
      { id: 'd4', abs_f: 101, sub_f: 0, kind: 'damage_summary', label: '×38.55', shortLabel: '×38.6', tooltip: '101F' },
    ];

    for (const scale of UI_SCALE_PRESETS) {
      const placed = layoutTimelinePins(dmgPins, 6.0, 'damage_summary', scale);
      expect(placed).toHaveLength(4);

      // 92F と 94F (距離 12px) は確実に異なる段へ分離またはコンパクト縮退してラベル衝突ゼロであること
      const first = placed[0];
      const second = placed[1];
      expect(first?.showLabel).toBe(true);
      expect(second?.tier).not.toBe(first?.tier);

      // 同一段上のラベル付きピン同士が推定幅＋余白で重ならないこと
      for (const tier of [0, 1] as const) {
        const labeledInTier = placed.filter((p) => p.tier === tier && p.showLabel);
        for (let i = 1; i < labeledInTier.length; i += 1) {
          const prev = labeledInTier[i - 1];
          const curr = labeledInTier[i];
          if (!prev || !curr) continue;
          const prevRight = prev.leftPx + estimatePinTextWidthPx(prev.displayText, scale);
          expect(curr.leftPx).toBeGreaterThan(prevRight);
        }
      }
    }
  });

  it('maintains non-overlapping major ruler tick spacing across zoom levels and UI scales', () => {
    const zoomLevels = [0.45, 1.5, 4.0, 8.0, 15.0, 25.0];
    for (const scale of UI_SCALE_PRESETS) {
      const minRequiredPx = 108 * scale;
      for (const pxPerFrame of zoomLevels) {
        const { majorStepF, minorStepF } = chooseTickSteps(pxPerFrame, scale);
        expect(majorStepF).toBeGreaterThan(0);
        expect(minorStepF).toBeGreaterThan(0);
        expect(majorStepF % minorStepF).toBe(0);
        expect(majorStepF * pxPerFrame).toBeGreaterThanOrEqual(minRequiredPx - 1e-6);
      }
    }

    // 同一ズーム (8.0 px/F) でも UI 倍率を 130% に上げると目盛り間隔が自動的に広がって接触を防ぐこと
    const step100 = chooseTickSteps(8.0, 1.0 as UiScale);
    const step130 = chooseTickSteps(8.0, 1.3 as UiScale);
    expect(step100.majorStepF).toBe(15);
    expect(step130.majorStepF).toBeGreaterThan(step100.majorStepF);
  });
});

describe('Top-row (y = 0) ally 3-badge stack clipping guard (computeAllyBadgeStackLayout)', () => {
  it('keeps all 3 simultaneous badges (delayed hit, cast, lock) strictly inside SVG top edge at y = 0', () => {
    const layout = computeAllyBadgeStackLayout({
      tileY: 0,
      hasDelayedHit: true,
      hasCast: true,
      hasLock: true,
    });

    expect(BOARD_PAD_TOP).toBeGreaterThanOrEqual(36);
    expect(layout.hitBadgeY).not.toBeNull();
    expect(layout.castBadgeY).not.toBeNull();
    expect(layout.lockBadgeY).not.toBeNull();
    expect(layout.topmostY).not.toBeNull();

    if (
      layout.hitBadgeY === null ||
      layout.castBadgeY === null ||
      layout.lockBadgeY === null ||
      layout.topmostY === null
    ) {
      return;
    }

    // SVG 上端 (y >= BOARD_ALLY_MIN_TOP_Y = 2 >= 0) を1pxも突き抜けないこと
    expect(layout.topmostY).toBeGreaterThanOrEqual(BOARD_ALLY_MIN_TOP_Y);
    expect(layout.lockBadgeY).toBeGreaterThanOrEqual(BOARD_ALLY_MIN_TOP_Y);
    expect(layout.castBadgeY).toBeGreaterThanOrEqual(BOARD_ALLY_MIN_TOP_Y);
    expect(layout.hitBadgeY).toBeGreaterThanOrEqual(BOARD_ALLY_MIN_TOP_Y);

    // 3段バッジが上から LOCK -> 発動 -> 着弾 の順に重なりなく配置されること（高さ13/14に対し間隔16px）
    expect(layout.lockBadgeY + 13).toBeLessThan(layout.castBadgeY);
    expect(layout.castBadgeY + 14).toBeLessThan(layout.hitBadgeY);
  });

  it('safely clamps upward overflow even when a smaller custom padTop is provided', () => {
    // 旧余白相当 (padTop = 30) を強制指定しても、安全退避により y >= 2 かつ非重複を保証すること
    const tightLayout = computeAllyBadgeStackLayout({
      tileY: 0,
      hasDelayedHit: true,
      hasCast: true,
      hasLock: true,
      padTop: 30,
    });

    expect(tightLayout.topmostY).toBe(BOARD_ALLY_MIN_TOP_Y);
    expect(tightLayout.lockBadgeY).toBe(BOARD_ALLY_MIN_TOP_Y);
    expect(tightLayout.castBadgeY).toBe(BOARD_ALLY_MIN_TOP_Y + 16);
    expect(tightLayout.hitBadgeY).toBe(BOARD_ALLY_MIN_TOP_Y + 32);
  });
});

describe('Board unit skill popup positioning (computeBoardUnitPopupPosition)', () => {
  const boardW = 652;
  const boardH = 440;
  const popupW = 186;
  const popupH = 148;
  const potestasOrbRect: BoardRect = {
    x: boardW - 14 - 60 - 6,
    y: boardH - 14 - 60 - 6,
    width: 72,
    height: 72,
  };

  it('places popup to the right of a center-left unit within board bounds', () => {
    const pos = computeBoardUnitPopupPosition({
      unitX: 250,
      unitY: 220,
      unitRadius: 28,
      popupWidth: popupW,
      popupHeight: popupH,
      boardWidth: boardW,
      boardHeight: boardH,
      avoidRects: [potestasOrbRect],
    });

    expect(pos.placement).toBe('right');
    expect(pos.left).toBeGreaterThanOrEqual(250 + 28);
    expect(pos.left + popupW).toBeLessThanOrEqual(boardW - 8);
    expect(pos.top).toBeGreaterThanOrEqual(8);
    expect(pos.top + popupH).toBeLessThanOrEqual(boardH - 8);
    expect(
      rectsOverlap({ x: pos.left, y: pos.top, width: popupW, height: popupH }, potestasOrbRect)
    ).toBe(false);
  });

  it('flips popup automatically to the left side for right-edge units (x >= 5)', () => {
    const pos = computeBoardUnitPopupPosition({
      unitX: 520,
      unitY: 210,
      unitRadius: 28,
      popupWidth: popupW,
      popupHeight: popupH,
      boardWidth: boardW,
      boardHeight: boardH,
      avoidRects: [potestasOrbRect],
    });

    expect(pos.placement).toBe('left');
    expect(pos.left + popupW).toBeLessThanOrEqual(520 - 28);
    expect(pos.left).toBeGreaterThanOrEqual(8);
  });

  it('clamps popup strictly inside top and bottom board edges', () => {
    const topPos = computeBoardUnitPopupPosition({
      unitX: 220,
      unitY: 28,
      unitRadius: 28,
      popupWidth: popupW,
      popupHeight: popupH,
      boardWidth: boardW,
      boardHeight: boardH,
      margin: 8,
    });
    expect(topPos.clampedY).toBe(true);
    expect(topPos.top).toBe(8);

    const bottomPos = computeBoardUnitPopupPosition({
      unitX: 220,
      unitY: boardH - 22,
      unitRadius: 28,
      popupWidth: popupW,
      popupHeight: popupH,
      boardWidth: boardW,
      boardHeight: boardH,
      margin: 8,
    });
    expect(bottomPos.clampedY).toBe(true);
    expect(bottomPos.top + popupH).toBeLessThanOrEqual(boardH - 8);
  });

  it('avoids colliding with the bottom-right round Chief Potestas button region', () => {
    // 右側へ出せば枠内には収まるが右下丸型権能ボタンと重なる位置 (unitX=395, unitY=375)
    const posNearOrb = computeBoardUnitPopupPosition({
      unitX: 395,
      unitY: 375,
      unitRadius: 28,
      popupWidth: popupW,
      popupHeight: popupH,
      boardWidth: boardW,
      boardHeight: boardH,
      avoidRects: [potestasOrbRect],
    });

    expect(posNearOrb.avoidedCollision).toBe(true);
    expect(posNearOrb.left).toBeGreaterThanOrEqual(8);
    expect(posNearOrb.top).toBeGreaterThanOrEqual(8);
    expect(posNearOrb.left + popupW).toBeLessThanOrEqual(boardW - 8);
    expect(posNearOrb.top + popupH).toBeLessThanOrEqual(boardH - 8);
    expect(
      rectsOverlap(
        { x: posNearOrb.left, y: posNearOrb.top, width: popupW, height: popupH },
        potestasOrbRect
      )
    ).toBe(false);
  });
});

describe('Board tile visual metadata & restriction summary (view_helpers.ts)', () => {
  it('distinguishes normal, blocked (rock), ally_blocked, spawn, and chief tiles deterministically', () => {
    const stageLike = {
      grid: {
        cols: 8,
        rows: 5,
        blocked_tiles: [{ x: 1, y: 1 }],
        ally_blocked_tiles: [
          { x: 6, y: 2 },
          { x: 7, y: 2 },
        ],
        spawn_tiles: [{ x: 7, y: 2 }],
        chief_pos: { x: 0, y: 2 },
      },
    };

    const normalMeta = resolveBoardTileVisualMeta(stageLike, 3, 2);
    expect(normalMeta.tileType).toBe('normal');
    expect(normalMeta.badgeKind).toBe('none');
    expect(normalMeta.strokeDasharray).toBeUndefined();

    const blockedMeta = resolveBoardTileVisualMeta(stageLike, 1, 1);
    expect(blockedMeta.tileType).toBe('blocked');
    expect(blockedMeta.isBlocked).toBe(true);
    expect(blockedMeta.isAllyBlocked).toBe(false);
    expect(blockedMeta.fill).toBe('url(#blockedHatch)');
    expect(blockedMeta.badgeKind).toBe('blocked');
    expect(blockedMeta.strokeDasharray).toBeUndefined();

    const allyBlockedMeta = resolveBoardTileVisualMeta(stageLike, 6, 2);
    expect(allyBlockedMeta.tileType).toBe('ally_blocked');
    expect(allyBlockedMeta.isBlocked).toBe(false);
    expect(allyBlockedMeta.isAllyBlocked).toBe(true);
    expect(allyBlockedMeta.fill).toBe('url(#allyBlockedHatch)');
    expect(allyBlockedMeta.strokeDasharray).toBeDefined();
    expect(allyBlockedMeta.badgeKind).toBe('ally_blocked');
    // blocked と ally_blocked は視覚的に明確に異なるスタイルを持つこと
    expect(allyBlockedMeta.fill).not.toBe(blockedMeta.fill);
    expect(allyBlockedMeta.stroke).not.toBe(blockedMeta.stroke);

    // spawn_tiles と ally_blocked_tiles が同一マスで併用されても双方のフラグを保持
    const spawnAllyBlocked = resolveBoardTileVisualMeta(stageLike, 7, 2);
    expect(spawnAllyBlocked.isAllyBlocked).toBe(true);
    expect(spawnAllyBlocked.isSpawn).toBe(true);

    const chiefMeta = resolveBoardTileVisualMeta(stageLike, 0, 2);
    expect(chiefMeta.tileType).toBe('normal');
    expect(chiefMeta.isChief).toBe(true);

    const summary = summarizeStageTileAttributes(stageLike);
    expect(summary).toEqual({
      blockedCount: 1,
      allyBlockedCount: 2,
      hasAnyRestrictedTiles: true,
    });

    const emptySummary = summarizeStageTileAttributes({
      grid: {
        cols: 8,
        rows: 5,
        blocked_tiles: [],
        ally_blocked_tiles: [],
        spawn_tiles: [{ x: 7, y: 2 }],
      },
    });
    expect(emptySummary).toEqual({
      blockedCount: 0,
      allyBlockedCount: 0,
      hasAnyRestrictedTiles: false,
    });
  });
});
