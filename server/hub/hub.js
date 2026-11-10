// Hub: a long-lived local process that owns the port. Figma plugin windows and
// MCP (Claude) processes both connect to it over WebSocket, so closing one
// Claude session no longer takes the bridge down.
//
//   plugin  ──ws /plugin──►  HUB  ◄──ws /client?token──  MCP process (stdio)
import http from "node:http";
import crypto from "node:crypto";
import { writeFileSync, readFileSync, unlinkSync, existsSync } from "node:fs";
import { WebSocketServer } from "ws";

import { HUB_PROTOCOL, hubHome, hubInfoPath } from "./paths.js";
import { createChat } from "./chat.js";

const OP_TIMEOUTS = {
  screenshot: 90_000, scan_design: 90_000, export_image: 90_000,
  export_svg: 60_000, get_design: 60_000, batch: 90_000, exec: 120_000,
};
const DEFAULT_OP_TIMEOUT = 60_000;

class Session {
  constructor(id) {
    this.id = id;
    this.app = "figma";             // which design/animation tool this adapter drives (figma, later rive)
    this.fileName = "unknown";
    this.pages = [];
    this.currentPageId = null;
    this.ws = null;
    this.pending = new Map();       // opId -> entry
    this.lastSeen = 0;
    this.disconnectedAt = 0;
    this.graceTimer = null;
    this.stats = { ops: 0, avgLatencyMs: 0 };
  }
  get connected() { return !!this.ws && this.ws.readyState === 1; }
}

