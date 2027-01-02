<?php

namespace Tests\Unit;

use App\Commerce\MinorMoney;
use App\Commerce\Payments\PaymentInitiationRequest;
use App\Commerce\Payments\PaymentProviderRegistry;
use App\Commerce\Policy\CommercePolicy;
use App\Customer\AuthProblem;
use App\Customer\Checkout\CheckoutCalculator;
use App\Customer\Checkout\CheckoutInput;
use App\Customer\Checkout\OrderCursor;
use App\Customer\Checkout\OrderStateMachine;
use DateTimeImmutable;
use DateTimeZone;
use InvalidArgumentException;
use PHPUnit\Framework\TestCase;
use stdClass;

final class CommerceCheckoutUnitTest extends TestCase
{
    private function defaultPolicy(array $overrides = []): CommercePolicy
    {
        $settings = array_replace([
            'currency' => 'INR',
            'cod_enabled' => true,
            'cod_max_payable_exclusive_minor' => '2000000',
            'cod_fee_minor' => '0',
            'standard_delivery_enabled' => true,
            'standard_delivery_fee_minor' => '9900',
            'free_standard_delivery_enabled' => true,
            'free_standard_delivery_threshold_minor' => '199900',
            'express_delivery_enabled' => true,
            'express_delivery_fee_minor' => '19900',
            'standard_delivery_min_days' => 3,
            'standard_delivery_max_days' => 5,
            'express_delivery_min_days' => 1,
            'express_delivery_max_days' => 2,
            'quote_validity_seconds' => 900,
            'payment_reservation_seconds' => 900,
        ], $overrides);
        $validated = CommercePolicy::validateSettings($settings);

        return new CommercePolicy(
            id: '10000000-0000-4000-8000-000000000001',
            version: 1,
            previousVersionId: null,
            rollbackOfVersionId: null,
            currency: $validated['currency'],
            codEnabled: $validated['cod_enabled'],
            codMaxPayableExclusiveMinor: $validated['cod_max_payable_exclusive_minor'],
            codFeeMinor: $validated['cod_fee_minor'],
            standardDeliveryEnabled: $validated['standard_delivery_enabled'],
            standardDeliveryFeeMinor: $validated['standard_delivery_fee_minor'],
            freeStandardDeliveryEnabled: $validated['free_standard_delivery_enabled'],
            freeStandardDeliveryThresholdMinor: $validated['free_standard_delivery_threshold_minor'],
            expressDeliveryEnabled: $validated['express_delivery_enabled'],
            expressDeliveryFeeMinor: $validated['express_delivery_fee_minor'],
            standardDeliveryMinDays: $validated['standard_delivery_min_days'],
            standardDeliveryMaxDays: $validated['standard_delivery_max_days'],
            expressDeliveryMinDays: $validated['express_delivery_min_days'],
            expressDeliveryMaxDays: $validated['express_delivery_max_days'],
            quoteValiditySeconds: $validated['quote_validity_seconds'],
            paymentReservationSeconds: $validated['payment_reservation_seconds'],
            actorType: 'system_bootstrap',
            actorRef: 'system:batch_5_bootstrap',
            changeReason: 'Unit test policy',
            versionDigestHex: CommercePolicy::digestForSettings($validated),
            createdAt: '2027-01-02T00:00:00Z',
        );
    }

    public function test_minor_money_exact_arithmetic_and_rejections(): void
    {
        $this->assertSame('159900', MinorMoney::add('150000', '9900'));
        $this->assertSame('1999999', MinorMoney::subtract('2000000', '1'));
        $this->assertSame('2000000', MinorMoney::multiplyQuantity('1000000', 2));
        $this->assertSame('₹20,000', MinorMoney::formatInrDisplay('2000000'));
        $this->assertSame('₹19,999.99', MinorMoney::formatInrDisplay('1999999'));
        $this->assertSame('₹1,999', MinorMoney::formatInrDisplay('199900'));
        $this->assertSame('₹0.05', MinorMoney::formatInrDisplay('5'));

        foreach ([12.5, -1, '-100', '01', '10.00', '1e3', true, null, '1000000000000000000000000'] as $bad) {
            $this->assertFalse(MinorMoney::isValid($bad));
        }

        $this->expectException(InvalidArgumentException::class);
        MinorMoney::add(MinorMoney::MAX_TOTAL_MINOR, '1');
    }

