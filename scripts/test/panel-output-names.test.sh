#!/bin/bash
# The display helper finds its output by the kernel's connector name, and on
# GNOME by mutter's spelling of it, a name as given always winning
# (panel/output-name.c). Its table is held equal to the daemon's
# (src/connector-names.ts), and every lookup in panel/wayland.c goes through it.
# Usage: bash scripts/test/panel-output-names.test.sh   (after npm run build:ts)
set -euo pipefail
R="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
fail=0
[ -f "$R/dist/connector-names.js" ] || { echo "FAIL dist/connector-names.js is not built: npm run build:ts first"; exit 1; }
# The daemon's table, as kernel and mutter names in pairs (each prefix with a number).
mapfile -t pairs < <(cd "$R" && node --input-type=module -e "
  const { MUTTER_PREFIXES, mutterConnector } = await import('./dist/connector-names.js');
  for (const [k] of MUTTER_PREFIXES) for (const n of ['1', '3', '12']) { console.log(k + n); console.log(mutterConnector(k + n)); }")
[ "${#pairs[@]}" -ge 2 ] || { echo "FAIL no table read from dist/connector-names.js"; exit 1; }
cc -O2 -Wall -Wextra -Werror -o "$T/names" "$R/scripts/test/panel-output-names.c" "$R/panel/output-name.c"
"$T/names" "${pairs[@]}" || fail=1
# Every lookup by name in the helper goes through output_pick: none compares names itself.
if grep -nE 'strcmp\((outputs\[[a-z]+\]\.|o->|target->|announced->)name' "$R/panel/wayland.c"; then
  echo "FAIL panel/wayland.c compares an output's name itself, not through output_pick"; fail=1
else
  echo "ok   panel/wayland.c finds outputs only through output_pick"
fi
grep -q 'output-name.c' "$R/panel/Makefile" && echo "ok   the Makefile builds output-name.c" || { echo "FAIL panel/Makefile does not build output-name.c"; fail=1; }
exit $fail
