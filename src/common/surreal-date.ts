/**
 * A datetime column as an ISO string, whatever shape the driver handed
 * back. surrealdb 2.2 returns its own DateTime object where 1.x returned
 * a string, and every `row.validFrom.slice(0, 10)` written against the old
 * shape threw `slice is not a function` — the nightly dreams job failed
 * whole on the first competing pair (found on a local stand, 2026-10-29).
 */
export function isoString(v: unknown): string {
  if (typeof v === 'string') return v;
  if (v instanceof Date) return v.toISOString();
  if (v && typeof (v as { toDate?: unknown }).toDate === 'function') {
    return (v as { toDate: () => Date }).toDate().toISOString();
  }
  if (v && typeof (v as { toISOString?: unknown }).toISOString === 'function') {
    return (v as { toISOString: () => string }).toISOString();
  }
  return String(v ?? '');
}

/** The UTC calendar day of a datetime column ("YYYY-MM-DD"). */
export function isoDay(v: unknown): string {
  return isoString(v).slice(0, 10);
}

/*
 * The three below were private `toIso` / `isoOf` copies in the services
 * that now import them (#1002). Each keeps its own answer for a missing or
 * unparsable value — they differ on purpose, so they are three helpers,
 * not one with a mode.
 */

/**
 * A timestamp as ISO; throws RangeError on an unparsable one, as
 * `Date.prototype.toISOString` does. For columns the schema guarantees.
 */
export function isoInstant(v: Date | string | number): string {
  return v instanceof Date ? v.toISOString() : new Date(v).toISOString();
}

/** A timestamp as ISO, or null when it is absent or unparsable. */
export function isoOrNull(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const d = new Date(v as string | number | Date);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/**
 * A connector-supplied timestamp as ISO, or the current instant when the
 * source sent none or an unparsable one.
 */
export function isoOrNow(v: string | undefined): string {
  if (v) {
    const d = new Date(v);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  return new Date().toISOString();
}
