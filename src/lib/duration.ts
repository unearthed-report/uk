/** Durations in plain English. No imports, so the browser, Node and the Worker can all use it. */
const HOUR = 3_600;
const DAY = 86_400;

const WORDS = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
const count = (n: number, unit: string) => (n === 1 ? `a${unit === 'hour' ? 'n' : ''} ${unit}` : `${WORDS[n] ?? n} ${unit}s`);

/** Plain English for a duration in seconds: "two hours", "a week", "120 days", "a year". */
export function describeDuration(seconds: number): string {
  if (seconds % (365 * DAY) === 0) return count(seconds / (365 * DAY), 'year');
  if (seconds % (7 * DAY) === 0 && seconds / (7 * DAY) <= 4) return count(seconds / (7 * DAY), 'week');
  if (seconds % DAY === 0) return count(seconds / DAY, 'day');
  if (seconds % HOUR === 0) return count(seconds / HOUR, 'hour');
  return count(Math.round(seconds / 60), 'minute');
}
