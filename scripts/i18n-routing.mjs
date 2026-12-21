// Node-side access to the language rules (astro.config.mjs, scripts, tests).
// Same implementation the site uses: src/i18n/routing.mjs.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRouting } from '../src/i18n/routing.mjs';

const json = (root, rel) => JSON.parse(readFileSync(join(root, rel), 'utf8'));

export const loadI18nConfig = (root = '.') => json(root, 'src/i18n/locales.json');

/** @param {object} [override] replace parts of the config (tests flip ready/reviewed) */
export function routing(root = '.', override) {
  const config = override ?? loadI18nConfig(root);
  return createRouting(config, json(root, 'src/data/services.json'));
}
