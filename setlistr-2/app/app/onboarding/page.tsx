'use client'
import { useState, useEffect, useRef } from 'react'
import { useRouter } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'
import { ArrowRight, ChevronDown } from 'lucide-react'
import { useSessionGuard } from '@/lib/useSessionGuard'
import { hasEverBeenConnected } from '@/lib/teamConnectionHistory'
import { FLOW_BUDGET, PER_CALL_MAX } from '@/lib/setlistfm-lookup'
import { primaryBtn, secondaryBtn, textAction, CONTROL_CSS } from '@/components/ui/controls'
import { Skeleton } from '@/components/ui/Skeleton'
import { RevealMap, type RevealPlace } from '@/components/onboarding/RevealMap'

const C = {
  bg: 'var(--sl-bg)', card: 'var(--sl-surface)',
  border: 'color-mix(in srgb, var(--sl-text) 7%, transparent)', borderGold: 'color-mix(in srgb, var(--sl-accent) 30%, transparent)',
  input: 'var(--sl-input-bg)', text: 'var(--sl-text)', secondary: 'var(--sl-text-2)', muted: 'var(--sl-text-3)',
  gold: 'var(--sl-accent)', goldDim: 'color-mix(in srgb, var(--sl-accent) 10%, transparent)',
  green: 'var(--sl-ok)', greenDim: 'color-mix(in srgb, var(--sl-ok) 8%, transparent)',
  red: 'var(--sl-danger)', redDim: 'color-mix(in srgb, var(--sl-danger) 8%, transparent)',
}

const PRO_OPTIONS = ['SOCAN', 'ASCAP', 'BMI', 'SESAC', 'GMR', 'APRA', 'PRS', 'Other', 'Not sure']

type CandidatePreview = { listed: number; places: string[]; years: [number, number] | null }
type HistoryCandidate = { mbid: string; name: string; disambiguation: string | null; preview: CandidatePreview | null }
type ListedShow = { id: string | null; url: string | null; date: string; venue: string; city: string; country: string; songCount: number; songs: string[]; source: 'setlistfm' }
type ListedShowRef = { day: string; venue: string; city: string; url: string | null }

type CareerData = {
  // 'choose': setlist.fm has several artists for this name — the person picks.
  // 'failed': setlist.fm couldn't be read — not the same as finding nothing.
  state: 'loading' | 'found' | 'empty' | 'choose' | 'failed'
  // Everything below describes the listed shows actually loaded (shows);
  // totalShows is setlist.fm's own listing count, context only.
  totalShows: number
  shows: ListedShow[]
  places: RevealPlace[]
  countries: number
  artistName: string
  matchedName: string
  disambiguation: string | null
  artistUrl: string | null
  candidates: HistoryCandidate[]
  // The other artists the name's search returned, for "Choose another artist".
  others: HistoryCandidate[]
  // The setlist.fm artist whose listings are shown.
  mbid: string | null
  // partial: a page that should have held shows didn't load.
  // complete: every listed show was loaded. Only then is anything called
  // the "first" or "latest" listed (setlist.fm doesn't document its order).
  partial: boolean
  complete: boolean
  mostListed: { titles: string[]; shows: number; setlistsWithSongs: number } | null
  firstListed: ListedShowRef | null
}

const EMPTY_CAREER: CareerData = {
  state: 'loading', totalShows: 0, shows: [], places: [], countries: 0, artistName: '', matchedName: '',
  disambiguation: null, artistUrl: null, candidates: [], others: [], mbid: null, partial: false, complete: false, mostListed: null, firstListed: null,
}

// YYYY-MM-DD (a listed calendar day) as "Oct 10, 2026", with no time zone shift.
function fmtDay(day: string): string {
  const [y, m, d] = day.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
}
// setlist.fm's DD-MM-YYYY as YYYY-MM-DD (for ordering and display only).
function dayOf(v: string): string | null {
  const m = /^(\d{2})-(\d{2})-(\d{4})$/.exec(v || '')
  return m ? `${m[3]}-${m[2]}-${m[1]}` : null
}
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

