/**
 * Curated topic taxonomy.
 *
 * `posts.theme` has never been filled, so the theme radar and the head-to-head screen both
 * render empty. The cheap fix is to promote a post's first hashtag, and the live data shows
 * exactly why that is worthless: the most common tags are "ai" (307 posts), "claude" (226) and
 * "viral" (30). Those are the niche and a reach tag, not topics. A radar of "ai" against "viral"
 * tells the owner nothing, and head-to-head would pair owner against competitor on #ai by
 * coincidence rather than by subject.
 *
 * So the themes below are a short fixed list built around one default editorial lane
 * (AI tools, vibe coding and security). Edit the list to fit your own. Every post is scored against every
 * theme and keeps the best-scoring one. A post that matches nothing keeps `theme = null` and
 * carries a reason: an invented label is worse than an admitted gap.
 *
 * Order in `taxonomy` is the tie-break order, so the more specific themes come first.
 *
 * This module deliberately imports nothing. It is pure text classification, and keeping it free
 * of the data model means the taxonomy can be exercised directly by the tests.
 */

export type ThemeId =
 | 'security'
 | 'agentic-coding'
 | 'ai-agents'
 | 'ai-tools'
 | 'dev-tooling'
 | 'ai-business'
 | 'learning-ai';

export type ThemeDef = {
 id: ThemeId;
 /** What the dashboard renders. `posts.theme` stores this, not the id, so grouping reads well. */
 label: string;
 /** Hashtags that declare this theme. Matched exactly, lowercased, without the leading '#'. */
 tags: readonly string[];
 /**
  * Phrases matched inside caption and transcript text. Each is anchored on a word boundary and
  * matched as a prefix, so "encrypt" also covers "encrypted". No term may be a prefix of another
  * in the same list, or one word would score twice.
  */
 keywords: readonly string[];
};

export const taxonomy: readonly ThemeDef[] = [
 {
  id: 'security',
  label: 'Security',
  tags: ['cybersecurity', 'cybersec', 'cyberattack', 'infosec', 'appsec', 'opsec', 'hacking', 'ethicalhacking', 'hacked', 'hacker', 'hackers', 'privacy', 'privacypolicy', 'dataprivacy', 'datasecurity', 'databreach', 'onlinesafety', 'scam', 'scams', 'phishing', 'malware', 'ransomware', 'spyware', 'vpn', 'passwordsecurity', 'promptinjection', 'apikeys', 'apikey', 'socialengineering', 'identitytheft', 'encryption'],
  keywords: ['cyber', 'infosec', 'prompt injection', 'data breach', 'phishing', 'malware', 'ransomware', 'spyware', 'vulnerab', 'zero-day', 'zero day', 'credential', 'api key', 'two-factor', 'password manager', 'encrypt', 'exfiltrat', 'social engineering', 'identity theft', 'scam', 'sandbox escape', 'jailbreak', 'malicious']
 },
 {
  id: 'agentic-coding',
  label: 'Agentic coding',
  tags: ['claude', 'claudecode', 'claudeai', 'claudeskills', 'claudeprompts', 'claudeconnectors', 'anthropic', 'vibecoding', 'vibecode', 'agenticcoding', 'cursor', 'copilot', 'codex', 'buildwithai', 'aicoding', 'codingwithai', 'mcp', 'windsurf', 'replit', 'lovable', 'opencode', 'fable', 'fable5'],
  keywords: ['claude', 'vibe cod', 'vibecod', 'agentic coding', 'cursor', 'copilot', 'codex', 'mcp server', 'subagent', 'sub-agent', 'anthropic', 'opus', 'sonnet']
 },
 {
  id: 'ai-agents',
  label: 'AI agents & automation',
  tags: ['aiagents', 'aiagent', 'agenticai', 'automation', 'aiautomation', 'aiworkflow', 'workflow', 'workflows', 'zapier', 'n8n', 'multiagent', 'nocode', 'jarvis'],
  keywords: ['ai agent', 'agentic', 'automat', 'workflow', 'n8n', 'zapier', 'no-code', 'nocode', 'orchestrat']
 },
 {
  id: 'ai-tools',
  label: 'AI tools',
  tags: ['aitools', 'aitool', 'aitips', 'aiupdates', 'ainews', 'aivideo', 'aiwriting', 'chatgpt', 'chatgpttips', 'chatgpthacks', 'chatgpthack', 'chatgptusecase', 'openai', 'gpt5', 'gpt6', 'gemini', 'googlelabs', 'midjourney', 'examplebrand', 'nanobanana', 'sora', 'veo', 'grok', 'grokbot', 'perplexity', 'deepseek', 'kimik3', 'llama', 'mistral', 'elevenlabs', 'fishaudio', 'heygen', 'runway', 'appleintelligence'],
  keywords: ['chatgpt', 'openai', 'gemini', 'midjourney', 'nano banana', 'examplebrand', 'elevenlabs', 'heygen', 'perplexity', 'deepseek', 'grok', 'sora', 'veo 3', 'llm', 'gpt-4', 'gpt-5', 'text to video', 'text-to-video', 'image generator']
 },
 {
  id: 'dev-tooling',
  label: 'Dev tooling & repos',
  tags: ['github', 'opensource', 'devtools', 'coding', 'programming', 'developer', 'softwareengineering', 'webdev', 'webdesign', 'website', 'docker', 'cli', 'appdevelopment', 'mobileapp', 'appstore', 'python', 'javascript', 'typescript', 'react', 'nextjs'],
  keywords: ['github', 'open source', 'open-source', 'repository', 'pull request', 'command line', 'docker', 'typescript', 'javascript', 'next.js', 'react native', 'deploy', 'localhost', 'npm install']
 },
 {
  id: 'ai-business',
  label: 'AI for business',
  tags: ['business', 'businesslaw', 'startup', 'startups', 'entrepreneur', 'entrepreneurship', 'founder', 'buildinpublic', 'productivity', 'marketing', 'sidehustle', 'leadgeneration', 'saas', 'freelance', 'agency', 'sales', 'personalbrand', 'seo'],
  keywords: ['startup', 'founder', 'entrepreneur', 'saas', 'revenue', 'side hustle', 'lead generation', 'productivity', 'marketing', 'freelance', 'clients', 'my business', 'your business']
 },
 {
  id: 'learning-ai',
  label: 'Learning AI',
  tags: ['learnai', 'aitutorial', 'tutorial', 'prompts', 'chatgptprompts', 'promptengineering', 'college', 'student', 'students', 'university', 'studytips', 'jobsearch', 'beginners', 'education', 'howto'],
  keywords: ['learn ai', 'prompt engineering', 'step by step', 'step-by-step', 'beginner', 'cheat sheet', 'copy this prompt', 'here is the prompt', 'college', 'university', 'my students']
 }
];

