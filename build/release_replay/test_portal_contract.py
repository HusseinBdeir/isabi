"""Replay one portal fault at a time against the real offline Edge gate.

Run python -B build/release_replay/test_portal_contract.py from isabi with a
paired isabi-app checkout. Temporary copies only. No network or browser.
"""
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

SITE = Path(__file__).resolve().parents[2]
APP = Path(os.environ.get("ISABI_APP_SRC") or SITE.parent / "isabi-app")
HTML = "functions/_lib/client_portal.js"
LABELS = "js/client_portal.js"
BYPASS = r" || /\/client(?:\/|$)/i.test(url.pathname)"
FAULTS = [
    (HTML, "css/client_portal.css?v=${ver}", "css/client_portal.css", "versioned styles"),
    (HTML, "js/client_portal.js?v=${ver}", "js/client_portal.js", "versioned deferred scripts"),
    (HTML, "favicon-dark.ico", "favicon.ico", "dark icon"),
    ("functions/_middleware.js", "no-cache, no-store, must-revalidate", "public, max-age=86400",
     "forbids storing portal HTML"),
    ("sw.js", BYPASS, "", "Worker bypasses portal"),
    (LABELS, "'صافي تكلفة التوصيل'", "''", "Inline portal translations"),
    (LABELS, "'صافي تكلفة التوصيل'", "'Net delivery cost'", "Inline portal translations"),
    (LABELS, "'Copied', 'منسوخ'", "'Copied', ''", "Inline portal translations"),
    (LABELS, "'Floor', 'طابق'", "'Floor', ''", "Inline portal translations"),
    (LABELS, "'مقبوضات المبيعات المباشرة والبطاقات'", "''", "Inline portal translations"),
    (HTML, 'defer src="${assetBase}js/icons.js', 'src="${assetBase}js/icons.js', "versioned deferred scripts"),
    (HTML, 'favicon.ico?v=${ver}" sizes=', 'other.ico?v=${ver}" sizes=', "light icon"),
]


def run(site, app, expected=None):
    result = subprocess.run(["node", "--no-warnings", "build/verify_client_portal_edge.mjs"], cwd=site,
                            env={**os.environ, "ISABI_APP_SRC": str(app), "ISABI_ROOT": str(site),
                                 "PYTHONDONTWRITEBYTECODE": "1"},
                            capture_output=True, encoding="utf-8", timeout=180)
    failures = [line for line in result.stdout.splitlines() if line.startswith("FAIL ")]
    complete = "verify_client_portal_edge:" in result.stdout
    ok = result.returncode == 0 and not failures
    if expected:
        ok = result.returncode == 1 and failures and all(expected in line for line in failures)
    if not complete or not ok:
        raise RuntimeError(f"Expected {expected or 'clean pass'}, got {failures[:4]} {result.stderr[-500:]}")
    print("PASS", expected or "clean paired checkout")


def main():
    with tempfile.TemporaryDirectory() as tmp:
        site = Path(tmp) / "isabi"
        app = Path(tmp) / "isabi-app"
        for folder in ("functions", "migrations"):
            shutil.copytree(SITE / folder, site / folder)
        for root, target, files in (
            (SITE, site, ("build/verify_client_portal_edge.mjs", "build/deploy_cloudflare.py")),
            (APP, app, ("index.html", "server.py", "sw.js", LABELS, "css/client_portal.css")),
        ):
            for rel in files:
                (target / rel).parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(root / rel, target / rel)
        run(site, app)
        for rel, before, after, expected in FAULTS:
            path = (site if rel.startswith("functions/") else app) / rel
            original = path.read_bytes()
            mutated = original.replace(before.encode(), after.encode())
            if mutated == original:
                raise ValueError(f"Missing fault anchor in {rel}")
            path.write_bytes(mutated)
            run(site, app, expected)
            path.write_bytes(original)
        path = site / HTML
        original = path.read_bytes()
        first = b"css/form_craft.css"
        second = b"css/client_operating.css"
        path.write_bytes(original.replace(first, b"placeholder.css").replace(second, first).replace(b"placeholder.css", second))
        run(site, app, "versioned styles")
        a, b = b"js/client_diagnosis.js", b"js/client_portal.js"
        if original.count(a) != 1 or original.count(b) != 1:
            raise ValueError("Expected one script tag per portal module")
        path.write_bytes(original.replace(a, b"placeholder.js").replace(b, a).replace(b"placeholder.js", b))
        run(site, app, "versioned deferred scripts")


if __name__ == "__main__":
    main()
