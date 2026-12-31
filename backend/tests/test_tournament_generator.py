"""Automated tests for the tournament generator - the critical correctness surface."""

from __future__ import annotations

from collections import Counter, defaultdict
from datetime import datetime, timedelta
from itertools import combinations

import pytest

from app.services.tournament_generator import (
    GeneratorConfig,
    TeamRef,
    build_mexicano_next_round,
    fit_cup_and_shield,
    generate_tournament,
    preview_draw,
    _balanced_group_sizes,
    _round_robin_pairs,
    _next_power_of_two,
    validate_generated,
)


def _teams(n: int) -> list[TeamRef]:
    return [TeamRef(id=f"t{i}", name=f"Team {i}", seed=i) for i in range(1, n + 1)]


def _config(n: int, courts: int = 6, group_size: int = 4, advance: int = 2) -> GeneratorConfig:
    return GeneratorConfig(
        teams=_teams(n),
        courts=courts,
        match_duration_minutes=20,
        start_time=datetime(2026, 6, 15, 10, 0),
        group_size=group_size,
        teams_advance_per_group=advance,
        format="GROUP_KNOCKOUT",
    )


def test_round_robin_no_self_matches():
    ids = [f"t{i}" for i in range(4)]
    pairs = _round_robin_pairs(ids)
    for a, b in pairs:
        assert a != b
    # Each unordered pair exactly once
    unordered = [frozenset({a, b}) for a, b in pairs]
    assert len(unordered) == len(set(unordered))
    assert len(pairs) == len(list(combinations(ids, 2)))


def test_round_robin_odd_count():
    ids = [f"t{i}" for i in range(5)]
    pairs = _round_robin_pairs(ids)
    for a, b in pairs:
        assert a != b
        assert a != "__BYE__" and b != "__BYE__"
    assert len(pairs) == len(list(combinations(ids, 2)))


@pytest.mark.parametrize("n", [8, 12, 16, 24, 32, 48, 64])
def test_group_knockout_all_teams_assigned(n):
    result = generate_tournament(_config(n))
    assigned = [tid for g in result.groups for tid in g.team_ids]
    assert len(assigned) == n
    assert len(set(assigned)) == n
    assert set(assigned) == {t.id for t in _teams(n)}


@pytest.mark.parametrize("n", [8, 16, 48])
def test_no_self_matches_anywhere(n):
    result = generate_tournament(_config(n))
    for m in result.matches:
        if m.team_a_id and m.team_b_id:
            assert m.team_a_id != m.team_b_id, f"Self-match in {m.round}"


@pytest.mark.parametrize("n,group_size", [(48, 4), (32, 4), (16, 4), (12, 3)])
def test_each_team_plays_everyone_in_group(n, group_size):
    result = generate_tournament(_config(n, group_size=group_size))
    for g in result.groups:
        expected_pairs = {frozenset(p) for p in combinations(g.team_ids, 2)}
        actual = {
            frozenset({m.team_a_id, m.team_b_id})
            for m in result.matches
            if m.group_name == g.name and m.stage == "GROUP"
        }
        assert actual == expected_pairs


def test_classic_48_teams_6_courts():
    result = generate_tournament(_config(48, courts=6, group_size=4, advance=2))
    assert len(result.groups) == 12
    assert all(len(g.team_ids) == 4 for g in result.groups)
    # 12 groups * C(4,2)=6 = 72 group matches
    group_matches = [m for m in result.matches if m.stage == "GROUP"]
    assert len(group_matches) == 72
    # 12*2=24 advance → bracket of 32 → R32 has 16 matches
    assert "ROUND_OF_32" in result.knockout_rounds
    assert result.knockout_rounds[-1] == "FINAL"
    r32 = [m for m in result.matches if m.round == "ROUND_OF_32"]
    assert len(r32) == 16
    finals = [m for m in result.matches if m.round == "FINAL"]
    assert len(finals) == 1


