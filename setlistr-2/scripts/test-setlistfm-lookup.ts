// /api/setlistfm GET never picks an artist on the person's behalf and never
// reports a failed lookup as "no history". Runs the real route handler; every
// setlist.fm request is answered by an in-memory stand-in (any other request
// throws), so nothing leaves the machine. Fictional artists only.
//
// npx ts-node --transpile-only -P scripts/tsconfig.json scripts/test-setlistfm-lookup.ts
import * as path from 'path'
const Module = require('module')
const ROOT = path.join(__dirname, '..')
const origResolve = Module._resolveFilename
Module._resolveFilename = function (req: string, ...rest: any[]) {
  return origResolve.call(this, req.startsWith('@/') ? path.join(ROOT, req.slice(2)) : req, ...rest)
}

let pass = 0, fail = 0
const ok = (n: string, c: boolean, d = '') => { c ? pass++ : fail++; console.log(c ? '  ok  ' : '  FAIL', n, c ? '' : d) }

type Page = { status: number; body?: any } | 'throw'
type Scenario = { search: Page; pages?: Record<string, Page[]> }
let scenario: Scenario
let calls: string[] = []

const setlist = (i: number, city: string) => ({
  id: `3bd6f${i.toString(16)}`,
  eventDate: `${String(10 + (i % 18)).padStart(2, '0')}-0${1 + (i % 9)}-20${10 + (i % 14)}`,
  venue: { name: `Fictional Hall ${i}`, city: { name: city, country: { name: 'Canada' } } },
  sets: { set: [{ song: [{ name: 'Northbound' }, { name: 'Salt & Cedar' }] }] },
})
const listed = (n: number, total: number) => ({ status: 200, body: { total, setlist: Array.from({ length: n }, (_, i) => setlist(i, i % 2 ? 'Halifax' : 'Toronto')) } })

let hang = false
// Optional stand-in for Next's fetch cache (incremental-cache fetchCacheKey):
// keyed by the URL and request headers, storing only 200 responses.
let nextCache: Map<string, { status: number; text: string }> | null = null
let cacheHits = 0
;(global as any).fetch = async (input: any, init?: any) => {
  const u = typeof input === 'string' ? input : input.url
  if (nextCache) {
    const key = JSON.stringify([u, init?.method || 'GET', init?.headers || {}])
    const hit = nextCache.get(key)
    if (hit) { cacheHits++; return new Response(hit.text, { status: hit.status }) }
    const res: Response = await origFetch(input, init)
    if (res.status !== 200) return res
    const text = await res.text()
    nextCache.set(key, { status: 200, text })
    return new Response(text, { status: 200 })
  }
  return origFetch(input, init)
}
async function origFetch(input: any, init?: any): Promise<Response> {
  const u = typeof input === 'string' ? input : input.url
  if (!u.startsWith('https://api.setlist.fm/rest/1.0/')) throw new Error('unexpected external request: ' + u)
  calls.push(u)
  const answer = (p: Page) => {
    if (p === 'throw') throw new Error('network down')
    return new Response(p.body === undefined ? '' : JSON.stringify(p.body), { status: p.status })
  }
  if (u.includes('/search/artists')) return answer(scenario.search)
  const m = u.match(/\/artist\/([^/]+)\/setlists\?p=(\d)/)
  if (!m) throw new Error('unexpected setlist.fm path: ' + u)
  if (hang && m[1] === 'mbid-a') return new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))))
  const pages = scenario.pages?.[m[1]]
  if (!pages) throw new Error('setlists fetched for an artist the test did not expect: ' + m[1])
  return answer(pages[Number(m[2]) - 1] ?? { status: 404 })
}

