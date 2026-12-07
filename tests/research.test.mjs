import test from 'node:test';
import assert from 'node:assert/strict';
import {researchBrief} from '../lib/research.ts';
import {examples,compute} from '../lib/model.ts';
import {themeFit} from '../lib/theme-fit.ts';
const base=()=>({...examples()[0],example:false,raw:{},hook:'Claude coding security',theme:'Claude coding',theme_tags:[]});
test('research uses actual private references and own measured outcomes, not generated copy',()=>{
 const own=base();const source={...own,id:'source',own:false};
 const brief=researchBrief(source,[own,{...own,id:'low',views:100,views_vs_floor:0.2}],[{id:'ref',title:'Claude coding',content:'A historical script about Claude coding.',origin:'01_CONTENT/Posted/test.md',reference_at:'2026-08-01'},{id:'voice',title:'Voice Bible',content:'Owner voice',origin:'02_VOICE/Voice Bible.md',reference_at:'2026-08-01'}]);
 assert.equal(brief.references[0].id,'ref');assert.equal(brief.voice.length,1);assert.equal(brief.weaker[0].id,'low');assert.equal(brief.generation.enabled,false);
 assert.match(brief.caveat,/not a causal explanation/);
});
test('unrelated posts do not receive fabricated niche fit or references',()=>{
 const p={...base(),theme:null,hook:'Vacation packing essentials',theme_tags:[]};
 assert.equal(themeFit(p).fits,false);assert.equal(researchBrief(p,[],[]).references.length,0);
});
test('disclosed competitor sponsorship is not an organic outlier',()=>{
 const p={...base(),own:false,id:'sponsored',views:999999,raw:{isPaidPartnership:true}};
 assert.equal(compute([p])[0].is_outlier,null);
 assert.equal(researchBrief(p,[],[]).sponsorship.sponsored,true);
});
