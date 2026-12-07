// Loads real route files through Vite with `cloudflare:workers` replaced by an in-memory env, so a test calls the handler a
// request would reach and reads the real status and body. No listener is started (hmr off, middleware mode) and nothing here
// touches the network: each test file installs its own fetch stub when a route could reach one.
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';

const root = fileURLToPath(new URL('../..', import.meta.url));

export async function routeHarness() {
 const vite = await createServer({
  appType: 'custom', configFile: false, cacheDir: 'node_modules/.vite-test', root, logLevel: 'silent',
  resolve: {alias: {'@': root}}, server: {middlewareMode: true, hmr: false, ws: false},
  plugins: [{name: 'stub-cloudflare-workers', enforce: 'pre', resolveId: id => id === 'cloudflare:workers' ? '\0cfw' : null, load: id => id === '\0cfw' ? 'export const env={};' : null}],
 });
 const load = path => vite.ssrLoadModule(path);
 const {env} = await load('cloudflare:workers');
 const modules = new Map();
 // One module instance per route, so a route and the test see the same lib/auth.ts and the same env object.
 const route = async path => {if (!modules.has(path)) modules.set(path, await load(`/app/api/${path}/route.ts`)); return modules.get(path);};
 /** Development env: the local owner door (same origin, no Access) plus whatever the test sets. */
 const asDev = (extra = {}) => {for (const k of Object.keys(env)) delete env[k]; Object.assign(env, {APP_ENV: 'development'}, extra);};
 /** A same-origin local request, as the dashboard's own fetch sends it. */
 const dev = (path, method = 'GET', body, headers = {}) => new Request('http://localhost' + path, {method, headers: {'content-type': 'application/json', origin: 'http://localhost', ...headers}, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body)});
 return {vite, env, load, route, asDev, dev, close: () => vite.close()};
}

/** The in-memory D1 with one statement pattern rewritten, to model a fault that a real database only shows under a race. */
export function wrapDb(db, match, replace) {
 return {
  prepare(query) {
   const real = db.prepare(query);
   if (!match.test(query)) return real;
   const wrap = statement => ({...statement, bind: (...values) => wrap(statement.bind(...values)), run: async () => replace(await statement.run())});
   return wrap(real);
  },
  batch: statements => db.batch(statements),
 };
}
