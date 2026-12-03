// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

export type Locale = 'ja' | 'en';

export const SUPPORTED_LOCALES: readonly Locale[] = ['ja', 'en'];
export const DEFAULT_LOCALE: Locale = 'ja';
export const LOCALE_STORAGE_KEY = 'ptn_simulator:locale';

// 方式A: プレーン文字列（後方互換）または言語コードマップ（ja / en / 将来 zh, ko 等）
export type LocalizedText = string | Readonly<Record<string, string>>;

export interface LocaleStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}
