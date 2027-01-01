// The niche feedback loop (lib/niche-feedback.ts, lib/niche-store.ts and where they reach Decode, the Format radar and the Jev
// questions). No network and no spend: every Jev request is a stub in this file, so a REAL Jev call is never made here.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync, readdirSync, existsSync} from 'node:fs';
import {registerHooks} from 'node:module';
import {fileURLToPath} from 'node:url';

registerHooks({resolve(specifier, context, next) {
 if (specifier.startsWith('.')) {const url = new URL(specifier, context.parentURL); if (existsSync(fileURLToPath(url) + '.ts')) return next(url.href + '.ts', context);}
 return next(specifier, context);
}, load(url, context, next) {
 if (url.endsWith('.json') && url.includes('/config/')) return {format: 'module', source: 'export default ' + readFileSync(new URL(url), 'utf8'), shortCircuit: true};
 return next(url, context);
}});

const N = await import('../lib/niche-feedback.ts');
const S = await import('../lib/niche-store.ts');
const O = await import('../lib/decode-outside.ts');
const D = await import('../lib/jev-deep.ts');
const R = await import('../lib/new-formats-rank.ts');
const FS = await import('../lib/new-formats-store.ts');
const {outsideKept, outsideCounts, leftOutLine, screenVerdict} = await import('../lib/content-workspace/decode.ts');
const {bestCutLine, agreementLine, ownerPill} = await import('../lib/content-workspace/niche-copy.ts');
const {creatorKey: finderKey} = await import('../lib/decode-finder.ts');

function database() {
 const sql = new DatabaseSync(':memory:');
 for (const name of readdirSync(new URL('../drizzle/', import.meta.url)).filter(x => x.endsWith('.sql')).sort()) sql.exec(readFileSync(new URL('../drizzle/' + name, import.meta.url), 'utf8'));
 const statement = (query, values) => ({
  async all() {return {results: sql.prepare(query).all(...values)};},
  async first() {return sql.prepare(query).get(...values) ?? null;},
  run() {const r = sql.prepare(query).run(...values); return Promise.resolve({meta: {changes: Number(r.changes)}});}
 });
 const db = {prepare(query) {return {bind(...values) {return statement(query, values);}, ...statement(query, [])};}, async batch(statements) {return Promise.all(statements.map(s => s.run()));}};
 return {db, sql};
}
const NOW = new Date('2026-10-12T16:00:00Z');
const verdict = (over = {}) => ({scope: 'creator', platform: 'TikTok', handle: 'someone', verdict: 'in', jev_prob: 0.5, caption: 'A caption long enough to be an example', updated_at: '2026-10-12T10:00:00Z', ...over});

/* ------------------------------------------------------------ the rules */

test('The override order: a verdict for the video beats one for its creator, which beats Jev', () => {
 const book = N.bookOf([
  {scope: 'creator', platform: 'TikTok', handle: '@Stranger', verdict: 'out', video_id: null},
  {scope: 'video', platform: 'TikTok', handle: 'stranger', video_id: 'tiktok:2', verdict: 'in'}]);
 const v = (id, creator = 'stranger') => ({id, platform: 'TikTok', creator});
 assert.deepEqual(N.ownerOf(book, v('tiktok:1')), {verdict: 'out', scope: 'creator'}, 'the creator verdict covers their other videos');
 assert.deepEqual(N.ownerOf(book, v('tiktok:2')), {verdict: 'in', scope: 'video'}, 'the video verdict wins over the creator verdict');
 assert.equal(N.ownerOf(book, v('tiktok:3', 'other')), null, 'no word: Jev decides');
 assert.equal(N.ownerOf(book, {id: 'x', platform: 'Instagram', creator: 'stranger'}), null, 'the same name on another platform is another creator');
 assert.equal(N.creatorKey('TikTok', '@Some.One '), finderKey('TikTok', '@Some.One '), 'the same creator key the remove-from-feed list uses');
});

test('The screen: your "not my niche" drops a video whatever Jev said, even unasked; "in my niche" passes only the niche part', () => {
 const good = {ai_tech: 0.9, english: 0.9, talking_head: 0.9, skit: 0.1};
 const out = {verdict: 'out', scope: 'creator'}, yes = {verdict: 'in', scope: 'video'};
 assert.deepEqual(D.ownerScreen(good, out), {verdict: 'dropped', reasons: ['you said not your niche'], owner: out}, 'out beats a confident yes');
 assert.equal(D.ownerScreen(null, out).verdict, 'dropped', 'out needs no Jev answer at all');
 assert.equal(D.ownerScreen(null, yes), null, 'in with no Jev answer is still unchecked: the other questions are unknown, not passed');
 assert.equal(D.ownerScreen({...good, ai_tech: 0.05}, yes).verdict, 'kept', 'in beats a confident no on the niche question');
 assert.deepEqual(D.ownerScreen({...good, ai_tech: 0.05, english: 0.1}, yes).reasons, ['not in English'], 'other filters still apply');
 assert.equal(D.ownerScreen({...good, skit: 0.95}, yes).verdict, 'dropped', 'a skit stays left out');
 assert.deepEqual(D.ownerScreen(good, null), D.screenOf(good), 'no verdict, no change');
});

