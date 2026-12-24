#!/usr/bin/env python3
"""Allowlist-based isolated production release packager for MallVerse.

Assembles an explicitly non-deployable release candidate when a clean
production-only Composer vendor directory is unavailable offline.
Assumes a trusted, stable source filesystem during execution (descriptor-based
O_NOFOLLOW/fstat checks reduce symlink and swap exposure, but cannot prevent
arbitrary concurrent modification by an adversary with write access to the
source tree). Never modifies the source repository, live env files, storage,
limiter state, or frontend/dist, and never deletes arbitrary caller-supplied
directories.
"""

from __future__ import annotations

import argparse
import hashlib
import importlib.util
import json
import os
import re
import shutil
import stat
import subprocess
import sys
import uuid
from pathlib import Path

PREMIUM_FILE_RE = re.compile(
    r"^premium-(?:smartphone|laptop|tablet|smartwatch|earbuds|television|monitor)(?:[.-]|$)",
    re.IGNORECASE,
)
HASHED_ASSET_RE = re.compile(r"^assets/[A-Za-z0-9._-]+-[A-Za-z0-9_-]{8}\.(?:js|mjs|css|webp|woff2)$")
FORBIDDEN_NAMES = {".premium-preview", "__premium-preview", ".git", ".env", "node_modules", ".pgdata", ".pgsocket"}
FORBIDDEN_EXTS = {".map", ".sql", ".dump", ".backup", ".bak", ".key", ".pem", ".crt", ".log", ".sqlite", ".sqlite3"}

FRONTEND_ALLOWLIST_FILES = ("index.html",)
FRONTEND_ALLOWLIST_DIRS = ("assets", "models", "textures")
PUBLIC_DIR_EXTS = {
    "assets": {".js", ".mjs", ".css", ".webp", ".woff2"},
    "models": {".glb"},
    "textures": {".jpg", ".jpeg", ".png", ".webp", ".hdr"},
}

LARAVEL_ALLOWLIST_FILES = ("artisan", "composer.json", "composer.lock")
LARAVEL_ALLOWLIST_SUBPATHS = ("bootstrap/app.php", "bootstrap/providers.php", "public/index.php")
LARAVEL_ALLOWLIST_DIRS = ("app", "config", "resources", "routes")

DEPLOY_PUBLIC_ERROR_DIR = "error-pages"
DEPLOY_PRIVATE_FILES = (
    "apache/README.md",
    "env/production.env.example",
    "nginx/mallverse.conf.template",
    "nginx/snippets/mallverse-doc-headers.conf",
    "nginx/snippets/mallverse-mime.types",
    "nginx/snippets/mallverse-proxy-strip.conf",
    "php/mallverse-fpm.conf.template",
    "php/mallverse.ini.template",
    "README.md",
)
DEPLOY_ERROR_FILES = ("400.html", "403.html", "404.html", "50x.html")


def open_regular_nofollow(path: Path) -> tuple[int, os.stat_result]:
    """Open path without following symlinks and verify regular single-link file."""
    info = os.lstat(path)
    if stat.S_ISLNK(info.st_mode) or not stat.S_ISREG(info.st_mode):
        raise ValueError(f"Source is not a regular non-symlink file: {path.name}")
    if info.st_nlink != 1:
        raise ValueError(f"Source has multiple hard links (st_nlink={info.st_nlink}): {path.name}")
    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_CLOEXEC", 0)
    fd = os.open(path, flags)
    try:
        fst = os.fstat(fd)
        if not stat.S_ISREG(fst.st_mode):
            raise ValueError(f"Opened descriptor is not a regular file: {path.name}")
        if fst.st_nlink != 1:
            raise ValueError(f"Opened file has multiple hard links: {path.name}")
        return fd, fst
    except Exception:
        os.close(fd)
        raise


