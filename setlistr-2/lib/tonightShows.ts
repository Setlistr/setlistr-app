// "Tonight's show, one tap" (docs/tonight-show-one-tap-plan.md): which
// still-scheduled shows the Dashboard's Tonight row and the gold capture
// button offer to start, and how each is labelled. Pure, for unit tests
// (scripts/test-tonight-shows.ts).
//
// Input: /api/shows/schedule's list for one artist, which returns status
// 'scheduled' only (cancelled, completed, live and imported past listings
// are never included) through row-level security (revoked access returns
// nothing).
//
// Eligibility is a discoverability rule, not evidence that a show is
// happening. Every date comes from the show's own stored evidence in its
// own time zone (scheduled_at + timezone, or local_date). A missing or
// invalid time zone is never inferred from the phone: such a show is left
// out here and stays on Schedule.
import { compareScheduled, utcToZonedParts, zonedToday } from './scheduleTime'

export const LOOK_BACK_MS = 6 * 60 * 60 * 1000    // the Dashboard's existing live window (LIVE_WINDOW_MIN = 360)
export const LOOK_AHEAD_MS = 12 * 60 * 60 * 1000  // a set just after local midnight

export type TonightShowInput = { scheduled_at: string | null; timezone: string | null; local_date?: string | null }
export type TonightItem<T> = {
  show: T
  kind: 'startable' | 'needs_time'
  // "Today", "Tomorrow", or the show's actual local date ("Wed, Oct 28")
  dayText: string
  // "8:00 PM", plus the venue's zone ("8:00 PM EDT") whenever it could be
  // misread: the zone differs from the device's, or the day isn't today.
  timeText: string | null
}

export function isValidZone(zone: string | null | undefined): zone is string {
  if (!zone) return false
  try { new Intl.DateTimeFormat('en-US', { timeZone: zone }); return true } catch { return false }
}

function addDays(dateStr: string, n: number): string {
  const [y, m, d] = dateStr.split('-').map(Number)
  const t = new Date(Date.UTC(y, m - 1, d + n))
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}-${String(t.getUTCDate()).padStart(2, '0')}`
}

// "Wed, Oct 28", with the year only when it isn't the current one.
export function localDateText(dateStr: string, todayStr: string): string {
  const [y, m, d] = dateStr.split('-').map(Number)
  const date = new Date(Date.UTC(y, m - 1, d))
  return date.toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric', ...(String(y) !== todayStr.slice(0, 4) ? { year: 'numeric' } : {}) })
}

export function clockText(timeStr: string): string {
  const [h, m] = timeStr.split(':').map(Number)
  return `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'}`
}

function zoneAbbr(instant: Date, zone: string): string {
  try { return new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'short' }).formatToParts(instant).find(p => p.type === 'timeZoneName')?.value || '' } catch { return '' }
}
function offsetLabel(instant: Date, zone: string): string {
  try { return new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'longOffset' }).formatToParts(instant).find(p => p.type === 'timeZoneName')?.value || '' } catch { return '' }
}

// ── Starting a booking as tonight's performance ─────────────────────────
// The one rule for every Start on a booking: the Tonight row (below),
// Schedule, the manager views and the start route
// (app/api/shows/schedule/[id]/start). A booking starts as tonight's show
// only inside its start window, judged on the venue's own clock: its
// venue-local date is today, or its start time passed within LOOK_BACK_MS
// (a set running past midnight) or is within LOOK_AHEAD_MS (a set just after
// midnight). Outside the window, starting it would record tonight's set
// under another date. Recording a show that already happened is a different
// action (upload a recording, or enter the setlist from New show).
//
// Exact boundaries: the clauses are ORed, so the window is one continuous
// span from the EARLIER of (venue-local midnight starting the booking's
// date, start − 12 h) to the LATER of (venue-local midnight ending that
// date, start + 6 h), both ends inclusive. The 12 h / 6 h limits only
// extend the day; they are not caps. A 9:00 PM booking opens at 12:00 AM
// that day (21 h early) and closes at 3:00 AM; a 12:30 AM booking opens at
// 12:30 PM the day before and closes at the end of its own day (23.5 h
// after). The most a booking can open before or close after its start is
// just under 24 h, or 25 h across a fall-back DST change. The performance
// is always dated the booking's venue-local date.
function inStartWindow(startMs: number, venueDate: string, venueToday: string, now: Date): boolean {
  const since = now.getTime() - startMs
  return venueDate === venueToday || (since >= 0 && since <= LOOK_BACK_MS) || (since < 0 && -since <= LOOK_AHEAD_MS)
}

