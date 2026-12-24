# MallVerse — Apache & LiteSpeed Adaptation Guide

> **Status:** Planning documentation only. **Do not assume** Apache and LiteSpeed behave identically, and **do not treat** any hosting provider (including shared PHP hosts) as compatible until every mandatory requirement below is verified in writing or on a test account. No hosting provider is endorsed here.
>
> The canonical reference architecture is **Nginx + PHP-FPM** (`deploy/nginx/`, `deploy/php/`). This document explains what must be adapted if evaluating **Apache (with PHP-FPM)** or **LiteSpeed (with LSAPI)**.

---

## 1. Public / Private Directory Separation

MallVerse requires strict separation between public frontend assets and private Laravel internals:

```text
~/mallverse/
├── public_html/              # Web server DocumentRoot (contents of release/public/ ONLY)
│   ├── index.html            # 0644
│   ├── assets/               # 0755 dir, 0644 hashed JS/CSS/WebP
│   ├── models/               # 0755 dir, 0644 approved CC0 GLBs only
│   └── textures/             # 0755 dir, 0644 approved CC0 JPG/HDR only
├── mallverse-private/        # OUTSIDE DocumentRoot (never web-accessible)
│   ├── backend-laravel/      # app/, bootstrap/, config/, public/index.php, resources/, routes/, vendor/
│   ├── deploy/error-pages/   # 0755 dir, 0644 static 400/403/404/50x HTML pages
│   ├── env/production.env    # 0640 (or 0600 if worker-owned)
│   └── storage/              # Canonical REAL path (no symlinks in any ancestor!)
│       ├── app/private/auth-production/   # 0700 dir, 0600 buckets.json & *.lock
│       ├── framework/
│       └── logs/             # 0750 dir, 0640 log files
└── backups/                  # 0700 outside web root (encrypted pg_dump + tested restore)
```

- **Do not** upload `backend-laravel/`, `vendor/`, `.env`, `storage/`, `frontend/.premium-preview/`, `backend/` (FastAPI reference), source maps, or database backups into `public_html/`.
- **Do not** symlink `backend-laravel/storage` into `public_html/` or through any symlinked ancestor: `AuthLimiter` checks every ancestor with `lstat()` and fails closed on symlinks.

---

## 2. Same-Origin `/api/v1` Routing (Without Breaking Laravel)

- **Best case (Apache vhost / root control):** Use `ProxyPassMatch` or `<LocationMatch "^/api(?:/|$)">` with `SetHandler "proxy:unix:/run/php/mallverse-php8.4-fpm.sock|fcgi://localhost/..."` pointing directly to `mallverse-private/backend-laravel/public/index.php`, leaving `DocumentRoot` pointed solely at `release/public/`.
- **Shared-hosting fallback (fixed `public_html/`):** Only if vhost control is unavailable, place a single minimal PHP front-controller file outside the private source path (or in `public_html/api-entry.php` requiring `vendor/autoload.php` and `bootstrap/app.php` from `~/mallverse-private/backend-laravel/`), reachable **only** via rewrite rules for `/api` and `/api/*`, while denying direct requests to `*.php` outside that route.
- **Why default `backend-laravel/public/.htaccess` MUST NOT be reused verbatim:**
  - Lines 17–19 perform a **`301` trailing-slash redirect** (`RewriteRule ^ %1 [L,R=301]`), which can break or convert HTTP `POST` requests (e.g., `/api/v1/auth/login/`).
  - It lacks HTTPS rejection for plaintext `/api/*`, `/__premium-preview/*` and `/.premium-preview/*` `404` rules, dotfile/private-path blocking, MIME types (`.glb`, `.hdr`), cache policies, security headers, and error-page JSON handling.
  - Note: Preserve exact HTTP methods, bodies, query strings (`QSA`), `Origin`, `Cookie`, and `X-MallVerse-CSRF`. Never enable SPA fallback to `index.html` — unknown non-API paths must return explicit `404`.

---

## 3. Rewrite, Normalization & Header Differences (Apache vs LiteSpeed)

**Apache and LiteSpeed do NOT behave identically.** Validate every rule below on the exact target engine and version:

