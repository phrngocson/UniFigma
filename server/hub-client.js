// Thin client the MCP (stdio) process uses to talk to the hub. It finds the hub
// through hub.json, starts one if none is running, replaces an outdated one,
// and reconnects on its own. Requests in flight survive a reconnect because the
// hub keys their results by clientId.
import http from "node:http";
import crypto from "node:crypto";
import { readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import WebSocket from "ws";

import { HUB_PROTOCOL, hubHome, hubInfoPath, configuredPort, legacyHome as defaultLegacyHome } from "./hub/paths.js";
import { readEnv } from "./env.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function httpJson(port, path, { method = "GET", headers = {}, timeout = 1500 } = {}) {
  return new Promise((resolve) => {
    const req = http.request({ hostname: "127.0.0.1", port, path, method, headers, timeout }, (res) => {
      let d = ""; res.on("data", c => d += c);
      res.on("end", () => { try { resolve({ status: res.statusCode, body: JSON.parse(d || "{}") }); } catch { resolve({ status: res.statusCode, body: null }); } });
    });
    req.on("error", () => resolve(null));
    req.on("timeout", () => { req.destroy(); resolve(null); });
    req.end();
  });
}

function readInfo(home) {
  try { return JSON.parse(readFileSync(hubInfoPath(home), "utf8")); } catch { return null; }
}

export class HubClient {
  constructor({ version, label, home, port, spawnHub, legacyHome } = {}) {
    this.version = version || "0.0.0";
    this.label = label || ("mcp-" + process.pid);
    this.home = home || hubHome();
    // Hub of the pre-UniFigma name (figma-ui-mcp). Only looked for when running with the default
    // data folder; a custom folder (tests, UNIFIGMA_HOME) is its own world.
    this.legacyHome = legacyHome !== undefined ? legacyHome : (home || readEnv("HOME") ? null : defaultLegacyHome());
    this.port = port || configuredPort();
    this.clientId = crypto.randomUUID();
    this.ws = null;
    this.rid = 0;
    this.waiting = new Map();      // rid -> { resolve, reject, timer }
    this.ready = null;             // Promise while connecting
    this.closed = false;
    this.lastError = null;
    this.onDrop = null;            // (ids) => void: messages already delivered another way
    this.onChat = null;            // (message) => void, set by the MCP server
    this.info = null;              // who we are (Claude session name, cwd, channel mode...); resent on reconnect
    this.spawnHub = spawnHub || ((env) => HubClient.defaultSpawn(env));
  }

  static defaultSpawn(env) {
    const child = spawn(process.execPath, [join(HERE, "hub", "main.js")], {
      detached: true, stdio: "ignore", windowsHide: true, env: { ...process.env, ...env },
    });
    child.unref();
  }

  // Make sure a hub of our version is up; returns its info.
  async ensureHub() {
    const env = { UNIFIGMA_HOME: this.home, UNIFIGMA_PORT: String(this.port) };
    await this.#retireLegacyHub();
    for (let attempt = 0; attempt < 3; attempt++) {
      const info = readInfo(this.home);
      if (info) {
        const h = await httpJson(info.port, "/health");
        if (h && h.body && h.body.hub && h.body.pid === info.pid) {
          if (h.body.version === this.version && h.body.protocol === HUB_PROTOCOL) return info;
          // Outdated hub: ask it to leave (refused while it has work in flight).
          const r = await httpJson(info.port, "/shutdown", { method: "POST", headers: { "x-hub-token": info.token } });
          if (r && r.status === 409) return info;     // busy — keep using it; protocol mismatch will surface
          await this.#waitDown(info.port);
        }
      }
      // Something old (pre-hub bridge) on the port? Report instead of fighting it.
      const occupant = await httpJson(this.port, "/health");
      if (occupant && occupant.body && !occupant.body.hub) {
        throw new Error("Port " + this.port + " is held by an old unifigma bridge (pre-hub). Close the Claude sessions still running it, then retry.");
      }
      this.spawnHub(env);
      const deadline = Date.now() + 6000;
      let delay = 80;
      while (Date.now() < deadline) {
        await sleep(delay); delay = Math.min(delay * 1.5, 500);
        const fresh = readInfo(this.home);
        if (fresh) {
          const h = await httpJson(fresh.port, "/health");
          if (h && h.body && h.body.hub && h.body.pid === fresh.pid) return fresh;
        }
      }
    }
    throw new Error("Could not start the unifigma hub. Try running it by hand: node " + join(HERE, "hub", "main.js"));
  }

