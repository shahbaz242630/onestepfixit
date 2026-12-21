// Real "last modified" dates for sitemap <lastmod>. Never the build time.
//
// Google only uses lastmod when it is "consistently and verifiably accurate";
// a build-time date on every URL is fake freshness (SEO_GEO_HANDOFF §5 #9).
// So for each URL we use, in order:
//   1. Blog posts (src/content/blog/**): frontmatter updatedDate → pubDate.
//   2. Other content entries (src/content/<collection>/<slug>.md[x]): frontmatter
//      updatedDate, else the git date of the last commit that touched the file.
//   3. Static route files (src/pages/<path>.astro|.md|.mdx|/index.*): the git
//      date of the last commit that touched that file.
//   4. Pages built from data by a dynamic template (/<slug>/details, /emergency/checkout/1):
//      the newest git date among the data files and the template they are built from.
//      If any of those files has no trustworthy date, the page gets none.
//   5. Anything else: no lastmod at all (omitting is honest; faking is not).
//
// Git dates need full history. In a shallow clone every file would look like it
// was edited in the latest commit, so git dates are skipped entirely there
// (CI must check out with fetch-depth: 0 for git-based dates to appear).

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const ROOT = process.cwd();
const toPosix = (p) => p.split(sep).join('/');

function walk(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

function git(args) {
  try {
    return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return null;
  }
}

/** Map of repo-relative posix path → ISO date of the last commit touching it. */
export function gitDates() {
  const shallow = git(['rev-parse', '--is-shallow-repository']);
  if (shallow === null || shallow.trim() !== 'false') {
    if (shallow !== null) console.warn('[lastmod] shallow git clone: git-based lastmod dates omitted (use fetch-depth: 0)');
    return new Map();
  }
  const out = git(['log', '--format=@@%cI', '--name-only', '--no-renames', '--', 'src']);
  const dates = new Map();
  if (!out) return dates;
  let current = null;
  for (const line of out.split('\n')) {
    if (line.startsWith('@@')) current = line.slice(2).trim();
    else if (line.trim() && current && !dates.has(line.trim())) dates.set(line.trim(), current); // newest first
  }
  // Files with uncommitted changes have no trustworthy commit date yet.
  const dirty = git(['status', '--porcelain', '--', 'src']) || '';
  for (const line of dirty.split('\n')) {
    const file = line.slice(3).trim();
    if (file) dates.delete(file);
  }
  return dates;
}

/** Minimal frontmatter reader: top-level `key: value` lines only. */
export function frontmatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  const data = {};
  if (!m) return data;
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line);
    if (kv) data[kv[1]] = kv[2].replace(/^['"]|['"]$/g, '').trim();
  }
  return data;
}

function validDate(value) {
  if (!value) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime()) || d.getTime() > Date.now() + 86_400_000) return null;
  return d;
}

const UPDATED_KEYS = ['updatedDate', 'updated', 'modifiedDate', 'lastModified', 'dateModified'];
const PUBLISHED_KEYS = ['pubDate', 'publishDate', 'date', 'datePublished'];

