<?php

namespace Tests\Feature;

use App\Customer\AuthLimiter;
use Illuminate\Support\Facades\Log;
use Symfony\Component\Process\Process;
use Tests\Support\CustomerTestCase;

final class AuthLimiterTest extends CustomerTestCase
{
    public function test_two_php_workers_share_counters_and_argon_slots(): void
    {
        $workers = [];
        try {
            foreach (['first', 'second'] as $name) {
                $worker = new Process([PHP_BINARY, base_path('tests/Support/limiter_worker.php'), basename($this->directory), $name],
                    env: ['APP_ENV' => 'testing']);
                $worker->start();
                $workers[] = $worker;
            }
            $deadline = microtime(true) + 6;
            while (! is_file($this->directory.'/first.ready') || ! is_file($this->directory.'/second.ready')) {
                if (microtime(true) >= $deadline) {
                    $this->fail('Isolated limiter workers did not start.');
                }
                usleep(10000);
            }
            $denied = $this->postJson(self::ROOT.'register', $this->data(), self::HEADERS);
            $this->problem($denied, 429, 'rate_limited');
            $denied->assertHeader('Retry-After', '2');
            touch($this->directory.'/release');
            $accepted = 0;
            foreach ($workers as $worker) {
                $this->assertSame(0, $worker->wait());
                $accepted += (int) $worker->getOutput();
            }
            $this->assertSame(5, $accepted);
            $response = $this->postJson(self::ROOT.'login', [
                'email' => 'CONCURRENT@example.com', 'password' => 'synthetic',
            ], self::HEADERS);
            $this->problem($response, 429, 'rate_limited');
            $response->assertHeader('Retry-After', '60');
            $this->assertFalse(str_contains(file_get_contents($this->directory.'/buckets.json'), 'example.com'));
        } finally {
            foreach ($workers as $worker) {
                if ($worker->isRunning()) {
                    $worker->stop(1);
                }
            }
        }
    }

    public function test_capacity_is_bounded_and_expired_entries_are_reclaimed(): void
    {
        app(AuthLimiter::class)->address('192.0.2.1');
        $file = $this->directory.'/buckets.json';
        $buckets = [];
        $expiry = now()->getTimestampMs() + 60000;
        for ($i = 0; $i < 4096; $i++) {
            $buckets[hash('sha256', (string) $i)] = [$expiry, 1];
        }
        file_put_contents($file, json_encode($buckets, JSON_THROW_ON_ERROR));
        $this->problem($this->postJson(self::ROOT.'login', [], self::HEADERS), 429, 'rate_limited');
        $this->assertCount(4096, json_decode(file_get_contents($file), true));
        $this->travel(61)->seconds();
        $this->postJson(self::ROOT.'register', [], self::HEADERS)->assertStatus(422);
        $this->assertCount(1, json_decode(file_get_contents($file), true));
    }

    public function test_corrupt_storage_fails_closed_without_disclosing_paths(): void
    {
        app(AuthLimiter::class)->address('192.0.2.1');
        file_put_contents($this->directory.'/buckets.json', '{');
        Log::shouldReceive('error')->once();
        $response = $this->postJson(self::ROOT.'register', $this->data(), self::HEADERS);
        $this->problem($response, 500, 'internal_error');
        $response->assertDontSee('buckets.json')->assertHeaderMissing('Set-Cookie');
        $this->get('/api/v1/health/live')->assertOk();
    }
}
