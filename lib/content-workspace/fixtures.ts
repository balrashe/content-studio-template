import type {ContentPost,CreatorSummary,Platform,WorkspaceData} from './model';
const now='2026-09-11T16:00:00Z';
const ownBaselines:Record<Platform,number>={Instagram:4860,TikTok:5400,YouTube:3100,Facebook:1200};
const make=(id:string,hook:string,platform:Platform,date:string,views:number|null,extra:Partial<ContentPost>={}):ContentPost=>({id,hook,platform,publishedAt:date.includes('T')?date:`2026-${date}T12:00:00Z`,views,creator:'your_handle',own:true,format:'Talking head',likes:null,comments:null,saves:null,sponsored:false,missingReason:views===null?'No count returned by source':null,url:null,thumbnail:null,baseline:null,multiple:null,ageHours:0,bucket:'no-baseline',fixtureBaseline:ownBaselines[platform],caption:null,transcript:[],transcriptSource:null,beats:[],why:null,themes:[],cta:null,duration:null,reviewed:null,gain:null,...extra});
const posts:ContentPost[]=[
 make('own-api','Example hook own api','YouTube','2026-09-10T18:00:00Z',1120),
 make('own-audit','Example hook own audit','TikTok','09-08',21400,{format:'Screen record',gain:9120}),
 make('own-prompt','Example hook own prompt','Instagram','09-07',6210),
 make('own-sponsored','Example hook own sponsored','Instagram','09-06',3900,{format:'Review',sponsored:true}),
 make('own-setting','Example hook own setting','Instagram','09-05',14870,{format:'Screen record',gain:4300}),
 make('own-supabase','Example hook own supabase','TikTok','09-03',2140,{format:'Screen record'}),
 make('own-patch','Example hook own patch','Facebook','09-02',null),
 make('own-flags','Example hook own flags','TikTok','08-31',5020),
 make('own-posting','Example hook own posting','Instagram','08-29',1980),
 make('own-reaction','Example hook own reaction','TikTok','08-27',2610,{format:'Reaction'}),
 make('own-model','Example hook own model','YouTube','08-24',1710),
 make('own-firewall','Example hook own firewall','Instagram','08-22',3020,{format:'Screen record'}),
 make('own-code','Example hook own code','Facebook','08-19',840),
 make('own-terms',"Example hook own terms",'TikTok','2026-09-10T09:00:00Z',2870),
 make('own-exposed','Example hook own exposed','Instagram','2026-09-10T00:00:00Z',3410),
 make('own-leak','Example hook own leak','Facebook','08-26',null,{missingReason:'Scrape did not run'}),
 // The watchlist mock predates its seven-day window. Move that scenario forward four days,
 // preserving the spacing between posts and using these same identities on every screen.
 make('ex2-agencies','Example hook ex2 agencies','TikTok','09-07',217843,{creator:'example_creator_two',own:false,fixtureBaseline:13870,comments:1204,likes:18930,duration:48,reviewed:'Sep 5',transcriptSource:'captions',cta:'Comment “agency” · keyword',themes:['AI agencies','Claude'],
 beats:[{t:'0:00',text:'Gap claim, names Claude and agencies in the first 3 seconds'},{t:'0:06',text:'One concrete example: a task that used to bill 4 hours'},{t:'0:31',text:'Turns it on the viewer: “so what do you sell now”'},{t:'0:44',text:'Keyword CTA'}],
 transcript:[{t:'0:00',text:'Example hook ex2 agencies'}],
 why:'The hook pairs a named actor with an audience that feels threatened. Comments are mostly agency owners arguing, which kept the post circulating. In your voice this is a security angle: what agencies ship when they move this fast.'}),
 make('ex2-edit','Example hook ex2 edit','TikTok','09-06',178402,{creator:'example_creator_two',own:false,fixtureBaseline:13870}),
 make('dana-tools','Example hook dana tools','Instagram','09-07',76844,{creator:'example_creator_two',own:false,fixtureBaseline:11820,format:'Screen record',comments:388,likes:5102,saves:2940,duration:36,reviewed:'Sep 5',caption:'built this in 20 min. link in bio for the template. stop paying $49/mo for this',
 beats:[{t:'0:00',text:'Instruction hook, names a price'},{t:'0:04',text:'Builds the tool live, sped up, no talking'},{t:'0:29',text:'Shows the bill it replaces'}],why:'The save rate is high because the post is a recipe. Your angle: what the 20-minute version leaves exposed, with the same screen-record format.'}),
 make('ex1-automation','Example hook ex1 automation','YouTube','09-08',26187,{creator:'example_creator_one',own:false,fixtureBaseline:5030,comments:141,duration:52,reviewed:'Sep 6',beats:[{t:'0:00',text:'Survivor framing: everything else got cut'},{t:'0:09',text:'Shows the automation running'},{t:'0:40',text:'Explains the one reason it survived'}],why:'Contrarian to the usual “10 automations” list. Comments ask for the setup, not the reasoning. Your version could be the one security check you still run by hand.'}),
 make('ex3-prompts','Example hook ex3 prompts','TikTok','09-07',21433,{creator:'example_creator_three',own:false,fixtureBaseline:4110,comments:96,duration:41,reviewed:'Sep 6',beats:[{t:'0:00',text:'Enumerated promise, all numbers'},{t:'0:05',text:'Reads the three prompts on screen'},{t:'0:33',text:'CTA: comment “prompts” for the doc'}],why:"Keyword CTA drove comments. Weakest evidence of the four: a single post, and the creator's median is small. Treat as a format to borrow, not a topic."}),
];
const creators:CreatorSummary[]=[
 {creator:'example_creator_two',median:13870,measured:38,volume:41,platforms:['TikTok','Instagram'],own:false,rank:1},
 {creator:'example_creator_two',median:11820,measured:22,volume:24,platforms:['Instagram'],own:false,rank:2},
 {creator:'example_creator_one',median:5030,measured:17,volume:19,platforms:['YouTube','TikTok'],own:false,rank:3},
 {creator:'your_handle',median:4860,measured:128,volume:128,platforms:['Instagram','TikTok','YouTube','Facebook'],own:true,rank:4},
 {creator:'example_creator_three',median:4110,measured:29,volume:33,platforms:['TikTok'],own:false,rank:5},
 {creator:'example_creator_five',median:2940,measured:12,volume:12,platforms:['Instagram','TikTok'],own:false,rank:6},
 {creator:'example_creator_six',median:1760,measured:9,volume:11,platforms:['YouTube'],own:false,rank:7},
 {creator:'example_creator_seven',median:null,measured:3,volume:3,platforms:['TikTok'],own:false,rank:null},
 {creator:'example_creator_eight',median:null,measured:0,volume:4,platforms:['Instagram'],own:false,rank:null},
];
for(const p of posts){if(p.id==='dana-tools')p.fixtureTranscriptCost=0.04;if(p.id==='ex2-agencies')p.drawerWhy='The hook pairs a named actor with an audience that feels threatened. Comments are mostly agency owners arguing, which kept the post circulating for four days. Observation from the review, not a proven cause.';}
export const handoffData:WorkspaceData={mode:'fixture',now,posts,creators,queue:[
 {id:'queue-1',postId:'own-audit',hook:'Example hook own audit',creator:'example_creator_two',lift:9.1,status:'Published'},
 {id:'queue-2',postId:'own-setting',hook:'Example hook own setting',creator:'example_creator_two',lift:5.8,status:'Published'},
 {id:'queue-3',postId:null,hook:"Example hook queue 3",creator:'example_creator_two',lift:15.7,status:'Filming'},
 {id:'queue-4',postId:null,hook:'Example hook queue 4',creator:'example_creator_two',lift:6.5,status:'Saved'},
 {id:'queue-5',postId:null,hook:"Example hook queue 5",creator:'example_creator_five',lift:3.3,status:'Saved'},
 {id:'queue-6',postId:null,hook:'Example hook queue 6',creator:'example_creator_six',lift:2.4,status:'Removed'},
],snapshots:[32,41,28,55,47,38,61,44,null,52,70,100,58,63].map((value,i)=>({date:new Date(Date.UTC(2026,7,29+i)).toISOString().slice(0,10),value,kind:'reference-height'})),channels:[{platform:'Instagram',count:128},{platform:'TikTok',count:69},{platform:'YouTube',count:42},{platform:'Facebook',count:29}],freshness:{lastArrival:'2026-09-11T10:12:00Z',nextCollection:'2026-09-12T10:00:00Z',collecting:16,attention:1,off:2}};
