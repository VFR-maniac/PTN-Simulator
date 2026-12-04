// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import yaml from 'js-yaml';
import type { Locale } from '../i18n/index.ts';
import {
  getStructuredCrimebrandTriggers,
  isAssistRosterUnit,
  resolveRosterUnitOwnerId,
  type Crimebrand,
  type LocalizedText,
  type Rarity,
  type RosterEntry,
  type RosterFile,
} from '../schema/index.ts';

// React / DOM に一切依存しない純粋 TypeScript の編成（Roster）編集コントローラ。
// Draft Roster・Undo/Redo スタック・枷/Lv/専属/スキルLv更新・刻印 I/II/III スロット競合管理・
// 刻印絞り込み検索・局長権能同期・ラウンドトリップ保証 Roster YAML シリアライザを一元提供する。

export const DEFAULT_MAX_ROSTER_HISTORY = 60;

export type CrimebrandSlotNumber = 1 | 2 | 3;
export type CrimebrandSlotFilter = 'all' | CrimebrandSlotNumber;
export type CrimebrandRarityFilter = 'all' | Rarity;
export type CrimebrandCategoryTag =
  | 'all'
  | 'damage'
  | 'energy'
  | 'core'
  | 'conditional'
  | 'opening';

export interface RosterEditorState {
  baseRoster: RosterFile;
  draftRoster: RosterFile;
  past: RosterFile[];
  future: RosterFile[];
  isDirty: boolean;
  maxHistory: number;
}

export interface SkillLevelsPatch {
  normal?: number;
  ult?: number;
  passive1?: number;
  passive2?: number;
}

export interface RosterUnitParamsPatch {
  level?: number;
  shackle?: number;
  ecb_level?: number;
  compliance?: number;
  skills?: readonly [number, number, number, number];
  skill_levels?: SkillLevelsPatch;
}

export interface CrimebrandSlotAllocation {
  slot1: string | null;
  slot2: string | null;
  slot3: string | null;
}

export interface EquipCrimebrandResult {
  roster: RosterFile;
  changed: boolean;
  replacedIds: string[];
  reason: 'equipped' | 'replaced' | 'duplicate' | 'unknown_unit' | 'unknown_crimebrand';
}

export interface TransferCrimebrandResult {
  roster: RosterFile;
  changed: boolean;
  removedFromUnitIds: string[];
  replacedIds: string[];
  reason:
    | 'transferred'
    | 'equipped'
    | 'replaced'
    | 'duplicate'
    | 'unknown_unit'
    | 'unknown_crimebrand';
}

export interface ReplaceUnitCrimebrandsResult {
  roster: RosterFile;
  changed: boolean;
  reason:
    | 'replaced'
    | 'unchanged'
    | 'unknown_unit'
    | 'unknown_crimebrand'
    | 'duplicate'
    | 'slot_conflict';
}

export interface ReplaceUnitCrimebrandsWithTransferResult {
  roster: RosterFile;
  changed: boolean;
  removedFromAllies: Array<{ unitId: string; crimebrandId: string }>;
  reason:
    | 'transferred'
    | 'replaced'
    | 'unchanged'
    | 'unknown_unit'
    | 'unknown_crimebrand'
    | 'duplicate'
    | 'slot_conflict';
}

export interface OtherAlliesEquippingOptions {
  sameOwnerOnly?: boolean;
}

export interface CrimebrandFilterOptions {
  query?: string;
  slotFilter?: CrimebrandSlotFilter;
  tagFilter?: CrimebrandCategoryTag;
  rarityFilter?: CrimebrandRarityFilter;
  hideUnowned?: boolean;
  unownedIds?: ReadonlySet<string>;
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

export function cloneRoster(roster: RosterFile): RosterFile {
  if (typeof structuredClone === 'function') {
    return structuredClone(roster);
  }
  return JSON.parse(JSON.stringify(roster)) as RosterFile;
}

export function areRostersEqual(a: unknown, b: unknown): boolean {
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
      if (!areRostersEqual(a[i], b[i])) {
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
      if (!areRostersEqual(a[key], b[key])) {
        return false;
      }
    }
    return true;
  }
  return false;
}

function normalizeCrimebrandSlots(slots: readonly number[] | undefined): CrimebrandSlotNumber[] {
  if (!slots || slots.length === 0) {
    return [1, 2, 3];
  }
  const unique = new Set<CrimebrandSlotNumber>();
  for (const s of slots) {
    if (s === 1 || s === 2 || s === 3) {
      unique.add(s);
    }
  }
  return unique.size > 0 ? Array.from(unique).sort((a, b) => a - b) : [1, 2, 3];
}

