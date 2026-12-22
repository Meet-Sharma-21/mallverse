<?php

namespace Tests;

use Illuminate\Foundation\Application;
use Illuminate\Foundation\Testing\TestCase as BaseTestCase;
use RuntimeException;
use Throwable;

abstract class TestCase extends BaseTestCase
{
    // Laravel creates the application before running parallel callbacks or test traits.
    final public function createApplication(): Application
    {
        $app = parent::createApplication();
        $this->verifyTestEnvironment($app);

        return $app;
    }

    final protected function verifyTestEnvironment(Application $app): void
    {
        $config = $app['config'];
        $connection = $config['database.connections.pgsql'];
        if (! $app->environment('testing') || $app->configurationIsCached()
            || $config['database.default'] !== 'pgsql' || $connection['driver'] !== 'pgsql'
            || $connection['database'] !== 'mallverse_laravel_test'
            || $connection['username'] !== 'mallverse_laravel_test_app'
            || $connection['host'] !== '127.0.0.1' || (string) $connection['port'] !== '55432'
            || ! empty($connection['url']) || isset($connection['read']) || isset($connection['write'])
            || $config['cache.default'] !== 'array' || $config['session.driver'] !== 'array'
            || $config['mail.default'] !== 'array' || $config['queue.default'] !== 'sync') {
            throw new RuntimeException('Unsafe Laravel testing configuration.');
        }

        try {
            $identity = $app['db']->selectOne(
                'SELECT current_database() AS database, current_user AS username, session_user AS login'
            );
        } catch (Throwable) {
            throw new RuntimeException('Cannot verify the PostgreSQL test connection.');
        }

        if ($identity->database !== 'mallverse_laravel_test'
            || $identity->username !== 'mallverse_laravel_test_app'
            || $identity->login !== 'mallverse_laravel_test_app') {
            throw new RuntimeException('Unexpected PostgreSQL test identity.');
        }
    }
}
