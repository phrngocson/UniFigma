#!/usr/bin/env node
// Runs as a Claude Code hook (SessionStart and Stop, async + asyncRewake). It sits quietly until the
// hub has a panel message for THIS Claude session, then prints it to stderr and exits with code 2,
// which wakes the session with the text as a system reminder, even if the session is idle.
// Anything else (no hub, no unifigma in this session, replaced by a newer copy) exits 0 silently,
// so installing the hook is harmless for sessions that do not use Figma.
import { readFileSync } from "node:fs";
import WebSocket from "ws";

import { hubHome, hubInfoPath } from "./hub/paths.js";

const quit = (code = 0) => process.exit(code);

function readStdin(ms = 400) {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) return resolve("");
    let data = "";
    const t = setTimeout(() => resolve(data), ms);
    process.stdin.on("data", (c) => { data += c; });
    process.stdin.on("end", () => { clearTimeout(t); resolve(data); });
    process.stdin.on("error", () => { clearTimeout(t); resolve(data); });
    process.stdin.resume();
  });
}

let sessionId = process.env.CLAUDE_CODE_SESSION_ID || "";
try { const j = JSON.parse(await readStdin()); if (j && typeof j.session_id === "string") sessionId = j.session_id; } catch { /* no stdin payload */ }
if (!sessionId) quit(0);

let info;
try { info = JSON.parse(readFileSync(hubInfoPath(hubHome()), "utf8")); } catch { quit(0); }
if (!info || !info.port || !info.token) quit(0);

const ws = new WebSocket(`ws://127.0.0.1:${info.port}/wake?token=${info.token}`, { handshakeTimeout: 2000 });
ws.on("open", () => ws.send(JSON.stringify({ t: "wait", sessionId })));
ws.on("message", (raw) => {
  let m; try { m = JSON.parse(raw); } catch { return; }
  if (m.t === "wake" && typeof m.text === "string") { process.stderr.write(m.text + "\n", () => quit(2)); return; }
  if (m.t === "none" || m.t === "replaced" || m.t === "gone") quit(0);
});
ws.on("close", () => quit(0));
ws.on("error", () => quit(0));
setTimeout(() => quit(0), 12 * 60 * 60 * 1000).unref?.();   // never linger for days if the session was killed
