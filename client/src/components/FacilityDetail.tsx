import { useEffect, useState } from 'react';
import { ArrowLeft, ShieldCheck, MapPinned, Database, MessageSquareQuote, ThumbsUp, ThumbsDown, ChevronDown, Navigation, Zap, Route as RouteIcon, BadgeCheck } from 'lucide-react';
import { Map3D } from './Map3D';

type Tier = 'strong' | 'partial' | 'weak' | 'suspicious' | 'none';
interface Track1Item { key: string; label: string; tier: Tier; evidence: string | null; evidences?: string[] }
interface Track2 { city: string; total: number; perCap: { key: string; label: string; withStrong: number; verdict: string }[] }
interface Track4Field { label: string; value: string | null; present: boolean }
interface Track4 { completeness: number; missing: string[]; suspicious: string[]; counts: { capabilities: number; specialties: number; procedures: number }; fields?: Track4Field[] }
interface Profile {
  facility_id: string; name: string; facility_type: string | null; city: string | null; state: string | null;
  verified?: boolean; verified_source?: string | null;
  track1: Track1Item[]; track2: Track2 | null; track4: Track4;
}
interface PlaceInfo { available: boolean; openNow?: boolean | null; rating?: number | null; ratingCount?: number | null }
interface ReviewsInfo {
  available: boolean;
  sentiment?: 'positive' | 'negative' | 'mixed' | 'neutral';
  summary?: string; positives?: string[]; negatives?: string[];
  rating?: number | null; ratingCount?: number | null; reviewCount?: number;
}
interface RouteInfo {
  available: boolean; distanceKm?: number; durationMin?: number;
  helpPoints?: number; safetyScore?: number; classification?: 'safe' | 'moderate' | 'risky';
  path?: { lat: number; lng: number }[]; tags?: string[]; mapsUrl: string;
}
interface RoutesResp { from?: { lat: number; lng: number }; to?: { lat: number; lng: number }; fastest?: RouteInfo; safest?: RouteInfo; all?: RouteInfo[] }
const SAFE_CLS: Record<string, string> = {
  safe: 'bg-green-100 text-green-800',
  moderate: 'bg-amber-100 text-amber-800',
  risky: 'bg-red-100 text-red-800',
};
// one distinct colour per alternative, reused on the list + 3D map
const ROUTE_COLORS = ['#2563eb', '#16a34a', '#f59e0b', '#7c3aed', '#ef4444'];
const SENT_CLS: Record<string, string> = {
  positive: 'bg-green-100 text-green-800 border-green-300',
  negative: 'bg-red-100 text-red-800 border-red-300',
  mixed: 'bg-amber-100 text-amber-800 border-amber-300',
  neutral: 'bg-muted text-muted-foreground border-input',
};

const TIER: Record<Tier, { label: string; cls: string }> = {
  strong: { label: 'Strong evidence', cls: 'bg-green-100 text-green-800 border-green-300' },
  partial: { label: 'Partial evidence', cls: 'bg-amber-100 text-amber-800 border-amber-300' },
  weak: { label: 'Weak — text only', cls: 'bg-orange-100 text-orange-800 border-orange-300' },
  suspicious: { label: 'Suspicious', cls: 'bg-red-100 text-red-800 border-red-300' },
  none: { label: 'No claim', cls: 'bg-muted text-muted-foreground border-input' },
};
const VERDICT_CLS: Record<string, string> = {
  'desert (no strong evidence)': 'text-red-600',
  'thin coverage': 'text-amber-600',
  covered: 'text-green-600',
};

