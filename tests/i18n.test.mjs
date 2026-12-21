// Multilingual site (src/i18n, guide: src/i18n/README.md). Run after `npm run build`.
// - routing rules in both flag states (ready / reviewed) — unit level, no build needed
// - every translated page: lang/dir, canonical, og:locale, indexing, switcher, localized links
// - facts identical to English: FAQ count, price-table amounts, Offer price
// - no English leftovers for strings that are in the dictionary
// - dictionaries: placeholders/tags match, no unused keys
// - stale guard (scripts/translations.mjs): every translation recorded against the current English
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { routing, loadI18nConfig } from '../scripts/i18n-routing.mjs';
import { inspect, phraseProblems, visibleText } from '../scripts/translations.mjs';
import { ORIGIN, pathToDistFile } from '../scripts/url-rules.mjs';
import { decode, jsonLd, pages, problems, stripScriptsAndStyles, stripTags, tags } from './helpers.mjs';

const r = routing();
const config = loadI18nConfig();
const read = (path) => readFileSync(pathToDistFile(path), 'utf8');
const abs = (p) => (p === '/' ? `${ORIGIN}/` : `${ORIGIN}${p}`);
const withFlags = (lang, flags) =>
  routing('.', { ...config, locales: { ...config.locales, [lang]: { ...config.locales[lang], ...flags } } });

// ── routing rules ────────────────────────────────────────────────────────────
test('routing: English at the root, translations under their prefix, links keep ?query/#hash', () => {
  const t = withFlags('ar', { ready: true, reviewed: true });
  assert.equal(t.langOf('/ar/about-us'), 'ar');
  assert.equal(t.langOf('/about-us'), 'en');
  assert.equal(t.englishPath('/ar'), '/');
  assert.equal(t.englishPath('/ar/ac-cleaning/details'), '/ac-cleaning/details');
  assert.equal(t.localize('/#services', 'ar'), '/ar#services');
  assert.equal(t.localize('/about-us?x=1#y', 'ar'), '/ar/about-us?x=1#y');
  assert.equal(t.localize('/reviews', 'ar'), '/reviews', 'untranslated pages link to English');
  assert.equal(t.localize('/ac-cleaning/checkout/1', 'ar'), '/ac-cleaning/checkout/1');
  assert.equal(t.switchTo('/reviews', 'ar'), '/ar', 'switcher: no translation → that language home');
  assert.equal(t.switchTo('/terms', 'ar'), '/ar/terms', 'switcher: legal twin');
  assert.equal(t.switchTo('/reviews', 'en'), '/reviews', 'switcher: English on an English-only page stays on the page');
});

test('routing: a language that is not ready is not built and nothing links to it', () => {
  const t = withFlags('ar', { ready: false });
  assert.ok(!t.TRANSLATIONS.includes('ar'));
  assert.equal(t.pathIn('/about-us', 'ar'), '/about-us');
  assert.equal(t.localize('/about-us', 'ar'), '/about-us');
  assert.ok(!t.alternatesOf('/about-us').some((a) => a.hreflang === 'ar'));
});

test('routing: "reviewed" switches indexing + hreflang on and off with no other change', () => {
  const off = withFlags('ar', { ready: true, reviewed: false });
  assert.equal(off.isIndexable('/ar/about-us'), false);
  assert.deepEqual(off.alternatesOf('/ar/about-us'), [], 'noindex page has no alternates');
  assert.ok(!off.alternatesOf('/about-us').some((a) => a.hreflang === 'ar'), 'no hreflang to a noindex page');
  assert.equal(off.isIndexable('/ar/terms'), true, 'hand-made legal pages stay indexable');
  assert.deepEqual(off.alternatesOf('/ar/terms').map((a) => a.hreflang), ['en', 'ar', 'x-default']);

  const on = withFlags('ar', { ready: true, reviewed: true });
  assert.equal(on.isIndexable('/ar/about-us'), true);
  const alts = on.alternatesOf('/about-us');
  assert.deepEqual(alts.map((a) => a.hreflang), [...on.INDEXED_LANGS.map((l) => config.locales[l].hreflang), 'x-default']);
  assert.deepEqual(on.alternatesOf('/ar/about-us'), alts, 'reciprocal: same set on every version');
  assert.equal(alts.find((a) => a.hreflang === 'x-default').path, '/about-us');
});

// ── built translated pages ───────────────────────────────────────────────────
const translatedPages = r.TRANSLATIONS.flatMap((lang) => r.TRANSLATED.map((en) => ({ lang, en, path: r.pathIn(en, lang) })));

