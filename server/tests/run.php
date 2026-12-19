<?php
/**
 * PHP test runner: php server/tests/run.php
 * No network, no secrets. Runs every tests/test_*.php file. Composer is optional:
 * test_chat_sdk.php runs only when server/vendor is installed (CI installs it).
 * Exit code 0 = all passed.
 */
declare(strict_types=1);

require dirname(__DIR__) . '/lib/bootstrap.php';

error_reporting(E_ALL);
ini_set('display_errors', '1');
ini_set('error_log', sys_get_temp_dir() . '/osf-test-php-errors.log'); // expected error_log() noise stays out of the output
set_error_handler(static function (int $no, string $msg, string $file, int $line): bool {
    throw new ErrorException($msg, 0, $no, $file, $line); // warnings/notices fail tests
});

$GLOBALS['osf_pass'] = 0;
$GLOBALS['osf_fail'] = [];

function check(string $name, bool $cond): void
{
    if ($cond) {
        $GLOBALS['osf_pass']++;
    } else {
        $GLOBALS['osf_fail'][] = $name;
        fwrite(STDERR, "FAIL: $name\n");
    }
}

/** Assert that $fn throws $class (optionally with PricingError code $code). */
function throws(string $name, callable $fn, string $class, ?string $code = null): void
{
    try {
        $fn();
        check($name . ' (no exception)', false);
    } catch (Throwable $e) {
        $ok = $e instanceof $class && ($code === null || ($e instanceof PricingError && $e->errorCode === $code));
        check($name . ($ok ? '' : ' (got ' . get_class($e) . ': ' . $e->getMessage() . ')'), $ok);
    }
}

function tmpdir(string $prefix): string
{
    $d = sys_get_temp_dir() . '/osf-test-' . $prefix . '-' . bin2hex(random_bytes(4));
    mkdir($d, 0700, true);
    return $d;
}

define('OSF_REPO_ROOT', dirname(__DIR__, 2));

$files = glob(__DIR__ . '/test_*.php') ?: [];
sort($files);
foreach ($files as $file) {
    $before = $GLOBALS['osf_pass'] + count($GLOBALS['osf_fail']);
    try {
        require $file;
    } catch (Throwable $e) {
        check(basename($file) . ' crashed: ' . get_class($e) . ': ' . $e->getMessage() . ' @' . basename($e->getFile()) . ':' . $e->getLine(), false);
    }
    $n = $GLOBALS['osf_pass'] + count($GLOBALS['osf_fail']) - $before;
    echo str_pad(basename($file), 28) . " $n checks\n";
}

$failed = count($GLOBALS['osf_fail']);
echo "\nPHP " . PHP_VERSION . ': ' . $GLOBALS['osf_pass'] . ' passed, ' . $failed . " failed\n";
exit($failed === 0 ? 0 : 1);