const { GET } = require(path.join(ROOT, 'app/api/setlistfm/route.ts'))
async function lookup(s: Scenario, artist: string, mbid?: string) {
  scenario = s; calls = []
  const q = `artist=${encodeURIComponent(artist)}${mbid ? `&mbid=${mbid}` : ''}`
  const res = await GET(new Request(`http://localhost/api/setlistfm?${q}`) as any)
  return { http: res.status, body: await res.json(), calls: [...calls] }
}
async function lookupB(s: Scenario, artist: string, budget: number, mbid?: string) {
  scenario = s; calls = []
  const q = `artist=${encodeURIComponent(artist)}&budget=${budget}${mbid ? `&mbid=${mbid}` : ''}`
  const res = await GET(new Request(`http://localhost/api/setlistfm?${q}`) as any)
  return { http: res.status, body: await res.json(), calls: [...calls] }
}
// One preview never answers (until its timeout aborts it); the other is fine.
async function lookupSlow(artist: string) {
  hang = true
  // AbortSignal.timeout's timer doesn't hold the event loop open (a server's
  // does); keep this script alive while the timeout runs.
  const keepAlive = setInterval(() => {}, 1000)
  const t = Date.now()
  const r = await lookup({ search: { status: 200, body: { artist: [A, B] } }, pages: { 'mbid-a': [listed(20, 212)], 'mbid-b': [listed(3, 3)] } }, artist)
  hang = false
  clearInterval(keepAlive)
  return { ...r, ms: Date.now() - t }
}
const { mostListedSong } = require(path.join(ROOT, 'lib/setlistfm-lookup.ts'))
const fetchedSetlistsFor = (calls: string[]) => Array.from(new Set(calls.filter(c => c.includes('/setlists')).map(c => c.split('/artist/')[1].split('/')[0])))

const A = { mbid: 'mbid-a', name: 'Harbour Lights' }
const B = { mbid: 'mbid-b', name: 'Harbour Lights', disambiguation: 'UK pub band' }
const C = { mbid: 'mbid-c', name: 'The Harbour Lights Orchestra' }

