import type {FetchLike} from '../auth/oidc';
import type {AccessTokenSource} from './authFetch';

export type MediaThumbnail = {
  width: number;
  height: number;
  /** `scale` keeps the proportions, `crop` fills the size. */
  method?: 'scale' | 'crop';
};

export type MediaLoaderOptions = {
  fetch: FetchLike;
  homeserverUrl: string;
  accessToken: AccessTokenSource;
  /** `URL.createObjectURL` and `URL.revokeObjectURL` by default. */
  createObjectUrl?: (blob: Blob) => string;
  revokeObjectUrl?: (url: string) => void;
};

/**
 * Address of a medium at the authenticated media endpoints of the homeserver
 * (Matrix 1.11, `/_matrix/client/v1/media/…`), null if `mxcUrl` is not a valid
 * `mxc://` address. The address carries no token.
 */
export function mediaUrl(
  homeserverUrl: string,
  mxcUrl: string,
  thumbnail?: MediaThumbnail,
): string | null {
  const match = /^mxc:\/\/([A-Za-z0-9.\-:[\]]+)\/([A-Za-z0-9_-]+)$/.exec(mxcUrl);
  if (!match) return null;
  const verb = thumbnail ? 'thumbnail' : 'download';
  const url = new URL(
    `/_matrix/client/v1/media/${verb}/${encodeURIComponent(match[1])}/${match[2]}`,
    homeserverUrl,
  );
  if (thumbnail) {
    url.searchParams.set('width', String(Math.round(thumbnail.width)));
    url.searchParams.set('height', String(Math.round(thumbnail.height)));
    url.searchParams.set('method', thumbnail.method ?? 'scale');
  }
  return url.href;
}

/**
 * Loads media (avatars, pictures) with the access token and hands them out as
 * `blob:` addresses: the content security policy of OpenCloud lists the
 * homeserver under `connect-src` only, and an `<img>` could not send the token
 * anyway. Every address is loaded once; `release` frees all of them.
 */
export function createMediaLoader(options: MediaLoaderOptions) {
  const createObjectUrl = options.createObjectUrl ?? ((blob) => URL.createObjectURL(blob));
  const revokeObjectUrl = options.revokeObjectUrl ?? ((url) => URL.revokeObjectURL(url));
  const loaded = new Map<string, Promise<string | null>>();
  let released = false;

  async function request(url: string): Promise<string | null> {
    const send = (token: string): Promise<Response> =>
      options.fetch(url, {headers: {Authorization: `Bearer ${token}`}});
    const token = await options.accessToken();
    let response = await send(token);
    // Refused: once more with a renewed token.
    if (response.status === 401) response = await send(await options.accessToken(token));
    if (!response.ok) return null;
    const blob = await response.blob();
    // Released while loading: nobody will free this address any more.
    return released ? null : createObjectUrl(blob);
  }

  return {
    /**
     * `blob:` address of the medium, null if it can't be loaded. Never throws.
     */
    load(mxcUrl: string, thumbnail?: MediaThumbnail): Promise<string | null> {
      const url = mediaUrl(options.homeserverUrl, mxcUrl, thumbnail);
      if (!url || released) return Promise.resolve(null);
      let result = loaded.get(url);
      if (!result) {
        result = request(url).catch((): string | null => null);
        loaded.set(url, result);
        // A failure is not remembered: the next call tries again.
        void result.then((objectUrl) => {
          if (objectUrl === null && loaded.get(url) === result) loaded.delete(url);
        });
      }
      return result;
    },
    /** Frees all addresses handed out; the loader is of no use afterwards. */
    release(): void {
      released = true;
      for (const result of loaded.values()) {
        void result.then((objectUrl) => {
          if (objectUrl !== null) revokeObjectUrl(objectUrl);
        });
      }
      loaded.clear();
    },
  };
}

export type MediaLoader = ReturnType<typeof createMediaLoader>;
