# One API key list with permissions

Status: proposed design, nothing built. Needs the owner's decision on the open points below.

Today an owner holds three unrelated credentials in different places:

| Credential | Where it is issued | Who verifies it | What it does |
| --- | --- | --- | --- |
| `myc_live_` account key | Settings, API keys | the Mycellios network API (credits, models), not the Agent server | calls models and billing with the account's Credits |
| `mycs_` script token | each Mico, Scripts | the Agent server | messages a Mico, runs its routines, reads deliveries |
| `mycr_` routine token | Settings, API keys (since 0.96.0, was per Mico) | the Agent server | creates and manages timed routines of one Mico |

The owner expects what Cloudflare or ElevenLabs offer: one list of keys, and a set of permissions chosen
when a key is created. This spec describes how to get there without widening any existing key.

## Product scope

- One screen, one list, one "Create key" flow: name, permissions, optional Mico, expiry.
- A key only ever has the permissions ticked at creation. They cannot be widened later; the owner creates
  a new key instead. Narrowing and revoking are always possible.
- General Mycellios capability. Jarvis is only the first client of the routines permission.

## Permissions (first set)

| Permission | Replaces | Resource limit |
| --- | --- | --- |
| `models.use` | the current `myc_live_` key | account |
| `micos.message` | `mycs_` messaging and runs | one or more Micos |
| `micos.routines` | `mycr_` | one or more Micos, plus today's limits: routine count, name prefix, shortest interval, change watches |

Approvals, credential requests, takeovers, billing changes and key management are never permissions.
A key can never create or change another key. Existing rules of the routine and script specs
(hashed storage, shown once, 404 masking of foreign routines, audit, revoke pausing routines) apply
unchanged per permission.

## Where the authority lives (the real design question)

The account key and the other two tokens are verified by different systems, so "one key" needs a
single source of truth. Three options:

A. **One screen, three backends (cheapest).** The list shows all credentials with a permission label;
   each is still issued and verified by its own system. No new authority path. This is what the 0.96.0
   screen already approximates for routine tokens. It does not give a single `myc_live_` string.

B. **The network API owns every key.** The network issues scoped keys; the Agent server verifies a key by
   calling the network (introspection) and caches the result for a few minutes. One list, one string,
   central revocation. Cost: a network change in another repository, and a self-hosted or desktop Agent
   needs to reach the network to accept a routines key. Hosted production would work first.

C. **The Agent server owns scoped keys, the network keeps `models.use`.** New table `scoped_api_keys`
   in the Agent database with permissions and Mico list; `mycr_` and `mycs_` migrate into it. The account
   key stays a separate string. Works offline and self-hosted; the owner still sees one list.

Recommendation: do A now (done for routines), then C for routines and scripts, and leave `models.use`
in the network. B is only worth it if the owner wants one literal string for everything, because it
couples Agent routines to the network being reachable.

## Migration

- Existing `mycs_` and `mycr_` tokens keep working and keep their prefix and digest; they appear in the
  list with their permission. No owner action and no rotation.
- Revoking a routines key still pauses the routines it created.
- New keys use the new flow; old creation entry points (per-Mico Scripts) stay until the new list covers
  them.
- Jarvis keeps reading `MYCELLIOS_MICO_ROUTINE_BINDINGS` unchanged; only the token behind it may change.

## Security notes

- Least privilege stays per key: a messaging key cannot create work, and a key limited to one Mico cannot
  reach another.
- The permission check lives in one function used by every route, not in each handler, so adding a
  permission cannot forget the check.
- Listing shows prefix, permissions, Micos, last use and expiry; never the secret.
- Expiry stays at most 365 days, with a reminder a week before. A key without expiry is not offered.

## Open points for the owner

1. Option A+C (recommended) or B?
2. Should `micos.message` and `micos.routines` be merged into one "manage this Mico" permission, or stay
   separate? Separate is safer; merged is simpler.
3. Keep per-Mico creation of Scripts in the Mico settings, or move it to the list at once?

## Verification plan

- Contract tests for the permission set and for refusing widening.
- Database verifier: hashed storage, expiry, revocation, per-Mico scope, migration of an existing
  `mycr_` token without rotation.
- A key with only `micos.message` gets 403 on routines; a key limited to Mico A gets 404 on Mico B.
- End to end on an isolated Space with the existing `ops-nightly-review` routine.
