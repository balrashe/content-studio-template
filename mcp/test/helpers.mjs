import http from 'node:http';

export const CREDS = {CF_AGENT_CLIENT_ID: 'test-id', CF_AGENT_CLIENT_SECRET: 'test-secret-value', AGENT_API_KEY: 'test-key-value'};

/** Local mock of the agent API. `mode` switches failure behaviours; `seen` records requests. */
export async function mockApi(mode = {}) {
 const seen = [];
 const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
   seen.push({method: req.method, url: req.url, headers: req.headers, body});
   const send = (code, obj, extra = {}) => { res.writeHead(code, {'content-type': 'application/json', ...extra}); res.end(JSON.stringify(obj)); };
   if (mode.status === 401) return send(401, {error: 'no'});
   if (mode.status === 302) { res.writeHead(302, {location: 'https://team.cloudflareaccess.com/cdn-cgi/access/login'}); return res.end(); }
   if (mode.status === 429) return send(429, {error: 'slow'}, {'retry-after': '30'});
   if (mode.status === 503) return send(503, {error: 'closed'});
   if (mode.hang) return;
   const u = new URL(req.url, 'http://x');
   if (mode.respond?.[u.pathname] && req.method === 'GET') return send(200, mode.respond[u.pathname]);
   if (u.pathname === '/api/agent/brief') return send(200, {candidates: [{post_id: 'p1'}, {post_id: 'p2'}], days: Number(u.searchParams.get('days'))});
   if (u.pathname === '/api/agent/queue' && req.method === 'POST') return send(200, {ok: true});
   if (u.pathname === '/api/agent/queue') return send(200, {queue: [{post_id: 'p1', status: 'saved'}]});
   if (u.pathname.startsWith('/api/agent/')) return send(200, {items: [1, 2, 3]});
   send(404, {error: 'nope'});
  });
 });
 await new Promise((r) => server.listen(0, '127.0.0.1', r));
 return {url: `http://127.0.0.1:${server.address().port}`, seen, close: () => { server.closeAllConnections?.(); return new Promise((r) => server.close(r)); }};
}
