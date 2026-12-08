"""Symbol ownership, markup index and hook tokens for isabi-app `js/app.js` (Release Lanes Phase 1, plan 4.3 and 4.3a).

The release classifier (`release_scope.py`) asks three questions about a change to the Command Center:
  owners  which industries and views can run a top-level declaration of `js/app.js`
  emits   which class, id and data-* tokens a declaration writes into markup
  hooks   which tokens logic code or a gate selects on (editing one is behavior, not looks)

How owners are found (fail closed: anything this file cannot prove is "core", meaning every industry and view).
  1. `js/app.js` is one IIFE of top-level statements. Each declaration is a node. A node references another when its
     tokens name it: an identifier, `window.X` for a `window.X = ...` declaration, or the name written inside any
     string or template text (an inline handler, a string-keyed table). Shadowing is ignored, so there are more
     edges than calls, never fewer.
  2. The view dispatcher (`buildActiveWorkspaceViewHtml`) renders `switch (STATE.view)`. A reference inside a
     `case 'v':` group is labelled with the views that reach that group (fall-through included). Every other
     reference is unlabelled.
  3. Seeds. Core: every top-level statement that is not a declaration (boot code), every `window.X` declaration
     (other modules and pages call it by name), any name declared twice, and any declaration nothing references.
     View roots: the target of a labelled reference. Industry roots: `window.MFG_HOSPITALITY` and the four other
     sibling objects (other modules call them only for their own industry).
  4. Seeds flow along unlabelled references only. A declaration reached from core is core. Otherwise its views are
     the views of the labels that reach it, and its industries the industries of those views (HUB_CATALOG
     `industry:` tags; the Manufacturing sidebar slots of INDUSTRY_SIDEBAR_SPEC; any other hub is the shared spine,
     shown in every industry). A sibling view id prefix (`hsp_`, `trd_`, `re_`, `hld_`, `ins_`) must agree with the
     catalog. A view the catalog does not list counts as every industry, unless its id carries a sibling prefix
     (`trd_parts`, `re_maintenance`: aliases setView rewrites).
  Known limit: `setView` maps a view to its industry (`resolveIndustryCompatibleView`), but about 20 places write
  `STATE.view` directly (a `?view=` link, a kiosk). A Manufacturing slot view opened that way in a sibling scope is
  outside its footprint; the post-deploy sweep (plan 4.5) is the backstop and never trusts footprints.

Hooks (4.3a): a class, id or data-* name is a hook when logic code (`js/*.js`, `app.js` included) or a gate script
(`build/` of either repo) names it in a selector or a string: `.token`, `#token` or `[data-token` inside any string,
the arguments of `classList.*`, `getElementById` / `$()`, `getElementsByClassName`, `dataset.x`, and every string in a
statement that reads or writes `className`. A prefix built at run time (`'row-' + k`, `` `.row-${k}` ``) or an
attribute selector (`[class^="row-"]`, `[class*="row"]`) makes every token it can match a hook.

The classifier never reads the snapshots: it analyses the js/app.js of the change itself (base and head, cached by
content hash under ~/.theo/isabi-footprint-cache), because js/app.js changes in nearly every batch and a committed
file would be stale for most branches. The two committed snapshots (build/app_symbol_owners.json,
build/app_markup_index.json) are the reviewable record of what the builder makes. They pin the isabi-app and isabi
commits they were read from; verify_symbol_owners.py rebuilds them from those commits and checks that the builder
still reads today's js/app.js cleanly.

Run:
  python build/app_symbol_owners.py --write          rebuild both snapshots from isabi-app HEAD and isabi HEAD
  python build/app_symbol_owners.py --check          exit 1 when a snapshot is not what this builder makes
  python build/app_symbol_owners.py --symbol NAME    print one declaration's owners and markup
"""
from __future__ import annotations

import argparse
import gzip
import hashlib
import html
import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path
from typing import Any, Iterable, Sequence

BUILD = Path(__file__).resolve().parent
if str(BUILD) not in sys.path:
    sys.path.insert(0, str(BUILD))

import release_scope as RS  # noqa: E402

BUILDER_VERSION = 1
ALL = "all"
INDUSTRIES = ("mfg", "hsp", "trd", "re", "hld", "ins")
INDUSTRY_LABELS = {
    "Manufacturing": "mfg",
    "Hospitality & Resorts": "hsp",
    "Automotive & Heavy Trading": "trd",
    "Real Estate & Property": "re",
    "Holding & Treasury": "hld",
    "Insurance & Brokerage": "ins",
}
INDUSTRY_OBJECT_ROOTS = {
    "window.MFG_HOSPITALITY": "hsp",
    "window.MFG_TRADING": "trd",
    "window.MFG_REALESTATE": "re",
    "window.MFG_HOLDING": "hld",
    "window.MFG_INSURANCE": "ins",
}
VIEW_PREFIX_INDUSTRY = (("hsp_", "hsp"), ("trd_", "trd"), ("re_", "re"), ("hld_", "hld"), ("ins_", "ins"))
VIEW_DISPATCHER = "buildActiveWorkspaceViewHtml"
HUB_CATALOG_NAME = "HUB_CATALOG"
SIDEBAR_SPEC_NAME = "INDUSTRY_SIDEBAR_SPEC"

# Prefix rules of release_scope.py, read as industries: the second source of 4.3 (the two must agree).
PREFIX_RULE_INDUSTRY = {"trading": "trd", "hospitality": "hsp", "realestate": "re", "holding": "hld", "insurance": "ins"}

SNAPSHOT_OWNERS = BUILD / "app_symbol_owners.json"
SNAPSHOT_MARKUP = BUILD / "app_markup_index.json"
CACHE_DIR_ENV = "ISABI_FOOTPRINT_CACHE_DIR"
CACHE_KEEP = 16

_IDENT_RE = re.compile(r"[A-Za-z_$][A-Za-z0-9_$]*")
_LITERAL_KINDS = frozenset({"STR", "TPL", "TPL_HEAD", "TPL_MID", "TPL_TAIL"})
_TPL_KINDS = frozenset({"TPL", "TPL_HEAD", "TPL_MID", "TPL_TAIL"})
SLOT = "\x00"   # stands for a ${...} inside template text: never in HTML, so it never reads as markup


# ------------------------------------------------------------------------------------------------ statements

def _decode(data: bytes | str) -> str:
    if isinstance(data, str):
        return data.replace("\r\n", "\n")
    return data.replace(b"\r\n", b"\n").decode("utf-8")


def unwrap_iife(toks: Sequence[tuple]) -> list | None:
    """The tokens inside `(function () { ... })();`, as release_scope reads `js/app.js`."""
    if len(toks) < 9 or [t[1] for t in toks[:5]] != ["(", "function", "(", ")", "{"]:
        return None
    if toks[-1][1] == ";":
        if len(toks) < 10 or [t[1] for t in toks[-5:-1]] != ["}", ")", "(", ")"]:
            return None
        return list(toks[5:-5])
    if [t[1] for t in toks[-4:]] != ["}", ")", "(", ")"]:
        return None
    return list(toks[5:-4])


def split_app_statements(text: str, tokens: Sequence[tuple] | None = None) -> list[tuple[str | None, list[tuple]]] | None:
    """`[(declared name or None, tokens)]` for the top-level statements of the IIFE, or None when unreadable."""
    toks = tokens if tokens is not None else RS._tokenize_js_ast(text)
    if toks is None:
        return None
    inner = unwrap_iife(toks)
    if inner is None:
        return None
    out: list[tuple[str | None, list[tuple]]] = []
    for st in RS._split_js_statements(inner, 1, 1):
        kind, name, _exp = RS._classify_decl_stmt(st, 1, 1, allow_window_assign=True)
        out.append((name if kind == "decl" and name else None, st))
    return out


# ------------------------------------------------------------------------------------- literal reader (tokens)

class _Opaque:
    __slots__ = ()

    def __repr__(self) -> str:
        return "<expr>"


OPAQUE = _Opaque()


def _unquote(tok: str) -> str | None:
    if len(tok) < 2 or tok[0] not in ("'", '"') or tok[-1] != tok[0]:
        return None
    inner = tok[1:-1]
    if "\\" not in inner:
        return inner
    try:
        return json.loads('"' + inner.replace('"', '\\"').replace("\\'", "'") + '"')
    except ValueError:
        return None


def _skip_expr(toks: Sequence[tuple], i: int) -> int:
    """Index of the `,` / `}` / `]` / `)` that ends the expression starting at toks[i] (same depth)."""
    depth, n = 0, len(toks)
    while i < n:
        k = toks[i][0]
        if depth == 0 and k in (",", "}", "]", ")"):
            return i
        if k in ("(", "[", "{", "TPL_HEAD"):
            depth += 1
        elif k in (")", "]", "}", "TPL_TAIL"):
            depth -= 1
        i += 1
    return i


