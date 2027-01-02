# Authenticated Checkout and Order Management API

Phase 13.4C.2 implements the Laravel checkout/order backend foundation, admin-configurable commerce policy tables, and forward-only batch-5 migration source. The live development database remains on batch 4 until independent security review, fresh recovery checkpointing, clone rehearsal, and explicit owner migration approval.

## Approved Commercial Development Defaults

All editable commercial values are stored in the versioned database policy (`mallverse.commerce_policy_versions` + `mallverse.commerce_policy_active`) and are never hardcoded in checkout business logic. Initial bootstrap values (policy version `1`, actor `system:batch_5_bootstrap`):

- **Currency:** `INR` (minor units = paise; base-10 integer strings serialized for frontend `BigInt` compatibility; zero floating-point arithmetic).
- **Standard delivery:** Enabled, `₹99.00` (`9900` paise), estimated `3–5` calendar days (`Asia/Kolkata`).
- **Free standard delivery:** Enabled at merchandise subtotal after discounts `>= ₹1,999.00` (`199900` paise).
- **Express delivery:** Enabled, `₹199.00` (`19900` paise), estimated `1–2` calendar days (`Asia/Kolkata`). Remains chargeable above the standard free-delivery threshold.
- **Cash on Delivery (COD):** Enabled, additional fee `₹0.00` (`0` paise), **strict exclusive maximum payable total `< ₹20,000.00` (`< 2000000` paise)**.
  - `₹19,999.99` (`1999999` paise): COD allowed.
  - `₹20,000.00` (`2000000` paise): COD unavailable.
  - `₹20,000.01` (`2000001` paise): COD unavailable.
  - Delivery charges and any configured COD fee are included when evaluating COD eligibility.
- **Tax treatment:** Development catalogue prices are tax-inclusive (`tax_minor: "0"`, `tax_inclusive: true`). No GST rates are invented or added automatically. Development pricing is not claimed as production tax compliant.
- **Discounts & coupons:** Initially `0`; coupon functionality is deferred.
- **Quote validity:** `900` seconds (15 minutes). Checkout preview never reserves stock.
- **Future online reservation validity:** `900` seconds (15 minutes). Online payments are disabled and fail closed until the payment simulator phase is approved.
- **Order scope:** One Indian delivery address per order. Multiple stores within the same mall share one combined order and delivery charge while preserving per-item store attribution. Cross-mall and mixed-currency checkouts are rejected.

## Authentication, Transport and Rate Limits

Every endpoint lives under `/api/v1/account` and inherits the existing middleware protections:

- HttpOnly customer session cookie (`CustomerSessions::activeCustomer`), checking expiry, revocation, and disabled status.
- Customer identity derived solely from the active session (client-supplied `customer_id`, prices, fees, or COD overrides are rejected).
- `Origin` allowlist and `X-MallVerse-CSRF: 1` required on all `POST` endpoints.
- `Content-Type: application/json`, matching `Content-Length`, max `8,192` bytes, no `Transfer-Encoding` on `POST` writes.
- `Cache-Control: no-store`, `Vary: Origin`, and `X-Request-ID` on every response.
- Equivalent private `404 resource_not_found` for missing, malformed, or foreign order/address/quote UUIDs. Order numbers alone never authorize access.
- Single-node file-locked `AuthLimiter` fixed windows (both customer and source-address buckets, returning integer `Retry-After`):
  - `delivery-options` + `preview`: `15/min/customer`, `30/min/IP`
  - `POST /orders`: `5/min/customer`, `20/min/IP`
  - `POST /orders/{id}/cancel`: `5/min/customer`, `20/min/IP`
  - `GET /orders`, `GET /orders/{id}`, `GET /orders/{id}/tracking`: `60/min/customer`, `120/min/IP`

## Implemented Customer Endpoints

