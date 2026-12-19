<?php
/**
 * Strict validation of customer-supplied fields. Pure functions: the clock is
 * passed in so tests are deterministic. Returns [clean values, errors] where
 * errors maps field name → short machine code (never echoes the input back).
 */
declare(strict_types=1);

final class Validate
{
    public const NAME_MAX = 80;
    public const EMAIL_MAX = 254;
    public const ADDRESS_MAX = 300;
    public const NOTES_MAX = 500;      // fits one Stripe metadata value
    public const MESSAGE_MAX = 2000;

    /**
     * @param array<string,mixed> $in raw request fields
     * @param array{address?:bool,schedule?:bool,notesRequired?:bool,message?:bool,service?:bool,hours?:array{from:string,to:string},maxDaysAhead?:int} $rules
     * @return array{0:array<string,string>,1:array<string,string>}
     */
    public static function customer(array $in, array $rules, DateTimeImmutable $now): array
    {
        $clean = [];
        $errors = [];

        $name = self::str($in, 'name');
        if ($name === null) {
            $errors['name'] = 'invalid';
        } else {
            $name = Text::oneLine($name);
            $len = Text::length($name);
            if ($len < 2 || $len > self::NAME_MAX || preg_match("/^[\\p{L}\\p{M}][\\p{L}\\p{M} .'\\-]*$/u", $name) !== 1) {
                $errors['name'] = $len === 0 ? 'required' : 'invalid';
            } else {
                $clean['name'] = $name;
            }
        }

        $phone = self::phone(self::str($in, 'phone') ?? '');
        if ($phone === null) {
            $errors['phone'] = 'invalid';
        } else {
            $clean['phone'] = $phone;
        }

        $email = self::email(self::str($in, 'email') ?? '');
        if ($email === null) {
            $errors['email'] = 'invalid';
        } else {
            $clean['email'] = $email;
        }

        if (!empty($rules['address'])) {
            $addr = Text::oneLine(self::str($in, 'address') ?? '');
            $len = Text::length($addr);
            if ($len < 5 || $len > self::ADDRESS_MAX) {
                $errors['address'] = $len === 0 ? 'required' : 'invalid';
            } else {
                $clean['address'] = $addr;
            }
        }

        if (!empty($rules['schedule'])) {
            $hours = $rules['hours'] ?? ['from' => '08:00', 'to' => '17:30'];
            $maxDays = $rules['maxDaysAhead'] ?? 60;
            $date = self::str($in, 'date') ?? '';
            $time = self::str($in, 'time') ?? '';
            $dateOk = self::date($date, $now, $maxDays);
            $timeOk = self::time($time, $hours);
            if (!$dateOk) {
                $errors['date'] = 'invalid';
            }
            if (!$timeOk) {
                $errors['time'] = 'invalid';
            }
            if ($dateOk && $timeOk && $date === $now->format('Y-m-d') && $time <= $now->format('H:i')) {
                $errors['time'] = 'past';
            }
            if (!isset($errors['date']) && !isset($errors['time'])) {
                $clean['date'] = $date;
                $clean['time'] = $time;
            }
        }

        $notes = Text::multiLine(self::str($in, 'notes') ?? '');
        $len = Text::length($notes);
        if ($len < 0 || $len > self::NOTES_MAX) {
            $errors['notes'] = 'too_long';
        } elseif (!empty($rules['notesRequired']) && $len < 5) {
            $errors['notes'] = 'required';
        } else {
            $clean['notes'] = $notes;
        }

        if (!empty($rules['message'])) {
            $msg = Text::multiLine(self::str($in, 'message') ?? '');
            $len = Text::length($msg);
            if ($len < 2 || $len > self::MESSAGE_MAX) {
                $errors['message'] = $len === 0 ? 'required' : 'invalid';
            } else {
                $clean['message'] = $msg;
            }
        }

        if (!empty($rules['service'])) {
            $svc = Text::oneLine(self::str($in, 'service') ?? '');
            if (Text::length($svc) > 80) {
                $errors['service'] = 'invalid';
            } else {
                $clean['service'] = $svc;
            }
        }

        foreach ($errors as $k => $_) {
            unset($clean[$k]);
        }
        return [$clean, $errors];
    }

    /** A string field, or null if it is missing/not a string/not UTF-8/absurdly long. */
    public static function str(array $in, string $key): ?string
    {
        $v = $in[$key] ?? '';
        if (!is_string($v) || strlen($v) > 8000 || !Text::isUtf8($v)) {
            return null;
        }
        return $v;
    }

    /**
     * UAE phone number → E.164 (+9715XXXXXXXX mobile, +971[2-9]XXXXXXX landline).
     * Accepts spaces, dashes, dots, brackets, and 00971 / 971 / 0 prefixes.
     */
    public static function phone(string $raw): ?string
    {
        $s = preg_replace('/[\s\-().]/', '', $raw) ?? '';
        if (preg_match('/^(?:\+971|00971|971|0)(5\d{8}|[2-4679]\d{7})$/D', $s, $m) !== 1) {
            return null;
        }
        return '+971' . $m[1];
    }

    public static function email(string $raw): ?string
    {
        $e = trim($raw);
        if ($e === '' || strlen($e) > self::EMAIL_MAX || preg_match('/[\x00-\x20\x7f<>,;"]/', $e) === 1) {
            return null;
        }
        return filter_var($e, FILTER_VALIDATE_EMAIL) === false ? null : $e;
    }

    public static function date(string $d, DateTimeImmutable $now, int $maxDaysAhead): bool
    {
        if (preg_match('/^(\d{4})-(\d{2})-(\d{2})$/D', $d, $m) !== 1 || !checkdate((int) $m[2], (int) $m[3], (int) $m[1])) {
            return false;
        }
        $today = $now->format('Y-m-d');
        $last = $now->modify('+' . $maxDaysAhead . ' days')->format('Y-m-d');
        return $d >= $today && $d <= $last;
    }

    /** @param array{from:string,to:string} $hours */
    public static function time(string $t, array $hours): bool
    {
        if (preg_match('/^([01]\d|2[0-3]):[0-5]\d$/D', $t) !== 1) {
            return false;
        }
        return $t >= $hours['from'] && $t <= $hours['to'];
    }
}
