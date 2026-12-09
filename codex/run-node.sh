#!/bin/sh

# Desktop launches can have a minimal PATH.
lot_map_node=$(command -v node)
case "$lot_map_node" in
  /*) ;;
  *) lot_map_node= ;;
esac

if [ -z "$lot_map_node" ]; then
  for candidate in /opt/homebrew/bin/node /usr/local/bin/node /usr/bin/node; do
    if [ -x "$candidate" ]; then
      lot_map_node=$candidate
      break
    fi
  done
fi

if [ -z "$lot_map_node" ]; then
  printf '%s\n' 'Lot Map requires Node.js 22.13 or newer.' >&2
  exit 127
fi

exec "$lot_map_node" "$@"