def test_courts_assigned_and_times_monotonic_per_court():
    result = generate_tournament(_config(16, courts=4))
    by_court: dict[int, list] = defaultdict(list)
    for m in result.matches:
        assert m.court_number is not None
        assert 1 <= m.court_number <= 4
        assert m.scheduled_start is not None
        by_court[m.court_number].append(m.scheduled_start)
    for times in by_court.values():
        assert times == sorted(times)


def test_knockout_feeders_no_team_plays_itself_placeholder():
    result = generate_tournament(_config(16))
    ko = [m for m in result.matches if m.stage == "KNOCKOUT"]
    for m in ko:
        if m.team_a_placeholder and m.team_b_placeholder:
            # Placeholders for same match should differ when both are concrete group refs
            if m.team_a_placeholder.startswith("1st") or m.team_a_placeholder.startswith("2nd"):
                assert m.team_a_placeholder != m.team_b_placeholder


def test_unsupported_format_raises():
    cfg = _config(8)
    cfg.format = "SWISS"
    with pytest.raises(ValueError, match="Unsupported"):
        generate_tournament(cfg)


def test_straight_knockout_with_byes():
    cfg = _config(6)
    cfg.format = "STRAIGHT_KNOCKOUT"
    result = generate_tournament(cfg)
    assert result.bye_slots == 2
    assert result.championship_size == 8
    assert not result.groups
    first = [m for m in result.matches if m.round == result.knockout_rounds[0]]
    assert len(first) == 4
    bye_matches = [
        m
        for m in first
        if (m.team_a_placeholder or "").upper() == "BYE"
        or (m.team_b_placeholder or "").upper() == "BYE"
    ]
    assert len(bye_matches) == 2


def test_group_stage_has_no_knockout():
    cfg = _config(8, group_size=4)
    cfg.format = "GROUP_STAGE"
    result = generate_tournament(cfg)
    assert len(result.groups) == 2
    assert all(m.stage == "GROUP" for m in result.matches)
    assert not result.knockout_rounds


def test_americano_rotating_sides():
    cfg = _config(8, courts=2)
    cfg.format = "AMERICANO"
    cfg.social_rounds = 4
    cfg.random_seed = 7
    result = generate_tournament(cfg)
    assert not result.groups
    assert len(result.matches) == 8  # 2 courts * 4 rounds
    for m in result.matches:
        assert m.stage == "SOCIAL"
        assert m.side_a_entry_ids and m.side_b_entry_ids
        ids = set(m.side_a_entry_ids) | set(m.side_b_entry_ids)
        assert len(ids) == 4


def test_mexicano_round_one_only():
    cfg = _config(8, courts=2)
    cfg.format = "MEXICANO"
    cfg.social_rounds = 6
    result = generate_tournament(cfg)
    assert len(result.matches) == 2
    assert all(m.round == "ROUND_1" for m in result.matches)
    # Seeded mexicano: top 4 on court 1 are 1+4 vs 2+3
    first = result.matches[0]
    assert first.side_a_entry_ids == ("t1", "t4")
    assert first.side_b_entry_ids == ("t2", "t3")


def test_too_few_teams_raises():
    with pytest.raises(ValueError, match="at least 2"):
        generate_tournament(_config(1))


def test_validate_catches_self_match():
    result = generate_tournament(_config(8))
    result.matches[0].team_b_id = result.matches[0].team_a_id
    with pytest.raises(ValueError, match="Self-match"):
        validate_generated(result, {t.id for t in _teams(8)})


def test_next_power_of_two():
    assert _next_power_of_two(1) == 1
    assert _next_power_of_two(2) == 2
    assert _next_power_of_two(3) == 4
    assert _next_power_of_two(24) == 32
    assert _next_power_of_two(48) == 64


def test_round_robin_format():
    cfg = _config(6)
    cfg.format = "ROUND_ROBIN"
    result = generate_tournament(cfg)
    assert len(result.groups) == 1
    assert len(result.matches) == 15  # C(6,2)
    assert all(m.stage == "GROUP" for m in result.matches)


