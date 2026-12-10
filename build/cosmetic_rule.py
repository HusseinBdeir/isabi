#!/usr/bin/env python3
"""Release Lanes: the broader Cosmetic rule (owner 2026-12-11, "Build #1"), changes sorted by what a mistake costs.

The owner's test is "if this is wrong, does it cost money, data or access?". Under this rule (ISABI_COSMETIC_RULE
unset or `broad`) a change in any number of industries, display logic included, is Cosmetic unless a part of it
touches one of these:
  Numbers     arithmetic, rounding, totals, VAT, FIFO, ledgers, number / currency / date formatting, and which
              figure is shown (a changed ${...} that holds a figure, even one that only moved)
  Saved data  anything that writes: storage, the network, sync, a declaration on the save path, a saved STATE field
  Access      sign-in, sessions, PINs, Face ID, roles and permission checks, seats, locks, client isolation
  Save button a change that could unhook a button or field that saves: a form field, a submit, an inline handler
              that names saving code, a class / id / data-* that saving code, another module or a gate reads
  Plumbing    start-up code, eval and dynamic import, the Service Worker, Edge functions, release tooling (the
              classifier in release_scope.py keeps these Shared core whatever this file says)
  Unknown     anything this file cannot read for sure
Such a part is One industry when exactly one industry runs it, Shared core otherwise (release_scope.py decides).
`ISABI_COSMETIC_RULE=strict` gives the Phase 1 rule exactly (markup, CSS, text and translations only).

Everything is mechanical and fails closed. Two levels, both per JS file (js/app.js, and the other js/*.js modules
that read as one IIFE of declarations):

1. Declaration level: an index per file content (cached under ~/.theo/isabi-footprint-cache). A declaration is
     a saver   when its code writes (localStorage / sessionStorage setItem, removeItem, clear or [...], indexedDB,
               a fetch / XMLHttpRequest not pinned to GET, WebSocket, caches, sendBeacon, the Service Worker,
               postMessage), or calls in code one that does, up to three calls deep (a handler, an apply helper, the
               store wrapper, then storage);
     access    when its name is about sign-in or access (login, session, pin, passkey, totp, face, seat, role,
               permission, lock, `can*` / `is*Owner` / `window.MFG_CAN_*` checks, ...) or its code holds an auth
               marker (`/api/auth`, the session cookie, crypto.subtle, navigator.credentials);
     numbers   when its name is about money or numbers (fmt* / format*, compute* / calc*, total, amount, vat,
               ledger, fifo, price, balance, payroll, ...).
   A logic change inside such a declaration is important as a whole.
2. Change level, inside a display declaration. The token diff is cut into hunks; each changed token is judged with
   its context: the template slot `${...}` it sits in, else the member of the innermost object literal, else the
   innermost statement of the innermost block (parentheses and brackets do not cut it; an `if` takes its block).
   Markup text (template text with tags) is judged as markup (3.), not by context. Important when the context holds:
     Numbers     an arithmetic operator that changed (`+` that joins strings excepted), a changed number literal next
                 to arithmetic, a number API (Math, Number, parseFloat, toFixed, toLocaleString, Intl, reduce, ...),
                 a digit class in a regular expression, a money word in a name, or a numbers declaration;
     Saved data  a storage / network API, a saver (or another module's save-like call: save*, persist*, commit*,
                 sync*, post*, ...), an `/api/` address, or a write to a STATE field the app saves;
     Access      an access word or an access declaration.
3. Markup the change edits: tags may come and go, but
     <script>, <style>, <link>, <meta>, <iframe>, <object>, <embed>, <base>, <form> must not change (Unknown);
     form fields (input, select, textarea, option, datalist, output) keep their order and every attribute but
     class / style / title / placeholder / aria-* / role / tabindex (Save button);
     a button or link added, dropped or edited carries only type="button", a plain href, target, rel, download,
     id and data-* (those two judged as hooks) besides the looks attributes (Save button);
     an inline handler (on...= or javascript:) added, dropped or edited calls only display code (Save button);
     a class, id or data-* name added or dropped (or a data-* value edited) is no hook that saving or access code,
     another runtime module or a gate reads (Save button).

Known limits (the post-deploy sweep, plan 4.5, is the backstop and never trusts footprints): a value saved through a
local alias of a STATE field (`const r = STATE.customRecords; r.x = 1`), a helper shared by display and saving code
(judged by its own diff, not by its callers), and calls into another module's object whose method names are plain.
"""
from __future__ import annotations

import difflib
import gzip
import hashlib
import json
import os
import re
from bisect import bisect_left, bisect_right
from pathlib import Path
from typing import Any, Iterable, Sequence

RULE_ENV = "ISABI_COSMETIC_RULE"
# The owner's yes (2026-12-11, "Build #1" of the release lanes plan session 3e4d6a53): verify_release_tiers.py pins it.
RULE_DEFAULT = "broad"
RULE_VERSION = 1

CATEGORY_NAMES = {
    "numbers": "Numbers",
    "data": "Saved data",
    "access": "Access",
    "save": "Save button",
    "unknown": "Unknown",
}


def rule_setting() -> str:
    """`broad` (the owner's rule) or `strict` (Phase 1). An unknown word reads as strict: the narrower Cosmetic."""
    raw = os.environ.get(RULE_ENV)
    s = (raw if raw is not None and raw.strip() else RULE_DEFAULT).strip().lower()
    return "broad" if s in ("broad", "on", "1", "yes", "true") else "strict"


def broad() -> bool:
    return rule_setting() == "broad"


# ------------------------------------------------------------------------------------------------ vocabulary

_WRITE_NAMES = frozenset({"indexedDB", "fetch", "XMLHttpRequest", "WebSocket", "EventSource", "sendBeacon",
                          "serviceWorker", "postMessage"})
_STORAGE_NAMES = frozenset({"localStorage", "sessionStorage"})
_STORAGE_WRITES = frozenset({"setItem", "removeItem", "clear"})
DATA_API_NAMES = _WRITE_NAMES | _STORAGE_NAMES | {"caches"}
NUMBER_APIS = frozenset({"Math", "Number", "parseFloat", "parseInt", "toFixed", "toPrecision", "toLocaleString",
                         "Intl", "NumberFormat", "BigInt", "isNaN", "isFinite", "reduce", "reduceRight", "EPSILON"})
