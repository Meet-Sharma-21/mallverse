<?php

namespace App\Commerce\Policy;

use App\Customer\AuthProblem;
use Illuminate\Database\Connection;
use Throwable;

final readonly class CommercePolicyRepository
{
    public function active(Connection $db): CommercePolicy
    {
        try {
            $row = $db->selectOne(<<<'SQL'
                SELECT v.id, v.version, v.previous_version_id, v.rollback_of_version_id,
                       v.currency, v.cod_enabled, v.cod_max_payable_exclusive_minor::text AS cod_max_payable_exclusive_minor,
                       v.cod_fee_minor::text AS cod_fee_minor,
                       v.standard_delivery_enabled, v.standard_delivery_fee_minor::text AS standard_delivery_fee_minor,
                       v.free_standard_delivery_enabled,
                       v.free_standard_delivery_threshold_minor::text AS free_standard_delivery_threshold_minor,
                       v.express_delivery_enabled, v.express_delivery_fee_minor::text AS express_delivery_fee_minor,
                       v.standard_delivery_min_days, v.standard_delivery_max_days,
                       v.express_delivery_min_days, v.express_delivery_max_days,
                       v.quote_validity_seconds, v.payment_reservation_seconds,
                       v.actor_type, v.actor_ref, v.change_reason,
                       encode(v.version_digest, 'hex') AS version_digest,
                       v.created_at
                FROM mallverse.commerce_policy_active a
                JOIN mallverse.commerce_policy_versions v
                    ON v.id = a.policy_version_id AND v.version = a.policy_version
                WHERE a.singleton_id = 1
                SQL);
        } catch (Throwable) {
            throw new AuthProblem(503, 'service_not_ready', 'Checkout policy service is not ready.');
        }

        if ($row === null) {
            throw new AuthProblem(503, 'service_not_ready', 'Checkout policy is currently unavailable.');
        }

        $policy = CommercePolicy::fromRow($row);
        if (! $policy->hasValidIntegrity()) {
            throw new AuthProblem(503, 'service_not_ready', 'Checkout policy configuration is invalid.');
        }

        return $policy;
    }

    public function findByVersion(Connection $db, int $version): ?CommercePolicy
    {
        if ($version < 1) {
            return null;
        }
        $row = $db->selectOne(<<<'SQL'
            SELECT v.id, v.version, v.previous_version_id, v.rollback_of_version_id,
                   v.currency, v.cod_enabled, v.cod_max_payable_exclusive_minor::text AS cod_max_payable_exclusive_minor,
                   v.cod_fee_minor::text AS cod_fee_minor,
                   v.standard_delivery_enabled, v.standard_delivery_fee_minor::text AS standard_delivery_fee_minor,
                   v.free_standard_delivery_enabled,
                   v.free_standard_delivery_threshold_minor::text AS free_standard_delivery_threshold_minor,
                   v.express_delivery_enabled, v.express_delivery_fee_minor::text AS express_delivery_fee_minor,
                   v.standard_delivery_min_days, v.standard_delivery_max_days,
                   v.express_delivery_min_days, v.express_delivery_max_days,
                   v.quote_validity_seconds, v.payment_reservation_seconds,
                   v.actor_type, v.actor_ref, v.change_reason,
                   encode(v.version_digest, 'hex') AS version_digest,
                   v.created_at
            FROM mallverse.commerce_policy_versions v
            WHERE v.version = ?
            SQL, [$version]);

        return $row === null ? null : CommercePolicy::fromRow($row);
    }

    /** @return list<CommercePolicy> */
    public function listVersions(Connection $db, int $limit = 20): array
    {
        $bounded = max(1, min(100, $limit));
        $rows = $db->select(<<<'SQL'
            SELECT v.id, v.version, v.previous_version_id, v.rollback_of_version_id,
                   v.currency, v.cod_enabled, v.cod_max_payable_exclusive_minor::text AS cod_max_payable_exclusive_minor,
                   v.cod_fee_minor::text AS cod_fee_minor,
                   v.standard_delivery_enabled, v.standard_delivery_fee_minor::text AS standard_delivery_fee_minor,
                   v.free_standard_delivery_enabled,
                   v.free_standard_delivery_threshold_minor::text AS free_standard_delivery_threshold_minor,
                   v.express_delivery_enabled, v.express_delivery_fee_minor::text AS express_delivery_fee_minor,
                   v.standard_delivery_min_days, v.standard_delivery_max_days,
                   v.express_delivery_min_days, v.express_delivery_max_days,
                   v.quote_validity_seconds, v.payment_reservation_seconds,
                   v.actor_type, v.actor_ref, v.change_reason,
                   encode(v.version_digest, 'hex') AS version_digest,
                   v.created_at
            FROM mallverse.commerce_policy_versions v
            ORDER BY v.version DESC
            LIMIT ?
            SQL, [$bounded]);

        return array_map(CommercePolicy::fromRow(...), $rows);
    }
}
