# Point and ask

Status: plan. No code implements this spec yet. Jarvis card NOD-11815.

## Goal

The user presses one visible button, points at something on their screen, asks a
Mico about it by text or voice and reads the answer in a small window, without
switching apps or describing what they see. It is the counterpart of Mycellios
Lens: Lens points the user to a place; this feature lets the user point the Mico
at one. Reference product: the "Point and Chat" feature of Grok Bot 1.11.1.

## Interaction

1. A round Mico button stays at the screen edge on Desktop. It is the main entry
   point because most people do not discover shortcuts. A tooltip reads "Point at
   something and ask me". The user can drag it, hide it for one app or entirely,
   and reach the same action from the system tray or menu bar.
2. After a click the cursor changes and a short hint appears ("Click what you
   want to ask about · Esc to leave"). The element under the cursor is outlined
   and labelled with its app and a short text excerpt, plus the name of the user's
   chosen Mico next to the cursor.
3. A click selects it and opens a compact bar next to it for text or voice. A
   compact answer window shows the reply, the Credit cost and what was sent.
   Closing it returns to normal use.
4. A keyboard shortcut is optional, off by default and configurable in settings.
   Never rely on one default across Mac, Windows and Linux.

## Privacy and billing

- Send only the selected element: its text, the app name and a minimal amount of
  surrounding text. Never send the whole screen, clipboard contents or other
  windows. Say in the answer window exactly what left the computer.
- Selection needs the same explicit, revocable consent as Lens and never runs in
  the background. Nothing is captured before the user clicks.
- A Mico reply that costs money is charged to the user in Credits with the price
  shown before the request, like every other paid feature. Local-only answers cost
  zero. Never absorb the cost.
- Exclude shared, group, messaging, background and call contexts, as the Apps
  launch card does.
- Log state codes only. Do not store the selected content in chat events.

## Phases

1. Select and ask: button, picking mode, highlight, compact bar, answer window,
   cost and "what was sent". Read-only: the Mico answers and never acts.
2. Trust controls: per-app hiding, tray entry, optional shortcut, a clear off switch.
3. Act: the Mico may use the selection to work in other apps (draft a reply, create
   a task). Each action needs its own approval and the connections to those apps
   already authorised by the user. Out of scope until phases 1 and 2 are qualified.

## Reuse from Lens

Mycellios Lens (NOD-11705, NOD-11728) is an unpublished private pilot. Once it
ships, reuse its floating panel, its optional local shortcut listener, its
click-through status indicator on Mac, and the macOS Accessibility and Windows UI
Automation element detection it uses to recognise buttons and links. Do not
build a second screen capture or consent flow.

## Open questions

- How to identify the element under the cursor on Linux, where accessibility
  support varies, and what the fallback is (region capture with local text
  recognition).
- Which system permissions each platform asks for, and how the app explains them
  before the first prompt.
- Whether the first version uses Lens's local desktop channel only or also a web
  extension for browsers.
- Which models may receive the selection, and whether a local model is required
  for the free tier.

## Verification

Planned, not yet run: unit tests for the selection model and for the redaction of
what is sent, a Chromium check of the button, picking state and answer window in
Spanish and English, and a physical check on Mac, Windows and Linux. Report any
platform that was not tested as unavailable, never as passing.
