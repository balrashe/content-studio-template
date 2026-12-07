// A shared posts fixture for the narrow-read tests: an in-memory D1 over the real migrations, and a table shaped like the
// real one (competitor history with ties, paid posts flagged in `raw`, unmeasured posts, outliers with transcripts, own posts
// with OneUp retention stats, example rows, a non-object `raw`) with several KB of `raw` no view reads.
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync} from 'node:fs';

export const DAY=86400000;
export const now=new Date(Date.UTC(2026,10,7,16));
export const at=d=>new Date(now.getTime()-d*DAY).toISOString();

/** In-memory D1 over the real migrations. `bytes` counts payload text that came back, the thing that costs the Worker. */
export function database(){
 const sql=new DatabaseSync(':memory:');
 for(const name of readdirSync(new URL('../../drizzle/',import.meta.url)).filter(x=>x.endsWith('.sql')).sort())sql.exec(readFileSync(new URL('../../drizzle/'+name,import.meta.url),'utf8'));
 const counter={bytes:0,statements:[]};
 const statement=(query,values)=>({
  async all(){counter.statements.push(query);const results=sql.prepare(query).all(...values);for(const r of results)if(typeof r.payload==='string')counter.bytes+=r.payload.length;return {results};},
  async first(){counter.statements.push(query);const r=sql.prepare(query).get(...values)??null;if(r&&typeof r.payload==='string')counter.bytes+=r.payload.length;return r;},
  async run(){counter.statements.push(query);const r=sql.prepare(query).run(...values);return {meta:{changes:Number(r.changes)}};}
 });
 const db={prepare(query){return {bind(...values){return statement(query,values);},...statement(query,[])};},async batch(statements){return Promise.all(statements.map(s=>s.all()));}};
 return {db,sql,counter};
}

let seed=7;
const rand=()=>{seed=(seed*1664525+1013904223)%4294967296;return seed/4294967296;};
export const script='Your door squeaks every morning and you have no idea why. The routine is called the Candle Rub and it is completely free. Rub wax along each hinge pin and swing the door ten times. Comment hinge and I will send the checklist.';
export const cues=script.split('. ').map((t,i)=>({start:i*5,end:i*5+5,text:t.endsWith('.')?t:t+'.'}));
export const base={platform:'Instagram',own:false,url:null,views:null,likes:null,comments:null,saves:null,hook:null,hook_source:null,transcript:null,transcript_source:null,transcript_segments:[],format_class:'other',cta_type:null,cta_keyword:null,theme:null,theme_tags:[],human_reviewed:false,duration:30,on_screen:null,beats:[],beats_source:null,why:null,sponsored:false,sponsored_reason:null,missing_reason:null,example:false,baseline:null,baseline_n:0,views_vs_floor:null,is_outlier:null,observed_at:at(0)};
const junk=n=>({blob:'z'.repeat(n),nested:Array.from({length:20},(_,i)=>({i,t:'q'.repeat(50)})),videoUrl:'https://cdn.example/v.mp4',latestComments:Array.from({length:10},(_,i)=>({text:'comment '+i,ownerUsername:'u'+i}))});

/** Every shape of `raw` a list reader branches on: thumbnails in four places, paid flags, hashtags as strings and objects. */
function rawFor(i,caption){
 const r={...junk(2500)};
 if(i%4===0)r.caption=caption;else if(i%4===1)r.text=caption;else if(i%4===2){r.description=caption;r.title=7;}else{r.caption='';r.title=caption;}
 if(i%5===0)r.thumbnailUrl='https://img.example/'+i+'.jpg';else if(i%5===1)r.video={cover:'https://img.example/c'+i+'.jpg',playAddr:'https://cdn.example/'+i,bitrateInfo:[{a:1}]};
 else if(i%5===2)r.videoMeta={coverUrl:'https://img.example/m'+i+'.jpg',height:1920};else if(i%5===3)r.image={url:i%2?'http://insecure.example/x.jpg':'https://img.example/i'+i+'.jpg'};
 if(i%6===0)r.hashtags=['ai','claude',i%12===0?'ad':'tools'];else if(i%6===1)r.hashtags=[{name:'vibecoding',id:'1'},{name:i%7?'cursor':'examplebrandpartner',id:'2'}];else if(i%6===2)r.tags=['security'];
 if(i%23===0)r.isPaidPartnership=true;if(i%29===0)r.paidPartnership=false;if(i%31===0)r.is_paid_partnership='yes';
 return r;
}

