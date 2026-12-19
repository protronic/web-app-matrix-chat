import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {runInNewContext} from 'node:vm';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {deviceIdsStorageKey, rememberedDeviceId} from '../../src/auth/deviceId';
import {AuthError} from '../../src/auth/errors';
import {clientStorageKey, signIn, type SignInRequest} from '../../src/auth/login';
import {
  apiScope,
  buildAuthorizationUrl,
  exchangeCode,
  fetchAuthMetadata,
  type FetchLike,
  registerClient,
} from '../../src/auth/oidc';
import {
  createCodeChallenge,
  createCodeVerifier,
  createDeviceId,
  createState,
  isDeviceId,
} from '../../src/auth/pkce';
import {callbackMessageType, type PopupWindow, waitForPopupAnswer} from '../../src/auth/popup';
import {
  type ChatSession,
  claimSession,
  createTokenSource,
  discardSession,
  followOwner,
  type KeyValueStorage,
  readSession,
  sessionStorageKey,
  writeSession,
} from '../../src/auth/session';
import {createMockHomeserver, type MockHomeserver} from '../mocks/homeserver';

const homeserverUrl = 'https://matrix.example.org';
const origin = 'https://cloud.example.org';
const redirectUri = `${origin}/assets/apps/matrix-chat/signin-callback.html`;

function memoryStorage(): KeyValueStorage & {values: Map<string, string>} {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, value),
    removeItem: (key) => void values.delete(key),
  };
}

type StoredDevice = {ownerId: string; homeserverUrl: string; deviceId: string};

function storedDevices(storage: ReturnType<typeof memoryStorage>): StoredDevice[] {
  return JSON.parse(storage.values.get(deviceIdsStorageKey) ?? '[]') as StoredDevice[];
}

type Listener = (event: MessageEvent) => void;

/** Stands for the own window: collects the listeners and delivers messages to them. */
function messageTarget() {
  const listeners = new Set<Listener>();
  return {
    listeners,
    addEventListener(_type: 'message', listener: Listener): void {
      listeners.add(listener);
    },
    removeEventListener(_type: 'message', listener: Listener): void {
      listeners.delete(listener);
    },
    deliver(message: {origin: string; source: unknown; data: unknown}) {
      for (const listener of [...listeners]) listener(message as MessageEvent);
    },
  };
}

type FakePopup = PopupWindow & {closed: boolean; visited: string[]};

/**
 * Stands for the popup: when it is sent to the authorization endpoint, the
 * mocked homeserver redirects to the return page, which answers the opener.
 * `tamper` changes that answer; an error page of the server leaves the popup
 * open, and the user closes it.
 */
function fakePopup(
  homeserver: MockHomeserver,
  target: ReturnType<typeof messageTarget>,
  tamper: (params: URLSearchParams) => void = () => {},
): FakePopup {
  const popup: FakePopup = {
    closed: false,
    visited: [],
    close() {
      popup.closed = true;
    },
    location: {
      get href() {
        return popup.visited.at(-1) ?? 'about:blank';
      },
      set href(address: string) {
        popup.visited.push(address);
        const result = homeserver.authorize(address);
        if ('error' in result) {
          popup.closed = true;
          return;
        }
        const returned = new URL(result.location);
        const params = new URLSearchParams(returned.hash.slice(1) || returned.search.slice(1));
        tamper(params);
        queueMicrotask(() => {
          target.deliver({
            origin,
            source: popup,
            data: {type: callbackMessageType, params: params.toString()},
          });
          popup.closed = true;
        });
      },
    },
  };
  return popup;
}

function setup(tamper?: (params: URLSearchParams) => void) {
  const homeserver = createMockHomeserver({baseUrl: homeserverUrl, expiresIn: 3600});
  const storage = memoryStorage();
  const target = messageTarget();
  let time = 1_000_000;
  const deps = {
    storage,
    fetch: homeserver.fetch as FetchLike,
    crypto: globalThis.crypto,
    now: () => time,
  };
  const request = (overrides: Partial<SignInRequest> = {}): SignInRequest => ({
    homeserverUrl,
    redirectUri,
    origin,
    ownerId: 'alice-id',
    clientName: 'OpenCloud Chat',
    popup: fakePopup(homeserver, target, tamper),
    target,
    ...overrides,
  });
  return {
    homeserver,
    storage,
    target,
    deps,
    request,
    advance: (ms: number) => {
      time += ms;
    },
    requestsTo: (suffix: string) =>
      homeserver.requests.filter((entry) => new URL(entry.url).pathname.endsWith(suffix)),
  };
}

/** One task at a time, like a Web Lock shared by the tabs. */
function sharedLock() {
  let last: Promise<unknown> = Promise.resolve();
  return <T>(task: () => Promise<T>): Promise<T> => {
    const run = last.then(task, task);
    last = run.catch(() => {});
    return run;
  };
}

