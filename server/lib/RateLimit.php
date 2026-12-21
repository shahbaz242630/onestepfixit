<?php
/**
 * Small file-based fixed-window rate limiter (shared hosting has no Redis).
 * One file per (bucket, address) in a private directory. File names are an
 * HMAC-SHA256 with a server-side secret (ratelimit.key, created on first use),
 * so they cannot be turned back into an IP address by trying every address.
 * Counters older than a day are swept at most once an hour.
 */
declare(strict_types=1);

final class RateLimit
{
    /** Returns true if the request is allowed, false if the limit is exceeded. */
    public static function hit(string $dir, string $bucket, string $ip, int $max, int $windowSec, ?int $now = null): bool
    {
        $now ??= time();
        $key = self::key($dir);
        if ($key === null) {
            error_log('[osf] rate limit key unavailable');
            return true; // fail open: never block real customers because of disk trouble
        }
        $file = $dir . '/' . hash_hmac('sha256', $bucket . '|' . self::subject($ip), $key) . '.json';
        $fh = @fopen($file, 'c+');
        if ($fh === false) {
            error_log('[osf] rate limit store unavailable');
            return true; // fail open: never block real customers because of disk trouble
        }
        try {
            flock($fh, LOCK_EX);
            $raw = stream_get_contents($fh);
            $state = is_string($raw) && $raw !== '' ? json_decode($raw, true) : null;
            if (!is_array($state) || !is_int($state['start'] ?? null) || !is_int($state['count'] ?? null) || $now - $state['start'] >= $windowSec) {
                $state = ['start' => $now, 'count' => 0];
            }
            $state['count']++;
            ftruncate($fh, 0);
            rewind($fh);
            fwrite($fh, (string) json_encode($state));
            fflush($fh);
            return $state['count'] <= $max;
        } finally {
            flock($fh, LOCK_UN);
            fclose($fh);
            self::maybeSweep($dir, $now);
        }
    }

    /**
     * Rate-limit key for an address. IPv6 visitors are grouped by /64: one
     * customer line normally owns a whole /64, so keying on the full address
     * would let a single client rotate through billions of "different" IPs.
     */
    public static function subject(string $ip): string
    {
        if (filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_IPV6) === false) {
            return $ip;
        }
        $bin = (string) inet_pton($ip);
        if (str_starts_with($bin, str_repeat("\0", 10) . "\xff\xff")) {
            return (string) inet_ntop(substr($bin, 12)); // IPv4-mapped → the IPv4 address
        }
        return inet_ntop(substr($bin, 0, 8) . str_repeat("\0", 8)) . '/64';
    }

    public const KEY_FILE = 'ratelimit.key';
    public const SWEEP_MARKER = 'sweep.marker';
    public const SWEEP_EVERY = 3600;
    public const MAX_AGE = 86400;

    /**
     * The 32-byte secret for this store. Created atomically on first use
     * (mode 0600; the data directory already denies all web access) and
     * reused after that. Returns null if it cannot be read or created.
     */
    public static function key(string $dir): ?string
    {
        static $cache = [];
        if (isset($cache[$dir])) {
            return $cache[$dir];
        }
        $path = $dir . '/' . self::KEY_FILE;
        for ($attempt = 0; $attempt < 3; $attempt++) {
            clearstatcache(true, $path);
            $raw = is_file($path) ? @file_get_contents($path) : false;
            if (is_string($raw) && strlen($raw) === 32) {
                return $cache[$dir] = $raw;
            }
            if ($raw === false) {
                // 'x' = create only if missing: two requests racing here cannot both write a key.
                $fh = @fopen($path, 'x');
                if ($fh !== false) {
                    @chmod($path, 0600);
                    $new = random_bytes(32);
                    $ok = fwrite($fh, $new) === 32 && fflush($fh);
                    fclose($fh);
                    if ($ok) {
                        return $cache[$dir] = $new;
                    }
                    @unlink($path);
                }
            }
            usleep(20000); // another request is writing the key right now
        }
        if (is_string($raw ?? null) && strlen($raw) !== 32) {
            @unlink($path); // damaged key: the next request creates a new one (counters just restart)
        }
        return null;
    }

    /** Sweep old counters, at most once per SWEEP_EVERY seconds (marker file mtime). */
    public static function maybeSweep(string $dir, int $now): bool
    {
        $marker = $dir . '/' . self::SWEEP_MARKER;
        clearstatcache(true, $marker);
        $last = is_file($marker) ? @filemtime($marker) : false;
        if ($last !== false && $now - $last < self::SWEEP_EVERY) {
            return false;
        }
        if (!@touch($marker, $now)) {
            return false;
        }
        self::sweep($dir, $now - self::MAX_AGE);
        return true;
    }

    /** Delete counters untouched since $before. */
    public static function sweep(string $dir, int $before): void
    {
        foreach (glob($dir . '/*.json') ?: [] as $f) {
            if (@filemtime($f) < $before) {
                @unlink($f);
            }
        }
    }
}
