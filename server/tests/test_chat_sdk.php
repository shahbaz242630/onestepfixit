<?php
// The real SDK call, with a fake HTTP transport: checks the exact request we
// send to the Messages API and that the SDK's response object is read right.
// Runs only when server/vendor exists (CI runs composer install first).
declare(strict_types=1);

$autoload = dirname(__DIR__) . '/vendor/autoload.php';
if (!is_file($autoload)) {
    echo "  (skipped: server/vendor not installed)\n";
    return;
}
require_once $autoload;

$fake = new class implements Psr\Http\Client\ClientInterface {
    public ?Psr\Http\Message\RequestInterface $last = null;
    public string $reply = '';

    public function sendRequest(Psr\Http\Message\RequestInterface $request): Psr\Http\Message\ResponseInterface
    {
        $this->last = $request;
        return new GuzzleHttp\Psr7\Response(200, ['Content-Type' => 'application/json'], $this->reply);
    }
};
$fake->reply = (string) json_encode([
    'id' => 'msg_test', 'type' => 'message', 'role' => 'assistant', 'model' => 'claude-haiku-5-5',
    'content' => [['type' => 'thinking', 'thinking' => '', 'signature' => 'sig'], ['type' => 'text', 'text' => 'Hello from the fake API']],
    'stop_reason' => 'end_turn', 'stop_sequence' => null,
    'usage' => ['input_tokens' => 12, 'output_tokens' => 7, 'cache_read_input_tokens' => 2900, 'cache_creation_input_tokens' => 0],
]);

$sdkDir = tmpdir('chatsdk');
$sdkCfg = ['DATA_DIR' => $sdkDir, 'CHAT_ENABLED' => true, 'ANTHROPIC_API_KEY' => 'sk-ant-test-not-a-real-key'];
$r = Chat::handle(['messages' => [['role' => 'user', 'content' => 'Hi']], 'page' => '/'], $sdkCfg, '2.2.2.2', Chat::sdkCaller('sk-ant-test-not-a-real-key', $fake), time());
check('sdk: reply read from text block', $r['body'] === ['ok' => true, 'reply' => 'Hello from the fake API']);

$req = $fake->last;
check('sdk: POST /v1/messages', $req !== null && $req->getMethod() === 'POST' && str_ends_with($req->getUri()->getPath(), '/v1/messages'));
// SDK 1.x sends the key as a Bearer token (API version 2026-10-21); older ones used x-api-key.
check('sdk: api key from config', $req !== null && ($req->getHeaderLine('Authorization') === 'Bearer sk-ant-test-not-a-real-key' || $req->getHeaderLine('x-api-key') === 'sk-ant-test-not-a-real-key'));
$body = json_decode($req !== null ? (string) $req->getBody() : '', true);
check('sdk: model', ($body['model'] ?? null) === 'claude-haiku-5-5');
check('sdk: max_tokens', ($body['max_tokens'] ?? null) === 1024);
check('sdk: effort low', ($body['output_config'] ?? null) === ['effort' => 'low']);
check('sdk: system block cached 1h', ($body['system'][0]['cache_control'] ?? null) === ['type' => 'ephemeral', 'ttl' => '1h'] && ($body['system'][0]['text'] ?? '') === ChatKnowledge::SYSTEM_PROMPT);
check('sdk: no sampling params / thinking budget', !isset($body['temperature']) && !isset($body['top_p']) && !isset($body['top_k']) && !isset($body['thinking']));
check('sdk: messages end with user', ($body['messages'][count($body['messages'] ?? []) - 1]['role'] ?? null) === 'user');
$usage = json_decode((string) file_get_contents(glob($sdkDir . '/chat-usage/*.json')[0]), true);
check('sdk: usage counted', $usage['inputTokens'] === 12 && $usage['outputTokens'] === 7 && $usage['cacheReadInputTokens'] === 2900);

$fake->reply = (string) json_encode(['type' => 'error', 'error' => ['type' => 'invalid_request_error', 'message' => 'secret detail']]);
$errFake = new class($fake) implements Psr\Http\Client\ClientInterface {
    public function __construct(private object $inner) {}

    public function sendRequest(Psr\Http\Message\RequestInterface $request): Psr\Http\Message\ResponseInterface
    {
        return new GuzzleHttp\Psr7\Response(400, ['Content-Type' => 'application/json'], $this->inner->reply);
    }
};
$r = Chat::handle(['messages' => [['role' => 'user', 'content' => 'Hi']]], $sdkCfg, '2.2.2.3', Chat::sdkCaller('sk-ant-test-not-a-real-key', $errFake), time());
check('sdk: API error → generic message, no leak', $r['status'] === 502 && !str_contains((string) json_encode($r['body']), 'secret detail'));
