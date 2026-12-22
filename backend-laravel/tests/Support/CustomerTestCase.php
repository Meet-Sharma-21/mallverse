<?php

namespace Tests\Support;

use App\Customer\AuthLimiter;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\File;
use Illuminate\Testing\TestResponse;
use Tests\TestCase;

abstract class CustomerTestCase extends TestCase
{
    protected const ROOT = '/api/v1/auth/';

    protected const HEADERS = ['Origin' => 'http://localhost:5173', 'X-MallVerse-CSRF' => '1'];

    protected const COOKIE = 'mallverse_session';

    protected string $directory;

    protected function setUp(): void
    {
        parent::setUp();
        // The base guard has verified both the configured target and the live PostgreSQL identity.
        $db = DB::connection();
        $db->beginTransaction();
        $this->beforeApplicationDestroyed(fn () => $db->rollBack(0));
        $this->directory = storage_path('framework/testing/customer-'.bin2hex(random_bytes(12)));
        $this->app->instance(AuthLimiter::class, new AuthLimiter($this->directory));
        $this->beforeApplicationDestroyed(fn () => File::deleteDirectory($this->directory));
    }

    protected function data(): array
    {
        return ['email' => 'fixture-'.bin2hex(random_bytes(8)).'@example.com', 'password' => bin2hex(random_bytes(15)).'X7!a'];
    }

    protected function problem(TestResponse $response, int $status, string $code): void
    {
        $id = $response->headers->get('X-Request-ID');
        $this->assertMatchesRegularExpression('/^[a-f0-9]{32}$/D', $id);
        $response->assertStatus($status)->assertHeader('Cache-Control', 'no-store')
            ->assertHeader('Content-Type', 'application/problem+json')
            ->assertJsonPath('request_id', $id)->assertJsonPath('code', $code)
            ->assertJsonPath('type', 'urn:mallverse:problem:'.$code)->assertJsonPath('status', $status);
    }
}
