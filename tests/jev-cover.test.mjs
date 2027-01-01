// Cover labels (lib/jev-cover.ts): Jev reads each discovered video's cover picture. Every Jev call and every picture download is
// mocked, so nothing leaves this file and nothing is charged: the request shape, the size limits, the per-tick cap, the failure
// memory, the off switch, the stored rows and what /api/decode returns are all checked against fakes.
import assert from 'node:assert/strict';
import test, {after, afterEach} from 'node:test';
import {registerHooks} from 'node:module';
import {existsSync, readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

registerHooks({resolve(specifier, context, next) {
 if (specifier.startsWith('.')) {const url = new URL(specifier, context.parentURL); if (existsSync(fileURLToPath(url) + '.ts')) return next(url.href + '.ts', context);}
 return next(specifier, context);
}, load(url, context, next) {
 if (url.endsWith('.json') && url.includes('/config/')) return {format: 'module', source: 'export default ' + readFileSync(new URL(url), 'utf8'), shortCircuit: true};
 return next(url, context);
}});

const C = await import('../lib/jev-cover.ts');
const V = await import('../lib/cover-view.ts');
const O = await import('../lib/decode-outside.ts');
const {database} = await import('./fixtures/post-world.mjs');
const {routeHarness} = await import('./fixtures/route-harness.mjs');

const h = await routeHarness();
after(h.close);
const realFetch = globalThis.fetch;
afterEach(() => {globalThis.fetch = realFetch;});
const blocked = async url => {throw new Error('a request left the process: ' + url);};

/* ---------------------------------------------------------------- fakes */

const NOW = new Date('2026-11-25T15:00:00.000Z');
const KEY = 'test-typesafe-key';
const ON = {TYPESAFE_API_KEY: KEY, JEV_COVERS_ENABLED: '1'};

/** A PNG header with the given size: signature, IHDR length and type, width, height, padding. All the guard reads. */
function png(width, height) {
 const b = new Uint8Array(64);
 b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
 const v = new DataView(b.buffer); v.setUint32(16, width); v.setUint32(20, height);
 return b;
}
/** A JPEG start: SOI, then a baseline frame header carrying the size. */
function jpeg(width, height) {
 const b = new Uint8Array(40);
 b.set([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 255, width >> 8, width & 255, 3]);
 return b;
}
const reply = (bytes, type = 'image/png') => new Response(bytes, {status: 200, headers: {'content-type': type}});

/** The picture CDN: every cover is `size` unless `by(url)` says otherwise. */
function pictures({size = [720, 1280], by = null} = {}) {
 const calls = [];
 const fetcher = async url => {
  calls.push(String(url));
  const r = by ? by(String(url)) : null;
  return r ?? reply(png(size[0], size[1]));
 };
 return {fetcher, calls};
}

const answers = (o = {}) => ({
 cover_format: {type: 'choice', choice: o.format ?? 'talking_head', confidence: 0.9, probabilities: {talking_head: 0.9, screen_recording: 0.02, text_only: 0.02, faceless_broll: 0.03, product_demo: 0.02, other: 0.01, ...(o.probs ?? {})}},
 has_face: {type: 'noul', noul: o.face ?? 0.95, confidence: 0.9},
 has_hook_text: {type: 'noul', noul: o.text ?? 0.2, confidence: 0.8},
 cover_clarity: {type: 'score', score: o.clarity ?? 2.4, confidence: 0.7, legend: {}, probabilities: {0: 0, 1: 0.1, 2: 0.5, 3: 0.4}},
 face_box: {type: 'box', box: o.box ?? {top: 0.1, bottom: 0.5, left: 0.3, right: 0.7}, confidence: 0.8}
});
/** A fake TypeSafe. `status` 200 answers with `answer(requestBody, callNumber)` (default: a talking head); anything else is that HTTP status. */
function jev({status = 200, tokens = 412, answer = () => answers()} = {}) {
 const calls = [];
 const fetcher = async (url, init) => {
  const body = JSON.parse(init.body);
  calls.push({url, headers: init.headers, body});
  if (status !== 200) return new Response('{"error":"nope"}', {status});
  return Response.json({model: 'jev-1.14.0', answers: answer(body, calls.length), ...(tokens === null ? {} : {usage: {input_tokens: tokens, output_tokens: 40}})});
 };
 return {fetcher, calls};
}

const url = i => `https://p16-sign.tiktokcdn.com/obj/cover-${i}.jpeg?x-signature=s${i}`;
const videos = n => Array.from({length: n}, (_, i) => ({id: 'tt' + i, thumbnail: url(i)}));
const rowsOf = sql => sql.prepare('SELECT * FROM cover_labels ORDER BY post_id').all();
const hoursLater = n => new Date(NOW.getTime() + n * 3600000);
const run = (d, vids, o = {}) => C.labelCovers(d.db, o.env ?? ON, vids, {now: NOW, ...o});

/* ---------------------------------------------------------------- the request */

test('One request asks all five questions about one picture, with the images header, the picture in assets and referenced from the state', async () => {
 const d = database(), j = jev(), p = pictures();
 const r = await run(d, videos(1), {fetcher: p.fetcher, jevFetcher: j.fetcher});
 assert.equal(j.calls.length, 1, 'one request for one cover, however many questions');
 const {url: endpoint, headers, body} = j.calls[0];
 assert.equal(endpoint, 'https://api.typesafe.ai/v1/systemone');
 assert.equal(headers['TypeSafe-Danger-Zone-Images'], 'true', 'the opt-in header is on every request that carries an image');
 assert.equal(headers.Authorization, 'Bearer ' + KEY);
 assert.equal(body.model, 'jev-latest');
 const refs = Object.keys(body.assets);
 assert.equal(refs.length, 1);
 assert.equal(body.state.cover, refs[0], 'the state points at the asset by its reference');
 assert.ok(JSON.stringify(body.state).includes(refs[0]) && !JSON.stringify(body.questions).includes(refs[0]), 'referenced once, in the state, not repeated in a question');
 assert.match(refs[0], /^cover-image-[0-9a-f-]{36}$/, 'an unguessable reference');
 assert.equal(body.assets[refs[0]].format, 'png');
 assert.equal(typeof body.assets[refs[0]].data_base64, 'string');
 assert.equal(Buffer.from(body.assets[refs[0]].data_base64, 'base64').length, 64, 'the picture bytes, base64 with no data: prefix');
 const q = body.questions;
 assert.deepEqual(Object.keys(q), ['cover_format', 'has_face', 'has_hook_text', 'cover_clarity', 'face_box']);
 assert.equal(q.cover_format.type, 'choice');
 assert.deepEqual(Object.keys(q.cover_format.criteria), ['talking_head', 'screen_recording', 'text_only', 'faceless_broll', 'product_demo', 'other']);
 assert.equal(q.has_face.type, 'noul'); assert.equal(q.has_hook_text.type, 'noul');
 assert.equal(q.cover_clarity.type, 'score'); assert.equal(q.cover_clarity.criteria.length, 4, 'ordered, concrete levels');
 assert.equal(q.face_box.type, 'box');
 for (const [id, question] of Object.entries(q)) assert.ok(question.instructions.includes('`cover`'), id + ' names the picture it is about');
 assert.equal(r.asked, 1); assert.equal(r.labeled, 1); assert.equal(r.skipped, 0); assert.equal(r.failed, 0);
});

test('The stored row keeps the probabilities beside the picks, the face box only when a face is likely, and the cost from the reported tokens', async () => {
 const d = database();
 const j = jev({tokens: 500, answer: (b, n) => n === 1 ? answers() : answers({format: 'faceless_broll', face: 0.1, text: 0.8, probs: {talking_head: 0.05, faceless_broll: 0.8}, box: {top: 0, bottom: 1, left: 0, right: 1}})});
 await run(d, videos(2), {fetcher: pictures().fetcher, jevFetcher: j.fetcher, cap: 5});
 const rows = rowsOf(d.sql);
 assert.equal(rows.length, 2); assert.equal(C.COVER_LABEL_VERSION, 1);
 const byId = Object.fromEntries(rows.map(r => [r.post_id, r]));
 const face = rows.find(r => r.format === 'talking_head'), none = rows.find(r => r.format === 'faceless_broll');
 assert.ok(face && none);
 assert.equal(face.label_version, 1);
 assert.equal(JSON.parse(face.format_probs).talking_head, 0.9, 'the whole distribution is stored, not only the pick');
 assert.equal(face.has_face, 0.95); assert.equal(face.has_hook_text, 0.2); assert.equal(face.clarity, 2.4);
 assert.deepEqual(JSON.parse(face.clarity_probs), {0: 0, 1: 0.1, 2: 0.5, 3: 0.4});
 assert.deepEqual(JSON.parse(face.face_box), {left: 0.3, top: 0.1, right: 0.7, bottom: 0.5}); assert.equal(face.face_box_confidence, 0.8);
 assert.equal(none.face_box, null, 'a Box always returns a box; with no face it is not kept');
 assert.equal(none.face_box_confidence, null);
 assert.equal(face.input_tokens, 500); assert.equal(face.cost_usd, 500 / 1e6 * 0.042);
 assert.equal(face.missing_reason, null); assert.equal(face.model, 'jev-1.14.0'); assert.ok(byId.tt0.src.endsWith('/obj/cover-0.jpeg') && !byId.tt0.src.includes('?'), 'the link without its signature');
});

test('A response with no usage figure stores an unknown cost (null), never $0, and the run says how many were unknown', async () => {
 const d = database(), j = jev({tokens: null});
 const r = await run(d, videos(2), {fetcher: pictures().fetcher, jevFetcher: j.fetcher});
 for (const row of rowsOf(d.sql)) {assert.equal(row.input_tokens, null); assert.equal(row.cost_usd, null);}
 assert.equal(r.unknown_cost_calls, 2); assert.equal(r.cost_usd, 0); assert.equal(r.input_tokens, 0);
 const known = await run(database(), videos(2), {fetcher: pictures().fetcher, jevFetcher: jev({tokens: 1000}).fetcher});
 assert.equal(known.unknown_cost_calls, 0); assert.equal(known.input_tokens, 2000); assert.ok(Math.abs(known.cost_usd - 2000 / 1e6 * 0.042) < 1e-12);
});

test('A malformed Box alone does not fail the label; a missing or malformed other answer does, and counts as a bad answer', async () => {
 const d = database();
 const ok = await run(d, videos(1), {fetcher: pictures().fetcher, jevFetcher: jev({answer: () => ({...answers(), face_box: {type: 'box', box: {top: 0.9, bottom: 0.1, left: 0, right: 1}, confidence: 1}})}).fetcher});
 assert.equal(ok.labeled, 1); assert.equal(rowsOf(d.sql)[0].face_box, null);
 const d2 = database();
 const bad = await run(d2, videos(1), {fetcher: pictures().fetcher, jevFetcher: jev({tokens: 77, answer: () => ({...answers(), cover_format: {type: 'choice', choice: 'dance', confidence: 1, probabilities: {}}})}).fetcher});
 assert.equal(bad.labeled, 0); assert.equal(bad.failed, 1); assert.equal(rowsOf(d2.sql).length, 0, 'nothing is stored for an unreadable answer');
 assert.equal(bad.input_tokens, 77, 'a billed answer we could not read still counts its tokens');
});

/* ---------------------------------------------------------------- the size and format guard */

test('prepareCover reads the size from the header: 280 to 1568 each side and the pixel count, PNG or JPEG only; nothing is resized', () => {
 for (const [w, h] of [[280, 280], [1568, 1568], [720, 1280], [1568, 280], [480, 360]]) assert.equal(C.prepareCover(png(w, h)).ok, true, `${w}x${h} png passes`);
 assert.equal(C.prepareCover(jpeg(480, 360)).ok, true); assert.equal(C.prepareCover(jpeg(480, 360)).image.format, 'jpeg');
 for (const [w, h] of [[279, 400], [400, 279], [1569, 1000], [1000, 1569], [1080, 1920], [100, 100], [0, 0]]) {
  const r = C.prepareCover(png(w, h));
  assert.equal(r.ok, false, `${w}x${h} is refused`); assert.match(r.reason, /^size_out_of_range /);
 }
 assert.match(C.prepareCover(png(1080, 1920)).reason, /1080x1920/, 'the reason says the size');
 assert.equal(C.prepareCover(jpeg(300, 1569)).ok, false);
 assert.equal(C.prepareCover(new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x45, 0x42, 0x50, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])).reason, 'not_png_or_jpeg', 'a WebP is not converted');
 assert.equal(C.prepareCover(new Uint8Array(10)).reason, 'not_png_or_jpeg');
});

