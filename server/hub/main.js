#!/usr/bin/env node
// Entry for the background hub process: `node server/hub/main.js`
// (also reachable as `unifigma hub`).
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { startHub } from "./hub.js";
import { configuredPort, hubHome } from "./paths.js";
import { ensureWakeHook } from "../wake-auto.js";

export const PACKAGE_VERSION = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "..", "package.json"), "utf8")
).version;

try {
  const hub = await startHub({
    port: configuredPort(),
    version: PACKAGE_VERSION,
    onIdleExit: () => process.exit(0),
  });
  // Default on: the owner can switch it off in the panel (remembered) or with UNIFIGMA_WAKE=off.
  ensureWakeHook({ home: hubHome(), hookPath: fileURLToPath(new URL("../wake-hook.js", import.meta.url)), log: (m) => process.stderr.write("[hub] " + m + "\n") });
  void hub;
} catch (e) {
  const hint = e && e.code === "EADDRINUSE"
    ? "Port " + configuredPort() + " is held by another process (an old unifigma bridge?). Close it and retry."
    : e.message;
  process.stderr.write("[hub] failed to start: " + hint + "\n");
  process.exit(e && e.code === "EADDRINUSE" ? 3 : 1);
}
