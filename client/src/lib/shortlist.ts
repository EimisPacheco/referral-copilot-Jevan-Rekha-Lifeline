// Client helpers for the shortlist OLTP write-path (persisted user actions:
// saved facilities, review-decision status, and free-text notes).
// A single default shortlist per user keeps the UX one-tap; the backend already
// scopes everything to a pseudonymised user id.

export interface SavedItem {
  facility_id: string;
  name: string;
  city: string | null;
  state: string | null;
  official_phone: string | null;
  status: 'candidate' | 'contacted' | 'referred' | 'rejected' | null;
  note: string | null;
  rank: number | null;
  distance_km: number | null;
  score: number | null;
  match_reason: string | null;
}

let cachedListId: string | null = null;

async function defaultListId(): Promise<string> {
  if (cachedListId) return cachedListId;
  const res = await fetch('/api/referral/shortlists');
  const lists = (await res.json()) as Array<{ shortlist_id: string }>;
  if (Array.isArray(lists) && lists.length > 0) {
    cachedListId = lists[0].shortlist_id;
    return cachedListId;
  }
  const created = await fetch('/api/referral/shortlists', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'My referrals' }),
  });
  const row = (await created.json()) as { shortlist_id: string };
  cachedListId = row.shortlist_id;
  return cachedListId;
}

export async function saveToShortlist(item: {
  facility_id: string;
  rank?: number;
  distance_km?: number;
  score?: number;
  match_reason?: string;
}): Promise<void> {
  const id = await defaultListId();
  await fetch(`/api/referral/shortlists/${id}/items`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(item),
  });
}

export async function listSaved(): Promise<SavedItem[]> {
  const id = await defaultListId();
  const res = await fetch(`/api/referral/shortlists/${id}/items`);
  if (!res.ok) return [];
  return (await res.json()) as SavedItem[];
}

export async function updateSaved(
  facilityId: string,
  patch: { status?: SavedItem['status']; note?: string },
): Promise<void> {
  const id = await defaultListId();
  await fetch(`/api/referral/shortlists/${id}/items/${encodeURIComponent(facilityId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
}