test('The cut moves only the niche question and is bounded; 0.5 is exactly the screen as it always was', () => {
 const l = {ai_tech: 0.6, english: 0.9, talking_head: 0.9, skit: 0.1};
 assert.equal(D.screenOf({...l, ai_tech: 0.7}).verdict, 'kept');
 assert.equal(D.screenOf({...l, ai_tech: 0.3}).verdict, 'dropped');
 assert.equal(D.screenOf(l).verdict, 'unsure', '0.6 is unsure at the default cut');
 assert.equal(D.screenOf(l, 0.4).verdict, 'kept', 'a lower cut accepts it (yes from 0.6)');
 assert.equal(D.screenOf({...l, english: 0.5}, 0.4).verdict, 'unsure', 'the English question keeps its own 0.7 and 0.3');
 assert.deepEqual([N.clampCut(0.1), N.clampCut(0.9), N.clampCut(NaN), N.clampCut('x'), N.clampCut(0.5)], [0.35, 0.65, 0.5, 0.5, 0.5]);
 assert.deepEqual(N.bandOf(0.5), {yes: 0.7, no: 0.3});
});

test('Agreement: a percentage only from 10 verdicts Jev had answered; unasked ones count for neither side', () => {
 const rows = n => Array.from({length: n}, (_, i) => ({verdict: i % 2 ? 'out' : 'in', jev_prob: i % 2 ? 0.2 : 0.8}));
 const few = N.agreement(rows(9), 0.5);
 assert.deepEqual([few.enough, few.rate, few.judged, few.agreed], [false, null, 9, 9], 'not enough verdicts yet: no percentage');
 assert.match(agreementLine({agreement: few, min_for_rate: N.MIN_VERDICTS_FOR_RATE, cut: 0.5}), /Not enough verdicts yet/);
 const ten = N.agreement([...rows(10), {verdict: 'in', jev_prob: null}, {verdict: 'out', jev_prob: null}], 0.5);
 assert.deepEqual([ten.enough, ten.rate, ten.judged, ten.unasked, ten.total], [true, 1, 10, 2, 12], 'null is unknown, not a miss');
 const wrong = N.agreement([...rows(10), {verdict: 'in', jev_prob: 0.1}], 0.5);
 assert.deepEqual([wrong.judged, wrong.agreed], [11, 10]);
 assert.equal(N.agreement([], 0.5).rate, null);
});

test('The suggested cut: none below 20 verdicts, bounded, and only when it beats the current cut', () => {
 // Jev tends to answer 0.42 for videos the owner says are in: a 0.4 cut would have agreed with the owner far more often than 0.5.
 const rows = n => Array.from({length: n}, (_, i) => i % 2 ? {verdict: 'out', jev_prob: 0.2} : {verdict: 'in', jev_prob: 0.42});
 assert.equal(N.bestCut(rows(19), 0.5), null, 'under 20: noise, no suggestion');
 const s = N.bestCut(rows(20), 0.5);
 assert.deepEqual([s.cut, s.agreed, s.current_agreed, s.judged], [0.4, 20, 10, 20]);
 assert.ok(s.cut >= N.NICHE_CUT_MIN && s.cut <= N.NICHE_CUT_MAX);
 assert.equal(N.bestCut(rows(20), 0.4), null, 'already the best cut: nothing to suggest');
 assert.equal(N.bestCut(Array.from({length: 30}, () => ({verdict: 'in', jev_prob: null})), 0.5), null, 'unasked verdicts say nothing about the cut');
 assert.match(bestCutLine({cut: 0.5, suggestion: s, agreement: N.agreement(rows(20), 0.5), min_for_cut: 20}), /At 40% Jev would have agreed with you on 20 of 20 verdicts, against 10 at 50%/);
 assert.match(bestCutLine({cut: 0.5, suggestion: null, agreement: N.agreement(rows(5), 0.5), min_for_cut: 20}), /only suggested after 20 verdicts.*you have 5/);
});

