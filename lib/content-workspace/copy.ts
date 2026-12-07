/**
 * Environment variable names are for whoever deploys the app, not for the page. Server messages sometimes carry one (a
 * skipped run says "Missing TYPESAFE_API_KEY"); this swaps each for what it is in plain words before it is shown. The names
 * themselves are listed once, behind "Technical details" on Settings & sources.
 */
export const KEY_NAMES:Record<string,string>={TYPESAFE_API_KEY:'the AI labeller key',YOUTUBE_API_KEY:'the YouTube key',APIFY_TOKEN:'the Apify key',ONEUP_API_KEY:'the OneUp key',ANTHROPIC_API_KEY:'the Claude key'};
export const plainKeys=(text:string)=>text.replace(/\b(TYPESAFE_API_KEY|YOUTUBE_API_KEY|APIFY_TOKEN|ONEUP_API_KEY|ANTHROPIC_API_KEY)\b/g,k=>KEY_NAMES[k]);

/**
 * What an empty post list says. A window is the cause only when nothing else narrowed the list: a typed filter or a chosen
 * platform is named first, and a platform whose collection is switched off says so, because a longer window cannot help it.
 */
export function emptyPostsText({platform,filtered,off}:{platform:string;filtered:boolean;off:readonly string[]}):string{
 const chosen=platform!=='All platforms';
 if(filtered)return 'No posts match this filter. Clear it to see every post in this window.';
 if(chosen&&off.includes(platform))return `${platform} is switched off in Settings & sources, so nothing new is collected for it and none of its older posts fall in this window.`;
 if(chosen)return `No ${platform} posts in this window. Try a longer window; missing data is not zero.`;
 return 'No posts in this window. Try a longer window; missing data is not zero.';
}
const TASK_PLATFORM:Record<string,string>={IG:'Instagram',TT:'TikTok',YT:'YouTube',FB:'Facebook'};
/** A shared Apify task in words ("the TikTok competitors weekly task"): its environment variable name is the deployer's, not the page's. */
export function taskLabel(key:string|null|undefined):string{
 const m=/^APIFY_TASK_([A-Z]{2})_([A-Z_]+)$/.exec(key??''),platform=m?TASK_PLATFORM[m[1]]:undefined;
 return m&&platform?`the ${platform} ${m[2].toLowerCase().replace(/_/g,' ')} task`:'a shared task';
}
/** A stored source note with its task id and task variable names put in words: the id means nothing to the owner and leaks a handle to the Apify console. */
export const plainTasks=(text:string)=>text.replace(/\bAPIFY_TASK_[A-Z_]+\b/g,k=>taskLabel(k)).replace(/\btask [A-Za-z0-9]{12,}\b/g,'its Apify task');
