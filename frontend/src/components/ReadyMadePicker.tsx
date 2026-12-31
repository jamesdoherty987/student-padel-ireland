import { useState } from 'react'
import { READY_MADE_EVENTS, type ReadyMadeEvent } from '../utils/tournamentFormats'
import './ReadyMadePicker.css'

type Props = {
  selectedId?: string | null
  onPick: (event: ReadyMadeEvent) => void
}

/** One-tap starting points: Mexicano, Americano, Cup + Shield and round robin. */
export default function ReadyMadePicker({ selectedId, onPick }: Props) {
  // Once one is picked, show just that one so the form is right there.
  const [browsing, setBrowsing] = useState(false)
  const picked = READY_MADE_EVENTS.find((e) => e.id === selectedId)
  const shown = picked && !browsing ? [picked] : READY_MADE_EVENTS

  return (
    <div className="ready-made" role="group" aria-label="Ready-made events">
      {shown.map((event) => {
        const active = selectedId === event.id
        return (
          <button
            key={event.id}
            type="button"
            className={`ready-made-card${active ? ' is-active' : ''}`}
            aria-pressed={selectedId === undefined ? undefined : active}
            onClick={() => {
              setBrowsing(false)
              onPick(event)
            }}
          >
            <i className={`fas ${event.icon}`} aria-hidden />
            <span>
              <strong>{event.label}</strong>
              <span className="ready-made-line">{event.line}</span>
            </span>
          </button>
        )
      })}
      {picked && !browsing ? (
        <button type="button" className="ready-made-change" onClick={() => setBrowsing(true)}>
          Choose a different one
        </button>
      ) : null}
    </div>
  )
}
