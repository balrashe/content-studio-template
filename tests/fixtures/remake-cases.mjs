// Posts for the remake characterization test: one competitor world with a breakout in each shape remakeResearch()
// answers differently (keep, twist, pending, sponsored, banned, own, thin history, current Jev label), so the golden
// output in remake-golden.json pins every branch. Regenerate the golden only on purpose, never to make a diff go away.
import {compute} from '../../lib/model.ts';
import {LABEL_VERSION,inputHash} from '../../lib/jev.ts';

const day=86400000;
export const NOW=new Date(Date.UTC(2026,9,27,12));
const at=d=>new Date(NOW.getTime()-d*day).toISOString();
const council=[
 {start:0,end:3,text:"Your door squeaks every morning and you have no idea why. The routine is called"},
 {start:3,end:8,text:"the Candle Rub, and it is completely free. You only need a stub of wax and one minute."},
 {start:8,end:12,text:"Open the door halfway, rub the wax along each hinge pin, then swing it ten times."},
 {start:12,end:22,text:"That is why it never really goes away unless you do something."},
 {start:22,end:27,text:"Wax stays put because it does not drip, and that is the whole reason it lasts."},
 {start:27,end:32,text:"If you want the printable checklist, just comment hinge and I'll send it over."}
];
const most=[{start:0,end:3,text:'Most people hang a picture wrong.'},{start:3,end:8,text:'Every phone already has a level inside it.'},{start:8,end:20,text:'Mark the nail spot first, then check the bubble before you drive anything into the wall.'},{start:20,end:24,text:'Follow for small fixes.'}];
const base={platform:'Instagram',own:false,url:'https://www.instagram.com/p/x/',likes:null,saves:null,hook:null,hook_source:null,transcript:null,transcript_source:null,transcript_segments:[],format_class:'other',cta_type:null,cta_keyword:null,theme:null,theme_tags:[],human_reviewed:false,duration:34,on_screen:null,beats:[],beats_source:null,why:null,sponsored:false,sponsored_reason:null,missing_reason:null,example:false,observed_at:at(0),raw:{caption:'Comment council and I will send the setup #claude'},baseline:null,baseline_n:0,views_vs_floor:null,is_outlier:null};
const said=(segments)=>({transcript:segments.map(s=>s.text).join(' '),transcript_source:'apify-instagram',transcript_segments:segments});
/** A post label exactly as lib/jev.ts writes it, current for this post's text. */
export function jevFor(p,over={}){
 return {v:LABEL_VERSION,hash:inputHash(p),model:'jev-test',theme_id:'agentic-coding',theme_confidence:0.9,visual:'screen',visual_confidence:0.8,structure:'single',structure_confidence:0.8,niche_fit:0.92,creative:'none',creative_confidence:0.5,comment_gate:0.9,input_tokens:400,labeled_at:at(1),...over};
}

export function posts(){
 const prior=(creator,n)=>Array.from({length:n},(_,i)=>({...base,id:creator+'-prior'+i,account_id:creator+'-Instagram',creator,published_at:at(40+i),views:16000+i*100,comments:300+i}));
 const hit=(creator,id,extra)=>({...base,id,account_id:creator+'-Instagram',creator,published_at:at(13),views:2500000,comments:13000,...extra});
 const labelled=hit('lena','labelled',said(council));labelled.jev=jevFor(labelled);
 return compute([
  ...prior('jane',12),...prior('mia',12),...prior('omar',12),...prior('lena',12),...prior('ray',12),...prior('zed',4),
  hit('jane','keep',said(council)),
  hit('mia','twist',{...said(most),raw:{caption:'chatgpt tricks'}}),
  hit('omar','pending',{}),
  hit('ray','paid',{...said(council),sponsored:true,sponsored_reason:'Paid partnership label on the post.'}),
  hit('ray','casino',{...said([{start:0,end:4,text:'This casino tip pays out every time.'}])}),
  labelled,
  hit('zed','thin',said(council)),
  {...base,id:'own',account_id:'your_handle-Instagram',creator:'your_handle',own:true,published_at:at(2),views:9000,comments:40,...said(council)}
 ]);
}
