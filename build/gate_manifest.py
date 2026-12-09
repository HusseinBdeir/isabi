"""ISABI Release Lanes Phase 2: Gate manifest loader & fail-closed query helpers."""
from __future__ import annotations

import json
import pathlib
import re
from typing import Any

ALL_INDUSTRIES: tuple[str, ...] = ("mfg", "hsp", "trd", "re", "hld", "ins")
VALID_KINDS: frozenset[str] = frozenset({"unit", "edge", "browser"})
CLIENT_PORTAL_OR_BILLING_RE = re.compile(
    r"(bazooka|client_portal|client_front|client_workspace|owner_billing|billing|invoice|pay_portal)",
    re.I,
)
BUILD_ROOT = pathlib.Path(__file__).resolve().parent
DEFAULT_MANIFEST_PATH = BUILD_ROOT / "gate_manifest.json"


class ManifestError(ValueError):
    """Raised when gate_manifest.json is unreadable or violates schema rules."""


def normalize_gate_key(repo_or_cwd: str | pathlib.Path, script_rel: str) -> str:
    """Return canonical `<repo>/<rel>` manifest key (`isabi/...` or `isabi-app/...`)."""
    rel = str(script_rel or "").replace("\\", "/").lstrip("./")
    if rel.startswith("isabi/") or rel.startswith("isabi-app/"):
        return rel
    parts = [p.lower() for p in pathlib.PurePosixPath(str(repo_or_cwd or "").replace("\\", "/").rstrip("/")).parts if p]
    base = parts[-1] if parts else ""
    if base in ("isabi-app", "mfg-web", "src", "app_src"):
        repo = "isabi-app"
    elif base in ("isabi", "root", "site"):
        repo = "isabi"
    else:
        repo = "isabi"
    return f"{repo}/{rel}"


def load_gate_manifest(path: pathlib.Path | str | None = None) -> dict[str, Any]:
    """Load and lightly validate `gate_manifest.json`."""
    p = pathlib.Path(path) if path else DEFAULT_MANIFEST_PATH
    try:
        data = json.loads(p.read_text(encoding="utf-8"))
    except OSError as exc:
        raise ManifestError(f"cannot read gate manifest {p}: {exc}") from exc
    except json.JSONDecodeError as exc:
        raise ManifestError(f"invalid JSON in {p}: {exc}") from exc
    if not isinstance(data, dict) or data.get("schemaVersion") != 1:
        raise ManifestError(f"unsupported gate_manifest schemaVersion in {p}")
    return data


def _implicit_all_entry() -> dict[str, Any]:
    return {
        "covers": "all",
        "views": "all",
        "kind": "browser",
        "costSecs": None,
        "supportsFilter": False,
        "implicitAll": True,
    }


def gate_manifest_entry(key: str, manifest: dict[str, Any] | None = None) -> dict[str, Any]:
    """Return manifest metadata for `key`, failing closed to `covers='all', views='all'` when absent."""
    m = manifest if manifest is not None else load_gate_manifest()
    norm = str(key or "").replace("\\", "/").strip()
    for section in ("gates", "suites"):
        bucket = m.get(section)
        if isinstance(bucket, dict) and norm in bucket and isinstance(bucket[norm], dict):
            entry = dict(bucket[norm])
            entry["implicitAll"] = False
            return entry
    return _implicit_all_entry()


def _norm_industry_filter(industries: Any) -> set[str] | None:
    """Return normalized industry set, or None meaning 'all' (fail closed)."""
    if industries is None or industries == "all":
        return None
    items = [industries] if isinstance(industries, str) else (list(industries) if isinstance(industries, (list, tuple, set, frozenset)) else None)
    if not items:
        return None
    out: set[str] = set()
    for raw in items:
        tok = str(raw or "").strip().lower().replace("-", "_")
        tok = {
            "manufacturing": "mfg",
            "hospitality": "hsp",
            "trading": "trd",
            "realestate": "re",
            "real_estate": "re",
            "holding": "hld",
            "insurance": "ins",
        }.get(tok, tok)
        if tok == "all" or tok not in ALL_INDUSTRIES:
            return None
        out.add(tok)
    return out or None


def _norm_view_filter(views: Any) -> set[str] | None:
    """Return normalized view set, or None meaning 'all' (fail closed)."""
    if views is None or views == "all":
        return None
    items = [views] if isinstance(views, str) else (list(views) if isinstance(views, (list, tuple, set, frozenset)) else None)
    if not items:
        return None
    out: set[str] = set()
    for raw in items:
        tok = str(raw or "").strip().lstrip("#").lower()
        if not tok or tok in ("all", "none"):
            return None
        out.add(tok)
    return out or None


def gate_matches_footprint(
    key: str,
    industries: str | list[str] | tuple[str, ...] | set[str] = "all",
    views: str | list[str] | tuple[str, ...] | set[str] = "all",
    manifest: dict[str, Any] | None = None,
) -> bool:
    """Return True if gate `key` should run for the given industries and views (fails closed to True)."""
    entry = gate_manifest_entry(key, manifest=manifest)
    g_covers = entry.get("covers", "all")
    g_views = entry.get("views", "all")

    req_inds = _norm_industry_filter(industries)
    if g_covers != "all" and req_inds is not None:
        if isinstance(g_covers, (list, tuple, set)) and not (set(g_covers) & req_inds):
            return False

    req_views = _norm_view_filter(views)
    if g_views != "all" and req_views is not None:
        if isinstance(g_views, (list, tuple, set)) and not (set(g_views) & req_views):
            return False

    return True


