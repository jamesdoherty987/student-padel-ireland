"""
Court packing: turn a list of matches into (slot, court) pairs with no wasted court time.

A *slot* is one match-length window across every court. Two packers share one idea -
fill every court in every slot unless nobody is free to play:

* ``pack_round_robin`` - matches with known teams. A team plays at most once per slot.
* ``pack_bracket`` - knockout trees. A match can only start after its feeders finish.
  Several trees (Cup + Shield) are packed together, so they run side by side.
"""

from __future__ import annotations

import math
import random
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Hashable, Iterator, Sequence


@dataclass
class PackJob:
    """One match to place."""

    teams: tuple[Hashable, ...] = ()
    # Group (round robin) or bracket (knockout) the match belongs to
    cluster: str = ""
    # Indices of jobs that must finish first (knockout feeders)
    deps: tuple[int, ...] = ()
    # Higher = organiser asked for this one to be early
    prefer: int = 0
    # Earliest slot allowed (e.g. a feeder is on court right now)
    earliest: int = 0


@dataclass
class Placement:
    slot: int
    court: int  # 1-based


@dataclass
class Busy:
    """What is already on court during slot 0 (used when re-packing mid-event)."""

    courts: set[int] = field(default_factory=set)
    teams: set[Hashable] = field(default_factory=set)


def slot_starts(
    start: datetime,
    slot: timedelta,
    lunch_start: datetime | None = None,
    lunch_minutes: int = 0,
) -> Iterator[datetime]:
    """Kick-off time of each slot, jumping over lunch when one is set."""
    lunch_end = (
        lunch_start + timedelta(minutes=lunch_minutes)
        if lunch_start and lunch_minutes > 0
        else None
    )
    t = start
    while True:
        if lunch_start and lunch_end and t < lunch_end and t + slot > lunch_start:
            t = lunch_end
        yield t
        t += slot


