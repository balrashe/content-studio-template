import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const config=JSON.parse(readFileSync(new URL('../wrangler.jsonc',import.meta.url),'utf8'));
test('production cron reaches the studio time cutoff and post-scrape hours in both seasons',()=>{
 assert.deepEqual(config.triggers.crons,['45 * * * *']);
 const hour=new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',hour:'2-digit',hourCycle:'h23'});
 for(const [cutoff,collection] of [['2026-07-08T11:45:00Z','2026-07-08T12:45:00Z'],['2026-01-08T12:45:00Z','2026-01-08T13:45:00Z']]){
  assert.equal(Number(hour.format(new Date(cutoff))),7);
  assert.equal(Number(hour.format(new Date(collection))),8);
 }
});
test('daily transcripts are off, the blanket freeze is lifted, and the spend caps hold',()=>{
 // The owner turned daily transcription off on 2026-10-07 to cut cost; the drawer's manual button
 // still buys one. lib/apify-budget.ts still caps each run at $0.25 and the cycle at $10 (raised from $4.50 on 2026-11-15).
 assert.equal(config.vars.TRANSCRIPTS_ENABLED,'0');
 assert.equal(config.vars.JEV_REMAKE_ENABLED,'0','the paid remake questions ship off');
 assert.equal(config.vars.FORMATS_INSTAGRAM_ENABLED,'0','the paid Instagram half of New formats ships off');
 assert.equal(config.vars.DECODE_FINDER_ENABLED,'0','the paid Decode keyword sweep ships off');
 assert.equal(config.vars.DECODE_TIKTOK_ENABLED,'0','the paid Decode TikTok search ships off');
 assert.equal(config.vars.APIFY_PAID_FREEZE_UNTIL,'off');
 assert.equal(config.vars.APIFY_RUN_MAX_USD,'0.25');
 assert.equal(config.vars.APIFY_CYCLE_BUDGET_USD,'10.00');
 assert.equal(config.preview_urls,false);
 assert.equal(config.assets.run_worker_first,true);
 // The template ships blank on purpose: scripts/deploy-preflight.mjs refuses to deploy until all three are filled in.
 assert.equal(config.vars.ACCESS_AUD,'');assert.equal(config.vars.OWNER_EMAIL,'');assert.equal(config.vars.ACCESS_TEAM_DOMAIN,'');
 assert.equal(config.vars.AGENT_WRITE_ENABLED,'0','agent writes ship off');
});
