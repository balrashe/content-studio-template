// Your niche word on the Format radar, through the real reader and the shipped page: a reel from an account the owner rejected is
// left out under its own reason ("you said not your niche") whatever Jev answered, a reel the owner accepted counts as close to your niche
// whatever Jev's number, and your verdict given on a reel is the one Decode files the same reel under. Nothing is fetched or bought.
import assert from 'node:assert/strict';
import test, {after} from 'node:test';
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';
import {renderOnce, elements} from './fixtures/hook-render.mjs';
import {database} from './fixtures/post-world.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const vite = await createServer({configFile: false, cacheDir: 'node_modules/.vite-test', appType: 'custom', root, logLevel: 'silent', resolve: {alias: {'@': root}}, server: {middlewareMode: true, hmr: false, ws: false}});
after(() => vite.close());
const {NewFormats} = await vite.ssrLoadModule('/components/content-workspace/formats.tsx');
const {readFormats} = await vite.ssrLoadModule('/lib/new-formats-read.ts');
const {formatsConfig} = await vite.ssrLoadModule('/lib/new-formats.ts');
const {jevHash, FORMATS_JEV_VERSION} = await vite.ssrLoadModule('/lib/new-formats-store.ts');
const {productionHash, PROD_VERSION} = await vite.ssrLoadModule('/lib/new-formats-production.ts');
const S = await vite.ssrLoadModule('/lib/niche-store.ts');

const DAY = 86400000;
const now = new Date('2026-11-15T12:00:00Z');
const ago = d => new Date(now.getTime() - d * DAY).toISOString();
const text = node => Array.isArray(node) ? node.map(text).join(' ') : typeof node === 'string' || typeof node === 'number' ? String(node) : node?.props ? text(node.props.children) : '';
const OWN = new Set(['ReelRow', 'LeftOutRow', 'CatchingCard', 'NicheMark']);
const expand = node => Array.isArray(node) ? node.map(expand)
 : node && typeof node === 'object' && node.props ? (typeof node.type === 'function' && OWN.has(node.type.name) ? expand(renderOnce(node.type, node.props).tree) : {...node, props: {...node.props, children: expand(node.props.children)}})
 : node;

const reel = (code, owner) => ({id: 'ig-' + code, platform: 'Instagram', url: 'https://www.instagram.com/reel/' + code + '/', title: 'Opening line of ' + code, description: 'Opening line of ' + code, channel_id: 'ig:' + owner, channel: owner,
 published_at: ago(1), views: 300000, comments: null, duration: 30, thumbnail: null, query: '#aitools', first_seen_at: ago(1), last_seen_at: ago(1), account: null, language: 'en', hashtags: [], audio: null, owner_name: null});
const pick = (choice, confidence = 0.9) => ({choice, confidence});
const jevRow = (v, over = {}) => ['formats:jev:' + v.id, {v: FORMATS_JEV_VERSION, hash: jevHash(v), model: 'jev-1.14.0', in_niche: 0.2, talking: pick('yes'), skit: pick('no'), ai_generated: pick('no'), english: pick('yes'),
 hook_type: pick('bold_claim'), structure: pick('single_tip'), delivery: pick('talking_head'), account_kind: pick('creator'), image: false, input_tokens: 100, scored_at: now.toISOString(), ...over}];
const prodRow = v => ['formats:prod:' + v.id, {v: PROD_VERSION, hash: productionHash(v), model: 'jev-1.14.0', format: 'talking_to_camera', confidence: 0.9, image: false, input_tokens: 100, scored_at: now.toISOString()}];
function seeded(videos) {
 const d = database(), put = (id, label) => d.sql.prepare('INSERT INTO outside_labels (id,hash,label,labeled_at) VALUES (?,?,?,?)').run(id, label.hash ?? 'h', JSON.stringify(label), now.toISOString());
 for (const v of videos) {put('formats:video:' + v.id, v); const [a, la] = jevRow(v); put(a, la); const [b, lb] = prodRow(v); put(b, lb);}
 return d;
}

