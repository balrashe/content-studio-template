import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { accounts } from "../lib/model.ts";
import { collectsFor, dedupeByAccount } from "../lib/normalize.ts";
// lib/source-config.ts cannot be imported here: it reads config/sources.json through a JSON
// import that plain Node will not follow without an import attribute. It applies exactly this
// function to exactly these rows, so running it here tests the same list the app reads.

// config/sources.json is the only field-mapping source of truth, and account_id is the primary
// key of the sources table, of every post and of every scrape run. Nothing downstream can tell
// two rows with the same key apart, so this file guards the shape of that key rather than any
// behaviour. These are cheap checks that turn a whole class of silent misroutes into a red build.
const raw = JSON.parse(
  await readFile(new URL("../config/sources.json", import.meta.url), "utf8"),
);
const sources = raw.sources;
const ids = sources.map((s) => s.account_id);

test("every account_id in config/sources.json is unique", () => {
  const seen = new Set();
  const duplicates = [];
  for (const id of ids) {
    if (seen.has(id)) duplicates.push(id);
    seen.add(id);
  }
  assert.deepStrictEqual(
    duplicates,
    [],
    `config/sources.json repeats ${duplicates.join(", ")}. A standby entry for a source being migrated needs its own account_id plus fallback_for, not the live account's key.`,
  );
  assert.equal(seen.size, sources.length);
});

test("every source carries the keys the collectors read", () => {
  for (const s of sources) {
    assert.ok(s.account_id, "a source has no account_id");
    assert.ok(s.handle, `${s.account_id} has no handle`);
    assert.ok(
      ["Instagram", "TikTok", "YouTube", "Facebook"].includes(s.platform),
      `${s.account_id} has an unknown platform ${s.platform}`,
    );
    assert.ok(["apify", "yt-dlp"].includes(s.type), `${s.account_id} has an unknown type`);
    assert.equal(typeof s.enabled, "boolean", `${s.account_id} has a non-boolean enabled`);
    for (const key of ["id", "url", "published_at", "handle"]) {
      assert.equal(
        typeof s.fields?.[key],
        "string",
        `${s.account_id} does not map the required field ${key}`,
      );
    }
  }
});

// A standby entry exists so a platform can be flipped back to another collector without
// rewriting its mapping. It is only coherent if it names the account it stands in for.
test("a fallback entry names a real account and never collects on its own", () => {
  for (const s of sources.filter((x) => x.fallback)) {
    assert.equal(
      s.enabled,
      false,
      `${s.account_id} is marked fallback but is enabled. A standby must not collect.`,
    );
    assert.ok(
      s.fallback_for,
      `${s.account_id} is marked fallback but does not say which account it collects for`,
    );
    assert.notEqual(
      s.fallback_for,
      s.account_id,
      `${s.account_id} points fallback_for at itself`,
    );
    assert.ok(
      ids.includes(s.fallback_for),
      `${s.account_id} points fallback_for at ${s.fallback_for}, which is not in the file`,
    );
    const live = sources.find((x) => x.account_id === s.fallback_for);
    assert.equal(
      live.platform,
      s.platform,
      `${s.account_id} stands in for a source on a different platform`,
    );
    assert.equal(collectsFor(s), s.fallback_for);
  }
  // fallback_for only means anything on a standby row.
  for (const s of sources.filter((x) => !x.fallback)) {
    assert.equal(
      s.fallback_for,
      undefined,
      `${s.account_id} sets fallback_for without being marked fallback`,
    );
    assert.equal(collectsFor(s), s.account_id);
  }
});

// lib/model.ts owns the editorial identity of an account; config/sources.json owns how to
// collect it. A collecting row with no account is invisible to seeding and is rejected by
// ingest as an unknown account, which is a confusing way to find a typo.
test("every collecting source has an account in lib/model.ts", () => {
  const known = new Set(accounts.map((a) => a.id));
  for (const s of sources) {
    assert.ok(
      known.has(collectsFor(s)),
      `${s.account_id} collects for ${collectsFor(s)}, which lib/model.ts does not define`,
    );
  }
});

// What the rest of the app reads is the deduped list, and a standby must never reach it.
test("the exported source list drops standby entries and keeps one row per account", () => {
  const sourceConfigs = dedupeByAccount(sources);
  const exported = sourceConfigs.map((s) => s.account_id);
  assert.equal(new Set(exported).size, exported.length, "sourceConfigs repeats an account_id");
  for (const s of sourceConfigs) {
    assert.notEqual(s.fallback, true, `${s.account_id} reached sourceConfigs as a fallback`);
  }
  for (const s of sources.filter((x) => x.fallback)) {
    assert.ok(
      !exported.includes(s.account_id),
      `standby ${s.account_id} reached sourceConfigs`,
    );
    assert.ok(
      exported.includes(s.fallback_for),
      `${s.fallback_for} vanished from sourceConfigs when its standby was dropped`,
    );
  }
});
