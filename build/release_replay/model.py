"""Small deterministic scheduler model. No runner imports, I/O, or real locks."""
from dataclasses import dataclass
from math import ceil
from statistics import median

CHECKS = frozenset({"desktop", "mobile", "boot", "own", "full"})
PUBLISH = 300


@dataclass(frozen=True)
class Job:
    name: str
    arrival: int = 0
    duration: int = 3600
    priority: bool = False
    solo: bool = False
    target: str = "shared"


@dataclass(frozen=True)
class Pin:
    app: int = 0
    site: int = 0
    version: int = 1


@dataclass(frozen=True)
class Ticket:
    job: Job
    pin: Pin
    checks: frozenset


def can_publish(job, current, ticket):
    return (ticket is not None and ticket.job == job and ticket.pin == current
            and CHECKS <= ticket.checks)


def batch(eligible, limit=3):
    """Already eligible, compatible entries on one target, in line order."""
    ordered = sorted(eligible, key=lambda j: (not j.priority, j.arrival))
    selected = []
    for job in ordered:
        if job.solo or job.priority:
            return selected or [job]
        selected.append(job)
        if len(selected) == limit:
            break
    return selected


def batch_ready(jobs, current, tickets, combined):
    if not jobs or not all(can_publish(j, current, tickets.get(j)) for j in jobs):
        return False
    if len(jobs) == 1:
        return True
    return (len({j.target for j in jobs}) == 1
            and not any(j.solo or j.priority for j in jobs)
            and combined == (tuple(jobs), current, CHECKS))


@dataclass(frozen=True)
class Release:
    job: Job
    first_start: int
    tests_done: int
    live: int
    discarded: int
    queue_age: int


def replay(jobs, reserved):
    """Single-change releases. Baseline pins on arrival, retests stale tickets under lock.
    Reservation pins at dispatch and hands off after publication. No resource slowdown.
    """
    releases = []
    for target in sorted({j.target for j in jobs}):
        waiting = [j for j in jobs if j.target == target]
        now = 0
        published = []
        current = Pin()
        while waiting:
            def ready(j):
                return j.arrival if reserved else j.arrival + j.duration

            now = max(now, min(map(ready, waiting)))
            job = batch([j for j in waiting if ready(j) <= now])[0]
            waiting.remove(job)
            start = now if reserved else job.arrival
            base = sum(t <= start for t in published)
            ticket = Ticket(job, Pin(base, base, base + 1), CHECKS)
            done = start + job.duration
            discarded = 0
            if not can_publish(job, current, ticket):
                discarded = job.duration
                done = now + job.duration
                ticket = Ticket(job, current, CHECKS)
            if not can_publish(job, current, ticket):
                raise ValueError("invalid ticket")
            age = now - ready(job)
            now = max(now, done) + PUBLISH
            releases.append(Release(job, start, done, now, discarded, age))
            published.append(now)
            current = Pin(current.app + 1, current.site + 1, current.version + 1)
    return sorted(releases, key=lambda r: r.live)


