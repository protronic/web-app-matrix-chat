import type {BrowserContext, Page} from '@playwright/test';

type Permission = 'default' | 'granted' | 'denied';

export type FakeNotificationRecord = {
  title: string;
  body: string;
  tag: string;
  silent: boolean | undefined;
  closed: boolean;
  /** Permission at construction time; construction itself never throws. */
  permissionAtCreation: Permission;
};

type PermissionRequest = {
  inUserGesture: boolean;
};

type FakeNotificationInstance = EventTarget & {
  title: string;
  body: string;
  tag: string;
  silent: boolean | undefined;
  onclick: ((event: Event) => unknown) | null;
  closed: boolean;
  close: () => void;
};

type FakeNotificationState = {
  records: FakeNotificationRecord[];
  instances: FakeNotificationInstance[];
  requests: PermissionRequest[];
  focusCalls: number;
  permission: Permission;
  windowState: {focused: boolean; visible: boolean};
};

type FakeNotificationWindow = Window & {
  __fakeNotifications?: FakeNotificationState;
};

type InstallOptions = {
  permission: Permission;
  answer: Permission;
  form: 'promise' | 'callback';
  supported: boolean;
};

/**
 * Installs the fake before any page script (`addInitScript`). Works on a Page or a whole
 * BrowserContext (two tabs in one context). Each navigation gets fresh state and the default
 * focused/visible window state.
 */
export async function installFakeNotifications(
  target: Page | BrowserContext,
  options?: {
    permission?: 'default' | 'granted' | 'denied';
    answer?: 'default' | 'granted' | 'denied';
    form?: 'promise' | 'callback';
    supported?: boolean;
  },
): Promise<void> {
  const resolved: InstallOptions = {
    permission: options?.permission ?? 'default',
    answer: options?.answer ?? 'granted',
    form: options?.form ?? 'promise',
    supported: options?.supported ?? true,
  };

  await target.addInitScript(
    ({permission: initialPermission, answer, form, supported}: InstallOptions) => {
      const fakeWindow = window as FakeNotificationWindow;
      const state = {
        records: [],
        instances: [],
        requests: [],
        focusCalls: 0,
        permission: initialPermission,
        windowState: {focused: true, visible: true},
      } as FakeNotificationState;
      fakeWindow.__fakeNotifications = state;

      class FakeNotification extends EventTarget {
        static get permission(): Permission {
          return state.permission;
        }

        static requestPermission(
          callback?: (permission: Permission) => void,
        ): Promise<Permission> | undefined {
          state.requests.push({
            inUserGesture: Boolean(navigator.userActivation?.isActive),
          });
          state.permission = answer;

          if (form === 'callback') {
            if (callback) Promise.resolve().then(() => callback(answer));
            return undefined;
          }

          const result = Promise.resolve(answer);
          if (callback) void result.then(callback);
          return result;
        }

        title: string;
        body: string;
        tag: string;
        silent: boolean | undefined;
        onclick: ((event: Event) => unknown) | null = null;
        closed = false;

        constructor(title: string, options: NotificationOptions = {}) {
          super();
          this.title = String(title);
          this.body = options.body === undefined ? '' : String(options.body);
          this.tag = options.tag === undefined ? '' : String(options.tag);
          this.silent = options.silent;
          state.records.push({
            title: this.title,
            body: this.body,
            tag: this.tag,
            silent: this.silent,
            closed: false,
            permissionAtCreation: state.permission,
          });
          state.instances.push(this);
        }

        close(): void {
          this.closed = true;
          const index = state.instances.indexOf(this);
          if (index >= 0) state.records[index].closed = true;
        }

        dispatchEvent(event: Event): boolean {
          // EventTarget does not know about event-handler IDL attributes such as onclick.
          if (event.type === 'click' && this.onclick) this.onclick.call(this, event);
          return super.dispatchEvent(event);
        }
      }

      if (supported) {
        Object.defineProperty(window, 'Notification', {
          configurable: true,
          writable: true,
          value: FakeNotification,
        });
      } else {
        delete (window as unknown as {Notification?: unknown}).Notification;
      }

      // Prepare these before application code reads them, not only when a helper is called.
      Object.defineProperty(document, 'hasFocus', {
        configurable: true,
        value: () => state.windowState.focused,
      });
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => (state.windowState.visible ? 'visible' : 'hidden'),
      });
      Object.defineProperty(document, 'hidden', {
        configurable: true,
        get: () => !state.windowState.visible,
      });

      const originalFocus = window.focus.bind(window);
      Object.defineProperty(window, 'focus', {
        configurable: true,
        writable: true,
        value: () => {
          state.focusCalls += 1;
          originalFocus();
        },
      });
    },
    resolved,
  );
}

