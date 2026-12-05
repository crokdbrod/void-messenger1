import type { AppLocale } from '../types/messenger';

export const LOCALE_STORAGE_KEY = 'void_locale';

export const SUPPORTED_LOCALES: readonly AppLocale[] = ['ru', 'en', 'es', 'uk'] as const;

export interface LocaleMeta {
  code: AppLocale;
  nativeName: string;
  shortCode: string;
  label: string;
  intl: string;
}

export const LOCALE_META: Record<AppLocale, LocaleMeta> = {
  ru: {
    code: 'ru',
    nativeName: 'Русский',
    shortCode: 'RU',
    label: 'Русский (RU)',
    intl: 'ru-RU',
  },
  en: {
    code: 'en',
    nativeName: 'English',
    shortCode: 'EN',
    label: 'English (EN)',
    intl: 'en-US',
  },
  es: {
    code: 'es',
    nativeName: 'Español',
    shortCode: 'ES',
    label: 'Español (ES)',
    intl: 'es-ES',
  },
  uk: {
    code: 'uk',
    nativeName: 'Українська',
    shortCode: 'UK',
    label: 'Українська (UK)',
    intl: 'uk-UA',
  },
};

export function isSupportedLocale(value: unknown): value is AppLocale {
  return (
    typeof value === 'string' &&
    (SUPPORTED_LOCALES as readonly string[]).includes(value)
  );
}

export function detectBrowserLocale(): AppLocale {
  try {
    const candidates: string[] = [];
    if (typeof navigator !== 'undefined') {
      if (Array.isArray(navigator.languages)) {
        candidates.push(...navigator.languages);
      }
      if (navigator.language) {
        candidates.push(navigator.language);
      }
    }
    for (const raw of candidates) {
      const base = raw.toLowerCase().split(/[-_]/)[0];
      if (base === 'uk') return 'uk';
      if (base === 'es') return 'es';
      if (base === 'en') return 'en';
      if (base === 'ru') return 'ru';
    }
  } catch {
    // Ignore navigator access errors in restricted runtimes
  }
  return 'ru';
}

function readStoredLocale(): AppLocale | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(LOCALE_STORAGE_KEY);
    return isSupportedLocale(raw) ? raw : null;
  } catch {
    return null;
  }
}

function writeStoredLocale(locale: AppLocale): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(LOCALE_STORAGE_KEY, locale);
    }
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

function syncDocumentLang(locale: AppLocale): void {
  try {
    if (typeof document !== 'undefined' && document.documentElement) {
      document.documentElement.lang = locale;
    }
  } catch {
    // Ignore SSR/non-DOM errors
  }
}

let currentLocale: AppLocale = readStoredLocale() ?? detectBrowserLocale();
syncDocumentLang(currentLocale);

const listeners = new Set<() => void>();

export function initLocaleFromStorage(): AppLocale {
  const stored = readStoredLocale();
  currentLocale = stored ?? detectBrowserLocale();
  syncDocumentLang(currentLocale);
  return currentLocale;
}

export function getLocale(): AppLocale {
  return currentLocale;
}

export function getIntlLocale(locale: AppLocale = currentLocale): string {
  return LOCALE_META[locale].intl;
}

export function setLocale(next: AppLocale): void {
  if (!isSupportedLocale(next)) return;
  const changed = currentLocale !== next;
  currentLocale = next;
  writeStoredLocale(next);
  syncDocumentLang(next);
  if (changed) {
    listeners.forEach((listener) => {
      try {
        listener();
      } catch {
        // Ignore subscriber error
      }
    });
  }
}

export function subscribeLocale(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
