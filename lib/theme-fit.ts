import type {Post} from './model';

/** Conservative research filter, not a claim that a video matches your voice. */
export function themeFit(p:Post):{fits:boolean;reason:string}{
 const raw=p.raw&&typeof p.raw==='object'?p.raw as Record<string,unknown>:{};
 const text=[p.theme,...(p.theme_tags??[]),p.hook,raw.caption,raw.text,raw.description,raw.title].filter(x=>typeof x==='string').join(' ');
 const security=/\b(cyber|cybersecurity|security|privacy|vulnerabilit\w*|breach|phishing|password|scam|surveillance|osint)\b/i.test(text);
 const building=/\b(vibe.?cod\w*|claude|cursor|codex|coding|developer|programming|ai agent|agents|llm|openai|chatgpt)\b/i.test(text);
 return {fits:security||building,reason:security?'Security/privacy topic signal in the recorded text':building?'AI/building topic signal in the recorded text':'No clear security or AI-building signal; owner review needed'};
}
