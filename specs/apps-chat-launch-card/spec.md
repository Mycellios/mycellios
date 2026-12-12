# Apps chat launch card

The built-in video studio supports free local rendering on a connected Desktop
and a separate option to request a managed AI video price. General app hosting
and pricing of arbitrary app launches remain outside this integration.

Step 1 lives in `src/agent/packages/contracts/src/app-{manifest,validation}.ts`
(`launch` block, optional, same strict schema) and `src/agent/scripts/apps/bundle.ts`
(thumbnail size and format). This step validates definitions only.
Step 2 is `src/agent/apps/web/src/components/AppLaunchCard.tsx` (+ `app-launch-card-model.ts`),
built from the Agent kit (`@mycellios/ui-web`): it takes the declaration, suggestions, the
host's quote and balance as props and reports values plus the approved ceiling; it does no RPC.
Verify it with `npx vitest run apps/web/src/components/AppLaunchCard.test.tsx` and
`node scripts/verify-app-launch-card-ui.mjs` from `src/agent`. Chromium checks the actual
offer and chat component in Spanish and English on desktop and mobile. Only the answer
transport is stubbed for the studio. Synthetic cards cover additional quote states.

## Private chat and execution

The owner's private chat can open the studio directly with `/video [topic]` or by
asking to open it by name. The Mico can also suggest a look and offer the card with
`offer_app`. Both routes pause the same run. Only its owner may answer through
`answerRunInput`. The server builds the declaration and checks the values and
exact maximum. The most recent card wins, including a dismissal.

A connected Desktop advertises `animationVideo: 1` and an opaque identity derived
from the authenticated host session. The offer digest binds this identity and the
declaration. A different computer or a restarted connection requires fresh review.
Exclude shared, group, project, messaging, background, webhook and call contexts.
Set `MYCELLIOS_APP_LAUNCH_CARDS=false` to disable the studio. Without a capable
Desktop, `true` explicitly enables an illustrative demo with no execution or charge.
Developers may combine that flag with `MYCELLIOS_ANIMATION_ENGINE_DIR` set to the
absolute path of `scripts/animation-video` for local CLI rendering.

The Desktop build stages the engine, fonts, licenses and Three.js. On first approved
use Desktop prepares its local voice and downloads the standalone encoder for its
platform. Verify both the compressed stream and the decoded binary against
`apps/desktop/src/animation-encoders.json`, and recheck the cached file on reuse.
The hidden, sandboxed Chromium window has no preload, accepts only the built-in
stage resources and receives scene data as JSON. Only a validated plan goes to
Desktop and only the finished MP4 and its receipt come back. A cancellation stops
the render. The local voice offers Natural, Grave and Suave. The MP4 uses H.264 video with Rec. 709 color and AAC audio at 48 kHz
with or without the film finish. The requested length is a ceiling (voice sped up at most 1.3x, otherwise
`too_long`) and the file is capped under the chat attachment limit. The offer then carries
`engine: "local-animation"` with a zero price, and `render_animation` (adapters
`animation-launch.ts`) reads the approval stored on the run's card, re-checks its digest, takes
every setting from it and only the scenes (and the style, if they chose Automatic) from the
model, and attaches one MP4 per run using a unique artifact nonce. Local rendering
costs zero Credits. Usual model charges for the chat still apply.

Device models can use the two local tools on video turns within their twelve-tool
budget. They have no paid option. On approval, the device model receives only the
approved brief and writes a JSON storyboard in a temporary turn without tools,
history or cloud fallback. The executor validates the completed response, uses
the studio's own animated motifs for 3D and calls the renderer itself. It confirms
delivery only after the MP4 is attached. A malformed or interrupted draft never
appears in chat and cannot trigger a render.
The optional AI price button appears only for the run user's own managed connection
with a live text-to-video offer. A `requestVideoQuote` answer carries a zero ceiling
and allows only a separate price request using the topic and style. Opening
the card directly and requesting a price both bypass model inference. The managed
media card handles the model, duration and price approval. Its existing bounded
purchase, idempotent receipt and recovery rules apply. A dismissal, a local choice,
an unavailable provider or a failed render cannot authorize paid work.

