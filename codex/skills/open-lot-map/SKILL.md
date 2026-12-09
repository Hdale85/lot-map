---
name: open-lot-map
description: Open the local Lot Map activity view beside the current Codex conversation when the user requests it.
---

# Open Lot Map

Use the native view for “Open Lot Map” and requests for the side panel. If this chat already has an expanded Lot Map tab, reuse it. Otherwise call the Lot Map `open_map` MCP tool once with `{}`. Codex supplies the conversation identity. If native app inspection is available, check this chat’s MCP Apps tabs for the map and its motion control. Confirm it opened only after observing the panel. If only text appears or the panel cannot be verified, tell the user to open a new tab in that chat’s right panel. Under **Open**, select the Lot Map shortcut if visible. Otherwise open **•••** beside **Open** (More tools and shortcut options) and look for the Lot Map entry. Report if the entry is missing. The native view works with the chat’s existing shell permissions. Let it refresh itself.

Use the localhost browser view only when the user explicitly asks for that alternative. Verify that the runtime can run the packaged helper with access to the private ticket database and call Codex’s `open_in_codex` tool before creating a launch ticket. If the sandbox blocks redemption, give the native new-tab instructions above.

1. Call `open_browser_map` once with `{}`. Read its `structuredContent.handle` or its single text content item if the host exposes only text. Accept a handle only if it matches `^[A-Za-z0-9_-]{43}$`.
2. In a single tool composition call, run `/bin/sh <plugin-root>/run-node.sh --disable-warning=ExperimentalWarning <plugin-root>/launch-ticket.mjs <handle>` and pass the successful command's trimmed stdout directly to `open_in_codex`. Resolve the plugin root two directories above this skill's directory and quote both file paths for the shell. The ticket lasts 45 seconds. The launcher checks the shell's current `CODEX_THREAD_ID`, which Codex supplies.
3. Validate the entire trimmed URL against `^http://127\.0\.0\.1:([1-9][0-9]{0,4})/#[A-Za-z0-9_-]{43}$` and require the captured numeric port to be at most 65535. Call `open_in_codex` with `placement: "right"` and `target: { type: "browser", url }`. Leave `threadId` unset so the browser opens beside this chat.

Return only the open status from the composition call. Keep the URL out of chat, logs, and printed tool output. If the host lacks a required tool or the handoff fails, report the missing capability or failure without including the URL.

If the tool is unavailable, check whether the local Lot Map plugin is enabled in Codex desktop. If the view reports that conversation identity is unavailable, relay that status. Use only the identity supplied by the host for this call.
