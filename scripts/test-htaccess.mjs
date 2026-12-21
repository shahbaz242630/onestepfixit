// Real-server test of public/.htaccess.
//
// Default: copies dist/ (+ small fixtures) to a temp folder, starts Apache 2.4
// in Docker (tests/apache/Dockerfile, image pinned by digest) with HTTP on 80
// and HTTPS on 443, and checks every rule with real requests (Host header
// decides the domain). No redirects are followed: every hop is checked.
//
//   node scripts/test-htaccess.mjs                 Docker (needs `npm run build`)
//   node scripts/test-htaccess.mjs --live          read-only GETs against the live
//                                                  site (post-deploy smoke test)
//   STRICT_URLS=1 node scripts/test-htaccess.mjs   missing `keep` pages FAIL
//                                                  (lead flips this before launch)
//
// Exit code 1 on any failure. Uses only Node built-ins (no npm install needed).

import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import http from 'node:http';
import https from 'node:https';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { HOST, ORIGIN, STRICT_URLS, legacyUrls, pathToDistFile } from './url-rules.mjs';
import { routing } from './i18n-routing.mjs';

const DIST = 'dist';
const IMAGE_TAG = 'osfi-apache-test';
const CONTAINER = `osfi-apache-test-${process.pid}`;

// ── fixtures: files that exercise rules independent of which pages exist yet ──
export const FIXTURES = {
  '__fx-page.html': '<!doctype html><html lang="en"><head><title>fixture</title></head><body><h1>fixture page</h1>' + 'x'.repeat(2000) + '</body></html>',
  '__fx-dir.html': '<!doctype html><html lang="en"><title>dir page</title><h1>dir page</h1></html>',
  '__fx-dir/child.html': '<!doctype html><html lang="en"><title>child</title><h1>child page</h1></html>',
  '__fx-onlydir/x.html': '<!doctype html><title>x</title>',
  '_astro/__fx.Ab12Cd34.css': 'body{color:#000}',
  '__fx-image.webp': 'RIFF0000WEBPVP8 ',
  'api/fx-ping.php': '<?php echo "ok";',
  'api/config.php': '<?php // secret config',
  'api/_bootstrap.php': '<?php // include only',
  'api/lib/stripe.php': '<?php // library',
  'api/data/ratelimit.json': '{"secret":true}',
  'api/notes.txt': 'private',
  '.env': 'SECRET=1',
  '.git/config': '[core]',
  'README.md': '# readme',
  'dump.sql': 'select 1;',
  'backup.zip': 'PK',
  'error.log': 'log',
  'package.json': '{}',
  'composer.json': '{}',
  'app.js.map': '{}',
  '.well-known/acme-challenge/__fx-token': 'acme-ok',
};

// ── tiny HTTP client (never follows redirects) ───────────────────────────────
let target; // { httpPort, httpsPort, host } for docker, or { live: true }

function request(url, { method = 'GET', headers = {} } = {}) {
  const u = new URL(url);
  const isHttps = u.protocol === 'https:';
  const opts = {
    method,
    path: u.pathname + u.search,
    headers: { 'User-Agent': 'osfi-htaccess-test', ...headers },
    timeout: 15000,
  };
  if (target.live) {
    opts.hostname = u.hostname;
    opts.port = u.port || (isHttps ? 443 : 80);
  } else {
    opts.hostname = '127.0.0.1';
    opts.port = isHttps ? target.httpsPort : target.httpPort;
    opts.headers.Host = u.host;
    opts.servername = u.hostname;
    opts.ca = target.ca; // the test container's own self-signed certificate (verified, not ignored)
  }
  return new Promise((resolvePromise, reject) => {
    const req = (isHttps ? https : http).request(opts, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        let body = Buffer.concat(chunks);
        if (res.headers['content-encoding'] === 'gzip') body = zlib.gunzipSync(body);
        resolvePromise({ status: res.statusCode, headers: res.headers, body: body.toString('utf8') });
      });
    });
    req.on('timeout', () => req.destroy(new Error(`timeout ${url}`)));
    req.on('error', reject);
    req.end();
  });
}

// ── reporting ────────────────────────────────────────────────────────────────
const failures = [];
let passed = 0;
const pending = [];
function check(ok, msg) {
  if (ok) passed++;
  else failures.push(msg);
}

async function expectStatus(url, status, extra = '') {
  const r = await request(url);
  check(r.status === status, `${url} → ${r.status}, expected ${status} ${extra}`);
  return r;
}