def test_appearances_balanced_within_group():
    result = generate_tournament(_config(48))
    appearances: Counter[str] = Counter()
    for m in result.matches:
        if m.stage == "GROUP":
            appearances[m.team_a_id] += 1
            appearances[m.team_b_id] += 1
    for tid, count in appearances.items():
        assert count == 3  # 4-team groups → 3 matches each


def test_team_conflict_schedule_no_overlap():
    result = generate_tournament(_config(8, courts=2, group_size=4, advance=2))
    by_team: dict[str, list] = defaultdict(list)
    for m in result.matches:
        if m.stage != "GROUP":
            continue
        assert m.scheduled_start is not None
        for tid in (m.team_a_id, m.team_b_id):
            for prev_start in by_team[tid]:
                assert prev_start != m.scheduled_start
            by_team[tid].append(m.scheduled_start)


def test_advance_one_placeholders():
    result = generate_tournament(_config(8, group_size=4, advance=1))
    ko_first = [m for m in result.matches if m.stage == "KNOCKOUT"][0].round
    first = [m for m in result.matches if m.round == ko_first]
    labels = []
    for m in first:
        labels.append(m.team_a_placeholder)
        labels.append(m.team_b_placeholder)
    assert any(l and l.startswith("1st") for l in labels)
    assert not any(l and l.startswith("2nd") for l in labels)


def test_no_bye_vs_bye_when_padding_bracket():
    """24 advance → R32 needs 8 single-side byes, never BYE vs BYE."""
    result = generate_tournament(_config(48, courts=6, group_size=4, advance=2))
    r32 = [m for m in result.matches if m.round == "ROUND_OF_32"]
    assert len(r32) == 16
    bye_sides = 0
    for m in r32:
        a_bye = (m.team_a_placeholder or "").upper() == "BYE"
        b_bye = (m.team_b_placeholder or "").upper() == "BYE"
        assert not (a_bye and b_bye), f"BYE vs BYE in {m.team_a_placeholder} vs {m.team_b_placeholder}"
        if a_bye or b_bye:
            bye_sides += 1
            assert bool(a_bye) != bool(b_bye)
    assert bye_sides == 8  # 32 - 24


def _assert_schedule_sound(result, courts: int, minutes: int = 20):
    """No court or team double-booked, and no knockout match before its feeders finish."""
    slot = timedelta(minutes=minutes)
    seen_courts = set()
    seen_teams = set()
    for m in result.matches:
        if m.scheduled_start is None:
            # Only byes go without a court
            assert "BYE" in (m.team_a_placeholder, m.team_b_placeholder)
            continue
        assert 1 <= m.court_number <= courts
        assert (m.scheduled_start, m.court_number) not in seen_courts
        seen_courts.add((m.scheduled_start, m.court_number))
        sides = [m.team_a_id, m.team_b_id, *(m.side_a_entry_ids or ()), *(m.side_b_entry_ids or ())]
        for tid in filter(None, sides):
            assert (m.scheduled_start, tid) not in seen_teams
            seen_teams.add((m.scheduled_start, tid))
    for stage in ("KNOCKOUT", "PLATE"):
        tree = [m for m in result.matches if m.stage == stage]
        for m in tree:
            if m.feeds_into_index is not None and m.scheduled_start:
                assert tree[m.feeds_into_index].scheduled_start >= m.scheduled_start + slot
    group_starts = [m.scheduled_start for m in result.matches if m.stage == "GROUP"]
    ko_starts = [
        m.scheduled_start for m in result.matches if m.stage != "GROUP" and m.scheduled_start
    ]
    if group_starts and ko_starts:
        assert min(ko_starts) >= max(group_starts) + slot


def _per_slot(matches) -> list[int]:
    counts = Counter(m.scheduled_start for m in matches if m.scheduled_start)
    return [counts[k] for k in sorted(counts)]


