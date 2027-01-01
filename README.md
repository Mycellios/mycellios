<p align="center">
  <img src="assets/readme/hero.png" alt="Mycellios — Connect devices. Run AI together. A conceptual network where phones, laptops, desktop PCs and servers all contribute compute as nodes." width="1200" />
</p>

<p align="center">
  <strong>Mycellios Engine · Distributed AI inference across connected devices.</strong><br />
  Phones, laptops, PCs and servers — a network of contributing compute nodes.
</p>

<p align="center">
  <a href="#try-it-locally"><strong>Get started</strong></a> ·
  <a href="https://github.com/Mycellios/antseed-verification#review-a-change-with-muse">Review code with Muse</a> ·
  <a href="docs/DEVELOPMENT.md#multilingual-speech-through-antseed">16 Kitten voice samples</a> ·
  <a href="https://github.com/Mycellios/antseed-verification#free-access-and-staking">Kokoro Free and staking</a> ·
  <a href="docs/ARCHITECTURE.md">Architecture</a> ·
  <a href="docs/STATUS_AND_EVIDENCE.md">Project status</a> ·
  <a href="CONTRIBUTING.md">Contribute</a> ·
  <a href="https://github.com/Mycellios/agent">Mycellios Agent</a>
</p>

<p align="center">
  <a href="https://github.com/Mycellios/mycellios/actions/workflows/public-quality.yml"><img src="https://github.com/Mycellios/mycellios/actions/workflows/public-quality.yml/badge.svg?branch=main" alt="Public quality gates" /></a>
  <a href="docs/DEVELOPMENT.md"><img src="https://img.shields.io/badge/Node.js-24%2B-3b4d35?style=flat" alt="Node.js 24 or newer" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-PolyForm%20Shield%201.0.0-ad7a48?style=flat" alt="PolyForm Shield 1.0.0 license" /></a>
</p>

## Mycellios Engine

