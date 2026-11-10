// Parametric shapes. Every function returns subpaths (see path.js) in absolute coordinates.
// Curves are cubic Beziers with offsets relative to the anchor.
import { parseSvgPath, reverse } from "./path.js";

const K = 0.5522847498307936;   // circle -> cubic constant (4/3 * tan(pi/8))
const poly = (pts, closed = true) => ({ closed, anchors: pts.map(p => ({ x: p[0], y: p[1] })) });
const rad = (d) => d * Math.PI / 180;

export function polygon({ cx = 0, cy = 0, radius = 50, sides = 6, rotation = -90 }) {
  const n = Math.max(3, Math.round(sides));
  return [poly(Array.from({ length: n }, (_, i) => { const a = rad(rotation + (360 / n) * i); return [cx + radius * Math.cos(a), cy + radius * Math.sin(a)]; }))];
}

export function star({ cx = 0, cy = 0, outer = 50, inner, ratio = 0.5, points = 5, rotation = -90 }) {
  const n = Math.max(3, Math.round(points)), ri = inner ?? outer * ratio;
  return [poly(Array.from({ length: n * 2 }, (_, i) => { const a = rad(rotation + (180 / n) * i), r = i % 2 ? ri : outer; return [cx + r * Math.cos(a), cy + r * Math.sin(a)]; }))];
}

// Ellipse or arc/ring-sector. angles in degrees clockwise from +x (screen space, y down).
export function ellipse({ cx = 0, cy = 0, rx = 50, ry = rx, start = 0, end = 360, innerRatio = 0 }) {
  const sweep = Math.min(360, Math.max(-360, end - start)), full = Math.abs(sweep) >= 359.999;
  const n = full ? 4 : Math.max(1, Math.ceil(Math.abs(sweep) / 90 - 1e-9));
  const step = rad(full ? 90 * Math.sign(sweep || 1) : sweep / n);
  const pt = (a, r1, r2) => ({ x: cx + r1 * Math.cos(a), y: cy + r2 * Math.sin(a) });
  const arc = (r1, r2, a0, st, count) => {
    const k = (4 / 3) * Math.tan(st / 4);   // sign follows the direction of travel
    const A = [];
    for (let i = 0; i <= count; i++) {
      const a = a0 + st * i, p = pt(a, r1, r2);
      const d = { x: -r1 * Math.sin(a) * k, y: r2 * Math.cos(a) * k };
      const an = { x: p.x, y: p.y, in: { x: -d.x, y: -d.y }, out: { x: d.x, y: d.y } };
      A.push(an);
    }
    return A;
  };
  const a0 = rad(start);
  if (full) {
    const A = arc(rx, ry, a0, step, 4); A.pop();
    const out = [{ closed: true, anchors: A }];
    if (innerRatio > 0) { const B = arc(rx * innerRatio, ry * innerRatio, a0, -step, 4); B.pop(); out.push({ closed: true, anchors: B }); }
    return out;
  }
  const outer = arc(rx, ry, a0, step, n);
  delete outer[0].in; delete outer[n].out;
  if (innerRatio > 0) {
    const inner = arc(rx * innerRatio, ry * innerRatio, a0 + step * n, -step, n);
    delete inner[0].in; delete inner[n].out;
    return [{ closed: true, anchors: [...outer, ...inner] }];
  }
  return [{ closed: false, anchors: outer }];
}

// Rectangle with per-corner radii [tl, tr, br, bl]. smoothing 0..1 stretches the curve (iOS-style continuity).
export function roundRect({ x = 0, y = 0, width = 100, height = 100, radius = 0, smoothing = 0 }) {
  const lim = Math.min(width, height) / 2;
  const r = (Array.isArray(radius) ? radius : [radius, radius, radius, radius]).map(v => Math.max(0, Math.min(v, lim)));
  if (r.every(v => v === 0)) return [poly([[x, y], [x + width, y], [x + width, y + height], [x, y + height]])];
  const s = 1 + Math.max(0, Math.min(1, smoothing)) * 0.528;   // 1.528 is the iOS superellipse extension
  const [tl, tr, br, bl] = r;
  const A = [];
  const corner = (cx, cy, dx1, dy1, dx2, dy2, rr) => {
    // enter along (dx1,dy1) direction travel, leave along (dx2,dy2); the corner point is (cx,cy)
    if (rr === 0) { A.push({ x: cx, y: cy }); return; }
    const e = Math.min(rr * s, Math.min(width, height));
    const k = (1 - K) * e;
    A.push({ x: cx - dx1 * e, y: cy - dy1 * e, out: { x: dx1 * (e - k), y: dy1 * (e - k) } });
    A.push({ x: cx + dx2 * e, y: cy + dy2 * e, in: { x: -dx2 * (e - k), y: -dy2 * (e - k) } });
  };
  corner(x + width, y, 1, 0, 0, 1, tr);
  corner(x + width, y + height, 0, 1, -1, 0, br);
  corner(x, y + height, -1, 0, 0, -1, bl);
  corner(x, y, 0, -1, 1, 0, tl);
  return [{ closed: true, anchors: A }];
}

