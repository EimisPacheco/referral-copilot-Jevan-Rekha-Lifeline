import { Card, CardContent, Button } from '@databricks/appkit-ui/react';
import { useEffect, useState } from 'react';
import { MapPin, Phone, RefreshCw, Star, Check } from 'lucide-react';
import { listSaved, updateSaved, type SavedItem } from '../lib/shortlist';

const STATUSES: SavedItem['status'][] = ['candidate', 'contacted', 'referred', 'rejected'];

const STATUS_STYLE: Record<string, string> = {
  candidate: 'bg-muted text-muted-foreground',
  contacted: 'bg-amber-500/15 text-amber-700',
  referred: 'bg-green-500/15 text-green-700',
  rejected: 'bg-red-500/15 text-red-700',
};

export function SavedPage() {
  const [items, setItems] = useState<SavedItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [savingNote, setSavingNote] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    try {
      const rows = await listSaved();
      setItems(rows);
      setNotes(Object.fromEntries(rows.map((r) => [r.facility_id, r.note ?? ''])));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void load(); }, []);

  const setStatus = async (it: SavedItem, status: SavedItem['status']) => {
    setItems((prev) => prev.map((p) => (p.facility_id === it.facility_id ? { ...p, status } : p)));
    await updateSaved(it.facility_id, { status: status ?? undefined });
  };

  const saveNote = async (it: SavedItem) => {
    setSavingNote(it.facility_id);
    try {
      await updateSaved(it.facility_id, { note: notes[it.facility_id] ?? '' });
      setItems((prev) => prev.map((p) => (p.facility_id === it.facility_id ? { ...p, note: notes[it.facility_id] ?? '' } : p)));
    } finally {
      setSavingNote(null);
    }
  };

  return (
    <div className="max-w-3xl w-full mx-auto flex flex-col flex-1 min-h-0">
      <div className="flex items-center justify-between gap-2 mb-3 shrink-0">
        <div>
          <h2 className="text-xl sm:text-2xl font-bold text-foreground flex items-center gap-2">
            <Star className="h-5 w-5 text-primary" /> Saved referrals
          </h2>
          <p className="text-muted-foreground text-sm hidden sm:block">
            Your shortlist — set a decision and add notes. Everything here is saved to the lakehouse.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={() => void load()} className="shrink-0">
          <RefreshCw className="h-3.5 w-3.5 mr-1" /> Refresh
        </Button>
      </div>

      <div className="flex-1 overflow-y-auto space-y-3 pr-1">
        {loading && <p className="text-sm text-muted-foreground">Loading…</p>}
        {!loading && items.length === 0 && (
          <Card><CardContent className="py-8 text-center text-sm text-muted-foreground">
            No saved facilities yet. On the <b>Chat</b> tab, tap <span className="inline-flex items-center gap-0.5"><Star className="h-3 w-3" />Save</span> on any result.
          </CardContent></Card>
        )}
        {items.map((it) => (
          <Card key={it.facility_id} className="shadow-sm">
            <CardContent className="py-3 space-y-2">
              <div className="flex items-baseline justify-between gap-2">
                <span className="font-medium text-sm">{it.name}</span>
                {it.distance_km != null && (
                  <span className="text-xs text-muted-foreground inline-flex items-center gap-1 shrink-0">
                    <MapPin className="h-3 w-3" />{it.distance_km} km
                  </span>
                )}
              </div>
              {(it.city || it.state) && (
                <p className="text-xs text-muted-foreground">{[it.city, it.state].filter(Boolean).join(', ')}</p>
              )}
              {it.match_reason && <p className="text-xs text-muted-foreground"><span className="text-foreground font-medium">Why: </span>{it.match_reason}</p>}

              {/* Review decision (override / status) */}
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-xs text-muted-foreground mr-1">Decision:</span>
                {STATUSES.map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => void setStatus(it, s)}
                    className={`text-[11px] rounded-full px-2 py-0.5 capitalize border transition-colors ${
                      it.status === s ? STATUS_STYLE[s as string] + ' border-transparent font-semibold' : 'border-input text-muted-foreground hover:bg-muted'
                    }`}
                  >
                    {s}
                  </button>
                ))}
              </div>

              {/* Note */}
              <div className="flex items-end gap-2">
                <textarea
                  value={notes[it.facility_id] ?? ''}
                  onChange={(e) => setNotes((n) => ({ ...n, [it.facility_id]: e.target.value }))}
                  placeholder="Add a note (e.g. 'called — has dialysis chair free Tue')"
                  rows={2}
                  className="flex-1 rounded-md border px-2 py-1.5 text-xs resize-none"
                />
                <Button size="sm" variant="outline" onClick={() => void saveNote(it)} disabled={savingNote === it.facility_id}>
                  {savingNote === it.facility_id ? '…' : <><Check className="h-3.5 w-3.5 mr-1" />Note</>}
                </Button>
              </div>

              {it.official_phone && (
                <a href={`tel:${it.official_phone}`} className="text-xs inline-flex items-center gap-1 text-primary underline underline-offset-4">
                  <Phone className="h-3 w-3" />{it.official_phone}
                </a>
              )}
            </CardContent>
          </Card>
        ))}
      </div>
    </div>
  );
}
