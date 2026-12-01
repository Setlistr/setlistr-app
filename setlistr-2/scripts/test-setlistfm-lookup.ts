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

;(global as any).fetch = async (input: any) => {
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

  console.log('2. Two exact matches → ambiguous, nothing read for either')
  r = await lookup({ search: { status: 200, body: { artist: [A, B, C] } } }, 'Harbour Lights')
  ok('status ambiguous', r.body.status === 'ambiguous')
  ok('candidates are the two exact matches, with disambiguation', r.body.candidates.length === 2 && r.body.candidates[1].disambiguation === 'UK pub band')
  ok('no setlists requested', fetchedSetlistsFor(r.calls).length === 0)
  ok('no shows returned', r.body.shows.length === 0 && r.body.totalShows === 0)

  console.log('3. Only a non-exact match → ambiguous (previously auto-picked artists[0])')
  r = await lookup({ search: { status: 200, body: { artist: [C] } } }, 'Harbour Lights')
  ok('status ambiguous with the one candidate', r.body.status === 'ambiguous' && r.body.candidates.length === 1 && r.body.candidates[0].mbid === 'mbid-c')
  ok('no setlists requested', fetchedSetlistsFor(r.calls).length === 0)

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

  console.log(`\n${pass} passed, ${fail} failed`)
  process.exit(fail ? 1 : 0)
}
main().catch(e => { console.error(e); process.exit(1) })
