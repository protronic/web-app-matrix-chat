/** The part of Web Crypto the sign-in needs; `globalThis.crypto` in browsers and Node. */
export type CryptoLike = Pick<Crypto, 'getRandomValues'> & {subtle: Pick<SubtleCrypto, 'digest'>};

function base64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Random text of unreserved URL characters from `byteLength` random bytes. */
export function randomToken(crypto: CryptoLike, byteLength: number): string {
  return base64Url(crypto.getRandomValues(new Uint8Array(byteLength)));
}

/** PKCE code verifier (RFC 7636): 43 characters from 32 random bytes. */
export function createCodeVerifier(crypto: CryptoLike): string {
  return randomToken(crypto, 32);
}

/** PKCE code challenge for the method S256: BASE64URL(SHA-256(verifier)). */
export async function createCodeChallenge(crypto: CryptoLike, verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return base64Url(new Uint8Array(digest));
}

/** Value of `state`: ties the answer of the sign-in window to this attempt. */
export function createState(crypto: CryptoLike): string {
  return randomToken(crypto, 16);
}

/** Checks the id format used for Matrix devices: ten capital letters. */
export function isDeviceId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Z]{10}$/.test(value);
}

/**
 * Id for the Matrix device of a new session: ten capital letters, like the
 * ids homeservers hand out. It is an identifier, not a secret.
 */
export function createDeviceId(crypto: CryptoLike): string {
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  return Array.from(bytes, (byte) => String.fromCharCode(65 + (byte % 26))).join('');
}
