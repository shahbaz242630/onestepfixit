<?php
// POST /api/quote.php — free survey / quote request for a service (no payment).
// All logic lives in ../lib (not web-reachable); see lib/Api.php.
declare(strict_types=1);

require dirname(__DIR__) . '/lib/bootstrap.php';
osf_init_runtime();
Api::request('quote');
