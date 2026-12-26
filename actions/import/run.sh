#!/usr/bin/env bash
# Sends INPUT_FILE to Xenon and writes what changed to the job summary.
# The key travels only in the environment, never on a command line or in the output.
# GitHub already masks values that come from secrets.
set -euo pipefail
summary="${GITHUB_STEP_SUMMARY:-/dev/null}"
if [ -z "${INPUT_KEY:-}" ]; then
  # Pull requests from forks get no secrets. Skipping is safer than any workaround.
  echo "::notice title=Xenon::No key, so nothing was sent. Pull requests from forks get no secrets; the report is sent once the change is in this repository."
  printf '### Xenon\n\nSkipped: no key. Pull requests from forks get no secrets.\n' >> "$summary"
  exit 0
fi
case "${INPUT_MODE:-follow-up}" in
  follow-up) flag=(--follow-up) ;;
  import) flag=() ;;
  *) echo "::error title=Xenon::mode must be follow-up or import." >&2; exit 1 ;;
esac
[ -f "$INPUT_FILE" ] || { echo "::error title=Xenon::No file at $INPUT_FILE." >&2; exit 1; }
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
file="$(cd "$(dirname "$INPUT_FILE")" && pwd)/$(basename "$INPUT_FILE")"
# The CLI needs its runtime dependencies once.
[ -d "$root/node_modules/zod" ] || (cd "$root" && npm ci --omit=dev --no-audit --no-fund --ignore-scripts >/dev/null)
out="$(XENON_URL="$INPUT_URL" XENON_KEY="$INPUT_KEY" node "$root/apps/cli/main.ts" import "$file" ${flag[@]+"${flag[@]}"})" # bash 3.2 rejects an empty array under set -u
echo "$out"
OUT="$out" MODE="${INPUT_MODE:-follow-up}" node -e '
  const r = JSON.parse(process.env.OUT);
  const lines = ["### Xenon", ""];
  if (process.env.MODE === "import") lines.push("New active report: " + r.findings + " findings.");
  else lines.push("| Still there | Not seen | New |", "|---:|---:|---:|", `| ${r.persistent} | ${r.missing} | ${r.added} |`, "",
    "Not seen is not the same as fixed. Check it in Xenon before closing anything.");
  if (r.left) lines.push("", "Left out: " + r.left + ".");
  process.stdout.write(lines.join("\n") + "\n");
' >> "$summary"
