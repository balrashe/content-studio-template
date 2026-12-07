import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

// lib/normalize.ts is the only normalizer: the Worker sync and POST /api/import both use it.
import * as lib from "../lib/normalize.ts";

const root = new URL("..", import.meta.url);
const config = JSON.parse(
  await readFile(new URL("config/sources.json", root), "utf8"),
);
// Real rows taken from the newest work/collection-*.json, with long strings and long arrays
// shortened. One per platform, so a change to any field map shows up here.
const fixtures = JSON.parse(
  await readFile(new URL("tests/fixtures/normalize-rows.json", root), "utf8"),
);

const sourceFor = (accountId) => {
  const source = config.sources.find((s) => s.account_id === accountId);
  assert.ok(source, `config/sources.json has no ${accountId}`);
  return source;
};

const OBSERVED_AT = "2026-09-06T08:30:00.000Z";
const accounts = ["your_handle-Instagram", "your_handle-TikTok", "your_handle-YouTube"];

for (const accountId of accounts) {
  test(`${accountId} has a fixture row that the normalizer keeps`, () => {
    const source = sourceFor(accountId);
    const raw = fixtures[accountId];
    assert.ok(raw, `no fixture row for ${accountId}`);
    assert.notEqual(lib.normalize(raw, source, OBSERVED_AT), null, `${accountId} row was filtered out`);
  });

  test(`${accountId} maps the fields config/sources.json declares`, () => {
    const source = sourceFor(accountId);
    const post = lib.normalize(fixtures[accountId], source, OBSERVED_AT);

    assert.equal(post.account_id, accountId);
    assert.equal(
      post.id,
      `${source.platform.toLowerCase()}:${lib.get(fixtures[accountId], source.fields.id)}`,
    );
    assert.equal(post.url, String(lib.get(fixtures[accountId], source.fields.url)));
    assert.equal(post.observed_at, OBSERVED_AT);
    assert.ok(Number.isFinite(Date.parse(post.published_at)));
    assert.equal(typeof post.views, "number");
    // The post text has to reach the heuristics at a key they read, whatever the actor calls it.
    const text = post.raw.caption ?? post.raw.text ?? post.raw.description ?? post.raw.title;
    assert.equal(typeof text, "string");
  });
}

// streamers/youtube-scraper reports duration as a clock string. A plain numeric guard dropped it.
test("a clock-string duration parses into seconds", () => {
  const source = sourceFor("your_handle-YouTube");
  const raw = structuredClone(fixtures["your_handle-YouTube"]);

  raw.duration = "00:00:31";
  assert.equal(lib.normalize(raw, source, OBSERVED_AT).duration, 31);
  raw.duration = "01:02:03";
  assert.equal(lib.normalize(raw, source, OBSERVED_AT).duration, 3723);
  raw.duration = "2:30";
  assert.equal(lib.normalize(raw, source, OBSERVED_AT).duration, 150);
  // A fractional number still works, because Instagram and TikTok report 44.766.
  raw.duration = 44.766;
  assert.equal(lib.normalize(raw, source, OBSERVED_AT).duration, 44.766);
  // Anything that is not a duration stays null rather than becoming a wrong number.
  for (const bad of ["", "later", "1:2:3:4", "-1", null, {}]) {
    raw.duration = bad;
    assert.equal(
      lib.normalize(raw, source, OBSERVED_AT).duration,
      null,
      `${JSON.stringify(bad)} should not parse as a duration`,
    );
  }
});

test("heavy collector keys never reach the payload", () => {
  const heavy = [
    "automatic_captions",
    "subtitles",
    "formats",
    "requested_formats",
    "thumbnails",
    "heatmap",
    "chapters",
    "subtitleInformation",
    "carouselMedia",
    "_format_sort_fields",
    "fragments",
  ];
  const bulky = Object.fromEntries(heavy.map((k) => [k, "x".repeat(64)]));
  const slimmed = lib.slim({ caption: "kept", ...bulky });

  assert.deepStrictEqual(slimmed, { caption: "kept" });
});

test("an oversized row falls back to the keys the heuristics read", () => {
  const slimmed = lib.slim({
    caption: "kept",
    isCarousel: false,
    ignored: "y".repeat(200_000),
  });

  assert.equal(slimmed.raw_truncated, true);
  assert.equal(slimmed.caption, "kept");
  assert.equal(slimmed.isCarousel, false);
  assert.equal(slimmed.ignored, undefined);
});

test("a row from a sibling profile in a shared task is rejected", () => {
  const source = sourceFor("your_handle-Instagram");
  const raw = structuredClone(fixtures["your_handle-Instagram"]);
  raw.owner.username = "someone.else";

  assert.equal(lib.handleMatches(raw, source), false);
  assert.throws(() => lib.normalize(raw, source, OBSERVED_AT), /mismatch/i);
});

test("a leading @ on the source handle still matches", () => {
  const source = sourceFor("your_handle-TikTok");
  const raw = structuredClone(fixtures["your_handle-TikTok"]);
  raw.authorMeta.name = `@${source.handle}`;

  assert.equal(lib.handleMatches(raw, source), true);
});

test("require_video drops a non-video row", () => {
  const source = sourceFor("your_handle-Instagram");
  assert.equal(source.require_video, true);
  const raw = { ...structuredClone(fixtures["your_handle-Instagram"]), isVideo: false };

  assert.equal(lib.normalize(raw, source, OBSERVED_AT), null);
});

test("a negative or non-numeric metric becomes null with a reason", () => {
  const source = sourceFor("your_handle-TikTok");
  const raw = structuredClone(fixtures["your_handle-TikTok"]);
  raw.playCount = -1;
  raw.diggCount = "1200";

  const post = lib.normalize(raw, source, OBSERVED_AT);
  assert.equal(post.views, null);
  assert.equal(post.likes, null);
  assert.match(post.missing_reason, /views unavailable in source/);
  assert.match(post.missing_reason, /likes unavailable in source/);
});

// UGC Instagram rows came back with views null: apidojo hides video.playCount on many accounts, and
// apify/instagram-reel-scraper puts the count at videoPlayCount (videoViewCount is null there).
test("Instagram views fall back across the play-count fields, first non-null wins", () => {
  const source = sourceFor("your_handle-Instagram");
  const base = fixtures["your_handle-Instagram"];
  const hidden = { ...base, video: { ...base.video, playCount: null } };
  assert.equal(lib.normalize(hidden, source, OBSERVED_AT).views, null);
  assert.equal(lib.normalize({ ...hidden, videoPlayCount: 1234, videoViewCount: null }, source, OBSERVED_AT).views, 1234);
  assert.equal(lib.normalize({ ...hidden, igPlayCount: 77 }, source, OBSERVED_AT).views, 77);
  assert.equal(lib.normalize({ ...base, videoPlayCount: 1 }, source, OBSERVED_AT).views, base.video.playCount, "apidojo's own count still wins");
  assert.equal(lib.get({ a: 0, b: 5 }, "a|b"), 0, "zero is a value, not a gap");
  assert.equal(lib.get({}, "a|b"), null);
  for (const s of config.sources.filter((s) => s.platform === "Instagram" && s.type === "apify"))
    assert.equal(s.fields.views, "video.playCount|videoPlayCount|videoViewCount|igPlayCount", s.account_id);
});
