// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { describe, expect, it } from 'vitest';
import {
  buildBreakdownCausalTimeline,
  buildDamageLedger,
  buildTimeline,
  evaluateDamageBreakdown,
  getStateAt,
  lintTimeline,
} from '../../src/engine/index.ts';
import {
  cycleLocale,
  DEFAULT_LOCALE,
  enMessages,
  jaMessages,
  loadLocale,
  LOCALE_STORAGE_KEY,
  normalizeLocale,
  resolveLocalizedText,
  resolveMarkLabel,
  saveLocale,
  translate,
  type LocaleStorageLike,
  type MessageKey,
} from '../../src/i18n/index.ts';
import { parseAndValidateYaml, validateDatasetIntegrity } from '../../src/safety/safety_guard.ts';
import {
  ChartFileSchema,
  ConvictSchema,
  LocalizedTextSchema,
  RulesFileSchema,
} from '../../src/schema/index.ts';
import { formatClockDisplay, formatShortTime } from '../../src/ui/playback.ts';
import { loadClonedSampleDataset } from '../engine/fixtures.ts';

function extractPlaceholders(template: string): string[] {
  const matches = template.match(/\{[a-zA-Z0-9_]+\}/g) ?? [];
  return Array.from(new Set(matches)).sort();
}

describe('i18n core resolution, dictionary parity, and persistence (src/i18n/)', () => {
  it('resolves plain strings, exact locale maps, fallback chains, and future BCP 47 keys', () => {
    // 1. 従来互換の単一文字列はどのロケールでもそのまま返す
    expect(resolveLocalizedText('レクイエム', 'ja')).toBe('レクイエム');
    expect(resolveLocalizedText('レクイエム', 'en')).toBe('レクイエム');

    // 2. Method A インラインマップの厳密一致
    const textMap = { ja: '封印崩しの厄像', en: 'Seal-Breaker Idol', zh: '破封厄像' };
    expect(resolveLocalizedText(textMap, 'ja')).toBe('封印崩しの厄像');
    expect(resolveLocalizedText(textMap, 'en')).toBe('Seal-Breaker Idol');

    // 3. フォールバック連鎖（en 欠落 -> ja、ja 欠落 -> en、両方欠落 -> 最初の非空キー）
    expect(resolveLocalizedText({ ja: '日本語のみ' }, 'en')).toBe('日本語のみ');
    expect(resolveLocalizedText({ en: 'English Only' }, 'ja')).toBe('English Only');
    expect(resolveLocalizedText({ zh: '中文のみ', ko: '한국어' }, 'en')).toBe('中文のみ');
    expect(resolveLocalizedText({ 'en-US': 'US English' }, 'en')).toBe('US English');

    // 4. 空・未定義・空白のみはフォールバック値へ安全退避
    expect(resolveLocalizedText(undefined, 'ja', undefined, 'fallback_id')).toBe('fallback_id');
    expect(resolveLocalizedText(null, 'en', undefined, 'fallback_id')).toBe('fallback_id');
    expect(resolveLocalizedText('   ', 'ja', undefined, 'fallback_id')).toBe('fallback_id');
    expect(resolveLocalizedText({}, 'en', undefined, 'fallback_id')).toBe('fallback_id');
  });

  it('guarantees exact 1:1 key parity and placeholder parity between jaMessages and enMessages', () => {
    const jaKeys = Object.keys(jaMessages).sort();
    const enKeys = Object.keys(enMessages).sort();

    expect(enKeys).toEqual(jaKeys);
    expect(jaKeys.length).toBeGreaterThan(100);

    for (const key of jaKeys as MessageKey[]) {
      expect(jaMessages[key].trim().length).toBeGreaterThan(0);
      expect(enMessages[key].trim().length).toBeGreaterThan(0);
      expect(jaMessages[key]).not.toContain('賦与');
      expect(extractPlaceholders(enMessages[key])).toEqual(extractPlaceholders(jaMessages[key]));
    }

    expect(resolveMarkLabel('tearfire_mark', 'ja')).toBe('涙火');
    expect(resolveMarkLabel('tearfire_mark', 'en')).toBe('Tearfire');
    expect(resolveMarkLabel('stun_mark', 'ja')).toBe('スタン');
    expect(resolveMarkLabel('stun_mark', 'en')).toBe('Stun');

    expect(translate('ja', 'board.selectedEnemy', { name: '厄像' })).toBe('選択敵: 厄像');
    expect(translate('en', 'board.selectedEnemy', { name: 'Idol' })).toBe('Enemy: Idol');
    expect(translate('ja', 'header.swapPanesBtn')).toBe('⇄ 左右入替');
    expect(translate('en', 'header.swapPanesBtn')).toBe('⇄ Swap Panes');
    expect(translate('ja', 'easyReplay.stepCount', { count: 8 })).toBe('手順 8件');
    expect(translate('en', 'easyReplay.stepCount', { count: 8 })).toBe('8 steps');

    // 解像度モード表示名に先頭連番（"1: " / "1. " 等）が付かないこと、かつショートカット案内自体は維持されること
    const resKeys: MessageKey[] = ['header.res1Label', 'header.res2Label', 'header.res3Label'];
    for (const key of resKeys) {
      expect(jaMessages[key]).not.toMatch(/^\d+[:.\s]/);
      expect(enMessages[key]).not.toMatch(/^\d+[:.\s]/);
    }
    expect(jaMessages['header.res1Label']).toBe('かんたんリプレイ');
    expect(jaMessages['header.res2Label']).toBe('バフ帯');
    expect(jaMessages['header.res3Label']).toBe('15fps詳細');
    expect(enMessages['header.res1Label']).toBe('Easy Replay');
    expect(enMessages['header.res2Label']).toBe('Buffs');
    expect(enMessages['header.res3Label']).toBe('15fps');
    expect(jaMessages['header.res1TipLine2']).toContain('1');
    expect(jaMessages['header.res2TipLine2']).toContain('2');
    expect(jaMessages['header.res3TipLine2']).toContain('3');
    expect(enMessages['header.res1TipLine2']).toContain('1');
    expect(enMessages['header.res2TipLine2']).toContain('2');
    expect(enMessages['header.res3TipLine2']).toContain('3');
  });

  it('normalizes, cycles, persists, and safely falls back on missing or throwing storage', () => {
    expect(DEFAULT_LOCALE).toBe('ja');
    expect(normalizeLocale('ja')).toBe('ja');
    expect(normalizeLocale('en')).toBe('en');
    expect(normalizeLocale('en-US')).toBe('en');
    expect(normalizeLocale('ja-JP')).toBe('ja');
    expect(normalizeLocale('fr')).toBe('ja');
    expect(normalizeLocale(null)).toBe('ja');
    expect(normalizeLocale(undefined)).toBe('ja');

    expect(cycleLocale('ja')).toBe('en');
    expect(cycleLocale('en')).toBe('ja');

    const mem = new Map<string, string>();
    const mockStorage: LocaleStorageLike = {
      getItem: (k) => mem.get(k) ?? null,
      setItem: (k, v) => {
        mem.set(k, v);
      },
    };

    expect(loadLocale(mockStorage)).toBe('ja');
    saveLocale('en', mockStorage);
    expect(mem.get(LOCALE_STORAGE_KEY)).toBe('en');
    expect(loadLocale(mockStorage)).toBe('en');

    // 破損値は既定値 ja へフォールバック
    mem.set(LOCALE_STORAGE_KEY, 'corrupted_locale');
    expect(loadLocale(mockStorage)).toBe('ja');

    // Storage アクセス拒否環境でも例外を送出しないこと
    const throwingStorage: LocaleStorageLike = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    };
    expect(loadLocale(throwingStorage)).toBe('ja');
    expect(() => saveLocale('en', throwingStorage)).not.toThrow();
  });
});

