// Thin fetch client for the Content Studio agent API. Header values are never logged or put in errors.
export const DEFAULT_URL = 'https://your-worker.your-subdomain.workers.dev';
export const REQUIRED_ENV = ['CF_AGENT_CLIENT_ID', 'CF_AGENT_CLIENT_SECRET', 'AGENT_API_KEY'];

export class AgentError extends Error {
 constructor(message, {status = 0, code = 'error', retryAfter = null, cfCode = null, transient = false, preSend = false} = {}) {
  super(message);
  this.name = 'AgentError';
  this.status = status;
  this.code = code;
  this.retryAfter = retryAfter;
  this.cfCode = cfCode;
  this.transient = transient;
  this.preSend = preSend;
 }
}

/** Names (never values) of required env vars that are unset or empty. */
export function missingEnv(env = process.env) {
 return REQUIRED_ENV.filter((k) => !env[k] || !String(env[k]).trim());
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Errors raised before any bytes could reach the server, so even a write is safe to resend.
const PRE_SEND = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN']);
const MAX_RETRY_AFTER_S = 5;

/** Cloudflare edge/Worker errors are plain text `error code: 1102`, or JSON with `cloudflare_error` and
 *  `error_code` when the request asks for application/json. Neither is the app's own `{error}` JSON. */
export function cloudflareCode(text, data = null) {
 if (data && data.cloudflare_error === true && data.error_code !== undefined) return String(data.error_code);
 const m = /^\s*error code:\s*(\d{3,5})\b/i.exec(text || '');
 return m ? m[1] : null;
}

function cloudflareError(status, cf) {
 if (cf === '1102') return new AgentError(`Cloudflare error 1102 (HTTP ${status}): the Worker exceeded its CPU or memory limit. Usually transient; retry in a moment.`, {status, code: 'worker_limit', cfCode: cf, transient: true});
 return new AgentError(`Cloudflare error ${cf} (HTTP ${status}) from the edge, not the app.`, {status, code: 'cloudflare', cfCode: cf, transient: status === 502 || status === 504});
}

function serverError(status, text, data) {
 const cf = cloudflareCode(text, data);
 if (cf) return cloudflareError(status, cf);
 if (status === 503 && data && typeof data.error === 'string') return new AgentError('Agent access not configured (503): the Worker key is unset or the kill switch is on.', {status, code: 'not_configured'});
 const detail = data && typeof data.error === 'string' ? data.error : String(text || '').slice(0, 200).replace(/\s+/g, ' ').trim();
 return new AgentError(`Server error (${status})${detail ? `: ${detail}` : ''}`, {status, code: 'http', transient: status === 502 || status === 504});
}

export function createClient({env = process.env, fetchImpl = globalThis.fetch, timeoutMs = 20000, retries = 2, backoffMs = [500, 1500], sleepImpl = sleep} = {}) {
 const missing = missingEnv(env);
 if (missing.length) {
  throw new AgentError(`Missing environment variables: ${missing.join(', ')}. Set them before starting (see docs/MCP.md).`, {code: 'config'});
 }
 const base = String(env.STUDIO_URL || DEFAULT_URL).replace(/\/+$/, '');
 const headers = {
  'CF-Access-Client-Id': env.CF_AGENT_CLIENT_ID.trim(),
  'CF-Access-Client-Secret': env.CF_AGENT_CLIENT_SECRET.trim(),
  'x-studio-agent-key': env.AGENT_API_KEY.trim(),
  accept: 'application/json',
 };

 async function attempt(method, path, {query, body}) {
  const url = new URL(`${base}/api/agent/${path.replace(/^\/+/, '')}`);
  for (const [k, v] of Object.entries(query || {})) if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
  const init = {method, headers: {...headers}, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs)};
  if (body !== undefined) {
   init.headers['content-type'] = 'application/json';
   init.body = JSON.stringify(body);
  }
  let res;
  try {
   res = await fetchImpl(url, init);
  } catch (e) {
   const timedOut = e?.name === 'TimeoutError' || e?.name === 'AbortError';
   const sysCode = e?.cause?.code;
   throw new AgentError(timedOut ? `Request timed out after ${timeoutMs / 1000}s.` : `Network error reaching ${url.host}: ${sysCode || e?.message || 'unknown'}.`, {code: timedOut ? 'timeout' : 'network', transient: true, preSend: PRE_SEND.has(sysCode)});
  }
  const status = res.status;
  const location = res.headers.get('location') || '';
  if (status === 401) throw new AgentError('Unauthorized (401): check the three credentials (CF_AGENT_CLIENT_ID, CF_AGENT_CLIENT_SECRET, AGENT_API_KEY).', {status, code: 'unauthorized'});
  if ((status >= 300 && status < 400) || /cloudflareaccess\.com/i.test(location)) {
   throw new AgentError('Cloudflare Access did not accept the service token (redirected to sign-in). Check CF_AGENT_CLIENT_ID and CF_AGENT_CLIENT_SECRET and that the Access policy allows the token.', {status, code: 'access'});
  }
  if (status === 429) {
   const retryAfter = res.headers.get('retry-after');
   throw new AgentError(`Rate limited (429).${retryAfter ? ` Retry after ${retryAfter}s.` : ' Wait a minute and retry.'}`, {status, code: 'rate_limited', retryAfter, transient: true});
  }
  const text = await res.text();
  let data;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  if (status >= 500) throw serverError(status, text, data);
  if (status === 403) {
   const cf = cloudflareCode(text, data);
   if (cf) throw cloudflareError(403, cf);
   throw new AgentError('Forbidden (403): the request was refused. If this was a write, agent writes may be turned off (AGENT_WRITE_ENABLED); otherwise check the Access service token.', {status, code: 'forbidden'});
  }
  if (!res.ok) {
   const detail = data && typeof data.error === 'string' ? data.error : text.slice(0, 200).replace(/\s+/g, ' ');
   throw new AgentError(`Request failed (${status})${detail ? `: ${detail}` : ''}`, {status, code: 'http'});
  }
  if (data === null) throw new AgentError('The API returned a non-JSON response.', {status, code: 'bad_response'});
  return data;
 }

 // Reads retry transient failures (1102, 502, 504, network, small-Retry-After 429). Writes retry only
 // on connection errors that happen before the request is sent, so a row is never added twice.
 async function request(method, path, opts = {}) {
  for (let n = 0; ; n++) {
   try {
    return await attempt(method, path, opts);
   } catch (e) {
    if (!(e instanceof AgentError) || !e.transient || n >= retries) throw e;
    if (method !== 'GET' && !e.preSend) throw e;
    let wait = backoffMs[Math.min(n, backoffMs.length - 1)] ?? 0;
    if (e.code === 'rate_limited' && e.retryAfter !== null) {
     const s = Number(e.retryAfter);
     if (Number.isFinite(s)) { if (s > MAX_RETRY_AFTER_S) throw e; wait = Math.max(wait, s * 1000); }
    }
    await sleepImpl(wait);
   }
  }
 }

 return {
  base,
  get: (path, query) => request('GET', path, {query}),
  post: (path, body) => request('POST', path, {body}),
 };
}
