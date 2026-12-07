import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPair,exportJWK,SignJWT} from 'jose';
import {authorize} from '../lib/auth.ts';

const env={APP_ENV:'production',ACCESS_TEAM_DOMAIN:'https://studio-test.cloudflareaccess.com',ACCESS_AUD:'studio',OWNER_EMAIL:'owner@example.com',INGEST_TOKEN:'test-only-machine-secret'};
const req=(path='/api/data',method='GET',headers={})=>new Request('https://studio.example.com'+path,{method,headers});

test('Hosted data fails closed, including spoofed Origin and email headers',async()=>{
 assert.equal((await authorize(req(),{})).status,503);
 assert.equal((await authorize(req('/api/data','GET',{'cf-access-authenticated-user-email':env.OWNER_EMAIL}),env)).status,401);
 assert.equal((await authorize(req('/api/transcribe','POST',{origin:'https://studio.example.com'}),env)).status,401);
 assert.equal((await authorize(new Request('http://localhost/'),env)).status,401);
});
test('Machine credentials are limited to free POST collection endpoints and can never spend',async()=>{
 const headers={authorization:'Bearer '+env.INGEST_TOKEN};
 for(const path of ['/api/import','/api/sync'])assert.equal(await authorize(req(path,'POST',headers),env),null);
 for(const [path,method] of [['/api/data','GET'],['/api/queue','POST'],['/api/posts/id','PATCH'],['/api/sync','GET'],['/api/transcribe','POST'],['/api/scrape','POST'],['/api/lookup','POST']])assert.equal((await authorize(req(path,method,headers),env)).status,401);
 assert.equal((await authorize(req('/api/sync','POST',{authorization:'Bearer wrong'}),env)).status,401);
});
test('Local development requires an explicit setting and loopback host, with CSRF protection',async()=>{
 const local={APP_ENV:'development'};
 assert.equal(await authorize(new Request('http://localhost:5173/'),local),null);
 assert.equal((await authorize(req(),local)).status,503);
 assert.equal((await authorize(new Request('http://localhost:5173/api/sync',{method:'POST'}),local)).status,403);
 assert.equal(await authorize(new Request('http://localhost:5173/api/sync',{method:'POST',headers:{origin:'http://localhost:5173'}}),local),null);
});
test('Signed owner JWTs enforce signature, issuer, audience, expiration, owner and CSRF',async(t)=>{
 const {privateKey,publicKey}=await generateKeyPair('RS256');
 const jwk={...await exportJWK(publicKey),kid:'test-key',alg:'RS256',use:'sig'};
 t.mock.method(globalThis,'fetch',async url=>{
  assert.equal(String(url),env.ACCESS_TEAM_DOMAIN+'/cdn-cgi/access/certs');
  return Response.json({keys:[jwk]});
 });
 const sign=(claims={},key=privateKey)=>new SignJWT({email:env.OWNER_EMAIL,...claims}).setProtectedHeader({alg:'RS256',kid:'test-key'}).setIssuer(claims.iss??env.ACCESS_TEAM_DOMAIN).setAudience(claims.aud??env.ACCESS_AUD).setSubject('owner-id').setIssuedAt().setExpirationTime(claims.exp??'5m').sign(key);
 const token=await sign();
 const headers={'cf-access-jwt-assertion':token};
 assert.equal(await authorize(req('/api/data','GET',headers),env),null);
 assert.equal(await authorize(req('/api/queue','POST',{...headers,origin:'https://studio.example.com'}),env),null);
 assert.equal((await authorize(req('/api/queue','POST',{...headers,origin:'https://attacker.example'}),env)).status,403);
 for(const claims of [{aud:'wrong'},{iss:'https://other.cloudflareaccess.com'},{exp:1},{email:'someone@example.com'}]){
  const denied=await authorize(req('/api/data','GET',{'cf-access-jwt-assertion':await sign(claims)}),env);
  assert.ok(denied.status===401||denied.status===403);
 }
 const other=await generateKeyPair('RS256');
 assert.equal((await authorize(req('/api/data','GET',{'cf-access-jwt-assertion':await sign({},other.privateKey)}),env)).status,401);
});
