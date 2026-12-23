# HTTPS and network policy

MallVerse uses one browser origin. Serve `frontend/dist` as static files and route `/api/` exclusively to Laravel's `public/index.php`. Keep the repository, storage, environment files, logs, config cache and development-only assets outside the public tree. Keep SPA fallback away from API paths. Vite, its cookie translation and its target headers are local tools.

## Configuration

| Setting | Local and testing | All other environments |
| --- | --- | --- |
| `APP_ENV` | `local` or `testing` only on isolated systems | Set `production` explicitly. Never use a development environment to resolve a routing issue. |
| `APP_DEBUG` | Keep false unless diagnosing locally | Set false. The application also forces debug off. |
| `APP_URL` | Existing HTTP URL | Required canonical HTTPS DNS origin with at least two labels and an alphabetic final label. ASCII hostname, optional trailing slash, optional decimal port 1–65535 without leading zeros. No credentials, paths, IP literals, queries, fragments or wildcard. |
| `AUTH_ORIGINS` | Existing localhost and 127.0.0.1 origins | Set the exact browser origin in lowercase, omitting the trailing slash and default port. Empty or invalid entries grant no access. |
| `TRUSTED_PROXIES` | Ignored, direct peer only | Empty by default. Comma-separated native IPv4 or IPv6 edge addresses or aligned networks, IPv4 /24–32 and IPv6 /64–128. Prefer individual addresses. Reject unspecified and IPv4-mapped addresses, empty list elements, broad networks, host bits and wildcards. |
| `HSTS_MAX_AGE` | No application HSTS | Default 300 seconds. Use 0–31536000 in decimal without padding. Zero sends a withdrawal on valid HTTPS. |
| `SESSION_SECONDS` | Default 43200 | Existing range 300–86400 seconds. Expiry is absolute. |

Only configure a proxy range if the operator controls **every** address and enforces the same forwarding policy throughout. A synthetic example for tests is `APP_URL=https://shop.example.com` with `AUTH_ORIGINS=https://shop.example.com`. Obtain the actual hostname, TLS topology and peer addresses before deploying. Keep the private application key stable.

## Request path and TLS

