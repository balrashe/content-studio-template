// OneUp sends "No description" where an own YouTube Short has no description; read as a caption it became the opening line
// ("No description", YouTube Shorts, 1,270 views on Underperformers). A placeholder, an empty or a blank caption is no caption:
// the title is read instead, and a hook stored from the placeholder before this rule is shown from the real caption.
import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';
import {base,at} from './fixtures/post-world.mjs';

const root=fileURLToPath(new URL('..',import.meta.url));
const vite=await createServer({configFile:false,cacheDir:'node_modules/.vite-test',appType:'custom',root,resolve:{alias:{'@':root}},server:{middlewareMode:true,hmr:false,ws:false},logLevel:'silent'});
after(()=>vite.close());
const H=await vite.ssrLoadModule('/lib/heuristics.ts');
const J=await vite.ssrLoadModule('/lib/jev.ts');
const {listPost}=await vite.ssrLoadModule('/lib/posts-read.ts');
const {adaptPost}=await vite.ssrLoadModule('/lib/content-workspace/provider.ts');

// The stored shape of youtube:75NNHC9NEas: OneUp's description lands in `text`, the real words are in `title`.
const title='Comment “FIG” and I’ll send the planting guide straight to your inbox!\n\nmost folks will plant it to make a';
const raw={text:'No description',title,oneup:{id:'75NNHC9NEas'}};

test('a placeholder, empty or blank caption is no caption, and the title is read instead',()=>{
 assert.equal(H.captionOf(raw),title);
 for(const v of ['No description','no description.','  ','',' No description '])assert.equal(H.captionOf({text:v,title:'Real title'}),'Real title',JSON.stringify(v));
 assert.equal(H.captionOf({text:'No description'}),null,'nothing real at all is null, never the placeholder');
 assert.equal(H.captionOf({caption:'No description needed: here is the trick'}),'No description needed: here is the trick','a real caption that starts with the words is kept');
 assert.equal(J.captionOf({raw}),title,'Jev is asked about the title, not the placeholder');
 const h=H.heuristics(raw);
 assert.equal(h.hook,'Comment “FIG” and I’ll send the planting guide straight to your inbox!');assert.equal(h.hook_source,'caption');assert.equal(h.cta_keyword,'FIG');
});

test('a hook stored from the placeholder is never shown: the list and the drawer read the real caption',()=>{
 const stored={...base,id:'youtube:75NNHC9NEas',account_id:'your_handle-YouTube',platform:'YouTube',creator:'your_handle',own:true,published_at:at(17),views:1270,url:'https://www.youtube.com/shorts/75NNHC9NEas',hook:'No description',hook_source:'caption',raw};
 const row=listPost(stored);
 assert.equal(row.hook,'Comment “FIG” and I’ll send the planting guide straight to your inbox!');assert.equal(row.hook_is_caption,true);assert.equal(row.caption,title);
 const shown=adaptPost(stored);
 assert.equal(shown.hook,row.hook);assert.doesNotMatch(JSON.stringify(shown),/No description/);
 // A reviewed hook is your words and is left alone.
 assert.equal(listPost({...stored,hook:'My own words',hook_source:'manual'}).hook,'My own words');
});
