// Generates public/llms.txt from src/data/site.json + services.json, so the
// facts there are always the same as on the site. Runs in `prebuild`; the output
// is committed and tests/llms.test.mjs fails if it is stale.
//
// Kept small and factual (SEO_GEO_HANDOFF §3: llms.txt is optional, low
// priority, no platform confirms using it). Unconfirmed facts (anything the data
// file marks with `_confirm`) are left out rather than guessed.
//
//   node scripts/gen-llms.mjs           write public/llms.txt
//   node scripts/gen-llms.mjs --check   exit 1 if public/llms.txt is stale

import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ORIGIN, readJson } from './url-rules.mjs';

export const LLMS = 'public/llms.txt';

/** Main page for a service: its details page, or its booking page if it has none. */
export const servicePath = (s) => (s.hasDetailsPage ? `/${s.slug}/details` : `/${s.slug}/checkout/1`);

/**
 * Lowest bookable price of a service in fils (excl. VAT), or null for quote-first services.
 * Same rule as the price table's minPriceFils (src/lib/price-table.ts): base lines only,
 * optional add-ons ("flag") ignored. tests/schema-offers.test.mjs checks it equals the
 * Offer minPrice shown on each service page.
 */
export function fromPriceFils(svc) {
  if (!svc || svc.mode !== 'book') return null;
  const all = [];
  for (const l of svc.lines ?? []) {
    if (l.type === 'fixed') all.push(l.amountFils);
    else if (l.type === 'perUnit') all.push(l.unitFils);
    else if (l.type === 'choice') all.push(...Object.values(l.pricesFils ?? {}));
    else if (l.type === 'match') all.push(...(l.cases ?? []).map((c) => c.amountFils));
  }
  const ok = all.filter((f) => typeof f === 'number' && f > 0);
  return ok.length ? Math.min(...ok) : null;
}

/** VAT-inclusive fils, same rounding as the checkout (round half up). */
export const inclFils = (fils, vatPct) => fils + Math.floor((fils * vatPct * 100 + 5000) / 10000);

/** "05:00" → "5:00 am" (same as prettyTime in src/lib/site.ts). */
const prettyTime = (t) => {
  const [h, m] = t.split(':').map(Number);
  return `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, '0')} ${h >= 12 ? 'pm' : 'am'}`;
};

const money = (fils) =>
  (fils / 100).toLocaleString('en-US', fils % 100 ? { minimumFractionDigits: 2, maximumFractionDigits: 2 } : { maximumFractionDigits: 0 });