def read_regular_bytes(path: Path) -> tuple[bytes, os.stat_result]:
    fd, fst = open_regular_nofollow(path)
    try:
        chunks: list[bytes] = []
        total = 0
        while True:
            chunk = os.read(fd, 65536)
            if not chunk:
                break
            chunks.append(chunk)
            total += len(chunk)
        if total != fst.st_size:
            raise ValueError(f"File size changed during read: {path.name}")
        return b"".join(chunks), fst
    finally:
        os.close(fd)


def sha256_file(path: Path) -> str:
    fd, _ = open_regular_nofollow(path)
    digest = hashlib.sha256()
    try:
        while True:
            chunk = os.read(fd, 65536)
            if not chunk:
                break
            digest.update(chunk)
        return digest.hexdigest()
    finally:
        os.close(fd)


def check_no_symlinks_ancestors(path: Path, *, label: str, must_exist: bool) -> None:
    if not path.is_absolute() or ".." in path.parts or "." in path.parts:
        raise ValueError(f"{label} must be an absolute normalized path without dot segments.")
    chain: list[Path] = []
    cur = path
    while True:
        chain.append(cur)
        if cur.parent == cur:
            break
        cur = cur.parent
    for entry in reversed(chain):
        try:
            info = os.lstat(entry)
        except FileNotFoundError:
            if must_exist or entry != path:
                raise ValueError(f"{label} path component does not exist: {entry.name}")
            return
        if stat.S_ISLNK(info.st_mode) or not stat.S_ISDIR(info.st_mode):
            raise ValueError(f"{label} contains a symlink or non-directory component.")


def assert_safe_relative_name(name: str) -> None:
    low = name.lower()
    if low in FORBIDDEN_NAMES or low.startswith("."):
        raise ValueError(f"Forbidden hidden/private/preview entry encountered: {name}")
    if PREMIUM_FILE_RE.match(name):
        raise ValueError(f"Forbidden premium asset filename encountered: {name}")
    if Path(name).suffix.lower() in FORBIDDEN_EXTS:
        raise ValueError(f"Forbidden file extension encountered: {name}")


def write_regular_exclusive(dst: Path, data: bytes, mode: int) -> None:
    dst.parent.mkdir(parents=True, exist_ok=True)
    flags = (
        os.O_WRONLY
        | os.O_CREAT
        | os.O_EXCL
        | getattr(os, "O_NOFOLLOW", 0)
        | getattr(os, "O_CLOEXEC", 0)
    )
    fd = os.open(dst, flags, mode)
    try:
        view = memoryview(data)
        written = 0
        while written < len(view):
            written += os.write(fd, view[written:])
        os.fchmod(fd, mode)
    finally:
        os.close(fd)


def copy_regular_file(src: Path, dst: Path, mode: int, *, src_root: Path) -> tuple[str, int]:
    check_no_symlinks_ancestors(src.parent, label="Source parent", must_exist=True)
    resolved_root = src_root.resolve(strict=True)
    try:
        resolved = src.resolve(strict=True)
    except FileNotFoundError as exc:
        raise ValueError(f"Required source file is missing: {src.name}") from exc
    if not resolved.is_relative_to(resolved_root):
        raise ValueError(f"Source escapes allowed root: {src.name}")
    data, fst = read_regular_bytes(src)
    # Re-confirm parent chain did not turn into a symlink while reading.
    if not src.resolve(strict=True).is_relative_to(resolved_root):
        raise ValueError(f"Source escaped allowed root during copy: {src.name}")
    write_regular_exclusive(dst, data, mode)
    return hashlib.sha256(data).hexdigest(), fst.st_size


