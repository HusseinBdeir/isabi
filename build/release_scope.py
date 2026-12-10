"""Deterministic, fail-closed diff classifier for ISABI Command Center fast-track releases.

Given the base and head git states of `isabi` and `isabi-app`, decides whether the combined diff
is strictly confined to isolated modules/styles/SVG/i18n-dict/registered-gate edits (`"scoped"`)
or touches any core runtime, shared ledger, sync/store, migration, seed, or unrecognized path (`"full"`).

Any parse failure, git failure, submodule, deletion of a core/tracked asset, or unrecognized path
fails closed to `"full"`.
"""
from __future__ import annotations

import ast
import collections
import difflib
import hashlib
import json
import os
import re
import shlex
import subprocess
from pathlib import Path
from typing import Iterable, Sequence

FAST_TRACK_ENV = "ISABI_FAST_TRACK"
# Release Lanes Phase 1: every classification also carries a `footprint` (see compute_footprint). `off` drops it and
# gives today's output byte for byte; `shadow` (default), `on` and a list of live tiers compute it (tiers_setting).
TIERS_ENV = "ISABI_TIERS"
FOOTPRINT_EXHAUSTIVE_ENV = "ISABI_FOOTPRINT_EXHAUSTIVE"

_RE_CACHE = re.compile(rb"(isabi-mfg-v)[0-9]+(?:\.[0-9]+)*")
_RE_HTML_VER = re.compile(rb"(__MFG_SHELL_VER\s*=\s*['\"])[0-9]+(?:\.[0-9]+)*(['\"])")
_RE_QUERY = re.compile(rb"(\?v=)[0-9]+\.[0-9]+\.[0-9]+")

_RE_D1_MIN_SHELL = re.compile(r"(export\s+const\s+MIN_SYNC_SHELL_VER\s*=\s*['\"])([^'\"]+)(['\"])")
_RE_SRV_MIN_SHELL = re.compile(r"(^MIN_SYNC_SHELL_VER\s*=\s*['\"])([^'\"]+)(['\"])", re.M)

_I18N_DICT_START = "  const DICT = {\n    en: {},\n    ar: "
_I18N_DICT_FR_SEP = "\n    },\n    fr: "
_I18N_DICT_END = "\n  };\n\n"

_RE_SCRIPT_BLOCK = re.compile(r"<script\b[^>]*>[\s\S]*?</script>", re.I)
_RE_STYLE_BLOCK = re.compile(r"<style\b[^>]*>[\s\S]*?</style>", re.I)
_RE_HEAD_BLOCK = re.compile(r"<head\b[^>]*>[\s\S]*?</head>", re.I)
_RE_DOM_ID = re.compile(r"""\bid\s*=\s*(?:"([^"]*)"|'([^']*)')""", re.I)
_RE_INLINE_HANDLER = re.compile(r"""\bon[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)""", re.I)
_RE_SVG_BLOCK = re.compile(r"<svg\b[^>]*>[\s\S]*?</svg>", re.I)
_RE_META_LINK_IFRAME = re.compile(r"<(?:meta|link|style|iframe)\b[^>]*>", re.I)
_RE_STRUCTURAL_OPEN_TAG = re.compile(r"<(?:script|style|meta|link|iframe|base|object|embed)\b", re.I)

_RE_VERIFY_GATE_PATH = re.compile(r"^build/verify_[A-Za-z0-9_.-]+\.(?:mjs|py)$")
_RE_CLIENT_SEED_PATH = re.compile(r"^data/clients/[A-Za-z0-9_-]+_seed\.json$")
_RE_BRAND_SVG_PATH = re.compile(r"^css/brand/[A-Za-z0-9_-]+\.svg$")

_DISALLOWED_VERIFY_GATES = frozenset({
    "build/verify_mfg.mjs",
    "build/verify_speed_budget.mjs",
})

_BOOT_GATE = ("isabi-app", "build/verify_boot_saved_scope.mjs", "node")
_PWA_GATE = ("isabi", "build/verify_pwa_ios_contract.py", "python")

_CLIENT_PORTAL_GATES: tuple[tuple[str, str, str], ...] = (
    ("isabi", "build/verify_client_portal_edge.mjs", "node"),
    ("isabi-app", "build/verify_bazooka_phase1.py", "python"),
    ("isabi-app", "build/verify_bazooka_phase2.mjs", "node"),
    ("isabi-app", "build/verify_bazooka_phase3.mjs", "node"),
    ("isabi-app", "build/verify_bazooka_phase4.mjs", "node"),
    ("isabi-app", "build/verify_bazooka_phase5.mjs", "node"),
    ("isabi-app", "build/verify_bazooka_candidate_sim.mjs", "node"),
)

_OWNER_BILLING_GATES: tuple[tuple[str, str, str], ...] = (
    ("isabi", "build/verify_owner_billing_edge.mjs", "node"),
    ("isabi-app", "build/verify_billing_phase4.mjs", "node"),
)

_MIN_SHELL_GATES: tuple[tuple[str, str, str], ...] = (
    ("isabi-app", "build/verify_min_shell_ver_local.py", "python"),
    ("isabi", "build/verify_min_shell_parity.py", "python"),
    ("isabi-app", "build/verify_shell_gate_and_reload.mjs", "node"),
)

_APP_SCOPED_GATES: dict[str, tuple[tuple[str, str, str], ...]] = {
    "js/totp_auth.js": (
        ("isabi-app", "build/verify_totp_e2e.mjs", "node"),
        ("isabi", "build/verify_totp_edge.mjs", "node"),
    ),
    "js/passkeys.js": (
        ("isabi-app", "build/verify_passkeys_e2e.mjs", "node"),
        ("isabi", "build/verify_passkeys_edge.mjs", "node"),
    ),
    "js/step_up_auth.js": (
        ("isabi-app", "build/verify_step_up_auth.mjs", "node"),
        ("isabi-app", "build/verify_totp_e2e.mjs", "node"),
    ),
    "css/step_up_auth.css": (
        ("isabi-app", "build/verify_step_up_auth.mjs", "node"),
        ("isabi-app", "build/verify_totp_e2e.mjs", "node"),
    ),
    "js/client_portal.js": _CLIENT_PORTAL_GATES,
    "css/client_portal.css": _CLIENT_PORTAL_GATES,
    "js/owner_billing.js": _OWNER_BILLING_GATES,
    "css/owner_billing.css": _OWNER_BILLING_GATES,
    "js/command_palette.js": (("isabi-app", "build/verify_command_palette.mjs", "node"),),
    "css/command_palette.css": (
        ("isabi-app", "build/verify_command_palette.mjs", "node"),
        ("isabi-app", "build/verify_company_switch.mjs", "node"),  # holds #topbar .date-seg-pill sizes
    ),
    # Daily Operations stylesheet: the aux-CSS gates plus the company tray / day presets gate it styles.
    "css/daily_ops.css": (
        ("isabi-app", "build/verify_page_proportions.mjs", "node"),
        ("isabi-app", "build/verify_form_proportions.mjs", "node"),
        ("isabi-app", "build/verify_company_switch.mjs", "node"),
    ),
    "js/saved_views.js": (
        ("isabi-app", "build/verify_void_btn_ui.mjs", "node"),
        ("isabi-app", "build/verify_form_craft.mjs", "node"),
    ),
    "js/void_log.js": (
        ("isabi-app", "build/verify_void_log.mjs", "node"),
        ("isabi-app", "build/verify_double_tap_guards.mjs", "node"),
    ),
    "js/icons.js": (
        ("isabi-app", "build/verify_universal_name_caps.mjs", "node"),
        ("isabi-app", "build/verify_table_craft.mjs", "node"),
        ("isabi-app", "build/verify_void_btn_ui.mjs", "node"),
    ),
    "css/app.css": (
        ("isabi-app", "build/verify_page_proportions.mjs", "node"),
        ("isabi-app", "build/verify_table_craft.mjs", "node"),
        ("isabi-app", "build/verify_mobile_popovers.mjs", "node"),
        ("isabi-app", "build/verify_company_switch.mjs", "node"),
    ),
    "css/form_craft.css": (
        ("isabi-app", "build/verify_form_craft.mjs", "node"),
        ("isabi-app", "build/verify_form_proportions.mjs", "node"),
    ),
    "build/i18n_dict.json": (("isabi-app", "build/verify_i18n_templates.mjs", "node"),),
}

_AUX_CSS_FILES = frozenset({
    "css/ai_edge.css",
    "css/ask_isabi.css",
    "css/daily_ops.css",
    "css/doc_scanner.css",
    "css/fleet_pnl.css",
    "css/geo_dispatch.css",
    "css/smart_scan.css",
    "css/telematics.css",
    "css/workflow.css",
})

_AUX_CSS_GATES: tuple[tuple[str, str, str], ...] = (
    ("isabi-app", "build/verify_page_proportions.mjs", "node"),
    ("isabi-app", "build/verify_form_proportions.mjs", "node"),
)

_SITE_SCOPED_GATES: dict[str, tuple[tuple[str, str, str], ...]] = {
    "functions/_lib/client_portal.js": _CLIENT_PORTAL_GATES,
    "functions/_lib/client_workbook.js": _CLIENT_PORTAL_GATES,
    "functions/_lib/owner_billing.js": _OWNER_BILLING_GATES,
    "functions/_lib/totp.js": (
        ("isabi", "build/verify_totp_edge.mjs", "node"),
        ("isabi-app", "build/verify_totp_e2e.mjs", "node"),
    ),
    "functions/_lib/webauthn.js": (
        ("isabi", "build/verify_passkeys_edge.mjs", "node"),
        ("isabi-app", "build/verify_passkeys_e2e.mjs", "node"),
    ),
    "functions/_lib/statutory_seals.js": (
        ("isabi", "build/verify_statutory_seals_edge.mjs", "node"),
        ("isabi-app", "build/verify_official_books_phase_c.mjs", "node"),
        ("isabi", "build/verify_deploy_preflight.py", "python"),
    ),
    "functions/_lib/kiosk_verify.js": (
        ("isabi", "build/verify_kiosk_cloud.mjs", "node"),
        ("isabi-app", "build/verify_hsp_pos_phase1.mjs", "node"),
        ("isabi-app", "build/verify_hsp_pos_phase2.mjs", "node"),
        ("isabi-app", "build/verify_hsp_pos_phase3.mjs", "node"),
        ("isabi-app", "build/verify_hsp_pos_phase4.mjs", "node"),
        ("isabi-app", "build/verify_hsp_pos_phase5.mjs", "node"),
        ("isabi", "build/verify_att_capture_edge.mjs", "node"),
        ("isabi", "build/verify_deploy_preflight.py", "python"),
    ),
    "functions/_lib/google_maps.js": (
        ("isabi", "build/verify_google_maps_edge.mjs", "node"),
        ("isabi-app", "build/verify_gmaps_local.py", "python"),
        ("isabi", "build/verify_deploy_preflight.py", "python"),
    ),
    "functions/_lib/map_link.js": (
        ("isabi", "build/verify_google_maps_edge.mjs", "node"),
        ("isabi-app", "build/verify_gmaps_local.py", "python"),
        ("isabi", "build/verify_deploy_preflight.py", "python"),
    ),
    "functions/_lib/telematics.js": (
        ("isabi", "build/verify_telematics_edge_cache.mjs", "node"),
        ("isabi-app", "build/verify_telematics.mjs", "node"),
        ("isabi", "build/verify_deploy_preflight.py", "python"),
    ),
    "functions/_lib/web_push.js": (
        ("isabi", "build/verify_web_push_unit.mjs", "node"),
        ("isabi-app", "build/verify_step_up_auth.mjs", "node"),
        ("isabi", "build/verify_deploy_preflight.py", "python"),
    ),
    "functions/_lib/approval_push.js": (
        ("isabi", "build/verify_web_push_unit.mjs", "node"),
        ("isabi-app", "build/verify_step_up_auth.mjs", "node"),
        ("isabi", "build/verify_deploy_preflight.py", "python"),
    ),
    "functions/_lib/gemini.js": (
        ("isabi", "build/verify_gemini_tier_routing.mjs", "node"),
        ("isabi", "build/verify_seat_ai_mask_edge.mjs", "node"),
        ("isabi", "build/verify_deploy_preflight.py", "python"),
    ),
}


# -------------------------------------------------------------------------------------- Phase 2 JS AST Symbol Subsetting

_JS_TOK_RE = re.compile(
    r"//[^\n]*"
    r"|/\*[\s\S]*?\*/"
    r"|/\*"
    r"|\'(?:[^\'\\\n]|\\.)*\'"
    r'|"(?:[^"\\\n]|\\.)*"'
    r"|[\'\"`]"
    r"|\?\.|\+\+|--|=>|===|!==|==|!=|<=|>=|\|\||&&|\?\?"
    r"|[A-Za-z_$][A-Za-z0-9_$]*"
    r"|[0-9][0-9A-Za-z_.]*"
    r"|[(){}\[\];,?:=!/&|<>+%^*~.-]"
)
_JS_TPL_RE = re.compile(r"(?:[^`\\$]|\\.|\$(?!\{))*(`|\$\{)")
_JS_RX_RE = re.compile(r"(?:[^/\\\n\[]|\\.|\[(?:[^\]\\\n]|\\.)*\])+/[A-Za-z]*")
_KW_EXPR_BEFORE_REGEX = frozenset({
    "return", "throw", "case", "delete", "void", "typeof", "instanceof", "in", "of", "new", "yield", "await", "else", "do",
})
_OBJ_BRACE_PREV = frozenset({
    "(", "[", ",", ":", "?", "=", "==", "===", "!=", "!==", "<", "<=", ">", ">=",
    "+", "-", "*", "/", "%", "!", "~", "&", "|", "^", "&&", "||", "??",
})
_ASI_END_KINDS = frozenset({"ID", "PROP", "NUM", "STR", "TPL", "TPL_TAIL", "RX", ")", "]", "}", "++", "--"})
_ASI_CONT_KW = frozenset({"in", "of", "instanceof", "as", "from", "else", "catch", "finally", "while"})
_ASI_PREFIX_KW = frozenset({"return", "throw", "break", "continue", "yield", "await", "typeof", "void", "delete", "new", "export", "default", "else", "do", "case", "async", "const", "let", "var"})
_DECL_STARTERS = frozenset({"export", "import", "function", "class", "const", "let", "var"})

_PREFLIGHT_GATE = ("isabi", "build/verify_deploy_preflight.py", "python")
_BUILD_TICKET_GATE = ("isabi", "build/verify_build_ticket.mjs", "node")

_TRADING_GATES: tuple[tuple[str, str, str], ...] = (
    ("isabi-app", "build/verify_trading_phase2.mjs", "node"),
    ("isabi-app", "build/verify_trading_phase3.mjs", "node"),
    ("isabi-app", "build/verify_trading_ui_phase1.mjs", "node"),
    ("isabi-app", "build/verify_trading_ui_phase2.mjs", "node"),
    ("isabi-app", "build/verify_trading_ui_phase3.mjs", "node"),
    ("isabi-app", "build/verify_trading_packing_scan.mjs", "node"),
    ("isabi-app", "build/verify_trading_import_vat_landed.mjs", "node"),
)

_ROUTE_API_SCOPED_GATES: dict[str, tuple[tuple[str, str, str], ...]] = {
    "parts:client": _CLIENT_PORTAL_GATES,
    "isClientWorkbookRoute": _CLIENT_PORTAL_GATES,
    "parts:owner_billing": _OWNER_BILLING_GATES,
    "/auth/totp": (
        ("isabi", "build/verify_totp_edge.mjs", "node"),
        ("isabi-app", "build/verify_totp_e2e.mjs", "node"),
        ("isabi-app", "build/verify_step_up_auth.mjs", "node"),
    ),
    "/auth/passkeys": (
        ("isabi", "build/verify_passkeys_edge.mjs", "node"),
        ("isabi-app", "build/verify_passkeys_e2e.mjs", "node"),
        ("isabi-app", "build/verify_step_up_auth.mjs", "node"),
    ),
    "/phone-scan": (
        ("isabi", "build/verify_hr_phone_edge.mjs", "node"),
        ("isabi", "build/verify_id_renewal_edge.mjs", "node"),
    ),
    "/kiosk/verify": (
        ("isabi", "build/verify_kiosk_cloud.mjs", "node"),
        ("isabi-app", "build/verify_hsp_pos_phase1.mjs", "node"),
        ("isabi-app", "build/verify_hsp_pos_phase2.mjs", "node"),
        ("isabi-app", "build/verify_hsp_pos_phase3.mjs", "node"),
        ("isabi-app", "build/verify_hsp_pos_phase4.mjs", "node"),
        ("isabi-app", "build/verify_hsp_pos_phase5.mjs", "node"),
        ("isabi", "build/verify_att_capture_edge.mjs", "node"),
    ),
    "/kiosk/punches": (
        ("isabi", "build/verify_kiosk_cloud.mjs", "node"),
        ("isabi-app", "build/verify_hsp_pos_phase1.mjs", "node"),
        ("isabi-app", "build/verify_hsp_pos_phase2.mjs", "node"),
        ("isabi-app", "build/verify_hsp_pos_phase3.mjs", "node"),
        ("isabi-app", "build/verify_hsp_pos_phase4.mjs", "node"),
        ("isabi-app", "build/verify_hsp_pos_phase5.mjs", "node"),
        ("isabi", "build/verify_att_capture_edge.mjs", "node"),
    ),
    "/kiosk/pos-voids": (
        ("isabi", "build/verify_kiosk_cloud.mjs", "node"),
        ("isabi-app", "build/verify_hsp_pos_phase1.mjs", "node"),
        ("isabi-app", "build/verify_hsp_pos_phase2.mjs", "node"),
        ("isabi-app", "build/verify_hsp_pos_phase3.mjs", "node"),
        ("isabi-app", "build/verify_hsp_pos_phase4.mjs", "node"),
        ("isabi-app", "build/verify_hsp_pos_phase5.mjs", "node"),
        ("isabi", "build/verify_att_capture_edge.mjs", "node"),
    ),
    "/kiosk_optical_diag": (
        ("isabi", "build/verify_kiosk_optical_diag_edge.mjs", "node"),
        ("isabi-app", "build/verify_kiosk_optical_and_bio_sync.mjs", "node"),
    ),
    "parts:map-tiles": (
        ("isabi", "build/verify_google_maps_edge.mjs", "node"),
        ("isabi-app", "build/verify_gmaps_local.py", "python"),
    ),
    "/map-places": (
        ("isabi", "build/verify_google_maps_edge.mjs", "node"),
        ("isabi-app", "build/verify_gmaps_local.py", "python"),
    ),
    "/map-route": (
        ("isabi", "build/verify_google_maps_edge.mjs", "node"),
        ("isabi-app", "build/verify_gmaps_local.py", "python"),
    ),
    "/map-usage": (
        ("isabi", "build/verify_google_maps_edge.mjs", "node"),
        ("isabi-app", "build/verify_gmaps_local.py", "python"),
    ),
    "/resolve-map-link": (
        ("isabi", "build/verify_google_maps_edge.mjs", "node"),
        ("isabi-app", "build/verify_gmaps_local.py", "python"),
    ),
    "/geo/audit": (
        ("isabi", "build/verify_geo_audit_gate_dwell_edge.mjs", "node"),
        ("isabi", "build/verify_map_controls_edge.mjs", "node"),
    ),
    "/geo/gate-suggestions": (
        ("isabi", "build/verify_geo_audit_gate_dwell_edge.mjs", "node"),
        ("isabi", "build/verify_map_controls_edge.mjs", "node"),
    ),
    "/geo_config": (
        ("isabi", "build/verify_geo_audit_gate_dwell_edge.mjs", "node"),
        ("isabi", "build/verify_map_controls_edge.mjs", "node"),
    ),
    "/statutory_seals": (
        ("isabi", "build/verify_statutory_seals_edge.mjs", "node"),
        ("isabi-app", "build/verify_official_books_phase_c.mjs", "node"),
    ),
    "/device_unsent": (("isabi", "build/verify_device_unsent.mjs", "node"),),
    "/row_store": (
        ("isabi", "build/verify_row_store_edge.mjs", "node"),
        ("isabi", "build/verify_row_store_tools.py", "python"),
        ("isabi-app", "build/verify_sync_health_notice.mjs", "node"),
    ),
    "/cashflow_behind": (
        ("isabi-app", "build/verify_source_behind.py", "python"),
        ("isabi-app", "build/verify_changed_entries_notice.mjs", "node"),
    ),
    "/source_behind": (
        ("isabi-app", "build/verify_source_behind.py", "python"),
        ("isabi-app", "build/verify_changed_entries_notice.mjs", "node"),
    ),
    "/changed_entries": (
        ("isabi-app", "build/verify_source_behind.py", "python"),
        ("isabi-app", "build/verify_changed_entries_notice.mjs", "node"),
    ),
    "parts:push": (
        ("isabi", "build/verify_web_push_unit.mjs", "node"),
        ("isabi-app", "build/verify_step_up_auth.mjs", "node"),
    ),
    "/day-close-push": (
        ("isabi", "build/verify_web_push_unit.mjs", "node"),
        ("isabi-app", "build/verify_step_up_auth.mjs", "node"),
    ),
    "/push/config": (
        ("isabi", "build/verify_web_push_unit.mjs", "node"),
        ("isabi-app", "build/verify_step_up_auth.mjs", "node"),
    ),
    "/saved-views": (
        ("isabi-app", "build/verify_void_btn_ui.mjs", "node"),
        ("isabi-app", "build/verify_form_craft.mjs", "node"),
    ),
    "/auth/verify-override": (("isabi-app", "build/verify_step_up_auth.mjs", "node"),),
    "/auth/override-requests": (("isabi-app", "build/verify_step_up_auth.mjs", "node"),),
    "/telematics": (
        ("isabi", "build/verify_telematics_edge_cache.mjs", "node"),
        ("isabi-app", "build/verify_telematics.mjs", "node"),
    ),
    "/ask": (
        ("isabi", "build/verify_gemini_tier_routing.mjs", "node"),
        ("isabi", "build/verify_seat_ai_mask_edge.mjs", "node"),
    ),
    "/tts": (
        ("isabi", "build/verify_gemini_tier_routing.mjs", "node"),
        ("isabi", "build/verify_seat_ai_mask_edge.mjs", "node"),
    ),
    "/smart-scan": (
        ("isabi", "build/verify_gemini_tier_routing.mjs", "node"),
        ("isabi", "build/verify_seat_ai_mask_edge.mjs", "node"),
    ),
    "/ai-edge": (
        ("isabi", "build/verify_gemini_tier_routing.mjs", "node"),
        ("isabi", "build/verify_seat_ai_mask_edge.mjs", "node"),
    ),
}

