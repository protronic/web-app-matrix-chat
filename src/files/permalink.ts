/**
 * Permanent OpenCloud links have the form `<baseUrl>/f/<resourceId>`.
 * A file card never opens an address taken from a message: it always rebuilds
 * the address from our own base URL and the checked id.
 */
import type {FileReference} from './reference';
import {checkedFileName, isResourceId} from './resourceId';

export type ResourceLike = {
  id: string;
  name: string;
  isFolder: boolean;
  privateLink?: string;
};

type ParsedAddress = {
  url: URL;
  authority: string;
  rawPath: string;
};

/** Builds the permanent OpenCloud address without encoding the safe resource-id characters. */
export function permanentLink(baseUrl: string, id: string): string {
  // OpenCloud emits `$` and `!` raw in this path segment. Keep every valid id
  // exactly as OpenCloud shows it, but do not let an invalid id add URL syntax.
  const encodedId = encodeURIComponent(id)
    .replace(/%24/gi, '$')
    .replace(/%21/gi, '!');
  return `${baseUrl.replace(/\/+$/, '')}/f/${encodedId}`;
}

function validPercentEncoding(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    if (value[index] !== '%') continue;
    if (!/^[0-9a-fA-F]{2}$/.test(value.slice(index + 1, index + 3))) return false;
    index += 2;
  }
  return true;
}

function rawAddressParts(value: string): {authority: string; rawPath: string} | null {
  const match = /^https?:\/\/([^\/?#]*)([^?#]*)/i.exec(value);
  if (match === null || match[1] === '') return null;
  return {authority: match[1], rawPath: match[2]};
}

function hasNormalizedPathSegments(rawPath: string): boolean {
  for (const segment of rawPath.split('/')) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      return true;
    }
    // URL would remove dot segments and treat backslashes as separators. Encoded
    // separators must not become a second path segment after our check either.
    if (
      decoded === '.' ||
      decoded === '..' ||
      decoded.includes('/') ||
      decoded.includes('\\')
    ) {
      return true;
    }
  }
  return false;
}

function hasForbiddenUrlCharacters(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (
      code <= 0x20 ||
      (code >= 0x7f && code <= 0x9f) ||
      code === 0x2028 ||
      code === 0x2029 ||
      value[index] === '\\'
    ) {
      return true;
    }
  }
  return false;
}

/** Parses only absolute HTTP(S) addresses and retains the raw path for security checks. */
function parseAddress(value: unknown): ParsedAddress | null {
  if (typeof value !== 'string' || !/^https?:\/\/[^\/?#]/i.test(value)) return null;
  // Do not let the URL parser strip controls or turn backslashes into separators.
  if (hasForbiddenUrlCharacters(value) || /\s/.test(value) || !validPercentEncoding(value)) {
    return null;
  }

  const parts = rawAddressParts(value);
  if (parts === null || parts.authority.includes('@') || hasNormalizedPathSegments(parts.rawPath)) {
    return null;
  }

  try {
    const url = new URL(value);
    if (
      (url.protocol !== 'http:' && url.protocol !== 'https:') ||
      url.hostname === '' ||
      url.username !== '' ||
      url.password !== ''
    ) {
      return null;
    }
    return {url, ...parts};
  } catch {
    return null;
  }
}

function basePath(url: URL): string {
  return url.pathname.replace(/\/+$/, '');
}

/**
 * Returns the resource id when href is a permanent link of this OpenCloud.
 * Query and fragment are intentionally ignored. Never throws for untrusted input.
 */
export function recognizePermanentLink(baseUrl: string, href: string): string | null {
  try {
    const base = parseAddress(baseUrl);
    const candidate = parseAddress(href);
    if (base === null || candidate === null || base.url.origin !== candidate.url.origin) {
      return null;
    }

    const prefix = `${basePath(base.url)}/f/`;
    const path = candidate.url.pathname;
    if (!path.startsWith(prefix)) return null;
    const segment = path.slice(prefix.length);
    if (segment === '' || segment.includes('/')) return null;

    let id: string;
    try {
      id = decodeURIComponent(segment);
    } catch {
      return null;
    }
    return isResourceId(id) ? id : null;
  } catch {
    return null;
  }
}

/**
 * Makes a reference from the narrow resource shape supplied by OpenCloud.
 * A private link is only a source of an id after it has been checked against our
 * own base address; an invalid or foreign private link falls back to resource.id.
 */
export function referenceFromResource(
  baseUrl: string,
  resource: ResourceLike,
): FileReference | null {
  try {
    if (typeof resource !== 'object' || resource === null || Array.isArray(resource)) {
      return null;
    }
    const resourceName = resource.name;
    const isFolder = resource.isFolder;
    const privateLink = resource.privateLink;
    const resourceId = resource.id;
    const name = checkedFileName(resourceName);
    if (name === null || typeof isFolder !== 'boolean') return null;

    const fromPrivateLink =
      typeof privateLink === 'string' ? recognizePermanentLink(baseUrl, privateLink) : null;
    const id = fromPrivateLink ?? (isResourceId(resourceId) ? resourceId : null);
    if (id === null) return null;

    return {id, name, kind: isFolder ? 'folder' : 'file'};
  } catch {
    return null;
  }
}