async function expectRedirect(url, to, why = '') {
  const r = await request(url);
  const ok = r.status === 301 && r.headers.location === to;
  check(ok, `${url} → ${r.status} ${r.headers.location ?? ''}, expected 301 ${to} ${why}`);
  if (ok) {
    // Single hop: the target itself must not redirect again.
    const next = await request(to);
    check(next.status !== 301 && next.status !== 302, `${url} → ${to} → ${next.status} ${next.headers.location ?? ''} (redirect chain) ${why}`);
  }
  return r;
}

const html = (r) => /^text\/html/.test(r.headers['content-type'] || '');

// ── checks ───────────────────────────────────────────────────────────────────
async function canonicalChecks(page) {
  // page: an existing extensionless path used for host/scheme checks.
  const want = ORIGIN + page;
  await expectRedirect(`http://${HOST}${page}`, want, '(http → https)');
  await expectRedirect(`http://www.${HOST}${page}`, want, '(http www → https apex)');
  await expectRedirect(`https://www.${HOST}${page}`, want, '(https www → apex)');
  await expectRedirect(`https://www.${HOST}${page}?utm_source=x`, `${want}?utm_source=x`, '(query string kept)');
  if (!target.live) {
    await expectRedirect(`http://onestepfixit.com${page}`, want, '(.com pointed here → .ae)');
    await expectRedirect(`https://www.onestepfixit.com${page}`, want, '(www.com pointed here → .ae)');
  }
  await expectRedirect(`http://www.${HOST}/`, `${ORIGIN}/`, '(homepage http www → https apex)');
  const home = await expectStatus(`${ORIGIN}/`, 200, '(homepage)');
  check(html(home), `${ORIGIN}/ content-type ${home.headers['content-type']} is not text/html`);
}

async function cleanUrlChecks() {
  // Extensionless serving + .html/trailing-slash/index.html normalisation.
  const r = await expectStatus(`${ORIGIN}/__fx-page`, 200, '(extensionless page)');
  check(r.body.includes('fixture page'), '/__fx-page did not serve __fx-page.html');
  await expectRedirect(`${ORIGIN}/__fx-page.html`, `${ORIGIN}/__fx-page`, '(.html → extensionless)');
  await expectRedirect(`${ORIGIN}/__fx-page/`, `${ORIGIN}/__fx-page`, '(trailing slash removed)');
  await expectRedirect(`http://www.${HOST}/__fx-page.html`, `${ORIGIN}/__fx-page`, '(http www .html in one hop)');
  await expectRedirect(`${ORIGIN}/__fx-page.html?a=1`, `${ORIGIN}/__fx-page?a=1`, '(.html keeps query)');
  await expectRedirect(`${ORIGIN}/index.html`, `${ORIGIN}/`, '(index.html → /)');
  const dirPage = await expectStatus(`${ORIGIN}/__fx-dir`, 200, '(page whose folder also exists)');
  check(dirPage.body.includes('dir page'), '/__fx-dir did not serve __fx-dir.html');
  await expectRedirect(`${ORIGIN}/__fx-dir/`, `${ORIGIN}/__fx-dir`, '(folder + page, trailing slash)');
  const child = await expectStatus(`${ORIGIN}/__fx-dir/child`, 200, '(nested extensionless page)');
  check(child.body.includes('child page'), '/__fx-dir/child did not serve __fx-dir/child.html');
  await expectStatus(`${ORIGIN}/__fx-onlydir`, 404, '(bare folder is not a page)');
  await expectStatus(`${ORIGIN}/_astro`, 404, '(no directory listing)');
  await expectStatus(`${ORIGIN}/does-not-exist`, 404);
  await expectStatus(`${ORIGIN}/__fx-dir/nope`, 404);
}

async function errorPageChecks() {
  const has404 = existsSync(join(DIST, '404.html'));
  const r = await expectStatus(`${ORIGIN}/does-not-exist-${Date.now()}`, 404);
  if (has404) {
    check(html(r) && r.body.length > 200, '404 response does not serve /404.html');
  } else pending.push('/404 (custom error page)');
  await expectStatus(`${ORIGIN}/404`, 404, '(error page itself answers 404)');
  // /404.html is the ErrorDocument itself: LiteSpeed (Hostinger) answers 500 when the requested
  // URI is the error document and the rule returns 404 → send it to /404 instead.
  await expectRedirect(`${ORIGIN}/404.html`, `${ORIGIN}/404`, '(error page file → /404)');
}

