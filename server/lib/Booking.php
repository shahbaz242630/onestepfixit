<?php
/**
 * Booking glue: references, e-mail texts, webhook event processing and
 * once-only execution. Kept free of global state so tests can drive it.
 */
declare(strict_types=1);

final class Booking
{
    /** Shown to customers in e-mails. Keep in step with src/data/site.json. */
    public const BUSINESS_PHONE = '+971 50 369 9774';
    public const BUSINESS_NAME = 'One Step Fix It';

    /** e.g. OSF-261219-7F3A9C */
    public static function ref(?int $now = null): string
    {
        return 'OSF-' . date('ymd', $now ?? time()) . '-' . strtoupper(bin2hex(random_bytes(3)));
    }

    /**
     * Run $fn at most once per $key (e.g. "paid:" + Checkout session id). The
     * marker is written only after $fn returns true, so a failure (mail server
     * down) lets Stripe's retry try again. A lock stops two simultaneous runs.
     *
     * @return string "ran" | "done" (already ran before) | "busy" (running elsewhere) | "failed"
     */
    public static function once(string $dir, string $key, callable $fn): string
    {
        $base = $dir . '/' . hash('sha256', $key);
        if (is_file($base . '.done')) {
            return 'done';
        }
        $lock = @fopen($base . '.lock', 'c'); // lock files are left in place on purpose (unlinking races)
        if ($lock === false) {
            throw new RuntimeException('event store not writable');
        }
        try {
            if (!flock($lock, LOCK_EX | LOCK_NB)) {
                return 'busy';
            }
            if (is_file($base . '.done')) {
                return 'done';
            }
            if ($fn() !== true) {
                return 'failed';
            }
            if (file_put_contents($base . '.done', (string) time()) === false) {
                throw new RuntimeException('event store not writable');
            }
            return 'ran';
        } finally {
            flock($lock, LOCK_UN);
            fclose($lock);
        }
    }

    /**
     * Decide what a verified Stripe event means.
     *
     * @param array<string,mixed> $event decoded webhook body
     * @return array{action:string,session?:array<string,mixed>}
     *         action: paid | failed | ignore
     */
    public static function classify(array $event): array
    {
        $type = (string) ($event['type'] ?? '');
        $session = $event['data']['object'] ?? null;
        if (!is_array($session) || ($session['object'] ?? '') !== 'checkout.session') {
            return ['action' => 'ignore'];
        }
        return match ($type) {
            'checkout.session.completed' => ['action' => ($session['payment_status'] ?? '') === 'paid' ? 'paid' : 'ignore', 'session' => $session],
            'checkout.session.async_payment_succeeded' => ['action' => 'paid', 'session' => $session],
            'checkout.session.async_payment_failed' => ['action' => 'failed', 'session' => $session],
            default => ['action' => 'ignore'],
        };
    }

