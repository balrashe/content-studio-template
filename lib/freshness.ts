/**
 * Data freshness: when the data last arrived, whether that is current, what ran, and when the
 * next automatic collection is.
 *
 * This exists because the collection was invisible, not because it was broken. The Apify
 * schedules have fired every day; the dashboard just never said so, so the owner concluded it
 * had stopped and paid for manual re-runs. Everything below is computed from data /api/data
 * already returns. No endpoint, no request, no cost.
 *
 * Two rules govern the wording produced here.
 *
 * Nothing may imply the owner has to start a collection. Scraping is on an Apify schedule and
 * `POST /api/sync` only re-reads a run that already finished, so "sync" is a read and is free.
 *
 * And an empty result is not a failure. A profile that posted nothing, a profile a shared task
 * never reached, and a task that errored are three different facts, and the panel keeps them
 * apart rather than colouring them all red.
 */

import type {Platform, ScrapeRun, Source} from '@/lib/model';
import {STUDIO_TZ} from '@/lib/window';

/** The fixed Apify schedule, studio time wall clock. Every saved task refreshes inside this window. */
export const WINDOW_START = {hour: 8, minute: 20} as const;
export const WINDOW_END = {hour: 8, minute: 34} as const;
/** lib/window.ts's zone; this module keeps its own formatter because it needs minutes and seconds, which window.ts never reads. */
export const ZONE = STUDIO_TZ;

/**
 * Sources that return nothing for a known, recorded reason rather than because collection broke.
 * Keyed by account id. The text is shown verbatim so the owner reads the reason, not a colour.
 */
// None at present: a creator who stopped posting is taken off the watchlist instead (lib/model.ts retiredCreators).
export const KNOWN_EMPTY: Record<string, string> = {};

const pad = (n: number) => String(n).padStart(2, '0');

const partsFmt = new Intl.DateTimeFormat('en-CA', {
 timeZone: ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
 hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});

/** studio time wall-clock fields for an instant. `key` is the calendar day, `YYYY-MM-DD`. */
export function zoneParts(ms: number) {
 const p: Record<string, string> = {};
 for (const part of partsFmt.formatToParts(new Date(ms))) if (part.type !== 'literal') p[part.type] = part.value;
 return {key: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour), minute: Number(p.minute), second: Number(p.second)};
}

/** Milliseconds studio time is ahead of UTC at that instant. Negative all year; -4h or -5h. */
function offsetAt(ms: number): number {
 const t = zoneParts(ms);
 const [y, m, d] = t.key.split('-').map(Number);
 return Date.UTC(y, m - 1, d, t.hour, t.minute, t.second) - Math.floor(ms / 1000) * 1000;
}

/**
 * The instant a studio time wall-clock time occurs. Guessing the offset then re-reading it at the
 * corrected instant is what keeps the answer right across a daylight-saving change, which the
 * 08:20 schedule crosses twice a year.
 */
export function zonedEpoch(dayKey: string, hour: number, minute: number): number {
 const guess = Date.parse(`${dayKey}T${pad(hour)}:${pad(minute)}:00Z`);
 const first = guess - offsetAt(guess);
 const second = guess - offsetAt(first);
 return second;
}

/** studio time days between two instants, counted on the calendar rather than in elapsed hours. */
export function dayGap(fromMs: number, toMs: number): number {
 const a = zonedEpoch(zoneParts(fromMs).key, 12, 0);
 const b = zonedEpoch(zoneParts(toMs).key, 12, 0);
 return Math.round((b - a) / 86400000);
}

/** "just now", "42 minutes ago", "2 hours ago", "3 days ago". Past only. */
export function ago(ms: number, now: number): string {
 const elapsed = Math.max(0, now - ms);
 if (elapsed < 60000) return 'just now';
 const mins = Math.round(elapsed / 60000);
 if (mins < 60) return `${mins} minute${mins === 1 ? '' : 's'} ago`;
 const hours = Math.round(mins / 60);
 if (hours < 24) return `${hours} hour${hours === 1 ? '' : 's'} ago`;
 const days = Math.round(hours / 24);
 return `${days} day${days === 1 ? '' : 's'} ago`;
}

