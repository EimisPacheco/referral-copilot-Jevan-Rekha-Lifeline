// Explore pane backend: filterable facility browse (for the list + 3D map) and
// live Google verification (open-now + rating) so "is it actually open?" is
// answered with real data instead of a blanket disclaimer.
import { type AppKitWithLakebase, chat } from './search-core';

interface PlaceResult {
  available: boolean;
  openNow?: boolean | null;
  rating?: number | null;
  ratingCount?: number | null;
  mapsUri?: string | null;
  matchedName?: string | null;
}
interface GooglePlace {
  displayName?: { text?: string };
  rating?: number;
  userRatingCount?: number;
  currentOpeningHours?: { openNow?: boolean };
  googleMapsUri?: string;
}
interface SearchTextResponse { places?: GooglePlace[] }

const placesCache = new Map<string, PlaceResult>();

interface ReviewsResult {
  available: boolean;
  sentiment?: 'positive' | 'negative' | 'mixed' | 'neutral';
  summary?: string;
  positives?: string[];
  negatives?: string[];
  rating?: number | null;
  ratingCount?: number | null;
  reviewCount?: number;
}
const reviewsCache = new Map<string, ReviewsResult>();

// Geographic centre of all dataset facilities — the app's default origin when
// the user hasn't shared GPS.
let centroidCache: { lat: number; lng: number } | null = null;
async function datasetCentroid(appkit: AppKitWithLakebase): Promise<{ lat: number; lng: number }> {
  if (centroidCache) return centroidCache;
  const { rows } = await appkit.lakebase.query(
    `SELECT avg(f.lat) AS lat, avg(f.lng) AS lng FROM referral.facility f
       JOIN referral.facility_geo g ON g.facility_id=f.facility_id AND g.geo_valid WHERE f.lat IS NOT NULL`);
  const r = rows[0] as { lat?: number; lng?: number } | undefined;
  centroidCache = { lat: Number(r?.lat ?? 22.5), lng: Number(r?.lng ?? 79) };
  return centroidCache;
}

type LatLng = { lat: number; lng: number };
interface RouteInfo {
  available: boolean;
  distanceKm?: number;
  durationMin?: number;
  helpPoints?: number;        // hospitals/medical facilities within ~1.5km of the path
  incidents?: number;         // crowdsourced safety incidents within ~0.7km of the path
  safetyScore?: number;       // 0-100, from help-point density - incidents + time of day
  classification?: 'safe' | 'moderate' | 'risky';
  path?: LatLng[];            // decoded route geometry for the in-app 3D map
  tags?: string[];            // 'fastest' | 'safest'
  mapsUrl: string;
}
const dirUrl = (o: LatLng, d: LatLng, avoidHwy: boolean) =>
  `https://www.google.com/maps/dir/?api=1&origin=${o.lat},${o.lng}&destination=${d.lat},${d.lng}&travelmode=driving${avoidHwy ? '&avoid=highways' : ''}`;

