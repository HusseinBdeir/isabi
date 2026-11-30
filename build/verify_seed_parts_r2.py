"""verify_seed_parts_r2.py - gate for build/seed_parts_r2.py (the year files of the records seed in the vault).

Runs the real script against a vault held in memory (no network, no wrangler). What it proves:
  1. an empty vault receives every year file and then the head, in that order;
  2. the same seed again uploads nothing and deletes nothing;
  3. after a top-up only the year that changed and the new head go up;
  4. a year file that is not seen in the vault after its upload: the head is not written;
  5. an upload that fails does not raise, and the head is not written;
  6. a vault that cannot be listed is read object by object instead, and nothing is deleted;
  7. a checkout without the packer, and a dry run, write nothing;
  8. a year file of the wrong size, or one somebody removed, is uploaded again;
  9. clean-up keeps the heads a served manifest may name and the five newest, keeps the years those heads name,
     keeps anything younger than two days, and removes the rest;
 10. clean-up deletes nothing when a kept head cannot be read or an object has no date;
 11. the whole seeds (seeds/seed_*.json) are never written or deleted here;
 12. a data release and a deploy call it after the whole seeds are in place, and a failure inside never escapes.
 14. the same seed cut another way (by-year and by-month packers): a sound head already in the vault is kept and
     nothing is uploaded or deleted; a head that is not sound is written over with this cut's files first and the head
     last, old files go only when older than two days, and cutting the first way again restores it the same way.

Usage:  python build/verify_seed_parts_r2.py
"""
from __future__ import annotations

import datetime as dt
import hashlib
import json
import re
import subprocess
import sys
import tempfile
import types
from pathlib import Path

BUILD = Path(__file__).resolve().parent
sys.path.insert(0, str(BUILD))
import seed_parts_r2 as Y  # noqa: E402

RESULTS: list[tuple[bool, str]] = []
UTC = dt.timezone.utc
NOW = dt.datetime.now(UTC)


def check(cond: bool, name: str, detail: object = "") -> bool:
    RESULTS.append((bool(cond), name))
    print(("ok    " if cond else "FAIL  ") + name + ("" if cond or detail == "" else f" :: {str(detail)[:900]}"), flush=True)
    return bool(cond)


FAKE_PACKER = '''
import hashlib, json
def sha10(b): return hashlib.sha256(b).hexdigest()[:10]
def build_records_parts(whole_bytes, verify=True):
    doc = json.loads(whole_bytes.decode("utf-8"))
    parts = []
    for k in sorted(doc["years"]):
        data = json.dumps({"v": 1, "k": k, "rows": doc["years"][k]}).encode("utf-8")
        parts.append({"k": k, "d": sha10(data), "n": len(doc["years"][k]), "b": len(data), "bytes": data})
    whole = sha10(whole_bytes)
    head = json.dumps({"v": 1, "whole": whole, "parts": [{x: p[x] for x in ("k", "d", "n", "b")} for p in parts], "tables": []}).encode("utf-8")
    return {"whole": whole, "head": head, "parts": parts}
'''


# The same seeds cut another way (as by-year and by-month packers cut one whole file differently): the last year
# is split in two halves, the other years are as above.
FAKE_PACKER_OTHER_CUT = FAKE_PACKER.replace(
    '    for k in sorted(doc["years"]):\n        data = json.dumps({"v": 1, "k": k, "rows": doc["years"][k]}).encode("utf-8")\n        parts.append({"k": k, "d": sha10(data), "n": len(doc["years"][k]), "b": len(data), "bytes": data})\n',
    '    last = sorted(doc["years"])[-1]\n'
    '    cuts = []\n'
    '    for k in sorted(doc["years"]):\n'
    '        rows = doc["years"][k]\n'
    '        cuts += [(k + "-a", rows[: len(rows) // 2]), (k + "-b", rows[len(rows) // 2:])] if k == last else [(k, rows)]\n'
    '    for k, rows in cuts:\n'
    '        data = json.dumps({"v": 1, "k": k, "rows": rows}).encode("utf-8")\n'
    '        parts.append({"k": k, "d": sha10(data), "n": len(rows), "b": len(data), "bytes": data})\n')
