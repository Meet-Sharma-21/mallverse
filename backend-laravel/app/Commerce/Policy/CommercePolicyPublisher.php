<?php

namespace App\Commerce\Policy;

use Illuminate\Database\Connection;
use Illuminate\Support\Str;
use InvalidArgumentException;
use Normalizer;
use RuntimeException;

/**
 * Restricted internal service for future authorized Admin Panel integration.
 * No public HTTP route or customer-runtime DB privilege may invoke this class.
 */
final readonly class CommercePolicyPublisher
{
    public function __construct(private CommercePolicyRepository $repository = new CommercePolicyRepository) {}

    /** @param array<string, mixed> $settings */
    public function publish(
        Connection $privilegedDb,
        array $settings,
        int $expectedCurrentVersion,
        string $actorType,
        string $actorRef,
        string $changeReason,
        ?string $rollbackOfVersionId = null,
    ): CommercePolicy {
        if ($expectedCurrentVersion < 1) {
            throw new InvalidArgumentException('Expected current policy version must be at least 1.');
        }
        $validated = CommercePolicy::validateSettings($settings);
        self::assertActor($actorType, $actorRef);
        $cleanReason = self::cleanReason($changeReason);
        $digestHex = CommercePolicy::digestForSettings($validated);
        if ($rollbackOfVersionId !== null && ! Str::isUuid($rollbackOfVersionId)) {
            throw new InvalidArgumentException('Invalid rollback version identifier.');
        }

        return $privilegedDb->transaction(function () use (
            $privilegedDb,
            $validated,
            $expectedCurrentVersion,
            $actorType,
            $actorRef,
            $cleanReason,
            $digestHex,
            $rollbackOfVersionId,
        ): CommercePolicy {
            $privilegedDb->statement("SET LOCAL lock_timeout = '3s'");
            $privilegedDb->statement("SET LOCAL statement_timeout = '10s'");
            self::assertPublisherPrivilege($privilegedDb);

            // Exclusive advisory lock waits for in-flight checkout previews/placements using shared lock.
            $privilegedDb->selectOne('SELECT pg_advisory_xact_lock(?, ?)', [
                CommercePolicy::ADVISORY_LOCK_KEY_1,
                CommercePolicy::ADVISORY_LOCK_KEY_2,
            ]);

            $active = $privilegedDb->selectOne(<<<'SQL'
                SELECT policy_version_id, policy_version
                FROM mallverse.commerce_policy_active
                WHERE singleton_id = 1
                FOR UPDATE
                SQL);
            if ($active === null) {
                throw new RuntimeException('Active commerce policy row is missing.');
            }
            $currentVersion = (int) $active->policy_version;
            if ($currentVersion !== $expectedCurrentVersion) {
                throw new PolicyConflictException('Commerce policy version changed concurrently. Refresh and retry.');
            }

            $newId = (string) Str::uuid();
            $newVersion = $currentVersion + 1;
            $privilegedDb->statement(<<<'SQL'
                INSERT INTO mallverse.commerce_policy_versions (
                    id, version, previous_version_id, rollback_of_version_id,
                    currency, cod_enabled, cod_max_payable_exclusive_minor, cod_fee_minor,
                    standard_delivery_enabled, standard_delivery_fee_minor,
                    free_standard_delivery_enabled, free_standard_delivery_threshold_minor,
                    express_delivery_enabled, express_delivery_fee_minor,
                    standard_delivery_min_days, standard_delivery_max_days,
                    express_delivery_min_days, express_delivery_max_days,
                    quote_validity_seconds, payment_reservation_seconds,
                    actor_type, actor_ref, change_reason, version_digest, created_at
                ) VALUES (
                    ?, ?, ?, ?,
                    ?, ?, ?::numeric(24,0), ?::numeric(24,0),
                    ?, ?::numeric(24,0),
                    ?, ?::numeric(24,0),
                    ?, ?::numeric(24,0),
                    ?, ?,
                    ?, ?,
                    ?, ?,
                    ?, ?, ?, decode(?, 'hex'), statement_timestamp()
                )
                SQL, [
                $newId,
                $newVersion,
                $active->policy_version_id,
                $rollbackOfVersionId,
                $validated['currency'],
                $validated['cod_enabled'],
                $validated['cod_max_payable_exclusive_minor'],
                $validated['cod_fee_minor'],
                $validated['standard_delivery_enabled'],
                $validated['standard_delivery_fee_minor'],
                $validated['free_standard_delivery_enabled'],
                $validated['free_standard_delivery_threshold_minor'],
                $validated['express_delivery_enabled'],
                $validated['express_delivery_fee_minor'],
                $validated['standard_delivery_min_days'],
                $validated['standard_delivery_max_days'],
                $validated['express_delivery_min_days'],
                $validated['express_delivery_max_days'],
                $validated['quote_validity_seconds'],
                $validated['payment_reservation_seconds'],
                $actorType,
                $actorRef,
                $cleanReason,
                $digestHex,
            ]);

            $privilegedDb->statement(<<<'SQL'
                UPDATE mallverse.commerce_policy_active
                SET policy_version_id = ?, policy_version = ?,
                    activated_at = statement_timestamp(),
                    activated_by_type = ?, activated_by_ref = ?
                WHERE singleton_id = 1
                SQL, [$newId, $newVersion, $actorType, $actorRef]);

            return $this->repository->active($privilegedDb);
        });
    }

    public function rollbackToVersion(
        Connection $privilegedDb,
        int $targetVersion,
        int $expectedCurrentVersion,
        string $actorType,
        string $actorRef,
        string $changeReason,
    ): CommercePolicy {
        self::assertActor($actorType, $actorRef);
        self::assertPublisherPrivilege($privilegedDb);
        $historical = $this->repository->findByVersion($privilegedDb, $targetVersion);
        if ($historical === null || ! $historical->hasValidIntegrity()) {
            throw new InvalidArgumentException('Target historical policy version was not found or failed integrity check.');
        }

        return $this->publish(
            $privilegedDb,
            $historical->settingsArray(),
            $expectedCurrentVersion,
            $actorType,
            $actorRef,
            $changeReason,
            $historical->id,
        );
    }

    private static function assertActor(string $actorType, string $actorRef): void
    {
        if ($actorType === 'system_bootstrap') {
            if (preg_match('/\Asystem:[a-z0-9_:-]{3,64}\z/', $actorRef) !== 1) {
                throw new InvalidArgumentException('Invalid system actor reference.');
            }

            return;
        }
        if ($actorType === 'admin_user') {
            if (preg_match('/\Aadmin:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\z/', $actorRef) !== 1) {
                throw new InvalidArgumentException('Invalid administrator actor reference.');
            }

            return;
        }
        throw new InvalidArgumentException('Unsupported policy actor type.');
    }

    private static function cleanReason(string $reason): string
    {
        if (preg_match('/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u', $reason) !== 0) {
            throw new InvalidArgumentException('Change reason contains invalid control characters.');
        }
        $normalized = Normalizer::normalize($reason, Normalizer::FORM_C);
        $clean = $normalized === false ? null : preg_replace('/\A\p{Zs}+|\p{Zs}+\z/u', '', $normalized);
        if ($clean === null || $clean === '' || mb_strlen($clean, 'UTF-8') > 300) {
            throw new InvalidArgumentException('Change reason must be 1 to 300 characters.');
        }

        return $clean;
    }

    private static function assertPublisherPrivilege(Connection $db): void
    {
        $allowed = (bool) $db->scalar(<<<'SQL'
            SELECT has_table_privilege(current_user, 'mallverse.commerce_policy_versions', 'INSERT')
                AND has_table_privilege(current_user, 'mallverse.commerce_policy_active', 'UPDATE')
            SQL);
        if (! $allowed) {
            throw new RuntimeException('Current database role is not authorized to publish commerce policies.');
        }
    }
}