function haversineKm(a: LatLng, b: LatLng): number {
  const R = 6371, toRad = (x: number) => (x * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat), dLng = toRad(b.lng - a.lng);
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}
// Standard Google encoded-polyline decoder.
function decodePolyline(enc: string): LatLng[] {
  const pts: LatLng[] = []; let i = 0, lat = 0, lng = 0;
  while (i < enc.length) {
    let b: number, shift = 0, result = 0;
    do { b = enc.charCodeAt(i++) - 63; result |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
    lat += (result & 1) ? ~(result >> 1) : (result >> 1);
    shift = 0; result = 0;
    do { b = enc.charCodeAt(i++) - 63; result |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
    lng += (result & 1) ? ~(result >> 1) : (result >> 1);
    pts.push({ lat: lat / 1e5, lng: lng / 1e5 });
  }
  return pts;
}

// Route alternatives, each safety-scored by help-point (hospital) density along
// the path. Methodology adapted from SafeRoute Pune; safe zones = our facilities
// (crime-hotspot layer omitted — no nationwide crime dataset).
async function computeScoredRoutes(appkit: AppKitWithLakebase, key: string, o: LatLng, d: LatLng): Promise<RouteInfo[]> {
  type RawRoute = { duration?: string; distanceMeters?: number; polyline?: { encodedPolyline?: string } };
  const fetchRaw = async (avoidHwy: boolean): Promise<RawRoute[]> => {
    const body: Record<string, unknown> = {
      origin: { location: { latLng: { latitude: o.lat, longitude: o.lng } } },
      destination: { location: { latLng: { latitude: d.lat, longitude: d.lng } } },
      travelMode: 'DRIVE', routingPreference: 'TRAFFIC_AWARE', computeAlternativeRoutes: !avoidHwy,
    };
    if (avoidHwy) body.routeModifiers = { avoidHighways: true };
    try {
      const resp = await fetch('https://routes.googleapis.com/directions/v2:computeRoutes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': 'routes.duration,routes.distanceMeters,routes.polyline.encodedPolyline' },
        body: JSON.stringify(body),
      });
      const data = (await resp.json()) as { routes?: RawRoute[] };
      return data.routes ?? [];
    } catch { return []; }
  };
  // Combine Google's alternatives with an avoid-highways variant, then dedupe by
  // geometry so "fastest" and "safest" can be genuinely different paths.
  const seen = new Set<string>();
  const routesRaw = [...(await fetchRaw(false)), ...(await fetchRaw(true))].filter((r) => {
    const e = r.polyline?.encodedPolyline ?? '';
    if (!e || seen.has(e)) return false; seen.add(e); return true;
  });
  const out: RouteInfo[] = [];
  const hour = new Date().getHours();
  const timeMult = (hour >= 6 && hour <= 20) ? 1.1 : 0.8; // daytime safer
  for (const r of routesRaw) {
    const enc = r.polyline?.encodedPolyline;
    if (!enc) continue;
    const path = decodePolyline(enc);
    const n = Math.min(path.length, 20);
    const samples = Array.from({ length: n }, (_, i) => path[Math.floor((i / n) * path.length)]);
    const lats = samples.map((p) => p.lat), lngs = samples.map((p) => p.lng);
    const facs = await appkit.lakebase.query(
      `SELECT f.lat, f.lng FROM referral.facility f
         JOIN referral.facility_geo g ON g.facility_id = f.facility_id AND g.geo_valid
        WHERE f.lat BETWEEN $1 AND $2 AND f.lng BETWEEN $3 AND $4 AND f.lat IS NOT NULL LIMIT 3000`,
      [Math.min(...lats) - 0.04, Math.max(...lats) + 0.04, Math.min(...lngs) - 0.04, Math.max(...lngs) + 0.04],
    );
    let helpPoints = 0;
    for (const f of facs.rows) {
      const p = { lat: Number(f.lat), lng: Number(f.lng) };
      if (samples.some((s) => haversineKm(s, p) < 1.5)) helpPoints++;
    }
    // Crowdsourced safety incidents near the path (the crime layer).
    let incidents = 0;
    try {
      const incQ = await appkit.lakebase.query(
        `SELECT lat, lng FROM referral.safety_incident
          WHERE lat BETWEEN $1 AND $2 AND lng BETWEEN $3 AND $4 AND lat IS NOT NULL`,
        [Math.min(...lats) - 0.04, Math.max(...lats) + 0.04, Math.min(...lngs) - 0.04, Math.max(...lngs) + 0.04]);
      for (const r2 of incQ.rows) {
        const p = { lat: Number(r2.lat), lng: Number(r2.lng) };
        if (samples.some((s) => haversineKm(s, p) < 0.7)) incidents++;
      }
    } catch { /* incident table may not exist yet */ }
    const distanceKm = r.distanceMeters != null ? Math.round(r.distanceMeters / 100) / 10 : 0;
    const durationMin = r.duration ? Math.round(parseInt(r.duration.replace('s', ''), 10) / 60) : 0;
    const density = distanceKm > 0 ? helpPoints / distanceKm : helpPoints;
    const safetyScore = Math.max(5, Math.min(100, Math.round((40 + Math.min(45, density * 16) - Math.min(40, incidents * 12)) * timeMult)));
    const classification: RouteInfo['classification'] = safetyScore >= 72 ? 'safe' : safetyScore >= 55 ? 'moderate' : 'risky';
    const slim = path.length > 250 ? path.filter((_, i) => i % Math.ceil(path.length / 250) === 0) : path;
    out.push({ available: true, distanceKm, durationMin, helpPoints, incidents, safetyScore, classification, path: slim, mapsUrl: dirUrl(o, d, false) });
  }
  out.sort((a, b) => (b.safetyScore ?? 0) - (a.safetyScore ?? 0));
  return out;
}