test('every translated page is built with lang, dir, self canonical, og:locale, indexing per config', () => {
  assert.ok(translatedPages.length > 0 || r.TRANSLATIONS.length === 0);
  const p = problems();
  const sitemap = readFileSync('dist/sitemap-0.xml', 'utf8');
  for (const { lang, path } of translatedPages) {
    if (!existsSync(pathToDistFile(path))) {
      p.add(`${path}: not built`);
      continue;
    }
    const html = read(path);
    const loc = config.locales[lang];
    if (!html.includes(`<html lang="${loc.htmlLang}" dir="${loc.dir}"`)) p.add(`${path}: <html lang/dir>`);
    if (tags(html, 'link').find((t) => t.attrs.rel === 'canonical')?.attrs.href !== abs(path)) p.add(`${path}: canonical`);
    if (tags(html, 'meta').find((t) => t.attrs.property === 'og:locale')?.attrs.content !== loc.ogLocale) p.add(`${path}: og:locale`);
    const noindex = /<meta name="robots" content="[^"]*noindex/.test(html);
    if (noindex === r.isIndexable(path)) p.add(`${path}: noindex=${noindex} but reviewed=${loc.reviewed}`);
    if (sitemap.includes(`<loc>${abs(path)}</loc>`) !== r.isIndexable(path)) p.add(`${path}: sitemap presence ≠ indexable`);
  }
  assert.equal(p.list.length, 0, p.message('translated page problems'));
});

test('Arabic legal twins: og:locale ar_AE, reciprocal hreflang en/ar + x-default', () => {
  for (const [en, twins] of Object.entries(config.legalPairs)) {
    for (const path of [en, ...Object.values(twins)]) {
      const html = read(path);
      const hl = tags(html, 'link').filter((t) => t.attrs.hreflang).map((t) => `${t.attrs.hreflang} ${t.attrs.href}`);
      assert.deepEqual(hl, [`en ${abs(en)}`, `ar ${abs(twins.ar)}`, `x-default ${abs(en)}`], path);
    }
    const og = tags(read(twins.ar), 'meta').find((t) => t.attrs.property === 'og:locale')?.attrs.content;
    assert.equal(og, 'ar_AE', twins.ar);
  }
});

test('language switcher on every page: crawlable <a hreflang lang> links to every built language', () => {
  const p = problems();
  for (const page of pages()) {
    const box = /<details class="lang"[\s\S]*?<\/details>/.exec(page.html)?.[0];
    if (!box) {
      p.add(`${page.path}: no switcher`);
      continue;
    }
    const links = tags(box, 'a');
    for (const lang of r.BUILT_LANGS) {
      const loc = config.locales[lang];
      const a = links.find((l) => l.attrs.hreflang === loc.hreflang);
      if (!a || a.attrs.lang !== loc.htmlLang || a.attrs.href !== r.switchTo(page.path, lang)) p.add(`${page.path}: switcher link for ${lang}`);
    }
  }
  assert.equal(p.list.length, 0, p.message('switcher problems'));
});

