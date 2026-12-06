// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import yaml from 'js-yaml';
import {
  detectSameFrameActiveCommandConflicts,
  isAreaSpecAbsolute,
  isAreaSpecBoardWide,
  isAreaSpecSelfAnchored,
  isPlayerActiveCommand,
  type ActiveCommandDatasetLike,
  type BattleSnapshot,
} from '../engine/index.ts';
import { DEFAULT_LOCALE, type Locale } from '../i18n/index.ts';
import {
  canAllyOccupyTile,
  getConvictComplianceMaxPct,
  isAssistRosterUnit,
  isStageTileInBounds,
  resolveRosterUnitOwnerId,
  type ActionSpec,
  type AreaSpec,
  type ChartCommand,
  type ChartFile,
  type Convict,
  type GameDataset,
  type GridPos,
  type LocalizedText,
  type RosterFile,
  type Stage,
} from '../schema/index.ts';

// React / DOM に一切依存しない純粋 TypeScript のチャート編集コントローラ。
// Draft Chart・Undo/Redo スタック・ドメイン別イミュータブル編集ヘルパ・
// ラウンドトリップ保証 YAML シリアライザを一元提供する。

export const DEFAULT_MAX_EDIT_HISTORY = 60;

export interface ChartEditorState {
  baseChart: ChartFile;
  draftChart: ChartFile;
  past: ChartFile[];
  future: ChartFile[];
  isDirty: boolean;
  maxHistory: number;
}

export interface CommandUpdatePatch {
  input_f?: number;
  sub_f?: number;
  actor?: string;
  summon_id?: string | null;
  action_id?: string;
  purpose?: ChartCommand['purpose'];
  target_pos?: GridPos | null;
  target_unit?: string | null;
  max_seq?: number | null;
  override_hit_f?: number | null;
  potestas_spend_eg?: number | null;
  phase?: LocalizedText | string | null;
  depends_on?: string[];
  tier?: ChartCommand['tier'];
  memo?: LocalizedText | string | null;
}

export interface AddCommandInput {
  id?: string;
  input_f: number;
  sub_f?: number;
  actor: string;
  summon_id?: string;
  action_id: string;
  purpose?: ChartCommand['purpose'];
  target_pos?: GridPos;
  target_unit?: string;
  max_seq?: number;
  override_hit_f?: number;
  potestas_spend_eg?: number;
  phase?: LocalizedText;
  depends_on?: string[];
  tier?: ChartCommand['tier'];
  memo?: LocalizedText;
}

export interface ChartCommandMutationResult {
  chart: ChartFile;
  command: ChartCommand;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// 任意の JSON 互換構造を副作用なくディープクローンする（履歴間の参照共有を完全に遮断）
export function cloneChart(chart: ChartFile): ChartFile {
  if (typeof structuredClone === 'function') {
    return structuredClone(chart);
  }
  return JSON.parse(JSON.stringify(chart)) as ChartFile;
}

// オプショナル undefined プロパティやオブジェクトキー順に左右されない決定的な構造等価比較
export function areChartsEqual(a: unknown, b: unknown): boolean {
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
      if (!areChartsEqual(a[i], b[i])) {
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
      if (!Object.prototype.hasOwnProperty.call(b, key) || b[key] === undefined) {
        return false;
      }
      if (!areChartsEqual(a[key], b[key])) {
        return false;
      }
    }
    return true;
  }
  return false;
}

function clampFrameInt(frame: number, maxFrame: number): number {
  const safeMax = Number.isFinite(maxFrame) ? Math.max(0, Math.floor(maxFrame)) : 0;
  if (!Number.isFinite(frame)) {
    return 0;
  }
  return Math.max(0, Math.min(safeMax, Math.round(frame)));
}

function sanitizeNonNegativeInt(value: number, fallback = 0): number {
  if (!Number.isFinite(value)) {
    return fallback;
  }
  return Math.max(0, Math.round(value));
}

function sanitizePositiveInt(value: number): number | undefined {
  if (!Number.isFinite(value)) {
    return undefined;
  }
  const rounded = Math.round(value);
  return rounded >= 1 ? rounded : undefined;
}

function sanitizePotestasSpendEg(value: number): number | undefined {
  if (!Number.isFinite(value)) {
    return undefined;
  }
  const rounded = Math.round(value);
  return Math.max(1, Math.min(10, rounded));
}

function cleanLocalizedText(
  value: LocalizedText | string | null | undefined
): LocalizedText | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  const entries = Object.entries(value)
    .map(([k, v]) => [k, v.trim()] as const)
    .filter(([, v]) => v.length > 0);
  if (entries.length === 0) {
    return undefined;
  }
  return Object.fromEntries(entries);
}

// 方式A LocalizedText の多言語マップを壊さずに現在ロケールの文言だけ安全更新するヘルパ
export function updateLocalizedTextField(
  existing: LocalizedText | undefined,
  nextRawText: string,
  locale: Locale
): LocalizedText | undefined {
  const trimmed = nextRawText.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  if (existing && typeof existing === 'object') {
    return {
      ...existing,
      [locale]: trimmed,
    };
  }
  return trimmed;
}

function cleanCommand(cmd: ChartCommand): ChartCommand {
  const cleaned: ChartCommand = {
    id: cmd.id,
    input_f: sanitizeNonNegativeInt(cmd.input_f, 0),
    sub_f: sanitizeNonNegativeInt(cmd.sub_f ?? 0, 0),
    actor: cmd.actor,
    action_id: cmd.action_id,
    purpose: cmd.purpose ?? 'action',
    depends_on: Array.isArray(cmd.depends_on)
      ? cmd.depends_on.filter((dep) => typeof dep === 'string' && dep.trim().length > 0)
      : [],
    tier: cmd.tier ?? 'core',
  };

  if (typeof cmd.summon_id === 'string' && cmd.summon_id.trim().length > 0) {
    cleaned.summon_id = cmd.summon_id.trim();
  }

  if (
    cmd.target_pos &&
    Number.isFinite(cmd.target_pos.x) &&
    Number.isFinite(cmd.target_pos.y)
  ) {
    cleaned.target_pos = {
      x: Math.max(0, Math.round(cmd.target_pos.x)),
      y: Math.max(0, Math.round(cmd.target_pos.y)),
    };
  }

  if (typeof cmd.target_unit === 'string' && cmd.target_unit.trim().length > 0) {
    cleaned.target_unit = cmd.target_unit.trim();
  }

  if (cmd.max_seq !== undefined) {
    const posInt = sanitizePositiveInt(cmd.max_seq);
    if (posInt !== undefined) {
      cleaned.max_seq = posInt;
    }
  }

  if (cmd.override_hit_f !== undefined && Number.isFinite(cmd.override_hit_f)) {
    cleaned.override_hit_f = sanitizeNonNegativeInt(cmd.override_hit_f, 0);
  }

  if (cmd.potestas_spend_eg !== undefined) {
    const spendEg = sanitizePotestasSpendEg(cmd.potestas_spend_eg);
    if (spendEg !== undefined) {
      cleaned.potestas_spend_eg = spendEg;
    }
  }

  const cleanedPhase = cleanLocalizedText(cmd.phase);
  if (cleanedPhase !== undefined) {
    cleaned.phase = cleanedPhase;
  }

  const cleanedMemo = cleanLocalizedText(cmd.memo);
  if (cleanedMemo !== undefined) {
    cleaned.memo = cleanedMemo;
  }

  return cleaned;
}

