import { NextRequest, NextResponse } from 'next/server'
import { createHash } from 'crypto'
import { createServerSupabaseClient } from '@/lib/supabase/server'

const BASE = 'https://api.setlist.fm/rest/1.0'
const HEADERS = {
  'x-api-key': process.env.SETLISTFM_API_KEY || '',
  'Accept': 'application/json',
}

// Outcomes are explicit so the caller can tell them apart:
//   found     — one artist identified (an exact name match, or the mbid the
//               person chose from this name's candidates) with listed shows
//   none      — no artist, or the identified artist has no listed shows
//   ambiguous — more than one exact match, or only non-exact matches: the
//               person must choose; nothing is fetched for any candidate
//   failed    — setlist.fm could not be reached or answered with an error
// Never picks a search result on the person's behalf.
const EMPTY = { shows: [], cities: [], totalShows: 0 }

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url)
  const artist = searchParams.get('artist')?.trim()
  const chosenMbid = searchParams.get('mbid')?.trim() || null
  if (!artist) return NextResponse.json({ error: 'artist required' }, { status: 400 })

  try {
    const searchRes = await fetch(
      `${BASE}/search/artists?artistName=${encodeURIComponent(artist)}&sort=relevance`,
      { headers: HEADERS, next: { revalidate: 3600 } }
    )
    // setlist.fm answers 404 when a search has no results.
    if (searchRes.status === 404) return NextResponse.json({ ...EMPTY, status: 'none' })
    if (!searchRes.ok) return NextResponse.json({ ...EMPTY, status: 'failed' })
    const searchData = await searchRes.json()
    const artists: any[] = (searchData?.artist || []).filter((a: any) => a?.mbid)
    if (!artists.length) return NextResponse.json({ ...EMPTY, status: 'none' })

    let match: any = null
    if (chosenMbid) {
      // Only an artist this name's search actually returned can be chosen.
      match = artists.find((a: any) => a.mbid === chosenMbid) || null
      if (!match) return NextResponse.json({ error: 'unknown artist choice' }, { status: 400 })
    } else {
      const wanted = artist.toLowerCase()
      const exact = artists.filter((a: any) => String(a.name || '').trim().toLowerCase() === wanted)
      if (exact.length === 1) match = exact[0]
      else {
        const candidates = (exact.length > 1 ? exact : artists).slice(0, 5).map((a: any) => ({
          mbid: a.mbid,
          name: a.name,
          disambiguation: a.disambiguation || null,
        }))
        return NextResponse.json({ ...EMPTY, status: 'ambiguous', candidates })
      }
    }

    const mbid = match.mbid
    const pages = await Promise.allSettled([1, 2, 3].map(p =>
      fetch(`${BASE}/artist/${mbid}/setlists?p=${p}`, { headers: HEADERS, next: { revalidate: 3600 } })
    ))

    // The first page decides the outcome: a 404 means no listed shows; any
    // other failure means the history could not be read, not that it's empty.
    const first = pages[0]
    if (first.status === 'fulfilled' && first.value.status === 404) {
      return NextResponse.json({ ...EMPTY, status: 'none', artistName: match.name, mbid })
    }
    if (first.status !== 'fulfilled' || !first.value.ok) {
      return NextResponse.json({ ...EMPTY, status: 'failed' })
    }

    const allSetlists: any[] = []
    let totalShows = 0
    let perPage = 20
    const pageFailed: boolean[] = []
    for (let i = 0; i < pages.length; i++) {
      const result = pages[i]
      const data = result.status === 'fulfilled' && result.value.ok ? await result.value.json().catch(() => null) : null
      if (i === 0 && !data) return NextResponse.json({ ...EMPTY, status: 'failed' })
      if (i === 0) { totalShows = Number(data?.total) || 0; perPage = Number(data?.itemsPerPage) || perPage }
      // A later page answering 404 is past the end; anything else that
      // didn't load is a gap in what was read.
      const pastEnd = result.status === 'fulfilled' && result.value.status === 404
      pageFailed[i] = !data && !pastEnd
      if (data?.setlist?.length) allSetlists.push(...data.setlist)
    }
    totalShows = Math.max(totalShows, allSetlists.length)
    // partial: a page that should have held listed shows didn't load, so what
    // was read is not every show this lookup meant to read. complete: every
    // listed show was read. Counts, places and dates below describe only the
    // shows read (retrievedShows); totalShows is setlist.fm's own listing count.
    const partial = pageFailed.some((f, i) => f && totalShows > i * perPage)
    const complete = !partial && allSetlists.length >= totalShows
    if (!allSetlists.length) return NextResponse.json({ ...EMPTY, status: 'none', artistName: match.name, mbid })

    const cities = Array.from(new Set(
      allSetlists.map((s: any) => s.venue?.city?.name).filter(Boolean)
    )) as string[]

    const shows = allSetlists.map((s: any) => ({
      date: s.eventDate,
      venue: s.venue?.name || '',
      city: s.venue?.city?.name || '',
      country: s.venue?.city?.country?.name || '',
      songCount: s.sets?.set?.reduce(
        (acc: number, set: any) => acc + (set.song?.length || 0), 0
      ) || 0,
      songs: s.sets?.set?.flatMap((set: any) => set.song?.map((song: any) => song.name) || []) || [],
      source: 'setlistfm' as const,
    }))

    // Earliest year among the shows read — only a first-listed year when every
    // listed show was read; otherwise not reported.
    const earliestRead = shows.reduce((earliest: number, s: any) => {
      const parts = (s.date || '').split('-')
      if (parts.length === 3) {
        const year = parseInt(parts[2])
        if (!isNaN(year) && year < earliest) return year
      }
      return earliest
    }, new Date().getFullYear())

    const earliestYear = complete ? earliestRead : null
    return NextResponse.json({
      status: 'found', artistName: match.name, totalShows, retrievedShows: shows.length,
      partial, complete, shows, cities, mbid, earliestYear,
    })
  } catch (err) {
    console.error('Setlist.fm error:', err)
    return NextResponse.json({ ...EMPTY, status: 'failed' })
  }
}

