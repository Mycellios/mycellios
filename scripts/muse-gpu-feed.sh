#!/usr/bin/env bash
# Run on the dedicated, single-GPU Muse host. Only aggregate device data leaves it.
set -eu
while true; do
  gpu=$(nvidia-smi --query-gpu=name,utilization.gpu,memory.total,memory.used --format=csv,noheader,nounits)
  if [[ "$gpu" =~ ^NVIDIA\ GeForce\ RTX\ 3090,\ ([0-9]+),\ ([0-9]+),\ ([0-9]+)$ ]]; then
    utilization=${BASH_REMATCH[1]} total=${BASH_REMATCH[2]} used=${BASH_REMATCH[3]}
    pids=$(nvidia-smi --query-compute-apps=pid --format=csv,noheader,nounits)
    for pid in $pids; do
      if [[ "$pid" =~ ^[0-9]+$ ]] && ps -p "$pid" -o args= | grep -Eq 'llama-server .*--alias muse( |$)'; then
        printf '{"utilization":%d,"totalMiB":%d,"usedMiB":%d}\n' "$utilization" "$total" "$used"
        break
      fi
    done
  fi
  sleep 4
done
