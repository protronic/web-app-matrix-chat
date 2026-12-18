import {AuthError} from './errors';

/**
 * `type` of the message the return page sends to the window that opened it.
 * `public/signin-callback.js` uses the same text (a unit test compares them).
 */
export const callbackMessageType = 'matrix-chat:signin-callback';

/** What the sign-in uses of the popup window. */
export type PopupWindow = {
  readonly closed: boolean;
  close(): void;
  location: {href: string};
};

/** What the sign-in uses of the own window. */
export type MessageTarget = {
  addEventListener(type: 'message', listener: (event: MessageEvent) => void): void;
  removeEventListener(type: 'message', listener: (event: MessageEvent) => void): void;
};

export type PopupWaitOptions = {
  /** Own origin: the only origin an answer is accepted from. */
  origin: string;
  /** Give up after this time. */
  timeoutMs: number;
  /** How often to look whether the user has closed the popup. */
  pollMs?: number;
};

/**
 * Waits for the answer of the return page: the parameters the homeserver
 * appended to the redirect URI. Only a message from the popup itself and from
 * the own origin counts. Rejects with `popup-closed` when the user closes the
 * popup and with `timeout` when nothing arrives in time.
 */
export function waitForPopupAnswer(
  popup: PopupWindow,
  target: MessageTarget,
  options: PopupWaitOptions,
): Promise<URLSearchParams> {
  const pollMs = options.pollMs ?? 500;
  return new Promise((resolve, reject) => {
    let seenClosed = false;

    const finish = () => {
      target.removeEventListener('message', onMessage);
      clearInterval(poll);
      clearTimeout(timeout);
    };

    const onMessage = (event: MessageEvent) => {
      if (event.origin !== options.origin || event.source !== (popup as unknown)) return;
      const data = event.data as {type?: unknown; params?: unknown} | null;
      if (!data || data.type !== callbackMessageType || typeof data.params !== 'string') return;
      finish();
      resolve(new URLSearchParams(data.params));
    };

    const poll = setInterval(() => {
      if (!popup.closed) return;
      // The return page closes itself right after its message; give the
      // message one more round to arrive before calling it closed by the user.
      if (!seenClosed) {
        seenClosed = true;
        return;
      }
      finish();
      reject(new AuthError('popup-closed', 'the sign-in window was closed'));
    }, pollMs);

    const timeout = setTimeout(() => {
      finish();
      popup.close();
      reject(new AuthError('timeout', 'the sign-in window did not return in time'));
    }, options.timeoutMs);

    target.addEventListener('message', onMessage);
  });
}
