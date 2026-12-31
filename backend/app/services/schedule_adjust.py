"""Bulk schedule adjustments for organisers (push times / lunch gaps)."""

from __future__ import annotations

from collections import defaultdict
from datetime import datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo

from sqlalchemy.orm import Session

from app.models import Match, MatchStatus, TeamPlayer, Tournament
from app.services.court_packer import (
    Busy,
    PackJob,
    Placement,
    pack_bracket,
    pack_round_robin,
    slot_starts,
)

# Don't rewrite kickoffs for matches already in play or finished
_SKIP_STATUSES = {
    MatchStatus.LIVE.value,
    MatchStatus.CALLED.value,
    MatchStatus.AWAITING_CONFIRM.value,
    MatchStatus.COMPLETED.value,
    MatchStatus.WALKOVER.value,
    MatchStatus.CANCELLED.value,
}


def _dublin_tz():
    try:
        return ZoneInfo("Europe/Dublin")
    except Exception:
        # Prefer UTC over a fixed +1h guess (Irish winter is GMT).
        return timezone.utc


def event_local_cutoff(tournament: Tournament, hhmm: time) -> datetime:
    """Cutoff instant in UTC for “at/after HH:MM” on the event date (Ireland)."""
    tz = _dublin_tz()
    local = datetime.combine(tournament.event_date, hhmm, tzinfo=tz)
    return local.astimezone(timezone.utc)


def match_start_utc(m: Match) -> datetime | None:
    if not m.scheduled_start:
        return None
    start = m.scheduled_start
    if start.tzinfo is None:
        return start.replace(tzinfo=timezone.utc)
    return start.astimezone(timezone.utc)


def _match_eligible(
    m: Match,
    *,
    cutoff: datetime,
    stage_set: set[str] | None,
) -> datetime | None:
    if (m.status or "") in _SKIP_STATUSES:
        return None
    start = match_start_utc(m)
    if start is None or start < cutoff:
        return None
    if stage_set is not None and (m.stage or "").upper() not in stage_set:
        return None
    return start


def shift_matches_after(
    db: Session,
    tournament: Tournament,
    *,
    after_time: time,
    shift_minutes: int,
    stages: list[str] | None = None,
) -> dict:
    """
    Push (or pull) scheduled_start for open matches at/after after_time on the event day.

    stages: optional filter e.g. ["KNOCKOUT", "PLATE"]. None = all stages.
    Skips live / called / confirm / finished matches.
    """
    if shift_minutes == 0:
        return {"updated": 0, "shift_minutes": 0, "after_time": after_time.strftime("%H:%M")}

    cutoff = event_local_cutoff(tournament, after_time)
    delta = timedelta(minutes=shift_minutes)
    stage_set = {s.upper() for s in stages} if stages else None

    matches = db.query(Match).filter(Match.tournament_id == tournament.id).all()
    updated = 0
    skipped_active = 0
    samples: list[dict] = []

    for m in matches:
        if (m.status or "") in _SKIP_STATUSES:
            start = match_start_utc(m)
            if (
                start is not None
                and start >= cutoff
                and (stage_set is None or (m.stage or "").upper() in stage_set)
            ):
                skipped_active += 1
            continue
        start = _match_eligible(m, cutoff=cutoff, stage_set=stage_set)
        if start is None:
            continue
        m.scheduled_start = start + delta
        updated += 1
        if len(samples) < 5:
            samples.append(
                {
                    "id": str(m.id),
                    "stage": m.stage,
                    "from": start.isoformat(),
                    "to": (start + delta).isoformat(),
                }
            )

    db.commit()
    return {
        "updated": updated,
        "skipped_active": skipped_active,
        "shift_minutes": shift_minutes,
        "after_time": after_time.strftime("%H:%M"),
        "stages": sorted(stage_set) if stage_set else None,
        "samples": samples,
    }


