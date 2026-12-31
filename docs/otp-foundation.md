# Unified email and mobile OTP foundation

Phase 13.4B.3B.2A adds the forward schema. The OTP endpoints, client changes and delivery adapters described here are designs for later implementation.

## Customer identity and existing sign-in

Keep the customer UUID as the account identifier for sessions, carts, wishlists and orders. Keep email/password sign-in, Argon2id verification, disabled-account checks and existing session-token rotation and revocation. Email and Mobile Number will be separate choices, with Email selected by default and an email/password option under Email. Mobile starts with India `+91`; parse against a country allowlist and store canonical E.164.

| Customer type | Required credentials |
| --- | --- |
| Existing password customer | Normalized email and existing password hash. Email verification starts unset. |
| Email OTP customer | Normalized email and `email_verified_at`. Password is optional. |
| Mobile OTP customer | `phone_e164` and `phone_verified_at`. Email and password may be null. |
| Future linked customer | Verified email and mobile on the same UUID after explicit proof of both identities. |

The database retains unique email, password hash and session constraints. It adds unique canonical phone, pairs a stored phone with its verification timestamp, requires an email for a password or email verification timestamp, and requires at least one authentication method. The migration preserves all existing rows. The runtime can insert the new identity fields after application proof in a future phase. It has no permission to update existing customer identities or verification timestamps.

### Existing unverified emails

An OTP delivered to an address on a legacy password account proves current control of the mailbox. The ordinary email OTP flow must deny entry to that account until it has been verified. Return the same generic verification failure and keep existing password login available. Show the same help to everyone: people who previously used a password can sign in with it and verify their email from their account.

A future enrollment flow must require an active session, fresh proof of the existing password and a fresh email OTP scoped to `verify_legacy_email`. Bind the server-side enrollment proof to the customer UUID, session, address and challenge. Check it again before stamping verification. A conflicting or inaccessible identity goes through a separately approved recovery process. Preserve the password, UUID and data. Mobile and email identities require explicit linking and never merge by inference.

## Shared challenge records

`mallverse.otp_challenges` stores one slot per `(channel, identity_key, purpose)`. Each issue generates a new random challenge UUID. The row holds the keyed identity, keyed code digest, key version, issue/expiry/resend timestamps, remaining attempts and terminal state. It stores no raw destination or code. An expiry index supports bounded maintenance.

Serialize issue and resend on the slot, using its primary key to handle competing initial requests. Allow resend of an active challenge only when its ID matches and the cooldown has passed. Rotate the ID and digest together to supersede the old code. Charge request quotas before delivery and keep quotas outside the replaceable slot. A failed delivery should invalidate only the corresponding issue and retain the quota charge.

At verification, lock the matching slot with `SELECT ... FOR UPDATE` and check the current challenge ID, channel, purpose, expiry and attempt budget against database time. Persist a wrong-code decrement before returning an error. The last wrong attempt invalidates the challenge. For a correct eligible code, consume the slot and create or resolve the customer, rotate the existing session and insert the new one in one transaction. Emit the cookie only after commit. Disabled accounts and unverified legacy email accounts cannot create OTP sessions. Recheck identity uniqueness during account creation so a concurrent password registration cannot be reassigned.

Cap the local store at 1,000 challenge slots, with race-safe admission through the durable limiter. Fail closed for new slots if capacity or limiter checks are unavailable. Keep terminal slots through expiry to retain timing and single-use state, then delete expired slots in bounded batches under the maintenance role. The runtime has column-scoped insert/update permissions on challenge records and no delete or DDL access.

## Proposed API

Both routes take JSON and a known request length. Accept only the specified fields. The selected channel controls validation. Reuse the existing normalized ASCII email and IDNA rules, or validate a mobile string as canonical E.164. Clients cannot set the challenge purpose.

| Endpoint | Request fields | Success |
| --- | --- | --- |
| `POST /api/v1/auth/otp/request` | `channel` is `email` or `mobile`. `identity` is a string. A resend adds `challenge_id` as a UUID string. | `202` with `challenge_id`, `expires_in_seconds: 300` and `resend_after_seconds: 30`. Keep the response shape, timing fields and public message consistent across admitted requests. If issuance is intentionally suppressed for eligibility, use an opaque response ID with the same shape. |
| `POST /api/v1/auth/otp/verify` | `channel`, `identity`, `challenge_id` and `code`. The code is a string of six ASCII digits so leading zeros survive. | `200` with `id` as UUID, `email` as string or null, `masked_phone` as string or null, and the existing secure session cookie. Never include the session token in JSON. |

Use `422 invalid_request` for malformed input, generic `401 invalid_otp` for wrong, expired, exhausted, consumed, superseded or ineligible challenges, `429 rate_limited` with integer `Retry-After` for cooldowns and quotas, and `503 service_not_ready` for unavailable delivery. Keep existing wire-method, framing and size checks, trusted Origin and CSRF marker, problem JSON, request IDs and `Cache-Control: no-store`. Return a generic availability response without provider diagnostics.

