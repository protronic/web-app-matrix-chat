import {describe, expect, it, vi} from 'vitest';
import type {KeyValueStorage} from '../../src/auth/session';
import type {BrowserNotifications} from '../../src/notify/browserNotifications';
import type {NotificationCandidate} from '../../src/notify/decide';
import {
  createNotificationClaims,
  type NotificationLockManager,
} from '../../src/notify/dedupe';
import {createBrowserNotifier} from '../../src/notify/notifier';
import {writeBrowserNotificationsEnabled} from '../../src/notify/preference';
import type {Gettext} from '../../src/ui/messageText';

const alice = '@alice:matrix.example.org';
const bob = '@bob:matrix.example.org';
const roomId = '!room:matrix.example.org';

const $gettext: Gettext = (msgid, parameters = {}) =>
  msgid.replace(/%\{([^}]+)\}/g, (_match, key: string) => parameters[key] ?? '');

function memoryStorage(): KeyValueStorage {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, value),
    removeItem: (key) => void values.delete(key),
  };
}

function serialLocks(): NotificationLockManager {
  let tail: Promise<void> = Promise.resolve();
  return {
    request<T>(_name: string, callback: () => T | Promise<T>): Promise<T> {
      const result = tail.then(callback);
      tail = result.then(
        (): void => {},
        (): void => {},
      );
      return result;
    },
  };
}

function candidate(patch: Partial<NotificationCandidate> = {}): NotificationCandidate {
  return {
    kind: 'message',
    roomId,
    roomName: 'Project',
    eventId: '$event',
    senderId: bob,
    senderName: 'Bob',
    text: 'Hello',
    own: false,
    counted: true,
    ...patch,
  };
}

function setup(options: {
  storage?: KeyValueStorage;
  claims?: {claim(key: string): Promise<boolean>};
  api?: BrowserNotifications;
  focused?: boolean;
  visible?: boolean;
} = {}) {
  const storage = options.storage ?? memoryStorage();
  writeBrowserNotificationsEnabled(storage, true);
  const show = vi.fn<BrowserNotifications['show']>(() => true);
  const api = options.api ?? {
    permission: () => 'granted' as const,
    requestPermission: () => Promise.resolve('granted' as const),
    show,
  };
  const focusWindow = vi.fn();
  const open = vi.fn();
  const notifier = createBrowserNotifier({
    storage,
    api,
    claims: options.claims ?? {claim: () => Promise.resolve(true)},
    windowFocused: () => options.focused ?? false,
    documentVisible: () => options.visible ?? true,
    focusWindow,
    $gettext,
    open,
  });
  return {storage, notifier, api, show, focusWindow, open};
}

describe('createBrowserNotifier', () => {
  it('shares the opt-in and claims across two tab instances', async () => {
    const storage = memoryStorage();
    const locks = serialLocks();
    const first = setup({
      storage,
      claims: createNotificationClaims({storage, locks, now: () => 1_000}),
    });
    const second = setup({
      storage,
      claims: createNotificationClaims({storage, locks, now: () => 1_000}),
    });
    expect(first.notifier.enabled()).toBe(true);
    expect(second.notifier.enabled()).toBe(true);

    const results = await Promise.all([
      first.notifier.notify(candidate()),
      second.notifier.notify(candidate()),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(first.show.mock.calls.length + second.show.mock.calls.length).toBe(1);

    first.notifier.setEnabled(false);
    expect(second.notifier.enabled()).toBe(false);
    expect(await second.notifier.notify(candidate({eventId: '$other'}))).toBe(false);
  });

  it('focuses and opens the room when a message notification is clicked', async () => {
    const context = setup();
    expect(await context.notifier.notify(candidate())).toBe(true);
    const onClick = context.show.mock.calls[0]?.[1] as () => void;
    onClick();
    expect(context.focusWindow).toHaveBeenCalledOnce();
    expect(context.open).toHaveBeenCalledWith(roomId);
    expect(context.focusWindow.mock.invocationCallOrder[0]).toBeLessThan(
      context.open.mock.invocationCallOrder[0] as number,
    );
  });

  it('opens the view without a room for an invitation click', async () => {
    const context = setup();
    expect(
      await context.notifier.notify(candidate({kind: 'invite', eventId: '', text: undefined})),
    ).toBe(true);
    const onClick = context.show.mock.calls[0]?.[1] as () => void;
    onClick();
    expect(context.focusWindow).toHaveBeenCalledOnce();
    expect(context.open).toHaveBeenCalledWith(undefined);
  });

  it('counts several open-room holders and releases them idempotently', async () => {
    const context = setup({focused: true, visible: true});
    const releaseFirst = context.notifier.openRoom(roomId);
    const releaseSecond = context.notifier.openRoom(roomId);
    expect(await context.notifier.notify(candidate())).toBe(false);
    releaseFirst();
    releaseFirst();
    expect(await context.notifier.notify(candidate())).toBe(false);
    releaseSecond();
    expect(await context.notifier.notify(candidate())).toBe(true);
  });

  it('claims a message suppressed by the open foreground room without showing it', async () => {
    const storage = memoryStorage();
    const locks = serialLocks();
    const foreground = setup({
      storage,
      focused: true,
      visible: true,
      claims: createNotificationClaims({storage, locks, now: () => 1_000}),
    });
    const background = setup({
      storage,
      focused: false,
      visible: true,
      claims: createNotificationClaims({storage, locks, now: () => 1_000}),
    });
    const release = foreground.notifier.openRoom(roomId);

    expect(await foreground.notifier.notify(candidate())).toBe(false);
    expect(await background.notifier.notify(candidate())).toBe(false);
    expect(foreground.show).not.toHaveBeenCalled();
    expect(background.show).not.toHaveBeenCalled();

    release();
    expect(await background.notifier.notify(candidate({eventId: '$other'}))).toBe(true);
    expect(background.show).toHaveBeenCalledOnce();
  });

  it('turns sync news into notifications and filters the own user', async () => {
    const context = setup();
    context.notifier.handleNews(
      {
        rooms: [
          {
            type: 'room',
            roomId,
            roomName: 'Project',
            previousUnreadCount: 0,
            unreadCount: 2,
            events: [
              {
                event_id: '$own',
                type: 'm.room.message',
                sender: alice,
                origin_server_ts: 1,
                content: {msgtype: 'm.text', body: 'Own'},
              },
              {
                event_id: '$foreign',
                type: 'm.room.message',
                sender: bob,
                senderName: 'Bob',
                origin_server_ts: 2,
                content: {msgtype: 'm.text', body: 'Foreign'},
              },
            ],
          },
        ],
        invites: [],
      },
      alice,
    );
    await vi.waitFor(() => expect(context.show).toHaveBeenCalledOnce());
    expect(context.show.mock.calls[0]?.[0]).toMatchObject({body: 'Bob: Foreign'});
  });

  it('never rejects or logs when injected collaborators fail', async () => {
    const context = setup({
      claims: {claim: () => Promise.reject(new Error('claim failed'))},
    });
    await expect(context.notifier.notify(candidate())).resolves.toBe(false);

    const showFailure = setup({
      api: {
        permission: () => 'granted',
        requestPermission: () => Promise.resolve('granted'),
        show: () => {
          throw new Error('constructor failed');
        },
      },
    });
    await expect(showFailure.notifier.notify(candidate())).resolves.toBe(false);
  });
});
