// Editing operations on subpaths. All functions are pure: they return new subpaths and never mutate the input.
import { clone, flatten, segmentCubic, bbox, transform, reverse } from "./path.js";
import { splitCubic, mul, translate, scale, rotate, cubicAt, dist, sub, add, mulS, norm, len, dot, round } from "./geom.js";
import { throughPoints } from "./shapes.js";

const isZero = (v) => !v || (Math.abs(v.x) < 1e-9 && Math.abs(v.y) < 1e-9);

function at(sps, si, ai) {
  const sp = sps[si]; if (!sp) throw new Error(`no subpath ${si}`);
  const a = sp.anchors[ai]; if (!a) throw new Error(`no anchor ${ai} in subpath ${si}`);
  return a;
}

// ── point-level edits ────────────────────────────────────────────────────────

export function moveAnchor(sps, si, ai, { x, y, dx, dy, withHandles = true }) {
  const out = clone(sps); const a = at(out, si, ai);
  a.x = x !== undefined ? x : a.x + (dx || 0);
  a.y = y !== undefined ? y : a.y + (dy || 0);
  void withHandles;   // handles are relative, so they always travel with the anchor
  return out;
}

export function setHandle(sps, si, ai, { in: inn, out: o, mirror }) {
  const out = clone(sps); const a = at(out, si, ai);
  if (inn) a.in = { x: inn.x, y: inn.y };
  if (o) a.out = { x: o.x, y: o.y };
  if (mirror === "ANGLE_AND_LENGTH") { if (inn && !o) a.out = { x: -inn.x, y: -inn.y }; if (o && !inn) a.in = { x: -o.x, y: -o.y }; }
  else if (mirror === "ANGLE") {
    if (inn && !o && a.out) { const l = len(a.out), n = norm(inn); a.out = { x: -n.x * l, y: -n.y * l }; }
    if (o && !inn && a.in) { const l = len(a.in), n = norm(o); a.in = { x: -n.x * l, y: -n.y * l }; }
  }
  if (mirror) a.mirror = mirror;
  return out;
}

export function removeHandles(sps, si, ai) {
  const out = clone(sps);
  const strip = (a) => { delete a.in; delete a.out; };
  if (ai === undefined) out[si].anchors.forEach(strip); else strip(at(out, si, ai));
  return out;
}

export function deleteAnchor(sps, si, ai) {
  const out = clone(sps); at(out, si, ai);
  out[si].anchors.splice(ai, 1);
  return out.filter(sp => sp.anchors.length > 1);
}

// Insert an anchor on the segment leaving anchor `ai`, at curve parameter t (0..1). The curve shape is preserved.
export function splitSegment(sps, si, ai, t = 0.5) {
  const out = clone(sps), sp = out[si]; at(out, si, ai);
  const n = sp.anchors.length, bi = ai + 1 < n ? ai + 1 : (sp.closed ? 0 : -1);
  if (bi < 0) throw new Error("that anchor has no outgoing segment");
  const A = sp.anchors[ai], B = sp.anchors[bi];
  const [p0, c1, c2, p3] = segmentCubic(A, B);
  const [l, r] = splitCubic(p0, c1, c2, p3, t);
  const mid = { x: l[3].x, y: l[3].y, in: sub(l[2], l[3]), out: sub(r[1], r[0]) };
  A.out = sub(l[1], l[0]); B.in = sub(r[2], r[3]);
  if (isZero(A.out)) delete A.out; if (isZero(B.in)) delete B.in;
  if (isZero(mid.in)) delete mid.in; if (isZero(mid.out)) delete mid.out;
  sp.anchors.splice(ai + 1, 0, mid);
  return out;
}

export function setClosed(sps, si, closed) {
  const out = clone(sps); at(out, si, 0); out[si].closed = !!closed; return out;
}