function cleanEntry(entry: RosterEntry): RosterEntry {
  const rawSkills = Array.isArray(entry.skills) ? entry.skills : [10, 10, 10, 10];
  const skills: [number, number, number, number] = [
    clampInt(rawSkills[0] ?? 10, 1, 10, 10),
    clampInt(rawSkills[1] ?? 10, 1, 10, 10),
    clampInt(rawSkills[2] ?? 10, 1, 10, 10),
    clampInt(rawSkills[3] ?? 10, 1, 10, 10),
  ];
  const cleaned: RosterEntry = {
    convict_id: entry.convict_id,
    level: clampInt(entry.level ?? 90, 1, 90, 90),
    shackle: clampInt(entry.shackle ?? 0, 0, 5, 0),
    compliance: clampInt(entry.compliance ?? 100, 0, 100, 100),
    ecb_level: clampInt(entry.ecb_level ?? 1, 0, 3, 1),
    skills,
    reconstructions: Array.isArray(entry.reconstructions)
      ? entry.reconstructions.filter((id) => typeof id === 'string' && id.trim().length > 0)
      : [],
    crimebrands: Array.isArray(entry.crimebrands)
      ? entry.crimebrands.filter((id) => typeof id === 'string' && id.trim().length > 0)
      : [],
  };
  if (isAssistRosterUnit(entry)) {
    cleaned.owner_id = resolveRosterUnitOwnerId(entry);
  }
  if (entry.stat_override) {
    const ov: { atk?: number; hp?: number } = {};
    if (typeof entry.stat_override.atk === 'number' && Number.isFinite(entry.stat_override.atk)) {
      ov.atk = entry.stat_override.atk;
    }
    if (typeof entry.stat_override.hp === 'number' && Number.isFinite(entry.stat_override.hp)) {
      ov.hp = entry.stat_override.hp;
    }
    if (ov.atk !== undefined || ov.hp !== undefined) {
      cleaned.stat_override = ov;
    }
  }
  return cleaned;
}

function cleanRoster(roster: RosterFile): RosterFile {
  const cleaned: RosterFile = {
    id: roster.id,
    name: cloneLocalizedText(roster.name),
    entries: roster.entries.map((entry) => cleanEntry(entry)),
  };
  if (roster.description !== undefined) {
    cleaned.description = cloneLocalizedText(roster.description);
  }
  if (typeof roster.chief_potestas === 'string' && roster.chief_potestas.trim().length > 0) {
    cleaned.chief_potestas = roster.chief_potestas.trim();
  }
  return cleaned;
}

function cloneLocalizedText(value: LocalizedText): LocalizedText {
  return typeof value === 'string' ? value : { ...value };
}

// ---- 1. Draft Roster 状態管理（Undo / Redo / Reset） ----

export function createRosterEditorState(
  baseRoster: RosterFile,
  maxHistory = DEFAULT_MAX_ROSTER_HISTORY
): RosterEditorState {
  const normalizedBase = cleanRoster(baseRoster);
  return {
    baseRoster: normalizedBase,
    draftRoster: cloneRoster(normalizedBase),
    past: [],
    future: [],
    isDirty: false,
    maxHistory: Math.max(1, Math.floor(maxHistory)),
  };
}

export function commitRosterEdit(
  state: RosterEditorState,
  nextRoster: RosterFile
): RosterEditorState {
  const normalizedNext = cleanRoster(nextRoster);
  if (areRostersEqual(state.draftRoster, normalizedNext)) {
    return state;
  }
  const nextPast = [...state.past, cloneRoster(state.draftRoster)];
  if (nextPast.length > state.maxHistory) {
    nextPast.splice(0, nextPast.length - state.maxHistory);
  }
  return {
    ...state,
    draftRoster: normalizedNext,
    past: nextPast,
    future: [],
    isDirty: !areRostersEqual(normalizedNext, state.baseRoster),
  };
}

export function undoRosterEdit(state: RosterEditorState): RosterEditorState {
  if (state.past.length === 0) {
    return state;
  }
  const previous = state.past[state.past.length - 1];
  if (!previous) {
    return state;
  }
  const nextPast = state.past.slice(0, -1);
  const nextFuture = [cloneRoster(state.draftRoster), ...state.future];
  if (nextFuture.length > state.maxHistory) {
    nextFuture.length = state.maxHistory;
  }
  const restored = cloneRoster(previous);
  return {
    ...state,
    draftRoster: restored,
    past: nextPast,
    future: nextFuture,
    isDirty: !areRostersEqual(restored, state.baseRoster),
  };
}

