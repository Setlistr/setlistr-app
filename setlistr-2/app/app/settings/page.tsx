'use client'
import { useState, useEffect } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { createClient } from '@/lib/supabase/client'
import { Check, KeyRound, User, Music2, Search, Download, Radio, Users, Clock, AlertCircle, LogOut, Shield, Trash2 } from 'lucide-react'
import { ADMIN_EMAILS, NATIVE_APPEARANCE_PREVIEW_EMAILS } from '@/lib/admin-config'
import { useSessionGuard } from '@/lib/useSessionGuard'
import { isNativeApp, saveAppearancePreference, storedAppearancePreference, type AppearancePreference } from '@/lib/appearance'
import { diffFields, toWirePayload } from '@/lib/profileFormDiff'
import { hasAiSetlistConsent, setAiSetlistConsent } from '@/lib/aiConsent'

const CARD = {
  background: 'var(--sl-card-bg)',
  boxShadow: 'var(--sl-card-inset)',
}

const C = {
  bg: 'var(--sl-bg)',
  card: 'var(--sl-surface)',
  border: 'color-mix(in srgb, var(--sl-text) 7%, transparent)',
  borderGold: 'color-mix(in srgb, var(--sl-accent) 30%, transparent)',
  input: 'var(--sl-input-bg)',
  inputBorder: 'var(--sl-input-line)',
  text: 'var(--sl-text)',
  secondary: 'var(--sl-text-2)',
  muted: 'var(--sl-text-3)',
  gold: 'var(--sl-accent)',
  goldDim: 'color-mix(in srgb, var(--sl-accent) 10%, transparent)',
  green: 'var(--sl-ok)',
  greenDim: 'color-mix(in srgb, var(--sl-ok) 8%, transparent)',
  red: 'var(--sl-danger)',
  redDim: 'color-mix(in srgb, var(--sl-danger) 8%, transparent)',
}

const PRO_OPTIONS = ['SOCAN', 'ASCAP', 'BMI', 'SESAC', 'GMR', 'APRA', 'PRS', 'Other', 'None']

// The subset of `profiles` columns this page can write, in the same
// raw-string domain the form fields use (empty string, not null) so a
// loaded snapshot can be diffed against current form state with plain
// equality — see diffFields(). Wire-format conversion (empty string →
// null for the nullable text columns) happens only at the point a patch
// is actually sent, in toWirePayload().
type ProfileFieldSnapshot = {
  full_name: string
  artist_name: string
  avatar_url: string | null
  pro_affiliation: string
  ipi_number: string
  publisher_name: string
  legal_name: string
  bandsintown_artist_name: string
  career_start_year: number | ''
}

const NULLABLE_ON_EMPTY = new Set<keyof ProfileFieldSnapshot>([
  'artist_name', 'pro_affiliation', 'ipi_number', 'publisher_name', 'legal_name', 'bandsintown_artist_name',
])

type SpotifyArtist = {
  id: string
  name: string
  followers: number
  image: string | null
  genres: string[]
}

