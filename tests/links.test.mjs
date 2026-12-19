// Every internal link, image, script and form action in the built site must resolve.
// Run after `npm run build`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const DIST = 'dist';

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

/** Does a root-relative URL path resolve to a built file (format: 'file') or a PHP endpoint? */
function resolves(path) {
  if (path === '/') return existsSync(join(DIST, 'index.html'));
  const clean = decodeURIComponent(path).replace(/\/+$/, '');
  if (/^\/api\/[a-z-]+\.php$/.test(clean)) return existsSync(join('server', clean)); // deployed from server/api
  const file = join(DIST, clean);
  return (
    (existsSync(file) && statSync(file).isFile()) ||
    existsSync(`${file}.html`) ||
    existsSync(join(file, 'index.html'))
  );
}

const pages = walk(DIST).filter((f) => f.endsWith('.html'));

test('every internal href/src/action in dist resolves', () => {
  const broken = [];
  for (const file of pages) {
    const html = readFileSync(file, 'utf8');
    const refs = [...html.matchAll(/\s(?:href|src|action|srcset)="([^"]+)"/g)].flatMap((m) =>
      m[1].split(',').map((s) => s.trim().split(/\s+/)[0]),
    );
    for (const ref of refs) {
      if (!ref.startsWith('/') || ref.startsWith('//')) continue;
      const path = ref.replace(/[?#].*$/, '') || '/';
      if (!resolves(path)) broken.push(`${relative(DIST, file).split(sep).join('/')} → ${ref}`);
    }
  }
  assert.deepEqual([...new Set(broken)], []);
});

test('no internal links with a trailing slash or to the old .com domain', () => {
  for (const file of pages) {
    const html = readFileSync(file, 'utf8');
    assert.doesNotMatch(html, /href="\/[^"?#]+\/"/, `${file}: trailing-slash link`);
    assert.doesNotMatch(html, /href="https?:\/\/(www\.)?onestepfixit\.com/i, `${file}: link to .com`);
  }
});
