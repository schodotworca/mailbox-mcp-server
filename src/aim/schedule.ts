const warsaw = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/Warsaw",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  hourCycle: "h23",
});

/** Most recent daily 07:00 Warsaw slot, independent of server timezone and DST. */
export function latestDueSlot(now: Date): string {
  if (!Number.isFinite(now.getTime())) throw new Error("Invalid schedule time");
  const parts = Object.fromEntries(
    warsaw.formatToParts(now).map(p => [p.type, p.value]),
  );
  const day = `${parts.year}-${parts.month}-${parts.day}`;
  if (Number(parts.hour) >= 7) return day;
  // Subtract a calendar day in UTC, not 24 hours from the local instant.
  const previous = new Date(`${day}T12:00:00Z`);
  previous.setUTCDate(previous.getUTCDate() - 1);
  return previous.toISOString().slice(0, 10);
}

/** This plans a run only; the worker must separately use its durable message checkpoint. */
export function scheduledSlot(
  now: Date,
  activatedAt: Date,
  lastSuccessfulSlot?: string,
): string | null {
  if (!Number.isFinite(activatedAt.getTime()))
    throw new Error("Invalid activation time");
  if (now < activatedAt) return null;
  const due = latestDueSlot(now);
  const activationDay = Object.fromEntries(
    warsaw.formatToParts(activatedAt).map(p => [p.type, p.value]),
  );
  const firstDay = `${activationDay.year}-${activationDay.month}-${activationDay.day}`;
  if (due < firstDay || (lastSuccessfulSlot && due <= lastSuccessfulSlot))
    return null;
  return due;
}
