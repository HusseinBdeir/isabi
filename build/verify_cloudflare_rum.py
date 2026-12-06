"""verify_cloudflare_rum.py - Offline verification gate for cloudflare_rum_summary.py."""
from __future__ import annotations

import datetime as dt
import io
import json
import os
import pathlib
import sys
import tempfile
from contextlib import redirect_stdout

BUILD_DIR = pathlib.Path(__file__).resolve().parent
if str(BUILD_DIR) not in sys.path:
    sys.path.insert(0, str(BUILD_DIR))

import cloudflare_rum_summary as rum


def run_checks() -> int:
    passed = 0

    def check(cond: bool, msg: str) -> None:
        nonlocal passed
        if not cond:
            raise AssertionError(f"FAIL: {msg}")
        passed += 1

    # 1. GraphQL microsecond -> ms conversion & /app/ vs root split
    sample_payload = {
        "data": {
            "viewer": {
                "accounts": [
                    {
                        "pageloads": [
                            {"count": 60, "dimensions": {"requestPath": "/"}},
                            {"count": 40, "dimensions": {"requestPath": "/app/"}},
                        ],
                        "vitals": [
                            {
                                "count": 60,
                                "dimensions": {"requestPath": "/"},
                                "quantiles": {
                                    "largestContentfulPaintP75": 1_200_000,
                                    "interactionToNextPaintP75": 80_000,
                                    "cumulativeLayoutShiftP75": 0.04,
                                    "timeToFirstByteP75": 110_000,
                                },
                            },
                            {
                                "count": 40,
                                "dimensions": {"requestPath": "/app/index.html"},
                                "quantiles": {
                                    "largestContentfulPaintP75": 1_700_000,
                                    "interactionToNextPaintP75": 130_000,
                                    "cumulativeLayoutShiftP75": 0.02,
                                    "timeToFirstByteP75": 160_000,
                                },
                            },
                        ],
                    }
                ]
            }
        }
    }
    s = rum.summarize_graphql_payload(sample_payload, days=7, fetched_at="2026-12-06T00:00:00Z")
    check(s["ok"] is True and s["status"] == "ok", "valid RUM payload marked ok")
    check(s["visits"] == 100 and s["appVisits"] == 40, "pageload counts split /app/ vs total")
    check(s["lcpP75Ms"] == 1400.0, f"weighted LCP expected 1400.0 ms, got {s['lcpP75Ms']}")
    check(s["inpP75Ms"] == 100.0, f"weighted INP expected 100.0 ms, got {s['inpP75Ms']}")
    check(s["clsP75"] == 0.032, f"weighted CLS expected 0.032, got {s['clsP75']}")
    check(s["ttfbP75Ms"] == 130.0, f"weighted TTFB expected 130.0 ms, got {s['ttfbP75Ms']}")
    check(s["appLcpP75Ms"] == 1700.0 and s["appInpP75Ms"] == 130.0, "/app/ sub-metrics preserved")

    # 2. Automatic schema fallback when interactionToNextPaintP75 / siteTag fails first
    calls: list[str] = []

    def fake_post(tok: str, query: str, variables: dict) -> dict:
        calls.append(("inp" if "interactionToNextPaintP75" in query else "fid") + ":" + ("site" if "siteTag" in variables else "nosite"))
        if "interactionToNextPaintP75" in query:
            return {"errors": [{"message": "unknown field interactionToNextPaintP75"}]}
        if "siteTag" in variables:
            return {"errors": [{"message": "unknown argument siteTag"}]}
        return {
            "data": {
                "viewer": {
                    "accounts": [
                        {
                            "pageloads": [],
                            "vitals": [],
                        }
                    ]
                }
            }
        }

    zero_s = rum.fetch_rum_summary(days=7, token="dummy-tok", post_fn=fake_post, now_utc=dt.datetime(2026, 12, 6, tzinfo=dt.timezone.utc))
    check(calls == ["inp:site", "fid:site", "inp:nosite", "fid:nosite"], f"fallback order expected 4 tries, got {calls}")
    check(zero_s["ok"] is True and zero_s["status"] == "no_samples" and zero_s["visits"] == 0, "0-sample window reports ok with no_samples")

    # 2b. Silent 0-sample response for siteTag falls through to requestHost-only query
    silent_calls: list[str] = []

    def fake_silent_zero(_tok: str, query: str, variables: dict) -> dict:
        silent_calls.append(("inp" if "interactionToNextPaintP75" in query else "fid") + ":" + ("site" if "siteTag" in variables else "nosite"))
        if "siteTag" in variables:
            return {"data": {"viewer": {"accounts": [{"pageloads": [], "vitals": []}]}}}
        return sample_payload

    silent_res = rum.fetch_rum_summary(days=7, token="dummy-tok", post_fn=fake_silent_zero, now_utc=dt.datetime(2026, 12, 6, tzinfo=dt.timezone.utc))
    check(silent_res["visits"] == 100 and silent_calls[-1] == "inp:nosite", f"silent 0-sample siteTag fell through to requestHost-only: {silent_calls}")

    # 3. Missing token never crashes without --strict
    no_tok = rum.fetch_rum_summary(days=7, token="")
    check(no_tok["ok"] is False and no_tok["status"] == "no_token", "missing token reports status=no_token cleanly")

    # 4. Dry-run and cache write atomic + LF check
    with tempfile.TemporaryDirectory() as tmp:
        cache_p = pathlib.Path(tmp) / "rum.json"
        rum.write_cache_atomic(cache_p, s)
        raw_bytes = cache_p.read_bytes()
        check(b"\r\n" not in raw_bytes, "atomic cache write uses LF line endings")
        parsed = json.loads(raw_bytes.decode("utf-8"))
        check(parsed["schema"] == rum.SCHEMA_ID and parsed["visits"] == 100, "written cache JSON parses cleanly")

        buf = io.StringIO()
        with redirect_stdout(buf):
            rc = rum.main(["--dry-run", "--json", "--cache-path", str(cache_p)])
        check(rc == 0, "--dry-run returns exit 0")
        dry_doc = json.loads(buf.getvalue())
        check(dry_doc["dryRun"] is True and dry_doc["host"] == rum.DEFAULT_HOST, "--dry-run JSON has expected fields")

        # Main with cached file hits cache without network and exits 0
        buf2 = io.StringIO()
        fresh_doc = dict(s, fetchedAt=dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"))
        rum.write_cache_atomic(cache_p, fresh_doc)
        with redirect_stdout(buf2):
            rc2 = rum.main(["--json", "--cache-path", str(cache_p)])
        check(rc2 == 0 and json.loads(buf2.getvalue())["visits"] == 100, "main uses fresh cache cleanly and exits 0")

    # 5. CLI contract hygiene (no sys.argv, has allow_abbrev=False)
    src = (BUILD_DIR / "cloudflare_rum_summary.py").read_text(encoding="utf-8")
    check("sys.argv" not in src and "allow_abbrev=False" in src, "CLI parser obeys verify_deploy_cli.py hygiene")

    print(f"verify_cloudflare_rum: {passed}/{passed} passed")
    return 0


if __name__ == "__main__":
    raise SystemExit(run_checks())
