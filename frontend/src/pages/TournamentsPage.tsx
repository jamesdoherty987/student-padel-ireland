import { useEffect, useMemo, useState, useCallback, useRef } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import NavBar from '../components/NavBar'
import CreatePrivateEventModal from '../components/CreatePrivateEventModal'
import CreateTournamentModal from '../components/CreateTournamentModal'
import ReadyMadePicker from '../components/ReadyMadePicker'
import { HaveCodeButton } from '../components/JoinCodeModal'
import { useAuth } from '../context/AuthContext'
import { usePageSeo } from '../hooks/usePageSeo'
import { tournamentApi, type Match } from '../services/api'
import { looksLikeInviteCode, cleanInviteCode } from '../utils/inviteCode'
import {
  courtLabel,
  formatDate,
  formatPerPlayerFee,
  formatTime,
  isTournamentSoldOut,
  listingStatusLabel,
} from '../utils/format'
import './Tournament.css'

const FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'official', label: 'Official' },
  { id: 'mine', label: 'My events' },
  { id: 'open', label: 'Open to join' },
  { id: 'live', label: 'Live' },
  { id: 'upcoming', label: 'Upcoming' },
  { id: 'past', label: 'Past' },
] as const

type FilterId = (typeof FILTERS)[number]['id']

type HubEvent = {
  key: string
  name: string
  href: string
  liveHref: string
  manageHref: string
  status: string
  soldOut: boolean
  official: boolean
  entered: boolean
  owned: boolean
  line: string
  meta: string
  sortDate: string
}

function eventCta(e: HubEvent): { to: string; label: string } {
  if (e.status === 'LIVE' && e.entered) return { to: e.liveHref, label: 'Play' }
  if (e.status === 'LIVE' && e.owned) return { to: e.manageHref, label: 'Manage' }
  if (e.owned && (e.status === 'DRAFT' || e.status === 'REGISTRATION_OPEN' || e.status === 'REGISTRATION_CLOSED' || e.status === 'LIVE')) {
    return { to: e.manageHref, label: 'Manage' }
  }
  if (e.entered) return { to: e.href, label: e.status === 'LIVE' ? 'Play' : 'View' }
  return { to: e.href, label: 'View' }
}

function NextMatchLine({ m }: { m: Match }) {
  const names = [m.team_a_name || m.team_a_placeholder, m.team_b_name || m.team_b_placeholder]
  const other = m.my_side === 'A' ? names[1] : m.my_side === 'B' ? names[0] : null
  return (
    <p className="next-up-match">
      <strong>
        {formatTime(m.scheduled_start)} · {courtLabel(m.court_name, m.court_number)}
      </strong>
      <span>{other ? `vs ${other}` : names.filter(Boolean).join(' vs ')}</span>
    </p>
  )
}

function TourCard({ e }: { e: HubEvent }) {
  return (
    <Link to={e.href} className="tour-card-link">
      <article
        className={`tour-card tour-card--simple${e.entered ? ' tour-card--entered' : ''}${
          !e.official ? ' tour-card--private' : ''
        }`}
      >
        <h2>{e.name}</h2>
        <p className="tour-card-kind">
          {e.entered ? (
            <span className="tour-card-in">You’re in</span>
          ) : e.owned ? (
            <span className="tour-card-in">Hosting</span>
          ) : null}
          {e.entered || e.owned ? <span aria-hidden> · </span> : null}
          <span className={e.official ? undefined : 'tour-card-private-label'}>
            {e.official ? 'Official' : 'Private'}
          </span>
          <span aria-hidden> · </span>
          <span className={e.soldOut ? 'tour-card-sold-out' : undefined}>
            {listingStatusLabel(e.status, { soldOut: e.soldOut })}
          </span>
        </p>
        <p className="tour-card-line">{e.line}</p>
        <p className="tour-card-meta">{e.meta}</p>
      </article>
    </Link>
  )
}