def copy_allowlisted_tree(
    src_dir: Path,
    dst_dir: Path,
    *,
    src_root: Path,
    dir_mode: int,
    file_mode: int,
    allowed_exts: set[str] | None = None,
) -> None:
    info = os.lstat(src_dir)
    if stat.S_ISLNK(info.st_mode) or not stat.S_ISDIR(info.st_mode):
        raise ValueError(f"Source directory is a symlink or non-directory: {src_dir.name}")
    dst_dir.mkdir(parents=True, exist_ok=True)
    os.chmod(dst_dir, dir_mode)
    for dirpath, dirnames, filenames in os.walk(src_dir, followlinks=False):
        cur = Path(dirpath)
        rel_dir = cur.relative_to(src_dir)
        target_dir = dst_dir / rel_dir
        target_dir.mkdir(parents=True, exist_ok=True)
        os.chmod(target_dir, dir_mode)
        for dname in sorted(dirnames):
            assert_safe_relative_name(dname)
            dpath = cur / dname
            dinfo = os.lstat(dpath)
            if stat.S_ISLNK(dinfo.st_mode) or not stat.S_ISDIR(dinfo.st_mode):
                raise ValueError(f"Directory tree contains symlink or non-directory: {dname}")
            if allowed_exts is not None and Path(dname).suffix.lower() in allowed_exts:
                raise ValueError(f"Asset-extension directory name is forbidden: {dname}")
        for fname in sorted(filenames):
            assert_safe_relative_name(fname)
            if allowed_exts is not None and Path(fname).suffix.lower() not in allowed_exts:
                raise ValueError(f"Unexpected file extension in allowlisted tree: {fname}")
            fpath = cur / fname
            copy_regular_file(fpath, target_dir / fname, file_mode, src_root=src_root)


def load_vite_emitted_set(vite_manifest_path: Path | None) -> set[str]:
    if vite_manifest_path is None:
        return set()
    raw, _ = read_regular_bytes(vite_manifest_path)
    load_strict = _load_verifier_module().load_json_strict
    try:
        data = load_strict(raw, expect_object=True)
    except (UnicodeDecodeError, ValueError, json.JSONDecodeError) as exc:
        raise ValueError("Vite manifest failed strict JSON parsing.") from exc
    emitted: set[str] = set()
    for entry in data.values():
        if not isinstance(entry, dict):
            continue
        if isinstance(entry.get("file"), str):
            emitted.add(entry["file"])
        for key in ("css", "assets"):
            values = entry.get(key, [])
            if isinstance(values, list):
                for item in values:
                    if isinstance(item, str):
                        emitted.add(item)
    return emitted


def inspect_git_metadata(repo_root: Path) -> dict[str, object]:
    head = subprocess.run(
        ["git", "-C", str(repo_root), "rev-parse", "HEAD"],
        check=True,
        capture_output=True,
        text=True,
    ).stdout.strip()
    porcelain = subprocess.run(
        ["git", "-C", str(repo_root), "status", "--porcelain", "-z", "-uall"],
        check=True,
        capture_output=True,
    ).stdout

    changes: list[dict[str, object]] = []
    tokens = porcelain.split(b"\x00")
    idx = 0
    while idx < len(tokens):
        tok = tokens[idx]
        idx += 1
        if not tok:
            continue
        status = tok[:2].decode("ascii", errors="replace")
        rel = tok[3:].decode("utf-8", errors="surrogateescape")
        orig_rel: str | None = None
        if "R" in status or "C" in status:
            if idx < len(tokens) and tokens[idx]:
                orig_rel = tokens[idx].decode("utf-8", errors="surrogateescape")
                idx += 1
        entry: dict[str, object] = {"status": status, "path": rel}
        if orig_rel is not None:
            entry["original_path"] = orig_rel
        path = repo_root / rel
        try:
            info = os.lstat(path)
        except OSError:
            info = None
        if info is not None and stat.S_ISREG(info.st_mode) and not stat.S_ISLNK(info.st_mode) and info.st_nlink == 1:
            entry["sha256"] = sha256_file(path)
        changes.append(entry)

    changes.sort(key=lambda item: str(item["path"]))
    return {
        "source_commit": head,
        "dirty_working_tree": bool(changes),
        "reproducible_from_head_only": not bool(changes),
        "uncommitted_changes": changes,
    }


