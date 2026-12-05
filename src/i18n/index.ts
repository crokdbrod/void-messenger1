import { getIntlLocale, getLocale } from '../core/localeStore';
import type { AppLocale, CallHistoryMeta, ChatMessage } from '../types/messenger';
import { en } from './en';
import { es } from './es';
import { ru } from './ru';
import type { PluralForms, PluralKey, TranslationKey, TranslationSchema } from './types';
import { uk } from './uk';

export type { PluralForms, PluralKey, TranslationKey, TranslationSchema };

const DICTIONARIES: Record<AppLocale, TranslationSchema> = {
  ru,
  en,
  es,
  uk,
};

export type TranslationParams = Record<string, string | number>;

function resolvePath(obj: unknown, path: string): unknown {
  const parts = path.split('.');
  let cur: unknown = obj;
  for (const part of parts) {
    if (cur && typeof cur === 'object' && part in (cur as Record<string, unknown>)) {
      cur = (cur as Record<string, unknown>)[part];
    } else {
      return undefined;
    }
  }
  return cur;
}

export function interpolate(template: string, params?: TranslationParams): string {
  if (!params) return template;
  return template.replace(/\{\{(\w+)\}\}/g, (_, key: string) => {
    const val = params[key];
    return val !== undefined && val !== null ? String(val) : '';
  });
}

export type PluralCategory = 'one' | 'few' | 'many' | 'other';

export function getPluralCategory(locale: AppLocale, count: number): PluralCategory {
  const abs = Math.abs(Math.trunc(count));
  if (locale === 'ru' || locale === 'uk') {
    const mod10 = abs % 10;
    const mod100 = abs % 100;
    if (mod10 === 1 && mod100 !== 11) return 'one';
    if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return 'few';
    return 'many';
  }
  return abs === 1 ? 'one' : 'other';
}

export function selectPluralForm(
  forms: PluralForms,
  locale: AppLocale,
  count: number
): string {
  const category = getPluralCategory(locale, count);
  return forms[category] ?? forms.other ?? forms.many ?? forms.few ?? forms.one;
}

/**
 * Framework-agnostic translation helper usable in services, stores, and notifications.
 */
export function translate(
  key: TranslationKey,
  params?: TranslationParams,
  locale: AppLocale = getLocale()
): string {
  const dict = DICTIONARIES[locale] ?? DICTIONARIES.ru;
  const raw = resolvePath(dict, key) ?? resolvePath(DICTIONARIES.ru, key);
  if (typeof raw !== 'string') {
    return key;
  }
  return interpolate(raw, params);
}

/**
 * Framework-agnostic pluralized translation helper.
 */
export function translatePlural(
  key: PluralKey,
  count: number,
  params?: TranslationParams,
  locale: AppLocale = getLocale()
): string {
  const dict = DICTIONARIES[locale] ?? DICTIONARIES.ru;
  const raw = (resolvePath(dict, key) ?? resolvePath(DICTIONARIES.ru, key)) as
    | PluralForms
    | undefined;
  if (!raw || typeof raw !== 'object' || typeof raw.one !== 'string') {
    return String(count);
  }
  const template = selectPluralForm(raw, locale, count);
  return interpolate(template, { count, ...params });
}

export function formatCallDurationWords(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function formatCallHistoryText(
  meta: CallHistoryMeta,
  locale: AppLocale = getLocale()
): string {
  const typeKey: TranslationKey =
    meta.callType === 'video'
      ? 'calls.historyTypeVideo'
      : meta.callType === 'screen'
        ? 'calls.historyTypeScreen'
        : 'calls.historyTypeAudio';
  const kindLabel = translate(typeKey, undefined, locale);

  switch (meta.reason) {
    case 'completed':
      return translate(
        'calls.historyCompleted',
        {
          kind:
            kindLabel.charAt(0).toUpperCase() + kindLabel.slice(1),
          duration: formatCallDurationWords(meta.durationSec),
        },
        locale
      );
    case 'rejected':
      return translate('calls.historyRejected', undefined, locale);
    case 'canceled':
      return meta.direction === 'incoming'
        ? translate('calls.historyMissed', { kind: kindLabel }, locale)
        : translate('calls.historyCanceled', undefined, locale);
    case 'busy':
      return translate('calls.historyBusy', undefined, locale);
    case 'timeout':
      return meta.direction === 'incoming'
        ? translate('calls.historyMissed', { kind: kindLabel }, locale)
        : translate('calls.historyNoAnswer', { kind: kindLabel }, locale);
    case 'error':
    default:
      return translate('calls.connectionDropped', undefined, locale);
  }
}

export function formatSystemChatMessage(
  msg: ChatMessage,
  locale: AppLocale = getLocale()
): string {
  if (msg.systemEvent?.kind === 'call') {
    return formatCallHistoryText(msg.systemEvent.meta, locale);
  }
  if (msg.systemEvent?.kind === 'e2ee_established') {
    return translate(
      'chat.e2eeEstablished',
      { safetyNumber: msg.systemEvent.safetyNumber },
      locale
    );
  }
  return msg.text;
}

export function getActiveIntlLocale(locale?: AppLocale): string {
  return getIntlLocale(locale);
}
