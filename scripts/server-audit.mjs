// READ-ONLY audit of the live web root over SSH. Deletes nothing, uploads nothing.
// Lists every file in the web root, flags sensitive/risky files, and lists
// "orphans": files on the server that the current build (dist/) does not have.
// Not run in CI. Usage:
//
//   npm run build
//   OSFI_SSH_HOST=… OSFI_SSH_USER=… OSFI_SSH_PORT=… OSFI_SSH_KEY=~/.ssh/… npm run audit:server
//
// Env (credentials come from the environment only, never from this repo):
//   OSFI_SSH_HOST, OSFI_SSH_USER   required
//   OSFI_SSH_PORT                  default 22
//   OSFI_SSH_KEY                   path to the private key (optional if ssh-agent has it)
//   OSFI_WEB_ROOT                  default domains/onestepfixit.ae/public_html (relative to $HOME)
//
// Uses the system `ssh` client (OpenSSH), BatchMode so it never prompts.

import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { walk, rel } from '../tests/helpers.mjs';

const env = process.env;
const host = env.OSFI_SSH_HOST;
const user = env.OSFI_SSH_USER;
const port = env.OSFI_SSH_PORT || '22';
const key = env.OSFI_SSH_KEY?.replace(/^~(?=\/|\\)/, homedir());
const root = env.OSFI_WEB_ROOT || 'domains/onestepfixit.ae/public_html';

if (!host || !user) {
  console.error('Set OSFI_SSH_HOST and OSFI_SSH_USER (and OSFI_SSH_PORT / OSFI_SSH_KEY). See the header of this file.');
  process.exit(1);
}
// The web root goes into a remote shell command: allow only plain path characters.
if (!/^[A-Za-z0-9._\-/]+$/.test(root) || root.includes('..')) {
  console.error(`Refusing unsafe OSFI_WEB_ROOT: ${root}`);
  process.exit(1);
}
if (!/^\d+$/.test(port)) {
  console.error(`OSFI_SSH_PORT must be a number, got ${port}`);
  process.exit(1);
}

const local = new Set(existsSync('dist') ? walk('dist').map(rel) : []);
if (!local.size) console.warn('⚠️  dist/ is empty or missing: every server file will show as an orphan (run npm run build).');

// Read-only listing: path<TAB>size<TAB>mode<TAB>mtime for every file and symlink.
const remote = `cd ${root} && find . \\( -type f -o -type l \\) -printf '%P\\t%s\\t%m\\t%TY-%Tm-%Td\\n'`;
const args = ['-p', port, '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=accept-new', '-o', 'ConnectTimeout=20'];
if (key) args.push('-i', key);
args.push(`${user}@${host}`, remote);

let out;
try {
  console.log(`🔌 ${user}@${host}:${port} — listing ~/${root} (read-only)…`);
  out = execFileSync('ssh', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'inherit'] });
} catch (err) {
  console.error(`❌ SSH listing failed: ${err.message}`);
  process.exit(1);
}

const files = out.split('\n').filter(Boolean).map((line) => {
  const [path, size, mode, date] = line.split('\t');
  return { path, size: Number(size), mode, date };
});

const SENSITIVE = [
  [/(^|\/)\.env(\.|$)/i, 'environment file'],
  [/\.(pem|key|crt|p12|pfx|ppk)$/i, 'key/certificate'],
  [/\.(sql|sql\.gz|dump|bak|backup|old|orig|swp)$/i, 'dump/backup'],
  [/\.(zip|tar|tar\.gz|tgz|rar|7z)$/i, 'archive'],
  [/\.log$/i, 'log file'],
  [/(^|\/)\.git(\/|$)/, 'git repository'],
  [/(^|\/)\.(idea|vscode|svn|hg|DS_Store)(\/|$)/, 'editor/VCS metadata'],
  [/\.map$/i, 'source map'],
  [/(^|\/)\.htpasswd$/i, 'password file'],
  [/phpinfo|adminer|phpmyadmin/i, 'admin/debug tool'],
  [/(^|\/)(tests?|tmp|temp|backups?|old|debug|storage\/logs)(\/|$)/i, 'test/temp/backup folder'],
  [/(^|\/)(composer\.(json|lock)|package(-lock)?\.json|artisan|web\.config)$/i, 'project/build file'],
];
const WORLD_WRITABLE = (mode) => /[2367]$/.test(mode);

const sensitive = [];
const orphans = [];
const writable = [];
for (const f of files) {
  const hit = SENSITIVE.find(([re]) => re.test(f.path));
  if (hit) sensitive.push({ ...f, why: hit[1] });
  if (WORLD_WRITABLE(f.mode)) writable.push(f);
  // /api/*.php is deployed from server/, not dist/.
  if (!local.has(f.path) && !/^api\/[^/]+\.php$/.test(f.path)) orphans.push(f);
}

const kb = (n) => `${(n / 1024).toFixed(1)} KB`;
console.log(`\nServer: ${files.length} files · dist/: ${local.size} files\n`);
console.log(`🔴 SENSITIVE / RISKY (${sensitive.length})`);
for (const f of sensitive.sort((a, b) => a.path.localeCompare(b.path))) console.log(`   • /${f.path}  ${kb(f.size)}  ${f.date}  [${f.why}]`);
if (!sensitive.length) console.log('   none');

console.log(`\n🟠 WORLD-WRITABLE (${writable.length})${writable.length ? ' — chmod 644 files / 755 dirs' : ''}`);
for (const f of writable.slice(0, 40)) console.log(`   • /${f.path}  mode ${f.mode}`);
if (writable.length > 40) console.log(`   … and ${writable.length - 40} more`);

console.log(`\n🟡 ORPHANS — on the server, not in dist/ (${orphans.length})`);
const byTop = {};
for (const f of orphans) (byTop[f.path.split('/')[0]] ??= []).push(f);
for (const top of Object.keys(byTop).sort()) {
  const list = byTop[top];
  console.log(`   [${top}${list.length > 1 || list[0].path.includes('/') ? '/' : ''}] ${list.length} file(s), ${kb(list.reduce((s, f) => s + f.size, 0))}`);
  for (const f of list.slice(0, 15)) console.log(`     • /${f.path}`);
  if (list.length > 15) console.log(`     … and ${list.length - 15} more`);
}
console.log('\nREAD-ONLY — nothing on the server was changed.');
