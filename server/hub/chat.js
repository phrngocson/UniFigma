// Panel chat inside the hub: routes what the owner types in a Figma file's panel
// to the Claude session attached to that file, and Claude's replies back.
//
// Message states (user messages): queued -> sent -> delivered | inbox -> working | read -> answered
//   queued     no Claude session to take it yet
//   sent       handed to the Claude session's MCP process
//   delivered  pushed through Claude Code Channels
//   inbox      held by the MCP process until Claude's next figma_* call
//   read       Claude saw it (it was included in a tool result / fetched)
//   working    Claude acted on the file after receiving it
//   answered   Claude replied with figma_reply
//   failed     rejected (too long, rate limited, ...)
import { ChatStore } from "./chat-store.js";
import { TrustStore } from "./trust-store.js";
import { describeOp, shrink } from "./activity.js";
import { fileURLToPath } from "node:url";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { inspectHook, installHook, removeHook, defaultSettingsFile } from "../wake-install.js";
import { setOptOut } from "../wake-auto.js";
import { saveAttachments, attachmentNote, purgeOldAttachments, AttachError } from "./attachments.js";

export const CHAT_LIMITS = { maxBytes: 8192, replyMaxBytes: 32768, burst: 5, windowMs: 10_000, historyN: 200 };

const RANK = { queued: 0, sent: 1, delivered: 2, inbox: 2, working: 3, read: 4, answered: 5 };
const ACK_TO_STATE = { channel: "delivered", inbox: "inbox", read: "read", tool: "read" };

