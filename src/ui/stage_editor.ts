// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import yaml from 'js-yaml';
import type { Locale, MessageKey } from '../i18n/index.ts';
import {
  canEnemyOccupyTile,
  isStageTileInBounds,
  resolveEnemyFootprintDims,
  type ChartFile,
  type ConcreteAreaSpec,
  type EnemyCoreSpec,
  type EnemyExposeEvent,
  type EnemyInstance,
  type FootprintDims,
  type GridPos,
  type LocalizedText,
  type MoveRestrictionAnchor,
  type Stage,
  type StageWave,
} from '../schema/index.ts';

// React / DOM に一切依存しない純粋 TypeScript のステージ編集コントローラ。
// 盤面タイル属性ペイント（相互排他・chief_pos 保護・決定論的整列）、
// 敵ユニット CRUD ＆スペック更新（コア露出スケジュール・占有フットプリント境界クランプ・path[0] 同期）、
// 敵移動パス（path キーフレーム）CRUD ＆ 岩衝突検出、Wave 定義・移行トリガー CRUD ＆ 参照クリーンアップ、
// 白紙ステージ生成（8×5 固定）・メタ情報更新・クロスエディタ安全整合ヘルパ、
// Undo / Redo 履歴管理、および StageSchema 100% ラウンドトリップ保証 YAML シリアライザを一元提供する。

export const DEFAULT_MAX_STAGE_HISTORY = 60;
export const DEFAULT_PATH_STEP_F = 30;
export const DEFAULT_BLANK_STAGE_COLS = 8;
export const DEFAULT_BLANK_STAGE_ROWS = 5;
export const DEFAULT_BLANK_STAGE_TIME_LIMIT_F = 2250;
export const DEFAULT_WAVE_TIMEOUT_F = 180;
export const DEFAULT_WAVE_NEXT_DELAY_F = 15;
export const STAGE_MOVE_LIMIT_ABYSS = 35;
export const STAGE_MOVE_LIMIT_SHADOW = 50;

export type StageMoveRestrictionPresetKey =
  | 'none'
  | 'diamond_5'
  | 'diamond'
  | 'grid_3x3'
  | 'custom';

export function detectMoveRestrictionPreset(
  area: ConcreteAreaSpec | undefined
): StageMoveRestrictionPresetKey {
  if (area === undefined) {
    return 'none';
  }
  if (area === 'diamond_5' || area === 'diamond' || area === 'grid_3x3') {
    return area;
  }
  return 'custom';
}

export type StagePaintTool = 'none' | 'normal' | 'blocked' | 'ally_blocked' | 'spawn' | 'chief';

export function getStagePaintToolLabelKey(tool: StagePaintTool): MessageKey {
  switch (tool) {
    case 'normal':
      return 'stageEditor.tool.normal';
    case 'blocked':
      return 'stageEditor.tool.blocked';
    case 'ally_blocked':
      return 'stageEditor.tool.ally_blocked';
    case 'spawn':
      return 'stageEditor.tool.spawn';
    case 'chief':
      return 'stageEditor.tool.chief';
    default:
      return 'stageEditor.tool.none';
  }
}

export interface StageEditorState {
  baseStage: Stage;
  draftStage: Stage;
  past: Stage[];
  future: Stage[];
  isDirty: boolean;
  maxHistory: number;
}

export interface StageTilePaintOptions {
  /** ドラッグ連続塗り時に spawn のトグル反転がちらつかないよう追加／解除方向を固定する */
  spawnMode?: 'toggle' | 'add' | 'remove';
}

export interface StageTilePaintResult {
  stage: Stage;
  changed: boolean;
  reason: 'applied' | 'noop_none' | 'out_of_bounds' | 'chief_protected' | 'unchanged';
  /** spawn ブラシ適用時の実動作（連続ドラッグの後続マスへ引き継ぐため） */
  resolvedSpawnMode?: 'add' | 'remove';
}

export interface StageTileSummary {
  blockedCount: number;
  allyBlockedCount: number;
  spawnCount: number;
  hasChief: boolean;
  chiefPos: GridPos | null;
}

export interface EnemyStatsPatch {
  hp?: number | null;
  def?: number | null;
  mdf?: number | null;
}

export interface EnemySpawnPatch {
  pos?: GridPos;
  appear_f?: number;
  targetable_f?: number;
  despawn_f?: number | null;
}

export interface EnemyUpdatePatch {
  name?: LocalizedText;
  classification?: EnemyInstance['classification'];
  wave_id?: string | null;
  stats?: EnemyStatsPatch;
  footprint?: FootprintDims;
  allow_ally_overlap?: boolean;
  spawn?: EnemySpawnPatch;
  core_spec?: Partial<EnemyCoreSpec>;
}

export interface EnemyMutationResult {
  stage: Stage;
  changed: boolean;
}

export interface EnemyAddResult {
  stage: Stage;
  enemy: EnemyInstance;
}

export interface EnemyPathPoint {
  f: number;
  pos: GridPos;
}

export interface EnemyPathPointInput {
  f?: number;
  pos?: GridPos;
  /** path が空の状態で最初の経由地を追加する際、spawn.pos / appear_f を始点として自動固定するか（既定 true） */
  seedOrigin?: boolean;
}

export interface EnemyPathPointPatch {
  f?: number;
  pos?: GridPos;
}

export interface EnemyPathBlockedCheck {
  blockedPointIndices: number[];
  blockedSegmentIndices: number[];
  hasBlockedCollision: boolean;
}

/** 正本 StageWaveSchema の次 Wave 移行方式（timeout_f 数値あり＝全滅湧き早め＋タイムアウト上限、null＝全滅待ちのみ） */
export type StageWaveTriggerMode = 'clear_or_timeout' | 'clear_only';

export interface StageWaveAddOptions {
  name?: LocalizedText;
  initial_delay_f?: number;
  triggerMode?: StageWaveTriggerMode;
  timeout_f?: number | null;
  next_wave_delay_f?: number;
}

export interface StageWaveAddResult {
  stage: Stage;
  wave: StageWave;
}

export interface StageWaveUpdatePatch {
  name?: LocalizedText | null;
  initial_delay_f?: number;
  triggerMode?: StageWaveTriggerMode;
  timeout_f?: number | null;
  next_wave_delay_f?: number;
}

export interface StageMetaUpdatePatch {
  name?: LocalizedText;
  description?: LocalizedText | null;
  time_limit_f?: number;
  chief_enabled?: boolean;
  initial_chief_energy?: number | null;
  move_limit?: number | null;
  initial_moves?: number | null;
  move_restriction?: ConcreteAreaSpec | null;
  move_restriction_anchor?: MoveRestrictionAnchor | null;
}

export interface CreateBlankStageOptions {
  idPrefix?: string;
  name?: LocalizedText;
  description?: LocalizedText;
  /** 右端標準湧き口 (7,1)-(7,3) を配置するか（既定 true。false で完全白紙） */
  includeDefaultSpawns?: boolean;
  /** 編集開始用の初期ダミー敵 1 体を配置するか（既定 false） */
  includeDummyEnemy?: boolean;
  timeLimitF?: number;
  chiefEnabled?: boolean;
  initialChiefEnergy?: number;
  moveLimit?: number;
  moveRestriction?: ConcreteAreaSpec;
  moveRestrictionAnchor?: MoveRestrictionAnchor;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function clampInt(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) {
    return fallback;
  }
  return Math.max(min, Math.min(max, Math.round(value)));
}

function sanitizeOptionalNonNegativeNumber(
  value: number | null | undefined,
  fallback: number | null
): number | null {
  if (value === null) {
    return null;
  }
  if (value === undefined || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.max(0, Math.round(value * 100) / 100);
}

export function cloneStage(stage: Stage): Stage {
  if (typeof structuredClone === 'function') {
    return structuredClone(stage);
  }
  return JSON.parse(JSON.stringify(stage)) as Stage;
}

function deepEqualStageValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) {
    return true;
  }
  if (typeof a !== typeof b || a === null || b === null) {
    return false;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      return false;
    }
    for (let i = 0; i < a.length; i += 1) {
      if (!deepEqualStageValue(a[i], b[i])) {
        return false;
      }
    }
    return true;
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const keysA = Object.keys(a).filter((k) => a[k] !== undefined);
    const keysB = Object.keys(b).filter((k) => b[k] !== undefined);
    if (keysA.length !== keysB.length) {
      return false;
    }
    for (const key of keysA) {
      if (!Object.prototype.hasOwnProperty.call(b, key)) {
        return false;
      }
      if (!deepEqualStageValue(a[key], b[key])) {
        return false;
      }
    }
    return true;
  }
  return false;
}

export function areStagesEqual(a: Stage, b: Stage): boolean {
  return deepEqualStageValue(a, b);
}

// ---- 1. Undo / Redo 履歴管理 ----