export function redoRosterEdit(state: RosterEditorState): RosterEditorState {
  if (state.future.length === 0) {
    return state;
  }
  const next = state.future[0];
  if (!next) {
    return state;
  }
  const nextPast = [...state.past, cloneRoster(state.draftRoster)];
  if (nextPast.length > state.maxHistory) {
    nextPast.splice(0, nextPast.length - state.maxHistory);
  }
  const nextFuture = state.future.slice(1);
  const restored = cloneRoster(next);
  return {
    ...state,
    draftRoster: restored,
    past: nextPast,
    future: nextFuture,
    isDirty: !areRostersEqual(restored, state.baseRoster),
  };
}

export function resetRosterEdits(state: RosterEditorState): RosterEditorState {
  return createRosterEditorState(state.baseRoster, state.maxHistory);
}

// ---- 2. 編成パラメータ更新ヘルパ ----

export function updateRosterUnitParams(
  roster: RosterFile,
  unitId: string,
  patch: RosterUnitParamsPatch
): RosterFile {
  const next = cloneRoster(roster);
  const entry = next.entries.find((e) => e.convict_id === unitId);
  if (!entry) {
    return next;
  }

  if (patch.level !== undefined) {
    entry.level = clampInt(patch.level, 1, 90, entry.level);
  }
  if (patch.shackle !== undefined) {
    entry.shackle = clampInt(patch.shackle, 0, 5, entry.shackle);
  }
  if (patch.ecb_level !== undefined) {
    entry.ecb_level = clampInt(patch.ecb_level, 0, 3, entry.ecb_level);
  }
  if (patch.compliance !== undefined) {
    entry.compliance = clampInt(patch.compliance, 0, 100, entry.compliance);
  }

  const nextSkills: [number, number, number, number] = [
    entry.skills[0],
    entry.skills[1],
    entry.skills[2],
    entry.skills[3],
  ];
  if (patch.skills !== undefined) {
    nextSkills[0] = clampInt(patch.skills[0], 1, 10, nextSkills[0]);
    nextSkills[1] = clampInt(patch.skills[1], 1, 10, nextSkills[1]);
    nextSkills[2] = clampInt(patch.skills[2], 1, 10, nextSkills[2]);
    nextSkills[3] = clampInt(patch.skills[3], 1, 10, nextSkills[3]);
  }
  if (patch.skill_levels !== undefined) {
    if (patch.skill_levels.normal !== undefined) {
      nextSkills[0] = clampInt(patch.skill_levels.normal, 1, 10, nextSkills[0]);
    }
    if (patch.skill_levels.ult !== undefined) {
      nextSkills[1] = clampInt(patch.skill_levels.ult, 1, 10, nextSkills[1]);
    }
    if (patch.skill_levels.passive1 !== undefined) {
      nextSkills[2] = clampInt(patch.skill_levels.passive1, 1, 10, nextSkills[2]);
    }
    if (patch.skill_levels.passive2 !== undefined) {
      nextSkills[3] = clampInt(patch.skill_levels.passive2, 1, 10, nextSkills[3]);
    }
  }
  entry.skills = nextSkills;

  return next;
}

export function setAllSkillLevels(
  roster: RosterFile,
  unitId: string,
  level: number
): RosterFile {
  const clamped = clampInt(level, 1, 10, 10);
  return updateRosterUnitParams(roster, unitId, {
    skills: [clamped, clamped, clamped, clamped],
  });
}

export function setRosterChiefPotestas(
  roster: RosterFile,
  potestasId: string | null | undefined
): RosterFile {
  const next = cloneRoster(roster);
  if (typeof potestasId === 'string' && potestasId.trim().length > 0) {
    next.chief_potestas = potestasId.trim();
  } else {
    delete next.chief_potestas;
  }
  return next;
}

// 対象キャラの助戦（アシスト）フラグを切り替える純粋ヘルパ
// isAssist === true で他局長在庫プール 'assist:<unitId>' を割り当て、false で自前プール（owner_id 削除）へ戻す
export function setRosterUnitAssist(
  roster: RosterFile,
  unitId: string,
  isAssist: boolean
): RosterFile {
  const next = cloneRoster(roster);
  const entry = next.entries.find((e) => e.convict_id === unitId);
  if (!entry) {
    return next;
  }
  if (isAssist) {
    entry.owner_id = `assist:${unitId}`;
  } else {
    delete entry.owner_id;
  }
  return next;
}

