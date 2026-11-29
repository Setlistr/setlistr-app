import { UNPLAYED_SOURCE } from './proof/summary'

// The performed-song rule, as a PostgREST filter for song counts read from
// performance_songs_visible (which already hides songs the artist removed or
// skipped). Planned songs never marked played are left out, as the proof
// record leaves them out (lib/proof/summary.ts UNPLAYED_SOURCE). Planned songs
// marked played are stored as 'manual' and count; unidentified captured
// entries keep their own source and count as entries (not as verified songs).
export const PERFORMED_SONGS_FILTER = `source.is.null,source.neq.${UNPLAYED_SOURCE}`
