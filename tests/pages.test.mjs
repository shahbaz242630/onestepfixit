// Page-level SEO + content guards for the pages owned by the design/pages work.
// Run after `npm run build`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { stripScriptsAndStyles, stripTags } from './helpers.mjs';

const DIST = 'dist';
const ORIGIN = 'https://onestepfixit.ae';
const services = JSON.parse(readFileSync('src/data/services.json', 'utf8'));
const site = JSON.parse(readFileSync('src/data/site.json', 'utf8'));

const pages = [
  ['/', 'index.html'],
  ['/about-us', 'about-us.html'],
  ['/contact-us', 'contact-us.html'],
  ['/reviews', 'reviews.html'],
  ['/areas', 'areas.html'],
  ['/privacy-policy', 'privacy-policy.html'],
  ['/terms', 'terms.html'],
  ['/refund-policy', 'refund-policy.html'],
  ...services.filter((s) => s.hasDetailsPage).map((s) => [`/${s.slug}/details`, `${s.slug}/details.html`]),
];

const read = (f) => readFileSync(join(DIST, f), 'utf8');
const decode = (s) =>
  s.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const titles = new Set();

for (const [path, file] of pages) {
  test(`${path}: built, one h1, title/description/canonical correct`, () => {
    assert.ok(existsSync(join(DIST, file)), `${file} missing`);
    const html = read(file);
    assert.match(html, /<html lang="en-AE"/);
    assert.equal((html.match(/<h1[\s>]/g) || []).length, 1, 'exactly one <h1>');

    const title = decode(html.match(/<title>([^<]*)<\/title>/)?.[1] ?? '');
    assert.ok(title.length > 10 && title.length <= 60, `title length ${title.length}: ${title}`);
    assert.ok(!titles.has(title), `duplicate title: ${title}`);
    titles.add(title);

    const desc = decode(html.match(/<meta name="description" content="([^"]*)"/)?.[1] ?? '');
    assert.ok(desc.length >= 50 && desc.length <= 160, `description length ${desc.length}`);

    const canonical = html.match(/<link rel="canonical" href="([^"]*)"/)?.[1];
    assert.equal(canonical, path === '/' ? `${ORIGIN}/` : `${ORIGIN}${path}`);

    assert.doesNotMatch(html, /name="robots" content="[^"]*(noindex|nosnippet|noarchive)/i, 'money page must be indexable');
  });
}

test('JSON-LD: Organization + WebSite everywhere, no self-serving ratings', () => {
  for (const [path, file] of pages) {
    const html = read(file);
    const blocks = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) =>
      JSON.parse(m[1]),
    );
    const types = blocks.map((b) => b['@type']);
    assert.ok(types.includes('Organization') && types.includes('WebSite'), `${path}: ${types}`);
    assert.doesNotMatch(html, /AggregateRating|"@type":"Review"/, `${path}: no Review/AggregateRating schema`);
  }
});

test('JSON-LD: business on home + contact, Service + BreadcrumbList on service pages', () => {
  for (const f of ['index.html', 'contact-us.html']) {
    const html = read(f);
    assert.match(html, /"@type":"HomeAndConstructionBusiness","@id":"https:\/\/onestepfixit\.ae\/#business"/);
    assert.doesNotMatch(html, /streetAddress/, 'service-area business: no street address');
  }
  for (const s of services.filter((x) => x.hasDetailsPage)) {
    const html = read(`${s.slug}/details.html`);
    assert.match(html, /"@type":"Service"/);
    assert.match(html, /"@type":"BreadcrumbList"/);
    // provider references the full business node that is on the same page
    assert.match(html, /"provider":\{"@id":"https:\/\/onestepfixit\.ae\/#business"\}/);
    assert.match(html, /"@type":"HomeAndConstructionBusiness","@id":"https:\/\/onestepfixit\.ae\/#business"/);
    assert.ok(html.includes(`href="/${s.slug}/checkout/1"`), `${s.slug}: CTA to checkout`);
  }
});

