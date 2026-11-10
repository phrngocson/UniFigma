// Where the hub records itself so MCP processes can find (or replace) it, and where UniFigma keeps
// its data (chat history, trust, wake state). Before the rename the folder was named figma-ui-mcp;
// its data is copied (never moved) into the new folder the first time.
import { homedir } from "node:os";
import { join } from "node:path";
import { mkdirSync, existsSync, cpSync, writeFileSync } from "node:fs";

import { readEnv } from "../env.js";

export const HUB_PROTOCOL = 5;
export const DEFAULT_PORT = 38451;

const under = (dirName, dotName) =>
  process.platform === "win32" && process.env.LOCALAPPDATA
    ? join(process.env.LOCALAPPDATA, dirName)
    : join(homedir(), dotName);

export const defaultHome = () => under("UniFigma", ".unifigma");
export const legacyHome = () => under("figma-ui-mcp", ".figma-ui-mcp");

// Copy what the old folder holds, unless the new folder already has its own. Never touches the old
// folder, never copies hub.json (a stale pid/token would point at a dead hub).
export function migrateLegacyHome(base = defaultHome(), legacy = legacyHome()) {
  const marker = join(base, "migrated.json");
  if (existsSync(marker) || !existsSync(legacy)) return { migrated: false, copied: [] };
  mkdirSync(base, { recursive: true });
  const copied = [];
  for (const name of ["chat", "trust.json", "wake.json"]) {
    const from = join(legacy, name), to = join(base, name);
    if (existsSync(from) && !existsSync(to)) { cpSync(from, to, { recursive: true }); copied.push(name); }
  }
  writeFileSync(marker, JSON.stringify({ from: legacy, at: new Date().toISOString(), copied }));
  return { migrated: true, copied };
}

export function hubHome() {
  const forced = readEnv("HOME");
  if (forced) { mkdirSync(forced, { recursive: true }); return forced; }
  const base = defaultHome();
  mkdirSync(base, { recursive: true });
  try { migrateLegacyHome(base); } catch { /* a courtesy: never block startup over it */ }
  return base;
}

export function hubInfoPath(home = hubHome()) {
  return join(home, "hub.json");
}

export function configuredPort() {
  const p = parseInt(readEnv("PORT") || "", 10);
  return Number.isInteger(p) && p > 0 && p < 65536 ? p : DEFAULT_PORT;
}
