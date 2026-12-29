#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

source_for() { if [ "$1" -le 32 ]; then echo icon-small.svg; else echo icon.svg; fi; }

for size in 16 20 24 32 40 48 64 128 256; do
  rsvg-convert -w "$size" -h "$size" "$(source_for "$size")" -o "$work/$size.png"
done
cp "$work/32.png" 32x32.png
cp "$work/128.png" 128x128.png

for size in 32 64 128 256 512 1024; do
  tile="$(python3 -c "print(round($size * 824 / 1024))")"
  margin="$(python3 -c "print(($size - $tile) / 2)")"
  rsvg-convert -w "$tile" -h "$tile" --page-width "$size" --page-height "$size" \
    --left "$margin" --top "$margin" "$(source_for "$size")" -o "$work/mac-$size.png"
done

python3 - "$work" <<'PY'
import struct
import sys
from pathlib import Path

work = Path(sys.argv[1])

windows = [(size, (work / f"{size}.png").read_bytes()) for size in (16, 20, 24, 32, 40, 48, 64, 256)]
offset = 6 + 16 * len(windows)
header = struct.pack("<HHH", 0, 1, len(windows))
for size, data in windows:
    header += struct.pack("<BBBBHHII", size % 256, size % 256, 0, 0, 1, 32, len(data), offset)
    offset += len(data)
Path("icon.ico").write_bytes(header + b"".join(data for _, data in windows))

mac = {"ic11": 32, "ic12": 64, "ic07": 128, "ic13": 256, "ic08": 256, "ic14": 512, "ic09": 512, "ic10": 1024}
chunks = b""
for kind, size in mac.items():
    data = (work / f"mac-{size}.png").read_bytes()
    chunks += kind.encode() + struct.pack(">I", 8 + len(data)) + data
Path("icon.icns").write_bytes(b"icns" + struct.pack(">I", 8 + len(chunks)) + chunks)
PY
