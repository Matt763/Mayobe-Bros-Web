#!/usr/bin/env bash
# Installs the Mayobe Bros Admin app as an AppImage (the Linux build that can update itself) and removes the old
# .deb copy (package mayobe-admin), which cannot update itself.
#
#   bash admin-app/scripts/install-linux.sh              install the newest version listed below
#   bash admin-app/scripts/install-linux.sh 0.3.1        install that version
#   bash admin-app/scripts/install-linux.sh --dry-run    show what would happen and change nothing
#   bash admin-app/scripts/install-linux.sh --from FILE  use an AppImage that is already on this computer (checksum still checked)
#
# Order, so you are never left without a working app: download, check the checksum, install, check that it starts, and
# only then remove the .deb. sudo is asked for only to remove the .deb (and, if needed, to install libfuse2).
set -euo pipefail

VERSION="0.3.12"
DRY=0
FROM=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --dry-run) DRY=1 ;;
    --from) shift; FROM="${1:-}"; [ -n "$FROM" ] || { echo "--from needs the path of an AppImage file"; exit 2; } ;;
    [0-9]*.[0-9]*.[0-9]*) VERSION="$1" ;;
    *) echo "Unknown option: $1"; exit 2 ;;
  esac
  shift
done
# --from FILE: use an AppImage that is already on this computer instead of downloading it (the checksum is still checked
# against the release, so the file must be the real one of that version).
if [ -n "$FROM" ] && [ ! -f "$FROM" ]; then echo "File not found: $FROM"; exit 2; fi

REPO="Matt763/Mayobe-Bros-Web"
BASE="https://github.com/${REPO}/releases/download/admin-v${VERSION}"
FILE="Mayobe-Admin-${VERSION}-x86_64.AppImage"
DIR="${HOME}/Applications"
# The installed file has NO version in its name: when the app updates itself it keeps a name without a version and replaces the
# file in place; with a version in the name it would make a new file and delete this one, and the menu entry would point at nothing.
APP="${DIR}/Mayobe-Admin.AppImage"
LAUNCH="${DIR}/mayobe-admin-launch.sh"
SRC_LAUNCH="$(cd "$(dirname "$0")" && pwd)/mayobe-admin-launch.sh"
DESKTOP="${HOME}/.local/share/applications/mayobe-admin.desktop"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

say() { printf '%s\n' "$*"; }
run() { if [ "$DRY" = 1 ]; then say "  (dry run) $*"; else "$@"; fi; }

[ "$(uname -m)" = "x86_64" ] || { say "This build is for 64-bit Intel/AMD computers (x86_64), not $(uname -m)."; exit 1; }
command -v curl >/dev/null || { say "curl is needed. Install it with: sudo apt install curl"; exit 1; }

SRC="$TMP/${FILE}"
[ -z "$FROM" ] || SRC="$FROM"
say "1/5  Getting version ${VERSION}"
if [ "$DRY" = 1 ]; then
  say "  (dry run) would download ${BASE}/latest-linux.yml and $([ -n "$FROM" ] && echo "use ${FROM}" || echo "${BASE}/${FILE}")"
else
  curl -fsSL --retry 3 -o "$TMP/latest-linux.yml" "${BASE}/latest-linux.yml"
  if [ -n "$FROM" ]; then
    say "     using the file already on this computer: ${FROM}"
  else
    curl -fL --retry 3 -o "$SRC" "${BASE}/${FILE}"
  fi
fi

say "2/5  Checking the checksum against the one in the release"
if [ "$DRY" = 0 ]; then
  want="$(awk -v f="$FILE" '$0 ~ "url: " f "$" {g=1} g && /sha512:/ {print $2; exit}' "$TMP/latest-linux.yml")"
  [ -n "$want" ] || { say "The release has no checksum for ${FILE}. Nothing was installed."; exit 1; }
  if command -v openssl >/dev/null; then
    have="$(openssl dgst -sha512 -binary "$SRC" | base64 -w0)"
  else
    have="$(python3 -I -c 'import sys,hashlib,base64;print(base64.b64encode(hashlib.sha512(open(sys.argv[1],"rb").read()).digest()).decode())' "$SRC")"
  fi
  if [ "$want" != "$have" ]; then
    say "The downloaded file does not match the release checksum. Nothing was installed."
    exit 1
  fi
  say "     checksum matches"
else
  say "  (dry run) would compare the sha512 of the file with latest-linux.yml"
fi

