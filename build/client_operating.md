# Client operating aggregates and publication control

**HOLD · Operating data withheld pending authorization · 19 December 2026**

The initial private inventory found no operating objects. Shipping this software does not authorize private activation, uploads or a live schema migration. This implementation is inactive by default. Any later pilot needs separate authorization for each of the two monthly waste values. Neither is approved today.

## Baseline and changes

- Site `0f442e8`, app `9c8aef6`. `wrangler.toml` binds private R2 `BUCKET` (`isabi-vault`) and D1 `DB` (`isabi-ledger`). `migrations/0001_schema.sql` includes tenant seeds, sessions, users and workbooks. There is no operating decision, reviewer grant or publication ledger. The app importer’s local SQLite approvals govern only its rehearsal.
- At 19.10.0 the reader trusted reference strings and a mutable `clients/<tenant>/operating/current.json` pointer. Only payroll checked ancestry, using at most six cached ancestors. The new reader ignores that pointer and all v1 approvals. It exports only `loadClientOperating(env, tenantSlug, access, doc)` from `functions/_lib/client_operating.js`. Its shared read and validation logic lives in `functions/_lib/client_operating_ledger.js`.
- `functions/_lib/client_portal.js` verifies access, passes the **unscoped** snapshot, suppresses operating rows for active workbooks and includes visible rows, tenant, session, public access and workbook state in the snapshot ETag. The reader has no write route. Other portal features write D1 and R2. The emergency deploy workflow describes a credential with Pages, R2 and D1 edit rights. These bindings and credentials provide no separation for a candidate author. Actual production grants still need verification.

## Authority boundary

Use the existing D1 database as the trusted record, with **one append-only table** and one private operator tool outside the deployed site. Keep the edge read-only for operating data. No HTTP mutation, generic table access, client upload, runtime DDL or approval supplied via request, bucket or candidate. Keep the table outside `d1_store.js` write allowlists, seed sync and exports.

| Principal | Permitted action |
|---|---|
| Candidate author | Prepare untrusted bytes offline. No production storage, reviewer, deployment or operator credentials. |
| Owner | Authorize enrollment and individual, scoped reviewer grants and withdrawals through the custodian. |
| Finance | A named Finance approver with a current explicit grant for this tenant and scope decides one exact row at a time. A portal Controller, Admin, Owner or platform owner role alone grants no approval rights. |
| Independent custodian | Authenticate the author and reviewer from separate controlled channels, verify the owner mandate and signed Finance record against the frozen sources, then record the evidence digest and opaque principal IDs privately. Stage, validate and commit through the tool. Never derive a decision from submitted rows. |
| Reader | Recheck recorded authority and decisions at each read. Only project authorized aggregates into `operatingRows`. |

The custodian, deployed code and privileged D1 administrators are trusted. Human signature and identity verification at intake is an explicit operator control. D1 records the attestation. It cannot establish a real signature from an ID. Require distinct author, approver and custodian principals and independent credentials. Bind the intake author to the exact package digest in the private publication receipt. If the writer can edit D1, change the deployment, impersonate a reviewer or replace retained objects, stay closed until those rights are separated. Do not issue a general cloud token to Finance or a candidate author.

### Inactive installation and recovery

Without a deployment-controlled tenant entry in `env.OPERATING_ROOTS` (JSON mapping slug to pinned genesis event hash), return `[]` before accessing operating storage. Missing tables, mismatched roots, unreadable trust state or unknown inventory also close the feed. No schema changes for inactive software. `build/deploy_cloudflare.py` reapplies `0001_schema.sql` even on `--pages-only`. `build/client_operating_schema.sql` is a test fixture only. It supplies the event table, uniqueness constraints and append-only triggers to in-memory SQLite. A production migration needs separate approval. No auto-create or auto-enroll.

Before enabling any tenant, the release owner must recheck inventory and permissions, reconcile any unexpected legacy history privately, verify the ledger and recovery copy, and obtain separate release and data authorization. Never infer approval from v1, auto-convert its strings or fall back to its pointer. Preserve any discovered objects and keep that tenant off pending reviewed reconstruction. Keep `current.json` absent, including through software rollback. Disable enrollment at the reader before downgrading and verify the older reader has no usable pointer. Retain the ledger and versions. A privileged database restore can erase a suffix undetectably from inside that database. Freeze reads and writes across restores and reconcile to the independently retained latest receipt before resuming.

