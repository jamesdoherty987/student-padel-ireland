import { useEffect, useRef } from 'react'
import ScoreStep from './ScoreStep'
import './ScoreSheet.css'

export type SimpleScore = { a: number; b: number; winnerId: string }

type Side = { id: string; name: string; tag?: string }

/** Why this result can't be saved yet, or null when it is fine. */
export function simpleScoreError(
  score: SimpleScore,
  sides: { a?: string | null; b?: string | null },
  pointsRequired = false,
): string | null {
  const { a, b, winnerId } = score
  if (pointsRequired && !a && !b) return 'Enter the points for both sides'
  if (a === b && a > 0) return 'Score can’t be a tie'
  if (!winnerId) return 'Tap who won'
  if ((a || b) && winnerId !== (a > b ? sides.a : sides.b)) {
    return 'The winner needs the higher score'
  }
  return null
}

/**
 * One-score result entry: tap the winner, then tap the losing score.
 * Typing or stepping either number works too, and the winner follows the score.
 */
export default function SimpleScorePad({
  sideA,
  sideB,
  value,
  target,
  pointsRequired = false,
  disabled = false,
  onChange,
}: {
  sideA: Side
  sideB: Side
  value: SimpleScore
  /** Points a match is played to. Shows the quick losing-score buttons. */
  target?: number | null
  pointsRequired?: boolean
  disabled?: boolean
  onChange: (next: SimpleScore) => void
}) {
  const { a, b, winnerId } = value
  const quickRef = useRef<HTMLDivElement>(null)

  // On short phones the losing-score buttons can open below the fold.
  useEffect(() => {
    if (winnerId) quickRef.current?.scrollIntoView({ block: 'nearest' })
  }, [winnerId])

  const aWon = !!winnerId && winnerId === sideA.id
  const bWon = !!winnerId && winnerId === sideB.id

  const setPoints = (nextA: number, nextB: number) =>
    onChange({
      a: nextA,
      b: nextB,
      winnerId: nextA > nextB ? sideA.id : nextB > nextA ? sideB.id : winnerId,
    })

  const pickWinner = (id: string) => {
    const high = Math.max(a, b)
    const low = Math.min(a, b)
    // Changing your mind about the winner swaps the points instead of contradicting them
    onChange({
      winnerId: id,
      a: id === sideA.id ? high : low,
      b: id === sideA.id ? low : high,
    })
  }

  const quick = target && target >= 3 && target <= 32 ? target : 0
  const loser = aWon ? sideB : sideA
  const loserPoints = aWon ? b : a
  const scored = a > 0 || b > 0

  const row = (side: Side, won: boolean, points: number, set: (n: number) => void) => (
    <div className={`ssp-row${won ? ' is-winner' : ''}`}>
      <button
        type="button"
        className="ssp-team"
        aria-pressed={won}
        disabled={disabled}
        onClick={() => pickWinner(side.id)}
      >
        <span className="ssp-check" aria-hidden>
          {won ? '✓' : ''}
        </span>
        <span className="ssp-team-text">
          {side.tag ? <span className="ssp-tag">{side.tag}</span> : null}
          <strong>{side.name}</strong>
          <span className="visually-hidden">{won ? ' won' : ' — tap if they won'}</span>
        </span>
      </button>
      <ScoreStep label={`${side.name} points`} value={points} max={99} onChange={set} />
    </div>
  )

  return (
    <div className="ssp">
      <p className="ssp-help">
        {pointsRequired
          ? 'Tap the winners, then the losing score.'
          : 'Tap the winner. Adding the score is optional.'}
      </p>
      {row(sideA, aWon, a, (n) => setPoints(n, b))}
      {row(sideB, bWon, b, (n) => setPoints(a, n))}
      {quick && winnerId ? (
        <div ref={quickRef} className="ssp-quick" role="group" aria-label={`Points for ${loser.name}`}>
          <p>
            Points for <strong>{loser.name}</strong>
          </p>
          <div className="ssp-quick-grid">
            {Array.from({ length: quick }, (_, n) => (
              <button
                key={n}
                type="button"
                disabled={disabled}
                aria-pressed={scored && loserPoints === n}
                className={scored && loserPoints === n ? 'is-on' : ''}
                onClick={() => setPoints(aWon ? quick : n, aWon ? n : quick)}
              >
                {n}
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  )
}
