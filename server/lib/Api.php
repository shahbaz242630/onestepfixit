<?php
/**
 * The three request handlers behind server/api/*.php. Each endpoint file is a
 * two-line wrapper so this logic stays out of the web-reachable directory.
 *
 * Errors: JSON callers get {ok:false, error:<code>, message, fields?}; form
 * posts are redirected back to the page they came from with ?error=<code>.
 * Internal details are only ever written to the PHP error log.
 */
declare(strict_types=1);

final class Api
{
    private const RATE_WINDOW = 900; // 15 minutes
    private const RATE_CHECKOUT = 10;
    private const RATE_REQUEST = 5;
    /**
     * Site-wide ceilings per window (all visitors together). Far above real
     * traffic for a single local business; they stop a bot that rotates IPs
     * from flooding the inbox (each request/checkout can send an e-mail).
     */
    public const GLOBAL_CHECKOUT = 60;
    public const GLOBAL_REQUEST = 30;
    private const WEBHOOK_MAX_BYTES = 1048576;

    /** @var array<string,mixed> */
    private array $cfg;
    private bool $json;
    /** @var list<string> */
    private array $origins;

    private function __construct()
    {
        $this->cfg = Config::load();
        $this->json = Http::wantsJson($_SERVER);
        $this->origins = Http::allowedOrigins($this->cfg);
    }

    /** POST /api/checkout.php — price server-side, create a Stripe Checkout Session, send the browser there. */
    public static function checkout(): void
    {
        $api = self::boot();
        $in = $api?->guard('checkout', self::RATE_CHECKOUT, self::GLOBAL_CHECKOUT);
        if ($api === null || $in === null) {
            return;
        }
        $slug = is_string($in['service'] ?? null) ? $in['service'] : '';
        $fallback = '/' . (preg_match('/^[a-z0-9-]{1,60}$/D', $slug) === 1 ? $slug . '/checkout/1' : '');

        $pricing = Config::pricing($api->cfg);
        $quote = $api->price($pricing, $slug, $in, $fallback);
        if ($quote === null) {
            return;
        }
        if ($quote['mode'] === 'quote') {
            // e.g. painting for a villa: no online price, it is a free survey request
            $api->handleRequest('quote', $in, $pricing, $quote, $fallback);
            return;
        }

        $service = (array) $pricing->service($slug);
        $window = $pricing->data()['bookingWindow'];
        [$customer, $errors] = Validate::customer($in, [
            'address' => true,
            'schedule' => true,
            'notesRequired' => !empty($service['notesRequired']),
            'hours' => $service['hours'] ?? $window['defaultHours'],
            'maxDaysAhead' => (int) $window['maxDaysAhead'],
        ], self::now());
        if ($errors !== []) {
            $api->fail(422, 'validation', $fallback, $errors);
            return;
        }

        $ref = Booking::ref();
        $params = Stripe::checkoutSessionParams(
            $quote,
            (string) $service['name'],
            (string) ($pricing->data()['vatLabel'] ?? 'VAT 5%'),
            $customer,
            (string) $api->cfg['SITE_URL'],
            $ref,
            time()
        );
        try {
            $session = Stripe::request((string) $api->cfg['STRIPE_SECRET_KEY'], 'POST', '/v1/checkout/sessions', $params, 'checkout-' . $ref);
        } catch (StripeError $e) {
            error_log('[osf] checkout ' . $ref . ': ' . $e->getMessage());
            $api->fail(502, 'payment_unavailable', $fallback);
            return;
        }
        $url = is_string($session['url'] ?? null) ? $session['url'] : '';
        if (!str_starts_with($url, 'https://checkout.stripe.com/')) {
            error_log('[osf] checkout ' . $ref . ': unexpected session url');
            $api->fail(502, 'payment_unavailable', $fallback);
            return;
        }
        if ($api->json) {
            Http::json(200, ['ok' => true, 'url' => $url, 'ref' => $ref]);
        } else {
            Http::redirect($url);
        }
    }

    /** POST /api/quote.php (survey request) and /api/contact.php (contact form). */
    public static function request(string $kind): void
    {
        $api = self::boot();
        $in = $api?->guard('request', self::RATE_REQUEST, self::GLOBAL_REQUEST);
        if ($api === null || $in === null) {
            return;
        }
        $pricing = Config::pricing($api->cfg);
        if ($kind === 'contact') {
            $api->handleRequest('contact', $in, $pricing, null, '/contact-us');
            return;
        }
        $slug = is_string($in['service'] ?? null) ? $in['service'] : '';
        $fallback = '/' . (preg_match('/^[a-z0-9-]{1,60}$/D', $slug) === 1 ? $slug . '/checkout/1' : 'contact-us');
        $quote = $api->price($pricing, $slug, $in, $fallback);
        if ($quote !== null) {
            $api->handleRequest('quote', $in, $pricing, $quote, $fallback);
        }
    }

