"""Check the static build under the proposed HTML policy with local Chromium."""

import base64
import hashlib
import http.client
import ssl
import subprocess
import tempfile
import threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
DIST = ROOT.parent / "frontend/dist"
CSP = (
    "default-src 'none'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; "
    "form-action 'self'; script-src 'self'; style-src 'self'; worker-src 'self'; "
    "img-src 'self' data: blob:; connect-src 'self' blob:; font-src 'self'"
)


class Fixture(SimpleHTTPRequestHandler):
    def __init__(self, *args):
        super().__init__(*args, directory=DIST)

    def log_message(self, *args):
        pass

    def end_headers(self):
        if self.path == "/":
            self.send_header("Content-Security-Policy", CSP)
            self.send_header("X-Frame-Options", "DENY")
            self.send_header("Referrer-Policy", "strict-origin-when-cross-origin")
            self.send_header("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
        self.send_header("X-Content-Type-Options", "nosniff")
        super().end_headers()

    def do_GET(self):
        if self.headers.get("Host") != f"127.0.0.1:{self.server.server_port}":
            return self.send_error(400)
        path = urlsplit(self.path).path
        if not path.startswith("/api/"):
            return super().do_GET()
        if path not in ("/api/v1/auth/me", "/api/v1/malls") and not path.startswith("/api/v1/malls/"):
            return self.send_error(404)
        # Never relay credentials, cookies, request headers or writes.
        connection = http.client.HTTPConnection("127.0.0.1", 8001, timeout=10)
        try:
            connection.request("GET", self.path)
            response = connection.getresponse()
            body = response.read()
            self.send_response(response.status)
            for key, value in response.getheaders():
                if key.lower() in {"content-type", "x-request-id", "cache-control", "expires", "vary"}:
                    self.send_header(key, value)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        finally:
            connection.close()


def openssl(*args, data=None):
    return subprocess.run(["openssl", *args], input=data, capture_output=True, check=True).stdout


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
        assert response.headers["content-security-policy"] == CSP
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


def main():
    if not __debug__ or not (DIST / "index.html").is_file() or any(p.is_symlink() for p in DIST.rglob("*")):
        raise SystemExit("Use Python with assertions enabled and a fresh static build without symlinks.")
    with tempfile.TemporaryDirectory(dir=ROOT / "storage/framework/testing", prefix="network-") as tmp:
        cert, key = Path(tmp) / "cert.pem", Path(tmp) / "key.pem"
        openssl("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=localhost",
                "-addext", "subjectAltName=IP:127.0.0.1", "-keyout", key, "-out", cert)
        public = openssl("x509", "-in", cert, "-pubkey", "-noout")
        spki = openssl("pkey", "-pubin", "-outform", "DER", data=public)
        pin = base64.b64encode(hashlib.sha256(spki).digest()).decode()
        tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        tls.load_cert_chain(cert, key)
        with ThreadingHTTPServer(("127.0.0.1", 0), Fixture) as server, sync_playwright() as pw:
            server.socket = tls.wrap_socket(server.socket, server_side=True)
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                browser = pw.chromium.launch(args=[
                    "--ignore-certificate-errors-spki-list=" + pin, "--enable-unsafe-swiftshader",
                ])
                try:
                    print("Chromium", browser.version, "loopback port", server.server_port)
                    page = browser.new_page(viewport={"width": 760, "height": 510})
                    check(page, f"https://127.0.0.1:{server.server_port}")
                finally:
                    browser.close()
            finally:
                server.shutdown()
                thread.join()


if __name__ == "__main__":
    main()
