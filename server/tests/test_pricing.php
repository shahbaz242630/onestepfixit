<?php
// Pricing parity: the same case table as tests/pricing.test.mjs (JS).
declare(strict_types=1);

$pricing = Pricing::fromFile(OSF_REPO_ROOT . '/src/data/pricing.json');
$table = json_decode((string) file_get_contents(OSF_REPO_ROOT . '/tests/fixtures/pricing-cases.json'), true, 64, JSON_THROW_ON_ERROR);

foreach ($table['cases'] as $c) {
    $name = 'pricing: ' . $c['name'];
    if (isset($c['expectError'])) {
        throws($name, static fn() => $pricing->quote($c['service'], $c['selections']), PricingError::class, $c['expectError']);
        continue;
    }
    try {
        $q = $pricing->quote($c['service'], $c['selections']);
    } catch (Throwable $e) {
        check($name . ' threw ' . $e->getMessage(), false);
        continue;
    }
    $e = $c['expect'];
    check($name . ' mode', $q['mode'] === $e['mode']);
    check($name . ' subtotal', $q['subtotalFils'] === $e['subtotalFils']);
    check($name . ' vat', $q['vatFils'] === $e['vatFils']);
    check($name . ' total', $q['totalFils'] === $e['totalFils']);
    check($name . ' total = subtotal + vat', $q['totalFils'] === $q['subtotalFils'] + $q['vatFils']);
    if (isset($e['lines'])) {
        $got = array_map(static fn(array $l): array => [$l['label'], $l['amountFils']], $q['lines']);
        check($name . ' lines', $got === $e['lines']);
    }
}

// services.json and pricing.json agree
$services = json_decode((string) file_get_contents(OSF_REPO_ROOT . '/src/data/services.json'), true, 64, JSON_THROW_ON_ERROR);
foreach ($services as $s) {
    $p = $pricing->service($s['slug']);
    check('pricing.json has ' . $s['slug'], $p !== null && $p['mode'] === $s['mode']);
}

check('VAT rounds half up (0.5 fils)', Pricing::vatOf(10, 500) === 1);
check('VAT rounds down (0.45 fils)', Pricing::vatOf(9, 500) === 0);
check('formatAed', Pricing::formatAed(1333500) === '13,335.00' && Pricing::formatAed(26250) === '262.50');

// describe() gives readable option lines for e-mails
$q = $pricing->quote('ac-cleaning', ['homeType' => 'villa', 'units' => '3', 'ductCleaning' => 'on']);
check('describe options', $pricing->describe('ac-cleaning', $q['selections']) === [
    ['Property type', 'Villa'], ['Number of AC units', '3'], ['Add duct & deep cleaning (AED 220.50 per unit incl. VAT)', 'Yes'],
]);

// a broken table never charges 0 or a negative amount
$data = $pricing->data();
$data['services']['emergency']['lines'][0]['amountFils'] = -5;
throws('negative amount refused', static fn() => (new Pricing($data))->quote('emergency', []), PricingError::class, 'config');
$data['services']['emergency']['lines'] = [];
throws('empty price refused', static fn() => (new Pricing($data))->quote('emergency', []), PricingError::class, 'config');
throws('unreadable file refused', static fn() => Pricing::fromFile(__DIR__ . '/does-not-exist.json'), PricingError::class, 'config');
