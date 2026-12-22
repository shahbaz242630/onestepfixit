<?php
/**
 * Shared bootstrap for the /api endpoints. Plain PHP 8.2, no dependencies.
 *
 * Layout (repo → server):
 *   server/api/*.php        public endpoints (the only files the web may reach)
 *   server/lib/*.php        this library (never web-reachable)
 *   server/config.php       real secrets — created by hand on the server, never committed
 *   server/pricing.json     copy of src/data/pricing.json placed by the deploy
 *
 * Paths can be overridden in config.php: PRICING_JSON, DATA_DIR.
 */
declare(strict_types=1);

const OSF_SERVER_DIR = __DIR__ . '/..';
/** Where config.php lives. */
const OSF_CONFIG_FILE = OSF_SERVER_DIR . '/config.php';
/** Default pricing.json location on the server (deploy copies src/data/pricing.json here). */
const OSF_PRICING_JSON = OSF_SERVER_DIR . '/pricing.json';
/** Fallback used in the repo checkout (tests, local dev). */
const OSF_PRICING_JSON_REPO = OSF_SERVER_DIR . '/../src/data/pricing.json';

require_once __DIR__ . '/Pricing.php';
require_once __DIR__ . '/Text.php';
require_once __DIR__ . '/Validate.php';
require_once __DIR__ . '/Http.php';
require_once __DIR__ . '/RateLimit.php';
require_once __DIR__ . '/Stripe.php';
require_once __DIR__ . '/Mailer.php';
require_once __DIR__ . '/Booking.php';
require_once __DIR__ . '/Api.php';
require_once __DIR__ . '/Chat.php';

final class Config
{
    /**
     * Keys that must be set (and not left as the placeholder) before anything runs.
     * The Stripe keys are separate (paymentsReady()): without them the contact and
     * survey forms still work, only online payment and the webhook are off.
     */
    public const REQUIRED = ['MAIL_TO', 'MAIL_FROM', 'SITE_URL', 'DATA_DIR'];

    /** @var array<string,mixed>|null */
    private static ?array $cfg = null;

    /** @return array<string,mixed> */
    public static function load(string $file = OSF_CONFIG_FILE): array
    {
        if (self::$cfg !== null) {
            return self::$cfg;
        }
        if (!is_file($file)) {
            throw new RuntimeException('config.php missing');
        }
        $cfg = require $file;
        if (!is_array($cfg)) {
            throw new RuntimeException('config.php must return an array');
        }
        self::check($cfg);
        return self::$cfg = $cfg;
    }

    /** @param array<string,mixed> $cfg */
    public static function check(array $cfg): void
    {
        $required = self::REQUIRED;
        if (($cfg['MAIL_TRANSPORT'] ?? 'smtp') === 'smtp') {
            array_push($required, 'SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASSWORD');
        }
        foreach ($required as $key) {
            if (!self::isSet($cfg[$key] ?? null)) {
                throw new RuntimeException('config key not set: ' . $key);
            }
        }
        $key = $cfg['STRIPE_SECRET_KEY'] ?? null;
        if (self::isSet($key) && !str_starts_with((string) $key, 'sk_') && !str_starts_with((string) $key, 'rk_')) {
            throw new RuntimeException('STRIPE_SECRET_KEY looks wrong');
        }
    }

    /**
     * Online payment needs BOTH Stripe secrets: with only the API key a customer
     * could pay while the webhook that e-mails us the booking is still refused.
     *
     * @param array<string,mixed> $cfg
     */
    public static function paymentsReady(array $cfg): bool
    {
        $hooks = (array) ($cfg['STRIPE_WEBHOOK_SECRET'] ?? []);
        return self::isSet($cfg['STRIPE_SECRET_KEY'] ?? null)
            && $hooks !== []
            && array_filter($hooks, static fn($s) => !self::isSet($s)) === [];
    }

    private static function isSet(mixed $v): bool
    {
        return $v !== null && $v !== '' && $v !== 'change-me' && !(is_string($v) && str_contains($v, 'CHANGE-ME'));
    }

    /** @param array<string,mixed> $cfg */
    public static function pricing(array $cfg): Pricing
    {
        $path = $cfg['PRICING_JSON'] ?? (is_file(OSF_PRICING_JSON) ? OSF_PRICING_JSON : OSF_PRICING_JSON_REPO);
        return Pricing::fromFile((string) $path);
    }

    /**
     * Private writable directory (outside the web root) for rate-limit counters
     * and processed webhook ids. Creates sub-directories 0700 on first use.
     *
     * @param array<string,mixed> $cfg
     */
    public static function dataDir(array $cfg, string $sub): string
    {
        $base = rtrim((string) $cfg['DATA_DIR'], '/\\');
        if (!is_dir($base) && !@mkdir($base, 0700, true) && !is_dir($base)) {
            throw new RuntimeException('DATA_DIR not writable');
        }
        $deny = $base . '/.htaccess'; // belt and braces if DATA_DIR ever sits under the web root
        if (!is_file($deny)) {
            @file_put_contents($deny, "Require all denied\n");
        }
        $dir = $base . '/' . $sub;
        if (!is_dir($dir) && !@mkdir($dir, 0700, true) && !is_dir($dir)) {
            throw new RuntimeException('DATA_DIR not writable');
        }
        return $dir;
    }
}

/** Production error handling: log, never display. */
function osf_init_runtime(): void
{
    ini_set('display_errors', '0');
    ini_set('log_errors', '1');
    error_reporting(E_ALL);
    date_default_timezone_set('Asia/Dubai');
    set_exception_handler(static function (Throwable $e): void {
        error_log('[osf] uncaught ' . get_class($e) . ': ' . $e->getMessage());
        if (!headers_sent()) {
            Http::json(500, ['ok' => false, 'error' => 'server_error', 'message' => Http::GENERIC_ERROR]);
        }
        exit;
    });
}
