'use client'
import { useState, useEffect, useCallback, useRef } from 'react'
import { useRouter } from 'next/navigation'
import { MapPin, Calendar, X, Pencil, Play, RefreshCw, AlertCircle, MoreVertical, ChevronRight } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { zonedLocalTimeToUtc, utcToZonedParts, pickNextScheduled, relativeDayLabel, zonedToday, compareScheduled } from '@/lib/scheduleTime'
import { getTimezoneOptions, labelForZone } from '@/lib/timezoneLabels'
import tzLookup from 'tz-lookup'
import { confirmWhenText, startEligibility, startRefusalText } from '@/lib/tonightShows'
import { logProductEvent, type ScheduledStartEntry, type ScheduledStartOutcome } from '@/lib/telemetry'
import { previewWritesLocked } from '@/lib/previewWrites'

const C = {
  bg: 'var(--sl-bg)', card: 'var(--sl-surface)', card2: 'var(--sl-surface-2)', border: 'color-mix(in srgb, var(--sl-text) 8%, transparent)', borderGold: 'color-mix(in srgb, var(--sl-accent) 30%, transparent)',
  text: 'var(--sl-text)', secondary: 'var(--sl-text-2)', muted: 'var(--sl-text-3)',
  gold: 'var(--sl-accent)', goldDim: 'color-mix(in srgb, var(--sl-accent) 10%, transparent)', green: 'var(--sl-ok)', red: 'var(--sl-danger)', redDim: 'color-mix(in srgb, var(--sl-danger) 8%, transparent)',
}

export type ScheduledShow = {
  // scheduled_at is null for a date-only booking from a spreadsheet import
  // (local_date, no start time yet); midnight is never assumed.
  id: string; name: string | null; show_type: string; scheduled_at: string | null; timezone: string
  status: string; created_by: string; updated_at: string; venue_id: string | null
  scheduled_by: string | null; scheduled_by_name: string | null
  venues: { name: string; city: string | null; country: string | null } | null
  local_date?: string | null; local_time?: string | null
  import_batch_id?: string | null; source_row?: number | null; show_import_batches?: { file_name: string } | null
}

// A show's own date and start time ("Time not set" for a date-only booking).
export function showWhen(show: ScheduledShow): { day: string; time: string | null } {
  if (!show.scheduled_at) return { day: dayLabel(show.local_date || '', show.timezone), time: null }
  const { dateStr, timeStr } = utcToZonedParts(new Date(show.scheduled_at), show.timezone)
  return { day: dayLabel(dateStr, show.timezone), time: `${timeLabel(timeStr)} ${zoneAbbreviation(show.scheduled_at, show.timezone)}`.trim() }
}
export const NEEDS_TIME_TO_START = 'Add a start time before starting capture: choose Edit show in the show’s menu.'
type Venue = { id: string; name: string; city: string | null; country: string | null; latitude?: number | null; longitude?: number | null }

// dateStr is venue-local, so "today" is judged on the venue's own clock
// (not the viewer's device), and a date outside this year shows its year.
export function dayLabel(dateStr: string, zone: string): string {
  return relativeDayLabel(dateStr, zonedToday(new Date(), zone))
}

export function timeLabel(timeStr: string): string {
  const [h, m] = timeStr.split(':').map(Number)
  const period = h >= 12 ? 'PM' : 'AM'
  const h12 = h % 12 === 0 ? 12 : h % 12
  return `${h12}:${String(m).padStart(2, '0')} ${period}`
}

// The real abbreviation for THIS show's specific date/zone (e.g. "MDT" vs
// "MST") — computed from the actual UTC instant, not the zone's current
// offset "right now", so a show scheduled across a DST boundary still
// shows the correct one.
export function zoneAbbreviation(utcIso: string, zone: string): string {
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'short' }).formatToParts(new Date(utcIso))
    return parts.find(p => p.type === 'timeZoneName')?.value || ''
  } catch { return '' }
}