// ---- 3. 刻印 I / II / III スロット制約 ＆ 着脱ヘルパ ----

export function getUnitCrimebrandSlots(
  entry: RosterEntry,
  crimebrandMaster: Readonly<Record<string, Crimebrand>>
): CrimebrandSlotAllocation {
  const allocation: CrimebrandSlotAllocation = {
    slot1: null,
    slot2: null,
    slot3: null,
  };
  for (const cbId of entry.crimebrands) {
    const spec = crimebrandMaster[cbId];
    const slots = normalizeCrimebrandSlots(spec?.slots);
    for (const s of slots) {
      if (s === 1 && allocation.slot1 === null) allocation.slot1 = cbId;
      if (s === 2 && allocation.slot2 === null) allocation.slot2 = cbId;
      if (s === 3 && allocation.slot3 === null) allocation.slot3 = cbId;
    }
  }
  return allocation;
}

export function getConflictingCrimebrandIds(
  entry: RosterEntry,
  crimebrandId: string,
  crimebrandMaster: Readonly<Record<string, Crimebrand>>
): string[] {
  const targetSpec = crimebrandMaster[crimebrandId];
  if (!targetSpec) {
    return [];
  }
  const targetSlots = new Set(normalizeCrimebrandSlots(targetSpec.slots));
  const conflicting: string[] = [];
  for (const existingId of entry.crimebrands) {
    if (existingId === crimebrandId) continue;
    const existingSpec = crimebrandMaster[existingId];
    const existingSlots = normalizeCrimebrandSlots(existingSpec?.slots);
    if (existingSlots.some((s) => targetSlots.has(s))) {
      conflicting.push(existingId);
    }
  }
  return conflicting;
}

export function equipCrimebrand(
  roster: RosterFile,
  unitId: string,
  crimebrandId: string,
  crimebrandMaster: Readonly<Record<string, Crimebrand>>
): EquipCrimebrandResult {
  const next = cloneRoster(roster);
  const entry = next.entries.find((e) => e.convict_id === unitId);
  if (!entry) {
    return { roster: next, changed: false, replacedIds: [], reason: 'unknown_unit' };
  }
  const targetSpec = crimebrandMaster[crimebrandId];
  if (!targetSpec) {
    return { roster: next, changed: false, replacedIds: [], reason: 'unknown_crimebrand' };
  }
  if (entry.crimebrands.includes(crimebrandId)) {
    return { roster: next, changed: false, replacedIds: [], reason: 'duplicate' };
  }

  const targetSlots = new Set(normalizeCrimebrandSlots(targetSpec.slots));
  const kept: string[] = [];
  const replacedIds: string[] = [];
  const usedSlots = new Set<CrimebrandSlotNumber>(targetSlots);

  for (const existingId of entry.crimebrands) {
    const existingSpec = crimebrandMaster[existingId];
    const existingSlots = normalizeCrimebrandSlots(existingSpec?.slots);
    const hasConflict = existingSlots.some((s) => usedSlots.has(s));
    if (hasConflict || usedSlots.size + existingSlots.length > 3) {
      replacedIds.push(existingId);
    } else {
      for (const s of existingSlots) {
        usedSlots.add(s);
      }
      kept.push(existingId);
    }
  }

  entry.crimebrands = [...kept, crimebrandId];
  return {
    roster: next,
    changed: true,
    replacedIds,
    reason: replacedIds.length > 0 ? 'replaced' : 'equipped',
  };
}

export function unequipCrimebrand(
  roster: RosterFile,
  unitId: string,
  crimebrandId: string
): RosterFile {
  const next = cloneRoster(roster);
  const entry = next.entries.find((e) => e.convict_id === unitId);
  if (!entry) {
    return next;
  }
  entry.crimebrands = entry.crimebrands.filter((id) => id !== crimebrandId);
  return next;
}

// 対象キャラ以外で該当刻印を装着中の味方 ID 一覧を編成順で返す純粋ヘルパ
// 既定（sameOwnerOnly !== false）では対象キャラと同一 owner_id 在庫プールに属する他味方のみを返す
export function getOtherAlliesEquippingCrimebrand(
  roster: RosterFile,
  unitId: string,
  crimebrandId: string,
  options?: OtherAlliesEquippingOptions
): string[] {
  const sameOwnerOnly = options?.sameOwnerOnly !== false;
  const targetEntry = roster.entries.find((e) => e.convict_id === unitId);
  const targetOwnerId = resolveRosterUnitOwnerId(targetEntry);
  const result: string[] = [];
  for (const entry of roster.entries) {
    if (entry.convict_id === unitId) continue;
    if (sameOwnerOnly && resolveRosterUnitOwnerId(entry) !== targetOwnerId) continue;
    if (entry.crimebrands.includes(crimebrandId)) {
      result.push(entry.convict_id);
    }
  }
  return result;
}

