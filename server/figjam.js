// Mermaid flowchart -> positioned boxes and edges for the FigJam board (handlers-parity.js figjam_draw).
// Supports: flowchart/graph with LR TD TB RL BT, node shapes [] () {} (()) [()] ([]), edges --> --- -.-> ==> with
// labels (-->|text| and -- text -->), chains (A --> B --> C), and `A & B --> C`. Sequence diagrams are not supported.

const SHAPE_OF = [
  [/^\(\((.*)\)\)$/s, "ELLIPSE"], [/^\[\((.*)\)\]$/s, "ENG_DATABASE"], [/^\(\[(.*)\]\)$/s, "ROUNDED_RECTANGLE"],
  [/^\{(.*)\}$/s, "DIAMOND"], [/^\[(.*)\]$/s, "SQUARE"], [/^\((.*)\)$/s, "ROUNDED_RECTANGLE"], [/^>(.*)\]$/s, "PARALLELOGRAM_RIGHT"],
];

const clean = (s) => String(s).trim().replace(/^"(.*)"$/s, "$1").replace(/<br\s*\/?>/gi, "\n");

function parseNode(tok, nodes) {
  const m = /^([A-Za-z0-9_\-.]+)\s*(.*)$/s.exec(tok.trim());
  if (!m) throw new Error(`cannot read node "${tok}"`);
  const id = m[1], rest = m[2].trim();
  let n = nodes.get(id);
  if (!n) { n = { id, label: id, shape: "ROUNDED_RECTANGLE" }; nodes.set(id, n); }
  if (rest) for (const [re, shape] of SHAPE_OF) { const mm = re.exec(rest); if (mm) { n.label = clean(mm[1]); n.shape = shape; break; } }
  return id;
}

const ARROW = /\s*(<?(?:-->|---|-\.->|-\.-|==>|===|--[xo>]))\s*(?:\|([^|]*)\|)?\s*|\s*--\s+([^-][^>]*?)\s+-->\s*|\s*-\.\s+([^.]*?)\s+\.->\s*/;

export function parseMermaid(text) {
  const lines = String(text).split(/\r?\n|;/).map(l => l.replace(/%%.*$/, "").trim()).filter(Boolean);
  if (!lines.length) throw new Error("empty diagram");
  const head = /^(flowchart|graph)\s*(LR|RL|TD|TB|BT)?\s*;?$/i.exec(lines[0]);
  if (!head) throw new Error(/^sequenceDiagram|^classDiagram|^stateDiagram|^erDiagram|^gantt/i.test(lines[0]) ? `only flowcharts are supported (got "${lines[0].split(/\s/)[0]}"); describe the diagram as nodes and edges instead` : "diagram must start with 'flowchart LR' or 'graph TD'");
  const direction = (head[2] || "TD").toUpperCase().replace("TB", "TD");
  const nodes = new Map(), edges = [];
  for (const line of lines.slice(1)) {
    if (/^(subgraph|end|classDef|class|style|linkStyle|click)\b/i.test(line)) continue;
    // split into node groups separated by arrows, keeping labels
    const parts = []; let rest = line.replace(/;$/, ""), m, labels = [];
    while ((m = ARROW.exec(rest)) && m.index >= 0) {
      parts.push(rest.slice(0, m.index)); labels.push(clean(m[2] ?? m[3] ?? m[4] ?? "")); rest = rest.slice(m.index + m[0].length);
    }
    parts.push(rest);
    if (parts.length < 2) { if (parts[0].trim()) parseNode(parts[0], nodes); continue; }
    const groups = parts.map(p => p.split("&").map(x => parseNode(x, nodes)));
    for (let i = 0; i < groups.length - 1; i++) for (const a of groups[i]) for (const b of groups[i + 1]) edges.push({ from: a, to: b, label: labels[i] || undefined, dashed: /-\.|\.->/.test(line) });
  }
  return { direction, nodes: [...nodes.values()], edges };
}

// Layered layout: longest path from the sources, edges that close a cycle are ignored for layering.
export function layout(graph, { gap = 60 } = {}) {
  const { nodes, edges, direction } = graph, idx = new Map(nodes.map((n, i) => [n.id, i]));
  const out = new Map(nodes.map(n => [n.id, []])), indeg = new Map(nodes.map(n => [n.id, 0]));
  const state = new Map(), forward = [];
  const dfs = (id) => { state.set(id, 1); for (const e of edges.filter(x => x.from === id)) { if (state.get(e.to) === 1) continue; forward.push(e); if (!state.get(e.to)) dfs(e.to); } state.set(id, 2); };
  for (const n of nodes) if (!state.get(n.id) && !edges.some(e => e.to === n.id && e.from !== n.id)) dfs(n.id);
  for (const n of nodes) if (!state.get(n.id)) dfs(n.id);
  for (const e of forward) { out.get(e.from).push(e.to); indeg.set(e.to, indeg.get(e.to) + 1); }
  const layer = new Map(nodes.map(n => [n.id, 0])), queue = nodes.filter(n => !indeg.get(n.id)).map(n => n.id), seen = new Set();
  const deg = new Map(indeg);
  while (queue.length) { const id = queue.shift(); seen.add(id); for (const t of out.get(id)) { layer.set(t, Math.max(layer.get(t), layer.get(id) + 1)); deg.set(t, deg.get(t) - 1); if (!deg.get(t)) queue.push(t); } }
  const size = (n) => { const lines = n.label.split("\n"), w = Math.max(...lines.map(l => l.length)); return n.shape === "DIAMOND" ? { width: Math.max(150, w * 9 + 70), height: 100 } : { width: Math.max(120, w * 9 + 40), height: 56 + 18 * (lines.length - 1) }; };
  const byLayer = new Map();
  for (const n of nodes) { const l = layer.get(n.id); if (!byLayer.has(l)) byLayer.set(l, []); byLayer.get(l).push(n); }
  const horiz = direction === "LR" || direction === "RL";
  const layers = [...byLayer.keys()].sort((a, b) => a - b);
  const extent = layers.map(l => byLayer.get(l).reduce((s, n) => s + (horiz ? size(n).height : size(n).width) + gap, -gap));
  const maxExt = Math.max(...extent, 0);
  let pos = 0; const placed = [];
  layers.forEach((l, li) => {
    const members = byLayer.get(l).sort((a, b) => idx.get(a.id) - idx.get(b.id));
    const major = Math.max(...members.map(n => (horiz ? size(n).width : size(n).height)));
    let cross = (maxExt - extent[li]) / 2;
    for (const n of members) { const s = size(n); placed.push({ ...n, ...s, x: horiz ? pos : cross, y: horiz ? cross : pos }); cross += (horiz ? s.height : s.width) + gap; }
    pos += major + gap + 20;
  });
  if (direction === "RL" || direction === "BT") { const maxPos = Math.max(...placed.map(p => (horiz ? p.x + p.width : p.y + p.height))); for (const p of placed) { if (horiz) p.x = maxPos - p.x - p.width; else p.y = maxPos - p.y - p.height; } }
  return { direction, nodes: placed, edges };
}