afterEach(() => {
  vi.useRealTimers();
});

const failure = async (promise: Promise<unknown>): Promise<AuthError> => {
  const error: unknown = await promise.then(
    (): unknown => null,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(AuthError);
  return error as AuthError;
};

describe('PKCE and state', () => {
  it('creates a verifier of 43 unreserved characters, new each time', () => {
    const verifier = createCodeVerifier(globalThis.crypto);
    expect(verifier).toMatch(/^[A-Za-z0-9\-_]{43}$/);
    expect(createCodeVerifier(globalThis.crypto)).not.toBe(verifier);
  });

  it('derives the S256 challenge (example of RFC 7636, appendix B)', async () => {
    const challenge = await createCodeChallenge(
      globalThis.crypto,
      'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk',
    );
    expect(challenge).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
  });

  it('creates a random state and a device id of ten capital letters', () => {
    const state = createState(globalThis.crypto);
    expect(state).toMatch(/^[A-Za-z0-9\-_]{22}$/);
    expect(createState(globalThis.crypto)).not.toBe(state);
    expect(createDeviceId(globalThis.crypto)).toMatch(/^[A-Z]{10}$/);
  });
});

describe('remembered device ids', () => {
  it('reuses an id per owner and homeserver and keeps the other pairs', () => {
    const storage = memoryStorage();
    const first = rememberedDeviceId(storage, globalThis.crypto, 'alice-id', homeserverUrl);
    expect(isDeviceId(first)).toBe(true);
    expect(rememberedDeviceId(storage, globalThis.crypto, 'alice-id', homeserverUrl)).toBe(first);

    const otherOwner = rememberedDeviceId(storage, globalThis.crypto, 'bob-id', homeserverUrl);
    const otherHomeserver = rememberedDeviceId(
      storage,
      globalThis.crypto,
      'alice-id',
      'https://other.example.org',
    );
    expect(otherOwner).not.toBe(first);
    expect(otherHomeserver).not.toBe(first);
    expect(rememberedDeviceId(storage, globalThis.crypto, 'alice-id', homeserverUrl)).toBe(first);
    expect(storedDevices(storage)).toEqual([
      {ownerId: 'alice-id', homeserverUrl, deviceId: first},
      {ownerId: 'alice-id', homeserverUrl: 'https://other.example.org', deviceId: otherHomeserver},
      {ownerId: 'bob-id', homeserverUrl, deviceId: otherOwner},
    ]);
  });

  it.each([
    ['too short', 'ABC'],
    ['lowercase', 'abcdefghij'],
    ['not a string', 42],
  ])('replaces a stored id that is %s', (_name, invalidId) => {
    const storage = memoryStorage();
    storage.values.set(
      deviceIdsStorageKey,
      JSON.stringify([{ownerId: 'alice-id', homeserverUrl, deviceId: invalidId}]),
    );

    const created = rememberedDeviceId(storage, globalThis.crypto, 'alice-id', homeserverUrl);
    expect(isDeviceId(created)).toBe(true);
    expect(created).not.toBe(invalidId);
    expect(storedDevices(storage)).toEqual([
      {ownerId: 'alice-id', homeserverUrl, deviceId: created},
    ]);
  });

  it('treats broken JSON and foreign-shaped content as empty', () => {
    for (const raw of ['{broken', JSON.stringify({devices: []})]) {
      const storage = memoryStorage();
      storage.values.set(deviceIdsStorageKey, raw);
      const created = rememberedDeviceId(storage, globalThis.crypto, 'alice-id', homeserverUrl);
      expect(isDeviceId(created)).toBe(true);
      expect(storedDevices(storage)).toEqual([
        {ownerId: 'alice-id', homeserverUrl, deviceId: created},
      ]);
    }
  });

  it('discards invalid entries when writing and preserves valid other pairs', () => {
    const storage = memoryStorage();
    const other = {ownerId: 'bob-id', homeserverUrl, deviceId: 'ABCDEFGHIJ'};
    storage.values.set(
      deviceIdsStorageKey,
      JSON.stringify([
        null,
        {ownerId: 'alice-id', homeserverUrl, deviceId: 'invalid'},
        other,
        other,
        {ownerId: 'bob-id', homeserverUrl, deviceId: null},
      ]),
    );

    const created = rememberedDeviceId(storage, globalThis.crypto, 'alice-id', homeserverUrl);
    expect(storedDevices(storage)).toEqual([
      {ownerId: 'alice-id', homeserverUrl, deviceId: created},
      other,
    ]);
  });

  it('keeps only the twenty most recently used entries', () => {
    const storage = memoryStorage();
    storage.values.set(
      deviceIdsStorageKey,
      JSON.stringify(
        Array.from({length: 20}, (_, index) => ({
          ownerId: `user-${index}`,
          homeserverUrl,
          deviceId: 'ABCDEFGHIJ',
        })),
      ),
    );

    // Using the oldest entry makes it newest; the next new pair evicts user-18.
    expect(rememberedDeviceId(storage, globalThis.crypto, 'user-19', homeserverUrl)).toBe(
      'ABCDEFGHIJ',
    );
    expect(storedDevices(storage)[0].ownerId).toBe('user-19');
    const created = rememberedDeviceId(storage, globalThis.crypto, 'new-user', homeserverUrl);
    const retained = storedDevices(storage);
    expect(retained).toHaveLength(20);
    expect(retained[0]).toEqual({ownerId: 'new-user', homeserverUrl, deviceId: created});
    expect(retained.some((entry) => entry.ownerId === 'user-19')).toBe(true);
    expect(retained.some((entry) => entry.ownerId === 'user-18')).toBe(false);
  });

  it('returns an id when storage reads or writes fail', () => {
    const readFailure: KeyValueStorage = {
      getItem: () => {
        throw new Error('read failed');
      },
      setItem: () => {
        throw new Error('write failed');
      },
      removeItem: () => {},
    };
    expect(
      isDeviceId(rememberedDeviceId(readFailure, globalThis.crypto, 'alice-id', homeserverUrl)),
    ).toBe(true);

    const writeFailure: KeyValueStorage = {
      getItem: () => null,
      setItem: () => {
        throw new Error('write failed');
      },
      removeItem: () => {},
    };
    expect(
      isDeviceId(rememberedDeviceId(writeFailure, globalThis.crypto, 'alice-id', homeserverUrl)),
    ).toBe(true);

    const storage = memoryStorage();
    const existing = rememberedDeviceId(storage, globalThis.crypto, 'alice-id', homeserverUrl);
    storage.setItem = () => {
      throw new Error('write failed');
    };
    expect(rememberedDeviceId(storage, globalThis.crypto, 'alice-id', homeserverUrl)).toBe(existing);
  });
});

describe('authorization address', () => {
  it('asks for a code with PKCE, the API scope and the device id in the scope', () => {
    const url = new URL(
      buildAuthorizationUrl({
        authorizationEndpoint: `${homeserverUrl}/_tuwunel/oidc/authorize`,
        clientId: 'client-1',
        redirectUri,
        state: 'state-1',
        codeChallenge: 'challenge-1',
        deviceId: 'ABCDEFGHIJ',
      }),
    );
    expect(url.origin + url.pathname).toBe(`${homeserverUrl}/_tuwunel/oidc/authorize`);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      response_type: 'code',
      response_mode: 'fragment',
      client_id: 'client-1',
      redirect_uri: redirectUri,
      scope: 'urn:matrix:client:api:* urn:matrix:client:device:ABCDEFGHIJ',
      state: 'state-1',
      code_challenge: 'challenge-1',
      code_challenge_method: 'S256',
    });
    expect(apiScope).toBe('urn:matrix:client:api:*');
  });
});

