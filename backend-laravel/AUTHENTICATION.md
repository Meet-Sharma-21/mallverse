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
| 429 | rate_limited | Retry-After 60 for a full window or key capacity, 2 for exhausted hash slots |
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

The address budget covers login and registration together, 30 per 60 seconds after transport, origin, CSRF, media and length checks. Each operation separately allows five attempts per normalized email per 60 seconds after field validation and before password strength or verification. Windows start on the first accepted attempt. The combined cap is 4096 live keys. Two nonblocking file locks bound simultaneous Argon2 calls.

The runtime needs writable private local storage under storage/app/private/auth-<environment>. Fixed-window counters use the server clock and keyed HMAC-SHA256 identifiers derived from the application key. A separate lock serializes pruning and atomic state replacement. The Python reference uses process-local keyed BLAKE2s and a monotonic clock. Laravel's counters persist across ordinary PHP requests and worker restarts on one host. Failed storage access or corrupt state fails closed. Restrict storage access and monitor disk availability, time synchronization, lock contention and memory.

Before scaling to multiple hosts, use a shared atomic limiter or trusted gateway with equivalent address and identity windows, expiry, key bounds and concurrency limits. Local file locking requires a filesystem with reliable advisory locks and atomic same-directory renames. Readiness checks catalogue metadata only. Plan privileged maintenance of expired history separately.

## Verification

From backend-laravel with Homebrew PHP 8.4 on PATH and the existing backend/.venv available:

```sh
vendor/bin/phpunit
python3 -B scripts/compare_auth.py
python3 -B scripts/compare_catalogue.py
```

The live auth script sends anonymous GET /me and OPTIONS only. It compares public JSON, status, cache and CORS headers and checks each independently generated request ID before excluding it from equality. Catalogue verification is documented separately.

PHPUnit uses the guarded Laravel testing role with rollback-only transactions. A competing insert uses a second verified test connection, a short local lock timeout and savepoints. Both transactions roll back. Disabled-state testing projects a disabled flag in SELECTs because the runtime cannot change that column. Test counters live in disposable per-test directories. Two independent PHP workers exercise concurrent slot and counter enforcement.

The Python test helper runs the existing FastAPI application with stubbed SQLAlchemy sessions. Synthetic test data crosses private process pipes. It compares registration, bad credentials, login, identity and logout responses with Laravel, using the same synthetic customer UUID. Password hashes and token digests are checked across runtimes. Random salts, raw cookie values, generated request IDs and absolute cookie dates are inherently independent. Neither original FastAPI database participates in these writes.
