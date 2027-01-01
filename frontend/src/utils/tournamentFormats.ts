/** Preset tournament formats for create / edit UX. */

export type FormatPresetId =
  | 'groups_knockout'
  | 'cup_shield'
  | 'round_robin'
  | 'straight_knockout'
  | 'group_stage'
  | 'americano'
  | 'mexicano'

export type FormatPreset = {
  id: FormatPresetId
  /** Stored on tournaments.format */
  format: string
  label: string
  blurb: string
  bestFor: string
  /** Individual entry required (partners rotate). */
  requiresSingles: boolean
  enablePlate: boolean
  defaults?: {
    play_format?: 'SINGLES' | 'DOUBLES'
    max_teams?: number
    match_duration_minutes?: number
    group_size?: number
    teams_advance_per_group?: number
    championship_size?: number
    plate_size?: number
    social_rounds?: number
    scoring_mode?: 'SIMPLE' | 'BEST_OF_3'
    points_to_win?: number
  }
}

export const FORMAT_PRESETS: FormatPreset[] = [
  {
    id: 'groups_knockout',
    format: 'GROUP_KNOCKOUT',
    label: 'Groups → Knockout',
    blurb: 'Pool play first, then a knockout for the top finishers.',
    bestFor: 'Opens & league days',
    requiresSingles: false,
    enablePlate: false,
    defaults: {
      group_size: 4,
      teams_advance_per_group: 2,
      max_teams: 48,
      match_duration_minutes: 20,
    },
  },
  {
    id: 'cup_shield',
    format: 'GROUP_KNOCKOUT',
    label: 'Cup + Shield',
    blurb: 'Groups, then two knockouts so more teams keep playing.',
    bestFor: 'Big fields',
    requiresSingles: false,
    enablePlate: true,
    defaults: {
      group_size: 4,
      championship_size: 16,
      plate_size: 16,
      max_teams: 48,
      match_duration_minutes: 20,
    },
  },
  {
    id: 'round_robin',
    format: 'ROUND_ROBIN',
    label: 'Round robin',
    blurb: 'Everyone plays everyone. Standings decide the winner.',
    bestFor: 'Small fields',
    requiresSingles: false,
    enablePlate: false,
    defaults: {
      max_teams: 8,
      match_duration_minutes: 20,
    },
  },
  {
    id: 'straight_knockout',
    format: 'STRAIGHT_KNOCKOUT',
    label: 'Knockout',
    blurb: 'Single elimination from the first match. Fast and decisive.',
    bestFor: 'Finals nights',
    requiresSingles: false,
    enablePlate: false,
    defaults: {
      max_teams: 16,
      match_duration_minutes: 25,
    },
  },
  {
    id: 'group_stage',
    format: 'GROUP_STAGE',
    label: 'Groups only',
    blurb: 'Split into pools and play within them — no knockout stage.',
    bestFor: 'Social league',
    requiresSingles: false,
    enablePlate: false,
    defaults: {
      group_size: 4,
      max_teams: 24,
      match_duration_minutes: 20,
    },
  },
  {
    id: 'americano',
    format: 'AMERICANO',
    label: 'Americano',
    blurb: 'Players enter alone. Partners and opponents rotate every round.',
    bestFor: 'Social nights',
    requiresSingles: true,
    enablePlate: false,
    defaults: {
      play_format: 'SINGLES',
      max_teams: 16,
      match_duration_minutes: 15,
      social_rounds: 8,
      scoring_mode: 'SIMPLE',
      points_to_win: 21,
    },
  },
  {
    id: 'mexicano',
    format: 'MEXICANO',
    label: 'Mexicano',
    blurb: 'Like Americano, but each new round pairs by current ranking.',
    bestFor: 'Competitive social',
    requiresSingles: true,
    enablePlate: false,
    defaults: {
      play_format: 'SINGLES',
      max_teams: 16,
      match_duration_minutes: 15,
      social_rounds: 8,
      scoring_mode: 'SIMPLE',
      points_to_win: 21,
    },
  },
]

/** Formats added after the first release: an older server refuses to create them. */
export function needsNewServer(format?: string | null) {
  return isSocialFormat(format) || (format || '').toUpperCase() === 'GROUP_STAGE'
}

