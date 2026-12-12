// Unit tests for lib/tonightShows.ts ("Tonight's show, one tap").
// Run: npx ts-node --transpile-only -P scripts/tsconfig.json scripts/test-tonight-shows.ts
import { tonightShows, confirmWhenText, isValidZone, startEligibility, startRefusalText } from '../lib/tonightShows'

let pass = 0, fail = 0
const check = (n: string, c: boolean, d?: unknown) => { if (c) { pass++; console.log('  ok  ', n) } else { fail++; console.log('  FAIL', n, d === undefined ? '' : JSON.stringify(d)) } }
const s = (id: string, scheduled_at: string | null, timezone: string | null, local_date: string | null = null) => ({ id, scheduled_at, timezone, local_date })
const ids = (r: { show: { id: string } }[]) => r.map(x => x.show.id).join(',')
const CHI = 'America/Chicago', NY = 'America/New_York'

// 6:40 PM CDT, Wed 2026-10-28 (23:40Z); the device is in Chicago unless stated.
const evening = new Date('2026-10-28T23:40:00Z')

console.log('— Eligibility (discoverability, not evidence)')
check('8 PM tonight is offered', tonightShows([s('a', '2026-10-29T01:00:00Z', CHI)], evening, CHI).length === 1)
check('two tonight, ordered by start time; none chosen', ids(tonightShows([s('late', '2026-10-29T03:30:00Z', CHI), s('early', '2026-10-29T00:00:00Z', CHI)], evening, CHI)) === 'early,late')
check('tomorrow 8 PM (25 h away) is not offered', tonightShows([s('t', '2026-10-30T01:00:00Z', CHI)], evening, CHI).length === 0)
check('12:30 AM tomorrow (within 12 h) is offered', tonightShows([s('n', '2026-10-29T05:30:00Z', CHI)], evening, CHI).length === 1)
const afterMidnight = new Date('2026-10-29T05:15:00Z') // 12:15 AM CDT Thu
check('11:30 PM show still offered at 12:15 AM (6 h look-back)', tonightShows([s('m', '2026-10-29T04:30:00Z', CHI)], afterMidnight, CHI).length === 1)
check('a show 7 h past on a previous day is not offered', tonightShows([s('old', '2026-10-28T22:00:00Z', CHI)], afterMidnight, CHI).length === 0)
check('a morning show earlier on its own local today is still offered', tonightShows([s('am', '2026-10-28T15:00:00Z', CHI)], evening, CHI).length === 1)
check('the show’s zone decides "today", not the device’s (device in Sydney)', tonightShows([s('z', '2026-10-29T01:00:00Z', CHI)], evening, 'Australia/Sydney').length === 1)
check('DST fall-back night: the stored instant decides', tonightShows([s('dst', '2026-11-01T07:30:00Z', CHI)], new Date('2026-11-01T05:00:00Z'), CHI).length === 1)

console.log('— Missing or invalid time zones are never inferred from the phone')
check('invalid zone: not offered', tonightShows([s('bad', '2026-10-29T01:00:00Z', 'Not/AZone')], evening, CHI).length === 0)
check('missing zone: not offered', tonightShows([s('none', '2026-10-29T01:00:00Z', null)], evening, CHI).length === 0)
check('isValidZone', isValidZone(CHI) && !isValidZone('') && !isValidZone(null) && !isValidZone('Mars/Base'))

console.log('— Date-only bookings')
check('today: needs a start time (no Start)', (() => { const r = tonightShows([s('d', null, CHI, '2026-10-28')], evening, CHI); return r.length === 1 && r[0].kind === 'needs_time' && r[0].timeText === null })())
check('tomorrow: not offered', tonightShows([s('d2', null, CHI, '2026-10-29')], evening, CHI).length === 0)
check('after timed shows the same day', ids(tonightShows([s('d', null, CHI, '2026-10-28'), s('a', '2026-10-29T01:00:00Z', CHI)], evening, CHI)) === 'a,d')

