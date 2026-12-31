import { Link } from 'react-router-dom'
import FormatDrawPreview from './FormatDrawPreview'
import FormatPresetPicker from './FormatPresetPicker'
import NumberInput from './NumberInput'
import RegistrationFieldsEditor, {
  type RegistrationFieldDraft,
} from './RegistrationFieldsEditor'
import { bracketFormatHint, tournamentFormatSummary } from '../utils/format'
import {
  isGroupKnockoutFormat,
  isSocialFormat,
  presetIdFromForm,
} from '../utils/tournamentFormats'
import {
  clampPointsToWin,
  defaultBestOf3RulesText,
  defaultMatchRulesText,
} from '../utils/matchRules'
import './TournamentForm.css'

export type { RegistrationFieldDraft }

export type TournamentFormState = {
  name: string
  location: string
  venue: string
  event_date: string
  start_time: string
  registration_deadline: string
  play_format: string
  format: string
  number_of_courts: number
  match_duration_minutes: number
  max_teams: number
  entry_fee_euros: number
  pay_on_arrival: boolean
  /** When false, players are told withdrawals are too close for a refund */
  refunds_on_withdrawal: boolean
  description: string
  rules: string
  group_size: number
  teams_advance_per_group: number
  enable_plate: boolean
  championship_size: number
  plate_size: number
  /** SIMPLE (default) or BEST_OF_3 */
  scoring_mode: string
  /** SIMPLE: first team to this many points (default 21) */
  points_to_win: number
  /** Lunch gap when generating (empty start or 0 mins = off) */
  lunch_break_start: string
  lunch_break_minutes: number
  /** Americano / Mexicano planned rounds */
  social_rounds: number
}

export type TournamentFormSection =
  | 'event'
  | 'format'
  | 'courts'
  | 'fee'
  | 'info'
  | 'signup_fields'
  | 'registration'
  | 'preview'

const ALL_SECTIONS: TournamentFormSection[] = [
  'event',
  'format',
  'courts',
  'fee',
  'info',
  'signup_fields',
  'registration',
]

type Props = {
  form: TournamentFormState
  onChange: (patch: Partial<TournamentFormState>) => void
  courtNames: string[]
  onCourtNamesChange: (names: string[]) => void
  onCourtCountChange: (n: number) => void
  mode: 'create' | 'edit'
  /** When true, play_format + bracket format are read-only (fixtures already exist). */
  formatLocked?: boolean
  openRegistration?: boolean
  onOpenRegistrationChange?: (v: boolean) => void
  registrationFields?: RegistrationFieldDraft[]
  onRegistrationFieldsChange?: (fields: RegistrationFieldDraft[]) => void
  /** Limit which blocks render (used by stepped create flow). */
  sections?: TournamentFormSection[]
}

