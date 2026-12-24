# MallVerse Production Packaging & Deployment Guide

> **Status:** Deployment readiness is **NOT APPROVED**. Nothing in this directory is active on any live host or service. Packages produced today by `deploy/scripts/package_release.py` omit `backend-laravel/vendor/` and are explicitly labeled **`incomplete_missing_production_vendor`** (`deployable: false`).

## Directory Contents

- `nginx/` — Canonical reference **Nginx + PHP-FPM** templates (`mallverse.conf.template`, `snippets/mallverse-doc-headers.conf`, `snippets/mallverse-mime.types`, `snippets/mallverse-proxy-strip.conf`).
- `php/` — Dedicated PHP-FPM 8.4 pool template (`mallverse-fpm.conf.template`) and FPM-SAPI INI overrides (`mallverse.ini.template`).
- `env/production.env.example` — Secret-free production environment template (Profile A external `verify-full` TLS; Profile B private Unix socket).
- `error-pages/` — Zero-inline-CSS/JS static HTML operational error pages (`400`, `403`, `404`, `50x`).
- `apache/README.md` — Non-executable adaptation guide for Apache/shared PHP hosting and LiteSpeed.
- `scripts/package_release.py` — Allowlist-based isolated release packager (stdlib Python only).
- `scripts/verify_release.py` — Offline integrity, permission, asset-classification, secret, and premium-asset exclusion verifier.
- `tests/test_packaging.py` — Automated negative and integrity tests using synthetic fixtures only.

## Isolated Packaging Workflow

```sh
# 1. Fresh isolated frontend production build (outside repo; never overwrites frontend/dist)
cd frontend
env -i PATH="$PATH" HOME="$HOME" NODE_ENV=production \
  ./node_modules/.bin/vite build --mode production \
  --outDir /private/tmp/mv-build/dist --emptyOutDir --manifest .vite-manifest.json

# 2. Assemble isolated allowlisted release candidate (outside repo)
python3 -B deploy/scripts/package_release.py \
  --repo-root /path/to/mallverse \
  --frontend-build /private/tmp/mv-build/dist \
  --vite-manifest /private/tmp/mv-build/dist/.vite-manifest.json \
  --dest /private/tmp/mv-release-candidate

# 3. Verify integrity, permissions, exclusions, and premium GLB hash isolation
python3 -B deploy/scripts/verify_release.py \
  --release /private/tmp/mv-release-candidate \
  --premium-dir /path/to/mallverse/frontend/.premium-preview
```

## Remaining Steps Before Any Candidate Can Be Deployable

### 1. Ordered Production Provisioning Sequence
The local repository's `backend-laravel/vendor/` includes all **35 development packages** (`phpunit`, `faker`, `pail`, `pint`, `sail`, `mockery`, `collision`, etc.) alongside the **77 runtime packages** declared in `composer.lock` (note: `laravel/tinker` remains in `composer.json` `require` pending owner approval to relocate or remove). Never copy the development `vendor/` directory to production.

On the controlled Linux build/deploy host with PHP 8.4 and Composer, follow this exact sequence **before** locking down release permissions:

```sh
# A. Provision persistent shared storage OUTSIDE all releases (canonical REAL path, zero symlink ancestors)
mkdir -p /srv/mallverse/shared/storage/app/private/auth-production \
         /srv/mallverse/shared/storage/framework/cache/data \
         /srv/mallverse/shared/storage/framework/sessions \
         /srv/mallverse/shared/storage/framework/views \
         /srv/mallverse/shared/storage/logs
chown -R mallverse-php:mallverse-php /srv/mallverse/shared/storage
chmod 0750 /srv/mallverse/shared/storage \
           /srv/mallverse/shared/storage/app \
           /srv/mallverse/shared/storage/app/private \
           /srv/mallverse/shared/storage/framework \
           /srv/mallverse/shared/storage/framework/cache \
           /srv/mallverse/shared/storage/framework/cache/data \
           /srv/mallverse/shared/storage/framework/sessions \
           /srv/mallverse/shared/storage/framework/views \
           /srv/mallverse/shared/storage/logs
chmod 0700 /srv/mallverse/shared/storage/app/private/auth-production
# Preserve existing buckets.json and *.lock inodes (mode 0600, nlink=1) on upgrades.

# B. Install clean production-only dependencies into the staged release
cd /srv/mallverse/releases/<id>/backend-laravel
composer check-platform-reqs --lock --no-dev
composer install --no-dev --no-scripts --prefer-dist --no-interaction --optimize-autoloader
# Note: --classmap-authoritative is intentionally omitted. composer.json already sets
# optimize-autoloader=true (PSR-4 + classmap); omitting --classmap-authoritative avoids
# breaking any dynamic PSR-4 lookup without sacrificing steady-state OPcache performance.

# C. Run explicit Laravel package discovery (skipped by --no-scripts) while bootstrap/cache/ is writable
LARAVEL_STORAGE_PATH=/srv/mallverse/shared/storage php artisan package:discover --ansi

# D. Build release-specific config cache from the private out-of-band env values
#    (load /srv/mallverse/shared/env/production.env securely into the command environment;
#    never copy .env into public/ or leave world-readable secrets in the release tree).
LARAVEL_STORAGE_PATH=/srv/mallverse/shared/storage php artisan config:cache

# E. Lock down final immutable release permissions (NEVER use chmod 777)
chown -R mallverse-deploy:mallverse-php /srv/mallverse/releases/<id>/backend-laravel
find /srv/mallverse/releases/<id>/backend-laravel -type d -exec chmod 0750 {} +
find /srv/mallverse/releases/<id>/backend-laravel -type f -exec chmod 0640 {} +
chmod 0750 /srv/mallverse/releases/<id>/backend-laravel/artisan
# Confirm public/ and deploy/error-pages/ stay 0755 dirs / 0644 files (mallverse-deploy:mallverse-web).
# Verify vendor/composer/installed.json records "dev": false.
```

