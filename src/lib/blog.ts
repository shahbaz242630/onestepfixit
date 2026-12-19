// Blog helpers shared by /blogs, /blogs/{n} and /{slug}.
import { getCollection, type CollectionEntry } from 'astro:content';
import { serviceBySlug, type Service } from './site';

export type Post = CollectionEntry<'blog'>;

export const POSTS_PER_PAGE = 12;
export const BLOG_PATH = '/blogs';

/** All posts, newest first (ties broken by id so the order is stable). */
export async function getPosts(): Promise<Post[]> {
  const posts = await getCollection('blog');
  return posts.sort((a, b) => b.data.pubDate.getTime() - a.data.pubDate.getTime() || a.id.localeCompare(b.id));
}

export const postPath = (p: Post) => `/${p.id}`;
export const pagePath = (n: number) => (n <= 1 ? BLOG_PATH : `${BLOG_PATH}/${n}`);

const TRAILING_FILLER = /\s+(and|or|the|a|an|of|for|to|in|with|your|on|from|before|is|are|at|by|into|that|this|you|everything)$/i;

/** Cut text to at most `max` characters at a word boundary, without dangling punctuation or filler words. */
export function clip(text: string, max: number, ellipsis = ''): string {
  const clean = text.replace(/\s+/g, ' ').replace(/\s+([,.;:!?])/g, '$1').trim();
  if (clean.length <= max) return clean;
  const room = max - ellipsis.length;
  let cut = clean.slice(0, room + 1);
  const space = cut.lastIndexOf(' ');
  cut = space > room * 0.5 ? cut.slice(0, space) : clean.slice(0, room);
  let prev = '';
  while (prev !== cut) {
    prev = cut;
    cut = cut.replace(/[\s,;:|–—&-]+$/, '').replace(TRAILING_FILLER, '');
  }
  return cut + ellipsis;
}

/**
 * Title candidates for a long metaTitle, best first: the part before a separator
 * ("Annual Maintenance Contract in Dubai: Know This…" → the first half), then a word-boundary cut.
 */
function titleCandidates(t: string, max = 60): string[] {
  const clean = t.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return [clean];
  const out: string[] = [];
  const cuts = [...clean.matchAll(/\?\s|:\s|\s[|–—-]\s/g)].map((m) => (m[0].startsWith('?') ? m.index + 1 : m.index));
  for (const i of cuts.reverse()) {
    const head = clean.slice(0, i).trim();
    if (head.length <= max && head.length >= 25) {
      out.push(head);
      break;
    }
  }
  out.push(clip(clean, max));
  return out;
}

let titleMap: Map<string, string> | undefined;

/** <title> for every post (id → title): metaTitle cut to ≤ 60 characters, unique across the blog. */
export async function getPostTitles(): Promise<Map<string, string>> {
  if (titleMap) return titleMap;
  const map = new Map<string, string>();
  const used = new Set<string>();
  // oldest first, so a long-standing post keeps its title if a newer one would collide
  for (const p of [...(await getPosts())].reverse()) {
    const choice = titleCandidates(p.data.metaTitle).find((c) => !used.has(c));
    if (!choice) throw new Error(`Blog post "${p.id}": no unique <title> under 60 characters, edit its metaTitle`);
    used.add(choice);
    map.set(p.id, choice);
  }
  titleMap = map;
  return map;
}

/** Meta description for a post, ≤ 160 characters. */
export const postDescription = (p: Post) => clip(p.data.description, 160, '…');

export const relatedServicesOf = (p: Post): Service[] =>
  p.data.relatedServices.map((s) => serviceBySlug(s)).filter((s): s is Service => Boolean(s));

/** 3 related posts: most shared services first, then newest. */
export function relatedPosts(post: Post, all: Post[], count = 3): Post[] {
  const mine = new Set(post.data.relatedServices);
  return all
    .filter((p) => p.id !== post.id)
    .map((p, i) => ({ p, i, score: p.data.relatedServices.filter((s) => mine.has(s)).length }))
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .slice(0, count)
    .map((x) => x.p);
}

const dateFmt = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Dubai' });
export const formatDate = (d: Date) => dateFmt.format(d);
/** YYYY-MM-DD in Dubai time, for <time datetime>. */
export const isoDate = (d: Date) =>
  new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'Asia/Dubai' }).format(d);
