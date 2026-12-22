# Wave 1 release replay

From the repository root, run these offline with Python 3.11+.

```sh
python -B build/release_replay/timings.py
python -B build/release_replay/model.py
python -B build/verify_release_replay.py
```

Two optional modes read the local `~/.theo/isabi-release-batches.log`.
Use `timings.py --check-log` for comparison or `timings.py --refresh`
to regenerate both JSON files. The extractor skips event rows,
requires the contiguous completed versions through 19.7.2 and ignores later
records. It exports only versions, reuse flags, durations and incident clocks.
The fixtures contain no runner, entry, repository or account identifiers.

## Measured lock time

The 20 shared releases from 19.6.574 through 19.7.1 each count once, including
multi-entry batches. Both main suite keys must appear in `reused` to count as
reuse. The other ten have positive run times for both. Partial reuse fails
extraction.

| Desktop and mobile | Releases | Median lockSecs |
| --- | ---: | ---: |
| Reused | 10 | 321 s (5m21s) |
| Reran | 10 | 4107.5 s (68m28s rounded) |

Lock time excludes preflight and entry waits. The difference does not identify
why results were missed or predict recoverable time.

## Separate actual outcome on 17 December 2026

In Beirut (UTC+2), sign-in 19.7.1 completed at 17:52:13. Display 19.7.2
took the lock at 18:33:32, started at 18:34:16 and completed at **19:41:50**.
It reran both suites (663.3 s together). Lock time was 4098 s, recorded steps
4045.6 s, entry queue 3 s and successful preflight 5110.8 s. The 743.6 s
aggregate browser wait includes more than the incident's 611 s single wait.
Stage durations overlap and must not be added to elapsed time.

## Estimated sign-in-first replay

The incident account supplies the solo constraint and approximately 25 s from
pass to queue. Subtracting that gap, queue time and preflight from lock acquisition
places preflight start near 17:07:53, about 9237 s before completion. This omits
any earlier attempt and host-slot wait. About 2451 s of the successful preflight
elapsed after sign-in completed. It could not authorize the new combination.

Holding sign-in fixed and waiting for it would defer the display run by about
2660 s from that inferred start. Moving the correct-base start to 17:52:13
advances it **2523 s (42m03s)** and projects completion at 18:59:47. Retaining
the 44 s setup projects 19:00:31 instead. Both assume unchanged subsequent
elapsed time and immediate availability. Neither is a measured saving.
The replay keeps display solo and rejects its old ticket.

## Synthetic checks

| Workload and policy | Median to live (s) | p95 (s) | Discarded run seconds | Max wait (s) | Completed in day 1 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Idle, either | 3900 | 3900 | 0 | 0 | 1 |
| Busy, speculative | 7500 | 12000 | 8400 | 2100 | 3 |
| Busy, reserved | 5100 | 10500 | 0 | 5400 | 3 |

The model uses single-change releases, fixed 300 s publication and unlimited
independent test capacity. Busy arrivals at 0, 600 and 900 s need 3600, 4800
and 1800 s of checks. The second is solo. The third has explicit priority,
which cannot interrupt an active reservation. It finishes first under speculative
testing and second under reservation. Its own latency rises from 2100 to 5100 s.
Max wait counts time queued after preflight in the speculative model and before
testing in the reserved model. Discarded work sums run durations, including
overlap. With one or three jobs the nearest-rank p95 is the maximum.

Tests separately exercise compatible batches, required individual and combined
passes, independent targets, forced rechecks, app/site/version changes, failed
checks, expiry, fencing and reconciliation. Check names represent required
groups. The model does not execute the 194 checks, exercise real concurrency,
or establish production latency, sustained throughput or rollout safety.

## Monitoring the rollout

Run `python build/release_replay/observations.py --live` to read the configured
room. Pass `--file snapshot.json` instead for a saved reservation response.
This reads the most recent event per retained submission and emits aggregate
counts and receipt-to-verification seconds. Only a verified outcome contributes
to latency. A small sample, a missing event, a new attempt or a combined batch
can bias these numbers. Compare equivalent workloads and check the full batch
log for reruns, queue age and throughput before changing scheduling.

## Full tickets at final verification

A full ticket keeps the batch on full verification even when it has gone stale
or another entry qualifies for fewer checks. Valid passes can still be reused.
The tier comparison stays in shadow mode so a failure outside the proposed
set remains visible. Explicit forced-full overrides still take precedence.

## Timing every attempt

A receipt keeps only its latest check. When a check is cut off and resumed, the
earlier start time is overwritten. `attempts.py` records each start and result
in a separate folder and joins them to receipts and completed batches.

Recording is off by default. For an isolated pilot, set
`ISABI_RELEASE_ATTEMPT_DIR` to an absolute local directory outside the receipt
store, Git and sync in each runner you want to observe. Unset it to stop.
Routes cover ship, standalone preflight (plain), ticket and explicit recheck.
A first ticket check is a preflight. A refresh is a recheck. Standalone checks
have no request to join and appear as unmatched observations.
The reader takes this directory, the request store and the batch log as inputs.

