/**
 * YOUR ROSTER: the accounts you collect. This is the file to edit (with config/sources.json).
 * Tests use their own copy (tests/fixtures/example), so renaming these never breaks them.
 * `npm run check:roster` says whether this file and config/sources.json agree.
 */
import type {Account,Platform} from './model.ts';
export const account=(creator:string,handle:string,platform:Platform,tier:number,own=false,url:string|null=null,ideaOnly=false):Account=>({id:`${creator}-${platform}`,creator,handle,platform,tier,own,url,ideaOnly});
export const accounts:Account[]=[
 // YOUR accounts. Replace `your_handle` with your real handle and edit the profile URLs. The saved Apify tasks that
 // collect them are named in config/sources.json (task_env), and the two files must list the same accounts.
 account('your_handle','your_handle','Instagram',0,true,'https://www.instagram.com/your_handle/'),account('your_handle','your_handle','TikTok',0,true,'https://www.tiktok.com/@your_handle'),account('your_handle','your_handle','YouTube',0,true,'https://www.youtube.com/@your_handle'),account('your_handle','your_handle','Facebook',0,true,'https://www.facebook.com/your_handle'),
 // COMPETITORS (the watchlist). These three are FAKE examples: delete them and add real creators. Tier 1 is scraped
 // daily, tier 2 only in the weekly pass (config/sources.json maps each account to its saved task).
 // tests/scrape-window.test.mjs keeps this list and config/sources.json in step.
 account('example_creator_one','example_creator_one','Instagram',1,false,'https://www.instagram.com/example_creator_one/'),account('example_creator_one','example_creator_one','TikTok',1),
 account('example_creator_two','example_creator_two','Instagram',1),account('example_creator_two','example_creator_two','TikTok',2),
 account('example_creator_three','example_creator_three','Instagram',2,false,'https://www.instagram.com/example_creator_three/'),
 // An idea-only source: studied for ideas, never remade (ideaOnly = the last argument).
 account('example_creator_four','example_creator_four','Instagram',1,false,null,true),
];
/**
 * Creators you took off the watchlist, by handle (the same as the creator name). Removing their accounts above stops collection, but their
 * stored posts outlive the accounts (nothing is ever deleted), so every list, ranking and recommendation drops them here too. The one entry is a fake example that tests/retired-creators.test.mjs relies on; replace it with your own retired handles.
 * Reads of one named post or account (the drawer, the film list, ingest) still find them.
 */
export const retiredCreators:readonly string[]=['example_retired_creator'];
/** X handles shown on the research-only watchlist. They are never collected. Replace or empty the list. */
export const xWatch=['example_x_account_one','example_x_account_two','example_x_account_three'];