export function isSocialFormat(format?: string | null) {
  const f = (format || '').toUpperCase()
  return f === 'AMERICANO' || f === 'MEXICANO'
}

export function isGroupKnockoutFormat(format?: string | null) {
  return (format || '').toUpperCase() === 'GROUP_KNOCKOUT'
}

export function presetIdFromForm(format: string, enablePlate: boolean): FormatPresetId {
  const f = (format || 'GROUP_KNOCKOUT').toUpperCase()
  if (f === 'GROUP_KNOCKOUT' && enablePlate) return 'cup_shield'
  if (f === 'GROUP_KNOCKOUT') return 'groups_knockout'
  if (f === 'ROUND_ROBIN') return 'round_robin'
  if (f === 'STRAIGHT_KNOCKOUT') return 'straight_knockout'
  if (f === 'GROUP_STAGE') return 'group_stage'
  if (f === 'AMERICANO') return 'americano'
  if (f === 'MEXICANO') return 'mexicano'
  return 'groups_knockout'
}

export function getFormatPreset(id: FormatPresetId): FormatPreset {
  return FORMAT_PRESETS.find((p) => p.id === id) || FORMAT_PRESETS[0]
}

/** Ready-made events: one tap fills in the format, field size, courts and match length. */
export type ReadyMadeEvent = {
  id: string
  label: string
  line: string
  icon: string
  preset: FormatPresetId
  courts: number
  overrides: NonNullable<FormatPreset['defaults']>
}

export const READY_MADE_EVENTS: ReadyMadeEvent[] = [
  {
    id: 'mexicano-night',
    label: 'Mexicano night',
    line: '16 players · 4 courts · 2 hours',
    icon: 'fa-ranking-star',
    preset: 'mexicano',
    courts: 4,
    overrides: { max_teams: 16, social_rounds: 8, match_duration_minutes: 15 },
  },
  {
    id: 'americano-night',
    label: 'Americano night',
    line: '16 players · 4 courts · 2 hours',
    icon: 'fa-shuffle',
    preset: 'americano',
    courts: 4,
    overrides: { max_teams: 16, social_rounds: 8, match_duration_minutes: 15 },
  },
  {
    id: 'small-mexicano',
    label: 'Small Mexicano',
    line: '8 players · 2 courts · 1½ hours',
    icon: 'fa-user-group',
    preset: 'mexicano',
    courts: 2,
    overrides: { max_teams: 8, social_rounds: 6, match_duration_minutes: 15 },
  },
  {
    id: 'cup-shield-day',
    label: 'Cup + Shield day',
    line: '32 teams · 6 courts · 4 h 40 min',
    icon: 'fa-trophy',
    preset: 'cup_shield',
    courts: 6,
    overrides: { max_teams: 32, championship_size: 16, plate_size: 16 },
  },
  {
    id: 'cup-shield-evening',
    label: 'Cup + Shield evening',
    line: '16 teams · 4 courts · 3 h 20 min',
    icon: 'fa-shield-halved',
    preset: 'cup_shield',
    courts: 4,
    overrides: { max_teams: 16, championship_size: 8, plate_size: 8 },
  },
  {
    id: 'box-league',
    label: 'Everyone plays everyone',
    line: '6 teams · 3 courts · 1 h 40 min',
    icon: 'fa-rotate',
    preset: 'round_robin',
    courts: 3,
    overrides: { max_teams: 6 },
  },
]

export function getReadyMadeEvent(id?: string | null) {
  return READY_MADE_EVENTS.find((e) => e.id === id) || null
}

/** Form values for a ready-made event (used by both create forms). */
export function readyMadeFields(event: ReadyMadeEvent) {
  const preset = getFormatPreset(event.preset)
  return {
    play_format: 'DOUBLES' as 'SINGLES' | 'DOUBLES',
    scoring_mode: 'SIMPLE' as 'SIMPLE' | 'BEST_OF_3',
    points_to_win: 21,
    ...preset.defaults,
    ...event.overrides,
    format: preset.format,
    enable_plate: preset.enablePlate,
    number_of_courts: event.courts,
  }
}
