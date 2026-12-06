import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { desktopReleasesFromChangelog } from "../src/contracts/marketing-changelog.ts";
import { recentChangelogSections } from "./agent-changelog-recent.mjs";

test("the public archive includes every released section with notes", () => {
  const changelog = readFileSync(new URL("../src/agent/CHANGELOG.md", import.meta.url), "utf8");
  const archive = desktopReleasesFromChangelog(recentChangelogSections(changelog, Infinity, Infinity));
  assert.deepEqual(archive, desktopReleasesFromChangelog(changelog));
  assert.ok(archive.some(release => release.id === "desktop-0-4-0"));
  assert.ok(desktopReleasesFromChangelog(recentChangelogSections(changelog, Infinity)).length < archive.length);
});

test("upgrade instructions remain distinct from the product notes", () => {
  const [release] = desktopReleasesFromChangelog(`# Changelog
## [Unreleased]
### Added
- Unpublished feature.

## [1.2.0] - 2026-12-06
### Fixed
- Fix the first launch.
### Self-host upgrade notes
- Back up the database.
  Keep the backup until the updated server starts.
### Messaging upgrade notes
- Check the channel after restarting.
`);
  assert.deepEqual(release.groups, [{ kind: "Fixed", items: ["Fix the first launch."] }]);
  assert.deepEqual(release.upgradeNotes, [
    { kind: "Self-host upgrade notes", items: ["Back up the database. Keep the backup until the updated server starts."] },
    { kind: "Messaging upgrade notes", items: ["Check the channel after restarting."] },
  ]);
});
