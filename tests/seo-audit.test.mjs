// SEO/GEO audit of the built site (dist/). Enforces SEO_GEO_HANDOFF §4 + §5.
// Runs on every page that exists, so it is strict from the first real page on.
// Legacy `keep` URLs / planned pages that are not built yet are "pending":
// reported, not failed, unless STRICT_URLS=1 (the lead sets it before launch).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { NOINDEX_ALLOWED, ORIGIN, SITEMAP_EXCLUDE, STRICT_URLS, legacyUrls } from '../scripts/url-rules.mjs';
import {
  DIST, decode, expectedPaths, jsonLd, legacyRedirectSources, pageExists, pages, problems, rel,
  staticExists, stripScriptsAndStyles, tags, walk,
} from './helpers.mjs';

const all = pages();
// The untouched Astro starter page (title + h1 "Astro") is replaced by the pages
// agents; until then it is skipped so the suite can run. Never allowed in STRICT mode.
const isScaffold = (p) => /<title>Astro<\/title>/.test(p.html) && /<h1>Astro<\/h1>/.test(p.html);
const audited = all.filter((p) => !isScaffold(p));
const isAllowedNoindex = (path) => NOINDEX_ALLOWED.some((re) => re.test(path));

test('built pages exist (scaffold placeholder only allowed before launch)', () => {
  assert.ok(all.length > 0, 'no HTML in dist/: run npm run build');
  const scaffold = all.filter(isScaffold).map((p) => p.path);
  if (scaffold.length) console.log(`⏳ skipping Astro scaffold placeholder page(s): ${scaffold.join(', ')}`);
  assert.ok(!(STRICT_URLS && scaffold.length), `STRICT_URLS=1 but scaffold pages remain: ${scaffold.join(', ')}`);
});

test('every legacy `keep` URL and planned page is built (pending until STRICT_URLS=1)', () => {
  const missing = [...expectedPaths()].filter((p) => !pageExists(p));
  if (missing.length) console.log(`⏳ ${missing.length}/${expectedPaths().size} expected pages not built yet: ${missing.slice(0, 6).join(', ')}${missing.length > 6 ? ', …' : ''}`);
  if (STRICT_URLS) assert.deepEqual(missing, [], 'STRICT_URLS=1: expected pages missing');
  // A redirect/gone source must never also be a page (the page would be unreachable).
  const shadowed = legacyUrls().filter((e) => e.action !== 'keep' && pageExists(e.path)).map((e) => e.path);
  assert.deepEqual(shadowed, [], 'these paths are redirected/gone in legacy-urls.json but also built as pages');
});

test('one <h1>, <html lang>, title ≤ 60, meta description ≤ 160', () => {
  const p = problems();
  for (const page of audited) {
    const body = stripScriptsAndStyles(page.html);
    const h1 = (body.match(/<h1\b/gi) || []).length;
    if (h1 !== 1) p.add(`${page.path}: ${h1} <h1> elements (need exactly 1)`);
    const lang = /<html\b[^>]*\blang="([^"]+)"/i.exec(page.html);
    if (!lang || !lang[1].trim()) p.add(`${page.path}: <html> has no lang attribute`);
    const titles = [...page.html.matchAll(/<title>([\s\S]*?)<\/title>/gi)].map((m) => decode(m[1]).trim());
    if (titles.length !== 1 || !titles[0]) p.add(`${page.path}: needs exactly one non-empty <title> (found ${titles.length})`);
    else if (titles[0].length > 60) p.add(`${page.path}: title is ${titles[0].length} chars (max 60): "${titles[0]}"`);
    const desc = tags(page.html, 'meta').filter((t) => (t.attrs.name || '').toLowerCase() === 'description');
    if (desc.length !== 1 || !desc[0].attrs.content?.trim()) p.add(`${page.path}: needs exactly one non-empty meta description`);
    else if (desc[0].attrs.content.length > 160) p.add(`${page.path}: meta description is ${desc[0].attrs.content.length} chars (max 160)`);
  }
  assert.equal(p.list.length, 0, p.message('Basic on-page problems'));
});

