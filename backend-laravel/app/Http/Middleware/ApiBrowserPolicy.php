<?php

namespace App\Http\Middleware;

use App\Http\ApiProblem;
use Closure;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Route;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\HttpFoundation\ResponseHeaderBag;
use Symfony\Component\HttpKernel\Exception\MethodNotAllowedHttpException;

final class ApiBrowserPolicy
{
    public function handle(Request $request, Closure $next): Response
    {
        // Laravel implicitly handles HEAD, OPTIONS and method overrides on GET routes.
        if ($request->getRealMethod() !== 'GET' && $request->is('api/v1/health/*', 'api/v1/malls', 'api/v1/malls/*')) {
            foreach (Route::getRoutes()->getRoutesByMethod()['GET'] as $route) {
                if ($route->matches($request, includingMethod: false)) {
                    throw new MethodNotAllowedHttpException(['GET']);
                }
            }
        }

        if (! $request->is('api/v1/auth/*')) {
            return $next($request);
        }

        $origins = $request->headers->all('Origin');
        $origin = count($origins) === 1 && in_array($origins[0], config('cors.allowed_origins'), true)
            ? $origins[0] : null;

        if ($origins && $request->getRealMethod() === 'OPTIONS' && $request->headers->has('Access-Control-Request-Method')) {
            $response = $this->preflight($request, $origin);
            $response->headers->remove('Cache-Control');
        } else {
            $response = match (true) {
                config('customer.secure') && ! $request->isSecure() => ApiProblem::response($request, 403, 'https_required', 'Forbidden'),
                $origins && $origin === null => ApiProblem::response($request, 403, 'origin_denied', 'Forbidden'),
                default => $next($request),
            };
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

        if ($origins) {
            $response->headers->set('Access-Control-Allow-Credentials', 'true');
        }
        if ($origin !== null) {
            $response->headers->set('Access-Control-Allow-Origin', $origin);
        }
        if (! in_array('Origin', $response->getVary(), true)) {
            $response->setVary('Origin', false);
        }

        return $response;
    }

    private function preflight(Request $request, ?string $origin): Response
    {
        $methods = config('cors.allowed_methods');
        $headers = config('cors.allowed_headers');
        $failures = $origin === null ? ['origin'] : [];
        if (! in_array($request->header('Access-Control-Request-Method'), $methods, true)) {
            $failures[] = 'method';
        }
        $requested = $request->header('Access-Control-Request-Headers');
        if ($requested !== null) {
            $names = array_map('trim', explode(',', strtolower($requested)));
            if (array_diff($names, array_map('strtolower', $headers))) {
                $failures[] = 'headers';
            }
        }
        if ($request->headers->has('Access-Control-Request-Private-Network')) {
            $failures[] = 'private-network';
        }

        return response($failures ? 'Disallowed CORS '.implode(', ', $failures) : 'OK', $failures ? 400 : 200, [
            'Content-Type' => 'text/plain; charset=utf-8',
            'Vary' => 'Origin, Access-Control-Request-Method, Access-Control-Request-Headers, Access-Control-Request-Private-Network',
            'Access-Control-Allow-Methods' => implode(', ', $methods),
            'Access-Control-Allow-Headers' => implode(', ', $headers),
            'Access-Control-Max-Age' => config('cors.max_age'),
        ]);
    }
}
