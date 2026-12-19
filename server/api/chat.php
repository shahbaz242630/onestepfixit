<?php
// POST /api/chat.php — website chat assistant (JSON: {messages:[{role,content}], page?} or {ping:true}).
// All logic lives in ../lib (not web-reachable); see lib/Chat.php.
declare(strict_types=1);

require dirname(__DIR__) . '/lib/bootstrap.php';
osf_init_runtime();
Chat::endpoint();
