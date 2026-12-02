// setlist.fm lookup: what the onboarding reveal may say about the listed
// shows it loaded. Pure helpers used by app/api/setlistfm/route.ts; kept
// here so they can be tested on their own (scripts/test-setlistfm-lookup.ts).
//
// Every figure describes only the listings actually loaded. setlist.fm does
// not document the order of an artist's setlists, so nothing here calls a
// loaded show the "latest" or the "first", or the listings not loaded
// "earlier", unless every listing was loaded (complete).

// ─── Request budget ───────────────────────────────────────────────────────────
// One lookup flow (typing a name, choosing among artists who share it,
// choosing another artist once, and any retry) makes at most FLOW_BUDGET
// requests to setlist.fm. The client passes what is left of it with each
// call; the route never spends more than that, nor more than PER_CALL_MAX in
// one call (search + 3 pages of 20).
//   name lookup with previews  ≤ 3  (search + 2 previews)
//   a choice                   ≤ 4
//   choosing another artist    ≤ 4
export const FLOW_BUDGET = 11
export const PER_CALL_MAX = 4
// Previews for a chooser may use only what later choices would not need:
// budget − search − a choice − choosing another artist.
export function previewSlots(budget: number): number {
  return Math.max(0, budget - 1 - 2 * PER_CALL_MAX)
}
// Reads the budget a call was given: missing or malformed means a whole flow.
export function callBudget(param: string | null): number {
  const n = param === null || param.trim() === '' ? FLOW_BUDGET : Number(param)
  if (!Number.isInteger(n)) return FLOW_BUDGET
  return Math.max(0, Math.min(FLOW_BUDGET, n))
}

// ─── Dates ────────────────────────────────────────────────────────────────────
// setlist.fm's DD-MM-YYYY as YYYY-MM-DD, only for a real calendar day.
export function listedDay(v: unknown): string | null {
  const m = /^(\d{2})-(\d{2})-(\d{4})$/.exec(String(v || ''))
  if (!m) return null
  const [d, mo, y] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const t = new Date(Date.UTC(y, mo - 1, d))
  if (y < 1900 || t.getUTCFullYear() !== y || t.getUTCMonth() !== mo - 1 || t.getUTCDate() !== d) return null
  return `${m[3]}-${m[2]}-${m[1]}`
}

// ─── Source links ─────────────────────────────────────────────────────────────
// setlist.fm asks that its data link back to it: each setlist's `url` is its
// attribution link. Only setlist.fm's own https pages are passed on.
export function setlistUrl(v: unknown): string | null {
  const u = typeof v === 'string' ? v.trim() : ''
  return u.length <= 300 && /^https:\/\/www\.setlist\.fm\/setlist\/[A-Za-z0-9%._~\-/]+\.html$/.test(u) ? u : null
}
export function artistPageUrl(v: unknown): string | null {
  const u = typeof v === 'string' ? v.trim() : ''
  return u.length <= 300 && /^https:\/\/www\.setlist\.fm\/setlists\/[A-Za-z0-9%._~\-/]+\.html$/.test(u) ? u : null
}

// ─── Places ───────────────────────────────────────────────────────────────────
// Cities of the shows loaded, with setlist.fm's own city coordinates for the
// reveal's map. These coordinates are public city centres: they are shown,
// never stored, and never written to a show's location fields.
export type Place = { name: string; country: string; countryCode: string | null; lat: number | null; lng: number | null; shows: number }

function coords(c: any): { lat: number; lng: number } | null {
  const lat = Number(c?.lat), lng = Number(c?.long)
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180 || (lat === 0 && lng === 0)) return null
  return { lat, lng }
}

export function placesOf(setlists: any[]): Place[] {
  const byKey = new Map<string, Place>()
  for (const s of setlists) {
    const city = s?.venue?.city
    const name = String(city?.name || '').trim()
    if (!name) continue
    const country = String(city?.country?.name || '').trim()
    const code = typeof city?.country?.code === 'string' && /^[A-Z]{2}$/.test(city.country.code) ? city.country.code : null
    const key = typeof city?.id === 'string' && city.id ? `id|${city.id}` : `name|${name.toLowerCase()}|${(code || country).toLowerCase()}`
    const p = byKey.get(key)
    if (p) { p.shows++; continue }
    const c = coords(city?.coords)
    byKey.set(key, { name, country, countryCode: code, lat: c?.lat ?? null, lng: c?.lng ?? null, shows: 1 })
  }
  return Array.from(byKey.values()).sort((a, b) => b.shows - a.shows || a.name.localeCompare(b.name))
}

