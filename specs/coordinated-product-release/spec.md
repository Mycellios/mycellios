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
   A full database restore can exceed the public probe window. Start that
   window after promotion, then confirm the exact revision at the coordinator
   and both the revision and shared version at Agent readiness. Installer
   verification runs separately. Release notes still require
   both web and Desktop readiness before preparing the next version. A web
   rollback leaves the installer result visible as a separate stage.

## API and worker changes

When the entire diff from the current Desktop version commit is confined to Agent
API or worker source and optional release notes, the protected main push can
build and promote the hosted revision at the same product version. Mixed changes,
including native code, dependencies and database migrations, stay coordinated.
The release notes remain queued for the next coordinated publication.

The hosted job builds revision-pinned images alongside CI. Before requesting
promotion, it checks the real CI summary for the exact commit and confirms a
healthy serving revision on the same protected history and Desktop version.
Jarvis promotes Agent (API, worker and web) with the coordinator and owns the
existing approval, health and rollback gates. The workflow verifies both served
SHAs and the current Desktop version after promotion. This path leaves the
already published installers in place. A later coordinated release can start
from a verified hosted revision of the current version.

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
