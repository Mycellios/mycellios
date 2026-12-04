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

The schedule at 05:00 UTC and manual dispatch remain available to retry processing
the notes. They use the same readiness gate. If the previous version is missing
from either public surface, recover that release before processing more notes.

Retry failed jobs on the original push runs, since each version belongs to the
commit that introduced it. A later main commit with the same version may coexist
with an in-flight release. A newer version blocks an older candidate from
publishing. For a failed or approval-pending Nucleus intent, use its existing
board recovery, then recheck public readiness. Recover immutable installer drafts
and signing-host failures through their existing routes without retagging the
version. If a release PR falls behind main, integrate the newer base and wait for
the checks on the integrated candidate before merging it through the protected PR.