async function main() {
  console.log('1. One exact name match → found, only that artist read')
  let r = await lookup({ search: { status: 200, body: { artist: [C, A] } }, pages: { 'mbid-a': [listed(20, 212), listed(20, 212), listed(20, 212)] } }, 'harbour lights')
  ok('status found', r.body.status === 'found', JSON.stringify(r.body.status))
  ok('matched the exact name, not the first result', r.body.mbid === 'mbid-a' && r.body.artistName === 'Harbour Lights')
  ok('only the matched artist’s setlists were requested', JSON.stringify(fetchedSetlistsFor(r.calls)) === '["mbid-a"]')
  ok('totalShows is setlist.fm’s total (212), shows are the 60 read', r.body.totalShows === 212 && r.body.shows.length === 60)
  ok('only one request per page (no repeat of page 1)', r.calls.filter(c => c.includes('p=1')).length === 1)
  ok('not partial (every page loaded), not complete (60 of 212 read)', r.body.partial === false && r.body.complete === false && r.body.retrievedShows === 60)
  ok('no first-listed year when not every listed show was read', r.body.earliestYear === null)

  console.log('2. Two exact matches → ambiguous; only short previews read, never a pick')
  r = await lookup({ search: { status: 200, body: { artist: [A, B, C] } }, pages: { 'mbid-a': [listed(20, 212)], 'mbid-b': [listed(3, 3)] } }, 'Harbour Lights')
  ok('status ambiguous', r.body.status === 'ambiguous')
  ok('candidates are the two exact matches, with disambiguation', r.body.candidates.length === 2 && r.body.candidates[1].disambiguation === 'UK pub band')
  ok('previews read page 1 only, for the candidates shown', r.calls.filter(c => c.includes('/setlists')).every(c => c.endsWith('p=1')) && JSON.stringify(fetchedSetlistsFor(r.calls)) === '["mbid-a","mbid-b"]')
  ok('no shows returned', r.body.shows.length === 0 && r.body.totalShows === 0)

  console.log('3. Only a non-exact match → ambiguous (previously auto-picked artists[0])')
  r = await lookup({ search: { status: 200, body: { artist: [C] } } }, 'Harbour Lights')
  ok('status ambiguous with the one candidate', r.body.status === 'ambiguous' && r.body.candidates.length === 1 && r.body.candidates[0].mbid === 'mbid-c')
  ok('its preview failed (unexpected artist), so it has none, and the chooser still returns', r.body.candidates[0].preview === null)

  console.log('4. Chosen candidate → found for exactly that artist')
  r = await lookup({ search: { status: 200, body: { artist: [A, B, C] } }, pages: { 'mbid-b': [listed(4, 4)] } }, 'Harbour Lights', 'mbid-b')
  ok('status found for mbid-b', r.body.status === 'found' && r.body.mbid === 'mbid-b')
  ok('4 shows, total 4', r.body.shows.length === 4 && r.body.totalShows === 4)
  ok('only mbid-b read', JSON.stringify(fetchedSetlistsFor(r.calls)) === '["mbid-b"]')

  console.log('5. Chosen mbid not in this name’s search → refused')
  r = await lookup({ search: { status: 200, body: { artist: [A] } } }, 'Harbour Lights', 'mbid-somebody-else')
  ok('400', r.http === 400)
  ok('no setlists requested', fetchedSetlistsFor(r.calls).length === 0)

  console.log('6. No artists → none')
  r = await lookup({ search: { status: 404, body: { code: 404, message: 'not found' } } }, 'Nobody Listed')
  ok('search 404 → none', r.body.status === 'none')
  r = await lookup({ search: { status: 200, body: { artist: [] } } }, 'Nobody Listed')
  ok('empty artist list → none', r.body.status === 'none')

  console.log('7. Matched artist with no listed shows → none')
  r = await lookup({ search: { status: 200, body: { artist: [A] } }, pages: { 'mbid-a': [{ status: 404 }] } }, 'Harbour Lights')
  ok('status none', r.body.status === 'none' && r.body.shows.length === 0)

  console.log('8. Failures → failed (previously reported as empty)')
  r = await lookup({ search: { status: 503 } }, 'Harbour Lights')
  ok('search 503 → failed', r.body.status === 'failed')
  r = await lookup({ search: { status: 429 } }, 'Harbour Lights')
  ok('search 429 (rate limit) → failed', r.body.status === 'failed')
  r = await lookup({ search: 'throw' }, 'Harbour Lights')
  ok('search network error → failed', r.body.status === 'failed')
  r = await lookup({ search: { status: 200, body: { artist: [A] } }, pages: { 'mbid-a': [{ status: 500 }, listed(20, 212), listed(20, 212)] } }, 'Harbour Lights')
  ok('first setlist page 500 → failed, not partial', r.body.status === 'failed' && r.body.shows.length === 0)
  r = await lookup({ search: { status: 200, body: { artist: [A] } }, pages: { 'mbid-a': ['throw', listed(20, 212), listed(20, 212)] } }, 'Harbour Lights')
  ok('first setlist page network error → failed', r.body.status === 'failed')

  console.log('9. A later page failing: an honestly labelled partial result')
  r = await lookup({ search: { status: 200, body: { artist: [A] } }, pages: { 'mbid-a': [listed(20, 212), { status: 500 }, listed(20, 212)] } }, 'Harbour Lights')
  ok('found with the 40 shows read, total 212', r.body.status === 'found' && r.body.shows.length === 40 && r.body.retrievedShows === 40 && r.body.totalShows === 212)
  ok('partial: true, complete: false', r.body.partial === true && r.body.complete === false)
  r = await lookup({ search: { status: 200, body: { artist: [A] } }, pages: { 'mbid-a': [listed(20, 30), 'throw', { status: 404 }] } }, 'Harbour Lights')
  ok('page 2 network error with shows still listed → partial', r.body.partial === true && r.body.shows.length === 20)
  r = await lookup({ search: { status: 200, body: { artist: [A] } }, pages: { 'mbid-a': [listed(20, 25), listed(5, 25), { status: 404 }] } }, 'Harbour Lights')
  ok('page 3 past the end (404) is not a gap: complete, 25 of 25', r.body.partial === false && r.body.complete === true && r.body.shows.length === 25)
  ok('first-listed year reported only when complete', typeof r.body.earliestYear === 'number')
  r = await lookup({ search: { status: 200, body: { artist: [A] } }, pages: { 'mbid-a': [listed(20, 20), { status: 500 }, { status: 500 }] } }, 'Harbour Lights')
  ok('failed pages beyond the listing (20 listed, 20 read) don\'t make it partial', r.body.partial === false && r.body.complete === true)

  console.log('10. Response shape kept for the existing fields')
  r = await lookup({ search: { status: 200, body: { artist: [A] } }, pages: { 'mbid-a': [listed(3, 3)] } }, 'Harbour Lights')
  const s0 = r.body.shows[0]
  ok('show fields unchanged', ['date', 'venue', 'city', 'country', 'songCount', 'songs', 'source'].every(k => k in s0) && s0.songCount === 2)
  ok('each show carries setlist.fm’s listing id (the import’s identity)', r.body.shows.every((s: any, i: number) => s.id === `3bd6f${i.toString(16)}`))
  ok('cities describe the shows read; earliestYear present (complete)', Array.isArray(r.body.cities) && r.body.cities.length === 2 && typeof r.body.earliestYear === 'number' && r.body.complete === true)

  console.log('11. A single exact match is a lookup, never a save')
  ok('GET has no write path: found returns data only', !('saved' in r.body))

  console.log('12. Request budget: per call and across the whole lookup flow')
  const big = { search: { status: 200, body: { artist: [A] } }, pages: { 'mbid-a': [listed(20, 212), listed(20, 212), listed(20, 212)] } }
  r = await lookup(big, 'Harbour Lights')
  ok('a call with no budget given spends at most 4 (search + 3 pages) and reports it', r.calls.length === 4 && r.body.requests === 4)
  r = await lookupB(big, 'Harbour Lights', 3)
  ok('budget 3: search + 2 pages (40 read), reported as 3', r.calls.length === 3 && r.body.requests === 3 && r.body.shows.length === 40)
  ok('pages not requested for lack of budget are not "pages that failed"', r.body.partial === false && r.body.complete === false)
  r = await lookupB(big, 'Harbour Lights', 1)
  ok('budget 1: no request at all, failed with reason budget', r.calls.length === 0 && r.body.status === 'failed' && r.body.reason === 'budget')
  r = await lookupB(big, 'Harbour Lights', 99)
  ok('a budget above the flow budget is clamped (still ≤ 4 in one call)', r.calls.length <= 4)
  // Whole flow: an ambiguous name (with previews), then a choice.
  const amb = { search: { status: 200, body: { artist: [A, B, { mbid: 'mbid-d', name: 'Harbour Lights' }] } }, pages: { 'mbid-a': [listed(20, 212), listed(20, 212), listed(20, 212)], 'mbid-b': [listed(3, 3)], 'mbid-d': [listed(5, 5)] } }
  const first = await lookupB(amb, 'Harbour Lights', 11)
  ok('ambiguous with three candidates: previews for two only (budget 11 − search − a choice − choosing another)', first.calls.length === 3 && first.body.requests === 3 && first.body.candidates.filter((c: any) => c.preview).length === 2 && first.body.candidates[2].preview === null)
  const second = await lookupB(amb, 'Harbour Lights', 11 - first.body.requests, 'mbid-a')
  ok('the choice that follows still reads the full 60', second.body.status === 'found' && second.body.shows.length === 60)
  const third = await lookupB(amb, 'Harbour Lights', 11 - first.body.requests - second.body.requests, 'mbid-d')
  ok('choosing another artist after that still reads in full (5 of 5)', third.body.status === 'found' && third.body.shows.length === 5 && third.body.complete === true)
  ok(`whole flow ≤ 11 requests (${first.calls.length} + ${second.calls.length} + ${third.calls.length})`, first.calls.length + second.calls.length + third.calls.length <= 11)
  ok('nothing is left for a further lookup, which is refused without a request', (await lookupB(amb, 'Harbour Lights', 11 - first.body.requests - second.body.requests - third.body.requests, 'mbid-a')).calls.length === 0)
  r = await lookupB(amb, 'Harbour Lights', 9)
  ok('with 9 left, no preview is read (two choices would need 8 after the search)', r.calls.length === 1 && r.body.candidates.every((c: any) => c.preview === null))

  console.log('13. Previews only when needed, and never blocking')
  const B2 = { mbid: 'mbid-e', name: 'Harbour Lights', disambiguation: 'Irish folk duo' }
  r = await lookup({ search: { status: 200, body: { artist: [B, B2] } } }, 'Harbour Lights')
  ok('distinct descriptions for every candidate → no preview request', fetchedSetlistsFor(r.calls).length === 0 && r.body.candidates.every((c: any) => c.preview === null))
  r = await lookup({ search: { status: 200, body: { artist: [A, B] } }, pages: { 'mbid-a': [{ status: 500 }], 'mbid-b': ['throw'] } }, 'Harbour Lights')
  ok('previews that fail (500, network) leave the chooser intact, without previews', r.body.status === 'ambiguous' && r.body.candidates.length === 2 && r.body.candidates.every((c: any) => c.preview === null))
  r = await lookup({ search: { status: 200, body: { artist: [A, B] } }, pages: { 'mbid-a': [listed(20, 212)], 'mbid-b': [{ status: 404 }] } }, 'Harbour Lights')
  const pa = r.body.candidates[0].preview, pb = r.body.candidates[1].preview
  ok('preview: setlist.fm’s listed count and the two most-listed cities of that page', pa.listed === 212 && pa.places.length === 2 && pa.places[0].endsWith(', Canada'))
  ok('preview: no year span unless the page held every listing', pa.years === null)
  ok('preview of an artist with nothing listed says 0', pb.listed === 0 && pb.places.length === 0)
  r = await lookup({ search: { status: 200, body: { artist: [A, B] } }, pages: { 'mbid-a': [listed(4, 4)], 'mbid-b': [listed(1, 1)] } }, 'Harbour Lights')
  ok('preview with every listing on the page gives the year span', Array.isArray(r.body.candidates[0].preview.years))
  const slow = await lookupSlow('Harbour Lights')
  ok('a preview that hangs is cut off by its timeout; the chooser returns', slow.body.status === 'ambiguous' && slow.body.candidates[0].preview === null && slow.ms < 6500, `${slow.ms}ms`)

  console.log('14. Places, coordinates and links describe the shows loaded')
  const rich = (i: number, city: any, songs: any[], extra: any = {}) => ({ id: `ab${i}`, eventDate: `0${1 + (i % 9)}-0${1 + (i % 9)}-2020`, url: `https://www.setlist.fm/setlist/harbour-lights/2020/hall-${i}-ab${i}.html`, venue: { name: `Hall ${i}`, city }, sets: { set: [{ song: songs }] }, ...extra })
  const TOR = { id: 'c1', name: 'Toronto', coords: { lat: 43.65, long: -79.38 }, country: { code: 'CA', name: 'Canada' } }
  const HFX = { id: 'c2', name: 'Halifax', coords: { lat: 44.65, long: -63.57 }, country: { code: 'CA', name: 'Canada' } }
  const DUB = { id: 'c3', name: 'Dublin', coords: { lat: 0, long: 0 }, country: { code: 'IE', name: 'Ireland' } }
  const NOC = { id: 'c4', name: 'Leeds', country: { code: 'GB', name: 'United Kingdom' } }
  const S = (n: string, x: any = {}) => ({ name: n, ...x })
  const twelve = Array.from({ length: 12 }, (_, i) => rich(i, [TOR, HFX, DUB, NOC][i % 4],
    i < 7 ? [S('Intro', { tape: true }), S('Low Tide Hymn'), S(''), S('Northbound'), S('low tide  hymn')] : [S('Intro', { tape: true }), S('Northbound')]))
  twelve[3].url = 'https://evil.example/setlist.html'
  r = await lookup({ search: { status: 200, body: { artist: [{ ...A, url: 'https://www.setlist.fm/setlists/harbour-lights-2bd6.html', disambiguation: 'Canadian folk band' }] } }, pages: { 'mbid-a': [{ status: 200, body: { total: 12, setlist: twelve } }] } }, 'Harbour Lights')
  ok('matched artist’s description and setlist.fm page returned', r.body.disambiguation === 'Canadian folk band' && r.body.artistUrl === 'https://www.setlist.fm/setlists/harbour-lights-2bd6.html')
  ok('four places, counted per show loaded', r.body.places.length === 4 && r.body.places.every((p: any) => p.shows === 3))
  ok('setlist.fm’s city coordinates kept for the map', r.body.places.find((p: any) => p.name === 'Toronto').lat === 43.65)
  ok('missing or 0,0 coordinates are no coordinates (still counted as a city)', r.body.places.find((p: any) => p.name === 'Dublin').lat === null && r.body.places.find((p: any) => p.name === 'Leeds').lng === null)
  ok('countries counted from the places loaded (3)', r.body.countries === 3)
  ok('shows carry no coordinates, so an approved import can’t store any', r.body.shows.every((s: any) => !Object.keys(s).some(k => /lat|lng|long|coord/i.test(k))))
  ok('each show keeps its own setlist.fm link', r.body.shows[0].url === twelve[0].url && r.body.shows[1].url === twelve[1].url)
  ok('a link that isn’t setlist.fm’s is dropped', r.body.shows[3].url === null)

  ok('the other artists this name’s search returned come back as `others` (no extra request), never the one shown', Array.isArray(r.body.others) && r.body.others.every((o: any) => o.mbid !== r.body.mbid))
  console.log('15. Most-listed song: once per show, no tapes, no blank titles')
  ok('the tape played at every show is never the most-listed song', !r.body.mostListed.titles.includes('Intro'))
  ok('Northbound: in all 12 setlists that include songs', JSON.stringify(r.body.mostListed.titles) === '["Northbound"]' && r.body.mostListed.shows === 12 && r.body.mostListed.setlistsWithSongs === 12)
  const once = rich(0, TOR, [S('Low Tide Hymn'), S('Low Tide Hymn'), S('Northbound')])
  const tapesOnly = rich(1, TOR, [S('Intro', { tape: true }), S(' ')])
  const set = (k: number) => Array.from({ length: k }, (_, i) => rich(i + 2, HFX, [S(i % 2 ? 'Low Tide Hymn' : 'Glasshouse')]))
  const m1 = mostListedSong([once, tapesOnly, ...set(10)])
  ok('a setlist of only tapes and blank titles doesn’t count as one with songs', m1.setlistsWithSongs === 11)
  ok('a song repeated in one setlist counts once for that show (Low Tide Hymn 6 of 11)', m1.mostListed !== null && m1.mostListed.titles[0] === 'Low Tide Hymn' && m1.mostListed.shows === 6)
  ok('fewer than 10 setlists with songs → no song insight', mostListedSong(set(9)).mostListed === null)
  const spread = Array.from({ length: 12 }, (_, i) => rich(i, TOR, [S(`Song ${i % 4}`)]))
  ok('top song in under half the setlists → no song insight', mostListedSong(spread).mostListed === null)
  const tie = mostListedSong(set(10))
  ok('ties are said as ties (Glasshouse, Low Tide Hymn: 5 of 10 each)', tie.mostListed !== null && JSON.stringify(tie.mostListed.titles) === '["Glasshouse","Low Tide Hymn"]' && tie.mostListed.shows === 5)

  console.log('16. First and latest listed only when every listing was loaded')
  ok('complete: first and latest listed given, with their links', r.body.complete === true && r.body.firstListed?.day && r.body.latestListed?.day && r.body.firstListed.day <= r.body.latestListed.day && typeof r.body.firstListed.url === 'string')
  r = await lookup(big, 'Harbour Lights')
  ok('not complete: neither is given', r.body.complete === false && r.body.firstListed === null && r.body.latestListed === null)

  console.log('17. Cached pages are keyed by the search and the chosen artist: never another artist’s history')
  // Three artists share a name, page numbers and cities; only their listing
  // ids and venues differ.
  const own = (mbid: string, n: number, total: number, p = 1) => ({ status: 200, body: { total, setlist: Array.from({ length: n }, (_, k) => ({
    id: `${mbid.slice(-1)}${p}${k.toString(16).padStart(2, '0')}`, eventDate: `0${1 + (k % 9)}-0${1 + (k % 9)}-2021`,
    venue: { name: `${mbid} hall ${k}`, city: { name: 'Halifax', country: { name: 'Canada' } } }, sets: { set: [{ song: [{ name: 'Northbound' }] }] } })) } })
  const X = { mbid: 'mbid-x', name: 'Harbour Lights' }, Y = { mbid: 'mbid-y', name: 'Harbour Lights', disambiguation: 'UK pub band' }, Z = { mbid: 'mbid-z', name: 'Harbour Lights' }
  const world = { search: { status: 200, body: { artist: [X, Y, Z] } }, pages: {
    'mbid-x': [own('mbid-x', 20, 50, 1), own('mbid-x', 20, 50, 2), own('mbid-x', 10, 50, 3)],
    'mbid-y': [{ status: 500 }, { status: 404 }, { status: 404 }],
    'mbid-z': [own('mbid-z', 5, 5, 1)] } }
  const onlyOf = (body: any, mbid: string) => body.status === 'found' && body.shows.length > 0 && body.shows.every((x: any) => x.venue.startsWith(`${mbid} hall`))
  nextCache = new Map(); cacheHits = 0
  for (const round of ['cold cache', 'warm cache']) {
    const amb = await lookupB(world, 'Harbour Lights', 11)
    ok(`${round}: chooser previews read for X (and Y, which fails), within budget`, amb.body.status === 'ambiguous' && amb.body.candidates[0].preview?.listed === 50 && amb.body.candidates[1].preview === null)
    const z = await lookupB(world, 'Harbour Lights', 4, 'mbid-z')
    ok(`${round}: choosing Z after X's page 1 was cached returns only Z's 5 listings`, onlyOf(z.body, 'mbid-z') && z.body.shows.length === 5)
    const x = await lookupB(world, 'Harbour Lights', 4, 'mbid-x')
    ok(`${round}: choosing X returns only X's 50 listings`, onlyOf(x.body, 'mbid-x') && x.body.shows.length === 50)
    const y = await lookupB(world, 'Harbour Lights', 4, 'mbid-y')
    ok(`${round}: Y's failed page is never cached as anything: still failed, not another artist's`, y.body.status === 'failed' && y.body.shows.length === 0)
  }
  ok('the warm round was served from the cache', cacheHits > 0, String(cacheHits))
  // A different search (another name) never reuses this name's results.
  const other = await lookupB({ search: { status: 200, body: { artist: [{ mbid: 'mbid-w', name: 'Lantern Road' }] } }, pages: { 'mbid-w': [own('mbid-w', 3, 3)] } }, 'Lantern Road', 4)
  ok('another name: its own search, its own artist', onlyOf(other.body, 'mbid-w'))
  // A failed preview, then a working page for the same artist later: the
  // choice reads it (only 200s are cached, so the failure didn't stick).
  const flaky = { ...world, pages: { ...world.pages, 'mbid-y': [{ status: 500 }] } }
  await lookupB(flaky, 'Harbour Lights', 11)
  const fixedY = { ...world, pages: { ...world.pages, 'mbid-y': [own('mbid-y', 6, 6, 1)] } }
  const yOk = await lookupB(fixedY, 'Harbour Lights', 4, 'mbid-y')
  ok('a preview that failed doesn’t stop the chosen artist loading once setlist.fm answers', onlyOf(yOk.body, 'mbid-y') && yOk.body.shows.length === 6)
  nextCache = null

  console.log(`\n${pass} passed, ${fail} failed`)
  process.exit(fail ? 1 : 0)
}
main().catch(e => { console.error(e); process.exit(1) })
