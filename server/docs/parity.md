# UniFigma — what the official Figma MCP does, and where UniFigma stands

Checked against Figma's published tool list ([tools and prompts](https://developers.figma.com/docs/figma-mcp-server/tools-and-prompts/)). "Same" means the same job, not the same implementation. The official server runs on Figma's side; UniFigma runs in your plugin, so anything that needs Figma's servers or credits is out of reach.

## Covered

| Official tool | UniFigma | Notes |
|---|---|---|
| `get_design_context`, `get_metadata`, `get_screenshot` | `figma_read` (`get_design_context`, `get_metadata`, `screenshot`) | Same. |
| `search_design_system` | `figma_search` | Components, styles, variables, enabled libraries. |
| `get_variable_defs` | `figma_read { operation: "get_variable_defs", nodeId }` | Variables and styles a node and its descendants use, with per-mode values and alias names. |
| `download_assets` | `figma_export` | PNG, JPG, SVG, PDF to disk. Confined to the project folder, never overwrites without `overwrite:true`. |
| `use_figma` | `figma_write`, `figma_exec`, `figma_vector`, `figma_prototype` | Writes and raw Plugin API. |
| `upload_assets` (SVG to vectors) | `figma_vector { action: "import_svg" }` | Also `trace_raster` for bitmaps. |
| `generate_figma_design`, `html_to_figma` | `figma_import_html` | Local headless Edge/Chrome renders the page, no upload. Absolute positions, not auto layout. |
| `get_figjam`, `generate_diagram` | `figma_figjam` | Reads boards; draws Mermaid flowcharts (not sequence/class/state/ER). |
| Code Connect (`add_code_connect_map`, `get_code_connect_map`) | `figma_codeconnect` | Light: mapping stored on the component, no Dev Mode, no CLI publish. |
| `create_design_system_rules` | `figma_rules` | Same. |

## Beyond the official server

`figma_vector` (draw, edit anchors, special strokes, trace, compare), `figma_prototype` (validated wiring, flow, graph, lint), the panel chat and activity log, several files and pages at once.

## Not replicable

| Official tool | Why not |
|---|---|
| `generate_image`, `generate_vector_illustration`, shaders, `create_generative_plugin`, Weave tools | Run on Figma's servers and spend credits. `figma_vector` draws illustrations from geometry instead. |
| `get_motion_context`, `export_video` | Figma Motion keyframes and video render are not in the Plugin API. |
| `create_new_file`, `whoami`, `get_libraries` for libraries outside the open file | Need Figma account APIs; the plugin only sees the open file and its enabled libraries. |
| `send_code_to_figma` (Figma Code) | Server-side feature. |
| Dev Mode measurements, annotations | Available through `figma_handoff`, but Figma only exposes some of them outside Dev Mode. |

## Limits worth knowing

- **HTML import** reproduces what the browser laid out: boxes, text runs, images, inline SVG, borders (a one-sided border becomes a thin rectangle), radii, shadows, linear and radial gradients. It does not import `::before`/`::after`, CSS transforms, video, canvas, iframes, `url()` backgrounds, or web fonts Figma cannot load (text falls back to Inter). The browser is offline except for localhost.
- **FigJam** needs the plugin run inside a FigJam file; the manifest now lists `figjam`, so re-import it once. Not tested on a real FigJam board at the time of writing.
- **Code Connect** here is a mapping you can read back for design-to-code; it does not publish to Figma's Code Connect service.
