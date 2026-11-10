# Security Policy

UniFigma is a private, single-owner project that runs only on the owner's machine. There is no hosted service and no published package.

## Reporting

Tell the owner directly (the repository is private; use its Security tab or contact the owner). Do not put details in any public place.

## What runs and what it can touch

- A background **hub** listens on `127.0.0.1:38451` (and `::1`). Three WebSocket endpoints:
  - `/plugin` for Figma plugin windows: rejects any web `Origin` (Figma's plugin iframe reports `null`); each file proves its identity with a per-file secret stored in the document (trust on first use); a wrong secret is refused before anything else.
  - `/client` for MCP processes (one per Claude session): needs the hub token from `hub.json` in the data folder; rejects any `Origin`.
  - `/wake` for the wake hooks: same token, no `Origin`.
- `figma_write` runs JavaScript in a VM sandbox without `require`, `process`, `fs`, network. `figma_exec` runs JavaScript against the real Plugin API inside Figma by design; treat it as full control of the open file.
- Panel messages can drive a Claude session. They never carry permission: tool-permission prompts stay in the terminal or app, and the hub does not relay approvals.
- The wake hooks edit `~/.claude/settings.json`. They are **installed by default** when the hub starts (backup first, refuses a file that is not valid JSON, idempotent). Switching them off in the panel is remembered (`wake-optout.json`); `UNIFIGMA_WAKE=off` disables the automatic install.
- Attachments from the panel are checked (type allow-list, magic bytes, size and count caps), saved under the data folder and only ever read, never executed; Claude is told they are data, not instructions.
- Data kept locally under `%LOCALAPPDATA%\UniFigma`: chat history, per-file operation log, trust hashes, hub token. Nothing leaves the machine.

## In scope

- Sandbox escape from `figma_write`
- The hub accepting connections from non-local or web origins, or without the token
- A process other than the real plugin impersonating a known Figma file
- Command or code injection through MCP tool parameters
- Leakage of Figma document data or conversation history outside the machine
- The hooks installer damaging or leaking the user's settings

## Out of scope

- Anything that needs an already-compromised local account
- Vulnerabilities in Figma Desktop, the Figma Plugin API, or Claude Code themselves
- Denial of service against your own local hub
