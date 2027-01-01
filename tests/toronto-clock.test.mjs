// One studio time clock. lib/automation.ts and lib/decode-outside.ts each built their own Intl formatter for the studio time day,
// weekday and hour; they now read lib/window.ts. Every cron decision hangs off those three values (the 07:00 window
// rewrite, the 04:00 prune, transcripts from 08:00, decode snapshots from 10:00, the OneUp slot, the weekly Sunday plan,
// the TikTok search hour), so these tests replay the old formatters as the reference and require the same answer every
// 15 minutes across both 2026 daylight-saving changes and several studio time midnights. Nothing here reaches a provider.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,existsSync} from 'node:fs';
import {registerHooks} from 'node:module';
import {fileURLToPath} from 'node:url';

registerHooks({resolve(specifier,context,next){
 if(specifier.startsWith('.')){const url=new URL(specifier,context.parentURL);if(existsSync(fileURLToPath(url)+'.ts'))return next(url.href+'.ts',context);}
 return next(specifier,context);
},load(url,context,next){if(url.endsWith('.json')&&url.includes('/config/'))return {format:'module',source:'export default '+readFileSync(new URL(url),'utf8'),shortCircuit:true};return next(url,context);}});
const W=await import('../lib/window.ts');
const A=await import('../lib/automation.ts');
const O=await import('../lib/decode-outside.ts');
const {dayIndexOf}=await import('../lib/outside-posts.ts');

// The removed implementations, verbatim apart from names.
const WEEKDAYS=['sun','mon','tue','wed','thu','fri','sat'];
function oldZoneDay(now){
 const parts=Object.fromEntries(new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit',weekday:'short'}).formatToParts(now).map(p=>[p.type,p.value]));
 return {date:`${parts.year}-${parts.month}-${parts.day}`,weekday:WEEKDAYS.indexOf(String(parts.weekday).toLowerCase())};
}
const oldHour=now=>Number(new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',hour:'2-digit',hourCycle:'h23'}).format(now));

/** Every 15 minutes over a span: both DST changes (2026-03-08 and 2026-11-01, both Sundays) and ordinary midnights. */
function* instants(){
 for(const [from,to] of [['2026-03-06T00:00:00Z','2026-03-10T00:00:00Z'],['2026-10-30T00:00:00Z','2026-11-03T00:00:00Z'],['2026-12-31T00:00:00Z','2027-01-02T00:00:00Z']])
  for(let t=Date.parse(from);t<Date.parse(to);t+=15*60000)yield new Date(t);
}

test('the studio time date, weekday and hour match the old formatters every 15 minutes across both DST changes',()=>{
 let n=0;
 for(const now of instants()){
  const old=oldZoneDay(now);
  assert.equal(W.zoneDay(now),old.date,now.toISOString());
  assert.equal(W.zoneWeekday(now),old.weekday,now.toISOString());
  assert.equal(W.zoneHour(now),oldHour(now),now.toISOString());
  n++;
 }
 assert.equal(n,960,"ten days of quarter hours");
});

test('every hour-gated cron step fires in the same studio time hour as before, DST either side',()=>{
 // The gates in scheduledCollection: 07 window rewrite, PRUNE_HOUR prune, >=08 transcripts, >=10 decode snapshot.
 const gates=h=>({window:h===7,prune:h===A.PRUNE_HOUR,transcripts:h>=8,decode:h>=10});
 for(const now of instants())assert.deepEqual(gates(W.zoneHour(now)),gates(oldHour(now)),now.toISOString());
 // Spot checks a reader can verify by hand: 07:45 studio time is 11:45Z in daylight time and 12:45Z in standard time.
 assert.equal(W.zoneHour(new Date('2026-03-08T11:45:00Z')),7,'first EDT morning');
 assert.equal(W.zoneHour(new Date('2026-03-07T12:45:00Z')),7,'last EST morning');
 assert.equal(W.zoneHour(new Date('2026-10-31T11:45:00Z')),7,'last EDT morning');
 assert.equal(W.zoneHour(new Date('2026-11-01T11:45:00Z')),6,'first EST morning: 11:45Z is still 06:45');
 assert.equal(W.zoneHour(new Date('2026-11-01T12:45:00Z')),7);
 // studio time midnight: 04:00Z in EDT, 05:00Z in EST.
 assert.equal(W.zoneDay(new Date('2026-10-31T03:59:00Z')),'2026-10-30');
 assert.equal(W.zoneDay(new Date('2026-10-31T04:00:00Z')),'2026-10-31');
 assert.equal(W.zoneDay(new Date('2026-11-02T04:59:00Z')),'2026-11-01');
 assert.equal(W.zoneDay(new Date('2026-11-02T05:00:00Z')),'2026-11-02');
});

test('scrapePlan: today and the weekly flag are unchanged at every instant, so a Sunday stays a Sunday',()=>{
 for(const now of instants()){
  const p=A.scrapePlan({},now),old=oldZoneDay(now);
  assert.equal(p.today,old.date,now.toISOString());
  assert.equal(p.weekly,old.weekday===0,now.toISOString());
 }
 // Both changes fall on a Sunday: the weekly pass runs on the studio time Sunday, not the UTC one.
 assert.equal(A.scrapePlan({},new Date('2026-11-01T04:30:00Z')).weekly,true,'Sunday 00:30, still daylight time');
 assert.equal(A.scrapePlan({},new Date('2026-11-02T04:30:00Z')).weekly,true,'Sunday 23:30 EST is still Sunday');
 assert.equal(A.scrapePlan({},new Date('2026-11-02T05:30:00Z')).weekly,false,'Monday 00:30 EST');
 assert.equal(A.scrapePlan({},new Date('2026-03-08T03:30:00Z')).weekly,false,'Saturday 22:30 EST');
 assert.equal(A.scrapePlan({},new Date('2026-03-09T03:30:00Z')).weekly,true,'Sunday 23:30 EDT');
});

test('the OneUp slot id and the TikTok search hour are unchanged at every instant',()=>{
 const c={...O.outsideConfig.tiktok_hashtags,every_days:2,hour:10};
 for(const now of instants()){
  const old=oldZoneDay(now),h=oldHour(now);
  for(const kind of ['oneup','ugc'])assert.equal(A.oneupSlotId(kind,now),`${kind}:${old.date}:${Math.floor(h/A.ONEUP_EVERY_HOURS)}`,now.toISOString());
  assert.equal(O.tiktokDue(c,now),dayIndexOf(now)%c.every_days===0&&h===c.hour,now.toISOString());
 }
});
