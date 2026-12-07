// The remote MCP endpoint (lib/agent-mcp.ts) and the two views it serves with the REST routes
// (lib/agent-brief.ts: brief and audit). Auth is not tested here: tests/agent-access.test.mjs covers the
// door that app/api/agent/mcp shares with every /api/agent/* route.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,existsSync} from 'node:fs';
import {registerHooks} from 'node:module';
import {fileURLToPath} from 'node:url';

registerHooks({resolve(specifier,context,next){
 if(specifier.startsWith('.')){const url=new URL(specifier,context.parentURL);if(existsSync(fileURLToPath(url)+'.ts'))return next(url.href+'.ts',context);}
 return next(specifier,context);
},load(url,context,next){if(url.endsWith('.json')&&(url.includes('/config/')||url.includes('/mcp/src/')))return {format:'module',source:'export default '+readFileSync(new URL(url),'utf8'),shortCircuit:true};return next(url,context);}});
const M=await import('../lib/agent-mcp.ts');
const B=await import('../lib/agent-brief.ts');
const {compute}=await import('../lib/model.ts');

/* ------------------------------------------------------------------ MCP protocol */

const calls=[];
const ctx=(over={})=>({
 writesEnabled:false,
 brief:async(days,limit)=>{calls.push(['brief',days,limit]);return {days,candidates:1,keepers:[{verdict:'keep'},{verdict:'twist'}],pending:[]};},
 audit:async(days,scope)=>{calls.push(['audit',days,scope]);return {days,scope,own:{totals:{posts:3,median_views:900}}};},
 decode:async days=>({now:'n',days,summary:{winning_format:{label:'Hot take',multiple:2.1}},formats:[],videos:Array.from({length:60},(_,i)=>({id:'v'+i,caption:'c'.repeat(900),transcript:'t'.repeat(5000),views:i})),outside:[],weeks:[]}),
 hot:async()=>({items:[],blowing:[],viral:[]}),
 own:async days=>({now:'n',days,summary:[],posts:[]}),
 competitors:async()=>({watchlist:{creators:2,accounts:3,median_views:10},creators:[],accounts:[{a:1}]}),
 queue:async()=>({queue:[]}),
 addToQueue:async body=>{calls.push(['add',body]);},
 ...over
});
const post=(body,headers={})=>new Request('https://studio.example.com/api/agent/mcp',{method:'POST',headers:{'content-type':'application/json',...headers},body:typeof body==='string'?body:JSON.stringify(body)});
const rpc=async(method,params,c=ctx(),id=1)=>{const res=await M.handleMcpPost(post({jsonrpc:'2.0',id,method,params}),c);return {res,body:res.status===202?null:await res.json()};};

test('initialize negotiates the protocol version and advertises tools only',async()=>{
 const {res,body}=await rpc('initialize',{protocolVersion:'2025-03-26',capabilities:{},clientInfo:{name:'t',version:'1'}});
 assert.equal(res.status,200);
 assert.equal(res.headers.get('cache-control'),'no-store');
 assert.equal(body.jsonrpc,'2.0');assert.equal(body.id,1);
 assert.equal(body.result.protocolVersion,'2025-03-26');
 assert.deepEqual(Object.keys(body.result.capabilities),['tools']);
 assert.equal(body.result.serverInfo.name,'content-studio');
 const newer=await rpc('initialize',{protocolVersion:'2099-01-01'});
 assert.equal(newer.body.result.protocolVersion,M.SUPPORTED_PROTOCOLS[0],'an unknown version gets the newest this server speaks');
 const bad=await rpc('initialize',{});
 assert.equal(bad.body.error.code,-32602);
});

test('notifications answer 202 with no body; ping answers {}',async()=>{
 const note=await M.handleMcpPost(post({jsonrpc:'2.0',method:'notifications/initialized'}),ctx());
 assert.equal(note.status,202);assert.equal(await note.text(),'');
 const odd=await M.handleMcpPost(post({jsonrpc:'2.0',method:'notifications/whatever',params:{x:1}}),ctx());
 assert.equal(odd.status,202,'any notification is accepted and ignored');
 const answer=await M.handleMcpPost(post({jsonrpc:'2.0',id:7,result:{}}),ctx());
 assert.equal(answer.status,202,'a client response to a server request is accepted');
 assert.deepEqual((await rpc('ping')).body.result,{});
});

