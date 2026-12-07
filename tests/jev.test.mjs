import test from 'node:test';
import assert from 'node:assert/strict';
import {QUESTIONS, LABEL_VERSION, JEV_ENDPOINT, applyJev, inputHash, jevFit, labelMany, labelPost, needsLabel, stateOf} from '../lib/jev.ts';
import {taxonomy, NO_THEME_REASON} from '../lib/themes.ts';

const post = (over = {}) => ({
 id: 'instagram:1', account_id: 'x-Instagram', creator: 'someone', platform: 'Instagram', own: false, example: false,
 published_at: '2026-09-30T12:00:00.000Z', url: 'https://www.instagram.com/p/1/', views: 1000, likes: 10, comments: 1, saves: null,
 hook: null, hook_source: null, transcript: null, transcript_source: null, transcript_segments: [], format_class: 'comment-gate',
 cta_type: 'keyword_comment', cta_keyword: 'SITES', theme: 'AI tools', theme_tags: ['ai'], human_reviewed: false, duration: 30,
 on_screen: null, beats: [], beats_source: null, why: null, sponsored: false, sponsored_reason: null, missing_reason: null,
 baseline: null, baseline_n: 0, views_vs_floor: null, is_outlier: null, observed_at: '2026-09-30T12:00:00.000Z',
 raw: {caption: 'If you want cheap seeds, these 3 shops are hidden. Comment SEEDS'}, ...over
});

const answer = (over = {}) => ({
 model: 'jev-1.13.0',
 answers: {
  theme: {type: 'choice', choice: 'ai-business', confidence: 0.9, probabilities: {}},
  visual: {type: 'choice', choice: 'talking head', confidence: 0.8, probabilities: {}},
  structure: {type: 'choice', choice: 'list', confidence: 0.85, probabilities: {}},
  niche_fit: {type: 'noul', noul: 0.8},
  creative: {type: 'choice', choice: 'save_these', confidence: 0.9, probabilities: {}},
  comment_gate: {type: 'noul', noul: 0.95},
  ...over
 },
 usage: {input_tokens: 400, output_tokens: 40}
});

const fakeFetch = (bodies, seen = []) => async (url, init) => {
 seen.push({url, init: {...init, body: JSON.parse(init.body)}});
 const next = bodies.shift();
 if (typeof next === 'number') return new Response('{"detail":"busy"}', {status: next});
 return new Response(JSON.stringify(next), {status: 200});
};

test('The theme question offers every curated theme plus none, and nothing else', () => {
 assert.deepEqual(Object.keys(QUESTIONS.theme.criteria).sort(), [...taxonomy.map(t => t.id), 'none'].sort());
 for (const meaning of Object.values(QUESTIONS.theme.criteria)) assert.ok(meaning.length > 20);
});

test('The request matches the documented API shape and never sends the creator name', async () => {
 const seen = [];
 await labelPost(post(), 'k', {fetcher: fakeFetch([answer()], seen)});
 assert.equal(seen[0].url, JEV_ENDPOINT);
 assert.equal(seen[0].init.headers.Authorization, 'Bearer k');
 assert.equal(seen[0].init.body.model, 'jev-latest');
 assert.deepEqual(Object.keys(seen[0].init.body.questions), ['theme', 'visual', 'structure', 'creative', 'comment_gate', 'niche_fit']);
 assert.ok(!JSON.stringify(seen[0].init.body.state).includes('someone'));
});

test('A label records what was asked, and is reused until the text changes', async () => {
 const p = post();
 assert.equal(needsLabel(p), true);
 const labels = await labelPost(p, 'k', {fetcher: fakeFetch([answer()])});
 assert.equal(labels.v, LABEL_VERSION);
 assert.equal(labels.hash, inputHash(p));
 assert.equal(labels.theme_id, 'ai-business');
 const labelled = {...p, jev: labels};
 assert.equal(needsLabel(labelled), false);
 assert.equal(needsLabel({...labelled, transcript: 'now we have a script'}), true);
 assert.equal(needsLabel({...labelled, jev: {...labels, v: LABEL_VERSION - 1}}), true);
});

test('Posts with nothing to read and synthetic examples are never sent', () => {
 assert.equal(needsLabel(post({raw: {}})), false);
 assert.equal(needsLabel(post({example: true})), false);
 assert.equal(needsLabel(post({raw: {}, transcript: 'spoken words'})), true);
});

test('Transcript text is capped so one long script cannot dominate the bill', () => {
 assert.equal(stateOf(post({transcript: 'x'.repeat(10000)})).transcript.length, 3000);
});

