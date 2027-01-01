"""Whole events played through the API: draw → scores → next stage → schedule repack."""

from collections import Counter
from datetime import datetime, time, timedelta, timezone
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.api import deps
from app.db.session import get_db
from app.main import app
from app.models import (
    Base,
    Match,
    PaymentStatus,
    Registration,
    Team,
    TeamPlayer,
    Tournament,
    TournamentStatus,
    User,
    UserRole,
)
from app.services.reminders import ireland_today
from app.services.schedule_adjust import event_local_cutoff, match_start_utc, repack_remaining


@pytest.fixture
def db():
    engine = create_engine(
        "sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool
    )
    Base.metadata.create_all(bind=engine)
    session = sessionmaker(bind=engine)()
    app.dependency_overrides[get_db] = lambda: session
    yield session
    app.dependency_overrides.clear()
    session.close()


def _as(user):
    app.dependency_overrides[deps.get_current_user] = lambda: user
    app.dependency_overrides[deps.get_optional_user] = lambda: user
    return TestClient(app)


def _event(db, *, entries: int, **fields):
    admin = User(
        id=uuid4(),
        email="admin@ex.com",
        password_hash="x",
        full_name="Admin",
        role=UserRole.ADMIN.value,
    )
    db.add(admin)
    social = fields.get("format") in ("AMERICANO", "MEXICANO")
    values = {
        "name": "Test Open",
        "slug": f"test-{uuid4().hex[:6]}",
        "organiser_id": admin.id,
        "venue": "Club",
        "location": "Dublin",
        "event_date": ireland_today() + timedelta(days=3),
        "start_time": time(10, 0),
        "number_of_courts": 4,
        "match_duration_minutes": 20,
        "max_teams": 64,
        "status": TournamentStatus.REGISTRATION_OPEN.value,
        "play_format": "SINGLES" if social else "DOUBLES",
        **fields,
    }
    t = Tournament(id=uuid4(), **values)
    db.add(t)
    users = []
    for i in range(entries):
        team = Team(id=uuid4(), tournament_id=t.id, name=f"Entry {i:02}")
        db.add(team)
        for slot in (1,) if social else (1, 2):
            u = User(
                id=uuid4(),
                email=f"p{i}.{slot}@ex.com",
                password_hash="x",
                full_name=f"Player {i:02}.{slot}",
                role=UserRole.PLAYER.value,
            )
            db.add(u)
            db.add(TeamPlayer(team_id=team.id, user_id=u.id, slot=slot))
            users.append(u)
        db.add(
            Registration(
                tournament_id=t.id, team_id=team.id, status=PaymentStatus.PAID.value, amount_cents=0
            )
        )
    db.commit()
    return admin, t, users


def _open(db, t):
    db.expire_all()
    return [
        m
        for m in db.query(Match).filter(Match.tournament_id == t.id).order_by(Match.scheduled_start)
        if m.status == "SCHEDULED" and m.team_a_id and m.team_b_id
    ]


def _score(client, m, a=21, b=12):
    return client.patch(
        f"/api/matches/{m.id}/score", json={"set1_a": a, "set1_b": b, "status": "COMPLETED"}
    )


def _assert_no_clashes(db, t, courts):
    members = {}
    for tp in db.query(TeamPlayer).all():
        members.setdefault(tp.team_id, []).append(tp.user_id)
    court_slots, player_slots = Counter(), Counter()
    for m in db.query(Match).filter(Match.tournament_id == t.id):
        if not m.scheduled_start:
            continue
        assert 1 <= m.court_number <= courts
        court_slots[(m.scheduled_start, m.court_number)] += 1
        for tid in filter(None, (m.team_a_id, m.team_b_id)):
            for uid in members[tid]:
                player_slots[(m.scheduled_start, uid)] += 1
    assert max(court_slots.values()) == 1
    assert max(player_slots.values()) == 1