test('GET and DELETE are 405 and name POST',async()=>{
 const res=M.methodNotAllowed();
 assert.equal(res.status,405);assert.equal(res.headers.get('allow'),'POST');
});

test('tools/list: the eight tools, snake_case, schemas, read-only hints, and small',async()=>{
 const {body}=await rpc('tools/list');
 const tools=body.result.tools;
 assert.deepEqual(tools.map(t=>t.name),['what_should_i_record_today','account_audit','decode','hot_now','own_posts','competitors','film_list','add_to_film_list']);
 for(const t of tools){
  assert.match(t.name,/^[a-z]+(_[a-z]+)*$/);
  assert.ok(t.description.length>40,'written for a model');
  assert.equal(t.inputSchema.type,'object');
  assert.equal(t.inputSchema.additionalProperties,false);
  assert.equal(typeof t.annotations.readOnlyHint,'boolean');
 }
 assert.deepEqual(tools.filter(t=>!t.annotations.readOnlyHint).map(t=>t.name),['add_to_film_list']);
 assert.deepEqual(tools.at(-1).inputSchema.required,['post_id']);
 assert.ok(JSON.stringify(tools).length<8000,'tools/list stays cheap: '+JSON.stringify(tools).length);
});

test('unknown methods and malformed bodies get proper JSON-RPC errors',async()=>{
 const unknown=await rpc('resources/list');
 assert.equal(unknown.res.status,200);assert.equal(unknown.body.error.code,-32601);assert.equal(unknown.body.id,1);
 const garbage=await M.handleMcpPost(post('{not json'),ctx());
 assert.equal(garbage.status,400);assert.equal((await garbage.json()).error.code,-32700);
 const notRpc=await M.handleMcpPost(post({hello:'world'}),ctx());
 assert.equal((await notRpc.json()).error.code,-32600);
 const empty=await M.handleMcpPost(post([]),ctx());
 assert.equal(empty.status,400);
 const huge=await M.handleMcpPost(post('x'.repeat(200000)),ctx());
 assert.equal(huge.status,413);
 const noTool=await rpc('tools/call',{name:'does_not_exist',arguments:{}});
 assert.equal(noTool.body.error.code,-32602);
 const noName=await rpc('tools/call',{});
 assert.equal(noName.body.error.code,-32602);
});

test('a batch answers every request and skips notifications',async()=>{
 const res=await M.handleMcpPost(post([{jsonrpc:'2.0',id:1,method:'ping'},{jsonrpc:'2.0',method:'notifications/initialized'},{jsonrpc:'2.0',id:'b',method:'tools/list'}]),ctx());
 const body=await res.json();
 assert.deepEqual(body.map(r=>r.id),[1,'b']);
 const only=await M.handleMcpPost(post([{jsonrpc:'2.0',method:'notifications/initialized'}]),ctx());
 assert.equal(only.status,202);
});

test('a tool result is one text block: a summary line, then compact JSON',async()=>{
 calls.length=0;
 const {body}=await rpc('tools/call',{name:'what_should_i_record_today',arguments:{}});
 assert.equal(body.result.isError,undefined);
 assert.equal(body.result.content.length,1);
 assert.equal(body.result.content[0].type,'text');
 const [summary,json,...rest]=body.result.content[0].text.split('\n');
 assert.equal(rest.length,0);
 assert.match(summary,/^2 keepers/);
 assert.equal(JSON.parse(json).candidates,1);
 assert.deepEqual(calls[0],['brief',14,4],'defaults are applied: 14 days, 4 keepers');
 const audit=await rpc('tools/call',{name:'account_audit',arguments:{days:'7',scope:'own'}});
 assert.deepEqual(calls.at(-1),['audit',7,'own'],'a numeric string is accepted for an integer');
 assert.match(audit.body.result.content[0].text,/^Audit of own over 7 days: 3 posts, median views 900\./);
});

test('big views are trimmed for the model: decode keeps the top videos, cuts captions and drops transcripts by default',async()=>{
 const {body}=await rpc('tools/call',{name:'decode',arguments:{limit:5}});
 const data=JSON.parse(body.result.content[0].text.split('\n')[1]);
 assert.equal(data.videos.length,5);assert.equal(data.videos_total,60);
 assert.ok(data.videos.every(v=>v.caption.length<=280&&!('transcript' in v)));
 const withText=JSON.parse((await rpc('tools/call',{name:'decode',arguments:{limit:2,include_transcripts:true}})).body.result.content[0].text.split('\n')[1]);
 assert.ok(withText.videos[0].transcript.length<=1200);
 const competitors=JSON.parse((await rpc('tools/call',{name:'competitors',arguments:{}})).body.result.content[0].text.split('\n')[1]);
 assert.ok(!('accounts' in competitors),'the long accounts list is opt-in');
});

