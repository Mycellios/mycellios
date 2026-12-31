# Muse native adapter for OpenCode

This optional loopback bridge translates single tool requests to the native
text protocol. It never executes a tool. OpenCode owns authorization and
execution. Use a dedicated profile with confirmation required for side effects.
The adapter supports text only and buffers the complete upstream reply before
emitting OpenAI-compatible events. It makes no claim of model-level tool support.

Install the locked dependencies with npm ci --ignore-scripts in this directory.
Start node with the absolute path to bridge.mjs from the existing private
OpenCode Mycellios credential directory. It reads api-key for the account and
local-key for loopback. Never put credentials in the checkout. Startup requires
a credit-eligible native replica in the authenticated catalogue.

Use a separate OpenAI-compatible provider at http://127.0.0.1:41770/v1 with
the local credential, model mycellios-muse-glimmer-1.5-30b, tool_call enabled
and output limited to 4096. OpenCode supplies the session header. No managed
fallback, external image input or context trimming. Only use native account
funding with the approved tariff. Keep the existing provider unchanged.

Before activation check ownership and independent physical qualification.
First use an isolated client with one read-only test tool. Verify the call
and result, a valid receipt, matching account debit and owner reward, and
no duplicate charge on replay. An invalid response after inference may
already be billed. Reconcile it before trying again. Stop the bridge and
remove the opt-in profile to roll back. Keep receipts.
