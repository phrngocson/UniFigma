// figma_vector: one tool, many actions. Geometry runs here in Node (pure, unit-tested); the plugin only
// applies the finished vectorNetwork. `send(op, params)` talks to the plugin.
import { parseSvgPath, toSvgPath, toNetwork, fromNetwork, bbox, transform } from "./path.js";
import { identity, mul, translate, scale, rotate, skew, round } from "./geom.js";
import * as S from "./shapes.js";
import * as E from "./edit.js";
import { decodePng, traceImage, compareImages } from "./raster.js";

const STYLE_KEYS = ["fills", "strokes", "strokeWeight", "strokeAlign", "strokeCap", "strokeJoin", "miterLimit", "dashPattern", "opacity", "blendMode", "effects", "variableWidth", "brush", "dynamic", "name", "rotation", "parentId"];
const pickStyle = (a) => {
  const o = {};
  for (const k of STYLE_KEYS) if (a[k] !== undefined) o[k] = a[k];
  if (a.fill !== undefined && o.fills === undefined) o.fills = a.fill;       // shorthand
  if (a.stroke !== undefined && o.strokes === undefined) o.strokes = a.stroke;
  return o;
};

export const ACTIONS = ["draw_path", "draw_shape", "get_vector", "edit_vector", "stroke_style", "boolean", "flatten", "outline_stroke", "mask", "import_svg", "library", "palette", "trace_raster", "compare", "variants", "batch", "commit"];

// ── subpath construction ────────────────────────────────────────────────────

function fromPoints(points, { closed, smooth }) {
  const P = points.map(p => (Array.isArray(p) ? { x: p[0], y: p[1] } : p));
  if (P.some(p => typeof p.x !== "number" || typeof p.y !== "number")) throw new Error("points must be [x, y] pairs or { x, y, in?, out? } anchors");
  if (smooth && P.every(p => !p.in && !p.out)) return S.throughPoints(P, { closed: !!closed, tension: typeof smooth === "number" ? smooth : 0.5 });
  return [{ closed: !!closed, anchors: P.map(p => ({ ...p })) }];
}

function subpathsFromArgs(a) {
  if (a.d) return parseSvgPath(a.d);
  if (a.subpaths) return a.subpaths.map(sp => ({ closed: !!sp.closed, anchors: sp.anchors }));
  if (a.points) return fromPoints(a.points, a);
  throw new Error("give the drawing as d (SVG path data), points, or subpaths [{ closed, anchors }]");
}

const SHAPES = {
  polygon: S.polygon, star: S.star, ellipse: S.ellipse, circle: (o) => S.ellipse({ ...o, ry: o.rx ?? o.radius, rx: o.rx ?? o.radius }),
  arc: (o) => S.ellipse({ start: 0, end: 180, ...o }), ring: (o) => S.ellipse({ innerRatio: 0.6, ...o }),
  rect: S.roundRect, rounded_rect: S.roundRect, line: S.line, blob: S.blob, squircle: S.squircle, wave: S.wave, spiral: S.spiral,
  gear: S.gear, arrow: S.arrow, smooth_curve: (o) => S.throughPoints(o.points, o), library: S.library,
};

function shapeSubpaths(a) {
  const make = SHAPES[a.shape];
  if (!make) throw new Error(`unknown shape "${a.shape}". Shapes: ${Object.keys(SHAPES).join(", ")}`);
  const { shape, action, ...rest } = a;
  const out = make({ ...(rest.params || {}), ...rest });
  return out;
}

// ── the edit pipeline ───────────────────────────────────────────────────────

function matrixFromSpec(o, sps) {
  const b = bbox(sps);
  const around = o.around === "center" || o.around === undefined ? [b.x + b.width / 2, b.y + b.height / 2] : o.around;
  let m = identity();
  const sc = o.scale === undefined ? null : Array.isArray(o.scale) ? o.scale : [o.scale, o.scale];
  const fx = o.flipX ? -1 : 1, fy = o.flipY ? -1 : 1;
  if (sc || o.flipX || o.flipY) m = mul(scale((sc ? sc[0] : 1) * fx, (sc ? sc[1] : 1) * fy), m);
  if (o.skew) m = mul(skew(o.skew[0] || 0, o.skew[1] || 0), m);
  if (o.rotate) m = mul(rotate(o.rotate, 0, 0), m);
  // apply the linear part about `around`, then the translation
  const lin = [m[0], m[1], m[2], m[3], 0, 0];
  const t = translate(around[0], around[1]);
  const back = translate(-around[0], -around[1]);
  let full = mul(t, mul(lin, back));
  if (o.translate) full = mul(translate(o.translate[0] || 0, o.translate[1] || 0), full);
  if (o.matrix) full = o.matrix;
  return full;
}

