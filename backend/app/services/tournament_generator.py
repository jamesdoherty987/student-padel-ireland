"""
Configurable tournament generator.

Supports GROUP_KNOCKOUT, GROUP_STAGE, ROUND_ROBIN, STRAIGHT_KNOCKOUT,
AMERICANO, and MEXICANO. Architecture is pluggable for further formats.
"""

from __future__ import annotations

import math
import random
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Protocol, Sequence

from app.services.court_packer import (
    PackJob,
    pack_bracket,
    pack_round_robin,
    pair_social_rounds,
    slot_starts,
)

SEEDING_MODES = (
    "alphabetical",
    "random",
    "university_spread",
    "gender_groups",
    "manual",
)


@dataclass(frozen=True)
class TeamRef:
    id: str
    name: str
    seed: int | None = None
    university: str | None = None
    # M | F | X | None — used by gender_groups seeding
    gender: str | None = None


@dataclass
class GeneratedGroup:
    name: str
    sort_order: int
    team_ids: list[str]


@dataclass
class GeneratedMatch:
    round: str
    stage: str  # GROUP | KNOCKOUT | PLATE | SOCIAL
    group_name: str | None
    team_a_id: str | None
    team_b_id: str | None
    team_a_placeholder: str | None
    team_b_placeholder: str | None
    court_number: int | None
    scheduled_start: datetime | None
    sort_order: int
    # Links for knockout progression (indices into knockout matches list)
    feeds_into_index: int | None = None
    feeds_into_slot: str | None = None  # A | B
    # Social formats: pair two registered entry teams into each side at persist time
    side_a_entry_ids: tuple[str, str] | None = None
    side_b_entry_ids: tuple[str, str] | None = None


@dataclass
class GeneratorConfig:
    teams: list[TeamRef]
    courts: int
    match_duration_minutes: int
    start_time: datetime
    group_size: int = 4
    teams_advance_per_group: int = 2
    format: str = "GROUP_KNOCKOUT"
    enable_plate: bool = False
    championship_size: int = 16
    plate_size: int = 16
    # Americano / Mexicano round count (Mexicano may only emit round 1 here)
    social_rounds: int = 8
    # Optional: rest minutes between matches on same court
    court_buffer_minutes: int = 0
    # alphabetical | random | university_spread | manual
    seeding_mode: str = "alphabetical"
    # Explicit group assignment (list of team-id lists). When set, overrides auto seeding.
    manual_groups: list[list[str]] | None = None
    random_seed: int | None = None
    # Team IDs whose group-stage matches should be scheduled earlier (format unchanged).
    prefer_early_team_ids: list[str] = field(default_factory=list)
    # Absolute datetime (same tz as start_time). Matches that would overlap lunch are pushed after.
    lunch_break_start: datetime | None = None
    lunch_break_minutes: int = 0


@dataclass
class GeneratedTournament:
    groups: list[GeneratedGroup] = field(default_factory=list)
    matches: list[GeneratedMatch] = field(default_factory=list)
    knockout_rounds: list[str] = field(default_factory=list)
    plate_rounds: list[str] = field(default_factory=list)
    # Metadata for organisers (partial fields / auto-adjustments)
    group_sizes: list[int] = field(default_factory=list)
    advance_per_group: int | None = None
    advance_adjusted: bool = False
    bye_slots: int = 0
    championship_size: int | None = None
    plate_size: int | None = None
    enable_plate: bool = False


def _balanced_group_sizes(n: int, preferred_size: int) -> list[int]:
    """
    Split n teams into groups as evenly as possible.

    Prefers groups near ``preferred_size`` but never leaves a size-1 group when
    n >= 2 (important when the event doesn't sell out).
    """
    if n <= 0:
        return []
    if n == 1:
        return [1]
    preferred = max(2, preferred_size)
    group_count = max(1, math.ceil(n / preferred))
    while group_count > 1 and n // group_count < 2:
        group_count -= 1
    base, rem = divmod(n, group_count)
    sizes = [base + (1 if i < rem else 0) for i in range(group_count)]
    # Safety: fold any accidental singleton into another group
    while len(sizes) > 1 and min(sizes) < 2:
        sizes.sort()
        singleton = sizes.pop(0)
        sizes[0] += singleton
    return sizes


def fit_cup_and_shield(
    team_count: int, championship_size: int, plate_size: int
) -> tuple[int, int, int]:
    """
    Fit Cup + Shield to the teams that actually entered.

    Returns (cup size, shield size, shield byes). The Cup is always full. If the field
    is short, the Shield takes everyone left over and its top seeds get a first-round
    bye. The Cup is only halved when it would leave fewer than two teams for a Shield.
    """
    if team_count < 4:
        raise ValueError("Cup + Shield needs at least 4 teams")
    cup = _next_power_of_two(max(2, championship_size))
    shield = _next_power_of_two(max(2, plate_size))
    while team_count - cup < 2:
        cup //= 2
    left = team_count - cup
    if left < shield:
        shield = _next_power_of_two(left)
    return cup, shield, max(0, shield - left)


