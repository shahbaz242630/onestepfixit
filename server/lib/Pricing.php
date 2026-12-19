<?php
/**
 * Booking price calculation — server side. THIS decides what is charged.
 *
 * Port of src/lib/pricing.ts; both read the same pricing.json and are tested
 * against tests/fixtures/pricing-cases.json. See pricing.ts for the schema.
 * Money is integer fils (1 AED = 100 fils). PHP 8.2 compatible.
 */
declare(strict_types=1);

final class PricingError extends RuntimeException
{
    public function __construct(
        public readonly string $errorCode,
        string $message,
        public readonly ?string $field = null
    ) {
        parent::__construct($message);
    }
}

final class Pricing
{
    private const MAX_SAFE_FILS = 1000000000;

    /** @param array<string,mixed> $data decoded pricing.json */
    public function __construct(private readonly array $data)
    {
        if (!isset($data['services']) || !is_array($data['services']) || !is_int($data['vatBasisPoints'] ?? null)) {
            throw new PricingError('config', 'pricing.json is malformed');
        }
    }

    public static function fromFile(string $path): self
    {
        $json = is_file($path) && is_readable($path) ? file_get_contents($path) : false;
        if ($json === false) {
            throw new PricingError('config', 'pricing.json not readable');
        }
        try {
            $data = json_decode($json, true, 64, JSON_THROW_ON_ERROR);
        } catch (JsonException) {
            throw new PricingError('config', 'pricing.json is not valid JSON');
        }
        if (!is_array($data)) {
            throw new PricingError('config', 'pricing.json is malformed');
        }
        return new self($data);
    }

    /** @return array<string,mixed>|null */
    public function service(string $slug): ?array
    {
        $s = $this->data['services'][$slug] ?? null;
        return is_array($s) ? $s : null;
    }

    /** @return array<string,mixed> */
    public function data(): array
    {
        return $this->data;
    }

    /**
     * @param array<string,mixed> $selections
     * @return array{service:string,mode:string,selections:array<string,string|int|bool>,lines:list<array{label:string,amountFils:int}>,subtotalFils:int,vatFils:int,totalFils:int}
     */
    public function quote(string $slug, array $selections): array
    {
        $service = $this->service($slug);
        if ($service === null) {
            throw new PricingError('unknown_service', 'Unknown service');
        }
        $values = self::normaliseSelections($service, $selections);

        $mode = $service['mode'] === 'quote' ? 'quote' : 'book';
        if ($mode === 'book') {
            foreach ($service['fields'] as $field) {
                if ($field['type'] !== 'choice' || !array_key_exists($field['name'], $values)) {
                    continue;
                }
                foreach ($field['options'] ?? [] as $opt) {
                    if ($opt['value'] === $values[$field['name']] && !empty($opt['quote'])) {
                        $mode = 'quote';
                    }
                }
            }
        }
        if ($mode === 'quote') {
            return ['service' => $slug, 'mode' => 'quote', 'selections' => $values, 'lines' => [],
                'subtotalFils' => 0, 'vatFils' => 0, 'totalFils' => 0];
        }

        $lines = [];
        foreach ($service['lines'] as $line) {
            if (!self::matches($line['when'] ?? null, $values)) {
                continue;
            }
            $result = self::lineAmount($line, $values);
            if ($result !== null && $result['amount'] > 0) {
                $lines[] = ['label' => self::render($service, $result['label'], $values), 'amountFils' => $result['amount']];
            }
        }
        $subtotal = 0;
        foreach ($lines as $l) {
            $subtotal += $l['amountFils'];
        }
        if ($subtotal <= 0 || $subtotal > self::MAX_SAFE_FILS) {
            throw new PricingError('config', 'Booking has no price');
        }
        $vat = self::vatOf($subtotal, $this->data['vatBasisPoints']);
        return ['service' => $slug, 'mode' => 'book', 'selections' => $values, 'lines' => $lines,
            'subtotalFils' => $subtotal, 'vatFils' => $vat, 'totalFils' => $subtotal + $vat];
    }