def _validate_entry(
    key: str,
    entry: Any,
    *,
    isabi_root: pathlib.Path,
    app_root: pathlib.Path | None,
    errors: list[str],
) -> None:
    if "/" not in key:
        errors.append(f"{key}: key must have `<repo>/<rel>` format")
        return
    repo, rel = key.split("/", 1)
    if repo not in ("isabi", "isabi-app"):
        errors.append(f"{key}: unknown repo prefix {repo!r}")
        return
    if not isinstance(entry, dict):
        errors.append(f"{key}: entry must be an object")
        return

    covers = entry.get("covers")
    if covers != "all":
        if (
            not isinstance(covers, list)
            or not covers
            or any(c not in ALL_INDUSTRIES for c in covers)
            or len(set(covers)) != len(covers)
        ):
            errors.append(f"{key}: invalid covers {covers!r}")

    views = entry.get("views")
    if views != "all":
        if (
            not isinstance(views, list)
            or not views
            or any(not isinstance(v, str) or not v.strip() or v in ("all", "none") for v in views)
            or len(set(views)) != len(views)
        ):
            errors.append(f"{key}: invalid views {views!r}")

    if CLIENT_PORTAL_OR_BILLING_RE.search(key):
        if covers != "all" or views != "all":
            errors.append(f"{key}: Client Portal and Billing gates must keep covers='all' and views='all' (Plan s.9)")

    kind = entry.get("kind")
    if kind not in VALID_KINDS:
        errors.append(f"{key}: invalid kind {kind!r}")

    cost = entry.get("costSecs")
    if not isinstance(cost, (int, float)) or isinstance(cost, bool) or cost < 0:
        errors.append(f"{key}: invalid costSecs {cost!r}")

    supports = entry.get("supportsFilter")
    if not isinstance(supports, bool):
        errors.append(f"{key}: supportsFilter must be bool")

    target_root = isabi_root if repo == "isabi" else app_root
    if target_root is not None:
        target = target_root / rel
        if not target.is_file():
            errors.append(f"{key}: referenced script missing on disk ({target})")
        elif supports:
            txt = target.read_text(encoding="utf-8", errors="replace")
            if rel.endswith("verify_speed_budget.mjs"):
                if "--fast-verify" not in txt:
                    errors.append(f"{key}: supportsFilter=true but --fast-verify not found")
            elif "_gate_scope.mjs" not in txt:
                errors.append(f"{key}: supportsFilter=true but ./_gate_scope.mjs is not imported")


def validate_manifest(
    manifest: dict[str, Any],
    *,
    isabi_root: pathlib.Path,
    app_root: pathlib.Path | None = None,
    release_gates: tuple[tuple[str, str, str], ...] | list[Any] | None = None,
) -> tuple[list[str], list[str]]:
    """Validate manifest entries, invariants, and parity with sync_app.RELEASE_GATES.

    Returns `(errors, infos)`. Unlisted `release_gates` entries emit INFO (failing closed to
    `covers='all', views='all'`) rather than breaking peer branches that add new gates.
    """
    errors: list[str] = []
    infos: list[str] = []

    if manifest.get("schemaVersion") != 1:
        errors.append(f"schemaVersion must be 1, got {manifest.get('schemaVersion')!r}")
    if tuple(manifest.get("industries") or ()) != ALL_INDUSTRIES:
        errors.append(f"industries must equal {list(ALL_INDUSTRIES)!r}")

    gates = manifest.get("gates")
    suites = manifest.get("suites")
    if not isinstance(gates, dict) or not gates:
        errors.append("manifest.gates must be a non-empty object")
        gates = {}
    if not isinstance(suites, dict) or not suites:
        errors.append("manifest.suites must be a non-empty object")
        suites = {}

    overlap = set(gates) & set(suites)
    if overlap:
        errors.append(f"entries duplicated across gates and suites: {sorted(overlap)}")

    effective_app = app_root if (app_root is not None and (app_root / "build").is_dir()) else None

    for key, entry in gates.items():
        _validate_entry(key, entry, isabi_root=isabi_root, app_root=effective_app, errors=errors)
    for key, entry in suites.items():
        _validate_entry(key, entry, isabi_root=isabi_root, app_root=effective_app, errors=errors)

    if effective_app is not None:
        gs_site = isabi_root / "build" / "_gate_scope.mjs"
        gs_app = effective_app / "build" / "_gate_scope.mjs"
        if not gs_site.is_file():
            errors.append(f"missing {gs_site}")
        elif not gs_app.is_file():
            errors.append(f"missing {gs_app}")
        elif gs_site.read_bytes() != gs_app.read_bytes():
            errors.append("isabi/build/_gate_scope.mjs is not byte-identical to isabi-app/build/_gate_scope.mjs")

    if release_gates is not None:
        unlisted = []
        for item in release_gates:
            repo, rel = item[0], item[1]
            key = normalize_gate_key(repo, rel)
            if key not in gates and key not in suites:
                fallback = gate_manifest_entry(key, manifest=manifest)
                if fallback.get("covers") != "all" or fallback.get("views") != "all" or not fallback.get("implicitAll"):
                    errors.append(f"{key}: unlisted fallback did not fail closed to covers=all, views=all")
                unlisted.append(key)
        if unlisted:
            infos.append(f"INFO: {len(unlisted)} unlisted RELEASE_GATES default to covers=all, views=all: {unlisted[:5]}")

    return errors, infos