_KNOWN_ROUTE_LIB_MODS = frozenset({
    "../../_lib/d1_store.js",
    "../../_lib/gemini.js",
    "../../_lib/google_maps.js",
    "../../_lib/telematics.js",
    "../../_lib/kiosk_verify.js",
    "../../_lib/map_link.js",
    "../../_lib/web_push.js",
    "../../_lib/approval_push.js",
    "../../_lib/webauthn.js",
    "../../_lib/totp.js",
    "../../_lib/statutory_seals.js",
    "../../_lib/client_portal.js",
    "../../_lib/owner_billing.js",
    "../../_lib/security.js",
})

_D1_CORE_DENY_SYMBOLS = frozenset({
    "ALLOWED_TABLES",
    "USER_WRITABLE_TABLES",
    "UNIVERSAL_UNIQUE_TABLES",
    "GLOBAL_RATE_TABLES",
    "handleSync",
    "handleRecordsGet",
    "handleRecordsPost",
    "handleIndustryDomainStore",
    "handleKvDoc",
    "handleAuthLogin",
    "handleAuthLogout",
    "handleAuthMe",
    "handleUsersGet",
    "handleUsersPost",
    "handleStatus",
    "mirrorStoreDeltaToD1Tables",
    "enforceSyncRlsOnStoreDoc",
    "enforceSyncRoleWriteLocks",
    "enforceSyncVoidActors",
    "enforceSyncVoidReasonAndTwinGuards",
    "scopeStoreDocForSession",
    "expandDeltaMfgPatch",
    "reconcileTruncatedAndRetiredCustomRecords",
    "readEdgeKvDoc",
    "writeEdgeKvDoc",
    "writeKvDocAsDocument",
    "prepareUpsertTableRecordStmt",
    "upsertTableRecord",
})

_D1_SYMBOL_RULES: tuple[tuple[str, re.Pattern[str], tuple[tuple[str, str, str], ...]], ...] = (
    (
        "min_shell",
        re.compile(r"^(?:MIN_SYNC_SHELL_VER|compareShellVer|effectiveMinSyncShellVer|checkRequestShellVer|holdMinShellVer|capMinShellVerForRead)$"),
        _MIN_SHELL_GATES + (("isabi", "build/verify_legacy_id_hits.mjs", "node"),),
    ),
    (
        "device_unsent",
        re.compile(r"^(?:DEVICE_UNSENT_[A-Z0-9_]+|.*DeviceUnsent.*|handleDeviceUnsent)$"),
        (("isabi", "build/verify_device_unsent.mjs", "node"),),
    ),
    (
        "kiosk_optical_diag",
        re.compile(r"^(?:.*KioskOptical.*|clampOptical.*|handleKioskOpticalDiag)$"),
        (
            ("isabi", "build/verify_kiosk_optical_diag_edge.mjs", "node"),
            ("isabi-app", "build/verify_kiosk_optical_and_bio_sync.mjs", "node"),
        ),
    ),
    (
        "phone_id_renewal",
        re.compile(r"^(?:ID_RENEWAL_[A-Z0-9_]+|.*IdRenewal.*|purgePhoneScanR2Pages|sanitizePhoneIdExtracted|verifyAndIncrementPhoneIdScan|handlePhoneScan|buildSafeRawBlobHeaders|canSessionAccessHrIds)$"),
        (
            ("isabi", "build/verify_hr_phone_edge.mjs", "node"),
            ("isabi", "build/verify_id_renewal_edge.mjs", "node"),
        ),
    ),
    (
        "owner_notices_row_store",
        re.compile(r"^(?:OWNER_NOTICE_DOCS|isOwnerNoticeDoc|handleCashflowBehind|readRowStoreHealth|restoreDocumentMaster|handleRowStore)$"),
        (
            ("isabi-app", "build/verify_source_behind.py", "python"),
            ("isabi-app", "build/verify_changed_entries_notice.mjs", "node"),
            ("isabi", "build/verify_row_store_edge.mjs", "node"),
            ("isabi", "build/verify_row_store_tools.py", "python"),
            ("isabi-app", "build/verify_sync_health_notice.mjs", "node"),
        ),
    ),
    (
        "unchanged_poll",
        re.compile(r"^(?:MFG_UNCHANGED_KEY_[A-Z0-9_]+|mfgUnchanged.*|unchangedKey.*|answerMfgUnchanged|issueMfgUnchangedKey|noteUnchangedKeyMiss)$"),
        (
            ("isabi", "build/verify_sync_unchanged_edge.mjs", "node"),
            ("isabi", "build/verify_row_sync_edge.mjs", "node"),
            ("isabi-app", "build/verify_row_sync_e2e.mjs", "node"),
        ),
    ),
    (
        "geo_audit_gates",
        re.compile(r"^(?:geoStorePrefixForInd|haversineMetersEdge|extractEffectivePinCoords|firstGeoCompanyHint|parseGeoKmNumEdge|ensureGeoAuditSchema|ensureGeoGateSuggestionsSchema|recordGeoAuditEvent|detectRecordGeoAuditEvent|auditGeoConfigDiff|auditSyncGeoMutations|handleGeoAuditGet|publicGateSuggestion|findExistingSiteCoordsEdge|upsertGeoConfigWithCas|buildGeoConfigCasBatchStmt|promoteGatePinEdge|patchPromotedMfgStoreEdge|handleGeoGateSuggestions|scopeGeoConfigForSession|resolveGeoWriteAccess)$"),
        (
            ("isabi", "build/verify_geo_audit_gate_dwell_edge.mjs", "node"),
            ("isabi", "build/verify_map_controls_edge.mjs", "node"),
        ),
    ),
    (
        "saved_views_overrides",
        re.compile(r"^(?:ensureSavedViewsSchema|publicSavedView|handleSavedViews|ensureOverrideAuditSchema|canUserRowAuthorizeOverride|shareAnyAllowedCompany|handleVerifyOverride|ensureOverrideRequestsSchema|overrideScopeAllows|isEligibleOverrideApprover|effectiveOverrideStatus|publicOverrideRequest|dispatchOverridePush|sweepExpiredOverrideRequests|handleOverrideRequests)$"),
        (
            ("isabi-app", "build/verify_step_up_auth.mjs", "node"),
            ("isabi", "build/verify_web_push_unit.mjs", "node"),
            ("isabi-app", "build/verify_void_btn_ui.mjs", "node"),
            ("isabi-app", "build/verify_form_craft.mjs", "node"),
        ),
    ),
    (
        "schedules_perks_rules",
        re.compile(r"^(?:resolveCanWriteWorkSchedules|staffRuleKeyCompanyMismatch|mergeCompanyPolicyDefaultEntry|wsSortReorderDecision|sessionHasPayrollDollars|keepGroupPerkPayFields|perkPostingWellFormed|guardIncomingPerkPostings|mergePerkPostings|mergeWorkSchedulesDocs|checkWorkScheduleMinFloors)$"),
        (
            ("isabi", "build/verify_staff_rule_keys.mjs", "node"),
            ("isabi", "build/verify_perk_pay_edge.mjs", "node"),
            ("isabi-app", "build/verify_perk_values.mjs", "node"),
            ("isabi-app", "build/verify_perk_pay_local.py", "python"),
            ("isabi", "build/verify_daytime_shift_edge.mjs", "node"),
            ("isabi", "build/verify_att_capture_edge.mjs", "node"),
            ("isabi-app", "build/verify_att_capture_local.py", "python"),
        ),
    ),
    (
        "trading_edge_rbac",
        re.compile(r"^(?:canManageTrd|canMarkTrd|canEditTrd|isTrd|isPureTrd|redactTrd|preserveTrd|canManageCatalogMedia|validateCatalogMedia)[A-Za-z0-9_]*$"),
        _TRADING_GATES,
    ),
    (
        "seed_fetch",
        re.compile(r"^handleSeedGet$"),
        (
            ("isabi", "build/verify_r2_seed_parity.py", "python"),
            ("isabi", "build/verify_seed_parts_edge.mjs", "node"),
            ("isabi-app", "build/verify_seed_parts_e2e.mjs", "node"),
        ),
    ),
    (
        "kept_pair_voids",
        re.compile(r"^(?:KEPT_APP_VOID_BY_EDGE|keptPair.*|keptOrderedEntries|keptCopyEntryForEdge|applyKeptCopyVoidStamp|SYNC_VOID_REFUSED_MAX|packSyncVoidRefusals|sanitizeIncomingKeptKeys)$"),
        (
            ("isabi", "build/verify_kept_copy_void.mjs", "node"),
            ("isabi-app", "build/verify_kept_copy_local.py", "python"),
            ("isabi-app", "build/verify_void_set_aside.mjs", "node"),
        ),
    ),
    (
        "biometrics_same_name",
        re.compile(r"^(?:isValidFaceVec|faceL2Dist|bestRowFaceDist|stripBiometricsForPayload|normBioStaffKey|normalizeStaffBiometricsMap|canonicalizeStaffBioCompanyList|loadProtectedAdminNormNames|handleStaffBiometrics|_sameNameKey|_sameNameCanonCo|_isEmpActiveOnDate|_loadD1SameNameRows|checkSameNameRecordConflict|checkSameNameSyncPatchConflict)$"),
        (
            ("isabi", "build/verify_same_name_edge.mjs", "node"),
            ("isabi-app", "build/verify_kiosk_optical_and_bio_sync.mjs", "node"),
            ("isabi-app", "build/verify_face_pad_unit.mjs", "node"),
        ),
    ),
    (
        "showcase_logs",
        re.compile(r"^(?:handleShowcaseLead|handleShowcaseLog)$"),
        (_PREFLIGHT_GATE,),
    ),
)

_APP_CORE_DENY_RE = re.compile(
    r"^(?:init|startAppAfterModules|renderApp|renderAppPass|buildActiveWorkspaceViewHtml"
    r"|getKPI|computeLocalKPI|getScopedMonthly|doSync|validateAndBuild|isAppRecord"
    r"|isWorkbookOwnRowId|applyCustomRecordsToSeed|compileNameBook|ensureSecondaryModuleLoaded"
    r"|HUB_CATALOG|PANEL_TO_CF_VIEW|VIEW_TITLES|STATEMENT_CATALOG|FORM_TITLES|INSPECT_LABELS|STATE)$"
)

_APP_SYMBOL_RULES: tuple[tuple[str, re.Pattern[str], tuple[tuple[str, str, str], ...], str | None], ...] = (
    (
        "trading",
        re.compile(r"^(?:_?(?:trd|Trd|TRD)[A-Za-z0-9_$]*|[A-Za-z0-9_$]*(?:Trading|Trd[A-Z][A-Za-z0-9_$]*|CatalogMedia|HoldSlip[A-Za-z0-9_$]*)|formatSafeQuoteVinOrRef|resolveQuoteItemVisual|shareOrDownloadQuoteCardImage|window\.MFG_TRADING)$"),
        _TRADING_GATES,
        ("window.MFG_TRADING", "window.__LAST_TRD_QUOTE_CARD_PNG"),
    ),
    (
        "hospitality",
        re.compile(r"^(?:_?(?:hsp|Hsp|HSP)[A-Za-z0-9_$]*|SAFE_HSP_[A-Za-z0-9_$]*|[A-Za-z0-9_$]*(?:Hospitality|Hsp[A-Z][A-Za-z0-9_$]*)|window\.MFG_HOSPITALITY)$"),
        (
            ("isabi-app", "build/verify_hsp_pos_phase1.mjs", "node"),
            ("isabi-app", "build/verify_hsp_pos_phase2.mjs", "node"),
            ("isabi-app", "build/verify_official_only_phase2.mjs", "node"),
            ("isabi-app", "build/verify_official_books_phase_b.mjs", "node"),
        ),
        ("window.MFG_HOSPITALITY",),
    ),
    (
        "realestate",
        re.compile(r"^(?:_?(?:rePhase3|reTenant)[A-Za-z0-9_$]*|RE_ENTITY_[A-Za-z0-9_$]*|_RE_STATUTORY_[A-Za-z0-9_$]*|(?:compute|render)RealEstate[A-Za-z0-9_$]*|(?:compute|render|open|close|build|post|apply|next|is|resolve|find)(?:ReTenant|RePhase3|ReLease|RePeriod|ReOfficial)[A-Za-z0-9_$]*|findUpcomingLeaseStep|window\.MFG_REALESTATE)$"),
        (
            ("isabi-app", "build/verify_official_only_phase2.mjs", "node"),
            ("isabi-app", "build/verify_official_books_phase_b.mjs", "node"),
            ("isabi-app", "build/verify_page_proportions.mjs", "node"),
            ("isabi-app", "build/verify_form_proportions.mjs", "node"),
        ),
        ("window.MFG_REALESTATE",),
    ),
    (
        "holding",
        re.compile(r"^(?:_IC_CO_ALIASES|HLD_[A-Za-z0-9_$]*|[A-Za-z0-9_$]*(?:Holding|Hld[A-Z][A-Za-z0-9_$]*|Intercompany[A-Za-z0-9_$]*)|window\.MFG_HOLDING|window\.MFG_EXTENDED_HELPER)$"),
        (
            ("isabi-app", "build/verify_holding_net_settlement.mjs", "node"),
            ("isabi-app", "build/verify_extended_share_card.mjs", "node"),
            ("isabi-app", "build/verify_official_only_phase2.mjs", "node"),
            ("isabi-app", "build/verify_official_books_phase_b.mjs", "node"),
            ("isabi", "build/verify_period_close_routes.py", "python"),
        ),
        ("window.MFG_HOLDING", "window.MFG_EXTENDED_HELPER", "window.__hldNetSettleLangWired"),
    ),
    (
        "insurance",
        re.compile(r"^(?:_?(?:ins_|INS_)[A-Za-z0-9_$]*|(?:compute|render|open|close|wire|build)Insurance[A-Za-z0-9_$]*|window\.MFG_INSURANCE)$"),
        (
            ("isabi-app", "build/verify_official_only_phase2.mjs", "node"),
            ("isabi-app", "build/verify_official_books_phase_b.mjs", "node"),
            ("isabi-app", "build/verify_voucher_name_guard.py", "python"),
            ("isabi-app", "build/verify_voucher_name_guard.mjs", "node"),
            ("isabi-app", "build/verify_page_proportions.mjs", "node"),
        ),
        ("window.MFG_INSURANCE",),
    ),
    (
        "staff_ids",
        re.compile(r"^(?:STAFF_ID_[A-Za-z0-9_$]*|_?staffId(?:sVault|Scan|Renewal)[A-Za-z0-9_$]*|(?:render|open|close|send|review|refresh|build)StaffId(?:sVault|SmartScan|Renewal)[A-Za-z0-9_$]*|_idDocKindBadgeText|scanAndMatchStaffIdFile|_clearUnsavedStaffIdBlobs)$"),
        (
            ("isabi", "build/verify_id_renewal_edge.mjs", "node"),
            ("isabi", "build/verify_hr_phone_edge.mjs", "node"),
            ("isabi-app", "build/verify_staff_ids_vault.mjs", "node"),
            ("isabi-app", "build/verify_staff_id_renewal_wa.mjs", "node"),
        ),
        (),
    ),
    (
        "kiosk_opt",
        re.compile(r"^(?:KIOSK_OPT_[A-Za-z0-9_$]*|_?kioskOpt[A-Za-z0-9_$]*|window\.MFG_KIOSK_OPT_DIAG)$"),
        (
            ("isabi", "build/verify_kiosk_optical_diag_edge.mjs", "node"),
            ("isabi-app", "build/verify_kiosk_optical_and_bio_sync.mjs", "node"),
        ),
        ("window.MFG_KIOSK_OPT_DIAG",),
    ),
    (
        "unsent_voids",
        re.compile(r"^(?:CLOUD_UNSENT_[A-Za-z0-9_$]*|UNSENT_[A-Za-z0-9_$]*|_?unsent[A-Za-z0-9_$]*|noteCloudUnsent|noteCloudInSync|dropUnsentLatePending|noteOwnRowsNowHeld|saveUnsentConfirmed|resetUnsentConfirmed)$"),
        (
            ("isabi", "build/verify_device_unsent.mjs", "node"),
            ("isabi-app", "build/verify_void_set_aside.mjs", "node"),
            ("isabi-app", "build/verify_sync_health_notice.mjs", "node"),
        ),
        (),
    ),
    (
        "face_enrol",
        re.compile(r"^(?:ENROL_SVGS|streamAlive|ensureFaceModelsLoaded|resolveStreamFacingMode|requestFaceCameraStream|startFaceCamera|stopFaceCamera|resetLivenessState|hasLiveVideoPixels|recordAndEvalFaceLiveness|livenessStep|completeFaceLogin|handleAuthDescriptor|authFaceTick|startAuthFaceScanner|stopAuthFaceScanner|[A-Za-z0-9_$]*Enrol(?:Thumb|Pose|Shutter|Studio|LiveMatch|FaceTick|Camera|Descriptor)[A-Za-z0-9_$]*)$"),
        (
            ("isabi-app", "build/verify_face_pad_unit.mjs", "node"),
            ("isabi-app", "build/verify_face_or_pin_local.py", "python"),
            ("isabi-app", "build/verify_seat_preview_resume.mjs", "node"),
            ("isabi-app", "build/verify_kiosk_optical_and_bio_sync.mjs", "node"),
        ),
        (),
    ),
    (
        "treasury_eoq",
        re.compile(r"^(?:[A-Za-z0-9_$]*(?:TreasuryRunway|InventoryOptimizer)[A-Za-z0-9_$]*)$"),
        (
            ("isabi-app", "build/verify_treasury_runway.mjs", "node"),
            ("isabi-app", "build/verify_inventory_optimizer.mjs", "node"),
        ),
        (),
    ),
    (
        "form_table_craft",
        re.compile(r"^(?:PROP_GRID_SELECTOR|_packBalancedRows|_collectGridLeafItems|balanceFormGrid|balanceAllFormGrids|window\.MFG_FORM_PROPORTIONS|markAutoEmptyColumns|_autoEmptyStats|window\.MFG_EMPTY_COLS)$"),
        (
            ("isabi-app", "build/verify_form_proportions.mjs", "node"),
            ("isabi-app", "build/verify_form_craft.mjs", "node"),
            ("isabi-app", "build/verify_page_proportions.mjs", "node"),
            ("isabi-app", "build/verify_table_craft.mjs", "node"),
        ),
        ("window.MFG_FORM_PROPORTIONS", "window.MFG_EMPTY_COLS"),
    ),
)


