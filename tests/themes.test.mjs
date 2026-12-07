import test from 'node:test';
import assert from 'node:assert/strict';
import {classifyTheme, hashtagsOf, isIgnoredTag, taxonomy, themeFromPost, NO_THEME_REASON} from '../lib/themes.ts';
import {withReason, withoutReason} from '../lib/model.ts';
import {deriveStored as derive} from '../lib/heuristics.ts';

const post = (over = {}) => ({
 id: 'test', theme: null, theme_tags: [], transcript: null, transcript_segments: [], beats: [],
 human_reviewed: false, missing_reason: null, raw: {}, ...over
});

test('The taxonomy is well formed: unique ids and labels, no keyword shadowing another', () => {
 assert.equal(new Set(taxonomy.map(t => t.id)).size, taxonomy.length);
 assert.equal(new Set(taxonomy.map(t => t.label)).size, taxonomy.length);
 for (const theme of taxonomy) {
  // Keywords are matched as prefixes, so a term that is a prefix of a sibling would score the
  // same word twice and silently double that theme's weight.
  for (const a of theme.keywords) {
   for (const b of theme.keywords) {
    if (a !== b) assert.ok(!b.startsWith(a), `${theme.id}: "${a}" shadows "${b}"`);
   }
  }
 }
});

test('Reach, niche, handle and sponsorship tags never become a theme', () => {
 const noise = ['viral', 'fyp', 'foryou', 'trending', 'explore', 'reels', 'tiktok', 'instagram', 'shorts', 'ai', 'ki', 'tech', 'your_handle', 'example_creator_three', 'examplebrandcreator', 'zapierpartner', 'examplebrandpartner', 'ad'];
 for (const tag of noise) assert.equal(isIgnoredTag(tag), true, tag);
 const match = classifyTheme({tags: noise});
 assert.equal(match.id, null);
 assert.equal(match.label, null);
 assert.equal(match.score, 0);
});

test('A curated tag or a caption phrase produces the theme, and both together outrank one', () => {
 assert.equal(classifyTheme({tags: ['cybersecurity']}).id, 'security');
 assert.equal(classifyTheme({text: 'a prompt injection slipped past their filters'}).id, 'security');
 assert.equal(classifyTheme({tags: ['claudecode']}).id, 'agentic-coding');
 // A hashtag is an explicit declaration, so it weighs more than an incidental mention.
 assert.ok(classifyTheme({tags: ['cybersecurity']}).score > classifyTheme({text: 'phishing'}).score);
});

test('A hashtag is counted once, not again as a caption keyword', () => {
 const tagged = classifyTheme({tags: ['chatgpt'], text: '#chatgpt'});
 const bare = classifyTheme({tags: ['chatgpt'], text: ''});
 assert.equal(tagged.score, bare.score);
 assert.deepEqual(tagged.signals, ['#chatgpt']);
});

test('Ties are broken by taxonomy order, never by iteration order', () => {
 // One tag each for two themes. Security is declared first, so it keeps the tie.
 const order = taxonomy.map(t => t.id);
 assert.ok(order.indexOf('security') < order.indexOf('ai-tools'));
 assert.equal(classifyTheme({tags: ['cybersecurity', 'chatgpt']}).id, 'security');
 // Reversing the input must not change the answer.
 assert.equal(classifyTheme({tags: ['chatgpt', 'cybersecurity']}).id, 'security');
});

test('Scoring is stable: the same post always lands on the same theme', () => {
 const raw = {caption: 'Two goats walk into a repo #claudecode #chatgpt #github #viral', hashtags: ['claudecode', 'chatgpt', 'github', 'viral']};
 const first = themeFromPost(raw);
 for (let i = 0; i < 50; i++) {
  const again = themeFromPost({hashtags: [...raw.hashtags].reverse(), caption: raw.caption});
  assert.equal(again.id, first.id);
  assert.deepEqual(again.signals, first.signals);
 }
});

test('Hashtags are read from the actor array, the object form and the caption alike', () => {
 assert.deepEqual(hashtagsOf({hashtags: ['#AI', 'Claude']}).sort(), ['ai', 'claude']);
 assert.deepEqual(hashtagsOf({tags: [{name: 'infosec'}]}), ['infosec']);
 assert.deepEqual(hashtagsOf({caption: 'shipping it #cybersecurity'}), ['cybersecurity']);
 for (const raw of [null, undefined, 'string', 42, [], {}, {hashtags: null}, {hashtags: [null, 7]}]) {
  assert.deepEqual(hashtagsOf(raw), []);
 }
});

test('A post that matches nothing keeps a null theme and says why', () => {
 const out = derive(post({raw: {caption: 'Gym walker #viral #fyp'}, theme_tags: ['viral', 'fyp']}));
 assert.equal(out.theme, null);
 assert.equal(out.missing_reason, NO_THEME_REASON);
 // The reason survives a second pass without being repeated.
 assert.equal(derive(out).missing_reason, NO_THEME_REASON);
});

test('A theme reason is appended to an existing reason and removed once a theme is found', () => {
 const measured = 'saves unavailable in source';
 const unthemed = derive(post({missing_reason: measured, raw: {caption: 'nothing on topic here'}}));
 assert.equal(unthemed.missing_reason, `${measured}; ${NO_THEME_REASON}`);
 // The same row, once its caption carries a real signal, keeps the metric reason and drops the theme one.
 const themed = derive({...unthemed, raw: {caption: 'a phishing kit that skipped two-factor'}});
 assert.equal(themed.theme, 'Security');
 assert.equal(themed.missing_reason, measured);
 assert.equal(withoutReason(measured, NO_THEME_REASON), measured);
 assert.equal(withReason(null, NO_THEME_REASON), NO_THEME_REASON);
});

test('A human-reviewed post never has its theme rewritten by the derivation', () => {
 const reviewed = post({human_reviewed: true, theme: 'Something you chose', raw: {caption: 'claude code and cursor #claudecode'}});
 assert.equal(derive(reviewed).theme, 'Something you chose');
 // Including when the human deliberately left it empty.
 assert.equal(derive({...reviewed, theme: null}).theme, null);
});

test('The owner editorial lane is separable: security, agentic coding and tools do not collapse', () => {
 // Shapes only.
 assert.equal(themeFromPost({caption: 'a locksmith says a cyber breach starts at the garage door. the report showed it', hashtags: ['shorts']}).id, 'security');
 assert.equal(themeFromPost({caption: 'Better soil changed how I plant', hashtags: ['claude', 'claudeskills', 'viral', 'ai']}).id, 'agentic-coding');
 assert.equal(themeFromPost({caption: 'Nano Banana is unreal', hashtags: ['nanobanana', 'aitools', 'fyp']}).id, 'ai-tools');
});

test('A transcript contributes signals that the caption alone does not carry', () => {
 const raw = {caption: 'watch this'};
 assert.equal(themeFromPost(raw).id, null);
 assert.equal(themeFromPost(raw, {transcript: 'we automate the whole workflow with an ai helper'}).id, 'ai-agents');
});