export default function TournamentFormFields({
  form,
  onChange,
  courtNames,
  onCourtNamesChange,
  onCourtCountChange,
  mode,
  formatLocked = false,
  openRegistration = false,
  onOpenRegistrationChange,
  registrationFields = [],
  onRegistrationFieldsChange,
  sections = ALL_SECTIONS,
}: Props) {
  const social = isSocialFormat(form.format)
  const singles = social || form.play_format === 'SINGLES'
  const entryUnit = singles ? 'player' : 'doubles team'
  const isGroupKnockout = isGroupKnockoutFormat(form.format)
  const isGroupStage = form.format === 'GROUP_STAGE'
  const showGroupSettings = isGroupKnockout || isGroupStage
  const presetId = presetIdFromForm(form.format, form.enable_plate)
  const cupShieldPreset = presetId === 'cup_shield'
  /** Mexicano can raise the planned round cap after the draw exists. */
  const socialRoundsLocked = formatLocked && form.format !== 'MEXICANO'
  const show = (s: TournamentFormSection) => sections.includes(s)

  return (
    <>
      {show('event') && (
      <section className="tf-section">
        <h3 className="tf-section-title">Event details</h3>

        {(
          [
            ['name', 'Tournament name', 'text', 'e.g. UL Spring Open'],
            ['location', 'City / area', 'text', 'e.g. Cork'],
            ['venue', 'Venue', 'text', 'e.g. UL Arena Padel'],
            ['event_date', 'Date', 'date', ''],
            ['start_time', 'Start time', 'time', ''],
          ] as const
        ).map(([key, label, type, placeholder]) => (
          <div className="form-group" key={key}>
            <label className="form-label" htmlFor={`tf-${key}`}>
              {label}
            </label>
            <input
              id={`tf-${key}`}
              className="form-input"
              type={type}
              placeholder={placeholder || undefined}
              value={String(form[key])}
              onChange={(e) => onChange({ [key]: e.target.value })}
              required
            />
          </div>
        ))}

        <div className="form-group">
          <label className="form-label" htmlFor="tf-deadline">
            Registration deadline <span className="tf-optional">(optional)</span>
          </label>
          <input
            id="tf-deadline"
            className="form-input"
            type="datetime-local"
            value={form.registration_deadline}
            onChange={(e) => onChange({ registration_deadline: e.target.value })}
          />
        </div>
      </section>
      )}

      {show('format') && (
      <section className="tf-section">
        <h3 className="tf-section-title">Format</h3>
        <p className="tf-section-lead form-hint" style={{ marginTop: 0 }}>
          Pick a preset — settings below adjust to match.
        </p>

        {formatLocked ? (
          <div className="tf-format-locked">
            <strong>{tournamentFormatSummary(form.play_format, form.format)}</strong>
            <p className="form-hint" style={{ margin: '0.35rem 0 0' }}>
              {bracketFormatHint(form.format, form.enable_plate)}
            </p>
            <small className="form-hint">Format locked after the draw exists.</small>
          </div>
        ) : (
          <>
            <FormatPresetPicker form={form} onChange={onChange} disabled={formatLocked} />
            <p className="form-hint tf-format-hint">{bracketFormatHint(form.format, form.enable_plate)}</p>

            {!social ? (
              <div className="form-group">
                <label className="form-label" htmlFor="tf-play-format">
                  Singles or doubles
                </label>
                <div className="pe-seg" role="group" aria-label="Play format">
                  <button
                    type="button"
                    id="tf-play-format"
                    className={`pe-seg-btn${form.play_format === 'DOUBLES' ? ' is-active' : ''}`}
                    onClick={() => onChange({ play_format: 'DOUBLES' })}
                  >
                    Doubles
                  </button>
                  <button
                    type="button"
                    className={`pe-seg-btn${form.play_format === 'SINGLES' ? ' is-active' : ''}`}
                    onClick={() => onChange({ play_format: 'SINGLES' })}
                  >
                    Singles
                  </button>
                </div>
              </div>
            ) : (
              <p className="form-hint" style={{ marginTop: '0.75rem' }}>
                Players register individually — partners are assigned each round.
              </p>
            )}
          </>
        )}

        <div className="tf-advanced">
          {showGroupSettings ? (
            <div className="form-group">
              <label className="form-label" htmlFor="tf-group-size">
                {singles ? 'Players' : 'Teams'} per group
              </label>
              <NumberInput
                id="tf-group-size"
                className="form-input"
                min={2}
                max={8}
                emptyValue={4}
                value={form.group_size}
                onValueChange={(n) => onChange({ group_size: n })}
                disabled={formatLocked}
              />
            </div>
          ) : null}

          {social ? (
            <div className="form-group" style={{ marginTop: showGroupSettings ? '0.75rem' : 0 }}>
              <label className="form-label" htmlFor="tf-social-rounds">
                Rounds
              </label>
              <NumberInput
                id="tf-social-rounds"
                className="form-input"
                min={1}
                max={32}
                emptyValue={8}
                value={form.social_rounds || 8}
                onValueChange={(n) => onChange({ social_rounds: n })}
                disabled={socialRoundsLocked}
              />
              <p className="form-hint">
                {form.format === 'MEXICANO'
                  ? formatLocked
                    ? 'Raise this to play more rounds. The next one appears when the current round is scored.'
                    : 'Round 1 is drawn first. Each next round appears by itself once every score is in.'
                  : 'All rounds are scheduled when you generate the draw.'}
              </p>
            </div>
          ) : null}

          <div className="form-group" style={{ marginTop: '0.75rem' }}>
            <label className="form-label" htmlFor="tf-scoring-mode">
              Match scoring
            </label>
            <select
              id="tf-scoring-mode"
              className="form-select"
              value={form.scoring_mode === 'BEST_OF_3' ? 'BEST_OF_3' : 'SIMPLE'}
              disabled={formatLocked}
              onChange={(e) => {
                const mode = e.target.value
                const pts = clampPointsToWin(form.points_to_win)
                if (mode === 'BEST_OF_3') {
                  onChange({ scoring_mode: mode })
                  return
                }
                onChange({
                  scoring_mode: 'SIMPLE',
                  points_to_win: pts,
                  rules: defaultMatchRulesText(form.match_duration_minutes, pts),
                })
              }}
            >
              <option value="SIMPLE">
                First to {clampPointsToWin(form.points_to_win)} points
              </option>
              <option value="BEST_OF_3">Best of 3 sets</option>
            </select>
          </div>

          {form.scoring_mode !== 'BEST_OF_3' ? (
            <div className="form-group" style={{ marginTop: '0.65rem' }}>
              <label className="form-label" htmlFor="tf-points-to-win">
                First to (points)
              </label>
              <NumberInput
                id="tf-points-to-win"
                className="form-input"
                min={5}
                max={99}
                emptyValue={21}
                value={clampPointsToWin(form.points_to_win)}
                onValueChange={(n) => {
                  const pts = clampPointsToWin(n)
                  const mins = form.match_duration_minutes || 20
                  const prevDefault = defaultMatchRulesText(mins, form.points_to_win)
                  const patch: Partial<TournamentFormState> = { points_to_win: pts }
                  if (!form.rules.trim() || form.rules.trim() === prevDefault.trim()) {
                    patch.rules = defaultMatchRulesText(mins, pts)
                  }
                  onChange(patch)
                }}
                disabled={formatLocked}
              />
              <p className="form-hint">
                {social
                  ? 'Leaderboard ranks by points scored. Common: 21 or 16.'
                  : 'Players play to this score (win by 2 near the end). Common: 21 or 15.'}
              </p>
            </div>
          ) : null}

          {isGroupKnockout ? (
            <>
              {!cupShieldPreset ? (
                <label className="tf-check" style={{ marginTop: '0.5rem' }}>
                  <input
                    type="checkbox"
                    checked={form.enable_plate}
                    disabled={formatLocked}
                    onChange={(e) => onChange({ enable_plate: e.target.checked })}
                  />
                  <span>
                    Cup + Shield
                    <span className="form-hint">
                      Or pick the Cup + Shield preset above for the same setup.
                    </span>
                  </span>
                </label>
              ) : null}

              {form.enable_plate ? (
                <div className="admin-form-row admin-form-row-2" style={{ marginTop: cupShieldPreset ? '0.5rem' : 0 }}>
                  <div className="form-group">
                    <label className="form-label" htmlFor="tf-champ-size">
                      Cup bracket
                    </label>
                    <select
                      id="tf-champ-size"
                      className="form-select"
                      value={form.championship_size}
                      disabled={formatLocked}
                      onChange={(e) => onChange({ championship_size: Number(e.target.value) })}
                    >
                      {[4, 8, 16, 32].map((n) => (
                        <option key={n} value={n}>
                          {n} teams
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="form-group">
                    <label className="form-label" htmlFor="tf-plate-size">
                      Shield bracket
                    </label>
                    <select
                      id="tf-plate-size"
                      className="form-select"
                      value={form.plate_size}
                      disabled={formatLocked}
                      onChange={(e) => onChange({ plate_size: Number(e.target.value) })}
                    >
                      {[4, 8, 16, 32].map((n) => (
                        <option key={n} value={n}>
                          {n} teams
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              ) : (
                <div className="form-group">
                  <label className="form-label" htmlFor="tf-advance">
                    Advance to knockout per group
                  </label>
                  <NumberInput
                    id="tf-advance"
                    className="form-input"
                    min={1}
                    max={4}
                    emptyValue={2}
                    value={form.teams_advance_per_group}
                    onValueChange={(n) => onChange({ teams_advance_per_group: n })}
                    disabled={formatLocked}
                  />
                </div>
              )}
            </>
          ) : null}
        </div>

        <FormatDrawPreview form={form} />
      </section>
      )}

      {show('courts') && (
      <section className="tf-section">
        <h3 className="tf-section-title">Courts & schedule</h3>

        <div className="form-group">
          <label className="form-label" htmlFor="tf-courts">
            Number of courts
          </label>
          <NumberInput
            id="tf-courts"
            className="form-input"
            min={1}
            max={32}
            emptyValue={1}
            value={form.number_of_courts}
            onValueChange={onCourtCountChange}
          />
        </div>

        <div className="form-group">
          <label className="form-label">Court names</label>
          <div className="court-name-grid">
            {courtNames.map((name, i) => (
              <input
                key={i}
                className="form-input"
                value={name}
                onChange={(e) => {
                  const next = [...courtNames]
                  next[i] = e.target.value
                  onCourtNamesChange(next)
                }}
                placeholder={`Court ${i + 1}`}
                aria-label={`Court ${i + 1} name`}
              />
            ))}
          </div>
        </div>

        <div className="form-group">
          <label className="form-label" htmlFor="tf-match-mins">
            Match length (minutes)
          </label>
          <NumberInput
            id="tf-match-mins"
            className="form-input"
            min={5}
            max={120}
            emptyValue={20}
            value={form.match_duration_minutes}
            onValueChange={(n) => onChange({ match_duration_minutes: n })}
          />
        </div>

        <div className="tf-lunch-block">
          <label className="tf-check">
            <input
              type="checkbox"
              checked={
                (form.lunch_break_minutes || 0) > 0 && !!(form.lunch_break_start || '').trim()
              }
              onChange={(e) => {
                if (e.target.checked) {
                  onChange({
                    lunch_break_start: form.lunch_break_start || '14:00',
                    lunch_break_minutes: form.lunch_break_minutes || 60,
                  })
                } else {
                  onChange({ lunch_break_start: '', lunch_break_minutes: 0 })
                }
              }}
            />
            <span>Lunch break (skip this window when generating)</span>
          </label>
          {(form.lunch_break_minutes || 0) > 0 ? (
            <div className="admin-form-row admin-form-row-2" style={{ marginTop: '0.65rem' }}>
              <div className="form-group">
                <label className="form-label" htmlFor="tf-lunch-start">
                  Lunch starts
                </label>
                <input
                  id="tf-lunch-start"
                  type="time"
                  className="form-input"
                  value={(form.lunch_break_start || '14:00').slice(0, 5)}
                  onChange={(e) => onChange({ lunch_break_start: e.target.value })}
                />
              </div>
              <div className="form-group">
                <label className="form-label" htmlFor="tf-lunch-mins">
                  Length (minutes)
                </label>
                <NumberInput
                  id="tf-lunch-mins"
                  className="form-input"
                  min={15}
                  max={180}
                  emptyValue={60}
                  value={form.lunch_break_minutes || 60}
                  onValueChange={(n) => onChange({ lunch_break_minutes: Math.max(15, n) })}
                />
              </div>
            </div>
          ) : null}
          <p className="form-hint">
            For an existing draw, use Manage → Edit times to push kickoffs (e.g. lunch 2–3pm).
          </p>
        </div>
      </section>
      )}

      {show('fee') && (
      <section className="tf-section">
        <h3 className="tf-section-title">Capacity & fee</h3>

        <div className="form-group">
          <label className="form-label" htmlFor="tf-max">
            Max {singles ? 'players' : 'teams'}
          </label>
          <NumberInput
            id="tf-max"
            className="form-input"
            min={2}
            max={256}
            emptyValue={2}
            value={form.max_teams}
            onValueChange={(n) => onChange({ max_teams: n })}
            aria-describedby="tf-max-hint"
          />
          <small id="tf-max-hint" className="form-hint">
            {singles
              ? 'Number of players who can enter - not matches.'
              : `Number of doubles teams (pairs) who can enter - ${form.max_teams} teams ≈ ${form.max_teams * 2} players.`}
          </small>
        </div>

        <div className="form-group">
          <label className="form-label" htmlFor="tf-fee">
            Entry fee (€ per {entryUnit})
          </label>
          <NumberInput
            id="tf-fee"
            className="form-input"
            min={0}
            step={0.5}
            emptyValue={0}
            value={form.entry_fee_euros}
            onValueChange={(n) =>
              onChange({
                entry_fee_euros: n,
                ...(n <= 0 ? { pay_on_arrival: false } : {}),
              })
            }
          />
          {!singles && form.entry_fee_euros > 0 && (
            <small className="form-hint">
              = €{(form.entry_fee_euros / 2).toFixed(2).replace(/\.00$/, '')} per player
            </small>
          )}
        </div>

        {form.entry_fee_euros > 0 && (
          <>
            <label className="tf-check">
              <input
                type="checkbox"
                checked={form.pay_on_arrival}
                onChange={(e) => onChange({ pay_on_arrival: e.target.checked })}
              />
              <span>Pay on arrival</span>
            </label>
            <label className="tf-check">
              <input
                type="checkbox"
                checked={form.refunds_on_withdrawal}
                onChange={(e) => onChange({ refunds_on_withdrawal: e.target.checked })}
              />
              <span>Refunds on withdrawal</span>
            </label>
            <small className="form-hint">
              {form.refunds_on_withdrawal
                ? 'Players who leave are told to contact you if they need a refund.'
                : 'Players who leave are told it’s too close to the tournament for a refund.'}
            </small>
          </>
        )}
      </section>
      )}

      {show('info') && (
      <section className="tf-section">
        <h3 className="tf-section-title">Player information</h3>

        <div className="form-group">
          <label className="form-label" htmlFor="tf-desc">
            Description <span className="tf-optional">(optional)</span>
          </label>
          <textarea
            id="tf-desc"
            className="form-textarea"
            rows={2}
            placeholder="Short note players see - level, prizes, what to bring"
            value={form.description}
            onChange={(e) => onChange({ description: e.target.value })}
          />
        </div>

        <div className="form-group">
          <div className="tf-rules-label-row">
            <label className="form-label" htmlFor="tf-rules">
              Rules & scoring <span className="tf-optional">(optional)</span>
            </label>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() =>
                onChange({
                  scoring_mode: 'SIMPLE',
                  points_to_win: clampPointsToWin(form.points_to_win),
                  rules: defaultMatchRulesText(
                    form.match_duration_minutes,
                    form.points_to_win,
                  ),
                })
              }
            >
              Use default
            </button>
          </div>
          <textarea
            id="tf-rules"
            className="form-textarea"
            rows={7}
            placeholder="How matches are scored, time limits, and house rules"
            value={form.rules}
            onChange={(e) => onChange({ rules: e.target.value })}
          />
          <p className="form-hint">
            Shown on the event page. Default = first to {clampPointsToWin(form.points_to_win)}, or
            ahead after {form.match_duration_minutes || 20} mins (match length above). Change first
            to / match length, then press Use default again if needed.
          </p>
          <div className="tf-rules-examples" role="group" aria-label="Scoring presets">
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() =>
                onChange({
                  scoring_mode: 'BEST_OF_3',
                  rules: defaultBestOf3RulesText(),
                })
              }
            >
              Best of 3 sets
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => {
                const mins = form.match_duration_minutes || 20
                onChange({
                  scoring_mode: 'SIMPLE',
                  points_to_win: clampPointsToWin(form.points_to_win),
                  rules: [
                    'Scoring',
                    `• Timed matches: ${mins} minutes.`,
                    '• Leading team wins when time is up.',
                    '• Enter the score in the app.',
                  ].join('\n'),
                })
              }}
            >
              Timed only
            </button>
          </div>
          <p className="tf-rules-common-link">
            <Link to="/padel-rules">Common padel rules</Link>
            <span> — serve, glass, mesh</span>
          </p>
        </div>
      </section>
      )}

      {show('signup_fields') && onRegistrationFieldsChange && (
        <section className="tf-section">
          <h3 className="tf-section-title">Signup questions</h3>
          <RegistrationFieldsEditor
            fields={registrationFields}
            onChange={onRegistrationFieldsChange}
            singles={singles}
            mode={mode}
          />
        </section>
      )}

      {show('registration') && mode === 'create' && onOpenRegistrationChange && (
        <label className="tf-check">
          <input
            type="checkbox"
            checked={openRegistration}
            onChange={(e) => onOpenRegistrationChange(e.target.checked)}
          />
          <span>Open registration now</span>
        </label>
      )}
    </>
  )
}