// Join the end of subpath `a` to the start of subpath `b` (b is reversed first if `reverseB`). Optionally merge coincident ends.
export function join(sps, a, b, { reverseB = false, tolerance = 1e-6 } = {}) {
  const out = clone(sps);
  if (a === b) { out[a].closed = true; return out; }
  const A = out[a], B = reverseB ? reverse(out[b]) : out[b];
  const last = A.anchors[A.anchors.length - 1], first = B.anchors[0];
  if (dist(last, first) <= tolerance) { if (first.out) last.out = first.out; B.anchors.shift(); }
  A.anchors.push(...B.anchors);
  out.splice(b, 1);
  return out;
}

export function reverseSubpath(sps, si) { const out = clone(sps); at(out, si, 0); out[si] = reverse(out[si]); return out; }

export function setCornerRadius(sps, si, ai, radius) {
  const out = clone(sps);
  if (ai === undefined) out[si].anchors.forEach(a => { a.cornerRadius = radius; }); else at(out, si, ai).cornerRadius = radius;
  return out;
}

// ── whole-path edits ─────────────────────────────────────────────────────────

export function transformPaths(sps, matrix) { return transform(sps, matrix); }

// Align the bounding box of the paths inside a frame of (w, h): horizontal left|center|right, vertical top|middle|bottom.
export function align(sps, { width, height, h = "center", v = "middle" }) {
  const b = bbox(sps);
  const dx = h === "left" ? -b.x : h === "right" ? width - b.x - b.width : (width - b.width) / 2 - b.x;
  const dy = v === "top" ? -b.y : v === "bottom" ? height - b.y - b.height : (height - b.height) / 2 - b.y;
  return transform(sps, translate(dx, dy));
}

// Mirror across a vertical (axis "x" at position `at`) or horizontal axis. mode "copy" keeps the original too.
export function mirror(sps, { axis = "x", at: pos, mode = "copy" }) {
  const b = bbox(sps);
  const p = pos ?? (axis === "x" ? b.x + b.width : b.y + b.height);
  const m = axis === "x" ? [-1, 0, 0, 1, 2 * p, 0] : [1, 0, 0, -1, 0, 2 * p];
  const flipped = transform(sps, m).map(sp => (m[0] * m[3] < 0 ? reverse(sp) : sp));   // keep winding consistent
  return mode === "replace" ? flipped : [...clone(sps), ...flipped];
}

// N copies rotated around (cx, cy). `startAngle` offsets the first copy.
export function radialRepeat(sps, { count = 6, cx, cy, startAngle = 0 }) {
  const b = bbox(sps), ox = cx ?? b.x + b.width / 2, oy = cy ?? b.y + b.height / 2;
  const out = [];
  for (let i = 0; i < count; i++) out.push(...transform(sps, rotate(startAngle + (360 / count) * i, ox, oy)));
  return out;
}

// Grid or linear array. Spacing is the step between copies' origins.
export function gridRepeat(sps, { columns = 3, rows = 1, dx = 0, dy = 0, rotation = 0, scaleStep = 1 }) {
  const out = []; let k = 0;
  for (let r = 0; r < rows; r++) for (let c = 0; c < columns; c++, k++) {
    let m = translate(dx * c, dy * r);
    if (rotation || scaleStep !== 1) { const b = bbox(sps); m = mul(m, mul(rotate(rotation * k, b.x + b.width / 2, b.y + b.height / 2), scale(scaleStep ** k))); }
    out.push(...transform(sps, m));
  }
  return out;
}

// ── fitting: smooth and simplify ─────────────────────────────────────────────

