import {describe, expect, it, vi} from 'vitest';
import {createBrowserNotifications} from '../../src/notify/browserNotifications';

class FakeNotification {
  static permission: unknown = 'granted';
  static requestPermission: (callback: (value: unknown) => void) => unknown = () =>
    Promise.resolve('granted');
  static instances: FakeNotification[] = [];

  onclick: (() => void) | null = null;
  close = vi.fn();
  title: string;
  options: unknown;

  constructor(title: string, options: unknown) {
    this.title = title;
    this.options = options;
    FakeNotification.instances.push(this);
  }
}

function resetFake(permission: unknown = 'granted') {
  FakeNotification.instances = [];
  FakeNotification.permission = permission;
  FakeNotification.requestPermission = () => Promise.resolve('granted');
}

describe('createBrowserNotifications', () => {
  it('reports a missing API and an insecure context as unsupported', async () => {
    const missing = createBrowserNotifications({isSecureContext: true});
    expect(missing.permission()).toBe('unsupported');
    await expect(missing.requestPermission()).resolves.toBe('unsupported');
    expect(missing.show({title: 'Title', body: 'Body', tag: 'tag', silent: true}, () => {})).toBe(
      false,
    );

    resetFake();
    const request = vi.spyOn(FakeNotification, 'requestPermission');
    const insecure = createBrowserNotifications({
      Notification: FakeNotification,
      isSecureContext: false,
    });
    expect(insecure.permission()).toBe('unsupported');
    await expect(insecure.requestPermission()).resolves.toBe('unsupported');
    expect(request).not.toHaveBeenCalled();
    expect(
      insecure.show({title: 'Title', body: 'Body', tag: 'tag', silent: true}, () => {}),
    ).toBe(false);
  });

  it('reads current permission values and defaults for an unknown value', () => {
    resetFake('denied');
    const env = {Notification: FakeNotification, isSecureContext: true};
    const api = createBrowserNotifications(env);
    expect(api.permission()).toBe('denied');
    FakeNotification.permission = 'default';
    expect(api.permission()).toBe('default');
    FakeNotification.permission = 'something-else';
    expect(api.permission()).toBe('default');
  });

  it('calls the Promise form synchronously and resolves its result', async () => {
    resetFake();
    let called = false;
    FakeNotification.requestPermission = () => {
      called = true;
      return Promise.resolve('granted');
    };
    const api = createBrowserNotifications({
      Notification: FakeNotification,
      isSecureContext: true,
    });
    const result = api.requestPermission();
    expect(called).toBe(true);
    await expect(result).resolves.toBe('granted');
  });

  it('supports the deprecated callback form without rejecting', async () => {
    resetFake();
    let callback: ((value: unknown) => void) | undefined;
    let called = false;
    FakeNotification.requestPermission = (done) => {
      called = true;
      callback = done;
      return undefined;
    };
    const api = createBrowserNotifications({
      Notification: FakeNotification,
      isSecureContext: true,
    });
    const result = api.requestPermission();
    expect(called).toBe(true);
    expect(callback).toBeTypeOf('function');
    callback?.('denied');
    await expect(result).resolves.toBe('denied');
  });

  it('turns request exceptions and rejections into a resolved denied state', async () => {
    resetFake();
    FakeNotification.requestPermission = () => {
      throw new Error('not allowed');
    };
    const api = createBrowserNotifications({
      Notification: FakeNotification,
      isSecureContext: true,
    });
    await expect(api.requestPermission()).resolves.toBe('denied');

    FakeNotification.requestPermission = () => Promise.reject(new Error('not allowed'));
    await expect(api.requestPermission()).resolves.toBe('denied');
  });

  it('shows only the requested options and closes before running the click callback', () => {
    resetFake();
    const api = createBrowserNotifications({
      Notification: FakeNotification,
      isSecureContext: true,
    });
    const events: string[] = [];
    const shown = api.show(
      {title: 'Room', body: 'Bob: Hello', tag: 'message-key', silent: true},
      () => events.push('click'),
    );
    expect(shown).toBe(true);
    expect(FakeNotification.instances).toHaveLength(1);
    const notification = FakeNotification.instances[0];
    notification.close = vi.fn(() => {
      events.push('close');
    });
    expect(notification.title).toBe('Room');
    expect(notification.options).toEqual({
      body: 'Bob: Hello',
      tag: 'message-key',
      silent: true,
    });
    notification.onclick?.();
    expect(events).toEqual(['close', 'click']);
  });

  it('catches a throwing constructor, including mobile TypeError behavior', () => {
    class ThrowingNotification {
      constructor() {
        throw new TypeError('Use a service worker on mobile');
      }
    }
    const api = createBrowserNotifications({
      Notification: ThrowingNotification,
      isSecureContext: true,
    });
    expect(
      api.show({title: 'Room', body: 'Hello', tag: 'key', silent: true}, () => {}),
    ).toBe(false);
  });

  it('reads a replaced Notification global afresh for every call', () => {
    resetFake('granted');
    const env: {Notification?: unknown; isSecureContext: boolean} = {
      Notification: FakeNotification,
      isSecureContext: true,
    };
    const api = createBrowserNotifications(env);
    expect(api.permission()).toBe('granted');
    env.Notification = undefined;
    expect(api.permission()).toBe('unsupported');
  });
});
