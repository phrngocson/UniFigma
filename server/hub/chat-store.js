// Per-file history, kept as an append-only JSONL log under the hub home:
//   {op:"msg",   msg:{id, ts, ...fields}}   a record (chat message or activity row)
//   {op:"state", id, state}                 a state change
//   {op:"patch", id, fields}                a partial update (activity rows: status, duration, result)
// Loading folds the log; a long log is compacted to the last `keep` records.
// Chat messages and activity rows use separate stores (suffix/prefix/keep) so a burst of
// Figma operations cannot push the conversation out of the retained window.
import { existsSync, mkdirSync, readFileSync, appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const COMPACT_AT = 2000;   // log lines

export class ChatStore {
  constructor(home, { persist = true, suffix = "", keep = 500, prefix = "m" } = {}) {
    this.dir = join(home, "chat");
    this.persist = persist;
    this.suffix = suffix;
    this.keep = keep;
    this.prefix = prefix;
    this.files = new Map();          // sessionId -> { messages:[], byId:Map, byCid:Map, seq:number, lines:number }
    if (persist) mkdirSync(this.dir, { recursive: true });
  }

  #path(sessionId) { return join(this.dir, sessionId.replace(/[^A-Za-z0-9_-]/g, "_") + this.suffix + ".jsonl"); }

  #load(sessionId) {
    let f = this.files.get(sessionId);
    if (f) return f;
    f = { messages: [], byId: new Map(), byCid: new Map(), seq: 0, lines: 0 };
    this.files.set(sessionId, f);
    const p = this.#path(sessionId);
    if (this.persist && existsSync(p)) {
      for (const line of readFileSync(p, "utf8").split("\n")) {
        if (!line.trim()) continue;
        f.lines++;
        let rec; try { rec = JSON.parse(line); } catch { continue; }   // tolerate a torn last line
        if (rec.op === "msg" && rec.msg && rec.msg.id) this.#index(f, rec.msg);
        else if (rec.op === "state" && f.byId.has(rec.id)) f.byId.get(rec.id).state = rec.state;
        else if (rec.op === "patch" && f.byId.has(rec.id)) Object.assign(f.byId.get(rec.id), rec.fields);
      }
      // An activity row still "running" when the hub died can never finish: close it honestly.
      for (const m of f.messages) if (m.status === "running") m.status = "lost";
      if (f.lines > COMPACT_AT) this.#compact(sessionId, f);
    }
    return f;
  }

  #index(f, msg) {
    f.messages.push(msg);
    f.byId.set(msg.id, msg);
    if (msg.cid) f.byCid.set(msg.cid, msg);
    const n = parseInt(String(msg.id).slice(1), 10);
    if (Number.isInteger(n) && n > f.seq) f.seq = n;
  }

  #compact(sessionId, f) {
    f.messages = f.messages.slice(-this.keep);
    f.byId = new Map(f.messages.map(m => [m.id, m]));
    f.byCid = new Map(f.messages.filter(m => m.cid).map(m => [m.cid, m]));
    f.lines = f.messages.length;
    try { writeFileSync(this.#path(sessionId), f.messages.map(m => JSON.stringify({ op: "msg", msg: m })).join("\n") + "\n"); }
    catch { /* compaction is optional; the in-memory view is already trimmed */ }
  }

  // History is a convenience: a full disk or a vanished folder must never take the hub down.
  #write(sessionId, rec) {
    if (!this.persist) return;
    const f = this.files.get(sessionId);
    const line = JSON.stringify(rec) + "\n";
    try {
      try { appendFileSync(this.#path(sessionId), line); }
      catch (e) {
        if (e.code !== "ENOENT") throw e;
        mkdirSync(this.dir, { recursive: true });                 // the folder was removed: recreate and retry once
        appendFileSync(this.#path(sessionId), line);
      }
      f.lines++;
    } catch (e) {
      if (!this.warned) { this.warned = true; process.stderr.write("[hub] cannot write chat history (" + e.code + "); keeping it in memory only\n"); }
    }
  }

  history(sessionId, n = 200) { return this.#load(sessionId).messages.slice(-n); }
  byCid(sessionId, cid) { return this.#load(sessionId).byCid.get(cid) || null; }
  get(sessionId, id) { return this.#load(sessionId).byId.get(id) || null; }

  add(sessionId, fields) {
    const f = this.#load(sessionId);
    const msg = { state: null, ...fields, id: this.prefix + (++f.seq), ts: fields.ts || Date.now() };
    if (msg.state === undefined) msg.state = null;
    this.#index(f, msg);
    this.#write(sessionId, { op: "msg", msg });
    if (f.messages.length > this.keep * 2) this.#compact(sessionId, f);
    return msg;
  }

  setState(sessionId, id, state) {
    const f = this.#load(sessionId);
    const msg = f.byId.get(id);
    if (!msg || msg.state === state) return msg || null;
    msg.state = state;
    this.#write(sessionId, { op: "state", id, state });
    return msg;
  }

  patch(sessionId, id, fields) {
    const f = this.#load(sessionId);
    const msg = f.byId.get(id);
    if (!msg) return null;
    Object.assign(msg, fields);
    this.#write(sessionId, { op: "patch", id, fields });
    return msg;
  }

  // Messages of a file still waiting for a Claude session, oldest first.
  withState(sessionId, ...states) {
    return this.#load(sessionId).messages.filter(m => m.from === "user" && states.includes(m.state));
  }
}