## Version and decision format

Encode version bytes as compact UTF-8 `JSON.stringify` output with unique keys and no BOM, trailing newline or extensions. The parser requires an exact round trip. Hash exact version bytes with SHA-256 (lowercase hex). Retain the 4 MiB and 20,000-row ceilings. Resolve the key from the verified route tenant and hash only. A v2 package is a full replacement. Its only keys are `schema` (`isabi.client_operating.version/2`), `tenant_slug`, `companies` (nonempty list of unique snapshot entity keys covering every row), `supersedes` (latest publication hash or first null) and `rows`. No approval flags. Each row has exactly the following fields, plus `platform` only for channels.

Synthetic August candidate row and **separate** trusted decision body, shown with a fictional manifest digest. `decision_rev` is the tenant ledger revision of that decision.

```json
{"entity_key":"co","site":"s1","month":"2030-08","feed":"stock","currency":"KWD","units":{"waste":0},"source_sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","decision_rev":4}
```

```json
{"tenant_slug":"sample","entity_key":"co","site":"s1","month":"2030-08","feed":"stock","currency":"KWD","units":{"waste":0},"source_sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","reviewer":"fin1","grant_rev":1,"status":"approved"}
```

The following synthetic September decision is too broad for a waste-only policy. Reject it even for a candidate containing only `{"waste":12345}`.

```json
{"tenant_slug":"sample","entity_key":"co","site":"s1","month":"2030-09","feed":"stock","currency":"KWD","units":{"food":50000,"waste":12345},"source_sha256":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","reviewer":"fin1","grant_rev":1,"status":"approved"}
```

1. The logical key is `[tenant_slug, entity_key, site, month, feed, platform-or-null]`. Use exact, unpadded identifiers (1–64 characters, no wildcard), a unique store-to-company mapping in the isolated client snapshot, service month `YYYY-MM`, company default currency and channel platform `^[a-z][a-z0-9_]{0,31}$`. Reject duplicate logical rows even with different revisions or currencies. Policy in the trusted enrollment enumerates permitted keys, currencies and **exact** metric sets. No tenant-specific rules in shared JS.
2. `units` is a nonempty map of canonical safe integer tokens in minor units. `orders` uses whole counts. Use the approved scale pinned to the policy, 0, 2 or 3 (synthetic KWD 3, SAR 2, counts 0). Convert source decimals exactly, reject excess precision, unsafe ranges, exponent notation, strings, nulls, duplicate keys and lossy output. No tolerance, FX or rounding. Zero survives. Missing stays missing. Stock allows `food, packaging, waste` and channels `fees, sales, orders, net, promotions, bank, base` only under matching policy. Counts are nonnegative integers. Reconciliation tolerances never authorize publication.
3. The custodian freezes one manifest per key and revision from independently verified inputs. Hash the canonical UTF-8 JSON array `[key, sourceRevision, sortedInputDigests, mappingDigest, importerDigest, definitionDigest, bookedSeedDigest]` (compact JSON, fixed field order, nonempty unique SHA-256 inputs). Record it in a source event. Archive originals privately. Require increasing source revisions per key and pin the source and decision in the immutable version bytes. A source change, even with identical values, requires a new revision and digest, immediately superseding that key’s previous source. Never repoint a source ID. An unverified or withdrawn source blocks its row. Changes outside the frozen archive require the custodian to record withdrawal or restage. The edge cannot observe private files.
4. Resolve the unique latest decision for the key, requiring the exact pinned revision, `approved` status and current source. Verify reviewer identity, active Finance grant at issue and now, exact grant revision, scope, separation of duties and evidence receipt. Resolve grants from owner-authorized ledger events. Deny expired grants or decisions (`expiresAt` is optional UTC epoch milliseconds) and reject conflicting decisions unless the new one explicitly supersedes the prior decision revision. A hold, revocation, replacement, changed grant or ambiguity denies the row. A re-grant never revives an old decision. Match key, currency, source and complete metric names and values against the decision, and names against policy, in both directions. Never merge decisions or strip extras. Reject even matching broad submissions under narrow policy.
5. **Promotion is all or nothing.** Any failed row rejects the entire candidate without a head change. **Read each decision independently.** A missing or invalid September decision, extra food or packaging in either submission or approval, or changed September source removes all September metrics for that key. Valid August remains. With exact September waste approval, `12345` yields `12.345`. Never use a predecessor to fill gaps. Structural failures (malformed envelope, unexpected fields, duplicate keys, tenant/site isolation failure, invalid types), broken history or inability to establish a consistent ledger return `[]` for the package. Distinguish a missing approval for one key from a failed ledger read.