    public function test_delivery_and_cod_examples_and_strict_exclusive_boundary(): void
    {
        $calc = CheckoutCalculator::withDefaults();
        $policy = $this->defaultPolicy();
        $now = new DateTimeImmutable('2027-01-02T20:00:00Z', new DateTimeZone('UTC')); // 2027-01-03 IST

        // Example A: ₹1,500 + ₹99 std = ₹1,599 -> eligible
        $a = $calc->calculate($policy, '150000', '0', 'standard', 'cod', $now);
        $this->assertSame('9900', $a['delivery_charge_minor']);
        $this->assertSame('159900', $a['total_minor']);
        $this->assertSame('0', $a['tax_minor']);
        $this->assertTrue($a['cod_eligibility']['available']);
        $this->assertSame('2027-01-06', $a['estimated_delivery_min']);
        $this->assertSame('2027-01-08', $a['estimated_delivery_max']);

        // Example B: ₹1,999 + ₹0 free std = ₹1,999 -> eligible
        $b = $calc->calculate($policy, '199900', '0', 'standard', 'cod', $now);
        $this->assertSame('0', $b['delivery_charge_minor']);
        $this->assertTrue($b['free_delivery_applied']);
        $this->assertSame('199900', $b['total_minor']);
        $this->assertTrue($b['cod_eligibility']['available']);

        // Example C: ₹19,900 + ₹199 express = ₹20,099 -> ineligible
        $c = $calc->calculate($policy, '1990000', '0', 'express', 'cod', $now);
        $this->assertSame('19900', $c['delivery_charge_minor']);
        $this->assertFalse($c['free_delivery_applied']);
        $this->assertSame('2009900', $c['total_minor']);
        $this->assertFalse($c['cod_eligibility']['available']);
        $this->assertSame('cod_limit_exceeded', $c['cod_eligibility']['reason_code']);
        $this->assertSame('2027-01-04', $c['estimated_delivery_min']);
        $this->assertSame('2027-01-05', $c['estimated_delivery_max']);

        // Example D: ₹19,999.99 -> eligible
        $d = $calc->calculate($policy, '1999999', '0', 'standard', 'cod', $now);
        $this->assertSame('1999999', $d['total_minor']);
        $this->assertTrue($d['cod_eligibility']['available']);

        // Example E: ₹20,000.00 -> ineligible (strictly less than!)
        $e = $calc->calculate($policy, '2000000', '0', 'standard', 'cod', $now);
        $this->assertSame('2000000', $e['total_minor']);
        $this->assertFalse($e['cod_eligibility']['available']);

        // Discount pushes merchandise subtotal below free delivery threshold.
        $discounted = $calc->calculate($policy, '210000', '10200', 'standard', 'cod', $now);
        $this->assertSame('199800', $discounted['merchandise_after_discount_minor']);
        $this->assertSame('9900', $discounted['delivery_charge_minor']);
        $this->assertFalse($discounted['free_delivery_applied']);

        // COD fee pushes payable total to exact exclusive limit -> ineligible.
        $withCodFee = $this->defaultPolicy(['cod_fee_minor' => '5000']);
        $feeBoundary = $calc->calculate($withCodFee, '1995000', '0', 'standard', 'cod', $now);
        $this->assertSame('2000000', $feeBoundary['total_minor']);
        $this->assertFalse($feeBoundary['cod_eligibility']['available']);

        // Alternative configurable COD limit strict exclusive comparison.
        $altLimit = $this->defaultPolicy(['cod_max_payable_exclusive_minor' => '500000']);
        $this->assertTrue($calc->calculate($altLimit, '499999', '0', 'standard', 'cod', $now)['cod_eligibility']['available']);
        $this->assertFalse($calc->calculate($altLimit, '500000', '0', 'standard', 'cod', $now)['cod_eligibility']['available']);
    }