MONEY_PARTS = frozenset("""
amount amounts amt total totals subtotal subtotals sum sums balance balances price prices pricing priced cost costs
costing cogs qty quantity quantities rate rates fee fees discount discounts margin margins profit profits revenue
revenues vat ttc tax taxes fifo ledger ledgers journal journals gl debit debits credit credits cash cashflow payroll
payday salary salaries wage wages payment payments paid payable payables receivable receivables usd lbp fx money
currency currencies depreciation accrual accruals interest commission commissions premium premiums rent rents net
gross kpi kpis figure figures valuation percent pct ratio ratios round rounding rounded fmt format formatted decimal
decimals cents dollar dollars till tills settle settlement settlements payout payouts refund refunds deposit deposits
loan loans budget budgets stock inventory invoice invoices voucher vouchers receipt receipts variance equity liability
liabilities capital dividend dividends expense expenses income spend spent earning earnings compute calc calculate
aggregate allocate allocation reconcile accrue depreciate
""".split())
ACCESS_PARTS = frozenset("""
auth authed authenticate authenticated authentication authorize authorized authorization login logins logout signin
signout session sessions pin pins passkey passkeys webauthn totp otp password passwords passcode credential credentials
impersonate impersonated impersonation impersonating role roles perm perms permission permissions privilege privileges
seat seats locked unlock face biometric biometrics liveness enrol enroll enrolment enrollment stepup csrf
tenant isolation scope scopes scoped rls
""".split())
_ACCESS_BIGRAMS = frozenset({("sign", "in"), ("sign", "out"), ("log", "in"), ("log", "out"), ("step", "up"),
                             ("client", "scope"), ("client", "seat")})
_ACCESS_NAME_RE = re.compile(r"^(?:window\.MFG_(?:CAN|IS)_[A-Z0-9_]+|can[A-Z]\w*|has(?:Role|Perm|Access|Right)\w*"
                             r"|is(?:Owner|Admin|Client|Authed|Signed|FullGroup|Seat|Locked|Privileged)\w*|\w*OwnerOnly\w*)$")
# Another module's call by a save-like name (the index of that module is not read for a js/app.js change).
_SAVE_VERB_RE = re.compile(r"^_?(?:save|persist|commit|sync|flush|post|put|upload|submit|delete|void|write|store|enqueue"
                           r"|queue|rollback|restore|approve|reject|import|backfill|record)[A-Z_]")
_PART_RE = re.compile(r"[A-Z]+(?![a-z])|[A-Z]?[a-z]+|[0-9]+")
_ASSIGN_LEAD = frozenset({"+", "-", "*", "/", "%", "&", "|", "^", "<", ">", "??", "||", "&&"})
_MUTATORS = frozenset({"push", "pop", "shift", "unshift", "splice", "sort", "reverse", "fill", "copyWithin", "set",
                       "delete", "clear", "add"})
_LITERAL_KINDS = frozenset({"STR", "TPL", "TPL_HEAD", "TPL_MID", "TPL_TAIL"})
_ARITH_KINDS = frozenset({"-", "*", "/", "%", "++", "--", "~", "^", "&", "|"})
_RX_DIGIT_RE = re.compile(r"\\d|\[[^\]]*0-9|[\u0660-\u0669\u06f0-\u06f9]|\\u06[6f]")
# The app's persisters: the STATE fields they read are the saved ones (a write to one elsewhere is Saved data).
APP_PERSISTERS = ("saveLocalAuthAndRecords", "doSync", "buildDeltaCloudPayload")
_STATE_NAME = "STATE"
# Callers of a writer that count as savers: 3 reaches handlers that build a record, call an apply helper, which calls
# the store wrapper (saveLocalAuthAndRecords), which writes storage (js/app.js 2026-12-11: 40 writers, 520 savers).
SAVE_PATH_HOPS = 3

STRUCTURAL_TAGS = frozenset({"script", "style", "link", "meta", "iframe", "object", "embed", "base", "form", "frame",
                             "frameset", "template", "slot"})
FIELD_TAGS = frozenset({"input", "select", "textarea", "option", "datalist", "output"})
ACTION_TAGS = frozenset({"button", "a"})
_LOOKS_ATTRS = frozenset({"class", "style", "title", "placeholder", "role", "tabindex", "dir", "lang", "translate",
                          "draggable", "width", "height", "alt", "loading", "decoding"})
_SAFE_HREF_RE = re.compile(r"^(?:#|https?://|mailto:|tel:|\./|/(?!/))", re.I)
_HANDLER_CALL_RE = re.compile(r"([A-Za-z_$][\w$]*(?:\s*\??\.\s*[A-Za-z_$][\w$]*)*)\s*\(")
_HANDLER_SAFE_ROOTS = frozenset({"event", "this", "e", "ev", "document", "history", "location", "console", "navigator",
                                 "requestAnimationFrame", "setTimeout", "clearTimeout", "alert", "confirm", "print",
                                 "scrollTo", "open", "close", "focus", "blur", "String", "Boolean", "Array", "Object",
                                 "JSON", "encodeURIComponent", "decodeURIComponent", "if", "return", "void", "typeof"})
_HANDLER_SAFE_WINDOW = frozenset({"open", "print", "scrollTo", "close", "history", "location", "requestAnimationFrame",
                                  "setTimeout", "clearTimeout", "getSelection"})


def name_parts(name: str) -> list[str]:
    """`hspTotalsUSD` -> ['hsp', 'totals', 'usd']; `window.MFG_CAN_PIN` -> ['window', 'mfg', 'can', 'pin']."""
    out: list[str] = []
    for chunk in re.split(r"[^A-Za-z0-9]+", name):
        out.extend(p.lower() for p in _PART_RE.findall(chunk))
    return out


def money_word(name: str) -> str:
    parts = name_parts(name)
    hit = next((p for p in parts if p in MONEY_PARTS), "")
    return hit


def access_word(name: str) -> str:
    if _ACCESS_NAME_RE.match(name):
        return name
    parts = name_parts(name)
    hit = next((p for p in parts if p in ACCESS_PARTS), "")
    if hit:
        return hit
    for a, b in zip(parts, parts[1:]):
        if (a, b) in _ACCESS_BIGRAMS:
            return a + b
    return ""


_NUM_VERBS = frozenset({"fmt", "format", "compute", "calc", "calculate", "sum", "total", "aggregate", "round",
                        "allocate", "reconcile", "accrue", "depreciate", "convert", "post"})
_UI_VERBS = frozenset({"render", "draw", "paint", "show", "open", "close", "toggle", "wire", "mount", "focus", "scroll"})
_UI_NOUNS = frozenset({"html", "card", "cards", "panel", "panels", "modal", "chip", "chips", "badge", "badges", "label",
                       "labels", "tile", "tiles", "section", "sections", "view", "views", "banner", "cell", "cells",
                       "markup", "dom", "pill", "pills", "tooltip", "popover", "icon", "icons", "toast", "row", "rows",
                       "svg", "svgs", "tone", "tones", "color", "colors", "style", "styles", "title", "titles", "msg",
                       "message", "messages", "text", "texts", "hint", "hints", "caption", "captions", "placeholder"})


def _ui_name(parts: Sequence[str]) -> bool:
    return bool(parts) and (parts[0] in _UI_VERBS or parts[-1] in _UI_NOUNS)


def numbers_name(name: str) -> bool:
    """A declaration whose job is numbers: it computes or formats (fmt*, compute*, total*, ...), or a money word names
    it and it is not a screen piece (render*, open*, *Html, *Card, ...: those are judged by what their change touches)."""
    parts = name_parts(name.split(".", 1)[-1])
    if not parts:
        return False
    if parts[0] in _NUM_VERBS:
        return True
    if _ui_name(parts):
        return False
    return any(p in MONEY_PARTS for p in parts)


