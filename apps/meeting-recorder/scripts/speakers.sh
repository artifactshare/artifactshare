#!/usr/bin/env bash
# Puts the program that tells voices apart into $1: on Windows once for the CPU and once for Vulkan,
# into cpu and vulkan, on a Mac into metal, which has the CPU too.
set -euo pipefail

out=$1
work=$RUNNER_TEMP/speakers
mkdir -p "$work"

if [[ $RUNNER_OS == Windows ]]; then
  manifest_tools=("/c/Program Files (x86)/Windows Kits/10/bin/10."*/x64/mt.exe)
fi

add() { # name of the folder, name of the release, sha256, command to check it
  local folder=$out/$1 name=nemo-speech-0.3.1-$2 sha256=$3 archive=zip
  shift 3
  if [[ $RUNNER_OS == macOS ]]; then archive=tar.gz; fi
  curl -fsSL --retry 3 -o "$work/$name.$archive" \
    "https://github.com/NVIDIA/NeMo-Speech.cpp/releases/download/v0.3.1/$name.$archive"
  (cd "$work" && echo "$sha256  $name.$archive" | "$@")
  if [[ $archive == zip ]]; then
    # The tar of Git for Windows cannot read a zip, but the one of Windows can.
    "$SYSTEMROOT/System32/tar.exe" -xf "$work/$name.zip" -C "$work"
  else
    tar -xzf "$work/$name.tar.gz" -C "$work"
  fi
  rm -rf "$folder"
  mkdir -p "$folder/bin"
  cp "$work/$name/bin/"* "$folder/bin/"
  if [[ $RUNNER_OS == Windows ]]; then
    # Without the manifest, the program fails on paths with letters that the language of Windows does
    # not have, such as a Japanese user name on an English one.
    MSYS_NO_PATHCONV=1 "${manifest_tools[0]}" -nologo -manifest packaging/utf8.manifest \
      "-outputresource:$(cygpath -w "$folder/bin/nemo-speech.exe");#1"
  fi
  cp -r "$work/$name/share/licenses/nemo-speech" "$folder/licenses"
  if [[ $RUNNER_OS == macOS ]]; then
    # Each library is there under up to three names, and the program asks for one.
    mkdir "$folder/lib"
    otool -L "$folder/bin/nemo-speech" "$work/$name/lib/"*.dylib |
      sed -nE 's#^[[:space:]]+@rpath/([^ ]+) .*#\1#p' | sort -u |
      while read -r library; do cp "$work/$name/lib/$library" "$folder/lib/"; done
  fi
}

if [[ $RUNNER_OS == macOS ]]; then
  add metal macos-aarch64-metal 97f776f7dfb2c17c591105b1fab5125908ce7ac235d8d34fe0193e47595df326 shasum -a 256 -c
else
  add cpu windows-x86_64-cpu 18b422adc6866fcc0778c6505a5ea0bd5d4e10e4916cde6b8687b63ac25ae3c8 sha256sum -c
  add vulkan windows-x86_64-vulkan 3427c6c73003fbb68faa6ff1c0a71adabf22a1814688da6bde05ed8a144a91ea sha256sum -c
fi