test('add_to_film_list is blocked when writes are off, and nothing is written',async()=>{
 calls.length=0;
 const {res,body}=await rpc('tools/call',{name:'add_to_film_list',arguments:{post_id:'abc'}});
 assert.equal(res.status,200,'a refused tool is a tool error, not a protocol error');
 assert.equal(body.result.isError,true);
 assert.match(body.result.content[0].text,/Writes are off/);
 assert.equal(calls.length,0,'the film list was never touched');
});

test('add_to_film_list writes when enabled, and the owner rules surface as a tool error',async()=>{
 calls.length=0;
 const on=ctx({writesEnabled:true});
 const done=await rpc('tools/call',{name:'add_to_film_list',arguments:{post_id:'abc',status:'filming'}},on);
 assert.equal(done.body.result.isError,undefined);
 assert.deepEqual(calls[0],['add',{post_id:'abc',status:'filming'}]);
 const refused=await rpc('tools/call',{name:'add_to_film_list',arguments:{post_id:'own1'}},ctx({writesEnabled:true,addToQueue:async()=>{throw new M.McpToolError('This source is research-only, not an organic remake candidate');}}));
 assert.equal(refused.body.result.isError,true);
 assert.match(refused.body.result.content[0].text,/research-only/);
});

test('bad arguments give isError, never a crash or a leak',async()=>{
 const cases=[
  ['what_should_i_record_today',{days:'abc'}],
  ['what_should_i_record_today',{days:99}],
  ['what_should_i_record_today',{limit:9}],
  ['what_should_i_record_today',{surprise:true}],
  ['account_audit',{scope:'everyone'}],
  ['add_to_film_list',{}],
  ['add_to_film_list',{post_id:''}],
  ['add_to_film_list',{post_id:'x'.repeat(500)}],
  ['add_to_film_list',{post_id:'a',status:'deleted'}],
  ['own_posts',{limit:1.5}],
  ['decode',{include_transcripts:'maybe'}],
  ['film_list','not an object'],
  ['hot_now',null]
 ];
 for(const [name,args] of cases){
  const {res,body}=await rpc('tools/call',{name,arguments:args},ctx({writesEnabled:true}));
  assert.equal(res.status,200,name);
  assert.equal(body.result?.isError,true,`${name} ${JSON.stringify(args)} should be a tool error`);
  assert.match(body.result.content[0].text,/^Invalid arguments for /);
 }
 // A tool that throws something unexpected is a generic tool error: no SQL, no stack.
 const boom=await rpc('tools/call',{name:'film_list',arguments:{}},ctx({queue:async()=>{throw new Error('SQLITE_ERROR: no such table remake_queue');}}));
 assert.equal(boom.body.result.isError,true);
 assert.equal(boom.body.result.content[0].text,'film_list failed. Try again later.');
 // Omitted arguments are fine for tools with no required inputs.
 const noArgs=await rpc('tools/call',{name:'film_list'});
 assert.equal(noArgs.body.result.isError,undefined);
});

/* ------------------------------------------------------------------ brief and audit */

const day=86400000,now=new Date(Date.UTC(2026,9,27,16)),at=d=>new Date(now.getTime()-d*day).toISOString();
const base={platform:'Instagram',own:false,url:null,views:null,likes:null,comments:null,saves:null,hook:null,hook_source:null,transcript:null,transcript_source:null,transcript_segments:[],format_class:'other',cta_type:null,cta_keyword:null,theme:null,theme_tags:[],human_reviewed:false,duration:30,on_screen:null,beats:[],beats_source:null,why:null,sponsored:false,sponsored_reason:null,missing_reason:null,example:false,observed_at:at(0),raw:{caption:'Comment council and I will send the setup #claude'},baseline:null,baseline_n:0,views_vs_floor:null,is_outlier:null};
const script='Your door squeaks every morning and you have no idea why. The routine is called the Candle Rub and it is completely free. Rub wax along each hinge pin and swing the door ten times. Comment hinge and I will send the checklist.';
const cues=script.split('. ').map((t,i)=>({start:i*5,end:i*5+5,text:t.endsWith('.')?t:t+'.'}));

