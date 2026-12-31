import type { ManageDashRow } from '../services/api'
import { calendarDaysFromToday } from './format'

export type EventGroups = { live: ManageDashRow[]; upcoming: ManageDashRow[]; past: ManageDashRow[] }

/** The order an organiser thinks in: what is on, what is next, what is over. */
export function groupEvents(rows: ManageDashRow[]): EventGroups {
  const groups: EventGroups = { live: [], upcoming: [], past: [] }
  for (const row of rows) {
    const { status, event_date } = row.tournament
    if (status === 'LIVE') groups.live.push(row)
    else if (
      status === 'COMPLETED' ||
      status === 'CANCELLED' ||
      (calendarDaysFromToday(event_date) ?? 0) < 0
    ) {
      groups.past.push(row)
    } else groups.upcoming.push(row)
  }
  const date = (r: ManageDashRow) => `${r.tournament.event_date} ${r.tournament.start_time || ''}`
  groups.live.sort((a, b) => date(b).localeCompare(date(a)))
  groups.upcoming.sort((a, b) => date(a).localeCompare(date(b)))
  groups.past.sort((a, b) => date(b).localeCompare(date(a)))
  return groups
}

export type NextStep = {
  label: string
  /** Something is waiting on the organiser, not just an ordinary next step. */
  urgent?: boolean
  /** Can be done from the list without opening the event. */
  action?: 'open-signup'
}

/** The one thing to do next for an event, in the organiser's words. */
export function nextStep(row: ManageDashRow): NextStep {
  const t = row.tournament
  const waiting = row.scores_to_confirm || 0
  if (t.status === 'COMPLETED') return { label: 'See results' }
  if (t.status === 'CANCELLED') return { label: 'Open' }
  if (waiting > 0) {
    return { label: `Confirm ${waiting} score${waiting === 1 ? '' : 's'}`, urgent: true }
  }
  if (row.has_fixtures) {
    const total = row.total_matches || 0
    if (total > 0 && row.completed_matches >= total) return { label: 'Finish event', urgent: true }
    if (t.status === 'LIVE') return { label: 'Run event' }
    return { label: 'See draw' }
  }
  if (t.status === 'DRAFT') return { label: 'Open signup', action: 'open-signup' }
  if (t.status === 'REGISTRATION_CLOSED') return { label: 'Make the draw', urgent: true }
  return { label: 'Manage' }
}
