// Which Claude Code session spawned this MCP process, and was it started with
// Channels enabled for this server? Both answers are best effort:
//  - ~/.claude/sessions/<parentPid>.json is an undocumented internal registry
//    (sessionId, name, cwd, busy/idle). If it changes or vanishes we lose the
//    session name and the busy/idle dot, nothing else.
//  - Channel mode is read from the parent's command line (the documented flag is
//    --dangerously-load-development-channels server:<name>) and can be forced
//    with UNIFIGMA_CHANNEL=on|off.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";

import { readEnv } from "./env.js";

export const SERVER_NAME = readEnv("SERVER_NAME") || "unifigma";
// The name this server went by before the rename: a session started with the old config key is still ours.
const LEGACY_SERVER_NAME = "figma-ui-mcp";

export function readSessionRegistry({ ppid = process.ppid, home = homedir() } = {}) {
  try {
    const raw = JSON.parse(readFileSync(join(home, ".claude", "sessions", ppid + ".json"), "utf8"));
    if (!raw || typeof raw.sessionId !== "string") return null;
    return {
      sessionId: raw.sessionId,
      name: typeof raw.name === "string" && raw.name ? raw.name : null,
      cwd: raw.cwd || null,
      status: raw.status === "busy" || raw.status === "idle" ? raw.status : null,
      updatedAt: raw.updatedAt || null,
      entrypoint: raw.entrypoint || null,
    };
  } catch { return null; }
}

// Command line of the parent process, or null. Never throws, never hangs.
export function parentCommandLine(ppid = process.ppid, timeoutMs = 3000) {
  return new Promise((resolve) => {
    const done = (err, out) => resolve(err || !out ? null : String(out).trim() || null);
    if (process.platform === "win32") {
      execFile("powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", `(Get-CimInstance Win32_Process -Filter 'ProcessId=${Number(ppid)}').CommandLine`],
        { timeout: timeoutMs, windowsHide: true }, done);
    } else {
      execFile("ps", ["-o", "args=", "-p", String(Number(ppid))], { timeout: timeoutMs }, done);
    }
  });
}

// Is this server loaded as a development channel in the parent session?
export function detectChannelMode(cmdline, env = process.env, name = SERVER_NAME) {
  const forced = String(readEnv("CHANNEL", env) || "").toLowerCase();
  if (forced === "on" || forced === "off") return { enabled: forced === "on", source: "env" };
  if (!cmdline) return { enabled: false, source: "unknown" };
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const names = Array.from(new Set([name, "unifigma", LEGACY_SERVER_NAME])).map(esc).join("|");
  const dev = new RegExp("--dangerously-load-development-channels(?:=|\\s+)(?:\\S+\\s+)*?server:(?:" + names + ")(?:\\s|$)");
  if (dev.test(cmdline)) return { enabled: true, source: "cmdline" };
  return { enabled: false, source: "cmdline" };
}

export async function getClaudeInfo({ ppid = process.ppid, env = process.env, home } = {}) {
  const registry = readSessionRegistry({ ppid, home });
  const envId = env.CLAUDE_CODE_SESSION_ID || null;
  const cmdline = await parentCommandLine(ppid);
  return {
    ppid,
    sessionId: envId || (registry && registry.sessionId) || null,
    sessionIdSource: envId ? "env" : registry ? "registry" : "none",
    envMatchesRegistry: envId && registry ? envId === registry.sessionId : null,
    name: registry ? registry.name : null,
    cwd: registry ? registry.cwd : null,
    status: registry ? registry.status : null,
    entrypoint: registry ? registry.entrypoint : null,
    channel: detectChannelMode(cmdline, env),
  };
}

// Cheap, repeatable read used for the busy/idle dot.
export function readPresence(opts) {
  const r = readSessionRegistry(opts);
  return r ? { status: r.status, name: r.name, updatedAt: r.updatedAt } : { status: null, name: null, updatedAt: null };
}
