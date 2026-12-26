#!/bin/bash
# scripts/release.sh's glibc check: check_glibc, run on scratch packages. It is
# the check that turns "does not run on a stranger's older machine" into a
# failed build here, so it must refuse anything over the floor and anything it
# cannot read, and must not pass a package it found nothing in.
#
# And check_links, beside it: what the two helpers compiled for a release are
# linked to, and nothing more.
#
# Uses the official Node from release.sh's cache (release/cache/node) as the
# binary at the floor, fetching it the way release.sh does if it is not there;
# the others are this machine's: the helper compiled with its cc, and an
# installed C++ library — both newer than the floor on any current distribution.
#
# Usage: bash scripts/test/release-glibc.test.sh   (exit status 0 = all pass)
set -uo pipefail
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
S="$(mktemp -d)"
trap 'rm -rf "$S"' EXIT
fail=0; ok() { echo "PASS  $1"; }; no() { echo "FAIL  $1"; fail=1; }
command -v objdump >/dev/null && command -v cc >/dev/null || { echo "SKIP  needs objdump and cc"; exit 0; }
# An installed library that needs a libstdc++ newer than the floor: the first
# of these that does (Fedora 44: ICU's needs GLIBCXX_3.4.30).
NEW_CXX=""
for f in /usr/lib64/libicuuc.so.* /usr/lib/x86_64-linux-gnu/libicuuc.so.* /usr/lib64/libQt6Core.so.6; do
  [ -f "$f" ] || continue
  v="$(objdump -T "$f" 2>/dev/null | awk '/\*UND\*/' | grep -o 'GLIBCXX_[0-9.]*' | sort -uV | tail -n 1)"
  if [ -n "$v" ] && [ "$(printf '%s\n3.4.25\n' "${v#GLIBCXX_}" | sort -V | tail -n 1)" != 3.4.25 ]; then NEW_CXX="$f"; break; fi
done

sed '/^# --- main ---/,$d' "$REPO/scripts/release.sh" > "$S/fns.sh"
# shellcheck source=/dev/null
source "$S/fns.sh"
set +e

# The official Node: exactly at the floor (glibc 2.28), so it must pass.
OUT_ROOT="$REPO/release" WORK="$S/node-work"
(fetch_node) >/dev/null 2>&1 || { echo "FAIL  could not fetch Node $NODE_VERSION"; exit 1; }
NODE_BIN="$S/node-work/node/bin/node"

# scan <label> — runs check_glibc on $S/<label>/deckhand, prints output and rc=N
scan() {
  ( WORK="$S/$1"; check_glibc ) 2>&1
  echo "rc=$?"
}
package() { rm -rf "$S/$1"; mkdir -p "$S/$1/deckhand/sub"; echo "$S/$1/deckhand"; }

p="$(package atfloor)"; cp "$NODE_BIN" "$p/sub/node"; echo 'not a binary' > "$p/README"
out="$(scan atfloor)"
grep -q 'rc=0$' <<<"$out" && grep -q '1 binaries, none newer' <<<"$out" \
  && ok "the official Node, at glibc 2.28 exactly, passes; text files are skipped" || no "at floor — got: $out"

p="$(package newglibc)"; cp "$NODE_BIN" "$p/node"
cc -O2 -o "$p/sub/deckhand-input" "$REPO/helper/deckhand-input.c" 2>/dev/null
need="$(objdump -T "$p/sub/deckhand-input" | grep -o 'GLIBC_[0-9.]*' | sort -uV | tail -n 1)"
out="$(scan newglibc)"
grep -q 'rc=1$' <<<"$out" && grep -q "needs glibc ${need#GLIBC_}: sub/deckhand-input" <<<"$out" && ! grep -q 'needs .*: node$' <<<"$out" \
  && ok "the helper compiled here ($need) is refused, and named; the Node beside it is not" || no "new glibc — got: $out"

if [ -n "$NEW_CXX" ]; then
  p="$(package newcxx)"; cp "$NEW_CXX" "$p/lib.so"
  out="$(scan newcxx)"
  grep -q 'rc=1$' <<<"$out" && grep -q 'needs libstdc++ .*: lib.so' <<<"$out" \
    && ok "a library needing this machine's newer libstdc++ ($(basename "$NEW_CXX")) is refused" || no "new libstdc++ — got: $out"
else
  no "no installed library needing a libstdc++ newer than 3.4.25 was found to test with"
fi

p="$(package broken)"; cp "$NODE_BIN" "$p/node"; head -c 64 "$NODE_BIN" > "$p/sub/cut-short"
out="$(scan broken)"
grep -q 'rc=1$' <<<"$out" && grep -q 'cannot read: sub/cut-short' <<<"$out" \
  && ok "an ELF file objdump cannot read is refused" || no "unreadable — got: $out"

p="$(package empty)"; echo 'nothing native' > "$p/README"
out="$(scan empty)"
grep -q 'rc=1$' <<<"$out" && grep -q 'no binaries found' <<<"$out" \
  && ok "a package with no binaries at all is refused (the scan is looking in the wrong place)" || no "empty — got: $out"

# --- What the helpers are linked to ---------------------------------------------

# links <label> — runs check_links on $S/<label>/deckhand, prints output and rc=N
links() {
  ( WORK="$S/$1"; check_links ) 2>&1
  echo "rc=$?"
}
# helpers <label> [<more for the display helper's link>] — a package with both
# helpers where a release has them: the real input helper, and for the display
# helper a program linked as it is, to libc and libwayland-client.
helpers() {
  local p; p="$(package "$1")"; mkdir -p "$p/helper" "$p/panel"
  cc -O2 -o "$p/helper/deckhand-input" "$REPO/helper/deckhand-input.c" \
    && echo 'int main(void) { return 0; }' | cc -x c -o "$p/panel/deckhand-panel" - -Wl,--no-as-needed -l:libwayland-client.so.0 ${2:-} \
    || { echo "FAIL  could not build the helpers to test with"; exit 1; }
  echo "$p"
}

p="$(helpers linked)" || { echo "$p"; exit 1; }
out="$(links linked)"
grep -q 'rc=0$' <<<"$out" && ! grep -q 'linked to lib' <<<"$out" \
  && ok "the two helpers linked to libc, and one to libwayland-client: passes" || no "as linked — got: $out"

helpers onemore -lm >/dev/null
out="$(links onemore)"
grep -q 'rc=1$' <<<"$out" && grep -q '  linked to libm.so.6: panel/deckhand-panel' <<<"$out" && [ "$(grep -c '  linked to' <<<"$out")" = 1 ] \
  && ok "a display helper linked to one library more is refused, the library named and no other" || no "one more library — got: $out"

p="$(helpers inputmore)"; cp "$p/panel/deckhand-panel" "$p/helper/deckhand-input"
out="$(links inputmore)"
grep -q 'rc=1$' <<<"$out" && grep -q '  linked to libwayland-client.so.0: helper/deckhand-input' <<<"$out" \
  && ok "each helper by its own list: the input helper is refused the display helper's library" || no "the input helper's list — got: $out"

for gone in helper/deckhand-input panel/deckhand-panel; do
  p="$(helpers gone)"; rm "$p/$gone"
  out="$(links gone)"
  grep -q 'rc=1$' <<<"$out" && grep -q "$gone is missing from the package" <<<"$out" \
    && ok "a package without $gone is refused" || no "without $gone — got: $out"
done

p="$(helpers cut)"; head -c 64 "$p/panel/deckhand-panel" > "$p/cut-short"; mv "$p/cut-short" "$p/panel/deckhand-panel"
out="$(links cut)"
grep -q 'rc=1$' <<<"$out" && grep -q 'cannot read: panel/deckhand-panel' <<<"$out" \
  && ok "a helper objdump cannot read is refused" || no "unreadable helper — got: $out"

# -nostdlib, so that it needs no static libc on this machine.
echo 'int main(void) { return 0; }' | cc -x c -static -nostdlib -Wl,-e,main -o "$S/linked-to-nothing" -
p="$(helpers nothing)"; cp "$S/linked-to-nothing" "$p/panel/deckhand-panel"
out="$(links nothing)"
grep -q 'rc=1$' <<<"$out" && grep -q 'cannot read: panel/deckhand-panel' <<<"$out" \
  && ok "a helper that names no library at all is refused (it was not read, or is not the helper)" || no "no library at all — got: $out"

# The build runs every check once nothing more changes the package, and before
# it is packed: cmd_build with each of its steps only saying its name.
out="$(
  OUT_ROOT="$S/build"
  for step in check_tools check_tagged_checkout fetch_node build_stage build_helper finish_stage check_glibc check_links check_licences pack; do
    eval "$step() { echo 'step $step'; }"
  done
  git() { :; }; tar() { :; }
  cmd_build v9.9.9 2>&1
)"
steps="$(sed -n 's/^step //p' <<<"$out" | tail -n 5 | tr '\n' ' ')"
[ "$steps" = "finish_stage check_glibc check_links check_licences pack " ] \
  && ok "a build runs all three checks after its last change to the package, then packs it" || no "a build's last steps — got: $steps"

exit $fail
