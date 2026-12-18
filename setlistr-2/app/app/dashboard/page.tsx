'use client'
import { useEffect, useState, useRef } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { createClient } from '@/lib/supabase/client'
import { ChevronRight, Mic } from 'lucide-react'
import { useActingAs } from '@/components/ActingAsProvider'
import { openAccountMenu } from '@/components/layout/AccountMenu'
import { useWorkspaceRole } from '@/components/layout/WorkspaceRole'
import { NextShowSummary, useShowActions } from '@/components/scheduling/UpcomingShows'
import { pickNextScheduled } from '@/lib/scheduleTime'
import { TonightBand, useTonightShows, capturerText, UnfinishedCaptureRow } from '@/components/scheduling/TonightShows'
import { isCapturedShow, isCompleteStage } from '@/lib/performance-status'
import { summarizeRecord, showDate, lastShowLabel, milestoneFor } from '@/lib/record-summary'
import { summarizeEntries, isUnresolvedEntry, type StoredEntry } from '@/lib/setlist-entries'
import { hasEverBeenConnected } from '@/lib/teamConnectionHistory'
import {
  estimateRoyalties, aggregateUnclaimedEarnings,
  capacityToBand, type ShowEstimateInput,
} from '@/lib/royalty-estimate'
import { Skeleton } from '@/components/ui/Skeleton'
import { PERFORMED_SONGS_FILTER } from '@/lib/performed-songs'
import { computeFilingStatus, showReadiness, readinessHref, type FilingProfileFields, type ShowReadiness } from '@/lib/filing-status'
import { loadFilingProfile } from '@/lib/load-filing-profile'
import { readClaimInputs } from '@/lib/claim-inputs-storage'

// Direction B ("Editorial"): one Bebas Neue number, one sentence, one ruled
// ledger. Colours come from the --sl-* tokens in app/globals.css so this
// page follows the app's appearance; nothing here hardcodes a palette.
const SANS = '"DM Sans", system-ui, sans-serif'

type Performance = {
  id: string; venue_name: string; artist_name: string
  city: string; country: string; status: string
  submission_status: string | null; started_at: string
  created_at: string; ended_at?: string
  show_type?: string; venue_capacity?: number | null
  data_source?: string | null
  performance_date?: string | null
  show_timezone?: string | null
}

type BitEvent = {
  id: string; datetime: string; venueName: string
  venueCity: string; venueRegion: string; venueCountry: string; url: string
}

type ManagedArtist = { artist_id: string; artist_name: string; role: string; avatar_url?: string | null }

function minutesSince(d: string) { return Math.floor((Date.now() - new Date(d).getTime()) / 60000) }
function hoursSince(d: string)   { return (Date.now() - new Date(d).getTime()) / 3600000 }

function isToday(d: string) {
  const a = new Date(d), b = new Date()
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
}
function isTomorrow(d: string) {
  const a = new Date(d), b = new Date(); b.setDate(b.getDate() + 1)
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
}
function formatShowTime(d: string) { return new Date(d).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) }
function formatShowDate(d: string) { return new Date(d).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }) }
function formatElapsed(fromIso: string) {
  const mins = Math.max(0, minutesSince(fromIso))
  return `${Math.floor(mins / 60)}:${String(mins % 60).padStart(2, '0')}`
}
function possessive(name: string) { return /s$/i.test(name) ? `${name}’` : `${name}’s` }
function songsText(n: number) { return `${n} ${n === 1 ? 'song' : 'songs'}` }
function money(n: number) { return `~$${Math.round(n).toLocaleString('en-US')}` }
function isCanadian(country?: string | null, city?: string | null) {
  return ['CA','Canada','ca'].includes(country || '') ||
    ['toronto','vancouver','montreal','calgary','edmonton','ottawa','winnipeg'].some(c => (city || '').toLowerCase().includes(c)) ||
    (country || '').toLowerCase().includes('canada')
}

// ── Shared pieces (styles only; each is used in more than one place) ──
const bandButton: React.CSSProperties = {
  width: '100%', display: 'flex', alignItems: 'center', gap: 12, minHeight: 'var(--d-band, 64px)', padding: '10px 12px',
  borderRadius: 18, border: 'none', cursor: 'pointer', textAlign: 'left', fontFamily: SANS,
  background: 'var(--sl-band-bg)', boxShadow: 'var(--sl-band-ring)', color: 'var(--sl-text)',
}
const bandTitle: React.CSSProperties = { display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden', overflowWrap: 'anywhere', fontSize: 16, fontWeight: 700, lineHeight: 1.25 } as React.CSSProperties
const bandSub: React.CSSProperties = { display: 'block', fontSize: 13, color: 'var(--sl-text-2)', marginTop: 2 }
// Sizes read --d-* so the wider layouts (see the container rules at the
// bottom of the page) can use the approved desktop measurements; phones get
// the fallbacks, unchanged.
const rowBase: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 12, minHeight: 'var(--d-row, 56px)', padding: '12px 0', borderBottom: '1px solid var(--sl-line)' }
const rowLabel: React.CSSProperties = { flex: 1, minWidth: 0, fontSize: 'var(--d-label, 14px)', color: 'var(--sl-text-2)', lineHeight: 1.35 }
const rowSmall: React.CSSProperties = { display: 'block', fontSize: 13, color: 'var(--sl-text-3)', marginTop: 1 }
const rowValue: React.CSSProperties = { textAlign: 'right', fontSize: 'var(--d-value, 16px)', fontWeight: 600, color: 'var(--sl-text)', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }
const unit: React.CSSProperties = { fontWeight: 400, color: 'var(--sl-text-3)' }

// Dismissing the optional Spotify row is remembered per signed-in account on
// this device (the account is in the key, as lib/claim-progress.ts does).
const spotifyRowDismissedKey = (viewerId: string) => `setlistr:home-spotify-row-dismissed:${viewerId}`
function readSpotifyRowDismissed(viewerId: string): boolean {
  try { return window.localStorage.getItem(spotifyRowDismissedKey(viewerId)) === '1' } catch { return false }
}
function writeSpotifyRowDismissed(viewerId: string) {
  try { window.localStorage.setItem(spotifyRowDismissedKey(viewerId), '1') } catch { /* storage unavailable */ }
}
const sectionHeading: React.CSSProperties = { fontSize: 14, fontWeight: 600, color: 'var(--sl-text-2)', margin: '40px 0 4px' }
const primaryButton: React.CSSProperties = { display: 'inline-flex', alignItems: 'center', justifyContent: 'center', minHeight: 48, padding: '0 20px', borderRadius: 14, border: 'none', fontFamily: SANS, fontSize: 16, fontWeight: 700, cursor: 'pointer', background: 'var(--sl-gold)', color: 'var(--sl-on-gold)' }
const secondaryButton: React.CSSProperties = { ...primaryButton, background: 'var(--sl-surface)', color: 'var(--sl-text)' }
const chevron = <ChevronRight size={18} aria-hidden="true" style={{ color: 'var(--sl-text-3)', flexShrink: 0 }} />

function StatusLine({ color, children }: { color: string; children: React.ReactNode }) {
  return (
    <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 700, color, marginBottom: 1 }}>
      <span aria-hidden="true" style={{ width: 7, height: 7, borderRadius: '50%', background: color, flexShrink: 0 }} />
      {children}
    </span>
  )
}