/** Six creators each with 12 quiet posts and one breakout; one breakout has no URL, one is already published. */
function world(){
 const out=[];
 for(let c=0;c<6;c++){
  const id='creator'+c+'-Instagram';
  for(let i=0;i<12;i++)out.push({...base,id:id+'-p'+i,account_id:id,creator:'creator'+c,published_at:at(40+i),views:10000+i*10,comments:200});
  out.push({...base,id:id+'-hit',account_id:id,creator:'creator'+c,published_at:at(3+c),views:(8+c)*10000,comments:2000,url:c===5?null:`https://www.instagram.com/p/hit${c}/`,
   transcript:script,transcript_source:'apify-instagram',transcript_segments:cues,raw:{caption:'x'.repeat(900)}});
 }
 // Your own: mostly talking head that does badly, one list that does well; one post with no view count.
 for(let i=0;i<10;i++)out.push({...base,id:'own'+i,account_id:'your_handle-Instagram',creator:'your_handle',own:true,platform:'Instagram',published_at:at(1+i*3),views:i<4?800:i===9?9000:6000,format_class:i<4?'talking head':'list',url:'https://www.instagram.com/p/own'+i+'/'});
 out.push({...base,id:'own-null',account_id:'your_handle-Instagram',creator:'your_handle',own:true,published_at:at(2),views:null,missing_reason:'Collector returned no play count'});
 return compute(out);
}

test('brief: at most 4 keepers, every keep cites a URL, script beats are verbatim, nothing invented',()=>{
 const posts=world();
 const brief=B.briefView(posts,{days:14,limit:4,now});
 assert.ok(brief.keepers.length>=1&&brief.keepers.length<=4);
 assert.equal(brief.keepers.length,4,'six outliers, one without a URL: four of the remaining five fit the cap');
 for(const k of brief.keepers){
  assert.match(k.url,/^https:\/\/www\.instagram\.com\/p\/hit/);
  assert.ok(['keep','twist'].includes(k.verdict));
  assert.ok(k.multiple>=3);
  assert.equal(k.baseline.prior_posts,12);
  assert.ok(k.caption.length<=280);
  assert.ok(k.script.hook.includes('Your door squeaks every morning'));
  assert.ok(script.includes(k.script.hook),'hook is a verbatim substring of what was said');
  assert.ok(k.skeleton,'keep and twist carry a teleprompter skeleton');
 }
 assert.deepEqual(brief.keepers.map(k=>k.rank),[1,2,3,4]);
 assert.ok(brief.keepers[0].multiple>=brief.keepers[1].multiple,'highest multiple first');
 assert.ok(brief.notes.some(n=>/no source URL/.test(n)),'the URL-less breakout is named, not silently dropped');
 const one=B.briefView(posts,{days:14,limit:1,now});
 assert.equal(one.keepers.length,1);
 assert.equal(B.briefView(posts,{days:14,limit:99,now}).keepers.length,4,'the cap holds even when asked for more');
 assert.equal(B.briefView(posts,{days:14,limit:4,now,status:new Map(brief.keepers.map(k=>[k.id,'published']))}).keepers.every(k=>!brief.keepers.some(x=>x.id===k.id)),true,'posts the owner already published are not offered again');
});

test('brief: an idea-only source is never a keeper, however far it beats its median',()=>{
 // example_creator_four is flagged idea-only in lib/model.ts: studied for ideas, never filmed. Give the owner the biggest breakout in the window.
 const id='example_creator_four-Instagram',out=world().map(p=>({...p}));
 for(let i=0;i<12;i++)out.push({...base,id:id+'-p'+i,account_id:id,creator:'example_creator_four',published_at:at(40+i),views:10000,comments:200});
 out.push({...base,id:id+'-hit',account_id:id,creator:'example_creator_four',published_at:at(2),views:900000,comments:9000,url:'https://www.instagram.com/p/idea/',transcript:script,transcript_source:'apify-instagram',transcript_segments:cues});
 const posts=compute(out),brief=B.briefView(posts,{days:14,limit:4,now});
 assert.ok(posts.find(p=>p.id===id+'-hit').views_vs_floor>=3,'the idea-only post is a real outlier, so only the rule keeps it out');
 assert.ok(!brief.keepers.some(k=>k.id===id+'-hit'),'not a keeper');
 assert.ok(!B.briefView(posts,{days:14,limit:1,now}).keepers.some(k=>k.creator==='example_creator_four'),'not even as the top single pick');
 assert.equal(brief.keepers.length,4,'the other creators still fill the cap');
});

