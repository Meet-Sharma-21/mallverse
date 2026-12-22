# MallVerse v1 catalogue contract

The reference is FastAPI's catalogue router, schemas and queries, the existing Alembic catalogue schema, and the React API validators. All paths below use GET under `/api/v1`. Responses are JSON. Every listed property is present. A question mark marks a nullable value. List responses with no matches contain an empty array.

| Path | Optional parameters | Response and ordering |
| --- | --- | --- |
| `/malls` | None | `items` of active malls (slug, name, status, currency, timezone) by slug |
| `/malls/{mall}/floors` | None | mall_slug, items (code, ordinal, name, active_store_count, planned_store_count) by ordinal then code, including empty floors |
| `/malls/{mall}/stores` | floor, status (active or planned) | mall_slug, items (slug, name, status, floor with code/ordinal/name, published_product_count) by floor ordinal then store slug. Both statuses by default. Planned stores have zero offers |
| `/malls/{mall}/products` | q, category, store, in_stock, sort, limit, cursor | mall_slug, items of product summaries, pagination (limit, has_more, next_cursor?) |
| `/malls/{mall}/stores/{store}/products/{product_code}` | None | mall_slug, store, category, product_code, name, description?, price, availability, media and variants |
| `/malls/{mall}/stores/{store}/products/{product_code}/variants` | None | mall_slug, store_slug, product_code, items of variants by SKU |

## Inputs and pagination

Mall, store and category slugs use lowercase ASCII alphanumeric groups separated by single hyphens, up to 100 characters. Floor codes (1–32) and product codes (1–64) accept ASCII letters, digits, underscores and hyphens. Unknown query keys are ignored. Repeated scalar parameters use their last value.

Product filters default to absent. Search uses 1–80 characters before trimming and must have non-whitespace content. Search matches literal case-insensitive substrings of the name, description or code. Store, floor and category filters are exact. Stock accepts case-insensitive true/false, t/f, yes/no, y/n, on/off and 1/0. Stock filtering follows aggregation.

Only the product index has pagination. Limit defaults to 24 (1–100). Fetch one extra row to determine has_more. The default product_code_asc key is (code, store slug). The name_asc key is (name, store slug, code). The price_asc and price_desc keys use (amount_minor, store slug, code), with only amount descending for price_desc. Unsigned unpadded base64url cursors (1–512 characters) encode compact sorted-key JSON with v=1, mall, normalized q, category, store, in_stock, sort and key array k. Limit may change between pages. The last page has a null next_cursor.

## Public records

- A summary includes listing_id (UUID string), product_code, name, description?, category (slug, name), store (slug, name, floor_code), price, availability, variant_count, default_variant_sku and primary_media?. Detail adds floor_name to the store.
- Count distinct published products at each active store. Offers require a published listing, product and variant, matching mall currency and an inventory row in the same mall. Zero stock is allowed. Group by store and product. The cheapest price, then SKU, then listing UUID determines the representative listing even if sold out.
- Price contains integer amount_minor and currency (INR paise in the demo). Availability contains boolean in_stock and integer available_quantity. Sum max(on_hand − reserved, 0) across eligible offers. Each variant uses only its listing's quantity.
- Each variant contains listing_id, sku, label, attributes (JSON object), price, availability and media. Both variant arrays use ascending SKU. Detail price is the minimum offer price.
- Media records contain kind (image, model_3d or video), asset_key, licence_ref, alt_text? and sort_order. Detail includes published, licensed shared media and media for sellable variants by sort_order then media UUID. Each variant sees only shared and own media. Primary media uses shared and representative-variant media, preferring that variant on equal sort_order before comparing UUID. Missing media yields empty arrays and null primary_media.
- Laravel also applies the frontend's safe relative-path checks, excludes local preview paths and preview filenames and rejects empty licences. Unsafe metadata is omitted even if incorrectly published. No asset files are served here.

## Errors and verification

Errors carry application/problem+json with type, title, status, code and request_id matching X-Request-ID. Invalid inputs produce 422 invalid_request. A malformed or mismatched nonempty cursor within the length limit produces 422 invalid_cursor. A missing or inactive mall yields 404 mall_not_found. Detail and variants check active store (404 store_not_found) before published offer (404 product_not_found). Valid filters with unknown identifiers return empty items. Unsupported methods return 405 http_405 with Allow GET. Database connection failures produce 503 service_not_ready. Unexpected exceptions produce 500 internal_error.

Run `vendor/bin/phpunit` from backend-laravel. Test roles have SELECT-only catalogue privileges. The fixture connection binds synthetic rows to PostgreSQL query-local common table expressions using the existing composite table types. Fixtures disappear at statement completion. Tests also query the actual empty test tables. Keep the environment guard and serial execution described in README.md.

Run `python3 scripts/compare_catalogue.py` with both local servers running. It checks exact numeric values and JSON types, ordered arrays, identifiers, cursors, content types and statuses. The only excluded JSON field is the independently generated problem request_id, checked against its own server's response header. Timings are single local request samples including transport.
