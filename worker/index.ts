/** Cloudflare Worker entry point: Access check, static assets, security headers, then the Vinext app, plus the hourly cron. */
import handler from "vinext/server/app-router-entry";
import { scheduledCollection } from "../lib/automation";
import { authorizeOnce, type AuthEnv } from "../lib/auth";
import { finalShape, log, scrub, storedError } from "../lib/api";
import { cachePolicy, fetchStaticAsset } from "../lib/worker-assets";

interface Env extends AuthEnv {
  ASSETS: Fetcher;
  DB: D1Database;
  APIFY_TOKEN?: string;
}

interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
}

const worker = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    // Verified once here; routes repeat authorize() as defence in depth and are answered from the verified context
    // (lib/auth.ts) instead of a second JWT check. Nothing in the request can mark it verified: the context is memory.
    let admitted=false;
    const started=Date.now();
    const response=await authorizeOnce(request,env,async()=>{admitted=true;return await fetchStaticAsset(request,env.ASSETS)??await handler.fetch(request, env, ctx);});
    // A refusal at the door never reaches a route, so it is logged here: path and status only, never a header.
    if(!admitted)log({route:scrub(new URL(request.url).pathname),method:request.method,status:response.status,ms:Date.now()-started,outcome:'refused',door:'worker'});
    // An unknown /api/ path or method answers the JSON error shape, a refused page address a short page (lib/api.ts).
    const shaped=await finalShape(request,response);
    const secured=new Response(shaped.body,shaped);
    secured.headers.set('Cache-Control',cachePolicy(request,shaped));
    secured.headers.set('X-Content-Type-Options','nosniff');
    secured.headers.set('X-Frame-Options','DENY');
    secured.headers.set('Referrer-Policy','no-referrer');
    secured.headers.set('Permissions-Policy','camera=(), microphone=(), geolocation=()');
    return secured;
  },

  /**
   * Cloudflare cron trigger, hourly (`triggers.crons` in `wrangler.jsonc`). Each tick runs scheduledCollection in
   * lib/automation.ts: the Apify sync plus the free sources, labelling, and the daily paid steps that gate themselves
   * by studio time hour, so a deployed dashboard refreshes itself with no local machine involved.
   */
  async scheduled(event: { cron: string; scheduledTime: number }, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(
      scheduledCollection(env.DB, env as unknown as Record<string, string | undefined>, new Date(event.scheduledTime))
        .then((result) => {
          // Unchanged sources had their run ingested on an earlier tick; rejected rows are named in the sync:health row.
          console.log(`[sync] cron ${event.cron}: imported ${result.imported} posts across ${result.runs.length} sources, ${result.unchanged.length} unchanged, ${result.rejected.length} rows rejected`);
        })
        .catch(async (error: unknown) => {
          const reason = error instanceof Error ? error.message : "Scheduled sync failed";
          console.error(`[sync] cron ${event.cron} failed: ${scrub(reason)}`);
          // sources.last_error is shown on the dashboard, so it gets a sentence, never raw SQL or upstream text.
          await env.DB.prepare(
            "UPDATE sources SET last_error=?,last_run_status='failed',updated_at=? WHERE source_type='apify' AND enabled=1",
          )
            .bind(storedError(error), new Date().toISOString())
            .run();
        }),
    );
  },
};

export default worker;