def _tokenize_js_ast(src_text: str) -> list[tuple[str, str, int, int, int, bool]] | None:
    """Lex ECMAScript source into `(kind, val, brace_after, paren_after, bracket_after, had_nl_before)`, failing closed (`None`) on any syntax/delimiter error."""
    pos, n = 0, len(src_text)
    brace, bracket = 0, 0
    brace_obj_stack: list[bool] = []
    paren_stack: list[bool] = []
    tpl_stack: list[int] = []
    prev_kind, prev_val = "START", ""
    last_paren_ctrl, last_brace_obj = False, False
    tokens: list[tuple[str, str, int, int, int, bool]] = []
    last_end = 0

    while pos < n:
        m = _JS_TOK_RE.search(src_text, pos)
        if not m:
            break
        tok = m.group(0)
        s, e = m.start(), m.end()
        if src_text[pos:s].strip():
            return None
        c0 = tok[0]
        if c0 == "/" and len(tok) >= 2 and tok[1] in ("/", "*"):
            if tok == "/*":
                return None
            pos = e
            continue
        had_nl = "\n" in src_text[last_end:s]
        if c0 == "/":
            can_div = (
                (prev_kind == ")" and not last_paren_ctrl)
                or (prev_kind == "}" and last_brace_obj)
                or prev_kind in ("]", "++", "--", "NUM", "STR", "TPL", "RX")
                or (prev_kind == "ID" and prev_val not in _KW_EXPR_BEFORE_REGEX)
            )
            if not can_div:
                rm = _JS_RX_RE.match(src_text, e)
                if not rm:
                    return None
                e = rm.end()
                tokens.append(("RX", src_text[s:e], brace, len(paren_stack), bracket, had_nl))
                prev_kind, prev_val, last_end, pos = "RX", "", e, e
                continue
            tokens.append(("/", "/", brace, len(paren_stack), bracket, had_nl))
            prev_kind, prev_val, last_end, pos = "/", "/", e, e
            continue
        if c0 in ("'", '"'):
            if len(tok) == 1:
                return None
            tokens.append(("STR", tok, brace, len(paren_stack), bracket, had_nl))
            prev_kind, prev_val, last_end, pos = "STR", tok, e, e
            continue
        if c0 == "`":
            tm = _JS_TPL_RE.match(src_text, e)
            if not tm:
                return None
            e2 = tm.end()
            if tm.group(1) == "`":
                tokens.append(("TPL", src_text[s:e2], brace, len(paren_stack), bracket, had_nl))
                prev_kind, prev_val, last_end, pos = "TPL", "", e2, e2
            else:
                tpl_stack.append(brace)
                brace_obj_stack.append(False)
                brace += 1
                tokens.append(("TPL_HEAD", src_text[s:e2], brace, len(paren_stack), bracket, had_nl))
                prev_kind, prev_val, last_end, pos = "{", "{", e2, e2
            continue
        if tok == "(":
            paren_stack.append(prev_kind == "ID" and prev_val in ("if", "while", "for", "with"))
            tokens.append(("(", "(", brace, len(paren_stack), bracket, had_nl))
            prev_kind, prev_val, last_end, pos = "(", "(", e, e
            continue
        if tok == ")":
            if not paren_stack:
                return None
            last_paren_ctrl = paren_stack.pop()
            tokens.append((")", ")", brace, len(paren_stack), bracket, had_nl))
            prev_kind, prev_val, last_end, pos = ")", ")", e, e
            continue
        if tok == "[":
            bracket += 1
            tokens.append(("[", "[", brace, len(paren_stack), bracket, had_nl))
            prev_kind, prev_val, last_end, pos = "[", "[", e, e
            continue
        if tok == "]":
            bracket -= 1
            if bracket < 0:
                return None
            tokens.append(("]", "]", brace, len(paren_stack), bracket, had_nl))
            prev_kind, prev_val, last_end, pos = "]", "]", e, e
            continue
        if tok == "{":
            is_obj = prev_val in _OBJ_BRACE_PREV or (prev_kind == "ID" and prev_val in _KW_EXPR_BEFORE_REGEX)
            brace_obj_stack.append(is_obj)
            brace += 1
            tokens.append(("{", "{", brace, len(paren_stack), bracket, had_nl))
            prev_kind, prev_val, last_end, pos = "{", "{", e, e
            continue
        if tok == "}":
            brace -= 1
            if brace < 0 or not brace_obj_stack:
                return None
            last_brace_obj = brace_obj_stack.pop()
            if tpl_stack and brace == tpl_stack[-1]:
                tpl_stack.pop()
                tm = _JS_TPL_RE.match(src_text, e)
                if not tm:
                    return None
                e2 = tm.end()
                if tm.group(1) == "`":
                    tokens.append(("TPL_TAIL", src_text[s:e2], brace, len(paren_stack), bracket, had_nl))
                    prev_kind, prev_val, last_end, pos = "TPL", "", e2, e2
                else:
                    tpl_stack.append(brace)
                    brace_obj_stack.append(False)
                    brace += 1
                    tokens.append(("TPL_MID", src_text[s:e2], brace, len(paren_stack), bracket, had_nl))
                    prev_kind, prev_val, last_end, pos = "{", "{", e2, e2
                continue
            tokens.append(("}", "}", brace, len(paren_stack), bracket, had_nl))
            prev_kind, prev_val, last_end, pos = "}", "}", e, e
            continue
        if c0.isalpha() or c0 in ("_", "$"):
            is_prop = prev_val in (".", "?.")
            tokens.append(("PROP" if is_prop else "ID", tok, brace, len(paren_stack), bracket, had_nl))
            prev_kind, prev_val, last_end, pos = "ID", ("__prop__" if is_prop else tok), e, e
            continue
        if c0.isdigit():
            tokens.append(("NUM", tok, brace, len(paren_stack), bracket, had_nl))
            prev_kind, prev_val, last_end, pos = "NUM", tok, e, e
            continue
        tokens.append((tok, tok, brace, len(paren_stack), bracket, had_nl))
        prev_kind, prev_val, last_end, pos = tok, tok, e, e

    if src_text[pos:].strip() or brace != 0 or paren_stack or bracket != 0 or tpl_stack:
        return None
    return tokens


_TOK_CACHE: "collections.OrderedDict[str, list | None]" = collections.OrderedDict()
_TOK_CACHE_MAX = 2


def _tokens_cached(text: str) -> list[tuple[str, str, int, int, int, bool]] | None:
    """`_tokenize_js_ast(text)` kept for the last two texts: js/app.js base and head are about 370 MB of tokens each,
    so the tier check and the footprint share one copy. Callers must not change the list; clear_token_cache() frees
    it (classify_diff_blobs does on the way out)."""
    key = hashlib.sha256(text.encode("utf-8")).hexdigest()
    if key in _TOK_CACHE:
        _TOK_CACHE.move_to_end(key)
        return _TOK_CACHE[key]
    toks = _tokenize_js_ast(text)
    _TOK_CACHE[key] = toks
    while len(_TOK_CACHE) > _TOK_CACHE_MAX:
        _TOK_CACHE.popitem(last=False)
    return toks


def clear_token_cache() -> None:
    _TOK_CACHE.clear()


def _split_js_statements(
    tokens: Sequence[tuple[str, str, int, int, int, bool]],
    target_brace: int,
    target_paren: int = 0,
) -> list[list[tuple[str, str, int, int, int, bool]]]:
    """Split tokens into statement lists at `(brace == target_brace, paren == target_paren, bracket == 0)`."""
    stmts: list[list[tuple[str, str, int, int, int, bool]]] = []
    cur: list[tuple[str, str, int, int, int, bool]] = []
    i, n = 0, len(tokens)

    def _block_head(st: list[tuple[str, str, int, int, int, bool]]) -> str:
        vals = [t[1] for t in st[:5]]
        idx = 0
        if idx < len(vals) and vals[idx] == "export":
            idx += 1
        if idx < len(vals) and vals[idx] == "default":
            idx += 1
        if idx < len(vals) and vals[idx] == "async":
            idx += 1
        if idx < len(vals) and vals[idx] in ("function", "class"):
            return "decl"
        if vals and vals[0] in ("if", "for", "while", "switch", "with", "try"):
            return vals[0]
        return ""

    while i < n:
        t = tokens[i]
        kind, val, b_after, p_after, k_after, had_nl = t
        if not cur and kind == ";" and b_after == target_brace and p_after == target_paren and k_after == 0:
            i += 1
            continue
        if cur and had_nl:
            prev = cur[-1]
            prev_is_prefix = prev[0] == "ID" and prev[1] in _ASI_PREFIX_KW
            if prev[2] == target_brace and prev[3] == target_paren and prev[4] == 0 and prev[0] in _ASI_END_KINDS and not prev_is_prefix:
                starts_decl = (
                    (kind == "ID" and val in _DECL_STARTERS)
                    or (kind == "ID" and val == "async" and i + 1 < n and not tokens[i + 1][5] and tokens[i + 1][1] == "function")
                    or (kind == "ID" and val == "window" and i + 3 < n and tokens[i + 1][1] == "." and tokens[i + 3][1] == "=")
                )
                asi_stmt_start = (
                    (kind == "ID" and val not in _ASI_CONT_KW)
                    or kind in ("NUM", "STR", "TPL", "TPL_HEAD", "RX")
                )
                if starts_decl or asi_stmt_start:
                    stmts.append(cur)
                    cur = []
        cur.append(t)
        if b_after == target_brace and p_after == target_paren and k_after == 0:
            if kind == ";":
                stmts.append(cur)
                cur = []
            elif kind == "}":
                bh = _block_head(cur)
                if bh == "decl" or bh in ("for", "while", "switch", "with"):
                    stmts.append(cur)
                    cur = []
                elif bh == "if" and not (i + 1 < n and tokens[i + 1][1] == "else"):
                    stmts.append(cur)
                    cur = []
                elif bh == "try" and not (i + 1 < n and tokens[i + 1][1] in ("catch", "finally")):
                    stmts.append(cur)
                    cur = []
        i += 1
    if cur:
        stmts.append(cur)
    return stmts


def _stmt_sig(stmt: Sequence[tuple[str, str, int, int, int, bool]]) -> tuple[tuple[str, str], ...]:
    """Strip trailing empty semicolon differences while keeping token structure exact."""
    end = len(stmt)
    if end > 0 and stmt[end - 1][0] == ";":
        end -= 1
    return tuple((stmt[i][0], stmt[i][1]) for i in range(end))


def _has_unsafe_dynamic_tokens(
    stmt: Sequence[tuple[str, str, int, int, int, bool]],
    allowed_window_names: frozenset[str] = frozenset(),
) -> bool:
    """Return True if a statement contains eval/Function, dynamic import(), string-eval timers, or unapproved global assignments."""
    n = len(stmt)
    for i, (kind, val, _b, _p, _k, _nl) in enumerate(stmt):
        if kind in ("ID", "PROP") and val in ("eval", "Function"):
            return True
        if kind in ("ID", "PROP") and val in ("setTimeout", "setInterval") and i + 2 < n and stmt[i + 1][1] == "(" and stmt[i + 2][0] in ("STR", "TPL", "TPL_HEAD"):
            return True
        if kind == "ID" and val == "import" and i + 1 < n and stmt[i + 1][1] == "(":
            return True
        if kind == "ID" and val in ("window", "globalThis") and i + 1 < n:
            if stmt[i + 1][1] == "." and i + 3 < n and stmt[i + 2][0] == "PROP" and stmt[i + 3][1] == "=":
                target = f"{val}.{stmt[i + 2][1]}"
                if target not in allowed_window_names:
                    return True
            elif stmt[i + 1][1] == "[":
                # Detect window[...] = ...
                depth_b = 1
                j = i + 2
                while j < n and depth_b > 0:
                    if stmt[j][1] == "[":
                        depth_b += 1
                    elif stmt[j][1] == "]":
                        depth_b -= 1
                    j += 1
                if j < n and stmt[j][1] == "=":
                    return True
    return False


def _classify_decl_stmt(
    stmt: Sequence[tuple[str, str, int, int, int, bool]],
    target_brace: int,
    target_paren: int = 0,
    *,
    allow_window_assign: bool = False,
) -> tuple[str, str | None, bool]:
    """Classify a top-level/IIFE statement as `('import' | 'decl' | 'other', name, is_exported)`."""
    if not stmt:
        return "other", None, False
    idx = 0
    exported = False
    if stmt[idx][0] == "ID" and stmt[idx][1] == "export":
        exported = True
        idx += 1
        if idx < len(stmt) and stmt[idx][0] == "ID" and stmt[idx][1] == "default":
            return "other", None, exported
    if idx < len(stmt) and stmt[idx][0] == "ID" and stmt[idx][1] == "import":
        return "import", None, exported
    if idx < len(stmt) and stmt[idx][0] == "ID" and stmt[idx][1] == "async":
        idx += 1
    if idx + 1 < len(stmt) and stmt[idx][0] == "ID" and stmt[idx][1] in ("function", "class") and stmt[idx + 1][0] == "ID":
        return "decl", stmt[idx + 1][1], exported
    if idx + 2 < len(stmt) and stmt[idx][0] == "ID" and stmt[idx][1] in ("const", "let", "var") and stmt[idx + 1][0] == "ID" and stmt[idx + 2][1] == "=":
        has_comma = any(t[1] == "," and t[2] == target_brace and t[3] == target_paren and t[4] == 0 for t in stmt[idx + 3 :])
        if not has_comma:
            return "decl", stmt[idx + 1][1], exported
    if allow_window_assign and not exported and len(stmt) >= 4 and stmt[0][1] == "window" and stmt[1][1] == "." and stmt[2][0] == "PROP" and stmt[3][1] == "=":
        return "decl", f"window.{stmt[2][1]}", False
    return "other", None, exported


def _unquote_js_str(tok: str) -> str | None:
    if len(tok) >= 2 and tok[0] in ("'", '"') and tok[-1] == tok[0]:
        inner = tok[1:-1]
        if "\\" in inner:
            return None
        return inner
    return None


def _parse_simple_import_stmt(stmt: Sequence[tuple[str, str, int, int, int, bool]]) -> tuple[str, tuple[str, ...]] | None:
    """Parse `import { A, B } from '...'` into `(mod_path, names)`, or None."""
    if not stmt or stmt[0][1] != "import" or len(stmt) < 5 or stmt[1][1] != "{":
        return None
    end_brace = -1
    names: list[str] = []
    i = 2
    while i < len(stmt):
        if stmt[i][1] == "}":
            end_brace = i
            break
        if stmt[i][1] == ",":
            i += 1
            continue
        if stmt[i][0] == "ID":
            if i + 2 < len(stmt) and stmt[i + 1][1] == "as" and stmt[i + 2][0] == "ID":
                names.append(f"{stmt[i][1]} as {stmt[i + 2][1]}")
                i += 3
                continue
            names.append(stmt[i][1])
            i += 1
            continue
        return None
    if end_brace < 0 or end_brace + 2 >= len(stmt):
        return None
    if stmt[end_brace + 1][1] != "from" or stmt[end_brace + 2][0] != "STR":
        return None
    tail = stmt[end_brace + 3 :]
    if tail and not (len(tail) == 1 and tail[0][1] == ";"):
        return None
    mod = _unquote_js_str(stmt[end_brace + 2][1])
    if not mod:
        return None
    return mod, tuple(names)


def _extract_route_cond_keys(cond_toks: Sequence[tuple[str, str, int, int, int, bool]]) -> tuple[str, ...] | None:
    """Strictly validate an `if (<cond>)` expression in routeAppApi and return tested route keys, or None (fail closed)."""
    if not cond_toks:
        return None
    clauses: list[list[tuple[str, str, int, int, int, bool]]] = []
    cur: list[tuple[str, str, int, int, int, bool]] = []
    rel_p = 0
    for t in cond_toks:
        tv = t[1]
        if tv == "&&" and rel_p == 0:
            clauses.append(cur)
            cur = []
            continue
        if tv == "(":
            rel_p += 1
        elif tv == ")":
            rel_p -= 1
            if rel_p < 0:
                return None
        cur.append(t)
    if rel_p != 0:
        return None
    clauses.append(cur)

    def _strip_parens(toks: list[tuple[str, str, int, int, int, bool]]) -> list[tuple[str, str, int, int, int, bool]]:
        while len(toks) >= 2 and toks[0][1] == "(" and toks[-1][1] == ")":
            # Verify outer parens match each other
            d = 0
            closed_early = False
            for j, tk in enumerate(toks):
                if tk[1] == "(":
                    d += 1
                elif tk[1] == ")":
                    d -= 1
                    if d == 0 and j < len(toks) - 1:
                        closed_early = True
                        break
            if closed_early or d != 0:
                break
            toks = toks[1:-1]
        return toks

    def _split_or(toks: list[tuple[str, str, int, int, int, bool]]) -> list[list[tuple[str, str, int, int, int, bool]]] | None:
        out: list[list[tuple[str, str, int, int, int, bool]]] = []
        c: list[tuple[str, str, int, int, int, bool]] = []
        rp = 0
        for tk in toks:
            tv = tk[1]
            if tv == "||" and rp == 0:
                out.append(c)
                c = []
                continue
            if tv == "(":
                rp += 1
            elif tv == ")":
                rp -= 1
                if rp < 0:
                    return None
            c.append(tk)
        if rp != 0:
            return None
        out.append(c)
        return out

    route_keys: list[str] = []
    for raw_cl in clauses:
        cl = _strip_parens(raw_cl)
        if not cl:
            return None
        if len(cl) == 1 and cl[0][0] == "ID" and cl[0][1] == "isDemoReq":
            continue
        or_parts = _split_or(cl)
        if or_parts is None:
            return None
        subs = [_strip_parens(s) for s in or_parts]
        for sub in subs:
            if len(sub) == 3 and sub[0][1] == "subPath" and sub[1][1] == "===" and sub[2][0] == "STR":
                lit = _unquote_js_str(sub[2][1])
                if not lit or lit not in _ROUTE_API_SCOPED_GATES:
                    return None
                route_keys.append(lit)
            elif (
                len(sub) == 6
                and sub[0][1] == "parts"
                and sub[1][1] == "["
                and sub[2][1] == "0"
                and sub[3][1] == "]"
                and sub[4][1] == "==="
                and sub[5][0] == "STR"
            ):
                lit = _unquote_js_str(sub[5][1])
                key = f"parts:{lit}" if lit else ""
                if not key or key not in _ROUTE_API_SCOPED_GATES:
                    return None
                route_keys.append(key)
            elif (
                len(sub) == 5
                and sub[0][1] == "request"
                and sub[1][1] == "."
                and sub[2][1] == "method"
                and sub[3][1] == "==="
                and sub[4][0] == "STR"
            ):
                meth = _unquote_js_str(sub[4][1])
                if meth not in ("GET", "POST", "HEAD", "PUT", "DELETE"):
                    return None
            else:
                return None

    if not route_keys:
        return None
    return tuple(dict.fromkeys(route_keys))


def _classify_route_api_body_stmt(
    stmt: Sequence[tuple[str, str, int, int, int, bool]],
) -> tuple[str, tuple[str, ...] | None]:
    """Return `('auth_wall' | 'scoped_route' | 'core', route_keys)` for a statement inside `routeAppApi`."""
    if not stmt:
        return "core", None
    if len(stmt) >= 6 and stmt[0][1] == "if" and stmt[1][1] == "(" and stmt[2][1] == "!" and stmt[3][1] == "session" and stmt[4][1] == ")" and stmt[5][1] == "{":
        return "auth_wall", None
    if len(stmt) >= 5 and stmt[0][1] == "const" and stmt[1][1] == "isClientWorkbookRoute" and stmt[2][1] == "=" and stmt[-1][1] == ";":
        if not any(t[1] == "," and t[2] == 1 and t[3] == 0 and t[4] == 0 for t in stmt) and not _has_unsafe_dynamic_tokens(stmt):
            return "scoped_route", ("isClientWorkbookRoute",)
    if stmt[0][1] == "if" and len(stmt) >= 4 and stmt[1][1] == "(":
        close_idx = -1
        for i in range(1, len(stmt)):
            if stmt[i][1] == ")" and stmt[i][3] == 0:
                close_idx = i
                break
        if close_idx > 2:
            has_top_else = any(t[0] == "ID" and t[1] == "else" and t[2] == 1 and t[3] == 0 and t[4] == 0 for t in stmt[close_idx + 1 :])
            keys = _extract_route_cond_keys(stmt[2:close_idx])
            if not has_top_else and keys is not None and not _has_unsafe_dynamic_tokens(stmt):
                return "scoped_route", keys
    return "core", None


