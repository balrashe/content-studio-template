import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync,existsSync} from 'node:fs';
import {registerHooks} from 'node:module';
import {fileURLToPath} from 'node:url';

registerHooks({resolve(specifier,context,next){
 if(specifier.startsWith('.')){const url=new URL(specifier,context.parentURL);if(existsSync(fileURLToPath(url)+'.ts'))return next(url.href+'.ts',context);}
 return next(specifier,context);
},load(url,context,next){if(url.endsWith('/config/sources.json'))return {format:'module',source:'export default '+readFileSync(new URL(url),'utf8'),shortCircuit:true};return next(url,context);}});
const {ingest}=await import('../lib/ingest.ts');
const {examples}=await import('../lib/model.ts');
const {transcribeOutliers,storedSponsorship}=await import('../lib/transcripts.ts');
const {beatsFromSegments}=await import('../lib/beats.ts');

function database(){
 const sql=new DatabaseSync(':memory:');
 for(const name of readdirSync(new URL('../drizzle/',import.meta.url)).filter(x=>x.endsWith('.sql')).sort())sql.exec(readFileSync(new URL('../drizzle/'+name,import.meta.url),'utf8'));
 let count=0;let beforeBatch=null;
 const db={prepare(query){count++;return {bind(...values){return statement(query,values);},...statement(query,[])};},async batch(statements){beforeBatch?.(sql);beforeBatch=null;sql.exec('BEGIN');try{const results=statements.map(s=>s.run());sql.exec('COMMIT');return results;}catch(e){sql.exec('ROLLBACK');throw e;}}};
 function statement(query,values){return {async all(){return {results:sql.prepare(query).all(...values)};},async first(){return sql.prepare(query).get(...values)??null;},run(){const result=sql.prepare(query).run(...values);return {meta:{changes:Number(result.changes)}};}};}
 return {db,sql,count:()=>count,intercept(fn){beforeBatch=fn;}};
}
const post=(id,views=100)=>({...examples()[0],id,example:false,views,published_at:'2026-09-01T12:00:00.000Z',observed_at:'2026-09-07T12:00:00.000Z',url:'https://www.instagram.com/p/'+id+'/',human_reviewed:false,hook:null,theme:null,beats:[],raw:{caption:'Claude coding workflow'}});

test('700-post ingest uses bounded statements, preserves snapshots and source toggles',async()=>{
 const d=database();const posts=Array.from({length:700},(_,i)=>post('post'+i));
 const result=await ingest(d.db,{posts,runs:[]});
 assert.equal(result.imported,700);
 const statements=d.count();
 assert.ok(statements>1,`700 posts must not be written in a single unbounded statement, saw ${statements}`);
 assert.ok(statements<40,`700 posts chunked at 50 should stay near 34 statements, saw ${statements}`);
 d.sql.prepare('UPDATE sources SET enabled=0 WHERE id=?').run('your_handle-Instagram');
 await ingest(d.db,{posts:[post('post0',150)],runs:[]});
 assert.equal(d.sql.prepare('SELECT COUNT(*) n FROM posts').get().n,700);
 assert.equal(d.sql.prepare('SELECT enabled FROM sources WHERE id=?').get('your_handle-Instagram').enabled,0);
 assert.equal(d.sql.prepare('SELECT COUNT(*) n FROM metric_snapshots').get().n,700);
});

test('ingest compare-and-swap never replaces a concurrent review',async()=>{
 const d=database();await ingest(d.db,{posts:[post('one')],runs:[]});
 d.intercept(sql=>{const row=sql.prepare('SELECT payload FROM posts WHERE id=?').get('one');const p={...JSON.parse(row.payload),hook:'Owner correction',human_reviewed:true};sql.prepare('UPDATE posts SET hook=?,human_reviewed=1,payload=? WHERE id=?').run(p.hook,JSON.stringify(p),'one');});
 const result=await ingest(d.db,{posts:[post('one',200)],runs:[]});
 assert.equal(result.imported,0);assert.equal(result.skipped,1);
 assert.equal(JSON.parse(d.sql.prepare('SELECT payload FROM posts WHERE id=?').get('one').payload).hook,'Owner correction');
 await ingest(d.db,{posts:[post('one',200)],runs:[]});
 const stored=JSON.parse(d.sql.prepare('SELECT payload FROM posts WHERE id=?').get('one').payload);
 assert.equal(stored.hook,'Owner correction');assert.equal(stored.views,200);
});

test('concurrent transcript calls share one paid daily claim and preserve an in-flight review',async()=>{
 const d=database();const candidates=Array.from({length:13},(_,i)=>({...post('video'+i,i===12?10000:100),account_id:'example_creator_one-Instagram',published_at:new Date(Date.UTC(2026,7,i+1,12)).toISOString()}));
 await ingest(d.db,{posts:candidates,runs:[]});
 const original=globalThis.fetch;let calls=0;
 globalThis.fetch=async(url)=>{if(url.includes('/runs?')){calls++;assert.match(url,/maxTotalChargeUsd=0.05/);return Response.json({data:{id:'test-run',status:'ABORTED',defaultDatasetId:'test-dataset'}});}assert.match(url,/datasets\/test-dataset\/items/);const row=d.sql.prepare('SELECT payload FROM posts WHERE id=?').get('video12');const p={...JSON.parse(row.payload),hook:'Reviewed while transcribing',human_reviewed:true};d.sql.prepare('UPDATE posts SET payload=? WHERE id=?').run(JSON.stringify(p),'video12');return Response.json([{code:'video12',text:'Synthetic spoken script',segments:[{start:0,end:2,text:'Synthetic spoken script'}]}]);};
 try{const results=await Promise.all([transcribeOutliers(d.db,{APIFY_TOKEN:'test',APIFY_PAID_FREEZE_UNTIL:'off'},{sponsored:storedSponsorship,beats:beatsFromSegments}),transcribeOutliers(d.db,{APIFY_TOKEN:'test',APIFY_PAID_FREEZE_UNTIL:'off'},{sponsored:storedSponsorship,beats:beatsFromSegments})]);assert.equal(calls,1);assert.equal(results.reduce((n,r)=>n+r.transcribed,0),1);const p=JSON.parse(d.sql.prepare('SELECT payload FROM posts WHERE id=?').get('video12').payload);assert.equal(p.hook,'Reviewed while transcribing');assert.equal(p.transcript,'Synthetic spoken script');}finally{globalThis.fetch=original;}
});
