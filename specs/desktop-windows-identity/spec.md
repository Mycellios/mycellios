# Windows Desktop identity and local preview continuity

Preserve the existing installed application identity across runtime windows,
shortcuts and future packages, without changing accounts, native userData,
local work or other applications. Use one shared Windows identity manifest and
include explicit icon resources in both Windows packaging paths.

Migrate known legacy shortcut IDs only when the shortcut targets this exact
installation and has no additional launch arguments. Preserve custom identities,
other targets and taskbar pin order. Save a recoverable shortcut before updating
its ID/icon metadata and leave already correct shortcuts unchanged.

A development server becoming ready must not stop the application because its
final page needs more than a single one-second cold request. Wait within the
matching service's configured bound and preserve Stop, failure and session fences.

Qualification covers legacy migration, idempotency, foreign/custom shortcuts,
packaging continuity and delayed preview/cancellation/process failures. Installed
Windows taskbar acceptance is separate from unit tests and source qualification.
Current scope is a local commit only: no push, production deployment or installed
archive replacement. The user is viewing the local UI against the existing
production API through the established loopback preview, without a local worker
or direct database connection to production.