export function applyOps(sps, ops = []) {
  let cur = sps;
  for (const [i, o] of ops.entries()) {
    const si = o.sub ?? 0, ai = o.anchor;
    try {
      switch (o.op) {
        case "move": cur = E.moveAnchor(cur, si, ai, o); break;
        case "delete": cur = E.deleteAnchor(cur, si, ai); break;
        case "split": cur = E.splitSegment(cur, si, ai, o.t ?? 0.5); break;
        case "handle": cur = E.setHandle(cur, si, ai, o); break;
        case "remove_handles": cur = E.removeHandles(cur, si, ai); break;
        case "close": cur = E.setClosed(cur, si, true); break;
        case "open": cur = E.setClosed(cur, si, false); break;
        case "join": cur = E.join(cur, o.a ?? 0, o.b ?? 1, o); break;
        case "reverse": cur = E.reverseSubpath(cur, si); break;
        case "corner_radius": cur = E.setCornerRadius(cur, si, ai, o.radius); break;
        case "smooth": cur = E.smooth(cur, o); break;
        case "simplify": cur = E.simplify(cur, o.tolerance ?? 1); break;
        case "offset": cur = E.offset(cur, o.distance ?? 1, o); break;
        case "transform": cur = transform(cur, matrixFromSpec(o, cur)); break;
        case "align": cur = E.align(cur, o); break;
        case "mirror": cur = E.mirror(cur, o); break;
        case "radial_repeat": cur = E.radialRepeat(cur, o); break;
        case "grid_repeat": cur = E.gridRepeat(cur, o); break;
        default: throw new Error(`unknown op "${o.op}"`);
      }
    } catch (e) { throw new Error(`ops[${i}] (${o.op}): ${e.message}`); }
  }
  return cur;
}

// ── plugin round trips ──────────────────────────────────────────────────────

// Figma shrinks a vector's box to its geometry, so hand it a network whose top-left is (0,0).
function packNetwork(sps, { windingRule = "NONZERO", fill = true } = {}) {
  const b = bbox(sps);
  const moved = transform(sps, translate(-b.x, -b.y));
  return { network: toNetwork(moved, { windingRule, fill }), origin: { x: b.x, y: b.y }, size: { width: b.width, height: b.height } };
}

async function create(send, sps, a) {
  const { network, origin } = packNetwork(sps, { windingRule: a.windingRule, fill: a.filled !== false });
  const at = a.at || (a.x !== undefined || a.y !== undefined ? { x: a.x ?? origin.x, y: a.y ?? origin.y } : origin);
  return send("vector_create", { network, x: at.x, y: at.y, ...pickStyle(a) });
}

async function readVector(send, id) {
  const raw = await send("vector_get", { id });
  const subpaths = fromNetwork(raw.network);
  return { raw, subpaths };
}

const summary = (r) => r && typeof r === "object" ? r : { result: r };

// ── actions ─────────────────────────────────────────────────────────────────

