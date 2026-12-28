/** Local wall-clock values for the browser's date and datetime-local fields. */
export function localDateInput(timestamp: number, withTime: boolean): string {
  const date = new Date(timestamp);
  const pad = (value: number) => String(value).padStart(2, '0');
  const day = `${String(date.getFullYear()).padStart(4, '0')}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  return withTime ? `${day}T${pad(date.getHours())}:${pad(date.getMinutes())}` : day;
}

/** Sync accepts nonnegative epoch milliseconds. The local date at epoch
 * zero can start before then, so check midnight for date-only controls. */
export function earliestLocalDateInput(withTime: boolean): string {
  const first = new Date(0);
  if (!withTime && first.setHours(0, 0, 0, 0) < 0) first.setDate(first.getDate() + 1);
  return localDateInput(first.getTime(), withTime);
}

export function parseLocalDateInput(value: string, withTime: boolean): number | null {
  // Browsers can include zero seconds even when the control has minute precision.
  const input = withTime ? value.replace(/(T\d{2}:\d{2}):00(?:\.0+)?$/, '$1') : value;
  const timestamp = new Date(withTime ? input : input + 'T00:00:00').getTime();
  if (!Number.isFinite(timestamp) || timestamp < 0) return null;
  // Date normalizes February 30 and times skipped by the daylight-saving
  // transition. Don't silently save a different day or hour.
  return localDateInput(timestamp, withTime) === input ? timestamp : null;
}
