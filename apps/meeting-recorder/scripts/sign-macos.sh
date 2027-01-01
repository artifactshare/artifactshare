#!/usr/bin/env bash
# Signs ArtifactShareMeetings.dmg and ArtifactShareMeetings.app.tar.gz in the folder $1 with the
# Developer ID, and has Apple notarize the disk image. The folder changes only when all of it worked.
# APPLE_CERTIFICATE (the .p12 in base64) and APPLE_CERTIFICATE_PASSWORD sign. APPLE_API_KEY (its id),
# APPLE_API_ISSUER and APPLE_API_KEY_P8 (what is in the file) notarize. Without APPLE_API_KEY it only
# signs, to try that on your own Mac.
set -euo pipefail

folder=$1
: "${APPLE_CERTIFICATE:?}" "${APPLE_CERTIFICATE_PASSWORD:?}"
if [[ -n ${APPLE_API_KEY:-} ]]; then : "${APPLE_API_ISSUER:?}" "${APPLE_API_KEY_P8:?}"; fi
entitlements=$(dirname "${BASH_SOURCE[0]}")/../app/src-tauri/entitlements.plist

keychains=()
listed=$(security list-keychains -d user)
while IFS= read -r line; do
  line=${line#*\"}
  if [[ -n $line ]]; then keychains+=("${line%\"}"); fi
done <<< "$listed"

work=$(cd "$(mktemp -d)" && pwd -P)
keychain=$work/signing.keychain-db
volume=$work/volume
app="$volume/Artifact Share Meetings.app"
dmg=$work/ArtifactShareMeetings.dmg
archive=$work/ArtifactShareMeetings.app.tar.gz
disk=

# The Bash of macOS takes an empty array for an unset one.
list_keychains() { security list-keychains -d user -s "$@" ${keychains[@]+"${keychains[@]}"}; }

clean_up() {
  if [[ -n $disk ]]; then hdiutil detach -quiet -force "$disk" 2>/dev/null || true; fi
  security delete-keychain "$keychain" 2>/dev/null || true
  list_keychains || true
  rm -rf "$work"
}
trap clean_up EXIT

# Now and then something on the Mac still uses the disk image, or Apple does not hand out the ticket
# yet.
keep_trying() {
  for try in 1 2 3; do
    if "$@"; then return; fi
    echo "Failed, try $try of 3: $*"
    sleep 20
  done
  return 1
}

# A busy disk can be unmounted and still attached, so only its name finds it again, not the folder.
attach() {
  local attached
  attached=$(hdiutil attach -nobrowse -mountpoint "$volume" "$@")
  echo "$attached"
  disk=$(awk '/^\/dev\// { print $1; exit }' <<< "$attached")
}

detach() {
  keep_trying hdiutil detach "$disk"
  disk=
}

sign() { codesign --force --timestamp --keychain "$keychain" --sign "$identity" "$@"; }

password=$(openssl rand -hex 24)
(umask 077 && base64 --decode <<< "$APPLE_CERTIFICATE" > "$work/certificate.p12")
security create-keychain -p "$password" "$keychain"
security set-keychain-settings "$keychain"
security unlock-keychain -p "$password" "$keychain"
security import "$work/certificate.p12" -k "$keychain" -P "$APPLE_CERTIFICATE_PASSWORD" -T /usr/bin/codesign
security set-key-partition-list -S apple-tool:,apple: -s -k "$password" "$keychain" > /dev/null
list_keychains "$keychain"
identity=$(security find-identity -v -p codesigning "$keychain" |
  sed -nE 's/^ *[0-9]+\) ([0-9A-F]{40}) "Developer ID Application: .*/\1/p')
if [[ ! $identity =~ ^[0-9A-F]{40}$ ]]; then
  echo "The certificate has to hold one valid Developer ID Application identity."
  exit 1
fi

hdiutil convert "$folder/ArtifactShareMeetings.dmg" -format UDRW -o "$work/writable.dmg"
# codesign writes a copy of each program next to it.
hdiutil resize -size "$(($(stat -f %z "$work/writable.dmg") * 2 / 1024))k" "$work/writable.dmg"
attach "$work/writable.dmg"

main="$app/Contents/MacOS/$(plutil -extract CFBundleExecutable raw "$app/Contents/Info.plist")"
programs=()
while IFS= read -r -d '' file; do
  if [[ $file != "$main" && $(file --brief "$file") == Mach-O* ]]; then programs+=("$file"); fi
done < <(find "$app/Contents" -type f -print0)
for program in "${programs[@]}"; do
  if [[ $program == "$app/Contents/MacOS/meeting-recorder" ]]; then
    sign --options runtime --entitlements "$entitlements" "$program"
  else
    sign --options runtime "$program"
  fi
done
sign --options runtime --entitlements "$entitlements" "$app"

tar czf "$archive" --no-mac-metadata -C "$volume" "$(basename "$app")"
detach
keep_trying hdiutil convert "$work/writable.dmg" -format UDZO -imagekey zlib-level=9 -ov -o "$dmg"
sign "$dmg"

if [[ -n ${APPLE_API_KEY:-} ]]; then
  (umask 077 && printf '%s\n' "$APPLE_API_KEY_P8" > "$work/key.p8")
  account=(--key "$work/key.p8" --key-id "$APPLE_API_KEY" --issuer "$APPLE_API_ISSUER")
  ask_apple() { xcrun notarytool "$@" "${account[@]}" --output-format json > "$work/answer.json"; }
  keep_trying ask_apple submit "$dmg"
  submission=$(plutil -extract id raw "$work/answer.json")
  echo "Submitted to Apple as $submission."
  # One lost connection ends the wait, but Apple goes on.
  keep_trying xcrun notarytool wait "$submission" "${account[@]}" --timeout 15m || true
  keep_trying ask_apple info "$submission"
  if [[ $(plutil -extract status raw "$work/answer.json") != Accepted ]]; then
    cat "$work/answer.json"
    xcrun notarytool log "$submission" "${account[@]}"
    exit 1
  fi
  keep_trying xcrun stapler staple "$dmg"
  spctl --assess --type open --context context:primary-signature -v "$dmg"
fi

attach -readonly "$dmg"
mkdir "$work/update"
tar xzf "$archive" -C "$work/update"
codesign --verify --deep --strict "$app"
codesign --verify --deep --strict "$work/update/$(basename "$app")"
diff -r "$app" "$work/update/$(basename "$app")"
detach

mv "$dmg" "$archive" "$folder/"
if [[ -n ${APPLE_API_KEY:-} ]]; then
  echo "Signed and notarized."
else
  echo "Signed, but NOT notarized, because APPLE_API_KEY is not set. Do not publish this."
fi
