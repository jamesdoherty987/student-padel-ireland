import { useRef, useState, type FormEvent } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { confirmDialog } from './ConfirmDialog'
import ModalShell from './ModalShell'
import TournamentFormFields, { type TournamentFormState } from './TournamentFormFields'
import {
  draftsFromApi,
  draftsToPayload,
  validateRegistrationFields,
  type RegistrationFieldDraft,
} from './RegistrationFieldsEditor'
import { useAuth } from '../context/AuthContext'
import { apiErrorMessage, tournamentApi, type Tournament } from '../services/api'
import { toDatetimeLocalValue } from '../utils/format'

type Props = {
  tournament: Tournament
  /** True when matches/fixtures already exist - locks format switches. */
  fixturesExist?: boolean
  onClose: () => void
  onSaved: (msg: string) => void
}

function toForm(tournament: Tournament): TournamentFormState {
  return {
    name: tournament.name,
    location: tournament.location,
    venue: tournament.venue,
    event_date: tournament.event_date.slice(0, 10),
    start_time: (tournament.start_time || '10:00').slice(0, 5),
    registration_deadline: tournament.registration_deadline
      ? toDatetimeLocalValue(tournament.registration_deadline)
      : '',
    play_format: tournament.play_format === 'SINGLES' ? 'SINGLES' : 'DOUBLES',
    format: tournament.format || 'GROUP_KNOCKOUT',
    number_of_courts: tournament.number_of_courts,
    match_duration_minutes: tournament.match_duration_minutes,
    max_teams: tournament.max_teams,
    entry_fee_euros: tournament.entry_fee_cents / 100,
    pay_on_arrival: tournament.pay_on_arrival !== false,
    refunds_on_withdrawal: tournament.refunds_on_withdrawal !== false,
    description: tournament.description || '',
    rules: tournament.rules || '',
    group_size: tournament.group_size,
    teams_advance_per_group: tournament.teams_advance_per_group,
    enable_plate: !!tournament.enable_plate,
    championship_size: tournament.championship_size || 16,
    plate_size: tournament.plate_size || 16,
    scoring_mode: tournament.scoring_mode === 'BEST_OF_3' ? 'BEST_OF_3' : 'SIMPLE',
    points_to_win: tournament.points_to_win ?? 21,
    lunch_break_start: (tournament.lunch_break_start || '').toString().slice(0, 5),
    lunch_break_minutes: tournament.lunch_break_minutes || 0,
    social_rounds: tournament.social_rounds ?? 8,
  }
}

function initialCourtNames(tournament: Tournament) {
  const fromApi = (tournament.courts || [])
    .slice()
    .sort((a, b) => a.number - b.number)
    .map((c) => c.name)
  if (fromApi.length) return fromApi
  return Array.from({ length: tournament.number_of_courts }, (_, i) => `Court ${i + 1}`)
}