export default function DashboardPage() {
  const router = useRouter()
  const { actingAs, setActingAs, resolved } = useActingAs()

  const [performances, setPerformances]         = useState<Performance[]>([])
  const [loading, setLoading]                   = useState(true)
  // Stale-response guard (docs/ui-standard.md → Loading). Every load takes
  // a generation number; only the newest one may write results, errors or
  // the loading flag, so a slow response for a workspace the user has
  // already left is dropped. `dataFor` records which workspace the data on
  // screen belongs to; until it matches the current one the page shows the
  // skeleton, never the previous workspace's record under the new header.
  const loadGenRef = useRef(0)
  const [dataFor, setDataFor]                   = useState<string | null>(null)
  const [livePerf, setLivePerf]                 = useState<Performance | null>(null)
  const [morningAfterPerf, setMorningAfterPerf] = useState<Performance | null>(null)
  const [totalSongs, setTotalSongs]             = useState(0)
  const [userId, setUserId]                     = useState<string | null>(null)
  const [ownArtistName, setOwnArtistName]       = useState<string | null>(null)
  const [ownAvatarUrl, setOwnAvatarUrl]         = useState<string | null>(null)
  const [artistName, setArtistName]             = useState<string | null>(null)
  // Set only when loadDelegateContext's own re-verification of the
  // acting-as artist fails — previously a silent `if (data.error) return`
  // that left whatever the PREVIOUS render had (another artist's name,
  // another artist's shows) on screen with no indication anything had
  // gone wrong. Cleared on every successful load.
  const [contextLoadError, setContextLoadError] = useState(false)
  // The own-workspace equivalent: the performances query itself failed.
  // Previously ignored, which rendered a real artist's record as empty
  // ("Your first show starts your record") — wrong, and alarming.
  const [ownLoadError, setOwnLoadError]         = useState(false)
  const [estimatesUnavailable, setEstimatesUnavailable] = useState(false)
  const [showEstimates, setShowEstimates]       = useState<ShowEstimateInput[]>([])
  const [submittedEstimates, setSubmittedEstimates] = useState<ShowEstimateInput[]>([])
  const [songCountMap, setSongCountMap]         = useState<Record<string, number>>({})
  const [lookupName, setLookupName]             = useState<string | null>(null)
  const [upcomingShows, setUpcomingShows]       = useState<BitEvent[]>([])
  const [todayShow, setTodayShow]               = useState<BitEvent | null>(null)
  const [managedArtists, setManagedArtists]     = useState<ManagedArtist[]>([])
  const [careerTotalShows, setCareerTotalShows] = useState<number>(0)
  const [careerStartYear, setCareerStartYear]   = useState<number>(0)
  // How the record is counted: on demand, behind the information button.
  const [countInfoOpen, setCountInfoOpen]       = useState(false)
  // The optional "Add your released songs" row (welcome state, own
  // workspace): shown only once this account is known to have no songs
  // imported from Spotify and hasn't dismissed the row on this device.
  const [spotifyRow, setSpotifyRow]             = useState<'unknown' | 'show' | 'hide'>('unknown')
  // What filing readiness is worked out from (as History and the Filing
  // Queue do): the PRO and identity details, and whether the song counts
  // were read. null: not read, so a saved show is only said to be saved.
  const [filingProfile, setFilingProfile]       = useState<{ profile: FilingProfileFields; isDelegate: boolean } | null>(null)
  const [songCountsRead, setSongCountsRead]     = useState(false)
  // The latest show's setlist (and the show waiting for review, when that's a
  // different one), read for Home's preview: up to three titles and the entry
  // counts by the shared named/unidentified rule (lib/setlist-entries.ts).
  // null: not read yet; 'error': the read failed.
  const [previewEntries, setPreviewEntries]     = useState<Record<string, StoredEntry[]> | 'error' | null>(null)

  // Gated on `resolved` (not just present-but-still-validating `actingAs`) so
  // this never runs before the provider has finished checking a saved value
  // against /api/team/managed-artists — restores the original single-path
  // shape (either load delegate data and return, or load own data), since
  // `actingAs` is now guaranteed settled by the time this fires.
  useEffect(() => {
    if (!resolved) return
    const supabase = createClient()
    const gen = ++loadGenRef.current
    const current = () => gen === loadGenRef.current
    async function load() {
      try { await loadInner() } catch (err) {
        if (!current()) return
        // Any failed read lands on the error state with Try again — never an
        // endless skeleton, and never a guess (an unread profile looks like
        // "no artist name", which would wrongly route to onboarding).
        console.error('[Dashboard] load failed:', err)
        setPerformances([]); setLivePerf(null); setMorningAfterPerf(null)
        if (actingAs) setContextLoadError(true); else setOwnLoadError(true)
        setDataFor(actingAs ? actingAs.artist_id : 'own')
        setLoading(false)
      }
    }
    async function loadInner() {
      const { data: { user } } = await supabase.auth.getUser()
      if (user) setUserId(user.id)

      if (user) {
        const [{ data: profile, error: profileError }, managedRes, { data: betaInvite }] = await Promise.all([
          supabase.from('profiles').select('bandsintown_artist_name, artist_name, full_name, avatar_url').eq('id', user.id).single(),
          fetch('/api/team/managed-artists'),
          // RLS (users_read_own_invite: email = auth.jwt()->>'email') is
          // the authorization boundary here — this can only ever read the
          // signed-in user's own row, never another email's. Read-only,
          // selects workspace routing below; never consulted by
          // can_act_for/can_write_for or any other grant of real access.
          user.email
            ? supabase.from('beta_invites').select('invited_role').eq('email', user.email).maybeSingle()
            : Promise.resolve({ data: null }),
        ])
        if (profileError) throw profileError
        // The team list only decides routing for someone with no artist
        // name of their own; for them a failed read must not be taken as
        // "no connections".
        if (!managedRes.ok && !profile?.artist_name?.trim()) throw new Error(`managed-artists ${managedRes.status}`)
        const managedData = managedRes.ok ? await managedRes.json() : { managed: [] }
        const managed: ManagedArtist[] = managedData.managed || []
        const recruitedAsManager = betaInvite?.invited_role === 'manager'

        // Onboarding sets up an ARTIST identity — never required of someone
        // who only ever manages other artists and has no artist_name of
        // their own to invent. A pure manager (no artist_name, but at least
        // one accepted delegation, OR recruited as a manager with none yet)
        // goes straight to their actual workspace instead. Only a genuinely
        // new user with no artist identity AND no history as a team member
        // still goes through onboarding, preserving that check exactly as
        // before.
        //
        // recruitedAsManager only ever matters inside this same outer
        // !artist_name branch — an established artist (real artist_name
        // already set) never reaches this block regardless of what they
        // were originally recruited as, so this can never redirect someone
        // who has already built a real artist identity, including a real
        // artist who also happens to manage other artists.
        //
        // Scoped to !actingAs: a manager-only account's own artist_name is
        // STILL empty while they're acting as one of their managed artists —
        // that's expected and fine, since this page is about to render that
        // ARTIST's dashboard, not the viewer's own. Without this guard, a
        // pure-manager delegate landing here while acting-as (e.g. via the
        // workspace switcher, or navigating back from live capture) was
        // bounced straight back to /app/manager on every load, discarding
        // the acting-as selection and making the whole flow unusable for
        // exactly this account type — confirmed as the real cause behind
        // "can't find how to enter/use the acting-as dashboard."
        if (!profile?.artist_name?.trim() && !actingAs) {
          if (managed.length > 0 || recruitedAsManager) { router.replace('/app/manager'); return }
          // A team-only user whose LAST connection was just removed has
          // managed.length === 0 and, since Grant access defaulted
          // beta_invites.invited_role to 'artist' when no role was passed
          // (approvals before the role had to be chosen; see
          // app/api/admin/beta-invite/route.ts),
          // recruitedAsManager is also false even though they were never
          // an artist either — that default is not proof of an established
          // artist workspace. Without this check they fell straight into
          // onboarding and were asked to invent an artist identity.
          // hasEverBeenConnected tells them apart from a genuinely new
          // user (who has NO delegation history at all, accepted or not)
          // by whether they were EVER a real, accepted team member for
          // some artist — revoked or not. Routes to Team, which already
          // renders its own disconnected-workspace recovery state for
          // exactly this case.
          if (await hasEverBeenConnected(supabase, user.id)) { router.replace('/app/team'); return }
          router.replace('/app/onboarding'); return
        }

        const name = profile?.artist_name || profile?.full_name || null
        setOwnArtistName(name)
        setOwnAvatarUrl(profile?.avatar_url ?? null)
        if (profile?.bandsintown_artist_name) setLookupName(profile.bandsintown_artist_name)

        setManagedArtists(managed)

        if (actingAs) {
          await loadDelegateContext(actingAs.artist_id, actingAs.artist_name, gen)
          if (current()) setLoading(false)
          return
        }

        setArtistName(name)
      }

      await loadOwnPerformances(supabase, gen)
      if (current()) setLoading(false)
    }
    load()
  }, [resolved])

  async function loadOwnPerformances(supabase: any, gen: number) {
    // Deliberately session-user-only, never actingAsArtistId — this is only
    // ever called from the !actingAs branch of the load effect and from
    // switchToOwn(), both meant to show just the logged-in user's own data.
    // switchToOwn() in particular calls setActingAs(null) then this in the
    // same tick; actingAsArtistId wouldn't reflect that until the next
    // render, so consulting it here would still resolve to the artist being
    // exited, not the user's own account.
    const { data: { user } } = await supabase.auth.getUser()
    const targetUserId = user?.id || ''
    const [{ data, error }, { data: profileCareer }, filingCtx] = await Promise.all([
      supabase
        .from('performances_visible')
        .select(`id, venue_name, artist_name, city, country, status, submission_status, started_at, ended_at, created_at, data_source, performance_date, shows ( show_type, timezone ), venues ( capacity )`)
        .eq('user_id', targetUserId)
        .order('created_at', { ascending: false }),
      supabase
        .from('profiles')
        .select('career_total_shows, career_start_year')
        .eq('id', targetUserId)
        .single(),
      // Optional: without it a saved show is only said to be saved.
      loadFilingProfile(supabase, null, targetUserId).catch(() => null),
    ])
    if (gen !== loadGenRef.current) return
    setFilingProfile(filingCtx ? { profile: filingCtx.profile, isDelegate: false } : null)
    if (profileCareer?.career_total_shows) setCareerTotalShows(profileCareer.career_total_shows)
    if (profileCareer?.career_start_year) setCareerStartYear(profileCareer.career_start_year)
    setDataFor('own')
    if (error) { setPerformances([]); setLivePerf(null); setMorningAfterPerf(null); setOwnLoadError(true); return }
    setOwnLoadError(false)
    if (data) processPerformances(data, undefined, false, gen)
  }

  async function loadDelegateContext(artistId: string, artistDisplayName: string, gen: number) {
    let data: any
    try {
      const res = await fetch(`/api/team/context-data?artist_id=${artistId}`)
      data = await res.json()
      if (!res.ok && !data?.error) data = { error: `context-data ${res.status}` }
    } catch (err) {
      // Network failure or a non-JSON response: same outcome as a refused
      // re-check — cleared, and said so.
      data = { error: String(err) }
    }
    if (gen !== loadGenRef.current) return
    setDataFor(artistId)
    if (data.error) {
      // This route independently re-verifies the accepted/non-revoked
      // delegation on every call (app/api/team/context-data/route.ts) —
      // an error here means that re-check just failed, not a transient
      // fetch hiccup. Clearing rather than leaving whatever a PREVIOUS
      // successful load (this artist, or a different one) left behind is
      // what makes the failure visible instead of silently showing
      // stale/wrong-context data under a page that still looks normal.
      setArtistName(null); setPerformances([]); setLookupName(null)
      setCareerTotalShows(0); setCareerStartYear(0)
      setContextLoadError(true)
      return
    }
    setContextLoadError(false)
    // The same route loadFilingProfile reads for a teammate: the artist's PRO
    // only, never their identity details.
    setFilingProfile({ profile: { pro_affiliation: data.pro_affiliation ?? null, legal_name: null, ipi_number: null }, isDelegate: true })
    setArtistName(data.artist_name)
    if (data.bandsintown_artist_name) setLookupName(data.bandsintown_artist_name)
    if (data.career_total_shows) setCareerTotalShows(data.career_total_shows)
    if (data.career_start_year) setCareerStartYear(data.career_start_year)
    processPerformances(data.performances, data.songCountMap, !!data.song_counts_unavailable, gen)
  }

  function processPerformances(rawPerfs: any[], existingSongCountMap?: Record<string, number>, songCountsUnavailable = false, gen?: number) {
    const perfs: Performance[] = rawPerfs.map((p: any) => ({
      id: p.id, venue_name: p.venue_name, artist_name: p.artist_name,
      city: p.city, country: p.country, status: p.status,
      submission_status: p.submission_status || null,
      started_at: p.started_at, ended_at: p.ended_at || null, created_at: p.created_at,
      show_type: p.shows?.show_type || p.show_type || 'single',
      venue_capacity: p.venues?.capacity || p.venue_capacity || null,
      data_source: p.data_source || 'captured',
      performance_date: p.performance_date || null,
      show_timezone: p.shows?.timezone || null,
    }))
    setPerformances(perfs)
    setSongCountsRead(false)

    // Only captured shows feed operational flows. Also excludes 'draft' —
    // an Upload Performance draft row created the instant a file is picked
    // (app/api/upload-performance's POST), before any metadata/songs exist.
    // It only becomes a real, presentable record at status 'review' (the
    // Continue-to-Review PATCH). An abandoned draft must never be treated
    // as a real/captured show anywhere below (live/morningAfter/estimates
    // all derive from this list).
    const capturedPerfs = perfs.filter(p => p.data_source !== 'setlistfm_imported' && p.status !== 'draft')

    const live = capturedPerfs.find(p =>
      (p.status === 'live' || p.status === 'pending') &&
      minutesSince(p.started_at || p.created_at) < 360
    )
    setLivePerf(live || null)

    const morningAfter = capturedPerfs.find(p => {
      const hoursAgo = hoursSince(p.ended_at || p.started_at)
      return hoursAgo > 0 && hoursAgo <= 18 &&
        p.status !== 'live' && p.status !== 'pending' &&
        p.submission_status !== 'submitted'
    })
    setMorningAfterPerf(morningAfter || null)

    const buildEstimates = (countMap: Record<string, number>) => {
      const unclaimed: ShowEstimateInput[] = capturedPerfs
        .filter(p => p.status !== 'live' && p.status !== 'pending' && p.submission_status !== 'submitted')
        .map(p => ({
          performanceId: p.id, status: p.status,
          songCount: countMap[p.id] || 0,
          venueCapacityBand: capacityToBand(p.venue_capacity),
          showType: (p.show_type as any) || 'single',
          territory: isCanadian(p.country, p.city) ? 'CA' : 'US',
        })).filter(e => e.songCount > 0)

      const submitted: ShowEstimateInput[] = capturedPerfs
        .filter(p => p.submission_status === 'submitted')
        .map(p => ({
          performanceId: p.id, status: 'complete',
          songCount: countMap[p.id] || 0,
          venueCapacityBand: capacityToBand(p.venue_capacity),
          showType: (p.show_type as any) || 'single',
          territory: isCanadian(p.country, p.city) ? 'CA' : 'US',
        })).filter(e => e.songCount > 0)

      setShowEstimates(unclaimed)
      setSubmittedEstimates(submitted)
      setSongCountMap(countMap)
      setTotalSongs(Object.values(countMap).reduce((a, b) => a + b, 0))
      setSongCountsRead(true)
    }

    // Song counts only feed the estimates. When they can't be read the
    // estimate rows say so instead of silently disappearing.
    if (existingSongCountMap) {
      setEstimatesUnavailable(songCountsUnavailable)
      buildEstimates(existingSongCountMap)
    } else {
      const supabase = createClient()
      supabase.from('performance_songs_visible').select('performance_id')
        .in('performance_id', capturedPerfs.map(p => p.id))
        .or(PERFORMED_SONGS_FILTER)
        .then(({ data: songData, error: songError }) => {
          if (gen !== undefined && gen !== loadGenRef.current) return
          setEstimatesUnavailable(!!songError)
          if (songError) { buildEstimates({}); setSongCountsRead(false); return }
          const countMap: Record<string, number> = {}
          songData?.forEach((s: any) => { countMap[s.performance_id] = (countMap[s.performance_id] || 0) + 1 })
          buildEstimates(countMap)
        }, () => { if (gen !== undefined && gen !== loadGenRef.current) return; setEstimatesUnavailable(true); buildEstimates({}); setSongCountsRead(false) })
    }
  }

  async function switchToOwn() {
    const gen = ++loadGenRef.current
    setLoading(true)
    setActingAs(null)
    setLookupName(null); setUpcomingShows([]); setTodayShow(null)
    setArtistName(ownArtistName)
    const supabase = createClient()
    const { data: profile } = await supabase.from('profiles').select('bandsintown_artist_name').eq('id', userId!).single()
    if (gen !== loadGenRef.current) return
    if (profile?.bandsintown_artist_name) setLookupName(profile.bandsintown_artist_name)
    await loadOwnPerformances(supabase, gen)
    if (gen === loadGenRef.current) setLoading(false)
  }

  // Workspace switching now also happens from AccountMenu (the shared
  // AppShell header), outside this page entirely — the main load effect
  // above only reads `actingAs` once, at initial resolve, to pick the
  // right FIRST load path; it does not react to `actingAs` changing
  // later. Without this, switching via AccountMenu would update the
  // shared provider state but leave this page showing the PREVIOUS
  // context's stale artistName/performances/lookupName under a new,
  // mismatched banner. Tracks the previously-observed artist id so the
  // very first observation (already handled by the main load effect,
  // including a page load that restores an existing selection) is never
  // double-fetched — only a genuine, later change clears stale state and
  // reloads, exactly as switchToOwn above already does for its own
  // button, just reactively instead of only from a local handler.
  const prevActingAsIdRef = useRef<string | null | undefined>(undefined)
  useEffect(() => {
    if (!resolved) return
    const currentId = actingAs?.artist_id ?? null
    if (prevActingAsIdRef.current === undefined) { prevActingAsIdRef.current = currentId; return }
    if (prevActingAsIdRef.current === currentId) return
    prevActingAsIdRef.current = currentId

    const gen = ++loadGenRef.current
    const current = () => gen === loadGenRef.current
    setLoading(true)
    setLookupName(null); setUpcomingShows([]); setTodayShow(null)
    const fail = () => { if (!current()) return; setPerformances([]); setDataFor(actingAs ? actingAs.artist_id : 'own'); if (actingAs) setContextLoadError(true); else setOwnLoadError(true) }
    if (actingAs) {
      loadDelegateContext(actingAs.artist_id, actingAs.artist_name, gen).catch(fail).finally(() => { if (current()) setLoading(false) })
    } else {
      setArtistName(ownArtistName)
      const supabase = createClient()
      loadOwnPerformances(supabase, gen).catch(fail).finally(() => { if (current()) setLoading(false) })
    }
  }, [resolved, actingAs])

  useEffect(() => {
    if (!lookupName) return
    async function fetchUpcoming() {
      try {
        let events: BitEvent[] = []
        const bitRes  = await fetch(`/api/bandsintown/upcoming?artist=${encodeURIComponent(lookupName!)}`)
        const bitData = await bitRes.json()
        events = bitData.events || []
        if (events.length === 0) {
          const tmRes  = await fetch(`/api/ticketmaster/upcoming?artist=${encodeURIComponent(lookupName!)}`)
          const tmData = await tmRes.json()
          events = tmData.events || []
        }
        setUpcomingShows(events.filter(e => new Date(e.datetime) > new Date()).slice(0, 3))
        setTodayShow(events.find(e => isToday(e.datetime)) || null)
      } catch {}
    }
    fetchUpcoming()
  }, [lookupName])


  // Elapsed time on the live-session row: re-rendered each 30s while a
  // show is in progress, nothing otherwise.
  const [, setTick] = useState(0)
  useEffect(() => {
    if (!livePerf) return
    const t = setInterval(() => setTick(v => v + 1), 30000)
    return () => clearInterval(t)
  }, [livePerf])

  // ── DERIVED RECORD DATA ──
  // Hero, milestone, "of N shows" and "Last show" all come from one
  // isCapturedShow() set — see lib/record-summary.ts.
  const record             = summarizeRecord(performances)
  const recordShows        = performances.filter(isCapturedShow)
  const aggregate          = aggregateUnclaimedEarnings(showEstimates)
  const submittedAggregate = aggregateUnclaimedEarnings(submittedEstimates)
  const lifetimeTotal      = aggregate.totalExpected + submittedAggregate.totalExpected

  // Home leads with one show: the latest on the record (the same
  // isCapturedShow set the count uses, newest by the show's own date). A show
  // still waiting for review keeps its own link, even when something else
  // (a show in progress, tonight's booking) leads.
  const byShowDateDesc = (a: Performance, b: Performance) => (showDate(b)?.getTime() ?? 0) - (showDate(a)?.getTime() ?? 0)
  const latestShow = (record.lastShow && recordShows.find(p => p.id === record.lastShow!.id)) || [...recordShows].sort(byShowDateDesc)[0] || null
  const pendingReview = recordShows.filter(p => !isCompleteStage(p)).sort(byShowDateDesc)[0] || null
  const previewIds = Array.from(new Set([latestShow?.id, pendingReview?.id].filter(Boolean) as string[])).join(',')
  useEffect(() => {
    if (!previewIds) { setPreviewEntries(null); return }
    let cancelled = false
    setPreviewEntries(null)
    createClient().from('performance_songs_visible').select('performance_id, title, source, artist_modified, position')
      .in('performance_id', previewIds.split(',')).or(PERFORMED_SONGS_FILTER).order('position')
      .then(({ data, error }: { data: any[] | null; error: any }) => {
        if (cancelled) return
        if (error) { setPreviewEntries('error'); return }
        const byShow: Record<string, StoredEntry[]> = {}
        for (const r of data || []) (byShow[r.performance_id] ||= []).push(r)
        setPreviewEntries(byShow)
      }, () => { if (!cancelled) setPreviewEntries('error') })
    return () => { cancelled = true }
  }, [previewIds])
  const entriesFor = (id: string | undefined): StoredEntry[] | null =>
    id && previewEntries && previewEntries !== 'error' ? (previewEntries[id] || []) : null
  const shortDay = (p: Performance) => showDate(p)?.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }) || ''

  // A show's readiness by the shared rule. Its filing details are only
  // judged once the PRO details and song counts were read (and the delegate
  // route's counts weren't refused); until then a saved show is "Saved".
  function readinessOf(p: Performance): ShowReadiness {
    const canJudge = !!filingProfile && songCountsRead && !estimatesUnavailable
    const filing = canJudge ? computeFilingStatus(
      { status: p.status, submission_status: p.submission_status, started_at: p.started_at, city: p.city || null, venue_city: null, venue_capacity: p.venue_capacity || null },
      songCountMap[p.id] || 0, filingProfile!.profile, filingProfile!.isDelegate, userId ? readClaimInputs(userId, p.id) : {},
    ) : null
    return showReadiness(p, filing, !!filingProfile?.isDelegate)
  }

  function navigateToPerformance(p: Performance) {
    if (p.data_source === 'setlistfm_imported') return
    // Live capture only for people who can capture (canCapture, below): the
    // capture page has no read-only mode.
    if (p.status === 'live' || p.status === 'pending') { if (canCapture) router.push(`/app/live/${p.id}`); return }
    else if (p.submission_status === 'submitted') router.push(`/app/submit/${p.id}`)
    else router.push(`/app/review/${p.id}`)
  }

  function startShowFromBIT(event: BitEvent) {
    const params = new URLSearchParams({ venue: event.venueName, city: event.venueCity, country: event.venueCountry })
    router.push(`/app/show/new?${params.toString()}`)
  }

  async function retryLoad() {
    const gen = ++loadGenRef.current
    setLoading(true)
    try {
      if (actingAs) await loadDelegateContext(actingAs.artist_id, actingAs.artist_name, gen)
      else await loadOwnPerformances(createClient(), gen)
    } catch {
      if (gen !== loadGenRef.current) return
      setPerformances([]); setDataFor(actingAs ? actingAs.artist_id : 'own'); if (actingAs) setContextLoadError(true); else setOwnLoadError(true)
    }
    if (gen === loadGenRef.current) setLoading(false)
  }

  // Capture-adjacent actions (the "Tonight" row, starting from a listing,
  // the empty state's capture hint) follow the app frame's role answer —
  // never offered to a Viewer, nor before a team role is known.
  const { canWrite: canCapture } = useWorkspaceRole()

  // Tonight's scheduled show(s) and whose capture is in progress, for the
  // selected workspace (docs/tonight-show-one-tap-plan.md). Starts go
  // through Schedule's own linked Start and confirmation.
  const workspaceId = resolved ? (actingAs?.artist_id || userId) : null
  const workspaceName = actingAs ? actingAs.artist_name : ownArtistName
  const tonight = useTonightShows(workspaceId, !!workspaceId)
  const tonightActions = useShowActions({ artistName: workspaceName, onChanged: tonight.refresh, entry: 'dashboard', artistId: workspaceId, onRefused: tonight.refresh })
  const overline      = actingAs ? `${possessive(actingAs.artist_name)} shows played` : 'Shows played'
  const loadFailed    = (contextLoadError && !!actingAs) || (ownLoadError && !actingAs)
  const showLoading   = loading || dataFor !== (actingAs ? actingAs.artist_id : 'own')
  const linkRow: React.CSSProperties = { ...rowBase, width: '100%', background: 'none', border: 'none', borderBottom: '1px solid var(--sl-line)', cursor: 'pointer', fontFamily: SANS, textAlign: 'left' }

  // Listed history (setlist.fm listings the artist added): never counted on
  // the record; the welcome points to it in History.
  const listedCount = performances.filter(p => p.data_source === 'setlistfm_imported').length
  const welcoming = !showLoading && !loadFailed && record.count === 0
  // The first show on the record: Home says so and points to the next set
  // (the gold capture control, no other start button); filing stays a
  // secondary row in the ledger.
  const firstShowHome = !showLoading && !loadFailed && record.count === 1
  useEffect(() => {
    if (!welcoming || actingAs || !userId) { setSpotifyRow('hide'); return }
    if (readSpotifyRowDismissed(userId)) { setSpotifyRow('hide'); return }
    let cancelled = false
    createClient().from('user_songs').select('id', { count: 'exact', head: true })
      .eq('user_id', userId).eq('source', 'spotify_import')
      .then(({ count, error }) => { if (!cancelled) setSpotifyRow(!error && count === 0 ? 'show' : 'hide') })
    return () => { cancelled = true }
  }, [welcoming, actingAs, userId])
  function dismissSpotifyRow() {
    if (userId) writeSpotifyRowDismissed(userId)
    setSpotifyRow('hide')
  }

  // ── "What's happening now" rows: compact, above the record, never
  //    instead of it. Same destinations and actions as before. ──
  // A link back into live capture only for the person whose capture it is
  // (their own start, from /api/shows/timeline's active section). A
  // teammate's capture, a Viewer, or an unknown owner sees the same status
  // with no link, so a second device is never invited to start listening.
  const liveBand = livePerf && (() => {
    const owner = tonight.active && tonight.active.id === livePerf.id ? tonight.active : null
    const mine = canCapture && !!owner?.own
    const mightBeInterrupted = minutesSince(livePerf.started_at || livePerf.created_at) > 5 && mine
    const body = (
      <>
        <span aria-hidden="true" style={{ width: 40, height: 40, borderRadius: '50%', flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'radial-gradient(circle at 40% 35%, #dcc06a, #c9a84c 55%, #8a6520)', color: '#0a0908' }}>
          <Mic size={16} strokeWidth={2.4} />
        </span>
        <span style={{ flex: 1, minWidth: 0 }}>
          {mightBeInterrupted
            ? <StatusLine color="var(--sl-live)">Capture may have been interrupted</StatusLine>
            : <StatusLine color="var(--sl-ok)">Show in progress</StatusLine>}
          <span style={bandTitle}>{livePerf.venue_name || 'Untitled show'}</span>
          <span style={bandSub}>{mine ? (mightBeInterrupted ? 'Tap to resume capture' : 'Tap to continue capture') : owner ? capturerText(owner, workspaceName) : 'Being captured by the artist or their team'}</span>
        </span>
        <span style={{ fontFamily: '"DM Mono", monospace', fontSize: 18, color: 'var(--sl-text-2)', fontVariantNumeric: 'tabular-nums' }}>{formatElapsed(livePerf.started_at || livePerf.created_at)}</span>
      </>
    )
    return mine ? (
      <button onClick={() => navigateToPerformance(livePerf)} aria-label={`${mightBeInterrupted ? 'Resume capture' : 'Continue capture'} at ${livePerf.venue_name || 'this show'}`} style={bandButton}>
        {body}{chevron}
      </button>
    ) : (
      <div role="status" style={{ ...bandButton, cursor: 'default' }}>{body}</div>
    )
  })()

  // A show still waiting for review: one row with its own way back in, under
  // whatever leads (a show in progress, tonight's booking), or above the
  // latest show when that's a different, saved one. Without a lead, the latest
  // show itself says "Needs review" and needs no second row.
  const pendingToName = (entriesFor(pendingReview?.id) || []).filter(isUnresolvedEntry).length
  const reviewRow = (lead: boolean) => pendingReview && (lead || pendingReview.id !== latestShow?.id) && (
    <button onClick={() => navigateToPerformance(pendingReview)} aria-label={`${canCapture ? 'Review' : 'View'} the setlist from ${pendingReview.venue_name || 'this show'}`} style={bandButton}>
      <span style={{ flex: 1, minWidth: 0 }}>
        <StatusLine color="var(--sl-warn)">Needs review</StatusLine>
        <span style={bandTitle}>{pendingReview.venue_name || 'Untitled show'}</span>
        <span style={bandSub}>{[shortDay(pendingReview), pendingToName ? `${pendingToName} to name` : null].filter(Boolean).join(' · ')}</span>
      </span>
      <span style={{ fontSize: 13, fontWeight: 800, letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--sl-gold-text)', flexShrink: 0 }}>{canCapture ? 'Review' : 'View'}</span>
    </button>
  )

  // Tonight: a show booked in Setlistr comes first and starts linked to its
  // booking; a Bandsintown/Ticketmaster listing is offered only when no
  // booked show is eligible (unchanged behaviour).
  const scheduledBand = !livePerf && canCapture && tonight.items.length > 0 && (
    <TonightBand items={tonight.items}
      onStart={i => tonightActions.confirmAndStart(i.show)}
      onChoose={() => router.push('/app/show/new')}
      onAddTime={() => router.push('/app/schedule')} />
  )
  const startMessage = tonightActions.startError && (
    <p role="alert" style={{ fontSize: 13, color: 'var(--sl-danger)', margin: '2px 4px 0', lineHeight: 1.4 }}>{tonightActions.startError}</p>
  )
  const todayBand = scheduledBand || (todayShow && !livePerf && canCapture && (
    <button onClick={() => startShowFromBIT(todayShow)} aria-label={`Start capture at ${todayShow.venueName}`} style={bandButton}>
      <span style={{ flex: 1, minWidth: 0 }}>
        <StatusLine color="var(--sl-ok)">{actingAs ? `${actingAs.artist_name} plays tonight` : 'Tonight'}</StatusLine>
        <span style={bandTitle}>{todayShow.venueName}</span>
        <span style={bandSub}>{formatShowTime(todayShow.datetime)}{todayShow.venueCity ? ` · ${todayShow.venueCity}` : ''}</span>
      </span>
      {chevron}
    </button>
  ))

  // Captures interrupted and never ended (older than the live window above).
  // Their saved songs wait here until finished; the live page offers Finish
  // or Keep capturing. Only the person whose capture it is gets the link,
  // as with the live row (the capture page has no read-only mode).
  const unfinishedBands = tonight.unfinished.length > 0 && (
    <>{tonight.unfinished.slice(0, 3).map(u => (
      <UnfinishedCaptureRow key={u.id} capture={u} artistName={workspaceName} canCapture={canCapture}
        onOpen={() => router.push(`/app/live/${u.id}`)} />
    ))}</>
  )

  // One lead, in order: a show in progress, tonight's booking. A show still
  // to review stays reachable under it.
  const leadBand = !!(liveBand || unfinishedBands || todayBand)
  const reviewBand = !showLoading && !loadFailed && reviewRow(leadBand)
  const hasBand = !showLoading && (!!(liveBand || unfinishedBands || todayBand || reviewBand || startMessage))
  const bands = hasBand && (
    // minmax(0, 1fr): a row's long text truncates or wraps inside the column instead
    // of widening it past a narrow screen (320 px at larger text sizes).
    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 8, paddingTop: 8 }}>{liveBand}{unfinishedBands}{todayBand}{startMessage}{reviewBand}</div>
  )

  const captionStyle: React.CSSProperties = { fontSize: 'var(--d-cap, 16px)', color: 'var(--sl-text-2)', margin: '12px 0 0', lineHeight: 1.45, maxWidth: '22em' }
  // Each state fills the same three areas: the poster (number + sentence),
  // the ledger, and "more" (coming up, recent shows). On phones they stack
  // in that order; with room for two columns the ledger sits beside the
  // poster, as in the approved desktop design.
  let poster: React.ReactNode = null
  let ledger: React.ReactNode = null
  if (showLoading) {
    poster = (
      <div aria-busy="true" aria-label={actingAs ? `Loading ${possessive(actingAs.artist_name)} record` : 'Loading your record'} style={{ paddingTop: 20 }}>
        {/* Follows the loaded record: overline, number (its own size), the
            one-line sentence, then the milestone dots and Last show. */}
        <Skeleton w="40%" h={16} />
        <Skeleton w="30%" h="calc(var(--d-hero, min(104px, 30cqw)) * 0.8)" mt={14} r={12} />
        <Skeleton w="70%" h={20} mt={14} />
        <Skeleton w="100%" h={140} mt={14} />
      </div>
    )
    ledger = <div aria-hidden="true" style={{ paddingTop: 'var(--d-ledger-mt, 44px)' }}><Skeleton w={130} h={14} />{[0, 1, 2].map(i => <Skeleton key={i} h={44} mt={14} />)}</div>
  } else if (loadFailed) {
    // Never the previous workspace's figures in its place — the load paths
    // above clear them before this renders.
    poster = (
      <div role="alert" style={{ paddingTop: 40, maxWidth: 560 }}>
        <h1 style={{ fontSize: 22, fontWeight: 700, letterSpacing: '-0.01em', margin: '0 0 8px', color: 'var(--sl-text)' }}>{actingAs ? `${possessive(actingAs.artist_name)} record didn’t load` : 'Your record didn’t load'}</h1>
        <p style={{ fontSize: 16, color: 'var(--sl-text-2)', lineHeight: 1.45, margin: '0 0 18px' }}>
          {actingAs
            ? 'Your access may have changed, or the connection dropped. Nothing from another workspace is shown in its place.'
            : 'The connection dropped before the record arrived. Your shows are safe.'}
        </p>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
          <button onClick={retryLoad} style={primaryButton}>Try again</button>
          {actingAs && <button onClick={openAccountMenu} style={secondaryButton}>Switch workspace</button>}
        </div>
      </div>
    )
  } else if (record.count === 0) {
    // No shows yet: a welcome and the way in, not a giant zero.
    const welcomeName = actingAs ? actingAs.artist_name : (artistName || ownArtistName)
    poster = (
      <div style={{ paddingTop: hasBand ? 12 : 20 }}>
        <h1 style={{ fontSize: 26, fontWeight: 800, letterSpacing: '-0.02em', lineHeight: 1.15, color: 'var(--sl-text)', margin: '0 0 8px', textWrap: 'balance', overflowWrap: 'anywhere' } as React.CSSProperties}>
          {welcomeName ? `Welcome, ${welcomeName}.` : 'Welcome to Setlistr.'}
        </h1>
        {/* Never "starting over": listed history, when added, is already
           here; the record grows with each show captured. */}
        <p style={{ ...captionStyle, margin: 0 }}>
          <b style={{ color: 'var(--sl-text)', fontWeight: 600 }}>
            {listedCount > 0
              ? (actingAs ? `${possessive(actingAs.artist_name)} history is here. Capture what comes next.` : 'Your history is here. Capture what comes next.')
              : (actingAs ? `Capture the next show. Build ${possessive(actingAs.artist_name)} live record.` : 'Capture your next show. Build your live record.')}
          </b>
          {canCapture && <> {scheduledBand ? 'Tap tonight’s booking, or the gold button, when the set starts.' : 'Tap the gold button when the set starts.'} Played already? You can <Link href="/app/upload/new" style={{ color: 'var(--sl-gold-text)', fontWeight: 600 }}>upload a recording</Link>.</>}
        </p>
        {(listedCount > 0 || spotifyRow === 'show') && (
          <div style={{ marginTop: 20, borderTop: '1px solid var(--sl-line)' }}>
            {listedCount > 0 && (
              <Link href="/app/history" style={{ ...linkRow, color: 'inherit', textDecoration: 'none' }}>
                <span style={rowLabel}>
                  <span style={{ color: 'var(--sl-text)', fontWeight: 600 }}>Listed on setlist.fm</span>
                  <span style={rowSmall}>{listedCount} {listedCount === 1 ? 'listing' : 'listings'} in History · listed history, not counted</span>
                </span>
                <ChevronRight size={18} aria-hidden="true" style={{ color: 'var(--sl-text-3)', flexShrink: 0 }} />
              </Link>
            )}
            {spotifyRow === 'show' && (
              <div style={{ ...rowBase, padding: 0 }}>
                <Link href="/app/settings#song-catalog" style={{ ...rowLabel, display: 'block', padding: '12px 0', color: 'inherit', textDecoration: 'none' }}>
                  <span style={{ color: 'var(--sl-text)', fontWeight: 600 }}>Add your released songs</span>
                  <span style={rowSmall}>Optional · from Spotify · listed for quick add during shows</span>
                </Link>
                <button onClick={dismissSpotifyRow} aria-label="Dismiss: add your released songs"
                  style={{ width: 44, height: 44, flexShrink: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', background: 'none', border: 'none', borderRadius: 22, color: 'var(--sl-text-3)', cursor: 'pointer', fontSize: 16, fontFamily: SANS }}>
                  ✕
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    )
  } else {
    // The latest show leads: its day, venue and city (no photo needed), its
    // saved state with the real entry totals, the first three titles and
    // VIEW SETLIST. Then the record, listed history and filing, one row each.
    const ls = latestShow
    const rows = entriesFor(ls?.id)
    const counts = rows ? summarizeEntries(rows) : null
    const savedShow = !!ls && isCompleteStage(ls)
    const d = ls ? showDate(ls) : null
    const when = d ? lastShowLabel(d) : ''
    const kicker = record.count === 1
      ? (actingAs ? `${possessive(actingAs.artist_name)} first show on the record` : 'Your first show on the record')
      : [when, /\d{4}/.test(when) ? null : (ls ? shortDay(ls) : null)].filter(Boolean).join(' · ')
    const place = [ls?.city, record.count === 1 && ls ? shortDay(ls) : null].filter(Boolean).join(' · ')
    const milestone = milestoneFor(record.count)
    // Something else leads (a show in progress, tonight's booking): the latest
    // show steps back to one row, unless it is the show waiting for review,
    // whose row is already under the lead.
    const compact = leadBand
    const lastShowRow = compact && ls && ls.id !== pendingReview?.id && (
      <button onClick={() => navigateToPerformance(ls)} className="sl-hoverable" style={{ ...linkRow, minHeight: 60 }}>
        <span style={rowLabel}>
          <span style={{ display: 'block', fontSize: 13, color: 'var(--sl-text-3)' }}>Last show</span>
          <span style={{ display: 'block', color: 'var(--sl-text)', fontWeight: 600, fontSize: 16 }}>{ls.venue_name || 'Untitled show'}</span>
          <span style={rowSmall}>{[ls.city, shortDay(ls), savedShow ? (counts ? `Saved · ${counts.unidentified > 0 ? `${counts.entries} ${counts.entries === 1 ? 'entry' : 'entries'} · ${counts.unidentified} unidentified` : `${counts.entries} ${counts.entries === 1 ? 'song' : 'songs'}`}` : 'Saved') : null].filter(Boolean).join(' · ')}</span>
        </span>
        {chevron}
      </button>
    )
    // The record (History) and listed history: one row each.
    const recordRows = (
      <>
        <Link href="/app/history" className="sl-hoverable" style={{ ...linkRow, color: 'inherit', textDecoration: 'none' }}>
          <span style={rowLabel}>
            <span style={{ color: 'var(--sl-text)', fontWeight: 600 }}>{record.count} {record.count === 1 ? 'show' : 'shows'} on {actingAs ? possessive(actingAs.artist_name) : 'your'} record</span>
            <span style={rowSmall}>Next milestone · show {milestone.next} · {milestone.toGo} to go</span>
          </span>
          {chevron}
        </Link>
        {listedCount > 0 && (
          <Link href="/app/history" className="sl-hoverable" style={{ ...linkRow, color: 'inherit', textDecoration: 'none' }}>
            <span style={rowLabel}>
              <span style={{ color: 'var(--sl-text)', fontWeight: 600 }}>Listed on setlist.fm</span>
              <span style={rowSmall}>{listedCount} {listedCount === 1 ? 'listing' : 'listings'} in History · listed history, not counted</span>
            </span>
            {chevron}
          </Link>
        )}
      </>
    )
    poster = ls && (compact ? (
      <div style={{ paddingTop: 12 }}>
        {lastShowRow && <div style={{ borderTop: '1px solid var(--sl-line)' }}>{lastShowRow}</div>}
        <div style={{ borderTop: lastShowRow ? undefined : '1px solid var(--sl-line)' }}>
          {recordRows}
        </div>
      </div>
    ) : (
      <div style={{ paddingTop: hasBand ? 20 : 24 }}>
        <section aria-label="Latest show" style={{ position: 'relative' }}>
          <span aria-hidden="true" style={{ display: 'block', width: 44, height: 2, background: 'var(--sl-gold)', margin: '0 0 16px' }} />
          <p style={{ fontSize: 12.5, fontWeight: 800, letterSpacing: '0.14em', textTransform: 'uppercase', color: 'var(--sl-gold-text)', margin: '0 0 8px', overflowWrap: 'anywhere' }}>{kicker}</p>
          <h1 style={{ fontSize: 34, fontWeight: 800, letterSpacing: '-0.03em', lineHeight: 1.06, color: 'var(--sl-text)', margin: 0, textWrap: 'balance', overflowWrap: 'anywhere' } as React.CSSProperties}>{ls.venue_name || 'Untitled show'}</h1>
          {place && <p style={{ fontSize: 16, color: 'var(--sl-text-2)', margin: '4px 0 0' }}>{place}</p>}
          {/* Saved state, with the real totals: every entry, and the
              unidentified ones counted apart. A show still in review says so. */}
          <p role="status" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 6, fontSize: 15.5, color: 'var(--sl-text)', margin: '14px 0 0', lineHeight: 1.4 }}>
            <span aria-hidden="true" style={{ width: 8, height: 8, borderRadius: '50%', background: savedShow ? 'var(--sl-ok)' : 'var(--sl-warn)', flexShrink: 0, marginRight: 2 }} />
            {savedShow ? (
              <>
                <span style={{ fontWeight: 600 }}>Saved</span>
                {counts && (counts.unidentified > 0
                  ? <><span>· {counts.entries} {counts.entries === 1 ? 'entry' : 'entries'}</span><span style={{ color: 'var(--sl-warn)', fontWeight: 600 }}>· {counts.unidentified} unidentified</span></>
                  : <span>· {counts.entries} {counts.entries === 1 ? 'song' : 'songs'}</span>)}
              </>
            ) : (
              <span style={{ color: 'var(--sl-warn)', fontWeight: 600 }}>Needs review{counts && counts.unidentified > 0 ? ` · ${counts.unidentified} to name` : ''}</span>
            )}
          </p>
          {/* Up to three titles; the full setlist is one tap away. */}
          {previewEntries === null ? (
            <div aria-hidden="true" style={{ marginTop: 12 }}>{[0, 1, 2].map(i => <Skeleton key={i} h={20} w={`${60 - i * 10}%`} mt={i ? 14 : 0} />)}</div>
          ) : rows && rows.length > 0 ? (
            <ol aria-label="First songs of the setlist" style={{ listStyle: 'none', margin: '10px 0 0', padding: 0 }}>
              {rows.slice(0, 3).map((r, i) => (
                <li key={i} style={{ display: 'flex', alignItems: 'baseline', gap: 14, padding: '9px 0', borderTop: '1px solid var(--sl-line)' }}>
                  <span style={{ fontSize: 12.5, color: 'var(--sl-text-3)', minWidth: 16, textAlign: 'right', fontFamily: '"DM Mono", monospace', flexShrink: 0 }}>{i + 1}</span>
                  {isUnresolvedEntry(r)
                    ? <span style={{ fontSize: 16, fontWeight: 600, color: 'var(--sl-warn)' }}>Unidentified</span>
                    : <span style={{ fontSize: 16, color: 'var(--sl-text)', lineHeight: 1.3, overflowWrap: 'anywhere' }}>{r.title}</span>}
                </li>
              ))}
            </ol>
          ) : (
            <p style={{ fontSize: 14, color: 'var(--sl-text-3)', margin: '10px 0 0' }}>{previewEntries === 'error' ? 'The setlist preview didn’t load.' : 'No songs on this setlist.'}</p>
          )}
          <button onClick={() => navigateToPerformance(ls)} style={{ display: 'inline-flex', alignItems: 'center', minHeight: 44, marginTop: 4, padding: 0, background: 'none', border: 'none', fontFamily: SANS, fontSize: 13.5, fontWeight: 800, letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--sl-gold-text)', cursor: 'pointer' }}>
            {!savedShow && canCapture ? 'Review setlist' : 'View setlist'}
          </button>
        </section>
        <div style={{ marginTop: 16, borderTop: '1px solid var(--sl-line)' }}>
          {recordRows}
        </div>
      </div>
    ))
    // Filing stays in Submissions: one quiet row here, with the first show's
    // one filing step when there is one (shared readiness rule).
    const firstReadiness = firstShowHome && recordShows[0] ? readinessOf(recordShows[0]) : null
    const firstHref = firstReadiness && recordShows[0] ? readinessHref(recordShows[0].id, firstReadiness) : null
    const firstStep = firstReadiness && firstHref && firstReadiness.step && (firstReadiness.kind === 'details' || firstReadiness.kind === 'ready')
      ? { label: firstReadiness.kind === 'ready' ? 'Your claim sheet is ready' : firstReadiness.step, note: firstReadiness.kind === 'ready' ? 'You submit it to your PRO yourself.' : 'For the claim sheet you submit to your PRO yourself.', href: firstHref }
      : null
    const showEstimate = !estimatesUnavailable && lifetimeTotal > 0
    const filingSummary = [
      `${record.submitted} of ${record.count} marked submitted`,
      estimatesUnavailable ? 'estimates didn’t load' : showEstimate ? `${money(lifetimeTotal)} est.` : null,
    ].filter(Boolean).join(' · ')
    ledger = (
      <div style={{ marginTop: 'var(--d-ledger-mt, 28px)', borderTop: '1px solid var(--sl-line)' }}>
        <Link href={firstStep ? firstStep.href : '/app/file'} className="sl-hoverable" style={{ ...linkRow, color: 'inherit', textDecoration: 'none' }}>
          <span style={rowLabel}>
            <span style={{ color: 'var(--sl-text)', fontWeight: 600 }}>{firstStep ? firstStep.label : 'Filing and royalties'}</span>
            <span style={rowSmall}>{firstStep ? firstStep.note : filingSummary}</span>
          </span>
          {chevron}
        </Link>
        {!firstStep && showEstimate && (
          <p style={{ fontSize: 13, color: 'var(--sl-text-3)', margin: '10px 0 0', lineHeight: 1.45 }}>Estimates only, not guaranteed. Payouts vary by PRO.</p>
        )}
      </div>
    )
  }

  // A booking already featured in the Tonight row isn't repeated under
  // Coming up: the next distinct booking is shown there instead, or, when
  // there is none, that item is left out (the same "next" rule as Schedule).
  const featuredIds = scheduledBand ? tonight.items.map(i => i.show.id) : []
  const comingUpRedundant = featuredIds.length > 0 && !pickNextScheduled(tonight.shows.filter(s => !featuredIds.includes(s.id))).next
  // Before the first recorded show, scheduling is never the next step: with
  // no booking, "Coming up" (and its "Nothing scheduled" prompt) is left out.
  // Bookings, when there are any, show as always.
  const quietSchedule = welcoming && !pickNextScheduled(tonight.shows.filter(s => !featuredIds.includes(s.id))).next

  const more = !showLoading && !loadFailed && (
    <>
      {/* ── Coming up: the next scheduled show, plus external listings ── */}
      {userId && ((!comingUpRedundant && !quietSchedule) || upcomingShows.length > 0) && (
        <>
          <h2 style={sectionHeading}>Coming up</h2>
          {!comingUpRedundant && !quietSchedule && (
            <div style={{ marginTop: 8 }}>
              <NextShowSummary artistId={actingAs?.artist_id || userId} skipIds={featuredIds} />
            </div>
          )}
        </>
      )}
      {upcomingShows.length > 0 && (
        <div>
          {upcomingShows.map(event => {
            const isEventToday = isToday(event.datetime)
            const dateLabel = isEventToday ? 'Tonight' : isTomorrow(event.datetime) ? 'Tomorrow' : formatShowDate(event.datetime)
            const inner = (
              <>
                <span style={{ width: 88, flexShrink: 0 }}>
                  <span style={{ display: 'block', fontSize: 14, fontWeight: 600, color: isEventToday ? 'var(--sl-gold-text)' : 'var(--sl-text)' }}>{dateLabel}</span>
                  <span style={{ display: 'block', fontSize: 13, color: 'var(--sl-text-3)' }}>{formatShowTime(event.datetime)}</span>
                </span>
                <span style={{ flex: 1, minWidth: 0 }}>
                  <span style={{ display: 'block', fontSize: 16, fontWeight: 600, color: 'var(--sl-text)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{event.venueName}</span>
                  <span style={{ display: 'block', fontSize: 13, color: 'var(--sl-text-3)' }}>{event.venueCity}{event.venueRegion ? `, ${event.venueRegion}` : ''}</span>
                </span>
              </>
            )
            // Tapping a listing starts capture there, as before — not
            // offered to a read-only Viewer.
            return canCapture ? (
              <button key={event.id} onClick={() => startShowFromBIT(event)} aria-label={`Start capture at ${event.venueName}, ${dateLabel}`} className="sl-hoverable" style={linkRow}>
                {inner}{chevron}
              </button>
            ) : (
              <div key={event.id} style={rowBase}>{inner}</div>
            )
          })}
        </div>
      )}

    </>
  )

  return (
    <div className="sl-dash" style={{ position: 'relative', minHeight: 'var(--sl-page-min-height, 100svh)', background: 'var(--sl-bg)', color: 'var(--sl-text)', fontFamily: SANS, overflow: 'hidden' }}>
      <div className="sl-dash-inner" style={{ maxWidth: 'var(--d-max, 480px)', margin: '0 auto', padding: 'var(--d-pad, 0 20px 40px)', position: 'relative' } as React.CSSProperties}>
        {/* One soft glow behind the number (Dark only; the Light token is none). */}
        <div aria-hidden="true" style={{ position: 'absolute', top: 40, left: 'var(--d-glow-left, -110px)', width: 'var(--d-glow, 440px)', height: 'var(--d-glow, 440px)', borderRadius: '50%', pointerEvents: 'none', background: 'var(--sl-hero-glow)' } as React.CSSProperties} />
        <div className="sl-dash-grid" style={{ position: 'relative' }}>
          {bands && <div className="sl-a-band">{bands}</div>}
          <div className="sl-a-poster">{poster}</div>
          {ledger && <div className="sl-a-ledger">{ledger}</div>}
          {more && <div className="sl-a-more">{more}</div>}
        </div>
      </div>

      <style>{`
        /* Layout follows the width this page actually has (the content area
           beside the desktop sidebar, or the phone screen), not the window. */
        .sl-dash { container-type: inline-size; container-name: sl-dash; }
        /* One column (phones, tablets): tonight, the record, recent shows,
           then filing and royalties, then what's coming up. */
        .sl-dash-grid { display: flex; flex-direction: column; }
        /* Recent shows: date | name | status | chevron. Where the column is
           narrow (small phones, larger text) the status moves under the name
           instead of squeezing it. */
        .sl-recent { container-type: inline-size; }
        .sl-recent-row { grid-template-columns: 34px minmax(0, 1fr) auto auto; column-gap: 12px; row-gap: 2px; align-items: center; }
        .sl-recent-date { grid-row: 1 / span 2; }
        .sl-recent-name { grid-column: 2; grid-row: 1 / span 2; }
        .sl-recent-status { grid-column: 3; grid-row: 1 / span 2; }
        .sl-recent-row > svg { grid-column: 4; grid-row: 1 / span 2; }
        @container (max-width: 330px) {
          .sl-recent-row { grid-template-columns: 34px minmax(0, 1fr) auto; }
          .sl-recent-name { grid-row: 1; }
          .sl-recent-status { grid-column: 2; grid-row: 2; }
          .sl-recent-row > svg { grid-column: 3; }
        }
        /* Wider single column (tablets, narrow laptop windows): desktop
           type sizes, everything still stacked. */
        @container sl-dash (min-width: 600px) {
          .sl-dash-inner {
            --d-max: 640px; --d-pad: 0 32px 56px;
            --d-label: 15px; --d-value: 17px; --d-row: 60px; --d-cap: 18px; --d-ov: 15px; --d-band: 76px;
            --d-dot: 10px; --d-dot-gap: 5px;
            --d-hero: clamp(160px, 40cqw, 260px); --d-hero-band: clamp(160px, 40cqw, 260px);
          }
        }
        /* Room for the approved two-column composition: poster | ledger. */
        @container sl-dash (min-width: 900px) {
          .sl-dash-inner {
            --d-max: 1120px; --d-pad: 0 48px 64px; --d-ledger-mt: 26px;
            --d-hero: clamp(160px, 26cqw, 300px); --d-hero-band: clamp(160px, 26cqw, 300px);
            --d-glow: 760px; --d-glow-left: 120px;
          }
          .sl-dash-grid {
            display: grid; grid-template-columns: minmax(0, 1fr) minmax(360px, 440px); column-gap: 72px;
            grid-template-areas: "band band" "poster ledger" "poster more" "poster recent"; grid-template-rows: auto auto auto 1fr;
            align-items: start; padding-top: 8px;
          }
          .sl-a-band { grid-area: band; margin-bottom: 12px; }
          .sl-a-poster { grid-area: poster; }
          .sl-a-ledger { grid-area: ledger; padding-top: 0; }
          .sl-a-more { grid-area: more; }
          .sl-a-recent { grid-area: recent; }
        }
      `}</style>
    </div>
  )
}