async function legacyChecks() {
  for (const e of legacyUrls()) {
    if (e.action === 'redirect') {
      const to = ORIGIN + e.to;
      await expectRedirect(ORIGIN + e.path, to, '(legacy redirect)');
      await expectRedirect(`http://www.${HOST}${e.path}`, to, '(legacy redirect from http www, one hop)');
    } else if (e.action === 'gone') {
      await expectStatus(ORIGIN + e.path, 410, '(legacy gone)');
    } else if (e.action === 'keep') {
      if (!target.live && !existsSync(pathToDistFile(e.path, DIST))) {
        pending.push(e.path);
        continue;
      }
      const r = await request(ORIGIN + e.path);
      if (target.live && r.status === 404 && !STRICT_URLS) {
        pending.push(e.path);
        continue;
      }
      check(r.status === 200 && html(r), `${e.path} (keep) → ${r.status} ${r.headers.location ?? ''}, expected 200 HTML`);
    }
  }
  // Old Laravel asset URLs: 410, never a redirect to the homepage.
  await expectStatus(`${ORIGIN}/public/assets/images/home-renovation/kitchen.jpg`, 410, '(old Laravel asset)');
  await expectStatus(`${ORIGIN}/public/adminassets/css/app.css`, 410, '(old Laravel admin asset)');
  await expectRedirect(`${ORIGIN}/index.php`, `${ORIGIN}/`, '(old front controller)');
  await expectRedirect(`${ORIGIN}/sitemap.xml`, `${ORIGIN}/sitemap-index.xml`, '(old sitemap URL)');
}

// Translated pages (src/i18n): /ar is ar.html next to the ar/ folder, like /blogs.
async function languageChecks() {
  const r = routing();
  for (const lang of r.TRANSLATIONS) {
    const home = r.pathIn('/', lang);
    const samples = [home, r.pathIn('/about-us', lang), r.pathIn('/ac-cleaning/details', lang), r.pathIn('/contact-us', lang)];
    for (const p of samples) {
      if (!target.live && !existsSync(pathToDistFile(p, DIST))) {
        pending.push(p);
        continue;
      }
      const res = await request(ORIGIN + p);
      if (target.live && res.status === 404 && !STRICT_URLS) {
        pending.push(p);
        continue;
      }
      check(res.status === 200 && html(res), `${p} → ${res.status}, expected 200 HTML`);
      check(res.body.includes(`<html lang="${r.LOCALES[lang].htmlLang}"`), `${p} is not the ${lang} page`);
    }
    if (!target.live && existsSync(pathToDistFile(home, DIST))) {
      await expectRedirect(`${ORIGIN}${home}/`, `${ORIGIN}${home}`, '(language home, trailing slash)');
      await expectRedirect(`${ORIGIN}${home}.html`, `${ORIGIN}${home}`, '(language home .html)');
      await expectRedirect(`${ORIGIN}${home}/about-us/`, `${ORIGIN}${home}/about-us`, '(translated page, trailing slash)');
    }
  }
}