def access_name(name: str) -> bool:
    """A declaration whose job is sign-in or access: an access check by its form (`can*`, `is*Owner`, MFG_CAN_*), or
    an access word names it and it is not a screen piece (render*, *Svg, *Tone, *Label, ...)."""
    if _ACCESS_NAME_RE.match(name):
        return True
    parts = name_parts(name.split(".", 1)[-1])
    return not _ui_name(parts) and bool(access_word(name))


# --------------------------------------------------------------------------------------------- per-file index

def _code_refs(st: Sequence[tuple], names: set[str]) -> set[str]:
    """Names a statement uses in code (identifiers and `window.X`), never inside string or template text."""
    out: set[str] = set()
    n = len(st)
    for i, t in enumerate(st):
        if t[0] == "ID":
            v = t[1]
            if v in names:
                out.add(v)
            if v in ("window", "globalThis") and i + 2 < n and st[i + 1][0] in (".", "?.") and st[i + 2][0] == "PROP":
                w = f"window.{st[i + 2][1]}"
                if w in names:
                    out.add(w)
            elif f"window.{v}" in names:
                out.add(f"window.{v}")
    return out


def _call_args(st: Sequence[tuple], i: int) -> list[list[tuple]] | None:
    """Top-level arguments of the call whose `(` is st[i] (None when it does not close)."""
    if i >= len(st) or st[i][0] != "(":
        return None
    args: list[list[tuple]] = [[]]
    depth = 0
    for j in range(i, len(st)):
        k = st[j][0]
        if k in ("(", "[", "{", "TPL_HEAD"):
            depth += 1
            if depth == 1:
                continue
        elif k in (")", "]", "}", "TPL_TAIL"):
            depth -= 1
            if depth == 0:
                return [a for a in args if a] if args != [[]] else []
        elif k == "," and depth == 1:
            args.append([])
            continue
        args[-1].append(st[j])
    return None


def _get_method(tok: tuple) -> bool:
    return tok[0] == "STR" and tok[1][1:-1].strip().upper() in ("GET", "HEAD")


def _read_only_network(st: Sequence[tuple], i: int) -> bool:
    """True when the network call at st[i] can only read: `fetch(url)` or `fetch(url, { ... })` whose options are a
    literal with no method or method 'GET' / 'HEAD'; an XMLHttpRequest whose every .open( names GET or HEAD; an
    EventSource. Anything else (options in a variable, another method, no .open( to read) writes."""
    v = st[i][1]
    if v == "EventSource":
        return True
    if v == "fetch":
        args = _call_args(st, i + 1)
        if args is None or not args or len(args) > 2:
            return False
        if len(args) == 1:
            return True
        opt = args[1]
        if not opt or opt[0][0] != "{":
            return False
        for j, t in enumerate(opt):
            if t[0] in ("ID", "PROP") and t[1] == "method" and j + 1 < len(opt) and opt[j + 1][0] == ":":
                return j + 2 < len(opt) and _get_method(opt[j + 2]) and (j + 3 >= len(opt) or opt[j + 3][0] in (",", "}"))
            if t[0] == "." and j + 2 < len(opt) and opt[j + 1][0] == "." and opt[j + 2][0] == ".":
                return False      # `...opts` spread: the method is not readable here
        return True
    if v == "XMLHttpRequest":
        opens = [j for j in range(len(st) - 2) if st[j][0] == "PROP" and st[j][1] == "open" and st[j + 1][0] == "("]
        return bool(opens) and all(_get_method(st[j + 2]) for j in opens)
    return False


def direct_write(st: Sequence[tuple]) -> str:
    """What a statement writes through by itself (empty when nothing): see the module docstring, level 1."""
    n = len(st)
    for i, t in enumerate(st):
        k, v = t[0], t[1]
        if k in ("ID", "PROP") and v in _WRITE_NAMES:
            if v in ("fetch", "XMLHttpRequest", "EventSource") and _read_only_network(st, i):
                continue
            return v
        if k == "ID" and v == "caches":
            return v
        if k in ("ID", "PROP") and v in _STORAGE_NAMES and i + 1 < n:
            nx = st[i + 1]
            if nx[0] in (".", "?.") and i + 2 < n and st[i + 2][1] in _STORAGE_WRITES:
                return f"{v}.{st[i + 2][1]}"
            if nx[0] == "[":
                return f"{v}[...]"
            if nx[0] == "." and i + 3 < n and st[i + 2][0] == "PROP" and st[i + 3][0] == "=":
                return f"{v}.{st[i + 2][1]} ="
            if nx[0] in (")", ",", ";", "=", ":", "?", "||", "&&", "??", "]", "}"):
                return f"{v} handed on"     # the storage object itself passed or stored: anything may write it
    return ""


def _auth_marker(st: Sequence[tuple]) -> str:
    for i, t in enumerate(st):
        k, v = t[0], t[1]
        if k in _LITERAL_KINDS and ("/api/auth" in v or "isabi_edge_sess" in v or "api/auth/" in v):
            return "an /api/auth address or the session cookie"
        if k == "PROP" and v in ("subtle", "credentials"):
            return f".{v}"
        if k == "ID" and v == "PublicKeyCredential":
            return v
    return ""


def _state_fields(st: Sequence[tuple], lo: int, hi: int) -> set[str]:
    out: set[str] = set()
    for i in range(lo, min(hi, len(st)) - 2):
        if st[i][0] == "ID" and st[i][1] == _STATE_NAME and st[i + 1][0] in (".", "?.") and st[i + 2][0] == "PROP":
            out.add(st[i + 2][1])
    return out


def _join_tokens(st: Sequence[tuple]) -> str:
    """Source-like text of a statement for the hook scanner (comments dropped, one space between words)."""
    out: list[str] = []
    prev_word = False
    for t in st:
        v = t[1]
        word = t[0] in ("ID", "PROP", "NUM")
        if word and prev_word:
            out.append(" ")
        out.append(v)
        prev_word = word
    return "".join(out)


