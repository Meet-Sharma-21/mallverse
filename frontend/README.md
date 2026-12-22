# MallVerse local API

The browser uses same-origin `/api/v1` for the catalogue and accounts. Use
`http://localhost:5173` consistently. Changing the browser hostname changes
the cookie and guest shopping storage available to the page.

Start the selected API first. For Laravel, from the repository root with the
existing local configuration and dependencies, run in a separate terminal

```sh
cd backend-laravel
PATH="/opt/homebrew/opt/php@8.4/bin:$PATH" php artisan serve --host=127.0.0.1 --port=8001
```

From the repository root, start Vite with Laravel (also the default)

```sh
cd frontend
VITE_API_PROXY_TARGET=http://127.0.0.1:8001 npm run dev -- --host localhost --port 5173 --strictPort
```

To roll back, keep FastAPI running on port 8000, stop only Vite with Ctrl+C,
then run from the same `frontend` directory

```sh
VITE_API_PROXY_TARGET=http://127.0.0.1:8000 npm run dev -- --host localhost --port 5173 --strictPort
```

Reload all MallVerse tabs after a switch. Check the selected API with
`curl -i http://localhost:5173/api/v1/health/ready`. Expect 200, a ready
response and the Vite response header `X-MallVerse-Backend` set to `laravel`
or `fastapi`. A failed target stays failed. There is no automatic fallback.

- Use only a trusted HTTP(S) origin for the proxy target. Never put secrets in
  Vite variables. The dev client sends a public fingerprint of the origin.
  Vite strips it before forwarding and blocks stale tabs on a mismatch.
  The tab reloads to discard in-memory responses and identity, without
  replaying the failed request. Guest bag and saved items stay local and
  are rechecked against the selected catalogue.
- Cookies share a host across ports. Vite scopes the HttpOnly session cookie
  name per target, forwarding only that session to auth routes. Cookie
  attributes, Origin and CSRF checks are unchanged. Legacy unscoped cookies
  are ignored, so sign in again after upgrading. Switching back may restore
  that target's still-valid session. Sign out on each target to end both.
- A deployed build uses relative URLs. Configure one same-origin upstream
  for `/api/v1` at the web server. Vite's local routing and cookie translation
  are development tools. Isolate production environments on separate hosts.

Run frontend checks from `frontend` with `node --test scripts/verify-*.ts`,
`npm run lint` and `npm run build` (includes TypeScript).

# React + TypeScript + Vite

This template provides a minimal setup to get React working in Vite with HMR and some Oxlint rules.

Currently, two official plugins are available:

- [@vitejs/plugin-react](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react) uses [Oxc](https://oxc.rs)
- [@vitejs/plugin-react-swc](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react-swc) uses [SWC](https://swc.rs/)

## React Compiler

The React Compiler is not enabled on this template because of its impact on dev & build performances. To add it, see [this documentation](https://react.dev/learn/react-compiler/installation).

## Expanding the Oxlint configuration

If you are developing a production application, we recommend enabling type-aware lint rules by installing `tsrs` and editing `.oxlintrc.json`:

```json
{
  "$schema": "./node_modules/oxlint/configuration_schema.json",
  "plugins": ["react", "typescript", "oxc"],
  "options": {
    "typeAware": true
  },
  "rules": {
    "react/rules-of-hooks": "error",
    "react/only-export-components": ["warn", { "allowConstantExport": true }]
  }
}
```

See the [Oxlint rules documentation](https://oxc.rs/docs/guide/usage/linter/rules) for the full list of rules and categories.