## Transaction and history

The `client_operating_events` columns are tenant slug, integer revision, previous event hash, kind, latest publication (`head`), selected version (`served`), private body and event hash. Primary key `(tenant_slug, rev)`, unique `(tenant_slug, event_hash)` and unique published hash per tenant for publish events. Require immutable inserts, reject updates and deletes. Hash the compact UTF-8 JSON encoding of `[tenant_slug,rev,prev_hash,kind,head,served,body]` with recursively sorted object keys. Include authenticated actor, evidence digest and time in the body alongside the event payload. Keep originals, signatures, personal details and file paths out of the ledger, bucket, logs and responses.

- A separately authorized `init` at revision 0 pins policy and records verified absence, with null previous hash, head and served. Exactly one genesis. Missing history never creates one. The first `publish` explicitly records `first:true` and null predecessor only against this empty publication history. Every subsequent publication records `first:false` and the exact prior head.
- Grants, withdrawals, sources, decisions and tenant holds append revisions without moving either version. A publish atomically records an approved receipt with the predecessor, author, package hash and validated decision references and sets both head and served to the new hash. Rollback appends a revision changing only served to a verified published member or null for absence. Require current eligibility of every target row before restoring. A superseded source or withdrawn approval requires a new reviewed publication or a return to absence. No arbitrary R2 target, automatic fallback or history truncation.
- After publishing A and B, restore A. State is `head=B, served=A`. C must cite B. Restoring absence still leaves B as head. A transaction prepared before either restore is stale even if the same hash is served again.

The custodian stages immutable bytes once at `clients/<tenant>/operating/versions/<sha256>.json` and reads them back. Rehash and revalidate the exact candidate, trusted baseline, decisions and full history at commit, even after a successful dry run. No cross-store transaction is assumed. Only the ledger can publish. An interrupted or losing upload is inert. Restrict overwrites and deletes, and reverify on reads.

### Private validation and commit

`build/client_operating_operator.mjs` exports `createOperatingOperator({env,tenantSlug,author,custodian,evidence})`. It is a library, with no credential loader, network client, public write binding or automatic migration. Supply a trusted primary D1 adapter, R2 binding and pinned roots. The caller must authenticate the custodian and the package author separately. The async callback `evidence(kind,payload,{tenantSlug,custodian,before})` must verify the independently signed mandate, source record, decision or action, including the exact package hash on promotion. It must reject on uncertainty and return a lowercase SHA-256 receipt digest on success. Only the offline fixture synthesizes receipts. The production custody adapter has not been provisioned.

- `init(policy)` returns the genesis hash for independent pinning. The custodian must verify absence across the full inventory separately. The tool checks absence of the old pointer and a prior ledger. Never reinitialize after a restore.
- `record(kind,payload,expected)` appends a grant, revoke, source, withdraw, decision or terminal hold. Payloads are respectively the grant object, `{grantRev}`, `{manifest}`, `{key}`, `{decision,priorRev}` and `{}`. The first decision uses null prior revision. These are intake records. An overbroad or unauthorized decision is ineligible even if recorded.
- `stage(Uint8Array)` performs a conditional create and readback. Save `state()` before validation, pass that same expected state to `check` and `promote`, and inspect the result. A check is advisory. The guarded mutation replays history and validates again. An empty replacement or rollback to null removes visibility while keeping ancestry. A rollback to a hash requires a verified, currently eligible version.
- Each mutation uses one conditional insert. After initialization the insert selects the current tenant row only if its revision, event hash and head equal the expected values and its revision is still the tenant maximum. Publication and rollback also require matching registered seed hash and R2 key and no workbook row. Receipt, head and served selection commit in that single row. The exact SQL is in the operator library.

Require exactly one inserted row. Apply the same latest-revision, event-hash and head guard to **all** post-init mutations, including rollback and revocation. A withdrawal must remain possible with missing R2 or an active workbook. Keep enrollment policy fixed for the pilot. A stale attempt must reload, revalidate and obtain a fresh expected state. Never silently rebase. On uncertain commit, look up the event hash and reconcile before retrying. No separate pointer write, process lock or multi-statement sequence that can commit a receipt after a zero-row guard.