export function line({ x = 0, y = 0, length = 100, angle = 0, x2, y2 }) {
  if (x2 !== undefined && y2 !== undefined) return [poly([[x, y], [x2, y2]], false)];
  const a = rad(angle);
  return [poly([[x, y], [x + length * Math.cos(a), y + length * Math.sin(a)]], false)];
}

// Closed smooth curve through points (Catmull-Rom -> cubic). tension 0.5 = standard.
export function throughPoints(points, { closed = true, tension = 0.5 } = {}) {
  const P = points.map(p => (Array.isArray(p) ? { x: p[0], y: p[1] } : p));
  const n = P.length; if (n < 2) return [{ closed: false, anchors: P.map(p => ({ ...p })) }];
  const at = (i) => closed ? P[(i + n) % n] : P[Math.max(0, Math.min(n - 1, i))];
  const t = tension / 3 * 2;   // handle length factor: tension 0.5 -> 1/3 of the chord-neighbour vector
  const anchors = P.map((p, i) => {
    const prev = at(i - 1), next = at(i + 1);
    const d = { x: (next.x - prev.x) * t / 2, y: (next.y - prev.y) * t / 2 };
    const a = { x: p.x, y: p.y };
    if (closed || (i > 0)) a.in = { x: -d.x, y: -d.y };
    if (closed || (i < n - 1)) a.out = { x: d.x, y: d.y };
    return a;
  });
  return [{ closed, anchors }];
}

// Organic closed blob: n control points on a noisy circle, deterministic from `seed`.
export function blob({ cx = 0, cy = 0, radius = 50, points = 8, variance = 0.3, seed = 1 }) {
  let s = (seed >>> 0) || 1; const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  const pts = Array.from({ length: Math.max(3, points) }, (_, i) => { const a = (Math.PI * 2 * i) / points, r = radius * (1 - variance / 2 + rnd() * variance); return [cx + r * Math.cos(a), cy + r * Math.sin(a)]; });
  return throughPoints(pts, { closed: true });
}

// Superellipse |x/a|^n + |y/b|^n = 1 sampled and fitted; n=4-5 reads as an app-icon "squircle".
export function squircle({ x = 0, y = 0, width = 100, height = 100, n = 5, samples = 32 }) {
  const cx = x + width / 2, cy = y + height / 2, a = width / 2, b = height / 2;
  const pts = Array.from({ length: samples }, (_, i) => {
    const t = (Math.PI * 2 * i) / samples, c = Math.cos(t), s = Math.sin(t);
    return [cx + a * Math.sign(c) * Math.abs(c) ** (2 / n), cy + b * Math.sign(s) * Math.abs(s) ** (2 / n)];
  });
  return throughPoints(pts, { closed: true });
}

// Sine-like wave: anchors sit on the crests and troughs with horizontal handles.
export function wave({ x = 0, y = 0, width = 200, amplitude = 20, wavelength = 50, startUp = true }) {
  const half = wavelength / 2, count = Math.max(1, Math.round(width / half)), step = width / count, h = step * 0.3642;
  const anchors = Array.from({ length: count + 1 }, (_, i) => {
    const up = (i % 2 === 0) === startUp;
    const a = { x: x + step * i, y: y + (up ? -amplitude : amplitude) };
    if (i > 0) a.in = { x: -h, y: 0 };
    if (i < count) a.out = { x: h, y: 0 };
    return a;
  });
  return [{ closed: false, anchors }];
}

export function spiral({ cx = 0, cy = 0, turns = 3, startRadius = 2, endRadius = 50, steps = 0 }) {
  const n = steps || Math.max(8, Math.round(turns * 16));
  const pts = Array.from({ length: n + 1 }, (_, i) => { const t = i / n, a = Math.PI * 2 * turns * t, r = startRadius + (endRadius - startRadius) * t; return [cx + r * Math.cos(a), cy + r * Math.sin(a)]; });
  return throughPoints(pts, { closed: false });
}

