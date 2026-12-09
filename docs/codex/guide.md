# Lot Map for Codex

Lot Map puts the original animated activity map beside a local Codex chat. Each panel follows its own chat, including observed subagent work. You can close the panel while hooks continue collecting activity.

![Activity map with synthetic data](../codex-demo.png)

## Install

Use a local macOS or Linux Codex environment with Node.js 22.13 or later on the desktop process's PATH, including the built-in `node:sqlite` module. Verify the runtime with `node -e "require('node:sqlite')"`. Desktop UI testing used macOS build 26.1201.41126, which bundles runtime 0.174.0-alpha.17. Standalone CLI 0.163.0 can install the package but lacks the model-request hook coverage of that runtime. Windows hook execution and cloud chats are outside this version's supported environments.

From a terminal with Codex installed, run the following commands. They register this fork's development marketplace and install only Lot Map.

```sh
codex plugin marketplace add Hdale85/lot-map@codex-port
codex plugin add lot-map@lot-map-local
```

For an offline installation, extract the versioned archive into a permanent folder. From the directory containing `.agents/` and `codex/`, run `codex plugin marketplace add .`, then `codex plugin add lot-map@lot-map-local`. The archive and development branch include the compiled panel and all runtime code.

In desktop **Settings → Hooks**, review Lot Map's hook definitions and trust them to enable collection. In a local chat, **+** in the right panel opens **New tab**. Under **Open**, choose the Lot Map shortcut if it is visible. The **•••** beside **Open** shows more tools, including available plugin entries. Choose the Lot Map entry there, or pin it to the shortcut tiles. You can also ask **Open Lot Map**. Use the new-tab tools if the chat shows only a text reply. Each chat has its own map, which refreshes as you work. Codex controls tab placement and restoration.

## What the map can show

| Activity | Codex port | Upstream Claude Code |
| --- | --- | --- |
| Map and animations | Original SVG stations, pulses, routes, activity rows, theme and reduced motion | Original renderer and Claude pane controls |
| Model work | Observed requests, status and elapsed time when hooks identify a request | Model step hooks and context ring |
| Tools and MCP | Tool lifecycle and elapsed time. MCP calls have a generic label. | Tool, server and command classification with configuration options |
| Subagents | Child activity and concurrent operations within a root chat. Parent links require observed evidence. | Subagent loops and background task tracking |
| Waiting and interruption | Explicit wait tools, permission requests, interrupts and lifecycle endings when reported | Claude permission, tool and stop hooks |
| Usage and compaction | Token fields from reported model requests in the retained window. Observed compactions. | Context utilization and optional estimated per-call context growth |
| Skills and hooks | Supported lifecycle events and discovery calls. Codex provides incomplete coverage of skill loading and hook execution. | Dedicated skill and hook registration |
| Display modes | Desktop chat side panel or its in-app browser tab | Desktop, editor and terminal presentations |