test('A cover outside the limits, of another format, with an expired link or an unreadable picture is skipped with a missing_reason: no request, no resize, and not tried again for that link', async () => {
 const d = database(), j = jev();
 const bad = {
  tall: [1080, 1920], tiny: [200, 200]
 };
 const vids = [{id: 'tall', thumbnail: url('tall')}, {id: 'tiny', thumbnail: url('tiny')}, {id: 'webp', thumbnail: url('webp')}, {id: 'dead', thumbnail: 'https://p16-sign.tiktokcdn.com/obj/dead.jpeg?x-expires=1000000000'},
  {id: 'host', thumbnail: 'https://evil.example.com/c.jpg'}, {id: 'html', thumbnail: url('html')}];
 const p = pictures({by: u => u.includes('cover-tall') ? reply(png(...bad.tall)) : u.includes('cover-tiny') ? reply(png(...bad.tiny)) : u.includes('cover-webp') ? reply(new Uint8Array(40), 'image/webp') : u.includes('cover-html') ? reply(new Uint8Array(40).fill(65), 'image/jpeg') : null});
 const r = await run(d, vids, {fetcher: p.fetcher, jevFetcher: j.fetcher});
 assert.equal(j.calls.length, 0, 'no picture reached Jev');
 assert.equal(r.asked, 0); assert.equal(r.skipped, 6); assert.equal(r.labeled, 0); assert.equal(r.failed, 0);
 assert.ok(!p.calls.some(u => u.includes('evil.example') || u.includes('dead.jpeg')), 'a disallowed host and an expired link are never requested');
 const by = Object.fromEntries(rowsOf(d.sql).map(row => [row.post_id, row]));
 assert.match(by.tall.missing_reason, /^size_out_of_range 1080x1920/); assert.match(by.tiny.missing_reason, /200x200/);
 assert.equal(by.webp.missing_reason, 'not_png_or_jpeg'); assert.equal(by.html.missing_reason, 'not_png_or_jpeg');
 assert.equal(by.dead.missing_reason, 'link_expired'); assert.equal(by.host.missing_reason, 'link_not_allowed');
 for (const row of Object.values(by)) for (const col of ['format', 'format_probs', 'has_face', 'has_hook_text', 'clarity', 'face_box', 'cost_usd', 'input_tokens']) assert.equal(row[col], null, col + ' is unknown, not a guess');
 // Next hour: nothing is fetched or asked again for the same links ...
 const before = p.calls.length;
 const again = await run(d, vids, {fetcher: p.fetcher, jevFetcher: j.fetcher, now: hoursLater(1)});
 assert.equal(p.calls.length, before); assert.equal(again.candidates, 0); assert.equal(again.asked, 0);
 // ... until the video's cover link changes (a refreshed row), when it is looked at again, and now fits.
 const fresh = [{id: 'tall', thumbnail: 'https://p16-sign.tiktokcdn.com/obj/new-cover.jpeg?x-signature=zz'}];
 const third = await run(d, fresh, {fetcher: pictures({size: [720, 1280]}).fetcher, jevFetcher: j.fetcher, now: hoursLater(2)});
 assert.equal(third.labeled, 1); assert.equal(rowsOf(d.sql).find(row => row.post_id === 'tall').missing_reason, null, 'the new link replaced the skip');
});

