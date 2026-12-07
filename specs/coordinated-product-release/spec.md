# Coordinated Mycellios releases

Agent web, the coordinator and the public Desktop installers share a product
version and an exact source revision. The Desktop manifest remains the version
source. A protected main commit that increases it is the release candidate.
Other commits can still pass CI or build self-host images without producing a
public product release. The existing Android version mapping and signer stay in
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
2. The workflows for that push build the hosted images and native packages from
   the exact revision. Installer publication requires successful CI on the same
   revision and successful image publication. Existing package receipts, immutable
   version artifacts, main/version checks and host-side Android signing apply.
3. The registered deployment workflow requests Nucleus promotion with its existing
   main-push GitHub OIDC claim after the installer verification job confirms the
   public catalogs and downloads for that revision. Nucleus owns promotion,
   approval, rollback and health checking. A manual image build cannot promote.
4. The deployment run confirms the exact revision at the coordinator and both
   the exact revision and shared version at Agent readiness. The release summary
   confirms web and installers together only after those checks succeed. The
   installers can become available while Nucleus is promoting the web. A web
   rollback leaves the installer result visible as a separate completed stage.

## Activation and recovery

Set the `MYCELLIOS_RELEASE_GITHUB_TOKEN` repository secret to a fine-grained
personal access token scoped only to `Mycellios/mycellios` with Contents and
Pull requests read and write access. Rotate it before expiry. If the secret is
unset, the workflow uses the GitHub App. The App must be installed only on this
repository with those same permissions and configured through
`MYCELLIOS_RELEASE_APP_CLIENT_ID` and `MYCELLIOS_RELEASE_APP_PRIVATE_KEY`.
Both credentials must obey existing main rules. Finish active deliveries before enabling
`MYCELLIOS_UNIFIED_RELEASE=enabled`, and keep `NUCLEUS_DEPLOY_URL` configured.
With the flag unset, the existing independent delivery paths remain available.
After activation, include release notes for user-visible changes to the web and
coordinator as well as Desktop.

The schedule at 05:00 UTC and ordinary manual dispatch retry processing notes
with the same readiness gate. Recover the previous release before processing
more notes when it can still be promoted.

When Nucleus discards a candidate because its immutable inputs are invalid,
merge the correction first. Confirm in Nucleus that the failed intent is held
or stopped and no promotion attempt for it is active. Then dispatch
`desktop-auto-release.yml` on `main` with `failed_deploy_run` set to the original
failed deploy run ID. Admission requires that the original run waited for verified
installers and was accepted by Nucleus, then failed public web verification. It
also checks that the current installers match the blocked release and both
web services serve the same earlier version-increasing commit from main. This
allows recovery when several consecutive releases were discarded. The normal
notes workflow prepares a new version with the fix. It still needs protected-branch CI, new images and
installers, Nucleus admission and QA, and exact public readiness. Keep the
already published version and artifacts immutable.

Retry failed jobs on the original push runs, since each version belongs to the
commit that introduced it. A later main commit with the same version may coexist
with an in-flight release. A newer version blocks an older candidate from
publishing. For a failed or approval-pending Nucleus intent, use its existing
board recovery, then recheck public readiness. Recover immutable installer drafts
and signing-host failures through their existing routes without retagging the
version. If a release PR falls behind main, integrate the newer base and wait for
the checks on the integrated candidate before merging it through the protected PR.

If GitHub lost the deploy push event before the version produced any installer
job, confirm there is no deployment run or promotion for the original revision,
no release tag or draft for the version, and that every public surface still
serves the previous release. Prepare a protected PR from current main with two
commits. First revert only the unpublished version commit, then reapply that
generated version change as the last commit. Preserve later changes and waiting
notes. Use a rebase merge after the required checks pass. This updates main once
and keeps both commits, so the new tip has the version increase that admits the
normal build and deployment. Confirm both new push runs and verify their exact
revision through public installer and web readiness.