def inspect_composer_dependencies(laravel_root: Path) -> dict[str, object]:
    raw, _ = read_regular_bytes(laravel_root / "composer.lock")
    load_strict = _load_verifier_module().load_json_strict
    try:
        lock = load_strict(raw, expect_object=True)
    except (UnicodeDecodeError, ValueError, json.JSONDecodeError) as exc:
        raise ValueError("composer.lock failed strict JSON parsing.") from exc
    runtime = sorted(f"{pkg['name']}:{pkg['version']}" for pkg in lock.get("packages", []))
    dev_count = len(lock.get("packages-dev", []))
    return {
        "lock_content_hash": lock.get("content-hash"),
        "runtime_package_count": len(runtime),
        "dev_package_count": dev_count,
        "vendor_included": False,
        "vendor_status": "excluded_requires_production_install",
        "required_runtime_packages": runtime,
        "provisioning_command": (
            "composer install --no-dev --no-scripts --prefer-dist "
            "--no-interaction --optimize-autoloader"
        ),
        "provisioning_steps": [
            "composer check-platform-reqs --lock --no-dev",
            "composer install --no-dev --no-scripts --prefer-dist --no-interaction --optimize-autoloader",
            "LARAVEL_STORAGE_PATH=/srv/mallverse/shared/storage php artisan package:discover --ansi",
            "LARAVEL_STORAGE_PATH=/srv/mallverse/shared/storage php artisan config:cache",
            "Apply final read-only permissions (0750 dirs / 0640 files, artisan 0750; never chmod 777)",
            "Verify vendor/composer/installed.json records dev=false and matches composer.lock runtime packages",
        ],
    }


