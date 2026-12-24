<?php

namespace Tests\Feature;

use Illuminate\Contracts\Debug\ExceptionHandler;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Route;
use Mockery;
use Psr\Log\AbstractLogger;
use RuntimeException;
use Stringable;
use Symfony\Component\Process\Process;
use Tests\TestCase;

final class CliExceptionReporterTest extends TestCase
{
    public function test_exception_reporter_handles_missing_request_binding(): void
    {
        $freshApp = require base_path('bootstrap/app.php');
        $this->assertFalse($freshApp->bound('request'));

        $captured = [];
        $freshApp->instance('log', new class($captured) extends AbstractLogger
        {
            /** @param list<string> $captured */
            public function __construct(private array &$captured) {}

            public function log($level, string|Stringable $message, array $context = []): void
            {
                $this->captured[] = (string) $message;
            }
        });

        // Must skip the API request() guard and pass the original exception through to logging.
        $freshApp->make(ExceptionHandler::class)->report(new RuntimeException('synthetic_unbound_error'));
        $this->assertSame(['synthetic_unbound_error'], $captured);
    }

    public function test_cli_configuration_failure_surfaces_original_exception_without_request_binding(): void
    {
        $syntheticUrl = 'postgres://synthetic:secret@db.example.invalid:5432/app?sslmode=disable';
        $code = <<<'PHP'
            require 'vendor/autoload.php';
            $app = require 'bootstrap/app.php';
            $kernel = $app->make(Illuminate\Contracts\Console\Kernel::class);
            $output = new Symfony\Component\Console\Output\BufferedOutput();
            $status = $kernel->handle(new Symfony\Component\Console\Input\ArrayInput(['command' => 'list']), $output);
            echo "STATUS={$status}\n";
            echo $output->fetch();
            PHP;

        $process = new Process(
            [PHP_BINARY, '-r', $code],
            base_path(),
            [
                'APP_ENV' => 'production',
                'DB_CONNECTION' => 'pgsql',
                'DB_HOST' => 'db.example.invalid',
                'DB_URL' => $syntheticUrl,
                'LOG_CHANNEL' => 'null',
            ],
        );
        $process->setTimeout(10);
        $process->run();

        $combined = $process->getOutput()."\n".$process->getErrorOutput();
        $this->assertSame(0, $process->getExitCode(), $combined);
        $this->assertStringContainsString('STATUS=1', $combined);
        $this->assertStringContainsString('Invalid PostgreSQL TLS configuration.', $combined);
        $this->assertStringNotContainsString('BindingResolutionException', $combined);
        $this->assertStringNotContainsString('Target class [request] does not exist', $combined);
        $this->assertStringNotContainsString($syntheticUrl, $combined);
    }

    public function test_http_api_exception_reporting_stays_sanitized_with_request_id(): void
    {
        config(['app.debug' => true]);
        Log::shouldReceive('error')->once()->with('request_failed', Mockery::on(
            fn (array $context) => $context === [
                'request_id' => request()->attributes->get('request_id'),
                'error_type' => RuntimeException::class,
            ]
        ));
        Route::get('/api/v1/test-cli-reporter-api-error', fn () => throw new RuntimeException('private detail'));

        $response = $this->get('/api/v1/test-cli-reporter-api-error', ['X-Request-ID' => 'forged']);
        $id = $response->headers->get('X-Request-ID');
        $this->assertMatchesRegularExpression('/^[a-f0-9]{12}4[a-f0-9]{3}[89ab][a-f0-9]{15}$/D', (string) $id);
        $response->assertStatus(500)
            ->assertHeader('Content-Type', 'application/problem+json')
            ->assertExactJson([
                'type' => 'urn:mallverse:problem:internal_error',
                'title' => 'Internal Server Error',
                'status' => 500,
                'code' => 'internal_error',
                'request_id' => $id,
            ]);
    }
}
