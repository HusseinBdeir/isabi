"""gates_set_aside.py - release gates that are not run for a while because they fail on unchanged main.

Owner 2026-12-01 ("for the never skip list widen it"): a gate that fails on unchanged origin/main says nothing about
the changes waiting to ship, yet it stopped every batch (verify_perk_values.mjs when the month turned,
verify_insp_step_and_rates.mjs on a 45 s step). Such a gate may be set aside: sync_app.py does not run it, prints
"SET ASIDE" and lists it in its telemetry, the owner is told, and the release line carries on.

Never by default. Only a gate named in MAY_SET_ASIDE can be set aside: gates that look at how a screen is laid out or
moves, and nothing else. Every other gate, and every gate added later, is never set aside: money and ledgers, payroll,
VAT, top-up and reconcile rules, sync and the row store, seeds, sign-in, sessions, roles and who may see what, names in
public files, translations, kiosk, and the release tooling's own checks. When one of those fails on main the line
holds and the owner is told, as before. The two main suites and the speed gate are not release gates of this list and
are never set aside either.

The record is one small file on the PC that releases (~/.theo/isabi-gates-set-aside.json; ISABI_GATES_SET_ASIDE_PATH
for tests). An entry ends by itself after SET_ASIDE_MAX_HOURS, whatever the file says; release_batch.py drive takes it
out earlier, as soon as the gate passes on main again.

No imports from the other build scripts: sync_app.py and release_batch.py both use this file.
"""
from __future__ import annotations

import datetime as dt
import json
import os
import tempfile

SET_ASIDE_PATH_ENV = "ISABI_GATES_SET_ASIDE_PATH"
SET_ASIDE_MAX_HOURS = 48

# The whole list. A gate goes in only when all it can find is a screen that looks or moves wrong.
MAY_SET_ASIDE = frozenset({
    "isabi-app/build/verify_mobile_popovers.mjs",             # popover bounds on phone / tablet / desktop
    "isabi-app/build/verify_table_craft.mjs",                 # table visual craft
    "isabi-app/build/verify_page_proportions.mjs",            # page edges and rhythm
    "isabi-app/build/verify_form_proportions.mjs",            # modal and form grids
    "isabi-app/build/verify_inspector_cmd_bar.mjs",           # 360 Inspector command bar order and contrast
    "isabi-app/build/verify_insp_step_and_rates.mjs",         # 360 Inspector Prev / Next stepping
    "isabi-app/build/verify_insp_return_and_compound_nav.mjs",  # Back to Inspector pill, hub filter jumps
    "isabi-app/build/verify_multi_slip_stepper.mjs",          # multi-slip 1-of-N stepper
    "isabi-app/build/verify_gate_theme_switch.py",            # how other gates switch to Dark
    "isabi-app/build/verify_toggle_groups.mjs",               # toggle trays and toolbar rows (owner 2026-12-08)
})


def may_set_aside(gate_id: str) -> bool:
    return str(gate_id or "") in MAY_SET_ASIDE


def set_aside_path() -> str:
    return (os.environ.get(SET_ASIDE_PATH_ENV) or "").strip() or os.path.join(
        os.path.expanduser("~"), ".theo", "isabi-gates-set-aside.json")


def _now() -> dt.datetime:
    return dt.datetime.now(dt.timezone.utc)


def _parse(text: object) -> dt.datetime | None:
    try:
        t = dt.datetime.fromisoformat(str(text).replace("Z", "+00:00"))
    except (TypeError, ValueError):
        return None
    return t if t.tzinfo else t.replace(tzinfo=dt.timezone.utc)


def _iso(t: dt.datetime) -> str:
    return t.astimezone(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _read_raw() -> dict:
    try:
        with open(set_aside_path(), encoding="utf-8-sig") as fh:
            doc = json.load(fh)
    except (OSError, ValueError):
        return {}
    gates = doc.get("gates") if isinstance(doc, dict) else None
    return {str(k): v for k, v in gates.items() if isinstance(v, dict)} if isinstance(gates, dict) else {}


def _write_raw(gates: dict) -> None:
    path = set_aside_path()
    os.makedirs(os.path.dirname(path), exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=".isabi-gates-set-aside.", dir=os.path.dirname(path))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump({"v": 1, "gates": gates}, fh, indent=1, sort_keys=True)
        os.replace(tmp, path)
    finally:
        try:
            if os.path.exists(tmp):
                os.unlink(tmp)
        except OSError:
            pass


def load(now: dt.datetime | None = None) -> dict[str, dict]:
    """gate id -> entry, for the gates that are set aside right now. An entry counts only when its gate is in
    MAY_SET_ASIDE and it has a readable start; it ends at its `until`, and at the latest SET_ASIDE_MAX_HOURS after its
    start, so a hand-written "until" far ahead buys nothing. Never raises."""
    now = now or _now()
    out: dict[str, dict] = {}
    for gate_id, e in _read_raw().items():
        if not may_set_aside(gate_id):
            continue
        since = _parse(e.get("since"))
        if since is None or since > now + dt.timedelta(minutes=5):
            continue
        end = since + dt.timedelta(hours=SET_ASIDE_MAX_HOURS)
        until = _parse(e.get("until"))
        if until is not None and until < end:
            end = until
        if end <= now:
            continue
        out[gate_id] = {"since": _iso(since), "until": _iso(end), "why": str(e.get("why") or "")[:300],
                        "by": str(e.get("by") or "")[:80], "main": e.get("main") if isinstance(e.get("main"), dict) else {}}
    return out


def add(gate_id: str, *, why: str, by: str = "", main: dict | None = None, now: dt.datetime | None = None) -> dict | None:
    """Set a gate aside from now. None (and nothing written) when the gate is not in MAY_SET_ASIDE. A gate already
    set aside keeps its start: the 48 hours run from the first time, they are not renewed by each batch that meets it."""
    if not may_set_aside(gate_id):
        return None
    now = now or _now()
    gates = _read_raw()
    live = load(now)
    since = _parse(live[gate_id]["since"]) if gate_id in live else now
    entry = {"since": _iso(since), "until": _iso(since + dt.timedelta(hours=SET_ASIDE_MAX_HOURS)),
             "why": " ".join(str(why or "").split())[:300], "by": str(by or "")[:80], "main": dict(main or {})}
    gates[gate_id] = entry
    _write_raw({k: v for k, v in gates.items() if k == gate_id or k in live})  # entries that ended are dropped here
    return entry


def remove(gate_id: str) -> bool:
    gates = _read_raw()
    if gate_id not in gates:
        return False
    gates.pop(gate_id, None)
    _write_raw(gates)
    return True
