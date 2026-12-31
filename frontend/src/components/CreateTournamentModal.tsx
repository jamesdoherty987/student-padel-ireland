import { useRef, useState, type FormEvent } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { confirmDialog } from './ConfirmDialog'
import DraftSponsorsField, {
  type DraftSponsor,
  type DraftSponsorsFieldHandle,
} from './DraftSponsorsField'
import ModalShell from './ModalShell'
import ReadyMadePicker from './ReadyMadePicker'
import TournamentFormFields, { type TournamentFormState } from './TournamentFormFields'
import {
  draftsToPayload,
  validateRegistrationFields,
  type RegistrationFieldDraft,
} from './RegistrationFieldsEditor'
import { apiErrorMessage, tournamentApi } from '../services/api'
import { defaultMatchRulesText } from '../utils/matchRules'
import {
  getReadyMadeEvent,
  readyMadeFields,
  type ReadyMadeEvent,
} from '../utils/tournamentFormats'

type Props = {
  /** Ready-made event to start from (id in READY_MADE_EVENTS). */
  startFrom?: string | null
  onClose: () => void
  onCreated: (msg: string, id?: string) => void
  onToast?: (msg: string) => void
}

function defaultForm(): TournamentFormState {
  return {
    name: '',
    location: '',
    venue: '',
    event_date: '',
    start_time: '10:00',
    registration_deadline: '',
    play_format: 'DOUBLES',
    format: 'GROUP_KNOCKOUT',
    number_of_courts: 7,
    match_duration_minutes: 20,
    max_teams: 48,
    entry_fee_euros: 50,
    pay_on_arrival: true,
    refunds_on_withdrawal: true,
    description: '',
    rules: defaultMatchRulesText(20, 21),
    group_size: 4,
    teams_advance_per_group: 2,
    enable_plate: false,
    scoring_mode: 'SIMPLE',
    points_to_win: 21,
    lunch_break_start: '',
    lunch_break_minutes: 0,
    championship_size: 16,
    plate_size: 16,
    social_rounds: 8,
  }
}

function withReadyMade(form: TournamentFormState, event: ReadyMadeEvent): TournamentFormState {
  const next = { ...form, ...readyMadeFields(event) }
  return {
    ...next,
    rules: defaultMatchRulesText(next.match_duration_minutes, next.points_to_win),
  }
}

function courtNamesFor(count: number) {
  return Array.from({ length: count }, (_, i) => `Court ${i + 1}`)
}

function validateForm(form: TournamentFormState): string | null {
  if (form.name.trim().length < 3) return 'Enter a tournament name (at least 3 characters)'
  if (!form.location.trim()) return 'Enter a city / area'
  if (!form.venue.trim()) return 'Enter a venue'
  if (!form.event_date) return 'Pick an event date'
  if (!form.start_time) return 'Pick a start time'
  if (
    (form.format === 'AMERICANO' || form.format === 'MEXICANO') &&
    form.max_teams < 4
  ) {
    return 'Americano / Mexicano need at least 4 players'
  }
  if (form.format === 'GROUP_KNOCKOUT' && form.enable_plate && form.max_teams < 4) {
    return 'Cup + Shield needs at least 4 teams'
  }
  return null
}