def _classify_auth_wall_demo_diff(
    base_wall: Sequence[tuple[str, str, int, int, int, bool]],
    head_wall: Sequence[tuple[str, str, int, int, int, bool]],
    added_demo_routes: set[str],
) -> tuple[bool, str]:
    """Allow `if (!session)` edits ONLY for additive scoped GET routes inside `DEMO_EMPTY_GET_ROUTES`."""
    if _stmt_sig(base_wall) == _stmt_sig(head_wall):
        return True, ""
    if not added_demo_routes:
        return False, "functions/app/api/[[route]].js auth wall if (!session) modified"

    def _split_inner(wall: Sequence[tuple[str, str, int, int, int, bool]]) -> list[list[tuple[str, str, int, int, int, bool]]] | None:
        if len(wall) < 7 or wall[5][1] != "{" or wall[-1][1] != "}":
            return None
        return _split_js_statements(wall[6:-1], 2, 0)

    b_inner = _split_inner(base_wall)
    h_inner = _split_inner(head_wall)
    if b_inner is None or h_inner is None or len(b_inner) != len(h_inner):
        return False, "functions/app/api/[[route]].js auth wall statement count changed"

    demo_idx = -1
    for idx, (bs, hs) in enumerate(zip(b_inner, h_inner)):
        if _stmt_sig(bs) != _stmt_sig(hs):
            # Must be the single `if (isDemoReq && request.method === 'GET' && DEMO_EMPTY_GET_ROUTES.has(subPath)) { ... }`
            txt_head = " ".join(t[1] for t in bs[:14])
            if "DEMO_EMPTY_GET_ROUTES" not in txt_head or demo_idx >= 0:
                return False, "functions/app/api/[[route]].js non-demo branch inside if (!session) modified"
            demo_idx = idx
    if demo_idx < 0:
        return False, "functions/app/api/[[route]].js auth wall mismatch"

    def _demo_branches(stmt: Sequence[tuple[str, str, int, int, int, bool]]) -> dict[str, tuple[tuple[str, str], ...]] | None:
        o_idx = next((i for i, t in enumerate(stmt) if t[1] == "{" and t[2] == 3 and t[3] == 0), -1)
        if o_idx < 0 or stmt[-1][1] != "}":
            return None
        subs = _split_js_statements(stmt[o_idx + 1 : -1], 3, 0)
        out: dict[str, tuple[tuple[str, str], ...]] = {}
        for sub in subs:
            if (
                len(sub) >= 9
                and sub[0][1] == "if"
                and sub[1][1] == "("
                and sub[2][1] == "subPath"
                and sub[3][1] == "==="
                and sub[4][0] == "STR"
                and sub[5][1] == ")"
                and sub[6][1] == "return"
                and sub[7][1] == "jsonResponse"
                and not _has_unsafe_dynamic_tokens(sub)
            ):
                rk = _unquote_js_str(sub[4][1])
                if not rk or rk in out:
                    return None
                out[rk] = _stmt_sig(sub)
            else:
                return None
        return out

    b_map = _demo_branches(b_inner[demo_idx])
    h_map = _demo_branches(h_inner[demo_idx])
    if b_map is None or h_map is None:
        return False, "functions/app/api/[[route]].js DEMO_EMPTY_GET_ROUTES block unparseable"
    for rk, sig in b_map.items():
        if h_map.get(rk) != sig:
            return False, f"functions/app/api/[[route]].js removed/altered demo stub for {rk}"
    extra_rks = set(h_map) - set(b_map)
    if not extra_rks or not extra_rks.issubset(added_demo_routes):
        return False, "functions/app/api/[[route]].js demo stub mismatch with DEMO_EMPTY_GET_ROUTES"
    return True, ""


def _classify_route_api_symbols(
    base_b: bytes | None,
    head_b: bytes | None,
) -> tuple[str, tuple[tuple[str, str, str], ...], str, tuple[str, ...]]:
    """AST route-boundary classifier for `functions/app/api/[[route]].js`."""
    if base_b is None or head_b is None:
        return "full", (), "functions/app/api/[[route]].js added or deleted", ()
    try:
        tb = base_b.replace(b"\r\n", b"\n").decode("utf-8")
        th = head_b.replace(b"\r\n", b"\n").decode("utf-8")
    except UnicodeDecodeError:
        return "full", (), "functions/app/api/[[route]].js non-UTF-8", ()

    toks_b = _tokenize_js_ast(tb)
    toks_h = _tokenize_js_ast(th)
    if toks_b is None or toks_h is None:
        return "full", (), "functions/app/api/[[route]].js JS AST parse failed", ()
    if [(t[0], t[1]) for t in toks_b] == [(t[0], t[1]) for t in toks_h]:
        return "scoped", (_PREFLIGHT_GATE, _BUILD_TICKET_GATE, _BOOT_GATE), "functions/app/api/[[route]].js comment/whitespace only", ("comment_only",)

    stmts_b = _split_js_statements(toks_b, 0, 0)
    stmts_h = _split_js_statements(toks_h, 0, 0)

    def _index_top(stmts: list[list[tuple[str, str, int, int, int, bool]]]) -> tuple[dict[str, tuple[str, ...]], dict[str, tuple[list[tuple[str, str, int, int, int, bool]], bool]], list[tuple[tuple[str, str], ...]]] | None:
        imports: dict[str, tuple[str, ...]] = {}
        decls: dict[str, tuple[list[tuple[str, str, int, int, int, bool]], bool]] = {}
        others: list[tuple[tuple[str, str], ...]] = []
        for s in stmts:
            k, nm, exp = _classify_decl_stmt(s, 0, 0)
            if k == "import":
                parsed = _parse_simple_import_stmt(s)
                if parsed is None or parsed[0] not in _KNOWN_ROUTE_LIB_MODS:
                    return None
                mod, names = parsed
                if mod in imports:
                    imports[mod] = imports[mod] + names
                else:
                    imports[mod] = names
            elif k == "decl" and nm:
                if nm in decls:
                    return None
                decls[nm] = (s, exp)
            else:
                others.append(_stmt_sig(s))
        return imports, decls, others

    ib = _index_top(stmts_b)
    ih = _index_top(stmts_h)
    if ib is None or ih is None:
        return "full", (), "functions/app/api/[[route]].js unrecognized top-level/import structure", ()
    imp_b, dec_b, oth_b = ib
    imp_h, dec_h, oth_h = ih

    if oth_b != oth_h:
        return "full", (), "functions/app/api/[[route]].js top-level statements changed", ()
    for mod, names in imp_b.items():
        if mod not in imp_h or not set(names).issubset(set(imp_h[mod])):
            return "full", (), f"functions/app/api/[[route]].js removed/changed import from {mod}", ()
    for mod in set(imp_h) - set(imp_b):
        if mod == "../../_lib/security.js":
            return "full", (), "functions/app/api/[[route]].js added security.js import", ()

    if set(dec_b) != set(dec_h) or "routeAppApi" not in dec_h:
        return "full", (), "functions/app/api/[[route]].js top-level declarations added/removed", ()

    extra_gates: set[tuple[str, str, str]] = {_PREFLIGHT_GATE, _BUILD_TICKET_GATE, _BOOT_GATE}
    changed_labels: list[str] = []
    added_demo_routes: set[str] = set()

    for nm, (sb, exp_b) in dec_b.items():
        sh, exp_h = dec_h[nm]
        if exp_b != exp_h:
            return "full", (), f"functions/app/api/[[route]].js export changed on {nm}", ()
        if _stmt_sig(sb) == _stmt_sig(sh):
            continue
        if _has_unsafe_dynamic_tokens(sh):
            return "full", (), f"functions/app/api/[[route]].js unsafe dynamic token in {nm}", ()
        if nm == "DEMO_EMPTY_GET_ROUTES":
            def _extract_set_lits(st: Sequence[tuple[str, str, int, int, int, bool]]) -> set[str] | None:
                # const DEMO_EMPTY_GET_ROUTES = new Set ( [ '...' , ... ] ) ;
                if len(st) < 9 or st[3][1] != "new" or st[4][1] != "Set" or st[5][1] != "(" or st[6][1] != "[":
                    return None
                vals: set[str] = set()
                for j, t in enumerate(st[7:], 7):
                    if t[1] == "]":
                        tail_vals = [x[1] for x in st[j + 1 :]]
                        return vals if tail_vals in ([")"], [")", ";"]) else None
                    if t[1] == ",":
                        continue
                    if t[0] == "STR":
                        u = _unquote_js_str(t[1])
                        if not u:
                            return None
                        vals.add(u)
                    else:
                        return None
                return None

            b_set = _extract_set_lits(sb)
            h_set = _extract_set_lits(sh)
            if b_set is None or h_set is None or not b_set.issubset(h_set):
                return "full", (), "functions/app/api/[[route]].js DEMO_EMPTY_GET_ROUTES removed/invalid literal", ()
            added_demo_routes = h_set - b_set
            if not added_demo_routes or not all(r in _ROUTE_API_SCOPED_GATES for r in added_demo_routes):
                return "full", (), "functions/app/api/[[route]].js DEMO_EMPTY_GET_ROUTES added unscoped route", ()
            for r in added_demo_routes:
                extra_gates.update(_ROUTE_API_SCOPED_GATES[r])
            extra_gates.add(("isabi-app", "build/verify_demo_gate.mjs", "node"))
            changed_labels.append("DEMO_EMPTY_GET_ROUTES")
            continue
        if nm == "handlePhoneSmartScanRoute":
            extra_gates.update(_ROUTE_API_SCOPED_GATES["/phone-scan"])
            extra_gates.add(("isabi", "build/verify_gemini_tier_routing.mjs", "node"))
            changed_labels.append("handlePhoneSmartScanRoute")
            continue
        if nm != "routeAppApi":
            return "full", (), f"functions/app/api/[[route]].js core symbol {nm} changed", ()

    # Inspect routeAppApi body if changed (or if DEMO_EMPTY_GET_ROUTES changed)
    rb, rh = dec_b["routeAppApi"][0], dec_h["routeAppApi"][0]
    if _stmt_sig(rb) != _stmt_sig(rh):
        ob = next((i for i, t in enumerate(rb) if t[1] == "{" and t[2] == 1 and t[3] == 0), -1)
        oh = next((i for i, t in enumerate(rh) if t[1] == "{" and t[2] == 1 and t[3] == 0), -1)
        if ob < 0 or oh < 0 or rb[-1][1] != "}" or rh[-1][1] != "}":
            return "full", (), "functions/app/api/[[route]].js routeAppApi body unparseable", ()
        if _stmt_sig(rb[:ob]) != _stmt_sig(rh[:oh]):
            return "full", (), "functions/app/api/[[route]].js routeAppApi signature changed", ()
        bs_list = _split_js_statements(rb[ob + 1 : -1], 1, 0)
        hs_list = _split_js_statements(rh[oh + 1 : -1], 1, 0)

        def _partition_route_body(stmts: list[list[tuple[str, str, int, int, int, bool]]]):
            auth_idx = -1
            core_pre: list[tuple[tuple[str, str], ...]] = []
            core_post: list[tuple[tuple[str, str], ...]] = []
            routes_pre: list[tuple[tuple[str, ...], list[tuple[str, str, int, int, int, bool]]]] = []
            routes_post: list[tuple[tuple[str, ...], list[tuple[str, str, int, int, int, bool]]]] = []
            wall_stmt = None
            for st in stmts:
                kind, keys = _classify_route_api_body_stmt(st)
                if kind == "auth_wall":
                    if auth_idx >= 0:
                        return None
                    auth_idx = len(core_pre)
                    wall_stmt = st
                elif kind == "scoped_route" and keys:
                    if auth_idx < 0:
                        routes_pre.append((keys, st))
                    else:
                        routes_post.append((keys, st))
                else:
                    if auth_idx < 0:
                        core_pre.append(_stmt_sig(st))
                    else:
                        core_post.append(_stmt_sig(st))
            if wall_stmt is None:
                return None
            return core_pre, core_post, wall_stmt, routes_pre, routes_post

        pb = _partition_route_body(bs_list)
        ph = _partition_route_body(hs_list)
        if pb is None or ph is None:
            return "full", (), "functions/app/api/[[route]].js missing unique if (!session) auth wall", ()
        b_cpre, b_cpost, b_wall, b_rpre, b_rpost = pb
        h_cpre, h_cpost, h_wall, h_rpre, h_rpost = ph
        if b_cpre != h_cpre or b_cpost != h_cpost:
            return "full", (), "functions/app/api/[[route]].js core spine/auth flow changed", ()
        ok_wall, wall_err = _classify_auth_wall_demo_diff(b_wall, h_wall, added_demo_routes)
        if not ok_wall:
            return "full", (), wall_err, ()

        b_pre_keys = [ks for ks, _ in b_rpre]
        h_pre_keys = [ks for ks, _ in h_rpre]
        # Pre-auth routes may never be added or reordered/removed relative to base
        if set(b_pre_keys) != set(h_pre_keys) or len(b_pre_keys) != len(h_pre_keys):
            return "full", (), "functions/app/api/[[route]].js pre-auth route structure changed", ()
        def _inner_session_info(st_r: list[tuple[str, str, int, int, int, bool]]) -> tuple[list[tuple[tuple[str, str], ...]], list[tuple[tuple[str, str], ...]]]:
            oi = next((i for i, t in enumerate(st_r) if t[1] == "{" and t[2] == 2 and t[3] == 0), -1)
            if oi < 0 or st_r[-1][1] != "}":
                return [_stmt_sig(st_r)], []
            children = _split_js_statements(st_r[oi + 1 : -1], 2, 0)
            guards: list[tuple[tuple[str, str], ...]] = []
            first_guard_idx = -1
            for ci, t_s in enumerate(children):
                if any(tk[0] == "ID" and tk[1] == "session" for tk in t_s) and any(tk[1] == "!" for tk in t_s):
                    if first_guard_idx < 0:
                        first_guard_idx = ci
                    guards.append(_stmt_sig(t_s))
            prefix = [_stmt_sig(c) for c in children[:first_guard_idx]] if first_guard_idx >= 0 else []
            return guards, prefix

        for (kb, sb_r), (kh, sh_r) in zip(b_rpre, h_rpre):
            if kb != kh:
                return "full", (), "functions/app/api/[[route]].js pre-auth route order changed", ()
            if _stmt_sig(sb_r) != _stmt_sig(sh_r):
                b_sess, b_pre = _inner_session_info(sb_r)
                h_sess, h_pre = _inner_session_info(sh_r)
                if any(sig not in h_sess for sig in b_sess) or (b_sess and b_pre != h_pre):
                    return "full", (), f"functions/app/api/[[route]].js session guard modified in pre-auth route {kh[0]}", ()
                for rk in kh:
                    extra_gates.update(_ROUTE_API_SCOPED_GATES[rk])
                    changed_labels.append(rk)

        # Post-auth routes: no existing route key may be deleted; changed or added routes map to gates
        b_post_map: dict[tuple[str, ...], list[tuple[tuple[str, str], ...]]] = {}
        for ks, st_r in b_rpost:
            b_post_map.setdefault(ks, []).append(_stmt_sig(st_r))
        h_post_map: dict[tuple[str, ...], list[list[tuple[str, str, int, int, int, bool]]]] = {}
        for ks, st_r in h_rpost:
            h_post_map.setdefault(ks, []).append(st_r)
        for ks, b_sigs in b_post_map.items():
            if ks not in h_post_map or len(h_post_map[ks]) < len(b_sigs):
                return "full", (), f"functions/app/api/[[route]].js deleted post-auth route {ks[0]}", ()
        for ks, h_list in h_post_map.items():
            b_sigs = b_post_map.get(ks, [])
            h_sigs = [_stmt_sig(x) for x in h_list]
            if h_sigs != b_sigs:
                for rk in ks:
                    extra_gates.update(_ROUTE_API_SCOPED_GATES[rk])
                    changed_labels.append(rk)
    elif added_demo_routes:
        # DEMO_EMPTY_GET_ROUTES changed without updating if (!session) or routeAppApi; still require valid non-empty diff
        pass

    if not changed_labels:
        return "full", (), "functions/app/api/[[route]].js changed without scoped route symbol delta", ()

    uniq_labels = tuple(dict.fromkeys(changed_labels))
    why = f"functions/app/api/[[route]].js route(s): {', '.join(uniq_labels[:3])}" + (f" (+{len(uniq_labels) - 3})" if len(uniq_labels) > 3 else "")
    return "scoped", tuple(sorted(extra_gates)), why, uniq_labels


def _classify_js_decl_module(
    base_b: bytes | None,
    head_b: bytes | None,
    *,
    label: str,
    iife_wrapped: bool,
    rules: Sequence[tuple],
    core_deny_re: re.Pattern[str] | None = None,
    core_deny_set: frozenset[str] = frozenset(),
    allow_window_assign: bool = False,
    known_import_mods: frozenset[str] | None = None,
) -> tuple[str, tuple[tuple[str, str, str], ...], str, tuple[str, ...]]:
    """Shared fail-closed AST symbol-boundary classifier for `d1_store.js` and `js/app.js`."""
    if base_b is None or head_b is None:
        return "full", (), f"{label} added or deleted", ()
    try:
        tb = base_b.replace(b"\r\n", b"\n").decode("utf-8")
        th = head_b.replace(b"\r\n", b"\n").decode("utf-8")
    except UnicodeDecodeError:
        return "full", (), f"{label} non-UTF-8", ()

    toks_b = _tokens_cached(tb)
    toks_h = _tokens_cached(th)
    if toks_b is None or toks_h is None:
        return "full", (), f"{label} JS AST parse failed", ()
    if [(t[0], t[1]) for t in toks_b] == [(t[0], t[1]) for t in toks_h]:
        return "scoped", (_PREFLIGHT_GATE,), f"{label} comment/whitespace only", ("comment_only",)

    if iife_wrapped:
        def _unwrap_iife(toks: list[tuple[str, str, int, int, int, bool]]):
            if len(toks) < 9 or [t[1] for t in toks[:5]] != ["(", "function", "(", ")", "{"]:
                return None
            if toks[-1][1] == ";":
                if len(toks) < 10 or [t[1] for t in toks[-5:-1]] != ["}", ")", "(", ")"]:
                    return None
                return toks[5:-5]
            if [t[1] for t in toks[-4:]] != ["}", ")", "(", ")"]:
                return None
            return toks[5:-4]

        ub = _unwrap_iife(toks_b)
        uh = _unwrap_iife(toks_h)
        if ub is None or uh is None:
            return "full", (), f"{label} missing outer IIFE wrapper", ()
        t_brace, t_paren = 1, 1
        stmts_b = _split_js_statements(ub, t_brace, t_paren)
        stmts_h = _split_js_statements(uh, t_brace, t_paren)
    else:
        t_brace, t_paren = 0, 0
        stmts_b = _split_js_statements(toks_b, t_brace, t_paren)
        stmts_h = _split_js_statements(toks_h, t_brace, t_paren)

    def _index(stmts: list[list[tuple[str, str, int, int, int, bool]]]):
        imports: dict[str, tuple[str, ...]] = {}
        decls: dict[str, list[tuple[tuple[tuple[str, str], ...], list[tuple[str, str, int, int, int, bool]], bool]]] = {}
        others: list[tuple[tuple[str, str], ...]] = []
        for s in stmts:
            k, nm, exp = _classify_decl_stmt(s, t_brace, t_paren, allow_window_assign=allow_window_assign)
            if k == "import":
                parsed = _parse_simple_import_stmt(s)
                if parsed is None or (known_import_mods is not None and parsed[0] not in known_import_mods):
                    return None
                mod, names = parsed
                imports[mod] = (imports[mod] + names) if mod in imports else names
            elif k == "decl" and nm:
                decls.setdefault(nm, []).append((_stmt_sig(s), s, exp))
            else:
                others.append(_stmt_sig(s))
        return imports, decls, others

    ib = _index(stmts_b)
    ih = _index(stmts_h)
    if ib is None or ih is None:
        return "full", (), f"{label} unrecognized import/statement structure", ()
    imp_b, dec_b, oth_b = ib
    imp_h, dec_h, oth_h = ih

    if oth_b != oth_h:
        return "full", (), f"{label} top-level init/other statements changed", ()
    for mod, names in imp_b.items():
        if mod not in imp_h or not set(names).issubset(set(imp_h[mod])):
            return "full", (), f"{label} removed/changed import from {mod}", ()
    if set(imp_h) - set(imp_b):
        return "full", (), f"{label} added new module import", ()

    for nm in dec_b:
        if nm not in dec_h:
            return "full", (), f"{label} deleted declaration {nm}", ()

    changed: list[tuple[str, list[tuple[str, str, int, int, int, bool]]]] = []
    for nm, h_entries in dec_h.items():
        b_entries = dec_b.get(nm)
        if b_entries is None:
            if len(h_entries) != 1:
                return "full", (), f"{label} added duplicate declaration {nm}", ()
            changed.append((nm, h_entries[0][1]))
            continue
        b_sigs = [(sig, exp) for sig, _st, exp in b_entries]
        h_sigs = [(sig, exp) for sig, _st, exp in h_entries]
        if b_sigs == h_sigs:
            continue
        if len(b_entries) != 1 or len(h_entries) != 1:
            return "full", (), f"{label} modified duplicate declaration {nm}", ()
        if b_entries[0][2] and not h_entries[0][2]:
            return "full", (), f"{label} dropped export on {nm}", ()
        changed.append((nm, h_entries[0][1]))

    if not changed:
        return "full", (), f"{label} changed without scoped symbol delta", ()

    matched_gates: set[tuple[str, str, str]] = set()
    domains: list[str] = []
    sym_names: list[str] = []
    for nm, stmt_toks in changed:
        if nm in core_deny_set or (core_deny_re is not None and core_deny_re.match(nm)):
            return "full", (), f"{label} core symbol {nm} changed", ()
        hit = None
        for rule in rules:
            dom, pat, r_gates = rule[0], rule[1], rule[2]
            if pat.match(nm):
                allowed_win = frozenset(rule[3]) if len(rule) > 3 and rule[3] else frozenset()
                hit = (dom, r_gates, allowed_win)
                break
        if hit is None:
            return "full", (), f"{label} unmapped symbol {nm} requires full suite", ()
        if _has_unsafe_dynamic_tokens(stmt_toks, allowed_window_names=hit[2]):
            return "full", (), f"{label} unsafe dynamic token in {nm}", ()
        matched_gates.update(hit[1])
        domains.append(hit[0])
        sym_names.append(nm)

    uniq_doms = tuple(dict.fromkeys(domains))
    why = f"{label} {len(sym_names)} symbol(s) [{', '.join(uniq_doms)}]"
    return "scoped", tuple(sorted(matched_gates)), why, tuple(sym_names)


