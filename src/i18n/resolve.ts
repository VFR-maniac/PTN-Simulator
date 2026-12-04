// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

// React / DOM に依存しない純粋 TypeScript のロケール解決・翻訳・永続化ヘルパ。
// src/engine/ および src/safety/ からも安全に参照できる。

import { enMessages } from './locales/en.ts';
import { jaMessages, type MessageKey } from './locales/ja.ts';
import {
  DEFAULT_LOCALE,
  LOCALE_STORAGE_KEY,
  SUPPORTED_LOCALES,
  type Locale,
  type LocaleStorageLike,
  type LocalizedText,
} from './types.ts';

export const MESSAGES: Readonly<Record<Locale, Readonly<Record<MessageKey, string>>>> = {
  ja: jaMessages,
  en: enMessages,
};

export const DEFAULT_FALLBACK_ORDER: readonly string[] = ['ja', 'en'];

const BUILTIN_MARK_KEYS: Readonly<Record<string, MessageKey>> = {
  freeze_mark: 'mark.freeze_mark',
  burn_mark: 'mark.burn_mark',
  tearfire_mark: 'mark.tearfire_mark',
  stun_mark: 'mark.stun_mark',
  fear_mark: 'mark.fear_mark',
  bleed_mark: 'mark.bleed_mark',
  electro_mark: 'mark.electro_mark',
};

const COMBINE_KEYS: Readonly<Record<'sum' | 'mul' | 'max' | 'replace', MessageKey>> = {
  sum: 'combine.sum',
  mul: 'combine.mul',
  max: 'combine.max',
  replace: 'combine.replace',
};

const TENDENCY_KEYS: Readonly<
  Record<'endura' | 'fury' | 'umbra' | 'reticle' | 'arcane' | 'catalyst', { label: MessageKey; short: MessageKey }>
> = {
  endura: { label: 'tendency.endura', short: 'tendency.short.endura' },
  fury: { label: 'tendency.fury', short: 'tendency.short.fury' },
  umbra: { label: 'tendency.umbra', short: 'tendency.short.umbra' },
  reticle: { label: 'tendency.reticle', short: 'tendency.short.reticle' },
  arcane: { label: 'tendency.arcane', short: 'tendency.short.arcane' },
  catalyst: { label: 'tendency.catalyst', short: 'tendency.short.catalyst' },
};

// 方式A LocalizedText 解決:
// 1. 単一文字列はそのまま返却（既存YAML 100%後方互換）
// 2. マップの場合は locale -> fallbackOrder (既定 ja -> en) -> 最初の非空文字列の順で決定的に解決
// 3. null / undefined の場合は emptyFallback（既定 ''）を安全に返却
export function resolveLocalizedText(
  value: LocalizedText | null | undefined,
  locale: Locale = DEFAULT_LOCALE,
  fallbackOrder: readonly string[] = DEFAULT_FALLBACK_ORDER,
  emptyFallback = ''
): string {
  if (value === null || value === undefined) {
    return emptyFallback;
  }
  if (typeof value === 'string') {
    return value.trim().length > 0 ? value : emptyFallback;
  }

  const order: string[] = [locale];
  for (const fb of fallbackOrder) {
    if (!order.includes(fb)) {
      order.push(fb);
    }
  }

  for (const key of order) {
    if (Object.prototype.hasOwnProperty.call(value, key)) {
      const candidate = value[key];
      if (typeof candidate === 'string' && candidate.trim().length > 0) {
        return candidate;
      }
    }
  }

  for (const key of Object.keys(value)) {
    const candidate = value[key];
    if (typeof candidate === 'string' && candidate.trim().length > 0) {
      return candidate;
    }
  }

  return emptyFallback;
}

export function normalizeLocale(raw: unknown): Locale {
  if (typeof raw !== 'string') {
    return DEFAULT_LOCALE;
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'ja' || normalized.startsWith('ja-')) {
    return 'ja';
  }
  if (normalized === 'en' || normalized.startsWith('en-')) {
    return 'en';
  }
  return DEFAULT_LOCALE;
}

export function cycleLocale(current: Locale): Locale {
  const idx = SUPPORTED_LOCALES.indexOf(current);
  if (idx < 0) {
    return DEFAULT_LOCALE;
  }
  return SUPPORTED_LOCALES[(idx + 1) % SUPPORTED_LOCALES.length] ?? DEFAULT_LOCALE;
}

function getDefaultStorage(): LocaleStorageLike | null {
  try {
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis) {
      return (globalThis as { localStorage?: LocaleStorageLike }).localStorage ?? null;
    }
  } catch {
    return null;
  }
  return null;
}

export function loadLocale(storage?: LocaleStorageLike | null): Locale {
  const target = storage === undefined ? getDefaultStorage() : storage;
  if (!target) {
    return DEFAULT_LOCALE;
  }
  try {
    const raw = target.getItem(LOCALE_STORAGE_KEY);
    return normalizeLocale(raw);
  } catch {
    return DEFAULT_LOCALE;
  }
}

export function saveLocale(locale: Locale, storage?: LocaleStorageLike | null): boolean {
  const target = storage === undefined ? getDefaultStorage() : storage;
  if (!target) {
    return false;
  }
  try {
    target.setItem(LOCALE_STORAGE_KEY, normalizeLocale(locale));
    return true;
  } catch {
    return false;
  }
}

export function translate(
  locale: Locale,
  key: MessageKey,
  params?: Readonly<Record<string, string | number>>
): string {
  const catalog = MESSAGES[locale] ?? MESSAGES[DEFAULT_LOCALE];
  const template = catalog[key] ?? MESSAGES[DEFAULT_LOCALE][key];
  if (!params) {
    return template;
  }
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, token: string) => {
    if (Object.prototype.hasOwnProperty.call(params, token)) {
      return String(params[token]);
    }
    return match;
  });
}

export function resolveMarkLabel(
  tag: string,
  locale: Locale = DEFAULT_LOCALE,
  rulesMarkLabels?: Readonly<Record<string, LocalizedText>>
): string {
  if (rulesMarkLabels && Object.prototype.hasOwnProperty.call(rulesMarkLabels, tag)) {
    const fromRules = resolveLocalizedText(rulesMarkLabels[tag], locale);
    if (fromRules.length > 0) {
      return fromRules;
    }
  }
  const builtinKey = BUILTIN_MARK_KEYS[tag];
  if (builtinKey) {
    return translate(locale, builtinKey);
  }
  return tag.replace(/_mark$/, '');
}

export function getCombineLabel(
  combine: 'sum' | 'mul' | 'max' | 'replace',
  locale: Locale = DEFAULT_LOCALE
): string {
  return translate(locale, COMBINE_KEYS[combine]);
}

export function getTendencyLabel(
  tendency: 'endura' | 'fury' | 'umbra' | 'reticle' | 'arcane' | 'catalyst',
  locale: Locale = DEFAULT_LOCALE
): string {
  return translate(locale, TENDENCY_KEYS[tendency].label);
}

export function getTendencyShortLabel(
  tendency: 'endura' | 'fury' | 'umbra' | 'reticle' | 'arcane' | 'catalyst',
  locale: Locale = DEFAULT_LOCALE
): string {
  return translate(locale, TENDENCY_KEYS[tendency].short);
}
