<?php
/**
 * Minimal Stripe client: Checkout Session creation over the REST API (cURL)
 * and webhook signature verification. No SDK, no vendor folder.
 *
 * Signature scheme (docs.stripe.com/webhooks#verify-manually):
 *   Stripe-Signature: t=<unix>,v1=<hex hmac>[,v1=...][,v0=...]
 *   expected = HMAC-SHA256(secret, "<t>.<raw body>"), compared in constant time,
 *   and |now - t| must be within the tolerance (300 s) to stop replays.
 */
declare(strict_types=1);

final class StripeError extends RuntimeException
{
}

final class Stripe
{
    public const API = 'https://api.stripe.com';
    public const TOLERANCE = 300;
    public const METADATA_VALUE_MAX = 500;

    public static function verifySignature(string $payload, string $header, string $secret, int $tolerance = self::TOLERANCE, ?int $now = null): bool
    {
        if ($secret === '' || $header === '' || strlen($header) > 2048) {
            return false;
        }
        $now ??= time();
        $timestamp = null;
        $signatures = [];
        foreach (explode(',', $header) as $part) {
            $kv = explode('=', trim($part), 2);
            if (count($kv) !== 2) {
                continue;
            }
            if ($kv[0] === 't' && preg_match('/^\d{1,12}$/D', $kv[1]) === 1) {
                $timestamp = (int) $kv[1];
            } elseif ($kv[0] === 'v1' && preg_match('/^[0-9a-f]{64}$/D', $kv[1]) === 1) {
                $signatures[] = $kv[1];
            }
        }
        if ($timestamp === null || $signatures === [] || abs($now - $timestamp) > $tolerance) {
            return false;
        }
        $expected = hash_hmac('sha256', $timestamp . '.' . $payload, $secret);
        foreach ($signatures as $sig) {
            if (hash_equals($expected, $sig)) {
                return true;
            }
        }
        return false;
    }

    /** Build a Stripe-Signature header (used by tests and local webhook simulation). */
    public static function signHeader(string $payload, string $secret, int $timestamp): string
    {
        return 't=' . $timestamp . ',v1=' . hash_hmac('sha256', $timestamp . '.' . $payload, $secret);
    }

    /**
     * Parameters for POST /v1/checkout/sessions. Pure: everything comes from the
     * server-side quote, never from browser-sent amounts.
     *
     * @param array{service:string,selections:array<string,mixed>,lines:list<array{label:string,amountFils:int}>,subtotalFils:int,vatFils:int,totalFils:int} $quote
     * @param array<string,string> $customer validated customer fields
     * @return array<string,mixed>
     */
    public static function checkoutSessionParams(
        array $quote,
        string $serviceName,
        string $vatLabel,
        array $customer,
        string $siteUrl,
        string $ref,
        int $now
    ): array {
        $site = rtrim($siteUrl, '/');
        $items = [];
        foreach ($quote['lines'] as $line) {
            $items[] = self::lineItem(Text::cut($serviceName . ': ' . $line['label'], 250), $line['amountFils']);
        }
        if ($quote['vatFils'] > 0) {
            $items[] = self::lineItem($vatLabel, $quote['vatFils']);
        }
        $meta = [
            'booking_ref' => $ref,
            'service' => $quote['service'],
            'selections' => (string) json_encode($quote['selections'], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES),
            'name' => $customer['name'] ?? '',
            'phone' => $customer['phone'] ?? '',
            'address' => $customer['address'] ?? '',
            'date' => $customer['date'] ?? '',
            'time' => $customer['time'] ?? '',
            'notes' => $customer['notes'] ?? '',
            'subtotal_fils' => (string) $quote['subtotalFils'],
            'vat_fils' => (string) $quote['vatFils'],
            'total_fils' => (string) $quote['totalFils'],
        ];
        foreach ($meta as $k => $v) {
            $meta[$k] = Text::cut($v, self::METADATA_VALUE_MAX);
        }
        return [
            'mode' => 'payment',
            'submit_type' => 'book',
            'line_items' => $items,
            'customer_email' => $customer['email'],
            'client_reference_id' => $ref,
            'metadata' => $meta,
            'payment_intent_data' => [
                'description' => Text::cut('One Step Fix It ' . $ref . ': ' . $serviceName, 250),
                'metadata' => ['booking_ref' => $ref, 'service' => $quote['service']],
            ],
            'success_url' => $site . '/checkout/success?session_id={CHECKOUT_SESSION_ID}',
            'cancel_url' => $site . '/' . rawurlencode($quote['service']) . '/checkout/1?cancelled=1',
            'expires_at' => $now + 3600, // a price shown today is not payable tomorrow
        ];
    }

    /** @return array<string,mixed> */
    private static function lineItem(string $name, int $amountFils): array
    {
        return [
            'price_data' => [
                'currency' => 'aed',
                'unit_amount' => $amountFils,
                'product_data' => ['name' => $name],
            ],
            'quantity' => 1,
        ];
    }

    /**
     * Call the Stripe API. Throws StripeError with a log-safe message on failure.
     *
     * @param array<string,mixed> $params
     * @return array<string,mixed>
     */
    public static function request(string $secretKey, string $method, string $path, array $params = [], ?string $idempotencyKey = null): array
    {
        if (!function_exists('curl_init')) {
            throw new StripeError('cURL extension missing');
        }
        $ch = curl_init();
        $headers = ['Authorization: Bearer ' . $secretKey, 'Content-Type: application/x-www-form-urlencoded'];
        if ($idempotencyKey !== null) {
            $headers[] = 'Idempotency-Key: ' . $idempotencyKey;
        }
        $url = self::API . $path;
        $body = http_build_query($params, '', '&', PHP_QUERY_RFC1738);
        if ($method === 'GET') {
            $url .= $body === '' ? '' : '?' . $body;
        } else {
            curl_setopt($ch, CURLOPT_POSTFIELDS, $body);
        }
        curl_setopt_array($ch, [
            CURLOPT_URL => $url,
            CURLOPT_CUSTOMREQUEST => $method,
            CURLOPT_HTTPHEADER => $headers,
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_CONNECTTIMEOUT => 10,
            CURLOPT_TIMEOUT => 30,
            CURLOPT_SSL_VERIFYPEER => true,
            CURLOPT_SSL_VERIFYHOST => 2,
            CURLOPT_PROTOCOLS => CURLPROTO_HTTPS,
            CURLOPT_USERAGENT => 'onestepfixit-api/1 (php)',
        ]);
        $resp = curl_exec($ch);
        $status = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
        $err = curl_error($ch);
        if (PHP_VERSION_ID < 80500) {
            curl_close($ch); // no-op since PHP 8.0, deprecated in 8.5
        }
        if (!is_string($resp)) {
            throw new StripeError('Stripe request failed: ' . $err);
        }
        $data = json_decode($resp, true);
        if (!is_array($data)) {
            throw new StripeError('Stripe returned non-JSON (HTTP ' . $status . ')');
        }
        if ($status < 200 || $status >= 300) {
            $e = is_array($data['error'] ?? null) ? $data['error'] : [];
            throw new StripeError('Stripe HTTP ' . $status . ' ' . (string) ($e['type'] ?? '') . ' ' . (string) ($e['code'] ?? '') . ' ' . (string) ($e['param'] ?? ''));
        }
        return $data;
    }
}
