
# UniFigma — API Reference

Call `figma_docs` with a `section` param to load a specific part:

| section | What's inside |
|---------|---------------|
| _(none)_ | **Quick-start checklist + Critical rules 0–9 + Design Library defaults** — load this first |
| `"rules"` | Design rules 10–20 (spacing, radius, shadow, semantic colors, states) + component reuse |
| `"layout"` | Auto-layout, button/card/badge/progress bar/mobile anchoring/header centering rules |
| `"api"` | Create / Modify / Delete / Clone / Batch / Read operations + full workflow example |
| `"tokens"` | setupDesignTokens, applyTextStyle, modifyVariable, applyVariable, multi-mode workflow |
| `"icons"` | loadImage, loadIcon, loadIconIn, icon library priority table, coloring & sizing rules |
| `"prototype"` | The `figma_prototype` tool: connect screens, flows, states, scroll, graph and lint, what the API cannot do |
| `"parity"` | What the official Figma MCP does and where UniFigma stands: export to disk, variable defs, HTML import, FigJam, Code Connect, and what cannot be replicated |
| `"vector"` | The `figma_vector` drawing toolkit: draw from a description, shapes, editing anchors, special strokes, booleans, conversions |

**Recommended call order for a new design session:**
1. `figma_docs` (no section) → rules + quick-start
2. `figma_docs { section: "layout" }` → layout patterns
3. `figma_docs { section: "api" }` → create/modify API
4. `figma_docs { section: "tokens" }` → if using variables/multi-mode
5. `figma_docs { section: "icons" }` → if placing icons or images
6. `figma_docs { section: "vector" }` → if drawing or editing vector artwork (logos, illustrations, custom icons)
7. `figma_docs { section: "prototype" }` → if wiring screens together (links, flows, hover/press states, scroll)
