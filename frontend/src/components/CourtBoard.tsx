import type { Match } from '../services/api'
import { formatTime, knockoutRoundLabel } from '../utils/format'
import { roundUpFive, type CourtPlan, type QueuedMatch } from '../utils/courtQueue'
import './CourtBoard.css'

type Props = {
  courts: Array<{ number: number; name?: string | null }>
  plan: CourtPlan
  nowMs: number
  durationMin: number
  done: number
  total: number
  busyMatchId?: string | null
  /** Courts are meant to be empty during lunch. */
  lunch?: { startMs: number; endMs: number } | null
  /** Opens the match: score it, or move it. */
  onOpen: (m: Match) => void
  onUpdateTimes: () => void
}

/** Later than this and the published times are worth fixing. */
const LATE_MIN = 10

function clock(ms: number) {
  return formatTime(new Date(ms).toISOString())
}

function side(m: Match, which: 'a' | 'b') {
  return which === 'a'
    ? m.team_a_name || m.team_a_placeholder || 'TBC'
    : m.team_b_name || m.team_b_placeholder || 'TBC'
}

function NextLine({ slot, onOpen }: { slot: QueuedMatch; onOpen: (m: Match) => void }) {
  const m = slot.match
  const late = slot.lateMin >= 5
  return (
    <button
      type="button"
      className="cb-next"
      onClick={() => onOpen(m)}
    >
      <span className="cb-next-when">
        Next {formatTime(m.scheduled_start)}
        {late ? <em> · likely {clock(roundUpFive(slot.startMs))}</em> : null}
      </span>
      <span className="cb-next-teams">
        {side(m, 'a')} v {side(m, 'b')}
      </span>
    </button>
  )
}

/** One card per court: who is on, how long they have been on, and who follows. */
export default function CourtBoard({
  courts,
  plan,
  nowMs,
  durationMin,
  done,
  total,
  busyMatchId,
  lunch,
  onOpen,
  onUpdateTimes,
}: Props) {
  const started = done > 0 || [...plan.byCourt.values()].some((c) => c.current)
  // A gap people could be playing in, rather than the usual few minutes between matches
  const nearLunch =
    !!lunch && nowMs < lunch.endMs && lunch.startMs - nowMs < durationMin * 60_000
  const idle = started && !nearLunch
    ? courts.filter((c) => {
        const state = plan.byCourt.get(c.number)
        return (
          !!state?.next &&
          !state.current &&
          state.next.canStartNow &&
          state.next.startMs - nowMs >= 10 * 60_000
        )
      })
    : []
  const behind = started && plan.lateMin >= LATE_MIN
  const percent = total ? Math.round((done / total) * 100) : 0

  return (
    <section className="org-section cb" aria-label="Courts">
      <div className="cb-summary">
        <div className="cb-summary-text">
          <strong>
            {done} of {total} played
          </strong>
          {plan.finishMs ? <span>Ends about {clock(roundUpFive(plan.finishMs))}</span> : null}
        </div>
        <div
          className="cb-bar"
          role="progressbar"
          aria-label="Matches played"
          aria-valuenow={done}
          aria-valuemin={0}
          aria-valuemax={total}
        >
          <span style={{ width: `${percent}%` }} />
        </div>
      </div>

      {behind || idle.length > 0 ? (
        <div className="cb-alert" role="status">
          <p>
            {behind ? (
              <>
                <strong>About {Math.ceil(plan.lateMin / 5) * 5} min behind.</strong> Update the times
                so players know when to be ready.
              </>
            ) : (
              <>
                <strong>
                  {idle.length === 1
                    ? `${idle[0].name || `Court ${idle[0].number}`} is free.`
                    : `${idle.length} courts are free.`}
                </strong>{' '}
                Bring matches forward to use the time.
              </>
            )}
          </p>
          <button type="button" className="btn btn-dark btn-sm" onClick={onUpdateTimes}>
            Update times
          </button>
        </div>
      ) : null}

      <ul className="cb-grid">
        {courts.map((court) => {
          const state = plan.byCourt.get(court.number)
          const current = state?.current || null
          const next = state?.next || null
          const m = current?.match
          const minutesOn = current ? Math.max(0, Math.floor((nowMs - current.startMs) / 60_000)) : 0
          const over = minutesOn - durationMin
          return (
            <li
              key={court.number}
              className={`cb-court${current ? ' is-on' : ''}${over >= 5 ? ' is-over' : ''}${
                m && busyMatchId === m.id ? ' is-saving' : ''
              }`}
            >
              <div className="cb-top">
                <h3>{court.name || `Court ${court.number}`}</h3>
                <span className="cb-state">
                  {current
                    ? over >= 60
                      ? 'No score yet'
                      : over >= 5
                      ? `${over} min over`
                      : minutesOn < 1
                        ? 'Starting'
                        : `${minutesOn} min`
                    : next
                      ? started
                        ? 'Free'
                        : 'Ready'
                      : 'Finished'}
                </span>
              </div>
              {m ? (
                  <button
                    type="button"
                    className="cb-match"
                    onClick={() => onOpen(m)}
                    disabled={busyMatchId === m.id}
                    aria-label={`Enter score: ${side(m, 'a')} against ${side(m, 'b')}`}
                  >
                    <span className="cb-round">{knockoutRoundLabel(m.round, m.stage)}</span>
                    <strong>{side(m, 'a')}</strong>
                    <strong>{side(m, 'b')}</strong>
                    <span className="btn btn-primary btn-sm cb-score" aria-hidden>
                      {busyMatchId === m.id ? 'Saving…' : 'Enter score'}
                    </span>
                  </button>
              ) : null}
              {next ? <NextLine slot={next} onOpen={onOpen} /> : null}
              {!m && !next ? <p className="cb-empty">No more matches here</p> : null}
            </li>
          )
        })}
      </ul>
    </section>
  )
}
