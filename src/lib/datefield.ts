// Date and time typed as text in the UI language's order (11/28/2026 in English,
// 28.11.2026 in Turkish), turned into the "YYYY-MM-DDTHH:mm" local string a
// datetime-local input would give.

export type DatePart = "day" | "month" | "year";

/** Field order and separator of a locale's numeric date. */
export function dateShape(locale: string): { order: DatePart[]; sep: string } {
  const parts = new Intl.DateTimeFormat(locale, { year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(2026, 10, 28));
  const order = parts.map((p) => p.type).filter((x): x is DatePart => x === "day" || x === "month" || x === "year");
  const sep = parts.find((p) => p.type === "literal")?.value.trim() || "/";
  return order.length === 3 ? { order, sep } : { order: ["month", "day", "year"], sep: "/" };
}

const pad = (n: number, w = 2) => String(n).padStart(w, "0");

/** A calendar day as the locale writes it, padded: 03/07/2026, 07.03.2026. */
export function formatDay(y: number, m: number, d: number, locale: string): string {
  const { order, sep } = dateShape(locale);
  const v: Record<DatePart, string> = { year: pad(y, 4), month: pad(m), day: pad(d) };
  return order.map((p) => v[p]).join(sep);
}

/** The pattern for a placeholder, with the letters given for each part (DD, MM, YYYY). */
export function dayPattern(locale: string, letters: Record<DatePart, string>): string {
  const { order, sep } = dateShape(locale);
  return order.map((p) => letters[p]).join(sep);
}

/** A typed date in the locale's order; any non-digit separates. Null for anything that is not a real day. */
export function parseDay(text: string, locale: string): { y: number; m: number; d: number } | null {
  const bits = text.trim().split(/\D+/).filter(Boolean);
  if (bits.length !== 3) return null;
  const { order } = dateShape(locale);
  const v = {} as Record<DatePart, number>;
  order.forEach((p, i) => (v[p] = Number(bits[i])));
  if (bits[order.indexOf("year")].length !== 4) return null;
  const dt = new Date(v.year, v.month - 1, v.day);
  // Round trip: 30 Feb becomes 2 Mar, so it fails here.
  if (dt.getFullYear() !== v.year || dt.getMonth() !== v.month - 1 || dt.getDate() !== v.day) return null;
  return { y: v.year, m: v.month, d: v.day };
}

/** HH:MM (one-digit hours allowed), or null. */
export function parseClock(text: string): { h: number; min: number } | null {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(text.trim());
  return m ? { h: Number(m[1]), min: Number(m[2]) } : null;
}

/** "YYYY-MM-DDTHH:mm" from a typed date and time, or "" when either is invalid. */
export function localStamp(dateText: string, timeText: string, locale: string): string {
  const d = parseDay(dateText, locale);
  const c = parseClock(timeText);
  if (!d || !c) return "";
  return `${pad(d.y, 4)}-${pad(d.m)}-${pad(d.d)}T${pad(c.h)}:${pad(c.min)}`;
}

/** The typed date and time for a "YYYY-MM-DDTHH:mm" string. */
export function splitStamp(stamp: string, locale: string): { date: string; time: string } {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(stamp);
  if (!m) return { date: "", time: "" };
  return { date: formatDay(+m[1], +m[2], +m[3], locale), time: `${m[4]}:${m[5]}` };
}
