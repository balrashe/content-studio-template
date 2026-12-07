import test from 'node:test';
import assert from 'node:assert/strict';
import {sponsorSignal, isSponsored} from '../lib/sponsored.ts';
import {compute} from '../lib/model.ts';

test('Explicit platform flags mark a post as sponsored', () => {
 assert.equal(isSponsored({isPaidPartnership: true}), true);
 assert.equal(isSponsored({isPaidContent: true}), true);
 assert.equal(isSponsored({paidPartnership: true}), true);
 // False is the common case and must never be read as truthy.
 assert.equal(isSponsored({isPaidPartnership: false}), false);
});

test('A brand-partner hashtag on a competitor ad is caught', () => {
 // Invented metrics, a brand-partner hashtag.
 const raw = {id: '3723178706126240562', views: 500000, likes: 1000, hashtags: ['examplebrandpartner', 'ai']};
 const signal = sponsorSignal(raw);
 assert.equal(signal.sponsored, true);
 assert.match(signal.reason, /examplebrandpartner/);
});

test('Disclosure hashtags and phrases are caught', () => {
 assert.equal(isSponsored({hashtags: ['ad']}), true);
 assert.equal(isSponsored({hashtags: ['#Sponsored']}), true);
 assert.equal(isSponsored({hashtags: [{name: 'gifted'}]}), true);
 assert.equal(isSponsored({caption: 'Paid partnership with ExampleBrand'}), true);
 assert.equal(isSponsored({text: 'sponsored by Notion'}), true);
});

test('The bare word partner is not a sponsorship signal', () => {
 // 38 posts in the live data contain "partner" in ordinary speech. Treating that as a
 // disclosure would hide real competitor wins.
 assert.equal(isSponsored({caption: 'partner with your team on this'}), false);
 assert.equal(isSponsored({hashtags: ['partner']}), false);
 assert.equal(isSponsored({caption: 'my co-founder and partner'}), false);
});

test('Missing, malformed and empty records are not sponsored', () => {
 for (const raw of [null, undefined, 'string', 42, [], {}, {hashtags: null}, {hashtags: [null, 7]}]) {
  assert.equal(isSponsored(raw), false);
 }
});

// A paid partnership must not be read as a content signal anywhere in the model: not as an
// outlier, and not as part of the baseline other posts are judged against.
const base = () => ({
 id: 'p', account_id: 'example_creator_three-TikTok', platform: 'TikTok', creator: 'example_creator_three',
 own: false, published_at: '2026-09-05T12:00:00.000Z', observed_at: '2026-09-05T12:00:00.000Z',
 url: null, views: 1000, likes: null, comments: null, saves: null, hook: null, hook_source: null,
 transcript: null, transcript_source: null, transcript_segments: [], format_class: 'other',
 cta_type: null, cta_keyword: null, theme: null, theme_tags: [], human_reviewed: false,
 duration: null, on_screen: null, beats: [], beats_source: null, why: null, missing_reason: null,
 sponsored: false, sponsored_reason: null, example: false, baseline: null, baseline_n: 0,
 views_vs_floor: null, is_outlier: null, raw: {}
});
const older = (days, over = {}) => ({...base(), id: `old-${days}-${over.views ?? 'x'}`, published_at: new Date(Date.parse('2026-09-05T12:00:00.000Z') - days * 86400000).toISOString(), ...over});

test('A sponsored post is measured but not judged: is_outlier is null, never false', () => {
 const history = Array.from({length: 12}, (_, i) => older(i + 1, {views: 1000}));
 const [organic, paid] = compute([
  {...base(), id: 'organic', views: 90000},
  {...base(), id: 'paid', views: 90000, sponsored: true, sponsored_reason: 'Brand partnership hashtag #examplebrandpartner.'},
  ...history
 ]);
 // Same views, same account, same baseline. Only the disclosure differs.
 assert.equal(organic.is_outlier, true);
 assert.equal(paid.is_outlier, null);
 assert.equal(paid.views_vs_floor, organic.views_vs_floor);
 assert.match(paid.missing_reason, /reach was bought/);
 assert.match(paid.missing_reason, /examplebrandpartner/);
});

test('An own sponsored post is held back too, however far past the absolute threshold it is', () => {
 const [paid] = compute([{...base(), id: 'own-paid', own: true, platform: 'Instagram', account_id: 'your_handle-Instagram', views: 500000, sponsored: true, sponsored_reason: 'Platform flagged this as a paid partnership (isPaidPartnership).'}]);
 assert.equal(paid.is_outlier, null);
});

test('The reason is appended once, so recomputing on every read does not repeat it', () => {
 const once = compute([{...base(), sponsored: true, sponsored_reason: 'Sponsorship disclosure hashtag #ad.', missing_reason: 'saves unavailable in source'}])[0];
 const twice = compute([once])[0];
 assert.equal(twice.missing_reason, once.missing_reason);
 assert.ok(once.missing_reason.startsWith('saves unavailable in source; '));
});

test('Sponsored posts are kept out of the competitor baseline they would otherwise inflate', () => {
 // Eleven ordinary posts plus one bought million-view post. Including the ad would drag the
 // median up and hide the creator's genuine win.
 const history = [...Array.from({length: 11}, (_, i) => older(i + 2, {views: 1000})), older(1, {views: 500000, sponsored: true, sponsored_reason: 'Brand partnership hashtag #examplebrandpartner.'})];
 const withAd = compute([{...base(), id: 'candidate', views: 4000}, ...history])[0];
 // Only 11 unsponsored prior posts remain, one short of the required window.
 assert.equal(withAd.baseline_n, 11);
 assert.equal(withAd.baseline, null);
 assert.equal(withAd.is_outlier, null);
 // With a twelfth genuine post the window closes and the median is the organic one, not the ad's.
 const complete = compute([{...base(), id: 'candidate', views: 4000}, ...history, older(13, {views: 1000})])[0];
 assert.equal(complete.baseline_n, 12);
 assert.equal(complete.baseline, 1000);
 assert.equal(complete.is_outlier, true);
});