Scene pictures: each scene may carry `art`, an SVG the Mico draws itself (no image model, no
cost). `art.mjs` validates it before any process starts: fixed root and `viewBox` (1000x1000),
an element and attribute allowlist (shapes, gradients, clip paths; no text, styles, images,
filters, scripts or links), no entities or comments, `url(#id)` references only, 12,000
characters per scene and 60,000 in total. The stage draws it once as an image into a bitmap
(an `<img>` runs no script and loads nothing), frames it per style, pushes the camera in
slowly and crossfades scenes; a picture that fails to decode, or no picture, falls back to the
style's built-in motif. Widescreen puts the picture left and the words in a right column.
Agent web has no Storybook; the landing Storybook only covers `landing/src/ui`, so the
fixture page is the visual catalog for this card until the two kits are unified. Extends `specs/apps-standard/spec.md`
(`mycellios.app/1`) and reuses the approval pattern of
`specs/agent-media-price-approval/spec.md`.

Desktop renders the picture with Three.js where WebGL is available. The CLI uses
headless Chromium. Both compose the picture into the 2D stage.
Depth layers become textured planes under a perspective camera (real dolly and parallax) with
floating light motes, and in the 3D style a scene without a picture gets one of six lit motifs (crystal
with rings, ring of cubes, iridescent torus knot, spiral galaxy, synthwave terrain, atom), rotating from
one scene to the next. Metallic materials reflect a built-in room environment (official `RoomEnvironment`,
no files or network). With the film finish on, those motifs also get bloom and a faint lens fringe from
the official Three.js post-processing addons, and the camera sways slightly by hand; pictures are never
bloomed. The addons are staged from `three/examples/jsm`; if they fail to load, the plain render is used. Without `three`, or without
WebGL, the 2D drawing is used and the render log says so. Motion blur samples three instants only
while something moves fast (a cut or a camera punch), which keeps a Three.js render at about 3.5x
real time (bloom and the addons add cost to motif scenes).

The card's Style field is a gallery of twelve looks (2D, 3D, Cartoon, Noir,
Synthwave, Galaxy, Glass, Paper, Pop art, VHS, Forest, Red noir), each a base drawing style plus
overrides (palette, subtitle colors, film finish, bloom and, in 3D, a fixed motif) defined as plain data
in `scripts/animation-video/looks.mjs`. The tiles are real frames of the engine drawn from
`scripts/animation-video/look-samples/<id>.svg` (the same lighthouse in every look so they compare);
regenerate them with `node scripts/animation-video/make-look-thumbnails.mjs`. The
Mico offers the card whenever a video comes up, preselects the look that fits the topic through
`suggestions.style` and says why; after approval it is told the look's art direction
(`LOOK_ART_DIRECTION`). The adapter list (`ENGINE_STYLES`), the card list (`DEMO_VIDEO_STYLES`) and
`looks.mjs` must list the same ids; a test checks it.

The browser loads a silent three-second WebM sample only when a person opens the
viewer. It matches the chosen aspect ratio and uses the same stage and film finish.
Buttons, arrow keys and horizontal swipes browse without changing the draft. The
bottom of the video stays available for seeking. Applying a sample changes only
the style. A missing codec falls back to the WebP and reduced motion disables
autoplay. Each sample and poster is capped at 200 KB. The three Spanish voice
samples use the renderer's speaker and speed presets. Regenerate the MP3 files
(up to 64 KB each) and shared transcript with `node scripts/animation-video/make-voice-samples.mjs`.
All sample paths come from the web host's allowlist. The manifest never supplies
video or audio URLs. Samples call no model and never submit the card.

