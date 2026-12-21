// Language-aware versions of the small text helpers in src/lib/site.ts.
// English always returns exactly what src/lib/site.ts returns.
import { DEFAULT_LANG, LOCALES, type Lang } from './locales';
import { t } from './t';
import { DEFAULT_WA_TEXT, hoursBreaks, hoursLabel, prettyTime, serviceWaText, site } from '../lib/site';

/** "08:00" → "8:00 am" (English) / "8:00 ص" (Arabic) / "19:00" (24-hour languages). Digits stay Western. */
export function timeIn(time: string, lang: Lang): string {
  if (lang === DEFAULT_LANG) return prettyTime(time);
  const [h, m] = time.split(':').map(Number);
  if (LOCALES[lang].clock === '24h') return `${h}:${String(m).padStart(2, '0')}`;
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return t(lang, h >= 12 ? '{h}:{m} pm' : '{h}:{m} am', { h: h12, m: String(m).padStart(2, '0') });
}

/** Opening hours line, e.g. "Every day, 7:00 am – 7:00 pm (Friday: closed 12:00 pm – 3:30 pm)".
 *  Translations keep each time range on one line: no-break spaces round the dash. */
export function hoursIn(lang: Lang): string {
  if (lang === DEFAULT_LANG) return hoursLabel;
  return hoursLine(lang).replace(/ – /g, '\u00a0–\u00a0');
}

function hoursLine(lang: Lang): string {
  const opens = timeIn(site.hours.opens, lang);
  const closes = timeIn(site.hours.closes, lang);
  const days = site.hours.days;
  const main =
    days.length === 7
      ? t(lang, 'Every day, {opens} – {closes}', { opens, closes })
      : t(lang, '{first}–{last}, {opens} – {closes}', { first: t(lang, days[0]), last: t(lang, days[days.length - 1]), opens, closes });
  if (!hoursBreaks.length) return main;
  const breaks = hoursBreaks
    .map((b) => t(lang, '{day}: closed {from} – {to}', { day: t(lang, b.day), from: timeIn(b.from, lang), to: timeIn(b.to, lang) }))
    .join('; ');
  return t(lang, '{hours} ({breaks})', { hours: main, breaks });
}

/** WhatsApp prefill for a service page. */
export function serviceWaTextIn(name: string, mode: string, lang: Lang): string {
  if (lang === DEFAULT_LANG) return serviceWaText(name, mode);
  return mode === 'quote'
    ? t(lang, "Hi One Step Fix It, I'd like a quote for {name}.", { name })
    : t(lang, "Hi One Step Fix It, I'd like to book {name}.", { name });
}

/** Default WhatsApp prefill (no service context). */
export const defaultWaTextIn = (lang: Lang) => (lang === DEFAULT_LANG ? DEFAULT_WA_TEXT : t(lang, DEFAULT_WA_TEXT));

/** "1,600" style amount wrapped so it stays one LTR piece inside RTL text. */
export const ltr = (s: string) => `<bdi dir="ltr">${s}</bdi>`;
