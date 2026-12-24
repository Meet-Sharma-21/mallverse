#!/usr/bin/env python3
"""Offline integrity, permission, asset-classification, and isolation verifier.

Limits (do not over-claim):
- An unsigned release-manifest.json checks integrity against accidental or
  partial tampering only; it does NOT provide cryptographic authenticity
  against an attacker able to modify both the package and its manifest.
- Streaming regex scanning cannot guarantee detection of every secret format.
- Exact SHA-256 and filename matching cannot prove absence of arbitrary
  derived or re-encoded premium imagery.
- Validation assumes a trusted, stable filesystem during verification.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import stat
import sys
from pathlib import Path

PREMIUM_FILE_RE = re.compile(
    r"premium-(?:smartphone|laptop|tablet|smartwatch|earbuds|television|monitor)(?:\.glb|[.-])",
    re.IGNORECASE,
)
HASHED_ASSET_RE = re.compile(r"^assets/[A-Za-z0-9._-]+-[A-Za-z0-9_-]{8}\.(?:js|mjs|css|webp|woff2)$")
FORBIDDEN_NAMES = {".premium-preview", "__premium-preview", ".git", ".env", "node_modules", ".pgdata", ".pgsocket"}
FORBIDDEN_EXTS = {".map", ".sql", ".dump", ".backup", ".bak", ".key", ".pem", ".crt", ".log", ".sqlite", ".sqlite3"}
FORBIDDEN_PUBLIC_EXTS = {".php", ".php3", ".php4", ".php5", ".php7", ".php8", ".phtml", ".phar", ".sh", ".py", ".pl", ".rb", ".env"}
ASSET_EXTS_SET = {".js", ".mjs", ".css", ".webp", ".woff2", ".glb", ".jpg", ".jpeg", ".png", ".hdr"}

ALLOWED_TOP_ENTRIES = {"public", "backend-laravel", "deploy", "release-manifest.json"}
REQUIRED_DIRS = {
    "public",
    "public/assets",
    "public/models",
    "public/textures",
    "backend-laravel",
    "backend-laravel/app",
    "backend-laravel/bootstrap",
    "backend-laravel/bootstrap/cache",
    "backend-laravel/config",
    "backend-laravel/public",
    "backend-laravel/resources",
    "backend-laravel/routes",
    "deploy",
    "deploy/error-pages",
}
EMPTY_REQUIRED_DIRS = {"backend-laravel/bootstrap/cache"}

PUBLIC_ROOT_FILES = {"public/index.html"}
PUBLIC_DIR_EXTS = {
    "public/assets": {".js", ".mjs", ".css", ".webp", ".woff2"},
    "public/models": {".glb"},
    "public/textures": {".jpg", ".jpeg", ".png", ".webp", ".hdr"},
}
LARAVEL_ALLOWED_FILES = {
    "backend-laravel/artisan",
    "backend-laravel/composer.json",
    "backend-laravel/composer.lock",
    "backend-laravel/bootstrap/app.php",
    "backend-laravel/bootstrap/providers.php",
    "backend-laravel/public/index.php",
}
LARAVEL_ALLOWED_DIR_EXTS = {
    "backend-laravel/app": {".php"},
    "backend-laravel/config": {".php"},
    "backend-laravel/routes": {".php"},
    "backend-laravel/resources": {".php", ".css", ".js", ".txt"},
}
DEPLOY_ALLOWED_PRIVATE_FILES = {
    "deploy/apache/README.md",
    "deploy/env/production.env.example",
    "deploy/nginx/mallverse.conf.template",
    "deploy/nginx/snippets/mallverse-doc-headers.conf",
    "deploy/nginx/snippets/mallverse-mime.types",
    "deploy/nginx/snippets/mallverse-proxy-strip.conf",
    "deploy/php/mallverse-fpm.conf.template",
    "deploy/php/mallverse.ini.template",
    "deploy/README.md",
}
DEPLOY_ALLOWED_ERROR_FILES = {
    "deploy/error-pages/400.html",
    "deploy/error-pages/403.html",
    "deploy/error-pages/404.html",
    "deploy/error-pages/50x.html",
}

ALLOWED_ASSET_CLASSES = {
    "private_app",
    "error_page",
    "html_revalidate",
    "immutable_hashed",
    "retained_previous_immutable",
    "unhashed_revalidate",
}
TEXT_SCAN_EXTS = {
    ".html", ".htm", ".js", ".mjs", ".css", ".php", ".json", ".conf", ".ini",
    ".example", ".env", ".template", ".md", ".txt", ".types", ".yml", ".yaml",
    ".xml", ".sh", ".py", ".ts", ".tsx", ".svg",
}
STREAM_CHUNK_BYTES = 262_144
STREAM_OVERLAP_CHARS = 4_096

SECRET_PATTERNS = {
    "app_key_value": re.compile(
        r"(?m)^[ \t]*(?:export[ \t]+)?APP_KEY[ \t]*=[ \t]*['\"]?(?!\$\{?[A-Za-z_])[^\s#'\"]+"
    ),
    "private_key_block": re.compile(r"-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----"),
    "populated_db_password": re.compile(
        r"(?m)^[ \t]*(?:export[ \t]+)?DB_PASSWORD[ \t]*=[ \t]*['\"]?(?!\$\{?[A-Za-z_])[^\s#'\"]+"
    ),
    "db_url_credentials": re.compile(
        r"\b(?:postgres(?:ql)?|mysql|mariadb|redis|rediss|mongodb(?:\+srv)?)://[^/\s:@'\"`]+:[^/\s@'\"`]+@",
        re.IGNORECASE,
    ),
    "aws_access_key": re.compile(r"\b(?:AKIA|ASIA|ABIA|ACCA)[0-9A-Z]{16}\b"),
    "generic_credential_assignment": re.compile(
        r"(?m)^[ \t]*(?:export[ \t]+)?(?:[A-Z][A-Z0-9_]*?(?:_SECRET|_TOKEN|_API_KEY|_ACCESS_KEY|_PRIVATE_KEY|_PASSWD|_PASSWORD)"
        r"|SECRET|TOKEN|API_KEY|PASSWORD)[ \t]*=[ \t]*['\"]?"
        r"(?!\$\{?[A-Za-z_]|getenv\b|env\b|null\b|false\b|true\b|none\b|__[A-Z0-9_]+__['\"]?$|\*+)"
        r"[^\s#'\",;]{8,}"
    ),
}
YAML_SECRET_RE = re.compile(
    r"(?im)^[ \t]*(?:password|passwd|secret|api_key|access_key|auth_token|app_key)[ \t]*:[ \t]*['\"]?"
    r"(?!\$\{?[A-Za-z_]|null\b|false\b|true\b|none\b|~|\*+|__[A-Z0-9_]+__['\"]?$)[^\s#'\"]{8,}"
)
DEV_URL_PATTERNS = re.compile(r"(?:127\.0\.0\.1:(?:8000|8001|55432)|localhost:5173|127\.0\.0\.1:5173)")
LOCAL_FS_PATTERNS = re.compile(r"(?:/Users/[A-Za-z0-9._-]+|/home/[A-Za-z0-9._-]+)")
BARE_PREVIEW_CONSTANT_RE = re.compile(r"['\"`]__premium-preview/?['\"`]")
# Narrowly scoped exemptions strictly for intentional denylist/documentation strings
# (these files are STILL scanned for secrets, dev URLs, and local filesystem paths).
PREMIUM_DENYLIST_ALLOW_FILES = {
    "backend-laravel/app/Catalogue/CatalogueMedia.php",
    "deploy/apache/README.md",
    "deploy/nginx/mallverse.conf.template",
    "deploy/README.md",
}
EXPECTED_STANDARD_GLB_COUNT = 17
INCOMPLETE_CANDIDATE_STATUS = "incomplete_missing_production_vendor"
MANIFEST_HEX_RE = re.compile(r"\A[0-9a-f]{64}\Z")
MANIFEST_MODE_RE = re.compile(r"\A0[0-7]{3}\Z")


def _reject_duplicate_keys(pairs: list[tuple[str, object]]) -> dict[str, object]:
    obj: dict[str, object] = {}
    for key, value in pairs:
        if key in obj:
            raise ValueError("Duplicate JSON key rejected.")
        obj[key] = value
    return obj


def _reject_non_standard_constant(_token: str) -> object:
    raise ValueError("Non-standard JSON constant rejected.")


def load_json_strict(raw: str | bytes, *, expect_object: bool = True) -> object:
    """Parse JSON strictly, rejecting duplicate keys and non-standard constants."""
    text = raw.decode("utf-8") if isinstance(raw, (bytes, bytearray)) else raw
    parsed = json.loads(
        text,
        object_pairs_hook=_reject_duplicate_keys,
        parse_constant=_reject_non_standard_constant,
    )
    if expect_object and not isinstance(parsed, dict):
        raise ValueError("JSON root must be an object.")
    return parsed


def _open_regular_nofollow(path: Path) -> tuple[int, os.stat_result]:
    info = os.lstat(path)
    if stat.S_ISLNK(info.st_mode) or not stat.S_ISREG(info.st_mode):
        raise ValueError("not_regular_file")
    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_CLOEXEC", 0)
    fd = os.open(path, flags)
    try:
        fst = os.fstat(fd)
        if not stat.S_ISREG(fst.st_mode):
            raise ValueError("not_regular_file")
        return fd, fst
    except Exception:
        os.close(fd)
        raise


def sha256_file(path: Path) -> str:
    fd, _ = _open_regular_nofollow(path)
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


def check_ancestors_no_symlink(path: Path) -> list[str]:
    errors: list[str] = []
    if not path.is_absolute() or ".." in path.parts or "." in path.parts:
        return ["release_root_invalid_path"]
    cur = path
    chain: list[Path] = []
    while True:
        chain.append(cur)
        if cur.parent == cur:
            break
        cur = cur.parent
    for entry in reversed(chain):
        try:
            info = os.lstat(entry)
        except OSError:
            errors.append("release_root_inaccessible")
            return errors
        if stat.S_ISLNK(info.st_mode) or not stat.S_ISDIR(info.st_mode):
            errors.append("release_root_symlink_or_not_dir")
            return errors
    return errors


def load_premium_hashes(premium_dir: Path | None) -> set[str]:
    if premium_dir is None or not premium_dir.is_dir():
        return set()
    return {sha256_file(p) for p in premium_dir.glob("*.glb") if p.is_file() and not p.is_symlink()}


def _is_text_scannable(path: Path) -> bool:
    low = path.name.lower()
    if low == ".env" or low.startswith(".env.") or low.endswith(".env") or ".env." in low:
        return True
    return path.suffix.lower() in TEXT_SCAN_EXTS


def _scan_text_file(
    path: Path,
    rel: str,
    *,
    is_yaml: bool,
    add,
    warnings: list[dict[str, str]],
    denylist_hits: list[str],
) -> None:
    """Bounded streaming text scan so large text files are never silently skipped."""
    seen_categories: set[str] = set()

    def flag(sev: str, cat: str, detail: str) -> None:
        if cat not in seen_categories:
            seen_categories.add(cat)
            add(sev, cat, rel, detail)

    fd, _ = _open_regular_nofollow(path)
    try:
        tail = ""
        tail_starts_at_nl = True
        first = True
        while True:
            raw = os.read(fd, STREAM_CHUNK_BYTES)
            if not raw:
                break
            chunk = raw.decode("utf-8", errors="replace")
            combined = tail + chunk
            # Guard line-anchored regexes if the retained overlap starts mid-line.
            scan_buf = combined if (first or tail_starts_at_nl) else ("\x1e" + combined)
            first = False

            for secret_name, rx in SECRET_PATTERNS.items():
                if rx.search(scan_buf):
                    flag("CRITICAL", f"secret_{secret_name}", "Potential secret material detected (redacted).")
            if is_yaml and YAML_SECRET_RE.search(scan_buf):
                flag("CRITICAL", "secret_yaml_credential", "Potential YAML credential detected (redacted).")
            if PREMIUM_FILE_RE.search(combined) and rel not in PREMIUM_DENYLIST_ALLOW_FILES:
                flag("CRITICAL", "premium_filename_ref", "Reference to premium GLB filename detected.")
            if ".premium-preview" in combined and rel not in PREMIUM_DENYLIST_ALLOW_FILES:
                flag("HIGH", "premium_dir_ref", "Reference to .premium-preview directory detected.")
            if "__premium-preview" in combined:
                if rel in PREMIUM_DENYLIST_ALLOW_FILES:
                    if rel not in denylist_hits:
                        denylist_hits.append(rel)
                elif rel.startswith("public/assets/index-"):
                    stripped = BARE_PREVIEW_CONSTANT_RE.sub("", combined)
                    if "__premium-preview" in stripped:
                        flag("HIGH", "premium_route_ref", "Non-constant __premium-preview route reference detected.")
                    elif rel not in denylist_hits:
                        denylist_hits.append(rel)
                else:
                    flag("HIGH", "premium_route_ref", "Reference to __premium-preview route detected.")
            if DEV_URL_PATTERNS.search(combined):
                if rel.startswith("public/"):
                    flag("HIGH", "dev_backend_url_in_public", "Hardcoded dev backend URL in public artifact.")
                elif "dev_url_doc_or_comment" not in seen_categories:
                    seen_categories.add("dev_url_doc_or_comment")
                    warnings.append({"category": "dev_url_doc_or_comment", "path": rel, "detail": "Dev port string present outside public/."})
            if LOCAL_FS_PATTERNS.search(combined):
                flag("MEDIUM", "local_fs_path", "Private local filesystem path detected.")

            if len(combined) > STREAM_OVERLAP_CHARS:
                cut = len(combined) - STREAM_OVERLAP_CHARS
                tail_starts_at_nl = combined[cut - 1] == "\n"
                tail = combined[cut:]
            else:
                tail_starts_at_nl = True
                tail = combined
    finally:
        os.close(fd)


def _check_allowlisted_path(rel: str) -> tuple[bool, str | None]:
    """Independently classify rel against strict structural allowlists."""
    if rel in PUBLIC_ROOT_FILES:
        return True, "public"
    for prefix, exts in PUBLIC_DIR_EXTS.items():
        if rel.startswith(prefix + "/"):
            ext = Path(rel).suffix.lower()
            if ext in FORBIDDEN_PUBLIC_EXTS:
                return False, "forbidden_public_executable_or_env"
            if ext not in exts:
                return False, "disallowed_public_extension"
            return True, "public"
    if rel in DEPLOY_ALLOWED_ERROR_FILES:
        return True, "public"
    if rel in DEPLOY_ALLOWED_PRIVATE_FILES:
        return True, "private"
    if rel in LARAVEL_ALLOWED_FILES:
        return True, "private"
    for prefix, exts in LARAVEL_ALLOWED_DIR_EXTS.items():
        if rel.startswith(prefix + "/"):
            if Path(rel).suffix.lower() not in exts:
                return False, "disallowed_private_extension"
            return True, "private"
    if rel.startswith("public/"):
        ext = Path(rel).suffix.lower()
        if ext in FORBIDDEN_PUBLIC_EXTS:
            return False, "forbidden_public_executable_or_env"
        return False, "unauthorized_public_file"
    return False, "unauthorized_private_file"


def _validate_manifest_entry(entry: object, add) -> str | None:
    if not isinstance(entry, dict):
        add("HIGH", "invalid_manifest_entry", "release-manifest.json", "Manifest file entry is not an object.")
        return None
    rel = entry.get("path")
    if (
        not isinstance(rel, str)
        or not rel
        or rel.startswith("/")
        or "\\" in rel
        or ".." in Path(rel).parts
        or "." in Path(rel).parts
    ):
        add("HIGH", "invalid_manifest_path", str(rel), "Manifest contains invalid relative path.")
        return None
    size = entry.get("size")
    if isinstance(size, bool) or not isinstance(size, int) or size < 0:
        add("HIGH", "invalid_manifest_field", rel, "Invalid file size field in manifest.")
    sha = entry.get("sha256")
    if not isinstance(sha, str) or not MANIFEST_HEX_RE.match(sha):
        add("HIGH", "invalid_manifest_field", rel, "Invalid sha256 field in manifest.")
    mode = entry.get("mode")
    if not isinstance(mode, str) or not MANIFEST_MODE_RE.match(mode):
        add("HIGH", "invalid_manifest_field", rel, "Invalid mode field in manifest.")
    cls = entry.get("classification")
    if cls not in {"public", "private"}:
        add("HIGH", "invalid_manifest_field", rel, "Invalid classification field in manifest.")
    acls = entry.get("asset_class")
    if acls not in ALLOWED_ASSET_CLASSES:
        add("HIGH", "invalid_manifest_field", rel, "Invalid asset_class field in manifest.")
    if not isinstance(entry.get("bundler_emitted"), bool):
        add("HIGH", "invalid_manifest_field", rel, "Invalid bundler_emitted field in manifest.")
    if not isinstance(entry.get("retained_from_previous"), bool):
        add("HIGH", "invalid_manifest_field", rel, "Invalid retained_from_previous field in manifest.")
    return rel


def verify_release(release_dir: Path, *, premium_dir: Path | None = None) -> dict[str, object]:
    findings: list[dict[str, str]] = []
    warnings: list[dict[str, str]] = []

    def add(severity: str, category: str, path: str, detail: str) -> None:
        findings.append({"severity": severity, "category": category, "path": path, "detail": detail})

    for err in check_ancestors_no_symlink(release_dir):
        add("HIGH", err, str(release_dir), "Release root failed canonical directory validation.")
    if findings:
        return {"ok": False, "findings": findings, "warnings": warnings, "summary": {}}

    manifest_path = release_dir / "release-manifest.json"
    try:
        m_info = os.lstat(manifest_path)
    except OSError:
        add("HIGH", "manifest_missing", "release-manifest.json", "Missing release manifest.")
        return {"ok": False, "findings": findings, "warnings": warnings, "summary": {}}
    if stat.S_ISLNK(m_info.st_mode) or not stat.S_ISREG(m_info.st_mode):
        add("HIGH", "manifest_invalid_type", "release-manifest.json", "Manifest must be a regular non-symlink file.")
        return {"ok": False, "findings": findings, "warnings": warnings, "summary": {}}
    if m_info.st_nlink != 1:
        add("HIGH", "hard_link_found", "release-manifest.json", f"Manifest has st_nlink={m_info.st_nlink}.")
    manifest_mode = m_info.st_mode & 0o777
    if manifest_mode != 0o640:
        add("HIGH", "manifest_mode", "release-manifest.json", f"Expected 0640, got {manifest_mode:04o}.")
    if (release_dir / "public" / "release-manifest.json").exists():
        add("HIGH", "manifest_in_public", "public/release-manifest.json", "Manifest must stay outside public/.")

    try:
        manifest = load_json_strict(manifest_path.read_bytes(), expect_object=True)
    except (OSError, UnicodeDecodeError, ValueError, json.JSONDecodeError):
        add("HIGH", "manifest_parse_error", "release-manifest.json", "Manifest failed strict JSON parsing.")
        return {"ok": False, "findings": findings, "warnings": warnings, "summary": {}}
    if manifest.get("schema_version") != 1:
        add("HIGH", "manifest_schema", "release-manifest.json", "Unsupported manifest schema version.")
        return {"ok": False, "findings": findings, "warnings": warnings, "summary": {}}

    for bfield in ("dirty_working_tree", "reproducible_from_head_only", "deployable", "vite_manifest_verified"):
        if not isinstance(manifest.get(bfield), bool):
            add("HIGH", "manifest_schema", "release-manifest.json", f"Manifest field {bfield} must be boolean.")
    if manifest.get("build_mode") != "production":
        add("HIGH", "manifest_schema", "release-manifest.json", "Manifest build_mode must be 'production'.")

    vendor_dir = release_dir / "backend-laravel" / "vendor"
    vendor_present = vendor_dir.exists() or os.path.islink(vendor_dir)
    candidate_status = manifest.get("candidate_status")
    if vendor_present:
        if candidate_status == INCOMPLETE_CANDIDATE_STATUS:
            add("HIGH", "unexpected_vendor_dir", "backend-laravel/vendor", "Candidate claims vendor excluded but vendor/ exists.")
        installed = vendor_dir / "composer" / "installed.json"
        try:
            i_info = os.lstat(installed)
            if stat.S_ISLNK(i_info.st_mode) or not stat.S_ISREG(i_info.st_mode) or i_info.st_nlink != 1:
                add("HIGH", "vendor_metadata_invalid", "backend-laravel/vendor/composer/installed.json", "Invalid installed.json.")
            else:
                idata = load_json_strict(installed.read_bytes(), expect_object=True)
                if idata.get("dev") is not False:
                    add("HIGH", "vendor_contains_dev_or_unverified", "backend-laravel/vendor/composer/installed.json", "vendor/ is not verified dev=false.")
        except (OSError, UnicodeDecodeError, ValueError, json.JSONDecodeError):
            add("HIGH", "vendor_metadata_invalid", "backend-laravel/vendor/composer/installed.json", "Missing or invalid installed.json.")
    else:
        if candidate_status != INCOMPLETE_CANDIDATE_STATUS:
            add(
                "HIGH",
                "invalid_candidate_status",
                "release-manifest.json",
                "Candidate without vendor/ must use candidate_status 'incomplete_missing_production_vendor'.",
            )
        if manifest.get("deployable") is True:
            add("HIGH", "false_deployable_flag", "release-manifest.json", "Marked deployable without vendor/.")
    if manifest.get("dirty_working_tree") is True and manifest.get("reproducible_from_head_only") is True:
        add("HIGH", "reproducibility_mismatch", "release-manifest.json", "Dirty candidate marked reproducible from HEAD.")

    raw_files = manifest.get("files")
    if not isinstance(raw_files, list):
        add("HIGH", "manifest_schema", "release-manifest.json", "Manifest files field must be a list.")
        raw_files = []

    expected_files: dict[str, dict[str, object]] = {}
    for entry in raw_files:
        rel = _validate_manifest_entry(entry, add)
        if rel is None:
            continue
        if rel in expected_files:
            add("HIGH", "duplicate_manifest_path", rel, "Duplicate path in manifest.")
            continue
        expected_files[rel] = entry

    premium_hashes = load_premium_hashes(premium_dir)
    actual_files: set[str] = set()
    actual_dirs: set[str] = set()
    glb_count = 0
    gallery_webp_count = 0
    immutable_count = 0
    unhashed_media_count = 0
    denylist_constant_hits: list[str] = []

    resolved_root = release_dir.resolve(strict=True)
    for top in sorted(release_dir.iterdir()):
        if top.name not in ALLOWED_TOP_ENTRIES:
            add("HIGH", "unexpected_top_entry", top.name, "Top-level entry is outside the release allowlist.")

    for dirpath, dirnames, filenames in os.walk(release_dir, followlinks=False):
        cur = Path(dirpath)
        cur_rel = str(cur.relative_to(release_dir)).replace("\\", "/")
        cur_info = os.lstat(cur)
        cur_mode = cur_info.st_mode & 0o777
        if cur_mode & 0o002:
            add("HIGH", "world_writable_dir", cur_rel, f"Mode {cur_mode:04o} is world-writable.")
        if cur_rel != ".":
            actual_dirs.add(cur_rel)
            if cur_rel == "public" or cur_rel.startswith("public/") or cur_rel == "deploy/error-pages":
                if cur_mode != 0o755:
                    add("HIGH", "public_dir_mode", cur_rel, f"Expected 0755, got {cur_mode:04o}.")
            elif cur_mode != 0o750:
                add("HIGH", "private_dir_mode", cur_rel, f"Expected 0750, got {cur_mode:04o}.")

        for dname in dirnames:
            dpath = cur / dname
            dinfo = os.lstat(dpath)
            drel = str(dpath.relative_to(release_dir)).replace("\\", "/")
            if stat.S_ISLNK(dinfo.st_mode):
                add("HIGH", "symlink_found", drel, "Symlink directory is forbidden.")
            elif not stat.S_ISDIR(dinfo.st_mode):
                add("HIGH", "special_file", drel, "Non-directory entry encountered.")
            if dname.lower() in FORBIDDEN_NAMES or dname.startswith("."):
                add("HIGH", "forbidden_directory", drel, f"Forbidden directory name: {dname}.")
            if drel.startswith("public/") and Path(dname).suffix.lower() in ASSET_EXTS_SET:
                add("HIGH", "asset_extension_directory", drel, "Directory name mimics an asset file extension.")

        for fname in filenames:
            fpath = cur / fname
            rel = str(fpath.relative_to(release_dir)).replace("\\", "/")
            if rel == "release-manifest.json":
                continue
            info = os.lstat(fpath)
            if stat.S_ISLNK(info.st_mode):
                add("HIGH", "symlink_found", rel, "Symlink file is forbidden.")
                continue
            if not stat.S_ISREG(info.st_mode):
                add("HIGH", "special_file", rel, "Non-regular file is forbidden.")
                continue
            if info.st_nlink != 1:
                add("HIGH", "hard_link_found", rel, f"File has multiple hard links (st_nlink={info.st_nlink}).")
            if not fpath.resolve(strict=True).is_relative_to(resolved_root):
                add("HIGH", "root_escape", rel, "File escapes release root.")
                continue
            actual_files.add(rel)

            low = fname.lower()
            if low in FORBIDDEN_NAMES or low.startswith("."):
                add("HIGH", "forbidden_file", rel, "Hidden or forbidden filename present.")
            if Path(fname).suffix.lower() in FORBIDDEN_EXTS:
                add("HIGH", "forbidden_extension", rel, "Forbidden file extension present.")
            if PREMIUM_FILE_RE.match(fname):
                add("CRITICAL", "premium_filename", rel, "Premium GLB filename found in package.")

            # Independent structural allowlist check (manifest can NEVER authorize a file).
            allowed, cls_or_err = _check_allowlisted_path(rel)
            if not allowed:
                add("HIGH", cls_or_err or "unauthorized_file", rel, "File is outside the independent release allowlist.")
                is_pub_actual = rel.startswith("public/") or rel.startswith("deploy/error-pages/")
            else:
                is_pub_actual = cls_or_err == "public"

            mode = info.st_mode & 0o777
            if mode & 0o002:
                add("HIGH", "world_writable_file", rel, f"Mode {mode:04o} is world-writable.")
            if is_pub_actual:
                if mode != 0o644:
                    add("HIGH", "public_file_mode", rel, f"Expected 0644, got {mode:04o}.")
            else:
                expected_priv_mode = 0o750 if rel == "backend-laravel/artisan" else 0o640
                if mode != expected_priv_mode:
                    add("HIGH", "private_file_mode", rel, f"Expected {expected_priv_mode:04o}, got {mode:04o}.")

            digest = sha256_file(fpath)
            if digest in premium_hashes:
                add("CRITICAL", "premium_content_hash", rel, "File bytes match a local development-only premium GLB.")

            if rel.startswith("public/models/") and fpath.suffix.lower() == ".glb":
                glb_count += 1
            if rel.startswith("public/assets/") and re.search(r"ELEC-.*-(?:face|turn|reverse)-[A-Za-z0-9_-]{8}\.webp$", fname):
                gallery_webp_count += 1

            exp = expected_files.get(rel)
            if exp is None:
                add("HIGH", "unexpected_file", rel, "File is not listed in release-manifest.json.")
            else:
                if exp.get("size") != info.st_size:
                    add("HIGH", "size_mismatch", rel, "File size does not match manifest.")
                if exp.get("sha256") != digest:
                    add("HIGH", "hash_mismatch", rel, "File SHA-256 does not match manifest.")
                if exp.get("mode") != f"{mode:04o}":
                    add("HIGH", "mode_mismatch", rel, "File mode does not match manifest.")
                expected_cls = "public" if is_pub_actual else "private"
                if exp.get("classification") != expected_cls:
                    add("HIGH", "classification_mismatch", rel, f"Expected classification {expected_cls}.")
                acls = exp.get("asset_class")
                if rel.startswith("public/"):
                    pub_rel = rel[len("public/"):]
                    if acls in {"immutable_hashed", "retained_previous_immutable"}:
                        immutable_count += 1
                        if not HASHED_ASSET_RE.match(pub_rel):
                            add("HIGH", "invalid_immutable_path", rel, "Immutable class assigned to unhashed path.")
                        if acls == "immutable_hashed":
                            if exp.get("bundler_emitted") is not True or manifest.get("vite_manifest_verified") is not True:
                                add("HIGH", "unproven_immutable", rel, "Immutable asset lacks verified bundler provenance.")
                        elif exp.get("retained_from_previous") is not True:
                            add("HIGH", "unproven_retained_immutable", rel, "Retained immutable asset flag mismatch.")
                    elif acls == "unhashed_revalidate":
                        unhashed_media_count += 1
                    elif acls == "html_revalidate":
                        if pub_rel != "index.html":
                            add("HIGH", "invalid_html_class", rel, "html_revalidate allowed only on index.html.")
                    else:
                        add("HIGH", "invalid_public_asset_class", rel, f"Disallowed asset_class {acls!r} for public file.")
                elif rel.startswith("deploy/error-pages/"):
                    if acls != "error_page":
                        add("HIGH", "invalid_error_page_class", rel, "Error page must have asset_class 'error_page'.")
                elif acls != "private_app":
                    add("HIGH", "invalid_private_asset_class", rel, "Private file must have asset_class 'private_app'.")

            if _is_text_scannable(fpath):
                _scan_text_file(
                    fpath,
                    rel,
                    is_yaml=fpath.suffix.lower() in {".yml", ".yaml"},
                    add=add,
                    warnings=warnings,
                    denylist_hits=denylist_constant_hits,
                )

    for req_dir in sorted(REQUIRED_DIRS):
        if req_dir not in actual_dirs:
            add("HIGH", "missing_required_dir", req_dir, "Required release directory is missing.")

    for empty_dir in sorted(EMPTY_REQUIRED_DIRS):
        target = release_dir / empty_dir
        if target.is_dir() and not os.path.islink(target) and any(target.iterdir()):
            add("HIGH", "nonempty_bootstrap_cache", empty_dir, "Release bootstrap/cache/ must be empty before provisioning.")

    for err_file in sorted(DEPLOY_ALLOWED_ERROR_FILES):
        if err_file not in actual_files:
            add("HIGH", "missing_error_page", err_file, "Required operational error page is missing.")

    for missing in sorted(set(expected_files) - actual_files):
        add("HIGH", "missing_file", missing, "File listed in manifest is missing from release.")

    if glb_count < EXPECTED_STANDARD_GLB_COUNT:
        warnings.append(
            {
                "category": "fewer_than_baseline_glbs",
                "path": "public/models/",
                "detail": f"Found {glb_count} GLBs (baseline expects {EXPECTED_STANDARD_GLB_COUNT}).",
            }
        )

    return {
        "ok": not findings,
        "findings": findings,
        "warnings": warnings,
        "limitations": [
            "Unsigned release-manifest.json verifies integrity only, not cryptographic authenticity.",
            "Streaming regex scanning cannot guarantee detection of every secret encoding or format.",
            "Exact SHA-256 and filename matching cannot prove absence of arbitrary derived premium imagery.",
            "Verification assumes a trusted, stable filesystem during inspection.",
        ],
        "summary": {
            "candidate_status": manifest.get("candidate_status"),
            "deployable": manifest.get("deployable"),
            "dirty_working_tree": manifest.get("dirty_working_tree"),
            "actual_file_count": len(actual_files),
            "manifest_file_count": len(expected_files),
            "glb_count": glb_count,
            "gallery_webp_count": gallery_webp_count,
            "immutable_asset_count": immutable_count,
            "unhashed_public_count": unhashed_media_count,
            "denylist_constant_hits": sorted(denylist_constant_hits),
        },
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Verify an isolated MallVerse release package.")
    parser.add_argument("--release", required=True, type=Path)
    parser.add_argument("--premium-dir", type=Path, default=None)
    args = parser.parse_args(argv)
    result = verify_release(args.release, premium_dir=args.premium_dir)
    print(json.dumps(result, indent=2, sort_keys=True))
    return 0 if result["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
