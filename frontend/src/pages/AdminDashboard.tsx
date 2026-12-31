import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { confirmDialog } from '../components/ConfirmDialog'
import CreateTournamentModal from '../components/CreateTournamentModal'
import EditTournamentModal from '../components/EditTournamentModal'
import ModalShell from '../components/ModalShell'
import NavBar from '../components/NavBar'
import { useAuth } from '../context/AuthContext'
import { groupEvents, nextStep } from '../utils/eventGroups'
import { publicPathUrl, publicWebOrigin } from '../native/platform'
import {
  adminApi,
  apiErrorMessage,
  platformApi,
  tournamentApi,
  type AdminTournamentEntries,
  type AdminUser,
  type AdminUserDetail,
  type ManageDashRow,
  type Tournament,
} from '../services/api'
import {
  formatDate,
  formatDateTime,
  formatMoney,
  statusBadgeClass,
  statusLabel,
} from '../utils/format'
import './ManageEvent.css'
import './Admin.css'

type AdminTab = 'tournaments' | 'accounts'

async function copyText(text: string) {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text)
    return
  }
  const el = document.createElement('textarea')
  el.value = text
  el.setAttribute('readonly', '')
  el.style.position = 'fixed'
  el.style.left = '-9999px'
  document.body.appendChild(el)
  el.select()
  document.execCommand('copy')
  document.body.removeChild(el)
}