// Schneider's algorithm ("An Algorithm for Automatically Fitting Digitized Curves", Graphics Gems 1990):
// fit one or more cubic Beziers through points within `error` pixels.
function chordParams(P) { const u = [0]; for (let i = 1; i < P.length; i++) u.push(u[i - 1] + dist(P[i], P[i - 1])); return u.map(v => v / (u[u.length - 1] || 1)); }
const B = [(t) => (1 - t) ** 3, (t) => 3 * t * (1 - t) ** 2, (t) => 3 * t * t * (1 - t), (t) => t ** 3];
function generate(P, u, t1, t2) {
  const p0 = P[0], p3 = P[P.length - 1];
  let c00 = 0, c01 = 0, c11 = 0, x0 = 0, x1 = 0;
  for (let i = 0; i < P.length; i++) {
    const a1 = mulS(t1, B[1](u[i])), a2 = mulS(t2, B[2](u[i]));
    c00 += dot(a1, a1); c01 += dot(a1, a2); c11 += dot(a2, a2);
    const tmp = sub(P[i], add(mulS(p0, B[0](u[i]) + B[1](u[i])), mulS(p3, B[2](u[i]) + B[3](u[i]))));
    x0 += dot(a1, tmp); x1 += dot(a2, tmp);
  }
  const det = c00 * c11 - c01 * c01, seg = dist(p0, p3);
  let al = Math.abs(det) > 1e-12 ? (x0 * c11 - x1 * c01) / det : 0, ar = Math.abs(det) > 1e-12 ? (c00 * x1 - c01 * x0) / det : 0;
  const eps = 1e-6 * seg;
  if (al < eps || ar < eps) { al = ar = seg / 3; }
  return [p0, add(p0, mulS(t1, al)), add(p3, mulS(t2, ar)), p3];
}
function maxError(P, u, bez) {
  let worst = 0, at = Math.floor(P.length / 2);
  for (let i = 1; i < P.length - 1; i++) { const d = dist(cubicAt(bez[0], bez[1], bez[2], bez[3], u[i]), P[i]); if (d >= worst) { worst = d; at = i; } }
  return [worst, at];
}
function reparam(P, u, bez) {
  return u.map((ui, i) => {
    const [p0, p1, p2, p3] = bez;
    const q = cubicAt(p0, p1, p2, p3, ui), mt = 1 - ui;
    const d1 = { x: 3 * (mt * mt * (p1.x - p0.x) + 2 * mt * ui * (p2.x - p1.x) + ui * ui * (p3.x - p2.x)), y: 3 * (mt * mt * (p1.y - p0.y) + 2 * mt * ui * (p2.y - p1.y) + ui * ui * (p3.y - p2.y)) };
    const d2 = { x: 6 * (mt * (p2.x - 2 * p1.x + p0.x) + ui * (p3.x - 2 * p2.x + p1.x)), y: 6 * (mt * (p2.y - 2 * p1.y + p0.y) + ui * (p3.y - 2 * p2.y + p1.y)) };
    const diff = sub(q, P[i]), num = dot(diff, d1), den = dot(d1, d1) + dot(diff, d2);
    return Math.abs(den) < 1e-12 ? ui : Math.min(1, Math.max(0, ui - num / den));
  });
}
function fit(P, t1, t2, error, out) {
  if (P.length === 2) { const d = dist(P[0], P[1]) / 3; out.push([P[0], add(P[0], mulS(t1, d)), add(P[1], mulS(t2, d)), P[1]]); return; }
  let u = chordParams(P), bez = generate(P, u, t1, t2), [err, split] = maxError(P, u, bez);
  if (err < error) { out.push(bez); return; }
  if (err < error * error * 16) for (let i = 0; i < 4; i++) { u = reparam(P, u, bez); bez = generate(P, u, t1, t2); [err, split] = maxError(P, u, bez); if (err < error) { out.push(bez); return; } }
  const center = norm(sub(P[split - 1], P[split + 1]));
  fit(P.slice(0, split + 1), t1, center, error, out);
  fit(P.slice(split), mulS(center, -1), t2, error, out);
}

