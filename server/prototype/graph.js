// Turn a prototype scan (frames + reactions) into a graph, lint it, and draw it as Mermaid.
// scan = { frames: [{id,name}], reactions: [{nodeId,nodeName,frameId,reactions:[{trigger,actions}]}], flows: [{nodeId,name}] }

const NAV = new Set(["NAVIGATE", "OVERLAY", "SWAP"]);
const q = (s) => String(s).replace(/"/g, "'");

export function buildGraph(scan) {
  const frames = new Map(scan.frames.map(f => [f.id, f]));
  const edges = [];
  const exits = new Map();   // frameId -> has BACK or CLOSE somewhere inside
  for (const r of scan.reactions) {
    for (const re of r.reactions || []) for (const a of re.actions || (re.action ? [re.action] : [])) {
      if (a.type === "BACK" || a.type === "CLOSE") exits.set(r.frameId, true);
      if (a.type === "NODE" && a.destinationId && NAV.has(a.navigation)) {
        edges.push({ from: r.frameId, to: a.destinationId, via: r.nodeName, nodeId: r.nodeId, trigger: re.trigger && re.trigger.type, kind: a.navigation, duration: a.transition && a.transition.duration, transition: a.transition && a.transition.type, known: frames.has(a.destinationId) });
      }
    }
  }
  return { frames, edges, exits };
}

export function lint(scan) {
  const { frames, edges, exits } = buildGraph(scan), issues = [];
  const add = (level, code, message, extra = {}) => issues.push({ level, code, message, ...extra });
  const name = (id) => (frames.get(id) ? frames.get(id).name : id);

  for (const e of edges) if (!e.known) add("error", "missing-destination", `"${e.via}" in "${name(e.from)}" links to ${e.to}, which is not a top-level frame on this page (deleted, nested, or on another page).`, { nodeId: e.nodeId });

  const out = new Map(); for (const e of edges) { if (!out.has(e.from)) out.set(e.from, []); out.get(e.from).push(e); }
  const hasIn = new Set(edges.filter(e => e.known).map(e => e.to));
  for (const f of scan.frames) {
    if (!out.has(f.id) && !exits.get(f.id) && hasIn.has(f.id)) add("warn", "dead-end", `"${f.name}" can be reached but has no way out (no link, no Back, no Close).`, { frameId: f.id });
  }

  const starts = (scan.flows || []).map(s => s.nodeId).filter(id => frames.has(id));
  if (!starts.length) add("warn", "no-start", "No flow starting point is set, so the prototype has no entry. Use figma_prototype { action: 'flow', add: [...] }.");
  else {
    const seen = new Set(starts), stack = [...starts];
    while (stack.length) { const id = stack.pop(); for (const e of out.get(id) || []) if (e.known && !seen.has(e.to)) { seen.add(e.to); stack.push(e.to); } }
    for (const f of scan.frames) if (!seen.has(f.id) && (out.has(f.id) || hasIn.has(f.id) || exits.get(f.id))) add("warn", "unreachable", `"${f.name}" is part of the prototype but cannot be reached from any starting point.`, { frameId: f.id });
  }

  for (const e of edges) if (e.kind === "OVERLAY" && e.known && !exits.get(e.to)) add("warn", "overlay-no-close", `Overlay "${name(e.to)}" has no Close or Back action, so it cannot be dismissed (clicking outside needs the setting in Figma's UI; the API cannot set it).`, { frameId: e.to });

  for (const r of scan.reactions) {
    const seenTrig = new Map();
    for (const re of r.reactions || []) { const k = JSON.stringify(re.trigger); seenTrig.set(k, (seenTrig.get(k) || 0) + 1); }
    for (const [k, n] of seenTrig) if (n > 1) add("warn", "duplicate-trigger", `"${r.nodeName}" has ${n} reactions on the same trigger ${k}; only one will fire.`, { nodeId: r.nodeId });
  }
  for (const e of edges) if (typeof e.duration === "number" && e.duration > 0.4) add("info", "slow-transition", `"${e.via}" → "${name(e.to)}" takes ${Math.round(e.duration * 1000)} ms; UI transitions over 400 ms feel slow.`, { nodeId: e.nodeId });
  return { ok: !issues.some(i => i.level === "error"), counts: { frames: scan.frames.length, links: edges.length }, issues };
}

export function toMermaid(scan) {
  const { frames, edges } = buildGraph(scan), id = (x) => "n" + String(x).replace(/[^A-Za-z0-9]/g, "_");
  const lines = ["flowchart LR"];
  const used = new Set(); for (const e of edges) { used.add(e.from); used.add(e.to); }
  for (const f of scan.frames) if (used.has(f.id)) lines.push(`  ${id(f.id)}["${q(f.name)}"]`);
  for (const s of scan.flows || []) if (frames.has(s.nodeId)) lines.push(`  ${id(s.nodeId)}:::start`);
  const seen = new Set();
  for (const e of edges) {
    if (!e.known) continue;
    const label = [e.via, e.trigger && e.trigger.replace(/^ON_/, "").toLowerCase()].filter(Boolean).join(" · ");
    const k = `${e.from}>${e.to}>${label}`; if (seen.has(k)) continue; seen.add(k);
    lines.push(`  ${id(e.from)} ${e.kind === "OVERLAY" ? "-.->" : "-->"}|"${q(label)}"| ${id(e.to)}`);
  }
  lines.push("  classDef start fill:#34C759,color:#fff");
  return lines.join("\n");
}
