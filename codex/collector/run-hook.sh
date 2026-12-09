#!/bin/sh

/bin/sh "$PLUGIN_ROOT/run-node.sh" --disable-warning=ExperimentalWarning "$PLUGIN_ROOT/collector/hook.mjs" 2>/dev/null
exit 0
