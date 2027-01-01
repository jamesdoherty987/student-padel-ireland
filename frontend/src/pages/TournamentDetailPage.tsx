import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import BackButton from '../components/BackButton'
import { HaveCodeButton } from '../components/JoinCodeModal'
import LeaveTournamentButton from '../components/LeaveTournamentButton'
import NavBar from '../components/NavBar'
import OrganiserScoreModal from '../components/OrganiserScoreModal'
import { ShareQr } from '../components/ShareQr'
import SponsorStrip from '../components/SponsorStrip'
import TournamentBracket from '../components/TournamentBracket'
import { useAuth } from '../context/AuthContext'
import { usePageSeo } from '../hooks/usePageSeo'
import { tournamentApi, type Match } from '../services/api'
import { publicPathUrl } from '../native/platform'
import { cleanInviteCode } from '../utils/inviteCode'
import { getRememberedPrivateInvite, rememberPrivateInvite } from '../utils/privateEventAccess'
import {
  bracketFormatHint,
  courtLabel,
  eventHasStarted,
  formatDate,
  formatMatchScore,
  formatMoney,
  formatRelativeStart,
  perPlayerFeeCents,
  formatTime,
  isKnockoutActive,
  isPastCalendarDate,
  knockoutRoundLabel,
  listingStatusLabel,
  reminderPromiseCopy,
  tournamentFormatSummary,
} from '../utils/format'
import { scoringModeLabel } from '../utils/matchRules'
import { sortByScheduledStart } from '../utils/matchTiming'
import { downloadEventRulesPdf } from '../utils/rulesPdf'
import './Tournament.css'