    public function test_policy_validation_and_public_summary_redaction(): void
    {
        $policy = $this->defaultPolicy();
        $this->assertTrue($policy->hasValidIntegrity());
        $public = $policy->toPublicCheckoutSummary();
        $this->assertArrayNotHasKey('actor_type', $public);
        $this->assertArrayNotHasKey('actor_ref', $public);
        $this->assertArrayNotHasKey('change_reason', $public);

        foreach ([
            ['cod_fee_minor' => '-1'],
            ['cod_max_payable_exclusive_minor' => '0'],
            ['standard_delivery_min_days' => 6, 'standard_delivery_max_days' => 5],
            ['standard_delivery_enabled' => false, 'express_delivery_enabled' => false],
            ['free_standard_delivery_enabled' => true, 'free_standard_delivery_threshold_minor' => null],
            ['currency' => 'inr'],
        ] as $override) {
            try {
                $this->defaultPolicy($override);
                $this->fail('Expected policy validation failure.');
            } catch (InvalidArgumentException) {
                $this->addToAssertionCount(1);
            }
        }
    }

    public function test_payment_providers_fail_closed_for_online_and_unknown(): void
    {
        $registry = PaymentProviderRegistry::defaults();
        $this->assertTrue($registry->isMethodAvailable('cod'));
        $this->assertFalse($registry->isMethodAvailable('online_simulated'));
        $this->assertFalse($registry->isMethodAvailable('razorpay'));

        $this->expectException(AuthProblem::class);
        $registry->forMethod('online_simulated')->initiate(new PaymentInitiationRequest(
            '10000000-0000-4000-8000-000000000002', 'MV-2027-000001',
            '10000000-0000-4000-8000-000000000003', 'online_simulated', '100000', 'INR',
        ));
    }

    public function test_state_machine_and_cursor_and_input_validation(): void
    {
        $this->assertTrue(OrderStateMachine::isValidCombination('confirmed', 'due_on_delivery', 'unfulfilled', 'cod'));
        $this->assertTrue(OrderStateMachine::isValidCombination('completed', 'paid', 'delivered', 'cod'));
        $this->assertFalse(OrderStateMachine::isValidCombination('awaiting_payment', 'pending', 'unfulfilled', 'cod'));
        $this->assertFalse(OrderStateMachine::isValidCombination('completed', 'due_on_delivery', 'delivered', 'cod'));
        $this->assertTrue(OrderStateMachine::canCustomerCancel('confirmed', 'due_on_delivery', 'processing', 'cod'));
        $this->assertFalse(OrderStateMachine::canCustomerCancel('confirmed', 'due_on_delivery', 'shipped', 'cod'));
        $this->assertFalse(OrderStateMachine::canCustomerCancel('confirmed', 'paid', 'unfulfilled', 'online_simulated'));
        $this->assertSame(['shipped'], OrderStateMachine::allowedFulfillmentTransitions('processing'));

        $token = OrderCursor::encode('2027-01-02T06:45:12.123456Z', '10000000-0000-4000-8000-000000000010');
        $this->assertSame(['2027-01-02T06:45:12.123456Z', '10000000-0000-4000-8000-000000000010'], OrderCursor::decode($token));
        $this->assertTrue(CheckoutInput::isValidIndianPin('400001'));
        $this->assertFalse(CheckoutInput::isValidIndianPin('000001'));
        $this->assertFalse(CheckoutInput::isValidIndianPin('40001'));
    }

