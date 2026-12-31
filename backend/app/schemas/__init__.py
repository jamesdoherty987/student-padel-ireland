from __future__ import annotations

from datetime import date, datetime, time
from typing import Literal, Optional
from uuid import UUID

from pydantic import BaseModel, EmailStr, Field, field_validator

from app.models import (
    MatchStatus,
    PlayFormat,
    ScoringMode,
    TournamentFormat,
    TournamentStatus,
    UserRole,
)


class RegistrationFieldIn(BaseModel):
    """Admin-defined signup question (create/update tournament)."""

    id: Optional[UUID] = None
    label: str = Field(min_length=1, max_length=200)
    field_type: Literal["text", "select", "boolean"] = "text"
    options: list[str] = Field(default_factory=list)
    required: bool = False
    scope: Literal["player", "team"] = "player"
    sort_order: int = 0

    @field_validator("options")
    @classmethod
    def _clean_options(cls, v: list[str]) -> list[str]:
        out: list[str] = []
        seen: set[str] = set()
        for raw in v:
            s = (raw or "").strip()
            if not s or s.lower() in seen:
                continue
            seen.add(s.lower())
            out.append(s[:80])
        return out[:20]


class RegistrationFieldOut(BaseModel):
    id: UUID
    key: str
    label: str
    field_type: str
    options: list[str] = Field(default_factory=list)
    required: bool = False
    scope: str = "player"
    sort_order: int = 0


class CustomAnswerIn(BaseModel):
    field_id: UUID
    value: str = Field(default="", max_length=500)
    # 1 = captain / singles player, 2 = partner (player-scoped fields)
    slot: Optional[int] = Field(default=None, ge=1, le=2)


class CustomAnswerOut(BaseModel):
    field_id: UUID
    field_key: str
    label: str
    scope: str
    slot: Optional[int] = None
    player_name: Optional[str] = None
    value: str
    fulfilled: bool = False
    fulfilled_at: Optional[datetime] = None


class AnswerFulfillmentRequest(BaseModel):
    """Organiser ticks off a signup answer (e.g. jersey received)."""

    field_id: UUID
    # 1 = captain, 2 = partner for player-scoped fields; omit/null for team-scoped
    slot: Optional[int] = Field(default=None, ge=1, le=2)
    fulfilled: bool = True


class TokenResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    user: "UserPublic"


class UserCreate(BaseModel):
    email: EmailStr
    password: str = Field(min_length=8, max_length=128)
    full_name: str = Field(min_length=2, max_length=200)
    phone: Optional[str] = None
    university_id: Optional[UUID] = None
    student_number: Optional[str] = None
    # Legacy clients may still send role; only PLAYER is accepted.
    role: UserRole = UserRole.PLAYER

    @field_validator("role")
    @classmethod
    def player_only_signup(cls, v: UserRole) -> UserRole:
        if v == UserRole.ADMIN:
            raise ValueError("Cannot self-register as ADMIN")
        # ORGANISER account type removed - everyone signs up as a player
        return UserRole.PLAYER


class UserLogin(BaseModel):
    email: EmailStr
    password: str


class ForgotPasswordRequest(BaseModel):
    email: EmailStr


class ResetPasswordRequest(BaseModel):
    token: str = Field(min_length=20, max_length=200)
    password: str = Field(min_length=8, max_length=128)


class AccountDeleteRequest(BaseModel):
    """Confirm deletion with the account password (App Store 5.1.1(v))."""

    password: str = Field(min_length=1, max_length=128)


class UserPublic(BaseModel):
    id: UUID
    email: EmailStr
    full_name: str
    phone: Optional[str] = None
    role: str
    university_id: Optional[UUID] = None
    student_number: Optional[str] = None
    is_active: bool

    model_config = {"from_attributes": True}


