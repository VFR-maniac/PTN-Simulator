// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import yaml from 'js-yaml';
import type { Locale } from '../i18n/index.ts';
import type { ChartCommand, ChartFile, GridPos, LocalizedText } from '../schema/index.ts';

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
  action_id?: string;
  purpose?: ChartCommand['purpose'];
  target_pos?: GridPos | null;
  target_unit?: string | null;
  max_seq?: number | null;
  override_hit_f?: number | null;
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
  action_id: string;
  purpose?: ChartCommand['purpose'];
  target_pos?: GridPos;
  target_unit?: string;
  max_seq?: number;
  override_hit_f?: number;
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
  if ('phase' in patch) {
    merged.phase = cleanLocalizedText(patch.phase);
  }
  if ('memo' in patch) {
    merged.memo = cleanLocalizedText(patch.memo);
  }

  next.commands[idx] = cleanCommand(merged);
  return next;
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
    action_id: partial.action_id,
    purpose: partial.purpose ?? 'action',
    target_pos: partial.target_pos,
    target_unit: partial.target_unit,
    max_seq: partial.max_seq,
    override_hit_f: partial.override_hit_f,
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

// ChartFile を人間可読かつ CORE_SCHEMA 互換の YAML 文字列へシリアライズする。
// undefined フィールドや空のオプショナルマップを出力せず、再読込時に完全等価復元できる。
export function serializeChartToYaml(chart: ChartFile): string {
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

  if (chart.enemy_defeats && Object.keys(chart.enemy_defeats).length > 0) {
    doc.enemy_defeats = { ...chart.enemy_defeats };
  }

  if (chart.wave_clears && Object.keys(chart.wave_clears).length > 0) {
    doc.wave_clears = { ...chart.wave_clears };
  }

  doc.commands = chart.commands.map(buildSerializableCommand);

  return yaml.dump(doc, {
    schema: yaml.CORE_SCHEMA,
    noRefs: true,
    lineWidth: 120,
    sortKeys: false,
    skipInvalid: true,
  });
}
