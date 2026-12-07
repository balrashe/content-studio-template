// Creates the Cloudflare Access configuration for the hosted Worker, over the API.
//
// Written from the Access API contract and not exercised against a live account by the template
// authors, so read the output and check the result in the Zero Trust dashboard. Note that
// GET /access/apps answers success:true with an empty list for a token without Access scope, so a
// clean read does NOT mean writes will work.
//
// To run it, create an API token at https://dash.cloudflare.com/profile/api-tokens with
// "Access: Apps and Policies: Edit", "Access: Service Tokens: Edit" and
// "Access: Organizations, IdPs, and Groups: Edit" on this account, then:
//   CLOUDFLARE_ACCOUNT_ID=... CLOUDFLARE_API_TOKEN=... node scripts/access-setup.mjs
//
// Add --agent-only to touch nothing but the read-only agent entrance (the 'Content Studio agent'
// service token and the 'Content Studio agent' app). It skips the identity provider and the
// owner apps entirely, so it cannot disturb the owner sign-in. It only needs the first two
// permissions above.
//
// The script is idempotent: it reuses an identity provider, application or service token that
// already carries the expected name rather than creating a second one.
import {readFileSync, writeFileSync, appendFileSync, existsSync} from 'node:fs';

const ACCOUNT = process.env.CLOUDFLARE_ACCOUNT_ID;
const TOKEN = process.env.CLOUDFLARE_API_TOKEN;
if (!ACCOUNT) throw new Error('CLOUDFLARE_ACCOUNT_ID is required (Cloudflare dashboard, Workers & Pages, right sidebar).');
if (!TOKEN) throw new Error('CLOUDFLARE_API_TOKEN is required. See the header of this file for the permissions it needs.');

const AGENT_ONLY = process.argv.includes('--agent-only');

const config = JSON.parse(readFileSync('wrangler.jsonc', 'utf8'));
const OWNER = config.vars.OWNER_EMAIL;
const WORKER = config.name;

async function api(method, path, body) {
  const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}${path}`, {
    method,
    headers: {authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json'},
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const payload = await res.json();
  if (!payload.success) {
    const detail = (payload.errors || []).map((e) => `${e.code} ${e.message || e.error}`).join('; ');
    throw new Error(`${method} ${path} failed: ${detail || res.status}`);
  }
  return payload.result;
}

const subdomain = (await api('GET', '/workers/subdomain')).subdomain;
const HOST = `${WORKER}.${subdomain}.workers.dev`;
console.log(`Configuring Access for ${HOST}${AGENT_ONLY ? ' (agent entrance only)' : ''}`);

const apps = await api('GET', '/access/apps');
const byName = (name) => apps.find((a) => a.name === name);

async function ensurePolicy(appId, policy) {
  const existing = await api('GET', `/access/apps/${appId}/policies`);
  if (existing.some((p) => p.name === policy.name)) {console.log(`Policy exists: ${policy.name}`); return;}
  await api('POST', `/access/apps/${appId}/policies`, policy);
  console.log(`Policy created: ${policy.name}`);
}

// A freshly created service token's secret is returned once, so it goes straight into the
// gitignored .env.local. This refuses to create that file: a secret must never land in a new file
// that nothing has told git to ignore.

let main = null;
let issued = null;

if (!AGENT_ONLY) {
  // A one-time PIN provider lets the owner sign in with an emailed code, with no external IdP.
  const providers = await api('GET', '/access/identity_providers');
  let otp = providers.find((p) => p.type === 'onetimepin');
  if (!otp) otp = await api('POST', '/access/identity_providers', {name: 'One-time PIN', type: 'onetimepin', config: {}});
  console.log(`Identity provider: one-time PIN (${otp.id})`);

  const ensureApp = async (name, extra) => {
    const existing = byName(name);
    if (existing) {console.log(`Application exists: ${name}`); return existing;}
    return api('POST', '/access/apps', {
      name,
      type: 'self_hosted',
      session_duration: '24h',
      allowed_idps: [otp.id],
      auto_redirect_to_identity: true,
      app_launcher_visible: false,
      http_only_cookie_attribute: true,
      ...extra,
    });
  };

  // The owner-facing application covers the whole hostname. Its AUD is what the Worker verifies.
  main = await ensureApp('Content Studio', {domain: HOST});
  await ensurePolicy(main.id, {
    name: 'Owner only',
    decision: 'allow',
    precedence: 1,
    include: [{email: {email: OWNER}}],
  });

  // A service token lets a machine reach the ingest routes without a browser identity.
  const tokens = await api('GET', '/access/service_tokens');
  let service = tokens.find((t) => t.name === 'Content Studio machine ingest');
  if (!service) {
    service = await api('POST', '/access/service_tokens', {name: 'Content Studio machine ingest', duration: '8760h'});
    issued = {id: service.client_id, secret: service.client_secret};
  }
  console.log(`Service token: Content Studio machine ingest (${service.id})`);

  // The ingest application deliberately carries BOTH policies. The dashboard's Import and Sync
  // buttons call these two paths from your browser, so an identity policy has to stay
  // alongside the service-token one or those buttons break.
  const ingest = await ensureApp('Content Studio ingest', {
    destinations: [
      {type: 'public', uri: `${HOST}/api/import`},
      {type: 'public', uri: `${HOST}/api/sync`},
    ],
  });
  await ensurePolicy(ingest.id, {
    name: 'Machine ingest',
    decision: 'non_identity',
    precedence: 1,
    include: [{service_token: {token_id: service.id}}],
  });
  await ensurePolicy(ingest.id, {
    name: 'Owner only',
    decision: 'allow',
    precedence: 2,
    include: [{email: {email: OWNER}}],
  });

  // The Worker verifies this AUD on every request; an empty value makes it fail closed with 503.
  const aud = main.aud;
  if (!aud) throw new Error('The application was created but returned no AUD tag. Re-read it before deploying.');
  writeFileSync('wrangler.jsonc', readFileSync('wrangler.jsonc', 'utf8').replace(/"ACCESS_AUD":\s*"[^"]*"/, `"ACCESS_AUD": "${aud}"`));
  console.log('ACCESS_AUD written to wrangler.jsonc.');

  if (issued && existsSync('.env.local')) {
    // .env.local is gitignored. The client secret is shown by the API exactly once, so it is
    // stored rather than printed; only the names are echoed.
    appendFileSync('.env.local', `\n# Access service token for machine ingest, created ${new Date().toISOString().slice(0, 10)}.\nCF_ACCESS_CLIENT_ID=${issued.id}\nCF_ACCESS_CLIENT_SECRET=${issued.secret}\n`);
    console.log('Service token credentials appended to .env.local as CF_ACCESS_CLIENT_ID and CF_ACCESS_CLIENT_SECRET.');
  }
}

