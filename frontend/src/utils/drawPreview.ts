/** Client-side draw preview for the admin generate confirm modal. */

function nextPowerOfTwo(n: number) {
  if (n <= 1) return 1
  return 1 << (32 - Math.clz32(n - 1))
}

/**
 * Fit Cup + Shield to the teams that entered (mirrors the server).
 * The Cup is always full; a short field means a smaller Shield, with byes for its top seeds.
 */
export function fitCupAndShield(teamCount: number, championshipSize: number, plateSize: number) {
  if (teamCount < 4) return null
  let cup = nextPowerOfTwo(Math.max(2, championshipSize))
  let shield = nextPowerOfTwo(Math.max(2, plateSize))
  while (teamCount - cup < 2) cup /= 2
  const left = teamCount - cup
  if (left < shield) shield = nextPowerOfTwo(left)
  return { cup, shield, byes: Math.max(0, shield - left) }
}

function cupShieldNote(fit: { cup: number; shield: number; byes: number }) {
  const inShield = fit.shield - fit.byes
  return `${fit.cup} → Cup · ${inShield} → Shield${
    fit.byes ? ` · ${fit.byes} Shield bye${fit.byes === 1 ? '' : 's'}` : ''
  } · played side by side`
}

function knockoutRoundNames(bracketSize: number): string[] {
  const names: Record<number, string[]> = {
    2: ['FINAL'],
    4: ['SEMI_FINAL', 'FINAL'],
    8: ['QUARTER_FINAL', 'SEMI_FINAL', 'FINAL'],
    16: ['ROUND_OF_16', 'QUARTER_FINAL', 'SEMI_FINAL', 'FINAL'],
    32: ['ROUND_OF_32', 'ROUND_OF_16', 'QUARTER_FINAL', 'SEMI_FINAL', 'FINAL'],
    64: ['ROUND_OF_64', 'ROUND_OF_32', 'ROUND_OF_16', 'QUARTER_FINAL', 'SEMI_FINAL', 'FINAL'],
  }
  if (names[bracketSize]) return names[bracketSize]
  const rounds: string[] = []
  let size = bracketSize
  while (size > 2) {
    rounds.push(`ROUND_OF_${size}`)
    size = Math.floor(size / 2)
  }
  rounds.push('FINAL')
  return rounds
}

export function balancedGroupSizes(n: number, preferredSize: number): number[] {
  if (n <= 0) return []
  if (n === 1) return [1]
  const preferred = Math.max(2, preferredSize)
  let groupCount = Math.max(1, Math.ceil(n / preferred))
  while (groupCount > 1 && Math.floor(n / groupCount) < 2) {
    groupCount -= 1
  }
  const base = Math.floor(n / groupCount)
  const rem = n % groupCount
  const sizes = Array.from({ length: groupCount }, (_, i) => base + (i < rem ? 1 : 0))
  while (sizes.length > 1 && Math.min(...sizes) < 2) {
    sizes.sort((a, b) => a - b)
    const singleton = sizes.shift()!
    sizes[0] += singleton
  }
  return sizes
}

export type DrawPreview = {
  ok: boolean
  error?: string
  format: string
  teamCount: number
  groupCount: number
  groupSizes: number[]
  groupMatches: number
  advancePerGroup: number
  advanceAdjusted: boolean
  requestedAdvance: number
  advancing: number
  bracketSize: number
  byeSlots: number
  knockoutRounds: string[]
  knockoutMatches: number
  plateRounds: string[]
  plateMatches: number
  enablePlate: boolean
  championshipSize: number
  plateSize: number
  totalMatches: number
  note?: string
}

