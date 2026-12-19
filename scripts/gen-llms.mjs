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

export function generateLlms(site = readJson('src/data/site.json'), services = readJson('src/data/services.json')) {
  const list = [...services].sort((a, b) => a.order - b.order);
  const vat = Math.round(site.vatRate * 100);
  const lines = [
    `# ${site.name}`,
    '',
    `> ${site.name} is a home maintenance, repair and renovation company serving ${site.areaServed}, United Arab Emirates only. Customers book a service or request a quote online, by phone or on WhatsApp.`,
    '',
    `- Website: ${ORIGIN}/`,
    `- Service area: ${site.areaServed}, UAE (no other emirates or countries)`,
    `- Phone: ${site.phoneDisplay}`,
    `- WhatsApp: ${site.whatsapp}`,
    `- Email: ${site.email}`,
    `- Prices are in ${site.currency}; ${vat}% UAE VAT applies.`,
  ];
  if (site.hours && !site.hours._confirm) {
    lines.push(`- Hours: ${site.hours.days.join(', ')}, ${site.hours.opens}-${site.hours.closes}`);
  }
  lines.push('', '## Services', '');
  for (const s of list) {
    const how = s.mode === 'book' ? 'book online' : 'request a quote';
    lines.push(`- [${s.name}](${ORIGIN}${servicePath(s)}): ${how}`);
  }
  lines.push(
    '',
    '## Key pages',
    '',
    `- [About us](${ORIGIN}/about-us)`,
    `- [Contact us](${ORIGIN}/contact-us)`,
    `- [Customer reviews](${ORIGIN}/reviews)`,
    `- [Blog: home maintenance guides for Dubai](${ORIGIN}/blogs)`,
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
