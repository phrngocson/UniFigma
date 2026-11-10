// 2D affine matrices and Bezier helpers. Matrix = [a, b, c, d, e, f] (SVG order):
//   x' = a*x + c*y + e      y' = b*x + d*y + f
// mul(m, n) applies n first, then m.
export const identity = () => [1, 0, 0, 1, 0, 0];
export const mul = (m, n) => [
  m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5],
];
export const translate = (tx, ty = 0) => [1, 0, 0, 1, tx, ty];
export const scale = (sx, sy = sx) => [sx, 0, 0, sy, 0, 0];
export const rotateRad = (r) => { const c = Math.cos(r), s = Math.sin(r); return [c, s, -s, c, 0, 0]; };
export const skew = (degX = 0, degY = 0) => [1, Math.tan(degY * Math.PI / 180), Math.tan(degX * Math.PI / 180), 1, 0, 0];
// Run `m` as if the origin were (cx, cy).
export const around = (m, cx, cy) => mul(translate(cx, cy), mul(m, translate(-cx, -cy)));
export const rotate = (deg, cx = 0, cy = 0) => around(rotateRad(deg * Math.PI / 180), cx, cy);
export const apply = (m, x, y) => ({ x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] });
export const applyVec = (m, x, y) => ({ x: m[0] * x + m[2] * y, y: m[1] * x + m[3] * y });
export const det = (m) => m[0] * m[3] - m[1] * m[2];
// Figma's relativeTransform is [[a, c, e], [b, d, f]].
export const toFigma = (m) => [[m[0], m[2], m[4]], [m[1], m[3], m[5]]];
export const fromFigma = (t) => [t[0][0], t[1][0], t[0][1], t[1][1], t[0][2], t[1][2]];

export const round = (n, p = 3) => { const k = 10 ** p; const r = Math.round(n * k) / k; return Object.is(r, -0) ? 0 : r; };
export const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
export const sub = (a, b) => ({ x: a.x - b.x, y: a.y - b.y });
export const add = (a, b) => ({ x: a.x + b.x, y: a.y + b.y });
export const mulS = (a, k) => ({ x: a.x * k, y: a.y * k });
export const dot = (a, b) => a.x * b.x + a.y * b.y;
export const len = (a) => Math.hypot(a.x, a.y);
export const norm = (a) => { const l = len(a) || 1; return { x: a.x / l, y: a.y / l }; };
export const lerp = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });

export function cubicAt(p0, p1, p2, p3, t) {
  const u = 1 - t, a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t;
  return { x: a * p0.x + b * p1.x + c * p2.x + d * p3.x, y: a * p0.y + b * p1.y + c * p2.y + d * p3.y };
}

// t values in (0,1) where the curve has an extremum on x or y (roots of the derivative).
export function cubicExtrema(p0, p1, p2, p3) {
  const ts = [];
  for (const k of ["x", "y"]) {
    const a = -p0[k] + 3 * p1[k] - 3 * p2[k] + p3[k], b = 2 * (p0[k] - 2 * p1[k] + p2[k]), c = p1[k] - p0[k];
    const A = 3 * a, B = 3 * b, C = 3 * c;
    if (Math.abs(A) < 1e-12) { if (Math.abs(B) > 1e-12) ts.push(-C / B); continue; }
    const disc = B * B - 4 * A * C;
    if (disc < 0) continue;
    const s = Math.sqrt(disc);
    ts.push((-B + s) / (2 * A), (-B - s) / (2 * A));
  }
  return ts.filter(t => t > 1e-9 && t < 1 - 1e-9);
}

// De Casteljau split. Returns [left, right], each [p0, c1, c2, p3].
export function splitCubic(p0, p1, p2, p3, t) {
  const a = lerp(p0, p1, t), b = lerp(p1, p2, t), c = lerp(p2, p3, t);
  const d = lerp(a, b, t), e = lerp(b, c, t), f = lerp(d, e, t);
  return [[p0, a, d, f], [f, e, c, p3]];
}