| Method | Path under `/api/v1/account` | Body / Query | Success |
| --- | --- | --- | --- |
| `POST` | `/checkout/delivery-options` | `{ expected_revision, address_id }` | `200` delivery & payment eligibility breakdown |
| `POST` | `/checkout/preview` | `{ expected_revision, address_id, delivery_method, payment_method }` | `200` placeable 15-min quote |
| `POST` | `/orders` | `{ quote_id, placement_key, expected_revision }` | `201` new order / `200` replay (`replayed: true`) |
| `GET` | `/orders` | `?limit=1..30&cursor=...` | `200` cursor-paginated order history |
| `GET` | `/orders/{id}` | None | `200` immutable order detail |
| `GET` | `/orders/{id}/tracking` | None | `200` append-only status timeline |
| `POST` | `/orders/{id}/cancel` | `{}` or `{ reason_code }` | `200` updated order (`already_cancelled: bool`) |

### Future Payment Endpoints (Documented Only — Not Exposed)

Do not expose these until the interactive payment simulator phase is separately approved:

- `POST /api/v1/account/orders/{id}/payments` — initiate a payment attempt for an `awaiting_payment` order.
- `GET /api/v1/account/orders/{id}/payment-status` — read customer-safe payment attempt status.

### Synthetic `POST /api/v1/account/checkout/delivery-options` Example

Request:
```json
{
  "expected_revision": 2,
  "address_id": "20000000-0000-4000-8000-000000000001"
}
```

Response (`200`):
```json
{
  "shopping_revision": 2,
  "mall_slug": "mallverse",
  "currency": "INR",
  "address": {
    "id": "20000000-0000-4000-8000-000000000001",
    "city": "Mumbai",
    "state": "Maharashtra",
    "pin_code": "400001",
    "country_code": "IN",
    "serviceable": true
  },
  "policy": {
    "version": 1,
    "currency": "INR",
    "cod_enabled": true,
    "cod_max_payable_exclusive": { "amount_minor": "2000000", "currency": "INR" },
    "cod_fee": { "amount_minor": "0", "currency": "INR" },
    "free_standard_delivery_enabled": true,
    "free_standard_delivery_threshold": { "amount_minor": "199900", "currency": "INR" },
    "quote_validity_seconds": 900
  },
  "subtotal": { "amount_minor": "150000", "currency": "INR" },
  "discount": { "amount_minor": "0", "currency": "INR" },
  "tax": { "amount_minor": "0", "currency": "INR" },
  "tax_inclusive": true,
  "can_place_any_order": true,
  "delivery_options": [
    {
      "method": "standard",
      "label": "Standard Delivery",
      "enabled": true,
      "available": true,
      "charge": { "amount_minor": "9900", "currency": "INR" },
      "free_delivery_applied": false,
      "estimated_min_date": "2027-01-05",
      "estimated_max_date": "2027-01-07",
      "reason_code": null,
      "message": null,
      "payment_options": [
        {
          "method": "cod",
          "available": true,
          "fee": { "amount_minor": "0", "currency": "INR" },
          "payable_total": { "amount_minor": "159900", "currency": "INR" },
          "reason_code": null,
          "message": null
        },
        {
          "method": "online_simulated",
          "available": false,
          "fee": { "amount_minor": "0", "currency": "INR" },
          "payable_total": { "amount_minor": "159900", "currency": "INR" },
          "reason_code": "online_payment_unavailable",
          "message": "Online payments are not currently available."
        }
      ]
    }
  ]
}
```

When COD is ineligible (`cod_disabled` or `cod_limit_exceeded`), `delivery-options` returns `200` with `available: false`, the exact `reason_code`, and a customer-friendly `message`, while `POST /checkout/preview` rejects ineligible payment methods with `422 payment_method_unavailable` so a `200` preview always represents a placeable quote.

## Monetary Representation & Calculation

Every monetary object uses `{ "amount_minor": "<base-10 integer string>", "currency": "INR" }`. All arithmetic uses PHP `bcmath` scale-0 integer strings (`MinorMoney`) and PostgreSQL `numeric(24,0)`.