class ProfileMediaOut(BaseModel):
    id: UUID
    media_type: str
    url: str
    caption: Optional[str] = None
    sort_order: int = 0
    is_avatar: bool = False
    created_at: Optional[datetime] = None

    model_config = {"from_attributes": True}


class UserProfilePublic(BaseModel):
    id: UUID
    full_name: str
    university_name: Optional[str] = None
    university_short: Optional[str] = None
    points: int = 0
    rank_ireland: Optional[int] = None
    tournaments_played: int = 0
    matches_played: int = 0
    wins: int = 0
    losses: int = 0
    bio: Optional[str] = None
    avatar_url: Optional[str] = None
    media: list[ProfileMediaOut] = Field(default_factory=list)
    is_own_profile: bool = False


class ProfileUpdate(BaseModel):
    bio: Optional[str] = Field(default=None, max_length=500)
    full_name: Optional[str] = Field(default=None, min_length=2, max_length=200)


class ProfileMediaCaptionUpdate(BaseModel):
    caption: Optional[str] = Field(default=None, max_length=200)


class UniversityOut(BaseModel):
    id: UUID
    name: str
    short_name: str
    slug: str
    logo_url: Optional[str] = None

    model_config = {"from_attributes": True}


class TournamentCreate(BaseModel):
    name: str = Field(min_length=3, max_length=200)
    location: str
    venue: str
    event_date: date
    start_time: time
    number_of_courts: int = Field(default=4, ge=1, le=32)
    court_names: Optional[list[str]] = None
    entry_fee_cents: int = Field(default=5000, ge=0)
    pay_on_arrival: bool = True
    refunds_on_withdrawal: bool = True
    max_teams: int = Field(default=48, ge=2, le=256)
    registration_deadline: Optional[datetime] = None
    format: TournamentFormat = TournamentFormat.GROUP_KNOCKOUT
    play_format: PlayFormat = PlayFormat.DOUBLES
    rules: Optional[str] = None
    description: Optional[str] = None
    match_duration_minutes: int = Field(default=20, ge=5, le=120)
    group_size: int = Field(default=4, ge=2, le=8)
    teams_advance_per_group: int = Field(default=2, ge=1, le=4)
    enable_plate: bool = False
    championship_size: int = Field(default=16, ge=2, le=64)
    plate_size: int = Field(default=16, ge=2, le=64)
    social_rounds: int = Field(default=8, ge=1, le=32)
    scoring_mode: ScoringMode = ScoringMode.SIMPLE
    points_to_win: int = Field(default=21, ge=5, le=99)
    lunch_break_start: Optional[time] = None
    lunch_break_minutes: int = Field(default=0, ge=0, le=180)
    tie_break_order: Optional[str] = None
    # Official listing is opt-in (admins only). Player hosts always force False.
    is_official: bool = False
    registration_fields: list[RegistrationFieldIn] = Field(default_factory=list)

    @field_validator("court_names")
    @classmethod
    def _clean_court_names(cls, v: Optional[list[str]]) -> Optional[list[str]]:
        if v is None:
            return None
        # Keep positions so Court 2 stays index 1 even if left blank
        return [n.strip() if n else "" for n in v]

    @field_validator("championship_size", "plate_size")
    @classmethod
    def _power_of_two_bracket(cls, v: int) -> int:
        if v < 2 or (v & (v - 1)) != 0:
            raise ValueError("Bracket size must be a power of 2 (2, 4, 8, 16, 32, 64)")
        return v

    @field_validator("registration_fields")
    @classmethod
    def _limit_registration_fields(cls, v: list[RegistrationFieldIn]) -> list[RegistrationFieldIn]:
        if len(v) > 12:
            raise ValueError("At most 12 custom signup fields")
        return v


