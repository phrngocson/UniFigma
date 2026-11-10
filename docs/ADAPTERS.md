# Adapters: driving another app through the same hub

UniFigma's hub does not know what Figma is. It knows **sessions**: a connected adapter (today the Figma plugin) that can run **operations** against one **document**. A second adapter (the planned UniRive, for Rive) plugs into the same hub the same way. This file is the contract. Nothing in it is implemented for Rive yet.

## What an adapter is

A process or plugin that:

1. connects to the hub over WebSocket at `/plugin`,
2. says hello with an identity, a document name and its scopes,
3. receives operations, runs them, and answers,
4. keeps the connection alive and survives reconnects without running a write twice.

The Figma adapter is `src/plugin/*` (main thread) plus `src/ui/ui.js` (the iframe that owns the socket).

## Hello (adapter to hub)

```json
{ "t": "hello", "app": "rive", "sessionId": "s-…", "instance": "…",
  "doc": "Hero.riv", "scopes": [{ "id": "a1", "name": "Main artboard" }], "currentPageId": "a1",
  "secret": "…" }
```

| Field | Meaning |
|---|---|
| `app` | `[a-z][a-z0-9-]{0,23}`. Default `figma`. Anything invalid is ignored (stays `figma`). |
| `sessionId` | Stable id of the document, stored inside the document so it survives restarts. |
| `instance` | Changes on every run of the adapter; lets the hub tell a restart from a second copy. |
| `doc` | Document name. Alias of `fileName`, which older Figma plugins still send. |
| `scopes` | The parts of the document an operation can target (Figma pages, Rive artboards). Alias of `pages`. |
| `secret` | Per-document secret, trust on first use. |

The hub answers `welcome` with its protocol number (`HUB_PROTOCOL` in `server/hub/paths.js`, currently 6) and lists every session with `app`, `doc`, `scopes` and, for existing clients, `fileName` and `pages`.

## Operations (hub to adapter)

`{ "t": "op", "id", "operation", "params", "page" }`; the adapter answers `{ "id", "operation", "success", "data" | "error" }`. Rules the hub relies on:

- **Idempotent writes.** If the hub resends a finished write after a reconnect, the adapter returns the stored answer and does not run it again (Figma: `__seenOps`, read-only operations excluded).
- **One at a time per document.** Operations are serialised in arrival order.
- **`page` is a scope id or name**; the adapter loads it without changing what the user is looking at.
- **Errors are plain sentences** that say what to change. The tool layer shows them to the model as they are.

## Tool naming

Tools keep one prefix per app: `figma_*` for Figma, `rive_*` for Rive. Shared tools (`status`, `sessions`, `use`, `reply`) are not duplicated per app; they list and bind sessions of every `app`. Geometry, validation and planning stay on the Node side (`server/vector`, `server/prototype`) and the adapter only applies results; keep that split, it is what makes the logic testable without the host app.

## What a new adapter must do

1. Implement hello, welcome handling, heartbeat, reconnect with the same `sessionId`.
2. Store `sessionId` and the secret inside the document.
3. Execute operations from an allow-list (`server/allowed-ops.js` pattern) and never expose a raw "run any code" path without an explicit tool for it.
4. Return the same envelope for errors and results.
5. Add tests with a fake adapter (`scripts/lib/fake-plugin.mjs` takes `app` and `neutral: true` to speak the app-neutral names).

## Notes for UniRive

- The environment already has a Rive MCP and a Rive CLI skill that builds `.riv` files from text. UniRive should sit next to them and share the hub (session list, panel chat, activity log) rather than replace them. Decide that when the work starts.
- Rive has no live Plugin API like Figma's; whether an adapter can reach a running Rive editor, or must work on files, is the first thing to find out. That decides whether `scopes` are artboards in an open editor or entries in a file.
- Not decided: whether the panel is a Rive-side window or the existing Figma panel switching between apps.
