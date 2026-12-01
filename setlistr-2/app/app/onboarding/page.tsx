'use client'
import { useState, useEffect, useRef } from 'react'
import { useRouter } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'
import { ArrowRight } from 'lucide-react'
import { useSessionGuard } from '@/lib/useSessionGuard'
import { hasEverBeenConnected } from '@/lib/teamConnectionHistory'

const C = {
  bg: 'var(--sl-bg)', card: 'var(--sl-surface)',
  border: 'color-mix(in srgb, var(--sl-text) 7%, transparent)', borderGold: 'color-mix(in srgb, var(--sl-accent) 30%, transparent)',
  input: 'var(--sl-input-bg)', text: 'var(--sl-text)', secondary: 'var(--sl-text-2)', muted: 'var(--sl-text-3)',
  gold: 'var(--sl-accent)', goldDim: 'color-mix(in srgb, var(--sl-accent) 10%, transparent)',
  green: 'var(--sl-ok)', greenDim: 'color-mix(in srgb, var(--sl-ok) 8%, transparent)',
  red: 'var(--sl-danger)', redDim: 'color-mix(in srgb, var(--sl-danger) 8%, transparent)',
}

const PRO_OPTIONS = ['SOCAN', 'ASCAP', 'BMI', 'SESAC', 'GMR', 'APRA', 'PRS', 'Other', 'Not sure']

type SpotifyArtist = {
  id: string; name: string; followers: number
  image: string | null; genres: string[]
}

type HistoryCandidate = { mbid: string; name: string; disambiguation: string | null }

type CareerData = {
  // 'choose': setlist.fm has several artists for this name — the person picks.
  // 'failed': setlist.fm couldn't be read — not the same as finding nothing.
  state: 'loading' | 'rich' | 'partial' | 'empty' | 'choose' | 'failed'
  totalShows: number
  cities: string[]
  shows: any[]
  estimatedMin: number
  estimatedMax: number
  artistName: string
  lastfmListeners: number
  candidates: HistoryCandidate[]
  matchedName: string
  careerStartYear: number | null
  // What was actually read: counts, cities and dates on the reveal describe
  // these shows only. totalShows is setlist.fm's own listing count.
  // partial: a page that should have held shows didn't load.
  // complete: every listed show was read.
  partial: boolean
  complete: boolean
}

