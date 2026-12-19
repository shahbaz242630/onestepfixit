// Smoke tests on the built site (dist/). Run after `npm run build`.
// Grows into the full SEO/GEO + security audit as pages are added.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';

const DIST = 'dist';

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

test('build output exists with a homepage', () => {
  assert.ok(existsSync(join(DIST, 'index.html')), 'dist/index.html missing — run npm run build');
});

test('no secret-bearing or debug files in the build', () => {
  const banned = /(^|[\\/])\.env|\.(pem|key|p12|pfx|sql|bak|log|map|zip)$|config\.php$/i;
  const bad = walk(DIST).filter((f) => banned.test(f));
  assert.deepEqual(bad, [], `forbidden files in dist: ${bad.join(', ')}`);
});

test('no Stripe secret keys in any built file', () => {
  const text = walk(DIST)
    .filter((f) => ['.html', '.js', '.css', '.json', '.txt', '.xml'].includes(extname(f)))
    .map((f) => readFileSync(f, 'utf8'))
    .join('\n');
  assert.doesNotMatch(text, /\b(sk|rk)_(live|test)_[A-Za-z0-9]{8,}/, 'Stripe secret key found in build');
  assert.doesNotMatch(text, /\bwhsec_[A-Za-z0-9]{8,}/, 'Stripe webhook secret found in build');
});