export async function startHub(opts = {}) {
  const cfg = {
    port: opts.port,
    host: opts.host || "127.0.0.1",
    version: opts.version || "0.0.0",
    home: opts.home || hubHome(),
    writeInfo: opts.writeInfo !== false,
    idleExitMs: opts.idleExitMs ?? 15 * 60_000,
    graceMs: opts.graceMs ?? 60_000,
    pingMs: opts.pingMs ?? 15_000,
    maxQueue: opts.maxQueue ?? 200,
    onIdleExit: opts.onIdleExit || null,
    ipv6: opts.ipv6 !== false,
  };
  const token = opts.token || crypto.randomBytes(24).toString("hex");
  const startedAt = Date.now();

  const sessions = new Map();     // sessionId -> Session
  const opIndex = new Map();      // opId -> Session
  const clients = new Map();      // clientId -> { id, label, ws, binding, outbox:[] , detachedAt }
  const stats = { ops: 0, avgLatencyMs: 0, errors: 0 };
  let opCounter = 0;
  let idleTimer = null;

  const log = (...a) => { if (!opts.quiet) process.stderr.write("[hub] " + a.join(" ") + "\n"); };
  const send = (ws, obj) => { if (ws && ws.readyState === 1) { try { ws.send(JSON.stringify(obj)); return true; } catch { /* closed */ } } return false; };

  const chat = createChat({ home: cfg.home, sessions, clients, send, persist: opts.chatPersist ?? cfg.writeInfo, limits: opts.chatLimits, wakeSettingsFile: opts.wakeSettingsFile, wakeHookPath: opts.wakeHookPath });

  // ── sessions ──────────────────────────────────────────────────────────────
  function getSession(id) {
    let s = sessions.get(id);
    if (!s) { s = new Session(id); sessions.set(id, s); }
    return s;
  }

  function describe(s) {
    return {
      id: s.id, app: s.app, fileName: s.fileName, connected: s.connected,
      doc: s.fileName, scopes: s.pages,          // app-neutral names for the same data (fileName/pages stay for existing clients)
      pages: s.pages, currentPageId: s.currentPageId,
      pending: s.pending.size,
      lastSeenAgoMs: s.lastSeen ? Date.now() - s.lastSeen : null,
      avgLatencyMs: s.stats.avgLatencyMs, ops: s.stats.ops,
      boundClients: [...clients.values()].filter(c => c.binding && c.binding.sessionId === s.id).map(c => c.label),
    };
  }

  function listSessions() { return [...sessions.values()].map(describe); }

  // Resolve a user-supplied session reference: id, exact file name, unique
  // case-insensitive file-name substring, or 1-based index into the list.
  function findSession(ref) {
    if (ref === undefined || ref === null || ref === "") return null;
    const all = [...sessions.values()];
    const exact = sessions.get(String(ref));
    if (exact) return exact;
    const byName = all.filter(s => s.fileName === ref);
    if (byName.length === 1) return byName[0];
    const sub = all.filter(s => s.fileName.toLowerCase().includes(String(ref).toLowerCase()));
    if (sub.length === 1) return sub[0];
    if (/^\d+$/.test(String(ref))) return all[parseInt(ref, 10) - 1] || null;
    return null;
  }

  function resolvePage(session, ref) {
    if (ref === undefined || ref === null || ref === "") return null;
    const byId = session.pages.find(p => p.id === ref);
    if (byId) return byId.id;
    const byName = session.pages.filter(p => p.name === ref);
    if (byName.length === 1) return byName[0].id;
    const sub = session.pages.filter(p => p.name.toLowerCase().includes(String(ref).toLowerCase()));
    if (sub.length === 1) return sub[0].id;
    return String(ref); // let the plugin decide (it may know a page the list lacks)
  }

  function sessionLabel(s) { return `"${s.fileName}" (${s.id})`; }

  // Pick the session an operation should run on. Never silently falls back to a
  // different file once the caller has named or bound one.
  function resolveTarget(client, sessionRef) {
    if (sessionRef) {
      const s = findSession(sessionRef);
      if (!s) return { error: `No Figma file matches session "${sessionRef}". Use figma_sessions to list them.` };
      return { session: s };
    }
    if (client && client.binding) {
      const s = sessions.get(client.binding.sessionId);
      if (!s) return { error: "The file this session was bound to is gone. Call figma_use to pick another." };
      return { session: s, page: client.binding.pageId };
    }
    const live = [...sessions.values()].filter(s => s.connected);
    if (live.length === 1) return { session: live[0] };
    if (live.length === 0) {
      const waiting = [...sessions.values()].filter(s => s.pending.size || s.disconnectedAt);
      if (waiting.length === 1) return { session: waiting[0] };
      return { error: "NOT_CONNECTED" };
    }
    // Several files open and nothing chosen: refuse rather than guess wrong.
    return { error: "AMBIGUOUS", sessions: live };
  }

  // ── operations ────────────────────────────────────────────────────────────
  function finish(entry, ok, payload) {
    clearTimeout(entry.timer);
    const s = opIndex.get(entry.opId);
    if (s) chat.actEnd(s, entry, ok, payload);
    opIndex.delete(entry.opId);
    if (s) s.pending.delete(entry.opId);
    if (ok) {
      const latency = Date.now() - entry.startMs;
      stats.ops++;
      stats.avgLatencyMs = Math.round(stats.avgLatencyMs * 0.9 + latency * 0.1);
      if (s) { s.stats.ops++; s.stats.avgLatencyMs = Math.round(s.stats.avgLatencyMs * 0.9 + latency * 0.1); }
    } else stats.errors++;
    const msg = ok
      ? { t: "res", rid: entry.rid, success: true, data: payload }
      : { t: "res", rid: entry.rid, success: false, error: payload };
    deliverToClient(entry.clientId, msg);
  }

  function deliverToClient(clientId, msg) {
    const c = clients.get(clientId);
    if (!c) return;
    if (!send(c.ws, msg)) c.outbox.push(msg);   // flushed when the client re-attaches
  }

  function dispatch(session, entry) {
    if (!session.connected) return;
    send(session.ws, { t: "op", id: entry.opId, operation: entry.operation, params: entry.params, page: entry.page });
  }

  function acceptOp(client, msg) {
    const target = resolveTarget(client, msg.session);
    if (target.error) {
      let text = target.error;
      if (text === "NOT_CONNECTED") text = "Figma plugin not connected. In Figma Desktop run: Plugins → Development → UniFigma.";
      if (text === "AMBIGUOUS") {
        text = "Several Figma files are connected. Call figma_use { session } first (or pass sessionId):\n" +
          target.sessions.map(s => "  - " + sessionLabel(s)).join("\n");
      }
      return send(client.ws, { t: "res", rid: msg.rid, success: false, error: text, code: target.error });
    }
    const session = target.session;
    chat.noteOp(client, session);
    if (session.pending.size >= cfg.maxQueue) {
      return send(client.ws, { t: "res", rid: msg.rid, success: false, error: "Queue full for " + sessionLabel(session) });
    }
    const opId = Date.now().toString(36) + "-" + (++opCounter).toString(36);
    const timeoutMs = OP_TIMEOUTS[msg.operation] || DEFAULT_OP_TIMEOUT;
    const entry = {
      opId, rid: msg.rid, clientId: client.id, operation: msg.operation, params: msg.params || {},
      page: msg.page ? resolvePage(session, msg.page) : (target.page || null),
      startMs: Date.now(), timer: null,
    };
    entry.timer = setTimeout(() => {
      finish(entry, false, `Operation "${entry.operation}" timed out after ${timeoutMs}ms`);
    }, timeoutMs);
    session.pending.set(opId, entry);
    opIndex.set(opId, session);
    chat.actStart(session, client, entry);
    dispatch(session, entry);
  }

  function failPending(session, reason) {
    for (const entry of [...session.pending.values()]) finish(entry, false, reason);
  }

  // ── plugin sockets ────────────────────────────────────────────────────────
  function onPlugin(ws) {
    let session = null;
    ws.isAlive = true;
    ws.on("pong", () => { ws.isAlive = true; });

    ws.on("message", (raw) => {
      let m; try { m = JSON.parse(raw); } catch { return; }
      if (session) session.lastSeen = Date.now();
      ws.isAlive = true;

      if (m.t === "hello" && typeof m.sessionId === "string") {
        // Identity first: a wrong secret is an impersonation attempt, not a duplicate file.
        const verdict = chat.checkHello(m);
        if (verdict === "bad") {
          send(ws, { t: "reject", reason: "bad-secret" });
          try { ws.close(4003, "bad secret"); } catch { /* ignore */ }
          return;
        }
        const existing = sessions.get(m.sessionId);
        // Same id from a different plugin instance while the first is clearly alive:
        // a duplicated file carries the id along. Make the newcomer pick a new one
        // instead of the two evicting each other forever.
        if (existing && existing.connected && existing.ws !== ws && existing.instance !== m.instance &&
            Date.now() - existing.lastSeen < 8000) {
          send(ws, { t: "conflict", reason: "sessionId in use by another plugin window" });
          try { ws.close(4001, "conflict"); } catch { /* ignore */ }
          return;
        }
        session = getSession(m.sessionId);
        session.instance = m.instance || null;
        if (session.ws && session.ws !== ws) {
          const old = session.ws; session.ws = null;
          try { old.close(4000, "replaced"); } catch { /* ignore */ }
        }
        session.ws = ws;
        session.disconnectedAt = 0;
        clearTimeout(session.graceTimer); session.graceTimer = null;
        session.lastSeen = Date.now();
        applyMeta(session, m);
        send(ws, { t: "welcome", protocol: HUB_PROTOCOL, version: cfg.version, sessions: sessions.size });
        // Re-deliver everything still unanswered; the plugin de-duplicates by id.
        for (const entry of session.pending.values()) dispatch(session, entry);
        chat.attachPlugin(session, verdict);
        log("plugin up", sessionLabel(session), "pending=" + session.pending.size);
        return;
      }
      if (!session) return;
      if (m.t === "hb") { applyMeta(session, m); send(ws, { t: "hb-ack", ts: m.ts }); return; }
      if (m.t === "meta") { applyMeta(session, m); return; }
      if (chat.handlePlugin(session, m)) return;
      if (m.t === "res" && m.id) {
        const entry = session.pending.get(m.id);
        if (!entry) return;   // late or duplicate answer
        m.success ? finish(entry, true, m.data) : finish(entry, false, m.error || "Plugin error");
      }
    });

    ws.on("close", () => {
      if (!session || session.ws !== ws) return;
      session.ws = null;
      session.disconnectedAt = Date.now();
      log("plugin down", sessionLabel(session), "pending=" + session.pending.size);
      // Keep unanswered ops for the grace window so a quick reconnect loses nothing.
      session.graceTimer = setTimeout(() => {
        failPending(session, "Figma plugin disconnected and did not come back within " + Math.round(cfg.graceMs / 1000) + "s");
      }, cfg.graceMs);
    });
    ws.on("error", () => { /* surfaced through close */ });
  }

  function applyMeta(session, m) {
    if (typeof m.app === "string" && /^[a-z][a-z0-9-]{0,23}$/.test(m.app)) session.app = m.app;
    const name = typeof m.fileName === "string" ? m.fileName : (typeof m.doc === "string" ? m.doc : null);   // doc = app-neutral alias of fileName
    if (name !== null) session.fileName = name;
    const scopes = Array.isArray(m.pages) ? m.pages : (Array.isArray(m.scopes) ? m.scopes : null);        // scopes = alias of pages
    if (scopes) session.pages = scopes.map(p => ({ id: String(p.id), name: String(p.name) }));
    if (typeof m.currentPageId === "string") session.currentPageId = m.currentPageId;
  }

  // ── client (MCP) sockets ──────────────────────────────────────────────────
  function onClient(ws) {
    let client = null;
    ws.isAlive = true;
    ws.on("pong", () => { ws.isAlive = true; });

    ws.on("message", (raw) => {
      let m; try { m = JSON.parse(raw); } catch { return; }
      ws.isAlive = true;
      if (m.t === "hello") {
        const id = typeof m.clientId === "string" ? m.clientId : crypto.randomUUID();
        client = clients.get(id);
        if (client) { try { if (client.ws && client.ws !== ws) client.ws.close(4000, "replaced"); } catch { /* ignore */ } client.ws = ws; }
        else { client = { id, label: m.label || id.slice(0, 8), ws, binding: null, outbox: [] }; clients.set(id, client); }
        client.detachedAt = 0;
        resetIdle();
        send(ws, { t: "welcome", protocol: HUB_PROTOCOL, version: cfg.version, hubPid: process.pid });
        for (const out of client.outbox.splice(0)) send(ws, out);
        chat.clientAttached(client);
        return;
      }
      if (!client) return;
      client.lastActive = Date.now();
      if (chat.handleClient(client, m)) return;
      switch (m.t) {
        case "op": acceptOp(client, m); break;
        case "sessions": send(ws, { t: "res", rid: m.rid, success: true, data: { sessions: listSessions(), binding: client.binding } }); break;
        case "use": {
          const s = findSession(m.session);
          if (!s) { send(ws, { t: "res", rid: m.rid, success: false, error: `No Figma file matches "${m.session}".` }); break; }
          const pageId = m.page ? resolvePage(s, m.page) : null;
          client.binding = { sessionId: s.id, pageId };
          send(ws, { t: "res", rid: m.rid, success: true, data: { session: describe(s), pageId } });
          chat.clientAttached(client);
          break;
        }
        case "status": send(ws, { t: "res", rid: m.rid, success: true, data: status(client) }); break;
        case "ping": send(ws, { t: "pong", rid: m.rid }); break;
      }
    });

    ws.on("close", () => {
      if (!client || client.ws !== ws) return;
      client.ws = null;
      client.detachedAt = Date.now();
      chat.clientDetached(client);
      // Keep the record briefly so results of in-flight ops survive a reconnect.
      setTimeout(() => {
        if (client.ws === null && clients.get(client.id) === client) { clients.delete(client.id); resetIdle(); }
      }, cfg.graceMs);
      resetIdle();
    });
    ws.on("error", () => { /* surfaced through close */ });
  }

  function status(client) {
    return {
      hub: { pid: process.pid, version: cfg.version, protocol: HUB_PROTOCOL, port: actualPort, uptimeMs: Date.now() - startedAt },
      pluginConnected: [...sessions.values()].some(s => s.connected),
      sessions: listSessions(),
      binding: client ? client.binding : null,
      clients: [...clients.values()].filter(c => c.ws).length,
      stats,
    };
  }

  // ── HTTP + upgrade ────────────────────────────────────────────────────────
  const wssPlugin = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 * 1024 });
  const wssClient = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 * 1024 });
  const wssWake = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
  wssWake.on("connection", (ws) => chat.onWaiter(ws));
  wssPlugin.on("connection", onPlugin);
  wssClient.on("connection", onClient);

  function tokenOk(req, url) {
    const t = url.searchParams.get("token") || req.headers["x-hub-token"];
    if (typeof t !== "string" || t.length !== token.length) return false;
    return crypto.timingSafeEqual(Buffer.from(t), Buffer.from(token));
  }

  function onUpgrade(req, socket, head) {
    const url = new URL(req.url, "http://localhost");
    const origin = req.headers.origin;
    if (url.pathname === "/plugin") {
      // Figma plugin iframes report the opaque origin "null"; native tools send none.
      // Any real web origin means a web page is trying to reach the bridge.
      if (origin && origin !== "null") { socket.write("HTTP/1.1 403 Forbidden\r\n\r\n"); return socket.destroy(); }
      return wssPlugin.handleUpgrade(req, socket, head, ws => wssPlugin.emit("connection", ws, req));
    }
    if (url.pathname === "/client") {
      if (origin || !tokenOk(req, url)) { socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n"); return socket.destroy(); }
      return wssClient.handleUpgrade(req, socket, head, ws => wssClient.emit("connection", ws, req));
    }
    if (url.pathname === "/wake") {
      if (origin || !tokenOk(req, url)) { socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n"); return socket.destroy(); }
      return wssWake.handleUpgrade(req, socket, head, ws => wssWake.emit("connection", ws, req));
    }
    socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
    socket.destroy();
  }

  function onRequest(req, res) {
    const url = new URL(req.url, "http://localhost");
    res.setHeader("Content-Type", "application/json");
    res.setHeader("X-Content-Type-Options", "nosniff");
    if (req.method === "GET" && url.pathname === "/health") {
      res.writeHead(200);
      return res.end(JSON.stringify({
        hub: true, version: cfg.version, protocol: HUB_PROTOCOL, pid: process.pid,
        pluginConnected: [...sessions.values()].some(s => s.connected), sessions: sessions.size,
      }));
    }
    if (req.method === "POST" && url.pathname === "/shutdown") {
      if (req.headers.origin || !tokenOk(req, url)) { res.writeHead(401); return res.end("{}"); }
      const busy = [...sessions.values()].reduce((n, s) => n + s.pending.size, 0);
      if (busy && url.searchParams.get("force") !== "1") { res.writeHead(409); return res.end(JSON.stringify({ ok: false, busy })); }
      res.writeHead(200); res.end(JSON.stringify({ ok: true }));
      setTimeout(() => stop().then(() => { if (cfg.onIdleExit) cfg.onIdleExit("shutdown"); }), 50);
      return;
    }
    res.writeHead(404); res.end(JSON.stringify({ error: "Not found" }));
  }

  const servers = [];
  let actualPort = cfg.port;
  async function listenOn(host, port) {
    const srv = http.createServer(onRequest);
    srv.on("upgrade", onUpgrade);
    await new Promise((resolve, reject) => {
      srv.once("error", reject);
      srv.listen(port, host, () => { srv.off("error", reject); resolve(); });
    });
    servers.push(srv);
    return srv.address().port;
  }

  actualPort = await listenOn(cfg.host, cfg.port ?? 0);
  if (cfg.ipv6) {
    // `localhost` may resolve to ::1 first inside Figma; listen there too if possible.
    try { await listenOn("::1", actualPort); } catch { /* IPv6 unavailable */ }
  }

  const infoPath = hubInfoPathSafe();
  function hubInfoPathSafe() { return hubInfoPath(cfg.home); }
  if (cfg.writeInfo) {
    writeFileSync(infoPath, JSON.stringify({
      pid: process.pid, port: actualPort, token, version: cfg.version, protocol: HUB_PROTOCOL, startedAt,
    }), { mode: 0o600 });
  }

  // ── keepalive, idle exit ──────────────────────────────────────────────────
  const pingTimer = setInterval(() => {
    for (const wss of [wssPlugin, wssClient, wssWake]) {
      for (const ws of wss.clients) {
        if (ws.isAlive === false) { ws.terminate(); continue; }
        ws.isAlive = false;
        try { ws.ping(); } catch { /* closing */ }
      }
    }
  }, cfg.pingMs);
  pingTimer.unref?.();

  function resetIdle() {
    clearTimeout(idleTimer);
    const attached = [...clients.values()].some(c => c.ws);
    if (attached || !cfg.idleExitMs) return;
    idleTimer = setTimeout(() => {
      log("idle, exiting");
      stop().then(() => { if (cfg.onIdleExit) cfg.onIdleExit("idle"); });
    }, cfg.idleExitMs);
    idleTimer.unref?.();
  }
  resetIdle();

  async function stop() {
    clearInterval(pingTimer); clearTimeout(idleTimer);
    for (const s of sessions.values()) { clearTimeout(s.graceTimer); failPending(s, "Hub shutting down"); }
    for (const wss of [wssPlugin, wssClient, wssWake]) for (const ws of wss.clients) { try { ws.close(1001, "hub shutting down"); } catch { /* ignore */ } }
    await Promise.all(servers.map(srv => new Promise(r => { srv.close(() => r()); srv.closeAllConnections?.(); })));
    if (cfg.writeInfo) {
      try {
        if (existsSync(infoPath) && JSON.parse(readFileSync(infoPath, "utf8")).pid === process.pid) unlinkSync(infoPath);
      } catch { /* ignore */ }
    }
  }

  log("listening on", cfg.host + ":" + actualPort, "(v" + cfg.version + ")");
  return { port: actualPort, token, stop, sessions, status: () => status(null), infoPath, chat };
}
