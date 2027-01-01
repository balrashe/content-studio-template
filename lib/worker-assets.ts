/**
 * Called only after owner authentication; run_worker_first disables automatic asset delivery.
 *
 * `/<page>.rsc` looks like a top-level file but is the page's RSC payload, which Vinext renders on every client-side
 * navigation (app-rsc-request-normalization: an `.rsc` suffix selects payload rendering). dist/client holds no `.rsc`
 * files, so in production the binding answered 404 and in dev, where there is no ASSETS binding, the call threw a 500;
 * either way every in-app link fell back to a full page load. Such paths, and a missing binding, go to the app.
 */
export async function fetchStaticAsset(request:Request,assets:Pick<Fetcher,'fetch'>|undefined):Promise<Response|null>{
 const path=new URL(request.url).pathname;
 if(!assets||!['GET','HEAD'].includes(request.method)||path.startsWith('/api/')||path.startsWith('/_vinext/')||path.endsWith('.rsc'))return null;
 if(!path.startsWith('/assets/')&&!/^\/[^/]+\.[^/]+$/.test(path))return null;
 return assets.fetch(request);
}

/**
 * The Cache-Control the Worker stamps on every response. Everything is `private, no-store` except two cases that cannot
 * show stale data. A build file under /assets/ has its content hash in its name, so a new build is a new address and the
 * old one never changes: the browser keeps it for a year instead of downloading 780 KB of script and styles again on every
 * page load. A read that opted in through revalidated() (lib/api.ts) is stored but re-checked with the server on every
 * use. Both stay `private`: only the signed-in owner's own browser keeps them, and a refusal or an error is never kept.
 */
export function cachePolicy(req:Pick<Request,'url'|'method'>,res:Pick<Response,'status'|'headers'>):string{
 const path=new URL(req.url).pathname,fine=req.method==='GET'&&(res.status===200||res.status===304);
 if(fine&&/^\/assets\/[^/]+-[\w-]{8}\.[a-z0-9]+$/.test(path))return 'private, max-age=31536000, immutable';
 if(fine&&path.startsWith('/api/')&&res.headers.get('etag')&&res.headers.get('cache-control')==='private, no-cache')return 'private, no-cache';
 // The picture route sets its own lifetime (a picture for a week, a missing one for ten minutes); it is only honoured in that exact private form.
 if(req.method==='GET'&&path==='/api/thumb'&&(res.status===200||res.status===404)){const own=res.headers.get('cache-control');if(own&&/^private, max-age=\d{1,8}$/.test(own))return own;}
 return 'private, no-store';
}
