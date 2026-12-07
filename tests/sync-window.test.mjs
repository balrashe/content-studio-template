import assert from "node:assert/strict";
import test from "node:test";

import {
  DEFAULT_SYNC_WINDOW_DAYS,
  syncWindowDays,
  withinWindow,
} from "../lib/window.ts";

const NOW = Date.parse("2026-09-07T12:00:00.000Z");
const daysAgo = (n) => new Date(NOW - n * 86400000).toISOString();

test("the window defaults to 90 days when the env says nothing usable", () => {
  assert.equal(DEFAULT_SYNC_WINDOW_DAYS, 90);
  for (const env of [undefined, null, {}, { SYNC_WINDOW_DAYS: "" }, { SYNC_WINDOW_DAYS: "soon" }]) {
    assert.equal(syncWindowDays(env), 90);
  }
});

test("the window rejects values outside a sane range", () => {
  assert.equal(syncWindowDays({ SYNC_WINDOW_DAYS: 0 }), 90);
  assert.equal(syncWindowDays({ SYNC_WINDOW_DAYS: -30 }), 90);
  assert.equal(syncWindowDays({ SYNC_WINDOW_DAYS: 4000 }), 90);
});

test("the window reads a configured value from either a string or a number", () => {
  assert.equal(syncWindowDays({ SYNC_WINDOW_DAYS: "30" }), 30);
  assert.equal(syncWindowDays({ SYNC_WINDOW_DAYS: 14 }), 14);
  assert.equal(syncWindowDays({ SYNC_WINDOW_DAYS: "30.9" }), 30);
});

test("a post inside the window is kept and an older one is dropped", () => {
  assert.equal(withinWindow(daysAgo(1), 90, NOW), true);
  assert.equal(withinWindow(daysAgo(89), 90, NOW), true);
  assert.equal(withinWindow(daysAgo(91), 90, NOW), false);
  assert.equal(withinWindow(daysAgo(365), 90, NOW), false);
});

test("an unparseable publish timestamp falls outside the window", () => {
  assert.equal(withinWindow("not a date", 90, NOW), false);
  assert.equal(withinWindow("", 90, NOW), false);
});
