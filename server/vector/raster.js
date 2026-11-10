// Raster helpers: a small PNG codec (no dependencies), image tracing to vector paths, and image comparison.
import zlib from "node:zlib";

// ── PNG ──────────────────────────────────────────────────────────────────────
const SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const crcTable = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };

export function decodePng(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(String(input).replace(/^data:image\/\w+;base64,/, ""), "base64");
  if (buf.length < 8 || !buf.subarray(0, 8).equals(SIG)) throw new Error("not a PNG image");
  let pos = 8, w = 0, h = 0, depth = 0, ctype = 0, interlace = 0, plte = null, trns = null; const idat = [];
  while (pos + 8 <= buf.length) {
    const len = buf.readUInt32BE(pos), type = buf.toString("latin1", pos + 4, pos + 8), data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === "IHDR") { w = data.readUInt32BE(0); h = data.readUInt32BE(4); depth = data[8]; ctype = data[9]; interlace = data[12]; }
    else if (type === "PLTE") plte = data; else if (type === "tRNS") trns = data; else if (type === "IDAT") idat.push(data); else if (type === "IEND") break;
    pos += 12 + len;
  }
  if (!w || !h) throw new Error("PNG has no header");
  if (depth !== 8) throw new Error(`only 8-bit PNG is supported (got ${depth}-bit); export from Figma at 1x-4x gives 8-bit`);
  if (interlace) throw new Error("interlaced PNG is not supported");
  const ch = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[ctype]; if (!ch) throw new Error("unsupported PNG colour type " + ctype);
  const raw = zlib.inflateSync(Buffer.concat(idat)), stride = w * ch, px = Buffer.alloc(h * stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)), row = y * stride;
    for (let i = 0; i < stride; i++) {
      const a = i >= ch ? px[row + i - ch] : 0, b = y ? px[row - stride + i] : 0, c = i >= ch && y ? px[row - stride + i - ch] : 0;
      let v = src[i];
      if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      else if (f !== 0) throw new Error("bad PNG filter " + f);
      px[row + i] = v & 255;
    }
  }
  const out = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    let r, g, b, a = 255;
    if (ctype === 0) { r = g = b = px[i]; } else if (ctype === 2) { r = px[i * 3]; g = px[i * 3 + 1]; b = px[i * 3 + 2]; }
    else if (ctype === 3) { const k = px[i]; r = plte[k * 3]; g = plte[k * 3 + 1]; b = plte[k * 3 + 2]; if (trns && k < trns.length) a = trns[k]; }
    else if (ctype === 4) { r = g = b = px[i * 2]; a = px[i * 2 + 1]; } else { r = px[i * 4]; g = px[i * 4 + 1]; b = px[i * 4 + 2]; a = px[i * 4 + 3]; }
    out[i * 4] = r; out[i * 4 + 1] = g; out[i * 4 + 2] = b; out[i * 4 + 3] = a;
  }
  return { width: w, height: h, data: out };
}

