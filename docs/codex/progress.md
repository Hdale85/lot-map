# Codex port development record

The port starts from Lot Map 0.16.0 (`55768fe`). The fork is the development remote and the original MIT project is the upstream remote. Development and backups use the `codex-port` branch.

## Scope

The unit of monitoring is a chat and its identified descendants. A panel may close while collection continues. The port should reuse the upstream SVG and feed, display observed lifecycle activity, and work without a model call on its refresh path.

## First checkpoint

- Confirmed that the map drawing accepts a plain board. The Claude pane adapter can remain independent.
- Selected plugin-bundled lifecycle hooks for local event collection. Raw prompt, tool and transcript content must stay out of storage.
- Identified the documented MCP Apps thread entrypoint. Its empty input makes host-provided identity and background refresh the first integration tests.

The installation, verification evidence and known limitations belong here or in linked guides as each milestone lands.
