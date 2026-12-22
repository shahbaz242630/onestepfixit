<?php
/**
 * Copy to server/config.php ON THE SERVER ONLY and fill in real values.
 * config.php is git-ignored and must never be committed. File mode 0600.
 * The endpoints refuse to run (HTTP 503) while any required key is missing
 * or still says "change-me". Exception: without the two Stripe keys only online
 * payment is off; the contact and survey forms still work.
 */
declare(strict_types=1);

return [
    // Stripe Dashboard → Developers → API keys. Secret key (sk_live_… / sk_test_…).
    // A restricted key (rk_…) with "Checkout Sessions: write" is enough and safer.
    'STRIPE_SECRET_KEY' => 'change-me',
    // Stripe Dashboard → Developers → Webhooks → endpoint → Signing secret (whsec_…).
    // While rotating, a list of two secrets is accepted: ['whsec_new…', 'whsec_old…'].
    'STRIPE_WEBHOOK_SECRET' => 'change-me',

    // Public site and the origins allowed to post to /api (CSRF protection).
    'SITE_URL' => 'https://onestepfixit.ae',
    'ALLOWED_ORIGINS' => ['https://onestepfixit.ae', 'https://www.onestepfixit.ae'],

    // Reverse proxies/CDNs (CIDRs) allowed to tell us the visitor IP via
    // X-Forwarded-For. Leave EMPTY unless REMOTE_ADDR is proven to be the proxy
    // (otherwise every visitor shares one rate-limit bucket). Never list 0.0.0.0/0.
    'TRUSTED_PROXIES' => [],

    // Where e-mails go. MAIL_TO_BOOKINGS (paid bookings) falls back to MAIL_TO.
    'MAIL_TO' => 'change-me',
    'MAIL_TO_BOOKINGS' => '',
    'MAIL_FROM' => 'change-me',            // a mailbox on the domain, e.g. bookings@onestepfixit.ae
    'MAIL_FROM_NAME' => 'One Step Fix It',

    // "smtp" (recommended), "mail" (PHP mail()), or "log" (local testing: writes .eml files to DATA_DIR/outbox).
    'MAIL_TRANSPORT' => 'smtp',
    'SMTP_HOST' => 'smtp.hostinger.com',
    'SMTP_PORT' => 465,                    // 465 = implicit TLS, 587 = STARTTLS
    'SMTP_USER' => 'change-me',
    'SMTP_PASSWORD' => 'change-me',

    // Private, writable directory OUTSIDE public_html (rate-limit counters,
    // processed webhook markers). Created 0700 on first use.
    'DATA_DIR' => '/home/CHANGE-ME/domains/onestepfixit.ae/private-data',

    // Website chat assistant (Claude Haiku 5.5). Optional: the other endpoints
    // work without these. The chat stays off (and the widget hides itself)
    // until CHAT_ENABLED is true AND a real key is set.
    // Key: Claude Console → API keys (sk-ant-…). Give it its own workspace
    // with a monthly spend limit.
    'ANTHROPIC_API_KEY' => 'change-me',
    'CHAT_ENABLED' => false,
    'CHAT_DAILY_LIMIT' => 200,             // chat requests per day for all visitors together

    // Optional overrides.
    // 'PRICING_JSON' => __DIR__ . '/pricing.json',        // default; deploy copies src/data/pricing.json here
    // 'QUOTE_SUCCESS_PATH' => '/checkout/success?request=quote',
    // 'CONTACT_SUCCESS_PATH' => '/contact-us?sent=1',
];