    public function test_s23_exact_minor_unit_arithmetic_and_string_serialization(): void
    {
        $calc = CheckoutCalculator::withDefaults();
        $now = new DateTimeImmutable('2027-01-02T20:00:00Z', new DateTimeZone('UTC'));

        // Unit prices × multiple quantities (including non-round paise, zero, and values > 2^53).
        $lines = [
            ['19999', 3, '59997'],
            ['12345', 7, '86415'],
            ['0', 20, '0'],
            ['1', 20, '20'],
            ['9007199254740991', 2, '18014398509481982'],
        ];
        $lineTotals = [];
        foreach ($lines as [$unit, $qty, $expected]) {
            $total = MinorMoney::multiplyQuantity($unit, $qty);
            $this->assertSame($expected, $total);
            $lineTotals[] = $total;
        }

        // Aggregate subtotals across multiple items without floating-point drift.
        $oddSubtotal = '0';
        foreach (['19997', '20001', '10002', '10', '20'] as $part) {
            $oddSubtotal = MinorMoney::add($oddSubtotal, $part);
        }
        $this->assertSame('50030', $oddSubtotal);

        // Values above IEEE-754 double precision (2^53 - 1) stay exact.
        $this->assertSame('9007199254740993', MinorMoney::add('9007199254740991', '2'));
        $this->assertSame('18014398509628414', MinorMoney::add(
            MinorMoney::add(MinorMoney::add($lineTotals[0], $lineTotals[1]), $lineTotals[3]),
            $lineTotals[4],
        ));

        // Combined discounts, non-round delivery charges, and COD additional fee.
        $policy = $this->defaultPolicy([
            'standard_delivery_fee_minor' => '9950',
            'express_delivery_fee_minor' => '19975',
            'cod_fee_minor' => '4950',
            'free_standard_delivery_threshold_minor' => '199900',
        ]);
        $codResult = $calc->calculate($policy, '150049', '10050', 'standard', 'cod', $now);
        $this->assertSame('150049', $codResult['subtotal_minor']);
        $this->assertSame('10050', $codResult['discount_minor']);
        $this->assertSame('139999', $codResult['merchandise_after_discount_minor']);
        $this->assertSame('9950', $codResult['delivery_charge_minor']);
        $this->assertSame('4950', $codResult['payment_fee_minor']);
        $this->assertSame('154899', $codResult['total_minor']);
        $this->assertSame('154899', $codResult['cod_payable_total_minor']);

        // Online calculation excludes COD fee from payable total while reporting COD total separately.
        $onlineResult = $calc->calculate($policy, '150049', '10050', 'express', 'online_simulated', $now);
        $this->assertSame('0', $onlineResult['payment_fee_minor']);
        $this->assertSame('159974', $onlineResult['total_minor']);
        $this->assertSame('164924', $onlineResult['cod_payable_total_minor']);

        // Full discount equal to subtotal yields zero merchandise total; standard fee still applies.
        $fullDiscount = $calc->calculate($policy, '50000', '50000', 'standard', 'cod', $now);
        $this->assertSame('0', $fullDiscount['merchandise_after_discount_minor']);
        $this->assertSame('9950', $fullDiscount['delivery_charge_minor']);
        $this->assertSame('14900', $fullDiscount['total_minor']);

        // Exact decimal-string serialization (never integer or float JSON tokens).
        $payload = MinorMoney::payload($codResult['total_minor'], 'INR');
        $this->assertSame(['amount_minor' => '154899', 'currency' => 'INR'], $payload);
        $this->assertIsString($payload['amount_minor']);
        $this->assertSame('{"amount_minor":"154899","currency":"INR"}', json_encode($payload, JSON_THROW_ON_ERROR));

        $largePayload = MinorMoney::payload('9007199254740993', 'INR');
        $this->assertSame('{"amount_minor":"9007199254740993","currency":"INR"}', json_encode($largePayload, JSON_THROW_ON_ERROR));

        // Indian display formatting edge cases.
        $this->assertSame('₹0', MinorMoney::formatInrDisplay('0'));
        $this->assertSame('₹0.01', MinorMoney::formatInrDisplay('1'));
        $this->assertSame('₹0.10', MinorMoney::formatInrDisplay('10'));
        $this->assertSame('₹0.99', MinorMoney::formatInrDisplay('99'));
        $this->assertSame('₹1', MinorMoney::formatInrDisplay('100'));
        $this->assertSame('₹1,000', MinorMoney::formatInrDisplay('100000'));
        $this->assertSame('₹1,00,000', MinorMoney::formatInrDisplay('10000000'));
        $this->assertSame('₹1,00,00,000', MinorMoney::formatInrDisplay('1000000000'));
        $this->assertSame('₹9,00,71,99,25,47,409.91', MinorMoney::formatInrDisplay(MinorMoney::MAX_POLICY_MINOR));
    }

