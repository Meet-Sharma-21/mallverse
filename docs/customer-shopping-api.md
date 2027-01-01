# Authenticated Shopping Bag and Wishlist API

Phase 13.4B.4B implements the Laravel API and forward-only batch‑4 migration. The live development database remains on batch 3 until independent Codex security review, recovery checkpointing, clone rehearsal, and explicit owner migration approval.

## Architecture corrections from Phase 13.4B.4A

- **Merge policy changed from Sum to Max:** `merged_quantity = max(existing_customer_quantity, guest_quantity)`. Existing customer quantities are never lowered during merge even if stock later decreased.
- **Non-evictable split idempotency pools:** `mallverse.customer_shopping_operations` separates `guest_merge` (slots `1..16`, 3,600s TTL) from `bag_add`/`wishlist_move` (slots `17..144`, 120s TTL). Unexpired protected records are never evicted; full pools return `429 operation_capacity` with integer `Retry-After`.
- **Durable merge receipts:** Every `guest_merge` persists its original outcome receipt (`accepted`, `already_represented`, `adjusted`, `unavailable`, `unknown_listings`, `overflow`, `original_revision`) inside `customer_shopping_operations.receipt`. Replays return the exact original receipt even after subsequent bag edits.
- **Revision preconditions:** Every mutation requires `expected_revision`. Exact operation-key replays are resolved before revision validation.
- **Consistent snapshots:** `GET /api/v1/account/shopping` uses a `REPEATABLE READ READ ONLY` transaction. Mutations serialize on the customer row and lock the active session through commit. Bag, wishlist, live offers, inventory, media and numeric totals come from a single SQL statement.
- **Exact monetary strings:** Unit prices and historical `added_unit_price` remain safe JSON integers (`0..9007199254740991`); computed `line_total.amount_minor` and `subtotal.amount_minor` are always base-10 integer strings computed with PostgreSQL `numeric` arithmetic (zero PHP float or `ext-bcmath` dependency).
- **Explicit price-change acknowledgement:** Send `expected_unit_price: { amount_minor, currency }` on a bag update or add when the customer has reviewed that exact price. Any difference returns `409 price_conflict` and leaves the bag unchanged. Omission preserves the historical price on an existing line. New lines use the server-observed price.

## Authentication, security and transport

Every endpoint sits under `/api/v1/account/shopping`, inheriting existing middleware protections with zero Vite proxy or CORS changes:
- HttpOnly customer session cookie (`CustomerSessions::activeCustomer`), checking expiry, revocation, and disabled status.
- Customer identity derived solely from the session cookie (never accepted from request JSON or path).
- `Origin` allowlist and `X-MallVerse-CSRF: 1` required on `POST`, `PATCH`, and `DELETE`.
- `Content-Type: application/json`, matching `Content-Length`, max `8,192` bytes, no `Transfer-Encoding` on JSON writes.
- Empty body required on `DELETE`, with `expected_revision` passed exclusively as `?expected_revision=<non-negative-int>` (no duplicate or extra query parameters).
- Private `Cache-Control: no-store`, `Vary: Origin`, and `X-Request-ID` on every response.
- Separate single-node `AuthLimiter` fixed windows: `60/min/customer` for item mutations (`storage/app/private/shopping-{env}`) and `10/min/customer` for merges (`storage/app/private/shopping-merge-{env}`), independent from the profile/address bucket. Every authenticated mutation submission, including a replay or rejected mutation, counts once the limiter accepts it. A burst across a window boundary can fill the protected operation pool. Capacity exhaustion rolls back the mutation and returns the rounded-up time to the next available slot in `Retry-After`.
- **Customer isolation boundary:** Enforced by Laravel session predicates and parameterized `WHERE customer_id = ?` clauses. PostgreSQL row-level security (RLS) is not enabled; the runtime role `mallverse_laravel_app` is trusted application infrastructure and must not be shared with customers or third-party tools.

## Database schema (batch 4)

Authoritative item key: `mallverse.store_listings.id` (`listing_id`, UUID). No existing table is modified; `inventory.on_hand` and `inventory.reserved` are never mutated by shopping endpoints.

