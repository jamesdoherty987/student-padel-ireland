import { useEffect, useMemo, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import BackButton from '../components/BackButton'
import NavBar from '../components/NavBar'
import OrganiserScoreModal from '../components/OrganiserScoreModal'
import { useAuth } from '../context/AuthContext'
import { usePageSeo } from '../hooks/usePageSeo'
import { tournamentApi, type Match } from '../services/api'
import {
  courtLabel,
  formatDate,
  formatMatchScore,
  formatTime,
  knockoutRoundLabel,
  knockoutRoundOrder,
  statusLabel,
} from '../utils/format'
import { downloadGroupFixturesPdf } from '../utils/fixturesPdf'
import { cleanInviteCode } from '../utils/inviteCode'
import { getRememberedPrivateInvite } from '../utils/privateEventAccess'
import { isByeMatch, planCourts, roundUpFive } from '../utils/courtQueue'
import './Fixtures.css'
import './Tournament.css'
import '../components/TournamentForm.css'

function sideName(m: Match, side: 'a' | 'b') {
  if (side === 'a') return m.team_a_name || m.team_a_placeholder || 'TBD'
  return m.team_b_name || m.team_b_placeholder || 'TBD'
}

function winnerSide(m: Match): 'a' | 'b' | null {
  if (!m.winner_id) return null
  if (m.team_a_id && m.winner_id === m.team_a_id) return 'a'
  if (m.team_b_id && m.winner_id === m.team_b_id) return 'b'
  return null
}

function groupKey(m: Match) {
  if (m.stage === 'GROUP' && m.round?.startsWith('GROUP_')) {
    return m.round.replace('GROUP_', '')
  }
  return m.round || ''
}

function roundName(m: Match) {
  if (m.stage === 'GROUP') return `Group ${groupKey(m)}`
  return knockoutRoundLabel(m.round, m.stage)
}

function isDone(m: Match) {
  return m.status === 'COMPLETED' || m.status === 'WALKOVER' || m.status === 'CANCELLED'
}

function matchSort(a: Match, b: Match) {
  const ta = a.scheduled_start ? new Date(a.scheduled_start).getTime() : Number.MAX_SAFE_INTEGER
  const tb = b.scheduled_start ? new Date(b.scheduled_start).getTime() : Number.MAX_SAFE_INTEGER
  if (ta !== tb) return ta - tb
  return (a.sort_order || 0) - (b.sort_order || 0)
}

type SheetSection = {
  id: string
  title: string
  matches: Match[]
}

export default function FixturesPage() {
  const { slug = '' } = useParams()
  const [params] = useSearchParams()
  const { user } = useAuth()
  const [pdfError, setPdfError] = useState('')
  const [toast, setToast] = useState('')
  const [view, setView] = useState<'time' | 'group'>('time')
  const [mineOnly, setMineOnly] = useState(false)
  const [query, setQuery] = useState('')
  const [scoreMatch, setScoreMatch] = useState<Match | null>(null)
  const inviteFromUrl = cleanInviteCode(params.get('code') || '')
  const inviteCode =
    inviteFromUrl.length >= 6 ? inviteFromUrl : getRememberedPrivateInvite(slug) || ''

  const { data: tournament, isLoading: tLoading, isError: tError } = useQuery({
    queryKey: ['tournament', slug, user?.id, inviteCode || ''],
    queryFn: async () =>
      (await tournamentApi.get(slug, { code: inviteCode || undefined })).data,
    enabled: !!slug,
  })

  const { data: matches = [], isLoading: mLoading } = useQuery({
    queryKey: ['matches', slug, inviteCode || '', 'fixtures-sheet'],
    queryFn: async () =>
      (await tournamentApi.matches(slug, { code: inviteCode || undefined })).data,
    enabled: !!slug && !!tournament,
    refetchInterval: tournament?.can_manage ? 12000 : tournament?.status === 'LIVE' ? 20000 : false,
  })

  usePageSeo({
    title: tournament ? `${tournament.name} fixtures` : 'Fixtures',
    description: tournament
      ? `Full fixture list for ${tournament.name} at ${tournament.venue}.`
      : 'Tournament fixtures',
    path: `/t/${slug}/fixtures`,
  })

  const isOps = !!user && !!tournament?.can_manage
  const scoringMode =
    (tournament?.scoring_mode || 'SIMPLE').toUpperCase() === 'BEST_OF_3' ? 'BEST_OF_3' : 'SIMPLE'

  const fixtureCount = matches.filter((m) => !isByeMatch(m)).length
  const hasMine = matches.some((m) => !!m.my_side)
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    return matches.filter((m) => {
      if (mineOnly && !m.my_side) return false
      if (!q) return true
      const court = courtLabel(m.court_name, m.court_number)
      return `${sideName(m, 'a')} ${sideName(m, 'b')} ${court} ${roundName(m)}`
        .toLowerCase()
        .includes(q)
    })
  }, [matches, mineOnly, query])

  const [nowMs, setNowMs] = useState(() => Date.now())
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 30_000)
    return () => window.clearInterval(id)
  }, [])
  const plan = useMemo(
    () => planCourts(matches, tournament?.match_duration_minutes ?? 20, nowMs),
    [matches, tournament?.match_duration_minutes, nowMs],
  )
  const statusText = (m: Match) => {
    if (m.status === 'WALKOVER') return 'Walkover'
    if (m.status === 'CANCELLED') return 'Cancelled'
    if (m.status === 'AWAITING_CONFIRM') return 'Score to confirm'
    if (isDone(m)) return 'Final'
    const slot = plan.byMatch.get(m.id)
    if (slot?.onCourt) return 'On now'
    if (slot && slot.lateMin >= 5) return `Likely ${formatTime(new Date(roundUpFive(slot.startMs)).toISOString())}`
    return ''
  }

  const timeSections = useMemo(() => {
    const byTime = new Map<string, Match[]>()
    for (const m of shown.filter((x) => !isDone(x)).sort(matchSort)) {
      const key = m.scheduled_start || ''
      byTime.set(key, [...(byTime.get(key) || []), m])
    }
    const out: SheetSection[] = Array.from(byTime.entries()).map(([start, list]) => ({
      id: `time-${start || 'none'}`,
      title: start ? formatTime(start) : 'No time yet',
      matches: list.sort((a, b) => (a.court_number || 99) - (b.court_number || 99)),
    }))
    const finished = shown.filter(isDone).sort((a, b) => matchSort(b, a))
    if (finished.length) out.push({ id: 'finished', title: 'Finished', matches: finished })
    return out
  }, [shown])

  const groupSections = useMemo(() => {
    const out: SheetSection[] = []
    const groups = new Map<string, Match[]>()
    const social = new Map<string, Match[]>()
    const championship: Match[] = []
    const plate: Match[] = []
    const other: Match[] = []

    for (const m of shown) {
      if (m.stage === 'GROUP') {
        const key = groupKey(m) || '?'
        const list = groups.get(key) || []
        list.push(m)
        groups.set(key, list)
      } else if (m.stage === 'SOCIAL') {
        const key = m.round || 'ROUND_1'
        const list = social.get(key) || []
        list.push(m)
        social.set(key, list)
      } else if (m.stage === 'KNOCKOUT') {
        championship.push(m)
      } else if (m.stage === 'PLATE') {
        plate.push(m)
      } else {
        other.push(m)
      }
    }

    const groupLetters = Array.from(groups.keys()).sort((a, b) => a.localeCompare(b))
    for (const letter of groupLetters) {
      out.push({
        id: `group-${letter}`,
        title: `Group ${letter}`,
        matches: (groups.get(letter) || []).slice().sort(matchSort),
      })
    }

    const byKnockoutRound = (list: Match[]) => {
      const map = new Map<string, Match[]>()
      for (const m of list) {
        const key = m.round || 'Match'
        const arr = map.get(key) || []
        arr.push(m)
        map.set(key, arr)
      }
      return Array.from(map.entries())
        .sort((a, b) => knockoutRoundOrder(a[0]) - knockoutRoundOrder(b[0]))
        .map(([round, ms]) => ({ round, matches: ms.slice().sort(matchSort) }))
    }

    const socialRounds = Array.from(social.keys()).sort((a, b) => {
      const na = Number((a.match(/(\d+)/) || [])[1] || 0)
      const nb = Number((b.match(/(\d+)/) || [])[1] || 0)
      return na - nb || a.localeCompare(b)
    })
    for (const round of socialRounds) {
      out.push({
        id: `social-${round}`,
        title: knockoutRoundLabel(round, 'SOCIAL'),
        matches: (social.get(round) || []).slice().sort(matchSort),
      })
    }

    for (const block of byKnockoutRound(championship)) {
      out.push({
        id: `champ-${block.round}`,
        title: knockoutRoundLabel(block.round, 'KNOCKOUT'),
        matches: block.matches,
      })
    }
    for (const block of byKnockoutRound(plate)) {
      out.push({
        id: `plate-${block.round}`,
        title: knockoutRoundLabel(block.round, 'PLATE'),
        matches: block.matches,
      })
    }
    if (other.length) {
      out.push({
        id: 'other',
        title: 'Other fixtures',
        matches: other.slice().sort(matchSort),
      })
    }
    return out
  }, [shown])
  const sections = view === 'time' ? timeSections : groupSections

  const livePath = inviteCode
    ? `/t/${slug}/live?code=${encodeURIComponent(inviteCode)}`
    : `/t/${slug}/live`
  const eventPath = inviteCode
    ? `/t/${slug}?code=${encodeURIComponent(inviteCode)}`
    : `/t/${slug}`
  const managePath = tournament ? `/manage?t=${encodeURIComponent(tournament.id)}` : '/manage'

  const groupMatchCount = useMemo(
    () => matches.filter((m) => m.stage === 'GROUP' || m.stage === 'SOCIAL').length,
    [matches],
  )

  const whenLabel = tournament
    ? `${formatDate(tournament.event_date, { weekday: 'short', day: 'numeric', month: 'short' })} · ${formatTime(tournament.start_time)}`
    : ''

  const onDownloadGroups = () => {
    if (!tournament) return
    setPdfError('')
    try {
      downloadGroupFixturesPdf({
        tournamentName: tournament.name,
        venue: tournament.venue,
        whenLabel,
        matches,
      })
    } catch (err) {
      setPdfError(err instanceof Error ? err.message : 'Couldn’t create the PDF.')
    }
  }

  const openMatch = (m: Match) => {
    if (!isOps) return
    setScoreMatch(m)
  }

  const showToast = (msg: string) => {
    setToast(msg)
    window.setTimeout(() => setToast(''), 2800)
  }

  if (tLoading || mLoading) {
    return (
      <div className="app-shell">
        <NavBar />
        <main className="page">
          <div className="skeleton" style={{ height: 28, width: '55%', marginBottom: 12 }} />
          <div className="skeleton" style={{ height: 220 }} />
        </main>
      </div>
    )
  }

  if (tError || !tournament) {
    return (
      <div className="app-shell">
        <NavBar />
        <main className="page empty-state">
          <h1 className="page-title">Fixtures</h1>
          <p className="page-sub">Couldn’t load this event.</p>
          <Link to="/tournaments" className="btn btn-primary">
            Browse tournaments
          </Link>
        </main>
      </div>
    )
  }

  return (
    <div className="app-shell fixtures-shell">
      <NavBar />
      {toast ? <div className="fixtures-toast">{toast}</div> : null}
      <main className="page fixtures-page">
        <BackButton fallbackTo={eventPath} />
        <header className="fixtures-head">
          <p className="fixtures-kicker">Fixtures</p>
          <h1 className="page-title">{tournament.name}</h1>
          <p className="page-sub page-sub-tight">
            {tournament.venue} ·{' '}
            {formatDate(tournament.event_date, { weekday: 'short', day: 'numeric', month: 'short' })}{' '}
            · {formatTime(tournament.start_time)}
          </p>
          <p className="fixtures-meta">
            {statusLabel(tournament.status)} · {fixtureCount} fixture
            {fixtureCount === 1 ? '' : 's'}
            {isOps ? ' · Tap a match to score' : ''}
          </p>
          <div className="fixtures-actions">
            {isOps ? (
              <Link to={managePath} className="btn btn-dark btn-sm">
                Manage
              </Link>
            ) : null}
            <Link to={livePath} className="btn btn-primary btn-sm">
              Live board
            </Link>
            <Link to={eventPath} className="btn btn-ghost btn-sm">
              Event
            </Link>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={onDownloadGroups}
              disabled={groupMatchCount === 0}
              title={
                groupMatchCount === 0
                  ? 'No group fixtures yet'
                  : 'Download group-stage fixtures as A4 PDF'
              }
            >
              Groups PDF
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => window.print()}>
              Print
            </button>
          </div>
          {pdfError ? <p className="form-error fixtures-pdf-error">{pdfError}</p> : null}
        </header>

        {matches.length === 0 ? (
          <div className="empty-state">
            <p>No fixtures yet. They appear here as soon as the draw is made.</p>
            <Link to={isOps ? managePath : eventPath} className="btn btn-primary">
              {isOps ? 'Open Control' : 'Back to event'}
            </Link>
          </div>
        ) : (
          <div className={`fixtures-sheet is-by-${view}`}>
            <div className="fixtures-filter">
              <div className="pe-seg" role="group" aria-label="Order fixtures">
                {(['time', 'group'] as const).map((v) => (
                  <button
                    key={v}
                    type="button"
                    className={`pe-seg-btn${view === v ? ' is-active' : ''}`}
                    aria-pressed={view === v}
                    onClick={() => setView(v)}
                  >
                    {v === 'time' ? 'By time' : 'By round'}
                  </button>
                ))}
              </div>
              {hasMine ? (
                <button
                  type="button"
                  className={`fixtures-mine${mineOnly ? ' is-active' : ''}`}
                  aria-pressed={mineOnly}
                  onClick={() => setMineOnly((v) => !v)}
                >
                  My matches
                </button>
              ) : null}
              <input
                className="form-input"
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Find a team or court"
                aria-label="Find a team or court"
              />
            </div>
            {sections.length === 0 ? (
              <p className="fixtures-none">No matches found. Try another name.</p>
            ) : null}
            {sections.map((section) => (
              <section key={section.id} className="fixtures-section" id={section.id}>
                <h2>{section.title}</h2>
                <div className="fixtures-table-wrap">
                  <table className="fixtures-table">
                    <thead>
                      <tr>
                        <th scope="col">Time</th>
                        <th scope="col">Court</th>
                        <th scope="col">Match</th>
                        <th scope="col">Status</th>
                        <th scope="col">Score</th>
                        {isOps ? <th scope="col">Action</th> : null}
                      </tr>
                    </thead>
                    <tbody>
                      {section.matches.map((m) => {
                        const done = isDone(m)
                        const scoreText = m.score ? formatMatchScore(m.score) : ''
                        const hasScore = !!(scoreText && scoreText !== '-')
                        const win = winnerSide(m)
                        const winnerName = win ? sideName(m, win) : null
                        const canTap = isOps
                        const actionLabel = !m.team_a_id || !m.team_b_id
                          ? 'Move'
                          : done
                            ? 'Edit'
                            : m.status === 'AWAITING_CONFIRM'
                              ? 'Confirm'
                              : 'Score'
                        return (
                          <tr
                            key={m.id}
                            className={[
                              done ? 'is-done' : '',
                              win ? 'has-winner' : '',
                              m.my_side ? 'is-mine' : '',
                              canTap ? 'is-interactive' : '',
                            ]
                              .filter(Boolean)
                              .join(' ')}
                            role={canTap ? 'button' : undefined}
                            tabIndex={canTap ? 0 : undefined}
                            onClick={canTap ? () => openMatch(m) : undefined}
                            onKeyDown={
                              canTap
                                ? (e) => {
                                    if (e.key === 'Enter' || e.key === ' ') {
                                      e.preventDefault()
                                      openMatch(m)
                                    }
                                  }
                                : undefined
                            }
                          >
                            <td className="fixtures-time">{formatTime(m.scheduled_start)}</td>
                            <td className="fixtures-court">
                              {courtLabel(m.court_name, m.court_number)}
                            </td>
                            <td className="fixtures-match">
                              {view === 'time' ? (
                                <span className="fixtures-round">{roundName(m)}</span>
                              ) : null}
                              <div className="fixtures-sides">
                                <span
                                  className={[
                                    'fixtures-side',
                                    win === 'a' ? 'is-winner' : '',
                                    win === 'b' ? 'is-loser' : '',
                                  ]
                                    .filter(Boolean)
                                    .join(' ')}
                                >
                                  {sideName(m, 'a')}
                                  {win === 'a' ? (
                                    <span className="fixtures-won-tag">Won</span>
                                  ) : null}
                                </span>
                                <span className="fixtures-vs">vs</span>
                                <span
                                  className={[
                                    'fixtures-side',
                                    win === 'b' ? 'is-winner' : '',
                                    win === 'a' ? 'is-loser' : '',
                                  ]
                                    .filter(Boolean)
                                    .join(' ')}
                                >
                                  {sideName(m, 'b')}
                                  {win === 'b' ? (
                                    <span className="fixtures-won-tag">Won</span>
                                  ) : null}
                                </span>
                              </div>
                            </td>
                            <td
                              className={`fixtures-status${
                                plan.byMatch.get(m.id)?.onCourt ? ' is-on' : ''
                              }`}
                            >
                              {statusText(m)}
                            </td>
                            <td
                              className="fixtures-score"
                              data-empty={hasScore || winnerName ? undefined : 'true'}
                            >
                              {hasScore ? <span className="fixtures-score-nums">{scoreText}</span> : null}
                              {winnerName ? (
                                <span className="fixtures-winner-line">{winnerName} won</span>
                              ) : hasScore ? null : (
                                '—'
                              )}
                            </td>
                            {isOps ? (
                              <td className="fixtures-action">
                                <span className="fixtures-action-chip">{actionLabel}</span>
                              </td>
                            ) : null}
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              </section>
            ))}
          </div>
        )}
      </main>

      {scoreMatch && isOps ? (
        <OrganiserScoreModal
          match={scoreMatch}
          pointsToWin={tournament.points_to_win}
          scoringMode={scoringMode}
          courtCount={tournament.number_of_courts || 8}
          eventDateIso={
            tournament.event_date
              ? String(tournament.event_date).slice(0, 10)
              : null
          }
          slug={slug}
          onClose={() => setScoreMatch(null)}
          onSaved={showToast}
        />
      ) : null}
    </div>
  )
}