describe('metadata and client registration', () => {
  it('reads the endpoints from auth_metadata', async () => {
    const {homeserver} = setup();
    expect(await fetchAuthMetadata(homeserver.fetch, homeserverUrl)).toEqual({
      authorizationEndpoint: `${homeserverUrl}/_tuwunel/oidc/authorize`,
      tokenEndpoint: `${homeserverUrl}/_tuwunel/oidc/token`,
      registrationEndpoint: `${homeserverUrl}/_tuwunel/oidc/registration`,
      revocationEndpoint: `${homeserverUrl}/_tuwunel/oidc/revoke`,
    });
  });

  it('refuses metadata without endpoints and reports an unreachable server', async () => {
    const {homeserver} = setup();
    homeserver.failNext('/auth_metadata', 200, {issuer: homeserverUrl});
    expect((await failure(fetchAuthMetadata(homeserver.fetch, homeserverUrl))).code).toBe(
      'rejected',
    );
    const offline: FetchLike = () => Promise.reject(new TypeError(`fetch ${homeserverUrl} failed`));
    const error = await failure(fetchAuthMetadata(offline, homeserverUrl));
    expect(error.code).toBe('unavailable');
    expect(error.message).not.toContain('example.org');
  });

  it('registers a public web client with the redirect URI', async () => {
    const {homeserver, requestsTo} = setup();
    const endpoint = `${homeserverUrl}/_tuwunel/oidc/registration`;
    const client = {name: 'OpenCloud Chat', redirectUri, clientUri: `${origin}/`};
    const clientId = await registerClient(homeserver.fetch, endpoint, client);
    expect(homeserver.clients.has(clientId)).toBe(true);
    expect(JSON.parse(requestsTo('/registration')[0].body)).toEqual({
      client_name: 'OpenCloud Chat',
      client_uri: `${origin}/`,
      redirect_uris: [redirectUri],
      application_type: 'web',
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
    });
    // The same metadata gets the same id.
    expect(await registerClient(homeserver.fetch, endpoint, client)).toBe(clientId);
  });

  it('is refused with a redirect URI that is not https or on another host', async () => {
    const {homeserver} = setup();
    const endpoint = `${homeserverUrl}/_tuwunel/oidc/registration`;
    for (const uri of ['http://127.0.0.1:5325/signin-callback.html', 'https://other.example/cb']) {
      const error = await failure(
        registerClient(homeserver.fetch, endpoint, {
          name: 'x',
          redirectUri: uri,
          clientUri: `${origin}/`,
        }),
      );
      expect(error.code).toBe('rejected');
      expect(error.message).toContain('invalid_redirect_uri');
    }
  });
});