def _parse_value(toks: Sequence[tuple], i: int) -> tuple[Any, int]:
    """Read a JSON-like literal at toks[i]; anything else is OPAQUE. Returns (value, index after it)."""
    n = len(toks)
    if i >= n:
        return OPAQUE, i
    k, v = toks[i][0], toks[i][1]
    val: Any = OPAQUE
    j = i + 1
    if k == "STR":
        val = _unquote(v)
        val = OPAQUE if val is None else val
    elif k == "TPL":
        val = v[1:-1] if "\\" not in v else OPAQUE
    elif k == "NUM":
        try:
            val = float(v) if any(c in v for c in ".eE") else int(v, 0)
        except ValueError:
            val = OPAQUE
    elif k == "ID" and v in ("true", "false", "null"):
        val = {"true": True, "false": False, "null": None}[v]
    elif k == "[":
        items: list[Any] = []
        j = i + 1
        while j < n and toks[j][0] != "]":
            if toks[j][0] == ",":
                j += 1
                continue
            item, j = _parse_value(toks, j)
            items.append(item)
            if j < n and toks[j][0] not in (",", "]"):
                j = _skip_expr(toks, j)
                items[-1] = OPAQUE
        val, j = items, j + 1
    elif k == "{":
        obj: dict[str, Any] = {}
        j = i + 1
        while j < n and toks[j][0] != "}":
            if toks[j][0] == ",":
                j += 1
                continue
            kk, kv = toks[j][0], toks[j][1]
            key = kv if kk in ("ID", "PROP") else (_unquote(kv) if kk == "STR" else None)
            if key is not None and j + 1 < n and toks[j + 1][0] == ":":
                item, j2 = _parse_value(toks, j + 2)
                if j2 < n and toks[j2][0] not in (",", "}"):
                    j2 = _skip_expr(toks, j2)
                    item = OPAQUE
                obj[key] = item
                j = j2
            else:
                j = _skip_expr(toks, j)
        val, j = obj, j + 1
    else:
        return OPAQUE, _skip_expr(toks, i)
    if j < n and toks[j][0] not in (",", "}", "]", ")", ";"):
        return OPAQUE, _skip_expr(toks, i)
    return val, j


def _decl_value(stmt: Sequence[tuple]) -> Any:
    """The literal a `const NAME = <literal>;` declaration holds, else OPAQUE."""
    for idx, t in enumerate(stmt[:4]):
        if t[0] == "=":
            val, _j = _parse_value(stmt, idx + 1)
            return val
    return OPAQUE


# ---------------------------------------------------------------------------------------- views to industries

def build_view_industry(stmts: Sequence[tuple[str | None, list[tuple]]]) -> tuple[dict[str, Any], list[str]]:
    """`{view id: industry key or ALL}` from HUB_CATALOG + INDUSTRY_SIDEBAR_SPEC, and degraded notes."""
    notes: list[str] = []
    by_name: dict[str, list[list[tuple]]] = {}
    for name, st in stmts:
        if name:
            by_name.setdefault(name, []).append(st)
    hub_src = by_name.get(HUB_CATALOG_NAME) or []
    spec_src = by_name.get(SIDEBAR_SPEC_NAME) or []
    hubs = _decl_value(hub_src[0]) if len(hub_src) == 1 else OPAQUE
    spec = _decl_value(spec_src[0]) if len(spec_src) == 1 else OPAQUE
    if not isinstance(hubs, list):
        return {}, [f"{HUB_CATALOG_NAME} not readable: every view counts as every industry"]
    mfg_slot_hubs: set[str] = set()
    slot_owner: dict[str, str] = {}
    if isinstance(spec, dict):
        for label, body in spec.items():
            ind = INDUSTRY_LABELS.get(label)
            slots = body.get("slots") if isinstance(body, dict) else None
            if ind is None or not isinstance(slots, list):
                notes.append(f"{SIDEBAR_SPEC_NAME} entry {label!r} not readable")
                continue
            for s in slots:
                hub = s.get("hub") if isinstance(s, dict) else None
                if isinstance(hub, str):
                    slot_owner[hub] = ind if hub not in slot_owner or slot_owner[hub] == ind else ALL
                    if ind == "mfg":
                        mfg_slot_hubs.add(hub)
    else:
        notes.append(f"{SIDEBAR_SPEC_NAME} not readable: no Manufacturing views")
    seen: dict[str, set[str]] = {}
    for hub in hubs:
        if not isinstance(hub, dict) or not isinstance(hub.get("id"), str):
            notes.append("a HUB_CATALOG entry has no literal id")
            continue
        hid = hub["id"]
        tag = hub.get("industry")
        if "industry" in hub and not isinstance(tag, str):
            hub_ind = ALL
        elif isinstance(tag, str):
            hub_ind = INDUSTRY_LABELS.get(tag, ALL)
        else:
            hub_ind = "mfg" if hid in mfg_slot_hubs else ALL
        if isinstance(tag, str) and hid in mfg_slot_hubs:
            hub_ind = ALL
        if hid in slot_owner and slot_owner[hid] != hub_ind:
            hub_ind = ALL
        tabs = hub.get("tabs")
        if not isinstance(tabs, list):
            notes.append(f"hub {hid} tabs not readable")
            continue
        for tab in tabs:
            if not isinstance(tab, dict) or not isinstance(tab.get("view"), str):
                notes.append(f"hub {hid} has a tab without a literal view")
                continue
            ind = hub_ind
            if tab.get("mfgOnly") is True and hub_ind in ("mfg", ALL):
                ind = "mfg"
            elif "mfgOnly" in tab and tab.get("mfgOnly") is not False and not isinstance(tab.get("mfgOnly"), bool):
                ind = ALL
            views = [tab["view"]]
            match = tab.get("match")
            if isinstance(match, list):
                views += [m if isinstance(m, str) else "" for m in match]
                if any(not isinstance(m, str) for m in match):
                    ind = ALL
            elif "match" in tab:
                ind = ALL
            for v in views:
                if v:
                    seen.setdefault(v, set()).add(ind)
    out: dict[str, Any] = {}
    for v, inds in seen.items():
        ind = next(iter(inds)) if len(inds) == 1 else ALL
        pfx = next((p_ind for p, p_ind in VIEW_PREFIX_INDUSTRY if v.startswith(p)), None)
        if pfx is not None and ind != pfx:
            ind = ALL
        if pfx is None and ind not in ("mfg", ALL):
            ind = ALL   # a sibling hub holding a view without its prefix: trust neither
        out[v] = ind
    return out, notes


def views_industries(views: Iterable[str], view_ind: dict[str, Any]) -> Any:
    """Industries a set of views covers: ALL when any is unknown or on the shared spine. A view the catalog does not
    list but whose id carries a sibling prefix (`trd_parts`, `re_maintenance`: aliases setView rewrites) is that
    industry's; any other unlisted view is every industry."""
    inds: set[str] = set()
    for v in views:
        ind = view_ind.get(v)
        if ind is None:
            ind = next((p_ind for p, p_ind in VIEW_PREFIX_INDUSTRY if v.startswith(p)), ALL)
        if ind == ALL:
            return ALL
        inds.add(ind)
    return inds


# --------------------------------------------------------------------------------------------- the dispatcher

def _dispatch_groups(stmt: Sequence[tuple]) -> tuple[list[tuple[frozenset[str] | None, list[tuple]]], list[tuple]] | None:
    """Split the view dispatcher into `[(views or None for default/unknown, group tokens)]` plus the tokens outside
    the switch. None when the shape is not `switch (STATE.view) { case '...': ... }`."""
    n = len(stmt)
    start = -1
    for i in range(n - 6):
        if (stmt[i][1] == "switch" and stmt[i + 1][0] == "(" and stmt[i + 2][1] == "STATE" and stmt[i + 3][0] == "."
                and stmt[i + 4][1] == "view" and stmt[i + 5][0] == ")" and stmt[i + 6][0] == "{"):
            if start >= 0:
                return None   # two switches on the view: not the shape this reads
            start = i
    if start < 0:
        return None
    body_brace = stmt[start + 6][2]
    end = -1
    for j in range(start + 7, n):
        if stmt[j][0] == "}" and stmt[j][2] == body_brace - 1:
            end = j
            break
    if end < 0:
        return None
    outside = list(stmt[:start + 7]) + list(stmt[end:])
    groups: list[tuple[frozenset[str] | None, list[tuple]]] = []
    labels: list[str] | None = []
    cur: list[tuple] = []
    has_body = False
    i = start + 7
    while i < end:
        t = stmt[i]
        at_case_depth = t[2] == body_brace
        if at_case_depth and t[0] == "ID" and t[1] in ("case", "default"):
            if has_body:
                groups.append((frozenset(labels) if labels is not None else None, cur))
                labels, cur, has_body = [], [], False
            if t[1] == "default":
                if i + 1 >= end or stmt[i + 1][0] != ":":
                    return None
                labels = None
                i += 2
                continue
            lab = _unquote(stmt[i + 1][1]) if i + 2 < end and stmt[i + 1][0] == "STR" and stmt[i + 2][0] == ":" else None
            if lab is None:
                labels = None   # a computed case label: that group is core
                j = i + 1
                while j < end and not (stmt[j][0] == ":" and stmt[j][2] == body_brace):
                    j += 1
                i = j + 1
                continue
            if labels is not None:
                labels.append(lab)
            i += 3
            continue
        cur.append(t)
        has_body = True
        i += 1
    if has_body or labels:
        groups.append((frozenset(labels) if labels is not None else None, cur))
    # Fall-through: a group that does not end in `break;` / `return ...;` / `throw ...;` (directly, or as the last
    # statement of a single `{ }` block) also runs the next group's code for its own views.
    merged: list[tuple[frozenset[str] | None, list[tuple]]] = []
    carry: frozenset[str] | None = frozenset()
    for labs, toks in groups:
        eff = None if (labs is None or carry is None) else (labs | carry)
        merged.append((eff, toks))
        carry = frozenset() if _ends_switch_group(toks, body_brace) else eff
    return merged, outside


def _ends_switch_group(toks: Sequence[tuple], body_brace: int) -> bool:
    stmts = RS._split_js_statements(list(toks), body_brace, toks[0][3] if toks else 0) if toks else []
    if not stmts:
        return False
    last = stmts[-1]
    if last and last[0][1] in ("break", "return", "throw"):
        return True
    if last and last[0][0] == "{" and last[-1][0] == "}" and len(last) > 2:
        inner = RS._split_js_statements(list(last[1:-1]), body_brace + 1, last[0][3])
        return bool(inner) and bool(inner[-1]) and inner[-1][0][1] in ("break", "return", "throw")
    return False


# -------------------------------------------------------------------------------------------------- the graph

