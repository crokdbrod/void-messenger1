import { getIntlLocale, getLocale } from '../core/localeStore';
import { translate } from '../i18n';
import type {
  AppLocale,
  ConnectionStatus,
  DeliveryState,
  NatRouteType,
} from '../types/messenger';

export function formatBytes(bytes: number, locale: AppLocale = getLocale()): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return `0 ${translate('units.b', undefined, locale)}`;
  }
  const units = [
    translate('units.b', undefined, locale),
    translate('units.kb', undefined, locale),
    translate('units.mb', undefined, locale),
    translate('units.gb', undefined, locale),
  ];
  const idx = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / Math.pow(1024, idx);
  return `${value.toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
}

export function formatTime(timestamp: number, locale: AppLocale = getLocale()): string {
  return new Date(timestamp).toLocaleTimeString(getIntlLocale(locale), {
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatDateLabel(timestamp: number, locale: AppLocale = getLocale()): string {
  return new Date(timestamp).toLocaleDateString(getIntlLocale(locale), {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

export function formatDuration(totalSeconds: number): string {
  const sec = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(sec / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  const rem = sec % 60;
  if (hours > 0) {
    return `${hours}:${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

export function formatConnectionLabel(
  status: ConnectionStatus,
  locale: AppLocale = getLocale()
): string {
  switch (status) {
    case 'connected':
      return translate('status.connected', undefined, locale);
    case 'gathering':
      return translate('status.gathering', undefined, locale);
    case 'signaling':
      return translate('status.signaling', undefined, locale);
    case 'connecting':
      return translate('status.connecting', undefined, locale);
    case 'disconnected':
      return translate('status.disconnected', undefined, locale);
    case 'failed':
      return translate('status.failed', undefined, locale);
    default:
      return translate('status.idle', undefined, locale);
  }
}

export function formatNatRoute(
  route: NatRouteType,
  locale: AppLocale = getLocale()
): string {
  switch (route) {
    case 'host':
      return translate('status.routeHost', undefined, locale);
    case 'srflx':
      return translate('status.routeSrflx', undefined, locale);
    case 'prflx':
      return translate('status.routePrflx', undefined, locale);
    case 'relay':
      return translate('status.routeRelay', undefined, locale);
    default:
      return translate('status.routeUnknown', undefined, locale);
  }
}

export function formatDeliveryLabel(
  state: DeliveryState,
  locale: AppLocale = getLocale()
): string {
  switch (state) {
    case 'queued':
      return translate('status.queued', undefined, locale);
    case 'sent':
      return translate('status.sent', undefined, locale);
    case 'delivered':
      return translate('status.delivered', undefined, locale);
    case 'failed':
      return translate('common.error', undefined, locale);
    default:
      return '';
  }
}