def build_index(stmts: Sequence[tuple[str | None, list[tuple]]], *, extern_savers: Iterable[str] = (),
                persisters: Sequence[str] = ()) -> dict:
    """The level-1 index of one file's top-level statements (see the module docstring). JSON-ready."""
    import app_symbol_owners as ASO
    names = {n for n, _st in stmts if n}
    refs: dict[str, set[str]] = {}
    w0: set[str] = set()
    access: set[str] = set()
    ext = {s for s in extern_savers if s and (re.search(r"[A-Z_]", s[1:]) or len(s) >= 12)}
    for n, st in stmts:
        if not n:
            continue
        refs.setdefault(n, set()).update(_code_refs(st, names))
        if n != _STATE_NAME and direct_write(st):
            w0.add(n)
        elif ext and any(t[0] in ("ID", "PROP") and t[1] in ext for t in st):
            w0.add(n)
        if access_name(n) or _auth_marker(st):
            access.add(n)
    callers: dict[str, set[str]] = {}
    for a, bs in refs.items():
        for b in bs:
            if b != a:
                callers.setdefault(b, set()).add(a)
    savers = set(w0)
    for _hop in range(SAVE_PATH_HOPS):   # a handler, then the apply / save helper, then the store wrapper, then storage
        savers |= {c for x in savers for c in callers.get(x, ())}
    savers.discard(_STATE_NAME)
    numbers = {n for n in names if numbers_name(n)}
    persisted: list[str] | None = None
    if persisters:
        found = [st for n, st in stmts if n in persisters]
        if found:
            # The STATE fields the app's persisters read, and those handed straight to a storage write anywhere
            # (setItem(...) or a call to a declaration that writes storage itself).
            props: set[str] = set()
            for st in found:
                props |= _state_fields(st, 0, len(st))
            sink_calls = {"setItem"} | w0
            for _n, st in stmts:
                for i, t in enumerate(st):
                    if t[0] in ("ID", "PROP") and t[1] in sink_calls and i + 1 < len(st) and st[i + 1][0] == "(":
                        j, depth = i + 1, 0
                        while j < len(st):
                            if st[j][0] == "(":
                                depth += 1
                            elif st[j][0] == ")":
                                depth -= 1
                                if depth == 0:
                                    break
                            j += 1
                        props |= _state_fields(st, i + 1, j + 1)
            persisted = sorted(props)
    hook_texts = [_join_tokens(st) for n, st in stmts if n and (n in savers or n in access)]
    hooks = ASO.hooks_to_json(ASO.scan_hooks(hook_texts)) if hook_texts else ASO.hooks_to_json(ASO.scan_hooks([]))
    return {
        "v": RULE_VERSION,
        "names": sorted(names),
        "savers": sorted(savers),
        "access": sorted(access),
        "numbers": sorted(numbers),
        "persisted": persisted,
        "importantHooks": hooks,
        "counts": {"declarations": len(names), "writers": len(w0), "savers": len(savers), "access": len(access),
                   "numbers": len(numbers)},
    }


class Index:
    """build_index output with sets, plus the lookups the judge uses."""

    def __init__(self, doc: dict):
        self.doc = doc
        self.names = set(doc.get("names") or ())
        self.savers = set(doc.get("savers") or ())
        self.access = set(doc.get("access") or ())
        self.numbers = set(doc.get("numbers") or ())
        p = doc.get("persisted")
        self.persisted = None if p is None else set(p)
        import app_symbol_owners as ASO
        self.hooks = ASO.hooks_from_json(doc.get("importantHooks") or {})
        self.bare = {n[len("window."):]: n for n in self.names if n.startswith("window.")}

    def declared(self, name: str) -> str:
        """The declared name a code name stands for ('' when none)."""
        if name in self.names:
            return name
        return self.bare.get(name, "")

    def kind_of(self, name: str) -> str:
        """`data` | `access` | `numbers` | '' for a declared name (the index's own sets)."""
        d = self.declared(name)
        if not d:
            return ""
        if d in self.savers:
            return "data"
        if d in self.access:
            return "access"
        if d in self.numbers:
            return "numbers"
        return ""


def merged(a: Index | None, b: Index | None) -> Index | None:
    """One index answering for both sides of a change (a name important on either side stays important)."""
    if a is None or b is None:
        return None
    doc = {
        "names": sorted(a.names | b.names),
        "savers": sorted(a.savers | b.savers),
        "access": sorted(a.access | b.access),
        "numbers": sorted(a.numbers | b.numbers),
        "persisted": None if (a.persisted is None or b.persisted is None) else sorted(a.persisted | b.persisted),
    }
    import app_symbol_owners as ASO
    doc["importantHooks"] = ASO.hooks_to_json(ASO.union_hooks([a.doc.get("importantHooks") or {}, b.doc.get("importantHooks") or {}]))
    return Index(doc)


_MEM: dict[str, dict] = {}
_CACHE_TAG: str | None = None


def _cache_tag() -> str:
    global _CACHE_TAG
    if _CACHE_TAG is None:
        import app_symbol_owners as ASO
        h = hashlib.sha256(Path(__file__).read_bytes().replace(b"\r\n", b"\n")).hexdigest()[:12]
        _CACHE_TAG = f"r{RULE_VERSION}-{h}-{ASO.cache_tag()}"
    return _CACHE_TAG


def index_cached(key_bytes: bytes, build) -> Index | None:
    """Index for a file content (memory, then ~/.theo/isabi-footprint-cache/rule-*.json.gz); None when `build` fails."""
    import app_symbol_owners as ASO
    key = hashlib.sha256(key_bytes).hexdigest()[:24]
    doc = _MEM.get(key)
    if doc is None:
        p = ASO._cache_dir() / f"rule-{key}-{_cache_tag()}.json.gz"
        try:
            with gzip.open(p, "rt", encoding="utf-8") as fh:
                doc = json.load(fh)
        except (OSError, ValueError, EOFError):
            doc = None
        if not (isinstance(doc, dict) and doc.get("v") == RULE_VERSION):
            try:
                doc = build()
            except Exception:   # an index that cannot be built is unknown: every change is judged important
                doc = None
            if doc is None:
                return None
            d = ASO._cache_dir()
            try:
                d.mkdir(parents=True, exist_ok=True)
                tmp = d / f".rule-{key}-{os.getpid()}.tmp"
                with gzip.open(tmp, "wt", encoding="utf-8") as fh:
                    json.dump(doc, fh, separators=(",", ":"))
                os.replace(tmp, p)
                olds = sorted(d.glob("rule-*.json.gz"), key=lambda q: q.stat().st_mtime, reverse=True)
                for q in olds[ASO.CACHE_KEEP * 2:]:
                    q.unlink(missing_ok=True)
            except OSError:
                pass
        _MEM[key] = doc
    return Index(doc)


def clear_memory() -> None:
    _MEM.clear()


# ------------------------------------------------------------------------------------------- change level

def _groups(st: Sequence[tuple]) -> tuple[list[int], dict[int, int]] | None:
    """Innermost `{` / template-slot opener per token (-1 at the top of the statement) and each opener's closer."""
    n = len(st)
    encl = [-1] * n
    close: dict[int, int] = {}
    stack: list[int] = []
    for i, t in enumerate(st):
        k = t[0]
        if k in ("}", "TPL_TAIL", "TPL_MID"):
            if not stack:
                return None
            close[stack.pop()] = i
            encl[i] = stack[-1] if stack else -1
            if k == "TPL_MID":
                stack.append(i)
        else:
            encl[i] = stack[-1] if stack else -1
            if k in ("{", "TPL_HEAD"):
                stack.append(i)
    if stack:
        return None
    return encl, close


