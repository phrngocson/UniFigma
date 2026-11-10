#!/usr/bin/env node
// Panel chat through a real MCP process (the "Claude session"), in both modes:
//   channel on : panel message arrives as notifications/claude/channel
//   channel off: it waits and rides along with the next figma_* result
// Run: node scripts/test-chat-mcp.mjs
import net from "node:net";
import http from "node:http";
import { mkdtempSync, rmSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

import { FakePlugin } from "./lib/fake-plugin.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, "..", "server", "cli.js");
let passed = 0, failed = 0;
const assert = (label, ok, detail = "") => {
  if (ok) { console.log("  ✓", label); passed++; } else { console.error("  ✗", label, detail ? "— " + detail : ""); failed++; }
};
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms = 4000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (fn()) return true; await sleep(20); } return !!fn(); };
const freePort = () => new Promise(r => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
const Channel = z.object({
  method: z.literal("notifications/claude/channel"),
  params: z.object({ content: z.string(), meta: z.record(z.string(), z.string()).optional() }).passthrough(),
});

async function scenario(title, channel, body) {
  console.log("\n# " + title);
  const home = mkdtempSync(join(tmpdir(), "fmcp-cm-"));
  const port = await freePort();
  const env = { ...process.env, UNIFIGMA_HOME: home, UNIFIGMA_PORT: String(port), UNIFIGMA_CHANNEL: channel };
  const client = new Client({ name: "claude-stand-in", version: "1" }, { capabilities: {} });
  const events = [];
  client.setNotificationHandler(Channel, (n) => events.push(n.params));
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [CLI], env, stderr: "pipe" }));
  await until(() => existsSync(join(home, "hub.json")), 8000);
  const plugin = await new FakePlugin({
    port, sessionId: "sA", fileName: "Alpha", secret: "s".repeat(32),
    pages: [{ id: "1:1", name: "Home" }],
    handler: async ({ operation }) => ({ operation, ok: true }),
  }).connect();
  const call = async (name, args = {}) => {
    const r = await client.callTool({ name, arguments: args });
    return { isError: !!r.isError, texts: (r.content || []).filter(c => c.type === "text").map(c => c.text), raw: r };
  };
  try { await body({ client, plugin, events, call }); }
  finally {
    plugin.close();
    await client.close().catch(() => {});
    try {
      const info = JSON.parse(readFileSync(join(home, "hub.json"), "utf8"));
      await new Promise(r => { const q = http.request({ hostname: "127.0.0.1", port: info.port, path: "/shutdown?force=1", method: "POST", headers: { "x-hub-token": info.token } }, res => { res.resume(); r(); }); q.on("error", r); q.end(); });
    } catch { /* hub never started */ }
    await sleep(200);
    try { rmSync(home, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

await scenario("Channel mode: pushed straight into the session", "on", async ({ plugin, events, call }) => {
  await until(() => plugin.presence && plugin.presence.clients.length === 1 && plugin.presence.clients[0].channel === true, 8000);
  assert("panel sees one Claude session, flagged as channel", plugin.presence.clients[0].channel === true, JSON.stringify(plugin.presence));
  const cid = plugin.chatSend("xin chao tu panel");
  await until(() => events.length === 1);
  assert("notification carries the text", events.length === 1 && events[0].content === "xin chao tu panel", JSON.stringify(events));
  assert("meta names file and page", events[0].meta && events[0].meta.file === "Alpha" && events[0].meta.page === "Home" && /^m\d+$/.test(events[0].meta.msg_id), JSON.stringify(events[0].meta));
  await until(() => plugin.byCid(cid) && plugin.byCid(cid).state === "delivered");
  assert("panel shows 'delivered'", plugin.byCid(cid).state === "delivered", plugin.byCid(cid).state);
  const st = await call("figma_status");
  assert("next tool result is not cluttered with the same message", st.texts.length === 1, JSON.stringify(st.texts.length));
  const r = await call("figma_reply", { text: "Xong, da doi mau nut.", to: plugin.byCid(cid).id });
  assert("figma_reply succeeds", !r.isError && /Posted/.test(r.texts[0]), r.texts.join("|"));
  await until(() => plugin.texts("claude").length === 1);
  assert("reply lands in the panel", plugin.texts("claude")[0] === "Xong, da doi mau nut.");
  assert("original message is answered", plugin.byCid(cid).state === "answered", plugin.byCid(cid).state);
});

await scenario("Fallback mode: rides along with the next figma_* result", "off", async ({ plugin, events, call }) => {
  await until(() => plugin.presence && plugin.presence.clients.length === 1);
  assert("panel sees the session, channel flag off", plugin.presence.clients[0].channel === false);
  const cid = plugin.chatSend("lam giup toi nut dang nhap");
  await until(() => plugin.byCid(cid) && plugin.byCid(cid).state === "inbox");
  assert("held as 'inbox', nothing pushed", plugin.byCid(cid).state === "inbox" && events.length === 0, plugin.byCid(cid).state);
  const first = await call("figma_status");
  assert("next figma_* result carries the message", first.texts.length === 2 && /New message from the Figma panel/.test(first.texts[1]) && /lam giup toi nut dang nhap/.test(first.texts[1]), JSON.stringify(first.texts).slice(0, 200));
  assert("it names the file", /Alpha/.test(first.texts[1]));
  await until(() => plugin.byCid(cid).state === "read");
  assert("panel shows 'read' once Claude has seen it", plugin.byCid(cid).state === "read", plugin.byCid(cid).state);
  const second = await call("figma_status");
  assert("shown only once", second.texts.length === 1);
  const inbox = await call("figma_inbox");
  assert("figma_inbox: nothing waiting", /No new messages/.test(inbox.texts[0]));
  const cid2 = plugin.chatSend("tin thu hai");
  await until(() => plugin.byCid(cid2) && plugin.byCid(cid2).state === "inbox");
  const pulled = await call("figma_inbox");
  assert("figma_inbox returns the waiting message", /tin thu hai/.test(pulled.texts[0]), pulled.texts[0]);
  await until(() => plugin.byCid(cid2).state === "read");
  const reply = await call("figma_reply", { text: "ok" });
  await until(() => plugin.states.get(plugin.byCid(cid2).id) === "answered");
  assert("reply without 'to' answers the open messages", plugin.byCid(cid2).state === "answered" && plugin.byCid(cid).state === "answered", plugin.byCid(cid2).state);
  void reply;
});

await scenario("figma_reply with no panel conversation", "off", async ({ plugin, call }) => {
  await until(() => plugin.presence);
  const r = await call("figma_reply", { text: "hello?" });
  assert("works as long as a panel is attached (posts a message from Claude)", !r.isError, r.texts.join("|"));
  await until(() => plugin.texts("claude").length === 1);
  assert("panel receives an unprompted Claude message", plugin.texts("claude")[0] === "hello?");
  const bad = await call("figma_reply", { text: "   " });
  assert("empty reply refused", bad.isError === true, bad.texts.join("|"));
});

console.log(`\n${passed + failed} tests: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
