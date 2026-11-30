"""seed_parts_r2.py - the records seed by year, kept in the vault beside the whole file (R2 isabi-vault/seeds/parts/).

A top-up changes the current year only. isabi-app build/pack_seed_parts.py cuts the whole records seed into one
file per year plus a small head; this script puts them in the vault:

    seeds/parts/part.<sha10 of the year file>.json
    seeds/parts/head.<sha10 of the whole records seed>.json      (GET /app/api/seed/rhead?d=, /rpart?d=)

A device asks for the head by the hash of the whole seed its manifest names. It finds one only when this script
ran for exactly that seed, and then reads the years; otherwise it reads the whole file as before. So:

  - the years go up first and the head last, and the head goes up only once every year is seen in the vault with
    the right size. A head in the vault means its years are there;
  - nothing here is needed for a release to be correct. A failure prints a warning and the release goes on;
    devices then download the whole file for that seed (what they did before year files existed);
  - the whole file (seeds/seed_records.<sha10>.json and seeds/seed_records.json) is not touched by this script.

A head already in the vault for this seed is kept when it is sound (same seed, same format, every file it names
in the vault with its size), even when this checkout would cut the seed another way (by year or by month): the
first cut written for a seed stays, so PCs on different packers never take turns rewriting a head and deleting the
other cut's files. A new cut starts with the next seed. A head that is not sound is written over, last, as before.

Old files: a head is kept while a manifest that may still be served names its seed (the same list the whole-file
retention protects: this checkout, origin/main, live, waiting branches), the five newest heads are kept besides,
and so is any head younger than two days. A year file is kept while a head that stays names it. Anything else
goes once it is older than two days. If
the listing is incomplete or a kept head cannot be read, nothing is deleted.

Usage:  python build/seed_parts_r2.py [status | upload] [--records PATH] [--no-prune] [--dry]
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import pathlib
import re
import subprocess
import sys
import tempfile
import types

BUILD_DIR = pathlib.Path(__file__).resolve().parent
ISABI_ROOT = BUILD_DIR.parent

PARTS_PREFIX = "seeds/parts/"
KEEP_HEADS = 5
PRUNE_GRACE_HOURS = 48
_HEAD_KEY_RE = re.compile(r"^seeds/parts/head\.([0-9a-f]{10})\.json$")
_PART_KEY_RE = re.compile(r"^seeds/parts/part\.([0-9a-f]{10})\.json$")
_HEX10_RE = re.compile(r"^[0-9a-f]{10}$")


def head_key(whole: str) -> str:
    if not _HEX10_RE.fullmatch(str(whole or "")):
        raise ValueError(f"Invalid 10-hex seed hash: {whole!r}")
    return f"{PARTS_PREFIX}head.{whole}.json"


def part_key(d: str) -> str:
    if not _HEX10_RE.fullmatch(str(d or "")):
        raise ValueError(f"Invalid 10-hex year-file hash: {d!r}")
    return f"{PARTS_PREFIX}part.{d}.json"


def load_packer(app_dir: pathlib.Path):
    """isabi-app build/pack_seed_parts.py, or None when that checkout is from before year files.

    In a git checkout the packer is the one committed at HEAD (an uncommitted edit in a shared working tree never
    cuts a release's files); a folder that is not a checkout (a staged copy, a gate's sandbox) gives its file."""
    app_dir = pathlib.Path(app_dir)
    src = app_dir / "build" / "pack_seed_parts.py"
    code = None
    if (app_dir / ".git").exists():
        r = subprocess.run(["git", "-C", str(app_dir), "cat-file", "blob", "HEAD:build/pack_seed_parts.py"], capture_output=True, check=False)
        if r.returncode != 0:
            return None
        code = r.stdout.decode("utf-8")
    elif src.is_file():
        code = src.read_text(encoding="utf-8")
    if code is None:
        return None
    mod = types.ModuleType("isabi_app_pack_seed_parts")
    mod.__file__ = str(src)
    exec(compile(code, str(src), "exec"), mod.__dict__)
    return mod


def _listing(D, env: dict, acct: str) -> dict[str, dict] | None:
    """{key: object} for everything under seeds/parts/, or None when the vault cannot be listed in full."""
    eff_acct = str(acct or env.get("CLOUDFLARE_ACCOUNT_ID") or os.environ.get("CLOUDFLARE_ACCOUNT_ID") or "").strip()
    token = D.read_wrangler_oauth_token()
    if not eff_acct or not token:
        return None
    objs = D.list_r2_seed_objects(eff_acct, token, prefix=PARTS_PREFIX)
    if objs is None:
        return None
    return {str(o.get("key") or ""): o for o in objs if isinstance(o, dict) and o.get("key")}


def _size(obj: dict | None) -> int:
    try:
        return int((obj or {}).get("size"))
    except (TypeError, ValueError):
        return -1


def _present(D, env: dict, listing: dict | None, key: str, size: int, want_sha: str, tmp: pathlib.Path) -> bool:
    """Is this exact object in the vault? By the listing when there is one, else by reading the object back."""
    if listing is not None:
        if key not in listing:
            return False
        listed_size = _size(listing[key])
        return listed_size < 0 or listed_size == size  # a listing without sizes still says the object is there
    st, val = D._try_get_remote_r2_seed_file(env, key, tmp / "probe.json")
    return st == "ok" and str(val)[:10] == want_sha


def _sound_head_in_vault(D, env: dict, listing: dict | None, h_key: str, whole: str, parts_ver: int, tmp: pathlib.Path) -> list[str] | None:
    """The year-file keys of the head already in the vault for this seed when it is sound, else None."""
    if listing is not None and h_key not in listing:
        return None
    st, _val = D._try_get_remote_r2_seed_file(env, h_key, tmp / "existing_head.json")
    if st != "ok":
        return None
    try:
        hd = json.loads((tmp / "existing_head.json").read_text(encoding="utf-8"))
    except Exception:
        return None
    if not isinstance(hd, dict) or hd.get("v") != parts_ver or hd.get("whole") != whole or not isinstance(hd.get("tables"), list):
        return None  # devices also need `tables` (js/app.js isSeedPartsHead): a head they would refuse is not kept
    names = hd.get("parts")
    if not isinstance(names, list) or not names or len(names) > 64:
        return None
    keys = []
    for pm in names:
        if not isinstance(pm, dict) or not isinstance(pm.get("k"), str) or not _HEX10_RE.fullmatch(str(pm.get("d") or "")) or type(pm.get("b")) is not int:
            return None
        key = part_key(pm["d"])
        if not _present(D, env, listing, key, pm["b"], pm["d"], tmp):
            return None
        keys.append(key)
    return keys


def ensure_year_files(D, env: dict, records_path: pathlib.Path, *, app_dir: pathlib.Path | None = None, acct: str = "",
                      dry: bool = False, prune: bool = True, manifest: dict | None = None, repo_dir: pathlib.Path | None = None) -> dict:
    """Put the year files and the head for this whole records seed in the vault. Never raises for a vault or
    packing problem: the answer's `status` says what happened ("ok", "no-packer", "failed: ...")."""
    out: dict = {"status": "", "whole": "", "uploaded": [], "kept": [], "deleted": []}
    try:
        records_path = pathlib.Path(records_path)
        packer = load_packer(app_dir or records_path.parent.parent)
        if packer is None:
            out["status"] = "no-packer"
            print("Year files: this isabi-app checkout has no build/pack_seed_parts.py; devices read the whole records seed.")
            return out
        whole_bytes = records_path.read_bytes()
        built = packer.build_records_parts(whole_bytes)  # reassembles and compares before returning
        out["whole"] = built["whole"]
        items = [(part_key(p["d"]), p["bytes"], p["d"], f"year {p['k']}") for p in built["parts"]]
        h_key = head_key(built["whole"])
        with tempfile.TemporaryDirectory(prefix="isabi-seed-years-") as td:
            tmp = pathlib.Path(td)
            listing = _listing(D, env, acct)
            missing = [it for it in items if not _present(D, env, listing, it[0], len(it[1]), it[2], tmp)]
            head_sha = packer.sha10(built["head"])
            head_there = _present(D, env, listing, h_key, len(built["head"]), head_sha, tmp)
            if not (head_there and not missing):
                other = _sound_head_in_vault(D, env, listing, h_key, built["whole"], getattr(packer, "PARTS_VER", 1), tmp)
                if other is not None:
                    out["kept"] = other + [h_key]
                    out["status"] = "dry" if dry else "ok"
                    print(f"Year files for records {built['whole']}: the vault already holds a sound head for this seed "
                          f"({len(other)} file(s), cut another way than this checkout would); kept as it is, nothing uploaded.")
                    return out
            out["kept"] = [it[0] for it in items if it not in missing] + ([h_key] if head_there and not missing else [])
            if dry:
                out["status"] = "dry"
                print(f"Year files for records {built['whole']}: {len(missing)} of {len(items)} year file(s) and "
                      f"{'no' if head_there and not missing else 'the'} head would be uploaded (dry run, nothing written).")
                return out
            for key, data, _sha, label in missing:
                fp = tmp / "up.json"
                fp.write_bytes(data)
                print(f"Uploading {label} `{key}` ({len(data):,} B) to R2 `isabi-vault`...", flush=True)
                D._put_r2_seed_file(env, key, fp)
                out["uploaded"].append(key)
            if missing or not head_there:
                # The head says "the years are there": look before it goes up.
                listing = _listing(D, env, acct)
                gone = [it[0] for it in items if not _present(D, env, listing, it[0], len(it[1]), it[2], tmp)]
                if gone:
                    out["status"] = "failed: year file(s) not seen in the vault after upload: " + ", ".join(gone)
                    print(f"WARN: {out['status']}. The head was not written; devices read the whole records seed.")
                    return out
                fp = tmp / "head.json"
                fp.write_bytes(built["head"])
                print(f"Uploading head `{h_key}` ({len(built['head']):,} B) to R2 `isabi-vault`...", flush=True)
                D._put_r2_seed_file(env, h_key, fp)
                out["uploaded"].append(h_key)
                listing = _listing(D, env, acct)
                if not _present(D, env, listing, h_key, len(built["head"]), head_sha, tmp):
                    out["status"] = "failed: the head was not seen in the vault after upload"
                    print(f"WARN: {out['status']}; devices read the whole records seed.")
                    return out
            out["status"] = "ok"
            sizes = ", ".join(f"{p['k']} {p['b']:,} B" for p in built["parts"])
            print(f"Year files for records {built['whole']} are in the vault ({len(out['uploaded'])} uploaded, {len(out['kept'])} already there): {sizes}.")
            if prune and out["uploaded"]:  # nothing new went up: nothing became old
                out["deleted"] = prune_year_files(D, env, acct, current=built, manifest=manifest, repo_dir=repo_dir, tmp=tmp)
    except Exception as exc:  # a vault or packing problem never stops a release: the whole file is still served
        out["status"] = f"failed: {exc}"
        print(f"WARN: year files not written ({exc}); devices read the whole records seed.")
    return out