export function countryCount(places: Place[]): number {
  return new Set(places.map(p => (p.countryCode || p.country).toLowerCase()).filter(Boolean)).size
}

// ─── Song frequency ───────────────────────────────────────────────────────────
// Songs performed at a show: tapes (setlist.fm's `tape`, a recording played
// rather than performed) and blank titles are left out, and a song counts
// once per show however often it appears in that setlist.
function performedTitles(s: any): Map<string, string> {
  const out = new Map<string, string>()
  for (const set of s?.sets?.set || []) {
    for (const song of set?.song || []) {
      if (song?.tape === true) continue
      const title = String(song?.name ?? '').replace(/\s+/g, ' ').trim()
      if (!title) continue
      const key = title.toLowerCase()
      if (!out.has(key)) out.set(key, title)
    }
  }
  return out
}

export type MostListed = { titles: string[]; shows: number; setlistsWithSongs: number }
// The most-listed song, said only when it means something: at least 10 of
// the setlists loaded include songs, and the song is in at least half of
// them. Ties are said as ties (up to 3); more than that is no insight.
export const MOST_LISTED_MIN_SETLISTS = 10
export function mostListedSong(setlists: any[]): { mostListed: MostListed | null; setlistsWithSongs: number } {
  const counts = new Map<string, { title: string; n: number }>()
  let withSongs = 0
  for (const s of setlists) {
    const titles = performedTitles(s)
    if (titles.size === 0) continue
    withSongs++
    titles.forEach((title, key) => {
      const c = counts.get(key)
      if (c) c.n++; else counts.set(key, { title, n: 1 })
    })
  }
  if (withSongs < MOST_LISTED_MIN_SETLISTS || counts.size === 0) return { mostListed: null, setlistsWithSongs: withSongs }
  const top = Math.max(...Array.from(counts.values()).map(c => c.n))
  if (top * 2 < withSongs) return { mostListed: null, setlistsWithSongs: withSongs }
  const tied = Array.from(counts.values()).filter(c => c.n === top).map(c => c.title).sort((a, b) => a.localeCompare(b))
  if (tied.length > 3) return { mostListed: null, setlistsWithSongs: withSongs }
  return { mostListed: { titles: tied, shows: top, setlistsWithSongs: withSongs }, setlistsWithSongs: withSongs }
}

// ─── First and latest listed ──────────────────────────────────────────────────
// Only when every listing was loaded can the earliest and newest dates among
// them be called the first and latest listed shows.
export type ListedShowRef = { day: string; venue: string; city: string; url: string | null }
export function listedEnds(setlists: any[], complete: boolean): { first: ListedShowRef | null; latest: ListedShowRef | null } {
  if (!complete) return { first: null, latest: null }
  const dated = setlists
    .map(s => ({ day: listedDay(s?.eventDate), venue: String(s?.venue?.name || ''), city: String(s?.venue?.city?.name || ''), url: setlistUrl(s?.url) }))
    .filter((s): s is ListedShowRef => !!s.day)
    .sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0))
  return dated.length ? { first: dated[0], latest: dated[dated.length - 1] } : { first: null, latest: null }
}

// ─── Candidate previews ───────────────────────────────────────────────────────
// Previews are needed only when the chooser can't be read without them: some
// candidate has no description, or two share one.
export function previewsNeeded(candidates: { disambiguation: string | null }[]): boolean {
  const ds = candidates.map(c => (c.disambiguation || '').trim().toLowerCase())
  return ds.some(d => !d) || new Set(ds).size !== ds.length
}

export type CandidatePreview = { listed: number; places: string[]; years: [number, number] | null }
// From one page of a candidate's setlists: setlist.fm's listing count, the
// two cities that page lists most, and a year span only when that page held
// every listing.
export function previewOf(page: any): CandidatePreview {
  const setlists: any[] = Array.isArray(page?.setlist) ? page.setlist : []
  const listed = Math.max(Number(page?.total) || 0, setlists.length)
  const places = placesOf(setlists).slice(0, 2).map(p => (p.country ? `${p.name}, ${p.country}` : p.name))
  let years: [number, number] | null = null
  if (setlists.length > 0 && setlists.length >= listed) {
    const ys = setlists.map(s => listedDay(s?.eventDate)).filter((d): d is string => !!d).map(d => Number(d.slice(0, 4)))
    if (ys.length) years = [Math.min(...ys), Math.max(...ys)]
  }
  return { listed, places, years }
}