const handlers = {
  async draw_path(a, send) {
    let sps = subpathsFromArgs(a);
    if (a.ops) sps = applyOps(sps, a.ops);
    return summary(await create(send, sps, a));
  },

  async draw_shape(a, send) {
    let sps = shapeSubpaths(a);
    if (a.ops) sps = applyOps(sps, a.ops);
    return summary(await create(send, sps, { ...a, name: a.name ?? a.shape }));
  },

  async library(a, send) {
    if (!a.name) return { shapes: S.LIBRARY_NAMES, usage: "figma_vector { action: 'library', name: 'heart', width: 48, x, y, fills }" };
    return handlers.draw_shape({ ...a, shape: "library", name: a.layerName ?? a.name }, send);
  },

  async get_vector(a, send) {
    const id = a.nodeId || a.id; if (!id) throw new Error("nodeId is required");
    const { raw, subpaths } = await readVector(send, id);
    const out = { id: raw.id, name: raw.name, x: raw.x, y: raw.y, width: raw.width, height: raw.height, rotation: raw.rotation, d: toSvgPath(subpaths), stats: E.stats(subpaths), strokeWeight: raw.strokeWeight, strokeCap: raw.strokeCap, strokeJoin: raw.strokeJoin, fills: raw.fills, strokes: raw.strokes, variableWidth: raw.variableWidthStrokeProperties, complex: raw.complexStrokeProperties };
    if (a.detail === "anchors" || a.detail === "full") out.subpaths = subpaths.map(sp => ({ closed: sp.closed, anchors: sp.anchors.map(an => ({ ...an, x: round(an.x), y: round(an.y) })) }));
    if (a.detail === "full") out.network = raw.network;
    return out;
  },

  async edit_vector(a, send) {
    const id = a.nodeId || a.id; if (!id) throw new Error("nodeId is required");
    const { raw, subpaths } = await readVector(send, id);
    const edited = applyOps(subpaths, a.ops || []);
    const { network, origin } = packNetwork(edited, { windingRule: a.windingRule, fill: a.filled !== false });
    let target = id;
    if (a.copy) { const c = await send("clone", { id, x: (raw.x ?? 0) + (a.dx ?? 0), y: (raw.y ?? 0) + (a.dy ?? 0), parentId: a.parentId }); target = c.id; }
    return summary(await send("vector_set", { id: target, network, offset: origin, ...pickStyle(a) }));
  },

  async stroke_style(a, send) {
    const ids = a.nodeIds || (a.nodeId || a.id ? [a.nodeId || a.id] : []);
    if (!ids.length) throw new Error("nodeId or nodeIds is required");
    return send("vector_style", { nodeIds: ids, ...pickStyle(a) });
  },

  async boolean(a, send) { return send("vector_boolean", { nodeIds: a.nodeIds, op: a.op, flatten: a.flatten, ...pickStyle(a) }); },
  async flatten(a, send) { return send("vector_flatten", { nodeIds: a.nodeIds, id: a.nodeId, name: a.name }); },
  async outline_stroke(a, send) { return send("vector_outline_stroke", { id: a.nodeId || a.id, name: a.name, removeOriginal: a.removeOriginal }); },
  async mask(a, send) { return send("vector_mask", { nodeIds: a.nodeIds, maskType: a.maskType, name: a.name }); },
  async import_svg(a, send) {
    if (!a.svg && !a.d) throw new Error("svg (markup) or d (path data) is required");
    if (a.d && !a.svg) return handlers.draw_path(a, send);
    return send("vector_import_svg", { svg: a.svg, x: a.x, y: a.y, width: a.width, height: a.height, name: a.name, parentId: a.parentId });
  },
  async commit(a, send) { return send("vector_commit", {}); },

  async palette(a) { return paletteFrom(a); },

  // Image -> vector. Source: a Figma node (rendered to PNG) or a base64 PNG in `image`.
  async trace_raster(a, send) {
    let img, scaleOut = 1, origin = { x: a.x ?? 0, y: a.y ?? 0 };
    if (a.image) img = decodePng(a.image);
    else if (a.nodeId || a.id) {
      const id = a.nodeId || a.id, px = a.resolution ?? 2;
      const shot = await send("screenshot", { id, scale: px });
      if (!shot || !shot.dataUrl) throw new Error("could not render the node to an image");
      img = decodePng(shot.dataUrl); scaleOut = 1 / px;
      if (a.x === undefined) { try { const d = await send("get_node_detail", { id }); origin = { x: (d.x ?? 0) + (d.width ?? 0) + 40, y: d.y ?? 0 }; } catch { /* keep 0,0 */ } }
    } else throw new Error("give nodeId (a node to render) or image (base64 PNG)");
    const layers = traceImage(img, { colors: a.colors ?? 2, threshold: a.threshold ?? 128, tolerance: a.tolerance ?? 1.2, minArea: a.minArea ?? 4, scale: scaleOut, keepBackground: a.keepBackground });
    if (!layers.length) return { traced: [], note: "nothing found: try another threshold, or more colors" };
    const created = [];
    for (const [i, l] of layers.entries()) {
      const moved = transform(l.subpaths, translate(origin.x, origin.y));
      const r = await create(send, moved, { ...a, windingRule: "EVENODD", fills: a.fills ?? l.color, name: (a.name ?? "trace") + (layers.length > 1 ? "-" + (i + 1) : ""), x: undefined, y: undefined });
      created.push({ id: r.id, color: l.color, anchors: l.subpaths.reduce((n, sp) => n + sp.anchors.length, 0) });
    }
    return { traced: created, pixels: { width: img.width, height: img.height } };
  },

  // Score how close a node looks to a reference (another node or a base64 PNG) and return a heat map.
  async compare(a, send) {
    const id = a.nodeId || a.id; if (!id) throw new Error("nodeId is required");
    const px = a.resolution ?? 1;
    const shot = await send("screenshot", { id, scale: px });
    let ref;
    if (a.referenceImage) ref = decodePng(a.referenceImage);
    else if (a.referenceNodeId) { const r = await send("screenshot", { id: a.referenceNodeId, scale: px }); ref = decodePng(r.dataUrl); }
    else throw new Error("give referenceNodeId or referenceImage (base64 PNG)");
    const res = compareImages(decodePng(shot.dataUrl), ref, { grid: a.grid ?? 4 });
    const { heatmap, ...rest } = res;
    return { ...rest, hint: "red = differs; fix the worst regions with edit_vector, then compare again", _images: [heatmap.toString("base64")] };
  },

  // N variations of a shape: numeric params in `vary` ([min,max]) are sampled per variant, laid out on a grid.
  async variants(a, send) {
    const { count = 6, columns = 3, gap = 24, vary = {}, seed = 1, action, ...rest } = a;
    let st = (seed >>> 0) || 1; const rnd = () => { st = (st * 1664525 + 1013904223) >>> 0; return st / 4294967296; };
    const made = [];
    for (let i = 0; i < count; i++) {
      const p = { ...rest }; for (const [k, [lo, hi]] of Object.entries(vary)) p[k] = lo + (hi - lo) * rnd();
      if (p.shape === "blob" && vary.seed === undefined) p.seed = i + 1 + seed * 100;
      const sps = shapeSubpaths(p); made.push({ sps, p });
    }
    const cw = Math.max(...made.map(m => bbox(m.sps).width)), ch = Math.max(...made.map(m => bbox(m.sps).height));
    const ox = a.x ?? 0, oy = a.y ?? 0, out = [];
    for (const [i, m] of made.entries()) {
      const b = bbox(m.sps), col = i % columns, row = Math.floor(i / columns);
      const r = await create(send, m.sps, { ...m.p, x: ox + col * (cw + gap) + (cw - b.width) / 2, y: oy + row * (ch + gap) + (ch - b.height) / 2, name: (a.name ?? a.shape) + "-" + (i + 1) });
      out.push({ id: r.id, params: Object.fromEntries(Object.keys(vary).map(k => [k, round(m.p[k], 3)])) });
    }
    return { variants: out };
  },

  async batch(a, send, ctx) {
    if (!Array.isArray(a.steps) || !a.steps.length) throw new Error("steps: [{ action, ... }] is required");
    const results = [];
    for (const [i, step] of a.steps.entries()) {
      try { results.push(await runAction(step, send, ctx)); }
      catch (e) { throw new Error(`steps[${i}] (${step.action}): ${e.message}. Done before the failure: ${JSON.stringify(results)}`); }
    }
    await send("vector_commit", {}).catch(() => {});
    return { steps: results };
  },
};

