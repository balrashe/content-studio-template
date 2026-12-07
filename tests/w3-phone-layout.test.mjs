// Phone layout, wave 3: Hot now pages its story list, an Ideas "other outlier" row keeps its creator, date and multiple,
// and a Competitors sub-row no longer cuts its opening line. CSS-first, so these pin the rules; the lead checks them in a browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');

test('Hot now shows 24 stories and a "Show more", not every story at once',()=>{
 const hot=read('components/content-workspace/hot.tsx');
 assert.match(hot,/export const STORY_PAGE=24;/);
 assert.match(hot,/const storyPage=usePaged\(visible,STORY_PAGE,windowKey\+'\|'\+sourceName\+'\|'\+showAll\)/,'a new window, source or fit cut starts again at the top');
 assert.match(hot,/\{storyPage\.shown\.map\(x=><HotItemCard key=\{x\.id\} item=\{x\}\/>\)\}<\/section>\s*\{storyPage\.more\}/);
 assert.doesNotMatch(hot,/\{visible\.map\(x=><HotItemCard/,'the whole list is never rendered at once');
});

test('Ideas on a phone: an other-outlier row keeps the verdict, creator, date and multiple',()=>{
 const css=read('components/content-workspace/remake.css');
 const phone=css.slice(css.lastIndexOf('@media(max-width:700px)'));
 assert.match(phone,/\.rm-other>span\{display:block/,'the row-wide "hide every span" rule no longer applies to this row');
 assert.match(phone,/\.rm-other>span:not\(\.rm-verdict\)\{grid-column:1\/-1\}/,'creator and date, then the multiple, each on its own full-width line');
 assert.match(phone,/\.rm-other>\.rm-verdict\{display:inline-block/);
 // The rule it overrides is still there for the other rows, and comes earlier in the file.
 assert.ok(css.indexOf('.rm-line>span{display:none}')>0&&css.indexOf('.rm-line>span{display:none}')<css.lastIndexOf('@media(max-width:700px)'));
 assert.match(phone,/\.cp-table-title \.cw-segments\{max-width:100%;overflow-x:auto\}/,'the film-list stage bar scrolls inside itself');
 // The row still carries those fields in its markup.
 const ideas=read('components/content-workspace/ideas.tsx');
 assert.match(ideas,/className="rm-line rm-other"[\s\S]{0,700}<CreatorLink creator=\{c\.row\.creator\}[\s\S]{0,200}dateLabel\(c\.row\.publishedAt\)[\s\S]{0,200}multiple\(c\.row\.multiple\)\} their usual/);
});

test('Competitors on a narrow screen: a sub-row wraps its opening line instead of cutting it to a character',()=>{
 const css=read('components/content-workspace/tables.css');
 assert.match(css,/@media\(max-width:1240px\)\{\.cw-nested-post>\.cw-ellipsis\{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3;white-space:normal;overflow:hidden/);
 assert.match(read('components/content-workspace/tables.tsx'),/<span className="cw-ellipsis">Also from \{p\.creator\} · \{extra\.platform\} · <Hook post=\{extra\}\/><\/span>/);
});
