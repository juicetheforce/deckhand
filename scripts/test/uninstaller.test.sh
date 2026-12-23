#!/bin/bash
# deckhand-uninstall: install_uninstaller and remove_uninstaller from
# scripts/install.sh, run against a scratch HOME, and the wrapper they write
# run for real against a stub install.sh standing in for the installed one.
#
# Usage: bash scripts/test/uninstaller.test.sh   (exit status 0 = all pass)
set -uo pipefail
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
S="$(mktemp -d)"
trap 'rm -rf "$S"' EXIT
sed '/^# --- main ---/,$d' "$REPO/scripts/install.sh" > "$S/fns.sh"
export HOME="$S/home"; mkdir -p "$HOME"
export TMPDIR="$S/tmp"; mkdir -p "$TMPDIR"
source "$S/fns.sh"
set +e   # install.sh sets -e; this test runs commands that are meant to fail
APP_DIR="$HOME/.local/share/deckhand"
fail=0; ok() { echo "PASS  $1"; }; no() { echo "FAIL  $1"; fail=1; }

# A stand-in for the installed install.sh: reports how it was run, then does
# what a real uninstall does to its own surroundings — deletes the app
# directory (its own file included) and the wrapper — and exits 7.
mkdir -p "$APP_DIR"
cat > "$APP_DIR/install.sh" <<STUB
#!/bin/bash
echo "ran as: \$0"
echo "args: \$*"
rm -rf '$APP_DIR' '$UNINSTALLER'
exit 7
STUB

install_uninstaller >/dev/null
[ -x "$UNINSTALLER" ] && grep -qxF "$UNINSTALL_MARKER" "$UNINSTALLER" && ok "wrapper written, with its marker" || no "no wrapper"

out="$("$UNINSTALLER" --purge 2>&1)"; status=$?
ran_as="$(sed -n 's/^ran as: //p' <<<"$out")"
[ -n "$ran_as" ] && [ "$ran_as" != "$APP_DIR/install.sh" ] && [[ "$ran_as" == "$TMPDIR"/deckhand-uninstall.* ]] \
  && ok "ran a temporary copy, not the installed script ($ran_as)" || no "ran as: '$ran_as'"
grep -qx 'args: uninstall --purge' <<<"$out" && ok "passed \"uninstall\" and its arguments" || no "args: $out"
[ "$status" = 7 ] && ok "exit status passed through" || no "exit status $status"
[ -z "$(ls -A "$TMPDIR")" ] && ok "temporary copy removed" || no "left in TMPDIR: $(ls -A "$TMPDIR")"
[ ! -e "$APP_DIR" ] && [ ! -e "$UNINSTALLER" ] && ok "the run could delete the app and the wrapper under itself" || no "app or wrapper still there"

# The installed script gone: says so, removes its copy, fails.
mkdir -p "$APP_DIR"; install_uninstaller >/dev/null; rm -f "$APP_DIR/install.sh"
out="$("$UNINSTALLER" 2>&1)"; status=$?
[ "$status" = 1 ] && grep -q 'install.sh is missing' <<<"$out" && [ -z "$(ls -A "$TMPDIR")" ] \
  && ok "no installed script: says so, exits 1, leaves nothing" || no "missing script ($status): $out"

remove_uninstaller >/dev/null
[ ! -e "$UNINSTALLER" ] && ok "remove_uninstaller removes ours" || no "ours not removed"
printf '#!/bin/sh\necho someone else\n' > "$UNINSTALLER"
install_uninstaller >/dev/null 2>&1; grep -q 'someone else' "$UNINSTALLER" && ok "a foreign file is not overwritten" || no "foreign file overwritten"
remove_uninstaller >/dev/null 2>&1; [ -f "$UNINSTALLER" ] && ok "a foreign file is not removed" || no "foreign file removed"

# end_twitch_link: before the service stops, a linked Twitch account's link is
# ended at Twitch through the installed CLI — best effort, never failing the
# uninstall. A stub stands in for the bundled node: it logs how it was run and
# answers with $TWITCH_REPLY.
STATE_DIR="$HOME/.local/state/deckhand"; mkdir -p "$STATE_DIR" "$APP_DIR/runtime" "$APP_DIR/dist"
: > "$APP_DIR/dist/cli.js"
CALLS="$S/node-calls"
cat > "$APP_DIR/runtime/node" <<STUB
#!/bin/bash
echo "\$*" >> '$CALLS'
printf '%s' "\$TWITCH_REPLY"
STUB
chmod +x "$APP_DIR/runtime/node"
rm -f "$STATE_DIR/credentials.json" "$CALLS"
out="$(end_twitch_link 2>&1)"; status=$?
[ "$status" = 0 ] && [ -z "$out" ] && [ ! -e "$CALLS" ] && ok "end_twitch_link: nothing linked — asks nothing, says nothing" || no "nothing linked ($status): $out"
printf '{\n  "vts": { "token": "t" }\n}\n' > "$STATE_DIR/credentials.json"
out="$(end_twitch_link 2>&1)"; [ -z "$out" ] && [ ! -e "$CALLS" ] && ok "end_twitch_link: other secrets but no Twitch — asks nothing" || no "no Twitch: $out"
printf '{\n  "twitch": { "refreshToken": "r" }\n}\n' > "$STATE_DIR/credentials.json"
out="$(TWITCH_REPLY='{ "link": "not-set-up", "revoked": true }' end_twitch_link 2>&1)"; status=$?
[ "$status" = 0 ] && grep -q 'Ended the Twitch link at Twitch' <<<"$out" && grep -qx "$APP_DIR/dist/cli.js twitch remove --json" "$CALLS" \
  && ok "end_twitch_link: linked — runs deckhand twitch remove, and says Twitch ended it" || no "linked ($status): $out / $(cat "$CALLS" 2>/dev/null)"
