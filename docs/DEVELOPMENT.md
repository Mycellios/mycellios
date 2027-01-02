# Development

## Engine-only checkout

Use Node.js 24, npm and Git. A normal clone of Engine builds the distributed
runtime and public website without downloading the Agent workspace.

```bash
git clone --filter=blob:none https://github.com/Mycellios/mycellios.git
cd mycellios
npm ci --ignore-scripts
npm run build
npm run demo
```

The application has its own [source checkout and build guide](https://github.com/Mycellios/agent).
Commands below that use `src/agent` require a prepared integration checkout.

## Coordinator support assistant

The existing public support endpoints use the Mycellios network by default.
For hosted activation, provision a dedicated OmniRoute bearer scoped to
`antseed/free`. Confirm in OmniRoute that the alias serves only zero-cost
AntSeed capacity and fails when that capacity is unavailable. The coordinator
pins the alias. Set `MYCELLIOS_SUPPORT_ASSISTANT_OMNIROUTE_ORIGIN` to the
trusted gateway's canonical HTTPS origin without a trailing slash, path or
credentials. Only the server sets this origin. A missing or invalid origin
leaves support unavailable. Redirects are rejected.

Inject the bearer as `MYCELLIOS_SUPPORT_ASSISTANT_OMNIROUTE_API_KEY` in the
coordinator's secret environment, or mount it read-only and set
`MYCELLIOS_SUPPORT_ASSISTANT_OMNIROUTE_API_KEY_FILE` to its path. Set
`MYCELLIOS_SUPPORT_ASSISTANT_PROVIDER=omniroute` in the coordinator's runtime
environment and roll out the reviewed coordinator image through Jarvis. The
admin's existing enabled switch must be on. Its other support settings still
apply. The previous native model selection stays stored for rollback.

Check `GET /public/v1/assistant/config` for `provider: "omniroute"`,
`selectedModel: "antseed/free"` and `available: true`. This reports configured
admission and does not probe the gateway. Make one synthetic support chat
request to `POST /public/v1/assistant/chat` and verify that it returns text,
a terminal SSE event and the OmniRoute/model headers. Check the gateway's
receipt reports only the free route and zero cost. Requests send support
conversation text, configured instructions and public network context to
OmniRoute. The raw page and platform metadata, browser session ID and the
coordinator's inference conversation store stay outside this route.

For rollback, remove the provider setting or set it to `mycellios-network`
and restart the coordinator through the same release path. Remove the gateway
secret if it is no longer needed. If the free provider is selected but its
key is absent, support reports unavailable. A free-route failure ends the
request with an assistant error. Neither case triggers a fallback.

## Private model reference

Set `ARTIFICIAL_ANALYSIS_API_KEY` in the coordinator's secret environment to
enable the [Artificial Analysis data API](https://artificialanalysis.ai/data-api/docs/reference).
Leave it unset to disable collection. The active coordinator attempts one
refresh per 24 hours. Each refresh may fetch multiple pages. A failed refresh
keeps the last complete snapshot and does not restart the daily allowance.

The cache lives in the `artificial-analysis` directory beside the coordinator
database path. In-memory coordinators skip collection. Run the read-only
comparison locally with the cache directory and exact Artificial Analysis
slugs for eligible models.

```bash
npx tsx src/benchlab/reference-cli.ts "$CACHE_DIR" intelligence "$SLUG_A" "$SLUG_B"
```

Choose `intelligence` for a general comparison. The six capability indices are
`finance_and_accounting`, `strategy_and_ops`, `legal`, `healthcare_and_medical`,
`engineering` and `economics`. [Artificial Analysis](https://artificialanalysis.ai/data-api/docs)
retired its coding and agentic indices. Do not use engineering as a proxy
for coding.

For authorized private use, set `ARTIFICIAL_ANALYSIS_WEB=true` alongside the
free API key to include two public evaluations in the daily refresh.
Use `coding` for [FrontierCode 2.0](https://artificialanalysis.ai/evaluations/frontiercode-2-0)
(repository changes) and `agentic` for [AutomationBench-AA](https://artificialanalysis.ai/evaluations/automationbench-aa)
(workflows across applications). The coordinator requests each page once
without the API key. It reads the scores embedded in the initial page and
matches both the model ID and slug to the free catalog. These scores cover
only the variants listed on each page. They are fractions from 0 to 1.
If a page fails validation, check the published page format before changing
the parser. The last complete snapshot remains available.

The free API alone supplies neither benchmark. For existing Pro or Commercial
access, `ARTIFICIAL_ANALYSIS_PRO=true` selects the detailed API instead and
takes precedence over web collection. Neither setting changes the subscription.

Optionally set `MYCELLIOS_MODEL_RANKINGS_PATH` to an absolute file path in
a dedicated private directory. Mount that directory read-only in Agent under
the same UID (file mode 0600). A single-file bind mount misses atomic
replacements. Never share the coordinator cache. The leader writes version 1
JSON with `generatedAt` and `sourceUpdatedAt` in Unix milliseconds and
`rankings` containing only ordered `coding`, `agentic` and `intelligence` slug
arrays. Agent must intersect them with explicitly eligible local candidates.
The writer uses the existing cache every 12 hours and immediately after a
successful refresh, even if the previous publication was recent. It makes
no extra requests and can run from cache without an API key. Use source time
to assess freshness. Invalid snapshots or an empty list leave the last good
file in place.

A missing score means there is no comparison for that model. Check the
snapshot date before relying on a result. Keep the data internal and
attribute Artificial Analysis. The reference does not select providers,
change Mico preferences or authorize spending.

## Local Magnitude inference

Start [Magnitude](https://docs.magnitude.dev/installation/cli-only) on this machine
with Desktop or `magnitude serve`. Keep network access disabled. Download a text
model there first. From the Engine checkout, list available IDs, then use an
exact ID in place of `MODEL_ID` (the first request may load the model).

```bash
npm run --silent local:magnitude -- models
echo "Explain how an SSD works." | npm run --silent local:magnitude -- chat --model MODEL_ID
npm run --silent local:magnitude -- benchmark --model MODEL_ID
```

The optional `--port` changes only the port on 127.0.0.1 (default 10100).
Chat reads one text prompt from standard input until EOF and streams the answer.
Use `--max-tokens` to change the output limit (1–4096, default 256 for chat,
64 for benchmarking). Treat partial text as incomplete on nonzero exit.
For a model that reasons before answering, increase the limit if no visible
answer arrives. Generation has a five-minute deadline, including first use.
For slow initial tuning, load the model in Magnitude before running chat.
Model installation, memory budgets and shutdown stay with
Magnitude. This client never enrolls a worker, spends Credits or falls back
to another provider.

To compare with a local single-stage Mycellios runtime, use the same model
family, revision and precision where available. See the [CPU trial](STATUS_AND_EVIDENCE.md#local-magnitude-trial) for known compatibility limits. With the Python distribution
dependencies installed and a local model snapshot, start the native baseline
in its own terminal from the repository root.

```bash
PYTHONPATH=python python -m distributed_runtime.server --model /absolute/path/to/snapshot --public-model-name MODEL_ID --stages 1 --max-retained-sessions 0 --host 127.0.0.1 --port 8081
npm run --silent local:magnitude -- benchmark --model MODEL_ID --native-port 8081
```

For machines with limited memory, run each separately. Omit `--model` to
measure only the native service, whose public ID is read from its health
response. Use identical limits. Each run reports the first request separately,
then three fixed prompts at temperature zero. The median time to first visible
text and end-to-end output tokens/s include client overhead, prefill and
generation. Rates use reported token counts, never chunk counts. No prompt
or response text is included in the report. Check the model IDs and record
hardware, memory, quantization and cache settings separately. The client
cannot establish weight equivalence or certify a distributed route.

## Native Muse text replica

Each GPU needs its own sealed Linux node with a verified CUDA runtime. Start
with the coordinator version supporting the Muse adapter. Pair each device
through the contributing account with its own one-use enrollment and protected
device key. Confirm the device and check ownership in `GET /v1/nodes`. A
load-balanced endpoint cannot be paired as multiple workers. For replaceable
cloud machines, require separate secure enrollment delivery per device. Keep
account credentials, enrollment bundles and node keys out of shared images.
A replacement with a different physical identity requires fresh qualification.

For a three-replica Salad group, run the read-only placement check on the
Linux operator machine before creating enrollments. Supply `SALAD_API_KEY` only to
the local command via the secret manager. Use the private key corresponding
to the public key registered in Salad.

```sh
node scripts/salad-node-preflight.mjs ORG PROJECT GROUP /path/to/ssh-key
```

Exit 1 means the inventory, host verification or probe failed. Exit 2 lists
blockers against the default 60% CPU and 8192 MiB policy. Exit 0 only permits
further qualification. Each result contains a distinct `salad` object for
the matching node's `isolation.salad` alongside `mode: "linux-cgroup-v2"`.
Keep it outside the shared image. Start the node directly in the container
with the Salad-provided group, instance and machine variables intact. The
standard host systemd unit changes the cgroup and does not inherit them.
On rollback, stop the node and remove this field before loading the config
with an older client. Do not reuse its enrollment on a different machine.
The node checks the local group, instance
and machine before admission, then verifies the actual kernel limits.
The resource request in the group configuration cannot prove those limits.
After a replacement, retire the previous enrollment and qualify the new
device separately. Never copy identity material to a replacement.

### Pair a Salad device without advertising compute

The separate ownership tool runs a short identity receiver on each of three
ready x86-64 Salad containers over individually pinned SSH connections. The
receiver requires CPython 3.12, libseccomp, the Salad placement variables and
one NVIDIA GPU. The operator needs Node.js and working user-scoped
`systemd-creds`. Keep the provider key on that machine. Dependencies are
verified against `scripts/salad-pair-requirements.txt` and extracted into a
temporary directory, leaving the container's Python installation untouched.

```sh
node scripts/salad-pair.mjs probe ORG PROJECT GROUP /absolute/ssh-key
node scripts/salad-pair.mjs prepare ORG PROJECT GROUP /absolute/ssh-key /private/state
node scripts/salad-pair.mjs prove ORG PROJECT GROUP /absolute/ssh-key /private/state
```

Probe checks the placement, runs an ephemeral signing test and reports the
native blockers separately. The receiver requires the expected Salad group
in cgroup v2 and in every resource hierarchy. Some hosts also list
`name=systemd` at the root. This entry tracks processes without controlling
resources. The identity check accepts it only as the first of two entries,
followed by the expected v2 group. The receiver and PID 1 must report
identical cgroup membership in that case.

The signing process drops root, restricts CPU
affinity to one processor, sets a five-second CPU budget and a 256 MiB address
space limit, disables core dumps and uses a syscall filter to forbid new
threads, processes, executable launches and network connections. These
kernel limits apply only to the short signing process. The existing pilot
and any future native worker have separate resource requirements.

Prepare stores an encrypted PKCS#8 Ed25519 key under `/var/lib/mycellios-pair`
on each replica and seals its unique wrapping key to the operator's user
and host. Keep the operator state directory private (0700) and use the same
host and user for the rest of the operation. Prove reopens each key and
checks fresh signatures against the pinned public keys. This verifies key
possession on the observed placement and assumes an honest host. It cannot
attest the host OS. Stop on any mismatch or replacement.

After proof succeeds for all three, use **Contribute** on the production web
dashboard while signed in to the intended personal account. Generate three
separate one-use pairing bundles from that same account. Pass a JSON array of
the three bundles on a private pipe to
`node scripts/salad-pair.mjs pair ORG PROJECT GROUP /absolute/ssh-key /private/state`.
Keep bundles out of command arguments, logs and chat. The operator submits
the verified public keys to the coordinator. No account session, enrollment
bundle or Salad API key is sent to the containers. Each grant is redeemed
independently. If an operation stops, inspect the private receipts and
compare the node IDs and fingerprints against the account's `GET /v1/nodes`
before further action. An outstanding pending record without a matching
receipt prevents blind retries. After verifying a partial batch, supply
only fresh bundles for the remaining unpaired devices in the same group.
The coordinator identifies the owner on redemption. A mismatched owner
stops subsequent submissions but does not reverse earlier redemptions.
A receipt establishes ownership only. No worker is registered and no
contribution credits are due until the native qualification below succeeds.

### Authorize one personal Salad group

Use this alternative for a group with changing placements. It requires an
existing personal pairing receipt and a fresh approval in the same account.
The original device remains independent. The operator host must have Node.js
24, locked root dependencies, the same user-scoped credential service and
the private state directory described above. Keep `SALAD_API_KEY` on that
host. The group must use a digest-pinned image and at most three replicas.

```sh
node scripts/salad-pair-group.mjs invite ORG PROJECT GROUP /private/state ANCHOR_NODE_ID
node scripts/salad-pair-group.mjs status /private/state GRANT_ID
node scripts/salad-pair-group.mjs sync /private/state GRANT_ID /absolute/ssh-key
node scripts/salad-pair-group.mjs watch /private/state GRANT_ID /absolute/ssh-key
```

Give the owner the review link privately. The signed description contains a
pseudonymous account reference and the original device fingerprint. The
owner checks the operator fingerprint independently, then explicitly approves
the group under **Contribute → Personal Salad group**. Opening the link only
reviews the request. An unused invitation expires after 23 hours. The
approved permission lasts until revoked. Do not issue a second invitation
to recover a lost response. Check the account panel and signed status first.

After approval use `sync` once or run one foreground `watch` client. The
client checks the signed grant state and Salad inventory at one-minute
intervals. It checks each new placement through pinned SSH and verifies a
fresh signature, then confirms the provider inventory again before submitting
the changes. Unchanged placements refresh their proofs hourly. A temporary
failure leaves an existing placement pending verification. A successful
inventory that drops a placement retires its key. A missing provider response
cannot retire devices. A denied request, changed group scope or inconsistent
identity stops the client. Resolve the cause before restarting. Only the
owner can revoke the permission and retire all group members in the panel.
Changing operator, group version or image requires revocation and a new
invitation. Stopping the client pauses synchronization while preserving the
last recorded state.

These devices are offline ownership records. The signatures do not attest
the host OS, authorize inference or generate Credits. See
`specs/salad-group-pairing/spec.md` for the trust boundary. Run the Node and
Python pairing tests, `tests/salad-group.test.ts` and
`node scripts/test-referrals-postgres.mjs tests/salad-group.postgres.test.ts`
on a disposable database. After building the landing, run
`node --import tsx scripts/verify-salad-group-ui.mjs` for a local browser
check with synthetic account and hardware.
Retire stale records through normal account controls on replacement.

### Activate native Muse on an isolated device

For an isolated trial, use one spare or drained host. Keep the previous service
recoverable. Do not start the new node alongside the pilot or a private GGUF
launcher on the same GPU. Set `MYCELLIOS_MUSE_NODE` in the node service to a JSON
object with absolute `binaryPath` and `ggufPath`, a free loopback `port` above
1023, and a `profile` matching the Magnitude fields below with these differences:

- Use model `mycellios-muse-glimmer-1.5-30b`, backend `cuda`, the actual runtime
  version as three dotted integers, exact device name and measured memory.
  Set `modelDigest` to the GGUF SHA-256 with the `sha256:` prefix. Supply
  `binarySha256` as 64 lowercase hex digits for the reviewed llama-server.
- Use a build supporting LLAMA_API_KEY that returns HTTP 401 for an anonymous
  GET /v1/models and exposes authenticated /props, /apply-template and /tokenize.
  Measure long-prompt prefill before advertising the context window. Set
  GPU_MESH_MODEL_REQUEST_TIMEOUTS_JSON for mycellios-muse-glimmer-1.5-30b
  to a measured total request budget in milliseconds. For at least 1024 input
  tokens the configured first-token allowance can grow beyond 120 seconds to
  half that remaining budget. Without that setting the cap is 120 seconds.
- Qualify one text slot with all layers on CUDA. Record the exact response
  digest and number of generated tokens for the public deployment challenge
  on a trusted reference host with the same executable, template, weights,
  seed 20260725, temperature zero, thinking disabled and 64 output tokens.
  Require repeatable results. The node starts its own private process.
- Set coordinator `MYCELLIOS_MUSE_APPROVALS` to a JSON array. Each entry has
  `nodeId`, sealed `buildSourceId`, the same `profile`, `answerDigest`,
  `outputTokens` and mandatory `credits` with independently verified
  `hostFingerprintSha256` and `gpuFingerprintSha256`. Use prefixed digests.
  Missing or duplicate device approvals disable admission. Confirm the
  authenticated session passes the live challenge before enabling user traffic.

Use the native model ID with `x-mycellios-funding: contribution-credits` on
the account chat API. This text route has one request per GPU, up to 4096
output tokens and no tools or images. The managed identifier still uses its
own budget. The native charge in millionths of a Credit is the ceiling of
(input tokens + 4 × output tokens) / 20. The ordinary 15% platform fee applies
with integer rounding, except that a one-unit payment goes fully to the node.
Check a paid receipt, one owner transfer, unchanged balances after replay,
and pause/resume for each physical device before switching clients. If any
check fails, drain the native process and remove its approval before restoring
the previous service. Preserve receipt history.

Run the network and pricing tests with `MYCELLIOS_REFERRAL_TEST_POSTGRES_URL`
pointing at isolated PostgreSQL. The four test devices use simulated hardware.

## Opt-in Magnitude network replica

Use a sealed Engine node paired to an account on a coordinator with worker
session authentication. Both settings below are absent by default. Use only
a machine approved to process network prompts. The worker sends plain text
over loopback to a separately operated Magnitude service. Keep its network
access disabled and review the service's logging and retention settings.
The node never starts that service, downloads weights or unloads the owner's
model. Account for its resident memory even while contributions are paused.

1. Give Magnitude a dedicated watched folder with one regular GGUF file.
   Keep the file immutable and restart the service after any replacement.
   Check its SHA-256 against an independently verified artifact. Use the exact
   folder model ID from `npm run --silent local:magnitude -- models`.
2. On a trusted reference installation with that artifact, version and
   backend, run `npm run --silent local:magnitude -- reference --model MODEL_ID`
   twice. Use only repeatable results. This emits the digest of the exact
   visible UTF-8 response and the completion token count for the fixed public
   prompt. The node cannot supply its own expected result to the coordinator.
3. Set `MYCELLIOS_MAGNITUDE_NODE` to a JSON object in the paired node's
   environment. Use the local file path, exact device name, a conservative
   context limit, verified layer count and measured peak memory budget in
   MiB. The profile describes the complete model. For example, adapt this
   CPU fixture to your installation.

```json
{
  "port": 10100,
  "localId": "local:REPLACE_WITH_EXACT_FOLDER_ID",
  "ggufPath": "/absolute/path/to/LFM2.5-350M-Q8_0.gguf",
  "profile": {
    "model": "mycellios-magnitude-350m",
    "modelDigest": "sha256:be036a757295e550098b85e13f6af2735d0fa73b41e1156a40c7d8e8e32a5766",
    "version": "0.3.41",
    "backend": "cpu",
    "deviceName": "AMD EPYC-Rome Processor",
    "precision": "q8_0",
    "layers": 16,
    "contextLimit": 2048,
    "memoryMiB": 2048
  }
}
```

4. Set `MYCELLIOS_MAGNITUDE_APPROVALS` on the coordinator to a JSON array.
   Each entry contains `nodeId`, `buildSourceId` from the approved sealed
   build, the same `profile` object and the reference values `answerDigest`
   and `outputTokens`. Keep local IDs and paths on the node. A duplicate
   node, conflicting artifact for the same alias or invalid array disables
   the route. Use a distinct `mycellios-magnitude-` alias per artifact.
5. Restart the coordinator and node with their respective settings and
   enable contribution through the existing owner controls. Look for the
   alias in `GET /v1/models` after one warm-up and three matching timed
   samples. Use the ordinary `POST /v1/chat/completions` text route with
   that alias. Each request uses one available replica. To withdraw it,
   pause contribution or remove the corresponding setting and restart.

CPU traffic is unfunded. Leave `credits` absent for every trial. Only after
separate physical qualification of the exact single-GPU CUDA installation
may the operator add a `credits` object to its approval with the approved
`hostFingerprintSha256` and `gpuFingerprintSha256`. Keep these values private.
The caller must explicitly select `x-mycellios-funding: contribution-credits`.
Existing pricing, wallet reservation, receipt and ownership rules apply.
A fixed reference detects incompatible output. It cannot attest what an
external service executed or independently verify its token accounting.

Run `npx vitest run tests/magnitude-local.test.ts tests/magnitude-network.test.ts`.
For the optional CPU case use the example artifact and a running loopback
service. Set `MYCELLIOS_MAGNITUDE_TEST_PORT`, `MYCELLIOS_MAGNITUDE_TEST_MODEL`
(local ID), `MYCELLIOS_MAGNITUDE_TEST_PATH` (absolute GGUF path) and
`MYCELLIOS_MAGNITUDE_TEST_CPU` (exact CPU name). Its reference is specific to
the [tested configuration](STATUS_AND_EVIDENCE.md#magnitude-network-trial).
For the simulated GPU wallet case use `MYCELLIOS_REFERRAL_TEST_POSTGRES_URL`
only with a disposable PostgreSQL instance. Run
`tests/managed-purchases.postgres.test.ts` against that instance as well.

## Local Magnitude expert paging

This source-only CPU experiment uses the LFM2 attention and convolution
code from the layer trial with a separate sparse feed-forward path. It
does not change the packaged model catalog, network placement or billing.
Use the pinned [LiquidAI LFM2-8B-A1B Q8_0 file](https://huggingface.co/LiquidAI/LFM2-8B-A1B-GGUF/blob/145e98524a2ed11d35a45e0080febcee063749b6/LFM2-8B-A1B-Q8_0.gguf).
Review the model license before use. Place the single file on the drive
under test. From `python/` in the CPU distribution environment, set
`MYCELLIOS_MAGNITUDE_MOE_GGUF` to its absolute path and run

```sh
python -B -m distributed_runtime.magnitude_moe --gguf "$MYCELLIOS_MAGNITUDE_MOE_GGUF" --budget-mib 4096
python -B -m distributed_runtime.magnitude_moe --gguf "$MYCELLIOS_MAGNITUDE_MOE_GGUF" --budget-mib 4608 --cache-mib 1280
python -B -m unittest tests.test_magnitude_moe
```

The default synthetic prompt requests four greedy IDs. Use `--prompt-ids`
with integer IDs from this tokenizer, `--tokens` for output length and
`--context` for the single request's history (up to 2048). The tool runs
offline and returns IDs. Do not log private prompts or outputs.

Admission includes the fixed FP32 tensors, history, a reusable FP32 expert,
one incoming encoded expert, a whole-expert cache and working space.
The budget guides admission and does not cap process RSS. The optional
reference test needs extra RAM for a full layer of experts. It independently
checks every generated ID in one causal Transformers pass over the prompt
and the preceding generated IDs, without using the paged executor or its KV
cache. Without the environment variable, only the small tests run.

Each launch authenticates the full file before inference. Count that scan
and the fixed weights separately. Subtract `prefill` from `total` to isolate
the tokens after the first. The expert file bytes count verified ranges read
by the application. The OS may serve them from memory. See the
[measurements](STATUS_AND_EVIDENCE.md#local-magnitude-expert-paging).

### Paired LFM2 experts

Use two trusted machines on a private network, each with its own complete
copy of the pinned 8B GGUF above. This experiment sends intermediate
activations and expert IDs, which can reveal input. Use a synthetic prompt.
Provision dedicated, mutually trusted TLS 1.3 identities. Keep each private
key on its own host. The worker certificate must identify its private IPv4
address in the subject alternative name. Each trust file should authorize
only the other participant. From `python/` on Windows, with the pinned
DirectML environment, run the worker first. Replace the example address
on both machines with its actual private address.

```sh
python -B -m distributed_runtime.magnitude_peer worker --host 192.168.1.10 --gguf moe.gguf --budget-mib 12288 --cache-mib 768 --device directml --gpu-mib 2688 --cert worker.crt --key worker.key --trust root.crt
```

After `expert_ready`, run on the CPU root from `python/`.

```sh
python -B -m distributed_runtime.magnitude_peer root --host 192.168.1.10 --gguf moe.gguf --budget-mib 4608 --cache-mib 768 --cert root.crt --key root.key --trust worker.crt
python -B -m unittest tests.test_magnitude_peer
```

For a CPU worker on macOS, use the worker command with its private address,
omit both GPU options and start with `--budget-mib 1024 --cache-mib 64`.
Pass `--host` explicitly on both computers when the system OpenSSL cannot
print a single certificate extension. The root still verifies the address
against the worker certificate. Both sides authenticate the full GGUF.
Only the root loads fixed weights and keeps sequence history. The worker
retains the decode workspace, bounded cache, transient read and safety
margin. On macOS the host memory estimate counts free and inactive pages
from `vm_stat` at the reported page size. Missing measurements reject
admission. Use an isolated profile and remove both test identities afterwards.

The worker accepts one session by default on port 31863. Omit both GPU options for
an explicit CPU run. The root routes each row and reduces the projections
in expert order. The worker handles selected odd IDs, with a bounded cache
of at most 64 decoded experts on DirectML. Both machines cache encoded experts in RAM
over verified file reads. Compare `remoteRows` with the worker's `rows`
and check the output against the independent reference. Discard trial
credentials afterwards.

### Private 8B expert chat

For text chat use the same worker with `--sessions 8` instead of a
one-shot worker. Each turn opens a new connection. A reconnect also counts
toward this limit (1–128). The worker exits after five minutes without a
connection. It keeps the bounded RAM and GPU caches between turns. With
OpenSSL on the executable path, omit `--host` to read the private IPv4
address from the worker certificate. Use a dedicated trust file containing
only the approved worker's leaf certificate on the root. Mutual TLS and
the pinned model handshake remain mandatory.

Put the unmodified [tokenizer.json](https://huggingface.co/LiquidAI/LFM2-8B-A1B/blob/7ed1404fdf502a5446c1b67d4fe1533158d6f2ad/tokenizer.json)
and [chat_template.jinja](https://huggingface.co/LiquidAI/LFM2-8B-A1B/blob/7ed1404fdf502a5446c1b67d4fe1533158d6f2ad/chat_template.jinja)
in `TOKENIZER_DIR`. Set a fresh private key as in
[private split chat](#private-split-chat-with-agent). With OpenSSL available
on the CPU root, start the authenticated loopback service from `python/`.

```sh
python -B -m unittest tests.test_magnitude_moe_chat
python -B -m distributed_runtime.magnitude_moe_chat --gguf moe.gguf --budget-mib 4608 \
  --tokenizer-dir "$TOKENIZER_DIR" --cert root.crt --key root.key --trust worker.crt
```

Use the same private Agent connection procedure below, choosing
`mycellios-magnitude-split-lfm2-8b-a1b`. Run the Pi verifier with `--moe`
for two turns or `--moe --extended` for six. The 8B route accepts greedy
decoding only. The root overlaps local projection with the remote batch,
then reduces in expert order. A transport interruption permits one retry
of the outstanding projection per turn with the same worker identity.
Malformed responses, a failed final receipt or another disconnection
abort the turn. Only the caller keeps conversation history. Use synthetic
data, stop both processes and discard test keys after the trial.

## Magnitude LFM2 layer trial

Start with the CPU distribution environment on both hosts. This manual executor
adapts [Magnitude's evaluation code](../THIRD_PARTY.md#magnitude-lfm2-reference)
to native GDLP. It runs independently of the Magnitude CLI and whole-model
replica settings. Leave automatic activation, pricing and Credits disabled.
Use private, trusted links for the GDLP sockets. Keep all ports off the
public Internet. Use only synthetic prompts in this test.

Download the exact [LFM2.5-350M Q8_0 GGUF](https://huggingface.co/LiquidAI/LFM2.5-350M-GGUF/blob/657e078c94084481950a2d555a941481f715536b/LFM2.5-350M-Q8_0.gguf)
and [config.json](https://huggingface.co/LiquidAI/LFM2.5-350M/blob/9921cd4d82c0e3986887aa4b376f9446729ef8a3/config.json)
unchanged. Set `FLEET` to a fresh absolute destination. From `python/`, set `MYCELLIOS_MAGNITUDE_LFM2_GGUF` and
`MYCELLIOS_MAGNITUDE_LFM2_CONFIG` to their absolute paths. The offline tests
use fixed input IDs. They require neither a model service nor a tokenizer.

```sh
python -B -m unittest tests.test_magnitude_lfm2
python -B -m distributed_runtime.native_gguf_cli build \
  --source "$MYCELLIOS_MAGNITUDE_LFM2_GGUF" --config "$MYCELLIOS_MAGNITUDE_LFM2_CONFIG" \
  --model-source hf://LiquidAI/LFM2.5-350M --model-revision 9921cd4d82c0e3986887aa4b376f9446729ef8a3 \
  --layers-per-stage 8 --destination "$FLEET"
```

Use the two package IDs printed by the compiler. Distribute only the assigned package
to each process. On the tail host set `TAIL` to the directory for layers
8 through 15, `TAIL_ID` to its expected ID, and `TAIL_HOST` and `ROOT_HOST`
to the private addresses of the tail and root. For exactly two Magnitude
stages, return port zero shares the incoming connection for tokens. The
root opens no listener. For a separate return connection set the same
nonzero return port on both sides and permit traffic in both directions.
Start the tail first.

```sh
python -B -m distributed_runtime.stage_cli --model sealed-native-gguf \
  --native-gguf-package "$TAIL" --native-gguf-package-id "$TAIL_ID" \
  --native-gguf-executor magnitude-lfm2 --device cpu --threads 2 --codec fp16 \
  --layer-start 8 --layer-end 16 --total-layers 16 \
  --listen-host "$TAIL_HOST" --listen-port 31858 --return-host "$ROOT_HOST" --return-port 0
```

On the root set `HEAD` to the directory for layers 0 through 7, `HEAD_ID` to
the first package ID and the same addresses as above. Run the remote test
alone. It disables local child processes and compares two fresh generations
with a fixed Transformers reference. Retain evidence from both machines.

```sh
MYCELLIOS_LFM2_HEAD="$HEAD" MYCELLIOS_LFM2_HEAD_ID="$HEAD_ID" \
MYCELLIOS_LFM2_TAIL_HOST="$TAIL_HOST" MYCELLIOS_LFM2_TAIL_PORT=31858 \
MYCELLIOS_LFM2_RETURN_HOST="$ROOT_HOST" MYCELLIOS_LFM2_RETURN_PORT=0 \
python -B -m unittest tests.test_magnitude_lfm2.RemoteMagnitudeTests
```

### Comparing a complete model with a split route

Build a second fleet with `--layers-per-stage 16` in a fresh directory.
Use the **stage** path and package ID as `FULL` and `FULL_ID`. For the
larger model, repeat both builds with the exact [1.2B Instruct Q8_0 GGUF](https://huggingface.co/LiquidAI/LFM2.5-1.2B-Instruct-GGUF/blob/8ed288026e23958ad9dfa92d53ed773a8eee7125/LFM2.5-1.2B-Instruct-Q8_0.gguf)
and [config.json](https://huggingface.co/LiquidAI/LFM2.5-1.2B-Instruct/blob/b9d816ab510f9a28dca37cb182e9da8b0226e13c/config.json),
`--model-source hf://LiquidAI/LFM2.5-1.2B-Instruct` and
`--model-revision b9d816ab510f9a28dca37cb182e9da8b0226e13c`. Keep each variant's
configuration, weights, manifest and stage IDs together. The local golden
test accepts either pair. The earlier two-request remote smoke test uses 350M.

From `python/`, compare one full stage with the two eight-layer stages.
Start a fresh tail as above before each split trial. Use the same model,
input and number of measured generations for every route.

```sh
python -B -m tests.benchmark_magnitude_lfm2 --package "$FULL" --package-id "$FULL_ID" --runs 5
python -B -m tests.benchmark_magnitude_lfm2 --package "$HEAD" --package-id "$HEAD_ID" \
  --tail-host "$TAIL_HOST" --tail-port 31858 --root-host "$ROOT_HOST" --runs 5
```

For a Windows GPU trial use an isolated DirectML distribution environment.
Pass `--device directml` to the complete model or replace `--device cpu` on
the tail. Leave the other host on CPU for a mixed trial. The executor checks
the adapter budget and shared host RAM, then verifies an FP16 matrix product
before loading resident FP32 weights. It keeps the committed attention prefix
contiguous and applies the causal mask explicitly. A failed probe aborts
the trial. No device rollout setting changes. Automatic selection stays on CPU.

The benchmark checks the warmup and every fresh generation against the
model's fixed Transformers output. A mismatch invalidates the run. JSON
reports the median of each metric separately, including time to first token,
the subsequent decode rate and elapsed time to the last token. These exclude
loading and warmup. Root observations cover only stages it can see. Keep
the external tail's `stage_runtime_ready` device and per-request metrics.
The external-tail option never spawns a local substitute.

The manual TypeScript launch description accepts `magnitude-lfm2` in
`nativeGgufSource` with the matching tensor manifest and FP16 transport.
Use plain CPU stages, speculation off and zero retained sessions. Limit
active plus retained requests to four and prompt plus generation to 2,048
tokens. Budget for decoded FP32 weights and request history. Both ends
hold the tied embedding matrix. The GGUF download size alone understates RAM.
See [trial evidence](STATUS_AND_EVIDENCE.md#magnitude-lfm2-layer-trial).

### Choosing a route within a memory budget

Run the private selector from the source checkout in `python/`. Use the
verified stage directories and IDs above. Set each host's budget in MiB.
The selector checks the FP32 tensors, four full request histories and a
workspace of at least 512 MiB against the smaller of the supplied budget
and current capacity. The runner repeats the check before decoding. Memory
can change during execution. The budget neither reserves RAM nor limits
the process. Allow separate headroom for the OS, Torch and driver.

```sh
python -B -m unittest tests.test_magnitude_route
python -B -m distributed_runtime.magnitude_route plan --memory-mib 4096 \
  --full "$FULL" "$FULL_ID" --head "$HEAD" "$HEAD_ID"
```

`plan` verifies local packages and probes permitted devices without loading
the model or contacting a peer. A null route includes a reason. Replace
`plan` with `run` to execute the fixed workload. With no qualifying route
`run` exits with code 2. An invalid package or mismatched record fails the
command. Keep the JSON and the separate stage logs for each trial.

CPU is the default. To consider a Windows GPU, add `--allow-directml`.
Save one full-stage JSON timing per device from the benchmark above on this
same machine. Supply the two trusted files as `--timing cpu.json --timing gpu.json`.
The selector compares median elapsed times only for eligible devices with
matching package, Torch, device and workload records. With incomplete timings
or a tie, it prefers CPU when available. A local fit takes priority over a split.

For `need_ready_tail`, use synchronized clocks and a fresh `READY` file path
on each host. Start the second stage with its own budget. On a qualified
test PC, explicitly replace `cpu` with `directml` to exercise the GPU.

```sh
python -B -m distributed_runtime.magnitude_route tail --memory-mib 4096 \
  --package "$TAIL" --tail-id "$TAIL_ID" --device cpu --ready-file "$READY" \
  --root-host "$ROOT_HOST" --tail-host "$TAIL_HOST" --tail-port 31858
```

After `stage_ready`, copy the completed receipt privately to the root. Use
the same addresses, port and expected tail package ID on both hosts. Start
within five minutes. The receipt selects a single deployment generation.
It does not authenticate peers. Use only an access-controlled private link.
Start a new tail and use a new receipt for each run.

```sh
python -B -m distributed_runtime.magnitude_route run --memory-mib 4096 \
  --full "$FULL" "$FULL_ID" --head "$HEAD" "$HEAD_ID" \
  --root-host "$ROOT_HOST" --tail-host "$TAIL_HOST" --tail-port 31858 \
  --tail-id "$TAIL_ID" --ready-file "$READY" --runs 3
```

Omit `--full` and its two arguments when the root has only its head package.
A split uses the CPU for layers 0–7 and the supplied tail for layers 8–15.
A failed run ends without automatic retry or paid fallback.

### Private split chat with Agent

Use the manual 1.2B Instruct CPU packages above. Put the pinned
[tokenizer.json](https://huggingface.co/LiquidAI/LFM2.5-1.2B-Instruct/blob/b9d816ab510f9a28dca37cb182e9da8b0226e13c/tokenizer.json)
and [chat_template.jinja](https://huggingface.co/LiquidAI/LFM2.5-1.2B-Instruct/blob/b9d816ab510f9a28dca37cb182e9da8b0226e13c/chat_template.jinja)
unchanged in `TOKENIZER_DIR` on the root. The trial checks both hashes
before use. Start a fresh tail with `magnitude_route tail` as above and
transfer its receipt privately. For macOS use the locked arm64 environment
including psutil. A live memory reading and the host budget must both fit.

Set `MYCELLIOS_MAGNITUDE_CHAT_KEY` privately to a new random URL-safe
key (32 random bytes encoded as unpadded base64url). Supply it only to
the root and its authorized client. From `python/` on the root run

```sh
python -B -m unittest tests.test_magnitude_chat
python -B -m distributed_runtime.magnitude_chat --memory-mib 4096 \
  --head "$HEAD" "$HEAD_ID" --tokenizer-dir "$TOKENIZER_DIR" \
  --root-host "$ROOT_HOST" --tail-host "$TAIL_HOST" --tail-port 31858 \
  --tail-id "$TAIL_ID" --ready-file "$READY"
```

For automatic selection and recovery among paired machines, append
`--standby HOST PORT RECEIPT` once per additional tail (up to seven).
Start each tail separately with the same package and transfer each fresh
receipt privately. The root considers the primary and standbys together,
preferring the most available memory at admission. It checks receipts at
startup and again on failure. Receipts expire after five minutes, so renew
standbys for longer sessions. Recovery requires a fresh generation with
identical executor IDs. If none qualifies, the call fails. There is no
network scan or automatic enrollment. Exercise this path with
`python -B -m unittest tests.test_magnitude_route tests.test_recovery`.

Alternatively keep `--root-host` and `--tail-id` and replace the tail host,
port, ready file and standbys with `--paired-dir DIRECTORY`. Only the
operator may write that directory. Placing a `*.ready.json` file there
authorizes that endpoint. Transfer receipts over a trusted channel. At
startup and on failure the root rediscovers up to eight matching
endpoints and applies the same freshness, model and memory checks.
Remove old receipts. Never point this option at a public upload directory.

Use a dedicated self-hosted Agent instance with the API and Pi worker
in the root's loopback network namespace. Private endpoints must already
be permitted by the operator (`MCP_ALLOW_PRIVATE_ENDPOINT=true`). This
setting also permits other private connections. Keep it off on shared
services. In Agent add an OpenAI-compatible connection to
`http://127.0.0.1:31859/v1` with the same key and explicitly choose
`mycellios-magnitude-split-lfm2.5-1.2b` in a new private owner chat.
Keep local Desktop model choices separate. Use synthetic text only.
The other computer receives intermediate model states and produces token
IDs. Treat both machines and the private link as trusted with the input.

For a two-turn check, run `node --import tsx scripts/verify-magnitude-split.ts`
in the separate Agent repository's `src/agent` with the same key. One
request at a time, up to 256 output tokens and 2048 including history.
The client supplies the history on each request. The trial has no tool,
media, alternative model or Credits path. Stop the root after the test,
remove the test connection and discard the key and receipt.

### Running dense LFM2 from disk on one host

From `python/`, use a complete authenticated stage and opt in explicitly.
For example, try 1536 MiB for the pinned 350M package or 3072 MiB for
1.2B Instruct. Compare with the same command in a fresh process using a
larger budget that permits the complete resident model.

```sh
python -B -m distributed_runtime.magnitude_route plan --full "$FULL" "$FULL_ID" \
  --memory-mib 3072 --allow-disk
python -B -m distributed_runtime.magnitude_route run --full "$FULL" "$FULL_ID" \
  --memory-mib 3072 --allow-disk --runs 3
python -B -m unittest tests.test_magnitude_route tests.test_native_gguf_disk_tiering
```

For short prompts, try a smaller budget with an explicit context limit.
Use `--memory-mib 1024` for the 350M trial or the example below for 1.2B.

```sh
python -B -m distributed_runtime.magnitude_route run --full "$FULL" "$FULL_ID" \
  --memory-mib 2048 --allow-disk --disk-context-tokens 512 --runs 3
```

The optional `--disk-context-tokens` applies to both `plan` and `run` on the
paged CPU route. The default is 2048. The fixed trial needs at least 18
tokens for six inputs and twelve outputs. The engine rejects overflow
before queueing a batch. It never truncates a request to fit the budget.
A resident fit still uses its original context and admission estimate.

Check `maxContextTokens` and `reservedHistoryBytes` in the disk plan and
the stage's execution report. Shorter contexts reduce the reservation for
all four histories. Less unused history space is available to cache weights,
so compare logical reads and generation time as well as peak process RAM.
The budget guides admission and does not impose an OS memory limit.

The `run` report measures `startupToFirstTokenMs` from the beginning of
route selection to the first token of the warmup. It includes `selectionMs`,
`engineLoadMs` and the first request up to that token. It excludes Python
imports, command parsing and any work to prepare a remote tail in advance.
For startup comparisons, repeat the command in fresh processes and take
the median of that field. The `--runs` samples and their medians still
exclude the warmup and all loading. Only those warm samples rank eligible
resident devices.

Each inspection checks the full GGUF digest and parses its header on the
same open file. Use the returned document within that operation. The engine
and runner verify the package again when launching, even if planning
succeeded. The disk reader independently authenticates all tensor ranges
on its own handle. Its counters exclude the preceding inspections.

A full resident fit still wins. Otherwise the `disk-backed-cpu` route keeps
the shared embedding, final normalization and the longest fitting prefix
in RAM. The budget includes four histories, workspace, one decoded layer
and a buffer for one encoded layer. The reader checks the sealed GGUF and
verifies every requested range again, including reads ahead of execution.
One thread reads ahead. When every tensor fits in half the encoded budget,
the reader alternates between two slots within that budget. It can read
the next batch during conversion of the current one. Larger tensors use
a single slot. The CPU expands signed Q8_0 values directly into a reusable
FP32 buffer. It widens one scale per block of 32 values to FP32 and checks
both extrema for non-finite values before writing the tensor. The stage
reuses this space only after the current layer finishes. Closing the stage
or failing a read stops the reader before releasing the buffers.
A budget below the minimum yields `insufficient_disk_stage_memory`. Do not
combine disk mode with a remote peer. Keep the full package unchanged
throughout the run. It may be read repeatedly during each generation.

The private selector groups up to 32 prompt tokens per forward pass on
the paged CPU route. Each pass reads or reuses the encoded weights and
expands all paged layers. The fixed six-token prompt needs one pass before
the first output. A 65-token prompt needs three. The last chunk produces
the first token directly. Each subsequent token needs one more pass.
Cancellation is checked between chunks. Resident and split trials retain
the three-token cap. Compare time to first token separately from decode
speed, and record `prefillChunkTokens` when comparing results.

When fewer than four requests are active, the reader can reuse verified
compressed weights within the unused history reservation. Each active
request retains its full history allowance. The stage evicts batches before
accepting another request and clears the cache when the last request ends.
The first pass of a new generation on an idle stage reads the file again.
The reader checks file metadata before reusing immutable in-memory copies
and verifies the digest on each actual file read. Cached bytes do not track
edits to the file. Memory use can rise within the same admission budget.

With two read slots the reader can start a layer's first batch while the
CPU finishes the previous layer. Later batches have less time to arrive.
When possible the cache keeps those later batches together, then fills
the remaining space with first batches. It uses this arrangement only
when it holds at least as many bytes as filling the cache in read order.
The single-slot reader keeps the original order. Cache membership can
change as requests start and finish.

The execution snapshot's `disk` object reports logical streamed bytes,
layer loads and evictions, peak decoded weight bytes and time waiting for
reads and decoding. `encodedSlots` and `batchesPerPass` describe the read
schedule. `decodedBufferBytes` covers the largest temporary FP32 layer.
`streamedBytes` counts file reads for the paged layers. `cacheHitBytes`
counts the equivalent bytes served from the in-process cache. Add these
two to compare the total work with an uncached run. `cacheLimitBytes`
and `cacheBytes` are the current allowance and use. Both drop to zero
when idle. `peakCacheBytes` retains the highest usage separately from
the decoded weights in `peakRamWeightBytes`. `readWaitNs` counts time
the compute thread spends waiting for a slot, including cache copies.
`decodeNs` counts conversion time. Both accumulate across all passes,
including warmup. Windows and Linux can serve reads from the OS page cache.
These counters cannot establish physical drive traffic or exact overlap.
On Linux, `peakProcessRssBytes` reports the process high-water mark including
imports, model loading, warmup and generation. It can exceed the admission
estimate. Compare fresh processes and leave room for other applications.
Disk timings are ineligible for ranking resident CPU and DirectML routes.

## Agent source and releases

Develop Micos, Agent web, API, worker and Desktop in
[Mycellios/agent](https://github.com/Mycellios/agent). Add a new release note
for visible changes. Agent CI verifies a pinned snapshot of Engine inputs and
builds the app. Engine owns the shared contracts, so land contract changes
here first and keep them compatible with the previous app during rollout.

After an Agent pull request has passed CI and merged, use its **full main
commit SHA** in a clean Engine checkout on a new branch.

```bash
node scripts/agent-source.mjs --sync <agent-main-sha>
git diff --cached --stat
node --test scripts/agent-source.test.mjs
```

Review and commit the staged changes. Sync verifies the commit belongs to
Agent main and advances `config/agent-source.json` and the sealed application
tree in `config/agent-release.json`. It imports new note fragments once,
preserves waiting notes and refreshes the landing artwork and public files.
The existing raw URLs under `src/agent` serve the changelog, self-host setup
files and the native runtime withdrawal list to installed clients.

For product builds and cross-repository tests use a **disposable, clean clone**
of the committed Engine candidate. The preparation step refuses to overwrite
existing files. Run it once, before installing dependencies.

```bash
node scripts/agent-source.mjs --prepare
npm ci --ignore-scripts
npm ci --prefix src/agent --ignore-scripts
npm --prefix src/agent run db:generate
node scripts/agent-source.mjs --verify
node --test scripts/ci-fast-delivery.test.mjs
npm run verify:component-boundaries
```

Preparation fetches the pinned revision from the public Agent repository
into temporary Git storage. It verifies files and executable bits, applies
the released changelog and two Desktop version fields, and checks the complete
tree against the release record. The workspace is ignored by Engine Git.
Make application edits in the Agent repository. Use a fresh clone for each
new candidate. CI compares both assembled trees to select affected checks,
including migrations against the preceding Agent commit. The release bot
seals the generated version and changelog. Source downloads contain both
projects, their lockfiles, licenses and notices for that exact release.
The two Linux publishers use GNU tar and gzip to append the sealed app and
preserve the release commit for `git get-tar-commit-id` after decompression.

For a branch started before the split, port its application changes to Agent
first, then import the merged revision here. Keep Engine changes on the
original branch and review the combined diff against current main.
Release and rollback follow the [coordinated product procedure](../specs/coordinated-product-release/spec.md).
An app rollback goes through a revert in Agent and a new reviewed import.
Keep the last verified hosted images and installer receipts available during promotion.

## Model readiness diagnostics

The network panel's Models screen presents each requested model's readiness and
next step above its existing capacity, activation incident and progress disclosure.
`landing/src/model-readiness.tsx` only presents `RequestedModelCapacity`; the
coordinator remains the owner of placement, readiness and bounded recovery.
An active status, missing GPU capacity and an incident are not interchangeable:
CPU host-memory placement can still be preparing with insufficient advertised VRAM.
Use the canonical incident title/remedy instead of classifying error text again.

Agent Settings > Models exposes one public network-status link under Mycellios.
It opens a separate tab, preserving the current conversation and drafts. Operator
model controls remain subject to the panel's existing access policy. This does
not create another diagnostic API, run inference from a settings read, or certify
a route between physical computers. Validate the summary with
`landing/src/model-readiness.test.tsx`, the existing model-catalog and incident
tests, and Agent's provider/catalog tests. Real two-host evidence remains governed
by `TWO_HOST_QUICKSTART.md` and `STATUS_AND_EVIDENCE.md`.

## Private MCP connections through Tailscale

The optional Tailscale connection lives in Agent's existing Conexiones surface.
Users save a personal or company tailnet, explicitly select authorized Micos,
then choose that network when configuring a remote MCP. Existing MCP assignment
and tool restrictions still apply. Company networks first need a Space admin's
enabled policy for the exact MagicDNS suffix; each member enrolls their own
device. A known company network cannot be connected as personal to bypass policy.

The isolated gateway is `src/agent/infra/tailscale/gateway.mjs`, with an optional
Docker recipe and Compose overlay beside it. It uses the public Tailscale device
login flow. Grok Bot uses the separate, public
[Tailscale OAuth Apps flow](https://tailscale.com/blog/oauth-apps-ga). This release
has no registered Mycellios OAuth App and does not implement that consent flow
or automatically apply app-specific device posture. No Tailscale admin API token
is required by this device-login implementation.

For a deployment, build the gateway from the `src/agent` context and attach the
optional Compose service to the same private Docker network as API and worker.
Set `TAILSCALE_GATEWAY_URL=http://tailscale-gateway:8095` and a new private random
`TAILSCALE_GATEWAY_KEY` of at least 32 characters on API, worker and the gateway.
Store the key in the deployment's secret manager. Expose no gateway or proxy
ports to the public host. Persist `/state` on a private volume: it holds device
identity keys and must not enter logs, source control or public backups. Run one
gateway owner for this volume; do not share live state between replicas.
The container has no TUN device, host networking, Docker socket or extra Linux
capabilities. It does not change the user's installed Tailscale client.

Apply the additive Agent database migration before starting the new API/worker.
Leave `MCP_ALLOW_PRIVATE_ENDPOINT` unchanged. Without gateway configuration the
feature is unavailable and ordinary MCPs retain their existing execution path.
In Tailscale's DNS page find the `tail....ts.net` suffix. Add it in Conexiones,
connect, follow the official sign-in link and approve the device if the tailnet
requires it. The gateway checks the actual enrolled suffix against the requested
one. Then add `https://server.tail....ts.net/mcp` and choose this network.

Only full MagicDNS hosts within that tailnet are admitted. IP literals, arbitrary
DNS names, subnet routes, cross-tailnet routing and redirects are deliberately
refused. The private MCP origin is bound to the saved server. When an MCP uses a
different private OAuth issuer, explicitly add that origin in its advanced
settings; public OAuth issuers retain the existing public-only SSRF protection.
Tailnet ACLs and service authentication still apply independently of Mycellios.
The login device has the consenting Tailscale user's access; this candidate does
not configure Grok-specific posture attributes or promise automatic least-
privilege Tailscale ACLs. Narrow those rules in the tailnet admin console.

Disconnect refuses new requests before attempting logout; a gateway failure
leaves admission disabled and cleanup retryable. Running requests revalidate
network access every two seconds; known devices are checked for policy/member
revocation every fifteen seconds. An uncertain MCP call is never replayed by
the gateway. Revoking a Mico does not remove another Mico's independent grant.

Run focused Tailscale/MCP tests through the shared scheduler. The standalone
`src/agent/scripts/verify-tailscale-db.ts` uses an isolated loopback PostgreSQL
cluster to test the actual migration and RLS. `verify-tailscale-ui.mjs` checks
the real components with synthetic RPCs at desktop/mobile widths. Real device
enrollment, a private MCP call and a second-account denial remain separate live
acceptance checks. Publishing a gateway image, migrating production and releasing
the web/Desktop UI follow the normal release policy and are not performed by
these checks.

The focused `tailscale-gateway.yml` workflow builds the exact Linux image, obtains
an official Tailscale device-login URL and then creates a disposable network with
two real userspace Tailscale clients and Headscale 0.29.6. Its MCP fixture has only
loopback ingress through Tailscale Serve. `verify-tailscale-live.ts` uses isolated
PostgreSQL and the actual Mico connector to check access, independent network/MCP/
tool grants, owner/Space isolation and cached-session/company-policy revocation.
The private server counts upstream requests so denials cannot pass by returning
an error after contacting it. The receipt distinguishes real encrypted transport
from Tailscale SaaS consent and from a full LLM-driven Mico run. Never point these
fixtures at production. Image checksums and the source revision accompany the
uploaded gateway artifact; publication still needs its own health and rollback.

## Proportional remote delivery

Remote CI is the primary validation route. Local checks provide optional early
feedback; a local dependency installation or RAM queue must not block uploading
an authorized working branch. Keep branches small, based on current main, and
integrate frequently. Commit/push, merge and deployment retain their existing
authorization and branch protections.

`CI summary` in `.github/workflows/ci.yml` runs on pull requests, main pushes and
merge groups. `scripts/ci-proportional.mjs` compares the actual candidate with its
event base, installs only affected npm dependency graphs, checks types and runs
related tests. Documentation-only edits do not install application dependencies.
The revision-bound receipt records checks and omissions. Related tests may find
no coverage; this is not a substitute for focused acceptance tests for auth,
payments, database migrations, native hardware or release behavior.
Python/C/C++/Rust edits require a dedicated focused validation job; the generic
JavaScript/TypeScript gate fails rather than claiming those changes were checked.

On a push to main, `scripts/ci-reuse-pr-validation.mjs` first checks whether the commit
is the squash of exactly one merged same-repository pull request whose head has the
identical file tree and whose latest `CI summary` run succeeded. If so, the receipt
records that reuse and the validation is not repeated; any doubt (different tree,
no, running or failed run, several pull requests) runs the complete validation as before.
Release builds, Jarvis restore, QA and health checks are never reused.

Full suites remain paused. The existing release route must build the exact
integrated revision, retain an identifiable artifact and rollback, and verify
production health. Reuse a verified artifact when that release route supports it;
never describe a validation-only check as a build or deployment. Existing paused
workflows are not reactivated by this change.

On Windows, any checks actually run locally still use `compilar.ps1`. Remote
offload uses its `-Remote` route; hosted CI jobs run directly on their runner.
Avoid repeating the same successful check locally and remotely without a source
change or a platform-specific reason.

## Verify an Agent release with Desktop connected

Use a coordinated Nucleus promotion with Agent handoff enabled. Record the
serving and candidate revisions and the immutable image digest. Verify that the
source API, web and worker are stable, the candidate passed CI, and Nucleus can
boot both revisions on the restored copy. Keep the previous release and its
rollback evidence available.

For a continuity acceptance release, coordinate the window before merging. The
push to main starts automatic admission, so verify the handoff setting for the
Agent target and have the paired Desktop and health probes ready before Nucleus
can begin promotion. Bind all observations to the same release revision and
record the broker's drain start and switch times. An ordinary deployment or a
reconnected Desktop after the switch provides no evidence of stream continuity.

When rehearsing on CI, match the production Agent route's Nginx read timeout
and response buffering at both the ingress and the front. A shorter proxy
timeout can end a quiet stream before the broker has drained and invalidate
the continuity result.

Use an authorized test account and a paired Desktop. Start a harmless Desktop
operation whose response is still streaming when the handoff begins. Observe
the operation through completion, then start a second operation after the
switch. Record the result of each call and the times the relay drained and
switched. Verify the public `/agent/ready` revision and the final Nucleus
deployment receipt. Keep request contents and credentials out of the evidence.

A retryable `desktop_updating` during the move can be expected for new work.
Treat a lost or duplicate result, terminal error, or public health failure as a
failed acceptance. Use the Nucleus rollback for the release if needed and
confirm the served revision and health after recovery. If no Desktop operation
spans the switch, record the deployment and continuity acceptance separately.

## Overlapping coordinators during a release

A start-first release runs the candidate coordinator beside the old one on the same
PostgreSQL database for a short overlap: candidate `/ready` returns 200, the ingress
switches, the old instance drains, then it receives SIGTERM.

- **Owner SQL.** The migration owner applies `coordinatorInstancesSchemaSql` and
  `coordinatorInstancesAccessSql(<runtime role>)` from
  `src/storage/coordinator-instances.ts` (additive: a heartbeat table and two job
  owner columns). Without them the coordinator behaves as a single instance and
  `/ready` reports `overlapSafe: false`; use a stop-first release in that case.
- **Leadership.** One process per schema holds a session-level advisory lock and runs
  singleton work. Followers retry every 3 seconds and take over after the leader
  exits; the takeover performs the restart recovery the old leader no longer can.
- **Fenced recovery.** Each boot heartbeats every 5 seconds. The leader fails only
  jobs of boots that stopped or have not heartbeated for
  `MYCELLIOS_COORDINATOR_INSTANCE_STALE_MS` (30 s), with the same
  `coordinator_restarted` code and zero-token usage settlement as a restart.
- **Drain.** Send `SIGUSR2`, or `POST /drain` (optionally `?wait=1`) to the private
  listener enabled by `MYCELLIOS_COORDINATOR_CONTROL_PORT` (host
  `MYCELLIOS_COORDINATOR_CONTROL_HOST`, default loopback) with
  `Authorization: Bearer` and `MYCELLIOS_COORDINATOR_CONTROL_TOKEN(_FILE)`. `/ready`
  turns 503 at once and its `drain` field reports the remaining work; new requests get
  503 `coordinator_draining` with `Connection: close`; in-flight jobs finish within
  `MYCELLIOS_COORDINATOR_DRAIN_TIMEOUT_MS` (120 s); idle workers and browsers are
  asked to reconnect (close code 1012) and the rest follow when their work ends or the
  cap is reached. `/health` keeps answering with `revision`.
- `MYCELLIOS_COORDINATOR_INSTANCE_ID` names the slot (default: the host name).

## Private local Apps preview

Apps is a Shell overlay, preserving the selected chat and composer. Video Studio
v1 uses `src/agent/apps/desktop/assets/apps/video-studio/app.json`; its definition
is validated by the Apps standard CLI. The fixed native driver requires existing
Mycellios/Space/PC consent, Codex signed in on this PC for script assistance,
an installed Spanish Windows speech voice, and FFmpeg/FFprobe on PATH. Projects
and media stay in the ordinary Desktop profile under `apps/video-studio`, scoped
by a hash of server/account/Space. No separate login, migrations or server worker.

Run these from `src/agent` through `compilar.ps1`:

- `node node_modules/vitest/vitest.mjs run apps/desktop/src/apps-studio-runtime.test.ts apps/web/src/pages/shell-overlay.test.ts --maxWorkers 1 --no-file-parallelism`
- `node --import tsx scripts/apps/validate.ts apps/desktop/assets/apps/video-studio/app.json`
- `node --import tsx scripts/verify-apps-studio-ui.mjs` tests a fresh synthetic
  owner through the real UI, Windows speech, FFmpeg, reload and a narrow viewport.
  Add `--codex` to consume the existing local provider session for a real script.
  Synthetic review is test evidence, never a human artistic or commercial approval.
- `node scripts/apps/build-local-preview.mjs` builds only the added surface/driver.
- `node scripts/apps/prepare-local-install.mjs` prepares a private package overlay
  preserving all other packaged bytes and the current local renderer. It checks
  the installed archive has not changed; unknown layouts are rejected. Inspect
  its receipt, exit Desktop normally after checking for active work, then run
  `node scripts/apps/prepare-local-install.mjs --apply` and reopen Desktop.
  The apply step verifies both original hashes and keeps recovery copies.

The local preview adapter is a development delivery tool; normal releases use the
Shell/preload/main integration. It does not publish a package, push Git or touch
production. Cloud execution, public listing, votes, shared projects, generated
illustrations, music and social publishing are not connected in this first version.

## Apps authoring standard

The [Apps v1 standard](../specs/apps-standard/spec.md) defines immutable bundles,
typed screens/workflows, current-session ownership, scoped project persistence,
local/Cloud admission, quotes and recovery requirements. Start with the
[authoring guide](https://github.com/Mycellios/agent/blob/main/src/agent/skills/create-mycellios-app/references/guide.md)
and [builder skill](https://github.com/Mycellios/agent/blob/main/src/agent/skills/create-mycellios-app/SKILL.md).
Copy the entire template folder, not only its JSON manifest.

From `src/agent`, run `npm run apps:validate -- <bundle/app.json> --json` or add
`--previous <old/app.json>` for immutable-version checks. `--schema` prints the
structural JSON Schema; graph/type/path/hash checks need the complete validator.
On the maintainer's Windows PC these commands and affected tests use `compilar.ps1`.
Focused tests are `packages/contracts/src/app-validation.test.ts` and
`packages/contracts/src/app-bundle.test.ts`; incremental typechecks cover
the Apps contracts, public exports, CLI and its tests via `scripts/apps/tsconfig.json`.

This is an authoring/validation foundation. It does not add the Apps sidebar,
catalog, project database, renderer, runtime handlers, charges or publication.
CLI success explicitly leaves runtime qualification, authorization and
publication NOT RUN. Do not activate paused full CI for definition-only work.

## Marketing and public Stats

The public `/dashboard` and `/stats` entries render `StatsDashboard` from the
coordinator's public snapshot and persisted history. Explicit console links retain
`/dashboard?view=overview`, `?view=nodes`, and the other existing operational views.
`MarketingHeader` is shared by the landing, Earn, Pricing and Compare.
Create and token Data are retired; their old URLs redirect to the landing and Stats.
Rewards and Treasury/Treasure bookmarks redirect to `/earn`, which explains the difference between Credits and proposed Spore rewards.

The shared navbar lifts its links and reveals an underline on hover or keyboard
focus. FAQ disclosures share one native name group, so opening a question closes
the previous one. The shared UI kit animates the real answer height, opacity and
chevron, with motion disabled for reduced-motion preferences. The same production
disclosures appear in Storybook's ExclusiveAccordion story.

Stats uses `https://www.mycellios.com/stats` as its canonical URL and sitemap entry.
This route ships with the landing, so publishing does not depend on activating a
new DNS record. The navbar's `/dashboard` link opens the same public Stats UI.
Preview the future subdomain at `http://stats.localhost:4174/`. The exact
`stats.mycellios.com` host selects its own document in the coordinator and client
router; it retains the `/stats` canonical until a verified domain migration.

Production ingress is Cloudflare Tunnel, not Caddy. On 2026-11-02, the existing
`mycellios.com` and `www.mycellios.com` published applications used tunnel
`575f0de0-6771-4ce2-b2f4-11f09da85b2e` on `nc-hz-control-01` with service
`http://10.48.0.6:18080` and default origin settings. The unapplied
`deploy/stats-tunnel-route.example.json` describes an additional published
application for that same service, preserving Host. Recheck these observations
before changing ingress; never replace the tunnel's existing applications.

Activate the alias only after the integrated release serves `stats/index.html`:
verify the origin using `Host: stats.mycellios.com`, then add the published
application and its proxied DNS record in Cloudflare. Verify public DNS, TLS,
the Stats document, its hashed assets and same-origin public snapshot/history
endpoints. Compare `/health` with the intended release and recheck the main site.
Do not point DNS at the old release: its root would display the previous landing.
Moving the canonical to the subdomain requires a subsequent verified migration
of metadata, sitemap and redirects. No DNS or tunnel change is part of a local build.

The GPU calculator has two primary choices: GPU model and daily hours. It shows
daily hours × 30 days × an hourly rate, assuming every selected hour is rented.
The dated default prices are Salad's published Lowest rental tier, with a linked
source and an optional USD rate override in the details. The GPU selector only
lists models with a published reference. These are rental-value references, not Mycellios contributor
remuneration, demand forecasts or net profit. They exclude electricity and fees.
GPU choices do not establish runtime compatibility. Calculators create no charge,
subscription, token conversion or payout. Token, staking and payout marketing
keeps the existing availability wording. Operational billing gates are unchanged.

The Agent pricing page separates the free app from paid AI usage. Its
one-time top-up examples mirror the amounts accepted by WalletTopups.
Selecting an example does not start a purchase or set an account balance.
The estimator polls the anonymous `/public/v1/models` catalog while visible. The
coordinator caches the public projection for 15 seconds. Chat prices are in
Credits per token, plus any per-request fee, with applicable fees already
included. An empty or failed catalog must never imply free inference.
The monthly comparison reprices fixed text samples across the available
models. These are single local CPU runs with Qwen3-0.6B-Q8_0 (2026-12-22),
not production receipts or measurements of each selected model. To reproduce,
copy `scripts/measure-pricing.mjs` into a disposable npm folder with
`node-llama-cpp@3.22.4` and the pinned model described in that script.
Run it with Node and review the responses and token counts before updating
`pricing-estimate.ts` and the example date. No paid requests are made.

Comparisons contain
original copy and primary product sources with a review date.

Globe pins require an announced, mappable city. Unknown regions remain in the
ledger without a fabricated geographic position. No peer arcs are inferred from
the order of workers. The lower landing's decoration uses one shared graph across
contribution, questions and the closing scene; topology tests cover resizing and
expanded answers. Its complete content and animation load before that chapter
enters the viewport, preserving the existing home bundle limit.

## Public status page

`.github/workflows/public-status.yml` runs `scripts/public-status.mjs` every five
minutes, which GitHub may delay, on a GitHub-hosted runner. It probes public
endpoints only, without credentials or an account: `/`, `/agent/`, Agent's
`/agent/api/v1/status` (`ok` or `degraded` from the `/ready` database probe and
nothing else), the sessionless `/agent/api/auth/get-session`, the `status` field of
the coordinator's `/health` and the stable download routes, with the release
verifier's ranged check. Two failed probes in a row mark a service degraded, four
mark it down. Each run reads the published `status.json` as its previous state,
keeps 90 days of hourly summaries and deploys `index.html`, `status.json` and
`feed.atom` to GitHub Pages without a commit. The page shows no traffic, account
or usage figures.

Incidents and maintenance are issues with the `status` label (plus `maintenance`
for planned work) opened by a maintainer. Maintainer comments are their updates,
and closing the issue resolves it; an issue closed as not planned leaves the page.
Deploys start once the owner publishes Pages from GitHub Actions and, if wanted,
points `status.mycellios.com` at it. Until then scheduled runs stop after the
Pages check with a warning, and a manual run builds the page as an artifact. A
manual run with `reset_history` starts a new history. Check changes with
`node --test scripts/public-status.test.mjs scripts/ci-fast-delivery.test.mjs`.

## Fedora Desktop RPM

`npm run desktop:package:rpm` creates
`build/desktop-rpm/Mycellios-Desktop-0.3.9-2-fedora-x86_64.rpm`, its SHA-256 and
provenance JSON. Build on Linux x86_64 with `rpm-build`, `binutils`, `tar`,
`gzip` and `zstd`. Install the result with `sudo dnf install ./<artifact>.rpm`.
Build output and cached downloads are ignored by Git.

`config/desktop-fedora-release.json` pins the published Desktop DEB and complete
source archive. The Desktop source supplement identifies its baseline main
revision separately from the bundled runtime version; do not rebuild the older
runtime in main and substitute it for the published payload. RPM revision 1
retains the original application ASAR. Revision 2 backports Linux native window
frames and an explicit packaged window icon through `scripts/adapt-desktop-linux.mjs`.
The adapter rejects unexpected bundle anchors and verifies every other ASAR file,
native-module unpack flag and executable mode. Existing 192px and 512px brand
assets are installed in indexed hicolor directories; the original 1024px directory
is not indexed by Fedora's theme. The runtime archive, licenses and account logic
remain byte-identical. Provenance records both ASAR hashes and the changed entry;
the adapter source is included under `/usr/share/doc/mycellios-desktop`.
Revision 2 uses a separate RPM filename and never overwrites the preview asset.

`deploy/linux/install-desktop-runtime.sh` verifies the bundled payload's hash
and package identity, then extracts its `/opt/mycellios` tree as data without
dpkg. The native node installer still owns service registration and enrollment.
Installing or removing Desktop never starts, enrolls, removes or replaces a
contribution node. An existing identity or incomplete installation is preserved.
Contribution setup requires the normal signed-in account action and polkit.
Fedora uses Chromium's user-namespace sandbox; the package does not disable it.

Run `npx vitest run tests/desktop-rpm.test.ts tests/desktop-runtime-fedora.test.ts tests/desktop-linux-window.test.ts`.
RPM tests use the real RPM tools; enrollment-helper tests use Bubblewrap user
namespaces with temporary `/etc` and `/opt`, synthetic payloads and no network.
Missing platform tools or unavailable user namespaces produce explicit skips.
Interactive sign-in and real network enrollment require separate user testing.

Installed RPM, DEB and macOS builds check the same desktop download catalog as
Windows, using the `fedora` entry, the `linux-x64` package that owns the running
executable, or the macOS disk image that matches the running architecture.
Verification (exact version, file name, size, SHA-256) happens before the panel
offers anything, and installation remains the owner's action: the app opens the
verified package with the system installer — or mounts the verified image — and
asks for a restart after it finishes. Publish Linux packages with
`desktop:publish:linux`, adding `--deb` and `--macos` for those artifacts. Keep that boundary; do not add a package-manager call, elevation or
unattended install to the app. An AppImage or unpackaged build must keep receiving
no offer. The website mirror publishes the RPM and its `fedora` entry together.
New Desktop clients can also discover the integrated qualified GitHub release
before mirror promotion finishes.

The separate `/downloads/desktop` page is built from
`landing/src/DesktopDownloads.tsx` with `node scripts/build-desktop-downloads.mjs`
into `build/desktop-downloads/web`. Preserve the EXE/DEB catalog and existing
immutable files when publishing this static surface. The Fedora card reads the
optional `fedora` entry from the `macos-all` catalog. Publish the verified
`*.rpm.catalog.json` entry emitted by the RPM builder alongside the RPM and its
source archive. The page reads the current entry on load. Keep the legacy package
arrays and default catalog compatible with earlier desktop clients.
Run `npx vitest run landing/src/desktop-downloads.test.tsx` and
`npm run landing:typecheck` when changing this page.

## Shared interface kit and Storybook

The default homepage leads with an Agent product hero. Its latest art direction
follows the supplied light paper composition: a large title, compact app window,
computing islands linked by mycelium and a three-item benefit strip. The earlier
`https://x.ai/bot` reference informed the product-demo structure. `AgentProductHero` owns the opening;
`AgentHeroDemo` recreates the published Agent's paper/stone workspace, Mico
avatars, conversation, permissions, composer and previews. Its examples are
synthetic: no account, model, file or tool API is called. The actual app remains
at `/agent`, and the download actions use `/downloads/desktop`.

A separate GSAP module animates the entrance, message typing, permission example
and result. Visitors can switch Micos, search the example roster, open a local
preview, pause and replay. Offscreen playback pauses; reduced motion shows the
completed example immediately. Lifecycle cleanup removes owned timelines and
observers. The production UI kit owns the scoped marketing and demo controls. The decorative
living network uses a transparent, reference-guided image_gen asset with native
CSS breathing and spores. GSAP drives light impulses along six paths registered
to the artwork; path geometry is sampled once, then interpolated per frame. The
image and signals share a breathing layer so they stay aligned. Background layers
do not react to mouse movement or clicks; artwork and spores have no pointer
parallax. The scene runs
independently after the app sequence, shares the Pause animations control and
removes its ticker subscription while paused, offscreen or hidden. Reduced motion
keeps a static illustration. Cleanup removes owned observers, listeners and
transforms. Asset, prompt and provenance live in
`landing/public/assets/agent-demo/living-network-v1.json`.

The product story continues with three selectable synthetic workflows: planning,
research and writing. Each shows a request, attached context, a permission and a
draft. `AgentUseCasesEntry` defers that chunk near the viewport and retains a
usable Agent link if loading fails. The shared controls support keyboard selection;
the draft updates without moving focus. A sampled SVG filament carries a
GSAP-smoothed scroll impulse from the hero environment through these examples to
the network chapter. It does not pin or move the original network illustration.
The hero Mico greets pointer, keyboard and click input. These effects share global Pause/Play, respect
reduced motion and clean up their timelines, listeners and observers. The example
drafts and decorative traffic are authored illustrations, never live execution.

The homepage closes after the FAQ with "Grow your first Mico": the existing Mico,
converging mycelium and one Agent entry action on the same continuous paper canvas.
Upper filaments reach into the space below the FAQ. Its text, avatar and link are
available independently of the decorative chunk. The SVG/GSAP scene loads near the
viewport; when the emblem is visible, paths light progressively and the Mico wakes.
The network remains lit with traveling signals while the section is visible and
re-arms after a complete exit. A local Pause/Play control complements global pause.
Its owned ticker stops offscreen, hidden or paused. Reduced motion keeps a complete
static scene; cleanup reverts styles and removes observers/listeners. The legacy
forest opening keeps its original ending.

The lower contribution, FAQ, closing and footer share one rooted backdrop. Its
decorative chunk starts loading near the contribution section. Layout-aware roots
stay in the outer gutters, widen beside the FAQ and cross only the whitespace
between sections; their ends join the closing's filaments. A ResizeObserver
updates geometry when the viewport or open answers change. Traveling signals share
the page-wide and local mycelium pause controls, stop offscreen/hidden, and become
static for reduced motion. The closing artwork and its control are portalled into
the closing section while the background covers the whole lower group.

The unchanged 350 KB homepage JS budget counts both the motion entry and its
shared GSAP dependency. Avatar provenance lives in
`landing/public/assets/agent-demo/provenance.json`.

The previous forest concept is preserved at `/?intro=forest` and the paused
`/forest-loader-preview.html` (`npm run landing:dev`), with its original network
opening. It is no longer a gate before the new homepage. Only the current
orientation's versioned pair is requested (841,196 bytes for landscape or
673,570 for portrait). Its image_gen prompts and derivatives remain recorded in
`landing/public/assets/loading/provenance.json`. Route readiness, Skip intro,
Escape, reduced motion and chunk/image failure fallbacks remain supported.

Verify with the focused forest lifecycle, living-network model/clock and landing SEO tests,
`npm run landing:typecheck`, `npm run verify:ui-kit`, `npm run storybook:build`
and `npm run landing:build`.

The landing lives in `landing/src/rebrand/ReferenceLanding.tsx`. Its network
chapter retains the shared Agent controls and authored computing-fabric WebP. `NetworkPrint` applies an event-driven WebGL print effect;
the image stays available when WebGL is unavailable and for reduced motion.
The artwork remains centered in normal document flow as the page scrolls; the
network chapter follows underneath without sticky overlap, panning or scaling.
The mushroom illustration is the default, without comparison controls, including
on previously shared `/?compare=mushrooms&art=fruiting` links. `/?art=fabric`
restores the exact original asset. The renderer and layout are shared; Storybook
keeps the original illustration in `Screens/Landing/OriginalArtwork`.
The header exposes Agent, Create and Earn, with Live network, Docs and the Token
links (Staking, Treasure and Data) grouped in a single Explore disclosure.
Login remains available on desktop and in the responsive menu; social links
live in the footer.
A primary Download action opens `/downloads/desktop` and remains visible beside
the mobile menu toggle. The header respects display cutouts and the mobile menu
uses the small viewport height. Docs remains linked from the page and footer. The Token group
uses the existing SPORE routes and shared disclosure primitive; other surfaces retain
their original labels. `Screens/Landing/Navigation` renders the production header.
Its scene is conceptual. The expanded Agent example includes local attachment
fixtures, not real user files or completed actions. Production and the
`Screens/Landing` Storybook story import the same components. Real conversations
open the published Agent app. Reference-specific layout uses `mycellios-reference`
over the existing marketing base and does not repaint the panel or studios.

The hero has one action, How it works, which scrolls to `#network`. That chapter
contains the API endpoint and links to the key manager in the Agent account
(`/agent/app?settings=api-keys`; old `/account` links redirect to the matching Agent API keys, subscription or usage section). Computer/browser contribution choices appear only under
`#contribute`. Desktop download links share `/downloads/desktop`. The
Agent illustration has one outbound handoff in its composer; its other controls
stay within the example instead of opening the app under unrelated labels.

Previous versions remain available: `/?landing=assemblage` shows the discarded
composition, `/?landing=rooted` restores RootedLanding,
`/?landing=saved` shows ModernLanding, and `/?landing=previous` shows the earlier
complete landing, with optional `&hero=dark`. Their TSX and CSS are preserved.
Only the last variant preloads the large WebGL mushroom chunk.

Reusable web UI lives in `landing/src/ui`. Production pages and Storybook import
the same modules. The dashboard, landing, account, studios and browser worker
use its Button, Link, Input, Select, Textarea, labels, forms, headings, cards,
dialogs and table elements. Repeated page titles, metrics, disclosure panels,
selectors, sidebar and pagination also live there.
Spacious marketing actions use the kit's `xl` size (52px, or a scoped
`--ui-control-xl-height`); the existing compact app sizes are unchanged.

```bash
npm run storybook
npm run verify:ui-kit
npm run storybook:build
```

The catalog opens at `http://127.0.0.1:6006`. Configuration is under
`landing/.storybook`; build output is ignored under `storybook-static`.
The theme toolbar selects the production light or dark theme. Stories cover
button variants and sizes, native form semantics, loading, disabled and error
states, tables, disclosures, dialogs and sidebar alignment in both widths.
The default Agent design uses `landing/src/ui/agent-style.css`, matching the
Mycellios Agent fork's Geist Variable and compact controls. The light palette uses
Agent's paper `#f8f5f0`, pale stone cards `#f1eee8`, a warmer sidebar `#eee9e2`,
and low-saturation deep moss actions. Dark mode keeps its neutral gray palette.
Ordinary icons have no decorative plates. Text fields use a warm muted fill at
36px, search wrappers a single 40px frame, and selectors a pale paper fill at 32px.
Segmented controls use a stone track with a raised paper selection; hover and
selected states have separate tokens. Shared token changes also apply in Storybook.
`agent-components.css` maps production surfaces, tables, fields, menus, icons
and interaction states to those semantic tokens. Its scoped compatibility reset
removes legacy per-page paint; add component roles there instead of adding color
overrides to individual pages. Status text uses the card surface to retain
readable contrast in both themes.
Agent uses 12px card corners, 1px edges, 16px insets and 20px between panel
sections (14px/16px on mobile). Motion follows the reference: 100ms popup entry,
150ms controls/disclosures and 220ms page entry. Native disclosures interpolate
their content height where supported; other browsers keep native toggling.
Reduced motion disables these effects. Pointer focus has no extra frame;
keyboard focus keeps a rounded, thin indicator. Inputs keep their border focus
without an exterior ring.
The font is served locally under `assets/fonts` with its SIL Open Font License.
The previous design remains intact: `?design=classic` selects it and
`?design=agent` returns to Agent. An explicit selection persists across navigation.
Storybook exposes the same profiles through its Design toolbar. The classic dark
palette remains in `landing/src/ui/dark-theme.css` with its separate light scope.
All themes and decorative artwork use flat fills. `verify:ui-kit` rejects CSS,
SVG and canvas gradient definitions in production web sources.
Stories use the production viewport wrapper. Full shells such as Sidebar set
`parameters.ownsThemeRoot` and consume the toolbar theme themselves, avoiding
nested light/dark roots that override each other's backgrounds and text.
Operation stories render the real node, model, task, log, benchmark, API and
billing panels with local fixtures. Benchmarks and billing accept optional read
loaders so their stories do not query private services or require credentials.
The history story renders the production report with local samples so chart
lines, legends and tables can be checked without waiting for live telemetry.

Add new reusable controls to the kit and add stories importing those exports.
Do not implement controls inside stories or add native controls directly to
pages. `verify:ui-kit` rejects native control, typography and table bypasses;
CI also builds Storybook. Keep page-specific layout classes while centralizing
control geometry in `landing/src/ui/ui.css`. Keyboard focus and native browser
validation remain part of the component contract.

## Prerequisites

- Node.js 24 or newer
- npm 10 (the exact version is pinned in `package.json`)
- Python 3.12 and the runtime dependencies needed by the selected executor

## Install and verify

```bash
npm run doctor
npm ci
npm run check
npm run build
```

If another npm major is installed, `npx --yes npm@10.9.8 run doctor` runs the
pinned tool without changing the global installation. Use the same prefix for
the other npm commands.

Use focused commands while iterating:

```bash
npm test -- --run tests/<area>.test.ts
python -u scripts/run-python-tests.py
npm run verify:architecture
npm run verify:component-boundaries
npm run verify:bundle
```

`npm run doctor -- --json` provides machine-readable diagnostics for setup
scripts and support requests. Python 3.12 is required for full runtime work; a
missing Python interpreter is reported as a partial control-plane setup rather
than a successful full-runtime setup. Discovery checks `MYCELLIOS_PYTHON`, the
prepared runtime (including Windows `Scripts/python.exe`), and system/managed
interpreters. An incompatible Python earlier on PATH does not hide a prepared
Python 3.12 runtime.

Physical tests are opt-in and must not be presented as passed when skipped:

```bash
npm run test:physical-launcher
npm run test:physical-external-cell
npm run test:physical-recovery
npm run test:physical-gpu-cell
```

The Python runner fails on every failure or import error, including without
`--strict`; that flag remains accepted for existing callers. Skips are reported
separately. The small FP32 CPU cell fixtures compare each coordinate against its
token's activation scale with a fixed `32 * float32.eps` budget. Independent
FP64 reference measurements showed reduction-order roundoff in both dense and
sharded paths. This fixture budget is not a GPU accuracy claim; exact cache,
fork, promotion and alias checks remain in place, with separate corruption
rejection tests for the numerical helper.

The two cache/fork regression fixtures use fan-in-scaled projection matrices.
Unit-variance random matrices amplified rounding across repeated decode steps
enough to exceed the budget on a hosted CI CPU. Scaling the fixture inputs keeps
the same seeds, dimensions, state transitions and fixed acceptance budget; it
does not change runtime arithmetic or certify arbitrary ill-conditioned weights.

On Windows, point tools at the prepared runtime when Python is not installed
system-wide:

```powershell
$env:MYCELLIOS_PYTHON = (Resolve-Path runtime/distribution-venv/python.exe).Path
npm test -- --maxWorkers=1
& $env:MYCELLIOS_PYTHON -u scripts/run-python-tests.py --strict
npm run dev:e2e:distributed -- --runtime runtime/distribution-venv --timeout 120
```

The development gate needs its selected model in the Hugging Face cache. A
local validation used `hmellor/tiny-random-LlamaForCausalLM` at revision
`9408c553e5c189a7dcdc5a5dbd2feb476b061759`. Prepare the snapshot in the gate's
cache before an offline run. Random tiny-model output validates routing and
cleanup, not answer quality or physical multi-host performance.

Set `MYCELLIOS_DEV_E2E_HF_HOME` to an explicitly prepared Hugging Face cache when
validating an isolated checkout. Relative paths resolve from that checkout.
Copied snapshot symlinks must still resolve to blobs inside the same model
repository, or be materialized as regular files. Cross-repository links are
rejected by the checkpoint containment guard. `MYCELLIOS_DEV_E2E_DEBUG=1` enables
coordinator diagnostics for investigating preparation and worker disconnects.
Keep native runs, builds and the full test suite sequential on memory-constrained
machines; the example's `--maxWorkers=1` limits test concurrency.

## Development rules

- Preserve fail-closed schemas and identity checks.
- Do not replace measured values with projections or simulator output.
- Keep secrets in environment variables; examples contain environment-variable
  names, never credentials.
- Add a spec only for active medium/large work. Remove it after its durable
  decisions have been incorporated into canonical docs.
- Update `STATUS_AND_EVIDENCE.md` only when an implementation or immutable
  evidence artifact changes the stated boundary.
- Do not commit generated runtime state, model caches or local credentials.
- Follow the ownership and dependency rules in
  [`REPOSITORY_STRUCTURE.md`](REPOSITORY_STRUCTURE.md).
- Reduce a module's recorded ceiling in `config/module-size-budget.json` after
  extracting code; never raise a ceiling to make the architecture gate pass.

## Useful entry points

### Control plane

```bash
npm run dev:coordinator
npm run dev:worker
npm run dev:launch-agent -- --node-id node-a
```

### Two-host preparation and evidence

The native worker's existing WebSocket RTT probe also detects a silent transport.
Only one ping may remain outstanding, so delayed pongs retain their actual RTT.
After at least 45 seconds (three probe intervals for a slower configured probe),
the worker terminates the unresponsive socket and uses the existing reconnect
and offset-acknowledged stream recovery. This does not grant request replay,
relax placement evidence, or establish physical inference qualification. Verify
with `tests/worker-connection-liveness.test.ts` and
`tests/runtime-stream-recovery.test.ts`.

```bash
npm run preflight:two-host -- --config <file> --json
npm run model:auto-distribute -- --config <file> --prepare-only
npm run diagnostics:remote -- --help
```

The preflight is portable and non-mutating. The current setup, stage and GPU
campaign scripts ending in `.ps1` are Windows entry points. On Linux and macOS,
use the portable preflight and Python runtime commands; Windows-only operations
are unavailable rather than silently simulated.

### Private managed GGUF pipeline

Use a private coordinator and enrolled native workers whose owners have
enabled contribution. Start with synthetic prompts. Keep the administrative
credential and enrollment data out of model files. See
[the evidence boundary](STATUS_AND_EVIDENCE.md#managed-qwen3-8b-pipeline).

1. Copy `config/auto-distribute.managed-gguf.example.json` to ignored local
   storage. Set `coordinator.url`, the node IDs and `eligibleNodeIds` to the
   actual participants, including any spare. Give each a unique relay host,
   stage port, memory ceiling and reserve. Copy a node entry to add a worker.
   Leave roles open for automatic placement or set `stageRoles` and
   `maxStageLayers` per node. A third stage needs an eligible middle.
   Keep `measuredLinksOnly` enabled and allow the desired number of stages
   up to eight. The dynamic coordinator obtains actual endpoints from workers.
   `minRouteAvailability` applies to the product of participant and link
   availability. Three new workers at 0.95 each yield at most 0.857375.
   The private example uses 0.85. Choose a threshold consistent with the
   intended service and the measured route. The planner never lowers it.
2. Choose a reviewed single-file GGUF and pin its immutable HTTPS URL, SHA-256
   and size. Its family must be `llama`, `qwen3` or `qwen3moe`. Models with
   experts need the `llama-cpp` executor. Pin the model's separate configuration
   and tokenizer revision.
   On the preparation host, with `PYTHONPATH` pointing to this checkout's
   `python` directory, generate the tensor index from those files.

   ```bash
   python -m distributed_runtime.native_gguf_remote manifest \
     --source model.gguf --config config.json --output tensors.json
   ```

3. Prepare the authority builder input using the schema at the top of
   `scripts/build-llama-cpp-engine-authority.mts`. Set `modelId` to the source
   repository, `modelRevision` to its 40-character tokenizer revision and
   `sourceRevision` to the tested Engine commit. Bind the artifact to the
   index by `tensorManifestPath` and `tensorManifestId`. Omit
   `tensorManifestUrl` to embed an index of at most 512 KiB. Larger indexes
   require an HTTPS URL. Use the reviewed archive pins in
   `src/contracts/llama-cpp-builds.ts`. For a pair of Linux and Windows x64
   CPU workers use one build as the primary runtime and the other in
   `additionalRuntimes`, each with `backends: ["cpu"]` and the hardware
   class `cpu`. Supply the actual attention shape, measured reference costs
   and parity files for this revision. The builder binds the supplied files
   by digest. Verify their results independently and keep fixtures in the lab.

   ```bash
   npx tsx scripts/build-llama-cpp-engine-authority.mts input.json authority.json
   ```

4. Set `MYCELLIOS_AUTO_DISTRIBUTE_CONFIG` and
   `MYCELLIOS_ENGINE_ACTIVATION_AUTHORITY` to the absolute paths of the
   private configuration and authority, and set
   `MYCELLIOS_DYNAMIC_WORKER_ACTIVATION=1` on the coordinator. Start it and
   the paired workers from a matching build. Allow HTTPS range reads on
   workers and access to the pinned tokenizer on the head. Check the actual
   advertised memory. By default, a native CPU node offers the smaller of
   half its configured RAM budget and one quarter of system RAM, with a
   512 MiB floor. The owner of a CPU-only node can set
   `runtime.executionBackend` to `"cpu"` and `runtime.cpuMemoryOfferMiB` to
   an integer of at least 512 in its local node configuration before startup.
   The offer is capped at half of `limits.maxRamMiB` and half of physical
   RAM. An explicit offer fails closed if either cap is below 512 MiB.
   For example, an offer of 12,800 MiB requires both limits to be at least
   25,600 MiB. The coordinator still checks live availability, reservations
   and the placement reserve. Changing a coordinator ceiling cannot opt a
   worker in. Remove the optional field before rolling back to a build that
   predates it. Neither the generic fallback nor GPU capacity needs this field.

   On Linux, check the worker's cgroup and its parents as well as host RAM.
   Compare `memory.current` with `memory.high` and `memory.max`. Leave room
   for other processes and the context cache. If the `high` counter in
   `memory.events` and the executor's disk reads keep rising after loading,
   try a smaller memory offer on that worker. Check that another worker
   can take the extra layers before starting a fresh activation. Record
   verification, loading and generation times separately. See the
   [two-host measurements](STATUS_AND_EVIDENCE.md#qwen3-32b-on-two-computers).

   For a CPU llama.cpp pipeline, set the coordinator workload's
   `promptTokens` to a representative input length. Automatic plans for
   at least 128 input tokens start the search at 64 tokens per block.
   Smaller blocks can enter the executor's exact verification window and
   require multiple passes over the same weights. A supplied phase plan
   retains its explicit block size. Check `prefill_chunk_tokens` and
   `prefill_window` on the root's local health response.

   With one stage per independent host, `runtime.independentParallelStartup`
   can be set to `true`. Allow time for the slowest peer to verify and
   start before the connection deadline. Benchmark `runtime.threadsPerStage`
   within the CPU quota of every host. Compare the same split, model,
   input length and concurrency with cold prompts and no reused KV tokens.
   Report activation, first token and complete response times separately.

5. Submit an authenticated administrative `POST /public/v1/requested-models`
   for that authority. For the example, use the following body.

   ```json
   {
     "id": "qwen3-8b",
     "source": "Qwen/Qwen3-8B",
     "revision": "b968826d9c46dd6066d109eabc6255188de91218",
     "contextTokens": 4096,
     "minimumNodes": 2,
     "autoActivate": true
   }
   ```

6. Inspect `/public/v1/snapshot` and the requested model timeline.
   New requests default to `minimumNodes: 1` in the panel and API. The planner
   can split a model across eligible workers when it does not fit on one.
   The example explicitly requires two. Existing requests keep their stored
   minimum until resubmitted. If capacity is short, connect another eligible
   worker or reduce the requested context within the approved limits. For
   `waiting_evidence`, check each runtime measurement and the directed links
   from head through tail and back. Keep the example's single active sequence
   and zero retained sessions for a first run. Compare a deterministic
   `/v1/chat/completions` response with a whole-model reference and check
   the canary, observed stage boundaries, transport and reservation together.
   To exercise recovery in a private lab, stop a stage between requests.
   Check withdrawal, release of the old reservation and a new canary before
   sending a fresh request through a spare. Count distinct hosts separately
   from worker processes.

To check renewal separately, run the focused direct transport tests. The
default stress case uses small asymmetric limits. On a host with adequate
resources, the optional variant transfers 800 MiB in each direction through
a local echo server with the normal 512 MiB channel limit. It checks the
stream digest and both clean closures. It exercises loopback only.

```bash
npx vitest run tests/direct-route-lifetime.test.ts tests/runtime-direct-transport-integration.test.ts
MYCELLIOS_DIRECT_QUOTA_TEST=1 npx vitest run tests/runtime-direct-transport-integration.test.ts -t "streams beyond"
```

### Comparing private GGUF CPU trials

The [CPU experiments](STATUS_AND_EVIDENCE.md#private-qwen3-30b-a3b-cpu-follow-up)
used direct loaded executors outside public admission. Keep the synthetic
workload separate from live conversations. Use the pinned b12613 CPU build,
one 4,096-position sequence, 64-position prompt batches and FP32 hidden
rows. Split Qwen3-30B-A3B Q4_K_M at block 16 of 48. Verify the artifact
against SHA-256 `0d003f6662faee786ed5da3e31b29c978de5ae5d275c8794c606a7f3c01aa8f5`.
Use one OpenBLAS thread and GOMP_SPINCOUNT=4000 on each stage.

Use the following UTF-8 user message without a trailing newline.

```text
Código del cuaderno de campo: 6842.
En la primera línea copia solo las cuatro cifras del código del cuaderno. En la línea siguiente, explica en español cómo cambia el paisaje cuando llega el otoño. Escribe un relato de al menos 300 palabras, en prosa y sin títulos. /no_think
```

Wrap the message token IDs between `[151644,872,198]` and
`[151645,198,151644,77091,198,151667,271,151668,271]`. Check that the
result has 95 positions. Clear both sequence states between trials. Discard
a six-token warmup. Measure two greedy 48-token runs with four, six and
eight threads per host. Record stage times separately. Confirm promising
pairs with 128 tokens before and after each experiment. Report first-token
latency separately and divide the remaining token count by elapsed decode
time. Record host load, compare all IDs against the same greedy reference
and retain failures separately from completed controls.

For speculative trials, check vocabulary identity and exact batch classes
on both stages. Keep the drafter request-local. Test one to four proposals
and truncate rejected positions before continuing. For same-session prefix
tests compare a cold replay to reuse of whole matching prompt batches.
Reject divergence even when it only changes punctuation. Neither experiment
enables automatic reuse, public MoE admission or live layer migration.

### Quality and architecture

```bash
npm run verify:structure
npm run verify:docs
npm run verify:format
npm run verify:architecture
npm run verify:component-boundaries
npm run verify:bundle
```

### Safe tasks without a GPU

- Add a negative fixture for a fail-closed schema or CLI parser.
- Improve a stable diagnostic while preserving its error code.
- Reduce one tracked module below its recorded ceiling with characterization.
- Fix a canonical documentation link or command verified by the docs gate.
- Add a platform capability check to the dependency-free developer doctor.

These are candidate task shapes, not a promise that a GitHub label exists.
Check the live issue labels before referring contributors to `good first issue`.

The HTTP contract is in [`openapi.yaml`](openapi.yaml). Architecture changes
must also update [`ARCHITECTURE.md`](ARCHITECTURE.md).

## Optional Kokoro speech replicas and AntSeed

Kokoro is a native full-model replica workload, not a Transformers pipeline.
The initial model ID is 'mycellios-kokoro-es', with the Spanish voice 'ef_dora'.
Each designated node runs the local runtime and its configured Mycellios worker.
The normal coordinator authenticates the worker, schedules replica leases and
returns its result through '/v1/chat/completions'. Existing workers require an
updated release before they can advertise the new adapter; do not claim the
feature is installed on the fleet merely because a coordinator test passes.

### CPU runtime on a Linux node

Build the optional image from the repository root:

~~~bash
docker build -f deploy/kokoro.Dockerfile -t mycellios-kokoro:local .
mkdir -p runtime/kokoro-cache
# The image runs as UID 10001; grant that UID write access to this cache only.
docker run --name mycellios-kokoro --network host \
  --cpus 2 --memory 3g --memory-swap 3g --pids-limit 128 \
  --cap-drop ALL --security-opt no-new-privileges --read-only \
  --tmpfs /tmp:rw,exec,nosuid,size=128m \
  -v "$PWD/runtime/kokoro-cache:/cache" mycellios-kokoro:local
~~~

The HTTP listener is hard-coded to IPv4 loopback; host networking does not
publish it to the LAN. The temporary mount needs executable mappings because
phonemizer loads a temporary copy of the eSpeak shared library. Keep the
non-root user, read-only image and dropped capabilities. The first launch
downloads the pinned Kokoro revision, the selected Spanish voice and the
cl100k_base tokenizer. Inference makes no cloud inference calls. For offline
operation prepare that cache first, then disable the runtime's network egress.

The worker uses 'config/worker.kokoro.example.json'. Set
GPU_MESH_WORKER_CONFIG to a private copy and GPU_MESH_COORDINATOR to the
authorized coordinator. Preserve the existing worker's credential; use a
separate MYCELLIOS_WORKER_CREDENTIAL_PATH if starting another speech worker.
Enroll it through the existing signed admission/ownership flow. Do not bypass
that flow or overwrite an existing node configuration. Start with
'npm run dev:worker' in development or the verified packaged worker in a release.
CPU RAM is capacity, not GPU VRAM. Do not independently promise the same memory
to multiple workers on one PC.

Kokoro's fixed model revision and weight SHA256 are checked before the replica
is advertised. Runtime model loading and CPU configuration are explicit; this
version does not automatically install Kokoro on every connected PC.

### Chat request and audio response

Send one user message with the exact text to synthesize:

~~~json
{
  "model": "mycellios-kokoro-es",
  "messages": [{"role": "user", "content": "Hola. Esta voz se genera en Mycellios."}],
  "max_tokens": 1,
  "stream": false
}
~~~

The result remains a normal chat completion. Parse choices[0].message.content
as JSON. It is a mycellios-speech/1 envelope with text, voice, and audio:
format=wav, sample_rate=24000, duration_seconds, sha256, and base64 data.
Verify the hash before playback. scripts/read-kokoro-audio.mjs validates and
extracts a saved response into a new WAV file.

Input is limited to 400 Unicode characters and output to 1 MiB of mono PCM16
WAV, approximately 21.8 seconds. Oversized audio fails rather than truncating.
The voice can be set at runtime startup with MYCELLIOS_SPEECH_VOICE to
ef_dora, em_alex, or em_santa; per-request voice changes are not supported.
stream=true streams the completed envelope in bounded JSON fragments, not
real-time audio synthesis. Assemble all fragments before decoding or playing.
Cancellation aborts the HTTP delivery; an already-running local synthesis
finishes under the same single-slot runtime lock before accepting another job.

Usage counts only the synthesized text with the real cl100k_base tokenizer.
completion_tokens is zero: base64 and WAV bytes are not generated text tokens.
System/developer instructions are ignored and not billed; conversation history
and multiple user messages are rejected. max_tokens does not truncate audio.
The independent speech byte/duration checks remain enforced at both boundaries.

### AntSeed provider

Merge config/antseed.kokoro.example.json into the seller's configuration,
point baseUrl at the authorized Mycellios coordinator, and provide a dedicated
Mycellios API key via MYCELLIOS_ANTSEED_API_KEY. Do not put credentials in JSON.
Use the built-in openai plugin. Keep the same openai-chat-completions protocol
on both sides; conversion to another protocol may discard the audio envelope.
Capabilities announce text input and text/audio output.

The example is deliberately priced at zero for functional validation. Set an
explicit input-token price only when commercial operation and a paid test are
authorized. Never report characters, audio bytes or seconds as invented tokens.
This configuration does not enable /v1/audio/speech on AntSeed. Buyers call
/v1/chat/completions and decode the speech envelope themselves.

### Verification

~~~bash
npm test -- --maxWorkers=1 tests/kokoro.test.ts tests/kokoro-network.test.ts
MYCELLIOS_KOKORO_REAL_URL=http://127.0.0.1:8890/ npm test -- --maxWorkers=1 tests/kokoro-network.test.ts
PYTHONPATH=python python -m unittest python.tests.test_kokoro_engine
~~~

The ordinary network fixture has two logical replicas on one host and is not
physical two-host evidence. The real runtime case is opt-in and skipped unless
configured. Tests cover checkpoint identity, corrupted audio, cancellation,
bounded delivery, replica routing, SSE completion and token accounting.

For an isolated AntSeed P2P smoke, install @antseed/node@0.2.147 and
@antseed/provider-openai@0.2.52 in runtime/antseed-proof, then run:

~~~bash
node --import tsx scripts/smoke-kokoro-antseed.ts
~~~

This uses fresh test identities, private bootstrap only, secure P2P, zero
prices and disabled payments. It writes a WAV and verification receipt under
runtime/kokoro-proof-*. It does not announce a public seller or demonstrate
USDC settlement, ANTS eligibility, public gateway access or the physical fleet.

Standalone speech replicas need their own stable instanceId and device key. On a
public coordinator, signed registration alone does not establish account ownership.
Create and confirm a fresh enrollment from the owning account, then deliver its
one-shot bundle to the replica over the authorized management connection. Set
MYCELLIOS_WORKER_ENROLLMENT_PATH to that protected JSON file before starting the
worker. The existing bootstrap redeems it with the replica's actual public key
before admission and deletes it after successful redemption. Never reuse a consumed
bundle, copy another node's protected key, weaken WebSocket ownership checks, or
give a replica the coordinator's network administrator token.

The optional Windows supervisor is deploy/kokoro-start.ps1. Install it next to
worker.json, the verified app/ worker payload and the optional venv/ dependencies
under C:/ProgramData/Mycellios/Kokoro. Run it as LocalService using the existing
service wrapper; grant read/execute on code and modify only on Cache/, Logs/ and
State/. It uses the installed Mycellios CPU interpreter, adds the isolated optional
dependencies through PYTHONPATH, binds speech to loopback and waits for the pinned
runtime identity before starting the worker. Keep HF_HUB_DISABLE_XET=1 in the
service environment for the standard verified HTTPS model download path. The
supervisor uses two Torch threads and a process memory watchdog; this is not an
OS-enforced memory quota. Stopping the service must remove its owned child processes.

Operator-funded service quota is opt-in through
`MYCELLIOS_API_OPERATOR_QUOTA_MODELS_JSON`, a JSON object mapping dedicated API
key IDs to model ID arrays. Use only for explicitly operator-funded routes.
It preserves real usage counters and request/concurrency limits, while removing
starter-token debits for that exact key/model pair. A persisted reservation marker
keeps completion accounting stable across restarts and policy changes. Default is
empty. Never put API key secrets in this setting or expose administrative tokens.

## Optional decision service through AntSeed

`jev` accepts the typed decision envelope described in
[status and evidence](STATUS_AND_EVIDENCE.md#experimental-kev-decision-graphs).
It is not a prose-completion model. Keep one user message containing the JSON
envelope as a string, and use `max_tokens: 1`; actual output token usage is zero.

For a pinned seller behind the AntSeed gateway, set both the model and provider:

```http
POST /v1/chat/completions
Authorization: Bearer <gateway-api-key>
Content-Type: application/json
X-Antseed-Provider: mycellios-decisions

{
  "model": "<seller-peer-id>@jev",
  "messages": [{
    "role": "user",
    "content": "{\"schema\":\"mycellios-decisions/1\",\"state\":\"My card was charged twice.\",\"questions\":{\"department\":{\"type\":\"choice\",\"instructions\":\"Choose the responsible team.\",\"criteria\":{\"billing\":\"Charges and refunds\",\"technical\":\"Software errors\"}}}}"
  }],
  "max_tokens": 1,
  "stream": true
}
```

Through OmniRoute, prefix the model with `antseed/`, retaining that provider
header and the same envelope. Use the corresponding OmniRoute API key. Do not
add diagnostic fields to the strict Mycellios request body; use headers for
correlation instead.

Use SSE (`stream: true`) for long decisions. The distributed pilot can exceed
AntSeed's five-minute initial-response timeout; the existing streaming route sends
admission/heartbeat events while the atomic decision is computed. Require the
final decision, usage, successful finish and `[DONE]`, not just HTTP 200 or an
early stream event. Native execution retains its absolute nine-minute lease.

The provider selector matters on a seller advertising several providers: the
gateway's implicit selection may use the first provider's pricing telemetry.
Confirm the signed `jev` offer has zero prices and a successful gateway receipt
records `served_free=1`, actual input usage and zero output usage. A configured
zero price or a schema-rejected request alone does not close the buyer gate.

## Agent integration authentication setup

The Agent's Composio adapter resolves enabled custom authentication configurations
on each explicit connect attempt. A unique custom config is pinned to that user's
authorization session; managed defaults remain available for other toolkits.
Disabled-only or ambiguous custom configurations require operator attention.
Provider credentials stay in Composio's hosted Connect Link, not the app UI or model.

From `src/agent`, with the existing `COMPOSIO_API_KEY` injected privately:

```bash
node scripts/configure-composio-auth.mjs --output=/private/integration-plan.json
node scripts/configure-composio-auth.mjs --apply \
  --plan=/private/integration-plan.json --plan-sha256=<reviewed-plan-sha256> \
  --output=/private/integration-receipt.json
node --test scripts/configure-composio-auth.test.mjs
```

Dry-run is the default. Review the generated plan and hash before applying it.
Existing configs, including disabled ones, are retained. New templates use
managed auth or a supported scheme with no missing operator credentials; keys
remain empty until each user connects. OAuth services without managed support
still require their own registered developer app and provider-approved callback.
An account's login/password is not an OAuth Client ID or Client Secret.

The CLI does not connect accounts, execute tools, import shared credentials or
change scopes. It checks for concurrent configuration before each create and never
retries an uncertain creation. Inspect those entries before another explicit run.
Reports contain availability metadata and field names, never credential values.
Configuring a template does not prove an authenticated provider round trip; that
acceptance remains user-driven. Keep operator reports and secret references out of Git.

## Versioned Desktop updates

The installed Desktop runs a complete, versioned package. A Git commit, a Vite
development server and a published Desktop release are different deliverables.
Do not update an installed app by copying an arbitrary working tree or replacing
only its frontend. The Windows package contains the frontend, native host and
local server from the same recorded source, plus the pinned contribution runtime.

New versions are prepared automatically from the waiting release notes (see
[Desktop release notes](#desktop-release-notes)). The version workflow prepares
Desktop in an isolated Agent workspace and records its complete tree in Engine.
The `Desktop Windows release package` workflow builds `codex/desktop-release-*`
branches or an explicitly selected manual ref. Its real builds, native boundary
tests, installer archive check and isolated packaged startup produce one qualified
installer, blockmap, `latest.yml`, `desktop-build.json`, `desktop-release.json`
and checksums. These artifacts identify the source revision/tree and each compiled
surface. Full suites, real account login and video generation are not implied.

After review and integration, an explicitly pushed tag such as
`desktop-v0.3.17-windows-preview` builds that exact commit and publishes the
qualified Windows preview. The tag must match the package version and belong to
main. Existing releases are never overwritten. Branch builds and manual workflow
runs never publish, update the website catalog, deploy the backend, or touch a PC.

Installed Windows clients check the owned public catalog and qualified Desktop
GitHub releases, downloading a newer verified package in the background. They
ignore GitHub drafts, unrelated/headless tags and legacy packages without release
metadata. `RAKAZO_DISABLE_AUTO_UPDATE=1` suppresses background requests. An explicit
install action waits for local work and renderer saving, normally quits Desktop,
installs the staged package and reopens the same profile. There is no unattended
installation of unsigned previews. The [Windows release procedure](../specs/trusted-distribution/spec.md)
uses the existing Desktop worker. The signed channel requires matching publisher
signatures for the app, installer, helpers and uninstaller. Idle restarts have a
second release setting and require physical upgrade qualification. A feed cannot
grant permission to restart.

### Desktop release notes

`src/agent/CHANGELOG.md` holds the public Desktop and Agent release notes. Write
notes in the repository that owns the change. Each pull request uses its own file,
`src/agent/changelog.d/<branch>.md` with `-` for `/`, so two pull requests never
change the same lines. The version bump moves the items of every file into
`CHANGELOG.md`, in the order that the pull requests merged, under
`## [X.Y.Z] - YYYY-MM-DD`, and deletes the files. Items still under
`## [Unreleased]` go first.

- Put each change that a user or self-hoster can see in one of these groups:
  `### Breaking changes`, `### Security`, `### Added`, `### Changed`,
  `### Deprecated`, `### Removed`, `### Fixed`, `### Self-host upgrade notes`,
  `### Messaging upgrade notes`. The release writes them in that order.
- Write one `- ` item for each change, for a user and not for a developer. Say
  what changed. For a fix, say what happened before.
- Leave out refactors, tests, CI and internal tooling. Such a pull request gets
  the `no-changelog` label instead of a file.

Nobody chooses the version by hand. In coordinated release mode,
`.github/workflows/desktop-auto-release.yml` checks the notes after each push to
main and after the current deployment completes. Notes that arrive during a
release wait for the current version to be public on web and Desktop. The
05:00 UTC schedule and manual dispatch also run the check. The workflow uses
the notes waiting in `changelog.d` and under `## [Unreleased]`:

- **major** when any waiting item is under `### Breaking changes`: an existing
  installation cannot take the release without manual work (data it cannot
  read, a required new setting, signing in again), or support for a platform,
  protocol or older server is dropped. From 0.x the first one is 1.0.0;
- **patch** when every waiting item is under `### Fixed` or `### Security`;
- **minor** otherwise (a feature, a change, a removal or upgrade notes);
- nothing when no notes wait.

It runs `node apps/desktop/scripts/prepare-release.mjs auto` in `src/agent`, which
checks the new section before it writes anything, then sets the version in
`apps/desktop/package.json` and `package-lock.json`, writes the section and deletes
the fragments. A malformed note stops the release. Engine then runs
`node scripts/agent-source.mjs --seal` and commits the release record,
the changelog and the removal of consumed fragments. The workflow merges that change to `main` through a `Release Desktop X.Y.Z` pull
request. In coordinated delivery, the protected main push starts the web and
installer workflows for the same version commit. See the
[coordinated release specification](../specs/coordinated-product-release/spec.md)
for activation and recovery. In legacy delivery the version workflow dispatches
`installer-release.yml` directly.

`installer-release.yml` also builds the release commit's self-host images through
`self-host-images.yml`, which publishes `app`, `computer` and `updater` for every
main commit. Once the Desktop release is public, it adds `v<version>` to those
images and tags the commit `v<version>`, the self-host release of that version
([published images and tags](https://github.com/Mycellios/agent/blob/main/src/agent/docs/self-host.md)).

If the tagging job fails after public installer verification and GitHub cannot
rerun that job, dispatch `self-host-release-recovery.yml` on `main` with
`recover_release_run` set to the original installer workflow run ID. Recovery
checks that push and its public installer verification, finishes missing tags
from the same published digests, and leaves existing version tags immutable.

The `changelog` workflow fails a pull request that changes the Agent pin or a release surface without a
`changelog.d` file or a `CHANGELOG.md` change, unless it has the `no-changelog`
label or comes from Dependabot or Renovate. It checks each fragment, and the full
section when the pull request changes the Desktop version.

### Direct Desktop delivery and optional contribution installers

The direct feed reads the owned integrated GitHub release and its native platform
receipt. A matching source revision/tree, platform file, SHA-256 and asset size
are required. The website catalog remains a compatible mirror; its promotion and
Android host signing keep their existing gates without delaying Desktop offers.
All native builders still qualify their packages before the shared release is
published. Ad-hoc/unsigned previews retain explicit system installation.

Native contribution installers are separately published under
`desktop-runtime-<sha256>`. Builders verify the original pinned payload and
package its descriptor and installation helpers. The publisher verifies and
reuses immutable component assets before exposing the Desktop release. Enrollment
alone downloads missing bytes, verifies a bounded transfer, caches by hash and
rechecks both the cached hash and pairing expiry before invoking the existing
privileged installer. Status queries and Desktop upgrades never enroll a node.
Legacy bundled runtime manifests remain supported. Recovery packaging can use
`--bundle-runtime`; the explicitly enabled legacy Windows tag release retains
its bundled runtime and does not depend on component publication. The essential local backend
and development resources stay bundled for offline startup and project work.

Qualify native release packages separately from offline fixture tests. Do not
claim reduced build/download times until a real package and upgrade are measured.

### Microsoft Store package

`.github/workflows/desktop-windows-store.yml` builds an MSIX of the same
candidate as the Windows installer (`scripts/windows-store/`), installs a copy
signed with a throwaway certificate, starts it with the bundled local server and
uninstalls it. The upload itself stays unsigned: the Store signs it. It runs on
branch pushes that change that workflow or `scripts/windows-store/**`, and the
coordinated installer release dispatches it for each published revision. It is a
separate workflow, so a Store failure never blocks or fails the other platforms.

The Store updates its own installs, so the app turns its updater off when
`process.windowsStore` is true. A pinned Agent release without that behaviour is
still built and tested, but never submitted (`storeReady` in the receipt).
That release must also omit the contribution Windows service in the Store build.

Windows protects the MSIX install directory: `chmod` is refused there and
PostgreSQL's tools cannot start from it. Only in this package, the local server
copies its PostgreSQL package to `LocalCache\pg\<digest of its files>` inside
the app's own package folder and runs it from there
(`scripts/windows-store/store-postgres.cjs`); Windows removes it with the app.

Local data: the Store app keeps its own folder, `%APPDATA%\Mycellios Store`,
which Windows stores in the package folder and removes on uninstall. It starts
empty and never uses the installer version's `%APPDATA%\Mycellios Agent`:
Windows would let it change those files in place while keeping new ones private,
splitting the local database. The pinned Agent release is covered in this
package by `scripts/windows-store/store-entry.mjs`; Agent releases that choose
the folder themselves need no change there. Folders the user sees under their
home (`Mycellios\Micos`) are shared. Both default to local port 45173 and the app
takes a free one when it is busy (from the code; two installs running together
are not tested).

The package identity name and publisher display name contain the account
holder's name, which this tree does not carry. They are repository secrets (not
variables, so GitHub masks them in logs), the receipt omits them, and an MSIX
with that identity is not uploaded as a workflow artifact, which anyone can
download from this public repository: the submission run builds, tests and
submits in one job. Without both secrets the workflow builds and tests a
placeholder identity that is never submitted.

Submission is off unless the repository variable
`MICROSOFT_STORE_SUBMISSION_ENABLED` is `true`. It runs
`msstore publish` for the product `9NDDS8G2VWHD`, which replaces a submission
that is still pending certification. Microsoft supports this automation for
[free apps already live](https://learn.microsoft.com/en-us/windows/apps/publish/msstore-dev-cli/github-actions).

Pasos del propietario, una sola vez:

1. Crea en GitHub los secretos del repositorio `MICROSOFT_STORE_IDENTITY_NAME` y
   `MICROSOFT_STORE_PUBLISHER_DISPLAY_NAME` con los valores «Package/Identity/Name»
   y «PublisherDisplayName» de Partner Center → identidad del producto. Después
   ejecuta `Desktop Windows Store package` en `main` marcando `exportPackage`.
2. Envía la primera versión a mano en Partner Center, con el `.msix` del artefacto
   `desktop-windows-store-msix-<commit>`. Es público y dura un día: descárgalo y
   bórralo. Espera a que la app esté publicada y declara en la ficha la IA
   generativa y las compras externas.
3. En Partner Center, asocia un inquilino de Microsoft Entra a la cuenta.
4. En [entra.microsoft.com](https://entra.microsoft.com/), registra una aplicación
   y crea un secreto de cliente. Copia el valor en ese momento y apunta cuándo caduca.
5. En Partner Center, en la configuración de la cuenta → gestión de usuarios →
   aplicaciones de Microsoft Entra, añade esa aplicación con el rol **Manager**.
6. En GitHub crea el entorno `microsoft-store`, limitado a la rama `main`, con los
   secretos `PARTNER_CENTER_TENANT_ID`, `PARTNER_CENTER_CLIENT_ID`,
   `PARTNER_CENTER_CLIENT_SECRET` y `PARTNER_CENTER_SELLER_ID` (el identificador de
   vendedor de Partner Center).
7. Crea la variable del repositorio `MICROSOFT_STORE_SUBMISSION_ENABLED` con `true`.

## Headless Linux server execution host

Mycellios Agent can run as a headless execution host on Linux servers (Debian 13
trixie and Ubuntu 24.04+, `x86_64`, `systemd`) with no display and no Electron
(`specs/headless-linux-server/spec.md`). The host connects outbound to the
existing Desktop relay (`POST /api/desktop-relay/*`), exposes no public ports,
and binds its local executor strictly to `127.0.0.1`.

- **Enrollment and credentials:** `computer.createServerClaim` issues a
  single-use, 15-minute claim stored only as a SHA-256 hash in
  `desktop_enrollment_claims`. The Settings UI renders a copyable command that
  delivers the claim over stdin (`{ echo MYCELLIOS_CLAIM=<claim>; curl -fsSL <url>; } | sudo bash -s`)
  so `sudo` logs and `ps` never observe it. `POST /api/desktop-relay/claim/redeem`
  atomically consumes the claim and issues a revocable `mcs_dev_*` credential
  bound to `(userId, deviceKey)` stored as a SHA-256 hash in
  `desktop_device_credentials` and at `/var/lib/mycellios-server/device-credential.json`
  (`0600`, owned by the unprivileged `mycellios-server` user). Device
  credentials are accepted only on `/api/desktop-relay/:action` and rejected on
  `/rpc/*`, `/api/auth/*`, and `/api/desktop-relay/private-model`.
- **Bundle and package:** From `src/agent`, run
  `npm run build:headless-server --workspace @mycellios/desktop` to produce
  `apps/desktop/dist/mycellios-server.mjs`, or
  `npm run pack:headless-server --workspace @mycellios/desktop` to stage the
  tarball (`mycellios-server-<version>-linux-x64.tar.gz`) and its `.sha256`
  alongside `deploy/systemd/mycellios-server.service` and
  `deploy/linux/install-server.sh`. The tarball also carries the Koffi native
  binding the bundle loads at startup, and packaging starts the staged bundle
  from its own directory before archiving. Keep `/opt/mycellios-server` separate
  from `/opt/mycellios` (reserved for the contribution node).
- **Verification:** Run `desktop-server-enrollment.test.ts`,
  `headless-server.test.ts`, `desktop-relay.test.ts`, and `PcDevices.test.tsx`.
  Live VPS enrollment and systemd service verification on Debian 13/Ubuntu 24.04
  remain a separate physical acceptance step.

## Private standalone GGUF node (Linux)

Use an isolated, single coordinator and a trusted operator host. No Agent,
PostgreSQL migration, contributor account, shared network token or model
download is involved in this route. Leave MYCELLIOS_GGUF_TRUST unset elsewhere.
Keep /gguf off public proxies. Both ends must be loopback or use an authenticated
private forward with host verification. The WebSocket alone does not encrypt
traffic or authenticate the coordinator to the node. Do not use confidential
inputs on rented hardware.

1. Use Node 24, npm ci and the normal local coordinator configuration. Generate
   a dedicated Ed25519 PEM pair with openssl genpkey and openssl pkey -pubout.
   Keep the private key on the node. Issue a separate random 32-byte hex bearer
   per client. Protect all configuration outside Git with mode 0600.
2. Install approved llama-server builds, shared libraries and read-only GGUFs.
   Omit the entire optional CPU entry for a Muse-only node. Only configured,
   healthy backends enter the catalog. Re-pin the manifest after any change.
   Pin the binaries, Muse Glimmer 1.5 30B INT4 Q4_K, its DFlash2 draft and every
   Qwen4 35B A3B split against independently approved SHA-256 values. Each FILE
   below is an object with absolute path and lowercase sha256. List all numbered
   -00001-of-000NN.gguf shards in order. Supply the exact reviewed fork arguments
   as separate strings, including its DFlash2 selector and a literal {draft}
   where the draft path belongs. The following is a template, not runnable flags.

```json
{
  "muse": {
    "binary": "FILE", "weights": "FILE", "draft": "FILE", "port": 19111,
    "prefix": "/inference", "dflash2": ["DFlash2 selector", "draft option", "{draft}"]
  },
  "qwen4-35b-a3b": { "binary": "FILE", "shards": ["FILE", "FILE"], "port": 19112 }
}
```

3. On the coordinator set MYCELLIOS_GGUF_TRUST to an absolute JSON file path.
   It contains publicKey (PEM string), manifestSha256 (approved hash of the
   exact manifest bytes), clientDigests (array of SHA-256 hex digests of bearer
   strings without newline) and optionally museAlias for an upstream model ID.
   Start npm run dev:coordinator. On the node run
   `npx tsx scripts/standalone-gguf.ts MANIFEST PRIVATE_PEM COORDINATOR_PORT`.
   Use a service group that stops all children and restarts on failure. A child
   exit stops both profiles. On connection loss jobs abort and registration
   retries. Key or manifest changes require fresh approval and restart.
   For an enrolled dedicated Linux GPU, use the regular node service **instead**
   of the standalone launcher. Upgrade the coordinator first, as older strict
   snapshot readers reject the optional field. Enroll through the normal owner
   account and confirm the device. The device identity and the GGUF signing key
   are separate. Never send account credentials to the GPU.
   Set the local service variable `MYCELLIOS_NODE_GGUF` to
   `{"manifest":"/etc/mycellios/gguf.json","identity":"/etc/mycellios/gguf.pem","port":19130}`.
   Use a Muse-only manifest and the existing private coordinator tunnel. Drain
   and stop the previous launcher and its restart supervisor before cutover.
   Require one verified CUDA device with its full VRAM available under the
   node policy. Keep the service disabled on other hosts.

   The first acknowledged reconciliation permits launch. The same host enforces
   its contribution, schedule, allowlist, concurrency, resource and drain rules.
   The node concurrency setting limits running generations within the existing
   bounded fair queue. A larger setting cannot exceed the physical slot count.
   A missing control acknowledgement for 30 seconds blocks new work. A failed
   launch backs off for 60 seconds. The owner events response exposes
   `observed.runtime.residentModels` in the last snapshot. Check its timestamp
   and the live private catalogue before declaring readiness. This is operator
   inventory, never mesh deployment evidence. Mesh work is held on this device.
   Managed purchases, consent, credit limits and accounting stay unchanged.
   Verify one billed request, a pause and a resume before retiring the old
   service. To revert, drain and stop the enrolled process before restoring
   the original launcher.
4. Require backend support for LLAMA_API_KEY, protected /v1/models, /health,
   /props, /apply-template, /tokenize, Jinja, no context shift, disabled prompt
   reuse and the selected KV types. Check startup options against each pinned
   build. Muse requires unified dynamic KV with 573440 per-sequence ceiling and
   12 slots on a 24 GB RTX 3090. Reject static partitions. Qwen uses CPU only,
   nice 8, 262144 and one slot. Check actual device allocation, KV and speculative
   decoding in a separate controlled qualification. The probes check health,
   alias, slots, context and access control, not hardware or decoder internals.
5. With each client's bearer, check /gguf/health, /gguf/v1/models and POST
   /gguf/v1/chat/completions. The /gguf/inference prefix also provides the
   gateway's Muse props, template, tokenize and chat paths. A gateway must
   forward distinct provisioned credentials on every call or use a trusted
   adapter that maps its clients. A shared key also shares scheduling limits. Keep retrieval
   and documents at the gateway. The original unauthenticated backend URL is
   not interchangeable. No changes to the existing gateway are required to
   test directly. This private operator-funded pool has no public account
   billing, persistent sessions, distributed leases or automatic failover.

### Qualification and rollback

Use synthetic prompts. Check rejection without a key, wrong key/manifest,
missing shards, disconnect during streaming, parallel tool deltas, follow-up
tool messages and no cross-client reuse. Compare single requests and a batch
of 12 independent identities at 192 output tokens. Record actual tokens, wall
time including prefill, TTFT range, aggregate throughput, GPU headroom and
errors. Repeat with Qwen generating 96 tokens concurrently. Test a 13th client,
four identified inputs over 65536, a cancelled waiter and an over-budget prompt. Check
long inputs with markers at both ends and the middle. Compare against the
historical observations in STATUS_AND_EVIDENCE.md, not a guaranteed rate.

To roll back, stop routing new requests, drain streams, stop the node with
SIGTERM, verify both ports close and the catalog empties. Unset the trust path
and restart the isolated coordinator. Restore any previous upstream selection
and check authenticated chat. Leave existing files, weights and services intact.

### Opt-in Vast text through Credits

Keep the standalone renderer private. Apply managedPurchasesSchemaSql and
managedPurchasesAccessSchemaSql as migration owner before enabling the managed
coordinator. Configure MYCELLIOS_MANAGED_VAST_CONFIG with a path to a private
JSON file containing port (loopback port of an authenticated private forward
to the GGUF coordinator) and secret (32 random bytes encoded as lowercase hex).
Set the same accountSecret in that coordinator's trust file only. Never copy
either file to a worker or client. Disable by unsetting the path and restarting
the managed coordinator. Preserve existing holds for reconciliation.

A signed-in account can opt in or withdraw in Agent Settings → Models. API keys inherit
the account decision but cannot grant it. The rented host in China can read
messages and tool results. Only an opaque identity is used for scheduling.
Both models charge 0.05 input and 0.20 output Credits per million tokens,
including service fee, rounded up per request to a microcredit. Change the
notice version in both UI and server on a tariff or processing change.
Verify catalog exclusion, opt-in, one synthetic paid request, idempotent
replay and withdrawal against an isolated wallet before enabling live traffic.

Vast chat and quote allow 4 MiB of JSON, with an extra 8 KiB for the execute
envelope. Keep other routes at their existing limits. The catalog subtracts
1,024 safety tokens and budgets up to 32,768 for output. The worker counts
the templated prompt and requested output before admission. Muse shares
524,288 tokens with vision or 573,440 without across up to 12 active requests. Qwen has one independent
262,144-token slot. Requests wait for capacity and cannot exceed the pool.
With a cache-capable bridge and a valid conversation digest, Muse text
admits up to six distinct conversations per account. Vast counts requests
waiting for API usage only against their own account. The worker can fill all
12 slots across accounts and admits at most four identified requests above
16,384 tokens across the node (medium and large combined).
Turns of the same conversation execute serially. Tune both gates together in
`museCapacity`. Before reserving usage or Credits, Vast estimates input from
normalized JSON bytes plus 4,096 tokens and 64 per message, then adds requested
output and the safety margin. The worker always uses the measured reservation,
including cached input. Configured account limits still apply.

The two-request ordinary account gate in the paid Vast gateway does not apply
to direct free Muse. The worker can run independent ordinary Muse requests
from the same account in parallel, including alongside identified chats. A large sale
or unscoped request still runs alone among large requests. Prepare compact Muse text (up to
32 KiB JSON) separately from bulk inputs, one at a time in each lane.
Use continuous batching with a logical step of at most 1,024 tokens on
the pinned Muse profile, preserving the 256-token physical microbatch.
One document remains a single prompt, generation and accounting operation.

Verified Muse seller work takes priority before the 40-second aging threshold.
Ordinary short, medium and large reservations run in that order when queued. Within
a class prefer another owner over the last served, then arrival order.
While only bulk work runs, leave one slot and 16,384 tokens for short chats.
An idle node admits a full-context request. After 40 seconds the oldest
eligible ticket takes precedence, allowing short work only if it leaves
room for that ticket. Count only the smallest guaranteed KV release among
blocking requests.
The worker selects the slot. Its volatile map holds at most 12 scope
identifiers, token reservations and completion timestamps.
A completed Muse turn can reuse an identical token prefix on that slot for
ten idle minutes. A different account, thread, Mico or subagent starts cold.
Unscoped requests, Qwen, errors, cancellation and reconnects cannot grant
reuse. Prefer a free slot, then evict by completion time
with a bonus of one millisecond per reserved token, capped at one minute.
The time limit controls reuse, not physical erasure of GPU memory. This does
not hide data from the host. Admission and pricing still count the full input.

Upgrade the pinned node first and the private coordinator second. Verify
`conversation_cache: true` for Muse on the private catalog before rolling
out the managed coordinator and Agent. Agent sends a session digest in
`x-mycellios-conversation` for managed Muse chat only. The managed route
binds it to the paying account outside the quote and replay digest. The
private bridge consumes the resulting `prompt_cache_key` before applying
the strict model schema. The client cannot assign slots or enable cache
directly. Missing capability keeps legacy requests unchanged.

The private coordinator sends GGUF commands as 32 KiB WebSocket fragments.
Each fragment is followed by a unique ping. Only its matching pong releases
the next fragment, so a slow SSH tunnel cannot buffer an entire prompt ahead
of the heartbeat. Keep automatic pong handling enabled on the worker. The
worker still sees one JSON command. A missing acknowledgement closes the
connection after 25 seconds without replaying a paid request.

For a transient tunnel loss the private GGUF peers negotiate a 120-second
reconnect window. The worker signs its random process identifier with the
challenge and manifest. Only that instance can continue the existing HTTP
streams. It keeps the latest 512 KiB or 2048 encoded frames per request in
memory until acknowledgement, cancellation or expiry. While disconnected,
the worker pauses reading backend responses so new output cannot evict the
missing suffix. The coordinator
reports the number of data frames already delivered and the worker forwards
only the missing suffix, including the original completion status.
Commands whose final WebSocket fragment was never sent can finish uploading.
Never resubmit a dispatched command. A different process, missing history or
expiry ends the affected request without guessing the result or cost.
Upgrade the private coordinator before the worker. Legacy peers keep their
original disconnect behavior. No public API or billing changes are needed.

### Try Muse through AntSeed

Use a funded local [AntSeed buyer](https://antseed.com/docs/api/routing/).
Check the [Mycellios seller](https://antscan.co/account/0x5bebb66821636713c01d59c74b59370f7c9ea1c9)
and current prices before sending a paid request. Mycellios processes the
request on a rented Vast.ai GPU in China. The host can read prompts and
Mycellios retains responses for settlement and replay. Use public data only.

#### Mycellios seller selection

Select `mycellios-speech,mycellios-muse-vast-china,mycellios-kitten` with the
AntSeed seller's `--provider` option. Omitting the selector loads every
configured provider, including private trials. Keep the deferred free-channel
opening fix when replacing the seller. Check the selected services and prices
after restart. A running daemon can still have advertising paused for low gas.

#### Free allowances and the Mycellios pool

Kokoro Free is the only free AntSeed offer. The rolling 24-hour allowance
starts at 2 requests per buyer address and 6 per IP. With 52 or 520 units
of active power in the Mycellios pool, the allowance rises to 4 or 10
requests respectively. Buyers sharing a stake share its allowance.
Automatic gas refills are disabled. Paid services keep their listed prices.

Check [live limits](https://antscan.co/api/free-tier?seller=0x5bebb66821636713c01d59c74b59370f7c9ea1c9)
and [pool details](https://github.com/Mycellios/antseed-verification#how-to-find-the-right-pool)
before deciding. Look for Mycellios, agent 46760, in the AntSeed Gateway.
Power can fall each week as the lock runs down. Rewards are variable and
early withdrawal can cost part of the amount locked.
Read the [staking terms](https://antseed.com/docs/staked-free-tier/) first.

#### Paid Muse for longer reviews

For an OpenAI-compatible client, use the buyer's local base URL
`http://127.0.0.1:8377/v1` and the full model identifier below. The seller
pin prevents fallback to another seller. This example asks for a regression
test using a public snippet. It sends one paid request.

```sh
curl --fail-with-body http://127.0.0.1:8377/v1/chat/completions \
  -H 'Content-Type: application/json' \
  -d '{
    "model": "5bebb66821636713c01d59c74b59370f7c9ea1c9@muse-glimmer-1.5",
    "messages": [{"role":"user","content":"Review this Python function and give a minimal failing test with a fix: def mean(xs): return sum(xs) // len(xs)"}],
    "max_tokens": 512
  }'
```

For longer reviews, send a public diff and its relevant tests together,
then ask for findings with file and line references. Check the advertised
context window first. Leave room for the response (up to 2,048 tokens).
If the listing reports tool support, a client can include
`"tools":[{"type":"function","function":{"name":"list_tests","parameters":{"type":"object","properties":{}}}}]`
and `"tool_choice":"auto"`. Validate the requested function and arguments
against a local allowlist before acting. The seller never runs client tools.

For OpenCode, start with a single review in a public repository. Use an
OpenAI-compatible provider pointed at the local buyer above, select the
full pinned model ID and set the output limit to 2,048 tokens or less.
Allow several minutes for very large prompts. Start with one diff and its
tests, explicitly approve any tool calls and keep credentials out of context.

### Multilingual speech through AntSeed

Download a short WAV generated locally with Kitten TTS 2 Mini INT4.
Each sample uses the default voice for that language. Listening is free.

[English](../assets/readme/kitten/en.wav) · [Español](../assets/readme/kitten/es.wav) · [Deutsch](../assets/readme/kitten/de.wav) · [Français](../assets/readme/kitten/fr.wav) ·
[Italiano](../assets/readme/kitten/it.wav) · [Português](../assets/readme/kitten/pt.wav) · [Русский](../assets/readme/kitten/ru.wav) · [हिन्दी](../assets/readme/kitten/hi.wav) ·
[Dansk](../assets/readme/kitten/da.wav) · [Suomi](../assets/readme/kitten/fi.wav) · [日本語](../assets/readme/kitten/ja.wav) · [한국어](../assets/readme/kitten/ko.wav) ·
[Nederlands](../assets/readme/kitten/nl.wav) · [Svenska](../assets/readme/kitten/sv.wav) · [Kiswahili](../assets/readme/kitten/sw.wav) · [Türkçe](../assets/readme/kitten/tr.wav)

Kitten costs $0.30 per million input tokens with no output token charge.
Check the live price and budget before synthesizing a clip. This
example makes one paid call from your local AntSeed buyer. Run it from
the repository root and use fresh output paths.

```sh
curl --fail-with-body http://127.0.0.1:8377/v1/chat/completions \
  -H 'Content-Type: application/json' \
  -d '{
    "model": "5bebb66821636713c01d59c74b59370f7c9ea1c9@kitten-tts-2-mini",
    "messages": [{"role":"user","content":"[fr] Bonjour tout le monde."}],
    "max_tokens": 1, "stream": false
  }' > kitten.json &&
node scripts/read-kokoro-audio.mjs kitten.json kitten.wav
```

Omit the prefix for English. Supported prefixes
are en, de, es, it, pt, ru, hi, fr, da, fi, ja, ko, nl, sv, sw and tr.
Use up to 300 characters, 512 model tokens and 1 MiB of WAV audio per call.
The bridge counts model input tokens including boundary symbols. It uses the
default voice per language and KittenML's lightweight eSpeak fallback for
English. The same WAV extraction command works for both speech models.

Build the private adapter from a clean directory containing the Dockerfile,
bridge.py and engine.py from scripts/antseed-kitten. Put config.json, vocab.json,
kitten_tts_2_mini_int4.onnx and all voices_*.npz from KittenML/kitten-tts-2-mini
revision `8e89ae2a718ee4bb893c67d67657e520e6112faf` under weights/.
Use a private network on port 8091, mount the bearer token read-only at
/voice/token and allow eSpeak to load its temporary library from tmpfs.

### Try Spanish speech through AntSeed

Use the same buyer and seller prefix as above. Start with the free Spanish
voice. To continue beyond the free allowance, explicitly select
`mycellios-kokoro-es` after checking the live price and buyer budget.
The paid service uses the same voice. The example never switches automatically.
The two services use chat completions and return a WAV in a JSON envelope.
Run from the repository root with Node.js and use fresh output paths.

```sh
curl --fail-with-body http://127.0.0.1:8377/v1/chat/completions \
  -H 'Content-Type: application/json' \
  -d '{
    "model": "5bebb66821636713c01d59c74b59370f7c9ea1c9@mycellios-kokoro-free",
    "messages": [{"role":"user","content":"Buenos días. Hoy vamos a probar la voz en español."}],
    "max_tokens": 1, "stream": false
  }' > speech.json &&
node scripts/read-kokoro-audio.mjs speech.json speech.wav
```

### Direct free Muse and Whisper in Mycellios

With managed inference enabled, mount a read-only secret JSON file and set
`MYCELLIOS_MANAGED_DIRECT_FREE_CONFIG` to its absolute path. Omit the setting
to disable both routes. Enable the enrolled GPU with `"museNative": true`
and configure `MYCELLIOS_MANAGED_VAST_CONFIG` for the private node transport.
Omit the legacy `muse` endpoint when using native Muse. Never combine the two.
If the node is offline the catalog hides native Muse. The coordinator still
serves Whisper when its `whisper` object supplies a private HTTPS `url`
ending in `/v1/chat/completions` and its own `token`. Verify TLS from the coordinator.
Do not place the tokens in the repository or in client settings.

In the signed-in Engine Playground, select Whisper Base Free and choose a
WAV file, or select Muse Free and enter text. Check the quote and explicitly
accept zero Credits. If the connection drops after submission, use the status
button to check the same request. The China processing disclosure manages
the account-wide Vast permission, including API keys and access to paid Muse
and Qwen. Accepting this notice alone does not submit an inference request.
Whisper requires no Vast permission.

Direct Muse and Whisper have no daily quota. The coordinator sends independent
free Muse requests directly to the node without serializing them. Only a
server-verified zero-price direct Muse quote uses its own concurrency budget.
Per account, up to 16 calls can reach the worker (12 GPU slots plus four
waiting places). Additional calls wait for API admission for up to 20 minutes
before reservation. Per-minute limits still apply. The shared node admits
up to 48 outstanding jobs across accounts and models, including active jobs.
It can report busy at that ceiling. Native free Muse has a 24-minute timeout
including node waiting and generation. Update the GPU worker before enabling
parallel dispatch on the coordinator. Whisper
processes one request per coordinator at a time in arrival order.
Whisper can hold 12 waiting requests, up to four per account, for at most
20 minutes. A full queue or expired wait returns a busy response before
reservation. A disconnect removes the waiter. Queues live in memory and do
not survive a coordinator restart. The Playground allows 25 minutes for
waiting and inference together.

For long direct requests on `/v1/managed/execute` or non-streaming
`/v1/chat/completions`, the Playground and other clients can request
`Accept: application/json; keepalive=1`. The server writes a newline every
ten seconds until the final JSON object. Once headers have been sent,
check the JSON `error` and `statusCode` fields even on HTTP 200. Clients
without this opt-in keep normal HTTP status codes and may hit proxy timeouts.

The daily free allowance still applies to external models. Keep the original
idempotency key when checking an interrupted request. Account rate limits,
input validation and available compute still apply.

After activation, check `GET /v1/managed/models` with an authenticated account.
Use `POST /v1/chat/completions` with the usual bearer, a fresh `Idempotency-Key`,
`X-Mycellios-Funding: contribution-credits` and
`X-Mycellios-Max-Credit-Microunits: 0`. The direct models require no AntSeed
buyer. The automatic free model and paid model IDs remain separate.

- `mycellios/managed/direct/muse-glimmer-1.5-free` requires consent for
  processing in China. Send up to eight text messages ending with a user
  question, at most 1,000 UTF-8 bytes altogether. Output is capped at 256
  tokens. Native inference shares the GPU with other work. It does not use
  the seller trial budget.
- `mycellios/managed/direct/whisper-base-free` requires one user message
  containing a single `input_audio` part with `input_audio.format` set to
  `wav` and `input_audio.data` containing inline base64. Use mono PCM16 at
  16 or 24 kHz, up to 30 seconds, with streaming disabled. A plain text
  request cannot test transcription.

Before opening either route, verify a zero quote, successful response,
unchanged user balance and no AntSeed channel. Test Whisper with a known
Kokoro clip. Disable a route by removing its entry and restarting the
coordinator through the release process. Keep the remaining entry valid
or remove the environment setting when disabling the last route.

### Optional AntSeed seller for Muse Glimmer 1.5

The operator example in `scripts/antseed-muse` is disabled by default. It has
no installer or automatic announcement. Run `node --test bridge.test.mjs` and
`bash check-container.sh` there. The container check uses disposable credentials
and makes no inference purchase.

Set ANTSEED_OFFER=qwen4 to sell Qwen4 35B A3B instead, with text and inline
images. One bridge sells one model. The coordinator must publish the dedicated
Salad route first. Its hosts are community GPUs in any country, so disclose
Mycellios and Salad.com to buyers instead of the notice below. Replace the Muse
provider with `mycellios-qwen4` only after open buyer channels settle.

Before activation, disclose processing by Mycellios and Vast.ai in China to
buyers. The rented host can read prompts and the managed gateway retains
responses for settlement and replay. Do not promise confidential computing,
zero retention or suitability for sensitive data. Confirm the buyer-facing
disclosure before sending real traffic.

Use a dedicated, budget-limited Mycellios key on an account with Vast consent
and a separate random 32-byte lowercase hex token for the seller. Supply their
absolute file paths as MUSE_ACCOUNT_FILE and MUSE_SELLER_FILE respectively,
readable only by the service UID 1000. Give the seller only MUSE_BRIDGE_KEY
(the latter token). Keep both secrets outside source control. Never mount the
seller wallet, Docker socket, host home or GGUF credentials into the bridge.

Start the pinned Compose service in its own project. Attach only the seller
to its internal inference network. Publish no ports. The outbound Docker
network alone does not restrict destinations. Enforce egress at the host or
gateway to DNS and HTTPS for www.mycellios.com only, denying private,
metadata and host destinations. Verify those rules before activation.
The application uses fixed HTTPS paths, refuses redirects and accepts a
single request at a time by default, up to six starts per minute,
32 KiB of text (including decoded document wrappers), 32 messages, 2,048 output tokens and 0.003 Credits per call.
For optional shared capacity, provision a separate Ed25519 pair. Give only
the private GPU worker the public PEM path via MUSE_PRIORITY_PUBLIC_KEY_FILE
and start that worker first. Mount the private PEM only in the seller
adapter at MUSE_PRIORITY_KEY_FILE=/run/secrets/priority. Verify the signed
path before increasing the Muse provider's concurrency. Check the effective
account override, allowing 12 sales plus headroom for ordinary requests.
Use the actual deployment's provider name and confirm it serves only Muse
at the private adapter address. The optional seller-concurrency.patch targets
the installed AntSeed CLI start.js with SHA-256
b6b5d93ffc5d09005acaf9b7c5b2415195334de83ea0e357a38aefbcce789a81
and the production provider mycellios-muse-vast-china. Keep other providers
at their original limits. Apply outbound-concurrency.patch to the private
CONNECT proxy to admit 12 tunnels without changing its destination allowlist.
Roll back the adapter before removing the verifier.

In this mode the adapter accepts up to 12 concurrent requests and 12 starts
per minute. Only one large upload or media request may be active. The adapter
signs normalized content and generation settings in mycellios_muse_priority
on the first message. The worker checks freshness, signature and nonce before
tokenization and strips the field. Seller work has a separate limit of 12
outstanding requests and no prefix reuse. All clients share the same 12
active slots and token pool. No slots are dedicated to a customer. The
worker schedules requests directly without an account history check. Signed
sales that cannot start within 45 seconds of signing expire before inference.
That deadline does not cancel inference already in progress. The
managed route still enforces its own account limits, consent and charges.

Run the optional trial as a single private Node 24 process with a writable
persistent /state directory. Keep `muse-glimmer-1.5-free` behind the direct Mycellios route.
Set TRIAL_TOKEN to the dedicated trial bearer and MUSE_TOKEN to the private
Muse bridge bearer. Never expose either to buyers. Keep the paid provider
unchanged and the trial budget enabled. Space synthetic trial
requests at least six hours apart during normal operation. Each attempt
uses the trial quota and may consume the existing managed budget. The trial
shares capacity with paid requests. To roll back, disable only the direct trial
route before stopping its proxy and preserve the usage counter.

The optional `MUSE_EXTENDED=1` mode requires the signing key and a worker
with the v2 verifier. Deploy the worker first. For Compose, add
`extended.yaml` with `MUSE_PRIORITY_FILE` set to the private PEM path on
the host, readable by UID 1000. Keep the existing egress restrictions. This raises the per-request
ceiling to 0.028 Credits and allows 128 messages, 1 MiB of serialized text
and function definitions, and 131,072 tokens including template, images and
reserved output. Requests over 32 KiB share the single large upload slot.
The v2 signature covers messages, tool calls, results, tools and tool choice.
The adapter buffers managed SSE for up to 220 seconds, requiring final
usage and completion before replying. Its socket timeout is 285 seconds.
Keep the default listing until a long request and a full tool round trip
succeed via the seller. Revert the listing before disabling extended mode.

Without the signing key the bridge reads up to 100 account usage rows.
When two Muse requests from the last five minutes are pending, it waits up to
40 seconds for capacity. Pending purchases awaiting reconciliation can appear
busy even after execution ends, until they leave that five-minute window.
Request processing before purchase, including media conversion and waiting,
has a combined 50-second budget. This leaves 120 seconds for inference and
10 seconds of margin before the bridge's 180-second socket timeout.
An exhausted budget, persistent saturation or a managed refusal returns
HTTP 503. If usage is unavailable, the gateway decides admission.
The bridge never retries a purchase.
Use user content parts with up to four inline PNG/JPEG image_url data URLs
(4096 px per side, 9 MP each) and four file parts containing file.file_data
as base64 data URLs for UTF-8 plain text, Markdown, CSV, TSV or JSON.
The full request and its normalized body must each fit in 4 MiB minus 8 KiB.
Keep remote URLs and local file paths disabled. For the full provider catalog,
build media.Dockerfile from scripts/antseed-muse on Linux x86-64, set
MUSE_MEDIA_IMAGE to its immutable reference and MUSE_WHISPER_FILE to the
verified whisper.cpp ggml-base.bin. Add media.yaml after the egress overlay.
Run bash check-media.sh with Docker before activation. The test downloads
the pinned model into a temporary directory and uses disposable credentials.
Without this overlay, remove pdf, audio and video from the advertised inputs.

Allow one inline media attachment per request. Use file.file_data with a
base64 data URL for application/pdf, audio/wav, audio/mpeg, video/mp4 or
video/webm. Also accept input_audio with format wav or mp3 and raw base64
data, or video_url.url with an inline video data URL. PDFs are rendered as
up to four pages. Clips must report a duration of at most 60 seconds.
Video uses samples at 0, 25, 50 and 75 percent of the duration, so short
events can be missed. Whisper transcribes speech locally. Images from
conversion count toward the four-image limit and transcripts toward the
text budget. Disclose that the pages, sampled frames and transcripts are
sent for managed inference. Keep the converter offline with no credentials,
a private Unix socket, bounded tmpfs, CPU and memory. Do not log uploads.
Accept either max_tokens or max_completion_tokens. Streaming clients receive
buffered SSE after validation of one purchase. A length-limited
result can have no visible text when the reported output exhausts the budget.
Preserve the real usage and finish reason without retrying.
Apply the account spending limit independently. A timeout may leave a charge
pending. Reconcile it before retrying.

Review provider.json as an addition to seller.providers, preserving the
original configuration and existing provider selection. Verify an authorized
synthetic completion, token counts and price with the installed OpenAI plugin
before announcement. Check the gas guard, advertised service, named provider
and independent buyer receipt separately. To withdraw, remove only the added
provider, disconnect the seller from the inference network, stop the bridge
and revoke its dedicated key. Retain outstanding settlement records.

## Private Muse CPU probe

Use Linux x64, the Python distribution environment and the pinned
`llama.cpp-b12613-ubuntu-x64` build on both hosts. Run from the repository
root. The [source GGUF](https://huggingface.co/meta-models/Muse-Glimmer-1.5-30B-GGUF/resolve/916bf4e6737f6e99751310a7d4c569f21da516aa/Muse-Glimmer-1.5-30B-INT4-Q4_K.gguf) needs about 16 GB and the two
views together need another 18 GB. Choose a new output directory.

```sh
PYTHONPATH=python python -m distributed_runtime.muse_stage muse.gguf views
PYTHONPATH=python python -m distributed_runtime.llama_cpp_install --cache builds
```

Copy `views/tail.gguf` to `lab/tail.gguf` on the second host and copy
the complete installed `builds/llama.cpp-b12613-ubuntu-x64` directory
under `lab/builds/`. Place the scripts in `lab/`. The worker needs NumPy
and the three sibling scripts
`muse_probe.py`, `llama_cpp_executor.py` and `llama_cpp_runtime.py`.
Use a trusted private transport with clean binary stdin/stdout. Replace
the example SSH alias and directory with your own. Set a deadline on both
ends so a stalled connection cannot leave an unattended worker.

```sh
probe=python/distributed_runtime/muse_probe.py
build=builds/llama.cpp-b12613-ubuntu-x64
timeout 600 python "$probe" full muse.gguf "$build"
timeout 600 python "$probe" --trials 3 head views/head.gguf "$build" \
  ssh -T worker "cd lab && timeout 580 python muse_probe.py tail tail.gguf $build"
```

Compare `logits_sha256` and the complete `ids` arrays before interpreting
throughput. The digest always covers the 15-position numeric prompt and
all vocabulary scores in a separate pass. For a second continuation, put
`--spanish --tokens 32` before both `head` and `full`. Only token IDs are
compared for that input. Both runs use greedy decoding, 512 positions
and a single sequence. Startup includes hashing, loading, self-test and worker
startup. First-token time includes prompt evaluation. Decode includes the
FP32 transfer and reply for each subsequent token. Keep this path out
of coordinator admission, billing and automatic model selection.

## Private Qwen grouped decode

Use the pinned Linux x64 b12613 compact CPU runtime in an isolated
experiment. Give both stages the same slot budget and at least one
batch position per active request. Begin each request and prefill its
own prompt as usual, retaining the first greedy token from the tail.
Use two or four independent live request IDs in a stable order. For
each subsequent step the local calls on the two workers are

```python
states = head.probe_decode_group(ids, tokens=last_tokens).hidden
# Transfer the complete FP32 matrix, preserving the request order.
scores = tail.probe_decode_group(ids, hidden=states).logits
last_tokens = scores.argmax(axis=1).tolist()
```

Each call advances one position per request on that stage. Serialize
access to each stage. On a transport failure discard both sides of
the trial, even if the receiving stage rolled back locally. End each
request on both workers in cleanup. Use the ordinary single-request
forward path for individual controls. The grouped method is an explicit
lab API. It has no coordinator route, automatic admission, production
batching, cancellation protocol or per-user billing.

For a fixed-length run, compare every generated token ID to the serial
run of the same prompt, including the first token. Report mismatches
separately. Divide total tokens after the first token of each request
by elapsed time between completion of all prefills and completion of
all streams. Also report per-stream speed, prefill and concurrent load.
A change in aggregate throughput alone cannot establish a latency gain.

## Private node team probe

A [node team](../specs/node-teams/spec.md) divides the tokens of one request
between nodes that hold the same model. The probe compares a team of two with
the leader alone. Use Linux x64, NumPy, the pinned
`llama.cpp-b12613-ubuntu-x64` build and the same complete GGUF on both hosts.
Copy these scripts of `python/distributed_runtime` to one directory of the
second host: `llama_cpp_link.py`, `llama_cpp_team.py`, `llama_cpp_memory.py`,
`llama_cpp_guess.py`, `llama_cpp_draft.py`, `llama_cpp_runtime.py`,
`speculation.py` and `llama_cpp_team_probe.py`.

The job file holds the token IDs of each prompt, how many tokens to generate
and the tokens that end an answer:

```json
{"stops": [151645], "prompts": [{"name": "edit", "ids": [151644, 872], "tokens": 128}]}
```

```sh
probe=llama_cpp_team_probe.py
timeout 600 python "python/distributed_runtime/$probe" model.gguf "$build" \
  --rank 0 --threads 4 --job job.json --report report.jsonl \
  --peer ssh -T helper "cd lab && timeout 600 python $probe model.gguf $build --rank 1 --threads 4"
```

Replace the SSH alias, the directory and `$build` with your own. Either side
can open the connection: give `--peer` to the one that does. The members trust
the channel, so use only a private one that you control. `--small` names a
smaller model with the same vocabulary that guesses for the leader.

Each prompt runs alone, alone with guesses and twice with the team, then alone
again in reverse order. With `--memory 1024` on both sides, each member keeps up
to 1 GB of prompt rows. The runs are then alone, the team with a new prompt, the
prompt that only the helper remembers and the one that both remember. The last
two run again before the final control. `read_s` is the time to the first token.

Compare a team only with the controls around it, since the load of a shared host
changes. `same_logits` must be true in every run. `same_ids` can be false where
two tokens tie. `dismissed` tells why the leader last went on without its
helper. Two members on one host only check the results, since they compete for
the same memory.

Run `python -m unittest python.tests.test_llama_cpp_team` with
`PYTHONPATH=python` after any change. Set `MYCELLIOS_LLAMA_CPP_DIR` and
`MYCELLIOS_LLAMA_CPP_MODEL` to include the physical test. Keep teams out of
coordinator admission, billing and automatic model selection.

## Turning on the options of a divided route

A private llama.cpp route on CPU needs no option to share its nodes well. The
[summary of the measurements](STATUS_AND_EVIDENCE.md#dividing-a-model-between-cpu-nodes-summary-2026-12-25)
says what each part gives. The rest is off, because it needs memory of the nodes
or the new version in all of them. Turn it on in this order, one at a time, and
compare the answers and the times before the next one:

1. **Update every node of the route.** One from an earlier version does not start
   with the next option.
2. **Conversations that wait.** Set `runtime.llamaCppWaitingTokens` in the planner
   configuration, from 4,096 to 8,192 tokens at first. Each token takes 164 KB in
   all the layers of Qwen3-14B, shared among the nodes. The next message of a chat
   then reads only what is new, also [after its answer is
   stopped](../specs/shared-route/spec.md#an-answer-that-somebody-stops). It
   replaces `runtime.llamaCppRetainedSessions`: a configuration with both fails.
3. **[Words in advance](#words-in-advance).** Set `runtime.lookaheadTokens` to one
   fewer than the stages. They gain more with three stages or more and few chats at
   once. An automatic route guesses from repeated text alone, which helps when a
   text or a program is edited.
4. **Shared beginnings.** They need a coordinator that declares the common text,
   and the owner of the product has to decide [when a text is
   common](../specs/shared-beginnings/spec.md#what-production-needs).

[Node teams](#private-node-team-probe) stay out of the product. To go back, remove
the option and let the route start again.

## Packages for llama.cpp

The weights of a stage package can be the file that llama.cpp loads, so a node
keeps them once. From `python/`, with the pinned model:

```sh
python -B -m distributed_runtime.native_gguf_cli build --llama-cpp-view \
  --source "$GGUF" --config "$CONFIG" --destination "$FLEET" \
  --model-source "hf://$MODEL" --model-revision "$REVISION" --layers-per-stage 24
```

- The workers already ask for these packages in llama.cpp routes and probes, with
  `native_gguf_remote fetch-stage --llama-cpp-view`. Other executors refuse them.
- A package with the original names also works. It needs a second file in the
  directory of `--llama-cpp-view-cache`.
- A start reads the weights once. To know what a package is, use
  `identify_native_gguf_stage`. The executor checks the bytes right before it uses
  them, so do not add `verify_native_gguf_stage` to a start.
- A node downloads four ranges of at most 32 MiB at a time, and writes each tensor
  to its place. It needs disk for its own part only.
- To accept another family, check that its layers do not depend on their number.
  The view renumbers them from zero.

Run `test_native_gguf`, `test_native_gguf_remote`, `test_llama_cpp_stage` and
`test_muse_stage` after any change, and `tests/stage-artifact-preparer.test.ts`
for the workers. With `MYCELLIOS_LLAMA_CPP_DIR`, one of them splits a tiny model
with experts. The [measurements](STATUS_AND_EVIDENCE.md#one-copy-of-the-weights-in-each-node-2026-12-25)
have the time and the disk of a real one.

## Shared beginnings and short messages

Two options of the root shorten the time to the first token when the layers of a
model are divided between nodes. Both are off by default and the launcher does
not set them. See [how they work](../specs/shared-beginnings/spec.md).

- `--share-common-beginnings` lets a new chat begin with a copy of what a
  retained one has read. It needs `--max-retained-sessions`. It has no effect
  unless `/health` lists `copies_beginnings` in `route_abilities`. A caller declares how many of the first messages many
  users have in common with the header `X-Common-Messages`. Never forward that
  header from a client, since a faster answer reveals that the text was read.
- `--short-prefill-tokens 7` reads what a turn adds in pieces when it fits in one
  chunk. It needs a larger `--prefill-chunk-tokens` and at least two
  `--prefill-inflight-chunks`. Use it with CPU stages and compare it with zero.
  Seven tokens fit in the exact window of the pinned CPU build.

`shared_beginnings` in the session counters of `/health` tells how many chats
began with a copy. Compare the token IDs of a copied chat with those of the same
prompt on an engine without retained sessions and with the same chunk options.
Other options may round a tie differently.

Run `test_session_reuse`, `test_engine`, `test_recovery`, `test_server`,
`test_protocol`, `test_model` and the `test_llama_cpp` suites after any change.
`RUN_DISTRIBUTED_MODEL_TESTS=1` adds real stage processes.

## Words drawn by the last node

A request with a temperature needs no option. See
[how it works](../specs/sampled-words/spec.md). `route_abilities` in `/health`
lists what every node of the route can do, and it is empty when one of them runs
an older version.

- With `draws_words`, the last node draws the words. Without it, the root draws
  them from the scores of the complete vocabulary, which takes far longer.
- With `declared` and without `draws_words`, the last node cannot score words.
  Then the server answers a request that has a temperature with status 400.

An executor draws words if its last stage has `forward_scores`, or
`project_sampling_logits` for the hidden state that `forward_hidden` returns.

Run `test_sampled_words`, `test_lossless_sampling`, `test_protocol`,
`test_engine`, `test_recovery`, `test_server` and `test_llama_cpp_stage` after any
change. `test_sampled_words` runs the real loops of the stages with a tiny model
and compares each answer with the reference in plain Python.
`RUN_DISTRIBUTED_MODEL_TESTS=1` adds a real model in real processes.

## Many chats on one route

The words and the short messages of other chats go before the rest of a long
text, and several texts go one after another. See
[how it works](../specs/shared-route/spec.md). Nothing has to be turned on.

- A compact CPU stage that holds more than one request gives way. `/health` says
  so in the `interruptible` field of the stage. `--llama-cpp-uninterrupted` turns
  it off on one stage, to compare or to save about 15 MB for each request.
- `--prefill-inflight-chunks` is where the window of chunks starts. A root that
  reads one chunk at a time sends up to four times as many when the stages are
  far apart. `window_chunks` in the `prefill_window` of `/health` is the current
  value. One chunk keeps waiting for each answer. All the texts share the window if
  `route_abilities` has `holds_several`. Without it, each one has its own.
- `--max-prefill-chunk-tokens` above `--prefill-chunk-tokens` lets the root choose
  [the chunks of each text](../specs/shared-route/spec.md#each-text-has-its-own-chunks).
  Give every stage the same number, 256 at most on CPU. An automatic route does it
  for a model with experts. With other families, measure it first.
- A node with the complete model and the `llama-cpp` executor serves up to
  `--max-active-sequences` requests by turns and keeps up to
  `--max-retained-sessions` conversations. Together they fit in
  `--llama-cpp-max-sequences`. With other executors it serves one request at a
  time and keeps none.
- `--llama-cpp-waiting-tokens` lets the kept conversations wait in the RAM instead
  of in places of their own, in one node or in a route. Give the same number to
  every stage. The root then takes as many `--max-retained-sessions` as you want,
  and `--max-retained-session-tokens` up to that number. An automatic route sets
  all of them from `runtime.llamaCppWaitingTokens`.

Measure with the texts of several chats that overlap, and compare the token IDs
with those of each request alone. To see the effect of the distance on one host,
add a delay to the loopback connections in a private network namespace. That is
an emulated network, not evidence between hosts.

Run `test_give_way`, `test_prompt_order`, `test_turns`, `test_conversations`,
`test_waiting_requests`, `test_engine`, `test_sampled_words`, `test_session_reuse`,
`test_recovery`, `test_local_prefill_pure` and `test_llama_cpp_stage` after any
change. With `MYCELLIOS_LLAMA_CPP_DIR`, `MYCELLIOS_LLAMA_CPP_MODEL` and
`MYCELLIOS_LLAMA_CPP_CONFIG`, `test_give_way` and `test_waiting_requests` also
compare the bits of a real model, and `test_turns` the words of several chats and
of a kept conversation.

## Words in advance

These options of the root make the nodes of a divided model work at the same
time when few chats write. They are off by default. See
[how they work](../specs/lookahead/spec.md).

- `--lookahead-tokens` is how many guessed words may travel at once behind a
  certain one, up to 16. The certain words of other requests take their places.
  Start with one fewer than the stages, or with more when the nodes are far
  apart: the root never sends more than are worth it. It needs two stages or more
  and `--speculation off`. In the planner configuration it is
  `runtime.lookaheadTokens`. Use it only when the root runs a version that knows
  the option.
- `--lookahead-gguf-package` and `--lookahead-gguf-package-id` name the sealed
  package of a small complete model with the same tokens. It needs the
  `llama-cpp` executor. Build it with one range that covers every layer. The
  server refuses a package whose tokens differ. `--lookahead-threads` is 2 by
  default.

The small model must guess a word in less time than a stage takes. Leave it its
own CPU threads. It follows up to four requests, each with its own context.
`lookahead` in `/health` has the guesses sent and right, and the measured times of
a complete trip, a stage and the root.

Compare the same prompts with the option on and off, in turns, since the load of
a shared host changes. The token IDs must be the same. The stages of one host
compete for its memory, so expect less there than on separate hosts.

Run `test_lookahead`, `test_engine`, `test_recovery`, `test_server`,
`test_llama_cpp_draft` and `test_llama_cpp_team` after any change, and the
`python-launcher`, `launch-agent-rpc` and `auto-distribute` tests for the
launcher.