export async function POST(req: NextRequest) {
  try {
    const supabase = await createServerSupabaseClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })

    // listedTotal: setlist.fm's own listing count, stored only so History can
    // say whether the imported listings are all of them. No start year is
    // taken: years on stage are never inferred from listings.
    const { shows, artistName, listedTotal } = await req.json()
    if (!shows?.length) return NextResponse.json({ saved: 0, alreadyAdded: 0 })

    // Check which dates already exist to avoid duplicates. Deliberately base
    // table — must see deleted rows too, or re-importing recreates a show the
    // artist deliberately deleted.
    const { data: existing } = await supabase
      .from('performances')
      .select('performance_date, venue_name')
      .eq('user_id', user.id)
      .eq('data_source', 'setlistfm_imported')

    // One key for a stored row and an incoming show: the listed day
    // (YYYY-MM-DD; setlist.fm sends DD-MM-YYYY) and the venue as stored. A
    // retry, or the same show twice in one request, never adds a second row.
    const keyOf = (date: string, venue: string) => `${String(date).slice(0, 10)}|${venue}`
    const existingKeys = new Set(
      (existing || []).map((p: any) => keyOf(p.performance_date, p.venue_name))
    )
    const seen = new Set<string>()
    // A listing without a usable date is left out rather than given one.
    const dated = shows.filter((s: any) => /^\d{2}-\d{2}-\d{4}$/.test(String(s?.date || '')))
    const undated = shows.length - dated.length
    const fresh = dated.filter((s: any) => {
      const key = keyOf(parseSetlistDate(s.date), s.venue || 'Unknown Venue')
      if (existingKeys.has(key) || seen.has(key)) return false
      seen.add(key)
      return true
    })
    let saved = 0

    // A listing is a calendar date and a venue, nothing more: no start time
    // or set length is invented (both columns are nullable; an explicit null
    // also keeps their column defaults, 20:00 and 60 minutes, off the row).
    // Its id is derived from the account and the listing, so two approvals
    // racing each other can't both add it: the second insert meets the
    // primary key and is skipped (ON CONFLICT DO NOTHING). The account's
    // creation time, which isn't public, keeps the id unguessable.
    const toInsert = fresh
      .map((s: any) => ({
        id: listingId(user.id, String(user.created_at || ''), parseSetlistDate(s.date), s.venue || 'Unknown Venue'),
        user_id: user.id,
        artist_name: artistName,
        venue_name: s.venue || 'Unknown Venue',
        city: s.city || '',
        country: s.country || '',
        performance_date: parseSetlistDate(s.date),
        start_time: null,
        set_duration_minutes: null,
        status: 'complete',
        data_source: 'setlistfm_imported',
        notes: `Imported from Setlist.fm · ${s.songCount || 0} songs`,
      }))

    if (toInsert.length) {
      // Returns only the rows this request actually added.
      const { data: inserted, error } = await supabase
        .from('performances')
        .upsert(toInsert, { onConflict: 'id', ignoreDuplicates: true })
        .select('id')

      if (error) {
        console.error('Supabase insert error:', error)
        return NextResponse.json({ error: error.message }, { status: 500 })
      }
      saved = inserted?.length || 0
    }

    // career_total_shows holds setlist.fm's listing count (only this import
    // writes it); History compares it with the listings imported.
    const total = Number(listedTotal)
    if (Number.isInteger(total) && total > 0) {
      await supabase.from('profiles').update({ career_total_shows: total }).eq('id', user.id)
    }

    // Anything dated and not added here was already in History, including a
    // listing a concurrent approval added first.
    return NextResponse.json({ saved, alreadyAdded: dated.length - saved, undated })
  } catch (err) {
    console.error('POST setlistfm error:', err)
    return NextResponse.json({ error: 'failed' }, { status: 500 })
  }
}

// A UUID (version-5 layout) from a SHA-256 of the account and the listing.
function listingId(userId: string, accountCreated: string, day: string, venue: string): string {
  const h = createHash('sha256').update(`setlistfm-listing|${userId}|${accountCreated}|${day}|${venue}`).digest()
  h[6] = (h[6] & 0x0f) | 0x50
  h[8] = (h[8] & 0x3f) | 0x80
  const x = h.subarray(0, 16).toString('hex')
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20, 32)}`
}

function parseSetlistDate(dateStr: string): string {
  // Setlist.fm format: DD-MM-YYYY
  if (!dateStr) return new Date().toISOString().split('T')[0]
  const parts = dateStr.split('-')
  if (parts.length === 3) {
    const [day, month, year] = parts
    return `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`
  }
  return dateStr
}