    public function test_s24_invalid_monetary_values_rejected(): void
    {
        $invalidValues = [
            // Negative values.
            -1,
            PHP_INT_MIN,
            '-1',
            '-0',
            '-100',
            // Malformed strings.
            '',
            ' ',
            ' 100',
            '100 ',
            "100\n",
            '+100',
            '01',
            '00',
            '000',
            '1,000',
            '₹100',
            'abc',
            '12a',
            '0x10',
            // Unsupported fractional minor units.
            '10.00',
            '10.5',
            '0.01',
            '.5',
            '10.',
            // Invalid numeric/type representations.
            12.5,
            12.0,
            -0.0,
            INF,
            -INF,
            NAN,
            '1e3',
            '1E3',
            '1e0',
            true,
            false,
            null,
            [],
            new stdClass,
            // Out of bounds (> numeric(24,0)).
            '1000000000000000000000000',
            '9999999999999999999999999',
        ];

        foreach ($invalidValues as $bad) {
            $this->assertFalse(MinorMoney::isValid($bad));
            try {
                MinorMoney::normalize($bad);
                $this->fail('Expected normalize rejection.');
            } catch (InvalidArgumentException) {
                $this->addToAssertionCount(1);
            }
            if (is_string($bad)) {
                foreach ([
                    static fn () => MinorMoney::compare($bad, '0'),
                    static fn () => MinorMoney::add($bad, '1'),
                    static fn () => MinorMoney::subtract('10', $bad),
                    static fn () => MinorMoney::multiplyQuantity($bad, 2),
                    static fn () => MinorMoney::payload($bad, 'INR'),
                    static fn () => MinorMoney::formatInrDisplay($bad),
                ] as $op) {
                    try {
                        $op();
                        $this->fail('Expected operation rejection for malformed string.');
                    } catch (InvalidArgumentException) {
                        $this->addToAssertionCount(1);
                    }
                }
            }
        }

        // Bound enforcement against MAX_POLICY_MINOR.
        $this->assertTrue(MinorMoney::isValid(MinorMoney::MAX_POLICY_MINOR, MinorMoney::MAX_POLICY_MINOR));
        $this->assertFalse(MinorMoney::isValid('9007199254740992', MinorMoney::MAX_POLICY_MINOR));

        // Negative subtraction result and negative quantity.
        foreach ([
            static fn () => MinorMoney::subtract('100', '101'),
            static fn () => MinorMoney::multiplyQuantity('100', -1),
        ] as $op) {
            try {
                $op();
                $this->fail('Expected negative arithmetic rejection.');
            } catch (InvalidArgumentException) {
                $this->addToAssertionCount(1);
            }
        }

        // Calculator rejects malformed amounts and discount > subtotal.
        $calc = CheckoutCalculator::withDefaults();
        $policy = $this->defaultPolicy();
        $now = new DateTimeImmutable('2027-01-02T20:00:00Z', new DateTimeZone('UTC'));
        foreach ([['-1', '0'], ['10.5', '0'], ['100', '1e2'], ['100', '01']] as [$sub, $disc]) {
            try {
                $calc->calculate($policy, $sub, $disc, 'standard', 'cod', $now);
                $this->fail('Expected calculator rejection for invalid amount.');
            } catch (InvalidArgumentException) {
                $this->addToAssertionCount(1);
            }
        }
        try {
            $calc->calculate($policy, '100', '101', 'standard', 'cod', $now);
            $this->fail('Expected AuthProblem when discount exceeds subtotal.');
        } catch (AuthProblem $problem) {
            $this->assertSame(422, $problem->getCode());
        }

        // Policy rejects malformed, fractional, negative, and out-of-bounds commercial fees.
        foreach ([
            ['cod_max_payable_exclusive_minor' => '0'],
            ['cod_max_payable_exclusive_minor' => '9007199254740992'],
            ['cod_max_payable_exclusive_minor' => '100.00'],
            ['cod_fee_minor' => '-1'],
            ['cod_fee_minor' => '9007199254740992'],
            ['cod_fee_minor' => '01'],
            ['standard_delivery_fee_minor' => '10.5'],
            ['standard_delivery_fee_minor' => '9007199254740992'],
            ['express_delivery_fee_minor' => 12.5],
            ['express_delivery_fee_minor' => '9007199254740992'],
            ['free_standard_delivery_threshold_minor' => '1e4'],
            ['free_standard_delivery_threshold_minor' => '9007199254740992'],
        ] as $override) {
            try {
                $this->defaultPolicy($override);
                $this->fail('Expected policy monetary rejection.');
            } catch (InvalidArgumentException) {
                $this->addToAssertionCount(1);
            }
        }
    }

