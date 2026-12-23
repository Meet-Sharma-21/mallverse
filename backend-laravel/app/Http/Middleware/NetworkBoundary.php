<?php

namespace App\Http\Middleware;

use App\Http\ApiProblem;
use Closure;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\IpUtils;
use Symfony\Component\HttpFoundation\Response;

final class NetworkBoundary
{
    public function handle(Request $request, Closure $next): Response
    {
        // Symfony stores trust globally. Never inherit it from another request or a cloud preset.
        Request::setTrustedProxies([], 0);
        Request::setTrustedHosts([]);
        if (in_array(config('app.env'), ['local', 'testing'], true) && ! config('customer.secure')) {
            return $next($request);
        }

        try {
            $error = $this->validate($request);
            $response = $error ?? $next($request);

            if ($request->is('api', 'api/*')) {
                $headers = $response->headers;
                $headers->set('Content-Security-Policy', "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
                $headers->set('X-Content-Type-Options', 'nosniff');
                $headers->set('Referrer-Policy', 'no-referrer');
                $headers->set('X-Frame-Options', 'DENY');
                $headers->set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
                $headers->remove('X-Powered-By');
                $headers->remove('Server');
                if (! headers_sent()) {
                    header_remove('X-Powered-By');
                }
                if ($error === null) {
                    $headers->set('Strict-Transport-Security', 'max-age='.config('network.hsts_seconds'));
                }
            }

            return $response;
        } finally {
            Request::setTrustedProxies([], 0);
            Request::setTrustedHosts([]);
        }
    }

    private function validate(Request $request): ?Response
    {
        $proxies = $this->proxies(config('network.proxies'));
        $age = config('network.hsts_seconds');
        $url = config('app.url');
        if ($proxies === null || config('customer.secure') !== true
            || ! is_string($age) || ! preg_match('/\A(?:0|[1-9][0-9]{0,7})\z/', $age) || (int) $age > 31536000
            || ! is_string($url) || ! preg_match('~\Ahttps://([a-z0-9.-]+\.[a-z]{2,63})(?::([1-9][0-9]{0,4}))?/?\z~i', $url, $parts)
            || ! filter_var($parts[1], FILTER_VALIDATE_DOMAIN, FILTER_FLAG_HOSTNAME) || (int) ($parts[2] ?? 443) > 65535) {
            return ApiProblem::response($request, 503, 'service_not_ready', 'Service Unavailable');
        }

        // Check the raw authority first. Symfony's getHost() trims whitespace and strips ports.
        $host = strtolower($parts[1]);
        $port = $parts[2] ?? '443';
        $authorities = $port === '443' ? [$host, $host.':443'] : [$host.':'.$port];
        $values = $request->headers->all('host');
        if (count($values) !== 1 || ! is_string($values[0]) || ! in_array(strtolower($values[0]), $authorities, true)) {
            return ApiProblem::response($request, 400, 'host_denied', 'Bad Request');
        }
        Request::setTrustedHosts(['^'.preg_quote($host).'$']);
        Request::setTrustedProxies($proxies, Request::HEADER_X_FORWARDED_FOR | Request::HEADER_X_FORWARDED_PROTO);

        // One sanitizing edge must replace both values. Never select a hop from a client-supplied chain.
        if ($request->isFromTrustedProxy()) {
            $proto = $request->headers->all('X-Forwarded-Proto');
            $clients = $request->headers->all('X-Forwarded-For');
            if (! in_array($proto, [['https'], ['http']], true)
                || count($clients) !== 1 || ! $this->validAddress($clients[0])
                || IpUtils::checkIp($clients[0], $proxies)
                || $request->headers->has('Forwarded') || $request->headers->has('X-Forwarded-Host')
                || $request->headers->has('X-Forwarded-Port') || $request->headers->has('X-Forwarded-Prefix')) {
                return ApiProblem::response($request, 400, 'invalid_forwarding', 'Bad Request');
            }
            $request->headers->set('X-Forwarded-For', inet_ntop(inet_pton($clients[0])));
        }

        if (! $request->isSecure()) {
            return ApiProblem::response($request, 403, 'https_required', 'Forbidden');
        }

        return null;
    }

    private function validAddress(?string $ip): bool
    {
        if (! filter_var($ip, FILTER_VALIDATE_IP)) {
            return false;
        }
        // Require native addresses, including for IPv4 clients on a dual-stack edge.
        $canonical = inet_ntop(inet_pton($ip));

        return ! in_array($canonical, ['0.0.0.0', '::'], true) && ! str_starts_with($canonical, '::ffff:');
    }

    /** @return list<string>|null Invalid input rejects the entire configuration. */
    private function proxies(mixed $raw): ?array
    {
        if ($raw === '') {
            return [];
        }
        if (! is_string($raw)) {
            return null;
        }

        $entries = array_map('trim', explode(',', $raw));
        foreach ($entries as $entry) {
            [$ip, $prefix] = array_pad(explode('/', $entry, 2), 2, null);
            if (! $this->validAddress($ip)) {
                return null;
            }
            if ($prefix !== null) {
                $bits = str_contains($ip, ':') ? 128 : 32;
                $min = $bits === 128 ? 64 : 24;
                if (! preg_match('/\A[1-9][0-9]{0,2}\z/', $prefix) || (int) $prefix < $min || (int) $prefix > $bits) {
                    return null;
                }
                // Reject host bits instead of silently widening a single address to a network.
                $binary = inet_pton($ip);
                for ($bit = (int) $prefix; $bit < $bits; $bit++) {
                    if (ord($binary[intdiv($bit, 8)]) & (128 >> ($bit % 8))) {
                        return null;
                    }
                }
            }
        }

        return $entries;
    }
}
