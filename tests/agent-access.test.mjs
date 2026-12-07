import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPair,exportJWK,SignJWT} from 'jose';
import {authorize} from '../lib/auth.ts';

const env={APP_ENV:'production',ACCESS_TEAM_DOMAIN:'https://studio-test.cloudflareaccess.com',ACCESS_AUD:'studio',OWNER_EMAIL:'owner@example.com',INGEST_TOKEN:'test-only-machine-secret',AGENT_API_KEY:'test-only-agent-key',AGENT_ACCESS_AUD:'agent-aud',AGENT_CLIENT_ID:'agent-client.access'};
const req=(path='/api/agent/posts',method='GET',headers={})=>new Request('https://studio.example.com'+path,{method,headers});
const keyHeader={'x-studio-agent-key':env.AGENT_API_KEY};

// One keypair for the file: lib/auth.ts caches the JWKS per issuer, so a fresh key per test would fail verification.
const {privateKey,publicKey}=await generateKeyPair('RS256');
const jwk={...await exportJWK(publicKey),kid:'test-key',alg:'RS256',use:'sig'};
async function signer(t){
 t.mock.method(globalThis,'fetch',async()=>Response.json({keys:[jwk]}));
 // claims overrides win; a null claim removes the default so tests can model a service token (no email).
 return (claims={})=>{
  const c={email:env.OWNER_EMAIL,common_name:env.AGENT_CLIENT_ID,...claims};
  for(const k of Object.keys(c))if(c[k]===null)delete c[k];
  return new SignJWT(c).setProtectedHeader({alg:'RS256',kid:'test-key'}).setIssuer(env.ACCESS_TEAM_DOMAIN).setAudience(claims.aud??env.AGENT_ACCESS_AUD).setSubject('agent-id').setIssuedAt().setExpirationTime('5m').sign(privateKey);
 };
}

