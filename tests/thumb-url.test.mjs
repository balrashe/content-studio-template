// lib/thumb-url.ts: the pure rules for where a video's picture comes from. No network, no database.
import test from 'node:test';
import assert from 'node:assert/strict';
import {allowedThumbUrl, thumbExpired, thumbExpiry, thumbnailOfRaw, thumbSources, youtubeVideoId} from '../lib/thumb-url.ts';

test('the stored picture is the first of the five raw keys, the same order the list reader uses', () => {
 assert.equal(thumbnailOfRaw({thumbnailUrl: 'https://cdn.oneupapp.io/a.jpg', image: {url: 'https://x/i.jpg'}}), 'https://cdn.oneupapp.io/a.jpg');
 assert.equal(thumbnailOfRaw({video: {cover: 'https://x/c.jpg', thumbnail: 'https://x/t.jpg'}}), 'https://x/c.jpg');
 assert.equal(thumbnailOfRaw({video: {thumbnail: 'https://x/t.jpg'}}), 'https://x/t.jpg');
 assert.equal(thumbnailOfRaw({videoMeta: {coverUrl: 'https://x/m.jpg'}, image: {url: 'https://x/i.jpg'}}), 'https://x/m.jpg');
 assert.equal(thumbnailOfRaw({image: {url: 'https://x/i.jpg'}}), 'https://x/i.jpg');
 // Unknown stays unknown: an empty string, a number, a non-object raw and a missing raw are all "none".
 for (const raw of [{thumbnailUrl: ''}, {thumbnailUrl: 5}, 'text', null, undefined, [], {video: 'x'}]) assert.equal(thumbnailOfRaw(raw), null);
});

test('only the platforms\' own image hosts over plain https are allowed', () => {
 for (const ok of ['https://cdn.oneupapp.io/analytics-thumbnails/tiktok/a.webp', 'https://i.ytimg.com/vi/abc/hqdefault.jpg', 'https://scontent-iad3-1.cdninstagram.com/v/t51/x.jpg?oe=1',
  'https://instagram.fbcn2-1.fna.fbcdn.net/v/x.jpg', 'https://p16-common-sign.tiktokcdn-us.com/a~tplv.image', 'https://p19-common-sign.tiktokcdn-eu.com/a', 'https://p16-common-sign.tiktokcdn.com/a'])
  assert.equal(allowedThumbUrl(ok), true, ok);
 for (const bad of ['http://i.ytimg.com/vi/a/hq.jpg', 'https://evil.example/x.jpg', 'https://cdninstagram.com.evil.example/x.jpg', 'https://evilcdninstagram.com/x.jpg', 'https://i.ytimg.com@evil.example/x.jpg',
  'https://user:pw@i.ytimg.com/x.jpg', 'https://i.ytimg.com:8443/x.jpg', 'https://127.0.0.1/x.jpg', 'https://localhost/x.jpg', 'https://169.254.169.254/latest', 'data:image/png;base64,AAAA', 'javascript:alert(1)', '/relative.jpg', '', 'not a url'])
  assert.equal(allowedThumbUrl(bad), false, bad);
});

test('a signed link says when it dies: Instagram in hex seconds, TikTok in decimal seconds, and no promise otherwise', () => {
 const ig = 'https://scontent-iad3-1.cdninstagram.com/v/t51/x.jpg?stp=a&oe=6AFB883A&oh=00_x';
 assert.equal(thumbExpiry(ig), 0x6AFB883A * 1000);
 const tt = 'https://p16-common-sign.tiktokcdn-us.com/tos/x~tplv.image?x-expires=1795000000&x-signature=abc';
 assert.equal(thumbExpiry(tt), 1795000000 * 1000);
 assert.equal(thumbExpiry('https://cdn.oneupapp.io/analytics-thumbnails/tiktok/a.webp'), null);
 assert.equal(thumbExpiry('https://i.ytimg.com/vi/abc/maxres2.jpg?sqp=-oaymwEo&rs=AOn4'), null);
 assert.equal(thumbExpired(ig, 0x6AFB883A * 1000 + 1), true);
 assert.equal(thumbExpired(ig, 0x6AFB883A * 1000 - 1), false);
 assert.equal(thumbExpired(tt, 1795000001 * 1000), true);
 assert.equal(thumbExpired('https://cdn.oneupapp.io/a.webp', Date.now()), false, 'no expiry in the link is not "expired"');
});