    public static function vatOf(int $subtotalFils, int $basisPoints): int
    {
        return intdiv($subtotalFils * $basisPoints + 5000, 10000);
    }

    /**
     * @param array<string,mixed> $service
     * @param array<string,mixed> $input
     * @return array<string,string|int|bool>
     */
    public static function normaliseSelections(array $service, array $input): array
    {
        $known = [];
        foreach ($service['fields'] as $f) {
            $known[$f['name']] = true;
        }
        foreach (array_keys($input) as $key) {
            if (!isset($known[(string) $key])) {
                throw new PricingError('unknown_option', 'Unknown option ' . $key, (string) $key);
            }
        }
        $out = [];
        foreach ($service['fields'] as $field) {
            if (!self::matches($field['when'] ?? null, $out)) {
                continue;
            }
            $name = $field['name'];
            $raw = $input[$name] ?? null;
            if ($raw === null || $raw === '') {
                if ($field['type'] === 'bool') {
                    $raw = false;
                } elseif (array_key_exists('default', $field)) {
                    $raw = $field['default'];
                } else {
                    throw new PricingError('invalid_option', 'Missing ' . $name, $name);
                }
            }
            $out[$name] = match ($field['type']) {
                'choice' => self::normaliseChoice($field, $raw),
                'int' => self::normaliseInt($field, $raw),
                'bool' => self::normaliseBool($field, $raw),
                default => throw new PricingError('config', 'Unknown field type for ' . $name),
            };
        }
        return $out;
    }

    /** @param array<string,mixed> $field */
    private static function normaliseChoice(array $field, mixed $raw): string
    {
        if (is_string($raw)) {
            foreach ($field['options'] ?? [] as $opt) {
                if ($opt['value'] === $raw) {
                    return $raw;
                }
            }
        }
        throw new PricingError('invalid_option', 'Invalid value for ' . $field['name'], $field['name']);
    }

    /** @param array<string,mixed> $field */
    private static function normaliseInt(array $field, mixed $raw): int
    {
        if (is_int($raw)) {
            $n = $raw;
        } elseif (is_float($raw) && floor($raw) === $raw && abs($raw) < 1e9) {
            $n = (int) $raw; // JSON 3.0 decodes as float; the JS side treats it as integer 3
        } elseif (is_string($raw) && preg_match('/^[0-9]{1,6}$/D', $raw) === 1) {
            $n = (int) $raw;
        } else {
            throw new PricingError('invalid_option', 'Invalid number for ' . $field['name'], $field['name']);
        }
        if ($n < ($field['min'] ?? 0) || $n > ($field['max'] ?? 0)) {
            throw new PricingError('invalid_option', $field['name'] . ' out of range', $field['name']);
        }
        return $n;
    }

    /** @param array<string,mixed> $field */
    private static function normaliseBool(array $field, mixed $raw): bool
    {
        if ($raw === true || $raw === 1 || $raw === '1' || $raw === 'on' || $raw === 'true') {
            return true;
        }
        if ($raw === false || $raw === 0 || $raw === '0' || $raw === 'off' || $raw === 'false') {
            return false;
        }
        throw new PricingError('invalid_option', 'Invalid value for ' . $field['name'], $field['name']);
    }

    /**
     * @param array<string,mixed>|null $cond
     * @param array<string,string|int|bool> $values
     */
    private static function matches(?array $cond, array $values): bool
    {
        if ($cond === null) {
            return true;
        }
        foreach ($cond as $key => $want) {
            if (!array_key_exists($key, $values)) {
                return false;
            }
            $have = $values[$key];
            if (is_array($want) ? !in_array($have, $want, true) : $have !== $want) {
                return false;
            }
        }
        return true;
    }

    /**
     * @param array<string,mixed> $service
     * @param array<string,string|int|bool> $values
     */
    private static function display(array $service, string $name, array $values): string
    {
        if (!array_key_exists($name, $values)) {
            return '';
        }
        $value = $values[$name];
        foreach ($service['fields'] as $f) {
            if ($f['name'] !== $name) {
                continue;
            }
            if ($f['type'] === 'choice') {
                foreach ($f['options'] ?? [] as $opt) {
                    if ($opt['value'] === $value) {
                        return (string) $opt['label'];
                    }
                }
            }
            if ($f['type'] === 'bool') {
                return $value ? 'Yes' : 'No';
            }
        }
        return (string) $value;
    }

