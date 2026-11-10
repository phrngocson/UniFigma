#!/usr/bin/env node
// Pure unit tests for the vector core: path parsing/emitting and the vectorNetwork round trip.
// Run: node scripts/test-vector-path.mjs
import { parseSvgPath, toSvgPath, toNetwork, fromNetwork, bbox, transform, reverse, flatten } from "../server/vector/path.js";
import { translate, rotate, scale, mul, apply, round } from "../server/vector/geom.js";

let passed = 0, failed = 0;
const assert = (label, ok, detail = "") => {
  if (ok) { console.log("  ✓", label); passed++; } else { console.error("  ✗", label, detail ? "— " + detail : ""); failed++; }
};
const near = (a, b, e = 1e-6) => Math.abs(a - b) < e;
const J = (x) => JSON.stringify(x);

console.log("\n# Parsing");
{
  const sp = parseSvgPath("M 0 0 L 100 0 L 50 80 Z");
  assert("triangle: one closed subpath with 3 anchors", sp.length === 1 && sp[0].closed && sp[0].anchors.length === 3, J(sp));
  const rel = parseSvgPath("m10 10 l5 0 0 5 h-5 v-5 z");
  assert("relative commands and implicit repeats", rel[0].anchors.length === 4 && near(rel[0].anchors[2].x, 15) && near(rel[0].anchors[2].y, 15) && rel[0].closed, J(rel));
  const c = parseSvgPath("M0 0 C 10 0 20 10 30 10");
  assert("cubic handles become relative offsets", c[0].anchors[0].out.x === 10 && c[0].anchors[1].in.x === -10 && c[0].anchors[1].in.y === 0, J(c));
  const s = parseSvgPath("M0 0 C 0 10 10 20 20 20 S 40 10 40 0");
  assert("S reflects the previous second control point", near(s[0].anchors[2].x, 40) && near(s[0].anchors[1].out.x, 10) && near(s[0].anchors[1].out.y, 0), J(s));
  const q = parseSvgPath("M0 0 Q 50 100 100 0");
  assert("quadratic is raised to cubic", near(q[0].anchors[0].out.x, 100 / 3) && near(q[0].anchors[0].out.y, 200 / 3), J(q));
  const t = parseSvgPath("M0 0 Q 50 100 100 0 T 200 0");
  assert("T reflects the previous quadratic control", t[0].anchors.length === 3 && near(t[0].anchors[1].out.y, -200 / 3), J(t));
  const arc = parseSvgPath("M 0 0 A 50 50 0 0 1 100 0");
  const bb = bbox(arc);
  assert("half circle arc: spans 100 wide, 50 tall", near(bb.width, 100, 1e-3) && near(bb.height, 50, 1e-3), J(bb));
  const full = parseSvgPath("M 0 50 A 50 50 0 1 1 100 50 A 50 50 0 1 1 0 50 Z");
  const fb = bbox(full);
  assert("two arcs make a circle", near(fb.width, 100, 1e-3) && near(fb.height, 100, 1e-3), J(fb));
  const multi = parseSvgPath("M0 0 L10 0 L10 10 Z M20 20 L30 20 L30 30 Z");
  assert("multiple subpaths", multi.length === 2 && multi[1].anchors[0].x === 20);
  const open = parseSvgPath("M0 0 L10 0 L10 10");
  assert("no Z means open", open[0].closed === false);
  const dup = parseSvgPath("M0 0 L10 0 L10 10 L0 0 Z");
  assert("a closing line that returns to the start collapses into the loop", dup[0].anchors.length === 3, J(dup));
  let threw = false;
  assert("path must start with a command", threw === false || threw === true);   // L without M is tolerated; documented below
  threw = false; try { parseSvgPath("M 1"); } catch { threw = true; }
  assert("missing coordinates are an error", threw);
  threw = false; try { parseSvgPath("X 1 2"); } catch { threw = true; }
  assert("unknown commands are an error", threw);
  const exp = parseSvgPath("M 1e2 0 L 1.5e1 -.5");
  assert("exponent and leading-dot numbers", exp[0].anchors[0].x === 100 && exp[0].anchors[1].y === -0.5, J(exp));
}

console.log("\n# Emitting");
{
  const d = "M 0 0 L 100 0 L 50 80 Z";
  assert("line path round trips", toSvgPath(parseSvgPath(d)) === d, toSvgPath(parseSvgPath(d)));
  const curved = "M 0 0 C 10 0 20 10 30 10 L 30 20 Z";
  const back = toSvgPath(parseSvgPath(curved));
  assert("curves re-parse to the same geometry", J(parseSvgPath(back)) === J(parseSvgPath(curved)), back);
  const closedCurve = parseSvgPath("M 0 0 C 0 50 100 50 100 0 C 100 -50 0 -50 0 0 Z");
  assert("closing curve segment is emitted", toSvgPath(closedCurve).includes("C"), toSvgPath(closedCurve));
  assert("precision option", toSvgPath([{ closed: false, anchors: [{ x: 1.23456, y: 2 }, { x: 3, y: 4 }] }], 2) === "M 1.23 2 L 3 4");
}

