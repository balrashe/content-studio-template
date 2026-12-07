import type {NicheSummary,Owner} from '../niche-feedback.ts';

/**
 * The words the niche panel prints, pure so a test can read them. Never an invented number: a missing count is said as
 * missing, and a suggestion appears only when the stored verdicts support one.
 */
const pct=(x:number)=>Math.round(x*100)+'%';

/** The short label on a row's "Your call" control. */
export const ownerPill=(o:Owner|null)=>!o?'Your call':`You: ${o.verdict==='in'?'in my niche':'not my niche'}${o.scope==='video'?' (this video)':''}`;

/** The sentence under the cut control: the cut that would have agreed most, or why there is none to show. */
export function bestCutLine(n:Pick<NicheSummary,'cut'|'suggestion'|'agreement'|'min_for_cut'>):string{
 if(n.suggestion)return `At ${pct(n.suggestion.cut)} Jev would have agreed with you on ${n.suggestion.agreed} of ${n.suggestion.judged} verdicts, against ${n.suggestion.current_agreed} at ${pct(n.cut)}.`;
 if(n.agreement.judged<n.min_for_cut)return `A better cut is only suggested after ${n.min_for_cut} verdicts that Jev had already answered; you have ${n.agreement.judged}.`;
 return `No other cut would have agreed with you more often than ${pct(n.cut)}.`;
}

/** The agreement line, or the plain "not enough yet" when a percentage would say more than the data does. */
export function agreementLine(n:Pick<NicheSummary,'agreement'|'min_for_rate'|'cut'>):string{
 const a=n.agreement;
 if(a.enough)return `Jev agreed with you on ${a.agreed} of ${a.judged} (${pct(a.agreed/a.judged)}) at the cut of ${pct(n.cut)}.`;
 return `Not enough verdicts yet: ${a.judged} that Jev had already answered, ${n.min_for_rate} needed before a percentage means anything.`;
}
