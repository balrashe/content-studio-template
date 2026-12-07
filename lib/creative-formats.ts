/**
 * The creative formats the watchlist keeps repeating, named by hand from the top competitor
 * videos . Jev sorts every post into one of these (lib/jev.ts), and the decode page
 * ranks them. This is a different axis from `format_class`: that says how a video is built (list,
 * screen, talking head), this says which recognisable formula it copies.
 *
 * Edit this list when the watchlist starts repeating something new, then bump LABEL_VERSION in
 * lib/jev.ts so every post is asked again. Ids are stored on posts, so never reuse one for a
 * different meaning; retire it instead.
 */
export const CREATIVE_FORMATS=[
 {id:'what_happens_when',label:'"What happens when you ask ChatGPT…"',meaning:'"What happens when you ask ChatGPT/Claude to ___": runs one surprising prompt experiment on camera and reveals the result'},
 {id:'secret_codes',label:'"N secret codes for ChatGPT"',meaning:'"Here are N secret codes / hidden prompts / commands": a list of little-known prompts, codes or settings to copy'},
 {id:'model_showdown',label:'Same build, two models',meaning:'Builds or tests the same thing with two or more AI models or tools and compares them head to head'},
 {id:'let_me_guess',label:'"Let me guess…" persona call-out',meaning:'"Let me guess..." persona call-out: describes the viewer\'s personality or career arc in a relatable, half-joking way'},
 {id:'news_drop',label:'"X just dropped…" news reaction',meaning:'Breaking AI news reaction: "X just launched / dropped / landed / killed ___", explaining a brand new release'},
 {id:'save_these',label:'"Save these N sites / repos"',meaning:'"If you are a CS major / developer, save these N sites, repos or certs": a resource list aimed at one audience'},
 {id:'builder_story',label:'"My app has 16k users…" builder story',meaning:'The creator\'s own build or business story with proof, e.g. "my app has 16,000 users, here is what I learned"'},
 {id:'people_are',label:'"People are now…" trend watch',meaning:'Trend observation about what other people are doing: "job applicants are bypassing ___", "people are now asking ChatGPT ___"'},
 {id:'warning',label:'"Stop using X until…" warning',meaning:'A warning or must-do: "stop using Claude until you install ___", "if you used X in the last 7 days you need to ___"'},
 {id:'how_to',label:'Step-by-step tool demo',meaning:'Step-by-step tutorial or workflow demo showing how to set up or use a tool or automation for a task'},
 {id:'hot_take',label:'Hot take, no demo',meaning:'An opinion, rant or contrarian take about AI, work or careers, with no demo'}
] as const;

export type CreativeFormat=typeof CREATIVE_FORMATS[number]['id']|'none';
export const NO_FORMAT_LABEL='Doesn\'t fit a format';
export const creativeLabel=(id:string|null|undefined)=>CREATIVE_FORMATS.find(f=>f.id===id)?.label??NO_FORMAT_LABEL;