// `filter` 0-4 applies that PNG row filter (real encoders mix them; tests use it to cover the decoder).
export function encodePng({ width, height, data }, filter = 0) {
  const chunk = (type, body) => { const t = Buffer.from(type, "latin1"), len = Buffer.alloc(4); len.writeUInt32BE(body.length); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, body]))); return Buffer.concat([len, t, body, crc]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc(height * (width * 4 + 1));
  const stride = width * 4;
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = filter;
    for (let i = 0; i < stride; i++) {
      const v = data[y * stride + i], a = i >= 4 ? data[y * stride + i - 4] : 0, b = y ? data[(y - 1) * stride + i] : 0, c = i >= 4 && y ? data[(y - 1) * stride + i - 4] : 0;
      let p = 0;
      if (filter === 1) p = a; else if (filter === 2) p = b; else if (filter === 3) p = (a + b) >> 1;
      else if (filter === 4) { const q = a + b - c, pa = Math.abs(q - a), pb = Math.abs(q - b), pc = Math.abs(q - c); p = pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      raw[y * (stride + 1) + 1 + i] = (v - p) & 255;
    }
  }
  return Buffer.concat([SIG, chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

// ── tracing ──────────────────────────────────────────────────────────────────

// Flatten transparency onto white so transparent areas read as background.
function lumaAndColor(img) {
  const { width: w, height: h, data } = img, n = w * h, rgb = new Uint8Array(n * 3), luma = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = data[i * 4 + 3] / 255;
    for (let k = 0; k < 3; k++) rgb[i * 3 + k] = Math.round(data[i * 4 + k] * a + 255 * (1 - a));
    luma[i] = 0.2126 * rgb[i * 3] + 0.7152 * rgb[i * 3 + 1] + 0.0722 * rgb[i * 3 + 2];
  }
  return { rgb, luma };
}

// k-means on RGB. Init is farthest-point (deterministic): start from pixel 0's colour, then repeatedly take the
// sampled pixel furthest from every chosen centre, so small coloured shapes on a big white field still get a cluster.
function quantize(rgb, n, k) {
  const stepS = Math.max(1, Math.floor(n / 20000)), sample = [];
  for (let i = 0; i < n; i += stepS) sample.push(i);
  const dist2 = (i, c) => (rgb[i * 3] - c[0]) ** 2 + (rgb[i * 3 + 1] - c[1]) ** 2 + (rgb[i * 3 + 2] - c[2]) ** 2;
  let cent = [[rgb[0], rgb[1], rgb[2]]];
  while (cent.length < k) {
    let best = -1, bi = 0;
    for (const i of sample) { let d = Infinity; for (const c of cent) d = Math.min(d, dist2(i, c)); if (d > best) { best = d; bi = i; } }
    if (best < 30) break;   // nothing left that is meaningfully different
    cent.push([rgb[bi * 3], rgb[bi * 3 + 1], rgb[bi * 3 + 2]]);
  }
  k = cent.length;
  const label = new Uint8Array(n);
  for (let it = 0; it < 6; it++) {
    const sum = cent.map(() => [0, 0, 0, 0]);
    for (let i = 0; i < n; i++) {
      let best = 0, bd = Infinity;
      for (let j = 0; j < k; j++) { const d = dist2(i, cent[j]); if (d < bd) { bd = d; best = j; } }
      label[i] = best; const t = sum[best]; t[0] += rgb[i * 3]; t[1] += rgb[i * 3 + 1]; t[2] += rgb[i * 3 + 2]; t[3]++;
    }
    cent = cent.map((c, j) => (sum[j][3] ? [sum[j][0] / sum[j][3], sum[j][1] / sum[j][3], sum[j][2] / sum[j][3]] : c));
  }
  return { label, cent };
}

// Boundary of a binary mask as closed loops of pixel-corner points, inside on the left of travel.
function maskLoops(mask, w, h) {
  const at = (x, y) => (x >= 0 && y >= 0 && x < w && y < h && mask[y * w + x] ? 1 : 0);
  const next = new Map(), key = (x, y) => y * (w + 1) + x;
  const add = (x0, y0, x1, y1) => { const k = key(x0, y0); (next.get(k) || next.set(k, []).get(k)).push([x1, y1]); };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (mask[y * w + x]) {
    if (!at(x, y - 1)) add(x, y, x + 1, y);          // top edge, travelling right
    if (!at(x + 1, y)) add(x + 1, y, x + 1, y + 1);  // right edge, down
    if (!at(x, y + 1)) add(x + 1, y + 1, x, y + 1);  // bottom edge, left
    if (!at(x - 1, y)) add(x, y + 1, x, y);          // left edge, up
  }
  const loops = [];
  for (const [startKey, outs] of next) {
    while (outs.length) {
      const sx = startKey % (w + 1), sy = Math.floor(startKey / (w + 1));
      const pts = [{ x: sx, y: sy }]; let [cx, cy] = outs.pop(), px = sx, py = sy;
      while (!(cx === sx && cy === sy)) {
        pts.push({ x: cx, y: cy });
        const o = next.get(key(cx, cy)); if (!o || !o.length) break;
        let idx = 0;
        if (o.length > 1) { // saddle: turn left to keep diagonal pixels separate
          const dx = cx - px, dy = cy - py; let bestTurn = -Infinity;
          o.forEach((q, i) => { const cross = dx * (q[1] - cy) - dy * (q[0] - cx); if (cross > bestTurn) { bestTurn = cross; idx = i; } });
        }
        const [nx, ny] = o.splice(idx, 1)[0]; px = cx; py = cy; cx = nx; cy = ny;
      }
      loops.push(pts);
    }
  }
  return loops;
}

const area = (pts) => { let s = 0; for (let i = 0; i < pts.length; i++) { const a = pts[i], b = pts[(i + 1) % pts.length]; s += a.x * b.y - b.x * a.y; } return s / 2; };

// Ramer-Douglas-Peucker on an open polyline.
function rdp(P, tol) {
  if (P.length < 3) return P;
  const a = P[0], b = P[P.length - 1], dx = b.x - a.x, dy = b.y - a.y, L = Math.hypot(dx, dy) || 1;
  let worst = -1, idx = 0;
  for (let i = 1; i < P.length - 1; i++) { const d = Math.abs(dy * (P[i].x - a.x) - dx * (P[i].y - a.y)) / L; if (d > worst) { worst = d; idx = i; } }
  if (worst <= tol) return [a, b];
  return rdp(P.slice(0, idx + 1), tol).slice(0, -1).concat(rdp(P.slice(idx), tol));
}

// Polygon -> path: sharp vertices (turn > cornerAngle) stay corners, gentle ones get smooth handles.
function polygonToSubpath(poly, cornerAngle = 55) {
  const n = poly.length;
  const anchors = poly.map((p, i) => {
    const a = poly[(i + n - 1) % n], c = poly[(i + 1) % n];
    const v1 = { x: p.x - a.x, y: p.y - a.y }, v2 = { x: c.x - p.x, y: c.y - p.y };
    const l1 = Math.hypot(v1.x, v1.y), l2 = Math.hypot(v2.x, v2.y);
    const turn = Math.abs(Math.atan2(v1.x * v2.y - v1.y * v2.x, v1.x * v2.x + v1.y * v2.y)) * 180 / Math.PI;
    const an = { x: p.x, y: p.y };
    if (turn <= cornerAngle && l1 > 0 && l2 > 0) {
      const t = { x: c.x - a.x, y: c.y - a.y }, tl = Math.hypot(t.x, t.y) || 1, u = { x: t.x / tl, y: t.y / tl };
      an.in = { x: -u.x * l1 / 3, y: -u.y * l1 / 3 }; an.out = { x: u.x * l2 / 3, y: u.y * l2 / 3 };
    }
    return an;
  });
  return { closed: true, anchors };
}

function loopsToSubpaths(loops, { tolerance, minArea, scale }) {
  const out = [];
  for (const raw of loops) {
    if (Math.abs(area(raw)) < minArea) continue;
    // split the ring at its two farthest-apart points, simplify both halves
    let i0 = 0, i1 = 0, best = -1;
    const step = Math.max(1, Math.floor(raw.length / 64));
    for (let i = 0; i < raw.length; i += step) for (let j = i + 1; j < raw.length; j += step) { const d = (raw[i].x - raw[j].x) ** 2 + (raw[i].y - raw[j].y) ** 2; if (d > best) { best = d; i0 = i; i1 = j; } }
    const h1 = raw.slice(i0, i1 + 1), h2 = raw.slice(i1).concat(raw.slice(0, i0 + 1));
    const poly = rdp(h1, tolerance).slice(0, -1).concat(rdp(h2, tolerance).slice(0, -1));
    if (poly.length < 3) continue;
    const sp = polygonToSubpath(poly);
    if (scale !== 1) sp.anchors.forEach(a => { a.x *= scale; a.y *= scale; if (a.in) { a.in.x *= scale; a.in.y *= scale; } if (a.out) { a.out.x *= scale; a.out.y *= scale; } });
    out.push(sp);
  }
  return out;
}

const hex2 = (v) => Math.round(v).toString(16).padStart(2, "0");

// colors: 2 = dark shapes on light (threshold on luma); n > 2 = n colour layers, background layer dropped.
export function traceImage(img, { colors = 2, threshold = 128, tolerance = 1, minArea = 4, scale = 1, keepBackground = false } = {}) {
  const { width: w, height: h } = img, { rgb, luma } = lumaAndColor(img), n = w * h;
  if (w * h > 4_000_000) throw new Error("image is larger than 4 megapixels; export it at a smaller scale before tracing");
  const layers = [];
  if (colors <= 2) {
    const mask = new Uint8Array(n); let dark = 0;
    for (let i = 0; i < n; i++) { mask[i] = luma[i] < threshold ? 1 : 0; dark += mask[i]; }
    let r = 0, g = 0, b = 0; for (let i = 0; i < n; i++) if (mask[i]) { r += rgb[i * 3]; g += rgb[i * 3 + 1]; b += rgb[i * 3 + 2]; }
    layers.push({ color: dark ? "#" + hex2(r / dark) + hex2(g / dark) + hex2(b / dark) : "#000000", mask });
  } else {
    const { label, cent } = quantize(rgb, n, Math.min(colors, 16));
    // background = the colour touching the border most
    const border = new Array(cent.length).fill(0);
    for (let x = 0; x < w; x++) { border[label[x]]++; border[label[(h - 1) * w + x]]++; }
    for (let y = 0; y < h; y++) { border[label[y * w]]++; border[label[y * w + w - 1]]++; }
    const bg = border.indexOf(Math.max(...border));
    cent.forEach((c, j) => { if (j === bg && !keepBackground) return; const mask = new Uint8Array(n); let cnt = 0; for (let i = 0; i < n; i++) if (label[i] === j) { mask[i] = 1; cnt++; } if (cnt) layers.push({ color: "#" + hex2(c[0]) + hex2(c[1]) + hex2(c[2]), mask }); });
  }
  return layers.map(l => ({ color: l.color, subpaths: loopsToSubpaths(maskLoops(l.mask, w, h), { tolerance, minArea, scale }) })).filter(l => l.subpaths.length);
}

// ── comparison ───────────────────────────────────────────────────────────────

function resample(img, w, h) {
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const sx = Math.min(img.width - 1, Math.floor(((x + 0.5) * img.width) / w)), sy = Math.min(img.height - 1, Math.floor(((y + 0.5) * img.height) / h));
    const a = img.data[(sy * img.width + sx) * 4 + 3] / 255;
    for (let k = 0; k < 3; k++) out[(y * w + x) * 4 + k] = Math.round(img.data[(sy * img.width + sx) * 4 + k] * a + 255 * (1 - a));
    out[(y * w + x) * 4 + 3] = 255;
  }
  return { width: w, height: h, data: out };
}

export function compareImages(a, b, { grid = 4 } = {}) {
  const w = Math.min(a.width, b.width), h = Math.min(a.height, b.height);
  const A = resample(a, w, h), B = resample(b, w, h), diff = new Uint8Array(w * h * 4), cells = Array.from({ length: grid * grid }, () => ({ sum: 0, n: 0 }));
  let total = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    const d = (Math.abs(A.data[i] - B.data[i]) + Math.abs(A.data[i + 1] - B.data[i + 1]) + Math.abs(A.data[i + 2] - B.data[i + 2])) / (3 * 255);
    total += d; const c = cells[Math.min(grid - 1, Math.floor((y * grid) / h)) * grid + Math.min(grid - 1, Math.floor((x * grid) / w))]; c.sum += d; c.n++;
    const gray = Math.round(0.299 * A.data[i] + 0.587 * A.data[i + 1] + 0.114 * A.data[i + 2]);
    diff[i] = Math.round(gray * 0.35 + 255 * 0.65 * (1 - d)); diff[i + 1] = Math.round(gray * 0.35 + 255 * 0.65 * (1 - d) * (1 - d)); diff[i + 2] = Math.round(gray * 0.35 + 255 * 0.65 * (1 - d) * (1 - d));
    if (d > 0.08) { diff[i] = 255; diff[i + 1] = Math.round(255 * (1 - Math.min(1, d * 2))); diff[i + 2] = 0; }
    diff[i + 3] = 255;
  }
  const mean = total / (w * h);
  const regions = cells.map((c, i) => ({ row: Math.floor(i / grid), col: i % grid, diff: Math.round((c.sum / c.n) * 1000) / 1000 })).sort((p, q) => q.diff - p.diff);
  return { similarity: Math.round((1 - mean) * 1000) / 1000, meanDifference: Math.round(mean * 1000) / 1000, size: { width: w, height: h }, worstRegions: regions.slice(0, 3), sizeMismatch: a.width !== b.width || a.height !== b.height, heatmap: encodePng({ width: w, height: h, data: diff }) };
}

