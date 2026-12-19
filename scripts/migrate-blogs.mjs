#!/usr/bin/env node
// Migrates the old Laravel blog (DB export JSON + image folder) into the Astro
// content collection: src/content/blog/<slug>.md + src/assets/blog/<slug>.webp
//
// Usage:
//   node scripts/migrate-blogs.mjs <blogs.json> <old-images-dir>
//   BLOG_EXPORT=... BLOG_IMAGES_DIR=... node scripts/migrate-blogs.mjs
//
// The export and the old site are local-only (never committed). No secrets are
// read or needed. Re-running overwrites the generated files, so content edits
// made later in src/content/blog/ would be lost — run this only for the initial
// migration (or with --force on a clean tree).

import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import TurndownService from 'turndown';
import sharp from 'sharp';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_MD = join(ROOT, 'src/content/blog');
const OUT_IMG = join(ROOT, 'src/assets/blog');

const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const FORCE = process.argv.includes('--force');
const EXPORT = args[0] || process.env.BLOG_EXPORT;
const IMAGES = args[1] || process.env.BLOG_IMAGES_DIR;
if (!EXPORT || !IMAGES) {
  console.error('Usage: node scripts/migrate-blogs.mjs <blogs.json> <old-images-dir>  (or BLOG_EXPORT / BLOG_IMAGES_DIR)');
  process.exit(1);
}
if (!FORCE && existsSync(OUT_MD) && readdirSync(OUT_MD).some((f) => f.endsWith('.md'))) {
  console.error(`${OUT_MD} already has posts. Re-run with --force to overwrite them.`);
  process.exit(1);
}

const services = JSON.parse(readFileSync(join(ROOT, 'src/data/services.json'), 'utf8'));
const serviceSlugs = new Set(services.map((s) => s.slug));
const posts = JSON.parse(readFileSync(EXPORT, 'utf8')).filter((p) => p.status === 'Published');
const blogSlugs = new Set(posts.map((p) => p.slug));
// The old CMS reused one boilerplate meta description (and some titles) across many posts.
const countBy = (key) => posts.reduce((m, p) => m.set(clean(p[key]), (m.get(clean(p[key])) || 0) + 1), new Map());
const usedMetaTitles = new Set();

const report = { encoding: {}, links: {}, unknownLinks: [], descDerived: [], titleShortened: [], images: [], problems: [] };
const bump = (obj, key) => (obj[key] = (obj[key] || 0) + 1);

// ── encoding ────────────────────────────────────────────────────────────────
// UTF-8 bytes decoded as Windows-1252 ("mojibake"). Longest sequences first.
const MOJIBAKE = [
  ['â€™', '’'], ['â€˜', '‘'], ['â€œ', '“'], ['â€\u009d', '”'], ['â€', '”'],
  ['â€“', '–'], ['â€”', '—'], ['â€¦', '…'], ['â€¢', '•'],
  ['Ã©', 'é'], ['Ã¨', 'è'], ['Ã¢', 'â'], ['Ã®', 'î'], ['Ã´', 'ô'], ['Ã¼', 'ü'], ['Ã¶', 'ö'], ['Ã¤', 'ä'],
  ['Â°', '°'], ['Â ', ' '], ['Â', ''],
];
MOJIBAKE.sort((a, b) => b[0].length - a[0].length);

function fixEncoding(s, slug) {
  if (!s) return s;
  let out = s;
  for (const [bad, good] of MOJIBAKE) {
    if (out.includes(bad)) {
      const n = out.split(bad).length - 1;
      report.encoding[`${bad} → ${good || '(removed)'}`] = (report.encoding[`${bad} → ${good || '(removed)'}`] || 0) + n;
      out = out.split(bad).join(good);
    }
  }
  // U+FFFD: a lost character. Between spaces it was a dash; otherwise an apostrophe.
  if (out.includes('\uFFFD')) {
    out = out.replace(/ \uFFFD /g, () => (bump(report.encoding, '� (spaced) → –'), ' – '));
    out = out.replace(/\uFFFD/g, () => (bump(report.encoding, '� → ’'), '’'));
    report.problems.push(`${slug}: contained U+FFFD replacement characters (fixed by heuristic, check wording)`);
  }
  return out;
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', hellip: '…' };
const decodeEntities = (s) =>
  s.replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e) =>
    e[0] === '#' ? String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : ENTITIES[e.toLowerCase()] ?? m,
  );
