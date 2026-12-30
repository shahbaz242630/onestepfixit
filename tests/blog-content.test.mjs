// Blog content collection checks (source files, no build needed).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';

const DIR = 'src/content/blog';
const files = readdirSync(DIR).filter((f) => f.endsWith('.md'));
const services = JSON.parse(readFileSync('src/data/services.json', 'utf8'));
const legacy = JSON.parse(readFileSync('src/data/legacy-urls.json', 'utf8'));

function parse(file) {
  const text = readFileSync(join(DIR, file), 'utf8');
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  assert.ok(m, `${file}: missing frontmatter`);
  const data = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^(\w+):\s*(.*)$/);
    assert.ok(kv, `${file}: unexpected frontmatter line "${line}"`);
    const v = kv[2];
    data[kv[1]] = /^["[]|^-?\d+(\.\d+)?$|^(true|false)$/.test(v) ? JSON.parse(v) : v;
  }
  return { data, body: m[2], text };
}
const posts = files.map((f) => ({ file: f, slug: f.replace(/\.md$/, ''), ...parse(f) }));

// Posts with charts keep their text in src/components/guides/<slug>.astro: same claim rules.
const GUIDES = 'src/components/guides';
const guides = readdirSync(GUIDES)
  .filter((f) => posts.some((p) => `${p.slug}.astro` === f))
  .map((f) => ({ file: `${GUIDES}/${f}`, slug: f.replace(/\.astro$/, ''), text: readFileSync(join(GUIDES, f), 'utf8') }));

// 86 migrated. Retired with a 301: the insulation post (2026-12-20, service dropped by the owner) → /roof-waterproofing/details,
// the AMC Silver/Gold/Platinum packages post (2026-12-21, packages + discounts not true) and the 12 other
// annual-maintenance-contract posts (2026-12-21, owner dropped the AMC offer) → /, and post 65, an exact duplicate
// of post 64 (2026-12-21) → post 64. 2026-12-22 (owner): 17 weak or off-topic posts → cost guides, service page or /blogs; also 2 posts with invented project stories and the cleaning guide.
// 2026-12-30: 3 old roof and rain posts → roof cost guide.
test('all 46 kept migrated posts exist', () => {
  assert.equal(posts.filter((p) => p.data.legacyId !== undefined).length, 46);
});

test('every legacy blog URL has a post with the exact same slug', () => {
  const nonBlog = new Set(['/', '/about-us', '/contact-us', '/reviews', '/blogs']);
  const isService = (p) => services.some((s) => p.startsWith(`/${s.slug}/`));
  const blogPaths = legacy.filter((u) => u.action === 'keep' && !nonBlog.has(u.path) && !isService(u.path)).map((u) => u.path);
  assert.ok(blogPaths.length >= 46, `expected ≥ 46 legacy blog URLs, got ${blogPaths.length}`);
  const missing = blogPaths.filter((p) => !existsSync(join(DIR, `${p.slice(1)}.md`)));
  assert.deepEqual(missing, []);
});

test('frontmatter is valid', () => {
  const serviceSlugs = new Set(services.map((s) => s.slug));
  const ids = new Set();
  for (const { file, data } of posts) {
    assert.ok(typeof data.title === 'string' && data.title.trim(), `${file}: empty title`);
    assert.ok(typeof data.metaTitle === 'string' && data.metaTitle.trim() && data.metaTitle.length <= 70, `${file}: metaTitle missing or > 70`);
    assert.ok(typeof data.description === 'string' && data.description.trim(), `${file}: empty description`);
    assert.ok(data.description.length <= 170, `${file}: description ${data.description.length} > 170`);
    assert.ok(!Number.isNaN(Date.parse(data.pubDate)), `${file}: bad pubDate`);
    if (data.updatedDate) assert.ok(Date.parse(data.updatedDate) > Date.parse(data.pubDate), `${file}: updatedDate not after pubDate`);
    // migrated posts carry their old id; new posts (after launch, 2026-12-22) have none
    if (data.legacyId === undefined) assert.ok(Date.parse(data.pubDate) >= Date.parse('2026-12-22'), `${file}: legacyId missing`);
    else {
      assert.ok(Number.isInteger(data.legacyId) && !ids.has(data.legacyId), `${file}: legacyId invalid or duplicate`);
      ids.add(data.legacyId);
    }
    for (const s of data.relatedServices ?? []) assert.ok(serviceSlugs.has(s), `${file}: unknown service ${s}`);
    if (data.image) {
      const img = resolve(DIR, data.image);
      assert.ok(existsSync(img), `${file}: image ${data.image} not found`);
      assert.ok(statSync(img).size <= 200 * 1024, `${file}: image larger than 200 KB`);
      assert.ok(data.imageAlt?.trim(), `${file}: image without imageAlt`);
    }
  }
});

