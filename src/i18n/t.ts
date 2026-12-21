// UI/page strings. The key IS the English text; src/i18n/ui/<lang>.json maps it to the
// translation. Placeholders: {name} (same names in every language). A missing string
// throws at build time, so a ready language can never ship English leftovers by accident.
import { appendFileSync } from 'node:fs';
import { DEFAULT_LANG, LOCALES, type Lang } from './locales';

// Translator aid: `I18N_MISSING=missing.txt npm run build` lists every missing string (one JSON
// line per {lang, key}) instead of failing, and renders it as ⟦English⟧. Never set in CI.
const MISSING_LOG = globalThis.process?.env?.I18N_MISSING;
function missing(lang: string, key: string, file: string): string {
  if (!MISSING_LOG) throw new Error(`[i18n] missing ${lang} translation in ${file} for: ${JSON.stringify(key)}`);
  appendFileSync(MISSING_LOG, `${JSON.stringify({ lang, file, key })}\n`);
  return `⟦${key}⟧`;
}

const dicts = import.meta.glob<Record<string, string>>('./ui/*.json', { eager: true, import: 'default' });
const dictOf = (lang: Lang) => dicts[`./ui/${lang}.json`];

export type Vars = Record<string, string | number>;

export { missing as reportMissing };

export function fill(s: string, vars?: Vars): string {
  if (!vars) return s;
  return s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
}

/** Translate an English string into `lang` (English passes through). */
export function t(lang: Lang, english: string, vars?: Vars): string {
  if (lang === DEFAULT_LANG) return fill(english, vars);
  const d = dictOf(lang) ?? {};
  const hit = d[english];
  if (typeof hit !== 'string' || hit.trim() === '') return fill(missing(lang, english, `src/i18n/ui/${lang}.json`), vars);
  return fill(hit, vars);
}

/** Bound helper for a component: const tr = translator(lang); tr('Call') */
export const translator = (lang: Lang) => (english: string, vars?: Vars) => t(lang, english, vars);

/** Escape text for use inside set:html strings. */
export const esc = (s: string | number) =>
  String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export const dirOf = (lang: Lang) => LOCALES[lang].dir;