- `mallverse.customer_shopping_state` — `customer_id` (PK, FK `ON DELETE CASCADE`), `revision` (`bigint` `0..9007199254740991`), `updated_at`.
- `mallverse.customer_bag_items` — PK `(customer_id, listing_id)`, `slot` (`1..50`, unique per customer), `quantity` (`1..20`), server-derived `added_unit_price_minor` (`0..9007199254740991`), `added_currency` (`^[A-Z]{3}$`), timestamps. FK `listing_id` → `store_listings(id)` `ON DELETE RESTRICT`.
- `mallverse.customer_wishlist_items` — PK `(customer_id, listing_id)`, `slot` (`1..100`, unique per customer), `created_at`. FK `listing_id` → `store_listings(id)` `ON DELETE RESTRICT`.
- `mallverse.customer_shopping_operations` — PK `(customer_id, slot)`, `slot` (`1..144`), unique `(customer_id, operation_key)`, `kind` (`bag_add`, `wishlist_move`, `guest_merge`), pool CHECK (`guest_merge` in `1..16`, `bag_add`/`wishlist_move` in `17..144`), `request_hash` (`bytea`, 32 bytes), `result_revision`, `receipt` (`jsonb`, `<= 32,768` bytes), `created_at`, `expires_at` (`> created_at` and `<= created_at + 2 hours`).

Runtime grants (`mallverse_laravel_app`):
- `customer_shopping_state`: `SELECT`, `INSERT (customer_id, revision, updated_at)`, `UPDATE (revision, updated_at)`. No `DELETE`.
- `customer_bag_items`: `SELECT`, `DELETE`, `INSERT (customer_id, listing_id, slot, quantity, added_unit_price_minor, added_currency)`, `UPDATE (quantity, added_unit_price_minor, added_currency, updated_at)`.
- `customer_wishlist_items`: `SELECT`, `DELETE`, `INSERT (customer_id, listing_id, slot)`. No `UPDATE`.
- `customer_shopping_operations`: `SELECT`, `INSERT`/`UPDATE` on operational columns. No `DELETE`.
- No new grants on customers, sessions, OTP, addresses, catalogue, inventory, or migration ledger.

## Endpoints

| Method | Path under `/api/v1/account/shopping` | Body / Query | Success |
| --- | --- | --- | --- |
| `GET` | `/` | None | `200` full shopping snapshot + `merge_context` |
| `POST` | `/bag/items` | `{ listing_id, operation_key, expected_revision, quantity?, expected_unit_price? }` | `200` snapshot + `replayed`, `operation` |
| `PATCH` | `/bag/items/{listing}` | `{ quantity, expected_revision, expected_unit_price? }` | `200` snapshot |
| `DELETE` | `/bag/items/{listing}?expected_revision=N` | Empty | `200` snapshot |
| `POST` | `/wishlist/items` | `{ listing_id, expected_revision }` | `200` snapshot |
| `DELETE` | `/wishlist/items/{listing}?expected_revision=N` | Empty | `200` snapshot |
| `POST` | `/wishlist/items/{listing}/move-to-bag` | `{ operation_key, expected_revision }` | `200` snapshot + `replayed`, `operation` |
| `POST` | `/merge` | `{ merge_id, merge_context, expected_revision, bag[], wishlist[] }` | `200` snapshot + `replayed`, `merge_id`, `receipt` |

`listing_id`, `operation_key` and `merge_id` are UUIDs. `expected_revision` is a JSON integer except in the DELETE query. Bag add defaults to quantity 1. A move transfers one unit. Merge bag entries are `{listing_id, quantity}` and wishlist entries are listing UUIDs. Merge requires at least one entry and rejects duplicates within a list.

A protected item response includes `operation: {key, kind, revision, receipt}`. The kind is `bag_add` or `wishlist_move`. The receipt is `{listing_id, outcome, applied_quantity}` with outcome `added` or `incremented` and the final quantity from the original operation.

### Limits