function estimateRoyalties(totalShows: number, avgSongsPerShow: number = 10): { min: number; max: number } {
  // Conservative PRO live performance rate: $2–8 per song per show depending on venue size
  const min = Math.round(totalShows * avgSongsPerShow * 2)
  const max = Math.round(totalShows * avgSongsPerShow * 8)
  return { min, max }
}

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
  const [career, setCareer] = useState<CareerData>({
    state: 'loading',
    totalShows: 0,
    cities: [],
    shows: [],
    estimatedMin: 0,
    estimatedMax: 0,
    artistName: '',
    lastfmListeners: 0,
    candidates: [],
    matchedName: '',
    careerStartYear: null,
    partial: false,
    complete: false,
  })
  // What the server reports after an approved save, shown on the next step.
  const [historyResult, setHistoryResult] = useState<{ saved: number; alreadyAdded: number; undated: number; duplicates: number; complete: boolean } | null>(null)
  // Found history is only saved when the person approves it.
  const [historySaving, setHistorySaving] = useState(false)
  const [historySaveError, setHistorySaveError] = useState('')

  // Career reveal animation
  const [revealPhase, setRevealPhase] = useState(0)
  const [countedShows, setCountedShows] = useState(0)
  const revealRafRef = useRef<number | null>(null)

  // Spotify step
  const [spotifyQuery, setSpotifyQuery] = useState('')
  const [spotifySearching, setSpotifySearching] = useState(false)
  const [spotifyResults, setSpotifyResults] = useState<SpotifyArtist[]>([])
  const [spotifyError, setSpotifyError] = useState('')
  const [importing, setImporting] = useState(false)
  const [selectedArtist, setSelectedArtist] = useState<SpotifyArtist | null>(null)
  const [importDone, setImportDone] = useState(false)
  const [importCount, setImportCount] = useState(0)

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
    setCareer(prev => ({ ...prev, state: 'loading' }))
    setHistorySaveError('')

    try {
      const query = `artist=${encodeURIComponent(name)}${mbid ? `&mbid=${encodeURIComponent(mbid)}` : ''}`
      const [setlistRes, lastfmRes] = await Promise.allSettled([
        fetch(`/api/setlistfm?${query}`),
        fetch(`/api/lastfm?artist=${encodeURIComponent(name)}`),
      ])

      let totalShows = 0
      let cities: string[] = []
      let shows: any[] = []
      let lastfmListeners = 0
      let careerStartYear: number | null = null
      let lookup: string = 'failed'
      let candidates: HistoryCandidate[] = []
      let matchedName = ''
      let partial = false
      let complete = false

      if (setlistRes.status === 'fulfilled' && setlistRes.value.ok) {
        const data = await setlistRes.value.json()
        lookup = data.status || 'failed'
        totalShows = data.totalShows || 0
        cities = data.cities || []
        shows = data.shows || []
        careerStartYear = data.earliestYear || null
        candidates = data.candidates || []
        matchedName = data.artistName || ''
        partial = data.partial === true
        complete = data.complete === true
      }

      if (lastfmRes.status === 'fulfilled' && lastfmRes.value.ok) {
        const data = await lastfmRes.value.json()
        if (data.found) lastfmListeners = data.listeners || 0
      }

      const { min, max } = estimateRoyalties(totalShows)

      let state: CareerData['state'] = 'empty'
      if (lookup === 'failed') state = 'failed'
      else if (lookup === 'ambiguous' && candidates.length > 0) state = 'choose'
      else if (lookup === 'found' && shows.length > 0) state = shows.length >= 10 ? 'rich' : 'partial'

      setCareer({
        state,
        totalShows,
        cities,
        shows,
        estimatedMin: min,
        estimatedMax: max,
        artistName: name,
        lastfmListeners,
        candidates,
        matchedName,
        careerStartYear: complete ? careerStartYear : null,
        partial,
        complete,
      })
    } catch (err) {
      setCareer(prev => ({ ...prev, state: 'failed' }))
    }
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
      setStep(3)
    } catch {
      setHistorySaveError('Those shows couldn’t be added. Try again, or continue without them.')
    } finally {
      setHistorySaving(false)
    }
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
    setSpotifyQuery(artistName.trim())
    setSaving(false)
    setStep(2)
  }

  async function searchSpotify() {
    if (!spotifyQuery.trim()) return
    setSpotifySearching(true); setSpotifyError(''); setSpotifyResults([])
    try {
      const res = await fetch(`/api/spotify-search?q=${encodeURIComponent(spotifyQuery.trim())}`)
      if (!res.ok) throw new Error('Search failed')
      const data = await res.json()
      if (data.error) throw new Error(data.error)
      setSpotifyResults(data.artists || [])
      if (!data.artists?.length) setSpotifyError('No artists found — try a different spelling')
    } catch (err: any) {
      setSpotifyError(err.message || 'Search failed')
    } finally {
      setSpotifySearching(false)
    }
  }

  useEffect(() => {
    if (career.state !== 'rich' && career.state !== 'partial') return
    // Counts the shows actually read, never setlist.fm's listing total.
    const total = career.shows.length
    if (total === 0) { setRevealPhase(4); return }
    const reduced = typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
    if (reduced) { setCountedShows(total); setRevealPhase(4); return }

    let mounted = true
    let animFrame: number | null = null
    const duration = 1600

    const t0 = setTimeout(() => {
      if (!mounted) return
      setRevealPhase(1)
      const startMs = Date.now()
      function tick() {
        if (!mounted) return
        const progress = Math.min((Date.now() - startMs) / duration, 1)
        const eased = 1 - Math.pow(1 - progress, 3)
        setCountedShows(Math.round(eased * total))
        if (progress < 1) {
          animFrame = requestAnimationFrame(tick)
        } else {
          setCountedShows(total)
          setTimeout(() => mounted && setRevealPhase(2), 100)
          setTimeout(() => mounted && setRevealPhase(3), 200)
          setTimeout(() => mounted && setRevealPhase(4), 500)
        }
      }
      animFrame = requestAnimationFrame(tick)
    }, 400)

    return () => {
      mounted = false
      clearTimeout(t0)
      if (animFrame) cancelAnimationFrame(animFrame)
    }
  }, [career.state, career.shows.length])

  useEffect(() => {
    if (step === 3 && spotifyQuery.trim()) searchSpotify()
  }, [step])

  async function importFromSpotify(artist: SpotifyArtist) {
    setSelectedArtist(artist); setImporting(true); setSpotifyError('')
    try {
      const res = await fetch(
        `/api/spotify-import?artist_id=${artist.id}&artist_name=${encodeURIComponent(artist.name)}`,
        { method: 'POST' }
      )
      if (!res.ok) throw new Error('Import failed')
      const data = await res.json()
      if (data.error) throw new Error(data.error)
      setImportCount(data.imported || 0)
      setImportDone(true)
    } catch (err: any) {
      setSpotifyError(err.message || 'Import failed')
      setSelectedArtist(null)
    } finally {
      setImporting(false)
    }
  }

  function finish() { router.push('/app/show/new') }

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
      alignItems: 'center', justifyContent: 'center',
      padding: '24px 20px',
    }}>
      <div style={{ position: 'fixed', top: 0, left: '50%', transform: 'translateX(-50%)', width: '120vw', height: '55vh', pointerEvents: 'none', zIndex: 0, background: 'var(--sl-page-glow)' }} />

      <div style={{ width: '100%', maxWidth: 400, position: 'relative', zIndex: 1 }}>

        {/* Wordmark */}
        <div style={{ textAlign: 'center', marginBottom: 32, animation: 'fadeUp 0.3s ease' }}>
          <p style={{ fontSize: 13, color: C.muted, letterSpacing: '0.08em', margin: 0 }}>Your live career starts here.</p>
        </div>

        {/* Step dots */}
        <div style={{ display: 'flex', justifyContent: 'center', gap: 8, marginBottom: 24 }}>
          {[1, 2, 3].map(s => (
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

        {/* STEP 2: Career Reveal */}
        {step === 2 && (() => {
          // Earliest show for closing line — null-guard venue and date
          function getYear(d: string): string | null {
            if (!d) return null
            const parts = d.split('-')
            const y = parts.find(p => p.length === 4 && /^\d+$/.test(p))
            return y || null
          }
          // setlist.fm dates are DD-MM-YYYY: compare them as YYYY-MM-DD.
          const sortKey = (d: string) => { const m = /^(\d{2})-(\d{2})-(\d{4})$/.exec(d); return m ? `${m[3]}-${m[2]}-${m[1]}` : d }
          const sortedShows = [...career.shows].sort((a, b) => {
            const da = sortKey(String(a.eventDate || a.date || ''))
            const db = sortKey(String(b.eventDate || b.date || ''))
            return da < db ? -1 : da > db ? 1 : 0
          })
          const earliest = sortedShows[0] || null
          const earliestVenue = earliest ? ((typeof earliest.venue === 'string' ? earliest.venue : earliest.venue?.name) || earliest.venueName || earliest.venue_name || null) : null
          const earliestYear = earliest ? getYear(String(earliest.eventDate || earliest.date || '')) : null
          const secondaryBtn = { width: '100%', padding: '14px', background: 'transparent', border: `1px solid ${C.border}`, borderRadius: 12, color: C.secondary, fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit', marginTop: 10 } as const
          // Nothing found is added without this explicit approval: it keeps
          // another artist's shows — or shows the person didn't play — out of
          // their History.
          const addedCount = career.shows.length
          // What these numbers describe: the shows read, against setlist.fm's
          // own listing count. Never presented as a whole career.
          const scopeLine = career.complete
            ? `${addedCount === 1 ? 'The one show' : `All ${addedCount} shows`} listed on setlist.fm.`
            : career.partial
              ? `${addedCount} of ${career.totalShows} listed shows loaded. Some of setlist.fm’s pages didn’t load.`
              : `The ${addedCount} most recent of ${career.totalShows} shows listed on setlist.fm.`
          const approval = (
            <>
              <p style={{ fontSize: 13, color: C.secondary, margin: '0 0 14px', lineHeight: 1.5 }}>
                Listed on setlist.fm as <strong style={{ color: C.text }}>{career.matchedName || career.artistName}</strong>. Nothing is added until you confirm.
                {' '}Adding puts {addedCount === 1 ? 'this show' : `these ${addedCount} listed shows`} in History, marked as imported and kept separate from shows you capture.
              </p>
              {historySaveError && (
                <p role="alert" style={{ fontSize: 13, color: C.red, margin: '0 0 12px' }}>{historySaveError}</p>
              )}
              <button onClick={addHistory} disabled={historySaving}
                style={{ width: '100%', padding: '16px', background: C.gold, border: 'none', borderRadius: 16, color: 'var(--sl-on-accent)', fontSize: 15, fontWeight: 800, letterSpacing: '0.06em', textTransform: 'uppercase', cursor: historySaving ? 'not-allowed' : 'pointer', opacity: historySaving ? 0.7 : 1, fontFamily: 'inherit', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8 }}>
                {historySaving ? 'Adding…' : <>That’s me — add to my history <ArrowRight size={15} strokeWidth={2.5} /></>}
              </button>
              <button onClick={() => setStep(3)} disabled={historySaving} style={secondaryBtn}>
                Not me — continue without these
              </button>
            </>
          )
          return (
          <div style={{ animation: 'fadeUp 0.35s ease' }}>

            {/* Loading state */}
            {career.state === 'loading' && (
              <div style={{ background: C.card, border: '1px solid color-mix(in srgb, var(--sl-text) 4%, transparent)', borderRadius: 20, padding: '48px 28px', textAlign: 'center' }}>
                <div style={{ width: 48, height: 48, borderRadius: '50%', border: `1.5px solid ${C.gold}`, animation: 'breathe 1.8s ease-in-out infinite', margin: '0 auto 20px' }} />
                <p style={{ fontSize: 15, color: C.secondary, margin: 0 }}>Searching your performance history...</p>
                <p style={{ fontSize: 13, color: C.muted, margin: '6px 0 0' }}>This only takes a moment.</p>
              </div>
            )}

            {/* Rich history found */}
            {career.state === 'rich' && (
              <div style={{ background: C.card, border: '1px solid color-mix(in srgb, var(--sl-text) 4%, transparent)', borderRadius: 20, padding: '32px 28px' }}>
                {/* Count-up heading */}
                <div style={{ marginBottom: 24, opacity: revealPhase >= 1 ? 1 : 0, transition: 'opacity 0.3s ease' }}>
                  <p style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.13em', textTransform: 'uppercase', color: C.gold, margin: '0 0 8px' }}>Found on setlist.fm</p>
                  <h2 style={{ fontSize: 36, fontWeight: 800, color: C.text, margin: '0 0 6px', letterSpacing: '-0.02em', lineHeight: 1.1 }}>
                    <span style={{ fontFamily: '"DM Mono", monospace', color: C.gold }}>{countedShows}</span>
                    {' '}
                    <span style={{ opacity: revealPhase >= 2 ? 1 : 0, transition: 'opacity 0.4s ease' }}>listed shows</span>
                  </h2>
                  {revealPhase >= 2 && (
                    <p style={{ fontSize: 13, color: C.muted, margin: '0 0 6px', lineHeight: 1.5 }}>{scopeLine}</p>
                  )}
                  {revealPhase >= 2 && career.cities.length > 0 && (
                    <p style={{ fontSize: 15, color: C.secondary, margin: 0, lineHeight: 1.5 }}>
                      {career.cities.slice(0, 3).join(', ')}{career.cities.length > 3 ? ` and ${career.cities.length - 3} more cities.` : '.'}
                    </p>
                  )}
                </div>

                {/* Stat chips — staggered entry */}
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 20 }}>
                  <div style={{ background: C.goldDim, border: `1px solid ${C.borderGold}`, borderRadius: 12, padding: '14px 16px', opacity: 0, animation: revealPhase >= 3 ? 'fadeUp 0.35s ease forwards' : 'none' }}>
                    <p style={{ fontSize: 24, fontWeight: 800, color: C.gold, margin: '0 0 2px', letterSpacing: '-0.02em', fontFamily: '"DM Mono", monospace' }}>{career.shows.length}</p>
                    <p style={{ fontSize: 11, color: C.muted, margin: 0, letterSpacing: '0.06em', textTransform: 'uppercase' }}>Listed shows read</p>
                  </div>
                  <div style={{ background: 'color-mix(in srgb, var(--sl-text) 3%, transparent)', border: `1px solid ${C.border}`, borderRadius: 12, padding: '14px 16px', opacity: 0, animation: revealPhase >= 3 ? 'fadeUp 0.35s 100ms ease forwards' : 'none' }}>
                    <p style={{ fontSize: 24, fontWeight: 800, color: C.text, margin: '0 0 2px', letterSpacing: '-0.02em', fontFamily: '"DM Mono", monospace' }}>{career.cities.length}</p>
                    <p style={{ fontSize: 11, color: C.muted, margin: 0, letterSpacing: '0.06em', textTransform: 'uppercase' }}>Cities in these</p>
                  </div>
                </div>

                <div style={{ background: 'color-mix(in srgb, var(--sl-text) 3%, transparent)', border: `1px solid ${C.border}`, borderRadius: 12, padding: '16px', marginBottom: 20, opacity: 0, animation: revealPhase >= 3 ? 'fadeUp 0.35s 200ms ease forwards' : 'none' }}>
                  <p style={{ fontSize: 13, color: C.secondary, margin: 0, lineHeight: 1.5 }}>
                    We found part of your performance history. Review it and add your setlists to build your record. Royalty eligibility depends on your PRO&apos;s rules.
                  </p>
                </div>

                {approval}

                {/* Closing line — only when every listed show was read, so the
                    earliest one read really is the first listed. */}
                {revealPhase >= 4 && career.complete && earliestVenue && earliestYear && (
                  <p style={{ fontSize: 12, color: C.secondary, margin: '10px 0 0', textAlign: 'center', opacity: 0, animation: 'fadeUp 0.4s ease forwards', lineHeight: 1.5 }}>
                    First listed show: {earliestVenue}, {earliestYear}.
                  </p>
                )}
              </div>
            )}

            {/* Partial history */}
            {career.state === 'partial' && (
              <div style={{ background: C.card, border: '1px solid color-mix(in srgb, var(--sl-text) 4%, transparent)', borderRadius: 20, padding: '32px 28px' }}>
                <div style={{ marginBottom: 20, opacity: revealPhase >= 1 ? 1 : 0, transition: 'opacity 0.3s ease' }}>
                  <p style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.13em', textTransform: 'uppercase', color: C.gold, margin: '0 0 8px' }}>Your career, started</p>
                  <h2 style={{ fontSize: 36, fontWeight: 800, color: C.text, margin: '0 0 8px', letterSpacing: '-0.02em', lineHeight: 1.1 }}>
                    <span style={{ fontFamily: '"DM Mono", monospace', color: C.gold }}>{countedShows}</span>
                    {' '}
                    <span style={{ opacity: revealPhase >= 2 ? 1 : 0, transition: 'opacity 0.4s ease' }}>listed {career.shows.length === 1 ? 'show' : 'shows'}</span>
                  </h2>
                  {revealPhase >= 2 && (
                    <p style={{ fontSize: 15, color: C.secondary, margin: 0, lineHeight: 1.5 }}>
                      {scopeLine} setlist.fm lists only shows someone has added there.
                    </p>
                  )}
                </div>

                <div style={{ background: 'color-mix(in srgb, var(--sl-text) 3%, transparent)', border: `1px solid ${C.border}`, borderRadius: 12, padding: '16px', marginBottom: 20, opacity: 0, animation: revealPhase >= 3 ? 'fadeUp 0.35s ease forwards' : 'none' }}>
                  <p style={{ fontSize: 13, color: C.secondary, margin: 0, lineHeight: 1.5 }}>Played more shows? Add any that are missing.</p>
                </div>

                {approval}

                {/* Closing line — only when every listed show was read, so the
                    earliest one read really is the first listed. */}
                {revealPhase >= 4 && career.complete && earliestVenue && earliestYear && (
                  <p style={{ fontSize: 12, color: C.secondary, margin: '10px 0 0', textAlign: 'center', opacity: 0, animation: 'fadeUp 0.4s ease forwards', lineHeight: 1.5 }}>
                    First listed show: {earliestVenue}, {earliestYear}.
                  </p>
                )}
              </div>
            )}

            {/* Several setlist.fm artists share this name — the person chooses */}
            {career.state === 'choose' && (
              <div style={{ background: C.card, border: '1px solid color-mix(in srgb, var(--sl-text) 4%, transparent)', borderRadius: 20, padding: '32px 28px' }}>
                <p style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.13em', textTransform: 'uppercase', color: C.gold, margin: '0 0 8px' }}>Your past shows</p>
                <h2 style={{ fontSize: 24, fontWeight: 800, color: C.text, margin: '0 0 8px', letterSpacing: '-0.02em', lineHeight: 1.2 }}>
                  Which one is you?
                </h2>
                <p style={{ fontSize: 13, color: C.secondary, margin: '0 0 16px', lineHeight: 1.5 }}>
                  setlist.fm lists more than one artist for “{career.artistName}”. Choosing keeps another artist’s shows out of your record.
                </p>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {career.candidates.map(c => (
                    <button key={c.mbid} onClick={() => loadCareerHistory(career.artistName, c.mbid)}
                      style={{ width: '100%', textAlign: 'left', padding: '12px 14px', background: 'color-mix(in srgb, var(--sl-text) 3%, transparent)', border: `1px solid ${C.border}`, borderRadius: 12, cursor: 'pointer', fontFamily: 'inherit' }}>
                      <span style={{ display: 'block', fontSize: 14, fontWeight: 700, color: C.text }}>{c.name}</span>
                      {c.disambiguation && <span style={{ display: 'block', fontSize: 12, color: C.muted, marginTop: 2 }}>{c.disambiguation}</span>}
                    </button>
                  ))}
                </div>
                <button onClick={() => setStep(3)} style={secondaryBtn}>
                  None of these — continue
                </button>
              </div>
            )}

            {/* setlist.fm couldn't be read — never shown as "no history" */}
            {career.state === 'failed' && (
              <div style={{ background: C.card, border: '1px solid color-mix(in srgb, var(--sl-text) 4%, transparent)', borderRadius: 20, padding: '32px 28px' }}>
                <p style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.13em', textTransform: 'uppercase', color: C.muted, margin: '0 0 8px' }}>Your past shows</p>
                <h2 style={{ fontSize: 24, fontWeight: 800, color: C.text, margin: '0 0 8px', letterSpacing: '-0.02em', lineHeight: 1.2 }}>
                  We couldn’t check for past shows right now.
                </h2>
                <p style={{ fontSize: 13, color: C.secondary, margin: '0 0 20px', lineHeight: 1.5 }}>
                  setlist.fm didn’t respond. This doesn’t mean nothing is listed. You can try again, or continue and set up your first show.
                </p>
                <button onClick={() => loadCareerHistory(career.artistName || artistName.trim(), null)}
                  style={{ width: '100%', padding: '16px', background: C.gold, border: 'none', borderRadius: 16, color: 'var(--sl-on-accent)', fontSize: 15, fontWeight: 800, letterSpacing: '0.06em', textTransform: 'uppercase', cursor: 'pointer', fontFamily: 'inherit' }}>
                  Try again
                </button>
                <button onClick={() => setStep(3)} style={secondaryBtn}>
                  Continue without past shows
                </button>
              </div>
            )}

            {/* Empty state — no history found */}
            {career.state === 'empty' && (
              <div style={{ background: C.card, border: '1px solid color-mix(in srgb, var(--sl-text) 4%, transparent)', borderRadius: 20, padding: '32px 28px' }}>
                <p style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.13em', textTransform: 'uppercase', color: C.muted, margin: '0 0 8px' }}>Your career</p>
                <h2 style={{ fontSize: 28, fontWeight: 800, color: C.text, margin: '0 0 8px', letterSpacing: '-0.02em', lineHeight: 1.2 }}>
                  Your live record starts here.
                </h2>
                <p style={{ fontSize: 15, color: C.secondary, margin: '0 0 12px', lineHeight: 1.5 }}>
                  Setlistr didn&apos;t find past shows under this artist name. That only means we haven&apos;t found them, not that no record of your performances exists.
                </p>
                <p style={{ fontSize: 15, color: C.secondary, margin: '0 0 20px', lineHeight: 1.5 }}>
                  Keep a record of the songs you perform live. Eligible performances may qualify for royalties under your PRO&apos;s rules; Setlistr helps you prepare the details for your own filing.
                </p>

                <div style={{ background: 'color-mix(in srgb, var(--sl-text) 3%, transparent)', border: `1px solid ${C.border}`, borderRadius: 12, padding: '16px', marginBottom: 20 }}>
                  <p style={{ fontSize: 15, fontWeight: 700, color: C.gold, margin: '0 0 4px' }}>Your record starts with your next show.</p>
                  <p style={{ fontSize: 13, color: C.muted, margin: 0, lineHeight: 1.5 }}>
                    The first show you capture becomes the beginning of your career archive. Every show after that builds it.
                  </p>
                </div>

                <button onClick={() => setStep(3)}
                  style={{ width: '100%', padding: '16px', background: C.gold, border: 'none', borderRadius: 16, color: 'var(--sl-on-accent)', fontSize: 15, fontWeight: 800, letterSpacing: '0.06em', textTransform: 'uppercase', cursor: 'pointer', fontFamily: 'inherit', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8 }}>
                  Begin my record <ArrowRight size={15} strokeWidth={2.5} />
                </button>
              </div>
            )}
          </div>
          )
        })()}

        {/* STEP 3: Spotify */}
        {step === 3 && (
          <div style={{ animation: 'fadeUp 0.3s ease' }}>
            {/* What the approved save actually did, as the server reported it. */}
            {historyResult && (
              <p role="status" style={{ fontSize: 13, color: C.secondary, margin: '0 0 10px', padding: '10px 14px', background: C.greenDim, border: '1px solid color-mix(in srgb, var(--sl-ok) 20%, transparent)', borderRadius: 12, lineHeight: 1.5 }}>
                {historyResult.saved > 0
                  ? `${historyResult.saved} listed ${historyResult.saved === 1 ? 'show' : 'shows'} added to History, marked as imported.${historyResult.alreadyAdded > 0 ? ` ${historyResult.alreadyAdded} ${historyResult.alreadyAdded === 1 ? 'was' : 'were'} already there.` : ''}`
                  : historyResult.alreadyAdded > 0
                    ? 'These listed shows were already in your History. Nothing new was added.'
                    : 'No listed shows were added: none had a usable date.'}
                {historyResult.saved > 0 && historyResult.undated > 0 && ` ${historyResult.undated} without a usable date ${historyResult.undated === 1 ? 'was' : 'were'} left out.`}
                {historyResult.duplicates > 0 && ` ${historyResult.duplicates} ${historyResult.duplicates === 1 ? 'listing had' : 'listings had'} no setlist.fm id and matched another at the same venue on the same day, so ${historyResult.duplicates === 1 ? 'it was' : 'they were'} kept as one.`}
                {historyResult.complete && ` All ${career.shows.length} shows listed on setlist.fm are in your History.`}
              </p>
            )}
            <div style={{ background: C.card, border: '1px solid color-mix(in srgb, var(--sl-text) 4%, transparent)', borderRadius: 20, padding: '32px 28px', marginBottom: 10 }}>
              {importDone ? (
                <div style={{ textAlign: 'center' }}>
                  <div style={{ width: 56, height: 56, borderRadius: '50%', background: C.greenDim, border: '1px solid color-mix(in srgb, var(--sl-ok) 25%, transparent)', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 16px', fontSize: 24 }}>✓</div>
                  <h2 style={{ fontSize: 20, fontWeight: 800, color: C.text, margin: '0 0 6px', letterSpacing: '-0.02em' }}>
                    {importCount} songs ready.
                  </h2>
                  <p style={{ fontSize: 13, color: C.secondary, margin: '0 0 6px', lineHeight: 1.5 }}>
                    Your catalog is loaded. The first time you play one of these live, it joins your record.
                  </p>
                  <p style={{ fontSize: 12, color: C.muted, margin: '0 0 24px' }}>
                    Songs you actually perform will always rank first.
                  </p>
                  <button onClick={finish}
                    style={{ width: '100%', padding: '14px', background: C.gold, border: 'none', borderRadius: 12, color: 'var(--sl-on-accent)', fontSize: 13, fontWeight: 800, letterSpacing: '0.08em', textTransform: 'uppercase', cursor: 'pointer', fontFamily: 'inherit', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8 }}>
                    Let's play a show <ArrowRight size={15} strokeWidth={2.5} />
                  </button>
                </div>
              ) : (
                <>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 16 }}>
                    <div style={{ width: 32, height: 32, borderRadius: '50%', background: 'rgba(30,215,96,0.1)', border: '1px solid rgba(30,215,96,0.2)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="#1ed760"><path d="M12 0C5.4 0 0 5.4 0 12s5.4 12 12 12 12-5.4 12-12S18.66 0 12 0zm5.521 17.34c-.24.359-.66.48-1.021.24-2.82-1.74-6.36-2.101-10.561-1.141-.418.122-.779-.179-.899-.539-.12-.421.18-.78.54-.9 4.56-1.021 8.52-.6 11.64 1.32.42.18.479.659.301 1.02zm1.44-3.3c-.301.42-.841.6-1.262.3-3.239-1.98-8.159-2.58-11.939-1.38-.479.12-1.02-.12-1.14-.6-.12-.48.12-1.021.6-1.141C9.6 9.9 15 10.561 18.72 12.84c.361.181.54.78.241 1.2zm.12-3.36C15.24 8.4 8.82 8.16 5.16 9.301c-.6.179-1.2-.181-1.38-.721-.18-.601.18-1.2.72-1.381 4.26-1.26 11.28-1.02 15.721 1.621.539.3.719 1.02.419 1.56-.299.421-1.02.599-1.559.3z"/></svg>
                    </div>
                    <div>
                      <h2 style={{ fontSize: 22, fontWeight: 800, color: C.text, margin: 0, letterSpacing: '-0.02em' }}>Load your catalog.</h2>
                      <p style={{ fontSize: 12, color: C.muted, margin: 0 }}>We'll listen for these songs at every show.</p>
                    </div>
                  </div>

                  <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
                    <input
                      type="text" value={spotifyQuery}
                      onChange={e => setSpotifyQuery(e.target.value)}
                      onKeyDown={e => e.key === 'Enter' && searchSpotify()}
                      placeholder="Search Spotify for your artist name"
                      style={{ flex: 1, background: C.input, border: `1px solid var(--sl-input-line)`, borderRadius: 10, padding: '12px 14px', color: C.text, fontSize: 14, fontFamily: 'inherit', outline: 'none' }}
                    />
                    <button onClick={searchSpotify} disabled={spotifySearching}
                      style={{ padding: '12px 16px', background: C.gold, border: 'none', borderRadius: 10, color: 'var(--sl-on-accent)', fontSize: 13, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit', whiteSpace: 'nowrap' }}>
                      {spotifySearching ? '...' : 'Search'}
                    </button>
                  </div>

                  {spotifyError && (
                    <p style={{ fontSize: 13, color: C.red, margin: '0 0 12px' }}>{spotifyError}</p>
                  )}

                  {spotifyResults.map(artist => (
                    <button key={artist.id} onClick={() => importFromSpotify(artist)}
                      disabled={importing}
                      style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 12, padding: '12px', background: selectedArtist?.id === artist.id ? C.goldDim : 'color-mix(in srgb, var(--sl-text) 3%, transparent)', border: `1px solid ${selectedArtist?.id === artist.id ? C.borderGold : C.border}`, borderRadius: 12, cursor: importing ? 'not-allowed' : 'pointer', marginBottom: 8, fontFamily: 'inherit', transition: 'all 0.15s ease' }}>
                      {artist.image && (
                        <img src={artist.image} alt={artist.name} style={{ width: 40, height: 40, borderRadius: 8, objectFit: 'cover', flexShrink: 0 }} />
                      )}
                      <div style={{ textAlign: 'left', flex: 1 }}>
                        <p style={{ fontSize: 14, fontWeight: 700, color: C.text, margin: 0 }}>{artist.name}</p>
                        <p style={{ fontSize: 12, color: C.muted, margin: 0 }}>{artist.followers.toLocaleString()} followers</p>
                      </div>
                      {selectedArtist?.id === artist.id && importing && (
                        <div style={{ width: 16, height: 16, borderRadius: '50%', border: `1.5px solid ${C.goldDim}`, borderTopColor: C.gold, animation: 'spin 0.7s linear infinite' }} />
                      )}
                    </button>
                  ))}
                </>
              )}
            </div>

            {!importDone && (
              <button onClick={finish}
                style={{ width: '100%', padding: '14px', background: 'transparent', border: `1px solid ${C.border}`, borderRadius: 12, color: C.muted, fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit' }}>
                I'll add songs during my first show
              </button>
            )}
          </div>
        )}

        <p style={{ textAlign: 'center', fontSize: 13, color: C.muted, marginTop: 16 }}>
          {step === 1 ? 'Your live record starts here' : step === 2 ? 'Performance data you confirm · Not financial advice' : 'Your record starts tonight.'}
        </p>

        <style>{`
          @import url('https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;600;700;800&family=DM+Mono:wght@400;500;700&display=swap');
          @keyframes fadeUp { from{opacity:0;transform:translateY(12px)} to{opacity:1;transform:translateY(0)} }
          @keyframes spin { to{transform:rotate(360deg)} }
          @keyframes breathe { 0%,100%{transform:scale(1);opacity:.3} 50%{transform:scale(1.2);opacity:.8} }
          * { -webkit-tap-highlight-color: transparent; box-sizing: border-box; }
          input::placeholder { color: var(--sl-text-3); }
          input:focus { outline: none; }
          button:active { transform: scale(0.98); }
        `}</style>
      </div>
    </div>
  )
}
