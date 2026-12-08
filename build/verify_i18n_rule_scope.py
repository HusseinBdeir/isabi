"""verify_i18n_rule_scope.py: added translation rules in build/i18n_engine.js (and compiled into js/i18n.js) take the
fast path; any other change to the engine keeps the full path (release_scope.py, owner 2026-12-08).

Offline and pure: a small engine shaped like the real one, the adversarial edits that must stay full, the real engine
with one rule added (and how long that takes), and the real v19.6.552 change when the isabi-app tree next door has it.
"""
from __future__ import annotations

import os
import subprocess
import sys
import time
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8")
BUILD = Path(__file__).resolve().parent
sys.path.insert(0, str(BUILD))
import release_scope as RS  # noqa: E402

PASS = 0
FAIL = 0
TEMPLATES = ("isabi-app", "build/verify_i18n_templates.mjs", "node")
BOOT = ("isabi-app", "build/verify_boot_saved_scope.mjs", "node")
PWA = ("isabi", "build/verify_pwa_ios_contract.py", "python")


def check(ok: bool, name: str, detail: str = "") -> None:
    global PASS, FAIL
    if ok:
        PASS += 1
        print(f"ok   {name}")
    else:
        FAIL += 1
        print(f"FAIL {name}{(' - ' + detail) if detail else ''}")


# The inside of js/i18n.js's IIFE, as build/i18n_engine.js is: no opening line, a closing `})();`.
ENGINE = """  function translateParametricErp(trimmed, lang, depth) {
    let m;

    m = trimmed.match(/^(-?[\\d.,]+%)\\s*\\(line\\s*<([\\d.,]+%)\\)$/i);
    if (m) return lang === 'ar' ? `${m[1]} (بند <${m[2]})` : `${m[1]} (ligne <${m[2]})`;

    m = trimmed.match(/^Available unallocated advance:\\s*(\\$[\\d.,]+)$/i);
    if (m) return lang === 'ar' ? `السلفة المتاحة غير الموزعة: ${m[1]}` : `Avance non imputée disponible : ${m[1]}`;

    m = trimmed.match(/^Reservation released\\s*·\\s*(.+)$/i);
    if (m) return lang === 'ar' ? `تم تحرير الحجز · ${m[1]}` : `Réservation libérée · ${m[1]}`;

    m = trimmed.match(/^Moved\\s+([\\d,]+)\\s+staff$/i);
    if (m) {
      const n = Number(m[1]);
      return lang === 'ar' ? `نقل ${n}` : `Déplacé ${n}`;
    }
    const tail = `multi
line ${depth}`;
    return tail ? null : null;
  }

  // Like the real evalCore: its rules answer { out, ok }, not a string.
  function evalCore(trimmed, lang, depth) {
    let m;
    m = trimmed.match(/^Idle$/i);
    if (m) return { out: lang === 'ar' ? 'خامل' : 'Inactif', ok: true };

    m = trimmed.match(/^Locked$/i);
    if (m) return { out: lang === 'ar' ? 'مقفل' : 'Verrouillé', ok: true };
    return { out: trimmed, ok: depth < 0 };
  }

  window.__x = { translateParametricErp, evalCore };
})();
"""
AFTER_FIRST = "    if (m) return lang === 'ar' ? `${m[1]} (بند <${m[2]})` : `${m[1]} (ligne <${m[2]})`;\n\n"
MIN_RULE = ("    m = trimmed.match(/^Min\\s+([\\d.,]+%):\\s*(\\$[\\d.,]+)$/);\n"
            "    if (m) return lang === 'ar' ? `الحد الأدنى ${m[1]}: ${m[2]}` : `Min. ${m[1]} : ${m[2]}`;\n\n")


def add_after_first(rule: str, engine: str = ENGINE) -> str:
    assert engine.count(AFTER_FIRST) == 1
    return engine.replace(AFTER_FIRST, AFTER_FIRST + rule)


def classify_engine(head: str, base: str = ENGINE) -> dict:
    return RS.classify_diff_blobs(app_changes=[("M", "build/i18n_engine.js", base.encode("utf-8"), head.encode("utf-8"))],
                                  site_changes=[], known_release_gates=set())