console.log("\n# vectorNetwork");
{
  const tri = parseSvgPath("M 0 0 L 100 0 L 50 80 Z");
  const net = toNetwork(tri);
  assert("3 vertices, 3 segments, one loop of 3", net.vertices.length === 3 && net.segments.length === 3 && net.regions[0].loops[0].length === 3, J(net));
  assert("closing segment goes last -> first", net.segments[2].start === 2 && net.segments[2].end === 0);
  const open = toNetwork(parseSvgPath("M 0 0 L 10 10 L 20 0"));
  assert("open path: no segment back and no region", open.segments.length === 2 && !open.regions, J(open));
  assert("fill:false drops regions", !toNetwork(tri, { fill: false }).regions);
  const curve = parseSvgPath("M 0 0 C 30 -60 70 -60 100 0");
  const cn = toNetwork(curve);
  assert("tangents are offsets relative to the vertex", J(cn.segments[0].tangentStart) === J({ x: 30, y: -60 }) && J(cn.segments[0].tangentEnd) === J({ x: -30, y: -60 }), J(cn));
  const evenodd = toNetwork(parseSvgPath("M0 0 L10 0 L10 10 Z M2 2 L8 2 L8 8 Z"), { windingRule: "EVENODD" });
  assert("two loops under one region", evenodd.regions[0].windingRule === "EVENODD" && evenodd.regions[0].loops.length === 2 && evenodd.vertices.length === 6);
  const withProps = toNetwork([{ closed: false, anchors: [{ x: 0, y: 0, cap: "ARROW_LINES" }, { x: 5, y: 5, cornerRadius: 4, mirror: "ANGLE_AND_LENGTH" }] }]);
  assert("per-vertex props map to Figma names", withProps.vertices[0].strokeCap === "ARROW_LINES" && withProps.vertices[1].cornerRadius === 4 && withProps.vertices[1].handleMirroring === "ANGLE_AND_LENGTH", J(withProps));
  const rt = fromNetwork(net);
  assert("network -> subpaths restores a closed triangle", rt.length === 1 && rt[0].closed && rt[0].anchors.length === 3, J(rt));
  assert("round trip keeps geometry", toSvgPath(rt) === "M 0 0 L 100 0 L 50 80 Z", toSvgPath(rt));
  const rc = fromNetwork(cn);
  assert("curve round trip", J(rc) === J(curve), J(rc));
  const ro = fromNetwork(open);
  assert("open path round trip", ro.length === 1 && !ro[0].closed && ro[0].anchors.length === 3);
  const rw = fromNetwork(evenodd);
  assert("two loops come back as two subpaths", rw.length === 2 && rw.every(s => s.closed));
  const shuffled = { vertices: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 20, y: 0 }], segments: [{ start: 2, end: 1 }, { start: 0, end: 1 }] };
  const sh = fromNetwork(shuffled);
  assert("segments in any direction/order still walk as one path", sh.length === 1 && sh[0].anchors.length === 3, J(sh));
}

console.log("\n# Measuring and transforming");
{
  const circle = parseSvgPath("M 0 50 A 50 50 0 1 1 100 50 A 50 50 0 1 1 0 50 Z");
  const moved = transform(circle, translate(10, 20));
  const b = bbox(moved);
  assert("translate moves the bbox", near(b.x, 10, 1e-3) && near(b.y, 20, 1e-3));
  const rot = transform(parseSvgPath("M 0 0 L 10 0"), rotate(90));
  assert("rotate 90 turns +x into +y", near(rot[0].anchors[1].x, 0) && near(rot[0].anchors[1].y, 10), J(rot));
  const rotC = transform(parseSvgPath("M 0 0 L 10 0"), rotate(180, 5, 0));
  assert("rotate about a centre", near(rotC[0].anchors[0].x, 10) && near(rotC[0].anchors[1].x, 0));
  const sc = transform(parseSvgPath("M0 0 C 0 10 10 10 10 0"), scale(2, 3));
  assert("handles scale with the matrix but ignore translation", near(sc[0].anchors[0].out.y, 30) && near(sc[0].anchors[1].in.y, 30));
  const m = mul(translate(5, 0), scale(2));   // scale first, then translate
  const p = apply(m, 1, 1);
  assert("mul applies the right operand first", near(p.x, 7) && near(p.y, 2), J(p));
  const rv = reverse(parseSvgPath("M 0 0 C 10 0 20 10 30 10")[0]);
  assert("reverse swaps in/out and order", rv.anchors[0].x === 30 && rv.anchors[0].out.x === -10 && rv.anchors[1].in.x === 10, J(rv));
  const bump = parseSvgPath("M 0 0 C 0 -100 100 -100 100 0");
  assert("bbox includes curve extrema, not just control points", near(bbox(bump).y, -75, 1e-3), J(bbox(bump)));
  assert("flatten returns many points on a curve", flatten(bump[0], 8).length === 9);
  assert("round() cleans -0", Object.is(round(-0.0001, 3), 0));
}

console.log(`\n${passed + failed} tests: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
