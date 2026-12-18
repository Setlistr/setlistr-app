# Performance reporting: identity and reporting decisions

*Status: proposed, for review (2026-12-17). Decisions only: nothing here is implemented, and no schema, route or screen changes with this document.*

## Context
Setlistr captures and confirms what was played. Reporting those performances to collecting societies also needs to know **which compositions** were performed, **who says so**, and **what happened** after a report left Setlistr. Today:
- A performed song is a `performance_songs` row: a title, an artist, and free-text `composer`, `publisher` and `isrc`. There is no record of where those credits came from.
- The catalogue (`user_songs`) is linked to performed rows by title only. Migration 0029 proposes an explicit link and is held.
- `recordings`, `works`, `recording_works` (0007) and `work_external_ids` (0008) exist as migrations. No application code reads or writes them.
- The SOCAN, ASCAP and BMI CSVs (`lib/setlist-csv.ts`) are Setlistr's own spreadsheet layouts. Nothing establishes that any society accepts them, or that they relate to CISAC formats.
- `performances.submission_status` is a flag the artist or their team sets themselves. Nothing records acceptance or payment.

Official live-performance reporting specifications, eligibility, authentication, sandbox access and commercial terms are not available. Audiovisual cue-sheet formats (such as AVR+) are not a substitute for them.

## Decisions
Every decision below is **proposed**. None is implemented as a whole; where current code already follows part of one, that is noted.

### D1. Four separate identities (proposed; the tables exist, nothing links them)
| Identity | Meaning | Current home |
|---|---|---|
| Performed entry | Something played at one show, as confirmed by the artist or their team | `performance_songs` row |
| Catalogue entry | A song in the artist's own list | `user_songs` (link proposed in 0029, held) |
| Recording | A specific recorded version; ISRC is its identifier | `recordings` (0007, unused) |
| Composition | The musical work; ISWC and society work numbers identify it | `works`, `work_external_ids` (0007/0008, unused) |

ISRC never identifies a composition. A title match never establishes any identity. A catalogue entry is not a composition: two catalogue entries may share a title, and one composition may appear under different titles.

### D2. A performed entry can resolve to compositions without a recording (proposed)
Live versions, unreleased originals, covers performed without reference to a recording, and manual entries may have no recording at all. Resolution from a performed entry to a composition is its own relationship, not a by-product of recognition. When a recording is known, it is supporting evidence for that relationship, not a prerequisite.

### D3. Relationships are many-to-many, and unresolved or ambiguous is a valid state (proposed)
- A recording may embody several compositions (medleys, mashups, interpolations), and a composition has many recordings.
- A performed entry may contain several compositions (a medley) or only part of one.
- "Unresolved" (no candidate) and "ambiguous" (several candidates, none chosen) are kept as states. Nothing is forced to a single answer to make a report complete.
- Before 0007 is used, its unique indexes need reviewing: they allow at most one confirmed composition per recording per scope, which assumes one work per recording.

### D4. One reporting input model; pure layout adapters (proposed; today's CSV serializer is already a pure function)
- One server-side function assembles a report input for a show: the show facts, then its ordered performed entries, each with its identities, credits and their sources.
- Each output layout is a pure function of that input. Adapters do not query, infer, fill gaps from other shows, or depend on the device's locale.
- An adapter for a society or CISAC format is written only from an authoritative specification. Until then, the existing CSVs are described as Setlistr's own layouts.

### D5. Export, self-reported submission, external acknowledgment and payment are separate facts (proposed; the first two exist and are already separate)
| Fact | Who establishes it | Current record |
|---|---|---|
| Exported | Setlistr produced a file or sheet | `product_events` (`export_generated`) |
| Self-reported submission | The artist or their team says they filed | `submission_status`, `submitted_at` |
| External acknowledgment | The society, through its own data | None |
| Payment | The society's statement or distribution data | None |

None is inferred from another, and they are not merged into one status field. Acknowledgments and payments, when they exist, are separate records tied to the show, the society and, where known, the composition.

### D6. Source, confirmation scope and revisions are preserved (proposed; 0007's `recording_works` models it, unused)
- Every credit and identity link records its **source** (capture, recognition, lookup, catalogue, typed by a person), its **confirmation** (candidate or confirmed), **who** it is trusted for (one artist's catalogue or everyone), **who acted** and **when**. `recording_works` in 0007 already models source, confidence and scope.
- A correction adds a new revision; it does not overwrite and lose the earlier value.
- Values whose source was never recorded stay "source unknown". They are never relabelled as confirmed.
- A lookup result is a suggestion until a person accepts it. A performer credit is not a writer credit, and a record label is not a publisher.

### D7. Reuse current infrastructure (proposed, and current practice)
Supabase tables with row-level security, service-role server routes for trusted writes, pure `lib/` functions with script tests, and `product_events` for exports. No new services, and no general rights engine without a concrete need.

## Consequences
- Composition work can start with links and provenance, without waiting for society specifications.
- Reports can say what is unknown, rather than filling gaps.
- Some current behaviour conflicts with D4 and D6. It should be corrected separately and in small steps:
  - credit lookups that store performer names as writers and labels as publishers;
  - songs read back with credits copied from other shows by title;
  - a CSV whose date depends on the device's locale.

## Not decided here
- The exact tables and columns, including how performed entry → composition links and revisions are stored, and whether 0007/0008 are used as written.
- Medley and partial-performance representation, and writer shares.
- Which identifiers each society accepts.
- Consent and authority rules for filing on someone else's behalf, beyond today's permissions.
- How acknowledgments and payments are received.

## Relationship to current work
- **#30/#31 (artist experience):** independent of this document; they change readiness wording and the first-show screens only.
- **0029 (held):** its catalogue link is the catalogue layer in D1. It leaves composition unmodelled and 0007 untouched, which is consistent with this document.
- **0007/0008:** whether they are present in production, and in what shape, needs a read-only check before any use.
