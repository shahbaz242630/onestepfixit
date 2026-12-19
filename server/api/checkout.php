<?php
// POST /api/checkout.php — book a paid service: re-price server-side, then redirect to Stripe Checkout.
// All logic lives in ../lib (not web-reachable); see lib/Api.php.
declare(strict_types=1);

require dirname(__DIR__) . '/lib/bootstrap.php';
osf_init_runtime();
Api::checkout();
