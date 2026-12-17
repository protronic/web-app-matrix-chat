import type {AppMenuItemExtension} from '@opencloud-eu/web-pkg';
import {describe, expect, it, vi} from 'vitest';
import {unref} from 'vue';
import type {RouteRecordRaw} from 'vue-router';

const userStore: {user: {id: string} | null} = {user: {id: 'alice'}};

vi.mock('@opencloud-eu/web-pkg', () => ({
  defineWebApplication: (app: unknown) => app,
  useUserStore: () => userStore,
}));
vi.mock('vue3-gettext', () => ({
  useGettext: () => ({$gettext: (msgid: string) => msgid}),
}));

const {default: app} = await import('../../src/index');

describe('app definition', () => {
  const setup = () => app.setup({applicationConfig: {}});

  it('registers the app as matrix-chat', () => {
    expect(setup().appInfo).toMatchObject({id: 'matrix-chat', name: 'Chat'});
  });

  it('has one route for the chat that requires a signed-in user', () => {
    const {routes} = setup();
    expect(routes).toHaveLength(1);
    expect(routes).toMatchObject([
      {path: '/', name: 'matrix-chat-chat', meta: {authContext: 'user', title: 'Chat'}},
    ]);
  });

  it('passes the checked configuration from apps.yaml to the view', () => {
    const {routes} = app.setup({
      applicationConfig: {homeserverUrl: 'https://matrix.example.org/'},
    });
    expect((routes as RouteRecordRaw[])[0].props).toEqual({
      config: {ok: true, config: {homeserverUrl: 'https://matrix.example.org'}},
    });
  });

  it('tells the view when the configuration is missing', () => {
    expect((setup().routes as RouteRecordRaw[])[0].props).toEqual({
      config: {ok: false, homeserverUrlProblem: 'missing'},
    });
  });

  it('adds the entry "Chat" to the app menu for a signed-in user', () => {
    userStore.user = {id: 'alice'};
    const items = unref(setup().extensions) as AppMenuItemExtension[];
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({type: 'appMenuItem', path: '/matrix-chat'});
    expect(items[0].label()).toBe('Chat');
  });

  it('has no app menu entry without a user', () => {
    userStore.user = null;
    expect(unref(setup().extensions)).toEqual([]);
  });

  it('passes its translations to OpenCloud Web', () => {
    expect(Object.keys(setup().translations)).toContain('de');
  });
});