_OBJ_PREV_KW = frozenset({"return", "case", "yield", "await", "typeof", "void", "in", "of", "new", "delete", "throw"})


def _is_object_brace(st: Sequence[tuple], e: int) -> bool:
    import release_scope as RS
    if e == 0:
        return False
    pk, pv = st[e - 1][0], st[e - 1][1]
    return pk in RS._OBJ_BRACE_PREV or pk in ("TPL_HEAD", "TPL_MID") or (pk == "ID" and pv in _OBJ_PREV_KW)


class _Shape:
    """Context windows of one statement (see the module docstring, level 2)."""

    def __init__(self, st: Sequence[tuple]):
        self.st = st
        g = _groups(st)
        self.ok = g is not None
        self.encl, self.close = g if g is not None else ([], {})
        self._seps: dict[int, list[int]] = {}
        self._lit: dict[int, list[int]] | None = None

    def literal_group_of(self, i: int) -> list[int]:
        """The literal (template pieces) token i belongs to ([] when none)."""
        if self._lit is None:
            import app_symbol_owners as ASO
            self._lit = {j: g for g in ASO.literal_groups(self.st) for j in g}
        return self._lit.get(i, [])

    def window(self, i: int) -> tuple[int, int, str]:
        """(lo, hi, kind) around token i: kind `slot`, `member`, `statement` or `top`."""
        st = self.st
        e = self.encl[i]
        if e < 0:
            return 0, len(st), "top"
        hi_e = self.close[e]
        if st[e][0] in ("TPL_HEAD", "TPL_MID"):
            return e + 1, hi_e, "slot"
        obj = _is_object_brace(st, e)
        seps = self._seps.get(e)
        if seps is None:
            sep = "," if obj else ";"
            pe, ke = st[e][3], st[e][4]
            seps = [j for j in range(e + 1, hi_e) if self.encl[j] == e and st[j][0] == sep and st[j][3] == pe and st[j][4] == ke]
            self._seps[e] = seps
        k0 = bisect_left(seps, i)
        lo = seps[k0 - 1] + 1 if k0 > 0 else e + 1
        if k0 < len(seps) and seps[k0] == i:      # the separator itself ends the statement before it
            return lo, i, ("member" if obj else "statement")
        k = bisect_right(seps, i)
        hi = seps[k] if k < len(seps) else hi_e
        return lo, hi, ("member" if obj else "statement")


def _plus_is_concat(st: Sequence[tuple], j: int) -> bool:
    n = len(st)
    prev = st[j - 1][0] if j > 0 else ""
    nxt = st[j + 1][0] if j + 1 < n else ""
    if nxt == "=" and j + 2 < n:      # `+=`
        nxt = st[j + 2][0]
    return prev in ("STR", "TPL", "TPL_TAIL") or nxt in ("STR", "TPL", "TPL_HEAD")


def _is_arith(st: Sequence[tuple], j: int) -> bool:
    k = st[j][0]
    if k in _ARITH_KINDS:
        return True
    if k == "+":
        return not _plus_is_concat(st, j)
    return False


def _state_write(st: Sequence[tuple], lo: int, hi: int, persisted: set[str] | None) -> str:
    """A write to a saved STATE field inside st[lo:hi] (every field counts when the app's persisters are unknown)."""
    for i in range(lo, hi):
        t = st[i]
        if not (t[0] == "ID" and t[1] == _STATE_NAME):
            continue
        if i + 2 >= len(st) or st[i + 1][0] not in (".", "?.") or st[i + 2][0] != "PROP":
            if i + 1 < len(st) and st[i + 1][0] == ")" and i >= 2 and st[i - 1][0] == "(" and st[i - 2][1] == "assign":
                return "Object.assign(STATE)"
            continue
        field = st[i + 2][1]
        if persisted is not None and field not in persisted:
            continue
        before = st[i - 1][1] if i > 0 else ""
        if before in ("++", "--", "delete") or (i >= 2 and st[i - 1][0] == "(" and st[i - 2][1] == "assign"):
            return f"STATE.{field}"
        j = i + 3
        while j < len(st):
            k = st[j][0]
            if k in (".", "?.") and j + 1 < len(st) and st[j + 1][0] == "PROP":
                if st[j + 1][1] in _MUTATORS and j + 2 < len(st) and st[j + 2][0] == "(":
                    return f"STATE.{field}.{st[j + 1][1]}()"
                j += 2
                continue
            if k == "[":
                depth = 0
                while j < len(st):
                    if st[j][0] == "[":
                        depth += 1
                    elif st[j][0] == "]":
                        depth -= 1
                        if depth == 0:
                            break
                    j += 1
                j += 1
                continue
            break
        if j < len(st):
            k = st[j][0]
            if k in ("=", "++", "--"):
                return f"STATE.{field}"
            if k in _ASSIGN_LEAD and j + 1 < len(st) and st[j + 1][0] == "=":
                return f"STATE.{field}"
    return ""


def window_risk(st: Sequence[tuple], lo: int, hi: int, changed: set[int], idx: Index) -> tuple[str, str] | None:
    """(category, why) when the context st[lo:hi] touches something that costs money, data or access."""
    found_num: tuple[str, str] | None = None
    found_acc: tuple[str, str] | None = None
    arith_in = any(_is_arith(st, j) for j in range(lo, hi))
    for j in range(lo, hi):
        k, v = st[j][0], st[j][1]
        if k in ("ID", "PROP"):
            if v in DATA_API_NAMES:
                return "data", f"uses {v}"
            kd = idx.kind_of(v) if (k == "ID" or idx.declared(v) and re.search(r"[A-Z_]", v[1:])) else ""
            if k == "PROP" and j >= 2 and st[j - 2][1] in ("window", "globalThis"):
                kd = idx.kind_of(f"window.{v}") or kd
            if kd == "data":
                return "data", f"calls {v}, which saves (or calls what saves)"
            if not idx.declared(v) and _SAVE_VERB_RE.match(v):
                return "data", f"calls {v} (a save-like name outside this file's index)"
            if kd == "access" or (found_acc is None and access_word(v)):
                found_acc = found_acc or ("access", f"{v} (sign-in or access)")
            if found_num is None and (v in NUMBER_APIS or kd == "numbers" or money_word(v)):
                found_num = ("numbers", f"{v} ({'a number API' if v in NUMBER_APIS else 'money or figures'})")
        elif k in _LITERAL_KINDS:
            if "/api/" in v:
                return "data", "an /api/ address"
            if "/api/auth" in v or "isabi_edge_sess" in v:
                found_acc = found_acc or ("access", "an /api/auth address or the session cookie")
        elif k == "RX":
            if found_num is None and _RX_DIGIT_RE.search(v):
                found_num = ("numbers", "a regular expression that reads digits")
        if j in changed and found_num is None:
            if _is_arith(st, j):
                found_num = ("numbers", f"arithmetic changed ({v})")
            elif k == "NUM" and arith_in:
                found_num = ("numbers", f"a number next to arithmetic changed ({v})")
    sw = _state_write(st, lo, hi, idx.persisted)
    if sw:
        return "data", f"writes {sw}, which the app saves"
    return found_acc or found_num


