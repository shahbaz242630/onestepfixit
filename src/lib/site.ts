// Shared helpers built only from src/data/site.json + services.json
// (single source of truth — never hard-code phone, WhatsApp or URLs elsewhere).
import site from '../data/site.json';
import servicesData from '../data/services.json';

export { site };

export type Service = (typeof servicesData)[number];

export const services: Service[] = [...servicesData].sort((a, b) => a.order - b.order);
export const detailServices = services.filter((s) => s.hasDetailsPage);

export const serviceBySlug = (slug: string) => services.find((s) => s.slug === slug);

export const SITE_URL = site.url.replace(/\/$/, '');
export const BUSINESS_ID = `${SITE_URL}/#business`;
export const ORG_ID = `${SITE_URL}/#organization`;
export const WEBSITE_ID = `${SITE_URL}/#website`;

/** Absolute URL for a site path. '/' stays '/', everything else has no trailing slash. */
export function absUrl(path: string): string {
  if (!path || path === '/') return `${SITE_URL}/`;
  const p = path.startsWith('/') ? path : `/${path}`;
  return `${SITE_URL}${p.replace(/\/+$/, '')}`;
}

/** tel: link, e.g. tel:+971503699774 */
export const telHref = `tel:${site.phone}`;

export const DEFAULT_WA_TEXT = 'Hi One Step Fix It, I need help with a home repair.';

/**
 * Official wa.me click-to-chat format: digits only, no '+', optional ?text=.
 * The base comes from site.json (`whatsapp`), so changing the number there changes it everywhere.
 */
export function waHref(text: string = DEFAULT_WA_TEXT): string {
  const base = site.whatsapp.replace(/\/+$/, '').replace('wa.me/+', 'wa.me/');
  return text ? `${base}?text=${encodeURIComponent(text)}` : base;
}

export const serviceWaText = (name: string, mode: string) =>
  mode === 'quote'
    ? `Hi One Step Fix It, I'd like a quote for ${name}.`
    : `Hi One Step Fix It, I'd like to book ${name}.`;

export const detailsPath = (slug: string) => `/${slug}/details`;
export const checkoutPath = (slug: string) => `/${slug}/checkout/1`;

export const mailHref = `mailto:${site.email}`;

/** The business's own Google Business Profile (owner-supplied, 2026-12-20). */
export const googleReviewsHref = site.googleBusinessProfile;

/** sameAs for JSON-LD: social profiles + the Google Business Profile. */
export const schemaSameAs = [...site.sameAs, site.googleBusinessProfile];

/** "08:00" -> "8:00 am" */
export function prettyTime(t: string): string {
  const [h, m] = t.split(':').map(Number);
  const suffix = h >= 12 ? 'pm' : 'am';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(m).padStart(2, '0')} ${suffix}`;
}

/** Midday breaks (e.g. Friday prayers), same as the Google Business Profile. */
export const hoursBreaks: { day: string; from: string; to: string }[] = site.hours.breaks ?? [];

const breaksLabel = hoursBreaks.length
  ? ` (${hoursBreaks.map((b) => `${b.day}: closed ${prettyTime(b.from)} – ${prettyTime(b.to)}`).join('; ')})`
  : '';

export const hoursLabel =
  (site.hours.days.length === 7
    ? `Every day, ${prettyTime(site.hours.opens)} – ${prettyTime(site.hours.closes)}`
    : `${site.hours.days[0]}–${site.hours.days[site.hours.days.length - 1]}, ${prettyTime(site.hours.opens)} – ${prettyTime(site.hours.closes)}`) +
  breaksLabel;