// Compact, info-only row for the dashboard's "Coming up" — the next
// upcoming scheduled show (if any) plus a link to the full /app/schedule
// experience. No add/edit/cancel/start actions here at all, so there is
// exactly one place those live. "Next" skips shows whose venue-local date
// has passed but which are still marked scheduled (never started or
// cancelled) — the API returns those too, oldest first — and says how many
// there are rather than presenting one as upcoming. Colours are --sl-*
// tokens (app/globals.css).
// skipIds: bookings already featured above (the Dashboard's Tonight row), so
// the same booking is never repeated here; the next distinct one is shown.
export function NextShowSummary({ artistId, skipIds = [] }: { artistId: string; skipIds?: string[] }) {
  const skipKey = skipIds.join(',')
  const [state, setState] = useState<{ status: 'loading' | 'ready' | 'error'; next: ScheduledShow | null; pastCount: number }>({ status: 'loading', next: null, pastCount: 0 })

  useEffect(() => {
    let cancelled = false
    setState({ status: 'loading', next: null, pastCount: 0 })
    fetch(`/api/shows/schedule?artist_id=${artistId}`)
      .then(res => { if (!res.ok) throw new Error(String(res.status)); return res.json() })
      .then(data => {
        const skip = new Set(skipKey ? skipKey.split(',') : [])
        if (!cancelled) setState({ status: 'ready', ...pickNextScheduled<ScheduledShow>((data.shows || []).filter((s: ScheduledShow) => !skip.has(s.id))) })
      })
      .catch(() => { if (!cancelled) setState({ status: 'error', next: null, pastCount: 0 }) })
    return () => { cancelled = true }
  }, [artistId, skipKey])

  const row: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 12, minHeight: 56, padding: '12px 0', borderBottom: '1px solid var(--sl-line)', textDecoration: 'none', color: 'var(--sl-text)' }

  if (state.status === 'loading') {
    return <div aria-hidden="true" style={{ ...row, borderTop: '1px solid var(--sl-line)' }}><div style={{ flex: 1, height: 18, borderRadius: 8, background: 'var(--sl-skeleton)' }} /></div>
  }

  const { next, pastCount } = state
  let title: React.ReactNode, detail: React.ReactNode
  if (state.status === 'error') {
    title = 'Schedule didn\u2019t load'
    detail = 'Open Schedule to see upcoming shows'
  } else if (next) {
    const w = showWhen(next)
    title = next.venues?.name || 'Venue TBD'
    detail = <>{w.day} · {w.time || 'Time not set'}{next.venues?.city ? ` · ${next.venues.city}` : ''}</>
  } else {
    title = 'Nothing scheduled'
    detail = 'Plan the next show in Schedule'
  }

  return (
    <div style={{ borderTop: '1px solid var(--sl-line)' }}>
      <a href="/app/schedule" style={row}>
        <span style={{ flex: 1, minWidth: 0 }}>
          {next && <span style={{ display: 'block', fontSize: 12, fontWeight: 700, color: 'var(--sl-gold-text)', marginBottom: 1 }}>Next show</span>}
          <span style={{ display: 'block', fontSize: 16, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{title}</span>
          <span style={{ display: 'block', fontSize: 13, color: 'var(--sl-text-3)', marginTop: 1 }}>{detail}</span>
          {pastCount > 0 && (
            <span style={{ display: 'block', fontSize: 13, color: 'var(--sl-text-3)', marginTop: 4 }}>
              {pastCount} past {pastCount === 1 ? 'show is' : 'shows are'} still marked scheduled in Schedule
            </span>
          )}
        </span>
        <ChevronRight size={18} aria-hidden="true" style={{ color: 'var(--sl-text-3)', flexShrink: 0 }} />
      </a>
    </div>
  )
}

// Start and Cancel for a scheduled show, shared by Schedule (UpcomingShows,
// ScheduleTimeline), the Dashboard's Tonight row and the gold capture
// button's first screen (components/scheduling/TonightShows.tsx). One
// confirmation, one route, one set of messages.
//
// entry/artistId (optional): record which entry started a booked show and
// the outcome as a scheduled_start product event (existing telemetry;
// best-effort, never awaited, never blocks Start; skipped on Preview).
// onRefused (optional): called when the server refuses a start (someone
// else started it, it was cancelled, access ended…) so the caller can
// refresh. The message stays in startError until the next attempt.
export function useShowActions({ artistName, onBeforeStart, onChanged, entry, artistId, onRefused }: {
  artistName?: string | null; onBeforeStart?: () => void; onChanged: () => void
  entry?: ScheduledStartEntry; artistId?: string | null; onRefused?: () => void
}) {
  const router = useRouter()
  const [starting, setStarting] = useState<string | null>(null)
  const [startError, setStartError] = useState('')
  const load = onChanged

  async function handleCancel(show: ScheduledShow) {
    if (!confirm('Cancel this scheduled show? It will be removed from the upcoming list.')) return
    const res = await fetch(`/api/shows/schedule/${show.id}/cancel`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ expected_updated_at: show.updated_at }),
    })
    if (res.ok) load()
    else { const j = await res.json().catch(() => ({})); alert(j.error || 'Could not cancel — reload and try again.') }
  }

  function track(outcome: ScheduledStartOutcome, show: ScheduledShow, performanceId: string | null) {
    if (!entry || !artistId) return
    if (typeof window !== 'undefined' && previewWritesLocked(window.location.host)) return
    void (async () => {
      try {
        const supabase = createClient()
        const { data: { user } } = await supabase.auth.getUser()
        await logProductEvent(supabase, {
          event_name: 'scheduled_start', user_id: artistId, performance_id: performanceId, show_id: show.id,
          actor_type: user && user.id === artistId ? 'owner' : 'delegate', action_type: `${entry}.${outcome}`,
          occurred_at: new Date().toISOString(),
        })
      } catch { /* telemetry never affects Start */ }
    })()
  }

  function confirmAndStart(show: ScheduledShow) {
    // A date-only booking has no start time to start against yet.
    if (!show.scheduled_at) { setStartError(NEEDS_TIME_TO_START); return }
    // Outside its start window a booking is never started as tonight's show
    // (lib/tonightShows startEligibility; the start route checks it too).
    const window = startEligibility(show, new Date())
    if (!window.ok) { setStartError(startRefusalText(window)); return }
    const who = artistName ? `${artistName} — ` : ''
    const venue = show.venues?.name || 'this venue'
    // The show's own local date and time, with its zone:
    // "Wed, Oct 28 (today), 8:00 PM CDT".
    const when = confirmWhenText(show.scheduled_at, show.timezone)
    // Only ever call it "early" when it actually is — a show whose
    // scheduled time has already arrived or passed is just being started,
    // not started ahead of schedule.
    const isFuture = new Date(show.scheduled_at).getTime() > Date.now()
    const note = isFuture ? 'This starts the show early, ahead of its scheduled time.' : 'This starts the show now.'
    // Cancelling the confirmation does nothing at all: no request, no record.
    const ok = confirm(`Start capture now for ${who}${venue}, scheduled for ${when}?\n\n${note}`)
    if (ok) handleStart(show)
  }

  async function handleStart(show: ScheduledShow) {
    setStarting(show.id); setStartError('')
    try {
      const res = await fetch(`/api/shows/schedule/${show.id}/start`, { method: 'POST' })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) {
        setStartError(json.error || 'Could not start this show.'); setStarting(null)
        // A refusal (4xx) means the show changed or access did: refresh so
        // nothing stale stays startable. Server errors keep the list as is.
        if (res.status >= 400 && res.status < 500) { track('refused', show, null); onRefused?.() } else track('failed', show, null)
        return
      }
      track(json.already_started ? 'rejoined' : 'started', show, json.performance_id || null)
      onBeforeStart?.()
      router.push(`/app/live/${json.performance_id}?autostart=1`)
    } catch {
      setStartError('Network error — try again.'); setStarting(null)
      track('failed', show, null)
    }
  }

  return { starting, startError, confirmAndStart, handleCancel }
}

