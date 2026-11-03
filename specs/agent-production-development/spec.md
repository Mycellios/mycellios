# Local development with production data and centralized account sign-in

The explicit production-db profile keeps the frontend and application API on
this PC, with PostgreSQL reached through its owned SSH tunnel. Account lifecycle
routes alone use the existing central account service and its already registered
HTTPS OAuth callback. No new OAuth client, callback, production deployment or
copy of a Desktop session is required. Login remains real state/PKCE/nonce and
provider identity validation. The local API still verifies the signed session
against the shared database and configured auth secret.

The gateway pins its loopback host and origin. Fixed account route boundaries
must not forward application RPC or arbitrary URLs to production. Session cookie
names are adapted only for the local API, preserving signed values and response
cookie flags; conflicting aliases fail closed. Native browser sessions remain
isolated. Application responses are never rewritten as production API data.

Vite runs privately on 5195, with the visible profile URL remaining localhost:5191. Only the
fixed token-validated Vite HMR socket may upgrade, with exact local Origin and
without cookies or bearer credentials. Other WebSockets are refused.

Preserve the existing passive composition: no migrations, workers, reconcilers,
messaging polling or settings upserts at startup. Read-only verification does
not authorize test writes. Login creates normal authentication state/session
records; do not create or edit chats to test connectivity.

Verification: existing preview tests plus local-API routing, cookie collisions,
path confusion, origin refusal and HMR credential isolation; incremental typing;
real login, local backend identity/chat reads and live frontend update. Use the
native runner for acceptance, leave other previews and their tunnels untouched,
and record measured results in ignored outputs before promoting any source.
