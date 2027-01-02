<?php

namespace App\Commerce\Policy;

use App\Commerce\MinorMoney;
use InvalidArgumentException;

final readonly class CommercePolicy
{
    public const ADVISORY_LOCK_KEY_1 = 13805;

    public const ADVISORY_LOCK_KEY_2 = 1;

    public const SUPPORTED_CURRENCY = 'INR';

    public const MAX_DELIVERY_DAYS = 60;

    public const MIN_VALIDITY_SECONDS = 60;

    public const MAX_VALIDITY_SECONDS = 86400;

    public function __construct(
        public string $id,
        public int $version,
        public ?string $previousVersionId,
        public ?string $rollbackOfVersionId,
        public string $currency,
        public bool $codEnabled,
        public string $codMaxPayableExclusiveMinor,
        public string $codFeeMinor,
        public bool $standardDeliveryEnabled,
        public string $standardDeliveryFeeMinor,
        public bool $freeStandardDeliveryEnabled,
        public ?string $freeStandardDeliveryThresholdMinor,
        public bool $expressDeliveryEnabled,
        public string $expressDeliveryFeeMinor,
        public int $standardDeliveryMinDays,
        public int $standardDeliveryMaxDays,
        public int $expressDeliveryMinDays,
        public int $expressDeliveryMaxDays,
        public int $quoteValiditySeconds,
        public int $paymentReservationSeconds,
        public string $actorType,
        public string $actorRef,
        public string $changeReason,
        public string $versionDigestHex,
        public string $createdAt,
    ) {}

    /** @return array<string, mixed> */
    public static function validateSettings(array $input): array
    {
        $required = [
            'currency',
            'cod_enabled',
            'cod_max_payable_exclusive_minor',
            'cod_fee_minor',
            'standard_delivery_enabled',
            'standard_delivery_fee_minor',
            'free_standard_delivery_enabled',
            'free_standard_delivery_threshold_minor',
            'express_delivery_enabled',
            'express_delivery_fee_minor',
            'standard_delivery_min_days',
            'standard_delivery_max_days',
            'express_delivery_min_days',
            'express_delivery_max_days',
        ];
        $optional = ['quote_validity_seconds', 'payment_reservation_seconds'];
        $allowed = [...$required, ...$optional];
        if (array_diff(array_keys($input), $allowed) !== []) {
            throw new InvalidArgumentException('Unknown commerce policy field.');
        }
        foreach ($required as $key) {
            if (! array_key_exists($key, $input)) {
                throw new InvalidArgumentException("Missing commerce policy field: {$key}.");
            }
        }

        $currency = $input['currency'];
        if (! is_string($currency) || preg_match('/\A[A-Z]{3}\z/', $currency) !== 1) {
            throw new InvalidArgumentException('Invalid policy currency.');
        }

        foreach (['cod_enabled', 'standard_delivery_enabled', 'free_standard_delivery_enabled', 'express_delivery_enabled'] as $boolField) {
            if (! is_bool($input[$boolField])) {
                throw new InvalidArgumentException("Policy field {$boolField} must be boolean.");
            }
        }
        if (! $input['standard_delivery_enabled'] && ! $input['express_delivery_enabled']) {
            throw new InvalidArgumentException('At least one delivery method must be enabled.');
        }

        $codMax = MinorMoney::normalize($input['cod_max_payable_exclusive_minor'], MinorMoney::MAX_POLICY_MINOR);
        if (MinorMoney::compare($codMax, '0') <= 0) {
            throw new InvalidArgumentException('COD exclusive maximum must be strictly positive.');
        }
        $codFee = MinorMoney::normalize($input['cod_fee_minor'], MinorMoney::MAX_POLICY_MINOR);
        $stdFee = MinorMoney::normalize($input['standard_delivery_fee_minor'], MinorMoney::MAX_POLICY_MINOR);
        $expFee = MinorMoney::normalize($input['express_delivery_fee_minor'], MinorMoney::MAX_POLICY_MINOR);

        $freeEnabled = $input['free_standard_delivery_enabled'];
        $rawThreshold = $input['free_standard_delivery_threshold_minor'];
        if ($rawThreshold === null) {
            if ($freeEnabled) {
                throw new InvalidArgumentException('Free standard delivery threshold is required when enabled.');
            }
            $threshold = null;
        } else {
            $threshold = MinorMoney::normalize($rawThreshold, MinorMoney::MAX_POLICY_MINOR);
        }

        $stdMin = self::validateDays($input['standard_delivery_min_days'], 'standard_delivery_min_days');
        $stdMax = self::validateDays($input['standard_delivery_max_days'], 'standard_delivery_max_days');
        if ($stdMin > $stdMax) {
            throw new InvalidArgumentException('Standard delivery minimum days cannot exceed maximum days.');
        }
        $expMin = self::validateDays($input['express_delivery_min_days'], 'express_delivery_min_days');
        $expMax = self::validateDays($input['express_delivery_max_days'], 'express_delivery_max_days');
        if ($expMin > $expMax) {
            throw new InvalidArgumentException('Express delivery minimum days cannot exceed maximum days.');
        }

        $quoteValidity = self::validateSeconds($input['quote_validity_seconds'] ?? 900, 'quote_validity_seconds');
        $paymentReservation = self::validateSeconds($input['payment_reservation_seconds'] ?? 900, 'payment_reservation_seconds');

        return [
            'cod_enabled' => $input['cod_enabled'],
            'cod_fee_minor' => $codFee,
            'cod_max_payable_exclusive_minor' => $codMax,
            'currency' => $currency,
            'express_delivery_enabled' => $input['express_delivery_enabled'],
            'express_delivery_fee_minor' => $expFee,
            'express_delivery_max_days' => $expMax,
            'express_delivery_min_days' => $expMin,
            'free_standard_delivery_enabled' => $freeEnabled,
            'free_standard_delivery_threshold_minor' => $threshold,
            'payment_reservation_seconds' => $paymentReservation,
            'quote_validity_seconds' => $quoteValidity,
            'standard_delivery_enabled' => $input['standard_delivery_enabled'],
            'standard_delivery_fee_minor' => $stdFee,
            'standard_delivery_max_days' => $stdMax,
            'standard_delivery_min_days' => $stdMin,
        ];
    }

    /** @return array<string, mixed> */
    public function settingsArray(): array
    {
        $settings = [
            'cod_enabled' => $this->codEnabled,
            'cod_fee_minor' => $this->codFeeMinor,
            'cod_max_payable_exclusive_minor' => $this->codMaxPayableExclusiveMinor,
            'currency' => $this->currency,
            'express_delivery_enabled' => $this->expressDeliveryEnabled,
            'express_delivery_fee_minor' => $this->expressDeliveryFeeMinor,
            'express_delivery_max_days' => $this->expressDeliveryMaxDays,
            'express_delivery_min_days' => $this->expressDeliveryMinDays,
            'free_standard_delivery_enabled' => $this->freeStandardDeliveryEnabled,
            'free_standard_delivery_threshold_minor' => $this->freeStandardDeliveryThresholdMinor,
            'payment_reservation_seconds' => $this->paymentReservationSeconds,
            'quote_validity_seconds' => $this->quoteValiditySeconds,
            'standard_delivery_enabled' => $this->standardDeliveryEnabled,
            'standard_delivery_fee_minor' => $this->standardDeliveryFeeMinor,
            'standard_delivery_max_days' => $this->standardDeliveryMaxDays,
            'standard_delivery_min_days' => $this->standardDeliveryMinDays,
        ];
        ksort($settings, SORT_STRING);

        return $settings;
    }

    public static function digestForSettings(array $validatedSettings): string
    {
        $canonical = $validatedSettings;
        ksort($canonical, SORT_STRING);

        return hash('sha256', json_encode($canonical, JSON_THROW_ON_ERROR));
    }

    public function hasValidIntegrity(): bool
    {
        try {
            $validated = self::validateSettings($this->settingsArray());
            $expected = self::digestForSettings($validated);

            return hash_equals($expected, strtolower($this->versionDigestHex));
        } catch (InvalidArgumentException) {
            return false;
        }
    }

    /** Public customer-safe policy summary (excludes actor/audit metadata). */
    public function toPublicCheckoutSummary(): array
    {
        return [
            'version' => $this->version,
            'currency' => $this->currency,
            'cod_enabled' => $this->codEnabled,
            'cod_max_payable_exclusive' => MinorMoney::payload($this->codMaxPayableExclusiveMinor, $this->currency),
            'cod_fee' => MinorMoney::payload($this->codFeeMinor, $this->currency),
            'free_standard_delivery_enabled' => $this->freeStandardDeliveryEnabled,
            'free_standard_delivery_threshold' => $this->freeStandardDeliveryThresholdMinor === null
                ? null
                : MinorMoney::payload($this->freeStandardDeliveryThresholdMinor, $this->currency),
            'quote_validity_seconds' => $this->quoteValiditySeconds,
        ];
    }

    /** @return array<string, mixed> */
    public static function fromRow(object $row): self
    {
        $rawDigest = $row->version_digest;
        $digestHex = is_resource($rawDigest) ? bin2hex((string) stream_get_contents($rawDigest)) : (string) $rawDigest;
        if (strlen($digestHex) === 32) {
            $digestHex = bin2hex($digestHex);
        } elseif (str_starts_with($digestHex, '\\x')) {
            $digestHex = substr($digestHex, 2);
        }

        return new self(
            id: (string) $row->id,
            version: (int) $row->version,
            previousVersionId: $row->previous_version_id === null ? null : (string) $row->previous_version_id,
            rollbackOfVersionId: $row->rollback_of_version_id === null ? null : (string) $row->rollback_of_version_id,
            currency: (string) $row->currency,
            codEnabled: (bool) $row->cod_enabled,
            codMaxPayableExclusiveMinor: (string) $row->cod_max_payable_exclusive_minor,
            codFeeMinor: (string) $row->cod_fee_minor,
            standardDeliveryEnabled: (bool) $row->standard_delivery_enabled,
            standardDeliveryFeeMinor: (string) $row->standard_delivery_fee_minor,
            freeStandardDeliveryEnabled: (bool) $row->free_standard_delivery_enabled,
            freeStandardDeliveryThresholdMinor: $row->free_standard_delivery_threshold_minor === null
                ? null
                : (string) $row->free_standard_delivery_threshold_minor,
            expressDeliveryEnabled: (bool) $row->express_delivery_enabled,
            expressDeliveryFeeMinor: (string) $row->express_delivery_fee_minor,
            standardDeliveryMinDays: (int) $row->standard_delivery_min_days,
            standardDeliveryMaxDays: (int) $row->standard_delivery_max_days,
            expressDeliveryMinDays: (int) $row->express_delivery_min_days,
            expressDeliveryMaxDays: (int) $row->express_delivery_max_days,
            quoteValiditySeconds: (int) $row->quote_validity_seconds,
            paymentReservationSeconds: (int) $row->payment_reservation_seconds,
            actorType: (string) $row->actor_type,
            actorRef: (string) $row->actor_ref,
            changeReason: (string) $row->change_reason,
            versionDigestHex: strtolower($digestHex),
            createdAt: (string) $row->created_at,
        );
    }

    private static function validateDays(mixed $value, string $field): int
    {
        if (! is_int($value) || $value < 0 || $value > self::MAX_DELIVERY_DAYS) {
            throw new InvalidArgumentException("Policy field {$field} must be an integer between 0 and 60.");
        }

        return $value;
    }

    private static function validateSeconds(mixed $value, string $field): int
    {
        if (! is_int($value) || $value < self::MIN_VALIDITY_SECONDS || $value > self::MAX_VALIDITY_SECONDS) {
            throw new InvalidArgumentException("Policy field {$field} must be between 60 and 86400 seconds.");
        }

        return $value;
    }
}
