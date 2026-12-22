<?php
// Customer field validation, same-origin check, text helpers.
declare(strict_types=1);

$now = new DateTimeImmutable('2030-01-10 09:30', new DateTimeZone('Asia/Dubai'));
$rules = ['address' => true, 'schedule' => true, 'hours' => ['from' => '08:00', 'to' => '18:00'], 'maxDaysAhead' => 60];
$ok = ['name' => "Aisha O'Brien-Khan", 'phone' => '050 123 4567', 'email' => 'aisha@example.com', 'address' => 'Apt 1203, Marina Tower, Dubai Marina', 'date' => '2030-01-11', 'time' => '10:00', 'notes' => "Line 1\r\nLine 2"];

[$c, $e] = Validate::customer($ok, $rules, $now);
check('valid booking passes', $e === []);
check('phone normalised to E.164', ($c['phone'] ?? '') === '+971501234567');
check('notes line endings normalised', ($c['notes'] ?? '') === "Line 1\nLine 2");

$bad = static function (array $override, string $field) use ($ok, $rules, $now): bool {
    [, $e] = Validate::customer(array_merge($ok, $override), $rules, $now);
    return isset($e[$field]);
};
check('name required', $bad(['name' => ''], 'name'));
check('name too short', $bad(['name' => 'A'], 'name'));
check('name too long', $bad(['name' => str_repeat('a', 81)], 'name'));
check('name with markup', $bad(['name' => '<script>x</script>'], 'name'));
check('name with digits', $bad(['name' => 'Bob 123'], 'name'));
check('name as array', $bad(['name' => ['x']], 'name'));
check('name Arabic ok', !$bad(['name' => 'محمد علي'], 'name'));
check('name invalid UTF-8', $bad(['name' => "Bob\xC3\x28"], 'name'));
check('name CRLF collapsed, ok', !$bad(['name' => "Bob\r\nSmith"], 'name'));

foreach (['+971501234567', '00971501234567', '971501234567', '0501234567', '+971 50 123 4567', '(050) 123-4567', '04 123 4567', '+97143334444'] as $p) {
    check("phone ok: $p", Validate::phone($p) !== null);
}
foreach (['', '12345', '+441234567890', '050123456', '05012345678', '+971 1 234 5678', '0801234567', 'phone', "050\n1234567x"] as $p) {
    check("phone rejected: $p", Validate::phone($p) === null);
}
check('landline normalised', Validate::phone('04 123 4567') === '+97141234567');

check('email ok', Validate::email('a.b+c@example.co.ae') === 'a.b+c@example.co.ae');
foreach (['', 'nope', 'a@b', "a@example.com\r\nBcc: x@y.z", 'a b@example.com', '<a@example.com>', 'a@example.com,b@example.com', str_repeat('a', 250) . '@example.com'] as $m) {
    check('email rejected: ' . json_encode($m), Validate::email($m) === null);
}

check('address required', $bad(['address' => ''], 'address'));
check('address too long', $bad(['address' => str_repeat('a', 301)], 'address'));
check('date in the past', $bad(['date' => '2030-01-09'], 'date'));
check('date too far ahead', $bad(['date' => '2030-03-12'], 'date'));
check('date 60 days ahead ok', !$bad(['date' => '2030-03-11'], 'date'));
check('date impossible', $bad(['date' => '2030-02-30'], 'date'));
check('date wrong format', $bad(['date' => '11-01-2030'], 'date'));
check('today later ok', !$bad(['date' => '2030-01-10', 'time' => '10:00'], 'time'));
check('today earlier = past', $bad(['date' => '2030-01-10', 'time' => '09:00'], 'time'));
check('time before opening', $bad(['time' => '07:59'], 'time'));
check('time after closing', $bad(['time' => '18:01'], 'time'));
check('time closing ok', !$bad(['time' => '18:00'], 'time'));
check('time wrong format', $bad(['time' => '10am'], 'time'));
check('time 24:00 rejected', $bad(['time' => '24:00'], 'time'));
check('notes too long', $bad(['notes' => str_repeat('n', 501)], 'notes'));
[, $e] = Validate::customer(array_merge($ok, ['notes' => '']), $rules + ['notesRequired' => true], $now);
check('notes required (emergency)', isset($e['notes']));
[, $e] = Validate::customer(array_merge($ok, ['time' => '05:30']), ['schedule' => true, 'address' => true, 'hours' => ['from' => '05:00', 'to' => '23:00']], $now->modify('-1 day'));
check('emergency hours allow 05:30', !isset($e['time']));

