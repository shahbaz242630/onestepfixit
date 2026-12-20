// Lighthouse CI budgets (SEO_GEO_HANDOFF P1 #16, BUILD_SPEC performance budget).
// Mobile emulation (Lighthouse default) over the static build in dist/.
//   npm run build && npm run test:lh
// Reports are written to .lighthouseci/ (never uploaded to public storage).
function budgets() {
  return {
    'categories:performance': ['error', { minScore: 0.9 }],
    'categories:accessibility': ['error', { minScore: 0.95 }],
    'categories:best-practices': ['error', { minScore: 0.95 }],
    'categories:seo': ['error', { minScore: 0.95 }],
    'largest-contentful-paint': ['error', { maxNumericValue: 2500 }],
    'cumulative-layout-shift': ['error', { maxNumericValue: 0.1 }],
    'total-blocking-time': ['warn', { maxNumericValue: 200 }],
  };
}

module.exports = {
  ci: {
    collect: {
      staticDistDir: './dist',
      // Fixed list of the pages that matter most (2026-12-20: autodiscovery picked the first
      // 8 files alphabetically — mostly blog posts — and missed a homepage CLS regression).
      // Paths are resolved against LHCI's static server for dist/.
      url: [
        '/index.html',
        '/home-renovations/details.html',
        '/plumbing-and-electrician/details.html',
        '/emergency/checkout/1.html',
        '/about-us.html',
        '/contact-us.html',
        '/areas.html',
        '/what-to-expect-during-a-full-home-renovation-in-dubai-a-step-by-step-experience-guide.html',
      ],
      // The error page is noindex on purpose (SEO category would always fail).
      autodiscoverUrlBlocklist: ['/404.html'],
      numberOfRuns: 3,
      settings: {
        // Canonicals point at https://onestepfixit.ae while LHCI serves localhost;
        // tests/seo-audit.test.mjs checks canonicals strictly instead.
        skipAudits: ['canonical'],
        chromeFlags: '--no-sandbox',
      },
    },
    assert: {
      assertMatrix: [
        {
          // /reviews loads the Elfsight Google-reviews widget eagerly. Measured
          // 2026-12-19: its JS adds ~1.4-1.7 s Total Blocking Time (performance
          // ~0.70) and two third-party cookies (elfsight_viewed_recently, _cfuvid;
          // best-practices 0.77). Known, accepted exception for this page only;
          // LCP/CLS budgets still apply. Tighten if the widget is lazy-loaded.
          matchingUrlPattern: '/reviews',
          assertions: {
            ...budgets(),
            'categories:performance': ['error', { minScore: 0.6 }],
            'categories:best-practices': ['error', { minScore: 0.75 }],
            'total-blocking-time': 'off',
          },
        },
        {
          matchingUrlPattern: '^(?!.*/reviews).*$',
          assertions: budgets(),
        },
      ],
    },
    upload: {
      target: 'filesystem',
      outputDir: './.lighthouseci',
    },
  },
};
