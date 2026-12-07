// Paid posts that say so in their first words or in a caption hashtag ("Ad.", "Anzeige |", "#ad") are set aside, and ordinary
// words that merely start the same way are not. A false positive hides a real competitor win; a miss ranks an advert as organic.
import test from 'node:test';
import assert from 'node:assert/strict';
import {sponsorSignal, isSponsored} from '../lib/sponsored.ts';

test('a caption that opens with an advertising label is paid, in English and German', () => {
 for (const text of [
  'Ad. Mit @examplebrand.de gießt sich mein Balkon ab heute von allein',
  'Ad | Schreib „TOMATE“ in die Kommentare und der Plan landet bei dir',
  'Anzeige | „BEET“ kommentieren, Saatliste kommt per Nachricht',
  'Werbung: neues Tool im Test',
  'Werbung/Anzeige. Heute zeige ich dir',
  'AD: try this',
  '(Ad) New tool',
  '[Anzeige] Mein Setup',
  '🔴 Ad. New tool',
  '"Ad." in quotes',
  'Sponsored - the tool I use',
  'Sponsored: a free trial',
  'Ad\nSecond line',
  'Ad',
 ]) assert.equal(isSponsored({text}), true, text);
});

test('the same label is found in a caption, a title or a description field, and the reason names it', () => {
 for (const field of ['text', 'caption', 'title', 'description']) assert.equal(isSponsored({[field]: 'Anzeige | x'}), true, field);
 assert.match(sponsorSignal({caption: 'Ad. text'}).reason, /advertising label/);
});

test('words that only start like a label are not paid', () => {
 for (const text of [
  'Add this to your setup',
  'Adobe for beekeepers gives it hands',
  'ad-free browsing is back',
  'Ad blockers are dead',
  'Ad.com is a real site',
  'Adding context to Claude',
  'Advanced prompting in 60 seconds',
  'Anzeigen schalten mit Rasen',
  'Werbung ist out, sagt sie',
  'Sponsoring is complicated',
  'Dad. Mum. Grandma.',
  'Bad. Good. Better.',
  'How to run an ad campaign. Ad spend explained',
  'Comment "ADS" and I will send the guide',
  '',
 ]) assert.equal(isSponsored({text}), false, text);
});

test('a label in the middle of a caption is not an opening label', () => {
 assert.equal(isSponsored({text: 'My honest take. Ad. is a word'}), false);
});

test('an #ad style hashtag typed into the caption is paid, a topic hashtag is not', () => {
 assert.equal(isSponsored({caption: 'comment "pdf" and I will send it  #ai #ad #buildwithai'}), true);
 assert.equal(isSponsored({caption: '#Ad check this out'}), true);
 assert.equal(isSponsored({caption: 'prompts below #ai #examplepartner'}), true);
 assert.equal(isSponsored({caption: 'prompts #chatbot_partner #ai'}), true);
 assert.equal(isSponsored({caption: 'link in bio #SponsoredByExampleHost'}), true);
 assert.equal(isSponsored({caption: 'made with a tool #paidpartnership'}), true);
 assert.equal(isSponsored({caption: 'neu #werbung #anzeige'}), true);
 // Look-alikes and topic tags.
 for (const caption of ['#add to cart #adobe #adcreative #advice', 'tips #ads #marketing', '#notsponsored just my opinion', '#gifted by nobody', 'no hashtag here', '#partner', 'email me #ad2 #radio']) {
  assert.equal(isSponsored({caption}), false, caption);
 }
});

test('the platform flag, the hashtags array and the old phrases still work, and an unpaid post stays unpaid', () => {
 assert.equal(isSponsored({isPaidPartnership: true, caption: 'plain'}), true);
 assert.equal(isSponsored({hashtags: ['ad']}), true);
 assert.equal(isSponsored({caption: 'Paid partnership with @brand'}), true);
 assert.equal(isSponsored({caption: 'Comment "CODE" and I will send you the link'}), false);
 assert.equal(isSponsored({hashtags: ['notsponsored']}), false);
});

test('the Instagram copy of an ad is flagged without the platform flag, like its TikTok twin', () => {
 const caption = 'Ad. Mit @examplebrand.de gießt sich mein Balkon ab heute von allein, und die Nachbarn fragen schon nach.';
 assert.equal(isSponsored({caption, isPaidPartnership: false}), true);
 assert.equal(isSponsored({text: caption, isPaidPartnership: true}), true);
});
