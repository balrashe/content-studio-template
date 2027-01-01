// Apify cycle spend: the real number from the API when it answers, the budget guard's reserved
// spend labelled "tracked" when it does not, and a ten minute cache so page loads stay cheap.
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {registerHooks} from 'node:module';
import {fileURLToPath} from 'node:url';

registerHooks({resolve(specifier,context,next){
 if(specifier.startsWith('.')){const url=new URL(specifier,context.parentURL);if(existsSync(fileURLToPath(url)+'.ts'))return next(url.href+'.ts',context);}
 return next(specifier,context);
}});

const {parseLimits,apifyUsage,apifyLine,resetUsageCache,USAGE_TTL_MS}=await import('../lib/apify-usage.ts');

const body={data:{monthlyUsageCycle:{startAt:'2026-10-01T00:00:00.000Z',endAt:'2026-10-31T23:59:59.999Z'},limits:{maxMonthlyUsageUsd:22},current:{monthlyUsageUsd:0.9485815308902305}}};
const ok=()=>Promise.resolve({ok:true,json:async()=>body});
const dbWith=detail=>({prepare:()=>({bind:()=>({first:async()=>detail===null?null:{detail:JSON.stringify(detail)}})})});
const now=new Date('2026-10-08T15:00:00Z');

test('parseLimits reads spend, ceiling and the API cycle; rejects a malformed body',()=>{
 const u=parseLimits(body);
 assert.equal(u.source,'api');assert.equal(u.limitUsd,22);assert.equal(u.cycleFrom,'api');
 assert.equal(apifyLine(u),'Apify account usage, all runs: $0.95 of the $22 account limit (Oct 1 – Oct 31)');
 assert.equal(parseLimits({data:{current:{}}}),null);
 assert.equal(parseLimits(null),null);
});

test('the API figure is cached for ten minutes, then re-read',async()=>{
 resetUsageCache();let calls=0;const fetchImpl=()=>{calls++;return ok();};
 const env={APIFY_TOKEN:'t'};
 await apifyUsage(dbWith(null),env,{now,fetchImpl});
 await apifyUsage(dbWith(null),env,{now:new Date(now.getTime()+USAGE_TTL_MS-1),fetchImpl});
 assert.equal(calls,1);
 await apifyUsage(dbWith(null),env,{now:new Date(now.getTime()+USAGE_TTL_MS),fetchImpl});
 assert.equal(calls,2);
});

test('falls back to tracked spend when the API fails, errors, or there is no token',async()=>{
 const db=dbWith({spent_usd:1.25,runs:5});
 for(const [env,fetchImpl] of [
  [{APIFY_TOKEN:'t'},()=>Promise.resolve({ok:false,json:async()=>({})})],
  [{APIFY_TOKEN:'t'},()=>Promise.reject(new Error('offline'))],
  [{APIFY_TOKEN:'t'},()=>Promise.resolve({ok:true,json:async()=>({data:{}})})],
  [{},()=>{throw new Error('must not call fetch without a token');}],
 ]){
  resetUsageCache();
  const u=await apifyUsage(db,env,{now,fetchImpl});
  assert.equal(u.source,'tracked');assert.equal(u.spentUsd,1.25);assert.equal(u.cycleFrom,'budget guard');
  assert.equal(apifyLine(u),'Apify spend this app reserved for its own runs: $1.25 of its $10.00 budget (Oct 1 – Oct 31); account-wide usage unavailable');
 }
});

test('tracked spend is zero when the cycle has no row yet, and a failed fallback is not cached',async()=>{
 resetUsageCache();
 const u=await apifyUsage(dbWith(null),{},{now});
 assert.equal(u.spentUsd,0);
 const live=await apifyUsage(dbWith(null),{APIFY_TOKEN:'t'},{now,fetchImpl:ok});
 assert.equal(live.source,'api');
});

test('an unreadable ledger shows spend unknown with the reason, never $0.00',async()=>{
 resetUsageCache();
 const broken={prepare:()=>({bind:()=>({first:async()=>{throw new Error('D1 down');}})})};
 const u=await apifyUsage(broken,{},{now});
 assert.equal(u.spentUsd,null);
 assert.match(apifyLine(u),/spend unknown \(the spend ledger could not be read\), budget \$10\.00/);
 assert.doesNotMatch(apifyLine(u),/\$0\.00/);
});