_FIELD_ATTRS = frozenset({"value", "name", "checked", "selected", "disabled", "readonly", "required", "type", "form",
                          "formaction", "formmethod", "min", "max", "step", "pattern", "multiple", "accept", "maxlength",
                          "minlength", "list", "action", "method"})
_TAG_OPEN_RE = re.compile(r"<(/?)([A-Za-z][A-Za-z0-9:-]*)")
_ATTR_NAME_RE = re.compile(r"""\s*([^\s"'=<>/]+)""")
_ATTR_EQ_RE = re.compile(r"\s*=\s*")
_UNQUOTED_RE = re.compile(r"[^\s>]*")


def _open_attr(tail: str) -> tuple[str, str, int] | None:
    """(attribute, quote, where its value starts in `tail`) for the attribute whose value is still open at the end of a
    tag's attribute text (quote '' = unquoted), or None when the text ends between attributes."""
    i, n = 0, len(tail)
    while i < n:
        m = _ATTR_NAME_RE.match(tail, i)
        if not m:
            i += 1
            continue
        name, j = m.group(1), m.end()
        m2 = _ATTR_EQ_RE.match(tail, j)
        if not m2 or "=" not in tail[j:m2.end()]:
            i = j
            continue
        k = m2.end()
        if k >= n:
            return name.lower(), "", k
        q = tail[k]
        if q in "\"'":
            end = tail.find(q, k + 1)
            if end < 0:
                return name.lower(), q, k + 1
            i = end + 1
        else:
            e = _UNQUOTED_RE.match(tail, k).end()
            if e >= n:
                return name.lower(), "", k
            i = e
    return None


def slot_place(shp: _Shape, lo: int) -> tuple[str, str, str]:
    """Where the template slot whose first token is st[lo] sits in markup: (tag, attribute, attribute value with SLOT
    for each ${...}). Attribute '' = element content (tag: the open textarea / option / script / style it is inside,
    else ''); attribute SLOT = a run-time attribute bag (`<div ${attrs}>`); ('', '', '') when it is not markup."""
    import app_symbol_owners as ASO
    st = shp.st
    piece = lo - 1
    if piece < 0 or st[piece][0] not in ("TPL_HEAD", "TPL_MID"):
        return "", "", ""
    g = shp.literal_group_of(piece)
    if not g or piece not in g:
        return "", "", ""
    k = g.index(piece)
    full = ASO.literal_text(st, g)
    prefix = ASO.literal_text(st, g[:k + 1])
    pos = len(prefix)                 # the SLOT of this slot sits at full[pos]
    lt = prefix.rfind("<")
    if lt >= 0 and ">" not in prefix[lt:]:
        m = _TAG_OPEN_RE.match(prefix, lt)
        if not m or m.group(1):
            return "", "", ""
        tag = m.group(2).lower()
        tail = prefix[m.end():]
        oa = _open_attr(tail)
        if oa is None:
            return tag, ASO.SLOT, ""
        attr, quote, vstart = oa
        start = m.end() + vstart
        if quote:
            end = full.find(quote, pos)
        else:
            em = re.compile(r"[\s>]").search(full, pos)
            end = em.start() if em else -1
        if end < 0:
            end = len(full)
        return tag, attr, full[start:end]
    stack: list[str] = []
    for m in _TAG_OPEN_RE.finditer(prefix):
        nm = m.group(2).lower()
        if nm in ("textarea", "option", "script", "style"):
            if m.group(1):
                if stack and stack[-1] == nm:
                    stack.pop()
            else:
                stack.append(nm)
    if stack or _HTMLISH_TEXT_RE.search(full):
        return (stack[-1] if stack else ""), "", ""
    return "", "", ""


_HTMLISH_TEXT_RE = re.compile(r"<(?:/?[A-Za-z]|!--)")


def slot_risk(shp: _Shape, lo: int, idx: Index, hook_sets: Sequence[dict | None]) -> tuple[str, str] | None:
    """(category, why) when a changed ${...} sits where its value is behavior: a form field's value or text, a
    button's or form's behavior attribute, a data-* / id that saving or access code, another module or a gate reads,
    an inline handler that calls more than display code, or a run-time attribute bag."""
    import app_symbol_owners as ASO
    tag, attr, value = slot_place(shp, lo)
    if not tag and not attr:
        return None
    if attr == ASO.SLOT:
        return "unknown", f"a run-time attribute bag in <{tag}> changed"
    if not attr:
        if tag in ("textarea", "option"):
            return "save", f"the text a <{tag}> holds changed (what a save would send)"
        if tag in ("script", "style"):
            return "unknown", f"<{tag}> text built at run time changed"
        return None
    if attr in _LOOKS_ATTRS or attr.startswith("aria-") or attr == "class":
        return None
    if attr.startswith("on") or (attr in ("href", "src") and value.strip().lower().startswith("javascript:")):
        why = _handler_risk(value.replace(ASO.SLOT, "_x"), idx)
        return ("save", f"{why} (a ${{...}} in it changed)") if why else None
    if attr.startswith("data-"):
        if any(ASO.is_hook_token("data", attr, h) for h in (*hook_sets, idx.hooks)):
            return "save", f"the value of {attr} changed, and saving or access code, another module or a gate reads {attr}"
        return None
    if attr == "id":
        lead = value.split(ASO.SLOT, 1)[0]
        if not lead or any(h is None or any(lead.startswith(p) or p.startswith(lead) for p in h["idPrefixes"]) for h in (*hook_sets, idx.hooks)):
            return "save", f"a run-time id ({value[:30]!r}) changed, and code reads ids built that way"
        return None
    if tag in FIELD_TAGS or tag == "form" or attr in _FIELD_ATTRS or (tag == "button" and attr not in ("href", "src")):
        return "save", f"<{tag}> {attr}=\"...\" built at run time changed (a form field or button's behavior)"
    return None


def _hunks(b: Sequence[tuple], h: Sequence[tuple]) -> list[tuple[int, int, int, int]] | None:
    """Changed (b_lo, b_hi, h_lo, h_hi) ranges of two token lists (kind and text); None when too large to diff."""
    sb = [(t[0], t[1]) for t in b]
    sh = [(t[0], t[1]) for t in h]
    p = 0
    m = min(len(sb), len(sh))
    while p < m and sb[p] == sh[p]:
        p += 1
    s = 0
    while s < m - p and sb[len(sb) - 1 - s] == sh[len(sh) - 1 - s]:
        s += 1
    mb, mh = sb[p:len(sb) - s], sh[p:len(sh) - s]
    if not mb and not mh:
        return []
    if len(mb) + len(mh) > 400_000:
        return None
    sm = difflib.SequenceMatcher(None, mb, mh, autojunk=len(mb) + len(mh) > 4000)
    hunks = [(p + i1, p + i2, p + j1, p + j2) for tag, i1, i2, j1, j2 in sm.get_opcodes() if tag != "equal"]
    return _slide(hunks, sb, sh)