// 同一 owner_id プール内で上限到達している他味方から該当刻印を外しつつ、同時に toUnitId へ
// equipCrimebrand（スロット競合入替込み）を 1 回のイミュータブル更新（1 Undo ステップ）で実行する純粋ヘルパ
export function transferCrimebrand(
  roster: RosterFile,
  toUnitId: string,
  crimebrandId: string,
  crimebrandMaster: Readonly<Record<string, Crimebrand>>
): TransferCrimebrandResult {
  const toEntry = roster.entries.find((e) => e.convict_id === toUnitId);
  if (!toEntry) {
    return {
      roster: cloneRoster(roster),
      changed: false,
      removedFromUnitIds: [],
      replacedIds: [],
      reason: 'unknown_unit',
    };
  }
  const spec = crimebrandMaster[crimebrandId];
  if (!spec) {
    return {
      roster: cloneRoster(roster),
      changed: false,
      removedFromUnitIds: [],
      replacedIds: [],
      reason: 'unknown_crimebrand',
    };
  }
  if (toEntry.crimebrands.includes(crimebrandId)) {
    return {
      roster: cloneRoster(roster),
      changed: false,
      removedFromUnitIds: [],
      replacedIds: [],
      reason: 'duplicate',
    };
  }

  const otherAllies = getOtherAlliesEquippingCrimebrand(roster, toUnitId, crimebrandId, {
    sameOwnerOnly: true,
  });
  const removalsNeeded =
    spec.max_copies !== undefined
      ? Math.max(0, otherAllies.length + 1 - spec.max_copies)
      : otherAllies.length > 0
        ? 1
        : 0;
  const removedFromUnitIds = otherAllies.slice(0, removalsNeeded);

  const working = cloneRoster(roster);
  if (removedFromUnitIds.length > 0) {
    const removeSet = new Set(removedFromUnitIds);
    for (const entry of working.entries) {
      if (removeSet.has(entry.convict_id)) {
        entry.crimebrands = entry.crimebrands.filter((id) => id !== crimebrandId);
      }
    }
  }

  const equipOutcome = equipCrimebrand(working, toUnitId, crimebrandId, crimebrandMaster);
  return {
    roster: equipOutcome.roster,
    changed: equipOutcome.changed,
    removedFromUnitIds,
    replacedIds: equipOutcome.replacedIds,
    reason: removedFromUnitIds.length > 0 ? 'transferred' : equipOutcome.reason,
  };
}

// 1 クリック試着用：対象キャラの刻印配列をスロット I/II/III 整合検証の上で丸ごと安全置換する
export function replaceUnitCrimebrands(
  roster: RosterFile,
  unitId: string,
  crimebrandIds: readonly string[],
  crimebrandMaster: Readonly<Record<string, Crimebrand>>
): ReplaceUnitCrimebrandsResult {
  const next = cloneRoster(roster);
  const entry = next.entries.find((e) => e.convict_id === unitId);
  if (!entry) {
    return { roster: next, changed: false, reason: 'unknown_unit' };
  }

  const seenIds = new Set<string>();
  const usedSlots = new Set<CrimebrandSlotNumber>();
  const normalizedIds: string[] = [];

  for (const rawId of crimebrandIds) {
    const cbId = rawId.trim();
    if (cbId.length === 0) continue;
    if (seenIds.has(cbId)) {
      return { roster: next, changed: false, reason: 'duplicate' };
    }
    const spec = crimebrandMaster[cbId];
    if (!spec) {
      return { roster: next, changed: false, reason: 'unknown_crimebrand' };
    }
    const slots = normalizeCrimebrandSlots(spec.slots);
    for (const s of slots) {
      if (usedSlots.has(s)) {
        return { roster: next, changed: false, reason: 'slot_conflict' };
      }
      usedSlots.add(s);
    }
    if (usedSlots.size > 3) {
      return { roster: next, changed: false, reason: 'slot_conflict' };
    }
    seenIds.add(cbId);
    normalizedIds.push(cbId);
  }

  const unchanged =
    entry.crimebrands.length === normalizedIds.length &&
    entry.crimebrands.every((id, idx) => id === normalizedIds[idx]);
  if (unchanged) {
    return { roster: next, changed: false, reason: 'unchanged' };
  }

  entry.crimebrands = normalizedIds;
  return { roster: next, changed: true, reason: 'replaced' };
}

