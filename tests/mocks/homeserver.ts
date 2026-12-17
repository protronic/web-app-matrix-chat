import {createHash} from 'node:crypto';

/**
 * Mocked Matrix homeserver with the OIDC server of Tuwunel 2.1.1, as far as the
 * sign-in of the app uses it: auth metadata, client registration,
 * authorization (redirects at once with a code, there is no login page),
 * token (code and refresh, rotating), revocation and whoami. The rules follow
 * the source of Tuwunel (src/api/oidc/). Unit tests use it as `fetch`, the
 * harness answers the requests of the browser with it.
 */

export type MockRequest = {
  method: string;
  url: string;
  headers?: Record<string, string>;
  body?: string | null;
};

export type MockResponse = {
  status: number;
  headers: Record<string, string>;
  body: string;
};

export type MockHomeserverOptions = {
  /** Base address, without a trailing slash. */
  baseUrl: string;
  /** Matrix user every sign-in ends up as. */
  userId?: string;
  /** Lifetime of access tokens in seconds. */
  expiresIn?: number;
  /**
   * Tuwunel registers `https` redirect URIs only (web clients). The harness
   * page has no certificate, so its mock accepts `http` on the own machine.
   */
  allowLoopbackHttp?: boolean;
};

type Device = {userId: string; deviceId: string; accessToken: string; refreshToken: string};
type Code = {
  clientId: string;
  redirectUri: string;
  scope: string;
  challenge: string;
};

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type',
};

const deviceScopes = ['urn:matrix:client:device:', 'urn:matrix:org.matrix.msc2967.client:device:'];
const apiScopes = ['urn:matrix:client:api:', 'urn:matrix:org.matrix.msc2967.client:api:'];

const sha256Base64Url = (text: string) => createHash('sha256').update(text).digest('base64url');

function isLoopback(url: URL): boolean {
  return ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
}

