// GET /api/thumb: one video's picture by post id, called through the real route file on an in-memory D1 (tests/fixtures/post-world.mjs).
// The network is a stub that records every request: nothing here reaches a real CDN, and nothing is bought.
import assert from 'node:assert/strict';
import test, {after, beforeEach, afterEach} from 'node:test';
import {generateKeyPair, exportJWK, SignJWT} from 'jose';
import {routeHarness} from './fixtures/route-harness.mjs';
import {database} from './fixtures/post-world.mjs';

const h = await routeHarness();
after(h.close);
const {env, asDev, route} = h;
const {GET} = await route('thumb');
const {MAX_THUMB_BYTES, fetchThumb, storedThumbUrl} = await h.load('/lib/thumb-fetch.ts');

const realFetch = globalThis.fetch;
const realConsole = {log: console.log, error: console.error, warn: console.warn};
const calls = [];
let reply = () => new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]), {headers: {'content-type': 'image/jpeg'}});
beforeEach(() => {
 for (const k of ['log', 'error', 'warn']) console[k] = () => {};
 calls.length = 0; reply = () => new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]), {headers: {'content-type': 'image/jpeg'}});
 globalThis.fetch = async (url, init) => {calls.push({url: String(url), init}); return reply(String(url));};
});
afterEach(() => {Object.assign(console, realConsole); globalThis.fetch = realFetch;});

const FAR = 'oe=' + Math.floor(Date.now() / 1000 + 86400).toString(16).toUpperCase(); // a link that has not expired yet
const ONEUP = 'https://cdn.oneupapp.io/analytics-thumbnails/tiktok/abc/7708.webp';
const SIGNED = 'https://scontent-iad3-1.cdninstagram.com/v/t51/x.jpg?stp=a&' + FAR + '&oh=00_x';
const EXPIRED = 'https://scontent-iad3-1.cdninstagram.com/v/t51/x.jpg?stp=a&oe=6AFB883A&oh=00_x';
const post = (d, id, raw) => d.sql.prepare('INSERT INTO posts (id,account_id,published_at,url,format_class,payload) VALUES (?,?,?,?,?,?)')
 .run(id, 'a1', '2026-11-01T00:00:00.000Z', 'https://example.com/' + id, 'talking', JSON.stringify({id, raw}));