- `max_bag_items`: `50` distinct listings
- `max_item_quantity`: `20` units per listing (also capped by live `greatest(on_hand - reserved, 0)`)
- `max_wishlist_items`: `100` distinct listings
- Request body: at most 8,192 bytes. A compact request with 50 bag items, 100 wishlist IDs, and the largest revision fits in 7,492 bytes.
- `item_operation` retry validity: `120` seconds (slots `17..144`, rate limit `60/min`)
- `guest_merge` retry validity: `3,600` seconds (slots `1..16`, rate limit `10/min`)

### Example snapshot (`GET /api/v1/account/shopping`)

```json
{
  "revision": 1,
  "merge_context": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "limits": { "max_bag_items": 50, "max_item_quantity": 20, "max_wishlist_items": 100 },
  "retry_windows_seconds": { "item_operation": 120, "guest_merge": 3600 },
  "summary": {
    "bag_line_count": 1,
    "bag_unit_count": 2,
    "wishlist_count": 0,
    "subtotal": { "amount_minor": "7999800", "currency": "INR" },
    "subtotal_status": "ready",
    "is_estimate": true
  },
  "bag": [
    {
      "listing_id": "215ca71c-1b83-4e9d-af80-8a06e5775689",
      "mall_slug": "mallverse",
      "store": { "slug": "nextech", "name": "NexTech", "floor_code": "G" },
      "product_code": "ELEC-LP-001",
      "name": "Laptop",
      "sku": "NT-LP-001-SLV",
      "label": "Silver",
      "primary_media": null,
      "quantity": 2,
      "unit_price": { "amount_minor": 3999900, "currency": "INR" },
      "added_unit_price": { "amount_minor": 3999900, "currency": "INR" },
      "price_changed": false,
      "availability": { "in_stock": true, "available_quantity": 3 },
      "line_total": { "amount_minor": "7999800", "currency": "INR" },
      "status": "available"
    }
  ],
  "wishlist": []
}
```

### Example Max merge receipt (`POST /api/v1/account/shopping/merge`)

```json
{
  "policy": "max",
  "original_revision": 2,
  "accepted": { "bag": [{ "listing_id": "...", "applied_quantity": 2 }], "wishlist": ["..."] },
  "already_represented": { "bag": [{ "listing_id": "...", "applied_quantity": 3 }], "wishlist": [] },
  "adjusted": [
    { "listing_id": "...", "reason": "capped_to_stock", "requested_quantity": 10, "applied_quantity": 3 }
  ],
  "unavailable": [
    { "list": "bag", "listing_id": "...", "reason": "out_of_stock" }
  ],
  "unknown_listings": [{ "list": "bag", "listing_id": "..." }],
  "overflow": { "bag": [], "wishlist": [] }
}
```

Each submitted entry appears in exactly one receipt category for its list. `accepted` and `already_represented` identify fully represented intent. `adjusted` reports the requested quantity and actual final bag quantity when stock limits an increase. The final quantity includes existing account units. Preserve partial intent as the original desired quantity for a later Max merge. Preserve entries in `unavailable`, `unknown_listings` and `overflow` for review. `unknown_listings` also covers unpublished listings absent from that customer’s list. Compare replay receipts structurally because JSON object key ordering may change. The top-level snapshot is current on replay, and `original_revision` identifies the original result.

## Policy rules

- **Revision semantics:** `revision` advances once for a changed shopping state. No-op wishlist adds, unchanged bag updates, no-op merges, replays and external catalogue changes leave it unchanged.
- **Retry validity:** Reuse the original key, operation, path and payload, including revision, for a bounded retry. Reordered merge entries and equivalent UUID case are canonicalized. Changed payload with an unexpired key returns `409 idempotency_conflict`. An expired record still in the ledger returns `409 operation_expired`. An expired slot may later be reclaimed. Measure the advertised window from the first send with a margin for uncertainty. On expiry, refresh and require an explicit new action.
- **Direct bag additions:** Require eligible published/active offer, currency match, inventory row present, and sufficient stock.
- **Existing bag items:** Remain visible when stock drops or the offer becomes unavailable; never silently deleted; downward quantity reductions are always permitted; upward increases require eligible offer and sufficient stock. Unavailable lines omit unpublished/private catalogue metadata (`name`, `sku`, `label`, `unit_price`, `primary_media` are `null`) and withhold `subtotal` (`subtotal_status: "incomplete"`).
- **Wishlist items:** Eligible offers with zero stock can be saved. Previously saved offers that become unavailable omit private metadata. An unpublished offer and an unknown UUID both return `404 listing_not_found` for a new save.
- **Guest merge:** Does not create new bag rows for unpublished/archived/out-of-stock/unknown listings. Existing customer quantities are never reduced. Overflow items (`>50` bag / `>100` wishlist) return in `receipt.overflow` without being dropped.
- **Subtotal:** Always an estimate (`is_estimate: true`); checkout must independently validate live prices, taxes, shipping, and stock.