/**
 * Reach and distribution tags. They say where a post was pushed, never what it is about, and
 * they are the tags a "first hashtag" rule would have picked most often.
 */
const REACH_TAGS = new Set(['viral', 'viralvideo', 'viralreels', 'goviral', 'fyp', 'fypage', 'foryou', 'foryoupage', 'trending', 'trendingreels', 'explore', 'explorepage', 'reels', 'reel', 'reelsinstagram', 'instagram', 'instagood', 'tiktok', 'tiktokviral', 'youtube', 'shorts', 'facebook', 'video', 'edit', 'follow', 'like', 'share']);

/**
 * Tags that name the whole niche rather than a topic inside it. "ai" is on 307 of 641 posts and
 * "ki" is only the German word for it, so neither separates one post from another. They are not
 * mistakes, they are just useless as an axis.
 */
const GENERIC_TAGS = new Set(['ai', 'ki', 'ia', 'tech', 'technology', 'artificialintelligence', 'content', 'contentcreation', 'contentcreator', 'creator', 'newpost', 'update']);

/**
 * Handle tags are a signature, not a subject: an account's own handle used as a hashtag.
 * The watchlist itself lives in `accounts` in lib/model.ts; these are the handles that actually
 * appear as hashtags in the collected captions, punctuation removed.
 */
const HANDLE_TAGS = new Set(['your_handle', 'example_creator_one', 'example_creator_two', 'example_creator_three']);

/**
 * Sponsorship and creator-program badges. "#examplebrandcreator" is a contract, not a theme, and
 * "#examplebrandpartner" is a disclosure. lib/sponsored.ts decides whether the post is an ad; this only
 * decides that the badge can never be its topic.
 */
const BADGE_TAGS = new Set(['ad', 'ads', 'sponsored', 'sponsor', 'sponsorship', 'paidpartnership', 'gifted', 'advertisement']);
const BADGE_SUFFIXES = ['creator', 'partner', 'partnership', 'ambassador', 'sponsored'];

