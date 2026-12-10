'use client'
import { useEffect, useState, useRef } from 'react'
import { useRouter } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'
import { Search, Music2, ChevronDown, ChevronUp, SlidersHorizontal } from 'lucide-react'
import { estimateRoyalties, capacityToBand } from '@/lib/royalty-estimate'
import { useActingAs } from '@/components/ActingAsProvider'
import { isRealVenue } from '@/lib/performance-status'
import { showDay, showDayKey, compareShowsNewestFirst } from '@/lib/show-date'
import { computeFilingStatus, showReadiness, type FilingStatusResult, type ShowReadiness } from '@/lib/filing-status'
import { loadFilingProfile } from '@/lib/load-filing-profile'
import { readClaimInputs } from '@/lib/claim-inputs-storage'
import { countsFromRows } from '@/lib/submissions-nav-counts'
import { SubmissionsSwitcher } from '@/components/SubmissionsSwitcher'
import { SubmissionEntryRow, SubmissionRowsSkeleton, SubmissionsDesktopStyles } from '@/components/SubmissionEntryRow'
import { Skeleton } from '@/components/ui/Skeleton'
import { LoadError } from '@/components/ui/LoadError'
import { useWorkspaceRole } from '@/components/layout/WorkspaceRole'
import { UnfinishedCaptureRow, useUnfinishedCaptures } from '@/components/scheduling/TonightShows'
import { PERFORMED_SONGS_FILTER } from '@/lib/performed-songs'

const CARD = {
  background: 'var(--sl-card-bg)',
  boxShadow: 'var(--sl-card-inset)',
}

const C = {
  bg: 'var(--sl-bg)', card: 'var(--sl-surface)', cardHover: 'var(--sl-surface-2)',
  border: 'color-mix(in srgb, var(--sl-text) 7%, transparent)', borderGold: 'color-mix(in srgb, var(--sl-accent) 30%, transparent)',
  // secondary/muted match app/app/file and SubmissionEntryRow's own
  // tokens — previously darker here specifically, which meant lower
  // text contrast on this page than its Submissions sibling for no
  // reason tied to this page's own content.
  input: 'var(--sl-input-bg)', text: 'var(--sl-text)', secondary: 'var(--sl-text-2)', muted: 'var(--sl-text-3)',
  gold: 'var(--sl-accent)', goldDim: 'color-mix(in srgb, var(--sl-accent) 10%, transparent)',
  green: 'var(--sl-ok)', greenDim: 'color-mix(in srgb, var(--sl-ok) 8%, transparent)',
  red: 'var(--sl-danger)', redDim: 'color-mix(in srgb, var(--sl-danger) 8%, transparent)',
  blue: 'var(--sl-info)', blueDim: 'color-mix(in srgb, var(--sl-info) 10%, transparent)',
}

type Performance = {
  id:                string
  venue_name:        string
  artist_name:       string
  city:              string
  country:           string
  status:            string
  submission_status: string | null
  started_at:        string
  created_at:        string
  performance_date?: string | null
  show_timezone?:    string | null
  venue_capacity?:   number | null
  show_type?:        string | null
  song_count?:       number
  captured_by_name?: string | null
  venue_id?:         string | null
  photo_url?:        string | null
  data_source?:      string | null
  notes?:            string | null
  // The actual filing-readiness result — the SAME computeFilingStatus()
  // app/app/file (Filing Queue) uses, so "Ready to submit" means the same rule on
  // both screens. A show whose setlist still needs review, or whose PRO/identity/
  // required details aren't filled in, is 'needs_review' here exactly like
  // it is on the Filing Queue — not "Ready to submit" merely because its
  // raw `status` says complete/completed/exported.
  filing: FilingStatusResult
  // What the row says: the shared readiness rule (lib/filing-status.ts
  // showReadiness), the same one Home uses. A saved show missing a filing
  // detail stays "Saved", with its next step; only a show whose setlist
  // hasn't been reviewed "Needs review".
  readiness: ShowReadiness
}

function getDisplayStatus(p: Performance): { label: string; color: string } {
  const r = p.readiness
  // 'submitted' is purely the artist's own self-reported action — Setlistr
  // never files with a PRO or verifies receipt (see markSubmitted() in
  // app/app/submit/[id]/page.tsx). "Marked Submitted" says exactly that;
  // "Submitted" on its own reads as if someone/something confirmed it.
  if (r.kind === 'submitted') return { label: 'Marked Submitted', color: C.green }
  if (r.kind === 'live') return { label: 'Live', color: C.red }
  if (r.kind === 'ready') return { label: 'Ready to submit', color: 'var(--sl-gold-text)' }
  if (r.kind === 'details' && r.shortStep) return { label: `Saved · ${r.shortStep}`, color: C.secondary }
  // Same quiet text colour the Filing Queue uses, so these read differently
  // from Ready to submit (gold) at a glance.
  return { label: r.label, color: C.secondary }
}

