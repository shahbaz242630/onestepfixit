// Owner-confirmed facts (2026-12-20): Google Business Profile link + legal name.
// - Review links on /reviews and / point at the business's own GBP.
// - JSON-LD Organization/business carry legalName and list the GBP in sameAs.
// - Unconfirmed service claims ("ownerConfirm") were declared untrue by the owner
//   and must never come back into the data files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { readJson } from '../scripts/url-rules.mjs';
import { pages, tags } from './helpers.mjs';

const site = readJson('src/data/site.json');

test('site.json has the owner-supplied GBP URL and legal name', () => {
  assert.match(site.googleBusinessProfile, /^https:\/\/www\.google\.com\/maps\?cid=\d+$/);
  assert.equal(site.legalName, 'One Step Fix It Technical Services LLC');
});

test('review pages link to the Google Business Profile', () => {
  for (const path of ['/', '/reviews']) {
    const page = pages().find((p) => p.path === path);
    assert.ok(page, `${path} built`);
    const hrefs = tags(page.html, 'a').map((a) => (a.attrs.href || '').replace(/&amp;/g, '&'));
    assert.ok(hrefs.includes(site.googleBusinessProfile), `${path}: no link to the GBP`);
  }
});

test('home JSON-LD has legalName and GBP in sameAs', () => {
  const page = pages().find((p) => p.path === '/');
  const blocks = [...page.html.matchAll(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)].flatMap(
    (m) => {
      const j = JSON.parse(m[1]);
      return j['@graph'] || (Array.isArray(j) ? j : [j]);
    },
  );
  const biz = blocks.filter((b) => ['Organization', 'HomeAndConstructionBusiness'].includes(b['@type']));
  assert.ok(biz.length >= 1, 'business/organization JSON-LD present');
  for (const b of biz) {
    assert.equal(b.legalName, site.legalName, `${b['@type']} legalName`);
    assert.ok(b.sameAs.includes(site.googleBusinessProfile), `${b['@type']} sameAs includes GBP`);
  }
});

test('no Silver/Gold/Platinum packages or package discounts (owner: not true)', () => {
  const bad = /\b(silver|platinum)\b|\bgold (package|plan|option)|package holders?|discounts? (on|for) (additional|other) services/i;
  const found = [];
  for (const page of pages().filter((p) => !p.path.startsWith('/blog') && p.html.includes('<h1'))) {
    const isBlogPost = /"@type":"BlogPosting"/.test(page.html);
    if (!isBlogPost && bad.test(page.html)) found.push(page.path);
  }
  if (bad.test(fs.readFileSync('server/chat/knowledge.php', 'utf8'))) found.push('server/chat/knowledge.php');
  assert.deepEqual(found, []);
});

test('no unconfirmed service claims in service-content data', () => {
  const dir = 'src/data/service-content';
  for (const f of fs.readdirSync(dir)) {
    const j = JSON.parse(fs.readFileSync(`${dir}/${f}`, 'utf8'));
    assert.equal(j.ownerConfirm, undefined, `${f}: ownerConfirm claims were declared untrue by the owner`);
  }
});

// Owner 2026-12-21: "drop the AMC part, we want to move away from AMC". No annual maintenance
// contract offer, page, link or mention anywhere on the built site, chat knowledge or llms.txt.
test('no annual maintenance contract (AMC) anywhere (owner: dropped)', () => {
  const bad = /annual[\s-]+maintenance[\s-]+contract|maintenance[\s-]+contracts?\b|\bAMCs?\b|\b(maintenance|custom(i[sz]ed|i[sz]able)?|affordable)\s+(plans?|packages?)\b/i;
  const found = pages().filter((p) => bad.test(p.html)).map((p) => p.path);
  for (const f of ['server/chat/knowledge.php', 'public/llms.txt']) if (bad.test(fs.readFileSync(f, 'utf8'))) found.push(f);
  for (const f of fs.readdirSync('src/content/blog')) {
    if (bad.test(fs.readFileSync(`src/content/blog/${f}`, 'utf8'))) found.push(`src/content/blog/${f}`);
  }
  assert.deepEqual(found, []);
});