export function FacilityDetail({ facilityId, onClose }: { facilityId: string; onClose: () => void }) {
  // Drill chain: clicking a facility inside Track 2 pushes onto the stack;
  // Back pops (or closes the panel when at the root).
  const [stack, setStack] = useState<string[]>([facilityId]);
  const current = stack[stack.length - 1];
  useEffect(() => { setStack([facilityId]); }, [facilityId]);

  const [p, setP] = useState<Profile | null>(null);
  const [place, setPlace] = useState<PlaceInfo | null>(null);
  const [reviews, setReviews] = useState<ReviewsInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [routes, setRoutes] = useState<RoutesResp | null>(null);
  const [routesLoading, setRoutesLoading] = useState(false);
  const [usedGps, setUsedGps] = useState(true);
  const [coverOpen, setCoverOpen] = useState<string | null>(null);
  const [coverData, setCoverData] = useState<Record<string, { facility_id: string; name: string; beds: number | null }[]>>({});
  const [t4open, setT4open] = useState(false);

  const toggleCoverage = (capKey: string) => {
    if (coverOpen === capKey) { setCoverOpen(null); return; }
    setCoverOpen(capKey);
    if (!coverData[capKey] && p?.track2?.city) {
      fetch(`/api/referral/coverage?city=${encodeURIComponent(p.track2.city)}&cap=${capKey}`)
        .then((r) => r.json())
        .then((d: { facilities: { facility_id: string; name: string; beds: number | null }[] }) =>
          setCoverData((prev) => ({ ...prev, [capKey]: d.facilities ?? [] })))
        .catch(() => undefined);
    }
  };

  const getDirections = () => {
    setRoutesLoading(true);
    const go = (qs: string, gps: boolean) => {
      fetch(`/api/referral/facility/${current}/routes${qs}`)
        .then((r) => r.json())
        .then((d: RoutesResp) => { setRoutes(d); setUsedGps(gps); })
        .catch(() => undefined)
        .finally(() => setRoutesLoading(false));
    };
    if (navigator.geolocation) {
      navigator.geolocation.getCurrentPosition(
        (pos) => go(`?fromLat=${pos.coords.latitude}&fromLng=${pos.coords.longitude}`, true),
        () => go('', false),
        { timeout: 8000 },
      );
    } else { go('', false); }
  };

  useEffect(() => {
    let cancelled = false;
    setLoading(true); setReviews(null); setRoutes(null); setRoutesLoading(false);
    setCoverOpen(null); setCoverData({}); setT4open(false); setExpanded(null);
    Promise.all([
      fetch(`/api/referral/facility/${current}/profile`).then((r) => r.json()),
      fetch(`/api/referral/places/${current}`).then((r) => r.json()).catch(() => null),
    ]).then(([prof, pl]: [Profile, PlaceInfo | null]) => {
      if (cancelled) return;
      setP(prof); setPlace(pl); setLoading(false);
    }).catch(() => { if (!cancelled) setLoading(false); });
    // Patient voice loads independently (LLM call is slower).
    fetch(`/api/referral/facility/${current}/reviews`).then((r) => r.json())
      .then((rv: ReviewsInfo) => { if (!cancelled) setReviews(rv); })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [current]);

  return (
    <div className="absolute inset-0 bg-background z-20 flex flex-col">
      <div className="flex items-center gap-2 px-1 py-2 border-b shrink-0">
        <button onClick={() => (stack.length > 1 ? setStack(stack.slice(0, -1)) : onClose())} className="inline-flex items-center gap-1 text-sm text-primary hover:underline">
          <ArrowLeft className="h-4 w-4" /> {stack.length > 1 ? 'Back' : 'Back to list'}
        </button>
        {stack.length > 1 && <span className="text-xs text-muted-foreground">· drilled {stack.length - 1} level{stack.length > 2 ? 's' : ''} deep</span>}
      </div>

      <div className="flex-1 overflow-y-auto p-1 space-y-4">
        {loading && <p className="text-sm text-muted-foreground p-4">Loading trust profile…</p>}
        {!loading && p && (
          <>
            <div>
              <h3 className="text-lg font-bold text-foreground flex items-center gap-1.5 flex-wrap">
                {p.name}
                {p.verified && (
                  <span className="inline-flex items-center gap-0.5 rounded-full bg-green-100 text-green-800 px-1.5 py-0.5 text-[10px] font-semibold">
                    <BadgeCheck className="h-3 w-3" /> Verified{p.verified_source ? ` · ${p.verified_source}` : ''}
                  </span>
                )}
              </h3>
              <p className="text-xs text-muted-foreground capitalize">
                {p.facility_type ?? 'facility'} · {p.city}, {p.state}
                {place?.available && place.rating != null && <span className="text-amber-600"> · ★ {place.rating} ({place.ratingCount})</span>}
                {place?.available && place.openNow != null && (
                  <span className={place.openNow ? 'text-green-600' : 'text-red-600'}> · {place.openNow ? '● Open now' : '● Closed'} (Google)</span>
                )}
              </p>
            </div>

            {/* Track 1 — Facility Trust Desk */}
            <section>
              <h4 className="text-sm font-semibold flex items-center gap-1.5 mb-2"><ShieldCheck className="h-4 w-4 text-primary" /> Capability trust <span className="text-xs font-normal text-muted-foreground">· Facility Trust Desk · Track 1</span></h4>
              <div className="grid grid-cols-2 gap-2">
                {p.track1.map((t) => {
                  const open = expanded === t.key;
                  return (
                    <button
                      key={t.key}
                      type="button"
                      onClick={() => t.evidence && setExpanded(open ? null : t.key)}
                      className={`text-left rounded-md border px-2 py-1.5 ${TIER[t.tier].cls} ${t.evidence ? 'cursor-pointer' : 'cursor-default'}`}
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold">{t.label}</span>
                        <span className="text-[10px] flex items-center gap-0.5">
                          {TIER[t.tier].label}
                          {t.evidence && <ChevronDown className={`h-3 w-3 transition-transform ${open ? 'rotate-180' : ''}`} />}
                        </span>
                      </div>
                      {t.evidence && !open && (
                        <p className="text-[10px] mt-0.5 opacity-80 line-clamp-2">Evidence: “{t.evidence}”</p>
                      )}
                      {open && (
                        <ul className="text-[10px] mt-1 opacity-90 list-disc pl-3 space-y-0.5">
                          {(t.evidences && t.evidences.length > 0 ? t.evidences : t.evidence ? [t.evidence] : []).map((ev, i) => (
                            <li key={i}>{ev}</li>
                          ))}
                        </ul>
                      )}
                    </button>
                  );
                })}
              </div>
            </section>

            {/* Track 2 — Medical Desert Planner */}
            {p.track2 && (
              <section>
                <h4 className="text-sm font-semibold flex items-center gap-1.5 mb-2"><MapPinned className="h-4 w-4 text-primary" /> Area coverage <span className="text-xs font-normal text-muted-foreground">· Medical Desert Planner · Track 2 · {p.track2.city} ({p.track2.total} facilities)</span></h4>
                <div className="space-y-1">
                  {p.track2.perCap.map((c) => {
                    const open = coverOpen === c.key;
                    const list = coverData[c.key];
                    return (
                      <div key={c.key} className="border-b py-1">
                        <button type="button" onClick={() => toggleCoverage(c.key)} className="w-full flex items-center justify-between text-xs hover:text-primary">
                          <span className="text-foreground flex items-center gap-1">
                            <ChevronDown className={`h-3 w-3 transition-transform ${open ? 'rotate-180' : ''}`} />{c.label}
                          </span>
                          <span className="text-muted-foreground">{c.withStrong} with strong evidence · <span className={VERDICT_CLS[c.verdict] ?? ''}>{c.verdict}</span></span>
                        </button>
                        {open && (
                          <div className="pl-4 pt-1 text-[11px] max-h-40 overflow-y-auto">
                            {list === undefined ? <span className="text-muted-foreground">loading…</span>
                              : list.length === 0 ? <span className="text-muted-foreground">no facilities with strong evidence here</span>
                              : <ul className="space-y-0.5">{list.map((fc) => (
                                  <li key={fc.facility_id}>
                                    <button type="button" onClick={() => setStack((s) => [...s, fc.facility_id])} className="text-left text-primary hover:underline">
                                      {fc.name}{fc.beds ? ` · ${fc.beds} beds` : ''}
                                    </button>
                                  </li>
                                ))}</ul>}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </section>
            )}

            {/* Track 4 — Data Readiness Desk */}
            <section>
              <h4 className="text-sm font-semibold flex items-center gap-1.5 mb-2"><Database className="h-4 w-4 text-primary" /> Data readiness <span className="text-xs font-normal text-muted-foreground">· Data Readiness Desk · Track 4</span></h4>
              <div className="text-xs space-y-2">
                <div className="flex items-center gap-2">
                  <span className="font-medium">Completeness</span>
                  <div className="flex-1 h-2 rounded-full bg-muted overflow-hidden">
                    <div className="h-full bg-primary" style={{ width: `${p.track4.completeness}%` }} />
                  </div>
                  <span className="tabular-nums">{p.track4.completeness}%</span>
                </div>
                <p className="text-muted-foreground">
                  {p.track4.counts.capabilities} capabilities · {p.track4.counts.specialties} specialties · {p.track4.counts.procedures} procedures
                </p>
                {p.track4.missing.length > 0 && (
                  <div>
                    <span className="text-muted-foreground">Missing fields: </span>
                    {p.track4.missing.map((m) => <span key={m} className="inline-block rounded-full bg-muted px-1.5 py-0.5 mr-1 mb-1">{m}</span>)}
                  </div>
                )}
                {p.track4.suspicious.length > 0 && (
                  <ul className="list-disc pl-4 text-red-600">
                    {p.track4.suspicious.map((s, i) => <li key={i}>{s}</li>)}
                  </ul>
                )}
                {p.track4.missing.length === 0 && p.track4.suspicious.length === 0 && (
                  <p className="text-green-600">No contradictions or sparse critical fields detected.</p>
                )}
                {(p.track4.fields?.length ?? 0) > 0 && (
                  <div>
                    <button type="button" onClick={() => setT4open(!t4open)} className="text-primary inline-flex items-center gap-1">
                      <ChevronDown className={`h-3 w-3 transition-transform ${t4open ? 'rotate-180' : ''}`} /> {t4open ? 'Hide' : 'Show'} field-by-field
                    </button>
                    {t4open && (
                      <table className="w-full mt-1">
                        <tbody>
                          {(p.track4.fields ?? []).map((fld) => (
                            <tr key={fld.label} className="border-b last:border-0">
                              <td className="py-0.5 pr-2 text-muted-foreground align-top">{fld.label}</td>
                              <td className="py-0.5 break-all">{fld.present ? <span className="text-foreground">{fld.value}</span> : <span className="text-red-600">missing</span>}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </div>
                )}
              </div>
            </section>

            {/* Patient voice — Google reviews + sentiment, corroborating T1/T2 */}
            <section>
              <h4 className="text-sm font-semibold flex items-center gap-1.5 mb-2"><MessageSquareQuote className="h-4 w-4 text-primary" /> Patient voice <span className="text-xs font-normal text-muted-foreground">· Google reviews + sentiment</span></h4>
              {reviews === null && <p className="text-xs text-muted-foreground">Analyzing patient reviews…</p>}
              {reviews && !reviews.available && <p className="text-xs text-muted-foreground">No patient reviews available on Google for this facility.</p>}
              {reviews && reviews.available && (
                <div className="space-y-2 text-xs">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`rounded-full border px-2 py-0.5 capitalize font-medium ${SENT_CLS[reviews.sentiment ?? 'neutral']}`}>{reviews.sentiment}</span>
                    {reviews.rating != null && <span className="text-amber-600">★ {reviews.rating} ({reviews.ratingCount})</span>}
                    <span className="text-muted-foreground">from {reviews.reviewCount} reviews</span>
                  </div>
                  {reviews.summary && <p className="text-muted-foreground italic">{reviews.summary}</p>}
                  {(reviews.positives ?? []).length > 0 && (
                    <div>
                      <p className="font-medium text-green-700 flex items-center gap-1"><ThumbsUp className="h-3 w-3" /> What patients praise</p>
                      <ul className="list-disc pl-5 text-foreground/80">{(reviews.positives ?? []).map((s, i) => <li key={i}>{s}</li>)}</ul>
                    </div>
                  )}
                  {(reviews.negatives ?? []).length > 0 && (
                    <div>
                      <p className="font-medium text-red-700 flex items-center gap-1"><ThumbsDown className="h-3 w-3" /> What patients complain about</p>
                      <ul className="list-disc pl-5 text-foreground/80">{(reviews.negatives ?? []).map((s, i) => <li key={i}>{s}</li>)}</ul>
                    </div>
                  )}
                  <p className="text-[10px] text-muted-foreground">Lived experience — corroborates or challenges the capability claims above.</p>
                </div>
              )}
            </section>

            {/* Getting there — fastest + calmer routes */}
            <section>
              <h4 className="text-sm font-semibold flex items-center gap-1.5 mb-2"><Navigation className="h-4 w-4 text-primary" /> Getting there</h4>
              {!routes ? (
                <button onClick={getDirections} disabled={routesLoading}
                  className="text-xs rounded-md border px-3 py-1.5 text-primary hover:bg-primary/5 disabled:opacity-60">
                  {routesLoading ? 'Locating you…' : 'Get directions from my location'}
                </button>
              ) : (
                <div className="space-y-2 text-xs">
                  {!usedGps && <p className="text-muted-foreground">Using the dataset’s central location (GPS not shared).</p>}
                  {(() => {
                    const alts: RouteInfo[] = routes.all && routes.all.length ? routes.all : ([routes.fastest, routes.safest].filter(Boolean) as RouteInfo[]);
                    const lines = alts.map((r, i) => ({ r, i })).filter(({ r }) => r.path && r.path.length)
                      .map(({ r, i }) => ({ path: r.path as { lat: number; lng: number }[], color: ROUTE_COLORS[i % ROUTE_COLORS.length] }));
                    return (
                      <>
                        {alts.length === 1 && <p className="text-[10px] text-muted-foreground">Only one road route exists between these points.</p>}
                        {alts.map((r, i) => (
                          <div key={i} className="rounded-md border px-2 py-1.5 space-y-1">
                            <div className="flex items-center justify-between gap-2">
                              <span className="flex items-center gap-1.5 min-w-0 flex-wrap">
                                <span className="inline-block w-4 h-1.5 rounded-full shrink-0" style={{ background: ROUTE_COLORS[i % ROUTE_COLORS.length] }} />
                                <span className="font-medium text-foreground">Route {i + 1}</span>
                                {r.tags?.includes('fastest') && <span className="inline-flex items-center gap-0.5 text-blue-600"><Zap className="h-3 w-3" />fastest</span>}
                                {r.tags?.includes('safest') && <span className="inline-flex items-center gap-0.5 text-green-600"><RouteIcon className="h-3 w-3" />safest</span>}
                              </span>
                              {r.safetyScore != null && (
                                <span className={`shrink-0 rounded-full px-1.5 py-0.5 capitalize ${SAFE_CLS[r.classification ?? 'moderate']}`}>{r.safetyScore}/100 · {r.classification}</span>
                              )}
                            </div>
                            <div className="flex items-center justify-between text-muted-foreground">
                              <span>{r.distanceKm != null ? `${r.distanceKm} km · ${r.durationMin} min` : '—'}{r.helpPoints != null ? ` · ${r.helpPoints} help points` : ''}</span>
                              <a href={r.mapsUrl} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline shrink-0">Open in Maps ↗</a>
                            </div>
                          </div>
                        ))}
                        <p className="text-[10px] text-muted-foreground">Safety score = density of hospitals/medical help-points along the route + time of day. No crime/accident data.</p>
                        {routes.from && routes.to && lines.length > 0 && (
                          <div className="mt-1">
                            <Map3D
                              origin={{ lat: routes.from.lat, lng: routes.from.lng, label: 'You' }}
                              dest={{ lat: routes.to.lat, lng: routes.to.lng, label: p.name }}
                              routeLines={lines}
                            />
                            <div className="text-[10px] mt-0.5 flex flex-wrap gap-x-2">
                              {alts.map((r, i) => (
                                <span key={i} style={{ color: ROUTE_COLORS[i % ROUTE_COLORS.length] }}>━ Route {i + 1}{r.tags && r.tags.length ? ` (${r.tags.join('/')})` : ''}</span>
                              ))}
                            </div>
                          </div>
                        )}
                      </>
                    );
                  })()}
                </div>
              )}
            </section>
          </>
        )}
      </div>
    </div>
  );
}
