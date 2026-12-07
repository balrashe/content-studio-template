import test from 'node:test';
import assert from 'node:assert/strict';
import {reviewForTranscription,eligibleForTranscription,selectForTranscription,storedSponsorship,transcriptCap,NO_BASELINE_MIN_VIEWS,TRANSCRIPT_LIMIT,isTranscribable,applyTranscript} from '../lib/transcripts.ts';
import {beatsFromSegments} from '../lib/beats.ts';
import {sponsorSignal} from '../lib/sponsored.ts';
import {floorConfig} from '../lib/model.ts';

// The check app/api/transcribe/route.ts hands to a run: the live detector first, the verdict
// ingest stored on the row second. Kept identical here so the tests exercise the real path.
const sponsored=post=>sponsorSignal(post.raw).reason??storedSponsorship(post);

// A competitor post as it comes out of the payload column. Every eligibility test starts here and
// changes one field, so what is actually under test stays visible.
const post=(over={})=>({id:'p1',account_id:'c-Instagram',platform:'Instagram',creator:'c',own:false,example:false,
 published_at:'2026-08-01T12:00:00.000Z',url:'https://www.instagram.com/reel/ABC123/',views:1000,
 transcript:null,transcript_source:null,transcript_segments:[],views_vs_floor:null,is_outlier:null,
 human_reviewed:false,hook:null,hook_source:null,raw:{},...over});
const proven=(over={})=>post({views_vs_floor:5,is_outlier:true,...over});
const ids=posts=>eligibleForTranscription(posts,sponsored).map(c=>c.id);
const review=posts=>reviewForTranscription(posts,sponsored);

// lib/transcripts.ts writes this number out instead of importing floorConfig, because node's type
// stripper cannot follow an extensionless relative import in a module the tests load directly.
// This assertion is what keeps the two from drifting apart.
test('The no-baseline bar is the absolute outlier threshold, not a second number',()=>{
 assert.equal(NO_BASELINE_MIN_VIEWS,floorConfig.own_outlier_absolute);
 assert.equal(NO_BASELINE_MIN_VIEWS,50000);
});

// The whole point of the widening: a creator needs 12 prior posts before a median means anything,
// so their biggest video arrives with is_outlier null and used to be skipped.
test('A high-view competitor post with no baseline is now eligible',()=>{
 const big=post({id:'no-baseline',platform:'TikTok',url:'https://www.tiktok.com/@example_creator_three/video/3723178706126240562',views:11035903,is_outlier:null});
 assert.deepEqual(ids([big]),['no-baseline']);
 // The bar is absolute, and a post just under it is still not worth paying for.
 assert.deepEqual(ids([post({id:'at-bar',views:NO_BASELINE_MIN_VIEWS})]),['at-bar']);
 assert.deepEqual(ids([post({id:'under',views:NO_BASELINE_MIN_VIEWS-1})]),[]);
 assert.deepEqual(ids([post({id:'no-views',views:null})]),[]);
});

test('A measured non-outlier stays out however many views it has',()=>{
 // is_outlier false means a baseline exists and the evidence says no. Raw views are the fallback
 // only when there is no computed ratio at all.
 assert.deepEqual(ids([post({id:'measured',views:9000000,is_outlier:false})]),[]);
});

test('Confirmed outliers rank ahead of unproven high-view posts',()=>{
 const picked=ids([
  post({id:'huge-unproven',views:9000000}),
  proven({id:'weak-outlier',views:9000,views_vs_floor:3}),
  proven({id:'strong-outlier',views:40000,views_vs_floor:9}),
  post({id:'big-unproven',views:600000})
 ]);
 // A small cap should spend on measured evidence first, then on the biggest raw numbers.
 assert.deepEqual(picked,['strong-outlier','weak-outlier','huge-unproven','big-unproven']);
});

test('A post that already has a transcript is never selected again',()=>{
 // Re-transcribing is money spent on a script we already own.
 assert.deepEqual(ids([proven({id:'done',transcript:'we already paid for this'})]),[]);
 assert.deepEqual(ids([post({id:'done-unproven',views:9000000,transcript:'already here'})]),[]);
 const {skipped}=review([proven({id:'done',transcript:'already here'})]);
 // Not a refusal to report either: it is simply finished work.
 assert.deepEqual(skipped,[]);
});

test('A sponsored post is never selected and says why',()=>{
 // Invented metrics, a brand-partner hashtag.
 const ad=post({id:'ad',platform:'TikTok',url:'https://www.tiktok.com/@example_creator_three/video/3723178706126240562',views:500000,raw:{hashtags:['examplebrandpartner','ai'],likes:284}});
 assert.deepEqual(ids([ad]),[]);
 const {skipped}=review([ad]);
 assert.equal(skipped.length,1);
 assert.equal(skipped[0].id,'ad');
 assert.match(skipped[0].reason,/examplebrandpartner/);
 // A confirmed outlier that is an ad is refused on the same grounds; bought reach is not a signal.
 assert.deepEqual(ids([proven({id:'ad-outlier',raw:{isPaidPartnership:true}})]),[]);
 // Ingest may record the verdict on the post itself for rows whose raw record says nothing.
 const flagged=proven({id:'flagged',sponsored:true,sponsored_reason:'Owner marked this as an ad.'});
 assert.deepEqual(ids([flagged]),[]);
 assert.equal(review([flagged]).skipped[0].reason,'Owner marked this as an ad.');
 // Without a live detector a run falls back to the stored verdict alone, which is why
 // transcribeOutliers requires the caller to supply one.
 assert.deepEqual(eligibleForTranscription([flagged]).map(c=>c.id),[]);
 assert.deepEqual(eligibleForTranscription([ad]).map(c=>c.id),['ad']);
});

