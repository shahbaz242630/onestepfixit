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
        $file = $dir . '/' . hash('sha256', $bucket . '|' . $ip) . '.json';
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