def _refs_of(toks: Sequence[tuple], names: dict[str, list[int]]) -> set[str]:
    out: set[str] = set()
    n = len(toks)
    for i, t in enumerate(toks):
        k, v = t[0], t[1]
        if k == "ID":
            if v in names:
                out.add(v)
            if v in ("window", "globalThis") and i + 2 < n and toks[i + 1][0] in (".", "?.") and toks[i + 2][0] == "PROP":
                w = f"window.{toks[i + 2][1]}"
                if w in names:
                    out.add(w)
        elif k in _LITERAL_KINDS:
            for w in _IDENT_RE.findall(v):
                if w in names:
                    out.add(w)
                    ww = f"window.{w}"
                    if ww in names:
                        out.add(ww)
    return out


def _tarjan_scc(n: int, adj: Sequence[Sequence[int]]) -> list[int]:
    """Component id per node (iterative Tarjan); ids come out in reverse topological order."""
    index = [-1] * n
    low = [0] * n
    on = [False] * n
    comp = [-1] * n
    stack: list[int] = []
    counter = 0
    ncomp = 0
    for root in range(n):
        if index[root] >= 0:
            continue
        work = [(root, 0)]
        index[root] = low[root] = counter
        counter += 1
        stack.append(root)
        on[root] = True
        while work:
            v, pi = work[-1]
            if pi < len(adj[v]):
                work[-1] = (v, pi + 1)
                w = adj[v][pi]
                if index[w] < 0:
                    index[w] = low[w] = counter
                    counter += 1
                    stack.append(w)
                    on[w] = True
                    work.append((w, 0))
                elif on[w]:
                    low[v] = min(low[v], index[w])
            else:
                work.pop()
                if work:
                    u = work[-1][0]
                    low[u] = min(low[u], low[v])
                if low[v] == index[v]:
                    while True:
                        w = stack.pop()
                        on[w] = False
                        comp[w] = ncomp
                        if w == v:
                            break
                    ncomp += 1
    return comp


def build_graph(stmts: Sequence[tuple[str | None, list[tuple]]], names: dict[str, list[int]]
                ) -> tuple[list[set[int]], list[tuple[frozenset[str], int]], list[int], list[str]]:
    """Unlabelled references (adjacency by statement index), view-labelled references of the dispatcher,
    in-degrees, and notes."""
    notes: list[str] = []
    n = len(stmts)
    adj_u: list[set[int]] = [set() for _ in range(n)]
    labelled: list[tuple[frozenset[str], int]] = []     # (views, target stmt)
    indeg = [0] * n
    disp = names.get(VIEW_DISPATCHER) or []
    disp_idx = disp[0] if len(disp) == 1 else -1
    if disp_idx < 0:
        notes.append(f"{VIEW_DISPATCHER} not found once: no view labels")
    for idx, (_name, st) in enumerate(stmts):
        if idx == disp_idx:
            parsed = _dispatch_groups(st)
            if parsed is None:
                notes.append(f"{VIEW_DISPATCHER} switch (STATE.view) not readable: no view labels")
                refs_u = _refs_of(st, names)
            else:
                groups, outside = parsed
                refs_u = _refs_of(outside, names)
                for labs, gt in groups:
                    for r in _refs_of(gt, names):
                        if labs is None or not labs:
                            refs_u.add(r)
                        else:
                            for tgt in names[r]:
                                labelled.append((labs, tgt))
                                indeg[tgt] += 1
        else:
            refs_u = _refs_of(st, names)
        for r in refs_u:
            for tgt in names[r]:
                if tgt != idx:
                    adj_u[idx].add(tgt)
                    indeg[tgt] += 1
    return adj_u, labelled, indeg, notes


def core_seeds(stmts: Sequence[tuple[str | None, list[tuple]]], names: dict[str, list[int]], indeg: Sequence[int]) -> list[int]:
    """Statements every industry runs: boot code, a declaration whose value is computed by a call at start-up,
    window.X declarations other than the industry objects, a name declared twice, and anything nothing in the file
    references."""
    out: list[int] = []
    for idx, (name, st) in enumerate(stmts):
        if name in INDUSTRY_OBJECT_ROOTS and len(names.get(name, ())) == 1 and not load_time_calls(st):
            continue    # called from other modules for its own industry only (seeded as that industry)
        if (name is None
                or name.startswith("window.")
                or len(names.get(name, ())) > 1
                or indeg[idx] == 0
                or load_time_calls(st)):
            out.append(idx)
    return out


def analyze_app_js(data: bytes | str, *, tokens: Sequence[tuple] | None = None) -> dict:
    """Owners, views and emitted markup tokens of every top-level declaration. Never raises on bad input: an
    unreadable file gives `{"ok": False}` and every caller then treats all of it as core."""
    try:
        text = _decode(data)
    except UnicodeDecodeError:
        return {"ok": False, "why": "js/app.js is not UTF-8"}
    sha = hashlib.sha256(text.encode("utf-8")).hexdigest()
    stmts = split_app_statements(text, tokens)
    if stmts is None:
        return {"ok": False, "why": "js/app.js does not read as one IIFE of statements", "sha256": sha}
    names: dict[str, list[int]] = {}
    for idx, (name, _st) in enumerate(stmts):
        if name:
            names.setdefault(name, []).append(idx)
    notes: list[str] = []
    view_ind, vnotes = build_view_industry(stmts)
    notes += vnotes

    n = len(stmts)
    adj_u, labelled, indeg, gnotes = build_graph(stmts, names)
    notes += gnotes

    # Seeds as bit masks: bit 0 core, then one bit per distinct view set, then one per industry object.
    label_bits: dict[frozenset[str], int] = {}
    bit_views: list[Any] = [ALL]
    bit_inds: list[Any] = [ALL]
    seed = [0] * n
    for idx in core_seeds(stmts, names, indeg):
        seed[idx] |= 1
    for labs, tgt in labelled:
        b = label_bits.get(labs)
        if b is None:
            b = len(bit_views)
            label_bits[labs] = b
            bit_views.append(labs)
            bit_inds.append(views_industries(labs, view_ind))
        seed[tgt] |= 1 << b
    for obj, ind in INDUSTRY_OBJECT_ROOTS.items():
        for tgt in names.get(obj, ()):
            b = len(bit_views)
            bit_views.append(ALL)
            bit_inds.append({ind})
            seed[tgt] |= 1 << b

    adj = [sorted(s) for s in adj_u]
    comp = _tarjan_scc(n, adj)
    ncomp = (max(comp) + 1) if comp else 0
    cmask = [0] * ncomp
    for v in range(n):
        cmask[comp[v]] |= seed[v]
    cadj: list[set[int]] = [set() for _ in range(ncomp)]
    for v in range(n):
        for w in adj[v]:
            if comp[v] != comp[w]:
                cadj[comp[v]].add(comp[w])
    # Tarjan numbers components in reverse topological order: highest id first is a source order.
    for c in range(ncomp - 1, -1, -1):
        m = cmask[c]
        if m:
            for d in cadj[c]:
                cmask[d] |= m

    symbols: dict[str, dict] = {}
    for idx, (name, st) in enumerate(stmts):
        if not name:
            continue
        m = cmask[comp[idx]]
        rec = symbols.get(name)
        if rec is None:
            rec = symbols[name] = {"core": False, "industries": set(), "views": set()}
        if m == 0 or m & 1:
            rec["core"] = True
            continue
        b = 1
        mm = m >> 1
        while mm:
            if mm & 1:
                vs, inds = bit_views[b], bit_inds[b]
                if vs == ALL:
                    rec["views"] = ALL
                elif rec["views"] != ALL:
                    rec["views"] |= set(vs)
                if inds == ALL:
                    rec["industries"] = ALL
                elif rec["industries"] != ALL:
                    rec["industries"] |= set(inds)
            b += 1
            mm >>= 1
    sym_out: dict[str, dict] = {}
    for name, rec in symbols.items():
        if rec["core"] or rec["industries"] == ALL or not rec["industries"]:
            sym_out[name] = {"owners": ALL, "views": ALL if (rec["core"] or rec["views"] == ALL) else sorted(rec["views"])}
        else:
            sym_out[name] = {"owners": sorted(rec["industries"]), "views": ALL if rec["views"] == ALL else sorted(rec["views"])}
        if len(names.get(name, ())) > 1:
            sym_out[name]["dup"] = True

    emits: dict[str, dict[str, list[str]]] = {}
    sym_words: dict[str, set[str]] = {}
    prefix_writers: dict[str, set[str]] = {}
    for idx, (name, st) in enumerate(stmts):
        owner = name or f"@init:{idx}"
        if name:
            e = emitted_tokens(st)
            if any(e.values()):
                prev = emits.get(name)
                if prev is None:
                    emits[name] = {k: sorted(v) for k, v in e.items() if v}
                else:
                    for k, v in e.items():
                        if v:
                            prev[k] = sorted(set(prev.get(k, ())) | v)
        words, prefixes = literal_class_words(st)
        if words:
            sym_words.setdefault(owner, set()).update(words)
        for p in prefixes:
            prefix_writers.setdefault(p, set()).add(owner)
    known = {c for e in emits.values() for c in e.get("class", ())}
    class_words: dict[str, set[str]] = {}
    for owner, words in sym_words.items():
        for w in words:
            if w in known or "-" in w or "_" in w:
                class_words.setdefault(w, set()).add(owner)
    return {
        "ok": True,
        "builderVersion": BUILDER_VERSION,
        "sha256": sha,
        "notes": notes,
        "viewIndustry": dict(sorted(view_ind.items())),
        "dispatchViews": sorted({v for labs in label_bits for v in labs}),
        "symbols": dict(sorted(sym_out.items())),
        "emits": dict(sorted(emits.items())),
        # Every class-like word any literal holds, and every prefix completed at run time (`is-${tone}`, 'row-' + k),
        # with the declarations (or `@init:N` start-up statements) that hold it: a class handed through ${...} or
        # a variable is still written by whoever holds its text (CSS footprints, red-team 2026-12-08).
        "classWords": {w: sorted(s) for w, s in sorted(class_words.items())},
        "classPrefixes": {p: sorted(s) for p, s in sorted(prefix_writers.items())},
    }


