import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { createServerSupabaseClient } from '@/lib/supabase/server'
import { ADMIN_EMAILS } from '@/lib/admin-config'
import { getDeadline, daysUntil, type DeadlineConfidence } from '@/lib/pro-rules'
import { capturedByStartDesc } from '@/lib/recent-captured'

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
)

// Real per-PRO deadline, not a flat 365-day guess. Returns null days when the
// PRO is unknown or when the rule is a Setlistr 'reminder' (SESAC/GMR) rather
// than an actual filing cutoff — the Recovery Queue must never turn a
// reminder into fake urgency.
function computeDeadline(pro: string | null | undefined, startedAt: string): { days: number | null; confidence: DeadlineConfidence | null } {
  const result = getDeadline(pro, new Date(startedAt))
  if (!result || result.confidence === 'reminder') {
    return { days: null, confidence: result?.confidence ?? null }
  }
  return { days: daysUntil(result.date), confidence: result.confidence }
}

function estimateShowValue(songCount: number, showType: string): number {
  if (songCount === 0) return 0
  // Base rate: small venue, weighted by song count
  // Writers rounds earn less per song (split), festivals earn more
  const base = songCount * 2.5
  if (showType === 'writers_round') return Math.round(base * 0.6)
  if (showType === 'festival') return Math.round(base * 2.2)
  return Math.round(base)
}

function urgencyLevel(daysLeft: number): 'critical' | 'warning' | 'monitor' {
  if (daysLeft <= 30) return 'critical'
  if (daysLeft <= 90) return 'warning'
  return 'monitor'
}

