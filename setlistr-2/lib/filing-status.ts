// Whether a show is actually ready to file — not merely "it exists." Drives
// app/app/file/page.tsx's filing queue. Reuses the same PRO field rules
// (lib/pro-rules.ts) and the same identity-completeness check
// (lib/submission-identity.ts) that app/app/submit/[id]/page.tsx's own
// "Ready to Claim" screen is built from, so the queue's state can never
// disagree with what a user actually finds when they open a show's Submit
// page. Dependency-free otherwise, matching this codebase's convention for
// narrow, testable helpers (see lib/writeCapableRoles.ts).

import { getProRule } from './pro-rules'
import { missingIdentityFields, type IdentityProfileFields } from './submission-identity'
import { isCompleteStage } from './performance-status'

export type FilingState = 'needs_review' | 'ready' | 'submitted'

// Only the show-detail inputs a PRO can require beyond what's already on
// the performance/profile record — the same fields app/app/submit/[id]/
// page.tsx collects into ClaimInputs and persists to localStorage, per
// signed-in account (lib/claim-progress.ts claimInputsKey). The queue reads
// that same key (lib/claim-inputs-storage.ts readClaimInputs) rather than
// inventing new storage.
export interface FilingClaimInputs {
  ticketPrice?: string | null
  promoter?: string | null
  attendance?: string | null
  startTime?: string | null
  city?: string | null
}

export interface FilingPerformanceFields {
  status?: string | null
  submission_status?: string | null
  started_at?: string | null
  city?: string | null
  venue_city?: string | null
  venue_capacity?: number | null
}

export type FilingProfileFields = IdentityProfileFields & { pro_affiliation?: string | null }

export interface FilingStatusResult {
  state: FilingState
  proName: string | null
  missing: string[]
}

function isBlank(value: string | null | undefined): boolean {
  return value == null || value.trim().length === 0
}

function fieldRequired(rule: ReturnType<typeof getProRule>, key: string): boolean {
  return !!rule?.fields.some(f => f.key === key && f.required)
}

export function computeFilingStatus(
  performance: FilingPerformanceFields,
  songCount: number,
  profile: FilingProfileFields | null,
  isDelegate: boolean,
  claimInputs: FilingClaimInputs = {},
): FilingStatusResult {
  const rule = getProRule(profile?.pro_affiliation)
  const proName = rule?.name || profile?.pro_affiliation || null

  if (performance.submission_status === 'submitted') {
    return { state: 'submitted', proName, missing: [] }
  }

  const missing: string[] = []

  // A show still in 'review' (or any other pre-complete status, e.g.
  // 'processing') has not had its setlist confirmed/finalized yet — it
  // must never read as ready just because a PRO/identity/field check
  // happens to already pass. This is checked independently of songCount
  // below: a show can be missing either, both, or neither.
  if (!isCompleteStage({ status: performance.status ?? null })) missing.push('setlist not yet reviewed')

  if (!rule) missing.push('No PRO selected')
  if (songCount === 0) missing.push('no songs added')

  if (rule) {
    // Identity is only ever checked against the OWNER's real profile. A
    // delegate's profile object never carries legal_name/ipi_number at all
    // (see app/app/submit/[id]/page.tsx's load()) — checking it here for a
    // delegate would always read as "missing" regardless of whether the
    // real artist account actually has them, misrepresenting the show as
    // less ready than it is. This mirrors that page's existing privacy
    // boundary exactly rather than reinventing it.
    if (!isDelegate) missing.push(...missingIdentityFields(profile))

    const hasCity = !!(performance.city || performance.venue_city || !isBlank(claimInputs.city))
    if (!hasCity && fieldRequired(rule, 'venue_city')) missing.push('city')

    if (!performance.venue_capacity && fieldRequired(rule, 'capacity')) missing.push('venue capacity')

    // start_time is auto-derived from started_at on the Submit page
    // (defaultStartTime) whenever the performance has one — only a show
    // with neither a recorded start nor a manually saved one is actually
    // missing this.
    const hasStartTime = !!(performance.started_at || !isBlank(claimInputs.startTime))
    if (!hasStartTime && fieldRequired(rule, 'start_time')) missing.push('start time')

    if (isBlank(claimInputs.ticketPrice) && fieldRequired(rule, 'ticket_price')) missing.push('ticket price')
    if (isBlank(claimInputs.promoter) && fieldRequired(rule, 'promoter')) missing.push('promoter')
    if (isBlank(claimInputs.attendance) && fieldRequired(rule, 'attendance')) missing.push('attendance')
  }

  return { state: missing.length > 0 ? 'needs_review' : 'ready', proName, missing }
}

