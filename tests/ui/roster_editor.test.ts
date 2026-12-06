// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { describe, expect, it } from 'vitest';
import { loadDatasetFromRawFiles } from '../../src/data/loader.ts';
import { getRawFilesWithLegacyFixtures } from '../fixtures/legacy_dataset.ts';
import {
  buildBreakdownCausalTimeline,
  buildDamageLedger,
  buildTimeline,
  evaluateDamageBreakdown,
  getStateAt,
  lintTimeline,
  resolveUnitReforge,
} from '../../src/engine/index.ts';
import { parseAndValidateYaml, validateDatasetIntegrity } from '../../src/safety/safety_guard.ts';
import {
  isAssistRosterUnit,
  resolveRosterUnitOwnerId,
  RosterFileSchema,
  type Crimebrand,
} from '../../src/schema/index.ts';
import { createChartEditorState } from '../../src/ui/chart_editor.ts';
import {
  addConvictToRoster,
  areRostersEqual,
  buildComplianceOptions,
  commitRosterAndChartEdit,
  commitRosterEdit,
  createRosterEditorState,
  equipCrimebrand,
  extractCrimebrandTags,
  filterConvicts,
  filterCrimebrands,
  formatCrimebrandSlotStats,
  getConflictingCrimebrandIds,
  getOtherAlliesEquippingCrimebrand,
  getReforgeExAnchorOptions,
  getReforgeStageUnlockBadges,
  getUnitCrimebrandSlots,
  resolveSelectedComplianceOptionValue,
  MAX_ROSTER_UNITS,
  redoRosterAndChartEdit,
  redoRosterEdit,
  removeConvictFromRoster,
  replaceConvictInRoster,
  replaceUnitCrimebrands,
  replaceUnitCrimebrandsWithTransfer,
  resetRosterAndChartEdits,
  resetRosterEdits,
  serializeRosterToYaml,
  setAllSkillLevels,
  setRosterChiefPotestas,
  setRosterReforgeExAnchor,
  setRosterUnitAssist,
  setRosterUnitReforgeStage,
  shouldShowLegacyReforgeAtkInput,
  toggleRosterReforgeJumpStage,
  toggleRosterReforgeStatNode,
  transferCrimebrand,
  undoRosterAndChartEdit,
  undoRosterEdit,
  unequipCrimebrand,
  updateRosterUnitParams,
} from '../../src/ui/roster_editor.ts';
import { loadClonedSampleDataset } from '../engine/fixtures.ts';

