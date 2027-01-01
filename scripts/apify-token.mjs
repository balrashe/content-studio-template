// Swaps the Apify API key everywhere in one command, from the clipboard.
//
// A reset or revoked key breaks the hourly sync and every transcript purchase at once, and the old
// fix meant editing two local files and the Worker secret by hand. This reads the key you just
// copied from console.apify.com/settings/integrations, proves Apify accepts it, then writes
// .env.local and .dev.vars and pushes the Worker secret. The key is never printed: only the Apify
// username and an 8-character fingerprint, so you can tell which key is live.
//
//   npm run apify:token            (key on the clipboard)
// The key can also come from the APIFY_NEW_TOKEN environment variable.
import {readFileSync, writeFileSync, existsSync} from 'node:fs';
import {execSync, spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';

const raw = process.env.APIFY_NEW_TOKEN || execSync(process.platform === 'win32' ? 'powershell -NoProfile -Command Get-Clipboard' : process.platform === 'darwin' ? 'pbpaste' : 'xclip -selection clipboard -o', {encoding: 'utf8'});
const token = raw.trim().replace(/^["']|["']$/g, '');
if (!/^apify_api_[A-Za-z0-9]{20,}$/.test(token)) {
  console.error('The clipboard does not hold an Apify key (it should start with apify_api_). Copy it from https://console.apify.com/settings/integrations and run this again.');
  process.exit(1);
}
const fp = createHash('sha1').update(token).digest('hex').slice(0, 8);

const me = await fetch('https://api.apify.com/v2/users/me', {headers: {Authorization: `Bearer ${token}`}});
if (!me.ok) {console.error(`Apify rejected this key too (HTTP ${me.status}). Nothing was changed.`); process.exit(1);}
const username = (await me.json())?.data?.username ?? 'unknown';
console.log(`Apify accepts the key (account ${username}, fingerprint ${fp}).`);

for (const file of ['.env.local', '.dev.vars']) {
  if (!existsSync(file)) {console.log(`${file}: not present, skipped`); continue;}
  const text = readFileSync(file, 'utf8');
  const next = /^APIFY_TOKEN\s*=.*$/m.test(text) ? text.replace(/^APIFY_TOKEN\s*=.*$/m, `APIFY_TOKEN=${token}`) : `${text.replace(/\n?$/, '\n')}APIFY_TOKEN=${token}\n`;
  writeFileSync(file, next);
  console.log(`${file}: updated`);
}

// Streamed over stdin so the key never appears in a process list or a shell history.
const put = spawnSync(process.execPath, ['node_modules/wrangler/bin/wrangler.js', 'secret', 'put', 'APIFY_TOKEN'], {input: token, stdio: ['pipe', 'inherit', 'inherit']});
if (put.status !== 0) {console.error('The Worker secret was NOT updated. Local files are. Run: npx wrangler login, then this again.'); process.exit(1);}
console.log('Worker secret APIFY_TOKEN updated. Sync and transcript purchases work again; reload the dashboard.');
