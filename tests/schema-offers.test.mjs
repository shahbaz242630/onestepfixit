// Service JSON-LD Offer must match what the visitor sees (Google: structured data
// must describe visible content). Bookable services carry an Offer whose minPrice
// appears in the page's price table; quote-first services carry no Offer.
// Also: no invented GeoCoordinates for this service-area business.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readJson } from '../scripts/url-rules.mjs';
import { fromPriceFils, inclFils } from '../scripts/gen-llms.mjs';
import { pages, problems } from './helpers.mjs';

const pricing = readJson('src/data/pricing.json');

const jsonLd = (html) =>
  [...html.matchAll(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)].flatMap((m) => {
    const j = JSON.parse(m[1]);
    return j['@graph'] || (Array.isArray(j) ? j : [j]);
  });

// 262.5 → "262.50", 13335 → "13,335" (same format as the price table)
const fmt = (n) => {
  const [w, f] = Number(n).toFixed(2).split('.');
  return w.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (f === '00' ? '' : `.${f}`);
};

test('service Offer minPrice is a price shown on the page; quote services have none', () => {
  const p = problems();
  let checked = 0;
  for (const page of pages().filter((x) => /^\/[^/]+\/details$/.test(x.path))) {
    const slug = page.path.split('/')[1];
    const svc = jsonLd(page.html).find((o) => o['@type'] === 'Service');
    if (!svc) continue;
    const mode = pricing.services[slug]?.mode;
    if (mode === 'book') {
      const ps = svc.offers?.priceSpecification;
      if (!ps) { p.add(`${page.path}: bookable service without Offer`); continue; }
      // UAE price-display rule: published prices include VAT
      if (ps.priceCurrency !== 'AED' || ps.valueAddedTaxIncluded !== true) p.add(`${page.path}: Offer must be AED incl. VAT`);
      if (!page.html.includes(`AED ${fmt(ps.minPrice)}`)) p.add(`${page.path}: minPrice ${ps.minPrice} not visible on the page`);
      if (!svc.offers.url?.startsWith('https://onestepfixit.ae/')) p.add(`${page.path}: Offer url must be .ae`);
      checked++;
    } else if (svc.offers) {
      p.add(`${page.path}: quote-first service must not claim a price`);
    }
  }
  assert.ok(checked >= 5, `expected several bookable services, checked ${checked}`);
  assert.equal(p.list.length, 0, p.message('Offer problems'));
});

test('llms.txt "from" price of each bookable service = the Offer minPrice on its page', () => {
  const llms = readFileSync('public/llms.txt', 'utf8');
  const p = problems();
  let checked = 0;
  for (const page of pages().filter((x) => /^\/[^/]+\/details$/.test(x.path))) {
    const slug = page.path.split('/')[1];
    if (pricing.services[slug]?.mode !== 'book') continue;
    const ps = jsonLd(page.html).find((o) => o['@type'] === 'Service')?.offers?.priceSpecification;
    const from = fromPriceFils(pricing.services[slug]);
    if (!ps || from === null) { p.add(`${slug}: missing Offer or llms price`); continue; }
    const incl = inclFils(from, 5);
    if (incl / 100 !== Number(ps.minPrice)) p.add(`${slug}: llms from ${incl / 100} ≠ Offer minPrice ${ps.minPrice}`);
    if (!llms.includes(`(https://onestepfixit.ae${page.path}): book online, from AED ${fmt(incl / 100)} including 5% VAT`)) p.add(`${slug}: llms.txt line missing`);
    checked++;
  }
  assert.ok(checked >= 5, `expected several bookable services, checked ${checked}`);
  assert.equal(p.list.length, 0, p.message('llms.txt price problems'));
});

test('no GeoCoordinates in JSON-LD (no real public location for a service-area business)', () => {
  const bad = pages().filter((page) => /"GeoCoordinates"/.test(page.html)).map((x) => x.path);
  assert.deepEqual(bad, []);
});

test('service pages: provider @id resolves to ONE complete business node on the page', () => {
  const p = problems();
  for (const page of pages().filter((x) => /^\/[^/]+\/details$/.test(x.path))) {
    const nodes = jsonLd(page.html);
    const svc = nodes.find((o) => o['@type'] === 'Service');
    if (!svc) continue;
    const biz = nodes.filter((o) => o['@type'] === 'HomeAndConstructionBusiness');
    if (biz.length !== 1) p.add(`${page.path}: expected 1 business node, found ${biz.length}`);
    else {
      if (svc.provider?.['@id'] !== biz[0]['@id']) p.add(`${page.path}: provider @id does not match the business node`);
      for (const k of ['telephone', 'image', 'address', 'name']) if (!biz[0][k]) p.add(`${page.path}: business node missing ${k}`);
    }
  }
  assert.equal(p.list.length, 0, p.message('Business node problems'));
});