def prune_year_files(D, env: dict, acct: str, *, current: dict, manifest: dict | None, repo_dir: pathlib.Path | None,
                     tmp: pathlib.Path, now: dt.datetime | None = None) -> list[str]:
    """Delete heads no served manifest can name and year files no kept head names. Deletes nothing when unsure."""
    deleted: list[str] = []
    try:
        listing = _listing(D, env, acct)
        if listing is None:
            print("WARN: Skipping year-file clean-up (vault listing incomplete or unavailable).")
            return deleted
        heads: list[tuple[dt.datetime, str, str]] = []
        parts: list[tuple[dt.datetime, str, str]] = []
        for key, obj in listing.items():
            mh, mp = _HEAD_KEY_RE.fullmatch(key), _PART_KEY_RE.fullmatch(key)
            if not mh and not mp:
                continue
            ts = D._parse_r2_obj_ts(obj)
            if ts is None:
                print("WARN: Skipping year-file clean-up (an object has no timestamp).")
                return deleted
            (heads if mh else parts).append((ts, key, (mh or mp).group(1)))
        protected = set(D.collect_protected_r2_seed_hashes(manifest, repo_dir=repo_dir, env=env, include_live=True).get("records") or ())
        protected.add(current["whole"])
        heads.sort(reverse=True)
        cutoff = (now or dt.datetime.now(dt.timezone.utc)) - dt.timedelta(hours=PRUNE_GRACE_HOURS)
        # Every head that stays keeps its years: the newest, the protected, and any head still too young to delete.
        keep_heads = {h for _ts, _k, h in heads[:KEEP_HEADS]} | {h for _ts, _k, h in heads if h in protected} | {h for ts, _k, h in heads if ts >= cutoff}
        keep_parts = {p["d"] for p in current["parts"]}
        for _ts, key, whole in heads:
            if whole not in keep_heads or whole == current["whole"]:
                continue
            st, _val = D._try_get_remote_r2_seed_file(env, key, tmp / "kept_head.json")
            if st != "ok":
                print(f"WARN: Skipping year-file clean-up (kept head `{key}` could not be read).")
                return deleted
            try:
                hd = json.loads((tmp / "kept_head.json").read_text(encoding="utf-8"))
                names = [str(p["d"]) for p in hd["parts"]]
            except Exception:
                print(f"WARN: Skipping year-file clean-up (kept head `{key}` is not readable JSON).")
                return deleted
            if hd.get("whole") != whole or not names or not all(_HEX10_RE.fullmatch(n) for n in names):
                print(f"WARN: Skipping year-file clean-up (kept head `{key}` does not look like a head).")
                return deleted
            keep_parts.update(names)
        doomed = [key for ts, key, whole in heads if whole not in keep_heads and ts < cutoff]
        doomed += [key for ts, key, d in parts if d not in keep_parts and ts < cutoff]
        for key in doomed:
            r_del = D.run_wrangler(["r2", "object", "delete", f"isabi-vault/{key}", "--remote", "-y"], env, check=False)
            if r_del.returncode == 0:
                deleted.append(key)
            else:
                print(f"WARN: Failed to delete old year file `{key}` ({D.wrangler_failure_reason(r_del, 120)}).")
        if deleted:
            print(f"Removed {len(deleted)} old year file(s) from the vault: " + ", ".join(deleted))
    except Exception as exc:
        print(f"WARN: year-file clean-up skipped ({exc}).")
    return deleted


