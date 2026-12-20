// SEO round-2 audit (2026-12-20):
// - The emergency booking page is the only emergency page (no /details page;
//   /emergency/details 301s to it). It must be linked from every page (footer)
//   and from the homepage, and be listed in the sitemap — it was orphaned.
// - BlogPosting author/publisher carry name + url inline (Google Article docs:
//   author.name and author.url are recommended), not only an @id reference.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DIST, pages, problems } from './helpers.mjs';

const EMERGENCY = '/emergency/checkout/1';

const jsonLd = (html) =>
  [...html.matchAll(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)].flatMap((m) => {
    const j = JSON.parse(m[1]);
    return j['@graph'] || (Array.isArray(j) ? j : [j]);
  });

test('emergency booking page is linked from every page and the homepage body', () => {
  const p = problems();
  const all = pages();
  for (const page of all) {
    if (page.path === EMERGENCY) continue;
    if (!page.html.includes(`href="${EMERGENCY}"`)) p.add(`${page.path}: no link to ${EMERGENCY}`);
  }
  const home = all.find((x) => x.path === '/');
  const main = home.html.split('<footer')[0];
  assert.ok(main.includes(`href="${EMERGENCY}"`), 'homepage body should link to the emergency booking page');
  assert.equal(p.list.length, 0, p.message('emergency page not linked'));
});

test('emergency booking page is in the sitemap', () => {
  const xml = readFileSync(join(DIST, 'sitemap-0.xml'), 'utf8');
  assert.ok(xml.includes(`<loc>https://onestepfixit.ae${EMERGENCY}</loc>`), `${EMERGENCY} missing from sitemap`);
});

test('BlogPosting author and publisher have a name and url inline', () => {
  const p = problems();
  let checked = 0;
  for (const page of pages()) {
    for (const o of jsonLd(page.html).filter((x) => x['@type'] === 'BlogPosting')) {
      checked++;
      for (const k of ['author', 'publisher']) {
        const v = o[k];
        if (!v?.name || !v?.url?.startsWith('https://onestepfixit.ae/')) p.add(`${page.path}: ${k} needs name + .ae url`);
      }
    }
  }
  assert.ok(checked >= 50, `expected the blog posts, checked ${checked}`);
  assert.equal(p.list.length, 0, p.message('BlogPosting author/publisher'));
});