describe('LocalizedText Zod schema validation (src/schema/)', () => {
  it('accepts plain strings and multi-locale maps (including zh/ko) and rejects invalid shapes', () => {
    expect(LocalizedTextSchema.safeParse('通常文字列').success).toBe(true);
    expect(LocalizedTextSchema.safeParse({ ja: '凍結', en: 'Freeze', zh: '冻结', ko: '빙결' }).success).toBe(
      true
    );

    // 異常系: 空文字・空オブジェクト・空白のみの値・不正言語コードキーは拒否
    expect(LocalizedTextSchema.safeParse('').success).toBe(false);
    expect(LocalizedTextSchema.safeParse('   ').success).toBe(false);
    expect(LocalizedTextSchema.safeParse({}).success).toBe(false);
    expect(LocalizedTextSchema.safeParse({ ja: '' }).success).toBe(false);
    expect(LocalizedTextSchema.safeParse({ en: '   ' }).success).toBe(false);
    expect(LocalizedTextSchema.safeParse({ '123': 'invalid_key' }).success).toBe(false);
  });

  it('validates both legacy single-string YAML and Method A inline multi-locale YAML', () => {
    const legacyRulesYaml = [
      'fps: 15',
      'buckets:',
      '  - { id: dmg_up, label: 与ダメUP, combine: sum }',
    ].join('\n');
    const legacyRes = parseAndValidateYaml(legacyRulesYaml, RulesFileSchema, {
      source: 'test/legacy_rules.yaml',
    });
    expect(legacyRes.ok).toBe(true);

    const i18nRulesYaml = [
      'fps: 15',
      'buckets:',
      '  - { id: dmg_up, label: { ja: 与ダメUP, en: DMG Up, zh: 增伤 }, combine: sum }',
      'mark_labels:',
      '  freeze_mark: { ja: 凍結, en: Freeze, ko: 빙결 }',
      '  custom_mark: カスタム印',
    ].join('\n');
    const i18nRes = parseAndValidateYaml(i18nRulesYaml, RulesFileSchema, {
      source: 'test/i18n_rules.yaml',
    });
    expect(i18nRes.ok).toBe(true);
    if (i18nRes.ok) {
      expect(resolveMarkLabel('freeze_mark', 'en', i18nRes.data.mark_labels)).toBe('Freeze');
      expect(resolveMarkLabel('freeze_mark', 'ja', i18nRes.data.mark_labels)).toBe('凍結');
      expect(resolveMarkLabel('custom_mark', 'en', i18nRes.data.mark_labels)).toBe('カスタム印');
    }

    // 空マップは安全弁で SCHEMA_VALIDATION_ERROR として棄却されること
    const emptyNameConvict = [
      'id: broken_convict',
      'name: {}',
      'rarity: S',
      'tendency: arcane',
      'actions: []',
    ].join('\n');
    const badRes = parseAndValidateYaml(emptyNameConvict, ConvictSchema, {
      source: 'test/broken_convict.yaml',
    });
    expect(badRes.ok).toBe(false);
    if (!badRes.ok) {
      expect(badRes.issues[0]?.code).toBe('SCHEMA_VALIDATION_ERROR');
    }

    // チャートの phase / memo の多言語マップ受理
    const i18nChart = [
      'id: test_chart',
      'name: { ja: テスト譜面, en: Test Chart }',
      'stage_id: black_abyss_yakuzo',
      'roster_id: sample_roster',
      'initial_positions: {}',
      'commands:',
      '  - id: c1',
      '    input_f: 10',
      '    actor: falulu',
      '    action_id: fal_ult',
      '    phase: { ja: 開幕, en: Opening }',
      '    memo: { ja: テストメモ, en: Test memo }',
    ].join('\n');
    const chartRes = parseAndValidateYaml(i18nChart, ChartFileSchema, {
      source: 'test/i18n_chart.yaml',
    });
    expect(chartRes.ok).toBe(true);
  });
});