export function previewDraw(opts: {
  teamCount: number
  groupSize?: number
  teamsAdvancePerGroup?: number
  format?: string
  enablePlate?: boolean
  championshipSize?: number
  plateSize?: number
  socialRounds?: number
  courts?: number
}): DrawPreview {
  const teamCount = opts.teamCount
  const groupSize = opts.groupSize ?? 4
  const requestedAdvance = opts.teamsAdvancePerGroup ?? 2
  const format = (opts.format || 'GROUP_KNOCKOUT').toUpperCase()
  const enablePlate = !!opts.enablePlate
  const championshipSize = opts.championshipSize ?? 16
  const plateSize = opts.plateSize ?? 16
  const socialRounds = opts.socialRounds ?? 8
  const courts = Math.max(1, opts.courts ?? 4)

  const empty = (partial: Partial<DrawPreview>): DrawPreview => ({
    ok: false,
    format,
    teamCount,
    groupCount: 0,
    groupSizes: [],
    groupMatches: 0,
    advancePerGroup: 0,
    advanceAdjusted: false,
    requestedAdvance,
    advancing: 0,
    bracketSize: 0,
    byeSlots: 0,
    knockoutRounds: [],
    knockoutMatches: 0,
    plateRounds: [],
    plateMatches: 0,
    enablePlate,
    championshipSize: 0,
    plateSize: 0,
    totalMatches: 0,
    ...partial,
  })

  if (teamCount < 2) {
    return empty({ error: 'Need at least 2 paid entries to generate' })
  }

  if (format === 'ROUND_ROBIN') {
    const groupMatches = (teamCount * (teamCount - 1)) / 2
    return {
      ok: true,
      format,
      teamCount,
      groupCount: 1,
      groupSizes: [teamCount],
      groupMatches,
      advancePerGroup: 0,
      advanceAdjusted: false,
      requestedAdvance: 0,
      advancing: 0,
      bracketSize: 0,
      byeSlots: 0,
      knockoutRounds: [],
      knockoutMatches: 0,
      plateRounds: [],
      plateMatches: 0,
      enablePlate: false,
      championshipSize: 0,
      plateSize: 0,
      totalMatches: groupMatches,
    }
  }

  if (format === 'STRAIGHT_KNOCKOUT') {
    const bracketSize = nextPowerOfTwo(teamCount)
    const byeSlots = bracketSize - teamCount
    const rounds = knockoutRoundNames(bracketSize)
    const knockoutMatches = teamCount - 1
    return {
      ok: true,
      format,
      teamCount,
      groupCount: 0,
      groupSizes: [],
      groupMatches: 0,
      advancePerGroup: 0,
      advanceAdjusted: false,
      requestedAdvance: 0,
      advancing: teamCount,
      bracketSize,
      byeSlots,
      knockoutRounds: rounds,
      knockoutMatches,
      plateRounds: [],
      plateMatches: 0,
      enablePlate: false,
      championshipSize: bracketSize,
      plateSize: 0,
      totalMatches: knockoutMatches,
      note: `Single-elim of ${bracketSize}${byeSlots ? ` · ${byeSlots} bye${byeSlots === 1 ? '' : 's'}` : ''}`,
    }
  }

  if (format === 'AMERICANO' || format === 'MEXICANO') {
    if (teamCount < 4) {
      return empty({ error: 'Americano / Mexicano need at least 4 players' })
    }
    const rounds = Math.max(1, socialRounds)
    const perRound = Math.min(Math.floor(teamCount / 4), courts)
    if (perRound < 1) {
      return empty({ error: 'Need at least 4 players and 1 court' })
    }
    const scheduledRounds = format === 'MEXICANO' ? 1 : rounds
    const total = perRound * scheduledRounds
    return {
      ok: true,
      format,
      teamCount,
      groupCount: 0,
      groupSizes: [],
      groupMatches: total,
      advancePerGroup: 0,
      advanceAdjusted: false,
      requestedAdvance: 0,
      advancing: 0,
      bracketSize: 0,
      byeSlots: 0,
      knockoutRounds: [],
      knockoutMatches: 0,
      plateRounds: [],
      plateMatches: 0,
      enablePlate: false,
      championshipSize: 0,
      plateSize: 0,
      totalMatches: total,
      note:
        format === 'MEXICANO'
          ? `${perRound} match${perRound === 1 ? '' : 'es'} in round 1 · up to ${rounds} rounds`
          : `${perRound} match${perRound === 1 ? '' : 'es'} × ${rounds} rounds`,
    }
  }

  const groupSizes = balancedGroupSizes(teamCount, groupSize)
  const groupMatches = groupSizes.reduce((sum, s) => sum + (s * (s - 1)) / 2, 0)

  if (format === 'GROUP_STAGE') {
    return {
      ok: true,
      format,
      teamCount,
      groupCount: groupSizes.length,
      groupSizes,
      groupMatches,
      advancePerGroup: 0,
      advanceAdjusted: false,
      requestedAdvance: 0,
      advancing: 0,
      bracketSize: 0,
      byeSlots: 0,
      knockoutRounds: [],
      knockoutMatches: 0,
      plateRounds: [],
      plateMatches: 0,
      enablePlate: false,
      championshipSize: 0,
      plateSize: 0,
      totalMatches: groupMatches,
      note: 'Group stage only — no knockout.',
    }
  }

  if (enablePlate && format === 'GROUP_KNOCKOUT') {
    const fit = fitCupAndShield(teamCount, championshipSize, plateSize)
    if (!fit) {
      return empty({
        error: 'Cup + Shield needs at least 4 teams',
        groupCount: groupSizes.length,
        groupSizes,
        groupMatches,
        enablePlate: true,
      })
    }
    const { cup: champ, shield: plate } = fit
    const knockoutRounds = knockoutRoundNames(champ)
    const plateRounds = knockoutRoundNames(plate)
    const knockoutMatches = champ - 1
    const plateMatches = plate - 1 - fit.byes
    return {
      ok: true,
      format,
      teamCount,
      groupCount: groupSizes.length,
      groupSizes,
      groupMatches,
      advancePerGroup: 0,
      advanceAdjusted: false,
      requestedAdvance: 0,
      advancing: champ + plate - fit.byes,
      bracketSize: champ,
      byeSlots: fit.byes,
      knockoutRounds,
      knockoutMatches,
      plateRounds,
      plateMatches,
      enablePlate: true,
      championshipSize: champ,
      plateSize: plate,
      totalMatches: groupMatches + knockoutMatches + plateMatches,
      note: cupShieldNote(fit),
    }
  }

  const minSize = groupSizes.length ? Math.min(...groupSizes) : 0
  const advancePerGroup = Math.min(Math.max(1, requestedAdvance), minSize)
  const advanceAdjusted = advancePerGroup !== requestedAdvance
  const advancing = groupSizes.length * advancePerGroup

  if (advancing < 2) {
    return {
      ok: true,
      format,
      teamCount,
      groupCount: groupSizes.length,
      groupSizes,
      groupMatches,
      advancePerGroup,
      advanceAdjusted,
      requestedAdvance,
      advancing,
      bracketSize: 0,
      byeSlots: 0,
      knockoutRounds: [],
      knockoutMatches: 0,
      plateRounds: [],
      plateMatches: 0,
      enablePlate: false,
      championshipSize: 0,
      plateSize: 0,
      totalMatches: groupMatches,
      note: 'Group stage only - not enough advancers for a knockout.',
    }
  }

  const bracketSize = nextPowerOfTwo(advancing)
  const byeSlots = bracketSize - advancing
  const knockoutRounds = knockoutRoundNames(bracketSize)
  const knockoutMatches = advancing - 1

  return {
    ok: true,
    format,
    teamCount,
    groupCount: groupSizes.length,
    groupSizes,
    groupMatches,
    advancePerGroup,
    advanceAdjusted,
    requestedAdvance,
    advancing,
    bracketSize,
    byeSlots,
    knockoutRounds,
    knockoutMatches,
    plateRounds: [],
    plateMatches: 0,
    enablePlate: false,
    championshipSize: 0,
    plateSize: 0,
    totalMatches: groupMatches + knockoutMatches,
  }
}

