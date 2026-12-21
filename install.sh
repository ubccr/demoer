#!/bin/sh
set -eu

fail() {
  echo "demoer: $*" >&2
  exit 1
}

# Called on the last line, so a download of this script that is cut short runs nothing.
main() {
  case "$(uname -s)" in
    Linux) os=linux ;;
    Darwin) os=darwin ;;
    *) fail "there is no binary for $(uname -s), only Linux and macOS." ;;
  esac
  case "$(uname -m)" in
    x86_64) arch=x64 ;;
    aarch64 | arm64) arch=arm64 ;;
    *) fail "there is no binary for $(uname -m), only x64 and arm64." ;;
  esac
  # A shell running under Rosetta reports x86_64 on an Apple Silicon Mac.
  if [ "$os" = darwin ] && [ "$(sysctl -n sysctl.proc_translated 2>/dev/null)" = 1 ]; then arch=arm64; fi
  if [ "$os-$arch" = darwin-x64 ]; then fail "there is no binary for Intel Macs, only for Apple Silicon."; fi
  if [ "$os" = linux ] && ldd --version 2>&1 | grep -qi musl; then fail "the Linux binary needs glibc, and this system uses musl."; fi

  name=demoer-$os-$arch
  url=https://github.com/ubccr/demoer/releases/latest/download
  if [ -n "${DEMOER_VERSION:-}" ]; then url=https://github.com/ubccr/demoer/releases/download/v${DEMOER_VERSION#v}; fi

  dir=${DEMOER_INSTALL_DIR:-$HOME/.local/bin}
  [ ! -d "$dir/demoer" ] || fail "$dir/demoer is a folder. Set DEMOER_INSTALL_DIR to install somewhere else."
  { mkdir -p "$dir" && tmp=$(mktemp -d "$dir/.demoer.XXXXXX"); } || fail "could not write to $dir. Set DEMOER_INSTALL_DIR to install somewhere else."
  trap 'rm -rf "$tmp"' EXIT
  # Without this, dash skips the EXIT trap when a signal such as Ctrl-C ends it.
  trap 'exit 1' HUP INT TERM

  echo "Downloading $url/$name"
  curl -fsSL -o "$tmp/SHA256SUMS" "$url/SHA256SUMS" || fail "could not download $url/SHA256SUMS."
  curl -fL --progress-bar -o "$tmp/$name" "$url/$name" || fail "could not download $url/$name."
  if command -v sha256sum >/dev/null; then sha256=sha256sum; else sha256="shasum -a 256"; fi
  (cd "$tmp" && grep " $name\$" SHA256SUMS | $sha256 -c - >/dev/null) || fail "the download does not match its checksum, so it was not installed."

  chmod 755 "$tmp/$name"
  mv -f "$tmp/$name" "$dir/demoer"
  echo "Installed $dir/demoer"
  command -v demoer >/dev/null || echo "Add $dir to your PATH to run it."
}

main