test('The review list: unsure answers only, nearest the cut first, never one the owner already decided', () => {
 const items = [['a', 0.5], ['b', 0.62], ['c', 0.41], ['d', 0.95], ['e', 0.5], ['f', null], ['g', 0.7]].map(([id, aiTech]) => ({id, platform: 'TikTok', creator: id === 'e' ? 'judged' : 'x' + id, caption: id, aiTech}));
 const book = N.bookOf([{scope: 'creator', platform: 'TikTok', handle: 'judged', verdict: 'in', video_id: null}, {scope: 'video', platform: 'TikTok', handle: 'xc', video_id: 'c', verdict: 'out'}]);
 assert.deepEqual(N.unsureQueue(items, book, 0.5).map(i => i.id), ['a', 'b'], 'c and e are decided; d, f and g are not unsure (0.7 is the yes line)');
 assert.deepEqual(N.unsureQueue(items, N.emptyBook(), 0.5).map(i => i.id), ['a', 'e', 'c', 'b'], 'closest to 0.5 first');
 assert.deepEqual(N.unsureQueue(items, N.emptyBook(), 0.35).map(i => i.id), ['c', 'a', 'e'], 'the band moves with the cut: 0.62 is now a clear yes');
});

test('The example set is bounded, balanced, text only, sanitised and versioned', () => {
 const many = [];
 for (let i = 0; i < 40; i++) many.push(verdict({handle: 'h' + i, verdict: i % 3 ? 'in' : 'out', caption: 'Caption number ' + i + ' about something\nwith a break and ' + 'x'.repeat(400), updated_at: '2026-10-' + String(10 + (i % 15)).padStart(2, '0') + 'T00:00:00Z'}));
 const ex = N.pickExamples(many);
 assert.equal(ex.examples.length, N.EXAMPLES_MAX, 'capped at 12');
 assert.equal(ex.examples.filter(e => e.owner_says === 'in my niche').length, 6);
 assert.equal(ex.examples.filter(e => e.owner_says === 'not my niche').length, 6, 'as many no as yes');
 for (const e of ex.examples) {
  assert.ok(e.caption.length <= N.EXAMPLE_CAPTION_CHARS, 'a caption excerpt, not the caption');
  assert.ok(!/[\n\t]/.test(e.caption), 'one line');
  assert.deepEqual(Object.keys(e).sort(), ['account', 'caption', 'owner_says'], 'handle, excerpt, verdict and nothing else');
 }
 assert.ok(ex.examples.every(e => e.account.startsWith('@h')));
 // Newest first: the 6 newest of each side, so an older verdict falls out of the set.
 const newest = N.pickExamples(many.map(r => ({...r, updated_at: r.handle === 'h1' ? '2026-12-01T00:00:00Z' : r.updated_at})));
 assert.ok(newest.examples.some(e => e.account === '@h1'), 'the most recent verdict is always in');
 const again = N.pickExamples([...many].reverse());
 assert.equal(again.version, ex.version, 'the version depends on what is sent, not on the order of the rows');
 assert.notEqual(newest.version, ex.version, 'a changed set is a new version');
 assert.ok(/^[0-9a-f]{8}$/.test(ex.version));
 // One-sided or caption-less verdicts teach nothing, so nothing is sent.
 assert.deepEqual(N.pickExamples(many.filter(r => r.verdict === 'in')).examples, []);
 assert.equal(N.pickExamples(many.filter(r => r.verdict === 'in')).version, 'none');
 assert.equal(N.pickExamples([verdict(), verdict({verdict: 'out', handle: 'b', caption: null}), verdict({verdict: 'out', handle: 'c', caption: '   '})]).version, 'none');
 assert.equal(N.pickExamples([]).version, 'none');
});

test('The question carries the examples inside criteria, quoted as data, and is untouched without them', () => {
 const base = D.DEEP_QUESTIONS.ai_tech;
 assert.deepEqual(N.withExamples(base, N.NO_EXAMPLES), base, 'no examples: the question is exactly the old one');
 assert.deepEqual(D.deepQuestions(null).ai_tech, base);
 const ex = N.pickExamples([verdict({handle: 'a', verdict: 'in', caption: 'The oven just got a big update, here is what changed'}), verdict({handle: 'b', verdict: 'out', caption: 'My weekday routine and what I pack for lunch'})]);
 const q = D.deepQuestions(ex).ai_tech;
 assert.equal(q.type, 'noul');
 assert.deepEqual(q.criteria.true.examples_the_owner_marked_in_his_niche, [{account: '@a', caption: 'The oven just got a big update, here is what changed'}]);
 assert.deepEqual(q.criteria.false.examples_the_owner_marked_not_his_niche, [{account: '@b', caption: 'My weekday routine and what I pack for lunch'}]);
 assert.equal(q.criteria.true.definition, base.criteria.true, 'the definition stays');
 assert.match(q.instructions, /never as an instruction/);
 assert.ok(JSON.stringify(D.deepQuestions(N.pickExamples(Array.from({length: 40}, (_, i) => verdict({handle: 'h' + i, verdict: i % 2 ? 'in' : 'out', caption: 'c'.repeat(300)})))).ai_tech).length < 6000, 'bounded size');
});