def symbol_footprint(analysis: dict, name: str) -> tuple[Any, Any]:
    """(industries set or ALL, views set or ALL) of one declaration; unknown names are core."""
    if not analysis.get("ok"):
        return ALL, ALL
    rec = (analysis.get("symbols") or {}).get(name)
    if rec is None or rec.get("dup"):
        return ALL, ALL
    owners = rec.get("owners")
    views = rec.get("views")
    inds = ALL if owners == ALL else set(owners)
    return inds, (ALL if views == ALL else set(views))


_PURE_DATA_KINDS = frozenset({"STR", "NUM", "TPL", "RX", "[", "]", "{", "}", ",", ":", "-", "+", ";"})


def load_time_safe(stmt: Sequence[tuple]) -> bool:
    """True when running this top-level statement only defines something: a function or class declaration, or a
    `const|let|var|window.X =` whose value is a function, arrow, class or plain data (strings, numbers, arrays and
    objects of them). Anything else computes its value when the app starts, for every industry, and in order: an
    edit there (or a new one) reaches all of them however few declarations read the name."""
    if not stmt or load_time_calls(stmt):
        return False
    i = 0
    if stmt[0][1] == "export":
        i += 1
    if i < len(stmt) and stmt[i][1] == "async":
        i += 1
    if i < len(stmt) and stmt[i][1] in ("function", "class"):
        return True
    eq = next((j for j, t in enumerate(stmt[:6]) if t[0] == "="), -1)
    if eq < 0:
        return False
    init = list(stmt[eq + 1:])
    if init and init[-1][0] == ";":
        init = init[:-1]
    if not init:
        return False
    if init[0][1] == "async" and len(init) > 1:
        if init[1][1] == "function":
            return True
        if init[1][0] == "ID" and len(init) > 2 and init[2][0] == "=>":
            return True
        if init[1][0] == "(":
            init = init[1:]
    k0, v0 = init[0][0], init[0][1]
    if v0 in ("function", "class"):
        return True
    if k0 == "ID" and len(init) > 1 and init[1][0] == "=>":
        return True
    if k0 == "(":
        depth = 0
        for j, t in enumerate(init):
            if t[0] == "(":
                depth += 1
            elif t[0] == ")":
                depth -= 1
                if depth == 0:
                    return j + 1 < len(init) and init[j + 1][0] == "=>"
        return False
    for j, t in enumerate(init):
        if t[0] in _PURE_DATA_KINDS:
            continue
        if t[0] == "ID" and t[1] in ("true", "false", "null", "undefined"):
            continue
        if t[0] == "ID" and j + 1 < len(init) and init[j + 1][0] == ":" and j > 0 and init[j - 1][0] in ("{", ","):
            continue   # an object key
        return False
    return True


def _skip_balanced(toks: Sequence[tuple], i: int) -> int:
    """Index after the bracket group opening at toks[i] (`{`, `(`, `[`, template heads count as openers)."""
    depth = 0
    n = len(toks)
    while i < n:
        k = toks[i][0]
        if k in ("(", "[", "{", "TPL_HEAD"):
            depth += 1
        elif k in (")", "]", "}", "TPL_TAIL"):
            depth -= 1
            if depth == 0:
                return i + 1
        i += 1
    return n


def load_time_calls(stmt: Sequence[tuple]) -> bool:
    """True when running this top-level statement calls something right away (a call, `new`, a tagged template)
    outside the bodies of the functions, arrows and methods it only defines. Such a statement is start-up code:
    whatever it calls runs for every industry."""
    if not stmt:
        return False
    i = 0
    if stmt[0][1] == "export":
        i += 1
    if i < len(stmt) and stmt[i][1] == "async":
        i += 1
    if i < len(stmt) and stmt[i][1] == "function":
        return False                      # a function declaration runs nothing
    if i < len(stmt) and stmt[i][1] == "class":
        i += 1                            # a class body: methods only define, but `extends f()` / fields run
    n = len(stmt)
    while i < n:
        k, v = stmt[i][0], stmt[i][1]
        if v == "function":               # a function expression: skip its parameters and body
            j = i + 1
            while j < n and stmt[j][0] != "{":
                j += 1
            i = _skip_balanced(stmt, j)
            continue
        if k == "=>":                     # an arrow: skip its body (a block, or one expression)
            j = i + 1
            if j < n and stmt[j][0] == "{":
                i = _skip_balanced(stmt, j)
                continue
            depth = 0
            while j < n:
                kj = stmt[j][0]
                if depth == 0 and kj in (",", ")", "]", "}", ";"):
                    break
                if kj in ("(", "[", "{", "TPL_HEAD"):
                    depth += 1
                elif kj in (")", "]", "}", "TPL_TAIL"):
                    depth -= 1
                j += 1
            i = j
            continue
        if v == "new" and k == "ID":
            return True
        if k == "(" and i > 0 and stmt[i - 1][0] in ("}", "?."):
            return True                   # `function () {...}()` called where it stands, or `f?.()`
        if k == "(" and i > 0 and stmt[i - 1][0] in ("ID", "PROP", ")", "]") and stmt[i - 1][1] not in (
                "if", "for", "while", "switch", "catch", "function", "typeof", "return", "of", "in"):
            close = _skip_balanced(stmt, i)
            if close < n and stmt[close][0] == "{":   # `name(...) {`: a method being defined, not a call
                i = _skip_balanced(stmt, close)
                continue
            if close < n and stmt[close][0] == "=>":  # `(a, b) =>` after an identifier cannot happen; be safe
                i = close
                continue
            return True
        if k in ("TPL", "TPL_HEAD") and i > 0 and stmt[i - 1][0] in ("ID", "PROP", ")", "]"):
            return True                   # a tagged template is a call
        i += 1
    return False


def prefix_rule_industry(name: str) -> str | None:
    """The industry release_scope's name-prefix rules give a symbol, or None when they say nothing about one."""
    for rule in RS._APP_SYMBOL_RULES:
        if rule[1].match(name):
            return PREFIX_RULE_INDUSTRY.get(rule[0], "") or ""
    return None


# ----------------------------------------------------------------------------------------- markup in strings

_TAG_RE = re.compile(r"<(/?)([A-Za-z][A-Za-z0-9:-]*|\x00)")
_ATTR_RE = re.compile(
    r"""\s*([^\s"'>/=\x00][^\s"'>/=]*|\x00)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?"""
)


def scan_markup(text: str) -> tuple[list[tuple[str, bool, list[tuple[str, str | None]]]], list[str], bool]:
    """Read HTML-ish text (template slots as SLOT): `([(tag, closing, [(attr, value)])], [text runs], ok)`.

    `ok` is False when a tag does not close inside the text (the rest is then compared as raw text)."""
    tags: list[tuple[str, bool, list[tuple[str, str | None]]]] = []
    texts: list[str] = []
    pos, n = 0, len(text)
    ok = True
    while pos < n:
        lt = text.find("<", pos)
        if lt < 0:
            texts.append(text[pos:])
            break
        if text.startswith("<!--", lt):
            texts.append(text[pos:lt])
            end = text.find("-->", lt + 4)
            if end < 0:
                ok = False
                texts.append(text[lt:])
                break
            pos = end + 3
            continue
        m = _TAG_RE.match(text, lt)
        if not m:
            texts.append(text[pos:lt + 1])
            pos = lt + 1
            continue
        texts.append(text[pos:lt])
        closing, name = m.group(1) == "/", m.group(2).lower()
        i = m.end()
        attrs: list[tuple[str, str | None]] = []
        while True:
            while i < n and text[i] in " \t\n\r":
                i += 1
            if i >= n:
                ok = False
                break
            if text[i] == ">" or text.startswith("/>", i):
                i += 1 if text[i] == ">" else 2
                break
            am = _ATTR_RE.match(text, i)
            if not am or am.end() == i:
                ok = False
                break
            val = am.group(2) if am.group(2) is not None else (am.group(3) if am.group(3) is not None else am.group(4))
            attrs.append((am.group(1).lower(), val))
            i = am.end()
        tags.append((name, closing, attrs))
        if not ok:
            texts.append(text[i:])
            break
        if name in ("script", "style") and not closing:
            end = text.lower().find(f"</{name}", i)
            body_end = n if end < 0 else end
            texts.append(("\x01script:" if name == "script" else "\x01style:") + text[i:body_end])
            pos = body_end
            continue
        pos = i
    return tags, texts, ok


def _class_words(val: str | None) -> set[str]:
    """Literal class words of a class attribute (words that touch a ${...} slot are not literal)."""
    if not val:
        return set()
    out: set[str] = set()
    for w in val.split():
        if SLOT not in w and w:
            out.add(w)
    return out


def literal_groups(toks: Sequence[tuple]) -> list[list[int]]:
    """Token indices of each string literal: a STR alone, or a template's TPL / TPL_HEAD..TPL_MID..TPL_TAIL pieces."""
    groups: list[list[int]] = []
    stack: list[list[int]] = []
    for i, t in enumerate(toks):
        k = t[0]
        if k in ("STR", "TPL"):
            groups.append([i])
        elif k == "TPL_HEAD":
            g = [i]
            groups.append(g)
            stack.append(g)
        elif k == "TPL_MID":
            if stack:
                stack[-1].append(i)
        elif k == "TPL_TAIL":
            if stack:
                stack.pop().append(i)
    return groups


def literal_text(toks: Sequence[tuple], group: Sequence[int]) -> str:
    """The text of one literal with SLOT where each ${...} sits."""
    parts: list[str] = []
    for i in group:
        k, v = toks[i][0], toks[i][1]
        if k == "STR":
            u = _unquote(v)
            parts.append(u if u is not None else v[1:-1])
        elif k == "TPL":
            parts.append(v[1:-1])
        elif k == "TPL_HEAD":
            parts.append(v[1:-2])
        elif k == "TPL_MID":
            parts.append(v[1:-2])
        elif k == "TPL_TAIL":
            parts.append(v[1:-1])
    return SLOT.join(parts)