export default function AdminDashboard() {
  const { user, loading: authLoading } = useAuth()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const isAdmin = user?.role === 'ADMIN'
  const [tab, setTab] = useState<AdminTab>('tournaments')
  const [scope, setScope] = useState<'official' | 'private'>('official')
  const [query, setQuery] = useState('')
  const [showCreate, setShowCreate] = useState(false)
  const [toast, setToast] = useState<string | null>(null)
  const [editing, setEditing] = useState<Tournament | null>(null)
  const [editingFixturesExist, setEditingFixturesExist] = useState(false)
  const [entriesFor, setEntriesFor] = useState<Tournament | null>(null)
  const toastTimer = useRef<number | null>(null)

  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ['manage-dashboard'],
    queryFn: async () => (await platformApi.manageDashboard()).data,
    enabled: isAdmin,
  })

  const allRows: ManageDashRow[] = data?.tournaments || []
  const privateCount = allRows.filter((r) => !r.tournament.is_official).length
  const scoped = useMemo(
    () => allRows.filter((r) => (r.tournament.is_official !== false) === (scope === 'official')),
    [allRows, scope],
  )
  const groups = useMemo(() => {
    const q = query.trim().toLowerCase()
    return groupEvents(
      q
        ? scoped.filter(({ tournament: t }) =>
            `${t.name} ${t.venue} ${t.location}`.toLowerCase().includes(q),
          )
        : scoped,
    )
  }, [scoped, query])
  const found = groups.live.length + groups.upcoming.length + groups.past.length
  const revenue = scoped.reduce((sum, r) => sum + (r.revenue_cents || 0), 0)

  useEffect(() => {
    return () => {
      if (toastTimer.current) window.clearTimeout(toastTimer.current)
    }
  }, [])

  useEffect(() => {
    const open = showCreate || !!editing || !!entriesFor
    document.body.classList.toggle('modal-open', open)
    return () => document.body.classList.remove('modal-open')
  }, [showCreate, editing, entriesFor])

  const showToast = (msg: string) => {
    setToast(msg)
    if (toastTimer.current) window.clearTimeout(toastTimer.current)
    toastTimer.current = window.setTimeout(() => setToast(null), 3000)
  }

  const statusMut = useMutation({
    mutationFn: ({ id, status }: { id: string; status: string }) => tournamentApi.update(id, { status }),
    onSuccess: (_, vars) => {
      qc.invalidateQueries({ queryKey: ['manage-dashboard'] })
      qc.invalidateQueries({ queryKey: ['tournaments'] })
      showToast(`Status → ${statusLabel(vars.status)}`)
    },
    onError: (e: unknown) => showToast(apiErrorMessage(e, 'Could not update status')),
  })

  const deleteMut = useMutation({
    mutationFn: (id: string) => tournamentApi.delete(id),
    onSuccess: (res, id) => {
      qc.setQueryData(['manage-dashboard'], (old: unknown) => {
        const data = old as { tournaments?: Array<{ tournament: { id: string } }> } | undefined
        if (!data?.tournaments) return old
        return {
          ...data,
          tournaments: data.tournaments.filter((row) => row.tournament.id !== id),
        }
      })
      qc.invalidateQueries({ queryKey: ['manage-dashboard'] })
      qc.invalidateQueries({ queryKey: ['tournaments'] })
      showToast(`Deleted "${res.data.deleted}"`)
    },
    onError: (e: unknown) => showToast(apiErrorMessage(e, 'Could not delete tournament')),
  })

  const pendingStatusId = statusMut.isPending ? statusMut.variables?.id : null
  const pendingDeleteId = deleteMut.isPending ? deleteMut.variables : null

  if (authLoading || (isLoading && isAdmin && tab === 'tournaments')) {
    return (
      <div className="app-shell">
        <NavBar />
        <main className="page">
          <div className="skeleton" style={{ height: 28, width: '40%', marginBottom: 16 }} />
          <div className="skeleton" style={{ height: 88, marginBottom: 12 }} />
          <div className="skeleton" style={{ height: 140 }} />
        </main>
      </div>
    )
  }

  const renderCard = (row: ManageDashRow) => (
    <AdminTournamentCard
      key={row.tournament.id}
      row={row}
      busy={pendingStatusId === row.tournament.id || pendingDeleteId === row.tournament.id}
      onOpenRegistration={() =>
        statusMut.mutate({ id: row.tournament.id, status: 'REGISTRATION_OPEN' })
      }
      onEdit={() => {
        setEditing(row.tournament)
        setEditingFixturesExist(!!row.has_fixtures)
      }}
      onEntries={() => setEntriesFor(row.tournament)}
      onDelete={() => {
        void confirmDialog({
          title: 'Delete tournament?',
          message: `Permanently delete "${row.tournament.name}"? This removes teams, matches, and scores.`,
          confirmLabel: 'Delete',
          danger: true,
        }).then((ok) => {
          if (ok) deleteMut.mutate(row.tournament.id)
        })
      }}
      onCopied={(msg) => showToast(msg)}
    />
  )

  return (
    <div className="app-shell">
      <NavBar />
      {toast && (
        <div className="org-toast" role="status">
          {toast}
        </div>
      )}
      <main className="page admin-page">
        <div className="page-header-row">
          <div>
            <h1 className="page-title">Admin</h1>
          </div>
          {tab === 'tournaments' && (
            <div className="header-actions">
              <button type="button" className="btn btn-primary" onClick={() => setShowCreate(true)}>
                New tournament
              </button>
            </div>
          )}
        </div>

        <div className="admin-tabs" role="tablist" aria-label="Admin sections">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'tournaments'}
            className={`admin-tab${tab === 'tournaments' ? ' is-active' : ''}`}
            onClick={() => setTab('tournaments')}
          >
            Events
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'accounts'}
            className={`admin-tab${tab === 'accounts' ? ' is-active' : ''}`}
            onClick={() => setTab('accounts')}
          >
            People
          </button>
        </div>

        {tab === 'tournaments' && (
          <>
            {allRows.length > 0 && (
              <div className="admin-toolbar">
                {privateCount > 0 && (
                  <div className="section-tabs admin-scope" role="group" aria-label="Which events">
                    {(
                      [
                        ['official', `Official ${allRows.length - privateCount}`],
                        ['private', `Private ${privateCount}`],
                      ] as const
                    ).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        aria-pressed={scope === id}
                        className={`section-tab${scope === id ? ' is-active' : ''}`}
                        onClick={() => setScope(id)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                )}
                {scoped.length > 5 && (
                  <input
                    type="search"
                    className="form-input admin-search"
                    placeholder="Find an event"
                    aria-label="Find an event"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                  />
                )}
                {revenue > 0 && (
                  <p className="admin-revenue">
                    <strong>{formatMoney(revenue)}</strong> in entry fees
                  </p>
                )}
              </div>
            )}

            {isError && (
              <div className="empty-state">
                <p>Could not load tournaments.</p>
                <button type="button" className="btn btn-ghost" style={{ marginTop: 12 }} onClick={() => refetch()}>
                  Retry
                </button>
              </div>
            )}

            {!isError && found === 0 && (
              <div className="empty-state">
                <p>
                  {query.trim()
                    ? 'No event matches that search.'
                    : scope === 'private'
                      ? 'No private events.'
                      : 'No official tournaments yet.'}
                </p>
                {!query.trim() && scope === 'official' ? (
                  <button
                    type="button"
                    className="btn btn-primary"
                    style={{ marginTop: 12 }}
                    onClick={() => setShowCreate(true)}
                  >
                    Create the first one
                  </button>
                ) : null}
              </div>
            )}

            {!isError && groups.live.length > 0 && (
              <section className="admin-group">
                <h2>On now</h2>
                <ul className="admin-list">{groups.live.map(renderCard)}</ul>
              </section>
            )}
            {!isError && groups.upcoming.length > 0 && (
              <section className="admin-group">
                <h2>Coming up</h2>
                <ul className="admin-list">{groups.upcoming.map(renderCard)}</ul>
              </section>
            )}
            {!isError && groups.past.length > 0 && (
              <details
                className="admin-group admin-past"
                open={!!query.trim() || found === groups.past.length || undefined}
              >
                <summary>
                  <h2>Past events</h2>
                  <span>{groups.past.length}</span>
                </summary>
                <ul className="admin-list">{groups.past.map(renderCard)}</ul>
              </details>
            )}
          </>
        )}

        {tab === 'accounts' && <AdminAccountsPanel onToast={showToast} />}
      </main>

      {showCreate && (
        <CreateTournamentModal
          onClose={() => setShowCreate(false)}
          onToast={showToast}
          onCreated={(msg, id) => {
            showToast(msg)
            if (id) navigate(`/manage?t=${id}`)
          }}
        />
      )}

      {editing && (
        <EditTournamentModal
          tournament={editing}
          fixturesExist={editingFixturesExist}
          onClose={() => {
            setEditing(null)
            setEditingFixturesExist(false)
          }}
          onSaved={(msg) => showToast(msg)}
        />
      )}

      {entriesFor && (
        <AdminEntriesModal
          tournament={entriesFor}
          onClose={() => setEntriesFor(null)}
          onToast={showToast}
        />
      )}
    </div>
  )
}

