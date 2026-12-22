<?php
/**
 * Tells Bing (and the other IndexNow engines) which pages changed, right after a
 * production deploy. Called by pull-release.php; lives next to it in _deploy/.
 *
 *   php indexnow.php seed   <public dir> <state file>   remember the live pages, send nothing
 *   php indexnow.php status <public dir> <state file>   show what would be sent
 *
 * A page counts as changed only when what a reader gets from it changed: title,
 * description, or the text, links and pictures inside <main>. Header, menu, footer,
 * styling, scripts and the shared review strip / closing banner are ignored, so a
 * site-wide tweak does not re-submit the whole site. All changed pages go in ONE request.
 */
declare(strict_types=1);

const INDEXNOW_ORIGIN = 'https://onestepfixit.ae';
const INDEXNOW_ENDPOINT = 'https://api.indexnow.org/indexnow';
/** More than this in one deploy is a site-wide edit: leave it to the sitemap, don't blast. */
const INDEXNOW_MAX = 100;

/** Fingerprint of the page's own content (see the file header). */
function page_fingerprint(string $html): string
{
    $doc = new DOMDocument();
    $old = libxml_use_internal_errors(true);
    $doc->loadHTML('<?xml encoding="UTF-8">' . $html);
    libxml_clear_errors();
    libxml_use_internal_errors($old);
    $x = new DOMXPath($doc);
    $main = $x->query('//main')->item(0);
    if ($main === null) {
        throw new RuntimeException('page has no <main>');
    }
    $shared = './/script | .//style | .//*[@data-gr] | .//section[contains(concat(" ", @class, " "), " cta-end ")]';
    foreach (iterator_to_array($x->query($shared, $main)) as $node) {
        $node->parentNode?->removeChild($node);
    }
    $parts = [
        $x->evaluate('string(//title)'),
        $x->evaluate('string(//meta[@name="description"]/@content)'),
        $main->textContent,
    ];
    foreach ($x->query('.//img/@src | .//img/@alt | .//a/@href', $main) as $attr) {
        // /_astro/kitchen.Ab12Cd_9xyz.webp -> kitchen: build hashes are not content.
        $parts[] = preg_replace('~^/_astro/([^./]+)\..*$~', '$1', $attr->nodeValue);
    }
    return sha1(trim((string) preg_replace('/\s+/u', ' ', implode("\n", $parts))));
}

/** @return array<string,string> sitemap URL => fingerprint */
function site_manifest(string $public): array
{
    $urls = [];
    foreach (glob("$public/sitemap-[0-9]*.xml") ?: [] as $file) {
        preg_match_all('~<loc>([^<]+)</loc>~', (string) file_get_contents($file), $m);
        array_push($urls, ...$m[1]);
    }
    $out = [];
    foreach (array_unique($urls) as $url) {
        if (!str_starts_with($url, INDEXNOW_ORIGIN . '/')) {
            throw new RuntimeException("sitemap URL on another host: $url");
        }
        $path = rtrim(rawurldecode(substr($url, strlen(INDEXNOW_ORIGIN))), '/');
        $file = $path === '' ? "$public/index.html" : "$public$path.html";
        if (!is_file($file)) $file = "$public$path/index.html";
        if (!is_file($file)) {
            throw new RuntimeException("no file for $url");
        }
        $out[$url] = page_fingerprint((string) file_get_contents($file));
    }
    if ($out === []) {
        throw new RuntimeException('sitemap is empty');
    }
    ksort($out);
    return $out;
}

/** New, edited and removed URLs. @return list<string> */
function changed_urls(array $prev, array $curr): array
{
    $urls = array_keys(array_diff_assoc($curr, $prev) + array_diff_key($prev, $curr));
    sort($urls);
    return $urls;
}

/** Sends one request; returns the HTTP status. */
function indexnow_post(string $json): int
{
    $ch = curl_init(INDEXNOW_ENDPOINT);
    curl_setopt_array($ch, [
        CURLOPT_POST => true,
        CURLOPT_POSTFIELDS => $json,
        CURLOPT_HTTPHEADER => ['Content-Type: application/json; charset=utf-8'],
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_CONNECTTIMEOUT => 10,
        CURLOPT_TIMEOUT => 20,
        CURLOPT_PROTOCOLS => CURLPROTO_HTTPS,
    ]);
    curl_exec($ch);
    return (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
}

function save_manifest(string $stateFile, array $manifest): void
{
    $tmp = "$stateFile.tmp";
    if (file_put_contents($tmp, json_encode($manifest, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES)) === false || !rename($tmp, $stateFile)) {
        throw new RuntimeException("could not save $stateFile");
    }
}

/** @return array<string,string>|null null = nothing remembered yet */
function load_manifest(string $stateFile): ?array
{
    $m = is_file($stateFile) ? json_decode((string) file_get_contents($stateFile), true) : null;
    return is_array($m) && $m !== [] ? $m : null;
}

/**
 * Compare the live site with what was last announced and announce the difference.
 * If the request fails the state is kept, so those pages go out with the next deploy.
 *
 * @param callable(string):int $post
 * @return string one line for the deploy log
 */
function indexnow_notify(string $public, string $stateFile, callable $post): string
{
    $curr = site_manifest($public);
    $prev = load_manifest($stateFile);
    if ($prev === null) {
        save_manifest($stateFile, $curr);
        return 'first run: remembered ' . count($curr) . ' pages, nothing sent';
    }
    $urls = changed_urls($prev, $curr);
    if ($urls === []) {
        return 'no page content changed, nothing sent';
    }
    if (count($urls) > INDEXNOW_MAX) {
        save_manifest($stateFile, $curr);
        return count($urls) . ' pages changed at once (limit ' . INDEXNOW_MAX . '): nothing sent, left to the sitemap';
    }
    $keys = glob("$public/*-indexnow.txt") ?: [];
    if (count($keys) !== 1) {
        throw new RuntimeException('expected exactly one IndexNow key file');
    }
    $status = $post(json_encode([
        'host' => parse_url(INDEXNOW_ORIGIN, PHP_URL_HOST),
        'key' => trim((string) file_get_contents($keys[0])),
        'keyLocation' => INDEXNOW_ORIGIN . '/' . basename($keys[0]),
        'urlList' => $urls,
    ], JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES));
    if ($status !== 200 && $status !== 202) {
        return 'HTTP ' . $status . ' for ' . count($urls) . ' pages: will retry with the next deploy';
    }
    save_manifest($stateFile, $curr);
    return "HTTP $status, sent " . count($urls) . ' changed pages: ' . implode(' ', $urls);
}

if (PHP_SAPI === 'cli' && realpath($argv[0] ?? '') === __FILE__) {
    [, $cmd, $public, $stateFile] = $argv + [1 => '', 2 => '', 3 => ''];
    if (!in_array($cmd, ['seed', 'status'], true) || !is_dir($public) || $stateFile === '') {
        fwrite(STDERR, "usage: php indexnow.php seed|status <public dir> <state file>\n");
        exit(2);
    }
    $curr = site_manifest($public);
    if ($cmd === 'seed') {
        save_manifest($stateFile, $curr);
        echo 'remembered ' . count($curr) . " pages, nothing sent\n";
    } else {
        $prev = load_manifest($stateFile);
        $urls = $prev === null ? [] : changed_urls($prev, $curr);
        echo $prev === null ? "nothing remembered yet\n" : count($urls) . ' of ' . count($curr) . " pages changed\n";
        foreach ($urls as $u) echo "  $u\n";
    }
}
