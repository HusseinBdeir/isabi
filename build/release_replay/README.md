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

## Using reservations

Cloudflare runs use shadow telemetry by default. It records observations only.
The existing production lock, queue rules and ticket checks still decide what
ships. Set ISABI_RELEASE_RESERVATION to off to disable the new runner hooks.
Local Git fixtures remain independent of the room.

In enforce mode a preflight claims the shared test slot after its cheap checks.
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