### Read algorithm

1. Use a fresh primary-consistent D1 view per request. Verify pinned genesis, contiguous revisions, event hashes, permitted transitions and receipt bindings through the latest event. Reconstruct every publication from genesis, requiring approved publication receipts, exact predecessor links and a served member or explicit absence. Re-fetch and hash **every** published object, including those after the rollback target. Recompute the decision and source reference digest. Recheck each version against the authority, seed digest and decision revisions recorded at publication time, then evaluate the selected version against current authority. A tenant hold or a missing, held, changed, foreign, cyclic, skipped, reset or unverifiable publication closes all operating feeds. A later row withdrawal preserves the original publication receipt and blocks that row wherever served. Apply the same checks before promotion and rollback.
2. Verification covers up to 16 publications and 8 MiB of aggregate version bytes, 256 events and 1 MiB of aggregate event bodies. Overflow fails closed. The operator reserves the last event and 1 KiB for a terminal hold. Stop early for capacity review. Unpin the tenant to shut down immediately if storage fails. No suffix truncation or isolate cache.
3. Compare the actual baseline content digest with the registered seed and source binding. The portal hashes the loaded text when roots are configured. The reader and operator independently fetch raw `clients/<tenant>/seed.json` bytes (32 MiB limit), check `client_tenants.r2_key` and `sha256`, and parse the isolated client baseline. The reader requires the same unscoped document the portal loaded. Require confirmed absence of a workbook overlay. A lookup error closes operating data. Re-evaluate served rows against current decisions and verified access. Re-read the latest revision, hash, seed and workbook state from the primary after object reads. On drift restart once from fresh state, then fail closed. This last successful check defines the read snapshot.
4. Preserve the single reader export and return a fresh sorted array or `[]` without throwing or writing. Require `ok === true`, route/access/document tenant equality, `accountType:"client"`, `isolatedFromOwnerApp:true` and a nonempty entity grant. Permit platform owner or client seat Owner, Admin, Executive, Controller or Viewer only within allowed entities (`*` for all). Sort by entity, site, month, feed and platform. Return only `{entity_key,site,month,feed,currency,metrics,platform?}`, with numeric metrics. No decision, source, history, identity or diagnostic fields. Leave booked P&L, prime cost, detail and workbook data unchanged.
5. Revalidate session, current role, scope and operating visibility **before** testing `If-None-Match`. Hash the visible response and effective access including tenant, user, mode, role, entity set and capabilities. Keep `private, no-store`. Return fresh 200 with reduced or empty rows on loss of visibility, 401/403 for denied access. Only identical authorized representations qualify for 304. The snapshot uses a `cs2` ETag. Detail keeps `cd1` with an identity and access hash.
6. Refresh open portal views every 60 seconds and recheck on tab return, history restoration and reconnect. Withhold unverifiable views and discard replies from a previous page or sign-in. Clear the drawer, report previews and other sensitive content on loss of access. Before each portal print or export, require a fresh server check for the same identity, access and displayed figures. If the figures changed, review the redrawn report and start the action again. Use the portal controls for printing.

## Separate branch comparison projection

**Off by default. No live enrollment, migration, release, upload or deployment is authorized.**
The operating-only API above stays unchanged. The snapshot handler uses
`client_operating_snapshot.js` to replay the same ledger once, validate every
retained publication, confirm the registered baseline and workbook state and
apply current Finance decisions. The separate reader in
`client_operating_reconciliation.js` can further restrict that eligible set.
It cannot add an ineligible key. The site provides no writer for comparisons.

### What may substantiate a comparison

The following private keys extend the existing v2 exact schema. The operating
ledger policy must explicitly include each new key at enrollment. Older
stock-only and channel-only enrollments acquire no new branch evidence.
Extending an already pinned genesis in place is forbidden. Keep such tenants
off pending a separately reviewed enrollment and history preservation plan.

| Metric | Required feed and unit | Official monthlyStorePnl field | Public owner |
|---|---|---|---|
| sales | branch_sales.sales | sales | Operations |
| orders | branch_orders.orders | orders | Operations |
| food | stock.food | food_cost | Inventory |
| packaging | stock.packaging | packaging | Inventory |
| waste | stock.waste | waste | Inventory |
| settlement | withheld until a whole-branch settlement control exists | none | Finance reserved |

