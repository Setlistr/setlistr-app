// The setlist CSV moved from Review to the claim sheet in Submissions: same
// headers and columns as the released Review export, offered first in the
// artist's own PRO's layout, and never a write to the show. Three corrections
// to the released values: quotes inside a value are doubled (RFC 4180), the
// date is written in the layout's PRO date format rather than the device's
// locale, and ASCAP's State column is blank (it held the country).
// npx ts-node --transpile-only -P scripts/tsconfig.json scripts/test-setlist-csv.ts
// Run it under other zones and locales too (TZ=Pacific/Auckland, LC_ALL=en_GB.UTF-8):
// every expected value below is a fixed string.
import { readFileSync } from 'fs'
import { join } from 'path'
import { buildSetlistCsv, orderedLayouts, CSV_LAYOUTS, type CsvLayout } from '../lib/setlist-csv'
import { showDay } from '../lib/show-date'

let pass = 0, fail = 0
function check(name: string, ok: boolean, got?: unknown) {
  ok ? pass++ : fail++
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}${ok || got === undefined ? '' : ` → ${JSON.stringify(got)}`}`)
}

// The released Review export (main f021702, generateExportCSV), copied
// verbatim minus the browser download and telemetry, as the reference.
function releasedCsv(pro: CsvLayout, performance: any, songs: any[], day: Date) {
  const date = day.toLocaleDateString()
  const confirmedSongs = songs.filter(s => s.source !== 'planned' && !s.isRemoved)
  const headers: Record<CsvLayout, string[]> = {
    SOCAN: ['Title', 'Artist', 'Composer', 'Publisher', 'ISRC', 'Duration', 'Date', 'Venue', 'City'],
    ASCAP: ['Title', 'Performer', 'Composer/Author', 'Publisher', 'ISRC', 'Venue', 'Date', 'City', 'State'],
    BMI:   ['Song Title', 'Artist', 'BMI Work #', 'Composer', 'Publisher', 'Venue Name', 'Date', 'City'],
  }
  const rows = confirmedSongs.map(s => {
    const c = s.composer || '', p = s.publisher || '', i = s.isrc || ''
    if (pro === 'SOCAN') return [s.title, s.artist, c, p, i, '', date, performance.venue_name, performance.city]
    if (pro === 'ASCAP') return [s.title, performance.artist_name, c, p, i, performance.venue_name, date, performance.city, performance.country || '']
    return [s.title, performance.artist_name, '', c, p, performance.venue_name, date, performance.city]
  })
  const csv = [headers[pro], ...rows].map(r => r.map(v => `"${v}"`).join(',')).join('\n')
  return { text: csv, filename: `${pro}-setlist-${performance.venue_name}-${date.replace(/\//g, '-')}.csv` }
}

const show = { venue_name: 'The Fern Room', city: 'Seattle', country: 'US', artist_name: 'Marlowe Finch' }
const day = new Date(2026, 10, 26)
const songs = [
  { title: 'Northbound', artist: 'Marlowe Finch', composer: 'M. Finch', publisher: 'Fern Songs', isrc: 'QZXYZ2600001', source: 'recognized' },
  { title: 'Salt & Cedar', artist: 'Marlowe Finch', composer: '', publisher: null, isrc: null, source: 'manual' },
  { title: 'Copper Sky', artist: 'Marlowe Finch', source: 'planned' },                 // planned, not marked played
  { title: 'Glasshouse', artist: 'Marlowe Finch', source: 'recognized', isRemoved: true }, // removed in Review
]
// Submissions' songs: removed rows never arrive (the view hides them); a
// planned-only row arrives flagged and is left out before building.
const fromSubmissions = songs.filter(s => !s.isRemoved && s.source !== 'planned')

// A minimal RFC 4180 reader: quoted fields, "" for a quote inside one.
function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = [], field = '', i = 0, quoted = false
  while (i < text.length) {
    const ch = text[i]
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i += 2; continue }
      if (ch === '"') { quoted = false; i++; continue }
      field += ch; i++; continue
    }
    if (ch === '"') { if (field !== '') throw new Error(`stray quote at ${i}`); quoted = true; i++; continue }
    if (ch === ',') { row.push(field); field = ''; i++; continue }
    if (ch === '\n') { row.push(field); rows.push(row); row = []; field = ''; i++; continue }
    field += ch; i++
  }
  if (quoted) throw new Error('unterminated quote')
  row.push(field); rows.push(row)
  return rows
}

