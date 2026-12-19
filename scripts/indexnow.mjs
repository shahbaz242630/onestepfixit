// IndexNow submitter for onestepfixit.ae (adapted from the Affiliate Website).
//
// IndexNow tells Bing (and Yandex, Seznam, Naver, Yep…) the moment a page is
// added or changed. One POST to api.indexnow.org is shared with all of them.
// Bing freshness matters for Copilot answers (SEO_GEO_HANDOFF §1.2, P0 #9).
//
// The key is NOT a secret: it is published on purpose at
// https://onestepfixit.ae/<KEY>-indexnow.txt so engines can verify ownership.
//
// Change detection: a manifest { url: sha1(normalised HTML) } of every sitemap
// URL. After a deploy, only URLs that are new or whose HTML changed are sent.
// The manifest must survive between deploys (CI: actions/cache keyed on the
// run, restore-keys on the prefix, or keep it on the server outside the web root).
//
// Usage (run AFTER the deploy, so pages and the key file are live):
//   node scripts/indexnow.mjs --changed            submit changed URLs, save manifest
//   node scripts/indexnow.mjs --changed --dry-run  show what would be sent
//   node scripts/indexnow.mjs --seed               save manifest, send nothing
//   node scripts/indexnow.mjs --all [--dry-run]    submit every sitemap URL (launch day)
//   node scripts/indexnow.mjs <url> [<url> …]      submit specific URLs
//   --state <file>   manifest path (default .indexnow-state.json or $INDEXNOW_STATE)
//
// --changed NEVER fails (exit 0) so it can't break a deploy; problems are
// printed as GitHub Actions warnings. With no previous manifest it seeds one
// and sends nothing (avoids re-submitting the whole site on every fresh runner).

import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { HOST, ORIGIN, pathToDistFile, urlPath } from './url-rules.mjs';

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

const sha1 = (s) => createHash('sha1').update(s).digest('hex');

// Strip Astro's content hashes from /_astro/ asset names before hashing: one
// shared CSS bundle is renamed whenever any page's styles change, which would
// otherwise make every page look "changed".
export const normalizeHtml = (html) => html.replace(/\/_astro\/[A-Za-z0-9._-]+\.(css|js|webp|avif|png|jpe?g|svg|woff2?)/g, '/_astro/asset.$1');

export function computeManifest(dist = DIST) {
  const manifest = {};
  for (const url of urlsFromSitemap(dist)) {
    const file = pathToDistFile(urlPath(url), dist);
    if (existsSync(file)) manifest[url] = sha1(normalizeHtml(readFileSync(file, 'utf8')));
  }
  return manifest;
}

export function diffManifest(prev, curr) {
  return Object.keys(curr).filter((u) => !prev || prev[u] !== curr[u]).sort();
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
  const stateIdx = args.indexOf('--state');
  const state = stateIdx >= 0 ? args[stateIdx + 1] : process.env.INDEXNOW_STATE || '.indexnow-state.json';
  const dryRun = flag('--dry-run');
  const explicit = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--state');
  const warn = (msg) => console.log(process.env.GITHUB_ACTIONS ? `::warning::IndexNow: ${msg}` : `⚠️  ${msg}`);
  const readState = () => { try { return JSON.parse(readFileSync(state, 'utf8')); } catch { return null; } };
  const saveState = (m) => writeFileSync(state, JSON.stringify(m));

  if (!existsSync(join('public', KEY_FILE))) warn(`key file public/${KEY_FILE} missing`);

  if (flag('--seed')) {
    const m = computeManifest();
    saveState(m);
    console.log(`Seeded ${state} with ${Object.keys(m).length} page hashes (nothing submitted).`);
  } else if (flag('--changed')) {
    try {
      const curr = computeManifest();
      const prev = readState();
      if (!prev) {
        if (!dryRun) saveState(curr);
        console.log(`No previous manifest at ${state}: ${dryRun ? 'would seed' : 'seeded'} it, nothing submitted.`);
      } else {
        const changed = diffManifest(prev, curr);
        console.log(`${changed.length} changed URL(s)${dryRun ? ' (dry run)' : ''}:`);
        const { ok, status } = await submitUrls(changed, { dryRun });
        if (ok) { if (!dryRun) saveState(curr); }
        else warn(`submission failed (HTTP ${status}); manifest not updated, will retry next deploy`);
      }
    } catch (err) {
      warn(String(err?.message || err));
    }
    process.exit(0); // never fail a deploy
  } else {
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
}
