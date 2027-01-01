import axios from 'axios'
import { apiBaseUrl } from '../native/platform'
import { clearAuthStorage, getAuthToken } from '../utils/authStorage'

const api = axios.create({
  baseURL: apiBaseUrl(),
  headers: { 'Content-Type': 'application/json' },
  timeout: 20_000,
})

api.interceptors.request.use((config) => {
  const token = getAuthToken()
  if (token) {
    config.headers.Authorization = `Bearer ${token}`
  }
  if (typeof FormData !== 'undefined' && config.data instanceof FormData) {
    // Let the browser set multipart boundary (AxiosHeaders needs .delete / set false)
    const headers = config.headers
    if (headers && typeof (headers as { delete?: (k: string) => void }).delete === 'function') {
      ;(headers as { delete: (k: string) => void }).delete('Content-Type')
    } else if (headers) {
      delete (headers as Record<string, unknown>)['Content-Type']
    }
  }
  return config
})

api.interceptors.response.use(
  (res) => res,
  (error) => {
    if (error?.response?.status === 401) {
      const url = String(error.config?.url || '')
      const hadToken = !!getAuthToken()
      if (hadToken && !url.includes('/auth/login')) {
        clearAuthStorage()
        window.dispatchEvent(new Event('isp:logout'))

        // Only bounce to login on routes that require auth - public pages stay put
        const path = window.location.pathname
        const isTournamentJoin = /\/t\/[^/]+\/(join|confirmed)/.test(path)
        const isCommunityPrivate =
          path.startsWith('/community/') && !path.startsWith('/community/join/')
        // Live boards are public - don't kick viewers to login on a stale token
        const needsAuth =
          path.startsWith('/manage') || path.startsWith('/organiser') ||
          path.startsWith('/admin') ||
          isCommunityPrivate ||
          isTournamentJoin
        if (needsAuth && !path.startsWith('/login') && !path.startsWith('/signup')) {
          const next = encodeURIComponent(path + window.location.search)
          window.location.assign(`/login?next=${next}`)
        }
      }
    }
    return Promise.reject(error)
  },
)

export type User = {
  id: string
  email: string
  full_name: string
  phone?: string | null
  role: string
  university_id?: string | null
  student_number?: string | null
  is_active: boolean
}

export type Tournament = {
  id: string
  name: string
  slug: string
  location: string
  venue: string
  event_date: string
  start_time: string
  number_of_courts: number
  entry_fee_cents: number
  currency: string
  pay_on_arrival: boolean
  /** When false, leave copy says it's too close for a refund */
  refunds_on_withdrawal?: boolean
  max_teams: number
  registration_deadline?: string | null
  format: string
  play_format?: string
  rules?: string | null
  description?: string | null
  status: string
  organiser_id: string
  match_duration_minutes: number
  group_size: number
  teams_advance_per_group: number
  enable_plate?: boolean
  championship_size?: number
  plate_size?: number
  /** Americano / Mexicano planned rounds */
  social_rounds?: number
  /** SIMPLE = winner + optional points (default); BEST_OF_3 = set scoring */
  scoring_mode?: 'SIMPLE' | 'BEST_OF_3' | string
  /** SIMPLE: first to this many points (default 21) */
  points_to_win?: number
  /** Local HH:MM for lunch start when generating (null = none) */
  lunch_break_start?: string | null
  lunch_break_minutes?: number
  registered_teams: number
  invite_code?: string | null
  /** Listed on landing / public browse - admin-created events only */
  is_official?: boolean
  courts?: Array<{ number: number; name: string; id: string }>
  registration_fields?: TournamentRegistrationField[]
  can_manage?: boolean
  /** True when the logged-in viewer is on a team for this tournament */
  viewer_entered?: boolean
  /** Auto day-before / late-joiner reminders (manual Send now still works when false) */
  reminders_enabled?: boolean
  reminder_subject?: string | null
  reminder_body?: string | null
}

export type TournamentRegistrationField = {
  id: string
  key: string
  label: string
  field_type: 'text' | 'select' | 'boolean' | string
  options: string[]
  required: boolean
  scope: 'player' | 'team' | string
  sort_order: number
}

export type CustomAnswer = {
  field_id: string
  field_key: string
  label: string
  scope: string
  slot?: number | null
  player_name?: string | null
  value: string
  fulfilled?: boolean
  fulfilled_at?: string | null
}