out="$(TWITCH_REPLY='{ "link": "not-set-up", "revoked": false }' end_twitch_link 2>&1)"; status=$?
[ "$status" = 0 ] && grep -q 'did not confirm' <<<"$out" && grep -q 'twitch.tv/settings/connections' <<<"$out" \
  && ok "end_twitch_link: Twitch did not confirm — says so and where to end it, and the uninstall goes on" || no "unconfirmed ($status): $out"
rm -f "$APP_DIR/runtime/node"
out="$(end_twitch_link 2>&1)"; status=$?
[ "$status" = 0 ] && grep -q 'did not confirm' <<<"$out" && ok "end_twitch_link: no CLI to run — says so, and the uninstall goes on" || no "no CLI ($status): $out"
grep -n 'end_twitch_link$' "$REPO/scripts/install.sh" | head -1 | cut -d: -f1 > "$S/call-line"
grep -n 'Stopping and disabling the service' "$REPO/scripts/install.sh" | cut -d: -f1 > "$S/stop-line"
[ "$(cat "$S/call-line")" -lt "$(cat "$S/stop-line")" ] && ok "cmd_uninstall ends the Twitch link before it stops the service, which holds the tokens" || no "end_twitch_link is not called before the service stops"
# end_discord_authorization: the same, for Discord's tokens, through the same stub.
cat > "$APP_DIR/runtime/node" <<STUB
#!/bin/bash
echo "\$*" >> '$CALLS'
printf '%s' "\$DISCORD_REPLY"
STUB
chmod +x "$APP_DIR/runtime/node"
rm -f "$CALLS"
printf '{\n  "twitch": { "refreshToken": "r" }\n}\n' > "$STATE_DIR/credentials.json"
out="$(end_discord_authorization 2>&1)"; [ -z "$out" ] && [ ! -e "$CALLS" ] && ok "end_discord_authorization: other secrets but no Discord — asks nothing" || no "no Discord: $out"
printf '{\n  "discord": { "refreshToken": "r" }\n}\n' > "$STATE_DIR/credentials.json"
out="$(DISCORD_REPLY='{ "setUp": false, "revoked": true }' end_discord_authorization 2>&1)"; status=$?
[ "$status" = 0 ] && grep -q 'Revoked .*at Discord' <<<"$out" && grep -qx "$APP_DIR/dist/cli.js discord remove --json" "$CALLS" \
  && ok "end_discord_authorization: set up — runs deckhand discord remove, and says Discord revoked it" || no "set up ($status): $out / $(cat "$CALLS" 2>/dev/null)"
out="$(DISCORD_REPLY='{ "setUp": false, "revoked": false }' end_discord_authorization 2>&1)"; status=$?
[ "$status" = 0 ] && grep -q 'did not confirm' <<<"$out" && grep -q 'Authorized Apps' <<<"$out" \
  && ok "end_discord_authorization: Discord did not confirm — says so and where to remove it, and the uninstall goes on" || no "unconfirmed ($status): $out"
