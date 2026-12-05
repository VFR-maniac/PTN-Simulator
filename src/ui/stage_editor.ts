// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import yaml from 'js-yaml';
import type { Locale } from '../i18n/index.ts';
import {
  isStageTileInBounds,
  resolveEnemyFootprintDims,
  type EnemyCoreSpec,
  type EnemyExposeEvent,
  type EnemyInstance,
  type FootprintDims,
  type GridPos,
  type LocalizedText,
  type Stage,
} from '../schema/index.ts';

// React / DOM に一切依存しない純粋 TypeScript のステージ編集コントローラ。
// 盤面タイル属性ペイント（相互排他・chief_pos 保護・決定論的整列）、
// 敵ユニット CRUD ＆スペック更新（コア露出スケジュール・占有フットプリント境界クランプ・path[0] 同期）、
// Undo / Redo 履歴管理、および StageSchema 100% ラウンドトリップ保証 YAML シリアライザを一元提供する。

export const DEFAULT_MAX_STAGE_HISTORY = 60;

export type StagePaintTool = 'none' | 'normal' | 'blocked' | 'ally_blocked' | 'spawn' | 'chief';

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
  if (stage.waves && stage.waves.length > 0) {
    payload.waves = stage.waves.map((wave) => {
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
      row.path = enemy.path.map((kf) => ({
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
