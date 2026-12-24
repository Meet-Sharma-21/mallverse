# MallVerse customer authentication

The four routes use the existing PostgreSQL tables in the mallverse schema. Email ownership is unverified. The React account client uses the same API target as the catalogue.

## HTTP contract

| Method and route | Input | Success |
| --- | --- | --- |
| POST /api/v1/auth/register | JSON email and password | 204 empty for a new or duplicate normalized email. No session or cookie is issued. |
| POST /api/v1/auth/login | JSON email and password, optional existing cookie | 200 JSON with exactly id (UUID string) and email (normalized ASCII). Rotate the presented session and set a new cookie. |
| GET /api/v1/auth/me | Session cookie | 200 with the same two fields for the enabled account associated with the session. Query parameters cannot select another account. |
| POST /api/v1/auth/logout | Optional session cookie | 204 empty and expire the cookie, including for missing, malformed, unknown, expired or previously revoked sessions. |

All ordinary auth responses include Cache-Control `no-store`, Vary `Origin` and a generated X-Request-ID. Errors have media type `application/problem+json` and contain type (`urn:mallverse:problem:<code>`), title, status, code and the matching request_id. HTTP error titles use the reference reason phrases unless specified below.

| Status | Code | Condition |
| --- | --- | --- |
| 401 | invalid_credentials | Wrong password, unknown or disabled customer, or identity changed during verification. Title “Invalid email or password.” |
| 401 | authentication_required | Missing, malformed, unknown, expired, revoked or disabled identity on /me |
| 403 | https_required, origin_denied, csrf_failed | Production transport, supplied origin or POST marker failed |
| 405 | http_405 | Unsupported wire method. Allow names the required method. |
| 411 | length_required | Missing or non-decimal Content-Length, or Transfer-Encoding |
| 413 | request_too_large | More than four length digits or more than 8192 bytes. Title “Content Too Large”. |
| 415 | json_required | Media type other than application/json on registration or login |
| 422 | invalid_request | Invalid JSON, field names, field types, identity or input lengths. Title “Unprocessable Content”. |
| 422 | weak_password | Registration composition failure or a predictable password. The title identifies the applicable class of failure. |
| 429 | rate_limited | Retry-After 1–60 seconds for quota or pool capacity, 2 seconds for bucket-lock contention or exhausted Argon2id slots |
| 503 | service_not_ready | Database connection failure. The shared reference title is “Catalogue service is not ready.” |
| 500 | internal_error | Unexpected exception, including unavailable limiter storage. Public responses omit exception details. |

## Browser requirements

Use credentialed fetch with browser-managed cookies. A supplied Origin must be a single exact allowlisted origin. Every POST requires both Origin and a single `X-MallVerse-CSRF: 1` header. This fixed marker forces cross-origin browser preflight. Registration and login require application/json, including optional charset parameters, and a known length up to 8192 bytes. Send exactly two string properties. The application reads the original JSON to preserve password spaces.

Local and testing default to http://localhost:5173 and http://127.0.0.1:5173. Use the same hostname on both sides for SameSite cookies. Set AUTH_ORIGINS to comma-separated exact origins. Credentialed CORS applies only under the auth prefix. GET and POST are allowed with the safelisted headers, Content-Type and X-MallVerse-CSRF. No extra response headers are exposed. Preflights allow a 600-second cache and return plain text 200 or 400 outside ordinary request identification and no-store handling.

Production requires explicit HTTPS domain origins, HTTPS as observed by the application, APP_DEBUG=false and a private application key. See the [network policy](NETWORK.md) for the required public host, gateway settings and early rejections. The limiter uses the direct peer address unless an explicitly trusted production edge supplies a validated client address. Enforce request size at the gateway. Redact credentials, cookies, bodies and SQL parameters at every logging layer.

## Identity and password compatibility

Input email length is capped at 320 code points. Trim whitespace, require an unquoted ASCII dot-atom local part and convert international domains to lowercase ASCII with non-transitional UTS 46. Reject single-label domains, invalid or reserved suffixes and addresses over 254 bytes in original trimmed, normalized or IDNA form. The reference disables SMTPUTF8 and DNS checks. The PHP implementation uses ICU and PCRE. Rare internationalized inputs may differ across library and Unicode versions.