export default function TournamentDetailPage() {
  const { slug = '' } = useParams()
  const [searchParams] = useSearchParams()
  const navigate = useNavigate()
  const { user } = useAuth()
  const [shareTab, setShareTab] = useState<'invite' | 'live'>('invite')
  const [scoreMatch, setScoreMatch] = useState<Match | null>(null)
  const [opsToast, setOpsToast] = useState('')
  const inviteCode = useMemo(() => {
    const fromUrl = cleanInviteCode(searchParams.get('code') || '')
    if (fromUrl.length >= 6) return fromUrl
    return getRememberedPrivateInvite(slug) || ''
  }, [searchParams, slug])

  useEffect(() => {
    if (inviteCode) rememberPrivateInvite(slug, inviteCode)
  }, [slug, inviteCode])

  const { data: tournament, isLoading, isError, refetch, isFetching } = useQuery({
    queryKey: ['tournament', slug, user?.id, inviteCode || ''],
    queryFn: async () => {
      const { data } = await tournamentApi.get(slug, { code: inviteCode || undefined })
      if (inviteCode) {
        rememberPrivateInvite(slug, inviteCode)
        rememberPrivateInvite(data.id, inviteCode)
      }
      return data
    },
    enabled: !!slug,
    retry: 2,
  })
  const { data: announcements = [] } = useQuery({
    queryKey: ['announcements', slug, inviteCode || ''],
    queryFn: async () =>
      (await tournamentApi.announcements(slug, { code: inviteCode || undefined })).data,
    enabled: !!slug && !!tournament,
  })
  const { data: sponsors = [] } = useQuery({
    queryKey: ['sponsors', slug, inviteCode || ''],
    queryFn: async () =>
      (await tournamentApi.sponsors(slug, { code: inviteCode || undefined })).data,
    enabled: !!slug && !!tournament,
    staleTime: 60_000,
  })
  const { data: matches = [] } = useQuery({
    queryKey: ['matches', slug, inviteCode || ''],
    queryFn: async () =>
      (await tournamentApi.matches(slug, { code: inviteCode || undefined })).data,
    enabled: !!slug && !!tournament,
    refetchInterval: 12000,
  })

  const {
    data: playerView,
    isError: playerViewError,
    isPending: playerViewPending,
    refetch: refetchPlayerView,
  } = useQuery({
    queryKey: ['player-view', slug, inviteCode || ''],
    queryFn: async () =>
      (await tournamentApi.playerView(slug, { code: inviteCode || undefined })).data,
    enabled: !!slug && !!user && !!tournament,
    staleTime: 0,
    refetchOnMount: 'always',
    refetchOnWindowFocus: true,
    refetchInterval: 12000,
  })

  usePageSeo(
    tournament
      ? {
          title: `${tournament.name} - ${tournament.location}`,
          description: `${tournament.name} student padel tournament in ${tournament.location} at ${tournament.venue}. Register, follow live scores, and climb the Ireland rankings on Student Padel Ireland.`,
          path: `/t/${tournament.slug}`,
        }
      : {
          title: 'Tournament',
          description: 'Student padel tournament on Student Padel Ireland.',
          path: slug ? `/t/${slug}` : '/tournaments',
        },
  )

  const isOps = !!user && !!tournament?.can_manage
  const scoringMode =
    (tournament?.scoring_mode || 'SIMPLE').toUpperCase() === 'BEST_OF_3' ? 'BEST_OF_3' : 'SIMPLE'

  const openOpsMatch = (m: Match) => {
    if (!isOps) return
    setScoreMatch(m)
  }

  const showOpsToast = (msg: string) => {
    setOpsToast(msg)
    window.setTimeout(() => setOpsToast(''), 2800)
  }

  const teamForRedirect = playerView?.my_team as
    | {
        payment_status?: string
        slot?: number | null
        needs_partner?: boolean
        partner_invite_pending?: boolean
      }
    | null
    | undefined

  const redirectToLive =
    !!slug &&
    !!tournament &&
    !isOps &&
    !playerViewPending &&
    !playerViewError &&
    !!teamForRedirect &&
    teamForRedirect.payment_status === 'PAID' &&
    !(teamForRedirect.needs_partner && teamForRedirect.slot === 1) &&
    !(teamForRedirect.partner_invite_pending && teamForRedirect.slot === 2) &&
    (tournament.status === 'LIVE' ||
      !!(playerView?.next_match as Match | null | undefined) ||
      (matches.length > 0 &&
        tournament.status !== 'CANCELLED' &&
        tournament.status !== 'COMPLETED'))

  // Match day: send entered players straight to Live (next match + score in one place)
  useEffect(() => {
    if (!redirectToLive) return
    navigate(`/t/${slug}/live`, { replace: true })
  }, [redirectToLive, slug, navigate])

  if (isLoading || (user && !isOps && playerViewPending) || redirectToLive) {
  return (
    <div className="app-shell">
      <NavBar />
      {opsToast ? <div className="fixtures-toast">{opsToast}</div> : null}
      <main className="page">
          <div className="skeleton" style={{ width: '60%', height: 32, marginBottom: 12 }} />
          <div className="skeleton" style={{ width: '40%', height: 18 }} />
        </main>
      </div>
    )
  }

  if (isError || !tournament) {
    return (
      <div className="app-shell">
        <NavBar />
        <main className="page empty-state">
          <h1 className="page-title">Private or missing event</h1>
          <p className="page-sub">
            Private events aren’t on the public list. Use the host’s invite code or QR to open it.
          </p>
          <div className="header-actions" style={{ justifyContent: 'center' }}>
            <HaveCodeButton className="btn btn-primary" initialCode={inviteCode}>
              Enter invite code
            </HaveCodeButton>
            <button type="button" className="btn btn-ghost" onClick={() => refetch()} disabled={isFetching}>
              {isFetching ? 'Retrying…' : 'Retry'}
            </button>
            <Link to="/tournaments" className="btn btn-ghost">
              Browse tournaments
            </Link>
          </div>
        </main>
      </div>
    )
  }

  const pendingConfirm = matches.filter((m) => m.status === 'AWAITING_CONFIRM').slice(0, 6)
  const upcoming = matches
    .filter((m) => m.status === 'SCHEDULED' && m.team_a_id && m.team_b_id)
    .slice()
    .sort(sortByScheduledStart)
    .slice(0, 8)
  const championshipMatches = matches.filter((m) => m.stage === 'KNOCKOUT')
  const plateMatches = matches.filter((m) => m.stage === 'PLATE')
  const knockoutMatches = [...championshipMatches, ...plateMatches]
  const knockoutActive = isKnockoutActive(matches)
  const livePath = inviteCode
    ? `/t/${tournament.slug}/live?code=${encodeURIComponent(inviteCode)}`
    : `/t/${tournament.slug}/live`
  const joinPath = inviteCode
    ? `/t/${tournament.slug}/join?code=${encodeURIComponent(inviteCode)}`
    : `/t/${tournament.slug}/join`
  const liveUrl = publicPathUrl(livePath)
  const joinUrl = tournament.invite_code
    ? publicPathUrl(`/join/${tournament.invite_code}`)
    : publicPathUrl(joinPath)
  const myTeamInfo = playerView?.my_team as
    | {
        id?: string
        payment_status?: string
        payment_via?: string | null
        slot?: number | null
        name?: string
        players?: string[]
        can_leave?: boolean
        needs_partner?: boolean
        partner_invite_pending?: boolean
      }
    | null
  const nextMatch = (playerView?.next_match as Match | null | undefined) || null
  const myPayment = myTeamInfo?.payment_status
  const myPaymentVia = myTeamInfo?.payment_via
  const mySlot = myTeamInfo?.slot ?? null
  const hasPaidEntry = !!myTeamInfo && myPayment === 'PAID'
  const nextOpponent = (() => {
    if (!nextMatch || !myTeamInfo?.id) return null
    if (nextMatch.team_a_id === myTeamInfo.id) {
      return nextMatch.team_b_name || nextMatch.team_b_placeholder || 'Opponent'
    }
    if (nextMatch.team_b_id === myTeamInfo.id) {
      return nextMatch.team_a_name || nextMatch.team_a_placeholder || 'Opponent'
    }
    return null
  })()
  const nextWhenLabel = (() => {
    if (!nextMatch) return ''
    if (nextMatch.status === 'CALLED') return 'Called now'
    if (nextMatch.status === 'LIVE') return 'Playing now'
    if (nextMatch.status === 'AWAITING_CONFIRM') return 'Confirm score'
    const clock = formatTime(nextMatch.scheduled_start)
    const relative = formatRelativeStart(nextMatch.scheduled_start)
    return relative ? `${clock} · ${relative}` : clock
  })()
  const needsPartner = !!myTeamInfo?.needs_partner && mySlot === 1
  const partnerInvitePending = !!myTeamInfo?.partner_invite_pending && mySlot === 2
  const owesAtVenue = hasPaidEntry && myPaymentVia === 'pay_on_arrival'
  const hasPendingCaptain = !!myTeamInfo && myPayment === 'PENDING' && mySlot === 1
  const isListedPartner = !!myTeamInfo && myPayment === 'PENDING' && mySlot !== 1
  const canLeave = !!myTeamInfo?.can_leave
  const myTeamId = hasPaidEntry && myTeamInfo?.id ? myTeamInfo.id : undefined

  const singles = tournament.play_format === 'SINGLES'
  const clockStarted = eventHasStarted(tournament.event_date, tournament.start_time)
  const registrationOpen =
    tournament.status === 'REGISTRATION_OPEN' &&
    !isPastCalendarDate(tournament.registration_deadline) &&
    !clockStarted
  const hasSpot = tournament.registered_teams < tournament.max_teams
  const eventStarted =
    clockStarted ||
    tournament.status === 'LIVE' ||
    tournament.status === 'COMPLETED' ||
    tournament.status === 'CANCELLED'
  const reminderNote = reminderPromiseCopy(tournament.event_date)
  const preStart =
    hasPaidEntry &&
    !eventStarted &&
    matches.length === 0 &&
    tournament.status !== 'COMPLETED' &&
    tournament.status !== 'CANCELLED'
  const matchDay =
    hasPaidEntry &&
    (tournament.status === 'LIVE' || matches.length > 0) &&
    tournament.status !== 'CANCELLED'
  // Don't offer join/resume until we know whether the user already has an entry
  const entryUnknown = !!user && (playerViewPending || playerViewError)
  const canResumePayment = hasPendingCaptain && !eventStarted
  const canJoin =
    registrationOpen &&
    !entryUnknown &&
    !hasPaidEntry &&
    !isListedPartner &&
    !hasPendingCaptain &&
    hasSpot
  // Invite QR/code is host-only for private events (players arrive via code/QR already)
  const showInvite =
    !!tournament.invite_code &&
    (isOps || (!!tournament.is_official && (canJoin || hasPendingCaptain)))
  const activeShareTab = showInvite ? shareTab : 'live'

  return (
    <div className="app-shell">
      <NavBar />
      {opsToast ? <div className="tour-ops-toast">{opsToast}</div> : null}
      <main className="page tourney-detail">
        <BackButton fallbackTo="/tournaments" />
        <p className="tour-card-kind tour-detail-kind">
          <span className={tournament.is_official ? undefined : 'tour-card-private-label'}>
            {tournament.is_official ? 'Official' : 'Private'}
          </span>
          <span aria-hidden> · </span>
          {listingStatusLabel(tournament.status, {
            registeredTeams: tournament.registered_teams,
            maxTeams: tournament.max_teams,
          })}
          <span aria-hidden> · </span>
          {tournament.location}
        </p>
        <h1 className="page-title">{tournament.name}</h1>
        {!tournament.is_official && (
          <p className="page-sub page-sub-tight tour-private-note">
            Invite-only · not an official Student Padel Ireland tournament
          </p>
        )}
        <p className="page-sub page-sub-tight">
          {tournament.venue} · {formatDate(tournament.event_date, { day: 'numeric', month: 'short' })} ·{' '}
          {formatTime(tournament.start_time)}
        </p>
        <p className="tour-format-line">{tournamentFormatSummary(tournament.play_format, tournament.format)}</p>
        {registrationOpen && (
          <p className="tour-format-hint muted">{bracketFormatHint(tournament.format)}</p>
        )}

        {needsPartner && (
          <div className="tour-entry-banner tour-entry-banner--alert" role="status">
            <p className="tour-entry-badge">Partner needed</p>
            <h2 className="tour-entry-title">Your spot is held</h2>
            <p className="tour-entry-body">
              Your partner left the team. Add someone new to stay in the event - your entry stays
              paid.
            </p>
            <div className="tour-entry-actions">
              <Link to={joinPath} className="btn btn-primary">
                Add partner
              </Link>
            </div>
          </div>
        )}

        {partnerInvitePending && (
          <div className="tour-entry-banner tour-entry-banner--alert" role="status">
            <p className="tour-entry-badge">Team invite</p>
            <h2 className="tour-entry-title">You’re on {myTeamInfo?.name || 'a team'}</h2>
            <p className="tour-entry-body">
              Your teammate registered and pays for both of you. Accept to stay on the team, or
              Decline to leave.
            </p>
            <div className="tour-entry-actions">
              <Link to={`/t/${tournament.slug}/live`} className="btn btn-primary">
                Respond to invite
              </Link>
            </div>
          </div>
        )}

        {hasPaidEntry && !needsPartner && !partnerInvitePending && (
          <div
            className={`tour-entry-banner${matchDay ? ' tour-entry-banner--live' : ''}${nextMatch ? ' tour-entry-banner--next' : ''}`}
            role="status"
          >
            <p className="tour-entry-badge">You’re in</p>
            {nextMatch ? (
              <>
                <p className="tour-entry-next-kicker">
                  {nextMatch.status === 'CALLED'
                    ? 'Go to court now'
                    : nextMatch.status === 'LIVE'
                      ? 'Playing now'
                      : nextMatch.status === 'AWAITING_CONFIRM'
                        ? 'Confirm your score'
                        : 'Your next match'}
                </p>
                <div className="tour-next-glance" aria-label="Your next match">
                  <div className="tour-next-glance-fact">
                    <span className="tour-next-glance-label">Court</span>
                    <strong>{courtLabel(nextMatch.court_name, nextMatch.court_number)}</strong>
                  </div>
                  <div className="tour-next-glance-fact">
                    <span className="tour-next-glance-label">When</span>
                    <strong>{nextWhenLabel}</strong>
                  </div>
                </div>
                <h2 className="tour-entry-title tour-entry-title--vs">
                  vs {nextOpponent || 'TBD'}
                </h2>
                <p className="tour-entry-players">
                  {knockoutRoundLabel(nextMatch.round, nextMatch.stage)}
                  {myTeamInfo?.name ? ` · ${myTeamInfo.name}` : ''}
                  {myTeamInfo?.players?.length ? ` · ${myTeamInfo.players.join(' / ')}` : ''}
                </p>
              </>
            ) : (
              <>
                <h2 className="tour-entry-title">
                  {myTeamInfo?.name || (singles ? 'Your entry' : 'Your team')}
                </h2>
                {myTeamInfo?.players?.length ? (
                  <p className="tour-entry-players">{myTeamInfo.players.join(' · ')}</p>
                ) : null}
                <ul className="tour-entry-facts">
                  <li>
                    {owesAtVenue
                      ? `Pay ${formatMoney(tournament.entry_fee_cents, tournament.currency)} at the venue`
                      : 'Entry paid'}
                  </li>
                  <li>
                    {matchDay
                      ? 'Match day - your court and opponent will show here when set'
                      : preStart
                        ? reminderNote
                          ? `Draw not published yet · ${reminderNote}`
                          : 'Waiting for the admin to publish the draw'
                        : reminderNote || 'Your spot is confirmed'}
                  </li>
                </ul>
              </>
            )}
            <div className="tour-entry-actions">
              <Link to={`/t/${tournament.slug}/live`} className="btn btn-primary">
                {nextMatch?.needs_my_confirm
                  ? 'Confirm score'
                  : nextMatch?.can_i_score
                    ? 'Score this match'
                    : nextMatch
                      ? 'My match'
                      : matchDay
                        ? 'My match'
                        : 'View my entry'}
              </Link>
              {owesAtVenue && (mySlot === 1 || mySlot == null) && (
                <Link to={joinPath} className="btn btn-ghost tour-entry-btn-ghost">
                  Pay online now
                </Link>
              )}
            </div>
          </div>
        )}

        {(isListedPartner || hasPendingCaptain) && (
          <div className="tour-entry-banner tour-entry-banner--pending" role="status">
            <p className="tour-entry-badge">
              {hasPendingCaptain ? 'Payment needed' : 'Almost in'}
            </p>
            <h2 className="tour-entry-title">
              {myTeamInfo?.name || (singles ? 'Your entry' : 'Your team')}
            </h2>
            {myTeamInfo?.players?.length ? (
              <p className="tour-entry-players">{myTeamInfo.players.join(' · ')}</p>
            ) : null}
            <p className="tour-entry-body">
              {hasPendingCaptain
                ? singles
                  ? 'You’ve started this entry. Finish payment to lock your spot, or cancel below if you’ve changed your mind.'
                  : 'You registered the team. Finish payment for both players to lock the spot - your partner is invited and isn’t charged.'
                : 'Your teammate registered first and still needs to finish paying for both of you - or leave below if you want out.'}
            </p>
            {hasPendingCaptain && (
              <div className="tour-entry-actions">
                <Link to={joinPath} className="btn btn-primary">
                  {singles ? 'Complete payment' : 'Pay for both players'}
                </Link>
              </div>
            )}
          </div>
        )}

        {playerViewError && user && (
          <div className="tour-entry-notes">
            <p className="muted-note">
              Could not check your entry status.{' '}
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => void refetchPlayerView()}>
                Retry
              </button>
            </p>
          </div>
        )}

        {tournament.status === 'REGISTRATION_OPEN' &&
          !hasPaidEntry &&
          !isListedPartner &&
          !hasPendingCaptain &&
          !hasSpot &&
          !isPastCalendarDate(tournament.registration_deadline) && (
            <div className="tour-entry-banner tour-entry-banner--alert" role="status">
              <p className="tour-entry-badge">Sold out</p>
              <h2 className="tour-entry-title">No spots left</h2>
              <p className="page-sub page-sub-tight">
                All {tournament.max_teams} {singles ? 'players' : 'teams'} are taken. Check back if
                someone withdraws.
              </p>
            </div>
          )}

        {tournament.status === 'REGISTRATION_OPEN' &&
          !hasPaidEntry &&
          !isListedPartner &&
          !hasPendingCaptain &&
          isPastCalendarDate(tournament.registration_deadline) && (
            <div className="tour-entry-notes">
              <p className="muted-note">Registration closed</p>
            </div>
          )}

        <SponsorStrip sponsors={sponsors} placement="hero" />

        <div className="tour-actions">
          {canJoin && (
            <Link to={joinPath} className="btn btn-primary">
              {tournament.is_official
                ? singles
                  ? 'Join tournament'
                  : 'Register your team'
                : singles
                  ? 'Join private event'
                  : 'Register for private event'}
            </Link>
          )}
          {!canJoin &&
            !hasPaidEntry &&
            !canResumePayment &&
            !isListedPartner &&
            tournament.status === 'REGISTRATION_OPEN' &&
            !hasSpot && (
              <button type="button" className="btn btn-ghost" disabled>
                Sold out
              </button>
            )}
          {!hasPaidEntry &&
            !canJoin &&
            !canResumePayment &&
            !isListedPartner &&
            !isOps &&
            (tournament.status === 'LIVE' || clockStarted || matches.length > 0) &&
            tournament.status !== 'CANCELLED' && (
            <Link to={livePath} className="btn btn-ghost">
              Live scores
            </Link>
          )}
          {isOps && (
            <Link to={`/manage?t=${tournament.id}`} className="btn btn-dark">
              Manage event
            </Link>
          )}
          {/* Player CTA lives in the entry banner when entered; ops without a spot use Live board */}
          {isOps && !hasPaidEntry && (tournament.status === 'LIVE' || matches.length > 0) && (
            <Link to={livePath} className="btn btn-ghost">
              Live board
            </Link>
          )}
        </div>
        {canJoin && !singles && (
          <p className="tour-join-hint">
            {tournament.entry_fee_cents > 0
              ? 'One of you signs up and pays for you and your partner. They get an invite.'
              : 'One of you signs up for both. Your partner gets an invite.'}
          </p>
        )}

        {(canLeave || isOps) && (
          <div className="tour-actions-secondary">
            {canLeave && (
              <LeaveTournamentButton
                tournamentId={tournament.id}
                slug={tournament.slug}
                paymentStatus={myPayment}
                paymentVia={myPaymentVia}
                refundsOnWithdrawal={tournament.refunds_on_withdrawal !== false}
                teamName={myTeamInfo?.name}
                singles={singles}
                className="btn btn-ghost btn-sm"
              />
            )}
            {isOps && tournament.status === 'LIVE' && (
              <Link
                to={`/tournament/${tournament.slug}/display${
                  inviteCode && tournament.is_official === false
                    ? `?code=${encodeURIComponent(inviteCode)}`
                    : ''
                }`}
                className="btn btn-ghost btn-sm"
              >
                TV display
              </Link>
            )}
          </div>
        )}

        <div className="tour-stats">
          {isOps && (
            <div>
              <strong>{tournament.registered_teams}</strong>
              <span>{singles ? 'Players' : 'Doubles teams'}</span>
            </div>
          )}
          <div>
            <strong>{tournament.number_of_courts}</strong>
            <span>Courts</span>
          </div>
          <div>
            <strong>
              {tournament.entry_fee_cents <= 0
                ? 'Free'
                : formatMoney(
                    Math.round(perPlayerFeeCents(tournament.entry_fee_cents, tournament.play_format)),
                    tournament.currency,
                  )}
            </strong>
            <span>
              {tournament.entry_fee_cents <= 0
                ? 'No entry fee'
                : tournament.pay_on_arrival
                  ? 'Per player · pay on arrival'
                  : 'Per player'}
            </span>
          </div>
        </div>

        {tournament.registration_deadline && tournament.status === 'REGISTRATION_OPEN' && (
          <p className="tour-deadline">
            Register by {formatDate(tournament.registration_deadline, { day: 'numeric', month: 'short' })}
          </p>
        )}

        {matchDay && hasPaidEntry && (
          <div className="tour-jump">
            <Link to={`/t/${tournament.slug}/live`} className="tour-jump-link tour-jump-link--primary">
              My match
            </Link>
          </div>
        )}

        {matches.length > 0 && (
          <div className="tour-jump">
            <Link to={`/t/${tournament.slug}/fixtures`} className="tour-jump-link">
              All fixtures
            </Link>
            <Link to={livePath} className="tour-jump-link">
              Live board
            </Link>
          </div>
        )}

        {knockoutActive && knockoutMatches.length > 0 && (
          <section className="block tour-bracket-block" id="tour-draw">
            {championshipMatches.length > 0 && (
              <TournamentBracket
                matches={championshipMatches}
                myTeamId={myTeamId}
                stage="KNOCKOUT"
                onScoreMatch={isOps ? openOpsMatch : undefined}
              />
            )}
            {plateMatches.length > 0 && (
              <TournamentBracket
                matches={plateMatches}
                myTeamId={myTeamId}
                stage="PLATE"
                onScoreMatch={isOps ? openOpsMatch : undefined}
              />
            )}
          </section>
        )}

        {pendingConfirm.length > 0 && (
          <section className="block">
            <h2>Scores to confirm</h2>
            <ul className="match-preview-list">
              {pendingConfirm.map((m) => (
                <li
                  key={m.id}
                  className={isOps ? 'is-interactive' : undefined}
                  role={isOps ? 'button' : undefined}
                  tabIndex={isOps ? 0 : undefined}
                  onClick={isOps ? () => openOpsMatch(m) : undefined}
                  onKeyDown={
                    isOps
                      ? (e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault()
                            openOpsMatch(m)
                          }
                        }
                      : undefined
                  }
                >
                  <span className="match-preview-court">
                    {courtLabel(m.court_name, m.court_number)}
                  </span>
                  <span>
                    {m.team_a_name || m.team_a_placeholder || 'TBD'} vs{' '}
                    {m.team_b_name || m.team_b_placeholder || 'TBD'}
                  </span>
                  <span className="match-preview-time">
                    {m.score ? formatMatchScore(m.score) : 'Score logged'}
                    {isOps ? ' · Edit' : ''}
                  </span>
                </li>
              ))}
            </ul>
            {hasPaidEntry && !isOps ? (
              <Link to={`/t/${tournament.slug}/live`} className="form-inline-link">
                Confirm on My match
              </Link>
            ) : null}
          </section>
        )}

        {upcoming.length > 0 && (
          <section className="block" id="tour-upcoming">
            <h2>Coming up</h2>
            <ul className="match-preview-list">
              {upcoming.map((m) => (
                <li
                  key={m.id}
                  className={isOps ? 'is-interactive' : undefined}
                  role={isOps ? 'button' : undefined}
                  tabIndex={isOps ? 0 : undefined}
                  onClick={isOps ? () => openOpsMatch(m) : undefined}
                  onKeyDown={
                    isOps
                      ? (e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault()
                            openOpsMatch(m)
                          }
                        }
                      : undefined
                  }
                >
                  <span className="match-preview-court">
                    {courtLabel(m.court_name, m.court_number)}
                  </span>
                  <span>
                    {m.team_a_name || m.team_a_placeholder || 'TBD'} vs{' '}
                    {m.team_b_name || m.team_b_placeholder || 'TBD'}
                  </span>
                  <span className="match-preview-time">
                    {formatTime(m.scheduled_start)}
                    {isOps ? ' · Score' : ''}
                  </span>
                </li>
              ))}
            </ul>
            <div className="tour-inline-links">
              <Link to={`/t/${tournament.slug}/fixtures`} className="tour-inline-link">
                All fixtures
              </Link>
              <Link to={`/t/${tournament.slug}/live`} className="tour-inline-link">
                Open live board
              </Link>
            </div>
          </section>
        )}

        {announcements.length > 0 && (
          <section className="block">
            <h2>Announcements</h2>
            {announcements.map((a: { id: string; title: string; body: string }) => (
              <div key={a.id} className="announce">
                <strong>{a.title}</strong>
                <p>{a.body}</p>
              </div>
            ))}
          </section>
        )}

        {tournament.description && (
          <section className="block">
            <h2>About</h2>
            <p>{tournament.description}</p>
          </section>
        )}

        <section className="block tour-rules-block" id="tour-rules">
          <div className="tour-rules-head">
            <h2>Match format & rules</h2>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() =>
                downloadEventRulesPdf({
                  name: tournament.name,
                  venue: tournament.venue,
                  eventDateLabel: `${formatDate(tournament.event_date, {
                    weekday: 'short',
                    day: 'numeric',
                    month: 'short',
                  })} · ${formatTime(tournament.start_time)}`,
                  matchDurationMinutes: tournament.match_duration_minutes,
                  scoringMode: tournament.scoring_mode,
                  pointsToWin: tournament.points_to_win,
                  rules: tournament.rules,
                })
              }
            >
              Download A4 PDF
            </button>
          </div>
          <ul className="tour-rules-meta">
            <li>
              About <strong>{tournament.match_duration_minutes} minutes</strong> per match
            </li>
            <li>
              <strong>
                {scoringModeLabel(tournament.scoring_mode, tournament.points_to_win)}
              </strong>
            </li>
          </ul>
          {tournament.rules ? (
            <p className="rules">{tournament.rules}</p>
          ) : (
            <p className="tour-rules-empty">Scoring details will be confirmed on the day.</p>
          )}
          <p className="tour-rules-common">
            <Link to="/padel-rules">Common padel rules</Link>
            <span> — serve, glass, mesh</span>
          </p>
        </section>

        <section className="block qr-block">
          <h2>Share</h2>
          {showInvite && (
            <div className="section-tabs tour-share-tabs" role="tablist" aria-label="Share options">
              <button
                type="button"
                role="tab"
                aria-selected={activeShareTab === 'invite'}
                className={`section-tab${activeShareTab === 'invite' ? ' is-active' : ''}`}
                onClick={() => setShareTab('invite')}
              >
                Invite
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeShareTab === 'live'}
                className={`section-tab${activeShareTab === 'live' ? ' is-active' : ''}`}
                onClick={() => setShareTab('live')}
              >
                Live scores
              </button>
            </div>
          )}
          {activeShareTab === 'invite' ? (
            <>
              <p>
                Share the code or QR. Friends tap <strong>Code</strong> on Tournaments.
              </p>
              {tournament.invite_code && (
                <p className="invite-code-line">
                  Code <code className="share-code">{tournament.invite_code}</code>
                </p>
              )}
              <ShareQr url={joinUrl} openLabel="Open join page" />
            </>
          ) : (
            <>
              <p>Share the live board. No login needed.</p>
              <ShareQr url={liveUrl} openLabel="Open live board" showQr={false} />
            </>
          )}
        </section>
      </main>

      {scoreMatch && isOps ? (
        <OrganiserScoreModal
          match={scoreMatch}
          pointsToWin={tournament.points_to_win}
          scoringMode={scoringMode}
          courtCount={tournament.number_of_courts || 8}
          eventDateIso={
            tournament.event_date ? String(tournament.event_date).slice(0, 10) : null
          }
          slug={tournament.slug}
          onClose={() => setScoreMatch(null)}
          onSaved={showOpsToast}
        />
      ) : null}
    </div>
  )
}
