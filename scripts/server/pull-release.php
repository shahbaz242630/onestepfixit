<?php
/**
 * Pull-based deploy, run by Hostinger cron on the server (GitHub cannot SSH in).
 *
 *   php pull-release.php staging      newest CI release (pre-releases included)
 *   php pull-release.php production   the release marked "Latest" (promoted by the owner)
 *   add --force to re-install the current tag, --dry-run to only report
 *
 * Safety: only releases created by github-actions[bot] with a "release-" tag; SHA-256
 * checked against the published checksum; atomic symlink switch; health check with
 * automatic rollback; a tag that failed is never retried automatically; lock file.
 * Secrets never come from GitHub: server/config.php -> <base>/shared/config.php.
 */
declare(strict_types=1);

const REPO = 'shahbaz242630/onestepfixit';
const KEEP = 5;

/**
 * Anything in an unpacked bundle that must never go live: symlinks (a link in
 * public/ to ../../shared/config.php would publish the secrets) and entries
 * that are neither plain files nor directories. Returns relative paths.
 *
 * @return list<string>
 */
function release_problems(string $dir): array
{
    $bad = [];
    $it = new RecursiveIteratorIterator(
        new RecursiveDirectoryIterator($dir, FilesystemIterator::SKIP_DOTS),
        RecursiveIteratorIterator::SELF_FIRST
    );
    foreach ($it as $f) {
        /** @var SplFileInfo $f */
        if ($f->isLink() || (!$f->isFile() && !$f->isDir())) {
            $bad[] = substr($f->getPathname(), strlen($dir) + 1);
        }
    }
    return $bad;
}

/**
 * The production .htaccess adapted for staging: own canonical host, noindex, and
 * only reachable as staging.onestepfixit.ae. The subdomain's folder sits inside the
 * production web root (Hostinger rule), so onestepfixit.ae/staging/ must be a 404.
 */
function staging_htaccess(string $h): string
{
    $h = str_replace('https://onestepfixit.ae', 'https://staging.onestepfixit.ae', $h);
    $guard = "  RewriteEngine On\n"
        . "  RewriteCond %{HTTP_HOST} !^staging\\.onestepfixit\\.ae(:[0-9]+)?$ [NC]\n"
        . "  RewriteRule ^ - [R=404,L]\n";
    $h = preg_replace_callback('/^[ \t]*RewriteEngine On[ \t]*\r?\n/m', static fn(): string => $guard, $h, 1, $n);
    if ($n !== 1 || !is_string($h)) {
        throw new RuntimeException('staging .htaccess: "RewriteEngine On" not found');
    }
    return $h . "\n<IfModule mod_headers.c>\n  Header always set X-Robots-Tag \"noindex, nofollow\"\n</IfModule>\n";
}

/** Tag from the URL github.com/<repo>/releases/latest redirects to ('' = no promoted release). */
function tag_from_latest_url(string $loc): string
{
    return preg_match('~/releases/tag/([^/?#]+)$~D', $loc, $m) === 1 ? rawurldecode($m[1]) : '';
}

// Tests include this file for the helpers above only.
if (defined('OSF_PULL_RELEASE_LIB')) {
    return;
}

$args = array_slice($argv, 1);
$target = $args[0] ?? '';
$force = in_array('--force', $args, true);
$dryRun = in_array('--dry-run', $args, true);
$targets = [
    // The staging subdomain serves public_html/staging, which links to _staging/current:
    // every production release below carries that link, so it survives each switch.
    'staging'    => ['base' => '_staging', 'link' => '_staging/current',    'domain' => 'staging.onestepfixit.ae'],
    'production' => ['base' => '_prod',    'link' => 'public_html',         'domain' => 'onestepfixit.ae'],
];
if (!isset($targets[$target])) {
    fwrite(STDERR, "usage: php pull-release.php staging|production [--force] [--dry-run]\n");
    exit(2);
}
$t = $targets[$target];
$root = (getenv('HOME') ?: '/home/' . get_current_user()) . '/domains/onestepfixit.ae';
$base = "$root/{$t['base']}";
$link = "$root/{$t['link']}";
$shared = "$base/shared";
@mkdir("$base/releases", 0755, true);
@mkdir("$shared/data", 0700, true);

function logline(string $msg): void
{
    global $shared;
    $line = gmdate('Y-m-d\TH:i:s\Z') . " $msg\n";
    file_put_contents("$shared/deploy.log", $line, FILE_APPEND);
    echo $line;
}