function AdminTournamentCard({
  row,
  busy,
  onOpenRegistration,
  onEdit,
  onEntries,
  onDelete,
  onCopied,
}: {
  row: ManageDashRow
  busy: boolean
  onOpenRegistration: () => void
  onEdit: () => void
  onEntries: () => void
  onDelete: () => void
  onCopied: (msg: string) => void
}) {
  const t = row.tournament
  const [moreOpen, setMoreOpen] = useState(false)
  const origin = publicWebOrigin()
  const publicUrl = `${origin}/t/${t.slug}`
  const joinUrl = t.invite_code
    ? publicPathUrl(`/join/${t.invite_code}`)
    : `${origin}/t/${t.slug}/join`

  const handleCopy = async (url: string, msg: string) => {
    try {
      await copyText(url)
      onCopied(msg)
    } catch {
      onCopied('Could not copy. Copy the link from the address bar.')
    }
  }

  const step = nextStep(row)
  const manage = `/manage?t=${t.id}`
  const total = row.total_matches || 0
  const over = t.status === 'COMPLETED' || t.status === 'CANCELLED'
  // Signup is what fills up before the draw; after it, matches are
  const progress =
    total > 0
      ? { text: `${row.completed_matches} of ${total} matches played`, at: row.completed_matches / total }
      : {
          text: `${row.paid_registrations} of ${t.max_teams} ${t.play_format === 'SINGLES' ? 'players' : 'teams'} in`,
          at: t.max_teams ? row.paid_registrations / t.max_teams : 0,
        }

  return (
    <li className={`admin-card${step.urgent ? ' is-urgent' : ''}`}>
      <Link to={manage} className="admin-card-main">
        <div className="admin-card-top">
          <h3>{t.name}</h3>
          <span className={`badge ${statusBadgeClass(t.status)}`}>{statusLabel(t.status)}</span>
        </div>
        <p>
          {formatDate(t.event_date, { weekday: 'short', day: 'numeric', month: 'short' })}
          {t.start_time ? ` · ${t.start_time.slice(0, 5)}` : ''} · {t.venue}
        </p>
        <p className="admin-progress-text">
          {progress.text}
          {row.revenue_cents > 0 ? ` · ${formatMoney(row.revenue_cents, t.currency)}` : ''}
        </p>
        {over ? null : (
          <span className="admin-progress" aria-hidden>
            <span style={{ width: `${Math.min(100, Math.round(progress.at * 100))}%` }} />
          </span>
        )}
      </Link>

      <div className="admin-actions">
        {step.action === 'open-signup' ? (
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={busy}
            onClick={onOpenRegistration}
          >
            {busy ? 'Opening…' : step.label}
          </button>
        ) : (
          <Link
            to={manage}
            className={`btn btn-sm ${step.urgent || t.status === 'LIVE' ? 'btn-primary' : 'btn-ghost'}`}
          >
            {step.label}
          </Link>
        )}
        {t.status === 'REGISTRATION_OPEN' ? (
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => handleCopy(joinUrl, 'Join link copied')}
          >
            Copy join link
          </button>
        ) : null}
        <button
          type="button"
          className="btn btn-ghost btn-sm admin-more"
          aria-expanded={moreOpen}
          onClick={() => setMoreOpen((v) => !v)}
        >
          {moreOpen ? 'Less' : 'More'}
        </button>
      </div>

      {moreOpen && (
        <div className="admin-actions admin-actions-more">
          <button type="button" className="btn btn-ghost btn-sm" onClick={onEdit}>
            Edit details
          </button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onEntries}>
            Entries
          </button>
          <Link to={`/t/${t.slug}`} className="btn btn-ghost btn-sm">
            Event page
          </Link>
          {t.viewer_entered ? (
            <Link to={`/t/${t.slug}/live`} className="btn btn-ghost btn-sm">
              My match
            </Link>
          ) : null}
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => handleCopy(publicUrl, 'Public link copied')}
          >
            Copy event link
          </button>
          <button type="button" className="btn btn-danger btn-sm" disabled={busy} onClick={onDelete}>
            Delete
          </button>
        </div>
      )}
    </li>
  )
}

