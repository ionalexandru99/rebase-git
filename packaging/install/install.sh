#!/bin/sh
set -eu

releases="${REBASE_RELEASE_BASE_URL:-https://github.com/Ion-Alexandru-Cristian-PFA/rebase-git/releases}"
versions="$HOME/.rebase/runtime/versions"
bin_dir="$HOME/.local/bin"

fail() {
  printf 'rebase install: %s\n' "$1" >&2
  exit 1
}

case "$(uname -s)" in
  Linux) platform=linux ;;
  Darwin) platform=darwin ;;
  *) fail "unsupported operating system $(uname -s). Use install.ps1 on Windows." ;;
esac
case "$(uname -m)" in
  x86_64 | amd64) arch=x64 ;;
  arm64 | aarch64) arch=arm64 ;;
  *) fail "unsupported architecture $(uname -m)." ;;
esac
if [ "$platform" = darwin ] && [ "$arch" = x64 ] && [ "$(sysctl -in sysctl.proc_translated 2>/dev/null)" = 1 ]; then
  arch=arm64
fi
command -v curl >/dev/null 2>&1 || fail "curl is required."
command -v tar >/dev/null 2>&1 || fail "tar is required."

version="${REBASE_VERSION:-}"
if [ -z "$version" ]; then
  case "${REBASE_CHANNEL:-stable}" in
    stable)
      latest="$(curl -fsSLI -o /dev/null -w '%{url_effective}' "$releases/latest")" ||
        fail "could not find the latest release."
      version="${latest##*/tag/v}"
      ;;
    nightly)
      registry=https://registry.npmjs.org/-/package/rebase-git
      tags="$(curl -fsSL "${REBASE_RELEASE_BASE_URL:-$registry}/dist-tags")" ||
        fail "could not find the latest nightly."
      version="$(printf '%s\n' "$tags" | sed -n 's/.*"nightly"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p')"
      case "$version" in *-nightly.*) ;; *) fail "could not find the latest nightly." ;; esac
      ;;
    *) fail "REBASE_CHANNEL must be stable or nightly." ;;
  esac
fi
version="${version#v}"
valid_version() {
  printf '%s\n' "$1" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+(-nightly\.[0-9]+\.[0-9]+)?$'
}
case "$version" in
  *[!0-9a-z.-]*) fail "invalid release version." ;;
esac
valid_version "$version" || fail "invalid release version."

archive="rebase-$version-$platform-$arch.tar.gz"
temporary="$(mktemp -d)"
staging=
cleanup() {
  rm -rf "$temporary"
  if [ -n "$staging" ]; then rm -rf "$staging"; fi
}
trap cleanup EXIT
trap 'exit 130' INT TERM

printf 'Downloading Rebase %s for %s %s...\n' "$version" "$platform" "$arch"
curl -fsSL -o "$temporary/$archive" "$releases/download/v$version/$archive" ||
  fail "could not download $archive."
curl -fsSL -o "$temporary/SHA256SUMS" "$releases/download/v$version/SHA256SUMS" ||
  fail "could not download SHA256SUMS."

expected="$(awk -v file="$archive" '$2 == file || $2 == "*" file { print $1 }' "$temporary/SHA256SUMS")"
[ -n "$expected" ] || fail "SHA256SUMS has no $archive."
if command -v sha256sum >/dev/null 2>&1; then
  actual="$(sha256sum < "$temporary/$archive" | awk '{ print $1 }')"
else
  actual="$(shasum -a 256 < "$temporary/$archive" | awk '{ print $1 }')"
fi
[ "$actual" = "$expected" ] || fail "the checksum of $archive does not match SHA256SUMS."

mkdir -p "$versions" "$bin_dir"
staging="$(mktemp -d "$versions/.$version.XXXXXX")"
tar -xzf "$temporary/$archive" -C "$staging" || fail "could not extract $archive."
"$staging/bin/rebase" --version >/dev/null || fail "the downloaded rebase command does not run."

previous=
if [ -f "$bin_dir/rebase" ]; then
  previous="$(sed -n 's|^exec .*\.rebase/runtime/versions/\([^/]*\)/bin/rebase.*|\1|p' "$bin_dir/rebase")"
fi
target="$versions/$version"
if [ ! -d "$target" ]; then
  mv "$staging" "$target"
elif ! "$target/bin/rebase" --version >/dev/null 2>&1; then
  mv "$target" "$staging.old"
  mv "$staging" "$target" || { mv "$staging.old" "$target"; fail "could not install $version."; }
  rm -rf "$staging.old"
fi

launcher="$target/bin/rebase"
escaped="$(printf '%s' "$launcher" | sed "s/'/'\\\\''/g")"
printf "#!/bin/sh\nexec '%s' \"\$@\"\n" "$escaped" > "$bin_dir/.rebase.$$"
chmod 755 "$bin_dir/.rebase.$$"
mv "$bin_dir/.rebase.$$" "$bin_dir/rebase"
if [ "$previous" != "$version" ] && valid_version "$previous"; then
  for path in "$versions"/*; do
    [ -d "$path" ] && [ "$path" != "$target" ] && [ "$path" != "$versions/$previous" ] || continue
    valid_version "${path##*/}" && rm -rf "$path"
  done
fi
printf 'Installed Rebase %s. Run rebase to open it.\n' "$version"

case ":$PATH:" in
  *":$bin_dir:"*) exit 0 ;;
esac
line='export PATH="$HOME/.local/bin:$PATH"'
case "${SHELL:-sh}" in
  */zsh)
    mkdir -p "${ZDOTDIR:-$HOME}"
    profile="${ZDOTDIR:-$HOME}/.zshrc"
    ;;
  */bash)
    profile="$HOME/.bashrc"
    if [ "$platform" = darwin ]; then
      profile="$HOME/.bash_profile"
      for file in "$profile" "$HOME/.bash_login" "$HOME/.profile"; do
        if [ -f "$file" ]; then profile="$file"; break; fi
      done
    fi
    ;;
  */fish)
    fish_dir="${XDG_CONFIG_HOME:-$HOME/.config}/fish"
    mkdir -p "$fish_dir"
    profile="$fish_dir/config.fish"
    line='fish_add_path "$HOME/.local/bin"'
    ;;
  *) profile="$HOME/.profile" ;;
esac
if ! grep -Fqx "$line" "$profile" 2>/dev/null; then
  printf '\n%s\n' "$line" >> "$profile"
  printf 'Added %s to PATH in %s. Open a new terminal to run rebase.\n' "$bin_dir" "$profile"
fi
