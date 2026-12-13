"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createSystemStateStore } = require("../src/main/system-state");

function fixture(t, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "haze-windows-state-"));
  const file = path.join(dir, "windows-state.json");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const calls = [];
  const failures = [];
  const store = createSystemStateStore({
    file,
    capture: (group) => {
      calls.push(["capture", group]);
      return options.capture ? options.capture(group) : { before: group };
    },
    restore: (group, value) => {
      calls.push(["restore", group, value]);
      if (options.restore) return options.restore(group, value);
      return true;
    },
    log: (message, error) => failures.push([message, error?.message]),
  });
  return { file, calls, failures, store };
}

test("snapshot is durably written before the first Windows mutation", (t) => {
  const f = fixture(t);
  assert.equal(f.store.ensure("taskbar"), true);
  assert.deepEqual(JSON.parse(fs.readFileSync(f.file, "utf8")), { version: 1, groups: { taskbar: { before: "taskbar" } } });
  f.store.ensure("taskbar");
  assert.deepEqual(f.calls, [["capture", "taskbar"]]);
});

test("independent setting groups share one recovery journal", (t) => {
  const f = fixture(t);
  f.store.ensure("taskbar");
  f.store.ensure("desktopIcons");
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(f.file, "utf8")).groups), ["taskbar", "desktopIcons"]);
});

test("disabling a feature restores only its group and keeps other snapshots", (t) => {
  const f = fixture(t);
  f.store.ensure("taskbar");
  f.store.ensure("dnd");
  assert.deepEqual(f.store.restoreGroup("taskbar"), { ok: true, restored: ["taskbar"], failed: [], pending: ["dnd"] });
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(f.file, "utf8")).groups), ["dnd"]);
});

test("failed groups survive and are retried on the next launch", (t) => {
  let failDnd = true;
  const f = fixture(t, { restore: (group) => {
    if (group === "dnd" && failDnd) throw new Error("temporary failure");
    return true;
  } });
  f.store.ensure("taskbar");
  f.store.ensure("dnd");
  const first = f.store.restore();
  assert.equal(first.ok, false);
  assert.deepEqual(first.restored, ["taskbar"]);
  assert.deepEqual(first.failed, ["dnd"]);
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(f.file, "utf8")).groups), ["dnd"]);
  failDnd = false;
  const second = f.store.restore();
  assert.equal(second.ok, true);
  assert.deepEqual(second.restored, ["dnd"]);
  assert.equal(fs.existsSync(f.file), false);
});

test("a corrupt recovery file is not overwritten and still triggers recovery", (t) => {
  const f = fixture(t);
  fs.writeFileSync(f.file, "{broken json");
  assert.throws(() => f.store.ensure("taskbar"), /not valid JSON/);
  assert.equal(f.store.hasPending(), true);
  const result = f.store.restore();
  assert.equal(result.ok, false);
  assert.deepEqual(result.failed, ["recovery-file"]);
  assert.equal(fs.readFileSync(f.file, "utf8"), "{broken json");
  assert.deepEqual(f.calls, []);
});

test("restoring with no pending snapshot is a no-op", (t) => {
  const f = fixture(t);
  assert.deepEqual(f.store.restore(), { ok: true, restored: [], failed: [] });
});