test('A confident label sets format and theme; a confident none clears a coincidental theme', async () => {
 const labels = await labelPost(post(), 'k', {fetcher: fakeFetch([answer()])});
 const applied = applyJev({...post(), jev: labels});
 assert.equal(applied.format_class, 'list');
 assert.equal(applied.theme, 'AI for business');
 const none = await labelPost(post(), 'k', {fetcher: fakeFetch([answer({theme: {type: 'choice', choice: 'none', confidence: 0.95, probabilities: {}}})])});
 const cleared = applyJev({...post(), jev: none});
 assert.equal(cleared.theme, null);
 assert.ok(cleared.missing_reason.includes(NO_THEME_REASON));
});

test('Low confidence, a human review and a carousel all keep the existing value', async () => {
 const weak = await labelPost(post(), 'k', {fetcher: fakeFetch([answer({visual: {type: 'choice', choice: 'screen', confidence: 0.3, probabilities: {}}, structure: {type: 'choice', choice: 'single', confidence: 0.9, probabilities: {}}, theme: {type: 'choice', choice: 'security', confidence: 0.4, probabilities: {}}})])});
 const kept = applyJev({...post(), jev: weak});
 assert.equal(kept.format_class, 'comment-gate');
 assert.equal(kept.theme, 'AI tools');
 const strong = await labelPost(post(), 'k', {fetcher: fakeFetch([answer()])});
 assert.deepEqual(applyJev({...post({human_reviewed: true}), jev: strong}).format_class, 'comment-gate');
 assert.equal(applyJev({...post({format_class: 'carousel'}), jev: strong}).format_class, 'carousel');
});

test('The transcript screen uses niche fit when labelled and falls back otherwise', async () => {
 assert.equal(jevFit(post()), null);
 const outside = await labelPost(post(), 'k', {fetcher: fakeFetch([answer({niche_fit: {type: 'noul', noul: 0.1}})])});
 assert.equal(jevFit({...post(), jev: outside}).fits, false);
 const inside = await labelPost(post(), 'k', {fetcher: fakeFetch([answer()])});
 assert.equal(jevFit({...post(), jev: inside}).fits, true);
});

test('Rate limits are retried, other failures are reported per post without leaking the key', async () => {
 const retried = await labelPost(post(), 'k', {fetcher: fakeFetch([429, answer()])});
 assert.equal(retried.structure, 'list');
 const out = await labelMany([post({id: 'a'}), post({id: 'b'})], 'secret-key', {concurrency: 1, fetcher: fakeFetch([answer(), 401])});
 assert.ok('labels' in out[0]);
 assert.match(out[1].error, /401/);
 assert.ok(!out[1].error.includes('secret-key'));
});

test('Structure names the format when it is a list or ranking, otherwise what is on screen does', async () => {
 const single = await labelPost(post(), 'k', {fetcher: fakeFetch([answer({structure: {type: 'choice', choice: 'single', confidence: 0.9, probabilities: {}}, visual: {type: 'choice', choice: 'screen', confidence: 0.75, probabilities: {}}})])});
 assert.equal(applyJev({...post(), jev: single}).format_class, 'screen');
 const unclear = await labelPost(post(), 'k', {fetcher: fakeFetch([answer({structure: {type: 'choice', choice: 'single', confidence: 0.9, probabilities: {}}, visual: {type: 'choice', choice: 'other', confidence: 0.9, probabilities: {}}})])});
 assert.equal(applyJev({...post(), jev: unclear}).format_class, 'comment-gate');
});

test('Version 2 asks for the creative formula and the comment gate, and older labels are asked again', async () => {
 const {CREATIVE_FORMATS} = await import('../lib/creative-formats.ts');
 assert.deepEqual(Object.keys(QUESTIONS.creative.criteria).sort(), [...CREATIVE_FORMATS.map(f => f.id), 'none'].sort());
 const labels = await labelPost(post(), 'k', {fetcher: fakeFetch([answer()])});
 assert.equal(labels.creative, 'save_these');
 assert.equal(labels.comment_gate, 0.95);
 assert.equal(needsLabel({...post(), jev: {...labels, v: 1}}), true);
});

test('An unexpected answer shape is an error, not a silent guess', async () => {
 await assert.rejects(labelPost(post(), 'k', {fetcher: fakeFetch([{model: 'jev', answers: {}}])}), /unexpected answer shape/);
});

test('A niche rejection about older text is not reused: the transcript screen falls back until Jev asks again', async () => {
 const outside = await labelPost(post(), 'k', {fetcher: fakeFetch([answer({niche_fit: {type: 'noul', noul: 0.05}})])});
 assert.equal(jevFit({...post(), jev: outside}).fits, false);
 // The caption was rewritten into an on-niche video after the label was stored.
 assert.equal(jevFit({...post({raw: {caption: 'How slugs find your lettuce and how to stop them'}}), jev: outside}), null);
});
