// A stand-in for the Figma plugin UI+main thread, speaking the hub protocol.
// Mirrors the real plugin's rules: stable sessionId, heartbeat, FIFO execution,
// and de-duplication of re-delivered ops by id. Also speaks the chat protocol:
// pass `secret` to enable chat, then use chatSend()/pick() and read msgs/states/presence.
import WebSocket from "ws";

export class FakePlugin {
  constructor({ port, sessionId, fileName, pages, handler, origin, delayMs = 0, secret = null, app = null, neutral = false }) {
    Object.assign(this, { port, sessionId, fileName, handler: handler || (async () => ({})), origin, delayMs, secret, app, neutral });
    this.pages = pages || [{ id: "0:1", name: "Page 1" }];
    this.executed = [];            // opIds actually run (for duplicate checks)
    this.done = new Map();         // opId -> response (LRU-ish)
    this.running = new Set();
    this.chain = Promise.resolve();
    this.ws = null;
    this.instance = Math.random().toString(36).slice(2);
    // chat view, as the panel would hold it
    this.msgs = [];                // chat.msg + chat.history, de-duplicated by id
    this.states = new Map();       // id -> latest state
    this.presence = null;
    this.rejects = [];             // chat.reject payloads
    this.hubReject = null;         // hub "reject" at hello (bad secret)
  }

  connect() {
    return new Promise((resolve, reject) => {
      const headers = this.origin ? { Origin: this.origin } : {};
      const ws = new WebSocket(`ws://127.0.0.1:${this.port}/plugin`, { headers });
      this.ws = ws;
      ws.on("open", () => ws.send(JSON.stringify({
        t: "hello", sessionId: this.sessionId, instance: this.instance,
        ...(this.app ? { app: this.app } : {}),
        ...(this.neutral ? { doc: this.fileName, scopes: this.pages } : { fileName: this.fileName, pages: this.pages }),
        currentPageId: this.pages[0].id,
        ...(this.secret ? { secret: this.secret } : {}),
      })));
      ws.on("message", (raw) => {
        const m = JSON.parse(raw);
        if (m.t === "welcome") return resolve(this);
        if (m.t === "conflict") { this.conflict = true; return; }
        if (m.t === "reject") { this.hubReject = m.reason; return; }
        if (m.t === "op") return this.#onOp(m);
        if (m.t === "chat.history") { for (const x of m.messages) this.#addMsg(x); return; }
        if (m.t === "chat.msg") { this.#addMsg(m.msg); return; }
        if (m.t === "chat.patch") { const x = this.msgs.find(y => y.id === m.id); if (x) Object.assign(x, m.fields); return; }
        if (m.t === "chat.state") { this.states.set(m.id, m.state); const x = this.msgs.find(y => y.id === m.id); if (x) x.state = m.state; return; }
        if (m.t === "presence") { this.presence = m; return; }
        if (m.t === "chat.reject") { this.rejects.push(m); }
      });
      ws.on("unexpected-response", (_req, res) => reject(new Error("HTTP " + res.statusCode)));
      ws.on("error", reject);
      ws.on("close", () => reject(new Error(this.hubReject ? "rejected: " + this.hubReject : "closed before welcome")));   // no-op once resolved
    });
  }

  #addMsg(x) {
    const i = this.msgs.findIndex(y => y.id === x.id);
    if (i >= 0) this.msgs[i] = { ...this.msgs[i], ...x }; else this.msgs.push({ ...x });
    this.msgs.sort((a, b) => a.ts - b.ts);          // the real panel keeps its thread in time order
    if (x.state) this.states.set(x.id, x.state);
  }

  // ── chat helpers ──────────────────────────────────────────────────────────
  chatSend(text, cid = "c" + Math.random().toString(36).slice(2, 9)) { this.ws.send(JSON.stringify({ t: "chat.send", cid, text })); return cid; }
  pick(clientId) { this.ws.send(JSON.stringify({ t: "chat.pick", clientId })); }
  requestHistory() { this.ws.send(JSON.stringify({ t: "chat.history" })); }
  byCid(cid) { return this.msgs.find(m => m.cid === cid); }
  acts() { return this.msgs.filter(m => m.kind === "act"); }
  texts(from) { return this.msgs.filter(m => m.kind !== "act" && (!from || m.from === from)).map(m => m.text); }

  #onOp(m) {
    if (this.done.has(m.id)) { this.#reply(this.done.get(m.id)); return; }   // already finished: resend answer
    if (this.running.has(m.id)) return;                                      // still running: ignore duplicate
    this.running.add(m.id);
    this.chain = this.chain.then(async () => {
      this.executed.push(m.id);
      let res;
      try {
        if (this.delayMs) await new Promise(r => setTimeout(r, this.delayMs));
        const data = await this.handler({ operation: m.operation, params: m.params, page: m.page, plugin: this });
        res = { t: "res", id: m.id, success: true, data };
      } catch (e) {
        res = { t: "res", id: m.id, success: false, error: e.message };
      }
      this.running.delete(m.id);
      this.done.set(m.id, res);
      this.#reply(res);
    });
  }

  #reply(res) { if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(res)); }

  // Simulate a network drop without telling the hub.
  drop() { try { this.ws.terminate(); } catch { /* ignore */ } }
  close() { try { this.ws.close(); } catch { /* ignore */ } }
}
