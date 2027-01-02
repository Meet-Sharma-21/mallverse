# Admin-Configurable Commerce Policy Management

MallVerse separates editable commercial policy parameters from hardcoded source code, authentication rules, credentials, payment secrets, and database privileges. This document defines the database-backed, versioned commerce policy architecture prepared in Phase 13.4C.2 and the contract for the future authorized Admin Panel.

## Editable Commercial Settings (Version 1 Bootstrap Defaults)

Every policy version is a strictly typed, immutable row in `mallverse.commerce_policy_versions`. Arbitrary unvalidated key-value blobs are intentionally excluded.

| Field | Type / Constraint | Initial Default |
| --- | --- | --- |
| `currency` | 3 uppercase ASCII letters (`^[A-Z]{3}$`) | `'INR'` |
| `cod_enabled` | boolean | `true` |
| `cod_max_payable_exclusive_minor` | `numeric(24,0)`, `1..9007199254740991` (strictly `<`) | `2000000` (₹20,000.00) |
| `cod_fee_minor` | `numeric(24,0)`, `0..9007199254740991` | `0` (₹0.00) |
| `standard_delivery_enabled` | boolean | `true` |
| `standard_delivery_fee_minor` | `numeric(24,0)`, `0..9007199254740991` | `9900` (₹99.00) |
| `free_standard_delivery_enabled` | boolean | `true` |
| `free_standard_delivery_threshold_minor` | nullable `numeric(24,0)` (required if enabled) | `199900` (₹1,999.00) |
| `express_delivery_enabled` | boolean | `true` |
| `express_delivery_fee_minor` | `numeric(24,0)`, `0..9007199254740991` | `19900` (₹199.00) |
| `standard_delivery_min_days` | `smallint`, `0..60`, `<= max` | `3` |
| `standard_delivery_max_days` | `smallint`, `0..60` | `5` |
| `express_delivery_min_days` | `smallint`, `0..60`, `<= max` | `1` |
| `express_delivery_max_days` | `smallint`, `0..60` | `2` |
| `quote_validity_seconds` | `integer`, `60..86400` | `900` (15 min) |
| `payment_reservation_seconds` | `integer`, `60..86400` | `900` (15 min) |

Combined constraints:
- At least one delivery method must be enabled (`standard_delivery_enabled OR express_delivery_enabled`).
- `free_standard_delivery_threshold_minor` is required when `free_standard_delivery_enabled = true`.
- `min_days <= max_days` for both standard and express delivery.
- `cod_enabled = false` is valid (safely disables COD for all order values; if no online provider is active, checkout blocks placement while preserving the bag).

## Audit, Immutability & Rollback

Each row in `mallverse.commerce_policy_versions` records:
- `id` (UUID), monotonic `version` (`1, 2, 3, ...`), `previous_version_id`, optional `rollback_of_version_id`.
- `actor_type`: `'system_bootstrap'` (`system:<slug>`) or `'admin_user'` (`admin:<uuid>`). Bootstrap never fabricates an administrator identity.
- `change_reason`: required trimmed non-control text (`1..300` characters).
- `version_digest`: SHA-256 over the canonical sorted JSON representation of all commercial settings (verified on every runtime read!).
- `created_at`: immutable UTC `timestamptz`.

Database triggers prevent:
- Updating or deleting any row in `commerce_policy_versions`.
- Deleting `commerce_policy_active` or skipping/rewinding `policy_version`.
- Inserting non-contiguous or forked `previous_version_id` chains.

**Rollback semantics:** `CommercePolicyPublisher::rollbackToVersion()` creates and activates a **new** version containing the validated historical values with `rollback_of_version_id` referencing the source version. Historical rows are never overwritten.

## Concurrency & Historical Order Protection

- Policy publication (`CommercePolicyPublisher::publish`) requires an explicit `expectedCurrentVersion` and acquires the exclusive PostgreSQL transaction advisory lock `(13805, 1)`. Concurrent publishers with stale versions fail with `PolicyConflictException`.
- Checkout previews and order placements acquire the **shared** advisory lock `(13805, 1)` before reading `commerce_policy_active`, allowing parallel shoppers while preventing a policy publication from changing terms midway through order placement.
- Quotes persist `policy_version_id` and `policy_version`. If the active policy changes before placement, placement rejects with `409 policy_changed`, preserving the bag and requiring fresh customer review.
- Placed orders permanently persist their accepted `policy_version_id`, `policy_version`, `accepted_terms`, pricing totals, and delivery dates. Future policy updates never recalculate historical orders.
- If the active policy row is missing or fails integrity/digest verification, checkout fails closed with `503 service_not_ready` and never falls back to hardcoded defaults.

## Security & Permission Separation

- Customer-facing runtime role (`mallverse_laravel_app`) has **`SELECT` only** on `commerce_policy_versions` and `commerce_policy_active`. It cannot insert, update, delete, publish policies, or forge audit records.
- No administrative HTTP endpoint, Admin Panel UI, default admin account, or temporary admin password exists in Phase 13.4C.2.
- Ordinary editable commercial settings remain strictly separated from security controls, authentication rules, credentials, payment secrets, and database privileges.

## Future Admin Panel Integration Contract

Before exposing administrative policy endpoints in a future phase, implement and independently verify:

1. Dedicated administrator authentication, MFA/step-up, RBAC (`commerce_policy.read`, `commerce_policy.publish`), CSRF, trusted Origin, and immutable admin audit logging.
2. Separate least-privilege admin database role (never sharing `mallverse_laravel_app`) granted only `SELECT, INSERT` on `commerce_policy_versions` and `SELECT, UPDATE` on `commerce_policy_active`.
3. Proposed internal/admin routes (future only):
   - `GET /api/v1/admin/commerce-policy` — current active policy + version metadata.
   - `GET /api/v1/admin/commerce-policy/versions` — paginated immutable history.
   - `POST /api/v1/admin/commerce-policy/versions` — validate & publish new version with `expected_current_version` + `change_reason`.
   - `POST /api/v1/admin/commerce-policy/rollback` — publish new version from historical `target_version` with `expected_current_version` + `change_reason`.

## Future Normalized Expansion Points

Add typed, version-linked tables rather than arbitrary JSON blobs when introducing:
- Delivery PIN serviceability rules & COD exclusions by location.
- Payment provider availability & routing rules.
- Delivery partner configurations and additional shipping methods.
- Promotional rules & coupon definitions.
- Production tax/GST profile integration.
- Configurable cancellation windows and refund rules.
