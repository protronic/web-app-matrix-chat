import {rememberedDeviceId} from './deviceId';
import {AuthError} from './errors';
import {
  buildAuthorizationUrl,
  exchangeCode,
  fetchAuthMetadata,
  type FetchLike,
  registerClient,
  whoAmI,
} from './oidc';
import {
  createCodeChallenge,
  createCodeVerifier,
  createState,
  type CryptoLike,
} from './pkce';
import {type MessageTarget, type PopupWindow, waitForPopupAnswer} from './popup';
import {type ChatSession, type KeyValueStorage, writeSession} from './session';

/** Key of the remembered client registration in the storage. */
export const clientStorageKey = 'matrix-chat:client';

/** The authorization request of Tuwunel lives ten minutes; nobody needs longer for a sign-in. */
const defaultTimeoutMs = 5 * 60_000;

export type SignInDeps = {
  storage: KeyValueStorage;
  fetch: FetchLike;
  crypto: CryptoLike;
  now?: () => number;
};

export type SignInRequest = {
  homeserverUrl: string;
  /** Address of the static return page of the app. */
  redirectUri: string;
  /** Own origin; the return page lives there and answers only to it. */
  origin: string;
  /** Id of the signed-in OpenCloud user; the session will belong to them. */
  ownerId: string;
  /** Name of the app, shown by the homeserver on its approval page and as device name. */
  clientName: string;
  /** Popup that was opened in the click of the user, still empty. */
  popup: PopupWindow;
  /** Own window, receives the answer of the return page. */
  target: MessageTarget;
  timeoutMs?: number;
};

type RememberedClient = {registrationEndpoint: string; redirectUri: string; clientId: string};

function rememberedClientId(
  storage: KeyValueStorage,
  registrationEndpoint: string,
  redirectUri: string,
): string | null {
  try {
    const value = JSON.parse(storage.getItem(clientStorageKey) ?? 'null') as RememberedClient;
    if (
      value?.registrationEndpoint === registrationEndpoint &&
      value.redirectUri === redirectUri &&
      typeof value.clientId === 'string' &&
      value.clientId !== ''
    ) {
      return value.clientId;
    }
  } catch {
    // Unreadable: register again.
  }
  return null;
}

/**
 * Signs in at the homeserver through the popup and stores the session for the
 * OpenCloud user. Verifier and `state` exist only inside this call; the device
 * id is remembered per user and homeserver and reused by later sign-ins.
 * Throws an `AuthError`; the popup is closed in every case.
 */
export async function signIn(deps: SignInDeps, request: SignInRequest): Promise<ChatSession> {
  const {storage, fetch: fetchFn, crypto} = deps;
  const now = deps.now ?? Date.now;
  const {homeserverUrl, redirectUri, popup} = request;

  try {
    const metadata = await fetchAuthMetadata(fetchFn, homeserverUrl);

    let clientId = rememberedClientId(storage, metadata.registrationEndpoint, redirectUri);
    if (!clientId) {
      clientId = await registerClient(fetchFn, metadata.registrationEndpoint, {
        name: request.clientName,
        redirectUri,
        // Tuwunel accepts a client_uri with https only; elsewhere it is optional.
        clientUri: request.origin.startsWith('https://') ? `${request.origin}/` : undefined,
      });
      const remembered: RememberedClient = {
        registrationEndpoint: metadata.registrationEndpoint,
        redirectUri,
        clientId,
      };
      storage.setItem(clientStorageKey, JSON.stringify(remembered));
    }

    const codeVerifier = createCodeVerifier(crypto);
    const state = createState(crypto);
    const requestedDeviceId = rememberedDeviceId(
      storage,
      crypto,
      request.ownerId,
      homeserverUrl,
    );
    const codeChallenge = await createCodeChallenge(crypto, codeVerifier);

    if (popup.closed) throw new AuthError('popup-closed', 'the sign-in window was closed');
    const answer = waitForPopupAnswer(popup, request.target, {
      origin: request.origin,
      timeoutMs: request.timeoutMs ?? defaultTimeoutMs,
    });
    popup.location.href = buildAuthorizationUrl({
      authorizationEndpoint: metadata.authorizationEndpoint,
      clientId,
      redirectUri,
      state,
      codeChallenge,
      deviceId: requestedDeviceId,
    });
    const params = await answer;

    // First of all: an answer without the right state is not an answer to this attempt.
    if (params.get('state') !== state) {
      throw new AuthError('state-mismatch', 'the answer of the sign-in window has a wrong state');
    }
    const error = params.get('error');
    if (error !== null) {
      const code = /^[\w.]{1,64}$/.test(error) ? error : 'unknown';
      throw new AuthError(
        error === 'access_denied' ? 'denied' : 'rejected',
        `the homeserver refused the sign-in (${code})`,
      );
    }
    const code = params.get('code');
    if (!code) throw new AuthError('rejected', 'the answer of the sign-in window has no code');

    const tokens = await exchangeCode(fetchFn, metadata.tokenEndpoint, {
      clientId,
      redirectUri,
      code,
      codeVerifier,
    });
    // The token answer of Tuwunel names neither user nor device.
    const identity = await whoAmI(fetchFn, homeserverUrl, tokens.accessToken);

    const session: ChatSession = {
      ownerId: request.ownerId,
      homeserverUrl,
      userId: identity.userId,
      deviceId: identity.deviceId ?? requestedDeviceId,
      accessToken: tokens.accessToken,
      clientId,
      tokenEndpoint: metadata.tokenEndpoint,
    };
    if (tokens.refreshToken) session.refreshToken = tokens.refreshToken;
    if (tokens.expiresIn !== undefined) session.expiresAt = now() + tokens.expiresIn * 1000;
    if (metadata.revocationEndpoint) session.revocationEndpoint = metadata.revocationEndpoint;
    writeSession(storage, session);
    return session;
  } catch (error) {
    // The homeserver may have forgotten the client; such a refusal shows up
    // only inside the popup. Register again on the next attempt. The remembered
    // device id deliberately stays, including after a failed sign-in.
    try {
      storage.removeItem(clientStorageKey);
    } catch {
      // Nothing to forget then.
    }
    throw error instanceof AuthError
      ? error
      : new AuthError('rejected', 'the sign-in failed unexpectedly');
  } finally {
    popup.close();
  }
}
