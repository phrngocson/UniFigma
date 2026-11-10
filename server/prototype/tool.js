// figma_prototype: validated prototype wiring, flow management, graph and lint.
import { buildReaction, TRIGGERS, TRANSITIONS } from "./reactions.js";
import { buildGraph, lint, toMermaid } from "./graph.js";

export const ACTIONS = ["connect", "auto_wire", "get", "remove", "scan", "graph", "lint", "mermaid", "flow", "scroll", "states", "frames"];

const nodeIdOf = (a) => a.from || a.nodeId || a.id;

async function frameIndex(send) {
  const scan = await send("proto_scan", {});
  return { scan, byName: new Map(scan.frames.map(f => [f.name, f])), byId: new Map(scan.frames.map(f => [f.id, f])) };
}

function resolveFrame(idx, ref) {
  if (idx.byId.has(ref)) return idx.byId.get(ref).id;
  const f = idx.byName.get(ref);
  if (f) return f.id;
  if (/^\d+:\d+$/.test(ref)) return ref;   // a node id the scan did not list as a frame: the plugin will explain
  throw new Error(`no top-level frame named "${ref}" (a frame nested inside another frame cannot be a link target in Figma). Top-level frames on this page: ${[...idx.byName.keys()].slice(0, 20).join(", ") || "(none)"}`);
}

async function resolveSource(send, idx, from) {
  if (typeof from === "string") return from;
  if (from && from.name) {
    const frameId = from.frame ? resolveFrame(idx, from.frame) : undefined;
    const r = await send("proto_find", { frameId, name: from.name, type: from.type });
    if (!r.matches.length) throw new Error(`no layer named "${from.name}"${from.frame ? ` in frame "${from.frame}"` : ""}`);
    if (r.matches.length > 1 && !from.first) throw new Error(`${r.total} layers are named "${from.name}"${from.frame ? ` in "${from.frame}"` : ""}; pass first:true to take the first, or use its id (${r.matches.slice(0, 3).map(m => m.id).join(", ")}…)`);
    return r.matches[0].id;
  }
  throw new Error("'from' must be a node id or { frame, name }");
}

const handlers = {
  async connect(a, send) {
    const id = nodeIdOf(a); if (!id) throw new Error("from (the node the user touches) is required");
    const idx = a.to && !/^\d+:\d+$/.test(String(a.to)) ? await frameIndex(send) : null;
    const spec = { ...a, to: idx ? resolveFrame(idx, a.to) : a.to };
    if (Array.isArray(a.actions) && idx) spec.actions = a.actions.map(x => ({ ...x, to: x.to ? resolveFrame(idx, x.to) : x.to }));
    const reaction = buildReaction(spec);
    return send("proto_connect", { id, reactions: [reaction], mode: a.mode });
  },

  // links: [{ from: id | {frame, name}, to: frame name | id, trigger?, do?, transition? }]; back: { name: "Back" } adds a Back action to that layer in every frame.
  async auto_wire(a, send) {
    if (!Array.isArray(a.links) && !a.back) throw new Error("links: [{ from, to, ... }] and/or back: { name } is required");
    const idx = await frameIndex(send), done = [];
    for (const [i, l] of (a.links || []).entries()) {
      try {
        const id = await resolveSource(send, idx, l.from);
        const reaction = buildReaction({ trigger: "click", do: "navigate", ...a.defaults, ...l, to: resolveFrame(idx, l.to) });
        await send("proto_connect", { id, reactions: [reaction], mode: l.mode || (a.defaults && a.defaults.mode) || a.mode || "add" });
        done.push({ from: id, to: l.to });
      } catch (e) { throw new Error(`links[${i}]: ${e.message}. Wired before the failure: ${JSON.stringify(done)}`); }
    }
    if (a.back) {
      const targets = a.back.frames ? a.back.frames.map(f => resolveFrame(idx, f)) : idx.scan.frames.filter(f => !(idx.scan.flows || []).some(s => s.nodeId === f.id)).map(f => f.id);
      for (const fid of targets) {
        const r = await send("proto_find", { frameId: fid, name: a.back.name || "Back" });
        for (const m of r.matches) { await send("proto_connect", { id: m.id, reactions: [buildReaction({ trigger: "click", do: "back", actions: [{ do: "back" }] })], mode: "add" }); done.push({ from: m.id, back: true }); }
      }
    }
    await send("vector_commit", {}).catch(() => {});
    return { wired: done.length, links: done };
  },

  async get(a, send) { return send("getReactions", { id: nodeIdOf(a) }); },
  async remove(a, send) { return send("removeReactions", { id: nodeIdOf(a) }); },
  async scan(a, send) { return send("proto_scan", { limit: a.limit }); },
  async frames(a, send) { const s = await send("proto_scan", {}); return { frames: s.frames, flows: s.flows }; },
  async graph(a, send) {
    const scan = await send("proto_scan", {}), g = buildGraph(scan);
    return { frames: scan.frames.length, edges: g.edges.map(e => ({ from: g.frames.get(e.from)?.name ?? e.from, to: g.frames.get(e.to)?.name ?? e.to, via: e.via, trigger: e.trigger, kind: e.kind, transition: e.transition, duration: e.duration })), flows: scan.flows, mermaid: toMermaid(scan) };
  },
  async lint(a, send) { return lint(await send("proto_scan", {})); },
  async mermaid(a, send) { return { mermaid: toMermaid(await send("proto_scan", {})) }; },

  async flow(a, send) {
    const idx = a.add ? await frameIndex(send) : null;
    const add = a.add ? a.add.map(x => (typeof x === "string" ? { nodeId: resolveFrame(idx, x) } : { ...x, nodeId: resolveFrame(idx, x.nodeId ?? x.frame) })) : undefined;
    return send("proto_flow", { add, remove: a.remove, rename: a.rename, set: a.set });
  },
  async scroll(a, send) { return send("proto_scroll", { id: nodeIdOf(a), overflowDirection: a.overflowDirection, numberOfFixedChildren: a.numberOfFixedChildren, clipsContent: a.clipsContent }); },
  async states(a, send) { return send("proto_states", { id: nodeIdOf(a), states: a.states, property: a.property, overrides: a.overrides, name: a.name }); },
};

export async function runPrototype(args, send) {
  if (!args || !args.action) throw new Error(`'action' is required. Actions: ${ACTIONS.join(", ")}`);
  const h = handlers[args.action];
  if (!h) throw new Error(`unknown action "${args.action}". Actions: ${ACTIONS.join(", ")}`);
  return h(args, send);
}

export const HELP = { triggers: Object.keys(TRIGGERS), transitions: TRANSITIONS };
