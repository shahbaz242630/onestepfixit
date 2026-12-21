// Translation stale guard. Run after `npm run build`.
//
//   node scripts/translations.mjs          check (CI: tests/translations.test.mjs runs the same check)
//   node scripts/translations.mjs --write  record the current state after updating translations
//
// Each built page's visible text (title + meta description + <main> text, tags stripped,
// whitespace collapsed) is fingerprinted (sha256, first 16 hex). src/i18n/translated-from.json
// keeps, per translated page, the fingerprint of the English page it was translated from
// and of the translation itself:  { "/ar/about-us": { "en": "<hash>", "own": "<hash>" } }
//
// Check fails when: an English page changed since its translations were recorded; a
// translated page is missing from the build; a built translation has no record; a record is
// orphaned; or a page lacks its hreflang alternates.
// --write records every page, but REFUSES a page whose English changed while the translation
// did not (translate first, then record). If you checked that such a translation is still right
// (e.g. the English change was a typo or a word the translation already had), accept it
// explicitly: --write --accept=/ar/plumbing-and-electrician/details[,/other/path].
// Workflow: src/i18n/README.md.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { pathToDistFile, ORIGIN } from './url-rules.mjs';
import { routing } from './i18n-routing.mjs';

export const RECORD_FILE = 'src/i18n/translated-from.json';

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decode = (s) =>
  s.replace(/&(?:#(\d+)|#x([0-9a-f]+)|(amp|lt|gt|quot|apos|nbsp));/gi, (m, dec, hex, name) =>
    dec ? String.fromCodePoint(Number(dec)) : hex ? String.fromCodePoint(parseInt(hex, 16)) : ENTITIES[name.toLowerCase()]);

/** Remove tags until stable (CodeQL-safe fixed point). */
function stripTags(s) {
  let prev;
  do {
    prev = s;
    s = s.replace(/<[^>]*>/g, ' ');
  } while (s !== prev);
  return s.replace(/[<>]/g, ' ');
}
function stripScriptsAndStyles(html) {
  let prev;
  let out = html;
  do {
    prev = out;
    out = out.replace(/<(script|style)\b[\s\S]*?<\/\1\b[^>]*>/gi, '');
  } while (out !== prev);
  return out;
}

/** The text a visitor reads: title + meta description + <main>. */
export function visibleText(html) {
  const title = /<title>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? '';
  const desc = /<meta name="description" content="([^"]*)"/i.exec(html)?.[1] ?? '';
  const main = /<main\b[^>]*>([\s\S]*)<\/main>/i.exec(stripScriptsAndStyles(html))?.[1] ?? '';
  return decode(stripTags(`${title} ${desc} ${main}`)).replace(/\s+/g, ' ').trim();
}

export const fingerprint = (html) => createHash('sha256').update(visibleText(html)).digest('hex').slice(0, 16);

const readHtml = (dist, path) => {
  const f = pathToDistFile(path, dist);
  return existsSync(f) ? readFileSync(f, 'utf8') : null;
};

/** hreflang links of a page: Map(hreflang → absolute href) */
export function hreflangs(html) {
  const out = new Map();
  for (const m of html.matchAll(/<link\b[^>]*rel="alternate"[^>]*>/gi)) {
    const hl = /hreflang="([^"]+)"/.exec(m[0])?.[1];
    const href = /href="([^"]+)"/.exec(m[0])?.[1];
    if (hl && href) out.set(hl, href);
  }
  return out;
}

const abs = (p) => (p === '/' ? `${ORIGIN}/` : `${ORIGIN}${p}`);

/**
 * Inspect the build. Returns { problems: string[], current: record } where `current` is the
 * record --write would store.
 */