Build on the coordinator API, contribute a compute node or explore how one model
can run across multiple devices. For Micos, personal AI agents and the desktop
app, visit [Mycellios Agent](https://github.com/Mycellios/agent).

### Try a task in the browser

Open [Mycellios Agent](https://www.mycellios.com/agent/) and paste this made-up note:

> Lina will send the deck on Monday. Correction, Thursday. The venue is still
> undecided. List the current commitment and what is still open. Take no action.

A good answer says Thursday and leaves the venue undecided. You can stop if it
asks you to sign in or shows a price. If you create an account and the form asks
how you heard about us, `GH-A` tells us it was this README.

## One model. Shared compute.

Mycellios is designed around a network of contributing devices: phones,
laptops, desktop PCs and servers all have a place as compute nodes. Each node
contributes according to its resources and compatible runtime.

Large models can need more memory than one device can provide. The approach
is to divide a supported model into smaller parts and assign each part to a
participating node.

Within the network, a coordinator selects compatible nodes and assigns model
work. Participating nodes execute that work and exchange intermediate results.
Together, they produce one streamed response.

The name comes from **mycelium**: many connected parts working as a network.

> **In development.** Start with the local demo to explore the coordinator and
> API flow. The next validation milestone is a reproducible route across two
> physical computers. See [project status](docs/STATUS_AND_EVIDENCE.md) for the
> current capabilities, measurements and limitations.

## How it fits together

<p>
  <img src="assets/readme/how-it-works.png" alt="Illustrative model allocation: a model is divided into parts A, B, C and D, assigned to a phone, laptop, PC and server node within a distributed mesh. Other peer nodes remain available. Each participating node runs its assigned part rather than loading the whole model." width="1200" />
</p>

The illustration focuses on model placement: participating nodes hold their
assigned parts, while other peers remain available. Device support depends on
the hardware and runtime; verified capabilities are listed in
[Status and evidence](docs/STATUS_AND_EVIDENCE.md).

| Part | Its job |
| --- | --- |
| **Compute nodes** | Contribute resources, run assigned model stages and exchange intermediate results. Phones, laptops, PCs and servers share this role in the network vision. |
| **Coordinator** | Plan the model split, prepare the route and supervise its lifecycle. |
| **Execution records** | Capture the details needed to inspect, debug and evaluate a run. |

For the technical design and trust boundaries, read the
[architecture](docs/ARCHITECTURE.md) and [security guide](docs/SECURITY.md).

## Use Mycellios through AntSeed

[Check our live offers and copy the pinned requests](https://github.com/Mycellios/antseed-verification#check-availability-and-cost) from a local AntSeed buyer. Each example selects Mycellios directly. Check your budget before running a paid example.

- **Code review** · Ask [Muse Glimmer 1.5](docs/DEVELOPMENT.md#try-muse-through-antseed) for a failing test and a fix. Use public code only. A rented GPU in China processes the request and Mycellios retains responses for settlement and replay.
- **Voice prompts** · [Listen to Kitten in 16 languages](docs/DEVELOPMENT.md#multilingual-speech-through-antseed) for free, then [make your own WAV](https://github.com/Mycellios/antseed-verification#make-a-multilingual-voice-clip-with-kitten) with a paid request.
- **Spanish speech** · [Try Kokoro Free](docs/DEVELOPMENT.md#try-spanish-speech-through-antseed). You choose whether to switch to paid Kokoro when you reach the free limit.

## Try it locally

**You need:** Node.js 24+ and npm 10.9.8. Python 3.12 and the selected runtime
dependencies are needed for Python model stages; see the
[development guide](docs/DEVELOPMENT.md) for setup details.

```bash
git clone https://github.com/Mycellios/mycellios.git
cd mycellios
npm ci
npm run doctor
npm run demo
```

The demo uses a **mock worker on your computer**. It demonstrates the coordinator
and API flow; it does not run a model across GPUs or measure network performance.

A normal clone builds the engine and public site independently. Develop the
application in [Mycellios Agent](https://github.com/Mycellios/agent).
[Coordinated builds](docs/DEVELOPMENT.md#agent-source-and-releases) fetch one
reviewed Agent commit and verify the exact application tree before packaging.

**Ready to work with two computers?** Follow the
[two-host quickstart](docs/TWO_HOST_QUICKSTART.md). It covers prerequisites,
private connectivity, configuration, preflight checks and the native route.

<details>
<summary><strong>Check the example configuration without launching workers</strong></summary>

```bash
npm run preflight:two-host -- --config config/auto-distribute.two-host.example.json --json
```

The checked-in example uses placeholder addresses and should report
`dryRun: true`. A valid configuration is not evidence of a successful physical run.

</details>

## Where the project stands

Mycellios separates implementation from measured results. Automated checks and
single-host runs do not establish performance across physical machines.

The full capability inventory and evidence boundaries live in
[Status and evidence](docs/STATUS_AND_EVIDENCE.md). The
[roadmap](docs/ROADMAP.md) explains the next gates and their acceptance criteria.

### Compute economy & blockchain

The design connects compute usage with contributor accounting and verifiable
execution records. **There is no launched public Mycellios token or active
on-chain contributor settlement.** Current compute credits are internal,
non-monetary, non-transferable and non-withdrawable. Read the
[economic and token status](docs/STATUS_AND_EVIDENCE.md#economic-and-token-status)
for the current scope and future readiness gates.

## Find your next step

| I want to… | Start here |
| --- | --- |
| Understand the design | [Architecture](docs/ARCHITECTURE.md) |
| Check what has been verified | [Status and evidence](docs/STATUS_AND_EVIDENCE.md) |
| Prepare two computers | [Two-host quickstart](docs/TWO_HOST_QUICKSTART.md) |
| Use the HTTP API | [OpenAPI contract](docs/openapi.yaml) |
| Work on the code | [Development](docs/DEVELOPMENT.md) · [Contributing](CONTRIBUTING.md) |
| Report a security issue | [Security policy](SECURITY.md) |
| Browse all documentation | [Documentation map](docs/README.md) |

## Build with us

Contributions to the runtime, documentation and reproducible experiments are
welcome. Read [Contributing](CONTRIBUTING.md) before starting, or
[open an issue](https://github.com/Mycellios/mycellios/issues) to discuss a bug or idea.

Mycellios is source-available under the [PolyForm Shield License 1.0.0](LICENSE):
you may use, modify and share it, but not to build a product that competes with
Mycellios. Versions published before this change remain under their original
licenses. Code that came from other projects keeps its own license; see
[third-party notices](THIRD_PARTY.md).