test('canonical: one per page, absolute https://onestepfixit.ae, own path, no trailing slash', () => {
  const p = problems();
  for (const page of audited) {
    if (page.path === '/404') continue;
    const canon = tags(page.html, 'link').filter((t) => (t.attrs.rel || '').toLowerCase() === 'canonical');
    if (canon.length !== 1) { p.add(`${page.path}: ${canon.length} canonical links (need 1)`); continue; }
    const want = page.path === '/' ? `${ORIGIN}/` : ORIGIN + page.path;
    if (canon[0].attrs.href !== want) p.add(`${page.path}: canonical ${canon[0].attrs.href} ≠ ${want}`);
    const og = tags(page.html, 'meta').find((t) => t.attrs.property === 'og:url');
    if (og && og.attrs.content !== want) p.add(`${page.path}: og:url ${og.attrs.content} ≠ canonical ${want}`);
  }
  assert.equal(p.list.length, 0, p.message('Canonical problems'));
});

test('no links/URLs to onestepfixit.com anywhere in the build (.ae is the only origin)', () => {
  const p = problems();
  // URLs only: the mailbox admin@onestepfixit.com is a real address, not a link target.
  const comUrl = /(?:https?:)?\/\/(?:www\.)?onestepfixit\.com\b|(?<![@\w.-])(?:www\.)?onestepfixit\.com\//i;
  for (const f of walk(DIST).filter((x) => /\.(html|xml|txt|json|js|webmanifest)$/.test(x))) {
    const text = readFileSync(f, 'utf8');
    const m = comUrl.exec(text);
    if (m) p.add(`${rel(f)}: "${text.slice(Math.max(0, m.index - 30), m.index + 50).replace(/\s+/g, ' ')}"`);
  }
  assert.equal(p.list.length, 0, p.message('.com references'));
});

test('no noindex/nosnippet/noarchive/nocache except allow-listed pages', () => {
  const p = problems();
  const blocked = /\b(noindex|nosnippet|noarchive|nocache|none|max-snippet\s*:\s*0)\b/i;
  for (const page of all) {
    for (const t of tags(page.html, 'meta')) {
      const name = (t.attrs.name || '').toLowerCase();
      if (!/^(robots|googlebot|bingbot|googlebot-news)$/.test(name)) continue;
      if (blocked.test(t.attrs.content || '') && !isAllowedNoindex(page.path)) {
        p.add(`${page.path}: <meta name="${name}" content="${t.attrs.content}">`);
      }
    }
    if (/\bdata-nosnippet\b/i.test(page.html)) p.add(`${page.path}: uses data-nosnippet`);
  }
  assert.equal(p.list.length, 0, p.message('Indexing blocked on money pages'));
});

