#!/usr/bin/env node
// End-to-end: real MCP stdio processes -> real hub process -> fake plugins.
// Reproduces the original failure (first Claude session closes, bridge dies).
// Run: node scripts/test-mcp-e2e.mjs
import net from "node:net";
import http from "node:http";
import { mkdtempSync, rmSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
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
const freePort = () => new Promise(r => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });

const home = mkdtempSync(join(tmpdir(), "fmcp-e2e-"));
const port = await freePort();
const env = { ...process.env, UNIFIGMA_HOME: home, UNIFIGMA_PORT: String(port) };

async function mcp(name) {
  const transport = new StdioClientTransport({ command: process.execPath, args: [CLI], env, stderr: "pipe" });
  const client = new Client({ name, version: "1" }, { capabilities: {} });
  await client.connect(transport);
  const call = async (tool, args = {}) => {
    const r = await client.callTool({ name: tool, arguments: args });
    const text = (r.content || []).filter(c => c.type === "text").map(c => c.text).join("\n");
    let json = null; try { json = JSON.parse(text); } catch { /* not json */ }
    return { isError: !!r.isError, text, json };
  };
  return { client, call };
}

const handler = (file) => async ({ operation, params, page }) => {
  if (operation === "status") return { file };
  return { file, operation, params, page };
};

