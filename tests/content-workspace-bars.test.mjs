import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
const root=fileURLToPath(new URL('..',import.meta.url));
const vite=await createServer({configFile:false,cacheDir:'node_modules/.vite-test',appType:'custom',root,resolve:{alias:{'@':root}},server:{middlewareMode: true, hmr: false, ws: false}});
after(()=>vite.close());
const {Bar,PostIdentity}=await vite.ssrLoadModule('/components/content-workspace/ui.tsx');
test('Comparison bars expose metric meaning and retain unknown versus zero',()=>{
 for(const [value,label] of [[null,'Views unavailable'],[0,'0 tracked views'],[12345,'12,345 tracked views']]){
  const html=renderToStaticMarkup(React.createElement(Bar,{value,label}));
  // Not a tab stop by default since W4c: the label is read by screen readers and the number is printed beside the bar,
  // so a table of bars no longer costs a Tab press per bar. A bar that is the only carrier of its number opts in.
  assert.ok(html.includes(`aria-label="${label}"`));assert.doesNotMatch(html,/tabindex/);
  assert.match(renderToStaticMarkup(React.createElement(Bar,{value,label,focusable:true})),/tabindex="0"/);
 }
});
test('A comparison bar inside a pattern button adds no nested button or tab stop',()=>{
 const html=renderToStaticMarkup(React.createElement(Bar,{value:5,label:'Question: 5 collected lines',focusable:false}));
 assert.doesNotMatch(html,/<button|tabindex/);assert.match(html,/Question: 5 collected lines/);
});
test('My content keeps its lazy-loaded thumbnail and post copy',()=>{
 const html=renderToStaticMarkup(React.createElement(PostIdentity,{post:{id:'instagram:3979',thumbnail:'https://example.com/preview.jpg',hook:'Original hook',platform:'Instagram',format:'Reel',sponsored:false}}));
 // The picture is the shared one (thumbnail.tsx): the same-origin route by id, never the stored link, with the title as its alt text.
 assert.match(html,/class="cw-rowthumb cw-ph-\d"><img[^>]* src="\/api\/thumb\?id=instagram%3A3979"/);assert.match(html,/alt="Original hook"/);assert.match(html,/loading="lazy"/);assert.doesNotMatch(html,/example\.com\/preview/);assert.match(html,/Original hook/);
});
test('A post with no stored picture shows the pastel box and no image at all',()=>{
 const html=renderToStaticMarkup(React.createElement(PostIdentity,{post:{id:'instagram:3979',thumbnail:null,hook:'Original hook',platform:'Instagram',format:'Reel',sponsored:false}}));
 assert.match(html,/class="cw-rowthumb cw-ph-\d"><\/span>/);assert.doesNotMatch(html,/<img/);
});