test('JSON-LD parses and contains no self-serving AggregateRating/Review', () => {
  const p = problems();
  const banned = new Set(['AggregateRating', 'Review']);
  const walkLd = (node, path, where) => {
    if (Array.isArray(node)) return node.forEach((n, i) => walkLd(n, `${path}[${i}]`, where));
    if (!node || typeof node !== 'object') return;
    const types = [].concat(node['@type'] || []);
    for (const t of types) if (banned.has(t)) p.add(`${where}: ${path} is @type ${t} (no review/rating markup about ourselves)`);
    for (const key of ['aggregateRating', 'review', 'reviews']) if (key in node) p.add(`${where}: ${path}.${key} present`);
    for (const [k, v] of Object.entries(node)) walkLd(v, `${path}.${k}`, where);
  };
  for (const page of all) {
    for (const [i, s] of jsonLd(page.html).entries()) {
      let data;
      try { data = JSON.parse(s.body); } catch (e) { p.add(`${page.path}: JSON-LD #${i + 1} does not parse: ${e.message}`); continue; }
      walkLd(data, '$', page.path);
      for (const u of s.body.match(/https?:\/\/[^\s"'<>\\]+/g) || []) {
        let host = '';
        try { host = new URL(u).hostname; } catch { /* not a URL */ }
        if (host === 'onestepfixit.com' || host === 'www.onestepfixit.com') p.add(`${page.path}: JSON-LD #${i + 1} links to ${u}`);
      }
    }
  }
  assert.equal(p.list.length, 0, p.message('Structured data problems'));
});

test('every internal link resolves to a built page, a static file or a legacy redirect', () => {
  const p = problems();
  const pending = new Set();
  const expected = expectedPaths();
  const redirects = legacyRedirectSources();
  for (const page of all) {
    for (const a of tags(page.html, 'a')) {
      const href = a.attrs.href;
      if (href === undefined) continue;
      if (!href.trim()) { p.add(`${page.path}: empty href`); continue; }
      if (/^(mailto:|tel:|sms:|#|javascript:)/i.test(href)) {
        if (/^javascript:/i.test(href)) p.add(`${page.path}: javascript: link`);
        continue;
      }
      let url;
      try { url = new URL(href, ORIGIN + (page.path === '/' ? '/' : page.path)); } catch { p.add(`${page.path}: bad href ${href}`); continue; }
      if (/^(www\.)?onestepfixit\.ae$/.test(url.hostname) && url.origin !== ORIGIN) { p.add(`${page.path}: non-canonical origin link ${href}`); continue; }
      if (url.origin !== ORIGIN) continue; // external
      const path = decodeURI(url.pathname);
      if (path.startsWith('/api/')) continue; // server endpoints, not pages
      if (path !== '/' && path.endsWith('/')) { p.add(`${page.path}: link with trailing slash ${href}`); continue; }
      if (path.endsWith('.html')) { p.add(`${page.path}: link with .html ${href}`); continue; }
      if (pageExists(path) || staticExists(path) || redirects.has(path)) continue;
      if (expected.has(path) && !STRICT_URLS) { pending.add(path); continue; }
      p.add(`${page.path}: broken link ${href}`);
    }
  }
  if (pending.size) console.log(`⏳ links to ${pending.size} page(s) not built yet: ${[...pending].slice(0, 6).join(', ')}${pending.size > 6 ? ', …' : ''}`);
  assert.equal(p.list.length, 0, p.message('Broken internal links'));
});

test('images: alt + width + height on every <img>, no image file over 400 KB', () => {
  const p = problems();
  for (const page of all) {
    for (const img of tags(page.html, 'img')) {
      const src = img.attrs.src || img.attrs['data-src'] || '(no src)';
      if (!('alt' in img.attrs)) p.add(`${page.path}: <img src="${src}"> has no alt (use alt="" if decorative)`);
      if (!img.attrs.width || !img.attrs.height) p.add(`${page.path}: <img src="${src}"> needs width and height (CLS)`);
    }
  }
  for (const f of walk(DIST).filter((x) => /\.(avif|webp|png|jpe?g|gif|svg)$/i.test(x))) {
    const kb = statSync(f).size / 1024;
    if (kb > 400) p.add(`${rel(f)} is ${kb.toFixed(0)} KB (max 400 KB: optimise it)`);
  }
  assert.equal(p.list.length, 0, p.message('Image problems'));
});

test('sitemap: .ae URLs only, every URL is a built indexable page, no excluded pages, honest lastmod', () => {
  const index = join(DIST, 'sitemap-index.xml');
  assert.ok(existsSync(index), 'dist/sitemap-index.xml missing (@astrojs/sitemap)');
  const p = problems();
  const children = [...readFileSync(index, 'utf8').matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  assert.ok(children.length > 0, 'sitemap index lists no sitemaps');
  const seen = new Set();
  for (const child of children) {
    if (!child.startsWith(`${ORIGIN}/`)) p.add(`sitemap index lists ${child}`);
    const file = join(DIST, new URL(child).pathname.slice(1));
    if (!existsSync(file)) { p.add(`${child} not in dist`); continue; }
    const xml = readFileSync(file, 'utf8');
    for (const m of xml.matchAll(/<url>([\s\S]*?)<\/url>/g)) {
      const loc = /<loc>([^<]+)<\/loc>/.exec(m[1])?.[1] ?? '';
      const lastmod = /<lastmod>([^<]+)<\/lastmod>/.exec(m[1])?.[1];
      if (!loc.startsWith(`${ORIGIN}/`)) { p.add(`sitemap URL not on ${ORIGIN}: ${loc}`); continue; }
      const path = new URL(loc).pathname.replace(/\/$/, '') || '/';
      if (seen.has(path)) p.add(`duplicate sitemap URL ${loc}`);
      seen.add(path);
      if (loc !== (path === '/' ? `${ORIGIN}/` : ORIGIN + path)) p.add(`sitemap URL not canonical form: ${loc}`);
      if (!pageExists(path)) p.add(`sitemap URL has no built page: ${loc}`);
      if (SITEMAP_EXCLUDE.some((re) => re.test(path))) p.add(`excluded page in sitemap: ${loc}`);
      const html = pageExists(path) ? readFileSync(join(DIST, path === '/' ? 'index.html' : `${path.slice(1)}.html`), 'utf8') : '';
      if (/<meta[^>]+name="robots"[^>]+noindex/i.test(html)) p.add(`noindex page in sitemap: ${loc}`);
      if (lastmod !== undefined) {
        const d = new Date(lastmod);
        if (Number.isNaN(d.getTime())) p.add(`${loc}: invalid lastmod ${lastmod}`);
        else if (d.getTime() > Date.now() + 86_400_000) p.add(`${loc}: lastmod in the future ${lastmod}`);
      }
    }
  }
  assert.equal(p.list.length, 0, p.message('Sitemap problems'));
});

test('robots.txt allows search + AI bots, blocks only /api/, points at the sitemap', () => {
  const file = join(DIST, 'robots.txt');
  assert.ok(existsSync(file), 'dist/robots.txt missing');
  const text = readFileSync(file, 'utf8');
  // Consecutive User-agent lines share one group (RFC 9309).
  const groups = new Map();
  let rules = null;
  let lastWasAgent = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    if (!line) continue;
    const i = line.indexOf(':');
    const key = line.slice(0, i).trim().toLowerCase();
    const value = line.slice(i + 1).trim();
    if (key === 'user-agent') {
      if (!lastWasAgent) rules = [];
      groups.set(value.toLowerCase(), rules);
      lastWasAgent = true;
    } else {
      lastWasAgent = false;
      if (rules && (key === 'allow' || key === 'disallow')) rules.push(`${key}: ${value}`);
    }
  }
  const bots = ['*', 'Googlebot', 'Bingbot', 'OAI-SearchBot', 'ChatGPT-User', 'GPTBot', 'Claude-SearchBot', 'Claude-User',
    'ClaudeBot', 'PerplexityBot', 'Perplexity-User', 'Applebot', 'Applebot-Extended', 'Google-Extended', 'Amazonbot', 'DuckAssistBot'];
  for (const bot of bots) {
    const botRules = groups.get(bot.toLowerCase());
    assert.ok(botRules, `robots.txt has no group for ${bot}`);
    assert.ok(botRules.includes('disallow: /api/'), `${bot}: missing Disallow: /api/`);
    assert.ok(!botRules.includes('disallow: /'), `${bot}: Disallow: / blocks the whole site`);
    for (const r of botRules) {
      assert.ok(r === 'allow: /' || r === 'disallow: /api/' || r === 'disallow:', `${bot}: unexpected rule "${r}"`);
    }
  }
  const sitemaps = [...text.matchAll(/^sitemap:\s*(\S+)/gim)].map((m) => m[1]);
  assert.deepEqual(sitemaps, [`${ORIGIN}/sitemap-index.xml`]);
});

test('llms.txt is present and links only to canonical .ae URLs', () => {
  const file = join(DIST, 'llms.txt');
  assert.ok(existsSync(file), 'dist/llms.txt missing');
  const text = readFileSync(file, 'utf8');
  const p = problems();
  const expected = expectedPaths();
  for (const m of text.matchAll(/\]\((https?:\/\/[^)]+)\)/g)) {
    const url = new URL(m[1]);
    if (url.origin !== ORIGIN) { p.add(`non-canonical link ${m[1]}`); continue; }
    const path = url.pathname.replace(/\/$/, '') || '/';
    if (!pageExists(path) && !(expected.has(path) && !STRICT_URLS)) p.add(`link to missing page ${m[1]}`);
  }
  assert.equal(p.list.length, 0, p.message('llms.txt problems'));
});