  // A hub started before the rename lives in the old data folder and holds our port. It speaks an
  // older protocol, so ask it to leave (politely: refused while it has work in flight) and take over.
  async #retireLegacyHub() {
    if (!this.legacyHome) return;
    const old = readInfo(this.legacyHome);
    if (!old || !old.port || !old.token) return;
    const h = await httpJson(old.port, "/health");
    if (!h || !h.body || !h.body.hub || h.body.pid !== old.pid) return;       // stale file, nothing alive
    for (let i = 0; i < 8; i++) {
      const r = await httpJson(old.port, "/shutdown", { method: "POST", headers: { "x-hub-token": old.token } });
      if (!r || r.status !== 409) { await this.#waitDown(old.port); return; }
      await sleep(500);                                                         // busy: wait for its operations to finish
    }
    throw new Error("The previous (figma-ui-mcp) hub on port " + old.port + " is still busy with an operation. Wait for it to finish or close that Claude session, then retry.");
  }

  async #waitDown(port) {
    for (let i = 0; i < 30; i++) {
      const h = await httpJson(port, "/health", { timeout: 300 });
      if (!h) return;
      await sleep(100);
    }
  }

  connect() {
    if (this.ready) return this.ready;
    this.ready = (async () => {
      const info = await this.ensureHub();
      await new Promise((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${info.port}/client?token=${info.token}`);
        let settled = false;
        ws.on("open", () => ws.send(JSON.stringify({ t: "hello", clientId: this.clientId, label: this.label })));
        ws.on("message", (raw) => {
          let m; try { m = JSON.parse(raw); } catch { return; }
          if (m.t === "welcome") {
            this.ws = ws; this.hubInfo = info; this.lastError = null;
            if (this.info) ws.send(JSON.stringify({ t: "client.info", ...this.info }));
            if (!settled) { settled = true; resolve(); }
            return;
          }
          if (m.t === "chat.drop") { try { this.onDrop && this.onDrop(m.ids || []); } catch { /* ignore */ } return; }
          if (m.t === "chat") { try { this.onChat && this.onChat(m); } catch { /* handler errors must not kill the socket */ } return; }
          if (m.t === "res") {
            const w = this.waiting.get(m.rid);
            if (!w) return;
            this.waiting.delete(m.rid); clearTimeout(w.timer);
            m.success ? w.resolve(m.data) : w.reject(Object.assign(new Error(m.error || "Hub error"), { code: m.code }));
          }
        });
        ws.on("close", () => {
          if (this.ws === ws) this.ws = null;
          this.ready = null;
          if (!settled) { settled = true; reject(new Error("Hub connection closed")); }
          else if (!this.closed) this.#reconnectLater();
        });
        ws.on("error", (e) => { this.lastError = e.message; });
      });
    })().catch((e) => { this.ready = null; throw e; });
    return this.ready;
  }

  async #reconnectLater() {
    for (let delay = 250; !this.closed; delay = Math.min(delay * 2, 4000)) {
      await sleep(delay + Math.random() * 150);
      try { await this.connect(); return; } catch (e) { this.lastError = e.message; }
    }
  }

  async request(msg, timeoutMs = 130_000) {
    await this.connect();
    return new Promise((resolve, reject) => {
      const rid = ++this.rid;
      const timer = setTimeout(() => { this.waiting.delete(rid); reject(new Error("Hub did not answer in time")); }, timeoutMs);
      this.waiting.set(rid, { resolve, reject, timer });
      try { this.ws.send(JSON.stringify({ ...msg, rid })); }
      catch (e) { this.waiting.delete(rid); clearTimeout(timer); reject(e); }
    });
  }

  // Same shape the old BridgeServer had, so figma-proxy / code-executor are unchanged.
  sendOperation(operation, params = {}, sessionId, page) {
    return this.request({ t: "op", operation, params, session: sessionId, page });
  }
  // ── chat ──────────────────────────────────────────────────────────────────
  #sendRaw(obj) { if (this.ws && this.ws.readyState === 1) { this.ws.send(JSON.stringify(obj)); return true; } return false; }
  setInfo(info) { this.info = info; this.#sendRaw({ t: "client.info", ...info }); }
  sendPresence(p) { this.info = { ...(this.info || {}), ...p }; this.#sendRaw({ t: "client.presence", ...p }); }
  sendTurn(turn) { return this.#sendRaw({ t: "client.turn", ...turn }); }
  ack(file, id, how) { return this.#sendRaw({ t: "chat.ack", file, id, how }); }
  reply(text, { to, file } = {}) { return this.request({ t: "chat.reply", text, to, file }, 15_000); }

  sessions() { return this.request({ t: "sessions" }, 10_000); }
  use(session, page) { return this.request({ t: "use", session, page }, 10_000); }
  status() { return this.request({ t: "status" }, 10_000); }

  close() {
    this.closed = true;
    for (const w of this.waiting.values()) { clearTimeout(w.timer); w.reject(new Error("Client closing")); }
    this.waiting.clear();
    try { this.ws && this.ws.close(); } catch { /* ignore */ }
  }
}