export type StartEligibility =
  | { ok: true }
  | { ok: false; reason: 'overdue' | 'not_yet' | 'needs_time' | 'invalid_zone'; venueDate: string | null; venueToday: string | null }

export function startEligibility(s: TonightShowInput, now: Date): StartEligibility {
  if (!isValidZone(s.timezone)) return { ok: false, reason: 'invalid_zone', venueDate: null, venueToday: null }
  const venueToday = zonedToday(now, s.timezone)
  const t = s.scheduled_at ? Date.parse(s.scheduled_at) : NaN
  if (Number.isNaN(t)) {
    const d = s.local_date || null
    return { ok: false, reason: d && d < venueToday ? 'overdue' : 'needs_time', venueDate: d, venueToday }
  }
  const venueDate = utcToZonedParts(new Date(t), s.timezone).dateStr
  if (inStartWindow(t, venueDate, venueToday, now)) return { ok: true }
  return { ok: false, reason: t < now.getTime() ? 'overdue' : 'not_yet', venueDate, venueToday }
}

// Why a booking can't be started now, and the existing routes instead.
export function startRefusalText(e: Exclude<StartEligibility, { ok: true }>): string {
  const d = e.venueDate && e.venueToday ? localDateText(e.venueDate, e.venueToday) : null
  if (e.reason === 'overdue') return `This booking was for ${d || 'an earlier date'}, so it can’t be started as tonight’s show: tonight’s set would be recorded under that date. To capture tonight, start tonight’s booking or a new show. To record what was played on ${d || 'that date'}, upload a recording or add the setlist from New show.`
  if (e.reason === 'not_yet') return `This booking is for ${d || 'a later date'}. It can be started on the day of the show. To capture tonight, start tonight’s booking or a new show.`
  if (e.reason === 'invalid_zone') return 'This booking’s time zone isn’t recognised, so its date can’t be checked. Edit the show and choose the venue’s time zone.'
  return 'Add a start time before starting capture: choose Edit show in the show’s menu.'
}

// deviceZone: the viewer's IANA zone, used only to decide whether to SHOW
// the venue's zone — never to decide a show's date.
export function tonightShows<T extends TonightShowInput>(shows: T[], now: Date, deviceZone: string | null): TonightItem<T>[] {
  const out: TonightItem<T>[] = []
  const valid = shows.filter(s => isValidZone(s.timezone)) as (T & { timezone: string })[]
  for (const s of [...valid].sort((a, b) => compareScheduled(a, b))) {
    const today = zonedToday(now, s.timezone)
    const tomorrow = addDays(today, 1)
    if (s.scheduled_at) {
      const t = Date.parse(s.scheduled_at)
      if (Number.isNaN(t)) continue
      const { dateStr, timeStr } = utcToZonedParts(new Date(t), s.timezone)
      if (!inStartWindow(t, dateStr, today, now)) continue
      const dayText = dateStr === today ? 'Today' : dateStr === tomorrow ? 'Tomorrow' : localDateText(dateStr, today)
      const instant = new Date(t)
      const zoneDiffers = !deviceZone || !isValidZone(deviceZone) || offsetLabel(instant, s.timezone) !== offsetLabel(instant, deviceZone)
      const abbr = zoneAbbr(instant, s.timezone)
      const timeText = `${clockText(timeStr)}${abbr && (zoneDiffers || dayText !== 'Today') ? ` ${abbr}` : ''}`
      out.push({ show: s, kind: 'startable', dayText, timeText })
    } else if (s.local_date && s.local_date === today) {
      out.push({ show: s, kind: 'needs_time', dayText: 'Today', timeText: null })
    }
  }
  return out
}

// The local date/time text the existing start confirmation uses:
// "Wed, Oct 28 (today), 8:00 PM CDT".
export function confirmWhenText(scheduledAtIso: string, zone: string, now: Date = new Date()): string {
  const { dateStr, timeStr } = utcToZonedParts(new Date(scheduledAtIso), zone)
  const today = zonedToday(now, zone)
  const rel = dateStr === today ? 'today' : dateStr === addDays(today, 1) ? 'tomorrow' : dateStr === addDays(today, -1) ? 'yesterday' : ''
  return `${localDateText(dateStr, today)}${rel ? ` (${rel})` : ''}, ${clockText(timeStr)} ${zoneAbbr(new Date(scheduledAtIso), zone)}`.trim()
}