// ファインダー [入替試着] 用純粋ヘルパ：
// 対象キャラへ crimebrandIds を一括装着する際、同一 owner_id プール内で max_copies 上限を超過する
// 他味方装着分を自動的に解除し、1 回のイミュータブル更新（1 Undo ステップ）で双方整合完了させる
export function replaceUnitCrimebrandsWithTransfer(
  roster: RosterFile,
  toUnitId: string,
  crimebrandIds: readonly string[],
  crimebrandMaster: Readonly<Record<string, Crimebrand>>
): ReplaceUnitCrimebrandsWithTransferResult {
  const next = cloneRoster(roster);
  const entry = next.entries.find((e) => e.convict_id === toUnitId);
  if (!entry) {
    return { roster: next, changed: false, removedFromAllies: [], reason: 'unknown_unit' };
  }

  const seenIds = new Set<string>();
  const usedSlots = new Set<CrimebrandSlotNumber>();
  const normalizedIds: string[] = [];

  for (const rawId of crimebrandIds) {
    const cbId = rawId.trim();
    if (cbId.length === 0) continue;
    if (seenIds.has(cbId)) {
      return { roster: next, changed: false, removedFromAllies: [], reason: 'duplicate' };
    }
    const spec = crimebrandMaster[cbId];
    if (!spec) {
      return { roster: next, changed: false, removedFromAllies: [], reason: 'unknown_crimebrand' };
    }
    const slots = normalizeCrimebrandSlots(spec.slots);
    for (const s of slots) {
      if (usedSlots.has(s)) {
        return { roster: next, changed: false, removedFromAllies: [], reason: 'slot_conflict' };
      }
      usedSlots.add(s);
    }
    if (usedSlots.size > 3) {
      return { roster: next, changed: false, removedFromAllies: [], reason: 'slot_conflict' };
    }
    seenIds.add(cbId);
    normalizedIds.push(cbId);
  }

  const removedFromAllies: Array<{ unitId: string; crimebrandId: string }> = [];
  for (const cbId of normalizedIds) {
    const spec = crimebrandMaster[cbId];
    if (!spec || spec.max_copies === undefined) continue;
    const samePoolOthers = getOtherAlliesEquippingCrimebrand(next, toUnitId, cbId, {
      sameOwnerOnly: true,
    });
    const removalsNeeded = Math.max(0, samePoolOthers.length + 1 - spec.max_copies);
    if (removalsNeeded <= 0) continue;
    const toRemove = samePoolOthers.slice(0, removalsNeeded);
    const removeSet = new Set(toRemove);
    for (const ally of next.entries) {
      if (!removeSet.has(ally.convict_id)) continue;
      ally.crimebrands = ally.crimebrands.filter((id) => id !== cbId);
      removedFromAllies.push({ unitId: ally.convict_id, crimebrandId: cbId });
    }
  }

  const targetUnchanged =
    entry.crimebrands.length === normalizedIds.length &&
    entry.crimebrands.every((id, idx) => id === normalizedIds[idx]);
  if (targetUnchanged && removedFromAllies.length === 0) {
    return { roster: next, changed: false, removedFromAllies: [], reason: 'unchanged' };
  }

  entry.crimebrands = normalizedIds;
  return {
    roster: next,
    changed: true,
    removedFromAllies,
    reason: removedFromAllies.length > 0 ? 'transferred' : 'replaced',
  };
}

// ---- 4. 刻印絞り込み検索ヘルパ ----

const DAMAGE_BUCKETS = new Set<string>([
  'dmg_up',
  'atk_pct',
  'dmg_taken_up',
  'elemental_vuln',
  'skill_scale',
  'independent_mul',
  'crit_dmg',
  'normal_dmg',
  'ult_dmg',
]);

function collectAllLocalizedStrings(text: LocalizedText | undefined): string[] {
  if (!text) return [];
  if (typeof text === 'string') return [text];
  return Object.values(text).filter((v): v is string => typeof v === 'string');
}