@pytest.mark.parametrize("entries", [24, 13])
def test_cup_and_shield_play_through_to_both_finals(db, entries):
    admin, t, _ = _event(
        db, entries=entries, enable_plate=True, championship_size=8, plate_size=16
    )
    client = _as(admin)
    r = client.post(f"/api/tournaments/{t.id}/generate", json={})
    assert r.status_code == 200, r.text
    _assert_no_clashes(db, t, 4)
    for _ in range(200):
        todo = _open(db, t)
        if not todo:
            break
        r = _score(client, todo[0])
        assert r.status_code == 200, r.text
    matches = db.query(Match).filter(Match.tournament_id == t.id).all()
    assert all(m.status in ("COMPLETED", "WALKOVER") for m in matches)
    finals = [m for m in matches if m.round == "FINAL"]
    assert {m.stage for m in finals} == {"KNOCKOUT", "PLATE"}
    assert all(m.winner_id for m in finals)
    # Nobody plays in both brackets
    seats = {"KNOCKOUT": set(), "PLATE": set()}
    for m in matches:
        if m.stage in seats:
            seats[m.stage] |= {m.team_a_id, m.team_b_id} - {None}
    assert not seats["KNOCKOUT"] & seats["PLATE"]
    assert len(seats["KNOCKOUT"]) == 8
    assert len(seats["PLATE"]) == min(16, entries - 8)


def test_mexicano_adds_rounds_by_itself_until_done(db):
    admin, t, users = _event(
        db, entries=10, format="MEXICANO", social_rounds=5, number_of_courts=3
    )
    client = _as(admin)
    assert client.post(f"/api/tournaments/{t.id}/generate", json={}).status_code == 200
    scored = 0
    while todo := _open(db, t):
        assert len(todo) <= 2  # 10 players = 2 courts
        r = _score(client, todo[0], 21, 10 + scored)
        assert r.status_code == 200, r.text
        scored += 1
        assert scored <= 10
    assert scored == 10
    _assert_no_clashes(db, t, 3)
    table = client.get(f"/api/tournaments/{t.slug}/standings").json()[0]["standings"]
    assert {row["played"] for row in table} == {4}  # 5 rounds x 8 spots / 10 players


def test_social_players_see_their_side_and_must_enter_points(db):
    admin, t, users = _event(
        db, entries=8, format="AMERICANO", social_rounds=3, number_of_courts=2
    )
    assert _as(admin).post(f"/api/tournaments/{t.id}/generate", json={}).status_code == 200
    me = users[0]
    client = _as(me)
    view = client.get(f"/api/tournaments/{t.slug}/player-view").json()
    nxt = view["next_match"]
    side = nxt["my_side"]
    assert side in ("A", "B")
    assert me.full_name in nxt["team_a_name" if side == "A" else "team_b_name"]
    assert len(view["my_upcoming"]) == 3

    url = f"/api/matches/{nxt['id']}/player-score"
    my_pair = nxt["team_a_id" if side == "A" else "team_b_id"]
    r = client.patch(url, json={"set1_a": 0, "set1_b": 0, "winner_id": my_pair})
    assert r.status_code == 400
    r = client.patch(url, json={"set1_a": 21, "set1_b": 15})
    assert r.status_code == 200, r.text
    assert r.json()["score_submitted_by_me"] and r.json()["my_side"] == side


def test_repack_fills_courts_after_an_early_finish(db):
    today = ireland_today()
    admin, t, _ = _event(
        db, entries=16, enable_plate=True, championship_size=8, plate_size=8, event_date=today
    )
    client = _as(admin)
    assert client.post(f"/api/tournaments/{t.id}/generate", json={}).status_code == 200
    # First wave done after 10 minutes instead of 20
    for m in _open(db, t)[:4]:
        assert _score(client, m).status_code == 200
    start = event_local_cutoff(t, time(10, 0))
    now = start + timedelta(minutes=10)
    before = {m.id: (m.scheduled_start, m.court_number) for m in db.query(Match)}

    preview = repack_remaining(db, t, now=now, dry_run=True)
    assert preview["finish_after"] == preview["finish_before"] - timedelta(minutes=10)
    db.expire_all()
    assert before == {m.id: (m.scheduled_start, m.court_number) for m in db.query(Match)}

    assert repack_remaining(db, t, now=now)["updated"] == 20 + 14
    _assert_no_clashes(db, t, 4)
    assert match_start_utc(_open(db, t)[0]) == now


def test_repack_leaves_matches_on_court_alone(db):
    admin, t, _ = _event(db, entries=16, event_date=ireland_today(), format="GROUP_STAGE")
    assert _as(admin).post(f"/api/tournaments/{t.id}/generate", json={}).status_code == 200
    start = event_local_cutoff(t, time(10, 0))
    playing = {m.id: m.court_number for m in _open(db, t)[:4]}
    result = repack_remaining(db, t, now=start + timedelta(minutes=7))
    assert result["on_court"] == 4
    db.expire_all()
    for mid, court in playing.items():
        m = db.get(Match, mid)
        assert match_start_utc(m) == start and m.court_number == court
    assert match_start_utc(_open(db, t)[4]) == start + timedelta(minutes=20)
    _assert_no_clashes(db, t, 4)


