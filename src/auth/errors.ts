/**
 * Why signing in or keeping the session failed. The view maps the code to a
 * text for the user.
 */
export type AuthErrorCode =
  /** The browser did not open the sign-in window. */
  | 'popup-blocked'
  /** The user closed the sign-in window before it returned. */
  | 'popup-closed'
  /** The sign-in window did not return in time. */
  | 'timeout'
  /** The answer of the sign-in window does not belong to this attempt. */
  | 'state-mismatch'
  /** The user or the server refused the sign-in. */
  | 'denied'
  /** The server answered, but refused the request or sent something unusable. */
  | 'rejected'
  /** The server could not be reached or failed; trying again later may work. */
  | 'unavailable'
  /** There is no session (any more). */
  | 'signed-out';

/**
 * Error of the sign-in. The message is for logs and never carries tokens,
 * codes or anything else a server sent besides its short OAuth error code.
 */
export class AuthError extends Error {
  readonly code: AuthErrorCode;

  constructor(code: AuthErrorCode, message: string) {
    super(message);
    this.name = 'AuthError';
    this.code = code;
  }
}

/** The code of an error of the sign-in, `'rejected'` for anything unexpected. */
export function authErrorCode(error: unknown): AuthErrorCode {
  return error instanceof AuthError ? error.code : 'rejected';
}
