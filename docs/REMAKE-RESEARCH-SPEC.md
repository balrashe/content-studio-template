# Remake research spec

What "research" means in this app: the contract behind the Research tab, the Ideas page, Decode, Hot now and any agent
asked "what should I film next". Keep this file in step with `lib/remake.ts`.

Goal: tell the owner what to film next with intention, not vibes.

For every candidate post (own or competitor):

1. **Baseline**: views and comments against that creator's own median (the 12 prior posts, `lib/metrics.ts`; own accounts
   use the platform floor). Report the multiple and the source. Saves are `n/a` when the platform does not expose them;
   never estimate.
2. **Retention guess**: the first likely drop-off line in the spoken transcript, labelled `hook_0_3s`, `mid_slump` or
   `soft_cta`, quoted verbatim. In the app this is the **retention map**: every spoken line on a time axis with its beat, the
   hold signals found in it (a number, free or open source, a name to look up, a comment gate, a question, a turn, a
   contrast) and every line that trips a drop-off rule. It is derived from the script by rule. Instagram and TikTok do not
   publish another creator's watch-time curve, so the map always says "estimated from the spoken script" and never draws a
   curve. For your own posts, real retention from OneUp insights is drawn first (`lib/own-retention.ts`).
3. **Script map**: hook, proof, mechanism, CTA, verbatim beats only. A missing beat is `(none)`.
4. **Remake verdict**: `keep`, `twist`, `skip` or `pending`, with one line for your niche. `twist` names the one change.
   `pending` is an organic outlier with nothing spoken on record: listed, not counted, until its transcript is bought.
5. **Teleprompter skeleton** (keep and twist only): TEXT ON SCREEN, VERBAL HOOK, PROOF, MECHANISM, CTA, PINNED COMMENT.

Hard rules: at most 4 keepers per run; prefer outliers of about 3x over mid performers; cite the source URL on every keep;
sponsored posts are not organic-remake evidence; own posts, idea-only creators and paid partnerships are never keepers
(`lib/research-only.ts`). The "avoid" verticals in `lib/remake.ts` are a default list you should edit for your niche.

## Jev

`QUESTIONS` in `lib/jev.ts` are the label questions. The extra remake questions live in `lib/jev-remake.ts` as a separate set
with its own version and storage: `hook_mechanic`, `dropoff_risk`, `remake_fit`, `founder_relevance`. They are asked only of
remake candidates, at most 10 a tick, and only while `JEV_REMAKE_ENABLED` is "1" (it ships "0").

## In the app

`lib/remake.ts` is the rule-based implementation of the five parts: `lines()`, `baselineOf()`, `dropoffOf()`,
`scriptMapOf()`, `verdictOf()` and `skeletonOf()`. `remakeRun()` ranks the window's outliers and caps keepers at
`MAX_KEEPERS` (4). The rules make no model call. Surfaces: `GET /api/remake?id=` (one post) and `GET /api/remake?days=`
(the run), both read-only and free; the post drawer's Research tab; the Ideas page. Tests: `tests/remake.test.mjs`.
