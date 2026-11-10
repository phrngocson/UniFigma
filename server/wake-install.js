// Adds (or removes) the two hooks that let a panel message wake an idle Claude session:
//   SessionStart and Stop, each running server/wake-hook.js in the background with asyncRewake.
// Edits ~/.claude/settings.json in place: keeps every other key, writes a timestamped backup first,
// refuses to touch a file that is not valid JSON, and is idempotent. Entries are recognised by MARK.
import { existsSync, readFileSync, writeFileSync, copyFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const MARK = "unifigma-wake";
export const LEGACY_MARKS = ["figma-ui-mcp-wake"];          // hooks installed before the rename keep working and are upgraded in place
export const EVENTS = ["SessionStart", "Stop"];

export const defaultSettingsFile = (home = homedir()) => join(home, ".claude", "settings.json");

export function hookCommand(hookPath) {
  return `node "${String(hookPath).replace(/\\/g, "/")}" --${MARK}`;
}

function readSettings(file) {
  if (!existsSync(file)) return { obj: {}, existed: false };
  const raw = readFileSync(file, "utf8").replace(/^﻿/, "");
  if (!raw.trim()) return { obj: {}, existed: true };
  try {
    const obj = JSON.parse(raw);
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) throw new Error("not an object");
    return { obj, existed: true };
  } catch (e) {
    throw new Error(`${file} is not valid JSON (${e.message}); left untouched.`);
  }
}

const isOurs = (h) => h && typeof h.command === "string" && [MARK, ...LEGACY_MARKS].some(m => h.command.includes("--" + m));
const entryHasOurs = (entry) => entry && Array.isArray(entry.hooks) && entry.hooks.some(isOurs);

export function inspectHook(file = defaultSettingsFile()) {
  try {
    const { obj } = readSettings(file);
    const hooks = (obj.hooks && typeof obj.hooks === "object") ? obj.hooks : {};
    const present = EVENTS.filter(ev => Array.isArray(hooks[ev]) && hooks[ev].some(entryHasOurs));
    return { installed: present.length === EVENTS.length, partial: present.length > 0 && present.length < EVENTS.length, events: present, file };
  } catch (e) {
    return { installed: false, partial: false, events: [], file, error: e.message };
  }
}

function write(file, obj, existed) {
  let backup = null;
  if (existed) {
    backup = `${file}.figma-backup-${new Date().toISOString().replace(/[:.]/g, "-")}`;
    copyFileSync(file, backup);
  } else mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(obj, null, 2) + "\n");
  return backup;
}

export function installHook({ file = defaultSettingsFile(), hookPath, dryRun = false }) {
  if (!hookPath) throw new Error("hookPath is required");
  const { obj, existed } = readSettings(file);
  const before = JSON.stringify(obj);
  obj.hooks = (obj.hooks && typeof obj.hooks === "object" && !Array.isArray(obj.hooks)) ? obj.hooks : {};
  const command = hookCommand(hookPath);
  for (const ev of EVENTS) {
    if (!Array.isArray(obj.hooks[ev])) obj.hooks[ev] = [];
    if (!obj.hooks[ev].some(entryHasOurs)) {
      obj.hooks[ev].push({ hooks: [{ type: "command", command, async: true, asyncRewake: true }] });
    } else {
      // Already there: keep it pointing at the current script.
      for (const entry of obj.hooks[ev]) if (entryHasOurs(entry)) for (const h of entry.hooks) if (isOurs(h)) { h.command = command; h.async = true; h.asyncRewake = true; }
    }
  }
  const changed = JSON.stringify(obj) !== before;
  if (dryRun) return { changed, backup: null, result: obj, file };
  const backup = changed ? write(file, obj, existed) : null;
  return { changed, backup, result: obj, file };
}

export function removeHook({ file = defaultSettingsFile(), dryRun = false } = {}) {
  const { obj, existed } = readSettings(file);
  if (!existed || !obj.hooks) return { changed: false, backup: null, result: obj, file };
  const before = JSON.stringify(obj);
  for (const ev of EVENTS) {
    if (!Array.isArray(obj.hooks[ev])) continue;
    obj.hooks[ev] = obj.hooks[ev]
      .map(entry => (entryHasOurs(entry) ? { ...entry, hooks: entry.hooks.filter(h => !isOurs(h)) } : entry))
      .filter(entry => !(entry && Array.isArray(entry.hooks) && entry.hooks.length === 0));
    if (obj.hooks[ev].length === 0) delete obj.hooks[ev];
  }
  if (Object.keys(obj.hooks).length === 0) delete obj.hooks;
  const changed = JSON.stringify(obj) !== before;
  if (dryRun) return { changed, backup: null, result: obj, file };
  const backup = changed ? write(file, obj, existed) : null;
  return { changed, backup, result: obj, file };
}
