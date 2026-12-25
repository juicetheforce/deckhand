#!/bin/bash
# The last thing an install says: cmd_install from scripts/install.sh with every
# step before it stubbed, so nothing is built, installed, stopped or started. An
# update ends by telling the person to close and reopen an open editor, since the
# one they have open may be too old to say so itself — and so does a release run
# again with nothing to do, since such an editor goes on offering the update. A
# first install and one rolled back do not.
#
# Usage: bash scripts/test/install-finish.test.sh   (exit status 0 = all pass)
set -uo pipefail
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
S="$(mktemp -d)"
trap 'rm -rf "$S"' EXIT
sed '/^# --- main ---/,$d' "$REPO/scripts/install.sh" > "$S/fns.sh"
fail=0; ok() { echo "PASS  $1"; }; no() { echo "FAIL  $1"; fail=1; }
LINE="If Deckhand's editor is open, close and reopen it."

# run <release version, or empty> <setup> — cmd_install against $S/data, its output and "rc=N"
run() {
  (
    # A step added to cmd_install later is not stubbed below: it must not reach the machine this runs on.
    export HOME="$S/home"; mkdir -p "$HOME"
    source "$S/fns.sh"
    sudo() { echo "a step this test does not stub ran: sudo $*"; exit 99; }
    RELEASE_VERSION="$1"
    START_SETTLE_SECONDS=0
    preflight() { :; }
    resolve_locations() {
      APP_DIR="$S/data/deckhand"; STAGE_DIR="$S/data/deckhand.new"; PREVIOUS_DIR="$S/data/deckhand.old"
      UNIT_DIR="$S/units"; UNIT_FILE="$UNIT_DIR/deckhand.service"; mkdir -p "$S/data"
    }
    stage() { mkdir -p "$STAGE_DIR/systemd"; echo v9.9.9 > "$STAGE_DIR/VERSION"; : > "$STAGE_DIR/systemd/deckhand.service"; }
    download_and_stage() { stage; }
    build_and_stage() { stage; }
    check_clean_checkout() { :; }
    install_udev_rule() { :; }; install_apparmor_profile() { :; }
    install_cli() { :; }; install_editor_launcher() { :; }; install_uninstaller() { :; }; install_desktop_entry() { :; }
    systemctl() { case "$*" in *MainPID*) echo 1234 ;; *is-active*) echo active ;; esac; }
    journalctl() { echo "deck XL attached"; }
    eval "$2"
    cmd_install
  ) 2>&1
  echo "rc=$?"
}
last() { grep -v '^rc=' <<<"$1" | tail -n 1 | sed 's/\x1b\[[0-9;]*m//g; s/^==> //'; }

for kind in "a release:v9.9.9" "a developer install:"; do
  name="${kind%%:*}" version="${kind#*:}"
  rm -rf "$S/data"
  out="$(run "$version" '')"
  grep -q '^rc=0$' <<<"$out" && grep -q 'Installed\.' <<<"$out" && ! grep -qF "$LINE" <<<"$out" && ok "$name, the first install: nothing about an editor" || no "$name, first — got: $out"
  echo v0.0.1 > "$S/data/deckhand/VERSION"
  out="$(run "$version" '')"
  grep -q '^rc=0$' <<<"$out" && [ "$(last "$out")" = "$LINE" ] && [ "$(grep -cF "$LINE" <<<"$out")" = 1 ] && ok "$name, an update: the last line says to close and reopen the editor" || no "$name, update — got: $out"
  # No deck attached: the grep finds nothing and warns; the line is still the last.
  out="$(run "$version" 'journalctl() { :; }; echo v0.0.1 > "$S/data/deckhand/VERSION"')"
  grep -q 'no Stream Deck attached' <<<"$out" && [ "$(last "$out")" = "$LINE" ] && ok "$name, an update with no deck attached: still the last line" || no "$name, no deck — got: $out"
  out="$(run "$version" 'service_is_up() { return 1; }; echo v0.0.1 > "$S/data/deckhand/VERSION"')"
  grep -q '^rc=1$' <<<"$out" && grep -q 'rolling back' <<<"$out" && ! grep -qF "$LINE" <<<"$out" && ok "$name, rolled back: nothing about an editor" || no "$name, rollback — got: $out"
done
out="$(run v9.9.9 'mkdir -p "$S/data/deckhand"; echo v9.9.9 > "$S/data/deckhand/VERSION"')"
grep -q '^rc=0$' <<<"$out" && grep -q 'already installed' <<<"$out" && [ "$(last "$out")" = "$LINE" ] && ! grep -q 'Stopping' <<<"$out" && ok "a release run again, nothing to do: the last line all the same" || no "already installed — got: $out"

exit $fail
