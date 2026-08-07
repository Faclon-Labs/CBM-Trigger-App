/** 60 → "1hr", 90 → "90min", 30 → "30min" — matches the Excel format. */
export function formatBuffer(minutes: number): string {
  return minutes >= 60 && minutes % 60 === 0 ? `${minutes / 60}hr` : `${minutes}min`
}
