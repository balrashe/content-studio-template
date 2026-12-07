// The "Buy transcript" button in the post drawer charges a real Apify balance that the plan caps
// at $19 a month, so these tests hold four properties in place:
//
//   1. the button is a live control when the post has no script yet, not a dead one;
//   2. no request can reach the network until a confirmation has been accepted;
//   3. a refusal is an answer and renders as a neutral card with its sentence intact;
//   4. a successful response puts the script on screen without a reload.
//
// Nothing here calls the real endpoint. Every request goes through an injected fetch that returns a
// recorded body, so running the suite never buys a transcript.
//
// The last three tests cover the scoped stylesheet: that it defines every class the new markup
// uses, keeps nothing under 12px, spends only variables the drawer itself declares, and never
// reaches into the four shared theme sheets another lane owns.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test, {after} from 'node:test';
import {fileURLToPath} from 'node:url';

import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {createServer} from 'vite';

const root = fileURLToPath(new URL('..', import.meta.url));
const vite = await createServer({
 appType: 'custom', configFile: false, cacheDir: 'node_modules/.vite-test', root,
 resolve: {alias: {'@': root}}, server: {middlewareMode: true, hmr: false, ws: false},
});
after(async () => {await vite.close();});

const drawer = await vite.ssrLoadModule('/components/content-workspace/post-drawer.tsx');
const {
 PurchaseView, ScriptTab, nextPurchase, readTranscribe, requestTranscript,
 transcribeBlock, unreadableAnswer, durationLabel, money, estimatedCost, TRANSCRIPT_UNIT_COST,
} = drawer;
const {withDetail} = await vite.ssrLoadModule('/lib/content-workspace/provider.ts');

const source = await readFile(new URL('../components/content-workspace/post-drawer.tsx', import.meta.url), 'utf8');
const sheet = await readFile(new URL('../components/content-workspace/post-drawer.css', import.meta.url), 'utf8');

/** A competitor Instagram post with no script yet: the case the button exists for. */
const post = (over = {}) => ({
 id: 'instagram:123', creator: 'dana', platform: 'Instagram', own: false,
 publishedAt: '2026-09-10T16:00:00Z', hook: 'Nobody tells you this about flour',
 format: 'talking head', views: 20915, likes: 410, comments: 22, saves: 8,
 sponsored: false, missingReason: null, url: 'https://www.instagram.com/reel/AAA/',
 thumbnail: null, baseline: 104575, multiple: 0.2, ageHours: 120, bucket: 'below',
 caption: 'the caption that was collected', transcript: [], transcriptSource: null,
 beats: [], why: null, themes: [], cta: null, duration: 83, reviewed: null,
 pattern: null, gain: null, ...over,
});

/** The row POST /api/transcribe hands back once the actor has spoken. */
const transcribed = (over = {}) => ({
 id: 'instagram:123', account_id: 'dana-Instagram', platform: 'Instagram', creator: 'dana',
 own: false, published_at: '2026-09-10T16:00:00Z', url: 'https://www.instagram.com/reel/AAA/',
 views: 20915, likes: 410, comments: 22, saves: 8,
 hook: 'Nobody tells you this about flour', hook_source: 'transcript',
 transcript: 'Nobody tells you this about flour. You are charged for each bag twice.',
 transcript_source: 'apify-instagram',
 transcript_segments: [{start: 0, text: 'Nobody tells you this about flour.'}, {start: 7, text: 'You are charged for each bag twice.'}],
 format_class: 'talking head', cta_type: null, cta_keyword: null, theme: null, theme_tags: [],
 human_reviewed: false, duration: 83, on_screen: null, beats: ['Open with the cost'],
 beats_source: 'transcript', why: null, sponsored: false, sponsored_reason: null,
 missing_reason: null, example: false, baseline: null, baseline_n: 0, views_vs_floor: null,
 is_outlier: null, observed_at: '2026-09-11T12:00:00Z', raw: {}, ...over,
});

