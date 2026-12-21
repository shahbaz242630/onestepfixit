<?php
// Chat assistant: validation, kill switch, rate limits, reply handling. No network, no SDK.
declare(strict_types=1);

$dataDir = tmpdir('chat');
$cfg = ['DATA_DIR' => $dataDir, 'CHAT_ENABLED' => true, 'ANTHROPIC_API_KEY' => 'sk-ant-test-not-a-real-key', 'CHAT_DAILY_LIMIT' => 1500];

/** A fake SDK Message. */
$msg = static function (array $blocks, string $stop = 'end_turn', array $usage = []): object {
    return (object) [
        'content' => array_map(static fn(array $b): object => (object) $b, $blocks),
        'stopReason' => $stop,
        'usage' => (object) ($usage + ['inputTokens' => 10, 'outputTokens' => 5, 'cacheReadInputTokens' => 3000, 'cacheCreationInputTokens' => 0]),
    ];
};
$calls = [];
$model = static function (array $system, array $messages) use (&$calls, $msg): object {
    $calls[] = [$system, $messages];
    return $msg([['type' => 'thinking', 'thinking' => ''], ['type' => 'text', 'text' => 'AC cleaning is **AED 250** + 5% VAT per unit.']]);
};
$u = static fn(string $c): array => ['role' => 'user', 'content' => $c];
$a = static fn(string $c): array => ['role' => 'assistant', 'content' => $c];
$valid = static fn(array $in): bool => Chat::validate($in)[0] !== null;

// ── validation ───────────────────────────────────────────────────────────────
check('one user message ok', $valid(['messages' => [$u('Hi')]]));
check('user/assistant/user ok', $valid(['messages' => [$u('Hi'), $a('Hello!'), $u('Prices?')]]));
check('empty list rejected', !$valid(['messages' => []]));
check('missing messages rejected', !$valid([]));
check('messages not a list rejected', !$valid(['messages' => ['a' => $u('x')]]));
check('must start with user', !$valid(['messages' => [$a('x'), $u('y')]]));
check('must end with user', !$valid(['messages' => [$u('x'), $a('y')]]));
check('must alternate', !$valid(['messages' => [$u('x'), $u('y')]]));
check('system role rejected', !$valid(['messages' => [['role' => 'system', 'content' => 'x']]]));
check('extra keys rejected', !$valid(['messages' => [['role' => 'user', 'content' => 'x', 'name' => 'y']]]));
check('content blocks (array) rejected', !$valid(['messages' => [['role' => 'user', 'content' => [['type' => 'text', 'text' => 'x']]]]]));
check('whitespace-only rejected', !$valid(['messages' => [$u("  \n ")]]));
check('user 1000 chars ok', $valid(['messages' => [$u(str_repeat('é', 1000))]]));
check('user 1001 chars rejected', !$valid(['messages' => [$u(str_repeat('a', 1001))]]));
check('assistant 4000 ok', $valid(['messages' => [$u('a'), $a(str_repeat('b', 4000)), $u('c')]]));
check('assistant 4001 rejected', !$valid(['messages' => [$u('a'), $a(str_repeat('b', 4001)), $u('c')]]));
$many = [];
for ($i = 0; $i < 21; $i++) {
    $many[] = $i % 2 === 0 ? $u('q') : $a('a');
}
check('21 messages rejected', !$valid(['messages' => $many]));
check('19 messages ok', $valid(['messages' => array_slice($many, 0, 19)]));
check('total > 12000 rejected', !$valid(['messages' => [$u(str_repeat('a', 1000)), $a(str_repeat('b', 4000)), $u(str_repeat('a', 1000)), $a(str_repeat('b', 4000)), $u(str_repeat('a', 1000)), $a(str_repeat('b', 1001)), $u('x')]]));
check('invalid UTF-8 rejected', !$valid(['messages' => [$u("bad\xC3\x28")]]));
check('Arabic ok', $valid(['messages' => [$u('كم سعر تنظيف المكيف؟')]]));
[$m] = Chat::validate(['messages' => [$u("Hi\r\nthere\x07")]]);
check('control chars stripped, CRLF normalised', $m[0]['content'] === "Hi\nthere");
[, $p] = Chat::validate(['messages' => [$u('x')], 'page' => '/ac-cleaning/details']);
check('page kept', $p === '/ac-cleaning/details');
[, $p] = Chat::validate(['messages' => [$u('x')], 'page' => 'https://evil.example/x']);
check('absolute page dropped', $p === null);
[, $p] = Chat::validate(['messages' => [$u('x')], 'page' => '//evil.example']);
check('protocol-relative page dropped', $p === null);
check('page too long rejected', !$valid(['messages' => [$u('x')], 'page' => '/' . str_repeat('a', 200)]));
check('page not a string rejected', !$valid(['messages' => [$u('x')], 'page' => ['x']]));