def _classify_d1_store_symbols(
    base_b: bytes | None,
    head_b: bytes | None,
) -> tuple[str, tuple[tuple[str, str, str], ...], str, tuple[str, ...]]:
    """Classify `functions/_lib/d1_store.js` via MIN_SYNC_SHELL_VER fast path or AST symbol boundaries."""
    kind_ms, why_ms = _classify_min_shell_only(base_b, head_b, _RE_D1_MIN_SHELL, "functions/_lib/d1_store.js")
    if kind_ms == "scoped":
        return "scoped", _MIN_SHELL_GATES, why_ms, ("MIN_SYNC_SHELL_VER",)
    tier, extra, why, syms = _classify_js_decl_module(
        base_b,
        head_b,
        label="functions/_lib/d1_store.js",
        iife_wrapped=False,
        rules=_D1_SYMBOL_RULES,
        core_deny_set=_D1_CORE_DENY_SYMBOLS,
        allow_window_assign=False,
        known_import_mods=frozenset({
            "./security.js",
            "./row_sync.js",
            "./row_store.js",
            "./legacy_ids.js",
            "./deployed_shell.js",
            "./approval_push.js",
            "./webauthn.js",
            "./totp.js",
            "./gemini.js",
            "./web_push.js",
            "./save_log.js",
            "./google_maps.js",
        }),
    )
    if tier == "scoped":
        extra = tuple(sorted(set(extra) | {_PREFLIGHT_GATE, _BUILD_TICKET_GATE, _BOOT_GATE}))
    return tier, extra, why, syms


def _classify_app_js_symbols(
    base_b: bytes | None,
    head_b: bytes | None,
) -> tuple[str, tuple[tuple[str, str, str], ...], str, tuple[str, ...]]:
    """Classify `isabi-app/js/app.js` via AST symbol-boundary diff inside the outer IIFE."""
    return _classify_js_decl_module(
        base_b,
        head_b,
        label="js/app.js",
        iife_wrapped=True,
        rules=_APP_SYMBOL_RULES,
        core_deny_re=_APP_CORE_DENY_RE,
        allow_window_assign=True,
        known_import_mods=None,
    )


def fast_track_enabled() -> bool:
    raw = (os.environ.get(FAST_TRACK_ENV) or "").strip().lower()
    return raw not in ("off", "0", "false", "no")


def restamp_bytes(data: bytes, ver: str = "0.0.0") -> bytes:
    """Normalize SHELL_CACHE, __MFG_SHELL_VER, and ?v=X.Y.Z stamps while keeping all other bytes untouched."""
    v = ver.encode("ascii")
    out = _RE_CACHE.sub(lambda m: m.group(1) + v, data)
    out = _RE_HTML_VER.sub(lambda m: m.group(1) + v + m.group(2), out)
    return _RE_QUERY.sub(lambda m: m.group(1) + v, out)


def _canonical_entry_gate_pairs(entry_gates: Sequence[str]) -> set[tuple[str, str]]:
    pairs: set[tuple[str, str]] = set()
    for g in entry_gates or ():
        where, sep, cmd = str(g or "").partition(":")
        wl = where.strip().lower()
        if not sep or wl not in ("isabi-app", "mfg-web", "isabi"):
            continue
        repo_k = "isabi" if wl == "isabi" else "isabi-app"
        try:
            argv = shlex.split(cmd.strip().replace("\\", "/"))
        except ValueError:
            continue
        if len(argv) >= 2 and argv[0] in ("node", "python", "python3", "py"):
            pairs.add((repo_k, argv[1].removeprefix("./")))
    return pairs


def parse_release_gates_from_sync_src(src_text: str) -> set[tuple[str, str, str]]:
    """Parse RELEASE_GATES (repo, rel, interp) tuples from sync_app.py AST."""
    try:
        tree = ast.parse(src_text)
    except SyntaxError:
        return set()
    out: set[tuple[str, str, str]] = set()
    for node in tree.body:
        if isinstance(node, ast.Assign) and any(isinstance(t, ast.Name) and t.id == "RELEASE_GATES" for t in node.targets):
            val = node.value
        elif isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name) and node.target.id == "RELEASE_GATES":
            val = node.value
        else:
            continue
        if not isinstance(val, (ast.List, ast.Tuple)):
            continue
        for elt in val.elts:
            if isinstance(elt, ast.Tuple) and len(elt.elts) == 3:
                items = [e.value if isinstance(e, ast.Constant) and isinstance(e.value, str) else None for e in elt.elts]
                if all(isinstance(x, str) for x in items):
                    out.add((items[0], items[1], items[2]))  # type: ignore[arg-type]
    return out


def _classify_index_html(base_b: bytes | None, head_b: bytes | None) -> tuple[str, tuple[tuple[str, str, str], ...], str]:
    """Return ('stamp' | 'scoped' | 'full', extra_gates, reason) for index.html."""
    if base_b is None or head_b is None:
        return "full", (), "index.html added or deleted"
    nb = restamp_bytes(base_b).replace(b"\r\n", b"\n")
    nh = restamp_bytes(head_b).replace(b"\r\n", b"\n")
    if nb == nh:
        return "stamp", (), "stamp-only index.html"
    try:
        tb = nb.decode("utf-8")
        th = nh.decode("utf-8")
    except UnicodeDecodeError:
        return "full", (), "index.html non-UTF-8"

    if _RE_STRUCTURAL_OPEN_TAG.findall(tb) != _RE_STRUCTURAL_OPEN_TAG.findall(th):
        return "full", (), "index.html structural tag open sequence changed"
    if _RE_SCRIPT_BLOCK.findall(tb) != _RE_SCRIPT_BLOCK.findall(th):
        return "full", (), "index.html <script> tag or inline script changed"
    if _RE_STYLE_BLOCK.findall(tb) != _RE_STYLE_BLOCK.findall(th):
        return "full", (), "index.html <style> block changed"
    hb = _RE_HEAD_BLOCK.search(tb)
    hh = _RE_HEAD_BLOCK.search(th)
    if (hb is None) != (hh is None) or (hb is not None and hh is not None and hb.group(0) != hh.group(0)):
        return "full", (), "index.html <head> changed"

    def _markup_only(t: str) -> str:
        return _RE_STYLE_BLOCK.sub("", _RE_SCRIPT_BLOCK.sub("", t))

    mb, mh = _markup_only(tb), _markup_only(th)
    if _RE_META_LINK_IFRAME.findall(mb) != _RE_META_LINK_IFRAME.findall(mh):
        return "full", (), "index.html structural link/meta/style/iframe tag changed"
    if _RE_INLINE_HANDLER.findall(mb) != _RE_INLINE_HANDLER.findall(mh):
        return "full", (), "index.html inline event handler changed"

    ids_b = [a or b for a, b in _RE_DOM_ID.findall(mb)]
    ids_h = [a or b for a, b in _RE_DOM_ID.findall(mh)]
    if len(ids_h) != len(set(ids_h)):
        return "full", (), "index.html introduced duplicate DOM id"
    missing_ids = set(ids_b) - set(ids_h)
    if missing_ids:
        return "full", (), f"index.html removed DOM id(s): {', '.join(sorted(missing_ids)[:3])}"

    svg_stripped_b = _RE_SVG_BLOCK.sub("<svg/>", tb)
    svg_stripped_h = _RE_SVG_BLOCK.sub("<svg/>", th)
    if svg_stripped_b == svg_stripped_h:
        gates: list[tuple[str, str, str]] = []
        diff_lines = list(difflib.unified_diff(tb.splitlines(), th.splitlines(), n=5))
        diff_ctx = "\n".join(diff_lines).lower()
        if "authtotp" in diff_ctx or "totp" in diff_ctx:
            gates.append(("isabi-app", "build/verify_totp_e2e.mjs", "node"))
        if "passkey" in diff_ctx:
            gates.append(("isabi-app", "build/verify_passkeys_e2e.mjs", "node"))
        return "scoped", tuple(gates), "pure SVG glyph edit in index.html"

    return (
        "scoped",
        (
            ("isabi-app", "build/verify_page_proportions.mjs", "node"),
            ("isabi-app", "build/verify_form_craft.mjs", "node"),
        ),
        "non-script HTML markup/copy edit in index.html (IDs, head, and scripts intact)",
    )


# -------------------------------------------------------------------------- i18n engine: added translation rules only
# build/i18n_engine.js (compiled by build_i18n.py into js/i18n.js, outside the DICT block) is code, so any change to it
# took the full path: v19.6.552 went full for a 3-line rule, and 35 of 300 batch commits touched the file (owner
# 2026-12-08, "translation-only edits take the fast path"). Most such edits add rules of one shape:
#     m = trimmed.match(/^Min\s+([\d.,]+%):\s*(\$[\d.,]+)$/);
#     if (m) return lang === 'ar' ? `الحد الأدنى ${m[1]}: ${m[2]}` : `Min. ${m[1]} : ${m[2]}`;
# A diff is scoped only when it adds whole rules of exactly that shape and nothing else:
#   - every line of the old file is still there, in order; the token stream without the new lines is the old one;
#   - the new lines are whole rule pairs (a comment or blank line may sit between them): `X = Y.match(/re/flags)`
#     with flags among i, m, s, u, then `if (X) return L === 'ar' ? <literal> : <literal>;`, where a literal is a
#     string or a template whose every ${...} is X[N];
#   - they sit right after the end of a statement, and the statement right after them is another whole rule of the
#     same shape at the same depth. X is written again before anything can read it, so a new rule can only answer
#     earlier for the strings its own pattern matches (it cannot change what an existing rule sees), and its function
#     is one that answers with a string there (evalCore's rules answer { out, ok } instead: never next to those).
# Anything else in the file (a rule with code in it, an edit of an old line, a helper) keeps the full path.
_I18N_ENGINE_REL = "build/i18n_engine.js"
_I18N_ENGINE_WRAP = "(function () {\n"   # the engine is the inside of js/i18n.js's IIFE: build_i18n.py's HEADER opens it
_I18N_TEMPLATES_GATE = ("isabi-app", "build/verify_i18n_templates.mjs", "node")
_RULE_RX_FLAGS = frozenset("imsu")
_JS_RESERVED = frozenset({
    "await", "break", "case", "catch", "class", "const", "continue", "debugger", "default", "delete", "do", "else",
    "enum", "export", "extends", "false", "finally", "for", "function", "if", "import", "in", "instanceof", "let", "new",
    "null", "return", "static", "super", "switch", "this", "throw", "true", "try", "typeof", "undefined", "var", "void",
    "while", "with", "yield", "arguments", "eval",
})


def _js_token_offsets(src_text: str, tokens: Sequence[tuple[str, str, int, int, int, bool]]) -> list[int] | None:
    """Where each token of `_tokenize_js_ast(src_text)` starts: between two tokens there is only whitespace and comments."""
    pos, n = 0, len(src_text)
    out: list[int] = []
    for tok in tokens:
        val = tok[1]
        while True:
            while pos < n and src_text[pos].isspace():
                pos += 1
            if src_text.startswith("//", pos):
                nl = src_text.find("\n", pos)
                pos = n if nl < 0 else nl
            elif src_text.startswith("/*", pos):
                end = src_text.find("*/", pos + 2)
                if end < 0:
                    return None
                pos = end + 2
            else:
                break
        if not val or not src_text.startswith(val, pos):
            return None
        out.append(pos)
        pos += len(val)
    return out


def _rule_literal_end(toks: Sequence[tuple[str, str, int, int, int, bool]], i: int, var: str) -> int | None:
    """Index after the literal at toks[i]: a string, a plain template, or a template whose every ${...} is var[N]."""
    if i >= len(toks):
        return None
    kind = toks[i][0]
    if kind in ("STR", "TPL"):
        return i + 1
    if kind != "TPL_HEAD":
        return None
    j = i + 1
    while j + 4 < len(toks):
        ident, lb, num, rb, closer = toks[j:j + 5]
        if not (ident[0] == "ID" and ident[1] == var and lb[0] == "[" and num[0] == "NUM" and num[1].isdigit() and rb[0] == "]"):
            return None
        if closer[0] == "TPL_TAIL":
            return j + 5
        if closer[0] != "TPL_MID":
            return None
        j += 5
    return None


def _rule_assign_at(toks: Sequence[tuple[str, str, int, int, int, bool]], i: int) -> tuple[str, int] | None:
    """`X = Y.match(/re/flags);` at toks[i]: (X, index after it)."""
    a = toks[i:i + 9]
    if len(a) != 9 or [t[0] for t in a] != ["ID", "=", "ID", ".", "PROP", "(", "RX", ")", ";"] or a[4][1] != "match":
        return None
    x, y, rx = a[0][1], a[2][1], a[6][1]
    if x in _JS_RESERVED or y in _JS_RESERVED or x == y:
        return None
    if not set(rx[rx.rfind("/") + 1:]) <= _RULE_RX_FLAGS:
        return None
    return x, i + 9


def _rule_pair_at(toks: Sequence[tuple[str, str, int, int, int, bool]], i: int) -> tuple[str, int] | None:
    """One whole translation rule at toks[i] (`X = Y.match(/re/);` then `if (X) return L === 'ar' ? lit : lit;`):
    (X, index after it)."""
    got = _rule_assign_at(toks, i)
    if got is None:
        return None
    var, i = got
    n = len(toks)
    head = toks[i:i + 9]
    if len(head) != 9 or [(t[0], t[1]) for t in head[:5]] != [("ID", "if"), ("(", "("), ("ID", var), (")", ")"), ("ID", "return")]:
        return None
    if not (head[5][0] == "ID" and head[5][1] not in _JS_RESERVED and head[6][0] == "===" and head[7][0] == "STR"
            and head[7][1] in ("'ar'", '"ar"', "'fr'", '"fr"') and head[8][0] == "?"):
        return None
    j = _rule_literal_end(toks, i + 9, var)
    if j is None or j >= n or toks[j][0] != ":":
        return None
    j = _rule_literal_end(toks, j + 1, var)
    if j is None or j >= n or toks[j][0] != ";":
        return None
    return var, j + 1


def _parse_rule_pairs(toks: Sequence[tuple[str, str, int, int, int, bool]]) -> tuple[str, int, set[str]] | None:
    """(match variable, number of rules, the text variables they read) when `toks` is one or more whole translation
    rules, else None."""
    i, n, var, rules = 0, len(toks), "", 0
    texts: set[str] = set()
    while i < n:
        got = _rule_pair_at(toks, i)
        if got is None or (var and got[0] != var):
            return None
        texts.add(toks[i + 2][1])
        var, i = got
        rules += 1
    return (var, rules, texts) if rules else None


def _classify_i18n_engine_rules(base_text: str, head_text: str, label: str, *, wrap: str = "") -> tuple[str, str]:
    """'scoped' when `head_text` is `base_text` with whole translation rules added (see above), 'stamp' when equal,
    else 'full'. `wrap` goes in front of both before they are read as JavaScript (the engine is an IIFE's inside)."""
    if base_text == head_text:
        return "stamp", f"{label} unchanged"
    b_lines, h_lines = base_text.split("\n"), head_text.split("\n")
    runs: list[list[int]] = []       # [first, end) head lines that are new
    i = 0
    for j, line in enumerate(h_lines):
        if i < len(b_lines) and line == b_lines[i]:
            i += 1
            continue
        if runs and runs[-1][1] == j:
            runs[-1][1] = j + 1
        else:
            runs.append([j, j + 1])
    if i != len(b_lines):
        return "full", f"{label}: an existing line was changed or removed"
    bt = _tokenize_js_ast(wrap + base_text)
    ht = _tokenize_js_ast(wrap + head_text)
    if bt is None or ht is None:
        return "full", f"{label} does not read as JavaScript"
    offs = _js_token_offsets(wrap + head_text, ht)
    if offs is None:
        return "full", f"{label}: token positions unreadable"
    starts = [0]
    for line in h_lines:
        starts.append(starts[-1] + len(line) + 1)
    spans = [(len(wrap) + starts[s], len(wrap) + starts[e]) for s, e in runs]
    run_toks: list[list[int]] = [[] for _ in runs]
    kept: list[tuple[str, str]] = []
    r = 0
    for idx, off in enumerate(offs):
        while r < len(spans) and off >= spans[r][1]:
            r += 1
        if r < len(spans) and spans[r][0] <= off:
            run_toks[r].append(idx)
        else:
            kept.append((ht[idx][0], ht[idx][1]))
    if kept != [(t[0], t[1]) for t in bt]:
        return "full", f"{label}: the change is more than added translation rules"
    rules = 0
    for idxs in run_toks:
        if not idxs:
            continue    # comments and blank lines only
        first, last = idxs[0], idxs[-1]
        parsed = _parse_rule_pairs([ht[k] for k in idxs])
        if parsed is None:
            return "full", (f"{label}: added lines that are not whole translation rules "
                            "(m = text.match(/.../); if (m) return lang === 'ar' ? `...` : `...`;)")
        var, n_rules, texts = parsed
        depth = tuple(ht[first][2:5])
        prev = ht[first - 1] if first > 0 else None
        if prev is None or prev[0] not in (";", "{", "}") or tuple(prev[2:5]) != depth:
            return "full", f"{label}: an added rule does not start after the end of a statement"
        # The next statement must be a whole rule of the same shape: its `X = ...match` means nothing reads X before
        # it is written again, and its `return lang === 'ar' ? '...' : '...'` means this function answers with a
        # string here. (In evalCore the rules answer { out, ok }: a string answer there would render "undefined";
        # red-team 2026-12-08.)
        nxt = _rule_pair_at(ht, last + 1)
        if nxt is None or nxt[0] != var or tuple(ht[last + 1][2:5]) != depth:
            return "full", (f"{label}: the statement after an added rule is not another rule of the same shape "
                            f"({var} = ....match(...); if ({var}) return lang === 'ar' ? '...' : '...';): the new rule "
                            "could change what the code after it sees, or answer in a shape its function does not")
        if texts != {ht[last + 3][1]}:
            # The new rules read the text the rule after them reads: a misspelt name would throw for every string.
            return "full", f"{label}: an added rule reads {', '.join(sorted(texts))}, the rule after it {ht[last + 3][1]}"
        rules += n_rules
    if not rules:
        return "scoped", f"{label}: comments or blank lines only"
    return "scoped", f"{label} adds {rules} translation rule(s) only"


def _i18n_js_engine_text(txt: str) -> str | None:
    """js/i18n.js with its DICT block emptied (still JavaScript): the engine part build_i18n.py compiled in."""
    i0 = txt.find(_I18N_DICT_START)
    i1 = txt.find(_I18N_DICT_END, i0 + len(_I18N_DICT_START)) if i0 >= 0 else -1
    if i0 < 0 or i1 < 0:
        return None
    return txt[:i0] + "  const DICT = {};\n\n" + txt[i1 + len(_I18N_DICT_END):]


