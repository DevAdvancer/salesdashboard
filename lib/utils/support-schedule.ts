import { DEFAULT_DISPLAY_TIME_ZONE } from "@/lib/utils/display-time-zone";

export function supportWallTime(date: Date, timeZone: string): string {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  });
  const parts = Object.fromEntries(
    formatter.formatToParts(date).map(({ type, value }) => [type, value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

export function isValidSupportDateTime(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
  if (!match) return false;

  const [, year, month, day, hour, minute] = match.map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day, hour, minute));
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day &&
    parsed.getUTCHours() === hour &&
    parsed.getUTCMinutes() === minute
  );
}

// The picker supplies calendar fields without an offset. Try the offsets on
// either side of a possible DST change, choosing the first repeated minute.
// A skipped minute has no matching instant.
function resolveSchedule(value: string, timeZone: string): Date | null {
  if (!isValidSupportDateTime(value)) return null;
  const wall = Date.parse(value + "Z");
  for (const sample of [wall - 86_400_000, wall + 86_400_000]) {
    const offset = Date.parse(supportWallTime(new Date(sample), timeZone) + "Z") - sample;
    const candidate = new Date(wall - offset);
    if (supportWallTime(candidate, timeZone) === value) return candidate;
  }
  return null;
}

export function formatSupportSchedule(value: string, timeZone: string): string {
  if (!value) return "";
  const date = resolveSchedule(value, timeZone);
  if (!date) return "Invalid time";
  const day = date.toLocaleDateString("en-US", {
    timeZone, month: "short", day: "numeric", year: "numeric",
  });
  const time = date.toLocaleTimeString("en-US", {
    timeZone, hour: "numeric", minute: "2-digit", hour12: true, timeZoneName: "short",
  });
  return `${day} at ${time}`;
}

export function getMinimumSupportDateTime(now = new Date(), timeZone = DEFAULT_DISPLAY_TIME_ZONE): string {
  const nextMinute = new Date((Math.floor(now.getTime() / 60_000) + 1) * 60_000);
  return supportWallTime(nextMinute, timeZone);
}

export function isFutureSupportDateTime(value: string, now = new Date(), timeZone = DEFAULT_DISPLAY_TIME_ZONE): boolean {
  const date = resolveSchedule(value, timeZone);
  return date !== null && date > now;
}

export function getMinimumAssessmentDeadline(received: string, now = new Date(), timeZone = DEFAULT_DISPLAY_TIME_ZONE): string {
  const date = resolveSchedule(received, timeZone);
  if (!date || date <= now) return getMinimumSupportDateTime(now, timeZone);
  const next = getMinimumSupportDateTime(date, timeZone);
  // The repeated hour cannot be selected twice in a wall-clock picker.
  return next > received ? next : new Date(Date.parse(received + "Z") + 60_000).toISOString().slice(0, 16);
}