def _dual_config(n: int, courts: int, cup: int = 16, shield: int = 16) -> GeneratorConfig:
    cfg = _config(n, courts=courts)
    cfg.enable_plate = True
    cfg.championship_size = cup
    cfg.plate_size = shield
    return cfg


def test_knockout_never_starts_before_feeders():
    result = generate_tournament(_config(48, courts=6, group_size=4, advance=2))
    _assert_schedule_sound(result, courts=6)


@pytest.mark.parametrize("n,courts", [(32, 4), (32, 6), (48, 6), (40, 5), (36, 3)])
def test_cup_and_shield_run_together_and_fill_courts(n, courts):
    result = generate_tournament(_dual_config(n, courts))
    _assert_schedule_sound(result, courts)
    cup = [m for m in result.matches if m.stage == "KNOCKOUT"]
    shield = [m for m in result.matches if m.stage == "PLATE"]
    # Both start in the first knockout slot
    assert min(m.scheduled_start for m in cup) == min(m.scheduled_start for m in shield)
    # Every court is busy until only the closing rounds are left
    counts = _per_slot(cup + shield)
    assert all(c == courts for c in counts[:-3])
    # 30 matches, last rounds limited by the bracket itself: nothing shorter exists
    assert len(counts) <= -(-30 // courts) + 2


@pytest.mark.parametrize("n,courts,group_size", [(16, 4, 4), (24, 5, 4), (20, 4, 5), (30, 7, 3), (11, 3, 4)])
def test_group_stage_has_no_idle_courts(n, courts, group_size):
    cfg = _config(n, courts=courts, group_size=group_size)
    cfg.format = "GROUP_STAGE"
    result = generate_tournament(cfg)
    _assert_schedule_sound(result, courts)
    counts = _per_slot(result.matches)
    sizes = [len(g.team_ids) for g in result.groups]
    # A group of k can use at most k // 2 courts at once
    longest_group = max(s if s % 2 else s - 1 for s in sizes)
    assert len(counts) == max(-(-len(result.matches) // courts), longest_group)


@pytest.mark.parametrize("n", [5, 9, 10, 16])
def test_round_robin_is_as_short_as_possible(n):
    cfg = _config(n, courts=3)
    cfg.format = "ROUND_ROBIN"
    result = generate_tournament(cfg)
    _assert_schedule_sound(result, 3)
    rounds = n if n % 2 else n - 1
    assert len(_per_slot(result.matches)) == max(-(-len(result.matches) // 3), rounds)


def test_schedule_skips_lunch():
    cfg = _dual_config(32, 6)
    cfg.lunch_break_start = cfg.start_time + timedelta(minutes=130)
    cfg.lunch_break_minutes = 45
    result = generate_tournament(cfg)
    _assert_schedule_sound(result, 6)
    lunch_end = cfg.lunch_break_start + timedelta(minutes=45)
    for m in result.matches:
        clear = (
            m.scheduled_start + timedelta(minutes=20) <= cfg.lunch_break_start
            or m.scheduled_start >= lunch_end
        )
        assert clear


@pytest.mark.parametrize(
    "n,cup,shield,expected",
    [
        (32, 16, 16, (16, 16, 0)),
        (28, 16, 16, (16, 16, 4)),
        (20, 16, 16, (16, 4, 0)),
        (17, 16, 16, (8, 16, 7)),
        (4, 16, 16, (2, 2, 0)),
        (48, 16, 16, (16, 16, 0)),
    ],
)
def test_cup_and_shield_fit_short_fields(n, cup, shield, expected):
    assert fit_cup_and_shield(n, cup, shield) == expected
    result = generate_tournament(_dual_config(n, 4, cup, shield))
    _assert_schedule_sound(result, 4)
    plate = [m for m in result.matches if m.stage == "PLATE"]
    seeds = {
        p
        for m in plate
        for p in (m.team_a_placeholder, m.team_b_placeholder)
        if p and p.startswith("Plate seed")
    }
    assert len(seeds) == expected[1] - expected[2]


@pytest.mark.parametrize("n,courts", [(8, 2), (12, 3), (16, 4), (20, 5)])
def test_americano_full_cycle_is_perfectly_balanced(n, courts):
    cfg = _config(n, courts=courts)
    cfg.format = "AMERICANO"
    cfg.social_rounds = n - 1
    result = generate_tournament(cfg)
    _assert_schedule_sound(result, courts)
    partners, opponents = Counter(), Counter()
    for m in result.matches:
        partners[frozenset(m.side_a_entry_ids)] += 1
        partners[frozenset(m.side_b_entry_ids)] += 1
        for a in m.side_a_entry_ids:
            for b in m.side_b_entry_ids:
                opponents[frozenset((a, b))] += 1
    assert set(partners.values()) == {1} and len(partners) == n * (n - 1) // 2
    assert set(opponents.values()) == {2}


@pytest.mark.parametrize("n,courts", [(10, 2), (16, 2), (13, 3), (22, 5)])
def test_americano_shares_sit_outs_fairly(n, courts):
    cfg = _config(n, courts=courts)
    cfg.format = "AMERICANO"
    cfg.social_rounds = 8
    result = generate_tournament(cfg)
    _assert_schedule_sound(result, courts)
    games, partners = Counter({t.id: 0 for t in cfg.teams}), Counter()
    for m in result.matches:
        games.update([*m.side_a_entry_ids, *m.side_b_entry_ids])
        partners.update([frozenset(m.side_a_entry_ids), frozenset(m.side_b_entry_ids)])
    assert max(games.values()) - min(games.values()) <= 1
    assert max(partners.values()) == 1


def test_mexicano_rotates_sit_outs():
    teams = [TeamRef(id=f"p{i}", name=f"P{i}") for i in range(10)]
    games = Counter({t.id: 0 for t in teams})
    for r in range(2, 12):
        result = build_mexicano_next_round(
            ranked_teams=teams,
            courts=2,
            round_index=r,
            start_time=datetime(2026, 6, 15, 10, 0),
            match_duration_minutes=15,
            games_played=dict(games),
        )
        for m in result.matches:
            games.update([*m.side_a_entry_ids, *m.side_b_entry_ids])
        assert max(games.values()) - min(games.values()) <= 1


def test_twelve_teams_bye_padding():
    result = generate_tournament(_config(12, courts=3, group_size=4, advance=2))
    # 6 advance → bracket 8 → 2 single byes
    first_round = result.knockout_rounds[0]
    first = [m for m in result.matches if m.round == first_round]
    assert len(first) == 4
    bye_matches = 0
    for m in first:
        a_bye = (m.team_a_placeholder or "").upper() == "BYE"
        b_bye = (m.team_b_placeholder or "").upper() == "BYE"
        assert not (a_bye and b_bye)
        if a_bye or b_bye:
            bye_matches += 1
    assert bye_matches == 2


@pytest.mark.parametrize("n", [3, 5, 7, 9, 10, 11, 13, 14, 15, 17, 20, 22, 23])
def test_partial_field_all_teams_assigned_even_groups(n):
    """Unsould-out fields must still assign every paid team with no size-1 groups."""
    result = generate_tournament(_config(n, courts=max(2, n // 4), group_size=4, advance=2))
    assigned = [tid for g in result.groups for tid in g.team_ids]
    assert len(assigned) == n
    assert len(set(assigned)) == n
    assert all(len(g.team_ids) >= 2 for g in result.groups)
    sizes = sorted(len(g.team_ids) for g in result.groups)
    assert max(sizes) - min(sizes) <= 1
    validate_generated(result, {t.id for t in _teams(n)})


def test_odd_teams_group_size_2_no_longer_fails():
    """3 paid with group_size=2 used to create a singleton and fail; now one group of 3."""
    result = generate_tournament(_config(3, courts=2, group_size=2, advance=2))
    assert len(result.groups) == 1
    assert len(result.groups[0].team_ids) == 3
    assert result.advance_per_group == 2
    assert result.advance_adjusted is False  # group of 3 can still advance 2
    validate_generated(result, {t.id for t in _teams(3)})


def test_advance_clamped_when_groups_smaller_than_requested():
    """5 teams @ group_size 4 → groups [3,2]; advance 3 must clamp to 2."""
    result = generate_tournament(_config(5, courts=2, group_size=4, advance=3))
    assert sorted(len(g.team_ids) for g in result.groups) == [2, 3]
    assert result.advance_adjusted is True
    assert result.advance_per_group == 2
    validate_generated(result, {t.id for t in _teams(5)})


def test_seven_teams_group_size_2_no_singletons():
    result = generate_tournament(_config(7, courts=2, group_size=2, advance=2))
    assert all(len(g.team_ids) >= 2 for g in result.groups)
    assert sum(len(g.team_ids) for g in result.groups) == 7
    validate_generated(result, {t.id for t in _teams(7)})


def test_balanced_group_sizes_helper():
    assert sorted(_balanced_group_sizes(10, 4)) == [3, 3, 4]
    assert sorted(_balanced_group_sizes(5, 4)) == [2, 3]
    assert _balanced_group_sizes(3, 2) == [3]
    assert min(_balanced_group_sizes(7, 2)) >= 2


def test_preview_draw_partial_field():
    preview = preview_draw(team_count=10, group_size=4, teams_advance_per_group=2)
    assert preview["ok"] is True
    assert preview["team_count"] == 10
    assert sum(preview["group_sizes"]) == 10
    assert min(preview["group_sizes"]) >= 2
    assert preview["bye_slots"] >= 0


def test_alphabetical_seeding_is_stable():
    cfg = _config(8)
    cfg.seeding_mode = "alphabetical"
    a = generate_tournament(cfg)
    b = generate_tournament(cfg)
    assert [g.team_ids for g in a.groups] == [g.team_ids for g in b.groups]


def test_random_seeding_uses_seed():
    cfg = _config(12)
    cfg.seeding_mode = "random"
    cfg.random_seed = 42
    a = generate_tournament(cfg)
    b = generate_tournament(cfg)
    assert [g.team_ids for g in a.groups] == [g.team_ids for g in b.groups]
    cfg.random_seed = 99
    c = generate_tournament(cfg)
    assert [g.team_ids for g in a.groups] != [g.team_ids for g in c.groups]


def test_university_spread_separates_same_uni():
    teams = [
        TeamRef(id="t1", name="A1", university="UCD"),
        TeamRef(id="t2", name="A2", university="UCD"),
        TeamRef(id="t3", name="B1", university="TCD"),
        TeamRef(id="t4", name="B2", university="TCD"),
        TeamRef(id="t5", name="C1", university="UCC"),
        TeamRef(id="t6", name="C2", university="UCC"),
        TeamRef(id="t7", name="D1", university="UG"),
        TeamRef(id="t8", name="D2", university="UG"),
    ]
    cfg = GeneratorConfig(
        teams=teams,
        courts=4,
        match_duration_minutes=20,
        start_time=datetime(2026, 6, 15, 10, 0),
        group_size=4,
        teams_advance_per_group=2,
        format="GROUP_KNOCKOUT",
        seeding_mode="university_spread",
    )
    result = generate_tournament(cfg)
    assert len(result.groups) == 2
    for g in result.groups:
        unis = [next(t.university for t in teams if t.id == tid) for tid in g.team_ids]
        assert len(unis) == len(set(unis))


def test_manual_groups_respected():
    teams = _teams(6)
    cfg = _config(6, group_size=3)
    cfg.seeding_mode = "manual"
    cfg.manual_groups = [
        ["t1", "t2", "t3"],
        ["t6", "t5", "t4"],
    ]
    result = generate_tournament(cfg)
    assert result.groups[0].team_ids == ["t1", "t2", "t3"]
    assert result.groups[1].team_ids == ["t6", "t5", "t4"]
    validate_generated(result, {t.id for t in teams})


def test_manual_groups_reject_singleton():
    cfg = _config(5)
    cfg.seeding_mode = "manual"
    cfg.manual_groups = [["t1", "t2", "t3", "t4"], ["t5"]]
    with pytest.raises(ValueError, match="singleton"):
        generate_tournament(cfg)


def test_manual_groups_require_all_teams():
    cfg = _config(4)
    cfg.seeding_mode = "manual"
    cfg.manual_groups = [["t1", "t2"]]
    with pytest.raises(ValueError, match="Missing"):
        generate_tournament(cfg)


def test_gender_groups_keeps_same_gender_together():
    teams = [
        TeamRef(id="m1", name="M1", gender="M"),
        TeamRef(id="m2", name="M2", gender="M"),
        TeamRef(id="m3", name="M3", gender="M"),
        TeamRef(id="m4", name="M4", gender="M"),
        TeamRef(id="f1", name="F1", gender="F"),
        TeamRef(id="f2", name="F2", gender="F"),
        TeamRef(id="f3", name="F3", gender="F"),
        TeamRef(id="f4", name="F4", gender="F"),
    ]
    cfg = GeneratorConfig(
        teams=teams,
        courts=4,
        match_duration_minutes=20,
        start_time=datetime(2026, 6, 15, 10, 0),
        group_size=4,
        teams_advance_per_group=2,
        format="GROUP_KNOCKOUT",
        seeding_mode="gender_groups",
    )
    result = generate_tournament(cfg)
    assert len(result.groups) == 2
    genders = []
    for g in result.groups:
        gset = {next(t.gender for t in teams if t.id == tid) for tid in g.team_ids}
        genders.append(gset)
        assert len(gset) == 1
    assert {"M"} in genders
    assert {"F"} in genders


def test_gender_groups_merges_singleton_into_mixed():
    teams = [
        TeamRef(id="m1", name="M1", gender="M"),
        TeamRef(id="m2", name="M2", gender="M"),
        TeamRef(id="m3", name="M3", gender="M"),
        TeamRef(id="m4", name="M4", gender="M"),
        TeamRef(id="f1", name="F1", gender="F"),
    ]
    cfg = GeneratorConfig(
        teams=teams,
        courts=3,
        match_duration_minutes=20,
        start_time=datetime(2026, 6, 15, 10, 0),
        group_size=4,
        teams_advance_per_group=2,
        format="GROUP_KNOCKOUT",
        seeding_mode="gender_groups",
    )
    result = generate_tournament(cfg)
    validate_generated(result, {t.id for t in teams})
    # Lone woman merges into a men's group → exactly one mixed group
    mixed = 0
    for g in result.groups:
        gset = {next(t.gender for t in teams if t.id == tid) for tid in g.team_ids}
        if len(gset) > 1:
            mixed += 1
            assert "F" in gset and "M" in gset
    assert mixed == 1


def test_gender_groups_prefers_size_four_without_extra_groups():
    """43 men + 5 women → 12 groups of 4 (not 13 with tiny women groups)."""
    teams = [TeamRef(id=f"m{i}", name=f"M{i:02d}", gender="M") for i in range(1, 44)] + [
        TeamRef(id=f"f{i}", name=f"F{i:02d}", gender="F") for i in range(1, 6)
    ]
    cfg = GeneratorConfig(
        teams=teams,
        courts=6,
        match_duration_minutes=20,
        start_time=datetime(2026, 6, 15, 10, 0),
        group_size=4,
        teams_advance_per_group=2,
        format="GROUP_KNOCKOUT",
        seeding_mode="gender_groups",
        enable_plate=True,
        championship_size=16,
        plate_size=16,
    )
    result = generate_tournament(cfg)
    validate_generated(result, {t.id for t in teams})
    assert result.group_sizes == [4] * 12
    assert len(result.groups) == 12
    pure_women = 0
    mixed = 0
    for g in result.groups:
        gset = {next(t.gender for t in teams if t.id == tid) for tid in g.team_ids}
        if gset == {"F"}:
            pure_women += 1
            assert len(g.team_ids) == 4
        elif len(gset) > 1:
            mixed += 1
            assert "F" in gset and "M" in gset
            assert len(g.team_ids) == 4
    assert pure_women == 1
    assert mixed == 1


def test_prefer_early_keeps_groups_and_schedules_sooner():
    cfg = _config(12, courts=2, group_size=4)
    cfg.seeding_mode = "alphabetical"
    baseline = generate_tournament(cfg)

    early_id = baseline.groups[-1].team_ids[0]
    cfg.prefer_early_team_ids = [early_id]
    prioritized = generate_tournament(cfg)

    assert [g.team_ids for g in baseline.groups] == [g.team_ids for g in prioritized.groups]

    def earliest_for(result, team_id: str) -> datetime:
        starts = [
            m.scheduled_start
            for m in result.matches
            if m.stage == "GROUP"
            and m.scheduled_start
            and team_id in (m.team_a_id, m.team_b_id)
        ]
        assert starts
        return min(starts)

    assert earliest_for(prioritized, early_id) <= earliest_for(baseline, early_id)

    # Preferred team's first group match should be in the opening wave
    first_wave = min(
        m.scheduled_start for m in prioritized.matches if m.stage == "GROUP" and m.scheduled_start
    )
    assert earliest_for(prioritized, early_id) == first_wave


def test_gender_groups_with_prefer_early_combined():
    """Gender placement and early scheduling must not fight each other."""
    teams = [
        TeamRef(id=f"m{i}", name=f"M{i}", gender="M") for i in range(1, 5)
    ] + [
        TeamRef(id=f"f{i}", name=f"F{i}", gender="F") for i in range(1, 5)
    ]
    cfg = GeneratorConfig(
        teams=teams,
        courts=2,
        match_duration_minutes=20,
        start_time=datetime(2026, 6, 15, 10, 0),
        group_size=4,
        teams_advance_per_group=2,
        format="GROUP_KNOCKOUT",
        seeding_mode="gender_groups",
        prefer_early_team_ids=["f1", "f2"],
    )
    result = generate_tournament(cfg)
    validate_generated(result, {t.id for t in teams})
    assert len(result.groups) == 2
    # Groups stay gender-pure
    for g in result.groups:
        gset = {next(t.gender for t in teams if t.id == tid) for tid in g.team_ids}
        assert len(gset) == 1
    first_wave = min(
        m.scheduled_start for m in result.matches if m.stage == "GROUP" and m.scheduled_start
    )
    early_starts = [
        m.scheduled_start
        for m in result.matches
        if m.stage == "GROUP"
        and m.scheduled_start
        and ({m.team_a_id, m.team_b_id} & {"f1", "f2"})
    ]
    assert early_starts
    assert min(early_starts) == first_wave


def test_gender_groups_two_singletons_make_one_mixed_group():
    teams = [
        TeamRef(id="m1", name="M1", gender="M"),
        TeamRef(id="f1", name="F1", gender="F"),
    ]
    cfg = GeneratorConfig(
        teams=teams,
        courts=1,
        match_duration_minutes=20,
        start_time=datetime(2026, 6, 15, 10, 0),
        group_size=4,
        teams_advance_per_group=1,
        format="GROUP_KNOCKOUT",
        seeding_mode="gender_groups",
    )
    result = generate_tournament(cfg)
    validate_generated(result, {t.id for t in teams})
    assert len(result.groups) == 1
    assert set(result.groups[0].team_ids) == {"m1", "f1"}
