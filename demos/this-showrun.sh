#!/usr/bin/env bash
# Starts the Showrun that was built in this folder, from wherever it is called.
root=$(cd "$(dirname "$0")/.." && pwd)
exec "$root/node_modules/electron/dist/electron" "$root" "$@"
