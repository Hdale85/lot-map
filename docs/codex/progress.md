# Codex port development record

The port starts from Lot Map 0.16.0 (`55768fe`). The fork is the development remote and the original MIT project is the upstream remote. Development and backups use the `codex-port` branch.

## Scope

The unit of monitoring is a chat and its identified descendants. A panel may close while collection continues. The port should reuse the upstream SVG and feed, display observed lifecycle activity, and work without a model call on its refresh path.

## First checkpoint

- Confirmed that the map drawing accepts a plain board. The Claude pane adapter can remain independent.
- Selected plugin-bundled lifecycle hooks for local event collection. Raw prompt, tool and transcript content must stay out of storage.
- Identified the documented MCP Apps thread entrypoint. Its empty input makes host-provided identity and background refresh the first integration tests.

The installation, verification evidence and known limitations belong here or in linked guides as each milestone lands.

## Desktop development checkpoint, December 9, 2026

The fork now contains the collector, renderer, native thread entrypoint, in-app browser transport, installer manifest and reproducible package scripts. Read the [installation and feature guide](guide.md) and [runtime acceptance record](../codex-integration.md) before changing a transport. Source-only development dependencies are pinned under `codex/ui`. The offline archive contains the built HTML.

- **Collector.** Plugin hooks persist allowlisted observations to a private, chat-keyed SQLite store. Resumed sessions, overlapping tools, compaction, cancellation, stale activity, late events, nested relationships with evidence, expiry, bounded history and concurrent writers have automated coverage.
- **Renderer.** The Codex adapter imports the original SVG generator, feed and formatting. It reuses the upstream themes and honors reduced motion. Claude registration stays independent. The [public preview](../codex-demo.md) is generated from synthetic observations.
- **Desktop runtime.** The bundled app-server discovered the local plugin, returned the UI resource and maintained two isolated boards in one project during a locally simulated model turn. In a disposable profile, the real runtime dispatched trusted session, prompt, model and stop hooks, showed a running model request, then reported five fixture tokens and returned the board to idle. The optional browser view rendered in an actual chat's in-app browser. Its shell count advanced while the chat was working, and its pause/resume control responded. Native menu discovery and switching between two actual desktop windows or chats are separate acceptance checks.
- **Performance.** On one macOS run with a populated store, the packaged shell and fresh Node process took 67 ms median and 91 ms at the 95th percentile across 60 hook invocations. Board reads took 0.48 ms median and 0.71 ms at the 95th percentile across 200 reads. The hook figure includes process startup. Most high-frequency events request asynchronous dispatch. Measure another machine with `node scripts/codex/benchmark.mjs`.
- **Review.** Independent browser tests caught a stale response after a native binding was revoked and a same-tab browser launch that could retain the old view. Regression tests cover both paths. Other checks exercise one-time browser links, expiration, reload, package contents and concurrent hook processes.
- **Upstream.** The original hook modules and MIT attribution are preserved. The Codex board adapter, panel controller, hooks and transport are isolated under `codex/`. The SVG mount and offline build could be reused by another host adapter. Changes to the Claude engine registration are unnecessary for this port.

Version 0.1.0 is a development candidate. Keep the native GUI acceptance result distinct from the protocol and in-app browser tests when assessing release readiness. Release publication and upstream integration require a separate owner decision.

The first verified 0.1.0 archive has SHA-256 `2270fd5902d8f8971eb9483dde41b0248c4f362da9f309f823a00083ed5da726`. macOS and the Linux CI runner produced identical bytes. CI tests the archive from a clean extraction and attaches the development build and checksum to the workflow run.

## Native panel acceptance

With the plugin hooks trusted, the installed desktop exposed Lot Map as an expanded MCP Apps panel in the originating chat. The panel showed a controlled shell operation and an in-progress model request during the same turn. This verifies native rendering and live refresh on this desktop build. A second local chat in the same project opened its own native panel. Its timed shell operation completed while the original chat was selected and appeared only in the test chat when switching back.

A subsequent desktop launch returned only the MCP text reply. Version 0.1.2 points to the new tab’s More tools and shortcut options menu in that reply and requests expansion once if a rendered card starts inline on a host that offers fullscreen. The launcher reserves the localhost transport for explicit browser requests. The running server keeps its bundled panel in memory so an upgrade can remove its old files while existing chats continue to read the panel.

The desktop also returned an unknown-resource error when a newer tab requested a versioned panel URI from an older chat server. Version 0.1.3 advertises the original URI in both tool discovery and the launch result. It accepts both previously advertised aliases for saved tabs.

Version 0.1.4 limits how long an unmatched model or tool start appears live. A quiet turn shows its last observation time, including when panel refresh stops. Late completion events still report the observed duration. Regression fixtures cover missing completions, delayed completions and a disconnected panel.