export function world(){
 const out=[];
 const platforms=['Instagram','TikTok'];
 for(let c=0;c<8;c++){
  const platform=platforms[c%2],account_id='creator'+c+'-'+platform;
  for(let i=0;i<70;i++){
   const hit=i%17===3,age=(i%35)*5+(i<35?1:0)+c%3,raw=rawFor(i+c,'caption about claude agents '+account_id+i+(i%19===4?' paid partnership with acme':''));
   out.push({...base,id:account_id+'-p'+i,account_id,platform,creator:'creator'+c,published_at:at(age),observed_at:at(Math.max(0,age-(i%9===0?1:3))),views:i%11===5?null:Math.round((hit?9:1)*(8000+rand()*4000)),
    comments:i%13===2?null:100+Math.round(rand()*50),sponsored:i%13===7,sponsored_reason:i%13===7?'Paid partnership':null,url:i%29===0?null:platform==='Instagram'?`https://www.instagram.com/p/${account_id}${i}/`:`https://www.tiktok.com/@creator${c}/video/${c}00${i}`,
    transcript:hit?script:null,transcript_source:hit?'apify-instagram':null,transcript_segments:hit?cues:[],theme:i%3?'Claude workflows':null,theme_tags:i%2?['claude']:[],raw});
  }
 }
 // Heavy-tailed creators posting often, so many posts sit near the 3x line and recent posts crowd the hot window.
 for(let c=9;c<13;c++)for(let i=0;i<60+c*3;i++){
  const account_id='creator'+c+'-TikTok';
  out.push({...base,id:account_id+'-p'+i,account_id,platform:'TikTok',creator:'creator'+c,published_at:at(i*(1+c%3)*0.4+0.05),observed_at:at(Math.max(0,i*(1+c%3)*0.4-0.5)),views:Math.round(2000*Math.exp(rand()*3)),comments:50,
   url:`https://www.tiktok.com/@creator${c}/video/${c}99${i}`,transcript:script,transcript_source:'apify-tiktok',transcript_segments:cues,raw:rawFor(i,'heavy '+i)});
 }
 // An idea-only source (example_creator_four in lib/model.ts) with outliers, which the remake run lists as skips.
 for(let i=0;i<30;i++)out.push({...base,id:'idea'+i,account_id:'example_creator_four-Instagram',creator:'example_creator_four',published_at:at(i*2+0.5),views:i%10===1?60000:5000+i,comments:20,url:`https://www.instagram.com/p/idea${i}/`,transcript:script,transcript_segments:cues,raw:rawFor(i,'idea '+i)});
 for(let i=0;i<60;i++){
  const platform=platforms[i%2],account_id='your_handle-'+platform;
  const oneup=platform==='TikTok'?{stats:{video_duration:0.5,average_time_watched:0.2,retention_1s:80-i%7,retention_2s:70,retention_3s:60,full_video_watched_rate:20+i%5,average_percentage_watched:40,shares:i%6?i:undefined}}:{stats:{reels_skip_rate:30+i%9,ig_reels_avg_watch_time:'7.5s'}};
  out.push({...base,id:'own'+i,account_id,platform,creator:'your_handle',own:true,published_at:at(i*2+0.3),views:i%9===4?null:Math.round(300+rand()*60000),likes:20,comments:3,saves:i%3?null:5,
   url:platform==='Instagram'?`https://www.instagram.com/p/own${i}/`:`https://www.tiktok.com/@your_handle/video/77${i}`,format_class:i%4?'talking head':'list',cta_type:i%5?'none':'keyword_comment',duration:20+i%40,
   transcript:i%2?script:null,transcript_segments:i%2?cues:[],theme:'Claude workflows',theme_tags:['claude'],hook:'own hook '+i,raw:{...rawFor(i,'own caption about claude '+i),oneup:i%4===3?undefined:oneup}});
 }
 // Example rows, which every view must ignore, and odd `raw` shapes a list reader must survive unchanged.
 out.push({...base,id:'example-1',account_id:'example-creator-Instagram',creator:'Example creator',example:true,published_at:at(1),views:5000,baseline:5000,baseline_n:12,raw:{example:true}});
 out.push({...base,id:'example-own',account_id:'your_handle-Instagram',own:true,creator:'your_handle',example:true,published_at:at(2),views:4800,raw:{example:true}});
 out.push({...base,id:'odd-string-raw',account_id:'creator0-Instagram',creator:'creator0',published_at:at(0.5),views:90000,url:'https://www.instagram.com/p/oddstring/',raw:'not an object'});
 out.push({...base,id:'odd-array-raw',account_id:'creator0-Instagram',creator:'creator0',published_at:at(0.7),views:12000,url:'https://www.instagram.com/p/oddarray/',raw:[{caption:'in an array'}]});
 const noRaw={...base,id:'odd-no-raw',account_id:'creator1-TikTok',creator:'creator1',platform:'TikTok',published_at:at(0.6),views:40000,url:'https://www.tiktok.com/@creator1/video/1999'};
 out.push(noRaw);
 return out;
}

/** Same rows in the same order as the old path read them (payload, table order), with the mirrored columns ingest writes. */
export function seedDb(posts){
 const d=database();
 const ins=d.sql.prepare('INSERT INTO posts (id,account_id,published_at,url,format_class,sponsored,payload) VALUES (?,?,?,?,?,?,?)');
 for(const p of posts)ins.run(p.id,p.account_id,p.published_at,p.url??'',p.format_class,p.sponsored?1:0,JSON.stringify(p));
 return d;
}
