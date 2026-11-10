// figma_export: render nodes in Figma and write the files to disk. Writing is confined to the project folder
// (the MCP process's working directory) plus any roots in UNIFIGMA_EXPORT_ROOTS, so a prompt-injected tool call
// cannot drop files elsewhere. Existing files are never overwritten unless asked.
import { mkdirSync, writeFileSync, existsSync, statSync } from "node:fs";
import path from "node:path";
import { readEnv } from "./env.js";

const EXT = { png: "png", jpg: "jpg", svg: "svg", pdf: "pdf" };

export function exportRoots(cwd = process.cwd(), env = process.env) {
  const extra = String(readEnv("EXPORT_ROOTS", env) || "").split(path.delimiter).map(s => s.trim()).filter(Boolean);
  return [cwd, ...extra].map(r => path.resolve(r));
}

export function resolveOutDir(dir, roots) {
  const first = roots[0];
  const target = path.resolve(first, dir || "figma-export");
  const ok = roots.some(r => { const rel = path.relative(r, target); return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel)); });
  if (!ok) throw new Error(`refusing to write outside the project: "${target}" is not inside ${roots.join(" or ")}. Use a folder under the project, or list extra roots in UNIFIGMA_EXPORT_ROOTS.`);
  return target;
}

export const safeName = (s) => String(s || "export").normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/g, "d").replace(/Đ/g, "D").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "export";

function uniquePath(dir, base, suffix, ext, overwrite, taken) {
  let p = path.join(dir, `${base}${suffix}.${ext}`), i = 2;
  while (!overwrite && (existsSync(p) || taken.has(p))) p = path.join(dir, `${base}-${i++}${suffix}.${ext}`);
  taken.add(p);
  return p;
}

// items: [{ id, name?, format?, scale? }]; send(op, params) talks to the plugin.
export async function exportAssets({ items, format = "PNG", scale = 2, dir, overwrite = false, outlineText }, send, { cwd, env } = {}) {
  if (!Array.isArray(items) || !items.length) throw new Error("nodeIds (or items) is required");
  if (items.length > 100) throw new Error("at most 100 nodes per call");
  const outDir = resolveOutDir(dir, exportRoots(cwd, env));
  mkdirSync(outDir, { recursive: true });
  const taken = new Set(), written = [], failed = [];
  for (const it of items) {
    const fmt = String(it.format || format).toLowerCase();
    if (!EXT[fmt]) { failed.push({ id: it.id, error: `format must be png, jpg, svg or pdf (got ${fmt})` }); continue; }
    const sc = it.scale ?? scale;
    try {
      const r = await send("export_asset", { id: it.id, format: fmt, scale: sc, outlineText });
      const suffix = (fmt === "png" || fmt === "jpg") && sc !== 1 ? `@${sc}x` : "";
      const file = uniquePath(outDir, safeName(it.name || r.nodeName), suffix, EXT[fmt], overwrite, taken);
      writeFileSync(file, Buffer.from(r.base64, "base64"));
      written.push({ id: it.id, file, bytes: r.bytes, width: r.width, height: r.height });
    } catch (e) { failed.push({ id: it.id, error: e.message }); }
  }
  const out = { dir: outDir, written, failed };
  if (!written.length && failed.length) throw new Error("nothing exported: " + failed.map(f => `${f.id}: ${f.error}`).join("; "));
  void statSync;
  return out;
}
