// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { describe, expect, it } from 'vitest';
import {
  OWNERSHIP_STORAGE_KEY,
  createEmptyOwnershipState,
  isConvictOwned,
  isCrimebrandOwned,
  loadOwnershipState,
  normalizeOwnershipState,
  resetUnownedConvicts,
  resetUnownedCrimebrands,
  saveOwnershipState,
  setManyCrimebrandsOwned,
  toggleConvictOwned,
  toggleCrimebrandOwned,
  type OwnershipStorageLike,
} from '../../src/ui/ownership_store.ts';

function createMemoryStorage(): OwnershipStorageLike & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem(key: string): string | null {
      return map.has(key) ? (map.get(key) ?? null) : null;
    },
    setItem(key: string, value: string): void {
      map.set(key, value);
    },
  };
}

describe('Pure ownership store & localStorage persistence (src/ui/ownership_store.ts)', () => {
  it('defaults to all-owned empty state and normalizes duplicates, sorting, and corrupt values safely', () => {
    const empty = createEmptyOwnershipState();
    expect(empty).toEqual({ unownedCrimebrandIds: [], unownedConvictIds: [] });
    expect(isCrimebrandOwned(empty, 'belltower')).toBe(true);
    expect(isConvictOwned(empty, 'requiem')).toBe(true);

    // Corrupt / non-object inputs fall back safely
    expect(normalizeOwnershipState(null)).toEqual(empty);
    expect(normalizeOwnershipState(undefined)).toEqual(empty);
    expect(normalizeOwnershipState('corrupt')).toEqual(empty);
    expect(normalizeOwnershipState(42)).toEqual(empty);
    expect(normalizeOwnershipState(['a', 'b'])).toEqual(empty);

    // Deduplicates, trims, removes non-strings/empty strings, and sorts ascending
    const normalized = normalizeOwnershipState({
      unownedCrimebrandIds: ['  belltower ', 'advent', 'belltower', '', '   ', 123, null, 'embrace_of_the_dead'],
      unownedConvictIds: ['requiem', 'falulu', 'falulu', {}, undefined, '  '],
      extraIgnored: true,
    });
    expect(normalized).toEqual({
      unownedCrimebrandIds: ['advent', 'belltower', 'embrace_of_the_dead'],
      unownedConvictIds: ['falulu', 'requiem'],
    });
  });

  it('toggles crimebrand/convict ownership immutably and supports bulk updates and targeted resets', () => {
    const s0 = createEmptyOwnershipState();

    // Toggle crimebrand unowned -> owned -> unowned
    const s1 = toggleCrimebrandOwned(s0, 'belltower');
    expect(s0.unownedCrimebrandIds).toEqual([]);
    expect(isCrimebrandOwned(s1, 'belltower')).toBe(false);
    expect(isCrimebrandOwned(s1, 'advent')).toBe(true);

    const s2 = toggleCrimebrandOwned(s1, 'advent');
    expect(s2.unownedCrimebrandIds).toEqual(['advent', 'belltower']);

    const s3 = toggleCrimebrandOwned(s2, 'belltower');
    expect(s3.unownedCrimebrandIds).toEqual(['advent']);
    expect(isCrimebrandOwned(s3, 'belltower')).toBe(true);

    // Blank ID is safely ignored
    expect(toggleCrimebrandOwned(s3, '   ')).toEqual(s3);

    // Toggle convict independently without touching crimebrands
    const s4 = toggleConvictOwned(s3, 'requiem');
    expect(isConvictOwned(s4, 'requiem')).toBe(false);
    expect(isConvictOwned(s4, 'falulu')).toBe(true);
    expect(s4.unownedCrimebrandIds).toEqual(['advent']);

    const s5 = toggleConvictOwned(s4, 'falulu');
    expect(s5.unownedConvictIds).toEqual(['falulu', 'requiem']);

    const s6 = toggleConvictOwned(s5, 'requiem');
    expect(s6.unownedConvictIds).toEqual(['falulu']);

    // Bulk mark crimebrands unowned / owned
    const bulkUnowned = setManyCrimebrandsOwned(
      s6,
      ['embrace_of_the_dead', 'belltower', 'advent', '  '],
      false
    );
    expect(bulkUnowned.unownedCrimebrandIds).toEqual([
      'advent',
      'belltower',
      'embrace_of_the_dead',
    ]);
    expect(bulkUnowned.unownedConvictIds).toEqual(['falulu']);

    const bulkPartialOwned = setManyCrimebrandsOwned(
      bulkUnowned,
      ['advent', 'embrace_of_the_dead'],
      true
    );
    expect(bulkPartialOwned.unownedCrimebrandIds).toEqual(['belltower']);
    expect(bulkPartialOwned.unownedConvictIds).toEqual(['falulu']);

    // Independent resets
    const resetCb = resetUnownedCrimebrands(bulkPartialOwned);
    expect(resetCb.unownedCrimebrandIds).toEqual([]);
    expect(resetCb.unownedConvictIds).toEqual(['falulu']);

    const resetCv = resetUnownedConvicts(bulkPartialOwned);
    expect(resetCv.unownedCrimebrandIds).toEqual(['belltower']);
    expect(resetCv.unownedConvictIds).toEqual([]);
  });

  it('persists cleanly to storage and falls back safely on null, corrupt JSON, or throwing storage', () => {
    const mem = createMemoryStorage();
    const state = {
      unownedCrimebrandIds: ['belltower', 'advent', 'belltower'],
      unownedConvictIds: ['requiem'],
    };

    expect(saveOwnershipState(state, mem)).toBe(true);
    expect(mem.map.has(OWNERSHIP_STORAGE_KEY)).toBe(true);
    expect(loadOwnershipState(mem)).toEqual({
      unownedCrimebrandIds: ['advent', 'belltower'],
      unownedConvictIds: ['requiem'],
    });

    // Null storage returns empty / false without throwing
    expect(loadOwnershipState(null)).toEqual(createEmptyOwnershipState());
    expect(saveOwnershipState(state, null)).toBe(false);

    // Corrupt JSON falls back cleanly
    mem.map.set(OWNERSHIP_STORAGE_KEY, '{not-valid-json');
    expect(loadOwnershipState(mem)).toEqual(createEmptyOwnershipState());

    // Valid JSON with corrupt shape falls back cleanly
    mem.map.set(OWNERSHIP_STORAGE_KEY, JSON.stringify({ unownedCrimebrandIds: 'bad', unownedConvictIds: 99 }));
    expect(loadOwnershipState(mem)).toEqual(createEmptyOwnershipState());

    // Private-mode / quota-exceeded throwing storage never throws
    const throwingStorage: OwnershipStorageLike = {
      getItem() {
        throw new Error('SecurityError');
      },
      setItem() {
        throw new Error('QuotaExceededError');
      },
    };
    expect(loadOwnershipState(throwingStorage)).toEqual(createEmptyOwnershipState());
    expect(saveOwnershipState(state, throwingStorage)).toBe(false);
  });
});
