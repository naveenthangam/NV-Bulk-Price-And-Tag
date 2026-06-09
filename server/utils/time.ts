/**
 * Timezone helpers. Cloudflare Workers ship full ICU, so Intl handles IANA
 * timezones (including DST) without any library.
 */

/**
 * Convert a wall-clock time (e.g. "2026-06-15T09:00" as picked by the
 * merchant) interpreted in `timeZone` into a UTC epoch-ms timestamp.
 *
 * Two-pass algorithm: guess the offset at the naive UTC instant, apply it,
 * then re-check the offset at the corrected instant. The second pass fixes
 * conversions that land on a DST transition.
 */
export function zonedTimeToUtc(local: string, timeZone: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(local);
  if (!m) throw new Error(`Invalid datetime-local value: ${local}`);
  const [, y, mo, d, h, mi] = m;
  const utcGuess = Date.UTC(+y, +mo - 1, +d, +h, +mi);

  const offset1 = tzOffsetMs(utcGuess, timeZone);
  let ts = utcGuess - offset1;
  const offset2 = tzOffsetMs(ts, timeZone);
  if (offset1 !== offset2) ts = utcGuess - offset2;
  return ts;
}

/** Offset of `timeZone` from UTC (ms) at the given instant. */
function tzOffsetMs(ts: number, timeZone: string): number {
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const parts: Record<string, string> = {};
  for (const p of dtf.formatToParts(new Date(ts))) parts[p.type] = p.value;
  const asUtc = Date.UTC(
    +parts.year,
    +parts.month - 1,
    +parts.day,
    parts.hour === "24" ? 0 : +parts.hour,
    +parts.minute,
    +parts.second,
  );
  return asUtc - ts;
}

/** Format an epoch-ms timestamp in a timezone for display. */
export function formatInTz(ts: number | null | undefined, timeZone: string): string {
  if (!ts) return "—";
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone,
      dateStyle: "medium",
      timeStyle: "short",
    }).format(new Date(ts));
  } catch {
    return new Date(ts).toISOString();
  }
}

/** Current usage month key, e.g. "2026-06" (UTC). */
export function currentMonth(): string {
  const d = new Date();
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

export function isValidTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function tzNamePart(timeZone: string, kind: "short" | "long", at: Date): string {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: kind }).formatToParts(at);
  return parts.find((p) => p.type === "timeZoneName")?.value ?? "";
}

/**
 * Short timezone abbreviation for display, e.g. "IST", "CST", "UTC".
 *
 * Intl gives a clean abbreviation for some zones (CDT, EST, UTC) but an offset
 * for others ("GMT+5:30" for Asia/Kolkata). When it returns an offset, derive
 * the acronym from the long name instead ("India Standard Time" → "IST").
 */
export function timezoneAbbr(timeZone: string, at: Date = new Date()): string {
  try {
    const short = tzNamePart(timeZone, "short", at);
    if (/^[A-Za-z]{2,5}$/.test(short)) return short; // already an abbreviation
    const long = tzNamePart(timeZone, "long", at);
    const acronym = long
      .split(/\s+/)
      .map((w) => w[0])
      .filter((c) => c >= "A" && c <= "Z")
      .join("");
    return acronym.length >= 2 ? acronym : short || timeZone;
  } catch {
    return timeZone;
  }
}

/** Full timezone name, e.g. "India Standard Time". */
export function timezoneLongName(timeZone: string, at: Date = new Date()): string {
  try {
    return tzNamePart(timeZone, "long", at) || timeZone;
  } catch {
    return timeZone;
  }
}

/** Human label combining the long name and abbreviation, e.g. "India Standard Time (IST)". */
export function timezoneLabel(timeZone: string): string {
  const abbr = timezoneAbbr(timeZone);
  const long = timezoneLongName(timeZone);
  return abbr && abbr !== long ? `${long} (${abbr})` : long || timeZone;
}

// `timezoneOptions` (the old picker list) was removed: schedules now follow the
// store's Shopify timezone, so there's no longer a timezone dropdown to populate.