describe('sign-in through the popup', () => {
  it('signs in and stores the session for the OpenCloud user', async () => {
    const {homeserver, storage, target, deps, request, requestsTo} = setup();
    const signInRequest = request();
    const session = await signIn(deps, signInRequest);

    expect(session).toMatchObject({
      ownerId: 'alice-id',
      homeserverUrl,
      userId: '@alice:matrix.example.org',
      expiresAt: 1_000_000 + 3_600_000,
      tokenEndpoint: `${homeserverUrl}/_tuwunel/oidc/token`,
      revocationEndpoint: `${homeserverUrl}/_tuwunel/oidc/revoke`,
    });
    expect(readSession(storage)).toEqual(session);
    expect(homeserver.devices).toHaveLength(1);
    expect(homeserver.devices[0]).toMatchObject({
      deviceId: session.deviceId,
      accessToken: session.accessToken,
      refreshToken: session.refreshToken,
    });

    // The device id was sent in the scope, the popup is closed, nobody listens any more.
    const visited = new URL((signInRequest.popup as FakePopup).visited[0]);
    expect(visited.searchParams.get('scope')).toBe(
      `urn:matrix:client:api:* urn:matrix:client:device:${session.deviceId}`,
    );
    expect(signInRequest.popup.closed).toBe(true);
    expect(target.listeners.size).toBe(0);

    // PKCE: the token request carries the verifier that belongs to the challenge.
    const tokenRequest = new URLSearchParams(requestsTo('/token')[0].body);
    expect(await createCodeChallenge(globalThis.crypto, tokenRequest.get('code_verifier'))).toBe(
      visited.searchParams.get('code_challenge'),
    );
    // Only the session, client registration and non-secret device id are kept.
    expect([...storage.values.keys()].sort()).toEqual([
      clientStorageKey,
      deviceIdsStorageKey,
      sessionStorageKey,
    ]);
    expect([...storage.values.values()].join()).not.toContain(tokenRequest.get('code_verifier'));
  });

  it('reuses the same device id on consecutive sign-ins', async () => {
    const {homeserver, deps, request} = setup();
    const first = await signIn(deps, request());
    const secondRequest = request();
    const second = await signIn(deps, secondRequest);

    expect(second.deviceId).toBe(first.deviceId);
    expect(homeserver.devices).toHaveLength(1);
    expect(homeserver.devices[0].deviceId).toBe(first.deviceId);
    const visited = new URL((secondRequest.popup as FakePopup).visited[0]);
    expect(visited.searchParams.get('scope')).toBe(
      `urn:matrix:client:api:* urn:matrix:client:device:${first.deviceId}`,
    );
  });

  it('reuses the id after sign-out while revocation removes only the session', async () => {
    const {homeserver, storage, deps, request, requestsTo} = setup();
    const first = await signIn(deps, request());
    const remembered = storage.values.get(deviceIdsStorageKey);

    await discardSession(deps);
    expect(readSession(storage)).toBeNull();
    expect(homeserver.devices).toHaveLength(0);
    expect(requestsTo('/revoke')).toHaveLength(1);
    expect(storage.values.get(deviceIdsStorageKey)).toBe(remembered);

    const second = await signIn(deps, request());
    expect(second.deviceId).toBe(first.deviceId);
    expect(homeserver.devices).toHaveLength(1);
    expect(homeserver.devices[0].deviceId).toBe(first.deviceId);
  });

  it('uses another id for another owner without forgetting the first', async () => {
    const {homeserver, storage, deps, request} = setup();
    const first = await signIn(deps, request());
    const second = await signIn(deps, request({ownerId: 'bob-id'}));

    expect(second.deviceId).not.toBe(first.deviceId);
    expect(homeserver.devices).toHaveLength(2);
    expect(rememberedDeviceId(storage, globalThis.crypto, 'alice-id', homeserverUrl)).toBe(
      first.deviceId,
    );
  });

  it('keeps the remembered id after a failed sign-in', async () => {
    const {homeserver, storage, deps, request} = setup();
    homeserver.failNext('/token', 400, {error: 'invalid_grant'});
    expect((await failure(signIn(deps, request()))).code).toBe('rejected');

    const remembered = storage.values.get(deviceIdsStorageKey);
    const entries = storedDevices(storage);
    expect(entries).toHaveLength(1);
    expect(readSession(storage)).toBeNull();
    expect(storage.values.get(deviceIdsStorageKey)).toBe(remembered);

    const session = await signIn(deps, request());
    expect(session.deviceId).toBe(entries[0].deviceId);
    expect(homeserver.devices).toHaveLength(1);
    expect(homeserver.devices[0].deviceId).toBe(entries[0].deviceId);
  });

  it('remembers the client and registers again after the server refused it', async () => {
    vi.useFakeTimers();
    const {homeserver, deps, request, requestsTo} = setup();
    await signIn(deps, request());
    await signIn(deps, request());
    expect(requestsTo('/registration')).toHaveLength(1);

    // The server has lost the client: its error page stays in the popup, the user closes it.
    homeserver.forgetClients();
    const refusedRequest = request();
    const refused = failure(signIn(deps, refusedRequest));
    await vi.waitFor(() => expect((refusedRequest.popup as FakePopup).visited).toHaveLength(1));
    await vi.advanceTimersByTimeAsync(2000);
    expect((await refused).code).toBe('popup-closed');

    await signIn(deps, request());
    expect(requestsTo('/registration')).toHaveLength(2);
  });

  it('registers again for another redirect URI', async () => {
    const {deps, request, requestsTo} = setup();
    await signIn(deps, request());
    await signIn(deps, request({redirectUri: `${origin}/other/signin-callback.html`}));
    expect(requestsTo('/registration')).toHaveLength(2);
  });

  it.each([
    ['wrong', (params: URLSearchParams) => params.set('state', 'not-the-state')],
    ['missing', (params: URLSearchParams) => params.delete('state')],
  ])('refuses an answer with a %s state and exchanges no code', async (_name, tamper) => {
    const {storage, deps, request, requestsTo} = setup(tamper);
    expect((await failure(signIn(deps, request()))).code).toBe('state-mismatch');
    expect(requestsTo('/token')).toHaveLength(0);
    expect(readSession(storage)).toBeNull();
  });

  it('reports a refused sign-in', async () => {
    const {deps, request, requestsTo} = setup((params) => {
      params.delete('code');
      params.set('error', 'access_denied');
    });
    expect((await failure(signIn(deps, request()))).code).toBe('denied');
    expect(requestsTo('/token')).toHaveLength(0);
  });

  it.each([
    [400, {error: 'invalid_grant', error_description: 'PKCE verification failed'}, 'rejected'],
    [500, {error: 'server_error'}, 'unavailable'],
  ] as const)('stores no session when the token exchange fails with %i', async (status, body, code) => {
    const {homeserver, storage, deps, request} = setup();
    homeserver.failNext('/token', status, body);
    const signInRequest = request();
    const error = await failure(signIn(deps, signInRequest));
    expect(error.code).toBe(code);
    expect(readSession(storage)).toBeNull();
    expect(signInRequest.popup.closed).toBe(true);
  });

  it('fails when the code does not fit the verifier', async () => {
    const {homeserver} = setup();
    const endpoint = `${homeserverUrl}/_tuwunel/oidc`;
    const clientId = await registerClient(homeserver.fetch, `${endpoint}/registration`, {
      name: 'x',
      redirectUri,
    });
    const result = homeserver.authorize(
      buildAuthorizationUrl({
        authorizationEndpoint: `${endpoint}/authorize`,
        clientId,
        redirectUri,
        state: 's',
        codeChallenge: await createCodeChallenge(globalThis.crypto, 'a'.repeat(43)),
        deviceId: 'ABCDEFGHIJ',
      }),
    );
    const code = new URLSearchParams(new URL((result as {location: string}).location).hash.slice(1));
    const error = await failure(
      exchangeCode(homeserver.fetch, `${endpoint}/token`, {
        clientId,
        redirectUri,
        code: code.get('code'),
        codeVerifier: 'b'.repeat(43),
      }),
    );
    expect(error.code).toBe('rejected');
    expect(error.message).toBe('token exchange: status 400 (invalid_grant)');
  });
});

