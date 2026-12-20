<?php
/** Request parsing, same-origin check and responses for the /api endpoints. */
declare(strict_types=1);

final class Http
{
    public const GENERIC_ERROR = 'Sorry, something went wrong. Please try again, or call or WhatsApp us on +971 50 369 9774.';
    public const MAX_BODY_BYTES = 32768;

    /** Common headers for every API response. */
    public static function baseHeaders(): void
    {
        header_remove('X-Powered-By'); // do not advertise the exact PHP version
        header('X-Content-Type-Options: nosniff');
        header('Cache-Control: no-store');
        header('Referrer-Policy: strict-origin-when-cross-origin');
        header('X-Frame-Options: DENY');
        header("Content-Security-Policy: default-src 'none'; frame-ancestors 'none'");
    }

    /** @param array<string,mixed> $body */
    public static function json(int $status, array $body): void
    {
        http_response_code($status);
        self::baseHeaders();
        header('Content-Type: application/json; charset=utf-8');
        echo json_encode($body, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
    }

    public static function redirect(string $url, int $status = 303): void
    {
        http_response_code($status);
        self::baseHeaders();
        header('Location: ' . str_replace(["\r", "\n"], '', $url));
    }

    public static function methodNotAllowed(): void
    {
        header('Allow: POST');
        self::json(405, ['ok' => false, 'error' => 'method_not_allowed']);
    }

    /** True if the client asked for JSON (fetch) rather than a normal form post. */
    public static function wantsJson(array $server): bool
    {
        $ct = strtolower((string) ($server['CONTENT_TYPE'] ?? ''));
        $accept = strtolower((string) ($server['HTTP_ACCEPT'] ?? ''));
        return str_starts_with($ct, 'application/json') || (str_contains($accept, 'application/json') && !str_contains($accept, 'text/html'));
    }

    /**
     * Request body as an array: JSON (fetch) or form fields.
     * @return array<string,mixed>|null null if the body is malformed or too big
     */
    public static function input(array $server, array $post): ?array
    {
        if ((int) ($server['CONTENT_LENGTH'] ?? 0) > self::MAX_BODY_BYTES) {
            return null;
        }
        $ct = strtolower((string) ($server['CONTENT_TYPE'] ?? ''));
        if (str_starts_with($ct, 'application/json')) {
            $raw = file_get_contents('php://input', false, null, 0, self::MAX_BODY_BYTES + 1);
            if ($raw === false || strlen($raw) > self::MAX_BODY_BYTES) {
                return null;
            }
            try {
                $data = json_decode($raw, true, 8, JSON_THROW_ON_ERROR);
            } catch (JsonException) {
                return null;
            }
            return is_array($data) ? $data : null;
        }
        if (str_starts_with($ct, 'application/x-www-form-urlencoded') || str_starts_with($ct, 'multipart/form-data')) {
            return $post;
        }
        return null;
    }

    /**
     * CSRF-style protection for a cookie-less API: the browser's Origin (or,
     * failing that, Referer) must be one of our own origins. Requests with
     * neither header are refused.
     *
     * @param list<string> $allowedOrigins e.g. ['https://onestepfixit.ae']
     */
    public static function sameOrigin(array $server, array $allowedOrigins): bool
    {
        $allowed = array_map(static fn(string $o): string => rtrim(strtolower($o), '/'), $allowedOrigins);
        $origin = $server['HTTP_ORIGIN'] ?? null;
        if (is_string($origin) && $origin !== '' && $origin !== 'null') {
            return in_array(rtrim(strtolower($origin), '/'), $allowed, true);
        }
        $referer = $server['HTTP_REFERER'] ?? null;
        if (is_string($referer) && $referer !== '') {
            $p = parse_url($referer);
            if (!is_array($p) || !isset($p['scheme'], $p['host'])) {
                return false;
            }
            $o = strtolower($p['scheme'] . '://' . $p['host'] . (isset($p['port']) ? ':' . $p['port'] : ''));
            return in_array($o, $allowed, true);
        }
        return false;
    }

    /**
     * Same-site path to send the visitor back to (from Referer), or the fallback.
     * Only a path on our own site is ever returned — never an open redirect.
     */
    public static function backPath(array $server, array $allowedOrigins, string $fallback): string
    {
        $referer = $server['HTTP_REFERER'] ?? '';
        if (is_string($referer) && $referer !== '' && self::sameOrigin(['HTTP_REFERER' => $referer], $allowedOrigins)) {
            $path = (string) (parse_url($referer, PHP_URL_PATH) ?? '/');
            if (preg_match('#^/[A-Za-z0-9/_\-.]*$#D', $path) === 1 && !str_starts_with($path, '//')) {
                return $path;
            }
        }
        return $fallback;
    }

    /**
     * Client IP for rate limiting.
     *
     * By default REMOTE_ADDR only: forwarded headers are client-controlled. If
     * the site sits behind a reverse proxy/CDN that does NOT already restore the
     * visitor address into REMOTE_ADDR, list the proxy ranges in config
     * TRUSTED_PROXIES. X-Forwarded-For is then honoured ONLY when the direct peer
     * is one of them, and is read right-to-left, skipping trusted hops, so a
     * visitor cannot pick their own rate-limit key by sending a fake header.
     *
     * @param list<string> $trustedProxies CIDRs or single IPs
     */
    public static function clientIp(array $server, array $trustedProxies = []): string
    {
        $ip = (string) ($server['REMOTE_ADDR'] ?? '');
        if (filter_var($ip, FILTER_VALIDATE_IP) === false) {
            return '0.0.0.0';
        }
        if ($trustedProxies === [] || !self::ipInAny($ip, $trustedProxies)) {
            return $ip;
        }
        $xff = $server['HTTP_X_FORWARDED_FOR'] ?? '';
        if (!is_string($xff) || $xff === '' || strlen($xff) > 2048) {
            return $ip;
        }
        foreach (array_reverse(array_map('trim', explode(',', $xff))) as $hop) {
            if (filter_var($hop, FILTER_VALIDATE_IP) === false) {
                return $ip; // malformed chain: fall back to the proxy address
            }
            if (!self::ipInAny($hop, $trustedProxies)) {
                return $hop;
            }
        }
        return $ip;
    }

    /** @param array<string,mixed> $cfg @return list<string> */
    public static function trustedProxies(array $cfg): array
    {
        $list = $cfg['TRUSTED_PROXIES'] ?? [];
        return is_array($list) ? array_values(array_filter($list, 'is_string')) : [];
    }

    /** @param list<string> $cidrs */
    public static function ipInAny(string $ip, array $cidrs): bool
    {
        foreach ($cidrs as $cidr) {
            if (self::ipInCidr($ip, $cidr)) {
                return true;
            }
        }
        return false;
    }

    /** True if $ip is inside $cidr ("203.0.113.0/24", "2001:db8::/32" or a single address). */
    public static function ipInCidr(string $ip, string $cidr): bool
    {
        [$net, $bits] = array_pad(explode('/', trim($cidr), 2), 2, null);
        if (filter_var($ip, FILTER_VALIDATE_IP) === false || filter_var((string) $net, FILTER_VALIDATE_IP) === false) {
            return false;
        }
        $ipBin = inet_pton($ip);
        $netBin = inet_pton((string) $net);
        if ($ipBin === false || $netBin === false || strlen($ipBin) !== strlen($netBin)) {
            return false;
        }
        $max = strlen($ipBin) * 8;
        if ($bits === null) {
            $bits = $max;
        } elseif (preg_match('/^\d{1,3}$/D', $bits) === 1 && (int) $bits <= $max) {
            $bits = (int) $bits;
        } else {
            return false;
        }
        $bytes = intdiv($bits, 8);
        if (substr($ipBin, 0, $bytes) !== substr($netBin, 0, $bytes)) {
            return false;
        }
        $rest = $bits % 8;
        if ($rest === 0) {
            return true;
        }
        $mask = (0xFF << (8 - $rest)) & 0xFF;
        return (ord($ipBin[$bytes]) & $mask) === (ord($netBin[$bytes]) & $mask);
    }

    /** @param array<string,mixed> $cfg @return list<string> */
    public static function allowedOrigins(array $cfg): array
    {
        $list = $cfg['ALLOWED_ORIGINS'] ?? [];
        $list = is_array($list) ? array_values(array_filter($list, 'is_string')) : [];
        $list[] = (string) $cfg['SITE_URL'];
        return array_values(array_unique($list));
    }
}
