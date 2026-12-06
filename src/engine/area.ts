// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

// React / DOM に一切依存しない、盤面エリア（レンジ）展開および動的攻撃範囲解決の単一真実モジュール。
// すべてのプリセット文字列・'self_attack_range'・相対 offsets・盤面絶対 rect / cells・
// 向き反転（facing）・複数基準点／召喚物アンカー和集合・境界クリッピング・決定論的ソートを一元提供する。

import type {
  AreaFacing,
  AreaPreset,
  AreaShackleOverride,
  AreaSpec,
  AttackRangePatch,
  ConcreteAreaSpec,
  Convict,
  FieldAreaShackleOverride,
  GridOffsetTuple,
  GridPos,
  ModifierSpec,
  Stage,
} from '../schema/index.ts';
import type { ResolvedUnitReforge } from './reforge.ts';

export const DEFAULT_BOARD_WIDTH = 8;
export const DEFAULT_BOARD_HEIGHT = 5;

export interface BoardDimensions {
  width: number;
  height: number;
}

export type BoardDimsInput =
  | { width: number; height: number }
  | { cols: number; rows: number };

export interface SummonAnchorSource {
  summonId: string;
  pos: GridPos;
  sourceUnitId?: string;
  /** 省略時は生存（true）扱い */
  alive?: boolean;
}

export interface SummonAnchorQuery {
  summonId: string;
  sourceUnitId?: string;
  summons: readonly SummonAnchorSource[];
}

export type AttackRangeBuffLike =
  | Pick<ModifierSpec, 'attack_range_patch'>
  | { modifier: Pick<ModifierSpec, 'attack_range_patch'> };

export interface AttackRangeResolutionInput {
  /** コンビクト基本攻撃範囲の直接指定（省略時は convict.attack_range を参照） */
  baseAttackRange?: ConcreteAreaSpec;
  /** コンビクト定義（baseAttackRange 省略時に attack_range を参照） */
  convict?: Pick<Convict, 'attack_range'>;
  /** 再構築解決結果（attackRangePatches および modifiers 内 attack_range_patch を参照） */
  resolvedReforge?: Pick<ResolvedUnitReforge, 'attackRangePatches' | 'modifiers'>;
  /** 現在有効なパッシブ等のモディファイア群（attack_range_patch 保有項目のみ適用） */
  activePassiveModifiers?: readonly Pick<ModifierSpec, 'attack_range_patch'>[];
  /** 任意フレーム・状態において現在アクティブなバフ群（適用順） */
  activeBuffs?: readonly AttackRangeBuffLike[];
  /** 明示的な追加パッチ配列（順次適用） */
  extraPatches?: readonly AttackRangePatch[];
}

export interface AttackRangeDeltaStep {
  addOffsets?: readonly GridOffsetTuple[];
  removeOffsets?: readonly GridOffsetTuple[];
}

export interface ResolvedUnitAttackRange {
  /** パッチ適用後のベースエリア定義（'self_attack_range' を含まない具象型） */
  baseSpec: ConcreteAreaSpec;
  /** ベースが相対オフセット集合へ正規化できる場合の正規化済み相対オフセット配列（facing 反転対象） */
  normalizedOffsets?: readonly GridOffsetTuple[];
  /** ベースが盤面依存・絶対座標系の場合に適用する追加・除外オフセット差分列 */
  postReplaceDeltas?: readonly AttackRangeDeltaStep[];
  /** 再構築・アクティブバフ等の動的変更パッチが 1 件以上適用されたか */
  hasDynamicPatches: boolean;
}

export interface ResolveAreaOptions {
  /** 単一基準点（anchors と併用可） */
  anchor?: GridPos;
  /** 複数基準点（各基準点からの展開和集合を算出） */
  anchors?: readonly GridPos[];
  /** 特定 summon_id に紐づく生存中召喚物座標群を基準点へ自動展開する受け皿 */
  summonAnchor?: SummonAnchorQuery;
  /** ステージ盤面寸法（既定 8×5） */
  board?: BoardDimsInput;
  /** 相対形状の向き（既定 'right'、'left' で dx を鏡像反転） */
  facing?: AreaFacing;
  /** area === 'self_attack_range' 解決用の現在有効攻撃範囲または入力コンテキスト */
  selfAttackRange?: ResolvedUnitAttackRange | AttackRangeResolutionInput;
}