Both branch feeds have null platform in the key, omit the platform property
and carry one extra private `evidence` object in the candidate **and** the
independent exact Finance decision. The decision must reproduce the approved
evidence, amount and source digest. Each branch key requires its own versioned
source manifest. The reader verifies the following fields.

- `source_type` is `micros.daily.v1` with `basis=net_sales` for sales or
  `completed_orders.daily.v1` with `basis=completed_orders` for orders.
  Require `scope=all_centers_all_shifts`, local `timezone`, business
  `cutoff` in HH:MM and a real ISO `source_date` at or after month end.
- `days` contains exactly one ordered `{day,type,sha256,units}` record per
  calendar date. Require a distinct original per date and exact equality to
  the source manifest's input digest set. Each type matches the source type
  except an explicit zero `signed_closure`. At least one actual report is
  required. Daily integers must sum exactly to the monthly units. KWD uses
  scale 3, SAR scale 2 and completed orders scale 0.
- The parent must verify the original reports, signed closures, local cutoff,
  center and shift completeness, lineage and metric definitions independently.
  The ledger verifies recorded authority and consistency. It cannot establish
  that a mislabeled private file is genuine. Never manufacture a completed
  order source from checks, guests or the MICROS sales report. Never round
  partial coverage up to a complete month. A correction to any input,
  mapping or rule requires a new manifest revision even at the same value.

Neither branch feed is emitted in `operatingRows`, used as a channel,
merged into the seed, or supplied to margin calculations. An ordinary
platform sales, order or bank row cannot substantiate branch coverage,
even when it ties exactly. The reader also rejects reuse of a known
platform or other branch feed's report digest in the served population.
Settlement stays suppressed. A single payout, platform subtotal or bank
credit cannot establish complete branch settlement. Payroll remains closed.

### Independent authorization and activation boundary

1. Require the existing pinned operating root, exact current source and
   Finance decision, validated publication history, active served version,
   unmodified registered seed and confirmed absence of a workbook. No
   fallback pointer or client-supplied authority qualifies.
2. Separately authenticate a comparison reviewer. The custodian records a
   ledger `grant` with role `reconciliation` and exact non-channel policy
   scopes. An independent authorizer reviews that grant and the custodian
   records a second grant with role `reconciliation_countersign`, the same
   ordered scope and `forGrant` equal to the first grant revision. Both must
   be current and unexpired. Use distinct principals and independent credentials
   for author, custodian, Finance, reviewer, countersigner and receiving seat.
   Verify owner mandates and signed evidence outside the candidate channel
   before recording either grant. Neither grant alone releases any data.
3. Independently check the exact proposed output against frozen evidence,
   booked cells, source revisions, approved rules and disclosure permissions.
   The reviewer approves one full seat release. The release owner independently
   verifies the signed records and pins the digest of the exact authorized
   canonical bytes. Never compute a production pin from a submitted candidate,
   a bucket pointer or an unverified database row. Keep deployment rights
   separate from candidate writers, reviewers and the private D1 custodian.
   Stay disabled if these identities or independent channels cannot be verified.
4. The optional, separately controlled D1 relation
   `client_reconciliation_releases(tenant_slug,user_id,role,revision,body)`
   must be append-only, unique and strictly increasing by revision per
   tenant, seat and role. Require primary reads, immutable retention and
   independently retained latest receipts. Only a synthetic in-memory table
   exists in the test. No schema installation, request mutation or operator
   for this relation is included. The original operating events remain in
   their own ledger.
5. `RECONCILIATION_ROOTS` is a deployment-controlled JSON mapping from tenant
   to a map of seat keys to release pins. The seat key is SHA-256 of UTF-8
   `JSON.stringify([tenant,userId,role])`. The pin is lowercase SHA-256 of
   the canonical UTF-8 release body. Both the pin and the matching latest
   D1 record are mandatory. A flag, role, proof string or candidate assertion
   cannot enable this. Only active signed client seats with explicit Admin,
   Executive, Controller or Viewer permission qualify. Platform-owner access
   conveys no comparison authority. Recheck current D1 session, role, allowed
   entities and latest release before projection.

