// Imported setlist.fm listings (a date, no start time) must never stand in for
// "the last show". Runs the real helpers as a signed-in fictional artist
// against a LOCAL Supabase stack (RLS and performances_visible apply), with
// mixed imported/captured history, ties, and no usable previous capture; plus
// the in-memory orderings Career and History use. Fictional data only; the
// fixture is removed at the end.
//
// npx ts-node --transpile-only -P scripts/tsconfig.json scripts/test-recent-captured.ts
import * as path from 'path'
import * as crypto from 'crypto'
import { execSync } from 'child_process'
import * as dotenv from 'dotenv'
import { createClient } from '@supabase/supabase-js'
import { loadRecentCapturedShows, newestWithSongs, capturedByStartDesc } from '../lib/recent-captured'
import { compareShowsNewestFirst, showDayKey } from '../lib/show-date'

const ROOT = path.join(__dirname, '..')
dotenv.config({ path: path.join(ROOT, '.env.local') })
const URL_ = process.env.NEXT_PUBLIC_SUPABASE_URL!
if (!/^http:\/\/(127\.0\.0\.1|localhost)/.test(URL_)) { console.error('REFUSING: not a local Supabase'); process.exit(1) }
const DB = process.env.LOCAL_DB_CONTAINER || 'supabase_db_setlistr-prodschema'
const SQL = (q: string) => execSync(`docker exec -i ${DB} psql -U postgres -At -v ON_ERROR_STOP=1`, { input: q }).toString().trim()
// Fixture rows bypass app triggers, as the repo's other local fixtures do.
const FIX = (q: string) => SQL(`begin; set local session_replication_role = replica; ${q} commit;`)

let pass = 0, fail = 0
const ok = (n: string, c: boolean, d = '') => { c ? pass++ : fail++; console.log(c ? '  ok  ' : '  FAIL', n, c ? '' : d) }
const REVIEWED = ['review', 'complete', 'completed', 'exported']
const EMAIL = 'recent-captured-check@example.test'