function http(string $url, ?string $saveTo = null): string
{
    $ch = curl_init($url);
    $opts = [
        CURLOPT_FOLLOWLOCATION => true,
        CURLOPT_MAXREDIRS => 5,
        CURLOPT_CONNECTTIMEOUT => 10,
        CURLOPT_TIMEOUT => 300,
        CURLOPT_USERAGENT => 'onestepfixit-deploy',
        CURLOPT_HTTPHEADER => ['Accept: application/vnd.github+json'],
        CURLOPT_PROTOCOLS => CURLPROTO_HTTPS,
        CURLOPT_REDIR_PROTOCOLS => CURLPROTO_HTTPS,
    ];
    $fh = null;
    if ($saveTo !== null) {
        $fh = fopen($saveTo, 'wb');
        $opts[CURLOPT_FILE] = $fh;
        $opts[CURLOPT_HTTPHEADER] = ['Accept: application/octet-stream'];
    } else {
        $opts[CURLOPT_RETURNTRANSFER] = true;
    }
    curl_setopt_array($ch, $opts);
    $body = curl_exec($ch);
    $code = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
    $err = curl_error($ch);
    curl_close($ch);
    if ($fh) fclose($fh);
    if ($body === false || $code !== 200) {
        throw new RuntimeException("GET $url failed ($code $err)");
    }
    return $saveTo === null ? (string) $body : '';
}

function healthy(string $domain): bool
{
    for ($i = 0; $i < 3; $i++) {
        $ch = curl_init("https://$domain/");
        curl_setopt_array($ch, [CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 20, CURLOPT_USERAGENT => 'onestepfixit-deploy-health']);
        $body = curl_exec($ch);
        $code = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
        curl_close($ch);
        if ($code === 200 && is_string($body) && str_contains($body, 'One Step Fix It')) return true;
        sleep(3);
    }
    return false;
}

function switchLink(string $link, string $targetDir): void
{
    $tmp = $link . '.new';
    @unlink($tmp);
    if (!symlink($targetDir, $tmp) || !rename($tmp, $link)) {
        throw new RuntimeException("could not switch $link");
    }
}

function rrmdir(string $dir): void
{
    if (!is_dir($dir) || is_link($dir)) { @unlink($dir); return; }
    $it = new RecursiveIteratorIterator(new RecursiveDirectoryIterator($dir, FilesystemIterator::SKIP_DOTS), RecursiveIteratorIterator::CHILD_FIRST);
    foreach ($it as $f) { $f->isDir() && !$f->isLink() ? rmdir($f->getPathname()) : unlink($f->getPathname()); }
    rmdir($dir);
}

$lock = fopen("$shared/pull.lock", 'c');
if (!$lock || !flock($lock, LOCK_EX | LOCK_NB)) { exit(0); }