export function generateLlms(
  site = readJson('src/data/site.json'),
  services = readJson('src/data/services.json'),
  pricing = readJson('src/data/pricing.json'),
  reviews = readJson('src/data/google-reviews.json'),
  homeFaq = readJson('src/data/home-faq.json'),
  policies = readJson('src/data/policies.json'),
) {
  const list = [...services].sort((a, b) => a.order - b.order);
  const vat = Math.round(site.vatRate * 100);
  const lines = [
    `# ${site.name}`,
    '',
    `> ${site.name} is a home renovation company serving ${site.areaServed}, United Arab Emirates only: kitchens, bathrooms, flooring, tiling, painting and full apartment and villa renovations, starting with a free survey and a fixed written quote with no hidden costs. It also does home maintenance and repairs (AC, plumbing, electrical, carpentry). Customers request a quote or book a service online, by phone or on WhatsApp.`,
    '',
    `- Website: ${ORIGIN}/`,
    `- Service area: ${site.areaServed}, UAE (no other emirates or countries)`,
    `- Phone: ${site.phoneDisplay}`,
    `- WhatsApp: ${site.whatsapp}`,
    `- Email: ${site.email}`,
    `- Prices are in ${site.currency} and include ${vat}% UAE VAT.`,
  ];
  if (site.legalName) {
    const licence = site.tradeLicence ? `; Dubai trade licence no. ${site.tradeLicence.number} (${site.tradeLicence.issuer})` : '';
    lines.push(`- Legal name: ${site.legalName}${site.legalNameAr ? ` (${site.legalNameAr})` : ''}${licence}`);
  }
  if (site.address) {
    const a = site.address;
    lines.push(`- Office: ${a.building}, ${a.area}, ${a.city}, UAE (Makani ${a.makani})`);
  }
  if (site.trn) lines.push(`- VAT registered, TRN ${site.trn}`);
  if (site.hours && !site.hours._confirm) {
    const breaks = (site.hours.breaks ?? []).map((b) => `; ${b.day} closed ${b.from}-${b.to}`).join('');
    const days = site.hours.days.length === 7 ? 'Every day' : site.hours.days.join(', ');
    lines.push(`- Hours: ${days} ${site.hours.opens}-${site.hours.closes}${breaks}`);
  }
  const emFils = pricing.services?.emergency?.lines?.find((l) => l.type === 'fixed')?.amountFils;
  if (site.emergency && emFils) {
    lines.push(
      `- Emergency call-out: ${site.emergency.hours.split('-').map(prettyTime).join(' – ')} every day, usually within ${site.emergency.responseTime}; fixed call-out fee ${site.currency} ${money(inclFils(emFils, vat))} including ${vat}% VAT (covers ${site.emergency.callOutCovers}), book at ${ORIGIN}/emergency/checkout/1`,
    );
  }
  if (reviews.reviews?.length) {
    const n = reviews.reviews.length;
    const avg = (reviews.reviews.reduce((t, r) => t + r.rating, 0) / n).toFixed(1);
    lines.push(`- Google reviews: ${avg} average from ${n} reviews (${site.googleBusinessProfile})`);
  }
  if (homeFaq.items?.length) {
    lines.push('', '## How we work (renovations and quoted projects)', '');
    for (const f of homeFaq.items) lines.push(`- ${f.q} ${f.a}`);
  }
  const shortPolicies = (policies.items ?? []).filter((p) => p.llms);
  if (shortPolicies.length) {
    lines.push('', '## Policies (full text: /terms and /refund-policy)', '');
    for (const p of shortPolicies) lines.push(`- ${p.topic}: ${p.text}`);
  }
  lines.push('', '## Services', '');
  for (const s of list) {
    const svc = pricing.services?.[s.slug];
    const from = fromPriceFils(svc);
    // The emergency call-out is one fixed fee, so no "from" (other services' prices vary by options or hours).
    const fixed = s.slug === 'emergency';
    const how =
      s.mode === 'book'
        ? `book online${from ? `, ${fixed ? 'call-out fee ' : 'from '}${site.currency} ${money(inclFils(from, vat))} including ${vat}% VAT` : ''}`
        : 'request a free survey and a fixed written quote';
    lines.push(`- [${s.name}](${ORIGIN}${servicePath(s)}): ${how}`);
  }
  lines.push(
    '',
    '## Key pages',
    '',
    `- [About us](${ORIGIN}/about-us)`,
    `- [Contact us](${ORIGIN}/contact-us)`,
    `- [Customer reviews](${ORIGIN}/reviews)`,
    `- [Areas we cover in Dubai](${ORIGIN}/areas)`,
    `- [Terms and conditions](${ORIGIN}/terms) (Arabic: ${ORIGIN}/ar/terms)`,
    `- [Refund and cancellation policy](${ORIGIN}/refund-policy) (Arabic: ${ORIGIN}/ar/refund-policy)`,
    `- [Privacy policy](${ORIGIN}/privacy-policy) (Arabic: ${ORIGIN}/ar/privacy-policy)`,
    `- [Blog: renovation and home maintenance guides for Dubai](${ORIGIN}/blogs)`,
    '',
  );
  return lines.join('\n');
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const next = generateLlms();
  let current = '';
  try { current = readFileSync(LLMS, 'utf8'); } catch { /* first run */ }
  if (process.argv.includes('--check')) {
    if (next !== current) {
      console.error(`${LLMS} is stale: run \`npm run gen:llms\` and commit.`);
      process.exit(1);
    }
  } else if (next !== current) {
    writeFileSync(LLMS, next);
    console.log(`Wrote ${LLMS}.`);
  }
}
