<?php
// Stripe webhook signature verification + event processing (no network).
declare(strict_types=1);

$secret = 'test-signing-secret-not-real';
$body = '{"id":"evt_1","type":"checkout.session.completed"}';
$now = 1_800_000_000;
$hdr = Stripe::signHeader($body, $secret, $now);

check('sig: valid', Stripe::verifySignature($body, $hdr, $secret, 300, $now));
check('sig: valid within tolerance (299 s old)', Stripe::verifySignature($body, $hdr, $secret, 300, $now + 299));
check('sig: wrong secret', !Stripe::verifySignature($body, $hdr, 'another-secret', 300, $now));
check('sig: expired timestamp (301 s old)', !Stripe::verifySignature($body, $hdr, $secret, 300, $now + 301));
check('sig: timestamp from the future', !Stripe::verifySignature($body, $hdr, $secret, 300, $now - 301));
check('sig: tampered body', !Stripe::verifySignature(str_replace('evt_1', 'evt_2', $body), $hdr, $secret, 300, $now));
check('sig: body with extra whitespace', !Stripe::verifySignature($body . "\n", $hdr, $secret, 300, $now));
check('sig: tampered timestamp', !Stripe::verifySignature($body, str_replace('t=' . $now, 't=' . ($now + 1), $hdr), $secret, 300, $now));
check('sig: empty header', !Stripe::verifySignature($body, '', $secret, 300, $now));
check('sig: empty secret', !Stripe::verifySignature($body, $hdr, '', 300, $now));
check('sig: no v1', !Stripe::verifySignature($body, 't=' . $now, $secret, 300, $now));
check('sig: v0 only is not accepted', !Stripe::verifySignature($body, str_replace('v1=', 'v0=', $hdr), $secret, 300, $now));
check('sig: garbage', !Stripe::verifySignature($body, 'nonsense', $secret, 300, $now));
$good = substr($hdr, strpos($hdr, 'v1=') + 3);
check('sig: one of several v1 matches (secret rolling)', Stripe::verifySignature($body, 't=' . $now . ',v1=' . str_repeat('0', 64) . ',v1=' . $good, $secret, 300, $now));
check('sig: uppercase hex rejected', !Stripe::verifySignature($body, 't=' . $now . ',v1=' . strtoupper($good), $secret, 300, $now));

// ── event processing ────────────────────────────────────────────────────────
$pricing = Pricing::fromFile(OSF_REPO_ROOT . '/src/data/pricing.json');
$dir = tmpdir('webhook');
$cfg = ['MAIL_TRANSPORT' => 'log', 'MAIL_TO' => 'owner@example.com', 'MAIL_FROM' => 'bookings@example.com', 'SITE_URL' => 'https://onestepfixit.ae', 'DATA_DIR' => $dir];
$mailer = new Mailer($cfg);

$quote = $pricing->quote('ac-cleaning', ['units' => '3', 'ductCleaning' => 'on']);
$customer = ['name' => 'Test Customer', 'phone' => '+971501234567', 'email' => 'customer@example.com', 'address' => 'Villa 1, Street 2, Al Barsha', 'date' => '2030-01-10', 'time' => '10:00', 'notes' => 'Gate code 1234'];
$params = Stripe::checkoutSessionParams($quote, 'AC Cleaning', 'VAT 5%', $customer, 'https://onestepfixit.ae', 'OSF-TEST-1', $now);
$session = [
    'id' => 'cs_test_123', 'object' => 'checkout.session', 'payment_status' => 'paid',
    'amount_total' => $quote['totalFils'], 'currency' => 'aed',
    'customer_details' => ['email' => 'customer@example.com'],
    'client_reference_id' => 'OSF-TEST-1', 'metadata' => $params['metadata'],
];
$event = ['id' => 'evt_1', 'type' => 'checkout.session.completed', 'data' => ['object' => $session]];
$outbox = static fn(): array => glob($dir . '/outbox/*.eml') ?: [];

