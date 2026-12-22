// IndexNow submitter for onestepfixit.ae (adapted from the Affiliate Website).
//
// IndexNow tells Bing (and Yandex, Seznam, Naver, Yep…) the moment a page is
// added or changed. One POST to api.indexnow.org is shared with all of them.
// Bing freshness matters for Copilot answers (SEO_GEO_HANDOFF §1.2, P0 #9).
//
// The key is NOT a secret: it is published on purpose at
// https://onestepfixit.ae/<KEY>-indexnow.txt so engines can verify ownership.
//
// Everyday use is automatic: after each production deploy the server compares the
// pages and sends only new, edited or removed ones (scripts/server/indexnow.php).
// This script is for manual submits only (launch day, one-off pages):
//   node scripts/indexnow.mjs --all [--dry-run]    submit every sitemap URL
//   node scripts/indexnow.mjs <url> [<url> …]      submit specific URLs

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HOST, ORIGIN } from './url-rules.mjs';

export const KEY = 'c622c41de78db78aa1aa331db3daf9ff';
export const KEY_FILE = `${KEY}-indexnow.txt`;
export const KEY_LOCATION = `${ORIGIN}/${KEY_FILE}`;
export const ENDPOINT = 'https://api.indexnow.org/indexnow';
export const MAX_PER_POST = 10000; // protocol limit
const DIST = 'dist';

export function urlsFromSitemap(dist = DIST) {
  if (!existsSync(dist)) throw new Error('dist/ not found: run `npm run build` first.');
  const locs = new Set();
  for (const f of readdirSync(dist).filter((n) => /^sitemap.*\.xml$/i.test(n))) {
    for (const m of readFileSync(join(dist, f), 'utf8').matchAll(/<loc>([^<]+)<\/loc>/g)) {
      const u = m[1].trim();
      if ((u === `${ORIGIN}/` || u.startsWith(`${ORIGIN}/`)) && !u.endsWith('.xml')) locs.add(u);
    }
  }
  return [...locs].sort();
}

const STATUS_MEANING = {
  200: 'accepted',
  202: 'accepted, key validation pending',
  400: 'bad request (invalid format)',
  403: 'key not valid (is the key file live?)',
  422: 'URL does not belong to host, or key mismatch',
  429: 'too many requests (possible spam flag): slow down',
};

export async function submitUrls(urls, { dryRun = false } = {}) {
  const bad = urls.filter((u) => u !== `${ORIGIN}/` && !u.startsWith(`${ORIGIN}/`));
  if (bad.length) throw new Error(`URLs not on ${HOST}: ${bad.join(', ')}`);
  urls.forEach((u) => console.log(`   • ${u}`));
  if (dryRun || !urls.length) return { ok: true, status: 0 };
  let last = { ok: true, status: 0 };
  for (let i = 0; i < urls.length; i += MAX_PER_POST) {
    const res = await fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ host: HOST, key: KEY, keyLocation: KEY_LOCATION, urlList: urls.slice(i, i + MAX_PER_POST) }),
      signal: AbortSignal.timeout(20000),
    });
    console.log(`IndexNow: HTTP ${res.status} ${STATUS_MEANING[res.status] ?? ''}`);
    last = { ok: res.status === 200 || res.status === 202, status: res.status };
  }
  return last;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = process.argv.slice(2);
  const flag = (f) => args.includes(f);
  const dryRun = flag('--dry-run');
  const explicit = args.filter((a) => !a.startsWith('--'));
  if (!existsSync(join('public', KEY_FILE))) console.warn(`key file public/${KEY_FILE} missing`);

  const urls = flag('--all') ? urlsFromSitemap() : explicit;
  if (!urls.length) {
    console.error('Nothing to submit. See the usage notes at the top of scripts/indexnow.mjs.');
    process.exit(1);
  }
  console.log(`IndexNow → ${ENDPOINT} (key file ${KEY_LOCATION})`);
  const { ok } = await submitUrls(urls, { dryRun });
  if (dryRun) console.log('(dry run: nothing sent)');
  process.exit(ok ? 0 : 1);
}