export function extractCrimebrandTags(cb: Crimebrand): Exclude<CrimebrandCategoryTag, 'all'>[] {
  const tags = new Set<Exclude<CrimebrandCategoryTag, 'all'>>();

  if (cb.triggers.includes('on_enter') || cb.triggers.includes('battle_init')) {
    tags.add('opening');
  }
  if (cb.triggers.includes('on_core_break')) {
    tags.add('core');
  }

  const allModifiers = [...cb.modifiers];
  for (const trig of getStructuredCrimebrandTriggers(cb)) {
    if (trig.event === 'on_core_break') {
      tags.add('core');
    }
    if (trig.energy_gain !== undefined && trig.energy_gain > 0) {
      tags.add('energy');
    }
    if (trig.condition) {
      tags.add('conditional');
    }
    allModifiers.push(...trig.modifiers);
  }

  for (const mod of allModifiers) {
    if (DAMAGE_BUCKETS.has(mod.bucket)) {
      tags.add('damage');
    }
    if (mod.bucket.includes('energy')) {
      tags.add('energy');
    }
    if (mod.condition || mod.formula) {
      tags.add('conditional');
    }
    if (
      mod.condition &&
      (mod.condition.includes('core_state') || mod.condition.includes('current_cores'))
    ) {
      tags.add('core');
    }
  }

  for (const listener of cb.listeners) {
    if (listener.on === 'CORE_BROKEN' || listener.on === 'CORE_DAMAGE_DEALT') {
      tags.add('core');
    }
    if (listener.filter) {
      tags.add('conditional');
    }
  }

  // テキスト説明からエネルギー系刻印も安全に拾う
  const searchableMeta = [
    cb.id,
    ...collectAllLocalizedStrings(cb.name),
    ...collectAllLocalizedStrings(cb.description),
    ...collectAllLocalizedStrings(cb.notes),
  ]
    .join(' ')
    .toLowerCase();
  if (
    searchableMeta.includes('energy') ||
    searchableMeta.includes('エネ') ||
    searchableMeta.includes('empower')
  ) {
    tags.add('energy');
  }

  return Array.from(tags);
}

const RARITY_SORT_ORDER: Record<Rarity, number> = {
  S: 0,
  A: 1,
  B: 2,
};

const SLOT_STAT_LABELS: Readonly<Record<string, { ja: string; en: string }>> = {
  atk_pct: { ja: 'ATK', en: 'ATK' },
  hp_pct: { ja: 'HP', en: 'HP' },
  def_pct: { ja: 'DEF', en: 'DEF' },
  mdf_pct: { ja: 'MDF', en: 'MDF' },
  crit_rate: { ja: 'クリ率', en: 'Crit Rate' },
  crit_dmg: { ja: 'クリダメ', en: 'Crit DMG' },
  atk_speed: { ja: '攻速', en: 'ATK SPD' },
  energy_regen: { ja: 'エネ回復', en: 'Energy Regen' },
  dmg_up: { ja: '与ダメ', en: 'DMG' },
  skill_dmg: { ja: 'スキルダメ', en: 'Skill DMG' },
  normal_dmg: { ja: '通常ダメ', en: 'Normal DMG' },
  magic_dmg: { ja: '魔法ダメ', en: 'Magic DMG' },
  physical_dmg: { ja: '物理ダメ', en: 'Phys DMG' },
  elemental_dmg: { ja: '元素ダメ', en: 'Elem DMG' },
  freeze_dmg: { ja: '凍結ダメ', en: 'Freeze DMG' },
  summon_dmg: { ja: '召喚物ダメ', en: 'Summon DMG' },
  heal_effect: { ja: '回復効果', en: 'Heal Effect' },
  dmg_reduction: { ja: '被ダメ軽減', en: 'DMG Red' },
};

// 刻印の部位 I / II / III 最大強化ステータスを日英整形文字列へ変換（ツールチップ表示用）
export function formatCrimebrandSlotStats(cb: Crimebrand | undefined, locale: Locale = 'ja'): string {
  if (!cb?.slot_stats) return '';
  const parts: string[] = [];
  const entries: Array<{ key: '1' | '2' | '3'; roman: string }> = [
    { key: '1', roman: 'I' },
    { key: '2', roman: 'II' },
    { key: '3', roman: 'III' },
  ];
  for (const { key, roman } of entries) {
    const st = cb.slot_stats[key];
    if (!st) continue;
    const labelRec = SLOT_STAT_LABELS[st.stat];
    const statLabel = labelRec ? labelRec[locale] : st.stat;
    if (st.unit === 'flat') {
      parts.push(`${roman}: ${statLabel} +${st.value}`);
    } else {
      const pct = Math.round(st.value * 1000) / 10;
      const pctStr = Number.isInteger(pct) ? String(pct) : pct.toFixed(1);
      parts.push(`${roman}: ${statLabel} +${pctStr}%`);
    }
  }
  return parts.join(' / ');
}

