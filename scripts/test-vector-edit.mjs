#!/usr/bin/env node
// Unit tests for shapes and editing. Run: node scripts/test-vector-edit.mjs
import { parseSvgPath, toSvgPath, bbox, flatten } from "../server/vector/path.js";
import * as S from "../server/vector/shapes.js";
import * as E from "../server/vector/edit.js";
import { dist } from "../server/vector/geom.js";

let passed = 0, failed = 0;
const assert = (label, ok, detail = "") => {
  if (ok) { console.log("  ✓", label); passed++; } else { console.error("  ✗", label, detail ? "— " + detail : ""); failed++; }
};
const near = (a, b, e = 1e-3) => Math.abs(a - b) < e;
const J = (x) => JSON.stringify(x);

console.log("\n# Shapes");
{
  const hex = S.polygon({ cx: 0, cy: 0, radius: 50, sides: 6 });
  assert("hexagon has 6 anchors, first at the top", hex[0].anchors.length === 6 && near(hex[0].anchors[0].y, -50) && near(hex[0].anchors[0].x, 0));
  const st = S.star({ outer: 50, points: 5 });
  assert("5-point star has 10 anchors alternating radius", st[0].anchors.length === 10 && near(Math.hypot(st[0].anchors[1].x, st[0].anchors[1].y), 25));
  const c = S.ellipse({ cx: 10, cy: 10, rx: 30 });
  const cb = bbox(c);
  assert("circle: 4 anchors, exact bbox", c[0].anchors.length === 4 && near(cb.x, -20) && near(cb.width, 60) && near(cb.height, 60), J(cb));
  const mid = Math.hypot(c[0].anchors[0].x - 10, c[0].anchors[0].y - 10);
  const f = flatten(c[0], 8).every(p => near(Math.hypot(p.x - 10, p.y - 10), 30, 0.05));
  assert("circle points all lie on the radius (error < 0.05)", f && near(mid, 30));
  const half = S.ellipse({ rx: 50, start: 0, end: 180 });
  const hb = bbox(half);
  assert("half arc is open and 100 wide x 50 tall", !half[0].closed && near(hb.width, 100) && near(hb.height, 50), J(hb));
  const ring = S.ellipse({ rx: 50, innerRatio: 0.5 });
  assert("ring has two loops", ring.length === 2);
  const radiusOf = (sp) => flatten(sp, 12).map(p => Math.hypot(p.x, p.y));
  assert("ring: outer loop stays on radius 50, inner loop on radius 25 (handles point the way the loop travels)", radiusOf(ring[0]).every(r => near(r, 50, 0.05)) && radiusOf(ring[1]).every(r => near(r, 25, 0.05)), J(radiusOf(ring[1]).slice(0, 4)));
  const sectorPts = flatten(S.ellipse({ rx: 50, start: 0, end: 90, innerRatio: 0.5 })[0], 12).map(p => Math.hypot(p.x, p.y));
  assert("ring sector: every sampled point lies between the two radii", sectorPts.every(r => r > 24.9 && r < 50.1), J(sectorPts.slice(0, 3)));
  const sector = S.ellipse({ rx: 50, start: 0, end: 90, innerRatio: 0.5 });
  assert("ring sector is one closed loop", sector.length === 1 && sector[0].closed && sector[0].anchors.length === 4, J(sector));
  const rr = S.roundRect({ x: 0, y: 0, width: 100, height: 60, radius: 10 });
  assert("rounded rect: 8 anchors, bbox exact", rr[0].anchors.length === 8 && near(bbox(rr).width, 100) && near(bbox(rr).height, 60));
  const rr0 = S.roundRect({ width: 100, height: 60, radius: [0, 20, 0, 20] });
  assert("per-corner radii: square corners stay single anchors", rr0[0].anchors.length === 6, String(rr0[0].anchors.length));
  const huge = S.roundRect({ width: 100, height: 40, radius: 999 });
  assert("radius clamps to half the short side", near(bbox(huge).width, 100) && near(bbox(huge).height, 40));
  const smooth = S.roundRect({ width: 100, height: 100, radius: 20, smoothing: 1 });
  const plain = S.roundRect({ width: 100, height: 100, radius: 20 });
  assert("smoothing starts the corner curve further from the corner", near(plain[0].anchors[0].x, 80) && near(smooth[0].anchors[0].x, 100 - 20 * 1.528), J(smooth[0].anchors[0]));
  const ln = S.line({ x: 0, y: 0, length: 10, angle: 90 });
  assert("line by angle", near(ln[0].anchors[1].x, 0) && near(ln[0].anchors[1].y, 10));
  const t = S.throughPoints([[0, 0], [50, 50], [100, 0]], { closed: false });
  assert("smooth curve passes through its points; ends have one handle", t[0].anchors[1].x === 50 && !t[0].anchors[0].in && !!t[0].anchors[0].out && !t[0].anchors[2].out);
  const b1 = S.blob({ radius: 50, points: 8, seed: 7 }), b2 = S.blob({ radius: 50, points: 8, seed: 7 }), b3 = S.blob({ radius: 50, points: 8, seed: 8 });
  assert("blob is deterministic per seed and differs across seeds", J(b1) === J(b2) && J(b1) !== J(b3));
  const sq = S.squircle({ width: 100, height: 100 });
  assert("squircle bbox ~ 100", near(bbox(sq).width, 100, 0.5));
  const w = S.wave({ width: 200, amplitude: 10, wavelength: 50 });
  assert("wave: 9 anchors alternating +-amplitude", w[0].anchors.length === 9 && near(w[0].anchors[0].y, -10) && near(w[0].anchors[1].y, 10), String(w[0].anchors.length));
  const sp = S.spiral({ turns: 2, startRadius: 1, endRadius: 40 });
  assert("spiral is open and grows outward", !sp[0].closed && Math.hypot(sp[0].anchors.at(-1).x, sp[0].anchors.at(-1).y) > 35);
  const g = S.gear({ teeth: 8, outer: 50, inner: 40 });
  assert("gear: toothed body (32 anchors) plus a hole", g.length === 2 && g[0].anchors.length === 32);
  const ar = S.arrow({ length: 100, headSize: 20, thickness: 8 });
  assert("arrow tip at the end", ar[0].anchors.some(a => near(a.x, 100) && near(a.y, 0)) && ar[0].anchors.length === 7);
  for (const name of S.LIBRARY_NAMES) {
    const l = S.library({ name, width: 48 }), b = bbox(l);
    assert(`library "${name}" fits its 48 box`, b.width <= 48.5 && b.height <= 48.5 && b.width > 5, J(b));
  }
  let threw = false; try { S.library({ name: "nope" }); } catch (e) { threw = /have:/.test(e.message); }
  assert("unknown library name lists the choices", threw);
}