export function gear({ cx = 0, cy = 0, outer = 50, inner = 40, teeth = 12, hole = 0.3, toothWidth = 0.5 }) {
  const n = Math.max(4, Math.round(teeth)), pts = [];
  for (let i = 0; i < n; i++) {
    const base = (Math.PI * 2 * i) / n, pitch = (Math.PI * 2) / n, w = pitch * toothWidth * 0.5, g = pitch * 0.5 - w * 0.5;
    for (const [a, r] of [[base - g, inner], [base - w * 0.5, outer], [base + w * 0.5, outer], [base + g, inner]]) pts.push([cx + r * Math.cos(a - Math.PI / 2), cy + r * Math.sin(a - Math.PI / 2)]);
  }
  const body = poly(pts, true);
  const out = [body];
  if (hole > 0) out.push(...ellipse({ cx, cy, rx: inner * hole, ry: inner * hole }).map(reverse));
  return out;
}

export function arrow({ x = 0, y = 0, length = 100, headSize = 20, thickness = 8, angle = 0 }) {
  const t = thickness / 2, hs = Math.min(headSize, length), hw = Math.max(headSize * 0.6, t * 2);
  const pts = [[0, -t], [length - hs, -t], [length - hs, -hw], [length, 0], [length - hs, hw], [length - hs, t], [0, t]];
  const a = rad(angle), c = Math.cos(a), s = Math.sin(a);
  return [poly(pts.map(([px, py]) => [x + px * c - py * s, y + px * s + py * c]))];
}

// Curated SVG-defined icons-as-shapes. 24-unit box, scaled to width/height at (x,y).
const LIB = {
  heart: "M12 21 C 4 14 2 10 2 7 C 2 4 4.5 2 7 2 C 9 2 11 3.2 12 5 C 13 3.2 15 2 17 2 C 19.5 2 22 4 22 7 C 22 10 20 14 12 21 Z",
  cloud: "M6.5 19 C 3.5 19 1.5 16.8 1.5 14.2 C 1.5 11.8 3.3 9.9 5.6 9.6 C 6.3 6.6 8.9 4.5 12 4.5 C 15.3 4.5 18 6.8 18.5 9.9 C 21 10.2 22.5 12 22.5 14.4 C 22.5 17 20.6 19 18 19 Z",
  leaf: "M4 20 C 4 10 10 4 21 3 C 20 14 14 20 4 20 Z M4 20 C 8 15 11 12 15 9",
  shield: "M12 2 L21 5.5 L21 11 C 21 16.5 17 20.5 12 22 C 7 20.5 3 16.5 3 11 L3 5.5 Z",
  bubble: "M4 3 L20 3 C 21.1 3 22 3.9 22 5 L22 15 C 22 16.1 21.1 17 20 17 L12 17 L7 22 L7 17 L4 17 C 2.9 17 2 16.1 2 15 L2 5 C 2 3.9 2.9 3 4 3 Z",
  drop: "M12 2 C 12 2 5 10 5 15 C 5 18.9 8.1 22 12 22 C 15.9 22 19 18.9 19 15 C 19 10 12 2 12 2 Z",
  moon: "M20 14.5 C 18.8 15.1 17.4 15.5 16 15.5 C 11.3 15.5 7.5 11.7 7.5 7 C 7.5 5.6 7.9 4.2 8.5 3 C 4.8 4.1 2 7.6 2 11.7 C 2 16.8 6.2 21 11.3 21 C 15.4 21 18.9 18.2 20 14.5 Z",
  bolt: "M13 2 L4 14 L11 14 L10 22 L20 9 L13 9 Z",
  check: "M4 12.5 L9.5 18 L20 6.5",
  cross: "M5 5 L19 19 M19 5 L5 19",
  plus: "M12 4 L12 20 M4 12 L20 12",
  chevron: "M9 4 L17 12 L9 20",
  pin: "M12 22 C 12 22 4.5 14.5 4.5 9.5 C 4.5 5.4 7.9 2 12 2 C 16.1 2 19.5 5.4 19.5 9.5 C 19.5 14.5 12 22 12 22 Z",
};
export const LIBRARY_NAMES = Object.keys(LIB);
export function library({ name, x = 0, y = 0, width = 24, height }) {
  const d = LIB[name]; if (!d) throw new Error(`unknown library shape "${name}" (have: ${LIBRARY_NAMES.join(", ")})`);
  const sp = parseSvgPath(d), h = height ?? width, sx = width / 24, sy = h / 24;
  return sp.map(s => ({ closed: s.closed, anchors: s.anchors.map(a => { const o = { ...a, x: x + a.x * sx, y: y + a.y * sy }; if (a.in) o.in = { x: a.in.x * sx, y: a.in.y * sy }; if (a.out) o.out = { x: a.out.x * sx, y: a.out.y * sy }; return o; }) }));
}
