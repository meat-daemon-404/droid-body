#!/usr/bin/env sh
# =============================================================================
# droid-body v3.2.0 — Safe Dry-Run ADB Script (droid-body.adb-script/v3.2)
# Source:      send-status-note (skill)
# Source SHA:  11c338c2f3d486e5505aeacecdb65dd8
# Serial:      emulator-5554
# Generated:   2026-12-30T10:00:00.000Z
#
# SAFETY DEFAULT: DRY_RUN=1 (prints commands without executing).
# To actually execute mutating steps on an attached device you MUST pass:
#   DRY_RUN=0 ALLOW_WRITE=1 sh <this-script.sh>
# High-risk steps additionally pause for explicit HITL confirmation.
# =============================================================================
set -eu

DRY_RUN="${DRY_RUN:-1}"
ALLOW_WRITE="${ALLOW_WRITE:-0}"
HITL_APPROVED="${HITL_APPROVED:-0}"
ADB_SERIAL='emulator-5554'

run_ro() {
  printf '%s\n' "[PREFLIGHT] $*"
  if [ "$DRY_RUN" != "0" ]; then
    return 0
  fi
  "$@"
}

run_write() {
  if [ "$DRY_RUN" != "0" ]; then
    printf '%s\n' "[DRY-RUN] $*"
    return 0
  fi
  if [ "$ALLOW_WRITE" != "1" ]; then
    printf '%s\n' "[BLOCKED] Set ALLOW_WRITE=1 to execute mutating adb command: $*" >&2
    exit 2
  fi
  "$@"
}

confirm_hitl() {
  _step_id="$1"
  _cats="$2"
  _summary="$3"
  printf '%s\n' "[HITL-CHECKPOINT] step=${_step_id} risk=[${_cats}] ${_summary}"
  if [ "$DRY_RUN" != "0" ]; then
    return 0
  fi
  if [ "$HITL_APPROVED" = "1" ]; then
    printf '%s\n' "[HITL-APPROVED-ENV] step=${_step_id}"
    return 0
  fi
  printf '%s' "Approve step ${_step_id}? [y/N]: "
  read -r _ans || _ans="n"
  case "$_ans" in
    y|Y|yes|YES) printf '%s\n' "[HITL-APPROVED] step=${_step_id}" ;;
    *) printf '%s\n' "[HITL-DENIED] Aborting before step=${_step_id}" >&2; exit 3 ;;
  esac
}

# --- Preflight Assertions ---
command -v adb >/dev/null 2>&1 || { printf '%s\n' "[PREFLIGHT-FAIL] adb not found in PATH" >&2; exit 1; }
run_ro 'adb' 'devices' '-l'
if [ "$DRY_RUN" = "0" ]; then
  adb devices | awk 'NR>1 && $2=="device" {print $1}' | grep -Fxq -- "$ADB_SERIAL" || {
    printf '%s\n' "[PREFLIGHT-FAIL] Device $ADB_SERIAL is not online" >&2
    exit 1
  }
fi
# Expected logical resolution: 1080x2400
run_ro 'adb' '-s' 'emulator-5554' 'shell' 'wm' 'size'
run_ro 'adb' '-s' 'emulator-5554' 'exec-out' 'uiautomator' 'dump' '/dev/tty'

# --- Compiled Action Steps ---
# [step-1] navigate: Ensure device is on Launcher home screen
run_write 'adb' '-s' 'emulator-5554' 'shell' 'am' 'start' '-n' 'com.droidbody.launcher/.MainActivity'

# [step-2] tap strategy=resource-id: Open Messages app tile
#   selectors: resource-id=com.droidbody.launcher:id/app_messages -> content-desc=Open Messages -> exact-text=Messages
run_write 'adb' '-s' 'emulator-5554' 'shell' 'input' 'tap' '536' '840'

# [step-3] input strategy=resource-id: Enter status update into composer field
#   selectors: resource-id=com.droidbody.messages:id/input_message -> content-desc=Message input -> exact-text=Release v1.0 verified — all 6 suites green.
run_write 'adb' '-s' 'emulator-5554' 'shell' 'input' 'text' 'Build%sv1.0%sgreen%son%sNode%s20/24%s—%sready%sfor%sapproval.'

# [step-4] tap strategy=resource-id: Send outgoing status message
#   selectors: resource-id=com.droidbody.messages:id/btn_send -> content-desc=Send outgoing message -> exact-text=Send Message
confirm_hitl 'step-4' 'outbound' 'Send outgoing status message'
run_write 'adb' '-s' 'emulator-5554' 'shell' 'input' 'tap' '876' '1810'

# --- Rollback & Recovery Notes ---
# Post-flight read-only check (manual):
#   adb -s emulator-5554 exec-out uiautomator dump /dev/tty
# Return to Home screen (manual):
#   adb -s emulator-5554 shell input keyevent 3
# [outbound] Review sent messages/posts immediately after approval; use in-app unsend/delete if incorrect content was dispatched.

printf '%s\n' "[DONE] droid-body script finished (DRY_RUN=${DRY_RUN})"
