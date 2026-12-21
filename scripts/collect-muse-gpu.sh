#!/usr/bin/env bash
# Usage: collect-muse-gpu.sh FILE [ssh options] HOST
set -euo pipefail
umask 077
file=$1
shift
trap 'rm -f -- "$file.tmp.$$"' EXIT
ssh -T -o BatchMode=yes -o StrictHostKeyChecking=yes -o ForwardAgent=no -o ServerAliveInterval=10 -o ServerAliveCountMax=2 "$@" bash -s < "$(dirname "$0")/muse-gpu-feed.sh" |
while IFS= read -r sample; do
  printf '%s\n' "$sample" > "$file.tmp.$$"
  mv -f -- "$file.tmp.$$" "$file"
done