export function UpcomingShows({ artistId, artistName, canManage, onBeforeStart }: { artistId: string; artistName?: string | null; canManage: boolean; onBeforeStart?: () => void }) {
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const [shows, setShows] = useState<ScheduledShow[]>([])
  const [formOpen, setFormOpen] = useState(false)
  const [editing, setEditing] = useState<ScheduledShow | null>(null)

  const load = useCallback(async () => {
    setLoading(true); setError(false)
    try {
      const res = await fetch(`/api/shows/schedule?artist_id=${artistId}`)
      if (!res.ok) throw new Error('failed')
      const data = await res.json()
      setShows((data.shows || []).slice().sort(compareScheduled))
    } catch { setError(true) } finally { setLoading(false) }
  }, [artistId])

  useEffect(() => { load() }, [load])
  const { starting, startError, confirmAndStart, handleCancel } = useShowActions({ artistName, onBeforeStart, onChanged: load })
  const now = new Date()
  const nextId = pickNextScheduled(shows, now).next?.id ?? null

  if (loading) {
    return (
      <div style={{ marginBottom: 20 }}>
        <div className="sched-skeleton" style={{ width: 140, height: 14, borderRadius: 4, marginBottom: 10 }} />
        <div className="sched-skeleton" style={{ width: '100%', height: 64, borderRadius: 14 }} />
        <style>{`@keyframes schedShimmer { 0% { background-position: -200px 0 } 100% { background-position: 200px 0 } } .sched-skeleton { background: linear-gradient(90deg, color-mix(in srgb, var(--sl-text) 4%, transparent) 25%, color-mix(in srgb, var(--sl-text) 8%, transparent) 37%, color-mix(in srgb, var(--sl-text) 4%, transparent) 63%); background-size: 400px 100%; animation: schedShimmer 1.4s ease infinite; } @media (prefers-reduced-motion: reduce) { .sched-skeleton { animation: none; opacity: 0.5; } }`}</style>
      </div>
    )
  }

  if (error) {
    return (
      <div style={{ marginBottom: 20, padding: '14px 16px', background: C.card, border: `1px solid ${C.border}`, borderRadius: 14, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <span style={{ fontSize: 13, color: C.secondary }}>Couldn't load upcoming shows.</span>
        <button onClick={load} style={{ display: 'flex', alignItems: 'center', gap: 6, background: 'none', border: 'none', color: C.gold, fontSize: 12, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' }}>
          <RefreshCw size={12} /> Retry
        </button>
      </div>
    )
  }

  return (
    <div style={{ marginBottom: 24 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
        <p style={{ fontSize: 13, fontWeight: 700, letterSpacing: '0.05em', textTransform: 'uppercase', color: C.muted, margin: 0 }}>Upcoming</p>
        {canManage && (
          <button onClick={() => { setEditing(null); setFormOpen(true) }} style={{ fontSize: 12, fontWeight: 700, color: C.gold, background: 'none', border: 'none', cursor: 'pointer', fontFamily: 'inherit' }}>
            + Add a show
          </button>
        )}
      </div>

      {startError && (
        <div style={{ marginBottom: 10, padding: '10px 14px', background: C.redDim, border: `1px solid color-mix(in srgb, var(--sl-danger) 25%, transparent)`, borderRadius: 10, display: 'flex', alignItems: 'center', gap: 8 }}>
          <AlertCircle size={14} style={{ color: C.red, flexShrink: 0 }} />
          <span style={{ fontSize: 12, color: C.red }}>{startError}</span>
        </div>
      )}

      {shows.length === 0 ? (
        <div style={{ background: C.card, border: `1px solid ${C.border}`, borderRadius: 14, padding: '20px', textAlign: 'center' as const }}>
          <p style={{ fontSize: 13, color: C.muted, margin: 0 }}>No shows scheduled yet.</p>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {shows.map(show => {
            const w = showWhen(show)
            // "Next" is the next upcoming booking, never one whose date has
            // passed (the list includes those, oldest first). Start is offered
            // only inside a booking's start window — the Tonight row's rule.
            const isNext = show.id === nextId
            const window = startEligibility(show, now)
            const scheduledByOther = show.scheduled_by && show.scheduled_by !== show.created_by
            return (
              <div key={show.id} className="sched-card" style={{
                background: isNext ? `linear-gradient(165deg, ${C.card2}, ${C.card})` : C.card,
                border: `1px solid ${isNext ? C.borderGold : C.border}`, borderRadius: 16,
                padding: isNext ? '20px 20px' : '14px 16px',
              }}>
                <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginBottom: 4 }}>
                      <span style={{ fontSize: isNext ? 13 : 12, fontWeight: 800, color: C.gold, letterSpacing: '0.02em' }}>{w.day}</span>
                      <span style={{ fontSize: isNext ? 13 : 12, color: C.secondary, fontFamily: '"DM Mono", monospace' }}>
                        {w.time || 'Time not set'}
                      </span>
                    </div>
                    <p style={{ fontSize: isNext ? 18 : 15, fontWeight: 800, color: C.text, margin: '0 0 2px', letterSpacing: '-0.01em', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {show.venues?.name || 'Venue TBD'}
                    </p>
                    {show.venues?.city && (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 4, color: C.secondary, fontSize: 12 }}>
                        <MapPin size={11} style={{ color: C.muted }} /> {show.venues.city}{show.venues.country ? `, ${show.venues.country}` : ''}
                      </div>
                    )}
                    {scheduledByOther && (
                      <p style={{ fontSize: 11, color: C.muted, margin: '6px 0 0', fontStyle: 'italic' as const }}>
                        Added by {show.scheduled_by_name || 'a teammate'}
                      </p>
                    )}
                    {!window.ok && window.reason === 'overdue' && (
                      <p style={{ fontSize: 12, color: C.secondary, margin: '6px 0 0', lineHeight: 1.45 }}>
                        <strong style={{ color: C.text, fontWeight: 600 }}>Date passed · no capture linked.</strong> It can’t be started as tonight’s show.
                        {canManage && <> To record this date, upload a recording or add the setlist from <a href="/app/show/new" style={{ color: C.gold, fontWeight: 700 }}>New show</a>, or cancel the booking.</>}
                      </p>
                    )}
                    {isNext && canManage && show.scheduled_at && !window.ok && window.reason === 'not_yet' && (
                      <p style={{ fontSize: 12, color: C.muted, margin: '6px 0 0' }}>Start opens on the day of the show.</p>
                    )}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                    {window.ok && canManage && show.scheduled_at && (() => {
                      const isFuture = new Date(show.scheduled_at).getTime() > Date.now()
                      return (
                        <button onClick={() => confirmAndStart(show)} disabled={starting === show.id} style={{
                          padding: '7px 11px', display: 'flex', alignItems: 'center', gap: 5,
                          background: 'transparent', border: `1px solid ${C.borderGold}`, borderRadius: 8, color: C.gold, fontSize: 11, fontWeight: 700,
                          cursor: starting === show.id ? 'default' : 'pointer', fontFamily: 'inherit', opacity: starting === show.id ? 0.7 : 1, whiteSpace: 'nowrap' as const,
                        }}>
                          <Play size={11} /> {starting === show.id ? 'Starting…' : isFuture ? 'Start early' : 'Start Capture'}
                        </button>
                      )
                    })()}
                    {canManage && <ShowActionsMenu show={show} onEdit={() => { setEditing(show); setFormOpen(true) }} onCancel={() => handleCancel(show)} />}
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      )}

      {formOpen && (
        <ScheduleForm
          artistId={artistId}
          existing={editing}
          onClose={() => setFormOpen(false)}
          onSaved={() => { setFormOpen(false); load() }}
        />
      )}

      <style>{`
        .sched-card { transition: border-color 0.15s ease; }
        @media (prefers-reduced-motion: reduce) { .sched-card { transition: none !important; } }
      `}</style>
    </div>
  )
}

export function ScheduleForm({ artistId, existing, onClose, onSaved }: {
  artistId: string; existing: ScheduledShow | null; onClose: () => void; onSaved: () => void
}) {
  const deviceTz = Intl.DateTimeFormat().resolvedOptions().timeZone
  const [venueQuery, setVenueQuery] = useState(existing?.venues?.name || '')
  const [venueId, setVenueId] = useState<string | null>(existing?.venue_id || null)
  const [venueCity, setVenueCity] = useState(existing?.venues?.city || '')
  const [venueCountry, setVenueCountry] = useState(existing?.venues?.country || '')
  const [venueResults, setVenueResults] = useState<Venue[]>([])
  const [showDropdown, setShowDropdown] = useState(false)
  const [localDate, setLocalDate] = useState(() => {
    if (!existing) return ''
    if (!existing.scheduled_at) return existing.local_date || ''      // date-only booking
    return utcToZonedParts(new Date(existing.scheduled_at), existing.timezone).dateStr
  })
  const [localTime, setLocalTime] = useState(() => {
    if (!existing) return ''
    if (!existing.scheduled_at) return ''                             // asked for here
    return utcToZonedParts(new Date(existing.scheduled_at), existing.timezone).timeStr
  })
  const localDateTime = localDate && localTime ? `${localDate}T${localTime}` : ''
  const [timezone, setTimezone] = useState(existing?.timezone || deviceTz)
  // Set only when a real coordinate-derived suggestion was just applied —
  // shown as a dismissible "detected from venue location" note, never a
  // silent override. Cleared the moment the picker is touched directly.
  const [tzSuggested, setTzSuggested] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [ambiguousOptions, setAmbiguousOptions] = useState<string[] | null>(null)
  const [duplicateWarning, setDuplicateWarning] = useState<string | null>(null)
  const [pendingSubmit, setPendingSubmit] = useState(false)

  async function searchVenues(q: string) {
    if (!q.trim()) { setVenueResults([]); return }
    const supabase = createClient()
    const { data } = await supabase.from('venues').select('id, name, city, country, latitude, longitude').ilike('name', `%${q.trim()}%`).limit(8)
    setVenueResults((data as Venue[]) || [])
    setShowDropdown(true)
  }

  function selectVenue(v: Venue) {
    setVenueQuery(v.name); setVenueId(v.id); setVenueCity(v.city || ''); setVenueCountry(v.country || '')
    setShowDropdown(false); setVenueResults([])
    // Best-effort only: most venues (including every one created through
    // this form) have no stored coordinates at all, confirmed by reading
    // app/app/show/new's own venue-insert, which never sets them either.
    // When one happens to have real coordinates, suggest — never assume —
    // the matching IANA zone; the picker stays fully editable either way.
    if (typeof v.latitude === 'number' && typeof v.longitude === 'number') {
      try {
        const detected = tzLookup(v.latitude, v.longitude)
        setTimezone(detected); setTzSuggested(true)
      } catch { /* out-of-range coordinates — no suggestion, picker keeps its current value */ }
    }
  }

  async function submit(confirmDuplicate = false, resolvedUtc?: string) {
    setError(''); setAmbiguousOptions(null)
    if (!venueQuery.trim()) { setError('A venue is required.'); return }
    if (!venueId && !venueCity.trim()) { setError("Add a city for this venue so it can be told apart from others with the same name — never guessed."); return }
    if (!localDate) { setError('A date is required.'); return }
    if (!localTime) { setError('A time is required.'); return }
    if (!timezone) { setError('A timezone is required.'); return }
    setSaving(true)
    try {
      const path = existing ? `/api/shows/schedule/${existing.id}` : '/api/shows/schedule'
      const body: any = existing
        ? { expected_updated_at: existing.updated_at, venue_id: venueId || undefined, venue_name: venueId ? undefined : venueQuery.trim(), venue_city: venueCity, venue_country: venueCountry, local_date_time: localDateTime, timezone, resolved_utc: resolvedUtc }
        : { artist_id: artistId, venue_id: venueId || undefined, venue_name: venueId ? undefined : venueQuery.trim(), venue_city: venueCity, venue_country: venueCountry, local_date_time: localDateTime, timezone, confirm_duplicate: confirmDuplicate, resolved_utc: resolvedUtc }
      const res = await fetch(path, { method: existing ? 'PATCH' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      const json = await res.json()
      if (res.status === 409 && json.warning === 'likely_duplicate') {
        setDuplicateWarning(json.message); setPendingSubmit(true); setSaving(false); return
      }
      if (res.status === 422 && json.reason === 'ambiguous') {
        setAmbiguousOptions(json.options); setError(json.error); setSaving(false); return
      }
      if (!res.ok) { setError(json.error || 'Something went wrong.'); setSaving(false); return }
      onSaved()
    } catch {
      setError('Network error — try again.'); setSaving(false)
    }
  }

  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 100, padding: 16 }} onClick={onClose}>
      <div onClick={e => e.stopPropagation()} style={{ background: C.card, border: `1px solid ${C.border}`, borderRadius: 16, padding: 24, width: '100%', maxWidth: 420, maxHeight: '90vh', overflowY: 'auto' as const }}>
        <h3 style={{ fontSize: 18, fontWeight: 800, color: C.text, margin: '0 0 16px' }}>{existing ? 'Edit show' : 'Schedule a show'}</h3>

        <label style={{ fontSize: 11, fontWeight: 700, color: C.muted, display: 'block', marginBottom: 6 }}>Venue</label>
        <div style={{ position: 'relative', marginBottom: venueId ? 14 : 8 }}>
          <input value={venueQuery} onChange={e => { setVenueQuery(e.target.value); setVenueId(null); setVenueCity(''); setVenueCountry(''); searchVenues(e.target.value) }} placeholder="Search or enter a new venue"
            style={{ width: '100%', background: 'var(--sl-input-bg)', border: `1px solid var(--sl-input-line)`, borderRadius: 10, padding: '11px 12px', color: C.text, fontSize: 14, fontFamily: 'inherit', outline: 'none', boxSizing: 'border-box' as const }} />
          {showDropdown && venueResults.length > 0 && (
            <div style={{ position: 'absolute', top: '100%', left: 0, right: 0, background: C.card2, border: `1px solid ${C.border}`, borderRadius: 10, marginTop: 4, zIndex: 10, maxHeight: 160, overflowY: 'auto' as const }}>
              {venueResults.map(v => {
                const location = [v.city, v.country].filter(Boolean).join(', ')
                return (
                  <button key={v.id} onClick={() => selectVenue(v)} style={{ width: '100%', textAlign: 'left' as const, padding: '9px 12px', background: 'none', border: 'none', cursor: 'pointer', fontFamily: 'inherit' }}>
                    <p style={{ fontSize: 13, fontWeight: 700, color: C.text, margin: 0 }}>{v.name}</p>
                    <p style={{ fontSize: 11, color: location ? C.secondary : C.muted, margin: '2px 0 0', fontStyle: location ? 'normal' as const : 'italic' as const }}>
                      {location || 'No location on file — add city/country below so this venue can be told apart from others with the same name'}
                    </p>
                  </button>
                )
              })}
            </div>
          )}
        </div>

        {/* Visible only for a brand-new venue (no existing row selected) —
            the identifying location search/geocoding can't resolve a venue
            that doesn't exist yet in the venues table, so this collects the
            minimum needed to tell it apart from a same-named venue
            elsewhere. Never used to invent coordinates — just city/country
            text, stored as-is. */}
        {!venueId && venueQuery.trim() && (
          <div style={{ display: 'flex', gap: 8, marginBottom: 14 }}>
            <input value={venueCity} onChange={e => setVenueCity(e.target.value)} placeholder="City"
              style={{ flex: 1, background: 'var(--sl-input-bg)', border: `1px solid var(--sl-input-line)`, borderRadius: 10, padding: '10px 12px', color: C.text, fontSize: 13, fontFamily: 'inherit', outline: 'none', boxSizing: 'border-box' as const }} />
            <input value={venueCountry} onChange={e => setVenueCountry(e.target.value)} placeholder="Country"
              style={{ flex: 1, background: 'var(--sl-input-bg)', border: `1px solid var(--sl-input-line)`, borderRadius: 10, padding: '10px 12px', color: C.text, fontSize: 13, fontFamily: 'inherit', outline: 'none', boxSizing: 'border-box' as const }} />
          </div>
        )}

        <label style={{ fontSize: 11, fontWeight: 700, color: C.muted, display: 'block', marginBottom: 6 }}>Date &amp; time (venue-local)</label>
        <div style={{ display: 'flex', gap: 8, marginBottom: 14 }}>
          <input type="date" value={localDate} onChange={e => setLocalDate(e.target.value)} aria-label="Date"
            style={{ flex: '1 1 55%', minWidth: 0, background: 'var(--sl-input-bg)', border: `1px solid var(--sl-input-line)`, borderRadius: 10, padding: '11px 10px', color: C.text, fontSize: 14, fontFamily: 'inherit', outline: 'none', boxSizing: 'border-box' as const, colorScheme: 'var(--sl-scheme)' }} />
          <input type="time" value={localTime} onChange={e => setLocalTime(e.target.value)} aria-label="Time"
            style={{ flex: '1 1 45%', minWidth: 0, background: 'var(--sl-input-bg)', border: `1px solid var(--sl-input-line)`, borderRadius: 10, padding: '11px 10px', color: C.text, fontSize: 14, fontFamily: 'inherit', outline: 'none', boxSizing: 'border-box' as const, colorScheme: 'var(--sl-scheme)' }} />
        </div>

        <label style={{ fontSize: 11, fontWeight: 700, color: C.muted, display: 'block', marginBottom: 6 }}>Timezone</label>
        <TimezoneCombobox value={timezone} onChange={tz => { setTimezone(tz); setTzSuggested(false) }} />
        {tzSuggested ? (
          <p style={{ fontSize: 11, color: C.gold, margin: '6px 0 0' }}>Detected from the venue's location — change it if that's wrong.</p>
        ) : (
          <p style={{ fontSize: 11, color: C.muted, margin: '6px 0 0' }}>Defaults to your own device's timezone — this won't always match the venue, so confirm it.</p>
        )}
        {localDateTime && (
          <p style={{ fontSize: 12, color: C.secondary, margin: '8px 0 0' }}>
            That's <strong style={{ color: C.text }}>{new Date(localDateTime).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })} at {new Date(localDateTime).toLocaleString('en-US', { hour: 'numeric', minute: '2-digit' })}</strong> venue-local time ({labelForZone(timezone)}).
          </p>
        )}
        <div style={{ marginBottom: 16 }} />

        {ambiguousOptions && (
          <div style={{ marginBottom: 14, padding: '10px 12px', background: C.goldDim, border: `1px solid ${C.borderGold}`, borderRadius: 10 }}>
            <p style={{ fontSize: 12, color: C.text, margin: '0 0 8px' }}>This time is ambiguous — which one did you mean?</p>
            {ambiguousOptions.map((iso, i) => (
              <button key={iso} onClick={() => submit(false, iso)} style={{ display: 'block', width: '100%', textAlign: 'left' as const, padding: '8px 10px', marginBottom: 4, background: 'color-mix(in srgb, var(--sl-text) 5%, transparent)', border: 'none', borderRadius: 8, color: C.text, fontSize: 12, cursor: 'pointer', fontFamily: 'inherit' }}>
                {i === 0 ? 'Earlier' : 'Later'} — {new Date(iso).toLocaleString()}
              </button>
            ))}
          </div>
        )}

        {duplicateWarning && (
          <div style={{ marginBottom: 14, padding: '10px 12px', background: C.goldDim, border: `1px solid ${C.borderGold}`, borderRadius: 10 }}>
            <p style={{ fontSize: 12, color: C.text, margin: '0 0 8px' }}>{duplicateWarning}</p>
            <button onClick={() => submit(true)} style={{ padding: '8px 12px', background: C.gold, border: 'none', borderRadius: 8, color: 'var(--sl-on-accent)', fontSize: 12, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' }}>
              Schedule it anyway
            </button>
          </div>
        )}

        {error && (
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8, padding: '10px 12px', marginBottom: 14, background: C.redDim, border: '1px solid color-mix(in srgb, var(--sl-danger) 25%, transparent)', borderRadius: 10 }}>
            <AlertCircle size={14} style={{ color: C.red, flexShrink: 0, marginTop: 1 }} />
            <p style={{ fontSize: 12, color: C.red, margin: 0 }}>{error}</p>
          </div>
        )}

        <div style={{ display: 'flex', gap: 10 }}>
          <button onClick={onClose} style={{ flex: 1, padding: '12px', background: 'transparent', border: `1px solid ${C.border}`, borderRadius: 10, color: C.secondary, fontSize: 13, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' }}>
            Cancel
          </button>
          <button onClick={() => submit(false)} disabled={saving} style={{ flex: 2, padding: '12px', background: C.gold, border: 'none', borderRadius: 10, color: 'var(--sl-on-accent)', fontSize: 13, fontWeight: 800, cursor: saving ? 'default' : 'pointer', fontFamily: 'inherit', opacity: saving ? 0.7 : 1 }}>
            {saving ? 'Saving…' : existing ? 'Save changes' : 'Schedule show'}
          </button>
        </div>
      </div>
    </div>
  )
}

// Searchable replacement for a raw few-hundred-entry native <select> of
// IANA strings — type a city, region, or offset ("chicago", "central",
// "-05") to filter; selecting one is the only way to change the value, so
// a typo never silently becomes an unintended real timezone.
// Replaces the previous unlabeled, icon-only red X — a destructive action
// with no explanation of what it does or why it's red. Edit stays
// secondary (plain text label, no emphasis); Cancel is clearly labeled
// and still requires the existing confirm() before anything happens.
export function ShowActionsMenu({ show, onEdit, onCancel }: { show: ScheduledShow; onEdit: () => void; onCancel: () => void }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    function onClick(e: MouseEvent) { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false) }
    function onKey(e: KeyboardEvent) { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', onClick)
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('mousedown', onClick); document.removeEventListener('keydown', onKey) }
  }, [open])

  return (
    <div ref={ref} style={{ position: 'relative', flexShrink: 0 }}>
      <button
        onClick={() => setOpen(v => !v)}
        aria-haspopup="menu" aria-expanded={open} aria-label={`Actions for ${show.venues?.name || 'this show'}`}
        style={{ minWidth: 44, minHeight: 44, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', padding: 7, background: 'color-mix(in srgb, var(--sl-text) 4%, transparent)', border: `1px solid ${C.border}`, borderRadius: 8, color: C.secondary, cursor: 'pointer' }}>
        <MoreVertical size={15} />
      </button>
      {open && (
        <div role="menu" style={{ position: 'absolute', top: 'calc(100% + 6px)', right: 0, width: 180, background: C.card2, border: `1px solid ${C.border}`, borderRadius: 10, overflow: 'hidden', zIndex: 30, boxShadow: '0 8px 24px rgba(0,0,0,0.4)' }}>
          <button role="menuitem" onClick={() => { onEdit(); setOpen(false) }} style={{ width: '100%', minHeight: 44, display: 'flex', alignItems: 'center', gap: 8, padding: '10px 14px', background: 'none', border: 'none', borderBottom: `1px solid ${C.border}`, color: C.text, fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit', textAlign: 'left' as const }}>
            <Pencil size={13} style={{ color: C.secondary }} /> Edit show
          </button>
          <button role="menuitem" onClick={() => { onCancel(); setOpen(false) }} style={{ width: '100%', minHeight: 44, display: 'flex', alignItems: 'center', gap: 8, padding: '10px 14px', background: 'none', border: 'none', color: C.red, fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit', textAlign: 'left' as const }}>
            <X size={13} /> Cancel show
          </button>
        </div>
      )}
    </div>
  )
}

export function TimezoneCombobox({ value, onChange }: { value: string; onChange: (tz: string) => void }) {
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const options = getTimezoneOptions()
  const filtered = query.trim()
    ? options.filter(o => o.search.includes(query.trim().toLowerCase())).slice(0, 30)
    : options.filter(o => o.value === value)

  return (
    <div style={{ position: 'relative' }}>
      <input
        value={open ? query : labelForZone(value)}
        onFocus={() => { setQuery(''); setOpen(true) }}
        onChange={e => setQuery(e.target.value)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        placeholder="Search city or region…"
        style={{ width: '100%', minHeight: 44, background: 'var(--sl-input-bg)', border: `1px solid var(--sl-input-line)`, borderRadius: 10, padding: '11px 12px', color: C.text, fontSize: 13, fontFamily: 'inherit', outline: 'none', boxSizing: 'border-box' as const }}
      />
      {open && (
        <div style={{ position: 'absolute', top: '100%', left: 0, right: 0, background: C.card2, border: `1px solid ${C.border}`, borderRadius: 10, marginTop: 4, zIndex: 20, maxHeight: 220, overflowY: 'auto' as const }}>
          {filtered.length === 0 ? (
            <p style={{ padding: '10px 12px', fontSize: 12, color: C.muted, margin: 0 }}>No match — try a different city or region.</p>
          ) : filtered.map(o => (
            <button key={o.value} onMouseDown={() => { onChange(o.value); setOpen(false) }} style={{ width: '100%', textAlign: 'left' as const, padding: '9px 12px', background: o.value === value ? C.goldDim : 'none', border: 'none', color: o.value === value ? C.gold : C.text, fontSize: 13, cursor: 'pointer', fontFamily: 'inherit' }}>
              {o.label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
