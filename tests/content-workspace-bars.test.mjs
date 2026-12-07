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
 const html=renderToStaticMarkup(React.createElement(PostIdentity,{post:{thumbnail:'https://example.com/preview.jpg',hook:'Original hook',platform:'Instagram',format:'Reel',sponsored:false}}));
 assert.match(html,/class="cw-thumbnail"><img src="https:\/\/example.com\/preview.jpg" alt="" loading="lazy"/);assert.match(html,/Original hook/);
});