test('A signed link that only changes its signature is the same cover: a stored skip is not asked again', async () => {
 const d = database();
 await run(d, [{id: 'a', thumbnail: url('big') }], {fetcher: pictures({size: [2000, 2000]}).fetcher, jevFetcher: jev().fetcher});
 const p = pictures({size: [720, 1280]}), j = jev();
 const r = await run(d, [{id: 'a', thumbnail: 'https://p16-sign.tiktokcdn.com/obj/cover-big.jpeg?x-signature=another'}], {fetcher: p.fetcher, jevFetcher: j.fetcher, now: hoursLater(1)});
 assert.equal(p.calls.length, 0); assert.equal(j.calls.length, 0); assert.equal(r.candidates, 0);
});

/* ---------------------------------------------------------------- the cap and the order */

test('At most 20 covers go to Jev in one tick, newest first, whatever cap is asked for; the rest wait for the next hour', async () => {
 assert.equal(C.COVER_CAP_PER_TICK, 20);
 const d = database(), j = jev(), vids = videos(25);
 const r = await run(d, vids, {fetcher: pictures().fetcher, jevFetcher: j.fetcher, cap: 500});
 assert.equal(j.calls.length, 20); assert.equal(r.cap, 20); assert.equal(r.labeled, 20); assert.equal(r.remaining, 5); assert.equal(r.candidates, 25);
 assert.deepEqual(rowsOf(d.sql).map(x => x.post_id).sort(), vids.slice(0, 20).map(v => v.id).sort(), 'the first 20 of a newest-first list');
 const next = await run(d, vids, {fetcher: pictures().fetcher, jevFetcher: j.fetcher, now: hoursLater(1)});
 assert.equal(next.labeled, 5); assert.equal(j.calls.length, 25, 'every cover asked exactly once in all');
 const small = await run(database(), videos(9), {fetcher: pictures().fetcher, jevFetcher: jev().fetcher, cap: 3});
 assert.equal(small.labeled, 3, 'a smaller cap is honoured'); assert.equal(small.remaining, 6);
 const zero = jev(); await run(database(), videos(3), {fetcher: pictures().fetcher, jevFetcher: zero.fetcher, cap: 0});
 assert.equal(zero.calls.length, 0);
});

