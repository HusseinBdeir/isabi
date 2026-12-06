"""cloudflare_rum_summary.py - Read Cloudflare Web Analytics (RUM) summary for isabisystems.com.

Fetches real-user Core Web Vitals (LCP, INP/FID, CLS, TTFB) and pageload counts from
Cloudflare GraphQL Analytics API for isabisystems.com and /app/, caches a compact summary
to ~/.theo/isabi-cloudflare-rum.json for verify_speed_budget.mjs and theo-business-digest.py,
and exits 0 cleanly even on 0-sample windows or missing tokens (unless --strict is passed).
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import pathlib
import re
import time
import urllib.error
import urllib.request
from typing import Any

ACCOUNT_ID = "964d3ff554a619c41e5f5db418d8c9aa"
ZONE_TAG = "863204a77da6b3457b0099dab2278c03"
DEFAULT_HOST = "isabisystems.com"
GRAPHQL_URL = "https://api.cloudflare.com/client/v4/graphql"
SCHEMA_ID = "isabi-cloudflare-rum/v1"


def default_cache_path(home: pathlib.Path | None = None) -> pathlib.Path:
    return (home or pathlib.Path.home()) / ".theo" / "isabi-cloudflare-rum.json"


def resolve_cloudflare_token() -> str:
    """Resolve CLOUDFLARE_API_TOKEN or Wrangler OAuth token without printing secrets."""
    tok = (os.environ.get("CLOUDFLARE_API_TOKEN") or "").strip()
    if tok:
        return tok
    candidates = [
        pathlib.Path(os.environ.get("APPDATA", "")) / "xdg.config" / ".wrangler" / "config" / "default.toml",
        pathlib.Path.home() / ".wrangler" / "config" / "default.toml",
        pathlib.Path.home() / ".config" / ".wrangler" / "config" / "default.toml",
    ]
    existing = [p for p in candidates if str(p) and p.is_file()]
    existing.sort(key=lambda p: p.stat().st_mtime, reverse=True)
    for cfg in existing:
        try:
            txt = cfg.read_text(encoding="utf-8", errors="ignore")
        except OSError:
            continue
        m = re.search(r'oauth_token\s*=\s*"([^"]+)"', txt)
        if m:
            return m.group(1).strip()
    return ""


def _build_query(*, include_inp: bool, include_site_tag: bool) -> str:
    inp_field = "interactionToNextPaintP75\n          " if include_inp else ""
    filter_expr = (
        "{datetime_geq: $since, datetime_lt: $until, siteTag: $siteTag, requestHost: $host}"
        if include_site_tag
        else "{datetime_geq: $since, datetime_lt: $until, requestHost: $host}"
    )
    var_decl = (
        "$accountTag: string!, $since: Time!, $until: Time!, $siteTag: string!, $host: string!"
        if include_site_tag
        else "$accountTag: string!, $since: Time!, $until: Time!, $host: string!"
    )
    return (
        f"query IsabiRumSummary({var_decl}) {{\n"
        f"  viewer {{\n"
        f"    accounts(filter: {{accountTag: $accountTag}}) {{\n"
        f"      pageloads: rumPageloadEventsAdaptiveGroups(limit: 500, filter: {filter_expr}) {{\n"
        f"        count\n"
        f"        dimensions {{ requestPath }}\n"
        f"      }}\n"
        f"      vitals: rumWebVitalsEventsAdaptiveGroups(limit: 500, filter: {filter_expr}) {{\n"
        f"        count\n"
        f"        dimensions {{ requestPath }}\n"
        f"        quantiles {{\n"
        f"          largestContentfulPaintP75\n"
        f"          firstInputDelayP75\n"
        f"          {inp_field}cumulativeLayoutShiftP75\n"
        f"          timeToFirstByteP75\n"
        f"        }}\n"
        f"      }}\n"
        f"    }}\n"
        f"  }}\n"
        f"}}"
    )


def _us_to_ms(value: Any) -> float | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        num = float(value)
    except (TypeError, ValueError):
        return None
    if num < 0:
        return None
    return round(num / 1000.0, 1)


def _float_or_none(value: Any, digits: int = 3) -> float | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        num = float(value)
    except (TypeError, ValueError):
        return None
    if num < 0:
        return None
    return round(num, digits)


def _weighted_metric(rows: list[dict[str, Any]], key: str, *, scale_ms: bool) -> float | None:
    total_w = 0.0
    total_v = 0.0
    for row in rows:
        if not isinstance(row, dict):
            continue
        q = row.get("quantiles")
        if not isinstance(q, dict):
            continue
        raw = q.get(key)
        val = _us_to_ms(raw) if scale_ms else _float_or_none(raw, 3)
        if val is None:
            continue
        cnt = row.get("count")
        try:
            w = max(1.0, float(cnt if cnt is not None else 1))
        except (TypeError, ValueError):
            w = 1.0
        total_w += w
        total_v += val * w
    if total_w <= 0:
        return None
    digits = 1 if scale_ms else 3
    return round(total_v / total_w, digits)


def _is_app_path(row: dict[str, Any]) -> bool:
    dims = row.get("dimensions") if isinstance(row, dict) else None
    req_path = str((dims or {}).get("requestPath") or "").strip().lower()
    return req_path == "/app" or req_path.startswith("/app/")


def summarize_graphql_payload(
    payload: dict[str, Any],
    *,
    days: int = 7,
    host: str = DEFAULT_HOST,
    fetched_at: str = "",
) -> dict[str, Any]:
    """Normalize a Cloudflare GraphQL RUM response into an isabi-cloudflare-rum/v1 dict."""
    errors = payload.get("errors") or []
    accounts = (((payload.get("data") or {}).get("viewer") or {}).get("accounts") or [])
    acc = accounts[0] if accounts and isinstance(accounts[0], dict) else {}
    pageloads = [r for r in (acc.get("pageloads") or []) if isinstance(r, dict)]
    perf_rows = [r for r in (acc.get("vitals") or acc.get("perf") or []) if isinstance(r, dict)]

    visits = 0
    app_visits = 0
    for row in pageloads:
        try:
            c = max(0, int(row.get("count") or 0))
        except (TypeError, ValueError):
            c = 0
        visits += c
        if _is_app_path(row):
            app_visits += c

    if visits == 0 and perf_rows:
        for row in perf_rows:
            try:
                c = max(0, int(row.get("count") or 0))
            except (TypeError, ValueError):
                c = 0
            visits += c
            if _is_app_path(row):
                app_visits += c

    app_perf = [r for r in perf_rows if _is_app_path(r)]
    inp_ms = _weighted_metric(perf_rows, "interactionToNextPaintP75", scale_ms=True)
    if inp_ms is None:
        inp_ms = _weighted_metric(perf_rows, "firstInputDelayP75", scale_ms=True)
    app_inp_ms = _weighted_metric(app_perf, "interactionToNextPaintP75", scale_ms=True)
    if app_inp_ms is None:
        app_inp_ms = _weighted_metric(app_perf, "firstInputDelayP75", scale_ms=True)

    lcp_ms = _weighted_metric(perf_rows, "largestContentfulPaintP75", scale_ms=True)
    cls_p75 = _weighted_metric(perf_rows, "cumulativeLayoutShiftP75", scale_ms=False)
    ttfb_ms = _weighted_metric(perf_rows, "timeToFirstByteP75", scale_ms=True)

    app_lcp_ms = _weighted_metric(app_perf, "largestContentfulPaintP75", scale_ms=True)
    app_ttfb_ms = _weighted_metric(app_perf, "timeToFirstByteP75", scale_ms=True)

    if errors and not pageloads and not perf_rows:
        msg = "; ".join(str(e.get("message") or e) for e in errors[:2])[:220]
        return {
            "schema": SCHEMA_ID,
            "fetchedAt": fetched_at or dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "windowDays": int(days),
            "host": host,
            "ok": False,
            "status": "api_error",
            "error": msg or "GraphQL returned errors",
            "visits": 0,
            "appVisits": 0,
            "lcpP75Ms": None,
            "inpP75Ms": None,
            "clsP75": None,
            "ttfbP75Ms": None,
            "appLcpP75Ms": None,
            "appInpP75Ms": None,
            "appTtfbP75Ms": None,
        }

    status = "ok" if visits > 0 else "no_samples"
    return {
        "schema": SCHEMA_ID,
        "fetchedAt": fetched_at or dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "windowDays": int(days),
        "host": host,
        "ok": True,
        "status": status,
        "visits": visits,
        "appVisits": app_visits,
        "lcpP75Ms": lcp_ms,
        "inpP75Ms": inp_ms,
        "clsP75": cls_p75,
        "ttfbP75Ms": ttfb_ms,
        "appLcpP75Ms": app_lcp_ms,
        "appInpP75Ms": app_inp_ms,
        "appTtfbP75Ms": app_ttfb_ms,
    }


def _post_graphql(token: str, query: str, variables: dict[str, Any]) -> dict[str, Any]:
    body = json.dumps({"query": query, "variables": variables}).encode("utf-8")
    req = urllib.request.Request(
        GRAPHQL_URL,
        data=body,
        method="POST",
        headers={
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
            "User-Agent": "isabi-rum-summary/1.0",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            return json.loads(resp.read().decode("utf-8", errors="replace"))
    except urllib.error.HTTPError as exc:
        err_text = exc.read().decode("utf-8", errors="replace")[:300]
        return {"errors": [{"message": f"HTTP {exc.code}: {err_text}"}]}
    except Exception as exc:
        return {"errors": [{"message": str(exc)[:240]}]}


def fetch_rum_summary(
    *,
    days: int = 7,
    host: str = DEFAULT_HOST,
    token: str | None = None,
    post_fn=_post_graphql,
    now_utc: dt.datetime | None = None,
) -> dict[str, Any]:
    """Fetch and normalize Cloudflare RUM summary, with GraphQL field/filter fallbacks."""
    now_dt = now_utc or dt.datetime.now(dt.timezone.utc)
    fetched_at = now_dt.strftime("%Y-%m-%dT%H:%M:%SZ")
    tok = (token if token is not None else resolve_cloudflare_token()).strip()
    if not tok:
        return {
            "schema": SCHEMA_ID,
            "fetchedAt": fetched_at,
            "windowDays": int(days),
            "host": host,
            "ok": False,
            "status": "no_token",
            "error": "No CLOUDFLARE_API_TOKEN or Wrangler OAuth token found.",
            "visits": 0,
            "appVisits": 0,
            "lcpP75Ms": None,
            "inpP75Ms": None,
            "clsP75": None,
            "ttfbP75Ms": None,
            "appLcpP75Ms": None,
            "appInpP75Ms": None,
            "appTtfbP75Ms": None,
        }

    since = (now_dt - dt.timedelta(days=max(1, int(days)))).strftime("%Y-%m-%dT%H:%M:%SZ")
    variants = [
        (True, True),
        (False, True),
        (True, False),
        (False, False),
    ]
    last_summary: dict[str, Any] | None = None
    for include_inp, include_site_tag in variants:
        query = _build_query(include_inp=include_inp, include_site_tag=include_site_tag)
        variables: dict[str, Any] = {
            "accountTag": ACCOUNT_ID,
            "since": since,
            "until": fetched_at,
            "host": host,
        }
        if include_site_tag:
            variables["siteTag"] = ZONE_TAG
        raw = post_fn(tok, query, variables)
        summary = summarize_graphql_payload(raw, days=days, host=host, fetched_at=fetched_at)
        last_summary = summary
        if summary["ok"] and (summary["visits"] > 0 or not include_site_tag):
            return summary
        if summary["ok"] and include_site_tag:
            # Silent 0-sample siteTag query may just reflect DNS zoneTag != Web Analytics siteTag
            continue
        err_msg = str(summary.get("error") or "").lower()
        # Retry only on GraphQL schema/unknown-field style errors, not auth failures
        if "http 401" in err_msg or "http 403" in err_msg or "authentication" in err_msg:
            break
    assert last_summary is not None
    return last_summary


def write_cache_atomic(path: pathlib.Path, doc: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f"{path.name}.tmp-{os.getpid()}-{int(time.time() * 1000)}")
    tmp.write_text(json.dumps(doc, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
    os.replace(tmp, path)


def build_arg_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        description="Read Cloudflare Web Analytics (RUM) summary for isabisystems.com.",
        allow_abbrev=False,
    )
    p.add_argument("--days", type=int, default=7, help="Lookback window in days (default: 7)")
    p.add_argument("--host", default=DEFAULT_HOST, help=f"Hostname filter (default: {DEFAULT_HOST})")
    p.add_argument("--cache-path", default="", help="Override ~/.theo/isabi-cloudflare-rum.json output path")
    p.add_argument("--json", action="store_true", help="Print JSON summary to stdout")
    p.add_argument("--refresh", action="store_true", help="Force live refresh even if recent cache exists")
    p.add_argument("--strict", action="store_true", help="Exit non-zero if token/API fails")
    p.add_argument("--dry", "--dry-run", dest="dry_run", action="store_true", help="Show target endpoint and exit 0")
    return p


def _format_human(doc: dict[str, Any]) -> str:
    st = doc.get("status", "unknown")
    if st == "no_token":
        return f"Cloudflare RUM ({doc.get('windowDays', 7)}d): skipped (no Cloudflare token found)."
    if not doc.get("ok"):
        return f"Cloudflare RUM ({doc.get('windowDays', 7)}d): error ({doc.get('error', 'unknown')})."
    visits = int(doc.get("visits") or 0)
    app_v = int(doc.get("appVisits") or 0)
    if visits <= 0:
        return f"Cloudflare RUM ({doc.get('windowDays', 7)}d, {doc.get('host')}): 0 samples collected yet (status=no_samples)."
    parts = [f"{visits} visits ({app_v} /app/)"]
    if doc.get("lcpP75Ms") is not None:
        parts.append(f"LCP p75 {doc['lcpP75Ms']} ms")
    if doc.get("inpP75Ms") is not None:
        parts.append(f"INP/FID p75 {doc['inpP75Ms']} ms")
    if doc.get("clsP75") is not None:
        parts.append(f"CLS p75 {doc['clsP75']}")
    if doc.get("ttfbP75Ms") is not None:
        parts.append(f"TTFB p75 {doc['ttfbP75Ms']} ms")
    return f"Cloudflare RUM ({doc.get('windowDays', 7)}d, {doc.get('host')}): " + ", ".join(parts)


def main(argv: list[str] | None = None) -> int:
    args = build_arg_parser().parse_args(argv)
    cache_path = pathlib.Path(args.cache_path) if args.cache_path else default_cache_path()
    days = max(1, min(90, int(args.days or 7)))

    if args.dry_run:
        plan = {
            "dryRun": True,
            "endpoint": GRAPHQL_URL,
            "accountId": ACCOUNT_ID,
            "zoneTag": ZONE_TAG,
            "host": args.host,
            "windowDays": days,
            "cachePath": str(cache_path),
            "tokenPresent": bool(resolve_cloudflare_token()),
        }
        if args.json:
            print(json.dumps(plan, ensure_ascii=False, indent=2))
        else:
            print(f"[dry-run] Would query {GRAPHQL_URL} for {args.host} ({days}d) -> {cache_path}")
        return 0

    summary: dict[str, Any] | None = None
    if not args.refresh and cache_path.is_file():
        try:
            cached = json.loads(cache_path.read_text(encoding="utf-8"))
            if isinstance(cached, dict) and cached.get("schema") == SCHEMA_ID and int(cached.get("windowDays") or 0) == days:
                fetched = dt.datetime.strptime(str(cached.get("fetchedAt") or ""), "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=dt.timezone.utc)
                if (dt.datetime.now(dt.timezone.utc) - fetched).total_seconds() < 3600 and cached.get("ok"):
                    summary = cached
        except (OSError, ValueError):
            summary = None

    if summary is None:
        summary = fetch_rum_summary(days=days, host=args.host)
        write_cache_atomic(cache_path, summary)

    if args.json:
        print(json.dumps(summary, ensure_ascii=False, indent=2))
    else:
        print(_format_human(summary))

    if args.strict and not summary.get("ok"):
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
