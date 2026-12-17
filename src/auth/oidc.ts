import {AuthError} from './errors';

/**
 * Requests to the OIDC server of the homeserver (Tuwunel: `/_tuwunel/oidc/…`)
 * as plain functions. Tokens travel in request bodies and the `Authorization`
 * header only, never in an address or an error message.
 */

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/** What the sign-in needs from `GET /_matrix/client/v1/auth_metadata` (MSC2965). */
export type AuthMetadata = {
  authorizationEndpoint: string;
  tokenEndpoint: string;
  registrationEndpoint: string;
  /** Absent when the server offers no revocation. */
  revocationEndpoint?: string;
};

export type TokenSet = {
  accessToken: string;
  /** Absent when the server sent none; a refresh then keeps the previous one. */
  refreshToken?: string;
  /** Lifetime of the access token in seconds, absent when it does not expire. */
  expiresIn?: number;
  /** Granted scope; sent with the first tokens only. */
  scope?: string;
};

/** Scope for the whole client-server API (MSC2967, stable spelling). */
export const apiScope = 'urn:matrix:client:api:*';
/** Prefix of the scope that names the device of the session (MSC2967). */
export const deviceScopePrefix = 'urn:matrix:client:device:';

/** OAuth error code of an error answer, reduced to harmless characters. */
async function oauthErrorCode(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as {error?: unknown; errcode?: unknown};
    const code = typeof body.error === 'string' ? body.error : body.errcode;
    if (typeof code === 'string' && /^[\w.]{1,64}$/.test(code)) return code;
  } catch {
    // Not JSON: the status has to do.
  }
  return 'unknown';
}

async function request(
  fetchFn: FetchLike,
  what: string,
  url: string,
  init?: RequestInit,
): Promise<Response> {
  let response: Response;
  try {
    response = await fetchFn(url, init);
  } catch {
    // The message of the browser may contain the address; it is of no use to the user.
    throw new AuthError('unavailable', `${what}: the server could not be reached`);
  }
  if (response.ok) return response;
  const detail = `${what}: status ${response.status} (${await oauthErrorCode(response)})`;
  // Too many requests and server errors pass; anything else will not get better by itself.
  const temporary = response.status === 429 || response.status >= 500;
  throw new AuthError(temporary ? 'unavailable' : 'rejected', detail);
}

async function json(response: Response, what: string): Promise<Record<string, unknown>> {
  try {
    const body: unknown = await response.json();
    if (typeof body === 'object' && body !== null) return body as Record<string, unknown>;
  } catch {
    // Reported below.
  }
  throw new AuthError('rejected', `${what}: the answer is not a JSON object`);
}

function endpoint(values: Record<string, unknown>, key: string): string | undefined {
  const value = values[key];
  if (typeof value !== 'string') return undefined;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? value : undefined;
  } catch {
    return undefined;
  }
}

function form(values: Record<string, string>): RequestInit {
  return {
    method: 'POST',
    headers: {'Content-Type': 'application/x-www-form-urlencoded'},
    body: new URLSearchParams(values).toString(),
  };
}

/** Loads the endpoints of the OIDC server from the homeserver. */
export async function fetchAuthMetadata(
  fetchFn: FetchLike,
  homeserverUrl: string,
): Promise<AuthMetadata> {
  const what = 'auth metadata';
  const values = await json(
    await request(fetchFn, what, `${homeserverUrl}/_matrix/client/v1/auth_metadata`),
    what,
  );
  const authorizationEndpoint = endpoint(values, 'authorization_endpoint');
  const tokenEndpoint = endpoint(values, 'token_endpoint');
  const registrationEndpoint = endpoint(values, 'registration_endpoint');
  if (!authorizationEndpoint || !tokenEndpoint || !registrationEndpoint) {
    throw new AuthError('rejected', `${what}: an endpoint is missing`);
  }
  const methods = values.code_challenge_methods_supported;
  if (Array.isArray(methods) && !methods.includes('S256')) {
    throw new AuthError('rejected', `${what}: PKCE with S256 is not supported`);
  }
  const metadata: AuthMetadata = {authorizationEndpoint, tokenEndpoint, registrationEndpoint};
  const revocationEndpoint = endpoint(values, 'revocation_endpoint');
  if (revocationEndpoint) metadata.revocationEndpoint = revocationEndpoint;
  return metadata;
}

/**
 * Registers the app as a public client (RFC 7591, MSC2966) and returns its
 * `client_id`. Tuwunel derives the id from the metadata, so registering the
 * same values again yields the same id.
 */
