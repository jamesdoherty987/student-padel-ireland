import {
  estimateDay,
  estimateSlots,
  formatGroupSizes,
  knockoutRoundLabel,
  previewDraw,
} from '../utils/drawPreview'
import { isSocialFormat } from '../utils/tournamentFormats'
import type { TournamentFormState } from './TournamentFormFields'

type Props = {
  form: TournamentFormState
  /** Prefer max_teams for create; paid entries for generate confirm */
  teamCount?: number
}

/** Court-hours = sum of court time (each match uses one court for `durationMins`). */
function courtHours(matches: number, durationMins: number) {
  if (matches < 1 || durationMins < 1) return 0
  return (matches * durationMins) / 60
}

function formatCourtHours(hours: number) {
  if (Number.isInteger(hours)) return String(hours)
  const rounded = Math.round(hours * 3) / 3 // nearest third when close
  if (Math.abs(rounded - hours) < 0.02) {
    const thirds = Math.round(hours * 3)
    if (thirds % 3 === 1) return `${Math.floor(hours)}⅓`
    if (thirds % 3 === 2) return `${Math.floor(hours)}⅔`
  }
  return hours.toFixed(1).replace(/\.0$/, '')
}

/**
 * Live summary of how the draw will look for the selected format.
 */
export default function FormatDrawPreview({ form, teamCount }: Props) {
  const n = teamCount ?? form.max_teams
  const drawOpts = {
    teamCount: n,
    groupSize: form.group_size,
    teamsAdvancePerGroup: form.teams_advance_per_group,
    format: form.format,
    enablePlate: form.enable_plate,
    championshipSize: form.championship_size,
    plateSize: form.plate_size,
    socialRounds: form.social_rounds,
    courts: form.number_of_courts,
  }
  const preview = previewDraw(drawOpts)
  const day = estimateDay(
    estimateSlots(drawOpts),
    form.match_duration_minutes,
    form.start_time,
    form.lunch_break_start ? form.lunch_break_minutes : 0,
  )
  const dayLine = day ? (
    <li>
      <strong>{day}</strong>
    </li>
  ) : null

  if (!preview.ok) {
    return (
      <aside className="tf-draw-preview tf-draw-preview-warn" aria-live="polite">
        <h3 className="tf-section-title">Draw summary</h3>
        <p className="form-error" style={{ margin: 0 }}>
          {preview.error || 'Adjust format settings'}
        </p>
      </aside>
    )
  }

  const entryLabel = form.play_format === 'SINGLES' || isSocialFormat(form.format) ? 'players' : 'teams'
  const players =
    form.play_format === 'SINGLES' || isSocialFormat(form.format) ? n : n * 2

  if (form.format === 'ROUND_ROBIN') {
    return (
      <aside className="tf-draw-preview" aria-live="polite">
        <h3 className="tf-section-title">Draw summary</h3>
        <ul className="tf-review-list">
          {dayLine}
          <li>
            {n} {entryLabel}
          </li>
          <li>{preview.groupMatches} matches · ~{form.match_duration_minutes} min each</li>
          <li>
            {formatCourtHours(courtHours(preview.totalMatches, form.match_duration_minutes))} court-hours
            total
          </li>
        </ul>
      </aside>
    )
  }

  if (form.format === 'STRAIGHT_KNOCKOUT') {
    return (
      <aside className="tf-draw-preview" aria-live="polite">
        <h3 className="tf-section-title">Draw summary</h3>
        <ul className="tf-review-list">
          {dayLine}
          <li>
            <strong>
              {n} {entryLabel}
            </strong>
          </li>
          <li>
            Bracket of {preview.bracketSize}
            {preview.byeSlots > 0
              ? ` · ${preview.byeSlots} bye${preview.byeSlots === 1 ? '' : 's'}`
              : ''}
          </li>
          <li>
            {preview.knockoutRounds.map(knockoutRoundLabel).join(' → ') || 'Knockout'}
          </li>
          <li>
            {formatCourtHours(courtHours(preview.totalMatches, form.match_duration_minutes))} court-hours
            total
          </li>
        </ul>
      </aside>
    )
  }

  if (isSocialFormat(form.format)) {
    return (
      <aside className="tf-draw-preview" aria-live="polite">
        <h3 className="tf-section-title">Draw summary</h3>
        <ul className="tf-review-list">
          {dayLine}
          <li>
            <strong>
              {n} players
            </strong>
          </li>
          <li>{preview.note || `${preview.totalMatches} matches`}</li>
          <li>
            ~{form.match_duration_minutes} min matches · {form.number_of_courts} court
            {form.number_of_courts === 1 ? '' : 's'}
          </li>
        </ul>
      </aside>
    )
  }

  const groupLabel =
    preview.groupSizes.length > 0
      ? `${preview.groupCount} group${preview.groupCount === 1 ? '' : 's'} (${formatGroupSizes(preview.groupSizes)})`
      : '-'

  return (
    <aside className="tf-draw-preview" aria-live="polite">
      <h3 className="tf-section-title">Draw summary</h3>

      <ul className="tf-review-list">
        {dayLine}
        <li>
          <strong>
            {n} {entryLabel}
          </strong>
          {form.play_format !== 'SINGLES' && !isSocialFormat(form.format)
            ? ` / ${players} players`
            : ''}
        </li>
        <li>{groupLabel}</li>
        <li>
          {preview.groupMatches} group-stage matches
          {preview.groupCount > 0 && preview.groupSizes[0] === 4
            ? ' · 3 per team in a group of 4'
            : ''}
        </li>
        {form.format === 'GROUP_STAGE' ? (
          <li>No knockout — group standings decide it</li>
        ) : form.enable_plate ? (
          <>
            <li>
              {preview.championshipSize} teams → Cup
              {preview.knockoutRounds.length
                ? ` (${preview.knockoutRounds.map(knockoutRoundLabel).join(' → ')})`
                : ''}
            </li>
            <li>
              {preview.plateSize - preview.byeSlots} teams → Shield, alongside the Cup
              {preview.plateRounds.length
                ? ` (${preview.plateRounds.map(knockoutRoundLabel).join(' → ')})`
                : ''}
            </li>
          </>
        ) : (
          <li>
            {preview.advancing} advance to knockout
            {preview.byeSlots > 0 ? ` · ${preview.byeSlots} bye${preview.byeSlots === 1 ? '' : 's'}` : ''}
            {preview.knockoutRounds.length
              ? ` · ${preview.knockoutRounds.map(knockoutRoundLabel).join(' → ')}`
              : ''}
          </li>
        )}
        <li>Matches ~{form.match_duration_minutes} minutes · {form.number_of_courts} courts</li>
        <li>
          {formatCourtHours(courtHours(preview.totalMatches, form.match_duration_minutes))} court-hours
          total
        </li>
      </ul>
    </aside>
  )
}