| Capability | Apache (2.4+) | LiteSpeed / OpenLiteSpeed |
| --- | --- | --- |
| `.htaccess` support | Full per-dir rewrite, `Header`, `AddType`, `ErrorDocument`, `<FilesMatch>` (if `AllowOverride` permits). | Supports common Apache `.htaccess` subset, **but** OpenLiteSpeed ignores `.htaccess` changes until reload and differs on several `Header`/`RewriteRule` flags. |
| Encoded slashes & traversal | Configure `AllowEncodedSlashes Off` (or `NoDecode` with explicit raw-path checks) at vhost level — **not** available in `.htaccess`! | Check server-level config; verify `%2f`, `%5c`, `%2e`, `%25`, `%00`, `//`, and case variations (`/__PREMIUM-PREVIEW/`). |
| `Header always set` vs `set` | `always` applies to non-2xx/error responses; beware duplicate `Strict-Transport-Security` or CSP headers on `/api/*` (`env=!IS_API`). | Test `always set` and `unset` explicitly on `403`, `404`, `500`, and proxied PHP responses; LiteSpeed may drop or double headers differently. |
| `Server` banner suppression | Requires vhost-level `ServerTokens Prod` and `ServerSignature Off` (cannot suppress `Server: Apache` completely without extra modules). | Configured at LiteSpeed server level (`serverSignature`); verify actual response headers including gateway errors. |
| Error documents | `ErrorDocument 400/403/404/500/503` must stay HTML only on non-API paths and **JSON (`application/problem+json`)** on `/api/*` (use `<LocationMatch>`). | Verify API gateway `503`/`504`/`413` responses do not fall back to HTML. |
| Trailing slashes & `MultiViews` | Always set `Options -Indexes -MultiViews`. Disable `DirectorySlash` conflicts on API paths. | Disable directory auto-index and test `/api/v1/health/live/` behavior without `301` redirect. |

---

## 4. PHP Runtime Identity & Process Model

- **Mandatory:** Single-request-per-worker runtime — **PHP-FPM** (prefork workers) or **LiteSpeed LSAPI** running under a **dedicated account/UID** for MallVerse.
- **Unsafe / Unsupported:** Apache `mod_php` with threaded MPM (`mpm_event` or `mpm_worker`) or any shared-process async runtime, because `AuthLimiter::createPrivateFile()` briefly mutates process-wide `umask(0077)`.
- Required PHP 8.4 extensions & capabilities (on the **web SAPI**, not only CLI):
  - `ctype`, `dom`, `fileinfo`, `filter`, `hash`, `iconv`, `json`, `libxml`, `mbstring`, `openssl`, `pcre`, `session`, `tokenizer`
  - `pdo`, `pdo_pgsql`, `pgsql`, `intl`, `posix` (`posix_geteuid()`), and `libargon2` (`PASSWORD_ARGON2ID` — `ext-sodium` is **not** universally required for `PASSWORD_ARGON2ID`).
- Required INI settings: `expose_php = Off`, `display_errors = Off`, `display_startup_errors = Off`, `log_errors = On`, `cgi.fix_pathinfo = 0`, `file_uploads = Off`, `post_max_size = 1M`, `memory_limit = 256M` (provisional), `max_execution_time = 15`, OPcache enabled with reload/flush on release swap.

---

## 5. Static Asset MIME Types, Caching & Compression

- Add (do not replace system MIME tables):
  - `.mjs` → `text/javascript`
  - `.glb` → `model/gltf-binary`
  - `.hdr` → `image/vnd.radiance`
  - `.webp` → `image/webp`
  - `.woff2` → `font/woff2`, `.woff` → `font/woff`, `.ttf` → `font/ttf`
- Verify `.js`, `.css`, `.html`, `.jpg`/`.jpeg`, `.png` retain standard types (required for `X-Content-Type-Options: nosniff` and module workers).
- Cache policy:
  - HTML (`/`, `/index.html`): `Cache-Control: no-cache`.
  - Content-hashed `/assets/*-<hash>.{js,css,webp}`: `Cache-Control: public, max-age=31536000, immutable` (`200`/`304` only — never on `404`!).
  - Unhashed `/models/*` and `/textures/*`: `Cache-Control: no-cache` with byte-range (`Accept-Ranges: bytes`) preserved.
  - Missing files & edge errors: `Cache-Control: no-store`.
  - Pre-launch `robots.txt`: `Disallow: /` (crawler guidance only, **never** access control).
  - `/api/*`: disable proxy/LiteSpeed page cache (`X-LiteSpeed-Cache-Control: no-cache` or cache disabled in vhost); preserve Laravel's exact `Vary`, `Cache-Control`, `Expires`, `Set-Cookie`, and CORS headers.
