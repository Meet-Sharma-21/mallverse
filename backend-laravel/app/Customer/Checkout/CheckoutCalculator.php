<?php

namespace App\Customer\Checkout;

use App\Commerce\MinorMoney;
use App\Commerce\Payments\PaymentProviderRegistry;
use App\Commerce\Policy\CommercePolicy;
use App\Customer\AuthProblem;
use DateInterval;
use DateTimeImmutable;
use DateTimeZone;

final readonly class CheckoutCalculator
{
    public const TIMEZONE = 'Asia/Kolkata';

    public function __construct(
        private PaymentProviderRegistry $payments = new PaymentProviderRegistry,
    ) {}

    public static function withDefaults(): self
    {
        return new self(PaymentProviderRegistry::defaults());
    }

    /** @return array{standard: array{min_date: string, max_date: string}, express: array{min_date: string, max_date: string}} */
    public static function deliveryEstimates(CommercePolicy $policy, DateTimeImmutable $nowUtc): array
    {
        $istToday = $nowUtc->setTimezone(new DateTimeZone(self::TIMEZONE))->setTime(0, 0, 0);

        return [
            'standard' => [
                'min_date' => $istToday->add(new DateInterval("P{$policy->standardDeliveryMinDays}D"))->format('Y-m-d'),
                'max_date' => $istToday->add(new DateInterval("P{$policy->standardDeliveryMaxDays}D"))->format('Y-m-d'),
            ],
            'express' => [
                'min_date' => $istToday->add(new DateInterval("P{$policy->expressDeliveryMinDays}D"))->format('Y-m-d'),
                'max_date' => $istToday->add(new DateInterval("P{$policy->expressDeliveryMaxDays}D"))->format('Y-m-d'),
            ],
        ];
    }

    /**
     * @return array{available: bool, method: string, fee_minor: string, reason_code: ?string, message: ?string}
     */
    public function evaluateCodEligibility(CommercePolicy $policy, string $codPayableTotalMinor): array
    {
        if (! $policy->codEnabled) {
            return [
                'available' => false,
                'method' => 'cod',
                'fee_minor' => $policy->codFeeMinor,
                'reason_code' => 'cod_disabled',
                'message' => 'Cash on Delivery is currently unavailable.',
            ];
        }
        if (! $this->payments->isMethodAvailable('cod')) {
            return [
                'available' => false,
                'method' => 'cod',
                'fee_minor' => $policy->codFeeMinor,
                'reason_code' => 'cod_provider_unavailable',
                'message' => 'Cash on Delivery is currently unavailable.',
            ];
        }
        // Mandatory strict exclusive rule: final payable total MUST be strictly LESS than configured limit.
        if (MinorMoney::compare($codPayableTotalMinor, $policy->codMaxPayableExclusiveMinor) >= 0) {
            $limitDisplay = MinorMoney::formatInrDisplay($policy->codMaxPayableExclusiveMinor);

            return [
                'available' => false,
                'method' => 'cod',
                'fee_minor' => $policy->codFeeMinor,
                'reason_code' => 'cod_limit_exceeded',
                'message' => "Cash on Delivery is available only for orders strictly below {$limitDisplay}.",
            ];
        }

        return [
            'available' => true,
            'method' => 'cod',
            'fee_minor' => $policy->codFeeMinor,
            'reason_code' => null,
            'message' => null,
        ];
    }

    /** @return array{available: bool, method: string, fee_minor: string, reason_code: ?string, message: ?string} */
    public function evaluateOnlineEligibility(): array
    {
        if (! $this->payments->isMethodAvailable('online_simulated')) {
            return [
                'available' => false,
                'method' => 'online_simulated',
                'fee_minor' => '0',
                'reason_code' => 'online_payment_unavailable',
                'message' => 'Online payments are not currently available.',
            ];
        }

        return [
            'available' => true,
            'method' => 'online_simulated',
            'fee_minor' => '0',
            'reason_code' => null,
            'message' => null,
        ];
    }

    /** @return array<string, mixed> */
    public function calculate(
        CommercePolicy $policy,
        string $subtotalMinor,
        string $discountMinor,
        string $deliveryMethod,
        ?string $paymentMethod,
        DateTimeImmutable $nowUtc,
    ): array {
        $subtotal = MinorMoney::normalize($subtotalMinor);
        $discount = MinorMoney::normalize($discountMinor);
        if (MinorMoney::compare($discount, $subtotal) > 0) {
            throw AuthProblem::invalid();
        }
        $merchandiseAfterDiscount = MinorMoney::subtract($subtotal, $discount);
        $estimates = self::deliveryEstimates($policy, $nowUtc);

        if ($deliveryMethod === 'standard') {
            if (! $policy->standardDeliveryEnabled) {
                throw new AuthProblem(422, 'delivery_unavailable', 'Standard delivery is currently unavailable.');
            }
            $qualifiesFree = $policy->freeStandardDeliveryEnabled
                && $policy->freeStandardDeliveryThresholdMinor !== null
                && MinorMoney::compare($merchandiseAfterDiscount, $policy->freeStandardDeliveryThresholdMinor) >= 0;
            $deliveryCharge = $qualifiesFree ? '0' : $policy->standardDeliveryFeeMinor;
            $freeDeliveryApplied = $qualifiesFree;
            $estimate = $estimates['standard'];
        } elseif ($deliveryMethod === 'express') {
            if (! $policy->expressDeliveryEnabled) {
                throw new AuthProblem(422, 'delivery_unavailable', 'Express delivery is currently unavailable.');
            }
            // Express delivery remains chargeable even above the standard free-delivery threshold.
            $deliveryCharge = $policy->expressDeliveryFeeMinor;
            $freeDeliveryApplied = false;
            $estimate = $estimates['express'];
        } else {
            throw new AuthProblem(422, 'delivery_unavailable', 'Selected delivery method is not available.');
        }

        $taxMinor = '0';
        $prePaymentTotal = MinorMoney::add($merchandiseAfterDiscount, $deliveryCharge);
        $codPayableTotal = MinorMoney::add($prePaymentTotal, $policy->codFeeMinor);
        $codEligibility = $this->evaluateCodEligibility($policy, $codPayableTotal);
        $onlineEligibility = $this->evaluateOnlineEligibility();

        $paymentFee = '0';
        $finalTotal = $prePaymentTotal;
        if ($paymentMethod === 'cod') {
            $paymentFee = $policy->codFeeMinor;
            $finalTotal = $codPayableTotal;
        } elseif ($paymentMethod === 'online_simulated') {
            $paymentFee = '0';
            $finalTotal = $prePaymentTotal;
        } elseif ($paymentMethod !== null) {
            throw new AuthProblem(422, 'payment_method_unavailable', 'Selected payment method is not currently available.');
        }

        return [
            'currency' => $policy->currency,
            'delivery_method' => $deliveryMethod,
            'payment_method' => $paymentMethod,
            'subtotal_minor' => $subtotal,
            'discount_minor' => $discount,
            'merchandise_after_discount_minor' => $merchandiseAfterDiscount,
            'delivery_charge_minor' => $deliveryCharge,
            'free_delivery_applied' => $freeDeliveryApplied,
            'payment_fee_minor' => $paymentFee,
            'tax_minor' => $taxMinor,
            'tax_inclusive' => true,
            'total_minor' => $finalTotal,
            'cod_payable_total_minor' => $codPayableTotal,
            'estimated_delivery_min' => $estimate['min_date'],
            'estimated_delivery_max' => $estimate['max_date'],
            'payment_options' => [
                $codEligibility,
                $onlineEligibility,
            ],
            'cod_eligibility' => $codEligibility,
            'online_eligibility' => $onlineEligibility,
        ];
    }

    /** @return list<array<string, mixed>> */
    public function deliveryOptions(
        CommercePolicy $policy,
        string $subtotalMinor,
        string $discountMinor,
        DateTimeImmutable $nowUtc,
    ): array {
        $estimates = self::deliveryEstimates($policy, $nowUtc);
        $options = [];
        foreach (['standard' => 'Standard Delivery', 'express' => 'Express Delivery'] as $method => $label) {
            $enabled = $method === 'standard' ? $policy->standardDeliveryEnabled : $policy->expressDeliveryEnabled;
            if (! $enabled) {
                $options[] = [
                    'method' => $method,
                    'label' => $label,
                    'enabled' => false,
                    'available' => false,
                    'charge' => null,
                    'free_delivery_applied' => false,
                    'estimated_min_date' => null,
                    'estimated_max_date' => null,
                    'reason_code' => 'delivery_method_disabled',
                    'message' => "{$label} is currently unavailable.",
                    'payment_options' => [],
                ];

                continue;
            }

            $calc = $this->calculate($policy, $subtotalMinor, $discountMinor, $method, null, $nowUtc);
            $options[] = [
                'method' => $method,
                'label' => $label,
                'enabled' => true,
                'available' => true,
                'charge' => MinorMoney::payload($calc['delivery_charge_minor'], $policy->currency),
                'free_delivery_applied' => $calc['free_delivery_applied'],
                'estimated_min_date' => $estimates[$method]['min_date'],
                'estimated_max_date' => $estimates[$method]['max_date'],
                'reason_code' => null,
                'message' => null,
                'payment_options' => array_map(
                    static fn (array $opt): array => [
                        'method' => $opt['method'],
                        'available' => $opt['available'],
                        'fee' => MinorMoney::payload($opt['fee_minor'], $policy->currency),
                        'payable_total' => $opt['method'] === 'cod'
                            ? MinorMoney::payload($calc['cod_payable_total_minor'], $policy->currency)
                            : MinorMoney::payload($calc['total_minor'], $policy->currency),
                        'reason_code' => $opt['reason_code'],
                        'message' => $opt['message'],
                    ],
                    $calc['payment_options'],
                ),
            ];
        }

        return $options;
    }
}
