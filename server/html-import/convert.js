// Captured DOM boxes -> figma create specs, and chunked delivery to the plugin (import_tree).
// Coordinates are absolute to the capture root; each child is made relative to its parent frame.

const WEIGHT = { 100: "Thin", 200: "Light", 300: "Light", 400: "Regular", 500: "Medium", 600: "SemiBold", 700: "Bold", 800: "ExtraBold", 900: "ExtraBold" };
const r1 = (n) => Math.round(n * 100) / 100;

// Split on commas that are not inside parentheses.
export function splitTop(s) {
  const out = []; let depth = 0, cur = "";
  for (const ch of s) { if (ch === "(") depth++; if (ch === ")") depth--; if (ch === "," && depth === 0) { out.push(cur.trim()); cur = ""; } else cur += ch; }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

const DIRS = { "to top": 0, "to right": 90, "to bottom": 180, "to left": 270, "to top right": 45, "to right top": 45, "to bottom right": 135, "to right bottom": 135, "to bottom left": 225, "to left bottom": 225, "to top left": 315, "to left top": 315 };

// linear-gradient(135deg, rgb(..) 0%, rgb(..) 100%) -> { type, angle, stops } in figma_write terms (angle 90 = top to bottom).
export function parseGradient(css) {
  const m = /^(repeating-)?(linear|radial)-gradient\((.*)\)$/s.exec(css.trim());
  if (!m) return null;
  const parts = splitTop(m[3]);
  let angle = 180, first = 0;
  if (m[2] === "linear") {
    const head = parts[0];
    if (/deg$/.test(head)) { angle = parseFloat(head); first = 1; } else if (DIRS[head] !== undefined) { angle = DIRS[head]; first = 1; }
  } else if (!/^(rgb|#|hsl|[a-z]+\s*\d*%?$)/i.test(parts[0]) || /circle|ellipse|at |closest|farthest/.test(parts[0])) first = 1;
  const stops = parts.slice(first).map(p => { const mm = /^(.*?)(?:\s+(-?[\d.]+)%)?$/.exec(p.trim()); return { color: mm[1].trim(), pos: mm[2] === undefined ? null : Math.max(0, Math.min(1, parseFloat(mm[2]) / 100)) }; });
  if (stops.length < 2) return null;
  stops.forEach((s, i) => { if (s.pos === null) s.pos = i / (stops.length - 1); });
  // CSS angle 0deg = up, clockwise; the plugin's angle 90 = top to bottom (angle 0 = left to right): plugin = css - 90
  return { type: m[2] === "linear" ? "LINEAR_GRADIENT" : "RADIAL_GRADIENT", angle: ((angle - 90) % 360 + 360) % 360, stops: stops.map(s => ({ pos: r1(s.pos), color: s.color })) };
}

export function parseShadows(css) {
  const out = [];
  for (const one of splitTop(css)) {
    const inset = /\binset\b/.test(one), rest = one.replace(/\binset\b/, "").trim();
    const colorMatch = /(rgba?\([^)]*\)|#[0-9a-f]{3,8}|[a-z]+)/i.exec(rest), nums = (rest.replace(colorMatch ? colorMatch[0] : "", "").match(/-?[\d.]+px|-?\d+(?:\.\d+)?/g) || []).map(parseFloat);
    if (nums.length < 2) continue;
    out.push({ type: inset ? "INNER_SHADOW" : "DROP_SHADOW", color: colorMatch ? colorMatch[0] : "#000000", offset: { x: nums[0], y: nums[1] }, radius: nums[2] || 0, spread: nums[3] || 0 });
  }
  return out;
}

const hasColor = (c) => c && !/rgba\(\s*\d+,\s*\d+,\s*\d+,\s*0\s*\)/.test(c) && c !== "transparent";

function boxSpec(n, px, py, warnings) {
  const spec = { type: "FRAME", name: n.name, x: r1(n.x - px), y: r1(n.y - py), width: Math.max(r1(n.w), 0.01), height: Math.max(r1(n.h), 0.01), clipsContent: !!n.clip };
  const grad = n.bgImage && parseGradient(n.bgImage);
  if (n.bgImage && !grad) warnings.add("a gradient could not be parsed and was dropped");
  if (grad) spec.fill = grad; else if (n.bg) spec.fill = n.bg;
  if (n.opacity !== undefined && n.opacity < 1) spec.opacity = n.opacity;
  const [tl, tr, br, bl] = n.radius || [0, 0, 0, 0];
  if (tl === tr && tr === br && br === bl) { if (tl) spec.cornerRadius = r1(tl); }
  else { spec.topLeftRadius = r1(tl); spec.topRightRadius = r1(tr); spec.bottomRightRadius = r1(br); spec.bottomLeftRadius = r1(bl); }
  if (n.shadow) { const e = parseShadows(n.shadow); if (e.length) spec.effects = e; }
  const sides = (n.sides || []).map(s => (s.w > 0 && s.s !== "none" && s.s !== "hidden" && hasColor(s.c) ? s : null));
  const extra = [];
  if (sides.length === 4 && sides.every(s => s && s.w === sides[0].w && s.c === sides[0].c && s.s === sides[0].s)) {
    spec.stroke = sides[0].c; spec.strokeWeight = sides[0].w; spec.strokeAlign = "INSIDE";
    if (sides[0].s === "dashed") spec.strokeDashPattern = [sides[0].w * 3, sides[0].w * 2]; else if (sides[0].s === "dotted") spec.strokeDashPattern = [sides[0].w, sides[0].w * 2];
  } else {
    // single-side borders (a bottom rule, a left accent) become thin rectangles inside the box
    const [t, r, b, l] = sides;
    if (t) extra.push({ type: "RECTANGLE", name: "border-top", x: 0, y: 0, width: spec.width, height: t.w, fill: t.c });
    if (b) extra.push({ type: "RECTANGLE", name: "border-bottom", x: 0, y: r1(spec.height - b.w), width: spec.width, height: b.w, fill: b.c });
    if (l) extra.push({ type: "RECTANGLE", name: "border-left", x: 0, y: 0, width: l.w, height: spec.height, fill: l.c });
    if (r) extra.push({ type: "RECTANGLE", name: "border-right", x: r1(spec.width - r.w), y: 0, width: r.w, height: spec.height, fill: r.c });
  }
  return { spec, extra };
}

function textSpec(n, px, py) {
  const f = n.font, spec = { type: "TEXT", name: n.text.slice(0, 40), content: n.text, x: r1(n.x - px), y: r1(n.y - py), fontSize: f.size || 14, fontWeight: WEIGHT[Math.round((f.weight || 400) / 100) * 100] || "Regular", fontColor: f.color };
  if (f.family) spec.fontFamily = f.family;
  if (f.lh) spec.lineHeight = r1(f.lh);
  if (f.ls) spec.letterSpacing = r1(f.ls);
  if (f.underline) spec.textDecoration = "UNDERLINE";
  if (f.align && f.align !== "left") spec.textAlign = f.align.toUpperCase() === "JUSTIFY" ? "JUSTIFIED" : f.align.toUpperCase();
  if (n.dim) spec.opacity = 0.5;
  if (n.lines > 1 || (f.align && f.align !== "left")) { spec.width = Math.ceil(n.w) + 1; spec.textAutoResize = "HEIGHT"; }
  return spec;
}

export function toSpec(n, px = 0, py = 0, warnings = new Set()) {
  if (n.k === "text") return [textSpec(n, px, py)];
  if (n.k === "svg") return [{ type: "SVG", name: n.name, svg: n.markup, x: r1(n.x - px), y: r1(n.y - py), width: Math.max(1, r1(n.w)), height: Math.max(1, r1(n.h)) }];
  if (n.k === "img") {
    const s = { type: "IMAGE", name: n.name, imageData: n.data, x: r1(n.x - px), y: r1(n.y - py), width: Math.max(1, r1(n.w)), height: Math.max(1, r1(n.h)), scaleMode: n.fit === "contain" ? "FIT" : "FILL" };
    const rad = n.radius || []; if (rad.length && rad.every(v => v === rad[0]) && rad[0]) s.cornerRadius = r1(rad[0]);
    return [s];
  }
  const { spec, extra } = boxSpec(n, px, py, warnings);
  spec.children = [];
  for (const k of n.kids || []) spec.children.push(...toSpec(k, n.x, n.y, warnings));
  spec.children.push(...extra);
  return [spec];
}

export const countSpecs = (s) => 1 + (s.children || []).reduce((a, c) => a + countSpecs(c), 0);

// Deliver a spec tree in chunks the plugin can build in one call; oversized subtrees are created node by node.
export async function deliver(spec, send, { parentId, chunk = 300 } = {}) {
  let calls = 0, nodes = 0;
  async function put(s, pid) {
    const total = countSpecs(s);
    if (total <= chunk) { calls++; nodes += total; return send("import_tree", { parentId: pid, tree: s }); }
    const { children, ...self } = s;
    calls++; nodes++;
    const made = await send("import_tree", { parentId: pid, tree: self });
    for (const c of children || []) await put(c, made.id);
    return made;
  }
  const root = await put(spec, parentId);
  return { root, calls, nodes };
}
