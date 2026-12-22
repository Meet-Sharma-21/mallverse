<?php

namespace Tests\Feature;

use Illuminate\Support\Facades\DB;
use Tests\TestCase;

class DatabaseSafetyTest extends TestCase
{
    public function test_database_environment_is_isolated(): void
    {
        $this->assertSame('testing', app()->environment());
        $this->assertSame('pgsql', config('database.default'));
        $this->assertSame(
            'mallverse_laravel_test',
            config('database.connections.pgsql.database')
        );
        $this->assertSame(
            'mallverse_laravel_test_app',
            config('database.connections.pgsql.username')
        );
        $this->assertEmpty(
            config('database.connections.pgsql.url')
        );

        $connection = DB::selectOne(
            'SELECT current_database() AS database,
                    current_user AS username'
        );

        $this->assertSame(
            'mallverse_laravel_test',
            $connection->database
        );
        $this->assertSame(
            'mallverse_laravel_test_app',
            $connection->username
        );

        $this->assertSame('array', config('cache.default'));
        $this->assertSame('array', config('session.driver'));
        $this->assertSame('array', config('mail.default'));
        $this->assertSame('sync', config('queue.default'));
    }
}
