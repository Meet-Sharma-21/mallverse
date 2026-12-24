"""Automated negative, security, and integrity tests for MallVerse release packaging."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

DEPLOY_ROOT = Path(__file__).resolve().parents[1]
SCRIPTS = DEPLOY_ROOT / "scripts"
sys.path.insert(0, str(SCRIPTS))

import package_release as pkg  # noqa: E402
import verify_release as ver  # noqa: E402


def create_synthetic_repo(base: Path) -> tuple[Path, Path, Path]:
    repo = base / "repo"
    laravel = repo / "backend-laravel"
    for d in ["app/Catalogue", "bootstrap", "config", "public", "resources", "routes", "storage/app/private"]:
        (laravel / d).mkdir(parents=True)
    (laravel / "app/Catalogue/CatalogueMedia.php").write_text("<?php // '__premium-preview'\n", encoding="utf-8")
    (laravel / "bootstrap/app.php").write_text("<?php return [];\n", encoding="utf-8")
    (laravel / "bootstrap/providers.php").write_text("<?php return [];\n", encoding="utf-8")
    (laravel / "config/app.php").write_text("<?php return [];\n", encoding="utf-8")
    (laravel / "public/index.php").write_text("<?php // front controller\n", encoding="utf-8")
    (laravel / "resources/empty.txt").write_text("ok\n", encoding="utf-8")
    (laravel / "routes/api.php").write_text("<?php\n", encoding="utf-8")
    (laravel / "artisan").write_text("#!/usr/bin/env php\n", encoding="utf-8")
    (laravel / "composer.json").write_text("{}\n", encoding="utf-8")
    (laravel / "composer.lock").write_text(
        json.dumps(
            {
                "content-hash": "abc",
                "packages": [{"name": "laravel/framework", "version": "12.0.0"}],
                "packages-dev": [{"name": "phpunit/phpunit", "version": "11.0.0"}],
            }
        ),
        encoding="utf-8",
    )
    # Private files that must never be copied into a release.
    (laravel / ".env").write_text("APP_KEY=base64:synthetic_not_a_real_key_1234567890\n", encoding="utf-8")
    (laravel / "storage/app/private/buckets.json").write_text("{}\n", encoding="utf-8")

    deploy = repo / "deploy"
    for rel in [*pkg.DEPLOY_PRIVATE_FILES]:
        target = deploy / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(f"template:{rel}\n", encoding="utf-8")
    (deploy / "error-pages").mkdir(parents=True, exist_ok=True)
    for fname in pkg.DEPLOY_ERROR_FILES:
        (deploy / "error-pages" / fname).write_text("<!doctype html><html><body>MallVerse</body></html>\n", encoding="utf-8")

    subprocess.run(["git", "init", "-q", str(repo)], check=True)
    subprocess.run(["git", "-C", str(repo), "config", "user.email", "test@example.invalid"], check=True)
    subprocess.run(["git", "-C", str(repo), "config", "user.name", "Test"], check=True)
    subprocess.run(["git", "-C", str(repo), "add", "-A"], check=True)
    subprocess.run(["git", "-C", str(repo), "commit", "-q", "-m", "synthetic"], check=True)

    build = base / "build"
    (build / "assets").mkdir(parents=True)
    (build / "models").mkdir(parents=True)
    (build / "textures").mkdir(parents=True)
    (build / "index.html").write_text("<!doctype html><html><body>ok</body></html>\n", encoding="utf-8")
    (build / "assets/index-1111aaaa.js").write_text("const p='__premium-preview/';\n", encoding="utf-8")
    (build / "assets/style-2222bbbb.css").write_text("body{}\n", encoding="utf-8")
    (build / "models/sample.glb").write_bytes(b"glTF-standard")
    (build / "textures/tile.jpg").write_bytes(b"jpg-standard")
    vite_manifest = base / "vite-manifest.json"
    vite_manifest.write_text(
        json.dumps({"index.html": {"file": "assets/index-1111aaaa.js", "css": ["assets/style-2222bbbb.css"]}}),
        encoding="utf-8",
    )
    return repo, build, vite_manifest


def _add_manifest_entry(dest: Path, rel: str, *, classification: str, asset_class: str, mode: int) -> None:
    path = dest / rel
    data = path.read_bytes()
    mpath = dest / "release-manifest.json"
    mdata = json.loads(mpath.read_text(encoding="utf-8"))
    mdata["files"].append(
        {
            "path": rel,
            "size": len(data),
            "sha256": ver.sha256_file(path),
            "mode": f"{mode:04o}",
            "classification": classification,
            "asset_class": asset_class,
            "bundler_emitted": False,
            "retained_from_previous": False,
        }
    )
    mpath.write_text(json.dumps(mdata, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    os.chmod(mpath, 0o640)


class PackagingTest(unittest.TestCase):
    def test_nginx_template_matches_release_package_paths(self):
        """AUD-01: Nginx docroot, FastCGI front controller, and error-page paths align."""
        tpl = (DEPLOY_ROOT / "nginx/mallverse.conf.template").read_text(encoding="utf-8")
        self.assertIn("root __MALLVERSE_RELEASE_ROOT__/public;", tpl)
        self.assertNotIn("__MALLVERSE_RELEASE_ROOT__/frontend", tpl)
        self.assertIn("/srv/mallverse/current/deploy/error-pages", tpl)
        self.assertNotIn("/srv/mallverse/current/error-pages", tpl)
        self.assertIn("SCRIPT_FILENAME __MALLVERSE_RELEASE_ROOT__/backend-laravel/public/index.php;", tpl)
        self.assertIn("DOCUMENT_ROOT   __MALLVERSE_RELEASE_ROOT__/backend-laravel/public;", tpl)
        self.assertIn("error_page 418 =404 @http_api_error_404;", tpl)

    def test_happy_path_and_manifest_integrity(self):
        with tempfile.TemporaryDirectory(dir="/private/tmp", prefix="mallverse-pkg-") as tmp:
            base = Path(tmp)
            repo, build, vman = create_synthetic_repo(base)
            dest = base / "release-1"
            manifest = pkg.package_release(repo_root=repo, frontend_build=build, dest=dest, vite_manifest=vman)
            self.assertFalse(manifest["deployable"])
            self.assertEqual(manifest["candidate_status"], "incomplete_missing_production_vendor")
            self.assertNotIn("--classmap-authoritative", manifest["dependencies"]["provisioning_command"])
            self.assertIn("composer check-platform-reqs --lock --no-dev", manifest["dependencies"]["provisioning_steps"])
            self.assertFalse((dest / "backend-laravel/.env").exists())
            self.assertFalse((dest / "backend-laravel/storage").exists())
            self.assertFalse((dest / "backend-laravel/vendor").exists())
            self.assertEqual((dest / "public/index.html").stat().st_mode & 0o777, 0o644)
            self.assertEqual((dest / "public/assets").stat().st_mode & 0o777, 0o755)
            self.assertEqual((dest / "release-manifest.json").stat().st_mode & 0o777, 0o640)

            res = ver.verify_release(dest)
            self.assertTrue(res["ok"], res["findings"])
            self.assertIn("public/assets/index-1111aaaa.js", res["summary"]["denylist_constant_hits"])
            self.assertTrue(res["limitations"])

    def test_rejects_unsafe_paths_symlinks_hardlinks_and_missing_deploy_file(self):
        with tempfile.TemporaryDirectory(dir="/private/tmp", prefix="mallverse-pkg-") as tmp:
            base = Path(tmp)
            repo, build, vman = create_synthetic_repo(base)

            with self.assertRaises(ValueError):
                pkg.package_release(repo_root=repo, frontend_build=build, dest=Path("rel/out"), vite_manifest=vman)
            with self.assertRaises(ValueError):
                pkg.package_release(repo_root=repo, frontend_build=build, dest=repo / "out", vite_manifest=vman)

            existing = base / "nonempty"
            existing.mkdir()
            marker = existing / "keep.txt"
            marker.write_text("keep", encoding="utf-8")
            with self.assertRaises(ValueError):
                pkg.package_release(repo_root=repo, frontend_build=build, dest=existing, vite_manifest=vman)
            self.assertEqual(marker.read_text(encoding="utf-8"), "keep")

            link_parent = base / "link-parent"
            link_parent.symlink_to(base)
            with self.assertRaises(ValueError):
                pkg.package_release(repo_root=repo, frontend_build=build, dest=link_parent / "out", vite_manifest=vman)

            sym = build / "assets/evil-3333cccc.js"
            sym.symlink_to(build / "index.html")
            with self.assertRaises(ValueError):
                pkg.package_release(repo_root=repo, frontend_build=build, dest=base / "out-sym", vite_manifest=vman)
            sym.unlink()

            # Hard-linked source file rejected (AUD-08).
            hl = build / "assets/hard-4444dddd.js"
            os.link(build / "assets/index-1111aaaa.js", hl)
            with self.assertRaises(ValueError):
                pkg.package_release(repo_root=repo, frontend_build=build, dest=base / "out-hl", vite_manifest=vman)
            hl.unlink()

            # Asset-extension directory name rejected.
            glb_dir = build / "models/fake.glb"
            glb_dir.mkdir()
            with self.assertRaises(ValueError):
                pkg.package_release(repo_root=repo, frontend_build=build, dest=base / "out-glbdir", vite_manifest=vman)
            glb_dir.rmdir()

            # Missing required deploy template must fail closed (AUD-08).
            missing_tpl = repo / "deploy/README.md"
            orig_tpl = missing_tpl.read_text(encoding="utf-8")
            missing_tpl.unlink()
            with self.assertRaises(ValueError):
                pkg.package_release(repo_root=repo, frontend_build=build, dest=base / "out-miss-tpl", vite_manifest=vman)
            missing_tpl.write_text(orig_tpl, encoding="utf-8")

    def test_git_status_nul_handles_spaces_quotes_and_renames(self):
        with tempfile.TemporaryDirectory(dir="/private/tmp", prefix="mallverse-pkg-") as tmp:
            base = Path(tmp)
            repo, build, vman = create_synthetic_repo(base)
            special = repo / 'file with spaces "quoted".txt'
            special.write_text("special\n", encoding="utf-8")
            subprocess.run(["git", "-C", str(repo), "mv", "backend-laravel/resources/empty.txt", "backend-laravel/resources/renamed.txt"], check=True)
            manifest = pkg.package_release(repo_root=repo, frontend_build=build, dest=base / "rel-git", vite_manifest=vman)
            self.assertTrue(manifest["dirty_working_tree"])
            paths = {c["path"] for c in manifest["uncommitted_changes"]}
            self.assertIn('file with spaces "quoted".txt', paths)
            renamed = [c for c in manifest["uncommitted_changes"] if c["path"] == "backend-laravel/resources/renamed.txt"]
            self.assertEqual(len(renamed), 1)
            self.assertEqual(renamed[0].get("original_path"), "backend-laravel/resources/empty.txt")

    def test_verifier_independent_allowlist_and_tampered_manifest(self):
        """AUD-02: Even a tampered manifest cannot authorize disallowed files or bad modes."""
        with tempfile.TemporaryDirectory(dir="/private/tmp", prefix="mallverse-pkg-") as tmp:
            base = Path(tmp)
            repo, build, vman = create_synthetic_repo(base)
            dest = base / "rel"
            pkg.package_release(repo_root=repo, frontend_build=build, dest=dest, vite_manifest=vman)
            orig_manifest = (dest / "release-manifest.json").read_text(encoding="utf-8")

            cases = [
                ("public/assets/shell.php", b"<?php echo 1;\n", "public", "unhashed_revalidate", 0o644, "forbidden_public_executable_or_env"),
                ("public/root.js", b"console.log(1);\n", "public", "unhashed_revalidate", 0o644, "unauthorized_public_file"),
                ("public/prod.env", b"FOO=bar\n", "public", "unhashed_revalidate", 0o644, "forbidden_public_executable_or_env"),
                ("backend-laravel/app/extra.sh", b"#!/bin/sh\n", "private", "private_app", 0o640, "disallowed_private_extension"),
                ("backend-laravel/unexpected.php", b"<?php\n", "private", "private_app", 0o640, "unauthorized_private_file"),
            ]
            for rel, content, cls, acls, mode, expected_cat in cases:
                target = dest / rel
                target.write_bytes(content)
                os.chmod(target, mode)
                _add_manifest_entry(dest, rel, classification=cls, asset_class=acls, mode=mode)
                res = ver.verify_release(dest)
                self.assertFalse(res["ok"], rel)
                self.assertTrue(any(f["category"] == expected_cat for f in res["findings"]), (rel, res["findings"]))
                target.unlink()
                (dest / "release-manifest.json").write_text(orig_manifest, encoding="utf-8")
                os.chmod(dest / "release-manifest.json", 0o640)

            # Hard-linked file rejected.
            hl_src = base / "outside-link-target"
            hl_src.write_bytes((dest / "public/models/sample.glb").read_bytes())
            hl = dest / "public/models/hard.glb"
            os.link(hl_src, hl)
            res_hl = ver.verify_release(dest)
            self.assertTrue(any(f["category"] == "hard_link_found" for f in res_hl["findings"]))
            hl.unlink()

            # Incorrect manifest mode (0644 instead of 0640) rejected.
            os.chmod(dest / "release-manifest.json", 0o644)
            res_mm = ver.verify_release(dest)
            self.assertTrue(any(f["category"] == "manifest_mode" for f in res_mm["findings"]))
            os.chmod(dest / "release-manifest.json", 0o640)

            # Missing required directory rejected.
            (dest / "backend-laravel/bootstrap/cache").rmdir()
            res_md = ver.verify_release(dest)
            self.assertTrue(any(f["category"] == "missing_required_dir" for f in res_md["findings"]))
            (dest / "backend-laravel/bootstrap/cache").mkdir(mode=0o750)

            # Incorrect private directory permission (0755 instead of 0750) rejected.
            os.chmod(dest / "backend-laravel/config", 0o755)
            res_dm = ver.verify_release(dest)
            self.assertTrue(any(f["category"] == "private_dir_mode" for f in res_dm["findings"]))
            os.chmod(dest / "backend-laravel/config", 0o750)

    def test_verifier_streaming_secret_scan_and_narrow_exemptions(self):
        """AUD-09: Secrets past 2 MB, DB URL creds, AWS keys, and non-constant preview URLs are caught."""
        with tempfile.TemporaryDirectory(dir="/private/tmp", prefix="mallverse-pkg-") as tmp:
            base = Path(tmp)
            repo, build, vman = create_synthetic_repo(base)
            dest = base / "rel"
            pkg.package_release(repo_root=repo, frontend_build=build, dest=dest, vite_manifest=vman)

            # Secret buried past 2.2 MB in an approved text file.
            dummy_secret = "FAKE_STREAM_SECRET_987654321"
            large_path = dest / "backend-laravel/resources/empty.txt"
            orig_bytes = large_path.read_bytes()
            large_path.write_text(("a" * 2_200_000) + f"\nDB_PASSWORD={dummy_secret}\n", encoding="utf-8")
            res = ver.verify_release(dest)
            self.assertFalse(res["ok"])
            self.assertNotIn(dummy_secret, json.dumps(res))
            self.assertTrue(any(f["category"] == "secret_populated_db_password" for f in res["findings"]))

            # DB URL with embedded credentials + AWS key + local path in allowlisted file.
            dummy_db_pw = "FAKE_DB_PASS_112233"
            dummy_aws = "AKIA" + "0123456789ABCDEF"
            large_path.write_text(
                f"postgresql://user:{dummy_db_pw}@db.example.com/app\n"
                f"key={dummy_aws}\n",
                encoding="utf-8",
            )
            res2 = ver.verify_release(dest)
            self.assertNotIn(dummy_db_pw, json.dumps(res2))
            self.assertNotIn(dummy_aws, json.dumps(res2))
            cats = {f["category"] for f in res2["findings"]}
            self.assertIn("secret_db_url_credentials", cats)
            self.assertIn("secret_aws_access_key", cats)
            large_path.write_bytes(orig_bytes)

            # Exemption on deploy/README.md must NOT hide local FS paths or secrets.
            readme = dest / "deploy/README.md"
            orig_readme = readme.read_text(encoding="utf-8")
            readme.write_text(orig_readme + "\n/Users/fakeowner/private\n", encoding="utf-8")
            res3 = ver.verify_release(dest)
            self.assertTrue(any(f["category"] == "local_fs_path" for f in res3["findings"]))
            readme.write_text(orig_readme, encoding="utf-8")

            # Non-constant __premium-preview/path URL inside index-*.js must fail.
            idx_js = dest / "public/assets/index-1111aaaa.js"
            orig_js = idx_js.read_text(encoding="utf-8")
            idx_js.write_text("fetch('/__premium-preview/premium-smartphone.glb');\n", encoding="utf-8")
            res4 = ver.verify_release(dest)
            self.assertTrue(any(f["category"] == "premium_route_ref" for f in res4["findings"]))
            idx_js.write_text(orig_js, encoding="utf-8")

    def test_verifier_catches_tampering_permissions_and_premium_hash(self):
        with tempfile.TemporaryDirectory(dir="/private/tmp", prefix="mallverse-pkg-") as tmp:
            base = Path(tmp)
            repo, build, vman = create_synthetic_repo(base)
            dest = base / "rel"
            pkg.package_release(repo_root=repo, frontend_build=build, dest=dest, vite_manifest=vman)

            prem_dir = base / "prem"
            prem_dir.mkdir()
            (prem_dir / "synthetic-premium.glb").write_bytes((dest / "public/models/sample.glb").read_bytes())
            res_prem = ver.verify_release(dest, premium_dir=prem_dir)
            self.assertFalse(res_prem["ok"])
            self.assertTrue(any(f["category"] == "premium_content_hash" for f in res_prem["findings"]))

            idx = dest / "public/index.html"
            orig = idx.read_bytes()
            idx.write_bytes(orig + b"tamper")
            self.assertTrue(any(f["category"] == "hash_mismatch" for f in ver.verify_release(dest)["findings"]))
            idx.write_bytes(orig)

            os.chmod(idx, 0o600)
            self.assertTrue(any(f["category"] == "public_file_mode" for f in ver.verify_release(dest)["findings"]))
            os.chmod(idx, 0o644)

            (dest / "public/textures/tile.jpg").unlink()
            self.assertTrue(any(f["category"] == "missing_file" for f in ver.verify_release(dest)["findings"]))

            mpath = dest / "release-manifest.json"
            mdata = json.loads(mpath.read_text(encoding="utf-8"))
            mdata["deployable"] = True
            mpath.write_text(json.dumps(mdata), encoding="utf-8")
            os.chmod(mpath, 0o640)
            self.assertTrue(any(f["category"] == "false_deployable_flag" for f in ver.verify_release(dest)["findings"]))

    def test_previous_release_retention_provenance_and_negative_cases(self):
        """AUD-03: Validates previous release structure, provenance, links, and collisions before reading."""
        with tempfile.TemporaryDirectory(dir="/private/tmp", prefix="mallverse-pkg-") as tmp:
            base = Path(tmp)
            repo, build, vman = create_synthetic_repo(base)

            old_chunk = build / "assets/oldchunk-9999zzzz.js"
            old_chunk.write_text("console.log('old');\n", encoding="utf-8")
            vman.write_text(
                json.dumps(
                    {
                        "index.html": {"file": "assets/index-1111aaaa.js", "css": ["assets/style-2222bbbb.css"]},
                        "old": {"file": "assets/oldchunk-9999zzzz.js"},
                    }
                ),
                encoding="utf-8",
            )
            rel1 = base / "rel1"
            pkg.package_release(repo_root=repo, frontend_build=build, dest=rel1, vite_manifest=vman)

            old_chunk.unlink()
            vman.write_text(
                json.dumps({"index.html": {"file": "assets/index-1111aaaa.js", "css": ["assets/style-2222bbbb.css"]}}),
                encoding="utf-8",
            )
            rel2 = base / "rel2"
            m2 = pkg.package_release(
                repo_root=repo, frontend_build=build, dest=rel2, vite_manifest=vman, previous_release=rel1
            )
            self.assertTrue((rel2 / "public/assets/oldchunk-9999zzzz.js").is_file())
            self.assertIn("assets/style-2222bbbb.css", m2["deduplicated_previous_assets"])
            self.assertTrue(ver.verify_release(rel2)["ok"])

            # Conflicting content under identical hashed filename fails closed.
            style = build / "assets/style-2222bbbb.css"
            orig_style = style.read_text(encoding="utf-8")
            style.write_text("body{color:red;}\n", encoding="utf-8")
            with self.assertRaises(ValueError):
                pkg.package_release(
                    repo_root=repo, frontend_build=build, dest=base / "rel3", vite_manifest=vman, previous_release=rel1
                )
            style.write_text(orig_style, encoding="utf-8")

            # Unverified previous Vite manifest fails closed.
            mpath = rel1 / "release-manifest.json"
            orig_m = mpath.read_text(encoding="utf-8")
            mdata = json.loads(orig_m)
            mdata["vite_manifest_verified"] = False
            mpath.write_text(json.dumps(mdata), encoding="utf-8")
            os.chmod(mpath, 0o640)
            with self.assertRaises(ValueError):
                pkg.package_release(
                    repo_root=repo, frontend_build=build, dest=base / "rel4", vite_manifest=vman, previous_release=rel1
                )

            # bundler_emitted: false on immutable_hashed fails closed.
            mdata = json.loads(orig_m)
            for item in mdata["files"]:
                if item["path"] == "public/assets/oldchunk-9999zzzz.js":
                    item["bundler_emitted"] = False
            mpath.write_text(json.dumps(mdata), encoding="utf-8")
            os.chmod(mpath, 0o640)
            with self.assertRaises(ValueError):
                pkg.package_release(
                    repo_root=repo, frontend_build=build, dest=base / "rel5", vite_manifest=vman, previous_release=rel1
                )
            mpath.write_text(orig_m, encoding="utf-8")
            os.chmod(mpath, 0o640)

            # Symlinked previous asset fails closed before reading.
            prev_old = rel1 / "public/assets/oldchunk-9999zzzz.js"
            saved_bytes = prev_old.read_bytes()
            prev_old.unlink()
            decoy = base / "decoy.js"
            decoy.write_bytes(saved_bytes)
            prev_old.symlink_to(decoy)
            with self.assertRaises(ValueError):
                pkg.package_release(
                    repo_root=repo, frontend_build=build, dest=base / "rel6", vite_manifest=vman, previous_release=rel1
                )

    def test_failure_cleanup_removes_only_staging_dir(self):
        with tempfile.TemporaryDirectory(dir="/private/tmp", prefix="mallverse-pkg-") as tmp:
            base = Path(tmp)
            repo, build, vman = create_synthetic_repo(base)
            dest = base / "will-fail"
            with self.assertRaises(RuntimeError):
                pkg.package_release(
                    repo_root=repo, frontend_build=build, dest=dest, vite_manifest=vman, _inject_failure=True
                )
            self.assertFalse(dest.exists())
            self.assertEqual(list(base.glob(".mallverse-stage-*")), [])

    def test_strict_json_rejection_and_candidate_status_consistency(self):
        """NEW-03: Reject duplicate keys, non-object roots, non-standard constants, and bad candidate_status."""
        with tempfile.TemporaryDirectory(dir="/private/tmp", prefix="mallverse-pkg-") as tmp:
            base = Path(tmp)
            repo, build, vman = create_synthetic_repo(base)
            dest = base / "rel"
            pkg.package_release(repo_root=repo, frontend_build=build, dest=dest, vite_manifest=vman)

            mpath = dest / "release-manifest.json"
            orig_manifest = mpath.read_text(encoding="utf-8")

            # Duplicate top-level key, duplicate nested key, non-object root, NaN/Infinity, invalid UTF-8.
            bad_manifests = [
                '{"schema_version":1,"schema_version":1,"build_mode":"production"}',
                '{"schema_version":1,"nested":{"a":1,"a":2}}',
                '[]',
                '{"schema_version":1,"size":NaN}',
                '{"schema_version":1,"size":Infinity}',
            ]
            for raw in bad_manifests:
                mpath.write_text(raw, encoding="utf-8")
                os.chmod(mpath, 0o640)
                res = ver.verify_release(dest)
                self.assertFalse(res["ok"], raw)
                self.assertTrue(
                    any(f["category"] == "manifest_parse_error" for f in res["findings"]),
                    (raw, res["findings"]),
                )

            mpath.write_bytes(b"\xff\xfe")
            os.chmod(mpath, 0o640)
            res_utf8 = ver.verify_release(dest)
            self.assertTrue(any(f["category"] == "manifest_parse_error" for f in res_utf8["findings"]))

            # Restore manifest and verify invalid candidate_status without vendor/ is rejected.
            mdata = json.loads(orig_manifest)
            mdata["candidate_status"] = "deployable_ready"
            mdata["deployable"] = False
            mpath.write_text(json.dumps(mdata, indent=2, sort_keys=True) + "\n", encoding="utf-8")
            os.chmod(mpath, 0o640)
            res_status = ver.verify_release(dest)
            self.assertFalse(res_status["ok"])
            self.assertTrue(
                any(f["category"] == "invalid_candidate_status" for f in res_status["findings"]),
                res_status["findings"],
            )

            # installed.json with non-object root or duplicate keys must fail cleanly (no AttributeError).
            mpath.write_text(orig_manifest, encoding="utf-8")
            os.chmod(mpath, 0o640)
            composer_dir = dest / "backend-laravel/vendor/composer"
            composer_dir.mkdir(parents=True, mode=0o750)
            installed = composer_dir / "installed.json"
            for bad_inst in ['[]', '{"dev":false,"dev":true}', '{"dev":false,"x":NaN}']:
                installed.write_text(bad_inst, encoding="utf-8")
                os.chmod(installed, 0o640)
                res_inst = ver.verify_release(dest)
                self.assertFalse(res_inst["ok"], bad_inst)
                self.assertTrue(
                    any(f["category"] == "vendor_metadata_invalid" for f in res_inst["findings"]),
                    (bad_inst, res_inst["findings"]),
                )
            installed.unlink()
            composer_dir.rmdir()
            composer_dir.parent.rmdir()

            # Vite manifest duplicate keys / non-standard constant / non-object root rejected by packager.
            for bad_vite in [
                '{"index.html":{"file":"assets/a.js"},"index.html":{"file":"assets/b.js"}}',
                '{"index.html":{"file":"assets/a.js","size":NaN}}',
                '["assets/a.js"]',
            ]:
                bad_vman = base / "bad-vite.json"
                bad_vman.write_text(bad_vite, encoding="utf-8")
                with self.assertRaises(ValueError):
                    pkg.package_release(
                        repo_root=repo, frontend_build=build, dest=base / "rel-bad-vite", vite_manifest=bad_vman
                    )

            # Previous-release manifest duplicate keys / non-object root rejected before copying.
            mpath.write_text('{"schema_version":1,"schema_version":1,"vite_manifest_verified":true,"files":[]}', encoding="utf-8")
            os.chmod(mpath, 0o640)
            with self.assertRaises(ValueError):
                pkg.package_release(
                    repo_root=repo,
                    frontend_build=build,
                    dest=base / "rel-bad-prev",
                    vite_manifest=vman,
                    previous_release=dest,
                )

            # composer.lock duplicate keys rejected by packager.
            lock_path = repo / "backend-laravel/composer.lock"
            orig_lock = lock_path.read_text(encoding="utf-8")
            lock_path.write_text('{"content-hash":"a","content-hash":"b","packages":[],"packages-dev":[]}', encoding="utf-8")
            with self.assertRaises(ValueError):
                pkg.package_release(
                    repo_root=repo, frontend_build=build, dest=base / "rel-bad-lock", vite_manifest=vman
                )
            lock_path.write_text(orig_lock, encoding="utf-8")

            # Verify deploy/apache/README.md updated reference to release/public/.
            apache_doc = (DEPLOY_ROOT / "apache/README.md").read_text(encoding="utf-8")
            self.assertIn("pointed solely at `release/public/`", apache_doc)
            self.assertNotIn("pointed solely at `frontend/`", apache_doc)


if __name__ == "__main__":
    unittest.main()
