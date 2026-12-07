// The drawer's Edit review tab replaced the old dashboard sheet. These hold the parts that decide what
// is written: the PATCH body carries the version it was opened on, an untouched hook is left out so a
// spoken hook keeps its provenance, a 409 reads as the server's sentence, and the saved answer changes
// only editorial fields on the row, never its baseline or multiple.
import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {readFile} from 'node:fs/promises';
import {createServer} from 'vite';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
const root=fileURLToPath(new URL('..',import.meta.url));
const vite=await createServer({configFile:false,cacheDir:'node_modules/.vite-test',appType:'custom',root,resolve:{alias:{'@':root}},server:{middlewareMode: true, hmr: false, ws: false}});
after(()=>vite.close());
const {ReviewForm,reviewBody,draftOf,saveReview}=await vite.ssrLoadModule('/components/content-workspace/review-form.tsx');
const {adaptPost,withDetail}=await vite.ssrLoadModule('/lib/content-workspace/provider.ts');
const {examples}=await vite.ssrLoadModule('/lib/model.ts');
const stored={...examples()[1],example:false,own:false,review_version:3,hook:'Spoken hook',hook_source:'transcript',format_class:'screen',cta_type:'keyword_comment',cta_keyword:'GUIDE',theme_tags:['security'],theme:'security',beats:['One','Two'],why:null,on_screen:null,human_reviewed:false,raw:{}};

test('the stored review fields and version travel with the workspace post',()=>{
 const p=adaptPost(stored);
 assert.equal(p.review.version,3);assert.equal(p.review.ctaKeyword,'GUIDE');assert.deepEqual(p.review.beats,['One','Two']);
 assert.equal(adaptPost({...stored,review_version:undefined}).review.version,0,'a never-reviewed post is version 0, as the server reads it');
});

test('the PATCH body carries the opened version and leaves an untouched hook out',()=>{
 const r=adaptPost(stored).review,d=draftOf(r);
 const body=reviewBody({...d,why:'  It names the cost first. ',themeTags:'security, tools ,'},r);
 assert.equal(body.expected_version,3);
 assert.ok(!('hook' in body),'an unchanged spoken hook keeps its transcript provenance');
 assert.equal(body.why,'It names the cost first.');assert.deepEqual(body.theme_tags,['security','tools']);
 assert.equal(body.on_screen,null,'an empty field is sent as null, never as an invented value');
 assert.equal(reviewBody({...d,hook:'A new hook'},r).hook,'A new hook');
});

test('a refused save shows the server sentence and a dead network says nothing was saved',async()=>{
 await assert.rejects(saveReview('x',{},async()=>Response.json({error:'A newer review exists. Close and reopen this post before saving.'},{status:409})),/A newer review exists/);
 await assert.rejects(saveReview('x',{},async()=>{throw new Error('offline');}),/Nothing was saved/);
 const saved=await saveReview('x',{},async()=>Response.json({post:{...stored,review_version:4}}));
 assert.equal(saved.review_version,4);
});

test('a saved review updates editorial fields and keeps the computed baseline',()=>{
 const row={...adaptPost(stored),baseline:1200,multiple:4.5,bucket:'above'};
 const next=withDetail(row,{...stored,review_version:4,why:'Clear stakes',human_reviewed:true});
 assert.equal(next.why,'Clear stakes');assert.equal(next.reviewed,'Reviewed');assert.equal(next.review.version,4);
 assert.equal(next.baseline,1200);assert.equal(next.multiple,4.5);assert.equal(next.bucket,'above');
});

test('the form labels every field and starts from what is stored',()=>{
 const html=renderToStaticMarkup(React.createElement(ReviewForm,{post:adaptPost(stored),onSaved:()=>{}}));
 for(const label of ['Hook','Format','Call to action','CTA keyword','Theme tags','Theme','Beats · one per line','Why it may have worked','On-screen elements'])assert.match(html,new RegExp('<label for="review-[a-z]+">'+label+'</label>'),label);
 assert.match(html,/value="GUIDE"/);assert.match(html,/Not reviewed yet/);assert.match(html,/Save review/);
});

test('the drawer enables Edit review only for live rows that carry their stored review',async()=>{
 const source=await readFile(new URL('../components/content-workspace/post-drawer.tsx',import.meta.url),'utf8');
 assert.match(source,/const canReview=mode==='live'&&!!onReviewed&&!!row\.review;/,'the row with its detail read, since a listed row carries no review fields');
 assert.match(source,/disabled=\{t==='Edit review'&&!canReview\}/);
 const index=await readFile(new URL('../components/content-workspace/index.tsx',import.meta.url),'utf8');
 assert.match(index,/onReviewed=\{fixture\?undefined:reviewed\}/,'the handoff preview never gets a save path');
});
