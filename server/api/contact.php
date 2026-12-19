<?php
// POST /api/contact.php — contact form (name, phone, email, service, message; honeypot: website).
// All logic lives in ../lib (not web-reachable); see lib/Api.php.
declare(strict_types=1);

require dirname(__DIR__) . '/lib/bootstrap.php';
osf_init_runtime();
Api::request('contact');
