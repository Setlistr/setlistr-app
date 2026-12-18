// DB-free tests for lib/setlist-entries.ts — the named/unidentified rule
// Review, the recap and Home share.
//
// Run via:
//   npx ts-node --transpile-only -P scripts/tsconfig.json scripts/test-setlist-entries.ts

import { isNamedEntry, isUnresolvedEntry, summarizeEntries, entriesText } from '../lib/setlist-entries'

let pass = 0
let fail = 0
function check(name: string, cond: boolean, detail?: string) {
  if (cond) { pass++; console.log(`  ok   ${name}`) }
  else { fail++; console.log(`  FAIL ${name}${detail ? ' — ' + detail : ''}`) }
}

// Named in Review: stored source stays 'unidentified', a real title, artist_modified.
check('named: unidentified + title + artist_modified', isNamedEntry({ source: 'unidentified', title: 'Tidewater', artist_modified: true }))
check('named entry is not unresolved', !isUnresolvedEntry({ source: 'unidentified', title: 'Tidewater', artist_modified: true }))
check('title without artist_modified is not named', !isNamedEntry({ source: 'unidentified', title: 'Tidewater', artist_modified: false }))
check('title without artist_modified is still unresolved', isUnresolvedEntry({ source: 'unidentified', title: 'Tidewater', artist_modified: false }))
check('artist_modified null is not named', !isNamedEntry({ source: 'unidentified', title: 'Tidewater', artist_modified: null }))
check('"Unknown Song" is never named', !isNamedEntry({ source: 'unidentified', title: 'Unknown Song', artist_modified: true }))
check('"unknown song" (any case) is unresolved', isUnresolvedEntry({ source: 'unidentified', title: 'UNKNOWN SONG', artist_modified: true }))
check('empty title is unresolved', isUnresolvedEntry({ source: 'unidentified', title: '', artist_modified: true }))
check('null title is unresolved, whatever the source', isUnresolvedEntry({ source: 'fingerprint', title: null }))
check('recognised title is resolved', !isUnresolvedEntry({ source: 'fingerprint', title: 'Harbour Lights' }))
check('manual title is resolved', !isUnresolvedEntry({ source: 'manual', title: 'Harbour Lights' }))
check('null source with a title (added in Review) is resolved', !isUnresolvedEntry({ source: null, title: 'Harbour Lights', artist_modified: true }))
check('a recognised source is never "named" (only unidentified ones are)', !isNamedEntry({ source: 'fingerprint', title: 'Harbour Lights', artist_modified: true }))

const rows = [
  { source: 'fingerprint', title: 'Glasshouse' },
  { source: 'unidentified', title: '' },
  { source: 'unidentified', title: 'Tidewater', artist_modified: true },
  { source: 'manual', title: 'Northbound' },
  { source: 'unidentified', title: 'Unknown Song' },
]
const s = summarizeEntries(rows)
check('summary counts every entry', s.entries === 5, String(s.entries))
check('summary counts unresolved only', s.unidentified === 2, String(s.unidentified))
check('text with unidentified', entriesText(s) === '5 entries · 2 unidentified', entriesText(s))
check('text when all named', entriesText({ entries: 12, unidentified: 0 }) === '12 songs')
check('text singular song', entriesText({ entries: 1, unidentified: 0 }) === '1 song')
check('text singular entry', entriesText({ entries: 1, unidentified: 1 }) === '1 entry · 1 unidentified')
check('empty setlist', entriesText(summarizeEntries([])) === '0 songs')

console.log(`\n${pass} passed, ${fail} failed`)
if (fail > 0) process.exit(1)
