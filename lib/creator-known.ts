/**
 * Whether `/competitors/<name>` names a creator this app watches, answered on the server so an unknown name is a real
 * HTTP 404. The page used to answer 200 for any name and draw its not-found screen in the browser once the data had
 * loaded, so a dead link looked alive to anything that only reads the status.
 *
 * The same names the browser accepts (lib/content-workspace/creator.ts findCreator, without case): the reviewed roster,
 * stored accounts, the sources table and the dashboard's registry. Your own accounts are not competitors.
 */
import {accounts,isRetired} from './model';

const PLATFORM_SUFFIX=/-(Instagram|TikTok|YouTube|Facebook)$/;
/** Pure: is `name` one of these creators, without case. */
export function isWatchedCreator(name:string,creators:Iterable<string>):boolean{
 const want=name.trim().toLowerCase();if(!want)return false;
 for(const c of creators)if(c.toLowerCase()===want)return true;
 return false;
}
export const rosterCreators=():string[]=>[...new Set(accounts.filter(a=>!a.own).map(a=>a.creator))];
/**
 * true: watched. false: every list was read and none has the name. null: it could not be decided (no database binding,
 * or no list could be read), and then the page renders and the browser decides as before, because a 404 for a creator
 * who exists is worse than a 200 for one who does not.
 */
export async function creatorIsKnown(db:D1Database|undefined|null,name:string):Promise<boolean|null>{
 // Taken off the watchlist: their stored sources rows linger, but the page is a 404 like any creator nobody watches.
 if(isRetired(name.trim()))return false;
 if(isWatchedCreator(name,rosterCreators()))return true;
 if(!db)return null;
 const reads=await Promise.all([
  db.prepare('SELECT DISTINCT creator name FROM accounts WHERE own=0').all<{name:string}>().then(r=>r.results.map(x=>x.name),()=>null),
  // A source row has no creator column: its id is `<creator>-<Platform>`, the rule lib/content-workspace/provider.ts reads it by.
  db.prepare("SELECT id name FROM sources WHERE source_role<>'own'").all<{name:string}>().then(r=>r.results.map(x=>x.name.replace(PLATFORM_SUFFIX,'')),()=>null),
  db.prepare('SELECT DISTINCT creator name FROM competitors').all<{name:string}>().then(r=>r.results.map(x=>x.name),()=>null)
 ]);
 if(reads.some(list=>list&&isWatchedCreator(name,list)))return true;
 // The registry table is optional (an older database lacks it); the other two must both have been read to say "nobody".
 return reads[0]&&reads[1]?false:null;
}