test('A video with no cover link is never a candidate, and a labelled video is not asked again', async () => {
 const d = database(), j = jev();
 const r = await run(d, [{id: 'none', thumbnail: null}, {id: 'one', thumbnail: url(1)}], {fetcher: pictures().fetcher, jevFetcher: j.fetcher});
 assert.equal(r.candidates, 1); assert.equal(rowsOf(d.sql).length, 1);
 const again = await run(d, [{id: 'none', thumbnail: null}, {id: 'one', thumbnail: url(1)}], {fetcher: pictures().fetcher, jevFetcher: j.fetcher, now: hoursLater(1)});
 assert.equal(again.candidates, 0); assert.equal(j.calls.length, 1);
});

/* ---------------------------------------------------------------- failure memory */

test('A cover Jev cannot answer is not asked every hour: it backs off for 6 hours, then 24, then is given up on', async () => {
 const d = database(), j = jev({status: 400});
 const vids = videos(1);
 const a = await run(d, vids, {fetcher: pictures().fetcher, jevFetcher: j.fetcher});
 assert.equal(a.failed, 1); assert.equal(a.asked, 1); assert.match(a.error, /Jev HTTP 400/); assert.equal(rowsOf(d.sql).length, 0);
 const same = await run(d, vids, {fetcher: pictures().fetcher, jevFetcher: j.fetcher, now: hoursLater(1)});
 assert.equal(j.calls.length, 1, 'an hour later nothing is sent'); assert.equal(same.waiting, 1); assert.equal(same.asked, 0);
 const six = await run(d, vids, {fetcher: pictures().fetcher, jevFetcher: j.fetcher, now: hoursLater(7)});
 assert.equal(j.calls.length, 2); assert.equal(six.failed, 1);
 const wait = await run(d, vids, {fetcher: pictures().fetcher, jevFetcher: j.fetcher, now: hoursLater(8)});
 assert.equal(j.calls.length, 2); assert.equal(wait.waiting, 1);
 const third = await run(d, vids, {fetcher: pictures().fetcher, jevFetcher: j.fetcher, now: hoursLater(7 + 25)});
 assert.equal(j.calls.length, 3); assert.equal(third.given_up, 1);
 const done = await run(d, vids, {fetcher: pictures().fetcher, jevFetcher: j.fetcher, now: hoursLater(24 * 10)});
 assert.equal(j.calls.length, 3, 'given up: never again for this cover'); assert.equal(done.given_up, 1); assert.equal(done.asked, 0);
 const book = JSON.parse(d.sql.prepare("SELECT detail FROM daily_jobs WHERE id='jev:failures:covers'").get().detail);
 assert.equal(book.tt0.attempts, 3); assert.equal(book.tt0.next_at, null);
});

