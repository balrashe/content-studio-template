import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
const root=fileURLToPath(new URL('..',import.meta.url));
const vite=await createServer({configFile:false,cacheDir:'node_modules/.vite-test',appType:'custom',root,resolve:{alias:{'@':root}},server:{middlewareMode: true, hmr: false, ws: false}});
after(()=>vite.close());
const {dailyChartPoints,dailyChartLabel,DailyViewsChart}=await vite.ssrLoadModule('/components/content-workspace/chart.tsx');
const snapshot=(date,value,kind='gain')=>({date,value,kind});
const days=[snapshot('2026-09-09',100),snapshot('2026-09-10',null),snapshot('2026-09-11',0),snapshot('2026-09-12',25)];

test('Daily chart preserves measured zero, missing comparisons and original snapshots',()=>{
 const saved=JSON.stringify(days),points=dailyChartPoints(days,[],'Measured gains');
 assert.deepEqual(points.map(p=>p.value),[100,null,0,25]);
 assert.match(dailyChartLabel(points[1]),/Views unavailable.*Unknown, not zero/);
 assert.match(dailyChartLabel(points[2]),/Sep 11: 0 views gained/);
 assert.equal(JSON.stringify(days),saved);
});
test('Accumulated chart totals only known gains and discloses missing comparisons',()=>{
 const points=dailyChartPoints(days,[],'Accumulated');
 assert.deepEqual(points.map(p=>p.value),[100,null,100,125]);
 assert.match(points[3].detail,/3 measured days.*1 missing comparison day excluded/);
 assert.match(dailyChartLabel(points[3]),/125 measured views gained so far/);
});
test('Fixture reference heights never become measured or accumulated view counts',()=>{
 const input=[snapshot('2026-09-11',63,'reference-height')];
 const measured=dailyChartPoints(input,[],'Measured gains')[0];
 assert.equal(measured.value,63);
 assert.match(dailyChartLabel(measured),/Reference height only/);
 assert.doesNotMatch(dailyChartLabel(measured),/63 views/);
 assert.equal(dailyChartPoints(input,[],'Accumulated')[0].value,null);
});
test('Publish-day totals use studio time days, selected own posts and known lifetime counts',()=>{
 const posts=[{own:true,publishedAt:'2026-09-12T03:30:00Z',views:120},{own:true,publishedAt:'2026-09-11T16:00:00Z',views:0},{own:true,publishedAt:'2026-09-11T18:00:00Z',views:null},{own:false,publishedAt:'2026-09-11T18:00:00Z',views:999},{own:true,publishedAt:'invalid',views:1000}];
 const points=dailyChartPoints(days,posts,'By publish day');
 assert.deepEqual(points.map(p=>p.value),[null,null,120,null]);
 assert.match(dailyChartLabel(points[2]),/120 lifetime views on posts published this day/);
 assert.equal(points[2].detail,'2 of 3 published posts have a view count.');
 assert.match(points[3].detail,/No posts published/);
});
test('Publish-day missing metrics stay unknown while a measured zero stays zero',()=>{
 const input=[snapshot('2026-09-11',500)],post={own:true,publishedAt:'2026-09-11T12:00:00Z',views:null};
 assert.equal(dailyChartPoints(input,[post],'By publish day')[0].value,null);
 assert.equal(dailyChartPoints(input,[{...post,views:0}],'By publish day')[0].value,0);
});
test('Chart ignores unfiltered platform breakdown when displaying selected snapshot value',()=>{
 const point=dailyChartPoints([{...days[0],value:20,platforms:{TikTok:20,Instagram:80}}],[],'Measured gains')[0];
 assert.match(dailyChartLabel(point),/20 views gained/);
 assert.doesNotMatch(dailyChartLabel(point),/80|100|Instagram/);
});
test('Every day including null and zero has an accessible full-column button, with one tab stop',()=>{
 const html=renderToStaticMarkup(React.createElement(DailyViewsChart,{snapshots:days,posts:[],mode:'Measured gains'}));
 assert.equal((html.match(/class="cw-daily-day/g)||[]).length,4);
 assert.equal((html.match(/tabindex="0"/g)||[]).length,1);
 assert.equal((html.match(/tabindex="-1"/g)||[]).length,3);
 assert.match(html,/aria-label="Sep 10: Views unavailable/);
 assert.match(html,/aria-label="Sep 11: 0 views gained/);
 assert.match(html,/cw-daily-zero/);
 assert.match(html,/role="status" aria-live="polite"/);
 assert.match(html,/Tap a day for its views\. Arrow keys move; Escape clears\./);
 assert.doesNotMatch(html,/role="img"|title=/);
});
test('Empty chart reports missing snapshots without creating synthetic day controls',()=>{
 const html=renderToStaticMarkup(React.createElement(DailyViewsChart,{snapshots:[],posts:[],mode:'Measured gains'}));
 assert.match(html,/No daily snapshots in this window/);
 assert.doesNotMatch(html,/<button/);
});
