import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
// The 09:45 cron gating (sync, transcripts, the freeze, OneUp slots) runs the real lib/automation.ts in tests/cron-gating.test.mjs;
// this file keeps the release configuration and the one source guard that the removed viral-discovery run stays removed.
test('the viral-discovery run is gone from the scheduler, so a leftover DISCOVERY_ENABLED binding cannot start it',()=>{
 assert.doesNotMatch(readFileSync(new URL('../lib/automation.ts',import.meta.url),'utf8'),/runDiscovery|DISCOVERY_ENABLED/);
});
// 2026-10-07: daily transcripts are off again (owner cost cut; the manual button remains). The blanket
// freeze stays lifted and the per-run and per-cycle caps hold.
test('production release caps paid runs and keeps daily transcripts off',()=>{
 const c=JSON.parse(readFileSync(new URL('../wrangler.jsonc',import.meta.url),'utf8'));
 assert.equal(c.vars.DISCOVERY_ENABLED,undefined);assert.equal(c.vars.APP_ENV,'production');
 assert.equal(c.vars.OWNER_EMAIL,'');assert.equal(c.vars.ACCESS_AUD,'','the template ships with the access settings blank; scripts/deploy-preflight.mjs refuses to deploy until they are set');
 assert.equal(c.vars.TRANSCRIPTS_ENABLED,'0');assert.equal(c.vars.SYNC_WINDOW_DAYS,'90');
 assert.equal(c.vars.APIFY_PAID_FREEZE_UNTIL,'off');
 assert.equal(c.vars.APIFY_CYCLE_BUDGET_USD,'10.00');assert.equal(c.vars.DECODE_FINDER_ENABLED,'0');assert.equal(c.vars.APIFY_RUN_MAX_USD,'0.25');
 assert.deepEqual(c.triggers.crons,['45 * * * *']);
 assert.equal(c.name,'content-studio');assert.equal(c.preview_urls,false);assert.equal(c.assets.run_worker_first,true);
 assert.equal(c.d1_databases[0].database_id,'00000000-0000-0000-0000-000000000000');
});
