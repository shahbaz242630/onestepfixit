// Languages of the site: config in src/i18n/locales.json, rules in src/i18n/routing.mjs
// (shared with the sitemap config, scripts and tests). This file only adds types.
// English is the source and lives at the root (/about-us); other languages have a prefix
// (/ar/about-us). Only TRANSLATED pages exist in other languages; links to anything else
// (legal, booking, blog, reviews) go to the English URL. Guide: src/i18n/README.md.
import config from './locales.json';
import servicesData from '../data/services.json';
import { createRouting } from './routing.mjs';

export type Lang = keyof typeof config.locales;
export interface Locale {
  prefix: string;
  htmlLang: string;
  hreflang: string;
  dir: 'ltr' | 'rtl';
  ogLocale: string;
  short: string;
  name: string;
  ready: boolean;
  reviewed: boolean;
  /** "24h" = 19:00 (most European languages, Chinese); default 12-hour with am/pm words from the dictionary. */
  clock?: '12h' | '24h';
}
export type Alternate = { lang: Lang | 'x-default'; hreflang: string; path: string };

const r = createRouting(config, servicesData);

export const DEFAULT_LANG = r.DEFAULT_LANG as Lang;
export const LOCALES = r.LOCALES as Record<Lang, Locale>;
/** Every configured language, English first. */
export const LANGS = r.LANGS as Lang[];
/** English + every translation marked ready (built). */
export const BUILT_LANGS = r.BUILT_LANGS as Lang[];
/** Built translations (not English): getStaticPaths of src/pages/[lang]/... */
export const TRANSLATIONS = r.TRANSLATIONS as Lang[];
/** English paths that exist in every built language. */
export const TRANSLATED: string[] = r.TRANSLATED;

export const langOf = (path: string) => r.langOf(path) as Lang;
export const englishPath = (path: string): string => r.englishPath(path);
export const pathIn = (enPath: string, lang: Lang): string => r.pathIn(enPath, lang);
export const localize = (href: string, lang: Lang): string => r.localize(href, lang);
export const isIndexable = (path: string): boolean => r.isIndexable(path);
export const alternatesOf = (path: string) => r.alternatesOf(path) as Alternate[];
export const switchTo = (path: string, lang: Lang): string => r.switchTo(path, lang);