async function main() {
  const admin = createClient(URL_, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } })
  const password = 'Fx-' + crypto.randomBytes(12).toString('base64url')
  let uid = SQL(`select id from auth.users where email = '${EMAIL}'`)
  if (!uid) { const { data, error } = await admin.auth.admin.createUser({ email: EMAIL, password, email_confirm: true }); if (error) throw error; uid = data.user.id }
  else { const { error } = await admin.auth.admin.updateUserById(uid, { password }); if (error) throw error }
  SQL(`insert into profiles (id, email, artist_name, role) values ('${uid}', '${EMAIL}', 'Harbour Lights', 'artist') on conflict (id) do update set artist_name = excluded.artist_name;`)
  const sb = createClient(URL_, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { persistSession: false } })
  const { error: signErr } = await sb.auth.signInWithPassword({ email: EMAIL, password })
  if (signErr) throw signErr

  const clear = () => FIX(`delete from performance_songs where performance_id in (select id from performances where user_id = '${uid}'); delete from performances where user_id = '${uid}';`)
  const perf = (o: { venue: string; status?: string; started?: string | null; created?: string; date: string; source?: string }) =>
    FIX(`insert into performances (user_id, artist_name, venue_name, city, performance_date, status, started_at, created_at, data_source)
      values ('${uid}', 'Harbour Lights', '${o.venue.replace(/'/g, "''")}', 'Halifax', '${o.date}', '${o.status || 'complete'}',
        ${o.started ? `'${o.started}'` : 'null'}, '${o.created || o.started || '2026-11-01T00:00:00Z'}', '${o.source || 'captured'}') returning id;`)
      .split('\n').find(l => /^[0-9a-f-]{36}$/.test(l))!
  const songs = (id: string, n: number) => FIX(`insert into performance_songs (performance_id, title, artist, position, source, confusion_matrix_result)
      select '${id}', 'Song ' || g, 'Harbour Lights', g, 'manual', 'TBD' from generate_series(1, ${n}) g;`)
  const oldLastVenue = async () => (await sb.from('performances_visible').select('venue_name, data_source').eq('user_id', uid)
    .in('status', REVIEWED).not('venue_name', 'is', null).order('started_at', { ascending: false }).limit(1)).data?.[0]
  const oldPast = async () => (await sb.from('performances_visible').select('id, venue_name').eq('user_id', uid)
    .in('status', REVIEWED).order('started_at', { ascending: false }).limit(20)).data || []

  let r0: Awaited<ReturnType<typeof loadRecentCapturedShows>>
  try {
    console.log('1. Mixed history: 25 imported listings (some dated after the captures), two captured shows')
    clear()
    const c1 = perf({ venue: 'Lantern Hall', started: '2026-11-18T01:00:00Z', date: '2026-11-18T01:00:00Z' }); songs(c1, 12)
    const c2 = perf({ venue: 'Corktown Hall', status: 'review', started: '2026-11-26T02:00:00Z', date: '2026-11-26T02:00:00Z' }) // newest, no songs yet
    for (let i = 0; i < 25; i++) perf({ venue: `Listed Venue ${i}`, started: null, date: `2026-11-${String(28 - (i % 20)).padStart(2, '0')}`, created: '2026-11-29T12:00:00Z', source: 'setlistfm_imported' })
    const before = await oldLastVenue()
    ok('before: the old last-venue query picks an imported listing', before?.data_source === 'setlistfm_imported', JSON.stringify(before))
    const beforePast = await oldPast()
    ok('before: the old "past setlist" query (limit 20) is all imported, Lantern Hall crowded out', beforePast.length === 20 && !beforePast.some(p => p.id === c1))
    const recent = await loadRecentCapturedShows(sb as any, uid, { limit: 10, statuses: REVIEWED })
    ok('last venue = the newest captured show (Corktown Hall)', recent[0]?.id === c2, recent.map(r => r.venue_name).join(','))
    ok('no imported listing among the shortcuts', recent.length === 2)
    const { data: s } = await sb.from('performance_songs_visible').select('performance_id').in('performance_id', recent.map(r => r.id))
    const count = (id: string) => (s || []).filter(x => x.performance_id === id).length
    ok('"use your last setlist" = newest captured show WITH songs (Lantern Hall)', newestWithSongs(recent, count)?.id === c1)
    const past = await loadRecentCapturedShows(sb as any, uid, { limit: 20, statuses: REVIEWED })
    ok('"use a past setlist" list now includes Lantern Hall', past.some(p => p.id === c1))
    const upload = await loadRecentCapturedShows(sb as any, uid, { limit: 20 })
    ok('upload recent venues: captured only', upload.map(u => u.venue_name).join('|') === 'Corktown Hall|Lantern Hall')

    console.log('1b. Provenance, not a timestamp: other sources with a newer start are never used')
    clear()
    const cap = perf({ venue: 'Lantern Hall', started: '2026-11-18T01:00:00Z', date: '2026-11-18T01:00:00Z' }); songs(cap, 6)
    const tm = perf({ venue: 'Ticketed Arena', started: '2026-11-28T01:00:00Z', date: '2026-11-28', source: 'ticketmaster_imported' }); songs(tm, 6)
    const man = perf({ venue: 'Typed-In Bar', started: '2026-11-27T01:00:00Z', date: '2026-11-27', source: 'manual' }); songs(man, 6)
    const imp = perf({ venue: 'Listed With A Time', started: '2026-11-29T01:00:00Z', date: '2026-11-29', source: 'setlistfm_imported' }); songs(imp, 6)
    r0 = await loadRecentCapturedShows(sb as any, uid, { limit: 10, statuses: REVIEWED })
    ok('only the captured show is eligible, though three newer rows have a started_at', r0.length === 1 && r0[0].id === cap, r0.map(x => x.venue_name).join(','))
    const { data: s2 } = await sb.from('performance_songs_visible').select('performance_id').in('performance_id', r0.map(x => x.id))
    ok('"use your last setlist" offers the captured show', newestWithSongs(r0, id => (s2 || []).filter(x => x.performance_id === id).length)?.id === cap)
    ok('upload recent venues: captured only', (await loadRecentCapturedShows(sb as any, uid, { limit: 20 })).map(u => u.venue_name).join('|') === 'Lantern Hall')

    console.log('2. Ties')
    clear()
    const t1 = perf({ venue: 'Tie Early Created', started: '2026-11-20T02:00:00Z', created: '2026-11-20T03:00:00Z', date: '2026-11-20T02:00:00Z' })
    const t2 = perf({ venue: 'Tie Later Created', started: '2026-11-20T02:00:00Z', created: '2026-11-20T04:00:00Z', date: '2026-11-20T02:00:00Z' })
    let r = await loadRecentCapturedShows(sb as any, uid, { limit: 10, statuses: REVIEWED })
    ok('same start: the later-created show first', r[0]?.id === t2 && r[1]?.id === t1, r.map(x => x.venue_name).join(','))
    const t3 = perf({ venue: 'Tie Same Created', started: '2026-11-20T02:00:00Z', created: '2026-11-20T04:00:00Z', date: '2026-11-20T02:00:00Z' })
    r = await loadRecentCapturedShows(sb as any, uid, { limit: 10, statuses: REVIEWED })
    const want = [t2, t3].sort().reverse()[0]
    ok('same start and created: stable by id', r[0]?.id === want)
    const again = await loadRecentCapturedShows(sb as any, uid, { limit: 10, statuses: REVIEWED })
    ok('repeat reads give the same order', again.map(x => x.id).join() === r.map(x => x.id).join())

    console.log('3. No usable previous capture')
    clear()
    for (let i = 0; i < 3; i++) perf({ venue: `Listed Venue ${i}`, started: null, date: '2026-11-25', source: 'setlistfm_imported' })
    perf({ venue: '.', started: '2026-11-21T02:00:00Z', date: '2026-11-21T02:00:00Z' }) // placeholder venue
    perf({ venue: 'Still Live Hall', status: 'live', started: '2026-11-27T02:00:00Z', date: '2026-11-27T02:00:00Z' }) // not reviewed yet
    r = await loadRecentCapturedShows(sb as any, uid, { limit: 10, statuses: REVIEWED })
    ok('nothing to prefill or offer (no imported, placeholder or unfinished show used)', r.length === 0, r.map(x => x.venue_name).join(','))
    ok('no setlist offer', newestWithSongs(r, () => 1) === null)
  } finally {
    clear()
  }

  console.log('4. Career: last and first show by real start, captured only (in memory)')
  const rows = [
    { id: 'i1', data_source: 'setlistfm_imported', started_at: null, created_at: '2026-11-29T00:00:00Z' },
    { id: 'c1', data_source: 'captured', started_at: '2026-10-01T02:00:00Z', created_at: '2026-10-01T03:00:00Z' },
    { id: 'c2', data_source: 'captured', started_at: '2026-11-20T02:00:00Z', created_at: '2026-11-20T03:00:00Z' },
    { id: 'i2', data_source: 'setlistfm_imported', started_at: null, created_at: '2026-11-29T00:00:00Z' },
  ]
  for (const order of [rows, [...rows].reverse()]) {
    const by = capturedByStartDesc(order)
    ok(`last show c2, first show c1 (input order ${order[0].id}…)`, by[0]?.id === 'c2' && by[by.length - 1]?.id === 'c1' && by.length === 2)
  }
  ok('only imported → no last show', capturedByStartDesc([rows[0], rows[3]]).length === 0)
  const timed = [...rows, { id: 't1', data_source: 'ticketmaster_imported', started_at: '2026-11-28T02:00:00Z', created_at: '2026-11-28T03:00:00Z' },
    { id: 'm1', data_source: 'manual', started_at: '2026-11-27T02:00:00Z', created_at: '2026-11-27T03:00:00Z' },
    { id: 'i3', data_source: 'setlistfm_imported', started_at: '2026-11-29T02:00:00Z', created_at: '2026-11-29T03:00:00Z' },
    { id: 'u1', data_source: null, started_at: '2026-11-30T02:00:00Z', created_at: '2026-11-30T03:00:00Z' }]
  ok('non-captured rows with a start are still not the last show (c2 is)', capturedByStartDesc(timed)[0]?.id === 'c2' && capturedByStartDesc(timed).length === 2)

  console.log('5. History: by the day each show happened')
  const h = [
    { id: 'cap-nov20', started_at: '2026-11-20T02:00:00Z', performance_date: '2026-11-20T02:00:00Z', created_at: '2026-11-20T03:00:00Z', show_timezone: 'America/Halifax' },
    { id: 'imp-2019', started_at: null, performance_date: '2019-05-01', created_at: '2026-11-29T00:00:00Z' },
    { id: 'imp-nov25', started_at: null, performance_date: '2026-11-25', created_at: '2026-11-29T00:00:00Z' },
    { id: 'cap-nov25', started_at: '2026-11-25T23:00:00Z', performance_date: '2026-11-25T23:00:00Z', created_at: '2026-11-26T00:00:00Z', show_timezone: 'America/Halifax' },
  ]
  const sorted = [...h].sort(compareShowsNewestFirst).map(x => x.id)
  ok('imported listings sit at their own dates; same day: the captured show first', sorted.join(',') === 'cap-nov25,imp-nov25,cap-nov20,imp-2019', sorted.join(','))
  ok('date filter uses the show day: a 2019 listing is found in 2019', showDayKey(h[1]) === '2019-05-01')
  ok('…not on the day it was imported', showDayKey(h[1]) !== '2026-11-29')

  console.log(`\n${pass} passed, ${fail} failed`)
  process.exit(fail ? 1 : 0)
}
main().catch(e => { console.error(e); process.exit(1) })