def i18n_js(engine: str, extra_fr: str = "") -> bytes:
    """js/i18n.js as build_i18n.py lays it out: header with the IIFE, the DICT block, the engine."""
    return ("/* compiled */\n(function () {\n  'use strict';\n"
            "  const DICT = {\n    en: {},\n    ar: {\n      \"Save\": \"حفظ\"\n    },\n"
            f"    fr: {{\n      \"Save\": \"Enregistrer\"{extra_fr}\n    }}\n  }};\n\n" + engine).encode("utf-8")


def main() -> int:
    # 1. Added rules of the one shape: scoped, with the i18n templates gate and the start-up gates of an app change.
    r1 = classify_engine(add_after_first(MIN_RULE))
    check(r1["tier"] == "scoped" and set(r1["gates"]) == {TEMPLATES, BOOT, PWA} and "adds 1 translation rule" in r1["reason"],
          "1 the v19.6.552 shape (one rule added) takes the fast path with the i18n templates gate", f"{r1}")
    two = MIN_RULE + "    // two more rules, comment between\n" + MIN_RULE.replace("Min\\s+", "Max\\s+").replace("Min. ", "Max. ")
    r1b = classify_engine(add_after_first(two))
    check(r1b["tier"] == "scoped" and "adds 2" in r1b["reason"], "1 two rules and a comment in one place", f"{r1b}")
    two_places = add_after_first(MIN_RULE).replace(
        "    if (m) return lang === 'ar' ? `السلفة",
        "    if (m) return lang === 'ar' ? `السلفة", 1)
    second_anchor = "    if (m) return lang === 'ar' ? `السلفة المتاحة غير الموزعة: ${m[1]}` : `Avance non imputée disponible : ${m[1]}`;\n\n"
    two_places = two_places.replace(second_anchor, second_anchor + MIN_RULE.replace("Min\\s+", "Low\\s+"))
    r1c = classify_engine(two_places)
    check(r1c["tier"] == "scoped" and "adds 2" in r1c["reason"], "1 rules added in two places", f"{r1c}")
    plain = ("    m = trimmed.match(/^No rows$/i);\n"
             "    if (m) return lang === 'ar' ? 'لا صفوف' : \"Aucune ligne\";\n\n")
    r1d = classify_engine(add_after_first(plain))
    check(r1d["tier"] == "scoped", "1 a rule whose answers are plain strings", f"{r1d}")
    r1e = classify_engine(add_after_first("    // Quote Sheet floor pill (owner 2026-12-07)\n\n"))
    check(r1e["tier"] == "scoped" and "comments" in r1e["reason"], "1 comments and blank lines only", f"{r1e}")
    r1f = classify_engine(add_after_first(MIN_RULE).replace("\n", "\r\n"))
    check(r1f["tier"] == "scoped", "1 Windows line ends in the new file", f"{r1f}")
    r1g = classify_engine(ENGINE.replace("\n", "\r\n"))
    check(r1g["tier"] == "full" and "no effective scoped file diff" in r1g["reason"], "1 line ends only: nothing to ship on its own", f"{r1g}")

    # 2. js/i18n.js carries the same rule (and the DICT entry): scoped too.
    r2 = RS.classify_diff_blobs(app_changes=[
        ("M", "build/i18n_dict.json", b"{}", b'{"x": 1}'),
        ("M", "build/i18n_engine.js", ENGINE.encode("utf-8"), add_after_first(MIN_RULE).encode("utf-8")),
        ("M", "js/i18n.js", i18n_js(ENGINE), i18n_js(add_after_first(MIN_RULE), ',\n      "Set": "Fixer"')),
    ], site_changes=[], known_release_gates=set())
    check(r2["tier"] == "scoped" and TEMPLATES in r2["gates"] and "engine translation rules only" in r2["reason"],
          "2 i18n_dict.json + engine rule + compiled js/i18n.js (DICT and engine) take the fast path together", f"{r2}")
    kind2, why2 = RS._classify_i18n_js(i18n_js(ENGINE), i18n_js(ENGINE.replace("return tail ? null : null;", "return tail;")))
    check(kind2 == "full" and "outside DICT changed" in why2, "2 js/i18n.js with an engine code change stays full", why2)
    kind2b, _ = RS._classify_i18n_js(i18n_js(ENGINE), i18n_js(ENGINE, ',\n      "Set": "Fixer"'))
    check(kind2b == "scoped", "2 js/i18n.js DICT-only still scoped as before")

    # 3. Everything else stays on the full path.
    adv = {
        "an existing rule's pattern edited (9d43c14 shape)":
            ENGINE.replace("Available unallocated advance:", "Available advance:"),
        "a rule removed":
            ENGINE.replace("    m = trimmed.match(/^Available unallocated advance:\\s*(\\$[\\d.,]+)$/i);\n"
                           "    if (m) return lang === 'ar' ? `السلفة المتاحة غير الموزعة: ${m[1]}` : `Avance non imputée disponible : ${m[1]}`;\n\n", ""),
        "a rule with a block and code (d14b72f shape)":
            add_after_first("    m = trimmed.match(/^Move\\s+(\\d+)$/i);\n    if (m) {\n      const n = Number(m[1]);\n"
                            "      return lang === 'ar' ? `نقل ${n}` : `Déplacer ${n}`;\n    }\n\n"),
        "a template that calls a method (${m[1].trim()})":
            add_after_first(MIN_RULE.replace("${m[2]}`;", "${m[2].trim()}`;")),
        "a template that reads another variable (${depth})":
            add_after_first(MIN_RULE.replace("Min. ${m[1]}", "Min. ${depth}")),
        "a nested template in an answer":
            add_after_first(MIN_RULE.replace("`Min. ${m[1]} : ${m[2]}`", "`Min. ${`${m[1]}`} : ${m[2]}`")),
        "a global (g) pattern":
            add_after_first(MIN_RULE.replace("$/);", "$/g);")),
        "an answer that is a variable, not a literal":
            add_after_first(MIN_RULE.replace("`Min. ${m[1]} : ${m[2]}`", "tail")),
        "'ar' === lang written the other way round":
            add_after_first(MIN_RULE.replace("lang === 'ar'", "'ar' === lang")),
        "if (m) { return ... } with braces":
            add_after_first("    m = trimmed.match(/^X$/);\n    if (m) { return lang === 'ar' ? 'س' : 'x'; }\n\n"),
        "a rule without its semicolons (ASI)":
            add_after_first("    m = trimmed.match(/^X$/)\n    if (m) return lang === 'ar' ? 'س' : 'x'\n\n"),
        "m = m.match(...) (reads the match variable)":
            add_after_first(MIN_RULE.replace("m = trimmed.match", "m = m.match")),
        "a rule on another variable before an m rule":
            add_after_first(MIN_RULE.replace("    m = trimmed", "    mm = trimmed").replace("if (m) return", "if (mm) return")
                            .replace("${m[", "${mm[")),
        "a lone match with no if after it":
            add_after_first("    m = trimmed.match(/^X$/);\n\n"),
        "a rule put between a match and its if":
            ENGINE.replace("    m = trimmed.match(/^Available unallocated advance:\\s*(\\$[\\d.,]+)$/i);\n",
                           "    m = trimmed.match(/^Available unallocated advance:\\s*(\\$[\\d.,]+)$/i);\n" + MIN_RULE),
        "a rule at the end of the list (code after it, not a rule)":
            ENGINE.replace("    const tail = `multi", MIN_RULE + "    const tail = `multi"),
        "lines put inside a multi-line template":
            ENGINE.replace("line ${depth}`;", "    m = trimmed.match(/^X$/);\n    if (m) return lang === 'ar' ? 'س' : 'x';\nline ${depth}`;"),
        "a helper function added":
            add_after_first("    function helper(x) { return x; }\n\n"),
        "an assignment that is not a match":
            add_after_first("    m = trimmed.split(',');\n    if (m) return lang === 'ar' ? 'س' : 'x';\n\n"),
        "a string rule among rules that answer { out, ok } (evalCore; red-team 2026-12-08)":
            ENGINE.replace("    m = trimmed.match(/^Locked$/i);\n", MIN_RULE + "    m = trimmed.match(/^Locked$/i);\n"),
        "a rule that reads a misspelt text variable (trimed; red-team 2026-12-08)":
            add_after_first(MIN_RULE.replace("m = trimmed.match", "m = trimed.match")),
        "a rule right before a rule that is a block, not the one-line shape":
            ENGINE.replace("    m = trimmed.match(/^Moved", MIN_RULE + "    m = trimmed.match(/^Moved"),
    }
    leaks = []
    for label, head in adv.items():
        res = classify_engine(head)
        if res["tier"] != "full":
            leaks.append((label, res.get("reason")))
    check(not leaks, f"3 every other engine edit stays full ({len(adv)} kinds)", f"{leaks}")
    r3a = RS.classify_diff_blobs(app_changes=[("A", "build/i18n_engine.js", None, ENGINE.encode("utf-8"))], site_changes=[], known_release_gates=set())
    r3b = RS.classify_diff_blobs(app_changes=[("D", "build/i18n_engine.js", ENGINE.encode("utf-8"), None)], site_changes=[], known_release_gates=set())
    r3c = RS.classify_diff_blobs(app_changes=[("M", "build/i18n_engine.js", ENGINE.encode("utf-8"), b"\xff\xfe" + MIN_RULE.encode("utf-8"))],
                                 site_changes=[], known_release_gates=set())
    check(r3a["tier"] == r3b["tier"] == r3c["tier"] == "full", "3 the engine added, deleted or not UTF-8 stays full")
    kind3, _ = RS._classify_i18n_engine_rules("a(\n", "a(\nb\n", "x")
    check(kind3 == "full", "3 text that does not read as JavaScript stays full")

    # 4. The real engine of the isabi-app tree next door, with one rule added after its first one-line rule.
    app_src = Path(os.environ.get("ISABI_APP_SRC") or (BUILD.parent.parent / "isabi-app"))
    eng_path = app_src / "build" / "i18n_engine.js"
    if not eng_path.is_file():
        print("skip 4 no isabi-app/build/i18n_engine.js next door")
    else:
        real = eng_path.read_text(encoding="utf-8").replace("\r\n", "\n")
        lines = real.split("\n")
        def one_line_rule(k: int) -> bool:
            return (k + 1 < len(lines) and lines[k].startswith("    m = trimmed.match(") and lines[k].rstrip().endswith(";")
                    and lines[k + 1].startswith("    if (m) return lang === 'ar' ?") and lines[k + 1].rstrip().endswith(";"))
        at = next((k for k in range(len(lines) - 4) if one_line_rule(k) and lines[k + 2] == "" and one_line_rule(k + 3)), None)
        if at is None:
            check(False, "4 the real engine has a one-line rule followed by another rule")
        else:
            head = "\n".join(lines[:at + 3]) + "\n" + MIN_RULE + "\n".join(lines[at + 3:])
            t0 = time.monotonic()
            r4 = classify_engine(head, real)
            took = time.monotonic() - t0
            check(r4["tier"] == "scoped" and took < 10, f"4 the real engine with one rule added takes the fast path ({took:.2f}s)", f"{r4}")
            r4b = classify_engine(real.replace("    let m;", "    let m = null;", 1), real)
            check(r4b["tier"] == "full", "4 the real engine with one line of code changed stays full", f"{r4b}")
            core_at = next((k for k, ln in enumerate(lines) if "Locked after" in ln and "inactivity" in ln
                            and ln.lstrip().startswith("m = trimmed.match(")), None)
            if core_at is None:
                print("skip 4 the real engine has no 'Locked after ... inactivity' rule in evalCore any more")
            else:
                head_core = "\n".join(lines[:core_at]) + "\n" + MIN_RULE + "\n".join(lines[core_at:])
                r4c = classify_engine(head_core, real)
                check(r4c["tier"] == "full", "4 a string rule put inside the real evalCore (rules answer { out, ok }) stays full", f"{r4c}")

    # 5. The change that started this: v19.6.552 (isabi-app 23bacb1). Its translation files are scoped now; its
    #    js/app.js edit (renderTradingQuoteSheetModal, an unmapped symbol) still takes it down the full path.
    has = subprocess.run(["git", "cat-file", "-e", "23bacb1^{commit}"], cwd=str(app_src), capture_output=True, check=False) if app_src.is_dir() else None
    if not has or has.returncode != 0:
        print("skip 5 commit 23bacb1 (v19.6.552) is not in the isabi-app tree next door")
    else:
        ok, changes, why = RS._git_raw_changes(app_src, "7d6b0154cf655ec8703e515b5095f8c2b14fd7cb", "23bacb1")
        per = {c[1]: RS.classify_diff_blobs(app_changes=[c], site_changes=[], known_release_gates=set())["tier"] for c in changes} if ok else {}
        check(ok and per.get("build/i18n_engine.js") == "scoped" and per.get("js/i18n.js") == "scoped" and per.get("build/i18n_dict.json") == "scoped",
              "5 v19.6.552: its engine rule, compiled js/i18n.js and dict entry are each scoped now", f"{per} {why}")

    print(f"\nverify_i18n_rule_scope: {PASS} passed, {FAIL} failed")
    return 1 if FAIL else 0


if __name__ == "__main__":
    sys.exit(main())
