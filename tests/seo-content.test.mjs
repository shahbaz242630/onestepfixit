// Content-level SEO/GEO checks on the built site (dist/), complementing
// seo-audit.test.mjs: unique, useful meta descriptions; social tags that agree
// with the canonical; hreflang exactly as the language config says; and no
// unverified service claims (SEO_GEO_HANDOFF §5, owner decision 2026-12-20).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ORIGIN } from '../scripts/url-rules.mjs';
import { DIST, decode, pages, problems, stripScriptsAndStyles, tags } from './helpers.mjs';
import { routing } from '../scripts/i18n-routing.mjs';

const all = pages();
// Unicode letters/digits, so Arabic pages (/ar/...) are compared on their real text
const norm = (s) => decode(s).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const metaName = (html, name) => tags(html, 'meta').find((t) => t.attrs.name === name)?.attrs.content;
const metaProp = (html, prop) => tags(html, 'meta').find((t) => t.attrs.property === prop)?.attrs.content;
/** Remove tags (and comments), repeating until stable (no tag rebuilt from fragments). */
function stripTags(s, sep = '') {
  let prev;
  do {
    prev = s;
    s = s.replace(/<[^>]*>/g, sep);
  } while (s !== prev);
  return s.replace(/[<>]/g, sep);
}

const titleOf = (html) => decode(html.match(/<title>([\s\S]*?)<\/title>/)?.[1] ?? '');
const h1Of = (html) => decode(stripTags(html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/)?.[1] ?? ''));

test('meta descriptions are unique and do more than repeat the title or H1', () => {
  const p = problems();
  const seen = new Map();
  for (const page of all) {
    const d = metaName(page.html, 'description');
    if (!d) continue; // presence is enforced in seo-audit.test.mjs
    if (norm(d) === norm(titleOf(page.html)) || norm(d) === norm(h1Of(page.html))) {
      p.add(`${page.path}: meta description only repeats the title/H1`);
    }
    const key = norm(d);
    if (seen.has(key)) p.add(`${page.path}: same meta description as ${seen.get(key)}`);
    else seen.set(key, page.path);
  }
  assert.equal(p.list.length, 0, p.message('meta description problems'));
});

test('Open Graph + Twitter tags present and agree with the canonical', () => {
  const p = problems();
  for (const page of all) {
    const canonical = tags(page.html, 'link').find((t) => t.attrs.rel === 'canonical')?.attrs.href;
    for (const prop of ['og:type', 'og:title', 'og:description', 'og:url', 'og:image', 'og:site_name']) {
      if (!metaProp(page.html, prop)) p.add(`${page.path}: missing ${prop}`);
    }
    for (const name of ['twitter:card', 'twitter:title', 'twitter:description', 'twitter:image']) {
      if (!metaName(page.html, name)) p.add(`${page.path}: missing ${name}`);
    }
    if (canonical && metaProp(page.html, 'og:url') !== canonical) p.add(`${page.path}: og:url ≠ canonical`);
    if (metaProp(page.html, 'og:description') !== metaName(page.html, 'description')) p.add(`${page.path}: og:description ≠ meta description`);
    const img = metaProp(page.html, 'og:image');
    if (img) {
      if (!img.startsWith(`${ORIGIN}/`)) p.add(`${page.path}: og:image must be an absolute ${ORIGIN} URL: ${img}`);
      else if (!existsSync(join(DIST, ...new URL(img).pathname.slice(1).split('/')))) p.add(`${page.path}: og:image file missing: ${img}`);
    }
  }
  assert.equal(p.list.length, 0, p.message('social tag problems'));
});

test('hreflang <link>s only where the language config says (src/i18n/routing.mjs), self-referencing and reciprocal', () => {
  const r = routing();
  const p = problems();
  for (const page of all) {
    const links = tags(page.html, 'link').filter((t) => t.attrs.rel === 'alternate' && t.attrs.hreflang);
    const have = links.map((t) => `${t.attrs.hreflang} ${t.attrs.href}`).sort();
    const want = r.alternatesOf(page.path).map((a) => `${a.hreflang} ${a.path === '/' ? `${ORIGIN}/` : `${ORIGIN}${a.path}`}`).sort();
    if (JSON.stringify(have) !== JSON.stringify(want)) p.add(`${page.path}: hreflang ${have.join(', ') || '(none)'} ≠ ${want.join(', ') || '(none)'}`);
    // self-referencing: a page with alternates lists itself
    if (want.length && !links.some((t) => t.attrs.href === tags(page.html, 'link').find((c) => c.attrs.rel === 'canonical')?.attrs.href)) {
      p.add(`${page.path}: alternates do not include the page itself`);
    }
  }
  assert.equal(p.list.length, 0, p.message('hreflang problems'));
});

// The owner confirmed these claims are not true for the business (2026-12-20).
// Never on service, booking, company or legal pages, nor in what the chat
// assistant is told. Migrated blog posts are not checked here: they are being
// consolidated after launch (SEO_GEO_HANDOFF §8, "strip unverified claims").
// Owner-confirmed exceptions (2026-12-20, documented in REVIEW_NOTES_1 / src/data/home-faq.json):
// a 6-month warranty after handover (in the quote terms) and the DET trade licence. Only these
// exact phrases are allowed; any other warranty/guarantee/licence wording still fails.
const CONFIRMED = [
  'Do you give a warranty?',
  'gives a 6-month warranty after handover',
  'Are you licensed?',
  'Its licensed activities include',
];
const withoutConfirmed = (t) => CONFIRMED.reduce((acc, phrase) => acc.split(phrase).join(' '), t);
const CLAIMS = /\b(warrant(y|ies|ied)|guarantee[ds]?|certified|licensed|fully insured|satisfaction guaranteed|100% satisfaction)\b/i;
const isBlogPost = (html) => /"@type":"BlogPosting"/.test(html);

test('no unverified service claims (warranty, guarantee, certified, licensed, insured)', () => {
  const p = problems();
  for (const page of all) {
    if (isBlogPost(page.html)) continue;
    const text = withoutConfirmed(decode(stripTags(stripScriptsAndStyles(page.html), ' ')).replace(/\s+/g, ' '));
    const m = text.match(new RegExp(`.{0,60}${CLAIMS.source}.{0,30}`, 'i'));
    if (m) p.add(`${page.path}: "${m[0].trim()}"`);
  }
  // The chat assistant's facts (generated from src/data) must not carry them either;
  // its rules section mentions the words only to forbid them, so check facts only.
  const kb = readFileSync('server/chat/knowledge.php', 'utf8');
  const at = kb.search(/^Business knowledge$/m);
  assert.ok(at > 0, 'server/chat/knowledge.php: "Business knowledge" section not found');
  const facts = withoutConfirmed(kb.slice(at));
  const km = facts.match(new RegExp(`.{0,60}${CLAIMS.source}.{0,30}`, 'i'));
  if (km) p.add(`server/chat/knowledge.php (business knowledge): "${km[0].trim()}"`);
  assert.equal(p.list.length, 0, p.message('unverified claims in visible copy'));
});