describe('waiting for the popup', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  const popupStub = (): PopupWindow & {closed: boolean} => {
    const popup = {
      closed: false,
      close(): void {
        popup.closed = true;
      },
      location: {href: 'about:blank'},
    };
    return popup;
  };

  it('accepts only a message of the popup from the own origin', async () => {
    const target = messageTarget();
    const popup = popupStub();
    const answer = waitForPopupAnswer(popup, target, {origin, timeoutMs: 10_000});
    const data = {type: callbackMessageType, params: 'code=evil&state=x'};
    target.deliver({origin: 'https://evil.example', source: popup, data});
    target.deliver({origin, source: {}, data});
    target.deliver({origin, source: popup, data: {type: 'something-else', params: 'code=1'}});
    target.deliver({origin, source: popup, data: {type: callbackMessageType, params: 'code=good'}});
    expect((await answer).get('code')).toBe('good');
  });

  it('notices that the user closed the popup', async () => {
    const target = messageTarget();
    const popup = popupStub();
    const closed = failure(waitForPopupAnswer(popup, target, {origin, timeoutMs: 60_000}));
    popup.closed = true;
    await vi.advanceTimersByTimeAsync(1000);
    expect((await closed).code).toBe('popup-closed');
    expect(target.listeners.size).toBe(0);
  });

  it('still takes the answer of a popup that has just closed itself', async () => {
    const target = messageTarget();
    const popup = popupStub();
    const answer = waitForPopupAnswer(popup, target, {origin, timeoutMs: 60_000});
    popup.closed = true;
    await vi.advanceTimersByTimeAsync(500);
    target.deliver({origin, source: popup, data: {type: callbackMessageType, params: 'code=1'}});
    expect((await answer).get('code')).toBe('1');
  });

  it('gives up after the timeout and closes the popup', async () => {
    const target = messageTarget();
    const popup = popupStub();
    const timedOut = failure(waitForPopupAnswer(popup, target, {origin, timeoutMs: 60_000}));
    await vi.advanceTimersByTimeAsync(60_000);
    expect((await timedOut).code).toBe('timeout');
    expect(popup.closed).toBe(true);
  });
});