check('event: paid session → 200', Api::processEvent($event, $cfg, $pricing, $mailer) === 200);
check('event: two e-mails (business + customer)', count($outbox()) === 2);
$all = implode("\n", array_map(static fn(string $f): string => (string) file_get_contents($f), $outbox()));
$decoded = '';
foreach ($outbox() as $f) {
    [, $b] = explode("\r\n\r\n", (string) file_get_contents($f), 2);
    $decoded .= base64_decode(str_replace("\r\n", '', $b)) . "\n";
}
check('event: business mail has booking ref + total', str_contains($decoded, 'OSF-TEST-1') && str_contains($decoded, 'Total: AED 1,449.00'));
check('event: amount verified (no CHECK AMOUNT flag)', !str_contains($all, 'CHECK AMOUNT') && !str_contains($decoded, 'WARNING'));
check('event: customer confirmation sent to customer', str_contains($all, 'To: <customer@example.com>'));

check('event: duplicate delivery → 200', Api::processEvent($event, $cfg, $pricing, $mailer) === 200);
check('event: duplicate delivery sends nothing', count($outbox()) === 2);
$event2 = $event;
$event2['id'] = 'evt_other';
check('event: different event, same session → no second e-mail', Api::processEvent($event2, $cfg, $pricing, $mailer) === 200 && count($outbox()) === 2);

$unpaid = $event;
$unpaid['data']['object']['payment_status'] = 'unpaid';
$unpaid['data']['object']['id'] = 'cs_test_async';
check('event: completed but unpaid (async) → ignored', Api::processEvent($unpaid, $cfg, $pricing, $mailer) === 200 && count($outbox()) === 2);
$succeeded = $unpaid;
$succeeded['type'] = 'checkout.session.async_payment_succeeded';
check('event: async succeeded → e-mails', Api::processEvent($succeeded, $cfg, $pricing, $mailer) === 200 && count($outbox()) === 4);
$failedEv = $unpaid;
$failedEv['type'] = 'checkout.session.async_payment_failed';
check('event: async failed → business notified', Api::processEvent($failedEv, $cfg, $pricing, $mailer) === 200 && count($outbox()) === 5);

$tampered = $event;
$tampered['data']['object']['id'] = 'cs_test_tampered';
$tampered['data']['object']['amount_total'] = 100;
Api::processEvent($tampered, $cfg, $pricing, $mailer);
$latest = '';
foreach ($outbox() as $f) {
    $latest .= (string) file_get_contents($f);
}
check('event: amount mismatch is flagged', str_contains($latest, 'CHECK AMOUNT'));

$other = ['id' => 'evt_x', 'type' => 'payment_intent.succeeded', 'data' => ['object' => ['object' => 'payment_intent']]];
$n = count($outbox());
check('event: unrelated type → 200, nothing sent', Api::processEvent($other, $cfg, $pricing, $mailer) === 200 && count($outbox()) === $n);

$foreign = $event;
$foreign['data']['object']['id'] = 'cs_test_payment_link';
unset($foreign['data']['object']['metadata']['booking_ref']);
$n = count($outbox());
check('event: session not created by this site (e.g. Payment Link) → 200, nothing sent', Api::processEvent($foreign, $cfg, $pricing, $mailer) === 200 && count($outbox()) === $n);
$foreign['data']['object']['metadata'] = 'x';
check('event: malformed metadata → 200, nothing sent', Api::processEvent($foreign, $cfg, $pricing, $mailer) === 200 && count($outbox()) === $n);

$failCfg = $cfg;
$failCfg['MAIL_TRANSPORT'] = 'smtp';
$failCfg['SMTP_HOST'] = '127.0.0.1';
$failCfg['SMTP_PORT'] = 1; // nothing listens: mail fails fast
$retry = $event;
$retry['data']['object']['id'] = 'cs_test_retry';
set_error_handler(static fn(): bool => true); // the failed connect warns; that is expected here
$status = Api::processEvent($retry, $failCfg, $pricing, new Mailer($failCfg));
restore_error_handler();
check('event: mail down → 500 so Stripe retries', $status === 500);
check('event: retry after mail recovers → sends', Api::processEvent($retry, $cfg, $pricing, $mailer) === 200 && count($outbox()) === $n + 2);

// once(): states
$k = tmpdir('once');
check('once: runs', Booking::once($k, 'a', static fn() => true) === 'ran');
check('once: done', Booking::once($k, 'a', static fn() => true) === 'done');
check('once: failure not recorded', Booking::once($k, 'b', static fn() => false) === 'failed' && Booking::once($k, 'b', static fn() => true) === 'ran');