## Error codes

| Status | Code | Meaning |
| --- | --- | --- |
| 401 | `authentication_required` | Missing, expired, revoked, or disabled session |
| 403 | `origin_denied`, `csrf_failed` | Origin or CSRF marker failed |
| 404 | `listing_not_found`, `bag_item_not_found`, `wishlist_item_not_found` | Missing, malformed, or unowned UUID |
| 405 | `http_405` | Unsupported wire method |
| 409 | `listing_unavailable`, `insufficient_stock`, `quantity_limit`, `bag_limit`, `wishlist_limit`, `revision_conflict`, `idempotency_conflict`, `operation_expired`, `price_conflict`, `merge_context_changed` | Business precondition or concurrency conflict |
| 411 / 413 / 415 | `length_required`, `request_too_large`, `json_required` | Invalid framing, >8,192B body, or non-JSON media type |
| 422 | `invalid_request` | Malformed JSON, unknown field, invalid UUID/quantity/revision, duplicate merge listing, or unexpected query param |
| 429 | `rate_limited`, `operation_capacity` | Rate limit or full unexpired idempotency pool (integer `Retry-After`) |
| 503 | `service_not_ready` | Database/limiter unavailable or lock timeout |

## Future frontend synchronization contract (Phase 13.4B.4D)

- Extend the shopping singleton and keep authenticated snapshots and the opaque `merge_context` in memory. It is bound to the exact session and required only for merge submissions. Never put it, customer identifiers, private shopping items, or session data in persistent storage or tab messages.
- Queue authenticated mutations per customer-wide revision. Capture an in-memory session generation when scheduling work. On account change or logout, cancel or discard older work and its responses. Reject snapshots below the last applied revision. At equal revisions, use request ordering so an old price or stock view cannot overwrite a newer view. The operation receipt revision describes an earlier result and must not drive snapshot ordering.
- Protect guest reads, writes, merges and reconciliation with the same Web Lock. Use BroadcastChannel to announce invalidation and trigger a refresh. BroadcastChannel and localStorage alone do not provide mutual exclusion. Without reliable locking, disable automatic merges and destructive reconciliation.
- Freeze `{ merge_id, merge_context, expected_revision, bag, wishlist }` in memory for same-session retries. Under the guest lock, reconcile only submitted items whose local intent still matches the frozen snapshot. Clear fully represented entries and retain unresolved or partially represented intent.
- If the session changes or a reload loses the binding, keep the guest items and require explicit review and recovery. A fresh GET returns the current session’s context. Never substitute that context into an interrupted operation automatically. An explicitly approved new merge uses a new UUID and the latest revision. Cross-tab notifications should contain only a change signal.
- On price or revision conflict, refresh and ask the customer to review before sending a new mutation. Honor `Retry-After` for both 429 codes. Retry keyed operations with unchanged data only inside their window and session. On expiry or ambiguous outcome without a receipt, refresh and leave guest intent intact until explicit recovery.

## Verification

Run from `backend-laravel`:

```sh
/bin/bash scripts/verify_baseline.sh --customer-shopping
```

## Known limitations

- Single-node file-locked `AuthLimiter` does not share rate limits across multiple application hosts.
- PostgreSQL `jsonb` key order differs from PHP insertion order on receipt replay.
- Expired operation keys that have already been reclaimed for newer slots cannot be distinguished from brand-new keys outside the advertised retry window.
- Checkout, payment, order creation, taxes, shipping, and inventory reservation are out of scope.
