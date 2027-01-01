# Customer profile and saved address API

Phase 13.4B.3C.3A introduces the Laravel API and a forward-only batch‑3 migration. The development database remains on batch 2 until the separately authorized migration. The existing account UI and `/api/v1/auth/me` response retain their current behavior.

## Authentication and transport

Use the existing HttpOnly customer session cookie. The server checks session expiry, revocation, and customer status. The authenticated cookie determines the customer UUID for every profile and address operation. Requests cannot specify the customer, slot, or privilege state.

For `POST`, `PATCH`, and `DELETE`, the browser must supply its approved Origin and `X-MallVerse-CSRF: 1`. JSON mutations require `Content-Type: application/json`, a matching `Content-Length`, and at most 8,192 bytes. The delete and set-default actions take an empty body. Account mutations share a separate fixed window of 30 attempts per authenticated customer per 60 seconds. The ledger is stored in the private local application storage used by the existing limiter and is scoped to one installation.

All private account responses use `Cache-Control: no-store` and `X-Request-ID`. Keep returned addresses in application memory. Exclude them from web storage, analytics and request logging. Use the existing HTTPS and trusted Origin policy.

For frontend integration, extend Vite's scoped cookie forwarding from `/api/v1/auth/` to include `/api/v1/account/`. Retain the selected-backend cookie scope and never forward unrelated cookies. Before production rollout, apply the private auth route's transport, caching and compression policy to the account route and verify it on the serving edge.

## Endpoints

| Method | Path under `/api/v1/account` | Body | Success |
| --- | --- | --- | --- |
| GET | `/profile` | None | `200` with the profile |
| PATCH | `/profile` | One or both of `first_name`, `last_name` | `200` with the profile |
| GET | `/addresses` | None | `200` with `{"addresses":[]}` or the saved addresses |
| POST | `/addresses` | Required address fields and optional `landmark`, `is_default` | `201` with the address |
| PATCH | `/addresses/{address}` | At least one editable address field | `200` with the updated address |
| DELETE | `/addresses/{address}` | Empty | `204` |
| PATCH | `/addresses/{address}/default` | Empty | `200` with the default address |

A synthetic profile update and response:

```json
{"first_name":"अनन्या","last_name":"सेन"}
```

```json
{
  "id": "51f5fae7-63c1-4fc0-a8c9-151418c3f2e1",
  "first_name": "अनन्या",
  "last_name": "सेन",
  "email": null,
  "masked_phone": "+91 ••••• ••012",
  "email_verified": false,
  "phone_verified": true,
  "has_password": false
}
```

Verification flags reflect stored timestamps. A missing identity has a false verification flag. The raw authentication phone and password hash are never returned. Password presence is reported independently of email verification. Names accept Unicode normalized to NFC, with surrounding space removed and up to 80 Unicode characters. Empty strings and `null` clear names. Omitted fields retain their values.

A synthetic address creation body:

```json
{
  "recipient_name": "अनन्या सेन",
  "mobile": "9000000011",
  "house_number": "4B",
  "street": "Fixture Street",
  "locality": "Fixture Area",
  "landmark": null,
  "city": "Mumbai",
  "state": "Maharashtra",
  "pin_code": "400001",
  "country_code": "IN",
  "is_default": true
}
```

The saved response adds `id`, `masked_mobile`, `created_at` and `updated_at` in UTC. It contains the same editable fields, with `mobile` normalized to `+919000000011` and `is_default` set to the actual saved state. It omits the owner UUID and internal slot. Only the owning session can receive the full delivery phone, so the form can edit it. It remains separate from the authentication phone.

| Address field | Validation |
| --- | --- |
| `recipient_name` | Required, 1–100 characters |
| `mobile` | Indian 10-digit mobile starting with 6–9, with optional `+91`. Stored in canonical E.164 form |
| `house_number`, `locality` | Required, 1–120 characters each |
| `street` | Required, 1–160 characters |
| `landmark` | Optional, up to 120 characters. Empty string or `null` clears it |
| `city` | Required, 1–100 characters |
| `state` | Exact name from the 36 states and union territories used by the approved address form |
| `pin_code` | Six ASCII digits with a nonzero first digit |
| `country_code` | `IN` |
| `is_default` | Optional boolean at creation. Later changes use the dedicated default action |

The frontend adapter can map the existing camel-case draft fields to these snake-case API fields and map its fixed `India` label to `IN`. Text fields accept Unicode NFC and reject control and line-break characters. Unknown fields, malformed JSON, and empty updates are rejected.

