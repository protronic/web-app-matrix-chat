/**
 * Times and dates of the chat. `locale` is the language of the interface,
 * `timeZone` the one of the browser unless a test sets it.
 */
export type FormatOptions = {
  locale?: string;
  timeZone?: string;
};

const dayMs = 24 * 60 * 60 * 1000;

function format(
  timestamp: number,
  {locale, timeZone}: FormatOptions,
  options: Intl.DateTimeFormatOptions,
): string {
  try {
    return new Intl.DateTimeFormat(locale, {...options, timeZone}).format(timestamp);
  } catch {
    // A language the browser does not know.
    return new Intl.DateTimeFormat(undefined, {...options, timeZone}).format(timestamp);
  }
}

/** Calendar day of a timestamp as `YYYY-MM-DD`; equal for two timestamps on the same day. */
export function dayKey(timestamp: number, timeZone?: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(timestamp);
  const value = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
  return `${value('year')}-${value('month')}-${value('day')}`;
}

/** Whether the timestamp is on the day of `now`, the day before, or neither. */
export function relativeDay(
  timestamp: number,
  now: number,
  timeZone?: string,
): 'today' | 'yesterday' | null {
  const day = dayKey(timestamp, timeZone);
  if (day === dayKey(now, timeZone)) return 'today';
  // Noon of today minus a day is yesterday, also when the clocks change.
  const [year, month, date] = dayKey(now, timeZone).split('-').map(Number);
  const yesterday = new Date(Date.UTC(year, month - 1, date, 12) - dayMs).toISOString().slice(0, 10);
  return day === yesterday ? 'yesterday' : null;
}

/** Time of day, for example `14:05`. */
export function formatTime(timestamp: number, options: FormatOptions = {}): string {
  return format(timestamp, options, {hour: '2-digit', minute: '2-digit'});
}

/** The whole date with the day of the week, for the divider between two days. */
export function formatDate(timestamp: number, options: FormatOptions = {}): string {
  return format(timestamp, options, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
}

/** Short date for the room list: day and month, with the year if it is not the one of `now`. */
export function formatShortDate(timestamp: number, now: number, options: FormatOptions = {}): string {
  const sameYear =
    dayKey(timestamp, options.timeZone).slice(0, 4) === dayKey(now, options.timeZone).slice(0, 4);
  return format(timestamp, options, {
    day: '2-digit',
    month: '2-digit',
    ...(sameYear ? {} : {year: 'numeric'}),
  });
}

/** Date and time in a form for machines (`datetime` of `<time>`). */
export function isoTime(timestamp: number): string {
  return new Date(timestamp).toISOString();
}