    /**
     * @param array<string,mixed> $service
     * @param array<string,string|int|bool> $values
     */
    private static function render(array $service, string $label, array $values): string
    {
        return (string) preg_replace_callback(
            '/\{([A-Za-z0-9_]+)\}/',
            static fn(array $m): string => self::display($service, $m[1], $values),
            $label
        );
    }

    /** @param array<string,string|int|bool> $values */
    private static function intValue(array $values, ?string $name): int
    {
        $v = $name === null ? null : ($values[$name] ?? null);
        if (!is_int($v)) {
            throw new PricingError('config', 'Field ' . $name . ' is not a number');
        }
        return $v;
    }

    private static function checkFils(mixed $n): int
    {
        if (!is_int($n) || $n < 0 || $n > self::MAX_SAFE_FILS) {
            throw new PricingError('config', 'Bad amount in pricing data');
        }
        return $n;
    }

    /**
     * @param array<string,mixed> $line
     * @param array<string,string|int|bool> $values
     * @return array{amount:int,label:string}|null
     */
    private static function lineAmount(array $line, array $values): ?array
    {
        $label = (string) ($line['label'] ?? '');
        switch ($line['type'] ?? '') {
            case 'fixed':
                return ['amount' => self::checkFils($line['amountFils'] ?? null), 'label' => $label];
            case 'choice':
                $v = $values[$line['field'] ?? ''] ?? null;
                $price = is_string($v) ? ($line['pricesFils'][$v] ?? null) : null;
                if ($price === null) {
                    throw new PricingError('config', 'No price for ' . ($line['field'] ?? '?'));
                }
                return ['amount' => self::checkFils($price), 'label' => $label];
            case 'perUnit':
                $amount = self::checkFils($line['unitFils'] ?? null) * self::intValue($values, $line['field'] ?? null);
                return ['amount' => self::checkFils($amount), 'label' => $label];
            case 'flag':
                if (!isset($line['field']) || ($values[$line['field']] ?? null) !== true) {
                    return null;
                }
                $mult = isset($line['multiplyBy']) ? self::intValue($values, $line['multiplyBy']) : 1;
                return ['amount' => self::checkFils(self::checkFils($line['amountFils'] ?? null) * $mult), 'label' => $label];
            case 'match':
                foreach ($line['cases'] ?? [] as $case) {
                    if (!self::matches($case['if'] ?? null, $values)) {
                        continue;
                    }
                    $caseLabel = (string) ($case['label'] ?? $label);
                    if (isset($case['linear'])) {
                        $lin = $case['linear'];
                        $amount = self::checkFils($lin['baseFils'] ?? null)
                            + self::checkFils($lin['perUnitFils'] ?? null) * (self::intValue($values, $lin['field'] ?? null) - (int) ($lin['from'] ?? 0));
                        return ['amount' => self::checkFils($amount), 'label' => $caseLabel];
                    }
                    return ['amount' => self::checkFils($case['amountFils'] ?? null), 'label' => $caseLabel];
                }
                throw new PricingError('config', 'No price case matched');
            default:
                throw new PricingError('config', 'Unknown line type');
        }
    }

    /**
     * Human-readable list of the chosen options, e.g. [["Property type","Villa"]].
     *
     * @param array<string,string|int|bool> $values normalised selections
     * @return list<array{0:string,1:string}>
     */
    public function describe(string $slug, array $values): array
    {
        $service = $this->service($slug);
        if ($service === null) {
            return [];
        }
        $out = [];
        foreach ($service['fields'] as $f) {
            if (array_key_exists($f['name'], $values)) {
                $out[] = [(string) $f['label'], self::display($service, $f['name'], $values)];
            }
        }
        return $out;
    }

    /** "1,234.50" for 123450 fils. */
    public static function formatAed(int $fils): string
    {
        return number_format($fils / 100, 2, '.', ',');
    }
}
