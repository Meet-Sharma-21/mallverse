"""Check the static build under the proposed HTML policy with local Chromium.

Security note: startup path and symlink validation reduces race exposure, but
cannot prevent concurrent filesystem modifications after validation. Always run
verification against an immutable or controlled read-only production package.
"""

import argparse
import base64
import hashlib
import http.client
import json
import os
import re
import select
import signal
import socket
import ssl
import stat
import subprocess
import tempfile
import threading
import time
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]
DIST = ROOT.parent / "frontend/dist"
CSP = (
    "default-src 'none'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; "
    "form-action 'self'; script-src 'self'; style-src 'self'; worker-src 'self'; "
    "img-src 'self' data: blob:; connect-src 'self' blob:; font-src 'self'"
)
API_CSP = "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"
DOC_HEADERS = {
    "Content-Security-Policy": CSP,
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    "Strict-Transport-Security": "max-age=300",
    "X-Content-Type-Options": "nosniff",
}
PREMIUM_FILE_RE = re.compile(
    r"^premium-(?:smartphone|laptop|tablet|smartwatch|earbuds|television|monitor)(?:[.-]|$)",
    re.IGNORECASE,
)
HASHED_ASSET_RE = re.compile(r"^/assets/[A-Za-z0-9._-]+-[A-Za-z0-9_-]{8}\.(?:js|mjs|css|webp|woff2)$")


def validate_directory_no_symlinks(path: Path, *, label: str) -> None:
    """Validate path and every ancestor up to filesystem root is a real directory."""
    if not path.is_absolute() or ".." in path.parts or "." in path.parts:
        raise ValueError(f"{label} must be an absolute normalized path without dot segments.")
    current = path
    ancestors = []
    while True:
        ancestors.append(current)
        if current.parent == current:
            break
        current = current.parent
    for entry in reversed(ancestors):
        try:
            info = os.lstat(entry)
        except OSError as exc:
            raise ValueError(f"{label} path component is inaccessible.") from exc
        if stat.S_ISLNK(info.st_mode) or not stat.S_ISDIR(info.st_mode):
            raise ValueError(f"{label} contains a symlink or non-directory component.")


def validate_build_root(build_root: Path) -> None:
    """Validate build root, ancestors, descendants, regular files, and asset exclusions."""
    validate_directory_no_symlinks(build_root, label="Build root")
    resolved_root = build_root.resolve(strict=True)
    index_file = build_root / "index.html"
    try:
        idx_info = os.lstat(index_file)
    except OSError as exc:
        raise ValueError("Build root is missing index.html.") from exc
    if stat.S_ISLNK(idx_info.st_mode) or not stat.S_ISREG(idx_info.st_mode):
        raise ValueError("index.html must be a regular non-symlink file.")
    if idx_info.st_nlink != 1:
        raise ValueError("index.html must not have multiple hard links.")

    for dirpath, dirnames, filenames in os.walk(build_root, followlinks=False):
        parent = Path(dirpath)
        for name in [*dirnames, *filenames]:
            item = parent / name
            info = os.lstat(item)
            if stat.S_ISLNK(info.st_mode):
                raise ValueError("Build root contains a symlink descendant.")
            if name in dirnames:
                if not stat.S_ISDIR(info.st_mode):
                    raise ValueError("Build root contains a non-directory entry where directory expected.")
            elif not stat.S_ISREG(info.st_mode):
                raise ValueError("Build root contains a non-regular file.")
            elif info.st_nlink != 1:
                raise ValueError("Build root contains a hard-linked file.")
            resolved = item.resolve(strict=True)
            if not resolved.is_relative_to(resolved_root):
                raise ValueError("Build root entry escapes root containment.")
            low = name.lower()
            if low.startswith(".") or low in {"__premium-preview", ".premium-preview"}:
                raise ValueError("Build root contains forbidden hidden or preview entry.")
            if low.endswith(".map") or PREMIUM_FILE_RE.match(name):
                raise ValueError("Build root contains forbidden source map or premium asset.")