/** "in 9 hours". Future only, and never rounded down to "in 0 hours". */
export function within(ms: number, now: number): string {
 const mins = Math.max(0, Math.round((ms - now) / 60000));
 if (mins < 1) return 'any moment now';
 if (mins < 60) return `in ${mins} minute${mins === 1 ? '' : 's'}`;
 const hours = Math.round(mins / 60);
 if (hours < 24) return `in ${hours} hour${hours === 1 ? '' : 's'}`;
 const days = Math.round(hours / 24);
 return `in ${days} day${days === 1 ? '' : 's'}`;
}

const timeFmt = new Intl.DateTimeFormat('en-CA', {timeZone: ZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23'});
const dateFmt = new Intl.DateTimeFormat('en-CA', {timeZone: ZONE, month: 'short', day: 'numeric'});

/** "today at 08:34", "yesterday at 08:22", "Sep 6 at 09:41". Always studio time. */
export function stamp(ms: number, now: number): string {
 const gap = dayGap(ms, now);
 const clock = timeFmt.format(new Date(ms));
 if (gap === 0) return `today at ${clock}`;
 if (gap === 1) return `yesterday at ${clock}`;
 if (gap === -1) return `tomorrow ${clock}`;
 return `${dateFmt.format(new Date(ms))} at ${clock}`;
}

const dayFmt = new Intl.DateTimeFormat('en-US', {timeZone: ZONE, weekday: 'short', month: 'short', day: 'numeric'});
const clockFmt = new Intl.DateTimeFormat('en-US', {timeZone: ZONE, hour: 'numeric', minute: '2-digit'});

/**
 * "Thu Oct 8, 8:32 AM studio time", or "today, 8:32 AM studio time (Thu Oct 8)" when it is today. The date
 * is always present, so a time alone can never be mistaken for today's collection.
 */
export function arrivedLabel(ms: number, now: number): string {
 const day = dayFmt.formatToParts(new Date(ms)).filter(p => p.type !== 'literal').map(p => p.value);
 const date = `${day[0]} ${day[1]} ${day[2]}`;
 const clock = clockFmt.format(new Date(ms));
 return dayGap(ms, now) === 0 ? `today, ${clock} studio time (${date})` : `${date}, ${clock} studio time`;
}

/** The next time the Apify schedule fires, as an instant plus the words for it. */
export function nextCollection(now: number) {
 const today = zoneParts(now);
 const start = zonedEpoch(today.key, WINDOW_START.hour, WINDOW_START.minute);
 const at = now < start ? start : zonedEpoch(zoneParts(now + 86400000).key, WINDOW_START.hour, WINDOW_START.minute);
 const day = dayGap(now, at) === 0 ? 'today' : 'tomorrow';
 return {at, relative: within(at, now), absolute: `${day} ${timeFmt.format(new Date(at))}`, today: day === 'today'};
}

/** True while today's collection window has not closed yet, so yesterday's data is not late. */
export function beforeTodaysWindow(now: number): boolean {
 return now < zonedEpoch(zoneParts(now).key, WINDOW_END.hour, WINDOW_END.minute);
}

export type Verdict = 'current' | 'waiting' | 'stale' | 'behind' | 'none';

export type SourceOutcome = {
 id: string;
 handle: string;
 platform: Platform;
 /** `ok` collected rows, `empty` collected none, `failed` errored, `off` is switched off. */
 state: 'ok' | 'empty' | 'failed' | 'off' | 'never';
 word: string;
 posts: number | null;
 at: string | null;
 /** When it last ran, in studio time words. Null only when it has never run. */
 atLabel: string | null;
 note: string | null;
 starved: boolean;
};

/**
 * One ceiling warning and every source it covers. Grouped by the warning text because a shared
 * Apify task starves all five of its profiles with the same sentence, and printing that sentence
 * five times would bury the one fact it carries.
 */
export type Starvation = {text: string; sources: {id: string; handle: string; platform: Platform}[]};

export type Freshness = {
 /** Newest `observed_at` across every post, or null when nothing has ever been collected. */
 last: string | null;
 lastAgo: string | null;
 lastStamp: string | null;
 verdict: Verdict;
 word: string;
 line: string;
 next: {at: number; relative: string; absolute: string; today: boolean};
 batch: {at: string | null; ago: string | null; stamp: string | null; ok: number; empty: number; failed: number; off: number; total: number};
 outcomes: SourceOutcome[];
 starved: Starvation[];
 /** How many sources are covered by those warnings, which is not how many warnings there are. */
 starvedCount: number;
};

const STARVED = /^Starved:/;

/** The half of a run reason that is the starvation warning, without the window bookkeeping. */
export function starvationText(reason: string): string {
 return reason.split(';').filter(part => STARVED.test(part.trim()) || /maxItems|never reached|Raise maxItems/.test(part)).join(';').trim() || reason;
}

/**
 * Everything the freshness panel renders, from data already on the page.
 *
 * `posts` supplies the observation time because that is when a row actually landed. Run rows say
 * what the collector did; only a post says data arrived.
 */
export function freshness(input: {
 posts: {observed_at: string}[];
 runs: ScrapeRun[];
 sources: Source[];
 now?: number;
}): Freshness {
 const now = input.now ?? Date.now();
 const observed = input.posts.map(p => Date.parse(p.observed_at)).filter(n => Number.isFinite(n));
 const last = observed.length ? Math.max(...observed) : null;

 // The most recent sweep. Every source is written in one pass, so the newest start groups them.
 const starts = input.runs.map(r => Date.parse(r.started_at)).filter(n => Number.isFinite(n));
 const batchAt = starts.length ? Math.max(...starts) : null;
 const inBatch = new Map<string, ScrapeRun>();
 const newestPer = new Map<string, ScrapeRun>();
 for (const r of input.runs) {
  const t = Date.parse(r.started_at);
  if (batchAt !== null && t === batchAt) inBatch.set(r.account_id, r);
  const seen = newestPer.get(r.account_id);
  if (!seen || Date.parse(seen.started_at) < t) newestPer.set(r.account_id, r);
 }

 const outcomes: SourceOutcome[] = input.sources.map(s => {
  const run = inBatch.get(s.id) ?? newestPer.get(s.id) ?? null;
  const reason = run?.reason ?? null;
  const starved = !!reason && reason.split(';').some(part => STARVED.test(part.trim()));
  const known = KNOWN_EMPTY[s.id] ?? null;
  const at = s.last_run_at ?? run?.started_at ?? null;
  const atMs = at ? Date.parse(at) : NaN;
  const base = {
   id: s.id, handle: s.handle, platform: s.platform,
   posts: run ? run.posts_count : null, at,
   atLabel: Number.isFinite(atMs) ? stamp(atMs, now) : null,
   starved,
  };
  if (!s.enabled) {
   return {...base, state: 'off' as const, word: 'Turned off', note: s.last_error ?? 'Switched off, so nothing is collected for it and nothing is missing.'};
  }
  if (!run) return {...base, state: 'never' as const, word: 'Never run', note: 'No collection has been recorded for this source yet.'};
  if (run.status === 'succeeded' && run.posts_count > 0) {
   return {...base, state: 'ok' as const, word: 'Collected', note: starved ? 'Collected, but the task stopped at its ceiling. See the ceiling warning above.' : null};
  }
  if (run.status === 'succeeded' || run.status === 'missing') {
   // Nothing came back. Whether that is expected is a recorded fact, never a guess from the count.
   const note = known ?? (starved
    ? 'Empty because the shared task hit its ceiling and this profile was never reached, not because the profile posted nothing.'
    : reason ?? 'The task ran and returned no rows for this handle.');
   return {...base, state: 'empty' as const, word: known ? 'Known empty' : 'Nothing returned', note};
  }
  return {...base, state: 'failed' as const, word: 'Failed', note: reason ?? s.last_error ?? 'The run did not succeed and recorded no reason.'};
 });

 const count = (state: SourceOutcome['state']) => outcomes.filter(o => o.state === state).length;
 const off = count('off');
 const batch = {
  at: batchAt === null ? null : new Date(batchAt).toISOString(),
  ago: batchAt === null ? null : ago(batchAt, now),
  stamp: batchAt === null ? null : stamp(batchAt, now),
  ok: count('ok'), empty: count('empty'), failed: count('failed') + count('never'), off,
  total: outcomes.length - off,
 };

 const byWarning = new Map<string, Starvation>();
 for (const o of outcomes) {
  if (!o.starved) continue;
  const run = inBatch.get(o.id) ?? newestPer.get(o.id);
  const text = run?.reason ? starvationText(run.reason) : '';
  if (!text) continue;
  const group = byWarning.get(text) ?? {text, sources: []};
  group.sources.push({id: o.id, handle: o.handle, platform: o.platform});
  byWarning.set(text, group);
 }
 const starved = [...byWarning.values()];
 const starvedCount = starved.reduce((n, g) => n + g.sources.length, 0);

 const next = nextCollection(now);

 // The verdict. A calendar day, not 24 hours: a scrape at 08:20 and a look at 07:00 the next
 // morning are 22.7 hours apart, and calling that stale would be wrong twice over.
 let verdict: Verdict = 'none';
 let word = 'Nothing collected yet';
 let line = 'No post has ever been observed, so there is no freshness to report.';
 if (last !== null) {
  const gap = dayGap(last, now);
  if (gap <= 0) {
   verdict = 'current';
   word = 'Current';
   line = `Today's data is in. The next automatic collection is ${next.relative}; you do not need to do anything.`;
  } else if (gap === 1 && beforeTodaysWindow(now)) {
   verdict = 'waiting';
   word = 'Waiting for today';
   line = `Yesterday's data is the newest, which is correct at this hour. Today's collection runs ${next.relative}, between 08:20 and 08:34 studio time.`;
  } else if (gap === 1) {
   verdict = 'stale';
   word = 'Stale';
   line = 'The newest data is from yesterday and today\'s collection window has closed. Scraping is on a schedule you do not control from here; check the source list below for what came back.';
  } else {
   verdict = 'behind';
   word = 'Out of date';
   line = `The newest data is ${gap} days old. That is longer than one missed run, so a source or a schedule needs looking at.`;
  }
 }

 return {
  last: last === null ? null : new Date(last).toISOString(),
  lastAgo: last === null ? null : ago(last, now),
  lastStamp: last === null ? null : stamp(last, now),
  verdict, word, line, next, batch, outcomes, starved, starvedCount,
 };
}

/**
 * How current each stored metric is, not just the newest one. The newest observation says a scrape
 * landed; it does not say every post was re-read. Competitors are read one day back daily and a
 * week back on Sundays, so most of a 30-day window carries older counts, and that should be visible.
 */
export type ObservedGroup = {total: number; today: number; older: number; unknown: number; oldest: string | null};
export function observationCoverage(posts: {own: boolean; sponsored?: boolean; observedAt?: string | null}[], now: number): {own: ObservedGroup; competitors: ObservedGroup} {
 const group = (list: typeof posts): ObservedGroup => {
  const known = list.map(p => p.observedAt ? Date.parse(p.observedAt) : NaN);
  const valid = known.filter(Number.isFinite);
  const oldest = valid.length ? Math.min(...valid) : null;
  return {
   total: list.length,
   today: valid.filter(ms => dayGap(ms, now) <= 0).length,
   older: valid.filter(ms => dayGap(ms, now) > 0).length,
   unknown: list.length - valid.length,
   oldest: oldest === null ? null : new Date(oldest).toISOString(),
  };
 };
 return {own: group(posts.filter(p => p.own)), competitors: group(posts.filter(p => !p.own && !p.sponsored))};
}

/** "11 of 40 read today, oldest Sep 21" for one group, so a fresh maximum cannot hide old counts. */
export function observedText(g: ObservedGroup, now: number): string {
 if (!g.total) return 'none in this window';
 const oldest = g.oldest && dayGap(Date.parse(g.oldest), now) > 0 ? `, oldest ${dateFmt.format(new Date(g.oldest))}` : '';
 return `${g.today} of ${g.total} read today${oldest}${g.unknown ? `, ${g.unknown} never read` : ''}`;
}
