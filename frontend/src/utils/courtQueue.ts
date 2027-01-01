import type { Match } from '../services/api'
import { matchStartMs, sortByScheduledStart } from './matchTiming'

const MIN = 60_000
/** A match past its time is assumed to need at least this much longer. */
const OVERRUN_MS = 5 * MIN
/** Beyond this the event is over or was abandoned, so an estimate means nothing. */
const STALE_MS = 6 * 60 * MIN

export type QueuedMatch = {
  match: Match
  /** Being played now, as far as the schedule and results can tell. */
  onCourt: boolean
  startMs: number
  endMs: number
  /** Minutes the start has slipped past the published time (0 when on time). */
  lateMin: number
  /** Both sides are free now, so it could be brought forward. */
  canStartNow: boolean
  /** Matches still to finish on the same court before this one. */
  ahead: Match[]
}

export type CourtState = {
  current: QueuedMatch | null
  next: QueuedMatch | null
  left: number
}

export type CourtPlan = {
  byMatch: Map<string, QueuedMatch>
  byCourt: Map<number, CourtState>
  /** When the last match should end. */
  finishMs: number | null
  /** How far behind the next matches to start are, in minutes. */
  lateMin: number
}

export function isFinishedMatch(m: Pick<Match, 'status'>) {
  return m.status === 'COMPLETED' || m.status === 'WALKOVER' || m.status === 'CANCELLED'
}

/** A free pass to the next round: stored as a match, but nobody plays it. */
export function isByeMatch(m: Pick<Match, 'team_a_placeholder' | 'team_b_placeholder'>) {
  return [m.team_a_placeholder, m.team_b_placeholder].some((p) => p?.toUpperCase() === 'BYE')
}

/** Played: the court is free even if the other side still has to confirm. */
function hasLeftCourt(m: Match) {
  return isFinishedMatch(m) || m.status === 'AWAITING_CONFIRM'
}

/**
 * Works out what is on each court and when the rest will really start, from results
 * so far. A long match pushes back everything behind it on that court, and any later
 * match that needs its players or its winner.
 */
export function planCourts(matches: Match[], durationMin: number, nowMs = Date.now()): CourtPlan {
  const duration = Math.max(5, durationMin || 20) * MIN
  const plan: CourtPlan = { byMatch: new Map(), byCourt: new Map(), finishMs: null, lateMin: 0 }

  const courtFree = new Map<number, number>()
  for (const m of matches) {
    if (m.court_number == null || !m.finished_at || !hasLeftCourt(m)) continue
    const at = Math.min(nowMs, new Date(m.finished_at).getTime())
    if (at > (courtFree.get(m.court_number) ?? 0)) courtFree.set(m.court_number, at)
  }

  const open = matches
    .filter((m) => !hasLeftCourt(m) && m.court_number != null && matchStartMs(m) != null)
    .sort(sortByScheduledStart)
  const lastStart = open.length ? matchStartMs(open[open.length - 1])! : 0
  if (!open.length || nowMs - lastStart > STALE_MS) return plan

  const teamFree = new Map<string, number>()
  const feedersEnd = new Map<string, number>()
  const queue = new Map<number, Match[]>()

  for (const m of open) {
    const court = m.court_number!
    const planned = matchStartMs(m)!
    const teams = [m.team_a_id, m.team_b_id].filter(Boolean) as string[]
    const ready = teams.length === 2
    const ahead = queue.get(court) || []
    const waitFor = Math.max(
      ...teams.map((t) => teamFree.get(t) ?? 0),
      feedersEnd.get(m.id) ?? 0,
      0,
    )
    const possible = Math.max(planned, courtFree.get(court) ?? 0, waitFor)
    const onCourt =
      ahead.length === 0 &&
      ready &&
      (m.status === 'LIVE' || m.status === 'CALLED' || possible <= nowMs)
    const startMs = onCourt ? Math.min(possible, nowMs) : Math.max(possible, nowMs)
    const endMs = onCourt ? Math.max(startMs + duration, nowMs + OVERRUN_MS) : startMs + duration

    const slot: QueuedMatch = {
      match: m,
      onCourt,
      startMs,
      endMs,
      lateMin: Math.max(0, Math.round((startMs - planned) / MIN)),
      canStartNow: ready && waitFor <= nowMs,
      ahead: [...ahead],
    }
    plan.byMatch.set(m.id, slot)
    queue.set(court, [...ahead, m])
    courtFree.set(court, endMs)
    for (const t of teams) teamFree.set(t, Math.max(teamFree.get(t) ?? 0, endMs))
    if (m.next_match_id) {
      feedersEnd.set(m.next_match_id, Math.max(feedersEnd.get(m.next_match_id) ?? 0, endMs))
    }
    plan.finishMs = Math.max(plan.finishMs ?? 0, endMs)

    const state = plan.byCourt.get(court) || { current: null, next: null, left: 0 }
    state.left += 1
    if (onCourt) state.current = slot
    else if (!state.next) state.next = slot
    plan.byCourt.set(court, state)
  }

  for (const { next } of plan.byCourt.values()) {
    if (next) plan.lateMin = Math.max(plan.lateMin, next.lateMin)
  }
  return plan
}

/** Estimates are shown to the nearest five minutes, never earlier than the real figure. */
export function roundUpFive(ms: number) {
  return Math.ceil(ms / (5 * MIN)) * 5 * MIN
}
