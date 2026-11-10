#!/usr/bin/env node
// Same thing the panel's "Bật" button does, for people who prefer a terminal.
//   node scripts/install-wake-hook.mjs [--remove] [--dry-run] [--file <settings.json>]
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { installHook, removeHook, inspectHook, defaultSettingsFile } from "../server/wake-install.js";

const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const fileIdx = args.indexOf("--file");
const file = fileIdx >= 0 ? args[fileIdx + 1] : defaultSettingsFile();
const hookPath = join(dirname(fileURLToPath(import.meta.url)), "..", "server", "wake-hook.js");

try {
  const r = flag("--remove") ? removeHook({ file, dryRun: flag("--dry-run") }) : installHook({ file, hookPath, dryRun: flag("--dry-run") });
  console.log(flag("--dry-run") ? "Dry run, nothing written." : r.changed ? "Updated " + file : "No change needed in " + file);
  if (r.backup) console.log("Backup of the previous file: " + r.backup);
  if (flag("--dry-run")) console.log(JSON.stringify(r.result.hooks || {}, null, 2));
  const s = inspectHook(file);
  console.log("Installed:", s.installed ? "yes" : s.partial ? "partly" : "no");
  if (s.installed) console.log("Sessions that were already open need to be reopened for the hooks to apply.");
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
