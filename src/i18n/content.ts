// Data-driven content in other languages. English data stays in src/data/*.json (the
// source, incl. every non-text value: slugs, prices, modes, order). Each language has
// TEXT-ONLY mirrors in src/i18n/content/<lang>/ with the same keys/shape; mergeText()
// lays them over the English data and throws on any missing/extra/mis-shaped text,
// so numbers and URLs can never drift between languages. Guide: src/i18n/README.md.
import { DEFAULT_LANG, type Lang } from './locales';
import { reportMissing } from './t';
import homeFaqEn from '../data/home-faq.json';
import summariesEn from '../data/service-summaries.json';
import { services, type Service } from '../lib/site';

const files = import.meta.glob<unknown>('./content/*/**/*.json', { eager: true, import: 'default' });
const enContent = import.meta.glob<Record<string, unknown>>('../data/service-content/*.json', { eager: true, import: 'default' });

function mirror<T = unknown>(lang: Lang, rel: string): T {
  const f = files[`./content/${lang}/${rel}`];
  if (f === undefined) {
    if (globalThis.process?.env?.I18N_MISSING) return {} as T; // translator aid, see t.ts
    throw new Error(`[i18n] missing src/i18n/content/${lang}/${rel}`);
  }
  return f as T;
}

/** Keys that are not text: always taken from the English data, never from a mirror. */
const NON_TEXT = new Set(['slug', 'related', 'open', 'legacy', 'todoOwner', '_note', '$comment']);

/** English data with every string replaced by the mirror's string at the same place. */
export function mergeText<T>(en: T, tr: unknown, where: string): T {
  if (typeof en === 'string') {
    if (typeof tr !== 'string' || tr.trim() === '') return reportMissing(where.split('/')[1] ?? '', en, where) as T;
    return tr as T;
  }
  if (Array.isArray(en)) {
    if (!Array.isArray(tr) && globalThis.process?.env?.I18N_MISSING) tr = [];
    if (!Array.isArray(tr) || tr.length !== en.length) {
      if (globalThis.process?.env?.I18N_MISSING) return en.map((v, i) => mergeText(v, (tr as unknown[])[i], `${where}[${i}]`)) as T;
      throw new Error(`[i18n] ${where}: expected ${en.length} items, found ${Array.isArray(tr) ? tr.length : typeof tr}`);
    }
    return en.map((v, i) => mergeText(v, tr[i], `${where}[${i}]`)) as T;
  }
  if (en && typeof en === 'object') {
    if (!tr || typeof tr !== 'object') {
      if (!globalThis.process?.env?.I18N_MISSING) throw new Error(`[i18n] ${where}: missing object`);
      tr = {};
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(en)) {
      out[k] = NON_TEXT.has(k) || typeof v === 'number' || typeof v === 'boolean' ? v : mergeText(v, (tr as Record<string, unknown>)[k], `${where}.${k}`);
    }
    for (const k of Object.keys(tr)) {
      if (!(k in (en as object)) && !k.startsWith('_')) throw new Error(`[i18n] ${where}: unknown key "${k}" (stale translation?)`);
    }
    return out as T;
  }
  return en;
}

/** Service names: content/<lang>/services.json = { "<slug>": { "name": "…" } } */
export function serviceName(slug: string, lang: Lang): string {
  const svc = services.find((s) => s.slug === slug);
  if (!svc) throw new Error(`[i18n] unknown service ${slug}`);
  if (lang === DEFAULT_LANG) return svc.name;
  const m = mirror<Record<string, { name: string }>>(lang, 'services.json');
  return mergeText({ name: svc.name }, m[slug], `content/${lang}/services.json#${slug}`).name;
}

/** Services in display order with the name in `lang` (everything else = English data). */
export function localServices(lang: Lang): Service[] {
  return services.map((s) => ({ ...s, name: serviceName(s.slug, lang) }));
}

/** One-line service blurbs: content/<lang>/service-summaries.json, same shape as src/data/service-summaries.json */
export function serviceSummary(slug: string, lang: Lang): string {
  const en = (summariesEn as Record<string, string>)[slug] ?? '';
  if (lang === DEFAULT_LANG || en === '') return en;
  const m = mirror<Record<string, string>>(lang, 'service-summaries.json');
  return mergeText(en, m[slug], `content/${lang}/service-summaries.json#${slug}`);
}

export interface ServiceContent {
  slug: string;
  title: string;
  description: string;
  h1: string;
  lede: string;
  intro: string[];
  included: { title: string; text: string }[];
  signs: string[];
  process: { title: string; text: string }[];
  dubai: { heading: string; paragraphs: string[] };
  faq: { q: string; a: string }[];
  related: string[];
  imageAlt: string;
}

/** Service page content: content/<lang>/service-content/<slug>.json (no slug/related). */
export function serviceContent(slug: string, lang: Lang): ServiceContent {
  const en = enContent[`../data/service-content/${slug}.json`] as unknown as ServiceContent | undefined;
  if (!en) throw new Error(`Missing src/data/service-content/${slug}.json`);
  if (lang === DEFAULT_LANG) return en;
  return mergeText(en, mirror(lang, `service-content/${slug}.json`), `content/${lang}/service-content/${slug}.json`);
}

/** Homepage FAQ: content/<lang>/home-faq.json = { "items": [{ "q", "a" }] } */
export function homeFaq(lang: Lang): typeof homeFaqEn {
  if (lang === DEFAULT_LANG) return homeFaqEn;
  return mergeText(homeFaqEn, mirror(lang, 'home-faq.json'), `content/${lang}/home-faq.json`);
}

/**
 * Price-table labels (built from src/data/pricing.json, e.g. "2-bedroom apartment", "Studio"):
 * content/<lang>/pricing.json = { "<English label>": "<translation>" }.
 */
export function priceLabel(label: string, lang: Lang): string {
  if (lang === DEFAULT_LANG) return label;
  const m = mirror<Record<string, string>>(lang, 'pricing.json');
  const hit = m[label];
  if (typeof hit !== 'string' || hit.trim() === '') return reportMissing(lang, label, `src/i18n/content/${lang}/pricing.json`);
  return hit;
}
