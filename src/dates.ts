const LOCAL_DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?)?$/;

export function assertTimeZone(timeZone: string): string {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
  } catch {
    throw new Error(`Invalid time zone "${timeZone}". Use an IANA name such as Europe/Berlin.`);
  }
  return timeZone;
}

// Normalizes user input ("2026-12-24", "2026-12-24 18:00", "2026-12-24T18:00:30") to local "YYYY-MM-DDTHH:mm:ss".
export function normalizeLocalDateTime(value: string, endOfDay = false): string {
  const match = LOCAL_DATE_TIME.exec(value.trim());
  if (!match) {
    throw new Error(`Invalid date "${value}". Use local time as YYYY-MM-DD or YYYY-MM-DDTHH:mm.`);
  }
  const [, y, mo, d, h, mi, s] = match;
  const hasTime = h !== undefined;
  const result = `${y}-${mo}-${d}T${hasTime ? h : endOfDay ? "23" : "00"}:${hasTime ? mi : endOfDay ? "59" : "00"}:${
    s ?? (endOfDay && !hasTime ? "59" : "00")
  }`;
  const check = new Date(`${result}Z`);
  if (Number.isNaN(check.getTime()) || check.toISOString().slice(0, 19) !== result) {
    throw new Error(`Invalid date "${value}".`);
  }
  return result;
}

// Converts a FamilyWall date (local string, ISO with offset, or epoch millis) to local wall time in timeZone.
export function toLocalWallTime(raw: unknown, timeZone: string): string | null {
  if (raw === undefined || raw === null || raw === "") return null;
  if (typeof raw === "string") {
    const local = LOCAL_DATE_TIME.exec(raw.trim());
    if (local) return normalizeLocalDateTime(raw);
  }
  const instant =
    typeof raw === "number" || (typeof raw === "string" && /^\d{11,}$/.test(raw))
      ? new Date(Number(raw))
      : typeof raw === "string"
        ? new Date(raw)
        : null;
  if (!instant || Number.isNaN(instant.getTime())) return null;
  return formatInZone(instant, timeZone);
}

export function formatInZone(instant: Date, timeZone: string): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(instant)
      .map((p) => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}`;
}

export function addDays(localDateTime: string, days: number): string {
  const date = new Date(`${localDateTime}Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 19);
}
