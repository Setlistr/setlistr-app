// Publisher dashboard: imported setlist.fm listings stay out of the
// unsubmitted count, the unclaimed estimate, the Recovery Queue and "last
// show"; totalShows counts fileable shows and listedShows the listings. Runs
// the real route handler against a LOCAL Supabase stack; only the admin
// session check is stood in for. Fictional data, removed at the end.
//
// npx ts-node --transpile-only -P scripts/tsconfig.json scripts/test-publisher-listed.ts
import * as path from 'path'
import { execSync } from 'child_process'
import * as dotenv from 'dotenv'
const Module = require('module')
const ROOT = path.join(__dirname, '..')
dotenv.config({ path: path.join(ROOT, '.env.local') })
if (!/^http:\/\/(127\.0\.0\.1|localhost)/.test(process.env.NEXT_PUBLIC_SUPABASE_URL || '')) { console.error('REFUSING: not a local Supabase'); process.exit(1) }
const origResolve = Module._resolveFilename
Module._resolveFilename = function (req: string, ...rest: any[]) {
  return origResolve.call(this, req.startsWith('@/') ? path.join(ROOT, req.slice(2)) : req, ...rest)
}
const { ADMIN_EMAILS } = require(path.join(ROOT, 'lib/admin-config.ts'))
// The signed-in admin, without a cookie session (the address is never printed).
require.cache[require.resolve(path.join(ROOT, 'lib/supabase/server.ts'))] = { exports: {
  createServerSupabaseClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: 'x', email: ADMIN_EMAILS[0] } } }) } }),
} } as any

const DB = process.env.LOCAL_DB_CONTAINER || 'supabase_db_setlistr-prodschema'
const SQL = (q: string) => execSync(`docker exec -i ${DB} psql -U postgres -At -v ON_ERROR_STOP=1`, { input: q }).toString().trim()
const FIX = (q: string) => SQL(`begin; set local session_replication_role = replica; ${q} commit;`)
let pass = 0, fail = 0
const ok = (n: string, c: boolean, d = '') => { c ? pass++ : fail++; console.log(c ? '  ok  ' : '  FAIL', n, c ? '' : d) }

async function main() {
  const uid = '7d3a1c55-5f0e-4c39-9a51-0c3f6f1b2e01', pub = '7d3a1c55-5f0e-4c39-9a51-0c3f6f1b2e02'
  const clear = () => FIX(`delete from publisher_roster where publisher_id = '${pub}'; delete from publisher_accounts where id = '${pub}';
    delete from performance_songs where performance_id in (select id from performances where user_id = '${uid}'); delete from performances where user_id = '${uid}';
    delete from profiles where id = '${uid}';`)
  clear()
  const day = (n: number) => new Date(Date.now() - n * 86400000).toISOString()
  FIX(`insert into profiles (id, email, artist_name, role, pro_affiliation) values ('${uid}', 'publisher-listed@example.test', 'Juniper Vale', 'artist', 'SOCAN');
    insert into publisher_accounts (id, name) values ('${pub}', 'Fictional Songs Ltd');
    insert into publisher_roster (publisher_id, artist_user_id, artist_name) values ('${pub}', '${uid}', 'Juniper Vale');`)
  const perf = (venue: string, started: string | null, date: string, source: string, sub: string | null = null) => FIX(`insert into performances (user_id, artist_name, venue_name, city, performance_date, status, started_at, created_at, data_source, submission_status)
    values ('${uid}', 'Juniper Vale', '${venue}', 'Halifax', '${date}', 'complete', ${started ? `'${started}'` : 'null'}, '${started || day(1)}', '${source}', ${sub ? `'${sub}'` : 'null'}) returning id;`).split('\n').find(l => /^[0-9a-f-]{36}$/.test(l))!
  const a = perf('Corner Hall', day(20), day(20).slice(0, 10), 'captured')
  const b = perf('Lantern Room', day(60), day(60).slice(0, 10), 'captured', 'submitted')
  for (const id of [a, b]) FIX(`insert into performance_songs (performance_id, title, artist, position, source, confusion_matrix_result) select '${id}', 'Song ' || g, 'Juniper Vale', g, 'manual', 'TBD' from generate_series(1, 10) g;`)
  for (let i = 0; i < 6; i++) perf(`Listed Hall ${i}`, null, `${2012 + i}-05-0${1 + i}`, 'setlistfm_imported')

  try {
    const { GET } = require(path.join(ROOT, 'app/api/publisher/dashboard/route.ts'))
    const res = await GET({ nextUrl: new URL(`http://localhost/api/publisher/dashboard?publisher_id=${pub}`) } as any)
    const body = await res.json()
    ok('200', res.status === 200, JSON.stringify(body).slice(0, 200))
    const artist = body.artists?.[0]
    ok('totalShows counts the 2 fileable shows; listedShows the 6 listings', artist?.totalShows === 2 && artist?.listedShows === 6, JSON.stringify({ t: artist?.totalShows, l: artist?.listedShows }))
    ok('unsubmitted: 1 (Corner Hall), listings not counted', artist?.unsubmitted === 1 && body.summary.unsubmittedShows === 1)
    ok('"N of M submitted" stays honest: 1 of 2', body.summary.totalShows - body.summary.unsubmittedShows === 1 && body.summary.totalShows === 2)
    ok('Recovery Queue: Corner Hall only', body.recoveryQueue.length === 1 && body.recoveryQueue[0].venue_name === 'Corner Hall', JSON.stringify(body.recoveryQueue.map((r: any) => r.venue_name)))
    ok('recent shows carry no listing', artist.recentShows.every((s: any) => !/Listed Hall/.test(s.venue_name)))
    ok('last show: Corner Hall (captured), not a listing', artist.lastShow?.venue_name === 'Corner Hall', JSON.stringify(artist.lastShow))
    ok('unclaimed estimate from Corner Hall only (10 songs × 2.5 = 25)', artist.estimatedUnclaimed === 25, String(artist.estimatedUnclaimed))
    ok('projected annual uses captured dates (not 1970 from a listing’s missing start)', body.summary.projectedAnnual > 25, String(body.summary.projectedAnnual))
  } finally { clear() }
  console.log(`\n${pass} passed, ${fail} failed`)
  process.exit(fail ? 1 : 0)
}
main().catch(e => { console.error(e); process.exit(1) })
