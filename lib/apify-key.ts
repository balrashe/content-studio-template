// One message for a dead Apify key, shared by the server and the Buy button. A 401 from Apify means
// the key itself was reset or revoked, which no retry fixes, so every call site says exactly how to
// swap it instead of surfacing Apify's raw "user-or-token-not-found".
export const APIFY_KEY_REJECTED='Apify rejected the API key (it was reset or revoked), so nothing was charged. Fix: copy your key from console.apify.com/settings/integrations, then run npm run apify:token in the dashboard folder.';

/** The swap instructions for a 401, otherwise the caller's own message. */
export const apifyHttpError=(status:number,fallback:string)=>status===401?APIFY_KEY_REJECTED:fallback;