    /**
     * Rebuild the booking from the session's metadata and re-price it. If the
     * amount Stripe collected differs from today's price list, the e-mail says so.
     *
     * @param array<string,mixed> $session
     * @return array{ref:string,service:string,serviceName:string,quote:?array,options:list<array{0:string,1:string}>,customer:array<string,string>,amountTotal:int,currency:string,amountOk:bool,sessionId:string}
     */
    public static function fromSession(array $session, Pricing $pricing): array
    {
        $meta = is_array($session['metadata'] ?? null) ? $session['metadata'] : [];
        $m = static fn(string $k): string => Text::oneLine(is_string($meta[$k] ?? null) ? $meta[$k] : '');
        $slug = $m('service');
        $svc = $pricing->service($slug);
        $quote = null;
        $options = [];
        $sel = json_decode(is_string($meta['selections'] ?? null) ? $meta['selections'] : '', true);
        if ($svc !== null && is_array($sel)) {
            try {
                $quote = $pricing->quote($slug, $sel);
                $options = $pricing->describe($slug, $quote['selections']);
            } catch (PricingError) {
                $quote = null;
            }
        }
        $details = is_array($session['customer_details'] ?? null) ? $session['customer_details'] : [];
        $email = is_string($details['email'] ?? null) ? $details['email'] : (is_string($session['customer_email'] ?? null) ? $session['customer_email'] : '');
        $amount = is_int($session['amount_total'] ?? null) ? $session['amount_total'] : -1;
        $currency = strtolower(is_string($session['currency'] ?? null) ? $session['currency'] : '');
        return [
            'ref' => $m('booking_ref') ?: (is_string($session['client_reference_id'] ?? null) ? Text::oneLine($session['client_reference_id']) : ''),
            'service' => $slug,
            'serviceName' => is_string($svc['name'] ?? null) ? $svc['name'] : $slug,
            'quote' => $quote,
            'options' => $options,
            'customer' => [
                'name' => $m('name'),
                'phone' => $m('phone'),
                'email' => Validate::email($email) ?? '',
                'address' => $m('address'),
                'date' => $m('date'),
                'time' => $m('time'),
                'notes' => Text::multiLine(is_string($meta['notes'] ?? null) ? $meta['notes'] : ''),
            ],
            'amountTotal' => $amount,
            'currency' => $currency,
            'amountOk' => $quote !== null && $quote['mode'] === 'book' && $amount === $quote['totalFils'] && $currency === 'aed',
            'sessionId' => is_string($session['id'] ?? null) ? Text::oneLine($session['id']) : '',
        ];
    }

    /** @param array<string,mixed> $b result of fromSession() @return array{0:string,1:string} [subject, body] */
    public static function businessPaidEmail(array $b): array
    {
        $c = $b['customer'];
        $flag = $b['amountOk'] ? '' : '[CHECK AMOUNT] ';
        $subject = $flag . 'New paid booking ' . $b['ref'] . ': ' . $b['serviceName'] . ', ' . $c['date'] . ' ' . $c['time'];
        $lines = ['New booking, paid online by card / wallet through Stripe.', ''];
        if (!$b['amountOk']) {
            $lines[] = 'WARNING: the amount paid does not match the current price list for these options. Check the payment in the Stripe Dashboard before confirming.';
            $lines[] = '';
        }
        $lines[] = 'Booking ref: ' . $b['ref'];
        $lines[] = 'Stripe Checkout session: ' . $b['sessionId'];
        $lines[] = 'Amount paid: ' . strtoupper($b['currency']) . ' ' . ($b['amountTotal'] >= 0 ? Pricing::formatAed($b['amountTotal']) : '?');
        $lines[] = '';
        array_push($lines, ...self::bookingBlock($b));
        $lines[] = '';
        $lines[] = 'Customer';
        $lines[] = '  Name:    ' . $c['name'];
        $lines[] = '  Phone:   ' . $c['phone'];
        $lines[] = '  Email:   ' . $c['email'];
        $lines[] = '  Address: ' . $c['address'];
        if ($c['notes'] !== '') {
            $lines[] = '';
            $lines[] = 'Notes from the customer:';
            $lines[] = $c['notes'];
        }
        return [$subject, implode("\n", $lines) . "\n"];
    }

    /** @param array<string,mixed> $b @return array{0:string,1:string} */
    public static function customerPaidEmail(array $b): array
    {
        $c = $b['customer'];
        $subject = 'Your ' . self::BUSINESS_NAME . ' booking is confirmed (' . $b['ref'] . ')';
        $lines = [
            'Hello ' . $c['name'] . ',',
            '',
            'Thank you. We have received your payment and your booking.',
            'Our team will call you on ' . $c['phone'] . ' to confirm the visit.',
            '',
            'Booking ref: ' . $b['ref'],
        ];
        array_push($lines, ...self::bookingBlock($b));
        $lines[] = '  Address: ' . $c['address'];
        $lines[] = '';
        $lines[] = 'Need to change something? Call or WhatsApp us on ' . self::BUSINESS_PHONE . ' and quote your booking ref.';
        $lines[] = '';
        $lines[] = self::BUSINESS_NAME . ', Dubai';
        $lines[] = 'https://onestepfixit.ae';
        return [$subject, implode("\n", $lines) . "\n"];
    }

