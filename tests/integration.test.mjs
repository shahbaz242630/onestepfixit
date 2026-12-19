// Blog, booking and checkout-result pages (built output). Run after `npm run build`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const DIST = 'dist';
const ORIGIN = 'https://onestepfixit.ae';
const services = JSON.parse(readFileSync('src/data/services.json', 'utf8'));
const site = JSON.parse(readFileSync('src/data/site.json', 'utf8'));
const pricing = JSON.parse(readFileSync('src/data/pricing.json', 'utf8'));
const slugs = readdirSync('src/content/blog').filter((f) => f.endsWith('.md')).map((f) => f.slice(0, -3));
const blogPages = Math.ceil(slugs.length / 12);

const read = (f) => readFileSync(join(DIST, f), 'utf8');
const decode = (s) =>
  s.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const titleOf = (html) => decode(html.match(/<title>([^<]*)<\/title>/)?.[1] ?? '');
const descOf = (html) => decode(html.match(/<meta name="description" content="([^"]*)"/)?.[1] ?? '');
const ldOf = (html) =>
  [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));

const pages = [
  ['/blogs', 'blogs.html'],
  ...Array.from({ length: blogPages - 1 }, (_, i) => [`/blogs/${i + 2}`, `blogs/${i + 2}.html`]),
  ...slugs.map((s) => [`/${s}`, `${s}.html`]),
  ...services.map((s) => [`/${s.slug}/checkout/1`, `${s.slug}/checkout/1.html`]),
  ['/checkout/success', 'checkout/success.html'],
  ['/checkout/cancelled', 'checkout/cancelled.html'],
];

test('every new page: one h1, title ≤ 60, description ≤ 160, canonical, call + WhatsApp', () => {
  const digits = site.whatsapp.replace(/\D/g, '');
  for (const [path, file] of pages) {
    assert.ok(existsSync(join(DIST, file)), `${file} missing`);
    const html = read(file);
    assert.equal((html.match(/<h1[\s>]/g) || []).length, 1, `${path}: exactly one <h1>`);
    const title = titleOf(html);
    assert.ok(title.length > 10 && title.length <= 60, `${path}: title length ${title.length}: ${title}`);
    const desc = descOf(html);
    assert.ok(desc.length >= 40 && desc.length <= 160, `${path}: description length ${desc.length}`);
    assert.equal(html.match(/<link rel="canonical" href="([^"]*)"/)?.[1], `${ORIGIN}${path}`, `${path}: canonical`);
    assert.ok(html.includes(`href="https://wa.me/${digits}?text=`), `${path}: WhatsApp link`);
    assert.ok(html.includes(`href="tel:${site.phone}"`), `${path}: tel link`);
  }
});

test('titles are unique across the whole site', () => {
  const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : e.name.endsWith('.html') ? [join(d, e.name)] : []));
  const seen = new Map();
  for (const f of walk(DIST)) {
    const t = titleOf(readFileSync(f, 'utf8'));
    assert.ok(!seen.has(t), `duplicate title "${t}": ${seen.get(t)} and ${f}`);
    seen.set(t, f);
  }
});

test('blog posts: BlogPosting + BreadcrumbList JSON-LD, dates, related services', () => {
  for (const slug of slugs) {
    const html = read(`${slug}.html`);
    const ld = ldOf(html);
    const post = ld.find((o) => o['@type'] === 'BlogPosting');
    assert.ok(post, `${slug}: BlogPosting`);
    assert.equal(post.publisher['@id'], `${ORIGIN}/#organization`);
    assert.equal(post.mainEntityOfPage['@id'], `${ORIGIN}/${slug}`);
    assert.ok(post.headline && post.datePublished && post.dateModified, `${slug}: headline/dates`);
    if (post.image) assert.match(post.image, /^https:\/\/onestepfixit\.ae\/_astro\//);
    const crumbs = ld.find((o) => o['@type'] === 'BreadcrumbList');
    assert.equal(crumbs?.itemListElement.length, 3, `${slug}: Home › Blog › post`);
    assert.ok(/<time datetime="\d{4}-\d{2}-\d{2}"/.test(html), `${slug}: visible date`);
    assert.ok(!/name="robots" content="[^"]*noindex/.test(html), `${slug}: indexable`);
  }
});

test('blog index pages link prev/next and list 12 posts', () => {
  for (let n = 1; n <= blogPages; n++) {
    const html = read(n === 1 ? 'blogs.html' : `blogs/${n}.html`);
    const cards = (html.match(/class="bcard"/g) || []).length;
    assert.equal(cards, n < blogPages ? 12 : slugs.length - 12 * (blogPages - 1), `page ${n}: cards`);
    assert.equal(html.includes('<link rel="prev"'), n > 1, `page ${n}: rel=prev`);
    assert.equal(html.includes('<link rel="next"'), n < blogPages, `page ${n}: rel=next`);
  }
  assert.ok(read('blogs/2.html').includes(`<link rel="prev" href="${ORIGIN}/blogs">`));
});

test('booking pages carry the form for their service', () => {
  for (const s of services) {
    const html = read(`${s.slug}/checkout/1.html`);
    assert.ok(html.includes(`data-service="${s.slug}"`), `${s.slug}: BookingForm`);
    const action = pricing.services[s.slug].mode === 'quote' ? '/api/quote.php' : '/api/checkout.php';
    assert.ok(html.includes(`action="${action}"`), `${s.slug}: posts to ${action}`);
  }
});

test('checkout result pages are noindex', () => {
  for (const f of ['checkout/success.html', 'checkout/cancelled.html']) {
    assert.match(read(f), /<meta name="robots" content="noindex/);
  }
  assert.match(read('checkout/success.html'), /Thank you, your booking is confirmed/);
  assert.match(read('checkout/cancelled.html'), /No payment was taken/);
});

test('service pages show prices from pricing.json (bookable) or the free-survey note (quote)', () => {
  for (const s of services.filter((x) => x.hasDetailsPage)) {
    const html = read(`${s.slug}/details.html`);
    const region = html.slice(html.indexOf('data-price-slot'), html.indexOf('</section>', html.indexOf('data-price-slot')));
    if (pricing.services[s.slug].mode === 'quote') {
      assert.match(region, /Free survey, then a fixed written quote/, `${s.slug}: survey note`);
    } else {
      assert.match(region, /<table class="pt"/, `${s.slug}: price table`);
      assert.match(region, /5% VAT/, `${s.slug}: VAT stated`);
      assert.ok(region.includes(`href="/${s.slug}/checkout/1"`), `${s.slug}: Book now`);
    }
  }
  // spot-check a few numbers straight from pricing.json
  const aed = (f) => `AED ${(f / 100).toLocaleString('en-US')}`;
  const ac = read('ac-cleaning/details.html');
  assert.ok(ac.includes(aed(pricing.services['ac-cleaning'].lines[0].unitFils)));
  const heater = read('electric-water-heater/details.html');
  for (const fils of Object.values(pricing.services['electric-water-heater'].lines[0].pricesFils)) assert.ok(heater.includes(aed(fils)));
});