// 既存 commands[*].id と絶対に衝突しない一意 ID を採番する（例: cmd_1, cmd_2... または最大連番 + 1）
export function generateUniqueCommandId(
  commands: readonly ChartCommand[],
  prefix = 'cmd'
): string {
  const existingIds = new Set(commands.map((c) => c.id));
  const pattern = new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}_(\\d+)$`);
  let maxNum = 0;
  for (const id of existingIds) {
    const match = pattern.exec(id);
    if (match) {
      const parsed = Number(match[1]);
      if (Number.isFinite(parsed) && parsed > maxNum) {
        maxNum = parsed;
      }
    }
  }

  let candidateNum = maxNum + 1;
  let candidate = `${prefix}_${candidateNum}`;
  while (existingIds.has(candidate)) {
    candidateNum += 1;
    candidate = `${prefix}_${candidateNum}`;
  }
  return candidate;
}

function pushBoundedHistory(
  past: readonly ChartFile[],
  entry: ChartFile,
  maxHistory: number
): ChartFile[] {
  const limit = Math.max(1, Math.floor(maxHistory));
  const next = [...past, cloneChart(entry)];
  if (next.length > limit) {
    return next.slice(next.length - limit);
  }
  return next;
}

export function createChartEditorState(
  chart: ChartFile,
  maxHistory: number = DEFAULT_MAX_EDIT_HISTORY
): ChartEditorState {
  const cloned = cloneChart(chart);
  return {
    baseChart: cloned,
    draftChart: cloneChart(cloned),
    past: [],
    future: [],
    isDirty: false,
    maxHistory: Math.max(1, Math.floor(maxHistory)),
  };
}

export function commitChartEdit(
  state: ChartEditorState,
  nextChart: ChartFile
): ChartEditorState {
  if (areChartsEqual(state.draftChart, nextChart)) {
    return state;
  }
  const clonedNext = cloneChart(nextChart);
  return {
    ...state,
    draftChart: clonedNext,
    past: pushBoundedHistory(state.past, state.draftChart, state.maxHistory),
    future: [],
    isDirty: !areChartsEqual(state.baseChart, clonedNext),
  };
}

// ドラッグ中の高頻度ライブプレビュー用（past を肥大化させずに draftChart のみ即時反映する）
export function previewChartEdit(
  state: ChartEditorState,
  nextChart: ChartFile
): ChartEditorState {
  if (areChartsEqual(state.draftChart, nextChart)) {
    return state;
  }
  const clonedNext = cloneChart(nextChart);
  return {
    ...state,
    draftChart: clonedNext,
    isDirty: !areChartsEqual(state.baseChart, clonedNext),
  };
}

// ドラッグ確定時に開始前のスナップショットから 1 回だけ Undo 履歴へ積む
export function finalizeChartDragEdit(
  state: ChartEditorState,
  beforeDragChart: ChartFile,
  finalChart: ChartFile
): ChartEditorState {
  if (areChartsEqual(beforeDragChart, finalChart)) {
    const restored = cloneChart(beforeDragChart);
    return {
      ...state,
      draftChart: restored,
      isDirty: !areChartsEqual(state.baseChart, restored),
    };
  }
  const clonedFinal = cloneChart(finalChart);
  return {
    ...state,
    draftChart: clonedFinal,
    past: pushBoundedHistory(state.past, beforeDragChart, state.maxHistory),
    future: [],
    isDirty: !areChartsEqual(state.baseChart, clonedFinal),
  };
}

export function undoChartEdit(state: ChartEditorState): ChartEditorState {
  if (state.past.length === 0) {
    return state;
  }
  const previous = state.past[state.past.length - 1]!;
  const nextPast = state.past.slice(0, -1);
  const nextFuture = [...state.future, cloneChart(state.draftChart)];
  const restored = cloneChart(previous);
  return {
    ...state,
    draftChart: restored,
    past: nextPast,
    future: nextFuture,
    isDirty: !areChartsEqual(state.baseChart, restored),
  };
}

export function redoChartEdit(state: ChartEditorState): ChartEditorState {
  if (state.future.length === 0) {
    return state;
  }
  const next = state.future[state.future.length - 1]!;
  const nextFuture = state.future.slice(0, -1);
  const nextPast = pushBoundedHistory(state.past, state.draftChart, state.maxHistory);
  const restored = cloneChart(next);
  return {
    ...state,
    draftChart: restored,
    past: nextPast,
    future: nextFuture,
    isDirty: !areChartsEqual(state.baseChart, restored),
  };
}

export function resetChartEdits(state: ChartEditorState): ChartEditorState {
  return createChartEditorState(state.baseChart, state.maxHistory);
}

// ---- ドメイン別イミュータブル編集ヘルパ ----

export function moveCommandFrame(
  chart: ChartFile,
  commandId: string,
  nextAbsF: number,
  maxFrame: number
): ChartFile {
  const clamped = clampFrameInt(nextAbsF, maxFrame);
  const idx = chart.commands.findIndex((c) => c.id === commandId);
  if (idx < 0 || chart.commands[idx]!.input_f === clamped) {
    return chart;
  }
  const next = cloneChart(chart);
  next.commands[idx] = cleanCommand({
    ...next.commands[idx]!,
    input_f: clamped,
  });
  return next;
}

export function updateCommand(
  chart: ChartFile,
  commandId: string,
  patch: CommandUpdatePatch,
  maxFrame?: number
): ChartFile {
  const idx = chart.commands.findIndex((c) => c.id === commandId);
  if (idx < 0) {
    return chart;
  }
  const next = cloneChart(chart);
  const current = next.commands[idx]!;
  const merged: ChartCommand = {
    ...current,
  };

  if (patch.input_f !== undefined) {
    merged.input_f =
      maxFrame !== undefined
        ? clampFrameInt(patch.input_f, maxFrame)
        : sanitizeNonNegativeInt(patch.input_f, current.input_f);
  }
  if (patch.sub_f !== undefined) {
    merged.sub_f = sanitizeNonNegativeInt(patch.sub_f, 0);
  }
  if (patch.actor !== undefined && patch.actor.trim().length > 0) {
    merged.actor = patch.actor.trim();
  }
  if ('summon_id' in patch) {
    merged.summon_id =
      patch.summon_id && patch.summon_id.trim().length > 0
        ? patch.summon_id.trim()
        : undefined;
  }
  if (patch.action_id !== undefined && patch.action_id.trim().length > 0) {
    merged.action_id = patch.action_id.trim();
  }
  if (patch.purpose !== undefined) {
    merged.purpose = patch.purpose;
  }
  if (patch.tier !== undefined) {
    merged.tier = patch.tier;
  }
  if (patch.depends_on !== undefined) {
    const validIds = new Set(next.commands.map((c) => c.id));
    validIds.delete(commandId);
    merged.depends_on = Array.from(
      new Set(patch.depends_on.filter((depId) => validIds.has(depId)))
    );
  }
  if ('target_pos' in patch) {
    merged.target_pos = patch.target_pos ?? undefined;
  }
  if ('target_unit' in patch) {
    merged.target_unit =
      patch.target_unit && patch.target_unit.trim().length > 0
        ? patch.target_unit.trim()
        : undefined;
  }
  if ('max_seq' in patch) {
    merged.max_seq =
      patch.max_seq !== null && patch.max_seq !== undefined
        ? sanitizePositiveInt(patch.max_seq)
        : undefined;
  }
  if ('override_hit_f' in patch) {
    merged.override_hit_f =
      patch.override_hit_f !== null &&
      patch.override_hit_f !== undefined &&
      Number.isFinite(patch.override_hit_f)
        ? sanitizeNonNegativeInt(patch.override_hit_f, 0)
        : undefined;
  }
  if ('potestas_spend_eg' in patch) {
    merged.potestas_spend_eg =
      patch.potestas_spend_eg !== null && patch.potestas_spend_eg !== undefined
        ? sanitizePotestasSpendEg(patch.potestas_spend_eg)
        : undefined;
  }
  if ('phase' in patch) {
    merged.phase = cleanLocalizedText(patch.phase);
  }
  if ('memo' in patch) {
    merged.memo = cleanLocalizedText(patch.memo);
  }

  next.commands[idx] = cleanCommand(merged);
  return next;
}

function areLocalizedTextsEqual(
  a: LocalizedText | undefined,
  b: LocalizedText | undefined
): boolean {
  if (a === b) {
    return true;
  }
  if (!a || !b || typeof a === 'string' || typeof b === 'string') {
    return false;
  }
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) {
    return false;
  }
  for (const key of aKeys) {
    if (a[key] !== b[key]) {
      return false;
    }
  }
  return true;
}

/**
 * 既存コマンドの memo を純粋関数で更新する（前後空白トリム・空文字で memo プロパティ削除・無変化時は同一参照返却）。
 * 2人スワップ統合行のように副コマンド（secondaryCommandId）の memo がフォールバック表示される場合は、
 * 空文字クリア時に主副双方から除去し、非空更新時は現在メモを保持する側を優先更新して残留を防ぐ。
 */
export function updateCommandMemo(
  chart: ChartFile,
  commandId: string,
  nextRawMemo: string | null | undefined,
  locale: Locale = DEFAULT_LOCALE,
  secondaryCommandId?: string
): ChartFile {
  const primaryIdx = chart.commands.findIndex((c) => c.id === commandId);
  if (primaryIdx < 0) {
    return chart;
  }
  const secondaryIdx =
    secondaryCommandId && secondaryCommandId !== commandId
      ? chart.commands.findIndex((c) => c.id === secondaryCommandId)
      : -1;

  const primaryCmd = chart.commands[primaryIdx]!;
  const secondaryCmd = secondaryIdx >= 0 ? chart.commands[secondaryIdx]! : undefined;
  const trimmed = typeof nextRawMemo === 'string' ? nextRawMemo.trim() : '';

  if (trimmed.length === 0) {
    const primaryCleaned = cleanLocalizedText(primaryCmd.memo);
    const secondaryCleaned = secondaryCmd ? cleanLocalizedText(secondaryCmd.memo) : undefined;
    if (primaryCleaned === undefined && secondaryCleaned === undefined) {
      return chart;
    }
    const next = cloneChart(chart);
    if (primaryCleaned !== undefined) {
      next.commands[primaryIdx] = cleanCommand({
        ...next.commands[primaryIdx]!,
        memo: undefined,
      });
    }
    if (secondaryIdx >= 0 && secondaryCleaned !== undefined) {
      next.commands[secondaryIdx] = cleanCommand({
        ...next.commands[secondaryIdx]!,
        memo: undefined,
      });
    }
    return next;
  }

  const targetIdx =
    secondaryCmd &&
    cleanLocalizedText(primaryCmd.memo) === undefined &&
    cleanLocalizedText(secondaryCmd.memo) !== undefined
      ? secondaryIdx
      : primaryIdx;
  const targetCmd = chart.commands[targetIdx]!;
  const currentMemo = cleanLocalizedText(targetCmd.memo);
  const nextMemo = cleanLocalizedText(updateLocalizedTextField(targetCmd.memo, trimmed, locale));
  if (areLocalizedTextsEqual(currentMemo, nextMemo)) {
    return chart;
  }
  return updateCommand(chart, targetCmd.id, { memo: nextMemo ?? null });
}

export function addCommand(
  chart: ChartFile,
  partial: AddCommandInput,
  maxFrame?: number
): ChartCommandMutationResult {
  const next = cloneChart(chart);
  const existingIds = new Set(next.commands.map((c) => c.id));
  const id =
    partial.id && partial.id.trim().length > 0 && !existingIds.has(partial.id.trim())
      ? partial.id.trim()
      : generateUniqueCommandId(next.commands);

  const inputF =
    maxFrame !== undefined
      ? clampFrameInt(partial.input_f, maxFrame)
      : sanitizeNonNegativeInt(partial.input_f, 0);

  const created = cleanCommand({
    id,
    input_f: inputF,
    sub_f: sanitizeNonNegativeInt(partial.sub_f ?? 0, 0),
    actor: partial.actor,
    ...(partial.summon_id ? { summon_id: partial.summon_id } : {}),
    action_id: partial.action_id,
    purpose: partial.purpose ?? 'action',
    target_pos: partial.target_pos,
    target_unit: partial.target_unit,
    max_seq: partial.max_seq,
    override_hit_f: partial.override_hit_f,
    potestas_spend_eg: partial.potestas_spend_eg,
    phase: partial.phase,
    depends_on: partial.depends_on ?? [],
    tier: partial.tier ?? 'core',
    memo: partial.memo,
  });

  next.commands.push(created);
  return { chart: next, command: created };
}

export function duplicateCommand(
  chart: ChartFile,
  commandId: string,
  offsetF = 1,
  maxFrame?: number
): ChartCommandMutationResult | null {
  const source = chart.commands.find((c) => c.id === commandId);
  if (!source) {
    return null;
  }
  const next = cloneChart(chart);
  const newId = generateUniqueCommandId(next.commands);
  const rawNextF = source.input_f + (Number.isFinite(offsetF) ? Math.round(offsetF) : 0);
  const nextF =
    maxFrame !== undefined
      ? clampFrameInt(rawNextF, maxFrame)
      : sanitizeNonNegativeInt(rawNextF, source.input_f);

  const duplicated = cleanCommand({
    ...cloneChart({ ...chart, commands: [source] }).commands[0]!,
    id: newId,
    input_f: nextF,
  });

  const sourceIdx = next.commands.findIndex((c) => c.id === commandId);
  next.commands.splice(sourceIdx + 1, 0, duplicated);
  return { chart: next, command: duplicated };
}

// コマンドを削除し、他コマンドの depends_on に残る孤立参照も自動除去して safety_guard 整合性を維持する
export function deleteCommand(chart: ChartFile, commandId: string): ChartFile {
  if (!chart.commands.some((c) => c.id === commandId)) {
    return chart;
  }
  const next = cloneChart(chart);
  next.commands = next.commands
    .filter((c) => c.id !== commandId)
    .map((cmd) => {
      if (!cmd.depends_on.includes(commandId)) {
        return cmd;
      }
      return {
        ...cmd,
        depends_on: cmd.depends_on.filter((depId) => depId !== commandId),
      };
    });
  return next;
}

export interface ResolveSameFrameConflictOptions {
  /** ステージ制限時間上限（指定時は可能な限り上限内の空きフレームへ収める） */
  maxFrame?: number;
}

function findNearestFreeActiveFrame(
  startFrame: number,
  occupiedFrames: ReadonlySet<number>,
  maxFrame?: number
): number | null {
  const safeMax =
    maxFrame !== undefined && Number.isFinite(maxFrame)
      ? Math.max(0, Math.floor(maxFrame))
      : null;

  // 1. 第一優先: startFrame + 1 以降の最も近い空き能動フレーム（上限指定時は maxFrame 以内）
  const forwardLimit = safeMax !== null ? safeMax : Number.MAX_SAFE_INTEGER;
  for (let f = startFrame + 1; f <= forwardLimit; f += 1) {
    if (!occupiedFrames.has(f)) {
      return f;
    }
  }

  // 2. フォールバック: startFrame + 1..maxFrame が全て埋まっている極端なケースのみ、
  //    ステージ上限違反を避けるため直前の空きフレーム（startFrame - 1 方向）を探索する
  if (safeMax !== null) {
    for (let f = Math.min(startFrame - 1, safeMax); f >= 0; f -= 1) {
      if (!occupiedFrames.has(f)) {
        return f;
      }
    }
  }

  return null;
}

// 指定した衝突フレーム上の能動コマンド群について、先頭 1 操作（2人スワップは不可分ペア）を残し、
// 2 件目以降を「input_f + 1 以降で他の能動コマンドが存在しない最も近い空きフレーム」へ順次ずらす純粋関数。
// ずらし後は既存の input_f 昇順安定ソート規約を維持して返却する。
export function resolveSameFrameConflict(
  chart: ChartFile,
  targetFrame: number,
  dataset?: ActiveCommandDatasetLike | null,
  options?: ResolveSameFrameConflictOptions
): ChartFile {
  const conflicts = detectSameFrameActiveCommandConflicts(chart, dataset);
  const targetConflict = conflicts.find((c) => c.frame === targetFrame);
  if (!targetConflict) {
    return chart;
  }

  const occupiedActiveFrames = new Set<number>();
  for (const cmd of chart.commands) {
    if (isPlayerActiveCommand(cmd, dataset)) {
      occupiedActiveFrames.add(cmd.input_f);
    }
  }

  const next = cloneChart(chart);
  let changed = false;

  // slotIndex === 0 はそのまま対象フレームへ残し、slotIndex >= 1 の操作を順次空きフレームへ移動
  const maxSlot = targetConflict.operationCount - 1;
  for (let slot = 1; slot <= maxSlot; slot += 1) {
    const slotRefs = targetConflict.commands.filter((ref) => ref.slotIndex === slot);
    if (slotRefs.length === 0) {
      continue;
    }
    const freeFrame = findNearestFreeActiveFrame(
      targetFrame,
      occupiedActiveFrames,
      options?.maxFrame
    );
    if (freeFrame === null || freeFrame === targetFrame) {
      continue;
    }
    occupiedActiveFrames.add(freeFrame);
    for (const ref of slotRefs) {
      const idx = next.commands.findIndex((c) => c.id === ref.command.id);
      if (idx >= 0) {
        next.commands[idx] = cleanCommand({
          ...next.commands[idx]!,
          input_f: freeFrame,
        });
        changed = true;
      }
    }
  }

  if (!changed) {
    return chart;
  }

  next.commands = sortChartCommandsStable(next.commands);
  return next;
}

// チャート内のすべての同フレーム能動コマンド重複を順次空きフレームへ押し出して一括解消する純粋関数。
export function resolveAllSameFrameConflicts(
  chart: ChartFile,
  dataset?: ActiveCommandDatasetLike | null,
  options?: ResolveSameFrameConflictOptions
): ChartFile {
  const initialConflicts = detectSameFrameActiveCommandConflicts(chart, dataset);
  if (initialConflicts.length === 0) {
    return chart;
  }

  let current = chart;
  let anyChanged = false;
  const unresolvableFrames = new Set<number>();
  const safetyMaxIterations = Math.max(16, chart.commands.length * 2 + 8);

  for (let iter = 0; iter < safetyMaxIterations; iter += 1) {
    const remaining = detectSameFrameActiveCommandConflicts(current, dataset).filter(
      (c) => !unresolvableFrames.has(c.frame)
    );
    const head = remaining[0];
    if (!head) {
      break;
    }
    const next = resolveSameFrameConflict(current, head.frame, dataset, options);
    if (next === current) {
      unresolvableFrames.add(head.frame);
      continue;
    }
    current = next;
    anyChanged = true;
  }

  if (!anyChanged) {
    return chart;
  }

  return {
    ...current,
    commands: sortChartCommandsStable(current.commands),
  };
}

export function setEnemyDefeatFrame(
  chart: ChartFile,
  enemyId: string,
  absF: number | null,
  maxFrame: number
): ChartFile {
  const next = cloneChart(chart);
  if (absF === null) {
    if (!next.enemy_defeats || !(enemyId in next.enemy_defeats)) {
      return chart;
    }
    delete next.enemy_defeats[enemyId];
    if (Object.keys(next.enemy_defeats).length === 0) {
      delete next.enemy_defeats;
    }
    return next;
  }

  const clamped = clampFrameInt(absF, maxFrame);
  if (next.enemy_defeats && next.enemy_defeats[enemyId] === clamped) {
    return chart;
  }
  next.enemy_defeats = {
    ...(next.enemy_defeats ?? {}),
    [enemyId]: clamped,
  };
  return next;
}

export function setWaveClearFrame(
  chart: ChartFile,
  waveId: string,
  absF: number | null,
  maxFrame: number
): ChartFile {
  const next = cloneChart(chart);
  if (absF === null) {
    if (!next.wave_clears || !(waveId in next.wave_clears)) {
      return chart;
    }
    delete next.wave_clears[waveId];
    if (Object.keys(next.wave_clears).length === 0) {
      delete next.wave_clears;
    }
    return next;
  }

  const clamped = clampFrameInt(absF, maxFrame);
  if (next.wave_clears && next.wave_clears[waveId] === clamped) {
    return chart;
  }
  next.wave_clears = {
    ...(next.wave_clears ?? {}),
    [waveId]: clamped,
  };
  return next;
}

// ---- 2D 盤面ダイレクト操作用の純粋編集関数群 ----

export interface BoardMovableSummonLike {
  ownerUnitId: string;
  summonId: string;
  instanceId?: string;
  pos: GridPos;
  movable: boolean;
}

export interface MoveUnitOnBoardContext {
  absF: number;
  subF?: number;
  maxFrame?: number;
  currentAllyPositions?: Readonly<Record<string, GridPos>>;
  /** 現在戦場に存在する味方召喚物一覧（movable: true の召喚物との不可分スワップ判定用） */
  currentAllySummons?: readonly BoardMovableSummonLike[];
  dataset?: GameDataset;
  purpose?: ChartCommand['purpose'];
}

export interface MoveUnitOnBoardResult {
  chart: ChartFile;
  changed: boolean;
  swappedWithUnitId: string | null;
  swappedWithSummon?: { ownerUnitId: string; summonId: string } | null;
  commandIds: string[];
}

export type ActionTargetMode = 'instant' | 'ally_tile' | 'enemy_tile' | 'area_tile';

export interface ActionTargetingInfo {
  action: ActionSpec | null;
  targetMode: ActionTargetMode;
  requiresTile: boolean;
  isAllyTargeted: boolean;
  previewArea: AreaSpec;
  defaultPurpose: ChartCommand['purpose'];
}

export interface EnemyOccupancyLike {
  instanceId: string;
  appeared: boolean;
  defeated: boolean;
  footprint: readonly GridPos[];
}

export interface CastSkillOnBoardParams {
  actorId: string;
  actionId: string;
  absF: number;
  subF?: number;
  maxFrame: number;
  targetPos?: GridPos;
  targetUnitId?: string;
  purpose?: ChartCommand['purpose'];
  tier?: ChartCommand['tier'];
  dataset?: GameDataset;
  snapshot?: BattleSnapshot;
  allyPositions?: Readonly<Record<string, GridPos>>;
  enemies?: readonly EnemyOccupancyLike[];
}

export interface CastSkillOnBoardResult {
  chart: ChartFile;
  commandId: string;
  command: ChartCommand;
}

// 盤面範囲外・通行不可マス (blocked_tiles / ally_blocked_tiles)・出怪口 (spawn_tiles)・局長マス (chief_pos)
// への味方配置・移動を拒否する純粋ガード（タイル属性判定は canAllyOccupyTile 単一ソースへ委譲）
export function canMoveUnitToTile(stage: Stage, pos: GridPos): boolean {
  if (!canAllyOccupyTile(stage, pos.x, pos.y)) {
    return false;
  }
  const { spawn_tiles, chief_pos } = stage.grid;
  if (spawn_tiles.some((t) => t.x === pos.x && t.y === pos.y)) {
    return false;
  }
  if (chief_pos && chief_pos.x === pos.x && chief_pos.y === pos.y) {
    return false;
  }
  return true;
}

// コマンドが味方ユニットの移動アクション（move または category === 'move'）か判定する純粋ヘルパ
export function isAllyMoveCommand(
  dataset: GameDataset | undefined,
  command: Pick<ChartCommand, 'actor' | 'action_id'> | null | undefined
): boolean {
  if (!command || command.actor === 'chief') {
    return false;
  }
  if (command.action_id === 'move') {
    return true;
  }
  const action = dataset?.convicts[command.actor]?.actions.find(
    (a) => a.id === command.action_id
  );
  return action?.category === 'move';
}

// GUI 編集時の盤面マス指定（[盤面でマス指定] 等）における選択可否ガード
// 味方移動コマンドのみ blocked / ally_blocked / spawn / chief タイルを抑止し、
// スキル・局長権能の対象マス指定は敵が ally_blocked 上に居るケースを妨げないよう盤面内すべてを許可する
export function canPickTileForCommand(
  stage: Stage,
  dataset: GameDataset | undefined,
  command: Pick<ChartCommand, 'actor' | 'action_id'> | null | undefined,
  pos: GridPos
): boolean {
  if (!isStageTileInBounds(stage, pos.x, pos.y)) {
    return false;
  }
  if (isAllyMoveCommand(dataset, command)) {
    return canMoveUnitToTile(stage, pos);
  }
  return true;
}

export function resolveMoveActionId(
  dataset: GameDataset | undefined,
  unitId: string
): string {
  const customMove = dataset?.convicts[unitId]?.actions.find((a) => a.category === 'move');
  return customMove?.id ?? 'move';
}

// 指定マスを現在占有している別味方ユニット ID を決定論的に解決する純粋ヘルパ
// （TacticalBoard の D&D スワッププレビューと moveUnitOnBoard の実スワップ判定の単一ソース）
export function resolveBoardOccupantAtTile(
  allyPositions: Readonly<Record<string, GridPos>>,
  tile: GridPos,
  excludeUnitId?: string
): string | null {
  for (const [unitId, pos] of Object.entries(allyPositions)) {
    if (unitId !== excludeUnitId && pos.x === tile.x && pos.y === tile.y) {
      return unitId;
    }
  }
  return null;
}

// 指定マスを現在占有している移動可能な味方召喚物（movable: true）を決定論的に解決する純粋ヘルパ
export function resolveMovableSummonAtTile(
  allySummons: readonly BoardMovableSummonLike[] | undefined,
  tile: GridPos,
  excludeSummon?: { ownerUnitId: string; summonId: string }
): BoardMovableSummonLike | null {
  if (!allySummons || allySummons.length === 0) return null;
  for (const s of allySummons) {
    if (!s.movable) continue;
    if (
      excludeSummon &&
      s.ownerUnitId === excludeSummon.ownerUnitId &&
      s.summonId === excludeSummon.summonId
    ) {
      continue;
    }
    if (s.pos.x === tile.x && s.pos.y === tile.y) {
      return s;
    }
  }
  return null;
}

// BattleSnapshot 非提供時でもチャート単体から (absF, subF) 時点の味方座標を決定論的に導出する。
// 同一フレームの 2 人スワップ（操作主体 sub_f -> 押し出された相手 sub_f + 1）は不可分に解決する。
export function deriveAllyPositionsAt(
  chart: ChartFile,
  absF: number,
  subF = 0,
  dataset?: GameDataset
): Record<string, GridPos> {
  const positions: Record<string, GridPos> = {};
  for (const [uid, pos] of Object.entries(chart.initial_positions)) {
    positions[uid] = { x: pos.x, y: pos.y };
  }
  const ordered = chart.commands
    .map((cmd, idx) => ({ cmd, idx }))
    .sort((a, b) => {
      if (a.cmd.input_f !== b.cmd.input_f) return a.cmd.input_f - b.cmd.input_f;
      if (a.cmd.sub_f !== b.cmd.sub_f) return a.cmd.sub_f - b.cmd.sub_f;
      return a.idx - b.idx;
    });

  for (let i = 0; i < ordered.length; i += 1) {
    const { cmd } = ordered[i]!;
    if (cmd.input_f > absF || (cmd.input_f === absF && cmd.sub_f > subF)) {
      break;
    }
    if (cmd.summon_id) {
      continue;
    }
    const moveActionId = resolveMoveActionId(dataset, cmd.actor);
    if ((cmd.action_id === 'move' || cmd.action_id === moveActionId) && cmd.target_pos) {
      const prevPos = positions[cmd.actor];
      positions[cmd.actor] = { x: cmd.target_pos.x, y: cmd.target_pos.y };

      // ちょうど (absF, subF) で発生した操作主体の移動に sub_f + 1 のスワップ相方がある場合は不可分適用
      if (cmd.input_f === absF && cmd.sub_f === subF && prevPos) {
        for (let j = i + 1; j < ordered.length; j += 1) {
          const nextCmd = ordered[j]!.cmd;
          if (nextCmd.input_f !== absF || nextCmd.sub_f > subF + 1) {
            break;
          }
          if (nextCmd.summon_id) {
            continue;
          }
          const nextMoveId = resolveMoveActionId(dataset, nextCmd.actor);
          if (
            nextCmd.sub_f === subF + 1 &&
            nextCmd.actor !== cmd.actor &&
            (nextCmd.action_id === 'move' || nextCmd.action_id === nextMoveId) &&
            nextCmd.target_pos &&
            nextCmd.target_pos.x === prevPos.x &&
            nextCmd.target_pos.y === prevPos.y
          ) {
            positions[nextCmd.actor] = { x: nextCmd.target_pos.x, y: nextCmd.target_pos.y };
            break;
          }
        }
      }
    }
  }
  return positions;
}

function isMoveActionForMover(
  cmd: ChartCommand,
  actorId: string,
  moveActionId: string,
  summonId?: string
): boolean {
  return (
    cmd.actor === actorId &&
    (cmd.summon_id ?? undefined) === (summonId ?? undefined) &&
    (cmd.action_id === 'move' || (!summonId && cmd.action_id === moveActionId))
  );
}

function upsertBoardMoveCommand(
  next: ChartFile,
  touchedCommandIds: string[],
  params: {
    actorId: string;
    summonId?: string;
    destPos: GridPos;
    targetAbsF: number;
    targetSubF: number;
    cmdSubF: number;
    movePurpose: ChartCommand['purpose'];
    dataset?: GameDataset;
  }
): void {
  const moveActionId = params.summonId
    ? 'move'
    : resolveMoveActionId(params.dataset, params.actorId);
  // 同一フレームで過去にスワップ押し出し移動 (targetSubF + 1) が存在したケースも含めて
  // 重複コマンドを残さず確実に 1 本へ統合上書きする
  const matchingIndices: number[] = [];
  for (let idx = 0; idx < next.commands.length; idx += 1) {
    const c = next.commands[idx]!;
    if (
      c.input_f === params.targetAbsF &&
      (c.sub_f === params.cmdSubF ||
        c.sub_f === params.targetSubF ||
        c.sub_f === params.targetSubF + 1) &&
      isMoveActionForMover(c, params.actorId, moveActionId, params.summonId)
    ) {
      matchingIndices.push(idx);
    }
  }

  if (matchingIndices.length > 0) {
    const primaryIdx = matchingIndices[0]!;
    const existing = next.commands[primaryIdx]!;
    next.commands[primaryIdx] = cleanCommand({
      ...existing,
      sub_f: params.cmdSubF,
      target_pos: { x: params.destPos.x, y: params.destPos.y },
    });
    touchedCommandIds.push(existing.id);

    // 万一同フレーム内に同一移動主体の重複移動があれば孤立参照ごと除去
    if (matchingIndices.length > 1) {
      const dropIds = new Set(matchingIndices.slice(1).map((i) => next.commands[i]!.id));
      next.commands = next.commands
        .filter((c) => !dropIds.has(c.id))
        .map((c) =>
          c.depends_on.some((dep) => dropIds.has(dep))
            ? { ...c, depends_on: c.depends_on.filter((dep) => !dropIds.has(dep)) }
            : c
        );
    }
    return;
  }

  const newId = generateUniqueCommandId(next.commands);
  const created = cleanCommand({
    id: newId,
    input_f: params.targetAbsF,
    sub_f: params.cmdSubF,
    actor: params.actorId,
    ...(params.summonId ? { summon_id: params.summonId } : {}),
    action_id: moveActionId,
    purpose: params.movePurpose,
    target_pos: { x: params.destPos.x, y: params.destPos.y },
    depends_on: [],
    tier: 'core',
  });
  next.commands.push(created);
  touchedCommandIds.push(created.id);
}

// 盤面上の味方ユニットを直接移動（0F は初期配置更新＆スワップ、absF > 0 は移動コマンド追加／同F上書き＆2者同時スワップ）
export function moveUnitOnBoard(
  chart: ChartFile,
  stage: Stage,
  unitId: string,
  toPos: GridPos,
  context: MoveUnitOnBoardContext
): MoveUnitOnBoardResult {
  const targetPos: GridPos = {
    x: Number.isFinite(toPos.x) ? Math.round(toPos.x) : -1,
    y: Number.isFinite(toPos.y) ? Math.round(toPos.y) : -1,
  };
  if (!canMoveUnitToTile(stage, targetPos)) {
    return {
      chart,
      changed: false,
      swappedWithUnitId: null,
      swappedWithSummon: null,
      commandIds: [],
    };
  }

  const rawAbsF = Number.isFinite(context.absF) ? Math.max(0, Math.round(context.absF)) : 0;
  const targetAbsF =
    context.maxFrame !== undefined ? clampFrameInt(rawAbsF, context.maxFrame) : rawAbsF;
  const targetSubF = sanitizeNonNegativeInt(context.subF ?? 0, 0);

  // 0F（開幕前）: initial_positions を直接更新（移動先に別味方がいれば初期座標をスワップ）
  if (targetAbsF === 0) {
    const mergedInitPositions: Record<string, GridPos> = {
      ...(context.currentAllyPositions ?? {}),
      ...chart.initial_positions,
    };
    const fromPos = mergedInitPositions[unitId];
    if (!fromPos || (fromPos.x === targetPos.x && fromPos.y === targetPos.y)) {
      return {
        chart,
        changed: false,
        swappedWithUnitId: null,
        swappedWithSummon: null,
        commandIds: [],
      };
    }

    const next = cloneChart(chart);
    const swappedWithUnitId = resolveBoardOccupantAtTile(mergedInitPositions, targetPos, unitId);

    next.initial_positions[unitId] = { x: targetPos.x, y: targetPos.y };
    if (swappedWithUnitId) {
      next.initial_positions[swappedWithUnitId] = { x: fromPos.x, y: fromPos.y };
    }
    return {
      chart: next,
      changed: true,
      swappedWithUnitId,
      swappedWithSummon: null,
      commandIds: [],
    };
  }

  // 戦闘中（absF > 0）: 移動コマンドを追加／同フレーム既存移動を上書き。相手味方または移動可能召喚物がいれば不可分スワップを生成
  const livePositions =
    context.currentAllyPositions ??
    deriveAllyPositionsAt(chart, targetAbsF, targetSubF, context.dataset);
  const fromPos = livePositions[unitId] ?? chart.initial_positions[unitId];
  if (!fromPos || (fromPos.x === targetPos.x && fromPos.y === targetPos.y)) {
    return {
      chart,
      changed: false,
      swappedWithUnitId: null,
      swappedWithSummon: null,
      commandIds: [],
    };
  }

  const swappedWithUnitId = resolveBoardOccupantAtTile(livePositions, targetPos, unitId);
  const swappedSummon = swappedWithUnitId
    ? null
    : resolveMovableSummonAtTile(context.currentAllySummons, targetPos);

  const next = cloneChart(chart);
  const touchedCommandIds: string[] = [];
  const movePurpose = context.purpose ?? 'reposition';

  // スワップ移動時は実機挙動（「道の果て」対応）に合わせて操作主体を先 (sub_f: baseSubF)、
  // 押し出された交換相手を後 (sub_f: baseSubF + 1) の順に解決させる
  upsertBoardMoveCommand(next, touchedCommandIds, {
    actorId: unitId,
    destPos: targetPos,
    targetAbsF,
    targetSubF,
    cmdSubF: targetSubF,
    movePurpose,
    dataset: context.dataset,
  });
  if (swappedWithUnitId) {
    upsertBoardMoveCommand(next, touchedCommandIds, {
      actorId: swappedWithUnitId,
      destPos: fromPos,
      targetAbsF,
      targetSubF,
      cmdSubF: targetSubF + 1,
      movePurpose,
      dataset: context.dataset,
    });
  } else if (swappedSummon) {
    upsertBoardMoveCommand(next, touchedCommandIds, {
      actorId: swappedSummon.ownerUnitId,
      summonId: swappedSummon.summonId,
      destPos: fromPos,
      targetAbsF,
      targetSubF,
      cmdSubF: targetSubF + 1,
      movePurpose,
      dataset: context.dataset,
    });
  }

  return {
    chart: next,
    changed: true,
    swappedWithUnitId,
    swappedWithSummon: swappedSummon
      ? { ownerUnitId: swappedSummon.ownerUnitId, summonId: swappedSummon.summonId }
      : null,
    commandIds: touchedCommandIds,
  };
}

// 盤面上の移動可能な味方召喚物（movable: true、例: ガオ【七星】）を直接 D&D 移動（味方本体／他移動可能召喚物との不可分 2 者スワップ対応）
export function moveAllySummonOnBoard(
  chart: ChartFile,
  stage: Stage,
  ownerUnitId: string,
  summonId: string,
  fromPos: GridPos,
  toPos: GridPos,
  context: MoveUnitOnBoardContext
): MoveUnitOnBoardResult {
  const targetPos: GridPos = {
    x: Number.isFinite(toPos.x) ? Math.round(toPos.x) : -1,
    y: Number.isFinite(toPos.y) ? Math.round(toPos.y) : -1,
  };
  if (
    !canMoveUnitToTile(stage, targetPos) ||
    (fromPos.x === targetPos.x && fromPos.y === targetPos.y)
  ) {
    return {
      chart,
      changed: false,
      swappedWithUnitId: null,
      swappedWithSummon: null,
      commandIds: [],
    };
  }

  const rawAbsF = Number.isFinite(context.absF) ? Math.max(0, Math.round(context.absF)) : 0;
  const targetAbsF =
    context.maxFrame !== undefined ? clampFrameInt(rawAbsF, context.maxFrame) : rawAbsF;
  const targetSubF = sanitizeNonNegativeInt(context.subF ?? 0, 0);

  const livePositions =
    context.currentAllyPositions ??
    deriveAllyPositionsAt(chart, targetAbsF, targetSubF, context.dataset);

  // 移動先に味方本体（召喚主自身も含む）が存在すれば不可分 2 者スワップ、無ければ別の移動可能召喚物とスワップ
  const swappedWithUnitId = resolveBoardOccupantAtTile(livePositions, targetPos);
  const swappedSummon = swappedWithUnitId
    ? null
    : resolveMovableSummonAtTile(context.currentAllySummons, targetPos, {
        ownerUnitId,
        summonId,
      });

  const next = cloneChart(chart);
  const touchedCommandIds: string[] = [];
  const movePurpose = context.purpose ?? 'reposition';

  upsertBoardMoveCommand(next, touchedCommandIds, {
    actorId: ownerUnitId,
    summonId,
    destPos: targetPos,
    targetAbsF,
    targetSubF,
    cmdSubF: targetSubF,
    movePurpose,
    dataset: context.dataset,
  });
  if (swappedWithUnitId) {
    upsertBoardMoveCommand(next, touchedCommandIds, {
      actorId: swappedWithUnitId,
      destPos: fromPos,
      targetAbsF,
      targetSubF,
      cmdSubF: targetSubF + 1,
      movePurpose,
      dataset: context.dataset,
    });
  } else if (swappedSummon) {
    upsertBoardMoveCommand(next, touchedCommandIds, {
      actorId: swappedSummon.ownerUnitId,
      summonId: swappedSummon.summonId,
      destPos: fromPos,
      targetAbsF,
      targetSubF,
      cmdSubF: targetSubF + 1,
      movePurpose,
      dataset: context.dataset,
    });
  }

  return {
    chart: next,
    changed: true,
    swappedWithUnitId,
    swappedWithSummon: swappedSummon
      ? { ownerUnitId: swappedSummon.ownerUnitId, summonId: swappedSummon.summonId }
      : null,
    commandIds: touchedCommandIds,
  };
}

// マスタ定義からアクションの対象種別（即時発動 / 味方指定 / 敵単体・マス指定 / 範囲指定）とプレビュー範囲を解決する
export function inspectActionTargeting(
  dataset: GameDataset,
  actorId: string,
  actionId: string
): ActionTargetingInfo {
  const action: ActionSpec | null =
    actorId === 'chief'
      ? (dataset.chiefPotestas[actionId]?.action ?? null)
      : (dataset.convicts[actorId]?.actions.find((a) => a.id === actionId) ?? null);

  if (!action) {
    return {
      action: null,
      targetMode: actionId === 'move' ? 'area_tile' : 'instant',
      requiresTile: actionId === 'move',
      isAllyTargeted: false,
      previewArea: 'tile',
      defaultPurpose: actionId === 'move' ? 'reposition' : 'action',
    };
  }

  const defaultPurpose: ChartCommand['purpose'] =
    action.category === 'switch'
      ? 'cancel'
      : action.category === 'move'
        ? 'reposition'
        : 'action';

  if (action.events.length === 0) {
    return {
      action,
      targetMode: 'instant',
      requiresTile: false,
      isAllyTargeted: false,
      previewArea: 'self',
      defaultPurpose,
    };
  }

  const firstEvent = action.events[0]!;
  const allEffects = action.events.flatMap((ev) => ev.effects);

  const hasAllyEnergy = allEffects.some(
    (eff) => eff.type === 'energy' && eff.target === 'target_ally'
  );
  const hasAllyBuff = allEffects.some(
    (eff) => eff.type === 'buff' && eff.modifier.scope === 'ally'
  );
  const hasHostileEffect = allEffects.some(
    (eff) => eff.type === 'dmg' || eff.type === 'core' || eff.type === 'mark'
  );

  // 範囲プレビューは field 効果があればその area を優先し、無ければ先頭イベントの area を用いる
  const fieldEffect = allEffects.find(
    (eff): eff is Extract<typeof eff, { type: 'field' }> => eff.type === 'field'
  );
  const previewArea = fieldEffect?.area ?? firstEvent.area;

  const isAllyTargeted =
    hasAllyEnergy ||
    hasAllyBuff ||
    (firstEvent.area === 'target_unit' &&
      !hasHostileEffect &&
      allEffects.some(
        (eff) =>
          (eff.type === 'buff' &&
            (eff.modifier.scope === 'ally' || eff.modifier.scope === 'target')) ||
          eff.type === 'energy'
      ));

  if (isAllyTargeted) {
    return {
      action,
      targetMode: 'ally_tile',
      requiresTile: true,
      isAllyTargeted: true,
      previewArea: 'target_unit',
      defaultPurpose,
    };
  }

  const isCasterAnchoredInstant =
    !action.moves_to_target &&
    !fieldEffect &&
    action.events.every(
      (ev) =>
        ev.area_anchor === 'caster' ||
        isAreaSpecSelfAnchored(ev.area) ||
        isAreaSpecAbsolute(ev.area)
    );

  if (
    isCasterAnchoredInstant ||
    previewArea === 'self' ||
    previewArea === 'front_3x4' ||
    previewArea === 'self_attack_range' ||
    isAreaSpecAbsolute(previewArea)
  ) {
    return {
      action,
      targetMode: 'instant',
      requiresTile: false,
      isAllyTargeted: false,
      previewArea,
      defaultPurpose,
    };
  }

  if (
    previewArea === 'cross' ||
    previewArea === 'diamond_5' ||
    previewArea === 'diamond' ||
    previewArea === 'grid_3x3' ||
    previewArea === 'row_col' ||
    (typeof previewArea === 'object' && 'offsets' in previewArea)
  ) {
    return {
      action,
      targetMode: 'area_tile',
      requiresTile: true,
      isAllyTargeted: false,
      previewArea,
      defaultPurpose,
    };
  }

  return {
    action,
    targetMode: 'enemy_tile',
    requiresTile: true,
    isAllyTargeted: false,
    previewArea: previewArea === 'target_unit' ? 'target_unit' : previewArea,
    defaultPurpose,
  };
}

function resolveEnemyAtTile(
  pos: GridPos,
  enemies: readonly EnemyOccupancyLike[]
): string | undefined {
  const candidates = enemies.filter(
    (enemy) =>
      enemy.appeared &&
      !enemy.defeated &&
      enemy.footprint.some((tile) => tile.x === pos.x && tile.y === pos.y)
  );
  if (candidates.length === 0) {
    return undefined;
  }
  // 盤面描画と同様に重複時は小サイズ（前面）を優先し、同面積なら安定ソートで決定論的に解決
  candidates.sort((a, b) => {
    const sizeDiff = a.footprint.length - b.footprint.length;
    if (sizeDiff !== 0) return sizeDiff;
    return a.instanceId.localeCompare(b.instanceId);
  });
  return candidates[0]?.instanceId;
}

// 盤面ドロップ／マスタップ／即時ボタン押下によるスキル・局長権能コマンド追加（対象味方・生存敵の自動解決付き）
export function castSkillOnBoard(
  chart: ChartFile,
  params: CastSkillOnBoardParams
): CastSkillOnBoardResult {
  const targeting = params.dataset
    ? inspectActionTargeting(params.dataset, params.actorId, params.actionId)
    : null;
  const stage = params.dataset?.stages[chart.stage_id];

  let resolvedPos: GridPos | undefined;
  if (params.targetPos) {
    const rawX = Number.isFinite(params.targetPos.x) ? Math.round(params.targetPos.x) : 0;
    const rawY = Number.isFinite(params.targetPos.y) ? Math.round(params.targetPos.y) : 0;
    resolvedPos = stage
      ? {
          x: Math.max(0, Math.min(stage.grid.cols - 1, rawX)),
          y: Math.max(0, Math.min(stage.grid.rows - 1, rawY)),
        }
      : { x: Math.max(0, rawX), y: Math.max(0, rawY) };
  }

  let resolvedTargetUnit =
    params.targetUnitId && params.targetUnitId.trim().length > 0
      ? params.targetUnitId.trim()
      : undefined;

  if (!resolvedTargetUnit && resolvedPos && targeting?.requiresTile !== false) {
    if (targeting?.isAllyTargeted) {
      const allyPosMap: Record<string, GridPos> = {};
      if (params.allyPositions) {
        for (const [uid, p] of Object.entries(params.allyPositions)) {
          allyPosMap[uid] = p;
        }
      } else if (params.snapshot) {
        for (const ally of Object.values(params.snapshot.allies)) {
          allyPosMap[ally.convictId] = ally.pos;
        }
      } else {
        Object.assign(
          allyPosMap,
          deriveAllyPositionsAt(chart, params.absF, params.subF ?? 0, params.dataset)
        );
      }

      for (const [uid, pos] of Object.entries(allyPosMap)) {
        if (pos.x === resolvedPos.x && pos.y === resolvedPos.y) {
          resolvedTargetUnit = uid;
          break;
        }
      }
    } else if (
      targeting?.previewArea !== 'self' &&
      !isAreaSpecBoardWide(targeting?.previewArea)
    ) {
      const hasHostileEffect =
        targeting?.action?.events.some((step) =>
          step.effects.some(
            (eff) => eff.type === 'dmg' || eff.type === 'core' || eff.type === 'mark'
          )
        ) ?? true;
      if (hasHostileEffect) {
        const enemies: EnemyOccupancyLike[] =
          params.enemies !== undefined
            ? [...params.enemies]
            : params.snapshot
              ? Object.values(params.snapshot.enemies).map((e) => ({
                  instanceId: e.instanceId,
                  appeared: e.appeared,
                  defeated: e.defeated,
                  footprint: e.footprint,
                }))
              : [];
        resolvedTargetUnit = resolveEnemyAtTile(resolvedPos, enemies);
      }
    }
  }

  // 味方対象スキル（例: 能力付与）で対象味方が自動解決できた場合は味方追従性を保つため target_unit を主とし、
  // 味方がいない空マスへのドロップ時は target_pos のみを付与する。
  // マス指定不要の即時発動スキル（例: ガオ必殺『吉星高照』の area_anchor: 'caster' や self / front_3x4 / all_board）には
  // target_pos / target_unit を付与しない。
  // 座標／範囲指定スキルには target_pos を常に付与し、生存敵がいれば target_unit も併記する。
  let finalTargetPos: GridPos | undefined = resolvedPos;
  if (targeting && !targeting.requiresTile) {
    finalTargetPos = undefined;
    resolvedTargetUnit = undefined;
  } else if (targeting?.isAllyTargeted && resolvedTargetUnit) {
    finalTargetPos = undefined;
  } else if (targeting?.previewArea === 'self') {
    finalTargetPos = undefined;
  }

  const added = addCommand(
    chart,
    {
      input_f: params.absF,
      sub_f: params.subF ?? 0,
      actor: params.actorId,
      action_id: params.actionId,
      purpose: params.purpose ?? targeting?.defaultPurpose ?? 'action',
      target_pos: finalTargetPos,
      target_unit: resolvedTargetUnit,
      tier: params.tier ?? 'core',
    },
    params.maxFrame
  );

  return {
    chart: added.chart,
    commandId: added.command.id,
    command: added.command,
  };
}

// ---- ラウンドトリップ保証 YAML シリアライザ ----

function buildSerializableCommand(cmd: ChartCommand): Record<string, unknown> {
  const cleaned = cleanCommand(cmd);
  const out: Record<string, unknown> = {
    id: cleaned.id,
    input_f: cleaned.input_f,
  };
  if (cleaned.sub_f !== 0) {
    out.sub_f = cleaned.sub_f;
  }
  out.actor = cleaned.actor;
  if (cleaned.summon_id !== undefined) {
    out.summon_id = cleaned.summon_id;
  }
  out.action_id = cleaned.action_id;
  if (cleaned.purpose !== 'action') {
    out.purpose = cleaned.purpose;
  }
  if (cleaned.target_pos !== undefined) {
    out.target_pos = { x: cleaned.target_pos.x, y: cleaned.target_pos.y };
  }
  if (cleaned.target_unit !== undefined) {
    out.target_unit = cleaned.target_unit;
  }
  if (cleaned.max_seq !== undefined) {
    out.max_seq = cleaned.max_seq;
  }
  if (cleaned.override_hit_f !== undefined) {
    out.override_hit_f = cleaned.override_hit_f;
  }
  if (cleaned.potestas_spend_eg !== undefined) {
    out.potestas_spend_eg = cleaned.potestas_spend_eg;
  }
  if (cleaned.phase !== undefined) {
    out.phase = cleaned.phase;
  }
  if (cleaned.depends_on.length > 0) {
    out.depends_on = [...cleaned.depends_on];
  }
  if (cleaned.tier !== 'core') {
    out.tier = cleaned.tier;
  }
  if (cleaned.memo !== undefined) {
    out.memo = cleaned.memo;
  }
  return out;
}

export interface SerializeChartOptions {
  /** 現在アクティブな編成スナップショット（未指定時は chart.roster があればそれを使用） */
  activeRoster?: RosterFile;
  /** バンドル元・参照元の基準編成（activeRoster と完全一致する場合は冗長な roster: を省略） */
  baseRoster?: RosterFile;
  /** 服従度 MAX 解決等の正規化に用いるコンビクトマスタ */
  convictMaster?: Readonly<Record<string, Convict>>;
}

// RosterFile を CORE_SCHEMA 互換かつ決定論的なシリアライズ対象オブジェクトへ正規化する。
// 独立 Roster YAML（roster_editor.ts）と Chart YAML 内インライン roster の双方で単一ソースとして共有する。
export function buildSerializableRosterPayload(
  roster: RosterFile,
  convictMaster?: Readonly<Record<string, Convict>>
): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    id: roster.id,
    name: typeof roster.name === 'string' ? roster.name : { ...roster.name },
  };

  const cleanedDesc = cleanLocalizedText(roster.description);
  if (cleanedDesc !== undefined) {
    payload.description = cleanedDesc;
  }
  if (typeof roster.chief_potestas === 'string' && roster.chief_potestas.trim().length > 0) {
    payload.chief_potestas = roster.chief_potestas.trim();
  }

  payload.entries = roster.entries.map((entry) => {
    const row: Record<string, unknown> = {
      convict_id: entry.convict_id,
    };
    // 自前プール（'self' または未指定）時は出力を省略し既存 YAML 互換を維持、助戦時のみ出力
    if (isAssistRosterUnit(entry)) {
      row.owner_id = resolveRosterUnitOwnerId(entry);
    }
    row.level = entry.level;
    if (entry.overflow_level !== undefined && entry.overflow_level > 0) {
      row.overflow_level = entry.overflow_level;
    }
    if (entry.reforge_atk_bonus !== undefined && entry.reforge_atk_bonus > 0) {
      row.reforge_atk_bonus = entry.reforge_atk_bonus;
    }
    row.shackle = entry.shackle;
    // 公開 YAML 書き出し時は新しい compliance_pct を出力する
    // （ただし旧 compliance_atk_bonus / compliance_atk のみを持つ未変更の旧データはその互換値を保持）
    if (entry.compliance_pct !== undefined) {
      row.compliance_pct = entry.compliance_pct;
    } else if (entry.compliance_atk_bonus !== undefined && entry.compliance_atk_bonus > 0) {
      row.compliance_atk_bonus = entry.compliance_atk_bonus;
    } else if (entry.compliance_atk !== undefined && entry.compliance_atk > 0) {
      row.compliance_atk = entry.compliance_atk;
    } else if (entry.compliance !== undefined) {
      row.compliance_pct = entry.compliance;
    } else {
      row.compliance_pct = getConvictComplianceMaxPct(convictMaster?.[entry.convict_id]);
    }
    row.ecb_level = entry.ecb_level;
    row.skills = [...entry.skills];
    if (entry.reconstructions.length > 0) {
      row.reconstructions = [...entry.reconstructions];
    }
    if (
      entry.reforge &&
      (entry.reforge.stage > 0 ||
        entry.reforge.selected_anchor_ids.length > 0 ||
        (entry.reforge.selected_ex_anchor_ids?.length ?? 0) > 0)
    ) {
      const rfRow: Record<string, unknown> = {
        stage: entry.reforge.stage,
      };
      if (entry.reforge.jump_unlocked === false) {
        rfRow.jump_unlocked = false;
      } else if (entry.reforge.jump_unlocked === true) {
        rfRow.jump_unlocked = true;
      }
      if (entry.reforge.jump_stages && entry.reforge.jump_stages.length > 0) {
        rfRow.jump_stages = [...entry.reforge.jump_stages];
      }
      if (
        entry.reforge.disabled_stat_node_ids &&
        entry.reforge.disabled_stat_node_ids.length > 0
      ) {
        rfRow.disabled_stat_node_ids = [...entry.reforge.disabled_stat_node_ids];
      }
      if (
        entry.reforge.disabled_jump_stages &&
        entry.reforge.disabled_jump_stages.length > 0
      ) {
        rfRow.disabled_jump_stages = [...entry.reforge.disabled_jump_stages];
      }
      rfRow.selected_anchor_ids = [...entry.reforge.selected_anchor_ids];
      if (
        entry.reforge.selected_ex_anchor_ids &&
        entry.reforge.selected_ex_anchor_ids.length > 0
      ) {
        rfRow.selected_ex_anchor_ids = [...entry.reforge.selected_ex_anchor_ids];
      }
      row.reforge = rfRow;
    }
    if (entry.crimebrands.length > 0) {
      row.crimebrands = [...entry.crimebrands];
    }
    if (entry.stat_override) {
      row.stat_override = { ...entry.stat_override };
    }
    return row;
  });

  return payload;
}

// 2 つの編成スナップショットがシリアライズ結果レベルで等価か判定する純粋ヘルパ
export function areSerializedRostersEqual(
  a: RosterFile,
  b: RosterFile,
  convictMaster?: Readonly<Record<string, Convict>>
): boolean {
  return (
    JSON.stringify(buildSerializableRosterPayload(a, convictMaster)) ===
    JSON.stringify(buildSerializableRosterPayload(b, convictMaster))
  );
}

// コマンド配列を input_f 昇順（同フレームは元の出現順を維持する安定ソート）へ整列する純粋ヘルパ
export function sortChartCommandsStable(commands: readonly ChartCommand[]): ChartCommand[] {
  return commands
    .map((cmd, index) => ({ cmd, index }))
    .sort((a, b) =>
      a.cmd.input_f !== b.cmd.input_f ? a.cmd.input_f - b.cmd.input_f : a.index - b.index
    )
    .map((item) => item.cmd);
}

// ChartFile を人間可読かつ CORE_SCHEMA 互換の YAML 文字列へシリアライズする。
// - commands は input_f 昇順（同フレームは元の出現順を維持する安定ソート）へ整列出力する。
// - activeRoster が基準編成 baseRoster と異なる（または baseRoster 未指定）場合は
//   1 ファイル完全再現用のインライン roster: ブロックを自動同梱する。
export function serializeChartToYaml(
  chart: ChartFile,
  options?: SerializeChartOptions
): string {
  const doc: Record<string, unknown> = {
    id: chart.id,
    name: chart.name,
  };

  const cleanedDesc = cleanLocalizedText(chart.description);
  if (cleanedDesc !== undefined) {
    doc.description = cleanedDesc;
  }

  doc.stage_id = chart.stage_id;
  doc.roster_id = chart.roster_id;

  const candidateRoster = options?.activeRoster ?? chart.roster;
  if (candidateRoster) {
    const shouldEmbedRoster =
      !options?.baseRoster ||
      !areSerializedRostersEqual(candidateRoster, options.baseRoster, options.convictMaster);
    if (shouldEmbedRoster) {
      doc.roster = buildSerializableRosterPayload(candidateRoster, options?.convictMaster);
    }
  }

  if (chart.selected_buffs && chart.selected_buffs.length > 0) {
    doc.selected_buffs = [...chart.selected_buffs];
  }
  if (chart.selected_modules && chart.selected_modules.length > 0) {
    doc.selected_modules = [...chart.selected_modules];
  }

  const initialPositions: Record<string, GridPos> = {};
  for (const [unitId, pos] of Object.entries(chart.initial_positions)) {
    initialPositions[unitId] = { x: pos.x, y: pos.y };
  }
  doc.initial_positions = initialPositions;

  if (chart.lint_config && chart.lint_config.min_global_input_gap_f !== 2) {
    doc.lint_config = {
      min_global_input_gap_f: chart.lint_config.min_global_input_gap_f,
    };
  }

  if (chart.auto_attack_mode === 'on') {
    doc.auto_attack_mode = 'on';
  }

  if (chart.duration_f !== undefined) {
    doc.duration_f = chart.duration_f;
  }

  if (chart.enemy_defeats && Object.keys(chart.enemy_defeats).length > 0) {
    doc.enemy_defeats = { ...chart.enemy_defeats };
  }

  if (chart.enemy_defeat_killers && Object.keys(chart.enemy_defeat_killers).length > 0) {
    doc.enemy_defeat_killers = { ...chart.enemy_defeat_killers };
  }

  if (chart.wave_clears && Object.keys(chart.wave_clears).length > 0) {
    doc.wave_clears = { ...chart.wave_clears };
  }

  // commands は input_f 昇順（同フレームは元の配列順を維持する安定ソート）へ整列して出力
  doc.commands = sortChartCommandsStable(chart.commands).map(buildSerializableCommand);

  return yaml.dump(doc, {
    schema: yaml.CORE_SCHEMA,
    noRefs: true,
    lineWidth: 120,
    sortKeys: false,
    skipInvalid: true,
  });
}

// ---- 再生中オートホールド ＆ アクティブキャラ・ライフサイクルの純粋状態遷移ヘルパ ----
// 再生中に味方キャラをアクティブ化・ドラッグ・ターゲティングした瞬間に自動一時停止し、
// 別キャラへの直接切替やポップアップ→D&D/ターゲティング遷移でも元の再生記憶を保持、
// 発動完了またはキャンセル解除時に自動で再生を再開する。
// ユーザーによる明示的な再生／一時停止（[再生] ボタン / Space）時は記憶をクリーンにクリアする。

export interface LiveAutoHoldState {
  activeActorId: string | null;
  isTargeting: boolean;
  isDragging: boolean;
  isHoldPaused: boolean;
  resumePlaybackAfterOp: boolean;
}

export type LiveAutoHoldEvent =
  | { type: 'activate_actor'; actorId: string; isPlaying: boolean }
  | { type: 'deactivate_actor' }
  | { type: 'begin_drag'; isPlaying: boolean }
  | { type: 'end_drag' }
  | { type: 'begin_targeting'; isPlaying: boolean }
  | { type: 'end_targeting'; allowResume?: boolean }
  | { type: 'cast_complete' }
  | { type: 'user_explicit_playback' }
  | { type: 'reset' };

export interface LiveAutoHoldTransition {
  state: LiveAutoHoldState;
  playbackCommand: 'none' | 'pause' | 'resume';
}

export const INITIAL_LIVE_AUTO_HOLD_STATE: LiveAutoHoldState = {
  activeActorId: null,
  isTargeting: false,
  isDragging: false,
  isHoldPaused: false,
  resumePlaybackAfterOp: false,
};

function hasAnyAutoHoldTrigger(state: LiveAutoHoldState): boolean {
  return state.activeActorId !== null || state.isTargeting || state.isDragging;
}

function enterAutoHold(
  prev: LiveAutoHoldState,
  isPlaying: boolean
): { isHoldPaused: boolean; resumePlaybackAfterOp: boolean; playbackCommand: 'none' | 'pause' } {
  // 既にオートホールドで自動停止中であれば、元の「操作前に再生中だった」記憶を維持する
  if (prev.isHoldPaused) {
    return {
      isHoldPaused: true,
      resumePlaybackAfterOp: prev.resumePlaybackAfterOp,
      playbackCommand: 'none',
    };
  }
  if (isPlaying) {
    return {
      isHoldPaused: true,
      resumePlaybackAfterOp: true,
      playbackCommand: 'pause',
    };
  }
  return {
    isHoldPaused: false,
    resumePlaybackAfterOp: false,
    playbackCommand: 'none',
  };
}

function releaseAutoHoldIfIdle(
  next: LiveAutoHoldState,
  allowResume: boolean
): LiveAutoHoldTransition {
  if (hasAnyAutoHoldTrigger(next)) {
    return { state: next, playbackCommand: 'none' };
  }
  const shouldResume = allowResume && next.resumePlaybackAfterOp;
  return {
    state: {
      ...next,
      isHoldPaused: false,
      resumePlaybackAfterOp: false,
    },
    playbackCommand: shouldResume ? 'resume' : 'none',
  };
}

export function transitionLiveAutoHold(
  prev: LiveAutoHoldState,
  event: LiveAutoHoldEvent
): LiveAutoHoldTransition {
  switch (event.type) {
    case 'activate_actor': {
      // 既にアクティブな同キャラを再タップした場合は非アクティブ解除し、ホールド記憶があれば自動再開する
      if (prev.activeActorId === event.actorId) {
        return releaseAutoHoldIfIdle(
          {
            ...prev,
            activeActorId: null,
            isTargeting: false,
          },
          true
        );
      }
      // 未アクティブ状態からアクティブ化、または別キャラへ直接切替（元の再生記憶は保持）
      const hold = enterAutoHold(prev, event.isPlaying);
      return {
        state: {
          ...prev,
          activeActorId: event.actorId,
          isTargeting: false,
          isHoldPaused: hold.isHoldPaused,
          resumePlaybackAfterOp: hold.resumePlaybackAfterOp,
        },
        playbackCommand: hold.playbackCommand,
      };
    }

    case 'deactivate_actor': {
      return releaseAutoHoldIfIdle(
        {
          ...prev,
          activeActorId: null,
          isTargeting: false,
          isDragging: false,
        },
        true
      );
    }

    case 'begin_drag': {
      const hold = enterAutoHold(prev, event.isPlaying);
      return {
        state: {
          ...prev,
          isDragging: true,
          isTargeting: false,
          isHoldPaused: hold.isHoldPaused,
          resumePlaybackAfterOp: hold.resumePlaybackAfterOp,
        },
        playbackCommand: hold.playbackCommand,
      };
    }

    case 'end_drag': {
      return releaseAutoHoldIfIdle(
        {
          ...prev,
          isDragging: false,
        },
        true
      );
    }

    case 'begin_targeting': {
      const hold = enterAutoHold(prev, event.isPlaying);
      return {
        state: {
          ...prev,
          isTargeting: true,
          isHoldPaused: hold.isHoldPaused,
          resumePlaybackAfterOp: hold.resumePlaybackAfterOp,
        },
        playbackCommand: hold.playbackCommand,
      };
    }

    case 'end_targeting': {
      return releaseAutoHoldIfIdle(
        {
          ...prev,
          isTargeting: false,
        },
        event.allowResume ?? true
      );
    }

    case 'cast_complete': {
      // スキル／権能の発動完了時: アクティブ状態とターゲティングを自動解除し、ホールド記憶があれば自動再開
      return releaseAutoHoldIfIdle(
        {
          ...prev,
          activeActorId: null,
          isTargeting: false,
          isDragging: false,
        },
        true
      );
    }

    case 'user_explicit_playback': {
      // ユーザーの明示的な再生／一時停止（Space / [再生]）を最優先し、オートホールド記憶をクリアする
      return {
        state: {
          ...prev,
          isHoldPaused: false,
          resumePlaybackAfterOp: false,
        },
        playbackCommand: 'none',
      };
    }

    case 'reset': {
      return {
        state: { ...INITIAL_LIVE_AUTO_HOLD_STATE },
        playbackCommand: 'none',
      };
    }
  }
}

// 盤面／ドックでアクターをアクティブ化した際、そのアクターに属するコマンドのうち
// 現在フレームに最も近いもの（同 F 優先 → 直前 F → 最寄り F）を返す純粋ヘルパ。
// 該当アクターのコマンドが 0 件の場合は null を返す。
export function findNearestCommandIdForActor(
  commands: readonly ChartCommand[],
  actorId: string,
  currentAbsF: number,
  currentSubF = 0
): string | null {
  const actorCommands = commands.filter((cmd) => cmd.actor === actorId);
  if (actorCommands.length === 0) {
    return null;
  }

  // 1. 同一フレーム（input_f === currentAbsF）最優先
  const sameFrame = actorCommands.filter((cmd) => cmd.input_f === currentAbsF);
  if (sameFrame.length > 0) {
    sameFrame.sort((a, b) => {
      const distA = Math.abs(a.sub_f - currentSubF);
      const distB = Math.abs(b.sub_f - currentSubF);
      if (distA !== distB) return distA - distB;
      const aLeq = a.sub_f <= currentSubF ? 0 : 1;
      const bLeq = b.sub_f <= currentSubF ? 0 : 1;
      if (aLeq !== bLeq) return aLeq - bLeq;
      if (a.sub_f !== b.sub_f) return a.sub_f - b.sub_f;
      return a.id.localeCompare(b.id);
    });
    return sameFrame[0]!.id;
  }

  // 2. 直前フレーム（input_f < currentAbsF のうち最新）
  const preceding = actorCommands.filter((cmd) => cmd.input_f < currentAbsF);
  if (preceding.length > 0) {
    preceding.sort((a, b) => {
      if (a.input_f !== b.input_f) return b.input_f - a.input_f;
      if (a.sub_f !== b.sub_f) return b.sub_f - a.sub_f;
      return a.id.localeCompare(b.id);
    });
    return preceding[0]!.id;
  }

  // 3. 最寄りフレーム（未来側で最小の input_f）
  const following = [...actorCommands].sort((a, b) => {
    if (a.input_f !== b.input_f) return a.input_f - b.input_f;
    if (a.sub_f !== b.sub_f) return a.sub_f - b.sub_f;
    return a.id.localeCompare(b.id);
  });
  return following[0]!.id;
}
