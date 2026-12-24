#!/bin/bash
# Runs a command on a screen nobody sees, with a small window manager.
# Needs xvfb, openbox and xdotool. Usage: on-hidden-screen.sh <command…>
set -euo pipefail
size="${SCREEN_SIZE:-1280x800}"
exec xvfb-run -a -s "-screen 0 ${size}x24 -noreset" bash -c '
	unset WAYLAND_DISPLAY
	export XDG_SESSION_TYPE=x11
	openbox --sm-disable &
	manager=$!
	trap "kill $manager 2>/dev/null" EXIT
	sleep 0.5
	"$@"
' on-hidden-screen "$@"