export type TournamentAdmin = {
  id: string
  tournament_id: string
  user_id: string
  full_name: string
  email: string
  role: string
  is_owner: boolean
  created_at?: string | null
}

export type FreeEntry = {
  id: string
  tournament_id: string
  email: string
  note?: string | null
  used: boolean
  used_by_registration_id?: string | null
  created_at?: string | null
}

export type TournamentAnnouncement = {
  id: string
  tournament_id: string
  title: string
  body: string
  is_pinned: boolean
  created_at: string
}

export type TournamentSponsor = {
  id: string
  name: string
  logo_url?: string | null
  website?: string | null
  description?: string | null
  level: string
  has_logo?: boolean
}

export type TournamentTeamPlayer = {
  user_id: string
  slot: number
  full_name: string
  email?: string | null
  phone?: string | null
  student_number?: string | null
  must_set_password?: boolean
  invitation_accepted?: boolean
}

/** Team row returned by admin team list / check-in / withdraw */
export type TournamentTeam = {
  id: string
  tournament_id: string
  name: string
  university_id?: string | null
  university_short?: string | null
  seed?: number | null
  checked_in: boolean
  withdrawn: boolean
  withdrawn_at?: string | null
  /** M | F | X — organiser-set for gender-aware draws */
  gender?: string | null
  player_names: string[]
  players?: TournamentTeamPlayer[]
  needs_partner?: boolean
  payment_status?: string | null
  payment_via?: string | null
  created_at?: string | null
  custom_answers?: CustomAnswer[]
}

/** Admin manage hub tournament row (API: /api/organiser/dashboard) */
export type ManageDashRow = {
  tournament: Tournament
  teams: number
  players: number
  revenue_cents: number
  paid_registrations: number
  live_matches: number
  completed_matches: number
  total_matches?: number
  scores_to_confirm?: number
  has_fixtures?: boolean
  checked_in: number
  is_owner?: boolean
  can_manage_admins?: boolean
}

export type Match = {
  id: string
  tournament_id: string
  round: string
  stage: string
  court_number?: number | null
  court_name?: string | null
  scheduled_start?: string | null
  team_a_id?: string | null
  team_b_id?: string | null
  team_a_name?: string | null
  team_b_name?: string | null
  team_a_placeholder?: string | null
  team_b_placeholder?: string | null
  status: string
  winner_id?: string | null
  ratings_applied?: boolean
  entered_by_id?: string | null
  confirmed_by_id?: string | null
  /** When the score went in, i.e. when the court came free. */
  finished_at?: string | null
  sort_order?: number
  next_match_id?: string | null
  next_match_slot?: string | null
  can_i_score?: boolean
  needs_my_confirm?: boolean
  score_submitted_by_me?: boolean
  /** Which side the signed-in player is on (also set for Americano / Mexicano pairs). */
  my_side?: 'A' | 'B' | null
  score?: {
    set1_a: number
    set1_b: number
    set2_a: number
    set2_b: number
    set3_a: number
    set3_b: number
    current_set: number
  } | null
}

export type University = {
  id: string
  name: string
  short_name: string
  slug: string
}

export type ProfileMedia = {
  id: string
  media_type: string
  url: string
  caption?: string | null
  sort_order: number
  is_avatar: boolean
  created_at?: string | null
}

export type RankingRow = {
  id: string
  full_name: string
  university_name?: string | null
  university_short?: string | null
  points: number
  rank_ireland?: number | null
  tournaments_played: number
  matches_played: number
  wins: number
  losses: number
  bio?: string | null
  avatar_url?: string | null
  media?: ProfileMedia[]
  is_own_profile?: boolean
}

export type PlayerSearch = {
  id: string
  full_name: string
  university_short?: string | null
  points: number
  friendship_status?: string | null
}

export type Friendship = {
  id: string
  user_id: string
  full_name: string
  university_short?: string | null
  points: number
  status: string
  direction: 'incoming' | 'outgoing' | 'friend'
  created_at: string
}

export type CompetitionMember = {
  user_id: string
  full_name: string
  role: string
  points: number
  wins: number
  losses: number
  comp_wins: number
  comp_losses: number
}

