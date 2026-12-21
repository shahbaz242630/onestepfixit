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
        '/reviews.html',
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
      // One budget for every page (the /reviews Elfsight exception was removed 2026-12-21).
      assertions: budgets(),
    },
    upload: {
      target: 'filesystem',
      outputDir: './.lighthouseci',
    },
  },
};
