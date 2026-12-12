/** Time-zone helpers. All timestamps are stored in UTC; doctors' working hours are local to their timezone. */
function tzOffsetMs(date: Date, timeZone: string): number {
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const p = Object.fromEntries(dtf.formatToParts(date).map((x) => [x.type, x.value]));
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

/** Convert a local wall-clock time (YYYY-MM-DD + minutes after midnight) in a zone to a UTC Date. */
export function zonedToUtc(dateStr: string, minutes: number, timeZone: string): Date {
  const [y, m, d] = dateStr.split("-").map(Number);
  const guess = Date.UTC(y, m - 1, d, Math.floor(minutes / 60), minutes % 60);
  let utc = guess - tzOffsetMs(new Date(guess), timeZone);
  utc = guess - tzOffsetMs(new Date(utc), timeZone);
  return new Date(utc);
}

/** Local date (YYYY-MM-DD), minutes after midnight and weekday (0=Sun) for a UTC instant in a zone. */
export function utcToZoned(date: Date, timeZone: string) {
  const local = new Date(date.getTime() + tzOffsetMs(date, timeZone));
  const dateStr = local.toISOString().slice(0, 10);
  return { dateStr, minutes: local.getUTCHours() * 60 + local.getUTCMinutes(), weekday: local.getUTCDay() };
}

export function startOfDayUtc(d = new Date()) {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}
export function addDays(d: Date, n: number) {
  return new Date(d.getTime() + n * 86400000);
}