export function createChat({ home, sessions, clients, send, persist = true, limits = {}, now = Date.now, wakeSettingsFile, wakeHookPath }) {
  const L = { ...CHAT_LIMITS, ...limits };
  const store = new ChatStore(home, { persist });
  const trust = new TrustStore(home, { persist });
  // Activity rows (every operation Claude sends to this file) live apart from the conversation.
  const acts = new ChatStore(home, { persist, suffix: ".acts", keep: 400, prefix: "a" });
  const sentAt = new Map();       // sessionId -> [timestamps] for the rate limit

  // ── wake: hooks of idle Claude sessions that wait here for panel messages ──
  const settingsFile = wakeSettingsFile || defaultSettingsFile();
  const hookPath = wakeHookPath || fileURLToPath(new URL("../wake-hook.js", import.meta.url));
  const waiters = new Map();       // Claude session id -> hook socket
  const wakeMsgs = new Set();      // panel messages handed to a hook (not yet confirmed to have landed)
  const wakeFile = join(home, "wake.json");
  let wakeVerified = false;
  try { if (persist && existsSync(wakeFile)) wakeVerified = !!JSON.parse(readFileSync(wakeFile, "utf8")).verifiedAt; } catch { /* first run */ }
  let hookState = inspectHook(settingsFile);
  const wakeState = (error) => ({ t: "wake.state", installed: hookState.installed, partial: hookState.partial, verified: wakeVerified, settingsFile, error: error || hookState.error || null });
  const pushWakeState = (error) => { for (const s of sessions.values()) if (s.connected && s.chatOk) send(s.ws, wakeState(error)); };
  function markWakeVerified() {
    if (wakeVerified) return;
    wakeVerified = true;
    try { if (persist) writeFileSync(wakeFile, JSON.stringify({ verifiedAt: Date.now() })); } catch { /* not fatal */ }
    pushWakeState();
  }

  const attached = (c) => !!(c && c.ws && c.ws.readyState === 1);
  const view = (m) => ({ id: m.id, cid: m.cid, from: m.from, text: m.text, ts: m.ts, state: m.state, kind: m.kind || "msg", origin: m.origin, reason: m.reason,
    attachments: m.attachments && m.attachments.length ? m.attachments.map(a => ({ name: a.name, type: a.type, size: a.size })) : undefined });   // paths stay on the hub
  const deliveryText = (m) => m.text + attachmentNote(m.attachments);
  if (persist) purgeOldAttachments(home);
  const actView = (a) => ({ id: a.id, kind: "act", ts: a.ts, op: a.op, title: a.title, summary: a.summary, status: a.status, ms: a.ms, page: a.page, client: a.client, detail: a.detail });
  // What the panel receives on connect: conversation and activity interleaved by time.
  const historyView = (sessionId) =>
    [...store.history(sessionId, 150).map(view), ...acts.history(sessionId, 250).map(actView)].sort((a, b) => a.ts - b.ts);

  // ── who is the conversation partner of a file ─────────────────────────────
  function targetClient(session) {
    const explicit = session.chatClientId ? clients.get(session.chatClientId) : null;
    if (attached(explicit)) return explicit;
    const live = [...clients.values()].filter(attached);
    const bound = live.filter(c => c.binding && c.binding.sessionId === session.id);
    if (bound.length) return bound.sort((a, b) => (b.lastActive || 0) - (a.lastActive || 0))[0];
    // One Claude session overall and it is not working on another file: it is the partner.
    // Sticky: once chosen this way it stays the partner when another session shows up,
    // so a conversation in progress is not cut off by an unrelated window opening.
    const free = live.filter(c => !c.binding || c.binding.sessionId === session.id);
    return live.length === 1 && free.length === 1 ? free[0] : null;
  }

  // Like targetClient, but call it only when a message is really being routed. If the
  // partner was inferred (the single free session) it becomes sticky, so a conversation
  // in progress is not cut off when an unrelated session shows up later.
  function routeTarget(session) {
    const t = targetClient(session);
    const inferred = t && session.chatClientId !== t.id && !(t.binding && t.binding.sessionId === session.id);
    if (inferred && session.connected && session.chatOk) session.chatClientId = t.id;
    return t;
  }

  function presence(session) {
    const target = targetClient(session);
    return {
      t: "presence",
      targetId: target ? target.id : null,
      clients: [...clients.values()].filter(attached).map(c => ({
        id: c.id, label: c.label,
        name: (c.info && c.info.name) || null,
        status: (c.info && c.info.status) || null,
        cwd: (c.info && c.info.cwd) || null,
        channel: !!(c.info && c.info.channel && c.info.channel.enabled),
        wake: !!(c.info && c.info.sessionId && waiters.has(c.info.sessionId)),
        boundHere: !!(c.binding && c.binding.sessionId === session.id),
        boundElsewhere: !!(c.binding && c.binding.sessionId !== session.id),
      })),
    };
  }
  const pushPresence = (s) => { if (s.connected) send(s.ws, presence(s)); };
  const presenceChanged = () => { for (const s of sessions.values()) pushPresence(s); };

  // ── helpers ───────────────────────────────────────────────────────────────
  function setState(session, id, state, { force = false } = {}) {
    const cur = store.get(session.id, id);
    if (!cur) return null;
    if (!force && state !== "failed" && (RANK[state] ?? -1) <= (RANK[cur.state] ?? -1)) return cur;
    const m = store.setState(session.id, id, state);
    if (session.connected) send(session.ws, { t: "chat.state", id, state });
    if (wakeMsgs.has(id) && (state === "working" || state === "read" || state === "answered")) { wakeMsgs.delete(id); markWakeVerified(); }
    return m;
  }

  function toClient(session, client, msg) {
    const page = session.pages.find(p => p.id === session.currentPageId) || null;
    return send(client.ws, { t: "chat", file: { id: session.id, name: session.fileName }, page, msg: { id: msg.id, text: deliveryText(msg), ts: msg.ts } });
  }

  const wakeLine = (session, m) => "#" + m.id + " [" + session.fileName + "] " + deliveryText(m);
  const WAKE_HEAD = "New message from the Figma panel (typed by the file owner in the plugin). Handle it as a user request and answer with figma_reply. If you already handled a message id below, ignore it.\n";

  // A hook waiting for this Claude session wakes it, even when idle. Only used when Channels is not.
  function waiterFor(client) {
    const sid = client.info && client.info.sessionId;
    const channel = !!(client.info && client.info.channel && client.info.channel.enabled);
    const w = sid && !channel ? waiters.get(sid) : null;
    return w && w.readyState === 1 ? w : null;
  }

  // If the wake did not land (no activity from Claude), fall back to the inbox path after a while.
  function watchWake(session, client, ids) {
    const t = setTimeout(() => {
      for (const id of ids) {
        const cur = store.get(session.id, id);
        if (cur && cur.state === "delivered" && wakeMsgs.has(id) && attached(client)) {
          wakeMsgs.delete(id);
          if (toClient(session, client, cur)) setState(session, id, "sent", { force: true });
        }
      }
    }, L.wakeFallbackMs ?? 60000);
    if (t.unref) t.unref();
  }

  // Hand messages to the Claude session behind `client`. Returns true if somebody took them.
  function deliver(session, client, msgs) {
    const list = Array.isArray(msgs) ? msgs : [msgs];
    const w = waiterFor(client);
    if (w) {
      for (const m of list) wakeMsgs.add(m.id);
      send(w, { t: "wake", text: WAKE_HEAD + list.map(m => wakeLine(session, m)).join("\n") });
      send(client.ws, { t: "chat.drop", ids: list.map(m => m.id) });         // never also queue them as inbox
      for (const m of list) setState(session, m.id, "delivered", { force: true });
      watchWake(session, client, list.map(m => m.id));
      return true;
    }
    let ok = false;
    for (const m of list) { if (toClient(session, client, m)) { ok = true; setState(session, m.id, "sent"); } else break; }
    return ok;
  }

  // A message typed for a session that never came back must not turn up in some other session
  // hours later: after the TTL it is marked failed ("expired") and the owner can resend it.
  function expireStale(session) {
    const ttl = L.queueTtlMs ?? 30 * 60 * 1000;
    for (const m of store.withState(session.id, "queued")) {
      if (now() - m.ts > ttl) {
        store.patch(session.id, m.id, { reason: "expired" });
        if (session.connected) send(session.ws, { t: "chat.patch", id: m.id, fields: { reason: "expired" } });
        setState(session, m.id, "failed", { force: true });
      }
    }
  }

  function flushQueued(session, client) {
    expireStale(session);
    const pending = store.withState(session.id, "queued");
    if (pending.length) deliver(session, client, pending);
  }

  function rateOk(sessionId) {
    const t = now();
    const arr = (sentAt.get(sessionId) || []).filter(x => t - x < L.windowMs);
    if (arr.length >= L.burst) { sentAt.set(sessionId, arr); return false; }
    arr.push(t); sentAt.set(sessionId, arr);
    return true;
  }

  // ── activity: one row per operation sent to a file ─────────────────────────
  function actStart(session, client, entry) {
    const d = describeOp(entry.operation, entry.params);
    const who = (client && ((client.info && client.info.name) || client.label)) || null;
    const a = acts.add(session.id, { op: entry.operation, title: d.title, summary: d.summary, status: "running", client: who, page: entry.page || null, detail: { in: shrink(entry.params) } });
    entry.actId = a.id;
    if (client) { client.ops = client.ops || []; client.ops.push({ file: session.id, ts: Date.now() }); if (client.ops.length > 400) client.ops.splice(0, 100); }
    if (session.connected && session.chatOk) send(session.ws, { t: "chat.msg", msg: actView(a) });
  }

  function actEnd(session, entry, ok, payload) {
    if (!entry.actId) return;
    const cur = acts.get(session.id, entry.actId);
    const detail = { in: cur && cur.detail ? cur.detail.in : "", out: shrink(ok ? payload : { error: String(payload) }) };
    const fields = { status: ok ? "ok" : "error", ms: Date.now() - entry.startMs, detail };
    acts.patch(session.id, entry.actId, fields);
    if (session.connected && session.chatOk) send(session.ws, { t: "chat.patch", id: entry.actId, fields });
  }

  // ── plugin side ───────────────────────────────────────────────────────────
  // Decide whether this hello may connect. "bad" must be rejected by the caller.
  function checkHello(m) { return trust.check(m.sessionId, m.secret); }

  function attachPlugin(session, verdict) {
    session.chatOk = verdict !== "legacy";
    if (!session.chatOk) return;
    send(session.ws, { t: "chat.history", messages: historyView(session.id) });
    hookState = inspectHook(settingsFile);
    send(session.ws, wakeState());
    pushPresence(session);
    expireStale(session);
    if (store.withState(session.id, "queued").length) {
      const target = routeTarget(session);
      if (target) flushQueued(session, target);
    }
  }

  function reject(session, cid, reason) { send(session.ws, { t: "chat.reject", cid, reason }); }

  function handlePlugin(session, m) {
    if (typeof m.t !== "string" || !(m.t.startsWith("chat.") || m.t.startsWith("wake."))) return false;
    if (!session.chatOk) { reject(session, m.cid, "no-secret"); return true; }
    switch (m.t) {
      case "wake.status": hookState = inspectHook(settingsFile); send(session.ws, wakeState()); break;
      case "wake.install":
      case "wake.remove": {
        let error = null;
        try { if (m.t === "wake.install") installHook({ file: settingsFile, hookPath }); else removeHook({ file: settingsFile }); }
        catch (e) { error = e.message; }
        if (!error && persist) setOptOut(home, m.t === "wake.remove");     // removing by hand means: do not put it back on the next start
        hookState = inspectHook(settingsFile);
        pushWakeState(error);
        break;
      }
      case "chat.send": {
        const text = typeof m.text === "string" ? m.text.trim() : "";
        if (!m.cid || typeof m.cid !== "string") { reject(session, m.cid, "bad-request"); break; }
        const dup = store.byCid(session.id, m.cid);
        if (dup) { send(session.ws, { t: "chat.msg", msg: view(dup) }); break; }      // idempotent retry
        const hasFiles = Array.isArray(m.files) && m.files.length > 0;
        if (!text && !hasFiles) { reject(session, m.cid, "empty"); break; }
        if (Buffer.byteLength(text) > L.maxBytes) { reject(session, m.cid, "too-long"); break; }
        if (!rateOk(session.id)) { reject(session, m.cid, "rate-limited"); break; }
        let attachments;
        if (hasFiles) {
          try { attachments = saveAttachments(home, session.id, m.files, L.attach); }
          catch (e) { reject(session, m.cid, e instanceof AttachError ? e.code : "attach-failed"); break; }
        }
        const target = routeTarget(session);
        const msg = store.add(session.id, { cid: m.cid, from: "user", text: text || "(tệp đính kèm)", state: "queued", ...(attachments ? { attachments } : {}) });
        send(session.ws, { t: "chat.msg", msg: view(msg) });
        if (target) deliver(session, target, msg);
        break;
      }
      case "chat.pick": {
        const c = clients.get(m.clientId);
        if (!attached(c)) { reject(session, null, "client-gone"); break; }
        session.chatClientId = c.id;
        c.binding = { sessionId: session.id, pageId: null };    // its tool calls now go to this file too
        flushQueued(session, c);
        presenceChanged();
        break;
      }
      case "chat.history":
        send(session.ws, { t: "chat.history", messages: historyView(session.id) });
        pushPresence(session);
        break;
      default: break;
    }
    return true;
  }

  // ── Claude (MCP process) side ─────────────────────────────────────────────
  function sessionsOf(client, fileRef) {
    if (fileRef) { const s = sessions.get(fileRef); return s ? [s] : []; }
    const mine = [...sessions.values()].filter(s => s.connected && s.chatOk && targetClient(s) === client);
    if (mine.length > 1 && client.binding) return mine.filter(s => s.id === client.binding.sessionId);
    return mine;
  }

  function handleClient(client, m) {
    if (typeof m.t !== "string") return false;
    switch (m.t) {
      case "client.info": {
        const prev = JSON.stringify(client.info || {});
        client.info = {
          name: typeof m.name === "string" ? m.name.slice(0, 120) : null,
          cwd: typeof m.cwd === "string" ? m.cwd.slice(0, 260) : null,
          sessionId: typeof m.sessionId === "string" ? m.sessionId : null,
          entrypoint: typeof m.entrypoint === "string" ? m.entrypoint : null,
          status: m.status === "busy" || m.status === "idle" ? m.status : null,
          channel: m.channel && typeof m.channel === "object" ? { enabled: !!m.channel.enabled, source: String(m.channel.source || "") } : null,
        };
        if (JSON.stringify(client.info) !== prev) presenceChanged();
        return true;
      }
      case "client.presence": {
        client.info = client.info || {};
        const st = m.status === "busy" || m.status === "idle" ? m.status : null;
        const nm = typeof m.name === "string" ? m.name.slice(0, 120) : client.info.name;
        if (st !== client.info.status || nm !== client.info.name) { client.info.status = st; client.info.name = nm; presenceChanged(); }
        return true;
      }
      case "client.turn": {
        const startTs = Number(m.startTs), endTs = Number(m.endTs);
        if (!Number.isFinite(startTs) || !Number.isFinite(endTs) || typeof m.userText !== "string") return true;
        // Only files this Claude session actually operated on during the turn: nothing else of the
        // conversation is copied into a panel.
        const files = new Set((client.ops || []).filter(o => o.ts >= startTs - 2000 && o.ts <= endTs + 2000).map(o => o.file));
        for (const fid of files) {
          const session = sessions.get(fid);
          if (!session) continue;
          client.turnSeen = client.turnSeen || new Set();
          const turnKey = fid + "@" + endTs;
          if (client.turnSeen.has(turnKey)) continue;                               // same turn reported twice
          client.turnSeen.add(turnKey);
          if (client.turnSeen.size > 200) client.turnSeen.delete(client.turnSeen.values().next().value);
          const fromPanel = /source="(?:unifigma|figma-ui-mcp)"|New message from the Figma panel/.test(m.userText);
          const replied = (client.replies || {})[fid] >= startTs;
          const push = (msg) => { if (session.connected && session.chatOk) send(session.ws, { t: "chat.msg", msg: view(msg) }); };
          if (!fromPanel && m.userText.trim()) push(store.add(fid, { from: "user", origin: "claude", text: m.userText, ts: startTs, state: "answered" }));
          if (!replied && typeof m.finalText === "string" && m.finalText.trim()) push(store.add(fid, { from: "claude", origin: "turn", text: m.finalText, ts: endTs }));
          for (const u of store.withState(fid, "delivered", "inbox", "working", "read")) setState(session, u.id, "answered");
        }
        return true;
      }
      case "chat.ack": {
        const session = sessions.get(m.file);
        const state = ACK_TO_STATE[m.how];
        if (session && state && typeof m.id === "string") setState(session, m.id, state);
        return true;
      }
      case "chat.reply": {
        const reply = (ok, payload) => send(client.ws, ok ? { t: "res", rid: m.rid, success: true, data: payload } : { t: "res", rid: m.rid, success: false, error: payload });
        const text = typeof m.text === "string" ? m.text.trim() : "";
        if (!text) return reply(false, "text is empty"), true;
        if (Buffer.byteLength(text) > L.replyMaxBytes) return reply(false, "reply too long"), true;
        let targets = sessionsOf(client, m.file);
        if (targets.length > 1) {
          // Several files: answer the one this session most recently worked on.
          const last = (client.ops || []).slice().reverse().find(o => targets.some(s => s.id === o.file));
          if (last) targets = targets.filter(s => s.id === last.file);
        }
        if (targets.length === 0) return reply(false, "No Figma panel is talking to this Claude session. Nothing to reply to."), true;
        if (targets.length > 1) return reply(false, "This session serves several files; pass file (session id): " + targets.map(s => s.id).join(", ")), true;
        const session = targets[0];
        const msg = store.add(session.id, { from: "claude", text, state: null });
        send(session.ws, { t: "chat.msg", msg: view(msg) });
        client.replies = client.replies || {}; client.replies[session.id] = Date.now();
        if (m.to) setState(session, String(m.to), "answered");
        else for (const u of store.withState(session.id, "delivered", "inbox", "working", "read")) setState(session, u.id, "answered");
        return reply(true, { id: msg.id, file: session.id }), true;
      }
      default: return false;
    }
  }

  // ── the hook side ─────────────────────────────────────────────────────────
  function wakeIfPending(client) {
    for (const s of sessions.values()) {
      if (!s.connected || !s.chatOk || targetClient(s) !== client) continue;
      expireStale(s);
      const pending = store.withState(s.id, "queued", "sent", "inbox");
      if (pending.length) deliver(s, client, pending);
    }
  }

  function onWaiter(ws) {
    let sid = null;
    ws.isAlive = true;
    ws.on("pong", () => { ws.isAlive = true; });
    ws.on("message", (raw) => {
      let m; try { m = JSON.parse(raw); } catch { return; }
      if (m.t !== "wait" || typeof m.sessionId !== "string") return;
      sid = m.sessionId;
      const client = [...clients.values()].find(c => attached(c) && c.info && c.info.sessionId === sid);
      if (!client) { send(ws, { t: "none" }); try { ws.close(); } catch { /* closing */ } return; }   // no UniFigma in that session
      const old = waiters.get(sid);
      if (old && old !== ws) { send(old, { t: "replaced" }); try { old.close(); } catch { /* closing */ } }
      waiters.set(sid, ws);
      send(ws, { t: "armed" });
      presenceChanged();
      wakeIfPending(client);
    });
    ws.on("close", () => { if (sid && waiters.get(sid) === ws) { waiters.delete(sid); presenceChanged(); } });
    ws.on("error", () => { /* surfaced through close */ });
  }

  // A figma_* call from the partner after a channel push means Claude is acting on the file.
  function noteOp(client, session) {
    if (targetClient(session) !== client) return;
    for (const m of store.withState(session.id, "delivered")) setState(session, m.id, "working");
  }

  function clientAttached(client) {
    for (const s of sessions.values()) {
      if (!s.connected || !s.chatOk || targetClient(s) !== client) continue;
      if (store.withState(s.id, "queued").length) { routeTarget(s); flushQueued(s, client); }
    }
    presenceChanged();
  }

  function clientDetached(client) {
    const sid = client.info && client.info.sessionId;
    const w = sid && waiters.get(sid);
    if (w) { send(w, { t: "gone" }); try { w.close(); } catch { /* closing */ } waiters.delete(sid); }
    for (const s of sessions.values()) {
      if (s.chatClientId === client.id) s.chatClientId = null;
      // Not yet seen by Claude: wait for the next session instead of pretending it was delivered.
      for (const m of store.withState(s.id, "sent", "inbox")) setState(s, m.id, "queued", { force: true });
    }
    presenceChanged();
  }

  return { store, acts, trust, onWaiter, wakeState, actStart, actEnd, historyView, checkHello, attachPlugin, handlePlugin, handleClient, noteOp, clientAttached, clientDetached, presenceChanged, targetClient };
}
