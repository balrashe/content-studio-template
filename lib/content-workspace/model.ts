export type Platform='Instagram'|'TikTok'|'YouTube'|'Facebook';
export type QueueStatus='Saved'|'Filming'|'Published'|'Removed';
export type Beat={t:string;text:string};
export type ContentPost={
 id:string;creator:string;platform:Platform;own:boolean;publishedAt:string;
 /** The stored account id the baseline groups on, as the server does. Absent on handoff fixtures. */
 accountId?:string;
 hook:string;format:string;
 /** Who set `format`, for the small tag beside it: Jev, the keyword rule, or the owner. Null when there is nothing to tag (a carousel, or no format). Absent on handoff fixtures. */
 formatSource?:'jev'|'rules'|'review'|null;
 views:number|null;likes:number|null;comments:number|null;saves:number|null;
 /** True when `hook` is the caption's first line because no transcript is stored. A caption is not a spoken hook, so rows tag it (ui.tsx Hook). */
 hookIsCaption?:boolean;
 sponsored:boolean;missingReason:string|null;url:string|null;thumbnail:string|null;
 /**
  * The prior median: the median views of this account's 12 prior measured, unpaid posts (lib/metrics.ts), null below 12.
  * For a competitor it equals the server's baseline. For an own post it is your trend; the verdict (is_outlier, the Research
  * tab) is against the platform floor instead, so the two must be labelled apart.
  */
 baseline:number|null;multiple:number|null;ageHours:number;bucket:'below'|'above'|'too-early'|'no-count'|'set-aside'|'no-baseline';
 // Supplied aggregate evidence is permitted only for explicitly labelled handoff fixtures.
 fixtureBaseline?:number;fixtureMultiple?:number;fixtureTranscriptCost?:number;drawerWhy?:string;
 caption:string|null;transcript:Beat[];transcriptSource:'captions'|'paid'|'manual'|'unknown'|null;
 beats:Beat[];why:string|null;themes:string[];cta:string|null;duration:number|null;
 reviewed:string|null;gain:number|null;
 /** The part of `gain` that is an even split across days nobody read this post: an estimate, not a measurement. */
 gainAveraged?:number;dailyGains?:{date:string;value:number|null;averaged?:number}[];queueBlockedReason?:string|null;
 // Curated topic label and Jev's niche probability. Optional so handoff fixtures need not invent them.
 topic?:string|null;nicheFit?:number|null;labelled?:boolean;
 // Jev's creative formula (lib/creative-formats.ts) and comment-gate probability, for the decode page.
 creative?:string|null;creativeConfidence?:number|null;commentGate?:number|null;
 /** When this post's metrics were last read from a source. Optional so handoff fixtures need not invent it. */
 observedAt?:string|null;
 /** When this video was first collected (earliest metric read), for "new since yesterday". */
 firstSeenAt?:string|null;
 /** Set only on a video from outside the watchlist (Hot now YouTube search, TikTok hashtag search); it has no baseline. */
 outside?:{source:'youtube'|'tiktok'|'instagram';foundBy:string}|null;
 /** Jev's deep decode of this video (lib/jev-deep.ts), on the Decode page only. Null or absent: not asked yet. */
 deep?:import('../jev-deep.ts').DeepView|null;
 /** Jev's wide answers about an outside video (lib/jev-wide.ts): its topic and how well its format could be remade for the owner. Null or absent: not asked yet. */
 wide?:import('../jev-wide.ts').WideView|null;
 /** The owner's own word on this video or its creator, when he gave one: it beats Jev's niche answer (lib/niche-feedback.ts). */
 nicheOwner?:import('../niche-feedback.ts').Owner|null;
 /** The stored editorial fields as saved, for the drawer's review form; `version` is what PATCH /api/posts/:id checks. */
 review?:{version:number;hook:string|null;format:string;ctaType:string|null;ctaKeyword:string|null;themeTags:string[];theme:string|null;beats:string[];why:string|null;onScreen:string|null};
};
/** One watched account, from the sources table and the built-in watchlist; what the creator page names and links to. */
export type CreatorAccount={id:string;creator:string;handle:string;platform:Platform;role:'own'|'competitor'|'idea_only';tier:number|null;url:string|null};
export type CreatorSummary={creator:string;own:boolean;platforms:Platform[];median:number|null;measured:number;volume:number;rank:number|null};
export type QueueEntry={id:string;postId:string|null;hook:string;creator:string;lift:number|null;status:QueueStatus};
export type Snapshot={date:string;value:number|null;kind:'gain'|'reference-height';platforms?:Partial<Record<Platform,number>>;averaged?:number;averagedPlatforms?:Partial<Record<Platform,number>>;averagedFrom?:string;averagedThrough?:string};
export type SourceStatus={handle:string;platform:string;role:string;lastRunAt:string|null;status:string|null;error:string|null};
/** From /api/data: live label coverage plus the hourly job's stored record (lib/jev-labels.ts). */
export type JevStatus={configured:boolean;eligible:number;current:number;backlog:number;newestLabelAt:string|null;labelVersion:number;
 lastRunAt:string|null;lastStatus:string|null;lastSuccessAt:string|null;lastError:string|null;lastErrorAt:string|null;model:string|null;
 /** The last run's own counts, so a partial failure is visible next to what did get labelled. */
 labeledLastRun?:number|null;failedLastRun?:number|null;
 /** Posts the labeller gave up on after repeated bad answers (lib/jev.ts failure memory); absent until /api/data sends it. */
 givenUp?:number|null};
export type WorkspaceData={
 mode:'fixture'|'live';now:string;posts:ContentPost[];creators:CreatorSummary[];syncError?:string|null;
 queue:QueueEntry[];snapshots:Snapshot[];channels:{platform:Platform;count:number}[];
 freshness:{lastArrival:string|null;nextCollection:string|null;collecting:number;attention:number;off:number;
  /** Platforms that have sources and none of them enabled, so "no posts" there means switched off, not quiet. */
  offPlatforms?:Platform[];
  /** Each enabled source's last run, so one late account is visible behind a fresh maximum. */
  sources?:SourceStatus[]};
 /** Jev labelling health, kept apart from scrape freshness. Absent in the fixture. */
 jev?:JevStatus|null;
 /** Pasted-link lookups. Kept out of `posts` so they never reach a metric or a baseline. */
 lookups?:ContentPost[];
 /** Every watched account. Absent in the handoff sample, where the creator page falls back to the posts. */
 accounts?:CreatorAccount[];
 /** Creators dropped from the roster (every source disabled); Decode leaves their stored posts out. */
 dropped?:string[];
};
export interface WorkspaceProvider{
 load(signal?:AbortSignal):Promise<WorkspaceData>;
 sync():Promise<void>;
 save(post:ContentPost,status:QueueStatus):Promise<void>;
 /** Look up a pasted Instagram or TikTok video link. Live data only; the fixture provider has none. */
 lookup?(url:string):Promise<LinkLookup>;
}
export type LinkLookup={post:ContentPost|null;source:'library'|'cache'|'bought'|null;reason:string|null};
export type ScreenProps={data:WorkspaceData;posts:ContentPost[];days:number;platform:string;onPlatform:(platform:string)=>void;onOpen:(post:ContentPost)=>void;onSave:(post:ContentPost)=>Promise<void>|void;onQueueStatus:(id:string,status:QueueStatus)=>Promise<void>|void;onSync:()=>void;onScrape?:()=>void;busy:boolean};
