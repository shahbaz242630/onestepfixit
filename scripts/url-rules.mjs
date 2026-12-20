// Shared URL rules for the build config, generators and tests.
// One place so the sitemap, robots meta checks and Apache tests agree.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const ORIGIN = 'https://onestepfixit.ae';
export const HOST = 'onestepfixit.ae';

// Not in the sitemap:
//   /404                       error page (noindex)
//   /checkout/*                Stripe return pages (success/cancelled, noindex)
//   /{service}/checkout/*      booking/quote form pages: indexable (old URLs
//                              with history and links) but thin, so the sitemap
//                              promotes the /{service}/details pages instead.
//                              Exception: /emergency/checkout/1 IS the emergency
//                              page (no /details page; /emergency/details 301s
//                              to it), so it stays in the sitemap.
export const SITEMAP_EXCLUDE = [/^\/404$/, /^\/checkout(\/|$)/, /^\/(?!emergency\/checkout\/1$)[^/]+\/checkout(\/|$)/];

// The only pages allowed to carry noindex/nosnippet/noarchive/nocache.
export const NOINDEX_ALLOWED = [/^\/404$/, /^\/checkout\/(success|cancelled)$/];

// New pages the build spec allows in addition to the legacy `keep` URLs.
// Links to these (or to `keep` URLs) are "pending" until the page exists.
export const PLANNED_PATHS = [
  '/areas',
  '/privacy-policy',
  '/terms',
  '/refund-policy',
  '/checkout/success',
  '/checkout/cancelled',
];

export const STRICT_URLS = process.env.STRICT_URLS === '1';

/** Absolute or root-relative URL → path without trailing slash ("/" for home). */
export function urlPath(url) {
  const p = new URL(url, ORIGIN).pathname.replace(/\/+$/, '');
  return p === '' ? '/' : p;
}

/** Site path → built file (build.format 'file'): / → index.html, /a/b → a/b.html */
export function pathToDistFile(path, dist = 'dist') {
  return path === '/' ? join(dist, 'index.html') : join(dist, ...path.slice(1).split('/')) + '.html';
}

/** dist-relative posix file → site path, or null if not a page. */
export function distFileToPath(rel) {
  if (!rel.endsWith('.html')) return null;
  if (rel === 'index.html') return '/';
  return '/' + rel.replace(/\/index\.html$/, '').replace(/\.html$/, '');
}

export function readJson(rel) {
  return JSON.parse(readFileSync(rel, 'utf8'));
}

export function legacyUrls(root = '.') {
  const file = join(root, 'src', 'data', 'legacy-urls.json');
  return existsSync(file) ? readJson(file) : [];
}