const REQUIRED_HEADERS = {
  'strict-transport-security': /^max-age=31536000; includeSubDomains$/,
  'x-content-type-options': /^nosniff$/,
  'x-frame-options': /^DENY$/,
  'referrer-policy': /^strict-origin-when-cross-origin$/,
  'cross-origin-opener-policy': /^same-origin$/,
  'permissions-policy': /^camera=\(\), microphone=\(\), geolocation=\(\)[^\\"]*$/,
  'content-security-policy': /default-src 'self'.*object-src 'none'.*base-uri 'self'.*form-action 'self' https:\/\/checkout\.stripe\.com.*frame-ancestors 'none'/,
};

function headerChecks(r, label) {
  for (const [name, re] of Object.entries(REQUIRED_HEADERS)) {
    check(re.test(r.headers[name] || ''), `${label}: header ${name} = ${JSON.stringify(r.headers[name])} does not match ${re}`);
  }
  const csp = r.headers['content-security-policy'] || '';
  check(!/preload/.test(r.headers['strict-transport-security'] || ''), `${label}: HSTS must not use preload yet`);
  check(!/unsafe-eval/.test(csp), `${label}: CSP must not allow unsafe-eval`);
  check(!/server|php/i.test(r.headers['x-powered-by'] || ''), `${label}: X-Powered-By leaks`);
}

async function securityChecks() {
  const home = await request(`${ORIGIN}/`);
  headerChecks(home, '/ (200)');
  const strict = await request(`${ORIGIN}/${target.live ? 'about-us' : '__fx-page'}`);
  headerChecks(strict, 'normal page');
  const strictCsp = strict.headers['content-security-policy'] || '';
  check(/script-src 'self';/.test(strictCsp) && !/unsafe-inline|elfsight/.test(strictCsp),
    `normal page CSP must be strict (no unsafe-inline, no Elfsight): ${strictCsp}`);
  const homeCsp = home.headers['content-security-policy'] || '';
  // homepage shows reviews from our own data (2026-12-20): it gets the strict CSP like every other page
  check(/script-src 'self';/.test(homeCsp) && !/unsafe-inline|elfsight/.test(homeCsp), `homepage CSP must be strict: ${homeCsp}`);
  check((home.headers['content-security-policy'] || '').split(',').length === 1, 'homepage has more than one CSP header');
  if (!target.live || existsSync(pathToDistFile('/reviews', DIST))) {
    // Elfsight removed 2026-12-21: /reviews gets the same strict CSP as every page
    const reviews = await request(`${ORIGIN}/reviews`);
    if (reviews.status === 200) {
      const rc = reviews.headers['content-security-policy'] || '';
      check(rc === strictCsp && !/elfsight|unsafe-inline/.test(rc), `/reviews CSP must be the strict one: ${rc}`);
    }
  }
  headerChecks(await request(`${ORIGIN}/does-not-exist`), '404 response');
  headerChecks(await request(`http://www.${HOST}/${target.live ? 'about-us' : '__fx-page'}`), '301 response');

  if (target.live) {
    for (const p of ['/.env', '/.git/config', '/composer.json', '/package.json', '/README.md']) {
      const r = await request(ORIGIN + p);
      check(r.status === 403 || r.status === 404, `${p} → ${r.status}, expected 403/404`);
    }
    return;
  }
  for (const p of ['/.env', '/.git/config', '/.htaccess', '/README.md', '/dump.sql', '/backup.zip', '/error.log',
    '/package.json', '/composer.json', '/app.js.map', '/api/config.php', '/api/_bootstrap.php', '/api/lib/stripe.php',
    '/api/data/ratelimit.json', '/api/notes.txt', '/api/', '/api']) {
    const r = await request(ORIGIN + p);
    check(r.status === 403 || r.status === 404, `${p} → ${r.status}, expected 403/404 (must not be served)`);
    check(!/secret|readme|select 1|\[core\]/i.test(r.body), `${p} leaked its content`);
  }
  const acme = await request(`http://${HOST}/.well-known/acme-challenge/__fx-token`);
  check(acme.status === 200 && acme.body === 'acme-ok', `ACME challenge over http → ${acme.status} (SSL renewal must keep working)`);
  // PHP endpoint reachable at its exact URL, not rewritten or redirected.
  // (No PHP in the test container, so the file is served raw; on Hostinger it runs.)
  const ping = await request(`${ORIGIN}/api/fx-ping.php`);
  check(ping.status === 200, `/api/fx-ping.php → ${ping.status}, expected 200 (API endpoint must stay reachable)`);
  check(/noindex/.test(ping.headers['x-robots-tag'] || ''), '/api/* responses should carry X-Robots-Tag noindex');
  const err = await request(`${ORIGIN}/nope-${Date.now()}`);
  check(!/Apache\/\d/.test(err.body), 'error page leaks the Apache version');
}

async function cachingChecks() {
  if (target.live) return;
  const page = await request(`${ORIGIN}/__fx-page`, { headers: { 'Accept-Encoding': 'gzip' } });
  check(page.headers['cache-control'] === 'no-cache', `HTML Cache-Control = ${page.headers['cache-control']}, expected no-cache`);
  check(page.headers['content-encoding'] === 'gzip', `HTML not compressed (content-encoding ${page.headers['content-encoding']})`);
  const asset = await request(`${ORIGIN}/_astro/__fx.Ab12Cd34.css`, { headers: { 'Accept-Encoding': 'gzip' } });
  check(asset.headers['cache-control'] === 'public, max-age=31536000, immutable', `/_astro/* Cache-Control = ${asset.headers['cache-control']}`);
  const img = await request(`${ORIGIN}/__fx-image.webp`);
  check(img.headers['cache-control'] === 'public, max-age=2592000', `image Cache-Control = ${img.headers['cache-control']}`);
  const robots = await request(`${ORIGIN}/robots.txt`);
  check(robots.status === 200 && /User-agent/i.test(robots.body), `/robots.txt → ${robots.status}`);
  check(robots.headers['cache-control'] === 'public, max-age=3600', `robots.txt Cache-Control = ${robots.headers['cache-control']}`);
  const sm = await request(`${ORIGIN}/sitemap-index.xml`);
  check(sm.status === 200, `/sitemap-index.xml → ${sm.status}`);
}

// ── docker plumbing ──────────────────────────────────────────────────────────
export function stageSite(extraFiles = FIXTURES) {
  if (!existsSync(join(DIST, 'index.html'))) throw new Error('dist/ missing: run `npm run build` first');
  if (existsSync('public/.htaccess') && readFileSync('public/.htaccess', 'utf8') !== readFileSync(join(DIST, '.htaccess'), 'utf8')) {
    throw new Error('dist/.htaccess differs from public/.htaccess: run `npm run build` first');
  }
  const dir = mkdtempSync(join(tmpdir(), 'osfi-htaccess-'));
  cpSync(DIST, dir, { recursive: true });
  for (const [rel, content] of Object.entries(extraFiles)) {
    const file = join(dir, rel);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
  // mkdtemp is 0700; Apache in the container runs as another user and must read it.
  if (process.platform !== 'win32') execFileSync('chmod', ['-R', 'a+rX', dir]);
  return dir;
}

function docker(args, opts = {}) {
  return execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...opts }).trim();
}

