// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import {
  cycleLocale,
  DEFAULT_LOCALE,
  loadLocale,
  resolveLocalizedText,
  saveLocale,
  translate,
  type Locale,
  type LocalizedText,
  type MessageKey,
} from './index.ts';

export interface LocaleContextValue {
  locale: Locale;
  setLocale: (next: Locale) => void;
  toggleLocale: () => void;
  t: (key: MessageKey, params?: Readonly<Record<string, string | number>>) => string;
  resolveText: (value: LocalizedText | null | undefined, emptyFallback?: string) => string;
}

const DEFAULT_CONTEXT_VALUE: LocaleContextValue = {
  locale: DEFAULT_LOCALE,
  setLocale: () => {},
  toggleLocale: () => {},
  t: (key, params) => translate(DEFAULT_LOCALE, key, params),
  resolveText: (value, emptyFallback = '') =>
    resolveLocalizedText(value, DEFAULT_LOCALE, undefined, emptyFallback),
};

const LocaleContext = createContext<LocaleContextValue>(DEFAULT_CONTEXT_VALUE);

export interface LocaleProviderProps {
  children: ReactNode;
  initialLocale?: Locale;
}

export function LocaleProvider({ children, initialLocale }: LocaleProviderProps) {
  const [locale, setLocaleState] = useState<Locale>(() => initialLocale ?? loadLocale());

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.lang = locale;
    }
    saveLocale(locale);
  }, [locale]);

  const setLocale = useCallback((next: Locale) => {
    setLocaleState(next);
  }, []);

  const toggleLocale = useCallback(() => {
    setLocaleState((prev) => cycleLocale(prev));
  }, []);

  const t = useCallback(
    (key: MessageKey, params?: Readonly<Record<string, string | number>>) =>
      translate(locale, key, params),
    [locale]
  );

  const resolveText = useCallback(
    (value: LocalizedText | null | undefined, emptyFallback = '') =>
      resolveLocalizedText(value, locale, undefined, emptyFallback),
    [locale]
  );

  const value = useMemo<LocaleContextValue>(
    () => ({
      locale,
      setLocale,
      toggleLocale,
      t,
      resolveText,
    }),
    [locale, setLocale, toggleLocale, t, resolveText]
  );

  return <LocaleContext.Provider value={value}>{children}</LocaleContext.Provider>;
}

export function useLocale(): LocaleContextValue {
  return useContext(LocaleContext);
}