// The layout's date, as written (pro-rules dateFormat: SOCAN ISO, ASCAP and BMI MDY).
const WANT_DATE: Record<CsvLayout, string> = { SOCAN: '2026-11-26', ASCAP: '11/26/2026', BMI: '11/26/2026' }
const DATE_COL: Record<CsvLayout, number> = { SOCAN: 6, ASCAP: 6, BMI: 6 }

for (const layout of CSV_LAYOUTS) {
  const want = parseCsv(releasedCsv(layout, show, songs, day).text), got = buildSetlistCsv(layout, show, fromSubmissions, day)
  const rows = parseCsv(got.text)
  check(`${layout}: released headers`, JSON.stringify(rows[0]) === JSON.stringify(want[0]), rows[0])
  check(`${layout}: one row per played song`, rows.length === want.length, rows.length)
  check(`${layout}: date written in the layout's format`, rows.slice(1).every(r => r[DATE_COL[layout]] === WANT_DATE[layout]), rows.slice(1).map(r => r[DATE_COL[layout]]))
  if (layout === 'ASCAP') check('ASCAP: State blank (no stored field holds a state or province)', rows.slice(1).every(r => r[8] === ''), rows.slice(1).map(r => r[8]))
  // Every other column is the released value.
  const others = (r: string[]) => r.filter((_, k) => k !== DATE_COL[layout] && !(layout === 'ASCAP' && k === 8))
  check(`${layout}: every other column as released`, rows.slice(1).every((r, k) => JSON.stringify(others(r)) === JSON.stringify(others(want[k + 1]))), got.text)
  check(`${layout}: file name pattern kept, with the written date`, got.filename === `${layout}-setlist-The Fern Room-${WANT_DATE[layout].replace(/\//g, '-')}.csv`, got.filename)
}
check('empty setlist: header row only, as before', buildSetlistCsv('BMI', show, [], day).text === releasedCsv('BMI', show, [], day).text.split('\n')[0])

// Quotes inside a value: doubled, and read back exactly.
const quoted = [{ title: 'Say "When"', artist: 'Marlowe Finch', composer: 'A "Q" Quill', publisher: null, isrc: null }]
for (const layout of CSV_LAYOUTS) {
  const text = buildSetlistCsv(layout, { ...show, venue_name: 'The "Fern" Room' }, quoted, day).text
  let rows: string[][] = []
  try { rows = parseCsv(text) } catch (e) { check(`${layout}: quotes parse`, false, String(e)); continue }
  check(`${layout}: a title with quotes reads back exactly`, rows[1][0] === 'Say "When"', rows[1][0])
  check(`${layout}: a writer and venue with quotes read back exactly`, rows[1].includes('A "Q" Quill') && rows[1].includes('The "Fern" Room'), rows[1])
  check(`${layout}: every row has the header's column count`, rows.every(r => r.length === rows[0].length), rows.map(r => r.length))
}
check('a value with a comma stays one column', parseCsv(buildSetlistCsv('SOCAN', show, [{ title: 'Salt, Cedar', artist: 'Marlowe Finch' }], day).text)[1][0] === 'Salt, Cedar')

