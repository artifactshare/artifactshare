#!/bin/bash
# macOS: downloads everything the check needs, runs it, and opens the results folder.
set -euo pipefail

dir="$HOME/Library/Application Support/meeting-recorder-check"
app="$dir/Meeting Recorder.app"
runtime=nemo-speech-0.3.1-macos-aarch64-metal

if [ "$(uname -m)" != arm64 ] || [ "$(sw_vers -productVersion | awk -F. '{ print ($1 * 100 + $2 >= 1406) }')" != 1 ]; then
  echo "Apple シリコンで macOS 14.6 以降の Mac が必要です" >&2
  exit 1
fi

fetch() { # url path sha256
  if [ -f "$2" ] && echo "$3  $2" | shasum -a 256 -c --status; then return; fi
  echo "ダウンロード中: $(basename "$2")"
  curl -fL --retry 3 --progress-bar -o "$2.part" "$1"
  echo "$3  $2.part" | shasum -a 256 -c --status || { echo "ダウンロードしたファイルが壊れています: $2" >&2; exit 1; }
  mv "$2.part" "$2"
}

# macOS gives audio permission to the application that starts a process. Started through `open`,
# the recorder asks for its own permission instead of depending on the terminal's.
launch() {
  : >"$dir/log.txt"
  tail -f "$dir/log.txt" & tail_pid=$!
  open -W -n --stdout "$dir/log.txt" --stderr "$dir/log.txt" "$app" --args "$@"
  sleep 1
  kill "$tail_pid"
}

mkdir -p "$dir/models"
curl -fsSL --retry 3 -o "$dir/kit.tar.gz" \
  https://github.com/artifactshare/artifactshare/releases/download/meeting-recorder-kit/meeting-recorder-macos.tar.gz
tar xzf "$dir/kit.tar.gz" -C "$dir"
fetch "https://github.com/NVIDIA/NeMo-Speech.cpp/releases/download/v0.3.1/$runtime.tar.gz" "$dir/$runtime.tar.gz" \
  97f776f7dfb2c17c591105b1fab5125908ce7ac235d8d34fe0193e47595df326
[ -d "$dir/$runtime" ] || tar xzf "$dir/$runtime.tar.gz" -C "$dir"
while read -r sha256 url; do
  fetch "$url" "$dir/models/$(basename "$url")" "$sha256"
done <"$dir/models.txt"

out="$dir/results/$(date +%Y%m%d-%H%M%S)"
args=(check --device "${MEETING_RECORDER_DEVICE:-metal}" --runtime "$dir/$runtime" --models "$dir/models" --samples "$dir/samples" --out "$out")
if [ -n "${CI:-}" ]; then
  # shellcheck disable=SC2086
  exec "$app/Contents/MacOS/meeting-recorder" "${args[@]}" ${MEETING_RECORDER_ARGS:-}
fi

echo "マイクとシステム音声の録音を許可するか聞かれたら、許可してください。"
rm -rf "$dir/permission"
launch record --seconds 10 --out "$dir/permission"
read -r -p "許可したら Enter を押してください。3 分ほどの計測を始めます。" </dev/tty
launch "${args[@]}"
[ -f "$out/summary.txt" ] || { echo "計測が途中で止まりました。$dir/log.txt を見てください" >&2; exit 1; }
echo "結果のフォルダ: $out"
open "$out"
