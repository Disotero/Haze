"use strict";

const fs = require("node:fs");
const path = require("node:path");
const GROUPS = new Set(["taskbar", "desktopIcons", "dnd"]);
const isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

function createSystemStateStore({ file, capture, restore, log = () => {} }) {
  if (typeof file !== "string" || !file) throw new Error("A state-file path is required");
  if (typeof capture !== "function" || typeof restore !== "function") throw new Error("capture and restore callbacks are required");
  let cached = null;

  function read() {
    let raw;
    try {
      raw = fs.readFileSync(file, "utf8");
    } catch (error) {
      if (error.code === "ENOENT") return { version: 1, groups: {} };
      throw error;
    }
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      throw new Error(`Windows recovery file is not valid JSON: ${error.message}`, { cause: error });
    }
    if (!isRecord(parsed) || parsed.version !== 1 || !isRecord(parsed.groups)) {
      throw new Error("Windows recovery file has an unsupported shape or version");
    }
    for (const group of Object.keys(parsed.groups)) {
      if (!GROUPS.has(group) || !isRecord(parsed.groups[group])) throw new Error(`Invalid recovery group: ${group}`);
    }
    return parsed;
  }

  function current() {
    if (!cached) cached = read();
    return cached;
  }

  function persist(state) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temp = `${file}.tmp`;
    const fd = fs.openSync(temp, "w");
    try {
      fs.writeFileSync(fd, JSON.stringify(state, null, 2), "utf8");
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(temp, file);
  }

  function saveRemaining(groups, original) {
    if (Object.keys(groups).length) {
      const next = { version: 1, groups };
      try {
        persist(next);
        cached = next;
        return { ok: true, pending: Object.keys(groups), failed: [] };
      } catch (error) {
        log("could not update recovery file after partial restoration", error);
        cached = original;
        return { ok: false, pending: Object.keys(original.groups), failed: Object.keys(original.groups) };
      }
    }
    try {
      fs.rmSync(file, { force: true });
      cached = { version: 1, groups: {} };
      return { ok: true, pending: [], failed: [] };
    } catch (error) {
      log("could not remove completed recovery file", error);
      cached = original;
      return { ok: false, pending: Object.keys(original.groups), failed: Object.keys(original.groups) };
    }
  }

  function restoreGroup(group) {
    if (!GROUPS.has(group)) throw new Error(`Unknown Windows state group: ${group}`);
    const saved = current();
    if (!Object.hasOwn(saved.groups, group)) {
      return { ok: true, restored: [], failed: [], pending: Object.keys(saved.groups) };
    }
    try {
      const result = restore(group, saved.groups[group]);
      if (result === false) throw new Error("restore adapter returned false");
    } catch (error) {
      log(`restore of ${group} failed; saved state retained for the next launch`, error);
      return { ok: false, restored: [], failed: [group], pending: Object.keys(saved.groups) };
    }
    const remaining = { ...saved.groups };
    delete remaining[group];
    const result = saveRemaining(remaining, saved);
    return result.ok
      ? { ok: true, restored: [group], failed: [], pending: result.pending }
      : { ...result, restored: [] };
  }

  function ensure(group) {
    if (!GROUPS.has(group)) throw new Error(`Unknown Windows state group: ${group}`);
    const saved = current();
    if (Object.hasOwn(saved.groups, group)) return true;
    const value = capture(group);
    if (!isRecord(value)) throw new Error(`Capture for ${group} did not return an object`);
    const next = { version: 1, groups: { ...saved.groups, [group]: value } };
    JSON.stringify(next);
    persist(next);
    cached = next;
    return true;
  }

  function restoreAll() {
    let saved;
    try {
      saved = current();
    } catch (error) {
      log("could not read recovery file; it was left untouched", error);
      return { ok: false, restored: [], failed: ["recovery-file"] };
    }
    const restored = [];
    for (const group of Object.keys(saved.groups)) {
      const result = restoreGroup(group);
      if (result.ok) restored.push(...result.restored);
    }
    let remaining;
    try {
      remaining = Object.keys(current().groups);
    } catch {
      remaining = ["recovery-file"];
    }
    return { ok: remaining.length === 0, restored, failed: remaining };
  }

  function hasPending() {
    if (fs.existsSync(file)) return true;
    return Object.keys(current().groups).length > 0;
  }

  return { ensure, restore: restoreAll, restoreGroup, hasPending };
}

module.exports = { createSystemStateStore, GROUPS };
