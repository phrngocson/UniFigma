#!/usr/bin/env node
// Round-trip benchmark for the transport layer (no Figma): MCP client -> bridge -> instant fake plugin.
// Compares the legacy long-poll bridge with the WebSocket hub so a transport change is judged on numbers.
// Run: node scripts/bench-roundtrip.mjs [ops=300]
import http from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const N = parseInt(process.argv[2] || "300", 10);
const pct = (arr, p) => { const s = [...arr].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(s.length * p))]; };
const report = (label, times, wallMs) =>
  console.log(`${label.padEnd(34)} p50 ${pct(times, 0.5).toFixed(1)}ms  p95 ${pct(times, 0.95).toFixed(1)}ms  max ${Math.max(...times).toFixed(1)}ms  |  ${(times.length / (wallMs / 1000)).toFixed(0)} ops/s`);

async function timeSequential(send) {
  const t = [], t0 = performance.now();
  for (let i = 0; i < N; i++) { const s = performance.now(); await send(i); t.push(performance.now() - s); }
  return [t, performance.now() - t0];
}
async function timeParallel(send, width) {
  const t = [], t0 = performance.now();
  for (let i = 0; i < N; i += width) {
    await Promise.all(Array.from({ length: Math.min(width, N - i) }, async (_, k) => { const s = performance.now(); await send(i + k); t.push(performance.now() - s); }));
  }
  return [t, performance.now() - t0];
}

// ── legacy long-poll bridge ────────────────────────────────────────────────
async function legacy() {
  process.env.UNIFIGMA_PORT = "38495";
  const { BridgeServer } = await import("../server/bridge-server.js");
  const bridge = await new BridgeServer().start();
  const port = bridge.port;
  let running = true;
  // A plugin the way ui.html used to behave: poll, run, POST the answer, sleep 300 ms between polls.
  (async () => {
    while (running) {
      const body = await new Promise(r => http.get(`http://127.0.0.1:${port}/poll`, res => { let d = ""; res.on("data", c => d += c); res.on("end", () => r(JSON.parse(d))); }).on("error", () => r({ requests: [] })));
      for (const req of body.requests) {
        const raw = JSON.stringify({ id: req.id, success: true, data: { ok: 1 } });
        await new Promise(r => { const q = http.request({ hostname: "127.0.0.1", port, path: "/response", method: "POST", headers: { "Content-Length": Buffer.byteLength(raw) } }, res => { res.resume(); r(); }); q.end(raw); });
      }
      await new Promise(r => setTimeout(r, 300));
    }
  })();
  await new Promise(r => setTimeout(r, 100));
  const send = () => bridge.sendOperation("query", {});
  const [t, w] = await timeSequential(send);
  report("legacy long-poll, sequential", t, w);
  const [t2, w2] = await timeParallel(send, 10);
  report("legacy long-poll, 10 in flight", t2, w2);
  running = false; bridge.stop();
}

// ── hub ────────────────────────────────────────────────────────────────────
async function hubBench() {
  const { startHub } = await import("../server/hub/hub.js");
  const { HubClient } = await import("../server/hub-client.js");
  const { FakePlugin } = await import("./lib/fake-plugin.mjs");
  const home = mkdtempSync(join(tmpdir(), "fmcp-bench-"));
  const hub = await startHub({ port: 0, home, quiet: true, idleExitMs: 0, version: "bench" });
  const plugin = await new FakePlugin({ port: hub.port, sessionId: "b", fileName: "Bench", handler: async () => ({ ok: 1 }) }).connect();
  const client = new HubClient({ home, port: hub.port, version: "bench" });
  await client.connect();
  const send = () => client.sendOperation("query", {});
  const [t, w] = await timeSequential(send);
  report("hub websocket, sequential", t, w);
  const [t2, w2] = await timeParallel(send, 10);
  report("hub websocket, 10 in flight", t2, w2);
  client.close(); plugin.close(); await hub.stop();
  rmSync(home, { recursive: true, force: true });
}

console.log(`Transport round-trip, ${N} ops (fake plugin answers instantly; Figma execution time excluded)\n`);
if (!process.argv.includes("--hub-only")) await legacy();
await hubBench();
process.exit(0);