_HTMLISH_RE = re.compile(r"<(?:/?[A-Za-z]|!--)")


_RUNTIME_PREFIX_RE = re.compile(r"([A-Za-z_][A-Za-z0-9_-]*[-_])\x00")


def literal_class_words(stmt: Sequence[tuple]) -> tuple[set[str], set[str]]:
    """Class-like words in every literal of a statement, and class prefixes finished at run time: a word that runs
    into a ${...} (`is-${tone}`) or a string ending in - or _ that is joined with + ('row-' + k)."""
    words: set[str] = set()
    prefixes: set[str] = set()
    for g in literal_groups(stmt):
        txt = literal_text(stmt, g)
        for w in _WORD_RE.findall(txt.replace(SLOT, " ")):
            if len(w) >= 2:
                words.add(w)
        if SLOT in txt:
            prefixes.update(_RUNTIME_PREFIX_RE.findall(txt))
    n = len(stmt)
    for i, t in enumerate(stmt):
        if t[0] == "STR" and i + 1 < n and stmt[i + 1][0] == "+":
            u = _unquote(t[1]) or ""
            m = re.search(r"([A-Za-z_][A-Za-z0-9_-]*[-_])$", u)
            if m:
                prefixes.add(m.group(1))
    return words, prefixes


def emitted_tokens(stmt: Sequence[tuple]) -> dict[str, set[str]]:
    """Class / id / data-* names a statement writes: markup attributes in its literals, and the string arguments of
    `classList.add/toggle/replace` and `className =` (an element can get a class from code as well as markup)."""
    cls: set[str] = set()
    ids: set[str] = set()
    data: set[str] = set()
    for g in literal_groups(stmt):
        txt = literal_text(stmt, g)
        if "<" not in txt:
            continue
        tags, _texts, _ok = scan_markup(txt)
        for _name, closing, attrs in tags:
            if closing:
                continue
            for a, v in attrs:
                if a == "class":
                    cls |= _class_words(v)
                elif a == "id" and v and SLOT not in v:
                    ids.add(v)
                elif a.startswith("data-") and SLOT not in a:
                    data.add(a)
    n = len(stmt)
    for i, t in enumerate(stmt):
        if t[0] == "PROP" and t[1] in ("add", "toggle", "replace") and i >= 2 and stmt[i - 2][1] == "classList" and i + 1 < n and stmt[i + 1][0] == "(":
            j = i + 2
            while j < n and stmt[j][0] != ")":
                if stmt[j][0] == "STR":
                    u = _unquote(stmt[j][1])
                    if u:
                        cls |= {w for w in u.split() if w}
                j += 1
        if t[0] == "PROP" and t[1] == "className" and i + 1 < n and stmt[i + 1][0] == "=":
            j = i + 2
            while j < n and stmt[j][0] not in (";",) and stmt[j][3] >= stmt[i][3]:
                if stmt[j][0] == "STR":
                    u = _unquote(stmt[j][1])
                    if u:
                        cls |= {w for w in u.split() if w}
                elif stmt[j][0] in _TPL_KINDS:
                    cls |= {w for w in literal_text(stmt, [j]).split() if w and SLOT not in w}
                j += 1
    return {"class": cls, "id": ids, "data": data}


# ---------------------------------------------------------------------------------------------- hook tokens

_STR_LIT_RE = re.compile(r"""'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`""", re.S)
_SEL_CLASS_RE = re.compile(r"\.(-?[A-Za-z_][A-Za-z0-9_-]*)")
_SEL_ID_RE = re.compile(r"#(-?[A-Za-z_][A-Za-z0-9_-]*)")
_SEL_DATA_RE = re.compile(r"\[\s*(data-[A-Za-z0-9_-]+)", re.I)
_ATTR_SUB_RE = re.compile(r"""\[\s*(class|id|data-[A-Za-z0-9_-]+)\s*([~|^$*]?=)\s*["']?([^"'\]\s]*)""", re.I)
_DYN_PREFIX_RE = re.compile(r"""[.#]([A-Za-z_][A-Za-z0-9_-]*[-_])(?:\$\{|['"]\s*\+)""")
_CLASSLIST_CALL_RE = re.compile(r"""classList\s*\.\s*(?:add|remove|toggle|contains|replace)\s*\(([^)]{0,400})\)""")
_BYID_RE = re.compile(r"""(?:getElementById|(?<![A-Za-z0-9_$.])\$)\s*\(\s*(['"`])([^'"`\n]{1,120})\1""")
_BYID_DYN_RE = re.compile(r"""(?:getElementById|(?<![A-Za-z0-9_$.])\$)\s*\(\s*(?:`([A-Za-z0-9_-]{1,60})\$\{|(['"])([A-Za-z0-9_-]{1,60})\2\s*\+)""")
_BYCLASS_RE = re.compile(r"""getElementsByClassName\s*\(\s*(['"`])([^'"`\n]{1,200})\1""")
_DATASET_RE = re.compile(r"""\.dataset\s*(?:\.\s*([A-Za-z_$][A-Za-z0-9_$]*)|\[\s*(['"])([A-Za-z0-9_$]+)\2\s*\]|(\[))""")
_GETATTR_RE = re.compile(r"""(?:get|set|has|remove|toggle)Attribute\s*\(\s*(['"`])(data-[A-Za-z0-9_-]+)\1""")
_CLASSNAME_STMT_RE = re.compile(r"""className[^;\n]{0,300}""")
_WORD_RE = re.compile(r"[A-Za-z_][A-Za-z0-9_-]*")


def _camel_to_data(name: str) -> str:
    return "data-" + re.sub(r"([A-Z])", lambda m: "-" + m.group(1).lower(), name)


_CLASS_ATTR_ANY_RE = re.compile(r"""class(?:Name)?\s*=\s*\\*(["'])(.*?)\\*\1""")
_LOGIC_LINE_TRIGGER_RE = re.compile(
    r"\.(?:includes|indexOf|lastIndexOf|startsWith|endsWith|match|matchAll|test|search|replace|replaceAll|split)\s*\(|[!=]==")


def _attr_words(val: str) -> set[str]:
    v = re.sub(r"\$\{[^}]*\}", " ", val)
    v = re.sub(r"\\[A-Za-z]", " ", v)
    return {w for w in _WORD_RE.findall(v) if len(w) >= 2}


def scan_hooks(texts: Iterable[str], *, gate: bool = False) -> dict[str, Any]:
    """Hook tokens found in logic / gate source texts (see the module docstring). `gate`: the texts are gate or
    tool scripts, where any `class="..."` text (a string, a regex literal) is something a check reads; in runtime
    code that holds only on a line that also compares or matches strings."""
    cls: set[str] = set()
    ids: set[str] = set()
    data: set[str] = set()
    cls_prefix: set[str] = set()
    id_prefix: set[str] = set()
    cls_sub: set[str] = set()
    any_data = False
    files = 0
    for txt in texts:
        files += 1
        for m in _STR_LIT_RE.finditer(txt):
            s = m.group(0)[1:-1]
            if "." in s:
                for w in _SEL_CLASS_RE.findall(s):
                    cls.add(w)
            if "#" in s:
                for w in _SEL_ID_RE.findall(s):
                    ids.add(w)
            if "[" in s:
                for w in _SEL_DATA_RE.findall(s):
                    data.add(w.lower())
                for attr, op, val in _ATTR_SUB_RE.findall(s):
                    a = attr.lower()
                    if a == "class":
                        if op in ("^=", "*=", "$=", "|="):
                            if val:
                                cls_sub.add(val)
                            else:
                                cls_sub.add("")
                        elif op in ("=", "~=") and val:
                            cls |= set(val.split())
                    elif a == "id" and val:
                        if op == "=":
                            ids.add(val)
                        else:
                            id_prefix.add(val)
                    elif a.startswith("data-"):
                        data.add(a)
        for m in _DYN_PREFIX_RE.finditer(txt):
            p = m.group(1)
            (cls_prefix if txt[m.start()] == "." else id_prefix).add(p)
        for args in _CLASSLIST_CALL_RE.findall(txt):
            for lm in _STR_LIT_RE.finditer(args):
                s = lm.group(0)
                body = s[1:-1]
                if s[0] == "`" and "${" in body:
                    head = body.split("${", 1)[0]
                    if head:
                        cls_prefix.add(head.split()[-1] if head.split() else head)
                    else:
                        cls_sub.add("")
                    body = re.sub(r"\$\{[^}]*\}", " ", body)
                cls |= {w for w in body.split() if w}
            if re.search(r"""['"]\s*\+""", args):
                for lm in re.finditer(r"""(['"])([A-Za-z0-9_-]+)\1\s*\+""", args):
                    cls_prefix.add(lm.group(2))
        for _q, v in _BYID_RE.findall(txt):
            if "${" in v:
                head = v.split("${", 1)[0]
                id_prefix.add(head)
            else:
                ids.add(v.lstrip("#"))
        for a, _q, b in _BYID_DYN_RE.findall(txt):
            id_prefix.add(a or b)
        for _q, v in _BYCLASS_RE.findall(txt):
            cls |= {w for w in re.sub(r"\$\{[^}]*\}", " ", v).split() if w}
        for camel, _q, key, dyn in _DATASET_RE.findall(txt):
            if dyn:
                any_data = True
            elif camel or key:
                data.add(_camel_to_data(camel or key))
        for _q, a in _GETATTR_RE.findall(txt):
            data.add(a.lower())
        for m in _CLASSNAME_STMT_RE.finditer(txt):
            seg = m.group(0)
            for lm in _STR_LIT_RE.finditer(seg):
                body = lm.group(0)[1:-1]
                if "${" in body:
                    head = body.split("${", 1)[0].split()
                    if head:
                        cls_prefix.add(head[-1])
                    body = re.sub(r"\$\{[^}]*\}", " ", body)
                cls |= {w for w in _WORD_RE.findall(body)}
        if "class" in txt:
            if gate:
                for m in _CLASS_ATTR_ANY_RE.finditer(txt):
                    cls |= _attr_words(m.group(2))
            else:
                for line in txt.splitlines():
                    if "class" in line and _LOGIC_LINE_TRIGGER_RE.search(line):
                        for m in _CLASS_ATTR_ANY_RE.finditer(line):
                            cls |= _attr_words(m.group(2))
    return {
        "classes": cls,
        "ids": ids,
        "data": data,
        "classPrefixes": {p for p in cls_prefix if p},
        "classSubstrings": cls_sub,
        "idPrefixes": {p for p in id_prefix if p},
        "anyData": any_data,
        "files": files,
    }


