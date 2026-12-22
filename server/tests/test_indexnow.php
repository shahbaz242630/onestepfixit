<?php
// IndexNow: only real content changes are announced, in one request.
declare(strict_types=1);

require_once OSF_REPO_ROOT . '/scripts/server/indexnow.php';

$d = tmpdir('indexnow');
$write = static function (array $pages) use ($d): void {
    foreach (glob("$d/*.html") ?: [] as $f) unlink($f);
    $locs = '';
    foreach ($pages as $path => $html) {
        file_put_contents($d . ($path === '/' ? '/index' : $path) . '.html', $html);
        $locs .= '<url><loc>https://onestepfixit.ae' . $path . '</loc></url>';
    }
    file_put_contents("$d/sitemap-0.xml", "<urlset>$locs</urlset>");
};
$page = static fn(string $text, string $head = 'Menu', string $review = 'Great', string $hash = 'Ab1'): string =>
    "<!DOCTYPE html><html><head><title>T</title><meta name=\"description\" content=\"D\"></head><body><header>$head</header>"
    . "<main class=\"$hash\"><p>$text</p><img src=\"/_astro/kitchen.{$hash}_x9.webp\" alt=\"Kitchen\"><div class=\"gr\" data-gr><p>$review</p></div>"
    . "<section class=\"cta-end\">$head</section></main><footer>$head</footer></body></html>";

$sent = [];
$status = 202;
$post = static function (string $json) use (&$sent, &$status): int {
    $sent[] = json_decode($json, true);
    return $status;
};
$state = "$d/state.json";
$run = static fn(): string => indexnow_notify($d, $state, $post);
$u = 'https://onestepfixit.ae';

file_put_contents("$d/abc123-indexnow.txt", "abc123\n");
$write(['/' => $page('home'), '/a' => $page('مرحبا'), '/b' => $page('b')]);
$run();
check('indexnow: first run sends nothing', $sent === [] && is_file($state));
$run();
check('indexnow: unchanged site sends nothing', $sent === []);
$write(['/' => $page('home', 'New menu', 'New review', 'Zz9'), '/a' => $page('مرحبا', 'New menu', 'New review', 'Zz9'), '/b' => $page('b', 'New menu', 'New review', 'Zz9')]);
$run();
check('indexnow: menu, footer, review strip and build hashes are not changes', $sent === []);

$status = 429;
$write(['/' => $page('home'), '/a' => $page('مرحبا بكم'), '/c' => $page('new')]);
$run();
check('indexnow: edited + new + removed go in one request', count($sent) === 1 && $sent[0]['urlList'] === ["$u/a", "$u/b", "$u/c"]);
check('indexnow: key and location', $sent[0]['host'] === 'onestepfixit.ae' && $sent[0]['key'] === 'abc123' && $sent[0]['keyLocation'] === "$u/abc123-indexnow.txt");
$status = 202;
$run();
check('indexnow: refused request is retried', count($sent) === 2 && $sent[1]['urlList'] === $sent[0]['urlList']);
$run();
check('indexnow: accepted request is not repeated', count($sent) === 2);
$write(['/' => str_replace('kitchen.', 'bathroom.', $page('home')), '/a' => $page('مرحبا بكم'), '/c' => $page('new')]);
$run();
check('indexnow: a swapped picture is a change', count($sent) === 3 && $sent[2]['urlList'] === ["$u/"]);

$many = [];
for ($i = 0; $i <= INDEXNOW_MAX; $i++) $many["/p$i"] = $page("p$i");
$write($many);
$run();
$run();
check('indexnow: site-wide edit is left to the sitemap', count($sent) === 3);
file_put_contents("$d/sitemap-0.xml", '<urlset><url><loc>https://example.com/</loc></url></urlset>');
throws('indexnow: foreign URL refused', $run, RuntimeException::class);
