#!/usr/bin/env bash
# Shoots a demo on a screen nobody sees. action.yml says what the variables are.
set -euo pipefail

fail() {
	echo "::error::$1"
	exit 1
}

# The second half runs on the hidden screen.
if [ "${1:-}" = --on-the-screen ]; then
	program=$2
	log=$(mktemp)
	unset WAYLAND_DISPLAY
	export XDG_SESSION_TYPE=x11 GDK_BACKEND=x11 QT_QPA_PLATFORM=xcb ELECTRON_OZONE_PLATFORM_HINT=x11
	jobs=()
	# Each one leads a group of its own, so whatever it started ends with it.
	stop() {
		for job in "${jobs[@]}"; do kill -- "-$job" 2>/dev/null || true; done
	}
	trap stop EXIT
	# Without a window manager, apps get no keyboard and no place on the screen.
	setsid openbox --sm-disable >/dev/null 2>&1 &
	jobs+=($!)
	sleep 0.5
	# These two are for the download only.
	unset GH_TOKEN GITHUB_TOKEN
	if [ -n "$SHOWRUN_ACTION_START" ]; then
		echo "Starting your app: $SHOWRUN_ACTION_START"
		setsid bash -c 'bash -c "$1"; echo $? >"$2"' app "$SHOWRUN_ACTION_START" "$log.ended" >"$log" 2>&1 &
		jobs+=($!)
	fi
	options=()
	# Chromium's sandbox doesn't work for root, which jobs in a container are.
	[ "$(id -u)" != 0 ] || options+=(--no-sandbox)
	setsid "$program" "${options[@]}" shoot "$SHOWRUN_ACTION_SCRIPT" 2>"$log.showrun" &
	demo=$!
	jobs+=("$demo")
	while kill -0 "$demo" 2>/dev/null; do
		# Nobody has to wait for an app that is gone.
		if [ -s "$log.ended" ] && [ "$(cat "$log.ended")" != 0 ]; then
			echo "::error::Your app ended with $(cat "$log.ended")."
			kill "$demo" 2>/dev/null || true
			break
		fi
		sleep 0.5
	done
	result=0
	wait "$demo" || result=$?
	if [ "$result" != 0 ]; then
		if [ -s "$log" ]; then
			echo "::group::What your app said"
			tail -n 100 "$log"
			echo "::endgroup::"
		fi
		if [ -s "$log.showrun" ]; then
			echo "::group::More from Showrun"
			tail -n 100 "$log.showrun"
			echo "::endgroup::"
		fi
	fi
	exit "$result"
fi

[ "$(uname -s)" = Linux ] || fail "This action needs a Linux runner, like ubuntu-latest."
[ -f "$SHOWRUN_ACTION_SCRIPT" ] || fail "There is no script $SHOWRUN_ACTION_SCRIPT."
[[ "$SHOWRUN_ACTION_SCREEN" =~ ^[1-9][0-9]{2,3}x[1-9][0-9]{2,3}$ ]] ||
	fail "The size of the screen looks like 1600x1000, not $SHOWRUN_ACTION_SCREEN."

as_root() {
	if [ "$(id -u)" = 0 ]; then "$@"; else sudo "$@"; fi
}

missing=()
command -v xvfb-run >/dev/null || missing+=(xvfb xauth)
command -v openbox >/dev/null || missing+=(openbox)
command -v xdotool >/dev/null || missing+=(xdotool)
if [ ${#missing[@]} != 0 ]; then
	echo "Installing ${missing[*]}"
	as_root apt-get update -qq
	as_root env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends "${missing[@]}" >/dev/null
fi

folder="${RUNNER_TEMP:-/tmp}/showrun-${SHOWRUN_ACTION_VERSION:-latest}"
program=$SHOWRUN_ACTION_PROGRAM
if [ -z "$program" ]; then
	program="$folder/Showrun-linux-x64.AppImage"
	if [ ! -f "$program" ]; then
		[ "$(uname -m)" = x86_64 ] || fail "Showrun needs an x64 runner."
		echo "Downloading Showrun ${SHOWRUN_ACTION_VERSION:-(the latest release)}"
		gh release download ${SHOWRUN_ACTION_VERSION:+"$SHOWRUN_ACTION_VERSION"} \
			--repo "$SHOWRUN_ACTION_REPOSITORY" --pattern Showrun-linux-x64.AppImage --dir "$folder" ||
			fail "Showrun couldn't be downloaded from $SHOWRUN_ACTION_REPOSITORY."
	fi
fi
[ -f "$program" ] || fail "There is no program $program."
program=$(realpath "$program")

# An AppImage needs FUSE to start, which runners don't have. Its files work without.
if [[ "$program" == *.AppImage ]]; then
	folder="${RUNNER_TEMP:-/tmp}/showrun-files-$(stat -c %i-%Y "$program")"
	if [ ! -d "$folder" ]; then
		mkdir -p "$folder.part"
		chmod +x "$program"
		(cd "$folder.part" && "$program" --appimage-extract >/dev/null)
		mv "$folder.part" "$folder"
	fi
	program="$folder/squashfs-root/showrun"
fi
# Where programs can't make a sandbox by themselves, like on Ubuntu, Chromium's helper may.
helper="$(dirname "$program")/chrome-sandbox"
if [ "$(id -u)" != 0 ] && [ -f "$helper" ] && [ ! -u "$helper" ] && ! unshare -Ur true 2>/dev/null; then
	as_root chown root:root "$helper"
	as_root chmod 4755 "$helper"
fi

exec xvfb-run -a -s "-screen 0 ${SHOWRUN_ACTION_SCREEN}x24 -noreset" \
	bash "${BASH_SOURCE[0]}" --on-the-screen "$program"