test('brief: your own last 14 days keep null as null, and weak shapes land in avoid',()=>{
 const brief=B.briefView(world(),{days:14,now});
 const own=brief.own_last_14d;
 assert.equal(own.days,14);
 assert.ok(own.note&&/no view count/.test(own.note),'the post with no views is called out as null, not 0');
 const ig=own.by_platform.find(p=>p.platform==='Instagram');
 assert.ok(ig.posts>=1&&ig.median_views!==null);
 assert.ok(brief.avoid.some(a=>a.by==='format'&&a.key==='talking head'&&a.vs_your_usual<=0.7),JSON.stringify(brief.avoid));
 assert.ok(brief.avoid.every(a=>a.posts>=4&&/your usual/.test(a.why)));
 const empty=B.briefView([],{days:14,now});
 assert.deepEqual([empty.keepers.length,empty.own_last_14d.total_views,empty.own_last_14d.last_post_at,empty.avoid.length],[0,null,null,0],'no data is unknown, never zero');
 assert.ok(empty.notes.length>0);
});

const roster=[
 ...Array.from({length:6},(_,c)=>({id:'creator'+c+'-Instagram',creator:'creator'+c,handle:'creator'+c,platform:'Instagram',tier:1,own:false,url:null})),
 {id:'ghost-TikTok',creator:'ghost',handle:'ghost',platform:'TikTok',tier:2,own:false,url:null},
 {id:'your_handle-Instagram',creator:'your_handle',handle:'your_handle',platform:'Instagram',tier:0,own:true,url:null}
];

test('audit: own and competitors, trend against the prior period, rankings, coverage with reasons',()=>{
 const posts=world();
 const audit=B.auditView(posts,roster,{days:30,scope:'all',now});
 assert.deepEqual([audit.days,audit.scope],[30,'all']);
 const own=audit.own;
 assert.equal(own.totals.posts,11);
 assert.equal(own.totals.no_views,1);
 assert.equal(own.platforms[0].platform,'Instagram');
 assert.ok(own.coverage.missing_reasons.some(r=>/no play count/.test(r.reason)),'a gap states its reason');
 assert.equal(own.coverage.views_missing,1);
 assert.equal(own.coverage.saves_known,0,'saves were never reported, so none are known');
 assert.ok(own.best.length>0&&own.worst.length>0);
 assert.ok(own.best[0].views>=own.worst[0].views);
 assert.ok(own.breakdown.format.some(r=>r.key==='talking head'));
 assert.ok('gaps' in own.totals&&'posts_per_week' in own.totals);
 const comp=audit.competitors;
 assert.equal(comp.watchlist_ranking[0].rank,1);
 assert.ok(comp.watchlist_ranking.every(r=>r.vs_watchlist_median===null||r.vs_watchlist_median>0));
 assert.ok(comp.silent_accounts.includes('ghost (TikTok)'),'an account with no posts is named, not scored');
 const ghost=comp.accounts.find(a=>a.creator==='ghost');
 assert.equal(ghost.median_views,null);assert.equal(ghost.missing,'no posts collected in this window');
 assert.ok(comp.accounts.find(a=>a.creator==='creator0').median_change_pct!==undefined);
});

test('audit: scope limits the sections, and bad input falls back to the defaults',()=>{
 const posts=world();
 assert.deepEqual(Object.keys(B.auditView(posts,roster,{scope:'own',now})).filter(k=>['own','competitors'].includes(k)),['own']);
 assert.deepEqual(Object.keys(B.auditView(posts,roster,{scope:'competitors',now})).filter(k=>['own','competitors'].includes(k)),['competitors']);
 const odd=B.auditView(posts,roster,{days:11,scope:'nope',now});
 assert.equal(odd.days,30);assert.equal(odd.scope,'all');
 const empty=B.auditView([],roster,{now});
 assert.equal(empty.own.totals.total_views,null,'no posts means unknown total, not 0');
 assert.equal(empty.own.totals.median_views,null);
 assert.ok(JSON.stringify(B.auditView(posts,roster,{scope:'all',now})).length<30000,'audit stays compact');
});
