# demo-video sidecar

The Mycellios demo-video recorder: an isolated, internal render service. It
records real product demo videos from a short JSON screenplay. A headless
Chromium drives the live web app. Each step is captured as real motion and
composed into a polished MP4 in 16:9, 9:16 or 1:1, with captions, a camera
that follows the action and an optional neural voiceover (Supertonic 3, runs
locally).

This folder is a packaging context, not an npm workspace member. It has its
own `package.json` and `package-lock.json` (Playwright, sherpa-onnx-node and
zod pinned exactly) and is never imported by product code. The coordinator
reaches it only over HTTP (see `src/coordinator/managed-demo-video*.ts`). It
ships as a container image.

The service queues jobs, renders each one in its own process with a time
limit, and only lets the browser reach public internet addresses. The
`bin/demo-video.mjs` CLI runs one screenplay locally. It is also the engine
behind the repository's promo videos: `npm run demo:*` at the repo root runs it
through `scripts/demo-video/cli.mjs`, which installs this folder's locked
dependencies on first use and writes to `runtime/demo-video/`. There is no
second copy of the engine.

## Local run

```sh
npm --prefix sidecars/demo-video ci
npx --prefix sidecars/demo-video playwright install chromium   # once
npm --prefix sidecars/demo-video run example   # renders examples/task-board
```

From this folder, `node bin/demo-video.mjs my-screenplay.json --base
https://app.example.com --formats 16x9,9x16` renders any screenplay. Outputs go
to `demo-video-out/<title>/`. Run it with no arguments to see every option. The
screenplay format is defined in `src/engine/schema.mjs`;
`examples/task-board/screenplay.json` is a complete example.

CLI options: `--base <url>`, `--serve <dir>`, `--dev`, `--out <dir>` (default
`$DEMO_VIDEO_OUT_DIR` or `./demo-video-out`, then the title's slug), `--fps`,
`--gif`, `--formats`, `--workers`, `--width`, `--grain`, `--voice` /
`--no-voice`, `--no-audio`, `--ffmpeg`, `--capture-only`, `--render-only`.
The voice model cache is `$DEMO_VIDEO_TTS_DIR` (default `~/.cache/demo-video/tts`).

### Dev mode (`--dev`)

`--dev` records this checkout's running Mycellios Dev (start it with
`npm --prefix src/agent run dev:desktop -- --headless`). It reads that stack's
loopback URL and throwaway `@mycellios.invalid` account from
`~/.mycellios/development/<profile>/` (`MYCELLIOS_DEV_HOME` overrides the
folder), then signs the capture browser in before the first page loads.

The dev code is `cli/dev-stack.mjs`, imported only by `cli/main.mjs` and only for
`--dev`. It reaches the engine through the generic `prepareContext` capture
option, which the render service never sets: `src/service/run-job.mjs` passes a
fixed option list, the request schema has no matching field (unknown fields are
dropped before a job is stored), and the image build excludes `cli/`.
Third-party blocking and scene-URL limits stay on in `--dev`; the tours need
no relaxation. `test/dev-path.test.mjs` covers all of this.

## Render service

The service has a single client: a trusted backend. That backend
authenticates with a shared token and names the account each job belongs to.
End users never reach the service directly.

| Method | Path | |
|---|---|---|
| `POST` | `/v1/jobs` | `{url, screenplay, formats?, voice?, quality?, maxBytes?}` → `202` with the job (`200` for a repeated `Idempotency-Key`) |
| `GET` | `/v1/jobs/:id` | status (`queued`, `running`, `succeeded`, `failed`), phase, error, files (each with its `bytes`) |
| `GET` | `/v1/jobs/:id/files/:name` | download an output (`video-16x9.mp4`, `captions.vtt`, …) |
| `DELETE` | `/v1/jobs/:id` | cancel or delete |
| `GET` | `/healthz` | liveness, no auth |

Every `/v1` call needs these headers:
- `Authorization: Bearer <token>`
- `X-Tenant-Id: <account id>` (letters, digits, `_` and `-`)

A tenant only ever sees its own jobs.

Optional request fields and headers:
- `Idempotency-Key` header: a repeated key returns the same job instead of
  starting another render. Reusing a key for a different request is a `409`.
  Billing clients should always send one. The same body under a known key is
  answered before the site's DNS is checked, so a retry still finds its job
  when DNS is down.
- `quality`: `master` (default; 2560x1440 for 16:9) or `web` (1080p at most).
- `maxBytes`: a size ceiling for each MP4, between 1 MiB and 1 GiB, for
  example to fit a chat attachment limit. The encoder caps its bitrate to
  match. A video too long for the ceiling fails with a clear error.