test('A cover that cannot be downloaded backs off without any Jev request, and a success clears its record', async () => {
 const d = database(), j = jev();
 let up = false;
 const p = pictures({by: () => up ? null : new Response('no', {status: 500})});
 const a = await run(d, videos(1), {fetcher: p.fetcher, jevFetcher: j.fetcher});
 assert.equal(a.failed, 1); assert.equal(a.asked, 0, 'no request left for Jev'); assert.equal(j.calls.length, 0); assert.equal(p.calls.length, 1);
 await run(d, videos(1), {fetcher: p.fetcher, jevFetcher: j.fetcher, now: hoursLater(0.5)});
 assert.equal(p.calls.length, 1, 'inside the back-off the picture is not downloaded again');
 up = true;
 const b = await run(d, videos(1), {fetcher: p.fetcher, jevFetcher: j.fetcher, now: hoursLater(2)});
 assert.equal(b.labeled, 1); assert.equal(p.calls.length, 2);
 assert.deepEqual(JSON.parse(d.sql.prepare("SELECT detail FROM daily_jobs WHERE id='jev:failures:covers'").get().detail), {}, 'the record of the failure is gone');
});

test('A refused key stops the run at the first refusal and does not mark the rest as failures', async () => {
 const d = database(), j = jev({status: 401});
 const r = await run(d, videos(8), {fetcher: pictures().fetcher, jevFetcher: j.fetcher});
 assert.ok(j.calls.length <= 4, 'at most one request per worker before the pool stopped, not eight: ' + j.calls.length);
 assert.match(r.error, /refused the API key/); assert.ok(!r.error.includes(KEY));
 assert.equal(rowsOf(d.sql).length, 0);
});