Passwords must contain 1–128 code points for login, with a maximum of 128 both before and after NFC normalization. Registration requires 8–128 normalized code points including Lu, Ll, Nd and a punctuation or symbol character. Spaces are preserved. Registration also checks stripped character diversity, repeated sequences, email or local-part inclusion and the FastAPI case-folded common-pattern list. Login verifies existing hashes without applying the registration rules or updating hashes.

Argon2id uses 65536 KiB, three iterations and one lane. Unknown identities incur a verification against a synthetic PHC record. Registration hashes before attempting an insert with ON CONFLICT (email) DO NOTHING. Login checks the identity, hash and enabled status again inside the transaction that revokes the presented token and inserts its replacement.

## Session lifecycle

- Local and testing use `mallverse_session`. Production uses `__Host-mallverse_session` with Secure. Both are host-only, Path=/, HttpOnly and SameSite=Lax.
- The bearer value is 32 random bytes encoded as 43 unpadded base64url characters. The database stores only SHA-256 of the ASCII cookie value as a 32-byte BYTEA. Bound hex is converted by PostgreSQL decode. UUIDv4 identifies each customer and session.
- SESSION_SECONDS defaults to 43200 and must be an integer from 300 through 86400. PostgreSQL calculates absolute TIMESTAMPTZ expiry. Identity reads require expiry after clock_timestamp() and never renew a session.
- Logout sets revoked_at only where it is null. Existing revocation timestamps are preserved. Other devices remain independent. A failed replacement transaction rolls back revocation.
- Symfony also emits an Expires date at issue and uses its deletion sentinel with a past date at logout. FastAPI uses Max-Age on issue and an empty value at deletion. Both expire the browser cookie with Max-Age=0 and the same path and security attributes.

## Local throttling and deployment

The shared address gate covers login and registration together at 30 requests per 60 seconds. It runs after transport, Origin, CSRF and body framing. Each operation then allows five attempts per normalized email per 60 seconds, after field validation and before password strength or verification. Windows start with the first admitted attempt. Live-key caps are scoped to address (2048), register (1024) and login (1024). A full address pool rejects a new address before checking the login identity pool. Existing addresses with remaining quota can proceed. Pool separation protects identity capacity across operations. Upstream limits remain appropriate for distributed traffic, shared addresses and IPv6 prefixes.

### Storage boundary

Use PHP 8.4 on a local POSIX filesystem with working `posix_geteuid()`, advisory locks and atomic same-directory rename. Run the limiter in workers that handle one request at a time. It briefly sets a private process umask for exclusive file creation and restores it immediately. The canonical absolute path may contain no symlinks. Parent directories must already exist, belong to root or the effective PHP user, and disallow group and other writes. The limiter directory `storage/app/private/auth-<environment>` must belong to the effective PHP user with mode `0700`. State and lock files must be regular, singly linked, owned by that user and mode `0600`. The application rejects unexpected ownership or modes and leaves existing permissions intact. Ensure ACLs, mounts and other processes cannot replace or manipulate these entries.

The limiter checks file type before opening and checks the descriptor against fresh pathname metadata before use. It creates missing locks exclusively and verifies files created by a competing worker. Preserve `buckets.lock`, `argon-0.lock` and `argon-1.lock` across maintenance and worker restarts. Replacing a live lock path can leave workers locking different inodes. PHP pathname checks and nonblocking opens do not supply an atomic, directory-relative no-follow operation. Protection relies on trusted parent paths, a private directory and cooperating writers.

An unsuccessful `lstat()` is checked against a fresh directory listing and a second lookup. An unreadable listing or a listed entry with unavailable metadata fails closed. PHP exposes no portable errno for these calls. A filesystem that silently supplies incomplete or incoherent metadata can still conceal an existing entry. Avoid network, ephemeral and shared mounts for this limiter.

The bounded version-2 JSON envelope stores a clock watermark and scoped HMAC-SHA256 identifiers derived from the application key. No raw email, IP, credential or token is stored. PHP decodes duplicate object keys using last-key-wins semantics. The writer produces unique keys, and shape validation sees the decoded result, so protect the file from external writers. Replacement writes a new private file in the same directory, checks the writes, flushes and calls file `fsync()` where available, then closes and renames over the prior state. Failed replacement preserves the prior file, with best-effort removal of the temporary file. File sync does not guarantee directory-entry durability after power loss. Forced termination can leave a temporary file.