type EntriesPaymentFilter = 'all' | 'paid' | 'owing' | 'other'
type EntriesCheckInFilter = 'all' | 'in' | 'out'
type EntriesSort = 'newest' | 'oldest' | 'name'

function adminPaymentBucket(team: {
  payment_status?: string | null
  payment_via?: string | null
}): EntriesPaymentFilter {
  if (team.payment_status === 'PENDING' || team.payment_status === 'FAILED') return 'owing'
  if (team.payment_status === 'PAID' && team.payment_via === 'pay_on_arrival') return 'owing'
  if (team.payment_status === 'PAID') return 'paid'
  return 'other'
}

function AdminEntriesModal({
  tournament,
  onClose,
  onToast,
}: {
  tournament: Tournament
  onClose: () => void
  onToast: (msg: string) => void
}) {
  const qc = useQueryClient()
  const [includeWithdrawn, setIncludeWithdrawn] = useState(false)
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ['admin-tournament-entries', tournament.id, includeWithdrawn],
    queryFn: async () => (await adminApi.tournamentEntries(tournament.id, includeWithdrawn)).data,
  })

  const removeMut = useMutation({
    mutationFn: (userId: string) => adminApi.removePlayerFromTournament(tournament.id, userId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['admin-tournament-entries', tournament.id] })
      qc.invalidateQueries({ queryKey: ['manage-dashboard'] })
      qc.invalidateQueries({ queryKey: ['admin-users'] })
      onToast('Player removed from tournament')
    },
    onError: (e: unknown) => onToast(apiErrorMessage(e, 'Could not remove player')),
  })

  return (
    <ModalShell
      title={`Entries · ${tournament.name}`}
      titleId="admin-entries-title"
      subtitle="Remove a team by withdrawing any player on it."
      onClose={onClose}
      wide
      className="admin-modal"
    >
      {isLoading && <div className="skeleton" style={{ height: 120 }} />}
      {isError && (
        <div className="empty-state">
          <p>Could not load entries.</p>
          <button type="button" className="btn btn-ghost" onClick={() => refetch()}>
            Retry
          </button>
        </div>
      )}
      {data && (
        <AdminEntriesList
          data={data}
          includeWithdrawn={includeWithdrawn}
          onIncludeWithdrawnChange={setIncludeWithdrawn}
          busyUserId={removeMut.isPending ? removeMut.variables : null}
          onRemove={(userId, name) => {
            void confirmDialog({
              title: 'Remove from tournament?',
              message: `Withdraw ${name}'s team from "${tournament.name}"?`,
              confirmLabel: 'Remove',
              danger: true,
            }).then((ok) => {
              if (ok) removeMut.mutate(userId)
            })
          }}
        />
      )}
    </ModalShell>
  )
}

