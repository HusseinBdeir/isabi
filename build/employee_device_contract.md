# Employee device approval: server contract (Wave 1)

Server code: `functions/_lib/employee_device.js`, hooks in `d1_store.js` (`handleAuthLogin`, `handleAuthMe`, `handleAuthLogout`), `totp.js` (`completeTotpSessionLogin`, `enroll_confirm`, phone actions), `webauthn.js` (passkey login) and `functions/app/api/[[route]].js`. Schema: `migrations/0003_employee_device_approval.sql`. Gate: `node build/verify_employee_device_edge.mjs` (synthetic seats, in-memory D1, no network).

Default off. Until an Owner saves a company policy the policy table does not exist and every sign-in path behaves exactly as before.

## 1. Terms

| Term | Meaning |
| --- | --- |
| Policy | One row per company (`company_key`, canonical key such as `wtc`): `enabled`, `paused`, `approver_user_id`, optional pilot list. |
| Gated seat | A non-Owner, non-full-group, non-kiosk seat covered by exactly one enabled policy (in pilot mode only if its immutable seat id is listed). |
| Browser key | Random 256-bit value in cookie `isabi_emp_dev` (HttpOnly, Secure, SameSite=Strict, Path=/app/api, Max-Age 365 days). The server stores only an HMAC of it. Clearing storage or changing profile means a new browser. |
| Ticket | Single-use, 5-minute proof that the employee's own factors passed on this browser. |
| Request | One approval request, 5 minutes, bound to employee id, company, approver, seat scope fingerprint and browser key. |
| Grant | One employee + one company + one browser key, 365 days at most. Pins the employee's scope fingerprint at approval. |
| Grant session | A normal session whose JWT carries `edg: <grant id>`. Never longer than 14 days or the grant. |

## 2. Settings

| Setting | Value |
| --- | --- |
| Request lifetime | 300 s |
| Device code lifetime | 120 s, inside the request lifetime |
| Wrong code entries before cancel | 5 per request |
| Codes per request | 5 (each new code invalidates the previous one) |
| Ticket lifetime | 300 s |
| Grant lifetime | 365 days (current browser trust upper bound) |
| Grant session lifetime | 14 days (current session upper bound), capped by grant expiry |
| Lost-answer recovery window | 300 s after completion |
| Open requests per employee | 3 across browsers (one per browser: a new one replaces the old) |
| Start limits | 10 per account, 12 per browser, 40 per network, per 10 min |
| Code entry limits | 15 per account, 15 per browser, 60 per network, per 15 min |
| Push limits | 30 per approver per 10 min (beyond that the request is created quietly), resend 3 per request per 5 min |

All are constants in `EMPLOYEE_DEVICE_LIMITS` and returned by `policy_get` as `defaults`.

## 3. Gating rules

1. Applies to normal sign-ins only: PIN, Face ID, Face ID + PIN (`/auth/login`), Authenticator code and personal push (`/auth/totp` `login`, `push_poll`), passkey (`/auth/passkeys` `auth_verify` `login`). Never to `verify_only`, `step_up`, `device_step`, kiosk verification or Owner Impersonation (seat preview).
2. Owners (role contains Owner, seats u1 and u2), full-group seats (companies All) and kiosk seats are never gated.
3. A gated seat signs in only through its own valid grant for this browser. General browser trust (`isabi_browser_trust`) never satisfies it, and the employee path never sets general trust (Authenticator enrolment by a gated seat does not set it either).
4. Pilot: `pilot_only = true` gates only the listed seat ids. Every other employee of that company is untouched.
5. Several gated companies: if two or more enabled policies cover one seat, sign-in and start are refused with `employee_device_multi_company` after the factors pass. One company's approval never opens another gated company. Per-company sessions are not supported; keep such a seat in one gated company. An ungated extra company is fine.
6. Fail closed: a missing policy table means off. Any other policy read error refuses every non-Owner seat with `503 employee_policy_unavailable` after the factors pass, and grant sessions stop. Owners keep signing in.
7. Paused: the gate stays on, no new tickets, decisions or completions (`423 approvals_paused` / login `approvals_paused: true`). Existing grants keep working until removed.
8. Existing non-grant sessions are kept until their normal expiry (or explicit revocation). The next applicable sign-in needs the grant.

### Grant validity (checked at every grant sign-in, on every protected `/app/api` request and on recovery)

A grant admits nothing once any of these change, and never widens:

* revoked or expired, or the request carries a different browser key;
* the employee's scope fingerprint: id, email, status, role, companies, PBI and statements access, custom permissions, sign-in mode, PIN (hash), Face ID enrolment time, lock flags;
* the company policy no longer covers the employee as its one gated company (disabled, pilot removal, second gated company);
* the approving Owner is no longer an active Owner with access to the company.

Reverting a change to exactly the approved scope makes an unremoved grant valid again (same scope, nothing more). A PIN reset or Face ID re-enrolment therefore needs fresh approval on each approved browser.

## 4. Browser API (same-origin only)

### 4.1 `POST /app/api/auth/login` (changed)

Request adds optional `employee_device: true`. Send it when `/auth/me` reports `browser_trusted: false` and the employee chose owner approval.

| Situation | Answer |
| --- | --- |
| Untrusted browser, no flag, no grant on this browser | unchanged `403 { browser_trust_required: true }` |
| Untrusted browser with flag, seat not gated or unknown | `401 "Invalid email or Access PIN."` (PIN not tested, counted like a failure, same as before for unknown seats) |
| Untrusted browser holding some grant, seat not gated | `403 { browser_trust_required: true }` |
| Gated seat, factors fail or a factor is missing | unchanged (`401`, `two_factor_*_required`, lockouts) |
| Gated seat, factors pass, no valid grant | `403 { employee_device_required: true, code: "employee_device_required", ticket, ticket_expires_at, employee: { name, email }, company: { key, name } }` + `Set-Cookie: isabi_emp_dev` |
| Same, approvals paused | `403 { employee_device_required: true, approvals_paused: true, retry: true }` (no ticket) |
| Gated seat with a valid grant | `200` normal login body + `employee_device: { granted: true, label, nickname }`, session cookie with `edg` |

### 4.2 `POST /app/api/auth/employee-device`

All browser actions need the request to be same-origin (`Origin`, `Referer` or `Sec-Fetch-Site: same-origin`) and use the `isabi_emp_dev` cookie.

| `action` | Body | Success |
| --- | --- | --- |
| `start` | `{ ticket, device_type?: "phone" \| "tablet" \| "desktop" }` | `200 { notified: bool, request }` |
| `status` | `{ id? }` | `200 { request \| null }` (latest request of this browser) |
| `complete` | `{ id?, code? }` | see below |
| `cancel` | `{ id? }` | `200 { ok: true }` (always opaque) |
| `resend` | `{ id? }` | `200 { notified: bool }` |

`request` = `{ id, ref, status, expiresAt, serverNowMs, matchNumber?, employee: { name, email }, company: { key, name }, device: { label }, codeActive, reason? }`. `status`: `pending`, `approved`, `denied`, `cancelled`, `expired`, `completed`. `label` example: `Chrome / Android Tablet #GTAU23` (display only, never identity). `matchNumber` is shown while pending or approved.

`complete`:
* without `code`: needs the phone approval. Pending answers `200 { status: "pending", request }`.
* with `code` (6 digits): the device code shown on the approver's phone.
* success: `200 { status: "completed", user, session_id, permissions: { role, companies }, method: "phone" \| "code", device: { label }, company }` + session cookie (with `edg`). Never sets general trust, never a token for a browser.
* `user` has the personal sign-in shape: validated `custom_perms` (an object, or `null` when empty or invalid), PIN and face samples redacted (`pin_redacted`, `face_redacted` flags only). Unlike personal sign-in, `face_thumbs` is never included. Recovery answers with the same shape.
* account switch: if the browser presented a verified session (another employee, or anyone), a successful completion ends exactly that session (and its step-up receipt), as a normal sign-in does. Other sessions of either account and the earlier employee's grant are untouched. A completion that loses its claim (denied, expired, cancelled, raced) leaves the presented session alone.
* lost answer: repeat `complete` from the same browser within 5 minutes returns the same `session_id` with `recovered: true` while the grant is still valid; otherwise `409 already_completed`. Recovery never ends the recovered session; if the browser still presents an earlier verified session, that one is replaced as above.
* recovery ends for good on this browser as soon as any later sign-in succeeds there: PIN, Face ID or both, Owner seat preview, Authenticator code or personal push, passkey, or another employee completion. It is keyed on the browser key only, whatever session cookie the browser holds (or lacks), so on a shared tablet a later user can never replay an earlier request `id` to obtain that person's session (`409 already_completed`, no session). The newest completion stays recoverable until the next sign-in. Other browsers and all grants are unaffected. If the close cannot be recorded the sign-in is refused (`503 sign_in_unavailable`, retry).

### 4.3 `GET /app/api/auth/me` (changed)