    /** POST /api/stripe-webhook.php — Stripe → us. Signature-verified, idempotent. */
    public static function webhook(): void
    {
        try {
            $cfg = Config::load();
        } catch (Throwable $e) {
            error_log('[osf] webhook config: ' . $e->getMessage());
            Http::json(503, ['ok' => false]);
            return;
        }
        if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') {
            Http::methodNotAllowed();
            return;
        }
        $payload = file_get_contents('php://input', false, null, 0, self::WEBHOOK_MAX_BYTES + 1);
        if (!is_string($payload) || $payload === '' || strlen($payload) > self::WEBHOOK_MAX_BYTES) {
            Http::json(400, ['ok' => false]);
            return;
        }
        $header = (string) ($_SERVER['HTTP_STRIPE_SIGNATURE'] ?? '');
        $secrets = (array) $cfg['STRIPE_WEBHOOK_SECRET']; // a list is allowed while rotating secrets
        $valid = false;
        foreach ($secrets as $secret) {
            $valid = $valid || (is_string($secret) && Stripe::verifySignature($payload, $header, $secret));
        }
        if (!$valid) {
            Http::json(400, ['ok' => false, 'error' => 'bad_signature']);
            return;
        }
        $event = json_decode($payload, true);
        if (!is_array($event)) {
            Http::json(400, ['ok' => false]);
            return;
        }
        $status = self::processEvent($event, $cfg, Config::pricing($cfg), new Mailer($cfg));
        Http::json($status, ['received' => $status === 200]);
    }

    /**
     * Handle a verified event. Returns the HTTP status for Stripe: 200 = done
     * (or nothing to do), 5xx = please retry later.
     *
     * @param array<string,mixed> $event
     * @param array<string,mixed> $cfg
     */
    public static function processEvent(array $event, array $cfg, Pricing $pricing, Mailer $mailer): int
    {
        $c = Booking::classify($event);
        if ($c['action'] === 'ignore' || !isset($c['session'])) {
            return 200;
        }
        $b = Booking::fromSession($c['session'], $pricing);
        if ($b['sessionId'] === '') {
            return 200;
        }
        $to = (string) (($cfg['MAIL_TO_BOOKINGS'] ?? '') ?: $cfg['MAIL_TO']);
        $result = Booking::once(Config::dataDir($cfg, 'events'), $c['action'] . ':' . $b['sessionId'], static function () use ($c, $b, $to, $mailer): bool {
            if ($c['action'] === 'failed') {
                [$subject, $body] = Booking::businessFailedEmail($b);
                return $mailer->send($to, $subject, $body, $b['customer']['email'] ?: null);
            }
            [$subject, $body] = Booking::businessPaidEmail($b);
            if (!$mailer->send($to, $subject, $body, $b['customer']['email'] ?: null)) {
                return false; // business must hear about every paid booking: let Stripe retry
            }
            if ($b['customer']['email'] !== '') {
                [$subject, $body] = Booking::customerPaidEmail($b);
                if (!$mailer->send($b['customer']['email'], $subject, $body, $to)) {
                    error_log('[osf] customer confirmation not sent for ' . $b['ref']);
                }
            }
            return true;
        });
        return match ($result) {
            'ran', 'done' => 200,
            'busy' => 503,
            default => 500,
        };
    }

    // ── shared steps ─────────────────────────────────────────────────────────

    private static function boot(): ?self
    {
        try {
            return new self();
        } catch (Throwable $e) {
            error_log('[osf] config: ' . $e->getMessage());
            Http::json(503, ['ok' => false, 'error' => 'unavailable', 'message' => Http::GENERIC_ERROR]);
            return null;
        }
    }

    /**
     * Method, origin, body, honeypot and rate-limit checks.
     * @return array<string,mixed>|null the request fields, or null if a response was already sent
     */
    private function guard(string $bucket, int $limit, int $globalLimit): ?array
    {
        if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') {
            Http::methodNotAllowed();
            return null;
        }
        if (!Http::sameOrigin($_SERVER, $this->origins)) {
            Http::json(403, ['ok' => false, 'error' => 'forbidden']);
            return null;
        }
        $in = Http::input($_SERVER, $_POST);
        if ($in === null) {
            $this->fail(400, 'bad_request', '/');
            return null;
        }
        $honeypot = $in['website'] ?? '';
        if ($honeypot !== '' && $honeypot !== null) {
            // A bot filled the hidden field: pretend it worked, send nothing.
            $this->done('/checkout/success?request=quote', ['ok' => true]);
            return null;
        }
        $ip = Http::clientIp($_SERVER, Http::trustedProxies($this->cfg));
        if (!self::allowed(Config::dataDir($this->cfg, 'ratelimit'), $bucket, $ip, $limit, $globalLimit, self::RATE_WINDOW)) {
            header('Retry-After: ' . self::RATE_WINDOW);
            $this->fail(429, 'rate_limited', '/');
            return null;
        }
        return $in;
    }

    /**
     * Per-IP limit first (so one noisy client never uses up the shared budget),
     * then the site-wide ceiling for the bucket.
     */
    public static function allowed(string $dir, string $bucket, string $ip, int $perIp, int $global, int $windowSec, ?int $now = null): bool
    {
        return RateLimit::hit($dir, $bucket, $ip, $perIp, $windowSec, $now)
            && RateLimit::hit($dir, $bucket . '-global', 'all', $global, $windowSec, $now);
    }

    /**
     * Server-side price for the posted options (`opt` object / opt[...] form fields).
     * @param array<string,mixed> $in
     * @return array<string,mixed>|null
     */
    private function price(Pricing $pricing, string $slug, array $in, string $fallback): ?array
    {
        $opt = $in['opt'] ?? [];
        if (!is_array($opt)) {
            $this->fail(422, 'invalid_options', $fallback);
            return null;
        }
        try {
            return $pricing->quote($slug, $opt);
        } catch (PricingError $e) {
            if ($e->errorCode === 'config') {
                error_log('[osf] pricing config: ' . $e->getMessage());
                $this->fail(500, 'server_error', $fallback);
            } else {
                $this->fail(422, $e->errorCode === 'unknown_service' ? 'unknown_service' : 'invalid_options', $fallback);
            }
            return null;
        }
    }

    /**
     * @param array<string,mixed> $in
     * @param array<string,mixed>|null $quote
     */
    private function handleRequest(string $kind, array $in, Pricing $pricing, ?array $quote, string $fallback): void
    {
        $isContact = $kind === 'contact';
        $window = $pricing->data()['bookingWindow'];
        $service = $quote !== null ? (array) $pricing->service((string) $quote['service']) : [];
        [$c, $errors] = Validate::customer($in, $isContact
            ? ['message' => true, 'service' => true]
            : ['address' => true, 'schedule' => true, 'hours' => $service['hours'] ?? $window['defaultHours'], 'maxDaysAhead' => (int) $window['maxDaysAhead']],
            self::now());
        if ($errors !== []) {
            $this->fail(422, 'validation', $fallback, $errors);
            return;
        }
        $ref = Booking::ref();
        if ($isContact) {
            $slug = $c['service'] ?? '';
            $known = $pricing->service($slug);
            $serviceName = is_string($known['name'] ?? null) ? $known['name'] : $slug;
            $options = [];
        } else {
            $serviceName = (string) ($service['name'] ?? '');
            $options = $pricing->describe((string) $quote['service'], $quote['selections']);
        }
        [$subject, $body] = Booking::requestEmail($kind, $serviceName, $options, $c, $ref);
        if (!(new Mailer($this->cfg))->send((string) $this->cfg['MAIL_TO'], $subject, $body, $c['email'])) {
            $this->fail(500, 'send_failed', $fallback);
            return;
        }
        $path = $isContact
            ? (string) ($this->cfg['CONTACT_SUCCESS_PATH'] ?? '/contact-us?sent=1')
            : (string) ($this->cfg['QUOTE_SUCCESS_PATH'] ?? '/checkout/success?request=quote');
        $this->done($path, ['ok' => true, 'ref' => $ref]);
    }

    /** @param array<string,mixed> $body */
    private function done(string $path, array $body): void
    {
        if ($this->json) {
            Http::json(200, $body);
        } else {
            Http::redirect(rtrim((string) $this->cfg['SITE_URL'], '/') . $path);
        }
    }

    /** @param array<string,string> $fields field → error code */
    private function fail(int $status, string $code, string $fallback, array $fields = []): void
    {
        if ($this->json) {
            $body = ['ok' => false, 'error' => $code, 'message' => self::message($code)];
            if ($fields !== []) {
                $body['fields'] = $fields;
            }
            Http::json($status, $body);
            return;
        }
        $path = Http::backPath($_SERVER, $this->origins, $fallback);
        $q = 'error=' . rawurlencode($code);
        if ($fields !== []) {
            $q .= '&fields=' . rawurlencode(implode(',', array_keys($fields)));
        }
        Http::redirect(rtrim((string) $this->cfg['SITE_URL'], '/') . $path . '?' . $q . '#booking');
    }

    public static function message(string $code): string
    {
        return match ($code) {
            'validation' => 'Please check the highlighted fields.',
            'invalid_options', 'unknown_service' => 'Please choose your options again.',
            'rate_limited' => 'Too many attempts. Please wait a few minutes, or call or WhatsApp us.',
            'payment_unavailable' => 'Online payment is not available right now. Please try again shortly, or call or WhatsApp us on +971 50 369 9774.',
            default => Http::GENERIC_ERROR,
        };
    }

    private static function now(): DateTimeImmutable
    {
        return new DateTimeImmutable('now', new DateTimeZone('Asia/Dubai'));
    }
}