def test_repack_uses_empty_courts_beside_a_live_match(db):
    admin, t, _ = _event(db, entries=16, event_date=ireland_today(), format="GROUP_STAGE")
    client = _as(admin)
    assert client.post(f"/api/tournaments/{t.id}/generate", json={}).status_code == 200
    first = _open(db, t)[:4]
    # 19 left to play: 3 now beside the live match, then 4 full slots
    for m in [*first[1:], _open(db, t)[-1]]:
        _score(client, m)
    start = event_local_cutoff(t, time(10, 0))
    now = start + timedelta(minutes=5)
    repack_remaining(db, t, now=now)
    db.expire_all()
    live = db.get(Match, first[0].id)
    at_now = [m for m in _open(db, t) if match_start_utc(m) == now]
    assert len(at_now) == 3
    assert live.court_number not in {m.court_number for m in at_now}
    on_court_teams = {live.team_a_id, live.team_b_id}
    assert not any({m.team_a_id, m.team_b_id} & on_court_teams for m in at_now)


def test_fixture_list_cost_does_not_grow_with_the_draw(db):
    """Every phone polls the list, so it must not run queries per match."""
    admin, t, users = _event(db, entries=16, enable_plate=True, championship_size=8, plate_size=8)
    assert _as(admin).post(f"/api/tournaments/{t.id}/generate", json={}).status_code == 200
    client = _as(users[0])
    seen = []
    event.listen(db.get_bind(), "before_cursor_execute", lambda *a: seen.append(a[2]))
    db.expire_all()
    rows = client.get(f"/api/tournaments/{t.slug}/matches").json()
    assert len(rows) > 30
    assert len(seen) < 20
    mine = [r for r in rows if r["my_side"]]
    assert len(mine) == 3
    assert all(r["can_i_score"] for r in mine)


def test_dashboard_counts_scores_waiting_and_when_courts_came_free(db):
    admin, t, _ = _event(db, entries=8, enable_plate=True, championship_size=4, plate_size=4)
    client = _as(admin)
    assert client.post(f"/api/tournaments/{t.id}/generate", json={}).status_code == 200
    first, second, *_rest = _open(db, t)
    total = db.query(Match).filter(Match.tournament_id == t.id).count()
    _score(client, first)
    second.status = "AWAITING_CONFIRM"
    db.commit()

    row = client.get("/api/organiser/dashboard").json()["tournaments"][0]
    assert row["total_matches"] == total
    assert row["completed_matches"] == 1
    assert row["scores_to_confirm"] == 1
    assert row["has_fixtures"] is True
    ended = {
        m["id"]: m["finished_at"]
        for m in client.get(f"/api/tournaments/{t.slug}/matches").json()
        if m["finished_at"]
    }
    assert list(ended) == [str(first.id)]


def _bracket_seats(db, t):
    db.expire_all()
    return {
        m.stage + str(m.sort_order): (m.team_a_id, m.team_b_id, m.status)
        for m in db.query(Match).filter(
            Match.tournament_id == t.id, Match.stage.in_(["KNOCKOUT", "PLATE"])
        )
    }