const view = (over = {}) => renderToStaticMarkup(React.createElement(PurchaseView, {
 post: over.post ?? post(), mode: over.mode ?? 'live', state: over.state ?? {phase: 'idle'},
 onAsk: () => {}, onConfirm: () => {}, onCancel: () => {}, onDismiss: () => {},
}));
const script = (over = {}) => renderToStaticMarkup(React.createElement(ScriptTab, {
 post: over.post ?? post(), mode: over.mode ?? 'live', notice: over.notice ?? null,
 onDismiss: () => {}, onResolved: () => {},
}));
/** The primary button, with its attributes, so `disabled` is asserted on the right control. */
const buyButton = html => html.match(/<button[^>]*class="cw-button cw-primary"[^>]*>[^<]*<\/button>/)?.[0] ?? '';

test('a post with no transcript gets a live Buy button, quoted before it is pressed', () => {
 const html = view();
 const button = buyButton(html);
 assert.match(button, /Buy transcript/);
 assert.doesNotMatch(button, /disabled/, 'the control the owner clicked must not be inert');
 // The quote and the length are on screen before the click, not after it.
 assert.match(html, /Estimated cost/);
 assert.match(html, /\$0\.001/);
 assert.match(html, /Video length/);
 assert.match(html, /1:23/);
 assert.equal(money(TRANSCRIPT_UNIT_COST), '$0.001', 'a sub-cent quote must not round to $0.00');
 assert.equal(durationLabel(83), '1:23');
 assert.equal(durationLabel(null), null, 'an unknown duration is unknown, not zero');
 assert.match(view({post: post({duration: null})}), /Video length<\/dt><dd>Unknown<\/dd>/);
 // The cap stays server-side and is described as such.
 assert.match(html, /daily spend limit is enforced on the server/);
});

test('the button is withheld only when the post itself cannot be transcribed', () => {
 assert.equal(transcribeBlock(post()), null);
 assert.match(transcribeBlock(post({sponsored: true})), /paid partnership/);
 assert.match(transcribeBlock(post({url: null})), /No source URL/);
 assert.match(transcribeBlock(post({platform: 'YouTube'})), /No transcript actor is wired up for YouTube/);
 assert.match(transcribeBlock(post({platform: 'Facebook'})), /No transcript actor is wired up for Facebook/);
 for (const over of [{sponsored: true}, {url: null}, {platform: 'YouTube'}]) {
  const html = view({post: post(over)});
  // Only the reason is shown: no price, no button and no spend warning for something that cannot be bought.
  assert.equal(buyButton(html), '');
  assert.doesNotMatch(html, /Estimated cost|Spends money|daily spend limit/);
  assert.match(html, /CANNOT BE TRANSCRIBED/);
  assert.doesNotMatch(html, /role="alert"/, 'a post that cannot be transcribed is not a fault');
 }
 // A handoff fixture has no live endpoint behind it, so it stays disabled and says why.
 assert.match(buyButton(view({mode: 'fixture'})), /disabled/);
 assert.match(view({mode: 'fixture'}), /Purchases are disabled in the sample preview/);
 assert.equal(estimatedCost(post({fixtureTranscriptCost: 0.03}), 'fixture'), 0.03);
 assert.equal(estimatedCost(post({fixtureTranscriptCost: 0.03}), 'live'), TRANSCRIPT_UNIT_COST);
});

test('only an accepted confirmation authorises a spend', () => {
 const outcome = {kind: 'refused', reason: 'x', post: null};
 const states = [{phase: 'idle'}, {phase: 'confirm'}, {phase: 'working'}, {phase: 'refused', reason: 'x'}, {phase: 'failed', message: 'x'}];
 const actions = [{type: 'ask'}, {type: 'cancel'}, {type: 'confirm'}, {type: 'settle', outcome}];
 const spends = [];
 for (const state of states) for (const action of actions) if (nextPurchase(state, action).spend) spends.push([state.phase, action.type]);
 assert.deepEqual(spends, [['confirm', 'confirm']], 'exactly one transition may reach the network');
 // Pressing Buy opens the confirmation and nothing else.
 assert.deepEqual(nextPurchase({phase: 'idle'}, {type: 'ask'}), {state: {phase: 'confirm'}, spend: false});
 // A request in flight is already paid for; neither button may restart or abandon it.
 for (const action of [{type: 'ask'}, {type: 'cancel'}, {type: 'confirm'}]) assert.deepEqual(nextPurchase({phase: 'working'}, action).state, {phase: 'working'});
 // And the component may only fire a request on the transition the reducer authorised.
 assert.equal((source.match(/requestTranscript\(post\.id\)/g) ?? []).length, 1);
 assert.match(source, /if\(!step\.spend\)return;\s*const outcome=await requestTranscript\(post\.id\);/);
});

