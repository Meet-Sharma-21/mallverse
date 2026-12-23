<?php

use App\Http\ApiProblem;
use App\Http\Middleware\ApiBrowserPolicy;
use App\Http\Middleware\ApiRequest;
use App\Http\Middleware\CustomerRequest;
use App\Http\Middleware\NetworkBoundary;
use Illuminate\Foundation\Application;
use Illuminate\Foundation\Configuration\Exceptions;
use Illuminate\Foundation\Configuration\Middleware;
use Illuminate\Http\Middleware\HandleCors;
use Illuminate\Http\Middleware\TrustProxies;
use Illuminate\Support\Facades\Log;

return Application::configure(basePath: dirname(__DIR__))
    ->withRouting(
        api: __DIR__.'/../routes/api.php',
        web: __DIR__.'/../routes/web.php',
        commands: __DIR__.'/../routes/console.php',
        health: '/up',
    )
    ->withMiddleware(function (Middleware $middleware): void {
        $middleware->prepend([ApiRequest::class, NetworkBoundary::class, ApiBrowserPolicy::class, CustomerRequest::class]);
        $middleware->remove([HandleCors::class, TrustProxies::class]);
    })
    ->withExceptions(function (Exceptions $exceptions): void {
        $exceptions->render(ApiProblem::render(...));
        $exceptions->report(function (Throwable $error) {
            if (! request()->is('api', 'api/*')) {
                return null;
            }

            Log::error('request_failed', [
                'request_id' => request()->attributes->get('request_id'),
                'error_type' => $error::class,
            ]);

            return false;
        });
    })->create();
