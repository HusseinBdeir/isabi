# Client operating aggregates: private read contract

Module `functions/_lib/client_operating.js`. Test `node build/verify_client_operating_edge.mjs` (synthetic fixtures only).

The module only reads, never writes and never throws. It returns `[]` unless every rule below holds. It needs no D1 table or migration.

## Interface for the parent

```js
import { loadClientOperating } from './client_operating.js';
const operatingRows = await loadClientOperating(env, tenantSlug, access, loaded.doc);
```

- `access` is the object returned by `extractAndVerifyClientAccess`, unchanged.
- `doc` must be the **unscoped** tenant snapshot (`loaded.doc`), not `scopeClientSnapshotForAccess(...)`. Site checks run against every company in the version. A scoped doc fails them, so the caller gets `[]`.
- The result is already scoped to the caller, so put it in the snapshot body as `operatingRows`. Add a hash of `JSON.stringify(operatingRows)` to the ETag input. Rows are sorted deterministically, so the hash only changes when the caller's visible data changes.
- The module has one export and no write endpoint.

## Storage: private `env.BUCKET` (`isabi-vault`)

| Object | Key | Mutable |
|---|---|---|
| Current pointer | `clients/<tenant>/operating/current.json` | Yes. It is the only mutable object. |
| Approved version | `clients/<tenant>/operating/versions/<sha256>.json` | Never. It is content-addressed. |

`<sha256>` is the lowercase hex SHA-256 of the exact stored bytes. The server re-hashes every read and rejects any mismatch. The tenant segment comes from the verified route slug, never from the pointer, so one tenant can never read another tenant's prefix.

### Pointer: exactly these keys, at most 1 KiB

```json
{"schema":"isabi.client_operating.pointer/1","tenant_slug":"<tenant>","version":"<64 lowercase hex>"}
```

### Version: UTF-8 JSON, at most 4 MiB and 20,000 rows, exactly these keys

| Key | Rule |
|---|---|
| `schema` | `"isabi.client_operating.version/1"` |
| `tenant_slug` | Equals the route tenant. |
| `companies` | A non-empty list of unique entity keys. Each must be a `doc.entities[].key`. This is the approved company scope. |
| `state` | `"approved"`. Every other state is refused. |
| `finance_signoff` | The explicit finance sign-off reference. `^[A-Za-z0-9][A-Za-z0-9._:-]{2,63}$`. It is never returned. |
| `disclosure_review` | The independent disclosure review reference, in the same format. It is required when any `pay` row exists. Otherwise it is `null`. It is never returned. |
| `supersedes` | The hash of the version that was most recently live, **including a rolled-back one**. Use `null` only for the first version. |
| `rows` | An array of row objects. |

### Row: these keys only

| Key | Rule |
|---|---|
| `entity_key` | Listed in `companies`. |
| `currency` | Three uppercase letters matching the company default currency. Amounts must be in this native currency. |
| `site` | Equals a `doc.stores[].site_id` whose `entity_key` is this row's `entity_key`. Shared or unallocated buckets cannot be published unless the snapshot lists them as a store of that company. |
| `month` | `YYYY-MM`, service month. |
| `feed` | `stock`, `pay` or `channels`. |
| `platform` | Required on `channels` and forbidden elsewhere. `^[a-z][a-z0-9_]{0,31}$`. |
| `metrics` | An object containing only the feed's metric names. Each value is a finite JSON number or `null`. `null` means "not available" and is omitted from the response. |

| Feed | Metric names |
|---|---|
| `stock` | `food`, `packaging`, `waste` |
| `pay` | `cost`, `workers`, `due`, `overtime`, `overtime_workers` (input only) |
| `channels` | `fees`, `sales`, `orders`, `net`, `promotions`, `bank`, `base` |

`(entity_key, site, month, feed, platform)` must be unique, so a summary never sits beside its components. Never put names, staff details, file names, sheets, row numbers, parser versions, reviewer identities, raw review content, exceptions or reasons in a version. Any unknown key at any level refuses the whole version.

## Response

The response is a plain array sorted by `entity_key, site, month, feed, platform`. Each row looks like this:

```json
{"entity_key":"…","site":"…","month":"2026-09","feed":"channels","currency":"KWD","metrics":{"sales":400,"orders":37},"platform":"aggregator_a"}
```

Only finite metrics are included. Rows with no remaining metric are dropped. `platform` appears on channels rows only.

## Access

| Caller | `stock`, `channels` | `pay` |
|---|---|---|
| `platform_owner` | Allowed entities | Yes, with `*` scope |
| `client_seat` Owner or Admin with `*` scope | All companies | Yes |
| `client_seat` Owner or Admin with listed entities | Listed entities | No |
| `client_seat` Executive, Controller or Viewer | Allowed entities | No |
| Any other role or mode, `ok !== true`, a different `access.tenantSlug`, or empty `allowedEntities` | Nothing | Nothing |

## Pay disclosure controls

1. A version with pay rows and no `disclosure_review` is refused entirely.
2. A pay row is served only when `workers` is an integer of at least 5. Smaller or missing groups are dropped.
3. **Version differencing.** The server follows `supersedes` for up to 6 ancestors. Each ancestor must exist, match its hash, belong to this tenant and be approved. A pay row is dropped when any ancestor has the same key with an integer `workers` of at least 5 and the change is 1 to 4 workers. If more than six ancestors exist or the chain cannot be verified, every pay row is dropped. Stock and channels are still served.
4. Rollback re-serves an earlier version whose values were already published, so it discloses nothing new. The version published after a rollback must name the rolled-back version in `supersedes`, so the server compares against everything that was live.
5. `overtime` and `due` are group totals, and require disclosure review. The server strips the input-only contributor count and omits overtime unless that count is an integer from 5 through the group size. Before approval, the disclosure review must set `overtime` to `null` when fewer than 5 workers share it.

## Publish and roll back (operator, private workstation only)

1. Build the version from the finance-approved aggregates only. Never upload raw reviews, previews, exceptions or source files.
2. Hash the exact bytes, `Get-FileHash -Algorithm SHA256 <file>`, and lowercase the result.
3. `npx wrangler r2 object put "isabi-vault/clients/<tenant>/operating/versions/<sha>.json" --file <file> --content-type application/json --remote`
4. Download the object again, re-hash it and confirm the hash matches.
5. Write the pointer **last**. To roll back, rewrite the pointer to an earlier hash. Never delete a version that the pointer or a `supersedes` chain still references.

## What returns `[]`

- Any of these is missing or invalid: the tenant slug, `access`, `doc`, `env.BUCKET`, the pointer or the version.
- A read throws, a size cap is exceeded, or the UTF-8 or JSON is invalid.
- The tenant differs in the pointer, version, doc or access.
- A company is missing from `doc.entities`, or a row is outside `companies`.
- A site is unknown or belongs to another company.
- The state is not approved, or `finance_signoff` is missing.
- The checksum does not match.
- There is an unknown key, a non-finite or non-number metric, a bad month, feed or platform, or a duplicate key.
- Pay rows exist without a `disclosure_review`.

## Limits

- Differencing covers 6 ancestors. Longer chains suppress payroll. Month-to-month changes within one version and filter combinations rely on the independent disclosure review. Every site row has at least 5 workers, so totals over several sites also have at least 5.
- Ancestor worker counts are cached per isolate by tenant and hash. This is safe because versions are immutable. The pointer and the current version are read on every call.
- No operator-side validator CLI exists yet. A candidate version can be checked privately by calling `loadClientOperating` with a local in-memory bucket.
