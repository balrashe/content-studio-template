// One tool table (mcp/src/agent-tools.json) for the remote MCP, the stdio MCP and CLI, and the Python SDK. These tests fail when a surface
// drifts from the table, or when the table drifts from what app/api/agent/* actually accepts (the routes are the truth).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,existsSync} from 'node:fs';
import {registerHooks} from 'node:module';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';

registerHooks({resolve(specifier,context,next){
 if(specifier.startsWith('.')){const url=new URL(specifier,context.parentURL);if(existsSync(fileURLToPath(url)+'.ts'))return next(url.href+'.ts',context);}
 return next(specifier,context);
},load(url,context,next){if(url.endsWith('.json')&&(url.includes('/config/')||url.includes('/mcp/src/')))return {format:'module',source:'export default '+readFileSync(new URL(url),'utf8'),shortCircuit:true};return next(url,context);}});
const M=await import('../lib/agent-mcp.ts');
const B=await import('../lib/agent-brief.ts');
const Q=await import('../lib/queue-save.ts');
const {MAX_KEEPERS}=await import('../lib/remake.ts');
const table=JSON.parse(readFileSync(new URL('../mcp/src/agent-tools.json',import.meta.url),'utf8'));
const stdio=await import('../mcp/src/server.mjs');
const {cleanArgs,TOOLS:STDIO}=await import('../mcp/src/tools.mjs');

const rpc=async(method,params,ctx)=>{
 const req=new Request('https://x.example/api/agent/mcp',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});
 return (await M.handleMcpPost(req,ctx)).json();
};
const calls=[];
const ctx=()=>({writesEnabled:true,
 brief:async(d,l)=>{calls.push(['brief',d,l]);return {days:d,candidates:0,keepers:[],pending:[]};},
 audit:async(d,s)=>{calls.push(['audit',d,s]);return {days:d,scope:s};},
 decode:async d=>{calls.push(['decode',d]);return {days:d,videos:[],outside:[],formats:[],weeks:[]};},
 hot:async()=>({items:[],blowing:[],viral:[]}),
 own:async d=>{calls.push(['own',d]);return {days:d,posts:[]};},
 competitors:async()=>({watchlist:{},creators:[],accounts:[]}),
 queue:async()=>({queue:[]}),
 addToQueue:async b=>{calls.push(['add',b]);}});

test('the remote MCP and the stdio MCP serve the identical tools/list',async()=>{
 const remote=(await rpc('tools/list',{},ctx())).result.tools;
 const local=stdio.listTools();
 assert.deepEqual(remote.map(t=>t.name),table.tools.map(t=>t.name));
 assert.deepEqual(local,remote,'same names, titles, descriptions, schemas, allowed values, defaults and annotations');
});

test('the Python package carries a byte-identical copy of the table, and docs/MCP.md shows the current one',()=>{
 const copy=new URL('../sdk/python/content_studio/tools.json',import.meta.url);
 assert.equal(readFileSync(copy,'utf8'),readFileSync(new URL('../mcp/src/agent-tools.json',import.meta.url),'utf8'),'run: node mcp/scripts/sync-agent-tools.mjs');
 const r=spawnSync(process.execPath,[fileURLToPath(new URL('../mcp/scripts/sync-agent-tools.mjs',import.meta.url)),'--check'],{encoding:'utf8'});
 assert.equal(r.status,0,r.stderr);
});

test('the table matches the server: days lists and defaults come from the routes, limits and enums from lib',()=>{
 const tool=n=>table.tools.find(t=>t.name===n);
 for(const t of table.tools){
  const route=readFileSync(new URL(`../app/api/agent/${t.rest.path}/route.ts`,import.meta.url),'utf8');
  assert.match(route,new RegExp(`export async function ${t.rest.method}\\b`),`${t.name}: the ${t.rest.method} handler exists`);
  const m=/daysParam\(req,\[([\d,]+)\],(\d+)\)/.exec(route);
  if(t.params.days){
   assert.ok(m,`${t.name}: the route reads days through daysParam`);
   assert.deepEqual(t.params.days.enum,m[1].split(',').map(Number),`${t.name} days allow-list`);
   assert.equal(t.params.days.default,Number(m[2]),`${t.name} default days`);
   assert.equal('fallback' in t.params.days,false,'the route refuses a value off the list, it no longer falls back');
  }else assert.equal(m,null,`${t.name}: the route takes days but the table does not list it`);
 }
 // brief and audit also clamp inside lib/agent-brief.ts; both must agree with the table.
 for(const v of tool('what_should_i_record_today').params.days.enum)assert.equal(B.briefDays(v),v);
 assert.equal(B.briefDays(21),tool('what_should_i_record_today').params.days.default,'lib still clamps a direct caller; the route refuses the value first');
 for(const v of tool('account_audit').params.days.enum)assert.equal(B.auditDays(v),v);
 assert.equal(B.auditDays(21),tool('account_audit').params.days.default);
 assert.deepEqual(tool('account_audit').params.scope.enum,B.AUDIT_SCOPES);
 assert.equal(tool('account_audit').params.scope.default,'all');
 const limit=tool('what_should_i_record_today').params.limit;
 assert.deepEqual([limit.minimum,limit.maximum,limit.default],[1,MAX_KEEPERS,MAX_KEEPERS]);
 assert.equal(B.briefLimit(MAX_KEEPERS+1),limit.default);assert.equal(B.briefLimit(0),limit.default);
 assert.deepEqual(tool('add_to_film_list').params.status.enum,Q.QUEUE_STATUSES);
 assert.deepEqual(tool('film_list').params.status.enum,Q.QUEUE_STATUSES);
 assert.equal(tool('add_to_film_list').params.status.default,'saved');
 // The routes that take no days must not be given one by the table, and every endpoint is an /api/agent route.
 assert.deepEqual(table.tools.filter(t=>!t.params.days).map(t=>t.name),['hot_now','competitors','film_list','add_to_film_list']);
});

