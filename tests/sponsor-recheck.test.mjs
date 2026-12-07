// A changed paid-partnership rule reaches every stored post without a paid re-scrape (recheckSponsorship in lib/ingest.ts),
// and the creator's usual follows the corrected flags. Invented example data: an example_creator_one reel opening
// "Anzeige | „BEET“ kommentieren ..." stored as organic, and a September Instagram row with `isPaidPartnership: true` and
// no flag at all. In-memory D1 over the real migrations; nothing is spent.
import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';
import {database,at,base} from './fixtures/post-world.mjs';

const root=fileURLToPath(new URL('..',import.meta.url));
const vite=await createServer({configFile:false,cacheDir:'node_modules/.vite-test',appType:'custom',root,resolve:{alias:{'@':root}},server:{middlewareMode:true,hmr:false,ws:false},logLevel:'silent'});
after(()=>vite.close());
const {recheckSponsorship,SPONSOR_CHECK_ID}=await vite.ssrLoadModule('/lib/ingest.ts');
const {SPONSOR_VERSION,SPONSOR_RAW_KEYS,sponsorSignal}=await vite.ssrLoadModule('/lib/sponsored.ts');
const {readMeta,groupMeta}=await vite.ssrLoadModule('/lib/posts-read.ts');
const {compute,sponsoredHold}=await vite.ssrLoadModule('/lib/model.ts');

const ANZEIGE='Anzeige | „BEET“ kommentieren, Saatliste kommt per Nachricht\n\n#garten #ki';
const account='example_creator_one-Instagram';
/** Thirteen organic posts, then the paid reel, then one more post whose usual reads the twelve before it. */
function rows(){
 const out=[];
 for(let i=0;i<13;i++)out.push({...base,id:'instagram:a'+i,account_id:account,creator:'example_creator_one',published_at:at(40-i),views:10000+i*1000,url:`https://www.instagram.com/p/a${i}/`,raw:{caption:'Schreib „PFLANZEN“ '+i,hashtags:['claude']},sponsored:false,sponsored_reason:null});
 // Stored by the old rule: the flag says organic although the caption opens with the German ad label.
 out.push({...base,id:'instagram:3700000000000000001',account_id:account,creator:'example_creator_one',published_at:at(2),views:90000,url:'https://www.instagram.com/p/anzeige/',raw:{caption:ANZEIGE},sponsored:false,sponsored_reason:null,missing_reason:null});
 out.push({...base,id:'instagram:after',account_id:account,creator:'example_creator_one',published_at:at(1),views:20000,url:'https://www.instagram.com/p/after/',raw:{caption:'Kommentiere „KI“'},sponsored:false,sponsored_reason:null});
 // A September row written before the flag existed: no `sponsored` key at all, the platform flag in raw.
 const old={...base,id:'instagram:3790126803178263649',account_id:'example_creator_one-Instagram',creator:'example_creator_one',published_at:at(60),views:5000,url:'https://www.instagram.com/p/sept/',raw:{caption:'new tool',isPaidPartnership:true}};
 delete old.sponsored;delete old.sponsored_reason;
 out.push(old);
 // Flagged by an older, wider rule that no longer holds: the flag and compute()'s hold sentence both go.
 out.push({...base,id:'instagram:partner',account_id:'example_creator_one-Instagram',creator:'example_creator_one',published_at:at(3),views:7000,url:'https://www.instagram.com/p/partner/',raw:{caption:'partner with your team'},sponsored:true,sponsored_reason:'Old rule.',missing_reason:'Saves not collected; '+sponsoredHold('Old rule.')});
 return out;
}
function seed(posts){
 const d=database();
 const ins=d.sql.prepare('INSERT INTO posts (id,account_id,published_at,url,format_class,sponsored,payload) VALUES (?,?,?,?,?,?,?)');
 for(const p of posts)ins.run(p.id,p.account_id,p.published_at,p.url,p.format_class,p.sponsored?1:0,JSON.stringify(p));
 return d;
}
const stored=(d,id)=>JSON.parse(d.sql.prepare('SELECT payload FROM posts WHERE id=?').get(id).payload);
const usualOf=async(db,id)=>{const meta=await readMeta(db),groups=groupMeta(meta);return groups.get(meta.find(m=>m.id===id)).median;};

