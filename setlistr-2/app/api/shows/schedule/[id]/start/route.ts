import { NextRequest, NextResponse } from 'next/server'
import { createServerSupabaseClient } from '@/lib/supabase/server'
import { previewWritesLocked, START_PREVIEW_MESSAGE } from '@/lib/previewWrites'
import { startEligibility, startRefusalText, type StartEligibility } from '@/lib/tonightShows'

type WindowRefusal = Exclude<StartEligibility, { ok: true }>
const WINDOW_CODE = { overdue: 'SHOW_DATE_PASSED', not_yet: 'SHOW_NOT_YET', invalid_zone: 'SHOW_TIMEZONE_INVALID', needs_time: 'SHOW_NEEDS_START_TIME' } as const
function windowRefused(e: WindowRefusal) {
  return NextResponse.json({ error: startRefusalText(e), code: WINDOW_CODE[e.reason] }, { status: 409 })
}

// The single sanctioned entry point into live capture from a scheduled
// show. Delegates every guarantee (atomicity, fresh authorization, same-
// actor retry safety, different-actor race protection, no reopening a
// completed show) to start_scheduled_show() — a SECURITY DEFINER function
// called via the authenticated client so auth.uid() resolves to the real
// caller inside it. This route does not itself decide any of that.
//
// Preview deployments run against production data, so starting a show is
// refused there before anything is read or written (lib/previewWrites.ts).
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  if (previewWritesLocked(req.headers.get('host'))) {
    return NextResponse.json({ error: START_PREVIEW_MESSAGE, code: 'preview_disabled' }, { status: 403 })
  }
  const supabase = await createServerSupabaseClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  // The booking's start window (lib/tonightShows startEligibility), checked
  // here as well as in the app: a hidden button is not a rule. Only a timed
  // booking still 'scheduled' is checked; one already started (its capture
  // rejoined or resumed), finished, cancelled, imported or date-only keeps
  // start_scheduled_show's own answer. Read through the caller's session, so
  // a show they can't see is left to the function, which refuses it as before.
  const { data: booking, error: bookingError } = await supabase
    .from('shows').select('status, scheduled_at, timezone, local_date').eq('id', params.id).maybeSingle()
  if (bookingError) return NextResponse.json({ error: 'Could not start this show.' }, { status: 500 })
  if (booking?.status === 'scheduled' && booking.scheduled_at) {
    const window = startEligibility(booking, new Date())
    if (!window.ok) return windowRefused(window)
  }

  const { data, error } = await supabase.rpc('start_scheduled_show', { p_show_id: params.id })

  if (error) {
    const code = error.message || ''
    // The same window, refused by start_scheduled_show itself (proposal
    // 0030): the booking changed or its window closed after the check
    // above. Explain it from the booking as it is now; nothing was written.
    const dbReason = code.includes('SHOW_DATE_PASSED') ? 'overdue' : code.includes('SHOW_NOT_YET') ? 'not_yet' : code.includes('SHOW_TIMEZONE_INVALID') ? 'invalid_zone' : null
    if (dbReason) {
      const { data: latest } = await supabase
        .from('shows').select('status, scheduled_at, timezone, local_date').eq('id', params.id).maybeSingle()
      const current = latest ? startEligibility(latest, new Date()) : null
      return windowRefused(current && !current.ok ? current : { ok: false, reason: dbReason, venueDate: null, venueToday: null })
    }
    if (code.includes('SHOW_NOT_FOUND')) return NextResponse.json({ error: 'Show not found.' }, { status: 404 })
    if (code.includes('NOT_AUTHORIZED') || code.includes('NOT_AUTHENTICATED')) return NextResponse.json({ error: 'You are not authorized to start this show.' }, { status: 403 })
    if (code.includes('ALREADY_STARTED_BY_OTHER')) return NextResponse.json({ error: 'This show was just started by someone else.' }, { status: 409 })
    if (code.includes('SHOW_ALREADY_COMPLETED')) return NextResponse.json({ error: 'This show has already finished.' }, { status: 409 })
    if (code.includes('SHOW_CANCELLED')) return NextResponse.json({ error: 'This show was cancelled.' }, { status: 409 })
    if (code.includes('SHOW_NEEDS_START_TIME')) return NextResponse.json({ error: 'Add a start time before starting capture: choose Edit show in the show’s menu.' }, { status: 409 })
    if (code.includes('SHOW_MISSING_VENUE')) return NextResponse.json({ error: 'Add a venue before starting capture: choose Edit show in the show’s menu.' }, { status: 409 })
    if (code.includes('SHOW_OWNER_MISSING_NAME')) return NextResponse.json({ error: 'The artist’s profile needs a name before this show can start.' }, { status: 409 })
    if (code.includes('SHOW_NOT_STARTABLE')) return NextResponse.json({ error: 'This is an imported past listing; it can’t be started.' }, { status: 409 })
    return NextResponse.json({ error: 'Could not start this show.' }, { status: 500 })
  }

  const row = Array.isArray(data) ? data[0] : data
  return NextResponse.json({ performance_id: row.performance_id, already_started: row.already_started })
}