// Imported setlist.fm listings: listed history, shown in their own section.
// Not captured in Setlistr, so never filed, reviewed or counted here.
const isListed = (p: Pick<Performance, 'data_source'>) => p.data_source === 'setlistfm_imported'
// The import notes "Imported from Setlist.fm · N songs", and since #25
// " · setlist.fm listing <id>" (setlist.fm's own id for the listing).
const listedSongCount = (notes?: string | null) => { const m = /·\s*(\d+)\s+songs?/.exec(notes || ''); return m ? Number(m[1]) : 0 }
const listedSourceId = (notes?: string | null) => { const m = /· setlist\.fm listing ([A-Za-z0-9]{1,40})$/.exec(notes || ''); return m ? m[1] : null }
// Imports since the career reveal also keep the listing's setlist.fm page
// (its attribution link): " · https://www.setlist.fm/setlist/….html".
const listedUrl = (notes?: string | null) => { const m = /· (https:\/\/www\.setlist\.fm\/setlist\/[A-Za-z0-9%._~\-/]+\.html)(?: ·|$)/.exec(notes || ''); return m ? m[1] : null }

function getTerritory(country?: string, city?: string): string {
  const s = ((country || '') + ' ' + (city || '')).toLowerCase()
  if (s.includes('canada') || s.includes('ontario') || s.includes('british columbia')
    || s.includes('alberta') || s.includes('quebec') || s.includes('toronto')
    || s.includes('vancouver') || s.includes('montreal') || s.trim() === 'ca') return 'CA'
  return 'US'
}