A grant session adds `employee_device: { granted: true, label, nickname, company, approvedAt, expiresAt }` and reports `browser_trusted: true`. A grant session presented without its browser key, or whose grant is no longer valid, reads as signed out.

### 4.4 Sign out

`POST /app/api/auth/logout` ends that session only; the grant stays.

## 5. Phone API (approver's Authenticator)

`POST /app/api/auth/totp`, cross-origin allowed for the Authenticator origin, signed like the existing push actions: `sig = HMAC-SHA256(approver TOTP secret, message)` hex, `ts` within 60 s, single-use `nonce` (12 to 80 of `A-Za-z0-9_.:-`). Body always has `action, accountEmail, deviceId, ts, nonce, sig`. The signing phone must be a paired phone (`push_register`ed) of an Owner seat, else `403 not_paired`.

| `action` | Extra fields | Message signed |
| --- | --- | --- |
| `emp_pending` | | `bhf-emp-pend-v1\|isabi\|{acct}\|{deviceId}\|{ts}\|{nonce}` |
| `emp_respond` | `requestId, decision: approve \| deny \| code, choice` | `bhf-emp-resp-v1\|isabi\|{acct}\|{deviceId}\|{requestId}\|{decision}\|{choice}\|{ts}\|{nonce}` |
| `emp_devices` | | `bhf-emp-dev-v1\|isabi\|{acct}\|{deviceId}\|{ts}\|{nonce}` |
| `emp_rename` | `grantId, nickname` | `bhf-emp-name-v1\|isabi\|{acct}\|{deviceId}\|{grantId}\|{encodeURIComponent(nickname)}\|{ts}\|{nonce}` |
| `emp_remove` | `grantId, mode: preview \| device \| session, sid?` | `bhf-emp-rm-v1\|isabi\|{acct}\|{deviceId}\|{grantId}\|{mode}\|{sid}\|{ts}\|{nonce}` |

`{acct}` is the lower-cased `accountEmail` as sent; `choice` and `sid` are empty strings when absent.

Answers:
* `emp_pending`: `{ requests: [{ requestId, ref, notifyRef, kind: "employee_device", status, paused, employee: { name, email, role }, company: { key, name }, device: { label, browser, platform, type }, credentialMethod, choices: [3 numbers], codeActive, codeExpiresAt, createdAt, expiresAt }], accountEmail }`. Lists only requests bound to this approver. Requests whose employee, policy or approver changed are cancelled and left out.
* `emp_respond approve`: `{ status: "approved" }`; wrong number: `401 { status: "denied", code: "wrong_number" }`. `deny`: `{ status: "denied" }` (also allowed after approval and before use). `code`: `{ status: "pending", code: "123456", codeExpiresAt, ref }`. Show the code once; it is valid for this request only.
* `emp_devices`: `{ employees: [{ employee: { id, name, email, role }, company, devices: [{ grantId, label, nickname, approvedAt, method, approvedBy, lastSeenAt, expiresAt, status: signed_in \| signed_out, sessions: [{ sid, device, method, signedInAt, expiresAt }] }] }] }`. Scope: companies whose policy names this approver, plus all policy companies for an Owner with companies All.
* `emp_rename`: `{ grantId, label, nickname }` (nickname cleaned, 40 chars; the label stays).
* `emp_remove preview`: `{ preview: { account, company, device, scope, sessions, pendingRequests } }`. `device`: revokes the grant, cancels its open requests and ends its sessions; other people on the browser keep theirs. `session`: ends one session (`sid` from `emp_devices`).

Push sent to every paired phone of the approver when a request starts. The encrypted payload holds exactly these three fields and no account identifier (no approver or employee email, seat id or name, no company, request id, reference or device label):

```json
{ "type": "bhf_emp_device_v1", "ref": "edn_<24 hex>", "expiresAt": 0 }
```

The lock screen shows a generic employee device request until `expiresAt`. The push names no account, so after unlocking the Authenticator calls `emp_pending` for each paired iSabi Owner account it holds and opens the request whose `notifyRef` equals `ref`. If no push arrives the Owner opens Requests (same call). Personal sign-in pushes (`bhf_auth_challenge`, `bhf_auth_test`) are unchanged and still carry `accountEmail`.

## 6. Owner web API (signed-in Owner session)

`POST /app/api/auth/employee-device`, role must contain Owner.

