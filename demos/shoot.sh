#!/usr/bin/env bash
# Shoots Showrun's own demo on a hidden screen. README.md says what it needs.
#
#   demos/shoot.sh [a Showrun program; without one it is this folder's build]
set -euo pipefail
cd "$(dirname "$0")/.."
program=$(realpath "${1:-demos/this-showrun.sh}")
# The same script that the GitHub Action runs.
export SHOWRUN_ACTION_SCRIPT=demos/showrun.yaml SHOWRUN_ACTION_SCREEN=1280x800
export SHOWRUN_ACTION_START="demos/stage.sh '$program'" SHOWRUN_ACTION_PROGRAM=$program
export SHOWRUN_ACTION_VERSION="" SHOWRUN_ACTION_REPOSITORY=""
exec bash .github/actions/shoot/shoot.sh