// プリセット別の相対オフセット定義（基準点 (0, 0)、既定 facing === 'right'、y 昇順 → x 昇順）
const SINGLE_OFFSETS: readonly GridOffsetTuple[] = Object.freeze([[0, 0]]);

const CROSS_OFFSETS: readonly GridOffsetTuple[] = Object.freeze([
  [0, -1],
  [-1, 0],
  [0, 0],
  [1, 0],
  [0, 1],
]);

const GRID_3X3_OFFSETS: readonly GridOffsetTuple[] = Object.freeze([
  [-1, -1],
  [0, -1],
  [1, -1],
  [-1, 0],
  [0, 0],
  [1, 0],
  [-1, 1],
  [0, 1],
  [1, 1],
]);

// マンハッタン距離 <= 2 の 13 マス菱形範囲（3×3 ＋ 上下左右 1 マス）
const DIAMOND_13_OFFSETS: readonly GridOffsetTuple[] = Object.freeze([
  [0, -2],
  [-1, -1],
  [0, -1],
  [1, -1],
  [-2, 0],
  [-1, 0],
  [0, 0],
  [1, 0],
  [2, 0],
  [-1, 1],
  [0, 1],
  [1, 1],
  [0, 2],
]);

// レチクル標準前方 3×4 射程（自身列 x..x+3、上下 1 行 y-1..y+1 の計 12 マス）
const FRONT_3X4_OFFSETS: readonly GridOffsetTuple[] = Object.freeze([
  [0, -1],
  [1, -1],
  [2, -1],
  [3, -1],
  [0, 0],
  [1, 0],
  [2, 0],
  [3, 0],
  [0, 1],
  [1, 1],
  [2, 1],
  [3, 1],
]);

const DEFAULT_FALLBACK_ATTACK_RANGE: Readonly<ResolvedUnitAttackRange> = Object.freeze({
  baseSpec: 'tile',
  hasDynamicPatches: false,
});

export function normalizeBoardDimensions(board?: BoardDimsInput): BoardDimensions {
  if (!board) {
    return { width: DEFAULT_BOARD_WIDTH, height: DEFAULT_BOARD_HEIGHT };
  }
  const width = 'width' in board ? board.width : board.cols;
  const height = 'height' in board ? board.height : board.rows;
  return {
    width: Number.isFinite(width) && width > 0 ? Math.floor(width) : 0,
    height: Number.isFinite(height) && height > 0 ? Math.floor(height) : 0,
  };
}

/**
 * 指定エリアが盤面全体（global / all_board）を表すかを判定する純粋ヘルパ。
 */
export function isAreaSpecBoardWide(spec: AreaSpec | undefined): boolean {
  return spec === 'global' || spec === 'all_board';
}

/**
 * 指定エリアが盤面絶対座標指定（向き・基準点に非依存）かを判定する純粋ヘルパ。
 */
export function isAreaSpecAbsolute(spec: AreaSpec | undefined): boolean {
  if (!spec) return false;
  if (spec === 'global' || spec === 'all_board' || spec === 'all_enemy_tiles') {
    return true;
  }
  return typeof spec === 'object' && ('rect' in spec || 'cells' in spec);
}

/**
 * 指定エリアが常に術者自身の座標を基準点とするタイプかを判定する純粋ヘルパ。
 * front_3x4 はレチクル通常射程、self_attack_range はユニット自身の現在攻撃範囲参照のため常に術者マス起点とする。
 */
export function isAreaSpecSelfAnchored(spec: AreaSpec | undefined): boolean {
  return spec === 'self' || spec === 'front_3x4' || spec === 'self_attack_range';
}

/**
 * プリセットまたは offsets 定義から正規化可能な相対オフセット配列を取得する純粋ヘルパ。
 * 盤面依存（row_col / global / all_board / all_enemy_tiles）および絶対指定（rect / cells）の場合は null を返す。
 */
export function getPresetRelativeOffsets(
  spec: AreaPreset | ConcreteAreaSpec
): readonly GridOffsetTuple[] | null {
  if (typeof spec === 'object') {
    return 'offsets' in spec ? spec.offsets : null;
  }
  switch (spec) {
    case 'single':
    case 'tile':
    case 'target_unit':
    case 'self':
      return SINGLE_OFFSETS;
    case 'cross':
    case 'diamond_5':
      return CROSS_OFFSETS;
    case 'diamond':
      return DIAMOND_13_OFFSETS;
    case 'grid_3x3':
      return GRID_3X3_OFFSETS;
    case 'front_3x4':
      return FRONT_3X4_OFFSETS;
    case 'row_col':
    case 'global':
    case 'all_board':
    case 'all_enemy_tiles':
      return null;
  }
}

