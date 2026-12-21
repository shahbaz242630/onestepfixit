// Language routing rules in plain JS, so the site (via src/i18n/locales.ts), the
// sitemap config, scripts/translations.mjs and the tests all share ONE implementation.
// createRouting() takes the config as an argument so tests can flip ready/reviewed flags.
//
// Flags per language (src/i18n/locales.json):
//   ready    – pages are BUILT (/ar/...) and the switcher lists the language.
//   reviewed – a human has reviewed the translation: pages are indexable, in the sitemap
//              and in hreflang alternates. While false: noindex, out of the sitemap, and
//              no other page points at them with hreflang (Google spam policy on
//              unreviewed automated translation; SEO_GEO_HANDOFF #22).

/**
 * @param {{ default: string, locales: Record<string, { prefix: string, hreflang: string, ready: boolean, reviewed: boolean }>, translated: string[], legalPairs: Record<string, Record<string, string>> }} config
 * @param {{ slug: string, hasDetailsPage: boolean }[]} services
 */
export function createRouting(config, services) {
  const DEFAULT_LANG = config.default;
  const LOCALES = config.locales;
  const LANGS = Object.keys(LOCALES);
  const BUILT_LANGS = LANGS.filter((l) => LOCALES[l].ready);
  const TRANSLATIONS = BUILT_LANGS.filter((l) => l !== DEFAULT_LANG);
  /** built AND reviewed (English is the source, always indexed) */
  const INDEXED_LANGS = BUILT_LANGS.filter((l) => l === DEFAULT_LANG || LOCALES[l].reviewed);
  const TRANSLATED = [...config.translated, ...services.filter((s) => s.hasDetailsPage).map((s) => `/${s.slug}/details`)];
  const TRANSLATED_SET = new Set(TRANSLATED);
  const LEGAL_PAIRS = config.legalPairs;

  const clean = (p) => (p.length > 1 ? p.replace(/\/+$/, '') : p) || '/';

  /** '/ar/about-us' → 'ar'; '/about-us' → 'en' (any configured prefix, built or not) */
  function langOf(path) {
    const first = clean(path).split('/')[1] ?? '';
    return LANGS.find((l) => l !== DEFAULT_LANG && LOCALES[l].prefix === `/${first}`) ?? DEFAULT_LANG;
  }

  /** '/ar' → '/', '/ar/about-us' → '/about-us' */
  function englishPath(path) {
    const p = clean(path);
    const lang = langOf(p);
    if (lang === DEFAULT_LANG) return p;
    const rest = p.slice(LOCALES[lang].prefix.length);
    return rest === '' ? '/' : rest;
  }

  /** A translated page of the language system (not a hand-made legal twin like /ar/terms). */
  const isTranslatedPage = (path) => TRANSLATED_SET.has(englishPath(path));

  /** Path of an English page in `lang`: the translated URL if built, else the English URL. */
  function pathIn(enPath, lang) {
    const p = clean(enPath);
    if (lang === DEFAULT_LANG || !LOCALES[lang]?.ready || !TRANSLATED_SET.has(p)) return p;
    return p === '/' ? LOCALES[lang].prefix : `${LOCALES[lang].prefix}${p}`;
  }

  /** Same-language URL for a root-relative href when that page is translated; keeps ?query/#hash. */
  function localize(href, lang) {
    if (lang === DEFAULT_LANG || !href.startsWith('/') || href.startsWith('//')) return href;
    const m = /^([^?#]*)(.*)$/.exec(href);
    return pathIn(m[1] || '/', lang) + m[2];
  }

  /** Should this built page be indexed? (false only for translations not yet reviewed) */
  function isIndexable(path) {
    const lang = langOf(path);
    if (lang === DEFAULT_LANG || !isTranslatedPage(path)) return true;
    return Boolean(LOCALES[lang].reviewed);
  }

  /** Every page of the language system: [{ lang, path }] for built languages. */
  const allTranslatedPaths = () => BUILT_LANGS.flatMap((l) => TRANSLATED.map((p) => ({ lang: l, en: p, path: pathIn(p, l) })));

  /**
   * hreflang alternates: only among INDEXABLE versions (Google ignores hreflang pointing at
   * noindex pages). [] when a page has no indexable alternate, or is itself noindex.
   */
  function alternatesOf(path) {
    const p = clean(path);
    const en = englishPath(p);
    if (TRANSLATED_SET.has(en)) {
      if (!isIndexable(p)) return [];
      const langs = INDEXED_LANGS;
      if (langs.length < 2) return [];
      return [
        ...langs.map((l) => ({ lang: l, hreflang: LOCALES[l].hreflang, path: pathIn(en, l) })),
        { lang: 'x-default', hreflang: 'x-default', path: en },
      ];
    }
    // hand-made, human-checked legal twins (/terms ↔ /ar/terms): always paired
    const enLegal = Object.keys(LEGAL_PAIRS).find((k) => k === p || Object.values(LEGAL_PAIRS[k]).includes(p));
    if (enLegal) {
      return [
        { lang: DEFAULT_LANG, hreflang: LOCALES[DEFAULT_LANG].hreflang, path: enLegal },
        ...Object.entries(LEGAL_PAIRS[enLegal]).map(([l, lp]) => ({ lang: l, hreflang: LOCALES[l].hreflang, path: lp })),
        { lang: 'x-default', hreflang: 'x-default', path: enLegal },
      ];
    }
    return [];
  }

  /** Language switcher target: this page in that language, else that language's home. */
  function switchTo(path, lang) {
    const p = clean(path);
    const en = englishPath(p);
    if (TRANSLATED_SET.has(en)) return pathIn(en, lang);
    const enLegal = Object.keys(LEGAL_PAIRS).find((k) => k === p || Object.values(LEGAL_PAIRS[k]).includes(p));
    if (enLegal) return lang === DEFAULT_LANG ? enLegal : (LEGAL_PAIRS[enLegal][lang] ?? pathIn('/', lang));
    // English-only page (blog, reviews, booking, 404): "English" keeps you on this page.
    if (lang === DEFAULT_LANG) return p;
    return pathIn('/', lang);
  }

  return {
    DEFAULT_LANG,
    LOCALES,
    LANGS,
    BUILT_LANGS,
    TRANSLATIONS,
    INDEXED_LANGS,
    TRANSLATED,
    langOf,
    englishPath,
    isTranslatedPage,
    pathIn,
    localize,
    isIndexable,
    alternatesOf,
    switchTo,
    allTranslatedPaths,
  };
}