function AdminEntriesList({
  data,
  includeWithdrawn,
  onIncludeWithdrawnChange,
  busyUserId,
  onRemove,
}: {
  data: AdminTournamentEntries
  includeWithdrawn: boolean
  onIncludeWithdrawnChange: (v: boolean) => void
  busyUserId: string | null
  onRemove: (userId: string, name: string) => void
}) {
  const [q, setQ] = useState('')
  const [paymentFilter, setPaymentFilter] = useState<EntriesPaymentFilter>('all')
  const [checkInFilter, setCheckInFilter] = useState<EntriesCheckInFilter>('all')
  const [sort, setSort] = useState<EntriesSort>('newest')

  const counts = useMemo(() => {
    let paid = 0
    let owing = 0
    let other = 0
    let checkedIn = 0
    let notCheckedIn = 0
    for (const team of data.teams) {
      const bucket = adminPaymentBucket(team)
      if (bucket === 'paid') paid += 1
      else if (bucket === 'owing') owing += 1
      else other += 1
      if (team.checked_in) checkedIn += 1
      else notCheckedIn += 1
    }
    return { paid, owing, other, checkedIn, notCheckedIn, total: data.teams.length }
  }, [data.teams])

  const filteredTeams = useMemo(() => {
    const needle = q.trim().toLowerCase()
    const list = data.teams.filter((team) => {
      if (paymentFilter !== 'all' && adminPaymentBucket(team) !== paymentFilter) return false
      if (checkInFilter === 'in' && !team.checked_in) return false
      if (checkInFilter === 'out' && team.checked_in) return false
      if (!needle) return true
      const hay = [
        team.team_name,
        team.payment_status || '',
        ...team.players.map((p) => p.full_name),
        ...team.players.map((p) => p.email),
      ]
        .join(' ')
        .toLowerCase()
      return hay.includes(needle)
    })

    list.sort((a, b) => {
      if (sort === 'name') return a.team_name.localeCompare(b.team_name)
      const aTs = a.created_at ? new Date(a.created_at).getTime() : 0
      const bTs = b.created_at ? new Date(b.created_at).getTime() : 0
      if (sort === 'oldest') return aTs - bTs || a.team_name.localeCompare(b.team_name)
      return bTs - aTs || a.team_name.localeCompare(b.team_name)
    })
    return list
  }, [data.teams, q, paymentFilter, checkInFilter, sort])

  if (data.teams.length === 0) {
    return (
      <div className="empty-state">
        <p>{includeWithdrawn ? 'No entries found.' : 'No active entries.'}</p>
      </div>
    )
  }

  return (
    <div className="admin-entries">
      <div className="admin-entries-filters">
        <input
          type="search"
          className="admin-entries-search"
          placeholder="Search team, player, or email"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          aria-label="Search entries"
        />
        <div className="admin-entries-filter-row" role="group" aria-label="Payment filter">
          <button
            type="button"
            className={`btn btn-sm ${paymentFilter === 'all' ? 'btn-dark' : 'btn-ghost'}`}
            onClick={() => setPaymentFilter('all')}
          >
            All ({counts.total})
          </button>
          <button
            type="button"
            className={`btn btn-sm ${paymentFilter === 'paid' ? 'btn-dark' : 'btn-ghost'}`}
            onClick={() => setPaymentFilter('paid')}
          >
            Paid ({counts.paid})
          </button>
          <button
            type="button"
            className={`btn btn-sm ${paymentFilter === 'owing' ? 'btn-dark' : 'btn-ghost'}`}
            onClick={() => setPaymentFilter('owing')}
          >
            Not paid ({counts.owing})
          </button>
          {counts.other > 0 && (
            <button
              type="button"
              className={`btn btn-sm ${paymentFilter === 'other' ? 'btn-dark' : 'btn-ghost'}`}
              onClick={() => setPaymentFilter('other')}
            >
              Other ({counts.other})
            </button>
          )}
        </div>
        <div className="admin-entries-filter-row" role="group" aria-label="Check-in filter">
          <button
            type="button"
            className={`btn btn-sm ${checkInFilter === 'all' ? 'btn-dark' : 'btn-ghost'}`}
            onClick={() => setCheckInFilter('all')}
          >
            Any check-in
          </button>
          <button
            type="button"
            className={`btn btn-sm ${checkInFilter === 'in' ? 'btn-dark' : 'btn-ghost'}`}
            onClick={() => setCheckInFilter('in')}
          >
            Checked in ({counts.checkedIn})
          </button>
          <button
            type="button"
            className={`btn btn-sm ${checkInFilter === 'out' ? 'btn-dark' : 'btn-ghost'}`}
            onClick={() => setCheckInFilter('out')}
          >
            Not checked in ({counts.notCheckedIn})
          </button>
        </div>
        <div className="admin-entries-meta-row">
          <label className="admin-check">
            <input
              type="checkbox"
              checked={includeWithdrawn}
              onChange={(e) => onIncludeWithdrawnChange(e.target.checked)}
            />
            Show withdrawn
          </label>
          <label className="admin-entries-sort">
            Sort
            <select value={sort} onChange={(e) => setSort(e.target.value as EntriesSort)}>
              <option value="newest">Newest signup</option>
              <option value="oldest">Oldest signup</option>
              <option value="name">Team name</option>
            </select>
          </label>
        </div>
      </div>

      {filteredTeams.length === 0 ? (
        <div className="empty-state">
          <p>No teams match these filters.</p>
        </div>
      ) : (
        <ul className="admin-entries-list">
          {filteredTeams.map((team) => {
            const signedUp = formatDateTime(team.created_at)
            return (
              <li key={team.team_id} className="admin-entry-row">
                <div>
                  <div className="admin-entry-title-row">
                    <strong>{team.team_name}</strong>
                    {signedUp && <span className="admin-entry-signed-up">{signedUp}</span>}
                  </div>
                  <p>
                    {team.players.map((p) => p.full_name).join(' · ')}
                    {team.payment_status ? ` · ${team.payment_status}` : ''}
                    {team.checked_in ? ' · checked in' : ''}
                    {team.withdrawn ? ' · withdrawn' : ''}
                  </p>
                  <p className="admin-entry-emails">
                    {team.players.map((p) => p.email).join(' · ')}
                  </p>
                </div>
                <button
                  type="button"
                  className="btn btn-danger btn-sm"
                  disabled={team.withdrawn || removeBusy(busyUserId, team.players)}
                  onClick={() => {
                    const first = team.players[0]
                    if (first) onRemove(first.user_id, first.full_name)
                  }}
                >
                  Remove
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

function removeBusy(
  busyUserId: string | null,
  players: Array<{ user_id: string }>,
): boolean {
  if (!busyUserId) return false
  return players.some((p) => p.user_id === busyUserId)
}

function AdminAccountsPanel({ onToast }: { onToast: (msg: string) => void }) {
  const { user } = useAuth()
  const qc = useQueryClient()
  const [q, setQ] = useState('')
  const [debouncedQ, setDebouncedQ] = useState('')
  const [selectedId, setSelectedId] = useState<string | null>(null)

  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedQ(q.trim()), 250)
    return () => window.clearTimeout(t)
  }, [q])

  const { data: users, isLoading, isError, refetch } = useQuery({
    queryKey: ['admin-users', debouncedQ],
    queryFn: async () =>
      (await adminApi.listUsers(debouncedQ ? { q: debouncedQ, limit: 100 } : { limit: 100 })).data,
  })

  const detailQuery = useQuery({
    queryKey: ['admin-user', selectedId],
    queryFn: async () => (await adminApi.getUser(selectedId!)).data,
    enabled: !!selectedId,
  })

  const deleteMut = useMutation({
    mutationFn: (userId: string) => adminApi.deleteUser(userId),
    onSuccess: (_, userId) => {
      if (selectedId === userId) setSelectedId(null)
      qc.invalidateQueries({ queryKey: ['admin-users'] })
      qc.removeQueries({ queryKey: ['admin-user', userId] })
      onToast('Account deleted')
    },
    onError: (e: unknown) => onToast(apiErrorMessage(e, 'Could not delete account')),
  })

  const removeMut = useMutation({
    mutationFn: ({ tournamentId, userId }: { tournamentId: string; userId: string }) =>
      adminApi.removePlayerFromTournament(tournamentId, userId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['admin-user', selectedId] })
      qc.invalidateQueries({ queryKey: ['admin-users'] })
      qc.invalidateQueries({ queryKey: ['manage-dashboard'] })
      onToast('Removed from tournament')
    },
    onError: (e: unknown) => onToast(apiErrorMessage(e, 'Could not remove from tournament')),
  })

  const requestDelete = (u: { id: string; full_name: string; email: string }) => {
    void confirmDialog({
      title: 'Delete this account?',
      message: `This permanently deletes ${u.full_name} (${u.email}), takes them out of any events they are in, and cannot be undone.`,
      confirmLabel: 'Delete account',
      danger: true,
    }).then((ok) => {
      if (ok) deleteMut.mutate(u.id)
    })
  }

  return (
    <div className="admin-accounts">
      <div className="admin-accounts-search">
        <label className="visually-hidden" htmlFor="admin-user-search">
          Search people
        </label>
        <input
          id="admin-user-search"
          className="form-input"
          type="search"
          placeholder="Name, email, phone or student number"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          autoComplete="off"
        />
      </div>

      {isLoading && (
        <>
          <div className="skeleton" style={{ height: 64, marginBottom: 8 }} />
          <div className="skeleton" style={{ height: 64 }} />
        </>
      )}

      {isError && (
        <div className="empty-state">
          <p>Could not load accounts.</p>
          <button type="button" className="btn btn-ghost" style={{ marginTop: 12 }} onClick={() => refetch()}>
            Retry
          </button>
        </div>
      )}

      {!isLoading && !isError && (users?.length ?? 0) === 0 && (
        <div className="empty-state">
          <p>{debouncedQ ? 'No accounts match that search.' : 'No accounts yet.'}</p>
        </div>
      )}

        <ul className="admin-user-list">
          {(users || []).map((u) => (
            <AdminUserRow
              key={u.id}
              user={u}
              selected={selectedId === u.id}
              isSelf={u.id === user?.id}
              onSelect={() => setSelectedId(u.id === selectedId ? null : u.id)}
            />
          ))}
        </ul>

        {selectedId && (
          <ModalShell
            title={detailQuery.data?.full_name || 'Player'}
            titleId="admin-user-title"
            subtitle={detailQuery.data?.email}
            onClose={() => setSelectedId(null)}
          >
          <AdminUserDetailPanel
            detail={detailQuery.data}
            loading={detailQuery.isLoading}
            error={detailQuery.isError}
            onRetry={() => detailQuery.refetch()}
            busyRemove={removeMut.isPending}
            deleting={deleteMut.isPending && deleteMut.variables === selectedId}
            canDelete={!!detailQuery.data && detailQuery.data.id !== user?.id && detailQuery.data.role !== 'ADMIN'}
            onDelete={() => {
              if (detailQuery.data) requestDelete(detailQuery.data)
            }}
            onRemove={(tournamentId, tournamentName) => {
              const name = detailQuery.data?.full_name || 'this player'
              void confirmDialog({
                title: 'Remove from tournament?',
                message: `Withdraw ${name} from "${tournamentName}"?`,
                confirmLabel: 'Remove',
                danger: true,
              }).then((ok) => {
                if (ok) removeMut.mutate({ tournamentId, userId: selectedId })
              })
            }}
          />
          </ModalShell>
        )}
    </div>
  )
}

function AdminUserRow({
  user,
  selected,
  isSelf,
  onSelect,
}: {
  user: AdminUser
  selected: boolean
  isSelf: boolean
  onSelect: () => void
}) {
  return (
    <li className={`admin-user-row${selected ? ' is-selected' : ''}`}>
      <button type="button" className="admin-user-main" onClick={onSelect}>
        <strong>{user.full_name}</strong>
        <span>{user.email}</span>
        <span className="admin-user-meta">
          {user.university_short || 'No uni'}
          {user.tournament_entries > 0 ? ` · ${user.tournament_entries} active entr${user.tournament_entries === 1 ? 'y' : 'ies'}` : ''}
          {user.role === 'ADMIN' ? ' · Admin' : ''}
          {isSelf ? ' · You' : ''}
        </span>
      </button>
      <i className="fas fa-chevron-right admin-user-chevron" aria-hidden />
    </li>
  )
}

function AdminUserDetailPanel({
  detail,
  loading,
  error,
  onRetry,
  busyRemove,
  deleting,
  canDelete,
  onDelete,
  onRemove,
}: {
  detail: AdminUserDetail | undefined
  loading: boolean
  error: boolean
  onRetry: () => void
  busyRemove: boolean
  deleting: boolean
  canDelete: boolean
  onDelete: () => void
  onRemove: (tournamentId: string, tournamentName: string) => void
}) {
  if (loading) {
    return <div className="admin-user-detail skeleton" style={{ minHeight: 160 }} />
  }
  if (error || !detail) {
    return (
      <div className="admin-user-detail empty-state">
        <p>Could not load account details.</p>
        <button type="button" className="btn btn-ghost" onClick={onRetry}>
          Retry
        </button>
      </div>
    )
  }

  const activeEntries = detail.entries.filter((e) => !e.withdrawn)
  const pastEntries = detail.entries.filter((e) => e.withdrawn)

  return (
    <div className="admin-user-detail">
      <p className="admin-user-meta">
        {[detail.university_short, detail.phone, detail.student_number].filter(Boolean).join(' · ') || 'No extra details'}
        {!detail.is_active ? ' · Inactive' : ''}
      </p>

      <h3>Tournament entries</h3>
      {activeEntries.length === 0 && pastEntries.length === 0 && (
        <p className="muted-note">Not entered in any tournaments.</p>
      )}
      {activeEntries.length > 0 && (
        <ul className="admin-user-entries">
          {activeEntries.map((e) => (
            <li key={e.team_id}>
              <div>
                <Link to={`/t/${e.tournament_slug}`}>{e.tournament_name}</Link>
                <span>
                  {formatDate(e.event_date, { day: 'numeric', month: 'short', year: 'numeric' })} ·{' '}
                  {statusLabel(e.tournament_status)}
                  {e.payment_status ? ` · ${e.payment_status}` : ''}
                </span>
                <span>{e.players.join(' · ')}</span>
              </div>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={busyRemove}
                onClick={() => onRemove(e.tournament_id, e.tournament_name)}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      {pastEntries.length > 0 && (
        <p className="muted-note">
          {pastEntries.length} withdrawn entr{pastEntries.length === 1 ? 'y' : 'ies'} hidden.
        </p>
      )}

      {canDelete && (
        <div className="admin-user-danger">
          <button
            type="button"
            className="btn btn-danger btn-sm"
            disabled={deleting}
            onClick={onDelete}
          >
            {deleting ? 'Deleting…' : 'Delete account'}
          </button>
        </div>
      )}
    </div>
  )
}