// Type: the app's established scale (docs/ui-standard.md): one 28px title,
// 15–16px body, an 11.5px label.
const overlineStyle: React.CSSProperties = { fontSize: 11.5, fontWeight: 700, letterSpacing: '0.16em', textTransform: 'uppercase', color: 'var(--sl-gold-text)', margin: '0 0 8px' }
const titleStyle: React.CSSProperties = { fontSize: 28, fontWeight: 800, letterSpacing: '-0.02em', lineHeight: 1.15, color: C.text, margin: 0, textWrap: 'balance', overflowWrap: 'anywhere' } as React.CSSProperties
const bodyStyle: React.CSSProperties = { fontSize: 15, color: C.secondary, lineHeight: 1.5, margin: '8px 0 0' }
const noteStyle: React.CSSProperties = { fontSize: 14, color: C.muted, lineHeight: 1.45, margin: '4px 0 0' }
const linkStyle: React.CSSProperties = { color: 'var(--sl-gold-text)', fontWeight: 700, textDecoration: 'none' }
// The artist's name leads the reveal; where they played comes right after it.
const nameStyle: React.CSSProperties = { fontSize: 34, fontWeight: 800, letterSpacing: '-0.02em', lineHeight: 1.1, color: C.text, margin: 0, textWrap: 'balance', overflowWrap: 'anywhere' } as React.CSSProperties
const leadStyle: React.CSSProperties = { fontSize: 20, fontWeight: 700, letterSpacing: '-0.01em', color: C.text, margin: 0, lineHeight: 1.3 }
// Action buttons in capitals, as onboarding's first step already is.
const CAPS: React.CSSProperties = { textTransform: 'uppercase', letterSpacing: '0.06em' }
const capsPrimary: React.CSSProperties = { ...primaryBtn, ...CAPS, fontSize: 15 }
const capsSecondary: React.CSSProperties = { ...secondaryBtn, ...CAPS, fontSize: 14 }
const capsText: React.CSSProperties = { ...textAction, ...CAPS, fontSize: 13.5 }

