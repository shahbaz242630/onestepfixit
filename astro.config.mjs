// @ts-check
import { defineConfig } from 'astro/config';

// Old Laravel URLs have no trailing slash (/about-us, /ac-cleaning/details,
// /{blog-slug}). We keep them byte-for-byte: pages build to `about-us.html`
// and public/.htaccess serves `/about-us` from `about-us.html`.
export default defineConfig({
  site: 'https://onestepfixit.ae',
  trailingSlash: 'never',
  build: {
    format: 'file',
  },
});