/**
 * AreaSpec をログ・デバッグ表示向けの簡潔な文字列表現へ整形する純粋ヘルパ。
 */
export function formatAreaSpecLabel(spec: AreaSpec): string {
  if (typeof spec === 'string') {
    return spec;
  }
  if ('offsets' in spec) {
    return `offsets(${spec.offsets.length})`;
  }
  if ('rect' in spec) {
    const r = spec.rect;
    return `rect(${r.x_min}..${r.x_max},${r.y_min}..${r.y_max})`;
  }
  return `cells(${spec.cells.length})`;
}

/**
 * 枷オーバーライドを評価して実効 AreaSpec を解決する単一ソース純粋関数。
 * 複数の一致オーバーライドがある場合は最も高い min_shackle を採用する。
 */
export function resolveEffectiveAreaSpec(
  baseArea: AreaSpec,
  overrides: ReadonlyArray<AreaShackleOverride | FieldAreaShackleOverride> | undefined,
  shackle = 0
): AreaSpec {
  if (!overrides || overrides.length === 0) return baseArea;
  let resolved: AreaSpec = baseArea;
  let bestShackle = 0;
  for (const ov of overrides) {
    if (shackle >= ov.min_shackle && ov.min_shackle >= bestShackle) {
      bestShackle = ov.min_shackle;
      resolved = ov.area;
    }
  }
  return resolved;
}

/**
 * 既存 API 互換エクスポート（resolveEffectiveAreaSpec のエイリアス）。
 */
export const resolveEffectiveArea = resolveEffectiveAreaSpec;

/**
 * 特定 summon_id（任意で sourceUnitId）に紐づく生存中召喚物座標群を抽出する純粋ヘルパ。
 */
export function resolveSummonAnchorPositions(
  summons: readonly SummonAnchorSource[],
  summonId: string,
  sourceUnitId?: string
): GridPos[] {
  const result: GridPos[] = [];
  for (const s of summons) {
    if (s.alive === false) continue;
    if (s.summonId !== summonId) continue;
    if (sourceUnitId !== undefined && s.sourceUnitId !== sourceUnitId) continue;
    result.push({ x: s.pos.x, y: s.pos.y });
  }
  return result;
}

/**
 * 座標配列を盤面寸法へ厳密にクリップし、重複排除のうえ決定論的順序（y 昇順 → x 昇順）で返却する。
 */
export function dedupeAndSortTiles(
  tiles: readonly GridPos[],
  board?: BoardDimsInput
): GridPos[] {
  const { width, height } = normalizeBoardDimensions(board);
  if (width <= 0 || height <= 0 || tiles.length === 0) {
    return [];
  }
  const seen = new Set<number>();
  const out: GridPos[] = [];
  for (const t of tiles) {
    if (
      Number.isInteger(t.x) &&
      Number.isInteger(t.y) &&
      t.x >= 0 &&
      t.x < width &&
      t.y >= 0 &&
      t.y < height
    ) {
      const key = t.y * width + t.x;
      if (!seen.has(key)) {
        seen.add(key);
        out.push({ x: t.x, y: t.y });
      }
    }
  }
  out.sort((a, b) => (a.y !== b.y ? a.y - b.y : a.x - b.x));
  return out;
}

function extractBuffRangePatch(entry: AttackRangeBuffLike): AttackRangePatch | undefined {
  return 'modifier' in entry ? entry.modifier.attack_range_patch : entry.attack_range_patch;
}

function isResolvedUnitAttackRange(
  value: ResolvedUnitAttackRange | AttackRangeResolutionInput
): value is ResolvedUnitAttackRange {
  return 'baseSpec' in value && 'hasDynamicPatches' in value;
}

/**
 * コンビクトの基本 attack_range ＋ パッシブ／再構築パッチ ＋ 現在アクティブなバフパッチを合成し、
 * 現在有効な攻撃範囲を算出する純粋関数。
 * 再構築・範囲変更バフが存在しない非対象ユニットでは配列／Map アロケーション無しの高速経路を辿る。
 */