def preview_shift_count(
    db: Session,
    tournament: Tournament,
    *,
    after_time: time,
    stages: list[str] | None = None,
) -> dict:
    cutoff = event_local_cutoff(tournament, after_time)
    stage_set = {s.upper() for s in stages} if stages else None
    updated = 0
    skipped_active = 0
    for m in db.query(Match).filter(Match.tournament_id == tournament.id).all():
        if (m.status or "") in _SKIP_STATUSES:
            start = match_start_utc(m)
            if (
                start is not None
                and start >= cutoff
                and (stage_set is None or (m.stage or "").upper() in stage_set)
            ):
                skipped_active += 1
            continue
        if _match_eligible(m, cutoff=cutoff, stage_set=stage_set) is not None:
            updated += 1
    return {"updated": updated, "skipped_active": skipped_active}


def lunch_window_utc(
    tournament: Tournament,
) -> tuple[datetime, datetime] | None:
    """Return (start, end) UTC for configured lunch, or None if unset/zero."""
    mins = int(getattr(tournament, "lunch_break_minutes", 0) or 0)
    start_t = getattr(tournament, "lunch_break_start", None)
    if mins <= 0 or not start_t:
        return None
    start = event_local_cutoff(tournament, start_t)
    return start, start + timedelta(minutes=mins)


_DONE = {
    MatchStatus.COMPLETED.value,
    MatchStatus.WALKOVER.value,
    MatchStatus.CANCELLED.value,
    # Played, only waiting for the other side to confirm
    MatchStatus.AWAITING_CONFIRM.value,
}


def _is_bye(m: Match) -> bool:
    return (not m.team_a_id and (m.team_a_placeholder or "").upper() == "BYE") or (
        not m.team_b_id and (m.team_b_placeholder or "").upper() == "BYE"
    )


def next_kickoff(tournament: Tournament, now: datetime) -> datetime:
    """The event start if it is still ahead, otherwise now rounded up to 5 minutes."""
    now = now.astimezone(timezone.utc)
    start = event_local_cutoff(tournament, tournament.start_time)
    if now <= start:
        return start
    whole = now.replace(second=0, microsecond=0)
    if whole < now:
        whole += timedelta(minutes=1)
    return whole + timedelta(minutes=-whole.minute % 5)


def _pack_remaining(
    todo: list[Match],
    on_court: list[Match],
    players: dict,
    courts: int,
    busy: Busy,
) -> list[tuple[Match, Placement]]:
    """Pack groups, then social rounds, then every knockout bracket as one pool."""

    def sides(m: Match) -> tuple:
        # Players, not teams: social formats build a new pair every round
        return tuple(p for tid in (m.team_a_id, m.team_b_id) if tid for p in players[tid])

    out: list[tuple[Match, Placement]] = []
    offset = 0

    def add(matches: list[Match], placements: list[Placement]) -> None:
        nonlocal offset, busy
        if not matches:
            return
        out.extend(
            (m, Placement(p.slot + offset, p.court)) for m, p in zip(matches, placements)
        )
        offset += max(p.slot for p in placements) + 1
        busy = Busy()  # only the very first slot can have a match already on court

    groups = [m for m in todo if m.stage == "GROUP"]
    add(
        groups,
        pack_round_robin(
            [PackJob(teams=sides(m), cluster=str(m.group_id)) for m in groups], courts, busy
        ),
    )

    rounds: dict[str, list[Match]] = defaultdict(list)
    for m in todo:
        if m.stage == "SOCIAL":
            rounds[m.round].append(m)
    for name in sorted(rounds, key=lambda r: min(m.sort_order for m in rounds[r])):
        add(rounds[name], pack_bracket([PackJob(teams=sides(m)) for m in rounds[name]], courts, busy))

    brackets = [m for m in todo if m.stage in ("KNOCKOUT", "PLATE")]
    # Feeders first, so dependencies always point backwards
    index = {m.id: i for i, m in enumerate(brackets)}
    feeders = defaultdict(list)
    for m in brackets:
        if m.next_match_id in index:
            feeders[m.next_match_id].append(index[m.id])
    playing_next = {m.next_match_id for m in on_court if m.next_match_id}
    group_on_court = any(m.stage == "GROUP" for m in on_court)
    jobs = [
        PackJob(
            teams=sides(m),
            cluster=m.stage,
            deps=tuple(feeders[m.id]),
            earliest=int(offset == 0 and (group_on_court or m.id in playing_next)),
        )
        for m in brackets
    ]
    add(brackets, pack_bracket(jobs, courts, busy))
    return out


