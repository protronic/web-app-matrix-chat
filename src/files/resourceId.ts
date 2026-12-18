const MAX_RESOURCE_ID_LENGTH = 256;
const MAX_FILE_NAME_LENGTH = 255;
const resourceIdCharacters = /^[A-Za-z0-9$!._-]+$/;

/** Checks the conservative, ASCII-only form of an OpenCloud resource id. */
export function isResourceId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_RESOURCE_ID_LENGTH &&
    value.includes('$') &&
    resourceIdCharacters.test(value)
  );
}

function hasForbiddenNameCharacters(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (
      code <= 0x1f ||
      (code >= 0x7f && code <= 0x9f) ||
      code === 0x2028 ||
      code === 0x2029
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Returns a safe file name, or null for a value that cannot be used in a reference.
 * Empty names and names containing line breaks or control characters are rejected.
 * Names are limited to 255 UTF-16 code units. Invalid characters are rejected before
 * truncation; a truncation never leaves half of a surrogate pair behind.
 */
export function checkedFileName(value: unknown): string | null {
  if (typeof value !== 'string' || value.length === 0 || hasForbiddenNameCharacters(value)) {
    return null;
  }
  if (value.length <= MAX_FILE_NAME_LENGTH) return value;

  let end = MAX_FILE_NAME_LENGTH;
  const last = value.charCodeAt(end - 1);
  const next = value.charCodeAt(end);
  if (last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
    end--;
  }
  return value.slice(0, end);
}
