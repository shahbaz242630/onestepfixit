// The reviews strip shows every Google review verbatim (owner rule 2026-12-20: all reviews,
// good or bad). These checks stop a badly-entered review from reaching the site.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const data = JSON.parse(readFileSync(new URL('../src/data/google-reviews.json', import.meta.url), 'utf8'));

test('every review has a valid Google id, a name, a 1–5 rating and text (or none)', () => {
  assert.ok(data.reviews.length > 0);
  for (const r of data.reviews) {
    assert.match(r.id, /^[A-Za-z0-9_-]+={0,2}$/, `${r.name}: id`);
    const bytes = Buffer.from(r.id, 'base64');
    assert.equal(bytes.length, 2 + bytes[1] + 2, `${r.name}: id does not decode like a Google review id`);
    assert.ok(r.name && r.name.trim() === r.name, `${r.id}: name`);
    assert.ok(Number.isInteger(r.rating) && r.rating >= 1 && r.rating <= 5, `${r.name}: rating`);
    assert.equal(typeof r.text, 'string', `${r.name}: text`);
  }
});

test('no review is listed twice', () => {
  const ids = data.reviews.map((r) => r.id);
  assert.equal(new Set(ids).size, ids.length);
});

test('homepage shows the reviews strip with one direct Google link per review and no review schema', () => {
  const html = readFileSync(new URL('../dist/index.html', import.meta.url), 'utf8');
  for (const r of data.reviews) {
    assert.ok(html.includes(`1s${r.id}!2m1!1s0x0:0xe220f58120410e6c`), `${r.name}: direct review link missing`);
  }
  assert.ok(!/"@type"\s*:\s*"(Review|AggregateRating)"/.test(html), 'no Review/AggregateRating schema (self-serving)');
});
