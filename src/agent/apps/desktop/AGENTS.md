# Desktop identity and preview startup

- Keep the installed Windows AppUserModelID in windows-identity.json equal to
  both installer configurations. Set it before creating a window; development
  launches use their own ID. Retain the existing installed app ID and userData.
- Package the Windows icon assets and pass the icon to app/setup windows.
- Apply the shared identity to each native window as well as the process. Materialize
  its packaged icon under userData before passing it to Windows shell relaunch and
  shortcut APIs; those APIs cannot use a virtual ASAR path.
- Repair only known Mycellios shortcuts targeting this exact executable, without
  extra launch arguments or custom application IDs. Back up before the first
  metadata update; preserve targets, arguments, pin order and other applications.
- A cold preview page gets the matching service's bounded readiness budget.
  Cancellation, failed processes and ownership validation remain authoritative.
- Verify windows-identity/window-options tests, windows-installer.test.mjs and
  project-runner tests. A source-only repair is not installed-app qualification.
