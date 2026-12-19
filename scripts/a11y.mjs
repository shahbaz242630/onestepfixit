// Accessibility check: axe-core (WCAG 2.0/2.1/2.2 A + AA) on every built page,
// in headless Chromium via Playwright. Serves dist/ with the same extensionless
// URLs as production.
//
//   npm run build && npm run test:a11y
//   A11Y_MAX_PAGES=20 npm run test:a11y   (sample: first N pages)
//
// Needs the browser once: `npx playwright install chromium` (CI: --with-deps).
// Third-party widgets (Elfsight reviews) are excluded: we cannot fix their DOM,
// and they never load in this offline check anyway.

import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { chromium } from 'playwright';
import { AxeBuilder } from '@axe-core/playwright';
import { pages } from '../tests/helpers.mjs';

const DIST = 'dist';
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.avif': 'image/avif', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.json': 'application/json', '.txt': 'text/plain',
  '.xml': 'application/xml',
};

// One read, no exists/stat-then-read race; directories and missing files → null.
const readOrNull = (file) => { try { return readFileSync(file); } catch { return null; } };

export function serveDist(port = 0) {
  const server = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const safe = normalize(path).replace(/^([/\\])+/, '');
    const candidates = path === '/' ? ['index.html'] : [safe, `${safe}.html`];
    for (const c of candidates) {
      const file = join(DIST, c);
      if (!resolve(file).startsWith(resolve(DIST) + sep)) continue;
      const body = readOrNull(file);
      if (body) {
        res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream' });
        return res.end(body);
      }
    }
    res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(readOrNull(join(DIST, '404.html')) ?? 'not found');
  });
  return new Promise((ok) => server.listen(port, '127.0.0.1', () => ok(server)));
}

const server = await serveDist();
const base = `http://127.0.0.1:${server.address().port}`;
const max = Number(process.env.A11Y_MAX_PAGES) || Infinity;
const list = pages().map((p) => p.path).sort().slice(0, max);
const browser = await chromium.launch();
const context = await browser.newContext();
let failed = 0;
try {
  for (const path of list) {
    const page = await context.newPage();
    // Offline: block every third-party request so results are deterministic.
    await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => route.abort());
    await page.goto(base + path, { waitUntil: 'load' });
    const result = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .exclude('[class^="elfsight-app"]')
      .analyze();
    if (result.violations.length) {
      failed++;
      console.log(`✗ ${path}`);
      for (const v of result.violations) {
        console.log(`   [${v.impact}] ${v.id}: ${v.help} (${v.nodes.length}×) ${v.helpUrl}`);
        for (const n of v.nodes.slice(0, 3)) console.log(`      ${n.target.join(' ')}`);
      }
    } else console.log(`✓ ${path}`);
    await page.close();
  }
} finally {
  await browser.close();
  server.close();
}
console.log(`\naxe: ${list.length - failed}/${list.length} pages without WCAG A/AA violations.`);
process.exit(failed ? 1 : 0);