/** True when a hashtag can never stand for a topic, whatever else the post says. */
export function isIgnoredTag(tag: string): boolean {
 const t = tag.replace(/^#/, '').trim().toLowerCase();
 if (!t) return true;
 if (REACH_TAGS.has(t) || GENERIC_TAGS.has(t) || HANDLE_TAGS.has(t) || BADGE_TAGS.has(t)) return true;
 return BADGE_SUFFIXES.some(s => t.length > s.length && t.endsWith(s));
}

const asRecord = (value: unknown): Record<string, unknown> | null =>
 value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

/** Every hashtag on a record: the actor's own array plus anything written into the caption. */
export function hashtagsOf(raw: unknown, extra: readonly string[] = []): string[] {
 const record = asRecord(raw);
 const listed = record && Array.isArray(record.hashtags ?? record.tags)
  ? ((record.hashtags ?? record.tags) as unknown[]).map(t => (typeof t === 'string' ? t : asRecord(t)?.name ?? asRecord(t)?.hashtagName))
  : [];
 const inline = (textOf(raw).match(/#[\p{L}\p{N}_]+/gu) ?? []).map(t => t.slice(1));
 return [...new Set([...listed, ...inline, ...extra]
  .filter((t): t is string => typeof t === 'string')
  .map(t => t.replace(/^#/, '').trim().toLowerCase())
  .filter(Boolean))];
}

/** The caption-like text of a raw record, across the four shapes the actors emit. */
export function textOf(raw: unknown): string {
 const record = asRecord(raw);
 if (!record) return '';
 return ['caption', 'text', 'description', 'title']
  .map(k => (typeof record[k] === 'string' ? (record[k] as string) : ''))
  .join(' ');
}

const escape = (term: string) => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Compiled once: every keyword is matched on word boundaries so "ad" cannot match "advice". */
const KEYWORD_PATTERNS: ReadonlyMap<ThemeId, readonly [string, RegExp][]> = new Map(
 taxonomy.map(t => [t.id, t.keywords.map(k => [k, new RegExp(`\\b${escape(k)}`, 'i')] as [string, RegExp])])
);

export type ThemeMatch = {
 /** The stable taxonomy id, or null when nothing matched. */
 id: ThemeId | null;
 /** What `posts.theme` stores and the dashboard groups on, or null. */
 label: string | null;
 /** Which signals fired, in taxonomy order. Kept so a label can always be explained. */
 signals: string[];
 score: number;
};

/** Said on every post that no curated theme matched, so a null theme is never silent. */
export const NO_THEME_REASON = 'No curated theme matched this post, so the theme needs owner review.';

/**
 * A hashtag is an explicit declaration by the author, a word in a caption or a transcript is an
 * incidental mention, so tags weigh double. Both are counted once per distinct signal, so a post
 * that repeats "chatgpt" eight times does not outscore one that names three different tools.
 */
const TAG_WEIGHT = 2;
const TEXT_WEIGHT = 1;

/**
 * Score one post against the taxonomy. Deterministic: the same input always yields the same
 * theme, ties are broken by taxonomy order, and nothing depends on Map or object iteration.
 */
export function classifyTheme(input: {tags?: readonly string[]; text?: string; transcript?: string}): ThemeMatch {
 const tags = new Set((input.tags ?? []).map(t => t.replace(/^#/, '').trim().toLowerCase()).filter(t => t && !isIgnoredTag(t)));
 // Hashtags are stripped out of the prose so a tag is never also counted as a keyword.
 const prose = `${input.text ?? ''} ${input.transcript ?? ''}`.replace(/#[\p{L}\p{N}_]+/gu, ' ').toLowerCase();
 let best: ThemeMatch = {id: null, label: null, signals: [], score: 0};
 for (const theme of taxonomy) {
  const signals: string[] = [];
  let score = 0;
  for (const tag of theme.tags) if (tags.has(tag)) {signals.push(`#${tag}`); score += TAG_WEIGHT;}
  for (const [keyword, pattern] of KEYWORD_PATTERNS.get(theme.id) ?? []) if (pattern.test(prose)) {signals.push(keyword); score += TEXT_WEIGHT;}
  // Strictly greater, so an earlier and more specific theme keeps a tie.
  if (score > best.score) best = {id: theme.id, label: theme.label, signals, score};
 }
 return best;
}

/** Convenience wrapper for the ingest path, which holds a raw record rather than parsed fields. */
export function themeFromPost(raw: unknown, extra: {tags?: readonly string[]; transcript?: string | null} = {}): ThemeMatch {
 return classifyTheme({tags: hashtagsOf(raw, extra.tags ?? []), text: textOf(raw), transcript: extra.transcript ?? ''});
}
