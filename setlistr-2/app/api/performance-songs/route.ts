import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { createServerSupabaseClient } from '@/lib/supabase/server'

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url)
  const performanceId = searchParams.get('performanceId')

  if (!performanceId) {
    return NextResponse.json({ error: 'missing performanceId' }, { status: 400 })
  }

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY

  if (!url || !key) {
    return NextResponse.json({ error: 'missing env vars', hasUrl: !!url, hasKey: !!key, songs: [] })
  }

  const supabaseAdmin = createClient(url, key)

  // ── Auth: this route reads via the service-role client (bypasses RLS),
  // so it must gate itself explicitly rather than relying on RLS or on
  // /app/* middleware — the route is independently reachable regardless of
  // which page (if any) a request came through.
  const authSupabase = await createServerSupabaseClient()
  const { data: { user } } = await authSupabase.auth.getUser()
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized', songs: [] }, { status: 401 })
  }

  // Resolve the performance's ACTUAL owner from the database — never trust
  // a client-supplied artist/owner id, because there isn't one to trust:
  // performanceId is the only input, and the owner is derived from the
  // performance row itself. performances_visible already excludes
  // soft-deleted rows (deleted_at IS NULL).
  const { data: perf, error: perfLookupError } = await supabaseAdmin
    .from('performances_visible')
    .select('user_id')
    .eq('id', performanceId)
    .maybeSingle()

  if (perfLookupError) {
    // Fail closed: a lookup error is not proof of anything, least of all
    // authorization — never fall through to returning song data.
    return NextResponse.json({ error: 'Authorization check failed', songs: [] }, { status: 500 })
  }
  if (!perf) {
    return NextResponse.json({ error: 'Not found', songs: [] }, { status: 404 })
  }

  const ownerId = perf.user_id
  let authorized = user.id === ownerId
  if (!authorized) {
    // Every recognized team role holds view_workspace — this only needs to
    // confirm a currently-accepted, non-revoked delegation exists, not
    // which role it is. profiles.role is never consulted (see
    // lib/permissions.ts: it's self-writable and authorizes nothing).
    const { data: delegation, error: delegationError } = await supabaseAdmin
      .from('artist_delegates')
      .select('id')
      .eq('artist_id', ownerId)
      .eq('delegate_id', user.id)
      .not('accepted_at', 'is', null)
      .is('revoked_at', null)
      .maybeSingle()

    if (delegationError) {
      return NextResponse.json({ error: 'Authorization check failed', songs: [] }, { status: 500 })
    }
    authorized = !!delegation
  }

  if (!authorized) {
    return NextResponse.json({ error: 'Access denied', songs: [] }, { status: 403 })
  }

  // ── Song source: performance_songs for this performance ─────────────────
  // A legacy fallback to setlists/setlist_items used to live here. Removed:
  // it queried setlists.performance_id and setlist_items.isrc/composer/
  // publisher, none of which exist in the live schema — confirmed via
  // read-only metadata query, not inferred. The fallback's own errors were
  // never checked, so it silently returned nothing rather than surfacing
  // that it was broken. No replacement linkage is invented here.
  const { data: perfSongs, error } = await supabaseAdmin
    .from('performance_songs_visible')
    .select('title, artist, isrc, composer, publisher, source')
    .eq('performance_id', performanceId)
    // Planned songs never marked played aren't songs performed: leave them off
    // the claim sheet, as the proof record does (lib/proof/summary.ts
    // UNPLAYED_SOURCE). Played ones are stored as 'manual'; unidentified
    // entries keep their own source and stay. A null source is kept.
    .or('source.is.null,source.neq.planned')
    .order('position')

  if (error) {
    return NextResponse.json({ error: error.message, songs: [] })
  }

  let songs: any[] = []
  let source = 'none'

  if (perfSongs && perfSongs.length > 0) {
    songs = perfSongs.map((s: any) => ({
      title: s.title,
      artist: s.artist || '',
      isrc: s.isrc || null,
      composer: s.composer || null,
      publisher: s.publisher || null,
      // Lets the setlist CSV leave out planned songs not marked played, as
      // it did in Review. Additive; existing readers ignore it.
      song_source: s.source || null,
    }))
    source = 'performance_songs'
  }

  if (songs.length === 0) {
    return NextResponse.json({ songs: [], source: 'none', performanceId })
  }

  // Each song is returned with its own stored ISRC and credits only. A
  // read-time fill from another show's row with the same title and artist
  // used to be applied here; a matching title says nothing about which
  // recording or composition this performance was, so it is not done.

  return NextResponse.json({ songs, source })
}