The exact release fields are `schema` (`isabi.reconciliation/1`), `tenant`,
`user`, `role`, `revision`, `expiresAt` (UTC milliseconds), `publication`
(served version digest), `servedRev` (latest publish or rollback event
revision), `seed` (booked source digest), `reviewer`, `grantRev`,
`authorizer`, `authorizerRev` and `items`. Use canonical JSON with sorted
object keys, at most 256 items and 262144 UTF-16 code units. Each item has
exactly `entity,platform,sourceHash,sourceRevision,decisionRev,field,booked,proof,row`.
Platform must be null. Bind the exact approved evidence manifest and revision,
Finance decision revision, official field and numeric value or null, and private
parent evidence receipt digest. The entire public row is inside the pin.
Reject ambiguous site IDs, duplicate cells, wrong currency, stale references
and duplicate public keys. Missing official fields require a unique booked
branch-month row and explicit null approval. No missing value becomes zero.

Withdraw by removing the independent pin and appending a higher tombstone
revision with null body. Never delete history or restore an old pin. Revoke
either grant or withdraw the source to stop the associated rows. A new
publication or rollback changes `servedRev`, so even a previously served
digest needs fresh authorization. The reader never tries an older release.
Freeze access across database restores and independently reconcile the latest
receipts before resuming. A privileged rollback of both trust stores cannot
be detected solely by the reader.

### Public response and verification

Every daily report digest must belong to one registered scope throughout ledger history. Check superseded and withdrawn manifests, including scopes omitted from the current version. Case variants of the same principal cannot fill separate Finance, author and custodian roles.

Recheck the seat and snapshot on tab return while operating figures, comparisons or an open review are present. A changed snapshot clears open review files. A detail refusal cancels a waiting print or CSV export and starts a session check. Unknown workbook state returns 503 with no-store, including conditional requests.

Only top-level `reconciliationRows` on the snapshot carries comparisons.
Denial or inactive configuration returns an empty list. The exact row keys
are `status,reason,owner,branch,period,metric,difference,currency,coverage,source_date`.
Branch is the unique site_id. Coverage contains only `covered_days` and
calendar `expected_days`. Currency is KWD or SAR, null for orders.
Verified and Discrepancy require full coverage and an ISO source day.
Recompute the signed original evidence-minus-booked difference in exact
minor units and match the approved decimal text, with zero spelled `"0"`.
CFO reported and Unavailable require null differences. The private reviewer
must establish any documented adjustment or rule and the resulting status.
No private history, source fields, totals, hidden counts or approval IDs are
projected. Recompute the ETag from scoped visible data, current effective
access and visible comparisons before a conditional response. Do not use
private release revisions or hidden decisions as validators.

Run `node build/verify_client_reconciliation.mjs` for synthetic signed Edge
requests covering authorization, independent MICROS and orders evidence,
platform exclusions, conditional access, correction, revocation, workbook
suppression, rollback and tampering. This is an offline check only.

## Payroll is closed

Reject production candidates containing `pay`. No operating response can supply payroll for any role, including through rollback or conditional revalidation. The portal also removes embedded `operatingRows` from seed, workbook and detail documents. This leaves booked labour lines untouched. No runtime flag, grant, environment switch, query parameter, alternate export or fixture object can enable it. Keep any enabled simulation entirely under `build/`, outside the deployed import graph.

For synthetic disclosure tests only, require separate Finance and independent human disclosure decisions bound to the exact evidence and release scope. Keep contributor sets private. Examine all prior releases, months, revisions, filters, totals and components including due and overtime. Test unchanged headcount with membership swaps, changes of one to four, small groups, unsafe differences and a safe disjoint control. Require at least five contributors per released group and component. Suppress any totals or combinations permitting subtraction, and suppress on missing evidence. Sufficient headcount alone never clears a release. The simulator conservatively excludes any group intersecting another group unless the two inputs are exact repeats. Its conclusions depend on exhaustive synthetic group inputs and cannot establish actual disclosure safety. Keep the previous full-scope Owner/Admin or platform-owner restriction in this simulation.

## Shared synthetic interface and acceptance

The site supplies `isabi/build/client_operating_fixture.mjs`. The paired app test imports `createOperatingFixture` from that file using the existing paired-site path resolution in `isabi-app/build/client_imports/controls/test_publication.mjs`. Use a fresh in-memory SQLite D1 adapter with real constraints and a byte-preserving R2 double per case. Reuse the same validation, guarded SQL and reader as production. No mocked decision outcome or privileged argument to the edge export.

