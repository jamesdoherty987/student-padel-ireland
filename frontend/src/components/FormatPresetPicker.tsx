import { useServerFeature } from '../hooks/useServerFeature'
import {
  FORMAT_PRESETS,
  getFormatPreset,
  isSocialFormat,
  needsNewServer,
  presetIdFromForm,
  type FormatPresetId,
} from '../utils/tournamentFormats'
import type { TournamentFormState } from './TournamentFormFields'

type Props = {
  form: TournamentFormState
  onChange: (patch: Partial<TournamentFormState>) => void
  disabled?: boolean
}

export default function FormatPresetPicker({ form, onChange, disabled }: Props) {
  const selected = presetIdFromForm(form.format, form.enable_plate)

  const allFormats = useServerFeature('social_formats')
  const presets = allFormats
    ? FORMAT_PRESETS
    : FORMAT_PRESETS.filter((p) => p.id === selected || !needsNewServer(p.format))

  const applyPreset = (id: FormatPresetId) => {
    if (disabled) return
    const preset = getFormatPreset(id)
    const leavingSocial = isSocialFormat(form.format) && !preset.requiresSingles
    const patch: Partial<TournamentFormState> = {
      format: preset.format,
      enable_plate: preset.enablePlate,
      ...preset.defaults,
    }
    if (preset.requiresSingles) {
      patch.play_format = 'SINGLES'
    } else if (leavingSocial) {
      patch.play_format = preset.defaults?.play_format || 'DOUBLES'
    } else if (preset.defaults?.play_format) {
      patch.play_format = preset.defaults.play_format
    }
    if (!preset.enablePlate) {
      patch.enable_plate = false
    }
    onChange(patch)
  }

  return (
    <div className="tf-format-presets" role="listbox" aria-label="Tournament format">
      {presets.map((preset) => {
        const active = selected === preset.id
        return (
          <button
            key={preset.id}
            type="button"
            role="option"
            aria-selected={active}
            className={`tf-format-card${active ? ' is-active' : ''}`}
            disabled={disabled}
            onClick={() => applyPreset(preset.id)}
          >
            <span className="tf-format-card-top">
              <span className="tf-format-card-label">{preset.label}</span>
              {preset.requiresSingles ? (
                <span className="tf-format-card-tag">Individual</span>
              ) : null}
            </span>
            <span className="tf-format-card-blurb">{preset.blurb}</span>
            <span className="tf-format-card-meta">Best for {preset.bestFor}</span>
          </button>
        )
      })}
    </div>
  )
}