// ── One readiness rule for every screen that states a show's status ──────
// A show's own state comes first and filing never overrides it: a show whose
// setlist was reviewed and saved stays "Saved" while filing details are
// missing, with the one next step that would prepare its claim sheet. Only a
// show whose setlist hasn't been reviewed is "Needs review". Setlistr never
// files with a PRO: "Ready to submit" and "Marked submitted" are the
// artist's own steps.
export type ReadinessKind = 'live' | 'review' | 'details' | 'ready' | 'submitted' | 'saved'
export interface ShowReadiness {
  kind: ReadinessKind
  // The status in a word or two (Home's recent shows, History's rows).
  label: string
  // The one next step as a sentence, when there is one.
  step: string | null
  // The same step, short enough for a list row.
  shortStep: string | null
  // Where the step is done: the account's PRO details, the show's claim
  // sheet, or its setlist.
  target: 'settings' | 'claim_sheet' | 'setlist' | null
}

const ACCOUNT_STEP: Record<string, { step: string; short: string }> = {
  'No PRO selected': { step: 'Choose your PRO to prepare your claim sheet', short: 'Choose your PRO' },
  'legal name': { step: 'Add your legal name to prepare your claim sheet', short: 'Add your legal name' },
  'IPI number': { step: 'Add your IPI number to prepare your claim sheet', short: 'Add your IPI number' },
}

// `filing` null: the filing details couldn't be read, so a saved show is
// only said to be saved.
export function showReadiness(
  performance: Pick<FilingPerformanceFields, 'status' | 'submission_status'>,
  filing: FilingStatusResult | null,
  isDelegate = false,
): ShowReadiness {
  const none = { step: null, shortStep: null, target: null }
  if (performance.submission_status === 'submitted') return { kind: 'submitted', label: 'Marked submitted', ...none }
  if (performance.status === 'live' || performance.status === 'pending') return { kind: 'live', label: 'Live', ...none }
  if (!isCompleteStage({ status: performance.status ?? null })) {
    return { kind: 'review', label: 'Needs review', step: 'Review the setlist', shortStep: 'Review the setlist', target: 'setlist' }
  }
  if (!filing) return { kind: 'saved', label: 'Saved', ...none }
  if (filing.state === 'ready') return { kind: 'ready', label: 'Ready to submit', step: 'Open the claim sheet', shortStep: 'Open the claim sheet', target: 'claim_sheet' }
  const first = filing.missing.find(m => m !== 'setlist not yet reviewed')
  if (!first) return { kind: 'saved', label: 'Saved', ...none }
  if (first === 'no songs added') return { kind: 'details', label: 'Saved', step: 'Add the songs you played', shortStep: 'Add the songs you played', target: 'setlist' }
  const account = ACCOUNT_STEP[first]
  if (account) {
    // A teammate can't change the artist's PRO or identity details.
    if (isDelegate) return { kind: 'details', label: 'Saved', step: 'Waiting on the artist’s PRO details', shortStep: 'Waiting on PRO details', target: null }
    return { kind: 'details', label: 'Saved', step: account.step, shortStep: account.short, target: 'settings' }
  }
  return { kind: 'details', label: 'Saved', step: `Add the ${first} on the claim sheet`, shortStep: `Add the ${first}`, target: 'claim_sheet' }
}

// Where a readiness step is done.
export function readinessHref(performanceId: string, r: ShowReadiness): string | null {
  if (r.target === 'settings') return '/app/settings#pro-section'
  if (r.target === 'claim_sheet') return `/app/submit/${performanceId}`
  if (r.target === 'setlist') return `/app/review/${performanceId}`
  return null
}

export interface FilingAction {
  href: string
  label: string
}

// Where "work on this show" should actually send someone. A show with no
// songs yet, or one that hasn't finished the review step, has nothing for
// the Submit page to show — sending someone there is a dead end. Shared so
// the Filing Queue and any other caller route identically rather than
// re-deriving this decision inline.
export function filingActionPath(performanceId: string, status: string | null | undefined, songCount: number): FilingAction {
  if (songCount === 0 || !isCompleteStage({ status: status ?? null })) {
    return { href: `/app/review/${performanceId}`, label: 'Review the setlist' }
  }
  return { href: `/app/submit/${performanceId}`, label: 'Open the claim sheet' }
}