async function runAction(args, send, ctx) {
  const h = handlers[args.action];
  if (!h) throw new Error(`unknown action "${args.action}". Actions: ${ACTIONS.join(", ")}`);
  return h(args, send, ctx);
}

// ── colour harmony ──────────────────────────────────────────────────────────

function hexToHsl(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || ""); if (!m) throw new Error(`base must be a #rrggbb colour, got ${JSON.stringify(hex)}`);
  const n = parseInt(m[1], 16), r = (n >> 16) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, d = mx - mn;
  let h = 0, s = 0;
  if (d) { s = d / (1 - Math.abs(2 * l - 1)); h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; h *= 60; if (h < 0) h += 360; }
  return [h, s, l];
}
function hslToHex(h, s, l) {
  h = ((h % 360) + 360) % 360; s = Math.min(1, Math.max(0, s)); l = Math.min(1, Math.max(0, l));
  const c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = l - c / 2;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return "#" + [r, g, b].map(v => Math.round((v + m) * 255).toString(16).padStart(2, "0")).join("");
}
const lum = (hex) => { const n = parseInt(hex.slice(1), 16); const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(n >> 16) + 0.7152 * f((n >> 8) & 255) + 0.0722 * f(n & 255); };
export const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return round((x + 0.05) / (y + 0.05), 2); };

export function paletteFrom({ base, scheme = "analogous", count = 5, background = "#ffffff" }) {
  const [h, s, l] = hexToHsl(base);
  const offs = { analogous: [-30, -15, 0, 15, 30], complementary: [0, 180], triadic: [0, 120, 240], tetradic: [0, 90, 180, 270], split: [0, 150, 210], monochrome: [0, 0, 0, 0, 0] }[scheme];
  if (!offs) throw new Error("scheme must be analogous, complementary, triadic, tetradic, split or monochrome");
  const colors = (scheme === "monochrome"
    ? Array.from({ length: count }, (_, i) => hslToHex(h, s, 0.15 + (0.75 * i) / Math.max(1, count - 1)))
    : offs.slice(0, count).map(o => hslToHex(h + o, s, l)));
  return { scheme, colors: colors.map(c => ({ hex: c, contrastOn: { background, ratio: contrast(c, background), AA_text: contrast(c, background) >= 4.5, AA_large: contrast(c, background) >= 3 } })) };
}

// ── entry point ─────────────────────────────────────────────────────────────

export async function runVector(args, send) {
  if (!args || !args.action) throw new Error(`'action' is required. Actions: ${ACTIONS.join(", ")}`);
  const result = await runAction(args, send, {});
  return result;
}