def repack_remaining(
    db: Session, tournament: Tournament, *, now: datetime | None = None, dry_run: bool = False
) -> dict:
    """
    Re-plan every unplayed match from the next kick-off so no court sits idle.

    Finished matches never move, and a match that is on court now keeps its court.
    Who plays whom never changes.
    """
    now = (now or datetime.now(timezone.utc)).astimezone(timezone.utc)
    duration = timedelta(minutes=int(tournament.match_duration_minutes or 20))
    matches = (
        db.query(Match)
        .filter(Match.tournament_id == tournament.id)
        .order_by(Match.sort_order)
        .all()
    )
    on_court: list[Match] = []
    todo: list[Match] = []
    overdue = 0
    for m in matches:
        if m.status in _DONE or _is_bye(m):
            continue
        start = match_start_utc(m)
        ready = bool(m.team_a_id and m.team_b_id)
        if m.status == MatchStatus.LIVE.value or (
            ready and start is not None and m.court_number and start <= now < start + duration
        ):
            on_court.append(m)
            continue
        if ready and start is not None and start + duration <= now:
            overdue += 1
        todo.append(m)

    ends = [match_start_utc(m) + duration for m in todo + on_court if m.scheduled_start]
    before = max(ends, default=None)
    result = {
        "updated": 0,
        "overdue": overdue,
        "on_court": len(on_court),
        "finish_before": before,
        "finish_after": before,
        "dry_run": dry_run,
    }
    if not todo:
        return result

    team_ids = {tid for m in matches for tid in (m.team_a_id, m.team_b_id) if tid}
    players: dict = defaultdict(list)
    for tp in db.query(TeamPlayer).filter(TeamPlayer.team_id.in_(team_ids)).all():
        players[tp.team_id].append(tp.user_id)

    first = next_kickoff(tournament, now)
    busy = Busy(
        courts={m.court_number for m in on_court if m.court_number},
        teams={p for m in on_court for tid in (m.team_a_id, m.team_b_id) for p in players[tid]},
    )
    lunch = lunch_window_utc(tournament)
    lunch_start = lunch[0] if lunch else None
    lunch_minutes = int((lunch[1] - lunch[0]).total_seconds() // 60) if lunch else 0

    # Either use the empty courts straight away, or wait for the ones in play
    options = [(first, busy, on_court)]
    if on_court:
        free_at = max((match_start_utc(m) or now) + duration for m in on_court)
        options.append((max(first, next_kickoff(tournament, free_at)), Busy(), []))
    best: list[tuple[Match, datetime, int]] | None = None
    for start, start_busy, playing in options:
        if len(start_busy.courts) >= tournament.number_of_courts:
            continue
        packed = _pack_remaining(
            todo, playing, players, tournament.number_of_courts, start_busy
        )
        clock = slot_starts(start, duration, lunch_start, lunch_minutes)
        times = [next(clock) for _ in range(max(p.slot for _, p in packed) + 1)]
        plan = [(m, times[p.slot], p.court) for m, p in packed]
        if best is None or max(t for _, t, _ in plan) < max(t for _, t, _ in best):
            best = plan
    assert best is not None  # the second option never has busy courts

    playing_ends = [(match_start_utc(m) or now) + duration for m in on_court]
    result["finish_after"] = max([t + duration for _, t, _ in best] + playing_ends)
    result["updated"] = sum(
        m.court_number != court or match_start_utc(m) != t for m, t, court in best
    )
    if dry_run:
        return result
    for m, t, court in best:
        m.scheduled_start = t
        m.court_number = court
    db.commit()
    return result
