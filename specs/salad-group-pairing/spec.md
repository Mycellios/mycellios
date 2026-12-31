# Personal Salad group authorization

One owner can approve one Salad container group of at most three devices, then
revoke that permission. Individual pairing stays available. A new placement
means a new key and a new device, even if the group name stays the same.
The physical device remains offline for native inference until it passes the
separate compute, operator and billing gates. This feature cannot activate a
worker, spend money or earn Credits. The shared endpoint proves no ownership.

## Trust and consent

The owner's Linux operator observes the Salad API over HTTPS and checks the
group identity, version, image digest, replica count and placement before and
after each batch. It pins each SSH connection and checks the group, instance,
machine and GPU at the receiver. The operator is trusted to report these
observations. Device signatures prove key possession, not hardware attestation
or the integrity of a rented operating system.

The receiver scopes encrypted storage to the authorization UUID and physical
placement. An individual pairing and another authorization use separate keys.
The signed nonce binds the proof to the grant. A change in physical GPU UUID
under the same provider placement requires a new key. The client refreshes
proofs hourly even if the provider reports no changes. It keeps the last
ownership record marked unverified on a transient probe failure and checks
again after ten minutes. A changed pinned key never silently replaces one.

The operator generates a separate sealed Ed25519 signing key for this grant.
An invitation is a signed public description, restricted to the account hash
of an existing personal enrollment receipt. The account must still own the
specific enrollment at approval. No grant is derived from that enrollment.
Only a separate explicit action in the intended user's authenticated panel
creates the grant. A link can only open a review. Display the exact group,
operator fingerprint, replacement rights and cap. Never include bearer
credentials, private keys, enrollment tokens or API keys in links or logs.
Approval has no power over existing nodes, admission or balances. Revocation
stops all updates and retires the group's current devices. Reapproval requires
a new invitation and key. An ordinary individual enrollment is unaffected.

## Protocol

The strict schemas in `src/contracts/salad-group.ts` are authoritative.
Use canonical JSON (ordinal, recursive) and base64url without padding. The
operator signs the canonical body of each envelope. An invitation code is
base64url of the JSON envelope, shared as text or in the URL fragment
`/network?view=contribute#salad=<code>`. Requests expire within 24 hours.
The owner reviews and explicitly approves that exact invitation. The public
operator verification text must match the end of the fingerprint received
independently from the operator. The owner's login remains in the browser.

Owner routes at `/v1/nodes/salad-group` require an authenticated user. GET
returns the current view or null. POST `/review` accepts {code} and returns
a preview. POST `/approve` accepts {code,confirmation} and returns the approved
view. POST `/revoke` accepts {grantId,confirmation:"REVOKE"} and returns the
revoked view. Confirmation for approval is the final eight lowercase hexadecimal
characters of the operator fingerprint. Never infer consent from navigation.

POST `/internal/v1/nodes/salad-group/status` and `/sync` accept only short-lived
signed envelopes. The former returns the current head of a specific grant.
The latter binds a sorted full inventory to that head, a random nonce and a
fresh timestamp. The operator checks for replacements even when fewer than
three replicas are ready. New membership always requires a fresh isolated
device signature. A non-ready instance can retain its exact existing binding
but cannot claim a new key or replace a device. Missing placements retire.
Neither an empty response to a failed inventory request nor unavailable
credentials authorizes a change. An unchanged inventory causes no ledger writes.
After an uncertain response read the head again before trying anything else.

## Persistence and safety

Use the existing hash-chained identity ledger under a reserved operator
identity outside the device identifier grammar. No synthetic worker or owner
row represents the group. Only actual verified devices get ownership rows.
Apply ownership changes, owner policy, a monotonic revision and identity
events atomically in a MeshDatabase transaction. Keep retired keys reserved.
A partial failure rolls the whole change back. Never admit, transfer, rotate
or recover a group device via an individual worker flow. Explicit revocation
must work without a worker credential. Verify on SQLite and isolated PostgreSQL
including concurrent changes, stale batches, untrusted input and revocation.

## Wire details

All times are milliseconds since the Unix epoch. Hashes use SHA-256. The
owner field is the lowercase hex digest of the UTF-8 account id from the
original receipt. Fingerprints are prefixed with `sha256:` over the DER
SPKI bytes. All Ed25519 public keys are canonical DER SPKI encoded as
base64url. Both operator routes return SaladOperatorView, including the
current revision (prefixed event digest). Missing approval, revoked permission
or an invalid signature cannot authorize a write. The client suspends on a
denial. Only retry after observing authoritative state. A timestamp in an
operator envelope must be at most five minutes old and at most thirty seconds
ahead of the server. Sort inventory by instance UUID ascending (ASCII).
For each proof compute base64url of the SHA-256 digest of the canonical
JSON object with exactly these fields, taking nonce from the outer sync body:

```text
{schema:"mycellios-salad-device-proof/1",grantId,groupId,revision,observedAt,nonce,instance,machine}
```

The isolated receiver signs its existing flat prove response excluding the
signature. The operator signs the full sync body including the device proofs.
The approved scope pins the group version and image digest. The operator
rechecks both with the provider before sending the sealed batch. A rotation
of either needs a fresh authorization. Device-ready in this protocol means
available in Salad at the last verified observation, never native admission.