rm -f "$APP_DIR/runtime/node"
grep -n 'end_discord_authorization$' "$REPO/scripts/install.sh" | head -1 | cut -d: -f1 > "$S/call-line"
[ "$(cat "$S/call-line")" -lt "$(cat "$S/stop-line")" ] && ok "cmd_uninstall revokes Discord's authorization before it stops the service" || no "end_discord_authorization is not called before the service stops"
# put_back_touch_mappings: on GNOME, the touchscreen mappings pairing wrote are
# put back by the installed code, run with the state directory it was given;
# nothing is run without a record, and a failure never fails the uninstall.
mkdir -p "$APP_DIR/runtime" "$APP_DIR/dist/services"
: > "$APP_DIR/dist/services/gnome-touch-map.js"
cat > "$APP_DIR/runtime/node" <<STUB
#!/bin/bash
echo "\$* state=\$DECKHAND_STATE_DIR" >> '$CALLS'
printf '%s' "\$MAP_REPLY"
exit \${MAP_EXIT:-0}
STUB
chmod +x "$APP_DIR/runtime/node"
rm -f "$CALLS" "$STATE_DIR/gnome-touch-map.json"
out="$(put_back_touch_mappings 2>&1)"; status=$?
[ "$status" = 0 ] && [ -z "$out" ] && [ ! -e "$CALLS" ] && ok "put_back_touch_mappings: no record — runs nothing, says nothing" || no "no record ($status): $out"
printf '{ "touchscreens": {} }\n' > "$STATE_DIR/gnome-touch-map.json"
out="$(MAP_REPLY='/org/gnome/desktop/peripherals/touchscreens/222a:0001/output: put back as it was, unset' put_back_touch_mappings 2>&1)"; status=$?
[ "$status" = 0 ] && grep -q 'Touchscreen mapping: .*222a:0001/output: put back as it was, unset' <<<"$out" \
  && grep -qx "$APP_DIR/dist/services/gnome-touch-map.js restore state=$STATE_DIR" "$CALLS" \
  && ok "put_back_touch_mappings: a record — runs the installed restore with this state directory, and says what it put back" || no "record ($status): $out / $(cat "$CALLS" 2>/dev/null)"
out="$(MAP_REPLY='cannot be read' MAP_EXIT=1 put_back_touch_mappings 2>&1)"; status=$?
[ "$status" = 0 ] && grep -q 'Could not put back' <<<"$out" && grep -q 'cannot be read' <<<"$out" \
  && ok "put_back_touch_mappings: the restore fails — says so and why, and the uninstall goes on" || no "failed restore ($status): $out"
rm -f "$APP_DIR/runtime/node"
out="$(put_back_touch_mappings 2>&1)"; status=$?
[ "$status" = 0 ] && grep -q 'Could not put back' <<<"$out" && ok "put_back_touch_mappings: no installed code to run — says so, and the uninstall goes on" || no "no code ($status): $out"
rm -f "$STATE_DIR/gnome-touch-map.json"
# In cmd_uninstall: after the service stops (nothing else writes), before the app and its state are removed.
body="$(sed -n '/^cmd_uninstall() {/,/^}/p' "$REPO/scripts/install.sh")"
at() { grep -n -m1 -e "$1" <<<"$body" | cut -d: -f1; }
put="$(at '^  put_back_touch_mappings$')"; stop="$(at 'systemctl --user disable --now deckhand')"; app="$(at 'rm -rf "\$APP_DIR"')"; state="$(at 'rm -rf "\$STATE_DIR"')"
[ -n "$put" ] && [ -n "$stop" ] && [ -n "$app" ] && [ -n "$state" ] && [ "$stop" -lt "$put" ] && [ "$put" -lt "$app" ] && [ "$put" -lt "$state" ] \
  && ok "cmd_uninstall puts the mappings back after stopping the service and before removing the app and its state" || no "put_back_touch_mappings misplaced (put=$put stop=$stop app=$app state=$state)"
# Uninstalling removes Deckhand's rule, every paired touchscreen's rule and the
# pairing helper; sudo and udevadm stand-ins, access re-applied (not run here).
mkdir -p "$S/etc"
UDEV_RULE_DST="$S/etc/60-deckhand.rules"; TOUCH_RULES_GLOB="$S/etc/61-deckhand-touchscreens*.rules"; TOUCH_ACCESS_DST="$S/etc/deckhand-touch-access"
TOUCH_RULES_DST="$S/etc/61-deckhand-touchscreens-1000.rules"
touch "$UDEV_RULE_DST" "$TOUCH_RULES_DST" "$S/etc/61-deckhand-touchscreens-1001.rules" "$TOUCH_ACCESS_DST"
sudo() { "$@"; }; udevadm() { :; }; retrigger_udev() { echo re-applied; }
touchscreen_nodes() { echo /dev/input/event15; }; setfacl() { echo "setfacl $*" >> "$S/setfacl.log"; }
out="$(remove_udev_rule 2>&1)"
[ ! -e "$UDEV_RULE_DST" ] && [ -z "$(ls "$S/etc")" ] && grep -q re-applied <<<"$out" && grep -q "setfacl -x u:$(id -u) /dev/input/event15" "$S/setfacl.log" \
  && ok "uninstall removes the rule, every user's paired-touchscreen rules and the pairing helper, and takes the user's ACL off each touchscreen" || no "remove_udev_rule — $out; left: $(ls "$S/etc")"
touch "$TOUCH_RULES_DST"
out="$(remove_udev_rule 2>&1)"
[ ! -e "$TOUCH_RULES_DST" ] && ok "…the paired touchscreens' rules even when Deckhand's own rule is already gone" || no "touch rules left behind — $out"
unset -f sudo udevadm touchscreen_nodes setfacl

exit $fail
