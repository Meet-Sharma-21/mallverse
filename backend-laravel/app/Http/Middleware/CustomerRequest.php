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
        if ($request->is('api/v1/account/*')) {
            return $this->account($request, $next);
        }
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

    private function account(Request $request, Closure $next): Response
    {
        $path = $request->decodedPath();
        $method = $request->getRealMethod();
        $allowed = match (true) {
            $path === 'api/v1/account/profile' => ['GET', 'PATCH'],
            $path === 'api/v1/account/addresses' => ['GET', 'POST'],
            (bool) preg_match('~\Aapi/v1/account/addresses/[^/]+/default\z~', $path) => ['PATCH'],
            (bool) preg_match('~\Aapi/v1/account/addresses/[^/]+\z~', $path) => ['PATCH', 'DELETE'],
            $path === 'api/v1/account/shopping' => ['GET'],
            $path === 'api/v1/account/shopping/bag/items' => ['POST'],
            (bool) preg_match('~\Aapi/v1/account/shopping/bag/items/[^/]+\z~', $path) => ['PATCH', 'DELETE'],
            $path === 'api/v1/account/shopping/wishlist/items' => ['POST'],
            (bool) preg_match('~\Aapi/v1/account/shopping/wishlist/items/[^/]+/move-to-bag\z~', $path) => ['POST'],
            (bool) preg_match('~\Aapi/v1/account/shopping/wishlist/items/[^/]+\z~', $path) => ['DELETE'],
            $path === 'api/v1/account/shopping/merge' => ['POST'],
            $path === 'api/v1/account/checkout/delivery-options' => ['POST'],
            $path === 'api/v1/account/checkout/preview' => ['POST'],
            $path === 'api/v1/account/orders' => ['GET', 'POST'],
            (bool) preg_match('~\Aapi/v1/account/orders/[^/]+/tracking\z~', $path) => ['GET'],
            (bool) preg_match('~\Aapi/v1/account/orders/[^/]+/cancel\z~', $path) => ['POST'],
            (bool) preg_match('~\Aapi/v1/account/orders/[^/]+\z~', $path) => ['GET'],
            default => [],
        };
        if ($allowed !== [] && ! in_array($method, $allowed, true)) {
            throw new MethodNotAllowedHttpException($allowed);
        }
        if (in_array($method, ['POST', 'PATCH', 'DELETE'], true)) {
            if (! $request->headers->has('Origin') || $request->headers->all('X-MallVerse-CSRF') !== ['1']) {
                throw new AuthProblem(403, 'csrf_failed');
            }
            if ($method === 'DELETE' || $allowed === ['PATCH']) {
                if ($request->getContent() !== '' || $request->headers->has('Transfer-Encoding')
                    || ! in_array($request->headers->get('Content-Length'), [null, '0'], true)) {
                    throw AuthProblem::invalid();
                }
            } else {
                $this->checkBody($request);
                if ((int) $request->header('Content-Length') !== strlen($request->getContent())) {
                    throw AuthProblem::invalid();
                }
            }
        }
        $request->headers->remove('X-HTTP-Method-Override');
        $request->query->remove('_method');
        $request->request->remove('_method');
        $request->setMethod($method);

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
