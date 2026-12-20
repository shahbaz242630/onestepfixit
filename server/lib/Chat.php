<?php
/**
 * Website chat assistant: POST /api/chat.php → Claude Haiku 5.5.
 *
 * - Knowledge + rules live in server/chat/knowledge.php, generated from
 *   src/data by scripts/gen-chat-knowledge.mjs (byte-identical per request so
 *   the prompt cache is reused).
 * - Nothing the customer types is stored on the server. Only numbers are
 *   written: rate-limit counters and a daily token-usage file.
 * - The model call is injected (Chat::handle(..., $callModel)) so tests run
 *   without the network or the SDK.
 */
declare(strict_types=1);

final class Chat
{
    public const MODEL = 'claude-haiku-5-5';
    public const MAX_TOKENS = 1024;

    public const MAX_MESSAGES = 20;
    public const MAX_USER_CHARS = 1000;
    public const MAX_ASSISTANT_CHARS = 4000;
    public const MAX_TOTAL_CHARS = 12000;
    public const MAX_PAGE_CHARS = 200;

    public const RATE_SHORT_MAX = 12;      // per IP
    public const RATE_SHORT_WINDOW = 600;  // 10 minutes
    public const RATE_DAY_MAX = 60;        // per IP
    public const RATE_DAY_WINDOW = 86400;
    public const DEFAULT_DAILY_LIMIT = 1500; // all visitors together

    public const WHATSAPP = 'https://wa.me/971503699774';
    public const PHONE_LINK = 'tel:+971503699774';

    public const MSG_DISABLED = 'Chat is not available right now. Please WhatsApp us at https://wa.me/971503699774 or call +971 50 369 9774.';
    public const MSG_INVALID = 'Sorry, I could not read that message. Please try again, or WhatsApp us at https://wa.me/971503699774.';
    public const MSG_RATE = 'You have sent a lot of messages in a short time. Please wait a few minutes, or WhatsApp us at https://wa.me/971503699774 or call +971 50 369 9774.';
    public const MSG_BUSY = 'Our assistant is busy right now. Please WhatsApp us at https://wa.me/971503699774 or call +971 50 369 9774 and the team will help you straight away.';
    public const MSG_ERROR = 'Sorry, I could not answer just now. Please try again in a moment, or WhatsApp us at https://wa.me/971503699774 or call +971 50 369 9774.';
    public const MSG_REFUSAL = 'Sorry, I can\'t help with that here. For anything about your home, our team is happy to help on WhatsApp at https://wa.me/971503699774 or by phone on +971 50 369 9774.';
    public const MSG_TRUNCATED = 'For more detail, message us on WhatsApp: https://wa.me/971503699774';

    /** The system prompt as cacheable blocks. Loaded on demand so other endpoints never parse it. */
    public static function systemBlocks(): array
    {
        require_once OSF_SERVER_DIR . '/chat/knowledge.php';
        return [
            ['type' => 'text', 'text' => ChatKnowledge::SYSTEM_PROMPT, 'cacheControl' => ['type' => 'ephemeral', 'ttl' => '1h']],
        ];
    }

    /** True if the chat is switched on and a key is configured. Missing keys never break other endpoints. */
    public static function enabled(array $cfg): bool
    {
        $on = $cfg['CHAT_ENABLED'] ?? false;
        $key = $cfg['ANTHROPIC_API_KEY'] ?? '';
        return $on === true && is_string($key) && str_starts_with($key, 'sk-ant-');
    }

    public static function dailyLimit(array $cfg): int
    {
        $n = $cfg['CHAT_DAILY_LIMIT'] ?? self::DEFAULT_DAILY_LIMIT;
        return is_int($n) && $n >= 0 ? $n : self::DEFAULT_DAILY_LIMIT;
    }

    /**
     * Validate the posted body.
     *
     * @param array<string,mixed> $in
     * @return array{0: list<array{role:string,content:string}>|null, 1: string|null} [messages, page] or [null, null] if invalid
     */
    public static function validate(array $in): array
    {
        $msgs = $in['messages'] ?? null;
        if (!is_array($msgs) || !array_is_list($msgs) || count($msgs) < 1 || count($msgs) > self::MAX_MESSAGES) {
            return [null, null];
        }
        $out = [];
        $total = 0;
        foreach ($msgs as $i => $m) {
            if (!is_array($m) || !is_string($m['role'] ?? null) || !is_string($m['content'] ?? null) || count($m) !== 2) {
                return [null, null];
            }
            $expected = $i % 2 === 0 ? 'user' : 'assistant';
            if ($m['role'] !== $expected) {
                return [null, null];
            }
            if (!Text::isUtf8($m['content'])) {
                return [null, null];
            }
            $text = Text::multiLine($m['content']);
            $len = Text::length($text);
            $max = $expected === 'user' ? self::MAX_USER_CHARS : self::MAX_ASSISTANT_CHARS;
            if ($len < 1 || $len > $max) {
                return [null, null];
            }
            $total += $len;
            $out[] = ['role' => $expected, 'content' => $text];
        }
        if ($total > self::MAX_TOTAL_CHARS || $out[count($out) - 1]['role'] !== 'user') {
            return [null, null];
        }

        $page = null;
        if (array_key_exists('page', $in) && $in['page'] !== null) {
            if (!is_string($in['page']) || strlen($in['page']) > self::MAX_PAGE_CHARS) {
                return [null, null];
            }
            // Same-site path only; anything odd is dropped rather than shown to the model.
            if (preg_match('#^/[A-Za-z0-9/_\-.]*$#D', $in['page']) === 1 && !str_starts_with($in['page'], '//')) {
                $page = $in['page'];
            }
        }
        return [$out, $page];
    }