// TODO: no real publisher auth model exists yet (publishers don't have their
// own session-linked identity distinct from admin). Gated behind admin for
// now — replace with a proper publisher-session check once that model exists.
export async function GET(req: NextRequest) {
  const authSupabase = await createServerSupabaseClient()
  const { data: { user } } = await authSupabase.auth.getUser()
  if (!user || !ADMIN_EMAILS.includes(user.email ?? '')) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })
  }

  const publisherId = req.nextUrl.searchParams.get('publisher_id')
  if (!publisherId) {
    return NextResponse.json({ error: 'publisher_id required' }, { status: 400 })
  }

  try {
    // Get publisher account
    const { data: publisher } = await supabase
      .from('publisher_accounts')
      .select('*')
      .eq('id', publisherId)
      .single()

    if (!publisher) {
      return NextResponse.json({ error: 'Publisher not found' }, { status: 404 })
    }

    // Get roster artists
    const { data: roster } = await supabase
      .from('publisher_roster')
      .select('artist_user_id, artist_name, added_at')
      .eq('publisher_id', publisherId)

    if (!roster || roster.length === 0) {
      return NextResponse.json({
        publisher, artists: [], summary: { totalShows: 0, totalSongs: 0, unsubmittedShows: 0, estimatedUnclaimed: 0, projectedAnnual: 0 },
        recoveryQueue: [],
      })
    }

    const artistIds = roster.map(r => r.artist_user_id)

    // One read-only lookup for each roster artist's PRO — everything else
    // about the artist (name, added_at) already came from publisher_roster.
    const { data: profilesData } = await supabase
      .from('profiles')
      .select('id, pro_affiliation')
      .in('id', artistIds)

    const proByArtist: Record<string, string | null> = {}
    profilesData?.forEach(p => { proByArtist[p.id] = p.pro_affiliation })

    // Get all performances for roster artists
    const { data: performances } = await supabase
      .from('performances_visible')
      .select('id, user_id, venue_name, city, country, status, submission_status, started_at, ended_at, created_at, data_source, shows(show_type), venues(capacity)')
      .in('user_id', artistIds)
      .not('status', 'in', '("live","pending")')
      // Imported listings have no started_at; they go last, not first.
      .order('started_at', { ascending: false, nullsFirst: false })

    // Get song counts for all performances
    const perfIds = (performances || []).map(p => p.id)
    let songCounts: Record<string, number> = {}

    if (perfIds.length > 0) {
      const { data: songs } = await supabase
        .from('performance_songs_visible')
        .select('performance_id')
        .in('performance_id', perfIds)

      songs?.forEach(s => {
        songCounts[s.performance_id] = (songCounts[s.performance_id] || 0) + 1
      })
    }

    // Build per-artist data
    const artists = roster.map(r => {
      const artistPerfs = (performances || []).filter(p => p.user_id === r.artist_user_id)
      // Imported setlist.fm listings are history, not shows to file: they stay
      // out of totalShows, the unsubmitted count, the unclaimed estimate and
      // the Recovery Queue, so "N of M shows submitted" never counts a listing
      // as submitted. listedShows reports them separately.
      const fileable = artistPerfs.filter(p => p.data_source !== 'setlistfm_imported')
      const listedShows = artistPerfs.length - fileable.length
      const totalShows = fileable.length
      const totalSongs = artistPerfs.reduce((acc, p) => acc + (songCounts[p.id] || 0), 0)
      const unsubmitted = fileable.filter(p => p.submission_status !== 'submitted').length

      let estimatedUnclaimed = 0
      fileable
        .filter(p => p.submission_status !== 'submitted')
        .forEach(p => {
          estimatedUnclaimed += estimateShowValue(
            songCounts[p.id] || 0,
            (p as any).shows?.show_type || 'single'
          )
        })

      const pro = proByArtist[r.artist_user_id] ?? null
      const lastCaptured = capturedByStartDesc(artistPerfs)[0] || null

      const recentShows = fileable.slice(0, 8).map(p => {
        const { days, confidence } = computeDeadline(pro, p.started_at)
        return {
          id: p.id,
          venue_name: p.venue_name,
          city: p.city,
          country: p.country,
          started_at: p.started_at,
          status: p.status,
          submission_status: p.submission_status,
          song_count: songCounts[p.id] || 0,
          show_type: (p as any).shows?.show_type || 'single',
          estimated_value: estimateShowValue(songCounts[p.id] || 0, (p as any).shows?.show_type || 'single'),
          days_until_deadline: days,
          deadline_confidence: confidence,
        }
      })

      return {
        user_id: r.artist_user_id,
        artist_name: r.artist_name,
        added_at: r.added_at,
        totalShows,
        listedShows,
        totalSongs,
        unsubmitted,
        estimatedUnclaimed: Math.round(estimatedUnclaimed),
        // The newest show captured in Setlistr, never an imported listing.
        lastShow: lastCaptured ? {
          venue_name: lastCaptured.venue_name,
          city: lastCaptured.city,
          started_at: lastCaptured.started_at,
          submission_status: lastCaptured.submission_status,
        } : null,
        recentShows,
      }
    })

    // ── Recovery Queue — all unsubmitted shows, real deadlines ranked by
    // urgency ascending, null-deadline shows (unknown PRO, or a
    // reminder-only PRO like SESAC/GMR) always sorted last and never given
    // critical/warning urgency. ──
    const recoveryQueue = artists
      .flatMap(a =>
        a.recentShows
          .filter(s => s.submission_status !== 'submitted' && (s.days_until_deadline === null || s.days_until_deadline > 0))
          .map(s => ({
            ...s,
            artist_name: a.artist_name,
            artist_user_id: a.user_id,
            urgency: s.days_until_deadline !== null ? urgencyLevel(s.days_until_deadline) : null,
          }))
      )
      .sort((a, b) => {
        if (a.days_until_deadline === null && b.days_until_deadline === null) return 0
        if (a.days_until_deadline === null) return 1
        if (b.days_until_deadline === null) return -1
        return a.days_until_deadline - b.days_until_deadline
      })
      .slice(0, 20)

    // ── Projected annual value ──
    // Find data range to extrapolate
    // Over the same fileable shows the unclaimed total comes from.
    const allDates = (performances || []).filter(p => p.data_source !== 'setlistfm_imported' && p.started_at).map(p => new Date(p.started_at).getTime())
    const earliestShow = allDates.length > 0 ? Math.min(...allDates) : Date.now()
    const monthsCovered = Math.max(1, (Date.now() - earliestShow) / (1000 * 60 * 60 * 24 * 30))
    const totalUnclaimedNow = artists.reduce((a, b) => a + b.estimatedUnclaimed, 0)
    const projectedAnnual = Math.round((totalUnclaimedNow / monthsCovered) * 12)

    // Summary totals
    const summary = {
      totalShows: artists.reduce((a, b) => a + b.totalShows, 0),
      listedShows: artists.reduce((a, b) => a + b.listedShows, 0),
      totalSongs: artists.reduce((a, b) => a + b.totalSongs, 0),
      unsubmittedShows: artists.reduce((a, b) => a + b.unsubmitted, 0),
      estimatedUnclaimed: totalUnclaimedNow,
      projectedAnnual,
    }

    return NextResponse.json({ publisher, artists, summary, recoveryQueue })

  } catch (err: any) {
    console.error('Publisher dashboard error:', err)
    return NextResponse.json({ error: 'Something went wrong' }, { status: 500 })
  }
}
