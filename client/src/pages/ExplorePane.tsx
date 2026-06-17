import { useEffect, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { Map3D } from '../components/Map3D';
import { FacilityDetail } from '../components/FacilityDetail';
import { ReportIncident } from '../components/ReportIncident';

interface Facility {
  facility_id: string;
  name: string;
  facility_type: string | null;
  city: string | null;
  state: string | null;
  lat: number | null;
  lng: number | null;
  official_phone: string | null;
  official_website: string | null;
  beds: number | null;
}
interface Facets {
  cities: { city: string; n: number }[];
  types: { facility_type: string; n: number }[];
}
interface PlaceInfo {
  available: boolean;
  openNow?: boolean | null;
  rating?: number | null;
  ratingCount?: number | null;
  mapsUri?: string | null;
}

export function ExplorePane() {
  const [facets, setFacets] = useState<Facets>({ cities: [], types: [] });
  const [city, setCity] = useState('');
  const [type, setType] = useState('');
  const [q, setQ] = useState('');
  const [items, setItems] = useState<Facility[]>([]);
  const [loading, setLoading] = useState(true);
  const [places, setPlaces] = useState<Record<string, PlaceInfo>>({});
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [reporting, setReporting] = useState(false);

  // Load filter options once; default to the busiest city so the pane isn't empty.
  useEffect(() => {
    (async () => {
      const f = (await fetch('/api/referral/facets').then((r) => r.json()).catch(() => null)) as Facets | null;
      if (f) {
        setFacets(f);
        if (f.cities.length > 0) setCity(f.cities[0].city);
      }
    })();
  }, []);

  // Re-browse on any filter change, then verify the first dozen via Google.
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    const params = new URLSearchParams();
    if (city) params.set('city', city);
    if (type) params.set('type', type);
    if (q) params.set('q', q);
    fetch(`/api/referral/browse?${params.toString()}`)
      .then((r) => r.json())
      .then((rows: Facility[]) => {
        if (cancelled) return;
        setItems(rows);
        setLoading(false);
        rows.slice(0, 12).forEach((it) => {
          fetch(`/api/referral/places/${it.facility_id}`)
            .then((r) => r.json())
            .then((p: PlaceInfo) => setPlaces((prev) => ({ ...prev, [it.facility_id]: p })))
            .catch(() => undefined);
        });
      })
      .catch(() => {
        if (!cancelled) { setItems([]); setLoading(false); }
      });
    return () => { cancelled = true; };
  }, [city, type, q]);

  const mapPts = items
    .filter((i) => i.lat != null && i.lng != null)
    .map((i) => ({ facility_id: i.facility_id, name: i.name, lat: i.lat, lng: i.lng, distance_km: 0 }));
  const center = mapPts.length > 0
    ? {
        lat: mapPts.reduce((s, r) => s + (r.lat as number), 0) / mapPts.length,
        lng: mapPts.reduce((s, r) => s + (r.lng as number), 0) / mapPts.length,
        label: city || 'India',
      }
    : null;

  return (
    <div className="relative flex flex-col h-full min-h-0 gap-3">
      {selectedId && <FacilityDetail facilityId={selectedId} onClose={() => setSelectedId(null)} />}
      {reporting && <ReportIncident onClose={() => setReporting(false)} />}
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 className="text-xl font-bold text-foreground">Explore facilities</h2>
          <p className="text-xs text-muted-foreground">Click a facility for its trust profile (Tracks 1·2·4). Open-status from Google.</p>
        </div>
        <button onClick={() => setReporting(true)} className="shrink-0 text-xs rounded-md border px-2 py-1.5 text-primary hover:bg-primary/5 inline-flex items-center gap-1">
          <AlertTriangle className="h-3.5 w-3.5" /> Report incident
        </button>
      </div>

      {/* Filters — single row, each control shrinks to fit */}
      <div className="flex items-center gap-1.5 shrink-0">
        <select value={city} onChange={(e) => setCity(e.target.value)} className="h-8 rounded-md border px-1.5 text-xs bg-background min-w-0 flex-1" title="City">
          <option value="">All cities</option>
          {facets.cities.map((c) => <option key={c.city} value={c.city}>{c.city} ({c.n})</option>)}
        </select>
        <select value={type} onChange={(e) => setType(e.target.value)} className="h-8 rounded-md border px-1.5 text-xs bg-background capitalize min-w-0 flex-1" title="Type">
          <option value="">All types</option>
          {facets.types.map((t) => <option key={t.facility_type} value={t.facility_type}>{t.facility_type}</option>)}
        </select>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="name…" className="h-8 rounded-md border px-2 text-xs bg-background min-w-0 flex-[1.3]" />
        <span className="text-xs text-muted-foreground shrink-0 tabular-nums">{items.length}</span>
      </div>

      {/* List (top half) */}
      <div className="flex-1 min-h-0 overflow-y-auto border rounded-lg bg-card">
        <table className="w-full text-xs">
          <thead className="sticky top-0 bg-muted text-muted-foreground z-10">
            <tr>
              <th className="text-left font-medium px-2 py-1.5">Facility</th>
              <th className="text-left font-medium px-2 py-1.5 hidden lg:table-cell">Type</th>
              <th className="text-left font-medium px-2 py-1.5">Sentiment</th>
              <th className="text-left font-medium px-2 py-1.5">Live status (Google)</th>
            </tr>
          </thead>
          <tbody>
            {loading && <tr><td colSpan={4} className="px-2 py-6 text-center text-muted-foreground">Loading…</td></tr>}
            {!loading && items.length === 0 && <tr><td colSpan={4} className="px-2 py-6 text-center text-muted-foreground">No facilities match.</td></tr>}
            {items.map((it) => {
              const p = places[it.facility_id];
              return (
                <tr key={it.facility_id} onClick={() => setSelectedId(it.facility_id)} className="border-t hover:bg-muted/40 align-top cursor-pointer">
                  <td className="px-2 py-1.5">
                    <div className="font-medium text-foreground">{it.name}</div>
                    <div className="text-muted-foreground">{it.city}{it.beds ? ` · ${it.beds} beds` : ''}</div>
                  </td>
                  <td className="px-2 py-1.5 hidden lg:table-cell capitalize text-muted-foreground">{it.facility_type ?? '—'}</td>
                  <td className="px-2 py-1.5">
                    {p === undefined ? <span className="text-muted-foreground">…</span>
                      : !p.available || p.rating == null ? <span className="text-muted-foreground">—</span>
                      : p.rating >= 4 ? <span className="text-green-600">😊 Positive</span>
                      : p.rating >= 3 ? <span className="text-amber-600">😐 Mixed</span>
                      : <span className="text-red-600">☹️ Negative</span>}
                  </td>
                  <td className="px-2 py-1.5">
                    {p === undefined ? (
                      <span className="text-muted-foreground">…</span>
                    ) : p.available ? (
                      <span className="flex flex-col gap-0.5">
                        {p.openNow == null ? <span className="text-muted-foreground">hours n/a</span>
                          : p.openNow ? <span className="text-green-600 font-medium">● Open now</span>
                          : <span className="text-red-600 font-medium">● Closed</span>}
                        {p.rating != null && <span className="text-amber-600">★ {p.rating} ({p.ratingCount})</span>}
                      </span>
                    ) : (
                      <span className="text-muted-foreground">not listed on Google</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* 3D map of all listed facilities (bottom half) */}
      <div className="shrink-0">
        {center
          ? <Map3D origin={center} results={mapPts} />
          : <div className="h-64 grid place-items-center border rounded-lg text-xs text-muted-foreground">No mapped facilities</div>}
      </div>
    </div>
  );
}