    /**
     * The messages sent to the model. The page hint goes on the LAST user
     * turn (never into the system prompt) so the cached prefix stays identical.
     *
     * @param list<array{role:string,content:string}> $messages
     * @return list<array{role:string,content:string}>
     */
    public static function withPage(array $messages, ?string $page): array
    {
        if ($page !== null) {
            $last = count($messages) - 1;
            $messages[$last]['content'] .= "\n\n(Customer is on page: " . $page . ')';
        }
        return $messages;
    }

    /** Text of the reply: only `text` blocks, skipping thinking (and anything else). */
    public static function extractText(iterable $content): string
    {
        $parts = [];
        foreach ($content as $block) {
            $type = is_object($block) ? ($block->type ?? null) : (is_array($block) ? ($block['type'] ?? null) : null);
            if ($type !== 'text') {
                continue;
            }
            $text = is_object($block) ? ($block->text ?? '') : ($block['text'] ?? '');
            if (is_string($text) && $text !== '') {
                $parts[] = $text;
            }
        }
        return trim(implode("\n\n", $parts));
    }

    /** Reply text for a model response, handling refusal and truncation. */
    public static function replyFrom(object $message): string
    {
        $stop = $message->stopReason ?? null;
        if ($stop === 'refusal') {
            return self::MSG_REFUSAL; // Haiku has no server-side fallback model
        }
        $text = self::extractText($message->content ?? []);
        if ($stop === 'max_tokens') {
            return $text === '' ? self::MSG_TRUNCATED : $text . "\n\n" . self::MSG_TRUNCATED;
        }
        return $text === '' ? self::MSG_ERROR : $text;
    }

    /**
     * Core request handling, independent of superglobals and the SDK.
     *
     * @param array<string,mixed> $input  decoded JSON body
     * @param array<string,mixed> $cfg    server config
     * @param callable(array, list<array{role:string,content:string}>): object $callModel
     *        receives (system blocks, messages) and returns the SDK Message (or a look-alike)
     * @return array{status:int, body:array<string,mixed>}
     */
    public static function handle(array $input, array $cfg, string $ip, callable $callModel, ?int $now = null): array
    {
        $now ??= time();
        if (!self::enabled($cfg)) {
            return self::res(503, ['ok' => false, 'code' => 'disabled', 'message' => self::MSG_DISABLED]);
        }
        if (($input['ping'] ?? null) === true) {
            return self::res(200, ['ok' => true]); // widget asks once whether chat is on; no model call
        }
        [$messages, $page] = self::validate($input);
        if ($messages === null) {
            return self::res(422, ['ok' => false, 'code' => 'invalid', 'message' => self::MSG_INVALID]);
        }

        $dir = Config::dataDir($cfg, 'ratelimit');
        if (!RateLimit::hit($dir, 'chat-10m', $ip, self::RATE_SHORT_MAX, self::RATE_SHORT_WINDOW, $now)
            || !RateLimit::hit($dir, 'chat-day', $ip, self::RATE_DAY_MAX, self::RATE_DAY_WINDOW, $now)) {
            return self::res(429, ['ok' => false, 'code' => 'rate_limited', 'message' => self::MSG_RATE]);
        }
        if (!RateLimit::hit($dir, 'chat-global', 'all', self::dailyLimit($cfg), self::RATE_DAY_WINDOW, $now)) {
            return self::res(503, ['ok' => false, 'code' => 'busy', 'message' => self::MSG_BUSY]);
        }

        try {
            $message = $callModel(self::systemBlocks(), self::withPage($messages, $page));
        } catch (Throwable $e) {
            // Never pass error text to the browser. Log only the class and API error type.
            $type = method_exists($e, 'getType') ? (string) $e->getType() : '';
            error_log('[osf] chat model error ' . get_class($e) . ($type !== '' ? ' type=' . $type : ''));
            $busy = in_array($type, ['rate_limit_error', 'overloaded_error'], true);
            return self::res($busy ? 503 : 502, ['ok' => false, 'code' => $busy ? 'busy' : 'error', 'message' => $busy ? self::MSG_BUSY : self::MSG_ERROR]);
        }

        self::recordUsage($cfg, $message, $now);
        return self::res(200, ['ok' => true, 'reply' => self::replyFrom($message)]);
    }

