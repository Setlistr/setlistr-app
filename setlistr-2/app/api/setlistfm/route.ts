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
      // setlist.fm's own id for this listing: the import's identity for it.
      id: typeof s.id === 'string' ? s.id : null,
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

    // listedTotal: the listing count setlist.fm reported (source-reported,
    // never a count of shows captured in Setlistr). Stored only so History
    // can say whether every listing is accounted for. No start year is
    // taken: years on stage are never inferred from listings.
    const { shows, artistName, listedTotal } = await req.json()
    if (!Array.isArray(shows) || !shows.length) return NextResponse.json({ saved: 0, alreadyAdded: 0, duplicates: 0, undated: 0, received: 0 })

    // Identity of a listing, in order of preference:
    //   1. setlist.fm's listing id, scoped to this account. Two sets at the
    //      same venue on the same day are two listings and two rows.
    //   2. Fallback, only for a listing that arrives without an id: its listed
    //      day and venue. Two id-less listings at one venue on one day can't
    //      be told apart and are kept as one (counted under `duplicates`, so
    //      the import is never described as complete).
    // Rows imported before ids were kept (no id in their notes) can only be
    // matched by day and venue: a listing that matches one is treated as
    // already there rather than risk a second copy of it.
    // Deliberately the base table: deleted rows count too, so re-importing
    // never recreates a listing the artist deleted.
    const { data: existing, error: existingError } = await supabase
      .from('performances')
      .select('performance_date, venue_name, notes')
      .eq('user_id', user.id)
      .eq('data_source', 'setlistfm_imported')
    if (existingError) return NextResponse.json({ error: 'failed' }, { status: 500 })

    const dayVenue = (day: string, venue: string) => `${String(day).slice(0, 10)}|${venue}`
    const storedIds = new Set<string>(), legacyDayVenues = new Set<string>(), allDayVenues = new Set<string>()
    for (const p of existing || []) {
      const dv = dayVenue(p.performance_date, p.venue_name)
      allDayVenues.add(dv)
      const sid = listingSourceIdFromNotes(p.notes)
      if (sid) storedIds.add(sid); else legacyDayVenues.add(dv)
    }

    let undated = 0, duplicates = 0, matchedExisting = 0
    const seen = new Set<string>()
    const fresh: { s: any; day: string; venue: string; sid: string | null; key: string }[] = []
    for (const s of shows) {
      // A listing without a real calendar date is left out, never given one.
      const day = listedDay(s?.date)
      if (!day) { undated++; continue }
      const venue = String(s?.venue || '') || 'Unknown Venue'
      const sid = sourceId(s?.id)
      const dv = dayVenue(day, venue)
      const key = sid ? `setlistfm-id|${sid}` : `day-venue|${dv}`
      if (seen.has(key)) { duplicates++; continue }
      seen.add(key)
      if (sid ? storedIds.has(sid) || legacyDayVenues.has(dv) : allDayVenues.has(dv)) { matchedExisting++; continue }
      fresh.push({ s, day, venue, sid, key })
    }
    let saved = 0

    // A listing is a calendar date and a venue, nothing more: no start time
    // or set length is invented (both columns are nullable; an explicit null
    // also keeps their column defaults, 20:00 and 60 minutes, off the row).
    // Its row id is derived from the account and the listing's identity
    // (above), so approvals racing each other can't both add it: the second
    // insert meets the primary key and is skipped (ON CONFLICT DO NOTHING).
    // The account's creation time, which isn't public, keeps it unguessable.
    // The setlist.fm id is also kept in the notes, so later imports and
    // History can recognise the listing.
    const toInsert = fresh.map(({ s, day, venue, sid, key }) => ({
      id: listingId(user.id, String(user.created_at || ''), key),
      user_id: user.id,
      artist_name: artistName,
      venue_name: venue,
      city: s.city || '',
      country: s.country || '',
      performance_date: day,
      start_time: null,
      set_duration_minutes: null,
      status: 'complete',
      data_source: 'setlistfm_imported',
      notes: `Imported from Setlist.fm · ${Number(s.songCount) || 0} songs${sid ? ` · setlist.fm listing ${sid}` : ''}`,
    }))

    if (toInsert.length) {
      // One statement: every row is written or none is. Returns only the rows
      // this request added.
      const { data: inserted, error } = await supabase
        .from('performances')
        .upsert(toInsert, { onConflict: 'id', ignoreDuplicates: true })
        .select('id')

      if (error) {
        console.error('Supabase insert error:', error)
        return NextResponse.json({ error: 'failed' }, { status: 500 })
      }
      saved = inserted?.length || 0
    }

    // career_total_shows: setlist.fm's reported listing count (only this
    // import writes it; never shown as, or added to, a captured count).
    const total = Number(listedTotal)
    let listedTotalSaved = false
    if (Number.isInteger(total) && total > 0) {
      const { error } = await supabase.from('profiles').update({ career_total_shows: total }).eq('id', user.id)
      listedTotalSaved = !error
    }

    // Every listing received is accounted for exactly once:
    //   saved + alreadyAdded + duplicates + undated === received
    // alreadyAdded includes a listing a concurrent approval added first.
    return NextResponse.json({
      received: shows.length, saved, alreadyAdded: fresh.length - saved + matchedExisting, duplicates, undated, listedTotalSaved,
    })
  } catch (err) {
    console.error('POST setlistfm error:', err)
    return NextResponse.json({ error: 'failed' }, { status: 500 })
  }
}

// A UUID (version-5 layout) from a SHA-256 of the account and the listing's
// identity key (its setlist.fm id, or the day-and-venue fallback).
function listingId(userId: string, accountCreated: string, key: string): string {
  const h = createHash('sha256').update(`setlistfm-listing|${userId}|${accountCreated}|${key}`).digest()
  h[6] = (h[6] & 0x0f) | 0x50
  h[8] = (h[8] & 0x3f) | 0x80
  const x = h.subarray(0, 16).toString('hex')
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20, 32)}`
}

// setlist.fm listing ids are short alphanumeric strings.
function sourceId(v: unknown): string | null {
  const id = typeof v === 'string' ? v.trim() : ''
  return /^[A-Za-z0-9]{1,40}$/.test(id) ? id : null
}
// The id an earlier import kept in a row's notes (" · setlist.fm listing <id>").
function listingSourceIdFromNotes(notes: unknown): string | null {
  const m = /· setlist\.fm listing ([A-Za-z0-9]{1,40})$/.exec(String(notes || ''))
  return m ? m[1] : null
}
// setlist.fm's DD-MM-YYYY as YYYY-MM-DD, only for a real calendar day.
function listedDay(v: unknown): string | null {
  const m = /^(\d{2})-(\d{2})-(\d{4})$/.exec(String(v || ''))
  if (!m) return null
  const [d, mo, y] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const t = new Date(Date.UTC(y, mo - 1, d))
  if (y < 1900 || t.getUTCFullYear() !== y || t.getUTCMonth() !== mo - 1 || t.getUTCDate() !== d) return null
  return `${m[3]}-${m[2]}-${m[1]}`
}
