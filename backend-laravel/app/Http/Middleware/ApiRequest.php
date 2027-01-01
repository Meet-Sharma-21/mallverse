<?php

namespace App\Http\Middleware;

use Closure;
use Illuminate\Http\Request;
use Illuminate\Support\Str;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\HttpFoundation\ResponseHeaderBag;

final class ApiRequest
{
    public function handle(Request $request, Closure $next): Response
    {
        if (! $request->is('api', 'api/*')) {
            return $next($request);
        }

        $id = str_replace('-', '', (string) Str::uuid());
        $request->attributes->set('request_id', $id);
        $request->headers->remove('X-Request-ID');

        $response = $next($request);
        // Starlette answers browser preflights outside its request-ID middleware.
        if (! $response->headers->has('Access-Control-Allow-Methods')) {
            if ($request->is('api/v1/auth/*', 'api/v1/account/*')) {
                $this->preventStorage($response);
            }
            $response->headers->set('X-Request-ID', $id);
        }

        return $response;
    }

    private function preventStorage(Response $response): void
    {
        $response->setVary('Origin', false);
        // Symfony otherwise appends "private" even to an explicit no-store directive.
        $headers = new class($response->headers->allPreserveCaseWithoutCookies()) extends ResponseHeaderBag
        {
            protected function computeCacheControlValue(): string
            {
                return 'no-store';
            }
        };
        foreach ($response->headers->getCookies() as $cookie) {
            $headers->setCookie($cookie);
        }
        $response->headers = $headers;
    }
}
