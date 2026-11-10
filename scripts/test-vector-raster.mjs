#!/usr/bin/env node
// PNG codec, tracing, comparison and the three raster-based tool actions. Run: node scripts/test-vector-raster.mjs
import { encodePng, decodePng, traceImage, compareImages } from "../server/vector/raster.js";
import { runVector } from "../server/vector/tool.js";
import { bbox, flatten } from "../server/vector/path.js";

let passed = 0, failed = 0;
const assert = (label, ok, detail = "") => {
  if (ok) { console.log("  ✓", label); passed++; } else { console.error("  ✗", label, detail ? "— " + detail : ""); failed++; }
};
const near = (a, b, e) => Math.abs(a - b) <= e;
const J = (x) => JSON.stringify(x);

function paint(w, h, fn) {
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const [r, g, b, a = 255] = fn(x, y); const i = (y * w + x) * 4; data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = a; }
  return { width: w, height: h, data };
}
const W = [255, 255, 255], K = [0, 0, 0];
const disk = (cx, cy, r) => (x, y) => ((x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2 <= r * r ? K : W);

console.log("\n# PNG codec");
{
  const img = paint(40, 30, (x, y) => [x * 6, y * 8, (x + y) * 3, x < 5 ? 128 : 255]);
  const back = decodePng(encodePng(img));
  assert("encode then decode returns the same pixels", back.width === 40 && back.height === 30 && Buffer.compare(Buffer.from(back.data), Buffer.from(img.data)) === 0);
  for (const filt of [1, 2, 3, 4]) assert(`decodes PNG row filter ${filt}`, Buffer.compare(Buffer.from(decodePng(encodePng(img, filt)).data), Buffer.from(img.data)) === 0);
  const viaB64 = decodePng("data:image/png;base64," + encodePng(img).toString("base64"));
  assert("accepts a data URL", viaB64.width === 40);
  let msg = ""; try { decodePng(Buffer.from("not a png at all")); } catch (e) { msg = e.message; }
  assert("rejects non-PNG input", /not a PNG/.test(msg), msg);
}

console.log("\n# Tracing");
{
  const d = traceImage(paint(120, 120, disk(60, 60, 40)), { tolerance: 1.2 });
  assert("a black disk becomes one layer with one closed loop", d.length === 1 && d[0].subpaths.length === 1 && d[0].subpaths[0].closed, J(d.map(l => l.subpaths.length)));
  const b = bbox(d[0].subpaths);
  assert("with the right size (80 +- 2)", near(b.width, 80, 2) && near(b.height, 80, 2) && near(b.x, 20, 1.5), J(b));
  const pts = flatten(d[0].subpaths[0], 12);
  assert("all outline points lie on the circle (error < 2 px at tolerance 1.2)", pts.every(p => near(Math.hypot(p.x - 60, p.y - 60), 40, 2)), String(Math.max(...pts.map(p => Math.abs(Math.hypot(p.x - 60, p.y - 60) - 40)))));
  assert("and it is compact (< 40 anchors, not one per pixel)", d[0].subpaths[0].anchors.length < 40, String(d[0].subpaths[0].anchors.length));
  const ring = traceImage(paint(120, 120, (x, y) => (Math.hypot(x + 0.5 - 60, y + 0.5 - 60) <= 40 && Math.hypot(x + 0.5 - 60, y + 0.5 - 60) > 20 ? K : W)), {});
  assert("a ring gives an outer loop and a hole", ring[0].subpaths.length === 2);
  const sq = traceImage(paint(50, 50, (x, y) => (x >= 10 && x < 40 && y >= 10 && y < 40 ? K : W)), {});
  assert("a square stays a 4-anchor square", sq[0].subpaths[0].anchors.length === 4 && near(bbox(sq[0].subpaths).width, 30, 0.01));
  const colour = traceImage(paint(90, 60, (x) => (x < 30 ? [220, 30, 30] : x < 60 ? [30, 30, 220] : W)), { colors: 3 });
  assert("colour tracing drops the background and keeps two layers", colour.length === 2 && colour.every(l => /^#[0-9a-f]{6}$/.test(l.color)), J(colour.map(l => l.color)));
  assert("layer colours match the pixels", colour.some(l => parseInt(l.color.slice(1, 3), 16) > 180) && colour.some(l => parseInt(l.color.slice(5, 7), 16) > 180));
  const blank = traceImage(paint(20, 20, () => W), {});
  assert("a blank image traces to nothing", blank.length === 0);
  const specks = traceImage(paint(30, 30, (x, y) => (x === 5 && y === 5 ? K : W)), { minArea: 4 });
  assert("tiny specks are dropped (minArea)", specks.length === 0);
  const diag = traceImage(paint(8, 8, (x, y) => ((x + y) % 2 === 0 ? K : W)), { minArea: 0 });
  assert("a checkerboard (saddle points) does not hang or crash", Array.isArray(diag));
}

console.log("\n# Comparison");
{
  const a = paint(100, 100, disk(50, 50, 30)), same = compareImages(a, a);
  assert("identical images score 1", same.similarity === 1 && same.meanDifference === 0);
  const shifted = compareImages(a, paint(100, 100, disk(70, 50, 30)));
  assert("a shifted disk scores lower", shifted.similarity < 0.95, String(shifted.similarity));
  assert("worst region is reported", shifted.worstRegions.length === 3 && shifted.worstRegions[0].diff > 0);
  assert("heat map is a PNG of the same size", decodePng(shifted.heatmap).width === 100);
  const mism = compareImages(a, paint(50, 50, disk(25, 25, 15)));
  assert("different sizes are compared at the smaller size and flagged", mism.sizeMismatch && mism.size.width === 50);
  assert("a half-covered image differs by about 0.5", near(compareImages(paint(10, 10, () => W), paint(10, 10, (x) => (x < 5 ? K : W))).meanDifference, 0.5, 0.001));
}

console.log("\n# Tool actions");
{
  const calls = [];
  const png = encodePng(paint(100, 100, disk(50, 50, 30)));
  const send = async (op, p) => {
    calls.push([op, p]);
    if (op === "screenshot") return { dataUrl: "data:image/png;base64," + png.toString("base64") };
    if (op === "get_node_detail") return { x: 10, y: 20, width: 100 };
    if (op === "vector_create") return { id: "v" + calls.length, type: "VECTOR", name: p.name, params: p };
    throw new Error("unexpected " + op);
  };
  const r = await runVector({ action: "trace_raster", nodeId: "1:1", resolution: 1, name: "logo" }, send);
  const created = calls.filter(c => c[0] === "vector_create")[0][1];
  assert("trace_raster renders the node, traces it and creates a vector beside it", r.traced.length === 1 && near(created.x, 150 + 20, 1) && near(created.y, 20 + 20, 1), J({ x: created.x, y: created.y }));
  assert("the traced vector is filled with the sampled colour and EVENODD", created.fills === "#000000" && created.network.regions[0].windingRule === "EVENODD", J(created.fills));
  assert("explicit x,y win over the default placement", (await runVector({ action: "trace_raster", image: png.toString("base64"), x: 5, y: 6 }, send)) && near(calls.filter(c => c[0] === "vector_create").at(-1)[1].x, 5 + 20, 1));
  let msg = ""; try { await runVector({ action: "trace_raster" }, send); } catch (e) { msg = e.message; }
  assert("trace_raster needs a source", /nodeId.*image/.test(msg), msg);
  const cmp = await runVector({ action: "compare", nodeId: "1:1", referenceImage: png.toString("base64") }, send);
  assert("compare returns a score, hint and the heat map image", cmp.similarity === 1 && cmp._images.length === 1 && /compare again/.test(cmp.hint));
  msg = ""; try { await runVector({ action: "compare", nodeId: "1:1" }, send); } catch (e) { msg = e.message; }
  assert("compare needs a reference", /reference/.test(msg), msg);
  calls.length = 0;
  const v = await runVector({ action: "variants", shape: "blob", radius: 40, points: 8, count: 4, columns: 2, gap: 10, fills: "#f00" }, send);
  const made = calls.filter(c => c[0] === "vector_create").map(c => c[1]);
  assert("variants creates N differently seeded blobs", v.variants.length === 4 && new Set(made.map(m => JSON.stringify(m.network.vertices))).size === 4);
  assert("laid out on a grid without overlap", made[1].x > made[0].x && made[2].y > made[0].y && near(made[2].x, made[0].x, 15) && made[2].y > made[0].y, J(made.map(m => [Math.round(m.x), Math.round(m.y)])));
  calls.length = 0;
  const v2 = await runVector({ action: "variants", shape: "star", outer: 40, points: 5, count: 3, vary: { ratio: [0.3, 0.7] } }, send);
  const ratios = v2.variants.map(x => x.params.ratio);
  assert("vary samples each listed parameter inside its range", ratios.every(x => x >= 0.3 && x <= 0.7) && new Set(ratios).size === 3, J(ratios));
}

console.log(`\n${passed + failed} tests: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
