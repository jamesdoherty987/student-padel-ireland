import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import NavBar from '../components/NavBar'
import { ShareQr } from '../components/ShareQr'
import { confirmDialog } from '../components/ConfirmDialog'
import CreatePrivateEventModal from '../components/CreatePrivateEventModal'
import CreateTournamentModal from '../components/CreateTournamentModal'
import EditTimesModal from '../components/EditTimesModal'
import EditTournamentModal from '../components/EditTournamentModal'
import ScoreStep from '../components/ScoreStep'
import SimpleScorePad, { simpleScoreError } from '../components/SimpleScorePad'
import SponsorStrip from '../components/SponsorStrip'
import TournamentBracket from '../components/TournamentBracket'
import GenerateDrawModal from '../components/GenerateDrawModal'
import '../components/ScoreSheet.css'
import { useAuth } from '../context/AuthContext'
import { scrollFieldAboveKeyboard, useKeyboardInset } from '../hooks/useKeyboardInset'
import { hapticLight, hapticSuccess } from '../native/haptics'
import { publicPathUrl } from '../native/platform'
import {
  apiErrorMessage,
  communityApi,
  platformApi,
  tournamentApi,
  type FreeEntry,
  type Match,
  type ManageDashRow,
  type PlayerSearch,
  type TournamentRegistrationField,
  type TournamentTeam,
} from '../services/api'
import {
  formatGroupSizes,
  previewDraw,
} from '../utils/drawPreview'
import {
  calendarDaysFromToday,
  courtLabel,
  eventHasStarted,
  formatDate,
  formatDateTime,
  formatMatchScore,
  formatMoney,
  formatTime,
  isKnockoutActive,
  knockoutRoundLabel,
  matchPathLabel,
  statusBadgeClass,
  statusLabel,
} from '../utils/format'
import { mediaUrl } from '../utils/media'
import { APP_STORE_URL } from '../utils/storeUrls'
import {
  isActiveOnCourt,
  isCourtsideRelevant,
  sortByScheduledStart,
} from '../utils/matchTiming'
import {
  TEAM_GENDER_OPTIONS,
  TEAM_GENDER_ROW_OPTIONS,
  normalizeTeamGender,
} from '../utils/teamGender'
import './ManageEvent.css'

type OrgPanel = 'registration' | 'day-of' | 'settings'

/** Matches backend DEFAULT_REMINDER_* — placeholders filled per player on send. */
const DEFAULT_REMINDER_SUBJECT = 'Reminder: {event}'
const DEFAULT_REMINDER_BODY = [
  "Quick reminder - you're registered for {event}.",
  '',
  'When: {when}',
  'Where: {venue}',
  'First match: {time}',
  '',
  'Your matches:',
  '{schedule}',
  '',
  'Before you play, check:',
  'Match format: {format}',
  'Fixtures: {fixtures}',
  'Common padel rules: {rules}',
  '',
  "You'll need the Student Padel Ireland app on the day for courts and scores.",
  'Download free: {app}',
].join('\n')

const REMINDER_PLACEHOLDERS = [
  '{name}',
  '{event}',
  '{when}',
  '{venue}',
  '{time}',
  '{schedule}',
  '{format}',
  '{fixtures}',
  '{rules}',
  '{app}',
] as const

function defaultOrgPanel(status: string, hasFixtures: boolean): OrgPanel {
  if (status === 'LIVE' || hasFixtures) return 'day-of'
  if (status === 'COMPLETED' || status === 'CANCELLED') return 'day-of'
  return 'registration'
}

/** Short label for one-tap “X wins” buttons on the desk. */
function shortTeamLabel(name: string | null | undefined, fallback: string, max = 14) {
  const n = (name || fallback).trim()
  if (n.length <= max) return n
  return `${n.slice(0, Math.max(1, max - 1))}…`
}

type OrgScoreForm = {
  set1_a: number
  set1_b: number
  set2_a: number
  set2_b: number
  set3_a: number
  set3_b: number
  current_set: number
  status: string
  winner_id: string
  force?: boolean
}

function patchMatchInOrgList(old: unknown, updated: Match): Match[] | unknown {
  if (!Array.isArray(old)) return old
  return (old as Match[]).map((m) => (m.id === updated.id ? { ...m, ...updated } : m))
}

/** Apply a score save locally, including advancing the winner into the next bracket seat. */
function applyOrgScoreOptimistic(
  old: unknown,
  match: Match,
  form: OrgScoreForm,
): Match[] | unknown {
  if (!Array.isArray(old)) return old
  const list = old as Match[]
  const pending: Match = {
    ...match,
    status: form.status,
    winner_id: form.winner_id || null,
    score: {
      set1_a: form.set1_a,
      set1_b: form.set1_b,
      set2_a: form.set2_a,
      set2_b: form.set2_b,
      set3_a: form.set3_a,
      set3_b: form.set3_b,
      current_set: form.current_set || 1,
    },
  }
  let next = list.map((m) => (m.id === match.id ? pending : m))

  const advancing =
    (form.status === 'COMPLETED' || form.status === 'WALKOVER') &&
    !!form.winner_id &&
    !!match.next_match_id &&
    !!match.next_match_slot

  /** Clear a team from open downstream seats (winner corrections / clears). */
  const clearTeamFromChain = (startId: string | null | undefined, teamId: string | null | undefined) => {
    if (!startId || !teamId) return
    let cursor: string | null | undefined = startId
    const seen = new Set<string>()
    while (cursor && !seen.has(cursor)) {
      seen.add(cursor)
      const cur = next.find((m) => m.id === cursor)
      if (!cur) break
      if (cur.status === 'COMPLETED' || cur.status === 'WALKOVER' || cur.status === 'CANCELLED') {
        break
      }
      let changed = false
      let patched = cur
      if (cur.team_a_id === teamId) {
        patched = { ...patched, team_a_id: null, team_a_name: null }
        changed = true
      }
      if (cur.team_b_id === teamId) {
        patched = { ...patched, team_b_id: null, team_b_name: null }
        changed = true
      }
      if (changed) {
        next = next.map((m) => (m.id === cur.id ? patched : m))
      }
      cursor = cur.next_match_id
    }
  }

  if (advancing) {
    // If correcting a previous winner, clear them from open downstream seats first
    if (match.winner_id && match.winner_id !== form.winner_id) {
      clearTeamFromChain(match.next_match_id, match.winner_id)
    }
    const winnerName =
      form.winner_id === match.team_a_id
        ? match.team_a_name || 'Winner'
        : form.winner_id === match.team_b_id
          ? match.team_b_name || 'Winner'
          : 'Winner'
    next = next.map((m) => {
      if (m.id !== match.next_match_id) return m
      if (m.status === 'COMPLETED' || m.status === 'WALKOVER' || m.status === 'CANCELLED') {
        return m
      }
      if (match.next_match_slot === 'A') {
        return {
          ...m,
          team_a_id: form.winner_id,
          team_a_name: winnerName,
          team_a_placeholder: null,
        }
      }
      return {
        ...m,
        team_b_id: form.winner_id,
        team_b_name: winnerName,
        team_b_placeholder: null,
      }
    })
  }

  const clearing =
    form.status === 'SCHEDULED' &&
    !!match.next_match_id &&
    !!match.winner_id

  if (clearing) {
    clearTeamFromChain(match.next_match_id, match.winner_id)
  }

  return next
}

/** Best-of-3 set tallies for admin score validation. */
function tallySets(form: {
  set1_a: number
  set1_b: number
  set2_a: number
  set2_b: number
  set3_a: number
  set3_b: number
}) {
  const pairs: [number, number][] = [
    [form.set1_a, form.set1_b],
    [form.set2_a, form.set2_b],
    [form.set3_a, form.set3_b],
  ]
  let aSets = 0
  let bSets = 0
  let played = 0
  for (const [a, b] of pairs) {
    if (!(a || b)) continue
    if (a === b) return { ok: false as const, reason: 'Set scores can’t be tied' }
    played += 1
    if (a > b) aSets += 1
    else bSets += 1
  }
  return { ok: true as const, aSets, bSets, played }
}

/** Respect selected set; only bump when a higher set already has games. */
function resolveCurrentSet(form: {
  set1_a: number
  set1_b: number
  set2_a: number
  set2_b: number
  set3_a: number
  set3_b: number
  current_set: number
}) {
  const selected = Math.min(3, Math.max(1, form.current_set || 1))
  if (form.set3_a || form.set3_b) return 3
  if ((form.set2_a || form.set2_b) && selected < 2) return 2
  return selected
}

/** Scheduled match whose start time has come. */
function isDue(m: Match, nowMs: number) {
  return (
    m.status === 'SCHEDULED' &&
    !!m.scheduled_start &&
    new Date(m.scheduled_start).getTime() <= nowMs
  )
}