assert FAKE_PACKER_OTHER_CUT != FAKE_PACKER


def iso(ts: dt.datetime) -> str:
    return ts.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%S.000Z")


class FakeD:
    """The pieces of deploy_cloudflare.py that seed_parts_r2.py uses, over a vault kept in a dict."""

    def __init__(self) -> None:
        self.vault: dict[str, dict] = {}
        self.puts: list[str] = []
        self.deletes: list[str] = []
        self.gets: list[str] = []
        self.list_ok = True
        self.lose: set[str] = set()
        self.fail_put: set[str] = set()
        self.unreadable: set[str] = set()
        self.protected: set[str] = set()

    def read_wrangler_oauth_token(self) -> str:
        return "tok"

    def list_r2_seed_objects(self, acct, token, prefix="seeds/"):
        if not self.list_ok:
            return None
        return [dict(key=k, size=len(v["data"]), **({"last_modified": v["ts"]} if v["ts"] else {})) for k, v in self.vault.items() if k.startswith(prefix)]

    def _put_r2_seed_file(self, env, key, src) -> None:
        self.puts.append(key)
        if key in self.fail_put:
            raise subprocess.CalledProcessError(1, ["wrangler", "r2", "object", "put"])
        if key in self.lose:
            return
        self.vault[key] = {"data": Path(src).read_bytes(), "ts": iso(NOW)}

    def _try_get_remote_r2_seed_file(self, env, key, out_path):
        self.gets.append(key)
        if key in self.unreadable:
            return "error", "vault did not answer"
        if key not in self.vault:
            return "not_found", "404"
        Path(out_path).write_bytes(self.vault[key]["data"])
        return "ok", hashlib.sha256(self.vault[key]["data"]).hexdigest()

    def _parse_r2_obj_ts(self, obj):
        raw = str(obj.get("last_modified") or obj.get("uploaded") or "").strip()
        if not raw:
            return None
        return dt.datetime.fromisoformat(raw.replace("Z", "+00:00")).astimezone(UTC)

    def collect_protected_r2_seed_hashes(self, manifest, repo_dir=None, env=None, include_live=True):
        return {"core": set(), "records": set(self.protected), "industries": set()}

    def run_wrangler(self, args, env, check=False):
        if args[:3] == ["r2", "object", "delete"]:
            key = args[3].split("isabi-vault/", 1)[1]
            self.deletes.append(key)
            self.vault.pop(key, None)
        return types.SimpleNamespace(returncode=0, stdout="", stderr="")

    def wrangler_failure_reason(self, r, limit=160):
        return "failed"


def seed_bytes(years: dict) -> bytes:
    return json.dumps({"years": years}, sort_keys=True).encode("utf-8")


