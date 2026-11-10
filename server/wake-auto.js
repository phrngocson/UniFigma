// Default-on wake hook. The hub process (not the test harness) calls this once at start: if the hooks are not
// installed and the owner never switched them off, install them (backup first, refuses broken JSON).
// Switching off in the panel writes <home>/wake-optout.json; switching on removes it. UNIFIGMA_WAKE=off disables
// the automatic install entirely.
import { existsSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { readEnv } from "./env.js";
import { inspectHook, installHook, defaultSettingsFile } from "./wake-install.js";

export const optOutFile = (home) => join(home, "wake-optout.json");
export const setOptOut = (home, on) => { try { if (on) writeFileSync(optOutFile(home), JSON.stringify({ at: Date.now() })); else rmSync(optOutFile(home), { force: true }); } catch { /* best effort */ } };

export function ensureWakeHook({ home, hookPath, settingsFile = defaultSettingsFile(), env = process.env, log = () => {} }) {
  if (String(readEnv("WAKE", env) || "").toLowerCase() === "off") return { action: "disabled-by-env" };
  if (existsSync(optOutFile(home))) return { action: "opted-out" };
  const s = inspectHook(settingsFile);
  if (s.error) { log("wake hook not installed: " + s.error); return { action: "skipped", error: s.error }; }
  if (s.installed) return { action: "already" };
  try {
    const r = installHook({ file: settingsFile, hookPath });
    log("wake hook installed in " + settingsFile + (r.backup ? " (backup " + r.backup + ")" : ""));
    return { action: "installed", backup: r.backup };
  } catch (e) { log("wake hook not installed: " + e.message); return { action: "skipped", error: e.message }; }
}