def preview_draw(
    *,
    team_count: int,
    group_size: int = 4,
    teams_advance_per_group: int = 2,
    format: str = "GROUP_KNOCKOUT",
    enable_plate: bool = False,
    championship_size: int = 16,
    plate_size: int = 16,
    social_rounds: int = 8,
    courts: int = 4,
) -> dict:
    """Dry-run summary for the generate confirm UI (no DB / no team list needed)."""
    fmt = (format or "GROUP_KNOCKOUT").upper()
    if team_count < 2:
        return {
            "ok": False,
            "error": "Need at least 2 paid entries to generate",
            "team_count": team_count,
            "format": fmt,
        }
    if fmt == "ROUND_ROBIN":
        group_matches = team_count * (team_count - 1) // 2
        return {
            "ok": True,
            "format": fmt,
            "team_count": team_count,
            "group_count": 1,
            "group_sizes": [team_count],
            "group_matches": group_matches,
            "advance_per_group": 0,
            "advance_adjusted": False,
            "advancing": 0,
            "bracket_size": 0,
            "bye_slots": 0,
            "knockout_rounds": [],
            "knockout_matches": 0,
            "plate_rounds": [],
            "plate_matches": 0,
            "enable_plate": False,
            "championship_size": 0,
            "plate_size": 0,
            "social_rounds": 0,
            "total_matches": group_matches,
        }

    if fmt == "STRAIGHT_KNOCKOUT":
        bracket_size = _next_power_of_two(team_count)
        bye_slots = bracket_size - team_count
        rounds = _knockout_round_names(bracket_size)
        knockout_matches = bracket_size - 1 - bye_slots
        return {
            "ok": True,
            "format": fmt,
            "team_count": team_count,
            "group_count": 0,
            "group_sizes": [],
            "group_matches": 0,
            "advance_per_group": 0,
            "advance_adjusted": False,
            "advancing": team_count,
            "bracket_size": bracket_size,
            "bye_slots": bye_slots,
            "knockout_rounds": rounds,
            "knockout_matches": knockout_matches,
            "plate_rounds": [],
            "plate_matches": 0,
            "enable_plate": False,
            "championship_size": bracket_size,
            "plate_size": 0,
            "social_rounds": 0,
            "total_matches": knockout_matches,
            "note": (
                f"Single-elim bracket of {bracket_size}"
                + (f" · {bye_slots} bye{'s' if bye_slots != 1 else ''}" if bye_slots else "")
            ),
        }

    if fmt in ("AMERICANO", "MEXICANO"):
        if team_count < 4:
            return {
                "ok": False,
                "error": "Americano / Mexicano need at least 4 players",
                "team_count": team_count,
                "format": fmt,
            }
        rounds = max(1, social_rounds)
        courts_n = max(1, courts)
        per_round = min(team_count // 4, courts_n)
        if per_round < 1:
            return {
                "ok": False,
                "error": "Need at least 4 players and 1 court",
                "team_count": team_count,
                "format": fmt,
            }
        # Mexicano generates round 1 at draw time; later rounds are added as you go
        scheduled_rounds = 1 if fmt == "MEXICANO" else rounds
        total = per_round * scheduled_rounds
        return {
            "ok": True,
            "format": fmt,
            "team_count": team_count,
            "group_count": 0,
            "group_sizes": [],
            "group_matches": total,
            "advance_per_group": 0,
            "advance_adjusted": False,
            "advancing": 0,
            "bracket_size": 0,
            "bye_slots": 0,
            "knockout_rounds": [],
            "knockout_matches": 0,
            "plate_rounds": [],
            "plate_matches": 0,
            "enable_plate": False,
            "championship_size": 0,
            "plate_size": 0,
            "social_rounds": rounds,
            "total_matches": total,
            "note": (
                f"{per_round} match{'es' if per_round != 1 else ''} per round · "
                + (
                    f"round 1 now, up to {rounds} rounds"
                    if fmt == "MEXICANO"
                    else f"{rounds} rounds"
                )
            ),
        }

    sizes = _balanced_group_sizes(team_count, group_size)
    group_matches = sum(s * (s - 1) // 2 for s in sizes)

    if fmt == "GROUP_STAGE":
        return {
            "ok": True,
            "format": fmt,
            "team_count": team_count,
            "group_count": len(sizes),
            "group_sizes": sizes,
            "group_matches": group_matches,
            "advance_per_group": 0,
            "advance_adjusted": False,
            "advancing": 0,
            "bracket_size": 0,
            "bye_slots": 0,
            "knockout_rounds": [],
            "knockout_matches": 0,
            "plate_rounds": [],
            "plate_matches": 0,
            "enable_plate": False,
            "championship_size": 0,
            "plate_size": 0,
            "social_rounds": 0,
            "total_matches": group_matches,
            "note": "Group stage only — no knockout.",
        }

    if enable_plate and fmt == "GROUP_KNOCKOUT":
        try:
            champ, plate, plate_byes = fit_cup_and_shield(
                team_count, championship_size, plate_size
            )
        except ValueError as e:
            return {
                "ok": False,
                "error": str(e),
                "team_count": team_count,
                "format": fmt,
                "enable_plate": True,
            }
        needed = champ + plate - plate_byes
        champ_rounds = _knockout_round_names(champ)
        plate_rounds = _knockout_round_names(plate)
        knockout_matches = champ - 1
        plate_matches = plate - 1 - plate_byes
        return {
            "ok": True,
            "format": fmt,
            "team_count": team_count,
            "group_count": len(sizes),
            "group_sizes": sizes,
            "group_matches": group_matches,
            "advance_per_group": 0,
            "advance_adjusted": False,
            "requested_advance": 0,
            "advancing": needed,
            "bracket_size": champ,
            "bye_slots": plate_byes,
            "knockout_rounds": champ_rounds,
            "knockout_matches": knockout_matches,
            "plate_rounds": plate_rounds,
            "plate_matches": plate_matches,
            "enable_plate": True,
            "championship_size": champ,
            "plate_size": plate,
            "total_matches": group_matches + knockout_matches + plate_matches,
            "note": (
                f"{champ} teams → Cup · {plate - plate_byes} teams → Shield"
            ),
        }

    min_size = min(sizes) if sizes else 0
    requested_advance = max(1, teams_advance_per_group)
    effective_advance = min(requested_advance, min_size) if min_size else 0
    advance_adjusted = effective_advance != requested_advance
    advancing = len(sizes) * effective_advance
    if advancing < 2:
        return {
            "ok": True,
            "format": fmt,
            "team_count": team_count,
            "group_count": len(sizes),
            "group_sizes": sizes,
            "group_matches": group_matches,
            "advance_per_group": effective_advance,
            "advance_adjusted": advance_adjusted,
            "advancing": advancing,
            "bracket_size": 0,
            "bye_slots": 0,
            "knockout_rounds": [],
            "knockout_matches": 0,
            "plate_rounds": [],
            "plate_matches": 0,
            "enable_plate": False,
            "championship_size": 0,
            "plate_size": 0,
            "total_matches": group_matches,
            "note": "Group stage only - not enough advancers for a knockout.",
        }
    bracket_size = _next_power_of_two(advancing)
    bye_slots = bracket_size - advancing
    rounds = _knockout_round_names(bracket_size)
    knockout_matches = bracket_size - 1 - bye_slots  # byes are never played
    return {
        "ok": True,
        "format": fmt,
        "team_count": team_count,
        "group_count": len(sizes),
        "group_sizes": sizes,
        "group_matches": group_matches,
        "advance_per_group": effective_advance,
        "advance_adjusted": advance_adjusted,
        "requested_advance": requested_advance,
        "advancing": advancing,
        "bracket_size": bracket_size,
        "bye_slots": bye_slots,
        "knockout_rounds": rounds,
        "knockout_matches": knockout_matches,
        "plate_rounds": [],
        "plate_matches": 0,
        "enable_plate": False,
        "championship_size": 0,
        "plate_size": 0,
        "total_matches": group_matches + knockout_matches,
    }


class FormatGenerator(Protocol):
    def generate(self, config: GeneratorConfig) -> GeneratedTournament: ...


def _group_letter(index: int) -> str:
    """A, B, ... Z, AA, AB, ..."""
    letters = []
    n = index
    while True:
        letters.append(chr(ord("A") + (n % 26)))
        n = n // 26 - 1
        if n < 0:
            break
    return "".join(reversed(letters))


def _next_power_of_two(n: int) -> int:
    if n <= 1:
        return 1
    return 1 << (n - 1).bit_length()


def _is_power_of_two(n: int) -> bool:
    return n >= 2 and (n & (n - 1)) == 0


def _bracket_seed_order(n: int) -> list[int]:
    """Standard single-elim seed positions for a bracket of size n (power of 2)."""
    if n == 1:
        return [1]
    prev = _bracket_seed_order(n // 2)
    out: list[int] = []
    for p in prev:
        out.append(p)
        out.append(n + 1 - p)
    return out


def _build_seeded_bracket(
    *,
    stage: str,
    bracket_size: int,
    placeholder_prefix: str,
    sort_start: int,
    entrants: int | None = None,
) -> tuple[list[GeneratedMatch], list[str]]:
    """
    Build a full single-elim tree. First-round placeholders are
    ``{prefix} 1`` … ``{prefix} N`` placed in standard seed order.
    ``feeds_into_index`` is relative to the returned list.
    Seeds beyond ``entrants`` become byes.
    """
    entrants = bracket_size if entrants is None else entrants

    def slot_label(seed: int) -> str:
        return f"{placeholder_prefix} {seed}" if seed <= entrants else "BYE"

    if not _is_power_of_two(bracket_size):
        raise ValueError(f"{stage} bracket size must be a power of 2, got {bracket_size}")
    round_names = _knockout_round_names(bracket_size)
    seeds = _bracket_seed_order(bracket_size)
    matches: list[GeneratedMatch] = []
    sort = sort_start
    first_round_count = bracket_size // 2

    for i in range(first_round_count):
        sa = seeds[i * 2]
        sb = seeds[i * 2 + 1]
        matches.append(
            GeneratedMatch(
                round=round_names[0],
                stage=stage,
                group_name=None,
                team_a_id=None,
                team_b_id=None,
                team_a_placeholder=slot_label(sa),
                team_b_placeholder=slot_label(sb),
                court_number=None,
                scheduled_start=None,
                sort_order=sort,
            )
        )
        sort += 1

    prev_round_start = 0
    prev_round_count = first_round_count
    for rn in round_names[1:]:
        this_count = prev_round_count // 2
        this_start = len(matches)
        for i in range(this_count):
            matches.append(
                GeneratedMatch(
                    round=rn,
                    stage=stage,
                    group_name=None,
                    team_a_id=None,
                    team_b_id=None,
                    team_a_placeholder=f"Winner match {prev_round_start + i * 2 + 1}",
                    team_b_placeholder=f"Winner match {prev_round_start + i * 2 + 2}",
                    court_number=None,
                    scheduled_start=None,
                    sort_order=sort,
                )
            )
            feeder_a = prev_round_start + i * 2
            feeder_b = prev_round_start + i * 2 + 1
            matches[feeder_a].feeds_into_index = this_start + i
            matches[feeder_a].feeds_into_slot = "A"
            matches[feeder_b].feeds_into_index = this_start + i
            matches[feeder_b].feeds_into_slot = "B"
            sort += 1
        prev_round_start = this_start
        prev_round_count = this_count

    return matches, round_names


def _knockout_round_names(bracket_size: int) -> list[str]:
    """Return round names from first knockout round to FINAL."""
    names = {
        2: ["FINAL"],
        4: ["SEMI_FINAL", "FINAL"],
        8: ["QUARTER_FINAL", "SEMI_FINAL", "FINAL"],
        16: ["ROUND_OF_16", "QUARTER_FINAL", "SEMI_FINAL", "FINAL"],
        32: ["ROUND_OF_32", "ROUND_OF_16", "QUARTER_FINAL", "SEMI_FINAL", "FINAL"],
        64: ["ROUND_OF_64", "ROUND_OF_32", "ROUND_OF_16", "QUARTER_FINAL", "SEMI_FINAL", "FINAL"],
    }
    if bracket_size in names:
        return names[bracket_size]
    # Generic fallback
    rounds: list[str] = []
    size = bracket_size
    while size > 2:
        rounds.append(f"ROUND_OF_{size}")
        size //= 2
    rounds.append("FINAL")
    return rounds


def _order_teams_for_seeding(
    teams: Sequence[TeamRef],
    mode: str,
    *,
    random_seed: int | None = None,
) -> list[TeamRef]:
    """Order teams before snake-seeding into groups."""
    items = list(teams)
    mode_norm = (mode or "alphabetical").strip().lower()
    if mode_norm == "random":
        rng = random.Random(random_seed)
        rng.shuffle(items)
        return items
    if mode_norm == "university_spread":
        # Harder-to-place cohorts first (largest university blocks), then name.
        by_uni: Counter[str] = Counter((t.university or "").strip().lower() or f"__{t.id}" for t in items)
        return sorted(
            items,
            key=lambda t: (
                -by_uni[(t.university or "").strip().lower() or f"__{t.id}"],
                (t.university or "").lower(),
                t.name.lower(),
            ),
        )
    if mode_norm == "gender_groups":
        rank = {"M": 0, "F": 1, "X": 2}
        return sorted(
            items,
            key=lambda t: (
                rank.get(_normalize_team_gender(t.gender), 2),
                t.seed is None,
                t.seed if t.seed is not None else 10_000,
                t.name.lower(),
            ),
        )
    # alphabetical (default) — honour explicit seeds when present
    return sorted(
        items,
        key=lambda t: (t.seed is None, t.seed if t.seed is not None else 10_000, t.name.lower()),
    )


def _snake_fill(ordered: Sequence[TeamRef], sizes: list[int]) -> list[list[TeamRef]]:
    """Snake-place an ordered team list into capacity-constrained groups."""
    if not sizes:
        return []
    group_count = len(sizes)
    groups: list[list[TeamRef]] = [[] for _ in range(group_count)]
    direction = 1
    g = 0
    for team in ordered:
        placed = False
        for _ in range(group_count * 2):
            if len(groups[g]) < sizes[g]:
                groups[g].append(team)
                placed = True
                break
            if direction == 1 and g == group_count - 1:
                direction = -1
            elif direction == -1 and g == 0:
                direction = 1
            else:
                g += direction
                g = max(0, min(group_count - 1, g))
        if not placed:
            idx = max(range(group_count), key=lambda i: sizes[i] - len(groups[i]))
            groups[idx].append(team)
            g = idx

        if direction == 1 and g == group_count - 1:
            direction = -1
        elif direction == -1 and g == 0:
            direction = 1
        else:
            g += direction
            g = max(0, min(group_count - 1, g))

    return [grp for grp in groups if grp]


def _university_spread_groups(teams: Sequence[TeamRef], group_size: int) -> list[list[TeamRef]]:
    """
    Greedy placement that keeps same-university teams apart when capacity allows.
    Falls back to balancing group sizes when uni keys are missing.
    """
    ordered = _order_teams_for_seeding(teams, "university_spread")
    sizes = _balanced_group_sizes(len(ordered), group_size)
    if not sizes:
        return []
    groups: list[list[TeamRef]] = [[] for _ in range(len(sizes))]
    uni_counts: list[dict[str, int]] = [defaultdict(int) for _ in sizes]

    for team in ordered:
        uni = (team.university or "").strip().lower() or f"__{team.id}"
        candidates = [i for i, size in enumerate(sizes) if len(groups[i]) < size]
        if not candidates:
            idx = max(range(len(sizes)), key=lambda i: sizes[i] - len(groups[i]))
        else:
            # Prefer fewest teammates from same uni, then fill smaller groups first.
            idx = min(
                candidates,
                key=lambda i: (uni_counts[i][uni], len(groups[i]), i),
            )
        groups[idx].append(team)
        uni_counts[idx][uni] += 1

    return [grp for grp in groups if grp]


def _normalize_team_gender(raw: str | None) -> str:
    """Return M, F, or X (mixed / unset)."""
    g = (raw or "").strip().upper()
    if g in ("M", "MALE", "MEN", "MAN"):
        return "M"
    if g in ("F", "FEMALE", "WOMEN", "WOMAN", "W"):
        return "F"
    return "X"


def _gender_groups(teams: Sequence[TeamRef], group_size: int) -> list[list[TeamRef]]:
    """
    Prefer same-gender groups of the configured size (usually 4).

    Carve as many full preferred-size men/women groups as possible, then pack
    remainders (and unset/mixed) into leftover groups near that size — typically
    one mixed group — so the total group count stays close to a normal draw
    (avoids extra tiny women-only groups that lengthen the day).
    """
    preferred = max(2, group_size)
    buckets: dict[str, list[TeamRef]] = {"M": [], "F": [], "X": []}
    for team in teams:
        buckets[_normalize_team_gender(team.gender)].append(team)

    for key in buckets:
        buckets[key].sort(
            key=lambda t: (
                t.seed is None,
                t.seed if t.seed is not None else 10_000,
                t.name.lower(),
            )
        )

    result: list[list[TeamRef]] = []
    leftovers: list[TeamRef] = list(buckets["X"])

    for key in ("M", "F"):
        pool = list(buckets[key])
        while len(pool) >= preferred:
            result.append(pool[:preferred])
            pool = pool[preferred:]
        leftovers.extend(pool)

    if leftovers:
        if len(leftovers) == 1 and result:
            idx = min(range(len(result)), key=lambda i: (len(result[i]), i))
            result[idx] = list(result[idx]) + leftovers
        elif len(leftovers) >= 2:
            sizes = _balanced_group_sizes(len(leftovers), preferred)
            if sizes:
                result.extend(_snake_fill(leftovers, sizes))
            elif result:
                idx = min(range(len(result)), key=lambda i: (len(result[i]), i))
                result[idx] = list(result[idx]) + leftovers

    # If leftovers somehow produced a singleton beside other groups, fold it in.
    if len(result) >= 2:
        singles = [g for g in result if len(g) == 1]
        others = [g for g in result if len(g) != 1]
        if singles and others:
            for solo in singles:
                idx = min(range(len(others)), key=lambda i: (len(others[i]), i))
                others[idx] = list(others[idx]) + list(solo)
            result = others

    return [grp for grp in result if grp]


def _resolve_manual_groups(
    teams: Sequence[TeamRef],
    manual_groups: Sequence[Sequence[str]],
) -> list[list[TeamRef]]:
    """Validate and materialise explicit group assignments."""
    by_id = {t.id: t for t in teams}
    expected = set(by_id)
    seen: set[str] = set()
    groups: list[list[TeamRef]] = []
    for gi, raw in enumerate(manual_groups):
        ids = [str(tid) for tid in raw if tid]
        if not ids:
            raise ValueError(f"Group {_group_letter(gi)} is empty - remove it or add teams")
        group_teams: list[TeamRef] = []
        for tid in ids:
            if tid not in by_id:
                raise ValueError(f"Unknown team in group assignment: {tid}")
            if tid in seen:
                raise ValueError(f"Team appears in more than one group: {by_id[tid].name}")
            seen.add(tid)
            group_teams.append(by_id[tid])
        groups.append(group_teams)

    missing = expected - seen
    if missing:
        names = ", ".join(by_id[tid].name for tid in sorted(missing, key=lambda x: by_id[x].name)[:5])
        extra = f" (+{len(missing) - 5} more)" if len(missing) > 5 else ""
        raise ValueError(f"Every paid entry must be in a group. Missing: {names}{extra}")
    extra_ids = seen - expected
    if extra_ids:
        raise ValueError("Group assignment includes teams that are not paid entries")
    if len(groups) >= 2 and any(len(g) < 2 for g in groups):
        raise ValueError("Manual groups cannot include a singleton group - merge it into another group")
    return groups


def _seed_into_groups(
    teams: Sequence[TeamRef],
    group_count: int,
    group_size: int,
    *,
    seeding_mode: str = "alphabetical",
    manual_groups: Sequence[Sequence[str]] | None = None,
    random_seed: int | None = None,
) -> list[list[TeamRef]]:
    """
    Place teams into groups.

    Prefer ``manual_groups`` when provided. Otherwise apply the seeding mode
    (alphabetical / random snake, or university spread).
    """
    if manual_groups is not None:
        return _resolve_manual_groups(teams, manual_groups)

    mode = (seeding_mode or "alphabetical").strip().lower()
    if mode == "manual":
        raise ValueError("Manual seeding requires group assignments")
    if mode not in SEEDING_MODES:
        raise ValueError(f"Unknown seeding mode: {seeding_mode}")

    if mode == "university_spread":
        return _university_spread_groups(teams, group_size)
    if mode == "gender_groups":
        return _gender_groups(teams, group_size)

    ordered = _order_teams_for_seeding(teams, mode, random_seed=random_seed)
    sizes = _balanced_group_sizes(len(ordered), group_size)
    if not sizes:
        return []
    if group_count != len(sizes):
        sizes = _balanced_group_sizes(len(ordered), group_size)
    return _snake_fill(ordered, sizes)


def _round_robin_pairs(team_ids: list[str]) -> list[tuple[str, str]]:
    """Circle method - each team plays every other once. No self-matches."""
    ids = list(team_ids)
    if len(ids) < 2:
        return []
    if len(ids) % 2 == 1:
        ids.append("__BYE__")
    n = len(ids)
    rounds = n - 1
    half = n // 2
    rotating = ids[1:]
    pairs: list[tuple[str, str]] = []
    for _ in range(rounds):
        left = [ids[0]] + rotating[: half - 1]
        right = list(reversed(rotating[half - 1 :]))
        for a, b in zip(left, right):
            if a == "__BYE__" or b == "__BYE__":
                continue
            if a == b:
                raise ValueError(f"Self-match generated for team {a}")
            pairs.append((a, b))
        rotating = rotating[1:] + rotating[:1]
    return pairs


def _ordinal(n: int) -> str:
    return {1: "1st", 2: "2nd", 3: "3rd", 4: "4th"}.get(n, f"{n}th")


def _bracket_seed_positions(size: int) -> list[int]:
    """
    Seed numbers 1..size in first-round left-to-right bracket order.
    Example size=8 → [1, 8, 4, 5, 2, 7, 3, 6] so top seeds meet late and byes land on top seeds.
    """
    if size < 1:
        return []
    if size == 1:
        return [1]
    half = _bracket_seed_positions(size // 2)
    out: list[int] = []
    for s in half:
        out.append(s)
        out.append(size + 1 - s)
    return out


def _advancing_placeholders(group_names: list[str], teams_advance: int) -> list[str]:
    """Ordered advancing labels (strongest / 1sts first)."""
    slots: list[str] = []
    if teams_advance == 2:
        for g in group_names:
            slots.append(f"1st Group {g}")
        for g in group_names:
            slots.append(f"2nd Group {g}")
        return slots
    for rank in range(1, teams_advance + 1):
        names = group_names if rank % 2 == 1 else list(reversed(group_names))
        for g in names:
            slots.append(f"{_ordinal(rank)} Group {g}")
    return slots


def _knockout_first_round_placeholders(
    group_names: list[str],
    teams_advance: int,
    first_round_count: int,
) -> list[tuple[str, str]]:
    """
    Build first-round KO placeholders.

    When advancing is an exact power of two and advance==2, keep classic 1A vs 2B pairing.
    Otherwise pad with single-side BYEs via standard bracket seeding - never BYE vs BYE.
    """
    group_count = len(group_names)
    bracket_size = first_round_count * 2
    if group_count < 1 or teams_advance < 1 or first_round_count < 1:
        raise ValueError("Invalid knockout placeholder inputs")

    advancing = group_count * teams_advance

    # Exact bracket, classic cross-group pairing (no byes)
    if teams_advance == 2 and advancing == bracket_size:
        pairs: list[tuple[str, str]] = []
        for i in range(group_count):
            g1 = group_names[i]
            g2 = group_names[(i + 1) % group_count] if group_count > 1 else g1
            pairs.append((f"1st Group {g1}", f"2nd Group {g2}"))
        return pairs

    slots = _advancing_placeholders(group_names, teams_advance)
    if len(slots) > bracket_size:
        raise ValueError(
            f"Advancing teams ({len(slots)}) exceed bracket size ({bracket_size})"
        )
    while len(slots) < bracket_size:
        slots.append("BYE")

    order = _bracket_seed_positions(bracket_size)
    placed = [slots[seed - 1] for seed in order]

    pairs = []
    for i in range(0, bracket_size, 2):
        a, b = placed[i], placed[i + 1]
        if a == "BYE" and b == "BYE":
            raise ValueError(
                "BYE vs BYE generated - advancing field too small for this bracket"
            )
        pairs.append((a, b))
    return pairs


def _prefer_early_score(match: GeneratedMatch, prefer_ids: set[str]) -> int:
    """Higher = schedule sooner. Prefer matches with more requested early teams."""
    return sum(tid in prefer_ids for tid in (match.team_a_id, match.team_b_id) if tid)


def _place(
    matches: Sequence[GeneratedMatch],
    placements,
    config: GeneratorConfig,
    start: datetime,
) -> datetime:
    """Write courts + kick-offs onto matches. Returns when the last one finishes."""
    if not matches:
        return start
    slot = timedelta(minutes=config.match_duration_minutes + config.court_buffer_minutes)
    clock = slot_starts(start, slot, config.lunch_break_start, config.lunch_break_minutes)
    times = [next(clock) for _ in range(max(p.slot for p in placements) + 1)]
    for m, p in zip(matches, placements):
        m.court_number = p.court
        m.scheduled_start = times[p.slot]
    return times[-1] + slot


def _schedule_group_matches(
    matches: list[GeneratedMatch], config: GeneratorConfig, start: datetime
) -> datetime:
    prefer = {tid for tid in config.prefer_early_team_ids if tid}
    jobs = [
        PackJob(
            teams=(m.team_a_id, m.team_b_id),
            cluster=m.group_name or "",
            prefer=_prefer_early_score(m, prefer),
        )
        for m in matches
    ]
    end = _place(matches, pack_round_robin(jobs, config.courts), config, start)
    # List fixtures in the order they are played
    sort_start = min((m.sort_order for m in matches), default=0)
    matches.sort(key=lambda m: (m.scheduled_start, m.court_number))
    for i, m in enumerate(matches, start=sort_start):
        m.sort_order = i
    return end


def _is_bye_match(m: GeneratedMatch) -> bool:
    """One side is an empty BYE slot, so the match is never played."""
    return (not m.team_a_id and (m.team_a_placeholder or "").upper() == "BYE") or (
        not m.team_b_id and (m.team_b_placeholder or "").upper() == "BYE"
    )


def _schedule_brackets(
    brackets: Sequence[list[GeneratedMatch]], config: GeneratorConfig, start: datetime
) -> datetime:
    """
    Schedule one or more knockout trees in the same court pool, so Cup and Shield run
    side by side. ``feeds_into_index`` is relative to each tree. Byes take no court.
    """
    playable: list[GeneratedMatch] = []
    jobs: list[PackJob] = []
    for n, tree in enumerate(brackets):
        feeders: dict[int, list[int]] = defaultdict(list)
        for i, m in enumerate(tree):
            if m.feeds_into_index is not None:
                feeders[m.feeds_into_index].append(i)
        job_index: dict[int, int] = {}
        for i, m in enumerate(tree):  # trees are listed first round → final
            if _is_bye_match(m):
                m.court_number = None
                m.scheduled_start = None
                continue
            job_index[i] = len(jobs)
            playable.append(m)
            jobs.append(
                PackJob(
                    cluster=str(n),
                    deps=tuple(job_index[f] for f in feeders[i] if f in job_index),
                )
            )
    return _place(playable, pack_bracket(jobs, config.courts), config, start)


def _schedule_social_round(
    matches: list[GeneratedMatch], config: GeneratorConfig, start: datetime
) -> datetime:
    """Every match in a social round has different players, so they share one slot."""
    jobs = [
        PackJob(teams=(*(m.side_a_entry_ids or ()), *(m.side_b_entry_ids or ())))
        for m in matches
    ]
    return _place(matches, pack_bracket(jobs, config.courts), config, start)


class GroupKnockoutGenerator:
    """Group stage → knockout. Configurable team counts (not hard-coded to 48)."""

    def generate(self, config: GeneratorConfig) -> GeneratedTournament:
        teams = [t for t in config.teams if t.id]
        n = len(teams)
        if n < 2:
            raise ValueError("Need at least 2 teams to generate a tournament")
        if config.courts < 1:
            raise ValueError("Need at least 1 court")
        if config.group_size < 2:
            raise ValueError("group_size must be >= 2")
        groups_only = (config.format or "").upper() == "GROUP_STAGE"
        if not groups_only:
            if config.teams_advance_per_group < 1:
                raise ValueError("teams_advance_per_group must be >= 1")
            if config.teams_advance_per_group > config.group_size:
                raise ValueError(
                    f"teams_advance_per_group ({config.teams_advance_per_group}) "
                    f"cannot exceed group_size ({config.group_size})"
                )
        if config.match_duration_minutes < 1:
            raise ValueError("match_duration_minutes must be >= 1")

        planned_sizes = _balanced_group_sizes(n, config.group_size)
        group_count = len(planned_sizes)
        seeded_groups = _seed_into_groups(
            teams,
            group_count,
            config.group_size,
            seeding_mode=config.seeding_mode,
            manual_groups=config.manual_groups,
            random_seed=config.random_seed,
        )
        seeded_groups = [g for g in seeded_groups if g]
        group_count = len(seeded_groups)
        if group_count < 1:
            raise ValueError("Could not form groups from the paid entries")

        min_group_size = min(len(g) for g in seeded_groups)
        if groups_only:
            requested_advance = 0
            effective_advance = 0
            advance_adjusted = False
        else:
            requested_advance = config.teams_advance_per_group
            effective_advance = min(requested_advance, min_group_size)
            advance_adjusted = effective_advance != requested_advance
            if effective_advance < 1:
                raise ValueError(
                    f"Cannot advance teams: smallest group has only {min_group_size} "
                    f"{'entry' if min_group_size == 1 else 'entries'}."
                )

        result = GeneratedTournament(
            group_sizes=[len(g) for g in seeded_groups],
            advance_per_group=effective_advance,
            advance_adjusted=advance_adjusted,
        )
        group_matches: list[GeneratedMatch] = []
        sort = 0

        for gi, group_teams in enumerate(seeded_groups):
            name = _group_letter(gi)
            result.groups.append(
                GeneratedGroup(
                    name=name,
                    sort_order=gi,
                    team_ids=[t.id for t in group_teams],
                )
            )
            pairs = _round_robin_pairs([t.id for t in group_teams])
            # Sanity: unique unordered pairs, no self
            seen: set[frozenset[str]] = set()
            for a, b in pairs:
                if a == b:
                    raise ValueError(f"Self-match in group {name}: {a}")
                key = frozenset({a, b})
                if key in seen:
                    raise ValueError(f"Duplicate fixture in group {name}: {a} vs {b}")
                seen.add(key)
                group_matches.append(
                    GeneratedMatch(
                        round=f"GROUP_{name}",
                        stage="GROUP",
                        group_name=name,
                        team_a_id=a,
                        team_b_id=b,
                        team_a_placeholder=None,
                        team_b_placeholder=None,
                        court_number=None,
                        scheduled_start=None,
                        sort_order=sort,
                    )
                )
                sort += 1

        last_group_end = _schedule_group_matches(group_matches, config, config.start_time)
        result.matches.extend(group_matches)

        # Groups only — no knockout
        if groups_only:
            return result

        # Championship + Plate dual brackets
        if config.enable_plate:
            champ, plate, plate_byes = fit_cup_and_shield(
                n, config.championship_size, config.plate_size
            )
            result.enable_plate = True
            result.championship_size = champ
            result.plate_size = plate
            result.bye_slots = plate_byes
            # Advance enough per group so standings can fill both brackets later
            needed = champ + plate - plate_byes
            result.advance_per_group = max(
                effective_advance,
                min(config.group_size, math.ceil(needed / max(1, group_count))),
            )

            champ_matches, champ_rounds = _build_seeded_bracket(
                stage="KNOCKOUT",
                bracket_size=champ,
                placeholder_prefix="Championship seed",
                sort_start=sort,
            )
            sort += len(champ_matches)
            plate_matches, plate_rounds = _build_seeded_bracket(
                stage="PLATE",
                bracket_size=plate,
                placeholder_prefix="Plate seed",
                sort_start=sort,
                entrants=plate - plate_byes,
            )
            result.knockout_rounds = champ_rounds
            result.plate_rounds = plate_rounds

            _schedule_brackets([champ_matches, plate_matches], config, last_group_end)
            result.matches.extend(champ_matches)
            result.matches.extend(plate_matches)
            return result

        # Single knockout bracket (classic)
        advancing = group_count * effective_advance
        if advancing < 2:
            return result

        bracket_size = _next_power_of_two(advancing)
        if bracket_size < advancing:
            raise ValueError("Internal error: bracket_size < advancing teams")
        result.bye_slots = bracket_size - advancing

        round_names = _knockout_round_names(bracket_size)
        result.knockout_rounds = round_names

        ko_matches: list[GeneratedMatch] = []
        first_round_count = bracket_size // 2

        group_names = [_group_letter(i) for i in range(group_count)]
        placeholders = _knockout_first_round_placeholders(
            group_names, effective_advance, first_round_count
        )

        for i in range(first_round_count):
            pa, pb = placeholders[i]
            ko_matches.append(
                GeneratedMatch(
                    round=round_names[0],
                    stage="KNOCKOUT",
                    group_name=None,
                    team_a_id=None,
                    team_b_id=None,
                    team_a_placeholder=pa,
                    team_b_placeholder=pb,
                    court_number=None,
                    scheduled_start=None,
                    sort_order=sort,
                )
            )
            sort += 1

        prev_round_start = 0
        prev_round_count = first_round_count
        for rn in round_names[1:]:
            this_count = prev_round_count // 2
            this_start = len(ko_matches)
            for i in range(this_count):
                ko_matches.append(
                    GeneratedMatch(
                        round=rn,
                        stage="KNOCKOUT",
                        group_name=None,
                        team_a_id=None,
                        team_b_id=None,
                        team_a_placeholder=f"Winner match {prev_round_start + i * 2 + 1}",
                        team_b_placeholder=f"Winner match {prev_round_start + i * 2 + 2}",
                        court_number=None,
                        scheduled_start=None,
                        sort_order=sort,
                    )
                )
                feeder_a = prev_round_start + i * 2
                feeder_b = prev_round_start + i * 2 + 1
                ko_matches[feeder_a].feeds_into_index = this_start + i
                ko_matches[feeder_a].feeds_into_slot = "A"
                ko_matches[feeder_b].feeds_into_index = this_start + i
                ko_matches[feeder_b].feeds_into_slot = "B"
                sort += 1
            prev_round_start = this_start
            prev_round_count = this_count

        _schedule_brackets([ko_matches], config, last_group_end)
        result.matches.extend(ko_matches)
        return result


class RoundRobinGenerator:
    """Single round-robin across all teams (no groups/knockout)."""

    def generate(self, config: GeneratorConfig) -> GeneratedTournament:
        teams = list(config.teams)
        if len(teams) < 2:
            raise ValueError("Need at least 2 teams")
        result = GeneratedTournament(
            group_sizes=[len(teams)],
            advance_per_group=0,
            advance_adjusted=False,
            bye_slots=0,
        )
        result.groups.append(GeneratedGroup(name="A", sort_order=0, team_ids=[t.id for t in teams]))
        pairs = _round_robin_pairs([t.id for t in teams])
        matches: list[GeneratedMatch] = []
        for i, (a, b) in enumerate(pairs):
            if a == b:
                raise ValueError(f"Self-match: {a}")
            matches.append(
                GeneratedMatch(
                    round="GROUP_A",
                    stage="GROUP",
                    group_name="A",
                    team_a_id=a,
                    team_b_id=b,
                    team_a_placeholder=None,
                    team_b_placeholder=None,
                    court_number=None,
                    scheduled_start=None,
                    sort_order=i,
                )
            )
        _schedule_group_matches(matches, config, config.start_time)
        result.matches = matches
        return result


class StraightKnockoutGenerator:
    """Single-elimination bracket seeded from the entry list (byes when needed)."""

    def generate(self, config: GeneratorConfig) -> GeneratedTournament:
        teams = [t for t in config.teams if t.id]
        n = len(teams)
        if n < 2:
            raise ValueError("Need at least 2 teams for knockout")
        if config.courts < 1:
            raise ValueError("Need at least 1 court")

        ordered = sorted(
            teams,
            key=lambda t: (
                t.seed is None,
                t.seed if t.seed is not None else 10**9,
                (t.name or "").lower(),
            ),
        )
        bracket_size = _next_power_of_two(n)
        bye_slots = bracket_size - n
        by_seed = {i + 1: ordered[i] for i in range(n)}
        round_names = _knockout_round_names(bracket_size)
        seed_order = _bracket_seed_order(bracket_size)

        result = GeneratedTournament(
            group_sizes=[],
            advance_per_group=0,
            advance_adjusted=False,
            bye_slots=bye_slots,
            championship_size=bracket_size,
            knockout_rounds=round_names,
        )

        ko_matches: list[GeneratedMatch] = []
        sort = 0
        first_round_count = bracket_size // 2

        for i in range(first_round_count):
            sa = seed_order[i * 2]
            sb = seed_order[i * 2 + 1]
            team_a = by_seed.get(sa)
            team_b = by_seed.get(sb)
            ko_matches.append(
                GeneratedMatch(
                    round=round_names[0],
                    stage="KNOCKOUT",
                    group_name=None,
                    team_a_id=team_a.id if team_a else None,
                    team_b_id=team_b.id if team_b else None,
                    team_a_placeholder=None if team_a else "BYE",
                    team_b_placeholder=None if team_b else "BYE",
                    court_number=None,
                    scheduled_start=None,
                    sort_order=sort,
                )
            )
            sort += 1

        prev_round_start = 0
        prev_round_count = first_round_count
        for rn in round_names[1:]:
            this_count = prev_round_count // 2
            this_start = len(ko_matches)
            for i in range(this_count):
                ko_matches.append(
                    GeneratedMatch(
                        round=rn,
                        stage="KNOCKOUT",
                        group_name=None,
                        team_a_id=None,
                        team_b_id=None,
                        team_a_placeholder=f"Winner match {prev_round_start + i * 2 + 1}",
                        team_b_placeholder=f"Winner match {prev_round_start + i * 2 + 2}",
                        court_number=None,
                        scheduled_start=None,
                        sort_order=sort,
                    )
                )
                feeder_a = prev_round_start + i * 2
                feeder_b = prev_round_start + i * 2 + 1
                ko_matches[feeder_a].feeds_into_index = this_start + i
                ko_matches[feeder_a].feeds_into_slot = "A"
                ko_matches[feeder_b].feeds_into_index = this_start + i
                ko_matches[feeder_b].feeds_into_slot = "B"
                sort += 1
            prev_round_start = this_start
            prev_round_count = this_count

        _schedule_brackets([ko_matches], config, config.start_time)
        result.matches = ko_matches
        return result


def _mexicano_courts(
    ranked: Sequence[TeamRef],
    *,
    courts: int,
    games_played: dict[str, int] | None = None,
    round_index: int = 1,
) -> list[tuple[tuple[TeamRef, TeamRef], tuple[TeamRef, TeamRef]]]:
    """
    Split ranked players (best first) into courts of four: 1st + 4th vs 2nd + 3rd.

    When there are more players than spots, whoever has played least goes on, so
    the same people never sit out twice in a row while others keep playing.
    """
    spots = min(len(ranked) // 4, max(1, courts)) * 4
    played = games_played or {}
    n = len(ranked)
    # Shift who sits out among equals so it is not always the bottom of the table
    shift = (round_index - 1) * spots
    chosen = sorted(
        range(n), key=lambda i: (played.get(ranked[i].id, 0), (i - shift) % n)
    )[:spots]
    active = [ranked[i] for i in sorted(chosen)]
    return [
        ((g[0], g[3]), (g[1], g[2]))
        for g in (active[i : i + 4] for i in range(0, len(active), 4))
    ]


def _append_social_round(
    *,
    result: GeneratedTournament,
    round_index: int,
    pairings: list[tuple[tuple[TeamRef, TeamRef], tuple[TeamRef, TeamRef]]],
    sort_start: int,
) -> int:
    sort = sort_start
    round_name = f"ROUND_{round_index}"
    for a_pair, b_pair in pairings:
        ids = {a_pair[0].id, a_pair[1].id, b_pair[0].id, b_pair[1].id}
        if len(ids) != 4:
            raise ValueError(f"Invalid social pairing in {round_name}: repeated player")
        result.matches.append(
            GeneratedMatch(
                round=round_name,
                stage="SOCIAL",
                group_name=None,
                team_a_id=None,
                team_b_id=None,
                team_a_placeholder=None,
                team_b_placeholder=None,
                court_number=None,
                scheduled_start=None,
                sort_order=sort,
                side_a_entry_ids=(a_pair[0].id, a_pair[1].id),
                side_b_entry_ids=(b_pair[0].id, b_pair[1].id),
            )
        )
        sort += 1
    return sort


class AmericanoGenerator:
    """Individual players; partners rotate each round (all rounds generated upfront)."""

    def generate(self, config: GeneratorConfig) -> GeneratedTournament:
        teams = [t for t in config.teams if t.id]
        n = len(teams)
        if n < 4:
            raise ValueError("Americano needs at least 4 players")
        if config.courts < 1:
            raise ValueError("Need at least 1 court")
        rounds = max(1, int(config.social_rounds or 8))
        by_id = {t.id: t for t in teams}

        result = GeneratedTournament(
            group_sizes=[],
            advance_per_group=0,
            advance_adjusted=False,
            bye_slots=0,
        )
        plan = pair_social_rounds(
            list(by_id), courts=config.courts, rounds=rounds, seed=config.random_seed
        )
        clock = config.start_time
        sort = 0
        for r, courts in enumerate(plan, start=1):
            pairings = [
                ((by_id[a1], by_id[a2]), (by_id[b1], by_id[b2]))
                for (a1, a2), (b1, b2) in courts
            ]
            sort = _append_social_round(
                result=result, round_index=r, pairings=pairings, sort_start=sort
            )
            clock = _schedule_social_round(result.matches[-len(pairings) :], config, clock)
        return result


class MexicanoGenerator:
    """Individual players; round 1 by seed, later rounds added from live standings."""

    def generate(self, config: GeneratorConfig) -> GeneratedTournament:
        teams = [t for t in config.teams if t.id]
        n = len(teams)
        if n < 4:
            raise ValueError("Mexicano needs at least 4 players")
        if config.courts < 1:
            raise ValueError("Need at least 1 court")

        ordered = sorted(
            teams,
            key=lambda t: (
                t.seed is None,
                t.seed if t.seed is not None else 10**9,
                (t.name or "").lower(),
            ),
        )
        result = GeneratedTournament(
            group_sizes=[],
            advance_per_group=0,
            advance_adjusted=False,
            bye_slots=0,
        )
        pairings = _mexicano_courts(ordered, courts=config.courts)
        _append_social_round(
            result=result,
            round_index=1,
            pairings=pairings,
            sort_start=0,
        )
        _schedule_social_round(result.matches, config, config.start_time)
        return result


def build_mexicano_next_round(
    *,
    ranked_teams: list[TeamRef],
    courts: int,
    round_index: int,
    start_time: datetime,
    match_duration_minutes: int,
    court_buffer_minutes: int = 0,
    lunch_break_start: datetime | None = None,
    lunch_break_minutes: int = 0,
    sort_start: int = 0,
    games_played: dict[str, int] | None = None,
) -> GeneratedTournament:
    """Build a single Mexicano round from current ranking (best → worst)."""
    if len(ranked_teams) < 4:
        raise ValueError("Mexicano needs at least 4 players for the next round")
    if round_index < 2:
        raise ValueError("Next Mexicano round must be 2+")
    result = GeneratedTournament(group_sizes=[], advance_per_group=0)
    pairings = _mexicano_courts(
        ranked_teams, courts=courts, games_played=games_played, round_index=round_index
    )
    _append_social_round(
        result=result,
        round_index=round_index,
        pairings=pairings,
        sort_start=sort_start,
    )
    config = GeneratorConfig(
        teams=ranked_teams,
        courts=courts,
        match_duration_minutes=match_duration_minutes,
        start_time=start_time,
        court_buffer_minutes=court_buffer_minutes,
        lunch_break_start=lunch_break_start,
        lunch_break_minutes=lunch_break_minutes,
    )
    _schedule_social_round(result.matches, config, start_time)
    return result


GENERATORS: dict[str, FormatGenerator] = {
    "GROUP_KNOCKOUT": GroupKnockoutGenerator(),
    "GROUP_STAGE": GroupKnockoutGenerator(),
    "ROUND_ROBIN": RoundRobinGenerator(),
    "STRAIGHT_KNOCKOUT": StraightKnockoutGenerator(),
    "AMERICANO": AmericanoGenerator(),
    "MEXICANO": MexicanoGenerator(),
}


def generate_tournament(config: GeneratorConfig) -> GeneratedTournament:
    fmt = (config.format or "GROUP_KNOCKOUT").upper()
    gen = GENERATORS.get(fmt)
    if gen is None:
        raise ValueError(f"Unsupported format: {fmt}. Supported: {', '.join(sorted(GENERATORS))}")
    # Keep format on config so GroupKnockoutGenerator can detect GROUP_STAGE
    config.format = fmt
    result = gen.generate(config)
    validate_generated(result, expected_team_ids={t.id for t in config.teams}, format=fmt)
    return result


def validate_generated(
    result: GeneratedTournament,
    expected_team_ids: set[str],
    format: str = "GROUP_KNOCKOUT",
) -> None:
    """Hard invariants - fail loudly rather than produce broken brackets."""
    fmt = (format or "GROUP_KNOCKOUT").upper()
    social = fmt in ("AMERICANO", "MEXICANO")
    knockout_only = fmt == "STRAIGHT_KNOCKOUT"

    assigned = set()
    for g in result.groups:
        for tid in g.team_ids:
            if tid in assigned:
                raise ValueError(f"Team {tid} assigned to multiple groups")
            assigned.add(tid)

    if not knockout_only and not social:
        if assigned != expected_team_ids:
            missing = expected_team_ids - assigned
            extra = assigned - expected_team_ids
            raise ValueError(f"Group assignment mismatch. Missing={missing} Extra={extra}")
    elif assigned and assigned != expected_team_ids:
        # Social/KO may omit groups; if present they must still be exact
        missing = expected_team_ids - assigned
        extra = assigned - expected_team_ids
        raise ValueError(f"Group assignment mismatch. Missing={missing} Extra={extra}")

    for m in result.matches:
        if m.team_a_id and m.team_b_id and m.team_a_id == m.team_b_id:
            raise ValueError(f"Self-match in {m.round}: {m.team_a_id}")
        if m.stage == "GROUP":
            if not m.team_a_id or not m.team_b_id:
                raise ValueError(f"Group match missing teams: {m.round}")
            if m.team_a_id not in expected_team_ids or m.team_b_id not in expected_team_ids:
                raise ValueError("Group match references unknown team")
        if m.stage == "SOCIAL":
            if not m.side_a_entry_ids or not m.side_b_entry_ids:
                raise ValueError(f"Social match missing side pairings: {m.round}")
            side_ids = set(m.side_a_entry_ids) | set(m.side_b_entry_ids)
            if len(side_ids) != 4:
                raise ValueError(f"Social match must have 4 distinct players: {m.round}")
            if not side_ids <= expected_team_ids:
                raise ValueError(f"Social match references unknown entry: {m.round}")
        if m.stage in ("KNOCKOUT", "PLATE"):
            a_bye = (m.team_a_placeholder or "").upper() == "BYE" and not m.team_a_id
            b_bye = (m.team_b_placeholder or "").upper() == "BYE" and not m.team_b_id
            if a_bye and b_bye:
                raise ValueError(f"BYE vs BYE in {m.round}")

    if knockout_only or social:
        return

    # Count team appearances in group stage - each pair once
    appearances: Counter[str] = Counter()
    for m in result.matches:
        if m.stage == "GROUP":
            appearances[m.team_a_id or ""] += 1
            appearances[m.team_b_id or ""] += 1
    for tid in expected_team_ids:
        group = next(g for g in result.groups if tid in g.team_ids)
        expected_games = len(group.team_ids) - 1
        if appearances[tid] != expected_games:
            raise ValueError(
                f"Team {tid} has {appearances[tid]} group matches, expected {expected_games}"
            )
