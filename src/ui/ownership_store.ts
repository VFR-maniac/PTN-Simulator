// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

// React / DOM に依存しない純粋 TypeScript の所持管理ストア（ブラックリスト方式：既定＝全所持）。
// 刻印およびコンビクトの未所持 ID リストを一元正規化・操作・localStorage 永続化する。

export const OWNERSHIP_STORAGE_KEY = 'ptn_simulator:ownership';

export interface OwnershipState {
  unownedCrimebrandIds: string[];
  unownedConvictIds: string[];
}

export interface OwnershipStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function compareIdAsc(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function normalizeIdList(raw: unknown): string[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const unique = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (trimmed.length > 0) {
      unique.add(trimmed);
    }
  }
  return Array.from(unique).sort(compareIdAsc);
}

function getDefaultStorage(): OwnershipStorageLike | null {
  try {
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis) {
      return (globalThis as { localStorage?: OwnershipStorageLike }).localStorage ?? null;
    }
  } catch {
    return null;
  }
  return null;
}

export function createEmptyOwnershipState(): OwnershipState {
  return {
    unownedCrimebrandIds: [],
    unownedConvictIds: [],
  };
}

// 破損オブジェクト・非文字列・重複・空白のみ ID を安全に除去し昇順ソートで正規化する
export function normalizeOwnershipState(raw: unknown): OwnershipState {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return createEmptyOwnershipState();
  }
  const record = raw as Record<string, unknown>;
  return {
    unownedCrimebrandIds: normalizeIdList(record.unownedCrimebrandIds),
    unownedConvictIds: normalizeIdList(record.unownedConvictIds),
  };
}

export function isCrimebrandOwned(state: OwnershipState, id: string): boolean {
  const trimmed = id.trim();
  if (trimmed.length === 0) return true;
  return !state.unownedCrimebrandIds.includes(trimmed);
}

export function toggleCrimebrandOwned(state: OwnershipState, id: string): OwnershipState {
  const normalized = normalizeOwnershipState(state);
  const trimmed = id.trim();
  if (trimmed.length === 0) {
    return normalized;
  }
  const set = new Set(normalized.unownedCrimebrandIds);
  if (set.has(trimmed)) {
    set.delete(trimmed);
  } else {
    set.add(trimmed);
  }
  return {
    unownedCrimebrandIds: Array.from(set).sort(compareIdAsc),
    unownedConvictIds: normalized.unownedConvictIds,
  };
}

export function isConvictOwned(state: OwnershipState, id: string): boolean {
  const trimmed = id.trim();
  if (trimmed.length === 0) return true;
  return !state.unownedConvictIds.includes(trimmed);
}

export function toggleConvictOwned(state: OwnershipState, id: string): OwnershipState {
  const normalized = normalizeOwnershipState(state);
  const trimmed = id.trim();
  if (trimmed.length === 0) {
    return normalized;
  }
  const set = new Set(normalized.unownedConvictIds);
  if (set.has(trimmed)) {
    set.delete(trimmed);
  } else {
    set.add(trimmed);
  }
  return {
    unownedCrimebrandIds: normalized.unownedCrimebrandIds,
    unownedConvictIds: Array.from(set).sort(compareIdAsc),
  };
}

// 表示中フィルタ結果の一括所持化（owned=true）／一括未所持化（owned=false）用ヘルパ
export function setManyCrimebrandsOwned(
  state: OwnershipState,
  ids: readonly string[],
  owned: boolean
): OwnershipState {
  const normalized = normalizeOwnershipState(state);
  const set = new Set(normalized.unownedCrimebrandIds);
  for (const rawId of ids) {
    if (typeof rawId !== 'string') continue;
    const trimmed = rawId.trim();
    if (trimmed.length === 0) continue;
    if (owned) {
      set.delete(trimmed);
    } else {
      set.add(trimmed);
    }
  }
  return {
    unownedCrimebrandIds: Array.from(set).sort(compareIdAsc),
    unownedConvictIds: normalized.unownedConvictIds,
  };
}

export function resetUnownedCrimebrands(state: OwnershipState): OwnershipState {
  const normalized = normalizeOwnershipState(state);
  return {
    unownedCrimebrandIds: [],
    unownedConvictIds: normalized.unownedConvictIds,
  };
}

export function resetUnownedConvicts(state: OwnershipState): OwnershipState {
  const normalized = normalizeOwnershipState(state);
  return {
    unownedCrimebrandIds: normalized.unownedCrimebrandIds,
    unownedConvictIds: [],
  };
}

// プライベートモード・ストレージ不可・JSON破損時も例外を投げず空状態（全所持）へ安全フォールバックする
export function loadOwnershipState(storage?: OwnershipStorageLike | null): OwnershipState {
  const target = storage === undefined ? getDefaultStorage() : storage;
  if (!target) {
    return createEmptyOwnershipState();
  }
  try {
    const raw = target.getItem(OWNERSHIP_STORAGE_KEY);
    if (!raw) {
      return createEmptyOwnershipState();
    }
    const parsed: unknown = JSON.parse(raw);
    return normalizeOwnershipState(parsed);
  } catch {
    return createEmptyOwnershipState();
  }
}

export function saveOwnershipState(
  state: OwnershipState,
  storage?: OwnershipStorageLike | null
): boolean {
  const target = storage === undefined ? getDefaultStorage() : storage;
  if (!target) {
    return false;
  }
  try {
    const normalized = normalizeOwnershipState(state);
    target.setItem(OWNERSHIP_STORAGE_KEY, JSON.stringify(normalized));
    return true;
  } catch {
    return false;
  }
}