const NO_PERFORMANCES: Performance[] = []
const SR_ONLY: React.CSSProperties = { position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' }

export default function HistoryPage() {
  const router = useRouter()
  const { actingAs, actingAsArtistId, resolved } = useActingAs()
  const [loadedPerformances, setPerformances] = useState<Performance[]>([])
  const [filtered, setFiltered]         = useState<Performance[]>([])
  // The list is shown only while the workspace it was loaded for is still
  // the active one — switching artists never shows the previous artist's
  // shows or counts, and a slow response for an old workspace is ignored.
  const workspaceKey = actingAsArtistId || 'own'
  const [loaded, setLoaded] = useState<{ key: string; status: 'ok' | 'error' } | null>(null)
  const [reloadToken, setReloadToken] = useState(0)
  const ready  = loaded?.key === workspaceKey && loaded.status === 'ok'
  const failed = loaded?.key === workspaceKey && loaded.status === 'error'
  const performances = ready ? loadedPerformances : NO_PERFORMANCES
  const [search, setSearch]             = useState('')
  const [dateFrom, setDateFrom]         = useState('')
  const [dateTo, setDateTo]             = useState('')
  const [showFilters, setShowFilters]   = useState(false)
  const [statusFilter, setStatusFilter] = useState<string>('all')
  // setlist.fm's listing count stored by the import (profiles.career_total_shows),
  // to say whether the listed history here is all of it. null: not known.
  const [listedTotal, setListedTotal]   = useState<number | null>(null)
  const [openListed, setOpenListed]     = useState<string | null>(null)

  const [deletePending, setDeletePending] = useState<string | null>(null)
  const deletePendingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [deletingIds, setDeletingIds]     = useState<Record<string, boolean>>({})
  const [deleteErrors, setDeleteErrors]   = useState<Record<string, string>>({})
  const [undoBanner, setUndoBanner]       = useState<{ id: string; venueName: string } | null>(null)
  const undoBannerTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [undoing, setUndoing]             = useState(false)
  const [undoError, setUndoError]         = useState('')
  // Delete controls live behind Edit, which only accounts that can write in
  // this workspace see (Viewers and unknown roles never do — the delete
  // route already refuses them; this just stops offering a dead end).
  const { canWrite } = useWorkspaceRole()
  const [editing, setEditing]             = useState(false)
  // Unfinished captures aren't part of the record (the list below excludes
  // live shows), but their saved songs must stay findable from History too.
  const [ownId, setOwnId] = useState<string | null>(null)
  const unfinished = useUnfinishedCaptures(resolved ? (actingAsArtistId || ownId) : null, resolved)

  async function loadPerformances(isCancelled: () => boolean) {
    const supabase = createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) { router.push('/auth/login'); return }
    setOwnId(user.id)
    const key = actingAsArtistId || 'own'

    // Same profile fetch (and the same owner/delegate identity-privacy
    // boundary) app/app/file (Filing Queue) uses — see
    // lib/load-filing-profile.ts. Fails closed to "no PRO selected" rather
    // than crashing the page if the delegate-context lookup errors, since
    // that's the same as any other case computeFilingStatus already
    // treats as not-yet-ready.
    // The profile and the show list are fetched together (neither needs
    // the other), after the single sign-in check above.
    const filingCtxPromise = loadFilingProfile(supabase, actingAs, user.id).catch(e => {
      console.error('History: filing profile load failed:', e)
      return { profile: { pro_affiliation: null, legal_name: null, ipi_number: null }, isDelegate: !!actingAsArtistId }
    })

    const perfQuery = supabase
      .from('performances_visible')
      .select('id, venue_name, venue_id, artist_name, city, country, status, submission_status, started_at, created_at, performance_date, captured_by_name, photo_url, data_source, notes, shows(show_type, timezone), venues(capacity)')
      .eq('user_id', actingAsArtistId || user.id)
      .not('status', 'in', '("live","pending")')
      // Excludes Upload Performance drafts (status='draft', created the
      // instant a file is picked, before any metadata/songs exist — see
      // app/api/upload-performance's POST). Today these are only kept off
      // this page by the isRealVenue(venue_name) filter below, since a
      // draft's venue_name is always '' — that's an incidental side effect
      // of a filter meant for something else, not a designed guarantee.
      // Excluding by status directly closes the actual gap at the source.
      .neq('status', 'draft')
      .order('started_at', { ascending: false })

    // Optional: a teammate may not be able to read it, and then the listed
    // history is described without claiming it's complete.
    const listedTotalPromise = Promise.resolve(supabase.from('profiles').select('career_total_shows').eq('id', actingAsArtistId || user.id).maybeSingle())
      .then(({ data }) => (typeof data?.career_total_shows === 'number' && data.career_total_shows > 0 ? data.career_total_shows : null), () => null)

    const [filingCtx, { data, error }, total] = await Promise.all([filingCtxPromise, perfQuery, listedTotalPromise])
    // A failed request shows the error with Try again — never an empty
    // "Your record starts tonight".
    if (error) throw error

    if (data) {
      const perfIds = data.map((p: any) => p.id)
      const { data: songData, error: songError } = perfIds.length > 0
        ? await supabase
          .from('performance_songs_visible')
          .select('performance_id')
          .in('performance_id', perfIds)
          .or(PERFORMED_SONGS_FILTER)
        : { data: [], error: null }
      if (songError) throw songError

      const countMap: Record<string, number> = {}
      songData?.forEach((s: any) => { countMap[s.performance_id] = (countMap[s.performance_id] || 0) + 1 })

      const clean: Performance[] = data
        .filter((p: any) => isRealVenue(p.venue_name))
        .map((p: any) => {
          const songCount = countMap[p.id] || 0
          const claimInputs = readClaimInputs(user.id, p.id)
          const filing = computeFilingStatus(
            {
              status: p.status,
              submission_status: p.submission_status || null,
              started_at: p.started_at,
              city: p.city || null,
              venue_city: null,
              venue_capacity: p.venues?.capacity || null,
            },
            songCount, filingCtx.profile, filingCtx.isDelegate, claimInputs,
          )
          const readiness = showReadiness({ status: p.status, submission_status: p.submission_status || null }, filing, filingCtx.isDelegate)
          return {
            id: p.id, venue_name: p.venue_name, artist_name: p.artist_name,
            city: p.city, country: p.country, status: p.status,
            submission_status: p.submission_status || null,
            started_at: p.started_at, created_at: p.created_at,
            performance_date: p.performance_date || null, show_timezone: p.shows?.timezone || null,
            venue_capacity: p.venues?.capacity || null,
            show_type: p.shows?.show_type || 'single',
            song_count: songCount,
            captured_by_name: p.captured_by_name || null,
            venue_id: p.venue_id || null,
            photo_url: p.photo_url || null,
            data_source: p.data_source || null,
            notes: p.notes || null,
            filing,
            readiness,
          }
        })
        // By the day each show happened: imported listings have no start
        // time, so ordering by started_at alone put all of them first.
        .sort(compareShowsNewestFirst)

      if (isCancelled()) return
      setListedTotal(total)
      setPerformances(clean)
      setFiltered(clean)
      setLoaded({ key, status: 'ok' })
    }
  }

  useEffect(() => {
    if (!resolved) return
    let cancelled = false
    const key = actingAsArtistId || 'own'
    loadPerformances(() => cancelled).catch(err => {
      console.error('History load failed:', err)
      if (!cancelled) setLoaded({ key, status: 'error' })
    })
    return () => { cancelled = true }
  }, [resolved, actingAsArtistId, reloadToken])

  // Nothing armed or pending carries over to another artist's workspace.
  useEffect(() => {
    setEditing(false)
    setDeletePending(null)
    setDeleteErrors({})
    setUndoBanner(null)
  }, [workspaceKey])

  function retry() { setLoaded(null); setReloadToken(t => t + 1) }

  // The switcher's counts come from this page's own show list (the same
  // definitions lib/submissions-nav-counts applies — this list already
  // excludes only rows neither count includes), so they need no second
  // fetch and stay current after a delete.
  const navCounts = ready ? countsFromRows(loadedPerformances) : null

  function handleDeleteTap(e: React.MouseEvent, id: string) {
    e.stopPropagation()
    if (deletePending === id) {
      if (deletePendingTimerRef.current) clearTimeout(deletePendingTimerRef.current)
      setDeletePending(null)
      deletePerformance(id)
    } else {
      if (deletePendingTimerRef.current) clearTimeout(deletePendingTimerRef.current)
      setDeletePending(id)
      deletePendingTimerRef.current = setTimeout(() => setDeletePending(null), 2500)
    }
  }

  async function deletePerformance(id: string) {
    const target = performances.find(p => p.id === id)
    setDeletingIds(prev => ({ ...prev, [id]: true }))
    setDeleteErrors(prev => ({ ...prev, [id]: '' }))
    try {
      const res = await fetch(`/api/performances/${id}/delete`, { method: 'POST' })
      const data = await res.json()
      if (!res.ok) {
        setDeleteErrors(prev => ({ ...prev, [id]: data.error || 'Failed to delete' }))
        setDeletingIds(prev => ({ ...prev, [id]: false }))
        return
      }
      setPerformances(prev => prev.filter(p => p.id !== id))
      setDeletingIds(prev => ({ ...prev, [id]: false }))
      if (undoBannerTimerRef.current) clearTimeout(undoBannerTimerRef.current)
      setUndoError('')
      setUndoBanner({ id, venueName: target?.venue_name || 'Show' })
      undoBannerTimerRef.current = setTimeout(() => setUndoBanner(null), 8000)
    } catch {
      setDeleteErrors(prev => ({ ...prev, [id]: 'Network error — try again' }))
      setDeletingIds(prev => ({ ...prev, [id]: false }))
    }
  }

  async function undoDelete() {
    if (!undoBanner) return
    setUndoing(true)
    setUndoError('')
    try {
      const res = await fetch(`/api/performances/${undoBanner.id}/delete/undo`, { method: 'POST' })
      const data = await res.json()
      if (!res.ok) {
        setUndoError(data.error || 'Failed to undo')
        setUndoing(false)
        return
      }
      if (undoBannerTimerRef.current) clearTimeout(undoBannerTimerRef.current)
      setUndoBanner(null)
      setUndoing(false)
      // Refresh in place: the current list stays until the new one arrives.
      setReloadToken(t => t + 1)
    } catch {
      setUndoError('Network error — try again')
      setUndoing(false)
    }
  }

  useEffect(() => {
    let result = [...performances]
    if (search.trim()) {
      const q = search.toLowerCase()
      result = result.filter(p =>
        p.venue_name?.toLowerCase().includes(q) ||
        p.artist_name?.toLowerCase().includes(q) ||
        p.city?.toLowerCase().includes(q)
      )
    }
    if (statusFilter !== 'all') {
      // Listed history has no filing status.
      result = result.filter(p => {
        if (isListed(p)) return false
        if (statusFilter === 'submitted') return p.readiness.kind === 'submitted'
        if (statusFilter === 'review')    return p.readiness.kind === 'review'
        if (statusFilter === 'details')   return p.readiness.kind === 'details'
        if (statusFilter === 'complete')  return p.readiness.kind === 'ready'
        return true
      })
    }
    // The day the show happened (the date shown on each row), not when an
    // imported listing was added.
    if (dateFrom) result = result.filter(p => showDayKey(p, p.show_timezone) >= dateFrom)
    if (dateTo)   result = result.filter(p => { const k = showDayKey(p, p.show_timezone); return k !== '' && k <= dateTo })
    setFiltered(result)
  }, [search, dateFrom, dateTo, statusFilter, performances])

  function clearFilters() { setSearch(''); setDateFrom(''); setDateTo(''); setStatusFilter('all') }

  function navigateTo(p: Performance) {
    // A listing opens its details here, never capture Review.
    if (isListed(p)) { setOpenListed(id => (id === p.id ? null : p.id)); return }
    if (p.submission_status === 'submitted') router.push(`/app/submit/${p.id}`)
    else if (p.status === 'live' || p.status === 'pending') router.push(`/app/live/${p.id}`)
    else router.push(`/app/review/${p.id}`)
  }

  const hasFilters = search || dateFrom || dateTo || statusFilter !== 'all'

  // This list's scope is unchanged: it includes imported (setlist.fm)
  // history. The dashboard's live record does not — so say how the "N
  // shows" here splits, in the same words the dashboard uses.
  const listedAll = performances.filter(isListed)
  const importedCount = listedAll.length
  const recordAll = performances.filter(p => !isListed(p))
  // "Listed history since [year]": from the listings themselves. Said to be
  // all of it only when the distinct setlist.fm listings here cover the count
  // setlist.fm reported (career_total_shows, source-reported). A row count is
  // not enough: duplicates or rows imported without an id can't prove it.
  const listedYears = listedAll.map(p => showDay(p, p.show_timezone)?.getFullYear()).filter((y): y is number => typeof y === 'number')
  const listedSince = listedYears.length ? Math.min(...listedYears) : null
  const listedIds = new Set(listedAll.map(p => listedSourceId(p.notes)).filter(Boolean))
  const listedComplete = listedTotal !== null && listedIds.size >= listedTotal
  const listedLine = listedSince === null ? null
    : listedComplete ? `Listed history since ${listedSince}.`
    : listedTotal !== null && importedCount < listedTotal ? `Listed history since ${listedSince}, from ${importedCount} of the ${listedTotal} shows listed on setlist.fm.`
    : `Listed history since ${listedSince}, from the ${importedCount} ${importedCount === 1 ? 'listing' : 'listings'} imported. setlist.fm may list more.`

  // The filters and their counts key off the same p.readiness the rows say:
  // a setlist still to review is "Needs review"; a saved show missing a
  // filing detail is "Details needed"; "Ready to submit" is the Filing
  // Queue's own rule (computeFilingStatus), never just a complete status.
  const counts = {
    all:       performances.length,
    review:    recordAll.filter(p => p.readiness.kind === 'review').length,
    details:   recordAll.filter(p => p.readiness.kind === 'details').length,
    complete:  recordAll.filter(p => p.readiness.kind === 'ready').length,
    submitted: recordAll.filter(p => p.readiness.kind === 'submitted').length,
  }

  function renderRow(perf: Performance) {
    const listed         = isListed(perf)
    const listedOpen     = listed && openListed === perf.id
    const displayStatus  = listed ? { label: 'Listed on setlist.fm', color: C.muted } : getDisplayStatus(perf)
    const dateStr        = perf.started_at || perf.created_at
    const date           = showDay(perf, perf.show_timezone) || new Date(dateStr)
    const isClaimable    = perf.filing.state === 'ready'
    const est            = isClaimable ? estimateRoyalties({
      songCount: perf.song_count || 0,
      venueCapacityBand: capacityToBand(perf.venue_capacity),
      showType: (perf.show_type as any) || 'single',
      territory: getTerritory(perf.country, perf.city),
    }) : null

    const isPendingDel = deletePending === perf.id
    const isDeleting   = !!deletingIds[perf.id]

    return (
      <div key={perf.id}>
      <div style={{ display: 'flex', alignItems: 'stretch', gap: 4 }}>
        {/* Shared row (history variant): the show leads, then
           city and songs, then status with any estimate. The
           dot is filled only for Marked Submitted (green). */}
        <div style={{ flex: 1, minWidth: 0 }}>
          <SubmissionEntryRow
            variant="history"
            onNavigate={() => navigateTo(perf)}
            disabled={isPendingDel || isDeleting}
            photoUrl={perf.photo_url}
            day={date.toLocaleDateString('en-US', { day: 'numeric' })}
            month={date.toLocaleDateString('en-US', { month: 'short' })}
            venueName={perf.venue_name}
            metaLine={isPendingDel ? 'Tap Delete again to remove this show' : listed
              ? [String(date.getFullYear()), perf.city, listedSongCount(perf.notes) > 0 ? `${listedSongCount(perf.notes)} songs listed` : null].filter(Boolean).join(' · ')
              : [perf.city, (perf.song_count || 0) > 0 ? `${perf.song_count} songs` : null].filter(Boolean).join(' · ')}
            estimate={est?.expected}
            statusLabel={displayStatus.label}
            statusTextColor={displayStatus.color}
            dotFilled={displayStatus.color === C.green}
            expanded={listed ? listedOpen : undefined}
          />
        </div>

        {/* Delete — only while editing, and never for a Viewer
            (Edit isn't offered to them). A sibling of the row,
            never nested in it. Tap once to arm, again to delete;
            the undo banner above is unchanged. */}
        {editing && canWrite && (
          <button onClick={e => handleDeleteTap(e, perf.id)} disabled={isDeleting}
            aria-label={isPendingDel ? `Confirm delete ${perf.venue_name}` : `Delete ${perf.venue_name}`}
            style={{
              flexShrink: 0, alignSelf: 'center',
              minWidth: 44, minHeight: 44,
              background: isPendingDel ? 'color-mix(in srgb, var(--sl-danger) 15%, transparent)' : 'transparent',
              border: isPendingDel ? '1px solid color-mix(in srgb, var(--sl-danger) 35%, transparent)' : 'none',
              borderRadius: 8,
              color: isPendingDel ? 'var(--sl-danger)' : C.secondary,
              cursor: isDeleting ? 'not-allowed' : 'pointer',
              padding: isPendingDel ? '0 10px' : 0,
              fontSize: isPendingDel ? 12 : 16, fontWeight: isPendingDel ? 700 : 400,
              opacity: isDeleting ? 0.4 : 1, transition: 'all 0.15s ease',
              fontFamily: 'inherit', WebkitTapHighlightColor: 'transparent', whiteSpace: 'nowrap' as const,
            }}>
            {isPendingDel ? 'Delete?' : '✕'}
          </button>
        )}
      </div>
        {listedOpen && (
          <div style={{ padding: '2px 4px 16px 56px', fontSize: 14, lineHeight: 1.5, color: C.secondary }}>
            <p style={{ margin: 0, color: C.text, fontWeight: 600 }}>{date.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}</p>
            <p style={{ margin: '2px 0 0' }}>{[perf.venue_name, perf.city, perf.country].filter(Boolean).join(', ')}</p>
            {listedSongCount(perf.notes) > 0 && <p style={{ margin: '2px 0 0' }}>{listedSongCount(perf.notes)} songs in the setlist.fm listing</p>}
            <p style={{ margin: '8px 0 0', color: C.muted }}>Listed on setlist.fm, with a date but no start time. It wasn’t captured in Setlistr, so there’s no setlist to review, and it isn’t counted, filed or used in Proof.</p>
            {listedUrl(perf.notes) && (
              <a href={listedUrl(perf.notes)!} target="_blank" rel="noopener noreferrer" aria-label={`${perf.venue_name} on setlist.fm (opens setlist.fm)`}
                style={{ display: 'inline-flex', alignItems: 'center', minHeight: 44, color: 'var(--sl-gold-text)', fontWeight: 700, textDecoration: 'none' }}>
                View the listing on setlist.fm ↗
              </a>
            )}
          </div>
        )}
        {deleteErrors[perf.id] && (
          <p style={{ fontSize: 11, color: C.red, margin: '4px 0 0 14px' }}>{deleteErrors[perf.id]}</p>
        )}
      </div>
    )
  }

  return (
    <div style={{ minHeight: 'var(--sl-page-min-height, 100svh)', background: C.bg, fontFamily: '"DM Sans", system-ui, sans-serif' }}>
      <div style={{ position: 'fixed', top: 0, left: '50%', transform: 'translateX(-50%)', width: '120vw', height: '40vh', pointerEvents: 'none', zIndex: 0, background: 'var(--sl-page-glow)' }} />

      <div className="subm-cq">
      <div className="subm-page" style={{ padding: '0 16px', position: 'relative', zIndex: 1 }}>

        {/* Submissions is a navigation tab, so no Back; the switcher carries the total.
            The record line's space is held while loading, so nothing below moves. */}
        <h1 style={{ fontSize: 28, fontWeight: 800, color: C.text, margin: 0, letterSpacing: '-0.02em', padding: '20px 0 8px' }}>
          Your Record
        </h1>
        <p style={{ fontSize: 13.5, color: C.secondary, margin: '0 0 16px', lineHeight: 1.5, minHeight: 20 }}>
          {ready
            ? <>{performances.length - importedCount} on your live record{importedCount > 0 && <> · {importedCount} listed on setlist.fm</>}</>
            : !failed && <Skeleton w={190} h={12} r={4} style={{ display: 'inline-block', verticalAlign: 'middle' }} />}
        </p>

        <SubmissionsSwitcher active="history" filingQueueCount={navCounts?.filingQueueCount} fullHistoryCount={navCounts?.fullHistoryCount} />

        {unfinished.length > 0 && (
          <section aria-label="Unfinished shows" style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 8, marginBottom: 16 }}>
            {unfinished.map(u => (
              <UnfinishedCaptureRow key={u.id} capture={u} artistName={actingAs?.artist_name || null} canCapture={canWrite}
                onOpen={() => router.push(`/app/live/${u.id}`)} />
            ))}
          </section>
        )}

        {/* ── Undo banner ── */}
        {undoBanner && (
          <div style={{ marginBottom: 16, background: 'color-mix(in srgb, var(--sl-info) 6%, transparent)', border: '1px solid color-mix(in srgb, var(--sl-info) 20%, transparent)', borderRadius: 12, padding: '12px 16px', display: 'flex', alignItems: 'center', gap: 12 }}>
            <p style={{ flex: 1, minWidth: 0, fontSize: 13, color: C.secondary, margin: 0 }}>
              {undoBanner.venueName} deleted
            </p>
            {undoError && <span style={{ fontSize: 12, color: C.red, flexShrink: 0 }}>{undoError}</span>}
            <button onClick={undoDelete} disabled={undoing}
              style={{ flexShrink: 0, background: 'none', border: 'none', color: C.blue, fontSize: 13, fontWeight: 700, cursor: undoing ? 'not-allowed' : 'pointer', fontFamily: 'inherit', opacity: undoing ? 0.6 : 1, padding: 0 }}>
              {undoing ? 'Undoing…' : 'Undo'}
            </button>
          </div>
        )}

        {/* Finding a show comes first: search, then one Filters control on phones
            (status and dates behind it, selections kept when closed); wider
            screens show the status filters inline with Dates and wrap as one
            group. Edit sits apart, at the list's top edge. */}
        {(() => {
          const STATUS = { all: 'All', review: 'Needs review', details: 'Details needed', complete: 'Ready to submit', submitted: 'Marked submitted' } as Record<string, string>
          const activeCount = (statusFilter !== 'all' ? 1 : 0) + (dateFrom || dateTo ? 1 : 0)
          const fmt = (d: string) => new Date(d + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
          const active = [
            statusFilter !== 'all' ? STATUS[statusFilter] : null,
            dateFrom || dateTo ? (dateFrom && dateTo ? `${fmt(dateFrom)} – ${fmt(dateTo)}` : dateFrom ? `From ${fmt(dateFrom)}` : `Until ${fmt(dateTo)}`) : null,
          ].filter(Boolean) as string[]
          const filtering = activeCount > 0 || !!search.trim()
          return (
            <>
              <div className={`hx-tb${showFilters ? ' open' : ''}`}>
                <div className="hx-search" style={{ position: 'relative', minWidth: 0 }}>
                  <Search size={15} aria-hidden="true" style={{ position: 'absolute', left: 14, top: '50%', transform: 'translateY(-50%)', color: C.muted, pointerEvents: 'none' }} />
                  <input type="search" value={search} onChange={e => setSearch(e.target.value)} placeholder="Search shows" aria-label="Search shows by venue, artist or city"
                    style={{ width: '100%', minHeight: 48, background: C.card, border: `1px solid ${search ? 'var(--sl-input-line-active)' : 'var(--sl-input-line)'}`, borderRadius: 12, padding: '0 14px 0 40px', color: C.text, fontSize: 16, fontFamily: 'inherit', boxSizing: 'border-box' as const }} />
                </div>
                <button className="hx-filters" onClick={() => setShowFilters(v => !v)} aria-expanded={showFilters} aria-controls="hx-filter-options hx-date-options"
                  aria-label={activeCount ? `Filters, ${activeCount} active` : 'Filters'}
                  style={{ minHeight: 48, padding: '0 14px', display: 'inline-flex', alignItems: 'center', gap: 7, borderRadius: 12, border: `1px solid ${activeCount ? 'color-mix(in srgb, var(--sl-accent) 50%, transparent)' : 'var(--sl-input-line)'}`, background: activeCount ? C.goldDim : C.card, color: activeCount ? 'var(--sl-gold-text)' : C.text, fontSize: 15, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit', whiteSpace: 'nowrap' as const }}>
                  <SlidersHorizontal size={16} aria-hidden="true" /> Filters{activeCount ? ` · ${activeCount}` : ''}
                </button>
                <div id="hx-filter-options" className="hx-status" role="group" aria-label="Show status">
                  {([
                    { key: 'all',       color: C.muted,  count: counts.all },
                    { key: 'review',    color: C.gold,   count: counts.review },
                    { key: 'details',   color: C.gold,   count: counts.details },
                    { key: 'complete',  color: C.gold,   count: counts.complete },
                    { key: 'submitted', color: C.green,  count: counts.submitted },
                  ] as const).map(tab => {
                    const on = statusFilter === tab.key
                    return (
                      <button key={tab.key} onClick={() => setStatusFilter(tab.key)} aria-pressed={on}
                        style={{ minHeight: 44, padding: '0 13px', borderRadius: 22, border: `1px solid ${on ? `color-mix(in srgb, ${tab.color} 45%, transparent)` : C.border}`, background: on ? `color-mix(in srgb, ${tab.color} 10%, transparent)` : 'transparent', color: on ? tab.color : C.secondary, fontSize: 14, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit', display: 'inline-flex', alignItems: 'center', gap: 6, whiteSpace: 'nowrap' as const }}>
                        {STATUS[tab.key]}
                        {tab.count > 0 && <span style={{ fontSize: 12.5, color: on ? tab.color : C.muted, fontVariantNumeric: 'tabular-nums' as const }}>{tab.count}</span>}
                      </button>
                    )
                  })}
                </div>
                <button className="hx-dates-btn" onClick={() => setShowFilters(v => !v)} aria-expanded={showFilters} aria-controls="hx-date-options"
                  style={{ minHeight: 44, alignItems: 'center', gap: 4, background: 'none', border: 'none', padding: '0 2px', color: dateFrom || dateTo ? 'var(--sl-gold-text)' : C.secondary, fontSize: 14, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit', whiteSpace: 'nowrap' as const }}>
                  Dates {showFilters ? <ChevronUp size={15} aria-hidden="true" /> : <ChevronDown size={15} aria-hidden="true" />}
                </button>
                <div id="hx-date-options" className="hx-dates" role="group" aria-label="Date range">
                  {[{ label: 'From', value: dateFrom, set: setDateFrom }, { label: 'To', value: dateTo, set: setDateTo }].map(({ label, value, set }) => (
                    <label key={label} style={{ flex: '1 1 140px', maxWidth: 220, display: 'flex', flexDirection: 'column' as const, gap: 5, fontSize: 13, color: C.secondary, fontWeight: 600 }}>
                      {label}
                      <input type="date" value={value} onChange={e => set(e.target.value)}
                        style={{ width: '100%', minHeight: 44, background: C.input, border: `1px solid ${value ? 'var(--sl-input-line-active)' : 'var(--sl-input-line)'}`, borderRadius: 10, padding: '0 12px', color: C.text, fontSize: 16, fontFamily: 'inherit', colorScheme: 'var(--sl-scheme)', boxSizing: 'border-box' as const }} />
                    </label>
                  ))}
                </div>
              </div>

              {/* The list's top edge: what's showing and Clear while filtering; Edit apart on the right. */}
              <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap' as const, gap: '0 10px', minHeight: 44, marginTop: 4 }}>
                <span aria-live="polite" style={{ flex: '1 1 160px', minWidth: 0, fontSize: 14, color: C.secondary }}>
                  {ready && filtering && <>{filtered.length} of {performances.length}{active.length > 0 && <> · <b style={{ color: C.text, fontWeight: 600 }}>{active.join(' · ')}</b></>}</>}
                </span>
                {filtering && (
                  <button onClick={clearFilters} style={{ minHeight: 44, background: 'none', border: 'none', padding: '0 4px', color: 'var(--sl-gold-text)', fontSize: 14, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit' }}>Clear</button>
                )}
                {canWrite && performances.length > 0 && (
                  <button onClick={() => { setEditing(v => !v); setDeletePending(null) }} aria-pressed={editing}
                    style={{ minHeight: 44, background: 'none', border: 'none', padding: '0 0 0 10px', borderLeft: filtering ? `1px solid ${C.border}` : 'none', color: editing ? 'var(--sl-gold-text)' : C.secondary, fontSize: 14, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit' }}>
                    {editing ? 'Done' : 'Edit'}
                  </button>
                )}
              </div>
            </>
          )
        })()}

        {/* List */}
        <div style={{ paddingBottom: 48 }}>
          {!ready && !failed ? (
            <div aria-busy="true">
              <span role="status" style={SR_ONLY}>{actingAs ? `Loading ${actingAs.artist_name}'s shows` : 'Loading your shows'}</span>
              <SubmissionRowsSkeleton variant="history" />
            </div>
          ) : failed ? (
            <LoadError message={actingAs ? `Couldn't load ${actingAs.artist_name}'s shows.` : "Couldn't load your shows."} onRetry={retry} />
          ) : filtered.length === 0 ? (
            <div style={{ background: CARD.background, border: `1px solid ${C.border}`, borderRadius: 16, padding: '52px 20px', textAlign: 'center', boxShadow: CARD.boxShadow }}>
              <div style={{ width: 52, height: 52, borderRadius: '50%', background: C.goldDim, border: `1px solid ${C.borderGold}`, display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 14px' }}>
                <Music2 size={20} style={{ color: C.gold }} />
              </div>
              <p style={{ fontSize: 17, fontWeight: 600, color: C.text, margin: '0 0 6px' }}>
                {hasFilters ? 'No shows match your filters' : 'Your record starts tonight.'}
              </p>
              <p style={{ fontSize: 15, color: C.muted, margin: '0 0 18px' }}>
                {hasFilters ? 'Try adjusting your search or filters' : 'Every show you capture lands here — reviewed, filed, and building your record.'}
              </p>
              {!hasFilters && (
                <button onClick={() => router.push('/app/show/new')}
                  style={{ background: C.goldDim, border: `1px solid ${C.borderGold}`, borderRadius: 10, padding: '13px 24px', color: C.gold, fontSize: 15, fontWeight: 700, cursor: 'pointer', letterSpacing: '0.06em', textTransform: 'uppercase' as const, fontFamily: 'inherit', transition: 'opacity 0.15s ease' }}
                  onMouseEnter={e => (e.currentTarget as HTMLElement).style.opacity = '0.7'}
                  onMouseLeave={e => (e.currentTarget as HTMLElement).style.opacity = '1'}>
                  Start First Show →
                </button>
              )}
            </div>
          ) : (
            <div className="subm-list">
              {filtered.filter(p => !isListed(p)).map(renderRow)}
            </div>
          )}
          {/* Listed history: setlist.fm listings, after the record, in their own
              section. Hidden while filtering by a filing status. */}
          {ready && filtered.some(isListed) && (
            <section aria-labelledby="hx-listed-h" style={{ marginTop: filtered.some(p => !isListed(p)) ? 32 : 8 }}>
              <h2 id="hx-listed-h" style={{ fontSize: 15, fontWeight: 700, color: C.text, margin: 0 }}>Listed on setlist.fm</h2>
              {listedLine && <p style={{ fontSize: 14, color: C.secondary, margin: '4px 0 0', lineHeight: 1.45 }}>{listedLine}</p>}
              <p style={{ fontSize: 13, color: C.muted, margin: '4px 0 6px', lineHeight: 1.45 }}>For reference. Not captured in Setlistr, so not counted, filed or used in Proof.</p>
              <div className="subm-list">
                {filtered.filter(isListed).map(renderRow)}
              </div>
            </section>
          )}
        </div>
      </div>
      </div>

      <SubmissionsDesktopStyles />
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500;600;700;800&family=DM+Mono:wght@400;500;700&display=swap');
        @keyframes fadeUp  { from{opacity:0;transform:translateY(10px)} to{opacity:1;transform:translateY(0)} }
        @keyframes breathe { 0%,100%{transform:scale(1);opacity:.3} 50%{transform:scale(1.2);opacity:.8} }
        * { -webkit-tap-highlight-color: transparent; box-sizing: border-box; }
        input::placeholder { color: var(--sl-text-3); }
        input:focus { border-color: var(--sl-input-line-active) !important; outline: none; }
        input[type="date"]::-webkit-calendar-picker-indicator { filter: invert(0.5); cursor: pointer; }

        /* Shared with app/app/file — one calm, readable column at every
           width, not a card grid. Grows only to a comfortable reading
           measure on larger screens, not to fill the viewport. */
        .subm-page { max-width: 480px; margin: 0 auto; }
        .subm-list { display: flex; flex-direction: column; }

        /* Hides only the visible scrollbar track/thumb on the status-tab
           row — scroll behavior and reachability of every filter are
           untouched, this is purely cosmetic. */
        .subm-filter-scroll::-webkit-scrollbar { display: none; }
        .subm-filter-scroll { scrollbar-width: none; }

        /* Phones: search + Filters; status and dates open beneath. */
        .hx-tb { display: grid; grid-template-columns: minmax(0, 1fr) auto; grid-template-areas: "search filters" "status status" "dates dates"; gap: 10px; }
        .hx-search { grid-area: search; } .hx-filters { grid-area: filters; }
        .hx-status { grid-area: status; display: none; flex-wrap: wrap; gap: 6px; }
        .hx-dates { grid-area: dates; display: none; flex-wrap: wrap; gap: 10px; }
        .hx-dates-btn { display: none; }
        .hx-tb.open .hx-status, .hx-tb.open .hx-dates { display: flex; }
        /* Wider: one toolbar — search, the status filters inline, Dates — that
           wraps as a group at narrower widths and larger text. */
        @container subm (min-width: 600px) {
          .hx-tb { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 12px; }
          .hx-search { flex: 1 1 220px; max-width: 300px; }
          .hx-filters { display: none !important; }
          .hx-status { display: flex !important; flex: 0 1 auto; }
          .hx-dates-btn { display: inline-flex !important; margin-left: auto; }
          .hx-dates { flex-basis: 100%; display: none; }
          .hx-tb.open .hx-dates { display: flex; }
        }
        /* Between those widths the group would orphan Dates on a third line:
           search and Dates share the first line, the status filters the second. */
        @container subm (min-width: 600px) and (max-width: 899px) {
          .hx-search { order: 0; flex: 1 1 220px; max-width: none; }
          .hx-dates-btn { order: 1; }
          .hx-status { order: 2; flex-basis: 100%; }
          .hx-dates { order: 3; }
        }
        @container subm (min-width: 900px) {
          .subm-page > .hx-tb { max-width: none; }
        }
      `}</style>
    </div>
  )
}