console.log('— Labels (separate from eligibility)')
const one = (show: ReturnType<typeof s>, now: Date, dev: string | null) => tonightShows([show], now, dev)[0]
check('today, same zone: "Today", "8:00 PM" (no zone needed)', (() => { const r = one(s('a', '2026-10-29T01:00:00Z', CHI), evening, CHI); return r.dayText === 'Today' && r.timeText === '8:00 PM' })(), one(s('a', '2026-10-29T01:00:00Z', CHI), evening, CHI))
check('today, other zone: "8:00 PM EDT"', (() => { const r = one(s('ny', '2026-10-29T00:00:00Z', NY), evening, CHI); return r.dayText === 'Today' && r.timeText === '8:00 PM EDT' })(), one(s('ny', '2026-10-29T00:00:00Z', NY), evening, CHI))
check('tomorrow: "Tomorrow", zone shown ("12:30 AM CDT")', (() => { const r = one(s('n', '2026-10-29T05:30:00Z', CHI), evening, CHI); return r.dayText === 'Tomorrow' && r.timeText === '12:30 AM CDT' })(), one(s('n', '2026-10-29T05:30:00Z', CHI), evening, CHI))
check('previous day: its actual local date and zone ("Wed, Oct 28", "11:30 PM CDT")', (() => { const r = one(s('m', '2026-10-29T04:30:00Z', CHI), afterMidnight, CHI); return r.dayText === 'Wed, Oct 28' && r.timeText === '11:30 PM CDT' })(), one(s('m', '2026-10-29T04:30:00Z', CHI), afterMidnight, CHI))
check('unknown device zone: venue zone always shown', one(s('a', '2026-10-29T01:00:00Z', CHI), evening, null).timeText === '8:00 PM CDT')

console.log('— Confirmation date text')
check('"Wed, Oct 28 (today), 8:00 PM CDT"', confirmWhenText('2026-10-29T01:00:00Z', CHI, evening) === 'Wed, Oct 28 (today), 8:00 PM CDT', confirmWhenText('2026-10-29T01:00:00Z', CHI, evening))
check('after midnight: "Wed, Oct 28 (yesterday), 11:30 PM CDT"', confirmWhenText('2026-10-29T04:30:00Z', CHI, afterMidnight) === 'Wed, Oct 28 (yesterday), 11:30 PM CDT', confirmWhenText('2026-10-29T04:30:00Z', CHI, afterMidnight))
check('tomorrow: "Thu, Oct 29 (tomorrow), 12:30 AM CDT"', confirmWhenText('2026-10-29T05:30:00Z', CHI, evening) === 'Thu, Oct 29 (tomorrow), 12:30 AM CDT', confirmWhenText('2026-10-29T05:30:00Z', CHI, evening))

