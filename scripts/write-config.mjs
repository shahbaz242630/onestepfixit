// Prints server/config.php (PHP) to stdout, built from environment variables.
// Used by scripts/deploy-ssh.sh, which pipes it straight to the server over SSH:
// the secrets are never written to disk on the CI runner or into a release dir.
// Missing secrets become "change-me" so the endpoints answer 503 instead of failing open.
const env = process.env;
const v = (name, fallback = 'change-me') => (env[name] && env[name].trim()) || fallback;

const siteUrl = v('SITE_URL', 'https://onestepfixit.ae').replace(/\/+$/, '');
const host = new URL(siteUrl).host;
const origins = host === 'onestepfixit.ae'
  ? ['https://onestepfixit.ae', 'https://www.onestepfixit.ae']
  : [siteUrl];

const config = {
  STRIPE_SECRET_KEY: v('STRIPE_SECRET_KEY'),
  STRIPE_WEBHOOK_SECRET: v('STRIPE_WEBHOOK_SECRET'),
  SITE_URL: siteUrl,
  ALLOWED_ORIGINS: origins,
  MAIL_TO: v('MAIL_TO'),
  MAIL_TO_BOOKINGS: v('MAIL_TO_BOOKINGS', ''),
  MAIL_FROM: v('MAIL_FROM'),
  MAIL_FROM_NAME: 'One Step Fix It',
  MAIL_TRANSPORT: v('MAIL_TRANSPORT', 'smtp'),
  SMTP_HOST: v('SMTP_HOST', 'smtp.hostinger.com'),
  SMTP_PORT: Number(v('SMTP_PORT', '465')),
  SMTP_USER: v('SMTP_USER'),
  SMTP_PASSWORD: v('SMTP_PASSWORD'),
  DATA_DIR: v('DATA_DIR'),
  ANTHROPIC_API_KEY: v('ANTHROPIC_API_KEY'),
  CHAT_ENABLED: v('CHAT_ENABLED', 'false') === 'true',
  CHAT_DAILY_LIMIT: Number(v('CHAT_DAILY_LIMIT', '1500')),
};

const json = JSON.stringify(config, null, 2);
if (/^JSON$/m.test(json)) throw new Error('config value would break the nowdoc');
process.stdout.write(
  "<?php\n// Generated at deploy from GitHub Environment secrets. Do not edit by hand; never commit.\n" +
    "declare(strict_types=1);\n" +
    "return json_decode(<<<'JSON'\n" + json + "\nJSON, true, 512, JSON_THROW_ON_ERROR);\n",
);
