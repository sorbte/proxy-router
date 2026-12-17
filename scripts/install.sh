#!/usr/bin/env bash
# Install or update Proxy Router into a stable folder (Linux / macOS).
#
# Chrome / Edge do not auto-update unpacked extensions. This script keeps one stable
# installation folder (default: ${XDG_DATA_HOME:-$HOME/.local/share}/proxy-router) and
# replaces the extension files inside it, so the extension ID and its chrome.storage.local
# data (proxy accounts, site bindings, auto-mode direct/proxy lists) are preserved. After an update, open
# chrome://extensions and click Reload on Proxy Router.
#
# Usage:
#   scripts/install.sh                          # latest GitHub release
#   scripts/install.sh --dir ./ProxyRouter        # custom stable folder
#   scripts/install.sh --source ./proxy-router-extension-v2.0.0.zip
#                                                # offline package; put SHA256SUMS.txt next to it
#   scripts/install.sh --source https://...zip    # URL package; downloads sibling SHA256SUMS.txt
#   scripts/install.sh --force                  # reinstall the same version
set -euo pipefail

REPO="sorbte/proxy-router"
INSTALL_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/proxy-router"
SOURCE=""
FORCE=0

usage() {
  sed -n '2,16p' "$0" | sed 's/^# \{0,1\}//'
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dir)
      [[ $# -ge 2 ]] || { echo "--dir needs a value" >&2; exit 2; }
      INSTALL_DIR="$2"
      shift 2
      ;;
    --source)
      [[ $# -ge 2 ]] || { echo "--source needs a value" >&2; exit 2; }
      SOURCE="$2"
      shift 2
      ;;
    --force)
      FORCE=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown argument: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

for tool in curl unzip; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "Required tool not found: $tool" >&2
    exit 1
  fi
done

TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/proxy-router-install.XXXXXX")"
trap 'rm -rf "$TMP_DIR"' EXIT

ZIP_PATH=""
SUMS_PATH="$TMP_DIR/SHA256SUMS.txt"
EXPECTED_VERSION=""

if [[ -n "$SOURCE" ]]; then
  if [[ -f "$SOURCE" ]]; then
    ZIP_PATH="$TMP_DIR/$(basename "$SOURCE")"
    cp "$SOURCE" "$ZIP_PATH"
    sums_sibling="$(dirname "$SOURCE")/SHA256SUMS.txt"
    if [[ ! -f "$sums_sibling" ]]; then
      echo "Offline package requires SHA256SUMS.txt next to it: $sums_sibling" >&2
      exit 1
    fi
    cp "$sums_sibling" "$SUMS_PATH"
    echo "Offline package: $SOURCE"
  elif [[ "$SOURCE" =~ ^https?:// ]]; then
    ZIP_PATH="$TMP_DIR/$(basename "${SOURCE%%\?*}")"
    echo "Downloading package: $SOURCE"
    curl -fL --retry 3 --connect-timeout 20 -o "$ZIP_PATH" "$SOURCE"
    source_path="${SOURCE%%\?*}"
    sums_url="${source_path%/*}/SHA256SUMS.txt"
    echo "Downloading required SHA256SUMS.txt ..."
    curl -fsSL --retry 3 --connect-timeout 20 -o "$SUMS_PATH" "$sums_url"
  else
    echo "--source must be an existing .zip file or an http(s) URL: $SOURCE" >&2
    exit 2
  fi
else
  echo "Fetching the latest release from github.com/$REPO ..."
  RELEASE_JSON="$(curl -fsSL --retry 3 --connect-timeout 20 \
    -H 'User-Agent: proxy-router-installer' \
    "https://api.github.com/repos/$REPO/releases/latest")"
  ZIP_URL="$(printf '%s' "$RELEASE_JSON" \
    | grep -o '"browser_download_url":[[:space:]]*"[^"]*proxy-router-extension-v[^"]*\.zip"' \
    | head -n 1 | sed 's/.*"\(https[^"]*\)"/\1/')"
  SUMS_URL="$(printf '%s' "$RELEASE_JSON" \
    | grep -o '"browser_download_url":[[:space:]]*"[^"]*SHA256SUMS\.txt"' \
    | head -n 1 | sed 's/.*"\(https[^"]*\)"/\1/')"
  TAG="$(printf '%s' "$RELEASE_JSON" \
    | grep -o '"tag_name":[[:space:]]*"[^"]*"' | head -n 1 | sed 's/.*"\([^"]*\)"$/\1/')"
  if [[ -z "$ZIP_URL" ]]; then
    echo "The latest release has no proxy-router-extension-*.zip asset." >&2
    exit 1
  fi
  if [[ -z "$SUMS_URL" ]]; then
    echo "The latest release has no SHA256SUMS.txt asset; refusing to install without checksum verification." >&2
    exit 1
  fi
  EXPECTED_VERSION="${TAG#v}"
  ZIP_PATH="$TMP_DIR/$(basename "${ZIP_URL%%\?*}")"
  echo "Latest release: v$EXPECTED_VERSION"
  echo "Downloading: $(basename "$ZIP_PATH")"
  curl -fL --retry 3 --connect-timeout 20 -o "$ZIP_PATH" "$ZIP_URL"
  curl -fsSL --retry 3 --connect-timeout 20 -o "$SUMS_PATH" "$SUMS_URL"
fi

if [[ ! -s "$ZIP_PATH" ]]; then
  echo "The package was not downloaded." >&2
  exit 1
fi
if [[ ! -s "$SUMS_PATH" ]]; then
  echo "SHA256SUMS.txt is required; refusing to install without checksum verification." >&2
  exit 1
fi

ZIP_NAME="$(basename "$ZIP_PATH")"
EXPECTED_HASH="$(awk -v name="$ZIP_NAME" '$2 == name || $2 == "*" name { print $1; exit }' "$SUMS_PATH")"
if [[ -z "$EXPECTED_HASH" ]]; then
  echo "SHA256SUMS.txt has no entry for $ZIP_NAME; refusing to install." >&2
  exit 1
fi
if [[ ! "$EXPECTED_HASH" =~ ^[0-9a-fA-F]{64}$ ]]; then
  echo "SHA256SUMS.txt has an invalid hash for $ZIP_NAME." >&2
  exit 1
fi
if command -v sha256sum >/dev/null 2>&1; then
  ACTUAL_HASH="$(sha256sum "$ZIP_PATH" | awk '{print $1}')"
elif command -v shasum >/dev/null 2>&1; then
  ACTUAL_HASH="$(shasum -a 256 "$ZIP_PATH" | awk '{print $1}')"
else
  echo "Required tool not found: sha256sum or shasum" >&2
  exit 1
fi
if [[ "${ACTUAL_HASH,,}" != "${EXPECTED_HASH,,}" ]]; then
  echo "SHA256 mismatch: expected $EXPECTED_HASH, got $ACTUAL_HASH" >&2
  exit 1
fi
echo "SHA256 verified."

mkdir -p "$TMP_DIR/extracted"
unzip -q "$ZIP_PATH" -d "$TMP_DIR/extracted"
if [[ ! -f "$TMP_DIR/extracted/manifest.json" ]]; then
  echo "The package does not contain manifest.json at its root." >&2
  exit 1
fi
NEW_VERSION="$(sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' \
  "$TMP_DIR/extracted/manifest.json" | head -n 1)"
if [[ -n "$EXPECTED_VERSION" && "$NEW_VERSION" != "$EXPECTED_VERSION" ]]; then
  echo "Release tag v$EXPECTED_VERSION does not match manifest version $NEW_VERSION." >&2
  exit 1
fi

CURRENT_VERSION=""
if [[ -f "$INSTALL_DIR/manifest.json" ]]; then
  CURRENT_VERSION="$(sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' \
    "$INSTALL_DIR/manifest.json" | head -n 1)"
fi

if [[ "$CURRENT_VERSION" == "$NEW_VERSION" && "$FORCE" -ne 1 ]]; then
  echo "Proxy Router v$CURRENT_VERSION is already installed in $INSTALL_DIR."
  echo "Open chrome://extensions and click Reload to make sure the latest files are loaded."
  exit 0
fi

if [[ -n "$CURRENT_VERSION" ]]; then
  echo "Updating Proxy Router: v$CURRENT_VERSION -> v$NEW_VERSION"
else
  echo "Installing Proxy Router v$NEW_VERSION into $INSTALL_DIR"
fi

mkdir -p "$INSTALL_DIR"
find "$INSTALL_DIR" -mindepth 1 -maxdepth 1 -exec rm -rf {} +
cp -R "$TMP_DIR/extracted"/. "$INSTALL_DIR"/

echo
echo "Proxy Router v$NEW_VERSION is in $INSTALL_DIR"
echo
echo "Next step:"
if [[ -n "$CURRENT_VERSION" ]]; then
  echo "  Open chrome://extensions (Edge: edge://extensions) and click Reload on Proxy Router."
  echo "  Do not remove/uninstall the extension: uninstalling clears its local settings."
else
  echo "  Open chrome://extensions (Edge: edge://extensions), enable Developer mode,"
  echo "  click \"Load unpacked\" and select:"
  echo "    $INSTALL_DIR"
  echo "  Future updates keep this same folder, so accounts, site bindings and rules survive."
fi
