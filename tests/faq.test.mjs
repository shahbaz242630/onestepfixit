// FAQ sections (homepage + every service page): native <details> dropdowns whose
// answers are always in the HTML, and FAQPage JSON-LD that matches the visible
// questions and answers word for word (Google structured-data policies; Bing uses it).
// Research + owner decisions: docs/research/faq-*.md, REVIEW_NOTES_1 B17, REVIEW_NOTES_2.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decode, jsonLd, pages, problems } from './helpers.mjs';

const all = pages();
// Test-only reader of our own build output: remove tags, repeating until stable
// (no tag rebuilt from fragments), then drop any stray angle brackets.
function stripTags(s, sep = '') {
  let prev;
  do {
    prev = s;
    s = s.replace(/<[^>]*>/g, sep);
  } while (s !== prev);
  return s.replace(/[<>]/g, sep);
}
const text = (s) => decode(stripTags(s)).replace(/\s+/g, ' ').trim();

function visibleFaq(html) {
  const qs = [...html.matchAll(/<(h3|h4)\b[^>]*class="faq__q[^"]*"[^>]*>([\s\S]*?)<\/\1>/g)].map((m) => text(m[2]));
  const as = [...html.matchAll(/<p\b[^>]*class="faq__a[^"]*"[^>]*>([\s\S]*?)<\/p>/g)].map((m) => text(m[1]));
  return { qs, as };
}

function faqLd(html) {
  for (const s of jsonLd(html)) {
    let data;
    try {
      data = JSON.parse(s.body);
    } catch {
      continue;
    }
    for (const node of Array.isArray(data) ? data : [data]) {
      if (node['@type'] === 'FAQPage') return node;
    }
  }
  return null;
}

const faqPages = all.filter((p) => p.html.includes('class="faq'));
const servicePages = all.filter((p) => /^\/[a-z0-9-]+\/details$/.test(p.path));

test('every service page has an FAQ', () => {
  assert.ok(servicePages.length >= 12, `expected 12 service pages, found ${servicePages.length}`);
  const p = problems();
  for (const page of servicePages) if (!page.html.includes('class="faq')) p.add(page.path);
  assert.equal(p.list.length, 0, p.message('service pages without an FAQ'));
});

test('FAQs are native dropdowns with every answer in the HTML, first two open', () => {
  const p = problems();
  for (const page of faqPages) {
    const items = [...page.html.matchAll(/<details\b[^>]*class="faq__item"[^>]*>/g)].map((m) => m[0]);
    const { qs, as } = visibleFaq(page.html);
    if (items.length === 0) p.add(`${page.path}: FAQ is not a <details> dropdown`);
    if (qs.length !== as.length || qs.length !== items.length) p.add(`${page.path}: ${items.length} items, ${qs.length} questions, ${as.length} answers`);
    const open = items.map((t) => /\sopen(\s|>|=)/.test(t));
    if (!(open[0] && open[1]) || open.slice(2).some(Boolean)) p.add(`${page.path}: open pattern ${open.join(',')}`);
    if (as.some((a) => a.length < 20)) p.add(`${page.path}: an answer is empty or too short`);
  }
  assert.equal(p.list.length, 0, p.message('FAQ markup problems'));
});

test('FAQPage JSON-LD matches the visible FAQ word for word', () => {
  const p = problems();
  for (const page of faqPages) {
    const ld = faqLd(page.html);
    if (!ld) {
      p.add(`${page.path}: no FAQPage JSON-LD`);
      continue;
    }
    const { qs, as } = visibleFaq(page.html);
    const ldQs = ld.mainEntity.map((e) => e.name.replace(/\s+/g, ' ').trim());
    const ldAs = ld.mainEntity.map((e) => e.acceptedAnswer.text.replace(/\s+/g, ' ').trim());
    if (JSON.stringify(ldQs) !== JSON.stringify(qs)) p.add(`${page.path}: questions differ from schema`);
    if (JSON.stringify(ldAs) !== JSON.stringify(as)) p.add(`${page.path}: answers differ from schema`);
  }
  assert.equal(p.list.length, 0, p.message('FAQPage schema mismatches'));
});

// Prices written into FAQ answers must be the page's own price-table prices, so an
// answer can never go stale when src/data/pricing.json changes.
test('every AED price in a service FAQ appears in that page’s price table', () => {
  const p = problems();
  const amounts = (s) => [...s.matchAll(/AED\s*([\d,]+(?:\.\d+)?)/g)].map((m) => m[1].replace(/,/g, ''));
  for (const page of servicePages) {
    const tables = [...page.html.matchAll(/<table\b[\s\S]*?<\/table>/g)].map((m) => decode(stripTags(m[0], ' '))).join(' '); // cells apart, so 850 | 1-bedroom never reads as 8501
    const inTable = new Set(amounts(tables));
    for (const a of visibleFaq(page.html).as) {
      for (const n of amounts(a)) if (!inTable.has(n)) p.add(`${page.path}: AED ${n} is not in the price table`);
    }
  }
  assert.equal(p.list.length, 0, p.message('FAQ prices that do not match the price table'));
});

test('questions on one page are unique', () => {
  const p = problems();
  for (const page of faqPages) {
    const { qs } = visibleFaq(page.html);
    const dupes = qs.filter((q, i) => qs.indexOf(q) !== i);
    if (dupes.length) p.add(`${page.path}: ${dupes.join(' | ')}`);
  }
  assert.equal(p.list.length, 0, p.message('duplicate FAQ questions'));
});
