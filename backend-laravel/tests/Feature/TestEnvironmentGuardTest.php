<?php

namespace Tests\Feature;

use Illuminate\Support\Facades\DB;
use PHPUnit\Framework\Attributes\DataProvider;
use RuntimeException;
use Tests\TestCase;

final class TestEnvironmentGuardTest extends TestCase
{
    public static function unsafeSettings(): array
    {
        return [
            ['database.default', 'sqlite'],
            ['database.connections.pgsql.database', 'mallverse_laravel_dev'],
            ['database.connections.pgsql.username', 'mallverse_laravel_test_migrator'],
            ['database.connections.pgsql.url', 'unexpected'],
            ['database.connections.pgsql.host', 'other'],
            ['cache.default', 'file'],
            ['session.driver', 'file'],
            ['mail.default', 'smtp'],
            ['queue.default', 'database'],
        ];
    }

    #[DataProvider('unsafeSettings')]
    public function test_unsafe_settings_stop_before_connection(string $key, string $value): void
    {
        DB::disconnect();
        DB::shouldReceive('selectOne')->never();
        config([$key => $value]);
        $this->expectException(RuntimeException::class);
        $this->expectExceptionMessage('Unsafe Laravel testing configuration.');
        $this->verifyTestEnvironment($this->app);
    }

    public function test_live_identity_must_also_match(): void
    {
        DB::disconnect();
        DB::shouldReceive('selectOne')->once()->andReturn((object) [
            'database' => 'mallverse_laravel_test',
            'username' => 'mallverse_laravel_test_app',
            'login' => 'other',
        ]);
        $this->expectException(RuntimeException::class);
        $this->expectExceptionMessage('Unexpected PostgreSQL test identity.');
        $this->verifyTestEnvironment($this->app);
    }
}
