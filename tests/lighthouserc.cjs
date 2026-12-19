// Lighthouse CI budgets (SEO_GEO_HANDOFF P1 #16, BUILD_SPEC performance budget).
// Mobile emulation (Lighthouse default) over the static build in dist/.
//   npm run build && npm run test:lh
// Reports are written to .lighthouseci/ (never uploaded to public storage).
module.exports = {
  ci: {
    collect: {
      staticDistDir: './dist',
      // Auto-discovers pages from dist/; cap it so CI stays fast as pages grow.
      maxAutodiscoverUrls: 8,
      numberOfRuns: 3,
      settings: {
        // Canonicals point at https://onestepfixit.ae while LHCI serves localhost;
        // tests/seo-audit.test.mjs checks canonicals strictly instead.
        skipAudits: ['canonical'],
        chromeFlags: '--no-sandbox',
      },
    },
    assert: {
      assertions: {
        'categories:performance': ['error', { minScore: 0.9 }],
        'categories:accessibility': ['error', { minScore: 0.95 }],
        'categories:best-practices': ['error', { minScore: 0.95 }],
        'categories:seo': ['error', { minScore: 0.95 }],
        'largest-contentful-paint': ['error', { maxNumericValue: 2500 }],
        'cumulative-layout-shift': ['error', { maxNumericValue: 0.1 }],
        'total-blocking-time': ['warn', { maxNumericValue: 200 }],
      },
    },
    upload: {
      target: 'filesystem',
      outputDir: './.lighthouseci',
    },
  },
};