try {
  const c1 = await mcp("claude-1");
  await sleep(2500);
  assert("hub starts at launch, before any tool call", existsSync(join(home, "hub.json")));
  const tools = (await c1.client.listTools()).tools.map(t => t.name);
  assert("new tools exposed", ["figma_sessions", "figma_use", "figma_search", "figma_handoff", "figma_vector", "figma_prototype", "figma_export", "figma_import_html", "figma_figjam", "figma_codeconnect"].every(t => tools.includes(t)), tools.join(","));

  let st = await c1.call("figma_status");
  assert("status works with no plugin (hub auto-started)", !st.isError && st.json.pluginConnected === false && st.json.hub.pid !== process.pid, st.text);
  const hubPid = st.json.hub.pid;

  const A = await new FakePlugin({ port, sessionId: "sA", fileName: "Alpha", pages: [{ id: "1:1", name: "Home" }, { id: "1:2", name: "Settings" }], handler: handler("A") }).connect();
  const c2 = await mcp("claude-2");
  const one = await c1.call("figma_read", { operation: "get_viewport" });
  assert("single file: no selection needed", !one.isError && one.json.file === "A", one.text);

  const B = await new FakePlugin({ port, sessionId: "sB", fileName: "Beta", handler: handler("B") }).connect();
  const amb = await c1.call("figma_read", { operation: "get_viewport" });
  assert("two files, nothing chosen -> asks to choose", amb.isError && /figma_use/.test(amb.text), amb.text);

  const sess = await c1.call("figma_sessions");
  assert("figma_sessions lists both files with pages", sess.json.sessions.length === 2 && sess.json.sessions.find(s => s.id === "sA").pages.length === 2);

  await c1.call("figma_use", { session: "Alpha", page: "Settings" });
  await c2.call("figma_use", { session: "Beta" });
  const [r1, r2] = await Promise.all([
    c1.call("figma_read", { operation: "get_viewport" }),
    c2.call("figma_read", { operation: "get_viewport" }),
  ]);
  assert("Claude 1 -> Alpha on page 1:2", r1.json.file === "A" && r1.json.page === "1:2", r1.text);
  assert("Claude 2 -> Beta", r2.json.file === "B", r2.text);

  const hand = await c1.call("figma_handoff", { action: "get_dev_status", nodeId: "1:1" });
  assert("figma_handoff routes a handoff op with id", hand.json.operation === "get_dev_status" && hand.json.params.id === "1:1", hand.text);
  const vec = await c1.call("figma_vector", { action: "draw_shape", shape: "star", outer: 50, points: 5, fill: "#ff0000", name: "S" });
  assert("figma_vector reaches the plugin through the hub as vector_create", vec.json && vec.json.operation === "vector_create" && vec.json.params.network.vertices.length === 10 && vec.json.params.fills === "#ff0000" && vec.json.file === "A", vec.text);
  const vecBad = await c1.call("figma_vector", { action: "draw_shape", shape: "hexagon" });
  assert("figma_vector reports bad input as a tool error", vecBad.isError && /Shapes:/.test(vecBad.text), vecBad.text);
  const pr = await c1.call("figma_prototype", { action: "connect", from: "1:1", to: "2:2", transition: { type: "DISSOLVE", duration: 0.2 } });
  assert("figma_prototype reaches the plugin as proto_connect with a built reaction", pr.json && pr.json.operation === "proto_connect" && pr.json.params.reactions[0].actions[0].destinationId === "2:2" && pr.json.params.reactions[0].actions[0].transition.duration === 0.2, pr.text);
  const prBad = await c1.call("figma_prototype", { action: "connect", from: "1:1", to: "2:2", transition: { type: "DISSOLVE", duration: 200 } });
  assert("figma_prototype rejects a duration in milliseconds before sending", prBad.isError && /seconds/.test(prBad.text), prBad.text);
  const cc = await c1.call("figma_codeconnect", { action: "set", nodeId: "3:3", file: "src/Button.tsx" });
  assert("figma_codeconnect reaches the plugin as cc_set", cc.json && cc.json.operation === "cc_set" && cc.json.params.file === "src/Button.tsx", cc.text);
  const ex = await c1.call("figma_export", { nodeIds: ["1:1"], dir: "../../outside" });
  assert("figma_export refuses to write outside the project", ex.isError && /refusing to write outside/.test(ex.text), ex.text);
  const ih = await c1.call("figma_import_html", {});
  assert("figma_import_html without a source is a tool error", ih.isError && /html .*file .*url/.test(ih.text), ih.text);
  const fj = await c1.call("figma_figjam", { action: "diagram", mermaid: "graph LR; A-->B" });
  assert("figma_figjam sends laid-out nodes as figjam_draw", fj.json && fj.json.operation === "figjam_draw" && fj.json.params.nodes.length === 2 && fj.json.params.edges.length === 1, fj.text);
  const srch = await c2.call("figma_search", { query: "button", types: ["components"] });
  assert("figma_search routes search_design_system", srch.json.operation === "search_design_system" && srch.json.params.query === "button", srch.text);

  // The original bug: close the FIRST session; everything must keep working.
  await c1.client.close();
  await sleep(300);
  const after = await c2.call("figma_read", { operation: "get_viewport" });
  assert("closing the first Claude session does not kill the bridge", !after.isError && after.json.file === "B", after.text);
  st = await c2.call("figma_status");
  assert("same hub process still serving", st.json.hub.pid === hubPid);

  // New session picks the existing hub up and sees the still-connected plugins.
  const c3 = await mcp("claude-3");
  st = await c3.call("figma_status");
  assert("new session reuses hub and sees both files", st.json.hub.pid === hubPid && st.json.sessions.filter(s => s.connected).length === 2, st.text);

  // figma_write sandbox carries session + page
  const w = await c3.call("figma_write", { code: "return await figma.query({ q: 1 });", sessionId: "Alpha", page: "Home" });
  assert("figma_write forwards session and page", /"file": "A"/.test(w.text) && /"page": "1:1"/.test(w.text), w.text);

  await c2.client.close(); await c3.client.close();
  A.close(); B.close();
} finally {
  try {
    const info = JSON.parse(readFileSync(join(home, "hub.json"), "utf8"));
    await new Promise(r => { const q = http.request({ hostname: "127.0.0.1", port: info.port, path: "/shutdown?force=1", method: "POST", headers: { "x-hub-token": info.token } }, res => { res.resume(); r(); }); q.on("error", r); q.end(); });
  } catch { /* hub never started */ }
  await sleep(200);
  try { rmSync(home, { recursive: true, force: true }); } catch { /* ignore */ }
}

console.log(`\n${passed + failed} tests: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