_BOUNDARY_KINDS = frozenset({";", "}", ","})


def _slide(hunks: list[tuple[int, int, int, int]], sb: list, sh: list) -> list[tuple[int, int, int, int]]:
    """Move each pure insertion / deletion along the equal tokens around it to where it ends on `;`, `}` or `,`: the
    same edit, read as whole statements (`const a = 1; const` + `b ...` becomes `const a = 1;` + `const b ...`)."""
    out: list[tuple[int, int, int, int]] = []
    for k, (b0, b1, h0, h1) in enumerate(hunks):
        if (b0 == b1) == (h0 == h1):          # a replacement (or nothing): read as it is
            out.append((b0, b1, h0, h1))
            continue
        seq, s0, s1 = (sh, h0, h1) if b0 == b1 else (sb, b0, b1)
        lo_lim = (out[-1][3] if b0 == b1 else out[-1][1]) if out else 0
        nxt = hunks[k + 1] if k + 1 < len(hunks) else None
        hi_lim = (nxt[2] if b0 == b1 else nxt[0]) if nxt else len(seq)
        cands = [0]
        d = 0
        while s0 - d - 1 >= lo_lim and seq[s0 - d - 1] == seq[s1 - d - 1]:
            d += 1
            cands.append(-d)
        d = 0
        while s1 + d < hi_lim and seq[s0 + d] == seq[s1 + d]:
            d += 1
            cands.append(d)
        best = next((c for c in sorted(cands, key=abs) if seq[s1 + c - 1][0] in _BOUNDARY_KINDS), 0)
        out.append((b0 + best, b1 + best, h0 + best, h1 + best))
    return out


# --------------------------------------------------------------------------------------------- markup level

def _markup_groups(st: Sequence[tuple], changed: set[int]) -> tuple[list[list[int]], list[list[int]]]:
    """(markup literal groups that changed, non-markup literal groups that changed)."""
    import app_symbol_owners as ASO
    mk: list[list[int]] = []
    plain: list[list[int]] = []
    for g in ASO.literal_groups(st):
        if not any(i in changed for i in g):
            continue
        txt = ASO.literal_text(st, g)
        (mk if ASO._HTMLISH_RE.search(txt) else plain).append(g)
    return mk, plain


def _features(st: Sequence[tuple], groups: list[list[int]]) -> dict | None:
    import app_symbol_owners as ASO
    from collections import Counter
    f: dict[str, Any] = {"structural": Counter(), "fields": [], "actions": Counter(), "handlers": Counter(),
                         "classes": Counter(), "ids": Counter(), "data": Counter(), "dataVals": Counter(),
                         "scripts": [], "jsUrls": Counter()}
    for g in groups:
        tags, texts, ok = ASO.scan_markup(ASO.literal_text(st, g))
        if not ok:
            return None
        f["scripts"] += [t for t in texts if t.startswith(("\x01script:", "\x01style:"))]
        for name, closing, attrs in tags:
            if closing:
                continue
            behave = tuple(sorted((a, v or "") for a, v in attrs
                                  if a not in _LOOKS_ATTRS and not a.startswith(("aria-", "on")) and a != "class"))
            if name in STRUCTURAL_TAGS or name == ASO.SLOT:
                f["structural"][(name, tuple(sorted((a, v or "") for a, v in attrs)))] += 1
            if name in FIELD_TAGS:
                f["fields"].append((name, behave))
            if name in ACTION_TAGS:
                f["actions"][(name, tuple((a, v) for a, v in behave if a != "id" and not a.startswith("data-")))] += 1
            for a, v in attrs:
                if a.startswith("on"):
                    f["handlers"][(a, v or "")] += 1
                elif a in ("href", "src", "action", "formaction") and v and v.strip().lower().startswith("javascript:"):
                    f["jsUrls"][(a, v)] += 1
                elif a == "class":
                    for w in ASO._class_words(v):
                        f["classes"][w] += 1
                elif a == "id" and v:
                    f["ids"][v] += 1
                elif a.startswith("data-"):
                    f["data"][a] += 1
                    f["dataVals"][(a, v or "")] += 1
    return f


def _plain_action(item: tuple) -> bool:
    _name, behave = item
    for a, v in behave:
        if a == "type" and v.strip().lower() == "button":
            continue
        if a == "href" and _SAFE_HREF_RE.match(v.strip()):
            continue
        if a in ("target", "rel", "download", "hreflang"):
            continue
        return False
    return True


def _handler_risk(value: str, idx: Index) -> str:
    """Why an inline handler is not display-only ('' when it only calls display code or the page)."""
    import app_symbol_owners as ASO
    if ASO.SLOT in value:
        return f"an inline handler built at run time ({value[:40]!r})"
    body = value.strip()
    if body.lower().startswith("javascript:"):
        body = body[len("javascript:"):]
    for chain in _HANDLER_CALL_RE.findall(body):
        parts = [p.strip() for p in re.split(r"\??\.", chain) if p.strip()]
        if not parts:
            continue
        for p in parts:
            if p in DATA_API_NAMES or _SAVE_VERB_RE.match(p):
                return f"an inline handler saves ({chain})"
            kd = idx.kind_of(p) or (idx.kind_of(f"window.{p}") if parts[0] == "window" else "")
            if kd in ("data", "access", "numbers"):
                return f"an inline handler calls {p} ({CATEGORY_NAMES.get(kd, kd)})"
        root = parts[0]
        if root == "window" and len(parts) > 1:
            root = parts[1]
            if root in _HANDLER_SAFE_WINDOW:
                continue
            if not idx.declared(f"window.{root}") and not idx.declared(root):
                return f"an inline handler calls {chain}, which this file does not declare"
            continue
        if root in _HANDLER_SAFE_ROOTS or idx.declared(root):
            continue
        return f"an inline handler calls {chain}, which this file does not declare"
    return ""


