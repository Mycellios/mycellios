# Automatic model backup

An owner can enable automatic model switching for an individual Mico under
Settings, Micos. The Mico uses the ordered backups configured under Models.
Existing Micos ask for approval until the owner enables the preference.

An eligible Pi turn continues with its saved conversation and completed tool
results. Switches require a compatible configured model and a valid run lease.
The selected model remains attached to that turn when it later resumes.
A new turn uses the configured primary and can switch again. A native Claude
Code quota failure can switch before any work starts, subject to the existing
first-attempt, image and outside-message checks. Shared, group and external
conversations retain their existing policies.

Skipping an existing backup question ends its waiting run and closes the
question. Approval still requires the owner and the offered action.

Check the preference scope, the run model recorded after a switch, the
retained checkpoint, the absence of repeated tool effects, and cancellation
from both legacy provider approval cards.
