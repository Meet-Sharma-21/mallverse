"""Offline negative and policy tests for scripts/verify_document_policy.py."""

import http.client
import os
import socket
import ssl
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parents[2] / "scripts"
sys.path.insert(0, str(SCRIPTS))

import verify_document_policy as fixture  # noqa: E402


def build_synthetic_dist(root: Path) -> Path:
    dist = root / "dist"
    (dist / "assets").mkdir(parents=True)
    (dist / "models").mkdir(parents=True)
    (dist / "index.html").write_text("<!doctype html><html><body>MallVerse</body></html>", encoding="utf-8")
    (dist / "assets" / "app-12345678.js").write_text("console.log('ok')", encoding="utf-8")
    (dist / "models" / "sample.glb").write_bytes(b"glTF")
    return dist


class DocumentPolicyFixtureTest(unittest.TestCase):
    def test_build_root_and_symlink_and_exclusion_validation(self):
        with tempfile.TemporaryDirectory(dir="/private/tmp", prefix="mallverse-doc-") as tmp:
            base = Path(tmp)
            dist = build_synthetic_dist(base)
            fixture.validate_build_root(dist)

            # Symlink root must fail.
            root_link = base / "dist-link"
            root_link.symlink_to(dist)
            with self.assertRaises(ValueError):
                fixture.validate_build_root(root_link)

            # Symlink ancestor must fail.
            anc_link = base / "anc-link"
            anc_link.symlink_to(base)
            with self.assertRaises(ValueError):
                fixture.validate_build_root(anc_link / "dist")

            # Nested symlink file must fail.
            nested_link = dist / "assets" / "link-12345678.js"
            nested_link.symlink_to(dist / "assets" / "app-12345678.js")
            with self.assertRaises(ValueError):
                fixture.validate_build_root(dist)
            nested_link.unlink()

            # Non-regular FIFO file must fail.
            fifo = dist / "assets" / "pipe"
            os.mkfifo(fifo)
            with self.assertRaises(ValueError):
                fixture.validate_build_root(dist)
            fifo.unlink()

            # Hard-linked build file must fail (AUD-12).
            hl = dist / "assets" / "hard-12345678.js"
            os.link(dist / "assets" / "app-12345678.js", hl)
            with self.assertRaises(ValueError):
                fixture.validate_build_root(dist)
            self.assertIsNone(fixture.is_safe_static_target(dist, "/assets/hard-12345678.js"))
            hl.unlink()

            # Dotfile, source map, preview dir, and premium GLB must fail.
            for rel in [
                ".env",
                "assets/app-12345678.js.map",
                "models/premium-smartphone.glb",
                "__premium-preview/test.glb",
            ]:
                bad = dist / rel
                bad.parent.mkdir(parents=True, exist_ok=True)
                bad.write_bytes(b"x")
                with self.assertRaises(ValueError):
                    fixture.validate_build_root(dist)
                bad.unlink()
                if bad.parent != dist and bad.parent.name.startswith("__"):
                    bad.parent.rmdir()

    def test_is_safe_static_target_blocks_traversal_and_preview(self):
        with tempfile.TemporaryDirectory(dir="/private/tmp", prefix="mallverse-doc-") as tmp:
            dist = build_synthetic_dist(Path(tmp))
            self.assertIsNotNone(fixture.is_safe_static_target(dist, "/"))
            self.assertIsNotNone(fixture.is_safe_static_target(dist, "/index.html"))
            self.assertIsNotNone(fixture.is_safe_static_target(dist, "/assets/app-12345678.js"))
            for bad in [
                "/../dist/index.html",
                "/assets/%2e%2e/index.html",
                "//index.html",
                "/assets\\app-12345678.js",
                "/__premium-preview/premium-smartphone.glb",
                "/.premium-preview/premium-smartphone.glb",
                "/.env",
                "/models/premium-laptop.glb",
                "/assets/app-12345678.js.map",
                "/missing.js",
            ]:
                self.assertIsNone(fixture.is_safe_static_target(dist, bad), bad)

    def test_headers_bounded_tls_and_stalled_client_shutdown(self):
        with tempfile.TemporaryDirectory(dir="/private/tmp", prefix="mallverse-doc-") as tmp:
            base = Path(tmp)
            dist = build_synthetic_dist(base)
            cert, key, _ = fixture.create_temp_cert(base)
            tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
            tls.minimum_version = ssl.TLSVersion.TLSv1_2
            tls.load_cert_chain(cert, key)
            client_tls = ssl.create_default_context(cafile=str(cert))

            server = fixture.BoundedTLSHTTPServer(
                ("127.0.0.1", 0),
                fixture.make_handler(dist),
                tls_context=tls,
                dist_dir=dist,
                handshake_timeout=0.5,
                request_timeout=0.5,
            )
            thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.1}, daemon=True)
            thread.start()
            stalled_raw = socket.create_connection(("127.0.0.1", server.server_port), timeout=2)
            stalled_tls = None
            try:
                origin = f"https://127.0.0.1:{server.server_port}"
                # Incomplete TLS client must NOT block valid HTTPS policy probes.
                fixture.verify_http_policies(origin, client_tls)

                # Verify hashed JS immutable cache and unhashed GLB no-cache MIME headers.
                conn = http.client.HTTPSConnection("127.0.0.1", server.server_port, context=client_tls, timeout=3)
                try:
                    conn.request("GET", "/assets/app-12345678.js")
                    r = conn.getresponse()
                    r.read()
                    self.assertEqual(r.status, 200)
                    self.assertEqual(r.getheader("Content-Type"), "text/javascript; charset=utf-8")
                    self.assertEqual(r.getheader("Cache-Control"), "public, max-age=31536000, immutable")

                    conn.request("GET", "/models/sample.glb")
                    r = conn.getresponse()
                    r.read()
                    self.assertEqual(r.status, 200)
                    self.assertEqual(r.getheader("Content-Type"), "model/gltf-binary")
                    self.assertEqual(r.getheader("Cache-Control"), "no-cache")
                finally:
                    conn.close()

                # Client that completes TLS and stalls mid-request must not stall shutdown.
                raw2 = socket.create_connection(("127.0.0.1", server.server_port), timeout=2)
                stalled_tls = client_tls.wrap_socket(raw2, server_hostname="127.0.0.1")
                stalled_tls.sendall(b"GET / HTTP/1.1\r\nHost: ")
                start = time.monotonic()
            finally:
                fixture.shutdown_server(server, thread, timeout=3.0)
                stalled_raw.close()
                if stalled_tls is not None:
                    stalled_tls.close()
            self.assertLess(time.monotonic() - start, 3.0)
            self.assertFalse(thread.is_alive())

    def test_browser_failure_and_interrupt_cleanup_temp_certs(self):
        with tempfile.TemporaryDirectory(dir="/private/tmp", prefix="mallverse-doc-") as tmp:
            base = Path(tmp)
            dist = build_synthetic_dist(base)
            temp_parent = base / "scratch"
            temp_parent.mkdir()

            class FailingLauncher:
                def __init__(self, exc):
                    self.exc = exc

                def __call__(self):
                    return self

                def __enter__(self):
                    raise self.exc

                def __exit__(self, *args):
                    return False

            with self.assertRaises(RuntimeError):
                fixture.run_verification(dist, temp_parent, launcher=FailingLauncher(RuntimeError("launch failed")))
            self.assertEqual(list(temp_parent.iterdir()), [])

            with self.assertRaises(KeyboardInterrupt):
                fixture.run_verification(dist, temp_parent, launcher=FailingLauncher(KeyboardInterrupt("ctrl-c")))
            self.assertEqual(list(temp_parent.iterdir()), [])

    def test_dist_cli_worker_thread_and_bounded_browser_close(self):
        """AUD-12: Verifies --dist CLI validation, non-main-thread execution, and stalled close deadline."""
        with tempfile.TemporaryDirectory(dir="/private/tmp", prefix="mallverse-doc-") as tmp:
            base = Path(tmp)
            dist = build_synthetic_dist(base)
            temp_parent = base / "scratch"
            temp_parent.mkdir()

            # --dist with invalid path fails cleanly through main().
            with self.assertRaises(ValueError):
                fixture.main(["--dist", str(base / "does-not-exist")])

            # Running from a worker thread must not fail on signal.signal().
            worker_exc: list[BaseException] = []

            class FastFailLauncher:
                def __call__(self):
                    return self

                def __enter__(self):
                    raise RuntimeError("worker stop")

                def __exit__(self, *args):
                    return False

            def _worker():
                try:
                    fixture.run_verification(dist, temp_parent, launcher=FastFailLauncher())
                except BaseException as exc:
                    worker_exc.append(exc)

            t = threading.Thread(target=_worker)
            t.start()
            t.join(timeout=5.0)
            self.assertFalse(t.is_alive())
            self.assertEqual(len(worker_exc), 1)
            self.assertIsInstance(worker_exc[0], RuntimeError)
            self.assertEqual(str(worker_exc[0]), "worker stop")
            self.assertEqual(list(temp_parent.iterdir()), [])

            # Stalled browser.close() must trip bounded timeout and still clean up temp certs.
            release = threading.Event()

            class StalledBrowser:
                version = "synthetic"

                def new_page(self, **kwargs):
                    raise RuntimeError("stop after launch")

                def close(self):
                    release.wait(timeout=5.0)

            class StalledChromium:
                def launch(self, **kwargs):
                    return StalledBrowser()

            class StalledLauncher:
                chromium = StalledChromium()

                def __call__(self):
                    return self

                def __enter__(self):
                    return self

                def __exit__(self, *args):
                    return False

            start = time.monotonic()
            try:
                with self.assertRaises(TimeoutError):
                    fixture.run_verification(
                        dist,
                        temp_parent,
                        launcher=StalledLauncher(),
                        browser_close_timeout=0.3,
                    )
            finally:
                release.set()
            self.assertLess(time.monotonic() - start, 3.0)
            self.assertEqual(list(temp_parent.iterdir()), [])


if __name__ == "__main__":
    unittest.main()
