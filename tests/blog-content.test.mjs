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

// 86 migrated; the insulation post was retired 2026-12-20 (service dropped by the owner) and 301s to /roof-waterproofing/details.
test('all 85 kept migrated posts exist', () => {
  assert.equal(posts.length, 85);
});

test('every legacy blog URL has a post with the exact same slug', () => {
  const nonBlog = new Set(['/', '/about-us', '/contact-us', '/reviews', '/blogs']);
  const isService = (p) => services.some((s) => p.startsWith(`/${s.slug}/`));
  const blogPaths = legacy.filter((u) => u.action === 'keep' && !nonBlog.has(u.path) && !isService(u.path)).map((u) => u.path);
  assert.ok(blogPaths.length >= 85, `expected ≥ 85 legacy blog URLs, got ${blogPaths.length}`);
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
    assert.ok(Number.isInteger(data.legacyId) && !ids.has(data.legacyId), `${file}: legacyId missing or duplicate`);
    ids.add(data.legacyId);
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
