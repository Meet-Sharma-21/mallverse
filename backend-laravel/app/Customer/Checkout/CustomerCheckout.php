<?php

namespace App\Customer\Checkout;

use App\Catalogue\CatalogueMedia;
use App\Commerce\MinorMoney;
use App\Commerce\Payments\PaymentProviderRegistry;
use App\Commerce\Policy\CommercePolicy;
use App\Commerce\Policy\CommercePolicyRepository;
use App\Customer\AuthLimiter;
use App\Customer\AuthProblem;
use App\Customer\CustomerSessions;
use Closure;
use DateTimeImmutable;
use DateTimeZone;
use Illuminate\Database\Connection;
use Illuminate\Database\QueryException;
use Illuminate\Support\Str;
use InvalidArgumentException;
use SensitiveParameter;
use Throwable;

final readonly class CustomerCheckout
{
    private const MAX_ACTIVE_QUOTES_PER_CUSTOMER = 20;

    private const QUOTE_REUSE_BUFFER_SECONDS = 5;

    private const ORDER_MUTABLE_ERRORS = [
        'insufficient_stock' => [409, 'insufficient_stock', 'Not enough stock is currently available.'],
        'listing_unavailable' => [409, 'listing_unavailable', 'One or more items are currently unavailable.'],
        'quote_changed' => [409, 'quote_changed', 'Order pricing or availability changed. Please review a fresh quote.'],
        'bag_empty' => [409, 'bag_empty', 'Your shopping bag is empty.'],
        'order_not_found' => [404, 'resource_not_found', 'Not Found'],
        'cancellation_unavailable' => [409, 'cancellation_unavailable', 'This order can no longer be cancelled.'],
        'allocation_already_exists' => [409, 'idempotency_conflict', 'This order has already been processed.'],
        'uq_orders_one_active_pending_online' => [409, 'payment_pending', 'Complete or cancel your pending payment before placing another online order.'],
        'payment_method_unavailable' => [422, 'payment_method_unavailable', 'Selected payment method is not currently available.'],
        'invalid_request' => [422, 'invalid_request', 'Unprocessable Content'],
    ];

    private CheckoutCalculator $calculator;

    public function __construct(
        private Connection $db,
        private CustomerSessions $sessions,
        private CommercePolicyRepository $policies,
        private PaymentProviderRegistry $payments,
    ) {
        $this->calculator = new CheckoutCalculator($this->payments);
    }

    public function deliveryOptions(
        #[SensitiveParameter] ?string $token,
        #[SensitiveParameter] string $body,
        #[SensitiveParameter] ?string $clientIp = null,
    ): array {
        return $this->guarded(function () use ($token, $body, $clientIp): array {
            $customer = $this->customerId($token);
            AuthLimiter::checkoutPreview($customer, $clientIp);
            $input = CheckoutInput::deliveryOptions($body);

            return $this->db->transaction(function () use ($token, $customer, $input): array {
                $this->db->statement("SET LOCAL lock_timeout = '2s'");
                $this->db->statement("SET LOCAL statement_timeout = '5s'");
                $this->lockCustomerAndSession($token, $customer);
                $this->acquirePolicyReadLock();

                $policy = $this->policies->active($this->db);
                $revision = $this->currentRevision($customer);
                $this->assertRevision($revision, $input['expected_revision']);
                $address = $this->requireOwnedAddress($customer, $input['address_id']);
                $context = $this->loadValidatedBagContext($customer, $policy);
                $nowUtc = $this->databaseNowUtc();
                $options = $this->calculator->deliveryOptions($policy, $context['subtotal_minor'], '0', $nowUtc);

                $anyOrderable = false;
                foreach ($options as $option) {
                    if (! $option['available']) {
                        continue;
                    }
                    foreach ($option['payment_options'] as $payment) {
                        if ($payment['available']) {
                            $anyOrderable = true;
                        }
                    }
                }

                return [
                    'shopping_revision' => $revision,
                    'mall_slug' => $context['mall_slug'],
                    'currency' => $policy->currency,
                    'address' => [
                        'id' => $address->id,
                        'city' => $address->city,
                        'state' => $address->state,
                        'pin_code' => $address->pin_code,
                        'country_code' => $address->country_code,
                        'serviceable' => true,
                    ],
                    'policy' => $policy->toPublicCheckoutSummary(),
                    'subtotal' => MinorMoney::payload($context['subtotal_minor'], $policy->currency),
                    'discount' => MinorMoney::payload('0', $policy->currency),
                    'tax' => MinorMoney::payload('0', $policy->currency),
                    'tax_inclusive' => true,
                    'can_place_any_order' => $anyOrderable,
                    'delivery_options' => $options,
                ];
            });
        });
    }

    public function preview(
        #[SensitiveParameter] ?string $token,
        #[SensitiveParameter] string $body,
        #[SensitiveParameter] ?string $clientIp = null,
    ): array {
        return $this->guarded(function () use ($token, $body, $clientIp): array {
            $customer = $this->customerId($token);
            AuthLimiter::checkoutPreview($customer, $clientIp);
            $input = CheckoutInput::preview($body);

            return $this->db->transaction(function () use ($token, $customer, $input): array {
                $this->db->statement("SET LOCAL lock_timeout = '2s'");
                $this->db->statement("SET LOCAL statement_timeout = '5s'");
                $this->lockCustomerAndSession($token, $customer);
                $this->acquirePolicyReadLock();

                $policy = $this->policies->active($this->db);
                $revision = $this->currentRevision($customer);
                $this->assertRevision($revision, $input['expected_revision']);
                $address = $this->requireOwnedAddress($customer, $input['address_id']);
                $context = $this->loadValidatedBagContext($customer, $policy);
                $nowUtc = $this->databaseNowUtc();

                $calc = $this->calculator->calculate(
                    $policy,
                    $context['subtotal_minor'],
                    '0',
                    $input['delivery_method'],
                    $input['payment_method'],
                    $nowUtc,
                );

                // Fail closed when requested payment method is unavailable or COD is ineligible.
                if ($input['payment_method'] === 'online_simulated') {
                    throw new AuthProblem(422, 'payment_method_unavailable', $calc['online_eligibility']['message']);
                }
                if ($input['payment_method'] === 'cod' && ! $calc['cod_eligibility']['available']) {
                    throw new AuthProblem(422, 'payment_method_unavailable', $calc['cod_eligibility']['message']);
                }

                $addressDigestHex = self::addressDigestHex($address);
                $addressUpdatedAt = self::formatUtcMicros((string) $address->updated_at_iso);
                $termsDigestHex = self::termsDigestHex(
                    $customer,
                    $context['mall_id'],
                    $revision,
                    $address->id,
                    $addressUpdatedAt,
                    $addressDigestHex,
                    $input['delivery_method'],
                    $input['payment_method'],
                    $policy,
                    $calc,
                    $context['items'],
                );

                // Reuse an equivalent active quote if unexpired.
                $existing = $this->db->selectOne(<<<'SQL'
                    SELECT id, policy_version, created_at, expires_at,
                           to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_iso,
                           to_char(expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS expires_iso
                    FROM mallverse.checkout_quotes
                    WHERE customer_id = ?
                        AND terms_digest = decode(?, 'hex')
                        AND consumed_at IS NULL
                        AND expires_at > statement_timestamp() + make_interval(secs => ?)
                    ORDER BY expires_at DESC
                    LIMIT 1
                    SQL, [$customer, $termsDigestHex, self::QUOTE_REUSE_BUFFER_SECONDS]);

                $reused = false;
                if ($existing !== null) {
                    $quoteId = (string) $existing->id;
                    $createdIso = (string) $existing->created_iso;
                    $expiresIso = (string) $existing->expires_iso;
                    $reused = true;
                } else {
                    $activeRow = $this->db->selectOne(<<<'SQL'
                        SELECT count(*)::integer AS cnt,
                               greatest(1, ceil(extract(epoch FROM min(expires_at) - statement_timestamp())))::integer AS retry_after
                        FROM mallverse.checkout_quotes
                        WHERE customer_id = ?
                            AND consumed_at IS NULL
                            AND expires_at > statement_timestamp()
                        SQL, [$customer]);
                    if ((int) ($activeRow->cnt ?? 0) >= self::MAX_ACTIVE_QUOTES_PER_CUSTOMER) {
                        throw new AuthProblem(429, 'operation_capacity', 'Too many active checkout quotes. Please wait and try again.', [
                            'Retry-After' => (string) max(1, (int) ($activeRow->retry_after ?? 60)),
                        ]);
                    }

                    $quoteId = (string) Str::uuid();
                    $termsSnapshot = [
                        'mall_slug' => $context['mall_slug'],
                        'items' => $context['items'],
                        'delivery_address' => self::addressSnapshot($address),
                        'policy_summary' => $policy->toPublicCheckoutSummary(),
                    ];
                    $snapshotJson = json_encode($termsSnapshot, JSON_THROW_ON_ERROR);
                    if (strlen($snapshotJson) > 65536) {
                        throw new AuthProblem(503, 'service_not_ready', 'Checkout quote exceeds supported size.');
                    }
                    $this->db->statement(<<<'SQL'
                        INSERT INTO mallverse.checkout_quotes (
                            id, customer_id, mall_id, shopping_revision,
                            address_id, address_updated_at, address_digest,
                            delivery_method, payment_method,
                            policy_version_id, policy_version, currency,
                            subtotal_minor, discount_minor, delivery_charge_minor,
                            payment_fee_minor, tax_minor, tax_inclusive, total_minor,
                            estimated_delivery_min, estimated_delivery_max,
                            terms_snapshot, terms_digest, created_at, expires_at
                        ) VALUES (
                            ?, ?, ?, ?,
                            ?, ?::timestamptz, decode(?, 'hex'),
                            ?, ?,
                            ?, ?, ?,
                            ?::numeric(24,0), ?::numeric(24,0), ?::numeric(24,0),
                            ?::numeric(24,0), ?::numeric(24,0), true, ?::numeric(24,0),
                            ?::date, ?::date,
                            ?::jsonb, decode(?, 'hex'),
                            statement_timestamp(),
                            statement_timestamp() + make_interval(secs => ?)
                        )
                        SQL, [
                        $quoteId,
                        $customer,
                        $context['mall_id'],
                        $revision,
                        $address->id,
                        $addressUpdatedAt,
                        $addressDigestHex,
                        $input['delivery_method'],
                        $input['payment_method'],
                        $policy->id,
                        $policy->version,
                        $policy->currency,
                        $calc['subtotal_minor'],
                        $calc['discount_minor'],
                        $calc['delivery_charge_minor'],
                        $calc['payment_fee_minor'],
                        $calc['tax_minor'],
                        $calc['total_minor'],
                        $calc['estimated_delivery_min'],
                        $calc['estimated_delivery_max'],
                        $snapshotJson,
                        $termsDigestHex,
                        $policy->quoteValiditySeconds,
                    ]);
                    $timestamps = $this->db->selectOne(<<<'SQL'
                        SELECT to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_iso,
                               to_char(expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS expires_iso
                        FROM mallverse.checkout_quotes WHERE id = ?
                        SQL, [$quoteId]);
                    $createdIso = (string) $timestamps->created_iso;
                    $expiresIso = (string) $timestamps->expires_iso;
                }

                return [
                    'quote_id' => $quoteId,
                    'reused' => $reused,
                    'shopping_revision' => $revision,
                    'mall_slug' => $context['mall_slug'],
                    'delivery_method' => $input['delivery_method'],
                    'payment_method' => $input['payment_method'],
                    'currency' => $policy->currency,
                    'subtotal' => MinorMoney::payload($calc['subtotal_minor'], $policy->currency),
                    'discount' => MinorMoney::payload($calc['discount_minor'], $policy->currency),
                    'delivery_charge' => MinorMoney::payload($calc['delivery_charge_minor'], $policy->currency),
                    'free_delivery_applied' => $calc['free_delivery_applied'],
                    'payment_fee' => MinorMoney::payload($calc['payment_fee_minor'], $policy->currency),
                    'tax' => MinorMoney::payload($calc['tax_minor'], $policy->currency),
                    'tax_inclusive' => true,
                    'total' => MinorMoney::payload($calc['total_minor'], $policy->currency),
                    'estimated_delivery_min' => $calc['estimated_delivery_min'],
                    'estimated_delivery_max' => $calc['estimated_delivery_max'],
                    'policy' => $policy->toPublicCheckoutSummary(),
                    'address' => self::publicAddressPayload($address),
                    'items' => array_map(static fn (array $item): array => self::publicQuoteItem($item), $context['items']),
                    'payment_options' => array_map(
                        static fn (array $opt): array => [
                            'method' => $opt['method'],
                            'available' => $opt['available'],
                            'reason_code' => $opt['reason_code'],
                            'message' => $opt['message'],
                        ],
                        $calc['payment_options'],
                    ),
                    'created_at' => $createdIso,
                    'expires_at' => $expiresIso,
                ];
            });
        });
    }

    /** @return array{status: int, body: array<string, mixed>} */
    public function placeOrder(
        #[SensitiveParameter] ?string $token,
        #[SensitiveParameter] string $body,
        #[SensitiveParameter] ?string $clientIp = null,
    ): array {
        return $this->guarded(function () use ($token, $body, $clientIp): array {
            $customer = $this->customerId($token);
            AuthLimiter::checkoutPlace($customer, $clientIp);
            $input = CheckoutInput::placeOrder($body);

            return $this->db->transaction(function () use ($token, $customer, $input): array {
                $this->db->statement("SET LOCAL lock_timeout = '2s'");
                $this->db->statement("SET LOCAL statement_timeout = '5s'");
                $this->lockCustomerAndSession($token, $customer);
                $this->acquirePolicyReadLock();

                // Step 4: Resolve placement idempotency key FIRST (survives quote expiry and cleanup).
                $existingOrder = $this->db->selectOne(<<<'SQL'
                    SELECT id, placement_request_digest
                    FROM mallverse.orders
                    WHERE customer_id = ? AND placement_key = ?
                    SQL, [$customer, $input['placement_key']]);
                if ($existingOrder !== null) {
                    $storedDigest = is_resource($existingOrder->placement_request_digest)
                        ? (string) stream_get_contents($existingOrder->placement_request_digest)
                        : (string) $existingOrder->placement_request_digest;
                    if (! hash_equals($storedDigest, $input['digest'])) {
                        throw new AuthProblem(409, 'idempotency_conflict', 'This placement key was already used for a different checkout request.');
                    }

                    return [
                        'status' => 200,
                        'body' => $this->loadOrderDetail($customer, (string) $existingOrder->id) + ['replayed' => true],
                    ];
                }

                // Step 5: Lock quote and validate ownership, consumption and expiry.
                $quote = $this->db->selectOne(<<<'SQL'
                    SELECT id, customer_id, mall_id, shopping_revision,
                           address_id,
                           to_char(address_updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS address_updated_at_iso,
                           encode(address_digest, 'hex') AS address_digest_hex,
                           delivery_method, payment_method,
                           policy_version_id, policy_version, currency,
                           subtotal_minor::text AS subtotal_minor,
                           discount_minor::text AS discount_minor,
                           delivery_charge_minor::text AS delivery_charge_minor,
                           payment_fee_minor::text AS payment_fee_minor,
                           tax_minor::text AS tax_minor,
                           total_minor::text AS total_minor,
                           estimated_delivery_min::text AS estimated_delivery_min,
                           estimated_delivery_max::text AS estimated_delivery_max,
                           encode(terms_digest, 'hex') AS terms_digest_hex,
                           consumed_at,
                           expires_at <= statement_timestamp() AS expired
                    FROM mallverse.checkout_quotes
                    WHERE id = ? AND customer_id = ?
                    FOR UPDATE
                    SQL, [$input['quote_id'], $customer]);
                if ($quote === null) {
                    throw new AuthProblem(404, 'resource_not_found');
                }
                if ($quote->consumed_at !== null) {
                    throw new AuthProblem(409, 'idempotency_conflict', 'This checkout quote has already been used for an order.');
                }
                if ((bool) $quote->expired) {
                    throw new AuthProblem(409, 'quote_expired', 'Your checkout quote has expired. Please review a fresh quote.');
                }

                // Step 6: Validate shopping revision.
                $revision = $this->currentRevision($customer);
                $this->assertRevision($revision, $input['expected_revision']);
                if ($revision !== (int) $quote->shopping_revision) {
                    throw new AuthProblem(409, 'revision_conflict', 'Your shopping bag changed after preview. Refresh and review a fresh quote.');
                }

                // Step 7: Validate payment method availability (fail closed for online).
                if ($quote->payment_method !== 'cod') {
                    throw new AuthProblem(422, 'payment_method_unavailable', 'Online payments are not currently available.');
                }

                // Step 8: Verify active commercial policy matches the reviewed quote policy version.
                $policy = $this->policies->active($this->db);
                if ($policy->id !== (string) $quote->policy_version_id || $policy->version !== (int) $quote->policy_version) {
                    throw new AuthProblem(409, 'policy_changed', 'Commercial delivery or payment terms changed after preview. Please review a fresh quote.');
                }

                // Step 9: Validate address ownership, existence, PIN and unchanged version/digest.
                $address = $this->findOwnedAddress($customer, (string) $quote->address_id);
                if ($address === null) {
                    throw new AuthProblem(409, 'quote_changed', 'Your selected delivery address is no longer available. Please review a fresh quote.');
                }
                if (! CheckoutInput::isValidIndianPin((string) $address->pin_code)) {
                    throw new AuthProblem(422, 'delivery_unavailable', 'Selected delivery PIN code is not serviceable.');
                }
                $addressUpdatedAt = self::formatUtcMicros((string) $address->updated_at_iso);
                $addressDigestHex = self::addressDigestHex($address);
                if ($addressUpdatedAt !== (string) $quote->address_updated_at_iso
                    || ! hash_equals((string) $quote->address_digest_hex, $addressDigestHex)) {
                    throw new AuthProblem(409, 'quote_changed', 'Your delivery address changed after preview. Please review a fresh quote.');
                }

                // Step 10: Re-read bag, catalogue & inventory and recalculate all terms.
                $context = $this->loadValidatedBagContext($customer, $policy);
                if ($context['mall_id'] !== (string) $quote->mall_id) {
                    throw new AuthProblem(409, 'quote_changed', 'Your shopping bag changed after preview. Please review a fresh quote.');
                }
                $nowUtc = $this->databaseNowUtc();
                $calc = $this->calculator->calculate(
                    $policy,
                    $context['subtotal_minor'],
                    '0',
                    (string) $quote->delivery_method,
                    (string) $quote->payment_method,
                    $nowUtc,
                );
                if (! $calc['cod_eligibility']['available']) {
                    throw new AuthProblem(422, 'payment_method_unavailable', $calc['cod_eligibility']['message']);
                }
                $recomputedDigestHex = self::termsDigestHex(
                    $customer,
                    $context['mall_id'],
                    $revision,
                    $address->id,
                    $addressUpdatedAt,
                    $addressDigestHex,
                    (string) $quote->delivery_method,
                    (string) $quote->payment_method,
                    $policy,
                    $calc,
                    $context['items'],
                );
                if (! hash_equals((string) $quote->terms_digest_hex, $recomputedDigestHex)) {
                    throw new AuthProblem(409, 'quote_changed', 'Order pricing or terms changed after preview. Please review a fresh quote.');
                }

                // Step 11: Consume quote, allocate concurrency-safe order number, insert immutable snapshots.
                $consumed = $this->db->update(
                    'UPDATE mallverse.checkout_quotes SET consumed_at = statement_timestamp() WHERE id = ? AND expires_at > statement_timestamp()',
                    [$quote->id],
                );
                if ($consumed !== 1) {
                    throw new AuthProblem(409, 'quote_expired', 'This checkout quote has expired. Please review a fresh quote.');
                }

                $orderId = (string) Str::uuid();
                $acceptedTerms = [
                    'currency' => $policy->currency,
                    'delivery_method' => (string) $quote->delivery_method,
                    'payment_method' => (string) $quote->payment_method,
                    'policy_version' => $policy->version,
                    'policy_version_id' => $policy->id,
                    'subtotal_minor' => $calc['subtotal_minor'],
                    'discount_minor' => $calc['discount_minor'],
                    'delivery_charge_minor' => $calc['delivery_charge_minor'],
                    'free_delivery_applied' => $calc['free_delivery_applied'],
                    'payment_fee_minor' => $calc['payment_fee_minor'],
                    'tax_minor' => $calc['tax_minor'],
                    'tax_inclusive' => true,
                    'total_minor' => $calc['total_minor'],
                    'estimated_delivery_min' => $calc['estimated_delivery_min'],
                    'estimated_delivery_max' => $calc['estimated_delivery_max'],
                    'cod_max_payable_exclusive_minor' => $policy->codMaxPayableExclusiveMinor,
                    'cod_fee_minor' => $policy->codFeeMinor,
                ];

                $this->db->statement(<<<'SQL'
                    INSERT INTO mallverse.orders (
                        id, customer_id, mall_id, quote_id,
                        placement_key, placement_request_digest, shopping_revision,
                        order_status, payment_status, fulfillment_status,
                        currency, subtotal_minor, discount_minor, delivery_charge_minor,
                        payment_fee_minor, tax_minor, tax_inclusive, total_minor,
                        delivery_method, payment_method,
                        policy_version_id, policy_version, accepted_terms,
                        estimated_delivery_min, estimated_delivery_max,
                        payment_due_at, placed_at, updated_at
                    ) VALUES (
                        ?, ?, ?, ?,
                        ?, decode(?, 'hex'), ?,
                        'confirmed', 'due_on_delivery', 'unfulfilled',
                        ?, ?::numeric(24,0), ?::numeric(24,0), ?::numeric(24,0),
                        ?::numeric(24,0), ?::numeric(24,0), true, ?::numeric(24,0),
                        ?, ?,
                        ?, ?, ?::jsonb,
                        ?::date, ?::date,
                        NULL, ?::timestamptz, statement_timestamp()
                    )
                    SQL, [
                    $orderId,
                    $customer,
                    $context['mall_id'],
                    $quote->id,
                    $input['placement_key'],
                    bin2hex($input['digest']),
                    $revision,
                    $policy->currency,
                    $calc['subtotal_minor'],
                    $calc['discount_minor'],
                    $calc['delivery_charge_minor'],
                    $calc['payment_fee_minor'],
                    $calc['tax_minor'],
                    $calc['total_minor'],
                    (string) $quote->delivery_method,
                    (string) $quote->payment_method,
                    $policy->id,
                    $policy->version,
                    json_encode($acceptedTerms, JSON_THROW_ON_ERROR),
                    $calc['estimated_delivery_min'],
                    $calc['estimated_delivery_max'],
                    $nowUtc->format('Y-m-d H:i:s.uP'),
                ]);

                $lineNumber = 1;
                $purchasedListings = [];
                foreach ($context['items'] as $item) {
                    $purchasedListings[] = $item['listing_id'];
                    $this->db->statement(<<<'SQL'
                        INSERT INTO mallverse.order_items (
                            id, order_id, line_number, listing_id, store_id,
                            store_slug, store_name, floor_code,
                            product_code, product_name, sku, variant_label,
                            primary_media, quantity, currency,
                            unit_price_minor, line_total_minor
                        ) VALUES (
                            ?, ?, ?, ?, ?,
                            ?, ?, ?,
                            ?, ?, ?, ?,
                            ?::jsonb, ?, ?,
                            ?::numeric(24,0), ?::numeric(24,0)
                        )
                        SQL, [
                        (string) Str::uuid(),
                        $orderId,
                        $lineNumber++,
                        $item['listing_id'],
                        $item['store_id'],
                        $item['store_slug'],
                        $item['store_name'],
                        $item['floor_code'],
                        $item['product_code'],
                        $item['product_name'],
                        $item['sku'],
                        $item['variant_label'],
                        $item['primary_media'] === null ? null : json_encode($item['primary_media'], JSON_THROW_ON_ERROR),
                        $item['quantity'],
                        $item['currency'],
                        $item['unit_price_minor'],
                        $item['line_total_minor'],
                    ]);
                }

                $this->db->table('mallverse.order_delivery_addresses')->insert([
                    'order_id' => $orderId,
                    'recipient_name' => $address->recipient_name,
                    'mobile' => $address->mobile,
                    'house_number' => $address->house_number,
                    'street' => $address->street,
                    'locality' => $address->locality,
                    'landmark' => $address->landmark,
                    'city' => $address->city,
                    'state' => $address->state,
                    'pin_code' => $address->pin_code,
                    'country_code' => $address->country_code,
                ]);

                $this->db->statement(<<<'SQL'
                    INSERT INTO mallverse.order_status_events (
                        id, order_id, sequence_no, event_type,
                        order_status, payment_status, fulfillment_status,
                        reason_code, actor_category, created_at
                    ) VALUES (
                        ?, ?, 1, 'order_placed',
                        'confirmed', 'due_on_delivery', 'unfulfilled',
                        'cod_confirmed', 'customer', statement_timestamp()
                    )
                    SQL, [(string) Str::uuid(), $orderId]);

                // Step 12: Deduct inventory atomically via narrowly scoped SECURITY DEFINER routine.
                // Re-verifies listing publication, price equality and available stock under FOR UPDATE lock.
                $this->db->scalar('SELECT mallverse.checkout_consume_cod_order(?, ?)', [$orderId, $customer]);

                // Step 13: Clear purchased bag entries only (wishlist remains untouched) and advance shopping revision.
                $placeholders = implode(', ', array_fill(0, count($purchasedListings), '?'));
                $this->db->delete(
                    "DELETE FROM mallverse.customer_bag_items WHERE customer_id = ? AND listing_id IN ({$placeholders})",
                    [$customer, ...$purchasedListings],
                );
                $this->bumpShoppingRevision($customer, $revision);

                return [
                    'status' => 201,
                    'body' => $this->loadOrderDetail($customer, $orderId) + ['replayed' => false],
                ];
            });
        });
    }

    public function listOrders(
        #[SensitiveParameter] ?string $token,
        int $limit,
        ?string $cursor,
        #[SensitiveParameter] ?string $clientIp = null,
    ): array {
        return $this->guarded(function () use ($token, $limit, $cursor, $clientIp): array {
            $customer = $this->customerId($token);
            AuthLimiter::orderRead($customer, $clientIp);
            $decodedCursor = $cursor === null ? null : OrderCursor::decode($cursor);

            return $this->db->transaction(function () use ($token, $customer, $limit, $decodedCursor): array {
                $this->db->statement('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
                $this->db->statement("SET LOCAL lock_timeout = '2s'");
                $this->db->statement("SET LOCAL statement_timeout = '5s'");
                if ($this->customerId($token) !== $customer) {
                    throw new AuthProblem(401, 'authentication_required');
                }

                $query = $this->db->table('mallverse.orders as o')
                    ->where('o.customer_id', $customer)
                    ->select([
                        'o.id',
                        'o.order_number',
                        'o.order_status',
                        'o.payment_status',
                        'o.fulfillment_status',
                        'o.currency',
                        'o.delivery_method',
                        'o.payment_method',
                        'o.policy_version',
                        'o.estimated_delivery_min',
                        'o.estimated_delivery_max',
                    ])
                    ->selectRaw('o.total_minor::text AS total_minor')
                    ->selectRaw("to_char(o.placed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') AS placed_at_micro")
                    ->selectRaw("to_char(o.placed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"') AS placed_at_iso")
                    ->selectRaw('(SELECT coalesce(sum(oi.quantity), 0)::integer FROM mallverse.order_items oi WHERE oi.order_id = o.id) AS item_count');

                if ($decodedCursor !== null) {
                    $query->whereRaw('(o.placed_at, o.id) < (?::timestamptz, ?::uuid)', [$decodedCursor[0], $decodedCursor[1]]);
                }
                $rows = $query->orderByDesc('o.placed_at')->orderByDesc('o.id')->limit($limit + 1)->get()->all();
                $hasMore = count($rows) > $limit;
                if ($hasMore) {
                    array_pop($rows);
                }

                $orders = array_map(static fn (object $row): array => [
                    'id' => (string) $row->id,
                    'order_number' => (string) $row->order_number,
                    'order_status' => (string) $row->order_status,
                    'payment_status' => (string) $row->payment_status,
                    'fulfillment_status' => (string) $row->fulfillment_status,
                    'delivery_method' => (string) $row->delivery_method,
                    'payment_method' => (string) $row->payment_method,
                    'item_count' => (int) $row->item_count,
                    'total' => MinorMoney::payload((string) $row->total_minor, (string) $row->currency),
                    'estimated_delivery_min' => (string) $row->estimated_delivery_min,
                    'estimated_delivery_max' => (string) $row->estimated_delivery_max,
                    'placed_at' => (string) $row->placed_at_iso,
                    'can_cancel' => OrderStateMachine::canCustomerCancel(
                        (string) $row->order_status,
                        (string) $row->payment_status,
                        (string) $row->fulfillment_status,
                        (string) $row->payment_method,
                    ),
                ], $rows);

                $nextCursor = null;
                if ($hasMore && $rows !== []) {
                    $last = end($rows);
                    $nextCursor = OrderCursor::encode((string) $last->placed_at_micro, (string) $last->id);
                }

                return [
                    'orders' => $orders,
                    'pagination' => [
                        'limit' => $limit,
                        'has_more' => $hasMore,
                        'next_cursor' => $nextCursor,
                    ],
                ];
            });
        });
    }

    public function getOrder(
        #[SensitiveParameter] ?string $token,
        string $orderIdParam,
        #[SensitiveParameter] ?string $clientIp = null,
    ): array {
        return $this->guarded(function () use ($token, $orderIdParam, $clientIp): array {
            $customer = $this->customerId($token);
            AuthLimiter::orderRead($customer, $clientIp);
            $orderId = CheckoutInput::orderId($orderIdParam);

            return $this->db->transaction(function () use ($token, $customer, $orderId): array {
                $this->db->statement('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
                $this->db->statement("SET LOCAL lock_timeout = '2s'");
                $this->db->statement("SET LOCAL statement_timeout = '5s'");
                if ($this->customerId($token) !== $customer) {
                    throw new AuthProblem(401, 'authentication_required');
                }

                return $this->loadOrderDetail($customer, $orderId);
            });
        });
    }

    public function tracking(
        #[SensitiveParameter] ?string $token,
        string $orderIdParam,
        #[SensitiveParameter] ?string $clientIp = null,
    ): array {
        return $this->guarded(function () use ($token, $orderIdParam, $clientIp): array {
            $customer = $this->customerId($token);
            AuthLimiter::orderRead($customer, $clientIp);
            $orderId = CheckoutInput::orderId($orderIdParam);

            return $this->db->transaction(function () use ($token, $customer, $orderId): array {
                $this->db->statement('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
                $this->db->statement("SET LOCAL lock_timeout = '2s'");
                $this->db->statement("SET LOCAL statement_timeout = '5s'");
                if ($this->customerId($token) !== $customer) {
                    throw new AuthProblem(401, 'authentication_required');
                }

                $order = $this->db->selectOne(<<<'SQL'
                    SELECT id, order_number, order_status, payment_status, fulfillment_status,
                           estimated_delivery_min::text AS estimated_delivery_min,
                           estimated_delivery_max::text AS estimated_delivery_max
                    FROM mallverse.orders
                    WHERE id = ? AND customer_id = ?
                    SQL, [$orderId, $customer]);
                if ($order === null) {
                    throw new AuthProblem(404, 'resource_not_found');
                }

                $events = $this->db->select(<<<'SQL'
                    SELECT sequence_no, event_type, order_status, payment_status, fulfillment_status,
                           reason_code, actor_category,
                           to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS occurred_at
                    FROM mallverse.order_status_events
                    WHERE order_id = ?
                    ORDER BY sequence_no ASC
                    SQL, [$orderId]);

                return [
                    'order_id' => (string) $order->id,
                    'order_number' => (string) $order->order_number,
                    'order_status' => (string) $order->order_status,
                    'payment_status' => (string) $order->payment_status,
                    'fulfillment_status' => (string) $order->fulfillment_status,
                    'estimated_delivery_min' => (string) $order->estimated_delivery_min,
                    'estimated_delivery_max' => (string) $order->estimated_delivery_max,
                    'timeline' => array_map(static fn (object $e): array => [
                        'sequence' => (int) $e->sequence_no,
                        'event_type' => (string) $e->event_type,
                        'order_status' => (string) $e->order_status,
                        'payment_status' => (string) $e->payment_status,
                        'fulfillment_status' => (string) $e->fulfillment_status,
                        'reason_code' => $e->reason_code === null ? null : (string) $e->reason_code,
                        'actor_category' => (string) $e->actor_category,
                        'occurred_at' => (string) $e->occurred_at,
                    ], $events),
                ];
            });
        });
    }

    public function cancelOrder(
        #[SensitiveParameter] ?string $token,
        string $orderIdParam,
        #[SensitiveParameter] string $body,
        #[SensitiveParameter] ?string $clientIp = null,
    ): array {
        return $this->guarded(function () use ($token, $orderIdParam, $body, $clientIp): array {
            $customer = $this->customerId($token);
            AuthLimiter::checkoutCancel($customer, $clientIp);
            $orderId = CheckoutInput::orderId($orderIdParam);
            $input = CheckoutInput::cancelOrder($body);

            return $this->db->transaction(function () use ($token, $customer, $orderId, $input): array {
                $this->db->statement("SET LOCAL lock_timeout = '2s'");
                $this->db->statement("SET LOCAL statement_timeout = '5s'");
                // Shared lock ordering prefix with placement: customer -> session -> order -> allocations -> inventory.
                $this->lockCustomerAndSession($token, $customer);

                $raw = $this->db->scalar(
                    'SELECT mallverse.checkout_cancel_customer_order(?, ?, ?)::text',
                    [$orderId, $customer, $input['reason_code']],
                );
                $outcome = json_decode((string) $raw, true, 16, JSON_THROW_ON_ERROR);

                return $this->loadOrderDetail($customer, $orderId) + [
                    'already_cancelled' => (bool) ($outcome['already_cancelled'] ?? false),
                ];
            });
        });
    }

    /** @return array{mall_id: string, mall_slug: string, subtotal_minor: string, items: list<array<string, mixed>>} */
    private function loadValidatedBagContext(string $customer, CommercePolicy $policy): array
    {
        $rows = $this->db->select(<<<'SQL'
            SELECT
                b.listing_id,
                b.quantity::integer AS quantity,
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
                l.price_minor::text AS price_minor,
                l.currency,
                l.mall_id,
                m.slug AS mall_slug,
                s.id AS store_id,
                s.slug AS store_slug,
                s.name AS store_name,
                f.code AS floor_code,
                p.id AS product_id,
                p.product_code,
                p.name AS product_name,
                v.id AS variant_id,
                v.sku,
                v.label AS variant_label,
                assets.media
            FROM mallverse.customer_bag_items b
            JOIN mallverse.store_listings l ON l.id = b.listing_id
            LEFT JOIN mallverse.malls m ON m.id = l.mall_id
            LEFT JOIN mallverse.stores s ON s.mall_id = l.mall_id AND s.id = l.store_id
            LEFT JOIN mallverse.floors f ON f.mall_id = s.mall_id AND f.id = s.floor_id
            LEFT JOIN mallverse.product_variants v ON v.mall_id = l.mall_id AND v.id = l.variant_id
            LEFT JOIN mallverse.products p ON p.mall_id = v.mall_id AND p.id = v.product_id
            LEFT JOIN mallverse.inventory i ON i.mall_id = l.mall_id AND i.listing_id = l.id
            LEFT JOIN LATERAL (
                SELECT jsonb_agg(jsonb_build_object(
                    'product_id', pm.product_id, 'variant_id', pm.variant_id, 'kind', pm.kind,
                    'asset_key', pm.asset_key, 'licence_ref', pm.licence_ref,
                    'alt_text', pm.alt_text, 'sort_order', pm.sort_order
                ) ORDER BY pm.sort_order, pm.id) AS media
                FROM mallverse.product_media pm
                WHERE m.status = 'active' AND s.status = 'active'
                    AND l.status = 'published' AND v.status = 'published' AND p.status = 'published'
                    AND pm.mall_id = l.mall_id AND pm.product_id = p.id
                    AND (pm.variant_id IS NULL OR pm.variant_id = v.id)
                    AND pm.publication_status = 'published' AND pm.licence_ref IS NOT NULL
            ) assets ON true
            WHERE b.customer_id = ?
            ORDER BY b.listing_id ASC
            SQL, [$customer]);

        if ($rows === []) {
            throw new AuthProblem(409, 'bag_empty', 'Your shopping bag is empty.');
        }

        $mallIds = [];
        $mallSlug = null;
        $currencies = [];
        $subtotalMinor = '0';
        $items = [];

        foreach ($rows as $row) {
            if (! (bool) $row->eligible) {
                throw new AuthProblem(409, 'listing_unavailable', 'One or more items in your bag are currently unavailable.');
            }
            $mallIds[(string) $row->mall_id] = true;
            $mallSlug = (string) $row->mall_slug;
            $currencies[(string) $row->currency] = true;
            $qty = (int) $row->quantity;
            if ($qty > (int) $row->available_quantity) {
                throw new AuthProblem(409, 'insufficient_stock', 'Not enough stock is currently available for one or more items.');
            }
            $unitMinor = MinorMoney::normalize((string) $row->price_minor, MinorMoney::MAX_POLICY_MINOR);
            $lineTotalMinor = MinorMoney::multiplyQuantity($unitMinor, $qty);
            $subtotalMinor = MinorMoney::add($subtotalMinor, $lineTotalMinor);

            $mediaByProduct = $row->media === null
                ? []
                : CatalogueMedia::groupAssets(json_decode($row->media, flags: JSON_THROW_ON_ERROR));
            $primaryMedia = CatalogueMedia::primary($mediaByProduct[$row->product_id] ?? [], $row->variant_id);

            $items[] = [
                'listing_id' => (string) $row->listing_id,
                'store_id' => (string) $row->store_id,
                'store_slug' => (string) $row->store_slug,
                'store_name' => (string) $row->store_name,
                'floor_code' => $row->floor_code === null ? null : (string) $row->floor_code,
                'product_code' => (string) $row->product_code,
                'product_name' => (string) $row->product_name,
                'sku' => (string) $row->sku,
                'variant_label' => (string) $row->variant_label,
                'primary_media' => $primaryMedia,
                'quantity' => $qty,
                'currency' => (string) $row->currency,
                'unit_price_minor' => $unitMinor,
                'line_total_minor' => $lineTotalMinor,
            ];
        }

        if (count($mallIds) !== 1) {
            throw new AuthProblem(422, 'invalid_request', 'Items from different malls cannot be combined in one order.');
        }
        if (count($currencies) !== 1 || array_key_first($currencies) !== $policy->currency) {
            throw new AuthProblem(422, 'invalid_request', 'Orders must use the single supported checkout currency.');
        }

        return [
            'mall_id' => (string) array_key_first($mallIds),
            'mall_slug' => (string) $mallSlug,
            'subtotal_minor' => $subtotalMinor,
            'items' => $items,
        ];
    }

    private function loadOrderDetail(string $customer, string $orderId): array
    {
        $order = $this->db->selectOne(<<<'SQL'
            SELECT o.id, o.order_number, o.order_status, o.payment_status, o.fulfillment_status,
                   o.currency,
                   o.subtotal_minor::text AS subtotal_minor,
                   o.discount_minor::text AS discount_minor,
                   o.delivery_charge_minor::text AS delivery_charge_minor,
                   o.payment_fee_minor::text AS payment_fee_minor,
                   o.tax_minor::text AS tax_minor,
                   o.tax_inclusive,
                   o.total_minor::text AS total_minor,
                   o.delivery_method, o.payment_method, o.policy_version,
                   o.estimated_delivery_min::text AS estimated_delivery_min,
                   o.estimated_delivery_max::text AS estimated_delivery_max,
                   to_char(o.placed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS placed_at_iso,
                   to_char(o.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS updated_at_iso,
                   to_char(o.cancelled_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS cancelled_at_iso,
                   to_char(o.expired_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS expired_at_iso,
                   to_char(o.completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS completed_at_iso,
                   m.slug AS mall_slug
            FROM mallverse.orders o
            JOIN mallverse.malls m ON m.id = o.mall_id
            WHERE o.id = ? AND o.customer_id = ?
            SQL, [$orderId, $customer]);
        if ($order === null) {
            throw new AuthProblem(404, 'resource_not_found');
        }

        $items = $this->db->select(<<<'SQL'
            SELECT id, line_number, listing_id, store_slug, store_name, floor_code,
                   product_code, product_name, sku, variant_label, primary_media,
                   quantity, currency,
                   unit_price_minor::text AS unit_price_minor,
                   line_total_minor::text AS line_total_minor
            FROM mallverse.order_items
            WHERE order_id = ?
            ORDER BY line_number ASC
            SQL, [$orderId]);

        $address = $this->db->selectOne(<<<'SQL'
            SELECT recipient_name, mobile, house_number, street, locality, landmark,
                   city, state, pin_code, country_code
            FROM mallverse.order_delivery_addresses
            WHERE order_id = ?
            SQL, [$orderId]);
        if ($address === null) {
            throw new AuthProblem(503, 'service_not_ready', 'Order snapshot is unavailable.');
        }

        $currency = (string) $order->currency;

        return [
            'id' => (string) $order->id,
            'order_number' => (string) $order->order_number,
            'mall_slug' => (string) $order->mall_slug,
            'order_status' => (string) $order->order_status,
            'payment_status' => (string) $order->payment_status,
            'fulfillment_status' => (string) $order->fulfillment_status,
            'currency' => $currency,
            'subtotal' => MinorMoney::payload((string) $order->subtotal_minor, $currency),
            'discount' => MinorMoney::payload((string) $order->discount_minor, $currency),
            'delivery_charge' => MinorMoney::payload((string) $order->delivery_charge_minor, $currency),
            'payment_fee' => MinorMoney::payload((string) $order->payment_fee_minor, $currency),
            'tax' => MinorMoney::payload((string) $order->tax_minor, $currency),
            'tax_inclusive' => (bool) $order->tax_inclusive,
            'total' => MinorMoney::payload((string) $order->total_minor, $currency),
            'delivery_method' => (string) $order->delivery_method,
            'payment_method' => (string) $order->payment_method,
            'policy_version' => (int) $order->policy_version,
            'estimated_delivery_min' => (string) $order->estimated_delivery_min,
            'estimated_delivery_max' => (string) $order->estimated_delivery_max,
            'placed_at' => (string) $order->placed_at_iso,
            'updated_at' => (string) $order->updated_at_iso,
            'cancelled_at' => $order->cancelled_at_iso === null ? null : (string) $order->cancelled_at_iso,
            'expired_at' => $order->expired_at_iso === null ? null : (string) $order->expired_at_iso,
            'completed_at' => $order->completed_at_iso === null ? null : (string) $order->completed_at_iso,
            'can_cancel' => OrderStateMachine::canCustomerCancel(
                (string) $order->order_status,
                (string) $order->payment_status,
                (string) $order->fulfillment_status,
                (string) $order->payment_method,
            ),
            'items' => array_map(static fn (object $item): array => [
                'line_number' => (int) $item->line_number,
                'listing_id' => (string) $item->listing_id,
                'store' => [
                    'slug' => (string) $item->store_slug,
                    'name' => (string) $item->store_name,
                    'floor_code' => $item->floor_code === null ? null : (string) $item->floor_code,
                ],
                'product_code' => (string) $item->product_code,
                'name' => (string) $item->product_name,
                'sku' => (string) $item->sku,
                'variant_label' => (string) $item->variant_label,
                'primary_media' => $item->primary_media === null
                    ? null
                    : json_decode((string) $item->primary_media, true, 8, JSON_THROW_ON_ERROR),
                'quantity' => (int) $item->quantity,
                'unit_price' => MinorMoney::payload((string) $item->unit_price_minor, (string) $item->currency),
                'line_total' => MinorMoney::payload((string) $item->line_total_minor, (string) $item->currency),
            ], $items),
            'delivery_address' => [
                'recipient_name' => (string) $address->recipient_name,
                'mobile' => (string) $address->mobile,
                'masked_mobile' => '+91 ••••• ••'.substr((string) $address->mobile, -3),
                'house_number' => (string) $address->house_number,
                'street' => (string) $address->street,
                'locality' => (string) $address->locality,
                'landmark' => $address->landmark === null ? null : (string) $address->landmark,
                'city' => (string) $address->city,
                'state' => (string) $address->state,
                'pin_code' => (string) $address->pin_code,
                'country_code' => (string) $address->country_code,
            ],
            'payment_summary' => [
                'method' => (string) $order->payment_method,
                'status' => (string) $order->payment_status,
            ],
        ];
    }

    private function findOwnedAddress(string $customer, string $addressId): ?object
    {
        return $this->db->selectOne(<<<'SQL'
            SELECT id, recipient_name, mobile, house_number, street, locality, landmark,
                   city, state, pin_code, country_code,
                   to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at_iso
            FROM mallverse.customer_addresses
            WHERE customer_id = ? AND id = ?
            SQL, [$customer, $addressId]);
    }

    private function requireOwnedAddress(string $customer, string $addressId): object
    {
        $address = $this->findOwnedAddress($customer, $addressId);
        if ($address === null) {
            throw new AuthProblem(404, 'resource_not_found');
        }
        if (! CheckoutInput::isValidIndianPin((string) $address->pin_code)) {
            throw new AuthProblem(422, 'delivery_unavailable', 'Selected delivery PIN code is not serviceable.');
        }

        return $address;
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

    private function bumpShoppingRevision(string $customer, int $current): void
    {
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
    }

    private function acquirePolicyReadLock(): void
    {
        $this->db->selectOne('SELECT pg_advisory_xact_lock_shared(?, ?)', [
            CommercePolicy::ADVISORY_LOCK_KEY_1,
            CommercePolicy::ADVISORY_LOCK_KEY_2,
        ]);
    }

    private function lockCustomerAndSession(#[SensitiveParameter] ?string $token, string $customer): void
    {
        $locked = $this->sessions->activeCustomer($token)->where('c.id', $customer)
            ->lock('FOR NO KEY UPDATE OF c')->value('c.id');
        if ($locked !== $customer || $this->sessions->activeCustomer($token)->where('c.id', $customer)
            ->lock('FOR SHARE OF s')->value('c.id') !== $customer
            || $this->customerId($token) !== $customer) {
            throw new AuthProblem(401, 'authentication_required');
        }
    }

    private function customerId(#[SensitiveParameter] ?string $token): string
    {
        $id = $this->sessions->activeCustomer($token)->value('c.id');

        return $id ?? throw new AuthProblem(401, 'authentication_required');
    }

    private function databaseNowUtc(): DateTimeImmutable
    {
        $iso = (string) $this->db->scalar(
            "SELECT to_char(statement_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"')"
        );

        return new DateTimeImmutable($iso, new DateTimeZone('UTC'));
    }

    private function guarded(Closure $work): mixed
    {
        try {
            return $work();
        } catch (AuthProblem $error) {
            throw $error;
        } catch (InvalidArgumentException) {
            throw AuthProblem::invalid();
        } catch (QueryException $error) {
            foreach (self::ORDER_MUTABLE_ERRORS as $sentinel => [$status, $code, $message]) {
                if (str_contains($error->getMessage(), $sentinel)) {
                    throw new AuthProblem($status, $code, $message);
                }
            }
            throw new AuthProblem(503, 'service_not_ready', 'Checkout service is not ready.');
        } catch (Throwable) {
            throw new AuthProblem(503, 'service_not_ready', 'Checkout service is not ready.');
        }
    }

    private static function addressSnapshot(object $address): array
    {
        return [
            'city' => (string) $address->city,
            'country_code' => (string) $address->country_code,
            'house_number' => (string) $address->house_number,
            'landmark' => $address->landmark === null ? null : (string) $address->landmark,
            'locality' => (string) $address->locality,
            'mobile' => (string) $address->mobile,
            'pin_code' => (string) $address->pin_code,
            'recipient_name' => (string) $address->recipient_name,
            'state' => (string) $address->state,
            'street' => (string) $address->street,
        ];
    }

    private static function publicAddressPayload(object $address): array
    {
        return [
            'id' => (string) $address->id,
            'recipient_name' => (string) $address->recipient_name,
            'masked_mobile' => '+91 ••••• ••'.substr((string) $address->mobile, -3),
            'house_number' => (string) $address->house_number,
            'street' => (string) $address->street,
            'locality' => (string) $address->locality,
            'landmark' => $address->landmark === null ? null : (string) $address->landmark,
            'city' => (string) $address->city,
            'state' => (string) $address->state,
            'pin_code' => (string) $address->pin_code,
            'country_code' => (string) $address->country_code,
        ];
    }

    private static function publicQuoteItem(array $item): array
    {
        return [
            'listing_id' => $item['listing_id'],
            'store' => [
                'slug' => $item['store_slug'],
                'name' => $item['store_name'],
                'floor_code' => $item['floor_code'],
            ],
            'product_code' => $item['product_code'],
            'name' => $item['product_name'],
            'sku' => $item['sku'],
            'variant_label' => $item['variant_label'],
            'primary_media' => $item['primary_media'],
            'quantity' => $item['quantity'],
            'unit_price' => MinorMoney::payload($item['unit_price_minor'], $item['currency']),
            'line_total' => MinorMoney::payload($item['line_total_minor'], $item['currency']),
        ];
    }

    private static function addressDigestHex(object $address): string
    {
        $canonical = self::addressSnapshot($address);
        ksort($canonical, SORT_STRING);

        return hash('sha256', json_encode($canonical, JSON_THROW_ON_ERROR));
    }

    private static function formatUtcMicros(string $iso): string
    {
        return $iso;
    }

    /** @param list<array<string, mixed>> $items */
    private static function termsDigestHex(
        string $customerId,
        string $mallId,
        int $shoppingRevision,
        string $addressId,
        string $addressUpdatedAt,
        string $addressDigestHex,
        string $deliveryMethod,
        string $paymentMethod,
        CommercePolicy $policy,
        array $calc,
        array $items,
    ): string {
        $canonicalItems = array_map(static fn (array $item): array => [
            'currency' => $item['currency'],
            'line_total_minor' => $item['line_total_minor'],
            'listing_id' => $item['listing_id'],
            'product_code' => $item['product_code'],
            'quantity' => $item['quantity'],
            'sku' => $item['sku'],
            'store_id' => $item['store_id'],
            'unit_price_minor' => $item['unit_price_minor'],
        ], $items);
        usort($canonicalItems, static fn (array $a, array $b): int => strcmp($a['listing_id'], $b['listing_id']));

        $canonical = [
            'address_digest_hex' => $addressDigestHex,
            'address_id' => $addressId,
            'address_updated_at' => $addressUpdatedAt,
            'currency' => $policy->currency,
            'customer_id' => $customerId,
            'delivery_charge_minor' => $calc['delivery_charge_minor'],
            'delivery_method' => $deliveryMethod,
            'discount_minor' => $calc['discount_minor'],
            'estimated_delivery_max' => $calc['estimated_delivery_max'],
            'estimated_delivery_min' => $calc['estimated_delivery_min'],
            'items' => $canonicalItems,
            'mall_id' => $mallId,
            'payment_fee_minor' => $calc['payment_fee_minor'],
            'payment_method' => $paymentMethod,
            'policy_digest_hex' => $policy->versionDigestHex,
            'policy_version' => $policy->version,
            'policy_version_id' => $policy->id,
            'shopping_revision' => $shoppingRevision,
            'subtotal_minor' => $calc['subtotal_minor'],
            'tax_inclusive' => true,
            'tax_minor' => $calc['tax_minor'],
            'total_minor' => $calc['total_minor'],
        ];
        ksort($canonical, SORT_STRING);

        return hash('sha256', json_encode($canonical, JSON_THROW_ON_ERROR));
    }
}