describe('renewing the session', () => {
  async function signedIn() {
    const context = setup();
    const session = await signIn(context.deps, context.request());
    return {...context, session, tokens: createTokenSource(context.deps)};
  }

  it('hands out the access token without a request while it is valid', async () => {
    const {session, tokens, requestsTo, advance} = await signedIn();
    advance(3_600_000 - 61_000);
    expect(await tokens.accessToken()).toBe(session.accessToken);
    expect(requestsTo('/token')).toHaveLength(1);
  });

  it('renews an expired token and keeps the rotated refresh token', async () => {
    const {homeserver, storage, session, tokens, requestsTo, advance} = await signedIn();
    advance(3_600_000);
    const accessToken = await tokens.accessToken();
    expect(accessToken).not.toBe(session.accessToken);
    expect(homeserver.devices[0].accessToken).toBe(accessToken);
    const stored = readSession(storage);
    expect(stored.accessToken).toBe(accessToken);
    expect(stored.refreshToken).toBe(homeserver.devices[0].refreshToken);
    expect(stored.refreshToken).not.toBe(session.refreshToken);
    expect(stored.expiresAt).toBe(1_000_000 + 2 * 3_600_000);
    expect(new URLSearchParams(requestsTo('/token')[1].body).get('refresh_token')).toBe(
      session.refreshToken,
    );
  });

  it('renews once for calls at the same time', async () => {
    const {tokens, requestsTo, advance} = await signedIn();
    advance(3_600_000);
    const results = await Promise.all([
      tokens.accessToken(),
      tokens.accessToken(),
      tokens.accessToken(),
    ]);
    expect(new Set(results).size).toBe(1);
    expect(requestsTo('/token')).toHaveLength(2);
  });

  it('renews once for several tabs that share the lock', async () => {
    const {deps, requestsTo, advance} = await signedIn();
    const lock = sharedLock();
    const tabs = [createTokenSource({...deps, lock}), createTokenSource({...deps, lock})];
    advance(3_600_000);
    const results = await Promise.all(tabs.map((tab) => tab.accessToken()));
    expect(results[0]).toBe(results[1]);
    expect(requestsTo('/token')).toHaveLength(2);
  });

  it('takes the tokens of another tab when its own refresh token was already used', async () => {
    const {deps, storage, session, requestsTo, advance} = await signedIn();
    advance(3_600_000);
    // No lock: the other tab renews while the request of this tab is on its way.
    const otherTab = createTokenSource(deps);
    const slowFetch: FetchLike = async (input, init) => {
      await otherTab.accessToken();
      return deps.fetch(input, init);
    };
    const accessToken = await createTokenSource({...deps, fetch: slowFetch}).accessToken();
    expect(accessToken).toBe(readSession(storage).accessToken);
    expect(accessToken).not.toBe(session.accessToken);
    expect(requestsTo('/token')).toHaveLength(3);
  });

  it('renews a token the homeserver refused, but only once', async () => {
    const {session, tokens, requestsTo} = await signedIn();
    const renewed = await tokens.accessToken(session.accessToken);
    expect(renewed).not.toBe(session.accessToken);
    expect(await tokens.accessToken(session.accessToken)).toBe(renewed);
    expect(requestsTo('/token')).toHaveLength(2);
  });

  it('drops the session when the homeserver does not renew it', async () => {
    const {homeserver, storage, tokens, advance} = await signedIn();
    advance(3_600_000);
    homeserver.failNext('/token', 400, {error: 'invalid_grant'});
    expect((await failure(tokens.accessToken())).code).toBe('signed-out');
    expect(readSession(storage)).toBeNull();
    expect((await failure(tokens.accessToken())).code).toBe('signed-out');
  });

  it('keeps the session when the homeserver is not reachable', async () => {
    const {homeserver, storage, session, tokens, advance} = await signedIn();
    advance(3_600_000);
    homeserver.failNext('/token', 503);
    expect((await failure(tokens.accessToken())).code).toBe('unavailable');
    expect(readSession(storage)).toEqual(session);
    expect(await tokens.accessToken()).not.toBe(session.accessToken);
  });

  it('does not bring back a session that was ended during the renewal', async () => {
    const {deps, storage, advance} = await signedIn();
    advance(3_600_000);
    const slowFetch: FetchLike = async (input, init) => {
      const response = await deps.fetch(input, init);
      storage.removeItem(sessionStorageKey);
      return response;
    };
    const tokens = createTokenSource({...deps, fetch: slowFetch});
    expect((await failure(tokens.accessToken())).code).toBe('signed-out');
    expect(readSession(storage)).toBeNull();
  });
});

