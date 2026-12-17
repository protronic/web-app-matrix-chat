import {authErrorCode} from '../auth/errors';
import type {FetchLike} from '../auth/oidc';

/**
 * Hands out a usable access token; with the token a request was just refused
 * with, it renews that one (`createTokenSource` of the session).
 */
export type AccessTokenSource = (rejectedToken?: string) => Promise<string>;

export type AuthorizedFetchOptions = {
  fetch: FetchLike;
  homeserverUrl: string;
  accessToken: AccessTokenSource;
  /** Called when the session is gone and can't be renewed. */
  onSignedOut: () => void;
};

const unknownToken = () =>
  new Response(JSON.stringify({errcode: 'M_UNKNOWN_TOKEN', error: 'The session has ended'}), {
    status: 401,
    headers: {'Content-Type': 'application/json'},
  });

async function isUnknownToken(response: Response): Promise<boolean> {
  if (response.status !== 401) return false;
  try {
    const body = (await response.clone().json()) as {errcode?: unknown};
    return body.errcode === 'M_UNKNOWN_TOKEN';
  } catch {
    return false;
  }
}

/**
 * `fetch` for matrix-js-sdk. The SDK never holds the tokens of the session:
 * it is created with a placeholder, and this function puts the real access
 * token into the `Authorization` header of every authenticated request to the
 * homeserver. The token comes from the session, which renews it when it has
 * expired; a request refused with `M_UNKNOWN_TOKEN` is repeated once with a
 * renewed token. So the token can't show up in anything the SDK logs or
 * stores, and all tabs share one renewal.
 */
export function createAuthorizedFetch(options: AuthorizedFetchOptions): typeof globalThis.fetch {
  const base = `${options.homeserverUrl.replace(/\/+$/, '')}/`;

  async function token(rejectedToken?: string): Promise<string | Response> {
    try {
      return await options.accessToken(rejectedToken);
    } catch (error) {
      if (authErrorCode(error) === 'signed-out') {
        options.onSignedOut();
        // The SDK ends its work on this answer.
        return unknownToken();
      }
      // Like a failed request: the SDK tries again later.
      throw new TypeError('The homeserver could not be reached');
    }
  }

  return async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    // The SDK passes a plain object; `Headers` reads every form and lower-cases the names.
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((value, key) => {
      headers[key] = value;
    });
    if (!('authorization' in headers) || !url.startsWith(base)) return options.fetch(url, init);

    const send = (accessToken: string) =>
      options.fetch(url, {...init, headers: {...headers, authorization: `Bearer ${accessToken}`}});

    const first = await token();
    if (typeof first !== 'string') return first;
    const response = await send(first);
    if (!(await isUnknownToken(response))) return response;
    const renewed = await token(first);
    if (typeof renewed !== 'string') return renewed;
    return send(renewed);
  };
}