export function fitPolyline(points, error = 1) {
  const P = points.filter((p, i) => i === 0 || dist(p, points[i - 1]) > 1e-9);
  if (P.length < 2) return { closed: false, anchors: P.map(p => ({ ...p })) };
  const t1 = norm(sub(P[1], P[0])), t2 = norm(sub(P[P.length - 2], P[P.length - 1]));
  const segs = []; fit(P, t1, t2, error, segs);
  const anchors = [{ x: segs[0][0].x, y: segs[0][0].y }];
  for (const [p0, c1, c2, p3] of segs) {
    const last = anchors[anchors.length - 1]; last.out = sub(c1, p0);
    anchors.push({ x: p3.x, y: p3.y, in: sub(c2, p3) });
  }
  anchors.forEach(a => { if (a.in && isZero(a.in)) delete a.in; if (a.out && isZero(a.out)) delete a.out; });
  return { closed: false, anchors };
}

// Re-fit each subpath with fewer anchors within `tolerance`. Closed paths are cut at the anchor furthest from the centroid.
export function simplify(sps, tolerance = 1) {
  return sps.map(sp => {
    const pts = flatten(sp, 24);
    if (sp.closed) {
      const c = pts.reduce((s, p) => add(s, p), { x: 0, y: 0 }); const cc = mulS(c, 1 / pts.length);
      let k = 0, best = -1; pts.forEach((p, i) => { const d = dist(p, cc); if (d > best) { best = d; k = i; } });
      const ring = [...pts.slice(k, -1), ...pts.slice(0, k + 1)];
      const fitted = fitPolyline(ring.length > 1 ? ring : pts, tolerance);
      const A = fitted.anchors, f = A[0], l = A[A.length - 1];
      if (dist(f, l) < 1e-6) { if (l.in) f.in = l.in; A.pop(); }
      return { closed: true, anchors: A };
    }
    return { ...fitPolyline(pts, tolerance), closed: false };
  });
}

// Make corners flow: replace handles with Catmull-Rom tangents through the existing anchors (keeps anchor positions).
export function smooth(sps, { tension = 0.5, only } = {}) {
  return sps.map((sp, si) => {
    if (only !== undefined && only !== si) return clone([sp])[0];
    return throughPoints(sp.anchors.map(a => ({ x: a.x, y: a.y })), { closed: sp.closed, tension })[0];
  });
}

// Approximate parallel curve at distance `d` (positive = to the right of travel direction in screen space).
// Method: sample, shift along the normal, refit. Good for strokes, outlines and inset shapes; not an exact offset.
export function offset(sps, d, { tolerance = 0.5, samples = 24 } = {}) {
  return sps.map(sp => {
    const pts = flatten(sp, samples), n = pts.length;
    const norms = pts.map((p, i) => {
      const prev = pts[i === 0 ? (sp.closed ? n - 2 : 0) : i - 1], next = pts[i === n - 1 ? (sp.closed ? 1 : n - 1) : i + 1];
      const t = norm(sub(next, prev)); return { x: -t.y, y: t.x };
    });
    const moved = pts.map((p, i) => ({ x: p.x + norms[i].x * d, y: p.y + norms[i].y * d }));
    const res = sp.closed ? simplify([{ closed: true, anchors: moved.slice(0, -1) }], tolerance)[0] : fitPolyline(moved, tolerance);
    return res;
  });
}

export function pathLength(sp, perSegment = 32) {
  const pts = flatten(sp, perSegment); let L = 0; for (let i = 1; i < pts.length; i++) L += dist(pts[i], pts[i - 1]); return round(L, 3);
}

export function stats(sps) {
  const b = bbox(sps);
  return { subpaths: sps.length, anchors: sps.reduce((s, sp) => s + sp.anchors.length, 0), curved: sps.reduce((s, sp) => s + sp.anchors.filter(a => !isZero(a.in) || !isZero(a.out)).length, 0), closed: sps.filter(s => s.closed).length, bbox: { x: round(b.x), y: round(b.y), width: round(b.width), height: round(b.height) }, length: round(sps.reduce((s, sp) => s + pathLength(sp), 0)) };
}
