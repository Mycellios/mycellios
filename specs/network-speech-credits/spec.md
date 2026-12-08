# Contribution-funded network speech

The managed Agent voice route previously selected legacy Kokoro CPU replicas.
They could return valid audio but had no attributable physical execution stage,
so contribution settlement failed after inference. Contribution-funded requests
now run only on native replicas whose fresh, session-, worker- and build-bound
qualification lets settlement verify them, revalidated at dispatch and fallback;
otherwise they fail before inference (specs/node-owner-privacy, D7). The
coordinator no longer honors public `privacy` pins, so there is no tier of
trusted machines, and users cannot set placement through the voice HTTP body.

MYCELLIOS_NETWORK_SPEECH_IDENTITIES is a deployment-only comma-separated identity
list the Agent still sends as a pin; the coordinator ignores it. Before
qualifying a replica, verify its current physical GPU owner, source build, model, activation and native
three-lease qualification. Maintain existing owner pause, capacity reservations,
resource limits, daily qualification attempt caps and signed economic evidence.
No fallback funding, credit minting, balances, prices or ledger history changes.

Verification includes configuration parsing, request placement and no-retry
regressions, account/Mico/Space admission tests, plus real managed voice output and
its usage/hold/settlement records. A single physical GPU is sufficient for a speech
replica; it does not qualify a multi-computer pipeline. Unavailable physical tests
must remain explicitly unqualified.

The operator-only `apps/api/src/cli/verify-network-voice.ts` is built explicitly
with the normal server bundler. It requires `--confirm-credit-use`, a private JSON
target containing `userId`, `spaceId`, `botId`, `language`, and a private output
directory. It checks that Mico's ownership under the tenant context, loads only
the account's canonical connection and uses the normal bounded speech renderer.
Never run it as routine CI or against a third-party account. Its WAV/job receipt
must be correlated with normal API usage and a balanced economic settlement;
the CLI itself never writes ledger entries or adjusts balances.

## ZONOS3-Mini Ximena pilot

The versioned model is `mycellios-zonos3-mini-es` with voice `ef_ximena`.
The Windows replica uses the Vulkan release of audio.cpp 0.9.7 and the
ZONOS3-Mini backbone, KEEP-2 decoder, speaker encoder and Ximena preset from
the model release. `zonos_engine.py` pins their hashes, binds loopback, verifies
the owner policy and committed GPU reservation, and warms on a synthetic
Spanish phrase before serving. Clients receive verified mono PCM WAV, no
audio output tokens, and the same contribution-credit settlement as Kokoro.

Stage the worker from a sealed build with `stage-speech-worker-runtime.mjs`.
Use a dedicated signed worker identity and the existing owner enrollment.
Install `deploy/zonos-start.ps1` alongside `zonos_engine.py`,
`kokoro_engine.py` and `replica_gpu_guard.py`, with their file hashes in the
launcher's `sources`. Its `zonos-launcher.json` also specifies `gpuConfig`,
`workerRelease`, `workerSha256`, `workerConfig`, `credentialPath`,
`enrollmentPath`, `python`, `node`, `pythonPath` and `tiktokenCache`.
The replica uses its own port and can be stopped without stopping Kokoro.

Bind the reservation to the physical GPU, model digest and exact core and guard
hashes. Its execution is a single Vulkan `q4_0` GPU stage without fallback.
On a Windows Intel Iris Xe node, explicitly bind `deviceClass` to
`intel-iris-xe-uma` in both reservation canary and worker GPU configuration.
The broker checks the enrolled device fingerprint, accelerator evidence, fresh
host memory, and the owner's shared-memory offer before reserving capacity.
The runtime verifies the Vulkan device and leaves 2 GiB of physical RAM free.
Keep the ordinary dedicated NVIDIA reservations and qualification rules.
Use an independently observed GPU reservation canary and the normal three-lease
qualification to bind the build and active worker session. Confirm a pricing
policy, actual WAV, and balanced settlement before enabling the pilot via Jarvis.
Set `MYCELLIOS_ZONOS_SPEECH_USER_ID` for the trial account with native network
speech enabled. Check a real Spanish call from microphone to playback and its
ZONOS receipt in the same account. Discovery falls back to Kokoro before work
is submitted. Remove the rollout variable to revert the account selection.