### 2. Out-of-Band Database Initialization & Migrations
`database/migrations/` is intentionally excluded from the runtime release package, and the runtime `_app` role has no DDL privileges. Run schema creation and migrations separately using the dedicated `_migrator` role from a controlled migration artifact before switching traffic.

### 3. Persistent Private Directories & Permissions (Outside Web Root)

| Path | Owner : Group | Mode | Notes |
| --- | --- | --- | --- |
| `releases/<id>/public/` | `mallverse-deploy:mallverse-web` | `0755` dirs / `0644` files | Static web root only (`__MALLVERSE_RELEASE_ROOT__/public`). |
| `releases/<id>/deploy/error-pages/` | `mallverse-deploy:mallverse-web` | `0755` dir / `0644` files | Static HTML error pages (`__MALLVERSE_ERROR_PAGES__`). |
| `releases/<id>/release-manifest.json` | `mallverse-deploy:mallverse-php` | `0640` | Integrity manifest outside `public/`. |
| `releases/<id>/backend-laravel/` | `mallverse-deploy:mallverse-php` | `0750` dirs / `0640` files | Immutable private app code & `vendor/` (`artisan` `0750`). |
| `releases/<id>/backend-laravel/bootstrap/cache/` | `mallverse-deploy:mallverse-php` | `0750` dir / `0640` files | **Release-specific** — never share across incompatible releases. `config.php` contains resolved secrets. |
| `/srv/mallverse/shared/env/production.env` | `root:mallverse-php` | `0640` | Never committed or placed in web root. |
| `/srv/mallverse/shared/storage/` | `mallverse-php:mallverse-php` | `0750` | Canonical **real path** with **zero symlink ancestors**. |
| `.../storage/app/private/auth-production/` | `mallverse-php:mallverse-php` | **`0700`** | Local durable POSIX disk only (no NFS/EFS/tmpfs). |
| `auth-production/{buckets.json,*.lock}` | `mallverse-php:mallverse-php` | **`0600`** | `nlink=1`. **Preserve lock file inodes** across restarts/deploys. |

Export `LARAVEL_STORAGE_PATH=/srv/mallverse/shared/storage` **both** in the PHP-FPM pool (`env[LARAVEL_STORAGE_PATH]`) and when running `package:discover` / `config:cache`. After atomically swapping the `current` symlink, immediately perform a graceful PHP-FPM reload so `opcache.validate_timestamps = 0` and PHP `realpath_cache` drop old paths.

### 4. Previous-Release Hashed Asset Retention & Verification Limits
Pass `--previous-release /path/to/previous-release` to `package_release.py` during controlled swaps to retain **only** verified bundler-emitted immutable `/assets/*-<hash>.{js,mjs,css,webp,woff2}` files for open browser tabs. Identical-content collisions are deduplicated; conflicting-content collisions fail closed. Unhashed assets, private files, and premium files are never retained. Previous releases **must** come from a trusted, controlled release directory — manifest boolean flags alone are not cryptographic provenance.

**Known offline verification limits (do not over-claim):**
- **Integrity vs authenticity:** An unsigned `release-manifest.json` detects accidental or partial tampering only; it cannot establish cryptographic authenticity against an attacker who can modify both the package and its manifest.
- **Secret scanning:** Streaming regex scanning cannot guarantee detection of every secret format or encoding.
- **Premium asset scanning:** Exact SHA-256 hash and filename matching cannot prove absence of arbitrary derived or re-encoded premium imagery.
- **Filesystem race assumption:** Packaging and verification assume a trusted, stable source filesystem during execution.

### 5. Deployment Limitations Register (Unresolved — Mandatory Gates)

None of the items below are resolved by the current incomplete candidate (`candidate_status: incomplete_missing_production_vendor`, `deployable: false`). Every item remains tracked before production approval:

- **NEW-02 — Post-provisioning transition & production vendor verification:**
  - No supported post-provisioning manifest transition exists yet; `deploy/scripts/verify_release.py` validates **incomplete** release candidates only (`vendor/` excluded, `bootstrap/cache/` empty).
  - Future production vendor verification must compare actual installed package names and versions against `composer.lock` runtime `packages` (not trust `vendor/composer/installed.json` `"dev": false` alone) and reject any development package even if `installed.json` declares `"dev": false`.
  - Actual `vendor/` inventory, permissions, and expected generated `bootstrap/cache/{packages,services,config}.php` files must be validated.
  - A controlled final release manifest format and cryptographic authenticity mechanism must be defined before production deployment.
  - Production deployment remains blocked.
- **NEW-04 — Previous-release asset retention & unsigned provenance:**
  - Previous-release manifests are unsigned; boolean provenance flags (`retained_from_previous`, `bundler_emitted`) are not independent cryptographic proof.
  - `--previous-release` requires a trusted, controlled release source directory.
  - `package_release.py` does not yet forward `--premium-dir` when verifying a previous release; premium SHA-256 hash verification must cover retained assets.
  - Multi-generation retention currently has no TTL or generation pruning cap and requires a bounded retention policy.
  - Resolve these limitations before enabling production retention.
- **NEW-05 — Secret scanner & preview-reference limitations:**
  - Known regex edge cases remain: `BARE_PREVIEW_CONSTANT_RE` strips any quoted `"__premium-preview"` or `"__premium-preview/"` in `public/assets/index-*`; hyphenated values starting with `null-`, `true-`, `false-`, `none-`, or `env-` bypass `generic_credential_assignment` and `YAML_SECRET_RE` (not `APP_KEY`/`DB_PASSWORD`); placeholder exemptions miss trailing whitespace or `#` comments; `PREMIUM_FILE_RE` in `verify_release.py` misses bare end-of-string matches; and `load_premium_hashes()` scans top-level `*.glb` only without `st_nlink == 1` checks.
  - Dev-port strings (`127.0.0.1:8000/8001/55432`, `localhost:5173`) outside `public/` currently produce warnings only (not failures), including inside private backend code.
  - Pattern scanning cannot guarantee absence of every secret format or encoding.
  - Exact SHA-256 matching cannot prove absence of arbitrary derived or re-encoded premium imagery.
  - Track targeted scanner improvements before production finalization.
- **NEW-06 — Browser verification fixture shutdown:**
  - `close_resource_bounded()` in `backend-laravel/scripts/verify_document_policy.py` does not restore any pre-existing `ITIMER_REAL` timer.
  - Sequential `browser.close()` and Playwright `__exit__()` timeouts may consume up to two timeout intervals (`2 × browser_close_timeout`).
  - A `SIGALRM` timeout unblocks Python teardown but does not guarantee termination of external Chromium or driver subprocesses.
  - The current implementation is a local verification fixture only; operator process inspection may still be required after interrupted or timed-out runs.
- **NEW-07 — Unavailable Nginx runtime & pending dependency decision:**
  - Executable Nginx runtime verification remains unavailable locally (`nginx` binary not installed).
  - The decision to keep, relocate, or remove `laravel/tinker` in `backend-laravel/composer.json` `require` remains pending until production dependency provisioning.
- **NEW-08 — Additional edge cases & test-coverage gaps:**
  - Root-owned TLS private-key permission branches (`0640`/`0440`) cannot be synthesized without root privileges and require target-host verification.
  - `ext-posix` (`posix_geteuid()`) is mandatory on the target web SAPI (both for `AuthLimiter` and full TLS key-owner validation).
  - Remaining test-coverage gaps include malformed `REQUEST_URI` handling (such as `//api/...` with `parse_url()`) and full header assertions (`X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`) on isolated front-controller error responses.
  - Packager (`LARAVEL_ALLOWLIST_DIRS`) and verifier (`LARAVEL_ALLOWED_DIR_EXTS`) differ in extension filtering (verifier is stricter and rejects unauthorized extensions).

**Additional mandatory operational gates still pending before production approval:**
- Executable `nginx -t` and live HTTP/TLS/header/routing/range/error-page test matrix against target Nginx `>= 1.25.1` (including parity notes such as `:80` `merge_slashes off;` and `:443` bad `Host` error format).
- Actual PHP-FPM 8.4 Linux runtime verification (single-request-per-worker prefork pool, required web-SAPI extensions including `pdo_pgsql`, `intl`, `posix`, `libargon2`, OPcache reload on release swap).
- `AuthLimiter` persistent local POSIX storage verification (non-NFS/EFS/tmpfs, zero symlink ancestors, `0700` dir, `0600` `buckets.json` and `*.lock`, `nlink=1`, preserved lock inodes, `flock()`/`fsync()`/atomic rename).
- Out-of-band PostgreSQL 17 provisioning and verification (separate `_app` runtime and `_migrator` roles, role-level timeouts, `verify-full` TLS with verified CA trust, and live mTLS handshake if client certificates are enabled).
- Target hosting provider compatibility verification against all mandatory requirements (`deploy/apache/README.md` or Nginx VPS).
- Automated encrypted database backups stored outside the web root and a **tested restore** onto an isolated database.
- Final independent security audit and explicit owner deployment approval.
