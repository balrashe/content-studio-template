// scripts/smoke.mjs against a local stand-in server: what it passes, what it fails, and that it only ever sends a plain GET.
// No network beyond 127.0.0.1, nothing spent.
import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {createServer as standIn} from 'node:http';
import {execFile} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {smoke,probe,isAccessRedirect,PATHS} from '../scripts/smoke.mjs';

const seen=[];
let behave=()=>({status:200});
const server=standIn((req,res)=>{
 seen.push({method:req.method,url:req.url,headers:req.headers,hasBody:req.headers['content-length']!==undefined});
 const {status,location}=behave(req.url);
 res.writeHead(status,location?{Location:location}:{});res.end('x');
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
after(()=>server.close());
const base=`http://127.0.0.1:${server.address().port}`;
// Async, not spawnSync: the stand-in server is in this process, so a blocked event loop would never answer the child.
const run=(args,env={})=>new Promise(r=>execFile(process.execPath,[script,...args],{encoding:'utf8',env:{...process.env,SMOKE_URL:'',...env}},(error,stdout,stderr)=>r({status:error?error.code:0,stdout,stderr})));
const script=fileURLToPath(new URL('../scripts/smoke.mjs',import.meta.url));

test('a Worker that answers 200 for pages and 404 for the unknown address passes, and only plain GETs are sent',async()=>{
 seen.length=0;behave=url=>({status:url==='/smoke-check-no-such-page'?404:url==='/api/data'?401:200});
 const r=await smoke(base);
 assert.equal(r.ok,true,r.problems.join('; '));
 assert.equal(r.rows.length,PATHS.length);
 assert.ok(seen.every(s=>s.method==='GET'&&!s.hasBody&&!s.headers.authorization&&!s.headers.cookie),'GET only, no body, no credentials');
 for(const path of ['/cdn-cgi/handler/scheduled','/api/sync','/api/import','/api/scrape','/api/transcribe','/api/agent'])assert.ok(!PATHS.some(p=>p.startsWith(path)),path+' is never probed');
});

test('the Cloudflare Access redirect on / is the expected answer from the live site',async()=>{
 behave=url=>url==='/'?{status:302,location:'https://team.cloudflareaccess.com/cdn-cgi/access/login/x?kid=1'}:{status:302,location:'https://team.cloudflareaccess.com/cdn-cgi/access/login/y'};
 const r=await smoke(base);
 assert.equal(r.ok,true,r.problems.join('; '));
 assert.equal(isAccessRedirect(302,'https://t.cloudflareaccess.com/login'),true);
 assert.equal(isAccessRedirect(302,'https://example.com/login'),false);
 assert.equal(isAccessRedirect(200,'https://t.cloudflareaccess.com/login'),false);
});

test('a 5xx on any path fails the check and names the path',async()=>{
 behave=url=>({status:url==='/hot'?500:200});
 const r=await smoke(base);
 assert.equal(r.ok,false);assert.deepEqual(r.problems,['/hot: HTTP 500']);
 behave=url=>({status:url==='/'?503:200});
 assert.equal((await smoke(base)).problems.length,1);
});

test('/ that redirects somewhere other than Access, or answers 404, fails',async()=>{
 behave=url=>url==='/'?{status:302,location:'https://elsewhere.example/'}:{status:200};
 assert.match((await smoke(base)).problems[0],/expected 200 or the Cloudflare Access redirect/);
 behave=url=>({status:url==='/'?404:200});
 assert.equal((await smoke(base)).ok,false);
});

test('an unreachable server is a failure, not a crash',async()=>{
 const row=await probe('http://127.0.0.1:1','/');
 assert.equal(row.status,null);assert.ok(row.error);
 const r=await smoke('http://127.0.0.1:1',undefined,['/']);
 assert.equal(r.ok,false);assert.match(r.problems[0],/no answer/);
});

test('the command exits 0 on a pass, 1 on a failure and 2 without an address',async()=>{
 behave=()=>({status:200});
 const ok=await run([base]);
 assert.equal(ok.status,0,ok.stderr);assert.match(ok.stdout,/Smoke check passed/);
 behave=url=>({status:url==='/ideas'?502:200});
 const bad=await run([base]);
 assert.equal(bad.status,1);assert.match(bad.stderr,/\/ideas: HTTP 502/);
 const none=await run([]);
 assert.equal(none.status,2);
 const odd=await run(['ftp://x']);
 assert.equal(odd.status,2);
});
