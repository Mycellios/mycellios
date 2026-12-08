import agentChangelog from "virtual:agent-changelog";
import archiveUrl from "../../../src/agent/CHANGELOG.md?url";
import { changelogReleases } from "../../../src/contracts/marketing-changelog";

/** The latest releases from the same CHANGELOG.md that the Desktop release workflow writes. */
export const CHANGELOG_RELEASES = changelogReleases(agentChangelog);
export const FULL_CHANGELOG_URL = "https://github.com/Mycellios/mycellios/blob/main/src/agent/CHANGELOG.md";

export async function loadChangelogArchive(signal: AbortSignal) {
  const response = await fetch(archiveUrl, { signal });
  if (!response.ok) throw new Error("Changelog archive unavailable");
  return changelogReleases(await response.text());
}