export function resolveUnitEffectiveAttackRange(
  input: AttackRangeResolutionInput
): ResolvedUnitAttackRange {
  const baseSpec: ConcreteAreaSpec =
    input.baseAttackRange ?? input.convict?.attack_range ?? 'tile';

  const reforgeDirect = input.resolvedReforge?.attackRangePatches;
  const hasReforgeDirect = Boolean(reforgeDirect && reforgeDirect.length > 0);
  const reforgeMods = input.resolvedReforge?.modifiers;
  const hasReforgeMod = Boolean(
    reforgeMods && reforgeMods.some((m) => m.attack_range_patch !== undefined)
  );
  const passiveMods = input.activePassiveModifiers;
  const hasPassiveMod = Boolean(
    passiveMods && passiveMods.some((m) => m.attack_range_patch !== undefined)
  );
  const activeBuffs = input.activeBuffs;
  const hasBuffMod = Boolean(
    activeBuffs && activeBuffs.some((b) => extractBuffRangePatch(b) !== undefined)
  );
  const extraPatches = input.extraPatches;
  const hasExtra = Boolean(extraPatches && extraPatches.length > 0);

  // 非対象ユニット向けゼロオーバーヘッド高速経路
  if (!hasReforgeDirect && !hasReforgeMod && !hasPassiveMod && !hasBuffMod && !hasExtra) {
    return {
      baseSpec,
      hasDynamicPatches: false,
    };
  }

  const patches: AttackRangePatch[] = [];
  if (hasPassiveMod && passiveMods) {
    for (const m of passiveMods) {
      if (m.attack_range_patch) patches.push(m.attack_range_patch);
    }
  }
  if (hasReforgeDirect && reforgeDirect) {
    for (const p of reforgeDirect) {
      patches.push(p);
    }
  }
  if (hasReforgeMod && reforgeMods) {
    for (const m of reforgeMods) {
      if (m.attack_range_patch) patches.push(m.attack_range_patch);
    }
  }
  if (hasBuffMod && activeBuffs) {
    for (const b of activeBuffs) {
      const p = extractBuffRangePatch(b);
      if (p) patches.push(p);
    }
  }
  if (hasExtra && extraPatches) {
    for (const p of extraPatches) {
      patches.push(p);
    }
  }

  let currentBase: ConcreteAreaSpec = baseSpec;
  let offsetMap: Map<string, GridOffsetTuple> | null = null;
  let postReplaceDeltas: AttackRangeDeltaStep[] | null = null;

  for (const patch of patches) {
    if (patch.replace !== undefined && patch.replace !== 'self_attack_range') {
      currentBase = patch.replace;
      offsetMap = null;
      postReplaceDeltas = null;
    }

    const hasAdd = Boolean(patch.add_offsets && patch.add_offsets.length > 0);
    const hasRemove = Boolean(patch.remove_offsets && patch.remove_offsets.length > 0);
    if (!hasAdd && !hasRemove) continue;

    if (offsetMap === null && postReplaceDeltas === null) {
      const baseOffsets = getPresetRelativeOffsets(currentBase);
      if (baseOffsets !== null) {
        offsetMap = new Map<string, GridOffsetTuple>();
        for (const [dx, dy] of baseOffsets) {
          offsetMap.set(`${dx},${dy}`, [dx, dy]);
        }
      } else {
        postReplaceDeltas = [];
      }
    }

    if (offsetMap !== null) {
      if (patch.add_offsets) {
        for (const [dx, dy] of patch.add_offsets) {
          offsetMap.set(`${dx},${dy}`, [dx, dy]);
        }
      }
      if (patch.remove_offsets) {
        for (const [dx, dy] of patch.remove_offsets) {
          offsetMap.delete(`${dx},${dy}`);
        }
      }
    } else if (postReplaceDeltas !== null) {
      postReplaceDeltas.push({
        addOffsets: patch.add_offsets,
        removeOffsets: patch.remove_offsets,
      });
    }
  }

  if (offsetMap !== null) {
    const normalizedOffsets = Array.from(offsetMap.values()).sort((a, b) =>
      a[1] !== b[1] ? a[1] - b[1] : a[0] - b[0]
    );
    return {
      baseSpec: currentBase,
      normalizedOffsets,
      hasDynamicPatches: true,
    };
  }

  return {
    baseSpec: currentBase,
    ...(postReplaceDeltas && postReplaceDeltas.length > 0 ? { postReplaceDeltas } : {}),
    hasDynamicPatches: true,
  };
}

