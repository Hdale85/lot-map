# Codex panel preview

The screenshot shows Lot Map's panel renderer with synthetic activity. Synthetic Codex lifecycle hooks pass through the production normalizer and board projection. The example includes a model request, a subagent applying a patch, an MCP error and token usage. The context ring has no percentage because these hooks supply no context-window measurement.

![Synthetic Lot Map activity in a narrow Codex panel](codex-demo.png)

The Codex panel uses the same SVG renderer and feed grouping as the Claude Code plugin. It keeps the original palette, station layout, monospace font stack, and SVG animations. The panel follows the host theme and system reduced-motion setting. The motion control pauses playback while activity updates continue. An unreported context or token metric stays out of the panel.

## Reproduce the screenshot

From the repository root with Node.js and a Playwright Chromium browser installed, run:

```sh
npm ci --prefix codex/ui
npm exec --prefix codex/ui -- playwright-core install chromium
LOT_MAP_SCREENSHOT=../../docs/codex-demo.png npm test --prefix codex/ui
```

For an existing Microsoft Edge installation, set `LOT_MAP_TEST_BROWSER_CHANNEL=msedge` and skip the browser download. The screenshot path is relative to `codex/ui`. The tests load the bundle without network access and check rendering, motion controls, live operation timing, and clearing activity before a conversation is rebound.