```
merchandise_after_discount = subtotal - discount
delivery_charge            = 0 when standard AND free_standard_delivery_enabled AND merchandise_after_discount >= threshold
                             else standard_delivery_fee (for standard)
                             or express_delivery_fee (for express, always chargeable)
cod_payable_total          = merchandise_after_discount + delivery_charge + cod_fee
cod_eligible               = cod_enabled AND cod_provider_available AND cod_payable_total < cod_max_payable_exclusive
final_total                = merchandise_after_discount + delivery_charge + payment_fee + tax (tax = 0, tax_inclusive = true)
```

## Quote Lifecycle, Idempotency & Recovery

- Active quotes expire after `quote_validity_seconds` (15 minutes). Equivalent unexpired unconsumed quotes are reused (`reused: true`), keyed by `terms_digest`. At most `20` unexpired unconsumed quotes are allowed per customer (`429 operation_capacity` with `Retry-After`).
- `orders.quote_id` has a `UNIQUE` constraint without a foreign key to `checkout_quotes`, ensuring future quote cleanup never invalidates historical orders.
- Placement requires a UUID `placement_key`. Exact replays (`customer_id, placement_key, placement_request_digest`) return `200` with `replayed: true` and survive quote expiry, quote cleanup and bag clearing. Reusing the same `placement_key` with a different payload, or sending a different key for a consumed quote, returns `409 idempotency_conflict`.
- Order numbers follow `MV-YYYY-NNNNNN` with at least six counter digits. An insert trigger assigns the number using the Asia/Kolkata order year and a transactional owner-only allocator.
- Any change to prices, quantities, address fields/version, address deletion, policy version, currency, availability, stock, or IST delivery date between preview and placement rejects placement cleanly without modifying stock or clearing the bag.

## Order, Payment & Fulfillment State Machines

Independent columns on `mallverse.orders` are constrained together by `ck_orders_state_combination`:

- **COD placement:** `confirmed / due_on_delivery / unfulfilled` (`inventory.on_hand` deducted once; allocation `consumed`).
- **Future online placement (isolated test doubles only):** `awaiting_payment / pending / unfulfilled` (`inventory.reserved` incremented; allocation `reserved`).
- **Successful online payment:** `confirmed / paid / unfulfilled` (`reserved` and `on_hand` decremented; allocation `consumed`).
- **Customer cancellation before dispatch:**
  - `awaiting_payment` → `cancelled / cancelled / cancelled` (allocation `reserved → released`, `inventory.reserved` decremented).
  - COD `confirmed` (`unfulfilled` or `processing`) → `cancelled / cancelled / cancelled` (allocation `consumed → restored`, `inventory.on_hand` restored once).
  - Dispatched (`shipped`/`delivered`), `completed`, `expired`, and paid online orders return `409 cancellation_unavailable`.
  - Repeated cancellation is idempotent (`already_cancelled: true`) and never double-restores stock.
- **Online expiry:** `awaiting_payment` past `payment_due_at` → `expired / expired / cancelled` (allocation `reserved → released`). Late confirmations after expiry/cancellation append `payment_late_received` without resurrecting the order.
- **COD delivery & collection (internal restricted service only):** `processing → shipped → delivered → completed / paid / delivered`.

## Deterministic Lock Acquisition Order

1. **Commerce policy publication (internal):** exclusive advisory lock `(13805, 1)` → `commerce_policy_active FOR UPDATE` → insert `commerce_policy_versions` → update `commerce_policy_active`. Never locks customer, order, or inventory rows.
2. **Checkout preview / delivery options:** `customers FOR NO KEY UPDATE` → `customer_sessions FOR SHARE` → shared advisory lock `(13805, 1)`.
3. **COD order placement:** `customers FOR NO KEY UPDATE` → `customer_sessions FOR SHARE` → shared advisory lock `(13805, 1)` → `checkout_quotes FOR UPDATE` → `order_number_counters` upsert → insert `orders`, `order_items`, `order_delivery_addresses`, `order_status_events` → `checkout_consume_cod_order` (`orders FOR UPDATE` → `FOR SHARE` on the listing, mall, store, variant and product, in listing ID order → `inventory FOR UPDATE` in `listing_id ASC`) → delete purchased `customer_bag_items` → advance `customer_shopping_state.revision`.
4. **Customer cancellation:** `customers FOR NO KEY UPDATE` → `customer_sessions FOR SHARE` → `checkout_cancel_customer_order` (`orders FOR UPDATE` → `payment_attempts FOR UPDATE` → `order_inventory_allocations FOR UPDATE` in `listing_id ASC` → `inventory FOR UPDATE` in `listing_id ASC`).
5. **Payment resolution / expiry / fulfillment (restricted):** `orders FOR UPDATE` → `payment_attempts FOR UPDATE` → `order_inventory_allocations FOR UPDATE` in `listing_id ASC` → `inventory FOR UPDATE` in `listing_id ASC`.

