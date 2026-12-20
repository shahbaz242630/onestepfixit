// JSON-LD builders. Rules (SEO_GEO_HANDOFF §4/#14, §5): no AggregateRating/Review,
// no invisible claims, service-area business => address is locality + country only.
import { site, SITE_URL, BUSINESS_ID, ORG_ID, WEBSITE_ID, absUrl, schemaSameAs } from './site';

const LOGO_URL = `${SITE_URL}/icon-512.png`;
const IMAGE_URL = `${SITE_URL}/og-default.jpg`;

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
    openingHoursSpecification: [
      {
        '@type': 'OpeningHoursSpecification',
        dayOfWeek: site.hours.days,
        opens: site.hours.opens,
        closes: site.hours.closes,
      },
    ],
    currenciesAccepted: site.currency,
    sameAs: schemaSameAs,
  };
}

/**
 * Offer for a bookable service: the lowest price shown in the page's price table
 * (same pricing.json the checkout charges), excl. VAT, with the booking URL.
 */
export type ServiceOffer = { minFils: number; url: string };

export function serviceSchema(opts: {
  name: string;
  description: string;
  path: string;
  image?: string;
  offer?: ServiceOffer;
}) {
  return {
    '@context': 'https://schema.org',
    '@type': 'Service',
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
              minPrice: opts.offer.minFils / 100,
              priceCurrency: site.currency,
              valueAddedTaxIncluded: false,
            },
          },
        }
      : {}),
  };
}

export type Crumb = { name: string; path: string };

export function breadcrumbSchema(crumbs: Crumb[]) {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: crumbs.map((c, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      name: c.name,
      item: absUrl(c.path),
    })),
  };
}