describe('revocation and the OpenCloud user', () => {
  async function signedIn() {
    const context = setup();
    const session = await signIn(context.deps, context.request());
    return {...context, session};
  }

  it('revokes the session at the homeserver and deletes it', async () => {
    const {homeserver, storage, deps, session, requestsTo} = await signedIn();
    await discardSession(deps);
    expect(readSession(storage)).toBeNull();
    expect(homeserver.devices).toHaveLength(0);
    expect(Object.fromEntries(new URLSearchParams(requestsTo('/revoke')[0].body))).toEqual({
      token: session.accessToken,
      token_type_hint: 'access_token',
      client_id: session.clientId,
    });
  });

  it('deletes the session even if the revocation fails', async () => {
    const {homeserver, storage, deps} = await signedIn();
    homeserver.failNext('/revoke', 503);
    await expect(discardSession(deps)).resolves.toBeUndefined();
    expect(readSession(storage)).toBeNull();
  });

  it('keeps the session of the same user', async () => {
    const {homeserver, deps, session} = await signedIn();
    expect(await claimSession(deps, 'alice-id', homeserverUrl)).toEqual(session);
    expect(homeserver.devices).toHaveLength(1);
  });

  it('drops and revokes the session of another user', async () => {
    const {homeserver, storage, deps, requestsTo} = await signedIn();
    const init = vi.fn<FetchLike>(deps.fetch);
    expect(await claimSession({...deps, fetch: init}, 'bob-id', homeserverUrl)).toBeNull();
    expect(readSession(storage)).toBeNull();
    expect(homeserver.devices).toHaveLength(0);
    expect(requestsTo('/revoke')).toHaveLength(1);
    // Sent so that it also completes while the page is being left.
    expect(init.mock.calls[0][1].keepalive).toBe(true);
  });

  it('drops and revokes a session of another homeserver', async () => {
    const {homeserver, storage, deps} = await signedIn();
    expect(await claimSession(deps, 'alice-id', 'https://other.example.org')).toBeNull();
    expect(readSession(storage)).toBeNull();
    expect(homeserver.devices).toHaveLength(0);
  });

  it('follows the OpenCloud user: other user and sign-out end the session', async () => {
    const first = await signedIn();
    // The user is not loaded yet: nothing happens.
    await followOwner(first.deps, undefined, undefined);
    await followOwner(first.deps, 'alice-id', undefined);
    expect(readSession(first.storage)).not.toBeNull();
    // Signed out of OpenCloud. The session is gone before anything is awaited.
    const signedOut = followOwner(first.deps, undefined, 'alice-id');
    expect(readSession(first.storage)).toBeNull();
    expect(first.requestsTo('/revoke')).toHaveLength(1);
    await signedOut;
    expect(first.homeserver.devices).toHaveLength(0);

    const second = await signedIn();
    await followOwner(second.deps, 'bob-id', undefined);
    expect(readSession(second.storage)).toBeNull();
    expect(second.homeserver.devices).toHaveLength(0);
  });

  it('ignores an unreadable stored session', () => {
    const storage = memoryStorage();
    storage.setItem(sessionStorageKey, '{"ownerId":"alice-id"');
    expect(readSession(storage)).toBeNull();
    storage.setItem(sessionStorageKey, JSON.stringify({ownerId: 'alice-id'}));
    expect(readSession(storage)).toBeNull();
  });
});

