<?php
// Security audit regressions: client IP behind proxies, IPv6 rate-limit keying,
// site-wide form ceilings, deploy bundle link refusal.
declare(strict_types=1);

// ── Http::clientIp ─────────────────────────────────────────────────────────
check('clientIp: no proxies → XFF ignored', Http::clientIp(['REMOTE_ADDR' => '203.0.113.9', 'HTTP_X_FORWARDED_FOR' => '1.2.3.4']) === '203.0.113.9');
$proxies = ['10.0.0.0/8', '2001:db8:cd::/48'];
check('clientIp: trusted proxy → last untrusted XFF hop',
    Http::clientIp(['REMOTE_ADDR' => '10.1.2.3', 'HTTP_X_FORWARDED_FOR' => '6.6.6.6, 198.51.100.7'], $proxies) === '198.51.100.7');
check('clientIp: spoofed left-most XFF entry is not used',
    Http::clientIp(['REMOTE_ADDR' => '10.1.2.3', 'HTTP_X_FORWARDED_FOR' => '1.1.1.1, 198.51.100.7, 10.9.9.9'], $proxies) === '198.51.100.7');
check('clientIp: untrusted peer → XFF ignored',
    Http::clientIp(['REMOTE_ADDR' => '198.51.100.7', 'HTTP_X_FORWARDED_FOR' => '1.1.1.1'], $proxies) === '198.51.100.7');
check('clientIp: malformed XFF → proxy address',
    Http::clientIp(['REMOTE_ADDR' => '10.1.2.3', 'HTTP_X_FORWARDED_FOR' => '198.51.100.7, evil'], $proxies) === '10.1.2.3');
check('clientIp: IPv6 proxy range',
    Http::clientIp(['REMOTE_ADDR' => '2001:db8:0:1::5', 'HTTP_X_FORWARDED_FOR' => '2001:db8:1::9'], ['2001:db8::/48']) === '2001:db8:1::9');
check('clientIp: no XFF → proxy address', Http::clientIp(['REMOTE_ADDR' => '10.1.2.3'], $proxies) === '10.1.2.3');
check('trustedProxies: junk config ignored', Http::trustedProxies(['TRUSTED_PROXIES' => 'x']) === [] && Http::trustedProxies([]) === []);

check('cidr: v4 inside', Http::ipInCidr('192.168.5.200', '192.168.4.0/23'));
check('cidr: v4 outside', !Http::ipInCidr('192.168.6.1', '192.168.4.0/23'));
check('cidr: single address', Http::ipInCidr('203.0.113.9', '203.0.113.9') && !Http::ipInCidr('203.0.113.8', '203.0.113.9'));
check('cidr: v6 inside', Http::ipInCidr('2001:db8:abcd:12::1', '2001:db8:abcd::/48'));
check('cidr: family mismatch', !Http::ipInCidr('10.0.0.1', '::/0'));
check('cidr: bad prefix', !Http::ipInCidr('10.0.0.1', '10.0.0.0/33') && !Http::ipInCidr('10.0.0.1', '10.0.0.0/x'));

// ── IPv6 /64 rate-limit keying ─────────────────────────────────────────────
check('subject: v4 unchanged', RateLimit::subject('203.0.113.9') === '203.0.113.9');
check('subject: v6 grouped by /64', RateLimit::subject('2001:db8:1:2:aaaa::1') === RateLimit::subject('2001:db8:1:2:ffff:ffff:ffff:ffff'));
check('subject: other /64 differs', RateLimit::subject('2001:db8:1:2::1') !== RateLimit::subject('2001:db8:1:3::1'));
check('subject: v4-mapped = v4', RateLimit::subject('::ffff:203.0.113.9') === '203.0.113.9');
check('subject: non-IP unchanged', RateLimit::subject('all') === 'all');

$rl = tmpdir('sec-rl');
$t = time();
$r = [];
for ($i = 0; $i < 4; $i++) {
    $r[] = RateLimit::hit($rl, 'request', '2001:db8:1:2::' . dechex($i + 1), 3, 900, $t);
}
check('rate limit: rotating within one /64 is blocked', $r === [true, true, true, false]);

// ── site-wide ceiling (Api::allowed) ───────────────────────────────────────
$rl = tmpdir('sec-global');
$res = [];
for ($i = 0; $i < 5; $i++) {
    $res[] = Api::allowed($rl, 'request', '198.51.100.' . ($i + 1), 5, 3, 900, $t);
}
check('global cap: rotating IPv4 addresses stop at the site-wide ceiling', $res === [true, true, true, false, false]);
$rl = tmpdir('sec-global2');
for ($i = 0; $i < 6; $i++) {
    Api::allowed($rl, 'request', '198.51.100.1', 2, 3, 900, $t);
}
check('global cap: one noisy IP does not use up the shared budget', Api::allowed($rl, 'request', '198.51.100.2', 2, 3, 900, $t));
check('global cap: buckets independent', Api::allowed($rl, 'checkout', '198.51.100.3', 2, 3, 900, $t));
check('global caps are set', Api::GLOBAL_REQUEST > 0 && Api::GLOBAL_CHECKOUT > 0);

