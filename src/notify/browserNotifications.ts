import type {
  NotificationContent,
  NotificationPermissionState,
} from './decide';

type NotificationInstance = {
  onclick: (() => void) | null;
  close(): void;
};

type NotificationConstructor = {
  new (
    title: string,
    options: {body: string; tag: string; silent: true},
  ): NotificationInstance;
  permission?: unknown;
  requestPermission?: (callback: (permission: unknown) => void) => unknown;
};

export type BrowserNotifications = {
  permission(): NotificationPermissionState;
  /** Calls the native method synchronously, supports both API forms, and never rejects. */
  requestPermission(): Promise<NotificationPermissionState>;
  show(
    content: {title: string; body: string; tag: string; silent: true},
    onClick: () => void,
  ): boolean;
};

type NotificationEnvironment = {
  Notification?: unknown;
  isSecureContext?: boolean;
};

function permissionState(value: unknown): NotificationPermissionState | null {
  return value === 'granted' || value === 'denied' || value === 'default' ? value : null;
}

/** Reads the replaceable browser global afresh for every operation. */
function notificationConstructor(
  env: NotificationEnvironment,
): NotificationConstructor | null {
  try {
    if (env.isSecureContext === false) return null;
    const value = env.Notification;
    return (typeof value === 'function' || typeof value === 'object') && value !== null
      ? (value as NotificationConstructor)
      : null;
  } catch {
    return null;
  }
}

export function createBrowserNotifications(
  env: NotificationEnvironment = globalThis,
): BrowserNotifications {
  function permission(): NotificationPermissionState {
    const Constructor = notificationConstructor(env);
    if (!Constructor) return 'unsupported';
    try {
      return permissionState(Constructor.permission) ?? 'default';
    } catch {
      return 'unsupported';
    }
  }

  function requestPermission(): Promise<NotificationPermissionState> {
    const Constructor = notificationConstructor(env);
    if (!Constructor) return Promise.resolve('unsupported');

    return new Promise((resolve) => {
      let settled = false;
      const finish = (value: unknown, fallback: NotificationPermissionState = 'default') => {
        if (settled) return;
        settled = true;
        resolve(permissionState(value) ?? fallback);
      };

      try {
        const request = Constructor.requestPermission;
        if (typeof request !== 'function') {
          finish('unsupported');
          return;
        }
        // This call is deliberately in the Promise executor: it still runs in
        // the original user-activation task, before any asynchronous boundary.
        const result = request.call(Constructor, (value) => finish(value));
        if (result && typeof (result as PromiseLike<unknown>).then === 'function') {
          Promise.resolve(result).then(
            (value) => finish(value),
            () => finish('denied', 'denied'),
          );
        } else if (result !== undefined) {
          finish(result);
        }
        // The deprecated callback API returns undefined and finishes later.
      } catch {
        finish('denied', 'denied');
      }
    });
  }

  function show(
    content: Pick<NotificationContent, 'title' | 'body' | 'tag' | 'silent'>,
    onClick: () => void,
  ): boolean {
    let instance: NotificationInstance | null = null;
    try {
      const Constructor = notificationConstructor(env);
      if (!Constructor) return false;
      instance = new Constructor(content.title, {
        body: content.body,
        tag: content.tag,
        silent: true,
      });
      const notification = instance;
      notification.onclick = () => {
        try {
          notification.close();
        } catch {
          // An already closed native notification must not prevent navigation.
        }
        try {
          onClick();
        } catch {
          // Notification event handlers never leak errors into the host page.
        }
      };
      return true;
    } catch {
      try {
        instance?.close();
      } catch {
        // The constructor or the native close operation is unavailable.
      }
      return false;
    }
  }

  return {permission, requestPermission, show};
}