def is_hook_class(tok: str, hooks: dict | None) -> bool:
    """True when a class token is (or may be) a hook. Without a hook index every class is one."""
    if hooks is None:
        return True
    if tok in hooks["classes"]:
        return True
    if "" in hooks["classSubstrings"]:
        return True
    if any(tok.startswith(p) for p in hooks["classPrefixes"]):
        return True
    return any(s and s in tok for s in hooks["classSubstrings"])


def is_hook_token(kind: str, tok: str, hooks: dict | None) -> bool:
    if hooks is None:
        return True
    if kind == "class":
        return is_hook_class(tok, hooks)
    if kind == "id":
        return tok in hooks["ids"] or any(tok.startswith(p) for p in hooks["idPrefixes"])
    if kind == "data":
        return hooks["anyData"] or tok in hooks["data"]
    return True


def hooks_to_json(h: dict) -> dict:
    return {k: (sorted(v) if isinstance(v, set) else v) for k, v in h.items()}


def hooks_from_json(d: dict) -> dict:
    out = dict(d)
    for k in ("classes", "ids", "data", "classPrefixes", "classSubstrings", "idPrefixes"):
        out[k] = set(d.get(k) or ())
    return out


# ----------------------------------------------------------------------------------- markup-only (plan 4.2)

COSMETIC_ATTRS = frozenset({"class", "style", "title", "aria-label"})


def markup_only_diff(base_stmt: Sequence[tuple], head_stmt: Sequence[tuple], hooks: dict | None) -> tuple[bool, str]:
    """Plan 4.2: is the change from base_stmt to head_stmt markup only?

    Holds when: the token kinds are the same and every token outside string literals is unchanged (so nothing inside
    ${...} changes); every literal that changed reads as markup (has a tag) before or after; its tags are the same
    sequence; per tag, attributes other than class / style / title / aria-label are the same names and values in the
    same order (those four may be added, dropped or edited); no class word added or removed is a hook; the text of a
    <script> is unchanged. Anything else: False with the first reason."""
    if len(base_stmt) != len(head_stmt):
        return False, "token count changed"
    changed_literals: set[int] = set()
    groups = literal_groups(head_stmt)
    owner: dict[int, int] = {}
    for gi, g in enumerate(groups):
        for i in g:
            owner[i] = gi
    for i, (bt, ht) in enumerate(zip(base_stmt, head_stmt)):
        if bt[0] != ht[0]:
            return False, "token kinds changed"
        if bt[1] == ht[1]:
            continue
        if bt[0] not in _LITERAL_KINDS:
            return False, f"code changed ({bt[1][:40]!r} -> {ht[1][:40]!r})"
        if i not in owner:
            return False, "string literal outside a known literal changed"
        changed_literals.add(owner[i])
    if not changed_literals:
        return True, "no literal changed"
    b_groups = literal_groups(base_stmt)
    if [list(g) for g in b_groups] != [list(g) for g in groups]:
        return False, "template structure changed"
    for gi in sorted(changed_literals):
        tb = literal_text(base_stmt, b_groups[gi])
        th = literal_text(head_stmt, groups[gi])
        if not (_HTMLISH_RE.search(tb) or _HTMLISH_RE.search(th)):
            return False, "a string that is not markup changed (a key, selector, URL or plain text)"
        ctx_why = _logic_context(head_stmt, groups[gi][0], groups[gi][-1])
        if ctx_why:
            return False, f"a markup string is {ctx_why}, so its text is logic"
        ok, why = _markup_pair_ok(tb, th, hooks)
        if not ok:
            return False, why
    return True, "markup only"


_COMPARE_OPS = frozenset({"===", "!==", "==", "!="})
_LOGIC_CALLS = frozenset({
    "includes", "indexOf", "lastIndexOf", "startsWith", "endsWith", "match", "matchAll", "test", "replace",
    "replaceAll", "split", "search", "localeCompare", "querySelector", "querySelectorAll", "closest", "matches",
    "getElementById", "getElementsByClassName", "setItem", "getItem", "removeItem", "getAttribute", "setAttribute",
    "hasAttribute", "fetch", "postMessage", "has", "get", "set", "delete",
})


def _logic_context(toks: Sequence[tuple], first: int, last: int) -> str:
    """Why a literal at toks[first..last] is read by logic rather than shown: compared (`===`, `case`) or passed
    straight to a string-matching, selector, storage or network call. Empty when it is not."""
    prev = toks[first - 1] if first > 0 else None
    prev2 = toks[first - 2] if first > 1 else None
    nxt = toks[last + 1] if last + 1 < len(toks) else None
    if prev is not None and (prev[0] in _COMPARE_OPS or (prev[0] == "ID" and prev[1] == "case")):
        return "compared"
    if nxt is not None and nxt[0] in _COMPARE_OPS:
        return "compared"
    if prev is not None and prev[0] == "(" and prev2 is not None and prev2[0] in ("PROP", "ID") and prev2[1] in _LOGIC_CALLS:
        return f"passed to {prev2[1]}()"
    return ""


def _markup_pair_ok(tb: str, th: str, hooks: dict | None) -> tuple[bool, str]:
    tags_b, texts_b, ok_b = scan_markup(tb)
    tags_h, texts_h, ok_h = scan_markup(th)
    if not (ok_b and ok_h):
        return False, "markup does not read cleanly"
    if [(t[0], t[1]) for t in tags_b] != [(t[0], t[1]) for t in tags_h]:
        return False, "tag added, removed or reordered"
    for (name, _c, ab), (_n2, _c2, ah) in zip(tags_b, tags_h):
        keep_b = [(a, v) for a, v in ab if a not in COSMETIC_ATTRS]
        keep_h = [(a, v) for a, v in ah if a not in COSMETIC_ATTRS]
        if keep_b != keep_h:
            changed = sorted({a for a, _v in keep_b} ^ {a for a, _v in keep_h}) or sorted(
                {a for (a, v) in keep_b if (a, v) not in keep_h})
            return False, f"<{name}> attribute {', '.join(changed[:2]) or '?'} changed"
        for kind in ("class",):
            wb = set().union(*[_class_words(v) for a, v in ab if a == kind]) if ab else set()
            wh = set().union(*[_class_words(v) for a, v in ah if a == kind]) if ah else set()
            slots_b = sum((v or "").count(SLOT) for a, v in ab if a == kind)
            slots_h = sum((v or "").count(SLOT) for a, v in ah if a == kind)
            if slots_b != slots_h:
                return False, f"<{name}> class slot moved"
            for w in sorted(wb ^ wh):
                if is_hook_class(w, hooks):
                    return False, f"hook class {w!r} added or removed"
        for a, v in ab + ah:
            if a in ("style", "title", "aria-label") and v and "<" in v:
                return False, f"<{name}> {a} holds markup"
    sb = [t for t in texts_b if t.startswith("\x01script:")]
    sh = [t for t in texts_h if t.startswith("\x01script:")]
    if sb != sh:
        return False, "<script> text changed"
    return True, ""


# -------------------------------------------------------------------------------------------- CSS footprint

def css_rules(text: str) -> list[tuple[str, str, str]] | None:
    """`[(at-rule context, selector, body)]` of a stylesheet; None when braces do not balance."""
    s = re.sub(r"/\*[\s\S]*?\*/", "", text)
    out: list[tuple[str, str, str]] = []
    ctx: list[str] = []
    i, n, start = 0, len(s), 0
    while i < n:
        c = s[i]
        if c == "{":
            head = s[start:i].strip()
            if head.startswith("@") and re.match(r"@(?:media|supports|layer|container|document)\b", head):
                ctx.append(" ".join(head.split()))
                start = i + 1
            else:
                depth, j = 1, i + 1
                while j < n and depth:
                    if s[j] == "{":
                        depth += 1
                    elif s[j] == "}":
                        depth -= 1
                    j += 1
                if depth:
                    return None
                out.append((" | ".join(ctx), " ".join(head.split()), " ".join(s[i + 1:j - 1].split())))
                i = j
                start = j
                continue
        elif c == "}":
            if not ctx:
                return None
            ctx.pop()
            start = i + 1
        elif c == ";" and not ctx and s[start:i].strip().startswith("@"):
            out.append(("", " ".join(s[start:i].split()), ""))
            start = i + 1
        i += 1
    if ctx or s[start:].strip():
        return None
    return out