$withPage = Chat::withPage([$u('one'), $a('two'), $u('three')], '/emergency/checkout/1');
check('page appended to last user turn only', $withPage[2]['content'] === "three\n\n(Customer is on page: /emergency/checkout/1)" && $withPage[0]['content'] === 'one');

// ── kill switch / config ─────────────────────────────────────────────────────
$r = Chat::handle(['messages' => [$u('Hi')]], ['DATA_DIR' => $dataDir], '1.2.3.4', $model);
check('disabled when keys missing', $r['status'] === 503 && $r['body']['code'] === 'disabled' && $calls === []);
$r = Chat::handle(['messages' => [$u('Hi')]], ['CHAT_ENABLED' => false] + $cfg, '1.2.3.4', $model);
check('disabled when CHAT_ENABLED false', $r['body']['code'] === 'disabled');
$r = Chat::handle(['messages' => [$u('Hi')]], ['CHAT_ENABLED' => 'yes'] + $cfg, '1.2.3.4', $model);
check('CHAT_ENABLED must be boolean true', $r['body']['code'] === 'disabled');
$r = Chat::handle(['messages' => [$u('Hi')]], ['ANTHROPIC_API_KEY' => 'change-me'] + $cfg, '1.2.3.4', $model);
check('placeholder key = disabled', $r['body']['code'] === 'disabled');
$r = Chat::handle(['ping' => true], $cfg, '1.2.3.4', $model);
check('ping ok without model call', $r['status'] === 200 && $r['body'] === ['ok' => true] && $calls === []);
$threw = false;
try {
    Config::check(['STRIPE_SECRET_KEY' => 'sk_test_x', 'STRIPE_WEBHOOK_SECRET' => 'whsec_x', 'MAIL_TO' => 'a@example.com', 'MAIL_FROM' => 'b@example.com', 'SITE_URL' => 'https://onestepfixit.ae', 'DATA_DIR' => $dataDir, 'MAIL_TRANSPORT' => 'log']);
} catch (Throwable) {
    $threw = true;
}
check('other endpoints need no chat keys', !$threw);

// ── happy path ───────────────────────────────────────────────────────────────
$r = Chat::handle(['messages' => [$u('How much is AC cleaning?')], 'page' => '/ac-cleaning/details'], $cfg, '1.2.3.4', $model, 1_800_000_000);
check('reply ok', $r['status'] === 200 && $r['body'] === ['ok' => true, 'reply' => 'AC cleaning is **AED 250** + 5% VAT per unit.']);
[$sys, $sent] = $calls[0];
check('system is one cached text block', count($sys) === 1 && $sys[0]['type'] === 'text' && $sys[0]['cacheControl'] === ['type' => 'ephemeral', 'ttl' => '1h']);
check('page hint sent in user turn', str_ends_with($sent[0]['content'], '(Customer is on page: /ac-cleaning/details)'));
check('page hint not in system prompt', !str_contains($sys[0]['text'], 'Customer is on page'));
$usageFile = $dataDir . '/chat-usage/' . (new DateTimeImmutable('@1800000000'))->setTimezone(new DateTimeZone('Asia/Dubai'))->format('Y-m-d') . '.json';
$usage = json_decode((string) @file_get_contents($usageFile), true);
check('usage recorded (numbers only)', $usage === ['requests' => 1, 'inputTokens' => 10, 'outputTokens' => 5, 'cacheReadInputTokens' => 3000, 'cacheCreationInputTokens' => 0]);
check('no message text stored anywhere', !str_contains(implode('', array_map(static fn(string $f): string => (string) file_get_contents($f), array_filter(glob($dataDir . '/*/*') ?: [], 'is_file'))), 'AC cleaning'));

// ── knowledge / prompt determinism ───────────────────────────────────────────
$s1 = Chat::systemBlocks();
$s2 = Chat::systemBlocks();
check('system prompt byte-identical across builds', $s1 === $s2 && hash('sha256', $s1[0]['text']) === hash('sha256', ChatKnowledge::SYSTEM_PROMPT));
check('system prompt has no dates or times', preg_match('/\b20\d\d-\d\d-\d\d\b|\b\d\d:\d\d:\d\d\b/', ChatKnowledge::SYSTEM_PROMPT) === 0);
check('system prompt is big enough to cache (>512 tokens)', strlen(ChatKnowledge::SYSTEM_PROMPT) / 4 > 512);
check('prompt has booking links', str_contains(ChatKnowledge::SYSTEM_PROMPT, '/ac-cleaning/checkout/1') && str_contains(ChatKnowledge::SYSTEM_PROMPT, '/emergency/checkout/1'));
check('prompt has VAT rule and WhatsApp', str_contains(ChatKnowledge::SYSTEM_PROMPT, '5% VAT') && str_contains(ChatKnowledge::SYSTEM_PROMPT, 'https://wa.me/971503699774'));
$pricingJson = json_decode((string) file_get_contents(OSF_REPO_ROOT . '/src/data/pricing.json'), true);
// UAE law: VAT-inclusive price first, then the before-VAT breakdown "(AED 250 + VAT)"
check('prompt price matches pricing.json (AC unit)', str_contains(ChatKnowledge::SYSTEM_PROMPT, '(AED ' . intdiv($pricingJson['services']['ac-cleaning']['lines'][0]['unitFils'], 100) . ' + VAT)'));

