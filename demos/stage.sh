#!/usr/bin/env bash
# Sets the stage for Showrun's own demos, and runs until the demo is done.
#
#   demos/stage.sh tour       An app, and a Showrun that has just been started.
#   demos/stage.sh showrun    A new version of that app, and Showrun with the demo of the old one.
#
# A Showrun program can follow. Without one it is this folder's build.
set -euo pipefail
cd "$(dirname "$0")/.."
electron=(node_modules/electron/dist/electron)
showrun=("${2:-demos/this-showrun.sh}")
# Chromium's sandbox doesn't work for root, which jobs in a container are.
if [ "$(id -u)" = 0 ]; then
	electron+=(--no-sandbox)
	showrun+=(--no-sandbox)
fi

# Everything it writes goes here, so that the demo starts the same way every time.
folder=$(mktemp -d)
trap 'exit 0' TERM INT
# At once, because Showrun would ask about unsaved changes.
trap 'kill -9 $(jobs -p) 2>/dev/null; wait; rm -rf "$folder"' EXIT
cp -r demos/taskbook.showrun demos/taskbook-take "$folder"
mkdir "$folder/showrun" "$folder/home"
echo '{"recordly.onboarding.v1.seen":true}' >"$folder/showrun/app-settings.json"

# A desktop to look at. See-through windows are black without a compositor.
hsetroot -cover public/wallpapers/sonoma-clouds.jpg
picom --backend xrender --config /dev/null >/dev/null 2>&1 &
sleep 0.5

version= project=()
if [ "$1" = showrun ]; then
	# The new version: dark, and its button has another name and another place.
	version='"theme": "dark", "addLabel": "Create project", "addPlace": "side",'
	project=("$folder/taskbook.showrun")
fi
TASKBOOK=$(
	cat <<-END
		{
			"log": "$folder/taskbook.jsonl", "userData": "$folder/taskbook", $version
			"position": [160, 60], "size": [960, 640]
		}
	END
) "${electron[@]}" tests/desktop-control/app/main.cjs &
until grep -qs '"ready"' "$folder/taskbook.jsonl"; do sleep 0.2; done

# Another port than usual, in case Showrun is open here already.
HOME="$folder/home" SHOWRUN_AGENT_CONTROL=47699 "${showrun[@]}" --user-data-dir="$folder/showrun" "${project[@]}" &
wait $!