Bucket contention uses nonblocking `flock` with a 250 ms monotonic acquisition budget and jittered backoff. This budget does not cover filesystem latency or scheduling. The two Argon2id slots use immediate nonblocking lock attempts. Quota and capacity return `429 rate_limited` with an integer `Retry-After` of 1–60 seconds. Capacity uses the soonest expiry in the full pool and does not evict a live key. Contention and slot exhaustion return `Retry-After: 2`. Unsafe, unreadable or corrupt storage fails closed with a sanitized API error when the exception handler can render it.

Best-effort limiter diagnostics run after releasing the bucket lock and contain fixed event, scope or lock labels only. Expected responses and state persistence survive a throwing diagnostic sink. Conventional PHP-FPM resets the diagnostics throttle each request. Use deployment-level log aggregation and validate that the application error-reporting sink can fail without exposing details or losing the response contract. Database readiness does not inspect limiter storage. Monitor authentication errors and lock contention separately.

### Clock and version transitions

A backward clock step of five seconds or less relative to the last persisted watermark leaves that watermark and existing expiry timestamps unchanged. Expiry checks and Retry-After still use the current wall clock, so a backward step can increase the reported wait and extend an active restriction in elapsed time. Steps over five seconds rebase entries relative to the watermark, with remaining time capped at 60 seconds per rebase. The rebased state is persisted even on a subsequent quota or capacity denial. Successive backward jumps can extend an active restriction, and idle time since the previous write may be retained. A forward wall-clock step can expire live entries even within one PHP process. Use a stable clock. Application-key rotation permits fresh buckets immediately and leaves old identifiers consuming capacity until expiration, so coordinate it during a drained maintenance window.

Changing live permissions or replacing incompatible state requires separate owner authorization. Use this procedure with ingress paused for authentication.

1. Drain every auth writer, including in-flight requests, long-lived PHP workers, scheduled tasks and any process using this storage. Preserve all three lock files and their inode identities.
2. As an approved operator, confirm the canonical parent path and inspect directory, state and lock type, ownership, link counts and modes. Reject unexpected symlinks, multiple links or special files. If existing files are verified regular, singly linked and owned by the intended PHP user, correct legacy modes in place to `0600` and the limiter directory to `0700`. Reverify the same device and inode for each lock. Keep state bytes unchanged during permission correction. Ownership discrepancies require a separate reviewed repair before resuming service.
3. Verify actual persisted expiries under a stable clock while all writers remain drained. Account for the v2 clock watermark and any rebase persisted on a denied request. Time since the last accepted request is insufficient. Treat unreadable state or a clock discrepancy as unresolved. Preserve active restrictions until verified expired, and keep any archive private.
4. For v1 to v2, preserve the verified expired-only v1 state for automatic upgrade on the next accepted request. A v1 file with any active entry fails closed in v2. For v2 to v1, archive the verified expired-only v2 state before restoring v1. v1 cannot read a v2 envelope at any age. Resume auth traffic only after a single version is active and checks pass. Do not run mixed v1 and v2 writers against the same directory.

Before scaling across hosts or nonpersistent storage, validate an owner-approved shared atomic limiter or equivalent trusted edge controls. Validate filesystem and request-timeout behavior with the actual deployment runtime. Plan privileged maintenance of expired session history separately.

## Verification

From backend-laravel with Homebrew PHP 8.4 on PATH and the existing backend/.venv available:

```sh
vendor/bin/phpunit
python3 -B scripts/compare_auth.py
python3 -B scripts/compare_catalogue.py
```

The live auth script sends anonymous GET /me and OPTIONS only. It compares public JSON, status, cache and CORS headers and checks each independently generated request ID before excluding it from equality. Catalogue verification is documented separately.

PHPUnit uses the guarded Laravel testing role with rollback-only transactions. A competing insert uses a second verified test connection, a short local lock timeout and savepoints. Both transactions roll back. Disabled-state testing projects a disabled flag in SELECTs because the runtime cannot change that column. Test counters live in disposable per-test directories. Independent PHP workers exercise concurrent slot and counter enforcement. Run the permission case as a non-root user. Fault cases use disposable test directories and bounded subprocesses, including pre-open rejection and a simulated failure after the temporary file is written.

The Python test helper runs the existing FastAPI application with stubbed SQLAlchemy sessions. Synthetic test data crosses private process pipes. It compares registration, bad credentials, login, identity and logout responses with Laravel, using the same synthetic customer UUID. Password hashes and token digests are checked across runtimes. Random salts, raw cookie values, generated request IDs and absolute cookie dates are inherently independent. Neither original FastAPI database participates in these writes.