    public function test_s25_monetary_overflow_and_max_boundaries(): void
    {
        $maxPolicy = MinorMoney::MAX_POLICY_MINOR;
        $maxTotal = MinorMoney::MAX_TOTAL_MINOR;

        // Maximum supported values succeed cleanly.
        $this->assertSame($maxTotal, MinorMoney::add('999999999999999999999998', '1'));
        $this->assertSame($maxTotal, MinorMoney::multiplyQuantity($maxTotal, 1));
        $this->assertSame('18014398509481982', MinorMoney::add($maxPolicy, $maxPolicy));
        $this->assertSame('180143985094819820', MinorMoney::multiplyQuantity($maxPolicy, 20));
        // 50 distinct bag items × 20 max qty × MAX_POLICY_MINOR fits comfortably inside numeric(24,0).
        $this->assertSame('9007199254740991000', MinorMoney::multiplyQuantity('180143985094819820', 50));

        // Maximum policy settings and max line subtotal in calculator remain exact.
        $maxPolicyConfig = $this->defaultPolicy([
            'cod_max_payable_exclusive_minor' => $maxPolicy,
            'cod_fee_minor' => $maxPolicy,
            'standard_delivery_fee_minor' => $maxPolicy,
            'express_delivery_fee_minor' => $maxPolicy,
            'free_standard_delivery_threshold_minor' => $maxPolicy,
        ]);
        $calc = CheckoutCalculator::withDefaults();
        $now = new DateTimeImmutable('2027-01-02T20:00:00Z', new DateTimeZone('UTC'));
        $maxBag = $calc->calculate($maxPolicyConfig, '180143985094819820', '0', 'express', 'cod', $now);
        $this->assertSame('198158383604301802', $maxBag['total_minor']);
        $this->assertFalse($maxBag['cod_eligibility']['available']);

        // Multiplication overflow.
        foreach ([
            static fn () => MinorMoney::multiplyQuantity($maxTotal, 2),
            static fn () => MinorMoney::multiplyQuantity('500000000000000000000000', 2),
            static fn () => MinorMoney::multiplyQuantity($maxPolicy, 2, $maxPolicy),
        ] as $overflowOp) {
            try {
                $overflowOp();
                $this->fail('Expected multiplication overflow.');
            } catch (InvalidArgumentException) {
                $this->addToAssertionCount(1);
            }
        }

        // Aggregate overflow.
        foreach ([
            static fn () => MinorMoney::add($maxTotal, '1'),
            static fn () => MinorMoney::add($maxPolicy, '1', $maxPolicy),
            static fn () => MinorMoney::add('500000000000000000000000', '500000000000000000000000'),
        ] as $overflowOp) {
            try {
                $overflowOp();
                $this->fail('Expected aggregate overflow.');
            } catch (InvalidArgumentException) {
                $this->addToAssertionCount(1);
            }
        }

        // Calculator accepts exact MAX_TOTAL_MINOR when extra charges are zero, rejects when delivery/COD overflows.
        $zeroFees = $this->defaultPolicy([
            'standard_delivery_fee_minor' => '0',
            'free_standard_delivery_threshold_minor' => '0',
            'cod_fee_minor' => '0',
        ]);
        $exactMax = $calc->calculate($zeroFees, $maxTotal, '0', 'standard', 'cod', $now);
        $this->assertSame($maxTotal, $exactMax['total_minor']);
        $this->assertFalse($exactMax['cod_eligibility']['available']);

        $paidStd = $this->defaultPolicy(['free_standard_delivery_enabled' => false, 'free_standard_delivery_threshold_minor' => null]);
        try {
            $calc->calculate($paidStd, $maxTotal, '0', 'standard', 'cod', $now);
            $this->fail('Expected overflow when delivery charge pushes MAX_TOTAL_MINOR over 24 digits.');
        } catch (InvalidArgumentException) {
            $this->addToAssertionCount(1);
        }

        $onePaisaCodFee = $this->defaultPolicy([
            'standard_delivery_fee_minor' => '0',
            'free_standard_delivery_threshold_minor' => '0',
            'cod_fee_minor' => '1',
        ]);
        try {
            $calc->calculate($onePaisaCodFee, $maxTotal, '0', 'standard', 'cod', $now);
            $this->fail('Expected overflow when COD fee pushes MAX_TOTAL_MINOR over 24 digits.');
        } catch (InvalidArgumentException) {
            $this->addToAssertionCount(1);
        }
    }