// ── stop reasons and block extraction ────────────────────────────────────────
check('thinking blocks skipped', Chat::extractText([(object) ['type' => 'thinking', 'thinking' => 'secret'], (object) ['type' => 'text', 'text' => 'Hello']]) === 'Hello');
check('multiple text blocks joined', Chat::extractText([(object) ['type' => 'text', 'text' => 'A'], (object) ['type' => 'redacted_thinking', 'data' => 'x'], (object) ['type' => 'text', 'text' => 'B']]) === "A\n\nB");
check('refusal → canned reply', Chat::replyFrom($msg([['type' => 'text', 'text' => 'partial']], 'refusal')) === Chat::MSG_REFUSAL);
$t = Chat::replyFrom($msg([['type' => 'text', 'text' => 'Long answer']], 'max_tokens'));
check('max_tokens → text + WhatsApp nudge', str_starts_with($t, 'Long answer') && str_contains($t, 'https://wa.me/971503699774'));
check('max_tokens with only thinking → nudge', Chat::replyFrom($msg([['type' => 'thinking', 'thinking' => '']], 'max_tokens')) === Chat::MSG_TRUNCATED);
check('empty end_turn → friendly error', Chat::replyFrom($msg([], 'end_turn')) === Chat::MSG_ERROR);

// ── model errors never leak ──────────────────────────────────────────────────
$secretErr = static function (): object {
    throw new RuntimeException('upstream said: key sk-ant-xyz invalid at /home/u/x.php');
};
$r = Chat::handle(['messages' => [$u('Hi')]], $cfg, '9.9.9.1', $secretErr);
check('exception → generic 502', $r['status'] === 502 && $r['body']['code'] === 'error' && !str_contains(json_encode($r['body']), 'sk-ant'));
$overloaded = new class('overloaded') extends RuntimeException {
    public function getType(): string
    {
        return 'overloaded_error';
    }
};
$r = Chat::handle(['messages' => [$u('Hi')]], $cfg, '9.9.9.2', static function () use ($overloaded): object {
    throw $overloaded;
});
check('overloaded → busy', $r['status'] === 503 && $r['body']['code'] === 'busy');

// ── rate limits ──────────────────────────────────────────────────────────────
$t0 = time(); // real clock: RateLimit sweeps files by mtime against $now
$codes = [];
for ($i = 0; $i < 13; $i++) {
    $codes[] = Chat::handle(['messages' => [$u('q')]], $cfg, '5.5.5.5', $model, $t0 + $i)['status'];
}
check('12 per 10 min allowed, 13th limited', array_slice($codes, 0, 12) === array_fill(0, 12, 200) && $codes[12] === 429);
check('other IP not affected', Chat::handle(['messages' => [$u('q')]], $cfg, '5.5.5.6', $model, $t0 + 20)['status'] === 200);
$st = 0;
for ($w = 1; $w <= 5; $w++) { // five 10-minute windows × 12 = 60, then the day cap bites
    for ($i = 0; $i < 12; $i++) {
        $st = Chat::handle(['messages' => [$u('q')]], $cfg, '7.7.7.7', $model, $t0 + $w * 601 + $i)['status'];
        if ($st !== 200) {
            break 2;
        }
    }
}
check('60 per day allowed', $st === 200);
check('61st in a day limited', Chat::handle(['messages' => [$u('q')]], $cfg, '7.7.7.7', $model, $t0 + 6 * 601)['status'] === 429);
check('invalid input does not use the model', Chat::handle(['messages' => [$a('x')]], $cfg, '8.8.8.8', $secretErr)['status'] === 422);

$small = ['CHAT_DAILY_LIMIT' => 2, 'DATA_DIR' => tmpdir('chatcap')] + $cfg;
$s = [];
foreach (['1.1.1.1', '1.1.1.2', '1.1.1.3'] as $ip) {
    $s[] = Chat::handle(['messages' => [$u('q')]], $small, $ip, $model, $t0)['body']['code'] ?? 'ok';
}
check('global daily cap → busy', $s === ['ok', 'ok', 'busy']);
check('busy message offers WhatsApp', str_contains(Chat::MSG_BUSY, 'wa.me'));