export function createMockHomeserver(options: MockHomeserverOptions) {
  const baseUrl = options.baseUrl;
  const userId = options.userId ?? '@alice:matrix.example.org';
  const oidc = `${baseUrl}/_tuwunel/oidc`;

  const clients = new Map<string, {redirectUris: string[]}>();
  const codes = new Map<string, Code>();
  const devices: Device[] = [];
  const spentRefreshTokens = new Set<string>();
  /** Every request, for assertions: method, address and body. */
  const requests: MockRequest[] = [];
  /** Answers queued by tests for the next request to a path (`/token`, …). */
  const failures = new Map<string, MockResponse>();
  let counter = 0;

  const json = (status: number, body: unknown): MockResponse => ({
    status,
    headers: {...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store'},
    body: JSON.stringify(body),
  });
  const oauthError = (status: number, error: string, description: string) =>
    json(status, {error, error_description: description});

  function register(request: MockRequest): MockResponse {
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(request.body ?? '') as Record<string, unknown>;
    } catch {
      return oauthError(400, 'invalid_client_metadata', 'not JSON');
    }
    const redirectUris = body.redirect_uris;
    if (!Array.isArray(redirectUris) || redirectUris.length === 0) {
      return oauthError(400, 'invalid_redirect_uri', 'redirect_uris must not be empty');
    }
    let clientHost: string | undefined;
    if (body.client_uri !== undefined) {
      let clientUri: URL | undefined;
      try {
        clientUri = new URL(String(body.client_uri));
      } catch {
        // Refused below.
      }
      if (clientUri?.protocol !== 'https:' || clientUri.username !== '') {
        return oauthError(
          400,
          'invalid_client_metadata',
          'client_uri must be an https URL with a host and no userinfo',
        );
      }
      clientHost = clientUri.hostname;
    }
    for (const uri of redirectUris as unknown[]) {
      let url: URL;
      try {
        url = new URL(String(uri));
      } catch {
        return oauthError(400, 'invalid_redirect_uri', 'redirect_uri is not a valid URI');
      }
      if (url.hash !== '' || String(uri).includes('#')) {
        return oauthError(400, 'invalid_redirect_uri', 'redirect_uri must not contain a fragment');
      }
      const loopbackHttp = url.protocol === 'http:' && isLoopback(url) && options.allowLoopbackHttp;
      if (url.protocol !== 'https:' && !loopbackHttp) {
        return oauthError(
          400,
          'invalid_redirect_uri',
          'redirect_uri scheme is not permitted for this application_type',
        );
      }
      const sharesHost =
        clientHost === undefined ||
        url.hostname === clientHost ||
        url.hostname.endsWith(`.${clientHost}`);
      if (!sharesHost) {
        return oauthError(
          400,
          'invalid_redirect_uri',
          'redirect_uri host must share the client_uri host',
        );
      }
    }
    const grantTypes = body.grant_types;
    if (
      Array.isArray(grantTypes) &&
      !(grantTypes.includes('authorization_code') && grantTypes.includes('refresh_token'))
    ) {
      return oauthError(400, 'invalid_client_metadata', 'grant_types are incomplete');
    }
    // Like Tuwunel: the id is a hash of the metadata, the same metadata gets the same id.
    const clientId = sha256Base64Url(JSON.stringify(body));
    clients.set(clientId, {redirectUris: redirectUris.map(String)});
    return json(201, {client_id: clientId, redirect_uris: redirectUris});
  }

  /**
   * The authorization endpoint. Returns the address the browser is sent to:
   * the redirect URI with `code` and `state`, in the query or the fragment.
   */
  function authorize(address: string): {location: string} | {error: MockResponse} {
    const params = new URL(address).searchParams;
    const fail = (message: string) => ({
      error: json(400, {errcode: 'M_INVALID_PARAM', error: message}),
    });
    if (params.get('response_type') !== 'code') return fail('Only response_type=code is supported');
    const mode = params.get('response_mode') ?? 'query';
    if (mode !== 'query' && mode !== 'fragment') return fail('Unsupported response_mode');
    const challenge = params.get('code_challenge');
    if (!challenge) return fail('code_challenge is required (PKCE with S256)');
    if (params.get('code_challenge_method') !== 'S256') {
      return fail('Only code_challenge_method=S256 is supported');
    }
    const clientId = params.get('client_id') ?? '';
    const redirectUri = params.get('redirect_uri') ?? '';
    const client = clients.get(clientId);
    if (!client) return {error: json(404, {errcode: 'M_NOT_FOUND', error: 'Unknown client_id'})};
    if (!client.redirectUris.includes(redirectUri)) {
      return fail('redirect_uri not registered for this client');
    }

    const code = `mock-code-${++counter}`;
    codes.set(code, {clientId, redirectUri, scope: params.get('scope') ?? '', challenge});
    const answer = new URLSearchParams({code});
    const state = params.get('state');
    if (state !== null) answer.set('state', state);
    const target = new URL(redirectUri);
    if (mode === 'fragment') target.hash = answer.toString();
    else for (const [key, value] of answer) target.searchParams.append(key, value);
    return {location: target.href};
  }

  function issue(device: Device): MockResponse {
    device.accessToken = `mock-access-${++counter}`;
    device.refreshToken = `mock-refresh-${++counter}`;
    return json(200, {
      access_token: device.accessToken,
      refresh_token: device.refreshToken,
      token_type: 'Bearer',
      expires_in: options.expiresIn ?? 3600,
    });
  }

  function token(request: MockRequest): MockResponse {
    const form = new URLSearchParams(request.body ?? '');
    const invalidGrant = (description: string) => oauthError(400, 'invalid_grant', description);

    if (form.get('grant_type') === 'authorization_code') {
      const code = codes.get(form.get('code') ?? '');
      // A code works once.
      codes.delete(form.get('code') ?? '');
      if (!code) return invalidGrant('Invalid or expired authorization code');
      if (code.clientId !== form.get('client_id')) return invalidGrant('client_id mismatch');
      if (code.redirectUri !== form.get('redirect_uri')) {
        return invalidGrant('redirect_uri mismatch');
      }
      const verifier = form.get('code_verifier') ?? '';
      if (!/^[A-Za-z0-9\-._~]{43,128}$/.test(verifier)) {
        return invalidGrant('code_verifier must be 43-128 characters');
      }
      if (sha256Base64Url(verifier) !== code.challenge) {
        return invalidGrant('PKCE verification failed');
      }

      const scopes = code.scope.split(/\s+/).filter(Boolean);
      const granted = scopes.filter(
        (scope) =>
          scope === 'openid' ||
          [...deviceScopes, ...apiScopes].some((prefix) => scope.startsWith(prefix)),
      );
      const deviceScope = granted.find((scope) => deviceScopes.some((p) => scope.startsWith(p)));
      const deviceId = deviceScope
        ? deviceScope.slice(deviceScopes.find((p) => deviceScope.startsWith(p)).length)
        : `MOCKDEVICE${++counter}`;
      // Signing in again with the id of a device replaces that device.
      const existing = devices.findIndex((device) => device.deviceId === deviceId);
      if (existing !== -1) devices.splice(existing, 1);
      const device: Device = {userId, deviceId, accessToken: '', refreshToken: ''};
      devices.push(device);
      const response = issue(device);
      const body = JSON.parse(response.body) as Record<string, unknown>;
      body.scope = deviceScope
        ? granted.join(' ')
        : [...granted, `${deviceScopes[0]}${deviceId}`].join(' ');
      return {...response, body: JSON.stringify(body)};
    }

    if (form.get('grant_type') === 'refresh_token') {
      const presented = form.get('refresh_token') ?? '';
      const device = devices.find((candidate) => candidate.refreshToken === presented);
      if (!device) {
        // Tuwunel has a short grace period for a spent token; the mock has none.
        return invalidGrant(
          spentRefreshTokens.has(presented)
            ? 'Refresh token has already been used.'
            : 'Refresh token is unrecognized.',
        );
      }
      spentRefreshTokens.add(presented);
      return issue(device);
    }

    return oauthError(400, 'unsupported_grant_type', 'Unsupported grant_type');
  }

  function revoke(request: MockRequest): MockResponse {
    const presented = new URLSearchParams(request.body ?? '').get('token');
    if (!presented) return oauthError(400, 'invalid_request', 'token parameter is required');
    // Like Tuwunel: the device goes, and an unknown token is no error (RFC 7009).
    const index = devices.findIndex((device) => device.accessToken === presented);
    if (index !== -1) devices.splice(index, 1);
    return {status: 200, headers: {...cors, 'Cache-Control': 'no-store'}, body: ''};
  }

  function whoami(request: MockRequest): MockResponse {
    const headers = request.headers ?? {};
    const name = Object.keys(headers).find((key) => key.toLowerCase() === 'authorization');
    const presented = name ? headers[name].replace(/^Bearer /, '') : '';
    const device = devices.find((candidate) => candidate.accessToken === presented);
    if (!device) return json(401, {errcode: 'M_UNKNOWN_TOKEN', error: 'Unknown access token'});
    return json(200, {user_id: device.userId, device_id: device.deviceId, is_guest: false});
  }

  function handle(request: MockRequest): MockResponse {
    requests.push(request);
    const url = new URL(request.url);
    if (!request.url.startsWith(`${baseUrl}/`)) {
      return json(404, {errcode: 'M_NOT_FOUND', error: 'Not the mocked homeserver'});
    }
    const path = url.pathname.slice(new URL(baseUrl).pathname.replace(/\/$/, '').length);
    if (request.method === 'OPTIONS') return {status: 204, headers: cors, body: ''};

    const failure = [...failures.keys()].find((suffix) => path.endsWith(suffix));
    if (failure) {
      const response = failures.get(failure);
      failures.delete(failure);
      return response;
    }

    if (request.method === 'GET' && path === '/_matrix/client/v1/auth_metadata') {
      return json(200, {
        issuer: `${baseUrl}/`,
        authorization_endpoint: `${oidc}/authorize`,
        token_endpoint: `${oidc}/token`,
        registration_endpoint: `${oidc}/registration`,
        revocation_endpoint: `${oidc}/revoke`,
        response_types_supported: ['code'],
        response_modes_supported: ['query', 'fragment'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'],
      });
    }
    if (request.method === 'POST' && path === '/_tuwunel/oidc/registration') {
      return register(request);
    }
    if (request.method === 'GET' && path === '/_tuwunel/oidc/authorize') {
      const result = authorize(request.url);
      if ('error' in result) return result.error;
      return {status: 302, headers: {...cors, Location: result.location}, body: ''};
    }
    if (request.method === 'POST' && path === '/_tuwunel/oidc/token') return token(request);
    if (request.method === 'POST' && path === '/_tuwunel/oidc/revoke') return revoke(request);
    if (request.method === 'GET' && path === '/_matrix/client/v3/account/whoami') {
      return whoami(request);
    }
    return json(404, {errcode: 'M_UNRECOGNIZED', error: 'Unrecognized request'});
  }

  /** The mock as `fetch`. */
  async function fetchMock(input: string, init?: RequestInit): Promise<Response> {
    const response = handle({
      method: init?.method ?? 'GET',
      url: input,
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: typeof init?.body === 'string' ? init.body : null,
    });
    return new Response(response.status === 204 ? null : response.body, {
      status: response.status,
      headers: response.headers,
    });
  }

  return {
    baseUrl,
    userId,
    handle,
    fetch: fetchMock,
    authorize,
    requests,
    /** Devices (sessions) the server knows. */
    devices,
    clients,
    /** Makes the next request whose path ends with `pathSuffix` fail with this answer. */
    failNext(pathSuffix: string, status: number, body: unknown = {error: 'server_error'}) {
      failures.set(pathSuffix, json(status, body));
    },
    /** Forgets all registered clients, as if the server had lost them. */
    forgetClients() {
      clients.clear();
    },
  };
}

export type MockHomeserver = ReturnType<typeof createMockHomeserver>;