export type Competition = {
  id: string
  name: string
  slug: string
  description?: string | null
  format: string
  status: string
  invite_code: string
  created_by_id: string
  created_by_name: string
  max_players: number
  number_of_courts: number
  member_count: number
  members: CompetitionMember[]
  is_member: boolean
  is_owner: boolean
}

export type RatingDelta = {
  user_id: string
  full_name: string
  delta: number
  rating_after: number
  won: boolean
}

export type CommunityMatch = {
  id: string
  competition_id: string
  competition_name?: string | null
  competition_slug?: string | null
  format: string
  status: string
  player_a1_id: string
  player_a1_name: string
  player_a2_id?: string | null
  player_a2_name?: string | null
  player_b1_id: string
  player_b1_name: string
  player_b2_id?: string | null
  player_b2_name?: string | null
  winner_side?: string | null
  set1_a: number
  set1_b: number
  set2_a: number
  set2_b: number
  set3_a: number
  set3_b: number
  played_at?: string | null
  notes?: string | null
  court_number?: number | null
  ratings_applied: boolean
  recorded_by_id?: string | null
  confirmed_by_id?: string | null
  needs_my_confirm: boolean
  can_i_score: boolean
  rating_changes: RatingDelta[]
}

export type NotificationItem = {
  id: string
  kind: string
  title: string
  body: string
  href: string
  created_at: string
  actionable: boolean
  friendship_id?: string | null
  match_id?: string | null
  tournament_id?: string | null
  actor_user_id?: string | null
  actor_name?: string | null
}

export type NotificationsFeed = {
  items: NotificationItem[]
  actionable_count: number
}

export type CommunityHome = {
  competitions: Competition[]
  needs_confirm: CommunityMatch[]
  needs_score: CommunityMatch[]
  my_next_matches: CommunityMatch[]
  friend_request_count: number
}

export type RegistrationConfirm = {
  registration_id: string
  status: string
  amount_cents: number
  currency: string
  paid_at?: string | null
  payment_via?: string | null
  tournament: Tournament | null
  team_name: string
  players: string[]
  slot?: number | null
  can_leave?: boolean
}

export const authApi = {
  register: (data: Record<string, unknown>) => api.post('/api/auth/register', data),
  login: (data: { email: string; password: string }) => api.post('/api/auth/login', data),
  forgotPassword: (email: string) =>
    api.post<{ ok: boolean; message: string }>('/api/auth/forgot-password', { email }),
  resetPassword: (data: { token: string; password: string }) =>
    api.post<{ access_token: string; user: User }>('/api/auth/reset-password', data),
  me: () => api.get<User>('/api/auth/me'),
  deleteAccount: (password: string) => api.delete('/api/auth/me', { data: { password } }),
}

function privateCodeParams(code?: string | null) {
  const cleaned = (code || '').trim()
  return cleaned ? { code: cleaned } : undefined
}

