'use client'
import { useState } from 'react'
import { frameView, staticMapUrl, MIN_MAPPED_PLACES, type ViewSpec } from '@/lib/proof/map'
import { Skeleton } from '@/components/ui/Skeleton'

// The career reveal's map: the cities of the listed shows loaded from
// setlist.fm, at setlist.fm's own city coordinates, drawn on the same Mapbox
// dark style and framing as Proof (lib/proof/map.ts). Listings are hollow
// blue rings, never Setlistr's gold: they are listed history, not shows
// captured here. The coordinates are only drawn; nothing here stores them.
//
// Fewer than MIN_MAPPED_PLACES mapped cities, no map token, or an image that
// fails: the places are set in type in the same card instead. The image
// carries Mapbox's own logo and attribution (staticMapUrl leaves them on).

export type RevealPlace = { name: string; country: string; lat: number | null; lng: number | null; shows: number }

const SPEC: ViewSpec = { w: 400, h: 224, pad: 24, base: 7, step: 1.7 }

export function RevealMap({ places, countries, loaded }: { places: RevealPlace[]; countries: number; loaded: number }) {
  const token = process.env.NEXT_PUBLIC_MAPBOX_TOKEN || ''
  const [img, setImg] = useState<'loading' | 'ready' | 'failed'>('loading')
  const mapped = places.filter(p => p.lat !== null && p.lng !== null).map(p => ({ name: p.name, shows: p.shows, lat: p.lat as number, lng: p.lng as number }))
  const view = token && mapped.length >= MIN_MAPPED_PLACES ? frameView(mapped, SPEC) : null
  const drawn = !!view && img !== 'failed'

  const cities = places.length
  const summary = `${cities} ${cities === 1 ? 'city' : 'cities'} · ${countries} ${countries === 1 ? 'country' : 'countries'}`
  const names = places.slice(0, 4).map(p => p.name)
  const inType = names.length <= 1 ? names.join('') : places.length <= 4
    ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
    : `${names.join(', ')} and ${places.length - 4} more`

  return (
    <figure style={{ margin: 0, borderRadius: 16, overflow: 'hidden', border: '1px solid color-mix(in srgb, var(--sl-text) 8%, transparent)', background: '#141210' /* map imagery: fixed */ }}>
      {drawn ? (
        <div style={{ position: 'relative', aspectRatio: `${SPEC.w} / ${SPEC.h}`, background: '#0a0908' /* map imagery: dark in both appearances */ }}>
          {img !== 'ready' && <Skeleton h="100%" r={0} onDark style={{ position: 'absolute', inset: 0 }} />}
          <img src={staticMapUrl(view!, token)} alt={`Map of the ${cities} ${cities === 1 ? 'city' : 'cities'} of the listed shows loaded from setlist.fm`}
            onLoad={() => setImg('ready')} onError={() => setImg('failed')}
            style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', display: 'block', opacity: img === 'ready' ? 1 : 0 }} />
          {img === 'ready' && view!.dots.map((d, i) => (
            <span key={i} aria-hidden="true" style={{ position: 'absolute', left: `${d.x}%`, top: `${d.y}%`, width: `${(d.d / SPEC.w) * 100}%`, aspectRatio: '1', transform: 'translate(-50%, -50%)', borderRadius: '50%', background: 'rgba(96,165,250,0.18)', boxShadow: 'inset 0 0 0 1.5px #60a5fa, 0 0 0 1px rgba(10,9,8,0.7)' /* map imagery: listed history in the info blue, hollow */ }} />
          ))}
        </div>
      ) : (
        <div style={{ padding: '18px 16px 4px' }}>
          <p style={{ fontSize: 16, fontWeight: 600, color: '#f3eee4', margin: 0, lineHeight: 1.4 } /* map imagery: fixed */}>{inType}</p>
        </div>
      )}
      <figcaption style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: '2px 12px', padding: '10px 16px 12px', fontSize: 13.5, color: '#d9cfb7' /* map imagery: fixed */ }}>
        <span><b style={{ color: '#f3eee4', fontWeight: 700 } /* map imagery: fixed */}>{summary}</b> · from the {loaded} {loaded === 1 ? 'show' : 'shows'} loaded</span>
        {drawn && mapped.length < cities && <span>{mapped.length} of {cities} mapped</span>}
      </figcaption>
    </figure>
  )
}