def status(D, env: dict, records_path: pathlib.Path, *, app_dir: pathlib.Path | None = None, acct: str = "") -> dict:
    """Read-only: are the year files for this whole records seed in the vault?"""
    return ensure_year_files(D, env, records_path, app_dir=app_dir, acct=acct, dry=True, prune=False)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Year files of the records seed in the vault (R2 seeds/parts/).", allow_abbrev=False)
    ap.add_argument("action", nargs="?", default="status", choices=("status", "upload"))
    ap.add_argument("--records", default="", help="the whole records seed (default: isabi-app js/seed_records.json)")
    ap.add_argument("--no-prune", action="store_true", help="upload: leave old year files in the vault")
    ap.add_argument("--dry", action="store_true", help="upload: say what would be uploaded, write nothing")
    args = ap.parse_args(argv)
    sys.path.insert(0, str(BUILD_DIR))
    import deploy_cloudflare as D  # noqa: E402

    env = D.build_env()
    ok, acct = D.ensure_logged_in(env)
    if not ok:
        return 2
    records_path = pathlib.Path(args.records) if args.records else (D._resolve_app_js_dir(ISABI_ROOT) / "seed_records.json")
    if not records_path.is_file():
        print(f"ERROR: no records seed at `{records_path}`.", file=sys.stderr)
        return 2
    if args.action == "status" or args.dry:
        res = status(D, env, records_path, acct=acct)
    else:
        res = ensure_year_files(D, env, records_path, acct=acct, prune=not args.no_prune, repo_dir=ISABI_ROOT)
    return 0 if res["status"] in ("ok", "dry") else 1


if __name__ == "__main__":
    sys.exit(main())
