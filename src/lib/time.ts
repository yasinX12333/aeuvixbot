/**
 * Time-zone helpers for Deployd's 7:00 AM America/New_York runway.
 *
 * All slot instants are computed from wall-clock ET, so DST transitions do not
 * drift the publish time. Everything else stays in `YYYY-MM-DD` date keys.
 */

export const DEPLOYD_TIME_ZONE = 'America/New_York';

export interface DateKeyParts {
  year: number;
  month: number;
  day: number;
}

const DATE_KEY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

export function parseDateKey(value: string): DateKeyParts | null {
  const match = DATE_KEY_PATTERN.exec(value);
  if (match === null) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return null;
  }
  return { year, month, day };
}

function zonedParts(instant: Date, timeZone: string): Record<string, number> {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const values: Record<string, number> = {};
  for (const part of formatter.formatToParts(instant)) {
    if (part.type === 'year' || part.type === 'month' || part.type === 'day') {
      values[part.type] = Number(part.value);
    } else if (part.type === 'hour' || part.type === 'minute' || part.type === 'second') {
      values[part.type] = Number(part.value);
    }
  }
  return values;
}

/** Wall-clock offset of `timeZone` at the supplied instant, in milliseconds. */
function zoneOffsetMs(utcMs: number, timeZone: string): number {
  const parts = zonedParts(new Date(utcMs), timeZone);
  const year = parts.year ?? 1970;
  const month = parts.month ?? 1;
  const day = parts.day ?? 1;
  const hour = parts.hour ?? 0;
  const minute = parts.minute ?? 0;
  const second = parts.second ?? 0;
  const asUtc = Date.UTC(year, month - 1, day, hour, minute, second);
  return asUtc - utcMs;
}

/** Today's calendar date in the workspace time zone, as `YYYY-MM-DD`. */
export function zonedDateKey(instant: Date, timeZone: string): string {
  const parts = zonedParts(instant, timeZone);
  const year = parts.year ?? 1970;
  const month = String(parts.month ?? 1).padStart(2, '0');
  const day = String(parts.day ?? 1).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function addDays(dateKey: string, days: number): string {
  const parts = parseDateKey(dateKey);
  if (parts === null) throw new Error(`Invalid date key: ${dateKey}`);
  const shifted = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + days));
  const year = shifted.getUTCFullYear();
  const month = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const day = String(shifted.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Converts `dateKey` at `hour:00` wall-clock in `timeZone` to a UTC ISO string.
 * The offset is resolved twice so DST boundaries land on the correct instant.
 */
export function zonedHourToUtc(dateKey: string, hour: number, timeZone: string): string {
  const parts = parseDateKey(dateKey);
  if (parts === null) throw new Error(`Invalid date key: ${dateKey}`);
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) {
    throw new Error(`Invalid hour: ${hour}`);
  }
  const target = Date.UTC(parts.year, parts.month - 1, parts.day, hour, 0, 0);
  const firstOffset = zoneOffsetMs(target, timeZone);
  let utcMs = target - firstOffset;
  const secondOffset = zoneOffsetMs(utcMs, timeZone);
  utcMs = target - secondOffset;
  return new Date(utcMs).toISOString();
}

export function weekdayShort(dateKey: string, timeZone: string): string {
  return new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short' }).format(
    new Date(`${dateKey}T12:00:00Z`),
  );
}

export function monthDayShort(dateKey: string, timeZone: string): string {
  return new Intl.DateTimeFormat('en-US', { timeZone, month: 'short', day: 'numeric' }).format(
    new Date(`${dateKey}T12:00:00Z`),
  );
}

export function etNowLabel(instant: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
    timeZoneName: 'short',
  }).format(instant);
}

export function isoNow(instant: Date = new Date()): string {
  return instant.toISOString().replace(/\.\d{3}Z$/, 'Z');
}