export function inspect({ root = '.', dist = join(root, 'dist') } = {}) {
  const r = routing(root);
  const file = join(root, RECORD_FILE);
  const saved = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  const problems = [];
  const refused = [];
  const current = {};

  for (const en of r.TRANSLATED) {
    const enHtml = readHtml(dist, en);
    if (!enHtml) {
      problems.push(`${en}: English page missing from the build`);
      continue;
    }
    const enHash = fingerprint(enHtml);
    checkAlternates(r, en, enHtml, problems);
    for (const lang of r.TRANSLATIONS) {
      const path = r.pathIn(en, lang);
      const html = readHtml(dist, path);
      if (!html) {
        problems.push(`${path}: translation missing from the build`);
        continue;
      }
      checkAlternates(r, path, html, problems);
      const own = fingerprint(html);
      const rec = saved[path];
      current[path] = { en: enHash, own };
      if (!rec) {
        problems.push(`${path}: no record in ${RECORD_FILE} (translate, build, then run --write)`);
      } else if (rec.en !== enHash) {
        problems.push(`${path}: English page ${en} changed since this translation was recorded — update the translation`);
        if (rec.own === own) refused.push(path);
      } else if (rec.own !== own) {
        problems.push(`${path}: translation changed since it was recorded (run --write)`);
      }
    }
  }
  for (const path of Object.keys(saved)) {
    if (!(path in current)) problems.push(`${path}: orphaned record in ${RECORD_FILE} (page no longer built)`);
  }
  return { problems, refused, current };
}

function checkAlternates(r, path, html, problems) {
  const want = r.alternatesOf(path);
  const have = hreflangs(html);
  for (const a of want) {
    if (have.get(a.hreflang) !== abs(a.path)) problems.push(`${path}: missing hreflang ${a.hreflang} → ${abs(a.path)}`);
  }
  for (const hl of have.keys()) {
    if (!want.some((a) => a.hreflang === hl)) problems.push(`${path}: unexpected hreflang ${hl}`);
  }
  const noindex = /<meta name="robots" content="[^"]*noindex/i.test(html);
  if (noindex === r.isIndexable(path)) problems.push(`${path}: robots noindex should be ${!r.isIndexable(path)}`);
}

/** Placeholders ({name}) and HTML tags must be the same in a key and its translation. */
export function phraseProblems(dict, where) {
  const sig = (s) => [
    [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(','),
    [...s.matchAll(/<\/?([a-z]+)\b[^>]*>/gi)].map((m) => m[0].replace(/"[^"]*"/g, '""')).join(''),
  ].join('|');
  const out = [];
  for (const [en, tr] of Object.entries(dict)) {
    if (en.startsWith('_')) continue;
    if (typeof tr !== 'string' || !tr.trim()) out.push(`${where}: empty translation for ${JSON.stringify(en)}`);
    else if (sig(en) !== sig(tr)) out.push(`${where}: placeholders/tags differ for ${JSON.stringify(en)}`);
  }
  return out;
}

// ── CLI ──────────────────────────────────────────────────────────────────────
const isMain = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) {
  const write = process.argv.includes('--write');
  if (!existsSync('dist')) {
    console.error('dist/ missing: run `npm run build` first');
    process.exit(1);
  }
  const { problems, refused: all, current } = inspect();
  const accepted = (process.argv.find((a) => a.startsWith('--accept='))?.slice(9) ?? '').split(',').filter(Boolean);
  const refused = all.filter((p) => !accepted.includes(p));
  if (write) {
    if (refused.length) {
      console.error(
        `Refused: the English changed but these translations did not:\n  - ${refused.join('\n  - ')}\n` +
          'Update them, or if you checked they are still right: --write --accept=<path>[,<path>]',
      );
      process.exit(1);
    }
    const sorted = Object.fromEntries(Object.entries(current).sort(([a], [b]) => a.localeCompare(b)));
    writeFileSync(RECORD_FILE, `${JSON.stringify(sorted, null, 2)}\n`);
    const left = inspect().problems;
    console.log(`Recorded ${Object.keys(sorted).length} translated pages in ${RECORD_FILE}.`);
    if (left.length) {
      console.error(`Still failing:\n  - ${left.join('\n  - ')}`);
      process.exit(1);
    }
  } else if (problems.length) {
    console.error(`Translation check failed (${problems.length}):\n  - ${problems.join('\n  - ')}`);
    process.exit(1);
  } else {
    console.log(`Translations OK: ${Object.keys(current).length} translated pages up to date.`);
  }
}