test('WhatsApp + call links on every page, built from site.json (wa.me digits only)', () => {
  const digits = site.whatsapp.replace(/\D/g, '');
  for (const [path, file] of pages) {
    const html = read(file);
    assert.ok(html.includes(`href="https://wa.me/${digits}?text=`), `${path}: WhatsApp link`);
    assert.ok(html.includes(`href="tel:${site.phone}"`), `${path}: tel link`);
    assert.doesNotMatch(html, /wa\.me\/\+/, `${path}: wa.me must not contain '+'`);
    // Every WhatsApp link must have an accessible name that mentions WhatsApp
    // (visible text, or an aria-label that starts with the visible text).
    for (const m of html.matchAll(/<a\b[^>]*href="https:\/\/wa\.me\/[^"]*"[^>]*>([\s\S]*?)<\/a>/g)) {
      const tag = m[0].slice(0, m[0].indexOf('>') + 1);
      const text = m[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      const label = (tag.match(/aria-label="([^"]*)"/) || [])[1];
      assert.ok(/whatsapp/i.test(label ?? text), `${path}: WhatsApp link needs a name mentioning WhatsApp`);
      if (label) assert.ok(label.startsWith(text), `${path}: aria-label must start with visible text`);
    }
  }
});

test('contact form posts to /api/contact.php with honeypot + required fields', () => {
  const html = read('contact-us.html');
  assert.match(html, /<form[^>]+action="\/api\/contact\.php"/);
  for (const name of ['name', 'phone', 'email', 'service', 'message', 'website']) {
    assert.match(html, new RegExp(`name="${name}"`), `field ${name}`);
  }
});

test('no third-party reviews widget anywhere; /reviews shows every review from our own data', () => {
  // Elfsight removed 2026-12-21 (designer's free account, 200 views/month, third-party cookies)
  for (const [path, file] of pages) {
    assert.ok(!/elfsight/i.test(read(file)), `${path}: elfsight reference`);
  }
  const html = read('reviews.html');
  const data = JSON.parse(readFileSync('src/data/google-reviews.json', 'utf8'));
  const cards = html.match(/class="gr__card/g) ?? [];
  assert.equal(cards.length, data.reviews.length, '/reviews must list every Google review exactly once');
  assert.ok(!/data-gr-row/.test(html), '/reviews grid must not animate');
});

// Legal pages (rewritten 2026-12-21, docs/research/legal-agent-{A,B}): the disclosures UAE law
// and Stripe expect must stay. PDPL Art. 13(2): recipients + cross-border; DL 14/2023 Art. 6:
// trader identity + complaints channel; Stripe: refund + cancellation policy, consent before pay.
test('legal pages keep the required disclosures', () => {
  const text = (f) => read(f).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  const privacy = text('privacy-policy.html');
  for (const must of ['Stripe', 'Hostinger', 'Microsoft', 'Anthropic', 'outside the United Arab Emirates', 'Cookies and storage', 'UAE Data Office', site.legalName]) {
    assert.ok(privacy.includes(must), `privacy policy must mention "${must}"`);
  }
  assert.ok(!/elfsight/i.test(privacy), 'privacy policy must not mention Elfsight');
  assert.match(read('privacy-policy.html'), /id="our-chat-assistant"/, 'chat widget links to #our-chat-assistant');
  const terms = text('terms.html');
  for (const must of [site.legalName, site.tradeLicence.number, 'consumerrights.gov.ae', 'courts of Dubai', 'not a quote']) {
    assert.ok(terms.includes(must), `terms must mention "${must}"`);
  }
  assert.match(read('terms.html'), /id="complaints"/);
  assert.ok(!/arbitration/i.test(terms), 'no arbitration clause (DL 14/2023 Art. 9(2)(b))');
  const refund = text('refund-policy.html');
  for (const must of ['Emergency call-out', 'in full', 'How refunds are paid']) {
    assert.ok(refund.includes(must), `refund policy must mention "${must}"`);
  }
  for (const s of services) {
    const html = read(`${s.slug}/checkout/1.html`);
    for (const href of ['/terms', '/refund-policy', '/privacy-policy']) {
      assert.ok(html.includes(`class="osf-hint osf-consent"`) && html.includes(`href="${href}"`), `${s.slug} booking: consent link ${href}`);
    }
  }
});

// UAE VAT price-display rule (VAT DL 8/2017 Art. 38; CD 52/2017 Art. 27; fine AED 5,000):
// consumer prices are shown INCLUDING VAT. A before-VAT figure may only appear as the
// breakdown ("AED 250 + VAT") next to the inclusive price, or in the checkout summary.
test('prices are shown including VAT (no ex-VAT headline prices)', () => {
  const bad = /plus 5% VAT|\+ ?5% VAT|VAT (at )?5% (is )?shown separately|VAT is shown separately|is added to every price/i;
  const offenders = [];
  for (const f of readdirSync(DIST, { recursive: true })) {
    if (!String(f).endsWith('.html')) continue;
    const html = readFileSync(join(DIST, String(f)), 'utf8');
    if (/"@type":"BlogPosting"/.test(html)) continue; // migrated blog posts: restarted after launch
    const text = stripTags(stripScriptsAndStyles(html), ' ').replace(/\s+/g, ' ');
    const m = text.match(bad);
    if (m) offenders.push(`${f}: "${text.slice(Math.max(0, m.index - 40), m.index + 30)}"`);
  }
  assert.deepEqual(offenders, []);
  const ac = read('ac-cleaning/details.html');
  assert.match(ac, /class="price__incl"[^>]*>AED 262\.50/, 'price table leads with the VAT-inclusive price');
  for (const f of ['llms.txt']) assert.ok(!/\+ 5% VAT/.test(readFileSync(join('public', f), 'utf8')), `${f}: ex-VAT price`);
});

// Arabic legal pages (owner 2026-12-21; CPL 15/2020 Art. 26): separate URLs under /ar/, RTL,
// linked both ways, same sections as the English page so the translation cannot drift.
test('Arabic legal pages mirror the English ones', () => {
  for (const slug of ['terms', 'privacy-policy', 'refund-policy']) {
    const en = read(`${slug}.html`);
    const ar = read(`ar/${slug}.html`);
    assert.match(ar, /<div lang="ar-AE" dir="rtl"/, `/ar/${slug}: Arabic RTL content`);
    assert.ok(ar.includes(`href="/${slug}"`), `/ar/${slug} links to English`);
    assert.ok(en.includes(`href="/ar/${slug}"`), `/${slug} links to Arabic`);
    const h2 = (h) => (h.match(/<h2\b/g) ?? []).length;
    assert.equal(h2(ar), h2(en), `/ar/${slug}: same number of sections as /${slug}`);
    assert.ok(ar.includes(site.legalNameAr), `/ar/${slug}: Arabic legal name`);
  }
  const terms = read('ar/terms.html');
  for (const must of [site.trn, site.tradeLicence.number, 'consumerrights.gov.ae', 'محاكم دبي']) {
    assert.ok(terms.includes(must), `/ar/terms must mention ${must}`);
  }
  assert.ok(read('terms.html').includes(site.trn), 'English terms show the TRN');
});
