// Price calculation (browser side). The PHP twin (server/tests/test_pricing.php)
// runs the same case table, so a mismatch between the price shown and the price
// charged fails one of the two suites.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { quote, quoteWith, PricingError, PRICING, formatAed, vatOf } from '../src/lib/pricing.ts';

const { cases } = JSON.parse(readFileSync(new URL('./fixtures/pricing-cases.json', import.meta.url), 'utf8'));
const services = JSON.parse(readFileSync(new URL('../src/data/services.json', import.meta.url), 'utf8'));

for (const c of cases) {
  test(`pricing: ${c.name}`, () => {
    if (c.expectError) {
      assert.throws(
        () => quote(c.service, c.selections),
        (err) => err instanceof PricingError && err.code === c.expectError,
      );
      return;
    }
    const q = quote(c.service, c.selections);
    assert.equal(q.mode, c.expect.mode);
    assert.equal(q.subtotalFils, c.expect.subtotalFils, 'subtotal');
    assert.equal(q.vatFils, c.expect.vatFils, 'vat');
    assert.equal(q.totalFils, c.expect.totalFils, 'total');
    assert.equal(q.totalFils, q.subtotalFils + q.vatFils);
    assert.equal(q.lines.reduce((s, l) => s + l.amountFils, 0), q.subtotalFils);
    if (c.expect.lines) {
      assert.deepEqual(q.lines.map((l) => [l.label, l.amountFils]), c.expect.lines);
    }
  });
}

test('pricing.json covers exactly the services in services.json, same mode', () => {
  const slugs = services.map((s) => s.slug).sort();
  assert.deepEqual(Object.keys(PRICING.services).sort(), slugs);
  for (const s of services) assert.equal(PRICING.services[s.slug].mode, s.mode, s.slug);
});

test('pricing.json: every bookable service prices its defaults', () => {
  for (const [slug, svc] of Object.entries(PRICING.services)) {
    const q = quote(slug, {});
    if (svc.mode === 'quote') assert.equal(q.mode, 'quote', slug);
    else if (q.mode === 'book') assert.ok(q.totalFils > 0, slug);
  }
});

test('pricing.json: all amounts are whole positive fils', () => {
  const walk = (v, path) => {
    if (Array.isArray(v)) return v.forEach((x, i) => walk(x, `${path}[${i}]`));
    if (v && typeof v === 'object') {
      for (const [k, x] of Object.entries(v)) {
        if (/Fils$/.test(k) && typeof x === 'number') assert.ok(Number.isInteger(x) && x >= 0, `${path}.${k}`);
        walk(x, `${path}.${k}`);
      }
    }
  };
  walk(PRICING, 'pricing');
});

test('every option every field can take still prices (exhaustive sweep)', () => {
  for (const [slug, svc] of Object.entries(PRICING.services)) {
    const combos = [{}];
    for (const f of svc.fields) {
      const vals = f.type === 'choice' ? f.options.map((o) => o.value)
        : f.type === 'bool' ? ['0', '1']
        : [...new Set([f.min, f.max, ...(f.presets ?? [])])].map(String);
      const next = [];
      for (const c of combos) for (const v of vals) next.push({ ...c, [f.name]: v });
      combos.splice(0, combos.length, ...next);
    }
    for (const sel of combos) {
      const q = quote(slug, sel);
      if (q.mode === 'book') assert.ok(q.totalFils > 0 && q.lines.length > 0, `${slug} ${JSON.stringify(sel)}`);
    }
  }
});

test('VAT rounds half up', () => {
  assert.equal(vatOf(10, 500), 1); // 0.5 fils → 1
  assert.equal(vatOf(9, 500), 0); // 0.45 → 0
  assert.equal(vatOf(25000, 500), 1250);
});

test('formatAed', () => {
  assert.equal(formatAed(0), '0.00');
  assert.equal(formatAed(26250), '262.50');
  assert.equal(formatAed(1333500), '13,335.00');
});

test('quoteWith rejects a broken price table instead of charging 0', () => {
  const broken = structuredClone(PRICING);
  broken.services['emergency'].lines[0].amountFils = -5;
  assert.throws(() => quoteWith(broken, 'emergency', {}), (e) => e.code === 'config');
  broken.services['emergency'].lines = [];
  assert.throws(() => quoteWith(broken, 'emergency', {}), (e) => e.code === 'config');
});
