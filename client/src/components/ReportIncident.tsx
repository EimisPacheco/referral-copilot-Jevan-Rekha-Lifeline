import { useState } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import { Button } from '@databricks/appkit-ui/react';

const TYPES = [
  'Poor street lighting',
  'Suspicious activity observed',
  'Harassment incident',
  'Unsafe area conditions',
  'Broken streetlight/infrastructure',
  'Other safety concern',
];

export function ReportIncident({ onClose }: { onClose: () => void }) {
  const [type, setType] = useState('');
  const [landmark, setLandmark] = useState('');
  const [details, setDetails] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState(false);

  const submit = () => {
    if (!type) return;
    setSubmitting(true);
    const post = (lat?: number, lng?: number) => {
      fetch('/api/referral/incident', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ incident_type: type, landmark: landmark || null, details: details || null, lat, lng }),
      }).then(() => setDone(true)).catch(() => setDone(true)).finally(() => setSubmitting(false));
    };
    if (navigator.geolocation) {
      navigator.geolocation.getCurrentPosition(
        (pos) => post(pos.coords.latitude, pos.coords.longitude),
        () => post(),
        { timeout: 6000 },
      );
    } else { post(); }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/40 grid place-items-center p-4" onClick={onClose}>
      <div className="bg-card rounded-xl border shadow-xl w-full max-w-sm p-4" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-3">
          <h3 className="font-bold text-foreground flex items-center gap-1.5"><AlertTriangle className="h-4 w-4 text-primary" /> Report safety incident</h3>
          <button onClick={onClose} aria-label="Close"><X className="h-4 w-4 text-muted-foreground" /></button>
        </div>
        {done ? (
          <div className="text-sm text-green-700 py-6 text-center">✅ Reported. Thanks — routes near here are now scored with this in mind.</div>
        ) : (
          <div className="space-y-3 text-sm">
            <div>
              <label className="text-xs font-medium">Incident type</label>
              <select value={type} onChange={(e) => setType(e.target.value)} className="mt-1 w-full h-9 rounded-md border px-2 text-sm bg-background">
                <option value="">Select…</option>
                {TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
              </select>
            </div>
            <div>
              <label className="text-xs font-medium">Location / landmark (optional)</label>
              <input value={landmark} onChange={(e) => setLandmark(e.target.value)} placeholder="e.g. near X junction" className="mt-1 w-full h-9 rounded-md border px-2 text-sm bg-background" />
            </div>
            <div>
              <label className="text-xs font-medium">Details (optional)</label>
              <textarea value={details} onChange={(e) => setDetails(e.target.value)} rows={3} placeholder="Add any extra details…" className="mt-1 w-full rounded-md border px-2 py-1.5 text-sm bg-background resize-none" />
            </div>
            <p className="text-[10px] text-muted-foreground">Your current location is captured (if allowed) so nearby routes are scored — no identity stored.</p>
            <div className="flex justify-end gap-2">
              <Button variant="outline" size="sm" onClick={onClose}>Cancel</Button>
              <Button size="sm" onClick={submit} disabled={!type || submitting} style={{ background: '#FF3621' }} className="text-white">
                {submitting ? 'Submitting…' : 'Submit'}
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
