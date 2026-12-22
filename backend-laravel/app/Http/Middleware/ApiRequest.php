<?php

namespace App\Http\Middleware;

use Closure;
use Illuminate\Http\Request;
use Illuminate\Support\Str;
use Symfony\Component\HttpFoundation\Response;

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
            $response->headers->set('X-Request-ID', $id);
        }

        return $response;
    }
}