test('translated pages link to translated pages in the same language (not to their English twins)', () => {
  const p = problems();
  const enOnly = new Set(r.TRANSLATED);
  for (const { path } of translatedPages) {
    const html = stripScriptsAndStyles(read(path));
    for (const a of tags(html, 'a')) {
      if (a.attrs.hreflang) continue; // language switcher
      const href = (a.attrs.href ?? '').replace(/[?#].*$/, '') || null;
      if (href && enOnly.has(href)) p.add(`${path}: links to English ${a.attrs.href}`);
    }
  }
  assert.equal(p.list.length, 0, p.message('links that should be localized'));
});

test('WhatsApp prefills on translated pages are in the page language; tel links unchanged', () => {
  const site = JSON.parse(readFileSync('src/data/site.json', 'utf8'));
  const p = problems();
  for (const { path } of translatedPages) {
    const html = read(path);
    if (!html.includes(`href="tel:${site.phone}"`)) p.add(`${path}: tel link missing`);
    const wa = tags(html, 'a').map((t) => t.attrs.href ?? '').filter((h) => h.startsWith('https://wa.me/'));
    if (!wa.length) p.add(`${path}: no WhatsApp link`);
    for (const h of wa) {
      const text = new URL(h).searchParams.get('text') ?? '';
      if (/^Hi\b/.test(text)) p.add(`${path}: English WhatsApp text "${text}"`);
    }
  }
  assert.equal(p.list.length, 0, p.message('contact link problems'));
});

// ── same facts as English ────────────────────────────────────────────────────
const faqCount = (html) => (html.match(/<details\b[^>]*class="faq__item"/g) || []).length;
const tableAmounts = (html) =>
  [...html.matchAll(/<table\b[\s\S]*?<\/table>/g)]
    .flatMap((m) => [...decode(stripTags(m[0], ' ')).matchAll(/AED\s*(\d[\d,]*(?:\.\d+)?)/g)].map((x) => x[1]))
    .sort()
    .join(' ');
const offer = (html) =>
  jsonLd(html)
    .map((s) => JSON.parse(s.body))
    .find((o) => o['@type'] === 'Service')?.offers?.priceSpecification?.minPrice ?? null;

test('translated pages: same FAQ count, same price-table amounts, same Offer price as English', () => {
  const p = problems();
  for (const { en, path } of translatedPages) {
    const e = read(en);
    const t = read(path);
    if (faqCount(e) !== faqCount(t)) p.add(`${path}: ${faqCount(t)} FAQ items, English has ${faqCount(e)}`);
    if (tableAmounts(e) !== tableAmounts(t)) p.add(`${path}: price table amounts differ from ${en}`);
    if (offer(e) !== offer(t)) p.add(`${path}: Offer minPrice ${offer(t)} ≠ ${offer(e)}`);
  }
  assert.equal(p.list.length, 0, p.message('facts that differ from English'));
});

test('translated pages: FAQPage JSON-LD carries inLanguage; every AED price in an FAQ answer is in the page’s price table', () => {
  const p = problems();
  for (const { lang, path } of translatedPages) {
    const html = read(path);
    const faq = jsonLd(html).map((s) => JSON.parse(s.body)).find((o) => o['@type'] === 'FAQPage');
    if (faq && faq.inLanguage !== config.locales[lang].htmlLang) p.add(`${path}: FAQPage inLanguage`);
    const inTable = new Set(tableAmounts(html).split(' '));
    for (const m of html.matchAll(/<p\b[^>]*class="faq__a[^"]*"[^>]*>([\s\S]*?)<\/p>/g)) {
      for (const n of decode(stripTags(m[1])).matchAll(/AED\s*(\d[\d,]*(?:\.\d+)?)/g)) {
        if (/\/details$/.test(path) && tableAmounts(html) && !inTable.has(n[1])) p.add(`${path}: FAQ AED ${n[1]} not in the price table`);
      }
    }
  }
  assert.equal(p.list.length, 0, p.message('FAQ problems'));
});

// ── no English leftovers ─────────────────────────────────────────────────────
function walk(dir) {
  return readdirSync(dir).flatMap((n) => {
    const f = join(dir, n);
    return statSync(f).isDirectory() ? walk(f) : [f];
  });
}
const enServiceTexts = (slug) => {
  const out = [];
  const collect = (v, key) => {
    if (['slug', 'related', 'legacy', 'todoOwner'].includes(key)) return;
    if (typeof v === 'string') out.push(v);
    else if (Array.isArray(v)) v.forEach((x) => collect(x));
    else if (v && typeof v === 'object') Object.entries(v).forEach(([k, x]) => collect(x, k));
  };
  collect(JSON.parse(readFileSync(`src/data/service-content/${slug}.json`, 'utf8')));
  return out;
};

test('translated pages: no English sentences left in <main> for strings that have translations', () => {
  const p = problems();
  for (const lang of r.TRANSLATIONS) {
    const dict = JSON.parse(readFileSync(`src/i18n/ui/${lang}.json`, 'utf8'));
    const keys = Object.entries(dict)
      .filter(([k, v]) => !k.startsWith('_') && k !== v && k.length >= 20 && !/[{<]/.test(k))
      .map(([k]) => k);
    for (const en of r.TRANSLATED) {
      const path = r.pathIn(en, lang);
      const text = visibleText(read(path));
      for (const k of keys) if (text.includes(k)) p.add(`${path}: English "${k.slice(0, 60)}…"`);
      const slug = /^\/([^/]+)\/details$/.exec(en)?.[1];
      if (slug) for (const s of enServiceTexts(slug)) if (s.length >= 25 && text.includes(s)) p.add(`${path}: English "${s.slice(0, 60)}…"`);
    }
  }
  assert.equal(p.list.length, 0, p.message('English leftovers'));
});

// ── dictionaries ─────────────────────────────────────────────────────────────
test('dictionaries: placeholders and HTML tags match the English key; no unused UI keys', () => {
  const p = problems();
  const source = walk('src')
    .filter((f) => /\.(astro|ts|mjs)$/.test(f) || (/\.json$/.test(f) && f.includes(`${join('src', 'data')}`)))
    .map((f) => readFileSync(f, 'utf8'))
    .join('\n');
  for (const f of walk('src/i18n/ui').filter((x) => x.endsWith('.json'))) {
    const dict = JSON.parse(readFileSync(f, 'utf8'));
    phraseProblems(dict, f).forEach((m) => p.add(m));
    for (const k of Object.keys(dict)) {
      if (k.startsWith('_')) continue;
      if (!source.includes(k) && !source.includes(JSON.stringify(k).slice(1, -1))) p.add(`${f}: unused key ${JSON.stringify(k)}`);
    }
  }
  for (const f of walk('src/i18n/content').filter((x) => x.endsWith('pricing.json'))) {
    phraseProblems(JSON.parse(readFileSync(f, 'utf8')), f).forEach((m) => p.add(m));
  }
  assert.equal(p.list.length, 0, p.message('dictionary problems'));
});

test('dictionaries: every ready language has the same UI keys', () => {
  const ready = r.TRANSLATIONS.map((l) => [l, Object.keys(JSON.parse(readFileSync(`src/i18n/ui/${l}.json`, 'utf8'))).sort()]);
  for (const [l, keys] of ready.slice(1)) assert.deepEqual(keys, ready[0][1], `src/i18n/ui/${l}.json vs ${ready[0][0]}`);
});

// ── stale guard ──────────────────────────────────────────────────────────────
test('translations are recorded against the current English pages (node scripts/translations.mjs)', () => {
  const { problems: list } = inspect();
  assert.deepEqual(list, [], 'run: npm run build && node scripts/translations.mjs --write (after updating the translations)');
});
