// Shared helpers for the dist/ audits (no dependencies: regex-level HTML reading
// is enough for Astro's predictable output).
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { distFileToPath, legacyUrls, PLANNED_PATHS, pathToDistFile } from '../scripts/url-rules.mjs';

export const DIST = 'dist';

export function walk(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

export const rel = (file) => relative(DIST, file).split(sep).join('/');

/** Every built HTML page: { file, rel, path, html } */
export function pages() {
  return walk(DIST)
    .filter((f) => f.endsWith('.html'))
    .map((file) => ({ file, rel: rel(file), path: distFileToPath(rel(file)), html: readFileSync(file, 'utf8') }));
}

export const decode = (s) =>
  s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));

/** Attributes of an HTML tag string → { name: value } (lower-case names). */
export function attrs(tag) {
  const out = {};
  const body = tag.replace(/^<\w+/, '').replace(/\/?>$/, '');
  for (const m of body.matchAll(/([^\s"'=<>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g)) {
    out[m[1].toLowerCase()] = decode(m[2] ?? m[3] ?? m[4] ?? '');
  }
  return out;
}

/** All tags of a given name: [{ tag, attrs }] (scripts/styles bodies removed first for non-script lookups). */
export function tags(html, name) {
  const src = name === 'script' || name === 'style' ? html : stripScriptsAndStyles(html);
  return [...src.matchAll(new RegExp(`<${name}\\b[^>]*>`, 'gi'))].map((m) => ({ tag: m[0], attrs: attrs(m[0]) }));
}

export function stripScriptsAndStyles(html) {
  return html.replace(/<script\b[\s\S]*?<\/script>/gi, '').replace(/<style\b[\s\S]*?<\/style>/gi, '');
}

/** <script> elements with their attributes and inline body. */
export function scripts(html) {
  return [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)].map((m) => ({
    attrs: attrs(`<script${m[1]}>`),
    body: m[2],
  }));
}

export function jsonLd(html) {
  return scripts(html).filter((s) => (s.attrs.type || '').toLowerCase() === 'application/ld+json');
}

/** Paths that are expected to exist eventually (legacy keep + planned new pages). */
export function expectedPaths() {
  return new Set([...legacyUrls().filter((e) => e.action === 'keep').map((e) => e.path), ...PLANNED_PATHS]);
}

export function legacyRedirectSources() {
  return new Set(legacyUrls().filter((e) => e.action === 'redirect').map((e) => e.path));
}

export const pageExists = (path) => existsSync(pathToDistFile(path, DIST));

/** Static (non-page) file in dist for a URL path, e.g. /favicon.svg. */
export const staticExists = (path) => path !== '/' && existsSync(join(DIST, ...path.slice(1).split('/'))) && statSync(join(DIST, ...path.slice(1).split('/'))).isFile();

/** Assert-style collector so one test reports every problem at once. */
export function problems() {
  const list = [];
  return {
    add: (msg) => list.push(msg),
    get list() { return list; },
    message: (title) => `${title} (${list.length}):\n  - ${list.slice(0, 60).join('\n  - ')}${list.length > 60 ? `\n  … and ${list.length - 60} more` : ''}`,
  };
}
