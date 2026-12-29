#!/usr/bin/env bash
# Collects the licences of everything that is built into the app. Build the front end first.
set -euo pipefail

out=app/src-tauri/binaries/notices
version=0.9.3
tool=cargo-about-$version

download() { # target, sha256, command to check it
  local name=$tool-$1 sha256=$2
  shift 2
  curl -fsSLO --retry 3 "https://github.com/EmbarkStudios/cargo-about/releases/download/$version/$name.tar.gz"
  echo "$sha256  $name.tar.gz" | "$@"
  tar -xzf "$name.tar.gz"
  mkdir -p "$tool/bin"
  mv "$name"/cargo-about* "$tool/bin/"
}

case "$(uname -s) $(uname -m)" in
  "Darwin arm64")
    download aarch64-apple-darwin 45520df8680978a6e7c4023ace0e3f311c73efc208cd68e5a7f4ed4822fa0349 shasum -a 256 -c
    ;;
  Darwin*)
    # There is no download for Intel Macs. This does nothing when it is already there.
    cargo install --locked --version "$version" --root "$tool" --features cli cargo-about
    ;;
  *)
    download x86_64-pc-windows-msvc 9e2942533ef1c592c4a70bdb384cae1550a3f5fc9ae40379b6662e3d2f16fe02 sha256sum -c
    ;;
esac

mkdir -p "$out"
cp -r ../../LICENSE THIRD_PARTY_NOTICES.md licenses app/dist/licenses.md "$out/"
mv "$out/licenses.md" "$out/npm-packages.md"
# Vite lists only the packages with JavaScript in the app. These bring styles and the font.
ui=../../packages/ui/node_modules
for package in app/node_modules/tailwindcss "$ui/@fontsource-variable/geist" "$ui/shadcn" "$ui/tw-animate-css"; do
  license=$(ls "$package"/LICENSE*)
  printf '\n## %s\n\n' "${package#*node_modules/}"
  cat "$license"
done >> "$out/npm-packages.md"
# CI keeps this file for as long as the crates stay the same.
if [[ -s $out/rust-crates.md ]]; then exit; fi
# --locked also keeps it offline, and the build fetched only the crates of this system.
cargo fetch --locked
"./$tool/bin/cargo-about" generate --fail --workspace --locked about.hbs -o "$out/rust-crates.md"
