/**
 * Joins member names without language-specific words. At most three names are
 * shown; the number of further members is appended as a neutral suffix.
 * `count` can include members for whom no name is available.
 */
export function formatRoomMemberNames(names: string[], count?: number): string {
  const cleaned = names.map((name) => name.trim()).filter((name) => name !== '');
  const total =
    count === undefined || !Number.isFinite(count)
      ? cleaned.length
      : Math.max(cleaned.length, Math.floor(count));
  const shown = cleaned.slice(0, 3);
  const remaining = Math.max(0, total - shown.length);
  const suffix = remaining > 0 ? `+${remaining}` : '';
  return [shown.join(', '), suffix].filter((part) => part !== '').join(' ');
}