test('bodies are clean Markdown: no H1, no leftover HTML', () => {
  for (const { file, body } of posts) {
    assert.doesNotMatch(body, /^# /m, `${file}: H1 in body (template renders the H1)`);
    assert.doesNotMatch(body, /<\/?(p|div|span|br|h[1-6]|strong|ul|li|a)\b[^>]*>/i, `${file}: raw HTML left`);
    assert.doesNotMatch(body, /style="/i, `${file}: inline style`);
  }
});

test('no links to onestepfixit.com (or absolute links to our own .ae site)', () => {
  for (const { file, text } of posts) {
    assert.doesNotMatch(text, /https?:\/\/(www\.)?onestepfixit\.(com|ae)/i, `${file}: absolute link to our own domain`);
  }
});

test('internal links point to pages that exist in the new site', () => {
  const blogSlugs = new Set(posts.map((p) => p.slug));
  const ok = (path) =>
    ['/', '/about-us', '/contact-us', '/reviews', '/blogs'].includes(path) ||
    blogSlugs.has(path.slice(1)) ||
    services.some((s) => (s.hasDetailsPage && path === `/${s.slug}/details`) || path === `/${s.slug}/checkout/1`);
  for (const { file, body } of posts) {
    for (const [, href] of body.matchAll(/\]\((\/[^)\s]*)\)/g)) {
      assert.ok(ok(href.replace(/[?#].*$/, '')), `${file}: internal link to unknown page ${href}`);
    }
  }
});

test('no mojibake / encoding errors', () => {
  for (const { file, text } of posts) {
    assert.doesNotMatch(text, /â€|Ã|Â|\uFFFD/, `${file}: mojibake`);
  }
});

// The owner confirmed these claims are not true for the business (2026-12-20/21): no 24/7 or
// round-the-clock service (emergency call-outs run 05:00–23:00), no 90-minute response (it is
// 1–3 hours within Dubai), no guarantees, no "certified"/"licensed"/"insured" quality claims,
// no discounts or tiered Silver/Gold/Platinum packages, no "100% satisfaction".
// Plain "licence" (the DET trade licence) and "unlicensed" (advice) do not match.
const BLOG_CLAIMS = [
  /\b24\s*\/\s*7\b/i,
  /\b24\s*x\s*7\b/i,
  /\bround[- ]the[- ]clock\b/i,
  /\b90[- ]?min(ute)?s?\b/i,
  /\bwithin 90\b/i,
  /\bguarantee(s|d|ing)?\b/i,
  /\bcertified\b/i,
  /\blicensed\b/i,
  /\b(fully )?insured\b/i,
  /\bdiscount(s|ed)?\b/i,
  /\b\d+\s*% off\b/i,
  /\b100\s*% (customer )?satisfaction\b/i,
  /\b(silver|gold|platinum) (package|plan|option|tier)s?\b/i,
  /\bsilver, gold,? and platinum\b/i,
];

test('no untrue claims in blog posts (24/7, 90-minute, guarantees, certified, licensed, insured, discounts, packages)', () => {
  const found = [];
  for (const { file, text } of [...posts, ...guides]) {
    for (const re of BLOG_CLAIMS) {
      const m = text.match(new RegExp(`.{0,50}${re.source}.{0,30}`, 'i'));
      if (m) found.push(`${file}: "${m[0].trim()}"`);
    }
  }
  assert.deepEqual(found, [], `untrue claims in blog posts:\n${found.join('\n')}`);
});

test('chart guides: rendered instead of the Markdown note, prices from the data file, shown incl. VAT', { skip: !existsSync('dist') && 'run npm run build first' }, () => {
  assert.ok(guides.length >= 1);
  for (const { file, slug, text } of guides) {
    const html = readFileSync(join('dist', `${slug}.html`), 'utf8');
    assert.doesNotMatch(html, /src\/components\/guides/, `${slug}: placeholder note published`);
    // JSX drops the space at a line break next to a tag or {value}: "toAED 630", "945per m²"
    const prose = html.slice(html.indexOf('class="prose post"'), html.indexOf('<aside')).replace(/<\/?(strong|a)\b[^>]*>/g, '');
    assert.doesNotMatch(prose, /[a-z]AED|\bto\d|\d(per|for|to|on|and|in)\b/, `${slug}: missing space around a price`);
    assert.doesNotMatch(html, /[a-z]<a href|<\/a>[a-z]/, `${slug}: missing space around a link`);
    assert.doesNotMatch(text, /AED \d/, `${file}: typed price, use renovation-costs.json or pricing.json`);
  }
  const { villas } = JSON.parse(readFileSync('src/data/renovation-costs.json', 'utf8'));
  const html = readFileSync(join('dist', 'how-much-does-it-cost-to-renovate-a-villa-in-dubai-full-home-renovation-in-dubai.html'), 'utf8');
  for (const n of [...villas.threeBed.basic, ...villas.fiveBed.basic]) {
    assert.ok(html.includes(((n * 105) / 100).toLocaleString('en-US')), `missing price incl. VAT for ${n}`);
  }
});

test('no redirect hides a page that exists', { skip: !existsSync('dist') && 'run npm run build first' }, () => {
  const hidden = legacy.filter((u) => u.action !== 'keep' && existsSync(join('dist', `${u.path.slice(1)}.html`))).map((u) => u.path);
  assert.deepEqual(hidden, []);
});

// 2026-12-22: old posts told invented client stories and contradicted our real prices (owner).
test('old posts tell no project stories and type no prices (prices live in the guides)', () => {
  for (const { file, body } of posts) {
    assert.doesNotMatch(body, /real[- ]life|case study|one of our recent projects/i, `${file}: project story, only real owner-confirmed jobs`);
    assert.doesNotMatch(body, /AED\s?\d/, `${file}: typed price`);
  }
});

// 2026-12-22, owner: no smart home installs, no garden care, no pest control, outside designers are partners.
test('old posts and the garden page claim only what the owner confirmed', () => {
  const never = [
    [/local (base )?SEO/i, 'SEO filler'],
    [/\b(we|our)\b[^.\n]*\b(install|offer|provide|integrate)[^.\n]*\b(smart home|smart technology|home automation|smart thermostat)/i, 'we do not install smart home systems', /don[’']t install/],
    [/\b(our|we)\b[^.\n]*\b(garden maintenance|mowing|pest control)/i, 'no garden care or pest control', /don[’']t offer/],
    [/\bour (architects|designers|engineers|design team)\b/i, 'designers are outside partners'],
    [/\bour\b[^.\n]*\bon time\b|on-time project completion|on time(,| and) within budget/i, 'on-time / in-budget promise'],
  ];
  const garden = readFileSync(new URL('../src/data/service-content/garden-works.json', import.meta.url), 'utf8');
  for (const { file, body } of [...posts, { file: 'garden-works.json', body: garden }]) {
    for (const [re, why, unless] of never) {
      const hit = body.split(/(?<=[.\n])/).find((s) => re.test(s) && !unless?.test(s));
      assert.equal(hit, undefined, `${file}: ${why}`);
    }
  }
});