export default function OnboardingPage() {
  const router = useRouter()
  const [step, setStep] = useState(1)
  const [fullName, setFullName] = useState('')
  const [artistName, setArtistName] = useState('')
  const [proAffiliation, setProAffiliation] = useState('')
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [checking, setChecking] = useState(true)
  const careerFetchedRef = useRef(false)

  // Session-bound write contract (hotfix/session-bound-forms): the subject
  // this onboarding flow was loaded for, bound once at mount and never
  // re-resolved from a fresh auth.getUser() call inside handleStep1. A
  // later save always targets this exact subject — never whatever account
  // happens to be authenticated at click time.
  const [subjectId, setSubjectId] = useState<string | null>(null)
  const [subjectUpdatedAt, setSubjectUpdatedAt] = useState<string | null>(null)
  const sessionGuard = useSessionGuard(subjectId)

  // Career reveal state
  const [career, setCareer] = useState<CareerData>(EMPTY_CAREER)
  // What the server reports after an approved save, shown in place of the
  // approval before continuing to Home.
  const [historyResult, setHistoryResult] = useState<{ saved: number; alreadyAdded: number; undated: number; duplicates: number; complete: boolean } | null>(null)
  // Found history is only saved when the person approves it.
  const [historySaving, setHistorySaving] = useState(false)
  const [historySaveError, setHistorySaveError] = useState('')
  // What is left of this lookup flow's setlist.fm request budget
  // (lib/setlistfm-lookup.ts): every call is given it and reports what it
  // spent, so typing the name, choosing an artist and any retry together
  // never exceed FLOW_BUDGET.
  const budgetRef = useRef(FLOW_BUDGET)
  const lastLookupRef = useRef<{ name: string; mbid: string | null }>({ name: '', mbid: null })
  // The chooser's candidates (with any previews), kept for "Choose another artist".
  const pickListRef = useRef<HistoryCandidate[]>([])

  useEffect(() => {
    const supabase = createClient()
    supabase.auth.getUser().then(async ({ data: { user } }) => {
      if (!user) { router.replace('/auth/login'); return }
      const [{ data }, { data: betaInvite }] = await Promise.all([
        supabase.from('profiles').select('full_name, artist_name, updated_at').eq('id', user.id).single(),
        // Same RLS-bounded self-read as app/app/dashboard/page.tsx — this
        // page is reachable by direct navigation (not just the dashboard's
        // own redirect), so it needs its own copy of this guard rather
        // than trusting every caller routed through dashboard first.
        user.email
          ? supabase.from('beta_invites').select('invited_role').eq('email', user.email).maybeSingle()
          : Promise.resolve({ data: null }),
      ])
      if (data?.artist_name?.trim()) {
        router.replace('/app/dashboard')
      } else if (betaInvite?.invited_role === 'manager') {
        // Recruited as a manager, no artist identity invented yet — never
        // land them in this form at all, including via a direct/stale link.
        router.replace('/app/manager')
      } else if (await hasEverBeenConnected(supabase, user.id)) {
        // A team-only user whose last connection was removed — not proof
        // of artist intent just because betaInvite.invited_role defaulted
        // to 'artist' when Grant access passed no role (approvals before the
        // role had to be chosen; see app/api/admin/beta-invite/route.ts). Never land them in the
        // artist-onboarding form, including via a direct/stale link; Team
        // already renders its own disconnected-workspace recovery state.
        router.replace('/app/team')
      } else {
        if (data?.full_name) setFullName(data.full_name)
        setSubjectId(user.id)
        setSubjectUpdatedAt(data?.updated_at ?? null)
        setChecking(false)
      }
    })
  }, [router])

  // The instant the browser's session stops being subjectId (a different
  // account, or signed out), clear the fields this step collects — the
  // blocking screen below (sessionGuard.invalid) then takes over and
  // requires a reload before anything can be saved.
  useEffect(() => {
    if (!sessionGuard.invalid) return
    setFullName(''); setArtistName(''); setProAffiliation('')
  }, [sessionGuard.invalid])

  async function fetchCareerHistory(name: string) {
    if (careerFetchedRef.current) return
    careerFetchedRef.current = true
    await loadCareerHistory(name, null)
  }

  // Looks the name up (or the artist the person chose) without saving
  // anything — saving waits for addHistory().
  async function loadCareerHistory(name: string, mbid: string | null) {
    const budget = budgetRef.current
    lastLookupRef.current = { name, mbid }
    setHistorySaveError('')
    // A search and a page are the least a lookup needs.
    if (budget < 2) { setCareer(prev => ({ ...prev, state: 'failed' })); return }
    setCareer(prev => ({ ...prev, state: 'loading' }))

    let data: any = null
    try {
      const res = await fetch(`/api/setlistfm?artist=${encodeURIComponent(name)}&budget=${budget}${mbid ? `&mbid=${encodeURIComponent(mbid)}` : ''}`)
      data = res.ok ? await res.json().catch(() => null) : null
    } catch { data = null }
    // What this call spent; when it can't say, assume the most it could.
    budgetRef.current = Math.max(0, budget - (Number.isInteger(data?.requests) ? data.requests : Math.min(budget, PER_CALL_MAX)))

    const lookup: string = data?.status || 'failed'
    const shows: ListedShow[] = Array.isArray(data?.shows) ? data.shows : []
    const candidates: HistoryCandidate[] = Array.isArray(data?.candidates) ? data.candidates : []
    let state: CareerData['state'] = 'empty'
    if (lookup === 'failed') state = 'failed'
    else if (lookup === 'ambiguous' && candidates.length > 0) state = 'choose'
    else if (lookup === 'found' && shows.length > 0) state = 'found'
    if (state === 'choose') pickListRef.current = candidates

    setCareer({
      state,
      totalShows: Number(data?.totalShows) || 0,
      shows,
      places: Array.isArray(data?.places) ? data.places : [],
      countries: Number(data?.countries) || 0,
      artistName: name,
      matchedName: data?.artistName || '',
      disambiguation: data?.disambiguation || null,
      artistUrl: data?.artistUrl || null,
      candidates,
      others: Array.isArray(data?.others) ? data.others : [],
      mbid: data?.mbid || null,
      partial: data?.partial === true,
      complete: data?.complete === true,
      mostListed: data?.mostListed || null,
      firstListed: data?.firstListed || null,
    })
  }

  async function addHistory() {
    if (historySaving || career.shows.length === 0) return
    setHistorySaving(true); setHistorySaveError('')
    try {
      const res = await fetch('/api/setlistfm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          shows: career.shows,
          artistName: career.artistName,
          // setlist.fm's listing count, so History can tell a complete import
          // from a partial one. No start year is sent: years on stage are
          // never inferred from listings.
          listedTotal: career.totalShows,
        }),
      })
      const data = await res.json().catch(() => null)
      // Only a response that says what was saved counts as saved.
      if (!res.ok || !data || typeof data.saved !== 'number') throw new Error('save failed')
      const alreadyAdded = Number(data.alreadyAdded) || 0, undated = Number(data.undated) || 0, duplicates = Number(data.duplicates) || 0
      // Complete only when every listed page was read and every listing read
      // is now in History: none left out for its date, none merged as a
      // same-day duplicate, all accounted for by the server.
      const complete = career.complete && undated === 0 && duplicates === 0 && data.saved + alreadyAdded === career.shows.length
      setHistoryResult({ saved: data.saved, alreadyAdded, undated, duplicates, complete })
    } catch {
      setHistorySaveError('Those shows couldn’t be added. Try again, or continue without them.')
    } finally {
      setHistorySaving(false)
    }
  }

  // Back to the artists this name matched, without the one shown: the
  // chooser's own list (with any previews), else the search's other artists.
  function chooseAnother() {
    const list = (pickListRef.current.length ? pickListRef.current : career.others).filter(c => c.mbid !== career.mbid)
    setHistorySaveError('')
    setCareer(prev => ({ ...prev, state: 'choose', candidates: list }))
  }

  // Onboarding ends on Home, whatever was found or added. The app frame
  // (navigation, capture) is drawn by the server layout from the profile it
  // loaded before onboarding saved the artist name, so it is refreshed: the
  // existing layout and its checks then see the saved artist workspace.
  function finish() {
    router.push('/app/dashboard')
    router.refresh()
  }

  async function handleStep1() {
    if (!fullName.trim() || !artistName.trim() || saving) return
    if (sessionGuard.invalid || !subjectId) return
    setSaving(true); setSaveError('')

    let res: Response
    try {
      res = await fetch('/api/profile/update', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          subjectId,
          expectedUpdatedAt: subjectUpdatedAt,
          fields: {
            full_name: fullName.trim(),
            artist_name: artistName.trim(),
            pro_affiliation: proAffiliation || null,
          },
        }),
      })
    } catch {
      setSaving(false)
      setSaveError('Something went wrong. Please try again.')
      return
    }

    if (!res.ok) {
      setSaving(false)
      if (res.status === 409) {
        // The row changed (or was created concurrently) between load and
        // this save — never silently retry over a version we didn't load.
        // Shown, not auto-reloaded: an unexplained hard navigation is
        // confusing, and the message tells the person what to do next.
        setSaveError('This account was updated elsewhere — reload the page and try again.')
        return
      }
      const data = await res.json().catch(() => ({}))
      setSaveError(data.error || 'Something went wrong. Please try again.')
      return
    }

    const data = await res.json().catch(() => ({}))
    setSubjectUpdatedAt(data.profile?.updated_at ?? null)

    // Kick off career fetch immediately — runs while step 2 renders
    fetchCareerHistory(artistName.trim())
    setSaving(false)
    setStep(2)
  }

  if (checking) return (
    <div style={{ minHeight: '100svh', background: C.bg, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <div style={{ width: 36, height: 36, borderRadius: '50%', border: `1.5px solid ${C.gold}`, animation: 'breathe 1.8s ease-in-out infinite' }} />
      <style>{`@keyframes breathe{0%,100%{transform:scale(1);opacity:.3}50%{transform:scale(1.2);opacity:.8}}`}</style>
    </div>
  )

  if (sessionGuard.invalid) return (
    <div style={{ minHeight: '100svh', background: C.bg, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '24px 20px' }}>
      <div style={{ maxWidth: 380, textAlign: 'center' }}>
        <p style={{ fontSize: 15, fontWeight: 700, color: C.red, margin: '0 0 8px' }}>
          {sessionGuard.reason === 'signed_out' ? 'You were signed out.' : 'Your account changed.'}
        </p>
        <p style={{ fontSize: 13, color: C.secondary, margin: '0 0 20px', lineHeight: 1.5 }}>
          Reload this page and sign in again to continue setting up your account.
        </p>
        <button onClick={() => window.location.reload()}
          style={{ padding: '12px 24px', background: C.gold, border: 'none', borderRadius: 12, color: 'var(--sl-on-accent)', fontSize: 13, fontWeight: 800, cursor: 'pointer', fontFamily: 'inherit' }}>
          Reload
        </button>
      </div>
    </div>
  )

  const isStep1Valid = fullName.trim().length > 0 && artistName.trim().length > 0

  return (
    <div style={{
      minHeight: '100svh', background: C.bg,
      fontFamily: '"DM Sans", system-ui, sans-serif',
      display: 'flex', flexDirection: 'column',
      alignItems: 'center', justifyContent: step === 1 ? 'center' : 'flex-start',
      padding: '24px 20px',
    }}>
      <div style={{ position: 'fixed', top: 0, left: '50%', transform: 'translateX(-50%)', width: '120vw', height: '55vh', pointerEvents: 'none', zIndex: 0, background: 'var(--sl-page-glow)' }} />

      <div style={{ width: '100%', maxWidth: step === 1 ? 400 : 440, position: 'relative', zIndex: 1 }}>

        {/* Wordmark */}
        <div style={{ textAlign: 'center', marginBottom: 32, animation: 'fadeUp 0.3s ease' }}>
          <p style={{ fontSize: 13, color: C.muted, letterSpacing: '0.08em', margin: 0 }}>Your live career starts here.</p>
        </div>

        {/* Step dots */}
        <div style={{ display: 'flex', justifyContent: 'center', gap: 8, marginBottom: 24 }}>
          {[1, 2].map(s => (
            <div key={s} style={{
              height: 3, borderRadius: 2,
              width: step === s ? 32 : 10,
              background: step === s ? C.gold : s < step ? C.gold : C.muted,
              opacity: step === s ? 1 : s < step ? 0.6 : 0.35,
              transition: 'all 0.3s ease',
            }} />
          ))}
        </div>

        {/* STEP 1: Profile */}
        {step === 1 && (
          <div style={{ background: C.card, border: '1px solid color-mix(in srgb, var(--sl-text) 4%, transparent)', borderRadius: 20, padding: '32px 28px', animation: 'fadeUp 0.35s ease' }}>
            <h1 style={{ fontSize: 28, fontWeight: 800, color: C.text, margin: '0 0 6px', letterSpacing: '-0.02em' }}>
              Let's begin your record.
            </h1>
            <p style={{ fontSize: 15, color: C.secondary, margin: '0 0 32px', lineHeight: 1.5 }}>
              This takes a minute. Your career will take longer.
            </p>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              <div>
                <label style={{ fontSize: 10, fontWeight: 700, letterSpacing: '0.13em', textTransform: 'uppercase', color: C.muted, display: 'block', marginBottom: 6 }}>Your Name</label>
                <input
                  autoFocus type="text" value={fullName}
                  onChange={e => setFullName(e.target.value)}
                  onKeyDown={e => e.key === 'Enter' && fullName.trim() && document.getElementById('artist-input')?.focus()}
                  placeholder="Your name"
                  style={{ width: '100%', boxSizing: 'border-box', background: C.input, border: `1px solid ${fullName.trim() ? 'var(--sl-input-line-active)' : 'var(--sl-input-line)'}`, borderRadius: 12, padding: '14px 16px', color: C.text, fontSize: 16, fontFamily: 'inherit', outline: 'none' }}
                  onFocus={e => (e.target.style.borderColor = 'var(--sl-input-line-active)')}
                  onBlur={e => (e.target.style.borderColor = fullName.trim() ? 'var(--sl-input-line-active)' : 'var(--sl-input-line)')}
                />
              </div>

              <div>
                <label style={{ fontSize: 10, fontWeight: 700, letterSpacing: '0.13em', textTransform: 'uppercase', color: C.muted, display: 'block', marginBottom: 6 }}>Artist Name</label>
                <input
                  id="artist-input" type="text" value={artistName}
                  onChange={e => setArtistName(e.target.value)}
                  onKeyDown={e => e.key === 'Enter' && isStep1Valid && handleStep1()}
                  placeholder="Your stage or band name"
                  style={{ width: '100%', boxSizing: 'border-box', background: C.input, border: `1px solid ${artistName.trim() ? 'var(--sl-input-line-active)' : 'var(--sl-input-line)'}`, borderRadius: 12, padding: '14px 16px', color: C.text, fontSize: 16, fontFamily: 'inherit', outline: 'none' }}
                  onFocus={e => (e.target.style.borderColor = 'var(--sl-input-line-active)')}
                  onBlur={e => (e.target.style.borderColor = artistName.trim() ? 'var(--sl-input-line-active)' : 'var(--sl-input-line)')}
                />
                <p style={{ fontSize: 13, color: C.muted, margin: '5px 0 0' }}>This is how you'll appear in your performance record.</p>
              </div>

              <div>
                <label style={{ fontSize: 12, fontWeight: 700, letterSpacing: '0.04em', color: C.muted, display: 'block', marginBottom: 12 }}>
                  PRO <span style={{ fontWeight: 400, textTransform: 'none', letterSpacing: 0 }}>(optional)</span>
                </label>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {PRO_OPTIONS.map(pro => (
                    <button key={pro} type="button"
                      onClick={() => setProAffiliation(pro === proAffiliation ? '' : pro)}
                      style={{ padding: '8px 14px', borderRadius: 20, border: `1px solid ${proAffiliation === pro ? C.borderGold : C.border}`, background: proAffiliation === pro ? C.goldDim : 'transparent', color: proAffiliation === pro ? C.gold : C.secondary, fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit', transition: 'all 0.15s ease' }}>
                      {pro}
                    </button>
                  ))}
                </div>
              </div>

              {saveError && (
                <p style={{ fontSize: 13, color: C.red, margin: '-4px 0 0' }}>{saveError}</p>
              )}

              <button onClick={handleStep1} disabled={!isStep1Valid || saving}
                style={{ width: '100%', padding: '16px', background: isStep1Valid ? C.gold : C.muted, border: 'none', borderRadius: 16, color: 'var(--sl-on-accent)', fontSize: 15, fontWeight: 800, letterSpacing: '0.06em', textTransform: 'uppercase', cursor: isStep1Valid && !saving ? 'pointer' : 'not-allowed', opacity: saving ? 0.7 : isStep1Valid ? 1 : 0.4, transition: 'all 0.2s ease', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, fontFamily: 'inherit', marginTop: 4 }}>
                {saving
                  ? <><div style={{ width: 13, height: 13, borderRadius: '50%', border: '2px solid color-mix(in srgb, var(--sl-on-accent) 25%, transparent)', borderTopColor: 'var(--sl-on-accent)', animation: 'spin 0.7s linear infinite' }} />Saving...</>
                  : <>Start my record <ArrowRight size={15} strokeWidth={2.5} /></>}
              </button>
            </div>
          </div>
        )}

        {/* STEP 2: Career reveal — the listed shows loaded from setlist.fm,
            for the artist to approve or set aside, then Home. */}
        {step === 2 && (() => {
          const n = career.shows.length
          const canRetry = budgetRef.current >= 2
          // Another artist can be chosen while the flow's budget can still do a lookup.
          const canChooseAnother = budgetRef.current >= 2 && (pickListRef.current.length ? pickListRef.current : career.others).some(c => c.mbid !== career.mbid)
          // What these numbers describe: the listed shows loaded, against
          // setlist.fm's own listing count. Never a whole career, and never
          // "most recent" or "earlier": setlist.fm doesn't document its order.
          const scopeLine = career.complete
            ? (n === 1 ? 'The one show listed on setlist.fm.' : `All ${n} shows listed on setlist.fm.`)
            : career.partial
              ? `${n} of the ${career.totalShows} listed shows loaded. Some of setlist.fm’s pages didn’t load.`
              : `${n} of the ${career.totalShows} shows listed on setlist.fm were loaded.`
          const notLoaded = Math.max(0, career.totalShows - n)
          // Display order only (newest date first); no row is called latest.
          const rows = career.shows
            .map((s, i) => ({ s, i, day: dayOf(s.date) }))
            .sort((a, b) => (a.day && b.day ? (a.day < b.day ? 1 : a.day > b.day ? -1 : a.i - b.i) : a.day ? -1 : b.day ? 1 : a.i - b.i))

          // One insight, only when it means something (lib/setlistfm-lookup.ts):
          // the most-listed song, else the first listed show when every
          // listing was loaded, else nothing.
          const ml = career.mostListed
          const insight = ml ? (
            <div style={{ background: 'color-mix(in srgb, var(--sl-accent) 7%, transparent)', border: '1px solid color-mix(in srgb, var(--sl-accent) 25%, transparent)', borderRadius: 16, padding: '14px 16px' }}>
              <p style={{ ...overlineStyle, margin: '0 0 6px' }}>{ml.titles.length > 1 ? 'Most-listed songs · tied' : 'Most-listed song'}</p>
              <p style={{ fontSize: 20, fontWeight: 800, letterSpacing: '-0.01em', color: C.text, margin: 0, lineHeight: 1.25, overflowWrap: 'anywhere' }}>{ml.titles.join(', ')}</p>
              <p style={{ fontSize: 14, color: C.secondary, margin: '4px 0 0', lineHeight: 1.45 }}>
                {ml.titles.length > 1 ? 'Each in' : 'In'} {ml.shows} of the {ml.setlistsWithSongs} setlists loaded that include songs.
              </p>
            </div>
          ) : career.complete && career.firstListed ? (
            <div style={{ background: 'color-mix(in srgb, var(--sl-accent) 7%, transparent)', border: '1px solid color-mix(in srgb, var(--sl-accent) 25%, transparent)', borderRadius: 16, padding: '14px 16px' }}>
              <p style={{ ...overlineStyle, margin: '0 0 6px' }}>First listed show</p>
              <p style={{ fontSize: 20, fontWeight: 800, letterSpacing: '-0.01em', color: C.text, margin: 0, lineHeight: 1.25, overflowWrap: 'anywhere' }}>{[career.firstListed.venue, career.firstListed.city].filter(Boolean).join(', ')}</p>
              <p style={{ fontSize: 14, color: C.secondary, margin: '4px 0 0', lineHeight: 1.45 }}>
                {fmtDay(career.firstListed.day)}
                {career.firstListed.url && <> · <a href={career.firstListed.url} target="_blank" rel="noopener noreferrer" style={linkStyle}>setlist.fm ↗</a></>}
              </p>
            </div>
          ) : null

          const resultLine = historyResult && (
            <p role="status" style={{ fontSize: 15, color: C.text, margin: 0, padding: '12px 14px', background: C.greenDim, border: '1px solid color-mix(in srgb, var(--sl-ok) 20%, transparent)', borderRadius: 12, lineHeight: 1.5 }}>
              {historyResult.saved > 0
                ? `${historyResult.saved} listed ${historyResult.saved === 1 ? 'show' : 'shows'} added to History as “Listed on setlist.fm”.${historyResult.alreadyAdded > 0 ? ` ${historyResult.alreadyAdded} ${historyResult.alreadyAdded === 1 ? 'was' : 'were'} already there.` : ''}`
                : historyResult.alreadyAdded > 0
                  ? 'These listed shows were already in your History. Nothing new was added.'
                  : 'No listed shows were added: none had a usable date.'}
              {historyResult.saved > 0 && historyResult.undated > 0 && ` ${historyResult.undated} without a usable date ${historyResult.undated === 1 ? 'was' : 'were'} left out.`}
              {historyResult.duplicates > 0 && ` ${historyResult.duplicates} ${historyResult.duplicates === 1 ? 'listing had' : 'listings had'} no setlist.fm id and matched another at the same venue on the same day, so ${historyResult.duplicates === 1 ? 'it was' : 'they were'} kept as one.`}
              {historyResult.complete && ` All ${n} shows listed on setlist.fm are in your History.`}
            </p>
          )

          return (
          <div style={{ animation: 'fadeUp 0.35s ease' }}>

            {/* Loading: shaped like the reveal, so nothing jumps when it arrives */}
            {career.state === 'loading' && (
              <div aria-busy="true">
                <p role="status" style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' }}>Checking setlist.fm for listed shows…</p>
                <Skeleton w={150} h={13} />
                <Skeleton w="62%" h={30} mt={10} />
                <Skeleton w="80%" h={16} mt={12} />
                <Skeleton h="auto" mt={16} r={16} style={{ aspectRatio: '400 / 268' }} />
                <Skeleton h={88} mt={16} r={16} />
                <Skeleton h={52} mt={16} r={14} />
              </div>
            )}

            {/* Listed shows loaded: the artist first, then where they played,
                with the map right below. Source, scope and consent follow,
                clear but secondary. */}
            {career.state === 'found' && (
              <section aria-labelledby="rv-title" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                <header>
                  <p style={{ ...overlineStyle, color: C.muted }}>Found on setlist.fm</p>
                  <h1 id="rv-title" style={nameStyle}>{career.matchedName || career.artistName}</h1>
                  {career.disambiguation && <p style={{ fontSize: 15, color: C.secondary, margin: '4px 0 0', lineHeight: 1.4 }}>{career.disambiguation}</p>}
                </header>

                <p style={leadStyle}>
                  {career.places.length > 0
                    ? `${plural(career.places.length, 'city', 'cities')} · ${plural(career.countries, 'country', 'countries')}`
                    : plural(n, 'listed show', 'listed shows')}
                </p>
                {career.places.length > 0 && <RevealMap places={career.places} countries={career.countries} loaded={n} />}

                {insight}

                <p style={{ ...noteStyle, margin: 0 }}>
                  {scopeLine}
                  {career.artistUrl && <> <a href={career.artistUrl} target="_blank" rel="noopener noreferrer" style={{ ...linkStyle, fontWeight: 600 }}>setlist.fm page ↗</a></>}
                </p>

                {/* The shows themselves, collapsed: each with its own setlist.fm link. */}
                <details className="sb-more" style={{ borderTop: '1px solid var(--sl-line)', borderBottom: '1px solid var(--sl-line)' }}>
                  <summary style={{ minHeight: 48, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, fontSize: 15, fontWeight: 600, color: C.text }}>
                    <span>{career.complete ? (n === 1 ? 'The listed show' : `The ${n} listed shows`) : `The ${n} listed shows loaded`}</span>
                    <ChevronDown className="sb-chev" size={18} aria-hidden="true" style={{ color: C.muted, flexShrink: 0, transition: 'transform 0.15s ease' }} />
                  </summary>
                  <ul style={{ listStyle: 'none', margin: 0, padding: '0 0 8px' }}>
                    {rows.map(({ s, i, day }) => (
                      <li key={s.id || `${s.date}-${i}`} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '6px 0', borderTop: '1px solid var(--sl-line)' }}>
                        <span style={{ flex: 1, minWidth: 0 }}>
                          <span style={{ display: 'block', fontSize: 15, fontWeight: 600, color: C.text, overflowWrap: 'anywhere' }}>{s.venue || 'Venue not listed'}</span>
                          <span style={{ display: 'block', fontSize: 13, color: C.muted }}>{[day ? fmtDay(day) : 'No date listed', s.city].filter(Boolean).join(' · ')}</span>
                        </span>
                        {s.url && (
                          <a href={s.url} target="_blank" rel="noopener noreferrer" aria-label={`${s.venue || 'This listing'}${day ? `, ${fmtDay(day)}` : ''}, on setlist.fm`}
                            style={{ ...textAction, fontSize: 13.5, flexShrink: 0 }}>setlist.fm ↗</a>
                        )}
                      </li>
                    ))}
                  </ul>
                  {!career.complete && notLoaded > 0 && (
                    <p style={{ ...noteStyle, margin: '0 0 12px' }}>{plural(notLoaded, 'more listing on setlist.fm wasn’t', 'more listings on setlist.fm weren’t')} loaded.</p>
                  )}
                </details>

                {historyResult ? (
                  <>
                    {resultLine}
                    <button onClick={finish} className="sb-btn" style={capsPrimary}>Continue to Home <ArrowRight size={16} strokeWidth={2.5} aria-hidden="true" /></button>
                  </>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 4 }}>
                    {/* Nothing is added without this explicit approval: it keeps
                        another artist's shows, or shows the person didn't play,
                        out of their History. */}
                    <p style={{ fontSize: 15, fontWeight: 600, color: C.text, margin: 0 }}>{n === 1 ? 'Add this listed show to your History?' : `Add these ${n} listed shows to your History?`}</p>
                    <p style={{ fontSize: 14, color: C.secondary, margin: 0, lineHeight: 1.5 }}>They stay labelled “Listed on setlist.fm” and aren’t counted on your record, claim sheets or Proof. Nothing is added until you choose.</p>
                    {historySaveError && <p role="alert" style={{ fontSize: 14, color: C.red, margin: 0 }}>{historySaveError}</p>}
                    <button onClick={addHistory} disabled={historySaving} className="sb-btn" style={{ ...capsPrimary, opacity: historySaving ? 0.7 : 1, cursor: historySaving ? 'not-allowed' : 'pointer' }}>
                      {historySaving ? 'Adding…' : 'Add to my history'}
                    </button>
                    {canChooseAnother && (
                      <button onClick={chooseAnother} disabled={historySaving} className="sb-btn" style={capsSecondary}>Choose another artist</button>
                    )}
                    <button onClick={finish} disabled={historySaving} className="sb-btn" style={{ ...capsText, alignSelf: 'center' }}>Continue without importing</button>
                  </div>
                )}
              </section>
            )}

            {/* Several setlist.fm artists share this name — the person chooses.
                A candidate without a preview (not needed, or it didn't load)
                is still a choice. */}
            {career.state === 'choose' && (
              <section aria-labelledby="rv-choose">
                <p style={{ ...overlineStyle, color: C.muted }}>Found on setlist.fm</p>
                <h1 id="rv-choose" style={titleStyle}>Which one is you?</h1>
                <p style={bodyStyle}>setlist.fm lists more than one artist for “{career.artistName}”. Choosing keeps another artist’s shows out of your History.</p>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 16 }}>
                  {career.candidates.map(c => {
                    const p = c.preview
                    const previewLine = p && (p.listed === 0 ? 'No listed shows'
                      : `${plural(p.listed, 'listed show', 'listed shows')}${p.years ? `, ${p.years[0] === p.years[1] ? p.years[0] : `${p.years[0]}–${p.years[1]}`}` : ''}${p.places.length ? ` · including shows in ${p.places.join(' and ')}` : ''}`)
                    return (
                      <button key={c.mbid} onClick={() => loadCareerHistory(career.artistName, c.mbid)} className="sb-btn sb-cand"
                        style={{ width: '100%', minHeight: 56, textAlign: 'left', padding: '12px 14px', background: 'var(--sl-raised, var(--sl-surface))', border: `1px solid ${C.border}`, borderRadius: 14, cursor: 'pointer', fontFamily: 'inherit' }}>
                        <span style={{ display: 'block', fontSize: 16, fontWeight: 700, color: C.text }}>{c.name}</span>
                        {c.disambiguation && <span style={{ display: 'block', fontSize: 14, color: C.secondary, marginTop: 2 }}>{c.disambiguation}</span>}
                        {previewLine && <span style={{ display: 'block', fontSize: 13, color: C.muted, marginTop: 2 }}>{previewLine}</span>}
                      </button>
                    )
                  })}
                </div>
                <div style={{ display: 'flex', justifyContent: 'center', marginTop: 12 }}>
                  <button onClick={finish} className="sb-btn" style={capsText}>Continue without importing</button>
                </div>
              </section>
            )}

            {/* setlist.fm couldn't be read — never shown as "no history" */}
            {career.state === 'failed' && (
              <section aria-labelledby="rv-failed">
                <p style={{ ...overlineStyle, color: C.muted }}>Your past shows</p>
                <h1 id="rv-failed" style={titleStyle}>We couldn’t check setlist.fm just now.</h1>
                <p style={bodyStyle}>This doesn’t mean nothing is listed. {canRetry ? 'You can try again, or continue to Home.' : 'Continue to Home; you can still capture and upload shows.'}</p>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 20 }}>
                  <button onClick={finish} className="sb-btn" style={capsPrimary}>Continue to Home <ArrowRight size={16} strokeWidth={2.5} aria-hidden="true" /></button>
                  {canRetry && <button onClick={() => loadCareerHistory(lastLookupRef.current.name || artistName.trim(), lastLookupRef.current.mbid)} className="sb-btn" style={capsSecondary}>Try again</button>}
                </div>
              </section>
            )}

            {/* Nothing listed under this name: encouragement first, then why. */}
            {career.state === 'empty' && (
              <section aria-labelledby="rv-empty">
                <h1 id="rv-empty" style={titleStyle}>Capture your next show. Build your live record.</h1>
                {/* The name the artist entered. Why nothing was found isn't known, so no reason is given. */}
                <p style={bodyStyle}>We didn’t find listings for ‘{career.artistName}’ on setlist.fm. You can still capture your next show.</p>
                <div style={{ marginTop: 20 }}>
                  <button onClick={finish} className="sb-btn" style={capsPrimary}>Continue to Home <ArrowRight size={16} strokeWidth={2.5} aria-hidden="true" /></button>
                </div>
              </section>
            )}
          </div>
          )
        })()}

        {step === 1 && (
          <p style={{ textAlign: 'center', fontSize: 13, color: C.muted, marginTop: 16 }}>Your live record starts here</p>
        )}

        <style>{`
          @import url('https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;600;700;800&family=DM+Mono:wght@400;500;700&display=swap');
          @keyframes fadeUp { from{opacity:0;transform:translateY(12px)} to{opacity:1;transform:translateY(0)} }
          @keyframes spin { to{transform:rotate(360deg)} }
          @keyframes breathe { 0%,100%{transform:scale(1);opacity:.3} 50%{transform:scale(1.2);opacity:.8} }
          @media (prefers-reduced-motion: reduce) { * { animation: none !important; } }
          * { -webkit-tap-highlight-color: transparent; box-sizing: border-box; }
          input::placeholder { color: var(--sl-text-3); }
          input:focus { outline: none; }
          button:active { transform: scale(0.98); }
          ${CONTROL_CSS}
        `}</style>
      </div>
    </div>
  )
}