function collectAnchors(options: ResolveAreaOptions | undefined): GridPos[] {
  if (!options) return [];
  const anchors: GridPos[] = [];
  if (options.anchor) {
    anchors.push(options.anchor);
  }
  if (options.anchors) {
    for (const a of options.anchors) {
      anchors.push(a);
    }
  }
  if (options.summonAnchor) {
    const summonPositions = resolveSummonAnchorPositions(
      options.summonAnchor.summons,
      options.summonAnchor.summonId,
      options.summonAnchor.sourceUnitId
    );
    for (const p of summonPositions) {
      anchors.push(p);
    }
  }
  return anchors;
}

function resolveConcreteAreaIntoSet(
  spec: ConcreteAreaSpec,
  anchors: readonly GridPos[],
  width: number,
  height: number,
  facing: AreaFacing,
  tileKeys: Set<number>
): void {
  const addIfInBounds = (x: number, y: number): void => {
    if (
      Number.isInteger(x) &&
      Number.isInteger(y) &&
      x >= 0 &&
      x < width &&
      y >= 0 &&
      y < height
    ) {
      tileKeys.add(y * width + x);
    }
  };

  if (typeof spec === 'object') {
    if ('rect' in spec) {
      const r = spec.rect;
      if (r.x_min > r.x_max || r.y_min > r.y_max) {
        return;
      }
      const xStart = Math.max(0, Math.ceil(r.x_min));
      const xEnd = Math.min(width - 1, Math.floor(r.x_max));
      const yStart = Math.max(0, Math.ceil(r.y_min));
      const yEnd = Math.min(height - 1, Math.floor(r.y_max));
      for (let y = yStart; y <= yEnd; y += 1) {
        for (let x = xStart; x <= xEnd; x += 1) {
          tileKeys.add(y * width + x);
        }
      }
      return;
    }

    if ('cells' in spec) {
      for (const [x, y] of spec.cells) {
        addIfInBounds(x, y);
      }
      return;
    }

    // 相対 offsets 配列（facing === 'left' の場合は dx を鏡像反転）
    const dxSign = facing === 'left' ? -1 : 1;
    for (const anchor of anchors) {
      for (const [dx, dy] of spec.offsets) {
        addIfInBounds(anchor.x + dx * dxSign, anchor.y + dy);
      }
    }
    return;
  }

  if (spec === 'global' || spec === 'all_board' || spec === 'all_enemy_tiles') {
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        tileKeys.add(y * width + x);
      }
    }
    return;
  }

  if (spec === 'row_col') {
    for (const anchor of anchors) {
      if (Number.isInteger(anchor.y) && anchor.y >= 0 && anchor.y < height) {
        for (let x = 0; x < width; x += 1) {
          tileKeys.add(anchor.y * width + x);
        }
      }
      if (Number.isInteger(anchor.x) && anchor.x >= 0 && anchor.x < width) {
        for (let y = 0; y < height; y += 1) {
          tileKeys.add(y * width + anchor.x);
        }
      }
    }
    return;
  }

  const relativeOffsets = getPresetRelativeOffsets(spec);
  if (relativeOffsets !== null) {
    const dxSign = facing === 'left' ? -1 : 1;
    for (const anchor of anchors) {
      for (const [dx, dy] of relativeOffsets) {
        addIfInBounds(anchor.x + dx * dxSign, anchor.y + dy);
      }
    }
  }
}

/**
 * 汎用 AreaSpec を盤面座標集合（重複排除・境界クリップ済み・y 昇順 → x 昇順）へ解決する単一純粋関数。
 * 単一基準点・複数基準点・生存中召喚物アンカー和集合・向き反転・'self_attack_range' をすべて統一処理する。
 */
