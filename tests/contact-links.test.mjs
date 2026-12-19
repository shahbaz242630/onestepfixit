// WhatsApp + phone links must survive the move to Astro (owner requirement):
// every page (except 404) has a working WhatsApp link and a tel: link, and no
// page anywhere uses a wrong number or the "+"/spaced form that breaks wa.me.
// The number comes from src/data/site.json, never hard-coded here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readJson } from '../scripts/url-rules.mjs';
import { pages, problems, tags } from './helpers.mjs';

const site = readJson('src/data/site.json');
const digits = site.phone.replace(/\D/g, ''); // 971503699774
const WA = `https://wa.me/${digits}`;
const TEL = `tel:+${digits}`;
const isScaffold = (p) => /<title>Astro<\/title>/.test(p.html) && /<h1>Astro<\/h1>/.test(p.html);

test('site.json WhatsApp link and phone agree', () => {
  assert.match(site.phone, /^\+\d{8,15}$/, 'site.json phone must be E.164 (+ and digits only)');
  assert.equal(site.whatsapp, WA, `site.json whatsapp must be exactly ${WA}`);
});

test('every page has a WhatsApp link and a tel: link with the right number', () => {
  const p = problems();
  for (const page of pages().filter((x) => x.path !== '/404' && !isScaffold(x))) {
    const hrefs = tags(page.html, 'a').map((a) => a.attrs.href || '');
    if (!hrefs.some((h) => h === WA || h.startsWith(`${WA}?`))) p.add(`${page.path}: no WhatsApp link to ${WA}`);
    if (!hrefs.includes(TEL)) p.add(`${page.path}: no ${TEL} link`);
  }
  assert.equal(p.list.length, 0, p.message('Missing contact links'));
});

test('no wrong-number or malformed WhatsApp/phone links anywhere', () => {
  const p = problems();
  for (const page of pages()) {
    for (const a of tags(page.html, 'a')) {
      const h = (a.attrs.href || '').trim();
      if (/wa\.me|whatsapp\.com|whatsapp:/i.test(h)) {
        if (!(h === WA || h.startsWith(`${WA}?`))) p.add(`${page.path}: WhatsApp link "${h}" must start with exactly ${WA} (digits only, no +)`);
      }
      if (/^tel:/i.test(h) && h !== TEL) p.add(`${page.path}: phone link "${h}" must be exactly ${TEL}`);
    }
  }
  assert.equal(p.list.length, 0, p.message('Wrong contact links'));
});