@pytest.mark.parametrize(
    "entries,fields",
    [
        (13, {"enable_plate": True, "championship_size": 8, "plate_size": 8}),
        (9, {"group_size": 3, "teams_advance_per_group": 2}),
    ],
)
def test_correcting_a_group_result_refills_the_unplayed_knockout(db, entries, fields):
    admin, t, _ = _event(db, entries=entries, **fields)
    client = _as(admin)
    assert client.post(f"/api/tournaments/{t.id}/generate", json={}).status_code == 200
    group = [m.id for m in _open(db, t) if m.stage == "GROUP"]
    for mid in group:
        assert _score(client, db.get(Match, mid)).status_code == 200
    before = _bracket_seats(db, t)

    def resave(a, b):
        r = client.patch(
            f"/api/matches/{group[0]}/score",
            json={"set1_a": a, "set1_b": b, "status": "COMPLETED", "force": True},
        )
        assert r.status_code == 200, r.text

    # Same score again changes nothing, byes included
    resave(21, 12)
    assert _bracket_seats(db, t) == before

    # Clearing empties the draw; the same score fills it exactly as it was
    client.patch(f"/api/matches/{group[0]}/score", json={"status": "SCHEDULED", "force": True})
    assert not any(a or b for a, b, _ in _bracket_seats(db, t).values())
    resave(21, 12)
    assert _bracket_seats(db, t) == before

    # Turn the group over: seats must match a draw filled from the corrected tables
    for mid in group:
        r = client.patch(
            f"/api/matches/{mid}/score",
            json={"set1_a": 3, "set1_b": 21, "status": "COMPLETED", "force": True},
        )
        assert r.status_code == 200, r.text
    after = _bracket_seats(db, t)
    assert after != before
    tables = client.get(f"/api/tournaments/{t.slug}/standings").json()
    path = {r["team_id"]: r["qualification"] for g in tables for r in g["standings"]}
    for key, (a, b, _) in after.items():
        for team in filter(None, (a, b)):
            assert path[str(team)] == ("shield" if key.startswith("PLATE") else path[str(team)])
            assert path[str(team)] != "out"
            if fields.get("enable_plate") and key.startswith("KNOCKOUT"):
                assert path[str(team)] == "cup"

    # Once a knockout match is played, its teams stay where they are
    first = next(m for m in _open(db, t) if m.stage == "KNOCKOUT")
    assert _score(client, first).status_code == 200
    locked = _bracket_seats(db, t)
    resave(21, 0)
    assert _bracket_seats(db, t) == locked


def test_changing_start_or_courts_moves_the_draw(db):
    admin, t, _ = _event(db, entries=16, enable_plate=True, championship_size=8, plate_size=8)
    client = _as(admin)
    assert client.post(f"/api/tournaments/{t.id}/generate", json={}).status_code == 200
    starts = sorted(match_start_utc(m) for m in db.query(Match) if m.scheduled_start)
    new_date = (t.event_date + timedelta(days=7)).isoformat()
    r = client.patch(
        f"/api/tournaments/{t.id}", json={"event_date": new_date, "start_time": "11:30:00"}
    )
    assert r.status_code == 200, r.text
    db.expire_all()
    moved = sorted(match_start_utc(m) for m in db.query(Match) if m.scheduled_start)
    assert moved[0] == event_local_cutoff(t, time(11, 30))
    assert moved[-1] - moved[0] == starts[-1] - starts[0]

    r = client.patch(f"/api/tournaments/{t.id}", json={"number_of_courts": 2})
    assert r.status_code == 200, r.text
    db.expire_all()
    _assert_no_clashes(db, t, 2)
    assert min(match_start_utc(m) for m in db.query(Match) if m.scheduled_start) == moved[0]


def test_changing_start_after_play_begins_leaves_times_alone(db):
    admin, t, _ = _event(db, entries=8)
    client = _as(admin)
    assert client.post(f"/api/tournaments/{t.id}/generate", json={}).status_code == 200
    assert _score(client, _open(db, t)[0]).status_code == 200
    times = {m.id: m.scheduled_start for m in db.query(Match)}
    r = client.patch(f"/api/tournaments/{t.id}", json={"start_time": "12:00:00"})
    assert r.status_code == 200, r.text
    db.expire_all()
    assert {m.id: m.scheduled_start for m in db.query(Match)} == times


def test_dashboard_reaches_all_played_with_byes_and_walkovers(db):
    admin, t, _ = _event(db, entries=5, format="STRAIGHT_KNOCKOUT")
    client = _as(admin)
    assert client.post(f"/api/tournaments/{t.id}/generate", json={}).status_code == 200

    def row():
        return client.get("/api/organiser/dashboard").json()["tournaments"][0]

    assert (row()["completed_matches"], row()["total_matches"]) == (0, 4)  # 5 teams, 3 byes
    first = _open(db, t)[0]
    r = client.patch(
        f"/api/matches/{first.id}/score",
        json={"status": "WALKOVER", "winner_id": str(first.team_a_id)},
    )
    assert r.status_code == 200, r.text
    while todo := _open(db, t):
        assert _score(client, todo[0]).status_code == 200
    assert (row()["completed_matches"], row()["total_matches"]) == (4, 4)
