// @ts-check
import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';
import { buildLastmodIndex } from './scripts/lastmod.mjs';
import { SITEMAP_EXCLUDE, urlPath } from './scripts/url-rules.mjs';
import { routing } from './scripts/i18n-routing.mjs';

const lastmod = buildLastmodIndex();
// Translations not yet marked "reviewed" (src/i18n/locales.json) are noindex → not in the sitemap.
const i18n = routing();

// Old Laravel URLs have no trailing slash (/about-us, /ac-cleaning/details,
// /{blog-slug}). We keep them byte-for-byte: pages build to `about-us.html`
// and public/.htaccess serves `/about-us` from `about-us.html`.
export default defineConfig({
  site: 'https://onestepfixit.ae',
  trailingSlash: 'never',
  build: {
    format: 'file',
    // Strict CSP (style-src 'self', script-src 'self'): no inline <style>/<script>.
    inlineStylesheets: 'never',
  },
  vite: {
    build: {
      // Astro inlines scripts/assets below this size; 0 keeps every script in a
      // file so the CSP never needs 'unsafe-inline' or hashes.
      assetsInlineLimit: 0,
    },
  },
  integrations: [
    sitemap({
      // Exclusions + reasoning: scripts/url-rules.mjs (SITEMAP_EXCLUDE).
      filter: (page) => !SITEMAP_EXCLUDE.some((re) => re.test(urlPath(page))) && i18n.isIndexable(urlPath(page)),
      // lastmod = real edit dates only (scripts/lastmod.mjs); never build time.
      serialize(item) {
        const date = lastmod.get(urlPath(item.url));
        if (date) item.lastmod = date.toISOString();
        else delete item.lastmod;
        return item;
      },
    }),
  ],
});