export default function EditTournamentModal({
  tournament,
  fixturesExist = false,
  onClose,
  onSaved,
}: Props) {
  const { user } = useAuth()
  const isAdmin = user?.role === 'ADMIN'
  const qc = useQueryClient()
  const [form, setForm] = useState(() => toForm(tournament))
  const [courtNames, setCourtNames] = useState(() => initialCourtNames(tournament))
  const [registrationFields, setRegistrationFields] = useState<RegistrationFieldDraft[]>(() =>
    draftsFromApi(tournament.registration_fields || []),
  )
  const [isOfficial, setIsOfficial] = useState(() => tournament.is_official !== false)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [dirty, setDirty] = useState(false)
  const savingRef = useRef(false)

  const formatLocked =
    fixturesExist ||
    tournament.status === 'LIVE' ||
    tournament.status === 'COMPLETED' ||
    tournament.status === 'CANCELLED'

  const patchForm = (patch: Partial<TournamentFormState>) => {
    setDirty(true)
    setForm((f) => ({ ...f, ...patch }))
  }

  const setCourtCount = (n: number) => {
    const count = Math.max(1, Math.min(32, Number.isFinite(n) ? Math.trunc(n) : 1))
    patchForm({ number_of_courts: count })
    setCourtNames((prev) => {
      const next = [...prev]
      while (next.length < count) next.push(`Court ${next.length + 1}`)
      return next.slice(0, count)
    })
  }

  const requestClose = async () => {
    if (saving) return
    if (!dirty) {
      onClose()
      return
    }
    const ok = await confirmDialog({
      title: 'Discard changes?',
      message: 'You have unsaved edits. Close without saving?',
      confirmLabel: 'Discard',
      danger: true,
    })
    if (ok) onClose()
  }

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault()
    if (savingRef.current) return
    const fieldsErr = validateRegistrationFields(registrationFields)
    if (fieldsErr) {
      setError(fieldsErr)
      return
    }
    setError('')
    savingRef.current = true
    setSaving(true)
    try {
      const payload: Record<string, unknown> = {
        name: form.name.trim(),
        location: form.location.trim(),
        venue: form.venue.trim(),
        event_date: form.event_date,
        start_time: form.start_time.length === 5 ? `${form.start_time}:00` : form.start_time,
        number_of_courts: form.number_of_courts,
        court_names: courtNames.map((n, i) => n.trim() || `Court ${i + 1}`),
        entry_fee_cents:
          !isAdmin && tournament.is_official === false
            ? 0
            : Math.round(form.entry_fee_euros * 100),
        pay_on_arrival:
          !isAdmin && tournament.is_official === false ? true : form.pay_on_arrival,
        refunds_on_withdrawal: form.refunds_on_withdrawal,
        max_teams: form.max_teams,
        match_duration_minutes: form.match_duration_minutes,
        group_size: form.group_size,
        teams_advance_per_group: form.teams_advance_per_group,
        enable_plate: form.format === 'GROUP_KNOCKOUT' ? form.enable_plate : false,
        championship_size: form.championship_size,
        plate_size: form.plate_size,
        social_rounds: form.social_rounds || 8,
        scoring_mode: form.scoring_mode === 'BEST_OF_3' ? 'BEST_OF_3' : 'SIMPLE',
        points_to_win: form.points_to_win,
        lunch_break_start:
          form.lunch_break_minutes > 0 && form.lunch_break_start
            ? form.lunch_break_start.length === 5
              ? `${form.lunch_break_start}:00`
              : form.lunch_break_start
            : null,
        lunch_break_minutes: form.lunch_break_minutes > 0 ? form.lunch_break_minutes : 0,
        registration_deadline: form.registration_deadline
          ? new Date(form.registration_deadline).toISOString()
          : null,
        description: form.description.trim() || null,
        rules: form.rules.trim() || null,
        registration_fields: draftsToPayload(registrationFields),
      }
      if (!formatLocked) {
        payload.format = form.format
        payload.play_format = form.play_format
      }
      if (isAdmin) {
        payload.is_official = isOfficial
      }
      await tournamentApi.update(tournament.id, payload)
      await qc.invalidateQueries({ queryKey: ['manage-dashboard'] })
      await qc.invalidateQueries({ queryKey: ['tournament', tournament.slug] })
      await qc.invalidateQueries({ queryKey: ['tournaments'] })
      const drawMayMove =
        fixturesExist &&
        (form.event_date !== tournament.event_date.slice(0, 10) ||
          form.start_time.slice(0, 5) !== tournament.start_time.slice(0, 5) ||
          form.number_of_courts !== tournament.number_of_courts)
      if (fixturesExist) {
        for (const key of ['org-matches', 'matches', 'player-view', 'display']) {
          void qc.invalidateQueries({ queryKey: [key] })
        }
      }
      onSaved(drawMayMove ? 'Saved. Check the match times below' : 'Tournament updated')
      onClose()
    } catch (err: unknown) {
      setError(apiErrorMessage(err, 'Could not save changes'))
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  return (
    <ModalShell
      title={!isAdmin && tournament.is_official === false ? 'Event settings' : 'Edit tournament'}
      titleId="edit-tournament-title"
      subtitle={
        !isAdmin && tournament.is_official === false
          ? 'Private · free · change format before the draw'
          : undefined
      }
      onClose={() => void requestClose()}
      preventClose={saving}
      closeOnBackdrop={false}
      wide
      className="edit-tournament-modal"
      footer={
        <div className="modal-actions tf-step-actions">
          <button type="button" className="btn btn-ghost" onClick={() => void requestClose()} disabled={saving}>
            Cancel
          </button>
          <button type="submit" form="edit-tournament-form" className="btn btn-primary" disabled={saving}>
            {saving ? 'Saving…' : 'Save changes'}
          </button>
        </div>
      }
    >
      <form id="edit-tournament-form" onSubmit={onSubmit}>
        <TournamentFormFields
          form={form}
          onChange={patchForm}
          courtNames={courtNames}
          onCourtNamesChange={(names) => {
            setDirty(true)
            setCourtNames(names)
          }}
          onCourtCountChange={setCourtCount}
          mode="edit"
          formatLocked={formatLocked}
          registrationFields={registrationFields}
          onRegistrationFieldsChange={(next) => {
            setDirty(true)
            setRegistrationFields(next)
          }}
          // Player private hosts: no Stripe / fee editing (settle court costs offline)
          sections={
            !isAdmin && tournament.is_official === false
              ? ['event', 'format', 'courts', 'info', 'signup_fields']
              : undefined
          }
        />
        {!isAdmin && tournament.is_official === false && (
          <p className="form-hint" style={{ marginTop: '0.5rem' }}>
            Private events stay free in the app — no card payments or Stripe account needed.
          </p>
        )}

        {isAdmin && (
          <label className="tf-check" style={{ marginTop: '0.75rem' }}>
            <input
              type="checkbox"
              checked={isOfficial}
              onChange={(e) => {
                setDirty(true)
                setIsOfficial(e.target.checked)
              }}
            />
            <span>List as official (public on landing / tournaments browse)</span>
          </label>
        )}

        {error && <p className="auth-error">{error}</p>}
      </form>
    </ModalShell>
  )
}
