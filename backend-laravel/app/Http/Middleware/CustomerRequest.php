<?php

namespace App\Http\Middleware;

use App\Customer\AuthLimiter;
use App\Customer\AuthProblem;
use Closure;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\HttpKernel\Exception\MethodNotAllowedHttpException;

final class CustomerRequest
{
    public function handle(Request $request, Closure $next): Response
    {
        if (! $request->is('api/v1/auth/*')) {
            return $next($request);
        }

        $method = $request->getRealMethod();
        if ($method === 'POST') {
            if (! $request->headers->has('Origin') || $request->headers->all('X-MallVerse-CSRF') !== ['1']) {
                throw new AuthProblem(403, 'csrf_failed');
            }
            if ($request->is('api/v1/auth/register', 'api/v1/auth/login')) {
                $this->checkBody($request);
                app(AuthLimiter::class)->address($request->ip());
            } elseif ($request->is('api/v1/auth/otp/request', 'api/v1/auth/otp/verify')) {
                $this->checkBody($request);
                if ((int) $request->header('Content-Length') !== strlen($request->getContent())) {
                    throw AuthProblem::invalid();
                }
            }
        }

        // Ignore form and header method overrides. The public API uses the wire method.
        $allowed = match ($request->decodedPath()) {
            'api/v1/auth/me' => 'GET',
            'api/v1/auth/register', 'api/v1/auth/login', 'api/v1/auth/logout',
            'api/v1/auth/otp/request', 'api/v1/auth/otp/verify' => 'POST',
            default => null,
        };
        if ($allowed !== null && $method !== $allowed) {
            throw new MethodNotAllowedHttpException([$allowed]);
        }
        if ($method === 'POST') {
            $request->headers->remove('X-HTTP-Method-Override');
            $request->query->remove('_method');
            $request->request->remove('_method');
            $request->setMethod('POST');
        }

        return $next($request);
    }

    private function checkBody(Request $request): void
    {
        $type = explode(';', $request->header('Content-Type', ''), 2)[0];
        if (strtolower(trim($type)) !== 'application/json') {
            throw new AuthProblem(415, 'json_required');
        }
        $length = (string) $request->header('Content-Length', '');
        if (! ctype_digit($length) || $request->headers->has('Transfer-Encoding')) {
            throw new AuthProblem(411, 'length_required');
        }
        if (strlen($length) > 4 || (int) $length > 8192 || strlen($request->getContent()) > 8192) {
            throw new AuthProblem(413, 'request_too_large', 'Content Too Large');
        }
    }
}