export const tournamentApi = {
  list: (params?: { status?: string; upcoming?: boolean }) =>
    api.get<Tournament[]>('/api/tournaments', { params }),
  get: (slugOrId: string, opts?: { code?: string | null }) =>
    api.get<Tournament>(`/api/tournaments/${slugOrId}`, {
      params: privateCodeParams(opts?.code),
    }),
  getByCode: (code: string) => api.get<Tournament>(`/api/tournaments/code/${code}`),
  create: (data: Record<string, unknown>) => api.post<Tournament>('/api/tournaments', data),
  update: (id: string, data: Record<string, unknown>) =>
    api.patch<Tournament>(`/api/tournaments/${id}`, data),
  delete: (id: string) => api.delete<{ ok: boolean; deleted: string }>(`/api/tournaments/${id}`),
  register: (tournamentId: string, data: Record<string, unknown>) =>
    api.post<{
      checkout_url?: string | null
      registration_id: string
      demo_mode?: boolean
      message?: string
    }>(`/api/tournaments/${tournamentId}/register`, data),
  payOnlineNow: (tournamentId: string, data?: Record<string, unknown>) =>
    api.post<{
      checkout_url?: string | null
      registration_id: string
      demo_mode?: boolean
      message?: string
    }>(`/api/tournaments/${tournamentId}/pay-online-now`, data || {}),
  adminAddTeam: (tournamentId: string, data: Record<string, unknown>) =>
    api.post<TournamentTeam>(`/api/tournaments/${tournamentId}/organiser-add-team`, data),
  teams: (tournamentId: string) => api.get<TournamentTeam[]>(`/api/tournaments/${tournamentId}/teams`),
  generate: (tournamentId: string, data?: Record<string, unknown>) =>
    api.post(`/api/tournaments/${tournamentId}/generate`, data || {}),
  socialNextRound: (tournamentId: string) =>
    api.post<{ ok: boolean; round: number; matches: number; social_rounds: number }>(
      `/api/tournaments/${tournamentId}/social-next-round`,
    ),
  seedKnockout: (tournamentId: string) =>
    api.post(`/api/tournaments/${tournamentId}/seed-knockout`),
  swapBracketTeams: (
    tournamentId: string,
    data: { team_a_id: string; team_b_id: string },
  ) => api.post(`/api/tournaments/${tournamentId}/swap-bracket-teams`, data),
  matches: (slugOrId: string, opts?: { code?: string | null }) =>
    api.get<Match[]>(`/api/tournaments/${slugOrId}/matches`, {
      params: privateCodeParams(opts?.code),
    }),
  standings: (slugOrId: string, opts?: { code?: string | null }) =>
    api.get(`/api/tournaments/${slugOrId}/standings`, {
      params: privateCodeParams(opts?.code),
    }),
  playerView: (slugOrId: string, opts?: { code?: string | null }) =>
    api.get(`/api/tournaments/${slugOrId}/player-view`, {
      params: privateCodeParams(opts?.code),
    }),
  display: (slugOrId: string, opts?: { code?: string | null }) =>
    api.get(`/api/tournaments/${slugOrId}/display`, {
      params: privateCodeParams(opts?.code),
    }),
  announcements: (slugOrId: string, opts?: { code?: string | null }) =>
    api.get<TournamentAnnouncement[]>(`/api/tournaments/${slugOrId}/announcements`, {
      params: privateCodeParams(opts?.code),
    }),
  createAnnouncement: (id: string, data: Record<string, unknown>) =>
    api.post<TournamentAnnouncement>(`/api/tournaments/${id}/announcements`, data),
  updateAnnouncement: (tournamentId: string, announcementId: string, data: Record<string, unknown>) =>
    api.patch<TournamentAnnouncement>(
      `/api/tournaments/${tournamentId}/announcements/${announcementId}`,
      data,
    ),
  deleteAnnouncement: (tournamentId: string, announcementId: string) =>
    api.delete(`/api/tournaments/${tournamentId}/announcements/${announcementId}`),
  sponsors: (slugOrId: string, opts?: { code?: string | null }) =>
    api.get<TournamentSponsor[]>(`/api/tournaments/${slugOrId}/sponsors`, {
      params: privateCodeParams(opts?.code),
    }),
  createSponsor: (
    tournamentId: string,
    data: { name: string; website?: string; featured?: boolean; logo?: File | null },
  ) => {
    const form = new FormData()
    form.append('name', data.name)
    if (data.website) form.append('website', data.website)
    form.append('featured', data.featured ? 'true' : 'false')
    if (data.logo) {
      const filename = data.logo.name?.trim() || 'logo.png'
      form.append('logo', data.logo, filename)
    }
    return api.post<TournamentSponsor>(`/api/tournaments/${tournamentId}/sponsors`, form, {
      timeout: 60_000,
    })
  },
  deleteSponsor: (tournamentId: string, sponsorId: string) =>
    api.delete(`/api/tournaments/${tournamentId}/sponsors/${sponsorId}`),
  admins: (tournamentId: string) =>
    api.get<TournamentAdmin[]>(`/api/tournaments/${tournamentId}/admins`),
  addAdmin: (tournamentId: string, data: { user_id: string; role?: string }) =>
    api.post<TournamentAdmin>(`/api/tournaments/${tournamentId}/admins`, data),
  removeAdmin: (tournamentId: string, adminUserId: string) =>
    api.delete(`/api/tournaments/${tournamentId}/admins/${adminUserId}`),
  freeEntries: (tournamentId: string) =>
    api.get<FreeEntry[]>(`/api/tournaments/${tournamentId}/free-entries`),
  addFreeEntries: (
    tournamentId: string,
    data: { emails: string[]; note?: string | null },
  ) => api.post<FreeEntry[]>(`/api/tournaments/${tournamentId}/free-entries`, data),
  createFreeTeam: (
    tournamentId: string,
    data: {
      player1: { email: string; full_name: string }
      player2?: { email: string; full_name: string } | null
      team_name?: string
      note?: string
      custom_answers?: Array<{ field_id: string; value: string; slot?: number | null }>
    },
  ) => api.post<TournamentTeam>(`/api/tournaments/${tournamentId}/free-teams`, data),
  removeFreeEntry: (tournamentId: string, entryId: string) =>
    api.delete(`/api/tournaments/${tournamentId}/free-entries/${entryId}`),
  updateScore: (matchId: string, data: Record<string, unknown>) =>
    api.patch<Match>(`/api/matches/${matchId}/score`, data),
  playerSubmitScore: (
    matchId: string,
    data: {
      set1_a: number
      set1_b: number
      set2_a?: number
      set2_b?: number
      set3_a?: number
      set3_b?: number
      winner_id?: string | null
    },
  ) => api.patch<Match>(`/api/matches/${matchId}/player-score`, data),
  confirmScore: (matchId: string) => api.post<Match>(`/api/matches/${matchId}/confirm-score`),
  cancelPendingScore: (matchId: string) =>
    api.post<Match>(`/api/matches/${matchId}/cancel-pending-score`),
  moveMatch: (matchId: string, data: Record<string, unknown>) =>
    api.patch(`/api/matches/${matchId}`, data),
  /** Re-plan every unplayed match so no court sits idle. dryRun only previews it. */
  repackSchedule: (tournamentId: string, dryRun = false) =>
    api.post<{
      updated: number
      overdue: number
      on_court: number
      finish_before: string | null
      finish_after: string | null
      dry_run: boolean
    }>(`/api/tournaments/${tournamentId}/schedule/repack`, null, { params: { dry_run: dryRun } }),
  shiftSchedule: (
    tournamentId: string,
    data: {
      after_time: string
      shift_minutes: number
      stages?: string[]
      dry_run?: boolean
    },
  ) =>
    api.post<{
      ok: boolean
      updated: number
      skipped_active?: number
      shift_minutes: number
      after_time: string
      stages?: string[] | null
      dry_run?: boolean
      samples?: Array<Record<string, string>>
    }>(`/api/tournaments/${tournamentId}/schedule/shift`, data),
  checkIn: (tournamentId: string, teamId: string, data: Record<string, unknown>) =>
    api.post<TournamentTeam>(`/api/tournaments/${tournamentId}/teams/${teamId}/check-in`, data),
  setAnswerFulfillment: (
    tournamentId: string,
    teamId: string,
    data: { field_id: string; slot?: number | null; fulfilled: boolean },
  ) =>
    api.post<TournamentTeam>(
      `/api/tournaments/${tournamentId}/teams/${teamId}/answer-fulfillment`,
      data,
    ),
  markFeeCollected: (tournamentId: string, teamId: string) =>
    api.post<TournamentTeam>(`/api/tournaments/${tournamentId}/teams/${teamId}/mark-fee-collected`),
  updateTeam: (
    tournamentId: string,
    teamId: string,
    data: { name?: string; gender?: string | null },
  ) => api.patch<TournamentTeam>(`/api/tournaments/${tournamentId}/teams/${teamId}`, data),
  updateTeamPlayer: (
    tournamentId: string,
    teamId: string,
    playerUserId: string,
    data: {
      full_name?: string
      email?: string
      phone?: string | null
      student_number?: string | null
    },
  ) =>
    api.patch<TournamentTeam>(
      `/api/tournaments/${tournamentId}/teams/${teamId}/players/${playerUserId}`,
      data,
    ),
  addTeamPartner: (
    tournamentId: string,
    teamId: string,
    data: { partner_email: string; partner_name?: string; partner_user_id?: string },
  ) =>
    api.post<TournamentTeam>(
      `/api/tournaments/${tournamentId}/teams/${teamId}/add-partner`,
      data,
    ),
  withdrawTeam: (tournamentId: string, teamId: string) =>
    api.post<TournamentTeam>(`/api/tournaments/${tournamentId}/teams/${teamId}/withdraw`),
  leaveTournament: (tournamentId: string) =>
    api.post<TournamentTeam>(`/api/tournaments/${tournamentId}/leave`),
  sendReminders: (tournamentId: string, opts?: { dryRun?: boolean; resend?: boolean }) =>
    api.post<{
      ok: boolean
      tournament_id: string
      name: string
      sent: number
      skipped: number
      failed: number
      dry_run: number
      disabled?: number
    }>(`/api/tournaments/${tournamentId}/reminders`, {}, {
      params: {
        ...(opts?.dryRun ? { dry_run: true } : {}),
        ...(opts?.resend ? { resend: true } : {}),
      },
    }),
  emailEntrants: (
    tournamentId: string,
    data: { subject: string; body: string; paid_only?: boolean },
  ) =>
    api.post<{ ok: boolean; recipients: number; sent: number; failed: number }>(
      `/api/tournaments/${tournamentId}/email-entrants`,
      data,
    ),
  respondPartnerInvite: (tournamentId: string, accept: boolean) =>
    api.post<{
      ok: boolean
      accepted: boolean
      tournament_slug: string
      needs_new_partner?: boolean
    }>(`/api/tournaments/${tournamentId}/partner-invite/respond`, { accept }),
  replacePartner: (tournamentId: string, data: Record<string, unknown>) =>
    api.post<{
      ok: boolean
      registration_id: string
      tournament_slug: string
      payment_status: string
    }>(`/api/tournaments/${tournamentId}/replace-partner`, data),
  getRegistration: (id: string) => api.get<RegistrationConfirm>(`/api/registrations/${id}`),
  confirmPaymentSession: (sessionId: string) =>
    api.get<RegistrationConfirm>('/api/payments/confirm', { params: { session_id: sessionId } }),
}

