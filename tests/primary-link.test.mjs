// The not-found page's "Back to Overview" is a link styled as a primary button. `.cw-workspace a{color:inherit}` is more
// specific than `.cw-primary{color:white}`, so the label inherited the dark text colour and vanished on the dark fill.
import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
const root=fileURLToPath(new URL('..',import.meta.url));
const vite=await createServer({configFile:false,cacheDir:'node_modules/.vite-test',appType:'custom',root,resolve:{alias:{'@':root}},server:{middlewareMode: true, hmr: false, ws: false}});
after(()=>vite.close());

test('a link styled as a primary button keeps its white label: the not-found page button was black on black',async()=>{
 const css=await readFile(new URL('../app/paper-theme.css',import.meta.url),'utf8');
 assert.match(css,/\.cw-workspace a\{color:inherit/,'the rule that used to win');
 assert.match(css,/\.cw-workspace a\.cw-primary,\.cw-workspace a\.cw-primary:hover\{color:white\}/,'a more specific rule restores the label colour');
 const {NotFound}=await vite.ssrLoadModule('/components/content-workspace/index.tsx');
 assert.match(renderToStaticMarkup(React.createElement(NotFound,{path:'/content',fixture:false})),/<a class="cw-button cw-primary" href="\/">Back to Overview<\/a>/);
});