test('the remote MCP accepts every allowed value and rejects every other, from the table',async()=>{
 for(const t of table.tools)for(const [k,spec] of Object.entries(t.params)){
  const base=t.required?.includes('post_id')?{post_id:'p1'}:{};
  const good=spec.enum??(spec.type==='integer'?[spec.minimum,spec.maximum]:[]);
  const bad=spec.type==='integer'?(spec.enum?[Math.max(...spec.enum)+1,21,1.5]:[spec.minimum-1,spec.maximum+1]):spec.enum?['nope']:[];
  for(const v of good){const r=await rpc('tools/call',{name:t.name,arguments:{...base,[k]:v}},ctx());assert.equal(r.result.isError,undefined,`${t.name}.${k}=${v}`);}
  for(const v of bad){
   const r=await rpc('tools/call',{name:t.name,arguments:{...base,[k]:v}},ctx());
   assert.equal(r.result.isError,true,`${t.name}.${k}=${v} must be rejected`);
   if(spec.enum&&Number.isInteger(v)||spec.enum&&typeof v==='string')assert.ok(r.result.content[0].text.includes(spec.enum.join(', ')),'the error lists the allowed values');
  }
 }
});

test('the remote MCP applies the table defaults: 14 days and 4 keepers, 7 days for decode, status saved',async()=>{
 calls.length=0;
 await rpc('tools/call',{name:'what_should_i_record_today',arguments:{}},ctx());
 await rpc('tools/call',{name:'decode',arguments:{}},ctx());
 await rpc('tools/call',{name:'add_to_film_list',arguments:{post_id:'p1'}},ctx());
 assert.deepEqual(calls,[['brief',14,4],['decode',7],['add',{post_id:'p1',status:'saved'}]]);
});

test('the stdio client and the remote MCP resolve the same defaults for every parameter',()=>{
 for(const t of STDIO){
  const defaults=Object.fromEntries(Object.entries(t.params).filter(([,s])=>s.default!==undefined).map(([k,s])=>[k,s.default]));
  assert.deepEqual(cleanArgs(t,t.required?{post_id:'p1'}:{}),{...(t.required?{post_id:'p1'}:{}),...defaults});
 }
});

test('the Python SDK sends the same defaults and rejects the same values as the table',{skip:spawnSync('python3',['--version']).status!==0&&'python3 is not installed'},()=>{
 const script=`
import json, sys
sys.path.insert(0, "sdk/python")
from content_studio import ContentStudio, AgentError
from content_studio.tools import TABLE
c = ContentStudio(env={"STUDIO_URL": "http://127.0.0.1:9", "CF_AGENT_CLIENT_ID": "i", "CF_AGENT_CLIENT_SECRET": "s", "AGENT_API_KEY": "k"})
sent = []
def fake(method, path, query=None, body=None):
    sent.append({"path": path, "query": dict(query or {}), "body": body})
    return {}
c._request = fake
out = {"defaults": {}, "rejected": {}}
for t in TABLE["tools"]:
    kw = {"post_id": "p1"} if t["name"] == "add_to_film_list" else {}
    getattr(c, t["python"])(raw=True, **kw)
    out["defaults"][t["name"]] = {"query": sent[-1]["query"], "body": sent[-1]["body"]}
    for k, spec in t["params"].items():
        bad = None
        if spec["type"] == "integer":
            bad = (max(spec["enum"]) + 1) if "enum" in spec else spec["maximum"] + 1
        elif "enum" in spec:
            bad = "nope"
        if bad is None:
            continue
        n = len(sent)
        try:
            getattr(c, t["python"])(raw=True, **dict(kw, **{k: bad}))
            out["rejected"][t["name"] + "." + k] = False
        except AgentError as e:
            out["rejected"][t["name"] + "." + k] = len(sent) == n and e.code == "usage"
print(json.dumps(out))
`;
 const r=spawnSync('python3',['-c',script],{cwd:fileURLToPath(new URL('..',import.meta.url)),encoding:'utf8'});
 assert.equal(r.status,0,r.stderr);
 const out=JSON.parse(r.stdout);
 for(const t of table.tools){
  const want=(via)=>Object.fromEntries(Object.entries(t.params).filter(([,s])=>s.send===via&&s.default!==undefined).map(([k,s])=>[k,s.default]));
  assert.deepEqual(out.defaults[t.name].query,want('query'),`${t.name}: query defaults`);
  const body=want('body');
  assert.deepEqual(out.defaults[t.name].body,t.rest.method==='POST'?{post_id:'p1',...body}:null,`${t.name}: body`);
 }
 assert.ok(Object.keys(out.rejected).length>=9);
 assert.deepEqual(Object.entries(out.rejected).filter(([,ok])=>!ok),[],'every out-of-range value is a usage error and sends nothing');
});