export function createStageEditorState(
  baseStage: Stage,
  maxHistory = DEFAULT_MAX_STAGE_HISTORY
): StageEditorState {
  const base = cloneStage(baseStage);
  return {
    baseStage: base,
    draftStage: cloneStage(base),
    past: [],
    future: [],
    isDirty: false,
    maxHistory: Math.max(1, Math.floor(maxHistory)),
  };
}

export function commitStageEdit(state: StageEditorState, nextStage: Stage): StageEditorState {
  if (areStagesEqual(state.draftStage, nextStage)) {
    return state;
  }
  const nextPast = [...state.past, cloneStage(state.draftStage)];
  if (nextPast.length > state.maxHistory) {
    nextPast.splice(0, nextPast.length - state.maxHistory);
  }
  const clonedNext = cloneStage(nextStage);
  return {
    ...state,
    draftStage: clonedNext,
    past: nextPast,
    future: [],
    isDirty: !areStagesEqual(state.baseStage, clonedNext),
  };
}

export function previewStageEdit(state: StageEditorState, nextStage: Stage): StageEditorState {
  if (areStagesEqual(state.draftStage, nextStage)) {
    return state;
  }
  const clonedNext = cloneStage(nextStage);
  return {
    ...state,
    draftStage: clonedNext,
    isDirty: !areStagesEqual(state.baseStage, clonedNext),
  };
}

export function finalizeStageDragEdit(
  state: StageEditorState,
  beforeDragStage: Stage,
  afterDragStage: Stage
): StageEditorState {
  if (areStagesEqual(beforeDragStage, afterDragStage)) {
    return previewStageEdit(state, beforeDragStage);
  }
  const nextPast = [...state.past, cloneStage(beforeDragStage)];
  if (nextPast.length > state.maxHistory) {
    nextPast.splice(0, nextPast.length - state.maxHistory);
  }
  const clonedAfter = cloneStage(afterDragStage);
  return {
    ...state,
    draftStage: clonedAfter,
    past: nextPast,
    future: [],
    isDirty: !areStagesEqual(state.baseStage, clonedAfter),
  };
}

export function undoStageEdit(state: StageEditorState): StageEditorState {
  if (state.past.length === 0) {
    return state;
  }
  const previous = state.past[state.past.length - 1]!;
  const nextPast = state.past.slice(0, -1);
  const nextFuture = [cloneStage(state.draftStage), ...state.future];
  const restored = cloneStage(previous);
  return {
    ...state,
    draftStage: restored,
    past: nextPast,
    future: nextFuture,
    isDirty: !areStagesEqual(state.baseStage, restored),
  };
}

export function redoStageEdit(state: StageEditorState): StageEditorState {
  if (state.future.length === 0) {
    return state;
  }
  const next = state.future[0]!;
  const nextFuture = state.future.slice(1);
  const nextPast = [...state.past, cloneStage(state.draftStage)];
  if (nextPast.length > state.maxHistory) {
    nextPast.splice(0, nextPast.length - state.maxHistory);
  }
  const restored = cloneStage(next);
  return {
    ...state,
    draftStage: restored,
    past: nextPast,
    future: nextFuture,
    isDirty: !areStagesEqual(state.baseStage, restored),
  };
}

export function resetStageEdits(state: StageEditorState): StageEditorState {
  if (!state.isDirty && state.past.length === 0 && state.future.length === 0) {
    return state;
  }
  return createStageEditorState(state.baseStage, state.maxHistory);
}

// ---- 2. 盤面タイル属性ペイント純粋操作（相互排他・決定論的整列保証） ----

