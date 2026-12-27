# Coordinated Mycellios releases

Coordinated releases give Agent web, the coordinator and the public Desktop
installers one product version and an exact source revision. Engine pins a
reviewed Mycellios/agent commit and its tree in `config/agent-source.json`.
The version bot prepares Desktop in a disposable workspace and seals the new
version and full application tree in `config/agent-release.json`. A protected
main commit that increases this version is the release candidate. Each product
build verifies the assembled tree before use. Legacy revisions use the Desktop
manifest for version lookup.
Other commits can still pass CI or build self-host images without producing a
public product release. Android shows the same visible version as Desktop while
its separate increasing versionCode keeps upgrades monotonic; the signer stays in
place.

## Delivery

1. A push to main starts the notes workflow. If the previous version is still
   publishing, the notes stay on main. The successful deployment wakes the
   workflow to check the latest main again. It prepares and merges a version PR
   when notes are waiting and the current release is public on web and Desktop.
   The workflow requires real CI on the version PR and checks the current base
   before merging. Its repository-scoped credential (a fine-grained personal
   access token or a GitHub App token) emits a main push event.
   The default workflow token suppresses that event.
2. The workflows for that push build the hosted images and the Linux, macOS and
   Android packages from the exact revision while CI runs. Windows publisher
   signing and self-host image publication wait for CI. Installer publication
   requires successful CI on the same revision and successful image publication.
   Existing package receipts, immutable version artifacts, main/version checks
   and host-side Android signing apply.
3. The registered deployment workflow requests Jarvis promotion with its existing
   main-push GitHub OIDC claim after CI and image publication. Installer
   publication and verification continue in parallel in their own workflow.
   Jarvis owns promotion, approval, rollback and health checking. A manual image
   build cannot promote.
4. The deployment run waits for Jarvis to report `deployed` for the exact commit.
   When Jarvis reports `needs_human` for that commit, the polling step fails
   immediately and leaves the decision with the operator. This releases the
   deployment queue without approving, retrying or cancelling the intent.
   A full database restore can exceed the public probe window. Start that
   window after promotion, then confirm the exact revision at the coordinator
   and both the revision and shared version at Agent readiness. Installer
   verification runs separately. Release notes still require
   both web and Desktop readiness before preparing the next version. A web
   rollback leaves the installer result visible as a separate stage.

## Web and server changes during installer publication

Agent web source and the landing can ship through Jarvis on a protected main
push without building installers. The hosted images retain the current product
version. Identify a web deployment by its exact revision, since two web builds
may have the same version. Agent API, worker and the server executor retain
their existing delivery path.

Review the cumulative diff from the version commit, including the actual files
behind the Agent pin. Server-only changes can retain their notes. Web changes
keep the normal path to the next Desktop release because the packaged client
also consumes the UI. A web deployment never advances the installer catalog.

When the pending tree also contains native or shared code, review compatibility
with installed clients before recording a checkpoint in `config/web-release.json`.
Pin the version commit and the exact reviewed snapshot on main. Check the API
contract, migration history, dependencies, native fallbacks and QA references.
The checkpoint covers only that snapshot for that product release. Subsequent
changes must independently fit the hosted rules. A new mixed delta needs a new
review or a coordinated release. Never move an existing tag or replace an
installer to publish the web.

Documentation-only pushes leave an already queued hosted deployment eligible.
Changes to release inputs invalidate the queued candidate.
The hosted job builds immutable images and requires the exact CI summary.
Agent and coordinator must be healthy on the same known ancestor. Normally this
is the product commit or an eligible hosted revision. A reviewed checkpoint
may also pin an earlier public product commit as a starting point when web
promotion has lagged behind the version commit. Check Jarvis for any operator
hold before proceeding. The same deployment queue, candidate QA, approval,
health and rollback checks apply. After promotion verify the exact revision
on both services and the expected Agent version.

Neither hosted check depends on the installer catalog. For example, when the
servers run 0.151.0 and Desktop still offers 0.150.1, a server fix can ship as
0.151.0. Preparing the next product version still requires a matching Desktop
catalog and healthy services. Installer recovery accepts a verified hosted
revision for the serving web baseline while Android provenance remains tied
to the commit that introduced the corresponding product version.

## Retrying a hosted release after rollback

Check the Jarvis intent before retrying. If promotion reached production and
Jarvis rolled it back, rerunning the original workflow returns the existing
intent. Wait for rollback to finish and confirm the restored revision on Agent,
the worker and the coordinator. Correct the cause and verify it before submitting
a new protected main revision. Check the cumulative product diff again and keep
the current product version for an eligible hosted change. The new revision
requires its own CI, immutable images and Jarvis promotion. Confirm the final
Jarvis result as well as public readiness, since a healthy response during the
switch can precede an automatic rollback.

## Activation and recovery