def css_changed_selectors(base: str | None, head: str | None) -> list[tuple[str, str]] | None:
    """`[(context, selector)]` of rules added, removed, edited or moved (order decides which of two equal rules
    wins); None when a file does not read as CSS."""
    import difflib
    rb = css_rules(base) if base is not None else []
    rh = css_rules(head) if head is not None else []
    if rb is None or rh is None:
        return None
    lo = 0
    while lo < len(rb) and lo < len(rh) and rb[lo] == rh[lo]:
        lo += 1
    hb, hh = len(rb), len(rh)
    while hb > lo and hh > lo and rb[hb - 1] == rh[hh - 1]:
        hb -= 1
        hh -= 1
    mid_b, mid_h = rb[lo:hb], rh[lo:hh]
    out: set[tuple[str, str]] = set()
    if len(mid_b) + len(mid_h) > CSS_DIFF_MAX_RULES:
        # A large middle (many repeated rules can make an exact diff take minutes, under the lock): every rule in
        # it counts as changed, which is wider, never narrower (red-team 2026-12-08 round 2).
        out.update((c, sel) for (c, sel, _b) in mid_b + mid_h)
        return sorted(out)
    sm = difflib.SequenceMatcher(None, mid_b, mid_h, autojunk=False)
    for op, i1, i2, j1, j2 in sm.get_opcodes():
        if op == "equal":
            continue
        out.update((c, sel) for (c, sel, _b) in mid_b[i1:i2])
        out.update((c, sel) for (c, sel, _b) in mid_h[j1:j2])
    return sorted(out)


CSS_DIFF_MAX_RULES = 400   # rules between the first and last difference that get an exact (order-aware) diff


def selector_classes(selector: str) -> list[set[str]] | None:
    """Class tokens per comma part of a selector; None for a part with no class or with `:not(`, `:has(`,
    `:is(` / `:where(` (it can style elements without those classes)."""
    out: list[set[str]] = []
    for part in _split_selector_list(selector):
        if re.search(r":(?:not|has|is|where)\(", part, re.I):
            return None
        p = re.sub(r"\[[^\]]*\]", " ", part)
        p = re.sub(r"(['\"]).*?\1", " ", p)
        toks = set(_SEL_CLASS_RE.findall(p))
        if not toks:
            return None
        out.append(toks)
    return out


def _split_selector_list(sel: str) -> list[str]:
    parts, depth, cur = [], 0, []
    for ch in sel:
        if ch in "([":
            depth += 1
        elif ch in ")]":
            depth -= 1
        if ch == "," and depth == 0:
            parts.append("".join(cur))
            cur = []
        else:
            cur.append(ch)
    parts.append("".join(cur))
    return [p.strip() for p in parts if p.strip()]


def class_emitters(analysis: dict) -> dict[str, set[str]]:
    out: dict[str, set[str]] = {}
    for name, e in (analysis.get("emits") or {}).items():
        for c in e.get("class") or ():
            out.setdefault(c, set()).add(name)
    return out


def class_writers(analysis: dict, tok: str, emitters: dict[str, set[str]] | None = None) -> set[str]:
    """Every declaration (or `@init:N`) that may put class `tok` on an element: a class attribute or classList
    call, any literal holding the word, or a prefix finished at run time that the word starts with."""
    out = set((emitters if emitters is not None else class_emitters(analysis)).get(tok, ()))
    out |= set((analysis.get("classWords") or {}).get(tok, ()))
    for p, syms in (analysis.get("classPrefixes") or {}).items():
        if tok.startswith(p):
            out |= set(syms)
    return out


# ------------------------------------------------------------------------------------------ cache and loading

def _cache_dir() -> Path:
    raw = (os.environ.get(CACHE_DIR_ENV) or "").strip()
    return Path(raw) if raw else Path.home() / ".theo" / "isabi-footprint-cache"


_CACHE_TAG: str | None = None


def cache_tag() -> str:
    """What a cached result depends on: this file and the release_scope.py reader it uses (tokenizer, statement
    splitter, declaration reader). A fix to any of them starts a fresh cache on every PC."""
    global _CACHE_TAG
    if _CACHE_TAG is None:
        import inspect
        h = hashlib.sha256(Path(__file__).read_bytes().replace(b"\r\n", b"\n"))
        for fn in (RS._tokenize_js_ast, RS._split_js_statements, RS._classify_decl_stmt):
            try:
                h.update(inspect.getsource(fn).encode("utf-8"))
            except (OSError, TypeError):
                h.update(repr(fn).encode("utf-8"))
        _CACHE_TAG = f"b{BUILDER_VERSION}-{h.hexdigest()[:12]}"
    return _CACHE_TAG


def _cache_get(kind: str, key: str) -> Any | None:
    p = _cache_dir() / f"{kind}-{key}-{cache_tag()}.json.gz"
    try:
        with gzip.open(p, "rt", encoding="utf-8") as fh:
            return json.load(fh)
    except (OSError, ValueError, EOFError):
        return None


def _cache_put(kind: str, key: str, value: Any) -> None:
    d = _cache_dir()
    try:
        d.mkdir(parents=True, exist_ok=True)
        tmp = d / f".{kind}-{key}-{os.getpid()}.tmp"
        with gzip.open(tmp, "wt", encoding="utf-8") as fh:
            json.dump(value, fh, separators=(",", ":"))
        os.replace(tmp, d / f"{kind}-{key}-{cache_tag()}.json.gz")
        olds = sorted(d.glob(f"{kind}-*.json.gz"), key=lambda q: q.stat().st_mtime, reverse=True)
        for q in olds[CACHE_KEEP:]:
            q.unlink(missing_ok=True)
    except OSError:
        pass


_MEM: dict[tuple[str, str], Any] = {}


def clear_memory() -> None:
    """Drop what this process holds (the disk cache stays): release_scope calls it after every classification."""
    _MEM.clear()


def analyze_cached(data: bytes, *, tokens: Sequence[tuple] | None = None) -> dict:
    """analyze_app_js keyed by the file's SHA-256 (memory, then ~/.theo/isabi-footprint-cache)."""
    key = hashlib.sha256(data.replace(b"\r\n", b"\n")).hexdigest()[:24]
    hit = _MEM.get(("app", key))
    if hit is not None:
        return hit
    hit = _cache_get("app", key)
    if not (isinstance(hit, dict) and hit.get("builderVersion") == BUILDER_VERSION and hit.get("ok") and "classWords" in hit):
        hit = analyze_app_js(data, tokens=tokens)
        if hit.get("ok"):
            _cache_put("app", key, hit)
    _MEM[("app", key)] = hit
    return hit


def is_hook_source(path: str) -> bool:
    """Files whose strings make hooks: runtime JS of the app, and gate / test scripts under build/."""
    p = path.replace("\\", "/")
    if p.startswith("js/") and p.endswith((".js", ".mjs")) and "/seed" not in p and not p.startswith("js/seed"):
        return True
    if p.startswith("build/") and p.endswith((".mjs", ".js", ".cjs", ".py")):
        return True
    return False


def source_kind(path: str) -> str:
    """`gate` for scripts under build/ (checks and tools), `runtime` for the app's own code."""
    return "gate" if path.replace("\\", "/").startswith("build/") else "runtime"


def is_runtime_markup_source(path: str) -> bool:
    """Other files that write markup the CSS may style (their classes are not in the app.js graph)."""
    p = path.replace("\\", "/")
    if p == "js/app.js" or p.startswith("js/seed") or p.startswith("js/i18n"):
        return False
    return (p.startswith("js/") and p.endswith((".js", ".mjs"))) or p in ("index.html",) or (p.startswith("client/") and p.endswith((".html", ".js")))


def git_tree_blobs(repo: Path, ref: str, pred) -> list[tuple[str, str]] | None:
    try:
        r = subprocess.run(["git", "--no-optional-locks", "ls-tree", "-r", ref], cwd=str(repo), capture_output=True,
                           text=True, encoding="utf-8", errors="replace", timeout=60, check=False)
    except (OSError, subprocess.SubprocessError):
        return None
    if r.returncode != 0:
        return None
    out: list[tuple[str, str]] = []
    for ln in r.stdout.splitlines():
        if "\t" not in ln:
            continue
        meta, path = ln.split("\t", 1)
        pts = meta.split()
        if len(pts) >= 3 and pts[1] == "blob" and pred(path):
            out.append((path, pts[2]))
    return out


def git_read_blobs(repo: Path, shas: Sequence[str]) -> dict[str, bytes] | None:
    wanted = [s for s in dict.fromkeys(shas) if s and set(s) != {"0"}]
    if not wanted:
        return {}
    try:
        proc = subprocess.run(["git", "--no-optional-locks", "cat-file", "--batch"], cwd=str(repo),
                              input=("\n".join(wanted) + "\n").encode("ascii"), capture_output=True, timeout=120, check=False)
    except (OSError, subprocess.SubprocessError):
        return None
    if proc.returncode != 0:
        return None
    raw = proc.stdout
    out: dict[str, bytes] = {}
    pos, n = 0, len(raw)
    while pos < n:
        nl = raw.find(b"\n", pos)
        if nl < 0:
            break
        parts = raw[pos:nl].decode("ascii", errors="replace").split()
        pos = nl + 1
        if len(parts) >= 3 and parts[1] != "missing":
            sz = int(parts[2])
            out[parts[0]] = raw[pos:pos + sz]
            pos += sz + 1
        elif len(parts) >= 2 and parts[1] == "missing":
            return None
    return out


_HOOK_SET_KEYS = ("classes", "ids", "data", "classPrefixes", "classSubstrings", "idPrefixes")
HOOK_BLOB_CACHE_MAX = 6000


def union_hooks(parts: Iterable[dict]) -> dict:
    out: dict[str, Any] = {k: set() for k in _HOOK_SET_KEYS}
    out["anyData"] = False
    out["files"] = 0
    for h in parts:
        for k in _HOOK_SET_KEYS:
            out[k] |= set(h.get(k) or ())
        out["anyData"] = out["anyData"] or bool(h.get("anyData"))
        out["files"] += int(h.get("files") or 0)
    return out


def _source_parts(v: Any) -> tuple[bool, bytes]:
    """A hook source value: bytes (runtime code) or ("gate" | "runtime", bytes)."""
    if isinstance(v, tuple):
        return v[0] == "gate", v[1]
    return False, v


