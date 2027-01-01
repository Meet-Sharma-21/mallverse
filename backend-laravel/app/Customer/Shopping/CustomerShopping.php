<?php

namespace App\Customer\Shopping;

use App\Catalogue\CatalogueMedia;
use App\Customer\AuthLimiter;
use App\Customer\AuthProblem;
use App\Customer\CustomerSessions;
use Closure;
use Illuminate\Database\Connection;
use Illuminate\Database\Query\Builder;
use SensitiveParameter;
use Throwable;

final readonly class CustomerShopping
{
    private const MERGE_SLOT_MIN = 1;

    private const MERGE_SLOT_MAX = 16;

    private const MERGE_TTL_SECONDS = 3600;

    private const ITEM_OP_SLOT_MIN = 17;

    private const ITEM_OP_SLOT_MAX = 144;

    private const ITEM_OP_TTL_SECONDS = 120;

    public function __construct(
        private Connection $db,
        private CustomerSessions $sessions,
    ) {}

    public function snapshot(#[SensitiveParameter] ?string $token): array
    {
        return $this->guarded(fn (): array => $this->db->transaction(function () use ($token): array {
            // Use one MVCC snapshot for authentication and shopping data.
            $this->db->statement('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
            $this->db->statement("SET LOCAL lock_timeout = '2s'");
            $this->db->statement("SET LOCAL statement_timeout = '5s'");
            $customer = $this->customerId($token);

            return $this->buildSnapshot($customer) + ['merge_context' => $this->mergeContext($token)];
        }));
    }

    public function bagAdd(#[SensitiveParameter] ?string $token, #[SensitiveParameter] string $body): array
    {
        return $this->mutate($token, isMerge: false, work: function (string $customer) use ($body): array {
            $input = ShoppingInput::bagAdd($body);
            $replay = $this->findOperation($customer, $input['operation_key'], 'bag_add', $input['hash']);
            if ($replay !== null) {
                return $this->buildSnapshot($customer) + [
                    'replayed' => true,
                    'operation' => $replay,
                ];
            }

            $revision = $this->currentRevision($customer);
            $this->assertRevision($revision, $input['expected_revision']);

            $offer = $this->fetchOffers([$input['listing_id']])[$input['listing_id']] ?? null;
            if ($offer === null) {
                throw new AuthProblem(404, 'listing_not_found', 'Product listing not found.');
            }
            if (! $offer->eligible) {
                throw new AuthProblem(409, 'listing_unavailable', 'This item is currently unavailable.');
            }
            $this->assertExpectedPrice($offer, $input['expected_unit_price']);

            $existing = $this->bagQuery($customer)->where('listing_id', $input['listing_id'])->first();
            $available = (int) $offer->available_quantity;
            if ($existing !== null) {
                $targetQty = (int) $existing->quantity + $input['quantity'];
                if ($targetQty > ShoppingInput::MAX_ITEM_QUANTITY) {
                    throw new AuthProblem(409, 'quantity_limit', 'You can add up to 20 units of this item.');
                }
                if ($targetQty > $available) {
                    throw new AuthProblem(409, 'insufficient_stock', 'Not enough stock is currently available.');
                }
                $updates = [
                    'quantity' => $targetQty,
                    'updated_at' => $this->db->raw('statement_timestamp()'),
                ];
                if ($input['expected_unit_price'] !== null) {
                    $updates['added_unit_price_minor'] = (int) $offer->price_minor;
                    $updates['added_currency'] = $offer->currency;
                }
                $this->bagQuery($customer)->where('listing_id', $input['listing_id'])->update($updates);
                $receipt = [
                    'listing_id' => $input['listing_id'],
                    'outcome' => 'incremented',
                    'applied_quantity' => $targetQty,
                ];
            } else {
                $slot = $this->allocateSlot(
                    $this->bagQuery($customer)->pluck('slot')->all(),
                    1,
                    ShoppingInput::MAX_BAG_ITEMS,
                );
                if ($slot === null) {
                    throw new AuthProblem(409, 'bag_limit', 'You can keep up to 50 different items in your bag.');
                }
                if ($input['quantity'] > $available) {
                    throw new AuthProblem(409, 'insufficient_stock', 'Not enough stock is currently available.');
                }
                $this->bagQuery($customer)->insert([
                    'customer_id' => $customer,
                    'listing_id' => $input['listing_id'],
                    'slot' => $slot,
                    'quantity' => $input['quantity'],
                    'added_unit_price_minor' => (int) $offer->price_minor,
                    'added_currency' => $offer->currency,
                ]);
                $receipt = [
                    'listing_id' => $input['listing_id'],
                    'outcome' => 'added',
                    'applied_quantity' => $input['quantity'],
                ];
            }

            $newRevision = $this->bumpRevision($customer, $revision);
            $this->storeOperation(
                $customer,
                $input['operation_key'],
                'bag_add',
                $input['hash'],
                $newRevision,
                $receipt,
                self::ITEM_OP_SLOT_MIN,
                self::ITEM_OP_SLOT_MAX,
                self::ITEM_OP_TTL_SECONDS,
            );

            return $this->buildSnapshot($customer) + [
                'replayed' => false,
                'operation' => [
                    'key' => $input['operation_key'],
                    'kind' => 'bag_add',
                    'revision' => $newRevision,
                    'receipt' => $receipt,
                ],
            ];
        });
    }

    public function bagUpdate(#[SensitiveParameter] ?string $token, string $listingId, #[SensitiveParameter] string $body): array
    {
        return $this->mutate($token, isMerge: false, work: function (string $customer) use ($listingId, $body): array {
            $id = ShoppingInput::uuid($listingId) ?? throw new AuthProblem(404, 'bag_item_not_found');
            $input = ShoppingInput::bagUpdate($body);
            $revision = $this->currentRevision($customer);
            $this->assertRevision($revision, $input['expected_revision']);

            $existing = $this->bagQuery($customer)->where('listing_id', $id)->first();
            if ($existing === null) {
                throw new AuthProblem(404, 'bag_item_not_found');
            }

            $offer = $this->fetchOffers([$id])[$id] ?? null;
            $currentQty = (int) $existing->quantity;
            $targetQty = $input['quantity'];
            if ($targetQty > $currentQty) {
                if ($offer === null || ! $offer->eligible) {
                    throw new AuthProblem(409, 'listing_unavailable', 'This item is currently unavailable.');
                }
                if ($targetQty > (int) $offer->available_quantity) {
                    throw new AuthProblem(409, 'insufficient_stock', 'Not enough stock is currently available.');
                }
            }

            $updates = [];
            if ($targetQty !== $currentQty) {
                $updates['quantity'] = $targetQty;
            }
            if ($input['expected_unit_price'] !== null) {
                if ($offer === null || ! $offer->eligible) {
                    throw new AuthProblem(409, 'listing_unavailable', 'This item is currently unavailable.');
                }
                $this->assertExpectedPrice($offer, $input['expected_unit_price']);
                if ((int) $existing->added_unit_price_minor !== (int) $offer->price_minor
                    || $existing->added_currency !== $offer->currency) {
                    $updates['added_unit_price_minor'] = (int) $offer->price_minor;
                    $updates['added_currency'] = $offer->currency;
                }
            }

            if ($updates !== []) {
                $updates['updated_at'] = $this->db->raw('statement_timestamp()');
                $this->bagQuery($customer)->where('listing_id', $id)->update($updates);
                $this->bumpRevision($customer, $revision);
            }

            return $this->buildSnapshot($customer);
        });
    }

    public function bagRemove(#[SensitiveParameter] ?string $token, string $listingId, int $expectedRevision): array
    {
        return $this->mutate($token, isMerge: false, work: function (string $customer) use ($listingId, $expectedRevision): array {
            $id = ShoppingInput::uuid($listingId) ?? throw new AuthProblem(404, 'bag_item_not_found');
            $revision = $this->currentRevision($customer);
            $this->assertRevision($revision, $expectedRevision);

            $deleted = $this->bagQuery($customer)->where('listing_id', $id)->delete();
            if ($deleted !== 1) {
                throw new AuthProblem(404, 'bag_item_not_found');
            }
            $this->bumpRevision($customer, $revision);

            return $this->buildSnapshot($customer);
        });
    }

    public function wishlistAdd(#[SensitiveParameter] ?string $token, #[SensitiveParameter] string $body): array
    {
        return $this->mutate($token, isMerge: false, work: function (string $customer) use ($body): array {
            $input = ShoppingInput::wishlistAdd($body);
            $revision = $this->currentRevision($customer);
            $this->assertRevision($revision, $input['expected_revision']);
            $listingId = $input['listing_id'];
            if ($this->wishlistQuery($customer)->where('listing_id', $listingId)->exists()) {
                return $this->buildSnapshot($customer);
            }

            $offer = $this->fetchOffers([$listingId])[$listingId] ?? null;
            if ($offer === null) {
                throw new AuthProblem(404, 'listing_not_found', 'Product listing not found.');
            }
            if (! $offer->eligible) {
                throw new AuthProblem(409, 'listing_unavailable', 'This item is currently unavailable.');
            }

            $slot = $this->allocateSlot(
                $this->wishlistQuery($customer)->pluck('slot')->all(),
                1,
                ShoppingInput::MAX_WISHLIST_ITEMS,
            );
            if ($slot === null) {
                throw new AuthProblem(409, 'wishlist_limit', 'You can save up to 100 items in your wishlist.');
            }

            $this->wishlistQuery($customer)->insert([
                'customer_id' => $customer,
                'listing_id' => $listingId,
                'slot' => $slot,
            ]);
            $this->bumpRevision($customer, $revision);

            return $this->buildSnapshot($customer);
        });
    }

    public function wishlistRemove(#[SensitiveParameter] ?string $token, string $listingId, int $expectedRevision): array
    {
        return $this->mutate($token, isMerge: false, work: function (string $customer) use ($listingId, $expectedRevision): array {
            $id = ShoppingInput::uuid($listingId) ?? throw new AuthProblem(404, 'wishlist_item_not_found');
            $revision = $this->currentRevision($customer);
            $this->assertRevision($revision, $expectedRevision);

            $deleted = $this->wishlistQuery($customer)->where('listing_id', $id)->delete();
            if ($deleted !== 1) {
                throw new AuthProblem(404, 'wishlist_item_not_found');
            }
            $this->bumpRevision($customer, $revision);

            return $this->buildSnapshot($customer);
        });
    }

    public function wishlistMoveToBag(#[SensitiveParameter] ?string $token, string $listingId, #[SensitiveParameter] string $body): array
    {
        return $this->mutate($token, isMerge: false, work: function (string $customer) use ($listingId, $body): array {
            $input = ShoppingInput::wishlistMove($listingId, $body);
            $replay = $this->findOperation($customer, $input['operation_key'], 'wishlist_move', $input['hash']);
            if ($replay !== null) {
                return $this->buildSnapshot($customer) + [
                    'replayed' => true,
                    'operation' => $replay,
                ];
            }

            $revision = $this->currentRevision($customer);
            $this->assertRevision($revision, $input['expected_revision']);

            $saved = $this->wishlistQuery($customer)->where('listing_id', $input['listing_id'])->first();
            if ($saved === null) {
                throw new AuthProblem(404, 'wishlist_item_not_found');
            }

            $offer = $this->fetchOffers([$input['listing_id']])[$input['listing_id']] ?? null;
            if ($offer === null || ! $offer->eligible) {
                throw new AuthProblem(409, 'listing_unavailable', 'This item is currently unavailable.');
            }
            $available = (int) $offer->available_quantity;

            $existing = $this->bagQuery($customer)->where('listing_id', $input['listing_id'])->first();
            if ($existing !== null) {
                $targetQty = (int) $existing->quantity + 1;
                if ($targetQty > ShoppingInput::MAX_ITEM_QUANTITY) {
                    throw new AuthProblem(409, 'quantity_limit', 'You can add up to 20 units of this item.');
                }
                if ($targetQty > $available) {
                    throw new AuthProblem(409, 'insufficient_stock', 'Not enough stock is currently available.');
                }
                $this->bagQuery($customer)->where('listing_id', $input['listing_id'])->update([
                    'quantity' => $targetQty,
                    'updated_at' => $this->db->raw('statement_timestamp()'),
                ]);
                $outcome = 'incremented';
                $applied = $targetQty;
            } else {
                $slot = $this->allocateSlot(
                    $this->bagQuery($customer)->pluck('slot')->all(),
                    1,
                    ShoppingInput::MAX_BAG_ITEMS,
                );
                if ($slot === null) {
                    throw new AuthProblem(409, 'bag_limit', 'You can keep up to 50 different items in your bag.');
                }
                if ($available < 1) {
                    throw new AuthProblem(409, 'insufficient_stock', 'Not enough stock is currently available.');
                }
                $this->bagQuery($customer)->insert([
                    'customer_id' => $customer,
                    'listing_id' => $input['listing_id'],
                    'slot' => $slot,
                    'quantity' => 1,
                    'added_unit_price_minor' => (int) $offer->price_minor,
                    'added_currency' => $offer->currency,
                ]);
                $outcome = 'added';
                $applied = 1;
            }

            $this->wishlistQuery($customer)->where('listing_id', $input['listing_id'])->delete();
            $newRevision = $this->bumpRevision($customer, $revision);
            $receipt = [
                'listing_id' => $input['listing_id'],
                'outcome' => $outcome,
                'applied_quantity' => $applied,
            ];
            $this->storeOperation(
                $customer,
                $input['operation_key'],
                'wishlist_move',
                $input['hash'],
                $newRevision,
                $receipt,
                self::ITEM_OP_SLOT_MIN,
                self::ITEM_OP_SLOT_MAX,
                self::ITEM_OP_TTL_SECONDS,
            );

            return $this->buildSnapshot($customer) + [
                'replayed' => false,
                'operation' => [
                    'key' => $input['operation_key'],
                    'kind' => 'wishlist_move',
                    'revision' => $newRevision,
                    'receipt' => $receipt,
                ],
            ];
        });
    }

    public function merge(#[SensitiveParameter] ?string $token, #[SensitiveParameter] string $body): array
    {
        return $this->mutate($token, isMerge: true, work: function (string $customer) use ($body, $token): array {
            $input = ShoppingInput::merge($body);
            if (! hash_equals($this->mergeContext($token), $input['merge_context'])) {
                throw new AuthProblem(409, 'merge_context_changed', 'Your sign-in changed. Review your guest items before merging.');
            }
            $replay = $this->findOperation($customer, $input['merge_id'], 'guest_merge', $input['hash']);
            if ($replay !== null) {
                return $this->buildSnapshot($customer) + [
                    'replayed' => true,
                    'merge_id' => $input['merge_id'],
                    'receipt' => $replay['receipt'],
                ];
            }

            $revision = $this->currentRevision($customer);
            $this->assertRevision($revision, $input['expected_revision']);
            $allIds = array_values(array_unique([
                ...array_column($input['bag'], 'listing_id'),
                ...$input['wishlist'],
            ]));
            $offers = $this->fetchOffers($allIds);
            $bagRows = $this->bagQuery($customer)->get()->keyBy('listing_id');
            $bagSlots = $bagRows->pluck('slot')->all();
            $wishlistRows = $this->wishlistQuery($customer)->get()->keyBy('listing_id');
            $wishlistSlots = $wishlistRows->pluck('slot')->all();

            $acceptedBag = [];
            $acceptedWishlist = [];
            $alreadyBag = [];
            $alreadyWishlist = [];
            $adjusted = [];
            $unavailable = [];
            $unknown = [];
            $overflowBag = [];
            $overflowWishlist = [];
            $changed = false;

            foreach ($input['bag'] as $entry) {
                $id = $entry['listing_id'];
                $guestQty = $entry['quantity'];
                $offer = $offers[$id] ?? null;

                $existing = $bagRows->get($id);
                if ($existing !== null) {
                    $existingQty = (int) $existing->quantity;
                    // Max merge policy: never reduce an existing customer quantity.
                    if ($guestQty <= $existingQty) {
                        $alreadyBag[] = ['listing_id' => $id, 'applied_quantity' => $existingQty];

                        continue;
                    }
                    if ($offer === null || ! $offer->eligible) {
                        $unavailable[] = ['list' => 'bag', 'listing_id' => $id, 'reason' => 'listing_unavailable'];

                        continue;
                    }
                    $available = (int) $offer->available_quantity;
                    if ($available === 0) {
                        $unavailable[] = ['list' => 'bag', 'listing_id' => $id, 'reason' => 'out_of_stock'];

                        continue;
                    }
                    $cap = min(ShoppingInput::MAX_ITEM_QUANTITY, $available);
                    $applied = min($guestQty, $cap);
                    if ($applied <= $existingQty) {
                        $adjusted[] = [
                            'listing_id' => $id,
                            'reason' => 'capped_to_stock',
                            'requested_quantity' => $guestQty,
                            'applied_quantity' => $existingQty,
                        ];

                        continue;
                    }

                    // Keep existing added_unit_price_minor so price-change warnings are not silently cleared.
                    $this->bagQuery($customer)->where('listing_id', $id)->update([
                        'quantity' => $applied,
                        'updated_at' => $this->db->raw('statement_timestamp()'),
                    ]);
                    $changed = true;
                    if ($applied < $guestQty) {
                        $adjusted[] = [
                            'listing_id' => $id,
                            'reason' => 'capped_to_stock',
                            'requested_quantity' => $guestQty,
                            'applied_quantity' => $applied,
                        ];
                    } else {
                        $acceptedBag[] = ['listing_id' => $id, 'applied_quantity' => $applied];
                    }

                    continue;
                }

                // New bag item from guest snapshot: require eligible active offer with stock > 0.
                if ($offer === null) {
                    $unknown[] = ['list' => 'bag', 'listing_id' => $id];

                    continue;
                }
                if (! $offer->eligible) {
                    $unavailable[] = ['list' => 'bag', 'listing_id' => $id, 'reason' => 'listing_unavailable'];

                    continue;
                }
                $available = (int) $offer->available_quantity;
                if ($available === 0) {
                    $unavailable[] = ['list' => 'bag', 'listing_id' => $id, 'reason' => 'out_of_stock'];

                    continue;
                }
                $slot = $this->allocateSlot($bagSlots, 1, ShoppingInput::MAX_BAG_ITEMS);
                if ($slot === null) {
                    $overflowBag[] = ['listing_id' => $id, 'quantity' => $guestQty];

                    continue;
                }
                $applied = min($guestQty, ShoppingInput::MAX_ITEM_QUANTITY, $available);
                $this->bagQuery($customer)->insert([
                    'customer_id' => $customer,
                    'listing_id' => $id,
                    'slot' => $slot,
                    'quantity' => $applied,
                    'added_unit_price_minor' => (int) $offer->price_minor,
                    'added_currency' => $offer->currency,
                ]);
                $bagSlots[] = $slot;
                $changed = true;
                if ($applied < $guestQty) {
                    $adjusted[] = [
                        'listing_id' => $id,
                        'reason' => 'capped_to_stock',
                        'requested_quantity' => $guestQty,
                        'applied_quantity' => $applied,
                    ];
                } else {
                    $acceptedBag[] = ['listing_id' => $id, 'applied_quantity' => $applied];
                }
            }

            foreach ($input['wishlist'] as $id) {
                $offer = $offers[$id] ?? null;
                if ($wishlistRows->has($id)) {
                    $alreadyWishlist[] = $id;

                    continue;
                }
                if ($offer === null) {
                    $unknown[] = ['list' => 'wishlist', 'listing_id' => $id];

                    continue;
                }
                if (! $offer->eligible) {
                    $unavailable[] = ['list' => 'wishlist', 'listing_id' => $id, 'reason' => 'listing_unavailable'];

                    continue;
                }
                $slot = $this->allocateSlot($wishlistSlots, 1, ShoppingInput::MAX_WISHLIST_ITEMS);
                if ($slot === null) {
                    $overflowWishlist[] = $id;

                    continue;
                }
                $this->wishlistQuery($customer)->insert([
                    'customer_id' => $customer,
                    'listing_id' => $id,
                    'slot' => $slot,
                ]);
                $wishlistSlots[] = $slot;
                $changed = true;
                $acceptedWishlist[] = $id;
            }

            $resultRevision = $changed ? $this->bumpRevision($customer, $revision) : $revision;
            $receipt = [
                'policy' => 'max',
                'original_revision' => $resultRevision,
                'accepted' => ['bag' => $acceptedBag, 'wishlist' => $acceptedWishlist],
                'already_represented' => ['bag' => $alreadyBag, 'wishlist' => $alreadyWishlist],
                'adjusted' => $adjusted,
                'unavailable' => $unavailable,
                'unknown_listings' => $unknown,
                'overflow' => ['bag' => $overflowBag, 'wishlist' => $overflowWishlist],
            ];
            $this->storeOperation(
                $customer,
                $input['merge_id'],
                'guest_merge',
                $input['hash'],
                $resultRevision,
                $receipt,
                self::MERGE_SLOT_MIN,
                self::MERGE_SLOT_MAX,
                self::MERGE_TTL_SECONDS,
            );

            return $this->buildSnapshot($customer) + [
                'replayed' => false,
                'merge_id' => $input['merge_id'],
                'receipt' => $receipt,
            ];
        });
    }

    private function buildSnapshot(string $customer): array
    {
        $revision = $this->currentRevision($customer);
        // Prices, inventory, and published media are read from the same catalogue snapshot.
        $rows = $this->db->select(<<<'SQL'
            WITH combined AS (
                SELECT
                    'bag'::text AS list_kind,
                    b.listing_id,
                    b.quantity::integer AS quantity,
                    b.added_unit_price_minor,
                    b.added_currency,
                    b.created_at,
                    (
                        m.status = 'active'
                        AND s.status = 'active'
                        AND l.status = 'published'
                        AND v.status = 'published'
                        AND p.status = 'published'
                        AND l.currency = m.currency
                        AND i.listing_id IS NOT NULL
                    ) AS eligible,
                    CASE WHEN i.listing_id IS NOT NULL THEN greatest(i.on_hand - i.reserved, 0) ELSE 0 END AS available_quantity,
                    l.price_minor,
                    l.currency,
                    l.mall_id,
                    m.slug AS mall_slug,
                    s.slug AS store_slug,
                    s.name AS store_name,
                    f.code AS floor_code,
                    p.id AS product_id,
                    p.product_code,
                    p.name AS product_name,
                    v.id AS variant_id,
                    v.sku,
                    v.label
                FROM mallverse.customer_bag_items b
                JOIN mallverse.store_listings l ON l.id = b.listing_id
                LEFT JOIN mallverse.malls m ON m.id = l.mall_id
                LEFT JOIN mallverse.stores s ON s.mall_id = l.mall_id AND s.id = l.store_id
                LEFT JOIN mallverse.floors f ON f.mall_id = s.mall_id AND f.id = s.floor_id
                LEFT JOIN mallverse.product_variants v ON v.mall_id = l.mall_id AND v.id = l.variant_id
                LEFT JOIN mallverse.products p ON p.mall_id = v.mall_id AND p.id = v.product_id
                LEFT JOIN mallverse.inventory i ON i.mall_id = l.mall_id AND i.listing_id = l.id
                WHERE b.customer_id = ?

                UNION ALL

                SELECT
                    'wishlist'::text AS list_kind,
                    w.listing_id,
                    NULL::integer AS quantity,
                    NULL::bigint AS added_unit_price_minor,
                    NULL::varchar(3) AS added_currency,
                    w.created_at,
                    (
                        m.status = 'active'
                        AND s.status = 'active'
                        AND l.status = 'published'
                        AND v.status = 'published'
                        AND p.status = 'published'
                        AND l.currency = m.currency
                        AND i.listing_id IS NOT NULL
                    ) AS eligible,
                    CASE WHEN i.listing_id IS NOT NULL THEN greatest(i.on_hand - i.reserved, 0) ELSE 0 END AS available_quantity,
                    l.price_minor,
                    l.currency,
                    l.mall_id,
                    m.slug AS mall_slug,
                    s.slug AS store_slug,
                    s.name AS store_name,
                    f.code AS floor_code,
                    p.id AS product_id,
                    p.product_code,
                    p.name AS product_name,
                    v.id AS variant_id,
                    v.sku,
                    v.label
                FROM mallverse.customer_wishlist_items w
                JOIN mallverse.store_listings l ON l.id = w.listing_id
                LEFT JOIN mallverse.malls m ON m.id = l.mall_id
                LEFT JOIN mallverse.stores s ON s.mall_id = l.mall_id AND s.id = l.store_id
                LEFT JOIN mallverse.floors f ON f.mall_id = s.mall_id AND f.id = s.floor_id
                LEFT JOIN mallverse.product_variants v ON v.mall_id = l.mall_id AND v.id = l.variant_id
                LEFT JOIN mallverse.products p ON p.mall_id = v.mall_id AND p.id = v.product_id
                LEFT JOIN mallverse.inventory i ON i.mall_id = l.mall_id AND i.listing_id = l.id
                WHERE w.customer_id = ?
            ),
            priced AS (
                SELECT
                    c.*,
                    CASE
                        WHEN c.list_kind = 'bag' AND c.eligible THEN (c.price_minor::numeric * c.quantity::numeric)::text
                        ELSE NULL
                    END AS line_total_minor
                FROM combined c
            )
            SELECT
                p.*,
                CASE
                    WHEN count(*) FILTER (WHERE p.list_kind = 'bag') OVER () = 0 THEN NULL
                    ELSE sum(
                        CASE
                            WHEN p.list_kind = 'bag' AND p.eligible AND p.available_quantity > 0 AND p.quantity <= p.available_quantity
                                THEN p.price_minor::numeric * p.quantity::numeric
                            ELSE 0::numeric
                        END
                    ) OVER ()::text
                END AS subtotal_minor,
                assets.media
            FROM priced p
            LEFT JOIN LATERAL (
                SELECT jsonb_agg(jsonb_build_object(
                    'product_id', pm.product_id, 'variant_id', pm.variant_id, 'kind', pm.kind,
                    'asset_key', pm.asset_key, 'licence_ref', pm.licence_ref,
                    'alt_text', pm.alt_text, 'sort_order', pm.sort_order
                ) ORDER BY pm.sort_order, pm.id) AS media
                FROM mallverse.product_media pm
                WHERE p.eligible AND pm.mall_id = p.mall_id AND pm.product_id = p.product_id
                    AND (pm.variant_id IS NULL OR pm.variant_id = p.variant_id)
                    AND pm.publication_status = 'published' AND pm.licence_ref IS NOT NULL
            ) assets ON true
            ORDER BY p.list_kind, p.created_at, p.listing_id
            SQL, [$customer, $customer]);

        $bag = [];
        $wishlist = [];
        $unitCount = 0;
        $currencies = [];
        $incomplete = false;
        $subtotalMinor = null;

        foreach ($rows as $row) {
            $eligible = (bool) $row->eligible;
            $available = $eligible ? (int) $row->available_quantity : 0;
            $mediaByProduct = $row->media === null
                ? []
                : CatalogueMedia::groupAssets(json_decode($row->media, flags: JSON_THROW_ON_ERROR));
            $primaryMedia = $eligible
                ? CatalogueMedia::primary($mediaByProduct[$row->product_id] ?? [], $row->variant_id)
                : null;

            if ($row->list_kind === 'bag') {
                $qty = (int) $row->quantity;
                $unitCount += $qty;
                $subtotalMinor = $row->subtotal_minor;
                $addedPrice = ['amount_minor' => (int) $row->added_unit_price_minor, 'currency' => $row->added_currency];

                if (! $eligible) {
                    $incomplete = true;
                    $bag[] = [
                        'listing_id' => $row->listing_id,
                        'mall_slug' => null,
                        'store' => null,
                        'product_code' => null,
                        'name' => null,
                        'sku' => null,
                        'label' => null,
                        'primary_media' => null,
                        'quantity' => $qty,
                        'unit_price' => null,
                        'added_unit_price' => $addedPrice,
                        'price_changed' => false,
                        'availability' => null,
                        'line_total' => null,
                        'status' => 'unavailable',
                    ];

                    continue;
                }

                $unitPrice = ['amount_minor' => (int) $row->price_minor, 'currency' => $row->currency];
                $priceChanged = (int) $row->price_minor !== (int) $row->added_unit_price_minor
                    || $row->currency !== $row->added_currency;
                $currencies[$row->currency] = true;

                if ($available === 0) {
                    $status = 'out_of_stock';
                    $incomplete = true;
                    $lineTotal = null;
                } elseif ($qty > $available) {
                    $status = 'exceeds_stock';
                    $incomplete = true;
                    $lineTotal = ['amount_minor' => (string) $row->line_total_minor, 'currency' => $row->currency];
                } else {
                    $status = $priceChanged ? 'price_changed' : 'available';
                    $lineTotal = ['amount_minor' => (string) $row->line_total_minor, 'currency' => $row->currency];
                }

                $bag[] = [
                    'listing_id' => $row->listing_id,
                    'mall_slug' => $row->mall_slug,
                    'store' => ['slug' => $row->store_slug, 'name' => $row->store_name, 'floor_code' => $row->floor_code],
                    'product_code' => $row->product_code,
                    'name' => $row->product_name,
                    'sku' => $row->sku,
                    'label' => $row->label,
                    'primary_media' => $primaryMedia,
                    'quantity' => $qty,
                    'unit_price' => $unitPrice,
                    'added_unit_price' => $addedPrice,
                    'price_changed' => $priceChanged,
                    'availability' => ['in_stock' => $available > 0, 'available_quantity' => $available],
                    'line_total' => $lineTotal,
                    'status' => $status,
                ];
            } else {
                if (! $eligible) {
                    $wishlist[] = [
                        'listing_id' => $row->listing_id,
                        'mall_slug' => null,
                        'store' => null,
                        'product_code' => null,
                        'name' => null,
                        'sku' => null,
                        'label' => null,
                        'primary_media' => null,
                        'unit_price' => null,
                        'availability' => null,
                        'status' => 'unavailable',
                    ];

                    continue;
                }

                $wishlist[] = [
                    'listing_id' => $row->listing_id,
                    'mall_slug' => $row->mall_slug,
                    'store' => ['slug' => $row->store_slug, 'name' => $row->store_name, 'floor_code' => $row->floor_code],
                    'product_code' => $row->product_code,
                    'name' => $row->product_name,
                    'sku' => $row->sku,
                    'label' => $row->label,
                    'primary_media' => $primaryMedia,
                    'unit_price' => ['amount_minor' => (int) $row->price_minor, 'currency' => $row->currency],
                    'availability' => ['in_stock' => $available > 0, 'available_quantity' => $available],
                    'status' => $available > 0 ? 'available' : 'out_of_stock',
                ];
            }
        }

        if ($bag === []) {
            $subtotal = null;
            $subtotalStatus = 'empty';
        } elseif ($incomplete) {
            $subtotal = null;
            $subtotalStatus = 'incomplete';
        } elseif (count($currencies) !== 1) {
            $subtotal = null;
            $subtotalStatus = 'mixed_currency';
        } else {
            $currency = array_key_first($currencies);
            $subtotal = ['amount_minor' => (string) $subtotalMinor, 'currency' => $currency];
            $subtotalStatus = 'ready';
        }

        return [
            'revision' => $revision,
            'limits' => [
                'max_bag_items' => ShoppingInput::MAX_BAG_ITEMS,
                'max_item_quantity' => ShoppingInput::MAX_ITEM_QUANTITY,
                'max_wishlist_items' => ShoppingInput::MAX_WISHLIST_ITEMS,
            ],
            'retry_windows_seconds' => [
                'item_operation' => self::ITEM_OP_TTL_SECONDS,
                'guest_merge' => self::MERGE_TTL_SECONDS,
            ],
            'summary' => [
                'bag_line_count' => count($bag),
                'bag_unit_count' => $unitCount,
                'wishlist_count' => count($wishlist),
                'subtotal' => $subtotal,
                'subtotal_status' => $subtotalStatus,
                'is_estimate' => true,
            ],
            'bag' => $bag,
            'wishlist' => $wishlist,
        ];
    }

    /**
     * @param  list<string>  $listingIds
     * @return array<string, object>
     */
    private function fetchOffers(array $listingIds): array
    {
        if ($listingIds === []) {
            return [];
        }
        $placeholders = implode(', ', array_fill(0, count($listingIds), '?'));
        $rows = $this->db->select(<<<SQL
            SELECT
                l.id AS listing_id,
                l.price_minor,
                l.currency,
                (l.currency = m.currency AND i.listing_id IS NOT NULL) AS eligible,
                CASE WHEN i.listing_id IS NOT NULL THEN greatest(i.on_hand - i.reserved, 0) ELSE 0 END AS available_quantity
            FROM mallverse.store_listings l
            LEFT JOIN mallverse.malls m ON m.id = l.mall_id
            LEFT JOIN mallverse.stores s ON s.mall_id = l.mall_id AND s.id = l.store_id
            LEFT JOIN mallverse.product_variants v ON v.mall_id = l.mall_id AND v.id = l.variant_id
            LEFT JOIN mallverse.products p ON p.mall_id = v.mall_id AND p.id = v.product_id
            LEFT JOIN mallverse.inventory i ON i.mall_id = l.mall_id AND i.listing_id = l.id
            WHERE l.id IN ({$placeholders})
                AND m.status = 'active' AND s.status = 'active'
                AND l.status = 'published' AND v.status = 'published' AND p.status = 'published'
            SQL, $listingIds);

        $map = [];
        foreach ($rows as $row) {
            $map[$row->listing_id] = $row;
        }

        return $map;
    }

    private function findOperation(string $customer, string $key, string $kind, string $hash): ?array
    {
        $row = $this->db->selectOne(<<<'SQL'
            SELECT kind, request_hash, result_revision, receipt, expires_at,
                   expires_at <= statement_timestamp() AS expired
            FROM mallverse.customer_shopping_operations
            WHERE customer_id = ? AND operation_key = ?
            SQL, [$customer, $key]);
        if ($row === null) {
            return null;
        }
        $storedHash = is_resource($row->request_hash) ? stream_get_contents($row->request_hash) : (string) $row->request_hash;
        if ((bool) $row->expired) {
            throw new AuthProblem(409, 'operation_expired', 'This retry window has expired. Refresh your shopping bag and try again.');
        }
        if ($row->kind !== $kind || ! hash_equals($storedHash, $hash)) {
            throw new AuthProblem(409, 'idempotency_conflict', 'This operation key was already used for a different request.');
        }

        return [
            'key' => $key,
            'kind' => $row->kind,
            'revision' => (int) $row->result_revision,
            'receipt' => json_decode($row->receipt, true, 16, JSON_THROW_ON_ERROR),
        ];
    }

    private function storeOperation(
        string $customer,
        string $key,
        string $kind,
        string $hash,
        int $revision,
        array $receipt,
        int $slotMin,
        int $slotMax,
        int $ttlSeconds,
    ): void {
        $rows = $this->db->select(<<<'SQL'
            SELECT slot, expires_at <= statement_timestamp() AS expired,
                   greatest(1, ceil(extract(epoch FROM expires_at - statement_timestamp())))::integer AS retry_after
            FROM mallverse.customer_shopping_operations
            WHERE customer_id = ? AND slot BETWEEN ? AND ?
            ORDER BY slot
            SQL, [$customer, $slotMin, $slotMax]);

        $occupied = [];
        $expiredSlot = null;
        $retryAfter = null;
        foreach ($rows as $row) {
            $slot = (int) $row->slot;
            $occupied[$slot] = true;
            if ((bool) $row->expired && $expiredSlot === null) {
                $expiredSlot = $slot;
            }
            if (! (bool) $row->expired) {
                $seconds = (int) $row->retry_after;
                $retryAfter = $retryAfter === null ? $seconds : min($retryAfter, $seconds);
            }
        }

        $freeSlot = null;
        for ($s = $slotMin; $s <= $slotMax; $s++) {
            if (! isset($occupied[$s])) {
                $freeSlot = $s;

                break;
            }
        }

        $receiptJson = json_encode($receipt, JSON_THROW_ON_ERROR);
        if (strlen($receiptJson) > 32768) {
            throw new AuthProblem(503, 'service_not_ready', 'Customer shopping service is not ready.');
        }
        $targetSlot = $freeSlot ?? $expiredSlot;
        if ($targetSlot === null) {
            // Never evict an unexpired protected idempotency record.
            throw new AuthProblem(429, 'operation_capacity', 'Too many recent shopping operations. Please wait and try again.', [
                'Retry-After' => (string) $retryAfter,
            ]);
        }

        if ($freeSlot !== null) {
            $this->db->statement(<<<'SQL'
                INSERT INTO mallverse.customer_shopping_operations
                    (customer_id, slot, operation_key, kind, request_hash, result_revision, receipt, created_at, expires_at)
                VALUES (?, ?, ?, ?, decode(?, 'hex'), ?, ?::jsonb, statement_timestamp(), statement_timestamp() + make_interval(secs => ?))
                SQL, [$customer, $targetSlot, $key, $kind, bin2hex($hash), $revision, $receiptJson, $ttlSeconds]);
        } else {
            $this->db->statement(<<<'SQL'
                UPDATE mallverse.customer_shopping_operations
                SET operation_key = ?, kind = ?, request_hash = decode(?, 'hex'),
                    result_revision = ?, receipt = ?::jsonb,
                    created_at = statement_timestamp(),
                    expires_at = statement_timestamp() + make_interval(secs => ?)
                WHERE customer_id = ? AND slot = ?
                SQL, [$key, $kind, bin2hex($hash), $revision, $receiptJson, $ttlSeconds, $customer, $targetSlot]);
        }
    }

    private function currentRevision(string $customer): int
    {
        $revision = $this->db->table('mallverse.customer_shopping_state')
            ->where('customer_id', $customer)
            ->value('revision');

        return $revision === null ? 0 : (int) $revision;
    }

    private function assertRevision(int $actual, int $expected): void
    {
        if ($actual !== $expected) {
            throw new AuthProblem(409, 'revision_conflict', 'Your shopping bag changed elsewhere. Refresh and try again.');
        }
    }

    private function assertExpectedPrice(object $offer, ?array $expected): void
    {
        if ($expected !== null && ($expected['amount_minor'] !== (int) $offer->price_minor
            || $expected['currency'] !== $offer->currency)) {
            throw new AuthProblem(409, 'price_conflict', 'The item price changed. Refresh and review the current price.');
        }
    }

    private function bumpRevision(string $customer, int $current): int
    {
        if ($current >= ShoppingInput::MAX_SAFE_INT) {
            throw new AuthProblem(503, 'service_not_ready', 'Customer shopping service is not ready.');
        }
        $next = $current + 1;
        $updated = $this->db->table('mallverse.customer_shopping_state')
            ->where('customer_id', $customer)
            ->update([
                'revision' => $next,
                'updated_at' => $this->db->raw('statement_timestamp()'),
            ]);
        if ($updated === 0) {
            $this->db->table('mallverse.customer_shopping_state')->insert([
                'customer_id' => $customer,
                'revision' => $next,
                'updated_at' => $this->db->raw('statement_timestamp()'),
            ]);
        }

        return $next;
    }

    /** @param list<int|string> $occupied */
    private function allocateSlot(array $occupied, int $min, int $max): ?int
    {
        $used = [];
        foreach ($occupied as $slot) {
            $used[(int) $slot] = true;
        }
        for ($s = $min; $s <= $max; $s++) {
            if (! isset($used[$s])) {
                return $s;
            }
        }

        return null;
    }

    private function bagQuery(string $customer): Builder
    {
        return $this->db->table('mallverse.customer_bag_items')->where('customer_id', $customer);
    }

    private function wishlistQuery(string $customer): Builder
    {
        return $this->db->table('mallverse.customer_wishlist_items')->where('customer_id', $customer);
    }

    private function customerId(#[SensitiveParameter] ?string $token): string
    {
        $id = $this->sessions->activeCustomer($token)->value('c.id');

        return $id ?? throw new AuthProblem(401, 'authentication_required');
    }

    private function mergeContext(#[SensitiveParameter] string $token): string
    {
        $key = config('app.key');
        if (! is_string($key) || $key === '') {
            throw new AuthProblem(503, 'service_not_ready', 'Customer shopping service is not ready.');
        }

        return hash_hmac('sha256', 'mallverse:shopping-merge:'.$token, $key);
    }

    private function mutate(#[SensitiveParameter] ?string $token, bool $isMerge, Closure $work): mixed
    {
        return $this->guarded(function () use ($token, $isMerge, $work): mixed {
            $customer = $this->customerId($token);
            if ($isMerge) {
                AuthLimiter::shoppingMerge($customer);
            } else {
                AuthLimiter::shoppingMutation($customer);
            }

            return $this->db->transaction(function () use ($token, $customer, $work): mixed {
                $this->db->statement("SET LOCAL lock_timeout = '2s'");
                $this->db->statement("SET LOCAL statement_timeout = '5s'");
                $locked = $this->sessions->activeCustomer($token)->where('c.id', $customer)
                    ->lock('FOR NO KEY UPDATE OF c')->value('c.id');
                // Take the customer lock first, then protect the exact session from sign-out or rotation until commit.
                if ($locked !== $customer || $this->sessions->activeCustomer($token)->where('c.id', $customer)
                    ->lock('FOR SHARE OF s')->value('c.id') !== $customer
                    || $this->customerId($token) !== $customer) {
                    throw new AuthProblem(401, 'authentication_required');
                }

                return $work($customer);
            });
        });
    }

    private function guarded(Closure $work): mixed
    {
        try {
            return $work();
        } catch (AuthProblem $error) {
            throw $error;
        } catch (Throwable) {
            throw new AuthProblem(503, 'service_not_ready', 'Customer shopping service is not ready.');
        }
    }
}