export default function CreateTournamentModal({ startFrom, onClose, onCreated, onToast }: Props) {
  const qc = useQueryClient()
  const [openRegistration, setOpenRegistration] = useState(true)
  const [form, setForm] = useState<TournamentFormState>(() => {
    const event = getReadyMadeEvent(startFrom)
    return event ? withReadyMade(defaultForm(), event) : defaultForm()
  })
  const [readyMadeId, setReadyMadeId] = useState<string | null>(
    () => getReadyMadeEvent(startFrom)?.id ?? null,
  )
  const [courtNames, setCourtNames] = useState(() => courtNamesFor(form.number_of_courts))
  const [sponsors, setSponsors] = useState<DraftSponsor[]>([])
  const [registrationFields, setRegistrationFields] = useState<RegistrationFieldDraft[]>([])
  const sponsorsFieldRef = useRef<DraftSponsorsFieldHandle>(null)
  const savingRef = useRef(false)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [dirty, setDirty] = useState(false)

  const markDirty = () => setDirty(true)

  const patchForm = (patch: Partial<TournamentFormState>) => {
    markDirty()
    setForm((f) => ({ ...f, ...patch }))
  }

  const setCourtCount = (n: number) => {
    markDirty()
    const count = Math.max(1, Math.min(32, Number.isFinite(n) ? Math.trunc(n) : 1))
    patchForm({ number_of_courts: count })
    setCourtNames((prev) => {
      const next = [...prev]
      while (next.length < count) next.push(`Court ${next.length + 1}`)
      return next.slice(0, count)
    })
  }

  const pickReadyMade = (event: ReadyMadeEvent) => {
    setReadyMadeId(event.id)
    setCourtCount(event.courts)
    setForm((f) => withReadyMade(f, event))
  }

  const requestClose = async () => {
    if (saving) return
    if (!dirty) {
      onClose()
      return
    }
    try {
      const ok = await confirmDialog({
        title: 'Discard tournament?',
        message: 'You have unsaved details. Close and lose this draft?',
        confirmLabel: 'Discard',
        danger: true,
      })
      if (ok) onClose()
    } catch {
      onClose()
    }
  }

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault()
    if (savingRef.current) return
    const err = validateForm(form) || validateRegistrationFields(registrationFields)
    if (err) {
      setError(err)
      return
    }
    setError('')
    savingRef.current = true
    setSaving(true)
    try {
      const sponsorsToUpload = sponsorsFieldRef.current?.flush() ?? sponsors

      const { data } = await tournamentApi.create({
        name: form.name.trim(),
        location: form.location.trim(),
        venue: form.venue.trim(),
        event_date: form.event_date,
        start_time: form.start_time.length === 5 ? `${form.start_time}:00` : form.start_time,
        number_of_courts: form.number_of_courts,
        court_names: courtNames.map((n, i) => n.trim() || `Court ${i + 1}`),
        entry_fee_cents: Math.round(form.entry_fee_euros * 100),
        pay_on_arrival: form.pay_on_arrival,
        refunds_on_withdrawal: form.refunds_on_withdrawal,
        max_teams: form.max_teams,
        format: form.format,
        play_format:
          form.format === 'AMERICANO' || form.format === 'MEXICANO'
            ? 'SINGLES'
            : form.play_format,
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
        is_official: true,
        registration_deadline: form.registration_deadline
          ? new Date(form.registration_deadline).toISOString()
          : null,
        description: form.description.trim() || null,
        rules: form.rules.trim() || null,
        registration_fields: draftsToPayload(registrationFields),
      })

      let sponsorFails = 0
      let lastSponsorError = ''
      for (const s of sponsorsToUpload) {
        try {
          await tournamentApi.createSponsor(data.id, {
            name: s.name,
            website: s.website || undefined,
            featured: s.featured,
            logo: s.logo,
          })
        } catch (err: unknown) {
          sponsorFails += 1
          lastSponsorError = apiErrorMessage(err, 'Sponsor upload failed')
        }
      }

      if (openRegistration) {
        try {
          await tournamentApi.update(data.id, { status: 'REGISTRATION_OPEN' })
        } catch {
          await qc.invalidateQueries({ queryKey: ['manage-dashboard'] })
          await qc.invalidateQueries({ queryKey: ['tournaments'] })
          await qc.invalidateQueries({ queryKey: ['sponsors', data.slug] })
          let msg =
            'Tournament created, but registration could not be opened - open Manage on the tournament page'
          if (sponsorsToUpload.length && sponsorFails === 0) {
            msg += ` · ${sponsorsToUpload.length} sponsor${sponsorsToUpload.length === 1 ? '' : 's'} saved`
          } else if (sponsorFails > 0) {
            msg += ` · ${sponsorFails} sponsor${sponsorFails === 1 ? '' : 's'} failed${lastSponsorError ? ` (${lastSponsorError})` : ''} - add from Manage`
          }
          onCreated(msg, data.id)
          onClose()
          return
        }
      }

      await qc.invalidateQueries({ queryKey: ['manage-dashboard'] })
      await qc.invalidateQueries({ queryKey: ['tournaments'] })
      await qc.invalidateQueries({ queryKey: ['sponsors', data.slug] })

      let msg = openRegistration
        ? 'Official tournament created - registration is open'
        : 'Official tournament created as draft'
      if (sponsorsToUpload.length && sponsorFails === 0) {
        msg += ` · ${sponsorsToUpload.length} sponsor${sponsorsToUpload.length === 1 ? '' : 's'} saved`
      } else if (sponsorFails > 0) {
        msg += ` · ${sponsorFails} sponsor${sponsorFails === 1 ? '' : 's'} failed${lastSponsorError ? ` (${lastSponsorError})` : ''} - add from Manage`
      }
      onCreated(msg, data.id)
      onClose()
    } catch (err: unknown) {
      setError(apiErrorMessage(err, 'Could not create tournament'))
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  return (
    <ModalShell
      title="New official tournament"
      titleId="create-tournament-title"
      onClose={() => void requestClose()}
      preventClose={saving}
      closeOnBackdrop={false}
      wide
      className="create-tournament-modal"
      footer={
        <div className="modal-actions tf-step-actions">
          <button type="button" className="btn btn-ghost" onClick={() => void requestClose()} disabled={saving}>
            Cancel
          </button>
          <button type="submit" form="create-tournament-form" className="btn btn-primary" disabled={saving}>
            {saving
              ? sponsors.length
                ? 'Creating & uploading…'
                : 'Creating…'
              : openRegistration
                ? 'Create & open'
                : 'Create draft'}
          </button>
        </div>
      }
    >
      <form id="create-tournament-form" onSubmit={onSubmit}>
        <section className="tf-section">
          <h3 className="tf-section-title">Start from a ready-made event</h3>
          <p className="form-hint" style={{ marginTop: 0 }}>
            Fills in the format, courts and match length. You can change anything below.
          </p>
          <ReadyMadePicker selectedId={readyMadeId} onPick={pickReadyMade} />
        </section>
        <TournamentFormFields
          form={form}
          onChange={(next) => {
            if (next.format) setReadyMadeId(null)
            patchForm(next)
          }}
          courtNames={courtNames}
          onCourtNamesChange={(names) => {
            markDirty()
            setCourtNames(names)
          }}
          onCourtCountChange={setCourtCount}
          mode="create"
          openRegistration={openRegistration}
          onOpenRegistrationChange={(v) => {
            markDirty()
            setOpenRegistration(v)
          }}
          registrationFields={registrationFields}
          onRegistrationFieldsChange={(next) => {
            markDirty()
            setRegistrationFields(next)
          }}
        />

        <section className="tf-section">
          <h3 className="tf-section-title">Sponsors</h3>
          <DraftSponsorsField
            ref={sponsorsFieldRef}
            sponsors={sponsors}
            onChange={(next) => {
              markDirty()
              setSponsors(next)
            }}
            disabled={saving}
            onToast={onToast}
          />
        </section>

        {error && <p className="auth-error">{error}</p>}
      </form>
    </ModalShell>
  )
}