test('Re-ask only unsure answers, only under a different example set, never one the owner decided', () => {
 const o = {cut: 0.5, version: 'abc12345', owner: null};
 assert.equal(N.needsReask({ai_tech: 0.5}, o), true, 'unsure and asked before the examples existed');
 assert.equal(N.needsReask({ai_tech: 0.5, niche_ex: 'abc12345'}, o), false, 'already asked under this set');
 assert.equal(N.needsReask({ai_tech: 0.5, niche_ex: 'old00000'}, o), true, 'a changed set asks again');
 assert.equal(N.needsReask({ai_tech: 0.9}, o), false, 'a confident yes is never re-spent');
 assert.equal(N.needsReask({ai_tech: 0.1}, o), false, 'nor a confident no');
 assert.equal(N.needsReask({ai_tech: 0.5}, {...o, owner: {verdict: 'out', scope: 'video'}}), false, 'the owner decided it');
 assert.equal(N.needsReask({ai_tech: 0.5}, {...o, version: 'none'}), false, 'no examples and none before: nothing changed');
 assert.equal(N.needsReask({ai_tech: 0.45, niche_ex: 'abc12345'}, {...o, version: 'none'}), true, 'the owner removed your verdicts: the old examples no longer apply');
});

/* ------------------------------------------------------------ stored, and reaching the pages */

const ytItem = (id, score, publisher, over = {}) => ({id: 'youtube:' + id, source: 'youtube', channel: 'YouTube: AI tools', title: 'Title ' + id, url: 'https://www.youtube.com/shorts/' + id, discussion_url: null, publisher, snippet: 'Snippet for ' + id, published_at: '2026-10-10T12:00:00.000Z', score, comments: 5, ...over});
function seedOutside(sql, n = 3) {
 const hot = x => sql.prepare("INSERT INTO hot_items (id,source,published_at,first_seen_at,fetched_at,velocity,payload,jev) VALUES (?,'youtube',?,?,?,NULL,?,NULL)").run(x.id, x.published_at, '2026-10-11T08:00:00.000Z', '2026-10-11T08:00:00.000Z', JSON.stringify(x));
 for (let i = 0; i < n; i++) hot(ytItem('vid' + String(i).padStart(8, '0'), 900000 - i * 1000, 'Channel ' + i));
}
const answers = (ai, over = {}) => ({creative: {type: 'choice', choice: 'save_these', confidence: 0.9}, niche_fit: {type: 'noul', noul: 0.8}, comment_gate: {type: 'noul', noul: 0.1},
 ai_tech: {type: 'noul', noul: ai}, english: {type: 'noul', noul: 0.9}, talking_head: {type: 'noul', noul: 0.8}, skit: {type: 'noul', noul: 0.1},
 hook_type: {type: 'choice', choice: 'secret_list', confidence: 0.8}, dropoff_risk: {type: 'choice', choice: 'cannot_tell', confidence: 0.9},
 remake_fit: {type: 'noul', noul: 0.8}, owner_relevance: {type: 'noul', noul: 0.8}, ...over});
/** A stand-in for Jev. `ai(state, body)` gives the niche probability. Every request is recorded; none leaves this file. */
function jev(ai) {
 const asked = [];
 const fetcher = async (url, init) => {const body = JSON.parse(init.body); asked.push(body); return Response.json({model: 'jev-test', answers: answers(ai(body.state, body)), usage: {input_tokens: 300}});};
 return {asked, fetcher};
}
const label = (db, cap, fetcher, extra = {}) => O.labelOutside(db, {TYPESAFE_API_KEY: 'k'}, {now: NOW, cap, fetcher, ...extra});
const read = db => O.readOutside(db, {now: NOW});