const world = () => {
 const d = database();
 post(d, 'tiktok:1', {thumbnailUrl: ONEUP});
 post(d, 'instagram:2', {image: {url: SIGNED}});
 post(d, 'instagram:3', {image: {url: EXPIRED}});
 post(d, 'instagram:4', {thumbnailUrl: 'https://evil.example/x.jpg'});
 post(d, 'instagram:5', {caption: 'no picture at all'});
 post(d, 'tiktok:6', {videoMeta: {coverUrl: ONEUP + '?v=6'}});
 d.sql.prepare("INSERT INTO discovered_posts (id,platform,handle,url,published_at,first_seen_at,last_seen_at,observed_at,search_term,search_kind,actor,payload) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
  .run('instagram:77', 'Instagram', 'someone', 'https://www.instagram.com/p/x/', '2026-11-01T00:00:00.000Z', '2026-11-01', '2026-11-01', '2026-11-01', 'ai', 'hashtag', 'a', JSON.stringify({displayUrl: SIGNED}));
 d.sql.prepare('INSERT INTO ugc_posts (id,account_id,published_at,url,thumbnail,observed_at) VALUES (?,?,?,?,?,?)')
  .run('instagram:88', 'u1', '2026-11-01T00:00:00.000Z', 'https://www.instagram.com/p/y/', ONEUP + '?ugc', '2026-11-01');
 return d;
};
const get = (query, headers) => GET(h.dev('/api/thumb' + query, 'GET', undefined, headers));
const owner = () => {const d = world(); asDev(); env.DB = d.db; return d;};

test('a stored picture comes back as an image the browser may keep, fetched with no referrer, no cookies and a browser-like Accept', async () => {
 owner();
 const res = await get('?id=tiktok%3A1');
 assert.equal(res.status, 200);
 assert.equal(res.headers.get('content-type'), 'image/jpeg');
 assert.equal(res.headers.get('cache-control'), 'private, max-age=604800');
 assert.deepEqual([...new Uint8Array(await res.arrayBuffer())], [0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
 assert.equal(calls.length, 1);
 assert.equal(calls[0].url, ONEUP, 'the address is the one in the database');
 const init = calls[0].init;
 assert.equal(init.redirect, 'manual'); assert.equal(init.credentials, undefined, 'a Worker fetch carries no cookies of its own');
 const sent = Object.fromEntries(Object.entries(init.headers).map(([k, v]) => [k.toLowerCase(), v]));
 assert.match(sent.accept, /^image\/avif,image\/webp/); assert.match(sent['user-agent'], /Mozilla/);
 for (const k of ['referer', 'cookie', 'authorization', 'origin']) assert.equal(k in sent, false, k + ' is not sent upstream');
});

test('the route takes an id and nothing else: a url parameter, any other parameter, a repeated id, no id and an over-long id are all 400 and nothing is fetched', async () => {
 owner();
 for (const q of ['?id=tiktok%3A1&url=https%3A%2F%2Fexample.com%2Fx.png', '?url=https%3A%2F%2Fexample.com%2Fx.png', '?id=tiktok%3A1&src=x', '?id=tiktok%3A1&id=instagram%3A2', '?', '?id=', '?id=' + 'x'.repeat(201)]) {
  const res = await get(q);
  assert.equal(res.status, 400, q); assert.equal((await res.json()).code, 'invalid_request');
 }
 assert.equal(calls.length, 0);
});

test('the id decides which stored link is used: a stored post, a discovered video behind discovered: or outside:, and a UGC client post', async () => {
 const d = owner();
 assert.equal(await storedThumbUrl(d.db, 'tiktok:6'), ONEUP + '?v=6', 'TikTok\'s cover key');
 assert.equal(await storedThumbUrl(d.db, 'instagram:2'), SIGNED, 'Instagram\'s image key');
 assert.equal(await storedThumbUrl(d.db, 'discovered:instagram:77'), SIGNED);
 assert.equal(await storedThumbUrl(d.db, 'outside:instagram:77'), SIGNED);
 assert.equal(await storedThumbUrl(d.db, 'instagram:88'), ONEUP + '?ugc');
 assert.equal(await storedThumbUrl(d.db, 'instagram:5'), null, 'a post with no picture');
 assert.equal(await storedThumbUrl(d.db, 'nothing:here'), null);
 const res = await get('?id=outside%3Ainstagram%3A77');
 assert.equal(res.status, 200); assert.equal(calls[0].url, SIGNED);
});

test('an unknown id, a post with no picture and a link off the allowed hosts are 404 and the third never reaches the network', async () => {
 owner();
 for (const [id, code] of [['nothing:here', 'no_thumbnail'], ['instagram:5', 'no_thumbnail'], ['instagram:4', 'not_allowed']]) {
  const res = await get('?id=' + encodeURIComponent(id));
  assert.equal(res.status, 404, id); assert.equal((await res.json()).code, code, id);
 }
 assert.equal(calls.length, 0, 'no request was made for any of them');
});

test('an expired signed link is a quick 404 with no request to the CDN, remembered for ten minutes so a page of placeholders does not ask again', async () => {
 owner();
 const res = await get('?id=instagram%3A3');
 assert.equal(res.status, 404); assert.equal((await res.json()).code, 'expired');
 assert.equal(calls.length, 0);
 assert.equal(res.headers.get('cache-control'), 'private, max-age=600');
});

test('the CDN refusing a dead link (403) is a 404 expired; a timeout or a server error is a 502 that is not remembered', async () => {
 owner();
 reply = () => new Response('URL signature expired', {status: 403, headers: {'content-type': 'text/plain'}});
 const gone = await get('?id=instagram%3A2');
 assert.equal(gone.status, 404); assert.equal((await gone.json()).code, 'expired');
 reply = () => new Response('oops', {status: 500});
 const bad = await get('?id=instagram%3A2');
 assert.equal(bad.status, 502); assert.equal((await bad.json()).code, 'upstream_failed'); assert.equal(bad.headers.get('cache-control'), 'no-store');
 reply = () => {throw new Error('timeout');};
 assert.equal((await get('?id=instagram%3A2')).status, 502);
});

test('only raster image types are relayed: HTML, SVG, JSON and a missing type are refused', async () => {
 owner();
 for (const type of ['text/html', 'image/svg+xml', 'application/json', 'application/octet-stream', '']) {
  reply = () => new Response(new Uint8Array([1, 2, 3]), {headers: type ? {'content-type': type} : {}});
  const res = await get('?id=tiktok%3A1');
  assert.equal(res.status, 502, type); assert.equal((await res.json()).code, 'not_an_image', type);
 }
 for (const type of ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif', 'image/WEBP; charset=x']) {
  reply = () => new Response(new Uint8Array([1, 2, 3]), {headers: {'content-type': type}});
  assert.equal((await get('?id=tiktok%3A1')).status, 200, type);
 }
});

test('the size cap holds whether or not the server says how big the picture is', async () => {
 owner();
 reply = () => new Response(new Uint8Array([1]), {headers: {'content-type': 'image/jpeg', 'content-length': String(MAX_THUMB_BYTES + 1)}});
 assert.equal((await (await get('?id=tiktok%3A1')).json()).code, 'too_large');
 // No Content-Length: the body is counted as it is read and the read stops past the cap.
 let pulled = 0;
 reply = () => new Response(new ReadableStream({pull(c) {pulled += 1; c.enqueue(new Uint8Array(512 * 1024)); if (pulled > 20) c.close();}}), {headers: {'content-type': 'image/jpeg'}});
 const big = await get('?id=tiktok%3A1');
 assert.equal(big.status, 502); assert.equal((await big.json()).code, 'too_large');
 assert.ok(pulled <= 6, 'stopped reading at the cap, not at the end of the stream: ' + pulled);
 reply = () => new Response(new Uint8Array(MAX_THUMB_BYTES), {headers: {'content-type': 'image/jpeg'}});
 assert.equal((await get('?id=tiktok%3A1')).status, 200, 'exactly the cap is fine');
 reply = () => new Response(new Uint8Array(0), {headers: {'content-type': 'image/jpeg'}});
 assert.equal((await get('?id=tiktok%3A1')).status, 502, 'an empty body is not a picture');
});

test('a redirect is never followed, so an allowed host cannot send the Worker elsewhere', async () => {
 owner();
 reply = () => new Response(null, {status: 302, headers: {location: 'https://evil.example/x.jpg'}});
 const res = await get('?id=tiktok%3A1');
 assert.equal(res.status, 502); assert.equal(calls.length, 1, 'the redirect target was not requested');
});

test('owner only: no Access token, the ingest bearer or another signed-in person is refused before the database or the network is touched', async () => {
 const {privateKey, publicKey} = await generateKeyPair('RS256'); const jwk = {...await exportJWK(publicKey), kid: 'k1', alg: 'RS256'};
 const access = {APP_ENV: 'production', ACCESS_TEAM_DOMAIN: 'https://studio-test.cloudflareaccess.com', ACCESS_AUD: 'studio', OWNER_EMAIL: 'owner@example.com', INGEST_TOKEN: 'ingest-token-1234567890'};
 const sign = email => new SignJWT({email}).setProtectedHeader({alg: 'RS256', kid: 'k1'}).setIssuer(access.ACCESS_TEAM_DOMAIN).setAudience(access.ACCESS_AUD).setSubject('s').setIssuedAt().setExpirationTime('5m').sign(privateKey);
 globalThis.fetch = async (url, init) => {
  if (String(url) === access.ACCESS_TEAM_DOMAIN + '/cdn-cgi/access/certs') return Response.json({keys: [jwk]});
  calls.push({url: String(url), init}); return reply(String(url));
 };
 for (const k of Object.keys(env)) delete env[k];
 const touched = [];
 Object.assign(env, access, {DB: {prepare(q) {touched.push(q); throw new Error('must not be read');}}});
 const ask = headers => GET(new Request('https://studio.example.com/api/thumb?id=tiktok%3A1', {headers}));
 for (const [headers, status] of [[{}, 401], [{authorization: 'Bearer ' + access.INGEST_TOKEN}, 401], [{'cf-access-jwt-assertion': await sign('someone@example.com')}, 403]]) assert.equal((await ask(headers)).status, status);
 assert.deepEqual(touched, []); assert.equal(calls.length, 0);
 env.DB = world().db;
 assert.equal((await ask({'cf-access-jwt-assertion': await sign(access.OWNER_EMAIL)})).status, 200);
});

test('fetchThumb refuses an off-list host and an expired link itself, so a caller cannot skip the checks', async () => {
 assert.equal((await fetchThumb('https://evil.example/x.jpg', async () => {throw new Error('must not fetch');})).code, 'not_allowed');
 assert.equal((await fetchThumb(EXPIRED, async () => {throw new Error('must not fetch');})).code, 'expired');
 assert.equal((await fetchThumb(EXPIRED, async () => new Response(new Uint8Array([1]), {headers: {'content-type': 'image/png'}}), 0x6AFB883A * 1000 - 5000)).ok, true, 'a clock before the expiry is fine');
});

test('Hot now viral videos: a stored post gets its picture link in one lookup, a discovered row carries its own, a YouTube video and a post without a picture get none', async () => {
 const d = owner();
 const {viralThumbnails, viralVideos} = await h.load('/lib/hot-now.ts');
 const now = new Date('2026-11-07T16:00:00.000Z');
 const base = {kind: 'competitor', creator: 'c', title: 't', url: null, views: 5, published_at: '2026-11-07T10:00:00.000Z', age_hours: 6, per_hour: 1, fit: null, theme: null, thumbnail: null};
 const viral = [{...base, id: 'tiktok:1', platform: 'TikTok'}, {...base, id: 'instagram:5', platform: 'Instagram'}, {...base, id: 'youtube:aaaaBBBB111', platform: 'YouTube', kind: 'youtube'}, {...base, id: 'discovered:instagram:77', platform: 'Instagram', kind: 'discovered', thumbnail: SIGNED}];
 const before = d.counter.statements.length;
 const out = await viralThumbnails(d.db, viral);
 assert.deepEqual(out.map(v => v.thumbnail), [ONEUP, null, null, SIGNED]);
 assert.equal(d.counter.statements.length - before, 1, 'one statement for all of them');
 const none = d.counter.statements.length;
 assert.equal((await viralThumbnails(d.db, [viral[2]])).length, 1);
 assert.equal(d.counter.statements.length, none, 'a list with no stored post makes no statement');
 const found = viralVideos({posts: [], discovered: [{id: 'instagram:77', platform: 'Instagram', handle: 'h', url: 'u', published_at: '2026-11-07T10:00:00.000Z', observed_at: '2026-11-07T15:00:00.000Z', views: 500000, caption: 'c', sponsored: 0, thumb: SIGNED}], youtube: []}, now, 168, 0);
 assert.equal(found[0].thumbnail, SIGNED); assert.equal(found[0].id, 'discovered:instagram:77');
 const down = {prepare() {throw new Error('db down');}};
 await assert.rejects(viralThumbnails(down, [viral[0]]), /db down/, 'a statement that cannot even be prepared is the route\'s own error, never a wrong picture');
});

// ---- an Instagram post whose stored link has died is given one more try from its own public page

const {pageCoverUrl, storedPageUrl, instagramPageUrl} = await h.load('/lib/thumb-fetch.ts');
const FRESH = 'https://scontent-ord5-2.cdninstagram.com/v/t51.82787-15/900_n.jpg?stp=cmp1&_nc_cat=105&' + FAR + '&oh=00_fresh';
const pageHtml = (image, order = 'property-first') => '<!DOCTYPE html><html><head><meta name="bingbot" content="noarchive" />' + (order === 'property-first'
 ? `<meta property="og:image" content="${image.replaceAll('&', '&amp;')}" />` : `<meta content="${image.replaceAll('&', '&amp;')}" property="og:image" />`) + '</head><body>' + 'x'.repeat(50) + '</body></html>';
const page = code => 'https://www.instagram.com/p/' + code + '/';
const igPost = (d, id, link, url) => d.sql.prepare('INSERT INTO posts (id,account_id,published_at,url,format_class,payload) VALUES (?,?,?,?,?,?)')
 .run(id, 'a1', '2026-11-01T00:00:00.000Z', url, 'talking', JSON.stringify({id, raw: {image: {url: link}}}));
/** One reply for the post page, one for the picture: the stub tells them apart by address. */
const serve = ({html, htmlStatus = 200, image = () => new Response(new Uint8Array([0xff, 0xd8, 0xff, 7, 7]), {headers: {'content-type': 'image/jpeg'}})}) => {
 reply = u => u.startsWith('https://www.instagram.com/') ? new Response(html, {status: htmlStatus, headers: {'content-type': 'text/html'}}) : u === FRESH ? image() : new Response('no', {status: 403});
};

test('a dead Instagram link is replaced by the fresh cover from the post\'s own page, fetched with no referrer or cookies and without following a redirect', async () => {
 const d = owner(); igPost(d, 'instagram:p1', EXPIRED, page('AAA111'));
 serve({html: pageHtml(FRESH)});
 const res = await get('?id=instagram%3Ap1');
 assert.equal(res.status, 200); assert.equal(res.headers.get('content-type'), 'image/jpeg');
 assert.deepEqual([...new Uint8Array(await res.arrayBuffer())], [0xff, 0xd8, 0xff, 7, 7]);
 assert.deepEqual(calls.map(c => c.url), [page('AAA111'), FRESH], 'the stored link was dead so it was never requested; the page, then the fresh cover');
 for (const c of calls) {
  assert.equal(c.init.redirect, 'manual');
  const sent = Object.fromEntries(Object.entries(c.init.headers).map(([k, v]) => [k.toLowerCase(), v]));
  for (const k of ['referer', 'cookie', 'authorization', 'origin']) assert.equal(k in sent, false, k);
 }
});

test('a stored link the CDN refuses (403 signature expired) gets the same second chance, the cover link may come first in the tag, and a good stored link never asks the page', async () => {
 const d = owner(); igPost(d, 'instagram:p2', SIGNED, page('BBB222')); igPost(d, 'instagram:p3', SIGNED, page('CCC333'));
 reply = u => u === SIGNED ? new Response('URL signature expired', {status: 403}) : u.startsWith('https://www.instagram.com/') ? new Response(pageHtml(FRESH, 'content-first')) : new Response(new Uint8Array([0xff, 0xd8, 1]), {headers: {'content-type': 'image/jpeg'}});
 assert.equal((await get('?id=instagram%3Ap2')).status, 200);
 assert.deepEqual(calls.map(c => c.url), [SIGNED, page('BBB222'), FRESH]);
 calls.length = 0; reply = () => new Response(new Uint8Array([0xff, 0xd8, 1]), {headers: {'content-type': 'image/jpeg'}});
 assert.equal((await get('?id=instagram%3Ap3')).status, 200);
 assert.deepEqual(calls.map(c => c.url), [SIGNED], 'the page is not read while the stored link works');
});

test('no usable cover on the page (a login wall, a block, the Instagram logo, an off-list host, an already dead link) leaves the 404 it always was, and the page is not asked again for an hour', async () => {
 const d = owner();
 const cases = {
  wall: {html: '<html><head><title>Login</title></head></html>'},
  blocked: {html: pageHtml(FRESH), htmlStatus: 429},
  logo: {html: pageHtml('https://static.cdninstagram.com/rsrc.php/yr/r/logo.png')},
  elsewhere: {html: pageHtml('https://evil.example/v/x.jpg')},
  dead: {html: pageHtml(EXPIRED)},
  notimage: {html: pageHtml(FRESH), image: () => new Response('<html>', {headers: {'content-type': 'text/html'}})}
 };
 for (const [name, c] of Object.entries(cases)) {
  igPost(d, 'instagram:' + name, EXPIRED, page(name));
  serve(c); calls.length = 0;
  const res = await get('?id=instagram%3A' + name);
  assert.equal(res.status, 404, name); assert.equal((await res.json()).code, 'expired', name);
  assert.ok(calls.every(x => x.url === page(name) || x.url === FRESH), name + ' made no other request');
  calls.length = 0;
  assert.equal((await get('?id=instagram%3A' + name)).status, 404, name); assert.equal(calls.length, 0, name + ': remembered, so the page is not asked again');
 }
});

test('only Instagram posts are retried from a page: an expired TikTok or Facebook link makes no page request, and nor does a post link that is not an Instagram post page', async () => {
 const d = owner();
 d.sql.prepare('INSERT INTO posts (id,account_id,published_at,url,format_class,payload) VALUES (?,?,?,?,?,?)').run('tiktok:ex', 'a1', '2026-11-01T00:00:00.000Z', 'https://www.tiktok.com/@a/video/1', 'talking', JSON.stringify({id: 'tiktok:ex', raw: {videoMeta: {coverUrl: 'https://p16-sign.tiktokcdn-us.com/a~tplv.image?x-expires=1700000000&x-signature=z'}}}));
 igPost(d, 'instagram:odd', EXPIRED, 'https://example.com/p/AAA/');
 igPost(d, 'instagram:profile', EXPIRED, 'https://www.instagram.com/someone/');
 serve({html: pageHtml(FRESH)});
 for (const id of ['tiktok:ex', 'instagram:odd', 'instagram:profile']) assert.equal((await get('?id=' + encodeURIComponent(id))).status, 404, id);
 assert.equal(calls.length, 0);
 assert.equal(instagramPageUrl('https://www.instagram.com/reel/AAA_-1/'), 'https://www.instagram.com/reel/AAA_-1/');
 assert.equal(instagramPageUrl('https://www.instagram.com/someone/reel/AAA/'), 'https://www.instagram.com/someone/reel/AAA/');
 for (const bad of ['http://www.instagram.com/p/AAA/', 'https://www.instagram.com.evil.example/p/AAA/', 'https://evil.example/https://www.instagram.com/p/AAA/', 'https://www.instagram.com/p/AAA/#x y', null, 5]) assert.equal(instagramPageUrl(bad), null, String(bad));
});

test('a discovered Decode video and a UGC post find their page by the same ids the picture is found by', async () => {
 const d = owner();
 d.sql.prepare("INSERT INTO discovered_posts (id,platform,handle,url,published_at,first_seen_at,last_seen_at,observed_at,search_term,search_kind,actor,payload) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
  .run('instagram:dd', 'Instagram', 'who', page('DDD444'), '2026-11-01T00:00:00.000Z', '2026-11-01', '2026-11-01', '2026-11-01', 'ai', 'finder', 'a', JSON.stringify({displayUrl: EXPIRED}));
 assert.equal(await storedPageUrl(d.db, 'outside:instagram:dd'), page('DDD444'));
 assert.equal(await storedPageUrl(d.db, 'discovered:instagram:dd'), page('DDD444'));
 assert.equal(await storedPageUrl(d.db, 'instagram:88'), 'https://www.instagram.com/p/y/', 'a UGC client post');
 assert.equal(await storedPageUrl(d.db, 'instagram:2'), null, 'a link that is not an Instagram page');
 assert.equal(await storedPageUrl(d.db, 'nothing:here'), null);
 serve({html: pageHtml(FRESH)});
 const res = await get('?id=outside%3Ainstagram%3Add');
 assert.equal(res.status, 200); assert.deepEqual(calls.map(c => c.url), [page('DDD444'), FRESH]);
});

test('at most three page lookups run at once; the rest answer a 502 that is not remembered, and are retried on the next render', async () => {
 const d = owner(); const ids = [1, 2, 3, 4].map(n => 'instagram:busy' + n);
 ids.forEach((id, n) => igPost(d, id, EXPIRED, page('BUSY' + n)));
 const gates = []; reply = u => u.startsWith('https://www.instagram.com/') ? new Promise(r => gates.push(() => r(new Response(pageHtml(FRESH))))) : new Response(new Uint8Array([0xff, 0xd8, 1]), {headers: {'content-type': 'image/jpeg'}});
 globalThis.fetch = async (url, init) => {calls.push({url: String(url), init}); return reply(String(url));};
 const first = ids.slice(0, 3).map(id => get('?id=' + encodeURIComponent(id)));
 await new Promise(r => setTimeout(r, 30));
 assert.equal(gates.length, 3, 'three lookups are in flight');
 const fourth = await get('?id=' + encodeURIComponent(ids[3]));
 assert.equal(fourth.status, 502); assert.equal((await fourth.json()).code, 'busy'); assert.equal(fourth.headers.get('cache-control'), 'no-store');
 gates.forEach(g => g());
 for (const r of await Promise.all(first)) assert.equal(r.status, 200);
 const retry = get('?id=' + encodeURIComponent(ids[3]));
 await new Promise(r => setTimeout(r, 30));
 gates.at(-1)();
 assert.equal((await retry).status, 200, 'once the others are done the fourth gets its turn');
});

test('pageCoverUrl reads only the head of the page, stops as soon as it has the tag, and never follows a redirect or reads a page that is not an Instagram post', async () => {
 let pulled = 0;
 const stream = new ReadableStream({pull(c) {pulled += 1; c.enqueue(new TextEncoder().encode(pulled === 1 ? pageHtml(FRESH).slice(0, -20) : 'y'.repeat(100000))); if (pulled > 30) c.close();}});
 assert.equal(await pageCoverUrl(page('EEE555'), async () => new Response(stream, {status: 200})), FRESH);
 assert.ok(pulled <= 2, 'stopped reading once the tag was found: ' + pulled);
 pulled = 0;
 const endless = new ReadableStream({pull(c) {pulled += 1; c.enqueue(new TextEncoder().encode('z'.repeat(100000))); if (pulled > 50) c.close();}});
 assert.equal(await pageCoverUrl(page('FFF666'), async () => new Response(endless, {status: 200})), null);
 assert.ok(pulled <= 5, 'gave up at the byte limit: ' + pulled);
 assert.equal(await pageCoverUrl(page('GGG777'), async () => new Response(null, {status: 302, headers: {location: 'https://evil.example/'}})), null);
 assert.equal(await pageCoverUrl('https://example.com/p/AAA/', async () => {throw new Error('must not fetch');}), null);
 assert.equal(await pageCoverUrl(page('HHH888'), async () => {throw new Error('offline');}), null, 'a network failure is a miss, never a throw');
 assert.equal(await pageCoverUrl(page('III999'), async () => new Response(pageHtml(EXPIRED)), 0x6AFB883A * 1000 - 5000), EXPIRED, 'a clock before the expiry accepts the link');
});