The stage measures each title with its loaded font, balances lines in its own area,
and keeps subtitles to two lines per phrase (`text-layout.mjs`). Landscape
illustrations fill the frame height beside the title and narration. The camera cuts to a new framing with an overshooting
punch-in every ~2.4 s of narration (layers shift by depth during the cut) and scenes change with a
whip, zoom-through, flash or fade (per style; blurred when the finish is on) instead of a plain
dissolve. Vertical videos keep titles below the top bar and subtitles above the bottom
caption/button zone (`capBottom` 330 px). With music on, a soft synthesised whoosh sits under each
scene cut. The Mico is told to write one short sentence per scene, a new scene every 3 to 5
seconds, and to draw in a flat, saturated, lightly shaded explainer look.

Finish and subtitles: two card switches, on by default and not part of any price. `subtitles`
shows a few words at a time with the spoken word lit (timed by each word's share of the scene's
narration, since the voice reports one length per scene). `finish` is the film finish: frames
average three instants of a half-frame shutter (motion blur), soft out-of-focus lights drift in
front, and ffmpeg adds a light grade, a glow on the highlights only, a vignette and per-frame
grain, tuned per style. It costs about twice the render time. Top-level `<g>` layers of a
picture (or three bands of paint order when there are more than four) are split by `art.mjs`
and move at different speeds as the camera pushes in; each layer keeps the shared definitions.

## Goal

Any Hifa app can be offered inside a chat as **one visual card with settings**, like a
mini page: the person sees what the app will do, adjusts a few options (or leaves the
defaults), sees the real price and launches it with one button. The chat draws the card
from what the app declares; apps never ship their own markup or code for it. The same
declaration powers the full app screen, so the card and the app never disagree.

## Behavior

1. During a conversation the Mico may offer an app (`offer_app`: app ID, version, optional
   suggested values taken from the conversation). The person can dismiss the offer; nothing
   starts or is charged.
2. The card shows, in this order: title and one-line summary; the main field (usually a
   prompt), prefilled from the conversation or empty; one visual section per declared group
   (for example "Style", "Voice and format"); a collapsed "More settings" group; the price
   line; and one primary action. With every required field filled (defaults count), the
   person may launch without touching anything.
3. Choice fields may show thumbnails and a short description per option, and may include an
   explicit **Automatic** option ("let the AI decide"). Automatic is a visible, selectable
   value, never a hidden default for consent or spending.
4. Changing any field that affects cost re-quotes through the app's declared read-only quote
   action. The action is enabled only with a ready quote and a balance that is unknown or
   enough; a failed quote or balance read shows "unavailable", never a guessed price or zero.
5. Launching sends the validated values, the quote and the maximum the person approved. The
   host re-quotes at execution and refuses any price above that maximum (`price_changed`),
   exactly as media approvals do. Without enough Credits the card offers a top-up and waits.
6. After launch the card becomes the run's progress and result view (step status, artifact
   results from the existing `step` and `result` components) with a link to open the full app.
7. A Mico-suggested value is only a suggestion. The person sees every value that will be
   used, and edits are theirs; suggestions never count as approval.

## Manifest extension

An optional `launch` object (strict, validated with the same schema and semantic validator;
unknown keys rejected). Apps without it are unchanged and are simply not offered as a card.

| Key | Meaning | Bounds |
| --- | --- | --- |
| `version` | Card protocol, `"1"` | exact |
| `summary` | One line under the title | ≤ 160 chars |
| `primary` | Input ID of the main field | must exist, `text` or `choice` |
| `sections[]` | `{id, label, collapsed, fields[]}` in display order | ≤ 4 sections, ≤ 12 visible fields, ≤ 24 total |
| `presentation` | Per input: `default`, `auto` (adds the Automatic option), `unit`, `step`, and per option `{description, thumbnail}` | description ≤ 120 chars; thumbnail is a bundled PNG/WebP ≤ 200 KB, hash-bound like other resources |
| `quote` | `{step, inputs[]}`: the one task step the host prices and the inputs that feed that price | `step` is a task; `inputs` ≤ 16 and must include every input bound to that step |
| `submit` | `{label, step}`: label and the workflow's entry task | label ≤ 40 chars; `step` must be the entry |
| `locales` | Optional `es`/`en` label overrides for every user-visible string | same bounds as the base text |