def priority_overlap(jobs):
    """One target, at most one early priority test and one non-interruptible stage per job.

    Independent test capacity, serial publication. A displaced job finishes its
    current stage before rejoining the tail. A priority test that loses the race
    must itself restart on the published base. No credit for stale results.
    """
    if len({j.target for j in jobs}) > 1 or sum(j.priority for j in jobs) > 1:
        raise ValueError("model one target and at most one priority job")
    priority = next((j for j in jobs if j.priority), None)
    if not priority:
        return replay(jobs, True)
    queue = [(j.arrival, j) for j in jobs if not j.priority]
    clock = 0
    releases = []
    discarded = {}
    started = {}
    while priority or queue:
        queue.sort(key=lambda pair: (not pair[1].priority, pair[0]))
        if priority and (not queue or priority.arrival <= max(clock, queue[0][0])):
            job, priority = priority, None
            start = max(clock, job.arrival)
        else:
            available, job = queue.pop(0)
            start = max(clock, available)
        end = start + job.duration
        started.setdefault(job, start)
        if priority and priority.arrival < end:
            # The active publication itself cannot be interrupted.
            started.setdefault(priority, priority.arrival)
            urgent_done = priority.arrival + priority.duration
            if urgent_done <= end:
                queue.append((max(end, urgent_done + PUBLISH), job))
                discarded[job] = job.duration
                job, priority, end = priority, None, urgent_done
            else:
                # Priority finishes on an obsolete base, then rebuilds before the next ordinary job.
                discarded[priority] = priority.duration
                queue.append((max(end + PUBLISH, urgent_done), priority))
                priority = None
        clock = end + PUBLISH
        age = end - job.arrival - job.duration - discarded.get(job, 0)
        releases.append(Release(job, started[job], end, clock, discarded.get(job, 0), age))
    return releases


def metrics(releases):
    elapsed = sorted(r.live - r.job.arrival for r in releases)
    return dict(median=median(elapsed), p95=elapsed[ceil(.95 * len(elapsed)) - 1],
                discarded=sum(r.discarded for r in releases),
                maxQueueAge=max(r.queue_age for r in releases),
                completedDayOne=sum(r.live <= 86400 for r in releases))


class Lane:
    """Synthetic failure injection at expensive stage boundaries on one target."""
    def __init__(self, jobs):
        self.pending = list(jobs)
        self.pin = Pin()
        self.owner = None
        self.epoch = 0
        self.live = []
        self.intervention = []
        self.deploying = None

    def claim(self, now, ttl=60, previous=None, recheck=False):
        if self.deploying or (self.owner and now < self.expires):
            return None
        self.owner = None
        ready = [j for j in self.pending if j.arrival <= now]
        if not ready:
            return None
        self.epoch += 1
        self.owner = self.epoch
        self.expires = now + ttl
        self.job = batch(ready)[0]
        if not recheck and can_publish(self.job, self.pin, previous):
            self.ticket = previous
        else:
            self.ticket = Ticket(self.job, self.pin, frozenset())
        return self.owner

    def valid(self, epoch, now):
        return (epoch is not None and epoch == self.owner and now < self.expires
                and self.ticket.pin == self.pin and not self.deploying)

    def renew(self, epoch, now, ttl=60):
        if not self.valid(epoch, now):
            return False
        self.expires = now + ttl
        return True

    def stage(self, epoch, now, checks, passed=True):
        if not self.valid(epoch, now):
            if epoch == self.owner:
                self.owner = None
            return False
        if not passed:
            self.pending.remove(self.job)
            self.intervention.append(self.job)
            self.owner = None
            return False
        self.ticket = Ticket(self.job, self.pin, self.ticket.checks | checks)
        return True

    def publish(self, epoch, now):
        if not self.valid(epoch, now) or not can_publish(self.job, self.pin, self.ticket):
            return False
        self.deploying = epoch
        return True

    def reconcile(self, epoch, verified):
        if epoch is None or self.deploying != epoch or not verified:
            return False
        self.pending.remove(self.job)
        self.live.append(self.job)
        self.pin = Pin(self.pin.app + 1, self.pin.site + 1, self.pin.version + 1)
        self.owner = self.deploying = None
        return True


IDLE = [Job("only")]
BUSY = [Job("first"), Job("solo", 600, 4800, solo=True),
        Job("urgent", 900, 1800, priority=True)]

if __name__ == "__main__":
    for label, jobs in (("idle", IDLE), ("busy", BUSY)):
        for reserved in (False, True):
            results = replay(jobs, reserved)
            print("Synthetic", label, "reserved", reserved, [r.job.name for r in results], metrics(results))
        results = priority_overlap(jobs)
        print("Synthetic", label, "priority overlap", [r.job.name for r in results], metrics(results))