def _load_verifier_module():
    verifier_path = Path(__file__).with_name("verify_release.py")
    spec = importlib.util.spec_from_file_location("mallverse_verify_release", verifier_path)
    if spec is None or spec.loader is None:
        raise RuntimeError("Unable to load sibling verify_release.py.")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def retain_previous_hashed_assets(
    previous_release: Path,
    stage_public: Path,
    current_hashes: dict[str, str],
) -> tuple[set[str], list[str]]:
    """Retain ONLY verified immutable hashed assets from a trusted previous release.

    Note: unsigned manifest flags alone are not cryptographic provenance;
    operators must pass only a controlled, trusted previous release directory.
    """
    check_no_symlinks_ancestors(previous_release, label="Previous release", must_exist=True)
    prev_root = previous_release / "public"
    check_no_symlinks_ancestors(prev_root, label="Previous release public root", must_exist=True)
    prev_assets_dir = prev_root / "assets"
    check_no_symlinks_ancestors(prev_assets_dir, label="Previous release assets dir", must_exist=True)

    verifier = _load_verifier_module()
    manifest_file = previous_release / "release-manifest.json"
    manifest_raw, _ = read_regular_bytes(manifest_file)
    try:
        prev_manifest = verifier.load_json_strict(manifest_raw, expect_object=True)
    except (UnicodeDecodeError, ValueError, json.JSONDecodeError) as exc:
        raise ValueError("Previous release manifest failed strict JSON parsing.") from exc
    if prev_manifest.get("schema_version") != 1:
        raise ValueError("Previous release manifest schema is invalid.")
    if prev_manifest.get("vite_manifest_verified") is not True:
        raise ValueError("Previous release lacks verified Vite bundler provenance.")

    # Independently validate entire previous release structure, modes, links, and exclusions
    # before reading or copying any asset bytes from it.
    prev_check = verifier.verify_release(previous_release)
    if not prev_check["ok"]:
        categories = sorted({f["category"] for f in prev_check["findings"]})
        raise ValueError(f"Previous release failed integrity verification: {', '.join(categories)}")

    retained: set[str] = set()
    deduped: list[str] = []
    resolved_prev_root = prev_root.resolve(strict=True)
    resolved_prev_assets = prev_assets_dir.resolve(strict=True)

    for item in prev_manifest.get("files", []):
        if not isinstance(item, dict):
            raise ValueError("Previous release manifest contains invalid file entry.")
        if item.get("classification") != "public":
            continue
        asset_class = item.get("asset_class")
        if asset_class not in {"immutable_hashed", "retained_previous_immutable"}:
            continue
        if asset_class == "immutable_hashed" and item.get("bundler_emitted") is not True:
            raise ValueError("Previous release immutable asset lacks bundler_emitted provenance.")
        if asset_class == "retained_previous_immutable" and item.get("retained_from_previous") is not True:
            raise ValueError("Previous release retained asset lacks retained_from_previous provenance.")

        rel = item.get("path", "")
        if not isinstance(rel, str) or not rel.startswith("public/assets/"):
            raise ValueError(f"Previous release asset path outside public/assets/: {rel!r}")
        pub_rel = rel[len("public/"):]
        if "\\" in pub_rel or ".." in Path(pub_rel).parts or "." in Path(pub_rel).parts:
            raise ValueError(f"Previous release asset path contains traversal: {pub_rel}")
        if not HASHED_ASSET_RE.match(pub_rel):
            raise ValueError(f"Previous release asset failed hashed-asset policy: {pub_rel}")
        assert_safe_relative_name(Path(pub_rel).name)

        src = prev_root / pub_rel
        # Validate symlink/hard-link/containment strictly BEFORE opening or hashing bytes.
        check_no_symlinks_ancestors(src.parent, label="Previous asset parent", must_exist=True)
        resolved_src = src.resolve(strict=True)
        if not resolved_src.is_relative_to(resolved_prev_root) or not resolved_src.is_relative_to(resolved_prev_assets):
            raise ValueError(f"Previous release asset escapes public/assets/: {pub_rel}")
        data, fst = read_regular_bytes(src)
        src_hash = hashlib.sha256(data).hexdigest()
        if fst.st_size != item.get("size") or src_hash != item.get("sha256"):
            raise ValueError(f"Previous release asset integrity mismatch: {pub_rel}")
        if pub_rel in current_hashes:
            if current_hashes[pub_rel] != src_hash:
                raise ValueError(f"Conflicting content for hashed asset filename: {pub_rel}")
            deduped.append(pub_rel)
            continue
        write_regular_exclusive(stage_public / pub_rel, data, 0o644)
        retained.add(pub_rel)
    return retained, sorted(deduped)


def normalize_tree_permissions(root: Path, dir_mode: int, file_mode: int) -> None:
    os.chmod(root, dir_mode)
    for dirpath, dirnames, filenames in os.walk(root, followlinks=False):
        cur = Path(dirpath)
        for d in dirnames:
            os.chmod(cur / d, dir_mode)
        for f in filenames:
            os.chmod(cur / f, file_mode)