test('the confirmation states the cost, the length and that it cannot be undone', () => {
 const html = view({state: {phase: 'confirm'}});
 assert.match(html, /Confirm this purchase/);
 assert.match(html, /\$0\.001/);
 assert.match(html, /of 1:23/);
 assert.match(html, /charged to your Apify balance now/);
 assert.match(html, /cannot be undone/);
 assert.match(html, /Yes, buy it for \$0\.001/);
 assert.match(html, /Cancel/);
 assert.doesNotMatch(html, />Buy transcript/, 'the confirmation replaces the button rather than sitting beside it');
});

test('a request in flight says so and locks both controls', () => {
 const html = view({state: {phase: 'working'}});
 assert.match(html, /aria-busy="true"/);
 assert.match(html, /Buying the transcript. This takes a few seconds/);
 assert.match(buyButton(html), /disabled/);
 assert.equal((html.match(/<button[^>]*disabled/g) ?? []).length, 2, 'Buy and Not now are both locked while it runs');
});

test('a refusal renders its sentence verbatim and does not look like a fault', () => {
 const reasons = [
  'This post is a paid partnership, so we do not pay to transcribe an ad. Caption declares a paid partnership.',
  'No source URL recorded for this post, so there is nothing to send to a transcript actor.',
  'This post already has a transcript, so nothing was spent.',
  'No transcript actor is wired up for YouTube yet, so this post cannot be transcribed.',
  "Today's on-demand transcript budget is spent (700 posts). The nightly run can still pick this up, or try again tomorrow.",
 ];
 for (const reason of reasons) {
  const html = view({state: {phase: 'refused', reason}});
  assert.ok(html.includes(reason.replace(/'/g, '&#x27;')) || html.includes(reason), `the reason must survive intact: ${reason}`);
  assert.match(html, /class="cw-buy-note" role="status"/);
  assert.match(html, /NOT PURCHASED/);
  assert.doesNotMatch(html, /role="alert"/, 'declining to spend is an answer, not an error');
  assert.doesNotMatch(html, /cw-buy-failed/);
  // The owner can still act: the Buy button comes back rather than the card becoming a dead end.
  assert.doesNotMatch(buyButton(html), /disabled/);
 }
 // Only a request that did not complete is announced as a failure.
 const failed = view({state: {phase: 'failed', message: 'Missing APIFY_TOKEN in the Worker environment.'}});
 assert.match(failed, /class="cw-buy-failed" role="alert"/);
 assert.match(failed, /Missing APIFY_TOKEN/);
});

test('the route answers are read as bought, refused or failed', async () => {
 const one = transcribed();
 assert.deepEqual(readTranscribe({ran: true, transcribed: 1, post: one, reason: null, error: null}), {kind: 'bought', post: one});
 assert.deepEqual(readTranscribe({ran: false, transcribed: 0, reason: 'Sponsored.', error: null}), {kind: 'refused', reason: 'Sponsored.', post: null});
 // An already-transcribed post is refused but hands back what it holds, and that is worth showing.
 const already = readTranscribe({ran: false, transcribed: 0, post: one, reason: 'This post already has a transcript, so nothing was spent.', error: null});
 assert.equal(already.kind, 'refused');
 assert.equal(already.post, one);
 assert.equal(readTranscribe({error: 'Missing APIFY_TOKEN'}).kind, 'failed');
 assert.equal(readTranscribe({ran: true, post: null}).kind, 'failed', 'a purchase with no row back cannot be rendered');
 assert.equal(readTranscribe(null).kind, 'failed');
 assert.equal(readTranscribe('nope').kind, 'failed');

 // The mocked endpoint proves the request shape without buying anything.
 const calls = [];
 const fake = async (url, init) => {calls.push([url, init]); return Response.json({ran: true, transcribed: 1, post: one, reason: null, error: null});};
 const outcome = await requestTranscript('instagram:123', fake);
 assert.equal(outcome.kind, 'bought');
 assert.deepEqual(calls.length, 1);
 assert.equal(calls[0][0], '/api/transcribe');
 assert.equal(calls[0][1].method, 'POST');
 assert.deepEqual(JSON.parse(calls[0][1].body), {post_id: 'instagram:123'});
 // A 200 refusal must never surface as a crash.
 const refusal = await requestTranscript('instagram:123', async () => Response.json({ran: false, transcribed: 0, reason: 'Sponsored.', error: null}));
 assert.deepEqual(refusal, {kind: 'refused', reason: 'Sponsored.', post: null});
 // A transport failure is honest about not knowing whether money moved.
 const broken = await requestTranscript('instagram:123', async () => {throw new Error('Network down');});
 assert.equal(broken.kind, 'failed');
 assert.match(broken.message, /may or may not have started/);
});

test('a successful response puts the script on screen without a reload', async () => {
 const one = transcribed();
 const outcome = await requestTranscript('instagram:123', async () => Response.json({ran: true, transcribed: 1, post: one, reason: null, error: null}));
 assert.equal(outcome.kind, 'bought');
 const next = withDetail(post(), outcome.post);
 assert.deepEqual(next.transcript, [{t: '0:00', text: 'Nobody tells you this about flour.'}, {t: '0:07', text: 'You are charged for each bag twice.'}]);
 assert.equal(next.transcriptSource, 'paid');
 assert.equal(next.hook, 'Nobody tells you this about flour.', 'the hook derived from the script replaces the caption guess');
 // Baselines were computed over the whole window and are not in this response; they must survive.
 assert.equal(next.baseline, 104575);
 assert.equal(next.multiple, 0.2);
 assert.equal(next.bucket, 'below');

 const html = script({post: next, notice: 'Transcript bought and saved with this post.'});
 assert.match(html, /SPOKEN SCRIPT/);
 assert.match(html, /Nobody tells you this about flour\./);
 assert.match(html, /You are charged for each bag twice\./);
 assert.match(html, /<time>0:07<\/time>/);
 assert.match(html, /Transcript bought and saved with this post/);
 // Rule 7: the offer is withdrawn once there is a script.
 assert.doesNotMatch(html, /Buy transcript/);
 assert.doesNotMatch(html, /Spends money/);
 // And it is still offered while there is none.
 assert.match(script(), /Buy transcript/);
});

test('the purchase block styles itself without touching the shared theme sheets', async () => {
 const classes = [...source.matchAll(/className="([^"]*cw-buy[^"]*)"/g)].flatMap(m => m[1].split(' ')).filter(c => c.startsWith('cw-buy'));
 assert.ok(classes.length >= 5);
 for (const name of new Set(classes)) assert.ok(sheet.includes('.' + name), `${name} has no rule in post-drawer.css`);
 // Every selector in this sheet belongs to this block. Nothing here restyles another lane's page.
 for (const selector of sheet.replace(/\/\*[\s\S]*?\*\//g, '').match(/^[^@\s][^{]*(?=\{)/gm) ?? []) {
  assert.match(selector.trim(), /^\.cw-buy/, `post-drawer.css may only style .cw-buy*, found: ${selector.trim()}`);
 }
 for (const file of ['app/globals.css', 'app/paper-theme.css']) {
  const theme = await readFile(new URL('../' + file, import.meta.url), 'utf8');
  assert.doesNotMatch(theme, /\.cw-buy/, `${file} must not carry this block's styles`);
 }
});

test('the purchase block is readable: nothing under 12px and numbers line up', () => {
 for (const [, size] of sheet.matchAll(/font-size:(\d+(?:\.\d+)?)px/g)) assert.ok(Number(size) >= 12, `font-size ${size}px is below the 12px floor`);
 assert.match(sheet, /\.cw-buy-facts dd\{[^}]*font-variant-numeric:tabular-nums/);
 assert.match(sheet, /\.cw-buy-cost\{[^}]*font-variant-numeric:tabular-nums/);
 // No animation is declared, so the drawer's reduced-motion rule has nothing left to switch off.
 assert.doesNotMatch(sheet.replace(/\/\*[\s\S]*?\*\//g, ''), /animation|transition/);
});

test('every colour comes from a variable the drawer itself declares', async () => {
 const paper = await readFile(new URL('../app/paper-theme.css', import.meta.url), 'utf8');
 // The drawer carries its own palette in every theme: `html.paper,.cw-workspace,.cw-drawer{...}`.
 const block = paper.match(/html\.paper,\.cw-workspace,\.cw-drawer\{([\s\S]*?)\n\}/)?.[1];
 assert.ok(block, 'the drawer token block must still exist in app/paper-theme.css');
 for (const [, name] of sheet.matchAll(/var\((--[a-z0-9-]+)\)/g)) assert.ok(block.includes(name + ':'), `${name} is not declared on .cw-drawer`);
 const body = sheet.replace(/\/\*[\s\S]*?\*\//g, '');
 assert.doesNotMatch(body, /#[0-9a-fA-F]{3,8}\b/, 'raw hex bypasses the drawer palette');
 assert.doesNotMatch(body, /rgba?\(/, 'raw rgb bypasses the drawer palette');
});

// Production showed "answered 503 with nothing this page could read": Cloudflare replied with an
// HTML page before the route ran. The sentence has to say what that means and what to do.
test('a non-JSON gateway error says it timed out or hit a limit, that nothing is charged unless the ledger says so, and to retry once', async () => {
 for (const status of [502, 503, 504, 524]) {
  const page = new Response('<!doctype html><title>Worker exceeded resource limits</title>', {status, headers: {'content-type': 'text/html', 'cf-ray': '8abc123def-YYZ'}});
  const outcome = await requestTranscript('instagram:123', async () => page);
  assert.equal(outcome.kind, 'failed');
  assert.match(outcome.message, new RegExp(`HTTP ${status}`));
  assert.match(outcome.message, /did not answer in time or hit a limit/);
  assert.match(outcome.message, /Nothing is charged unless today's ledger says so/);
  assert.match(outcome.message, /Retry once/);
  assert.match(outcome.message, /ray 8abc123def-YYZ/);
 }
 // The failure is a failure, never a refusal and never a purchase, so it cannot look like a result.
 assert.deepEqual(nextPurchase({phase: 'working'}, {type: 'settle', outcome: {kind: 'failed', message: 'x'}}).state, {phase: 'failed', message: 'x'});
});

test('a non-JSON answer without a ray id or with another status still reads as a plain failure', async () => {
 const noRay = await requestTranscript('instagram:123', async () => new Response('Bad gateway', {status: 503}));
 assert.match(noRay.message, /HTTP 503/);
 assert.doesNotMatch(noRay.message, /ray/i);
 const other = await requestTranscript('instagram:123', async () => new Response('<html>login</html>', {status: 302}));
 assert.equal(other.kind, 'failed');
 assert.match(other.message, /answered 302/);
 assert.match(other.message, /Nothing is charged unless today's ledger says so/);
 assert.doesNotMatch(other.message, /Retry once/, 'a redirect to a login page is not helped by retrying');
 // An empty body (a dropped connection) and a body that is JSON null are unreadable too.
 for (const body of ['', 'null']) assert.equal((await requestTranscript('instagram:123', async () => new Response(body, {status: 504}))).kind, 'failed');
 // The helper alone, so the wording is pinned independent of fetch.
 assert.match(unreadableAnswer(524, null), /HTTP 524/);
});

test('a JSON error body from the route is still shown as the route wrote it', async () => {
 const outcome = await requestTranscript('instagram:123', async () => Response.json({ran: false, error: 'Apify actor x returned HTTP 402 (step: actor, request abc12345)', request_id: 'abc12345', phase: 'actor'}, {status: 500}));
 assert.deepEqual(outcome, {kind: 'failed', message: 'Apify actor x returned HTTP 402 (step: actor, request abc12345)'});
});
