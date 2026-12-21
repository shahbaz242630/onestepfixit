// The chat assistant's system prompt (server/chat/knowledge.php) is generated
// from src/data. It must be deterministic (prompt caching) and committed up to date.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildPrompt, renderPhp, OUTPUT } from '../scripts/gen-chat-knowledge.mjs';

test('system prompt is byte-identical across builds', () => {
  assert.equal(buildPrompt(), buildPrompt());
  assert.equal(renderPhp(), renderPhp());
});

test('server/chat/knowledge.php is up to date with src/data', () => {
  assert.equal(readFileSync(OUTPUT, 'utf8'), renderPhp(), 'run: node scripts/gen-chat-knowledge.mjs and commit the result');
});

test('prompt carries no dates, times or random ids', () => {
  const p = buildPrompt();
  assert.doesNotMatch(p, /\b20\d\d-\d\d-\d\d\b/);
  assert.doesNotMatch(p, /\b\d\d:\d\d:\d\d\b/);
  assert.doesNotMatch(p, /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}/i);
});

test('prompt has every service booking link and VAT-clear prices', () => {
  const p = buildPrompt();
  const services = JSON.parse(readFileSync('src/data/services.json', 'utf8'));
  for (const s of services) assert.ok(p.includes(`/${s.slug}/checkout/1`), `missing booking link for ${s.slug}`);
  // UAE law: VAT-inclusive price first, before-VAT breakdown second
  assert.match(p, /AC cleaning: AED 262\.50 including 5% VAT \(AED 250 \+ VAT\)/);
  assert.ok(!/is added to every price/.test(p), 'no ex-VAT price framing');
  assert.ok(!p.includes('TODO'), 'owner TODOs must never reach the assistant');
});

test('PHP string literal escapes quotes and backslashes', () => {
  const php = renderPhp("it's a \\ test");
  assert.ok(php.includes("'it\\'s a \\\\ test'"));
});
