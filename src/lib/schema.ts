// JSON-LD builders. Rules (SEO_GEO_HANDOFF §4/#14, §5): no AggregateRating/Review,
// no invisible claims, service-area business => address is locality + country only.
import { site, SITE_URL, BUSINESS_ID, ORG_ID, WEBSITE_ID, absUrl, schemaSameAs } from './site';
import { inclVat } from './price-table';

const LOGO_URL = `${SITE_URL}/icon-512.png`;
const IMAGE_URL = `${SITE_URL}/og-default.jpg`;

/** Opening hours as Google expects them: a day with a midday break gets two time ranges. */
function openingHours() {
  const breaks: { day: string; from: string; to: string }[] = site.hours.breaks ?? [];
  const spec = (dayOfWeek: string[], opens: string, closes: string) => ({
    '@type': 'OpeningHoursSpecification',
    dayOfWeek,
    opens,
    closes,
  });
  const plain = site.hours.days.filter((d) => !breaks.some((b) => b.day === d));
  return [
    spec(plain, site.hours.opens, site.hours.closes),
    ...breaks.flatMap((b) => [spec([b.day], site.hours.opens, b.from), spec([b.day], b.to, site.hours.closes)]),
  ];
}

export function organizationSchema() {
  return {
    '@context': 'https://schema.org',
    '@type': 'Organization',
    '@id': ORG_ID,
    name: site.name,
    legalName: site.legalName,
    url: `${SITE_URL}/`,
    logo: LOGO_URL,
    email: site.email,
    telephone: site.phone,
    sameAs: schemaSameAs,
  };
}

export function websiteSchema() {
  return {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    '@id': WEBSITE_ID,
    name: site.name,
    url: `${SITE_URL}/`,
    inLanguage: 'en-AE',
    publisher: { '@id': ORG_ID },
  };
}

export function businessSchema() {
  return {
    '@context': 'https://schema.org',
    '@type': 'HomeAndConstructionBusiness',
    '@id': BUSINESS_ID,
    name: site.name,
    legalName: site.legalName,
    slogan: site.tagline,
    url: `${SITE_URL}/`,
    telephone: site.phone,
    email: site.email,
    logo: LOGO_URL,
    image: IMAGE_URL,
    parentOrganization: { '@id': ORG_ID },
    address: {
      '@type': 'PostalAddress',
      addressLocality: site.locality,
      addressCountry: site.country,
    },
    areaServed: { '@type': 'City', name: site.areaServed },
    openingHoursSpecification: openingHours(),
    currenciesAccepted: site.currency,
    sameAs: schemaSameAs,
  };
}

/**
 * Offer for a bookable service: the lowest price shown in the page's price table
 * (same pricing.json the checkout charges; minFils ex-VAT, published VAT-inclusive), with the booking URL.
 */
export type ServiceOffer = { minFils: number; url: string };

export function serviceSchema(opts: {
  name: string;
  description: string;
  path: string;
  image?: string;
  offer?: ServiceOffer;
  /** BCP 47 language of the page (translated pages only) */
  inLanguage?: string;
}) {
  return {
    '@context': 'https://schema.org',
    '@type': 'Service',
    ...(opts.inLanguage ? { inLanguage: opts.inLanguage } : {}),
    '@id': `${absUrl(opts.path)}#service`,
    name: opts.name,
    serviceType: opts.name,
    description: opts.description,
    url: absUrl(opts.path),
    ...(opts.image ? { image: opts.image } : {}),
    // Reference only: the full business node is on the same page (businessSchema()),
    // so Google sees ONE complete local business, not a name-only stub.
    provider: { '@id': BUSINESS_ID },
    areaServed: { '@type': 'City', name: site.areaServed },
    ...(opts.offer
      ? {
          offers: {
            '@type': 'Offer',
            url: absUrl(opts.offer.url),
            priceCurrency: site.currency,
            availability: 'https://schema.org/InStock',
            areaServed: { '@type': 'City', name: site.areaServed },
            priceSpecification: {
              '@type': 'PriceSpecification',
              // VAT-inclusive, the same figure the price table leads with (UAE price-display rule)
              minPrice: inclVat(opts.offer.minFils) / 100,
              priceCurrency: site.currency,
              valueAddedTaxIncluded: true,
            },
          },
        }
      : {}),
  };
}

export type Crumb = { name: string; path: string };

export function breadcrumbSchema(crumbs: Crumb[], inLanguage?: string) {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    ...(inLanguage ? { inLanguage } : {}),
    itemListElement: crumbs.map((c, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      name: c.name,
      item: absUrl(c.path),
    })),
  };
}

/** FAQPage from the SAME items as the visible FAQ (word for word; Google sd-policies). Bing uses it; Google ignores it harmlessly. */
export function faqSchema(items: { q: string; a: string }[], inLanguage?: string) {
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    ...(inLanguage ? { inLanguage } : {}),
    mainEntity: items.map((f) => ({
      '@type': 'Question',
      name: f.q,
      acceptedAnswer: { '@type': 'Answer', text: f.a },
    })),
  };
}
