---
name: open-lot-map
description: Open the local Lot Map activity view beside the current Codex conversation when the user requests it.
---

# Open Lot Map

For the native view, call the Lot Map `open_map` MCP tool once with `{}`. The local Codex runtime supplies the conversation identity. If the view opens inline, the user can expand it into the side panel. Let the view refresh itself after opening.

If the desktop reports that it cannot render the native view, or the user asks for the browser view, call `open_browser_map` once with `{}`. If the host exposes the result's `_meta.url` to a tool composition runtime, use that runtime to pass the URL directly to Codex's `open_in_codex` tool with `placement: "right"` and `target: { type: "browser", url }`. Leave `threadId` unset so the browser opens beside the current chat. Only accept an `http://127.0.0.1` URL with a port and a fragment from this tool. Keep the URL out of chat, tool output, logs, and files. If either capability is missing, report which capability the host did not provide.

If the tool is unavailable, check whether the local Lot Map plugin is enabled in Codex desktop. If the view reports that conversation identity is unavailable, relay that status. Use only the identity supplied by the host for this call.