export default function TournamentsPage() {
  usePageSeo({
    title: 'Play — Student Padel Ireland',
    description:
      'Join with a code, host a private event, or continue a live tournament on Student Padel Ireland.',
    path: '/tournaments',
  })
  const { user } = useAuth()
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const filterParam = searchParams.get('filter')
  const initialFilter: FilterId =
    filterParam && FILTERS.some((f) => f.id === filterParam) ? (filterParam as FilterId) : 'all'
  const [filter, setFilter] = useState<FilterId>(initialFilter)
  const [query, setQuery] = useState('')
  const [showCreate, setShowCreate] = useState(searchParams.get('create') === '1')
  const [startFrom, setStartFrom] = useState<string | null>(searchParams.get('format'))
  const [toast, setToast] = useState<string | null>(null)
  const toastTimer = useRef<number | null>(null)
  const openJoin = searchParams.get('join') === '1'
  const codeFromSearch = looksLikeInviteCode(query) ? cleanInviteCode(query) : ''

  const setFilterAndUrl = (next: FilterId) => {
    setFilter(next)
    const params = new URLSearchParams(searchParams)
    if (next === 'all') params.delete('filter')
    else params.set('filter', next)
    setSearchParams(params, { replace: true })
  }

  const showToast = useCallback((msg: string) => {
    setToast(msg)
    if (toastTimer.current) window.clearTimeout(toastTimer.current)
    toastTimer.current = window.setTimeout(() => setToast(null), 3200)
  }, [])

  useEffect(() => {
    return () => {
      if (toastTimer.current) window.clearTimeout(toastTimer.current)
    }
  }, [])

  useEffect(() => {
    const next: FilterId =
      filterParam && FILTERS.some((f) => f.id === filterParam) ? (filterParam as FilterId) : 'all'
    setFilter(next)
  }, [filterParam])

  const clearCreateParam = useCallback(() => {
    if (searchParams.get('create') !== '1') return
    const next = new URLSearchParams(searchParams)
    next.delete('create')
    next.delete('format')
    setSearchParams(next, { replace: true })
  }, [searchParams, setSearchParams])

  const isAdmin = user?.role === 'ADMIN'

  useEffect(() => {
    if (searchParams.get('create') !== '1') return
    if (!user) {
      const back = `/tournaments?${searchParams.toString()}`
      navigate(`/login?next=${encodeURIComponent(back)}`, { replace: true })
      return
    }
    setShowCreate(true)
  }, [searchParams, user, navigate])

  useEffect(() => {
    if (searchParams.get('filter') !== 'mine') return
    if (user) return
    const next = new URLSearchParams(searchParams)
    next.delete('filter')
    setSearchParams(next, { replace: true })
    setFilter('all')
  }, [user, searchParams, setSearchParams])

  const openCreate = (readyMadeId?: string) => {
    if (!user) {
      const back = `/tournaments?create=1${readyMadeId ? `&format=${readyMadeId}` : ''}`
      navigate(`/login?next=${encodeURIComponent(back)}`)
      return
    }
    setStartFrom(readyMadeId || null)
    setShowCreate(true)
  }

  const closeCreate = () => {
    setShowCreate(false)
    clearCreateParam()
  }

  const clearJoinParam = useCallback(() => {
    if (!openJoin) return
    const next = new URLSearchParams(searchParams)
    next.delete('join')
    setSearchParams(next, { replace: true })
  }, [openJoin, searchParams, setSearchParams])

  const { data: tournaments = [], isLoading, isError, refetch } = useQuery({
    queryKey: ['tournaments', user?.id || 'guest'],
    queryFn: async () => (await tournamentApi.list()).data,
  })

  const events = useMemo((): HubEvent[] => {
    const list = tournaments
      .filter((t) => {
        if (t.status !== 'DRAFT') return true
        return !!user && (t.organiser_id === user.id || !!t.can_manage)
      })
      .map((t) => {
        const soldOut =
          t.status === 'REGISTRATION_OPEN' &&
          isTournamentSoldOut(t.registered_teams, t.max_teams)
        return {
          key: t.id,
          name: t.name,
          href: `/t/${t.slug}`,
          liveHref: `/t/${t.slug}/live`,
          manageHref: `/manage?t=${t.id}`,
          status: t.status,
          soldOut,
          official: !!t.is_official,
          entered: !!t.viewer_entered,
          owned: !!user && (t.organiser_id === user.id || !!t.can_manage),
          line: `${t.location} · ${t.venue}`,
          meta: `${formatDate(t.event_date, { weekday: 'short', day: 'numeric', month: 'short' })} · ${formatPerPlayerFee(t.entry_fee_cents, t.currency, t.play_format)}`,
          sortDate: t.event_date,
        }
      })

    const statusRank = (status: string) => {
      if (status === 'LIVE') return 0
      if (status === 'REGISTRATION_OPEN') return 1
      if (status === 'REGISTRATION_CLOSED') return 2
      if (status === 'COMPLETED' || status === 'CANCELLED') return 4
      return 3
    }

    return list.sort((a, b) => {
      const ra = statusRank(a.status) - (a.entered ? 0.4 : 0)
      const rb = statusRank(b.status) - (b.entered ? 0.4 : 0)
      if (ra !== rb) return ra - rb
      return b.sortDate.localeCompare(a.sortDate)
    })
  }, [tournaments, user])

  const yourEvents = useMemo(
    () =>
      events.filter(
        (e) =>
          (e.entered || e.owned) &&
          e.status !== 'COMPLETED' &&
          e.status !== 'CANCELLED',
      ),
    [events],
  )

  const nextUp = useMemo(() => {
    if (!user || yourEvents.length === 0) return null
    const livePlaying = yourEvents.find((e) => e.status === 'LIVE' && e.entered)
    if (livePlaying) return livePlaying
    const liveHosting = yourEvents.find((e) => e.status === 'LIVE' && e.owned)
    if (liveHosting) return liveHosting
    const enteredUpcoming = yourEvents.find(
      (e) =>
        e.entered &&
        (e.status === 'REGISTRATION_OPEN' || e.status === 'REGISTRATION_CLOSED'),
    )
    if (enteredUpcoming) return enteredUpcoming
    return yourEvents[0] || null
  }, [user, yourEvents])

  const otherEvents = useMemo(() => yourEvents.filter((e) => e !== nextUp), [yourEvents, nextUp])

  // On the day, the hub answers "where do I play next?" without opening the event.
  const playingSlug =
    nextUp?.status === 'LIVE' && nextUp.entered ? nextUp.href.replace('/t/', '') : ''
  const { data: liveView } = useQuery({
    queryKey: ['player-view', playingSlug, user?.id, 'hub'],
    queryFn: async () => (await tournamentApi.playerView(playingSlug)).data,
    enabled: !!playingSlug,
    refetchInterval: 20000,
  })
  const nextMatch = (liveView?.next_match || null) as Match | null

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (looksLikeInviteCode(query)) return []
    return events.filter((e) => {
      if (filter === 'official' && !e.official) return false
      if (filter === 'mine' && !e.owned && !e.entered) return false
      if (filter === 'open' && (e.status !== 'REGISTRATION_OPEN' || e.soldOut)) return false
      if (filter === 'live' && e.status !== 'LIVE') return false
      if (filter === 'upcoming' && e.status !== 'REGISTRATION_OPEN' && e.status !== 'REGISTRATION_CLOSED') {
        return false
      }
      if (filter === 'past' && e.status !== 'COMPLETED' && e.status !== 'CANCELLED') return false
      // Your own events have their list above, and finished ones have the Past filter
      if (filter === 'all' && !q) {
        if (e.status === 'COMPLETED' || e.status === 'CANCELLED') return false
        return !(user && (e.entered || e.owned))
      }
      if (!q) return true
      return `${e.name} ${e.line} ${e.meta}`.toLowerCase().includes(q)
    })
  }, [events, filter, query, user])

  const emptyMessage = (() => {
    if (events.length === 0) {
      return user
        ? 'No events yet. Host one, or join with a code.'
        : 'No events listed yet. Log in or check back soon.'
    }
    if (codeFromSearch) return 'That looks like an invite code - tap below to join.'
    if (query.trim()) return 'No events match that search.'
    if (filter === 'official') return 'No official tournaments match.'
    if (filter === 'mine') {
      return user ? 'You’re not in or hosting any events yet.' : 'Log in to see your events.'
    }
    if (filter === 'open') return 'No events open to join right now.'
    if (filter === 'live') return 'No live events right now.'
    if (filter === 'upcoming') return 'No upcoming events right now.'
    if (filter === 'past') return 'No past events yet.'
    return 'Nothing else is open right now.'
  })()

  const visibleFilters = FILTERS.filter((f) => f.id !== 'mine' || !!user)
  const nextCta = nextUp ? eventCta(nextUp) : null

  return (
    <div className="app-shell">
      <NavBar />
      <main className="page">
        {toast && (
          <div className="org-toast" role="status">
            {toast}
          </div>
        )}
        <div className="page-header-row page-header-row--inline">
          <h1 className="page-title">Play</h1>
        </div>
        <p className="page-sub page-sub-tight">Join with a code, host an event, or continue playing</p>

        <div className="play-hub">
          {user && nextUp && nextCta && !isLoading && (
            <section className="play-next-up" aria-label="Next up">
              <p className="play-hub-label">Next up</p>
              <div className="next-up-card">
                <div className="next-up-card-body">
                  <h2>{nextUp.name}</h2>
                  {playingSlug && nextMatch ? <NextMatchLine m={nextMatch} /> : null}
                  <p className="tour-card-kind">
                    {nextUp.entered ? (
                      <span className="tour-card-in">You’re in</span>
                    ) : (
                      <span className="tour-card-in">Hosting</span>
                    )}
                    <span aria-hidden> · </span>
                    <span>{listingStatusLabel(nextUp.status, { soldOut: nextUp.soldOut })}</span>
                  </p>
                  <p className="tour-card-line">{nextUp.line}</p>
                  <p className="tour-card-meta">{nextUp.meta}</p>
                </div>
                <div className="next-up-card-actions">
                  <Link to={nextCta.to} className="btn btn-primary btn-sm">
                    {nextCta.label === 'Play' ? 'Continue playing' : nextCta.label}
                  </Link>
                  {nextCta.to !== nextUp.href && (
                    <Link to={nextUp.href} className="btn btn-ghost btn-sm">
                      Details
                    </Link>
                  )}
                </div>
              </div>
            </section>
          )}

          <section className="play-actions" aria-label="Join or host">
            <HaveCodeButton
              className="btn btn-primary play-action-btn"
              autoOpen={openJoin}
              onAutoOpened={clearJoinParam}
              initialCode={codeFromSearch}
            >
              Have a code?
            </HaveCodeButton>
            <button type="button" className="btn btn-ghost play-action-btn" onClick={() => openCreate()}>
              <i className="fas fa-plus" aria-hidden />
              {isAdmin ? 'New tournament' : 'Host an event'}
            </button>
          </section>

          {user && otherEvents.length > 0 && !isLoading && (
            <section className="play-your-events" aria-label="Your events">
              <div className="section-head">
                <h2>Your other events</h2>
              </div>
              <div className="tour-list tour-list--compact">
                {otherEvents.slice(0, 6).map((e) => {
                  const cta = eventCta(e)
                  return (
                    <div key={e.key} className="play-event-row">
                      <Link to={e.href} className="play-event-row-main">
                        <strong>{e.name}</strong>
                        <span className="muted-note">
                          {e.entered && e.owned
                            ? 'Playing · Hosting'
                            : e.entered
                              ? 'Playing'
                              : 'Hosting'}
                          {' · '}
                          {listingStatusLabel(e.status, { soldOut: e.soldOut })}
                        </span>
                      </Link>
                      <Link to={cta.to} className="btn btn-ghost btn-sm">
                        {cta.label}
                      </Link>
                    </div>
                  )
                })}
              </div>
            </section>
          )}

          <section className="play-ready-made" aria-label="Ready-made events">
            <div className="section-head">
              <h2>Run a ready-made event</h2>
            </div>
            <ReadyMadePicker onPick={(event) => openCreate(event.id)} />
          </section>
        </div>

        <section className="play-browse" aria-label="Browse events">
          <div className="section-head">
            <h2>Find an event</h2>
          </div>

          <div className="tour-toolbar">
            <div className="tour-toolbar-row tour-toolbar-inline">
              <select
                className="form-select tour-filter-select"
                value={filter}
                onChange={(e) => setFilterAndUrl(e.target.value as FilterId)}
                aria-label="Filter events"
              >
                {visibleFilters.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.label}
                  </option>
                ))}
              </select>
              <input
                className="form-input tour-search-compact"
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search"
                aria-label="Search events"
              />
            </div>
          </div>

          {isLoading && (
            <div className="tour-list">
              {[1, 2, 3].map((i) => (
                <div key={i} className="skeleton" style={{ height: 88, borderRadius: 12 }} />
              ))}
            </div>
          )}
          {isError && (
            <div className="empty-state">
              <p>Could not load events. Please try again.</p>
              <div className="header-actions">
                <button type="button" className="btn btn-ghost" onClick={() => void refetch()}>
                  Retry
                </button>
              </div>
            </div>
          )}
          {!isLoading && !isError && filtered.length > 0 && (
            <div className="tour-list">
              {filtered.map((e) => (
                <TourCard key={e.key} e={e} />
              ))}
            </div>
          )}
          {!isLoading && !isError && filtered.length === 0 && (
            <div className="empty-state">
              <p>{emptyMessage}</p>
              {codeFromSearch && (
                <div className="header-actions">
                  <HaveCodeButton className="btn btn-primary btn-sm" initialCode={codeFromSearch}>
                    Join with this code
                  </HaveCodeButton>
                </div>
              )}
              {events.length > 0 && !codeFromSearch && (filter !== 'all' || !!query.trim()) && (
                <div className="header-actions">
                  <button
                    type="button"
                    className="btn btn-ghost"
                    onClick={() => {
                      setFilterAndUrl('all')
                      setQuery('')
                    }}
                  >
                    Clear filters
                  </button>
                </div>
              )}
              {events.length === 0 && !codeFromSearch && (
                <div className="header-actions header-actions--tour">
                  <HaveCodeButton className="btn btn-primary btn-sm">Have a code?</HaveCodeButton>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => openCreate()}>
                    <i className="fas fa-plus" aria-hidden />
                    {isAdmin ? 'New tournament' : 'Host an event'}
                  </button>
                </div>
              )}
              {filter === 'mine' && events.length > 0 && !codeFromSearch && (
                <div className="header-actions">
                  <button type="button" className="btn btn-primary btn-sm" onClick={() => openCreate()}>
                    <i className="fas fa-plus" aria-hidden />
                    {isAdmin ? 'New tournament' : 'Host an event'}
                  </button>
                </div>
              )}
            </div>
          )}
        </section>
      </main>

      {showCreate && user && isAdmin && (
        <CreateTournamentModal
          startFrom={startFrom}
          onClose={closeCreate}
          onToast={showToast}
          onCreated={(msg, id) => {
            showToast(msg)
            closeCreate()
            if (id) navigate(`/manage?t=${id}`)
          }}
        />
      )}
      {showCreate && user && !isAdmin && (
        <CreatePrivateEventModal
          startFrom={startFrom}
          onClose={closeCreate}
          onCreated={(msg, id) => {
            showToast(msg)
            closeCreate()
            if (id) navigate(`/manage?t=${id}`)
          }}
        />
      )}
    </div>
  )
}