1. The server must reject ambiguous Host or authority headers, unknown virtual hosts and duplicate or conflicting forwarding headers before PHP can merge or discard them. Restrict direct origin access to the intended web tier. Redirect only safe browser navigation to a fixed HTTPS origin. Reject plaintext API traffic at ingress without replaying a request body. Laravel cannot secure credentials already transmitted in cleartext.
2. For direct TLS, leave `TRUSTED_PROXIES` empty. PHP must get the actual socket peer as `REMOTE_ADDR` and a reliable TLS flag from the server. Never populate those values from arbitrary request headers.
3. For a terminating edge, allow only its verified last-hop addresses. Protect the private hop. The edge must validate the public authority, supply the canonical Host and **replace** inbound forwarding fields. Send exactly one lowercase `X-Forwarded-Proto` (`https` or `http`) and one bare, native `X-Forwarded-For` client IP outside the trusted set. Strip `Forwarded`, `X-Forwarded-Host`, `-Port`, `-Prefix` and unrelated client IP headers. Keep the real edge peer in `REMOTE_ADDR`. Consolidate multi-hop chains at a trusted gateway before PHP. Reject traffic if this contract cannot be guaranteed.
4. `ApiRequest` generates IDs. `NetworkBoundary` validates the raw Host before framework normalization, then applies [Symfony trust settings](https://symfony.com/doc/7.4/deployment/proxies.html) for the exact host and only the two required headers. Case is immaterial. Default HTTPS accepts an omitted port or explicit 443. Other ports must match exactly. Untrusted forwarding is ignored. The Laravel default proxy middleware is removed to avoid a second trust decision. Trust is cleared across requests. Use conventional PHP-FPM or equivalent isolated request handling. Revalidate static trust state before considering concurrent requests in a shared runtime.
5. Browser policy and customer checks run after transport validation. The limiter uses the validated client IP or the direct peer. Its storage and thresholds are unchanged. Use the verified exact Origin and `X-MallVerse-CSRF: 1` for every customer POST. See [authentication](AUTHENTICATION.md). Local Laravel uses `mallverse_session`, scoped per target by Vite. Production uses `__Host-mallverse_session` with Secure. Both use HttpOnly, SameSite=Lax, Path=/ and no Domain. Logout clears the same scope. Never log cookies, bodies, tokens, SQL bindings or secret configuration.
6. Probe the canonical HTTPS origin with matching SNI and Host using `/api/v1/health/live` and `/api/v1/health/ready`. Through a proxy, use its normal sanitizing path. For a platform limited to HTTP probes, arrange a private TLS-aware probe adapter or a separate restricted infrastructure check. There is no public HTTP probe exception.

A bad network configuration returns 503 `service_not_ready`. A missing or unapproved host returns 400 `host_denied`, invalid trusted forwarding returns 400 `invalid_forwarding`, and insecure transport returns 403 `https_required`. No redirects or cookies are issued. API failures use `application/problem+json` and matching generated request IDs. Browser preflights that reach the CORS handler retain their existing plain-text contract without IDs.

## Header ownership

| Header | Laravel production API | Web server serving the HTML document |
| --- | --- | --- |
| Strict-Transport-Security | `max-age=300` initially, only after successful host and HTTPS validation, including downstream errors | Same value on valid HTTPS, including edge-generated responses. Avoid any second value on API responses. |
| Content-Security-Policy | `default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'` | Candidate below, including SPA fallback documents |
| X-Content-Type-Options | `nosniff` | `nosniff`, also on correctly typed JS, CSS, WebP and GLB resources |
| Referrer-Policy | `no-referrer` | `strict-origin-when-cross-origin` |
| X-Frame-Options | `DENY` | `DENY` |
| Permissions-Policy | `camera=(), microphone=(), geolocation=()` | Same |

The API applies its policy to errors and preflights too. Keep local Vite and HMR free of these production controls. PHP and servers can add their own headers. Laravel removes application Server and X-Powered-By and attempts to remove the PHP SAPI banner before headers are sent. Set [`expose_php=Off`](https://www.php.net/manual/en/ini.core.php) and `display_errors=Off` in production. Suppress server/version banners and detailed error pages at every layer, including gateway errors. Check final responses over the public connection.

Disable proxy/CDN storage for `/api/`. Preserve catalogue `Vary: *`, epoch `Expires` and absent Cache-Control, plus auth `Cache-Control: no-store`, `Vary: Origin` and matching cookie fields. Preserve existing CORS preflight caching. Keep the application's short catalogue cache and fresh shopping revalidation intact.

### Frontend candidate

Apply this **HTTP response header** to the static HTML separately. The API policy has no effect on React documents. Start with `Content-Security-Policy-Report-Only` on staging, inspect violations in browser tools, then enforce after testing the actual host and assets. Keep violation reports free of credentials and URL query data.

```text
Content-Security-Policy: default-src 'none'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; script-src 'self'; style-src 'self'; worker-src 'self'; img-src 'self' data: blob:; connect-src 'self' blob:; font-src 'self'
```

- Deny unspecified sources, base substitutions, objects and framing. Forms, scripts, CSS, local fonts and the compiled lighting module worker use the same origin.
- WebP, GLB and API requests are local. The data favicon and object-URL images need image sources. Embedded texture decoding can fetch blob URLs. Keep blob access limited to images and connections. The worker has its own same-origin bundle.
- React's style properties and cinematic CSS variables work through DOM property updates. No inline scripts, inline stylesheet allowance, dynamic code evaluation, external hosts or wildcard sources are granted.
- Test all HTML routes, correct MIME types, worker paths, model decoding and CDN rewrites before enforcing. Keep premium-preview resources outside all public roots.

### Rollout and rollback

Supply settings before building the production configuration cache. Rebuild it in the release directory and recycle workers after any change. Never dump the cache or include it in public artifacts. Verify direct or forwarded HTTPS, invalid host rejection, anonymous identity, credentialed preflights, synthetic login/logout in isolation, catalogue headers and edge errors. Verify certificate renewal and HTTPS coverage before increasing [HSTS](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Strict-Transport-Security) beyond five minutes. No subdomain coverage or preload. To withdraw, serve `max-age=0` over valid HTTPS at every layer and retain HTTPS through the previous lifetime. Offline clients may still enforce it.

Restore the last compatible application, matching private configuration and edge rules together. Rebuild the release cache, recycle workers and repeat checks. For document policy problems revert to the tested policy or report-only on staging. Keep HTTPS and the host allowlist in force. Avoid switching production writes between independent databases.

## Focused local verification

Use the existing services, dependencies and guarded empty Laravel test database. Start in the repository root. The first two PHPUnit runs are read-only. The last two cookie cases use synthetic records inside guarded transactions that roll back. The timeout test uses a temporary loopback listener.

```sh
cd backend-laravel
export PATH="/opt/homebrew/opt/php@8.4/bin:$PATH"
ro='-c default_transaction_read_only=on -c statement_timeout=4000'
PGOPTIONS="$ro" vendor/bin/phpunit --do-not-cache-result \
  tests/Feature/{NetworkBoundaryTest,PostgresTimeoutTest,ApiContractTest,DatabaseSafetyTest,TestEnvironmentGuardTest,BrowserPolicyTest}.php
PGOPTIONS="$ro" vendor/bin/phpunit --do-not-cache-result \
  --filter 'test_(only_successful_catalogue_reads_allow_application_caching|origin_and_csrf_are_required_for_every_write|address_limit_is_shared_and_ignores_spoofed_forwarding_headers|trusted_edge_preserves_per_client_address_limits)$' tests/Feature/CatalogueTest.php tests/Feature/CustomerPolicyTest.php
vendor/bin/phpunit --do-not-cache-result \
  --filter 'test_(duplicate_registration_normalization_and_cookie_contract|legacy_login_and_production_cookie_security)$' tests/Feature/CustomerAuthTest.php
vendor/bin/pint --test app/Http/Middleware/{ApiBrowserPolicy,ApiRequest,CustomerRequest,NetworkBoundary}.php bootstrap/app.php config/{app,network}.php tests/Feature/{CustomerAuthTest,CustomerPolicyTest,NetworkBoundaryTest,PostgresTimeoutTest}.php
composer validate --strict
cd ../frontend
node --test scripts/verify-*.ts
npm run lint
npm run build
cd ../backend-laravel
python3 -B -u scripts/verify_document_policy.py
```

The optional browser check requires installed Python Playwright with Chromium and OpenSSL supporting `-addext`. Select the Python interpreter that already provides Playwright. It binds only to an ephemeral loopback HTTPS port and pins a temporary certificate's public key for that Chromium process. It uses software WebGL, a fresh context, the compiled static build and anonymous GETs to the local Laravel service on port 8001. Expect one guest 401. The check verifies the arrival, lighting worker, interactive atrium, catalogue, gallery, inspection, account panel, same-origin traffic, CSP violations and peak canvas count. It closes its resources on exit. A hosting provider's actual TLS termination, banner suppression and document header configuration still require on-host verification.