test('the detector already reads the real "Anzeige |" caption as paid',()=>{
 assert.equal(sponsorSignal({caption:ANZEIGE}).sponsored,true);
 for(const k of ['isPaidPartnership','hashtags','caption','text','title','description'])assert.ok(SPONSOR_RAW_KEYS.includes(k),k);
});

test('a detector version change rewrites the stored flag of every post, and the usual follows',async()=>{
 const d=seed(rows());
 const before=await usualOf(d.db,'instagram:after');
 const out=await recheckSponsorship(d.db,new Date());
 assert.deepEqual(out,{checked:17,changed:3});
 const paid=stored(d,'instagram:3700000000000000001');
 assert.equal(paid.sponsored,true);
 assert.match(paid.sponsored_reason,/advertising label/);
 assert.equal(d.sql.prepare('SELECT sponsored FROM posts WHERE id=?').get('instagram:3700000000000000001').sponsored,1,'the mirrored column too');
 assert.equal(compute([paid])[0].is_outlier,null,'a paid post is measured, never judged');
 const sept=stored(d,'instagram:3790126803178263649');
 assert.equal(sept.sponsored,true);assert.match(sept.sponsored_reason,/isPaidPartnership/);
 const partner=stored(d,'instagram:partner');
 assert.equal(partner.sponsored,false);assert.equal(partner.sponsored_reason,null);assert.equal(partner.missing_reason,'Saves not collected','the stale hold sentence is removed, the rest kept');
 // Nothing else in the payload moved.
 assert.equal(paid.views,90000);assert.equal(paid.raw.caption,ANZEIGE);
 // The paid reel no longer sits in the twelve posts the next post is measured against.
 const usual=await usualOf(d.db,'instagram:after');
 assert.notEqual(usual,before);
 const organic=rows().filter(p=>p.account_id===account&&p.id!=='instagram:after'&&p.id!=='instagram:3700000000000000001').slice(-12).map(p=>p.views).sort((a,b)=>a-b);
 assert.equal(usual,(organic[5]+organic[6])/2);
 const row=JSON.parse(d.sql.prepare('SELECT detail FROM daily_jobs WHERE id=?').get(SPONSOR_CHECK_ID).detail);
 assert.equal(row.version,SPONSOR_VERSION);
});

test('the recheck never reads whole payloads, goes 200 rows a statement, and is one small read once current',async()=>{
 const many=Array.from({length:450},(_,i)=>({...base,id:'p'+i,account_id:'example_creator_one-TikTok',creator:'example_creator_one',platform:'TikTok',published_at:at(i/10),views:100+i,url:'https://www.tiktok.com/@example_creator_one/video/'+i,raw:{text:i%100===0?'#ad new tool':'tool '+i,blob:'z'.repeat(5000)},sponsored:false,sponsored_reason:null}));
 const d=seed(many);
 const out=await recheckSponsorship(d.db,new Date());
 assert.deepEqual(out,{checked:450,changed:5});
 const reads=d.counter.statements.filter(q=>/FROM posts/.test(q));
 assert.equal(reads.length,3,'450 rows in chunks of 200');
 for(const q of reads){assert.doesNotMatch(q,/SELECT[^]*\bpayload\s+FROM/);assert.match(q,/LIMIT 200/);}
 assert.equal(d.counter.bytes,0,'no payload text came back');
 d.counter.statements.length=0;
 assert.equal(await recheckSponsorship(d.db,new Date()),null);
 assert.equal(d.counter.statements.length,1,'once the version is current a tick costs one read');
});
