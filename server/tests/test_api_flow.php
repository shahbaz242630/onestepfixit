<?php
// End-to-end form flow through Api::request() (in-process, no network, mail to
// DATA_DIR/outbox): which posts count towards the rate limits.
// Security round 2: junk posts / typo corrections must never use up the
// site-wide ceiling, or a handful of IPs could lock every real customer out.
declare(strict_types=1);

$origServer = $_SERVER;
$flowDir = tmpdir('api-flow');
$cfgProp = new ReflectionProperty(Config::class, 'cfg');
$cfgProp->setValue(null, [
    'STRIPE_SECRET_KEY' => 'sk_test_dummy',
    'STRIPE_WEBHOOK_SECRET' => 'whsec_dummy',
    'MAIL_TO' => 'owner@example.com',
    'MAIL_FROM' => 'bookings@example.com',
    'MAIL_TRANSPORT' => 'log',
    'SITE_URL' => 'https://onestepfixit.ae',
    'DATA_DIR' => $flowDir,
]);

/** POST a contact form as fetch() would (JSON answer); returns [status, body]. */
$post = static function (string $ip, array $fields): array {
    $_SERVER = [
        'REQUEST_METHOD' => 'POST',
        'REMOTE_ADDR' => $ip,
        'HTTP_ORIGIN' => 'https://onestepfixit.ae',
        'CONTENT_TYPE' => 'application/x-www-form-urlencoded',
        'HTTP_ACCEPT' => 'application/json',
    ];
    $_POST = $fields;
    http_response_code(200);
    ob_start();
    Api::request('contact');
    $out = (string) ob_get_clean();
    return [http_response_code(), json_decode($out, true)];
};
$valid = ['name' => 'Aisha Khan', 'phone' => '050 123 4567', 'email' => 'aisha@example.com', 'message' => 'AC is leaking, please call.'];
$junk = ['name' => 'x', 'phone' => '1', 'email' => 'nope', 'message' => ''];
$sent = static fn(): int => count(glob($flowDir . '/outbox/*.eml') ?: []);
$reset = static function () use ($flowDir): void {
    foreach (glob($flowDir . '/ratelimit/*.json') ?: [] as $f) {
        unlink($f);
    }
};

// 1. A bot posting junk from many IPs cannot use up the site-wide budget.
$codes = [];
for ($i = 1; $i <= Api::GLOBAL_REQUEST + 10; $i++) {
    $codes[] = $post('198.51.100.' . $i, $junk)[0];
}
check('flow: junk posts are rejected as validation errors', array_unique($codes) === [422]);
[$st, $body] = $post('203.0.113.50', $valid);
check('flow: real customer still gets through after a junk flood', $st === 200 && ($body['ok'] ?? false) === true);
check('flow: exactly one e-mail sent', $sent() === 1);

// 2. Typos do not count: three failed tries, then a valid post, all from one IP.
$reset();
for ($i = 0; $i < Api::RATE_REQUEST + 1; $i++) {
    $post('203.0.113.60', $junk);
}
check('flow: customer fixing typos is not rate-limited', $post('203.0.113.60', $valid)[0] === 200);

// 3. Per-IP limit on real (validated) requests.
$reset();
$codes = [];
for ($i = 0; $i < Api::RATE_REQUEST + 1; $i++) {
    $codes[] = $post('203.0.113.70', $valid)[0];
}
check('flow: per-IP limit on sent requests', array_slice($codes, 0, Api::RATE_REQUEST) === array_fill(0, Api::RATE_REQUEST, 200) && end($codes) === 429);
check('flow: 429 carries the phone/WhatsApp hint', str_contains((string) ($post('203.0.113.70', $valid)[1]['message'] ?? ''), 'WhatsApp'));

// 4. Site-wide ceiling still stops an IP-rotating flood of real-looking posts.
$reset();
$codes = [];
for ($i = 1; $i <= Api::GLOBAL_REQUEST + 1; $i++) {
    $codes[] = $post('192.0.2.' . $i, $valid)[0];
}
check('flow: site-wide ceiling on sent requests', count(array_filter($codes, static fn($c) => $c === 200)) === Api::GLOBAL_REQUEST && end($codes) === 429);

// 5. Junk from one IP is capped per IP (never site-wide).
$reset();
for ($i = 0; $i < Api::RATE_ATTEMPTS; $i++) {
    $post('203.0.113.80', $junk);
}
check('flow: attempt cap per IP', $post('203.0.113.80', $valid)[0] === 429);
check('flow: attempt cap does not affect other visitors', $post('203.0.113.81', $valid)[0] === 200);

// 6. Honeypot: pretend success, send nothing, count nothing site-wide.
$reset();
$mailsBefore = $sent();
[$st, $body] = $post('203.0.113.90', $valid + ['website' => 'http://spam.example']);
check('flow: honeypot answers ok but sends nothing', $st === 200 && ($body['ok'] ?? false) === true && $sent() === $mailsBefore);

// 7. Foreign origin refused before anything is counted.
$_SERVER = ['REQUEST_METHOD' => 'POST', 'REMOTE_ADDR' => '203.0.113.91', 'HTTP_ORIGIN' => 'https://evil.example', 'CONTENT_TYPE' => 'application/x-www-form-urlencoded', 'HTTP_ACCEPT' => 'application/json'];
$_POST = $valid;
ob_start();
Api::request('contact');
ob_end_clean();
check('flow: foreign origin → 403', http_response_code() === 403);

// 8. Stripe keys not entered yet: forms work, payment and webhook are politely off.
$reset();
$cfg = $cfgProp->getValue();
$cfgProp->setValue(null, ['STRIPE_SECRET_KEY' => 'change-me', 'STRIPE_WEBHOOK_SECRET' => 'change-me'] + $cfg);
Config::check($cfgProp->getValue());
check('flow: contact form works without Stripe keys', $post('203.0.113.92', $valid)[0] === 200);
$_SERVER['REMOTE_ADDR'] = '203.0.113.93';
$_POST = ['service' => 'emergency'];
ob_start();
Api::checkout();
$body = json_decode((string) ob_get_clean(), true);
check('flow: checkout without Stripe keys → payment_unavailable', http_response_code() === 503 && ($body['error'] ?? '') === 'payment_unavailable');
ob_start();
Api::webhook();
ob_end_clean();
check('flow: webhook without Stripe keys → 503 (Stripe retries)', http_response_code() === 503);

$cfgProp->setValue(null, null);
$_SERVER = $origServer;
$_POST = [];
http_response_code(200);