describe('tokens stay out of addresses, logs and error messages', () => {
  const consoleSpies = ['log', 'info', 'warn', 'error', 'debug'].map((method) =>
    vi.spyOn(console, method as 'log').mockImplementation(() => {}),
  );
  afterEach(() => {
    for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
  });

  it('sends tokens and the verifier in bodies and headers only', async () => {
    const {homeserver, deps, request, requestsTo, advance} = setup();
    const first = await signIn(deps, request());
    advance(3_600_000);
    await createTokenSource(deps).accessToken();
    const second = readSession(deps.storage);
    await discardSession(deps);

    const secrets = [
      first.accessToken,
      first.refreshToken,
      second.accessToken,
      second.refreshToken,
      new URLSearchParams(requestsTo('/token')[0].body).get('code_verifier'),
    ];
    expect(secrets.every(Boolean)).toBe(true);
    for (const entry of homeserver.requests) {
      for (const secret of secrets) expect(entry.url).not.toContain(secret);
    }
  });

  it('keeps what the server answered out of error messages', async () => {
    const {homeserver, deps, request, advance} = setup();
    const session = await signIn(deps, request());
    const secrets = [session.accessToken, session.refreshToken];
    const messages: string[] = [];

    advance(3_600_000);
    homeserver.failNext('/token', 400, {
      error: 'invalid_grant',
      error_description: `refresh token ${session.refreshToken} is unknown`,
    });
    messages.push((await failure(createTokenSource(deps).accessToken())).message);

    writeSession(deps.storage, session as ChatSession);
    const offline: FetchLike = (input, init) =>
      Promise.reject(new TypeError(`request to ${input} with ${String(init?.body)} failed`));
    messages.push(
      (await failure(createTokenSource({...deps, fetch: offline}).accessToken())).message,
    );
    homeserver.failNext('/token', 400, {error: `bad ${session.accessToken}`});
    messages.push((await failure(createTokenSource(deps).accessToken())).message);

    expect(messages).toHaveLength(3);
    for (const message of messages) {
      for (const secret of secrets) expect(message).not.toContain(secret);
    }
  });
});

describe('return page', () => {
  const script = readFileSync(
    fileURLToPath(new URL('../../public/signin-callback.js', import.meta.url)),
    'utf8',
  );

  /** Runs the script of the return page in a window with this address. */
  function run(address: string, withOpener = true) {
    const url = new URL(address);
    const opener = {postMessage: vi.fn()};
    const window = {
      location: {hash: url.hash, search: url.search, pathname: url.pathname, origin: url.origin},
      history: {replaceState: vi.fn()},
      opener: withOpener ? opener : null,
      close: vi.fn(),
    };
    runInNewContext(script, {window});
    return {window, opener};
  }

  it('uses the same message type as the app', () => {
    expect(script).toContain(`'${callbackMessageType}'`);
  });

  it('passes the fragment to the opener of the same origin and closes itself', () => {
    const {window, opener} = run(`${redirectUri}#code=abc&state=xyz`);
    expect(opener.postMessage).toHaveBeenCalledExactlyOnceWith(
      {type: callbackMessageType, params: 'code=abc&state=xyz'},
      origin,
    );
    expect(window.history.replaceState).toHaveBeenCalledWith(null, '', new URL(redirectUri).pathname);
    expect(window.close).toHaveBeenCalled();
  });

  it('reads the query as well, also for an error', () => {
    expect(run(`${redirectUri}?code=abc&state=xyz`).opener.postMessage).toHaveBeenCalledWith(
      {type: callbackMessageType, params: 'code=abc&state=xyz'},
      origin,
    );
    expect(
      run(`${redirectUri}?error=access_denied&state=xyz`).opener.postMessage,
    ).toHaveBeenCalledWith(
      {type: callbackMessageType, params: 'error=access_denied&state=xyz'},
      origin,
    );
  });

  it('just closes without an opener', () => {
    const {window, opener} = run(`${redirectUri}#code=abc&state=xyz`, false);
    expect(opener.postMessage).not.toHaveBeenCalled();
    expect(window.close).toHaveBeenCalled();
  });
});