test('Each request has its own timeout: a hung Jev call fails that cover only', async () => {
 const d = database();
 const hang = (url, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted'))));
 const r = await run(d, videos(1), {fetcher: pictures().fetcher, jevFetcher: hang, timeoutMs: 30});
 assert.equal(r.failed, 1); assert.match(r.error, /timed out after/); assert.equal(r.asked, 1);
});

/* ---------------------------------------------------------------- the switch */

test('With the flag off (unset, 0, true, " 1") nothing is read, fetched or asked', async () => {
 const poisoned = {prepare() {throw new Error('the database was touched');}, batch() {throw new Error('the database was touched');}};
 for (const flag of [undefined, '0', 'true', ' 1', '']) {
  const j = jev(), p = pictures();
  const r = await C.labelCovers(poisoned, {TYPESAFE_API_KEY: KEY, JEV_COVERS_ENABLED: flag}, videos(5), {now: NOW, fetcher: p.fetcher, jevFetcher: j.fetcher});
  assert.equal(r.ran, false); assert.equal(r.enabled, false); assert.equal(j.calls.length, 0); assert.equal(p.calls.length, 0);
 }
 assert.equal(C.coversSwitchedOn({JEV_COVERS_ENABLED: '1'}), true);
 assert.equal(JSON.parse(readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8').replace(/^\s*\/\/.*$/gm, '')).vars.JEV_COVERS_ENABLED, '0', 'shipped off');
});

test('With no key, nothing is asked and the run says so; a missing table is reported, not thrown', async () => {
 const j = jev(), p = pictures();
 const r = await run(database(), videos(2), {env: {JEV_COVERS_ENABLED: '1'}, fetcher: p.fetcher, jevFetcher: j.fetcher});
 assert.match(r.error, /Missing TYPESAFE_API_KEY/); assert.equal(j.calls.length, 0); assert.equal(p.calls.length, 0);
 const noTable = {prepare() {return {bind() {return this;}, async all() {throw new Error('no such table: cover_labels');}};}};
 const t = await C.labelCovers(noTable, ON, videos(2), {now: NOW, fetcher: p.fetcher, jevFetcher: j.fetcher});
 assert.match(t.error, /no such table/); assert.equal(j.calls.length, 0);
});

/* ---------------------------------------------------------------- the hourly tick */

function seedOutside(sql, n) {
 const insert = sql.prepare("INSERT INTO discovered_posts (id,platform,handle,url,published_at,first_seen_at,last_seen_at,observed_at,views,likes,comments,caption,search_term,search_kind,actor,payload) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)");
 for (let i = 0; i < n; i++) {
  const day = String(24 - Math.floor(i / 4)).padStart(2, '0');
  insert.run('tt' + i, 'TikTok', 'maker' + i, 'https://www.tiktok.com/@maker' + i + '/video/' + i, `2026-11-${day}T0${i % 4}:00:00.000Z`, '2026-11-24T00:00:00.000Z', '2026-11-24T00:00:00.000Z', '2026-11-24T00:00:00.000Z',
   100000 + i, 4000, 30, 'I made my first dollar online with this one tip and here is how, part ' + i, 'storytime', 'hashtag', 'clockworks/free-tiktok-scraper', JSON.stringify({videoMeta: {coverUrl: url(i)}}));
 }
}

test('The hourly tick labels the newest outside covers when the flag is on, records the run, and with the flag off sends no picture and asks no cover question', async () => {
 const TICK = {jev: {labeled_last_run: 0, failed_last_run: 0}};
 // Text labels are not under test here: any request without an image is refused with a plain 400, so only cover requests succeed.
 const textRefused = new Response('{"error":"text"}', {status: 400});
 const mix = () => {const j = jev({answer: () => answers()}); const f = async (u, init) => JSON.parse(init.body).assets ? j.fetcher(u, init) : textRefused.clone(); return {fetcher: f, calls: j.calls};};
 const off = database(); seedOutside(off.sql, 6);
 const jOff = mix(), pOff = pictures();
 const health = await O.decodeOutsideTick(off.db, {TYPESAFE_API_KEY: KEY}, NOW, {...TICK, fetcher: jOff.fetcher, coverFetcher: pOff.fetcher});
 assert.equal(jOff.calls.length, 0, 'flag off: no request carried a picture'); assert.equal(pOff.calls.length, 0, 'flag off: no cover was downloaded');
 assert.equal(rowsOf(off.sql).length, 0); assert.ok(!health?.covers, 'flag off: nothing about covers is recorded');
 const flagOff = database(); seedOutside(flagOff.sql, 6);
 const zero = mix(), pZero = pictures();
 await O.decodeOutsideTick(flagOff.db, {TYPESAFE_API_KEY: KEY, JEV_COVERS_ENABLED: '0'}, NOW, {...TICK, fetcher: zero.fetcher, coverFetcher: pZero.fetcher});
 assert.equal(zero.calls.length, 0); assert.equal(pZero.calls.length, 0);

 const on = database(); seedOutside(on.sql, 6);
 const j = mix(), p = pictures();
 const h2 = await O.decodeOutsideTick(on.db, {TYPESAFE_API_KEY: KEY, JEV_COVERS_ENABLED: '1'}, NOW, {...TICK, fetcher: j.fetcher, coverFetcher: p.fetcher});
 assert.equal(j.calls.length, 6, 'one request per video');
 assert.ok(j.calls.every(c => c.headers['TypeSafe-Danger-Zone-Images'] === 'true'));
 assert.equal(rowsOf(on.sql).length, 6);
 assert.equal(h2.covers.labeled, 6); assert.equal(h2.covers.enabled, true); assert.equal(h2.covers.remaining, 0);
 const saved = JSON.parse(on.sql.prepare("SELECT detail FROM daily_jobs WHERE id='decode-outside:health'").get().detail);
 assert.equal(saved.covers.labeled, 6, 'the run is on the health row');
 // The next hour has nothing left: no more requests, and a quiet hour writes nothing.
 const j2 = mix();
 const quiet = await O.decodeOutsideTick(on.db, {TYPESAFE_API_KEY: KEY, JEV_COVERS_ENABLED: '1'}, hoursLater(1), {...TICK, fetcher: j2.fetcher, coverFetcher: p.fetcher});
 assert.equal(j2.calls.filter(c => c.body.assets).length, 0);
 assert.ok(!quiet?.covers?.labeled);
});

test('The tick leaves out outside videos the free checks and the owner already ruled out: no cover is paid for a video Decode will never show', async () => {
 const d = database(); seedOutside(d.sql, 3);
 d.sql.prepare("UPDATE discovered_posts SET caption='Mira como hacer dinero rapido con este truco de internet que nadie te cuenta' WHERE id='tt1'").run();
 d.sql.prepare("UPDATE discovered_posts SET duration=8 WHERE id='tt2'").run();
 const j = jev();
 const f = async (u, init) => JSON.parse(init.body).assets ? j.fetcher(u, init) : new Response('{}', {status: 400});
 await O.decodeOutsideTick(d.db, {TYPESAFE_API_KEY: KEY, JEV_COVERS_ENABLED: '1'}, NOW, {jev: {labeled_last_run: 0, failed_last_run: 0}, fetcher: f, coverFetcher: pictures().fetcher});
 assert.deepEqual(rowsOf(d.sql).map(r => r.post_id), ['tt0'], 'a Spanish caption and a 8 second video are never asked about');
});

/* ---------------------------------------------------------------- what /api/decode returns */

test('GET /api/decode returns the cover labels by video id: format, probability, face, text, clarity and box, only for covers that were labelled', async () => {
 h.asDev();
 const d = database(); h.env.DB = d.db;
 const j = jev({answer: (b, n) => n === 1 ? answers() : n === 2 ? answers({format: 'screen_recording', probs: {screen_recording: 0.7, talking_head: 0.2}, face: 0.1, text: 0.7}) : answers({format: 'other', probs: {other: 0.3, talking_head: 0.3, faceless_broll: 0.25, text_only: 0.1, screen_recording: 0.03, product_demo: 0.02}})});
 const vids = [...videos(3), {id: 'huge', thumbnail: url('huge')}];
 await run(d, vids, {fetcher: pictures({by: u => u.includes('huge') ? reply(png(3000, 3000)) : null}).fetcher, jevFetcher: j.fetcher, cap: 1, ...{}});
 await run(d, vids, {fetcher: pictures({by: u => u.includes('huge') ? reply(png(3000, 3000)) : null}).fetcher, jevFetcher: j.fetcher, now: hoursLater(1)});
 const res = await (await h.route('decode')).GET(h.dev('/api/decode'));
 assert.equal(res.status, 200);
 const body = await res.json();
 assert.deepEqual(Object.keys(body.covers).sort(), ['tt0', 'tt1', 'tt2'], 'the skipped cover has no entry: no label, no chip');
 assert.deepEqual(body.covers.tt0, {format: 'talking_head', format_p: 0.9, has_face: 0.95, has_hook_text: 0.2, clarity: 2.4, face_box: {left: 0.3, top: 0.1, right: 0.7, bottom: 0.5}});
 assert.equal(body.covers.tt1.format, 'screen_recording'); assert.equal(body.covers.tt1.face_box, null);
 assert.equal(body.covers.tt2.format, null, 'a pick under 50% is not offered as a format'); assert.equal(body.covers.tt2.format_p, 0.3, 'but its probability is still reported');
 assert.ok(!('deep' in body.covers.tt0) && !JSON.stringify(body.covers).includes('data_base64'), 'no picture bytes go to the page');
});

test('GET /api/decode returns no covers, and still works, when nothing is labelled or the table cannot be read', async () => {
 h.asDev();
 const d = database(); h.env.DB = d.db;
 let body = await (await (await h.route('decode')).GET(h.dev('/api/decode'))).json();
 assert.deepEqual(body.covers, {});
 const broken = {...d.db, prepare(q) {if (/cover_labels/.test(q)) throw new Error('no such table: cover_labels'); return d.db.prepare(q);}};
 h.env.DB = broken;
 const res = await (await h.route('decode')).GET(h.dev('/api/decode'));
 assert.equal(res.status, 200); body = await res.json(); assert.deepEqual(body.covers, {});
});

/* ---------------------------------------------------------------- what the page reads */

test('The chip and the filter: a label with a confident format has a chip; no label means no chip and passes only All', () => {
 const view = (format, p = 0.9) => ({format, format_p: p, has_face: 0.9, has_hook_text: 0.1, clarity: 2, face_box: null});
 assert.equal(V.chipOf(view('talking_head')), 'Talking head'); assert.equal(V.chipOf(view('screen_recording')), 'Screen');
 assert.equal(V.chipOf(view('faceless_broll')), 'Faceless'); assert.equal(V.chipOf(view('text_only')), 'Text');
 assert.equal(V.chipOf(view('product_demo')), 'Demo'); assert.equal(V.chipOf(view('other')), 'Other');
 assert.equal(V.chipOf(null), null); assert.equal(V.chipOf(undefined), null); assert.equal(V.chipOf(view(null, 0.3)), null);
 assert.deepEqual(V.COVER_FILTERS.map(f => f.label), ['All', 'Talking head', 'Screen', 'Faceless']);
 const rows = {a: view('talking_head'), b: view('screen_recording'), c: view('faceless_broll'), d: view('text_only'), e: view('product_demo'), f: view(null, 0.3), g: null};
 const kept = key => Object.entries(rows).filter(([, c]) => V.coverMatches(key, c)).map(([id]) => id).join('');
 assert.equal(kept('all'), 'abcdefg', 'the default hides nothing, labelled or not');
 assert.equal(kept('talking_head'), 'a'); assert.equal(kept('screen'), 'b'); assert.equal(kept('faceless'), 'cd');
});