export function resolveAreaTiles(spec: AreaSpec, options?: ResolveAreaOptions): GridPos[] {
  const { width, height } = normalizeBoardDimensions(options?.board);
  if (width <= 0 || height <= 0) {
    return [];
  }

  const facing: AreaFacing = options?.facing ?? 'right';
  const anchors = collectAnchors(options);

  // 高速経路：単一アンカー＆既定向き（または絶対領域）では Set／sort を一切確保せず直接 (y昇順, x昇順) で生成する
  if (spec !== 'self_attack_range') {
    if (spec === 'global' || spec === 'all_board' || spec === 'all_enemy_tiles') {
      const out: GridPos[] = [];
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          out.push({ x, y });
        }
      }
      return out;
    }
    if (typeof spec === 'object' && 'rect' in spec) {
      const r = spec.rect;
      if (r.x_min > r.x_max || r.y_min > r.y_max) {
        return [];
      }
      const xStart = Math.max(0, Math.ceil(r.x_min));
      const xEnd = Math.min(width - 1, Math.floor(r.x_max));
      const yStart = Math.max(0, Math.ceil(r.y_min));
      const yEnd = Math.min(height - 1, Math.floor(r.y_max));
      const out: GridPos[] = [];
      for (let y = yStart; y <= yEnd; y += 1) {
        for (let x = xStart; x <= xEnd; x += 1) {
          out.push({ x, y });
        }
      }
      return out;
    }
    if (typeof spec === 'string' && anchors.length === 1 && facing === 'right') {
      const presetOffsets = getPresetRelativeOffsets(spec);
      if (presetOffsets !== null) {
        const anchor = anchors[0]!;
        const out: GridPos[] = [];
        for (let i = 0; i < presetOffsets.length; i += 1) {
          const [dx, dy] = presetOffsets[i]!;
          const x = anchor.x + dx;
          const y = anchor.y + dy;
          if (
            Number.isInteger(x) &&
            Number.isInteger(y) &&
            x >= 0 &&
            x < width &&
            y >= 0 &&
            y < height
          ) {
            out.push({ x, y });
          }
        }
        return out;
      }
    }
  }

  const tileKeys = new Set<number>();

  if (spec === 'self_attack_range') {
    const resolvedRange: ResolvedUnitAttackRange = options?.selfAttackRange
      ? isResolvedUnitAttackRange(options.selfAttackRange)
        ? options.selfAttackRange
        : resolveUnitEffectiveAttackRange(options.selfAttackRange)
      : DEFAULT_FALLBACK_ATTACK_RANGE;

    if (resolvedRange.normalizedOffsets !== undefined) {
      const dxSign = facing === 'left' ? -1 : 1;
      for (const anchor of anchors) {
        for (const [dx, dy] of resolvedRange.normalizedOffsets) {
          const x = anchor.x + dx * dxSign;
          const y = anchor.y + dy;
          if (
            Number.isInteger(x) &&
            Number.isInteger(y) &&
            x >= 0 &&
            x < width &&
            y >= 0 &&
            y < height
          ) {
            tileKeys.add(y * width + x);
          }
        }
      }
    } else {
      resolveConcreteAreaIntoSet(
        resolvedRange.baseSpec,
        anchors,
        width,
        height,
        facing,
        tileKeys
      );
      if (resolvedRange.postReplaceDeltas && resolvedRange.postReplaceDeltas.length > 0) {
        const dxSign = facing === 'left' ? -1 : 1;
        for (const delta of resolvedRange.postReplaceDeltas) {
          if (delta.addOffsets) {
            for (const anchor of anchors) {
              for (const [dx, dy] of delta.addOffsets) {
                const x = anchor.x + dx * dxSign;
                const y = anchor.y + dy;
                if (
                  Number.isInteger(x) &&
                  Number.isInteger(y) &&
                  x >= 0 &&
                  x < width &&
                  y >= 0 &&
                  y < height
                ) {
                  tileKeys.add(y * width + x);
                }
              }
            }
          }
          if (delta.removeOffsets) {
            for (const anchor of anchors) {
              for (const [dx, dy] of delta.removeOffsets) {
                const x = anchor.x + dx * dxSign;
                const y = anchor.y + dy;
                if (
                  Number.isInteger(x) &&
                  Number.isInteger(y) &&
                  x >= 0 &&
                  x < width &&
                  y >= 0 &&
                  y < height
                ) {
                  tileKeys.delete(y * width + x);
                }
              }
            }
          }
        }
      }
    }
  } else {
    resolveConcreteAreaIntoSet(spec, anchors, width, height, facing, tileKeys);
  }

  if (tileKeys.size === 0) {
    return [];
  }

  // キーは y * width + x の単調写像のため、数値昇順ソート＝(y 昇順 → x 昇順)
  const sortedKeys = Array.from(tileKeys).sort((a, b) => a - b);
  return sortedKeys.map((key) => ({
    x: key % width,
    y: Math.floor(key / width),
  }));
}

