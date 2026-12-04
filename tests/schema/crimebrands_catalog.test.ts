// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { describe, expect, it } from 'vitest';
import { getBundledRawFiles, loadBundledDataset } from '../../src/data/loader.ts';
import {
  DEFAULT_MAX_YAML_BYTES,
  parseAndValidateYaml,
} from '../../src/safety/safety_guard.ts';
import { CrimebrandsFileSchema } from '../../src/schema/index.ts';

describe('Bundled Global Crimebrands Master Catalog (data/master/crimebrands.yaml)', () => {
  it('passes safety_guard byte limit, Zod schema, duplicate ID, rarity, and slot validity checks', () => {
    const rawFiles = getBundledRawFiles();
    const rawCbYaml = rawFiles['/data/master/crimebrands.yaml'];
    expect(rawCbYaml).toBeDefined();

    // YAML バイトサイズが安全弁上限（512 KiB）に十分な余裕を持って収まること
    const byteLen = new TextEncoder().encode(rawCbYaml!).byteLength;
    expect(byteLen).toBeGreaterThan(10_000);
    expect(byteLen).toBeLessThan(DEFAULT_MAX_YAML_BYTES);

    const parsed = parseAndValidateYaml(rawCbYaml!, CrimebrandsFileSchema, {
      source: 'data/master/crimebrands.yaml',
      locale: 'ja',
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) {
      throw new Error(`Crimebrands YAML failed validation: ${JSON.stringify(parsed.issues)}`);
    }

    const list = parsed.data.crimebrands;
    // グローバル版実装済み全刻印（104件）が収録されていること
    expect(list.length).toBeGreaterThanOrEqual(80);
    expect(list.length).toBe(104);

    const seenIds = new Set<string>();
    const rarityCounts: Record<string, number> = { S: 0, A: 0, B: 0 };

    for (const cb of list) {
      // ID 重複なし
      expect(seenIds.has(cb.id)).toBe(false);
      seenIds.add(cb.id);

      // レアリティ S / A / B 設定済み
      expect(['S', 'A', 'B']).toContain(cb.rarity);
      rarityCounts[cb.rarity] = (rarityCounts[cb.rarity] ?? 0) + 1;

      // スロット妥当性（1..3 の範囲・重複なし・set_size 整合）
      expect(cb.slots.length).toBeGreaterThanOrEqual(1);
      expect(cb.slots.length).toBeLessThanOrEqual(3);
      const uniqueSlots = new Set(cb.slots);
      expect(uniqueSlots.size).toBe(cb.slots.length);
      for (const s of cb.slots) {
        expect([1, 2, 3]).toContain(s);
      }
      expect(cb.set_size).toBe(cb.slots.length);

      // 効果要約（description）が非空であること
      expect(cb.description).toBeDefined();
    }

    expect(rarityCounts).toEqual({ S: 80, A: 20, B: 4 });

    // 未実装セクションの刻印および編集途中プレースホルダが混入していないこと
    const allJaNames = list.map((cb) => (typeof cb.name === 'string' ? cb.name : cb.name.ja ?? ''));
    for (const unimplemented of [
      '唯你耀眼',
      '輝くのはあなただけ?',
      '啓明星航',
      '遠途',
      '刃影之蝕',
      '降神',
      '砕鋒逐刃',
      '戦場長路',
      '流砂同律',
      '万縷成鋒',
    ]) {
      expect(allJaNames).not.toContain(unimplemented);
    }

    // 5層全体クロスリファレンス検証もエラーゼロで通過すること
    const bundled = loadBundledDataset();
    expect(bundled.ok).toBe(true);
  });

  it('preserves 100% compatibility for the 4 legacy sample crimebrands and locks key 1-3 / 2-3 / single-slot layouts', () => {
    const bundled = loadBundledDataset();
    expect(bundled.ok).toBe(true);
    if (!bundled.ok) return;

    const cbs = bundled.data.crimebrands;

    // 既存 4 種サンプル刻印の ID・数値・スロット互換維持
    expect(cbs.advent?.slots).toEqual([1, 2, 3]);
    expect(cbs.advent?.modifiers[0]?.value).toBe(0.24);
    expect(cbs.mob_syndicate?.slots).toEqual([1, 2, 3]);
    expect(cbs.mob_syndicate?.modifiers[0]?.formula).toContain('syndicate');
    expect(cbs.belltower?.slots).toEqual([1, 2, 3]);
    expect(cbs.belltower?.triggers).toContain('on_enter');
    expect(cbs.belltower?.modifiers[0]?.value).toBe(0.4);
    expect(cbs.belltower?.modifiers[0]?.duration_f).toBe(450);
    expect(cbs.embrace_of_the_dead?.slots).toEqual([1, 2, 3]);
    expect(cbs.embrace_of_the_dead?.modifiers[0]?.value).toBe(0.4);

    // 代表的な 1-3 / 2-3 / 単枠 / 1-2 スロット構成の厳密ロック
    const expectedSlots: ReadonlyArray<[string, number[], 'S' | 'A' | 'B']> = [
      ['nightmare_revelation', [1, 3], 'S'],
      ['depths_of_oblivion', [1, 3], 'S'],
      ['revival_at_brink', [1, 3], 'S'],
      ['flame_of_reborn_summon', [1, 3], 'S'],
      ['in_the_name_of_the_lord', [1, 3], 'A'],
      ['end_of_crossroads', [1, 3], 'A'],
      ['paradise_regained', [2, 3], 'S'],
      ['pandora_cage', [2, 3], 'S'],
      ['inversion_slash', [2, 3], 'S'],
      ['fungal_bed', [2, 3], 'S'],
      ['judgment', [2, 3], 'S'],
      ['shattered_battlefront', [2, 3], 'A'],
      ['heavens_blessing', [2, 3], 'B'],
      ['dark_beacon', [2], 'S'],
      ['end_of_the_road', [3], 'S'],
      ['deep_pollution', [3], 'S'],
      ['corridor_echo', [3], 'S'],
      ['hope', [2], 'A'],
      ['tuning_zero', [1], 'A'],
      ['path_to_death', [1], 'S'],
      ['afterglow', [1, 2], 'S'],
      ['early_demise', [1, 2], 'S'],
      ['justice', [1, 2], 'B'],
    ];

    for (const [id, slots, rarity] of expectedSlots) {
      const cb = cbs[id];
      expect(cb, `crimebrand '${id}' should exist`).toBeDefined();
      expect(cb?.slots, `crimebrand '${id}' slots`).toEqual(slots);
      expect(cb?.rarity, `crimebrand '${id}' rarity`).toBe(rarity);
    }

    // 部位最大強化ステータス（slot_stats）が代表刻印に正しく保持されていること
    expect(cbs.embrace_of_the_dead?.slot_stats?.['1']).toMatchObject({ stat: 'atk_pct', value: 0.06 });
    expect(cbs.embrace_of_the_dead?.slot_stats?.['2']).toMatchObject({ stat: 'hp_pct', value: 0.1 });
    expect(cbs.end_of_the_road?.slot_stats?.['3']).toMatchObject({ stat: 'dmg_up', value: 0.1 });
    expect(cbs.dark_beacon?.slot_stats?.['2']).toMatchObject({ stat: 'hp_pct', value: 0.1 });
  });

  it('assigns max_copies: 1 strictly to 1-set-limited crimebrands and leaves farmable/BOX crimebrands unlimited', () => {
    const bundled = loadBundledDataset();
    expect(bundled.ok).toBe(true);
    if (!bundled.ok) return;

    const cbs = bundled.data.crimebrands;
    const allList = Object.values(cbs);
    const limited = allList.filter((cb) => cb.max_copies === 1);
    const unlimited = allList.filter((cb) => cb.max_copies === undefined);

    // 一次情報（監察交換16 + 灰の交換/古銭交換32 + 霧境残音20 = 68件）と常設/BOX（36件）の内訳一致
    expect(limited).toHaveLength(68);
    expect(unlimited).toHaveLength(36);

    // 代表的 1 セット限定刻印に max_copies: 1 が設定されていること
    const expectedOneCopyIds = [
      'belltower',
      'deep_pollution',
      'early_demise',
      'afterglow',
      'asura',
      'city_of_madness',
      'believer',
      'ground_zero',
      'advent',
      'mob_syndicate',
      'end_of_the_road',
      'dark_beacon',
    ];
    for (const id of expectedOneCopyIds) {
      expect(cbs[id]?.max_copies, `crimebrand '${id}' should have max_copies: 1`).toBe(1);
    }

    // 複数所持可能な常設ドロップ／BOX刻印は max_copies 未指定であること
    const expectedUnlimitedIds = [
      'corridor_echo',
      'tuning_zero',
      'hope',
      'embrace_of_the_dead',
      'nightmare_revelation',
      'soul_rift',
      'pandora_cage',
      'paradise_regained',
      'shattered_battlefront',
      'justice',
    ];
    for (const id of expectedUnlimitedIds) {
      expect(cbs[id]?.max_copies, `crimebrand '${id}' should not set max_copies`).toBeUndefined();
    }
  });
});