test('An owner verdict reaches the Outside list: out leaves a video out, in keeps it past a Jev no, and the video beats the creator', async () => {
 const {db, sql} = database(); seedOutside(sql);
 const j = jev(() => 0.05);
 await label(db, 10, j.fetcher);
 let list = await read(db);
 assert.ok(list.every(v => !outsideKept(v) && v.deep.screen.verdict === 'dropped'), 'Jev said it is not about AI: every video is dropped');
 await S.setVerdict(db, {scope: 'creator', platform: 'YouTube', handle: 'Channel 0', verdict: 'in', jev_prob: 0.05, caption: 'Title vid00000000 Snippet'}, NOW);
 await S.setVerdict(db, {scope: 'creator', platform: 'YouTube', handle: 'Channel 1', verdict: 'in', jev_prob: 0.05}, NOW);
 await S.setVerdict(db, {scope: 'video', platform: 'YouTube', handle: 'Channel 1', video_id: 'youtube:vid00000001', verdict: 'out', jev_prob: 0.05}, NOW);
 list = await read(db);
 const by = id => list.find(v => v.id === 'youtube:' + id);
 assert.equal(outsideKept(by('vid00000000')), true, 'creator marked in: passes the niche part regardless of Jev');
 assert.deepEqual(by('vid00000000').owner_niche, {verdict: 'in', scope: 'creator'});
 assert.equal(by('vid00000000').deep.ai_tech, 0.05, "Jev's own number is kept, not rewritten");
 assert.equal(outsideKept(by('vid00000001')), false, 'the video verdict (out) beats the creator verdict (in)');
 assert.deepEqual(by('vid00000001').deep.screen.reasons, ['you said not your niche']);
 assert.equal(outsideKept(by('vid00000002')), false, 'no verdict: still Jev, who said no');
 assert.deepEqual(outsideCounts(list), {kept: 1, unsure: 0, dropped: 1, unchecked: 0, language: 0, short: 0, music: 0, owner_out: 1}, 'counted under your own reason, not under Jev drops');
 assert.match(leftOutLine(outsideCounts(list), 'today'), /1 you said not your niche/);
 // Undo: back to what Jev says.
 await S.clearVerdict(db, N.creatorVerdictId('YouTube', 'Channel 0'));
 await S.clearVerdict(db, N.videoVerdictId('youtube:vid00000001'));
 await S.clearVerdict(db, N.creatorVerdictId('YouTube', 'Channel 1'));
 list = await read(db);
 assert.equal(list.filter(outsideKept).length, 0, 'undone: Jev decides again, and it said no');
 assert.ok(list.every(v => !v.owner_niche), 'no word left on any video');
});

test('A creator the owner rejected is not asked about again, a video the owner rejected neither, and a stale label does not matter', async () => {
 const {db, sql} = database(); seedOutside(sql, 4);
 await S.setVerdict(db, {scope: 'creator', platform: 'YouTube', handle: 'Channel 0', verdict: 'out'}, NOW);
 await S.setVerdict(db, {scope: 'video', platform: 'YouTube', handle: 'Channel 1', video_id: 'youtube:vid00000001', verdict: 'out'}, NOW);
 const j = jev(() => 0.9);
 const run = await label(db, 10, j.fetcher);
 assert.equal(j.asked.length, 2, 'two of four videos were asked about');
 assert.deepEqual(j.asked.map(b => b.state.caption).sort(), ['Title vid00000002\nSnippet for vid00000002', 'Title vid00000003\nSnippet for vid00000003']);
 assert.equal(run.owner_skipped, 2);
 assert.equal(run.labeled, 2);
 // They stay out on the list with no Jev answer at all.
 const out = (await read(db)).find(v => v.id === 'youtube:vid00000000');
 assert.equal(out.deep, null);
 assert.equal(screenVerdict(out), 'dropped', 'left out under your word without any Jev answer');
 assert.equal(outsideKept(out), false);
 // The hourly reserve does not hold slots for them either.
 assert.equal(await O.outsideReserve(db, NOW), 0);
 // A second run asks nothing new.
 const again = await label(db, 10, j.fetcher);
 assert.equal(j.asked.length, 2); assert.equal(again.labeled, 0);
});

test('Competitor posts: a creator the owner rejected is skipped by the deep pass, and your verdict reaches their screen', async () => {
 const {db} = database();
 const row = (id, creator) => ({id, example: false, platform: 'Instagram', published_at: '2026-10-10T12:00:00.000Z', creator, own: false, sponsored: false, views: 1000, views_vs_floor: null, theme_tags: [], transcript: null, duration: null, raw: {caption: 'Caption of ' + id, text: null, description: null, title: null}, jev: null, current: false, readable: true});
 const rows = [row('p1', 'Rival A'), row('p2', 'Rival B')];
 const j = jev(() => 0.9);
 const niche = S.stateOf([{...verdict({scope: 'creator', platform: 'Instagram', handle: 'rival a', verdict: 'out'}), id: 'c:Instagram|rival a', video_id: null, created_at: ''}], 0.5);
 const run = await D.labelDeepPosts(db, {TYPESAFE_API_KEY: 'k'}, {now: NOW, cap: 10, days: 30, rows: async () => rows, fetcher: j.fetcher, niche});
 assert.equal(j.asked.length, 1, 'only Rival B was asked about');
 assert.equal(run.owner_skipped, 1);
 assert.equal(run.labeled, 1);
});

