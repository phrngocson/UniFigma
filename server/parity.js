// Tool front-ends for the official-MCP parity set: figma_export, figma_figjam, figma_codeconnect.
import { exportAssets } from "./export.js";
import { parseMermaid, layout } from "./figjam.js";

export async function runExport(a, send, ctx) {
  const items = a.items || (a.nodeIds || (a.nodeId ? [a.nodeId] : [])).map((id, i) => ({ id, name: a.names && a.names[i] }));
  return exportAssets({ items: items.map(i => (typeof i === "string" ? { id: i } : i)), format: a.format, scale: a.scale, dir: a.dir, overwrite: a.overwrite, outlineText: a.outlineText }, send, ctx);
}

export async function runFigjam(a, send) {
  switch (a.action) {
    case "read": return send("figjam_read", { limit: a.limit });
    case "draw": {
      if (!Array.isArray(a.nodes) || !a.nodes.length) throw new Error("nodes: [{ id, label, x, y, shape?, color? }] is required");
      return send("figjam_draw", { nodes: a.nodes, edges: a.edges || [] });
    }
    case "diagram": {
      if (!a.mermaid) throw new Error("mermaid (flowchart text) is required");
      const g = layout(parseMermaid(a.mermaid), { gap: a.gap });
      const ox = a.x || 0, oy = a.y || 0;
      const r = await send("figjam_draw", { nodes: g.nodes.map(n => ({ id: n.id, label: n.label, shape: n.shape, x: n.x + ox, y: n.y + oy, width: n.width, height: n.height, color: a.colors && a.colors[n.id] })), edges: g.edges });
      return { ...r, direction: g.direction, drawn: { nodes: g.nodes.length, edges: g.edges.length } };
    }
    default: throw new Error("action must be diagram, draw or read");
  }
}

export async function runCodeConnect(a, send) {
  const id = a.nodeId || a.id;
  switch (a.action) {
    case "set": if (!id) throw new Error("nodeId (a COMPONENT or COMPONENT_SET) is required"); return send("cc_set", { id, file: a.file, exportName: a.exportName, import: a.import, props: a.props, example: a.example, framework: a.framework });
    case "clear": return send("cc_set", { id, clear: true });
    case "get": if (!id) throw new Error("nodeId (a component or an instance) is required"); return send("cc_get", { id });
    case "list": return send("cc_list", {});
    default: throw new Error("action must be set, get, list or clear");
  }
}

export async function runImportHtml(a, send, ctx = {}) {
  const { captureHtml } = await import("./html-import/capture.js");
  const { toSpec, deliver, countSpecs } = await import("./html-import/convert.js");
  const cap = await captureHtml({ html: a.html, file: a.file, url: a.url, selector: a.selector, width: a.width || 1280, height: a.height || 800, maxNodes: a.maxNodes || 1500, cwd: ctx.cwd, env: ctx.env });
  const warnings = new Set(Object.entries(cap.warnings || {}).map(([k, n]) => `${k} (${n}x)`));
  const specs = toSpec(cap.tree, cap.tree.x, cap.tree.y, warnings);
  const root = specs[0];
  root.name = a.name || "HTML import"; root.x = a.x ?? 0; root.y = a.y ?? 0; root.clipsContent = true;
  if (!root.fill) root.fill = "#FFFFFF";
  const total = countSpecs(root);
  const res = await deliver(root, send, { parentId: a.parentId });
  return { id: res.root.id, name: root.name, size: { width: Math.round(cap.width), height: Math.round(cap.height) }, nodes: total, calls: res.calls, warnings: [...warnings], note: "Layout is reproduced with absolute positions (no auto layout); fonts that are not installed in Figma fall back to Inter; ::before/::after, CSS transforms, video, canvas and url() backgrounds are not imported." };
}
