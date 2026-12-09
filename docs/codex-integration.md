# Lot Map in Codex desktop

Lot Map is a locally installed Codex plugin. It draws activity for a single Codex chat and its subagents. The port uses the original Lot Map drawing and preserves the upstream MIT notice. [Upstream project](https://github.com/alexeyw/lot-map)

## How a chat gets its map

1. Trusted local lifecycle hooks record supported activity. The hook input supplies the session ID and includes subagent IDs for subagent lifecycle events. The collector uses these identifiers to keep chats separate, including chats working in the same checkout. [Hook inputs](https://learn.chatgpt.com/docs/hooks#common-input-fields)
2. The `open_map` MCP tool advertises a thread entrypoint. The desktop host creates a separate view instance for each chat and opens one when the user selects its content tab. The entrypoint sends empty tool arguments. [Thread entrypoint contract](https://github.com/openai/mcp-extensions/blob/main/docs/spec.md#thread-entrypoint)
3. The server uses the host-provided `_meta.threadId` to select activity. The runtime bundled with the inspected desktop build inserts the loaded thread ID before forwarding a direct MCP call. It also adds thread and session IDs to agent-initiated calls. [Direct calls](https://github.com/openai/codex/blob/rust-v0.174.0-alpha.17/codex-rs/app-server/src/request_processors/mcp_processor.rs#L805-L882), [agent calls](https://github.com/openai/codex/blob/rust-v0.174.0-alpha.17/codex-rs/core/src/mcp_tool_call.rs#L1549-L1567)
4. The panel refreshes through its local MCP bridge. Each refresh checks both the host's thread ID and the panel binding. The panel pauses requests while hidden. Hook collection follows the chat lifecycle independently of panel visibility. No agent turn is needed to refresh a board.

The map only displays activity supported by the collector. The hooks interface does not supply the model's remaining context capacity as a universal measurement. The port should leave missing metrics unavailable. It avoids transcript reads because transcript contents are private and their format is outside the hook contract. [Hooks reference](https://learn.chatgpt.com/docs/hooks)

## Packaging and host versions

The repository marketplace is `Lot Map Local` and the plugin selector is `lot-map@lot-map-local`. The plugin installs a local Node.js MCP process, bundled hooks, and the one-shot launcher skill from `codex/`. The installed runtime skips bundled hooks for the portable root-manifest format. The package uses `.codex-plugin/plugin.json` so that its hooks are discoverable on that runtime. [Local marketplace format](https://developers.openai.com/plugins/build/plugins#marketplace-metadata), [Bundled runtime hook loader](https://github.com/openai/codex/blob/rust-v0.174.0-alpha.17/codex-rs/core-plugins/src/loader.rs#L942-L952)

The inspected macOS installation reports ChatGPT desktop `26.1201.41126` (build `33981`), bundled Codex CLI `0.174.0-alpha.17` and standalone CLI `0.163.0`. The extension specification lists desktop thread tabs. The bundled browser help describes inspecting an MCP App already opened in a chat's side panel. The installer, hooks, and local MCP protocol path were exercised with the bundled CLI. The standalone `0.163.0` CLI installed the plugin. Its hook inventory lacked `PreModelRequest`. Desktop discoverability and the visible panel lifecycle require a separate app test. [MCP Extensions support](https://github.com/openai/mcp-extensions/blob/main/docs/spec.md#platform-support), [Desktop version guidance](https://github.com/openai/mcp-extensions/blob/main/docs/patterns.md#versioning)

See the [installation guide](codex/guide.md) for setup, hook trust, troubleshooting, and update commands.

## Isolated runtime verification

Run `node scripts/codex-host-smoke.mjs` after building the panel. The harness prefers the macOS desktop's bundled binary and accepts `CODEX_BIN` as an override. It uses a disposable Codex profile with a test marketplace, a loopback Responses fixture, and synthetic hook events. It leaves the user's Codex profile untouched. The test exercises a plugin installation, a reinstallation with a synthetic version increment, uninstall, and marketplace removal.

The bundled runtime passed discovery of hooks and thread entrypoint metadata, HTML resource loading, and bound refresh calls in two chats sharing the same project directory. The harness applies the same exact-hash approval as `/hooks` inside the disposable profile. The runtime then dispatched session, prompt, and model hooks during a loopback turn and recorded a completed model request, token usage, and stop after the turn. Additional synthetic tool events sent through the installed hook runner distinguished the two chats. Native MCP and browser refreshes both updated before the held-open model response ended. The runtime replaced a forged MCP thread ID, and the launcher rejected cross-chat and repeated ticket redemption. The harness exercises these behaviors through API requests. [Codex hook review write](https://github.com/openai/codex/blob/rust-v0.174.0-alpha.17/codex-rs/tui/src/hooks_rpc.rs#L57-L85)

## Desktop acceptance

The browser fallback was opened with the desktop's own right-panel browser tool in a live Codex chat on macOS build 33981. The panel displayed the original SVG and synthetic hook feed. Its shell operation count and duration advanced between observations while the chat was active. Pause and Resume both worked.

The native panel also passed a live two-chat test on this build. Both chats used the same project and the installed plugin with trusted hooks.

| Acceptance check | Observed in Codex desktop |
| --- | --- |
| Native view appears beside a chat | Both chats opened Lot Map as an expanded MCP Apps panel. |
| View updates during an active turn | The originating panel showed current model activity and a controlled shell operation. |
| Chats remain isolated | A separate timed operation appeared only on the second chat's board. |
| Switching displays the corresponding map | Switching to the original chat showed its own feed. Returning to the test chat showed its completed Shell row. |
| Hidden chat collection continues | The test operation was running at the switch and completed while the original chat was selected. |

Version 0.1.1 requests `fullscreen` as the preferred initial mode on the UI resource returned by `resources/read`. On desktop this is the expanded native app view. The panel also advertises both supported modes at initialization. The documented thread entrypoint opens on user action. Opening the panel automatically at chat creation has no documented contract. [Display modes](https://github.com/openai/mcp-extensions/blob/main/docs/spec.md#display-modes) The browser fallback is available where Codex can compose a local shell command with its right-panel browser tool. The launcher passes a ticket handle from MCP to a packaged helper that redeems it only for the current host-supplied `CODEX_THREAD_ID`. A private, bounded SQLite file under `CODEX_HOME/lot-map/launch` holds pending tickets for up to 45 seconds and prunes expired rows on the next launch. The helper's output goes directly to the browser tool. The browser exchanges its one-use loopback link for a chat-bound view and follows the browser's tab lifecycle. App-server RPC is suitable for testing an isolated runtime. It does not automatically subscribe to chats already owned by the desktop process. [Built-in browser split view](https://learn.chatgpt.com/docs/browser#arrange-tabs-and-chat), [Codex App Server](https://learn.chatgpt.com/docs/app-server)

For a blank or disconnected map, check that the chat runs locally, the plugin is enabled, its hooks are trusted, and the bundled MCP process can find `node` in the desktop runtime's `PATH`. Close and reopen the view in the intended chat if it reports missing or mismatched identity. The map never falls back to a chat chosen by title, project directory, or last activity.