export async function startApache(dir, name = CONTAINER) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  docker(['build', '-q', '-t', IMAGE_TAG, join(root, 'tests', 'apache')], { stdio: ['ignore', 'pipe', 'inherit'] });
  docker(['run', '-d', '--rm', '--name', name, '-p', '127.0.0.1::80', '-p', '127.0.0.1::443',
    '-v', `${dir}:/usr/local/apache2/htdocs:ro`, IMAGE_TAG]);
  const port = (p) => Number(docker(['port', name, `${p}/tcp`]).split('\n')[0].split(':').pop());
  const t = { httpPort: port(80), httpsPort: port(443), ca: docker(['exec', name, 'cat', '/usr/local/apache2/conf/test.crt']) };
  for (let i = 0; i < 50; i++) {
    try {
      await new Promise((ok, bad) => http.get({ host: '127.0.0.1', port: t.httpPort, path: '/robots.txt', timeout: 1000 }, (res) => { res.resume(); ok(); }).on('error', bad));
      return t;
    } catch {
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  console.error(spawnSync('docker', ['logs', name], { encoding: 'utf8' }).stderr);
  throw new Error('Apache container did not start');
}

export function stopApache(name = CONTAINER) {
  spawnSync('docker', ['rm', '-f', name], { stdio: 'ignore' });
}

// ── main ─────────────────────────────────────────────────────────────────────
const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const live = process.argv.includes('--live');
  let dir;
  try {
    if (live) {
      target = { live: true };
      console.log(`Testing live site ${ORIGIN} (read-only GETs)…`);
    } else {
      dir = stageSite();
      target = await startApache(dir);
      console.log(`Apache up: http :${target.httpPort}, https :${target.httpsPort}`);
      const logs = spawnSync('docker', ['logs', CONTAINER], { encoding: 'utf8' });
      if (/\.htaccess:/.test(logs.stderr)) throw new Error(`.htaccess error:\n${logs.stderr}`);
    }
    // .htaccess syntax errors show up as 500 on every request.
    const probe = await request(`${ORIGIN}/`);
    if (probe.status === 500) throw new Error('500 on / — .htaccess syntax error? ' + spawnSync('docker', ['logs', CONTAINER], { encoding: 'utf8' }).stderr);

    await canonicalChecks(live ? '/about-us' : '/__fx-page');
    if (!live) await cleanUrlChecks();
    await errorPageChecks();
    await legacyChecks();
    await languageChecks();
    await securityChecks();
    await cachingChecks();
    if (!live) {
      const errors = spawnSync('docker', ['logs', CONTAINER], { encoding: 'utf8' }).stderr
        .split('\n').filter((l) => /AH00526|AH00529|Invalid command|RewriteRule: |RewriteCond: |\[alert\]|\[crit\]/.test(l));
      check(errors.length === 0, `Apache logged .htaccess problems:\n${errors.join('\n')}`);
    }
  } catch (err) {
    failures.push(String(err?.stack || err));
  } finally {
    if (!live) stopApache();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }

  const keepTotal = legacyUrls().filter((e) => e.action === 'keep').length;
  console.log(`\n${passed} checks passed, ${failures.length} failed.`);
  if (pending.length) {
    const msg = `${pending.length} expected page(s) not built yet (legacy 'keep' URLs: ${keepTotal}, plus /404): ${pending.slice(0, 8).join(', ')}${pending.length > 8 ? ', …' : ''}`;
    if (STRICT_URLS) failures.push(`STRICT_URLS=1: ${msg}`);
    else console.log(`⏳ ${msg}\n   (set STRICT_URLS=1 to make this a failure — required before launch)`);
  }
  for (const f of failures) console.error(`✗ ${f}`);
  process.exit(failures.length ? 1 : 0);
}
