// Settings & sources moved from the old dashboard into the workspace. These hold its first paint and
// the CSV export, the one place on the page that turns metrics into text a spreadsheet will read.
import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
const root=fileURLToPath(new URL('..',import.meta.url));
const vite=await createServer({configFile:false,cacheDir:'node_modules/.vite-test',appType:'custom',root,resolve:{alias:{'@':root}},server:{middlewareMode: true, hmr: false, ws: false}});
after(()=>vite.close());
const {Sources,csvCell,postsCsv}=await vite.ssrLoadModule('/components/content-workspace/sources.tsx');
const {WorkspaceRoute}=await vite.ssrLoadModule('/components/content-workspace/index.tsx');

test('the page opens in the workspace shell with an explicit loading state and every section',()=>{
 const html=renderToStaticMarkup(React.createElement(WorkspaceRoute,{path:'/sources',fixture:false}));
 assert.match(html,/<h1>Settings &amp; sources<\/h1>/);
 assert.match(html,/<nav aria-label="Settings"[^>]*>.*aria-current="page" href="\/sources"/s);
 assert.match(html,/aria-busy="true"/,'the source list says it is loading rather than showing an empty table');
 for(const title of ['Data sources','Collection model','Wider signal watchlist','Add a competitor','Import verified post data','Download every post as CSV'])assert.match(html,new RegExp(title),title);
 assert.doesNotMatch(html,/aria-label="Time window"/,'settings take no time window');
});

test('the export writes unknown as Missing, never 0, and defuses spreadsheet formulas',()=>{
 assert.equal(csvCell(null),'"Missing"');assert.equal(csvCell(0),'"0"');
 assert.equal(csvCell('=HYPERLINK("x")'),'"\'=HYPERLINK(""x"")"');
 assert.equal(csvCell(['a','b']),'"a | b"');
 const csv=postsCsv([{id:'p1',creator:'c',platform:'TikTok',own:false,publishedAt:'2026-11-01',url:null,views:null,likes:3,comments:null,saves:null,hook:'h',format:'screen',cta:null,themes:[],topic:null,why:null,reviewed:null,baseline:null,multiple:null,sponsored:false,missingReason:'not returned',observedAt:null}]);
 const [head,row]=csv.split('\r\n');
 assert.match(head,/^id,creator,platform,own,publishedAt,url,views,/);
 assert.match(row,/"p1","c","TikTok","false","2026-11-01","Missing","Missing","3"/);
});

test('the page works without data: no posts means the export is disabled, not an empty file',()=>{
 const html=renderToStaticMarkup(React.createElement(Sources,{posts:[],loading:false,onChanged:()=>{}}));
 assert.match(html,/<button class="cw-button" disabled="">Export 0 posts<\/button>/);
});