export const platformApi = {
  publicConfig: () =>
    api.get<{
      demo_payments: boolean
      stripe_publishable_key: string | null
      /** Platform fee added on Stripe Checkout only (0 when Stripe off / unset) */
      service_fee_cents?: number
      /** What this server version supports (missing on servers from before 2027) */
      features?: string[]
    }>('/api/config/public'),
  /** Soft native update policy (public, no auth). */
  appVersion: () =>
    api.get<{
      ios: { latest: string; store_url: string }
      android: { latest: string; store_url: string }
    }>('/api/app-version'),
  universities: () => api.get<University[]>('/api/universities'),
  rankings: (limit = 50) => api.get<RankingRow[]>('/api/rankings', { params: { limit } }),
  /** Players entered in the same tournaments as the current user (optional per-event filter) */
  rankingsMyEvents: (limit = 100, tournamentId?: string) =>
    api.get<RankingRow[]>('/api/rankings/my-events', {
      params: { limit, ...(tournamentId ? { tournament_id: tournamentId } : {}) },
    }),
  resolveInvite: (code: string) =>
    api.get<{
      kind: 'tournament' | 'competition'
      slug: string
      name: string
      invite_code: string
      join_path: string
      hint: string
    }>(`/api/invite/${encodeURIComponent(code)}`),
  player: (id: string) => api.get<RankingRow>(`/api/players/${id}`),
  updateProfile: (data: { bio?: string; full_name?: string }) =>
    api.patch<RankingRow>('/api/me/profile', data),
  uploadMedia: (file: File, opts?: { caption?: string; set_as_avatar?: boolean }) => {
    const form = new FormData()
    form.append('file', file)
    if (opts?.caption) form.append('caption', opts.caption)
    if (opts?.set_as_avatar) form.append('set_as_avatar', 'true')
    // Videos can be up to 25MB - allow a longer timeout than the default 20s
    return api.post<ProfileMedia>('/api/me/profile/media', form, { timeout: 120_000 })
  },
  updateMediaCaption: (id: string, caption: string | null) =>
    api.patch<ProfileMedia>(`/api/me/profile/media/${id}`, { caption }),
  deleteMedia: (id: string) => api.delete(`/api/me/profile/media/${id}`),
  setAvatar: (id: string) => api.post<RankingRow>(`/api/me/profile/media/${id}/avatar`),
  clearAvatar: () => api.delete<RankingRow>('/api/me/profile/avatar'),
  manageDashboard: () => api.get<{ tournaments: ManageDashRow[] }>('/api/organiser/dashboard'),
}