export function filterCrimebrands(
  crimebrands: readonly Crimebrand[],
  options: CrimebrandFilterOptions = {}
): Crimebrand[] {
  const normalizedQuery = (options.query ?? '').trim().toLowerCase();
  const slotFilter = options.slotFilter ?? 'all';
  const tagFilter = options.tagFilter ?? 'all';
  const rarityFilter = options.rarityFilter ?? 'all';
  const hideUnowned = options.hideUnowned ?? false;
  const unownedIds = options.unownedIds;

  const filtered = crimebrands.filter((cb) => {
    if (hideUnowned && unownedIds && unownedIds.has(cb.id)) {
      return false;
    }

    if (rarityFilter !== 'all' && cb.rarity !== rarityFilter) {
      return false;
    }

    if (slotFilter !== 'all') {
      const slots = normalizeCrimebrandSlots(cb.slots);
      if (!slots.includes(slotFilter)) {
        return false;
      }
    }

    if (tagFilter !== 'all') {
      const tags = extractCrimebrandTags(cb);
      if (!tags.includes(tagFilter)) {
        return false;
      }
    }

    if (normalizedQuery.length > 0) {
      const haystackParts: string[] = [
        cb.id,
        ...collectAllLocalizedStrings(cb.name),
        ...collectAllLocalizedStrings(cb.description),
        ...collectAllLocalizedStrings(cb.notes),
      ];
      for (const mod of cb.modifiers) {
        haystackParts.push(mod.id, mod.bucket);
        haystackParts.push(...collectAllLocalizedStrings(mod.label));
        haystackParts.push(...collectAllLocalizedStrings(mod.description));
      }
      for (const trig of getStructuredCrimebrandTriggers(cb)) {
        for (const mod of trig.modifiers) {
          haystackParts.push(mod.id, mod.bucket);
          haystackParts.push(...collectAllLocalizedStrings(mod.label));
          haystackParts.push(...collectAllLocalizedStrings(mod.description));
        }
      }
      const haystack = haystackParts.join('\n').toLowerCase();
      if (!haystack.includes(normalizedQuery)) {
        return false;
      }
    }

    return true;
  });

  // 探しやすさのためレアリティ降順（S -> A -> B）→ スロット数降順 → 先頭スロット昇順 → ID 辞書順へ安定整列
  filtered.sort((a, b) => {
    const rDiff = (RARITY_SORT_ORDER[a.rarity] ?? 9) - (RARITY_SORT_ORDER[b.rarity] ?? 9);
    if (rDiff !== 0) return rDiff;
    const slotsA = normalizeCrimebrandSlots(a.slots);
    const slotsB = normalizeCrimebrandSlots(b.slots);
    if (slotsB.length !== slotsA.length) return slotsB.length - slotsA.length;
    const minDiff = (slotsA[0] ?? 1) - (slotsB[0] ?? 1);
    if (minDiff !== 0) return minDiff;
    return a.id.localeCompare(b.id);
  });

  return filtered;
}

// ---- 5. ラウンドトリップ保証 Roster YAML シリアライザ ----

export function serializeRosterToYaml(roster: RosterFile): string {
  const cleaned = cleanRoster(roster);
  const payload: Record<string, unknown> = {
    id: cleaned.id,
    name: cleaned.name,
  };

  if (cleaned.description !== undefined) {
    payload.description = cleaned.description;
  }
  if (cleaned.chief_potestas !== undefined) {
    payload.chief_potestas = cleaned.chief_potestas;
  }

  payload.entries = cleaned.entries.map((entry) => {
    const row: Record<string, unknown> = {
      convict_id: entry.convict_id,
    };
    // 自前プール（'self' または未指定）時は出力を省略し既存 YAML 互換を維持、助戦時のみ出力
    if (isAssistRosterUnit(entry)) {
      row.owner_id = resolveRosterUnitOwnerId(entry);
    }
    row.level = entry.level;
    row.shackle = entry.shackle;
    row.compliance = entry.compliance;
    row.ecb_level = entry.ecb_level;
    row.skills = [...entry.skills];
    if (entry.reconstructions.length > 0) {
      row.reconstructions = [...entry.reconstructions];
    }
    if (entry.crimebrands.length > 0) {
      row.crimebrands = [...entry.crimebrands];
    }
    if (entry.stat_override) {
      row.stat_override = { ...entry.stat_override };
    }
    return row;
  });

  return yaml.dump(payload, {
    schema: yaml.CORE_SCHEMA,
    lineWidth: 120,
    noRefs: true,
    sortKeys: false,
  });
}
