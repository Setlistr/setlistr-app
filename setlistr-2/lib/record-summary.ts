// The dashboard's record figures — the hero count, the next-milestone
// ticks, "N of M shows" marked submitted, and "Last show" — derived from
// ONE set of shows: isCapturedShow() (lib/performance-status.ts), the same
// definition history's "Your Record" list, the Filing Queue and Manager
// Overview use. Before this, the milestone counted its own looser set
// (anything not imported/draft/live, placeholder venues included), so the
// ticks could run a show or two ahead of the hero number beside them, and
// "last show" came from the most recently CREATED row rather than the most
// recent show date.

import { isCapturedShow, isSubmitted, type PerformanceLifecycleFields } from './performance-status'

export type RecordShow = PerformanceLifecycleFields & {
  id: string
  venue_name?: string | null
  performance_date?: string | null
  started_at?: string | null
  created_at?: string | null
}

export const MILESTONE_STEP = 25
// The record's milestones: shows 5 and 10, then every MILESTONE_STEP (25, 50,
// 75…). The same list for Home's Next milestone row, the post-save
// celebration and the milestone a show holds.
export const EARLY_MILESTONES = [5, 10]
export function isMilestone(n: number): boolean {
  return n > 0 && (EARLY_MILESTONES.includes(n) || n % MILESTONE_STEP === 0)
}

export type RecordSummary = {
  count: number
  submitted: number
  milestone: { first: number; next: number; toGo: number }
  lastShow: { id: string; venueName: string | null; date: Date } | null
}

// The day a show happened. performance_date is the show's own date (an
// upload can be filed days after the gig); started_at is when live capture
// began; created_at is only a last resort. Date-only values and UTC-midnight
// timestamps are read as that calendar day in local time, so a show dated
// the 12th never displays as the 11th west of UTC.
export function showDate(p: Pick<RecordShow, 'performance_date' | 'started_at' | 'created_at'>): Date | null {
  const raw = p.performance_date || p.started_at || p.created_at
  if (!raw) return null
  const datePart = raw.split('T')[0].split(' ')[0]
  const isDateOnly = datePart === raw || /T00:00:00(\.0+)?(Z|\+00:?00)?$/.test(raw)
  if (isDateOnly) {
    const [y, m, d] = datePart.split('-').map(Number)
    if (y && m && d) return new Date(y, m - 1, d)
  }
  const t = new Date(raw)
  return isNaN(t.getTime()) ? null : t
}

// The block the current count sits in, from the show after the previous
// milestone to the next one (1..5, 6..10, 11..25, 26..50, …), filled through
// `count`. Reaching a milestone exactly starts the next block (5 → 6..10,
// 200 → 201..225).
export function milestoneFor(count: number): RecordSummary['milestone'] {
  const c = Math.max(0, count)
  const next = EARLY_MILESTONES.find(m => m > c) ?? (Math.floor(c / MILESTONE_STEP) + 1) * MILESTONE_STEP
  // The milestone before it: 0, 5, 10, then the previous multiple of 25.
  const previous = next > MILESTONE_STEP ? next - MILESTONE_STEP : [0, ...EARLY_MILESTONES].filter(m => m < next).pop()!
  return { first: previous + 1, next, toGo: next - count }
}

export function summarizeRecord(perfs: RecordShow[]): RecordSummary {
  const shows = perfs.filter(isCapturedShow)
  let lastShow: RecordSummary['lastShow'] = null
  for (const p of shows) {
    const d = showDate(p)
    if (d && (!lastShow || d.getTime() > lastShow.date.getTime())) lastShow = { id: p.id, venueName: p.venue_name ?? null, date: d }
  }
  return {
    count: shows.length,
    submitted: shows.filter(isSubmitted).length,
    milestone: milestoneFor(shows.length),
    lastShow,
  }
}

// A show's place on the record: its 1-based position among the shows the
// record counts (isCapturedShow, as the dashboard counts), in show-date order.
// Shows on the same day are ordered by start time, then creation, then id, so
// the order is stable. Saving never changes it. A show dated earlier that is
// added later moves every later show up one, so a position — and the
// milestone it holds — can pass to another show.
export function recordPositionOf(perfs: RecordShow[], id: string): number | null {
  const shows = perfs.filter(isCapturedShow)
  if (!shows.some(p => p.id === id)) return null
  const LAST = 8.64e15
  const day = (p: RecordShow) => { const d = showDate(p); return d ? new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() : LAST }
  const at = (v?: string | null) => { const t = v ? new Date(v).getTime() : NaN; return isNaN(t) ? LAST : t }
  const ordered = [...shows].sort((a, b) => day(a) - day(b) || at(a.started_at) - at(b.started_at) || at(a.created_at) - at(b.created_at) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  return ordered.findIndex(p => p.id === id) + 1
}

// The milestone a show holds, if any: its position when that is a milestone
// (5, 10, 25, 50, 75…). Earned by the show, not by a save.
export function milestoneHeldBy(perfs: RecordShow[], id: string): number | null {
  const position = recordPositionOf(perfs, id)
  return position && isMilestone(position) ? position : null
}

// "Today", "Yesterday", "9 days ago" — calendar days, not 24-hour periods —
// then a plain date once it's more than ~2 months back.
export function lastShowLabel(date: Date, now: Date = new Date()): string {
  const a = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
  const b = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const days = Math.round((b - a) / 86400000)
  if (days <= 0) return 'Today'
  if (days === 1) return 'Yesterday'
  if (days < 60) return `${days} days ago`
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}
