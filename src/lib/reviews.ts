// Google reviews shown on the site (all of them, verbatim): data + per-review Google links.
import data from '../data/google-reviews.json';
import { site } from './site';

export type GoogleReview = { id: string; name: string; rating: number; text: string };

export const reviews = data.reviews as GoogleReview[];
export const reviewCount = reviews.length;
export const reviewAverage = reviews.reduce((n, r) => n + r.rating, 0) / (reviewCount || 1);

// The Maps "feature id" of our listing is the GBP cid in hex (cid=16294293386767175276 → 0xe220f58120410e6c).
const cid = new URL(site.googleBusinessProfile).searchParams.get('cid') ?? '0';
const placeFid = `0x0:0x${BigInt(cid).toString(16)}`;

/** Inner token Google uses in review links: the review id is base64 of [0x0a, len, token…, 0x10, 0x01]. */
function innerToken(id: string): string {
  const bytes = Uint8Array.from(atob(id.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes.slice(2, 2 + bytes[1]));
}

/** Direct link that opens this one review on Google Maps (same format Google/Elfsight use). */
export function reviewUrl(id: string): string {
  return `https://www.google.com/maps/reviews/data=!4m8!14m7!1m6!2m5!1s${id}!2m1!1s${placeFid}!3m1!1s2@1:${innerToken(id)}%7C%7C`;
}