    /** @param array<string,mixed> $b @return array{0:string,1:string} */
    public static function businessFailedEmail(array $b): array
    {
        $c = $b['customer'];
        $subject = 'Payment FAILED for booking ' . $b['ref'] . ': ' . $b['serviceName'];
        $body = "A delayed payment for this booking failed, so it is NOT paid.\n\n"
            . 'Booking ref: ' . $b['ref'] . "\nStripe Checkout session: " . $b['sessionId'] . "\n"
            . 'Customer: ' . $c['name'] . ', ' . $c['phone'] . ', ' . $c['email'] . "\n"
            . 'Requested: ' . $c['date'] . ' ' . $c['time'] . "\n\nYou may want to call the customer.\n";
        return [$subject, $body];
    }

    /** @param array<string,mixed> $b @return list<string> */
    private static function bookingBlock(array $b): array
    {
        $c = $b['customer'];
        $out = ['Service: ' . $b['serviceName']];
        foreach ($b['options'] as [$label, $value]) {
            $out[] = '  ' . $label . ': ' . $value;
        }
        $out[] = 'Date: ' . $c['date'] . '   Time: ' . $c['time'];
        if (is_array($b['quote']) && $b['quote']['mode'] === 'book') {
            $out[] = '';
            $out[] = 'Price';
            foreach ($b['quote']['lines'] as $l) {
                $out[] = '  ' . $l['label'] . ': AED ' . Pricing::formatAed($l['amountFils']);
            }
            $out[] = '  VAT 5%: AED ' . Pricing::formatAed($b['quote']['vatFils']);
            $out[] = '  Total: AED ' . Pricing::formatAed($b['quote']['totalFils']);
        }
        return $out;
    }

    /**
     * Survey / quote request or contact-form message → e-mail to the business.
     *
     * @param list<array{0:string,1:string}> $options
     * @param array<string,string> $c validated customer fields
     * @return array{0:string,1:string}
     */
    public static function requestEmail(string $kind, string $serviceName, array $options, array $c, string $ref): array
    {
        $isContact = $kind === 'contact';
        $subject = ($isContact ? 'Website contact form ' : 'New free survey request ') . $ref
            . ($serviceName !== '' ? ': ' . $serviceName : '');
        $lines = [$isContact ? 'New message from the website contact form.' : 'New free survey / quote request from the website (no payment taken).', ''];
        $lines[] = 'Ref: ' . $ref;
        if ($serviceName !== '') {
            $lines[] = 'Service: ' . $serviceName;
        }
        foreach ($options as [$label, $value]) {
            $lines[] = '  ' . $label . ': ' . $value;
        }
        if (($c['date'] ?? '') !== '') {
            $lines[] = 'Preferred date: ' . $c['date'] . '   Time: ' . ($c['time'] ?? '');
        }
        $lines[] = '';
        $lines[] = 'Customer';
        $lines[] = '  Name:    ' . ($c['name'] ?? '');
        $lines[] = '  Phone:   ' . ($c['phone'] ?? '');
        $lines[] = '  Email:   ' . ($c['email'] ?? '');
        if (($c['address'] ?? '') !== '') {
            $lines[] = '  Address: ' . $c['address'];
        }
        foreach (['message' => 'Message', 'notes' => 'Notes'] as $k => $label) {
            if (($c[$k] ?? '') !== '') {
                $lines[] = '';
                $lines[] = $label . ':';
                $lines[] = $c[$k];
            }
        }
        return [$subject, implode("\n", $lines) . "\n"];
    }
}
