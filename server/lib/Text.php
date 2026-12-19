<?php
/** UTF-8 string helpers that do not need the mbstring extension. */
declare(strict_types=1);

final class Text
{
    public static function isUtf8(string $s): bool
    {
        return preg_match('//u', $s) === 1;
    }

    /** Length in characters (code points). Invalid UTF-8 counts as -1. */
    public static function length(string $s): int
    {
        $n = preg_match_all('/./us', $s);
        return $n === false ? -1 : $n;
    }

    /** First $max characters, never splitting a multi-byte character. */
    public static function cut(string $s, int $max): string
    {
        if ($max <= 0) {
            return '';
        }
        if (preg_match('/^.{0,' . $max . '}/us', $s, $m) !== 1) {
            return '';
        }
        return $m[0];
    }

    /** One line: control characters (incl. CR/LF/TAB) become single spaces; trimmed. */
    public static function oneLine(string $s): string
    {
        return trim((string) preg_replace('/[\p{Cc}\p{Zl}\p{Zp}]+/u', ' ', $s));
    }

    /** Multi-line text: keep \n, drop every other control character; normalise line ends. */
    public static function multiLine(string $s): string
    {
        $s = str_replace(["\r\n", "\r"], "\n", $s);
        $s = (string) preg_replace('/[^\P{Cc}\n]+/u', '', $s);
        $s = (string) preg_replace('/[\p{Zl}\p{Zp}]/u', "\n", $s);
        $s = (string) preg_replace("/\n{3,}/", "\n\n", $s);
        return trim($s);
    }
}