- Compression: Enable `mod_deflate` / `brotli` **only** for text assets (`html`, `css`, `js`, `json`, `txt`). Disable compression on `/api/v1/auth/*` (BREACH mitigation) and binary media (`.glb`, `.hdr`, `.webp`, `.jpg`, `.png`, `.woff2`).

---

## 6. PostgreSQL, POSIX Limiter & Backup Requirements

- **PostgreSQL 17** (`UTF8`, `C` collation):
  - Separate runtime role (username ending in `_app`, minimal `SELECT`/`INSERT`/`UPDATE` grants) and migrator role (outside runtime config).
  - External PostgreSQL **requires `DB_SSLMODE=verify-full`** with verified CA trust (`sslmode=require` is **not** equivalent). `backend-laravel/config/database.php` already implements `DB_SSLMODE`, `DB_SSLROOTCERT` (including `system`), paired `DB_SSLCERT`/`DB_SSLKEY` with libpq-aligned key-permission checks, and DSN-value validation; real TLS handshake verification against the target PostgreSQL host remains mandatory before go-live.
  - Configure role-level `statement_timeout`, `lock_timeout`, and `idle_in_transaction_session_timeout`.
- **Durable local POSIX storage (`AuthLimiter`):**
  - Confirm non-NFS, non-ephemeral local storage with working `posix_geteuid()`, `lstat()`, `fstat()`, `flock()`, `fsync()`, atomic same-directory `rename()`, and zero symlink ancestors.
  - Check CloudLinux **CageFS / LVE** restrictions on LiteSpeed/shared hosting: verify `auth-production/` remains persistent across PHP restarts and inode counts/memory/I/O limits accommodate Argon2id (2 × 64 MiB concurrent slots).
  - Limiter directory mode `0700`, `buckets.json` and `*.lock` mode `0600`, `nlink === 1`. Preserve lock-file inodes across deploys.
- **Backups & tested recovery (mandatory before production approval):**
  - Automated encrypted `pg_dump` (or managed PITR) stored outside `public_html/`, with documented retention and a **tested restore** onto an isolated database before go-live.

---

## 7. Provider Compatibility Verification Checklist

Before selecting any Apache or LiteSpeed host, obtain authoritative proof for every item:

- [ ] PHP `8.4.x` available on the **web SAPI** (FPM or LSAPI), not only CLI.
- [ ] `pdo_pgsql`, `pgsql`, `intl`, `posix`, `mbstring`, `openssl`, and `PASSWORD_ARGON2ID` enabled on web SAPI.
- [ ] PostgreSQL 17 supported locally or external outbound TCP `5432` permitted with `verify-full` TLS & CA trust.
- [ ] Custom `DocumentRoot` supported, keeping Laravel, `.env`, `storage/`, and backups outside web root.
- [ ] Same-origin `/api/v1/*` routing possible without `301` redirects on `POST` and without SPA fallback.
- [ ] Rewrite + header control supports explicit `404` for `/__premium-preview/*`, `/.premium-preview/*`, dotfiles, private paths, and unknown non-API routes, plus strict CSP and non-duplicated HSTS.
- [ ] SSH + Composer (or atomic artifact upload + `config:cache`) available.
- [ ] Automated HTTPS certificate issuance & renewal verified.
- [ ] Durable local POSIX filesystem with `flock()`, `fsync()`, atomic rename, exact `0700`/`0600` modes, and zero symlink ancestors.
- [ ] Isolated dedicated PHP worker user (not shared across untrusted tenants; not threaded `mod_php`).
- [ ] `expose_php=Off`, `display_errors=Off`, OPcache reloadable, memory >= 1–2 GB headroom (Argon2id), adequate disk (>= 10–20 GB) and bandwidth (`60 MB` full-experience static build), and inode headroom.
- [ ] Encrypted backup and tested restore workflow available.