export default function SettingsPage() {
  const router = useRouter()

  // Profile
  const [fullName, setFullName]     = useState('')
  const [artistName, setArtistName] = useState('')
  const [email, setEmail]           = useState('')
  const [profileSaving, setProfileSaving] = useState(false)
  const [profileSaved, setProfileSaved]   = useState(false)
  const [profileError, setProfileError]   = useState('')
  const [avatarUrl, setAvatarUrl]           = useState<string | null>(null)
  const [avatarUploading, setAvatarUploading] = useState(false)
  const [avatarSaved, setAvatarSaved]         = useState(false)
  const [avatarError, setAvatarError]         = useState('')

  // Session-bound write contract (hotfix/session-bound-forms): the identity
  // this form was loaded under, and the exact field values it was loaded
  // with, bound once at load and never re-resolved from a fresh
  // auth.getUser() call inside a save handler. Every save is diffed
  // against loadedSnapshot and sent to a server route that re-derives the
  // actor from the request's own session and requires it to equal
  // loadedViewerId.
  const [loadedViewerId, setLoadedViewerId]   = useState<string | null>(null)
  const [loadedUpdatedAt, setLoadedUpdatedAt] = useState<string | null>(null)
  const [loadedSnapshot, setLoadedSnapshot]   = useState<ProfileFieldSnapshot | null>(null)

  // Password
  const [newPassword, setNewPassword]         = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [passwordSaving, setPasswordSaving]   = useState(false)
  const [passwordSaved, setPasswordSaved]     = useState(false)
  const [passwordError, setPasswordError]     = useState('')

  // PRO
  const [proAffiliation, setProAffiliation] = useState('')
  const [ipiNumber, setIpiNumber]           = useState('')
  const [publisherName, setPublisherName]   = useState('')
  const [legalName, setLegalName]           = useState('')
  const [proSaving, setProSaving]           = useState(false)
  const [proSaved, setProSaved]             = useState(false)
  const [proError, setProError]             = useState('')
  const [showProPrompt, setShowProPrompt]   = useState(false)

  // Bandsintown
  const [bandsintownName, setBandsintownName]       = useState('')
  const [bandsintownSaving, setBandsintownSaving]   = useState(false)
  const [bandsintownSaved, setBandsintownSaved]     = useState(false)
  const [bandsintownError, setBandsintownError]     = useState('')
  const [bandsintownTesting, setBandsintownTesting] = useState(false)
  const [bandsintownTestResult, setBandsintownTestResult] = useState<{ ok: boolean; count: number } | null>(null)

  // Spotify import
  const [spotifyQuery, setSpotifyQuery]           = useState('')
  const [spotifySearching, setSpotifySearching]   = useState(false)
  const [spotifyResults, setSpotifyResults]       = useState<SpotifyArtist[]>([])
  const [spotifyError, setSpotifyError]           = useState('')
  const [selectedArtist, setSelectedArtist]       = useState<SpotifyArtist | null>(null)
  const [importing, setImporting]                 = useState(false)
  const [importDone, setImportDone]               = useState(false)
  const [importCount, setImportCount]             = useState(0)
  const [existingImportCount, setExistingImportCount] = useState(0)

  // Career history
  const [careerStartYear, setCareerStartYear]         = useState<number | ''>('')
  const [careerStartYearSaving, setCareerStartYearSaving] = useState(false)
  const [careerStartYearSaved, setCareerStartYearSaved]   = useState(false)
  const [careerStartYearError, setCareerStartYearError]   = useState('')

  // Account deletion
  const [deleteConfirmText, setDeleteConfirmText] = useState('')
  const [deleting, setDeleting]                   = useState(false)
  const [deleteError, setDeleteError]             = useState('')
  // Set when deletion is accepted but our team finishes it (see /api/account/delete).
  const [deletionAccepted, setDeletionAccepted]   = useState('')

  // Appearance — saved on this device, Dark by default (lib/appearance.ts).
  const [appearance, setAppearance] = useState<AppearancePreference>('dark')
  const [nativeApp, setNativeApp]   = useState(false)
  useEffect(() => { setNativeApp(isNativeApp(window)); setAppearance(storedAppearancePreference()) }, [])
  function chooseAppearance(pref: AppearancePreference) {
    // In the installed app the choice also sets (Light/System) or removes
    // (Dark) the rollout grant for the signed-in account.
    saveAppearancePreference(pref, nativeApp ? loadedViewerId : undefined)
    setAppearance(pref)
  }

  // Permission to send setlist photos/PDFs to Anthropic (lib/aiConsent.ts) —
  // remembered on this device per account; withdrawing makes the app ask again.
  const [aiConsent, setAiConsent] = useState(false)
  const [aiConsentWithdrawn, setAiConsentWithdrawn] = useState(false)
  useEffect(() => { setAiConsent(hasAiSetlistConsent(loadedViewerId)) }, [loadedViewerId])
  function withdrawAiConsent() {
    if (!loadedViewerId) return
    setAiSetlistConsent(loadedViewerId, false)
    setAiConsent(false); setAiConsentWithdrawn(true)
  }

  const sessionGuard = useSessionGuard(loadedViewerId)

  // The instant the browser's session stops being loadedViewerId (a
  // different account, or signed out), clear every sensitive field this
  // form holds and drop the loaded snapshot/version — this also has the
  // side effect of disabling every save button below, since they all
  // require loadedSnapshot to be non-null. No save is possible after this
  // until the page is reloaded under the new identity.
  useEffect(() => {
    if (!sessionGuard.invalid) return
    setFullName(''); setArtistName(''); setAvatarUrl(null)
    setProAffiliation(''); setIpiNumber(''); setPublisherName(''); setLegalName('')
    setBandsintownName(''); setCareerStartYear('')
    setLoadedSnapshot(null); setLoadedUpdatedAt(null)
    // Stale per-card errors from before the identity changed would be
    // confusing sitting alongside the account-changed blocking banner —
    // clear them too, not just the field values.
    setProfileError(''); setProError(''); setBandsintownError(''); setCareerStartYearError(''); setAvatarError('')
  }, [sessionGuard.invalid])

  useEffect(() => {
    async function load() {
      const supabase = createClient()
      const { data: { user } } = await supabase.auth.getUser()
      if (!user) return
      setEmail(user.email ?? '')
      setLoadedViewerId(user.id)

      const { data: profile } = await supabase
        .from('profiles')
        .select('full_name, artist_name, avatar_url, pro_affiliation, ipi_number, publisher_name, legal_name, bandsintown_artist_name, career_start_year, career_total_shows, updated_at')
        .eq('id', user.id)
        .single()

      if (profile) {
        setFullName(profile.full_name ?? '')
        setArtistName(profile.artist_name ?? '')
        setAvatarUrl(profile.avatar_url ?? null)
        setProAffiliation(profile.pro_affiliation ?? '')
        setIpiNumber(profile.ipi_number ?? '')
        setPublisherName(profile.publisher_name ?? '')
        setLegalName(profile.legal_name ?? '')
        setBandsintownName(profile.bandsintown_artist_name ?? '')
        if (profile.career_start_year) setCareerStartYear(profile.career_start_year)
        if (profile.artist_name) setSpotifyQuery(profile.artist_name)
        if (!profile.pro_affiliation?.trim() || !profile.ipi_number?.trim()) setShowProPrompt(true)

        setLoadedUpdatedAt(profile.updated_at)
        setLoadedSnapshot({
          full_name: profile.full_name ?? '',
          artist_name: profile.artist_name ?? '',
          avatar_url: profile.avatar_url ?? null,
          pro_affiliation: profile.pro_affiliation ?? '',
          ipi_number: profile.ipi_number ?? '',
          publisher_name: profile.publisher_name ?? '',
          legal_name: profile.legal_name ?? '',
          bandsintown_artist_name: profile.bandsintown_artist_name ?? '',
          career_start_year: profile.career_start_year ?? '',
        })
      }

      const { count } = await supabase
        .from('user_songs')
        .select('id', { count: 'exact', head: true })
        .eq('user_id', user.id)
        .eq('source', 'spotify_import')
      setExistingImportCount(count || 0)
    }
    load()
  }, [])

  // Preserves previously-sent "#team-access" email links (Team moved to
  // its own page) — a URL fragment never reaches the server, so this has
  // to be a client-side redirect, not a route change.
  useEffect(() => {
    if (window.location.hash === '#team-access') router.replace('/app/team')
  }, [router])

  // Home's optional "Add your released songs" row links to #song-catalog, and
  // a show's "Choose your PRO" step to #pro-section; once the page has loaded
  // (and its sections have their height), bring that section into view.
  useEffect(() => {
    const hash = window.location.hash
    if (loadedViewerId && (hash === '#song-catalog' || hash === '#pro-section')) document.getElementById(hash.slice(1))?.scrollIntoView({ block: 'start' })
  }, [loadedViewerId])

  // Shared write path for every profile-row save on this page (Profile,
  // PRO, Bandsintown, Career, Avatar). Sends only the fields the caller
  // has already diffed as changed, bound to loadedViewerId and
  // loadedUpdatedAt. On success, folds the patch into loadedSnapshot and
  // adopts the server's returned updated_at as the new canonical
  // version — so a later save from a *different* card on this same page
  // doesn't spuriously conflict with a save this card just made.
  async function saveProfileFields(
    patch: Partial<ProfileFieldSnapshot>,
  ): Promise<{ ok: true } | { ok: false; error: string }> {
    if (!loadedViewerId) return { ok: false, error: 'Still loading — try again in a moment.' }
    try {
      const res = await fetch('/api/profile/update', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          subjectId: loadedViewerId,
          expectedUpdatedAt: loadedUpdatedAt,
          fields: toWirePayload(patch, NULLABLE_ON_EMPTY),
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        if (res.status === 409) {
          return { ok: false, error: 'This account was updated elsewhere — reload the page and try again.' }
        }
        return { ok: false, error: data.error || 'Something went wrong. Please try again.' }
      }
      setLoadedUpdatedAt(data.profile.updated_at)
      setLoadedSnapshot(prev => (prev ? { ...prev, ...patch } : prev))
      return { ok: true }
    } catch {
      return { ok: false, error: 'Something went wrong. Please try again.' }
    }
  }

  async function handleAvatarUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    if (sessionGuard.invalid) { setAvatarError('Your account changed — reload the page.'); return }
    if (!loadedViewerId || !loadedSnapshot) { setAvatarError('Still loading — try again in a moment.'); return }
    setAvatarUploading(true); setAvatarError('')
    try {
      const supabase = createClient()

      // Re-verify identity immediately before the storage write, not just
      // at function entry — sessionGuard's own SIGNED_OUT/account-changed
      // state can only update on the auth-state event Supabase actually
      // emits, so this closes the (narrow) window between that check and
      // the upload firing. Still compared against loadedViewerId, not
      // trusted blindly — a fresh getUser() result is only used to
      // confirm it still matches the bound identity, never to retarget
      // the upload to whoever is currently authenticated.
      const { data: { user: currentUser } } = await supabase.auth.getUser()
      if (!currentUser || currentUser.id !== loadedViewerId) {
        setAvatarError('Your account changed — reload the page.')
        return
      }

      const ext = file.name.split('.').pop()
      const path = `${loadedViewerId}/avatar.${ext}`
      const { error: uploadError } = await supabase.storage
        .from('avatars')
        .upload(path, file, { upsert: true })
      if (uploadError) throw uploadError
      const { data: { publicUrl } } = supabase.storage
        .from('avatars')
        .getPublicUrl(path)
      const patch = diffFields(loadedSnapshot, { avatar_url: publicUrl })
      if (Object.keys(patch).length > 0) {
        const result = await saveProfileFields(patch)
        if (!result.ok) {
          // The file is already in storage at this point, but the profile
          // row was not updated to point at it — deliberately not shown as
          // a success. See the hotfix report for this known limitation
          // (the uploaded object itself is not rolled back).
          setAvatarError(result.error)
          return
        }
      }
      setAvatarUrl(publicUrl)
      setAvatarSaved(true)
      setTimeout(() => setAvatarSaved(false), 2000)
    } catch (err) {
      setAvatarError(err instanceof Error ? err.message : 'Upload failed. Please try again.')
    } finally {
      setAvatarUploading(false)
    }
  }

  async function saveProfile() {
    if (!fullName.trim()) { setProfileError('Name is required'); return }
    if (sessionGuard.invalid) { setProfileError('Your account changed — reload the page.'); return }
    if (!loadedViewerId || !loadedSnapshot) { setProfileError('Still loading — try again in a moment.'); return }
    setProfileSaving(true); setProfileError('')
    const patch = diffFields(loadedSnapshot, {
      full_name: fullName.trim(),
      artist_name: artistName.trim(),
    })
    if (Object.keys(patch).length === 0) {
      setProfileSaving(false); setProfileSaved(true); setTimeout(() => setProfileSaved(false), 2000); return
    }
    const result = await saveProfileFields(patch)
    setProfileSaving(false)
    if (!result.ok) { setProfileError(result.error); return }
    setProfileSaved(true)
    setTimeout(() => setProfileSaved(false), 2000)
  }

  async function savePassword() {
    if (!newPassword) { setPasswordError('Enter a new password'); return }
    if (newPassword.length < 6) { setPasswordError('Password must be at least 6 characters'); return }
    if (newPassword !== confirmPassword) { setPasswordError('Passwords do not match'); return }
    setPasswordSaving(true); setPasswordError('')
    const supabase = createClient()
    const { error } = await supabase.auth.updateUser({ password: newPassword })
    setPasswordSaving(false)
    if (error) { setPasswordError(error.message); return }
    setPasswordSaved(true)
    setNewPassword(''); setConfirmPassword('')
    setTimeout(() => setPasswordSaved(false), 2000)
  }

  async function savePRO() {
    if (sessionGuard.invalid) { setProError('Your account changed — reload the page.'); return }
    if (!loadedViewerId || !loadedSnapshot) { setProError('Still loading — try again in a moment.'); return }
    setProSaving(true); setProError('')
    const patch = diffFields(loadedSnapshot, {
      pro_affiliation: proAffiliation,
      ipi_number: ipiNumber.trim(),
      publisher_name: publisherName.trim(),
      legal_name: legalName.trim(),
    })
    if (Object.keys(patch).length === 0) {
      setProSaving(false); setProSaved(true); setTimeout(() => setProSaved(false), 2000); return
    }
    const result = await saveProfileFields(patch)
    setProSaving(false)
    if (!result.ok) { setProError(result.error); return }
    setProSaved(true)
    setTimeout(() => setProSaved(false), 2000)
  }

  async function saveBandsintown() {
    if (sessionGuard.invalid) { setBandsintownError('Your account changed — reload the page.'); return }
    if (!loadedViewerId || !loadedSnapshot) { setBandsintownError('Still loading — try again in a moment.'); return }
    setBandsintownSaving(true); setBandsintownError('')
    const patch = diffFields(loadedSnapshot, { bandsintown_artist_name: bandsintownName.trim() })
    if (Object.keys(patch).length === 0) {
      setBandsintownSaving(false); setBandsintownSaved(true); setTimeout(() => setBandsintownSaved(false), 2000); return
    }
    const result = await saveProfileFields(patch)
    setBandsintownSaving(false)
    if (!result.ok) { setBandsintownError(result.error); return }
    setBandsintownSaved(true)
    setTimeout(() => setBandsintownSaved(false), 2000)
  }

  async function saveCareerStartYear() {
    if (!careerStartYear) return
    const year = Number(careerStartYear)
    if (isNaN(year) || year < 1900 || year > new Date().getFullYear()) return
    if (sessionGuard.invalid) { setCareerStartYearError('Your account changed — reload the page.'); return }
    if (!loadedViewerId || !loadedSnapshot) { setCareerStartYearError('Still loading — try again in a moment.'); return }
    setCareerStartYearSaving(true); setCareerStartYearError('')
    const patch = diffFields(loadedSnapshot, { career_start_year: year })
    if (Object.keys(patch).length === 0) {
      setCareerStartYearSaving(false); setCareerStartYearSaved(true); setTimeout(() => setCareerStartYearSaved(false), 2000); return
    }
    const result = await saveProfileFields(patch)
    setCareerStartYearSaving(false)
    if (!result.ok) { setCareerStartYearError(result.error); return }
    setCareerStartYearSaved(true)
    setTimeout(() => setCareerStartYearSaved(false), 2000)
  }

  async function testBandsintown() {
    if (!bandsintownName.trim()) return
    setBandsintownTesting(true)
    setBandsintownTestResult(null)
    try {
      const res = await fetch(`/api/bandsintown/upcoming?artist=${encodeURIComponent(bandsintownName.trim())}`)
      const data = await res.json()
      setBandsintownTestResult({ ok: true, count: data.events?.length ?? 0 })
    } catch {
      setBandsintownTestResult({ ok: false, count: 0 })
    } finally {
      setBandsintownTesting(false)
    }
  }

  async function searchSpotify() {
    if (!spotifyQuery.trim()) return
    setSpotifySearching(true); setSpotifyError(''); setSpotifyResults([]); setSelectedArtist(null); setImportDone(false)
    try {
      const res = await fetch(`/api/spotify-search?q=${encodeURIComponent(spotifyQuery.trim())}`)
      if (!res.ok) throw new Error('Search failed')
      const data = await res.json()
      if (data.error) throw new Error(data.error)
      setSpotifyResults(data.artists || [])
      if (!data.artists?.length) setSpotifyError('No artists found. Try a different name.')
    } catch (err: any) {
      setSpotifyError(err?.message || 'Search failed. Please try again.')
    } finally {
      setSpotifySearching(false)
    }
  }

  async function importFromSpotify(artist: SpotifyArtist) {
    setSelectedArtist(artist); setImporting(true); setSpotifyError('')
    try {
      const res = await fetch(`/api/spotify-import?artist_id=${artist.id}&artist_name=${encodeURIComponent(artist.name)}`, { method: 'POST' })
      if (!res.ok) throw new Error('Import failed')
      const data = await res.json()
      if (data.error) throw new Error(data.error)
      setImportCount(data.imported || 0); setImportDone(true)
      setExistingImportCount(prev => prev + (data.imported || 0))
    } catch (err: any) {
      setSpotifyError(err?.message || 'Import failed. Please try again.')
      setSelectedArtist(null)
    } finally {
      setImporting(false)
    }
  }

  async function signOut() {
    const supabase = createClient()
    await supabase.auth.signOut()
    router.push('/auth/login')
  }

  async function handleDeleteAccount() {
    if (deleteConfirmText !== 'DELETE' || deleting) return
    setDeleting(true); setDeleteError('')
    try {
      const res = await fetch('/api/account/delete', { method: 'POST' })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setDeleteError(data.error || 'Something went wrong. Please try again.')
        setDeleting(false)
        return
      }
      const supabase = createClient()
      if (res.status === 202 && data.status === 'accepted') {
        // Sign-in is already closed on the server; sign out here when they tap
        // Done, so the confirmation stays on screen until they've read it.
        setDeletionAccepted(data.message || 'Your deletion request is accepted.')
        return
      }
      await supabase.auth.signOut()
      router.push('/')
    } catch {
      setDeleteError('Something went wrong. Please try again.')
      setDeleting(false)
    }
  }

  const isAdmin = ADMIN_EMAILS.includes(email)
  // Browsers: everyone. Installed app: temporary rollout gate only.
  const showAppearance = !nativeApp || (NATIVE_APPEARANCE_PREVIEW_EMAILS.includes(email) && !!loadedViewerId && !sessionGuard.invalid)

  const inputStyle: React.CSSProperties = {
    width: '100%', boxSizing: 'border-box',
    background: C.input, border: `1px solid ${C.inputBorder}`,
    borderRadius: 10, padding: '11px 14px',
    color: C.text, fontSize: 14, fontFamily: 'inherit',
    outline: 'none', transition: 'border-color 0.15s ease',
  }

  const labelStyle: React.CSSProperties = {
    fontSize: 11, fontWeight: 700, letterSpacing: '0.1em',
    textTransform: 'uppercase', color: C.secondary,
    display: 'block', marginBottom: 6,
  }

  if (deletionAccepted) {
    return (
      <div style={{ minHeight: 'var(--sl-page-min-height, 100svh)', background: C.bg, fontFamily: '"DM Sans", system-ui, sans-serif', padding: '48px 16px' }}>
        <div role="status" style={{ maxWidth: 520, margin: '0 auto', background: CARD.background, border: `1px solid ${C.border}`, borderRadius: 16, padding: '24px 20px', boxShadow: CARD.boxShadow, display: 'flex', flexDirection: 'column', gap: 14 }}>
          <p style={{ fontSize: 18, fontWeight: 800, color: C.text, margin: 0 }}>Deletion request accepted</p>
          <p style={{ fontSize: 14, color: C.secondary, margin: 0, lineHeight: 1.6 }}>{deletionAccepted}</p>
          <button onClick={async () => { await createClient().auth.signOut(); router.push('/') }}
            style={{ width: '100%', minHeight: 44, padding: '13px', background: C.gold, border: 'none', borderRadius: 10, color: 'var(--sl-on-accent)', fontSize: 13, fontWeight: 800, cursor: 'pointer', fontFamily: 'inherit' }}>
            Done
          </button>
        </div>
      </div>
    )
  }

  return (
    <div style={{ minHeight: 'var(--sl-page-min-height, 100svh)', background: C.bg, fontFamily: '"DM Sans", system-ui, sans-serif' }}>
      <div style={{ padding: '32px 16px 8px', maxWidth: 520, margin: '0 auto' }}>
        <p style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.3em', color: `color-mix(in srgb, ${C.gold} var(--sl-faint, 60%), transparent)`, margin: '0 0 4px' }}>Account</p>
        <h1 style={{ fontSize: 28, fontWeight: 800, color: C.text, margin: 0, letterSpacing: '-0.025em' }}>Settings</h1>
        {/* Anti-confusion identity line — not an authorization check (the
            server route is the actual authority), just a visible statement
            of whose account this personal Settings page is bound to, so a
            manager viewing this while "acting as" a managed artist can't
            reasonably mistake it for editing that artist's workspace.
            Sourced from loadedSnapshot/email (the identity bound at load,
            confirmed by a successful load or save), never from in-progress
            unsaved form text — and gated on loadedSnapshot being non-null,
            so it disappears the instant the session invalidates rather
            than continuing to show a now-stale identity. */}
        {!sessionGuard.invalid && loadedSnapshot && (
          <p style={{ fontSize: 12, color: C.muted, margin: '6px 0 0' }}>
            Editing <span style={{ color: C.secondary, fontWeight: 600 }}>{loadedSnapshot.full_name || 'your account'}</span> — {email}
          </p>
        )}
      </div>

      <div style={{ padding: '16px 16px 60px', maxWidth: 520, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 16 }}>

        {sessionGuard.invalid && (
          <div style={{ background: 'color-mix(in srgb, var(--sl-danger) 10%, transparent)', border: '1px solid color-mix(in srgb, var(--sl-danger) 30%, transparent)', borderRadius: 16, padding: '16px 18px', display: 'flex', alignItems: 'center', gap: 10 }}>
            <AlertCircle size={16} style={{ color: C.red, flexShrink: 0 }} />
            <div style={{ flex: 1 }}>
              <p style={{ fontSize: 13, fontWeight: 700, color: C.red, margin: '0 0 2px' }}>
                {sessionGuard.reason === 'signed_out' ? 'You have been signed out.' : 'Your account changed in another tab.'}
              </p>
              <p style={{ fontSize: 12, color: C.secondary, margin: 0 }}>Reload this page before making any changes — nothing below can be saved until then.</p>
            </div>
            <button onClick={() => window.location.reload()}
              style={{ background: 'none', border: `1px solid ${C.red}`, borderRadius: 8, padding: '7px 14px', color: C.red, fontSize: 12, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit', flexShrink: 0 }}>
              Reload
            </button>
          </div>
        )}

        {showProPrompt && (
          <div style={{ background: 'color-mix(in srgb, var(--sl-accent) 7%, transparent)', border: '1px solid color-mix(in srgb, var(--sl-accent) 20%, transparent)', borderRadius: 16, padding: '14px 18px', display: 'flex', alignItems: 'center', gap: 10 }}>
            <AlertCircle size={14} style={{ color: C.gold, flexShrink: 0 }} />
            <p style={{ fontSize: 13, color: C.secondary, margin: 0, flex: 1, lineHeight: 1.4 }}>Your PRO info is incomplete — submissions won't pre-fill correctly.</p>
            <button onClick={() => document.getElementById('pro-section')?.scrollIntoView({ behavior: 'smooth' })}
              style={{ background: 'none', border: 'none', color: C.gold, fontSize: 13, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit', flexShrink: 0, padding: 0, transition: 'opacity 0.15s ease' }}
              onMouseEnter={e => (e.currentTarget as HTMLElement).style.opacity = '0.7'}
              onMouseLeave={e => (e.currentTarget as HTMLElement).style.opacity = '1'}>
              Fill it in →
            </button>
          </div>
        )}

        {/* ── Profile ── */}
        <div style={{ background: CARD.background, border: `1px solid ${C.border}`, borderRadius: 16, padding: '20px', display: 'flex', flexDirection: 'column', gap: 16, boxShadow: CARD.boxShadow }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <User size={15} style={{ color: C.gold }} />
            <p style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.12em', textTransform: 'uppercase', color: C.secondary, margin: 0 }}>Profile</p>
          </div>

          {/* Avatar upload */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
            <div style={{
              width: 64, height: 64, borderRadius: '50%', flexShrink: 0,
              background: 'color-mix(in srgb, var(--sl-accent) 10%, transparent)',
              border: `2px solid ${avatarUrl ? 'color-mix(in srgb, var(--sl-accent) 40%, transparent)' : 'color-mix(in srgb, var(--sl-text) 7%, transparent)'}`,
              overflow: 'hidden', display: 'flex', alignItems: 'center', justifyContent: 'center',
            }}>
              {avatarUrl ? (
                <img src={avatarUrl} alt="Profile" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
              ) : (
                <span style={{ fontSize: 22, fontWeight: 800, color: 'var(--sl-accent)' }}>
                  {(fullName || email).split(' ').map((w: string) => w[0]).join('').toUpperCase().slice(0, 2) || '?'}
                </span>
              )}
            </div>
            <div style={{ flex: 1 }}>
              <p style={{ fontSize: 13, fontWeight: 600, color: C.text, margin: '0 0 4px' }}>
                {avatarSaved ? '✓ Photo updated' : avatarUploading ? 'Uploading...' : 'Profile Photo'}
              </p>
              <p style={{ fontSize: 11, color: C.muted, margin: '0 0 10px', lineHeight: 1.4 }}>
                Appears in the app header and delegation switcher.
              </p>
              <label style={{
                display: 'inline-flex', alignItems: 'center', gap: 6,
                padding: '7px 14px', borderRadius: 8, cursor: 'pointer',
                background: 'color-mix(in srgb, var(--sl-accent) 8%, transparent)',
                border: '1px solid color-mix(in srgb, var(--sl-accent) 25%, transparent)',
                fontSize: 12, fontWeight: 700, color: 'var(--sl-accent)',
                opacity: avatarUploading ? 0.6 : 1,
              }}>
                {avatarUploading ? 'Uploading...' : avatarUrl ? 'Change photo' : 'Upload photo'}
                <input
                  type="file"
                  accept="image/*"
                  onChange={handleAvatarUpload}
                  style={{ display: 'none' }}
                  disabled={avatarUploading || sessionGuard.invalid}
                />
              </label>
              {avatarError && (
                <p style={{ fontSize: 11, color: 'var(--sl-danger)', margin: '8px 0 0', lineHeight: 1.4 }}>{avatarError}</p>
              )}
            </div>
          </div>

          <div>
            <label style={labelStyle}>Email</label>
            <input value={email} disabled style={{ ...inputStyle, opacity: 0.5, cursor: 'not-allowed' }} />
          </div>
          <div>
            <label style={labelStyle}>Your Name <span style={{ color: C.gold }}>*</span></label>
            <input value={fullName} onChange={e => setFullName(e.target.value)} placeholder="Your full name" style={inputStyle}
              onFocus={e => (e.target as HTMLInputElement).style.borderColor = 'var(--sl-input-line-active)'}
              onBlur={e => (e.target as HTMLInputElement).style.borderColor = 'var(--sl-input-line)'} />
          </div>
          <div>
            <label style={labelStyle}>Artist Name</label>
            <input value={artistName} onChange={e => setArtistName(e.target.value)} placeholder="Your artist or stage name" style={inputStyle}
              onFocus={e => (e.target as HTMLInputElement).style.borderColor = 'var(--sl-input-line-active)'}
              onBlur={e => (e.target as HTMLInputElement).style.borderColor = 'var(--sl-input-line)'} />
            <p style={{ fontSize: 11, color: C.muted, margin: '6px 0 0' }}>Appears on your setlists and PRO exports</p>
          </div>
          {profileError && (
            <div style={{ background: 'color-mix(in srgb, var(--sl-danger) 10%, transparent)', border: '1px solid color-mix(in srgb, var(--sl-danger) 20%, transparent)', borderRadius: 10, padding: '11px 14px' }}>
              <p style={{ fontSize: 13, color: 'var(--sl-danger)', margin: 0 }}>{profileError}</p>
            </div>
          )}
          <button onClick={saveProfile} disabled={profileSaving || profileSaved || sessionGuard.invalid}
            style={{ width: '100%', padding: '13px', background: profileSaved ? 'var(--sl-ok-strong)' : C.gold, border: 'none', borderRadius: 10, color: profileSaved ? '#fff' : 'var(--sl-on-accent)', fontSize: 13, fontWeight: 800, letterSpacing: '0.06em', textTransform: 'uppercase', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, fontFamily: 'inherit', opacity: profileSaving ? 0.7 : 1, transition: 'opacity 0.15s ease' }}
            onMouseEnter={e => { if (!(e.currentTarget as HTMLButtonElement).disabled) (e.currentTarget as HTMLElement).style.opacity = '0.8' }}
            onMouseLeave={e => { if (!(e.currentTarget as HTMLButtonElement).disabled) (e.currentTarget as HTMLElement).style.opacity = '1' }}>
            {profileSaved ? <><Check size={14} strokeWidth={2.5} />Saved</> : profileSaving ? 'Saving...' : 'Save Profile'}
          </button>
        </div>

        {/* ── Team (moved to its own page — see app/app/team/page.tsx) ── */}
        <Link href="/app/team" id="team-access"
          style={{ background: CARD.background, border: `1px solid ${C.border}`, borderRadius: 16, padding: '18px 20px', display: 'flex', alignItems: 'center', gap: 12, boxShadow: CARD.boxShadow, textDecoration: 'none' }}>
          <Users size={18} style={{ color: C.gold }} />
          <div style={{ flex: 1 }}>
            <p style={{ fontSize: 14, fontWeight: 700, color: C.text, margin: '0 0 2px' }}>Manage your team</p>
            <p style={{ fontSize: 12, color: C.muted, margin: 0 }}>Who has access, pending requests, and invitations</p>
          </div>
          <span style={{ color: C.gold, fontSize: 18 }}>→</span>
        </Link>

        {/* ── Bandsintown ── */}
        <div style={{ background: CARD.background, border: `1px solid ${C.border}`, borderRadius: 16, padding: '20px', display: 'flex', flexDirection: 'column', gap: 16, boxShadow: CARD.boxShadow }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Radio size={15} style={{ color: C.gold }} />
              <p style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.12em', textTransform: 'uppercase', color: C.secondary, margin: 0 }}>Upcoming Shows</p>
            </div>
            {bandsintownName && bandsintownTestResult?.ok && bandsintownTestResult.count > 0 && (
              <span style={{ fontSize: 10, fontWeight: 700, color: C.green, background: 'color-mix(in srgb, var(--sl-ok) 8%, transparent)', border: '1px solid color-mix(in srgb, var(--sl-ok) 20%, transparent)', borderRadius: 20, padding: '3px 10px' }}>
                Connected
              </span>
            )}
          </div>
          <p style={{ fontSize: 12, color: C.muted, margin: 0, lineHeight: 1.6 }}>
            Connect your artist profile to automatically see upcoming shows on your dashboard. We check Bandsintown and Ticketmaster.
          </p>
          <div>
            <label style={labelStyle}>Your Artist Name</label>
            <input value={bandsintownName} onChange={e => { setBandsintownName(e.target.value); setBandsintownTestResult(null); setBandsintownError('') }} placeholder="Your artist name" style={inputStyle}
              onFocus={e => (e.target as HTMLInputElement).style.borderColor = 'var(--sl-input-line-active)'}
              onBlur={e => (e.target as HTMLInputElement).style.borderColor = 'var(--sl-input-line)'} />
            <p style={{ fontSize: 11, color: C.muted, margin: '6px 0 0' }}>Must match exactly how your name appears on Bandsintown or Ticketmaster</p>
          </div>
          {bandsintownTestResult && (
            <div style={{ padding: '11px 14px', borderRadius: 10, background: bandsintownTestResult.ok ? 'color-mix(in srgb, var(--sl-ok) 8%, transparent)' : 'color-mix(in srgb, var(--sl-danger) 8%, transparent)', border: `1px solid ${bandsintownTestResult.ok ? 'color-mix(in srgb, var(--sl-ok) 20%, transparent)' : 'color-mix(in srgb, var(--sl-danger) 20%, transparent)'}` }}>
              <p style={{ fontSize: 13, color: bandsintownTestResult.ok ? C.green : 'var(--sl-danger)', margin: 0 }}>
                {bandsintownTestResult.ok
                  ? bandsintownTestResult.count > 0
                    ? `✓ Found ${bandsintownTestResult.count} upcoming show${bandsintownTestResult.count !== 1 ? 's' : ''}`
                    : '✓ Artist found — no upcoming shows listed yet'
                  : '✗ Artist not found — check the spelling'}
              </p>
            </div>
          )}
          {bandsintownError && (
            <div style={{ background: 'color-mix(in srgb, var(--sl-danger) 10%, transparent)', border: '1px solid color-mix(in srgb, var(--sl-danger) 20%, transparent)', borderRadius: 10, padding: '11px 14px' }}>
              <p style={{ fontSize: 13, color: 'var(--sl-danger)', margin: 0 }}>{bandsintownError}</p>
            </div>
          )}
          <div style={{ display: 'flex', gap: 8 }}>
            <button onClick={testBandsintown} disabled={!bandsintownName.trim() || bandsintownTesting}
              style={{ flex: 1, padding: '12px', background: 'transparent', border: `1px solid ${C.borderGold}`, borderRadius: 10, color: C.gold, fontSize: 13, fontWeight: 700, cursor: bandsintownName.trim() && !bandsintownTesting ? 'pointer' : 'not-allowed', fontFamily: 'inherit', opacity: !bandsintownName.trim() ? 0.4 : 1, transition: 'opacity 0.15s ease' }}
              onMouseEnter={e => { if (!(e.currentTarget as HTMLButtonElement).disabled) (e.currentTarget as HTMLElement).style.opacity = '0.7' }}
              onMouseLeave={e => { if (!(e.currentTarget as HTMLButtonElement).disabled) (e.currentTarget as HTMLElement).style.opacity = '1' }}>
              {bandsintownTesting ? 'Testing...' : 'Test Connection'}
            </button>
            <button onClick={saveBandsintown} disabled={bandsintownSaving || bandsintownSaved || sessionGuard.invalid}
              style={{ flex: 1, padding: '12px', background: bandsintownSaved ? 'var(--sl-ok-strong)' : C.gold, border: 'none', borderRadius: 10, color: bandsintownSaved ? '#fff' : 'var(--sl-on-accent)', fontSize: 13, fontWeight: 800, letterSpacing: '0.06em', textTransform: 'uppercase', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, fontFamily: 'inherit', opacity: bandsintownSaving ? 0.7 : 1, transition: 'opacity 0.15s ease' }}
              onMouseEnter={e => { if (!(e.currentTarget as HTMLButtonElement).disabled) (e.currentTarget as HTMLElement).style.opacity = '0.8' }}
              onMouseLeave={e => { if (!(e.currentTarget as HTMLButtonElement).disabled) (e.currentTarget as HTMLElement).style.opacity = '1' }}>
              {bandsintownSaved ? <><Check size={14} strokeWidth={2.5} />Saved</> : bandsintownSaving ? 'Saving...' : 'Save'}
            </button>
          </div>
        </div>

        {/* ── Career History ── */}
        <div style={{ background: CARD.background, border: `1px solid ${C.border}`, borderRadius: 16, padding: '20px', display: 'flex', flexDirection: 'column', gap: 16, boxShadow: CARD.boxShadow }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Clock size={15} style={{ color: C.gold }} />
            <p style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.12em', textTransform: 'uppercase', color: C.secondary, margin: 0 }}>Career History</p>
          </div>
          <p style={{ fontSize: 12, color: C.muted, margin: 0, lineHeight: 1.6 }}>
            We estimate your career start year from your Setlist.fm history. If it's wrong, correct it here — this affects how your career timeline is displayed.
          </p>
          <div>
            <label style={labelStyle}>Year you started performing live</label>
            <input
              type="number"
              value={careerStartYear}
              onChange={e => { setCareerStartYear(e.target.value === '' ? '' : Number(e.target.value)); setCareerStartYearError('') }}
              placeholder={`e.g. ${new Date().getFullYear() - 5}`}
              min="1900"
              max={new Date().getFullYear()}
              style={{ ...inputStyle, fontFamily: '"DM Mono", monospace', letterSpacing: '0.05em' }}
              onFocus={e => (e.target as HTMLInputElement).style.borderColor = 'var(--sl-input-line-active)'}
              onBlur={e => (e.target as HTMLInputElement).style.borderColor = 'var(--sl-input-line)'}
            />
            <p style={{ fontSize: 11, color: C.muted, margin: '6px 0 0' }}>
              Your entry overrides our estimate. This is shown as "X years performing" on your career record.
            </p>
          </div>
          {careerStartYearError && (
            <div style={{ background: 'color-mix(in srgb, var(--sl-danger) 10%, transparent)', border: '1px solid color-mix(in srgb, var(--sl-danger) 20%, transparent)', borderRadius: 10, padding: '11px 14px' }}>
              <p style={{ fontSize: 13, color: 'var(--sl-danger)', margin: 0 }}>{careerStartYearError}</p>
            </div>
          )}
          <button onClick={saveCareerStartYear} disabled={careerStartYearSaving || careerStartYearSaved || !careerStartYear || sessionGuard.invalid}
            style={{ width: '100%', padding: '13px', background: careerStartYearSaved ? 'var(--sl-ok-strong)' : C.gold, border: 'none', borderRadius: 10, color: careerStartYearSaved ? '#fff' : 'var(--sl-on-accent)', fontSize: 13, fontWeight: 800, letterSpacing: '0.06em', textTransform: 'uppercase', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, fontFamily: 'inherit', opacity: careerStartYearSaving || !careerStartYear ? 0.7 : 1, transition: 'opacity 0.15s ease' }}
            onMouseEnter={e => { if (!(e.currentTarget as HTMLButtonElement).disabled) (e.currentTarget as HTMLElement).style.opacity = '0.8' }}
            onMouseLeave={e => { if (!(e.currentTarget as HTMLButtonElement).disabled) (e.currentTarget as HTMLElement).style.opacity = '1' }}>
            {careerStartYearSaved ? <><Check size={14} strokeWidth={2.5} />Saved</> : careerStartYearSaving ? 'Saving...' : 'Update Career Start'}
          </button>
        </div>

        {/* ── PRO Information ── */}
        <div id="pro-section" style={{ scrollMarginTop: 16, background: CARD.background, border: `1px solid ${C.border}`, borderRadius: 16, padding: '20px', display: 'flex', flexDirection: 'column', gap: 16, boxShadow: CARD.boxShadow }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Music2 size={15} style={{ color: C.gold }} />
              <p style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.12em', textTransform: 'uppercase', color: C.secondary, margin: 0 }}>PRO Information</p>
            </div>
            {proAffiliation && (
              <span style={{ fontSize: 10, fontWeight: 700, color: C.gold, background: C.goldDim, border: `1px solid ${C.borderGold}`, borderRadius: 20, padding: '3px 10px', letterSpacing: '0.08em' }}>
                {proAffiliation}
              </span>
            )}
          </div>
          <p style={{ fontSize: 12, color: C.muted, margin: 0, lineHeight: 1.5 }}>
            This information pre-fills your PRO submission reports. It is never shared or submitted automatically.
          </p>
          <div>
            <label style={labelStyle}>PRO Affiliation</label>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {PRO_OPTIONS.map(pro => (
                <button key={pro} onClick={() => setProAffiliation(pro === proAffiliation ? '' : pro)}
                  style={{ padding: '7px 14px', borderRadius: 8, border: `1px solid ${proAffiliation === pro ? C.borderGold : C.border}`, background: proAffiliation === pro ? C.goldDim : 'transparent', color: proAffiliation === pro ? C.gold : C.secondary, fontSize: 12, fontWeight: 600, cursor: 'pointer', transition: 'all 0.15s ease', fontFamily: 'inherit' }}
                  onMouseEnter={e => (e.currentTarget as HTMLElement).style.opacity = '0.7'}
                  onMouseLeave={e => (e.currentTarget as HTMLElement).style.opacity = '1'}>
                  {pro}
                </button>
              ))}
            </div>
          </div>
          <div>
            <label style={labelStyle}>Legal Name</label>
            <input value={legalName} onChange={e => setLegalName(e.target.value)} placeholder="Name as registered with your PRO" style={inputStyle}
              onFocus={e => (e.target as HTMLInputElement).style.borderColor = 'var(--sl-input-line-active)'}
              onBlur={e => (e.target as HTMLInputElement).style.borderColor = 'var(--sl-input-line)'} />
          </div>
          <div>
            <label style={labelStyle}>IPI / CAE Number</label>
            <input value={ipiNumber} onChange={e => setIpiNumber(e.target.value)} placeholder="e.g. 00000000000" style={{ ...inputStyle, fontFamily: '"DM Mono", monospace', letterSpacing: '0.05em' }}
              onFocus={e => (e.target as HTMLInputElement).style.borderColor = 'var(--sl-input-line-active)'}
              onBlur={e => (e.target as HTMLInputElement).style.borderColor = 'var(--sl-input-line)'} />
            <p style={{ fontSize: 11, color: C.muted, margin: '6px 0 0' }}>Your unique identifier as a songwriter/composer</p>
          </div>
          <div>
            <label style={labelStyle}>Publisher Name (optional)</label>
            <input value={publisherName} onChange={e => setPublisherName(e.target.value)} placeholder="e.g. Sony Music Publishing" style={inputStyle}
              onFocus={e => (e.target as HTMLInputElement).style.borderColor = 'var(--sl-input-line-active)'}
              onBlur={e => (e.target as HTMLInputElement).style.borderColor = 'var(--sl-input-line)'} />
          </div>
          {proError && (
            <div style={{ background: 'color-mix(in srgb, var(--sl-danger) 10%, transparent)', border: '1px solid color-mix(in srgb, var(--sl-danger) 20%, transparent)', borderRadius: 10, padding: '11px 14px' }}>
              <p style={{ fontSize: 13, color: 'var(--sl-danger)', margin: 0 }}>{proError}</p>
            </div>
          )}
          <button onClick={savePRO} disabled={proSaving || proSaved || sessionGuard.invalid}
            style={{ width: '100%', padding: '13px', background: proSaved ? 'var(--sl-ok-strong)' : C.gold, border: 'none', borderRadius: 10, color: proSaved ? '#fff' : 'var(--sl-on-accent)', fontSize: 13, fontWeight: 800, letterSpacing: '0.06em', textTransform: 'uppercase', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, fontFamily: 'inherit', opacity: proSaving ? 0.7 : 1, transition: 'opacity 0.15s ease' }}
            onMouseEnter={e => { if (!(e.currentTarget as HTMLButtonElement).disabled) (e.currentTarget as HTMLElement).style.opacity = '0.8' }}
            onMouseLeave={e => { if (!(e.currentTarget as HTMLButtonElement).disabled) (e.currentTarget as HTMLElement).style.opacity = '1' }}>
            {proSaved ? <><Check size={14} strokeWidth={2.5} />Saved</> : proSaving ? 'Saving...' : 'Save PRO Info'}
          </button>
        </div>

        {/* ── Song Catalog — Spotify Import ── */}
        <div id="song-catalog" style={{ scrollMarginTop: 16, background: CARD.background, border: `1px solid ${C.border}`, borderRadius: 16, padding: '20px', display: 'flex', flexDirection: 'column', gap: 16, boxShadow: CARD.boxShadow }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <svg width="15" height="15" viewBox="0 0 24 24" fill={C.gold}>
                <path d="M12 0C5.4 0 0 5.4 0 12s5.4 12 12 12 12-5.4 12-12S18.66 0 12 0zm5.521 17.34c-.24.359-.66.48-1.021.24-2.82-1.74-6.36-2.101-10.561-1.141-.418.122-.779-.179-.899-.539-.12-.421.18-.78.54-.9 4.56-1.021 8.52-.6 11.64 1.32.42.18.479.659.301 1.02zm1.44-3.3c-.301.42-.841.6-1.262.3-3.239-1.98-8.159-2.58-11.939-1.38-.479.12-1.02-.12-1.14-.6-.12-.48.12-1.021.6-1.141C9.6 9.9 15 10.561 18.72 12.84c.361.181.54.78.241 1.2zm.12-3.36C15.24 8.4 8.82 8.16 5.16 9.301c-.6.179-1.2-.181-1.38-.721-.18-.601.18-1.2.72-1.381 4.26-1.26 11.28-1.02 15.721 1.621.539.3.719 1.02.419 1.56-.299.421-1.02.599-1.559.3z"/>
              </svg>
              <p style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.12em', textTransform: 'uppercase', color: C.secondary, margin: 0 }}>Song Catalog</p>
            </div>
            {existingImportCount > 0 && (
              <span style={{ fontSize: 10, fontWeight: 700, color: C.green, background: 'color-mix(in srgb, var(--sl-ok) 8%, transparent)', border: '1px solid color-mix(in srgb, var(--sl-ok) 20%, transparent)', borderRadius: 20, padding: '3px 10px' }}>
                {existingImportCount} imported
              </span>
            )}
          </div>
          <p style={{ fontSize: 12, color: C.muted, margin: 0, lineHeight: 1.6 }}>
            Import your top tracks from Spotify to get a head start. These songs will appear in your quick-add list during shows.
            {existingImportCount > 0 ? ' Real show data always ranks above imported songs.' : ''}
          </p>
          {importDone ? (
            <div style={{ background: 'color-mix(in srgb, var(--sl-ok) 8%, transparent)', border: '1px solid color-mix(in srgb, var(--sl-ok) 20%, transparent)', borderRadius: 12, padding: '16px', display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Check size={16} strokeWidth={2.5} style={{ color: C.green }} />
                <p style={{ fontSize: 14, fontWeight: 700, color: C.green, margin: 0 }}>{importCount} songs imported</p>
              </div>
              <p style={{ fontSize: 12, color: C.muted, margin: 0 }}>From {selectedArtist?.name}. These will appear in your quick-add list.</p>
              <button onClick={() => { setImportDone(false); setSelectedArtist(null); setSpotifyResults([]) }}
                style={{ background: 'transparent', border: 'none', color: C.muted, fontSize: 12, cursor: 'pointer', fontFamily: 'inherit', padding: 0, textAlign: 'left', textDecoration: 'underline' }}>
                Import from a different artist
              </button>
            </div>
          ) : (
            <>
              <div style={{ display: 'flex', gap: 8 }}>
                <input value={spotifyQuery} onChange={e => setSpotifyQuery(e.target.value)} onKeyDown={e => e.key === 'Enter' && searchSpotify()} placeholder="Search your artist name on Spotify..." style={{ ...inputStyle, flex: 1 }}
                  onFocus={e => (e.target as HTMLInputElement).style.borderColor = 'var(--sl-input-line-active)'}
                  onBlur={e => (e.target as HTMLInputElement).style.borderColor = 'var(--sl-input-line)'} />
                <button onClick={searchSpotify} disabled={spotifySearching || !spotifyQuery.trim()}
                  style={{ padding: '11px 16px', background: C.gold, border: 'none', borderRadius: 10, color: 'var(--sl-on-accent)', cursor: spotifySearching ? 'wait' : 'pointer', display: 'flex', alignItems: 'center', gap: 6, fontFamily: 'inherit', fontWeight: 700, fontSize: 13, flexShrink: 0, opacity: spotifySearching ? 0.7 : 1 }}>
                  <Search size={14} />{spotifySearching ? '...' : 'Search'}
                </button>
              </div>
              {spotifyError && <p style={{ fontSize: 12, color: 'var(--sl-danger)', margin: 0 }}>{spotifyError}</p>}
              {spotifyResults.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <p style={{ fontSize: 10, fontWeight: 700, letterSpacing: '0.12em', textTransform: 'uppercase', color: C.muted, margin: 0 }}>Select your profile</p>
                  {spotifyResults.map(artist => (
                    <button key={artist.id} onClick={() => importFromSpotify(artist)} disabled={importing}
                      style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '12px 14px', background: selectedArtist?.id === artist.id ? C.goldDim : 'color-mix(in srgb, var(--sl-text) 2%, transparent)', border: `1px solid ${selectedArtist?.id === artist.id ? C.borderGold : C.border}`, borderRadius: 12, cursor: importing ? 'wait' : 'pointer', textAlign: 'left', fontFamily: 'inherit', width: '100%', transition: 'all 0.15s ease' }}
                      onMouseEnter={e => { if (!(e.currentTarget as HTMLButtonElement).disabled) (e.currentTarget as HTMLElement).style.opacity = '0.8' }}
                      onMouseLeave={e => { if (!(e.currentTarget as HTMLButtonElement).disabled) (e.currentTarget as HTMLElement).style.opacity = '1' }}>
                      {artist.image
                        ? <img src={artist.image} alt={artist.name} style={{ width: 44, height: 44, borderRadius: '50%', objectFit: 'cover', flexShrink: 0 }} />
                        : <div style={{ width: 44, height: 44, borderRadius: '50%', background: 'color-mix(in srgb, var(--sl-text) 5%, transparent)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}><Music2 size={18} style={{ color: C.muted }} /></div>}
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <p style={{ fontSize: 14, fontWeight: 700, color: C.text, margin: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{artist.name}</p>
                        <p style={{ fontSize: 11, color: C.muted, margin: '2px 0 0' }}>{artist.followers.toLocaleString()} followers{artist.genres.length > 0 && ` · ${artist.genres.slice(0, 2).join(', ')}`}</p>
                      </div>
                      {importing && selectedArtist?.id === artist.id
                        ? <div style={{ width: 16, height: 16, borderRadius: '50%', border: `1.5px solid color-mix(in srgb, ${C.gold} 25%, transparent)`, borderTopColor: C.gold, animation: 'spin 0.8s linear infinite', flexShrink: 0 }} />
                        : <Download size={14} style={{ color: C.muted, flexShrink: 0 }} />}
                    </button>
                  ))}
                </div>
              )}
            </>
          )}
        </div>

        {/* ── Password ── */}
        <div style={{ background: CARD.background, border: `1px solid ${C.border}`, borderRadius: 16, padding: '20px', display: 'flex', flexDirection: 'column', gap: 16, boxShadow: CARD.boxShadow }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <KeyRound size={15} style={{ color: C.gold }} />
            <p style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.12em', textTransform: 'uppercase', color: C.secondary, margin: 0 }}>Change Password</p>
          </div>
          <div>
            <label style={labelStyle}>New Password</label>
            <input type="password" value={newPassword} onChange={e => setNewPassword(e.target.value)} placeholder="Min 6 characters" style={inputStyle}
              onFocus={e => (e.target as HTMLInputElement).style.borderColor = 'var(--sl-input-line-active)'}
              onBlur={e => (e.target as HTMLInputElement).style.borderColor = 'var(--sl-input-line)'} />
          </div>
          <div>
            <label style={labelStyle}>Confirm New Password</label>
            <input type="password" value={confirmPassword} onChange={e => setConfirmPassword(e.target.value)} onKeyDown={e => e.key === 'Enter' && savePassword()} placeholder="Repeat new password" style={inputStyle}
              onFocus={e => (e.target as HTMLInputElement).style.borderColor = 'var(--sl-input-line-active)'}
              onBlur={e => (e.target as HTMLInputElement).style.borderColor = 'var(--sl-input-line)'} />
          </div>
          {passwordError && (
            <div style={{ background: 'color-mix(in srgb, var(--sl-danger) 10%, transparent)', border: '1px solid color-mix(in srgb, var(--sl-danger) 20%, transparent)', borderRadius: 10, padding: '11px 14px' }}>
              <p style={{ fontSize: 13, color: 'var(--sl-danger)', margin: 0 }}>{passwordError}</p>
            </div>
          )}
          <button onClick={savePassword} disabled={passwordSaving || passwordSaved}
            style={{ width: '100%', padding: '13px', background: passwordSaved ? 'var(--sl-ok-strong)' : C.gold, border: 'none', borderRadius: 10, color: passwordSaved ? '#fff' : 'var(--sl-on-accent)', fontSize: 13, fontWeight: 800, letterSpacing: '0.06em', textTransform: 'uppercase', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, fontFamily: 'inherit', opacity: passwordSaving ? 0.7 : 1 }}>
            {passwordSaved ? <><Check size={14} strokeWidth={2.5} />Updated</> : passwordSaving ? 'Updating...' : 'Update Password'}
          </button>
        </div>

        {/* ── Setlist photos: AI reading permission ── */}
        <div style={{ background: CARD.background, border: `1px solid ${C.border}`, borderRadius: 16, padding: '20px', display: 'flex', flexDirection: 'column', gap: 12, boxShadow: CARD.boxShadow }}>
          <p style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.12em', textTransform: 'uppercase', color: C.secondary, margin: 0 }}>Setlist photos</p>
          <p style={{ fontSize: 12, color: C.muted, margin: 0, lineHeight: 1.6 }}>
            When you add a setlist photo or PDF, Setlistr sends the file to Anthropic, which reads the song titles with the Claude AI model. This only happens with your permission. Typed setlists are never sent.
          </p>
          <p style={{ fontSize: 13, color: aiConsent ? C.text : C.secondary, margin: 0, fontWeight: 600 }}>
            {aiConsent ? 'Allowed on this device' : aiConsentWithdrawn ? 'Withdrawn. You’ll be asked again before any file is sent.' : 'Not allowed on this device. You’ll be asked first.'}
          </p>
          {aiConsent && (
            <button onClick={withdrawAiConsent} disabled={sessionGuard.invalid}
              style={{ width: '100%', minHeight: 44, padding: '12px', background: 'transparent', border: `1px solid ${C.border}`, borderRadius: 10, color: C.secondary, fontSize: 13, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' }}>
              Withdraw permission
            </button>
          )}
        </div>

        {/* ── Appearance ── */}
        {showAppearance && (
          <div style={{ background: CARD.background, border: `1px solid ${C.border}`, borderRadius: 16, padding: '20px', display: 'flex', flexDirection: 'column', gap: 12, boxShadow: CARD.boxShadow }}>
            <p style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.12em', textTransform: 'uppercase', color: C.secondary, margin: 0 }}>Appearance</p>
            <div role="radiogroup" aria-label="Appearance" style={{ display: 'flex', gap: 6 }}>
              {([['dark', 'Dark'], ['light', 'Light'], ['system', 'System']] as const).map(([value, label]) => (
                <button key={value} type="button" role="radio" aria-checked={appearance === value} onClick={() => chooseAppearance(value)}
                  style={{ flex: 1, minHeight: 44, borderRadius: 10, border: `1px solid ${appearance === value ? 'var(--sl-input-line-active)' : C.border}`, background: appearance === value ? C.goldDim : 'transparent', color: appearance === value ? C.gold : C.secondary, fontSize: 14, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit' }}>
                  {label}
                </button>
              ))}
            </div>
            <p style={{ fontSize: 12, color: C.muted, margin: 0, lineHeight: 1.5 }}>
              {appearance === 'system' ? 'Follows your device’s light or dark setting.' : 'Saved on this device.'} Sign-in and public pages stay dark.
            </p>
          </div>
        )}

        {/* ── Account ── */}
        <div style={{ background: CARD.background, border: `1px solid ${C.border}`, borderRadius: 16, padding: '20px', display: 'flex', flexDirection: 'column', gap: 10, boxShadow: CARD.boxShadow }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 2 }}>
            <User size={15} style={{ color: C.gold }} />
            <p style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.12em', textTransform: 'uppercase', color: C.secondary, margin: 0 }}>Account</p>
          </div>
          <p style={{ fontSize: 13, color: C.muted, margin: 0 }}>{email}</p>

          {isAdmin && (
            <Link href="/app/admin"
              style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '12px 14px', background: 'color-mix(in srgb, var(--sl-accent) 7%, transparent)', border: '1px solid color-mix(in srgb, var(--sl-accent) 20%, transparent)', borderRadius: 10, color: C.gold, textDecoration: 'none', fontSize: 14, fontWeight: 600, transition: 'opacity 0.15s ease' }}
              onMouseEnter={(e: any) => (e.currentTarget as HTMLElement).style.opacity = '0.7'}
              onMouseLeave={(e: any) => (e.currentTarget as HTMLElement).style.opacity = '1'}>
              <Shield size={15} style={{ color: C.gold }} />
              Admin Dashboard →
              <span style={{ marginLeft: 'auto', fontSize: 10, fontWeight: 700, letterSpacing: '0.08em', textTransform: 'uppercase', color: C.gold, background: 'color-mix(in srgb, var(--sl-accent) 12%, transparent)', padding: '2px 7px', borderRadius: 4 }}>Internal</span>
            </Link>
          )}

          <button onClick={signOut}
            style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '12px 14px', background: 'color-mix(in srgb, var(--sl-danger) 6%, transparent)', border: '1px solid color-mix(in srgb, var(--sl-danger) 15%, transparent)', borderRadius: 10, color: C.red, cursor: 'pointer', fontFamily: 'inherit', width: '100%', textAlign: 'left', fontSize: 14, fontWeight: 600, transition: 'opacity 0.15s ease' }}
            onMouseEnter={e => (e.currentTarget as HTMLElement).style.opacity = '0.7'}
            onMouseLeave={e => (e.currentTarget as HTMLElement).style.opacity = '1'}>
            <LogOut size={15} style={{ color: C.red }} />
            Sign out
          </button>
        </div>

        {/* ── Danger Zone ── */}
        <div style={{ background: CARD.background, border: '1px solid color-mix(in srgb, var(--sl-danger) 20%, transparent)', borderRadius: 16, padding: '20px', display: 'flex', flexDirection: 'column', gap: 14, boxShadow: CARD.boxShadow }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Trash2 size={15} style={{ color: C.red }} />
            <p style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.12em', textTransform: 'uppercase', color: C.red, margin: 0 }}>Delete Account</p>
          </div>
          <p style={{ fontSize: 12, color: C.muted, margin: 0, lineHeight: 1.6 }}>
            This will permanently delete your account. This cannot be undone. Your profile, artist details, performances, setlists, capture history, and uploaded files will all be permanently deleted.
          </p>
          <div>
            <label style={labelStyle}>Type DELETE to confirm</label>
            <input
              value={deleteConfirmText}
              onChange={e => { setDeleteConfirmText(e.target.value); setDeleteError('') }}
              placeholder="DELETE"
              style={{ ...inputStyle, fontFamily: '"DM Mono", monospace', letterSpacing: '0.05em', borderColor: 'color-mix(in srgb, var(--sl-danger) 80%, transparent)' }}
              onFocus={e => (e.target as HTMLInputElement).style.borderColor = 'var(--sl-danger)'}
              onBlur={e => (e.target as HTMLInputElement).style.borderColor = 'color-mix(in srgb, var(--sl-danger) 80%, transparent)'}
            />
          </div>
          {deleteError && (
            <div style={{ background: 'color-mix(in srgb, var(--sl-danger) 10%, transparent)', border: '1px solid color-mix(in srgb, var(--sl-danger) 20%, transparent)', borderRadius: 10, padding: '11px 14px' }}>
              <p style={{ fontSize: 13, color: 'var(--sl-danger)', margin: 0 }}>{deleteError}</p>
            </div>
          )}
          <button onClick={handleDeleteAccount} disabled={deleteConfirmText !== 'DELETE' || deleting}
            style={{
              width: '100%', padding: '13px',
              background: deleteConfirmText === 'DELETE' ? 'color-mix(in srgb, var(--sl-danger) 15%, transparent)' : 'color-mix(in srgb, var(--sl-text) 3%, transparent)',
              border: `1px solid ${deleteConfirmText === 'DELETE' ? 'color-mix(in srgb, var(--sl-danger) 40%, transparent)' : C.border}`,
              borderRadius: 10,
              color: deleteConfirmText === 'DELETE' ? C.red : C.muted,
              fontSize: 13, fontWeight: 800, letterSpacing: '0.06em', textTransform: 'uppercase',
              cursor: deleteConfirmText === 'DELETE' && !deleting ? 'pointer' : 'not-allowed',
              display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6,
              fontFamily: 'inherit', opacity: deleting ? 0.7 : 1, transition: 'opacity 0.15s ease',
            }}
            onMouseEnter={e => { if (!(e.currentTarget as HTMLButtonElement).disabled) (e.currentTarget as HTMLElement).style.opacity = '0.8' }}
            onMouseLeave={e => { if (!(e.currentTarget as HTMLButtonElement).disabled) (e.currentTarget as HTMLElement).style.opacity = '1' }}>
            {deleting ? 'Deleting Account...' : 'Permanently Delete Account'}
          </button>
        </div>

      </div>

      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500;600;700;800&family=DM+Mono:wght@400;500;700&display=swap');
        @keyframes spin { to { transform: rotate(360deg); } }
        * { -webkit-tap-highlight-color: transparent; box-sizing: border-box; }
        input::placeholder { color: var(--sl-text-3); }
      `}</style>
    </div>
  )
}
