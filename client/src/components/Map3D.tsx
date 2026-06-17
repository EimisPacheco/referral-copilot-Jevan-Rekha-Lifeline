import { useEffect, useRef, useState } from 'react';
import { FacilityMap } from './FacilityMap';

interface MapResult {
  facility_id: string;
  name: string;
  lat: number | null;
  lng: number | null;
  distance_km: number;
}
interface Props {
  origin: { lat: number; lng: number; label: string };
  results?: MapResult[];
  dest?: { lat: number; lng: number; label: string };
  routeLines?: { path: { lat: number; lng: number }[]; color: string }[];
}

// Minimal typings for the (alpha) Google Maps 3D web components — just what we use.
interface Map3DEl extends HTMLElement {
  append(child: Element): void;
  flyCameraTo?(opts: object): void;
}
type Ctor<T> = new (opts: object) => T;
interface Maps3DLib {
  Map3DElement: Ctor<Map3DEl>;
  Marker3DElement: Ctor<HTMLElement>;
  Polyline3DElement: Ctor<HTMLElement>;
}
declare global {
  interface Window {
    google?: { maps: { importLibrary(name: string): Promise<Maps3DLib> } };
    gm_authFailure?: () => void;
  }
}

// Google calls gm_authFailure on key/auth errors (e.g. ApiTargetBlockedMapError).
// Registered components use it to drop to the 2D map instead of Google's error box.
const onAuthFail = new Set<() => void>();

let loader: Promise<void> | null = null;
function loadGoogleMaps(key: string): Promise<void> {
  if (loader) return loader;
  window.gm_authFailure = () => onAuthFail.forEach((fn) => fn());
  loader = new Promise<void>((resolve, reject) => {
    if (window.google?.maps) { resolve(); return; }
    const s = document.createElement('script');
    s.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(key)}&v=alpha&libraries=maps3d&language=en&region=IN`;
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error('google maps failed to load'));
    document.head.appendChild(s);
  });
  return loader;
}

export function Map3D({ origin, results, dest, routeLines }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [mode, setMode] = useState<'loading' | 'ready' | 'fallback'>('loading');

  useEffect(() => {
    let cancelled = false;
    let mapEl: Map3DEl | null = null;
    // Google auth/key failure (or a slow load) -> 2D fallback, no error overlay.
    const failToFallback = () => { if (!cancelled) setMode('fallback'); };
    onAuthFail.add(failToFallback);
    const slowTimer = setTimeout(failToFallback, 9000);
    (async () => {
      try {
        const cfg = (await fetch('/api/config').then((r) => r.json()).catch(() => ({}))) as { googleMapsApiKey?: string };
        const key = cfg.googleMapsApiKey;
        if (!key) { if (!cancelled) setMode('fallback'); return; }
        await loadGoogleMaps(key);
        if (cancelled || !ref.current || !window.google) { return; }
        const { Map3DElement, Marker3DElement, Polyline3DElement } = await window.google.maps.importLibrary('maps3d');
        if (cancelled || !ref.current) return;

        mapEl = new Map3DElement({ center: { lat: origin.lat, lng: origin.lng, altitude: 0 }, range: 60000, tilt: 67.5 });
        mapEl.style.height = '100%';
        mapEl.style.width = '100%';
        ref.current.replaceChildren(mapEl);

        // origin marker
        mapEl.append(new Marker3DElement({ position: { lat: origin.lat, lng: origin.lng, altitude: 20 }, label: origin.label }));

        // facility markers (explore mode)
        (results ?? []).filter((r) => r.lat != null && r.lng != null).forEach((r, i) => {
          const m = new Marker3DElement({ position: { lat: r.lat as number, lng: r.lng as number, altitude: 30 }, label: `#${i + 1} ${r.name}` });
          (mapEl as Map3DEl).append(m);
        });

        // destination marker + route polylines (route mode)
        if (dest) mapEl.append(new Marker3DElement({ position: { lat: dest.lat, lng: dest.lng, altitude: 30 }, label: dest.label }));
        for (const line of routeLines ?? []) {
          if (line.path.length < 2) continue;
          const pl = new Polyline3DElement({
            coordinates: line.path.map((p) => ({ lat: p.lat, lng: p.lng, altitude: 4 })),
            strokeColor: line.color, strokeWidth: 9, altitudeMode: 'CLAMP_TO_GROUND',
          });
          (mapEl as Map3DEl).append(pl);
        }

        // Frame: for routes fit origin+dest; else fly CLOSE so 3D tiles stream.
        if (dest) {
          const mid = { lat: (origin.lat + dest.lat) / 2, lng: (origin.lng + dest.lng) / 2 };
          const span = Math.max(Math.abs(origin.lat - dest.lat), Math.abs(origin.lng - dest.lng));
          const range = Math.max(2500, span * 111000 * 1.7);
          mapEl.flyCameraTo?.({ endCamera: { center: { lat: mid.lat, lng: mid.lng, altitude: 200 }, range, tilt: 55 }, durationMillis: 3500 });
        } else {
          mapEl.flyCameraTo?.({ endCamera: { center: { lat: origin.lat, lng: origin.lng, altitude: 250 }, range: 2400, tilt: 62 }, durationMillis: 4000 });
        }
        if (!cancelled) { clearTimeout(slowTimer); setMode('ready'); }
      } catch {
        if (!cancelled) { clearTimeout(slowTimer); setMode('fallback'); }
      }
    })();
    return () => {
      cancelled = true;
      clearTimeout(slowTimer);
      onAuthFail.delete(failToFallback);
      mapEl?.remove();
    };
  }, [origin, results, dest, routeLines]);

  // 2D Leaflet fallback (no key, load failure, or unsupported browser).
  if (mode === 'fallback') {
    const fb = results ?? (dest ? [{ facility_id: 'dest', name: dest.label, lat: dest.lat, lng: dest.lng, distance_km: 0 }] : []);
    return <FacilityMap origin={origin} results={fb} />;
  }

  return (
    <div className="relative h-64 w-full rounded-lg overflow-hidden border z-0">
      <div ref={ref} className="h-full w-full" />
      {mode === 'loading' && (
        <div className="absolute inset-0 grid place-items-center text-xs text-muted-foreground bg-muted/40">
          loading 3D map…
        </div>
      )}
    </div>
  );
}