class TournamentUpdate(BaseModel):
    name: Optional[str] = None
    location: Optional[str] = None
    venue: Optional[str] = None
    event_date: Optional[date] = None
    start_time: Optional[time] = None
    number_of_courts: Optional[int] = Field(default=None, ge=1, le=32)
    court_names: Optional[list[str]] = None
    entry_fee_cents: Optional[int] = Field(default=None, ge=0)
    pay_on_arrival: Optional[bool] = None
    refunds_on_withdrawal: Optional[bool] = None
    max_teams: Optional[int] = Field(default=None, ge=2, le=256)
    registration_deadline: Optional[datetime] = None
    format: Optional[TournamentFormat] = None
    play_format: Optional[PlayFormat] = None
    rules: Optional[str] = None
    description: Optional[str] = None
    status: Optional[TournamentStatus] = None
    match_duration_minutes: Optional[int] = Field(default=None, ge=5, le=120)
    group_size: Optional[int] = Field(default=None, ge=2, le=8)
    teams_advance_per_group: Optional[int] = Field(default=None, ge=1, le=4)
    enable_plate: Optional[bool] = None
    championship_size: Optional[int] = Field(default=None, ge=2, le=64)
    plate_size: Optional[int] = Field(default=None, ge=2, le=64)
    social_rounds: Optional[int] = Field(default=None, ge=1, le=32)
    scoring_mode: Optional[ScoringMode] = None
    points_to_win: Optional[int] = Field(default=None, ge=5, le=99)
    lunch_break_start: Optional[time] = None
    lunch_break_minutes: Optional[int] = Field(default=None, ge=0, le=180)
    tie_break_order: Optional[str] = None
    # Platform ADMIN only - list on landing / public browse
    is_official: Optional[bool] = None
    # Transfer ownership - only current owner or platform ADMIN may set this
    organiser_id: Optional[UUID] = None
    # When set, replaces the tournament's custom signup fields (pass [] to clear)
    registration_fields: Optional[list[RegistrationFieldIn]] = None
    reminders_enabled: Optional[bool] = None
    reminder_subject: Optional[str] = Field(default=None, max_length=120)
    reminder_body: Optional[str] = Field(default=None, max_length=4000)

    @field_validator("championship_size", "plate_size")
    @classmethod
    def _power_of_two_bracket_update(cls, v: Optional[int]) -> Optional[int]:
        if v is None:
            return v
        if v < 2 or (v & (v - 1)) != 0:
            raise ValueError("Bracket size must be a power of 2 (2, 4, 8, 16, 32, 64)")
        return v

    @field_validator("registration_fields")
    @classmethod
    def _limit_registration_fields_update(
        cls, v: Optional[list[RegistrationFieldIn]]
    ) -> Optional[list[RegistrationFieldIn]]:
        if v is not None and len(v) > 12:
            raise ValueError("At most 12 custom signup fields")
        return v


class CourtOut(BaseModel):
    number: int
    name: str
    id: Optional[str] = None


class TournamentOut(BaseModel):
    id: UUID
    name: str
    slug: str
    location: str
    venue: str
    event_date: date
    start_time: time
    number_of_courts: int
    entry_fee_cents: int
    currency: str
    pay_on_arrival: bool = True
    refunds_on_withdrawal: bool = True
    max_teams: int
    registration_deadline: Optional[datetime] = None
    format: str
    play_format: str = PlayFormat.DOUBLES.value
    rules: Optional[str] = None
    description: Optional[str] = None
    status: str
    organiser_id: UUID
    match_duration_minutes: int
    group_size: int
    teams_advance_per_group: int
    enable_plate: bool = False
    championship_size: int = 16
    plate_size: int = 16
    social_rounds: int = 8
    scoring_mode: str = ScoringMode.SIMPLE.value
    points_to_win: int = 21
    lunch_break_start: Optional[time] = None
    lunch_break_minutes: int = 0
    registered_teams: int = 0
    invite_code: Optional[str] = None
    is_official: bool = False
    courts: list[CourtOut] = Field(default_factory=list)
    registration_fields: list[RegistrationFieldOut] = Field(default_factory=list)
    can_manage: bool = False
    # Set when a logged-in viewer is on a non-withdrawn team for this event
    viewer_entered: bool = False
    reminders_enabled: bool = True
    reminder_subject: Optional[str] = None
    reminder_body: Optional[str] = None

    model_config = {"from_attributes": True}