// --- Agent entrance -------------------------------------------------------------------------
// A separate, read-only door for an AI agent on /api/agent/* only. It never edits the owner app
// or its 'Owner only' policy. The destination is the longest-path match, so Cloudflare evaluates
// this app (service token only) for those paths and the owner app for everything else.
const AGENT_TOKEN_NAME = 'Content Studio agent';
const tokens = await api('GET', '/access/service_tokens');
let agentToken = tokens.find((t) => t.name === AGENT_TOKEN_NAME);
let agentIssued = null;
if (!agentToken) {
  // Checked BEFORE creating the token: the secret is returned once, so there must be somewhere safe to put it.
  if (!existsSync('.env.local')) throw new Error('.env.local does not exist, so the new agent token secret would have nowhere safe to go. Create .env.local (gitignored) first, then re-run.');
  agentToken = await api('POST', '/access/service_tokens', {name: AGENT_TOKEN_NAME, duration: 'forever'});
  agentIssued = {id: agentToken.client_id, secret: agentToken.client_secret};
  // Written immediately so a later failure cannot lose the only copy of the secret.
  appendFileSync('.env.local', `\n# Access service token for the agent, created ${new Date().toISOString().slice(0, 10)}.\nCF_AGENT_CLIENT_ID=${agentIssued.id}\nCF_AGENT_CLIENT_SECRET=${agentIssued.secret}\n`);
  console.log(`Service token created: ${AGENT_TOKEN_NAME} (${agentToken.id})`);
  console.log('Credentials appended to .env.local as CF_AGENT_CLIENT_ID and CF_AGENT_CLIENT_SECRET (secret not printed).');
} else {
  console.log(`Service token exists: ${AGENT_TOKEN_NAME} (${agentToken.id})`);
  console.log('Its client secret cannot be retrieved. If .env.local lacks CF_AGENT_CLIENT_SECRET, rotate it in the dashboard: Zero Trust > Access > Service Auth > Service Tokens > your_handle grok agent > Refresh.');
}

let agentApp = byName('Content Studio agent');
if (agentApp) console.log('Application exists: Content Studio agent');
else {
  // Service Auth only: no allowed_idps and no redirect to an identity provider, so an
  // unauthenticated caller gets a plain 403 instead of a login page.
  agentApp = await api('POST', '/access/apps', {
    name: 'Content Studio agent',
    type: 'self_hosted',
    session_duration: '24h',
    auto_redirect_to_identity: false,
    app_launcher_visible: false,
    http_only_cookie_attribute: true,
    destinations: [{type: 'public', uri: `${HOST}/api/agent/*`}],
  });
  console.log('Application created: Content Studio agent');
}
await ensurePolicy(agentApp.id, {
  name: 'Agent service token',
  decision: 'non_identity',
  precedence: 1,
  include: [{service_token: {token_id: agentToken.id}}],
});

if (!agentApp.aud) throw new Error('The agent application returned no AUD tag. Re-read it in the dashboard before deploying.');
const agentClientId = agentIssued ? agentIssued.id : agentToken.client_id;
console.log(`\nAgent AUD tag:        ${agentApp.aud}`);
console.log(`Agent client id:      ${agentClientId || '(not returned for an existing token; copy it from the dashboard or CF_AGENT_CLIENT_ID in .env.local)'}`);
console.log('Put both in wrangler.jsonc vars as AGENT_ACCESS_AUD and AGENT_CLIENT_ID, then run npm run deploy.');

console.log(AGENT_ONLY
  ? '\nDone (agent only). Next: add the two vars above, npm run deploy, then npm run deploy:secrets.'
  : `\nDone. Next: npm run deploy, then npm run deploy:secrets.\nSign in at https://${HOST} as ${OWNER}.`);
