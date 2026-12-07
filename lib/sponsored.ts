/**
 * Paid-partnership detection.
 *
 * A sponsorship disclosure does not prove that distribution was paid. Keep those records
 * visible with their disclosure, but separate them from organic research recommendations:
 * their commercial context is different and their view count alone cannot explain it.
 *
 * Detection is deliberately conservative: an explicit platform flag, an explicit sponsorship
 * hashtag, or an explicit disclosure phrase. The bare word "partner" is NOT a signal — it
 * matched 38 posts in the current data, almost all of them ordinary speech like "partner with
 * your team". A false positive silently hides a real competitor win, which is worse than
 * letting one ad through.
 */

/** Platform fields that mean "this post is a paid partnership", by actor output shape. */
const PAID_FLAGS = ['isPaidPartnership', 'isPaidContent', 'paidPartnership', 'is_paid_partnership'] as const;
// Keep SPONSOR_RAW_KEYS below in step with every raw key this file reads.

/** A hashtag that is exactly one of these is a disclosure, not a topic. */
const PAID_TAGS = new Set(['ad', 'ads', 'sponsored', 'sponsor', 'sponsorship', 'paidpartnership', 'paidad', 'gifted', 'advertisement']);

/** A hashtag ending in one of these is a brand-partner tag, e.g. "examplebrandpartner". */
const PAID_TAG_SUFFIXES = ['partner', 'partnership', 'sponsored', 'ambassador'];

/** Disclosure phrases that appear in caption or on-screen text. */
const PAID_PHRASES = [/paid\s+partnership/i, /\bsponsored\s+by\b/i, /\bin\s+partnership\s+with\b/i, /\bthanks?\s+to\s+our\s+sponsor/i, /\bbrand\s+partner\b/i];

/**
 * A caption (or title) that opens with an advertising label: "Ad.", "Ad |", "Anzeige |", "Werbung:", "(Ad)", "Sponsored -".
 * The label must be followed by punctuation or a line break, never by more letters or a hyphen, so "Add", "Adobe", "ad-free"
 * and "Ad.com" are not labels. The bare word "Ad" followed by a space ("Ad blockers are...") is not one either.
 * Leading quotes, brackets and emoji are skipped; a "#" is not, so "#ad" is left to the hashtag rule.
 */
const LEADING_LABEL = new RegExp(
 '^[^\\p{L}\\p{N}#]*(?:ad|anzeige|werbung|werbung\\s*/\\s*anzeige|anzeige\\s*/\\s*werbung|advertisement|sponsored|gesponsert|paid\\s+ad|paid\\s+partnership|sponsored\\s+(?:post|content))' +
 '(?:[ \\t]*[.:|!)\\]]+["\'\\u201d\\u2019]*(?:\\s|$)|[ \\t]+[-\\u2013\\u2014][ \\t]|[ \\t]*(?:\\n|$))',
 'iu'
);

/** A hashtag typed into the caption, for actors (Instagram's) that return no hashtags array. */
const CAPTION_TAG = /#([\p{L}\p{N}_]+)/gu;

/**
 * Disclosure tags that are safe to read from caption text. Narrower than PAID_TAGS: "#ads" and "#gifted" are also topic tags
 * ("#ads" on a marketing tip, 2 posts in the current data) and a caption has no list to tell the two apart.
 */
const CAPTION_PAID_TAGS = new Set(['ad', 'sponsored', 'sponsor', 'sponsorship', 'paidpartnership', 'paidad', 'advertisement', 'werbung', 'anzeige']);

/** "#notsponsored", "#unpaid": a negation is not a disclosure. */
const NEGATED_TAG = /^(?:not|non|un|no)_?(?:sponsored|partner|partnership|ad)$/;

export type SponsorSignal = {sponsored: boolean; reason: string | null};

/**
 * Bump on any change to the rules above. The stored `sponsored` flag is written at ingest, so without a bump a new rule
 * reaches only posts collected again; the hourly job (recheckSponsorship in lib/ingest.ts) re-applies the rules to every
 * stored post once per version, for free, from the raw record already stored. 2: the "Anzeige |" opening label.
 */
