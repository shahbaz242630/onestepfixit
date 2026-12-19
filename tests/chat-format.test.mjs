// Assistant replies are rendered from tokens, never as HTML. Only wa.me, tel:
// and same-site links may become links.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatReply, safeHref } from '../src/components/chat/chat-format.ts';

const links = (text) => formatReply(text).filter((t) => t.t === 'link').map((t) => t.href);

test('HTML in model text stays text', () => {
  const toks = formatReply('<img src=x onerror=alert(1)> <script>alert(1)</script>');
  assert.deepEqual(toks, [{ t: 'text', v: '<img src=x onerror=alert(1)> <script>alert(1)</script>' }]);
});

test('bold and line breaks', () => {
  assert.deepEqual(formatReply('Price: **AED 250**\nper unit'), [
    { t: 'text', v: 'Price: ' },
    { t: 'bold', v: 'AED 250' },
    { t: 'br' },
    { t: 'text', v: 'per unit' },
  ]);
});

test('list lines become bullets', () => {
  assert.equal(formatReply('- one')[0].v, '• one');
});

test('allowed links', () => {
  assert.deepEqual(links('Book at /ac-cleaning/checkout/1.'), ['/ac-cleaning/checkout/1']);
  assert.deepEqual(links('[Book now](/emergency/checkout/1)'), ['/emergency/checkout/1']);
  assert.deepEqual(links('WhatsApp https://wa.me/971503699774?text=Hi%20there, or call tel:+971503699774'), [
    'https://wa.me/971503699774?text=Hi%20there',
    'tel:+971503699774',
  ]);
});

test('trailing punctuation stays outside the link', () => {
  const toks = formatReply('Go to /emergency/checkout/1.');
  assert.deepEqual(toks.at(-2), { t: 'link', v: '/emergency/checkout/1', href: '/emergency/checkout/1' });
  assert.deepEqual(toks.at(-1), { t: 'text', v: '.' });
});

test('blocked links render as text', () => {
  for (const bad of [
    '[click](javascript:alert(1))',
    '[x](https://evil.example/phish)',
    '[x](//evil.example)',
    '[x](data:text/html,hi)',
    '[x](https://wa.me.evil.example/1)',
    '[x](/path"onmouseover=alert(1))',
  ]) {
    assert.deepEqual(links(bad), [], bad);
  }
  assert.deepEqual(formatReply('[click](javascript:void)'), [{ t: 'text', v: 'click' }]);
});

test('fractions and dates are not paths', () => {
  assert.deepEqual(links('Open 24/7, 1/2 price'), []);
});

test('safeHref', () => {
  assert.equal(safeHref('/about-us'), '/about-us');
  assert.equal(safeHref('tel:+971503699774'), 'tel:+971503699774');
  assert.equal(safeHref('https://wa.me/971503699774'), 'https://wa.me/971503699774');
  assert.equal(safeHref('http://wa.me/971503699774'), null);
  assert.equal(safeHref('https://onestepfixit.ae/'), null);
  assert.equal(safeHref('tel:12'), null);
});