The hook payload determines coverage. A live model request can cover reasoning and generation. Lot Map does not read reasoning text. A blank context ring means there is no measured utilization. Tool durations use the local receipt time of the corresponding start and finish. History, counts and usage cover the bounded local record, so they may change as older events leave it. Examples in the renderer preview use synthetic input. [Codex hook event reference](https://learn.chatgpt.com/docs/hooks)

## Local data and performance

Hooks reduce incoming events to an allowlist before writing to a private SQLite database. They discard prompts, command lines, filesystem paths, model outputs and tool arguments. Correlation IDs are hashed. Tool responses are inspected only for supported status or identity fields. The panel has no remote assets, analytics, or inference dependency.

The collector retains up to 128 chats and 192 recent observations per chat, with bounded reserves for 24 open operations and four root lifecycle events. Reads omit observations older than seven days, and a subsequent write prunes expired data. A stop event sets the turn to idle immediately. After two minutes without a turn update, an active turn shows **Activity unconfirmed**. Unfinished operations from before that gap leave the live display. Long operations can stay live while the same turn continues reporting. If a completion arrives later, the feed can show the measured duration. The panel also stops its timers when the connection goes quiet.

The default data directory is `~/.codex/lot-map/activity` (under `CODEX_HOME` when set). The optional absolute `LOT_MAP_DATA_DIR` override must be consistent for both the MCP and hook processes. Directory ownership and private permissions are checked. Run the plugin as your ordinary login user. Processes already running as that user share the operating system's trust boundary.

The native view uses the local MCP transport. A visible panel checks for a change roughly every 0.6 to 2.5 seconds. A hidden panel pauses reads and catches up when shown. Hook collection does not depend on an open panel. The optional browser transport opens a loopback-only listener on demand. A single-use link expires after one minute and the tab holds a separate, chat-bound session key. An inactive browser session expires after two hours. When the desktop withholds private MCP result metadata, the launcher uses a single-use, 45-second ticket tied to the same chat. These bounded launch records live under `$CODEX_HOME/lot-map/launch` (or `~/.codex/lot-map/launch`). Reopen the map if the MCP server restarts.

## Update or remove

For a Git marketplace, use `codex plugin marketplace upgrade lot-map-local`, then `codex plugin add lot-map@lot-map-local` to refresh the installed copy. For an offline install, register the new unpacked marketplace and reinstall. Review any changed hooks in desktop Settings.

```sh
codex plugin remove lot-map@lot-map-local
codex plugin marketplace remove lot-map-local
```

Removing the plugin stops new collection after active sessions reload their configuration. The private activity database is stored separately from the plugin cache. To erase retained data, close sessions using Lot Map and remove the Lot Map activity and launch directories you used.

## Troubleshooting

- **Lot Map missing from More tools and shortcut options.** Open a local Codex chat in the project where the plugin is enabled. A ChatGPT chat without a local project can have a different tools menu. A new local chat can refresh an older tool list.
- **Unknown resource.** Version 0.1.3 uses the original panel address across versions. If an existing tab still displays this error after updating, close that Lot Map tab and select the Lot Map entry again. A fresh local project chat loads the updated plugin if the current chat keeps an older registration.
- **No observed activity.** Verify Node.js, hook trust, local filesystem permissions and the data directory. Start a fresh turn and run a tool. Events that predate hook activation cannot be recovered.
- **Activity unconfirmed.** The timestamp shows when Lot Map last received activity. A long operation may still be running. If several turns pass without an update, check Lot Map under **Settings → Hooks**, especially after a plugin update.
- **Missing chat identity.** Close and reopen Lot Map in that chat. Some clients omit the host ID needed to bind the view. The plugin will keep telemetry inaccessible there.
- **Stale or expired tab.** Reopen the map to reconnect after a restart or long period of browser inactivity.
- **Some stations stay quiet.** Compare the activity with the hook coverage above. Absence of an event does not establish that the agent was idle.

## Build and verification

Runtime distribution has no third-party JavaScript package dependency. Development uses the versions of esbuild and Playwright pinned in `codex/ui/package-lock.json`. Run these commands from a source checkout.

```sh
npm ci --prefix codex/ui
node codex/ui/build.mjs codex/panel.mjs codex/assets/panel.html
node --test codex/collector/*.test.mjs
npm exec --prefix codex/ui -- playwright-core install chromium
npm test --prefix codex/ui
node scripts/codex-host-smoke.mjs
python3 scripts/codex/package.py
python3 scripts/codex/check-package.py
```

The release archive and SHA-256 checksum are written to `dist/`. The package script sorts and allowlists members and fixes archive timestamps and permissions. The source is licensed under the original MIT license. The web panel uses the system monospace font stack. The original terminal bitmap font provenance remains documented in the repository. [License](../../LICENSE) · [Font attribution](../../FONTS.md) · [Integration and host evidence](../codex-integration.md)