Update the account client parser and display before activation. Allow nullable email and a validated masked phone hint, use a guest-safe avatar label, and support the same identity when `/auth/me` restores a phone-only session. Keep the email/password login contract working.

## OTP security and delivery

- Generate six digits with a cryptographic random generator. Expire codes after five minutes, allow resend after 30 seconds and permit five verification attempts per challenge.
- Independently limit sends to three per normalized identity per 15 minutes and ten per source address per hour across channels. Limit failures to ten per identity per 30 minutes and submissions to 60 per source address per hour. Use a separate OTP limiter with channel-aware keyed identity counters and shared source-address counters. Persist those counters independently of challenge replacement and use the existing trusted-address policy.
- Start with an atomic global budget of **120 sends per hour** across both channels. This leaves room for small pilot sessions while bounding abuse spread across addresses and destinations. Reserve before issuing, keep failed deliveries charged, and fail closed when the budget or its storage is unavailable.
- Compute the digest with a dedicated OTP secret over an unambiguous encoding of code, challenge ID, normalized identity, channel and purpose. Use constant-time comparison. Keep the OTP secret separate from the application and limiter keys. Use the current version for new issues, allow the previous version only for pending challenges within their five-minute lifetime, and retire it afterward. When a key is compromised, invalidate its outstanding challenges. Rotating a digest key must preserve limiter state.
- Use an in-memory fake for automated delivery tests. For browser testing, an explicitly enabled local adapter may write one short-lived message per issue to a directory outside the repository and web root. Restrict the directory to `0700` and files to `0600`, verify the owner, and allow only an intentional local CLI lookup by exact challenge ID. Delete the message after retrieval, expiry or supersession. Exclude the spool from all backup procedures and keep it outside Git.
- Restrict fake and spool adapters to local or isolated testing environments. Outside those environments they must fail closed. Until production providers are explicitly configured, both OTP channels return sanitized `503`. Never put a code or raw destination in API responses, public debug endpoints, logs, browser console output or production errors. Use generated codes in every environment.

Email OTP is planned consumer sign-in and should not be presented as NIST-compliant out-of-band authentication or MFA. SMS has its own assurance limits. Production delivery and stronger verification for sensitive actions require a separate review. [NIST authentication guidance](https://pages.nist.gov/800-63-4/sp800-63b.html#out-of-band)

## Migration and isolated fixture

The sole migration is `backend-laravel/database/forward/otp/2026_12_31_000001_add_customer_otp_foundation.php`. Run the fixture from `backend-laravel` with `/bin/bash scripts/verify_baseline.sh --otp-foundation`. It verifies a distinct disposable PostgreSQL cluster, initializes the historical baseline, adopts the qualified Laravel ledger and seeds synthetic customers and sessions before applying the migration. It exercises the same forward runner and removes only the disposable fixture. The original baseline verification mode remains available.

The migration and batch-2 ledger insert commit together. Rollback is refused even if the new tables appear empty. Resolve errors with a reviewed forward repair that preserves identities and sessions. If the transaction fails or the connection drops, inspect the qualified ledger and schema read-only before retrying. An indeterminate response can occur after a commit. Keep writes paused until the state is verified.

## Later development execution

1. Obtain separate owner authorization and a maintenance window. Pause Vite and direct Laravel writes, queue workers, scheduled jobs, importers and other database writers. Keep PostgreSQL running.
2. Verify PostgreSQL 17.12, port `55432`, cluster `7720525215699676141`, database `mallverse_laravel_dev` with OID `16859`, migration owner `mallverse_laravel_migrator`, historical revision `0002_customer_auth`, and the sole batch-1 marker `0000_00_00_000000_adopt_0002_customer_auth` in `mallverse_history.migrations`.
3. Obtain and verify a current, post-adoption recovery archive under separate authorization. The existing pre-adoption archive does not contain the Laravel ledger. Rehearse a restore and compare its ledger, schema and application data internally to the quiesced development database before confirming execution.
4. Use the existing authorized migrator’s private, owner-only libpq password file outside the repository. Supply its canonical path as `PGPASSFILE` and keep its permissions at `0600`. The peer connection attests identity read-only. The runner applies DDL and records the migration through the separate migrator connection.

   ```sh
   cd ~/mallverse
   env -i HOME="$HOME" PATH=/opt/homebrew/opt/php@8.4/bin:/usr/bin:/bin LC_ALL=C \
     PGPASSFILE="$approved_migrator_passfile" \
     /opt/homebrew/opt/php@8.4/bin/php backend-laravel/scripts/migrate_otp_foundation.php --apply-otp-foundation
   ```

   After the approved recovery verification, type `MIGRATE OTP FOUNDATION mallverse_laravel_dev 16859` at the prompt. Expect `OTP foundation applied in Laravel batch 2.`
5. Verify the batch-1 marker and the exact new batch-2 migration in `mallverse_history.migrations`, the unchanged Alembic revision, existing UUIDs, password hashes, sessions and catalogue, the new constraints and narrow grants. Check health and proxy routing before resuming writers. Use the existing auth route and catalogue checks read-only. OTP endpoints are still out of scope.