export const SPONSOR_VERSION = 2;

/** The raw keys the rules read, so a stored-post recheck can read just these instead of whole payloads. */
export const SPONSOR_RAW_KEYS = ['isPaidPartnership', 'isPaidContent', 'paidPartnership', 'is_paid_partnership', 'hashtags', 'tags', 'text', 'caption', 'title', 'description'];

const asRecord = (value: unknown): Record<string, unknown> | null =>
 value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

/** Hashtags come back as plain strings on some actors and as {name} objects on others. */
function hashtagsOf(raw: Record<string, unknown>): string[] {
 const tags = raw.hashtags ?? raw.tags;
 if (!Array.isArray(tags)) return [];
 return tags
  .map(t => (typeof t === 'string' ? t : asRecord(t)?.name ?? asRecord(t)?.hashtagName))
  .filter((t): t is string => typeof t === 'string')
  .map(t => t.replace(/^#/, '').trim().toLowerCase())
  .filter(Boolean);
}

/** The caption-like fields on their own, so an opening label is read at the start of each, not in the middle of the joined text. */
function fieldsOf(raw: Record<string, unknown>): string[] {
 return ['text', 'caption', 'title', 'description'].map(k => (typeof raw[k] === 'string' ? (raw[k] as string) : '')).filter(Boolean);
}

function textOf(raw: Record<string, unknown>): string {
 return ['text', 'caption', 'title', 'description']
  .map(k => (typeof raw[k] === 'string' ? (raw[k] as string) : ''))
  .join(' ');
}

/**
 * Decide whether one raw source record is a paid partnership.
 * Returns the reason so the dashboard can say why a post was set aside instead of hiding it.
 */
export function sponsorSignal(raw: unknown): SponsorSignal {
 const record = asRecord(raw);
 if (!record) return {sponsored: false, reason: null};

 for (const flag of PAID_FLAGS) {
  if (record[flag] === true) return {sponsored: true, reason: `Platform flagged this as a paid partnership (${flag}).`};
 }

 for (const tag of hashtagsOf(record)) {
  if (PAID_TAGS.has(tag)) return {sponsored: true, reason: `Sponsorship disclosure hashtag #${tag}.`};
  // A brand tag like "examplebrandpartner" is a partnership disclosure. Require a brand prefix so a
  // bare "#partner" does not qualify on its own.
  const suffix = NEGATED_TAG.test(tag) ? undefined : PAID_TAG_SUFFIXES.find(s => tag.length > s.length && tag.endsWith(s));
  if (suffix) return {sponsored: true, reason: `Brand partnership hashtag #${tag}.`};
 }

 if (fieldsOf(record).some(f => LEADING_LABEL.test(f))) return {sponsored: true, reason: 'Caption opens with an advertising label (Ad, Anzeige, Werbung or Sponsored).'};

 for (const field of fieldsOf(record)) {
  for (const match of field.matchAll(CAPTION_TAG)) {
   const tag = match[1].toLowerCase();
   if (NEGATED_TAG.test(tag)) continue;
   if (CAPTION_PAID_TAGS.has(tag)) return {sponsored: true, reason: `Sponsorship disclosure hashtag #${tag} in the caption.`};
   if (tag.startsWith('sponsoredby') || tag.startsWith('paidpartnershipwith')) return {sponsored: true, reason: `Sponsorship disclosure hashtag #${tag} in the caption.`};
   const suffix = PAID_TAG_SUFFIXES.find(s => tag.length > s.length && tag.endsWith(s));
   if (suffix) return {sponsored: true, reason: `Brand partnership hashtag #${tag} in the caption.`};
  }
 }

 const text = textOf(record);
 const phrase = PAID_PHRASES.find(p => p.test(text));
 if (phrase) return {sponsored: true, reason: 'Caption discloses a paid partnership.'};

 return {sponsored: false, reason: null};
}

export const isSponsored = (raw: unknown): boolean => sponsorSignal(raw).sponsored;
