#!/usr/bin/env bash
# Run the synthetic UID tests only in a disposable Linux container.
set -euo pipefail
cd "$(dirname "$0")/../src/agent/scripts"
tar -cf - qa_pre_owner_launcher.py qa_pre_owner_launcher_test.py |
  docker run --rm -i --network none --read-only --tmpfs /tmp:rw,noexec,nosuid,nodev,size=16m,mode=1777 \
    --memory 256m --pids-limit 40 --security-opt no-new-privileges \
    --cap-drop ALL --cap-add SETUID --cap-add SETGID --cap-add KILL \
    node:24-bookworm@sha256:94e2ee3f505eff24c7ce2b866a6df9285f9652c42c9beefd1070ec3effc13e1f \
    sh -ec 'cd /tmp
      tar --no-same-owner -xf -
      python3 -B -c "
import unittest
suite = unittest.defaultTestLoader.loadTestsFromName(\"qa_pre_owner_launcher_test\")
result = unittest.TextTestRunner(verbosity=2).run(suite)
raise SystemExit(not result.wasSuccessful() or bool(result.skipped) or result.testsRun < 9)
"'