// The show's calendar day, whatever this process's zone (showDay, as the claim sheet).
const late = showDay({ started_at: '2026-12-27T07:30:00Z' }, 'America/Vancouver')!       // 11:30 PM Dec 26 in Vancouver
const early = showDay({ started_at: '2026-12-26T05:30:00Z' }, 'Pacific/Auckland')!        // 6:30 PM Dec 26 in Auckland
const dateOnly = showDay({ performance_date: '2026-03-04', started_at: '2026-03-04T23:00:00Z' }, null)!
const dateOf = (layout: CsvLayout, d: Date) => parseCsv(buildSetlistCsv(layout, show, [songs[0]], d).text)[1][6]
check('late set in Vancouver: Dec 26, not Dec 27 (ASCAP)', dateOf('ASCAP', late) === '12/26/2026', dateOf('ASCAP', late))
check('late set in Vancouver: Dec 26 (SOCAN)', dateOf('SOCAN', late) === '2026-12-26', dateOf('SOCAN', late))
check('evening set in Auckland: Dec 26, not Dec 25 (BMI)', dateOf('BMI', early) === '12/26/2026', dateOf('BMI', early))
check('date-only show: March 4 in every layout, never April 3', dateOf('ASCAP', dateOnly) === '03/04/2026' && dateOf('BMI', dateOnly) === '03/04/2026' && dateOf('SOCAN', dateOnly) === '2026-03-04', [dateOf('ASCAP', dateOnly), dateOf('SOCAN', dateOnly)])

// Source checks: the layout's date comes from the shared helper; no locale date.
const lib = readFileSync(join(__dirname, '..', 'lib/setlist-csv.ts'), 'utf8')
check('lib: date from formatClaimDate with the layout\'s PRO date format', lib.includes('formatClaimDate(showDate, PRO_RULES[layout].dateFormat)'))
check('lib: no locale-dependent date', !/toLocaleDateString|toLocaleString/.test(lib))

// Order: the artist's own PRO first when it has a layout; never a new layout.
check('SOCAN artist: SOCAN first', orderedLayouts('SOCAN').join() === 'SOCAN,ASCAP,BMI')
check('BMI artist: BMI first', orderedLayouts('BMI').join() === 'BMI,SOCAN,ASCAP')
check('ASCAP artist: ASCAP first', orderedLayouts('ASCAP').join() === 'ASCAP,SOCAN,BMI')
for (const code of ['PRS', 'APRA', 'SESAC', 'GMR', null]) {
  check(`${code ?? 'no PRO'}: the released three, no invented layout`, orderedLayouts(code).join() === 'SOCAN,ASCAP,BMI')
}

// Source checks: Review no longer exports; the claim sheet's downloads never record a submission.
const root = join(__dirname, '..')
const review = readFileSync(join(root, 'app/app/review/[id]/page.tsx'), 'utf8')
const submit = readFileSync(join(root, 'app/app/submit/[id]/page.tsx'), 'utf8')
check('Review: no CSV export left', !/Export CSV|generateExportCSV|export_generated|text\/csv/.test(review))
const fn = (name: string) => { const a = submit.indexOf(`async function ${name}(`); return submit.slice(a, submit.indexOf('\n  }\n', a)) }
for (const name of ['downloadCsv', 'download']) {
  const body = fn(name)
  check(`Submissions ${name}(): no write to the show (no update/insert/markSubmitted)`, body.length > 100 && !/\.update\(|\.insert\(|\.upsert\(|markSubmitted|submission_status/.test(body))
}
check('Submissions: the CSV section is folded (details) and holds the CSV', /<details className="sb-more"[^>]*>\s*<summary[^>]*>\s*\{otherLabel\}/.test(submit) && submit.includes('downloadCsv(layout)'))
check('Submissions: "Other formats" only when the PRO has a layout; otherwise "Other CSV layouts"', submit.includes("const otherLabel = ownLayout ? 'Other formats' : 'Other CSV layouts'"))
check('Submissions: no-layout PRO wording, no compatibility claimed', submit.includes('These layouts are for SOCAN, ASCAP and BMI. Compatibility with ') && submit.includes('PRO hasn’t been confirmed.'))
check('Submissions: layouts ordered by the show owner\'s PRO (rule from the loaded owner profile)', submit.includes('orderedLayouts(rule?.code)'))

console.log(`${pass} passed, ${fail} failed`)
if (fail) process.exit(1)