/**
 * Build knockout/plate stats from the actual group sizes chosen for the draw.
 * Group matches always follow the real layout; advancement clamps to the smallest group.
 */
export function liveDrawStats(opts: {
  groupSizes: number[]
  teamsAdvancePerGroup?: number
  format?: string
  enablePlate?: boolean
  championshipSize?: number
  plateSize?: number
}): Pick<
  DrawPreview,
  | 'ok'
  | 'error'
  | 'groupCount'
  | 'groupSizes'
  | 'groupMatches'
  | 'advancePerGroup'
  | 'advanceAdjusted'
  | 'requestedAdvance'
  | 'byeSlots'
  | 'knockoutRounds'
  | 'plateRounds'
  | 'enablePlate'
  | 'championshipSize'
  | 'plateSize'
  | 'totalMatches'
  | 'note'
> {
  const format = opts.format || 'GROUP_KNOCKOUT'
  const requestedAdvance = opts.teamsAdvancePerGroup ?? 2
  const enablePlate = !!opts.enablePlate
  const championshipSize = opts.championshipSize ?? 16
  const plateSize = opts.plateSize ?? 16
  const groupSizes = opts.groupSizes.filter((n) => n > 0)
  const teamCount = groupSizes.reduce((sum, n) => sum + n, 0)
  const groupMatches = groupSizes.reduce((sum, s) => sum + (s * (s - 1)) / 2, 0)

  if (teamCount < 2) {
    return {
      ok: false,
      error: 'Need at least 2 paid entries to generate',
      groupCount: 0,
      groupSizes: [],
      groupMatches: 0,
      advancePerGroup: 0,
      advanceAdjusted: false,
      requestedAdvance,
      byeSlots: 0,
      knockoutRounds: [],
      plateRounds: [],
      enablePlate,
      championshipSize: 0,
      plateSize: 0,
      totalMatches: 0,
    }
  }

  if ((format || '').toUpperCase() === 'GROUP_STAGE') {
    return {
      ok: true,
      groupCount: groupSizes.length,
      groupSizes,
      groupMatches,
      advancePerGroup: 0,
      advanceAdjusted: false,
      requestedAdvance: 0,
      byeSlots: 0,
      knockoutRounds: [],
      plateRounds: [],
      enablePlate: false,
      championshipSize: 0,
      plateSize: 0,
      totalMatches: groupMatches,
      note: 'Group stage only — no knockout.',
    }
  }

  if (format === 'ROUND_ROBIN') {
    return {
      ok: true,
      groupCount: 1,
      groupSizes: [teamCount],
      groupMatches: (teamCount * (teamCount - 1)) / 2,
      advancePerGroup: 0,
      advanceAdjusted: false,
      requestedAdvance: 0,
      byeSlots: 0,
      knockoutRounds: [],
      plateRounds: [],
      enablePlate: false,
      championshipSize: 0,
      plateSize: 0,
      totalMatches: (teamCount * (teamCount - 1)) / 2,
    }
  }

  if (enablePlate) {
    const fit = fitCupAndShield(teamCount, championshipSize, plateSize)
    if (!fit) {
      return {
        ok: false,
        error: 'Cup + Shield needs at least 4 teams',
        groupCount: groupSizes.length,
        groupSizes,
        groupMatches,
        advancePerGroup: 0,
        advanceAdjusted: false,
        requestedAdvance: 0,
        byeSlots: 0,
        knockoutRounds: [],
        plateRounds: [],
        enablePlate: true,
        championshipSize: 0,
        plateSize: 0,
        totalMatches: groupMatches,
      }
    }
    const { cup: champ, shield: plate } = fit
    return {
      ok: true,
      groupCount: groupSizes.length,
      groupSizes,
      groupMatches,
      advancePerGroup: 0,
      advanceAdjusted: false,
      requestedAdvance: 0,
      byeSlots: 0,
      knockoutRounds: knockoutRoundNames(champ),
      plateRounds: knockoutRoundNames(plate),
      enablePlate: true,
      championshipSize: champ,
      plateSize: plate,
      totalMatches: groupMatches + (champ - 1) + (plate - 1 - fit.byes),
      note: cupShieldNote(fit),
    }
  }

  const minSize = groupSizes.length ? Math.min(...groupSizes) : 0
  const advancePerGroup = Math.min(Math.max(1, requestedAdvance), minSize || 1)
  const advanceAdjusted = advancePerGroup !== requestedAdvance
  const advancing = groupSizes.length * advancePerGroup

  if (advancing < 2) {
    return {
      ok: true,
      groupCount: groupSizes.length,
      groupSizes,
      groupMatches,
      advancePerGroup,
      advanceAdjusted,
      requestedAdvance,
      byeSlots: 0,
      knockoutRounds: [],
      plateRounds: [],
      enablePlate: false,
      championshipSize: 0,
      plateSize: 0,
      totalMatches: groupMatches,
      note: 'Group stage only - not enough advancers for a knockout.',
    }
  }

  const bracketSize = nextPowerOfTwo(advancing)
  return {
    ok: true,
    groupCount: groupSizes.length,
    groupSizes,
    groupMatches,
    advancePerGroup,
    advanceAdjusted,
    requestedAdvance,
    byeSlots: bracketSize - advancing,
    knockoutRounds: knockoutRoundNames(bracketSize),
    plateRounds: [],
    enablePlate: false,
    championshipSize: 0,
    plateSize: 0,
    totalMatches: groupMatches + (advancing - 1),
  }
}