/** Build Map(urlPath → Date). urlPath has no trailing slash; homepage is "/". */
export function buildLastmodIndex() {
  const dates = gitDates();
  const gitDate = (abs) => validDate(dates.get(toPosix(relative(ROOT, abs))));
  const index = new Map();

  // 1 + 2: content collections. Blog posts live at the site root: /{slug}.
  const contentDir = join(ROOT, 'src', 'content');
  for (const file of walk(contentDir).filter((f) => /\.(md|mdx)$/.test(f))) {
    const rel = toPosix(relative(contentDir, file));
    const [collection] = rel.split('/');
    const fm = frontmatter(readFileSync(file, 'utf8'));
    if (fm.draft === 'true') continue;
    const slug = fm.slug || rel.slice(collection.length + 1).replace(/\.(md|mdx)$/, '').replace(/\/index$/, '');
    const updated = UPDATED_KEYS.map((k) => validDate(fm[k])).find(Boolean);
    const published = PUBLISHED_KEYS.map((k) => validDate(fm[k])).find(Boolean);
    const date = collection === 'blog' ? updated || published : updated || gitDate(file);
    if (!date) continue;
    // Blog → /{slug}; services collection (if any) → /{slug}/details.
    const url = collection === 'blog' ? `/${slug}` : collection === 'services' ? `/${slug}/details` : null;
    if (url) index.set(url, date);
  }

  // 3: static route files (dynamic [param] routes are covered by content above). A page whose
  //    template lives in src/views/ (shared by every language) also counts that template's date.
  const pagesDir = join(ROOT, 'src', 'pages');
  const latest = (...ds) => ds.filter(Boolean).sort((a, b) => b - a)[0] ?? null;
  const viewOf = (file) => {
    const m = /from '(?:\.\.\/)+views\/([\w-]+\.astro)'/.exec(readFileSync(file, 'utf8'));
    return m ? join(ROOT, 'src', 'views', m[1]) : null;
  };
  for (const file of walk(pagesDir).filter((f) => /\.(astro|md|mdx)$/.test(f))) {
    const rel = toPosix(relative(pagesDir, file)).replace(/\.(astro|md|mdx)$/, '');
    if (rel.includes('[')) continue;
    const url = rel === 'index' ? '/' : '/' + rel.replace(/\/index$/, '');
    const view = viewOf(file);
    const date = latest(gitDate(file), view && gitDate(view));
    if (date && !index.has(url)) index.set(url, date);
  }

  // 4: data-built pages from dynamic routes. Newest source wins; any undated source → no date.
  const newest = (files) => {
    let best = null;
    for (const f of files) {
      const abs = join(ROOT, ...f.split('/'));
      if (!existsSync(abs)) continue;
      const d = gitDate(abs);
      if (!d) return null;
      if (!best || d > best) best = d;
    }
    return best;
  };
  const shared = ['src/data/pricing.json', 'src/data/services.json'];
  const servicesFile = join(ROOT, 'src', 'data', 'services.json');
  const services = existsSync(servicesFile) ? JSON.parse(readFileSync(servicesFile, 'utf8')) : [];
  for (const s of services) {
    if (!s.hasDetailsPage) continue;
    const url = `/${s.slug}/details`;
    const date = newest([`src/data/service-content/${s.slug}.json`, ...shared, 'src/pages/[service]/details.astro', 'src/views/ServicePage.astro']);
    if (date && !index.has(url)) index.set(url, date);
  }
  const em = newest([...shared, 'src/data/site.json', 'src/pages/[service]/checkout/1.astro']);
  if (em && !index.has('/emergency/checkout/1')) index.set('/emergency/checkout/1', em);

  // 5: translated pages (/ar/about-us …): newest of the English page's date and the language's
  //    dictionaries (src/i18n/ui/<lang>.json, src/i18n/content/<lang>/**).
  const i18nConfig = join(ROOT, 'src', 'i18n', 'locales.json');
  if (existsSync(i18nConfig)) {
    const cfg = JSON.parse(readFileSync(i18nConfig, 'utf8'));
    const translated = [...cfg.translated, ...services.filter((s) => s.hasDetailsPage).map((s) => `/${s.slug}/details`)];
    for (const [lang, loc] of Object.entries(cfg.locales)) {
      if (lang === cfg.default || !loc.ready) continue;
      const dict = latest(
        gitDate(join(ROOT, 'src', 'i18n', 'ui', `${lang}.json`)),
        ...walk(join(ROOT, 'src', 'i18n', 'content', lang)).map(gitDate),
      );
      for (const en of translated) {
        const date = latest(index.get(en), dict);
        if (date) index.set(en === '/' ? loc.prefix : `${loc.prefix}${en}`, date);
      }
    }
  }
  return index;
}
