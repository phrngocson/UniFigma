// UniFigma reads UNIFIGMA_*; the pre-rename FIGMA_MCP_* names keep working so an existing setup
// does not break. One place, so the fallback cannot drift between files.
export function readEnv(name, env = process.env) {
  const v = env["UNIFIGMA_" + name];
  if (v !== undefined && v !== "") return v;
  const old = env["FIGMA_MCP_" + name];
  return old !== undefined && old !== "" ? old : undefined;
}
