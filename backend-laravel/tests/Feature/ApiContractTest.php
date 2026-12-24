<?php

namespace Tests\Feature;

use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Route;
use Illuminate\Testing\TestResponse;
use PDOException;
use PHPUnit\Framework\Attributes\DataProvider;
use RuntimeException;
use Tests\TestCase;

final class ApiContractTest extends TestCase
{
    private function requestId(TestResponse $response): string
    {
        $id = $response->headers->get('X-Request-ID');
        $this->assertMatchesRegularExpression('/^[a-f0-9]{12}4[a-f0-9]{3}[89ab][a-f0-9]{15}$/D', $id);

        return $id;
    }

    private function assertProblem(TestResponse $response, int $status, string $code, string $title): void
    {
        $response->assertStatus($status)
            ->assertHeader('Content-Type', 'application/problem+json')
            ->assertExactJson([
                'type' => "urn:mallverse:problem:$code",
                'title' => $title,
                'status' => $status,
                'code' => $code,
                'request_id' => $this->requestId($response),
            ]);
    }

    public function test_live_works_with_disconnected_database_and_replaces_all_client_ids(): void
    {
        DB::disconnect();
        DB::shouldReceive('connection', 'selectOne')->never();
        $first = $this->get('/api/v1/health/live', ['X-Request-ID' => 'untrusted']);
        $first->assertOk()->assertHeader('Content-Type', 'application/json')->assertExactJson(['status' => 'live']);
        $id = $this->requestId($first);
        $second = $this->get('/api/v1/health/live', ['X-Request-ID' => $id]);
        $second->assertOk()->assertExactJson(['status' => 'live']);
        $this->assertNotSame($id, $this->requestId($second));
    }

    public function test_readiness_checks_real_postgres_schema_with_empty_catalogue(): void
    {
        $response = $this->get('/api/v1/health/ready');
        $response->assertOk()->assertHeader('Content-Type', 'application/json')->assertExactJson(['status' => 'ready']);
        $this->requestId($response);
    }

    public function test_database_failure_is_sanitized_and_liveness_survives(): void
    {
        DB::disconnect();
        DB::shouldReceive('selectOne')->once()->andThrow(new PDOException('private driver detail'));
        $response = $this->get('/api/v1/health/ready', ['X-Request-ID' => 'forged']);
        $this->assertProblem($response, 503, 'service_not_ready', 'Catalogue service is not ready.');
        $this->get('/api/v1/health/live')->assertOk();
    }

    public static function mismatches(): array
    {
        return [
            'database' => ['database', 'other'],
            'role' => ['username', 'other'],
            'marker' => ['version_present', false],
            'missing or unreadable table' => ['readable', 8],
        ];
    }

    #[DataProvider('mismatches')]
    public function test_incomplete_schema_or_wrong_identity_fails_readiness(string $field, mixed $value): void
    {
        $row = (object) [
            'database' => 'mallverse_laravel_test', 'username' => 'mallverse_laravel_test_app',
            'version_present' => true, 'readable' => 9,
        ];
        $row->$field = $value;
        DB::disconnect();
        DB::shouldReceive('selectOne')->once()->andReturn($row);
        $this->assertProblem($this->get('/api/v1/health/ready'), 503, 'service_not_ready', 'Catalogue service is not ready.');
    }

    public function test_missing_route_returns_problem_even_for_html_clients(): void
    {
        $this->assertProblem($this->get('/api/v1/missing', ['Accept' => 'text/html']), 404, 'http_404', 'Not Found');
    }

    public function test_only_get_is_supported_even_with_implicit_framework_methods(): void
    {
        foreach (['POST', 'OPTIONS', 'PATCH', 'HEAD'] as $method) {
            $response = $this->call($method, '/api/v1/health/ready');
            $response->assertStatus(405)->assertHeader('Allow', 'GET');
            if ($method === 'HEAD') {
                $this->requestId($response);
            } else {
                $this->assertProblem($response, 405, 'http_405', 'Method Not Allowed');
            }
        }
    }

    public function test_validation_returns_safe_problem_without_redirect(): void
    {
        Route::post('/api/v1/test-validation', fn (Request $request) => $request->validate(['quantity' => 'integer']));
        $response = $this->post('/api/v1/test-validation', ['quantity' => 'private value']);
        $this->assertProblem($response, 422, 'invalid_request', 'Unprocessable Content');
    }

    public function test_internal_errors_are_redacted_even_in_debug_mode(): void
    {
        config(['app.debug' => true]);
        Log::shouldReceive('error')->once()->with('request_failed', \Mockery::on(
            fn (array $context) => $context === [
                'request_id' => request()->attributes->get('request_id'),
                'error_type' => RuntimeException::class,
            ]
        ));
        Route::get('/api/v1/test-error', fn () => throw new RuntimeException('private detail'));
        $this->assertProblem($this->get('/api/v1/test-error'), 500, 'internal_error', 'Internal Server Error');
    }
}