def _classify_i18n_js(base_b: bytes | None, head_b: bytes | None) -> tuple[str, str]:
    if base_b is None or head_b is None:
        return "full", "js/i18n.js added or deleted"
    try:
        tb = base_b.replace(b"\r\n", b"\n").decode("utf-8")
        th = head_b.replace(b"\r\n", b"\n").decode("utf-8")
    except UnicodeDecodeError:
        return "full", "js/i18n.js non-UTF-8"

    def _split(txt: str) -> tuple[str, dict, dict] | None:
        i0 = txt.find(_I18N_DICT_START)
        i1 = txt.find(_I18N_DICT_END, i0 + len(_I18N_DICT_START)) if i0 >= 0 else -1
        if i0 < 0 or i1 < 0:
            return None
        ar_start = i0 + len(_I18N_DICT_START)
        i_fr = txt.find(_I18N_DICT_FR_SEP, ar_start)
        if i_fr < 0 or i_fr >= i1:
            return None
        ar_raw = txt[ar_start : i_fr + len("\n    }")]
        fr_raw = txt[i_fr + len(_I18N_DICT_FR_SEP) : i1]
        try:
            d_ar = json.loads(ar_raw)
            d_fr = json.loads(fr_raw)
        except ValueError:
            return None
        if not isinstance(d_ar, dict) or not isinstance(d_fr, dict):
            return None
        return txt[:i0] + txt[i1:], d_ar, d_fr

    sb = _split(tb)
    sh = _split(th)
    if sb is None or sh is None:
        return "full", "js/i18n.js DICT block unparseable"
    if sb[0] != sh[0]:
        # The engine part changed: scoped only for added translation rules (the compiled build/i18n_engine.js).
        eb, eh = _i18n_js_engine_text(tb), _i18n_js_engine_text(th)
        kind, why = ("full", "") if (eb is None or eh is None) else _classify_i18n_engine_rules(eb, eh, "js/i18n.js engine")
        if kind != "scoped":
            return "full", "js/i18n.js runtime engine code outside DICT changed" + (f" ({why})" if why else "")
        dict_part = "" if (sb[1] == sh[1] and sb[2] == sh[2]) else "DICT translations and "
        return "scoped", f"js/i18n.js compiled {dict_part}engine translation rules only"
    if sb[1] == sh[1] and sb[2] == sh[2]:
        return "stamp", "js/i18n.js unchanged"
    return "scoped", "js/i18n.js compiled DICT translations only"


def _classify_min_shell_only(base_b: bytes | None, head_b: bytes | None, pat: re.Pattern[str], label: str) -> tuple[str, str]:
    if base_b is None or head_b is None:
        return "full", f"{label} added or deleted"
    try:
        tb = base_b.replace(b"\r\n", b"\n").decode("utf-8")
        th = head_b.replace(b"\r\n", b"\n").decode("utf-8")
    except UnicodeDecodeError:
        return "full", f"{label} non-UTF-8"
    mb = pat.findall(tb)
    mh = pat.findall(th)
    if len(mb) != 1 or len(mh) != 1:
        return "full", f"{label} missing single MIN_SYNC_SHELL_VER definition"
    nb = pat.sub(r"\g<1>0.0.0\g<3>", tb)
    nh = pat.sub(r"\g<1>0.0.0\g<3>", th)
    if nb == nh:
        return "scoped", f"{label} MIN_SYNC_SHELL_VER bump only"
    return "full", f"{label} runtime code changed beyond MIN_SYNC_SHELL_VER"


def _classify_sync_app_gates_only(
    base_b: bytes | None,
    head_b: bytes | None,
    *,
    known_release_gates: set[tuple[str, str, str]],
) -> tuple[str, tuple[tuple[str, str, str], ...], str]:
    if base_b is None or head_b is None:
        return "full", (), "build/sync_app.py added or deleted"
    try:
        tb = base_b.replace(b"\r\n", b"\n").decode("utf-8")
        th = head_b.replace(b"\r\n", b"\n").decode("utf-8")
    except UnicodeDecodeError:
        return "full", (), "build/sync_app.py non-UTF-8"

    def _extract(src: str) -> tuple[str, list[tuple[str, str, str]]] | None:
        try:
            tree = ast.parse(src)
        except SyntaxError:
            return None
        lines = src.splitlines(keepends=True)
        offsets: list[int] = [0]
        for ln in lines:
            offsets.append(offsets[-1] + len(ln.encode("utf-8")))
        src_b = src.encode("utf-8")
        spans: list[tuple[int, int]] = []
        items: list[tuple[str, str, str]] | None = None
        for node in tree.body:
            if isinstance(node, ast.Assign) and any(isinstance(t, ast.Name) and t.id == "RELEASE_GATES" for t in node.targets):
                val = node.value
            elif isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name) and node.target.id == "RELEASE_GATES":
                val = node.value
            else:
                continue
            if items is not None or not isinstance(val, (ast.List, ast.Tuple)):
                return None
            parsed: list[tuple[str, str, str]] = []
            for elt in val.elts:
                if not (isinstance(elt, ast.Tuple) and len(elt.elts) == 3):
                    return None
                strs = [e.value if isinstance(e, ast.Constant) and isinstance(e.value, str) else None for e in elt.elts]
                if not all(isinstance(x, str) for x in strs):
                    return None
                parsed.append((strs[0], strs[1], strs[2]))  # type: ignore[arg-type]
            items = parsed
            s_byte = offsets[node.lineno - 1] + node.col_offset
            e_byte = offsets[(node.end_lineno or node.lineno) - 1] + (node.end_col_offset or node.col_offset)
            spans.append((s_byte, e_byte))
        if items is None or len(spans) != 1:
            return None
        s0, e0 = spans[0]
        masked = (src_b[:s0] + b"RELEASE_GATES = []" + src_b[e0:]).decode("utf-8", errors="replace")
        return masked, items

    eb = _extract(tb)
    eh = _extract(th)
    if eb is None or eh is None:
        return "full", (), "build/sync_app.py RELEASE_GATES AST unparseable"
    if eb[0] != eh[0]:
        return "full", (), "build/sync_app.py changed outside RELEASE_GATES"
    removed = set(eb[1]) - set(eh[1])
    if removed:
        return "full", (), f"build/sync_app.py removed gate(s) from RELEASE_GATES: {sorted(removed)[0]}"
    added = [g for g in eh[1] if g not in set(eb[1])]
    for repo_k, rel_k, interp_k in added:
        if repo_k not in ("isabi", "isabi-app") or interp_k not in ("python", "node"):
            return "full", (), f"build/sync_app.py added invalid gate spec {(repo_k, rel_k, interp_k)}"
        if not _RE_VERIFY_GATE_PATH.match(rel_k) or rel_k in _DISALLOWED_VERIFY_GATES:
            return "full", (), f"build/sync_app.py added disallowed/core gate {rel_k}"
        known_release_gates.add((repo_k, rel_k, interp_k))
    return "scoped", tuple(added), "build/sync_app.py additive RELEASE_GATES registration only"


def _classify_verify_script(
    repo_k: str,
    status: str,
    rel: str,
    *,
    entry_gate_pairs: set[tuple[str, str]],
    known_release_gates: set[tuple[str, str, str]],
) -> tuple[bool, tuple[tuple[str, str, str], ...], str]:
    if status == "D":
        return False, (), f"deleted gate {repo_k}/{rel}"
    if rel in _DISALLOWED_VERIFY_GATES:
        return False, (), f"core suite {repo_k}/{rel} changed"
    interp = "python" if rel.endswith(".py") else "node"
    spec = (repo_k, rel, interp)
    if spec in known_release_gates:
        return True, (spec,), f"registered release gate {repo_k}/{rel}"
    if (repo_k, rel) in entry_gate_pairs:
        return True, (), f"branch gate {repo_k}/{rel}"
    return False, (), f"unregistered gate {repo_k}/{rel} not named in --gate"


# ------------------------------------------------------------------------------- Release Lanes Phase 1: footprint
# A footprint says where a change can show and what kind of change it is (plan 4.1 / 4.2):
#   kind        cosmetic | local | propagation | shared  (owner-facing: Cosmetic, One industry, Cross-industry
#               visual, Shared core). shared is today's full path; nothing narrower is ever proven by default.
#   industries  the industries any part of the change can reach (mfg hsp trd re hld ins), or "all"
#   views       the view ids it can reach, or "all"
#   localIndustry  for kind local: the one industry whose logic changed; every other part of a local change stays
#               inside that industry (a translation reaches every industry, so logic plus translations is shared)
#   gates       gate files the change adds or edits (they run whatever the kind)
#   units       one entry per file or js/app.js declaration, so Phase 3 can take the union of their gate sets
# Per unit: cosmetic = CSS whose classes one industry writes, SVG, translation strings, a js/app.js declaration with
# a markup-only diff (plan 4.2) owned by one industry; propagation = the same over several industries (a shared
# helper's markup, shared CSS, index.html markup); local = any other edit of a declaration one industry owns
# (app_symbol_owners.py; the name-prefix rules must agree, and its value must not be computed at start-up);
# shared = everything else. Gate files a release runs anyway and stamp-only files are neutral. The combined kind
# is the highest of shared > local > propagation > cosmetic; two local industries, or one industry's logic beside
# a part that reaches other industries, are shared (red-team 2026-12-08).
FOOTPRINT_KINDS = ("cosmetic", "local", "propagation", "shared")
_KIND_RANK = {"neutral": -1, "cosmetic": 0, "propagation": 1, "local": 2, "shared": 3}
_FP_ALL = "all"
_RE_CSS_PATH = re.compile(r"^css/[A-Za-z0-9_./-]+\.css$")
_RE_SVG_PATH = re.compile(r"^(?:css/brand/|img/|icons?/)?[A-Za-z0-9_./-]+\.svg$")
_RE_GATE_DATA_PATH = re.compile(r"^build/[A-Za-z0-9_]+_(?:known|allow)\.json$")


# Release Lanes Phase 5 (owner D4, 2026-12-10: tiers go on one at a time). ISABI_TIERS is `off`, `shadow`, `on` (all
# three narrow tiers) or the list of narrow tiers that are live, e.g. `cosmetic` or `on:cosmetic,propagation`. A narrow
# tier left out of the list stays in shadow: its batches run every check and log what the tier would have run.
# TIERS_DEFAULT is the setting with ISABI_TIERS unset. It changes only on the owner's yes for a tier
# (`python build/tier_shadow_report.py` says which tiers are ready), and verify_release_tiers.py pins it.
TIERS_DEFAULT = "shadow"
NARROW_TIERS = ("cosmetic", "local", "propagation")
_TIER_WORDS = {
    "cosmetic": "cosmetic", "t0": "cosmetic",
    "local": "local", "one-industry": "local", "one_industry": "local", "oneindustry": "local", "t1": "local",
    "propagation": "propagation", "cross-industry": "propagation", "cross_industry": "propagation",
    "cross-industry-visual": "propagation", "crossindustry": "propagation", "t2": "propagation",
    "shared": "", "shared-core": "", "t3": "",   # Shared core always runs everything: naming it turns nothing on
}


def parse_tiers_setting(raw: str | None) -> tuple[str, frozenset[str]]:
    """`(mode, live)` for one ISABI_TIERS value: mode `off` | `shadow` | `on`, `live` the narrow tiers whose plans
    route (empty unless mode is `on`). An unknown word anywhere in a list fails closed to shadow with nothing live."""
    s = (raw or "").strip().lower()
    if s in ("off", "0", "false", "no"):
        return "off", frozenset()
    if s in ("on", "1", "true", "yes"):
        return "on", frozenset(NARROW_TIERS)
    if s in ("", "shadow"):
        return "shadow", frozenset()
    if s.startswith("on:"):   # `on:cosmetic,propagation` reads as the bare list
        s = s[3:]
    live: set[str] = set()
    for word in re.split(r"[\s,;+|]+", s):
        if not word:
            continue
        if word not in _TIER_WORDS:
            return "shadow", frozenset()
        if _TIER_WORDS[word]:
            live.add(_TIER_WORDS[word])
    return ("on", frozenset(live)) if live else ("shadow", frozenset())


def tiers_setting() -> tuple[str, frozenset[str]]:
    """The setting in force: ISABI_TIERS when set, TIERS_DEFAULT otherwise."""
    raw = os.environ.get(TIERS_ENV)
    return parse_tiers_setting(raw if raw is not None and raw.strip() else TIERS_DEFAULT)


def tiers_mode() -> str:
    """`off` | `shadow` | `on` (`on` when at least one narrow tier is live; which ones: `live_tiers()`). Callers
    that route must read the tier plan's own `mode`: a plan whose tier is not live says `shadow`."""
    return tiers_setting()[0]


def live_tiers() -> frozenset[str]:
    """The narrow tiers whose batches run only their tier's checks (empty in shadow and off)."""
    return tiers_setting()[1]


class FootprintContext:
    """What the footprint reads beyond the changed blobs, loaded on first use. Every loader may answer None
    (unknown); the footprint then fails closed (no app.js: every class is anyone's; no hook sources: every class is
    a hook)."""

    def __init__(self, *, app_js=None, hook_sources=None, markup_sources=None):
        self._app_js = app_js                    # callable(which: "base" | "head") -> bytes | None
        self._hook_sources = hook_sources        # callable() -> {blob id: bytes} | None
        self._markup_sources = markup_sources    # callable() -> {blob id: bytes} | None
        self._memo: dict[str, object] = {}

    def _get(self, key: str, fn):
        if key not in self._memo:
            try:
                self._memo[key] = fn() if fn is not None else None
            except Exception:   # a loader that breaks is unknown, never a crash of the classifier
                self._memo[key] = None
        return self._memo[key]

    def app_js(self, which: str) -> bytes | None:
        return self._get(f"app:{which}", (lambda: self._app_js(which)) if self._app_js else None)  # type: ignore[return-value]

    def hooks(self):
        import app_symbol_owners as ASO
        src = self._get("hook_src", self._hook_sources)
        return self._get("hooks", (lambda: ASO.hooks_for_blobs(src)) if src else None)

    def markup_words(self) -> set[str] | None:
        import app_symbol_owners as ASO
        src = self._get("markup_src", self._markup_sources)
        return self._get("words", (lambda: ASO.markup_words_for_blobs(src)) if src is not None else None)  # type: ignore[return-value]

    def other_hooks(self, *exclude: bytes | None) -> list:
        """Broad Cosmetic rule (cosmetic_rule.py): [hooks of the runtime files other than `exclude`, hooks of the gate
        scripts]. `[None]` (every token a hook) when the sources are unknown."""
        import app_symbol_owners as ASO

        def _parts():
            src = self._get("hook_src", self._hook_sources)
            if not src:
                return [None]
            ex = {hashlib.sha256(b).hexdigest() for b in exclude if b}
            rt: dict = {}
            gt: dict = {}
            for k, v in src.items():
                is_gate, data = ASO._source_parts(v)
                if is_gate:
                    gt[k] = v
                elif hashlib.sha256(data).hexdigest() not in ex:
                    rt[k] = v
            return [ASO.hooks_for_blobs(rt) if rt else ASO.union_hooks([]), ASO.hooks_for_blobs(gt) if gt else ASO.union_hooks([])]

        key = "other_hooks:" + ",".join(hashlib.sha256(b).hexdigest()[:16] for b in exclude if b)
        return self._get(key, _parts) or [None]  # type: ignore[return-value]


def _fp_unit(path: str, kind: str, industries, views, why: str, **extra) -> dict:
    u = {"path": path, "kind": kind,
         "industries": _FP_ALL if industries == _FP_ALL else sorted(industries),
         "views": _FP_ALL if views == _FP_ALL else sorted(views), "why": why}
    u.update(extra)
    return u


def _fp_shared(path: str, why: str) -> dict:
    return _fp_unit(path, "shared", _FP_ALL, _FP_ALL, why)


def _symbol_rule_gates(name: str) -> dict:
    """`{"gates": [...]}` of the first name-prefix rule a js/app.js declaration matches: a narrow tier runs every gate
    in footprint.gates, so the checks written for that code run with its display-logic change (broad Cosmetic)."""
    for _key, rx, gates, _wins in _APP_SYMBOL_RULES:
        if rx.match(name):
            return {"gates": [f"{r}/{p}" for r, p, _i in gates]}
    return {}


def _fp_union(a, b):
    if a == _FP_ALL or b == _FP_ALL:
        return _FP_ALL
    return set(a) | set(b)


def _fp_combine(units: list[dict]) -> dict:
    live = [u for u in units if u["kind"] != "neutral"]
    gates = sorted({g for u in units for g in u.get("gates", ())})
    if not live:
        out = {"kind": "cosmetic", "industries": [], "views": [], "why": "no file a user loads changed"}
    else:
        inds: object = set()
        views: object = set()
        for u in live:
            inds = _fp_union(inds, u["industries"])
            views = _fp_union(views, u["views"])
        top = max(live, key=lambda u: _KIND_RANK[u["kind"]])
        kind = top["kind"]
        why = f"{top['path']}: {top['why']}"
        local_inds = {i for u in live if u["kind"] == "local" for i in (u["industries"] if u["industries"] != _FP_ALL else ("all",))}
        out = {"kind": kind}
        if kind == "local":
            if len(local_inds) != 1 or "all" in local_inds:
                out = {"kind": "shared"}
                why = f"logic changed in more than one industry ({', '.join(sorted(local_inds))})"
            else:
                x = next(iter(local_inds))
                wider = next((u for u in live if u["kind"] != "local"
                              and (u["industries"] == _FP_ALL or not set(u["industries"]) <= {x})), None)
                if wider is not None:
                    # One industry's gates would not check the other part (red-team 2026-12-08): shared.
                    out = {"kind": "shared"}
                    why = f"{x} logic beside {wider['path']}, which reaches other industries"
                else:
                    out["localIndustry"] = x
        if out["kind"] == "shared":
            inds, views = _FP_ALL, _FP_ALL
        out["industries"] = _FP_ALL if inds == _FP_ALL else sorted(inds)  # type: ignore[arg-type]
        vv = _FP_ALL if views == _FP_ALL else sorted(views)  # type: ignore[arg-type]
        out["views"] = vv if vv == _FP_ALL or len(vv) <= 60 else _FP_ALL
        out["why"] = why[:200]
        if out["kind"] == "cosmetic" and any(u.get("clickThrough") for u in live):
            # Broad Cosmetic: display logic, or the same looks in several industries. The tier plan then clicks
            # through the touched screens (verify_mfg.mjs desktop, filtered; any page error fails it).
            out["clickThrough"] = True
    if gates:
        out["gates"] = gates
    out["units"] = [{k: (v[:12] if isinstance(v, list) else v) for k, v in u.items()} for u in units[:30]]
    if len(units) > 30:
        out["unitsMore"] = len(units) - 30
    return out


def _fp_text(b: bytes | None) -> str | None:
    if b is None:
        return None
    try:
        return restamp_bytes(b).replace(b"\r\n", b"\n").decode("utf-8")
    except UnicodeDecodeError:
        return None


def _fp_merge_owner(an_b: dict | None, an_h: dict | None, name: str, in_base: bool):
    import app_symbol_owners as ASO
    inds: object = set()
    views: object = set()
    for an, present in ((an_b, in_base), (an_h, True)):
        if an is None or not present:
            continue
        i, v = ASO.symbol_footprint(an, name)
        inds = _fp_union(inds, i)
        views = _fp_union(views, v)
    if inds != _FP_ALL and not inds:
        return _FP_ALL, _FP_ALL
    return inds, views


