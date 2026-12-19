<?php
// POST /api/stripe-webhook.php — Stripe webhook: verify signature, e-mail paid bookings (idempotent).
// All logic lives in ../lib (not web-reachable); see lib/Api.php.
declare(strict_types=1);

require dirname(__DIR__) . '/lib/bootstrap.php';
osf_init_runtime();
Api::webhook();
