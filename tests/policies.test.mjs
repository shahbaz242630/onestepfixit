// Owner priority (2026-12-21): the chat must know everything the site says. Company policies
// live in src/data/policies.json and must reach the chat knowledge, and the same key facts
// (15-day re-fix, 48-hour complaint reply) must be on the built /terms and /refund-policy pages.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readJson } from '../scripts/url-rules.mjs';
import { decode, DIST, stripScriptsAndStyles, stripTags } from './helpers.mjs';

const site = readJson('src/data/site.json');
const kb = readFileSync('server/chat/knowledge.php', 'utf8');
const pageText = (rel) =>
  decode(stripTags(stripScriptsAndStyles(readFileSync(join(DIST, rel), 'utf8')), ' ')).replace(/\s+/g, ' ');

test('chat knowledge carries the policies, office address and TRN', () => {
  assert.match(kb, /^Policies \(same as \/terms and \/refund-policy\)$/m, 'policies section');
  assert.match(kb, /within 15 days because of our work/, '15-day re-fix');
  assert.match(kb, /within 48 hours/, '48-hour complaint reply');
  assert.ok(kb.includes(site.address.building) && kb.includes(site.address.makani), 'office address + Makani');
  assert.ok(kb.includes(`TRN ${site.trn}`), 'TRN');
  assert.ok(kb.includes(site.legalNameAr), 'Arabic legal name');
  for (const p of readJson('src/data/policies.json').items) assert.ok(kb.includes(p.topic), `policy "${p.topic}"`);
  for (const path of ['/areas', '/terms', '/privacy-policy', '/refund-policy', '/ar/terms', '/ar/privacy-policy', '/ar/refund-policy']) {
    assert.ok(kb.includes(path), `page ${path}`);
  }
});

test('legal pages state the same 15-day and 48-hour facts', { skip: !existsSync(DIST) && 'run npm run build first' }, () => {
  const terms = pageText('terms.html');
  const refund = pageText('refund-policy.html');
  for (const [name, text] of [['/terms', terms], ['/refund-policy', refund]]) {
    assert.match(text, /if the same problem comes back within 15 days because of our work, we come back and fix it again at no cost/i, `${name}: 15-day re-fix`);
  }
  for (const [name, text] of [['/terms', terms], ['/refund-policy', refund]]) {
    assert.match(text, /We reply on WhatsApp within 48 hours/, `${name}: 48-hour reply`);
  }
  for (const text of [terms, refund]) assert.match(text, /It covers snags in our own work/, 'project snag scope');
});