console.log("\n# Point edits");
{
  const base = parseSvgPath("M 0 0 L 100 0 L 100 100 L 0 100 Z");
  const mv = E.moveAnchor(base, 0, 1, { dx: 10, dy: -5 });
  assert("moveAnchor does not mutate the input", base[0].anchors[1].x === 100 && mv[0].anchors[1].x === 110 && mv[0].anchors[1].y === -5);
  const del = E.deleteAnchor(base, 0, 2);
  assert("deleteAnchor", del[0].anchors.length === 3);
  let threw = false; try { E.moveAnchor(base, 0, 9, { x: 1 }); } catch (e) { threw = /no anchor 9/.test(e.message); }
  assert("bad index gives a clear error", threw);
  const curve = parseSvgPath("M 0 0 C 0 -100 100 -100 100 0");
  const sp = E.splitSegment(curve, 0, 0, 0.5);
  assert("split adds an anchor at the curve midpoint", sp[0].anchors.length === 3 && near(sp[0].anchors[1].x, 50) && near(sp[0].anchors[1].y, -75));
  const before = flatten(curve[0], 20), after = flatten(sp[0], 20);
  const maxDev = Math.max(...before.map(p => Math.min(...after.map(q => dist(p, q)))));
  assert("split preserves the curve shape", maxDev < 0.5, String(maxDev));
  const closedSplit = E.splitSegment(base, 0, 3, 0.5);
  assert("split on the closing segment", closedSplit[0].anchors.length === 5 && near(closedSplit[0].anchors[4].y, 50));
  const h = E.setHandle(base, 0, 1, { out: { x: 0, y: 30 }, mirror: "ANGLE_AND_LENGTH" });
  assert("mirrored handle sets the opposite one", h[0].anchors[1].in.y === -30 && h[0].anchors[1].mirror === "ANGLE_AND_LENGTH");
  const rh = E.removeHandles(h, 0);
  assert("removeHandles clears curves", rh[0].anchors.every(a => !a.in && !a.out));
  const a = parseSvgPath("M 0 0 L 10 0"), b = parseSvgPath("M 10 0 L 20 0");
  const j = E.join([a[0], b[0]], 0, 1);
  assert("join merges coincident ends", j.length === 1 && j[0].anchors.length === 3);
  const j2 = E.join([a[0], parseSvgPath("M 30 0 L 20 0")[0]], 0, 1, { reverseB: true });
  assert("join can reverse the second path", j2[0].anchors.at(-1).x === 30);
  assert("closing an open path", E.setClosed(a, 0, true)[0].closed);
  const rv = E.reverseSubpath(curve, 0);
  assert("reverseSubpath", rv[0].anchors[0].x === 100);
  assert("corner radius on every anchor", E.setCornerRadius(base, 0, undefined, 8)[0].anchors.every(x => x.cornerRadius === 8));
}