export type AdminUser = {
  id: string
  email: string
  full_name: string
  phone?: string | null
  role: string
  university_id?: string | null
  university_short?: string | null
  student_number?: string | null
  is_active: boolean
  is_suspended: boolean
  created_at?: string | null
  tournament_entries: number
}

export type AdminUserTournamentEntry = {
  tournament_id: string
  tournament_name: string
  tournament_slug: string
  tournament_status: string
  event_date: string
  team_id: string
  team_name: string
  payment_status?: string | null
  withdrawn: boolean
  players: string[]
}

export type AdminUserDetail = AdminUser & {
  entries: AdminUserTournamentEntry[]
}

export type AdminTournamentTeam = {
  team_id: string
  team_name: string
  payment_status?: string | null
  payment_via?: string | null
  withdrawn: boolean
  checked_in: boolean
  created_at?: string | null
  players: Array<{ user_id: string; full_name: string; email: string; slot: number }>
}

export type AdminTournamentEntries = {
  tournament_id: string
  tournament_name: string
  status: string
  teams: AdminTournamentTeam[]
}

export const adminApi = {
  listUsers: (params?: { q?: string; include_inactive?: boolean; limit?: number }) =>
    api.get<AdminUser[]>('/api/admin/users', { params }),
  getUser: (userId: string) => api.get<AdminUserDetail>(`/api/admin/users/${userId}`),
  deleteUser: (userId: string) => api.delete(`/api/admin/users/${userId}`),
  removePlayerFromTournament: (tournamentId: string, userId: string) =>
    api.post<TournamentTeam>(`/api/admin/tournaments/${tournamentId}/players/${userId}/remove`),
  tournamentEntries: (tournamentId: string, includeWithdrawn = false) =>
    api.get<AdminTournamentEntries>(`/api/admin/tournaments/${tournamentId}/entries`, {
      params: includeWithdrawn ? { include_withdrawn: true } : undefined,
    }),
}