export async function registerClient(
  fetchFn: FetchLike,
  registrationEndpoint: string,
  client: {name: string; redirectUri: string; clientUri?: string},
): Promise<string> {
  const what = 'client registration';
  const metadata: Record<string, unknown> = {
    client_name: client.name,
    redirect_uris: [client.redirectUri],
    application_type: 'web',
    token_endpoint_auth_method: 'none',
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
  };
  if (client.clientUri) metadata.client_uri = client.clientUri;
  const response = await request(fetchFn, what, registrationEndpoint, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(metadata),
  });
  const clientId = (await json(response, what)).client_id;
  if (typeof clientId !== 'string' || clientId === '') {
    throw new AuthError('rejected', `${what}: the answer has no client_id`);
  }
  return clientId;
}

/**
 * Address that starts the sign-in: authorization code with PKCE (S256). The
 * device id travels in the scope. The answer is requested in the fragment,
 * which browsers do not send to the server of the return page.
 */
export function buildAuthorizationUrl(request: {
  authorizationEndpoint: string;
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
  deviceId: string;
}): string {
  const url = new URL(request.authorizationEndpoint);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('response_mode', 'fragment');
  url.searchParams.set('client_id', request.clientId);
  url.searchParams.set('redirect_uri', request.redirectUri);
  url.searchParams.set('scope', `${apiScope} ${deviceScopePrefix}${request.deviceId}`);
  url.searchParams.set('state', request.state);
  url.searchParams.set('code_challenge', request.codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  return url.href;
}

async function tokens(response: Response, what: string): Promise<TokenSet> {
  const values = await json(response, what);
  if (typeof values.access_token !== 'string' || values.access_token === '') {
    throw new AuthError('rejected', `${what}: the answer has no access token`);
  }
  const result: TokenSet = {accessToken: values.access_token};
  if (typeof values.refresh_token === 'string' && values.refresh_token !== '') {
    result.refreshToken = values.refresh_token;
  }
  if (typeof values.expires_in === 'number' && values.expires_in > 0) {
    result.expiresIn = values.expires_in;
  }
  if (typeof values.scope === 'string') result.scope = values.scope;
  return result;
}

/** Exchanges the authorization code for the first tokens. */
export async function exchangeCode(
  fetchFn: FetchLike,
  tokenEndpoint: string,
  grant: {clientId: string; redirectUri: string; code: string; codeVerifier: string},
): Promise<TokenSet> {
  const what = 'token exchange';
  const response = await request(
    fetchFn,
    what,
    tokenEndpoint,
    form({
      grant_type: 'authorization_code',
      code: grant.code,
      redirect_uri: grant.redirectUri,
      client_id: grant.clientId,
      code_verifier: grant.codeVerifier,
    }),
  );
  return tokens(response, what);
}

/** Gets new tokens for a refresh token. Tuwunel answers with a new refresh token (rotation). */
export async function refreshTokens(
  fetchFn: FetchLike,
  tokenEndpoint: string,
  grant: {clientId: string; refreshToken: string},
): Promise<TokenSet> {
  const what = 'token refresh';
  const response = await request(
    fetchFn,
    what,
    tokenEndpoint,
    form({
      grant_type: 'refresh_token',
      refresh_token: grant.refreshToken,
      client_id: grant.clientId,
    }),
  );
  return tokens(response, what);
}

/**
 * Revokes an access token (RFC 7009, MSC4254); Tuwunel removes the device and
 * with it the refresh token. `keepalive` lets the request finish while the
 * page is being left.
 */
export async function revokeToken(
  fetchFn: FetchLike,
  revocationEndpoint: string,
  grant: {clientId: string; accessToken: string},
  options: {keepalive?: boolean} = {},
): Promise<void> {
  const init = form({
    token: grant.accessToken,
    token_type_hint: 'access_token',
    client_id: grant.clientId,
  });
  if (options.keepalive) init.keepalive = true;
  await request(fetchFn, 'token revocation', revocationEndpoint, init);
}

/** Asks the homeserver whose token this is: Matrix user id and device id. */
export async function whoAmI(
  fetchFn: FetchLike,
  homeserverUrl: string,
  accessToken: string,
): Promise<{userId: string; deviceId?: string}> {
  const what = 'whoami';
  const response = await request(fetchFn, what, `${homeserverUrl}/_matrix/client/v3/account/whoami`, {
    headers: {Authorization: `Bearer ${accessToken}`},
  });
  const values = await json(response, what);
  if (typeof values.user_id !== 'string' || values.user_id === '') {
    throw new AuthError('rejected', `${what}: the answer has no user id`);
  }
  const result: {userId: string; deviceId?: string} = {userId: values.user_id};
  if (typeof values.device_id === 'string' && values.device_id !== '') {
    result.deviceId = values.device_id;
  }
  return result;
}