def is_safe_static_target(build_root: Path, route_path: str) -> Path | None:
    """Resolve an approved public file inside build_root without traversal or symlinks."""
    if route_path == "/":
        route_path = "/index.html"
    if (
        not route_path.startswith("/")
        or "\\" in route_path
        or "//" in route_path
        or "\x00" in route_path
        or "%" in route_path
    ):
        return None
    parts = [p for p in route_path.split("/") if p]
    if not parts or any(p in {".", ".."} or p.startswith(".") or p.lower() == "__premium-preview" for p in parts):
        return None
    if PREMIUM_FILE_RE.match(parts[-1]) or parts[-1].lower().endswith(".map"):
        return None
    candidate = build_root.joinpath(*parts)
    try:
        resolved_root = build_root.resolve(strict=True)
        resolved = candidate.resolve(strict=True)
        if not resolved.is_relative_to(resolved_root):
            return None
        info = os.lstat(candidate)
    except OSError:
        return None
    if stat.S_ISLNK(info.st_mode) or not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
        return None
    return resolved


class BoundedTLSHTTPServer(ThreadingHTTPServer):
    """Loopback HTTPS server that bounds TLS handshakes, requests, and shutdown."""

    daemon_threads = True
    allow_reuse_address = True
    request_queue_size = 16

    def __init__(
        self,
        server_address,
        handler_class,
        *,
        tls_context: ssl.SSLContext,
        dist_dir: Path,
        handshake_timeout: float = 3.0,
        request_timeout: float = 10.0,
        upstream_port: int = 8001,
    ):
        super().__init__(server_address, handler_class)
        self.tls_context = tls_context
        self.dist_dir = dist_dir
        self.handshake_timeout = handshake_timeout
        self.request_timeout = request_timeout
        self.upstream_port = upstream_port
        self._active_lock = threading.Lock()
        self._active_sockets: set[socket.socket] = set()
        self.socket.settimeout(0.5)

    def _track(self, sock: socket.socket) -> None:
        with self._active_lock:
            self._active_sockets.add(sock)

    def _untrack(self, sock: socket.socket) -> None:
        with self._active_lock:
            self._active_sockets.discard(sock)

    def close_active_sockets(self) -> None:
        with self._active_lock:
            sockets = list(self._active_sockets)
        for sock in sockets:
            try:
                sock.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
            try:
                sock.close()
            except OSError:
                pass

    def _bounded_handshake(self, raw_sock: socket.socket) -> ssl.SSLSocket:
        deadline = time.monotonic() + self.handshake_timeout
        tls_sock = self.tls_context.wrap_socket(
            raw_sock, server_side=True, do_handshake_on_connect=False
        )
        tls_sock.setblocking(False)
        try:
            while True:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise TimeoutError("TLS handshake timed out")
                try:
                    tls_sock.do_handshake()
                    tls_sock.settimeout(self.request_timeout)
                    return tls_sock
                except ssl.SSLWantReadError:
                    ready, _, _ = select.select([tls_sock], [], [], remaining)
                    if not ready:
                        raise TimeoutError("TLS handshake read timed out")
                except ssl.SSLWantWriteError:
                    _, ready, _ = select.select([], [tls_sock], [], remaining)
                    if not ready:
                        raise TimeoutError("TLS handshake write timed out")
        except Exception:
            try:
                tls_sock.close()
            except OSError:
                pass
            raise

    def process_request_thread(self, request, client_address):
        self._track(request)
        tls_sock = None
        try:
            tls_sock = self._bounded_handshake(request)
            self._track(tls_sock)
            self.finish_request(tls_sock, client_address)
        except (OSError, ssl.SSLError, TimeoutError):
            pass
        finally:
            if tls_sock is not None:
                self._untrack(tls_sock)
                self.shutdown_request(tls_sock)
            self._untrack(request)
            self.shutdown_request(request)