test('YouTube is skipped with a reason rather than failing silently',()=>{
 assert.equal(isTranscribable('YouTube'),false);
 const yt=post({id:'yt',platform:'YouTube',url:'https://www.youtube.com/shorts/abc',views:900000});
 assert.deepEqual(ids([yt]),[]);
 const {skipped}=review([yt]);
 assert.deepEqual(skipped,[{id:'yt',platform:'YouTube',reason:'No transcript actor is wired up for YouTube.'}]);
});

test('A post with no source URL is reported, not dropped',()=>{
 const {candidates,skipped}=review([proven({id:'no-url',url:null})]);
 assert.deepEqual(candidates,[]);
 assert.equal(skipped.length,1);
 assert.match(skipped[0].reason,/source URL/);
});

test('Our own posts and example rows are never transcribed',()=>{
 assert.deepEqual(ids([proven({id:'own',own:true}),proven({id:'example',example:true}),post({id:'own-big',own:true,views:9000000})]),[]);
});

test('The per-run cap holds and a caller can only narrow it',()=>{
 assert.equal(TRANSCRIPT_LIMIT,25);
 const many=Array.from({length:40},(_,i)=>proven({id:'c'+i,views:1000*(i+1),views_vs_floor:i+1}));
 assert.equal(eligibleForTranscription(many).length,40);
 assert.equal(selectForTranscription(many).length,TRANSCRIPT_LIMIT);
 assert.equal(selectForTranscription(many,5).length,5);
 assert.equal(selectForTranscription(many,5,sponsored).length,5);
 assert.equal(selectForTranscription(many,999).length,TRANSCRIPT_LIMIT);
 assert.equal(transcriptCap(undefined),TRANSCRIPT_LIMIT);
 assert.equal(transcriptCap(Number.NaN),TRANSCRIPT_LIMIT);
 assert.equal(transcriptCap(2.9),2);
 assert.equal(transcriptCap(-4),0);
 // A cap of zero buys nothing, which is what a caller asking for zero meant.
 assert.equal(selectForTranscription(many,0).length,0);
});

test('The unproven fallback still obeys the cap and the ordering',()=>{
 const many=Array.from({length:30},(_,i)=>post({id:'u'+i,views:NO_BASELINE_MIN_VIEWS+i}));
 assert.equal(selectForTranscription(many).length,TRANSCRIPT_LIMIT);
 // Highest raw views first, since raw views are the only evidence these posts have.
 assert.equal(selectForTranscription(many,1)[0].id,'u29');
});

// A transcript bought by this route is written straight to the row and never passes through
// lib/ingest.ts, so beats have to be derived here too. They were not, and the five scripts bought
// on 2026-09-08 all landed with empty beats, which kept every one of them out of the remake queue.
const script={segments:[{start:0,end:2,text:'First line here.'},{start:2,end:4,text:'Second line follows.'}],text:'First line here. Second line follows.',source:'apify-tiktok'};
const withBeats=extra=>({...post({id:'b'}),beats:[],beats_source:null,human_reviewed:false,...extra});

test('A bought transcript derives beats, so the post can reach the remake queue',()=>{
 const next=applyTranscript(withBeats(),script,beatsFromSegments);
 assert.ok(next.beats.length>0,'beats must be derived on the path that spends money');
 assert.equal(next.beats_source,'transcript');
 // Verbatim: the beats concatenate back to the script the actor returned.
 assert.equal(next.beats.join(' '),script.text);
});

test('An authored beat list outranks a derived one, as it does on the import path',()=>{
 const manual=withBeats({beats:['Hand written beat'],beats_source:'manual'});
 const next=applyTranscript(manual,script,beatsFromSegments);
 assert.deepEqual(next.beats,['Hand written beat']);
 assert.equal(next.beats_source,'manual');
 // A human review is never demoted to a derived list either.
 const reviewed=applyTranscript(withBeats({beats:['Reviewed beat'],human_reviewed:true}),script,beatsFromSegments);
 assert.deepEqual(reviewed.beats,['Reviewed beat']);
});

test('Without a deriver the existing beats are left alone rather than blanked',()=>{
 const existing=withBeats({beats:['Kept'],beats_source:'manual'});
 assert.deepEqual(applyTranscript(existing,script).beats,['Kept']);
 assert.deepEqual(applyTranscript(withBeats(),script).beats,[]);
});
