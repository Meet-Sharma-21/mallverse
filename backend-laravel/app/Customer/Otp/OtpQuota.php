<?php

namespace App\Customer\Otp;

use App\Customer\AuthLimiter;
use App\Customer\AuthProblem;

final class OtpQuota
{
    /** Rolling windows in seconds, event limit per bucket. */
    private const RULES = [
        'send-identity' => [900, 3],
        'send-address' => [3600, 10],
        'send-global' => [3600, 120],
        'verify-address' => [3600, 60],
        'failed-identity' => [1800, 10],
    ];

    public function send(string $identity, string $address): void
    {
        $this->update(['send-identity' => $identity, 'send-address' => $address, 'send-global' => 'global']);
    }

    public function submit(string $address): void
    {
        $this->update(['verify-address' => $address]);
    }

    public function checkFailures(string $identity): void
    {
        $this->update([], $identity);
    }

    public function fail(string $identity): void
    {
        $this->update(['failed-identity' => $identity]);
    }

    private function update(array $charges, ?string $checkFailures = null): void
    {
        $retry = 0;
        $store = new AuthLimiter(storage_path('app/private/otp-'.app()->environment()));
        $store->updateOtpCounters(function (?array $stored) use ($charges, $checkFailures, &$retry): ?array {
            $state = $stored ?? ['version' => 1, 'clock' => 0, 'buckets' => array_fill_keys(array_keys(self::RULES), [])];
            if (($state['version'] ?? null) !== 1 || ! is_int($state['clock'] ?? null)
                || $state['clock'] < 0 || array_keys($state['buckets'] ?? []) !== array_keys(self::RULES)) {
                throw AuthProblem::unavailable();
            }
            $now = max($state['clock'], time());
            foreach (self::RULES as $scope => [$window, $limit]) {
                $group = $state['buckets'][$scope];
                if (! is_array($group) || count($group) > 4096) {
                    throw AuthProblem::unavailable();
                }
                foreach ($group as $key => $events) {
                    if (($scope === 'send-global' ? $key !== 'global' : ! preg_match('/\A[0-9a-f]{64}\z/', (string) $key))
                        || ! is_array($events) || ! array_is_list($events) || $events === [] || count($events) > $limit) {
                        throw AuthProblem::unavailable();
                    }
                    $last = 0;
                    $active = [];
                    foreach ($events as $instant) {
                        if (! is_int($instant) || $instant < $last || $instant > $state['clock']) {
                            throw AuthProblem::unavailable();
                        }
                        $last = $instant;
                        if ($instant > $now - $window) {
                            $active[] = $instant;
                        }
                    }
                    if ($active === []) {
                        unset($group[$key]);
                    } else {
                        $group[$key] = $active;
                    }
                }
                $state['buckets'][$scope] = $group;
            }
            $state['clock'] = $now;
            foreach ($charges as $scope => $key) {
                $retry = max($retry, $this->retry($state, $scope, $key, $now));
                if (! isset($state['buckets'][$scope][$key]) && count($state['buckets'][$scope]) >= 4096) {
                    throw AuthProblem::unavailable();
                }
            }
            if ($retry !== 0) {
                throw AuthProblem::limited($retry);
            }
            foreach ($charges as $scope => $key) {
                $state['buckets'][$scope][$key][] = $now;
            }
            if ($checkFailures !== null) {
                $retry = $this->retry($state, 'failed-identity', $checkFailures, $now);
            }

            return $charges === [] ? null : $state;
        });
        if ($retry > 0) {
            throw AuthProblem::limited($retry);
        }
    }

    private function retry(array $state, string $scope, string $key, int $now): int
    {
        [$window, $limit] = self::RULES[$scope];
        $events = $state['buckets'][$scope][$key] ?? [];

        return count($events) >= $limit ? max(1, $events[0] + $window - $now) : 0;
    }
}