    /** Add this response's token counts to today's usage file (numbers only). */
    public static function recordUsage(array $cfg, object $message, int $now): void
    {
        $u = $message->usage ?? null;
        if (!is_object($u)) {
            return;
        }
        try {
            $day = (new DateTimeImmutable('@' . $now))->setTimezone(new DateTimeZone('Asia/Dubai'))->format('Y-m-d');
            $file = Config::dataDir($cfg, 'chat-usage') . '/' . $day . '.json';
            $fh = @fopen($file, 'c+');
            if ($fh === false) {
                return;
            }
            try {
                flock($fh, LOCK_EX);
                $raw = stream_get_contents($fh);
                $s = is_string($raw) && $raw !== '' ? json_decode($raw, true) : null;
                $s = is_array($s) ? $s : [];
                $s['requests'] = (int) ($s['requests'] ?? 0) + 1;
                foreach (['inputTokens', 'outputTokens', 'cacheReadInputTokens', 'cacheCreationInputTokens'] as $k) {
                    $s[$k] = (int) ($s[$k] ?? 0) + (int) ($u->{$k} ?? 0);
                }
                ftruncate($fh, 0);
                rewind($fh);
                fwrite($fh, (string) json_encode($s));
                fflush($fh);
            } finally {
                flock($fh, LOCK_UN);
                fclose($fh);
            }
        } catch (Throwable $e) {
            error_log('[osf] chat usage not recorded: ' . get_class($e));
        }
    }

    /**
     * The real model call through the official Anthropic PHP SDK.
     * @return callable(array, list<array{role:string,content:string}>): object
     */
    public static function sdkCaller(string $apiKey, ?object $transporter = null): callable
    {
        return static function (array $system, array $messages) use ($apiKey, $transporter): object {
            $client = new \Anthropic\Client(
                apiKey: $apiKey, // always from config.php, never from server environment variables
                requestOptions: [
                    // $transporter is a PSR-18 client; tests pass a fake one. Real timeout lives on Guzzle.
                    'transporter' => $transporter ?? new \GuzzleHttp\Client(['timeout' => 25.0, 'connect_timeout' => 5.0]),
                    'maxRetries' => 1,
                ],
            );
            return $client->messages->create(
                model: self::MODEL,
                maxTokens: self::MAX_TOKENS,
                outputConfig: ['effort' => 'low'],
                system: $system,
                messages: $messages,
            );
        };
    }

    /** POST /api/chat.php */
    public static function endpoint(): void
    {
        if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') {
            Http::methodNotAllowed();
            return;
        }
        try {
            $cfg = Config::load();
        } catch (Throwable $e) {
            error_log('[osf] chat config: ' . $e->getMessage());
            Http::json(503, ['ok' => false, 'code' => 'disabled', 'message' => self::MSG_DISABLED]);
            return;
        }
        if (!Http::sameOrigin($_SERVER, Http::allowedOrigins($cfg))) {
            Http::json(403, ['ok' => false, 'code' => 'forbidden']);
            return;
        }
        if (!str_starts_with(strtolower((string) ($_SERVER['CONTENT_TYPE'] ?? '')), 'application/json')) {
            Http::json(415, ['ok' => false, 'code' => 'invalid', 'message' => self::MSG_INVALID]);
            return;
        }
        $in = Http::input($_SERVER, []);
        if ($in === null) {
            Http::json(400, ['ok' => false, 'code' => 'invalid', 'message' => self::MSG_INVALID]);
            return;
        }
        $autoload = OSF_SERVER_DIR . '/vendor/autoload.php';
        if (self::enabled($cfg) && !is_file($autoload)) {
            error_log('[osf] chat: server/vendor missing (run composer install --no-dev)');
            Http::json(503, ['ok' => false, 'code' => 'disabled', 'message' => self::MSG_DISABLED]);
            return;
        }
        if (is_file($autoload)) {
            require_once $autoload;
        }
        $r = self::handle($in, $cfg, Http::clientIp($_SERVER, Http::trustedProxies($cfg)), self::sdkCaller((string) ($cfg['ANTHROPIC_API_KEY'] ?? '')));
        if ($r['status'] === 429) {
            header('Retry-After: ' . self::RATE_SHORT_WINDOW);
        }
        Http::json($r['status'], $r['body']);
    }

    /** @param array<string,mixed> $body @return array{status:int, body:array<string,mixed>} */
    private static function res(int $status, array $body): array
    {
        return ['status' => $status, 'body' => $body];
    }
}