export function normalizeStageTileList(
  tiles: readonly GridPos[] | undefined,
  cols: number,
  rows: number
): GridPos[] {
  if (!tiles || tiles.length === 0) {
    return [];
  }
  const seen = new Set<string>();
  const out: GridPos[] = [];
  for (const pos of tiles) {
    if (
      !Number.isInteger(pos.x) ||
      !Number.isInteger(pos.y) ||
      pos.x < 0 ||
      pos.x >= cols ||
      pos.y < 0 ||
      pos.y >= rows
    ) {
      continue;
    }
    const key = `${pos.x},${pos.y}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push({ x: pos.x, y: pos.y });
    }
  }
  out.sort((a, b) => (a.y !== b.y ? a.y - b.y : a.x - b.x));
  return out;
}

function removeTile(tiles: readonly GridPos[], x: number, y: number): GridPos[] {
  return tiles.filter((t) => !(t.x === x && t.y === y));
}

function hasTile(tiles: readonly GridPos[], x: number, y: number): boolean {
  return tiles.some((t) => t.x === x && t.y === y);
}

export function applyStageTilePaint(
  stage: Stage,
  x: number,
  y: number,
  tool: StagePaintTool,
  options: StageTilePaintOptions = {}
): StageTilePaintResult {
  if (tool === 'none') {
    return { stage, changed: false, reason: 'noop_none' };
  }
  if (!isStageTileInBounds(stage, x, y)) {
    return { stage, changed: false, reason: 'out_of_bounds' };
  }

  const { cols, rows, chief_pos } = stage.grid;
  const isChiefTile = chief_pos !== undefined && chief_pos.x === x && chief_pos.y === y;

  // chief_pos と一致するマスへの岩('blocked')塗布は拒否／無操作として TILE_CONFLICT を構造的に防止する
  if (tool === 'blocked' && isChiefTile) {
    return { stage, changed: false, reason: 'chief_protected' };
  }

  const next = cloneStage(stage);
  let blocked = normalizeStageTileList(next.grid.blocked_tiles, cols, rows);
  let allyBlocked = normalizeStageTileList(next.grid.ally_blocked_tiles, cols, rows);
  let spawns = normalizeStageTileList(next.grid.spawn_tiles, cols, rows);
  let nextChief = next.grid.chief_pos ? { x: next.grid.chief_pos.x, y: next.grid.chief_pos.y } : undefined;
  let resolvedSpawnMode: 'add' | 'remove' | undefined;

  switch (tool) {
    case 'blocked': {
      allyBlocked = removeTile(allyBlocked, x, y);
      spawns = removeTile(spawns, x, y);
      if (!hasTile(blocked, x, y)) {
        blocked.push({ x, y });
      }
      break;
    }
    case 'ally_blocked': {
      blocked = removeTile(blocked, x, y);
      if (!hasTile(allyBlocked, x, y)) {
        allyBlocked.push({ x, y });
      }
      break;
    }
    case 'normal': {
      blocked = removeTile(blocked, x, y);
      allyBlocked = removeTile(allyBlocked, x, y);
      spawns = removeTile(spawns, x, y);
      break;
    }
    case 'spawn': {
      const exists = hasTile(spawns, x, y);
      const mode = options.spawnMode ?? 'toggle';
      const shouldAdd = mode === 'add' ? true : mode === 'remove' ? false : !exists;
      resolvedSpawnMode = shouldAdd ? 'add' : 'remove';
      if (shouldAdd) {
        blocked = removeTile(blocked, x, y);
        if (!exists) {
          spawns.push({ x, y });
        }
      } else {
        spawns = removeTile(spawns, x, y);
      }
      break;
    }
    case 'chief': {
      blocked = removeTile(blocked, x, y);
      nextChief = { x, y };
      break;
    }
  }

  next.grid = {
    ...next.grid,
    blocked_tiles: normalizeStageTileList(blocked, cols, rows),
    ally_blocked_tiles: normalizeStageTileList(allyBlocked, cols, rows),
    spawn_tiles: normalizeStageTileList(spawns, cols, rows),
    ...(nextChief !== undefined ? { chief_pos: nextChief } : {}),
  };

  if (areStagesEqual(stage, next)) {
    return { stage, changed: false, reason: 'unchanged', resolvedSpawnMode };
  }
  return { stage: next, changed: true, reason: 'applied', resolvedSpawnMode };
}

export function clearStageRestrictedTiles(stage: Stage): EnemyMutationResult {
  const blockedCount = (stage.grid.blocked_tiles ?? []).length;
  const allyBlockedCount = (stage.grid.ally_blocked_tiles ?? []).length;
  if (blockedCount === 0 && allyBlockedCount === 0) {
    return { stage, changed: false };
  }
  const next = cloneStage(stage);
  next.grid.blocked_tiles = [];
  next.grid.ally_blocked_tiles = [];
  return { stage: next, changed: true };
}

export function summarizeStageTiles(stage: Pick<Stage, 'grid'>): StageTileSummary {
  return {
    blockedCount: (stage.grid.blocked_tiles ?? []).length,
    allyBlockedCount: (stage.grid.ally_blocked_tiles ?? []).length,
    spawnCount: (stage.grid.spawn_tiles ?? []).length,
    hasChief: stage.grid.chief_pos !== undefined,
    chiefPos: stage.grid.chief_pos ? { ...stage.grid.chief_pos } : null,
  };
}

// ---- 3. 敵ユニット CRUD ＆ スペック更新純粋操作 ----

export function clampEnemyOriginPos(
  stage: Pick<Stage, 'grid'>,
  pos: GridPos,
  footprint: FootprintDims
): GridPos {
  const w = Math.max(1, Math.min(stage.grid.cols, Math.round(footprint.w)));
  const h = Math.max(1, Math.min(stage.grid.rows, Math.round(footprint.h)));
  const maxX = Math.max(0, stage.grid.cols - w);
  const maxY = Math.max(0, stage.grid.rows - h);
  return {
    x: clampInt(pos.x, 0, maxX, 0),
    y: clampInt(pos.y, 0, maxY, 0),
  };
}

export function normalizeEnemyCoreSpec(coreSpec: EnemyCoreSpec): EnemyCoreSpec {
  const breakDurationF = clampInt(coreSpec.break_duration_f, 0, 99999, 150);
  if (!coreSpec.has_core) {
    return {
      has_core: false,
      initial_state: 'none',
      initial_cores: 0,
      break_duration_f: breakDurationF,
      expose_events: [],
    };
  }

  let initialState = coreSpec.initial_state;
  if (initialState === 'none') {
    initialState = coreSpec.initial_cores > 0 ? 'exposed' : 'hidden';
  }
  const initialCores =
    initialState === 'exposed'
      ? clampInt(coreSpec.initial_cores, 1, 99, 1)
      : 0;

  const normalizedEvents: EnemyExposeEvent[] = (coreSpec.expose_events ?? []).map((ev) => {
    const count = clampInt(ev.count, 1, 99, 1);
    if (ev.clock === 'hp_pct') {
      const pct = Number.isFinite(ev.pct) ? Math.max(0, Math.min(100, Number(ev.pct))) : 50;
      const fallbackF =
        ev.fallback_f !== undefined ? clampInt(ev.fallback_f, 0, 99999, 90) : undefined;
      return {
        clock: 'hp_pct',
        pct,
        ...(fallbackF !== undefined ? { fallback_f: fallbackF } : {}),
        count,
        ...(ev.note !== undefined ? { note: ev.note } : {}),
      };
    }
    const atF = clampInt(ev.at_f ?? 0, 0, 99999, 0);
    return {
      clock: ev.clock,
      at_f: atF,
      count,
      ...(ev.note !== undefined ? { note: ev.note } : {}),
    };
  });

  return {
    has_core: true,
    initial_state: initialState,
    initial_cores: initialCores,
    break_duration_f: breakDurationF,
    expose_events: normalizedEvents,
  };
}

export function generateUniqueEnemyId(stage: Stage, basePrefix = 'enemy'): string {
  const existing = new Set(stage.enemies.map((e) => e.instance_id));
  const cleanPrefix = basePrefix.trim().replace(/[^a-zA-Z0-9_-]/g, '_') || 'enemy';
  let seq = 1;
  while (existing.has(`${cleanPrefix}_${seq}`)) {
    seq += 1;
  }
  return `${cleanPrefix}_${seq}`;
}

export function findEmptyTileForNewEnemy(stage: Stage): GridPos {
  const { cols, rows, chief_pos } = stage.grid;
  const blocked = new Set((stage.grid.blocked_tiles ?? []).map((t) => `${t.x},${t.y}`));
  const occupied = new Set<string>();
  for (const enemy of stage.enemies) {
    const dims = resolveEnemyFootprintDims(enemy);
    for (let dy = 0; dy < dims.h; dy += 1) {
      for (let dx = 0; dx < dims.w; dx += 1) {
        occupied.add(`${enemy.spawn.pos.x + dx},${enemy.spawn.pos.y + dy}`);
      }
    }
  }
  const chiefKey = chief_pos ? `${chief_pos.x},${chief_pos.y}` : null;

  // 1. 優先: 岩でなく空きのある敵湧き口
  for (const sp of stage.grid.spawn_tiles ?? []) {
    const key = `${sp.x},${sp.y}`;
    if (isStageTileInBounds(stage, sp.x, sp.y) && !blocked.has(key) && !occupied.has(key)) {
      return { x: sp.x, y: sp.y };
    }
  }

  // 2. 次点: 右列から中央行優先で岩・局長マス・既存敵と重ならない空きマス
  const centerY = Math.floor(rows / 2);
  const yOrder = Array.from({ length: rows }, (_, i) => i).sort(
    (a, b) => Math.abs(a - centerY) - Math.abs(b - centerY) || a - b
  );
  for (let x = cols - 1; x >= 0; x -= 1) {
    for (const y of yOrder) {
      const key = `${x},${y}`;
      if (!blocked.has(key) && key !== chiefKey && !occupied.has(key)) {
        return { x, y };
      }
    }
  }

  // 3. 最終フォールバック: 岩でない任意のマス、それも無ければ右中央
  for (let x = cols - 1; x >= 0; x -= 1) {
    for (const y of yOrder) {
      const key = `${x},${y}`;
      if (!blocked.has(key)) {
        return { x, y };
      }
    }
  }
  return { x: Math.max(0, cols - 1), y: centerY };
}

export function addStageEnemy(
  stage: Stage,
  options: {
    classification?: EnemyInstance['classification'];
    name?: LocalizedText;
  } = {}
): EnemyAddResult {
  const next = cloneStage(stage);
  const instanceId = generateUniqueEnemyId(next, 'enemy');
  const seqMatch = /(\d+)$/.exec(instanceId);
  const seqNum = seqMatch ? seqMatch[1] : String(next.enemies.length + 1);
  const pos = findEmptyTileForNewEnemy(next);
  const classification = options.classification ?? 'normal';
  const defaultDef = classification === 'boss' ? 600 : classification === 'elite' ? 450 : 300;
  const firstWaveId = next.waves && next.waves.length > 0 ? next.waves[0]!.id : undefined;

  const newEnemy: EnemyInstance = {
    instance_id: instanceId,
    name: options.name ?? {
      ja: `新規敵 ${seqNum}`,
      en: `New Enemy ${seqNum}`,
    },
    classification,
    size: '1x1',
    allow_ally_overlap: false,
    ...(firstWaveId !== undefined ? { wave_id: firstWaveId } : {}),
    stats: {
      hp: null,
      def: defaultDef,
      mdf: defaultDef,
    },
    spawn: {
      pos,
      appear_f: 0,
      targetable_f: 0,
    },
    core_spec: {
      has_core: false,
      initial_state: 'none',
      initial_cores: 0,
      break_duration_f: 150,
      expose_events: [],
    },
    path: [],
  };

  next.enemies.push(newEnemy);
  return { stage: next, enemy: newEnemy };
}

function appendCopySuffixToLocalizedText(text: LocalizedText): LocalizedText {
  if (typeof text === 'string') {
    return `${text} (Copy)`;
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(text)) {
    out[k] = k === 'ja' ? `${v} (複製)` : `${v} (Copy)`;
  }
  return out;
}

export function duplicateStageEnemy(stage: Stage, enemyId: string): EnemyAddResult | null {
  const idx = stage.enemies.findIndex((e) => e.instance_id === enemyId);
  if (idx < 0) {
    return null;
  }
  const next = cloneStage(stage);
  const original = next.enemies[idx]!;
  const existing = new Set(next.enemies.map((e) => e.instance_id));
  let copyId = `${enemyId}_copy`;
  let suffix = 2;
  while (existing.has(copyId)) {
    copyId = `${enemyId}_copy${suffix}`;
    suffix += 1;
  }

  const copy: EnemyInstance =
    typeof structuredClone === 'function'
      ? structuredClone(original)
      : (JSON.parse(JSON.stringify(original)) as EnemyInstance);
  copy.instance_id = copyId;
  copy.name = appendCopySuffixToLocalizedText(copy.name);

  // 1x1 等の小型敵は複製時に見分けやすい空きマスがあれば優先配置（大型敵は元位置を維持）
  const dims = resolveEnemyFootprintDims(copy);
  if (dims.w === 1 && dims.h === 1) {
    const candidate = findEmptyTileForNewEnemy(next);
    if (
      candidate.x !== original.spawn.pos.x ||
      candidate.y !== original.spawn.pos.y
    ) {
      const oldSpawnPos = { ...copy.spawn.pos };
      copy.spawn.pos = candidate;
      if (
        copy.path.length > 0 &&
        copy.path[0]!.pos.x === oldSpawnPos.x &&
        copy.path[0]!.pos.y === oldSpawnPos.y
      ) {
        copy.path[0]!.pos = { ...candidate };
      }
    }
  }

  next.enemies.splice(idx + 1, 0, copy);
  return { stage: next, enemy: copy };
}

export function removeStageEnemy(stage: Stage, enemyId: string): EnemyMutationResult {
  const idx = stage.enemies.findIndex((e) => e.instance_id === enemyId);
  if (idx < 0) {
    return { stage, changed: false };
  }
  const next = cloneStage(stage);
  next.enemies.splice(idx, 1);

  // 削除した敵を参照している pending_verifications のスコープ参照を安全に掃除する
  if (next.pending_verifications && next.pending_verifications.length > 0) {
    const cleaned = [];
    for (const item of next.pending_verifications) {
      if (item.scope?.enemy_ids && item.scope.enemy_ids.includes(enemyId)) {
        const remainingIds = item.scope.enemy_ids.filter((id) => id !== enemyId);
        if (remainingIds.length === 0) {
          continue;
        }
        cleaned.push({
          ...item,
          scope: {
            ...item.scope,
            enemy_ids: remainingIds,
          },
        });
      } else {
        cleaned.push(item);
      }
    }
    next.pending_verifications = cleaned.length > 0 ? cleaned : undefined;
  }

  return { stage: next, changed: true };
}

export function updateEnemyLocalizedName(
  current: LocalizedText,
  locale: Locale,
  nextValue: string
): LocalizedText {
  const trimmed = nextValue.trim();
  if (trimmed.length === 0) {
    return current;
  }
  if (typeof current === 'string') {
    return trimmed;
  }
  return {
    ...current,
    [locale]: trimmed,
  };
}

export function updateStageEnemy(
  stage: Stage,
  enemyId: string,
  patch: EnemyUpdatePatch
): EnemyMutationResult {
  const idx = stage.enemies.findIndex((e) => e.instance_id === enemyId);
  if (idx < 0) {
    return { stage, changed: false };
  }

  const next = cloneStage(stage);
  const enemy = next.enemies[idx]!;
  const oldSpawnPos = { ...enemy.spawn.pos };
  const oldAppearF = enemy.spawn.appear_f;

  if (patch.name !== undefined) {
    enemy.name = patch.name;
  }
  if (patch.classification !== undefined) {
    enemy.classification = patch.classification;
  }
  if (patch.wave_id !== undefined) {
    if (patch.wave_id === null || patch.wave_id === '') {
      delete enemy.wave_id;
    } else if (next.waves?.some((w) => w.id === patch.wave_id)) {
      enemy.wave_id = patch.wave_id;
    }
  }
  if (patch.stats !== undefined) {
    enemy.stats = {
      hp:
        patch.stats.hp !== undefined
          ? sanitizeOptionalNonNegativeNumber(patch.stats.hp, enemy.stats.hp)
          : enemy.stats.hp,
      def:
        patch.stats.def !== undefined
          ? sanitizeOptionalNonNegativeNumber(patch.stats.def, enemy.stats.def)
          : enemy.stats.def,
      mdf:
        patch.stats.mdf !== undefined
          ? sanitizeOptionalNonNegativeNumber(patch.stats.mdf, enemy.stats.mdf)
          : enemy.stats.mdf,
    };
  }
  if (patch.allow_ally_overlap !== undefined) {
    enemy.allow_ally_overlap = Boolean(patch.allow_ally_overlap);
  }

  // フットプリント寸法変更時は盤面サイズへクランプし、spawn.pos および全 path キーフレームも安全クランプする
  let dims = resolveEnemyFootprintDims(enemy);
  if (patch.footprint !== undefined) {
    const w = clampInt(patch.footprint.w, 1, next.grid.cols, dims.w);
    const h = clampInt(patch.footprint.h, 1, next.grid.rows, dims.h);
    dims = { w, h };
    enemy.size = `${w}x${h}`;
    if (w === 1 && h === 1) {
      delete enemy.footprint;
    } else {
      enemy.footprint = { w, h };
    }
  }

  if (patch.spawn !== undefined) {
    if (patch.spawn.pos !== undefined) {
      enemy.spawn.pos = clampEnemyOriginPos(next, patch.spawn.pos, dims);
    }
    if (patch.spawn.appear_f !== undefined) {
      enemy.spawn.appear_f = clampInt(patch.spawn.appear_f, 0, 99999, enemy.spawn.appear_f);
    }
    if (patch.spawn.targetable_f !== undefined) {
      enemy.spawn.targetable_f = clampInt(
        patch.spawn.targetable_f,
        0,
        99999,
        enemy.spawn.targetable_f
      );
    }
    if (patch.spawn.despawn_f !== undefined) {
      if (patch.spawn.despawn_f === null) {
        delete enemy.spawn.despawn_f;
      } else {
        enemy.spawn.despawn_f = clampInt(patch.spawn.despawn_f, 0, 99999, enemy.spawn.appear_f);
      }
    }
  }

  // フットプリント変更後に spawn.pos が盤面外へはみ出さないよう必ずクランプ
  enemy.spawn.pos = clampEnemyOriginPos(next, enemy.spawn.pos, dims);

  // getEnemyPositionAt は path.length > 0 のとき path[0] を最優先するため、
  // 初期位置キーフレームが旧 spawn.pos と一致していた場合は新 spawn.pos / appear_f へ同期する
  if (enemy.path.length > 0) {
    const first = enemy.path[0]!;
    const firstMatchedSpawnPos = first.pos.x === oldSpawnPos.x && first.pos.y === oldSpawnPos.y;
    const firstMatchedAppearF = first.f === oldAppearF;
    if (firstMatchedSpawnPos && (enemy.path.length === 1 || firstMatchedAppearF)) {
      first.pos = { ...enemy.spawn.pos };
    }
    if (enemy.path.length === 1 && firstMatchedAppearF) {
      first.f = enemy.spawn.appear_f;
    }
    // 全経路キーフレームもフットプリント内に収まるようクランプし safety_guard 違反を構造的に防止
    enemy.path = enemy.path.map((kf) => ({
      f: Math.max(0, Math.round(kf.f)),
      pos: clampEnemyOriginPos(next, kf.pos, dims),
    }));
  }

  if (patch.core_spec !== undefined) {
    const merged: EnemyCoreSpec = {
      ...enemy.core_spec,
      ...patch.core_spec,
    };
    enemy.core_spec = normalizeEnemyCoreSpec(merged);
  }

  if (areStagesEqual(stage, next)) {
    return { stage, changed: false };
  }
  return { stage: next, changed: true };
}

export function addEnemyExposeEvent(
  stage: Stage,
  enemyId: string,
  event: Partial<EnemyExposeEvent> = {}
): EnemyMutationResult {
  const enemy = stage.enemies.find((e) => e.instance_id === enemyId);
  if (!enemy) {
    return { stage, changed: false };
  }
  const clock = event.clock ?? 'stage_f';
  const lastAtF =
    enemy.core_spec.expose_events.length > 0
      ? (enemy.core_spec.expose_events[enemy.core_spec.expose_events.length - 1]!.at_f ?? 0)
      : Math.max(0, enemy.spawn.appear_f);
  const newEvent: EnemyExposeEvent =
    clock === 'hp_pct'
      ? {
          clock: 'hp_pct',
          pct: event.pct ?? 50,
          fallback_f: event.fallback_f ?? lastAtF + 60,
          count: Math.max(1, Math.round(event.count ?? 1)),
          ...(event.note !== undefined ? { note: event.note } : {}),
        }
      : {
          clock,
          at_f: event.at_f ?? (enemy.core_spec.expose_events.length === 0 ? Math.max(90, lastAtF) : lastAtF + 60),
          count: Math.max(1, Math.round(event.count ?? 1)),
          ...(event.note !== undefined ? { note: event.note } : {}),
        };

  return updateStageEnemy(stage, enemyId, {
    core_spec: {
      has_core: true,
      initial_state:
        enemy.core_spec.initial_state === 'none' ? 'hidden' : enemy.core_spec.initial_state,
      expose_events: [...enemy.core_spec.expose_events, newEvent],
    },
  });
}

export function updateEnemyExposeEvent(
  stage: Stage,
  enemyId: string,
  eventIndex: number,
  patch: Partial<EnemyExposeEvent>
): EnemyMutationResult {
  const enemy = stage.enemies.find((e) => e.instance_id === enemyId);
  if (!enemy || eventIndex < 0 || eventIndex >= enemy.core_spec.expose_events.length) {
    return { stage, changed: false };
  }
  const nextEvents = enemy.core_spec.expose_events.map((ev, i) => {
    if (i !== eventIndex) return ev;
    const nextClock = patch.clock ?? ev.clock;
    const nextCount = patch.count ?? ev.count;
    const nextNote = patch.note !== undefined ? patch.note : ev.note;
    if (nextClock === 'hp_pct') {
      return {
        clock: 'hp_pct' as const,
        pct: patch.pct ?? ev.pct ?? 50,
        fallback_f: patch.fallback_f ?? ev.fallback_f ?? ev.at_f ?? 90,
        count: nextCount,
        ...(nextNote !== undefined ? { note: nextNote } : {}),
      };
    }
    return {
      clock: nextClock,
      at_f: patch.at_f ?? ev.at_f ?? ev.fallback_f ?? 0,
      count: nextCount,
      ...(nextNote !== undefined ? { note: nextNote } : {}),
    };
  });

  return updateStageEnemy(stage, enemyId, {
    core_spec: {
      expose_events: nextEvents,
    },
  });
}

export function removeEnemyExposeEvent(
  stage: Stage,
  enemyId: string,
  eventIndex: number
): EnemyMutationResult {
  const enemy = stage.enemies.find((e) => e.instance_id === enemyId);
  if (!enemy || eventIndex < 0 || eventIndex >= enemy.core_spec.expose_events.length) {
    return { stage, changed: false };
  }
  const nextEvents = enemy.core_spec.expose_events.filter((_, i) => i !== eventIndex);
  return updateStageEnemy(stage, enemyId, {
    core_spec: {
      expose_events: nextEvents,
    },
  });
}

// 敵の最大コア数サマリ（初期露出コア数と露出イベント最大値の大きい方）
export function getEnemyMaxCoreCount(enemy: EnemyInstance): number {
  if (!enemy.core_spec.has_core) {
    return 0;
  }
  let maxCores = enemy.core_spec.initial_cores;
  for (const ev of enemy.core_spec.expose_events) {
    if (ev.count > maxCores) {
      maxCores = ev.count;
    }
  }
  return maxCores;
}

// ---- 3.5. 敵移動パス（path キーフレーム）CRUD ＆ 岩衝突判定 ----

function findNearestFreeFrame(
  usedFrames: ReadonlySet<number>,
  desiredF: number,
  preferDirection: 1 | -1 = 1
): number {
  const clamped = clampInt(desiredF, 0, 99999, 0);
  if (!usedFrames.has(clamped)) {
    return clamped;
  }
  if (preferDirection < 0) {
    for (let f = clamped - 1; f >= 0; f -= 1) {
      if (!usedFrames.has(f)) {
        return f;
      }
    }
  }
  for (let f = clamped + 1; f <= 99999; f += 1) {
    if (!usedFrames.has(f)) {
      return f;
    }
  }
  for (let f = clamped - 1; f >= 0; f -= 1) {
    if (!usedFrames.has(f)) {
      return f;
    }
  }
  return clamped;
}

/**
 * 敵の移動パスを盤面内へクランプし、フレーム昇順・重複フレームなしの正規配列へ整列する。
 */
export function normalizeEnemyPath(
  stage: Pick<Stage, 'grid'>,
  path: ReadonlyArray<EnemyPathPoint>,
  footprint: FootprintDims
): EnemyPathPoint[] {
  if (path.length === 0) {
    return [];
  }
  const indexed = path.map((kf, idx) => ({
    idx,
    f: clampInt(kf.f, 0, 99999, 0),
    pos: clampEnemyOriginPos(stage, kf.pos, footprint),
  }));
  indexed.sort((a, b) => (a.f !== b.f ? a.f - b.f : a.idx - b.idx));

  const out: EnemyPathPoint[] = [];
  let prevF = -1;
  for (const item of indexed) {
    const f = item.f <= prevF ? Math.min(99999, prevF + 1) : item.f;
    prevF = f;
    out.push({ f, pos: item.pos });
  }
  return out;
}

export function addEnemyPathPoint(
  stage: Stage,
  enemyId: string,
  input: EnemyPathPointInput = {}
): EnemyMutationResult {
  const idx = stage.enemies.findIndex((e) => e.instance_id === enemyId);
  if (idx < 0) {
    return { stage, changed: false };
  }

  const next = cloneStage(stage);
  const enemy = next.enemies[idx]!;
  const dims = resolveEnemyFootprintDims(enemy);
  const existing = normalizeEnemyPath(next, enemy.path, dims);
  const spawnPos = clampEnemyOriginPos(next, enemy.spawn.pos, dims);

  const lastPoint = existing.length > 0 ? existing[existing.length - 1]! : null;
  const basePos = lastPoint ? lastPoint.pos : spawnPos;
  const defaultNextPos = clampEnemyOriginPos(
    next,
    { x: Math.max(0, basePos.x - 1), y: basePos.y },
    dims
  );
  const targetPos = input.pos ? clampEnemyOriginPos(next, input.pos, dims) : defaultNextPos;

  const working: EnemyPathPoint[] = [...existing];
  const shouldSeedOrigin = input.seedOrigin !== false && working.length === 0;

  const defaultF =
    lastPoint !== null
      ? Math.min(99999, lastPoint.f + DEFAULT_PATH_STEP_F)
      : Math.min(99999, enemy.spawn.appear_f + DEFAULT_PATH_STEP_F);
  const rawTargetF =
    input.f !== undefined ? clampInt(input.f, 0, 99999, defaultF) : defaultF;

  if (shouldSeedOrigin && rawTargetF > enemy.spawn.appear_f) {
    // getEnemyPositionAt は path.length > 0 で path[0] を最優先するため、
    // 空パスへの最初の経由地追加時は spawn.pos / appear_f を始点として自動アンカーする
    working.push({
      f: clampInt(enemy.spawn.appear_f, 0, 99999, 0),
      pos: spawnPos,
    });
  }

  const usedFrames = new Set(working.map((kf) => kf.f));
  const targetF = findNearestFreeFrame(usedFrames, rawTargetF, 1);
  working.push({ f: targetF, pos: targetPos });

  const normalized = normalizeEnemyPath(next, working, dims);
  enemy.path = normalized;
  if (normalized.length > 0) {
    // path[0].pos と spawn.pos の不整合（getEnemyPositionAt との乖離）を構造的に防止
    enemy.spawn.pos = { ...normalized[0]!.pos };
  }

  if (areStagesEqual(stage, next)) {
    return { stage, changed: false };
  }
  return { stage: next, changed: true };
}

export function updateEnemyPathPoint(
  stage: Stage,
  enemyId: string,
  pointIndex: number,
  patch: EnemyPathPointPatch
): EnemyMutationResult {
  const idx = stage.enemies.findIndex((e) => e.instance_id === enemyId);
  if (idx < 0) {
    return { stage, changed: false };
  }
  const origEnemy = stage.enemies[idx]!;
  if (pointIndex < 0 || pointIndex >= origEnemy.path.length) {
    return { stage, changed: false };
  }

  const next = cloneStage(stage);
  const enemy = next.enemies[idx]!;
  const dims = resolveEnemyFootprintDims(enemy);
  const current = enemy.path[pointIndex]!;

  const otherFrames = new Set<number>();
  enemy.path.forEach((kf, i) => {
    if (i !== pointIndex) {
      otherFrames.add(kf.f);
    }
  });

  let nextF = current.f;
  if (patch.f !== undefined) {
    const desired = clampInt(patch.f, 0, 99999, current.f);
    const dir: 1 | -1 = desired >= current.f ? 1 : -1;
    nextF = findNearestFreeFrame(otherFrames, desired, dir);
  }
  const nextPos =
    patch.pos !== undefined
      ? clampEnemyOriginPos(next, patch.pos, dims)
      : clampEnemyOriginPos(next, current.pos, dims);

  const updated = enemy.path.map((kf, i) =>
    i === pointIndex ? { f: nextF, pos: nextPos } : { f: kf.f, pos: { ...kf.pos } }
  );
  const normalized = normalizeEnemyPath(next, updated, dims);
  enemy.path = normalized;
  if (normalized.length > 0) {
    enemy.spawn.pos = { ...normalized[0]!.pos };
  }

  if (areStagesEqual(stage, next)) {
    return { stage, changed: false };
  }
  return { stage: next, changed: true };
}

export function removeEnemyPathPoint(
  stage: Stage,
  enemyId: string,
  pointIndex: number
): EnemyMutationResult {
  const idx = stage.enemies.findIndex((e) => e.instance_id === enemyId);
  if (idx < 0) {
    return { stage, changed: false };
  }
  const origEnemy = stage.enemies[idx]!;
  if (pointIndex < 0 || pointIndex >= origEnemy.path.length) {
    return { stage, changed: false };
  }

  const next = cloneStage(stage);
  const enemy = next.enemies[idx]!;
  const dims = resolveEnemyFootprintDims(enemy);
  const remaining = enemy.path.filter((_, i) => i !== pointIndex);
  const normalized = normalizeEnemyPath(next, remaining, dims);
  enemy.path = normalized;
  if (normalized.length > 0 && pointIndex === 0) {
    enemy.spawn.pos = { ...normalized[0]!.pos };
  }

  if (areStagesEqual(stage, next)) {
    return { stage, changed: false };
  }
  return { stage: next, changed: true };
}

export function clearEnemyPath(stage: Stage, enemyId: string): EnemyMutationResult {
  const idx = stage.enemies.findIndex((e) => e.instance_id === enemyId);
  if (idx < 0) {
    return { stage, changed: false };
  }
  const origEnemy = stage.enemies[idx]!;
  if (origEnemy.path.length === 0) {
    return { stage, changed: false };
  }
  const next = cloneStage(stage);
  next.enemies[idx]!.path = [];
  return { stage: next, changed: true };
}

/**
 * 敵の path キーフレームおよび区間補間が blocked_tiles（岩）へ侵入するかを軽量判定する。
 * lint.ts の ENEMY_ON_BLOCKED_TILE と同一の単一ソース canEnemyOccupyTile を使用する。
 */
export function checkEnemyPathBlockedCollision(
  stage: Pick<Stage, 'grid'>,
  enemy: EnemyInstance
): EnemyPathBlockedCheck {
  const dims = resolveEnemyFootprintDims(enemy);
  const sorted = [...enemy.path].sort((a, b) => a.f - b.f);
  const overlapsBlocked = (basePos: GridPos): boolean => {
    for (let dy = 0; dy < dims.h; dy += 1) {
      for (let dx = 0; dx < dims.w; dx += 1) {
        const tx = basePos.x + dx;
        const ty = basePos.y + dy;
        if (isStageTileInBounds(stage, tx, ty) && !canEnemyOccupyTile(stage, tx, ty)) {
          return true;
        }
      }
    }
    return false;
  };

  const blockedPointIndices: number[] = [];
  const blockedSegmentIndices: number[] = [];

  for (let i = 0; i < sorted.length; i += 1) {
    if (overlapsBlocked(sorted[i]!.pos)) {
      blockedPointIndices.push(i);
    }
  }

  for (let i = 0; i < sorted.length - 1; i += 1) {
    const k0 = sorted[i]!;
    const k1 = sorted[i + 1]!;
    if (overlapsBlocked(k0.pos) || overlapsBlocked(k1.pos)) {
      blockedSegmentIndices.push(i);
      continue;
    }
    if (k1.f <= k0.f) continue;
    const dx = k1.pos.x - k0.pos.x;
    const dy = k1.pos.y - k0.pos.y;
    if (dx === 0 && dy === 0) continue;
    const steps = Math.max(Math.abs(dx), Math.abs(dy)) * 2;
    let hit = false;
    for (let step = 1; step < steps; step += 1) {
      const t = step / steps;
      const midPos = { x: Math.round(k0.pos.x + dx * t), y: Math.round(k0.pos.y + dy * t) };
      if (overlapsBlocked(midPos)) {
        hit = true;
        break;
      }
    }
    if (hit) {
      blockedSegmentIndices.push(i);
    }
  }

  return {
    blockedPointIndices,
    blockedSegmentIndices,
    hasBlockedCollision: blockedPointIndices.length > 0 || blockedSegmentIndices.length > 0,
  };
}

// ---- 3.6. Wave 定義・移行トリガー CRUD ＆ 敵 Wave 帰属操作 ----

export function getStageWaveTriggerMode(wave: StageWave): StageWaveTriggerMode {
  return wave.timeout_f !== undefined && wave.timeout_f !== null
    ? 'clear_or_timeout'
    : 'clear_only';
}

export function normalizeStageWaves(
  waves: ReadonlyArray<StageWave> | undefined
): StageWave[] | undefined {
  if (!waves || waves.length === 0) {
    return undefined;
  }
  const sorted = waves
    .map((w, idx) => ({ w, idx }))
    .sort((a, b) => (a.w.order !== b.w.order ? a.w.order - b.w.order : a.idx - b.idx));

  return sorted.map(({ w }, idx) => {
    const normalized: StageWave = {
      id: w.id,
      ...(w.name !== undefined ? { name: w.name } : {}),
      order: idx + 1,
    };
    if (idx === 0) {
      normalized.initial_delay_f = clampInt(w.initial_delay_f ?? 0, 0, 99999, 0);
    }
    if (w.timeout_f !== undefined) {
      normalized.timeout_f =
        w.timeout_f === null ? null : clampInt(w.timeout_f, 0, 99999, DEFAULT_WAVE_TIMEOUT_F);
    }
    if (w.next_wave_delay_f !== undefined) {
      normalized.next_wave_delay_f = clampInt(w.next_wave_delay_f, 0, 99999, 0);
    }
    return normalized;
  });
}

export function generateUniqueWaveId(stage: Stage, basePrefix = 'wave'): string {
  const existing = new Set((stage.waves ?? []).map((w) => w.id));
  const cleanPrefix = basePrefix.trim().replace(/[^a-zA-Z0-9_-]/g, '_') || 'wave';
  let seq = 1;
  while (existing.has(`${cleanPrefix}_${seq}`)) {
    seq += 1;
  }
  return `${cleanPrefix}_${seq}`;
}

export function addStageWave(
  stage: Stage,
  options: StageWaveAddOptions = {}
): StageWaveAddResult {
  const next = cloneStage(stage);
  const existing = normalizeStageWaves(next.waves) ?? [];
  const waveId = generateUniqueWaveId(next, 'wave');
  const nextOrder = existing.length + 1;

  let timeoutF: number | null;
  if (options.triggerMode === 'clear_only') {
    timeoutF = null;
  } else if (options.triggerMode === 'clear_or_timeout') {
    timeoutF = clampInt(
      options.timeout_f ?? DEFAULT_WAVE_TIMEOUT_F,
      0,
      99999,
      DEFAULT_WAVE_TIMEOUT_F
    );
  } else if (options.timeout_f !== undefined) {
    timeoutF =
      options.timeout_f === null
        ? null
        : clampInt(options.timeout_f, 0, 99999, DEFAULT_WAVE_TIMEOUT_F);
  } else {
    // 末尾 Wave 既定は全滅待機（タイムアウトなし）
    timeoutF = null;
  }

  const newWave: StageWave = {
    id: waveId,
    name: options.name ?? {
      ja: `Wave ${nextOrder}`,
      en: `Wave ${nextOrder}`,
    },
    order: nextOrder,
    ...(nextOrder === 1
      ? { initial_delay_f: clampInt(options.initial_delay_f ?? 0, 0, 99999, 0) }
      : {}),
    timeout_f: timeoutF,
    next_wave_delay_f: clampInt(options.next_wave_delay_f ?? 0, 0, 99999, 0),
  };

  const normalized = normalizeStageWaves([...existing, newWave])!;
  next.waves = normalized;
  const created = normalized.find((w) => w.id === waveId) ?? newWave;
  return { stage: next, wave: created };
}

export function updateStageWave(
  stage: Stage,
  waveId: string,
  patch: StageWaveUpdatePatch
): EnemyMutationResult {
  const existing = normalizeStageWaves(stage.waves);
  if (!existing) {
    return { stage, changed: false };
  }
  const targetIdx = existing.findIndex((w) => w.id === waveId);
  if (targetIdx < 0) {
    return { stage, changed: false };
  }

  const next = cloneStage(stage);
  const updatedWaves = existing.map((w, idx) => {
    if (idx !== targetIdx) {
      return w;
    }
    const copy: StageWave = { ...w };
    if (patch.name !== undefined) {
      if (patch.name === null) {
        delete copy.name;
      } else {
        copy.name = patch.name;
      }
    }
    if (patch.initial_delay_f !== undefined && idx === 0) {
      copy.initial_delay_f = clampInt(patch.initial_delay_f, 0, 99999, copy.initial_delay_f ?? 0);
    }
    if (patch.triggerMode !== undefined) {
      if (patch.triggerMode === 'clear_only') {
        copy.timeout_f = null;
      } else {
        const baseTimeout =
          patch.timeout_f !== undefined && patch.timeout_f !== null
            ? patch.timeout_f
            : copy.timeout_f !== undefined && copy.timeout_f !== null
              ? copy.timeout_f
              : DEFAULT_WAVE_TIMEOUT_F;
        copy.timeout_f = clampInt(baseTimeout, 0, 99999, DEFAULT_WAVE_TIMEOUT_F);
      }
    } else if (patch.timeout_f !== undefined) {
      copy.timeout_f =
        patch.timeout_f === null
          ? null
          : clampInt(patch.timeout_f, 0, 99999, DEFAULT_WAVE_TIMEOUT_F);
    }
    if (patch.next_wave_delay_f !== undefined) {
      copy.next_wave_delay_f = clampInt(patch.next_wave_delay_f, 0, 99999, 0);
    }
    return copy;
  });

  next.waves = normalizeStageWaves(updatedWaves);
  if (areStagesEqual(stage, next)) {
    return { stage, changed: false };
  }
  return { stage: next, changed: true };
}

export function moveStageWave(
  stage: Stage,
  waveId: string,
  direction: 'up' | 'down'
): EnemyMutationResult {
  const existing = normalizeStageWaves(stage.waves);
  if (!existing || existing.length < 2) {
    return { stage, changed: false };
  }
  const idx = existing.findIndex((w) => w.id === waveId);
  if (idx < 0) {
    return { stage, changed: false };
  }
  const swapIdx = direction === 'up' ? idx - 1 : idx + 1;
  if (swapIdx < 0 || swapIdx >= existing.length) {
    return { stage, changed: false };
  }

  const next = cloneStage(stage);
  const reordered = [...existing];
  const a = reordered[idx]!;
  const b = reordered[swapIdx]!;
  reordered[idx] = { ...b, order: idx + 1 };
  reordered[swapIdx] = { ...a, order: swapIdx + 1 };
  next.waves = normalizeStageWaves(reordered);

  if (areStagesEqual(stage, next)) {
    return { stage, changed: false };
  }
  return { stage: next, changed: true };
}

export function removeStageWave(stage: Stage, waveId: string): EnemyMutationResult {
  const existing = normalizeStageWaves(stage.waves);
  if (!existing || !existing.some((w) => w.id === waveId)) {
    return { stage, changed: false };
  }

  const next = cloneStage(stage);
  const remaining = existing.filter((w) => w.id !== waveId);
  if (remaining.length === 0) {
    delete next.waves;
  } else {
    next.waves = normalizeStageWaves(remaining);
  }

  // 削除した Wave を参照していた敵の wave_id を安全に解除し、MISSING_REFERENCE を構造的に防止する
  for (const enemy of next.enemies) {
    if (enemy.wave_id === waveId) {
      delete enemy.wave_id;
    }
  }

  return { stage: next, changed: true };
}

export function setStageEnemyWave(
  stage: Stage,
  enemyId: string,
  waveId: string | null
): EnemyMutationResult {
  return updateStageEnemy(stage, enemyId, { wave_id: waveId });
}

// ---- 3.7. 白紙ステージ生成・ステージ基本メタ編集・クロスエディタ安全整合 ----

export function generateUniqueStageId(
  existingStageIds: Iterable<string>,
  basePrefix = 'custom_stage'
): string {
  const existing = new Set(existingStageIds);
  const cleanPrefix = basePrefix.trim().replace(/[^a-zA-Z0-9_-]/g, '_') || 'custom_stage';
  let seq = 1;
  while (existing.has(`${cleanPrefix}_${seq}`)) {
    seq += 1;
  }
  return `${cleanPrefix}_${seq}`;
}

export function createBlankStage(
  existingStageIds: Iterable<string>,
  options: CreateBlankStageOptions = {}
): Stage {
  const id = generateUniqueStageId(existingStageIds, options.idPrefix ?? 'custom_stage');
  const seqMatch = /(\d+)$/.exec(id);
  const seqNum = seqMatch ? seqMatch[1] : '1';
  const includeDefaultSpawns = options.includeDefaultSpawns ?? true;
  const includeDummyEnemy = options.includeDummyEnemy ?? false;
  const timeLimitF = clampInt(
    options.timeLimitF ?? DEFAULT_BLANK_STAGE_TIME_LIMIT_F,
    15,
    99999,
    DEFAULT_BLANK_STAGE_TIME_LIMIT_F
  );

  const stage: Stage = {
    id,
    name: options.name ?? {
      ja: `カスタムステージ ${seqNum}`,
      en: `Custom Stage ${seqNum}`,
    },
    ...(options.description !== undefined ? { description: options.description } : {}),
    grid: {
      cols: DEFAULT_BLANK_STAGE_COLS,
      rows: DEFAULT_BLANK_STAGE_ROWS,
      blocked_tiles: [],
      ally_blocked_tiles: [],
      spawn_tiles: includeDefaultSpawns
        ? [
            { x: 7, y: 1 },
            { x: 7, y: 2 },
            { x: 7, y: 3 },
          ]
        : [],
      chief_pos: { x: 0, y: 2 },
    },
    time_limit_f: timeLimitF,
    chief_enabled: options.chiefEnabled ?? true,
    ...(options.initialChiefEnergy !== undefined
      ? { initial_chief_energy: Math.max(0, Math.min(10, options.initialChiefEnergy)) }
      : {}),
    ...(options.moveLimit !== undefined
      ? { move_limit: clampInt(options.moveLimit, 0, 999, 35) }
      : {}),
    ...(options.moveRestriction !== undefined
      ? {
          move_restriction: options.moveRestriction,
          ...(options.moveRestrictionAnchor !== undefined
            ? { move_restriction_anchor: options.moveRestrictionAnchor }
            : {}),
        }
      : {}),
    stage_modifiers: [],
    enemies: [],
  };

  if (includeDummyEnemy) {
    const withEnemy = addStageEnemy(stage, {
      classification: 'normal',
      name: { ja: 'テスト敵 1', en: 'Test Enemy 1' },
    });
    return withEnemy.stage;
  }
  return stage;
}

export function updateLocalizedOptionalText(
  current: LocalizedText | undefined,
  locale: Locale,
  nextValue: string
): LocalizedText | null {
  const trimmed = nextValue.trim();
  if (trimmed.length === 0) {
    if (!current || typeof current === 'string') {
      return null;
    }
    const rest: Record<string, string> = {};
    for (const [k, v] of Object.entries(current)) {
      if (k !== locale && v.trim().length > 0) {
        rest[k] = v;
      }
    }
    return Object.keys(rest).length > 0 ? rest : null;
  }
  if (!current) {
    return { [locale]: trimmed };
  }
  if (typeof current === 'string') {
    return trimmed;
  }
  return {
    ...current,
    [locale]: trimmed,
  };
}

export function updateStageMeta(
  stage: Stage,
  patch: StageMetaUpdatePatch
): EnemyMutationResult {
  const next = cloneStage(stage);

  if (patch.name !== undefined) {
    next.name = patch.name;
  }
  if (patch.description !== undefined) {
    if (patch.description === null) {
      delete next.description;
    } else {
      next.description = patch.description;
    }
  }
  if (patch.time_limit_f !== undefined) {
    next.time_limit_f = clampInt(patch.time_limit_f, 15, 99999, next.time_limit_f);
  }
  if (patch.chief_enabled !== undefined) {
    next.chief_enabled = Boolean(patch.chief_enabled);
  }
  if (patch.initial_chief_energy !== undefined) {
    if (patch.initial_chief_energy === null) {
      delete next.initial_chief_energy;
    } else if (Number.isFinite(patch.initial_chief_energy)) {
      next.initial_chief_energy = Math.max(0, Math.min(10, Math.round(patch.initial_chief_energy * 100) / 100));
    }
  }
  if (patch.move_limit !== undefined) {
    if (patch.move_limit === null) {
      delete next.move_limit;
      delete next.initial_moves;
    } else if (Number.isFinite(patch.move_limit)) {
      const clampedLimit = clampInt(patch.move_limit, 0, 999, 35);
      next.move_limit = clampedLimit;
      if (next.initial_moves !== undefined && next.initial_moves > clampedLimit) {
        next.initial_moves = clampedLimit;
      }
    }
  }
  if (patch.initial_moves !== undefined) {
    if (patch.initial_moves === null) {
      delete next.initial_moves;
    } else if (Number.isFinite(patch.initial_moves)) {
      const upper = next.move_limit !== undefined ? next.move_limit : 999;
      next.initial_moves = clampInt(patch.initial_moves, 0, upper, upper);
    }
  }
  if (patch.move_restriction !== undefined) {
    if (patch.move_restriction === null) {
      delete next.move_restriction;
      delete next.move_restriction_anchor;
    } else {
      next.move_restriction = patch.move_restriction;
      if (next.move_restriction_anchor === undefined) {
        next.move_restriction_anchor = 'unit';
      }
    }
  }
  if (patch.move_restriction_anchor !== undefined) {
    if (patch.move_restriction_anchor === null) {
      delete next.move_restriction_anchor;
    } else if (next.move_restriction !== undefined) {
      next.move_restriction_anchor = patch.move_restriction_anchor;
    }
  }

  if (areStagesEqual(stage, next)) {
    return { stage, changed: false };
  }
  return { stage: next, changed: true };
}

/**
 * ステージ側での敵削除・Wave削除・白紙ステージ切替時に、チャート側に残存する旧ステージ参照
 * （stage_id / enemy_defeats / wave_clears / target_unit / 盤面外 initial_positions）を
 * 非破壊で安全整合した作業用 ChartFile を返す純粋ヘルパ。
 * 元のベースチャートを書き換えないため、元ステージへ戻した際や Undo 時にデータ消失しない。
 */
export function reconcileChartForStage(
  chart: ChartFile,
  stage: Stage,
  validAllyIds?: ReadonlySet<string>
): ChartFile {
  const stageEnemyIds = new Set(stage.enemies.map((e) => e.instance_id));
  const stageWaveIds = new Set((stage.waves ?? []).map((w) => w.id));
  const allyIds = validAllyIds ?? new Set(Object.keys(chart.initial_positions));

  let changed = chart.stage_id !== stage.id;

  // 1. enemy_defeats の存在しない敵 ID を安全除去
  let nextEnemyDefeats: Record<string, number> | undefined = chart.enemy_defeats;
  if (chart.enemy_defeats) {
    const kept: Record<string, number> = {};
    let removedAny = false;
    for (const [enemyId, f] of Object.entries(chart.enemy_defeats)) {
      if (stageEnemyIds.has(enemyId)) {
        kept[enemyId] = f;
      } else {
        removedAny = true;
      }
    }
    if (removedAny) {
      changed = true;
      nextEnemyDefeats = Object.keys(kept).length > 0 ? kept : undefined;
    }
  }

  // 2. wave_clears の存在しない Wave ID を安全除去
  let nextWaveClears: Record<string, number> | undefined = chart.wave_clears;
  if (chart.wave_clears) {
    const kept: Record<string, number> = {};
    let removedAny = false;
    for (const [waveId, f] of Object.entries(chart.wave_clears)) {
      if (stageWaveIds.has(waveId)) {
        kept[waveId] = f;
      } else {
        removedAny = true;
      }
    }
    if (removedAny) {
      changed = true;
      nextWaveClears = Object.keys(kept).length > 0 ? kept : undefined;
    }
  }

  // 3. initial_positions の盤面範囲外クランプ
  let nextInitialPositions = chart.initial_positions;
  const clampedInitial: Record<string, GridPos> = {};
  let clampedAnyInit = false;
  for (const [unitId, pos] of Object.entries(chart.initial_positions)) {
    const cx = clampInt(pos.x, 0, Math.max(0, stage.grid.cols - 1), 0);
    const cy = clampInt(pos.y, 0, Math.max(0, stage.grid.rows - 1), 0);
    if (cx !== pos.x || cy !== pos.y) {
      clampedAnyInit = true;
    }
    clampedInitial[unitId] = { x: cx, y: cy };
  }
  if (clampedAnyInit) {
    changed = true;
    nextInitialPositions = clampedInitial;
  }

  // 4. commands[*].target_unit に削除済み敵 ID が残っている場合は非破壊で解除
  let nextCommands = chart.commands;
  let updatedCommands = false;
  const mappedCommands = chart.commands.map((cmd) => {
    let nextCmd = cmd;
    if (
      cmd.target_unit !== undefined &&
      !stageEnemyIds.has(cmd.target_unit) &&
      !allyIds.has(cmd.target_unit)
    ) {
      updatedCommands = true;
      const { target_unit: _removed, ...rest } = nextCmd;
      nextCmd = rest;
    }
    if (nextCmd.target_pos !== undefined) {
      const tx = clampInt(nextCmd.target_pos.x, 0, Math.max(0, stage.grid.cols - 1), 0);
      const ty = clampInt(nextCmd.target_pos.y, 0, Math.max(0, stage.grid.rows - 1), 0);
      if (tx !== nextCmd.target_pos.x || ty !== nextCmd.target_pos.y) {
        updatedCommands = true;
        nextCmd = { ...nextCmd, target_pos: { x: tx, y: ty } };
      }
    }
    return nextCmd;
  });
  if (updatedCommands) {
    changed = true;
    nextCommands = mappedCommands;
  }

  if (!changed) {
    return chart;
  }

  const nextChart: ChartFile = {
    ...chart,
    stage_id: stage.id,
    initial_positions: nextInitialPositions,
    commands: nextCommands,
  };
  if (nextEnemyDefeats !== undefined) {
    nextChart.enemy_defeats = nextEnemyDefeats;
  } else {
    delete nextChart.enemy_defeats;
  }
  if (nextWaveClears !== undefined) {
    nextChart.wave_clears = nextWaveClears;
  } else {
    delete nextChart.wave_clears;
  }
  return nextChart;
}

// ---- 4. ラウンドトリップ保証 Stage YAML シリアライザ ----

export function serializeStageToYaml(stage: Stage): string {
  const { cols, rows } = stage.grid;
  const blocked = normalizeStageTileList(stage.grid.blocked_tiles, cols, rows);
  const allyBlocked = normalizeStageTileList(stage.grid.ally_blocked_tiles, cols, rows);
  const spawns = normalizeStageTileList(stage.grid.spawn_tiles, cols, rows);

  const gridPayload: Record<string, unknown> = {
    cols,
    rows,
  };
  if (blocked.length > 0) {
    gridPayload.blocked_tiles = blocked;
  }
  if (allyBlocked.length > 0) {
    gridPayload.ally_blocked_tiles = allyBlocked;
  }
  if (spawns.length > 0) {
    gridPayload.spawn_tiles = spawns;
  }
  if (stage.grid.chief_pos) {
    gridPayload.chief_pos = { x: stage.grid.chief_pos.x, y: stage.grid.chief_pos.y };
  }

  const payload: Record<string, unknown> = {
    id: stage.id,
    name: stage.name,
  };
  if (stage.description !== undefined) {
    payload.description = stage.description;
  }
  payload.grid = gridPayload;
  payload.time_limit_f = stage.time_limit_f;
  payload.chief_enabled = stage.chief_enabled;
  if (stage.initial_chief_energy !== undefined) {
    payload.initial_chief_energy = stage.initial_chief_energy;
  }
  if (stage.move_limit !== undefined) {
    payload.move_limit = stage.move_limit;
  }
  if (stage.initial_moves !== undefined) {
    payload.initial_moves = stage.initial_moves;
  }
  if (stage.move_restriction !== undefined) {
    payload.move_restriction = stage.move_restriction;
    if (stage.move_restriction_anchor !== undefined) {
      payload.move_restriction_anchor = stage.move_restriction_anchor;
    }
  }
  if (stage.move_recovery_events && stage.move_recovery_events.length > 0) {
    payload.move_recovery_events = stage.move_recovery_events;
  }
  const normalizedWaves = normalizeStageWaves(stage.waves);
  if (normalizedWaves && normalizedWaves.length > 0) {
    payload.waves = normalizedWaves.map((wave) => {
      const wRow: Record<string, unknown> = {
        id: wave.id,
      };
      if (wave.name !== undefined) wRow.name = wave.name;
      wRow.order = wave.order;
      if (wave.initial_delay_f !== undefined) wRow.initial_delay_f = wave.initial_delay_f;
      if (wave.timeout_f !== undefined) wRow.timeout_f = wave.timeout_f;
      if (wave.next_wave_delay_f !== undefined) wRow.next_wave_delay_f = wave.next_wave_delay_f;
      return wRow;
    });
  }
  if (stage.stage_modifiers && stage.stage_modifiers.length > 0) {
    payload.stage_modifiers = stage.stage_modifiers;
  }

  payload.enemies = stage.enemies.map((enemy) => {
    const dims = resolveEnemyFootprintDims(enemy);
    const normalizedCore = normalizeEnemyCoreSpec(enemy.core_spec);
    const row: Record<string, unknown> = {
      instance_id: enemy.instance_id,
      name: enemy.name,
      classification: enemy.classification,
      size: `${dims.w}x${dims.h}`,
    };
    if (dims.w > 1 || dims.h > 1) {
      row.footprint = { w: dims.w, h: dims.h };
    }
    if (enemy.allow_ally_overlap) {
      row.allow_ally_overlap = true;
    }
    if (enemy.wave_id !== undefined) {
      row.wave_id = enemy.wave_id;
    }
    if (enemy.stat_grades !== undefined) {
      row.stat_grades = enemy.stat_grades;
    }
    row.stats = {
      hp: enemy.stats.hp,
      def: enemy.stats.def,
      mdf: enemy.stats.mdf,
    };
    const spawnRow: Record<string, unknown> = {
      pos: { x: enemy.spawn.pos.x, y: enemy.spawn.pos.y },
      appear_f: enemy.spawn.appear_f,
      targetable_f: enemy.spawn.targetable_f,
    };
    if (enemy.spawn.despawn_f !== undefined) {
      spawnRow.despawn_f = enemy.spawn.despawn_f;
    }
    row.spawn = spawnRow;

    const coreRow: Record<string, unknown> = {
      has_core: normalizedCore.has_core,
      initial_state: normalizedCore.initial_state,
    };
    if (normalizedCore.has_core) {
      if (normalizedCore.initial_cores > 0) {
        coreRow.initial_cores = normalizedCore.initial_cores;
      }
      coreRow.break_duration_f = normalizedCore.break_duration_f;
      if (normalizedCore.expose_events.length > 0) {
        coreRow.expose_events = normalizedCore.expose_events;
      }
    }
    row.core_spec = coreRow;

    if (enemy.path && enemy.path.length > 0) {
      const normalizedPath = normalizeEnemyPath(stage, enemy.path, dims);
      row.path = normalizedPath.map((kf) => ({
        f: kf.f,
        pos: { x: kf.pos.x, y: kf.pos.y },
      }));
    }
    if (enemy.notes !== undefined) {
      row.notes = enemy.notes;
    }
    return row;
  });

  if (stage.pending_verifications && stage.pending_verifications.length > 0) {
    payload.pending_verifications = stage.pending_verifications;
  }

  return yaml.dump(payload, {
    schema: yaml.CORE_SCHEMA,
    lineWidth: 120,
    noRefs: true,
    sortKeys: false,
  });
}