describe('Pure roster editor controller, crimebrand picker, and live engine sync (src/ui/roster_editor.ts)', () => {
  it('enforces immutable Draft Roster Undo/Redo/Reset history invariants', () => {
    const dataset = loadClonedSampleDataset();
    const base = dataset.rosters.sample_roster!;
    let state = createRosterEditorState(base);

    expect(state.isDirty).toBe(false);
    expect(state.past).toHaveLength(0);
    expect(state.future).toHaveLength(0);
    expect(areRostersEqual(state.draftRoster, base)).toBe(true);

    // No-op commit does not pollute history
    const sameState = commitRosterEdit(state, state.draftRoster);
    expect(sameState).toBe(state);

    // Edit 1: Falulu shackle 3 -> 0
    const edit1 = updateRosterUnitParams(state.draftRoster, 'falulu', { shackle: 0 });
    state = commitRosterEdit(state, edit1);
    expect(state.isDirty).toBe(true);
    expect(state.past).toHaveLength(1);
    expect(state.future).toHaveLength(0);
    expect(state.draftRoster.entries.find((e) => e.convict_id === 'falulu')?.shackle).toBe(0);
    // Base roster remains untouched
    expect(base.entries.find((e) => e.convict_id === 'falulu')?.shackle).toBe(3);

    // Edit 2: Requiem level 90 -> 80
    const edit2 = updateRosterUnitParams(state.draftRoster, 'requiem', { level: 80 });
    state = commitRosterEdit(state, edit2);
    expect(state.past).toHaveLength(2);
    expect(state.draftRoster.entries.find((e) => e.convict_id === 'requiem')?.level).toBe(80);

    // Undo -> Edit 1
    state = undoRosterEdit(state);
    expect(state.past).toHaveLength(1);
    expect(state.future).toHaveLength(1);
    expect(state.isDirty).toBe(true);
    expect(state.draftRoster.entries.find((e) => e.convict_id === 'requiem')?.level).toBe(90);
    expect(state.draftRoster.entries.find((e) => e.convict_id === 'falulu')?.shackle).toBe(0);

    // Undo -> Base (isDirty becomes false)
    state = undoRosterEdit(state);
    expect(state.past).toHaveLength(0);
    expect(state.future).toHaveLength(2);
    expect(state.isDirty).toBe(false);
    expect(areRostersEqual(state.draftRoster, base)).toBe(true);

    // Redo -> Edit 1 -> Edit 2
    state = redoRosterEdit(state);
    expect(state.isDirty).toBe(true);
    expect(state.draftRoster.entries.find((e) => e.convict_id === 'falulu')?.shackle).toBe(0);
    state = redoRosterEdit(state);
    expect(state.draftRoster.entries.find((e) => e.convict_id === 'requiem')?.level).toBe(80);

    // Reset restores base and clears history
    state = resetRosterEdits(state);
    expect(state.isDirty).toBe(false);
    expect(state.past).toHaveLength(0);
    expect(state.future).toHaveLength(0);
    expect(areRostersEqual(state.draftRoster, base)).toBe(true);
  });

  it('clamps unit parameters (level 1..90, shackle 0..5, ecb 0..3, skills 1..10) and applies skill presets', () => {
    const dataset = loadClonedSampleDataset();
    const base = dataset.rosters.sample_roster!;

    const lowClamped = updateRosterUnitParams(base, 'requiem', {
      level: -10,
      shackle: -3,
      ecb_level: -2,
      compliance: -5,
      skill_levels: { normal: 0, ult: -4, passive1: 0, passive2: 1 },
    });
    const reqLow = lowClamped.entries.find((e) => e.convict_id === 'requiem')!;
    expect(reqLow.level).toBe(1);
    expect(reqLow.shackle).toBe(0);
    expect(reqLow.ecb_level).toBe(0);
    expect(reqLow.compliance).toBe(0);
    expect(reqLow.skills).toEqual([1, 1, 1, 1]);

    const highClamped = updateRosterUnitParams(base, 'requiem', {
      level: 120,
      shackle: 9,
      ecb_level: 7,
      compliance: 200,
      skill_levels: { normal: 15, ult: 11, passive1: 99, passive2: 10 },
    });
    const reqHigh = highClamped.entries.find((e) => e.convict_id === 'requiem')!;
    expect(reqHigh.level).toBe(90);
    expect(reqHigh.shackle).toBe(5);
    expect(reqHigh.ecb_level).toBe(3);
    expect(reqHigh.compliance).toBe(100);
    expect(reqHigh.skills).toEqual([10, 10, 10, 10]);

    // Preset 7/7/7/7 and 9/9/9/9
    const preset7 = setAllSkillLevels(base, 'falulu', 7);
    expect(preset7.entries.find((e) => e.convict_id === 'falulu')?.skills).toEqual([7, 7, 7, 7]);
    const preset9 = setAllSkillLevels(preset7, 'falulu', 9);
    expect(preset9.entries.find((e) => e.convict_id === 'falulu')?.skills).toEqual([9, 9, 9, 9]);
  });

  it('manages Crimebrand I/II/III slot conflicts, prevents duplicates, and filters by bilingual query/slot/tag', () => {
    const dataset = loadClonedSampleDataset();
    const base = dataset.rosters.sample_roster!;

    // Add 1-slot [1] and 2-slot [2, 3] crimebrands to test co-equipping & partial slot replacement
    const slot1Cb: Crimebrand = {
      id: 'tuning_zero',
      name: { ja: '調律・ゼロ', en: 'Tuning: Zero' },
      description: { ja: '開幕エネルギー回復', en: 'Initial energy gain' },
      rarity: 'A',
      set_size: 1,
      slots: [1],
      triggers: ['battle_init'],
      modifiers: [],
      listeners: [],
    };
    const slot23Cb: Crimebrand = {
      id: 'hope_pair',
      name: { ja: '希望の対', en: 'Pair of Hope' },
      rarity: 'A',
      set_size: 2,
      slots: [2, 3],
      triggers: ['always'],
      modifiers: [
        {
          id: 'cb_hope_dmg',
          label: { ja: '与ダメ+12%', en: 'DMG Up +12%' },
          scope: 'self',
          bucket: 'dmg_up',
          value: 0.12,
        },
      ],
      listeners: [],
    };
    const master: Record<string, Crimebrand> = {
      ...dataset.crimebrands,
      tuning_zero: slot1Cb,
      hope_pair: slot23Cb,
    };

    // Equip [1] + [2, 3] together without conflict
    const r1 = equipCrimebrand(base, 'requiem', 'tuning_zero', master);
    expect(r1.changed).toBe(true);
    expect(r1.reason).toBe('equipped');
    expect(r1.replacedIds).toEqual([]);

    const r2 = equipCrimebrand(r1.roster, 'requiem', 'hope_pair', master);
    expect(r2.changed).toBe(true);
    expect(r2.reason).toBe('equipped');
    expect(r2.replacedIds).toEqual([]);

    const reqEntry = r2.roster.entries.find((e) => e.convict_id === 'requiem')!;
    expect(reqEntry.crimebrands).toEqual(['tuning_zero', 'hope_pair']);
    expect(getUnitCrimebrandSlots(reqEntry, master)).toEqual({
      slot1: 'tuning_zero',
      slot2: 'hope_pair',
      slot3: 'hope_pair',
    });

    // Duplicate equip is safely ignored
    const dupRes = equipCrimebrand(r2.roster, 'requiem', 'tuning_zero', master);
    expect(dupRes.changed).toBe(false);
    expect(dupRes.reason).toBe('duplicate');

    // Equipping 3-slot [1, 2, 3] 'embrace_of_the_dead' conflicts with both and swaps both out
    expect(getConflictingCrimebrandIds(reqEntry, 'embrace_of_the_dead', master)).toEqual([
      'tuning_zero',
      'hope_pair',
    ]);
    const r3 = equipCrimebrand(r2.roster, 'requiem', 'embrace_of_the_dead', master);
    expect(r3.changed).toBe(true);
    expect(r3.reason).toBe('replaced');
    expect(r3.replacedIds).toEqual(['tuning_zero', 'hope_pair']);
    expect(r3.roster.entries.find((e) => e.convict_id === 'requiem')?.crimebrands).toEqual([
      'embrace_of_the_dead',
    ]);

    // Unequip clears all slots
    const r4 = unequipCrimebrand(r3.roster, 'requiem', 'embrace_of_the_dead');
    const reqCleared = r4.entries.find((e) => e.convict_id === 'requiem')!;
    expect(reqCleared.crimebrands).toEqual([]);
    expect(getUnitCrimebrandSlots(reqCleared, master)).toEqual({
      slot1: null,
      slot2: null,
      slot3: null,
    });

    // Bilingual search & slot/tag/rarity filters
    const allCbs = Object.values(master);
    expect(filterCrimebrands(allCbs, { query: '抱擁' }).map((c) => c.id)).toEqual([
      'embrace_of_the_dead',
    ]);
    expect(filterCrimebrands(allCbs, { query: 'embrace' }).map((c) => c.id)).toEqual([
      'embrace_of_the_dead',
    ]);
    const syndicateHits = filterCrimebrands(allCbs, { query: 'syndicate' }).map((c) => c.id);
    expect(syndicateHits).toContain('mob_syndicate');
    expect(filterCrimebrands(allCbs, { slotFilter: 1 }).map((c) => c.id)).toContain('tuning_zero');
    expect(filterCrimebrands(allCbs, { slotFilter: 1 }).map((c) => c.id)).not.toContain('hope_pair');
    expect(filterCrimebrands(allCbs, { slotFilter: 2 }).map((c) => c.id)).toContain('hope_pair');
    expect(filterCrimebrands(allCbs, { slotFilter: 2 }).map((c) => c.id)).not.toContain(
      'tuning_zero'
    );
    expect(extractCrimebrandTags(master.embrace_of_the_dead!)).toContain('core');
    expect(filterCrimebrands(allCbs, { tagFilter: 'core' }).map((c) => c.id)).toContain(
      'embrace_of_the_dead'
    );
    expect(filterCrimebrands(allCbs, { tagFilter: 'energy' }).map((c) => c.id)).toContain(
      'tuning_zero'
    );
  });

  it('filters full bundled crimebrand catalog by rarity (ALL / S / A / B), sorts S -> A -> B, and formats slot stats', () => {
    const dataset = loadClonedSampleDataset();
    const allCbs = Object.values(dataset.crimebrands);
    expect(allCbs.length).toBe(104);

    // ALL: レアリティ降順 (S -> A -> B) に整列されること
    const allFiltered = filterCrimebrands(allCbs, { rarityFilter: 'all' });
    expect(allFiltered).toHaveLength(104);
    const rarityRank = (r: 'S' | 'A' | 'B') => (r === 'S' ? 0 : r === 'A' ? 1 : 2);
    for (let i = 1; i < allFiltered.length; i += 1) {
      expect(rarityRank(allFiltered[i]!.rarity)).toBeGreaterThanOrEqual(
        rarityRank(allFiltered[i - 1]!.rarity)
      );
    }

    // 単一レアリティ絞り込み
    const sOnly = filterCrimebrands(allCbs, { rarityFilter: 'S' });
    const aOnly = filterCrimebrands(allCbs, { rarityFilter: 'A' });
    const bOnly = filterCrimebrands(allCbs, { rarityFilter: 'B' });
    expect(sOnly).toHaveLength(80);
    expect(aOnly).toHaveLength(20);
    expect(bOnly).toHaveLength(4);
    expect(sOnly.every((c) => c.rarity === 'S')).toBe(true);
    expect(aOnly.every((c) => c.rarity === 'A')).toBe(true);
    expect(bOnly.every((c) => c.rarity === 'B')).toBe(true);

    // 複合絞り込み: rarityFilter + slotFilter + tagFilter + query
    const aEnergySlot1 = filterCrimebrands(allCbs, {
      rarityFilter: 'A',
      slotFilter: 1,
      tagFilter: 'energy',
    });
    expect(aEnergySlot1.map((c) => c.id)).toContain('tuning_zero');
    expect(aEnergySlot1.every((c) => c.rarity === 'A' && c.slots.includes(1))).toBe(true);

    const bQuery = filterCrimebrands(allCbs, { rarityFilter: 'B', query: '正義' });
    expect(bQuery.map((c) => c.id)).toEqual(['justice']);

    // 部位ステータス日英フォーマット
    const embraceStatsJa = formatCrimebrandSlotStats(dataset.crimebrands.embrace_of_the_dead, 'ja');
    const embraceStatsEn = formatCrimebrandSlotStats(dataset.crimebrands.embrace_of_the_dead, 'en');
    expect(embraceStatsJa).toContain('I: ATK +6%');
    expect(embraceStatsJa).toContain('II: HP +10%');
    expect(embraceStatsEn).toContain('I: ATK +6%');
    expect(formatCrimebrandSlotStats(dataset.crimebrands.end_of_the_road, 'ja')).toBe('III: 与ダメ +10%');
    expect(formatCrimebrandSlotStats(dataset.crimebrands.end_of_the_road, 'en')).toBe('III: DMG +10%');

    // 未所持除外（hideUnowned: true）と rarityFilter / slotFilter / query の複合絞り込み
    const unownedIds = new Set(['belltower', 'embrace_of_the_dead', 'tuning_zero', 'justice']);
    // 既定（hideUnowned 未指定 / false）では未所持も表示される
    expect(filterCrimebrands(allCbs, { unownedIds }).length).toBe(104);
    expect(filterCrimebrands(allCbs, { hideUnowned: false, unownedIds }).length).toBe(104);

    // hideUnowned: true で未所持 4 件が確実に除外される
    const ownedOnly = filterCrimebrands(allCbs, { hideUnowned: true, unownedIds });
    expect(ownedOnly).toHaveLength(100);
    expect(ownedOnly.some((c) => unownedIds.has(c.id))).toBe(false);

    // 複合条件: rarityFilter + slotFilter + hideUnowned
    const ownedASlot1 = filterCrimebrands(allCbs, {
      rarityFilter: 'A',
      slotFilter: 1,
      hideUnowned: true,
      unownedIds,
    });
    expect(ownedASlot1.map((c) => c.id)).not.toContain('tuning_zero');
    expect(ownedASlot1.every((c) => c.rarity === 'A' && c.slots.includes(1))).toBe(true);

    // 複合条件: query + rarityFilter + hideUnowned
    expect(
      filterCrimebrands(allCbs, { rarityFilter: 'B', query: '正義', hideUnowned: true, unownedIds })
    ).toEqual([]);
    expect(
      filterCrimebrands(allCbs, { rarityFilter: 'S', query: 'embrace', hideUnowned: true, unownedIds })
    ).toEqual([]);
  });

  it('batch-replaces unit crimebrands with slot integrity guards and reverts in 1 Undo step', () => {
    const dataset = loadClonedSampleDataset();
    const slot1Cb: Crimebrand = {
      id: 'tuning_zero',
      name: { ja: '調律・ゼロ', en: 'Tuning: Zero' },
      rarity: 'A',
      set_size: 1,
      slots: [1],
      triggers: ['battle_init'],
      modifiers: [],
      listeners: [],
    };
    const slot23Cb: Crimebrand = {
      id: 'hope_pair',
      name: { ja: '希望の対', en: 'Pair of Hope' },
      rarity: 'A',
      set_size: 2,
      slots: [2, 3],
      triggers: ['always'],
      modifiers: [],
      listeners: [],
    };
    const master: Record<string, Crimebrand> = {
      ...dataset.crimebrands,
      tuning_zero: slot1Cb,
      hope_pair: slot23Cb,
    };

    const base = equipCrimebrand(
      equipCrimebrand(dataset.rosters.sample_roster!, 'requiem', 'tuning_zero', master).roster,
      'requiem',
      'hope_pair',
      master
    ).roster;
    let state = createRosterEditorState(base);

    // 1-click try-on replaces 2 crimebrands ['tuning_zero', 'hope_pair'] with ['embrace_of_the_dead'] in 1 Undo step
    const tryOn = replaceUnitCrimebrands(state.draftRoster, 'requiem', ['embrace_of_the_dead'], master);
    expect(tryOn.changed).toBe(true);
    expect(tryOn.reason).toBe('replaced');
    state = commitRosterEdit(state, tryOn.roster);
    expect(state.past).toHaveLength(1);
    expect(state.draftRoster.entries.find((e) => e.convict_id === 'requiem')?.crimebrands).toEqual([
      'embrace_of_the_dead',
    ]);

    // Single Undo restores exact previous multi-slot loadout
    state = undoRosterEdit(state);
    expect(state.past).toHaveLength(0);
    expect(state.isDirty).toBe(false);
    expect(state.draftRoster.entries.find((e) => e.convict_id === 'requiem')?.crimebrands).toEqual([
      'tuning_zero',
      'hope_pair',
    ]);

    // Guards: slot conflict, duplicate, unknown crimebrand, unknown unit, unchanged
    const conflict = replaceUnitCrimebrands(
      state.draftRoster,
      'requiem',
      ['tuning_zero', 'embrace_of_the_dead'],
      master
    );
    expect(conflict.changed).toBe(false);
    expect(conflict.reason).toBe('slot_conflict');

    const dup = replaceUnitCrimebrands(
      state.draftRoster,
      'requiem',
      ['tuning_zero', 'tuning_zero'],
      master
    );
    expect(dup.changed).toBe(false);
    expect(dup.reason).toBe('duplicate');

    const unknownCb = replaceUnitCrimebrands(state.draftRoster, 'requiem', ['no_such_cb'], master);
    expect(unknownCb.changed).toBe(false);
    expect(unknownCb.reason).toBe('unknown_crimebrand');

    const unknownUnit = replaceUnitCrimebrands(state.draftRoster, 'no_such_unit', ['advent'], master);
    expect(unknownUnit.changed).toBe(false);
    expect(unknownUnit.reason).toBe('unknown_unit');

    const unchanged = replaceUnitCrimebrands(
      state.draftRoster,
      'requiem',
      ['tuning_zero', 'hope_pair'],
      master
    );
    expect(unchanged.changed).toBe(false);
    expect(unchanged.reason).toBe('unchanged');

    // Empty array clears all slots safely
    const cleared = replaceUnitCrimebrands(state.draftRoster, 'requiem', [], master);
    expect(cleared.changed).toBe(true);
    expect(cleared.reason).toBe('replaced');
    expect(cleared.roster.entries.find((e) => e.convict_id === 'requiem')?.crimebrands).toEqual([]);
  });

  it('detects other allies equipping a crimebrand and transfers 1-set crimebrands with slot swap in 1 Undo step', () => {
    const dataset = loadClonedSampleDataset();
    const master = dataset.crimebrands;

    // 初期状態: requiem = [tuning_zero, paradise_regained], falulu = [belltower] (max_copies: 1)
    let base = equipCrimebrand(dataset.rosters.sample_roster!, 'requiem', 'tuning_zero', master).roster;
    base = equipCrimebrand(base, 'requiem', 'paradise_regained', master).roster;
    base = equipCrimebrand(base, 'falulu', 'belltower', master).roster;

    // getOtherAlliesEquippingCrimebrand は自分以外の装着中味方 ID を返す
    expect(getOtherAlliesEquippingCrimebrand(base, 'requiem', 'belltower')).toEqual(['falulu']);
    expect(getOtherAlliesEquippingCrimebrand(base, 'falulu', 'belltower')).toEqual([]);
    expect(getOtherAlliesEquippingCrimebrand(base, 'falulu', 'tuning_zero')).toEqual(['requiem']);

    let state = createRosterEditorState(base);

    // transferCrimebrand: falulu から belltower を外しつつ requiem の [tuning_zero, paradise_regained] を入替装着
    const transferred = transferCrimebrand(state.draftRoster, 'requiem', 'belltower', master);
    expect(transferred.changed).toBe(true);
    expect(transferred.reason).toBe('transferred');
    expect(transferred.removedFromUnitIds).toEqual(['falulu']);
    expect(transferred.replacedIds).toEqual(['tuning_zero', 'paradise_regained']);

    // イミュータブル更新（元 state.draftRoster は未改変）
    expect(state.draftRoster.entries.find((e) => e.convict_id === 'falulu')?.crimebrands).toEqual([
      'belltower',
    ]);
    expect(transferred.roster.entries.find((e) => e.convict_id === 'falulu')?.crimebrands).toEqual(
      []
    );
    expect(transferred.roster.entries.find((e) => e.convict_id === 'requiem')?.crimebrands).toEqual(
      ['belltower']
    );

    // 1 回の commitRosterEdit -> 1 Undo で falulu と requiem の双方が完全に元通りになること
    state = commitRosterEdit(state, transferred.roster);
    expect(state.past).toHaveLength(1);
    expect(state.isDirty).toBe(true);
    state = undoRosterEdit(state);
    expect(state.past).toHaveLength(0);
    expect(state.isDirty).toBe(false);
    expect(state.draftRoster.entries.find((e) => e.convict_id === 'falulu')?.crimebrands).toEqual([
      'belltower',
    ]);
    expect(state.draftRoster.entries.find((e) => e.convict_id === 'requiem')?.crimebrands).toEqual([
      'tuning_zero',
      'paradise_regained',
    ]);

    // ガード検証（重複・不明キャラ・不明刻印）
    expect(transferCrimebrand(base, 'falulu', 'belltower', master).reason).toBe('duplicate');
    expect(transferCrimebrand(base, 'unknown_unit', 'belltower', master).reason).toBe('unknown_unit');
    expect(transferCrimebrand(base, 'requiem', 'unknown_cb', master).reason).toBe('unknown_crimebrand');
  });

  it('round-trips edited Roster YAML through parseAndValidateYaml and loadDatasetFromRawFiles with zero errors', () => {
    const rawFiles = getRawFilesWithLegacyFixtures();
    const dataset = loadClonedSampleDataset();
    let roster = dataset.rosters.sample_roster!;

    roster = setRosterChiefPotestas(roster, 'last_stand');
    roster = updateRosterUnitParams(roster, 'requiem', {
      level: 85,
      shackle: 3,
      ecb_level: 2,
      skill_levels: { normal: 7, ult: 10, passive1: 9, passive2: 8 },
    });
    roster = equipCrimebrand(roster, 'requiem', 'embrace_of_the_dead', dataset.crimebrands).roster;
    roster = updateRosterUnitParams(roster, 'falulu', {
      shackle: 1,
      ecb_level: 1,
    });
    roster = setAllSkillLevels(roster, 'falulu', 9);
    roster = equipCrimebrand(roster, 'falulu', 'advent', dataset.crimebrands).roster;

    const yamlText = serializeRosterToYaml(roster);
    const parsed = parseAndValidateYaml(yamlText, RosterFileSchema, {
      source: 'sample_roster_edited.yaml',
    });
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(areRostersEqual(parsed.data, roster)).toBe(true);
    }

    const reloaded = loadDatasetFromRawFiles({
      ...rawFiles,
      '/data/rosters/sample_roster.yaml': yamlText,
    });
    expect(reloaded.ok).toBe(true);
    if (reloaded.ok) {
      const rr = reloaded.data.rosters.sample_roster!;
      expect(rr.chief_potestas).toBe('last_stand');
      expect(areRostersEqual(rr, roster)).toBe(true);
    }

    // safety_guard rejects duplicate crimebrands and slot conflicts in JA and EN
    const conflictDataset = loadClonedSampleDataset();
    const reqEntry = conflictDataset.rosters.sample_roster!.entries.find(
      (e) => e.convict_id === 'requiem'
    )!;
    reqEntry.crimebrands = ['advent', 'embrace_of_the_dead'];
    const conflictIssuesEn = validateDatasetIntegrity(conflictDataset, {}, 'en');
    expect(conflictIssuesEn.some((i) => i.code === 'CRIMEBRAND_SLOT_CONFLICT')).toBe(true);
    const conflictIssuesJa = validateDatasetIntegrity(conflictDataset, {}, 'ja');
    expect(
      conflictIssuesJa.some(
        (i) => i.code === 'CRIMEBRAND_SLOT_CONFLICT' && i.message.includes('スロット')
      )
    ).toBe(true);

    reqEntry.crimebrands = ['advent', 'advent'];
    const dupIssues = validateDatasetIntegrity(conflictDataset, {}, 'ja');
    expect(dupIssues.some((i) => i.code === 'DUPLICATE_ID' && i.message.includes('重複装着'))).toBe(
      true
    );
  });

  it('propagates shackle, ECB level 0, crimebrand, and level-scaling edits live into breakdown, lint, and ledger', () => {
    // 1. Baseline 96F Requiem Ult 4 = 29.364192x (12.0 * 1.24 * 1.144 * 1.15 * 1.50)
    const baseDataset = loadClonedSampleDataset();
    const baseSim = buildTimeline(baseDataset, 'yakuzo_sample', 'ja', { skipResourceFizzle: true });
    const baseBd96 = evaluateDamageBreakdown(
      getStateAt(baseSim, 96),
      baseDataset.rules,
      baseDataset,
      'requiem',
      'req_ult4',
      'boss_yakuzo'
    );
    expect(baseBd96.totalEffectiveMultiplier).toBeCloseTo(29.364192, 5);

    // 2. Falulu 3枷 -> 1枷: 2枷「枷共鳴Ⅰ (ATK+5%)」が即座に inactive_condition へ変化し実効倍率が下がる（因果ミニ図で誤ニアミスにならない）
    const baseBd94Fal = evaluateDamageBreakdown(
      getStateAt(baseSim, 94, 0, { maxPriority: 20 }),
      baseDataset.rules,
      baseDataset,
      'falulu',
      'fal_ecb',
      'boss_yakuzo',
      { seq: 2 }
    );
    expect(baseBd94Fal.totalEffectiveMultiplier).toBeCloseTo(47.005056, 5);

    const shackleDataset = loadClonedSampleDataset();
    shackleDataset.rosters.sample_roster = updateRosterUnitParams(
      shackleDataset.rosters.sample_roster!,
      'falulu',
      { shackle: 1 }
    );
    const shackleSim = buildTimeline(shackleDataset, 'yakuzo_sample', 'ja', { skipResourceFizzle: true });
    const shackleBd94Fal = evaluateDamageBreakdown(
      getStateAt(shackleSim, 94, 0, { maxPriority: 20 }),
      shackleDataset.rules,
      shackleDataset,
      'falulu',
      'fal_ecb',
      'boss_yakuzo',
      { seq: 2 }
    );
    const atkPctFal = shackleBd94Fal.buckets.find((b) => b.bucketId === 'atk_pct');
    const s2AtkEntry = atkPctFal?.entries.find((e) => e.modifierId === 'fal_s2_atk');
    expect(s2AtkEntry?.status).toBe('inactive_condition');
    expect(s2AtkEntry?.reason).toContain('2');
    expect(atkPctFal?.effectiveValue).toBeCloseTo(1.0, 5);
    expect(shackleBd94Fal.totalEffectiveMultiplier).toBeLessThan(baseBd94Fal.totalEffectiveMultiplier);
    expect(shackleBd94Fal.totalEffectiveMultiplier).toBeCloseTo(47.005056 / 1.05, 5);

    const causal = buildBreakdownCausalTimeline(
      shackleSim,
      shackleDataset.rules,
      shackleDataset,
      shackleBd94Fal,
      { seq: 2 }
    );
    expect(
      causal.neverTriggeredEntries.some((e) => e.entryLabel.includes('枷共鳴Ⅰ'))
    ).toBe(true);

    // 3. Requiem 5枷 -> 1枷: 2枷常駐パッシブが inactive_condition になり elemental_vuln が 1.24 -> 1.00 へ下がる
    const reqS1Dataset = loadClonedSampleDataset();
    reqS1Dataset.rosters.sample_roster = updateRosterUnitParams(
      reqS1Dataset.rosters.sample_roster!,
      'requiem',
      { shackle: 1 }
    );
    const reqS1Sim = buildTimeline(reqS1Dataset, 'yakuzo_sample', 'ja', { skipResourceFizzle: true });
    const reqS1Bd96 = evaluateDamageBreakdown(
      getStateAt(reqS1Sim, 96),
      reqS1Dataset.rules,
      reqS1Dataset,
      'requiem',
      'req_ult4',
      'boss_yakuzo'
    );
    const elemVuln = reqS1Bd96.buckets.find((b) => b.bucketId === 'elemental_vuln');
    expect(elemVuln?.effectiveValue).toBeCloseTo(1.0, 5);
    expect(
      elemVuln?.entries.find((e) => e.modifierId === 'req_s2_elem_vuln')?.status
    ).toBe('inactive_condition');

    // 4. ecb_level: 0 -> 専属アクション発火がリント警告 (ECB_NOT_UNLOCKED)＆スキップされ、専属パッシブも inactive_condition 扱い
    const ecb0Dataset = loadClonedSampleDataset();
    ecb0Dataset.convicts.requiem!.passives.push({
      id: 'req_ecb_passive_test',
      label: { ja: '専属パッシブ検証', en: 'ECB Passive Test' },
      source_type: 'ecb',
      scope: 'self',
      bucket: 'atk_pct',
      value: 0.2,
    });
    ecb0Dataset.rosters.sample_roster = updateRosterUnitParams(
      ecb0Dataset.rosters.sample_roster!,
      'falulu',
      { ecb_level: 0 }
    );
    ecb0Dataset.rosters.sample_roster = updateRosterUnitParams(
      ecb0Dataset.rosters.sample_roster!,
      'requiem',
      { ecb_level: 0 }
    );
    const ecb0Sim = buildTimeline(ecb0Dataset, 'yakuzo_sample', 'ja', { skipResourceFizzle: true });
    expect(ecb0Sim.skippedSteps.some((s) => s.commandId === 'cmd_2' && s.actionId === 'fal_ecb')).toBe(
      true
    );
    const ecb0DiagsJa = lintTimeline(ecb0Sim, 'ja');
    expect(ecb0DiagsJa.some((d) => d.code === 'ECB_NOT_UNLOCKED' && d.commandId === 'cmd_2')).toBe(
      true
    );
    const ecb0DiagsEn = lintTimeline(ecb0Sim, 'en');
    expect(
      ecb0DiagsEn.some(
        (d) =>
          d.code === 'ECB_NOT_UNLOCKED' &&
          d.commandId === 'cmd_2' &&
          d.message.includes('Exclusive Crimebrand')
      )
    ).toBe(true);
    const ecb0BdEn = evaluateDamageBreakdown(
      getStateAt(ecb0Sim, 96, 0, { locale: 'en' }),
      ecb0Dataset.rules,
      ecb0Dataset,
      'requiem',
      'req_ult4',
      'boss_yakuzo',
      { locale: 'en' }
    );
    const atkBucket = ecb0BdEn.buckets.find((b) => b.bucketId === 'atk_pct');
    const ecbPassive = atkBucket?.entries.find((e) => e.modifierId === 'req_ecb_passive_test');
    expect(ecbPassive?.status).toBe('inactive_condition');
    expect(ecbPassive?.reason).toContain('locked');

    // 5. 刻印着脱で乗区倍率＆DamageLedgerが即時変化すること
    const cbDataset = loadClonedSampleDataset();
    cbDataset.rosters.sample_roster = equipCrimebrand(
      cbDataset.rosters.sample_roster!,
      'requiem',
      'embrace_of_the_dead',
      cbDataset.crimebrands
    ).roster;
    const cbSim = buildTimeline(cbDataset, 'yakuzo_sample', 'ja', { skipResourceFizzle: true });
    const cbLedger = buildDamageLedger(cbSim, cbDataset.rules, cbDataset);
    const hit96WithCb = cbLedger.hits.find(
      (h) => h.casterId === 'requiem' && h.absF === 96 && h.targetEnemyId === 'boss_yakuzo'
    );
    // 亡者の抱擁 (+40% dmg_up on broken target) => 29.364192 * 1.4 = 41.1098688
    expect(hit96WithCb?.effectiveMultiplier).toBeCloseTo(29.364192 * 1.4, 4);

    // 6. スキルLv・キャラLv・専属Lvのオプショナルスケール配列＆exprコンテキスト連動
    const scaleDataset = loadClonedSampleDataset();
    const ult4 = scaleDataset.convicts.requiem!.actions.find((a) => a.id === 'req_ult4')!;
    const dmgAtom = ult4.events[0]!.effects[0]!;
    if (dmgAtom.type === 'dmg') {
      dmgAtom.level_multipliers = [6, 7, 8, 9, 10, 11, 12, 13, 14, 15];
    }
    scaleDataset.convicts.requiem!.passives.push({
      id: 'req_lv_formula_test',
      label: 'Lv/Skill Expr Test',
      scope: 'self',
      bucket: 'dmg_up',
      formula: '0.01 * caster.skill_levels.ult + (caster.level >= 80 ? 0.10 : 0)',
    });
    // Use ternary-free safe formula supported by expr.ts
    scaleDataset.convicts.requiem!.passives[scaleDataset.convicts.requiem!.passives.length - 1]!.formula =
      '0.01 * caster.skill_levels.ult + 0.001 * caster.level';

    scaleDataset.rosters.sample_roster = updateRosterUnitParams(
      scaleDataset.rosters.sample_roster!,
      'requiem',
      { level: 80, skill_levels: { ult: 7 } }
    );
    const scaleSim = buildTimeline(scaleDataset, 'yakuzo_sample', 'ja', { skipResourceFizzle: true });
    const scaleBd = evaluateDamageBreakdown(
      getStateAt(scaleSim, 96),
      scaleDataset.rules,
      scaleDataset,
      'requiem',
      'req_ult4',
      'boss_yakuzo'
    );
    // ult Lv 7 -> index 6 -> baseMultiplier = 12
    expect(scaleBd.baseMultiplier).toBe(12);
    // dmg_up formula = 0.01 * 7 + 0.001 * 80 = 0.15 => bucket effectiveValue = 1.15
    const scaleDmgUp = scaleBd.buckets.find((b) => b.bucketId === 'dmg_up');
    expect(scaleDmgUp?.effectiveValue).toBeCloseTo(1.15, 5);
  });

  it('handles Assist owner_id pool toggle, YAML round-trip, same-pool ally detection, and replaceUnitCrimebrandsWithTransfer in 1 Undo step', () => {
    const rawFiles = getRawFilesWithLegacyFixtures();
    const dataset = loadClonedSampleDataset();
    const master = dataset.crimebrands;

    // 1. resolveRosterUnitOwnerId / isAssistRosterUnit の単一ヘルパ挙動
    expect(resolveRosterUnitOwnerId({})).toBe('self');
    expect(resolveRosterUnitOwnerId({ owner_id: 'self' })).toBe('self');
    expect(resolveRosterUnitOwnerId({ owner_id: 'assist:falulu' })).toBe('assist:falulu');
    expect(isAssistRosterUnit({})).toBe(false);
    expect(isAssistRosterUnit({ owner_id: 'self' })).toBe(false);
    expect(isAssistRosterUnit({ owner_id: 'assist:falulu' })).toBe(true);

    // 2. setRosterUnitAssist と serializeRosterToYaml ラウンドトリップ（自前は owner_id 省略・助戦のみ出力）
    const baseRoster = dataset.rosters.sample_roster!;
    const assistRoster = setRosterUnitAssist(baseRoster, 'falulu', true);
    expect(baseRoster.entries.find((e) => e.convict_id === 'falulu')?.owner_id).toBeUndefined();
    expect(assistRoster.entries.find((e) => e.convict_id === 'falulu')?.owner_id).toBe(
      'assist:falulu'
    );

    const yamlWithAssist = serializeRosterToYaml(assistRoster);
    expect(yamlWithAssist).toContain('owner_id: assist:falulu');
    // 自前エントリ (requiem) 側には owner_id: self を出力しないこと
    expect(yamlWithAssist).not.toContain('owner_id: self');

    const parsedAssist = parseAndValidateYaml(yamlWithAssist, RosterFileSchema, {
      source: 'assist_roster.yaml',
    });
    expect(parsedAssist.ok).toBe(true);
    if (parsedAssist.ok) {
      expect(areRostersEqual(parsedAssist.data, assistRoster)).toBe(true);
    }

    const reloadedAssist = loadDatasetFromRawFiles({
      ...rawFiles,
      '/data/rosters/sample_roster.yaml': yamlWithAssist,
    });
    expect(reloadedAssist.ok).toBe(true);
    if (reloadedAssist.ok) {
      const fal = reloadedAssist.data.rosters.sample_roster!.entries.find(
        (e) => e.convict_id === 'falulu'
      );
      expect(fal?.owner_id).toBe('assist:falulu');
    }

    const backToSelf = setRosterUnitAssist(assistRoster, 'falulu', false);
    expect(backToSelf.entries.find((e) => e.convict_id === 'falulu')?.owner_id).toBeUndefined();
    expect(serializeRosterToYaml(backToSelf)).not.toContain('owner_id:');

    // 3. getOtherAlliesEquippingCrimebrand: 既定で同一 owner_id プールのみを返し、別プール助戦を除外する
    let poolRoster = equipCrimebrand(assistRoster, 'requiem', 'belltower', master).roster;
    poolRoster = equipCrimebrand(poolRoster, 'falulu', 'belltower', master).roster;
    // requiem (self) と falulu (assist:falulu) は別プールなので既定 sameOwnerOnly=true で互いに返らない
    expect(getOtherAlliesEquippingCrimebrand(poolRoster, 'requiem', 'belltower')).toEqual([]);
    expect(getOtherAlliesEquippingCrimebrand(poolRoster, 'falulu', 'belltower')).toEqual([]);
    // sameOwnerOnly: false なら全プール横断で返す
    expect(
      getOtherAlliesEquippingCrimebrand(poolRoster, 'requiem', 'belltower', {
        sameOwnerOnly: false,
      })
    ).toEqual(['falulu']);

    // 4. replaceUnitCrimebrandsWithTransfer:
    //    同プール他味方から 1 限定刻印を外しつつ一括装着し、1 Undo で双方を完全復元する
    let swapBase = equipCrimebrand(baseRoster, 'requiem', 'belltower', master).roster;
    swapBase = equipCrimebrand(swapBase, 'falulu', 'tuning_zero', master).roster;
    swapBase = equipCrimebrand(swapBase, 'falulu', 'paradise_regained', master).roster;
    let state = createRosterEditorState(swapBase);

    const swapRes = replaceUnitCrimebrandsWithTransfer(
      state.draftRoster,
      'falulu',
      ['belltower'],
      master
    );
    expect(swapRes.changed).toBe(true);
    expect(swapRes.reason).toBe('transferred');
    expect(swapRes.removedFromAllies).toEqual([{ unitId: 'requiem', crimebrandId: 'belltower' }]);
    expect(swapRes.roster.entries.find((e) => e.convict_id === 'requiem')?.crimebrands).toEqual([]);
    expect(swapRes.roster.entries.find((e) => e.convict_id === 'falulu')?.crimebrands).toEqual([
      'belltower',
    ]);

    // 1 Undo ステップで requiem / falulu の双方が完全に元通りになること
    state = commitRosterEdit(state, swapRes.roster);
    expect(state.past).toHaveLength(1);
    state = undoRosterEdit(state);
    expect(state.past).toHaveLength(0);
    expect(state.isDirty).toBe(false);
    expect(state.draftRoster.entries.find((e) => e.convict_id === 'requiem')?.crimebrands).toEqual([
      'belltower',
    ]);
    expect(state.draftRoster.entries.find((e) => e.convict_id === 'falulu')?.crimebrands).toEqual([
      'tuning_zero',
      'paradise_regained',
    ]);

    // 5. 助戦キャラに対する replaceUnitCrimebrandsWithTransfer は自前キャラの 1 限定刻印を外さないこと
    const assistSwapBase = setRosterUnitAssist(swapBase, 'falulu', true);
    const assistSwapRes = replaceUnitCrimebrandsWithTransfer(
      assistSwapBase,
      'falulu',
      ['belltower'],
      master
    );
    expect(assistSwapRes.changed).toBe(true);
    expect(assistSwapRes.reason).toBe('replaced');
    expect(assistSwapRes.removedFromAllies).toEqual([]);
    expect(
      assistSwapRes.roster.entries.find((e) => e.convict_id === 'requiem')?.crimebrands
    ).toEqual(['belltower']);
    expect(
      assistSwapRes.roster.entries.find((e) => e.convict_id === 'falulu')?.crimebrands
    ).toEqual(['belltower']);
  });

  it('filters convicts by query/rarity/profession/unowned, adds up to 6 with auto-placement, replaces keeping position & assist, removes safely, and reverts both roster+chart in 1 Undo', () => {
    const dataset = loadClonedSampleDataset();
    const stage = dataset.stages.black_abyss_yakuzo!;
    const allConvicts = Object.values(dataset.convicts);

    // 1. filterConvicts: 検索・特化・レアリティ・未所持除外・excludeUnitIds
    expect(filterConvicts(allConvicts, { query: '霽川' }, 'ja').map((c) => c.id)).toEqual([
      'jichuan',
    ]);
    expect(filterConvicts(allConvicts, { query: 'MBCC-S-192' }, 'en').map((c) => c.id)).toEqual([
      'yao',
    ]);
    expect(
      filterConvicts(allConvicts, { professionFilter: 'catalyst' }, 'en').map((c) => c.id)
    ).toEqual(['ll', 'celine', 'jelena', 'jichuan', 'margaret', 'ariel']);
    expect(
      filterConvicts(allConvicts, { rarityFilter: 'A' }, 'en').map((c) => c.id)
    ).toEqual(['ariel', 'countess_chelsea', 'hecate', 'ninety_nine']);
    expect(
      filterConvicts(allConvicts, { rarityFilter: 'B' }, 'en').map((c) => c.id)
    ).toEqual(['che', 'demolia', 'emp', 'hella', 'kk', 'labyrinth']);
    const unowned = new Set<string>(['yao', 'celine']);
    const ownedOnly = filterConvicts(
      allConvicts,
      { hideUnowned: true, unownedIds: unowned },
      'ja'
    );
    expect(ownedOnly.some((c) => c.id === 'yao' || c.id === 'celine')).toBe(false);
    expect(ownedOnly).toHaveLength(allConvicts.length - 2);
    const excluded = filterConvicts(
      allConvicts,
      { excludeUnitIds: new Set(['requiem', 'falulu']) },
      'ja'
    );
    expect(excluded).toHaveLength(allConvicts.length - 2);

    // 2. addConvictToRoster: 空きマス自動配置・重複防止・最大 6 名上限ガード・1 Undo 復帰
    let rosterState = createRosterEditorState(dataset.rosters.sample_roster!);
    let chartState = createChartEditorState(dataset.charts.yakuzo_sample!);
    expect(MAX_ROSTER_UNITS).toBe(6);

    // 重複追加は拒否されること
    const dupAdd = addConvictToRoster(
      rosterState.draftRoster,
      chartState.draftChart,
      'requiem',
      dataset.convicts,
      stage
    );
    expect(dupAdd.changed).toBe(false);
    expect(dupAdd.reason).toBe('duplicate');

    // jichuan を追加 → 初期配置が空きマスへ自動割当され、1 回の Undo で Roster と Chart 初期配置が双方戻る
    const addJichuan = addConvictToRoster(
      rosterState.draftRoster,
      chartState.draftChart,
      'jichuan',
      dataset.convicts,
      stage
    );
    expect(addJichuan.changed).toBe(true);
    expect(addJichuan.reason).toBe('added');
    expect(addJichuan.assignedPos).not.toBeNull();
    expect(addJichuan.roster.entries.find((e) => e.convict_id === 'jichuan')).toMatchObject({
      level: 90,
      shackle: 0,
      ecb_level: 1,
      skills: [7, 7, 7, 7],
    });
    expect(addJichuan.chart.initial_positions.jichuan).toEqual(addJichuan.assignedPos);
    // 既存味方 (3,2), (4,1) および局長 (0,2)・出怪口と重複しないこと
    expect(addJichuan.assignedPos).not.toEqual({ x: 3, y: 2 });
    expect(addJichuan.assignedPos).not.toEqual({ x: 4, y: 1 });
    expect(addJichuan.assignedPos).not.toEqual(stage.grid.chief_pos);

    let coupled = commitRosterAndChartEdit(
      rosterState,
      chartState,
      addJichuan.roster,
      addJichuan.chart
    );
    rosterState = coupled.rosterState;
    chartState = coupled.chartState;
    expect(rosterState.draftRoster.entries).toHaveLength(3);
    expect(chartState.draftChart.initial_positions.jichuan).toBeDefined();

    // 1 Undo で追加前の 2 名＆初期配置へ完全復帰、1 Redo で再適用
    coupled = undoRosterAndChartEdit(rosterState, chartState);
    rosterState = coupled.rosterState;
    chartState = coupled.chartState;
    expect(rosterState.draftRoster.entries).toHaveLength(2);
    expect(chartState.draftChart.initial_positions.jichuan).toBeUndefined();

    coupled = redoRosterAndChartEdit(rosterState, chartState);
    rosterState = coupled.rosterState;
    chartState = coupled.chartState;
    expect(rosterState.draftRoster.entries).toHaveLength(3);
    expect(chartState.draftChart.initial_positions.jichuan).toBeDefined();

    // 残り 3 名 (lichen, celine, yao) を追加して 6 名到達 → 7 人目追加は max_reached で拒否
    for (const cid of ['lichen', 'celine', 'yao'] as const) {
      const res = addConvictToRoster(
        rosterState.draftRoster,
        chartState.draftChart,
        cid,
        dataset.convicts,
        stage
      );
      expect(res.changed).toBe(true);
      coupled = commitRosterAndChartEdit(rosterState, chartState, res.roster, res.chart);
      rosterState = coupled.rosterState;
      chartState = coupled.chartState;
    }
    expect(rosterState.draftRoster.entries).toHaveLength(6);
    // 6 名全員の初期配置が重複なし
    const posSet = new Set(
      Object.values(chartState.draftChart.initial_positions).map((p) => `${p.x},${p.y}`)
    );
    expect(posSet.size).toBe(6);

    const extraMaster = {
      ...dataset.convicts,
      extra_unit: { ...dataset.convicts.yao, id: 'extra_unit' },
    };
    const overMax = addConvictToRoster(
      rosterState.draftRoster,
      chartState.draftChart,
      'extra_unit',
      extraMaster,
      stage
    );
    expect(overMax.changed).toBe(false);
    expect(overMax.reason).toBe('max_reached');

    // 3. replaceConvictInRoster: 座標＆助戦 owner_id 引き継ぎ＋旧キャラコマンド整合整理＋1 Undo 復帰
    const baseWithAssist = setRosterUnitAssist(dataset.rosters.sample_roster!, 'falulu', true);
    let repRosterState = createRosterEditorState(baseWithAssist);
    let repChartState = createChartEditorState(dataset.charts.yakuzo_sample!);

    const repRes = replaceConvictInRoster(
      repRosterState.draftRoster,
      repChartState.draftChart,
      'falulu',
      'lichen',
      dataset.convicts
    );
    expect(repRes.changed).toBe(true);
    expect(repRes.reason).toBe('replaced');
    expect(repRes.inheritedPos).toEqual({ x: 4, y: 1 });
    expect(repRes.inheritedAssist).toBe(true);
    expect(repRes.chart.initial_positions.falulu).toBeUndefined();
    expect(repRes.chart.initial_positions.lichen).toEqual({ x: 4, y: 1 });
    const replacedEntry = repRes.roster.entries.find((e) => e.convict_id === 'lichen');
    expect(isAssistRosterUnit(replacedEntry)).toBe(true);
    expect(resolveRosterUnitOwnerId(replacedEntry)).toBe('assist:lichen');
    // falulu のコマンド (cmd_1, cmd_2) と cmd_3.depends_on の孤立参照がクリーンアップされ safety_guard 通過
    expect(repRes.removedCommandIds).toEqual(['cmd_1', 'cmd_2']);
    expect(repRes.chart.commands.some((c) => c.actor === 'falulu')).toBe(false);
    expect(repRes.chart.commands.find((c) => c.id === 'cmd_3')?.depends_on).toEqual([]);

    const repDataset = {
      ...dataset,
      rosters: { ...dataset.rosters, sample_roster: repRes.roster },
      charts: { yakuzo_sample: repRes.chart },
    };
    expect(validateDatasetIntegrity(repDataset)).toEqual([]);
    expect(() => buildTimeline(repDataset, 'yakuzo_sample')).not.toThrow();

    const repCoupled = commitRosterAndChartEdit(
      repRosterState,
      repChartState,
      repRes.roster,
      repRes.chart
    );
    const undoneRep = undoRosterAndChartEdit(repCoupled.rosterState, repCoupled.chartState);
    expect(undoneRep.rosterState.draftRoster.entries.map((e) => e.convict_id)).toEqual([
      'requiem',
      'falulu',
    ]);
    expect(undoneRep.chartState.draftChart.initial_positions.falulu).toEqual({ x: 4, y: 1 });
    expect(undoneRep.chartState.draftChart.commands).toHaveLength(5);

    // 4. removeConvictFromRoster: 整合削除・最低 1 名保護・クラッシュ防止・Reset 整合
    const rmRes = removeConvictFromRoster(
      dataset.rosters.sample_roster!,
      dataset.charts.yakuzo_sample!,
      'falulu'
    );
    expect(rmRes.changed).toBe(true);
    expect(rmRes.reason).toBe('removed');
    expect(rmRes.roster.entries.map((e) => e.convict_id)).toEqual(['requiem']);
    expect(rmRes.chart.initial_positions.falulu).toBeUndefined();
    expect(rmRes.chart.commands.some((c) => c.actor === 'falulu')).toBe(false);

    const rmDataset = {
      ...dataset,
      rosters: { ...dataset.rosters, sample_roster: rmRes.roster },
      charts: { yakuzo_sample: rmRes.chart },
    };
    expect(validateDatasetIntegrity(rmDataset)).toEqual([]);
    expect(() => buildTimeline(rmDataset, 'yakuzo_sample')).not.toThrow();

    // 残り 1 名の削除は min_units_required で安全に拒否されること
    const rmLast = removeConvictFromRoster(rmRes.roster, rmRes.chart, 'requiem');
    expect(rmLast.changed).toBe(false);
    expect(rmLast.reason).toBe('min_units_required');

    // resetRosterAndChartEdits で初期編成と初期チャートへ整合復帰
    const resetCoupled = resetRosterAndChartEdits(rosterState, chartState);
    expect(resetCoupled.rosterState.draftRoster.entries).toHaveLength(2);
    expect(resetCoupled.chartState.draftChart.initial_positions.jichuan).toBeUndefined();
  });

  it('updates overflow_level and white ATK bonuses, omits zero values in YAML round-trip, and restores via Undo', () => {
    const dataset = loadClonedSampleDataset();
    const baseRoster = dataset.rosters.sample_roster!;
    let state = createRosterEditorState(baseRoster);

    // 既定値 0 のとき YAML へ出力されないこと（既存 YAML 互換）
    const yamlDefault = serializeRosterToYaml(state.draftRoster);
    expect(yamlDefault).not.toContain('overflow_level');
    expect(yamlDefault).not.toContain('compliance_atk_bonus');
    expect(yamlDefault).not.toContain('reforge_atk_bonus');

    // overflow_level = 3, compliance_atk_bonus = 38, reforge_atk_bonus = 40 を更新
    const updatedRoster = updateRosterUnitParams(state.draftRoster, 'requiem', {
      overflow_level: 3,
      compliance_atk_bonus: 38,
      reforge_atk_bonus: 40,
    });
    state = commitRosterEdit(state, updatedRoster);

    const reqEntry = state.draftRoster.entries.find((e) => e.convict_id === 'requiem')!;
    expect(reqEntry.overflow_level).toBe(3);
    expect(reqEntry.compliance_atk_bonus).toBe(38);
    expect(reqEntry.reforge_atk_bonus).toBe(40);

    // 非ゼロ時は YAML 出力へ含まれ、Zod 再パースで完全ラウンドトリップすること
    const yamlNonZero = serializeRosterToYaml(state.draftRoster);
    expect(yamlNonZero).toContain('overflow_level: 3');
    expect(yamlNonZero).toContain('compliance_atk_bonus: 38');
    expect(yamlNonZero).toContain('reforge_atk_bonus: 40');

    const parsed = parseAndValidateYaml(yamlNonZero, RosterFileSchema, {
      source: 'roundtrip_overflow.yaml',
    });
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      const rtReq = parsed.data.entries.find((e) => e.convict_id === 'requiem')!;
      expect(rtReq.overflow_level).toBe(3);
      expect(rtReq.compliance_atk_bonus).toBe(38);
      expect(rtReq.reforge_atk_bonus).toBe(40);
    }

    // 0 に戻すとフィールドが削除され YAML からも再び省略されること
    const zeroedRoster = updateRosterUnitParams(state.draftRoster, 'requiem', {
      overflow_level: 0,
      compliance_atk_bonus: 0,
      reforge_atk_bonus: 0,
    });
    const yamlZeroed = serializeRosterToYaml(zeroedRoster);
    expect(yamlZeroed).not.toContain('overflow_level');
    expect(yamlZeroed).not.toContain('compliance_atk_bonus');
    expect(yamlZeroed).not.toContain('reforge_atk_bonus');

    // Undo 1 回で初期状態へ完全復帰
    const undone = undoRosterEdit(state);
    const undoneReq = undone.draftRoster.entries.find((e) => e.convict_id === 'requiem')!;
    expect(undoneReq.overflow_level).toBeUndefined();
    expect(undoneReq.compliance_atk_bonus).toBeUndefined();
    expect(undoneReq.reforge_atk_bonus).toBeUndefined();
  });

  it('builds convict-specific compliance options (100% & Hella 200%), defaults newly added convicts to MAX, supports Undo/Redo, and serializes compliance_pct', () => {
    const dataset = loadClonedSampleDataset();

    // 1. 通常キャラ（レクイエム 100% MAX）の選択肢生成（日英）
    const reqOptsJa = buildComplianceOptions(dataset.convicts.requiem, 'ja');
    expect(reqOptsJa.map((o) => o.value)).toEqual([0, 10, 20, 30, 40, 100]);
    expect(reqOptsJa[0]!.label).toBe('0% (なし)');
    expect(reqOptsJa[1]!.label).toBe('10% (ATK +8)');
    expect(reqOptsJa[5]!.label).toBe('50%〜100% MAX (ATK +40)');
    expect(reqOptsJa[5]!.isMax).toBe(true);

    const reqOptsEn = buildComplianceOptions(dataset.convicts.requiem, 'en');
    expect(reqOptsEn[0]!.label).toBe('0% (None)');
    expect(reqOptsEn[5]!.label).toBe('50%-100% MAX (ATK +40)');

    // 2. 複数ステ上昇キャラ（離塵）の選択肢生成
    const lichenOpts = buildComplianceOptions(dataset.convicts.lichen, 'ja');
    expect(lichenOpts[lichenOpts.length - 1]!.label).toBe('50%〜100% MAX (HP +440 / MDF +45)');
    expect(lichenOpts[lichenOpts.length - 1]!.value).toBe(100);

    // 3. 200% 対応キャラ（ヘラ）の選択肢生成＆選択値解決
    const hellaOpts = buildComplianceOptions(dataset.convicts.hella, 'ja');
    expect(hellaOpts.map((o) => o.value)).toEqual([0, 10, 20, 30, 40, 100, 125, 150, 200]);
    expect(hellaOpts[5]!.label).toBe('50%〜100% (ATK +25)');
    expect(hellaOpts[6]!.label).toBe('125% (ATK +29 / DEF +4 / MDF +3)');
    expect(hellaOpts[8]!.label).toBe('175%〜200% MAX (ATK +39 / DEF +12 / MDF +10)');
    expect(resolveSelectedComplianceOptionValue(hellaOpts, 200)).toBe(200);
    expect(resolveSelectedComplianceOptionValue(hellaOpts, 175)).toBe(200);
    expect(resolveSelectedComplianceOptionValue(hellaOpts, 60)).toBe(100);
    expect(resolveSelectedComplianceOptionValue(hellaOpts, 0)).toBe(0);

    // 4. [+ コンビクトを追加] で新規追加されたキャラの初期服従度は各キャラ MAX（通常 100 / ヘラ 200）
    const baseRoster = dataset.rosters.sample_roster!;
    const baseChart = dataset.charts.yakuzo_sample!;
    const stage = dataset.stages[baseChart.stage_id]!;

    const addLichen = addConvictToRoster(baseRoster, baseChart, 'lichen', dataset.convicts, stage);
    expect(addLichen.changed).toBe(true);
    expect(addLichen.roster.entries.find((e) => e.convict_id === 'lichen')?.compliance_pct).toBe(
      100
    );

    const addHella = addConvictToRoster(
      addLichen.roster,
      addLichen.chart,
      'hella',
      dataset.convicts,
      stage
    );
    expect(addHella.changed).toBe(true);
    expect(addHella.roster.entries.find((e) => e.convict_id === 'hella')?.compliance_pct).toBe(200);

    // 5. compliance_pct 更新時のクランプ（レクイエム上限 100 / ヘラ上限 200）・Undo/Redo・YAML シリアライズ
    let state = createRosterEditorState(addHella.roster);
    const updated1 = updateRosterUnitParams(
      state.draftRoster,
      'requiem',
      { compliance_pct: 200 },
      dataset.convicts
    );
    expect(updated1.entries.find((e) => e.convict_id === 'requiem')?.compliance_pct).toBe(100);

    const updated2 = updateRosterUnitParams(
      updated1,
      'hella',
      { compliance_pct: 125 },
      dataset.convicts
    );
    state = commitRosterEdit(state, updated2);
    expect(state.draftRoster.entries.find((e) => e.convict_id === 'hella')?.compliance_pct).toBe(
      125
    );

    const yamlOut = serializeRosterToYaml(state.draftRoster, dataset.convicts);
    expect(yamlOut).toContain('compliance_pct: 125');
    expect(yamlOut).not.toMatch(/^\s+compliance:/m);

    const reparsed = parseAndValidateYaml(yamlOut, RosterFileSchema, {
      source: 'compliance_roundtrip.yaml',
    });
    expect(reparsed.ok).toBe(true);
    if (reparsed.ok) {
      expect(reparsed.data.entries.find((e) => e.convict_id === 'hella')?.compliance_pct).toBe(125);
    }

    state = undoRosterEdit(state);
    expect(state.draftRoster.entries.find((e) => e.convict_id === 'hella')?.compliance_pct).toBe(
      200
    );
    state = redoRosterEdit(state);
    expect(state.draftRoster.entries.find((e) => e.convict_id === 'hella')?.compliance_pct).toBe(
      125
    );
  });

  it('hides legacy Reforge ATK input for structured reforge convicts and supports individual stat/jump toggle + EX selector round-trip', () => {
    const dataset = loadClonedSampleDataset();
    expect(shouldShowLegacyReforgeAtkInput(dataset.convicts.bianca)).toBe(false);
    expect(shouldShowLegacyReforgeAtkInput(dataset.convicts.requiem)).toBe(true);

    const baseRoster = structuredClone(dataset.rosters.yakuzo_requiem6_roster!);
    const replaced = replaceConvictInRoster(
      baseRoster,
      dataset.charts.yakuzo_requiem6_sample!,
      'requiem',
      'bianca',
      dataset.convicts
    );
    expect(replaced.changed).toBe(true);

    let r = setRosterUnitReforgeStage(replaced.roster, 'bianca', 4, dataset.convicts);
    // 既定全解放時は disabled_* / selected_ex_anchor_ids の空配列を出力しない
    const yamlAllUnlocked = serializeRosterToYaml(r, dataset.convicts);
    expect(yamlAllUnlocked).not.toContain('disabled_stat_node_ids');
    expect(yamlAllUnlocked).not.toContain('disabled_jump_stages');
    expect(yamlAllUnlocked).not.toContain('selected_ex_anchor_ids');

    // 個別未開放と EX 選択（テスト用フィクスチャ）
    const exMap = {
      test_ex_reticle: {
        id: 'test_ex_reticle',
        name: { ja: 'テストレチクルEX', en: 'Test Reticle EX' },
        cost: 2,
        min_stage: 1 as const,
        allowed_tendencies: ['reticle' as const],
        modifiers: [],
        action_patches: [],
        unlock_action_ids: [],
      },
      test_ex_endura: {
        id: 'test_ex_endura',
        name: { ja: 'テストエンデュアEX', en: 'Test Endura EX' },
        cost: 2,
        min_stage: 1 as const,
        allowed_tendencies: ['endura' as const],
        modifiers: [],
        action_patches: [],
        unlock_action_ids: [],
      },
    };
    r = toggleRosterReforgeStatNode(r, 'bianca', 'stage_4_stat', false, dataset.convicts, exMap);
    r = toggleRosterReforgeJumpStage(r, 'bianca', 3, false, dataset.convicts, exMap);
    const exPickOk = setRosterReforgeExAnchor(r, 'bianca', 'test_ex_reticle', dataset.convicts, exMap);
    expect(exPickOk.changed).toBe(true);
    const exPickDeny = setRosterReforgeExAnchor(
      exPickOk.roster,
      'bianca',
      'test_ex_endura',
      dataset.convicts,
      exMap
    );
    expect(exPickDeny.changed).toBe(false);
    expect(exPickDeny.reason).toBe('tendency_mismatch');

    const biancaEntry = exPickOk.roster.entries.find((e) => e.convict_id === 'bianca')!;
    expect(biancaEntry.reforge?.disabled_stat_node_ids).toEqual(['stage_4_stat']);
    expect(biancaEntry.reforge?.disabled_jump_stages).toEqual([3]);
    expect(biancaEntry.reforge?.selected_ex_anchor_ids).toEqual(['test_ex_reticle']);

    const optsNonReforge = getReforgeExAnchorOptions(
      dataset.convicts.margaret,
      {
        supported: false,
        stage: 0,
        jumpUnlocked: false,
        baseCostCap: 0,
        jumpCostBonus: 0,
        maxCost: 0,
        hasJumpOption: false,
        usedCost: 0,
        remainingCost: 0,
        statBonuses: { hp: 0, atk: 0, def: 0, mdf: 0 },
        statNodes: [],
        jumpNodes: [],
        disabledNodeCount: 0,
        selectedAnchors: [],
        selectedAnchorIdSet: new Set(),
        selectedExAnchors: [],
        selectedExAnchorIdSet: new Set(),
        maxExAnchors: 1,
        modifiers: [],
        actionPatches: [],
        actionPatchesByActionId: new Map(),
        onMarkReactions: [],
        unlockedActionIds: new Set(),
        allUnlockableActionIds: new Set(),
        lockedActionIds: new Set(),
        issues: [],
      },
      exMap
    );
    expect(optsNonReforge).toEqual([]);
  });

  it('classifies Reforge deepen/jump badges per stage (I-IV) with unreached locks and individual toggle sync', () => {
    const dataset = loadClonedSampleDataset();
    const bianca = dataset.convicts.bianca!;
    const baseRoster = {
      id: 'reforge_inline_badge_roster',
      name: { ja: '再構築インラインバッジ検証', en: 'Reforge Inline Badge Test' },
      entries: [
        {
          convict_id: 'bianca',
          level: 90,
          shackle: 0,
          ecb_level: 1,
          skills: [10, 10, 10, 10] as [number, number, number, number],
          crimebrands: [],
          reconstructions: [],
        },
      ],
    };

    // 1. 段階Ⅳ（既定全解放）：各段階の深化・ジャンプ帰属と順序（ジャンプ→深化）を確認
    const stage4Roster = setRosterUnitReforgeStage(baseRoster, 'bianca', 4, dataset.convicts);
    const stage4Entry = stage4Roster.entries[0]!;
    const resolvedS4 = resolveUnitReforge(bianca, stage4Entry, dataset.reforgeExAnchors);
    const summaryS4 = getReforgeStageUnlockBadges(bianca.reforge, resolvedS4);

    expect(summaryS4.badgesByStage[1].map((b) => b.kind)).toEqual(['stat']);
    expect(summaryS4.badgesByStage[2].map((b) => b.kind)).toEqual(['stat']);
    expect(summaryS4.badgesByStage[3].map((b) => b.kind)).toEqual(['jump', 'stat']);
    expect(summaryS4.badgesByStage[4].map((b) => b.kind)).toEqual(['jump', 'stat']);
    expect(summaryS4.badgesByStage[3][0]).toMatchObject({
      kind: 'jump',
      jumpIndex: 1,
      costBonus: 2,
      requiredUnlockedNodes: 8,
      status: 'enabled',
      interactiveInEditMode: true,
    });
    expect(summaryS4.badgesByStage[4][0]).toMatchObject({
      kind: 'jump',
      jumpIndex: 2,
      costBonus: 3,
      requiredUnlockedNodes: 12,
      status: 'enabled',
      interactiveInEditMode: true,
    });
    expect(summaryS4.reachedCount).toBe(6);
    expect(summaryS4.disabledCount).toBe(0);

    // 2. 段階Ⅱ：段階Ⅰ・Ⅱは到達＆解放、段階Ⅲ・Ⅳは未到達（locked_stage・調整モード時も操作不可）
    const stage2Roster = setRosterUnitReforgeStage(baseRoster, 'bianca', 2, dataset.convicts);
    const resolvedS2 = resolveUnitReforge(bianca, stage2Roster.entries[0]!, dataset.reforgeExAnchors);
    const summaryS2 = getReforgeStageUnlockBadges(bianca.reforge, resolvedS2);
    expect(summaryS2.reachedCount).toBe(2);
    expect(summaryS2.disabledCount).toBe(0);
    expect(summaryS2.badgesByStage[1][0]?.status).toBe('enabled');
    expect(summaryS2.badgesByStage[2][0]?.status).toBe('enabled');
    expect(summaryS2.badgesByStage[3].every((b) => b.status === 'locked_stage' && !b.interactiveInEditMode)).toBe(true);
    expect(summaryS2.badgesByStage[4].every((b) => b.status === 'locked_stage' && !b.interactiveInEditMode)).toBe(true);

    // 3. 個別トグル（深化3 OFF ＋ ジャンプ2 OFF）：未解放件数 2件・コスト上限 18・白値 HP+750/ATK+75 へ整合
    const afterStatOff = toggleRosterReforgeStatNode(
      stage4Roster,
      'bianca',
      'stage_3_stat',
      false,
      dataset.convicts
    );
    const afterBothOff = toggleRosterReforgeJumpStage(
      afterStatOff,
      'bianca',
      4,
      false,
      dataset.convicts
    );
    const resolvedPartial = resolveUnitReforge(bianca, afterBothOff.entries[0]!, dataset.reforgeExAnchors);
    const summaryPartial = getReforgeStageUnlockBadges(bianca.reforge, resolvedPartial);
    expect(summaryPartial.disabledCount).toBe(2);
    expect(resolvedPartial.disabledNodeCount).toBe(2);
    expect(summaryPartial.badgesByStage[3].find((b) => b.kind === 'stat')?.status).toBe('disabled');
    expect(summaryPartial.badgesByStage[4].find((b) => b.kind === 'jump')?.status).toBe('disabled');
    expect(resolvedPartial.maxCost).toBe(18);
    expect(resolvedPartial.statBonuses).toEqual({ hp: 750, atk: 75, def: 0, mdf: 0 });

    // 4. 段階降格（Ⅳ -> Ⅱ）：上位段階の未解放設定が自動掃除され未解放件数 0 へ戻る
    const downgraded = setRosterUnitReforgeStage(afterBothOff, 'bianca', 2, dataset.convicts);
    const resolvedDown = resolveUnitReforge(bianca, downgraded.entries[0]!, dataset.reforgeExAnchors);
    const summaryDown = getReforgeStageUnlockBadges(bianca.reforge, resolvedDown);
    expect(summaryDown.disabledCount).toBe(0);
    expect(downgraded.entries[0]?.reforge?.disabled_stat_node_ids).toBeUndefined();
    expect(downgraded.entries[0]?.reforge?.disabled_jump_stages).toBeUndefined();
  });
});