const clean = (s) => decodeEntities(String(s ?? '')).replace(/\s+/g, ' ').trim();
const metaTitleCount = countBy('meta_title');
const metaDescCount = countBy('meta_description');

// ── links ───────────────────────────────────────────────────────────────────
const SLUG_FIXES = {
  'plumbing-electrician': 'plumbing-and-electrician',
  'tiles-marbles': 'tiles-and-marbles',
  'carpenter-handyman': 'carpenter-and-handyman',
  'full-home-renovations': 'home-renovations',
};
const PATH_FIXES = { '/contact': '/contact-us', '/home': '/', '/review-us': '/reviews' };

function rewriteHref(href, slug) {
  const m = href.match(/^(?:https?:)?\/\/(?:www\.)?onestepfixit\.(?:com|ae)(\/[^?#]*)?([?#].*)?$/i);
  if (!m && !href.startsWith('/')) return href; // external, mailto:, tel:
  let path = m ? m[1] || '/' : href.replace(/[?#].*$/, '');
  const suffix = m ? m[2] || '' : href.slice(path.length);
  if (path.length > 1) path = path.replace(/\/+$/, '');
  const parts = path.split('/');
  if (parts[1] && SLUG_FIXES[parts[1]]) parts[1] = SLUG_FIXES[parts[1]];
  path = parts.join('/') || '/';
  path = PATH_FIXES[path] || path;
  const out = path + suffix;
  if (out !== href) bump(report.links, `${href} → ${out}`);
  const okStatic = ['/', '/about-us', '/contact-us', '/reviews', '/blogs'].includes(path);
  const svc = path.match(/^\/([\w-]+)\/(details|checkout\/1)$/);
  const okService = svc && serviceSlugs.has(svc[1]);
  const okBlog = blogSlugs.has(path.slice(1));
  if (!okStatic && !okService && !okBlog) report.unknownLinks.push(`${slug}: ${out}`);
  return out;
}

// ── HTML → Markdown ─────────────────────────────────────────────────────────
const td = new TurndownService({
  headingStyle: 'atx',
  bulletListMarker: '-',
  emDelimiter: '_',
  strongDelimiter: '**',
  br: '\\',
});

function normaliseHtml(html, post) {
  let h = html.replace(/\r\n?/g, '\n');
  h = h.replace(/\s(style|class|id|align|dir|data-[\w-]+)="[^"]*"/gi, '');
  h = h.replace(/&nbsp;|\u00a0/g, ' ');
  h = h.replace(/<\/?(span|font|div)\b[^>]*>/gi, '');
  // <i> is used for emphasis
  h = h.replace(/<(\/?)i>/gi, '<$1em>').replace(/<(\/?)b>/gi, '<$1strong>');
  // headings: bold inside a heading is redundant
  h = h.replace(/<(h[1-6])>([\s\S]*?)<\/\1>/gi, (_, tag, inner) => `<${tag}>${inner.replace(/<\/?strong>/gi, '')}</${tag}>`);
  // duplicate H1 (same as title) → drop. Tag-stripped text is only compared, never output.
  const plain = (s) => {
    let prev;
    do {
      prev = s;
      s = s.replace(/<[^>]*>/g, '');
    } while (s !== prev);
    return clean(s).toLowerCase();
  };
  h = h.replace(/<h1>([\s\S]*?)<\/h1>/gi, (m, inner) => (plain(inner) === plain(post.name) ? '' : m));
  // <br> spam: collapse runs, drop at start/end of blocks
  h = h.replace(/(<br\s*\/?>\s*){2,}/gi, '<br>');
  h = h.replace(/(<(p|li|h[1-6])>)\s*<br\s*\/?>/gi, '$1').replace(/<br\s*\/?>\s*(<\/(p|li|h[1-6])>)/gi, '$1');
  // empty blocks (whitespace, lone <br>, empty <strong>)
  for (let i = 0; i < 3; i++) {
    h = h.replace(/<(strong|em)>\s*<\/\1>/gi, ' ');
    h = h.replace(/<(p|h[1-6]|li|blockquote)>\s*(<br\s*\/?>\s*)*<\/\1>/gi, '');
  }
  // heading levels: compress the levels used to ## ### ####… (template renders the H1)
  const levels = [...new Set([...h.matchAll(/<h([1-6])>/gi)].map((m) => +m[1]))].sort();
  const map = Object.fromEntries(levels.map((l, i) => [l, Math.min(2 + i, 6)]));
  h = h.replace(/<(\/?)h([1-6])>/gi, (_, slash, l) => `<${slash}h${map[l]}>`);
  // links
  h = h.replace(/href="([^"]*)"/gi, (_, href) => `href="${rewriteHref(decodeEntities(href.trim()), post.slug)}"`);
  return h;
}

function toMarkdown(post) {
  const html = normaliseHtml(fixEncoding(post.description, post.slug), post);
  let md = td.turndown(html);
  md = md
    .replace(/\*\*\s*\*\*/g, '') // empty bold
    .replace(/^\s*\\\s*$/gm, '') // a hard break alone on a line
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  // A YouTube video was attached in the old `link` column (rendered under the post).
  const yt = String(post.link || '').match(/youtube(?:-nocookie)?\.com\/embed\/([\w-]{6,})/);
  if (yt) md += `\n\n## Watch the video\n\n[Watch this video on YouTube](https://www.youtube.com/watch?v=${yt[1]})`;
  return md + '\n';
}

// ── metadata ────────────────────────────────────────────────────────────────
function shorten(s, max) {
  if (s.length <= max) return s;
  const cut = s.slice(0, max + 1);
  const atSentence = cut.lastIndexOf('. ');
  if (atSentence > max * 0.6) return cut.slice(0, atSentence + 1);
  return cut.slice(0, cut.lastIndexOf(' ')).replace(/[\s,;:–—|-]+$/, '') + '…';
}

function metaTitle(post) {
  // meta_title shared with another post → it was copy-pasted; use the post's own title
  const raw = post.meta_title && metaTitleCount.get(clean(post.meta_title)) === 1 ? post.meta_title : post.name;
  let t = clean(fixEncoding(raw)).replace(/\s*\|\s*One Step Fix It\s*$/i, '');
  if (t.length > 70) {
    const before = t;
    const clauses = t.split(/\s*[|:–—?]\s+|\s+-\s+/).filter(Boolean);
    const words = t.split(' ');
    let cut = '';
    for (const w of words) if ((cut + ' ' + w).trim().length <= 70) cut = (cut + ' ' + w).trim(); else break;
    // back off to the last connecting word so the title never ends mid-phrase ("…Space with Expert")
    const STOP = /^(with|for|to|that|without|and|in|of|can|will|is|your|from|before|by|a|an|the|during|how|we've|one|&|[|:–—-])$/i;
    const cw = cut.split(' ');
    for (let i = cw.length - 1; i > 0; i--) {
      if (STOP.test(cw[i].replace(/[,:]$/, '')) && cw.slice(0, i).join(' ').length >= 40) {
        cw.length = i;
        break;
      }
    }
    while (cw.length > 4 && STOP.test(cw.at(-1).replace(/[,:?]$/, ''))) cw.pop();
    cut = cw.join(' ');
    cut = cut.replace(/[\s,;:|–—-]+$/, '');
    const candidates = [cut, clauses[0]].filter((c) => c && c.length >= 30 && c.length <= 70);
    t = candidates.find((c) => !usedMetaTitles.has(c.toLowerCase())) || cut;
    report.titleShortened.push(`${post.slug}: "${before}" → "${t}"`);
  }
  if (usedMetaTitles.has(t.toLowerCase())) report.problems.push(`${post.slug}: metaTitle "${t}" duplicates another post`);
  usedMetaTitles.add(t.toLowerCase());
  return t;
}

function metaDescription(post, md) {
  const shared = Boolean(clean(post.meta_description)) && metaDescCount.get(clean(post.meta_description)) > 1;
  const own = shared ? '' : clean(fixEncoding(post.meta_description || ''));
  if (own && own.length <= 160) return own;
  const text = (own || md.replace(/^#.*$/gm, '').replace(/[*_\\[\]#>]|\(\/[^)]*\)|\(https?:[^)]*\)/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
  const d = shorten(text, 160);
  report.descDerived.push(`${post.slug}: ${own ? 'meta_description too long, shortened' : shared ? 'boilerplate meta_description shared by many posts, taken from intro' : 'no meta_description, taken from intro'}`);
  return d;
}

// Service slugs the post is about — from title + slug only (every body links all services).
const SERVICE_RULES = [
  ['ac-cleaning', /\bac\b|air[ -]?condition/],
  ['home-painting', /paint/],
  ['plumbing-and-electrician', /plumb|electrician|electrical/],
  ['carpenter-and-handyman', /carpent|handyman|tv wall/],
  ['kitchen-works', /kitchen/],
  ['roof-waterproofing', /waterproof|roof|rain/],
  ['insulation-work', /insulation/],
  ['tiles-and-marbles', /\btiles?\b|marble/],
  ['wooden-flooring', /wooden floor|flooring/],
  ['garden-works', /garden|outdoor|landscap/],
  ['home-renovations', /renovat|upgrade|remodel|lounge|makeover|before.after/],
  ['electric-water-heater', /water heater/],
  ['annual-maintenance-contract', /annual maintenance|\bamc\b|home maintenance|maintenance tips|maintenance trends|maintenance services|home repairs/],
];
function relatedServices(post) {
  const hay = `${post.name} ${post.slug.replace(/-/g, ' ')}`.toLowerCase();
  return SERVICE_RULES.filter(([slug, re]) => serviceSlugs.has(slug) && re.test(hay)).map(([slug]) => slug);
}

function imageAlt(title) {
  // Describes the topic; the old site had no alt text. Brand/keyword tails removed.
  const t = title
    .replace(/\s*[|:–—-]\s*(full home renovation(?: services)?(?: in dubai)?(?: services by one step fix it)?|one step fix it)\s*$/i, '')
    .replace(/\s+with one step fix it\b/i, '')
    .replace(/[?!]+$/, '');
  return t;
}

const yamlStr = (s) => JSON.stringify(s); // JSON strings are valid YAML double-quoted scalars

// ── images ──────────────────────────────────────────────────────────────────
async function convertImage(post) {
  const src = join(IMAGES, post.image);
  if (!post.image || !existsSync(src)) {
    report.problems.push(`${post.slug}: image ${post.image} not found`);
    return null;
  }
  const meta = await sharp(src).metadata(); // throws if not a real image
  if (!['jpeg', 'png', 'webp', 'gif', 'avif'].includes(meta.format)) {
    report.problems.push(`${post.slug}: ${post.image} is ${meta.format}, skipped`);
    return null;
  }
  const file = `${post.slug}.webp`;
  let quality = 80;
  let width = 1600;
  let buf;
  for (;;) {
    buf = await sharp(src).rotate().resize({ width, withoutEnlargement: true }).webp({ quality, effort: 6 }).toBuffer();
    if (buf.length <= 200 * 1024) break;
    if (quality > 59) quality -= 7;
    else if (width > 800) width -= 200;
    else break;
  }
  writeFileSync(join(OUT_IMG, file), buf);
  const out = await sharp(buf).metadata();
  report.images.push({ slug: post.slug, from: `${post.image} (${meta.format} ${meta.width}x${meta.height})`, bytes: buf.length, size: `${out.width}x${out.height}`, quality });
  return file;
}

// ── main ────────────────────────────────────────────────────────────────────
mkdirSync(OUT_MD, { recursive: true });
mkdirSync(OUT_IMG, { recursive: true });

for (const post of posts) {
  const title = clean(fixEncoding(post.name));
  const body = toMarkdown(post);
  // the old Laravel app stored timestamps in UTC (config/app.php timezone=UTC)
  const created = new Date(post.created_at.replace(' ', 'T') + 'Z');
  const updated = new Date(post.updated_at.replace(' ', 'T') + 'Z');
  const img = await convertImage(post);
  const fm = [
    '---',
    `title: ${yamlStr(title)}`,
    `metaTitle: ${yamlStr(metaTitle(post))}`,
    `description: ${yamlStr(metaDescription(post, body))}`,
    `pubDate: ${created.toISOString()}`,
    // only when edited materially later (> 7 days); same-week saves are not "updates"
    ...(updated - created > 7 * 864e5 ? [`updatedDate: ${updated.toISOString()}`] : []),
    ...(img ? [`image: ${yamlStr(`../../assets/blog/${img}`)}`, `imageAlt: ${yamlStr(imageAlt(title))}`] : []),
    `legacyId: ${post.id}`,
    `relatedServices: ${JSON.stringify(relatedServices(post))}`,
    '---',
    '',
  ].join('\n');
  writeFileSync(join(OUT_MD, `${post.slug}.md`), fm + body);
}

const totalImg = report.images.reduce((a, i) => a + i.bytes, 0);
console.log(JSON.stringify({ posts: posts.length, imagesBytes: totalImg, ...report }, null, 2));