// Capabilities the Trust Desk (Track 1) evaluates. `kw` = substring keywords for
// per-facility evidence; `rx` = POSIX regex (same intent) for the city aggregate.
// NOTE: avoid false-friend substrings (e.g. "labor" matches "labOR-atory").
const CAPS: { key: string; label: string; kw: string[]; rx: string }[] = [
  { key: 'icu', label: 'ICU', kw: ['icu', 'intensive care', 'critical care', 'ventilator'], rx: 'icu|intensive care|critical care' },
  { key: 'maternity', label: 'Maternity', kw: ['maternit', 'obstetric', 'gynaec', 'gyneco', 'antenatal', 'childbirth', 'caesarean', 'labour room', 'labor room'], rx: 'maternit|obstetric|gynaec|antenatal' },
  { key: 'emergency', label: 'Emergency', kw: ['emergencymedicine', 'emergency medicine', 'emergency department', 'casualty', 'a&e'], rx: 'emergency medicine|emergencymedicine|casualty|emergency department' },
  { key: 'oncology', label: 'Oncology', kw: ['oncolog', 'cancer', 'chemotherap', 'radiotherap', 'tumor', 'tumour'], rx: 'oncolog|cancer|chemotherap' },
  { key: 'trauma', label: 'Trauma', kw: ['trauma', 'polytrauma'], rx: 'trauma|polytrauma' },
  { key: 'nicu', label: 'NICU', kw: ['nicu', 'neonatal'], rx: 'nicu|neonatal' },
];
// These capabilities are implausible outside a hospital -> "suspicious" if claimed.
const HOSPITAL_ONLY = new Set(['icu', 'oncology', 'trauma', 'nicu']);

type Tier = 'strong' | 'partial' | 'weak' | 'suspicious' | 'none';
// All matching rows, shortest first (clean codes before long sentences), deduped.
function matchAll(kw: string[], rows: string[]): string[] {
  const hits = rows.filter((r) => { const l = r.toLowerCase(); return kw.some((k) => l.includes(k)); });
  return [...new Set(hits)].sort((a, b) => a.length - b.length).slice(0, 8);
}