[$c, $e] = Validate::customer(['name' => 'Sam Lee', 'phone' => '0551234567', 'email' => 'sam@example.com', 'message' => 'Hello there', 'service' => 'ac-cleaning'], ['message' => true, 'service' => true], $now);
check('contact form ok', $e === [] && $c['message'] === 'Hello there' && $c['service'] === 'ac-cleaning');
[, $e] = Validate::customer(['name' => 'Sam Lee', 'phone' => '0551234567', 'email' => 'sam@example.com', 'message' => ''], ['message' => true], $now);
check('contact message required', isset($e['message']));
check('errors never echo input', !in_array('<script>x</script>', Validate::customer(array_merge($ok, ['name' => '<script>x</script>']), $rules, $now)[1], true));

// Text helpers
check('Text::cut keeps whole characters', Text::cut('دبي مارينا', 3) === 'دبي');
check('Text::length counts characters', Text::length('دبي') === 3);
check('Text::oneLine strips control chars', Text::oneLine("a\r\nb\tc\x07") === 'a b c');
check('Text::multiLine drops other control chars', Text::multiLine("a\x00b\n\n\n\nc") === "ab\n\nc");

// Same-origin (CSRF) check
$allowed = ['https://onestepfixit.ae', 'https://www.onestepfixit.ae'];
check('origin: ours', Http::sameOrigin(['HTTP_ORIGIN' => 'https://onestepfixit.ae'], $allowed));
check('origin: www', Http::sameOrigin(['HTTP_ORIGIN' => 'https://www.onestepfixit.ae'], $allowed));
check('origin: other site', !Http::sameOrigin(['HTTP_ORIGIN' => 'https://evil.example'], $allowed));
check('origin: lookalike suffix', !Http::sameOrigin(['HTTP_ORIGIN' => 'https://onestepfixit.ae.evil.example'], $allowed));
check('origin: http downgrade', !Http::sameOrigin(['HTTP_ORIGIN' => 'http://onestepfixit.ae'], $allowed));
check('origin: "null" falls back to referer (none) → refused', !Http::sameOrigin(['HTTP_ORIGIN' => 'null'], $allowed));
check('referer: ours', Http::sameOrigin(['HTTP_REFERER' => 'https://onestepfixit.ae/ac-cleaning/checkout/1'], $allowed));
check('referer: other', !Http::sameOrigin(['HTTP_REFERER' => 'https://evil.example/onestepfixit.ae'], $allowed));
check('referer: userinfo trick', !Http::sameOrigin(['HTTP_REFERER' => 'https://onestepfixit.ae@evil.example/'], $allowed));
check('no origin, no referer → refused', !Http::sameOrigin([], $allowed));
check('origin wins over referer', !Http::sameOrigin(['HTTP_ORIGIN' => 'https://evil.example', 'HTTP_REFERER' => 'https://onestepfixit.ae/'], $allowed));

check('backPath: our page', Http::backPath(['HTTP_REFERER' => 'https://onestepfixit.ae/ac-cleaning/checkout/1?x=1'], $allowed, '/') === '/ac-cleaning/checkout/1');
check('backPath: foreign → fallback', Http::backPath(['HTTP_REFERER' => 'https://evil.example/x'], $allowed, '/contact-us') === '/contact-us');
check('backPath: no referer → fallback', Http::backPath([], $allowed, '/contact-us') === '/contact-us');

