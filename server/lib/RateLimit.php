<?php
/**
 * Small file-based fixed-window rate limiter (shared hosting has no Redis).
 * One file per (bucket, IP hash) in a private directory; IPs are stored hashed.
 */
declare(strict_types=1);

final class RateLimit
{
    /** Returns true if the request is allowed, false if the limit is exceeded. */
    public static function hit(string $dir, string $bucket, string $ip, int $max, int $windowSec, ?int $now = null): bool
    {
        $now ??= time();
        $file = $dir . '/' . hash('sha256', $bucket . '|' . self::subject($ip)) . '.json';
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
            if (random_int(1, 200) === 1) {
                self::sweep($dir, $now - 86400);
            }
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
