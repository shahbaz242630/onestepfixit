<?php
/**
 * Dependency-free mail sender.
 *
 * MAIL_TRANSPORT:
 *   "smtp" (default) — authenticated SMTP. Port 465 = implicit TLS (Hostinger:
 *                       smtp.hostinger.com:465); port 587 = STARTTLS. Certificates verified.
 *   "mail"           — PHP mail() (the host's sendmail).
 *   "log"            — write the message to DATA_DIR/outbox/ (local testing only).
 *
 * Every header value is stripped of CR/LF so user input can never add headers.
 */
declare(strict_types=1);

final class Mailer
{
    /** @param array<string,mixed> $cfg */
    public function __construct(private readonly array $cfg)
    {
    }

    public function send(string $to, string $subject, string $body, ?string $replyTo = null): bool
    {
        $from = (string) $this->cfg['MAIL_FROM'];
        $fromName = (string) ($this->cfg['MAIL_FROM_NAME'] ?? 'One Step Fix It');
        $domain = substr(strrchr($from, '@') ?: '@localhost', 1);
        $messageId = '<' . bin2hex(random_bytes(12)) . '@' . $domain . '>';
        $message = self::build($from, $fromName, $to, $subject, $body, $replyTo, date(DATE_RFC2822), $messageId);
        $transport = (string) ($this->cfg['MAIL_TRANSPORT'] ?? 'smtp');
        try {
            return match ($transport) {
                'smtp' => $this->smtp($from, $to, $message),
                'mail' => $this->phpMail($to, $message),
                'log' => $this->log($message),
                default => throw new RuntimeException('unknown MAIL_TRANSPORT'),
            };
        } catch (Throwable $e) {
            error_log('[osf] mail failed: ' . $e->getMessage());
            return false;
        }
    }

    public static function headerSafe(string $s): string
    {
        return trim(str_replace(["\r", "\n", "\0"], ' ', $s));
    }

    public static function encodeHeader(string $s): string
    {
        $s = self::headerSafe($s);
        return preg_match('/[^\x20-\x7e]/', $s) === 1 ? '=?UTF-8?B?' . base64_encode($s) . '?=' : $s;
    }

    /** Full RFC 5322 message (headers + base64 body), CRLF line endings. */
    public static function build(string $from, string $fromName, string $to, string $subject, string $body, ?string $replyTo, string $date, string $messageId): string
    {
        $h = [
            'Date: ' . self::headerSafe($date),
            'From: ' . self::encodeHeader($fromName) . ' <' . self::headerSafe($from) . '>',
            'To: <' . self::headerSafe($to) . '>',
            'Subject: ' . self::encodeHeader($subject),
            'Message-ID: ' . self::headerSafe($messageId),
            'MIME-Version: 1.0',
            'Content-Type: text/plain; charset=UTF-8',
            'Content-Transfer-Encoding: base64',
        ];
        if ($replyTo !== null && $replyTo !== '') {
            $h[] = 'Reply-To: <' . self::headerSafe($replyTo) . '>';
        }
        $body = str_replace(["\r\n", "\r"], "\n", $body);
        $body = str_replace("\n", "\r\n", $body);
        return implode("\r\n", $h) . "\r\n\r\n" . rtrim(chunk_split(base64_encode($body), 76, "\r\n")) . "\r\n";
    }

    private function phpMail(string $to, string $message): bool
    {
        [$head, $body] = explode("\r\n\r\n", $message, 2);
        $subject = '';
        $headers = [];
        foreach (explode("\r\n", $head) as $line) {
            if (str_starts_with($line, 'Subject: ')) {
                $subject = substr($line, 9);
            } elseif (!str_starts_with($line, 'To: ')) {
                $headers[] = $line;
            }
        }
        $envelopeFrom = self::headerSafe((string) $this->cfg['MAIL_FROM']);
        $params = preg_match('/^[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+$/D', $envelopeFrom) === 1 ? '-f' . $envelopeFrom : '';
        return mail(self::headerSafe($to), $subject, $body, implode("\r\n", $headers), $params);
    }

    private function log(string $message): bool
    {
        $dir = Config::dataDir($this->cfg, 'outbox');
        return file_put_contents($dir . '/' . date('Ymd-His') . '-' . bin2hex(random_bytes(4)) . '.eml', $message) !== false;
    }

    private function smtp(string $from, string $to, string $message): bool
    {
        $host = (string) $this->cfg['SMTP_HOST'];
        $port = (int) $this->cfg['SMTP_PORT'];
        $ctx = stream_context_create(['ssl' => [
            'verify_peer' => true,
            'verify_peer_name' => true,
            'peer_name' => $host,
            'SNI_enabled' => true,
        ]]);
        $remote = ($port === 465 ? 'ssl://' : 'tcp://') . $host . ':' . $port;
        $fp = @stream_socket_client($remote, $errno, $errstr, 15, STREAM_CLIENT_CONNECT, $ctx);
        if ($fp === false) {
            throw new RuntimeException('SMTP connect failed: ' . $errno);
        }
        stream_set_timeout($fp, 20);
        try {
            $this->expect($fp, 220);
            $ehlo = 'EHLO ' . (preg_replace('/[^A-Za-z0-9.\-]/', '', (string) parse_url((string) $this->cfg['SITE_URL'], PHP_URL_HOST)) ?: 'localhost');
            $this->cmd($fp, $ehlo, 250);
            if ($port !== 465) {
                $this->cmd($fp, 'STARTTLS', 220);
                if (stream_socket_enable_crypto($fp, true, STREAM_CRYPTO_METHOD_TLSv1_2_CLIENT | STREAM_CRYPTO_METHOD_TLSv1_3_CLIENT) !== true) {
                    throw new RuntimeException('STARTTLS failed');
                }
                $this->cmd($fp, $ehlo, 250);
            }
            $this->cmd($fp, 'AUTH LOGIN', 334);
            $this->cmd($fp, base64_encode((string) $this->cfg['SMTP_USER']), 334);
            $this->cmd($fp, base64_encode((string) $this->cfg['SMTP_PASSWORD']), 235);
            $this->cmd($fp, 'MAIL FROM:<' . self::headerSafe($from) . '>', 250);
            $this->cmd($fp, 'RCPT TO:<' . self::headerSafe($to) . '>', [250, 251]);
            $this->cmd($fp, 'DATA', 354);
            // dot-stuffing (RFC 5321 4.5.2)
            $data = preg_replace('/^\./m', '..', $message);
            fwrite($fp, $data . "\r\n.\r\n");
            $this->expect($fp, 250);
            @fwrite($fp, "QUIT\r\n");
            return true;
        } finally {
            fclose($fp);
        }
    }

    /** @param resource $fp @param int|list<int> $ok */
    private function cmd($fp, string $line, int|array $ok): void
    {
        fwrite($fp, $line . "\r\n");
        $this->expect($fp, $ok);
    }

    /** @param resource $fp @param int|list<int> $ok */
    private function expect($fp, int|array $ok): void
    {
        $ok = (array) $ok;
        $code = 0;
        while (($line = fgets($fp, 1024)) !== false) {
            $code = (int) substr($line, 0, 3);
            if (strlen($line) < 4 || $line[3] !== '-') {
                break;
            }
        }
        if (!in_array($code, $ok, true)) {
            throw new RuntimeException('SMTP unexpected reply ' . $code);
        }
    }
}