def _lower_bound(jobs: Sequence[PackJob], courts: int) -> int:
    """No schedule can use fewer slots than this."""
    per_team: Counter[Hashable] = Counter()
    per_cluster: Counter[str] = Counter()
    cluster_teams: dict[str, set[Hashable]] = defaultdict(set)
    for j in jobs:
        per_cluster[j.cluster] += 1
        for t in j.teams:
            per_team[t] += 1
            cluster_teams[j.cluster].add(t)
    bound = math.ceil(len(jobs) / courts)
    if per_team:
        bound = max(bound, max(per_team.values()))
    for c, n in per_cluster.items():
        bound = max(bound, math.ceil(n / max(1, len(cluster_teams[c]) // 2)))
    return bound


def _try_round_robin(
    jobs: Sequence[PackJob],
    courts: int,
    target: int,
    busy: Busy,
    rng: random.Random | None,
) -> list[int] | None:
    """Fill slots one at a time; give up if the target length can't be met."""
    slots = [-1] * len(jobs)
    left = set(range(len(jobs)))
    team_left: Counter[Hashable] = Counter(t for j in jobs for t in j.teams)
    cluster_left: Counter[str] = Counter(j.cluster for j in jobs)
    cluster_teams: dict[str, set[Hashable]] = defaultdict(set)
    for j in jobs:
        cluster_teams[j.cluster].update(j.teams)
    cap = {c: max(1, len(ts) // 2) for c, ts in cluster_teams.items()}
    jitter = {i: (rng.random() if rng else 0.0) for i in left}
    just_played: set[Hashable] = set(busy.teams)

    for s in range(target):
        if not left:
            break
        remaining = target - s
        free_courts = courts - (len(busy.courts) if s == 0 else 0)

        def key(i: int):
            j = jobs[i]
            # Anyone who can't afford to sit this slot out goes first
            urgent = sum(team_left[t] >= remaining for t in j.teams)
            cluster_urgent = cluster_left[j.cluster] > (remaining - 1) * cap[j.cluster]
            tired = sum(t in just_played for t in j.teams)
            return (-urgent, not cluster_urgent, tired, -j.prefer, jitter[i], i)

        playing: set[Hashable] = set(busy.teams) if s == 0 else set()
        chosen: list[int] = []
        for i in sorted(left, key=key):
            if len(chosen) >= free_courts:
                break
            if any(t in playing for t in jobs[i].teams):
                continue
            chosen.append(i)
            playing.update(jobs[i].teams)
        for i in chosen:
            slots[i] = s
            left.discard(i)
            cluster_left[jobs[i].cluster] -= 1
            for t in jobs[i].teams:
                team_left[t] -= 1
        just_played = playing
        if left and max(team_left.values()) > remaining - 1:
            return None
    return None if left else slots


def _back_to_backs(jobs: Sequence[PackJob], slots: Sequence[int]) -> int:
    by_team: dict[Hashable, list[int]] = defaultdict(list)
    for j, s in zip(jobs, slots):
        for t in j.teams:
            by_team[t].append(s)
    total = 0
    for played in by_team.values():
        played.sort()
        total += sum(b - a == 1 for a, b in zip(played, played[1:]))
    return total


def _assign_courts(
    jobs: Sequence[PackJob],
    slots: Sequence[int],
    order: Sequence[int],
    courts: int,
    busy: Busy,
    *,
    keep_cluster_courts: bool,
) -> list[Placement]:
    """Pick courts within each slot; groups stay on their courts where possible."""
    out: list[Placement | None] = [None] * len(jobs)
    by_slot: dict[int, list[int]] = defaultdict(list)
    for i in order:
        by_slot[slots[i]].append(i)
    home: dict[str, list[int]] = defaultdict(list)
    for s in sorted(by_slot):
        free = [c for c in range(1, courts + 1) if not (s == 0 and c in busy.courts)]
        waiting: list[int] = []
        for i in by_slot[s]:
            usual = next((c for c in home[jobs[i].cluster] if c in free), None)
            if keep_cluster_courts and usual is not None:
                free.remove(usual)
                out[i] = Placement(s, usual)
            else:
                waiting.append(i)
        for i in waiting:
            c = free.pop(0)
            home[jobs[i].cluster].append(c)
            out[i] = Placement(s, c)
    return [p for p in out if p is not None]


def pack_round_robin(
    jobs: Sequence[PackJob], courts: int, busy: Busy | None = None
) -> list[Placement]:
    """Shortest schedule we can find, then the one with the fewest back-to-back games."""
    if not jobs:
        return []
    busy = busy or Busy()
    # Large fields are easy to pack, so they need fewer attempts
    attempts = max(2, min(40, 6000 // len(jobs)))
    target = _lower_bound(jobs, courts)
    while True:
        best: list[int] | None = None
        best_cost = 0
        for n in range(attempts):
            slots = _try_round_robin(
                jobs, courts, target, busy, random.Random(n) if n else None
            )
            if slots is None:
                continue
            cost = _back_to_backs(jobs, slots)
            if best is None or cost < best_cost:
                best, best_cost = slots, cost
            if cost == 0:
                break
        if best is not None:
            return _assign_courts(
                jobs, best, range(len(jobs)), courts, busy, keep_cluster_courts=True
            )
        target += 1


def pack_bracket(
    jobs: Sequence[PackJob], courts: int, busy: Busy | None = None
) -> list[Placement]:
    """
    Highest-level-first scheduling (Hu's algorithm).

    A match's level is how many rounds are left on its path to the final. Always
    playing the highest levels first gives the shortest possible day for equal-length
    knockout matches, and it treats Cup and Shield as one pool so they alternate.
    """
    if not jobs:
        return []
    busy = busy or Busy()
    feeds: dict[int, list[int]] = defaultdict(list)
    for i, j in enumerate(jobs):
        for d in j.deps:
            feeds[d].append(i)

    levels: dict[int, int] = {}

    def level(i: int) -> int:
        if i not in levels:
            levels[i] = 1 + max((level(k) for k in feeds[i]), default=0)
        return levels[i]

    seen: Counter[tuple[str, int]] = Counter()
    rank_in_round: list[int] = []
    for i, j in enumerate(jobs):
        k = (j.cluster, level(i))
        rank_in_round.append(seen[k])
        seen[k] += 1
    cluster_rank = {c: n for n, c in enumerate(dict.fromkeys(j.cluster for j in jobs))}

    def key(i: int):
        return (
            -level(i),
            -jobs[i].prefer,
            rank_in_round[i],
            cluster_rank[jobs[i].cluster],
            i,
        )

    order = sorted(range(len(jobs)), key=key)
    slots = [-1] * len(jobs)
    left = list(order)
    s = 0
    while left:
        room = courts - (len(busy.courts) if s == 0 else 0)
        playing: set[Hashable] = set(busy.teams) if s == 0 else set()
        chosen: list[int] = []
        for i in left:
            if len(chosen) >= room:
                break
            j = jobs[i]
            if j.earliest > s or any(slots[d] < 0 or slots[d] >= s for d in j.deps):
                continue
            if any(t in playing for t in j.teams):
                continue
            chosen.append(i)
            playing.update(j.teams)
        for i in chosen:
            slots[i] = s
        left = [i for i in left if slots[i] < 0]
        s += 1
    return _assign_courts(jobs, slots, order, courts, busy, keep_cluster_courts=False)


# Opening rounds of cyclic whist tournaments, as (partner, partner, opponent, opponent).
# Adding 1 to every number (the highest stays put) gives each later round. Over a full
# cycle everyone partners everyone once and opposes everyone exactly twice.
_WHIST_ROUND = {
    8: ((7, 0, 1, 3), (2, 6, 4, 5)),
    12: ((11, 0, 1, 3), (2, 9, 6, 7), (4, 10, 5, 8)),
    16: ((15, 0, 1, 2), (3, 10, 12, 7), (4, 8, 11, 13), (5, 14, 6, 9)),
    20: ((19, 0, 1, 2), (3, 10, 15, 13), (4, 9, 6, 17), (5, 18, 14, 11), (7, 16, 12, 8)),
}


def _whist_rounds(players: list[str], rounds: int):
    n = len(players)

    def at(x: int, r: int) -> str:
        return players[x if x == n - 1 else (x + r) % (n - 1)]

    return [
        [
            ((at(a, r), at(b, r)), (at(c, r), at(d, r)))
            for a, b, c, d in _WHIST_ROUND[n]
        ]
        for r in range(rounds)
    ]


def pair_social_rounds(
    players: Sequence[str],
    *,
    courts: int,
    rounds: int,
    seed: int | None = None,
) -> list[list[tuple[tuple[str, str], tuple[str, str]]]]:
    """
    Americano pairings: everyone plays the same number of games (within one), partners
    repeat as rarely as possible, and opponents are spread out.
    """
    n = len(players)
    per_round = min(n // 4, max(1, courts))
    if per_round < 1:
        return []
    base = seed if seed is not None else 42
    if per_round * 4 == n and n in _WHIST_ROUND:
        order = list(players)
        random.Random(base).shuffle(order)
        return _whist_rounds(order, rounds)
    # Small fields are where repeats are easy to create, so search them harder
    attempts = 24 if n <= 12 else 6 if n <= 24 else 2
    best = None
    best_cost: tuple[int, int] | None = None
    for a in range(attempts):
        plan, cost = _social_attempt(
            players, per_round, rounds, random.Random(base * 1000 + a), steps=60 * n
        )
        if best_cost is None or cost < best_cost:
            best, best_cost = plan, cost
        if best_cost[0] == 0 and n > 12:
            break
    return best or []


def _circle_rounds(ids: list[str]) -> list[list[tuple[str, str]]]:
    """Pair everyone with everyone exactly once over len(ids) - 1 rounds."""
    fixed, rest = ids[0], ids[1:]
    out = []
    for _ in range(len(ids) - 1):
        line = [fixed] + rest
        half = len(line) // 2
        out.append(list(zip(line[:half], reversed(line[half:]))))
        rest = rest[1:] + rest[:1]
    return out


def _social_attempt(players, per_round, rounds, rng, *, steps):
    ids = list(players)
    rng.shuffle(ids)
    partners: Counter[frozenset] = Counter()
    opponents: Counter[frozenset] = Counter()
    games: Counter[str] = Counter()
    last_sat: dict[str, int] = {}
    everyone_plays = per_round * 4 == len(ids)
    circle = _circle_rounds(ids) if everyone_plays else []
    plan = []

    def pair_cost(a, b):
        return 50 * (2 * partners[frozenset((a, b))] + 1)

    def court_cost(c):
        # c = [a1, a2, b1, b2]; squares make a third meeting worse than a second
        total = pair_cost(c[0], c[1]) + pair_cost(c[2], c[3])
        for x in c[:2]:
            for y in c[2:]:
                total += 2 * opponents[frozenset((x, y))] + 1
        return total

    for r in range(rounds):
        if everyone_plays:
            pairs = list(circle[r % len(circle)])
            rng.shuffle(pairs)
            courts = [
                [*pairs[k], *pairs[k + 1]] for k in range(0, len(pairs), 2)
            ]
        else:
            # Fewest games first, then whoever has waited longest since sitting out
            pool = ids[:]
            rng.shuffle(pool)
            pool.sort(key=lambda p: (games[p], last_sat.get(p, -1) != r - 1))
            active = pool[: per_round * 4]
            for p in pool[per_round * 4 :]:
                last_sat[p] = r
            rng.shuffle(active)
            courts = [active[k : k + 4] for k in range(0, len(active), 4)]

        costs = [court_cost(c) for c in courts]
        for _ in range(steps):
            i, j = rng.randrange(len(courts)), rng.randrange(len(courts))
            a, b = courts[i], courts[j]
            if everyone_plays:
                # Partners are already ideal: only swap whole pairs between courts
                if i == j:
                    continue
                na, nb = a[:2] + b[2:], b[:2] + a[2:]
                if rng.random() < 0.5:
                    na, nb = a[:2] + b[:2], a[2:] + b[2:]
                new = (court_cost(na), court_cost(nb))
                if sum(new) <= costs[i] + costs[j]:
                    courts[i], courts[j] = na, nb
                    costs[i], costs[j] = new
                continue
            x, y = rng.randrange(4), rng.randrange(4)
            before = costs[i] + (costs[j] if i != j else 0)
            a[x], b[y] = b[y], a[x]
            ci = court_cost(a)
            cj = court_cost(b) if i != j else 0
            if ci + cj <= before:
                costs[i] = ci
                if i != j:
                    costs[j] = cj
            else:
                a[x], b[y] = b[y], a[x]

        for c in courts:
            partners[frozenset(c[:2])] += 1
            partners[frozenset(c[2:])] += 1
            for x in c[:2]:
                for y in c[2:]:
                    opponents[frozenset((x, y))] += 1
            games.update(c)
        plan.append([((c[0], c[1]), (c[2], c[3])) for c in courts])

    cost = (
        sum(v * (v - 1) // 2 for v in partners.values()),
        sum(v * v for v in opponents.values()),
    )
    return plan, cost