    public function test_s28_free_delivery_after_discounts_and_alternative_thresholds(): void
    {
        $calc = CheckoutCalculator::withDefaults();
        $default = $this->defaultPolicy();
        $now = new DateTimeImmutable('2027-01-02T20:00:00Z', new DateTimeZone('UTC'));

        $cases = [
            // [subtotal, discount, expectedAfterDiscount, expectedStdFee, expectedFree, expectedStdTotal]
            ['210000', '10200', '199800', '9900', false, '209700'],
            ['210000', '10100', '199900', '0', true, '199900'],
            ['210000', '10000', '200000', '0', true, '200000'],
        ];
        foreach ($cases as [$subtotal, $discount, $after, $stdFee, $free, $stdTotal]) {
            $std = $calc->calculate($default, $subtotal, $discount, 'standard', 'cod', $now);
            $this->assertSame($after, $std['merchandise_after_discount_minor']);
            $this->assertSame($stdFee, $std['delivery_charge_minor']);
            $this->assertSame($free, $std['free_delivery_applied']);
            $this->assertSame($stdTotal, $std['total_minor']);

            // Express delivery remains chargeable in every case.
            $exp = $calc->calculate($default, $subtotal, $discount, 'express', 'cod', $now);
            $this->assertSame('19900', $exp['delivery_charge_minor']);
            $this->assertFalse($exp['free_delivery_applied']);

            // deliveryOptions() agrees with calculate().
            $opts = $calc->deliveryOptions($default, $subtotal, $discount, $now);
            $this->assertSame($stdFee, $opts[0]['charge']['amount_minor']);
            $this->assertSame($free, $opts[0]['free_delivery_applied']);
            $this->assertSame('19900', $opts[1]['charge']['amount_minor']);
            $this->assertFalse($opts[1]['free_delivery_applied']);
        }

        // COD fee never counts toward the free-standard-delivery merchandise threshold.
        $withCodFee = $this->defaultPolicy(['cod_fee_minor' => '5000']);
        $belowThresholdWithCod = $calc->calculate($withCodFee, '210000', '10200', 'standard', 'cod', $now);
        $this->assertSame('199800', $belowThresholdWithCod['merchandise_after_discount_minor']);
        $this->assertSame('9900', $belowThresholdWithCod['delivery_charge_minor']);
        $this->assertFalse($belowThresholdWithCod['free_delivery_applied']);
        $this->assertSame('5000', $belowThresholdWithCod['payment_fee_minor']);
        $this->assertSame('214700', $belowThresholdWithCod['total_minor']);

        // Alternative configurable thresholds: 0, ₹500, ₹3,000, and disabled.
        $zeroThreshold = $this->defaultPolicy(['free_standard_delivery_threshold_minor' => '0']);
        $this->assertTrue($calc->calculate($zeroThreshold, '100', '100', 'standard', 'cod', $now)['free_delivery_applied']);

        $fiveHundred = $this->defaultPolicy([
            'free_standard_delivery_threshold_minor' => '50000',
            'standard_delivery_fee_minor' => '7500',
        ]);
        $this->assertSame('7500', $calc->calculate($fiveHundred, '60000', '10001', 'standard', 'cod', $now)['delivery_charge_minor']);
        $this->assertSame('0', $calc->calculate($fiveHundred, '60000', '10000', 'standard', 'cod', $now)['delivery_charge_minor']);
        $this->assertSame('0', $calc->calculate($fiveHundred, '60000', '9999', 'standard', 'cod', $now)['delivery_charge_minor']);

        $threeThousand = $this->defaultPolicy([
            'free_standard_delivery_threshold_minor' => '300000',
            'standard_delivery_fee_minor' => '12000',
        ]);
        $this->assertSame('12000', $calc->calculate($threeThousand, '350000', '50001', 'standard', 'cod', $now)['delivery_charge_minor']);
        $this->assertSame('0', $calc->calculate($threeThousand, '350000', '50000', 'standard', 'cod', $now)['delivery_charge_minor']);
        $this->assertSame('0', $calc->calculate($threeThousand, '350000', '49999', 'standard', 'cod', $now)['delivery_charge_minor']);

        $disabledFree = $this->defaultPolicy([
            'free_standard_delivery_enabled' => false,
            'free_standard_delivery_threshold_minor' => null,
            'standard_delivery_fee_minor' => '12000',
        ]);
        $charged = $calc->calculate($disabledFree, '1000000', '0', 'standard', 'cod', $now);
        $this->assertSame('12000', $charged['delivery_charge_minor']);
        $this->assertFalse($charged['free_delivery_applied']);
    }

