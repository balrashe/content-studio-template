/**
 * The /api/data request, started by an inline script as the HTML is parsed instead of by the workspace effect after the bundle
 * has loaded and React has hydrated. The page
 * script (liveProvider.load, lib/content-workspace/provider.ts) takes the answer from `window.__cwData` when it is fresh and
 * asks again when it is not, so a reload from a button, a failed request or a stale tab always reads the server.
 *
 * Read-only and free: the same GET the page would make a moment later, with the same cookies. The sample preview
 * (?fixture=handoff) never reads /api/data, so the script stays out of its way. Any failure here is swallowed: the page then
 * makes its own request exactly as before.
 */
export const EARLY_DATA_MAX_AGE_MS=30_000;
export type EarlyData={at:number;promise:Promise<Response>};
type Holder={__cwData?:EarlyData};
export const EARLY_DATA_SCRIPT=`(function(){try{if(/[?&]fixture=/.test(location.search))return;var p=fetch('/api/data');p.catch(function(){});window.__cwData={at:Date.now(),promise:p};}catch(e){}})();`;

/** The early answer as a copy this caller may read, or null when there is none, it failed, or it is too old to trust. */
export function takeEarlyData(now=Date.now(),holder:Holder=globalThis as Holder):Promise<Response|null>|null{
 const early=holder.__cwData;
 if(!early||now-early.at>EARLY_DATA_MAX_AGE_MS)return null;
 return early.promise.then(r=>r.clone(),()=>null);
}
/** Once a load has its answer the early one is spent: the next load (a Refresh, a saved setting) must read the server. */
export function dropEarlyData(holder:Holder=globalThis as Holder){delete holder.__cwData;}
