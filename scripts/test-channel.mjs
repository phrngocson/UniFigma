#!/usr/bin/env node
// Channel contract: the MCP server declares claude/channel, carries instructions,
// and pushes notifications/claude/channel with { content, meta }.
// Also covers the session/channel detection helpers.
// Run: node scripts/test-channel.mjs
import net from "node:net";
import http from "node:http";
import { mkdtempSync, rmSync, readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

import { detectChannelMode, readSessionRegistry } from "../server/claude-session.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, "..", "server", "cli.js");
let passed = 0, failed = 0;
const assert = (label, ok, detail = "") => {
  if (ok) { console.log("  ✓", label); passed++; } else { console.error("  ✗", label, detail ? "— " + detail : ""); failed++; }
};
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const freePort = () => new Promise(r => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });

console.log("\n# Detection helpers");
const FLAG = "claude.exe --verbose --dangerously-load-development-channels server:unifigma --model x";
assert("dev-channel flag naming our server -> on", detectChannelMode(FLAG, {}).enabled === true);
assert("flag naming another server -> off", detectChannelMode("claude.exe --dangerously-load-development-channels server:other", {}).enabled === false);
assert("allowlisted --channels for a plugin does not count -> off", detectChannelMode("claude.exe --channels plugin:telegram@x", {}).enabled === false);
assert("plain launch -> off", detectChannelMode("claude.exe --resume abc", {}).enabled === false);
assert("unknown cmdline -> off, source unknown", JSON.stringify(detectChannelMode(null, {})) === JSON.stringify({ enabled: false, source: "unknown" }));
assert("UNIFIGMA_CHANNEL=on forces on", detectChannelMode("claude.exe", { UNIFIGMA_CHANNEL: "on" }).enabled === true);
assert("UNIFIGMA_CHANNEL=off forces off", detectChannelMode(FLAG, { UNIFIGMA_CHANNEL: "off" }).enabled === false);

const fakeHome = mkdtempSync(join(tmpdir(), "fmcp-home-"));
mkdirSync(join(fakeHome, ".claude", "sessions"), { recursive: true });
writeFileSync(join(fakeHome, ".claude", "sessions", "4242.json"), JSON.stringify({ pid: 4242, sessionId: "sess-1", cwd: "D:\\x", name: "Thu nghiem", status: "idle", updatedAt: 5, entrypoint: "cli", messagingSocketPath: "SECRET" }));
const reg = readSessionRegistry({ ppid: 4242, home: fakeHome });
assert("registry read: id, name, status", reg && reg.sessionId === "sess-1" && reg.name === "Thu nghiem" && reg.status === "idle");
assert("registry read leaks no socket path", reg && !("messagingSocketPath" in reg));
assert("missing registry file -> null", readSessionRegistry({ ppid: 999999, home: fakeHome }) === null);
writeFileSync(join(fakeHome, ".claude", "sessions", "7.json"), "{not json");
assert("corrupt registry file -> null, no throw", readSessionRegistry({ ppid: 7, home: fakeHome }) === null);
rmSync(fakeHome, { recursive: true, force: true });

console.log("\n# Server contract (real MCP process)");
const home = mkdtempSync(join(tmpdir(), "fmcp-ch-"));
const port = await freePort();
const env = { ...process.env, UNIFIGMA_HOME: home, UNIFIGMA_PORT: String(port) };
const transport = new StdioClientTransport({ command: process.execPath, args: [CLI], env, stderr: "pipe" });
const client = new Client({ name: "channel-probe", version: "1" }, { capabilities: {} });
const received = [];
const ChannelNotification = z.object({
  method: z.literal("notifications/claude/channel"),
  params: z.object({ content: z.string(), meta: z.record(z.string(), z.string()).optional() }).passthrough(),
});
client.setNotificationHandler(ChannelNotification, (n) => { received.push(n.params); });
try {
  await client.connect(transport);
  const caps = client.getServerCapabilities();
  assert("declares experimental['claude/channel']", caps && caps.experimental && caps.experimental["claude/channel"] !== undefined, JSON.stringify(caps));
  assert("still exposes tools", !!(caps && caps.tools));
  assert("instructions mention the channel source", /unifigma/.test(client.getInstructions() || ""));
  const r = await client.callTool({ name: "figma_channel_test", arguments: { text: "xin chao" } });
  await sleep(300);
  assert("tool reports it sent the notification", !r.isError && /Sent notifications\/claude\/channel/.test(r.content[0].text), JSON.stringify(r.content));
  assert("notification delivered with content", received.length === 1 && received[0].content === "xin chao", JSON.stringify(received));
  assert("meta keys are letters/digits/underscore only", received[0] && Object.keys(received[0].meta || {}).every(k => /^[A-Za-z0-9_]+$/.test(k)), JSON.stringify(received[0]));
  const st = await client.callTool({ name: "figma_status", arguments: {} });
  const status = JSON.parse(st.content[0].text);
  assert("figma_status reports the claude block", status.claude && "channel" in status.claude && "ppid" in status.claude, st.content[0].text.slice(0, 200));
} finally {
  await client.close().catch(() => {});
  try {
    const info = JSON.parse(readFileSync(join(home, "hub.json"), "utf8"));
    await new Promise(r => { const q = http.request({ hostname: "127.0.0.1", port: info.port, path: "/shutdown?force=1", method: "POST", headers: { "x-hub-token": info.token } }, res => { res.resume(); r(); }); q.on("error", r); q.end(); });
  } catch { /* hub never started */ }
  await sleep(200);
  try { rmSync(home, { recursive: true, force: true }); } catch { /* ignore */ }
}

console.log(`\n${passed + failed} tests: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
