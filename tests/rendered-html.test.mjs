import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

// The built worker bundles the /api routes, and those read the Worker binding through
// `import {env} from "cloudflare:workers"`. Plain Node cannot resolve that scheme, so the
// bundle fails to import before a single request is served. Serve a stub for the one
// specifier the Workers runtime would provide; every request in this file is a page render,
// which never touches the binding.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "cloudflare:workers") {
      return { url: "stub:cloudflare-workers", shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === "stub:cloudflare-workers") {
      return {
        format: "module",
        shortCircuit: true,
        source: "export const env={};export default {env};",
      };
    }
    return nextLoad(url, context);
  },
});

const documentTitle = /<title>Content Studio \| Content intelligence<\/title>/i;

test("built Worker blocks unconfigured public pages and APIs before touching data", async () => {
  const {default:worker}=await import(new URL('../dist/server/index.js',import.meta.url).href);
  for(const [path,method] of [['/','GET'],['/api/data','GET'],['/api/research?id=test','GET'],['/api/sources','GET'],['/api/sync','POST'],['/api/transcribe','POST'],['/api/import','POST'],['/api/queue','POST'],['/api/posts/test','PATCH']]){
    const response=await worker.fetch(new Request('https://studio.example.com'+path,{method,headers:{origin:'https://studio.example.com'}}),{APP_ENV:'production'},{waitUntil(){}});
    assert.equal(response.status,503,path);
    assert.deepEqual(await response.json(),{error:'Private access is not configured.',code:'not_configured'});
    // A refusal at the door now carries the Worker's security headers too.
    assert.equal(response.headers.get('cache-control'),'private, no-store',path);
    assert.equal(response.headers.get('x-frame-options'),'DENY',path);
  }
});

test("built Worker verifies Access once: the route answers from the Worker's check, and logs one line saying so", async (t) => {
  const {generateKeyPair,exportJWK,SignJWT}=await import('jose');
  const {default:worker}=await import(new URL('../dist/server/index.js',import.meta.url).href);
  const env={APP_ENV:'production',ACCESS_TEAM_DOMAIN:'https://studio-test.cloudflareaccess.com',ACCESS_AUD:'studio',OWNER_EMAIL:'owner@example.com'};
  const {privateKey,publicKey}=await generateKeyPair('RS256');
  const jwk={...await exportJWK(publicKey),kid:'k1',alg:'RS256',use:'sig'};
  t.mock.method(globalThis,'fetch',async url=>{assert.equal(String(url),env.ACCESS_TEAM_DOMAIN+'/cdn-cgi/access/certs');return Response.json({keys:[jwk]});});
  const token=await new SignJWT({email:env.OWNER_EMAIL}).setProtectedHeader({alg:'RS256',kid:'k1'}).setIssuer(env.ACCESS_TEAM_DOMAIN).setAudience(env.ACCESS_AUD).setSubject('s').setIssuedAt().setExpirationTime('5m').sign(privateKey);
  const lines=[];
  t.mock.method(console,'log',(...a)=>{lines.push(a.join(' '));});
  t.mock.method(console,'error',(...a)=>{lines.push(a.join(' '));});
  // /api/research without an id is refused by the route after authorize(), before any database read.
  const response=await worker.fetch(new Request('https://studio.example.com/api/research',{headers:{'cf-access-jwt-assertion':token}}),env,{waitUntil(){},passThroughOnException(){}});
  assert.equal(response.status,400);
  assert.deepEqual(await response.json(),{error:'A post ID is required',code:'invalid_request'});
  const line=lines.map(l=>{try{return JSON.parse(l);}catch{return null;}}).find(l=>l?.route==='/api/research');
  assert.equal(line?.auth_checks,1,'one JWT verification for the whole request: '+lines.join('\n'));
  for(const l of lines)assert.doesNotMatch(l,new RegExp(token.slice(0,40).replace(/[.*+?^${}()|[\]\\]/g,'\\$&')));
});

test("renders the document shell in development", async () => {
  const workerUrl = new URL("../dist/server/index.js", import.meta.url);
  workerUrl.searchParams.set("test", `${process.pid}-${Date.now()}`);
  const { default: worker } = await import(workerUrl.href);

  const response = await worker.fetch(
    new Request("http://localhost/", {
      headers: { accept: "text/html" },
    }),
    {
      APP_ENV: "development",
      ASSETS: {
        fetch: async () => new Response("Not found", { status: 404 }),
      },
    },
    {
      waitUntil() {},
      passThroughOnException() {},
    },
  );

  assert.equal(response.status, 200);
  assert.match(
    response.headers.get("content-type") ?? "",
    /^text\/html\b/i,
  );
  assert.match(await response.text(), documentTitle);
});