The first address is always default. Creating a requested default or selecting an existing address transfers the default atomically. Deleting it promotes the oldest remaining address by creation timestamp and then UUID. With zero addresses there is no default. Lists return the default first, then use the same stable order. Customers can save 20 addresses. PostgreSQL enforces at most one default with a partial unique index and limits each customer to 20 numbered slots. The service locks the customer row in every mutation transaction, including when no addresses exist, and releases slots on deletion.

## Errors

Errors use the existing MallVerse problem JSON with a request ID and a generic public message.

| Status | Code | Meaning |
| --- | --- | --- |
| 401 | `authentication_required` | Missing, expired, revoked, or disabled session |
| 403 | `origin_denied`, `csrf_failed` | Origin or mutation marker failed |
| 404 | `address_not_found` | Missing, malformed, or inaccessible address UUID |
| 405 | `http_405` | Method unsupported |
| 409 | `address_limit` | Customer has 20 addresses |
| 411 / 413 / 415 | `length_required` / `request_too_large` / `json_required` | Invalid body framing, size or media type |
| 422 | `invalid_request` | Malformed or unsupported fields |
| 429 | `rate_limited` | Mutation limit exceeded, with integer `Retry-After` |
| 503 | `service_not_ready` | Account schema or required database/limiter operation unavailable, including a lock timeout |

## Database and rollout

`mallverse.customers` adds nullable `varchar(80)` `first_name` and `last_name`. `mallverse.customer_addresses` has a UUID primary key, customer UUID foreign key, bounded delivery fields, default flag, UTC-capable timestamps, and a per-customer slot. The address foreign key cascades only if a separately authorized customer deletion occurs. Phase 3A adds no customer-delete capability.

The migration grants runtime `UPDATE (first_name, last_name)` on customers. The existing customer SELECT grants remain sufficient for profile reads and the name update grant permits the customer row lock. Address grants are `SELECT, DELETE`, column-level INSERT for the ID, owner, slot, editable fields and default flag, and column-level UPDATE for editable fields, default flag and `updated_at`. The runtime cannot change address IDs, owners, slots, or creation timestamps. PostgreSQL schema ownership, ledger privileges, public grants, and authentication field privileges remain under their existing controls.

Customer-level isolation is enforced by Laravel's session and owner predicates. The runtime role is trusted application infrastructure and its direct SQL privileges cover all rows in the address table. It must not be shared with customers or third-party tools. The new migration grants no database CONNECT privileges. The current development runtime has no CONNECT ACL on the other MallVerse databases. The system databases `postgres` and `template1` retain inherited PUBLIC CONNECT; the runtime's loopback SCRAM rule is scoped to `mallverse_laravel_dev`.

The shared runner pins the PostgreSQL major version, migrator and schema owners, historical Alembic revision, exact OTP and account schema signatures, and qualified ledger. It serializes with the previous migration runner and commits the DDL, grants and single batch‑3 marker together. Replay is a verified no-op only when the schema and grants match the expected batch‑3 signature. The disposable fixture forces a failed ledger write, verifies rollback and legacy data preservation, and checks that schema drift blocks replay.

For the live database name the runner requires an independent read-only peer PDO from the future operator wrapper. It pins port `55432`, OID `16859`, and cluster `7720525215699676141`, then matches a transaction-local challenge label and backend PID to the loopback migrator connection using the peer's PostgreSQL activity view. Phase 3A provides no live launch command. While the schema remains on batch 2, unknown, expired, or missing sessions still receive `401` and authenticated profile or address reads return private `503` responses. The existing auth, catalogue, and readiness APIs continue to use their existing schema.

Before the controlled development migration, separately authorize a maintenance window, establish the exact approved checkout and unchanged migration files, verify the target OID `16859` and cluster ID `7720525215699676141`, and check the existing adoption batch 1 and OTP batch 2. Quiesce writers, create and checksum a fresh database-scoped checkpoint, then verify its isolated restoration and rehearse batch 3 against that restore. Use a separately reviewed live wrapper tied to the approved target and existing migrator credentials. Obtain explicit owner confirmation before execution and recheck data, grants, ledger and service health before reopening writes.

The [controlled migration runbook](customer-account-migration.md) records the fresh checkpoint, isolated restore procedure, and exact operator command.

Run the account fixture from `backend-laravel` with `/bin/bash scripts/verify_baseline.sh --customer-account`.
