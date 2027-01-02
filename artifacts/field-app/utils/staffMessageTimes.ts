const DAY_MS = 86_400_000;

function startOfLocalDay(value: Date): number {
  return new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
}

/** Today shows the clock time, the next six days show relative days, older events show the date. */
export function formatStaffMessageEvent(iso: string, now = new Date()): string {
  const event = new Date(iso);
  if (Number.isNaN(event.getTime())) return '';
  const days = Math.round((startOfLocalDay(now) - startOfLocalDay(event)) / DAY_MS);
  if (days === 0) {
    return event.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  }
  if (days >= 1 && days < 7) {
    return days === 1 ? '1 day ago' : `${days} days ago`;
  }
  return event.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

export function staffMessageTimeLine(createdAt: string, seenAt?: string | null, now = new Date()): string {
  const sent = `sent ${formatStaffMessageEvent(createdAt, now)}`;
  if (!seenAt) return sent;
  return `${sent} · seen ${formatStaffMessageEvent(seenAt, now)}`;
}
