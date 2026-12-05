import { useCallback, useSyncExternalStore } from 'react';
import {
  getIntlLocale,
  getLocale,
  setLocale as updateStoreLocale,
  subscribeLocale,
} from '../core/localeStore';
import {
  translate,
  translatePlural,
  type PluralKey,
  type TranslationKey,
  type TranslationParams,
} from '../i18n';
import type { AppLocale } from '../types/messenger';

export function useTranslation() {
  const locale = useSyncExternalStore(subscribeLocale, getLocale, getLocale);

  const t = useCallback(
    (key: TranslationKey, params?: TranslationParams) => translate(key, params, locale),
    [locale]
  );

  const tp = useCallback(
    (key: PluralKey, count: number, params?: TranslationParams) =>
      translatePlural(key, count, params, locale),
    [locale]
  );

  const setLocale = useCallback((next: AppLocale) => {
    updateStoreLocale(next);
  }, []);

  return {
    locale,
    intlLocale: getIntlLocale(locale),
    t,
    tp,
    setLocale,
  };
}