| `action` | Body | Notes |
| --- | --- | --- |
| `policy_get` | | `{ policy: [{ company, enabled, paused, pilotOnly, pilotUserIds, approver: { id, name, email, available }, updatedAt, updatedBy }], approvers: [{ id, name, email, paired }], defaults }` |
| `policy_set` | `{ company, enabled, paused?, approver_user_id, pilot_only?, pilot_user_ids? }` | Fresh step-up required. Approver must be an active Owner with Authenticator and a paired phone (`409 approver_unavailable`). Pilot ids must exist (`409 unknown_seat`). Open requests the new policy no longer covers are cancelled. |
| `devices` | | Same shape as `emp_devices`. |
| `revoke` | `{ grant_id, mode: preview \| device \| session, sid? }` | Preview without step-up; device and session need a fresh step-up. |
| `revoke_all` | `{ company }` | Fresh step-up. Rollback: pauses approvals (gate stays on), cancels open requests, revokes every grant of the company and ends their sessions. Audit kept. |

## 7. Errors

| HTTP | `code` | Meaning, client action |
| --- | --- | --- |
| 400 | `browser_cookie_required` | Browser does not keep cookies. |
| 400 | `ticket_invalid`, `code_invalid` | Malformed input. |
| 401 | `ticket_invalid` | Ticket expired, used or from another browser: sign in again. |
| 401 | `code_invalid` | Wrong device code, `attempts_left` given. |
| 403 | `employee_device_required` | Needs approval (login) or this path cannot request it (TOTP, push, passkey): use PIN or Face ID. |
| 403 | `employee_device_multi_company` | Seat in two gated companies: Owner must change the seat. |
| 403 | `denied` | Owner denied: sign in again to retry. |
| 403 | `not_paired` | Phone is not a paired Owner phone. |
| 404 | `not_found` | No such request or device in this scope. |
| 409 | `approver_unavailable` | No eligible approver phone (`retry: true`, same ticket can retry). |
| 409 | `material_change` | Employee, scope, policy or approver changed: request cancelled, sign in again. |
| 409 | `code_not_active` | No live code: ask the Owner to show a new one. |
| 409 | `already_completed`, `not_approved` | Request used, or not yet approved. |
| 410 | `expired`, `cancelled` | `reason`: `replaced`, `account_switch`, `browser`, `too_many_codes`, `policy_changed`, `device_removed`, `approver_unavailable`, `material_change`, `rollback`, `denied`. |
| 423 | `approvals_paused` | Approvals paused. |
| 429 | `rate_limited`, `too_many_open`, `code_limit` | Wait (`Retry-After`). |
| 503 | `employee_policy_unavailable` | Policy unreadable: fail closed, retry shortly. |
| 503 | `sign_in_unavailable` | Any sign-in on a browser holding an employee key, when closing earlier recovery could not be recorded: retry shortly. |

## 8. Storage and audit

Tables (created on the first policy save): `employee_device_policy`, `_tickets`, `_requests`, `_grants` (unique live grant per employee, company and browser), `_sessions`, `_audit`. Browser keys, tickets and codes are stored only as HMAC verifiers keyed from `ISABI_JWT_SECRET`. Audit events: `request_started`, `request_cancelled`, `phone_approved`, `phone_denied`, `phone_wrong_number`, `code_shown`, `code_failed`, `request_completed`, `grant_revoked`, `grant_renamed`, `session_ended`, `policy_set`, `revoke_all`, with request reference, employee, company, approver, actor, label, method and decision. Audit rows are not pruned (same as `override_audit`); finished requests older than 30 days are. No code, ticket, key, match number or face data is recorded.

## 9. Rollout and rollback

1. Deploy server with no policy (nothing changes; tables absent).
2. Ship the Authenticator and iSabi clients against this contract.
3. Pilot: `policy_set { company, enabled: true, approver_user_id, pilot_only: true, pilot_user_ids: ["<test seat id>"] }`.
4. Expand by clearing `pilot_only` after acceptance.
5. Rollback for a company: `revoke_all { company }` (keeps approvals paused, so access needing approval stays closed). Switching a policy off also stops every grant of that company; the employees then need the previous Authenticator path.

Old clients: a gated employee gets `employee_device_required` with a readable error and cannot open a session until the client is updated.

## 10. Known limits

* Employees in two or more gated companies cannot sign in (fail closed, section 3.5).
* While the policy is unreadable every non-Owner seat is refused, gated or not (section 3.6).
* Grant sessions cost about four extra D1 reads per protected request (grant, seat, policy, approver).
* PIN reset or Face ID re-enrolment requires fresh approval on every approved browser.
* Header-token (non-browser) use of a grant session needs the browser key cookie too.
* Live phone delivery and number matching on a real phone are not covered by this offline gate.