/**
 * ユニットの現在有効な攻撃範囲を直接盤面座標集合へ解決する純粋ヘルパ。
 */
export function resolveUnitAttackRangeTiles(
  input: AttackRangeResolutionInput,
  options: Omit<ResolveAreaOptions, 'selfAttackRange'>
): GridPos[] {
  return resolveAreaTiles('self_attack_range', {
    ...options,
    selfAttackRange: resolveUnitEffectiveAttackRange(input),
  });
}

/**
 * 既存シグネチャ完全互換の盤面タイル展開ヘルパ（内部は resolveAreaTiles へ一元委譲）。
 */
export function getAreaTiles(
  area: AreaSpec,
  center: GridPos,
  cols = DEFAULT_BOARD_WIDTH,
  rows = DEFAULT_BOARD_HEIGHT,
  facing: AreaFacing = 'right',
  selfAttackRange?: ResolvedUnitAttackRange | AttackRangeResolutionInput
): GridPos[] {
  return resolveAreaTiles(area, {
    anchor: center,
    board: { width: cols, height: rows },
    facing,
    selfAttackRange,
  });
}

export function tilesOverlap(a: readonly GridPos[], b: readonly GridPos[]): boolean {
  for (const ta of a) {
    for (const tb of b) {
      if (ta.x === tb.x && ta.y === tb.y) {
        return true;
      }
    }
  }
  return false;
}

function isPosInBounds(pos: GridPos, width: number, height: number): boolean {
  return (
    Number.isInteger(pos.x) &&
    Number.isInteger(pos.y) &&
    pos.x >= 0 &&
    pos.x < width &&
    pos.y >= 0 &&
    pos.y < height
  );
}

/**
 * ホットパス（ダメージ内訳評価・刻印ファインダー探索等）向け：
 * オプションオブジェクト確保なしでプリセット範囲の単一座標包含を O(1) 判定する純粋ヘルパ。
 */
export function isPosInPresetArea(
  pos: GridPos,
  preset: AreaPreset,
  anchor: GridPos,
  width = DEFAULT_BOARD_WIDTH,
  height = DEFAULT_BOARD_HEIGHT,
  facing: AreaFacing = 'right'
): boolean {
  if (width <= 0 || height <= 0 || !isPosInBounds(pos, width, height)) {
    return false;
  }
  switch (preset) {
    case 'global':
    case 'all_board':
    case 'all_enemy_tiles':
      return true;
    case 'single':
    case 'tile':
    case 'target_unit':
    case 'self':
      return pos.x === anchor.x && pos.y === anchor.y;
    case 'cross':
    case 'diamond_5':
      return Math.abs(pos.x - anchor.x) + Math.abs(pos.y - anchor.y) <= 1;
    case 'diamond':
      return Math.abs(pos.x - anchor.x) + Math.abs(pos.y - anchor.y) <= 2;
    case 'grid_3x3':
      return Math.max(Math.abs(pos.x - anchor.x), Math.abs(pos.y - anchor.y)) <= 1;
    case 'front_3x4': {
      const dxSign = facing === 'left' ? -1 : 1;
      const dx = (pos.x - anchor.x) * dxSign;
      const dy = pos.y - anchor.y;
      return dx >= 0 && dx <= 3 && dy >= -1 && dy <= 1;
    }
    case 'row_col':
      return pos.x === anchor.x || pos.y === anchor.y;
  }
}

/**
 * ホットパス向け：オプションオブジェクト確保なしで敵フットプリントとプリセット範囲の交差を判定する純粋ヘルパ。
 */
export function isFootprintInPresetArea(
  footprint: readonly GridPos[],
  preset: AreaPreset,
  anchor: GridPos,
  width = DEFAULT_BOARD_WIDTH,
  height = DEFAULT_BOARD_HEIGHT,
  facing: AreaFacing = 'right'
): boolean {
  for (let i = 0; i < footprint.length; i += 1) {
    if (isPosInPresetArea(footprint[i]!, preset, anchor, width, height, facing)) {
      return true;
    }
  }
  return false;
}