/** All notifications created on this page, in construction order. */
export async function shownNotifications(page: Page): Promise<FakeNotificationRecord[]> {
  return page.evaluate(() => {
    const state = (window as FakeNotificationWindow).__fakeNotifications;
    if (!state) throw new Error('Fake notifications are not installed on this page.');
    return state.records.map((record) => ({...record}));
  });
}

/** Number of requestPermission calls on this page. */
export async function permissionRequests(page: Page): Promise<number> {
  return page.evaluate(() => {
    const state = (window as FakeNotificationWindow).__fakeNotifications;
    if (!state) throw new Error('Fake notifications are not installed on this page.');
    return state.requests.length;
  });
}

/** For each requestPermission call, whether navigator.userActivation was active. */
export async function permissionRequestsInUserGesture(page: Page): Promise<boolean[]> {
  return page.evaluate(() => {
    const state = (window as FakeNotificationWindow).__fakeNotifications;
    if (!state) throw new Error('Fake notifications are not installed on this page.');
    return state.requests.map((request) => request.inUserGesture);
  });
}

/** Dispatches a click to both onclick and listeners registered with addEventListener. */
export async function clickNotification(page: Page, index: number): Promise<void> {
  await page.evaluate((notificationIndex) => {
    const state = (window as FakeNotificationWindow).__fakeNotifications;
    if (!state) throw new Error('Fake notifications are not installed on this page.');
    const instance = state.instances[notificationIndex];
    if (!instance) throw new RangeError(`No fake notification at index ${notificationIndex}.`);
    instance.dispatchEvent(new Event('click'));
  }, index);
}

/** Changes the permission exposed by the fake Notification class. */
export async function setPermission(
  page: Page,
  permission: 'default' | 'granted' | 'denied',
): Promise<void> {
  await page.evaluate((nextPermission) => {
    const state = (window as FakeNotificationWindow).__fakeNotifications;
    if (!state) throw new Error('Fake notifications are not installed on this page.');
    state.permission = nextPermission;
  }, permission);
}

/**
 * Simulates window focus/visibility and emits focus or blur on window plus visibilitychange
 * on document. Both values are updated before either event is dispatched.
 */
export async function setWindowState(
  page: Page,
  state: {focused: boolean; visible: boolean},
): Promise<void> {
  await page.evaluate((nextState) => {
    const fakeState = (window as FakeNotificationWindow).__fakeNotifications;
    if (!fakeState) throw new Error('Fake notifications are not installed on this page.');
    fakeState.windowState = {...nextState};
    window.dispatchEvent(new Event(nextState.focused ? 'focus' : 'blur'));
    document.dispatchEvent(new Event('visibilitychange'));
  }, state);
}

/** Number of window.focus() calls since the last navigation. */
export async function windowFocusCalls(page: Page): Promise<number> {
  return page.evaluate(() => {
    const state = (window as FakeNotificationWindow).__fakeNotifications;
    if (!state) throw new Error('Fake notifications are not installed on this page.');
    return state.focusCalls;
  });
}
