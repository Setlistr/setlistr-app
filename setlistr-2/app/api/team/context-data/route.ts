import { NextRequest, NextResponse } from 'next/server'
import { createClient as createServiceClient } from '@supabase/supabase-js'
import { createServerSupabaseClient } from '@/lib/supabase/server'
import { PERFORMED_SONGS_FILTER } from '@/lib/performed-songs'

const service = createServiceClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
)

export async function GET(req: NextRequest) {
  try {
    const artistId = req.nextUrl.searchParams.get('artist_id')
    if (!artistId) return NextResponse.json({ error: 'artist_id required' }, { status: 400 })

    // Verify requesting user is a currently accepted, non-revoked delegate
    // for this artist. A lookup error must deny, not fall through to
    // returning this artist's performance/financial-adjacent data.
    const supabase = await createServerSupabaseClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const { data: delegation, error: delegationError } = await service
      .from('artist_delegates')
      .select('id, role')
      .eq('artist_id', artistId)
      .eq('delegate_id', user.id)
      .not('accepted_at', 'is', null)
      .is('revoked_at', null)
      .maybeSingle()

    if (delegationError) {
      return NextResponse.json({ error: 'Authorization check failed' }, { status: 500 })
    }
    if (!delegation) {
      return NextResponse.json({ error: 'Access denied' }, { status: 403 })
    }

    // Get artist profile
    const { data: profile } = await service
      .from('profiles')
      .select('artist_name, full_name, bandsintown_artist_name, pro_affiliation, career_total_shows, career_start_year')
      .eq('id', artistId)
      .single()

    // Get performances
    // data_source and performance_date are additive fields (no existing
    // field removed/renamed) — added so a caller can apply the canonical
    // isCapturedShow() predicate (lib/performance-status.ts) correctly,
    // which needs data_source to exclude imported history. Every existing
    // consumer of this route (app/app/dashboard's loadDelegateContext)
    // simply ignores the two new properties; unaffected.
    const { data: perfsRaw, error: perfsError } = await service
      .from('performances_visible')
      .select(`id, venue_name, artist_name, city, country, status, submission_status, started_at, ended_at, created_at, data_source, performance_date, shows ( show_type ), venues ( capacity )`)
      .eq('user_id', artistId)
      .order('created_at', { ascending: false })

    // A failed read must surface as a failure — returning an empty list
    // here made the dashboard show a delegate an empty record ("The record
    // starts with …") instead of saying it didn't load.
    if (perfsError) {
      console.error('Context data performances error:', perfsError)
      return NextResponse.json({ error: 'Could not load performances' }, { status: 500 })
    }

    const performances = (perfsRaw || []).map((p: any) => ({
      id: p.id, venue_name: p.venue_name, artist_name: p.artist_name,
      city: p.city, country: p.country, status: p.status,
      submission_status: p.submission_status || null,
      started_at: p.started_at, ended_at: p.ended_at || null,
      created_at: p.created_at,
      data_source: p.data_source || null,
      performance_date: p.performance_date || null,
      show_type: p.shows?.show_type || 'single',
      venue_capacity: p.venues?.capacity || null,
    }))

    // Get song counts
    const perfIds = performances.map(p => p.id)
    let songCountMap: Record<string, number> = {}
    // Additive flag: song counts feed only the royalty estimates, so a failed
    // read is reported rather than sent as "no songs" (which shows no estimate).
    let songCountsUnavailable = false
    if (perfIds.length > 0) {
      const { data: songData, error: songError } = await service
        .from('performance_songs_visible')
        .select('performance_id')
        .in('performance_id', perfIds)
        .or(PERFORMED_SONGS_FILTER)
      if (songError) { console.error('Context data song counts error:', songError); songCountsUnavailable = true }
      songData?.forEach((s: any) => {
        songCountMap[s.performance_id] = (songCountMap[s.performance_id] || 0) + 1
      })
    }

    return NextResponse.json({
      artist_id: artistId,
      artist_name: profile?.artist_name || profile?.full_name || 'Unknown',
      bandsintown_artist_name: profile?.bandsintown_artist_name || null,
      pro_affiliation: profile?.pro_affiliation || null,
      career_total_shows: profile?.career_total_shows || null,
      career_start_year: profile?.career_start_year || null,
      role: delegation.role,
      performances,
      songCountMap,
      song_counts_unavailable: songCountsUnavailable,
    })
  } catch (err) {
    console.error('Context data error:', err)
    return NextResponse.json({ error: 'Something went wrong' }, { status: 500 })
  }
}