    public function test_s34_s37_cod_disabled_and_no_available_payment_method_matrix(): void
    {
        $calc = CheckoutCalculator::withDefaults();
        $now = new DateTimeImmutable('2027-01-02T20:00:00Z', new DateTimeZone('UTC'));

        // S34: Disabled COD rejects low-value orders and takes precedence over limit check.
        $codDisabled = $this->defaultPolicy(['cod_enabled' => false]);
        foreach (['100', '10000', '150000', '2000000', '2500000'] as $subtotal) {
            $opts = $calc->deliveryOptions($codDisabled, $subtotal, '0', $now);
            foreach ($opts as $opt) {
                $this->assertFalse($opt['payment_options'][0]['available']);
                $this->assertSame('cod_disabled', $opt['payment_options'][0]['reason_code']);
                $this->assertFalse($opt['payment_options'][1]['available']);
                $this->assertSame('online_payment_unavailable', $opt['payment_options'][1]['reason_code']);
            }
        }

        // Strict exclusive boundary with express delivery and COD fee.
        $default = $this->defaultPolicy();
        $this->assertTrue($calc->calculate($default, '1980099', '0', 'express', 'cod', $now)['cod_eligibility']['available']);
        $this->assertFalse($calc->calculate($default, '1980100', '0', 'express', 'cod', $now)['cod_eligibility']['available']);

        $withFee = $this->defaultPolicy(['cod_fee_minor' => '5000']);
        $this->assertTrue($calc->calculate($withFee, '1994999', '0', 'standard', 'cod', $now)['cod_eligibility']['available']);
        $this->assertFalse($calc->calculate($withFee, '1995000', '0', 'standard', 'cod', $now)['cod_eligibility']['available']);

        // Standard disabled while express pushes order to exact exclusive limit.
        $expressOnly = $this->defaultPolicy(['standard_delivery_enabled' => false]);
        $expressOpts = $calc->deliveryOptions($expressOnly, '1980100', '0', $now);
        $this->assertFalse($expressOpts[0]['available']);
        $this->assertSame([], $expressOpts[0]['payment_options']);
        $this->assertFalse($expressOpts[1]['payment_options'][0]['available']);
        $this->assertSame('cod_limit_exceeded', $expressOpts[1]['payment_options'][0]['reason_code']);
        $this->assertFalse($expressOpts[1]['payment_options'][1]['available']);

        // Alternative configurable COD limits: 1 paisa, ₹5,000, ₹1,00,000.
        foreach (['1', '500000', '10000000'] as $limit) {
            $policy = $this->defaultPolicy([
                'cod_max_payable_exclusive_minor' => $limit,
                'standard_delivery_fee_minor' => '0',
                'free_standard_delivery_threshold_minor' => '0',
            ]);
            $below = MinorMoney::subtract($limit, '1');
            $above = MinorMoney::add($limit, '1');
            $this->assertTrue($calc->calculate($policy, $below, '0', 'standard', 'cod', $now)['cod_eligibility']['available']);
            $this->assertFalse($calc->calculate($policy, $limit, '0', 'standard', 'cod', $now)['cod_eligibility']['available']);
            $this->assertFalse($calc->calculate($policy, $above, '0', 'standard', 'cod', $now)['cod_eligibility']['available']);
        }

        // Unavailable COD provider reports cod_provider_unavailable.
        $noCodCalc = new CheckoutCalculator(new PaymentProviderRegistry);
        $noCod = $noCodCalc->calculate($default, '150000', '0', 'standard', 'cod', $now);
        $this->assertFalse($noCod['cod_eligibility']['available']);
        $this->assertSame('cod_provider_unavailable', $noCod['cod_eligibility']['reason_code']);
        $this->assertFalse($noCod['online_eligibility']['available']);
        $this->assertSame('online_payment_unavailable', $noCod['online_eligibility']['reason_code']);
    }
}
