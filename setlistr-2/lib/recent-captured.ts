// Shortcuts that reuse a previous show — the last venue, "use your last
// setlist", "use a past setlist", recent venue chips, Career's last/first
// show — need a show the artist captured or uploaded in Setlistr.
//
// Imported listings (setlist.fm) are not that: they carry the listed date in
// performance_date and have no started_at. Ordered by started_at descending,
// Postgres puts those NULLs first, so one imported listing used to stand in
// for "the last show" everywhere. These helpers read captured rows only,
// newest real start first, and never invent a start time for anything.
//
// "Captured" is the row's provenance, performances.data_source = 'captured'
// (NOT NULL, the column default, and what every capture and upload path in
// Setlistr writes). A timestamp is not provenance: an imported row's
// start_time column holds an invented 20:00 (the import wrote it, and it is
// also the column default), so start_time is never read here, and started_at
// is required only as the ordering key. Other sources the schema allows
// ('setlistfm_imported', 'ticketmaster_imported', 'manual') are never used,
// whatever timestamps they carry.
import type { SupabaseClient } from '@supabase/supabase-js'
import { isRealVenue } from './performance-status'

export const IMPORTED_SOURCE = 'setlistfm_imported'
export const CAPTURED_SOURCE = 'captured'
export const isCapturedProvenance = (p: { data_source?: string | null }) => p.data_source === CAPTURED_SOURCE

export type RecentCapturedShow = {
  id: string
  venue_id: string | null
  venue_name: string
  artist_name: string | null
  city: string | null
  country: string | null
  started_at: string
  created_at: string | null
}

// Captured shows with a real venue and a real start time, newest start first.
// Same start: newest created first, then id, so the choice is stable.
// `statuses` omitted reads every status (the upload page's recent venues).
export async function loadRecentCapturedShows(
  supabase: SupabaseClient,
  userId: string,
  opts: { limit: number; statuses?: readonly string[]; table?: 'performances_visible' | 'performances' },
): Promise<RecentCapturedShow[]> {
  let query = supabase.from(opts.table || 'performances_visible')
    .select('id, venue_id, venue_name, artist_name, city, country, started_at, created_at')
    .eq('user_id', userId)
    .eq('data_source', CAPTURED_SOURCE)
    .not('started_at', 'is', null)
    .not('venue_name', 'is', null)
  if (opts.statuses) query = query.in('status', opts.statuses as string[])
  const { data, error } = await query
    .order('started_at', { ascending: false })
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(opts.limit)
  if (error) throw error
  return ((data || []) as RecentCapturedShow[]).filter(p => isRealVenue(p.venue_name))
}

// The newest of `shows` that has songs — the source for "use your last
// setlist". A newer show without songs doesn't hide an older one with them.
export function newestWithSongs<T extends { id: string }>(shows: T[], songCount: (id: string) => number): T | null {
  return shows.find(s => songCount(s.id) > 0) || null
}

// In-memory version of the same order, for lists already loaded: captured
// rows (by provenance) with a start, newest start first (ties: created, then id).
export function capturedByStartDesc<T extends { id: string; started_at?: string | null; created_at?: string | null; data_source?: string | null }>(rows: T[]): T[] {
  const t = (s?: string | null) => (s ? new Date(s).getTime() : NaN)
  return rows
    .filter(p => isCapturedProvenance(p) && !!p.started_at && !Number.isNaN(t(p.started_at)))
    .sort((a, b) => t(b.started_at) - t(a.started_at)
      || (t(b.created_at) || 0) - (t(a.created_at) || 0)
      || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
}