- `maxDurationMs`: a hard ceiling (1000 to 180000) on the video's length. A
  recording that comes out longer fails with `the recording ran longer than
  quoted`, after capture and speech but before the render. Failed jobs do not
  count toward the stored-jobs cap.

### Run it

```sh
docker build -t mycellios-demo-video sidecars/demo-video
docker run -d --name demo-video \
  -e DEMO_VIDEO_TOKEN_FILE=/run/secrets/demo-video-token \
  -v /path/to/token:/run/secrets/demo-video-token:ro \
  -v demo-video-data:/data -p 127.0.0.1:8080:8080 \
  --memory 4g --cpus 4 --pids-limit 512 --security-opt no-new-privileges \
  --security-opt seccomp=deploy/seccomp-chromium.json \
  mycellios-demo-video
```

Run `docker run` from `sidecars/demo-video` so the seccomp path resolves.

Chromium's renderer sandbox is always on. Inside a container it needs user
namespaces, which Docker's default seccomp profile blocks.
`deploy/seccomp-chromium.json` is Docker's default profile (from
`moby/profiles`, Apache-2.0) with only `clone`, `unshare` and `setns` allowed.
Prefer that profile over `seccomp=unconfined`.

Pass the token as a file. A variable stays readable in the process's initial
environment even after the server removes it from its own copy.

| Variable | Default | |
|---|---|---|
| `DEMO_VIDEO_TOKEN` / `DEMO_VIDEO_TOKEN_FILE` | required | shared service token, at least 32 characters |
| `DEMO_VIDEO_CONCURRENCY` | CPUs / 4 | renders running at once |
| `DEMO_VIDEO_MAX_QUEUED` | 50 | waiting jobs before `429` |
| `DEMO_VIDEO_MAX_PER_TENANT` | 3 | queued or running jobs per account |
| `DEMO_VIDEO_MAX_STORED_PER_TENANT` | 20 | jobs kept per account, finished ones included |
| `DEMO_VIDEO_JOB_TIMEOUT_MS` | 600000 | hard limit per render |
| `DEMO_VIDEO_RETENTION_HOURS` | 24 | finished jobs and videos are deleted after this |
| `DEMO_VIDEO_TRUSTED_HOSTS` | none | comma list of `host` (ports 80/443) or `host:port` entries that may resolve to private addresses, such as a staging app |
| `DEMO_VIDEO_MAX_EGRESS_BYTES` | 512 MiB | traffic cap per recording |

### Isolation

- **Network:** the recording browser reaches the web only through a per-job
  egress proxy.
  - The proxy resolves every hostname. It allows only public IPv4 and global
    unicast IPv6 addresses, and connects to the exact address it checked.
  - Chromium does no DNS of its own.
  - Only ports 80 and 443 are allowed.
  - QUIC, non-proxied WebRTC and service workers are disabled.
  - Scenes always navigate within the recorded site, never to another site or
    to `file:`.
  - By default the page may load only from its own host and port
    (`allowThirdParty: false`). The proxy enforces this, so redirects and
    WebSockets are covered too.
- **Processes:** each job runs in its own process group with a scrubbed
  environment. It never sees the service token. It is killed when it exceeds
  its time limit. Chromium runs with its renderer sandbox.
- **Size:** a video lasts at most 180 s. Captured pixels, frames in memory,
  the bytes a page may download and the jobs stored per account are capped.
  Tenants see only errors about their own screenplay or site; operator
  details go to the log.
- **Input:** screenplays have hard bounds (scenes, actions, text lengths,
  durations, viewport, fps). Brand colors must be literal colors. Captions and
  names are rendered as text, never as markup.
- **Data:** intermediate stills are deleted after each job. Outputs are deleted
  after the retention window (default 24 h). A backend that bills on the
  result must verify and fetch it well within that window, and should
  `DELETE` the job once it holds the output: finished jobs count against the
  per-account stored-jobs cap until then.
- **Output size:** every output's byte size is recorded in the job view
  (`files[].bytes`). A render whose MP4 exceeds `maxBytes` fails instead of
  succeeding with an oversized file.

To scale out, run more containers behind the backend, each with its own data
volume and its own job ids. A shared queue is the next step when one backend
needs to spread jobs across containers.

## Tests

```sh
npm --prefix sidecars/demo-video test
```

This is `node --test`, not the root vitest run.

The suite covers the address checks, the egress proxy, the API contract and a
real end-to-end render. That render checks a page's requests to an untrusted
loopback address are blocked.

## Licenses

The fonts are bundled under the SIL Open Font License; see
`src/engine/assets/FONT-NOTICE.txt`. The voice models are downloaded from the
pinned sources in `src/engine/voice-models.json`.