test('Agent routes fail closed without credentials, even in development',async()=>{
 assert.equal((await authorize(req(),env)).status,401);
 assert.equal((await authorize(req('/api/agent/posts','GET',keyHeader),env)).status,401);
 assert.equal((await authorize(new Request('http://localhost:5173/api/agent/posts'),{...env,APP_ENV:'development'})).status,401);
 assert.equal((await authorize(new Request('http://localhost:5173/api/agent/posts'),{APP_ENV:'development'})).status,503);
});
test('Missing agent configuration returns 503',async()=>{
 for(const missing of ['AGENT_API_KEY','AGENT_ACCESS_AUD','AGENT_CLIENT_ID','ACCESS_TEAM_DOMAIN']){
  const partial={...env};delete partial[missing];
  const denied=await authorize(req('/api/agent/posts','GET',keyHeader),partial);
  assert.equal(denied.status,503);
  assert.equal((await denied.json()).error,'Agent access is not configured.');
 }
 assert.equal((await authorize(req('/api/agent/posts'),{...env,AGENT_CLIENT_ID:''})).status,503);
});
test('Agent JWT plus key is allowed; wrong client, missing key and wrong key are not',async(t)=>{
 const sign=await signer(t);
 const jwt={'cf-access-jwt-assertion':await sign({email:null})};
 assert.equal(await authorize(req('/api/agent/posts','GET',{...jwt,...keyHeader}),env),null);
 // Not a browser call, so no Origin is needed even for a mutating method.
 assert.equal(await authorize(req('/api/agent/notes','POST',{...jwt,...keyHeader}),env),null);
 assert.equal((await authorize(req('/api/agent/posts','GET',jwt),env)).status,401);
 assert.equal((await authorize(req('/api/agent/posts','GET',{...jwt,'x-studio-agent-key':'wrong'}),env)).status,401);
 const other={'cf-access-jwt-assertion':await sign({email:null,common_name:'someone-else.access'})};
 assert.equal((await authorize(req('/api/agent/posts','GET',{...other,...keyHeader}),env)).status,403);
 const nameless={'cf-access-jwt-assertion':await sign({email:null,common_name:null})};
 assert.equal((await authorize(req('/api/agent/posts','GET',{...nameless,...keyHeader}),env)).status,403);
 assert.equal((await authorize(req('/api/agent/posts','GET',{'cf-access-jwt-assertion':'not-a-jwt',...keyHeader}),env)).status,401);
});
test('Owner JWTs are rejected on /api/agent/*',async(t)=>{
 const sign=await signer(t);
 // Owner audience, owner email, no common_name: the shape a real owner token has.
 const owner={'cf-access-jwt-assertion':await sign({aud:env.ACCESS_AUD,common_name:null})};
 assert.ok([401,403].includes((await authorize(req('/api/agent/posts','GET',{...owner,...keyHeader}),env)).status));
 // Even with the agent audience, an email-only token has no matching common_name.
 const emailOnly={'cf-access-jwt-assertion':await sign({common_name:null})};
 assert.equal((await authorize(req('/api/agent/posts','GET',{...emailOnly,...keyHeader}),env)).status,403);
});
test('Agent credentials are rejected outside /api/agent/*',async(t)=>{
 const sign=await signer(t);
 const headers={'cf-access-jwt-assertion':await sign({email:null}),...keyHeader};
 for(const [path,method] of [['/api/data','GET'],['/api/queue','POST'],['/api/sync','POST'],['/api/import','POST'],['/api/agentx','GET']]){
  const denied=await authorize(req(path,method,{...headers,origin:'https://studio.example.com'}),env);
  assert.ok(denied&&(denied.status===401||denied.status===403),path);
 }
});
test('Encoded, cased, doubled-slash and slashless forms of /api/agent never admit owner JWTs or the dev bypass',async(t)=>{
 const sign=await signer(t);
 const owner={'cf-access-jwt-assertion':await sign({aud:env.ACCESS_AUD,common_name:null})};
 const paths=['/api/%61gent/queue','/API/AGENT/queue','//api/agent/queue','/api/agent','/api/agent/','/api/%2561gent/queue','/api/x/../agent/queue','/api/%2e%2e/api/agent/queue','/api\\agent/queue'];
 for(const path of paths){
  const viaOwner=await authorize(req(path,'GET',{...owner,...keyHeader}),env);
  assert.ok(viaOwner&&[401,403].includes(viaOwner.status),'owner jwt '+path);
  const dev=await authorize(new Request('http://localhost:5173'+path),{...env,APP_ENV:'development'});
  assert.ok(dev&&[401,403].includes(dev.status),'dev bypass '+path);
 }
 // A path that cannot be decoded is refused outright rather than guessed at.
 assert.equal((await authorize(req('/api/%E0%A4%A','GET',owner),env)).status,400);
 assert.equal((await authorize(new Request('http://localhost:5173/api/agent%'),{...env,APP_ENV:'development'})).status,400);
 // The real agent identity still works through a normalized form.
 const agentJwt={'cf-access-jwt-assertion':await sign({email:null})};
 assert.equal(await authorize(req('/api/agent/queue','GET',{...agentJwt,...keyHeader}),env),null);
});
test('Owner routes are unaffected by the path normalizer',async()=>{
 const dev={...env,APP_ENV:'development'};
 assert.equal(await authorize(new Request('http://localhost:5173/api/data'),dev),null);
 assert.equal(await authorize(new Request('http://localhost:5173/api/hot'),dev),null);
});
test('Rate limiter fails closed when the binding is missing or throws; passes and limits otherwise',async(t)=>{
 const {rateLimit}=await import('../lib/agent-guard.ts');
 const call=async(e)=>(await rateLimit(e,'/api/agent/queue'))??Response.json({ok:true});
 t.mock.method(console,'log',()=>{});
 const missing=await call({...env});
 assert.equal(missing.status,503);assert.equal((await missing.json()).error,'Rate limiter unavailable.');
 const thrown=await call({...env,AGENT_RL:{limit:async()=>{throw new Error('boom');}}});
 assert.equal(thrown.status,503);
 const limited=await call({...env,AGENT_RL:{limit:async()=>({success:false})}});
 assert.equal(limited.status,429);
 let key;const ok=await call({...env,AGENT_RL:{limit:async(o)=>{key=o.key;return {success:true};}}});
 assert.equal(ok.status,200);assert.equal(key,env.AGENT_CLIENT_ID);
});
test('Agent hot view keeps trending content and drops health, quota and config internals',async()=>{
 const {hotView}=await import('../lib/agent-guard.ts');
 const view=hotView({now:'2026-11-02T00:00:00Z',items:[{id:'a',source:'hn',title:'T',url:'u',jev:{model:'m',input_tokens:9},shown:true,rank_score:1}],blowing:[{id:'b',creator:'c',usual_n:3}],viral:[{id:'v',views:5}],
  health:{run:{}},youtube:{configured:true,units_today:4},jev_configured:true,fit_cut:0.5,viral_min_views:10,error:'select * from posts'});
 const text=JSON.stringify(view);
 for(const bad of ['health','units_today','configured','jev','input_tokens','fit_cut','select','rank_score','usual_n'])assert.ok(!text.includes(bad),bad);
 assert.equal(view.items[0].title,'T');assert.equal(view.error,null);
});