def _fp_app_js_units(base_b: bytes | None, head_b: bytes | None, ctx: FootprintContext) -> list[dict]:
    import app_symbol_owners as ASO
    path = "js/app.js"
    if base_b is None or head_b is None:
        return [_fp_shared(path, "added or deleted")]
    try:
        tb = base_b.replace(b"\r\n", b"\n").decode("utf-8")
        th = head_b.replace(b"\r\n", b"\n").decode("utf-8")
    except UnicodeDecodeError:
        return [_fp_shared(path, "not UTF-8")]
    toks_b, toks_h = _tokens_cached(tb), _tokens_cached(th)
    if toks_b is None or toks_h is None:
        return [_fp_shared(path, "does not read as JavaScript")]
    if [(t[0], t[1]) for t in toks_b] == [(t[0], t[1]) for t in toks_h]:
        return [_fp_unit(path, "neutral", set(), set(), "comments or whitespace only")]
    an_b = ASO.analyze_cached(base_b, tokens=toks_b)
    an_h = ASO.analyze_cached(head_b, tokens=toks_h)
    if not (an_b.get("ok") and an_h.get("ok")):
        return [_fp_shared(path, f"ownership not readable ({an_b.get('why') or an_h.get('why')})")]
    st_b = ASO.split_app_statements(tb, toks_b)
    st_h = ASO.split_app_statements(th, toks_h)
    if st_b is None or st_h is None:
        return [_fp_shared(path, "not one IIFE of statements")]

    def _index(stmts):
        decls: dict[str, list] = {}
        others: list = []
        for name, st in stmts:
            if name:
                decls.setdefault(name, []).append(st)
            else:
                others.append(_stmt_sig(st))
        return decls, others

    dec_b, oth_b = _index(st_b)
    dec_h, oth_h = _index(st_h)
    if oth_b != oth_h:
        return [_fp_shared(path, "start-up code (a top-level statement that is not a declaration) changed")]
    gone = sorted(set(dec_b) - set(dec_h))
    if gone:
        return [_fp_shared(path, f"declaration {gone[0]} removed")]
    # The file runs top to bottom when the app starts (a const read above its own line throws for everyone), so
    # the statements that were there keep their order; a new declaration may sit anywhere (judged below).
    new_names = set(dec_h) - set(dec_b)

    def _order(stmts, skip):
        return [nm if nm else ("@", _stmt_sig(st)) for nm, st in stmts if not (nm and nm in skip)]

    if _order(st_b, set()) != _order(st_h, new_names):
        return [_fp_shared(path, "top-level statements moved (start-up order changed)")]
    hooks = ctx.hooks()
    units: list[dict] = []
    # The broader Cosmetic rule (owner 2026-12-11, cosmetic_rule.py): display logic in any number of industries is
    # Cosmetic unless it touches numbers, saved data, access or a save button. ISABI_COSMETIC_RULE=strict: Phase 1.
    import cosmetic_rule as CR
    rule_broad = CR.broad()
    if rule_broad:
        lazy: dict = {}   # the index and the other readers' hooks cost seconds: read only when a declaration needs them

        def _judged(upath: str, name: str, b_st, h_st, inds, views, single: bool, lead: str) -> dict:
            if not lazy:
                lazy["idx"] = CR.merged(CR.app_index(base_b, st_b), CR.app_index(head_b, st_h))
                lazy["hooks"] = ctx.other_hooks(base_b, head_b)
            ok_d, cat, why_d = CR.judge(b_st, h_st, name=name, idx=lazy["idx"], hook_sets=lazy["hooks"])
            if ok_d:
                return _fp_unit(upath, "cosmetic", inds, views, f"{lead}{why_d}", logic=True, clickThrough=True,
                                **_symbol_rule_gates(name))
            why_c = f"{lead}{CR.CATEGORY_NAMES.get(cat, cat)}: {why_d}"
            if single:
                return _fp_unit(upath, "local", inds, views, why_c)
            return _fp_shared(upath, f"{why_c}; reached by more than one industry")
    for name, h_list in dec_h.items():
        b_list = dec_b.get(name)
        if b_list is not None and [_stmt_sig(s) for s in b_list] == [_stmt_sig(s) for s in h_list]:
            continue
        upath = f"{path}#{name}"
        if len(h_list) != 1 or (b_list is not None and len(b_list) != 1):
            units.append(_fp_shared(upath, "declared more than once"))
            continue
        if _APP_CORE_DENY_RE.match(name):
            units.append(_fp_shared(upath, "core declaration"))
            continue
        h_st = h_list[0]
        allowed = frozenset({name}) if name.startswith("window.") else frozenset()
        if _has_unsafe_dynamic_tokens(h_st, allowed_window_names=allowed):
            units.append(_fp_shared(upath, "eval, dynamic import, string timer or a window global written"))
            continue
        at_start = not ASO.load_time_safe(h_st) or (b_list is not None and not ASO.load_time_safe(b_list[0]))
        inds, views = _fp_merge_owner(an_b, an_h, name, b_list is not None)
        pfx = ASO.prefix_rule_industry(name)
        if pfx == "" or (pfx and inds != _FP_ALL and inds != {pfx}):
            inds, views = _FP_ALL, _FP_ALL      # a non-industry rule, or the two sources disagree
        elif pfx and inds == _FP_ALL:
            views = _FP_ALL
        single = inds != _FP_ALL and len(inds) == 1
        if b_list is None:
            if at_start:
                units.append(_fp_shared(upath, "new value computed when the app starts (every industry)"))
            elif rule_broad:
                units.append(_judged(upath, name, None, h_st, inds, views, single, "new declaration, "))
            else:
                units.append(_fp_unit(upath, "local", inds, views, "new declaration") if single
                             else _fp_unit(upath, "shared", _FP_ALL, _FP_ALL, "new declaration, not one industry's"))
            continue
        ok, why = ASO.markup_only_diff(b_list[0], h_st, hooks)
        if ok:
            if single or not rule_broad:
                units.append(_fp_unit(upath, "cosmetic" if single else "propagation", inds, views, why))
            else:   # the same looks in several industries: Cosmetic, with the click-through Cross-industry visual ran
                units.append(_fp_unit(upath, "cosmetic", inds, views, why, clickThrough=True))
        elif at_start:
            units.append(_fp_shared(upath, f"{why}; its value is computed when the app starts (every industry)"))
        elif rule_broad:
            units.append(_judged(upath, name, b_list[0], h_st, inds, views, single, ""))
        elif single:
            units.append(_fp_unit(upath, "local", inds, views, why))
        else:
            units.append(_fp_unit(upath, "shared", _FP_ALL, _FP_ALL, f"{why}; reached by more than one industry"))
    if not units:
        units.append(_fp_shared(path, "the file changed but no declaration did (unreadable difference)"))
    return units


def _fp_css_unit(path: str, base_b: bytes | None, head_b: bytes | None, ctx: FootprintContext) -> dict:
    import app_symbol_owners as ASO
    tb, th = _fp_text(base_b), _fp_text(head_b)
    if (base_b is not None and tb is None) or (head_b is not None and th is None):
        return _fp_shared(path, "not UTF-8")
    changed = ASO.css_changed_selectors(tb, th)
    if changed is None:
        return _fp_shared(path, "does not read as CSS (braces)")
    if not changed:
        return _fp_unit(path, "neutral", set(), set(), "comments or whitespace only")
    words = ctx.markup_words()
    ans = []
    for which in ("base", "head"):
        b = ctx.app_js(which)
        if b is not None:
            an = ASO.analyze_cached(b)
            if an.get("ok"):
                ans.append(an)
    em_maps = [(an, ASO.class_emitters(an)) for an in ans]
    inds: object = set()
    views: object = set()
    why = f"{len(changed)} rule(s)"
    for _ctx_s, sel in changed:
        parts = ASO.selector_classes(sel) if not sel.startswith("@") else None
        if parts is None or not ans:
            inds, views, why = _FP_ALL, _FP_ALL, f"rule {sel[:60]!r} styles elements of any screen"
            break
        for toks in parts:
            for tok in toks:
                if words is None or tok in words:
                    inds, views, why = _FP_ALL, _FP_ALL, f"class .{tok} is written outside js/app.js (or unknown)"
                    break
                writers: set[str] = set()
                for an, em in em_maps:
                    writers |= ASO.class_writers(an, tok, em)
                if not writers:
                    inds, views, why = _FP_ALL, _FP_ALL, f"class .{tok} has no writer in js/app.js"
                    break
                for e in writers:
                    found = [an for an in ans if e in (an.get("symbols") or {})]
                    if not found:   # start-up code (@init) or a name only the other side has: every industry
                        inds, views = _FP_ALL, _FP_ALL
                        why = f"class .{tok} is written by start-up code or an unknown writer ({e})"
                        break
                    for an in found:
                        i, v = ASO.symbol_footprint(an, e)
                        inds, views = _fp_union(inds, i), _fp_union(views, v)
                if inds == _FP_ALL:
                    if not why.startswith("class ."):
                        why = f"class .{tok} is written by code every industry runs"
                    break
            if inds == _FP_ALL:
                break
        if inds == _FP_ALL:
            break
    if inds != _FP_ALL and not inds:
        inds, views = _FP_ALL, _FP_ALL
    single = inds != _FP_ALL and len(inds) == 1
    if not single and _cosmetic_broad():
        return _fp_unit(path, "cosmetic", inds, views, why, clickThrough=True)
    return _fp_unit(path, "cosmetic" if single else "propagation", inds, views, why)


def _cosmetic_broad() -> bool:
    import cosmetic_rule as CR
    return CR.broad()


def _fp_index_html_unit(base_b: bytes | None, head_b: bytes | None, ctx: FootprintContext) -> dict:
    import app_symbol_owners as ASO
    path = "index.html"
    tb, th = _fp_text(base_b), _fp_text(head_b)
    if tb is None or th is None:
        return _fp_shared(path, "added, deleted or not UTF-8")
    if tb == th:
        return _fp_unit(path, "neutral", set(), set(), "version stamps only")
    for rx, what in ((_RE_SCRIPT_BLOCK, "<script>"), (_RE_STYLE_BLOCK, "<style>"), (_RE_HEAD_BLOCK, "<head>")):
        if rx.findall(tb) != rx.findall(th):
            return _fp_shared(path, f"{what} changed")
    ok, why = ASO._markup_pair_ok(tb, th, ctx.hooks())
    if not ok:
        return _fp_shared(path, why)
    if _cosmetic_broad():
        return _fp_unit(path, "cosmetic", _FP_ALL, _FP_ALL, "shell markup only (every screen)", clickThrough=True)
    return _fp_unit(path, "propagation", _FP_ALL, _FP_ALL, "shell markup only (every screen)")


def compute_footprint(
    app_changes: Sequence[tuple[str, str, bytes | None, bytes | None]],
    site_changes: Sequence[tuple[str, str, bytes | None, bytes | None]],
    *,
    ctx: FootprintContext | None = None,
    entry_gates: Sequence[str] = (),
    known_release_gates: Iterable[tuple[str, str, str]] | None = None,
) -> dict:
    """The footprint of a change (see the block comment above). Never raises: an error is a shared footprint."""
    ctx = ctx or FootprintContext()
    try:
        return _compute_footprint(app_changes, site_changes, ctx=ctx, entry_gates=entry_gates,
                                  known_release_gates=set(known_release_gates or ()))
    except Exception as exc:  # noqa: BLE001 - fail closed on anything unexpected
        return {"kind": "shared", "industries": _FP_ALL, "views": _FP_ALL,
                "why": f"footprint error: {type(exc).__name__}: {str(exc)[:120]}", "units": []}


def _compute_footprint(app_changes, site_changes, *, ctx, entry_gates, known_release_gates) -> dict:
    import app_symbol_owners as ASO
    import cosmetic_rule as CR
    broad_rule = CR.broad()
    known = set(known_release_gates)
    entry_pairs = _canonical_entry_gate_pairs(entry_gates)
    units: list[dict] = []
    ordered_site = sorted(site_changes, key=lambda x: 0 if x[1].replace("\\", "/").lstrip("/") == "build/sync_app.py" else 1)
    deferred: list[tuple[str, str, bytes | None, bytes | None]] = []   # the costly ones: js/app.js and CSS
    for status, rel, base_b, head_b in ordered_site:
        p = rel.replace("\\", "/").lstrip("/")
        if status.startswith(("R", "C")):   # same order as the tier check: a rename is never skipped as app/
            units.append(_fp_shared(f"isabi/{p}", "renamed or copied"))
            continue
        if p == "app" or p.startswith("app/") or p == "functions/_lib/deployed_shell.js":
            continue
        if status == "D":
            units.append(_fp_shared(f"isabi/{p}", "deleted"))
            continue
        if p == "build/sync_app.py":
            kind, added, why = _classify_sync_app_gates_only(base_b, head_b, known_release_gates=known)
            units.append(_fp_unit(f"isabi/{p}", "neutral", set(), set(), why, gates=[f"{g[0]}/{g[1]}" for g in added])
                         if kind == "scoped" else _fp_shared(f"isabi/{p}", why))
            continue
        if _RE_VERIFY_GATE_PATH.match(p):
            ok, _extra, why = _classify_verify_script("isabi", status, p, entry_gate_pairs=entry_pairs, known_release_gates=known)
            units.append(_fp_unit(f"isabi/{p}", "neutral", set(), set(), why, gates=[f"isabi/{p}"]) if ok else _fp_shared(f"isabi/{p}", why))
            continue
        if p.endswith(".md"):
            units.append(_fp_unit(f"isabi/{p}", "neutral", set(), set(), "notes"))
            continue
        units.append(_fp_shared(f"isabi/{p}", "Edge, tooling or showcase file (no footprint model yet)"))
    for status, rel, base_b, head_b in app_changes:
        p = rel.replace("\\", "/").lstrip("/")
        if status.startswith(("R", "C")) or status == "D":
            units.append(_fp_shared(p, "renamed, copied or deleted"))
            continue
        if p in ("sw.js", "manifest.json"):
            if base_b is not None and head_b is not None and restamp_bytes(base_b).replace(b"\r\n", b"\n") == restamp_bytes(head_b).replace(b"\r\n", b"\n"):
                continue
            units.append(_fp_shared(p, "changed beyond the version stamp"))
            continue
        if p == "index.html":
            units.append(_fp_index_html_unit(base_b, head_b, ctx))
            continue
        if p == "js/app.js":
            deferred.append((status, p, base_b, head_b))
            continue
        if p == "js/i18n.js":
            kind, why = _classify_i18n_js(base_b, head_b)
            if kind == "stamp":
                continue
            if kind != "scoped" and broad_rule:
                # Broad Cosmetic: the translation runtime is display logic, judged declaration by declaration (DICT
                # left out, judged as translations); anything it cannot read stays Shared core.
                eb, eh = _i18n_js_engine_text(_fp_text(base_b) or ""), _i18n_js_engine_text(_fp_text(head_b) or "")
                db, dh = _i18n_js_dicts(base_b), _i18n_js_dicts(head_b)
                if eb is None or eh is None or db is None or dh is None:
                    units.append(_fp_shared(p, why))
                else:
                    if db != dh:
                        units.append(_fp_dict_unit(p, db, dh))
                    if eb != eh:
                        deferred.append(("M", p, eb.encode("utf-8"), eh.encode("utf-8")))
            elif kind != "scoped":
                units.append(_fp_shared(p, why))
            elif _i18n_js_engine_text(_fp_text(base_b) or "") != _i18n_js_engine_text(_fp_text(head_b) or ""):
                units.append(_fp_unit(p, "cosmetic", _FP_ALL, _FP_ALL, why))   # added rules can answer existing strings
            else:
                units.append(_fp_dict_unit(p, _i18n_js_dicts(base_b), _i18n_js_dicts(head_b)))
            continue
        if p == _I18N_ENGINE_REL:
            eb, eh = _fp_text(base_b), _fp_text(head_b)
            kind, why = ("full", "added, deleted or not UTF-8") if (eb is None or eh is None) else _classify_i18n_engine_rules(eb, eh, p, wrap=_I18N_ENGINE_WRAP)
            if kind == "stamp":
                continue
            if kind != "scoped" and broad_rule and eb is not None and eh is not None:
                deferred.append((status, p, base_b, head_b))   # broad Cosmetic: judged declaration by declaration
                continue
            units.append(_fp_unit(p, "cosmetic", _FP_ALL, _FP_ALL, why) if kind == "scoped" else _fp_shared(p, why))
            continue
        if p == "build/i18n_dict.json":
            def _load(b):
                try:
                    v = json.loads((b or b"").decode("utf-8"))
                    return v if isinstance(v, dict) else None
                except (UnicodeDecodeError, ValueError):
                    return None
            units.append(_fp_dict_unit(p, _load(base_b), _load(head_b)))
            continue
        if _RE_CSS_PATH.match(p):
            deferred.append((status, p, base_b, head_b))
            continue
        if _RE_SVG_PATH.match(p) and "/" in p and not p.startswith(("js/", "build/")):
            units.append(_fp_unit(p, "cosmetic", _FP_ALL, _FP_ALL, "image"))
            continue
        if _RE_VERIFY_GATE_PATH.match(p):
            ok, _extra, why = _classify_verify_script("isabi-app", status, p, entry_gate_pairs=entry_pairs, known_release_gates=known)
            units.append(_fp_unit(p, "neutral", set(), set(), why, gates=[f"isabi-app/{p}"]) if ok else _fp_shared(p, why))
            continue
        if _RE_GATE_DATA_PATH.match(p):
            units.append(_fp_unit(p, "neutral", set(), set(), "a gate's own list"))
            continue
        if p.endswith(".md"):
            units.append(_fp_unit(p, "neutral", set(), set(), "notes"))
            continue
        if broad_rule and CR.module_path_ok(p):
            if p in CR.ACCESS_MODULES:
                units.append(_fp_shared(p, "Access: a sign-in, session or client isolation module"))
            elif p in CR.NUMBERS_MODULES:
                units.append(_fp_shared(p, "Numbers: a billing module"))
            else:
                deferred.append((status, p, base_b, head_b))   # broad Cosmetic: judged declaration by declaration
            continue
        units.append(_fp_shared(p, "no footprint model for this file (shared by default)"))
    # js/app.js and CSS cost seconds (tokens, ownership): when a cheaper part already makes the change Shared core,
    # they are not read (most batches; this runs under the release lock). ISABI_FOOTPRINT_EXHAUSTIVE=1 reads them
    # anyway (the replay report wants every unit).
    exhaustive = (os.environ.get(FOOTPRINT_EXHAUSTIVE_ENV) or "").strip().lower() in ("1", "true", "yes", "on")
    already_shared = any(u["kind"] == "shared" for u in units)
    for status, p, base_b, head_b in deferred:
        if already_shared and not exhaustive:
            units.append(_fp_shared(p, "not read: another part of the change is already Shared core"))
        elif p == "js/app.js":
            units.extend(_fp_app_js_units(base_b, head_b, ctx))
        elif _RE_CSS_PATH.match(p):
            units.append(_fp_css_unit(p, base_b, head_b, ctx))
        else:
            units.extend(_fp_module_units(p, base_b, head_b, ctx))
    out = _fp_combine(units)
    out["builder"] = ASO.BUILDER_VERSION
    if broad_rule:
        out["rule"] = "broad"
    return out


def _fp_module_units(path: str, base_b: bytes | None, head_b: bytes | None, ctx: FootprintContext) -> list[dict]:
    """Broad Cosmetic (cosmetic_rule.py) for a JS module other than js/app.js that reads as one IIFE of declarations:
    the same structure rules as js/app.js, every industry and view (no ownership model), the module's own scoped
    gates attached. Anything it cannot read is Shared core."""
    import app_symbol_owners as ASO
    import cosmetic_rule as CR
    if base_b is None or head_b is None:
        return [_fp_shared(path, "added or deleted")]
    tb, th = _fp_text(base_b), _fp_text(head_b)
    if tb is None or th is None:
        return [_fp_shared(path, "not UTF-8")]
    st_b, st_h = CR.split_module(path, tb), CR.split_module(path, th)
    if st_b is None or st_h is None:
        return [_fp_shared(path, "does not read as one IIFE of declarations (no footprint model)")]
    sig_b = [(n, _stmt_sig(s)) for n, s in st_b]
    sig_h = [(n, _stmt_sig(s)) for n, s in st_h]
    if sig_b == sig_h:
        return [_fp_unit(path, "neutral", set(), set(), "comments or whitespace only")]
    own = _APP_SCOPED_GATES.get(path) or ((_I18N_TEMPLATES_GATE,) if path in ("js/i18n.js", _I18N_ENGINE_REL) else ())
    gates_kw = {"gates": [f"{r}/{p}" for r, p, _i in own]} if own else {}
    dec_b: dict[str, list] = {}
    dec_h: dict[str, list] = {}
    oth_b = [s for n, s in sig_b if not n]
    oth_h = [s for n, s in sig_h if not n]
    for n, s in st_b:
        if n:
            dec_b.setdefault(n, []).append(s)
    for n, s in st_h:
        if n:
            dec_h.setdefault(n, []).append(s)
    if oth_b != oth_h:
        return [_fp_shared(path, "start-up code (a top-level statement that is not a declaration) changed")]
    gone = sorted(set(dec_b) - set(dec_h))
    if gone:
        return [_fp_shared(path, f"declaration {gone[0]} removed")]
    new_names = set(dec_h) - set(dec_b)
    order_b = [n if n else ("@", s) for n, s in sig_b]
    order_h = [n if n else ("@", s) for n, s in sig_h if not (n and n in new_names)]
    if order_b != order_h:
        return [_fp_shared(path, "top-level statements moved (start-up order changed)")]
    app_head = ctx.app_js("head")
    idx = CR.merged(CR.module_index(path, tb, st_b, CR.app_index(app_head)), CR.module_index(path, th, st_h, CR.app_index(app_head)))
    hook_sets = ctx.other_hooks(base_b, head_b)
    hooks = ctx.hooks()
    units: list[dict] = []
    for name, h_list in dec_h.items():
        b_list = dec_b.get(name)
        if b_list is not None and [_stmt_sig(s) for s in b_list] == [_stmt_sig(s) for s in h_list]:
            continue
        upath = f"{path}#{name}"
        if len(h_list) != 1 or (b_list is not None and len(b_list) != 1):
            units.append(_fp_shared(upath, "declared more than once"))
            continue
        h_st = h_list[0]
        allowed = frozenset({name}) if name.startswith("window.") else frozenset()
        if _has_unsafe_dynamic_tokens(h_st, allowed_window_names=allowed):
            units.append(_fp_shared(upath, "eval, dynamic import, string timer or a window global written"))
            continue
        if not ASO.load_time_safe(h_st) or (b_list is not None and not ASO.load_time_safe(b_list[0])):
            units.append(_fp_shared(upath, "its value is computed when the module loads (every industry)"))
            continue
        if b_list is not None:
            ok, why = ASO.markup_only_diff(b_list[0], h_st, hooks)
            if ok:
                units.append(_fp_unit(upath, "cosmetic", _FP_ALL, _FP_ALL, why, clickThrough=True, **gates_kw))
                continue
        ok_d, cat, why_d = CR.judge(b_list[0] if b_list is not None else None, h_st, name=name, idx=idx, hook_sets=hook_sets)
        lead = "new declaration, " if b_list is None else ""
        if ok_d:
            units.append(_fp_unit(upath, "cosmetic", _FP_ALL, _FP_ALL, f"{lead}{why_d}", logic=True, clickThrough=True, **gates_kw))
        else:
            units.append(_fp_shared(upath, f"{lead}{CR.CATEGORY_NAMES.get(cat, cat)}: {why_d}"))
    if not units:
        units.append(_fp_shared(path, "the file changed but no declaration did (unreadable difference)"))
    return units


