"""Write files framed on stdin under a root directory.

Each frame is one JSON line {"path": <relative path>, "size": <bytes>}
followed by that many bytes. A path that would leave the root is refused.

usage: unpack.py ROOT [--owner USER] [--dir REL]... [--touch REL]
"""

import argparse
import json
import os
import shutil
import sys


def inside(root, relative):
    target = os.path.normpath(os.path.join(root, relative.lstrip("/")))
    if target != root and not target.startswith(root + os.sep):
        sys.exit(f"refused path outside the root: {relative}")
    return target


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("root")
    parser.add_argument("--owner")
    parser.add_argument("--dir", action="append", default=[])
    parser.add_argument("--touch")
    args = parser.parse_args()

    root = os.path.normpath(args.root)
    os.makedirs(root, exist_ok=True)
    for relative in args.dir:
        os.makedirs(inside(root, relative), exist_ok=True)

    stream = sys.stdin.buffer
    while True:
        header = stream.readline()
        if not header:
            break
        frame = json.loads(header)
        target = inside(root, frame["path"])
        os.makedirs(os.path.dirname(target), exist_ok=True)
        remaining = frame["size"]
        with open(target, "wb") as out:
            while remaining > 0:
                chunk = stream.read(min(remaining, 1 << 20))
                if not chunk:
                    sys.exit(f"stream ended inside {frame['path']}")
                out.write(chunk)
                remaining -= len(chunk)

    if args.owner:
        for directory, _, files in os.walk(root):
            shutil.chown(directory, args.owner, args.owner)
            for name in files:
                shutil.chown(os.path.join(directory, name), args.owner, args.owner)
    else:
        for directory, _, files in os.walk(root):
            os.chmod(directory, 0o755)
            for name in files:
                os.chmod(os.path.join(directory, name), 0o644)

    if args.touch:
        marker = inside(root, args.touch)
        with open(marker, "wb"):
            pass
        if args.owner:
            shutil.chown(marker, args.owner, args.owner)


main()