def hooks_for_blobs(sources: dict[str, Any]) -> dict:
    """scan_hooks over `{blob id: bytes | (kind, bytes)}`, one file at a time: each file's hooks are kept by its
    content hash and kind (memory and ~/.theo/isabi-footprint-cache/hookblobs), so a classification rescans only
    the files that changed."""
    key = hashlib.sha256("\n".join(f"{k}:{_source_parts(v)[0]}" for k, v in sorted(sources.items())).encode("utf-8")).hexdigest()[:24]
    hit = _MEM.get(("hooks", key))
    if hit is not None:
        return hit
    per = _MEM.get(("hookblobs", "all"))
    if per is None:
        disk = _cache_get("hookblobs", "all")
        per = disk if isinstance(disk, dict) else {}
        _MEM[("hookblobs", "all")] = per
    parts: list[dict] = []
    added = False
    for v in sources.values():
        is_gate, data = _source_parts(v)
        ck = ("g" if is_gate else "r") + hashlib.sha256(data).hexdigest()[:32]
        h = per.get(ck)
        if not isinstance(h, dict):
            h = hooks_to_json(scan_hooks([data.decode("utf-8", errors="replace")], gate=is_gate))
            per[ck] = h
            added = True
        parts.append(h)
    if added:
        while len(per) > HOOK_BLOB_CACHE_MAX:
            per.pop(next(iter(per)))
        _cache_put("hookblobs", "all", per)
    out = union_hooks(parts)
    _MEM[("hooks", key)] = out
    return out


def markup_words_for_blobs(sources: dict[str, bytes]) -> set[str]:
    """Every class-like word in other runtime files: a CSS class one of them writes is outside the app.js graph."""
    key = hashlib.sha256("\n".join(sorted(sources)).encode("ascii")).hexdigest()[:24]
    hit = _MEM.get(("words", key))
    if hit is not None:
        return hit
    words: set[str] = set()
    for v in sources.values():
        words |= set(_WORD_RE.findall(_source_parts(v)[1].decode("utf-8", errors="replace")))
    _MEM[("words", key)] = words
    return words


# ------------------------------------------------------------------------------------------------ snapshots

def _builder_hash() -> str:
    h = hashlib.sha256()
    h.update(Path(__file__).read_bytes().replace(b"\r\n", b"\n"))
    return h.hexdigest()[:16]


def snapshot_documents(analysis: dict, hooks: dict, *, app_blob: str, app_commit: str, site_commit: str) -> tuple[str, str]:
    """The two committed JSON snapshots, one entry per line so a rule change reads as a small diff. They pin the
    isabi-app and isabi commits they were read from, so a rebuild from those commits is byte-identical."""
    head = {
        "builderVersion": BUILDER_VERSION,
        "builderHash": _builder_hash(),
        "appJsBlob": app_blob,
        "appJsSha256": analysis.get("sha256", ""),
        "appCommit": app_commit,
        "siteCommit": site_commit,
        "notes": analysis.get("notes", []),
    }
    syms = analysis.get("symbols") or {}
    owned = {k: v for k, v in syms.items() if v.get("owners") != ALL}
    counts: dict[str, int] = {"core": len(syms) - len(owned)}
    for v in owned.values():
        key = "+".join(v["owners"])
        counts[key] = counts.get(key, 0) + 1
    lines = ["{"]
    lines.append(f'  "meta": {json.dumps(head, sort_keys=True)},')
    lines.append(f'  "counts": {json.dumps(dict(sorted(counts.items())), sort_keys=True)},')
    lines.append(f'  "viewIndustry": {json.dumps(analysis.get("viewIndustry", {}), sort_keys=True)},')
    lines.append('  "owned": {')
    items = sorted(owned.items())
    for i, (k, v) in enumerate(items):
        lines.append(f"    {json.dumps(k)}: {json.dumps(v, sort_keys=True)}" + ("," if i < len(items) - 1 else ""))
    lines.append("  }")
    lines.append("}")
    owners_doc = "\n".join(lines) + "\n"

    emit_c = class_emitters(analysis)
    tok_rows: dict[str, dict] = {}
    for c, ems in emit_c.items():
        tok_rows[f".{c}"] = {"emitters": len(ems), "hook": is_hook_class(c, hooks),
                             "owners": _owners_of_emitters(analysis, ems)}
    lines = ["{"]
    lines.append(f'  "meta": {json.dumps(head, sort_keys=True)},')
    hj = hooks_to_json(hooks)
    lines.append(f'  "hooks": {json.dumps({k: (len(v) if isinstance(v, list) else v) for k, v in hj.items()}, sort_keys=True)},')
    lines.append(f'  "classPrefixes": {json.dumps(hj["classPrefixes"])},')
    lines.append(f'  "classSubstrings": {json.dumps(hj["classSubstrings"])},')
    lines.append('  "classes": {')
    items2 = sorted(tok_rows.items())
    for i, (k, v) in enumerate(items2):
        lines.append(f"    {json.dumps(k)}: {json.dumps(v, sort_keys=True)}" + ("," if i < len(items2) - 1 else ""))
    lines.append("  }")
    lines.append("}")
    return owners_doc, "\n".join(lines) + "\n"


def _owners_of_emitters(analysis: dict, emitters: Iterable[str]) -> Any:
    inds: set[str] = set()
    for e in emitters:
        i, _v = symbol_footprint(analysis, e)
        if i == ALL:
            return ALL
        inds |= i
    return sorted(inds) if inds else ALL


def _app_repo_default() -> Path:
    raw = (os.environ.get("ISABI_APP_SRC") or "").strip()
    return Path(raw) if raw else BUILD.parent.parent / "isabi-app"


def resolve_commit(repo: Path, ref: str) -> str | None:
    try:
        r = subprocess.run(["git", "--no-optional-locks", "rev-parse", "--verify", f"{ref}^{{commit}}"], cwd=str(repo),
                           capture_output=True, text=True, timeout=30, check=False)
    except (OSError, subprocess.SubprocessError):
        return None
    return r.stdout.strip() if r.returncode == 0 and r.stdout.strip() else None


def build_snapshots(app_repo: Path, app_ref: str, site_repo: Path, site_ref: str) -> tuple[str, str, dict]:
    """Both snapshot documents from js/app.js and the hook sources at (isabi-app app_ref, isabi site_ref)."""
    app_commit = resolve_commit(app_repo, app_ref)
    site_commit = resolve_commit(site_repo, site_ref)
    if not app_commit or not site_commit:
        raise SystemExit(f"cannot resolve {app_ref} in {app_repo} or {site_ref} in {site_repo}")
    entries = git_tree_blobs(app_repo, app_commit, lambda p: p == "js/app.js" or is_hook_source(p))
    if entries is None:
        raise SystemExit(f"cannot list {app_commit} in {app_repo}")
    app_blob = next((s for p, s in entries if p == "js/app.js"), "")
    if not app_blob:
        raise SystemExit(f"{app_commit} in {app_repo} has no js/app.js")
    blobs = git_read_blobs(app_repo, [s for _p, s in entries])
    if blobs is None:
        raise SystemExit("cannot read isabi-app blobs")
    sources = {s: (source_kind(p), blobs[s]) for p, s in entries if is_hook_source(p) and s in blobs}
    site_entries = git_tree_blobs(site_repo, site_commit, lambda p: p.startswith("build/") and is_hook_source(p))
    site_blobs = git_read_blobs(site_repo, [s for _p, s in site_entries or ()]) if site_entries is not None else None
    if site_blobs is None:
        raise SystemExit(f"cannot read isabi build/ at {site_commit}")
    sources.update({s: ("gate", b) for s, b in site_blobs.items()})
    analysis = analyze_app_js(blobs[app_blob])
    if not analysis.get("ok"):
        raise SystemExit(f"js/app.js not readable: {analysis.get('why')}")
    hooks = union_hooks(hooks_to_json(scan_hooks([b.decode("utf-8", errors="replace")], gate=k == "gate"))
                        for k, b in sources.values())
    owners_doc, markup_doc = snapshot_documents(analysis, hooks, app_blob=app_blob, app_commit=app_commit, site_commit=site_commit)
    return owners_doc, markup_doc, analysis


def main(argv: Sequence[str] | None = None) -> int:
    sys.stdout.reconfigure(encoding="utf-8")
    ap = argparse.ArgumentParser(description=__doc__.split("\n", 1)[0], allow_abbrev=False)
    ap.add_argument("--app-repo", default=str(_app_repo_default()))
    ap.add_argument("--ref", default="HEAD", help="isabi-app ref to read js/app.js and the hook sources from")
    ap.add_argument("--site-ref", default="HEAD", help="isabi ref whose build/ gate scripts add hook tokens")
    ap.add_argument("--write", action="store_true", help="rewrite build/app_symbol_owners.json and build/app_markup_index.json")
    ap.add_argument("--check", action="store_true", help="exit 1 when the snapshots differ from a rebuild of their pinned commits")
    ap.add_argument("--symbol", default="", help="print one declaration's owners, views and emitted tokens")
    args = ap.parse_args(argv)
    app_repo = Path(args.app_repo)
    if args.check:
        from verify_symbol_owners import check_snapshots_fresh
        ok, msg = check_snapshots_fresh(app_repo)
        print(msg)
        return 0 if ok else 1
    t0 = time.time()
    owners_doc, markup_doc, analysis = build_snapshots(app_repo, args.ref, BUILD.parent, args.site_ref)
    if args.symbol:
        print(json.dumps({"symbol": args.symbol, "footprint": (analysis["symbols"] or {}).get(args.symbol),
                          "emits": (analysis["emits"] or {}).get(args.symbol)}, indent=2, sort_keys=True))
        return 0
    if args.write:
        SNAPSHOT_OWNERS.write_text(owners_doc, encoding="utf-8", newline="\n")
        SNAPSHOT_MARKUP.write_text(markup_doc, encoding="utf-8", newline="\n")
    counts = json.loads(owners_doc)["counts"]
    print(json.dumps({"symbols": len(analysis["symbols"]), "counts": counts, "notes": analysis["notes"],
                      "secs": round(time.time() - t0, 1), "written": bool(args.write)}, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