def markup_risk(fb: dict, fh: dict, idx: Index, hook_sets: Sequence[dict | None]) -> tuple[str, str] | None:
    """(category, why) for the markup a change edits (see the module docstring, level 3)."""
    import app_symbol_owners as ASO

    def hooked(kind: str, tok: str) -> bool:
        return any(ASO.is_hook_token(kind, tok, h) for h in (*hook_sets, idx.hooks))

    if fb["structural"] != fh["structural"]:
        tag = next(iter((fb["structural"] - fh["structural"]) or (fh["structural"] - fb["structural"])))[0]
        return "unknown", f"<{tag}> added, removed or changed in markup"
    if fb["scripts"] != fh["scripts"]:
        return "unknown", "<script> or <style> text in markup changed"
    if fb["fields"] != fh["fields"]:
        return "save", "a form field was added, removed, moved or changed beyond its looks"
    for item in list((fb["actions"] - fh["actions"]).elements()) + list((fh["actions"] - fb["actions"]).elements()):
        if not _plain_action(item):
            return "save", f"a <{item[0]}> with {', '.join(a for a, _v in item[1])[:60]} was added, removed or changed"
    for (a, v) in list((fb["handlers"] - fh["handlers"]).elements()) + list((fh["handlers"] - fb["handlers"]).elements()):
        why = _handler_risk(v, idx)
        if why:
            return "save", why
    for (a, v) in list((fb["jsUrls"] - fh["jsUrls"]).elements()) + list((fh["jsUrls"] - fb["jsUrls"]).elements()):
        why = _handler_risk(v, idx)
        if why:
            return "save", why
    for w in sorted(set(fb["classes"]) ^ set(fh["classes"])):
        if hooked("class", w):
            return "save", f"class {w!r} added or removed is read by saving or access code, another module or a gate"
    for w in sorted(set(fb["ids"]) ^ set(fh["ids"])):
        if hooked("id", w):
            return "save", f"id {w!r} added or removed is read by saving or access code, another module or a gate"
    for w in sorted(set(fb["data"]) ^ set(fh["data"])):
        if hooked("data", w):
            return "save", f"{w} added or removed is read by saving or access code, another module or a gate"
    for (a, _v) in sorted(set(fb["dataVals"]) ^ set(fh["dataVals"])):
        if hooked("data", a):
            return "save", f"a {a} value changed, and saving or access code, another module or a gate reads {a}"
    return None


# ------------------------------------------------------------------------------------------------- the judge

def judge(base_st: Sequence[tuple] | None, head_st: Sequence[tuple], *, name: str, idx: Index | None,
          hook_sets: Sequence[dict | None]) -> tuple[bool, str, str]:
    """Is the change from base_st to head_st (one declaration; base None when new) display only?

    `(True, "display", why)` or `(False, category, why)`. `hook_sets`: hook indexes of the other readers (other runtime
    modules, gate scripts); None in it means unknown (every token is then a hook)."""
    if idx is None:
        return False, "unknown", "the file's save / access / numbers index could not be read"
    kd = idx.kind_of(name)
    if kd:
        what = {"data": "saves (or calls what saves)", "access": "is about sign-in or access",
                "numbers": "is about money or figures"}[kd]
        return False, kd, f"{name} {what}, so any logic change in it counts"
    b = list(base_st or ())
    h = list(head_st)
    hunks = _hunks(b, h)
    if hunks is None:
        return False, "unknown", "the change is too large to read token by token"
    if base_st is None:
        hunks = [(0, 0, 0, len(h))]
    shp_b, shp_h = _Shape(b), _Shape(h)
    if not (shp_b.ok and shp_h.ok):
        return False, "unknown", "braces or template slots do not pair up"
    ch_b = {i for b0, b1, _h0, _h1 in hunks for i in range(b0, b1)}
    ch_h = {i for _b0, _b1, h0, h1 in hunks for i in range(h0, h1)}
    import app_symbol_owners as ASO
    for side, st, shp, ch in (("base", b, shp_b, ch_b), ("head", h, shp_h, ch_h)):
        mk, _plain = _markup_groups(st, ch)
        mk_idx = {i for g in mk for i in g}
        logic_mk = {i for g in mk if ASO._logic_context(st, g[0], g[-1]) for i in g}
        seen: set[tuple[int, int]] = set()
        for i in sorted(ch):
            if i in mk_idx and i not in logic_mk:
                continue          # markup text: judged as markup below
            lo, hi, kind = shp.window(i)
            if (lo, hi) in seen:
                continue
            seen.add((lo, hi))
            r = window_risk(st, lo, hi, ch, idx) or (slot_risk(shp, lo, idx, hook_sets) if kind == "slot" else None)
            if r:
                cat, why = r
                return False, cat, f"{why} [{side} {_excerpt(st, lo, hi)}]"
    mk_b, _pb = _markup_groups(b, ch_b)
    mk_h, _ph = _markup_groups(h, ch_h)
    if mk_b or mk_h:
        fb, fh = _features(b, mk_b), _features(h, mk_h)
        if fb is None or fh is None:
            return False, "unknown", "markup does not read cleanly"
        r = markup_risk(fb, fh, idx, hook_sets)
        if r:
            return False, r[0], r[1]
    return True, "display", "display logic (no numbers, saving, access or save button touched)"


def _excerpt(st: Sequence[tuple], lo: int, hi: int) -> str:
    txt = _join_tokens(st[lo:min(hi, lo + 14)])
    return (txt[:70] + "...") if len(txt) > 70 or hi - lo > 14 else txt


# --------------------------------------------------------------------------------------- other JS modules

# Modules about sign-in, client isolation or billing: Shared core whatever their diff (no per-declaration reading).
ACCESS_MODULES = frozenset({"js/totp_auth.js", "js/passkeys.js", "js/step_up_auth.js", "js/face.js", "js/endpoints.js",
                            "js/local_dev_roster.js", "js/client_portal.js", "js/client_diagnosis.js"})
NUMBERS_MODULES = frozenset({"js/owner_billing.js"})
_I18N_JS = "js/i18n.js"
_I18N_ENGINE = "build/i18n_engine.js"


def module_path_ok(p: str) -> bool:
    """A file the broad rule reads declaration by declaration (other than js/app.js)."""
    return ((p.startswith("js/") and p.endswith(".js") and "/" not in p[3:] and not p.startswith("js/seed")
             and p not in ("js/app.js",)) or p == _I18N_ENGINE)


def split_module(p: str, text: str):
    """`[(declared name or None, tokens)]` of a module that reads as one IIFE of declarations, or None."""
    import app_symbol_owners as ASO
    import release_scope as RS
    if p == _I18N_ENGINE:
        text = RS._I18N_ENGINE_WRAP + text    # the engine is the inside of js/i18n.js's IIFE; it closes it itself
    toks = RS._tokenize_js_ast(text)
    if toks is None:
        return None
    return ASO.split_app_statements(text, toks)


def app_index(app_b: bytes | None, stmts=None) -> Index | None:
    """The index of a js/app.js content (its statements when the caller has them)."""
    if app_b is None:
        return None

    def _build():
        import app_symbol_owners as ASO
        import release_scope as RS
        st = stmts
        if st is None:
            text = app_b.replace(b"\r\n", b"\n").decode("utf-8")
            st = ASO.split_app_statements(text, RS._tokens_cached(text))
        return None if st is None else build_index(st, persisters=APP_PERSISTERS)

    return index_cached(b"app.js\0" + app_b, _build)


def module_index(p: str, text: str, stmts, extern: Index | None) -> Index | None:
    """The index of another module; js/app.js's savers count as writers when the module calls them by name. None
    (unknown) when js/app.js's own index could not be read."""
    if extern is None:
        return None
    ext = sorted(extern.savers)
    key = f"{p}\0".encode() + hashlib.sha256("\n".join(ext).encode()).digest() + text.encode("utf-8")
    return index_cached(key, lambda: build_index(stmts, extern_savers=ext))
