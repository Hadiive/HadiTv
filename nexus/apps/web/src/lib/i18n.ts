import { createContext, useContext } from 'react';

export type Locale = 'ar' | 'en';

export const LocaleContext = createContext<Locale>('ar');

/** `t('عربي', 'English')`: strings live next to the UI that uses them, so nothing can go missing. */
function makeT(locale: Locale) {
  const t = (ar: string, en: string) => (locale === 'ar' ? ar : en);
  return Object.assign(t, { locale, l: (v: { ar: string; en: string } | undefined | null) => (v ? v[locale] : '') });
}
// One stable function per locale: components list `t` in effect deps, so it must not change identity per render.
const TS = { ar: makeT('ar'), en: makeT('en') };

export function useT() {
  return TS[useContext(LocaleContext)];
}

export function applyLocale(locale: Locale) {
  document.documentElement.lang = locale;
  document.documentElement.dir = locale === 'ar' ? 'rtl' : 'ltr';
}

export function fmtTime(iso: string | number | Date, locale: Locale, tz: string, opts: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit' }) {
  try {
    return new Intl.DateTimeFormat(locale === 'ar' ? 'ar-SA-u-nu-latn' : 'en-GB', { timeZone: tz, ...opts }).format(new Date(iso));
  } catch {
    return new Date(iso).toLocaleString();
  }
}

export function fmtDate(iso: string | number | Date, locale: Locale, tz: string) {
  return fmtTime(iso, locale, tz, { weekday: 'short', day: 'numeric', month: 'short' });
}

export function fmtDuration(sec: number) {
  if (!Number.isFinite(sec) || sec < 0) sec = 0;
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}

export function relTime(iso: string | number, locale: Locale, now = Date.now()) {
  const diff = (new Date(iso).getTime() - now) / 1000;
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
  const abs = Math.abs(diff);
  if (abs < 60) return rtf.format(Math.round(diff), 'second');
  if (abs < 3600) return rtf.format(Math.round(diff / 60), 'minute');
  if (abs < 86400) return rtf.format(Math.round(diff / 3600), 'hour');
  return rtf.format(Math.round(diff / 86400), 'day');
}