console.log("\n# Whole-path edits");
{
  const sq = parseSvgPath("M 0 0 L 10 0 L 10 10 L 0 10 Z");
  const al = E.align(sq, { width: 100, height: 100 });
  assert("align centres the box", near(bbox(al).x, 45) && near(bbox(al).y, 45));
  const alr = E.align(sq, { width: 100, height: 100, h: "right", v: "top" });
  assert("align right/top", near(bbox(alr).x, 90) && near(bbox(alr).y, 0));
  const half = parseSvgPath("M 0 0 L 10 5 L 0 10");
  const m = E.mirror(half, { axis: "x" });
  assert("mirror copies across the right edge", m.length === 2 && near(bbox(m).width, 20) && near(m[1].anchors[0].x, 20));
  const mr = E.mirror(half, { axis: "x", mode: "replace" });
  assert("mirror replace keeps one path", mr.length === 1);
  const rad = E.radialRepeat(parseSvgPath("M 0 -40 L 5 -50 L -5 -50 Z"), { count: 6, cx: 0, cy: 0 });
  assert("radial repeat makes N copies around the centre", rad.length === 6 && near(rad[0].anchors[0].y, -40) && near(rad[3].anchors[0].y, 40) && near(rad[3].anchors[0].x, 0));
  const grid = E.gridRepeat(sq, { columns: 3, rows: 2, dx: 20, dy: 30 });
  assert("grid repeat", grid.length === 6 && near(bbox(grid).width, 50) && near(bbox(grid).height, 40));
}

console.log("\n# Fitting");
{
  const circle = S.ellipse({ rx: 50 });
  const dense = [{ closed: true, anchors: flatten(circle[0], 64).slice(0, -1).map(p => ({ x: p.x, y: p.y })) }];
  const simp = E.simplify(dense, 0.5);
  assert("a 256-point circle simplifies to a handful of anchors", dense[0].anchors.length === 256 && simp[0].anchors.length <= 12 && simp[0].closed, String(simp[0].anchors.length));
  const dev = Math.max(...flatten(simp[0], 24).map(p => Math.abs(Math.hypot(p.x, p.y) - 50)));
  assert("and stays within tolerance of the circle", dev < 1.0, String(dev));
  const line = { closed: false, anchors: Array.from({ length: 50 }, (_, i) => ({ x: i, y: i * 0.5 })) };
  const sl = E.simplify([line], 0.5);
  assert("a straight run collapses to 2 anchors", sl[0].anchors.length === 2, String(sl[0].anchors.length));
  const zig = parseSvgPath("M 0 0 L 50 40 L 100 0 L 150 40");
  const sm = E.smooth(zig);
  assert("smooth adds handles, keeps anchors", sm[0].anchors.length === 4 && sm[0].anchors[1].x === 50 && !!sm[0].anchors[1].out);
  const off = E.offset(S.ellipse({ rx: 50 }), 10);
  const ob = bbox(off);
  assert("offset of a circle by 10 changes the radius by 10", near(ob.width, 80, 1) || near(ob.width, 120, 1), J(ob));
  const offLine = E.offset(parseSvgPath("M 0 0 L 100 0"), 5);
  assert("offset of a line shifts it sideways", near(offLine[0].anchors[0].y, 5, 0.01) && near(offLine[0].anchors.at(-1).y, 5, 0.01) && near(offLine[0].anchors.at(-1).x, 100, 0.01), J(offLine));
  const st = E.stats(dense);
  assert("stats", st.anchors === 256 && st.closed === 1 && near(st.bbox.width, 100, 0.5));
}

console.log(`\n${passed + failed} tests: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
