import test from 'node:test';
import assert from 'node:assert/strict';
import {ownRetention,ownRetentionPoints} from '../lib/own-retention.ts';

// Shapes copied from the OneUp rows the sync stores under raw.oneup .
const tiktok=(r3,done)=>({oneup:{id:'t',stats:{video_views:320,video_duration:0.25,average_time_watched:0.07,full_video_watched_rate:done,retention_1s:75,retention_2s:52,retention_3s:r3,average_percentage_watched:28.4}}});
const base={own:true,duration:null,saves:null};
const post=(id,platform,raw,extra={})=>({...base,id,platform,raw,...extra});

test('tiktok: real points at 0, 1, 2, 3 s and the end; durations converted from minutes',()=>{
 const r=ownRetentionPoints(post('a','TikTok',tiktok(44,6.88)));
 assert.deepEqual(r.points.map(p=>[p.t,p.pct]),[[0,100],[1,75],[2,52],[3,44],[15,6.9]]);
 assert.equal(r.durationSeconds,15);
 assert.equal(r.avgWatchSeconds,4.2);
 assert.equal(r.completion,6.9);
 assert.equal(r.avgPercent,28.4);
});

test('instagram: only the 3 s point skip rate supports; watch time parsed from "6.85s"; no invented curve',()=>{
 const r=ownRetentionPoints(post('b','Instagram',{oneup:{stats:{reels_skip_rate:58,ig_reels_avg_watch_time:'6.85s'}}},{duration:20}));
 assert.deepEqual(r.points.map(p=>[p.t,p.pct]),[[0,100],[3,42]]);
 assert.equal(r.avgWatchSeconds,6.85);
 assert.equal(r.avgPercent,34.3);
 assert.equal(r.completion,null,'Instagram reports no completion; null, not zero');
 assert.equal(ownRetentionPoints(post('c','Instagram',{oneup:{stats:{reels_skip_rate:58,ig_reels_avg_watch_time:'6.85s'}}})).avgPercent,null,'no length, no percentage');
});

test('youtube: engaged rate and averages; length recovered from duration over percentage; zero-view rows skipped',()=>{
 const r=ownRetentionPoints(post('d','YouTube',{oneup:{views:900,engaged_view_rate:30.5,average_view_duration:12,average_view_percentage:90}}));
 assert.deepEqual(r.points,[{t:0,pct:100,label:'start'}]);
 assert.equal(r.engagedRate,30.5);
 assert.equal(r.durationSeconds,13.3);
 assert.equal(ownRetentionPoints(post('e','YouTube',{oneup:{views:0,average_view_duration:0,average_view_percentage:0}})),null,'a lagging zero row is not a retention of zero');
});

test('no oneup read, or a competitor post, yields null; typical is the median of the other own posts',()=>{
 assert.equal(ownRetentionPoints(post('f','TikTok',{id:'scraped'})),null);
 assert.equal(ownRetentionPoints(post('g','Facebook',{oneup:{stats:{}}})),null);
 const posts=[post('h','TikTok',tiktok(44,6.88)),post('i','TikTok',tiktok(60,10)),post('j','TikTok',tiktok(30,2)),post('k','TikTok',tiktok(50,8)),post('l','Instagram',{oneup:{stats:{reels_skip_rate:10}}})];
 const r=ownRetention(posts[0],posts);
 assert.equal(r.typical.posts,3,'same platform, other posts only');
 assert.equal(r.typical.hold3s,50);
 assert.equal(r.typical.completion,8);
 assert.equal(ownRetention({...posts[0],own:false},posts),null,'competitors never get an own-retention panel');
});
