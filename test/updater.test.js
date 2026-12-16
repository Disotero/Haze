// node --test: the updater's pure version helpers. No Electron involved —
// updater.js requires electron-updater only inside createUpdater().
const test = require("node:test");
const assert = require("node:assert");
const { createUpdater, isNewer, parseVersion } = require("../src/main/updater");

test("parseVersion reads tags, partial and prerelease versions", () => {
  assert.deepStrictEqual(parseVersion("v1.2.3"), [1, 2, 3]);
  assert.deepStrictEqual(parseVersion("0.2"), [0, 2, 0]);
  assert.deepStrictEqual(parseVersion("1.2.3-beta.4"), [1, 2, 3]);
  assert.deepStrictEqual(parseVersion(" 0.1.4 "), [0, 1, 4]);
  assert.deepStrictEqual(parseVersion(""), [0, 0, 0]);
  assert.deepStrictEqual(parseVersion(null), [0, 0, 0]);
});

test("isNewer is strict: same or older never reads as an update", () => {
  assert.ok(isNewer("0.2.0", "0.1.9"));
  assert.ok(isNewer("v1.0", "0.9.9"));
  assert.ok(isNewer("0.1.5", "0.1.4"));
  assert.ok(!isNewer("0.1.4", "0.1.4"));
  assert.ok(!isNewer("0.1.3", "0.1.4"));
  assert.ok(!isNewer("", "0.1.4"));
  assert.ok(!isNewer("0.1.4-beta", "0.1.4")); // prerelease of the same base
});

test("createUpdater builds without Electron and stays idle", () => {
  const sent = [];
  const updater = createUpdater({ broadcast: (ch, s) => sent.push([ch, s]) });
  assert.deepStrictEqual(updater.state(), { supported: false, status: "idle", version: null, percent: 0, error: null });
  assert.strictEqual(updater.install(), false);
  assert.strictEqual(sent.length, 0); // nothing was broadcast before start()
});