// ── deploy: links in a bundle are refused ──────────────────────────────────
define('OSF_PULL_RELEASE_LIB', true);
require OSF_REPO_ROOT . '/scripts/server/pull-release.php';
$d = tmpdir('sec-bundle');
mkdir("$d/public/api", 0755, true);
file_put_contents("$d/public/index.html", 'x');
file_put_contents("$d/public/api/checkout.php", '<?php');
check('bundle: plain files ok', release_problems($d) === []);
try {
    $linked = symlink("$d/public/index.html", "$d/public/leak.txt");
} catch (Throwable) {
    $linked = false;
}
if ($linked) {
    check('bundle: symlink refused', release_problems($d) === ['public' . DIRECTORY_SEPARATOR . 'leak.txt']);
} else {
    fwrite(STDERR, "  (symlink test skipped: platform cannot create symlinks)\n");
}

// ── deploy: which release is promoted to production ────────────────────────
check('latest release: tag read from the redirect', tag_from_latest_url('https://github.com/o/r/releases/tag/release-142-525e76d') === 'release-142-525e76d');
check('latest release: none promoted', tag_from_latest_url('https://github.com/o/r/releases') === '');

// ── deploy: staging copy of .htaccess ──────────────────────────────────────
$ht = staging_htaccess((string) file_get_contents(OSF_REPO_ROOT . '/public/.htaccess'));
check('staging .htaccess: own canonical host only', !str_contains($ht, 'https://onestepfixit.ae'));
check('staging .htaccess: noindex on everything', str_contains($ht, 'Header always set X-Robots-Tag "noindex, nofollow"' . "\n</IfModule>"));
check('staging .htaccess: other hosts get 404 before any other rule', preg_match('/RewriteEngine On\n  RewriteCond %\{HTTP_HOST\} !\^staging\\\\\.onestepfixit\\\\\.ae\S* \[NC\]\n  RewriteRule \^ - \[R=404,L\]\n/', $ht) === 1);
throws('staging .htaccess: refuses a file it cannot guard', static fn() => staging_htaccess("Options -Indexes\n"), RuntimeException::class);

// ── rate-limit file names: HMAC with a server-side key ─────────────────────
$rl = tmpdir('sec-hmac');
$t = time();
RateLimit::hit($rl, 'request', '203.0.113.9', 3, 900, $t);
$keyFile = $rl . '/' . RateLimit::KEY_FILE;
check('rate limit key: created on first use', is_file($keyFile) && strlen((string) file_get_contents($keyFile)) === 32);
if (DIRECTORY_SEPARATOR === '/') {
    check('rate limit key: mode 0600', (fileperms($keyFile) & 0777) === 0600);
}
$key = (string) file_get_contents($keyFile);
check('rate limit key: reused', RateLimit::key($rl) === $key);
$names = array_map('basename', glob($rl . '/*.json') ?: []);
check('rate limit file: HMAC name, not a plain hash of the IP', $names === [hash_hmac('sha256', 'request|203.0.113.9', $key) . '.json']
    && !in_array(hash('sha256', 'request|203.0.113.9') . '.json', $names, true));
$rl2 = tmpdir('sec-hmac2');
RateLimit::hit($rl2, 'request', '203.0.113.9', 3, 900, $t);
check('rate limit key: each store has its own key', (string) file_get_contents($rl2 . '/' . RateLimit::KEY_FILE) !== $key
    && (glob($rl2 . '/*.json') ?: []) !== [] && basename((glob($rl2 . '/*.json') ?: [''])[0]) !== $names[0]);

// ── rate-limit sweep: deterministic, at most once an hour ──────────────────
$rl = tmpdir('sec-sweep');
$t = time();
$old = $rl . '/' . str_repeat('a', 64) . '.json';
file_put_contents($old, '{"start":1,"count":1}');
touch($old, $t - RateLimit::MAX_AGE - 10);
$fresh = $rl . '/' . str_repeat('b', 64) . '.json';
file_put_contents($fresh, '{"start":1,"count":1}');
touch($fresh, $t - 60);
check('sweep: first hit sweeps', RateLimit::hit($rl, 'request', '203.0.113.9', 3, 900, $t) && !is_file($old));
check('sweep: keeps counters under a day old', is_file($fresh));
check('sweep: keeps the key file', is_file($rl . '/' . RateLimit::KEY_FILE));
file_put_contents($old, '{"start":1,"count":1}');
touch($old, $t - RateLimit::MAX_AGE - 10);
check('sweep: not again within the hour', !RateLimit::maybeSweep($rl, $t + RateLimit::SWEEP_EVERY - 1) && is_file($old));
check('sweep: again after an hour', RateLimit::maybeSweep($rl, $t + RateLimit::SWEEP_EVERY) && !is_file($old));
