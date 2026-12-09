#!/bin/sh

# Desktop launches can have a minimal PATH.
lot_map_node=$(command -v node)
if [ -z "$lot_map_node" ]; then
  for candidate in /opt/homebrew/bin/node /usr/local/bin/node /usr/bin/node; do
    if [ -x "$candidate" ]; then
      lot_map_node=$candidate
      break
    fi
  done
fi

if [ -n "$lot_map_node" ]; then
  "$lot_map_node" --disable-warning=ExperimentalWarning "$PLUGIN_ROOT/collector/hook.mjs" 2>/dev/null
fi
exit 0