check('clientIp: REMOTE_ADDR only', Http::clientIp(['REMOTE_ADDR' => '203.0.113.9', 'HTTP_X_FORWARDED_FOR' => '1.2.3.4']) === '203.0.113.9');
check('clientIp: junk', Http::clientIp(['REMOTE_ADDR' => 'x']) === '0.0.0.0');
check('wantsJson: fetch', Http::wantsJson(['CONTENT_TYPE' => 'application/json']));
check('wantsJson: form', !Http::wantsJson(['CONTENT_TYPE' => 'application/x-www-form-urlencoded', 'HTTP_ACCEPT' => 'text/html,application/xhtml+xml']));
check('input: oversized body refused', Http::input(['CONTENT_LENGTH' => '999999', 'CONTENT_TYPE' => 'application/x-www-form-urlencoded'], ['a' => 'b']) === null);
check('input: unknown content type refused', Http::input(['CONTENT_TYPE' => 'text/plain'], []) === null);
check('input: form', Http::input(['CONTENT_TYPE' => 'application/x-www-form-urlencoded'], ['a' => 'b']) === ['a' => 'b']);

// Rate limit
$rl = tmpdir('rl');
// Use the real clock: RateLimit::hit() sweeps (at most hourly) files whose mtime is older
// than $now - 1 day, so a fake future $now made this test fail at random.
$t = time();
$results = [];
for ($i = 0; $i < 4; $i++) {
    $results[] = RateLimit::hit($rl, 'checkout', '203.0.113.9', 3, 900, $t + $i);
}
check('rate limit: 3 allowed then blocked', $results === [true, true, true, false]);
check('rate limit: other IP unaffected', RateLimit::hit($rl, 'checkout', '203.0.113.10', 3, 900, $t));
check('rate limit: other bucket unaffected', RateLimit::hit($rl, 'request', '203.0.113.9', 3, 900, $t));
check('rate limit: window resets', RateLimit::hit($rl, 'checkout', '203.0.113.9', 3, 900, $t + 900));
check('rate limit: IP stored hashed', !str_contains(implode('', array_map('basename', glob($rl . '/*') ?: [])), '203.0.113'));

// Config refuses placeholders
throws('config: placeholder refused', static fn() => Config::check(['STRIPE_SECRET_KEY' => 'sk_test_x', 'STRIPE_WEBHOOK_SECRET' => 'x', 'MAIL_TO' => 'change-me', 'MAIL_FROM' => 'x', 'SITE_URL' => 'x', 'DATA_DIR' => 'x', 'MAIL_TRANSPORT' => 'mail']), RuntimeException::class);
throws('config: SMTP password required', static fn() => Config::check(['STRIPE_SECRET_KEY' => 'sk_test_x', 'STRIPE_WEBHOOK_SECRET' => 'x', 'MAIL_TO' => 'x', 'MAIL_FROM' => 'x', 'SITE_URL' => 'x', 'DATA_DIR' => 'x', 'SMTP_HOST' => 'h', 'SMTP_PORT' => 465, 'SMTP_USER' => 'u', 'SMTP_PASSWORD' => 'change-me']), RuntimeException::class);
throws('config: publishable key in secret slot refused', static fn() => Config::check(['STRIPE_SECRET_KEY' => 'pk_live_x', 'STRIPE_WEBHOOK_SECRET' => 'x', 'MAIL_TO' => 'x', 'MAIL_FROM' => 'x', 'SITE_URL' => 'x', 'DATA_DIR' => 'x', 'MAIL_TRANSPORT' => 'mail']), RuntimeException::class);
$example = require dirname(__DIR__) . '/config.example.php';
throws('config.example.php is refused as-is', static fn() => Config::check($example), RuntimeException::class);
check('payments: ready with both Stripe secrets', Config::paymentsReady(['STRIPE_SECRET_KEY' => 'sk_test_x', 'STRIPE_WEBHOOK_SECRET' => 'whsec_x']));
check('payments: ready while rotating two webhook secrets', Config::paymentsReady(['STRIPE_SECRET_KEY' => 'sk_test_x', 'STRIPE_WEBHOOK_SECRET' => ['whsec_x', 'whsec_y']]));
check('payments: off without the API key', !Config::paymentsReady(['STRIPE_SECRET_KEY' => 'change-me', 'STRIPE_WEBHOOK_SECRET' => 'whsec_x']));
check('payments: off without the webhook secret', !Config::paymentsReady(['STRIPE_SECRET_KEY' => 'sk_test_x', 'STRIPE_WEBHOOK_SECRET' => 'change-me']));
check('payments: off when keys are absent', !Config::paymentsReady([]));