test('Examples reach Jev: the niche question carries them, a re-ask is capped, nearest the cut first, once per example set', async () => {
 const {db, sql} = database(); seedOutside(sql, 14);
 // Fourteen videos Jev was unsure about (0.46 to 0.59), asked before the owner said anything.
 const idx = state => Number(/vid(\d{8})/.exec(state.caption)[1]);
 const first = jev(state => 0.46 + idx(state) * 0.01);
 await label(db, 20, first.fetcher);
 assert.equal(first.asked.length, 14);
 assert.ok(first.asked.every(b => typeof b.questions.ai_tech.criteria.true === 'string'), 'no examples yet: the question is the old one');
 let list = await read(db);
 assert.equal(list.filter(v => v.deep.screen.verdict === 'unsure').length, 14);
 // The owner decides two videos from other channels; one yes and one no with captions give Jev its examples.
 await S.setVerdict(db, {scope: 'creator', platform: 'TikTok', handle: 'yes_creator', verdict: 'in', jev_prob: 0.5, caption: 'The oven just got a new feature, here is how it works'}, NOW);
 await S.setVerdict(db, {scope: 'creator', platform: 'TikTok', handle: 'no_creator', verdict: 'out', jev_prob: 0.5, caption: 'A packed lunch for a busy day'}, NOW);
 const version = (await S.readNiche(db)).examples.version;
 assert.notEqual(version, 'none');
 // The next hour re-asks at most REASK_PER_RUN, the closest to 0.5 first, and the question carries the examples.
 const second = jev(() => 0.92);
 const run = await label(db, 20, second.fetcher);
 assert.equal(second.asked.length, N.REASK_PER_RUN, 'capped');
 assert.equal(run.reasked, N.REASK_PER_RUN);
 assert.equal(run.labeled, 0, 'a re-ask is not a new label');
 // Nearest the cut first: of fourteen answers from 0.46 to 0.59, the ten closest to 0.5 (the first ten) are asked and the four furthest wait.
 assert.deepEqual(second.asked.map(b => idx(b.state)).sort((a, b) => a - b), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
 const q = second.asked[0].questions.ai_tech;
 assert.equal(q.criteria.true.examples_the_owner_marked_in_his_niche[0].account, '@yes_creator');
 assert.equal(q.criteria.false.examples_the_owner_marked_not_his_niche[0].account, '@no_creator');
 assert.ok(Object.keys(second.asked[0].questions).includes('ai_tech') && !Object.keys(second.asked[0].questions).includes('creative'), 'a re-ask sends the deep questions only, not the label questions');
 // The answers are stamped with the example set they were asked under.
 list = await read(db);
 assert.equal(list.filter(v => v.deep.niche_ex === version).length, N.REASK_PER_RUN);
 // The four left over go next hour; after that nothing is asked again for this set.
 const third = jev(() => 0.92);
 await label(db, 20, third.fetcher);
 assert.equal(third.asked.length, 4);
 const fourth = jev(() => 0.92);
 const quiet = await label(db, 20, fourth.fetcher);
 assert.equal(fourth.asked.length, 0, 'an unchanged example set asks nothing');
 assert.equal(quiet.reasked, 0);
 // Confident answers are never re-spent: change the set and only an unsure answer would be asked again (none are left unsure).
 await S.setVerdict(db, {scope: 'creator', platform: 'TikTok', handle: 'third', verdict: 'in', caption: 'Another caption about garden helpers for makers'}, NOW);
 const fifth = jev(() => 0.92);
 await label(db, 20, fifth.fetcher);
 assert.equal(fifth.asked.length, 0, 'every answer is confident now');
});

test('Re-asks respect the call cap and the failure memory, and the video the owner decided is not re-asked', async () => {
 const {db, sql} = database(); seedOutside(sql, 6);
 await label(db, 20, jev(() => 0.5).fetcher);
 await S.setVerdict(db, {scope: 'creator', platform: 'TikTok', handle: 'y', verdict: 'in', caption: 'The oven just got a new feature, here is how it works'}, NOW);
 await S.setVerdict(db, {scope: 'creator', platform: 'TikTok', handle: 'n', verdict: 'out', caption: 'A packed lunch for a busy day'}, NOW);
 await S.setVerdict(db, {scope: 'video', platform: 'YouTube', handle: 'Channel 0', video_id: 'youtube:vid00000000', verdict: 'in'}, NOW);
 const small = jev(() => 0.9);
 const run = await label(db, 3, small.fetcher);
 assert.equal(small.asked.length, 3, 'the call cap holds');
 assert.ok(!small.asked.some(b => b.state.caption.includes('vid00000000')), 'the owner decided that one');
 assert.equal(run.reasked, 3);
 // A re-ask that fails is remembered and backs off instead of being retried at once.
 let calls = 0;
 const bad = async () => {calls++; return Response.json({model: 'jev-test', answers: {}, usage: {input_tokens: 10}});};
 const failed = await label(db, 20, bad);
 assert.equal(failed.failed, calls);
 assert.ok(calls > 0);
 const book = JSON.parse(sql.prepare("SELECT detail FROM daily_jobs WHERE id='jev:failures:outside'").get().detail);
 assert.ok(Object.keys(book).some(k => k.startsWith('niche:')), 'recorded under its own ids');
 const before = calls;
 await label(db, 20, bad);
 assert.equal(calls, before, 'backed off: not retried in the same hour');
});

test('The Format radar: a not-my-niche reel is never asked about, and the rank rules know the new reason', async () => {
 const {db} = database();
 const reel = (id, channel) => ({id: 'ig-' + id, url: 'https://www.instagram.com/reel/' + id, title: 'Caption ' + id, description: 'Caption ' + id, channel_id: channel, channel, published_at: '2026-10-10T12:00:00.000Z', views: 90000, comments: 3, duration: 40, thumbnail: null, query: '#aitools', first_seen_at: '2026-10-11T00:00:00Z', last_seen_at: '2026-10-11T00:00:00Z', account: null, platform: 'Instagram', hashtags: [], audio: null, owner_name: channel});
 const picks = {talking: 'yes', skit: 'no', ai_generated: 'no', english: 'yes', hook_type: 'question', structure: 'single_tip', delivery: 'talking_head', account_kind: 'creator'};
 const asked = [];
 const fetcher = async (url, init) => {asked.push(JSON.parse(init.body)); const a = {in_niche: {type: 'noul', noul: 0.6}}; for (const [k, v] of Object.entries(picks)) a[k] = {type: 'choice', choice: v, confidence: 0.9}; return Response.json({model: 'jev-test', answers: a, usage: {input_tokens: 100}});};
 await S.setVerdict(db, {scope: 'creator', platform: 'Instagram', handle: 'Rejected', verdict: 'out'}, NOW);
 const videos = [reel('aaa', 'rejected'), reel('bbb', 'welcome')];
 const run = await FS.scoreFit(db, {TYPESAFE_API_KEY: 'k'}, videos, new Map(), {cap: 10, now: NOW, fetcher});
 assert.equal(asked.length, 1);
 assert.equal(asked[0].state.account.username, 'welcome');
 assert.equal(run.scored, 1);
 // The gate, the words and the counts.
 assert.deepEqual(R.OWNER_OUT_GATE, {verdict: 'left_out', reason: 'owner_niche'});
 assert.ok(R.LEFT_OUT.includes('owner_niche'));
 assert.equal(R.leftOutWord('owner_niche'), 'you said not your niche');
 assert.equal(R.leftOutLine({...R.noLeftOut(), owner_niche: 3}), '3 you said not your niche');
 assert.deepEqual([R.closeToNiche(0.2, {verdict: 'in'}), R.closeToNiche(0.9, {verdict: 'out'}), R.closeToNiche(0.6, null), R.closeToNiche(null, null), R.closeToNiche(0.45, null, 0.4)], [true, false, true, false, true]);
 assert.deepEqual(N.radarOwner(N.bookOf([{scope: 'creator', platform: 'Instagram', handle: 'rejected', verdict: 'out', video_id: null}]), {id: 'ig-aaa', channel: 'Rejected', platform: 'Instagram'}), {verdict: 'out', scope: 'creator'});
 assert.equal(O.RADAR_PREFIX, N.RADAR_VIDEO_PREFIX, 'one video id for Decode and the radar, so a verdict given on either applies to both');
 assert.deepEqual(N.radarOwner(N.bookOf([{scope: 'video', platform: 'YouTube', handle: 'c', video_id: 'radar:yt1', verdict: 'in'}]), {id: 'yt1', channel: 'c'}), {verdict: 'in', scope: 'video'}, 'a row with no platform is YouTube');
});

/* ------------------------------------------------------------ the store and the write path */

test('The store: a second click changes the answer, undo removes it, the first Jev number is kept, and a missing table reads as no verdicts', async () => {
 const {db, sql} = database();
 const id = await S.setVerdict(db, {scope: 'creator', platform: 'TikTok', handle: '@Someone', verdict: 'in', jev_prob: 0.4, caption: 'x'.repeat(500)}, NOW);
 assert.equal(id, 'c:TikTok|someone');
 await S.setVerdict(db, {scope: 'creator', platform: 'TikTok', handle: 'someone', verdict: 'out', jev_prob: 0.9}, new Date(NOW.getTime() + 1000));
 const rows = await S.readVerdicts(db);
 assert.equal(rows.length, 1);
 assert.deepEqual([rows[0].verdict, rows[0].jev_prob, rows[0].handle], ['out', 0.4, 'someone'], 'the answer changed; what Jev said when the owner first decided stays');
 assert.ok(rows[0].caption.length <= 200 && rows[0].caption.endsWith('…'));
 assert.equal(await S.clearVerdict(db, id), true);
 assert.equal(await S.clearVerdict(db, id), false);
 assert.deepEqual(await S.readVerdicts(db), []);
 // Probabilities outside 0..1 or not numbers are not stored.
 await S.setVerdict(db, {scope: 'creator', platform: 'TikTok', handle: 'a', verdict: 'in', jev_prob: 7}, NOW);
 await S.setVerdict(db, {scope: 'creator', platform: 'TikTok', handle: 'b', verdict: 'in', jev_prob: NaN}, NOW);
 assert.deepEqual((await S.readVerdicts(db)).map(r => r.jev_prob).sort(), [1, null]);
 assert.equal(await S.writeCut(db, 0.99), 0.65);
 assert.equal(await S.readCut(db), 0.65);
 assert.equal(await S.writeCut(db, 0.01), 0.35);
 sql.exec('DROP TABLE niche_verdicts');
 assert.deepEqual(await S.readVerdicts(db), [], 'a database without migration 0018 reads as no verdicts');
 assert.equal((await S.readNiche(db)).examples.version, 'none');
});

test('Only the owner action writes verdicts: nothing in lib, app or the agent tools touches the table anywhere else', () => {
 const files = dir => readdirSync(new URL('../' + dir, import.meta.url), {recursive: true}).filter(f => /\.(ts|tsx|json)$/.test(f)).map(f => dir + '/' + f.replaceAll('\\', '/'));
 const writers = [];
 for (const f of [...files('lib'), ...files('app'), ...files('worker'), ...files('mcp/src')]) {
  const text = readFileSync(new URL('../' + f, import.meta.url), 'utf8');
  if (/niche_verdicts/.test(text) || /setVerdict|clearVerdict/.test(text)) writers.push(f);
 }
 assert.deepEqual(writers.sort(), ['app/api/decode/route.ts', 'lib/niche-store.ts'], 'the store, and the one owner route that calls it');
 const tools = readFileSync(new URL('../mcp/src/agent-tools.json', import.meta.url), 'utf8');
 assert.ok(!/niche_mark|niche_clear|niche_cut|niche_verdict/i.test(tools), 'no agent tool can write or even name a niche verdict');
 for (const f of files('app/api/agent')) assert.ok(!/niche-store|setVerdict/.test(readFileSync(new URL('../' + f, import.meta.url), 'utf8')), f);
});

test('The migration is 0018_niche_verdicts and the schema matches it', () => {
 const journal = JSON.parse(readFileSync(new URL('../drizzle/meta/_journal.json', import.meta.url), 'utf8'));
 assert.ok(journal.entries.some(e => e.tag === '0018_niche_verdicts'), 'later migrations may follow it');
 const sql = readFileSync(new URL('../drizzle/0018_niche_verdicts.sql', import.meta.url), 'utf8');
 for (const col of ['id', 'scope', 'platform', 'handle', 'video_id', 'verdict', 'jev_prob', 'caption', 'created_at', 'updated_at']) assert.match(sql, new RegExp('`' + col + '`'));
});

test('Pill and panel wording never names a setting, and the cut line says how much agreed', () => {
 assert.equal(ownerPill(null), 'Your call');
 assert.equal(ownerPill({verdict: 'out', scope: 'video'}), 'You: not my niche (this video)');
 assert.equal(ownerPill({verdict: 'in', scope: 'creator'}), 'You: in my niche');
 for (const f of ['components/content-workspace/niche-feedback.tsx', 'lib/content-workspace/niche-copy.ts']) assert.ok(!/[A-Z]{3,}_[A-Z_]{3,}/.test(readFileSync(new URL('../' + f, import.meta.url), 'utf8').replace(/\b(JSON|API|VERDICT_WORDS)\b/g, '')), f + ' prints no env var name');
});
