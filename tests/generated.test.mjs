// Generated files must be committed up to date (CI fails on drift).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { applyBlock, generateBlock, HTACCESS } from '../scripts/gen-redirects.mjs';
import { generateLlms, LLMS } from '../scripts/gen-llms.mjs';
import { KEY, KEY_FILE } from '../scripts/indexnow.mjs';

test('public/.htaccess legacy-redirect block matches src/data/legacy-urls.json', () => {
  const current = readFileSync(HTACCESS, 'utf8');
  assert.equal(applyBlock(current, generateBlock()), current, 'stale: run `npm run gen:redirects` and commit public/.htaccess');
});

test('public/llms.txt matches src/data/site.json + services.json', () => {
  assert.equal(readFileSync(LLMS, 'utf8'), generateLlms(), 'stale: run `npm run gen:llms` and commit public/llms.txt');
});

test('IndexNow key file exists, holds the key, and is the only key file', () => {
  assert.match(KEY, /^[0-9a-f]{32}$/);
  assert.ok(existsSync(`public/${KEY_FILE}`), `public/${KEY_FILE} missing`);
  assert.equal(readFileSync(`public/${KEY_FILE}`, 'utf8').trim(), KEY);
  assert.deepEqual(readdirSync('public').filter((f) => f.endsWith('-indexnow.txt')), [KEY_FILE]);
});