try {
    // 1. Find the release to run. The cheap, non-rate-limited web endpoints are
    //    checked every run; the GitHub API (60/h per IP, shared on Hostinger) is
    //    only called when a new tag appears.
    $web = 'https://github.com/' . REPO . '/releases';
    if ($target === 'production') {
        $ch = curl_init("$web/latest");
        curl_setopt_array($ch, [CURLOPT_NOBODY => true, CURLOPT_FOLLOWLOCATION => false, CURLOPT_TIMEOUT => 20, CURLOPT_USERAGENT => 'onestepfixit-deploy', CURLOPT_RETURNTRANSFER => true]);
        curl_exec($ch);
        $loc = (string) curl_getinfo($ch, CURLINFO_REDIRECT_URL);
        curl_close($ch);
        $tag = tag_from_latest_url($loc);
    } else {
        $atom = http("$web.atom");
        $tag = preg_match('#/releases/tag/(release-[0-9]+-[0-9a-f]+)"#', $atom, $m) ? $m[1] : '';
    }
    if ($tag === '') { exit(0); }
    $current = is_file("$shared/current-tag") ? trim((string) file_get_contents("$shared/current-tag")) : '';
    $failed = is_file("$shared/failed-tags") ? file("$shared/failed-tags", FILE_IGNORE_NEW_LINES) : [];
    if (!$force && ($tag === $current || in_array($tag, $failed, true))) { exit(0); }

    // New tag: verify it through the API before trusting it.
    $rel = json_decode(http('https://api.github.com/repos/' . REPO . '/releases/tags/' . rawurlencode($tag)), true, 64, JSON_THROW_ON_ERROR);
    if (!preg_match('/^release-[0-9]+-[0-9a-f]{7,40}$/D', $tag) || ($rel['tag_name'] ?? '') !== $tag
        || ($rel['author']['login'] ?? '') !== 'github-actions[bot]' || !empty($rel['draft'])
        || ($target === 'production' && !empty($rel['prerelease']))) {
        throw new RuntimeException("refusing release '$tag' (not a published CI release)");
    }
    if ($dryRun) { logline("[$target] would deploy $tag (current: " . ($current ?: 'none') . ')'); exit(0); }

    // 2. Download + verify.
    $assets = [];
    foreach ($rel['assets'] ?? [] as $a) { $assets[$a['name']] = $a['browser_download_url']; }
    if (!isset($assets['site.tar.gz'], $assets['site.tar.gz.sha256'])) throw new RuntimeException("$tag has no bundle");
    $dl = "$shared/download";
    @mkdir($dl, 0700);
    $tgz = "$dl/site.tar.gz";
    http($assets['site.tar.gz'], $tgz);
    $want = strtolower(trim(explode(' ', trim(http($assets['site.tar.gz.sha256'])))[0]));
    $have = hash_file('sha256', $tgz);
    if (!preg_match('/^[0-9a-f]{64}$/D', $want) || !hash_equals($want, $have)) throw new RuntimeException("$tag checksum mismatch");

    // 3. Unpack into a fresh release dir.
    $rel_dir = "$base/releases/$tag";
    if (is_dir($rel_dir)) rrmdir($rel_dir);
    // A half-unpacked .tmp from an earlier failed run must not leak stale files into this release.
    if (file_exists("$rel_dir.tmp") || is_link("$rel_dir.tmp")) rrmdir("$rel_dir.tmp");
    if (!mkdir("$rel_dir.tmp", 0755, true)) throw new RuntimeException("$tag could not create release dir");
    exec('tar --no-same-owner --no-same-permissions -xzf ' . escapeshellarg($tgz) . ' -C ' . escapeshellarg("$rel_dir.tmp") . ' 2>&1', $out, $rc);
    if ($rc !== 0) { rrmdir("$rel_dir.tmp"); throw new RuntimeException("$tag unpack failed: " . implode(' ', $out)); }
    $unsafe = release_problems("$rel_dir.tmp");
    if ($unsafe !== []) { rrmdir("$rel_dir.tmp"); throw new RuntimeException("$tag refused: links/special files in bundle: " . implode(', ', array_slice($unsafe, 0, 5))); }
    if (!rename("$rel_dir.tmp", $rel_dir)) throw new RuntimeException("$tag could not move release into place");
    @unlink($tgz);
    if (!is_file("$rel_dir/public/index.html") || !is_file("$rel_dir/server/lib/bootstrap.php")) throw new RuntimeException("$tag bundle incomplete");

    if ($target === 'staging') {
        $ht = "$rel_dir/public/.htaccess";
        file_put_contents($ht, staging_htaccess((string) file_get_contents($ht)));
        // Allow crawling so search engines SEE the noindex header (a robots.txt block would hide it
        // and blocked URLs can still be listed). Google: do not combine Disallow with noindex.
        file_put_contents("$rel_dir/public/robots.txt", "User-agent: *\nAllow: /\n");
    }
    if ($target === 'production' && !symlink("$root/_staging/current", "$rel_dir/public/staging")) {
        throw new RuntimeException("$tag could not link staging");
    }
    if (is_file("$shared/config.php")) symlink("$shared/config.php", "$rel_dir/server/config.php");
    exec('find ' . escapeshellarg($rel_dir) . ' -type d -exec chmod 755 {} + && find ' . escapeshellarg($rel_dir) . ' -type f -exec chmod 644 {} +');

    // 4. Switch, health-check, roll back on failure.
    if (file_exists($link) && !is_link($link)) throw new RuntimeException("$link is a real directory (old site): move it aside at launch");
    $prev = is_link($link) ? (string) readlink($link) : '';
    switchLink($link, "$rel_dir/public");
    if (!healthy($t['domain'])) {
        if ($prev !== '') switchLink($link, $prev);
        file_put_contents("$shared/failed-tags", "$tag\n", FILE_APPEND);
        throw new RuntimeException("$tag failed health check; rolled back to " . ($prev ?: 'nothing'));
    }
    file_put_contents("$shared/current-tag", "$tag\n");
    logline("[$target] deployed $tag (previous: " . ($prev ? basename(dirname($prev)) : 'none') . ')');

    // Tell Bing which pages changed. The site is already live: a problem here is only logged.
    if ($target === 'production') {
        try {
            require_once __DIR__ . '/indexnow.php';
            logline('[production] IndexNow: ' . indexnow_notify("$rel_dir/public", "$shared/indexnow-state.json", 'indexnow_post'));
        } catch (Throwable $e) {
            logline('[production] IndexNow skipped: ' . $e->getMessage());
        }
    }

    // 5. Keep the newest KEEP releases (never the live one).
    $dirs = glob("$base/releases/release-*", GLOB_ONLYDIR) ?: [];
    usort($dirs, static fn($a, $b) => filemtime($b) <=> filemtime($a));
    foreach (array_slice($dirs, KEEP) as $d) { if ($d !== $rel_dir) rrmdir($d); }
} catch (Throwable $e) {
    logline("[$target] ERROR " . $e->getMessage());
    exit(1);
} finally {
    flock($lock, LOCK_UN);
}
