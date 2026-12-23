#!/bin/bash
# Nobody sits at GitHub's Macs to answer macOS's permission questions, so this answers them
# in the machine's own permission database. Only for those throwaway machines.
set -euo pipefail
if [[ "${GITHUB_ACTIONS:-}" != "true" || "$(uname)" != "Darwin" ]]; then
	echo "This only runs on GitHub's Macs." >&2
	exit 1
fi

# macOS asks on behalf of the program that started everything, not of the one that needs it.
starter=$(sudo launchctl procinfo $$ | sed -n 's/^[[:space:]]*responsible path = //p' || true)
# The first call may download Electron and say so before it prints the path.
electron=$(node -p 'require("electron")' | tail -1)
echo "macOS $(sw_vers -productVersion), $(csrutil status) Started by: ${starter:-unknown}"

for database in "/Library/Application Support/com.apple.TCC/TCC.db" "$HOME/Library/Application Support/com.apple.TCC/TCC.db"; do
	for service in kTCCServiceAccessibility kTCCServicePostEvent kTCCServiceScreenCapture; do
		for program in "$starter" /bin/bash "$electron"; do
			[[ -n "$program" ]] || continue
			sudo sqlite3 "$database" "INSERT OR REPLACE INTO access
				(service, client, client_type, auth_value, auth_reason, auth_version,
				 indirect_object_identifier_type, indirect_object_identifier, flags, last_modified)
				VALUES ('$service', '$program', 1, 2, 4, 1, 0, 'UNUSED', 0, strftime('%s', 'now'));" ||
				echo "Could not allow $service for $program in $database"
		done
	done
done
sudo sqlite3 "/Library/Application Support/com.apple.TCC/TCC.db" \
	"SELECT service, client, auth_value FROM access WHERE service IN ('kTCCServiceAccessibility', 'kTCCServicePostEvent', 'kTCCServiceScreenCapture');"
