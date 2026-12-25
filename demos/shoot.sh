#!/usr/bin/env bash
# Shoots one of Showrun's own demos on a hidden screen. README.md says what it needs.
#
#   demos/shoot.sh tour       What Showrun does
#   demos/shoot.sh showrun    Shoot again
#
# A Showrun program can follow. Without one it is this folder's build.
set -euo pipefail
cd "$(dirname "$0")/.."
demo=${1:?Which demo? tour or showrun}
program=$(realpath "${2:-demos/this-showrun.sh}")
# The same script that the GitHub Action runs.
export SHOWRUN_ACTION_SCRIPT=demos/$demo.yaml SHOWRUN_ACTION_SCREEN=1280x800
export SHOWRUN_ACTION_START="demos/stage.sh $demo '$program'" SHOWRUN_ACTION_PROGRAM=$program
export SHOWRUN_ACTION_VERSION="" SHOWRUN_ACTION_REPOSITORY=""
exec bash .github/actions/shoot/shoot.sh
