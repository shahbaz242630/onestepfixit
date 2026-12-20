// The CSP in public/.htaccess is strict (script-src 'self'; style-src 'self').
// These checks catch, at build time, any HTML a browser would block under it,
// instead of finding out from broken pages in production.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pages, problems, scripts, stripScriptsAndStyles, tags } from './helpers.mjs';

// Pages that carry the wider Elfsight policy (see .htaccess). Inline styles are
// still not allowed in OUR markup there; only Elfsight's own runtime styles are.
const ELFSIGHT_PAGES = new Set(['/reviews']); // homepage uses our own reviews strip since 2026-12-20
const ELFSIGHT_SCRIPT = 'https://static.elfsight.com/platform/platform.js';

test('no inline <script> (except JSON-LD), no inline <style>, no style="" or on*="" attributes', () => {
  const p = problems();
  for (const page of pages()) {
    for (const s of scripts(page.html)) {
      const type = (s.attrs.type || '').toLowerCase();
      if (type === 'application/ld+json') continue;
      if (!s.attrs.src && s.body.trim()) p.add(`${page.path}: inline <script${type ? ` type="${type}"` : ''}> (move it to a file; Astro bundles <script> in components)`);
      if (s.attrs.src && /^(https?:)?\/\//.test(s.attrs.src)) {
        const allowed = ELFSIGHT_PAGES.has(page.path) && s.attrs.src === ELFSIGHT_SCRIPT;
        if (!allowed) p.add(`${page.path}: third-party script ${s.attrs.src} (not allowed by the CSP)`);
      }
    }
    if (/<style\b/i.test(page.html)) p.add(`${page.path}: inline <style> (build.inlineStylesheets must stay 'never')`);
    const body = stripScriptsAndStyles(page.html);
    for (const m of body.matchAll(/<(\w+)\b[^>]*\sstyle\s*=/gi)) p.add(`${page.path}: style="" attribute on <${m[1]}> (use a class)`);
    for (const m of body.matchAll(/<(\w+)\b[^>]*\s(on[a-z]+)\s*=/gi)) p.add(`${page.path}: inline event handler ${m[2]} on <${m[1]}>`);
    for (const a of tags(page.html, 'a')) if (/^javascript:/i.test(a.attrs.href || '')) p.add(`${page.path}: javascript: URL`);
    for (const f of tags(page.html, 'iframe')) p.add(`${page.path}: <iframe src="${f.attrs.src}"> (frame-src is 'none')`);
    for (const f of tags(page.html, 'form')) {
      const action = f.attrs.action || '';
      if (action && !/^\/(?!\/)/.test(action) && !action.startsWith('https://checkout.stripe.com/')) {
        p.add(`${page.path}: form action "${action}" not allowed by form-action`);
      }
    }
  }
  assert.equal(p.list.length, 0, p.message('CSP violations in built HTML'));
});

test('.htaccess keeps the required security headers and policies', () => {
  const ht = readFileSync('public/.htaccess', 'utf8');
  const must = [
    /Header always set Strict-Transport-Security "max-age=31536000; includeSubDomains"/,
    /Header always set X-Content-Type-Options "nosniff"/,
    /Header always set X-Frame-Options "DENY"/,
    /Header always set Referrer-Policy "strict-origin-when-cross-origin"/,
    /Header always set Cross-Origin-Opener-Policy "same-origin"/,
    /Header always set Permissions-Policy "camera=\(\), microphone=\(\), geolocation=\(\)/,
    /ServerSignature Off/,
    /Options -Indexes/,
    /ErrorDocument 404 \/404\.html/,
  ];
  for (const re of must) assert.match(ht, re);
  // LiteSpeed emits \" literally inside a header value, and browsers then drop the
  // whole Permissions-Policy. Keep every security header free of nested quotes.
  for (const m of ht.matchAll(/^\s*Header always set (\S+) "((?:[^"\\]|\\.)*)"/gm)) {
    assert.ok(!m[2].includes('\\'), `${m[1]} header must not contain backslash escapes: ${m[2]}`);
  }
  assert.match(ht, /Header always unset X-Powered-By/, 'X-Powered-By (PHP version) must be removed');
  const csps = [...ht.matchAll(/Header always set Content-Security-Policy "([^"]+)"/g)].map((m) => m[1]);
  assert.equal(csps.length, 2, 'expected exactly two CSPs (strict + Elfsight pages)');
  for (const csp of csps) {
    for (const d of ["default-src 'self'", "object-src 'none'", "base-uri 'self'", "frame-ancestors 'none'",
      "form-action 'self' https://checkout.stripe.com", 'upgrade-insecure-requests']) {
      assert.ok(csp.includes(d), `CSP missing ${d}: ${csp}`);
    }
    assert.ok(!/unsafe-eval|script-src[^;]*unsafe-inline|\*/.test(csp), `CSP too broad: ${csp}`);
  }
  assert.ok(!/elfsight|unsafe-inline/.test(csps[0]), 'first (site-wide) CSP must stay strict');
  assert.ok(!/preload/.test(ht.match(/Strict-Transport-Security "[^"]+"/)[0]), 'no HSTS preload yet');
});