say "3/5  Installing to ${DIR}"
run mkdir -p "$DIR" "$(dirname "$DESKTOP")"
if [ "$DRY" = 0 ]; then
  [ -L "$APP" ] && rm -f "$APP" # an earlier version of this script made a link here
  install -m 0755 "$SRC" "$APP"
  # earlier installs kept the version in the file name: remove those copies (only files of exactly this name)
  for old in "$DIR"/Mayobe-Admin-[0-9]*.[0-9]*.[0-9]*-x86_64.AppImage; do
    [ -f "$old" ] || continue
    say "     removing the old copy ${old}"
    rm -f "$old"
  done
  # the launcher says what is missing when the app cannot start (scripts/mayobe-admin-launch.sh)
  if [ -f "$SRC_LAUNCH" ]; then
    install -m 0755 "$SRC_LAUNCH" "$LAUNCH"
    EXEC="$LAUNCH"
  else
    say "     the launcher file is missing next to this script, so the menu will start the app directly"
    EXEC="$APP"
  fi
  # the app's logo is inside the AppImage (11 sizes); register it so the menu and the taskbar show it
  ( cd "$TMP" && "$APP" --appimage-extract 'usr/share/icons/*' >/dev/null 2>&1 ) || true
  for d in "$TMP"/squashfs-root/usr/share/icons/hicolor/*/apps; do
    [ -f "$d/mayobe-admin.png" ] || continue
    size="$(basename "$(dirname "$d")")"
    mkdir -p "${HOME}/.local/share/icons/hicolor/${size}/apps"
    cp "$d/mayobe-admin.png" "${HOME}/.local/share/icons/hicolor/${size}/apps/mayobe-admin.png"
  done
  command -v gtk-update-icon-cache >/dev/null && gtk-update-icon-cache -f -t "${HOME}/.local/share/icons/hicolor" >/dev/null 2>&1 || true
  cat > "$TMP/entry.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Mayobe Bros Admin
Icon=mayobe-admin
Comment=Write and publish posts on mayobebros.com
Exec=${EXEC}
Terminal=false
Categories=Office;
StartupWMClass=mayobe-admin
EOF
  # GNOME keeps the menu entry it first read in memory and does NOT notice that the file under the same name changed (after
  # the old .deb was removed, every click still started /opt/Mayobe Bros Admin/mayobe-admin, which no longer existed). When
  # the entry changes, take it away first, give the desktop time to forget it, then write the new one: a name that went away
  # and came back is read again.
  if [ -f "$DESKTOP" ] && ! cmp -s "$TMP/entry.desktop" "$DESKTOP"; then
    say "     the menu entry changed: removing it so that the desktop forgets the old one"
    rm -f "$DESKTOP"
    command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "$(dirname "$DESKTOP")" >/dev/null 2>&1 || true
    sleep 8
  fi
  install -m 0644 "$TMP/entry.desktop" "$DESKTOP"
  say "     installed ${APP}"
else
  say "  (dry run) would install ${APP} and a menu entry"
fi

say "4/5  Checking that the app can start"
if [ "$DRY" = 0 ]; then
  # "--appimage-version" works without FUSE, so it proves nothing: look for the library the AppImage really loads
  has_fuse() { ldconfig -p 2>/dev/null | grep -q 'libfuse\.so\.2'; }
  if ! has_fuse; then
    say "     the AppImage needs the FUSE 2 library; installing it (sudo)"
    sudo apt-get install -y libfuse2t64 2>/dev/null || sudo apt-get install -y libfuse2 || true
    has_fuse || { say "The FUSE 2 library is still missing, so the app cannot start. The old app was NOT removed."; exit 1; }
  fi
  say "     the FUSE library is present"
else
  say "  (dry run) would check the AppImage starts (and install libfuse2 if it is missing)"
fi

say "5/5  Removing the old .deb copy, if there is one"
# "dpkg -s" also succeeds for a package that was removed but whose settings are still recorded, so read the real state
deb_state="$(dpkg-query -W -f='${Status}' mayobe-admin 2>/dev/null || true)"
removed_deb=0
case "$deb_state" in
  *"install ok installed"*)
    if [ "$DRY" = 1 ]; then say "  (dry run) would run: sudo apt-get remove -y mayobe-admin"; else sudo apt-get remove -y mayobe-admin || say "     could not remove the old package. Run this yourself: sudo apt-get remove -y mayobe-admin"; fi
    removed_deb=1 ;;
  *"config-files"*)
    if [ "$DRY" = 1 ]; then say "  (dry run) would run: sudo dpkg --purge mayobe-admin"; else sudo dpkg --purge mayobe-admin || say "     could not clear the old package settings. Run this yourself: sudo dpkg --purge mayobe-admin"; fi
    removed_deb=1 ;;
  *) say "     no .deb copy is installed" ;;
esac

# the menu database, so the new entry is read
if [ "$DRY" = 0 ] && command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database "$(dirname "$DESKTOP")" >/dev/null 2>&1 || true
fi

say ""
if [ "$removed_deb" = 1 ]; then
  say "The desktop kept a copy of the old menu entry in memory. If clicking the app in the menu says it cannot start it,"
  say "log out of the computer and log in again once; the new entry is read then."
  say ""
fi
say "Done. Start it from the applications menu (Mayobe Bros Admin) or run: ${LAUNCH}"
say "Keep the files in ${DIR}: the app updates Mayobe-Admin.AppImage in place when a new version is published."