| Async call | Contract |
|---|---|
| `createOperatingFixture({tenantSlug,doc,policy,author,custodian})` | Creates pinned genesis, synthetic baseline and isolated stores. `f.seedHash` is the SHA-256 of the encoded synthetic baseline for manifest construction. `policy` is an array of `{key,currency,scale,names}` using the logical key tuple. No default grants, decisions or versions. |
| `f.grant({reviewer,role,scope})`, `f.source(manifest)`, `f.decide(body)` | Separate trusted setup. Return grant revision, manifest digest and decision revision respectively. Use `role:"finance"` and explicit policy entries for scope. Supply the manifest array and literal decision fields independently of candidate bytes. Pass `f.decide(body, priorRev)` for explicit replacement, including `held` or `revoked`. The fixture may seed an overbroad decision for rejection tests. `f.revoke(grantRev)` withdraws a grant. `f.withdraw(key)` retires a source and `f.hold()` freezes the tenant. |
| `f.state()`, `f.stage(version)` | Return `{rev,eventHash,head,served}` and the exact byte hash respectively. Stage stores bytes only. Pass a full v2 object or raw `Uint8Array` for malformed inputs. |
| `f.check(hash,expected)` | Non-mutating private validator. Returns `{ok,code,eligible}` with eligible logical keys for testing the shared row filter on a rejected package. No partial publish. |
| `f.promote(hash,expected)`, `f.rollback(hashOrNull,expected)` | Require the complete prior state. Return `{ok,code,state}`. Codes `ok`, `stale`, `history`, `schema`, `decision`, `pay` or `unavailable`. On rejection inspect unchanged state, allowing a concurrent winner. |
| `f.read(access)`, `f.env` | Call the real reader with the fixture’s bindings, tenant, access and unscoped doc. Use bindings directly in portal integration. Test-only `f.corrupt({store,key,bytes})` replaces or removes (null) a version (`"r2"`, hash) or an event (`"d1"`, revision) outside normal writes. `f.close()` closes SQLite. |

For disclosure cases only, the same build fixture exports `evaluateSyntheticDisclosure({releases,proposed,finance,disclosure,access})`. Each release is a list of `{key,component,units,members}` groups with stable fictional member IDs. Include every filterable union and component, including overtime. Supply independent decision records with distinct grants for the proposed groups and their evidence digest. Return only allowed `{key,component}` pairs. For example, exchanging one member in a group of six fails despite unchanged counts. Separately approved disjoint groups of six with no unsafe combinations can pass. This helper cannot produce a portal response. Use `{reviewer,status:'approved',evidence:disclosureDigest(releases,proposed),grant:{reviewer,active:true,role,tenant}}` with different reviewers and roles `finance` and `disclosure`. The helper cannot detect omissions from the supplied history.

For a runnable single-row example see `build/verify_client_operating_portal.mjs`. In `build/verify_client_operating_edge.mjs` the two-month case supplies separate literal decisions and candidate units. It checks waste-only zero, rejection of broad September approvals and extra fields, corrected approval, and independent suppression after a source change. The fixture’s `f.env` can be used with the actual request handler. Never import build fixtures into deployed code.

### Offline checks

Run from the site root with Node 22.15 or compatible Node with built-in SQLite.

- `node build/verify_client_operating_edge.mjs` covers the original reader safety cases with enrolled positive controls, v1 refusal, scoped access, exact amounts and authority, changed source and revoked decisions, warm history corruption through rollback, an insert barrier racing two promotions, rollback and withdrawal races, and isolated disclosure tests.
- `node build/verify_client_operating_portal.mjs` uses signed synthetic sessions and real in-process API requests. Check 200/304, changed role with unchanged rows, reduced entity scope, rollback, workbook precedence and lookup failure, seed drift, withdrawal, revoked or mismatched seats and expired sessions.
- `node build/verify_client_portal_edge.mjs` exercises the existing portal, including the inactive path with no operating table. No browser is needed for these suites.

From the paired app root, run `python -B build/verify_margin_publication.py` for Python discovery, publication history, exact decisions, disclosure and waste cases. Use `node build/verify_waste_journey.mjs` for the isolated headless check. Run `node build/verify_client_session.mjs` and the operating and margin journeys when the reader or portal changes. Keep payroll-positive assertions in the simulation only.

The SQLite tests exercise actual single-statement guards on a shared in-memory connection. They do not certify distributed D1 behavior, object retention, storage limits, permissions, signed human intake, backup recovery or live sessions. Verify those separately before activation. Cross-store consistency relies on immutable R2 versions and controlled seed replacement. Any verification failure withholds operating data.