def make_handler(dist_dir: Path):
    class Fixture(SimpleHTTPRequestHandler):
        def __init__(self, *args, **kwargs):
            self._route_path = "/"
            self._response_is_api = False
            self._forced_cache_control: str | None = None
            super().__init__(*args, directory=str(dist_dir), **kwargs)

        def log_message(self, *args):
            pass

        def _send_problem_json(self, status: int, code: str, title: str) -> None:
            body = json.dumps(
                {
                    "type": f"urn:mallverse:problem:{code}",
                    "title": title,
                    "status": status,
                    "code": code,
                    "request_id": None,
                }
            ).encode("utf-8")
            self._response_is_api = True
            self.send_response(status)
            self.send_header("Content-Type", "application/problem+json")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Security-Policy", API_CSP)
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Referrer-Policy", "no-referrer")
            self.send_header("X-Frame-Options", "DENY")
            self.send_header("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
            self.send_header("Strict-Transport-Security", "max-age=300")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def _send_html_error(self, status: int, heading: str) -> None:
            body = (
                "<!doctype html><html lang=\"en\"><head><meta charset=\"UTF-8\" />"
                f"<title>{heading} — MallVerse</title></head><body><main>"
                f"<p>MallVerse</p><h1>{heading}</h1>"
                "</main></body></html>"
            ).encode("utf-8")
            self._response_is_api = False
            self._forced_cache_control = "no-store"
            self.send_response(status)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def send_error(self, code, message=None, explain=None):
            if self._route_path.lower().startswith("/api/") or self._route_path.lower() == "/api":
                titles = {400: "Bad Request", 403: "Forbidden", 404: "Not Found"}
                self._send_problem_json(code, f"http_{code}", titles.get(code, "Error"))
                return
            headings = {400: "Bad request", 403: "Access denied", 404: "Page not found"}
            self._send_html_error(code, headings.get(code, "Error"))

        def end_headers(self):
            if not self._response_is_api:
                if self._route_path in {"/", "/index.html"} or self._forced_cache_control == "no-store":
                    for header, value in DOC_HEADERS.items():
                        self.send_header(header, value)
                else:
                    self.send_header("X-Content-Type-Options", "nosniff")
                    self.send_header("Referrer-Policy", "no-referrer")
                    self.send_header("Strict-Transport-Security", "max-age=300")
                if self._forced_cache_control is not None:
                    self.send_header("Cache-Control", self._forced_cache_control)
            super().end_headers()

        def do_GET(self):
            parsed = urlsplit(self.path)
            self._route_path = parsed.path
            self._response_is_api = False
            self._forced_cache_control = None

            hosts = self.headers.get_all("Host") or []
            if hosts != [f"127.0.0.1:{self.server.server_port}"]:
                self.send_error(400)
                return

            path = parsed.path
            if path.lower() == "/api" or path.lower().startswith("/api/"):
                if path not in ("/api/v1/auth/me", "/api/v1/malls") and not path.startswith("/api/v1/malls/"):
                    self._send_problem_json(404, "http_404", "Not Found")
                    return
                # Never relay credentials, cookies, request headers or writes.
                connection = http.client.HTTPConnection("127.0.0.1", self.server.upstream_port, timeout=10)
                try:
                    connection.request("GET", self.path)
                    response = connection.getresponse()
                    body = response.read()
                    self._response_is_api = True
                    self.send_response(response.status)
                    for key, value in response.getheaders():
                        if key.lower() in {
                            "content-type",
                            "x-request-id",
                            "cache-control",
                            "expires",
                            "vary",
                            "content-security-policy",
                            "x-content-type-options",
                            "referrer-policy",
                            "x-frame-options",
                            "permissions-policy",
                        }:
                            self.send_header(key, value)
                    self.send_header("Content-Length", str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)
                except OSError:
                    self._send_problem_json(503, "service_not_ready", "Service Unavailable")
                finally:
                    connection.close()
                return

            resolved = is_safe_static_target(dist_dir, path)
            if resolved is None:
                self._send_html_error(404, "Page not found")
                return

            body = resolved.read_bytes()
            ctype = self.guess_type(str(resolved))
            if resolved.suffix.lower() == ".glb":
                ctype = "model/gltf-binary"
            elif resolved.suffix.lower() == ".hdr":
                ctype = "image/vnd.radiance"
            elif resolved.suffix.lower() == ".js":
                ctype = "text/javascript; charset=utf-8"
            elif resolved.suffix.lower() == ".html":
                ctype = "text/html; charset=utf-8"
            elif resolved.suffix.lower() == ".css":
                ctype = "text/css; charset=utf-8"

            if path in {"/", "/index.html"}:
                self._forced_cache_control = "no-cache"
            elif HASHED_ASSET_RE.match(path):
                self._forced_cache_control = "public, max-age=31536000, immutable"
            else:
                self._forced_cache_control = "no-cache"

            self.send_response(200)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    return Fixture


def openssl(*args, data=None):
    return subprocess.run(
        ["openssl", *args], input=data, capture_output=True, check=True, timeout=15
    ).stdout


def shutdown_server(server: BoundedTLSHTTPServer, thread: threading.Thread, timeout: float = 5.0) -> None:
    try:
        server.shutdown()
    finally:
        server.close_active_sockets()
        thread.join(timeout=timeout)
        server.server_close()


def assert_doc_headers(headers: dict[str, str], *, expected_cache: str) -> None:
    low = {k.lower(): v for k, v in headers.items()}
    for name, value in DOC_HEADERS.items():
        assert low.get(name.lower()) == value, f"Header {name} mismatch: {low.get(name.lower())!r}"
    assert "unsafe-inline" not in low["content-security-policy"]
    assert "unsafe-eval" not in low["content-security-policy"]
    assert low.get("cache-control") == expected_cache, f"Cache-Control mismatch: {low.get('cache-control')!r}"


def verify_http_policies(origin: str, pin_context: ssl.SSLContext) -> None:
    """Verify /, /index.html, query variants, 404 HTML error, preview 404, and JSON API 404."""
    parsed = urlsplit(origin)
    host, port = parsed.hostname, parsed.port
    for doc_path in ["/", "/?probe=1", "/index.html", "/index.html?probe=1"]:
        conn = http.client.HTTPSConnection(host, port, context=pin_context, timeout=5)
        try:
            conn.request("GET", doc_path)
            resp = conn.getresponse()
            resp.read()
            assert resp.status == 200, f"Expected 200 on {doc_path}, got {resp.status}"
            assert_doc_headers(dict(resp.getheaders()), expected_cache="no-cache")
        finally:
            conn.close()

    for missing in [
        "/does-not-exist",
        "/__premium-preview/premium-smartphone.glb",
        "/.premium-preview/premium-smartphone.glb",
    ]:
        conn = http.client.HTTPSConnection(host, port, context=pin_context, timeout=5)
        try:
            conn.request("GET", missing)
            resp = conn.getresponse()
            body = resp.read()
            assert resp.status == 404, f"Expected 404 on {missing}, got {resp.status}"
            assert_doc_headers(dict(resp.getheaders()), expected_cache="no-store")
            assert b"MallVerse" in body
        finally:
            conn.close()

    conn = http.client.HTTPSConnection(host, port, context=pin_context, timeout=5)
    try:
        conn.request("GET", "/api/v1/unknown-fixture-path")
        resp = conn.getresponse()
        body = resp.read()
        assert resp.status == 404
        assert resp.getheader("Content-Type") == "application/problem+json"
        assert resp.getheader("Cache-Control") == "no-store"
        assert resp.getheader("Content-Security-Policy") == API_CSP
        payload = json.loads(body)
        assert payload["status"] == 404 and payload["code"] == "http_404"
    finally:
        conn.close()


def check(page, origin):
    errors, workers, responses = [], [], []
    page.on("pageerror", lambda _: errors.append("JS exception"))
    page.on("requestfailed", lambda _: errors.append("network failure"))
    page.on("worker", lambda worker: workers.append(worker.url.startswith(origin + "/")))

    def observe_response(response):
        if not response.url.startswith(("blob:", "data:")):
            responses.append((urlsplit(response.url).path, response.status, response.url.startswith(origin + "/")))

    def observe_console(message):
        if message.type == "error":
            if "401" in message.text and message.location.get("url") == origin + "/api/v1/auth/me":
                return
            errors.append("console error")

    page.on("response", observe_response)
    page.on("console", observe_console)
    page.add_init_script("""
        window.audit = { peak: 0, violations: [], chapters: [] }
        addEventListener('securitypolicyviolation', e => audit.violations.push(e.effectiveDirective))
        new MutationObserver(() => {
            audit.peak = Math.max(audit.peak, document.querySelectorAll('canvas').length)
            const chapter = document.querySelector('.arrival')?.dataset.chapter
            if (chapter && !audit.chapters.includes(chapter)) audit.chapters.push(chapter)
        }).observe(document, { attributes: true, childList: true, subtree: true })
    """)
    try:
        response = page.goto(origin + "/")
        assert_doc_headers(response.headers, expected_cache="no-cache")
        page.wait_for_selector(".arrival canvas")
        page.evaluate("window.scrollTo(0, document.documentElement.scrollHeight)")
        page.wait_for_selector('.arrival[data-playing="true"] canvas', timeout=360_000)
        print("Interactive atrium reached")
        page.locator(".site-shop").click()
        page.wait_for_selector(".catalogue-card")
        cards = page.locator(".catalogue-card")
        assert cards.count() == 8
        cards.filter(has_text="Smartphone").first.click()
        page.wait_for_selector(".gallery-photo img")
        page.locator(".gallery-photo img").first.evaluate("image => image.decode()")
        page.locator(".gallery-orbit").click()
        page.wait_for_selector('.product-stage[data-reveal="true"] canvas')
        page.locator(".account-trigger").first.click()
        page.wait_for_selector(".account-panel[open] input[type=password]")
        page.keyboard.press("Escape")
    finally:
        report = page.evaluate("window.audit")
        print(report, "workers", len(workers), "errors", errors)
    api = [(path, status) for path, status, _ in responses if path.startswith("/api/")]
    assert workers and all(workers) and report["peak"] == 1 and not report["violations"] and not errors
    assert report["chapters"] == ["arrival", "architecture", "passage", "atrium"]
    assert ("/api/v1/auth/me", 401) in api and any(status == 200 for _, status in api)
    assert all(local and (status == 200 or (path, status) == ("/api/v1/auth/me", 401))
               for path, status, local in responses)
    print("PASS: gallery, inspection, account and", len(api), "same-origin API responses")


def create_temp_cert(tmp_dir: Path) -> tuple[Path, Path, str]:
    cert, key = tmp_dir / "cert.pem", tmp_dir / "key.pem"
    openssl(
        "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
        "-subj", "/CN=localhost", "-addext", "subjectAltName=IP:127.0.0.1",
        "-keyout", str(key), "-out", str(cert),
    )
    os.chmod(key, 0o600)
    public = openssl("x509", "-in", str(cert), "-pubkey", "-noout")
    spki = openssl("pkey", "-pubin", "-outform", "DER", data=public)
    pin = base64.b64encode(hashlib.sha256(spki).digest()).decode()
    return cert, key, pin


def close_resource_bounded(close_fn, *, label: str, timeout: float = 10.0) -> None:
    """Run a teardown callback on the caller thread with a SIGALRM deadline on main thread.

    Playwright's sync API binds greenlets to the owning thread, so teardown
    must NEVER run inside a separate helper thread.
    """
    if threading.current_thread() is not threading.main_thread() or not hasattr(signal, "SIGALRM"):
        close_fn()
        return

    previous_handler = signal.getsignal(signal.SIGALRM)

    def _on_alarm(_signum, _frame):
        raise TimeoutError(f"{label} exceeded shutdown deadline ({timeout:.1f}s).")

    signal.signal(signal.SIGALRM, _on_alarm)
    signal.setitimer(signal.ITIMER_REAL, timeout)
    try:
        close_fn()
    finally:
        signal.setitimer(signal.ITIMER_REAL, 0)
        signal.signal(signal.SIGALRM, previous_handler)


def run_verification(
    dist_dir: Path,
    temp_parent: Path,
    *,
    launcher=None,
    handshake_timeout: float = 3.0,
    browser_close_timeout: float = 10.0,
) -> None:
    """Run HTTP policy and optional Chromium checks.

    Limitation: if Playwright's browser.close() stalls past browser_close_timeout,
    teardown unblocks cleanly and closes the fixture server/temp certs, but a
    stuck external Chromium subprocess may still require owner verification.
    """
    validate_build_root(dist_dir)
    validate_directory_no_symlinks(temp_parent, label="Temporary parent")
    if launcher is None:
        from playwright.sync_api import sync_playwright

        launcher = sync_playwright

    in_main_thread = threading.current_thread() is threading.main_thread()
    previous_sigterm = signal.getsignal(signal.SIGTERM) if in_main_thread else None

    def _on_sigterm(_signum, _frame):
        raise KeyboardInterrupt("Interrupted by SIGTERM")

    if in_main_thread:
        signal.signal(signal.SIGTERM, _on_sigterm)
    try:
        with tempfile.TemporaryDirectory(dir=temp_parent, prefix="network-") as tmp:
            tmp_path = Path(tmp)
            cert, key, pin = create_temp_cert(tmp_path)
            tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
            tls.minimum_version = ssl.TLSVersion.TLSv1_2
            tls.load_cert_chain(cert, key)
            client_tls = ssl.create_default_context(cafile=str(cert))

            server = BoundedTLSHTTPServer(
                ("127.0.0.1", 0),
                make_handler(dist_dir),
                tls_context=tls,
                dist_dir=dist_dir,
                handshake_timeout=handshake_timeout,
            )
            thread = threading.Thread(
                target=server.serve_forever, kwargs={"poll_interval": 0.2}, daemon=True
            )
            thread.start()
            pw_ctx = None
            browser = None
            try:
                origin = f"https://127.0.0.1:{server.server_port}"
                verify_http_policies(origin, client_tls)
                pw_ctx = launcher()
                pw = pw_ctx.__enter__()
                browser = pw.chromium.launch(
                    args=[
                        "--ignore-certificate-errors-spki-list=" + pin,
                        "--enable-unsafe-swiftshader",
                    ],
                    timeout=30_000,
                )
                print("Chromium", browser.version, "loopback port", server.server_port)
                page = browser.new_page(viewport={"width": 760, "height": 510})
                check(page, origin)
            finally:
                close_err: BaseException | None = None
                try:
                    if browser is not None:
                        close_resource_bounded(
                            browser.close, label="browser", timeout=browser_close_timeout
                        )
                except BaseException as exc:
                    close_err = exc
                finally:
                    if pw_ctx is not None:
                        try:
                            close_resource_bounded(
                                lambda: pw_ctx.__exit__(None, None, None),
                                label="playwright",
                                timeout=browser_close_timeout,
                            )
                        except BaseException as exc:
                            if close_err is None:
                                close_err = exc
                    shutdown_server(server, thread, timeout=5.0)
                if close_err is not None:
                    raise close_err
    finally:
        if in_main_thread:
            signal.signal(signal.SIGTERM, previous_sigterm)


def main(argv: list[str] | None = None):
    if not __debug__:
        raise SystemExit("Use Python with assertions enabled.")
    parser = argparse.ArgumentParser(description="Verify document policy headers and runtime behavior.")
    parser.add_argument("--dist", type=Path, default=DIST, help="Absolute path to built frontend directory.")
    args = parser.parse_args(argv)
    run_verification(args.dist, ROOT / "storage/framework/testing")


if __name__ == "__main__":
    main()