_I18N_SHOWN_LANGS = ("ar", "fr")


def _fp_dict_unit(path: str, base: dict | None, head: dict | None) -> dict:
    """Translations: any Arabic / French change, new keys included, is Cosmetic for every industry and view. The
    engine also matches keys case-insensitively and translates pieces of composed text and names that come from
    data, so a new key can change existing text on any screen (red-team 2026-12-08 round 2). Anything else in the
    file (search terms, plural rules) is behavior: Shared core."""
    if not isinstance(base, dict) or not isinstance(head, dict):
        return _fp_shared(path, "translation table not readable")
    for k in set(base) | set(head):
        if k not in _I18N_SHOWN_LANGS and base.get(k) != head.get(k):
            return _fp_shared(path, f"{k} changed (behavior, not a translation)")
    for lang in _I18N_SHOWN_LANGS:
        if base.get(lang) != head.get(lang) and not (isinstance(base.get(lang), dict) and isinstance(head.get(lang), dict)):
            return _fp_shared(path, f"{lang} translations not readable")
    return _fp_unit(path, "cosmetic", _FP_ALL, _FP_ALL, "translation strings (any screen may show them)")


def _i18n_js_dicts(b: bytes | None) -> dict | None:
    """{"ar": {...}, "fr": {...}} of the DICT block compiled into js/i18n.js, or None."""
    txt = _fp_text(b)
    if txt is None:
        return None
    i0 = txt.find(_I18N_DICT_START)
    i1 = txt.find(_I18N_DICT_END, i0 + len(_I18N_DICT_START)) if i0 >= 0 else -1
    if i0 < 0 or i1 < 0:
        return None
    ar_start = i0 + len(_I18N_DICT_START)
    i_fr = txt.find(_I18N_DICT_FR_SEP, ar_start)
    if i_fr < 0 or i_fr >= i1:
        return None
    try:
        return {"ar": json.loads(txt[ar_start:i_fr + len("\n    }")]), "fr": json.loads(txt[i_fr + len(_I18N_DICT_FR_SEP):i1])}
    except ValueError:
        return None


def classify_diff_blobs(
    *,
    app_changes: Sequence[tuple[str, str, bytes | None, bytes | None]],
    site_changes: Sequence[tuple[str, str, bytes | None, bytes | None]],
    entry_gates: Sequence[str] = (),
    known_release_gates: Iterable[tuple[str, str, str]] | None = None,
    footprint_ctx: FootprintContext | None = None,
) -> dict:
    """Pure fail-closed classifier over in-memory `(status, rel_path, base_bytes, head_bytes)` tuples. `tier` is
    today's scoped / full answer; `footprint` (absent when ISABI_TIERS=off) is shadow information for later phases
    and never changes `tier`."""
    try:
        out = _classify_tier_blobs(app_changes=app_changes, site_changes=site_changes, entry_gates=entry_gates,
                                   known_release_gates=known_release_gates)
        if tiers_mode() != "off":
            out["footprint"] = compute_footprint(app_changes, site_changes, ctx=footprint_ctx, entry_gates=entry_gates,
                                                 known_release_gates=known_release_gates)
        return out
    finally:
        clear_token_cache()
        import sys as _sys
        _aso = _sys.modules.get("app_symbol_owners")
        if _aso is not None:
            _aso.clear_memory()   # analyses and hook sets stay on disk, not in a long-lived lead process
        _cr = _sys.modules.get("cosmetic_rule")
        if _cr is not None:
            _cr.clear_memory()


def _classify_tier_blobs(
    *,
    app_changes: Sequence[tuple[str, str, bytes | None, bytes | None]],
    site_changes: Sequence[tuple[str, str, bytes | None, bytes | None]],
    entry_gates: Sequence[str] = (),
    known_release_gates: Iterable[tuple[str, str, str]] | None = None,
) -> dict:
    """Today's scoped / full classification (unchanged by the footprint)."""

    def _full(reason: str, changed_app: list[str] | None = None, changed_site: list[str] | None = None) -> dict:
        return {
            "tier": "full",
            "reason": reason,
            "changedApp": changed_app or [],
            "changedSite": changed_site or [],
            "gates": [],
            "scopeHash": "",
        }

    if not fast_track_enabled():
        return _full(f"{FAST_TRACK_ENV}=off")

    known_gates = set(known_release_gates or ())
    entry_pairs = _canonical_entry_gate_pairs(entry_gates)

    eff_app: list[str] = []
    eff_site: list[str] = []
    gates: set[tuple[str, str, str]] = set()
    reasons: list[str] = []
    scoped_symbols: list[str] = []
    saw_app_runtime = False

    # Inspect build/sync_app.py first when present so newly added RELEASE_GATES are known when checking build/verify_*.
    ordered_site = sorted(site_changes, key=lambda x: 0 if x[1].replace("\\", "/").lstrip("/") == "build/sync_app.py" else 1)

    for status, rel, base_b, head_b in ordered_site:
        rel_n = rel.replace("\\", "/").lstrip("/")
        if status.startswith(("R", "C")):
            return _full(f"site rename/copy path requires full verification: {rel_n}")
        if rel_n == "app" or rel_n.startswith("app/") or rel_n == "functions/_lib/deployed_shell.js":
            continue
        if status == "D":
            return _full(f"isabi deleted file {rel_n}")
        if rel_n == "build/sync_app.py":
            kind, extra, why = _classify_sync_app_gates_only(base_b, head_b, known_release_gates=known_gates)
            if kind == "full":
                return _full(why)
            eff_site.append(rel_n)
            gates.update(extra)
            reasons.append(why)
            continue
        if rel_n == "functions/_lib/d1_store.js":
            kind, extra, why, syms = _classify_d1_store_symbols(base_b, head_b)
            if kind == "full":
                return _full(why)
            eff_site.append(rel_n)
            gates.update(extra)
            reasons.append(why)
            scoped_symbols.extend(f"d1_store:{s}" for s in syms)
            continue
        if rel_n == "functions/app/api/[[route]].js":
            kind, extra, why, syms = _classify_route_api_symbols(base_b, head_b)
            if kind == "full":
                return _full(why)
            eff_site.append(rel_n)
            gates.update(extra)
            reasons.append(why)
            scoped_symbols.extend(f"route:{s}" for s in syms)
            continue
        if rel_n in _SITE_SCOPED_GATES:
            eff_site.append(rel_n)
            gates.update(_SITE_SCOPED_GATES[rel_n])
            reasons.append(rel_n)
            continue
        if _RE_VERIFY_GATE_PATH.match(rel_n):
            ok, extra, why = _classify_verify_script("isabi", status, rel_n, entry_gate_pairs=entry_pairs, known_release_gates=known_gates)
            if not ok:
                return _full(why)
            eff_site.append(rel_n)
            gates.update(extra)
            reasons.append(why)
            continue
        return _full(f"isabi core/unscoped path changed: {rel_n}")

    for status, rel, base_b, head_b in app_changes:
        rel_n = rel.replace("\\", "/").lstrip("/")
        if status.startswith(("R", "C")):
            return _full(f"isabi-app rename/copy path requires full verification: {rel_n}")
        if status == "D":
            return _full(f"isabi-app deleted file {rel_n}")
        if rel_n in ("sw.js", "manifest.json"):
            if base_b is None or head_b is None:
                return _full(f"isabi-app {rel_n} added or deleted")
            if restamp_bytes(base_b).replace(b"\r\n", b"\n") == restamp_bytes(head_b).replace(b"\r\n", b"\n"):
                continue
            return _full(f"isabi-app {rel_n} changed beyond version stamp")
        if rel_n == "index.html":
            kind, extra, why = _classify_index_html(base_b, head_b)
            if kind == "stamp":
                continue
            if kind == "full":
                return _full(why)
            eff_app.append(rel_n)
            gates.update(extra)
            saw_app_runtime = True
            reasons.append(why)
            continue
        if rel_n == "js/i18n.js":
            kind, why = _classify_i18n_js(base_b, head_b)
            if kind == "stamp":
                continue
            if kind == "full":
                return _full(why)
            eff_app.append(rel_n)
            gates.add(("isabi-app", "build/verify_i18n_templates.mjs", "node"))
            saw_app_runtime = True
            reasons.append(why)
            continue
        if rel_n == "js/app.js":
            kind, extra, why, syms = _classify_app_js_symbols(base_b, head_b)
            if kind == "full":
                return _full(why)
            eff_app.append(rel_n)
            gates.update(extra)
            saw_app_runtime = True
            reasons.append(why)
            scoped_symbols.extend(f"app:{s}" for s in syms)
            continue
        if rel_n == "server.py":
            kind, why = _classify_min_shell_only(base_b, head_b, _RE_SRV_MIN_SHELL, "server.py")
            if kind == "full":
                return _full(why)
            eff_app.append(rel_n)
            gates.update(_MIN_SHELL_GATES)
            reasons.append(why)
            continue
        if rel_n == _I18N_ENGINE_REL:
            if base_b is None or head_b is None:
                return _full(f"isabi-app {rel_n} added or deleted")
            try:
                eb = base_b.replace(b"\r\n", b"\n").decode("utf-8")
                eh = head_b.replace(b"\r\n", b"\n").decode("utf-8")
            except UnicodeDecodeError:
                return _full(f"isabi-app {rel_n} non-UTF-8")
            kind, why = _classify_i18n_engine_rules(eb, eh, rel_n, wrap=_I18N_ENGINE_WRAP)
            if kind == "stamp":
                continue
            if kind == "full":
                return _full(why)
            eff_app.append(rel_n)
            gates.add(_I18N_TEMPLATES_GATE)
            saw_app_runtime = True   # compiled into js/i18n.js, which every screen runs
            reasons.append(why)
            continue
        if rel_n in _APP_SCOPED_GATES:
            eff_app.append(rel_n)
            gates.update(_APP_SCOPED_GATES[rel_n])
            if not rel_n.startswith("build/"):
                saw_app_runtime = True
            reasons.append(rel_n)
            continue
        if rel_n in _AUX_CSS_FILES or _RE_BRAND_SVG_PATH.match(rel_n):
            eff_app.append(rel_n)
            gates.update(_AUX_CSS_GATES)
            saw_app_runtime = True
            reasons.append(rel_n)
            continue
        if _RE_CLIENT_SEED_PATH.match(rel_n):
            eff_app.append(rel_n)
            gates.update(_CLIENT_PORTAL_GATES)
            saw_app_runtime = True
            reasons.append(rel_n)
            continue
        if _RE_VERIFY_GATE_PATH.match(rel_n):
            ok, extra, why = _classify_verify_script("isabi-app", status, rel_n, entry_gate_pairs=entry_pairs, known_release_gates=known_gates)
            if not ok:
                return _full(why)
            eff_app.append(rel_n)
            gates.update(extra)
            reasons.append(why)
            continue
        return _full(f"isabi-app core/unscoped path changed: {rel_n}")

    if not eff_app and not eff_site:
        return _full("no effective scoped file diff found")

    if saw_app_runtime:
        gates.add(_BOOT_GATE)
        gates.add(_PWA_GATE)
    elif eff_site and any(r.startswith("functions/_lib/") for r in eff_site):
        gates.add(_BOOT_GATE)

    sorted_gates = sorted(gates)
    sig_payload = json.dumps(
        {"gates": sorted_gates, "app": sorted(eff_app), "site": sorted(eff_site)},
        separators=(",", ":"),
    ).encode("utf-8")
    scope_hash = hashlib.sha256(sig_payload).hexdigest()[:12]
    summary = "; ".join(dict.fromkeys(reasons))
    if len(summary) > 160:
        summary = summary[:157] + "..."
    out = {
        "tier": "scoped",
        "reason": summary,
        "changedApp": sorted(eff_app),
        "changedSite": sorted(eff_site),
        "gates": sorted_gates,
        "scopeHash": scope_hash,
    }
    if scoped_symbols:
        out["scopedSymbols"] = list(dict.fromkeys(scoped_symbols))
    return out


def _git_raw_changes(repo: Path, base_ref: str, head_ref: str) -> tuple[bool, list[tuple[str, str, bytes | None, bytes | None]], str]:
    """Read `(status, path, base_bytes, head_bytes)` from `git diff --raw -z` fail-closed."""
    try:
        r_b = subprocess.run(
            ["git", "--no-optional-locks", "rev-parse", "--verify", f"{base_ref}^{{commit}}"],
            cwd=str(repo), capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=30, check=False,
        )
        r_h = subprocess.run(
            ["git", "--no-optional-locks", "rev-parse", "--verify", f"{head_ref}^{{commit}}"],
            cwd=str(repo), capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=30, check=False,
        )
    except (OSError, subprocess.SubprocessError) as exc:
        return False, [], f"git rev-parse failed in {repo}: {exc}"
    if r_b.returncode != 0 or r_h.returncode != 0:
        return False, [], f"git rev-parse failed in {repo} ({base_ref}..{head_ref})"
    if r_b.stdout.strip() == r_h.stdout.strip():
        return True, [], ""

    try:
        r_diff = subprocess.run(
            ["git", "--no-optional-locks", "diff", "--raw", "--no-renames", "-z", base_ref, head_ref],
            cwd=str(repo), capture_output=True, timeout=60, check=False,
        )
    except (OSError, subprocess.SubprocessError) as exc:
        return False, [], f"git diff failed in {repo}: {exc}"
    if r_diff.returncode != 0:
        return False, [], f"git diff exit {r_diff.returncode} in {repo}"

    tokens = r_diff.stdout.split(b"\0")
    out: list[tuple[str, str, bytes | None, bytes | None]] = []
    i = 0
    while i < len(tokens):
        meta = tokens[i]
        i += 1
        if not meta:
            continue
        if i >= len(tokens):
            return False, [], f"malformed git diff --raw record in {repo}"
        path_b = tokens[i]
        i += 1
        try:
            meta_s = meta.decode("utf-8", errors="strict")
            path_s = path_b.decode("utf-8", errors="strict")
        except UnicodeDecodeError:
            return False, [], f"non-UTF-8 path in git diff in {repo}"
        if not meta_s.startswith(":"):
            return False, [], f"unexpected git diff header in {repo}"
        parts = meta_s[1:].split()
        if len(parts) < 5:
            return False, [], f"malformed git diff meta in {repo}"
        old_mode, new_mode, old_oid, new_oid, status = parts[:5]
        if old_mode == "160000" or new_mode == "160000":
            return False, [], f"submodule diff {path_s} requires full suite"
        if status.startswith(("R", "C")):
            return False, [], f"rename/copy diff {path_s} requires full suite"

        def _read_oid(oid: str) -> tuple[bool, bytes | None]:
            if set(oid) == {"0"}:
                return True, None
            rc_cat = subprocess.run(
                ["git", "--no-optional-locks", "cat-file", "blob", oid],
                cwd=str(repo), capture_output=True, timeout=30, check=False,
            )
            if rc_cat.returncode != 0:
                return False, None
            return True, rc_cat.stdout

        ok_old, base_bytes = _read_oid(old_oid)
        ok_new, head_bytes = _read_oid(new_oid)
        if not ok_old or not ok_new:
            return False, [], f"unreadable git blob for {path_s} in {repo}"
        out.append((status, path_s, base_bytes, head_bytes))
    return True, out, ""


def _load_known_release_gates(site_repo: Path | None, head_site: str) -> set[tuple[str, str, str]]:
    if site_repo is None:
        return set()
    try:
        r = subprocess.run(
            ["git", "--no-optional-locks", "cat-file", "blob", f"{head_site}:build/sync_app.py"],
            cwd=str(site_repo), capture_output=True, timeout=30, check=False,
        )
        if r.returncode == 0 and r.stdout:
            return parse_release_gates_from_sync_src(r.stdout.decode("utf-8", errors="replace"))
    except (OSError, subprocess.SubprocessError):
        pass
    sync_p = site_repo / "build" / "sync_app.py"
    if sync_p.is_file():
        try:
            return parse_release_gates_from_sync_src(sync_p.read_text(encoding="utf-8", errors="replace"))
        except OSError:
            pass
    return set()


def classify_release_scope(
    site_repo: Path | str | None,
    app_repo: Path | str | None,
    *,
    base_site: str = "origin/main",
    head_site: str = "HEAD",
    base_app: str = "origin/main",
    head_app: str = "HEAD",
    entry_gates: Sequence[str] = (),
    known_release_gates: Iterable[tuple[str, str, str]] | None = None,
) -> dict:
    """Classify the batch diff across `(site_repo, app_repo)` as `'scoped'` or `'full'` (fail-closed)."""
    if not fast_track_enabled():
        return {
            "tier": "full",
            "reason": f"{FAST_TRACK_ENV}=off",
            "changedApp": [],
            "changedSite": [],
            "gates": [],
            "scopeHash": "",
        }

    site_p = Path(site_repo) if site_repo else None
    app_p = Path(app_repo) if app_repo else None

    site_changes: list[tuple[str, str, bytes | None, bytes | None]] = []
    app_changes: list[tuple[str, str, bytes | None, bytes | None]] = []

    if site_p is not None:
        ok_s, site_changes, err_s = _git_raw_changes(site_p, base_site, head_site)
        if not ok_s:
            return {
                "tier": "full",
                "reason": err_s or "failed to diff isabi",
                "changedApp": [],
                "changedSite": [],
                "gates": [],
                "scopeHash": "",
            }

    if app_p is not None:
        ok_a, app_changes, err_a = _git_raw_changes(app_p, base_app, head_app)
        if not ok_a:
            return {
                "tier": "full",
                "reason": err_a or "failed to diff isabi-app",
                "changedApp": [],
                "changedSite": [],
                "gates": [],
                "scopeHash": "",
            }

    known = set(known_release_gates) if known_release_gates is not None else _load_known_release_gates(site_p, head_site)
    return classify_diff_blobs(
        app_changes=app_changes,
        site_changes=site_changes,
        entry_gates=entry_gates,
        known_release_gates=known,
        footprint_ctx=git_footprint_context(site_p, app_p, base_site=base_site, head_site=head_site,
                                            base_app=base_app, head_app=head_app),
    )


def git_footprint_context(
    site_repo: Path | None,
    app_repo: Path | None,
    *,
    base_site: str,
    head_site: str,
    base_app: str,
    head_app: str,
) -> FootprintContext:
    """A FootprintContext that reads js/app.js and the hook / markup sources from both repos at base and head."""

    def app_js(which: str) -> bytes | None:
        if app_repo is None:
            return None
        ref = base_app if which == "base" else head_app
        r = subprocess.run(["git", "--no-optional-locks", "cat-file", "blob", f"{ref}:js/app.js"],
                           cwd=str(app_repo), capture_output=True, timeout=60, check=False)
        return r.stdout if r.returncode == 0 and r.stdout else None

    def _sources(parts) -> dict[str, tuple[str, bytes]] | None:
        import app_symbol_owners as ASO
        out: dict[str, tuple[str, bytes]] = {}
        for repo, refs, pred in parts:
            if repo is None:
                return None
            kinds: dict[str, str] = {}
            for ref in dict.fromkeys(refs):
                ents = ASO.git_tree_blobs(repo, ref, pred)
                if ents is None:
                    return None
                for p, s in ents:
                    kinds[s] = ASO.source_kind(p)
            blobs = ASO.git_read_blobs(repo, list(kinds))
            if blobs is None:
                return None
            out.update({s: (kinds[s], b) for s, b in blobs.items()})
        return out

    def hook_sources() -> dict[str, bytes] | None:
        import app_symbol_owners as ASO
        return _sources((
            (app_repo, (base_app, head_app), ASO.is_hook_source),
            (site_repo, (base_site, head_site), lambda p: p.startswith("build/") and ASO.is_hook_source(p)),
        ))

    def markup_sources() -> dict[str, bytes] | None:
        import app_symbol_owners as ASO
        return _sources(((app_repo, (base_app, head_app), ASO.is_runtime_markup_source),))

    return FootprintContext(app_js=app_js, hook_sources=hook_sources, markup_sources=markup_sources)