class TeamPlayerOut(BaseModel):
    """Per-slot player on a team (organiser manage views include contact fields)."""

    user_id: UUID
    slot: int
    full_name: str
    email: Optional[str] = None
    phone: Optional[str] = None
    student_number: Optional[str] = None
    must_set_password: bool = False
    invitation_accepted: bool = True


class TeamOut(BaseModel):
    id: UUID
    tournament_id: UUID
    name: str
    university_id: Optional[UUID] = None
    university_short: Optional[str] = None
    seed: Optional[int] = None
    checked_in: bool
    withdrawn: bool
    withdrawn_at: Optional[datetime] = None
    # M | F | X | null (organiser-set for gender-aware draws)
    gender: Optional[str] = None
    player_names: list[str] = []
    players: list[TeamPlayerOut] = Field(default_factory=list)
    needs_partner: bool = False
    payment_status: Optional[str] = None
    # free_entry | pay_on_arrival | demo_payment | online | None
    payment_via: Optional[str] = None
    created_at: Optional[datetime] = None
    custom_answers: list[CustomAnswerOut] = Field(default_factory=list)

    model_config = {"from_attributes": True}


class OrganiserUpdateTeamRequest(BaseModel):
    name: Optional[str] = Field(default=None, min_length=2, max_length=120)
    # M | F | X, or empty string / null to clear
    gender: Optional[str] = Field(default=None, max_length=1)

    @field_validator("gender")
    @classmethod
    def _clean_team_gender(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return None
        raw = str(v).strip().upper()
        if raw in ("", "-", "NONE", "NULL"):
            return ""
        if raw in ("M", "MALE", "MEN", "MAN"):
            return "M"
        if raw in ("F", "FEMALE", "WOMEN", "WOMAN", "W"):
            return "F"
        if raw in ("X", "MIXED", "OPEN", "ANY"):
            return "X"
        raise ValueError("Gender must be M, F, X, or empty")


class OrganiserUpdatePlayerRequest(BaseModel):
    full_name: Optional[str] = Field(default=None, min_length=2, max_length=200)
    email: Optional[EmailStr] = None
    phone: Optional[str] = Field(default=None, max_length=40)
    student_number: Optional[str] = Field(default=None, max_length=80)


class OrganiserAddPartnerRequest(BaseModel):
    partner_email: EmailStr
    partner_name: str = Field(default="", max_length=200)
    partner_user_id: Optional[UUID] = None


class RegisterTeamRequest(BaseModel):
    tournament_id: UUID
    team_name: str = Field(min_length=2, max_length=120)
    partner_name: str = Field(default="", max_length=200)
    partner_email: Optional[EmailStr] = None
    partner_user_id: Optional[UUID] = None
    phone: Optional[str] = None
    university_id: Optional[UUID] = None
    student_number: Optional[str] = None
    # Required for private (non-official) events unless the caller hosts the event
    invite_code: Optional[str] = Field(default=None, max_length=12)
    # When tournament is pay-on-arrival, captain can still choose Stripe checkout for the full team fee
    pay_online_now: bool = False
    # Browser origin (e.g. https://www.studentpadel.ie) so Stripe returns to the same host
    return_origin: Optional[str] = Field(default=None, max_length=200)
    # Capacitor app: use studentpadel:// success URL so return lands in-app (logged in)
    native_return: bool = False
    custom_answers: list[CustomAnswerIn] = Field(default_factory=list)


class PayOnlineNowRequest(BaseModel):
    return_origin: Optional[str] = Field(default=None, max_length=200)
    native_return: bool = False


class OrganiserAddTeamRequest(BaseModel):
    """Admin adds a team (waives payment / marks paid). player2 optional for singles."""

    team_name: str = Field(min_length=2, max_length=120)
    player1_id: UUID
    player2_id: Optional[UUID] = None
    university_id: Optional[UUID] = None


class PartnerInviteRespond(BaseModel):
    """Partner acknowledges being added to a doubles team (and pending friendship)."""

    accept: bool


class CheckoutResponse(BaseModel):
    checkout_url: Optional[str] = None
    registration_id: UUID
    demo_mode: bool = False
    message: str = ""


class GenerateRequest(BaseModel):
    match_duration_minutes: Optional[int] = Field(default=None, ge=5, le=120)
    courts: Optional[int] = Field(default=None, ge=1, le=32)
    group_size: Optional[int] = Field(default=None, ge=2, le=8)
    teams_advance_per_group: Optional[int] = Field(default=None, ge=1, le=4)
    # alphabetical | random | university_spread | manual
    seeding_mode: Optional[str] = Field(default="alphabetical", max_length=40)
    # Explicit group lists (team UUIDs). When set, becomes the draw groups.
    manual_groups: Optional[list[list[UUID]]] = None
    random_seed: Optional[int] = None
    # Optional: schedule these teams' group matches earlier (does not change groups/format).
    prefer_early_team_ids: Optional[list[UUID]] = None


class ScoreUpdate(BaseModel):
    set1_a: int = Field(default=0, ge=0, le=99)
    set1_b: int = Field(default=0, ge=0, le=99)
    set2_a: int = Field(default=0, ge=0, le=99)
    set2_b: int = Field(default=0, ge=0, le=99)
    set3_a: int = Field(default=0, ge=0, le=99)
    set3_b: int = Field(default=0, ge=0, le=99)
    current_set: int = Field(default=1, ge=1, le=3)
    status: MatchStatus = MatchStatus.COMPLETED
    winner_id: Optional[UUID] = None
    # Allow correcting a finished match (standings/bracket only - ratings stay as first applied)
    force: bool = False


class PlayerScoreSubmit(BaseModel):
    """Final result proposed by a player - opponent (or admin) must confirm.

    SIMPLE scoring: winner_id required; set1_* optional points.
    BEST_OF_3: set scores must determine a winner (winner_id optional override).
    """

    set1_a: int = Field(default=0, ge=0, le=99)
    set1_b: int = Field(default=0, ge=0, le=99)
    set2_a: int = Field(default=0, ge=0, le=99)
    set2_b: int = Field(default=0, ge=0, le=99)
    set3_a: int = Field(default=0, ge=0, le=99)
    set3_b: int = Field(default=0, ge=0, le=99)
    winner_id: Optional[UUID] = None


class MatchOut(BaseModel):
    id: UUID
    tournament_id: UUID
    round: str
    stage: str
    court_number: Optional[int] = None
    court_name: Optional[str] = None
    scheduled_start: Optional[datetime] = None
    team_a_id: Optional[UUID] = None
    team_b_id: Optional[UUID] = None
    team_a_name: Optional[str] = None
    team_b_name: Optional[str] = None
    team_a_placeholder: Optional[str] = None
    team_b_placeholder: Optional[str] = None
    status: str
    winner_id: Optional[UUID] = None
    score: Optional[dict] = None
    ratings_applied: bool = False
    entered_by_id: Optional[UUID] = None
    confirmed_by_id: Optional[UUID] = None
    # When the score went in, i.e. when the court came free
    finished_at: Optional[datetime] = None
    sort_order: int = 0
    next_match_id: Optional[UUID] = None
    next_match_slot: Optional[str] = None
    # Viewer-relative flags (player-view / player score endpoints)
    can_i_score: bool = False
    needs_my_confirm: bool = False
    score_submitted_by_me: bool = False
    # The viewer's side ("A" / "B"). Needed for social formats, where the pair on
    # court is not the viewer's own entry.
    my_side: Optional[str] = None

    model_config = {"from_attributes": True}


class MatchMove(BaseModel):
    court_number: Optional[int] = Field(default=None, ge=1, le=32)
    scheduled_start: Optional[datetime] = None
    team_a_id: Optional[UUID] = None
    team_b_id: Optional[UUID] = None
    status: Optional[MatchStatus] = None
    # When calling a match, email players (default on). Score-entry path can set false.
    notify_players: Optional[bool] = None
    # Email players only — do not change match status (preferred day-of “Notify”).
    notify_only: Optional[bool] = None


class SwapBracketTeamsRequest(BaseModel):
    """Swap two teams' Cup/Shield (or KO) seats without changing courts/times."""

    team_a_id: UUID
    team_b_id: UUID


class ScheduleShiftRequest(BaseModel):
    """Bulk push/pull match kickoff times from a local clock cutoff."""

    after_time: time
    shift_minutes: int = Field(ge=-12 * 60, le=12 * 60)
    # None / empty = every stage. Common: ["KNOCKOUT", "PLATE"]
    stages: Optional[list[str]] = None
    dry_run: bool = False


class ScheduleShiftOut(BaseModel):
    ok: bool = True
    updated: int
    skipped_active: int = 0
    shift_minutes: int
    after_time: str
    stages: Optional[list[str]] = None
    dry_run: bool = False
    samples: list[dict] = Field(default_factory=list)


class ScheduleRepackOut(BaseModel):
    updated: int
    # Matches whose time has passed with no score entered
    overdue: int = 0
    on_court: int = 0
    finish_before: Optional[datetime] = None
    finish_after: Optional[datetime] = None
    dry_run: bool = False


class AnnouncementCreate(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    body: str = Field(min_length=1)
    is_pinned: bool = False


class AnnouncementUpdate(BaseModel):
    title: Optional[str] = Field(default=None, min_length=1, max_length=200)
    body: Optional[str] = Field(default=None, min_length=1)
    is_pinned: Optional[bool] = None


class AnnouncementOut(BaseModel):
    id: UUID
    tournament_id: UUID
    title: str
    body: str
    is_pinned: bool
    created_at: datetime

    model_config = {"from_attributes": True}


class TournamentAdminCreate(BaseModel):
    user_id: UUID
    role: str = Field(default="MANAGER", pattern="^(MANAGER|SCORER)$")


class TournamentAdminOut(BaseModel):
    id: UUID
    tournament_id: UUID
    user_id: UUID
    full_name: str
    email: str
    role: str
    is_owner: bool = False
    created_at: Optional[datetime] = None

    model_config = {"from_attributes": True}


class FreeEntryCreate(BaseModel):
    """One or more emails granted complimentary entry for this event."""

    emails: list[EmailStr] = Field(min_length=1, max_length=40)
    note: Optional[str] = Field(default=None, max_length=200)


class FreeEntryPlayerIn(BaseModel):
    email: EmailStr
    full_name: str = Field(min_length=2, max_length=120)


class FreeTeamCreate(BaseModel):
    """Organiser creates a complimentary paid entry with player details."""

    player1: FreeEntryPlayerIn
    player2: Optional[FreeEntryPlayerIn] = None
    team_name: Optional[str] = Field(default=None, max_length=120)
    note: Optional[str] = Field(default=None, max_length=200)
    custom_answers: list[CustomAnswerIn] = Field(default_factory=list)


class BulkEmailEntrantsRequest(BaseModel):
    """Organiser message emailed to all entrants."""

    subject: str = Field(min_length=3, max_length=120)
    body: str = Field(min_length=3, max_length=4000)
    # True = paid spots only; False = include unfinished checkouts too
    paid_only: bool = True


class BulkEmailEntrantsOut(BaseModel):
    ok: bool = True
    recipients: int = 0
    sent: int = 0
    failed: int = 0


class FreeEntryOut(BaseModel):
    id: UUID
    tournament_id: UUID
    email: str
    note: Optional[str] = None
    used: bool = False
    used_by_registration_id: Optional[UUID] = None
    created_at: Optional[datetime] = None

    model_config = {"from_attributes": True}


class StandingOut(BaseModel):
    team_id: UUID
    team_name: str
    played: int
    wins: int
    losses: int
    points: int
    sets_won: int
    sets_lost: int
    games_won: int
    games_lost: int
    set_difference: int
    game_difference: int
    # cup | shield | qualify | out — projected knockout path from current tables
    qualification: Optional[str] = None


class CheckInRequest(BaseModel):
    player1_present: bool = True
    player2_present: bool = True  # ignored for singles; treated as present


class SponsorOut(BaseModel):
    id: UUID
    name: str
    logo_url: Optional[str] = None
    website: Optional[str] = None
    description: Optional[str] = None
    level: str
    has_logo: bool = False

    model_config = {"from_attributes": True}


# ── Community / friends ───────────────────────────────────────

class PlayerSearchOut(BaseModel):
    id: UUID
    full_name: str
    university_short: Optional[str] = None
    points: int = 1500
    friendship_status: Optional[str] = None  # none | pending_out | pending_in | friends


class FriendRequestCreate(BaseModel):
    user_id: UUID


class FriendshipOut(BaseModel):
    id: UUID
    user_id: UUID
    full_name: str
    university_short: Optional[str] = None
    points: int = 1500
    status: str
    direction: str  # incoming | outgoing | friend
    created_at: datetime


class CompetitionCreate(BaseModel):
    name: str = Field(min_length=3, max_length=200)
    description: Optional[str] = Field(default=None, max_length=2000)
    format: str = "DOUBLES"  # SINGLES | DOUBLES | MIXED
    max_players: int = Field(default=16, ge=2, le=64)
    number_of_courts: int = Field(default=2, ge=1, le=12)
    friend_ids: list[UUID] = Field(default_factory=list, max_length=32)


class CompetitionMemberOut(BaseModel):
    user_id: UUID
    full_name: str
    role: str
    points: int = 1500
    wins: int = 0
    losses: int = 0
    # Local to this competition (from completed matches here)
    comp_wins: int = 0
    comp_losses: int = 0


class CompetitionOut(BaseModel):
    id: UUID
    name: str
    slug: str
    description: Optional[str] = None
    format: str
    status: str
    invite_code: str
    created_by_id: UUID
    created_by_name: str
    max_players: int
    number_of_courts: int = 2
    member_count: int
    members: list[CompetitionMemberOut] = Field(default_factory=list)
    is_member: bool = False
    is_owner: bool = False


class CompetitionInviteFriends(BaseModel):
    friend_ids: list[UUID] = Field(min_length=1, max_length=32)


class CommunityMatchCreate(BaseModel):
    format: str = "DOUBLES"  # SINGLES | DOUBLES
    player_a1_id: UUID
    player_a2_id: Optional[UUID] = None
    player_b1_id: UUID
    player_b2_id: Optional[UUID] = None
    court_number: Optional[int] = Field(default=None, ge=1, le=12)
    notes: Optional[str] = Field(default=None, max_length=300)


class CommunityMatchCourtUpdate(BaseModel):
    court_number: Optional[int] = Field(default=None, ge=1, le=12)


class CommunityMatchScore(BaseModel):
    set1_a: int = Field(default=0, ge=0, le=7)
    set1_b: int = Field(default=0, ge=0, le=7)
    set2_a: int = Field(default=0, ge=0, le=7)
    set2_b: int = Field(default=0, ge=0, le=7)
    set3_a: int = Field(default=0, ge=0, le=7)
    set3_b: int = Field(default=0, ge=0, le=7)
    winner_side: Optional[str] = None  # A | B - inferred from sets if omitted
    status: str = "AWAITING_CONFIRM"  # AWAITING_CONFIRM | CANCELLED


class RatingDeltaOut(BaseModel):
    user_id: UUID
    full_name: str
    delta: int
    rating_after: int
    won: bool


class CommunityMatchOut(BaseModel):
    id: UUID
    competition_id: UUID
    competition_name: Optional[str] = None
    competition_slug: Optional[str] = None
    format: str
    status: str
    player_a1_id: UUID
    player_a1_name: str
    player_a2_id: Optional[UUID] = None
    player_a2_name: Optional[str] = None
    player_b1_id: UUID
    player_b1_name: str
    player_b2_id: Optional[UUID] = None
    player_b2_name: Optional[str] = None
    winner_side: Optional[str] = None
    set1_a: int = 0
    set1_b: int = 0
    set2_a: int = 0
    set2_b: int = 0
    set3_a: int = 0
    set3_b: int = 0
    played_at: Optional[datetime] = None
    notes: Optional[str] = None
    court_number: Optional[int] = None
    ratings_applied: bool = False
    recorded_by_id: Optional[UUID] = None
    confirmed_by_id: Optional[UUID] = None
    needs_my_confirm: bool = False
    can_i_score: bool = False
    rating_changes: list[RatingDeltaOut] = Field(default_factory=list)


class CommunityHomeOut(BaseModel):
    competitions: list[CompetitionOut]
    needs_confirm: list[CommunityMatchOut]
    needs_score: list[CommunityMatchOut]
    my_next_matches: list[CommunityMatchOut] = Field(default_factory=list)
    friend_request_count: int = 0


class NotificationOut(BaseModel):
    id: str
    kind: str
    title: str
    body: str
    href: str
    created_at: datetime
    actionable: bool = False
    friendship_id: Optional[UUID] = None
    match_id: Optional[UUID] = None
    tournament_id: Optional[UUID] = None
    actor_user_id: Optional[UUID] = None
    actor_name: Optional[str] = None


class NotificationsFeedOut(BaseModel):
    items: list[NotificationOut]
    actionable_count: int = 0


TokenResponse.model_rebuild()


class InviteResolveOut(BaseModel):
    """Lookup for any invite code (tournament or community competition)."""

    kind: str  # tournament | competition
    slug: str
    name: str
    invite_code: str
    join_path: str
    hint: str = ""


class AdminUserOut(BaseModel):
    """Platform admin view of an account (includes email)."""

    id: UUID
    email: str
    full_name: str
    phone: Optional[str] = None
    role: str
    university_id: Optional[UUID] = None
    university_short: Optional[str] = None
    student_number: Optional[str] = None
    is_active: bool
    is_suspended: bool
    created_at: Optional[datetime] = None
    tournament_entries: int = 0


class AdminUserTournamentEntry(BaseModel):
    tournament_id: UUID
    tournament_name: str
    tournament_slug: str
    tournament_status: str
    event_date: date
    team_id: UUID
    team_name: str
    payment_status: Optional[str] = None
    withdrawn: bool = False
    players: list[str] = Field(default_factory=list)


class AdminUserDetailOut(AdminUserOut):
    entries: list[AdminUserTournamentEntry] = Field(default_factory=list)


class AdminTournamentEntryPlayer(BaseModel):
    user_id: UUID
    full_name: str
    email: str
    slot: int


class AdminTournamentTeamOut(BaseModel):
    team_id: UUID
    team_name: str
    payment_status: Optional[str] = None
    payment_via: Optional[str] = None
    withdrawn: bool = False
    withdrawn_at: Optional[datetime] = None
    checked_in: bool = False
    created_at: Optional[datetime] = None
    players: list[AdminTournamentEntryPlayer] = Field(default_factory=list)


class AdminTournamentEntriesOut(BaseModel):
    tournament_id: UUID
    tournament_name: str
    status: str
    teams: list[AdminTournamentTeamOut] = Field(default_factory=list)