As built: `default` may also be `{auto: true}` to preselect Automatic (needs `auto` on a
`choice`); `presentation` is keyed by input ID and option details by the option's exact
text; a thumbnail is the ID of a bundled `assets/*.png|webp` resource, so it is covered by
the manifest hash, and the bundle check enforces ≤ 200 KB and real PNG/WebP bytes. The card
cannot collect artifact inputs. v1 prices one step per card (`quote.step`).

Rules: `default` must satisfy the input's own type and bounds; `auto` is allowed only on
`choice` fields; a required input with neither default nor Automatic must be filled before the
action enables; every declared input stays visible somewhere (card or full app), as the Apps
standard requires for inputs. No custom HTML, scripts, iframes, expressions or remote URLs;
thumbnails are bundle files only. The frozen manifest hash includes the `launch` block, so a
published version's card is immutable.

### Resolving Automatic

For future paid launches, Automatic must be resolved before quoting. The Mico (or the app's
declared planner step) proposes a concrete value inside the field's bounds, the card shows it
as "Automatic → <value>" with the real price, and the stored input snapshot records
`source: auto`. A value outside bounds is rejected server-side. For free local animation,
the person can explicitly leave style selection to the Mico. It then chooses one of
the twelve supported looks, with the zero ceiling and all other settings unchanged.

## Hosted web apps

Hosted web apps (the iframe bundles with platform capabilities such as `video`) may declare
the same `launch` block in their hosted-web manifest. Submit calls the declared capability
through the platform; the web app is never rendered inside the chat, and the card links to the
app for the full experience. Which capabilities may be started from a card, and their quote
actions, are fixed by the platform and reviewed per capability. Whether a hosted app could be
embedded inline is **not** part of this standard.

## Security and accounting

- The card collects values only; it executes no app code. Values are validated server-side
  against the manifest's bounds on every submission; client checks are convenience.
- The answer is bound to the authenticated user, conversation run, app ID, version and
  manifest digest. A new version needs a new offer and a new answer.
- Model-supplied suggestions and `auto` proposals are untrusted input. They cannot manufacture
  approval, raise the approved maximum or pre-select consent items (cloud fallback, artifact
  transfer, spending beyond the run budget); those stay unchecked and explicit.
- Spending follows the Apps standard: integer microunits, authorized quote before paid
  dispatch, idempotent purchase key, uncertain execution recovered only by reading the same
  key, never retried or moved. Hold, settlement and receipts are unchanged.
- Offers expire with the conversation run; launching twice reuses the same idempotent
  operation. The card shows user-visible text escaped; thumbnails render at fixed size.
- Accessibility: keyboard-complete, labelled controls, focus without halos (shared UI policy),
  reduced motion, flat fills, narrow-screen layout. Agent controls come from
  `@mycellios/ui-web`.

## First app: video studio

The card shows `topic`, `style` (including Automatic), `format` (portrait, square or
landscape) and `seconds` (10–90 whole seconds, default 30, buttons adjust by 5).
More settings groups `voice`, `music`, `subtitles` and `finish`. The server validates
the same bounds and only accepts a zero rate for a local engine.
The website recorder has its own approval and price. The AI option creates a
separate text-to-video job. Voice, music, subtitles and finish apply only to the
local animation.

The built-in studio uses one fixed host capability. Apps v1 stays out of live
services until the general host boundaries in the Apps standard are qualified.

## Verification

Check the contract and bundle tests, the offer, answer commit and local animation tests,
and the Chromium verification above. From the root run
`node --test scripts/animation-video/animation-video.test.mjs`. From `src/agent`
verify animation-host, animation-encoder, animation-launch, media-approval,
mycellios-media-provider and media-generation-tools. Qualify a real Desktop render
and its attachment separately from fixtures and payment simulations.

## Not decided

- Whether the full app screen reuses the card component or only its declaration.
- Locale handling beyond `es`/`en`.