Set the `MYCELLIOS_RELEASE_GITHUB_TOKEN` repository secret to a fine-grained
personal access token scoped only to `Mycellios/mycellios` with Contents and
Pull requests read and write access. Rotate it before expiry. If the secret is
unset, the workflow uses the GitHub App. The App must be installed only on this
repository with those same permissions and configured through
`MYCELLIOS_RELEASE_APP_CLIENT_ID` and `MYCELLIOS_RELEASE_APP_PRIVATE_KEY`.
Both credentials must obey existing main rules. Finish active deliveries before enabling
`MYCELLIOS_UNIFIED_RELEASE=enabled`, and keep `JARVIS_DEPLOY_URL` configured
to point to the HTTPS deployment endpoint in Jarvis. Keep the GitHub OIDC
audience registered with Jarvis when setting `JARVIS_DEPLOY_AUDIENCE`.
With the flag unset, the existing independent delivery paths remain available.
After activation, include release notes for user-visible changes to the web and
coordinator as well as Desktop.

The schedule at 05:00 UTC and ordinary manual dispatch retry processing notes
with the same readiness gate. Recover the previous release before processing
more notes when it can still be promoted.

When Jarvis discards a candidate because its immutable inputs are invalid,
merge the correction first. Confirm in Jarvis that the failed intent is held
or stopped and no promotion attempt for it is active. Then dispatch
`desktop-auto-release.yml` on `main` with `failed_deploy_run` set to the original
failed deploy run ID. Admission requires that the original run waited for verified
installers, then Jarvis refused or ended its intent, the public web never verified
it, or Jarvis rolled it back after the web briefly served it (the deploy job waits
for Jarvis to report the intent deployed). It
also checks that the current installers match the blocked release and both web
services serve the same earlier version commit or eligible hosted revision from main. This
allows recovery when several consecutive releases were discarded. The normal
notes workflow prepares a new version with the fix. It still needs protected-branch CI, new images and
installers, Jarvis admission and QA, and exact public readiness. Keep the
already published version and artifacts immutable.

The legacy deploy for 0.157.1 can keep polling after Jarvis has discarded
the candidate. For that run alone (52130613128, first attempt), an operator
may supply the matching `discarded_intent` ID alongside `failed_deploy_run`
on main. This is an operator attestation. Before dispatch, use authenticated
Jarvis state to confirm the exact revision, explicit discard of every staged
candidate, and no retry or promotion in progress. An image alone is not a
staged candidate. A paused intent alone is insufficient. Check that no
replacement has started. Keep the original run intact during admission.
The web must still serve 0.157.0 and the published installers must match
0.157.1. Later deployments stop polling on operator intervention.

After the replacement version PR merges, release the shared production
queue. Recheck the original intent in Jarvis for confirmed discard with
no retry or promotion, and confirm run 52130613128 is still on attempt 1
with job 161197960373 polling Jarvis for the original revision. Only then
cancel that GitHub run alone and confirm it has completed before relying
on the queue being free. If it has already ended, leave it untouched.
Stop on conflicting evidence. Never cancel the replacement or disable
deployment serialization.

The same `failed_deploy_run` dispatch also admits a deploy whose image build failed, so Jarvis
was never asked. It requires a completed failed push run of the exact version commit, a failed
`Publish ... image` job, the skipped Jarvis request job, no Windows tag for the version, and web,
catalogs and Android still serving the preceding release. Nothing of the failed version is public,
so a replacement version is safe and passes the normal gates.

If GitHub leaves the current version's installer push queued for at least an
hour with no jobs and never creates its deploy run, dispatch the notes workflow
on `main` with `stalled_installer_run` set to that original run ID. The
workflow requires the exact version commit's successful CI summary, no Windows
release tag and healthy web, Desktop and Android on the preceding version. It
checks those conditions again before merging the version PR. The new release
builds and publishes through the normal main push and Jarvis gates.

If a platform package build fails deterministically before publication and
Jarvis has promoted the version, merge the fix with a fresh release note. Run
`desktop-auto-release.yml` on protected main with `failed_installer_run` set
to the original installer push run ID. The workflow requires a single completed
failed first attempt with a failed platform job and a skipped publish job,
successful CI and Jarvis for the exact version commit, that version healthy on
the web, and the preceding Desktop and Android catalogs sharing the same source.
A release tag or installer draft blocks this route. It rechecks before merging
the new version PR. The replacement goes through all regular CI, installer,
Jarvis and QA gates. Never relabel the failed commit or replace an existing asset.

For a deterministic image build failure before Jarvis and installer publication,
merge the fix first. Use the same `failed_installer_run` input with the original
installer push ID. Both first attempts must have failed on the version commit.
The Docker build and installer image check must have failed, the Jarvis request
and artifact publication must have been skipped, and web and installers must
still match the preceding release. CI, tag, draft and pre-merge checks still apply.

Retry transiently failed jobs on the original push runs, since each version belongs to the
commit that introduced it. A later main commit with the same version may coexist
with an in-flight release. A newer version blocks an older candidate from
publishing. For a failed or approval-pending Jarvis intent, use its existing
board recovery, then recheck public readiness. Recover immutable installer drafts
and signing-host failures through their existing routes without retagging the
version. If a release PR falls behind main, integrate the newer base and wait for
the checks on the integrated candidate before merging it through the protected PR.