```sh
python -B build/release_replay/attempts.py --attempts DIR --receipts DIR --batch-log FILE
python -B build/release_replay/test_attempts.py
python -B build/release_replay/test_attempt_runner.py
```

The last command takes a few minutes. It drives the real request and recheck
code through killed processes, slot and battery stops, duplicate resumes, main
changes, cleared receipts and damaged records. Add `--old BUILD` with a build
folder that lacks the recorder to prove that runner can finish the same request.

`record()` writes one file per attempt. It has no default folder, so nothing is
written unless the release runner passes one. Use a folder on a local disk. It
refuses folders inside the receipt store, where an extra file would stop old
receipts from being cleared. It raises on bad input or a failed write. The
caller must ignore that error, because a missing record must never affect a
release. A row holds hashed request and entry IDs, the route, stage, outcome,
a fixed reason code and a UTC time. A nanosecond clock reading supplies a
sequence within a second. Equal readings cannot establish strict order across
processes. A failed gate exit is distinguished from other step errors. It has no names, branches, commits or messages. The hashes are for
matching, not secrecy: anyone with the original IDs can recompute them.

The report only reads its three sources. Every second from the request to the
finish gets one label. Overlapping checks count once and time under the release
lock comes first. `unknown` means nothing covers that time. `unknown, preflight
never ended` means a check started and no result was written. `shipped` marks a
unique passing attempt covering the entire final ticket interval. An ambiguous
match stays unmarked. Failed and open requests are
listed separately. Releases without a request are only counted. Damaged or
contradictory records are counted under `issues`, and the rest is still used.

Limits to remember when comparing releases:

- A killed process writes no result. Its actual stop time stays unknown.
- Each check is one interval. Waiting for a browser or host slot is inside it,
  and so is starting over because main changed during the check.
- If a process dies after writing its ticket, the released batch still gives the
  check's times. The attempt stays `NO_END` and is not marked `shipped`.
- Time between two checks is `unknown`. Nothing says why no check was running.
- Receipts can be cleared after 3 days. A shipped request can still be matched
  through its batch row. A failed or open request then only counts under
  `attemptsWithoutRequest`. Run the report within 3 days or copy the receipts.
- A request that adopted an entry already in line can only be matched through
  its receipt.
- Without recorded attempts, a failed recheck shows as time in line. Only the
  check behind the final ticket appears in the batch row.
- Times come from the computer's clock. A result dated before its start is
  counted as contradictory and treated as unfinished.
- Two requests that share one entry each show its full time. Do not add them.
- Nothing deletes attempt files. Each is under 1 KB. Remove the folder when the
  trial ends. Receipts, tickets and resumed requests do not depend on it.

## Owner priority comparison

The separate priority_overlap scenario compares the same workload with an
isolated priority preflight. It assumes one uninterrupted stage per job and
enough host slots to test in parallel. Priority reaches live in 2100 seconds.
The displaced ordinary job finishes its stale stage, then rejoins behind the
waiting solo job. Median and p95 match speculative testing at 7500 and 12000
seconds. Discarded work falls from 8400 to 3600 seconds. The displaced job waits 4500 seconds after its 3600 seconds
of discarded testing. These are model outputs, not observed savings.
Repeated priority arrivals, shared browser contention and multi-stage
interruption require separate measurements.

## Using reservations

Cloudflare runs use shadow telemetry by default. It records observations only.
The existing production lock, queue rules and ticket checks still decide what
ships. Set ISABI_RELEASE_RESERVATION to off to disable the new runner hooks.
Local Git fixtures remain independent of the room.

In enforce mode an ordinary preflight claims the shared test slot after its cheap checks.
A 30-second heartbeat renews the 180-second lease. Ready hands off for 120
seconds. The leader with the production lock can take over before publication.
A new owner receives a different fence, so a delayed former worker cannot renew.
Combined batches still use the production lock for final assembly and checks.
An interrupted publication requires reconciliation against live, the deployment
journal and both repository heads. Stop new attempts until the outcome is known.
A receipt, a test reservation and a claim to deploy each fall short of live proof.

Enforcement requires ISABI_RELEASE_RESERVATION=enforce and
ISABI_RESERVATION_FLEET_READY=1 on the Cloudflare backend. Fleet readiness is
an operator assertion. Older branches and other machines can still run legacy
commands. Leave enforcement disabled while any such path exists, or while busy
and idle comparisons lack evidence of an improvement. Before rollback, resolve
any in-flight publication and allow older claims to drain. Never use the rollback
switch to bypass the publication journal or resolve uncertain deploy state.

Only an explicit owner priority request or a matching waiting priority mark
uses the isolated preflight path. Window urgency alone does not qualify.
Such tests observe the room without claiming the ordinary lease. They still
need host capacity, current inputs and the full required ticket. Publication
always requires the existing lock and leader fence in enforce mode. After
a lease loss with confirmed main movement, an ordinary preflight discards
its attempt and can rejoin once under a new owner outside the host slot.

Live test counts combine distinct logged successes with the current step's
new output file. A running check group refreshes its status about every two
minutes even if its count is unchanged. The UI cannot infer useful forward
progress from a process heartbeat. No reporting data authorizes a pass.