export function formatGroupSizes(sizes: number[]): string {
  if (sizes.length === 0) return '-'
  const counts = new Map<number, number>()
  for (const s of sizes) counts.set(s, (counts.get(s) || 0) + 1)
  return [...counts.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(([size, n]) => (n === 1 ? `${size}` : `${n}×${size}`))
    .join(' + ')
}

export function knockoutRoundLabel(round: string): string {
  const map: Record<string, string> = {
    FINAL: 'Final',
    SEMI_FINAL: 'Semi-finals',
    QUARTER_FINAL: 'Quarter-finals',
    ROUND_OF_16: 'Round of 16',
    ROUND_OF_32: 'Round of 32',
    ROUND_OF_64: 'Round of 64',
  }
  return map[round] || round.replace(/_/g, ' ').toLowerCase()
}

/** Slots a set of knockouts needs when they share every court (earliest rounds first). */
function bracketSlots(brackets: Array<{ size: number; byes: number }>, courts: number) {
  type Node = { level: number; feeders: number[]; bye: boolean; slot: number }
  const nodes: Node[] = []
  for (const { size, byes } of brackets) {
    if (size < 2) continue
    let prev: number[] = []
    let level = Math.round(Math.log2(size))
    for (let count = size / 2; count >= 1; count /= 2) {
      const row: number[] = []
      for (let i = 0; i < count; i += 1) {
        const first = prev.length === 0
        row.push(nodes.length)
        nodes.push({
          level,
          feeders: first ? [] : [prev[i * 2], prev[i * 2 + 1]],
          bye: first && i < byes,
          slot: first && i < byes ? -1 : Number.POSITIVE_INFINITY,
        })
      }
      prev = row
      level -= 1
    }
  }
  let slot = 0
  while (nodes.some((n) => n.slot === Number.POSITIVE_INFINITY) && slot < 500) {
    nodes
      .filter(
        (n) =>
          n.slot === Number.POSITIVE_INFINITY && n.feeders.every((f) => nodes[f].slot < slot),
      )
      .sort((a, b) => b.level - a.level)
      .slice(0, courts)
      .forEach((n) => {
        n.slot = slot
      })
    slot += 1
  }
  return slot
}

/** Back-to-back match slots the whole draw needs. Null when it can't be drawn. */
export function estimateSlots(
  opts: Parameters<typeof previewDraw>[0] & { courts: number },
): number | null {
  const p = previewDraw(opts)
  if (!p.ok) return null
  const courts = Math.max(1, opts.courts)
  if (isSocial(p.format)) return Math.max(1, opts.socialRounds ?? 8)
  let slots = 0
  if (p.groupMatches > 0) {
    const longestGroup = Math.max(...p.groupSizes.map((n) => (n % 2 ? n : n - 1)))
    const usable = Math.min(
      courts,
      p.groupSizes.reduce((sum, n) => sum + Math.floor(n / 2), 0),
    )
    slots += Math.max(longestGroup, Math.ceil(p.groupMatches / usable))
  }
  if (p.enablePlate) {
    slots += bracketSlots(
      [
        { size: p.championshipSize, byes: 0 },
        { size: p.plateSize, byes: p.byeSlots },
      ],
      courts,
    )
  } else if (p.bracketSize > 1) {
    slots += bracketSlots([{ size: p.bracketSize, byes: p.byeSlots }], courts)
  }
  return slots
}

function isSocial(format: string) {
  return format === 'AMERICANO' || format === 'MEXICANO'
}

/** Rough day length, e.g. "10:00 to about 14:20 (4 h 20 min)". */
export function estimateDay(
  slots: number | null,
  matchMinutes: number,
  startTime?: string | null,
  lunchMinutes = 0,
): string | null {
  if (!slots || matchMinutes < 1) return null
  const mins = slots * matchMinutes + Math.max(0, lunchMinutes)
  const h = Math.floor(mins / 60)
  const m = mins % 60
  const length = [h ? `${h} h` : '', m ? `${m} min` : ''].filter(Boolean).join(' ')
  const start = /^(\d{1,2}):(\d{2})/.exec(startTime || '')
  if (!start) return `About ${length}`
  const end = Number(start[1]) * 60 + Number(start[2]) + mins
  if (end >= 24 * 60) return `About ${length} – runs past midnight`
  const clock = (t: number) =>
    `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`
  return `${clock(end - mins)} to about ${clock(end)} (${length})`
}