describe('Engine, safety guard, and playback locale parity (ja vs en)', () => {
  it('produces English breakdown labels and reasons while keeping all numerical values identical to ja', () => {
    const dataset = loadClonedSampleDataset();
    const sim = buildTimeline(dataset, 'yakuzo_sample', 'ja', { skipResourceFizzle: true });

    const snapJa = getStateAt(sim, 96, 0, { maxPriority: 20, locale: 'ja' });
    const snapEn = getStateAt(sim, 96, 0, { maxPriority: 20, locale: 'en' });

    expect(snapJa.allies.requiem?.name).toBe('レクイエム');
    expect(snapEn.allies.requiem?.name).toBe('Requiem');
    expect(snapJa.enemies.boss_yakuzo?.name).toBe('封印崩しの厄像');
    expect(snapEn.enemies.boss_yakuzo?.name).toBe('Seal-Breaker Idol');

    const bdJa = evaluateDamageBreakdown(
      snapJa,
      dataset.rules,
      dataset,
      'requiem',
      'req_ult4',
      'boss_yakuzo',
      { locale: 'ja' }
    );
    const bdEn = evaluateDamageBreakdown(
      snapEn,
      dataset.rules,
      dataset,
      'requiem',
      'req_ult4',
      'boss_yakuzo',
      { locale: 'en' }
    );

    // 数値計算結果はロケール非依存で完全一致すること
    expect(bdEn.baseMultiplier).toBe(bdJa.baseMultiplier);
    expect(bdEn.totalEffectiveMultiplier).toBe(bdJa.totalEffectiveMultiplier);
    expect(bdEn.buckets).toHaveLength(bdJa.buckets.length);
    for (let i = 0; i < bdJa.buckets.length; i += 1) {
      const bJa = bdJa.buckets[i]!;
      const bEn = bdEn.buckets[i]!;
      expect(bEn.bucketId).toBe(bJa.bucketId);
      expect(bEn.effectiveValue).toBe(bJa.effectiveValue);
      expect(bEn.entries).toHaveLength(bJa.entries.length);
      for (let j = 0; j < bJa.entries.length; j += 1) {
        expect(bEn.entries[j]!.status).toBe(bJa.entries[j]!.status);
        expect(bEn.entries[j]!.rawValue).toBe(bJa.entries[j]!.rawValue);
        expect(bEn.entries[j]!.effectiveGainPct).toBe(bJa.entries[j]!.effectiveGainPct);
      }
    }

    // 英語ロケールでラベル・理由が英語化されていること
    const breakBucketEn = bdEn.buckets.find((b) => b.bucketId === 'core_break_mul');
    expect(breakBucketEn?.label).toBe('Core Break Mul');
    expect(breakBucketEn?.entries[0]?.label).toContain('Core Break');
    expect(breakBucketEn?.entries[0]?.reason).toContain('Core broken');

    // ダメージ台帳の数値も完全一致
    const ledgerJa = buildDamageLedger(sim, dataset.rules, dataset, 'ja');
    const ledgerEn = buildDamageLedger(sim, dataset.rules, dataset, 'en');
    expect(ledgerEn.hits.map((h) => h.effectiveMultiplier)).toEqual(
      ledgerJa.hits.map((h) => h.effectiveMultiplier)
    );
  });

  it('produces English causal graph labels and near-miss badges at 92F with identical dependency structure', () => {
    const dataset = loadClonedSampleDataset();
    const sim = buildTimeline(dataset, 'yakuzo_sample', 'ja', { skipResourceFizzle: true });

    const snapJa92 = getStateAt(sim, 92, 0, { maxPriority: 20, locale: 'ja' });
    const snapEn92 = getStateAt(sim, 92, 0, { maxPriority: 20, locale: 'en' });
    const bdJa92 = evaluateDamageBreakdown(
      snapJa92,
      dataset.rules,
      dataset,
      'falulu',
      'fal_ecb',
      'boss_yakuzo',
      { seq: 1, locale: 'ja' }
    );
    const bdEn92 = evaluateDamageBreakdown(
      snapEn92,
      dataset.rules,
      dataset,
      'falulu',
      'fal_ecb',
      'boss_yakuzo',
      { seq: 1, locale: 'en' }
    );

    const cgJa = buildBreakdownCausalTimeline(sim, dataset.rules, dataset, bdJa92, {
      commandId: 'cmd_2',
      seq: 1,
      evalMaxPriority: 20,
      locale: 'ja',
    });
    const cgEn = buildBreakdownCausalTimeline(sim, dataset.rules, dataset, bdEn92, {
      commandId: 'cmd_2',
      seq: 1,
      evalMaxPriority: 20,
      locale: 'en',
    });

    expect(cgEn.activeDependencies).toHaveLength(cgJa.activeDependencies.length);
    expect(cgEn.nearMissDependencies).toHaveLength(cgJa.nearMissDependencies.length);
    expect(cgEn.nearMissDependencies.length).toBeGreaterThanOrEqual(2);
    expect(cgEn.nearMissDependencies.some((n) => n.timingBadge.includes('Freeze'))).toBe(true);
    expect(cgEn.nearMissDependencies.some((n) => n.timingBadge.includes('Break'))).toBe(true);
  });

  it('produces localized lint diagnostics and safety guard issues for ja and en', () => {
    const dataset = loadClonedSampleDataset();
    // わざと 1F 間隔（推奨最小間隔 2F 未満）かつ入力ロック違反コマンドを注入してリントを発生させる
    dataset.charts.yakuzo_sample.commands.push({
      id: 'cmd_bad_lock',
      input_f: 31,
      sub_f: 0,
      actor: 'falulu',
      action_id: 'fal_ult',
      purpose: 'action',
      target_pos: { x: 6, y: 1 },
      depends_on: [],
      tier: 'core',
    });
    const sim = buildTimeline(dataset, 'yakuzo_sample', 'ja', { skipResourceFizzle: true });

    const lintJa = lintTimeline(sim, 'ja');
    const lintEn = lintTimeline(sim, 'en');
    expect(lintEn.map((d) => d.code)).toEqual(lintJa.map((d) => d.code));
    expect(lintEn.length).toBeGreaterThanOrEqual(2);
    expect(lintJa.some((d) => d.message.includes('入力ロック中'))).toBe(true);
    expect(lintEn.some((d) => d.message.includes('cannot act while locked'))).toBe(true);

    // safety_guard のサイズ上限・参照切れエラーの日英出力
    const hugeYaml = `fps: 15\n# ${'a'.repeat(512)}\n`;
    const sizeJa = parseAndValidateYaml(hugeYaml, RulesFileSchema, {
      source: 'test.yaml',
      maxBytes: 128,
      locale: 'ja',
    });
    const sizeEn = parseAndValidateYaml(hugeYaml, RulesFileSchema, {
      source: 'test.yaml',
      maxBytes: 128,
      locale: 'en',
    });
    expect(sizeJa.ok).toBe(false);
    expect(sizeEn.ok).toBe(false);
    if (!sizeJa.ok && !sizeEn.ok) {
      expect(sizeJa.issues[0]?.message).toContain('上限');
      expect(sizeEn.issues[0]?.message).toContain('exceeds limit');
    }

    const brokenDataset = loadClonedSampleDataset();
    brokenDataset.charts.yakuzo_sample.stage_id = 'missing_stage';
    const refJa = validateDatasetIntegrity(brokenDataset, {}, 'ja');
    const refEn = validateDatasetIntegrity(brokenDataset, {}, 'en');
    expect(refJa.some((i) => i.message.includes('未定義の stage_id'))).toBe(true);
    expect(refEn.some((i) => i.message.includes('Undefined stage_id'))).toBe(true);

    // 時刻フォーマットの EN 表示
    const clockEn = formatClockDisplay(92, 0, 2250, 15, 'remaining', 'en');
    expect(clockEn.primary).toBe('Rem 02:23.87');
    expect(clockEn.secondary).toBe('(92F / sub:0 / Elap 00:06.13)');
    expect(formatShortTime(92, 0, 2250, 15, 'elapsed', 'en')).toBe('Elap 00:06.13');
  });
});