export default function ManageEventPage() {
  const { user, loading: authLoading } = useAuth()
  const qc = useQueryClient()
  const [params, setSearchParams] = useSearchParams()
  const canOrganise = !!user
  const { data, isLoading, isError, refetch, isFetching } = useQuery({
    queryKey: ['manage-dashboard'],
    queryFn: async () => (await platformApi.manageDashboard()).data,
    enabled: canOrganise,
  })

  const [toast, setToast] = useState<string | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(params.get('t'))
  const [showCreate, setShowCreate] = useState(false)
  const [showEdit, setShowEdit] = useState(false)
  const [showEditTimes, setShowEditTimes] = useState(false)
  const [showMoreMenu, setShowMoreMenu] = useState(false)
  const isAdmin = user?.role === 'ADMIN'
  const [showAddTeam, setShowAddTeam] = useState(false)
  const [editTeam, setEditTeam] = useState<TournamentTeam | null>(null)
  const [confirmGenerate, setConfirmGenerate] = useState(false)
  const [codeCopied, setCodeCopied] = useState(false)
  const [announce, setAnnounce] = useState({ title: '', body: '' })
  const [bulkEmail, setBulkEmail] = useState({ subject: '', body: '', paidOnly: true })
  const [reminderDraft, setReminderDraft] = useState({
    enabled: true,
    subject: '',
    body: '',
  })
  const [reminderDirty, setReminderDirty] = useState(false)
  const [sponsorForm, setSponsorForm] = useState({
    name: '',
    website: '',
    featured: false,
    logo: null as File | null,
  })
  const [sponsorPreview, setSponsorPreview] = useState<string | null>(null)
  const [sponsorLogoKey, setSponsorLogoKey] = useState(0)
  const [adminQuery, setAdminQuery] = useState('')
  const [adminResults, setAdminResults] = useState<PlayerSearch[]>([])
  const [adminSearching, setAdminSearching] = useState(false)
  const adminSearchSeq = useRef(0)
  const [freeForm, setFreeForm] = useState({
    teamName: '',
    note: '',
    p1Email: '',
    p1Name: '',
    p2Email: '',
    p2Name: '',
  })
  const [freeAnswers, setFreeAnswers] = useState<Record<string, string>>({})
  const [scoreMatch, setScoreMatch] = useState<Match | null>(null)
  const [moveMatch, setMoveMatch] = useState<Match | null>(null)
  const [moveForm, setMoveForm] = useState({ court_number: 1, scheduled_time: '' })
  const [showSwapTeams, setShowSwapTeams] = useState(false)
  const [swapTeamA, setSwapTeamA] = useState('')
  const [swapTeamB, setSwapTeamB] = useState('')
  const [matchView, setMatchView] = useState<'list' | 'courts' | 'bracket'>('list')
  const [courtFilter, setCourtFilter] = useState<string>('all')
  const [matchFilter, setMatchFilter] = useState<'now' | 'upcoming' | 'active' | 'all' | 'done'>(
    'active',
  )
  const bracketPreferred = useRef(false)
  const [paymentFilter, setPaymentFilter] = useState<'all' | 'paid' | 'owing' | 'withdrawn'>('all')
  const [entriesCheckInFilter, setEntriesCheckInFilter] = useState<'all' | 'in' | 'out'>('all')
  const [entriesQuery, setEntriesQuery] = useState('')
  const [entriesSort, setEntriesSort] = useState<'newest' | 'oldest' | 'name'>('newest')
  /** Manual open/close for one event. Otherwise open before play, folded once results come in. */
  const [checkInToggle, setCheckInToggle] = useState<{ id: string; open: boolean } | null>(null)
  const [checkInFilter, setCheckInFilter] = useState<'all' | 'out' | 'in'>('out')
  const [checkInQuery, setCheckInQuery] = useState('')
  const [orgPanel, setOrgPanel] = useState<OrgPanel>('registration')
  const [scoreForm, setScoreForm] = useState({
    set1_a: 0,
    set1_b: 0,
    set2_a: 0,
    set2_b: 0,
    set3_a: 0,
    set3_b: 0,
    current_set: 1,
    status: 'COMPLETED',
    winner_id: '',
    force: false,
  })
  const [scoreError, setScoreError] = useState('')
  /** Keeps courtside / Now filter fresh as tip-off windows open and close. */
  const [nowMs, setNowMs] = useState(() => Date.now())

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 30_000)
    return () => window.clearInterval(id)
  }, [])

  useKeyboardInset(!!scoreMatch || !!editTeam || showAddTeam)
  useEffect(() => {
    if (!scoreMatch && !editTeam && !showAddTeam) return
    const onFocus = (e: FocusEvent) => {
      const t = e.target
      if (!(t instanceof HTMLElement)) return
      if (!t.closest('.score-modal, .modal, [role="dialog"]')) return
      if (t.matches('input, textarea, select')) scrollFieldAboveKeyboard(t)
    }
    document.addEventListener('focusin', onFocus)
    return () => document.removeEventListener('focusin', onFocus)
  }, [scoreMatch, editTeam, showAddTeam])

  useEffect(() => {
    if (params.get('create') === '1') {
      setShowCreate(true)
      const next = new URLSearchParams(params)
      next.delete('create')
      setSearchParams(next, { replace: true })
      return
    }
    const t = params.get('t')
    if (t) setSelectedId(t)
  }, [params, setSearchParams])

  useEffect(() => {
    setShowMoreMenu(false)
    setPaymentFilter('all')
    setEntriesCheckInFilter('all')
    setEntriesQuery('')
    setEntriesSort('newest')
    setCheckInFilter('out')
    setCheckInQuery('')
    setMatchFilter('all')
    setMatchView('list')
    bracketPreferred.current = false
    setSponsorForm({ name: '', website: '', featured: false, logo: null })
    setSponsorLogoKey((k) => k + 1)
  }, [selectedId])

  useEffect(() => {
    const open =
      showEdit ||
      showMoreMenu ||
      confirmGenerate ||
      !!scoreMatch ||
      showAddTeam ||
      !!moveMatch ||
      !!editTeam ||
      showSwapTeams
    document.body.classList.toggle('modal-open', open)
    return () => document.body.classList.remove('modal-open')
  }, [
    showEdit,
    showMoreMenu,
    confirmGenerate,
    scoreMatch,
    showAddTeam,
    moveMatch,
    editTeam,
    showSwapTeams,
  ])

  useEffect(() => {
    if (!showMoreMenu) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowMoreMenu(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [showMoreMenu])

  useEffect(() => {
    // Generate / edit use ModalShell (own Escape). This covers score / add-team / move / edit entry.
    if (!scoreMatch && !showAddTeam && !moveMatch && !editTeam && !showSwapTeams) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      setScoreMatch(null)
      setShowAddTeam(false)
      setMoveMatch(null)
      setEditTeam(null)
      setShowSwapTeams(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [scoreMatch, showAddTeam, moveMatch, editTeam, showSwapTeams])

  const tournaments: ManageDashRow[] = data?.tournaments || []

  const active = selectedId
    ? tournaments.find((t) => t.tournament.id === selectedId) || null
    : tournaments.find((t) => t.tournament.status === 'LIVE') || tournaments[0] || null
  const tid = active?.tournament.id
  const slug = active?.tournament.slug

  useEffect(() => {
    setAdminQuery('')
    setAdminResults([])
    setAdminSearching(false)
    adminSearchSeq.current += 1
    setReminderDirty(false)
  }, [tid])

  useEffect(() => {
    // Don't wipe a freshly created selection while the dashboard cache is still stale
    if (isLoading || isFetching) return
    if (selectedId && tournaments.length > 0 && !tournaments.some((t) => t.tournament.id === selectedId)) {
      setSelectedId(tournaments[0]?.tournament.id ?? null)
    }
  }, [selectedId, tournaments, isLoading, isFetching])

  const { data: teams = [] } = useQuery({
    queryKey: ['org-teams', tid],
    queryFn: async () => (await tournamentApi.teams(tid!)).data,
    enabled: !!tid && canOrganise,
    refetchInterval: orgPanel === 'day-of' ? 8000 : false,
  })

  const deskPollPausedRef = useRef(false)
  const deskSyncGenRef = useRef(0)
  const { data: matches = [] } = useQuery({
    queryKey: ['org-matches', slug],
    queryFn: async () => (await tournamentApi.matches(slug!)).data,
    enabled: !!slug && canOrganise,
    refetchInterval: () => {
      if (deskPollPausedRef.current) return false
      return orgPanel === 'day-of' ? 4000 : false
    },
  })

  const { data: tournamentDetail } = useQuery({
    queryKey: ['tournament', slug],
    queryFn: async () => (await tournamentApi.get(slug!)).data,
    enabled: !!slug && canOrganise,
  })

  const { data: announcements = [] } = useQuery({
    queryKey: ['announcements', slug],
    queryFn: async () => (await tournamentApi.announcements(slug!)).data,
    enabled: !!slug && canOrganise,
  })

  const { data: sponsors = [] } = useQuery({
    queryKey: ['sponsors', slug],
    queryFn: async () => (await tournamentApi.sponsors(slug!)).data,
    enabled: !!slug && canOrganise,
  })

  const isOwner = active?.is_owner ?? active?.can_manage_admins ?? false

  const { data: tournamentAdmins = [] } = useQuery({
    queryKey: ['tournament-admins', tid],
    queryFn: async () => (await tournamentApi.admins(tid!)).data,
    enabled: !!tid && canOrganise,
  })

  const { data: freeEntries = [] } = useQuery({
    queryKey: ['free-entries', tid],
    queryFn: async () => (await tournamentApi.freeEntries(tid!)).data,
    enabled: !!tid && canOrganise,
  })

  const scoringMode =
    (tournamentDetail?.scoring_mode || 'SIMPLE').toUpperCase() === 'BEST_OF_3'
      ? 'BEST_OF_3'
      : 'SIMPLE'
  const isSingles = (tournamentDetail?.play_format || active?.tournament.play_format) === 'SINGLES'
  const activeFormat =
    tournamentDetail?.format || active?.tournament.format || 'GROUP_KNOCKOUT'
  const activePlayFormat =
    tournamentDetail?.play_format || active?.tournament.play_format || 'DOUBLES'

  const { data: friends = [] } = useQuery({
    queryKey: ['friends'],
    queryFn: async () => (await communityApi.friends()).data,
    enabled: canOrganise,
  })

  const friendOptions = useMemo(
    () => friends.filter((f) => f.direction === 'friend'),
    [friends],
  )

  const inviteCode =
    tournamentDetail?.invite_code || active?.tournament.invite_code || ''
  const joinUrl = inviteCode ? publicPathUrl(`/join/${inviteCode}`) : ''
  const displayPath = active?.tournament.slug
    ? `/tournament/${active.tournament.slug}/display${
        inviteCode && active.tournament.is_official === false
          ? `?code=${encodeURIComponent(inviteCode)}`
          : ''
      }`
    : null

  const showToast = (msg: string) => {
    setToast(msg)
    window.setTimeout(() => setToast(null), 3200)
  }

  /** After a score save: patch first, then soft-refresh so polls don't wipe the desk. */
  const softRefreshAfterScore = () => {
    const gen = deskSyncGenRef.current
    window.setTimeout(() => {
      if (gen !== deskSyncGenRef.current) return
      deskPollPausedRef.current = false
      void qc.invalidateQueries({ queryKey: ['org-matches', slug] })
      void qc.invalidateQueries({ queryKey: ['player-view'] })
      void qc.invalidateQueries({ queryKey: ['display'] })
      if (slug) void qc.invalidateQueries({ queryKey: ['matches', slug] })
    }, 900)
    window.setTimeout(() => {
      if (gen !== deskSyncGenRef.current) return
      void qc.invalidateQueries({ queryKey: ['rankings'] })
      void qc.invalidateQueries({ queryKey: ['manage-dashboard'] })
    }, 2200)
  }

  const invalidateTournamentPublic = () => {
    qc.invalidateQueries({ queryKey: ['manage-dashboard'] })
    qc.invalidateQueries({ queryKey: ['tournaments'] })
    qc.invalidateQueries({ queryKey: ['display'] })
    if (slug) {
      qc.invalidateQueries({ queryKey: ['tournament', slug] })
      qc.invalidateQueries({ queryKey: ['matches', slug] })
      qc.invalidateQueries({ queryKey: ['player-view', slug] })
      qc.invalidateQueries({ queryKey: ['announcements', slug] })
      qc.invalidateQueries({ queryKey: ['sponsors', slug] })
    }
  }

  useEffect(() => {
    if (!sponsorForm.logo) {
      setSponsorPreview(null)
      return
    }
    const url = URL.createObjectURL(sponsorForm.logo)
    setSponsorPreview(url)
    return () => URL.revokeObjectURL(url)
  }, [sponsorForm.logo])

  const generateMut = useMutation({
    mutationFn: (payload?: {
      seeding_mode?: string
      manual_groups?: string[][]
      random_seed?: number
      prefer_early_team_ids?: string[]
    }) => tournamentApi.generate(tid!, payload),
    onSuccess: (res) => {
      setConfirmGenerate(false)
      setOrgPanel('day-of')
      setMatchFilter('active')
      qc.invalidateQueries({ queryKey: ['org-matches'] })
      qc.invalidateQueries({ queryKey: ['manage-dashboard'] })
      invalidateTournamentPublic()
      const d = res.data as {
        matches?: number
        groups?: number
        group_sizes?: number[]
        bye_slots?: number
        advance_adjusted?: boolean
      }
      const matchesN = d.matches ?? 0
      const groupsN = d.groups ?? 0
      const sizes = d.group_sizes?.length ? ` · groups ${formatGroupSizes(d.group_sizes)}` : ''
      const byes = d.bye_slots ? ` · ${d.bye_slots} KO bye${d.bye_slots === 1 ? '' : 's'}` : ''
      const adjusted = d.advance_adjusted ? ' · advance adjusted for group sizes' : ''
      if (activeFormat === 'AMERICANO' || activeFormat === 'MEXICANO') {
        showToast(`Generated ${matchesN} social match${matchesN === 1 ? '' : 'es'}`)
      } else if (activeFormat === 'STRAIGHT_KNOCKOUT') {
        showToast(`Generated knockout draw · ${matchesN} match${matchesN === 1 ? '' : 'es'}${byes}`)
      } else if (activeFormat === 'ROUND_ROBIN') {
        showToast(`Generated ${matchesN} round-robin match${matchesN === 1 ? '' : 'es'}`)
      } else if (activeFormat === 'GROUP_STAGE') {
        showToast(`Generated ${groupsN} groups · ${matchesN} matches${sizes}`)
      } else if (groupsN === 0) {
        showToast(`Generated ${matchesN} match${matchesN === 1 ? '' : 'es'}`)
      } else {
        showToast(`Generated ${groupsN} groups · ${matchesN} matches${sizes}${byes}${adjusted}`)
      }
      window.setTimeout(() => {
        document.getElementById('org-score-desk')?.scrollIntoView({
          behavior: 'smooth',
          block: 'start',
        })
      }, 80)
    },
    onError: (e: unknown) => {
      showToast(apiErrorMessage(e, 'Generate failed. You need at least 2 paid entries.'))
    },
  })

  const openMut = useMutation({
    mutationFn: () => tournamentApi.update(tid!, { status: 'REGISTRATION_OPEN' }),
    onSuccess: () => {
      invalidateTournamentPublic()
      showToast('Registration opened')
    },
    onError: (e: unknown) => showToast(apiErrorMessage(e, 'Could not open registration')),
  })

  const closeRegMut = useMutation({
    mutationFn: () => tournamentApi.update(tid!, { status: 'REGISTRATION_CLOSED' }),
    onSuccess: () => {
      invalidateTournamentPublic()
      showToast('Registration closed')
    },
    onError: (e: unknown) => showToast(apiErrorMessage(e, 'Could not close registration')),
  })

  const completeMut = useMutation({
    mutationFn: () => tournamentApi.update(tid!, { status: 'COMPLETED' }),
    onSuccess: () => {
      invalidateTournamentPublic()
      showToast('Tournament marked completed')
    },
    onError: (e: unknown) => showToast(apiErrorMessage(e, 'Could not complete tournament')),
  })

  const confirmComplete = () => {
    void confirmDialog({
      title: 'Mark event completed?',
      message:
        'Use this when the day is finished. Players see the event as over. You can still view results; scoring and day-of changes stop.',
      confirmLabel: 'Mark completed',
    }).then((ok) => {
      if (ok) completeMut.mutate()
    })
  }

  const confirmRedraw = () => {
    void confirmDialog({
      title: 'Re-generate the draw?',
      message:
        'This replaces the current fixtures. Only do this if the draw is wrong — scores already entered may be lost.',
      confirmLabel: 'Redraw',
      danger: true,
    }).then((ok) => {
      if (ok) setConfirmGenerate(true)
    })
  }

  const cancelMut = useMutation({
    mutationFn: () => tournamentApi.update(tid!, { status: 'CANCELLED' }),
    onSuccess: () => {
      invalidateTournamentPublic()
      showToast('Tournament cancelled')
    },
    onError: (e: unknown) => showToast(apiErrorMessage(e, 'Could not cancel tournament')),
  })

  const restoreMut = useMutation({
    mutationFn: () => tournamentApi.update(tid!, { status: 'DRAFT' }),
    onSuccess: () => {
      invalidateTournamentPublic()
      showToast('Restored as draft')
    },
    onError: (e: unknown) => showToast(apiErrorMessage(e, 'Could not restore tournament')),
  })

  const deleteMut = useMutation({
    mutationFn: () => tournamentApi.delete(tid!),
    onSuccess: (res) => {
      const deletedId = tid
      qc.setQueryData(['manage-dashboard'], (old: unknown) => {
        const data = old as { tournaments?: Array<{ tournament: { id: string } }> } | undefined
        if (!data?.tournaments || !deletedId) return old
        return {
          ...data,
          tournaments: data.tournaments.filter((row) => row.tournament.id !== deletedId),
        }
      })
      invalidateTournamentPublic()
      qc.removeQueries({ queryKey: ['tournament-admins', deletedId] })
      setSelectedId(null)
      showToast(`Deleted "${res.data.deleted}"`)
    },
    onError: (e: unknown) => showToast(apiErrorMessage(e, 'Could not delete tournament')),
  })

  const transferOwnerMut = useMutation({
    mutationFn: (userId: string) => tournamentApi.update(tid!, { organiser_id: userId }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['manage-dashboard'] })
      qc.invalidateQueries({ queryKey: ['tournament-admins', tid] })
      qc.invalidateQueries({ queryKey: ['tournament', slug] })
      showToast('Ownership transferred')
    },
    onError: (e: unknown) => showToast(apiErrorMessage(e, 'Could not transfer ownership')),
  })

  const announceMut = useMutation({
    mutationFn: (payload: { title: string; body: string }) =>
      tournamentApi.createAnnouncement(tid!, payload),
    onSuccess: () => {
      setAnnounce({ title: '', body: '' })
      qc.invalidateQueries({ queryKey: ['player-view', slug] })
      qc.invalidateQueries({ queryKey: ['announcements', slug] })
      showToast('Announcement posted - visible on player live')
    },
    onError: (e: unknown) => showToast(apiErrorMessage(e, 'Could not post announcement')),
  })

  const deleteAnnounceMut = useMutation({
    mutationFn: (announcementId: string) => tournamentApi.deleteAnnouncement(tid!, announcementId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['player-view', slug] })
      qc.invalidateQueries({ queryKey: ['announcements', slug] })
      showToast('Announcement deleted')
    },
    onError: (e: unknown) => showToast(apiErrorMessage(e, 'Could not delete announcement')),
  })

  const sponsorMut = useMutation({
    mutationFn: (payload: {
      name: string
      website?: string
      featured: boolean
      logo: File | null
    }) => tournamentApi.createSponsor(tid!, payload),
    onSuccess: () => {
      setSponsorForm({ name: '', website: '', featured: false, logo: null })
      setSponsorLogoKey((k) => k + 1)
      qc.invalidateQueries({ queryKey: ['sponsors', slug] })
      showToast('Sponsor added - shown on the tournament page')
    },
    onError: (e: unknown) => showToast(apiErrorMessage(e, 'Could not add sponsor')),
  })

  const deleteSponsorMut = useMutation({
    mutationFn: (sponsorId: string) => tournamentApi.deleteSponsor(tid!, sponsorId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['sponsors', slug] })
      showToast('Sponsor removed')
    },
    onError: (e: unknown) => showToast(apiErrorMessage(e, 'Could not remove sponsor')),
  })

  const addAdminMut = useMutation({
    mutationFn: (userId: string) => tournamentApi.addAdmin(tid!, { user_id: userId }),
    onSuccess: () => {
      setAdminQuery('')
      setAdminResults([])
      qc.invalidateQueries({ queryKey: ['tournament-admins', tid] })
      showToast('Admin added')
    },
    onError: (e: unknown) => showToast(apiErrorMessage(e, 'Could not add admin')),
  })

  const removeAdminMut = useMutation({
    mutationFn: (userId: string) => tournamentApi.removeAdmin(tid!, userId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['tournament-admins', tid] })
      showToast('Admin removed')
    },
    onError: (e: unknown) => showToast(apiErrorMessage(e, 'Could not remove admin')),
  })

  const addFreeTeamMut = useMutation({
    mutationFn: (payload: {
      player1: { email: string; full_name: string }
      player2?: { email: string; full_name: string } | null
      team_name?: string
      note?: string
      custom_answers?: Array<{ field_id: string; value: string; slot?: number | null }>
    }) => tournamentApi.createFreeTeam(tid!, payload),
    onSuccess: () => {
      setFreeForm({
        teamName: '',
        note: '',
        p1Email: '',
        p1Name: '',
        p2Email: '',
        p2Name: '',
      })
      setFreeAnswers({})
      qc.invalidateQueries({ queryKey: ['free-entries', tid] })
      qc.invalidateQueries({ queryKey: ['org-teams'] })
      qc.invalidateQueries({ queryKey: ['manage-dashboard'] })
      qc.invalidateQueries({ queryKey: ['tournament', slug] })
      showToast(
        isSingles
          ? 'Free player added · email sent'
          : 'Free team added · players emailed',
      )
    },
    onError: (e: unknown) => showToast(apiErrorMessage(e, 'Could not add free entry')),
  })

  const removeFreeEntryMut = useMutation({
    mutationFn: (entryId: string) => tournamentApi.removeFreeEntry(tid!, entryId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['free-entries', tid] })
      showToast('Removed')
    },
    onError: (e: unknown) => showToast(apiErrorMessage(e, 'Could not remove')),
  })

  const searchAdmins = async (q: string) => {
    setAdminQuery(q)
    const seq = ++adminSearchSeq.current
    if (q.trim().length < 2) {
      setAdminResults([])
      setAdminSearching(false)
      return
    }
    setAdminSearching(true)
    try {
      const { data: results } = await communityApi.searchPlayers(q.trim())
      if (seq !== adminSearchSeq.current) return
      const existing = new Set(tournamentAdmins.map((a) => a.user_id))
      setAdminResults(results.filter((p) => !existing.has(p.id)))
    } catch {
      if (seq !== adminSearchSeq.current) return
      setAdminResults([])
    } finally {
      if (seq === adminSearchSeq.current) setAdminSearching(false)
    }
  }

  type ScorePayload = {
    match: Match
    form: typeof scoreForm
    toastOk?: string
  }

  const seedKnockoutMut = useMutation({
    mutationFn: () => tournamentApi.seedKnockout(tid!),
    onMutate: async () => {
      deskSyncGenRef.current += 1
      deskPollPausedRef.current = true
      await qc.cancelQueries({ queryKey: ['org-matches', slug] })
      showToast('Filling Cup / Shield…')
    },
    onSuccess: (res) => {
      softRefreshAfterScore()
      const filled = (res.data as { filled?: number } | undefined)?.filled
      showToast(
        typeof filled === 'number'
          ? `Cup / Shield draw filled (${filled} seats)`
          : 'Cup / Shield draw filled',
      )
    },
    onError: (err) => {
      deskPollPausedRef.current = false
      showToast(apiErrorMessage(err) || 'Couldn’t fill the knockout draw')
    },
  })

  const socialNextRoundMut = useMutation({
    mutationFn: () => tournamentApi.socialNextRound(tid!),
    onSuccess: (res) => {
      softRefreshAfterScore()
      qc.invalidateQueries({ queryKey: ['standings'] })
      const round = res.data?.round
      showToast(round ? `Round ${round} scheduled` : 'Next round scheduled')
    },
    onError: (err) => {
      showToast(apiErrorMessage(err) || 'Couldn’t generate the next round')
    },
  })

  const swapTeamsMut = useMutation({
    mutationFn: () =>
      tournamentApi.swapBracketTeams(tid!, { team_a_id: swapTeamA, team_b_id: swapTeamB }),
    onSuccess: () => {
      setShowSwapTeams(false)
      setSwapTeamA('')
      setSwapTeamB('')
      qc.invalidateQueries({ queryKey: ['org-matches'] })
      qc.invalidateQueries({ queryKey: ['player-view'] })
      qc.invalidateQueries({ queryKey: ['display'] })
      if (slug) qc.invalidateQueries({ queryKey: ['matches', slug] })
      showToast('Teams swapped in the draw')
    },
    onError: (err) => {
      showToast(apiErrorMessage(err) || 'Couldn’t swap those teams')
    },
  })

  const scoreMut = useMutation({
    mutationFn: async ({ match, form }: ScorePayload) => {
      const simple = scoringMode === 'SIMPLE'
      const current_set = simple ? 1 : resolveCurrentSet(form)
      return (
        await tournamentApi.updateScore(match.id, {
          set1_a: form.set1_a,
          set1_b: form.set1_b,
          set2_a: simple ? 0 : form.set2_a,
          set2_b: simple ? 0 : form.set2_b,
          set3_a: simple ? 0 : form.set3_a,
          set3_b: simple ? 0 : form.set3_b,
          current_set,
          status: form.status,
          winner_id: form.winner_id || null,
          force: form.force || !!match.ratings_applied,
        })
      ).data
    },
    onMutate: async ({ match, form }) => {
      void hapticSuccess()
      deskSyncGenRef.current += 1
      deskPollPausedRef.current = true
      // Close sheet immediately — match + form are in the mutation vars
      setScoreMatch(null)
      setScoreError('')
      showToast(
        form.status === 'COMPLETED' || form.status === 'WALKOVER'
          ? 'Saving result…'
          : 'Updating…',
      )

      await qc.cancelQueries({ queryKey: ['org-matches', slug] })
      const prevMatches = qc.getQueryData<Match[]>(['org-matches', slug])
      qc.setQueryData(['org-matches', slug], (old) =>
        applyOrgScoreOptimistic(old, match, form),
      )

      return { closed: match, form, prevMatches }
    },
    onSuccess: (data, vars) => {
      // Keep optimistic next-round advance; merge the saved match fields from the API.
      qc.setQueryData(['org-matches', slug], (old) => {
        const merged = patchMatchInOrgList(old, data)
        // If the optimistic advance already ran, keep those seats; otherwise re-apply.
        if (
          Array.isArray(merged) &&
          (vars.form.status === 'COMPLETED' || vars.form.status === 'WALKOVER')
        ) {
          return applyOrgScoreOptimistic(merged, { ...vars.match, ...data }, vars.form)
        }
        return merged
      })
      softRefreshAfterScore()
      showToast(vars.toastOk || 'Score saved')
    },
    onError: (e: unknown, _vars, ctx) => {
      deskPollPausedRef.current = false
      if (ctx?.prevMatches !== undefined) {
        qc.setQueryData(['org-matches', slug], ctx.prevMatches)
      }
      const msg = apiErrorMessage(e, 'Could not save score')
      if (ctx?.closed) {
        setScoreMatch(ctx.closed)
        if (ctx.form) setScoreForm(ctx.form)
        setScoreError(msg)
      }
      showToast(msg)
    },
  })

  const clearScore = () => {
    if (!scoreMatch?.id) {
      setScoreError('Match missing — close and try again.')
      return
    }
    const matchToClear = scoreMatch
    void confirmDialog({
      title: 'Clear this result?',
      message: matchToClear.ratings_applied
        ? 'Match goes back to the queue. Standings/bracket update; Ireland ratings already applied stay as first recorded.'
        : 'Match goes back to the queue and the next round slot is cleared if still open.',
      confirmLabel: 'Clear result',
    }).then((ok) => {
      if (!ok) return
      scoreMut.mutate({
        match: matchToClear,
        form: {
          set1_a: 0,
          set1_b: 0,
          set2_a: 0,
          set2_b: 0,
          set3_a: 0,
          set3_b: 0,
          current_set: 1,
          status: 'SCHEDULED',
          winner_id: '',
          force: true,
        },
        toastOk: 'Result cleared',
      })
    })
  }

  const saveScore = () => {
    if (!scoreMatch?.id) {
      setScoreError('Match missing — close and try again.')
      return
    }
    setScoreError('')
    if (scoreForm.status === 'COMPLETED' || scoreForm.status === 'WALKOVER') {
      if (scoringMode === 'SIMPLE') {
        const problem = simpleScoreError(
          { a: scoreForm.set1_a, b: scoreForm.set1_b, winnerId: scoreForm.winner_id },
          { a: scoreMatch.team_a_id, b: scoreMatch.team_b_id },
          scoreMatch.stage === 'SOCIAL' && scoreForm.status === 'COMPLETED',
        )
        if (problem) {
          setScoreError(problem)
          return
        }
      } else if (scoreForm.status === 'COMPLETED') {
        const tally = tallySets(scoreForm)
        if (!tally.ok) {
          setScoreError(tally.reason)
          return
        }
        const hasWinner = !!scoreForm.winner_id
        if (!hasWinner) {
          if (tally.played < 2) {
            setScoreError('Enter at least two sets, or pick a winner.')
            return
          }
          if (Math.max(tally.aSets, tally.bSets) < 2) {
            setScoreError('One side needs two sets to win, or pick a winner.')
            return
          }
        }
        if (
          tally.ok &&
          ((tally.aSets === 2 && tally.bSets === 0) || (tally.bSets === 2 && tally.aSets === 0)) &&
          (scoreForm.set3_a || scoreForm.set3_b)
        ) {
          setScoreError('Clear set 3 when the match finished 2–0')
          return
        }
      } else if (!scoreForm.winner_id) {
        setScoreError('Pick a winner for the walkover.')
        return
      }
    }
    const matchToSave = scoreMatch
    const formToSave = { ...scoreForm }
    const correcting =
      matchToSave.status === 'COMPLETED' ||
      matchToSave.status === 'WALKOVER' ||
      !!matchToSave.ratings_applied
    if (correcting) {
      void confirmDialog({
        title: 'Correct this result?',
        message: matchToSave.ratings_applied
          ? 'Standings and the bracket will update. Ireland ratings already applied for this match are not recalculated.'
          : 'This replaces the saved result and updates standings / the next round.',
        confirmLabel: 'Save correction',
      }).then((ok) => {
        if (ok) scoreMut.mutate({ match: matchToSave, form: formToSave })
      })
      return
    }
    scoreMut.mutate({ match: matchToSave, form: formToSave })
  }

  /** Tap once to select; tap the same team again to save (desk-runner speed). */
  const pickScoreWinner = (teamId: string) => {
    if (!teamId) return
    if (
      scoreForm.winner_id === teamId &&
      (scoreForm.status === 'COMPLETED' || scoreForm.status === 'WALKOVER')
    ) {
      saveScore()
      return
    }
    setScoreForm({
      ...scoreForm,
      winner_id: teamId,
      status: scoreForm.status === 'WALKOVER' ? 'WALKOVER' : 'COMPLETED',
    })
    setScoreError('')
  }

  const moveMut = useMutation({
    mutationFn: async ({
      matchId,
      data,
    }: {
      matchId: string
      data: Record<string, unknown>
      silent?: boolean
    }) => (await tournamentApi.moveMatch(matchId, data)).data as Match,
    onMutate: async (vars) => {
      void hapticLight()
      setMoveMatch(null)
      if (vars.data?.notify_only) {
        showToast('Emailing players…')
        return { prevMatches: undefined }
      }
      deskSyncGenRef.current += 1
      deskPollPausedRef.current = true
      await qc.cancelQueries({ queryKey: ['org-matches', slug] })
      const prevMatches = qc.getQueryData<Match[]>(['org-matches', slug])
      qc.setQueryData<Match[]>(['org-matches', slug], (old) =>
        (old || []).map((m) => {
          if (m.id !== vars.matchId) return m
          return {
            ...m,
            ...(vars.data.court_number !== undefined
              ? { court_number: vars.data.court_number as number | null }
              : {}),
            ...(vars.data.court_name !== undefined
              ? { court_name: vars.data.court_name as string | null }
              : {}),
            ...(vars.data.scheduled_start !== undefined
              ? { scheduled_start: vars.data.scheduled_start as string | null }
              : {}),
            ...(vars.data.status !== undefined
              ? { status: String(vars.data.status) }
              : {}),
          }
        }),
      )
      showToast('Updating…')
      return { prevMatches }
    },
    onSuccess: (data, vars) => {
      if (data?.id) {
        qc.setQueryData(['org-matches', slug], (old) => patchMatchInOrgList(old, data))
      }
      if (vars.data?.notify_only) {
        deskPollPausedRef.current = false
      } else {
        // Keep poll paused until soft refresh so stale frames don’t wipe the optimistic move
        softRefreshAfterScore()
      }
      if (!vars.silent) {
        if (vars.data?.notify_only) {
          showToast('Players emailed')
        } else if (
          vars.data?.court_number != null ||
          vars.data?.scheduled_start !== undefined
        ) {
          showToast('Court / time updated')
        } else {
          showToast('Updated')
        }
      }
    },
    onError: (e: unknown, _vars, ctx) => {
      deskPollPausedRef.current = false
      if (ctx?.prevMatches !== undefined) {
        qc.setQueryData(['org-matches', slug], ctx.prevMatches)
      }
      showToast(apiErrorMessage(e, 'Could not update match'))
    },
  })

  const checkInMut = useMutation({
    mutationFn: ({ teamId, present }: { teamId: string; present: boolean }) =>
      tournamentApi.checkIn(tid!, teamId, {
        player1_present: present,
        player2_present: present,
      }),
    onMutate: async (vars) => {
      void hapticLight()
      await qc.cancelQueries({ queryKey: ['org-teams', tid] })
      const prev = qc.getQueryData<TournamentTeam[]>(['org-teams', tid])
      qc.setQueryData<TournamentTeam[]>(['org-teams', tid], (old) =>
        (old || []).map((t) => (t.id === vars.teamId ? { ...t, checked_in: vars.present } : t)),
      )
      return { prev }
    },
    onSuccess: (_data, vars) => {
      qc.invalidateQueries({ queryKey: ['org-teams'] })
      qc.invalidateQueries({ queryKey: ['manage-dashboard'] })
      showToast(vars.present ? 'Checked in' : 'Undone')
    },
    onError: (e: unknown, _vars, ctx) => {
      if (ctx?.prev) qc.setQueryData(['org-teams', tid], ctx.prev)
      showToast(apiErrorMessage(e, 'Check-in failed'))
    },
  })

  const answerFulfillMut = useMutation({
    mutationFn: ({
      teamId,
      fieldId,
      slot,
      fulfilled,
    }: {
      teamId: string
      fieldId: string
      slot?: number | null
      fulfilled: boolean
    }) =>
      tournamentApi.setAnswerFulfillment(tid!, teamId, {
        field_id: fieldId,
        slot: slot ?? null,
        fulfilled,
      }),
    onMutate: async (vars) => {
      void hapticLight()
      await qc.cancelQueries({ queryKey: ['org-teams', tid] })
      const prev = qc.getQueryData<TournamentTeam[]>(['org-teams', tid])
      qc.setQueryData<TournamentTeam[]>(['org-teams', tid], (old) =>
        (old || []).map((t) => {
          if (t.id !== vars.teamId) return t
          return {
            ...t,
            custom_answers: (t.custom_answers || []).map((a) => {
              const sameField = a.field_id === vars.fieldId
              const sameSlot =
                vars.slot == null
                  ? a.scope === 'team' || a.slot == null
                  : Number(a.slot) === Number(vars.slot)
              if (!sameField || !sameSlot) return a
              return {
                ...a,
                fulfilled: vars.fulfilled,
                fulfilled_at: vars.fulfilled ? new Date().toISOString() : null,
              }
            }),
          }
        }),
      )
      return { prev }
    },
    onSuccess: (_data, vars) => {
      qc.invalidateQueries({ queryKey: ['org-teams'] })
      showToast(vars.fulfilled ? 'Marked done' : 'Unchecked')
    },
    onError: (e: unknown, _vars, ctx) => {
      if (ctx?.prev) qc.setQueryData(['org-teams', tid], ctx.prev)
      showToast(apiErrorMessage(e, 'Could not update'))
    },
  })

  const reminderSettingsMut = useMutation({
    mutationFn: (payload: {
      reminders_enabled: boolean
      reminder_subject: string | null
      reminder_body: string | null
      quiet?: boolean
    }) => {
      const { quiet: _quiet, ...data } = payload
      return tournamentApi.update(tid!, data)
    },
    onSuccess: (_res, vars) => {
      // Keep the editor on what we just saved — don't wait for refetch (avoids wipe)
      setReminderDraft({
        enabled: vars.reminders_enabled,
        subject: vars.reminder_subject || DEFAULT_REMINDER_SUBJECT,
        body: vars.reminder_body || DEFAULT_REMINDER_BODY,
      })
      setReminderDirty(false)
      qc.invalidateQueries({ queryKey: ['tournament', slug] })
      qc.invalidateQueries({ queryKey: ['manage-dashboard'] })
      if (!vars.quiet) showToast('Reminder settings saved')
    },
    onError: (e: unknown) => showToast(apiErrorMessage(e, 'Could not save reminder settings')),
  })

  const remindMut = useMutation({
    mutationFn: async (opts?: { resend?: boolean }) => {
      // Persist unsaved copy/toggle before sending so the email matches the form
      if (reminderDirty && tid) {
        const subject = reminderDraft.subject.trim() || DEFAULT_REMINDER_SUBJECT
        const body = reminderDraft.body.trim() || DEFAULT_REMINDER_BODY
        await tournamentApi.update(tid, {
          reminders_enabled: reminderDraft.enabled,
          reminder_subject: subject,
          reminder_body: body,
        })
        setReminderDraft((s) => ({ ...s, subject, body }))
        setReminderDirty(false)
        qc.invalidateQueries({ queryKey: ['tournament', slug] })
      }
      return tournamentApi.sendReminders(tid!, { resend: !!opts?.resend })
    },
    onSuccess: (res) => {
      const d = res.data
      if (d.sent > 0) {
        showToast(`Reminder sent to ${d.sent} player${d.sent === 1 ? '' : 's'}`)
      } else if (d.failed > 0) {
        showToast('Could not send reminders - check that email (Resend) is configured')
      } else {
        showToast('Everyone eligible already got a reminder')
      }
    },
    onError: (e: unknown) => showToast(apiErrorMessage(e, 'Could not send reminders')),
  })

  useEffect(() => {
    if (!tournamentDetail || reminderDirty) return
    setReminderDraft({
      enabled: tournamentDetail.reminders_enabled !== false,
      subject: tournamentDetail.reminder_subject || DEFAULT_REMINDER_SUBJECT,
      body: tournamentDetail.reminder_body || DEFAULT_REMINDER_BODY,
    })
  }, [
    tournamentDetail?.id,
    tournamentDetail?.reminders_enabled,
    tournamentDetail?.reminder_subject,
    tournamentDetail?.reminder_body,
    reminderDirty,
  ])

  const saveReminderDraft = (next?: Partial<typeof reminderDraft>, quiet = false) => {
    const draft = {
      enabled: next?.enabled ?? reminderDraft.enabled,
      subject: next?.subject ?? reminderDraft.subject,
      body: next?.body ?? reminderDraft.body,
    }
    const subject = draft.subject.trim() || DEFAULT_REMINDER_SUBJECT
    const body = draft.body.trim() || DEFAULT_REMINDER_BODY
    reminderSettingsMut.mutate({
      reminders_enabled: draft.enabled,
      reminder_subject: subject,
      reminder_body: body,
      quiet,
    })
  }

  const insertReminderToken = (token: string, field: 'subject' | 'body') => {
    setReminderDirty(true)
    setReminderDraft((s) => {
      const current = field === 'subject' ? s.subject : s.body
      const sep = !current || current.endsWith(' ') || current.endsWith('\n') ? '' : ' '
      const nextVal = `${current}${sep}${token}`
      if (field === 'subject') {
        return { ...s, subject: nextVal.slice(0, 120) }
      }
      return { ...s, body: nextVal.slice(0, 4000) }
    })
  }

  const restoreReminderDefaults = () => {
    setReminderDirty(true)
    setReminderDraft((s) => ({
      ...s,
      subject: DEFAULT_REMINDER_SUBJECT,
      body: DEFAULT_REMINDER_BODY,
    }))
  }

  const bulkEmailMut = useMutation({
    mutationFn: () =>
      tournamentApi.emailEntrants(tid!, {
        subject: bulkEmail.subject.trim(),
        body: bulkEmail.body.trim(),
        paid_only: bulkEmail.paidOnly,
      }),
    onSuccess: (res) => {
      const d = res.data
      setBulkEmail({ subject: '', body: '', paidOnly: true })
      if (d.sent > 0) {
        showToast(
          `Emailed ${d.sent} player${d.sent === 1 ? '' : 's'}${
            d.failed > 0 ? ` · ${d.failed} failed` : ''
          }`,
        )
      } else if (d.failed > 0) {
        showToast('Could not send - check that email (Resend) is configured')
      } else {
        showToast('No recipients')
      }
    },
    onError: (e: unknown) => showToast(apiErrorMessage(e, 'Could not email entrants')),
  })

  const collectFeeMut = useMutation({
    mutationFn: (teamId: string) => tournamentApi.markFeeCollected(tid!, teamId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['org-teams'] })
      qc.invalidateQueries({ queryKey: ['manage-dashboard'] })
      showToast('Marked as paid')
    },
    onError: (e: unknown) => showToast(apiErrorMessage(e, 'Could not mark as paid')),
  })

  const teamGenderMut = useMutation({
    mutationFn: ({ teamId, gender }: { teamId: string; gender: string | null }) =>
      tournamentApi.updateTeam(tid!, teamId, { gender }),
    onMutate: async ({ teamId, gender }) => {
      await qc.cancelQueries({ queryKey: ['org-teams', tid] })
      const prev = qc.getQueryData<TournamentTeam[]>(['org-teams', tid])
      qc.setQueryData<TournamentTeam[]>(['org-teams', tid], (old) =>
        (old || []).map((t) => (t.id === teamId ? { ...t, gender } : t)),
      )
      return { prev }
    },
    onError: (e: unknown, _vars, ctx) => {
      if (ctx?.prev) qc.setQueryData(['org-teams', tid], ctx.prev)
      showToast(apiErrorMessage(e, 'Could not update gender'))
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ['org-teams'] })
    },
  })

  const withdrawMut = useMutation({
    mutationFn: (teamId: string) => tournamentApi.withdrawTeam(tid!, teamId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['org-teams'] })
      qc.invalidateQueries({ queryKey: ['manage-dashboard'] })
      qc.invalidateQueries({ queryKey: ['tournament', slug] })
      showToast(isSingles ? 'Player withdrawn' : 'Team withdrawn')
    },
    onError: (e: unknown) => showToast(apiErrorMessage(e, 'Could not withdraw')),
  })

  const copyInviteCode = async () => {
    if (!inviteCode) return
    try {
      await navigator.clipboard.writeText(inviteCode)
      setCodeCopied(true)
      window.setTimeout(() => setCodeCopied(false), 1600)
    } catch {
      window.prompt('Copy this code', inviteCode)
    }
  }

  const fixturesExist = matches.length > 0
  const paidCount = active?.paid_registrations ?? 0
  const maxTeams = active?.tournament.max_teams ?? 0
  const orgTeams: TournamentTeam[] = teams

  useEffect(() => {
    if (!active) return
    setOrgPanel(defaultOrgPanel(active.tournament.status, fixturesExist))
  }, [active?.tournament.id]) // eslint-disable-line react-hooks/exhaustive-deps

  // Busy day: open matches first when switching into a live / drawn event
  useEffect(() => {
    if (!active) return
    setMatchFilter(
      active.tournament.status === 'LIVE' || fixturesExist ? 'active' : 'all',
    )
  }, [active?.tournament.id]) // eslint-disable-line react-hooks/exhaustive-deps

  const paymentBucket = (team: TournamentTeam): 'paid' | 'owing' | 'other' => {
    if (team.payment_status === 'PENDING' || team.payment_status === 'FAILED') return 'owing'
    if (team.payment_status === 'PAID' && team.payment_via === 'pay_on_arrival') return 'owing'
    if (team.payment_status === 'PAID') return 'paid'
    return 'other'
  }

  const paymentCounts = useMemo(() => {
    let paid = 0
    let owing = 0
    let collect = 0
    let incomplete = 0
    let withdrawn = 0
    for (const t of orgTeams) {
      if (t.withdrawn) {
        withdrawn += 1
        continue
      }
      if (t.payment_status === 'PENDING' || t.payment_status === 'FAILED') {
        owing += 1
        incomplete += 1
      } else if (t.payment_status === 'PAID' && t.payment_via === 'pay_on_arrival') {
        owing += 1
        collect += 1
      } else if (t.payment_status === 'PAID') {
        paid += 1
      }
    }
    const active = orgTeams.length - withdrawn
    return { paid, owing, collect, incomplete, withdrawn, total: active }
  }, [orgTeams])

  const unpaidCount = paymentCounts.incomplete

  const filteredTeams = useMemo(() => {
    const needle = entriesQuery.trim().toLowerCase()
    const list = orgTeams.filter((t) => {
      if (paymentFilter === 'withdrawn') {
        if (!t.withdrawn) return false
      } else {
        if (t.withdrawn) return false
        if (paymentFilter !== 'all' && paymentBucket(t) !== paymentFilter) return false
      }
      if (entriesCheckInFilter === 'in' && !t.checked_in) return false
      if (entriesCheckInFilter === 'out' && t.checked_in) return false
      if (!needle) return true
      const hay = [t.name, ...(t.player_names || []), t.university_short || '', t.payment_status || '']
        .join(' ')
        .toLowerCase()
      return hay.includes(needle)
    })

    list.sort((a, b) => {
      if (paymentFilter === 'withdrawn') {
        const aTs = a.withdrawn_at
          ? new Date(a.withdrawn_at).getTime()
          : a.created_at
            ? new Date(a.created_at).getTime()
            : 0
        const bTs = b.withdrawn_at
          ? new Date(b.withdrawn_at).getTime()
          : b.created_at
            ? new Date(b.created_at).getTime()
            : 0
        if (aTs !== bTs) return bTs - aTs
        return a.name.localeCompare(b.name)
      }
      if (entriesSort === 'name') {
        const byName = a.name.localeCompare(b.name)
        if (byName !== 0) return byName
      } else {
        const aTs = a.created_at ? new Date(a.created_at).getTime() : 0
        const bTs = b.created_at ? new Date(b.created_at).getTime() : 0
        const byTime = entriesSort === 'oldest' ? aTs - bTs : bTs - aTs
        if (byTime !== 0) return byTime
        const byName = a.name.localeCompare(b.name)
        if (byName !== 0) return byName
      }
      const rank = (t: TournamentTeam) => {
        if (t.payment_status === 'PENDING' || t.payment_status === 'FAILED') return 0
        if (t.payment_status === 'PAID' && t.payment_via === 'pay_on_arrival') return 1
        if (t.payment_status === 'PAID') return 2
        return 3
      }
      return rank(a) - rank(b)
    })
    return list
  }, [orgTeams, paymentFilter, entriesCheckInFilter, entriesQuery, entriesSort])

  const checkInPool = useMemo(
    () => orgTeams.filter((t) => t.payment_status === 'PAID' && !t.withdrawn),
    [orgTeams],
  )
  /** Paid entries that will actually enter the draw (complete doubles only). */
  const drawPaidTeams = useMemo(
    () =>
      orgTeams.filter((t) => {
        if (t.payment_status !== 'PAID' || t.withdrawn) return false
        if (!isSingles && (t.player_names?.length || 0) < 2) return false
        return true
      }),
    [orgTeams, isSingles],
  )
  const checkedInCount = checkInPool.filter((t) => t.checked_in).length
  const awaitingCheckInCount = checkInPool.length - checkedInCount
  const checkInRows = useMemo(() => {
    const q = checkInQuery.trim().toLowerCase()
    return [...checkInPool]
      .sort((a, b) => {
        if (a.checked_in !== b.checked_in) return a.checked_in ? 1 : -1
        return a.name.localeCompare(b.name)
      })
      .filter((t) => {
        if (checkInFilter === 'in' && !t.checked_in) return false
        if (checkInFilter === 'out' && t.checked_in) return false
        if (!q) return true
        const hay = `${t.name} ${(t.player_names || []).join(' ')}`.toLowerCase()
        return hay.includes(q)
      })
  }, [checkInPool, checkInFilter, checkInQuery])

  /** Desk pulse: progress + anything that needs a fix. */
  const dayOps = useMemo(() => {
    const done = matches.filter(
      (m) => m.status === 'COMPLETED' || m.status === 'WALKOVER',
    ).length
    const pendingConfirm = matches.filter((m) => m.status === 'AWAITING_CONFIRM')
    const needsCourt = matches.filter(
      (m) =>
        (m.status === 'LIVE' || m.status === 'CALLED' || m.status === 'AWAITING_CONFIRM') &&
        m.court_number == null &&
        m.team_a_id &&
        m.team_b_id,
    )
    // Only group fixtures missing teams need admin action — KO/Plate slots
    // fill automatically when the previous round is scored.
    const waitingTeams = matches.filter(
      (m) =>
        m.stage === 'GROUP' &&
        (m.status === 'SCHEDULED' || m.status === 'CALLED' || m.status === 'LIVE') &&
        (!m.team_a_id || !m.team_b_id),
    )
    const playable = (m: Match) => !!(m.team_a_id && m.team_b_id)
    const open = matches.filter(
      (m) =>
        playable(m) &&
        (m.status === 'SCHEDULED' ||
          m.status === 'CALLED' ||
          m.status === 'LIVE' ||
          m.status === 'AWAITING_CONFIRM'),
    ).length
    const collectFees = orgTeams.filter(
      (t) => t.payment_status === 'PAID' && t.payment_via === 'pay_on_arrival' && !t.withdrawn,
    )
    const attention: Array<{
      id: string
      label: string
      detail: string
      kind: 'move' | 'checkin' | 'entries'
      match?: Match
    }> = []

    // Player-submitted scores get their own Control board — don't repeat them here.
    for (const m of needsCourt) {
      attention.push({
        id: `court-${m.id}`,
        label: 'Needs court',
        detail: `${m.team_a_name || 'TBD'} vs ${m.team_b_name || 'TBD'}`,
        kind: 'move',
        match: m,
      })
    }
    for (const m of waitingTeams.slice(0, 4)) {
      attention.push({
        id: `teams-${m.id}`,
        label: 'Waiting on teams',
        detail: `${knockoutRoundLabel(m.round, m.stage)} · ${courtLabel(m.court_name, m.court_number)}`,
        kind: 'move',
        match: m,
      })
    }
    // Once results are in, everyone who matters has turned up
    if (done === 0 && awaitingCheckInCount > 0 && (active?.tournament.status === 'LIVE' || fixturesExist)) {
      attention.push({
        id: 'checkin',
        label: 'Check-in',
        detail: `${awaitingCheckInCount} still out`,
        kind: 'checkin',
      })
    }
    if (collectFees.length > 0) {
      attention.push({
        id: 'fees',
        label: 'Collect fees',
        detail: `${collectFees.length} at venue`,
        kind: 'entries',
      })
    }

    const attentionTotal = attention.length + pendingConfirm.length
    return {
      done,
      open,
      pendingConfirm: pendingConfirm.length,
      pendingMatches: pendingConfirm,
      total: matches.length,
      attention: attention.slice(0, 6),
      attentionTotal,
      allClear: attentionTotal === 0 && matches.length > 0,
    }
  }, [
    matches,
    orgTeams,
    awaitingCheckInCount,
    active?.tournament.status,
    fixturesExist,
  ])

  const prevPendingConfirm = useRef<number | null>(null)
  useEffect(() => {
    const n = dayOps.pendingConfirm
    if (orgPanel !== 'day-of') {
      prevPendingConfirm.current = n
      return
    }
    if (prevPendingConfirm.current == null) {
      prevPendingConfirm.current = n
      return
    }
    if (n > prevPendingConfirm.current) {
      const added = n - prevPendingConfirm.current
      showToast(
        added === 1
          ? 'Player submitted a score — confirm it above'
          : `${added} player scores waiting — confirm above`,
      )
    }
    prevPendingConfirm.current = n
  }, [dayOps.pendingConfirm, orgPanel])

  /** One card per court for live/called, or SCHEDULED within 15 mins of tip-off. */
  const courtsideNow = useMemo(() => {
    type Slot = { courtKey: string; label: string; match: Match; kind: 'live' | 'called' | 'next' }
    const byCourt = new Map<number, Match[]>()
    const unassigned: Match[] = []
    for (const m of matches) {
      if (!m.team_a_id || !m.team_b_id) continue
      if (!isCourtsideRelevant(m, nowMs)) continue
      if (m.court_number == null) {
        if (isActiveOnCourt(m.status)) unassigned.push(m)
        continue
      }
      const list = byCourt.get(m.court_number) || []
      list.push(m)
      byCourt.set(m.court_number, list)
    }
    // Same order as TV: live play → called → confirm → imminent scheduled
    const pick = (list: Match[]): Match | null =>
      list.find((m) => m.status === 'LIVE') ||
      list.find((m) => m.status === 'CALLED') ||
      list.find((m) => m.status === 'AWAITING_CONFIRM') ||
      list.filter((m) => m.status === 'SCHEDULED').sort(sortByScheduledStart)[0] ||
      null

    const slots: Slot[] = []
    for (const num of Array.from(byCourt.keys()).sort((a, b) => a - b)) {
      const m = pick(byCourt.get(num) || [])
      if (!m) continue
      const kind =
        m.status === 'LIVE'
          ? 'live'
          : m.status === 'CALLED' || m.status === 'AWAITING_CONFIRM'
            ? 'called'
            : 'next'
      slots.push({
        courtKey: `c-${num}`,
        label: courtLabel(m.court_name, m.court_number),
        match: m,
        kind,
      })
    }
    // Whoever is due first comes first, so the next score to collect is on top.
    slots.sort(
      (a, b) =>
        (a.match.scheduled_start || '').localeCompare(b.match.scheduled_start || '') ||
        (a.match.court_number || 0) - (b.match.court_number || 0),
    )
    for (const m of unassigned) {
      slots.push({
        courtKey: `u-${m.id}`,
        label: 'Needs court',
        match: m,
        kind: m.status === 'LIVE' ? 'live' : 'called',
      })
    }
    return slots
  }, [matches, nowMs])

  const courtsideTitle = useMemo(() => {
    if (courtsideNow.some((s) => s.kind === 'live' || s.kind === 'called')) return 'On court'
    if (courtsideNow.some((s) => isDue(s.match, nowMs))) return 'On court'
    if (courtsideNow.length > 0) return 'Up next'
    return 'Courts'
  }, [courtsideNow, nowMs])

  const paymentLabel = (team: TournamentTeam) => {
    if (team.payment_via === 'pay_on_arrival') return 'Not paid · venue'
    if (team.payment_via === 'collected_on_arrival') return 'Paid · in person'
    if (team.payment_via === 'free_entry') return 'Free'
    if (team.payment_via === 'online' || team.payment_via === 'demo_payment') return 'Paid · online'
    if (team.payment_status === 'PENDING') return 'Not paid · checkout'
    if (team.payment_status === 'PAID') return 'Paid'
    if (team.payment_status === 'FAILED') return 'Payment failed'
    if (team.payment_status === 'CANCELLED') return 'Cancelled'
    return team.payment_status || '-'
  }

  const paymentBadgeClass = (team: TournamentTeam) => {
    const bucket = paymentBucket(team)
    if (bucket === 'owing') return 'badge badge-warn'
    if (bucket === 'paid') return 'badge badge-open'
    return 'badge badge-draft'
  }
  const drawPreview = useMemo(() => {
    if (!active) return null
    return previewDraw({
      // Use entries that will actually enter the draw (complete paid only).
      teamCount: drawPaidTeams.length,
      groupSize: tournamentDetail?.group_size ?? 4,
      teamsAdvancePerGroup: tournamentDetail?.teams_advance_per_group ?? 2,
      format: activeFormat,
      enablePlate: !!tournamentDetail?.enable_plate,
      championshipSize: tournamentDetail?.championship_size ?? 16,
      plateSize: tournamentDetail?.plate_size ?? 16,
      socialRounds: tournamentDetail?.social_rounds ?? active.tournament.social_rounds ?? 8,
      courts:
        tournamentDetail?.number_of_courts ??
        active.tournament.number_of_courts ??
        4,
    })
  }, [
    active,
    drawPaidTeams.length,
    tournamentDetail?.group_size,
    tournamentDetail?.teams_advance_per_group,
    tournamentDetail?.enable_plate,
    tournamentDetail?.championship_size,
    tournamentDetail?.plate_size,
    tournamentDetail?.social_rounds,
    tournamentDetail?.number_of_courts,
    activeFormat,
  ])
  const incompleteDoubles = !isSingles
    ? orgTeams.filter(
        (team) =>
          team.payment_status === 'PAID' &&
          !team.withdrawn &&
          (team.needs_partner || (team.players?.length || team.player_names?.length || 0) < 2),
      ).length
    : 0
  const socialFormat =
    activeFormat === 'AMERICANO' || activeFormat === 'MEXICANO'
  const minGenerate = socialFormat ? 4 : 2
  const canOpenGenerate = paidCount >= minGenerate
  const generateBlockedReason = (() => {
    if (paidCount < minGenerate) {
      return `Need at least ${minGenerate} paid ${isSingles || socialFormat ? 'players' : 'teams'} to generate (you have ${paidCount}).`
    }
    if (incompleteDoubles > 0) {
      return `${incompleteDoubles} paid team${incompleteDoubles === 1 ? ' is' : 's are'} missing a partner. Open Edit on those entries to add their email, or ask the captain to add one.`
    }
    if (drawPreview && !drawPreview.ok) {
      return drawPreview.error || 'Draw settings look invalid - check group / Cup & Shield sizes in Edit.'
    }
    return null
  })()
  const eventStartedClock = !!(
    active &&
    eventHasStarted(active.tournament.event_date, active.tournament.start_time)
  )
  const canAddTeams =
    !!active &&
    active.tournament.status !== 'COMPLETED' &&
    active.tournament.status !== 'CANCELLED' &&
    active.tournament.status !== 'LIVE' &&
    !eventStartedClock &&
    !fixturesExist
  const canReopenRegistration =
    !!active &&
    active.tournament.status === 'REGISTRATION_CLOSED' &&
    !eventStartedClock
  const canRedraw =
    !!active &&
    fixturesExist &&
    active.tournament.status !== 'COMPLETED' &&
    active.tournament.status !== 'CANCELLED' &&
    !!canOpenGenerate
  const canMarkDone =
    !!active &&
    active.tournament.status !== 'COMPLETED' &&
    active.tournament.status !== 'CANCELLED' &&
    active.tournament.status !== 'DRAFT' &&
    (active.tournament.status === 'LIVE' || (fixturesExist && eventStartedClock))
  const daysToEvent = active ? calendarDaysFromToday(active.tournament.event_date) : null
  const showRemindersSection =
    !!active &&
    active.tournament.status !== 'CANCELLED' &&
    active.tournament.status !== 'COMPLETED' &&
    active.tournament.status !== 'DRAFT' &&
    daysToEvent != null &&
    daysToEvent >= 0
  const canSendRemindersNow = showRemindersSection && daysToEvent != null && daysToEvent <= 1
  const remindersEnabled = reminderDraft.enabled
  const reminderPreviewWhen = active
    ? `${formatDate(active.tournament.event_date, { weekday: 'short', day: 'numeric', month: 'short' })} · ${formatTime(active.tournament.start_time)}`
    : ''
  const reminderPreviewWhere = active
    ? `${active.tournament.venue}, ${active.tournament.location}`
    : ''
  const reminderPreviewSchedule = fixturesExist
    ? '· 10:00 · Court 1 · vs Example Team (Group A)'
    : 'Schedule TBC — check the app for updates.'
  const reminderPreviewSlug = active?.tournament.slug || 'your-event'
  const reminderPreviewMap = {
    name: 'Aoife',
    event: active?.tournament.name || 'Event',
    when: reminderPreviewWhen,
    venue: reminderPreviewWhere,
    schedule: reminderPreviewSchedule,
    time: fixturesExist ? '10:00' : formatTime(active?.tournament.start_time),
    app: APP_STORE_URL,
    format: `https://www.studentpadel.ie/t/${reminderPreviewSlug}#tour-rules`,
    fixtures: `https://www.studentpadel.ie/t/${reminderPreviewSlug}/fixtures`,
    rules: 'https://www.studentpadel.ie/padel-rules',
  }
  const applyReminderPreview = (raw: string) =>
    raw
      .replaceAll('{name}', reminderPreviewMap.name)
      .replaceAll('{event}', reminderPreviewMap.event)
      .replaceAll('{when}', reminderPreviewMap.when)
      .replaceAll('{venue}', reminderPreviewMap.venue)
      .replaceAll('{schedule}', reminderPreviewMap.schedule)
      .replaceAll('{time}', reminderPreviewMap.time)
      .replaceAll('{format}', reminderPreviewMap.format)
      .replaceAll('{fixtures}', reminderPreviewMap.fixtures)
      .replaceAll('{rules}', reminderPreviewMap.rules)
      .replaceAll('{app}', reminderPreviewMap.app)
  const reminderSubjectForPreview =
    reminderDraft.subject.trim() || DEFAULT_REMINDER_SUBJECT
  const reminderBodyForPreview = reminderDraft.body.trim() || DEFAULT_REMINDER_BODY
  const reminderIsDefault =
    reminderSubjectForPreview === DEFAULT_REMINDER_SUBJECT &&
    reminderBodyForPreview === DEFAULT_REMINDER_BODY

  const courtColumns = useMemo(() => {
    const fromConfig = (tournamentDetail?.courts || [])
      .slice()
      .sort((a, b) => a.number - b.number)
      .map((c) => ({ number: c.number, name: c.name }))
    if (fromConfig.length) return fromConfig
    const set = new Set<number>()
    for (const m of matches) {
      if (m.court_number != null) set.add(m.court_number)
    }
    return Array.from(set)
      .sort((a, b) => a - b)
      .map((n) => ({ number: n, name: `Court ${n}` }))
  }, [tournamentDetail?.courts, matches])

  const courtNumbers = useMemo(() => courtColumns.map((c) => c.number), [courtColumns])

  const filteredMatches = useMemo(() => {
    const stageRank = (stage: string) =>
      stage === 'KNOCKOUT'
        ? 0
        : stage === 'PLATE'
          ? 1
          : stage === 'GROUP'
            ? 2
            : stage === 'SOCIAL'
              ? 2
              : 3
    const sorted = [...matches].sort((a, b) => {
      const sr = stageRank(a.stage) - stageRank(b.stage)
      if (sr !== 0) return sr
      return sortByScheduledStart(a, b)
    })
    const bothTeams = (m: Match) => !!(m.team_a_id && m.team_b_id)
    return sorted.filter((m) => {
      if (courtFilter !== 'all' && String(m.court_number) !== courtFilter) return false
      if (matchFilter === 'now') {
        if (!bothTeams(m)) return false
        return isCourtsideRelevant(m, nowMs)
      }
      if (matchFilter === 'upcoming') {
        return m.status === 'SCHEDULED' && bothTeams(m)
      }
      if (matchFilter === 'active') {
        // Playable open matches only — hide empty SF/Final slots until seeded
        return (
          bothTeams(m) &&
          (m.status === 'SCHEDULED' ||
            m.status === 'CALLED' ||
            m.status === 'LIVE' ||
            m.status === 'AWAITING_CONFIRM')
        )
      }
      if (matchFilter === 'done') {
        return m.status === 'COMPLETED' || m.status === 'WALKOVER' || m.status === 'CANCELLED'
      }
      return true
    })
  }, [matches, courtFilter, matchFilter, nowMs])

  const hasKnockoutMatches = matches.some((m) => m.stage === 'KNOCKOUT' || m.stage === 'PLATE')
  const championshipMatches = matches.filter((m) => m.stage === 'KNOCKOUT')
  const plateMatches = matches.filter((m) => m.stage === 'PLATE')
  const swappableBracketTeams = useMemo(() => {
    const map = new Map<string, { id: string; name: string; path: string }>()
    for (const m of matches) {
      if (m.stage !== 'KNOCKOUT' && m.stage !== 'PLATE') continue
      if (m.status !== 'SCHEDULED' && m.status !== 'CALLED') continue
      const path = m.stage === 'PLATE' ? 'Shield' : 'Cup'
      if (m.team_a_id) {
        map.set(m.team_a_id, {
          id: m.team_a_id,
          name: m.team_a_name || 'Team',
          path,
        })
      }
      if (m.team_b_id) {
        map.set(m.team_b_id, {
          id: m.team_b_id,
          name: m.team_b_name || 'Team',
          path,
        })
      }
    }
    return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name))
  }, [matches])
  const groupMatches = useMemo(() => matches.filter((m) => m.stage === 'GROUP'), [matches])
  const groupsFinished =
    groupMatches.length > 0 &&
    groupMatches.every(
      (m) =>
        m.status === 'COMPLETED' || m.status === 'WALKOVER' || m.status === 'CANCELLED',
    )
  const knockoutSeatsEmpty =
    hasKnockoutMatches &&
    matches
      .filter((m) => m.stage === 'KNOCKOUT' || m.stage === 'PLATE')
      .every((m) => !m.team_a_id && !m.team_b_id)
  const needsKnockoutSeed = groupsFinished && knockoutSeatsEmpty

  const socialMatches = useMemo(() => matches.filter((m) => m.stage === 'SOCIAL'), [matches])
  const socialRoundNums = useMemo(() => {
    const nums = new Set<number>()
    for (const m of socialMatches) {
      const raw = (m.round || '').replace(/^ROUND_/i, '')
      const n = Number(raw)
      if (Number.isFinite(n) && n > 0) nums.add(n)
    }
    return [...nums].sort((a, b) => a - b)
  }, [socialMatches])
  const currentSocialRound = socialRoundNums.length ? Math.max(...socialRoundNums) : 0
  const plannedSocialRounds =
    tournamentDetail?.social_rounds || active?.tournament.social_rounds || 8
  const currentSocialRoundMatches = useMemo(
    () => socialMatches.filter((m) => m.round === `ROUND_${currentSocialRound}`),
    [socialMatches, currentSocialRound],
  )
  const currentSocialRoundDone =
    currentSocialRoundMatches.length > 0 &&
    currentSocialRoundMatches.every(
      (m) =>
        m.status === 'COMPLETED' || m.status === 'WALKOVER' || m.status === 'CANCELLED',
    )
  const canGenerateMexicanoNext =
    activeFormat === 'MEXICANO' &&
    currentSocialRound > 0 &&
    currentSocialRound < plannedSocialRounds &&
    currentSocialRoundDone

  useEffect(() => {
    if (matchView === 'bracket' && !hasKnockoutMatches) {
      setMatchView('list')
    }
  }, [matchView, hasKnockoutMatches])

  // Once knockout is live, prefer the Draw view for scoring (once per tournament)
  useEffect(() => {
    if (!hasKnockoutMatches || bracketPreferred.current) return
    if (!isKnockoutActive(matches)) return
    bracketPreferred.current = true
    setMatchView('bracket')
    setMatchFilter('all')
  }, [hasKnockoutMatches, matches])

  const openScore = (m: Match) => {
    if (!m.team_a_id || !m.team_b_id) return
    setScoreError('')
    setScoreMatch(m)
    const defaultStatus =
      m.status === 'COMPLETED' || m.status === 'WALKOVER'
        ? m.status
        : 'COMPLETED'
    setScoreForm({
      set1_a: m.score?.set1_a ?? 0,
      set1_b: m.score?.set1_b ?? 0,
      set2_a: m.score?.set2_a ?? 0,
      set2_b: m.score?.set2_b ?? 0,
      set3_a: m.score?.set3_a ?? 0,
      set3_b: m.score?.set3_b ?? 0,
      current_set: m.score?.current_set ?? 1,
      status: defaultStatus,
      winner_id: m.winner_id || '',
      force: !!m.ratings_applied,
    })
  }

  const scrollToCheckIn = () => {
    setOrgPanel('day-of')
    setCheckInToggle({ id: tid || '', open: true })
    window.setTimeout(() => {
      const target = document.getElementById('org-checkin')
      target?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }, 40)
  }

  const hostAlsoPlaying = !!(
    tournamentDetail?.viewer_entered || active?.tournament.viewer_entered
  )

  const openMove = (m: Match) => {
    setMoveMatch(m)
    const t = m.scheduled_start ? new Date(m.scheduled_start) : null
    const hhmm = t
      ? `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`
      : ''
    setMoveForm({
      court_number: m.court_number ?? courtNumbers[0] ?? 1,
      scheduled_time: hhmm,
    })
  }

  /** Open score sheet for any match that has both teams. */
  const scoreMatchQuick = (m: Match) => {
    openScore(m)
  }

  /**
   * Desk-runner shortcut: mark a winner with whatever scores already exist
   * (or 0–0). Bracket / standings advance the same as a full score save.
   */
  const declareWinner = (m: Match, winnerId: string) => {
    if (!m.team_a_id || !m.team_b_id || !winnerId) return
    if (winnerId !== m.team_a_id && winnerId !== m.team_b_id) return
    const winnerName =
      winnerId === m.team_a_id ? m.team_a_name || 'Team A' : m.team_b_name || 'Team B'
    const score = m.score
    const form = {
      set1_a: score?.set1_a ?? 0,
      set1_b: score?.set1_b ?? 0,
      set2_a: score?.set2_a ?? 0,
      set2_b: score?.set2_b ?? 0,
      set3_a: score?.set3_a ?? 0,
      set3_b: score?.set3_b ?? 0,
      current_set: score?.current_set ?? 1,
      status: 'COMPLETED' as string,
      winner_id: winnerId,
      force: !!m.ratings_applied,
    }
    const correcting =
      m.status === 'COMPLETED' || m.status === 'WALKOVER' || !!m.ratings_applied
    if (correcting) {
      void confirmDialog({
        title: `Mark ${winnerName} as winner?`,
        message: m.ratings_applied
          ? 'Standings and the bracket will update. Ireland ratings already applied stay as first recorded.'
          : 'This replaces the saved result and advances the winner as usual.',
        confirmLabel: `${shortTeamLabel(winnerName, 'Winner')} wins`,
      }).then((ok) => {
        if (ok) {
          scoreMut.mutate({
            match: m,
            form,
            toastOk: `${winnerName} wins — next round updated`,
          })
        }
      })
      return
    }
    scoreMut.mutate({
      match: m,
      form,
      toastOk: `${winnerName} wins — next round updated`,
    })
  }

  /** One-tap: finalise a player-submitted score waiting on the other team. */
  const confirmPendingScore = (m: Match) => {
    if (m.status !== 'AWAITING_CONFIRM' || !m.team_a_id || !m.team_b_id) {
      openScore(m)
      return
    }
    const score = m.score
    const hasSets = !!(
      score &&
      (score.set1_a ||
        score.set1_b ||
        score.set2_a ||
        score.set2_b ||
        score.set3_a ||
        score.set3_b)
    )
    let winner_id = m.winner_id || ''
    if (!winner_id && scoringMode === 'SIMPLE' && score) {
      if (score.set1_a > score.set1_b) winner_id = m.team_a_id
      else if (score.set1_b > score.set1_a) winner_id = m.team_b_id
    }
    // Nothing useful to confirm — open the sheet instead of a failing save
    if (!winner_id && !hasSets) {
      openScore(m)
      return
    }
    if (scoringMode === 'SIMPLE' && !winner_id) {
      openScore(m)
      return
    }
    scoreMut.mutate({
      match: m,
      form: {
        set1_a: score?.set1_a ?? 0,
        set1_b: score?.set1_b ?? 0,
        set2_a: score?.set2_a ?? 0,
        set2_b: score?.set2_b ?? 0,
        set3_a: score?.set3_a ?? 0,
        set3_b: score?.set3_b ?? 0,
        current_set: score?.current_set ?? 1,
        status: 'COMPLETED',
        winner_id,
        force: false,
      },
      toastOk: 'Score confirmed',
    })
  }

  const renderBulkEmailSection = (idPrefix: string) => (
    <details className="org-section org-email-panel org-bulk-email">
      <summary className="org-email-panel-summary">
        <span className="org-email-panel-title">Email entrants</span>
        <span className="muted org-email-panel-meta">Message everyone</span>
      </summary>
      <p className="muted org-bulk-email-copy">
        Message every player on the list. Replies go to your account email.
      </p>
      <div className="org-bulk-email-form">
        <div className="form-group">
          <label className="form-label" htmlFor={`${idPrefix}-subject`}>
            Subject
          </label>
          <input
            id={`${idPrefix}-subject`}
            className="form-input"
            value={bulkEmail.subject}
            onChange={(e) => setBulkEmail((s) => ({ ...s, subject: e.target.value }))}
            placeholder="e.g. Parking update"
            maxLength={120}
            enterKeyHint="next"
            autoCapitalize="sentences"
          />
        </div>
        <div className="form-group">
          <label className="form-label" htmlFor={`${idPrefix}-body`}>
            Message
          </label>
          <textarea
            id={`${idPrefix}-body`}
            className="form-input form-textarea"
            rows={4}
            value={bulkEmail.body}
            onChange={(e) => setBulkEmail((s) => ({ ...s, body: e.target.value }))}
            placeholder="Keep it short - time, venue changes, what to bring…"
            maxLength={4000}
            enterKeyHint="done"
            autoCapitalize="sentences"
          />
        </div>
        <label className="org-bulk-email-check">
          <input
            type="checkbox"
            checked={bulkEmail.paidOnly}
            onChange={(e) => setBulkEmail((s) => ({ ...s, paidOnly: e.target.checked }))}
          />
          <span>Paid entries only (recommended)</span>
        </label>
        <button
          type="button"
          className="btn btn-dark"
          disabled={
            bulkEmailMut.isPending ||
            bulkEmail.subject.trim().length < 3 ||
            bulkEmail.body.trim().length < 3
          }
          onClick={() => {
            void confirmDialog({
              title: 'Email all entrants?',
              message: bulkEmail.paidOnly
                ? 'This emails every player on a paid entry. Replies come to you.'
                : 'This emails players on paid and unfinished entries. Replies come to you.',
              confirmLabel: 'Send emails',
            }).then((ok) => {
              if (ok) bulkEmailMut.mutate()
            })
          }}
        >
          {bulkEmailMut.isPending ? 'Sending…' : 'Send to entrants'}
        </button>
      </div>
    </details>
  )

  const renderMatchActions = (m: Match, compact = false) => {
    const canScore = !!(m.team_a_id && m.team_b_id)
    const savingThis = scoreMut.isPending && scoreMut.variables?.match.id === m.id
    const movingThis = moveMut.isPending && moveMut.variables?.matchId === m.id
    const busyThis = savingThis || movingThis
    if (!canScore) {
      return (
        <div className={`org-match-actions${compact ? ' is-compact' : ''}${busyThis ? ' is-saving' : ''}`}>
          <span className="badge badge-draft">Waiting</span>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            title="Change court or time"
            disabled={busyThis}
            onClick={(e) => {
              e.stopPropagation()
              openMove(m)
            }}
          >
            {movingThis ? 'Updating…' : 'Move'}
          </button>
        </div>
      )
    }
    const locked = !!m.ratings_applied
    const done = m.status === 'COMPLETED' || m.status === 'WALKOVER' || m.status === 'CANCELLED'
    const pending = m.status === 'AWAITING_CONFIRM'
    return (
      <div
        className={`org-match-actions${compact ? ' is-compact' : ''}${busyThis ? ' is-saving' : ''}`}
        aria-busy={busyThis || undefined}
      >
        {!compact && (
          <span className={`badge ${statusBadgeClass(m.status)}`}>
            {savingThis
              ? 'Saving…'
              : m.status === 'AWAITING_CONFIRM'
                ? 'Player score'
                : m.status === 'CALLED'
                  ? 'Queued'
                  : m.status.replace(/_/g, ' ')}
          </span>
        )}
        {savingThis ? (
          <span className="org-saving-chip" role="status">
            Saving…
          </span>
        ) : null}
        {!done && !pending && !savingThis && m.stage !== 'SOCIAL' && !compact && (
          <div className="org-quick-wins" role="group" aria-label="Declare winner">
            <button
              type="button"
              className="btn btn-dark btn-sm org-quick-win"
              disabled={busyThis}
              title={`${m.team_a_name || 'Team A'} wins`}
              onClick={(e) => {
                e.stopPropagation()
                declareWinner(m, m.team_a_id!)
              }}
            >
              <span className="org-quick-win-text">
                {shortTeamLabel(m.team_a_name, 'A', compact ? 10 : 14)}
              </span>
              <span className="org-quick-win-suffix">wins</span>
            </button>
            <button
              type="button"
              className="btn btn-dark btn-sm org-quick-win"
              disabled={busyThis}
              title={`${m.team_b_name || 'Team B'} wins`}
              onClick={(e) => {
                e.stopPropagation()
                declareWinner(m, m.team_b_id!)
              }}
            >
              <span className="org-quick-win-text">
                {shortTeamLabel(m.team_b_name, 'B', compact ? 10 : 14)}
              </span>
              <span className="org-quick-win-suffix">wins</span>
            </button>
          </div>
        )}
        {!done && !savingThis && (
          <button
            type="button"
            className="btn btn-sm btn-primary org-action-btn org-score-btn"
            onClick={(e) => {
              e.stopPropagation()
              if (pending) confirmPendingScore(m)
              else scoreMatchQuick(m)
            }}
            title={pending ? 'Confirm the player-submitted score' : 'Add or edit score'}
            disabled={busyThis}
          >
            {pending ? 'Confirm' : 'Enter score'}
          </button>
        )}
        {pending && !compact && !savingThis && (
          <button
            type="button"
            className="btn btn-ghost btn-sm org-action-btn"
            disabled={busyThis}
            onClick={(e) => {
              e.stopPropagation()
              openScore(m)
            }}
            title="Change before confirming"
          >
            Edit
          </button>
        )}
        {done && !savingThis && (
          <button
            type="button"
            className="btn btn-ghost btn-sm org-action-btn"
            title={locked ? 'Correct result' : 'Edit score'}
            onClick={(e) => {
              e.stopPropagation()
              openScore(m)
            }}
          >
            {locked ? 'Fix' : 'Edit'}
          </button>
        )}
        <button
          type="button"
          className="btn btn-ghost btn-sm org-action-btn"
          title="Change court or time"
          disabled={busyThis}
          onClick={(e) => {
            e.stopPropagation()
            openMove(m)
          }}
        >
          {movingThis ? 'Updating…' : 'Move'}
        </button>
        {!compact && !done && !pending && !savingThis && (
          <button
            type="button"
            className="btn btn-ghost btn-sm org-action-btn"
            disabled={busyThis}
            title="Email players that their match is ready"
            onClick={(e) => {
              e.stopPropagation()
              moveMut.mutate({ matchId: m.id, data: { notify_only: true } })
            }}
          >
            Notify
          </button>
        )}
      </div>
    )
  }

  const checkInOpen = checkInToggle && checkInToggle.id === tid ? checkInToggle.open : dayOps.done === 0
  const checkInSection = checkInPool.length > 0 ? (
                <details
                  id="org-checkin"
                              className={`org-section org-checkin${awaitingCheckInCount > 0 ? ' needs-you' : ''}`}
                  open={checkInOpen}
                >
                  <summary
                    className="org-section-head"
                    onClick={(e) => {
                      e.preventDefault()
                      setCheckInToggle({ id: tid || '', open: !checkInOpen })
                    }}
                  >
                    <h2>Check-in</h2>
                    <span className="org-checkin-count">
                      {checkedInCount}/{checkInPool.length}
                      {awaitingCheckInCount > 0 ? ` · ${awaitingCheckInCount} out` : ' · all in'}
                    </span>
                  </summary>
                  <div className="org-checkin-toolbar">
                    <input
                      id="checkin-search"
                      className="form-input org-checkin-search"
                      type="search"
                      placeholder="Search…"
                      value={checkInQuery}
                      onChange={(e) => setCheckInQuery(e.target.value)}
                      autoComplete="off"
                      aria-label="Search check-in"
                      enterKeyHint="search"
                    />
                    <label className="org-entries-filter org-checkin-filter">
                      <span className="visually-hidden">Check-in filter</span>
                      <select
                        className="form-select"
                        value={checkInFilter}
                        onChange={(e) => setCheckInFilter(e.target.value as 'all' | 'out' | 'in')}
                        aria-label="Check-in filter"
                      >
                        <option value="out">Out ({awaitingCheckInCount})</option>
                        <option value="in">In ({checkedInCount})</option>
                        <option value="all">All</option>
                      </select>
                    </label>
                  </div>
                  <div className="org-table org-checkin-table">
                    {checkInRows.map((team) => {
                      const owesOnArrival = team.payment_via === 'pay_on_arrival'
                      return (
                        <div
                          key={team.id}
                          className={`org-row org-checkin-row${team.checked_in ? ' is-in' : ''}`}
                        >
                          <div>
                            <strong>{team.name}</strong>
                            <span>{team.player_names?.join(' / ')}</span>
                            {owesOnArrival ? (
                              <span className="badge badge-warn">Pay</span>
                            ) : null}
                          </div>
                          <div className="org-row-right org-pay-actions">
                            {team.checked_in ? (
                              <button
                                type="button"
                                className="btn btn-ghost btn-sm org-action-btn"
                                disabled={checkInMut.isPending}
                                title="Undo check-in"
                                onClick={() =>
                                  checkInMut.mutate({ teamId: team.id, present: false })
                                }
                              >
                                Undo
                              </button>
                            ) : (
                              <button
                                type="button"
                                className="btn btn-dark btn-sm org-action-btn"
                                disabled={checkInMut.isPending}
                                onClick={() => {
                                  if (owesOnArrival) {
                                    void confirmDialog({
                                      title: 'Still owes?',
                                      message: `${team.name} hasn’t paid at the venue. Check in anyway?`,
                                      confirmLabel: 'Check in',
                                    }).then((ok) => {
                                      if (ok)
                                        checkInMut.mutate({ teamId: team.id, present: true })
                                    })
                                    return
                                  }
                                  checkInMut.mutate({ teamId: team.id, present: true })
                                }}
                              >
                                In
                              </button>
                            )}
                          </div>
                        </div>
                      )
                    })}
                    {checkInRows.length === 0 && (
                      <p className="muted">
                        {checkInQuery.trim()
                          ? 'No match.'
                          : checkInFilter === 'out'
                            ? 'All in.'
                            : checkInFilter === 'in'
                              ? 'Nobody yet.'
                              : 'No entries.'}
                      </p>
                    )}
                  </div>
                </details>
              ) : null

  const deskSyncing =
    scoreMut.isPending || seedKnockoutMut.isPending || moveMut.isPending
  // Only show for user-triggered work — not every background poll
  const deskSyncLabel = seedKnockoutMut.isPending
    ? 'Filling Cup / Shield…'
    : scoreMut.isPending
      ? 'Updating result & bracket…'
      : moveMut.isPending
        ? moveMut.variables?.data?.notify_only
          ? 'Emailing players…'
          : 'Updating match…'
        : ''
  const matchSavingId = scoreMut.isPending ? scoreMut.variables?.match.id : null
  const matchMovingId = moveMut.isPending ? moveMut.variables?.matchId : null

  if (authLoading) {
    return (
      <div className="app-shell">
        <NavBar />
        <main className="page">
          <div className="skeleton" style={{ height: 28, width: '40%' }} />
        </main>
      </div>
    )
  }

  if (!user) {
    return (
      <div className="app-shell">
        <NavBar />
        <main className="page empty-state">
          <h1 className="page-title">Log in to manage</h1>
          <p className="page-sub">
            Sign in to run your events — same controls as admin for events you create, plus your
            player view if you enter.
          </p>
          <div className="header-actions" style={{ justifyContent: 'center', marginTop: 12 }}>
            <Link to="/login?next=%2Fmanage" className="btn btn-primary">
              Log in
            </Link>
            <Link to="/tournaments" className="btn btn-ghost">
              Browse tournaments
            </Link>
          </div>
        </main>
      </div>
    )
  }

  return (
    <div className="org-layout">
      <NavBar />
      {toast && <div className="org-toast">{toast}</div>}
      <div className="org-shell">
        <aside className="org-nav" aria-label={isAdmin ? 'All events' : 'My events'}>
          <p className="org-nav-label">{isAdmin ? 'All events' : 'My events'}</p>
          {tournaments.map((t) => (
            <button
              key={t.tournament.id}
              type="button"
              className={`org-nav-item ${active?.tournament.id === t.tournament.id ? 'active' : ''}`}
              onClick={() => {
                setSelectedId(t.tournament.id)
                setSearchParams({ t: t.tournament.id }, { replace: true })
              }}
            >
              <span className="org-nav-item-name">{t.tournament.name}</span>
              <span className="org-nav-item-meta">
                {statusLabel(t.tournament.status)}
                {t.tournament.is_official ? ' · Official' : ' · Private'}
              </span>
            </button>
          ))}
          <button
            className="btn btn-ghost btn-block"
            type="button"
            onClick={() => setShowCreate(true)}
          >
            {isAdmin ? '+ New tournament' : '+ New event'}
          </button>
          <div className="org-aside-note">
            <strong>Run your event</strong>
            <p>People → invite. Day → score. Settings → edit format, times, co-hosts.</p>
          </div>
        </aside>

        <main className="org-main">
          {tournaments.length > 0 && (
            <div className="org-event-picker">
              <label className="org-event-picker-label" htmlFor="org-event-select">
                {tournaments.length === 1 ? 'Your event' : 'Switch event'}
              </label>
              <div className="org-event-picker-row">
                <select
                  id="org-event-select"
                  className="form-select org-event-select"
                  value={active?.tournament.id || ''}
                  onChange={(e) => {
                    const id = e.target.value
                    if (!id) return
                    setSelectedId(id)
                    setSearchParams({ t: id }, { replace: true })
                  }}
                  aria-label="Choose which event to manage"
                >
                  {tournaments.map((t) => (
                    <option key={t.tournament.id} value={t.tournament.id}>
                      {t.tournament.name}
                      {t.tournament.is_official ? '' : ' · Private'}
                      {` · ${statusLabel(t.tournament.status)}`}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="btn btn-primary org-event-picker-new"
                  onClick={() => setShowCreate(true)}
                  aria-label={isAdmin ? 'New tournament' : 'New event'}
                >
                  <i className="fas fa-plus" aria-hidden />
                  <span>New</span>
                </button>
              </div>
              {tournaments.length > 1 ? (
                <p className="org-event-picker-hint">Tap the menu to manage a different event</p>
              ) : null}
            </div>
          )}
          {isLoading && (
            <div aria-busy="true">
              <div className="skeleton" style={{ height: 28, width: '55%', marginBottom: 16 }} />
              <div className="skeleton" style={{ height: 120, marginBottom: 12 }} />
              <div className="skeleton" style={{ height: 180 }} />
              <span className="visually-hidden">Loading</span>
            </div>
          )}
          {isError && !isLoading && (
            <div className="org-empty">
              <h1>Couldn’t load your events</h1>
              <p>Check your connection and try again.</p>
              <button className="btn btn-primary" onClick={() => void refetch()} disabled={isFetching}>
                {isFetching ? 'Retrying…' : 'Retry'}
              </button>
            </div>
          )}
          {!active && !isLoading && !isError && (
            <div className="org-empty">
              <h1>{isAdmin ? 'No tournaments yet' : 'No events yet'}</h1>
              <p>
                {isAdmin
                  ? 'Create an official tournament or a private event, then manage registration and scoring here.'
                  : 'Create a private event and get the same controls as admin for it — entries, draw, scoring, and setup. Share the invite code with friends.'}
              </p>
              <button className="btn btn-primary" type="button" onClick={() => setShowCreate(true)}>
                {isAdmin ? 'New tournament' : 'New event'}
              </button>
            </div>
          )}

          {active && (
            <>
              <header className="org-header">
                <div className="org-header-text">
                  <h1>{active.tournament.name}</h1>
                  <p className="org-header-meta">
                    {statusLabel(active.tournament.status)}
                    {active.tournament.is_official ? '' : ' · Private'}
                    {' · '}
                    <strong>
                      {active.paid_registrations}/{active.tournament.max_teams}
                    </strong>{' '}
                    in
                    {' · '}
                    <strong>
                      {checkInPool.length > 0
                        ? `${checkedInCount}/${checkInPool.length}`
                        : `${active.checked_in}/${active.teams}`}
                    </strong>{' '}
                    checked in
                    {fixturesExist || active.live_matches > 0 ? (
                      <>
                        {' · '}
                        <strong>{active.live_matches}</strong> live
                      </>
                    ) : null}
                    {active.revenue_cents > 0 ? (
                      <>
                        {' · '}
                        <strong>{formatMoney(active.revenue_cents)}</strong>
                      </>
                    ) : null}
                  </p>
                </div>
                <div className="org-header-actions" role="group" aria-label="Event actions">
                  {active.tournament.slug &&
                  (hostAlsoPlaying ||
                    fixturesExist ||
                    active.tournament.status === 'LIVE' ||
                    active.tournament.status === 'COMPLETED') ? (
                    <Link
                      to={`/t/${active.tournament.slug}/live`}
                      className="btn btn-ghost org-header-play"
                    >
                      {hostAlsoPlaying ? 'My match' : 'Live'}
                    </Link>
                  ) : null}
                  {active.tournament.status === 'DRAFT' ? (
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={() => openMut.mutate()}
                      disabled={openMut.isPending}
                    >
                      {openMut.isPending ? 'Opening…' : 'Open signup'}
                    </button>
                  ) : null}
                  {(active.tournament.status === 'REGISTRATION_OPEN' ||
                    active.tournament.status === 'REGISTRATION_CLOSED') &&
                  !fixturesExist ? (
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={() => setConfirmGenerate(true)}
                      disabled={generateMut.isPending || !canOpenGenerate}
                      title={generateBlockedReason || 'Generate draw'}
                    >
                      {generateMut.isPending ? 'Working…' : 'Generate draw'}
                    </button>
                  ) : null}
                  {canMarkDone ? (
                    <button
                      type="button"
                      className={`btn ${dayOps.open > 0 ? 'btn-ghost' : 'btn-primary'}`}
                      onClick={confirmComplete}
                      disabled={completeMut.isPending}
                    >
                      {completeMut.isPending ? 'Saving…' : 'Finish'}
                    </button>
                  ) : null}
                  {active.tournament.status === 'CANCELLED' ? (
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={restoreMut.isPending}
                      onClick={() => {
                        void confirmDialog({
                          title: 'Restore as draft?',
                          message: 'Open registration again when you’re ready.',
                          confirmLabel: 'Restore',
                        }).then((ok) => {
                          if (ok) restoreMut.mutate()
                        })
                      }}
                    >
                      {restoreMut.isPending ? '…' : 'Restore'}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="btn btn-ghost org-more-btn"
                    aria-haspopup="dialog"
                    aria-expanded={showMoreMenu}
                    onClick={() => setShowMoreMenu(true)}
                  >
                    More
                  </button>
                </div>
              </header>

              {generateBlockedReason &&
                (active.tournament.status === 'REGISTRATION_OPEN' ||
                  active.tournament.status === 'REGISTRATION_CLOSED') &&
                !fixturesExist && (
                  <p className="org-generate-hint" role="status">
                    {generateBlockedReason}
                  </p>
                )}

              <div className="section-tabs org-control-tabs" role="tablist" aria-label="Event sections">
                {(
                  [
                    { id: 'registration' as const, label: 'People' },
                    { id: 'day-of' as const, label: 'Day' },
                    { id: 'settings' as const, label: 'Settings' },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={orgPanel === tab.id}
                    className={`section-tab org-control-tab${orgPanel === tab.id ? ' is-active' : ''}`}
                    onClick={() => setOrgPanel(tab.id)}
                  >
                    <span className="org-control-tab-label">{tab.label}</span>
                    {tab.id === 'day-of' && dayOps.attentionTotal > 0 ? (
                      <span
                        className="section-tab-badge"
                        aria-label={`${dayOps.attentionTotal} need attention`}
                      >
                        {dayOps.attentionTotal}
                      </span>
                    ) : null}
                  </button>
                ))}
              </div>

              {orgPanel !== 'settings' && active.tournament.status !== 'CANCELLED' ? (
                <div className="org-guide" role="status">
                  {active.tournament.status === 'DRAFT' ? (
                    <p>
                      <strong>Next:</strong> Open signup, then share the invite code with friends.
                    </p>
                  ) : !fixturesExist &&
                    (active.tournament.status === 'REGISTRATION_OPEN' ||
                      active.tournament.status === 'REGISTRATION_CLOSED') ? (
                    <p>
                      <strong>Next:</strong>{' '}
                      {!hostAlsoPlaying && active.tournament.status === 'REGISTRATION_OPEN'
                        ? 'Share the code, enter yourself if you’re playing, then generate the draw.'
                        : generateBlockedReason
                          ? generateBlockedReason
                          : 'When enough people have joined, generate the draw.'}
                    </p>
                  ) : fixturesExist && !canMarkDone ? (
                    <p>
                      {active.tournament.status === 'COMPLETED' ? (
                        <>This event is finished. Results stay here for you to look back on.</>
                      ) : (
                        <>
                          <strong>Next:</strong> Use Day to check people in and score matches
                          {hostAlsoPlaying ? ' — tap My match for your own court.' : '.'}
                        </>
                      )}
                    </p>
                  ) : canMarkDone ? (
                    <p>
                      {dayOps.open > 0 ? (
                        <>
                          <strong>Next:</strong> Enter scores as matches finish. {dayOps.open} ready to
                          play.
                        </>
                      ) : (
                        <>
                          <strong>Next:</strong> When play is done, tap Finish.
                        </>
                      )}
                    </p>
                  ) : null}
                </div>
              ) : null}

              {orgPanel === 'registration' && (
              <>
              <section className="org-section org-invite-card">
                <div className="org-section-head">
                  <h2>Invite friends</h2>
                  <div className="org-invite-head-actions">
                    {tournamentDetail ? (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => setShowEdit(true)}
                      >
                        Edit event
                      </button>
                    ) : null}
                  </div>
                </div>
                {inviteCode ? (
                  <div className="org-invite">
                    <div className="org-invite-code">
                      <span className="org-invite-label">Code</span>
                      <code className="share-code">{inviteCode}</code>
                      <button
                        type="button"
                        className="btn btn-primary org-invite-copy"
                        onClick={() => void copyInviteCode()}
                      >
                        {codeCopied ? 'Copied' : 'Copy'}
                      </button>
                    </div>
                    {active.tournament.status === 'REGISTRATION_OPEN' && joinUrl ? (
                      <ShareQr url={joinUrl} openLabel="Join link" />
                    ) : active.tournament.status === 'DRAFT' ? (
                      <p className="muted">Tap Open signup above, then share this code.</p>
                    ) : fixturesExist ? (
                      <p className="muted">Draw is ready — score on the Day tab.</p>
                    ) : canReopenRegistration ? (
                      <p className="muted">Need late joiners? Reopen from Settings.</p>
                    ) : (
                      <p className="muted">Signup locked at event start.</p>
                    )}
                    {active.tournament.status === 'REGISTRATION_OPEN' &&
                    active.tournament.slug &&
                    !hostAlsoPlaying ? (
                      <div className="org-invite-self">
                        <Link
                          to={`/t/${active.tournament.slug}/join`}
                          className="btn btn-primary"
                        >
                          Enter myself as a player
                        </Link>
                        <p className="muted org-invite-self-note">
                          Host and play — you’ll get Manage and My match for this event.
                        </p>
                      </div>
                    ) : hostAlsoPlaying && active.tournament.slug ? (
                      <div className="org-invite-self org-invite-self--entered">
                        <p className="org-invite-self-note" style={{ margin: 0 }}>
                          You’re entered as a player.
                        </p>
                        <Link
                          to={`/t/${active.tournament.slug}/live`}
                          className="btn btn-ghost"
                        >
                          My match
                        </Link>
                      </div>
                    ) : null}
                  </div>
                ) : (
                  <p className="muted">Code appears after save.</p>
                )}
              </section>

              {(showRemindersSection ||
                orgTeams.length > 0 ||
                active.tournament.entry_fee_cents > 0 ||
                freeEntries.length > 0) && (
              <div className="org-email-pair">
              {showRemindersSection && (
                <details className="org-section org-email-panel org-reminders">
                  <summary className="org-email-panel-summary">
                    <span className="org-email-panel-title">Reminders</span>
                    <span className="muted org-email-panel-meta">
                      {remindersEnabled ? 'Auto on' : 'Auto off'}
                    </span>
                  </summary>

                  {canSendRemindersNow ? (
                    <div className="org-reminder-actions">
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        disabled={remindMut.isPending || !tid}
                        onClick={() => {
                          void confirmDialog({
                            title: 'Send reminder emails?',
                            message: remindersEnabled
                              ? 'Email paid players who haven’t had a reminder yet. Match times are included if the draw exists.'
                              : 'Auto reminders are off, but this still emails anyone who hasn’t had a reminder yet.',
                            confirmLabel: 'Send',
                          }).then((ok) => {
                            if (ok) remindMut.mutate({})
                          })
                        }}
                      >
                        {remindMut.isPending ? 'Sending…' : 'Send now'}
                      </button>
                      {fixturesExist ? (
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          disabled={remindMut.isPending || !tid}
                          onClick={() => {
                            void confirmDialog({
                              title: 'Resend to everyone?',
                              message:
                                'Emails all paid players again with the latest schedule (even if they already got a reminder).',
                              confirmLabel: 'Resend all',
                            }).then((ok) => {
                              if (ok) remindMut.mutate({ resend: true })
                            })
                          }}
                        >
                          Resend all
                        </button>
                      ) : null}
                    </div>
                  ) : null}

                  <label className="org-reminder-toggle">
                    <input
                      type="checkbox"
                      checked={remindersEnabled}
                      disabled={reminderSettingsMut.isPending || !tid}
                      onChange={(e) => {
                        const enabled = e.target.checked
                        setReminderDraft((s) => ({ ...s, enabled }))
                        // Toggle saves immediately so auto on/off can't be left unsaved
                        saveReminderDraft({ enabled }, true)
                        showToast(enabled ? 'Auto reminders on' : 'Auto reminders off')
                      }}
                    />
                    <span>
                      <strong>Auto reminders</strong>
                      <span className="muted">
                        {remindersEnabled
                          ? ' On · day before (and late joiners)'
                          : ' Off · use Send now only'}
                      </span>
                    </span>
                  </label>

                  <p className="muted org-reminders-copy">
                    {fixturesExist
                      ? 'Each player’s email includes their match times from the draw.'
                      : 'Once you generate the draw, each player’s match times are added automatically.'}
                    {canSendRemindersNow
                      ? ' Use Send now if anyone still needs one.'
                      : ' Automatic send is the day before.'}
                  </p>

                  <div className="org-reminder-editor">
                    <div className="form-group">
                      <label className="form-label" htmlFor="reminder-subject">
                        Email subject
                      </label>
                      <input
                        id="reminder-subject"
                        className="form-input"
                        value={reminderDraft.subject}
                        placeholder={DEFAULT_REMINDER_SUBJECT}
                        maxLength={120}
                        enterKeyHint="next"
                        autoCapitalize="sentences"
                        autoComplete="off"
                        spellCheck
                        onChange={(e) => {
                          setReminderDirty(true)
                          setReminderDraft((s) => ({ ...s, subject: e.target.value }))
                        }}
                      />
                    </div>
                    <div className="form-group">
                      <div className="org-reminder-body-head">
                        <label className="form-label" htmlFor="reminder-body">
                          Email message
                        </label>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          disabled={reminderIsDefault && !reminderDirty}
                          onClick={restoreReminderDefaults}
                        >
                          Reset to default
                        </button>
                      </div>
                      <textarea
                        id="reminder-body"
                        className="form-input form-textarea org-reminder-body"
                        rows={12}
                        value={reminderDraft.body}
                        placeholder={DEFAULT_REMINDER_BODY}
                        maxLength={4000}
                        enterKeyHint="done"
                        autoCapitalize="sentences"
                        spellCheck
                        onChange={(e) => {
                          setReminderDirty(true)
                          setReminderDraft((s) => ({ ...s, body: e.target.value }))
                        }}
                      />
                      <div className="org-reminder-tokens" role="group" aria-label="Insert placeholder">
                        {REMINDER_PLACEHOLDERS.map((token) => (
                          <button
                            key={token}
                            type="button"
                            className="org-reminder-token"
                            title={`Insert ${token}`}
                            onClick={() => insertReminderToken(token, 'body')}
                          >
                            {token}
                          </button>
                        ))}
                      </div>
                      <p className="muted-note org-reminder-hint">
                        Placeholders fill per player when the email sends. {'{format}'},{' '}
                        {'{fixtures}'}, and {'{rules}'} become links. If you remove them, the email
                        still adds those links automatically. Edit freely, then Save.
                      </p>
                    </div>

                    <div className="org-reminder-preview" aria-label="Email preview">
                      <p className="org-reminder-preview-label">Preview</p>
                      <div className="org-reminder-preview-card">
                        <div className="org-reminder-preview-brand">
                          <img
                            src="/images/spi-logo.png"
                            alt=""
                            width={28}
                            height={26}
                            className="org-reminder-preview-logo"
                          />
                          <span>Student Padel Ireland</span>
                        </div>
                        <div className="org-reminder-preview-body">
                          <p className="org-reminder-preview-subject">
                            {applyReminderPreview(reminderSubjectForPreview)}
                          </p>
                          <p className="muted">Hi {reminderPreviewMap.name},</p>
                          <p className="org-reminder-preview-title">
                            {daysToEvent === 0
                              ? "You're playing today"
                              : "You're playing tomorrow"}
                          </p>
                          {reminderBodyForPreview
                            .split(/\n/)
                            .filter((line) => line.trim())
                            .map((line, i) => (
                              <p key={i} style={{ whiteSpace: 'pre-line' }}>
                                {applyReminderPreview(line)}
                              </p>
                            ))}
                          <div className="org-reminder-preview-ctas">
                            <span className="org-reminder-preview-cta org-reminder-preview-cta--primary">
                              Download the app
                            </span>
                            <span className="org-reminder-preview-cta">Open live board</span>
                          </div>
                        </div>
                      </div>
                    </div>

                    <button
                      type="button"
                      className="btn btn-dark btn-sm"
                      disabled={!tid || reminderSettingsMut.isPending || !reminderDirty}
                      onClick={() =>
                        reminderSettingsMut.mutate({
                          reminders_enabled: reminderDraft.enabled,
                          reminder_subject:
                            reminderDraft.subject.trim() || DEFAULT_REMINDER_SUBJECT,
                          reminder_body: reminderDraft.body.trim() || DEFAULT_REMINDER_BODY,
                        })
                      }
                    >
                      {reminderSettingsMut.isPending ? 'Saving…' : 'Save reminder'}
                    </button>
                  </div>
                </details>
              )}

              {orgTeams.length > 0 && renderBulkEmailSection('bulk-email-reg')}

              {(active.tournament.entry_fee_cents > 0 || freeEntries.length > 0) && (
                <details className="org-section org-email-panel org-free-entries">
                  <summary className="org-email-panel-summary">
                    <span className="org-email-panel-title">Free entry</span>
                    <span className="muted org-email-panel-meta">
                      {(() => {
                        const pending = freeEntries.filter((e) => !e.used).length
                        return pending > 0
                          ? `${pending} waiting`
                          : isSingles
                            ? 'Add player'
                            : 'Add team'
                      })()}
                    </span>
                  </summary>
                  <p className="muted org-free-entries-copy">
                    {isSingles
                      ? 'Add a player for free — they’re entered and marked paid.'
                      : 'Add a doubles pair for free — they’re entered and marked paid. Both get an email.'}
                  </p>
                  {freeEntries.filter((e) => !e.used).length > 0 && (
                    <ul className="org-admin-list org-free-entry-list">
                      {freeEntries
                        .filter((e) => !e.used)
                        .map((entry: FreeEntry) => (
                          <li key={entry.id}>
                            <div>
                              <strong>{entry.email}</strong>
                              <span className="muted">
                                Waiting to sign up
                                {entry.note ? ` · ${entry.note}` : ''}
                              </span>
                            </div>
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm"
                              disabled={removeFreeEntryMut.isPending}
                              onClick={() => {
                                void confirmDialog({
                                  title: 'Remove free entry?',
                                  message: `Remove ${entry.email} from the free-entry list?`,
                                  confirmLabel: 'Remove',
                                  danger: true,
                                }).then((ok) => {
                                  if (ok) removeFreeEntryMut.mutate(entry.id)
                                })
                              }}
                            >
                              Remove
                            </button>
                          </li>
                        ))}
                    </ul>
                  )}
                  {(() => {
                    const signupFields = (active.tournament.registration_fields ||
                      []) as TournamentRegistrationField[]
                    const teamFields = signupFields.filter((f) => f.scope === 'team')
                    const playerFields = signupFields.filter((f) => f.scope !== 'team')
                    const answerKey = (fieldId: string, slot?: number) =>
                      slot != null ? `${fieldId}:${slot}` : fieldId
                    const setAnswer = (fieldId: string, value: string, slot?: number) => {
                      const key = answerKey(fieldId, slot)
                      setFreeAnswers((prev) => ({ ...prev, [key]: value }))
                    }
                    const renderField = (
                      field: TournamentRegistrationField,
                      slot?: number,
                      who?: string,
                    ) => {
                      const key = answerKey(field.id, slot)
                      const id = `free-cf-${field.id}${slot != null ? `-${slot}` : ''}`
                      const label = who ? `${who} · ${field.label}` : field.label
                      if (field.field_type === 'boolean') {
                        return (
                          <div className="form-group" key={key}>
                            <span className="form-label" id={`${id}-label`}>
                              {label}
                              {!field.required ? <span className="muted"> (optional)</span> : null}
                            </span>
                            <div className="join-yesno" role="group" aria-labelledby={`${id}-label`}>
                              {(
                                [
                                  ['yes', 'Yes'],
                                  ['no', 'No'],
                                ] as const
                              ).map(([val, lab]) => (
                                <button
                                  key={val}
                                  type="button"
                                  className={`filter-chip join-yesno-btn ${
                                    freeAnswers[key] === val ? 'on' : ''
                                  }`}
                                  aria-pressed={freeAnswers[key] === val}
                                  onClick={() => setAnswer(field.id, val, slot)}
                                >
                                  {lab}
                                </button>
                              ))}
                            </div>
                          </div>
                        )
                      }
                      if (field.field_type === 'select') {
                        return (
                          <div className="form-group" key={key}>
                            <label className="form-label" htmlFor={id}>
                              {label}
                              {!field.required ? <span className="muted"> (optional)</span> : null}
                            </label>
                            <select
                              id={id}
                              className="form-input"
                              value={freeAnswers[key] || ''}
                              required={field.required}
                              onChange={(e) => setAnswer(field.id, e.target.value, slot)}
                            >
                              <option value="">Select…</option>
                              {(field.options || []).map((opt) => (
                                <option key={opt} value={opt}>
                                  {opt}
                                </option>
                              ))}
                            </select>
                          </div>
                        )
                      }
                      return (
                        <div className="form-group" key={key}>
                          <label className="form-label" htmlFor={id}>
                            {label}
                            {!field.required ? <span className="muted"> (optional)</span> : null}
                          </label>
                          <input
                            id={id}
                            className="form-input"
                            value={freeAnswers[key] || ''}
                            required={field.required}
                            maxLength={500}
                            enterKeyHint="next"
                            autoCapitalize="sentences"
                            onChange={(e) => setAnswer(field.id, e.target.value, slot)}
                            placeholder={field.required ? undefined : 'Optional'}
                          />
                        </div>
                      )
                    }
                    const emailOk = (raw: string) =>
                      /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw.trim().toLowerCase())
                    const p1Email = freeForm.p1Email.trim().toLowerCase()
                    const p2Email = freeForm.p2Email.trim().toLowerCase()
                    const canSubmit =
                      emailOk(p1Email) &&
                      freeForm.p1Name.trim().length >= 2 &&
                      (isSingles ||
                        (emailOk(p2Email) &&
                          freeForm.p2Name.trim().length >= 2 &&
                          p1Email !== p2Email))
                    return (
                      <form
                        className="org-free-entry-add"
                        onSubmit={(e: FormEvent) => {
                          e.preventDefault()
                          if (addFreeTeamMut.isPending) return
                          if (!canSubmit) {
                            if (!isSingles && p1Email && p1Email === p2Email) {
                              showToast('Player 1 and player 2 need different emails')
                              return
                            }
                            showToast(
                              isSingles
                                ? 'Enter a valid player email and name'
                                : 'Enter a valid email and name for both players',
                            )
                            return
                          }
                          const missingRequired = signupFields.some((field) => {
                            if (!field.required) return false
                            if (field.scope === 'team') {
                              return !(freeAnswers[answerKey(field.id)] || '').trim()
                            }
                            const slots = isSingles ? [1] : [1, 2]
                            return slots.some(
                              (slot) => !(freeAnswers[answerKey(field.id, slot)] || '').trim(),
                            )
                          })
                          if (missingRequired) {
                            showToast('Fill required signup questions')
                            return
                          }
                          const custom_answers: Array<{
                            field_id: string
                            value: string
                            slot?: number | null
                          }> = []
                          for (const field of teamFields) {
                            const value = (freeAnswers[answerKey(field.id)] || '').trim()
                            if (value) custom_answers.push({ field_id: field.id, value })
                          }
                          for (const field of playerFields) {
                            const slots = isSingles ? [1] : [1, 2]
                            for (const slot of slots) {
                              const value = (freeAnswers[answerKey(field.id, slot)] || '').trim()
                              if (value) {
                                custom_answers.push({
                                  field_id: field.id,
                                  value,
                                  slot,
                                })
                              }
                            }
                          }
                          const payload = {
                            player1: {
                              email: p1Email,
                              full_name: freeForm.p1Name.trim(),
                            },
                            player2: isSingles
                              ? null
                              : {
                                  email: p2Email,
                                  full_name: freeForm.p2Name.trim(),
                                },
                            team_name: freeForm.teamName.trim() || undefined,
                            note: freeForm.note.trim() || undefined,
                            custom_answers,
                          }
                          void confirmDialog({
                            title: isSingles ? 'Add free player?' : 'Add free team?',
                            message: isSingles
                              ? `Enter ${payload.player1.full_name} for free and email them.`
                              : `Enter ${payload.player1.full_name} & ${payload.player2?.full_name} for free and email both.`,
                            confirmLabel: isSingles ? 'Add player' : 'Add team',
                          }).then((ok) => {
                            if (ok) addFreeTeamMut.mutate(payload)
                          })
                        }}
                      >
                        {!isSingles && (
                          <div className="form-group">
                            <label className="form-label" htmlFor="free-team-name">
                              Team name <span className="muted">(optional)</span>
                            </label>
                            <input
                              id="free-team-name"
                              className="form-input"
                              value={freeForm.teamName}
                              onChange={(e) =>
                                setFreeForm((s) => ({ ...s, teamName: e.target.value }))
                              }
                              placeholder="Auto from first names if blank"
                              maxLength={120}
                              enterKeyHint="next"
                              autoCapitalize="words"
                            />
                          </div>
                        )}

                        <div className="org-free-player-card">
                          <h3>{isSingles ? 'Player' : 'Player 1'}</h3>
                          <div className="form-group">
                            <label className="form-label" htmlFor="free-p1-name">
                              Full name
                            </label>
                            <input
                              id="free-p1-name"
                              className="form-input"
                              value={freeForm.p1Name}
                              onChange={(e) =>
                                setFreeForm((s) => ({ ...s, p1Name: e.target.value }))
                              }
                              required
                              minLength={2}
                              placeholder="e.g. Aoife Murphy"
                              autoComplete="name"
                              enterKeyHint="next"
                              autoCapitalize="words"
                            />
                          </div>
                          <div className="form-group">
                            <label className="form-label" htmlFor="free-p1-email">
                              Email
                            </label>
                            <input
                              id="free-p1-email"
                              className="form-input"
                              type="email"
                              inputMode="email"
                              value={freeForm.p1Email}
                              onChange={(e) =>
                                setFreeForm((s) => ({ ...s, p1Email: e.target.value }))
                              }
                              required
                              placeholder="player@college.ie"
                              autoCapitalize="none"
                              autoCorrect="off"
                              spellCheck={false}
                              enterKeyHint="next"
                            />
                          </div>
                          {playerFields.map((field) =>
                            renderField(field, 1, isSingles ? undefined : 'Player 1'),
                          )}
                        </div>

                        {!isSingles && (
                          <div className="org-free-player-card">
                            <h3>Player 2</h3>
                            <div className="form-group">
                              <label className="form-label" htmlFor="free-p2-name">
                                Full name
                              </label>
                              <input
                                id="free-p2-name"
                                className="form-input"
                                value={freeForm.p2Name}
                                onChange={(e) =>
                                  setFreeForm((s) => ({ ...s, p2Name: e.target.value }))
                                }
                                required
                                minLength={2}
                                placeholder="e.g. Ciara Byrne"
                                autoComplete="name"
                                enterKeyHint="next"
                                autoCapitalize="words"
                              />
                            </div>
                            <div className="form-group">
                              <label className="form-label" htmlFor="free-p2-email">
                                Email
                              </label>
                              <input
                                id="free-p2-email"
                                className="form-input"
                                type="email"
                                inputMode="email"
                                value={freeForm.p2Email}
                                onChange={(e) =>
                                  setFreeForm((s) => ({ ...s, p2Email: e.target.value }))
                                }
                                required
                                placeholder="partner@college.ie"
                                autoCapitalize="none"
                                autoCorrect="off"
                                spellCheck={false}
                                enterKeyHint="next"
                              />
                            </div>
                            {playerFields.map((field) => renderField(field, 2, 'Player 2'))}
                          </div>
                        )}

                        {teamFields.length > 0 && (
                          <div className="org-free-player-card">
                            <h3>Team details</h3>
                            {teamFields.map((field) => renderField(field))}
                          </div>
                        )}

                        <div className="form-group">
                          <label className="form-label" htmlFor="free-entry-note">
                            Note <span className="muted">(optional)</span>
                          </label>
                          <input
                            id="free-entry-note"
                            className="form-input"
                            placeholder="e.g. Sponsor guest / volunteer"
                            value={freeForm.note}
                            onChange={(e) => setFreeForm((s) => ({ ...s, note: e.target.value }))}
                            maxLength={200}
                            enterKeyHint="done"
                            autoCapitalize="sentences"
                          />
                        </div>
                        <button
                          type="submit"
                          className="btn btn-dark"
                          disabled={addFreeTeamMut.isPending || !canSubmit}
                        >
                          {addFreeTeamMut.isPending
                            ? 'Adding…'
                            : isSingles
                              ? 'Add free player'
                              : 'Add free team'}
                        </button>
                      </form>
                    )
                  })()}
                </details>
              )}
              </div>
              )}

              <section className="org-section">
                <div className="org-section-head">
                  <h2>Entries</h2>
                  {canAddTeams && (
                    <button type="button" className="btn btn-dark btn-sm" onClick={() => setShowAddTeam(true)}>
                      {isSingles ? 'Add' : 'Add team'}
                    </button>
                  )}
                </div>
                {(orgTeams.length > 0 || paymentCounts.withdrawn > 0) && (
                  <div className="org-pay-toolbar">
                    <input
                      type="search"
                      className="org-entries-search"
                      placeholder={isSingles ? 'Search player…' : 'Search team or player…'}
                      value={entriesQuery}
                      onChange={(e) => setEntriesQuery(e.target.value)}
                      aria-label="Search entries"
                      enterKeyHint="search"
                      autoCapitalize="off"
                      autoCorrect="off"
                    />
                    <div className="org-entries-filters">
                      <label className="org-entries-filter">
                        <span className="visually-hidden">Payment</span>
                        <select
                          className="form-select"
                          value={paymentFilter}
                          onChange={(e) =>
                            setPaymentFilter(
                              e.target.value as 'all' | 'paid' | 'owing' | 'withdrawn',
                            )
                          }
                          aria-label="Filter by payment"
                        >
                          <option value="all">All ({paymentCounts.total})</option>
                          <option value="paid">Paid ({paymentCounts.paid})</option>
                          <option value="owing">Not paid ({paymentCounts.owing})</option>
                          <option value="withdrawn">Withdrawn ({paymentCounts.withdrawn})</option>
                        </select>
                      </label>
                      <label className="org-entries-filter">
                        <span className="visually-hidden">Check-in</span>
                        <select
                          className="form-select"
                          value={entriesCheckInFilter}
                          onChange={(e) =>
                            setEntriesCheckInFilter(e.target.value as 'all' | 'in' | 'out')
                          }
                          aria-label="Filter by check-in"
                        >
                          <option value="all">Any check-in</option>
                          <option value="in">
                            Checked in (
                            {orgTeams.filter((t) => !t.withdrawn && t.checked_in).length})
                          </option>
                          <option value="out">
                            Not in ({orgTeams.filter((t) => !t.withdrawn && !t.checked_in).length})
                          </option>
                        </select>
                      </label>
                      <label className="org-entries-filter">
                        <span className="visually-hidden">Sort</span>
                        <select
                          className="form-select"
                          value={entriesSort}
                          onChange={(e) =>
                            setEntriesSort(e.target.value as 'newest' | 'oldest' | 'name')
                          }
                          aria-label="Sort entries"
                        >
                          <option value="newest">Newest</option>
                          <option value="oldest">Oldest</option>
                          <option value="name">Name</option>
                        </select>
                      </label>
                    </div>
                    {paymentFilter === 'withdrawn' ? (
                      <p className="org-pay-hint">
                        Teams that left or were withdrawn. They no longer hold a spot.
                      </p>
                    ) : paymentCounts.owing > 0 ? (
                      <p className="org-pay-hint">
                        {paymentCounts.collect > 0 && (
                          <>
                            <strong>{paymentCounts.collect}</strong> in the draw - tap{' '}
                            <strong>Mark paid</strong> when you collect cash/card
                            {paymentCounts.incomplete > 0 ? ' · ' : ''}
                          </>
                        )}
                        {paymentCounts.incomplete > 0 && (
                          <>
                            <strong>{paymentCounts.incomplete}</strong> still finishing online checkout
                            (not in the draw yet)
                          </>
                        )}
                      </p>
                    ) : (
                      <p className="org-pay-hint">Everyone here is paid up.</p>
                    )}
                  </div>
                )}

                <p className="muted org-entries-edit-hint">
                  Tap a team to edit names, emails, or add a missing partner.
                </p>
                <div className="org-table">
                  {filteredTeams.map((team) => {
                    const owing = !team.withdrawn && paymentBucket(team) === 'owing'
                    const canCollect = !team.withdrawn && team.payment_via === 'pay_on_arrival'
                    const signedUp = formatDateTime(team.created_at)
                    const leftAt = team.withdrawn_at ? formatDateTime(team.withdrawn_at) : null
                    const unpaidEntry =
                      !team.withdrawn &&
                      (team.payment_status === 'PENDING' ||
                        team.payment_status === 'CANCELLED' ||
                        team.payment_status === 'FAILED' ||
                        team.payment_status === 'REFUNDED')
                    return (
                      <div
                        key={team.id}
                        className={`org-row org-pay-row${team.withdrawn ? '' : ' is-tap'}${owing ? ' is-owing' : ''}${team.withdrawn ? ' is-withdrawn' : ''}`}
                        role={team.withdrawn ? undefined : 'button'}
                        tabIndex={team.withdrawn ? undefined : 0}
                        aria-label={team.withdrawn ? `${team.name} withdrawn` : `Edit ${team.name}`}
                        onClick={(e) => {
                          if (team.withdrawn) return
                          if ((e.target as HTMLElement).closest('button, a, label, input, select'))
                            return
                          setEditTeam(team)
                        }}
                        onKeyDown={(e) => {
                          if (team.withdrawn) return
                          if (e.key !== 'Enter' && e.key !== ' ') return
                          if ((e.target as HTMLElement).closest('button, a, label, input, select'))
                            return
                          e.preventDefault()
                          setEditTeam(team)
                        }}
                      >
                        <div>
                          <div className="org-entry-title-row">
                            <strong>{team.name}</strong>
                            {team.withdrawn
                              ? leftAt && (
                                  <span className="org-entry-signed-up">Left {leftAt}</span>
                                )
                              : signedUp && (
                                  <span className="org-entry-signed-up">{signedUp}</span>
                                )}
                          </div>
                          <span>
                            {team.players?.length
                              ? team.players
                                  .map((p) => p.full_name || p.email || 'Player')
                                  .join(' / ')
                              : team.player_names?.join(' / ')}
                          </span>
                          {team.withdrawn && <span className="badge badge-draft">Withdrawn</span>}
                          {team.withdrawn && signedUp && (
                            <span className="muted org-entry-signed-up">Signed up {signedUp}</span>
                          )}
                          {!team.withdrawn && team.needs_partner && (
                            <span className="badge badge-warn">Needs partner</span>
                          )}
                          {!team.withdrawn && (
                            <span className={paymentBadgeClass(team)}>{paymentLabel(team)}</span>
                          )}
                          {!!team.custom_answers?.length && (
                            <ul className="org-custom-answers">
                              {team.custom_answers.map((a, i) => {
                                const who =
                                  a.scope === 'player' && a.player_name
                                    ? a.player_name
                                    : a.scope === 'player' && a.slot === 2
                                      ? 'Partner'
                                      : null
                                const display =
                                  a.value === 'yes' ? 'Yes' : a.value === 'no' ? 'No' : a.value
                                const done = !!a.fulfilled
                                const checkId = `ans-${team.id}-${a.field_id}-${a.slot ?? 't'}-${i}`
                                return (
                                  <li
                                    key={`${a.field_id}-${a.slot ?? 't'}-${i}`}
                                    className={done ? 'is-fulfilled' : undefined}
                                  >
                                    <label className="org-custom-check" htmlFor={checkId}>
                                      <input
                                        id={checkId}
                                        type="checkbox"
                                        checked={done}
                                        disabled={answerFulfillMut.isPending}
                                        title={
                                          done
                                            ? `Unmark ${a.label}`
                                            : `Mark ${a.label} done (e.g. handed out)`
                                        }
                                        onChange={(e) =>
                                          answerFulfillMut.mutate({
                                            teamId: team.id,
                                            fieldId: a.field_id,
                                            slot:
                                              a.scope === 'player'
                                                ? a.slot ?? 1
                                                : null,
                                            fulfilled: e.target.checked,
                                          })
                                        }
                                      />
                                      <span className="org-custom-check-mark" aria-hidden />
                                    </label>
                                    <span className="org-custom-label">
                                      {who ? `${who} · ${a.label}` : a.label}
                                    </span>
                                    <span className="org-custom-value">{display}</span>
                                  </li>
                                )
                              })}
                            </ul>
                          )}
                        </div>
                        <div className="org-row-right org-pay-actions">
                          {team.withdrawn ? (
                            <span className="muted">
                              {leftAt ? `Left ${leftAt}` : 'Left the event'}
                            </span>
                          ) : (
                            <>
                              <label
                                className={`org-gender-select-wrap${
                                  normalizeTeamGender(team.gender) ? ' is-set' : ''
                                }`}
                                onClick={(e) => e.stopPropagation()}
                                onMouseDown={(e) => e.stopPropagation()}
                              >
                                <select
                                  className="form-select org-gender-select"
                                  value={normalizeTeamGender(team.gender)}
                                  disabled={teamGenderMut.isPending}
                                  aria-label={`Gender for ${team.name}`}
                                  title="Gender for group draw"
                                  onChange={(e) => {
                                    const v = e.target.value
                                    teamGenderMut.mutate({
                                      teamId: team.id,
                                      gender: v === 'M' || v === 'F' || v === 'X' ? v : null,
                                    })
                                  }}
                                >
                                  {TEAM_GENDER_ROW_OPTIONS.map((opt) => (
                                    <option key={opt.label} value={opt.value}>
                                      {opt.label}
                                    </option>
                                  ))}
                                </select>
                              </label>
                              <button
                                type="button"
                                className="btn btn-ghost btn-sm"
                                onClick={() => setEditTeam(team)}
                              >
                                Edit
                              </button>
                              {canCollect && (
                                <button
                                  type="button"
                                  className="btn btn-dark btn-sm"
                                  disabled={collectFeeMut.isPending}
                                  onClick={() => {
                                    void confirmDialog({
                                      title: 'Mark as paid?',
                                      message: `Mark ${team.name} as paid after collecting ${formatMoney(active.tournament.entry_fee_cents, active.tournament.currency)} in person.`,
                                      confirmLabel: 'Mark paid',
                                    }).then((ok) => {
                                      if (ok) collectFeeMut.mutate(team.id)
                                    })
                                  }}
                                >
                                  Mark paid
                                </button>
                              )}
                              {team.checked_in ? <span className="checked">✓ Checked in</span> : null}
                              {unpaidEntry && (
                                <button
                                  type="button"
                                  className="btn btn-ghost btn-sm"
                                  disabled={withdrawMut.isPending}
                                  onClick={() => {
                                    void confirmDialog({
                                      title: 'Remove entry?',
                                      message: `Remove unpaid entry ${team.name}?`,
                                      confirmLabel: 'Remove',
                                      danger: true,
                                    }).then((ok) => {
                                      if (ok) withdrawMut.mutate(team.id)
                                    })
                                  }}
                                >
                                  Remove
                                </button>
                              )}
                              {team.payment_status === 'PAID' &&
                                active.tournament.status !== 'LIVE' &&
                                active.tournament.status !== 'COMPLETED' && (
                                  <button
                                    type="button"
                                    className="btn btn-ghost btn-sm"
                                    disabled={withdrawMut.isPending}
                                    onClick={() => {
                                      const base = fixturesExist
                                        ? `Withdraw ${team.name}? Regenerate the draw afterwards so fixtures stay correct.`
                                        : `Withdraw ${team.name}?`
                                      const feeNote =
                                        team.payment_via === 'pay_on_arrival'
                                          ? ' They haven’t paid online - this just frees the spot.'
                                          : active.tournament.refunds_on_withdrawal === false
                                            ? ' Refunds are off for this event - players are told it’s too close for a refund.'
                                            : ' Entry fees are not refunded automatically.'
                                      void confirmDialog({
                                        title: isSingles ? 'Withdraw player?' : 'Withdraw team?',
                                        message: `${base}${feeNote}`,
                                        confirmLabel: 'Withdraw',
                                        danger: true,
                                      }).then((ok) => {
                                        if (ok) withdrawMut.mutate(team.id)
                                      })
                                    }}
                                  >
                                    Withdraw
                                  </button>
                                )}
                            </>
                          )}
                        </div>
                      </div>
                    )
                  })}
                  {orgTeams.length === 0 && (
                    <p className="muted">
                      {isSingles
                        ? 'No players registered yet. Share the invite or add a player.'
                        : 'No teams registered yet. Share the invite or add a team.'}
                    </p>
                  )}
                  {orgTeams.length > 0 && filteredTeams.length === 0 && (
                    <p className="muted">
                      {entriesQuery.trim() || entriesCheckInFilter !== 'all'
                        ? 'No entries match these filters.'
                        : paymentFilter === 'paid'
                          ? 'Nobody marked paid yet.'
                          : paymentFilter === 'owing'
                            ? 'Everyone here is paid.'
                            : paymentFilter === 'withdrawn'
                              ? 'Nobody has withdrawn yet.'
                              : 'No entries to show.'}
                    </p>
                  )}
                </div>
              </section>


              </>
              )}

              {orgPanel === 'day-of' && (
              <>
              {hostAlsoPlaying && active.tournament.slug ? (
                <div className="org-playing-banner" role="status">
                  <div>
                    <strong>You’re playing too</strong>
                    <p>Check your court and score your match from the player view.</p>
                  </div>
                  <Link
                    to={`/t/${active.tournament.slug}/live`}
                    className="btn btn-primary btn-sm"
                  >
                    My match
                  </Link>
                </div>
              ) : null}

              {!fixturesExist ? (
                <div className="org-control-banner is-prep" role="status">
                  <strong>Before play</strong>
                  <p>
                    {generateBlockedReason
                      ? `Can’t generate yet: ${generateBlockedReason}`
                      : 'Generate the draw, then check people in and score matches here.'}
                  </p>
                  {(active.tournament.status === 'REGISTRATION_OPEN' ||
                    active.tournament.status === 'REGISTRATION_CLOSED') && (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => setConfirmGenerate(true)}
                      disabled={generateMut.isPending || !canOpenGenerate}
                    >
                      Generate draw
                    </button>
                  )}
                </div>
              ) : null}

              {needsKnockoutSeed ? (
                <div className="org-control-banner is-prep" role="status">
                  <strong>Fill Cup / Shield draw</strong>
                  <p>
                    Groups are finished, but knockout seats are still placeholders. Fill the draw so
                    players see their next match (and stop seeing “you’re out” by mistake).
                  </p>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => seedKnockoutMut.mutate()}
                    disabled={seedKnockoutMut.isPending || !tid}
                  >
                    {seedKnockoutMut.isPending ? 'Filling…' : 'Fill Cup / Shield now'}
                  </button>
                </div>
              ) : null}

              {canGenerateMexicanoNext ? (
                <div className="org-control-banner is-prep" role="status">
                  <strong>Next Mexicano round</strong>
                  <p>
                    Round {currentSocialRound} is finished. The next round normally appears by itself. If
                    it hasn’t, add it here.
                  </p>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => socialNextRoundMut.mutate()}
                    disabled={socialNextRoundMut.isPending || !tid}
                  >
                    {socialNextRoundMut.isPending
                      ? 'Scheduling…'
                      : `Add round ${currentSocialRound + 1}`}
                  </button>
                </div>
              ) : null}

              {deskSyncLabel ? (
                <div
                  className={`org-desk-sync${deskSyncing ? ' is-busy' : ''}`}
                  role="status"
                  aria-live="polite"
                >
                  <span className="org-desk-sync-dot" aria-hidden />
                  <span>{deskSyncLabel}</span>
                </div>
              ) : null}

              {matches.length > 0 && (
                <section className="org-section org-pulse" aria-label="Day progress">
                  <div className="org-pulse-row">
                    <span>
                      <strong>{dayOps.done}</strong> done
                    </span>
                    <span>
                      <strong>{dayOps.open}</strong> open
                    </span>
                    {dayOps.pendingConfirm > 0 ? (
                      <span className="org-pulse-warn">
                        <strong>{dayOps.pendingConfirm}</strong> player score
                        {dayOps.pendingConfirm === 1 ? '' : 's'}
                      </span>
                    ) : null}
                    {dayOps.allClear ? (
                      <span className="org-pulse-ok">All clear</span>
                    ) : null}
                  </div>
                  {dayOps.attention.length > 0 && (
                    <ul className="org-attention">
                      {dayOps.attention.map((item) => (
                        <li key={item.id}>
                          <div>
                            <strong>{item.label}</strong>
                            <span>{item.detail}</span>
                          </div>
                          {item.kind === 'move' && item.match ? (
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm org-action-btn"
                              onClick={() => openMove(item.match!)}
                            >
                              Move
                            </button>
                          ) : null}
                          {item.kind === 'checkin' ? (
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm org-action-btn"
                              onClick={() => {
                                setCheckInFilter('out')
                                scrollToCheckIn()
                              }}
                            >
                              Open
                            </button>
                          ) : null}
                          {item.kind === 'entries' ? (
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm org-action-btn"
                              onClick={() => {
                                setPaymentFilter('owing')
                                setOrgPanel('registration')
                              }}
                            >
                              Entries
                            </button>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              )}

              {dayOps.pendingMatches.length > 0 && (
                <section className="org-section org-player-scores" aria-label="Player submitted scores">
                  <div className="org-section-head">
                    <h2>Player scores</h2>
                    <span className="org-player-scores-badge">{dayOps.pendingMatches.length}</span>
                  </div>
                  <p className="muted org-section-lead" style={{ marginTop: 0 }}>
                    Players logged these — confirm to lock them in, or edit first.
                  </p>
                  <ul className="org-player-score-list">
                    {dayOps.pendingMatches.map((m) => {
                      const scoreText = m.score ? formatMatchScore(m.score) : ''
                      const confirming =
                        scoreMut.isPending && scoreMut.variables?.match.id === m.id
                      return (
                        <li
                          key={m.id}
                          className={`org-player-score-card${confirming ? ' is-saving' : ''}`}
                        >
                          <div className="org-player-score-main">
                            <strong className="org-player-score-vs">
                              {m.team_a_name || 'TBD'} vs {m.team_b_name || 'TBD'}
                            </strong>
                            <span className="org-player-score-meta">
                              {knockoutRoundLabel(m.round, m.stage)}
                              {' · '}
                              {courtLabel(m.court_name, m.court_number)}
                            </span>
                            {scoreText ? (
                              <span className="org-player-score-result">{scoreText}</span>
                            ) : (
                              <span className="org-player-score-result is-empty">Winner set</span>
                            )}
                          </div>
                          <div className="org-player-score-actions">
                            <button
                              type="button"
                              className="btn btn-primary btn-sm org-action-btn"
                              disabled={confirming}
                              onClick={() => confirmPendingScore(m)}
                            >
                              {confirming ? 'Confirming…' : 'Confirm'}
                            </button>
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm org-action-btn"
                              disabled={confirming}
                              onClick={() => openScore(m)}
                            >
                              Edit
                            </button>
                          </div>
                        </li>
                      )
                    })}
                  </ul>
                </section>
              )}

              {dayOps.done === 0 ? checkInSection : null}

              {courtsideNow.length > 0 && (
                <section className="org-section org-now-board">
                  <div className="org-section-head">
                    <h2>{courtsideTitle}</h2>
                    <span className="muted">{courtsideNow.length}</span>
                  </div>
                  <div className="org-now-grid">
                    {courtsideNow.map((slot) => {
                      const m = slot.match
                      const canTapScore = !!(m.team_a_id && m.team_b_id)
                      return (
                        <div
                          key={slot.courtKey}
                          className={`org-now-card ${
                            m.status === 'AWAITING_CONFIRM'
                              ? 'is-attention'
                              : slot.kind === 'live'
                                ? 'is-live'
                                : slot.kind === 'called'
                                  ? 'is-called'
                                  : ''
                          }${canTapScore ? ' is-tap' : ''}${
                            matchSavingId === m.id || matchMovingId === m.id ? ' is-saving' : ''
                          }`}
                          role={canTapScore ? 'button' : undefined}
                          tabIndex={canTapScore ? 0 : undefined}
                          onClick={
                            canTapScore
                              ? (e) => {
                                  if ((e.target as HTMLElement).closest('button')) return
                                  scoreMatchQuick(m)
                                }
                              : undefined
                          }
                          onKeyDown={
                            canTapScore
                              ? (e) => {
                                  if (e.key === 'Enter' || e.key === ' ') {
                                    e.preventDefault()
                                    scoreMatchQuick(m)
                                  }
                                }
                              : undefined
                          }
                        >
                          <div className="org-now-top">
                            <strong>{slot.label}</strong>
                            <span className="org-now-kicker">
                              {m.status === 'AWAITING_CONFIRM'
                                ? 'Player score'
                                : slot.kind === 'live'
                                  ? 'Live'
                                  : slot.kind === 'called'
                                    ? 'Go now'
                                    : isDue(m, nowMs)
                                      ? 'Now'
                                      : 'Next'}
                            </span>
                          </div>
                          <p className="org-now-round">{knockoutRoundLabel(m.round, m.stage)}</p>
                          <p className="org-now-vs">
                            {m.team_a_name || m.team_a_placeholder || 'TBD'} vs{' '}
                            {m.team_b_name || m.team_b_placeholder || 'TBD'}
                          </p>
                          {m.score && (m.score.set1_a || m.score.set1_b) ? (
                            <span className="org-now-meta">{formatMatchScore(m.score)}</span>
                          ) : null}
                          {m.scheduled_start && slot.kind === 'next' ? (
                            <span className="org-now-meta">{formatTime(m.scheduled_start)}</span>
                          ) : null}
                          {renderMatchActions(m, true)}
                        </div>
                      )
                    })}
                  </div>
                </section>
              )}

              <section id="org-score-desk" className="org-section org-score-desk">
                <div className="org-section-head">
                  <h2>
                    {hasKnockoutMatches && isKnockoutActive(matches)
                      ? 'Knockout'
                      : 'Score & winners'}
                  </h2>
                  <div className="org-section-actions">
                    {fixturesExist && swappableBracketTeams.length >= 2 ? (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => {
                          setSwapTeamA('')
                          setSwapTeamB('')
                          setShowSwapTeams(true)
                        }}
                      >
                        Swap teams
                      </button>
                    ) : null}
                    {fixturesExist && active.tournament.status !== 'COMPLETED' ? (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => setShowEditTimes(true)}
                      >
                        Fill courts &amp; times
                      </button>
                    ) : null}
                  </div>
                </div>
                {matches.length > 0 && (
                  <div className="org-match-filters">
                    <div className="org-view-toggle" role="group" aria-label="Match view">
                      <button
                        type="button"
                        className={`btn btn-sm ${matchView === 'list' ? 'btn-dark' : 'btn-ghost'}`}
                        onClick={() => setMatchView('list')}
                      >
                        List
                      </button>
                      <button
                        type="button"
                        className={`btn btn-sm ${matchView === 'courts' ? 'btn-dark' : 'btn-ghost'}`}
                        onClick={() => setMatchView('courts')}
                      >
                        Courts
                      </button>
                      {hasKnockoutMatches && (
                        <button
                          type="button"
                          className={`btn btn-sm ${matchView === 'bracket' ? 'btn-dark' : 'btn-ghost'}`}
                          onClick={() => setMatchView('bracket')}
                        >
                          Draw
                        </button>
                      )}
                    </div>
                    {matchView !== 'bracket' && (
                      <select
                        className="form-select"
                        value={matchFilter}
                        onChange={(e) =>
                          setMatchFilter(
                            e.target.value as 'now' | 'upcoming' | 'active' | 'all' | 'done',
                          )
                        }
                        aria-label="Filter matches"
                      >
                        <option value="active">Open</option>
                        <option value="now">Now</option>
                        <option value="upcoming">Next</option>
                        <option value="done">Done</option>
                        <option value="all">All</option>
                      </select>
                    )}
                    {matchView === 'list' && (
                      <select
                        className="form-select"
                        value={courtFilter}
                        onChange={(e) => setCourtFilter(e.target.value)}
                        aria-label="Filter by court"
                      >
                        <option value="all">All courts</option>
                        {courtColumns.map((c) => (
                          <option key={c.number} value={String(c.number)}>
                            {c.name || `Court ${c.number}`}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                )}
                {matchView === 'bracket' && hasKnockoutMatches && (
                  <div className="org-bracket">
                    <p className="muted org-section-lead" style={{ marginTop: 0 }}>
                      Tap a match to set the winner.
                    </p>
                    {championshipMatches.length > 0 && (
                      <div className="org-bracket-block">
                        <TournamentBracket
                          matches={championshipMatches}
                          stage="KNOCKOUT"
                          onScoreMatch={scoreMatchQuick}
                        />
                      </div>
                    )}
                    {plateMatches.length > 0 && (
                      <div className="org-bracket-block">
                        <TournamentBracket
                          matches={plateMatches}
                          stage="PLATE"
                          onScoreMatch={scoreMatchQuick}
                        />
                      </div>
                    )}
                  </div>
                )}
                {matchView === 'courts' && matches.length > 0 && (
                  <div className="org-court-board">
                    {filteredMatches.length === 0 ? (
                      <p className="muted">No matches match this filter.</p>
                    ) : (
                      <>
                        {courtColumns.map((col) => {
                          const courtMatches = filteredMatches.filter((m) => m.court_number === col.number)
                          return (
                            <div key={col.number} className="org-court-col">
                              <h3>{col.name || `Court ${col.number}`}</h3>
                              {courtMatches.length === 0 && <p className="muted">Free</p>}
                              {courtMatches.map((m) => {
                                const canTap = !!(m.team_a_id && m.team_b_id)
                                return (
                                <div
                                  key={m.id}
                                  className={`org-court-card is-${m.status.toLowerCase()}${canTap ? ' is-tap' : ''}${
                                    matchSavingId === m.id || matchMovingId === m.id ? ' is-saving' : ''
                                  }`}
                                  role={canTap ? 'button' : undefined}
                                  tabIndex={canTap ? 0 : undefined}
                                  onClick={
                                    canTap
                                      ? (e) => {
                                          if ((e.target as HTMLElement).closest('button')) return
                                          scoreMatchQuick(m)
                                        }
                                      : undefined
                                  }
                                  onKeyDown={
                                    canTap
                                      ? (e) => {
                                          if (e.key === 'Enter' || e.key === ' ') {
                                            e.preventDefault()
                                            scoreMatchQuick(m)
                                          }
                                        }
                                      : undefined
                                  }
                                >
                                  <strong>
                                    {m.team_a_name || m.team_a_placeholder || 'TBD'} vs{' '}
                                    {m.team_b_name || m.team_b_placeholder || 'TBD'}
                                  </strong>
                                  <span>
                                    {knockoutRoundLabel(m.round, m.stage)}
                                    {m.score ? ` · ${formatMatchScore(m.score)}` : ''}
                                    {m.scheduled_start ? ` · ${formatTime(m.scheduled_start)}` : ''}
                                  </span>
                                  {renderMatchActions(m, true)}
                                </div>
                                )
                              })}
                            </div>
                          )
                        })}
                        {filteredMatches.some((m) => m.court_number == null) && (
                          <div className="org-court-col">
                            <h3>Unassigned</h3>
                            {filteredMatches
                              .filter((m) => m.court_number == null)
                              .map((m) => {
                                const canTap = !!(m.team_a_id && m.team_b_id)
                                return (
                                  <div
                                    key={m.id}
                                    className={`org-court-card is-${m.status.toLowerCase()}${canTap ? ' is-tap' : ''}${
                                      matchSavingId === m.id || matchMovingId === m.id ? ' is-saving' : ''
                                    }`}
                                    role={canTap ? 'button' : undefined}
                                    tabIndex={canTap ? 0 : undefined}
                                    onClick={
                                      canTap
                                        ? (e) => {
                                            if ((e.target as HTMLElement).closest('button')) return
                                            scoreMatchQuick(m)
                                          }
                                        : undefined
                                    }
                                    onKeyDown={
                                      canTap
                                        ? (e) => {
                                            if (e.key === 'Enter' || e.key === ' ') {
                                              e.preventDefault()
                                              scoreMatchQuick(m)
                                            }
                                          }
                                        : undefined
                                    }
                                  >
                                    <strong>
                                      {m.team_a_name || m.team_a_placeholder || 'TBD'} vs{' '}
                                      {m.team_b_name || m.team_b_placeholder || 'TBD'}
                                    </strong>
                                    <span>
                                      {knockoutRoundLabel(m.round, m.stage)}
                                      {m.score ? ` · ${formatMatchScore(m.score)}` : ''}
                                      {m.scheduled_start ? ` · ${formatTime(m.scheduled_start)}` : ''}
                                    </span>
                                    {renderMatchActions(m, true)}
                                  </div>
                                )
                              })}
                          </div>
                        )}
                      </>
                    )}
                  </div>
                )}
                {matchView === 'list' && (
                  <div className="org-table">
                    {filteredMatches.map((m, idx) => {
                      const canScore = !!(m.team_a_id && m.team_b_id)
                      const prev = filteredMatches[idx - 1]
                      const showPath =
                        !!matchPathLabel(m.stage) &&
                        (!prev || prev.stage !== m.stage)
                      const laterRound = !canScore && (m.stage === 'KNOCKOUT' || m.stage === 'PLATE')
                      return (
                        <div key={m.id}>
                          {showPath ? (
                            <p className={`org-path-head org-path-head--${m.stage.toLowerCase()}`}>
                              {matchPathLabel(m.stage)}
                            </p>
                          ) : null}
                          <div
                            className={`org-row ${m.status === 'CALLED' ? 'is-called' : ''} ${m.status === 'LIVE' ? 'is-live' : ''} ${m.status === 'AWAITING_CONFIRM' ? 'is-awaiting' : ''} ${m.stage === 'PLATE' ? 'is-plate' : ''} ${m.stage === 'KNOCKOUT' ? 'is-champ' : ''}${canScore ? ' is-tap' : ''}${
                              matchSavingId === m.id || matchMovingId === m.id ? ' is-saving' : ''
                            }`}
                            role={canScore ? 'button' : undefined}
                            tabIndex={canScore ? 0 : undefined}
                            onClick={
                              canScore
                                ? (e) => {
                                    if ((e.target as HTMLElement).closest('button')) return
                                    scoreMatchQuick(m)
                                  }
                                : undefined
                            }
                            onKeyDown={
                              canScore
                                ? (e) => {
                                    if (e.key === 'Enter' || e.key === ' ') {
                                      e.preventDefault()
                                      scoreMatchQuick(m)
                                    }
                                  }
                                : undefined
                            }
                          >
                            <div>
                              <strong>
                                {knockoutRoundLabel(m.round, m.stage)} ·{' '}
                                {courtLabel(m.court_name, m.court_number)}
                                {m.scheduled_start ? ` · ${formatTime(m.scheduled_start)}` : ''}
                              </strong>
                              <span>
                                {m.team_a_name || m.team_a_placeholder || 'TBD'} vs{' '}
                                {m.team_b_name || m.team_b_placeholder || 'TBD'}
                                {m.score ? ` · ${formatMatchScore(m.score)}` : ''}
                                {m.status === 'AWAITING_CONFIRM' ? ' · Player score' : ''}
                              </span>
                            </div>
                            <div className="org-row-right">
                              {canScore ? (
                                renderMatchActions(m)
                              ) : laterRound ? (
                                <span className="badge badge-draft">After previous round</span>
                              ) : (
                                <span className="badge badge-draft">Waiting for teams</span>
                              )}
                            </div>
                          </div>
                        </div>
                      )
                    })}
                    {matches.length === 0 && (
                      <p className="muted">Generate the draw first.</p>
                    )}
                    {matches.length > 0 && filteredMatches.length === 0 && (
                      <p className="muted">
                        {matchFilter === 'active' ? 'No open matches — try All.' : 'Nothing here.'}
                      </p>
                    )}
                  </div>
                )}
              </section>

              {dayOps.done > 0 ? checkInSection : null}

              <details className="org-section org-announce-block">
                <summary className="org-section-head">
                  <h2>Announce</h2>
                  {announcements.length > 0 ? (
                    <span className="muted">{announcements.length}</span>
                  ) : null}
                </summary>
                {announcements.length > 0 && (
                  <ul className="org-announce-list">
                    {announcements.slice(0, 8).map((a) => (
                      <li key={a.id} className="org-announce-item">
                        <div>
                          <strong>{a.title}</strong>
                          <span>{a.body}</span>
                        </div>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          disabled={deleteAnnounceMut.isPending}
                          onClick={() => {
                            void confirmDialog({
                              title: 'Delete?',
                              message: `Remove “${a.title}”?`,
                              confirmLabel: 'Delete',
                              danger: true,
                            }).then((ok) => {
                              if (ok) deleteAnnounceMut.mutate(a.id)
                            })
                          }}
                        >
                          Delete
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                <div className="form-group">
                  <input
                    className="form-input"
                    placeholder="Title"
                    value={announce.title}
                    onChange={(e) => setAnnounce({ ...announce, title: e.target.value })}
                  />
                </div>
                <div className="form-group">
                  <textarea
                    className="form-textarea"
                    rows={2}
                    placeholder="e.g. Court 4 delayed 10 mins"
                    value={announce.body}
                    onChange={(e) => setAnnounce({ ...announce, body: e.target.value })}
                  />
                </div>
                <button
                  className="btn btn-primary"
                  disabled={!announce.title || !announce.body || announceMut.isPending}
                  onClick={() =>
                    announceMut.mutate({ title: announce.title, body: announce.body })
                  }
                >
                  Post
                </button>
              </details>
              </>
              )}

              {orgPanel === 'settings' && (
              <>
              <section className="org-section org-settings-primary">
                <div className="org-section-head">
                  <h2>Event settings</h2>
                </div>
                <p className="muted org-section-lead" style={{ marginTop: 0 }}>
                  Change name, venue, format, courts, and rules
                  {!fixturesExist ? ' before you generate the draw.' : '.'}
                </p>
                <div className="org-settings-primary-actions">
                  {tournamentDetail ? (
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={() => setShowEdit(true)}
                    >
                      Edit event
                    </button>
                  ) : null}
                  {canReopenRegistration ? (
                    <button
                      type="button"
                      className="btn btn-ghost"
                      disabled={openMut.isPending}
                      onClick={() => openMut.mutate()}
                    >
                      Reopen signup
                    </button>
                  ) : null}
                  {canRedraw ? (
                    <button
                      type="button"
                      className="btn btn-ghost"
                      disabled={generateMut.isPending}
                      title={generateBlockedReason || 'Re-generate draw'}
                      onClick={confirmRedraw}
                    >
                      Redraw
                    </button>
                  ) : null}
                  {fixturesExist ? (
                    <button
                      type="button"
                      className="btn btn-ghost"
                      onClick={() => setShowEditTimes(true)}
                    >
                      Match times
                    </button>
                  ) : null}
                </div>
                {!canReopenRegistration && eventStartedClock && !fixturesExist ? (
                  <p className="muted org-setup-ops-note">
                    Signup locked — event start time has passed.
                  </p>
                ) : null}
              </section>

              <section className="org-section">
                <h2>Sponsors</h2>
                <p className="muted-note" style={{ marginTop: 0 }}>
                  Optional logos on the event page, join flow, and TV.
                </p>
                {sponsors.length > 0 && (
                  <>
                    <div className="org-sponsor-preview" aria-label="Player preview">
                      <p className="org-sponsor-preview-label">Player preview</p>
                      <SponsorStrip sponsors={sponsors} placement="hero" />
                    </div>
                    <ul className="org-sponsor-list">
                      {sponsors.map((s) => (
                        <li key={s.id} className="org-sponsor-item">
                          <div className="org-sponsor-thumb">
                            {s.logo_url ? (
                              <img src={mediaUrl(s.logo_url)} alt="" />
                            ) : (
                              <span aria-hidden>{s.name.slice(0, 1).toUpperCase()}</span>
                            )}
                          </div>
                          <div className="org-sponsor-meta">
                            <strong>
                              {s.name}
                              {s.level === 'MAIN' ? <em> · Featured</em> : null}
                            </strong>
                            {s.website ? (
                              <span className="muted">{s.website.replace(/^https?:\/\//, '')}</span>
                            ) : (
                              <span className="muted">No website</span>
                            )}
                          </div>
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            disabled={deleteSponsorMut.isPending}
                            onClick={() => {
                              void confirmDialog({
                                title: 'Remove sponsor?',
                                message: `Remove “${s.name}” from this event?`,
                                confirmLabel: 'Remove',
                                danger: true,
                              }).then((ok) => {
                                if (ok) deleteSponsorMut.mutate(s.id)
                              })
                            }}
                          >
                            Remove
                          </button>
                        </li>
                      ))}
                    </ul>
                  </>
                )}
                <div className="org-sponsor-form">
                  <div className="form-group">
                    <label className="form-label" htmlFor="sponsor-name">
                      Name
                    </label>
                    <input
                      id="sponsor-name"
                      className="form-input"
                      placeholder="Sponsor name"
                      value={sponsorForm.name}
                      onChange={(e) => setSponsorForm({ ...sponsorForm, name: e.target.value })}
                      maxLength={200}
                      autoCapitalize="words"
                      enterKeyHint="next"
                    />
                  </div>
                  <div className="form-group">
                    <label className="form-label" htmlFor="sponsor-website">
                      Website <span className="muted">(optional)</span>
                    </label>
                    <input
                      id="sponsor-website"
                      className="form-input"
                      type="text"
                      inputMode="url"
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                      placeholder="example.com"
                      value={sponsorForm.website}
                      onChange={(e) => setSponsorForm({ ...sponsorForm, website: e.target.value })}
                      enterKeyHint="done"
                    />
                  </div>
                  <div className="form-group">
                    <label className="form-label" htmlFor="sponsor-logo">
                      Logo <span className="muted">(recommended)</span>
                    </label>
                    <div className={`org-sponsor-upload${sponsorPreview ? ' has-preview' : ''}`}>
                      {sponsorPreview ? (
                        <img src={sponsorPreview} alt="" className="org-sponsor-logo-preview" />
                      ) : (
                        <span className="org-sponsor-upload-hint">Tap to choose logo</span>
                      )}
                      <input
                        key={sponsorLogoKey}
                        id="sponsor-logo"
                        type="file"
                        accept="image/*,.jpg,.jpeg,.png,.webp,.gif"
                        onChange={(e) => {
                          const file = e.target.files?.[0] || null
                          if (!file) {
                            setSponsorForm({ ...sponsorForm, logo: null })
                            return
                          }
                          if (file.size > 2 * 1024 * 1024) {
                            showToast('Logo must be 2MB or smaller')
                            e.target.value = ''
                            return
                          }
                          const type = (file.type || '').toLowerCase()
                          const name = file.name.toLowerCase()
                          const heic =
                            type.includes('heic') ||
                            type.includes('heif') ||
                            name.endsWith('.heic') ||
                            name.endsWith('.heif')
                          if (heic) {
                            showToast('Use JPG or PNG - iPhone HEIC photos aren’t supported yet')
                            e.target.value = ''
                            return
                          }
                          setSponsorForm({ ...sponsorForm, logo: file })
                        }}
                      />
                    </div>
                    {sponsorForm.logo ? (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm org-sponsor-clear-logo"
                        onClick={() => {
                          setSponsorForm({ ...sponsorForm, logo: null })
                          setSponsorLogoKey((k) => k + 1)
                        }}
                      >
                        Clear logo
                      </button>
                    ) : null}
                  </div>
                  <label className="org-sponsor-featured">
                    <input
                      type="checkbox"
                      checked={sponsorForm.featured}
                      onChange={(e) => setSponsorForm({ ...sponsorForm, featured: e.target.checked })}
                    />
                    <span>Featured (shown a bit larger)</span>
                  </label>
                  <button
                    type="button"
                    className="btn btn-primary btn-block"
                    disabled={sponsorForm.name.trim().length < 2 || sponsorMut.isPending || sponsors.length >= 12}
                    onClick={() =>
                      sponsorMut.mutate({
                        name: sponsorForm.name.trim(),
                        website: sponsorForm.website.trim() || undefined,
                        featured: sponsorForm.featured,
                        logo: sponsorForm.logo,
                      })
                    }
                  >
                    {sponsorMut.isPending ? 'Adding…' : 'Add sponsor'}
                  </button>
                  {sponsors.length >= 12 ? (
                    <p className="muted-note" style={{ marginTop: 8 }}>
                      Maximum 12 sponsors reached.
                    </p>
                  ) : null}
                </div>
              </section>

              <section className="org-section">
                <h2>Co-hosts</h2>
                <p className="muted-note" style={{ marginTop: 0 }}>
                  Add a friend who can score and help run the day.
                </p>
                <ul className="org-admin-list">
                  {tournamentAdmins.map((a) => (
                    <li key={`${a.user_id}-${a.role}`}>
                      <div>
                        <strong>{a.full_name}</strong>
                        <span className="muted">
                          {a.email} · {a.is_owner ? 'Owner' : a.role === 'SCORER' ? 'Scorer' : 'Manager'}
                        </span>
                      </div>
                      {isOwner && !a.is_owner && (
                        <div className="org-admin-actions">
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            disabled={transferOwnerMut.isPending}
                            onClick={() => {
                              void confirmDialog({
                                title: 'Transfer ownership?',
                                message: `Make ${a.full_name} the owner? You stay as a co-admin.`,
                                confirmLabel: 'Transfer',
                              }).then((ok) => {
                                if (ok) transferOwnerMut.mutate(a.user_id)
                              })
                            }}
                          >
                            Make owner
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            disabled={removeAdminMut.isPending}
                            onClick={() => {
                              void confirmDialog({
                                title: 'Remove admin?',
                                message: `Remove ${a.full_name} as admin?`,
                                confirmLabel: 'Remove',
                                danger: true,
                              }).then((ok) => {
                                if (ok) removeAdminMut.mutate(a.user_id)
                              })
                            }}
                          >
                            Remove
                          </button>
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
                {isOwner && (
                  <div className="org-admin-add">
                    <div className="form-group">
                      <label className="form-label">Add admin by name or email</label>
                      <input
                        className="form-input"
                        placeholder="Search players…"
                        value={adminQuery}
                        onChange={(e) => void searchAdmins(e.target.value)}
                      />
                    </div>
                    {adminSearching && <p className="muted">Searching…</p>}
                    {adminResults.length > 0 && (
                      <ul className="org-admin-search">
                        {adminResults.slice(0, 6).map((p) => (
                          <li key={p.id}>
                            <span>
                              {p.full_name}
                              {p.university_short ? ` · ${p.university_short}` : ''}
                            </span>
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              disabled={addAdminMut.isPending}
                              onClick={() => addAdminMut.mutate(p.id)}
                            >
                              Add
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </section>
              </>
              )}
            </>
          )}
        </main>
      </div>

      {showMoreMenu && active ? (
        <div
          className="org-more-sheet"
          role="dialog"
          aria-modal="true"
          aria-labelledby="org-more-title"
          onClick={() => setShowMoreMenu(false)}
        >
          <div
            className="org-more-sheet-panel"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="org-more-sheet-handle" aria-hidden />
            <h2 id="org-more-title">More</h2>
            <ul className="org-more-list">
              {tournamentDetail ? (
                <li>
                  <button
                    type="button"
                    onClick={() => {
                      setShowMoreMenu(false)
                      setShowEdit(true)
                    }}
                  >
                    Edit event
                  </button>
                </li>
              ) : null}
              {fixturesExist && active.tournament.slug ? (
                <li>
                  <Link
                    to={`/t/${active.tournament.slug}/fixtures`}
                    onClick={() => setShowMoreMenu(false)}
                  >
                    Master sheet
                  </Link>
                </li>
              ) : null}
              {active.tournament.slug ? (
                <li>
                  <Link
                    to={`/t/${active.tournament.slug}/live`}
                    onClick={() => setShowMoreMenu(false)}
                  >
                    {hostAlsoPlaying ? 'My match' : 'Live board'}
                  </Link>
                </li>
              ) : null}
              {displayPath ? (
                <li>
                  <Link to={displayPath} onClick={() => setShowMoreMenu(false)}>
                    TV display
                  </Link>
                </li>
              ) : null}
              {active.tournament.slug ? (
                <li>
                  <Link
                    to={`/t/${active.tournament.slug}`}
                    onClick={() => setShowMoreMenu(false)}
                  >
                    Event page
                  </Link>
                </li>
              ) : null}
              {active.tournament.status === 'REGISTRATION_OPEN' ? (
                <li>
                  <button
                    type="button"
                    disabled={closeRegMut.isPending}
                    onClick={() => {
                      setShowMoreMenu(false)
                      closeRegMut.mutate()
                    }}
                  >
                    Close signup
                  </button>
                </li>
              ) : null}
              {canReopenRegistration ? (
                <li>
                  <button
                    type="button"
                    disabled={openMut.isPending}
                    onClick={() => {
                      setShowMoreMenu(false)
                      openMut.mutate()
                    }}
                  >
                    Reopen signup
                  </button>
                </li>
              ) : null}
              {canRedraw ? (
                <li>
                  <button
                    type="button"
                    disabled={generateMut.isPending}
                    onClick={() => {
                      setShowMoreMenu(false)
                      confirmRedraw()
                    }}
                  >
                    Redraw
                  </button>
                </li>
              ) : null}
              <li>
                <button
                  type="button"
                  onClick={() => {
                    setShowMoreMenu(false)
                    setOrgPanel('settings')
                  }}
                >
                  Settings
                </button>
              </li>
              {active.tournament.status !== 'CANCELLED' &&
              active.tournament.status !== 'COMPLETED' ? (
                <li>
                  <button
                    type="button"
                    className="is-danger"
                    disabled={cancelMut.isPending}
                    onClick={() => {
                      setShowMoreMenu(false)
                      void confirmDialog({
                        title: 'Cancel event?',
                        message:
                          'Players will no longer be able to register or play. You can restore it later as a draft.',
                        confirmLabel: 'Cancel event',
                        danger: true,
                      }).then((ok) => {
                        if (ok) cancelMut.mutate()
                      })
                    }}
                  >
                    Cancel event
                  </button>
                </li>
              ) : null}
              {isOwner ? (
                <li>
                  <button
                    type="button"
                    className="is-danger"
                    disabled={deleteMut.isPending}
                    onClick={() => {
                      setShowMoreMenu(false)
                      void confirmDialog({
                        title: 'Delete forever?',
                        message: `Permanently delete “${active.tournament.name}”? This removes teams, matches, and scores.`,
                        confirmLabel: 'Delete',
                        danger: true,
                      }).then((ok) => {
                        if (ok) deleteMut.mutate()
                      })
                    }}
                  >
                    Delete event
                  </button>
                </li>
              ) : null}
            </ul>
            <button
              type="button"
              className="btn btn-ghost btn-block org-more-cancel"
              onClick={() => setShowMoreMenu(false)}
            >
              Close
            </button>
          </div>
        </div>
      ) : null}

      {showCreate && isAdmin && (
        <CreateTournamentModal
          onClose={() => setShowCreate(false)}
          onToast={showToast}
          onCreated={(msg, id) => {
            showToast(msg)
            setShowCreate(false)
            if (id) {
              setSelectedId(id)
              setSearchParams({ t: id }, { replace: true })
            }
          }}
        />
      )}
      {showCreate && !isAdmin && (
        <CreatePrivateEventModal
          onClose={() => setShowCreate(false)}
          onCreated={(msg, id) => {
            showToast(msg)
            setShowCreate(false)
            if (id) {
              setSelectedId(id)
              setSearchParams({ t: id }, { replace: true })
            }
          }}
        />
      )}

      {showEdit && tournamentDetail && (
        <EditTournamentModal
          tournament={tournamentDetail}
          fixturesExist={fixturesExist}
          onClose={() => setShowEdit(false)}
          onSaved={(msg) => showToast(msg)}
        />
      )}

      {showEditTimes && tournamentDetail && (
        <EditTimesModal
          tournament={tournamentDetail}
          onClose={() => setShowEditTimes(false)}
          onDone={(msg) => showToast(msg)}
        />
      )}

      {showAddTeam && tid && (
        <AddTeamModal
          tournamentId={tid}
          playFormat={isSingles ? 'SINGLES' : 'DOUBLES'}
          friends={friendOptions}
          onClose={() => setShowAddTeam(false)}
          onAdded={(msg) => {
            showToast(msg)
            qc.invalidateQueries({ queryKey: ['org-teams'] })
            qc.invalidateQueries({ queryKey: ['manage-dashboard'] })
            qc.invalidateQueries({ queryKey: ['tournament', slug] })
          }}
        />
      )}

      {editTeam && tid && (
        <EditEntryModal
          tournamentId={tid}
          team={editTeam}
          isSingles={isSingles}
          canAddPartner={
            !isSingles &&
            !!editTeam.needs_partner &&
            active?.tournament.status !== 'LIVE' &&
            active?.tournament.status !== 'COMPLETED' &&
            active?.tournament.status !== 'CANCELLED' &&
            !fixturesExist
          }
          onClose={() => setEditTeam(null)}
          onSaved={(msg) => {
            showToast(msg)
            setEditTeam(null)
            qc.invalidateQueries({ queryKey: ['org-teams'] })
            qc.invalidateQueries({ queryKey: ['manage-dashboard'] })
            qc.invalidateQueries({ queryKey: ['tournament', slug] })
            qc.invalidateQueries({ queryKey: ['player-view'] })
          }}
        />
      )}

      <GenerateDrawModal
        open={confirmGenerate}
        fixturesExist={fixturesExist}
        isSingles={isSingles}
        playFormat={activePlayFormat}
        format={activeFormat}
        enablePlate={!!tournamentDetail?.enable_plate}
        groupSize={tournamentDetail?.group_size ?? 4}
        teamsAdvancePerGroup={tournamentDetail?.teams_advance_per_group ?? 2}
        championshipSize={tournamentDetail?.championship_size ?? 16}
        plateSize={tournamentDetail?.plate_size ?? 16}
        paidTeams={drawPaidTeams}
        unpaidCount={unpaidCount}
        collectCount={paymentCounts.collect}
        maxTeams={maxTeams}
        drawPreview={drawPreview}
        generateBlockedReason={generateBlockedReason}
        isPending={generateMut.isPending}
        onClose={() => {
          if (!generateMut.isPending) setConfirmGenerate(false)
        }}
        onGenerate={(payload) => generateMut.mutate(payload)}
      />

      {scoreMatch && (
        <div
          className="modal-backdrop score-modal-backdrop org-score-backdrop"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) {
              setScoreMatch(null)
              setScoreError('')
            }
          }}
        >
          <div
            className="score-modal pl-score-sheet org-score-sheet"
            role="dialog"
            aria-modal="true"
            aria-labelledby="score-entry-title"
            onMouseDown={(e) => e.stopPropagation()}
          >
            <h2 id="score-entry-title">
              {scoreMatch.ratings_applied ||
              scoreMatch.status === 'COMPLETED' ||
              scoreMatch.status === 'WALKOVER'
                ? 'Correct result'
                : scoreMatch.status === 'AWAITING_CONFIRM'
                  ? 'Confirm score'
                  : 'Who won?'}
            </h2>
            {scoreMatch.status === 'AWAITING_CONFIRM' ? (
              <p className="muted-note" style={{ marginTop: 0 }}>
                Players submitted this. Confirm as-is, or change it then save.
              </p>
            ) : (
              <p className="muted-note" style={{ marginTop: 0 }}>
                {knockoutRoundLabel(scoreMatch.round, scoreMatch.stage)}
                {' · '}
                {courtLabel(scoreMatch.court_name, scoreMatch.court_number)}
                {scoreMatch.scheduled_start ? ` · ${formatTime(scoreMatch.scheduled_start)}` : ''}
              </p>
            )}
            {(() => {
              const winnerName =
                scoreForm.winner_id === scoreMatch.team_a_id
                  ? scoreMatch.team_a_name || 'Team A'
                  : scoreForm.winner_id === scoreMatch.team_b_id
                    ? scoreMatch.team_b_name || 'Team B'
                    : null
              const hasAnyScore = !!(
                scoreForm.set1_a ||
                scoreForm.set1_b ||
                scoreForm.set2_a ||
                scoreForm.set2_b ||
                scoreForm.set3_a ||
                scoreForm.set3_b
              )
              return (
                <>
                  {scoringMode === 'SIMPLE' ? (
                    <SimpleScorePad
                      sideA={{ id: scoreMatch.team_a_id || '', name: scoreMatch.team_a_name || 'Team A' }}
                      sideB={{ id: scoreMatch.team_b_id || '', name: scoreMatch.team_b_name || 'Team B' }}
                      value={{
                        a: scoreForm.set1_a,
                        b: scoreForm.set1_b,
                        winnerId: scoreForm.winner_id,
                      }}
                      target={tournamentDetail?.points_to_win}
                      pointsRequired={
                        scoreMatch.stage === 'SOCIAL' && scoreForm.status !== 'WALKOVER'
                      }
                      disabled={scoreMut.isPending}
                      onChange={(v) => {
                        setScoreError('')
                        setScoreForm({
                          ...scoreForm,
                          set1_a: v.a,
                          set1_b: v.b,
                          winner_id: v.winnerId,
                        })
                      }}
                    />
                  ) : (
                  <div className="score-team-grid" role="group" aria-label="Who won">
                    <div
                      className={`score-team-card ${
                        scoreForm.winner_id === scoreMatch.team_a_id ? 'is-winner' : ''
                      }`}
                    >
                      <button
                        type="button"
                        className="score-team-win"
                        onClick={() => pickScoreWinner(scoreMatch.team_a_id || '')}
                      >
                        <span className="score-team-win-label">
                          {scoreForm.winner_id === scoreMatch.team_a_id
                            ? 'Winner · tap again'
                            : 'Tap if won'}
                        </span>
                        <strong>{scoreMatch.team_a_name || 'Team A'}</strong>
                      </button>
                    </div>
                    <div
                      className={`score-team-card ${
                        scoreForm.winner_id === scoreMatch.team_b_id ? 'is-winner' : ''
                      }`}
                    >
                      <button
                        type="button"
                        className="score-team-win"
                        onClick={() => pickScoreWinner(scoreMatch.team_b_id || '')}
                      >
                        <span className="score-team-win-label">
                          {scoreForm.winner_id === scoreMatch.team_b_id
                            ? 'Winner · tap again'
                            : 'Tap if won'}
                        </span>
                        <strong>{scoreMatch.team_b_name || 'Team B'}</strong>
                      </button>
                    </div>
                  </div>
                  )}
                  <div className="org-score-meta">
                    <button
                      type="button"
                      className={`btn btn-sm ${scoreForm.status === 'WALKOVER' ? 'btn-dark' : 'btn-ghost'}`}
                      onClick={() =>
                        setScoreForm({
                          ...scoreForm,
                          status: scoreForm.status === 'WALKOVER' ? 'COMPLETED' : 'WALKOVER',
                        })
                      }
                    >
                      Walkover
                    </button>
                    {winnerName && !hasAnyScore ? (
                      <span className="muted-note org-score-hint">
                        {scoreMatch.stage === 'SOCIAL' && scoreForm.status !== 'WALKOVER' ? 'Points decide the leaderboard, so add the score.' : `No score — ${winnerName} still gets the win.`}
                      </span>
                    ) : null}
                  </div>
                  {scoringMode !== 'SIMPLE' && (
                    <details className="org-score-sets" open={hasAnyScore}>
                      <summary>Set scores (optional)</summary>
                      <div className="score-sides-label">
                        <div>
                          <span className="muted-note">A</span>
                          <strong>{scoreMatch.team_a_name || 'Team A'}</strong>
                        </div>
                        <div>
                          <span className="muted-note">B</span>
                          <strong>{scoreMatch.team_b_name || 'Team B'}</strong>
                        </div>
                      </div>
                      <div className="score-grid">
                        {(
                          [
                            ['set1_a', 'set1_b', 'Set 1', 1] as const,
                            ['set2_a', 'set2_b', 'Set 2', 2] as const,
                            ...(scoreForm.set3_a > 0 ||
                            scoreForm.set3_b > 0 ||
                            scoreForm.current_set >= 3 ||
                            (scoreForm.set1_a !== scoreForm.set1_b &&
                              scoreForm.set2_a !== scoreForm.set2_b &&
                              (scoreForm.set1_a > scoreForm.set1_b) !==
                                (scoreForm.set2_a > scoreForm.set2_b))
                              ? ([['set3_a', 'set3_b', 'Set 3', 3]] as const)
                              : []),
                          ] as const
                        ).map(([ka, kb, label, setNum]) => {
                          const isDecider = label === 'Set 3'
                          const maxGames = isDecider ? 15 : 7
                          return (
                            <div key={label} className="form-group pl-score-row">
                              <label>{isDecider ? 'Set 3 / TB' : label}</label>
                              <div className="score-pair pl-score-pair">
                                <ScoreStep
                                  label={`${label} side A`}
                                  value={scoreForm[ka]}
                                  max={maxGames}
                                  onChange={(n) =>
                                    setScoreForm({
                                      ...scoreForm,
                                      [ka]: n,
                                      current_set: Math.max(scoreForm.current_set, setNum),
                                    })
                                  }
                                />
                                <span className="pl-score-dash">–</span>
                                <ScoreStep
                                  label={`${label} side B`}
                                  value={scoreForm[kb]}
                                  max={maxGames}
                                  onChange={(n) =>
                                    setScoreForm({
                                      ...scoreForm,
                                      [kb]: n,
                                      current_set: Math.max(scoreForm.current_set, setNum),
                                    })
                                  }
                                />
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    </details>
                  )}
                </>
              )
            })()}
            {scoreMatch.ratings_applied && (
              <p className="muted-note" style={{ margin: '0.75rem 0 0' }}>
                Ratings already applied - this corrects standings and the bracket only.
              </p>
            )}
            {scoreError && <p className="auth-error">{scoreError}</p>}
            <div className="modal-actions pl-score-actions">
              <button
                type="button"
                className="btn btn-primary"
                onClick={saveScore}
                disabled={
                  scoreMut.isPending ||
                  ((scoreForm.status === 'COMPLETED' || scoreForm.status === 'WALKOVER') &&
                    !scoreForm.winner_id &&
                    scoringMode === 'SIMPLE')
                }
              >
                {(() => {
                  if (scoreMut.isPending) return 'Saving…'
                  const winnerName =
                    scoreForm.winner_id === scoreMatch.team_a_id
                      ? scoreMatch.team_a_name || 'Team A'
                      : scoreForm.winner_id === scoreMatch.team_b_id
                        ? scoreMatch.team_b_name || 'Team B'
                        : null
                  const hasAnyScore = !!(
                    scoreForm.set1_a ||
                    scoreForm.set1_b ||
                    scoreForm.set2_a ||
                    scoreForm.set2_b ||
                    scoreForm.set3_a ||
                    scoreForm.set3_b
                  )
                  if (
                    scoreMatch.ratings_applied ||
                    scoreMatch.status === 'COMPLETED' ||
                    scoreMatch.status === 'WALKOVER'
                  ) {
                    return winnerName ? `Save · ${winnerName} wins` : 'Save correction'
                  }
                  if (scoreMatch.status === 'AWAITING_CONFIRM') {
                    return winnerName ? `Confirm · ${winnerName} wins` : 'Confirm result'
                  }
                  if (!winnerName) {
                    if (scoringMode !== 'SIMPLE' && hasAnyScore) return 'Save result'
                    return 'Tap who won'
                  }
                  return hasAnyScore
                    ? `Save · ${winnerName} wins`
                    : `Save · ${winnerName} wins (no score)`
                })()}
              </button>
              {(scoreMatch.status === 'COMPLETED' ||
                scoreMatch.status === 'WALKOVER' ||
                scoreMatch.status === 'AWAITING_CONFIRM') && (
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={clearScore}
                  disabled={scoreMut.isPending}
                  title="Undo result and put match back in the queue"
                >
                  Clear result
                </button>
              )}
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => {
                  setScoreMatch(null)
                  setScoreError('')
                }}
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {showSwapTeams && (
        <div
          className="modal-backdrop"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setShowSwapTeams(false)
          }}
        >
          <div
            className="modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="swap-teams-title"
            onClick={(e) => e.stopPropagation()}
          >
            <h2 id="swap-teams-title">Swap bracket teams</h2>
            <p className="muted-note" style={{ marginTop: 0 }}>
              Swaps two teams between their Cup/Shield seats. Match times and courts stay where they
              are.
            </p>
            <div className="form-group">
              <label className="form-label" htmlFor="swap-team-a">
                Team A
              </label>
              <select
                id="swap-team-a"
                className="form-select"
                value={swapTeamA}
                onChange={(e) => setSwapTeamA(e.target.value)}
              >
                <option value="">Select team…</option>
                {swappableBracketTeams.map((t) => (
                  <option key={t.id} value={t.id} disabled={t.id === swapTeamB}>
                    {t.name} ({t.path})
                  </option>
                ))}
              </select>
            </div>
            <div className="form-group">
              <label className="form-label" htmlFor="swap-team-b">
                Team B
              </label>
              <select
                id="swap-team-b"
                className="form-select"
                value={swapTeamB}
                onChange={(e) => setSwapTeamB(e.target.value)}
              >
                <option value="">Select team…</option>
                {swappableBracketTeams.map((t) => (
                  <option key={t.id} value={t.id} disabled={t.id === swapTeamA}>
                    {t.name} ({t.path})
                  </option>
                ))}
              </select>
            </div>
            <div className="modal-actions">
              <button type="button" className="btn btn-ghost" onClick={() => setShowSwapTeams(false)}>
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={
                  swapTeamsMut.isPending || !tid || !swapTeamA || !swapTeamB || swapTeamA === swapTeamB
                }
                onClick={() => swapTeamsMut.mutate()}
              >
                {swapTeamsMut.isPending ? 'Swapping…' : 'Swap teams'}
              </button>
            </div>
          </div>
        </div>
      )}

      {moveMatch && (
        <div
          className="modal-backdrop"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setMoveMatch(null)
          }}
        >
          <div
            className="modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="move-match-title"
            onClick={(e) => e.stopPropagation()}
          >
            <h2 id="move-match-title">Court &amp; time</h2>
            <p className="muted" style={{ marginBottom: '1rem' }}>
              {moveMatch.team_a_name || 'TBD'} vs {moveMatch.team_b_name || 'TBD'}
            </p>
            <p className="muted-note" style={{ marginTop: 0 }}>
              Only changes court or kickoff time. Score and who advances stay the same.
            </p>
            <div className="form-group">
              <label className="form-label">Court</label>
              <select
                className="form-select"
                value={moveForm.court_number}
                onChange={(e) => setMoveForm({ ...moveForm, court_number: Number(e.target.value) })}
              >
                {(tournamentDetail?.courts || courtNumbers.map((n) => ({ number: n, name: `Court ${n}` }))).map(
                  (c: { number: number; name: string }) => (
                    <option key={c.number} value={c.number}>
                      {c.name}
                    </option>
                  ),
                )}
              </select>
            </div>
            <div className="form-group">
              <label className="form-label">Scheduled time</label>
              <input
                className="form-input"
                type="time"
                value={moveForm.scheduled_time}
                onChange={(e) => setMoveForm({ ...moveForm, scheduled_time: e.target.value })}
              />
            </div>
            <div className="modal-actions">
              <button type="button" className="btn btn-ghost" onClick={() => setMoveMatch(null)}>
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={moveMut.isPending || !moveMatch?.id}
                onClick={() => {
                  if (!moveMatch?.id) return
                  const matchId = moveMatch.id
                  const data: Record<string, unknown> = {
                    court_number: moveForm.court_number,
                  }
                  if (moveForm.scheduled_time) {
                    const datePart =
                      tournamentDetail?.event_date?.slice(0, 10) ||
                      (moveMatch.scheduled_start
                        ? String(moveMatch.scheduled_start).slice(0, 10)
                        : null) ||
                      new Date().toISOString().slice(0, 10)
                    data.scheduled_start = new Date(
                      `${datePart}T${moveForm.scheduled_time}:00`,
                    ).toISOString()
                  }
                  moveMut.mutate({ matchId, data })
                }}
              >
                {moveMut.isPending ? 'Saving…' : 'Save'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}


function EditEntryModal({
  tournamentId,
  team,
  isSingles,
  canAddPartner,
  onClose,
  onSaved,
}: {
  tournamentId: string
  team: TournamentTeam
  isSingles: boolean
  canAddPartner: boolean
  onClose: () => void
  onSaved: (msg: string) => void
}) {
  const players = team.players || []
  const [teamName, setTeamName] = useState(team.name)
  const [teamGender, setTeamGender] = useState(() => normalizeTeamGender(team.gender))
  const [playerForms, setPlayerForms] = useState(
    () =>
      players.map((p) => ({
        user_id: p.user_id,
        slot: p.slot,
        full_name: p.full_name || '',
        email: p.email || '',
        phone: p.phone || '',
        student_number: p.student_number || '',
        must_set_password: !!p.must_set_password,
        hasEmail: !!p.email,
      })),
  )
  const [partnerName, setPartnerName] = useState('')
  const [partnerEmail, setPartnerEmail] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)

  const emailOk = (raw: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw.trim().toLowerCase())

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault()
    if (saving) return
    setError('')
    if (teamName.trim().length < 2) {
      setError(isSingles ? 'Enter an entry name' : 'Enter a team name')
      return
    }
    for (const p of playerForms) {
      if (p.full_name.trim().length < 2) {
        setError('Each player needs a name')
        return
      }
      if (p.hasEmail || p.email.trim()) {
        if (!emailOk(p.email)) {
          setError('Each player needs a valid email')
          return
        }
      }
    }
    const emails = playerForms
      .map((p) => p.email.trim().toLowerCase())
      .filter(Boolean)
    if (new Set(emails).size !== emails.length) {
      setError('Players on a team need different emails')
      return
    }
    if (canAddPartner) {
      const email = partnerEmail.trim()
      const name = partnerName.trim()
      if (email || name) {
        if (!emailOk(email) || name.length < 2) {
          setError('Enter the new partner’s name and email')
          return
        }
        if (emails.includes(email.toLowerCase())) {
          setError('Partner email must be different from players already on the team')
          return
        }
      }
    }

    const claimedEmailChanges = playerForms.filter((p) => {
      const original = players.find((x) => x.user_id === p.user_id)
      if (!original || original.must_set_password) return false
      const next = p.email.trim().toLowerCase()
      const prev = (original.email || '').toLowerCase()
      return !!next && next !== prev
    })
    if (claimedEmailChanges.length > 0) {
      const ok = await confirmDialog({
        title: 'Change login email?',
        message:
          claimedEmailChanges.length === 1
            ? `This updates ${claimedEmailChanges[0].full_name || 'their'} login email for the whole app.`
            : 'This updates login emails for claimed accounts across the whole app.',
        confirmLabel: 'Change email',
      })
      if (!ok) return
    }

    setSaving(true)
    try {
      const nextGender = teamGender || null
      const prevGender = normalizeTeamGender(team.gender) || null
      const nameChanged = teamName.trim() !== team.name
      const genderChanged = nextGender !== prevGender
      if (nameChanged || genderChanged) {
        await tournamentApi.updateTeam(tournamentId, team.id, {
          ...(nameChanged ? { name: teamName.trim() } : {}),
          ...(genderChanged ? { gender: nextGender } : {}),
        })
      }
      const failures: string[] = []
      for (const p of playerForms) {
        const original = players.find((x) => x.user_id === p.user_id)
        if (!original) continue
        const patch: {
          full_name?: string
          email?: string
          phone?: string | null
          student_number?: string | null
        } = {}
        if (p.full_name.trim() !== (original.full_name || '')) patch.full_name = p.full_name.trim()
        if (
          p.email.trim() &&
          p.email.trim().toLowerCase() !== (original.email || '').toLowerCase()
        ) {
          patch.email = p.email.trim().toLowerCase()
        }
        if ((p.phone || '') !== (original.phone || '')) patch.phone = p.phone.trim() || null
        if ((p.student_number || '') !== (original.student_number || '')) {
          patch.student_number = p.student_number.trim() || null
        }
        if (Object.keys(patch).length === 0) continue
        try {
          await tournamentApi.updateTeamPlayer(tournamentId, team.id, p.user_id, patch)
        } catch (err: unknown) {
          failures.push(
            apiErrorMessage(err, `Could not update ${p.full_name.trim() || 'player'}`),
          )
        }
      }
      if (failures.length > 0) {
        setError(failures[0])
        return
      }
      if (canAddPartner && partnerEmail.trim() && partnerName.trim().length >= 2) {
        await tournamentApi.addTeamPartner(tournamentId, team.id, {
          partner_email: partnerEmail.trim().toLowerCase(),
          partner_name: partnerName.trim(),
        })
        onSaved('Partner added - invite emailed')
        return
      }
      onSaved('Entry updated')
    } catch (err: unknown) {
      setError(apiErrorMessage(err, 'Could not update entry'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (!saving && e.target === e.currentTarget) onClose()
      }}
    >
      <div
        className="modal modal-wide"
        role="dialog"
        aria-modal="true"
        aria-labelledby="edit-entry-title"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <h2 id="edit-entry-title">Edit entry</h2>
        <p className="muted" style={{ marginBottom: '1rem' }}>
          {canAddPartner
            ? 'Update details, or add the missing partner by email so they get the usual invite.'
            : 'Update the team name and player details.'}
        </p>
        <form onSubmit={onSubmit} className="org-edit-entry-form">
          <div className="form-group">
            <label className="form-label" htmlFor="edit-team-name">
              {isSingles ? 'Entry name' : 'Team name'}
            </label>
            <input
              id="edit-team-name"
              className="form-input"
              value={teamName}
              onChange={(e) => setTeamName(e.target.value)}
              required
              minLength={2}
              autoCapitalize="words"
              enterKeyHint="next"
            />
          </div>

          <div className="form-group">
            <label className="form-label" htmlFor="edit-team-gender">
              Gender (for draw)
            </label>
            <select
              id="edit-team-gender"
              className="form-select"
              value={teamGender}
              onChange={(e) => setTeamGender(normalizeTeamGender(e.target.value))}
            >
              {TEAM_GENDER_OPTIONS.map((opt) => (
                <option key={opt.label} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
            <p className="form-hint">For “Group by gender” on generate. Not set / mixed can share a group.</p>
          </div>

          {playerForms.length === 0 && (
            <p className="muted-note">
              Player contact details aren’t loaded yet - close and reopen Edit, or refresh the page.
            </p>
          )}

          {playerForms.map((p, idx) => (
            <fieldset key={p.user_id} className="org-edit-player">
              <legend>
                {isSingles ? 'Player' : p.slot === 1 ? 'Captain' : 'Partner'}
                {p.must_set_password ? ' · invite pending' : ''}
              </legend>
              <div className="form-group">
                <label className="form-label" htmlFor={`edit-name-${p.user_id}`}>
                  Name
                </label>
                <input
                  id={`edit-name-${p.user_id}`}
                  className="form-input"
                  value={p.full_name}
                  onChange={(e) =>
                    setPlayerForms((rows) =>
                      rows.map((r, i) => (i === idx ? { ...r, full_name: e.target.value } : r)),
                    )
                  }
                  required
                  minLength={2}
                  autoComplete="name"
                  autoCapitalize="words"
                  enterKeyHint="next"
                />
              </div>
              <div className="form-group">
                <label className="form-label" htmlFor={`edit-email-${p.user_id}`}>
                  Email
                </label>
                <input
                  id={`edit-email-${p.user_id}`}
                  className="form-input"
                  type="email"
                  value={p.email}
                  onChange={(e) =>
                    setPlayerForms((rows) =>
                      rows.map((r, i) => (i === idx ? { ...r, email: e.target.value } : r)),
                    )
                  }
                  required={p.hasEmail}
                  autoComplete="email"
                  inputMode="email"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  enterKeyHint="next"
                />
                {!p.must_set_password && p.hasEmail && (
                  <p className="muted-note">Changing email updates their login for the whole app.</p>
                )}
              </div>
              <div className="form-group">
                <label className="form-label" htmlFor={`edit-phone-${p.user_id}`}>
                  Phone <span className="muted">(optional)</span>
                </label>
                <input
                  id={`edit-phone-${p.user_id}`}
                  className="form-input"
                  type="tel"
                  value={p.phone}
                  onChange={(e) =>
                    setPlayerForms((rows) =>
                      rows.map((r, i) => (i === idx ? { ...r, phone: e.target.value } : r)),
                    )
                  }
                  autoComplete="tel"
                  inputMode="tel"
                  enterKeyHint="next"
                />
              </div>
              <div className="form-group">
                <label className="form-label" htmlFor={`edit-student-${p.user_id}`}>
                  Student number <span className="muted">(optional)</span>
                </label>
                <input
                  id={`edit-student-${p.user_id}`}
                  className="form-input"
                  value={p.student_number}
                  onChange={(e) =>
                    setPlayerForms((rows) =>
                      rows.map((r, i) =>
                        i === idx ? { ...r, student_number: e.target.value } : r,
                      ),
                    )
                  }
                  enterKeyHint="done"
                />
              </div>
            </fieldset>
          ))}

          {canAddPartner && (
            <fieldset className="org-edit-player org-edit-player--add">
              <legend>Add partner</legend>
              <p className="muted-note">
                They get the usual invite - signup if new, or Accept / Decline if they already have
                an account.
              </p>
              <div className="form-group">
                <label className="form-label" htmlFor="edit-partner-name">
                  Partner name
                </label>
                <input
                  id="edit-partner-name"
                  className="form-input"
                  value={partnerName}
                  onChange={(e) => setPartnerName(e.target.value)}
                  placeholder="Full name"
                  autoComplete="name"
                  autoCapitalize="words"
                  enterKeyHint="next"
                />
              </div>
              <div className="form-group">
                <label className="form-label" htmlFor="edit-partner-email">
                  Partner email
                </label>
                <input
                  id="edit-partner-email"
                  className="form-input"
                  type="email"
                  value={partnerEmail}
                  onChange={(e) => setPartnerEmail(e.target.value)}
                  placeholder="partner@college.ie"
                  autoComplete="email"
                  inputMode="email"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  enterKeyHint="done"
                />
              </div>
            </fieldset>
          )}

          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
          <div className="modal-actions">
            <button type="button" className="btn btn-ghost" onClick={onClose} disabled={saving}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving ? 'Saving…' : canAddPartner && partnerEmail.trim() ? 'Save & invite' : 'Save'}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}

function AddTeamModal({
  tournamentId,
  playFormat = 'DOUBLES',
  friends,
  onClose,
  onAdded,
}: {
  tournamentId: string
  playFormat?: string
  friends: Array<{ user_id: string; full_name: string; university_short?: string | null }>
  onClose: () => void
  onAdded: (msg: string) => void
}) {
  const singles = playFormat === 'SINGLES'
  const [teamName, setTeamName] = useState('')
  const [player1Id, setPlayer1Id] = useState('')
  const [player2Id, setPlayer2Id] = useState('')
  const [search, setSearch] = useState('')
  const [picked, setPicked] = useState<PlayerSearch[]>([])
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)

  const { data: searchResults = [] } = useQuery({
    queryKey: ['player-search-org', search],
    queryFn: async () => (await communityApi.searchPlayers(search.trim())).data,
    enabled: search.trim().length >= 2,
  })

  const options = useMemo(() => {
    const byId = new Map<string, { user_id: string; full_name: string; university_short?: string | null }>()
    for (const f of friends) {
      byId.set(f.user_id, f)
    }
    for (const p of picked) {
      byId.set(p.id, {
        user_id: p.id,
        full_name: p.full_name,
        university_short: p.university_short,
      })
    }
    return Array.from(byId.values())
  }, [friends, picked])

  const addFromSearch = (p: PlayerSearch) => {
    setPicked((prev) => (prev.some((x) => x.id === p.id) ? prev : [...prev, p]))
    if (!player1Id) setPlayer1Id(p.id)
    else if (!singles && !player2Id && p.id !== player1Id) setPlayer2Id(p.id)
    setSearch('')
  }

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault()
    setError('')
    if (teamName.trim().length < 2) {
      setError(singles ? 'Enter a player / entry name' : 'Enter a team name')
      return
    }
    if (!player1Id) {
      setError('Pick a player')
      return
    }
    if (!singles && (!player2Id || player1Id === player2Id)) {
      setError('Pick two different players')
      return
    }
    setSaving(true)
    try {
      await tournamentApi.adminAddTeam(tournamentId, {
        team_name: teamName.trim(),
        player1_id: player1Id,
        ...(singles ? {} : { player2_id: player2Id }),
      })
      onAdded(singles ? 'Player added (entry fee waived)' : 'Team added (entry fee waived)')
      onClose()
    } catch (err: unknown) {
      setError(apiErrorMessage(err, 'Could not add entry'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (!saving && e.target === e.currentTarget) onClose()
      }}
    >
      <div
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="add-team-title"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <h2 id="add-team-title">{singles ? 'Add player' : 'Add team'}</h2>
        <p className="muted" style={{ marginBottom: '1rem' }}>
          {singles
            ? 'Adds a singles entry and marks them paid (fee waived).'
            : 'Adds a doubles pair and marks them paid (fee waived). Use friends or search by name.'}
        </p>
        <form onSubmit={onSubmit}>
          <div className="form-group">
            <label className="form-label" htmlFor="add-team-name">
              {singles ? 'Entry name' : 'Team name'}
            </label>
            <input
              id="add-team-name"
              className="form-input"
              value={teamName}
              onChange={(e) => setTeamName(e.target.value)}
              required
              minLength={2}
              placeholder={singles ? 'e.g. Aoife Murphy' : 'e.g. UL Smash'}
            />
          </div>
          <div className="form-group">
            <label className="form-label" htmlFor="add-p1">
              {singles ? 'Player' : 'Player 1'}
            </label>
            <select
              id="add-p1"
              className="form-select"
              value={player1Id}
              onChange={(e) => setPlayer1Id(e.target.value)}
              required
            >
              <option value="">Select player</option>
              {options.map((p) => (
                <option key={p.user_id} value={p.user_id} disabled={p.user_id === player2Id}>
                  {p.full_name}
                  {p.university_short ? ` (${p.university_short})` : ''}
                </option>
              ))}
            </select>
          </div>
          {!singles && (
            <div className="form-group">
              <label className="form-label" htmlFor="add-p2">
                Player 2
              </label>
              <select
                id="add-p2"
                className="form-select"
                value={player2Id}
                onChange={(e) => setPlayer2Id(e.target.value)}
                required
              >
                <option value="">Select player</option>
                {options.map((p) => (
                  <option key={p.user_id} value={p.user_id} disabled={p.user_id === player1Id}>
                    {p.full_name}
                    {p.university_short ? ` (${p.university_short})` : ''}
                  </option>
                ))}
              </select>
            </div>
          )}
          <div className="form-group">
            <label className="form-label" htmlFor="add-search">
              Search players
            </label>
            <input
              id="add-search"
              className="form-input"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Type a name"
              autoComplete="off"
            />
            {search.trim().length >= 2 && (
              <div className="org-search-results">
                {searchResults.length === 0 && <p className="muted-note">No matches</p>}
                {searchResults.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className="org-search-hit"
                    onClick={() => addFromSearch(p)}
                  >
                    <strong>{p.full_name}</strong>
                    <span>
                      {p.university_short || 'Player'} · {p.points} pts
                    </span>
                  </button>
                ))}
              </div>
            )}
            {friends.length === 0 && options.length === 0 && (
              <p className="muted-note">Add friends under Friends, or search for players above.</p>
            )}
          </div>
          {error && <p className="form-error">{error}</p>}
          <div className="modal-actions">
            <button type="button" className="btn btn-ghost" onClick={onClose} disabled={saving}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving ? 'Adding...' : singles ? 'Add player' : 'Add team'}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