def main() -> int:
    with tempfile.TemporaryDirectory(prefix="isabi-seed-years-gate-") as td:
        tmp = Path(td)
        app = tmp / "isabi-app"
        (app / "build").mkdir(parents=True)
        (app / "js").mkdir()
        (app / "build" / "pack_seed_parts.py").write_text(FAKE_PACKER, encoding="utf-8")
        rec = app / "js" / "seed_records.json"
        packer = Y.load_packer(app)

        def put_seed(years: dict) -> dict:
            rec.write_bytes(seed_bytes(years))
            return packer.build_records_parts(rec.read_bytes())

        def keys_of(built: dict) -> tuple[list[str], str]:
            return [Y.part_key(p["d"]) for p in built["parts"]], Y.head_key(built["whole"])

        seed_a = {"2024": ["a", "b"], "2025": ["c"], "2026": ["d", "e", "f"]}
        seed_b = {"2024": ["a", "b"], "2025": ["c"], "2026": ["d", "e", "f", "g"]}

        # 1, 2, 3
        D = FakeD()
        D.vault["seeds/seed_records.json"] = {"data": b"{}", "ts": iso(NOW - dt.timedelta(days=30))}
        D.vault["seeds/seed_records.0123456789.json"] = {"data": b"{}", "ts": iso(NOW - dt.timedelta(days=30))}
        built_a = put_seed(seed_a)
        pk_a, hk_a = keys_of(built_a)
        res = Y.ensure_year_files(D, {}, rec, app_dir=app, acct="acct")
        check(res["status"] == "ok" and D.puts == pk_a + [hk_a], "1a. an empty vault receives every year file, then the head", D.puts)
        check(all(D.vault[k]["data"] == p["bytes"] for k, p in zip(pk_a, built_a["parts"])) and D.vault[hk_a]["data"] == built_a["head"], "1b. with the packer's own bytes")
        D.puts.clear()
        res = Y.ensure_year_files(D, {}, rec, app_dir=app, acct="acct")
        check(res["status"] == "ok" and D.puts == [] and D.deletes == [] and D.gets == [], "2. the same seed again: nothing uploaded, nothing read back, nothing deleted", (D.puts, D.deletes, D.gets))
        built_b = put_seed(seed_b)
        pk_b, hk_b = keys_of(built_b)
        res = Y.ensure_year_files(D, {}, rec, app_dir=app, acct="acct")
        new_part = [k for k in pk_b if k not in pk_a]
        check(res["status"] == "ok" and len(new_part) == 1 and D.puts == new_part + [hk_b], "3. after a top-up only the year that changed and the new head go up", D.puts)
        check(D.deletes == [] and hk_a in D.vault, "3b. the previous seed's files stay (they are young, and among the newest heads)", D.deletes)

        # 4. a year not seen after upload
        D = FakeD()
        put_seed(seed_a)
        D.lose = {pk_a[1]}
        res = Y.ensure_year_files(D, {}, rec, app_dir=app, acct="acct")
        check(res["status"].startswith("failed") and hk_a not in D.puts and hk_a not in D.vault, "4. a year file not seen in the vault after its upload: the head is not written", (res["status"], D.puts))

        # 5. an upload that fails
        D = FakeD()
        D.fail_put = {pk_a[0]}
        try:
            res = Y.ensure_year_files(D, {}, rec, app_dir=app, acct="acct")
            check(res["status"].startswith("failed") and hk_a not in D.puts, "5. a failed upload does not raise, and the head is not written", (res["status"], D.puts))
        except BaseException as exc:  # noqa: BLE001
            check(False, "5. a failed upload does not raise, and the head is not written", repr(exc))

        # 6. a vault that cannot be listed
        D = FakeD()
        D.list_ok = False
        D.vault["seeds/parts/head.aaaaaaaaaa.json"] = {"data": b'{"whole":"aaaaaaaaaa","parts":[{"d":"bbbbbbbbbb"}]}', "ts": iso(NOW - dt.timedelta(days=90))}
        res = Y.ensure_year_files(D, {}, rec, app_dir=app, acct="acct")
        check(res["status"] == "ok" and D.puts == pk_a + [hk_a] and D.deletes == [], "6a. a vault that cannot be listed: the files still go up, read back one by one, and nothing is deleted", (res["status"], D.puts, D.deletes))
        D.puts.clear()
        res = Y.ensure_year_files(D, {}, rec, app_dir=app, acct="acct")
        check(res["status"] == "ok" and D.puts == [], "6b. and a second run finds them there", D.puts)

        # 7. no packer; dry run
        D = FakeD()
        bare = tmp / "old-app"
        (bare / "js").mkdir(parents=True)
        (bare / "js" / "seed_records.json").write_bytes(rec.read_bytes())
        res = Y.ensure_year_files(D, {}, bare / "js" / "seed_records.json", acct="acct")
        check(res["status"] == "no-packer" and D.puts == [], "7a. a checkout without the packer: nothing is written", res["status"])
        res = Y.ensure_year_files(D, {}, rec, app_dir=app, acct="acct", dry=True)
        check(res["status"] == "dry" and D.puts == [] and D.vault == {}, "7b. a dry run writes nothing", res["status"])
        rec_bad = tmp / "not_a_seed.json"
        rec_bad.write_bytes(b"not json")
        try:
            res = Y.ensure_year_files(D, {}, rec_bad, app_dir=app, acct="acct")
            check(res["status"].startswith("failed") and D.puts == [], "7c. a records file that cannot be cut: a warning, nothing written, nothing raised", res["status"])
        except BaseException as exc:  # noqa: BLE001
            check(False, "7c. a records file that cannot be cut: a warning, nothing written, nothing raised", repr(exc))

        # 7d. in a git checkout the packer is the committed one
        repo = tmp / "app-repo"
        (repo / "build").mkdir(parents=True)
        (repo / "build" / "pack_seed_parts.py").write_text(FAKE_PACKER + "\nMARK = 'committed'\n", encoding="utf-8")
        git_env = ["-c", "user.name=gate", "-c", "user.email=gate@example.test", "-c", "commit.gpgsign=false", "-c", "core.hooksPath="]

        def git(*args: str) -> None:
            subprocess.run(["git", "-C", str(repo), *git_env, *args], capture_output=True, check=True)

        try:
            git("init", "-q")
            git("add", "-A")
            git("commit", "-q", "-m", "packer")
            (repo / "build" / "pack_seed_parts.py").write_text(FAKE_PACKER + "\nMARK = 'edited, not committed'\n", encoding="utf-8")
            got = Y.load_packer(repo)
            check(got is not None and got.MARK == "committed", "7d. in a git checkout the packer is the committed one, not an uncommitted edit", getattr(got, "MARK", None))
            fresh = tmp / "app-repo-2"
            (fresh / "build").mkdir(parents=True)
            subprocess.run(["git", "-C", str(fresh), "init", "-q"], capture_output=True, check=True)
            (fresh / "build" / "pack_seed_parts.py").write_text(FAKE_PACKER, encoding="utf-8")
            check(Y.load_packer(fresh) is None, "7e. a packer that is on disk but not committed is not used")
        except (OSError, subprocess.CalledProcessError) as exc:
            check(False, "7d. in a git checkout the packer is the committed one, not an uncommitted edit", repr(exc))

        # 8. wrong size, removed
        D = FakeD()
        Y.ensure_year_files(D, {}, rec, app_dir=app, acct="acct")
        D.puts.clear()
        D.vault[pk_a[0]]["data"] = D.vault[pk_a[0]]["data"][:-3]
        del D.vault[pk_a[2]]
        res = Y.ensure_year_files(D, {}, rec, app_dir=app, acct="acct")
        check(res["status"] == "ok" and D.puts == [pk_a[0], pk_a[2], hk_a] and D.vault[pk_a[0]]["data"] == built_a["parts"][0]["bytes"],
              "8. a year file of the wrong size and one somebody removed are uploaded again, then the head", D.puts)

        # 9. clean-up
        D = FakeD()
        old = iso(NOW - dt.timedelta(days=10))
        young = iso(NOW - dt.timedelta(hours=3))

        def plant(tag: str, ts: str, part_tags: list[str]) -> str:
            whole = hashlib.sha256(tag.encode()).hexdigest()[:10]
            names = [hashlib.sha256(("p" + t).encode()).hexdigest()[:10] for t in part_tags]
            D.vault[Y.head_key(whole)] = {"data": json.dumps({"v": 1, "whole": whole, "parts": [{"k": "y", "d": n} for n in names]}).encode(), "ts": ts}
            for n in names:
                D.vault.setdefault(Y.part_key(n), {"data": b'{"v":1}', "ts": ts})
            return whole

        olds = [plant(f"old{i}", iso(NOW - dt.timedelta(days=20 - i)), [f"shared", f"only{i}"]) for i in range(8)]   # old0 oldest ... old7 newest
        orphan_old = Y.part_key("1" * 10)
        orphan_young = Y.part_key("2" * 10)
        D.vault[orphan_old] = {"data": b"{}", "ts": old}
        D.vault[orphan_young] = {"data": b"{}", "ts": young}
        D.vault["seeds/seed_records.json"] = {"data": b"{}", "ts": old}
        D.vault["seeds/seed_core.0123456789.json"] = {"data": b"{}", "ts": old}
        D.vault["seeds/parts/notes.txt"] = {"data": b"x", "ts": old}
        D.protected = {olds[0]}
        put_seed(seed_a)
        res = Y.ensure_year_files(D, {}, rec, app_dir=app, acct="acct")
        # kept heads: the current one + the four newest old ones (old7..old4) = five newest, plus the protected old0
        kept_heads = {built_a["whole"], olds[7], olds[6], olds[5], olds[4], olds[0]}
        gone_heads = {Y.head_key(olds[i]) for i in (1, 2, 3)}
        only = lambda i: Y.part_key(hashlib.sha256(f"ponly{i}".encode()).hexdigest()[:10])  # noqa: E731
        shared = Y.part_key(hashlib.sha256(b"pshared").hexdigest()[:10])
        expect_deleted = gone_heads | {only(1), only(2), only(3), orphan_old}
        check(res["status"] == "ok" and set(D.deletes) == expect_deleted, "9a. clean-up removes the old heads no manifest names and the year files only they named", sorted(set(D.deletes) ^ expect_deleted))
        check(all(Y.head_key(h) in D.vault for h in kept_heads) and shared in D.vault and all(only(i) in D.vault for i in (0, 4, 5, 6, 7)),
              "9b. the five newest heads, a head a manifest may still name, and every year file they name are kept")
        check(orphan_young in D.vault, "9c. a file younger than two days is kept even when nothing names it")
        check("seeds/seed_records.json" in D.vault and "seeds/seed_core.0123456789.json" in D.vault and "seeds/parts/notes.txt" in D.vault,
              "9d. the whole seeds and anything that is not a year file or head are left alone")

        # 9e. a head too young to delete keeps its years, however many newer heads there are
        D = FakeD()
        for i in range(7):
            whole = hashlib.sha256(f"young{i}".encode()).hexdigest()[:10]
            name = hashlib.sha256(f"pyoung{i}".encode()).hexdigest()[:10]
            D.vault[Y.head_key(whole)] = {"data": json.dumps({"v": 1, "whole": whole, "parts": [{"k": "y", "d": name}]}).encode(), "ts": iso(NOW - dt.timedelta(hours=2 + i))}
            D.vault[Y.part_key(name)] = {"data": b'{"v":1}', "ts": old}
        res = Y.ensure_year_files(D, {}, rec, app_dir=app, acct="acct")
        check(res["status"] == "ok" and D.deletes == [], "9e. a head too young to delete keeps its year files, even when more than five heads are newer", D.deletes)

        # 10. clean-up that is not sure deletes nothing
        for label, setup in (
            ("a kept head cannot be read", lambda d, hs: d.unreadable.add(Y.head_key(hs[7]))),
            ("a kept head is not a head", lambda d, hs: d.vault.__setitem__(Y.head_key(hs[7]), {"data": b'{"whole":"zz","parts":[]}', "ts": iso(NOW - dt.timedelta(days=13))})),
            ("an object has no date", lambda d, hs: d.vault[Y.head_key(hs[2])].__setitem__("ts", "")),
        ):
            D = FakeD()
            olds = [plant(f"again{i}", iso(NOW - dt.timedelta(days=20 - i)), ["shared2", f"solo{i}"]) for i in range(8)]
            setup(D, olds)
            res = Y.ensure_year_files(D, {}, rec, app_dir=app, acct="acct")
            check(res["status"] == "ok" and D.deletes == [], f"10. {label}: nothing is deleted", D.deletes)

        # 11. whole seeds never touched, across everything above
        D = FakeD()
        D.vault["seeds/seed_records.json"] = {"data": b"{}", "ts": old}
        Y.ensure_year_files(D, {}, rec, app_dir=app, acct="acct")
        touched = [k for k in D.puts + D.deletes if not k.startswith("seeds/parts/")]
        check(touched == [] and all(re.fullmatch(r"seeds/parts/(head|part)\.[0-9a-f]{10}\.json", k) for k in D.puts), "11. only seeds/parts/head.* and part.* are ever written", D.puts)
        try:
            Y.part_key("../x")
            check(False, "11b. a key is only ever built from ten hex characters")
        except ValueError:
            check(True, "11b. a key is only ever built from ten hex characters")

        # 14. the same seed cut another way (a PC on the by-year packer and one on the by-month packer)
        app_b = tmp / "isabi-app-other-cut"
        (app_b / "build").mkdir(parents=True)
        (app_b / "build" / "pack_seed_parts.py").write_text(FAKE_PACKER_OTHER_CUT, encoding="utf-8")
        packer_b = Y.load_packer(app_b)
        seed_c = {"2024": ["a", "b"], "2025": ["c"], "2026": ["d", "e", "f", "h"]}
        rec.write_bytes(seed_bytes(seed_c))
        cut_a = packer.build_records_parts(rec.read_bytes())
        cut_b = packer_b.build_records_parts(rec.read_bytes())
        pk_ca, hk_c = keys_of(cut_a)
        pk_cb, _hk = keys_of(cut_b)
        only_a = [k for k in pk_ca if k not in pk_cb]
        only_b = [k for k in pk_cb if k not in pk_ca]
        check(cut_a["whole"] == cut_b["whole"] and cut_a["head"] != cut_b["head"] and len(only_a) == 1 and len(only_b) == 2 and len(set(pk_ca) & set(pk_cb)) == 2,
              "14a. the made-up seed: two cuts, one seed, one vault key for the head, two year files shared", (pk_ca, pk_cb))

        def vault_with_cut_a(age: dt.timedelta) -> FakeD:
            D = FakeD()
            ts = iso(NOW - age)
            for k, p in zip(pk_ca, cut_a["parts"]):
                D.vault[k] = {"data": p["bytes"], "ts": ts}
            D.vault[hk_c] = {"data": cut_a["head"], "ts": ts}
            return D

        D = vault_with_cut_a(dt.timedelta(days=3))
        before = {k: dict(v) for k, v in D.vault.items()}
        res = Y.ensure_year_files(D, {}, rec, app_dir=app_b, acct="acct")
        check(res["status"] == "ok" and D.puts == [] and D.deletes == [] and D.vault == before and sorted(res["kept"]) == sorted(pk_ca + [hk_c]),
              "14b. a sound head of the other cut is in the vault: it is kept, nothing uploaded, nothing deleted", (res, D.puts, D.deletes))
        res = Y.ensure_year_files(D, {}, rec, app_dir=app_b, acct="acct", dry=True)
        check(res["status"] == "dry" and D.puts == [], "14c. and a dry run says so")
        D.list_ok = False
        res = Y.ensure_year_files(D, {}, rec, app_dir=app_b, acct="acct")
        check(res["status"] == "ok" and D.puts == [] and D.deletes == [], "14d. the same with a vault that cannot be listed (files read back one by one)", (res["status"], D.puts))

        for label, spoil in (("no table list", lambda h: h.pop("tables", None)), ("a file without its key", lambda h: h["parts"][0].pop("k", None))):
            D = vault_with_cut_a(dt.timedelta(days=3))
            bad_head = json.loads(cut_a["head"].decode("utf-8"))
            spoil(bad_head)
            D.vault[hk_c]["data"] = json.dumps(bad_head).encode("utf-8")
            res = Y.ensure_year_files(D, {}, rec, app_dir=app_b, acct="acct")
            check(res["status"] == "ok" and D.puts and D.puts[-1] == hk_c and D.vault[hk_c]["data"] == cut_b["head"],
                  f"14k. a head with {label} (devices would refuse it) is not kept: written over, last", D.puts)

        # the head of the other cut is not sound (one of its own year files is gone): written over, last; old files go
        D = vault_with_cut_a(dt.timedelta(days=3))
        del D.vault[pk_ca[pk_ca.index(only_a[0])]]
        res = Y.ensure_year_files(D, {}, rec, app_dir=app_b, acct="acct")
        check(res["status"] == "ok" and D.puts == only_b + [hk_c] and D.vault[hk_c]["data"] == cut_b["head"],
              "14e. a head of the other cut that names a missing file: this cut's files go up first, the head last", D.puts)
        check(all(k in D.vault for k in pk_cb), "14f. every file the new head names is in the vault", [k for k in pk_cb if k not in D.vault])

        D = vault_with_cut_a(dt.timedelta(days=3))
        D.vault[pk_ca[0]]["data"] = D.vault[pk_ca[0]]["data"] + b" "  # a shared year file of the wrong size: not sound
        res = Y.ensure_year_files(D, {}, rec, app_dir=app_b, acct="acct")
        check(res["status"] == "ok" and D.puts[-1] == hk_c and pk_ca[0] in D.puts and D.vault[hk_c]["data"] == cut_b["head"],
              "14g. a head whose year file has the wrong size is not sound: the files go up again, the head last", D.puts)
        check(only_a[0] in D.deletes and not any(k in D.deletes for k in pk_cb), "14h. the old cut's own file (3 days old) is removed, never a file the new head names", D.deletes)

        D = vault_with_cut_a(dt.timedelta(hours=3))
        D.vault[pk_ca[0]]["data"] = D.vault[pk_ca[0]]["data"] + b" "
        res = Y.ensure_year_files(D, {}, rec, app_dir=app_b, acct="acct")
        check(res["status"] == "ok" and D.deletes == [], "14i. the same with files 3 hours old: nothing is deleted", D.deletes)

        # back to the first cut afterwards: its missing file goes up before the head
        D.puts.clear()
        del D.vault[pk_cb[-1]]  # the second cut's head is no longer sound either
        del D.vault[only_a[0]]  # and the first cut's own file is gone too
        res = Y.ensure_year_files(D, {}, rec, app_dir=app, acct="acct")
        missing_then = [k for k in pk_ca if k in D.puts]
        check(res["status"] == "ok" and D.puts[-1] == hk_c and D.vault[hk_c]["data"] == cut_a["head"] and all(k in D.vault for k in pk_ca) and missing_then == [only_a[0]] and D.puts == [only_a[0], hk_c],
              "14j. cut the first way again: what is missing goes up before the head, and no head is left naming a missing file", D.puts)

        # 12. wiring
        rdo = (BUILD / "release_data_only.py").read_text(encoding="utf-8")
        dcf = (BUILD / "deploy_cloudflare.py").read_text(encoding="utf-8")
        stage = rdo[rdo.index("def stage_r2()"):rdo.index("def stage_pages(")]
        check(stage.index("Private seeds in R2 match the committed manifest.") < stage.index("Y.ensure_year_files(") and "year_files_mod()" in stage,
              "12a. a data release writes the year files after the whole seeds are in place")
        check('_load_committed("seed_parts_r2")' in rdo and "except subprocess.CalledProcessError" in rdo[rdo.index("def year_files_mod"):rdo.index("def live_updated_at")],
              "12b. it runs the committed script, and a commit from before year files does nothing")
        main_src = dcf[dcf.index("    if args.pages_only:"):]
        check(main_src.index("_sync_or_verify_r2_seeds_for_pages_only(") < main_src.index("ensure_r2_record_year_files(env, acct_id, pages_manifest") < main_src.index('_claim_deploy("pages-only deploy")'),
              "12c. a code release writes them after the whole seeds are checked and before it goes live")
        check(main_src.index("upload_r2_private_seeds(env, r2_ok") < main_src.index("ensure_r2_record_year_files(env, acct_id, pre_manifest") < main_src.index('_claim_deploy("full deploy")'),
              "12d. a full deploy does the same")
        helper = dcf[dcf.index("def ensure_r2_record_year_files("):dcf.index("def stage_r2_private_seeds(")]
        check("except Exception" in helper and "raise" not in helper, "12e. the deploy's helper never raises")

        # the real packer, when the app checkout is beside this one: same shape as the stand-in
        real_app = BUILD.parent.parent / "isabi-app"
        real = Y.load_packer(real_app)
        if real is not None and (real_app / "js" / "seed_records.json").is_file():
            D = FakeD()
            res = Y.ensure_year_files(D, {}, real_app / "js" / "seed_records.json", app_dir=real_app, acct="acct", dry=True)
            check(res["status"] == "dry" and re.fullmatch(r"[0-9a-f]{10}", res["whole"] or "") is not None, "13. the real packer and the real records seed go through the same path (dry run)", res)
        else:
            check(True, "13. no isabi-app checkout with a packer beside this one (skipped)")

    bad = [n for ok, n in RESULTS if not ok]
    print(f"\n{len(RESULTS) - len(bad)}/{len(RESULTS)} checks passed" + ("" if not bad else f"; FAILED: {bad}"))
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