export const reportApi = {
  create: (target_type: 'user' | 'media', target_id: string, reason: string) =>
    api.post<{ ok: boolean }>('/api/reports', { target_type, target_id, reason }),
}

export const communityApi = {
  home: () => api.get<CommunityHome>('/api/community/home'),
  notifications: () => api.get<NotificationsFeed>('/api/notifications'),
  searchPlayers: (q: string) => api.get<PlayerSearch[]>('/api/players/search', { params: { q } }),
  friends: () => api.get<Friendship[]>('/api/friends'),
  requestFriend: (user_id: string) => api.post<Friendship>('/api/friends/request', { user_id }),
  acceptFriend: (id: string) => api.post<Friendship>(`/api/friends/${id}/accept`),
  removeFriend: (id: string) => api.delete(`/api/friends/${id}`),
  competitions: () => api.get<Competition[]>('/api/competitions'),
  createCompetition: (data: Record<string, unknown>) =>
    api.post<Competition>('/api/competitions', data),
  getCompetition: (slugOrId: string) => api.get<Competition>(`/api/competitions/${slugOrId}`),
  joinByCode: (code: string) => api.post<Competition>(`/api/competitions/join/${code}`),
  inviteFriends: (id: string, friend_ids: string[]) =>
    api.post<Competition>(`/api/competitions/${id}/invite`, { friend_ids }),
  leaveCompetition: (id: string) => api.delete(`/api/competitions/${id}/leave`),
  removeMember: (id: string, userId: string) =>
    api.delete(`/api/competitions/${id}/members/${userId}`),
  setStatus: (id: string, status: string) =>
    api.patch<Competition>(`/api/competitions/${id}/status`, null, { params: { status } }),
  matches: (slugOrId: string) =>
    api.get<CommunityMatch[]>(`/api/competitions/${slugOrId}/matches`),
  createMatch: (competitionId: string, data: Record<string, unknown>) =>
    api.post<CommunityMatch>(`/api/competitions/${competitionId}/matches`, data),
  scoreMatch: (matchId: string, data: Record<string, unknown>) =>
    api.patch<CommunityMatch>(`/api/community-matches/${matchId}/score`, data),
  confirmMatch: (matchId: string) =>
    api.post<CommunityMatch>(`/api/community-matches/${matchId}/confirm`),
  setCourt: (matchId: string, court_number: number | null) =>
    api.patch<CommunityMatch>(`/api/community-matches/${matchId}/court`, { court_number }),
}

export { apiErrorMessage, apiErrorStatus } from '../utils/errors'
export default api