test('a YouTube video id is read from the post id or the link, and nothing else is guessed', () => {
 assert.equal(youtubeVideoId('youtube:aaaaBBBB111'), 'aaaaBBBB111');
 assert.equal(youtubeVideoId('outside:youtube:ccccDDDD333'), 'ccccDDDD333');
 assert.equal(youtubeVideoId('x', 'https://www.youtube.com/shorts/bbbbCCCC222'), 'bbbbCCCC222');
 assert.equal(youtubeVideoId('x', 'https://www.youtube.com/watch?v=bbbbCCCC222&t=3'), 'bbbbCCCC222');
 assert.equal(youtubeVideoId('x', 'https://youtu.be/bbbbCCCC222?si=1'), 'bbbbCCCC222');
 assert.equal(youtubeVideoId('x', 'https://m.youtube.com/shorts/bbbbCCCC222'), 'bbbbCCCC222');
 for (const [id, url] of [['instagram:123', 'https://www.instagram.com/reel/abc/'], ['youtube:short', null], ['x', 'https://evil.example/shorts/bbbbCCCC222'], ['x', 'nope'], ['x', null]])
  assert.equal(youtubeVideoId(id, url), null, id + ' ' + url);
});

test('sources: YouTube is three public frames, the sharpest last resort being the one every video has, with no stored link needed, anything else is the same-origin route by id, and nothing stored asks for nothing', () => {
 assert.deepEqual(thumbSources({id: 'youtube:aaaaBBBB111', platform: 'YouTube', src: null}), [
  'https://i.ytimg.com/vi/aaaaBBBB111/oar2.jpg', 'https://i.ytimg.com/vi/aaaaBBBB111/maxresdefault.jpg', 'https://i.ytimg.com/vi/aaaaBBBB111/hqdefault.jpg']);
 assert.deepEqual(thumbSources({id: 'youtube:aaaaBBBB111', src: 'https://stale/x.jpg'}), thumbSources({id: 'youtube:aaaaBBBB111', platform: 'YouTube'}), 'the stored link is ignored for YouTube, and the id alone is enough');
 assert.deepEqual(thumbSources({id: 'x', platform: 'YouTube', url: 'https://www.youtube.com/shorts/bbbbCCCC222'}), [
  'https://i.ytimg.com/vi/bbbbCCCC222/oar2.jpg', 'https://i.ytimg.com/vi/bbbbCCCC222/maxresdefault.jpg', 'https://i.ytimg.com/vi/bbbbCCCC222/hqdefault.jpg']);
 const stored = 'https://scontent.cdninstagram.com/v/x.jpg?oe=1&sig=abc';
 const [only, ...rest] = thumbSources({id: 'instagram:3979', platform: 'Instagram', src: stored});
 assert.equal(rest.length, 0); assert.equal(only, '/api/thumb?id=instagram%3A3979');
 assert.ok(!only.includes('cdninstagram') && !only.includes('url='), 'the browser is never handed the stored link to load, and the route has no url parameter');
 assert.equal(thumbSources({id: 'outside:abc d/e', platform: 'TikTok', src: stored})[0], '/api/thumb?id=outside%3Aabc%20d%2Fe', 'the id is encoded');
 for (const none of [null, undefined, '']) assert.deepEqual(thumbSources({id: 'instagram:3979', platform: 'Instagram', src: none}), []);
 assert.deepEqual(thumbSources({id: 'youtube:bad', platform: 'YouTube', src: null}), [], 'a YouTube row with no readable id and no stored picture shows the placeholder');
});
