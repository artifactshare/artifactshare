"""Print what one script run left behind, as one stream on stdout.

The first line is JSON: the full sizes of stdout and stderr, the bytes of
each that follow (capped), how many files under files/ are newer than the
.started marker, their total size, whether the files are over either limit,
and, when they are not, each file's name and size. Then come the capped
stdout bytes, the capped stderr bytes, and the bytes of each listed file in
order. Symlinks and other non-regular files are skipped. The header also
lists, in first-seen order and at most MAX_HOSTS of them, the hosts the
script tried to reach, from the log network.so writes to RUN_DIR/network.

usage: collect.py RUN_DIR STDOUT_CAP STDERR_CAP MAX_TOTAL MAX_FILES
"""

import json
import os
import stat
import sys

MAX_HOSTS = 20


def head(path, cap):
    try:
        size = os.lstat(path).st_size
        with open(path, "rb") as source:
            return size, source.read(cap)
    except FileNotFoundError:
        return 0, b""


def network_hosts(path):
    try:
        with open(path, "rb") as log:
            lines = log.read(64 * 1024).decode("utf-8", "replace").splitlines()
    except FileNotFoundError:
        return []
    hosts = []
    for line in lines:
        _, _, host = line.partition(" ")
        if host and host not in hosts:
            hosts.append(host)
        if len(hosts) == MAX_HOSTS:
            break
    return hosts


def main():
    run_dir, stdout_cap, stderr_cap, max_total, max_files = sys.argv[1], *map(
        int, sys.argv[2:6]
    )
    started = os.lstat(os.path.join(run_dir, ".started")).st_mtime_ns
    files_dir = os.path.join(run_dir, "files")

    files = []
    for directory, _, names in os.walk(files_dir):
        for name in names:
            path = os.path.join(directory, name)
            info = os.lstat(path)
            if stat.S_ISREG(info.st_mode) and info.st_mtime_ns > started:
                files.append((os.path.relpath(path, files_dir), path, info.st_size))
    files.sort()
    total = sum(size for _, _, size in files)
    too_large = total > max_total or len(files) > max_files

    stdout_size, stdout = head(os.path.join(run_dir, "stdout"), stdout_cap)
    stderr_size, stderr = head(os.path.join(run_dir, "stderr"), stderr_cap)
    header = {
        "stdout_size": stdout_size,
        "stdout_bytes": len(stdout),
        "stderr_size": stderr_size,
        "stderr_bytes": len(stderr),
        "files": []
        if too_large
        else [{"name": name, "size": size} for name, _, size in files],
        "count": len(files),
        "total": total,
        "too_large": too_large,
        "network": network_hosts(os.path.join(run_dir, "network")),
    }
    out = sys.stdout.buffer
    out.write(json.dumps(header).encode() + b"\n")
    out.write(stdout)
    out.write(stderr)
    if not too_large:
        for _, path, size in files:
            fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
            with os.fdopen(fd, "rb") as source:
                out.write(source.read(size).ljust(size, b"\0"))
    out.flush()


main()