console.log('— Start eligibility: one rule for every Start on a booking (and the start route)')
const TOR = 'America/Toronto'
const dec26 = s('dec26', '2026-12-27T02:00:00Z', TOR)     // Sat Dec 26, 9:00 PM EST
const dec31 = s('dec31', '2027-01-01T03:00:00Z', TOR)     // Thu Dec 31, 10:00 PM EST
const nye = new Date('2027-01-01T02:30:00Z')              // Dec 31, 9:30 PM EST
const boxing = new Date('2026-12-27T01:00:00Z')           // Dec 26, 8:00 PM EST
const e = (show: ReturnType<typeof s>, now: Date) => startEligibility(show, now)
check('an unstarted Dec 26 booking is NOT startable on Dec 31 (overdue)', (() => { const r = e(dec26, nye); return !r.ok && r.reason === 'overdue' && r.venueDate === '2026-12-26' })(), e(dec26, nye))
check('the Dec 31 booking IS startable on Dec 31', e(dec31, nye).ok)
check('the Dec 31 booking is NOT startable on Dec 26 (not yet: no "start early" days ahead)', (() => { const r = e(dec31, boxing); return !r.ok && r.reason === 'not_yet' })(), e(dec31, boxing))
check('Dec 26 tonight: startable an hour early (look-ahead)', e(dec26, boxing).ok)
check('venue-local midnight: an 11:30 PM set still startable at 12:45 AM next day', e(s('late', '2026-12-27T04:30:00Z', TOR), new Date('2026-12-27T05:45:00Z')).ok)
check('…but not 7 h after its start on the next day', (() => { const r = e(s('late', '2026-12-27T04:30:00Z', TOR), new Date('2026-12-27T11:31:00Z')); return !r.ok && r.reason === 'overdue' })())
check('a 12:30 AM Jan 1 set is startable at 9:30 PM Dec 31 (look-ahead across midnight)', e(s('nyd', '2027-01-01T05:30:00Z', TOR), nye).ok)
check('the venue’s clock decides, not UTC: 9 PM Dec 26 in Toronto is Dec 27 UTC and still Dec 26 there', (() => { const r = e(dec26, new Date('2026-12-27T04:59:00Z')); return r.ok })())
check('Tokyo venue, same instant: its own date decides (Dec 27 there)', (() => { const r = e(s('tyo', '2026-12-26T12:00:00Z', 'Asia/Tokyo'), new Date('2026-12-27T13:00:00Z')); return !r.ok && r.reason === 'overdue' && r.venueDate === '2026-12-26' })())
check('date-only booking: past date is overdue; today needs a time', (() => { const a = e(s('d1', null, TOR, '2026-12-26'), nye), b = e(s('d2', null, TOR, '2026-12-31'), nye); return !a.ok && a.reason === 'overdue' && !b.ok && b.reason === 'needs_time' })())
check('invalid or missing zone: not startable (never inferred)', (() => { const a = e(s('x', '2027-01-01T03:00:00Z', 'Not/AZone'), nye), b = e(s('y', '2027-01-01T03:00:00Z', null), nye); return !a.ok && a.reason === 'invalid_zone' && !b.ok && b.reason === 'invalid_zone' })())
check('refusal text names the booking’s date and offers the existing routes', (() => { const r = e(dec26, nye); if (r.ok) return false; const t = startRefusalText(r); return /Sat, Dec 26/.test(t) && /start tonight’s booking or a new show/.test(t) && /upload a recording or add the setlist from New show/.test(t) })(), (() => { const r = e(dec26, nye); return r.ok ? null : startRefusalText(r) })())
check('not-yet text names the later date', (() => { const r = e(dec31, boxing); return !r.ok && /Thu, Dec 31/.test(startRefusalText(r)) && /on the day of the show/.test(startRefusalText(r)) })())
// Exact boundaries (lib comment): earlier of (day start, start − 12 h) to later of (day end, start + 6 h).
check('9 PM booking: opens at 12:00 AM that day (21 h early), not at 11:59 PM the day before', e(dec26, new Date('2026-12-26T05:00:00Z')).ok && !e(dec26, new Date('2026-12-26T04:59:00Z')).ok)
check('9 PM booking: still startable at 3:00 AM, not at 3:01 AM', e(dec26, new Date('2026-12-27T08:00:00Z')).ok && !e(dec26, new Date('2026-12-27T08:01:00Z')).ok)
check('12:30 AM booking: opens 12:30 PM the day before; startable at 11:59 PM its own day (23.5 h after)', (() => { const b = s('b', '2026-12-27T05:30:00Z', TOR); return e(b, new Date('2026-12-26T17:30:00Z')).ok && !e(b, new Date('2026-12-26T17:29:00Z')).ok && e(b, new Date('2026-12-28T04:59:00Z')).ok && !e(b, new Date('2026-12-28T05:00:00Z')).ok })())
// The Tonight row and startEligibility are the same rule: across zones and a
// sweep of instants, a timed booking is offered in the Tonight row exactly
// when it is startable.
{
  const zones = [TOR, 'America/Los_Angeles', 'Europe/London', 'Asia/Tokyo', 'Australia/Lord_Howe', 'Pacific/Kiritimati', 'America/St_Johns']
  let agree = 0, total = 0, firstMismatch: unknown = null
  for (const z of zones) for (let h = -40; h <= 40; h += 1.5) {
    const show = s(`${z}${h}`, '2026-12-27T02:00:00Z', z)
    const now = new Date(Date.parse('2026-12-27T02:00:00Z') + h * 3600_000)
    const inRow = tonightShows([show], now, z).some(i => i.kind === 'startable')
    total++; if (inRow === e(show, now).ok) agree++; else if (!firstMismatch) firstMismatch = { z, h }
  }
  check(`Tonight row ≡ startEligibility (${agree}/${total} instants × zones)`, agree === total, firstMismatch)
}

console.log(`\n${pass} passed, ${fail} failed`)
if (fail) process.exit(1)