def package_release(
    *,
    repo_root: Path,
    frontend_build: Path,
    dest: Path,
    vite_manifest: Path | None = None,
    previous_release: Path | None = None,
    _inject_failure: bool = False,
) -> dict[str, object]:
    check_no_symlinks_ancestors(repo_root, label="Repository root", must_exist=True)
    check_no_symlinks_ancestors(frontend_build, label="Frontend build", must_exist=True)
    check_no_symlinks_ancestors(dest, label="Destination", must_exist=False)

    resolved_repo = repo_root.resolve(strict=True)
    resolved_build = frontend_build.resolve(strict=True)
    dest_parent = dest.parent.resolve(strict=True)
    resolved_dest = dest_parent / dest.name

    if resolved_dest.is_relative_to(resolved_repo):
        raise ValueError("Destination must not be inside the source repository.")
    if resolved_dest.is_relative_to(resolved_build) or resolved_build.is_relative_to(resolved_dest):
        raise ValueError("Destination must not overlap the frontend build directory.")
    if dest.exists() or os.path.islink(dest):
        dinfo = os.lstat(dest)
        if stat.S_ISLNK(dinfo.st_mode) or not stat.S_ISDIR(dinfo.st_mode) or any(dest.iterdir()):
            raise ValueError("Destination already exists and is not an empty directory.")

    # Reject unexpected top-level entries inside frontend build (allow optional .vite-manifest.json).
    allowed_build_entries = set(FRONTEND_ALLOWLIST_FILES) | set(FRONTEND_ALLOWLIST_DIRS) | {".vite-manifest.json"}
    for entry in sorted(frontend_build.iterdir()):
        if entry.name not in allowed_build_entries:
            raise ValueError(f"Unexpected entry in frontend build directory: {entry.name}")

    emitted_set = load_vite_emitted_set(vite_manifest)
    laravel_root = repo_root / "backend-laravel"
    deploy_root = repo_root / "deploy"

    stage = dest_parent / f".mallverse-stage-{uuid.uuid4().hex}"
    stage.mkdir(mode=0o755)
    try:
        stage_public = stage / "public"
        stage_public.mkdir(mode=0o755)
        for fname in FRONTEND_ALLOWLIST_FILES:
            copy_regular_file(frontend_build / fname, stage_public / fname, 0o644, src_root=frontend_build)
        for dname in FRONTEND_ALLOWLIST_DIRS:
            copy_allowlisted_tree(
                frontend_build / dname,
                stage_public / dname,
                src_root=frontend_build,
                dir_mode=0o755,
                file_mode=0o644,
                allowed_exts=PUBLIC_DIR_EXTS[dname],
            )

        current_pub_hashes = {
            str(p.relative_to(stage_public)).replace("\\", "/"): sha256_file(p)
            for p in stage_public.rglob("*")
            if p.is_file()
        }
        retained_assets: set[str] = set()
        deduped_assets: list[str] = []
        if previous_release is not None:
            retained_assets, deduped_assets = retain_previous_hashed_assets(
                previous_release, stage_public, current_pub_hashes
            )

        # Stage private Laravel application code (explicit allowlist; vendor excluded).
        stage_laravel = stage / "backend-laravel"
        stage_laravel.mkdir(mode=0o750)
        for fname in LARAVEL_ALLOWLIST_FILES:
            mode = 0o750 if fname == "artisan" else 0o640
            copy_regular_file(laravel_root / fname, stage_laravel / fname, mode, src_root=laravel_root)
        for rel in LARAVEL_ALLOWLIST_SUBPATHS:
            copy_regular_file(laravel_root / rel, stage_laravel / rel, 0o640, src_root=laravel_root)
        for dname in LARAVEL_ALLOWLIST_DIRS:
            copy_allowlisted_tree(
                laravel_root / dname,
                stage_laravel / dname,
                src_root=laravel_root,
                dir_mode=0o750,
                file_mode=0o640,
            )
        # Empty release-specific bootstrap/cache (populated only during target release provisioning).
        (stage_laravel / "bootstrap" / "cache").mkdir(parents=True, exist_ok=True)
        for dpath in stage_laravel.rglob("*"):
            if dpath.is_dir():
                os.chmod(dpath, 0o750)

        # Stage approved deployment templates (fail closed if ANY required file is missing).
        stage_deploy = stage / "deploy"
        stage_deploy.mkdir(mode=0o750)
        for rel in DEPLOY_PRIVATE_FILES:
            src = deploy_root / rel
            copy_regular_file(src, stage_deploy / rel, 0o640, src_root=deploy_root)
        for dpath in stage_deploy.rglob("*"):
            if dpath.is_dir():
                os.chmod(dpath, 0o750)
        err_dst = stage_deploy / DEPLOY_PUBLIC_ERROR_DIR
        err_dst.mkdir(parents=True, exist_ok=True)
        os.chmod(err_dst, 0o755)
        for fname in DEPLOY_ERROR_FILES:
            copy_regular_file(deploy_root / DEPLOY_PUBLIC_ERROR_DIR / fname, err_dst / fname, 0o644, src_root=deploy_root)

        if _inject_failure:
            raise RuntimeError("Injected staging failure")

        # Normalize public permissions strictly to 0755 dirs / 0644 files.
        normalize_tree_permissions(stage_public, 0o755, 0o644)

        file_entries = []
        for path in sorted(p for p in stage.rglob("*") if p.is_file()):
            rel = str(path.relative_to(stage)).replace("\\", "/")
            st = os.lstat(path)
            is_pub = rel.startswith("public/") or rel.startswith("deploy/error-pages/")
            pub_rel = rel[len("public/"):] if rel.startswith("public/") else None
            bundler_emitted = False
            asset_class = "private_app" if not is_pub else "error_page"
            retained = False
            if pub_rel is not None:
                if pub_rel == "index.html":
                    bundler_emitted = True
                    asset_class = "html_revalidate"
                elif pub_rel in retained_assets:
                    retained = True
                    asset_class = "retained_previous_immutable"
                elif pub_rel in emitted_set:
                    if not HASHED_ASSET_RE.match(pub_rel):
                        raise ValueError(f"Bundler-emitted asset does not match hashed-asset allowlist: {pub_rel}")
                    bundler_emitted = True
                    asset_class = "immutable_hashed"
                else:
                    asset_class = "unhashed_revalidate"
            file_entries.append(
                {
                    "path": rel,
                    "size": st.st_size,
                    "sha256": sha256_file(path),
                    "mode": f"{st.st_mode & 0o777:04o}",
                    "classification": "public" if is_pub else "private",
                    "asset_class": asset_class,
                    "bundler_emitted": bundler_emitted,
                    "retained_from_previous": retained,
                }
            )

        manifest = {
            "schema_version": 1,
            **inspect_git_metadata(repo_root),
            "build_mode": "production",
            "vite_manifest_verified": vite_manifest is not None,
            "candidate_status": "incomplete_missing_production_vendor",
            "deployable": False,
            "dependencies": inspect_composer_dependencies(laravel_root),
            "deduplicated_previous_assets": deduped_assets,
            "files": file_entries,
        }
        manifest_bytes = (json.dumps(manifest, indent=2, sort_keys=True) + "\n").encode("utf-8")
        write_regular_exclusive(stage / "release-manifest.json", manifest_bytes, 0o640)

        # Re-validate destination parent and empty destination immediately before publication.
        check_no_symlinks_ancestors(dest_parent, label="Destination parent", must_exist=True)
        try:
            dest_info = os.lstat(dest)
        except FileNotFoundError:
            dest_info = None
        if dest_info is not None:
            if stat.S_ISLNK(dest_info.st_mode) or not stat.S_ISDIR(dest_info.st_mode):
                raise ValueError("Destination changed to a symlink or non-directory before publication.")
            if any(dest.iterdir()):
                raise ValueError("Destination became non-empty before publication.")
            os.rmdir(dest)
        os.rename(stage, dest)
        return manifest
    except Exception:
        shutil.rmtree(stage, ignore_errors=True)
        raise


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Package an isolated MallVerse release candidate.")
    parser.add_argument("--repo-root", required=True, type=Path)
    parser.add_argument("--frontend-build", required=True, type=Path)
    parser.add_argument("--dest", required=True, type=Path)
    parser.add_argument("--vite-manifest", type=Path, default=None)
    parser.add_argument("--previous-release", type=Path, default=None)
    args = parser.parse_args(argv)
    manifest = package_release(
        repo_root=args.repo_root,
        frontend_build=args.frontend_build,
        dest=args.dest,
        vite_manifest=args.vite_manifest,
        previous_release=args.previous_release,
    )
    print(
        json.dumps(
            {
                "status": manifest["candidate_status"],
                "deployable": manifest["deployable"],
                "file_count": len(manifest["files"]),
                "dirty_working_tree": manifest["dirty_working_tree"],
                "dest": str(args.dest),
            }
        )
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
