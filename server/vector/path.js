// The path model used by every vector tool.
//
//   subpath = { closed: boolean, anchors: [ { x, y, in?: {x,y}, out?: {x,y}, cornerRadius?, cap?, join?, mirror? } ] }
//
// `in` and `out` are handle offsets RELATIVE to the anchor (what a pen tool shows), absent = 0.
// A segment from anchor i to anchor j is the cubic  P0 = a_i,  C1 = a_i + out_i,  C2 = a_j + in_j,  P1 = a_j.
// That is exactly Figma's vectorNetwork: vertices + segments whose tangentStart/tangentEnd are offsets.
import { apply, applyVec, cubicAt, cubicExtrema, round } from "./geom.js";

const Z = { x: 0, y: 0 };
const h = (v) => v || Z;
const isZero = (v) => !v || (Math.abs(v.x) < 1e-9 && Math.abs(v.y) < 1e-9);

// ── SVG path data -> subpaths ────────────────────────────────────────────────

// SVG elliptical arc (endpoint form) to cubic Beziers, per the SVG implementation notes.
export function arcToCubics(x1, y1, rx, ry, phiDeg, fa, fs, x2, y2) {
  if (x1 === x2 && y1 === y2) return [];
  rx = Math.abs(rx); ry = Math.abs(ry);
  if (rx === 0 || ry === 0) return [[{ x: x1, y: y1 }, { x: x1, y: y1 }, { x: x2, y: y2 }, { x: x2, y: y2 }]];
  const phi = (phiDeg % 360) * Math.PI / 180, cp = Math.cos(phi), sp = Math.sin(phi);
  const dx = (x1 - x2) / 2, dy = (y1 - y2) / 2;
  const x1p = cp * dx + sp * dy, y1p = -sp * dx + cp * dy;
  const lam = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (lam > 1) { const s = Math.sqrt(lam); rx *= s; ry *= s; }
  const num = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p;
  const den = rx * rx * y1p * y1p + ry * ry * x1p * x1p;
  const co = (fa === fs ? -1 : 1) * Math.sqrt(Math.max(0, num / den));
  const cxp = co * (rx * y1p / ry), cyp = co * (-ry * x1p / rx);
  const cx = cp * cxp - sp * cyp + (x1 + x2) / 2, cy = sp * cxp + cp * cyp + (y1 + y2) / 2;
  const ang = (ux, uy, vx, vy) => { const a = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy); return a; };
  let th1 = ang(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
  let dth = ang((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
  if (!fs && dth > 0) dth -= 2 * Math.PI; else if (fs && dth < 0) dth += 2 * Math.PI;
  const n = Math.max(1, Math.ceil(Math.abs(dth) / (Math.PI / 2) - 1e-9));
  const step = dth / n, k = (4 / 3) * Math.tan(step / 4);
  const pt = (t) => ({ x: cp * rx * Math.cos(t) - sp * ry * Math.sin(t) + cx, y: sp * rx * Math.cos(t) + cp * ry * Math.sin(t) + cy });
  const dpt = (t) => ({ x: -cp * rx * Math.sin(t) - sp * ry * Math.cos(t), y: -sp * rx * Math.sin(t) + cp * ry * Math.cos(t) });
  const out = [];
  let t = th1;
  for (let i = 0; i < n; i++) {
    const p0 = pt(t), p3 = pt(t + step), d0 = dpt(t), d3 = dpt(t + step);
    out.push([p0, { x: p0.x + k * d0.x, y: p0.y + k * d0.y }, { x: p3.x - k * d3.x, y: p3.y - k * d3.y }, i === n - 1 ? { x: x2, y: y2 } : p3]);
    t += step;
  }
  return out;
}

function tokenize(d) {
  const re = /([MmLlHhVvCcSsQqTtAaZz])|([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)/g;
  const out = []; let m;
  while ((m = re.exec(d)) !== null) out.push(m[1] ? { cmd: m[1] } : { num: parseFloat(m[2]) });
  return out;
}

// SVG arc flags may be written without separators ("a1 1 0 00.5.5"); split those out as we read.
function readNumbers(tokens, i, count, flagsAt) {
  const vals = [];
  while (vals.length < count) {
    const t = tokens[i];
    if (!t || t.num === undefined) throw new Error("path data: expected a number");
    vals.push(t.num); i++;
  }
  return { vals, next: i };
}

export function parseSvgPath(d) {
  const tokens = tokenize(String(d));
  const subpaths = [];
  let segs = null, start = null, cur = { x: 0, y: 0 }, lastC = null, lastQ = null, prevCmd = "";
  const flush = (closed) => {
    if (!segs || segs.length === 0) { segs = null; return; }
    subpaths.push(segsToSubpath(segs, start, closed)); segs = null;
  };
  let i = 0, cmd = null;
  while (i < tokens.length) {
    if (tokens[i].cmd) { cmd = tokens[i].cmd; i++; if (cmd === "Z" || cmd === "z") { if (segs) { flush(true); } cur = start ? { ...start } : cur; prevCmd = "Z"; lastC = lastQ = null; continue; } }
    else if (cmd === null) throw new Error("path data must start with a command");
    else if (cmd === "M") cmd = "L"; else if (cmd === "m") cmd = "l";   // extra coordinate pairs after M are implicit L
    const rel = cmd === cmd.toLowerCase(); const C = cmd.toUpperCase();
    const bx = rel ? cur.x : 0, by = rel ? cur.y : 0;
    const need = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7 }[C];
    if (need === undefined) throw new Error("unknown path command " + cmd);
    let vals;
    if (C === "A") {
      // rx ry rot flag flag x y — flags are single characters and may be glued to the next number
      const a = tokens.slice(i, i + 7);
      if (a.length < 7 || a.some(t => t.num === undefined)) throw new Error("path data: bad arc");
      vals = a.map(t => t.num); i += 7;
    } else { const r = readNumbers(tokens, i, need); vals = r.vals; i = r.next; }
    if (C === "M") {
      flush(false);
      cur = { x: bx + vals[0], y: by + vals[1] }; start = { ...cur }; segs = []; lastC = lastQ = null;
    } else {
      if (!segs) { segs = []; start = { ...cur }; }
      if (C === "L") { const p = { x: bx + vals[0], y: by + vals[1] }; segs.push([cur, cur, p, p]); cur = p; lastC = lastQ = null; }
      else if (C === "H") { const p = { x: rel ? cur.x + vals[0] : vals[0], y: cur.y }; segs.push([cur, cur, p, p]); cur = p; lastC = lastQ = null; }
      else if (C === "V") { const p = { x: cur.x, y: rel ? cur.y + vals[0] : vals[0] }; segs.push([cur, cur, p, p]); cur = p; lastC = lastQ = null; }
      else if (C === "C") { const c1 = { x: bx + vals[0], y: by + vals[1] }, c2 = { x: bx + vals[2], y: by + vals[3] }, p = { x: bx + vals[4], y: by + vals[5] }; segs.push([cur, c1, c2, p]); cur = p; lastC = c2; lastQ = null; }
      else if (C === "S") { const c1 = lastC && /[CcSs]/.test(prevCmd) ? { x: 2 * cur.x - lastC.x, y: 2 * cur.y - lastC.y } : { ...cur }; const c2 = { x: bx + vals[0], y: by + vals[1] }, p = { x: bx + vals[2], y: by + vals[3] }; segs.push([cur, c1, c2, p]); cur = p; lastC = c2; lastQ = null; }
      else if (C === "Q" || C === "T") {
        let q;
        if (C === "Q") q = { x: bx + vals[0], y: by + vals[1] };
        else q = lastQ && /[QqTt]/.test(prevCmd) ? { x: 2 * cur.x - lastQ.x, y: 2 * cur.y - lastQ.y } : { ...cur };
        const p = C === "Q" ? { x: bx + vals[2], y: by + vals[3] } : { x: bx + vals[0], y: by + vals[1] };
        segs.push([cur, { x: cur.x + (2 / 3) * (q.x - cur.x), y: cur.y + (2 / 3) * (q.y - cur.y) }, { x: p.x + (2 / 3) * (q.x - p.x), y: p.y + (2 / 3) * (q.y - p.y) }, p]);
        cur = p; lastQ = q; lastC = null;
      } else if (C === "A") {
        const p = { x: bx + vals[5], y: by + vals[6] };
        const cubics = arcToCubics(cur.x, cur.y, vals[0], vals[1], vals[2], vals[3] ? 1 : 0, vals[4] ? 1 : 0, p.x, p.y);
        if (cubics.length === 0) { /* zero-length arc */ } else for (const c of cubics) segs.push(c);
        cur = p; lastC = lastQ = null;
      }
    }
    prevCmd = cmd;
  }
  flush(false);
  return subpaths;
}

function segsToSubpath(segs, start, closed) {
  const anchors = [{ x: segs[0][0].x, y: segs[0][0].y }];
  const rel = (c, p) => ({ x: c.x - p.x, y: c.y - p.y });
  for (const [p0, c1, c2, p1] of segs) {
    const last = anchors[anchors.length - 1];
    const o = rel(c1, p0); if (!isZero(o)) last.out = o;
    const a = { x: p1.x, y: p1.y }; const inn = rel(c2, p1); if (!isZero(inn)) a.in = inn;
    anchors.push(a);
  }
  // A closed path that ends where it started: the last anchor IS the first one.
  const first = anchors[0], last = anchors[anchors.length - 1];
  if (closed && anchors.length > 1 && Math.abs(first.x - last.x) < 1e-9 && Math.abs(first.y - last.y) < 1e-9) {
    if (last.in) first.in = last.in;
    anchors.pop();
  }
  return { closed: !!closed, anchors };
}

// ── subpaths -> SVG path data ────────────────────────────────────────────────

export function segmentCubic(a, b) {
  return [{ x: a.x, y: a.y }, { x: a.x + h(a.out).x, y: a.y + h(a.out).y }, { x: b.x + h(b.in).x, y: b.y + h(b.in).y }, { x: b.x, y: b.y }];
}

export function toSvgPath(subpaths, precision = 3) {
  const n = (v) => String(round(v, precision));
  const out = [];
  for (const sp of subpaths) {
    const A = sp.anchors; if (A.length === 0) continue;
    out.push("M " + n(A[0].x) + " " + n(A[0].y));
    const seg = (a, b) => {
      if (isZero(a.out) && isZero(b.in)) out.push("L " + n(b.x) + " " + n(b.y));
      else { const [, c1, c2] = segmentCubic(a, b); out.push("C " + n(c1.x) + " " + n(c1.y) + " " + n(c2.x) + " " + n(c2.y) + " " + n(b.x) + " " + n(b.y)); }
    };
    for (let i = 1; i < A.length; i++) seg(A[i - 1], A[i]);
    if (sp.closed) { if (A.length > 1 && (!isZero(A[A.length - 1].out) || !isZero(A[0].in))) seg(A[A.length - 1], A[0]); out.push("Z"); }
  }
  return out.join(" ");
}

// ── subpaths <-> Figma vectorNetwork ─────────────────────────────────────────

const VERTEX_PROPS = ["cornerRadius", "strokeCap", "strokeJoin", "handleMirroring"];
const ANCHOR_TO_VERTEX = { cornerRadius: "cornerRadius", cap: "strokeCap", join: "strokeJoin", mirror: "handleMirroring" };
const VERTEX_TO_ANCHOR = { cornerRadius: "cornerRadius", strokeCap: "cap", strokeJoin: "join", handleMirroring: "mirror" };

export function toNetwork(subpaths, { windingRule = "NONZERO", fill = true } = {}) {
  const vertices = [], segments = [], loops = [];
  for (const sp of subpaths) {
    const base = vertices.length, A = sp.anchors;
    if (A.length === 0) continue;
    for (const a of A) {
      const v = { x: a.x, y: a.y };
      for (const [ak, vk] of Object.entries(ANCHOR_TO_VERTEX)) if (a[ak] !== undefined) v[vk] = a[ak];
      vertices.push(v);
    }
    const segIdx = [];
    const seg = (i, j) => {
      const s = { start: base + i, end: base + j };
      if (!isZero(A[i].out)) s.tangentStart = { x: A[i].out.x, y: A[i].out.y };
      if (!isZero(A[j].in)) s.tangentEnd = { x: A[j].in.x, y: A[j].in.y };
      segIdx.push(segments.length); segments.push(s);
    };
    for (let i = 1; i < A.length; i++) seg(i - 1, i);
    if (sp.closed && A.length > 1) { seg(A.length - 1, 0); loops.push(segIdx); }
  }
  const net = { vertices, segments };
  if (fill && loops.length) net.regions = [{ windingRule, loops }];
  return net;
}

export function fromNetwork(net) {
  const V = net.vertices || [], S = net.segments || [];
  const adj = V.map(() => []);
  S.forEach((s, i) => { adj[s.start].push(i); adj[s.end].push(i); });
  const used = new Array(S.length).fill(false);
  const anchorOf = (vi) => {
    const v = V[vi], a = { x: v.x, y: v.y };
    for (const k of VERTEX_PROPS) if (v[k] !== undefined && v[k] !== null && typeof v[k] !== "symbol") a[VERTEX_TO_ANCHOR[k]] = v[k];
    return a;
  };
  const tan = (t) => (t && (t.x || t.y) ? { x: t.x || 0, y: t.y || 0 } : undefined);
  const subpaths = [];
  const walk = (startV) => {
    const anchors = [anchorOf(startV)]; let cur = startV, closed = false;
    for (;;) {
      const si = adj[cur].find(i => !used[i]);
      if (si === undefined) break;
      used[si] = true;
      const s = S[si], fwd = s.start === cur;
      const next = fwd ? s.end : s.start;
      const o = tan(fwd ? s.tangentStart : s.tangentEnd), inn = tan(fwd ? s.tangentEnd : s.tangentStart);
      if (o) anchors[anchors.length - 1].out = o;
      if (next === startV && anchors.length > 0 && (anchors.length > 1 || s.start === s.end)) {
        if (inn) anchors[0].in = inn;
        closed = true; break;
      }
      const a = anchorOf(next); if (inn) a.in = inn;
      anchors.push(a); cur = next;
    }
    subpaths.push({ closed, anchors });
  };
  for (let v = 0; v < V.length; v++) if (adj[v].length === 1 && adj[v].some(i => !used[i])) walk(v);   // open ends first
  for (let v = 0; v < V.length; v++) while (adj[v].some(i => !used[i])) walk(v);                      // then loops
  // isolated vertices (no segments) are dropped: they draw nothing
  return subpaths.filter(sp => sp.anchors.length > 1 || sp.closed);
}

// ── measuring and transforming ───────────────────────────────────────────────

export function bbox(subpaths) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const take = (p) => { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); };
  for (const sp of subpaths) {
    const A = sp.anchors;
    A.forEach(take);
    const pairs = []; for (let i = 1; i < A.length; i++) pairs.push([A[i - 1], A[i]]);
    if (sp.closed && A.length > 1) pairs.push([A[A.length - 1], A[0]]);
    for (const [a, b] of pairs) { const [p0, c1, c2, p3] = segmentCubic(a, b); for (const t of cubicExtrema(p0, c1, c2, p3)) take(cubicAt(p0, c1, c2, p3, t)); }
  }
  if (x0 === Infinity) return { x: 0, y: 0, width: 0, height: 0 };
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

export function transform(subpaths, m) {
  return subpaths.map(sp => ({
    closed: sp.closed,
    anchors: sp.anchors.map(a => {
      const p = apply(m, a.x, a.y), out = { ...a, x: p.x, y: p.y };
      if (a.in) out.in = applyVec(m, a.in.x, a.in.y);
      if (a.out) out.out = applyVec(m, a.out.x, a.out.y);
      return out;
    }),
  }));
}

export function reverse(sp) {
  const A = sp.anchors.slice().reverse().map(a => { const r = { ...a }; delete r.in; delete r.out; if (a.out) r.in = a.out; if (a.in) r.out = a.in; return r; });
  return { closed: sp.closed, anchors: A };
}

export function clone(subpaths) { return JSON.parse(JSON.stringify(subpaths)); }

// Polyline approximation (for fitting, hit tests, comparison). Returns [{x,y}] per subpath.
export function flatten(sp, perSegment = 16) {
  const A = sp.anchors, pts = [];
  if (A.length === 0) return pts;
  pts.push({ x: A[0].x, y: A[0].y });
  const pairs = []; for (let i = 1; i < A.length; i++) pairs.push([A[i - 1], A[i]]);
  if (sp.closed && A.length > 1) pairs.push([A[A.length - 1], A[0]]);
  for (const [a, b] of pairs) {
    const [p0, c1, c2, p3] = segmentCubic(a, b);
    if (isZero(a.out) && isZero(b.in)) { pts.push({ x: b.x, y: b.y }); continue; }
    for (let k = 1; k <= perSegment; k++) pts.push(cubicAt(p0, c1, c2, p3, k / perSegment));
  }
  return pts;
}
