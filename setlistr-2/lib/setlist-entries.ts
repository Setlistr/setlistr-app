// One rule for what a stored setlist entry is: named, or still unidentified.
// Review's load (app/app/review/[id]), the post-save recap and Home's latest
// show all read it from here, so their counts can't disagree.
//
// An entry recognition left unidentified keeps source 'unidentified' when a
// person names it: Review's save writes the title with artist_modified and
// never relabels where it came from. So a stored name counts as named, even if
// a later step of that save failed. A title nobody entered in Review (or no
// title at all) is still unidentified.

export type StoredEntry = {
  title?: string | null
  source?: string | null
  artist_modified?: boolean | null
}

const UNKNOWN_TITLE = 'unknown song'

// Stored as unidentified, and named by a person in a saved Review.
export function isNamedEntry(e: StoredEntry): boolean {
  return e.source === 'unidentified' && !!e.title && e.title.toLowerCase() !== UNKNOWN_TITLE
    && e.artist_modified === true
}

// Still waiting for a name: an unidentified entry nobody named, or no title.
export function isUnresolvedEntry(e: StoredEntry): boolean {
  return (e.source === 'unidentified' && !isNamedEntry(e)) || !e.title
}

export type EntrySummary = {
  entries: number       // every entry on the setlist, named or not
  unidentified: number  // entries still waiting for a name
}

// Counts a setlist's entries. Pass the performed entries only (planned songs
// never marked played are not entries; see lib/performed-songs.ts).
export function summarizeEntries(rows: StoredEntry[]): EntrySummary {
  return { entries: rows.length, unidentified: rows.filter(isUnresolvedEntry).length }
}

// "12 entries · 2 unidentified" when some are unidentified; "12 songs" when
// every entry is named (they are then all songs).
export function entriesText(s: EntrySummary): string {
  if (s.unidentified === 0) return `${s.entries} ${s.entries === 1 ? 'song' : 'songs'}`
  return `${s.entries} ${s.entries === 1 ? 'entry' : 'entries'} · ${s.unidentified} unidentified`
}
