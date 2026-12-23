#!/usr/bin/env bash
# Starts Mayobe Bros Admin (the AppImage next to this file). The menu entry runs this file, not the app, so that a problem
# that stops the app before it can show anything is still said out loud: what is missing and the command that installs it.
#
# Tested by admin-app/test/linuxLauncher.test.ts with a fake AppImage and fake tools on PATH.
#   MAYOBE_ADMIN_APPIMAGE  use this file instead of Mayobe-Admin.AppImage next to this script (tests)
#   MAYOBE_ADMIN_WAIT_SECONDS  how long a launch may wait for a copy that is already open before the notice (default 8; tests)
set -u

HERE="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")" && pwd)"
APP="${MAYOBE_ADMIN_APPIMAGE:-$HERE/Mayobe-Admin.AppImage}"
TITLE="Mayobe Bros Admin"
LOGDIR="${XDG_STATE_HOME:-$HOME/.local/state}/mayobe-admin"
# Where the app keeps its settings. While a copy is open it holds a link there named SingletonLock.
PROFILE="${XDG_CONFIG_HOME:-$HOME/.config}/mayobe-admin"

# One message, in a window when there is a screen, always also in the terminal.
tell() {
  local title="$1" text="$2"
  printf '%s\n%s\n' "$title" "$text" >&2
  [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ] || return 0
  if command -v zenity >/dev/null 2>&1; then
    zenity --error --no-markup --width=520 --title="$TITLE" --text="$title"$'\n\n'"$text" >/dev/null 2>&1 && return 0
  fi
  if command -v kdialog >/dev/null 2>&1; then
    kdialog --title "$TITLE" --error "$title"$'\n\n'"$text" >/dev/null 2>&1 && return 0
  fi
  if command -v xmessage >/dev/null 2>&1; then
    xmessage -center "$title"$'\n\n'"$text" >/dev/null 2>&1 && return 0
  fi
  if command -v notify-send >/dev/null 2>&1; then
    notify-send -u critical "$title" "$text" >/dev/null 2>&1
  fi
  return 0
}

# A short notice that needs no answer (never a dialog: the app is on its way). Always also in the terminal.
note() {
  local title="$1" text="$2"
  printf '%s\n%s\n' "$title" "$text" >&2
  [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ] || return 0
  if command -v notify-send >/dev/null 2>&1; then
    notify-send -a "$TITLE" "$title" "$text" >/dev/null 2>&1 || true
  elif command -v zenity >/dev/null 2>&1; then
    zenity --notification --text="$title"$'\n'"$text" >/dev/null 2>&1 || true
  fi
  return 0
}

# The process number of the copy of the app that is open (the target of SingletonLock ends in "-<process number>"), or nothing
# when no copy is open or the link is left over from one that is gone.
open_copy() {
  local link pid
  link="$(readlink "$PROFILE/SingletonLock" 2>/dev/null)" || return 0
  pid="${link##*-}"
  case "$pid" in '' | *[!0-9]*) return 0 ;; esac
  kill -0 "$pid" 2>/dev/null && printf '%s' "$pid"
  return 0
}

# The command that installs the FUSE 2 library on this computer's package manager.
fuse_command() {
  if command -v apt-get >/dev/null 2>&1; then
    if apt-cache show libfuse2t64 >/dev/null 2>&1; then echo "sudo apt install -y libfuse2t64"; else echo "sudo apt install -y libfuse2"; fi
  elif command -v dnf >/dev/null 2>&1; then echo "sudo dnf install -y fuse-libs"
  elif command -v pacman >/dev/null 2>&1; then echo "sudo pacman -S fuse2"
  elif command -v zypper >/dev/null 2>&1; then echo "sudo zypper install libfuse2"
  else echo "install the FUSE 2 library (libfuse.so.2) with your package manager"
  fi
}

has_fuse() {
  local ld
  ld="$(command -v ldconfig 2>/dev/null || true)"
  [ -n "$ld" ] || ld="/sbin/ldconfig"
  [ -x "$ld" ] || return 0 # cannot tell: do not block the start on a guess
  "$ld" -p 2>/dev/null | grep -q 'libfuse\.so\.2'
}

if [ ! -f "$APP" ]; then
  tell "The app file is missing" "Expected: $APP"$'\n\n'"Install the app again: download the install script from the project and run it, or download the AppImage from https://github.com/Matt763/Mayobe-Bros-Web/releases"
  exit 1
fi

if [ ! -x "$APP" ]; then
  tell "The app file cannot be started" "It is not marked as a program. Run this once, then start the app again:"$'\n\n'"chmod +x \"$APP\""
  exit 1
fi

if ! has_fuse; then
  tell "One thing must be installed first" "The app needs the FUSE 2 library, and this computer does not have it. Run this in a terminal, then start the app again:"$'\n\n'"$(fuse_command)"
  exit 1
fi

# Run the app and watch how it ends: one that stops within seconds with an error is told to the person, with the last lines it printed.
mkdir -p "$LOGDIR" 2>/dev/null || true
LOG="$LOGDIR/last-start.log"
before="$(open_copy)" # a copy that was open before this launch (empty: none)
started="$(date +%s)"
"$APP" "$@" 2> >(tee "$LOG" >&2) &
app=$!

# A copy that is already open answers this launch within a second or two: it shows its window and this launch ends. A copy that
# has stopped answering is closed by the app itself after about 20 seconds, and this launch then opens the app (measured
# 2026-12-23). Nothing shows on the screen meanwhile, so say what is happening. A copy that is only slow (still starting on a busy
# computer: 7 seconds was measured) may answer after the notice, so the notice says "if it stays that way".
# MAYOBE_ADMIN_WAIT_SECONDS: how long to wait (tests).
watch=""
if [ -n "$before" ]; then
  (
    n="${MAYOBE_ADMIN_WAIT_SECONDS:-8}"
    while [ "$n" -gt 0 ]; do
      sleep 1
      n=$((n - 1))
    done
    # still waiting, and the same copy still holds the app
    if kill -0 "$app" 2>/dev/null && [ "$(open_copy)" = "$before" ]; then
      note "Mayobe Bros Admin is still opening" "The copy that was already open is not answering. If it stays that way, it is closed and a new one opens. This can take about half a minute."
    fi
  ) &
  watch=$!
fi

wait "$app"
status=$?
[ -z "$watch" ] || kill "$watch" 2>/dev/null || true
wait 2>/dev/null || true
elapsed=$(( $(date +%s) - started ))

if [ "$status" -ne 0 ] && [ "$elapsed" -lt 8 ]; then
  last="$(grep -v 'vaInitialize\|libva\|dbus' "$LOG" 2>/dev/null | tail -n 4 | cut -c1-200)"
  tell "The app stopped right after it started" "It ended with status $status."$'\n\n'"${last:-No message was printed.}"$'\n\n'"The full text is in: $LOG"$'\n'"If this keeps happening, send that file to the Administrator, or download the newest app from https://github.com/Matt763/Mayobe-Bros-Web/releases"
fi
exit "$status"
