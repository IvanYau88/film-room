#!/usr/bin/env bash
# Runs a pinned uv kept inside tracker/.tools, downloading it on first use (checksum verified).
# Python, caches and the virtualenv all stay inside tracker/: nothing is installed system-wide.
# Usage: tracker/scripts/uv.sh sync --extra ml ; tracker/scripts/uv.sh run tracker doctor
set -euo pipefail

UV_VERSION="0.13.6"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
tools="$here/.tools"
uv="$tools/uv-$UV_VERSION/uv"

if [[ ! -x "$uv" ]]; then
  case "$(uname -s)-$(uname -m)" in
    Linux-x86_64) target="x86_64-unknown-linux-gnu" ;;
    Linux-aarch64) target="aarch64-unknown-linux-gnu" ;;
    Darwin-arm64) target="aarch64-apple-darwin" ;;
    Darwin-x86_64) target="x86_64-apple-darwin" ;;
    *) echo "unsupported platform for the uv bootstrap: $(uname -s)-$(uname -m)" >&2; exit 1 ;;
  esac
  url="https://github.com/astral-sh/uv/releases/download/$UV_VERSION/uv-$target.tar.gz"
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' EXIT
  echo "downloading uv $UV_VERSION into $tools" >&2
  curl -fsSL -o "$tmp/uv.tgz" "$url"
  curl -fsSL -o "$tmp/uv.tgz.sha256" "$url.sha256"
  (cd "$tmp" && echo "$(cut -d' ' -f1 uv.tgz.sha256)  uv.tgz" | sha256sum -c --quiet)
  mkdir -p "$tools/uv-$UV_VERSION"
  tar -xzf "$tmp/uv.tgz" -C "$tools/uv-$UV_VERSION" --strip-components=1
fi

export UV_CACHE_DIR="${UV_CACHE_DIR:-$here/.cache/uv}"
export UV_PYTHON_INSTALL_DIR="${UV_PYTHON_INSTALL_DIR:-$here/.tools/python}"
export UV_PYTHON_PREFERENCE="only-managed"
cd "$here"
exec "$uv" "$@"
