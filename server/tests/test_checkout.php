<?php
// Stripe Checkout Session parameters are built only from the server-side quote.
declare(strict_types=1);

$pricing = Pricing::fromFile(OSF_REPO_ROOT . '/src/data/pricing.json');
$q = $pricing->quote('home-painting', ['roomType' => 'bedroom', 'rooms' => '2', 'wallType' => 'different', 'ceiling' => '1']);
$cust = ['name' => 'Test', 'phone' => '+971501234567', 'email' => 'c@example.com', 'address' => 'Somewhere 1', 'date' => '2030-01-11', 'time' => '10:00', 'notes' => str_repeat('é', 600)];
$p = Stripe::checkoutSessionParams($q, 'Home Painting', 'VAT 5%', $cust, 'https://onestepfixit.ae/', 'OSF-1', 1_800_000_000);

check('mode payment', $p['mode'] === 'payment');
check('3 line items (2 + VAT)', count($p['line_items']) === 3);
$sum = array_sum(array_map(static fn(array $i): int => $i['price_data']['unit_amount'] * $i['quantity'], $p['line_items']));
check('line items add up to server total', $sum === $q['totalFils'] && $sum === 162750);
check('all lines in AED', array_unique(array_map(static fn(array $i): string => $i['price_data']['currency'], $p['line_items'])) === ['aed']);
check('VAT line last', end($p['line_items'])['price_data']['product_data']['name'] === 'VAT 5%' && end($p['line_items'])['price_data']['unit_amount'] === 7750);
check('success url', $p['success_url'] === 'https://onestepfixit.ae/checkout/success?session_id={CHECKOUT_SESSION_ID}');
check('cancel url back to booking page', $p['cancel_url'] === 'https://onestepfixit.ae/home-painting/checkout/1?cancelled=1');
check('customer email', $p['customer_email'] === 'c@example.com');
check('metadata ≤ 50 keys', count($p['metadata']) <= 50);
$okLen = true;
foreach ($p['metadata'] as $k => $v) {
    $okLen = $okLen && strlen((string) $k) <= 40 && is_string($v) && Text::length($v) <= 500;
}
check('metadata keys ≤ 40, values ≤ 500 chars', $okLen);
check('notes truncated to 500 chars', Text::length($p['metadata']['notes']) === 500);
check('metadata total in fils', $p['metadata']['total_fils'] === '162750');
check('expires in 1 hour', $p['expires_at'] === 1_800_000_000 + 3600);
check('no amount ever comes from elsewhere', !array_key_exists('amount', $p));
$enc = http_build_query($p);
check('form-encodes nested params', str_contains($enc, 'line_items%5B0%5D%5Bprice_data%5D%5Bunit_amount%5D=140000'));

// Mail building: header injection is impossible
$m = Mailer::build('bookings@example.com', "OSF\r\nBcc: x@evil.example", "to@example.com\r\nBcc: y@evil.example", "Hi\r\nBcc: z@evil.example", "body\n.\nmore", "r@example.com\nBcc: q@evil.example", 'Thu, 10 Jan 2030 10:00:00 +0400', '<id@example.com>');
[$head] = explode("\r\n\r\n", $m, 2);
check('mail: no injected header lines', preg_match('/^Bcc:/mi', $head) === 0);
check('mail: subject UTF-8 encoded when needed', str_contains(Mailer::build('a@example.com', 'n', 'b@example.com', 'Booking — دبي', 'x', null, 'd', '<i@x>'), 'Subject: =?UTF-8?B?'));
check('mail: CRLF line endings', !preg_match("/(?<!\r)\n/", $m));
check('mail: body is base64', str_contains($head, 'Content-Transfer-Encoding: base64'));
