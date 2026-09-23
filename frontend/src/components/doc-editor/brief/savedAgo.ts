// frontend/src/components/doc-editor/brief/savedAgo.ts
//
// The editor head's save receipt while nothing is in flight (R3.2): the last
// save the server recorded, in words — "Saved just now", "Saved 3 hours ago".

export function savedAgoLabel(updatedAt: string | number | Date, now: number = Date.now()): string | undefined {
  const at = new Date(updatedAt).getTime();
  if (!Number.isFinite(at)) return undefined;
  const mins = Math.floor((now - at) / 60000);
  if (mins < 1) return 'Saved just now';
  if (mins < 60) return `Saved ${mins} minute${mins === 1 ? '' : 's'} ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `Saved ${hours} hour${hours === 1 ? '' : 's'} ago`;
  const days = Math.floor(hours / 24);
  return `Saved ${days} day${days === 1 ? '' : 's'} ago`;
}
