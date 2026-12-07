// metric_snapshots.raw used to hold a full copy of the raw source record on every read (about 56 MB locally). Its one
// reader, /api/data, takes json_extract(raw,'$.metric_source'). New rows keep only that; these tests pin that the reader
// sees exactly what it saw before, that old rows are left alone, and that the post payload still carries the full record.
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
const {ingest,snapshotRaw}=await import('../lib/ingest.ts');
const {examples}=await import('../lib/model.ts');

function database(){
 const sql=new DatabaseSync(':memory:');
 for(const name of readdirSync(new URL('../drizzle/',import.meta.url)).filter(x=>x.endsWith('.sql')).sort())sql.exec(readFileSync(new URL('../drizzle/'+name,import.meta.url),'utf8'));
 const statement=(query,values)=>({async all(){return {results:sql.prepare(query).all(...values)};},async first(){return sql.prepare(query).get(...values)??null;},run(){const r=sql.prepare(query).run(...values);return {meta:{changes:Number(r.changes)}};}});
 const db={prepare(query){return {bind(...values){return statement(query,values);},...statement(query,[])};},async batch(list){sql.exec('BEGIN');try{const out=list.map(s=>s.run());sql.exec('COMMIT');return out;}catch(e){sql.exec('ROLLBACK');throw e;}}};
 return {db,sql};
}
const post=(id,raw,observed='2026-09-07T12:00:00.000Z')=>({...examples()[0],id,example:false,views:100,published_at:'2026-09-01T12:00:00.000Z',observed_at:observed,url:'https://www.instagram.com/p/'+id+'/',human_reviewed:false,hook:null,theme:null,beats:[],raw});
// The reader in app/api/data/route.ts, without its join and window.
const reader="SELECT json_extract(raw,'$.metric_source') source FROM metric_snapshots WHERE post_id=?";

test('snapshotRaw keeps only metric_source, and stores {} when there is none (the column is NOT NULL)',()=>{
 assert.equal(snapshotRaw({caption:'x',metric_source:'oneup',oneup:{stats:{views:5}}}),'{"metric_source":"oneup"}');
 assert.equal(snapshotRaw({caption:'x',videoUrl:'https://cdn/v.mp4'}),'{}');
 for(const odd of [null,undefined,'a string',[1,2],42])assert.equal(snapshotRaw(odd),'{}');
});

test('the /api/data reader reads the same source from a new slim row as from an old full one',async()=>{
 const d=database();
 const big={caption:'Claude coding workflow '.repeat(50),latestComments:Array.from({length:20},(_,i)=>({text:'c'+i})),metric_source:'oneup'};
 // An old full row, written the way ingest used to.
 d.sql.prepare('INSERT INTO metric_snapshots (id,post_id,observed_at,views,likes,comments,saves,raw) VALUES (?,?,?,?,?,?,?,?)').run('old@1','old','2026-09-06T12:00:00.000Z',1,null,null,null,JSON.stringify(big));
 d.sql.prepare('INSERT INTO metric_snapshots (id,post_id,observed_at,views,likes,comments,saves,raw) VALUES (?,?,?,?,?,?,?,?)').run('bare@1','bare-old','2026-09-06T12:00:00.000Z',1,null,null,null,JSON.stringify({caption:'x'}));
 await ingest(d.db,{posts:[post('withsource',big),post('nosource',{caption:'Claude coding workflow'}),post('oddraw','not an object')],runs:[]});
 assert.equal(d.sql.prepare(reader).get('withsource').source,d.sql.prepare(reader).get('old').source);
 assert.equal(d.sql.prepare(reader).get('withsource').source,'oneup');
 assert.equal(d.sql.prepare(reader).get('nosource').source,d.sql.prepare(reader).get('bare-old').source);
 assert.equal(d.sql.prepare(reader).get('nosource').source,null);
 assert.equal(d.sql.prepare(reader).get('oddraw').source,null);
 const row=d.sql.prepare('SELECT raw FROM metric_snapshots WHERE post_id=?').get('withsource');
 assert.equal(row.raw,'{"metric_source":"oneup"}','a new row no longer copies the record');
 assert.equal(d.sql.prepare('SELECT raw FROM metric_snapshots WHERE id=?').get('old@1').raw,JSON.stringify(big),'existing rows are left alone');
 assert.deepEqual(JSON.parse(d.sql.prepare('SELECT payload FROM posts WHERE id=?').get('withsource').payload).raw,big,'the post payload still keeps the full latest record');
});
