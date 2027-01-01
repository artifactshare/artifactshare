#!/usr/bin/env bash
# Tries the app in $1, a ArtifactShareMeetings.dmg, on a Mac with an Apple chip, before it is published.
# Run it from the repository. It reads the sample meetings, in Japanese and English, on the GPU and on the CPU, or only on the
# devices named after $1, then opens the app for a moment. The Macs of GitHub have only a CPU for it:
# the driver of their virtual GPU crashes. Everything happens in a temporary folder, away from an
# installed app and its meetings.
set -euo pipefail

dmg=$1
devices=("${@:2}")
if [[ ${#devices[@]} == 0 ]]; then devices=(metal cpu); fi
# Without the link in the path, which the app would not start from.
work=$(cd "$(mktemp -d)" && pwd -P)
running=
clean_up() {
  if [[ -n $running ]]; then kill "$running" 2>/dev/null || true; fi
  hdiutil detach -quiet -force "$work/dmg" 2>/dev/null || true
  rm -rf "$work"
}
trap clean_up EXIT

mkdir "$work/dmg"
hdiutil attach -quiet -nobrowse -readonly -mountpoint "$work/dmg" "$dmg"
app="$work/dmg/Artifact Share Meetings.app"
programs="$app/Contents/MacOS"
codesign --verify --deep --strict "$app"
# What macOS asks before it opens a downloaded app.
xcrun stapler validate "$dmg"
spctl --assess --type execute -v "$app"
plutil -extract CFBundleShortVersionString raw "$app/Contents/Info.plist"

data="$work/Library/Application Support/$(plutil -extract CFBundleIdentifier raw "$app/Contents/Info.plist")"
mkdir -p "$data/models"
while read -r url sha256; do
  model="$data/models/$(basename "$url")"
  curl -fsSL --retry 3 -o "$model" "$url"
  echo "$sha256  $model" | shasum -a 256 -c
done < <(sed -nE 's/^ +(url|sha256): "(.+)",/\2/p' app/src-tauri/src/model.rs | paste -d ' ' - -)

for device in "${devices[@]}"; do
  meeting="$work/$device"
  mkdir "$meeting"
  cp samples/mic.wav "$meeting/mic.wav"
  cp samples/remote.wav "$meeting/system.wav"
  touch "$meeting/recording.lock"
  "$programs/meeting-recorder" recover "$meeting" > /dev/null
  "$programs/meeting-recorder" transcribe "$meeting" --models "$data/models" --engine "$device=$programs" \
    --speakers "$device=$app/Contents/Resources/speakers/metal" | tee "$work/$device.json"
  grep -q '"text": "[^"]' "$work/$device.json"
  grep -q '"speaker": 0' "$work/$device.json"
  english="$work/$device-english"
  mkdir "$english"
  cp samples/mic.wav "$english/mic.wav"
  cp samples/english.wav "$english/system.wav"
  touch "$english/recording.lock"
  "$programs/meeting-recorder" recover "$english" > /dev/null
  "$programs/meeting-recorder" transcribe "$english" --models "$data/models" --engine "$device=$programs" \
    --speakers "$device=$app/Contents/Resources/speakers/metal" | tee "$work/$device-english.json"
  grep -q cabbage "$work/$device-english.json"
done

HOME=$work CFFIXED_USER_HOME=$work "$programs/meeting-recorder-app" > "$work/app.log" 2>&1 &
running=$!
sleep 10
if ! kill -0 "$running"; then
  cat "$work/app.log"
  exit 1
fi
cat "$work/app.log"
echo "The app works."
