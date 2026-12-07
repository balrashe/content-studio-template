// lib/format.ts: the one set of display formatters. Unknown is always an em dash, days are the studio zone's, and a total over
// values that can be missing says how many were measured. The source scan at the bottom keeps the copies from coming back.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {existsSync} from 'node:fs';
import {registerHooks} from 'node:module';
import {fileURLToPath} from 'node:url';

registerHooks({resolve(specifier,context,next){
 if(specifier.startsWith('.')){const url=new URL(specifier,context.parentURL);if(existsSync(fileURLToPath(url)+'.ts'))return next(url.href+'.ts',context);}
 return next(specifier,context);
}});
const F=await import('../lib/format.ts');

test('unknown is one em dash for every formatter, never 0, n/a or blank',()=>{
 for(const f of [F.num,F.compact,F.multiple,F.ratio,F.percent,F.usd,F.usdCents,F.day,F.dayYear,F.dateTime,F.isoDay,F.age])
  for(const v of [null,undefined,NaN])assert.equal(f(v),'—',f.name+'('+v+')');
 assert.equal(F.day('not a date'),'—');assert.equal(F.day(''),'—');
 assert.equal(F.duration(null),null,'a caller words an unknown length itself');
 assert.equal(F.num(0),'0','zero is a real value and is printed');assert.equal(F.usd(0),'$0');
});

test('counts, compact counts, multiples, percents and money',()=>{
 assert.equal(F.num(1234567),'1,234,567');assert.equal(F.num(1234.5),'1,235','a count or median shows no fraction');
 assert.deepEqual([950,1234,15300,999999,2500000,12000000].map(F.compact),['950','1.2k','15k','1M','2.5M','12M']);
 assert.equal(F.compact(1000),'1k','a trailing .0 is dropped');
 assert.equal(F.multiple(1.84),'1.8×');assert.equal(F.multiple(1.846,2),'1.85×');
 assert.equal(F.ratio(1.84),'1.8×');assert.equal(F.ratio(12.4),'12×');
 assert.equal(F.percent(0.423),'42%');assert.equal(F.percent(0.0423,1),'4.2%');
 assert.equal(F.usd(0.001),'$0.001','a sub-cent charge never reads as $0.00');
 assert.equal(F.usd(1500),'$1,500');assert.equal(F.usd(4.5),'$4.50');assert.equal(F.usd(-12.25),'-$12.25');
 assert.equal(F.usdCents(4),'$4.00');assert.equal(F.usdCents(0.004),'$0.004');
});

test('days are studio time days, not UTC days',()=>{
 // 01:30 UTC on Sep 7 is 21:30 on Sep 6 in studio time: slice(0,10) would say Sep 7.
 assert.equal(F.isoDay('2026-09-07T01:30:00Z'),'2026-09-06');
 assert.equal(F.day('2026-09-07T01:30:00Z'),'Sep 6');
 assert.equal(F.day('2026-09-06'),'Sep 6','a bare date is that calendar day');
 assert.equal(F.dayYear('2026-09-06'),'Sep 6, 2026');
 assert.equal(F.dateTime('2026-09-07T01:30:00Z'),'Sep 6, 9:30 PM');
 assert.equal(F.weekdayDate('2026-09-11T16:00:00Z'),'Friday, Sep 11');
});

test('ages and durations',()=>{
 assert.deepEqual([0,0.2,5.4,47,49,24*9].map(F.age),['1m','12m','5h','47h','2d','9d']);
 assert.equal(F.ago('2026-09-07T01:30:00Z','2026-09-07T04:30:00Z'),'3h ago');
 assert.equal(F.ago(null,'2026-09-07T04:30:00Z'),'never','never is a fact, not an unknown');
 assert.equal(F.ago('garbage','2026-09-07T04:30:00Z'),'—');
 assert.equal(F.duration(83),'1:23');assert.equal(F.duration(-1),null);
});

test('a total over values that can be missing counts only the measured ones and says how many',()=>{
 const m=F.sumMeasured([100,null,250,undefined,NaN]);
 assert.deepEqual(m,{total:350,measured:2,of:5});
 assert.equal(F.measuredText(m),'2 of 5 posts measured');
 assert.equal(F.measuredText(F.sumMeasured([0,0])),'every post measured','zeros are measured values');
 assert.equal(F.sumMeasured([0,0]).total,0);
 const none=F.sumMeasured([null,null]);
 assert.equal(none.total,null,'nothing measured is unknown, not 0');
 assert.equal(F.measuredText(none),'none of 2 posts measured yet, so unknown, not zero');
 assert.equal(F.measuredText(F.sumMeasured([])),'no posts in this window');
 assert.equal(F.measuredText(F.sumMeasured([1,null]),'day'),'1 of 2 days measured');
});

// The components read every number and date through lib/format.ts. A file that builds its own (toLocaleString,
// toLocaleDateString, Intl.DateTimeFormat or a k/M abbreviation) is a second convention waiting to drift.
test('no component file defines its own number or date formatter',()=>{
 const dirs=['components','components/content-workspace'];
 const offenders=[];
 for(const dir of dirs)for(const name of readdirSync(new URL('../'+dir+'/',import.meta.url)).filter(f=>/\.tsx?$/.test(f))){
  const src=readFileSync(new URL('../'+dir+'/'+name,import.meta.url),'utf8');
  const hits=[/\.toLocale(Date|Time)?String\(/,/Intl\.(DateTimeFormat|NumberFormat)/,/\/1e[36]\)?\.toFixed|\/1e[36]\)\+'[kKmM]'|\/1000\)\.toFixed/,/\.slice\(0,10\)/].filter(re=>re.test(src));
  if(hits.length)offenders.push(dir+'/'+name+': '+hits.map(String).join(' '));
 }
 assert.deepEqual(offenders,[],'use lib/format.ts instead');
});