export function setupExploreRoutes(appkit: AppKitWithLakebase): void {
  // Crowdsourced safety-incident layer that feeds the safest-route scoring.
  void appkit.lakebase.query(`
    CREATE TABLE IF NOT EXISTS referral.safety_incident (
      incident_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      incident_type text NOT NULL,
      lat double precision, lng double precision,
      landmark text, details text,
      created_at timestamptz NOT NULL DEFAULT now()
    )`).catch((e) => console.warn('[explore] incident table setup:', (e as Error).message));

  appkit.server.extend((app) => {
    // Per-facility Trust Profile: Track 1 (capability trust), Track 2 (area
    // desert context), Track 4 (data readiness). Subsumes the other tracks
    // for the facility a referrer is about to act on.
    app.get('/api/referral/facility/:id/profile', async (req, res) => {
      const id = req.params.id;
      try {
        const [facQ, capQ, specQ, procQ] = await Promise.all([
          appkit.lakebase.query('SELECT * FROM referral.facility WHERE facility_id=$1', [id]),
          appkit.lakebase.query('SELECT capability FROM referral.facility_capability WHERE facility_id=$1', [id]),
          appkit.lakebase.query('SELECT specialty FROM referral.facility_specialty WHERE facility_id=$1', [id]),
          appkit.lakebase.query('SELECT procedure FROM referral.facility_procedure WHERE facility_id=$1', [id]),
        ]);
        const f = facQ.rows[0];
        if (!f) { res.status(404).json({ error: 'not found' }); return; }
        // Registry verification (PMJAY/NABH/HFR) — the Verified badge source.
        let verified = false, verifiedSource: string | null = null;
        try {
          const v = await appkit.lakebase.query('SELECT source FROM referral.facility_verification WHERE facility_id=$1 AND verified', [id]);
          if (v.rows.length > 0) { verified = true; verifiedSource = String(v.rows[0].source ?? ''); }
        } catch { /* verification table may not exist */ }
        const caps = capQ.rows.map((r) => String(r.capability));
        const specs = specQ.rows.map((r) => String(r.specialty));
        const procs = procQ.rows.map((r) => String(r.procedure));
        const desc = String(f.description ?? '');
        const type = String(f.facility_type ?? '').toLowerCase();
        const isHospital = type.includes('hospital');

        // --- Track 1: capability trust signals ---
        const track1 = CAPS.map((c) => {
          const capHits = matchAll(c.kw, caps);
          const spHits = matchAll(c.kw, [...specs, ...procs]);
          const inDesc = c.kw.some((k) => desc.toLowerCase().includes(k));
          let tier: Tier = 'none';
          let evidences: string[] = [];
          if (capHits.length) { tier = 'strong'; evidences = capHits; }
          else if (spHits.length) { tier = 'partial'; evidences = spHits; }
          else if (inDesc) { tier = 'weak'; evidences = ['Mentioned only in the free-text description.']; }
          // Implausible claim for a non-hospital -> suspicious, not strong.
          if (tier !== 'none' && HOSPITAL_ONLY.has(c.key) && !isHospital) tier = 'suspicious';
          return { key: c.key, label: c.label, tier, evidence: evidences[0] ?? null, evidences };
        });

        // --- Track 2: area (city) desert context, supply-side ---
        const city = String(f.city ?? '');
        let track2: { city: string; total: number; perCap: { key: string; label: string; withStrong: number; verdict: string }[] } | null = null;
        if (city) {
          const filters = CAPS.map((c) => `count(DISTINCT f.facility_id) FILTER (WHERE lower(c.capability) ~ '${c.rx}')::int "${c.key}"`).join(', ');
          const agg = await appkit.lakebase.query(
            `SELECT count(DISTINCT f.facility_id)::int total, ${filters}
             FROM referral.facility f
             JOIN referral.facility_geo gg ON gg.facility_id=f.facility_id AND gg.geo_valid
             LEFT JOIN referral.facility_capability c ON c.facility_id=f.facility_id
             WHERE lower(f.city)=lower($1)`, [city]);
          const a = agg.rows[0] ?? {};
          const total = Number(a.total ?? 0);
          const verdictOf = (n: number) => n === 0 ? 'desert (no strong evidence)' : n <= 2 ? 'thin coverage' : 'covered';
          track2 = {
            city, total,
            perCap: CAPS.map((c) => {
              const withStrong = Number(a[c.key] ?? 0);
              return { key: c.key, label: c.label, withStrong, verdict: verdictOf(withStrong) };
            }),
          };
        }

        // --- Track 4: data readiness ---
        const missing: string[] = [];
        if (f.lat == null || f.lng == null) missing.push('coordinates');
        if (!f.official_phone) missing.push('phone');
        if (!f.official_website) missing.push('website');
        if (f.beds == null) missing.push('bed count');
        if (f.num_doctors == null) missing.push('doctor count');
        if (f.year_established == null) missing.push('year established');
        if (!f.pincode) missing.push('pincode');
        const suspicious = track1.filter((t) => t.tier === 'suspicious').map((t) => `${t.label} claimed at a non-hospital`);
        if (caps.length + specs.length === 0) suspicious.push('no structured capabilities or specialties listed');
        const keyFields = ['name', 'facility_type', 'city', 'lat', 'official_phone', 'beds'];
        const present = keyFields.filter((k) => f[k] != null && String(f[k]).trim() !== '').length;
        const asStr = (v: unknown) => (v == null || String(v).trim() === '') ? null : String(v);
        const fields = [
          { label: 'Coordinates', value: (f.lat != null && f.lng != null) ? `${f.lat}, ${f.lng}` : null },
          { label: 'Phone', value: asStr(f.official_phone) },
          { label: 'Website', value: asStr(f.official_website) },
          { label: 'Beds', value: f.beds != null ? String(f.beds) : null },
          { label: 'Doctors', value: f.num_doctors != null ? String(f.num_doctors) : null },
          { label: 'Year established', value: f.year_established != null ? String(f.year_established) : null },
          { label: 'Pincode', value: asStr(f.pincode) },
          { label: 'State', value: asStr(f.state) },
          { label: 'Email', value: asStr(f.email) },
        ].map((x) => ({ label: x.label, value: x.value, present: x.value != null }));
        const track4 = {
          completeness: Math.round((present / keyFields.length) * 100),
          missing,
          suspicious,
          counts: { capabilities: caps.length, specialties: specs.length, procedures: procs.length },
          fields,
        };

        res.json({
          facility_id: id, name: f.name, facility_type: f.facility_type, city: f.city, state: f.state,
          verified, verified_source: verifiedSource,
          track1, track2, track4,
        });
      } catch (err) {
        console.error('[explore] profile failed:', err);
        res.status(500).json({ error: 'profile failed' });
      }
    });

    // Track-2 drill-down: which facilities in a city have strong evidence for a capability.
    app.get('/api/referral/coverage', async (req, res) => {
      const city = String(req.query.city ?? '').trim();
      const capDef = CAPS.find((c) => c.key === String(req.query.cap ?? ''));
      if (!city || !capDef) { res.json({ facilities: [] }); return; }
      try {
        const { rows } = await appkit.lakebase.query(
          `SELECT DISTINCT f.facility_id, f.name, f.beds FROM referral.facility f
             JOIN referral.facility_geo gg ON gg.facility_id=f.facility_id AND gg.geo_valid
             JOIN referral.facility_capability c ON c.facility_id=f.facility_id
            WHERE lower(f.city)=lower($1) AND lower(c.capability) ~ '${capDef.rx}'
            ORDER BY f.beds DESC NULLS LAST, f.name LIMIT 80`, [city]);
        res.json({ facilities: rows });
      } catch (err) {
        console.error('[explore] coverage failed:', err);
        res.status(500).json({ error: 'coverage failed' });
      }
    });

    // Filterable facility browse for the explore list + map.
    app.get('/api/referral/browse', async (req, res) => {
      try {
        const city = String(req.query.city ?? '').trim();
        const type = String(req.query.type ?? '').trim();
        const q = String(req.query.q ?? '').trim();
        const where: string[] = ['f.lat IS NOT NULL'];
        const params: unknown[] = [];
        if (city) { params.push(city); where.push(`lower(f.city) = lower($${params.length})`); }
        if (type) { params.push(type); where.push(`f.facility_type = $${params.length}`); }
        if (q) { params.push(`%${q}%`); where.push(`f.name ILIKE $${params.length}`); }
        const sql = `SELECT f.facility_id, f.name, f.facility_type, f.city, f.state, f.lat, f.lng,
                            f.official_phone, f.official_website, f.beds, f.num_doctors
                       FROM referral.facility f
                       JOIN referral.facility_geo g ON g.facility_id = f.facility_id AND g.geo_valid
                      WHERE ${where.join(' AND ')}
                      ORDER BY f.beds DESC NULLS LAST, f.name
                      LIMIT 60`;
        const { rows } = await appkit.lakebase.query(sql, params);
        res.json(rows);
      } catch (err) {
        console.error('[explore] browse failed:', err);
        res.status(500).json({ error: 'browse failed' });
      }
    });

    // Distinct cities + types for the filter dropdowns.
    app.get('/api/referral/facets', async (_req, res) => {
      try {
        const cities = await appkit.lakebase.query(
          `SELECT f.city, count(*)::int n FROM referral.facility f
             JOIN referral.facility_geo g ON g.facility_id=f.facility_id AND g.geo_valid
            WHERE f.city IS NOT NULL AND f.lat IS NOT NULL GROUP BY f.city ORDER BY n DESC LIMIT 40`);
        const types = await appkit.lakebase.query(
          `SELECT facility_type, count(*)::int n FROM referral.facility
            WHERE facility_type IS NOT NULL GROUP BY facility_type ORDER BY n DESC`);
        res.json({ cities: cities.rows, types: types.rows });
      } catch (err) {
        console.error('[explore] facets failed:', err);
        res.status(500).json({ error: 'facets failed' });
      }
    });

    // Live Google verification for one facility: open-now + rating (cached).
    app.get('/api/referral/places/:id', async (req, res) => {
      const id = req.params.id;
      const cached = placesCache.get(id);
      if (cached) { res.json(cached); return; }
      const key = process.env.GOOGLE_MAPS_API_KEY;
      if (!key) { res.json({ available: false }); return; }
      try {
        const { rows } = await appkit.lakebase.query(
          'SELECT name, city, lat, lng FROM referral.facility WHERE facility_id=$1', [id]);
        const f = rows[0] as { name?: string; city?: string; lat?: number; lng?: number } | undefined;
        if (!f) { res.status(404).json({ error: 'not found' }); return; }
        const body: Record<string, unknown> = {
          textQuery: `${f.name ?? ''} ${f.city ?? ''}`.trim(),
          languageCode: 'en',
        };
        if (f.lat != null && f.lng != null) {
          body.locationBias = { circle: { center: { latitude: f.lat, longitude: f.lng }, radius: 15000 } };
        }
        const resp = await fetch('https://places.googleapis.com/v1/places:searchText', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Goog-Api-Key': key,
            'X-Goog-FieldMask':
              'places.displayName,places.rating,places.userRatingCount,places.currentOpeningHours,places.googleMapsUri',
          },
          body: JSON.stringify(body),
        });
        const data = (await resp.json()) as SearchTextResponse;
        const p = data.places?.[0];
        const out: PlaceResult = p
          ? {
              available: true,
              openNow: p.currentOpeningHours?.openNow ?? null,
              rating: p.rating ?? null,
              ratingCount: p.userRatingCount ?? null,
              mapsUri: p.googleMapsUri ?? null,
              matchedName: p.displayName?.text ?? null,
            }
          : { available: false };
        placesCache.set(id, out);
        res.json(out);
      } catch (err) {
        console.error('[explore] places failed:', err);
        res.json({ available: false });
      }
    });

    // Patient voice: Google reviews -> LLM sentiment + positive/negative comments.
    // Corroborates (or contradicts) the Track-1/2 trust signals with lived experience.
    app.get('/api/referral/facility/:id/reviews', async (req, res) => {
      const id = req.params.id;
      const cached = reviewsCache.get(id);
      if (cached) { res.json(cached); return; }
      const key = process.env.GOOGLE_MAPS_API_KEY;
      if (!key) { res.json({ available: false }); return; }
      try {
        const { rows } = await appkit.lakebase.query(
          'SELECT name, city, lat, lng FROM referral.facility WHERE facility_id=$1', [id]);
        const f = rows[0] as { name?: string; city?: string; lat?: number; lng?: number } | undefined;
        if (!f) { res.status(404).json({ error: 'not found' }); return; }
        const body: Record<string, unknown> = { textQuery: `${f.name ?? ''} ${f.city ?? ''}`.trim(), languageCode: 'en' };
        if (f.lat != null && f.lng != null) {
          body.locationBias = { circle: { center: { latitude: f.lat, longitude: f.lng }, radius: 15000 } };
        }
        const resp = await fetch('https://places.googleapis.com/v1/places:searchText', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Goog-Api-Key': key,
            'X-Goog-FieldMask': 'places.rating,places.userRatingCount,places.reviews',
          },
          body: JSON.stringify(body),
        });
        const data = (await resp.json()) as {
          places?: { rating?: number; userRatingCount?: number; reviews?: { text?: { text?: string } }[] }[];
        };
        const place = data.places?.[0];
        const reviews = (place?.reviews ?? []).map((r) => r.text?.text).filter((t): t is string => !!t);
        if (reviews.length === 0) {
          const out: ReviewsResult = { available: false, rating: place?.rating ?? null, ratingCount: place?.userRatingCount ?? null };
          reviewsCache.set(id, out); res.json(out); return;
        }
        const prompt =
          'Analyze these patient reviews of a hospital. Return ONLY JSON:\n' +
          '{"sentiment":"positive|negative|mixed|neutral","summary":"one short sentence",' +
          '"positives":["up to 3 short positive themes or quotes"],"negatives":["up to 3 short negative themes or quotes"]}\n' +
          `Reviews:\n${reviews.map((r, i) => `${i + 1}. ${r}`).join('\n')}`;
        let positives: string[] = [];
        let negatives: string[] = [];
        let sentiment: ReviewsResult['sentiment'] = 'neutral';
        let summary = '';
        const toArr = (v: unknown): string[] => Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
        try {
          let raw = (await chat(appkit, [
            { role: 'system', content: 'You output only valid JSON.' },
            { role: 'user', content: prompt },
          ], 600)).trim();
          const fence = raw.match(/```(?:json)?\s*([\s\S]*?)```/);
          if (fence) raw = fence[1].trim();
          const start = Math.min(...[raw.indexOf('['), raw.indexOf('{')].filter((i) => i >= 0));
          const parsed: unknown = JSON.parse(raw.slice(Number.isFinite(start) ? start : 0));
          // The model may return one object OR an array (one per review) — handle both.
          const arr = Array.isArray(parsed) ? parsed : [parsed];
          let pos = 0, neg = 0;
          for (const o of arr) {
            const obj = (o ?? {}) as { sentiment?: string; summary?: string; positives?: unknown; negatives?: unknown };
            positives.push(...toArr(obj.positives));
            negatives.push(...toArr(obj.negatives));
            if (obj.sentiment === 'positive') pos++; else if (obj.sentiment === 'negative') neg++;
            if (!summary && typeof obj.summary === 'string') summary = obj.summary;
          }
          positives = [...new Set(positives)].slice(0, 4);
          negatives = [...new Set(negatives)].slice(0, 4);
          sentiment = (pos > 0 && neg > 0) ? 'mixed' : neg > pos ? 'negative' : pos > neg ? 'positive' : 'neutral';
        } catch (e) { console.error('[explore] reviews llm error:', (e as Error).message); }
        const out: ReviewsResult = {
          available: true,
          sentiment, summary, positives, negatives,
          rating: place?.rating ?? null,
          ratingCount: place?.userRatingCount ?? null,
          reviewCount: reviews.length,
        };
        reviewsCache.set(id, out); res.json(out);
      } catch (err) {
        console.error('[explore] reviews failed:', err);
        res.json({ available: false });
      }
    });

    // Default origin = geographic centre of the dataset.
    app.get('/api/referral/center', async (_req, res) => {
      try { res.json(await datasetCentroid(appkit)); }
      catch { res.json({ lat: 22.5, lng: 79 }); }
    });

    // Two routes to a facility from the user's location (or dataset centre):
    // fastest, and a "calmer" route that avoids highways/expressways.
    app.get('/api/referral/facility/:id/routes', async (req, res) => {
      try {
        const { rows } = await appkit.lakebase.query('SELECT lat, lng FROM referral.facility WHERE facility_id=$1', [req.params.id]);
        const f = rows[0] as { lat?: number; lng?: number } | undefined;
        if (!f || f.lat == null || f.lng == null) { res.json({ available: false }); return; }
        const fromLat = Number(req.query.fromLat); const fromLng = Number(req.query.fromLng);
        const o = (Number.isFinite(fromLat) && Number.isFinite(fromLng)) ? { lat: fromLat, lng: fromLng } : await datasetCentroid(appkit);
        const d = { lat: Number(f.lat), lng: Number(f.lng) };
        const key = process.env.GOOGLE_MAPS_API_KEY;
        if (!key) {
          res.json({ from: o, to: d, fastest: { available: false, mapsUrl: dirUrl(o, d, false) }, safest: { available: false, mapsUrl: dirUrl(o, d, true) } });
          return;
        }
        const scored = await computeScoredRoutes(appkit, key, o, d);
        if (scored.length === 0) {
          res.json({ from: o, to: d, fastest: { available: false, mapsUrl: dirUrl(o, d, false) }, safest: { available: false, mapsUrl: dirUrl(o, d, false) } });
          return;
        }
        scored.forEach((r) => { r.tags = []; });
        const fastest = [...scored].sort((a, b) => (a.durationMin ?? 1e9) - (b.durationMin ?? 1e9))[0];
        let safest = scored[0]; // sorted by safetyScore desc
        if (scored.length > 1 && safest === fastest) safest = scored.find((r) => r !== fastest) ?? safest;
        fastest.tags = ['fastest'];
        safest.tags = safest === fastest ? ['fastest', 'safest'] : ['safest'];
        res.json({ from: o, to: d, fastest, safest, all: scored });
      } catch (err) {
        console.error('[explore] routes failed:', err);
        res.json({ available: false });
      }
    });

    // Report a safety incident (lowers the safety score of routes passing nearby).
    app.post('/api/referral/incident', async (req, res) => {
      const b = (req.body ?? {}) as { incident_type?: string; lat?: number; lng?: number; landmark?: string; details?: string };
      if (!b.incident_type) { res.status(400).json({ error: 'incident_type required' }); return; }
      try {
        const { rows } = await appkit.lakebase.query(
          `INSERT INTO referral.safety_incident (incident_type, lat, lng, landmark, details)
           VALUES ($1,$2,$3,$4,$5) RETURNING incident_id`,
          [b.incident_type, b.lat ?? null, b.lng ?? null, b.landmark ?? null, b.details ?? null]);
        res.status(201).json({ incident_id: rows[0]?.incident_id });
      } catch (err) {
        console.error('[explore] incident failed:', err);
        res.status(500).json({ error: 'report failed' });
      }
    });

    app.get('/api/referral/incidents', async (_req, res) => {
      try {
        const { rows } = await appkit.lakebase.query(
          `SELECT incident_id, incident_type, lat, lng, landmark, details, created_at
             FROM referral.safety_incident ORDER BY created_at DESC LIMIT 200`);
        res.json({ incidents: rows });
      } catch {
        res.json({ incidents: [] });
      }
    });
  });
}
