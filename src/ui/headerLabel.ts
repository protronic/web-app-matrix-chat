/** Text shown in the header badge; the accessible label always uses the real count. */
export function formatHeaderCount(total: number): string {
  return total > 99 ? '99+' : String(total);
}