## Error Codes

| Status | Code | Meaning |
| --- | --- | --- |
| 401 | `authentication_required` | Missing, invalid, expired, revoked, or disabled session |
| 403 | `origin_denied`, `csrf_failed` | Untrusted `Origin` or missing/invalid `X-MallVerse-CSRF` |
| 404 | `resource_not_found` | Missing, malformed, or foreign address/quote/order UUID |
| 405 | `http_405` | Unsupported wire method |
| 409 | `quote_expired`, `quote_changed`, `policy_changed`, `revision_conflict`, `bag_empty`, `insufficient_stock`, `listing_unavailable`, `idempotency_conflict`, `payment_pending`, `cancellation_unavailable` | Precondition or concurrency conflict |
| 411 / 413 / 415 | `length_required`, `request_too_large`, `json_required` | Framing, >8,192B body, or non-JSON media type |
| 422 | `invalid_request`, `payment_method_unavailable`, `delivery_unavailable` | Invalid payload, cross-mall/mixed currency, unavailable delivery or payment method (including COD limit/disabled) |
| 429 | `rate_limited`, `operation_capacity` | Rate limit or 20 active quote cap (integer `Retry-After`) |
| 503 | `service_not_ready` | Missing/invalid policy, database unavailable, or lock timeout |

## Expiry Worker Prerequisites

`php artisan checkout:expire-reservations --limit=25` (bounded `1..100`) exists as a **manual, unscheduled** command. It requires a privileged database role with `EXECUTE` on `mallverse.checkout_expire_pending_order(uuid)` and fails safely if run under `mallverse_laravel_app`. Each due order expires in its own transaction so worker interruption leaves zero partial state.

`php artisan checkout:prune-quotes` is a manual, unscheduled operation for an authorized migrator connection. It removes up to 100 expired quotes per invocation and skips rows locked by other transactions. Customers can still replay committed orders using the original placement key and payload.

## Frontend Integration Notes (Deferred Phase)

- Send exact `expected_revision` from the in-memory shopping snapshot.
- Treat all checkout monetary values as base-10 integer strings (`BigInt`).
- Render delivery options and customer-friendly COD eligibility reasons from `POST /checkout/delivery-options`.
- Generate a fresh UUID `placement_key` per intentional order submission and reuse it strictly on retries of the exact same `(quote_id, expected_revision)`.
- If a response is lost, recover through an exact replay under the same customer session. After a reload, order history can help locate a committed order. If the original placement key and payload are unavailable, history alone cannot establish whether a particular submission committed. Do not silently place another order.
- On `409 policy_changed`, `409 quote_changed`, `409 quote_expired`, or `409 revision_conflict`, refresh shopping/checkout state and require explicit customer re-review before placing.
- Never persist raw delivery addresses, quote snapshots, or order details in `localStorage`.

## Deferred Production Decisions

- Real payment gateway integration (Razorpay / UPI / cards), webhooks, refunds, and reconciliation.
- GST/HSN tax engine and legal invoicing.
- PIN-level serviceability tables, delivery partners, and COD location exclusions.
- Coupons, promotions, and merchandising discounts.
- Distributed rate limiting (Redis) across multiple hosts.
- Scheduled reservation expiry worker deployment and alerting.