/**
 * 単一座標が指定 AreaSpec の展開結果に含まれるかを判定する純粋ヘルパ。
 * 代表的なプリセット・rect では配列アロケーション無しの O(1) 算術高速経路を使用する。
 */
export function isPosInArea(
  pos: GridPos,
  spec: AreaSpec,
  options?: ResolveAreaOptions
): boolean {
  const { width, height } = normalizeBoardDimensions(options?.board);
  if (width <= 0 || height <= 0 || !isPosInBounds(pos, width, height)) {
    return false;
  }

  const hasSingleAnchorOnly =
    options?.anchor !== undefined &&
    (!options.anchors || options.anchors.length === 0) &&
    options.summonAnchor === undefined;

  if (typeof spec === 'object' && 'rect' in spec) {
    const r = spec.rect;
    return (
      r.x_min <= r.x_max &&
      r.y_min <= r.y_max &&
      pos.x >= r.x_min &&
      pos.x <= r.x_max &&
      pos.y >= r.y_min &&
      pos.y <= r.y_max
    );
  }

  if (spec === 'global' || spec === 'all_board' || spec === 'all_enemy_tiles') {
    return true;
  }

  if (hasSingleAnchorOnly && options?.anchor && typeof spec === 'string' && spec !== 'self_attack_range') {
    return isPosInPresetArea(pos, spec, options.anchor, width, height, options.facing ?? 'right');
  }

  const tiles = resolveAreaTiles(spec, options);
  return tiles.some((t) => t.x === pos.x && t.y === pos.y);
}

/**
 * 敵フットプリント（複数マス占有含む）が指定 AreaSpec と 1 マス以上交差するかを判定する純粋ヘルパ。
 * 代表的プリセット（grid_3x3 / diamond / front_3x4 等）ではゼロアロケーション O(|footprint|) で評価する。
 */
export function isFootprintInArea(
  footprint: readonly GridPos[],
  spec: AreaSpec,
  options?: ResolveAreaOptions
): boolean {
  if (footprint.length === 0) return false;

  const hasSingleAnchorOnly =
    options?.anchor !== undefined &&
    (!options.anchors || options.anchors.length === 0) &&
    options.summonAnchor === undefined;

  if (
    spec === 'global' ||
    spec === 'all_board' ||
    spec === 'all_enemy_tiles' ||
    (typeof spec === 'object' && 'rect' in spec) ||
    (hasSingleAnchorOnly &&
      typeof spec === 'string' &&
      spec !== 'self_attack_range')
  ) {
    for (const tile of footprint) {
      if (isPosInArea(tile, spec, options)) {
        return true;
      }
    }
    return false;
  }

  const areaTiles = resolveAreaTiles(spec, options);
  return tilesOverlap(areaTiles, footprint);
}

/**
 * ステージの移動範囲制限（move_restriction / move_restriction_anchor）を
 * 単一真実の resolveAreaTiles で解決し、移動元座標から移動可能な盤面マス集合を返す純粋関数。
 * 移動範囲制限が未設定のステージでは null（制限なし）を返す。
 */
export function resolveStageMoveAllowedTiles(
  stage: Pick<Stage, 'grid' | 'move_restriction' | 'move_restriction_anchor'>,
  fromPos: GridPos
): GridPos[] | null {
  if (!stage.move_restriction) {
    return null;
  }
  const anchorMode = stage.move_restriction_anchor ?? 'unit';
  const anchor: GridPos = anchorMode === 'board' ? { x: 0, y: 0 } : fromPos;
  return resolveAreaTiles(stage.move_restriction, {
    anchor,
    board: stage.grid,
  });
}

/**
 * ステージの移動範囲制限のもとで、fromPos -> toPos の移動が許可されるかを判定する純粋関数。
 * 移動範囲制限が未設定のステージでは常に true を返す。
 */
export function isMoveTargetAllowedByRestriction(
  stage: Pick<Stage, 'grid' | 'move_restriction' | 'move_restriction_anchor'>,
  fromPos: GridPos,
  toPos: GridPos
): boolean {
  if (!stage.move_restriction) {
    return true;
  }
  const anchorMode = stage.move_restriction_anchor ?? 'unit';
  const anchor: GridPos = anchorMode === 'board' ? { x: 0, y: 0 } : fromPos;
  return isPosInArea(toPos, stage.move_restriction, {
    anchor,
    board: stage.grid,
  });
}