test('The radar reader applies your verdicts: out is left out under its own reason, in is close to your niche, and nothing else moves', async () => {
 const rejected = reel('NRrejected01', 'Rejected.Acct'), accepted = reel('NRaccepted01', 'accepted.acct'), plain = reel('NRplain00001', 'plain.acct'), single = reel('NRsingle0001', 'single.acct');
 const d = seeded([rejected, accepted, plain, single]);
 await S.setVerdict(d.db, {scope: 'creator', platform: 'Instagram', handle: 'rejected.acct', verdict: 'out', jev_prob: 0.2}, now);
 await S.setVerdict(d.db, {scope: 'creator', platform: 'Instagram', handle: 'accepted.acct', verdict: 'in', jev_prob: 0.2}, now);
 await S.setVerdict(d.db, {scope: 'video', platform: 'Instagram', handle: 'single.acct', video_id: 'radar:' + single.id, verdict: 'out'}, now);
 await S.setVerdict(d.db, {scope: 'video', platform: 'Instagram', handle: 'accepted.acct', video_id: 'radar:' + accepted.id, verdict: 'out'}, now);
 const data = await readFormats(d.db, {TYPESAFE_API_KEY: 'k'}, now, formatsConfig);
 const by = id => data.videos.find(v => v.id === id);
 assert.deepEqual(by(rejected.id).gate, {verdict: 'left_out', reason: 'owner_niche'}, 'the creator verdict leaves the reel out although Jev confirmed it as talking, in English');
 assert.equal(by(rejected.id).left_out_why, null, 'there is no labeller answer behind it: it is your word');
 assert.deepEqual(by(single.id).gate.reason, 'owner_niche', 'a video verdict does the same for one reel');
 assert.deepEqual(by(accepted.id).gate.reason, 'owner_niche', 'the video verdict (out) beats the creator verdict (in)');
 assert.deepEqual(by(accepted.id).niche_owner, {verdict: 'out', scope: 'video'});
 assert.equal(by(plain.id).gate.verdict, 'kept', 'no verdict: the same gate as before');
 assert.equal(by(plain.id).niche_owner, null);
 assert.equal(by(plain.id).in_niche, 0.2, "Jev's own number is never rewritten");
 assert.equal(data.niche.verdicts.length, 4);
 assert.equal(data.niche.cut, 0.5);
});

test('The radar page: your rejections are their own left-out group with the reason in your words, and a reel carries the Your call control', async () => {
 const rejected = reel('NRrejected01', 'Rejected.Acct'), accepted = reel('NRaccepted01', 'accepted.acct');
 const d = seeded([rejected, accepted]);
 await S.setVerdict(d.db, {scope: 'creator', platform: 'Instagram', handle: 'rejected.acct', verdict: 'out'}, now);
 await S.setVerdict(d.db, {scope: 'creator', platform: 'Instagram', handle: 'accepted.acct', verdict: 'in'}, now);
 const data = {...await readFormats(d.db, {TYPESAFE_API_KEY: 'k'}, now, formatsConfig), error: null};
 const closed = text(expand(renderOnce(NewFormats, {fixture: false}, {state: {0: data, 2: false}}).tree));
 assert.match(closed, /Left out of the radar:\s+1 you said not your niche/);
 assert.match(closed, /Your call/, 'the control is on the rows');
 assert.match(closed, /You: in my niche/, 'your own word shows on the reel the owner accepted');
 assert.match(closed, /In your niche \(your call\)/, 'it counts as close to your niche although Jev said 20%');
 const tree = expand(renderOnce(NewFormats, {fixture: false}, {state: {0: data, 2: false, 8: 'owner_niche'}}).tree), open = text(tree);
 assert.ok(elements(tree).some(e => e.props.title === '1 you said not your niche video the radar left out'), 'the group is titled by its count and reason');
 assert.match(open, /You said Rejected\.Acct is not your niche\. Jev was not asked and nothing was bought for it\./);
});
