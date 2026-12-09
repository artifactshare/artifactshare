#!/bin/sh
# Remove everything a script run as USER left behind, so the next run in
# this container, which may be another user's, starts from the image state.
# The Worker runs it before and after every run. It kills USER's processes,
# deletes every file and directory USER owns anywhere (/tmp, /var/tmp,
# /run/lock, /dev/shm, /dev/mqueue, the run directory, or any other place
# that became writable), and removes System V IPC objects as USER, since
# root may lack CAP_IPC_OWNER. It exits non-zero if any of that fails or
# any process or file of USER is still there.
#
# usage: clean.sh USER
set -u
user=$1
outside_proc() {
  find / \( -path /proc -o -path /sys \) -prune -o -user "$user" "$@"
}
for _ in 1 2 3 4 5 6 7 8 9 10; do
  pkill -KILL -u "$user" || break
  sleep 0.05
done
outside_proc -print0 | xargs -0r rm -rf --
setpriv --reuid="$user" --regid="$user" --clear-groups ipcrm --all &&
  ! pgrep -u "$user" >/dev/null && [ -z "$(outside_proc -print -quit)" ]
